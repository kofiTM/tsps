/**
 * Solak's arena: a private copy of game map square 8517 (TemplatedInstanceArea), three times over (the grove,
 * the air round the Anima storm, Solak's mind: see Common.Solak.js). The square and its objects were written by
 * Creator Studio's area port: `node cli.js area port recipes/solak-arena.json`. This file shows the square to a
 * player, installs the object bundle, gives the fight's NPCs their definitions, puts down and takes away what
 * the fight uses, and answers what is clicked.
 *
 * As RS3 has it, you arrive in the arena itself: Solak stands in the middle and Merethiel beside the ring.
 * Talk to him (or Quick start) to begin.
 */
const Common = require("./Common.Solak");

/** NPCs are sent within 15 tiles by default; the rootlings stand about 20 from the middle. */
const NPC_VIEW_DISTANCE = 48;
const VIEW_ATTRIBUTE = "solak:previous-npc-view";
const LOC_CLIP = 0x100;               // a solid object on the tile (RsmodRouteFinding LOC)

let AreaClass = null;

function areaClass() {
  if (AreaClass) return AreaClass;
  const { core, REGION, REALMS, GRID_CHUNKS } = Common;
  AreaClass = class SolakArena extends core.TemplatedInstanceArea {
    constructor() {
      super(GRID_CHUNKS, GRID_CHUNKS);
      for (const [offsetX, offsetY] of Object.values(REALMS)) {
        for (let x = 0; x < REGION.width; x++) {
          for (let y = 0; y < REGION.height; y++) {
            this.setChunk(0, offsetX / 8 + x, offsetY / 8 + y, { sourceChunkX: REGION.chunkX + x, sourceChunkY: REGION.chunkY + y, sourcePlane: 0, rotation: 0 });
          }
        }
      }
      this.fight = null;
      this.placed = new Set();      // what the arena or the fight put down (handles: see place())
      this.tiles = new Map();       // "realm:x,y" -> the handles on that tile; one of them is shown
      this.standing = new Set();    // NPCs that are the arena's, not a fight's: Solak before and after, Merethiel
      this.before = null;
      this.merethiel = null;
      this.won = false;
    }
    getName() { return "Solak, Guardian of the Grove"; }
    isMulti() { return true; }
    allowSummonPet() { return false; }
    /** Nothing here fights by itself: every attack is the fight script's. */
    npcAggression() { return false; }
    /** An arena tile [x, y] in one of the three realms. */
    local([x, y], realm = "ground") {
      const [offsetX, offsetY] = REALMS[realm];
      return this.tile(x + offsetX, y + offsetY, 0);
    }
    /** Which realm a location is in. */
    realmOf(location) {
      const o = this.tile(0, 0, 0);
      const x = location.getX() - o.getX(), y = location.getY() - o.getY();
      return x >= 128 ? "mind" : y >= 128 ? "air" : "ground";
    }
    /** Its arena tile [x, y] (the same numbers in every realm). */
    localOf(location) {
      const o = this.tile(0, 0, 0);
      return [(location.getX() - o.getX()) % 128, (location.getY() - o.getY()) % 128];
    }
    postEnter(mobile) {
      super.postEnter(mobile);
      if (mobile.isPlayer?.() && mobile.setNpcViewDistance) {
        const before = mobile.getNpcViewDistance();
        mobile.setAttribute(VIEW_ATTRIBUTE, before);
        mobile.setNpcViewDistance(Math.max(before, NPC_VIEW_DISTANCE));
      }
    }
    postLeave(mobile, logout) {
      super.postLeave(mobile, logout);
      if (mobile.isPlayer?.()) this.fight?.playerLeft(mobile);
      if (mobile.isPlayer?.() && mobile.setNpcViewDistance && mobile.getAttribute?.(VIEW_ATTRIBUTE) != null) {
        const before = mobile.getAttribute(VIEW_ATTRIBUTE);
        mobile.setNpcViewDistance(before === 15 ? null : before);
        mobile.setAttribute(VIEW_ATTRIBUTE, null);
      }
      if (logout && mobile.isPlayer?.()) mobile.setLocation(outside());
      Common.later(2, () => {
        if (!this.isDestroyed?.() && this.getPlayers().length === 0) close(this);
      });
    }
  };
  return AreaClass;
}

const outside = () => { const [x, y, z] = Common.data.leaveTo; return new Common.core.Location(x, y, z ?? 0); };

/** The ::solak arena `player` is in, if any. */
function arenaOf(player) {
  const area = player?.getArea?.();
  return AreaClass && area instanceof AreaClass ? area : null;
}

/** Can a tile be stood on? (the square's own walk flags, and anything solid the fight put down) */
function walkable(area, tile, realm = "ground") {
  if (!Common.inside(tile)) return false;
  try { return !Common.core.RegionManager.blocked(area.local(tile, realm), area); } catch (_e) { return true; }
}

/** The nearest tile to `tile` where a `size` x `size` NPC can stand (RS3's own search: rings out to seven tiles). */
function freeTile(area, tile, size = 1, realm = "ground") {
  const fits = ([x, y]) => { for (let dx = 0; dx < size; dx++) for (let dy = 0; dy < size; dy++) if (!walkable(area, [x + dx, y + dy], realm)) return false; return true; };
  if (fits(tile)) return tile;
  for (let r = 1; r < 8; r++) for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) { const t = [tile[0] + dx, tile[1] + dy]; if (fits(t)) return t; }
  return tile;
}

/** An npc at an arena tile (its south-west tile). */
function spawn(area, id, tile, realm = "ground") {
  const at = area.local(tile, realm);
  const npc = Common.api.spawnNpc({ id, x: at.getX(), y: at.getY(), z: at.getZ(), wanderRadius: 0 });
  if (!npc) return null;
  npc.__skipDefaultRespawn = true;
  area.add(npc);
  return npc;
}

/** An npc that stands still, attacks nobody and is not attacked back by the engine's own rules. */
function still(npc) {
  npc.setAggressive?.(false);
  npc.setFlag?.("combat:no-retaliate");
  npc.setFlag?.("combat:no-regen");
  npc.getMovementQueue().setBlockMovement(true).reset();
  return npc;
}

/**
 * Which of two things on one tile is the one you see. The game keeps one standing object to a tile: a second one put
 * there takes the first one's place on every screen, and taking either away then clears the tile. So the arena
 * registers only one of its objects on a tile at a time: the one that matters most (what can be clicked, then what
 * lasts, then a passing mark), and among equals the newest. The others wait, and are shown when it goes.
 */
const RANK = { connection: 9, hand: 8, blessing: 7, sigilCharged: 6, sigil: 6, dome: 5, updraft: 4, seed: 3, roots: 2, mark: 1 };

function showOnTile(area, key) {
  const stack = area.tiles.get(key);
  if (!stack || stack.length === 0) { area.tiles.delete(key); return; }
  const { GameObject, ObjectManager, RegionManager } = Common.core;
  let top = stack[0];
  for (const entry of stack) if (entry.rank >= top.rank) top = entry;
  for (const entry of stack) if (entry !== top) hideEntry(area, entry);
  if (top.object) return;
  try {
    top.object = new GameObject(top.id, top.at, 10, top.face, area);
    ObjectManager.register(top.object, true);
    if (top.solid) RegionManager.addClipping(top.at.getX(), top.at.getY(), top.at.getZ(), LOC_CLIP, area);
  } catch (e) { top.object = null; console.error("[solak] object", e); }
}

function hideEntry(area, entry) {
  if (!entry.object) return;
  const { ObjectManager, RegionManager } = Common.core;
  try {
    if (entry.solid) RegionManager.removeClipping(entry.at.getX(), entry.at.getY(), entry.at.getZ(), LOC_CLIP, area);
    ObjectManager.deregister(entry.object, true);
  } catch (e) { console.error("[solak] object", e); }
  entry.object = null;
}

/** `tile`, or the nearest tile beside it that no piece of the grove is anchored on (Common.loadAnchors). */
function clearOf(tile) {
  if (!Common.anchored(tile)) return tile;
  for (let r = 1; r <= 2; r++) for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
    const beside = [tile[0] + dx, tile[1] + dy];
    if (Math.max(Math.abs(dx), Math.abs(dy)) === r && !Common.anchored(beside) && Common.inside(beside)) return beside;
  }
  return tile;
}

/**
 * One of the arena's own objects (by its symbol in the bundle) on an arena tile. `solid` also blocks the tile.
 * Returns a handle for remove(); whether it is the thing shown on its tile just now is the arena's business.
 */
function place(area, symbol, tile, { solid = false, face = 0, realm = "ground" } = {}) {
  const id = Common.objects[symbol];
  if (id == null) { console.warn(`[solak] no object "${symbol}" in the arena bundle`); return null; }
  const shown = clearOf(tile);       // never on a tile a piece of the grove is anchored on
  const key = `${realm}:${shown[0]},${shown[1]}`;
  const entry = { symbol, id, tile, at: area.local(shown, realm), face, solid, key, rank: RANK[symbol] ?? 5, object: null };
  if (!area.tiles.has(key)) area.tiles.set(key, []);
  area.tiles.get(key).push(entry);
  area.placed.add(entry);
  showOnTile(area, key);
  return entry;
}

/** Takes one back off the floor (and shows what was waiting under it). */
function remove(area, entry) {
  if (!entry || !area.placed.delete(entry)) return;
  const stack = area.tiles.get(entry.key) ?? [], i = stack.indexOf(entry);
  if (i >= 0) stack.splice(i, 1);
  hideEntry(area, entry);
  showOnTile(area, entry.key);
}

// ------------------------------------------------------------------ the NPCs' definitions

/**
 * The server's own definition for each NPC of the fight: its name and options (what a click is matched on), whether
 * it can be attacked, its defence, its animations. A custom NPC gets the shared default otherwise (a human's punch
 * and death, no name). Attack levels do not matter: every hit in here is the fight script's.
 */
function defineNpcs() {
  const { NpcDefinition, CacheDefinitions } = Common.core;
  const { npcs, anims, stats } = Common.data;
  const SOLAK = "Solak, Guardian of the Grove";
  const rows = [
    [npcs.solak, { name: SOLAK, size: 3, actions: [null, "Attack"], attackable: true, defence: stats.solak, attack: anims.auto, level: 7000 }],
    [npcs.rooted, { name: SOLAK, size: 3, actions: [null, "Attack"], attackable: true, defence: stats.solak, attack: anims.auto, level: 7000 }],
    [npcs.conscience, { name: SOLAK + " (Withering)", size: 3, actions: ["Heal"], level: 7000 }],
    [npcs.freed, { name: SOLAK, size: 5, actions: ["Talk to", null, "Exit arena"] }],
    [npcs.before, { name: SOLAK, size: 3, actions: ["Talk to", null, "Quick start", "Exit arena"] }],
    [npcs.leftArm, { name: "Solak's left arm", actions: [null, "Attack"], attackable: true, defence: stats.limb, level: 2000 }],
    [npcs.rightArm, { name: "Solak's right arm", actions: [null, "Attack"], attackable: true, defence: stats.limb, level: 2000 }],
    [npcs.leftLeg, { name: "Solak's left leg", actions: [null, "Attack"], attackable: true, defence: stats.limb, level: 2000 }],
    [npcs.rightLeg, { name: "Solak's right leg", actions: [null, "Attack"], attackable: true, defence: stats.limb, level: 2000 }],
    [npcs.core, { name: "Blight afflicted core", size: 3, actions: [null, "Attack"], attackable: true, defence: stats.core, level: 2000 }],
    [npcs.rootling, { name: "Volatile rootling", actions: [null, "Attack"], attackable: true, defence: stats.rootling }],
    [npcs.lasher, { name: "Blightbound lasher", actions: [null, "Attack"], attackable: true, defence: stats.lasher, attack: anims.lasherAttack, death: anims.lasherDeath, deathTicks: 4, level: 2000 }],
    [npcs.storm, { name: "Anima storm", actions: ["Siphon Blight"], level: 2000 }],
    [npcs.eruption, { name: "Anima eruption", actions: [null, "Attack"], attackable: true, defence: stats.eruption, level: 3000 }],
    [npcs.erethdor, { name: "Erethdor", like: 5295, actions: [null, "Attack"], attackable: true, defence: stats.erethdor, attack: 426, death: 836, deathTicks: 4, level: 7000 }],
    [npcs.manifestation, { name: "Manifestation of Erethdor", like: 5296, actions: [null, "Attack"], attackable: true, defence: stats.manifestation, attack: 426, death: 836, deathTicks: 4, level: 1000 }],
    [npcs.merethiel, { name: "Merethiel", like: 5304, actions: ["Talk to"] }],
    [npcs.merethielCleanse, { name: "Merethiel", like: 5304, actions: ["Talk to", null, "Cleanse"] }],
    [npcs.merethielAfter, { name: "Merethiel", like: 5304, actions: ["Talk to", null, "Exit arena"] }],
  ];
  let made = 0;
  for (const [id, spec] of rows) {
    const base = NpcDefinition.forId(spec.like ?? 11278);
    const definition = Object.assign(Object.create(Object.getPrototypeOf(base)), base);
    let cached = null;
    try { cached = CacheDefinitions.getNpc(id); } catch (_e) { /* not installed yet */ }
    const d = spec.defence ?? 1, baseStats = Array.isArray(base.stats) ? base.stats : [];
    Object.assign(definition, {
      id,
      name: cached?.name && cached.name !== "null" ? cached.name : spec.name,
      size: cached?.size ?? spec.size ?? 1,
      actions: cached?.actions?.some?.((a) => a) ? [...cached.actions] : [...spec.actions],
      attackable: !!spec.attackable,
      aggressive: false,
      fightsBack: false,
      retreats: false,
      respawn: 0,
      maxHit: 0,
      maxHits: [],
      combatLevel: spec.level ?? 0,
      // attack, strength, defence, ranged, magic levels; then accuracy bonuses (5, 7, 9); then defence bonuses 10 to 14
      stats: [baseStats[0] ?? 1, baseStats[1] ?? 1, d, baseStats[3] ?? 1, baseStats[4] ?? 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      attackAnim: spec.attack ?? -1,
      defenceAnim: -1,
      deathAnim: spec.death ?? -1,
      deathTicks: spec.deathTicks ?? (spec.attackable ? 2 : 1),
      cacheHydrated: true,
    });
    NpcDefinition.definitions.set(id, definition);
    made++;
  }
  return made;
}

// ------------------------------------------------------------------ in and out

/** Solak as he waits (RS3 npc 25512) and Merethiel beside the ring (25504). */
function standBefore(area) {
  const { npcs, tiles } = Common.data;
  for (const npc of [...area.standing]) if (npc?.isRegistered?.()) Common.api.removeNpc(npc);
  area.standing.clear();
  area.before = spawn(area, npcs.before, tiles.home);
  area.merethiel = spawn(area, npcs.merethiel, tiles.merethiel);
  for (const npc of [area.before, area.merethiel]) {
    if (!npc) continue;
    still(npc);
    npc.setPositionToFace?.(area.local(tiles.arrive));
    npc.__solak = { kind: "standing", area };
    area.standing.add(npc);
  }
  area.won = false;
}

/** Puts `player` in a new arena, at the south of the ring, facing Solak. */
function open(player) {
  const { core } = Common;
  const earlier = player.getArea?.();
  if (earlier instanceof core.TemplatedInstanceArea) earlier.leave?.(player, false);
  // The client only receives replaced map squares round the player's real tile, and an instance lives
  // elsewhere, so the arena's square is streamed to them before the copy is built.
  const regions = core.MapRegionReplacementManager;
  if (!regions.getRegionIds().includes(Common.REGION_ID)) regions.replaceMapRegion(Common.REGION_ID, `data/regions/${Common.REGION_ID}.pack`);
  regions.sendReplacementToPlayer(player, Common.REGION_ID);
  if (!Object.keys(Common.objects).length) { try { Common.loadBundle(); } catch (e) { console.warn("[solak] arena bundle:", e?.message ?? e); } }
  try { defineNpcs(); } catch (e) { console.warn("[solak] npc definitions:", e?.message ?? e); }
  const area = new (areaClass())();
  area.enter(player);
  player.moveTo(area.local(Common.data.tiles.arrive));
  player.setPositionToFace?.(area.local(Common.data.tiles.centre));
  area.owner = player;
  standBefore(area);
  return area;
}

/** Everything in it gone, then the instance. */
function close(area) {
  try { area.fight?.end(false); } catch (e) { console.error("[solak] end", e); }
  area.fight = null;
  for (const npc of [...area.standing]) if (npc?.isRegistered?.()) Common.api.removeNpc(npc);
  area.standing.clear();
  for (const object of [...area.placed]) remove(area, object);
  area.destroy?.();
}

/** Out of the arena (Exit arena, Merethiel's connection, a death). */
function leave(player) {
  player.getMovementQueue?.().reset?.();
  player.moveTo(outside());
}

/** A box of choices; `chosen(n)` gets the option clicked, counted from 1. */
function choose(player, title, options, chosen) {
  const { DialogueChainBuilder, OptionDialogue } = Common.core;
  const built = new DialogueChainBuilder();
  built.add(new OptionDialogue(0, { executeOption: (option) => {
    player.getPacketSender?.()?.sendInterfaceRemoval?.();
    try { chosen(Number(option)); } catch (e) { console.error("[solak] choice", e); }
  } }, ...options).setTitle(title));
  player.getDialogueManager().startDialogues(built);
}

// ------------------------------------------------------------------ what you click

const Fight = () => require("./Fight.Solak");
const mine = (event) => { const area = arenaOf(event.player); return area && event.npc?.__solak ? area : null; };

/** Solak before the fight -> Talk to: "Challenge Solak?"; after it: a word from the freed guardian. */
function solakTalk(event) {
  const area = mine(event);
  if (!area) return false;
  const { player, npc } = event;
  if (npc === area.before) {
    choose(player, Common.data.lines.challenge, ["Start the fight", "Cancel"], (option) => {
      const here = arenaOf(player);
      if (option === 1 && here === area && here.before === npc && !(here.fight && here.fight.stage !== "ended")) Fight().start(here, player);
    });
    return true;
  }
  if (npc.__solak.kind === "freed") { Common.Nex().statement(player, Common.data.lines.freedTalk); return true; }
  return false;
}

function solakQuickStart(event) {
  const area = mine(event);
  if (!area || event.npc !== area.before) return false;
  if (!(area.fight && area.fight.stage !== "ended")) Fight().start(area, event.player);
  return true;
}

function exitArena(event) {
  if (!mine(event)) return false;
  leave(event.player);
  return true;
}

/** His conscience in the mind -> Heal. */
function heal(event) {
  const area = mine(event);
  if (!area || event.npc.__solak.kind !== "conscience") return false;
  area.fight?.healMind(event.player);
  return true;
}

/** The Anima storm, in the air -> Siphon Blight. */
function siphon(event) {
  const area = mine(event);
  if (!area || event.npc.__solak.kind !== "storm") return false;
  area.fight?.siphonStorm(event.player);
  return true;
}

/** Merethiel -> Talk to: before the fight a word; during it her three kinds of help; after it a word. */
function merethielTalk(event) {
  const area = mine(event);
  if (!area) return false;
  const { player } = event, fight = area.fight, lines = Common.data.lines;
  if (!fight || fight.stage !== "fighting") {
    Common.Nex().statement(player, area.won ? lines.merethielAfter : lines.merethielBefore);
    return true;
  }
  const inMind = fight.inMind(player);
  choose(player, lines.merethielTitle, ["Cleanse blight", inMind ? "Leave Solak's mind" : "Enter Solak's mind", "Cancel"], (option) => {
    const now = arenaOf(player)?.fight;
    if (now !== fight || fight.stage !== "fighting") return;
    if (option === 1) fight.cleanse(player);
    else if (option === 2) fight.realm(player);
  });
  return true;
}

function merethielCleanse(event) {
  const area = mine(event);
  if (!area) return false;
  if (area.fight?.stage === "fighting") area.fight.cleanse(event.player);
  return true;
}

const ownObject = (event, symbol) => arenaOf(event.player) && event.objectId === Common.objects[symbol] ? arenaOf(event.player) : null;

/** Blessing of Nature -> Commune: one of its three charges. */
function commune(event) {
  const area = ownObject(event, "blessing");
  if (!area) return false;
  area.fight?.takeBlessing(event.player);
  return true;
}

/** Rooted hand -> Run up: the blow to Solak, and his answer. */
function runUp(event) {
  const area = ownObject(event, "hand");
  if (!area) return false;
  area.fight?.climb(event.player);
  return true;
}

/** Merethiel's connection: out of his mind while the fight goes on, out of the arena once it is won. */
function connection(event) {
  const area = ownObject(event, "connection");
  if (!area) return false;
  const fight = area.fight;
  if (fight?.stage === "fighting" && fight.inMind(event.player)) fight.exitMind(event.player);
  else leave(event.player);
  return true;
}

/** No real death in here while it is being tested: full health, and out of the arena. */
function beforePlayerDeath(event) {
  const player = event.player;
  const area = arenaOf(player);
  if (!area) return;
  event.preventDeath = true;
  try {
    const { Skill } = Common.core;
    player.setHitpoints(player.getSkillManager().getMaxLevel(Skill.HITPOINTS));
    player.getCombat?.().reset?.();
    if (area.won) player.sendMessage(Common.data.lines.merethiel.replace("%s", Common.data.lines.safeDeath));
    else {
      player.sendMessage("Oh dear, you are dead!");
      player.sendMessage("Nothing was lost: this arena is safe while it is being tested.");
    }
  } catch (e) { console.error("[solak] safe death", e); }
  if (area.won) player.moveTo(area.local(Common.data.tiles.afterWin));
  else leave(player);
}

// ------------------------------------------------------------------ startup

/** The arena's object definitions (data/definitions/solak-arena.json), with every bundle already installed. */
function installScenery() {
  const { api, core } = Common;
  const bundle = Common.loadBundle();
  const others = core.CacheDefinitions.getDefinitionArchiveBundles().filter((b) => b.id !== bundle.id);
  const request = { bundles: [...others, bundle], handled: false, error: null };
  api.emitCustomEvent("definition-archives:install", request);
  if (!request.handled) console.warn("[solak] arena objects not installed:", request.error ?? "no handler");
  else console.info(`[solak] installed ${bundle.definitions.length} arena object definitions (${Object.keys(Common.objects).length} for the fight)`);
}

function startup() {
  try { installScenery(); } catch (e) { console.warn("[solak] arena objects install failed:", e?.message ?? e); }
  console.info(`[solak] ${Common.loadAnchors()} tiles hold a piece of the grove: the fight keeps its own objects off them`);
  try { console.info(`[solak] gave ${defineNpcs()} NPCs of the fight their definitions`); } catch (e) { console.warn("[solak] npc definitions:", e?.message ?? e); }
}

module.exports = {
  open, close, leave, arenaOf, spawn, still, place, remove, walkable, freeTile, standBefore, defineNpcs, startup, choose,
  solakTalk, solakQuickStart, exitArena, heal, siphon, merethielTalk, merethielCleanse, commune, runUp, connection, beforePlayerDeath,
};
