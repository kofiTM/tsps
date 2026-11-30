/**
 * The RS3 arena of Nex, Angel of Death: a private copy of game map square 8515 (TemplatedInstanceArea).
 * The square (ground, painted floor, scenery, walk flags) and its objects were written by Creator Studio's
 * area port: `node cli.js area port recipes/aod3-arena.json`. This file shows the square to a player, installs
 * the object bundle, and puts down and takes away the things the fight uses (the Flowing energy, stalagmites,
 * shadow orbs, the dome, the Teleport shard).
 *
 * As in the owner's recording of the RS3 server, you arrive in the arena itself: the Flowing energy stands in
 * the middle, and interrupting it starts the fight.
 */
const Common = require("./Common.Aod3");

/** NPCs are sent within 15 tiles by default; the pillars stand about 27 out. */
const NPC_VIEW_DISTANCE = 48;
const VIEW_ATTRIBUTE = "aod3:previous-npc-view";
const LOC_CLIP = 0x100;               // a solid object on the tile (RsmodRouteFinding LOC)

let AreaClass = null;

function areaClass() {
  if (AreaClass) return AreaClass;
  const { core, REGION } = Common;
  AreaClass = class Aod3Arena extends core.TemplatedInstanceArea {
    constructor() {
      super(REGION.width, REGION.height);
      for (let x = 0; x < REGION.width; x++) {
        for (let y = 0; y < REGION.height; y++) {
          this.setChunk(0, x, y, { sourceChunkX: REGION.chunkX + x, sourceChunkY: REGION.chunkY + y, sourcePlane: 0, rotation: 0 });
        }
      }
      this.fight = null;
      this.pillars = {};            // element -> npc
      this.placed = new Set();      // what the arena or the fight put down (handles: see place())
      this.tiles = new Map();       // "x,y" -> the handles on that tile; one of them is shown
      this.energy = null;
      this.shard = null;
    }
    getName() { return "Nex, Angel of Death"; }
    isMulti() { return true; }
    allowSummonPet() { return false; }
    /** Nothing here fights by itself: every attack is the fight script's. */
    npcAggression() { return false; }
    /** An arena (region-local) tile. */
    local([x, y]) { return this.tile(x, y, 0); }
    /** Its arena (region-local) [x, y]. */
    localOf(location) {
      const o = this.tile(0, 0, 0);
      return [location.getX() - o.getX(), location.getY() - o.getY()];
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

/** The ::aod3 arena `player` is in, if any. */
function arenaOf(player) {
  const area = player?.getArea?.();
  return AreaClass && area instanceof AreaClass ? area : null;
}

/** An npc of the arena's at an arena tile (its south-west tile). */
function spawn(area, id, [x, y]) {
  const at = area.local([x, y]);
  const npc = Common.api.spawnNpc({ id, x: at.getX(), y: at.getY(), z: at.getZ(), wanderRadius: 0 });
  if (!npc) return null;
  npc.__skipDefaultRespawn = true;
  area.add(npc);
  return npc;
}

/**
 * Which of two things on one tile is the one you see. The game keeps one standing object to a tile: a second one put
 * there takes the first one's place on every screen, and taking either away then clears the tile (a trap that is
 * still armed would vanish; a stalagmite would go on blocking a tile that looks empty). So the arena registers only
 * one of its objects on a tile at a time: the one that matters most (what can be clicked, then what blocks, then
 * what lasts, then a passing mark), and among equals the newest. The others wait, and are shown when it goes.
 * Only the one that is shown blocks its tile.
 */
const RANK = { shard: 9, energy: 9, deadpillar: 8, stalagmite1: 7, stalagmite2: 7, stalagmite3: 7, dome: 6, pool: 5, trap: 4, orb: 3 };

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
  } catch (e) { top.object = null; console.error("[aod3] object", e); }
}

function hideEntry(area, entry) {
  if (!entry.object) return;
  const { ObjectManager, RegionManager } = Common.core;
  try {
    if (entry.solid) RegionManager.removeClipping(entry.at.getX(), entry.at.getY(), entry.at.getZ(), LOC_CLIP, area);
    ObjectManager.deregister(entry.object, true);
  } catch (e) { console.error("[aod3] object", e); }
  entry.object = null;
}

/**
 * One of the arena's own objects (by its symbol in the bundle) on an arena tile. `solid` also blocks the tile.
 * Returns a handle for remove(); whether it is the thing shown on its tile just now is the arena's business.
 */
function place(area, symbol, [x, y], { solid = false, face = 0 } = {}) {
  const id = Common.objects[symbol];
  if (id == null) { console.warn(`[aod3] no object "${symbol}" in the arena bundle`); return null; }
  const key = `${x},${y}`;
  const entry = { symbol, id, at: area.local([x, y]), face, solid, key, rank: (RANK[symbol] ?? 5) + (solid ? 0.5 : 0), object: null };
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

/** The four corner pillars, as attackable NPCs that stand still: their crystals are what her last stand is about. */
function spawnPillars(area) {
  const ids = Common.data.npcs.crystals;
  for (const element of Object.keys(Common.PILLAR_AT)) {
    const standing = area.pillars[element];
    if (standing?.isRegistered?.() && standing.getHitpoints() > 0) { standing.setHitpoints(Common.data.crystal.hitpoints); continue; }   // only the ones that are gone
    const npc = spawn(area, ids[element], Common.PILLAR_AT[element]);
    if (!npc) continue;
    npc.setAggressive?.(false);
    npc.setFlag?.("combat:no-retaliate");
    npc.setFlag?.("combat:no-regen");
    npc.getMovementQueue().setBlockMovement(true).reset();
    npc.setMaxHitpoints?.(Common.data.crystal.hitpoints);
    npc.setHitpoints(Common.data.crystal.hitpoints);
    const at = npc.getLocation();
    npc.setPositionToFace?.(area.local(Common.CENTRE));
    npc.__aod3 = { kind: "crystal", element, area, at };
    area.pillars[element] = npc;
  }
}

/** The Flowing energy in the middle: interrupting it starts the fight. */
function placeEnergy(area) {
  if (area.energy) return;
  area.energy = place(area, "energy", Common.CENTRE);
}

/**
 * Her own definition, in case the server gave her the shared default (a custom NPC's combat line is only applied
 * when her id was already known as the lines were read): Nex's combat levels, her own animations.
 */
function defineBoss() {
  const { NpcDefinition, CacheDefinitions } = Common.core;
  const { BOSS, ANIM } = Common;
  const now = NpcDefinition.forId(BOSS);
  if (now && now !== NpcDefinition.DEFAULT && now.attackAnim === ANIM.melee && now.deathAnim === ANIM.death) return false;
  const base = NpcDefinition.forId(11278);
  const definition = Object.assign(Object.create(Object.getPrototypeOf(base)), base);
  let cached = null;
  try { cached = CacheDefinitions.getNpc(BOSS); } catch (_e) { /* not installed yet */ }
  Object.assign(definition, {
    id: BOSS,
    name: cached?.name ?? "Nex, Angel of Death",
    size: cached?.size ?? Common.SIZE,
    actions: cached?.actions ? [...cached.actions] : base.actions,
    stats: Array.isArray(base.stats) ? [...base.stats] : base.stats,
    attackAnim: ANIM.melee,
    defenceAnim: -1,
    deathAnim: ANIM.death,
    deathTicks: 15,                 // her fall is nine seconds long
    cacheHydrated: true,
    aggressive: false,
  });
  NpcDefinition.definitions.set(BOSS, definition);
  return true;
}

/** Puts `player` in a new arena, in front of the Flowing energy. */
function open(player) {
  const { core } = Common;
  const earlier = player.getArea?.();
  if (earlier instanceof core.TemplatedInstanceArea) earlier.leave?.(player, false);
  // The client only receives replaced map squares round the player's real tile, and an instance lives
  // elsewhere, so the arena's square is streamed to them before the copy is built.
  const regions = core.MapRegionReplacementManager;
  if (!regions.getRegionIds().includes(Common.REGION_ID)) regions.replaceMapRegion(Common.REGION_ID, `data/regions/${Common.REGION_ID}.pack`);
  regions.sendReplacementToPlayer(player, Common.REGION_ID);
  if (!Object.keys(Common.objects).length) { try { Common.loadBundle(); } catch (e) { console.warn("[aod3] arena bundle:", e?.message ?? e); } }
  try { defineBoss(); } catch (e) { console.warn("[aod3] her definition:", e?.message ?? e); }
  const area = new (areaClass())();
  area.enter(player);
  player.moveTo(area.local(Common.PLAYER_START));
  player.setPositionToFace?.(area.local(Common.CENTRE));
  area.owner = player;
  spawnPillars(area);
  placeEnergy(area);
  return area;
}

/** Everything in it gone, then the instance. */
function close(area) {
  try { area.fight?.end(false); } catch (e) { console.error("[aod3] end", e); }
  area.fight = null;
  for (const npc of Object.values(area.pillars ?? {})) if (npc?.isRegistered?.()) Common.api.removeNpc(npc);
  area.pillars = {};
  for (const object of [...area.placed]) remove(area, object);
  area.energy = null;
  area.shard = null;
  area.destroy?.();
}

/** Out of the arena (the Flowing energy's Leave, the shard, a death). */
function leave(player) {
  player.getMovementQueue?.().reset?.();
  player.moveTo(outside());
}

// ------------------------------------------------------------------ what you click

/** Flowing energy -> Investigate: "Interrupt the flowing energy?" Yes starts the fight. */
function investigate(event) {
  const { player, objectId } = event;
  const area = arenaOf(player);
  if (!area || objectId !== Common.objects.energy) return false;
  if (area.fight && area.fight.stage !== "ended") return true;
  const { DialogueChainBuilder, OptionDialogue } = Common.core;
  const built = new DialogueChainBuilder();
  // Clicks arrive one-based (1 = the first option).
  built.add(new OptionDialogue(0, { executeOption: (option) => {
    player.getPacketSender?.()?.sendInterfaceRemoval?.();
    if (Number(option) !== 1) return;
    const here = arenaOf(player);
    if (!here || (here.fight && here.fight.stage !== "ended")) return;
    require("./Fight.Aod3").start(here, player);
  } }, "Yes", "No").setTitle(Common.data.lines.energyPrompt));
  player.getDialogueManager().startDialogues(built);
  return true;
}

function leaveByEnergy(event) {
  const { player, objectId } = event;
  if (!arenaOf(player) || objectId !== Common.objects.energy) return false;
  leave(player);
  return true;
}

/** The Teleport shard she leaves behind: Leave, Search, Quick exit. */
function shardOption(event, option) {
  const { player, objectId } = event;
  if (!arenaOf(player) || objectId !== Common.objects.shard) return false;
  if (option === "search") { player.sendMessage(Common.data.lines.shardSearch); return true; }
  leave(player);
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
    player.sendMessage("Oh dear, you are dead!");
    player.sendMessage("Nothing was lost: this arena is safe while it is being tested.");
  } catch (e) { console.error("[aod3] safe death", e); }
  leave(player);
}

// ------------------------------------------------------------------ startup

/** The arena's object definitions (data/definitions/aod3-arena.json), with every bundle already installed. */
function installScenery() {
  const { api, core } = Common;
  const bundle = Common.loadBundle();
  const others = core.CacheDefinitions.getDefinitionArchiveBundles().filter((b) => b.id !== bundle.id);
  const request = { bundles: [...others, bundle], handled: false, error: null };
  api.emitCustomEvent("definition-archives:install", request);
  if (!request.handled) console.warn("[aod3] arena objects not installed:", request.error ?? "no handler");
  else console.info(`[aod3] installed ${bundle.definitions.length} arena object definitions (${Object.keys(Common.objects).length} for the fight)`);
}

function startup() {
  try { installScenery(); } catch (e) { console.warn("[aod3] arena objects install failed:", e?.message ?? e); }
  try { if (defineBoss()) console.info("[aod3] gave Nex, Angel of Death her own combat definition"); } catch (e) { console.warn("[aod3] her definition:", e?.message ?? e); }
}

module.exports = { open, close, leave, arenaOf, spawn, place, remove, placeEnergy, spawnPillars, defineBoss, startup, investigate, leaveByEnergy, shardOption, beforePlayerDeath };
