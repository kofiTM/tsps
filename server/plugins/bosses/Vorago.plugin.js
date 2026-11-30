/**
 * Vorago, phase 1 - a test port from RS3 (scripts/rs3-port).
 *
 * Npc 17015 (data/definitions/vorago.json, scripts/rs3-port/vorago_osrs.py): a low-poly OSRS-style
 * model (1100000) on his own RS3 skeleton, with his real RS3 animations from the 2016 cache (custom
 * frame base 65000 + 12 seqs in custom-seqs.json, sent by NexAod.plugin.js). Joint triangles that would
 * stretch are overlapping rigid plates, so he doesn't stretch.
 * Custom seq = 60200 + (RS3 seq - 20316). The old Graardor rig (model 1000300, vorago.py) stretched
 * him in every animation and is no longer used. See docs/rs3-boss-port-guide.md.
 *
 * Phase 1 (RS3, scaled to OSRS damage):
 *  - on arrival he slams the room for 70% of each player's hitpoints;
 *  - auto attacks, at random: a melee swipe (only with a player in reach; splashes onto players
 *    beside the target), a homing blue bomb at the player furthest from him (always hits), or both;
 *  - every 4th attack a red bomb at the furthest player: 20 damage plus 10 for each other player
 *    within 1 tile of them, with a non-homing blue bomb on their tile (move 4 tiles to dodge);
 *  - at 15% hitpoints he is worn down and stops attacking; the next hit is the climb that frees a
 *    piece of the Maul of Omens and ends the phase.
 *
 * ::rago (developer) puts you in a private copy of his phase-1 arena (the Borehole, region 8772) with him.
 */
const fs = require("fs");
const path = require("path");

const NPC_ID = 17015;            // appended npc (vorago.json): Graardor's definition, his model and seqs
const STATS_FROM = 12444;        // spare General Graardor: combat stats until his own are set
const BUNDLES = ["vorago.json", "vorago-arena.json"];   // his npc; his arena's objects (scripts/rs3-port/vorago_arena.py)
const HITPOINTS = 1000;
const SIZE = 5;
const WORN_DOWN_AT = 0.15;

/** RS3 seq -> custom seq id (scripts/rs3-port/vorago_anims.py). */
const seqOf = (rs3) => 60200 + rs3 - 20316;
// His real RS3 animations. Each role is the one the 950 cache's own boss guide gives it (Creator Studio
// recipes/vorago.json), not a guess from how it looks. Preview any with ::ragoanim <id>.
const ANIM = {
  idle: seqOf(20316), walk: seqOf(20317),
  rise: seqOf(20367),          // RS3 "land": he drops into the arena and lands (20323, used before, is the "blast")
  slam: seqOf(20363),          // RS3 "Destroy Tank": crouches and smashes the ground
  swipe: seqOf(20355),         // RS3 "Melee Swipe" (20328, used before, is "Summon Vitalii")
  punch: seqOf(20355),         // he has one melee animation (20356, used before, is the blue bomb throw)
  throwBlue: seqOf(20356),     // RS3 "Magic Bomb": the blue bomb throw (20319, used before, is "Target Link")
  throwRed: seqOf(20371),      // RS3 "Explosive bomb": the red bomb throw (20355, used before, is the melee swipe)
  block: seqOf(20318),         // flinch
  kneel: seqOf(20360),         // drops to a crouch (worn down)
  kneeling: seqOf(20361),      // crouch hold, replayed while worn down
  death: seqOf(20352),         // sinks into the ground (20 ticks)
};
const RISE_TICKS = 4;
const SINK_TICKS = 20;
// 60001/60002: Vorago's RS3 bomb models as custom spot anims (data/definitions/custom-spotanims.json)
const GFX = { blueBomb: 60002, blueImpact: 1480, redBomb: 60001, redImpact: 1466 };
const BOMB_FLIGHT = { delay: 0, duration: 90, angle: 46, startHeight: 120, endHeight: 20 };
const BOMB_LAND_TICKS = 3;
const MAX = { swipe: 30, swipeSplash: 15, blueBomb: 25, redBase: 20, redPerPlayer: 10, groundBlue: 30 };
const ATTACK_SPEED = 6;
const RED_EVERY = 4;

// His phase-1 arena (the Borehole), ported from RS3 region 12208 into OSRS region 8772 = (34, 68),
// base (2176, 4352): data/regions/8772.pack, scripts/rs3-port/vorago_arena.py. RS3 puts phase 1 at
// local (32, 32); the arena floor is x/y 20-43.
const OSRS_REGION = 8772;
const REGION_PACK = "data/regions/8772.pack";
const ARENA = { chunkX: 272, chunkY: 544, width: 8, height: 8, plane: 0 };
const PLAYER_START = [2176 + 32, 4352 + 22, 0];
const VORAGO_START = [2176 + 30, 4352 + 30, 0];   // 5x5: south-west tile, so he covers 30-34 around (32, 32)

const LOC_ON_TILE = 0x100;
const FLOOR_BLOCKED = 0x40000;

let api = null;
let core = null;
let ArenaClass = null;
const fights = new Map();   // npc -> state

function arenaClass() {
  if (ArenaClass) return ArenaClass;
  ArenaClass = class VoragoArena extends core.TemplatedInstanceArea {
    constructor() {
      super(ARENA.width, ARENA.height);
      for (let x = 0; x < ARENA.width; x++) {
        for (let y = 0; y < ARENA.height; y++) {
          this.setChunk(0, x, y, { sourceChunkX: ARENA.chunkX + x, sourceChunkY: ARENA.chunkY + y, sourcePlane: ARENA.plane, rotation: 0 });
        }
      }
      this.boss = null;
    }
    getName() { return "Vorago"; }
    isMulti() { return true; }
    allowSummonPet() { return false; }
    at([x, y, z]) { return this.tile(x - ARENA.chunkX * 8, y - ARENA.chunkY * 8, z ?? 0); }
    postLeave(mobile, logout) {
      super.postLeave(mobile, logout);
      if (logout && mobile.isPlayer?.()) mobile.setLocation(new core.Location(3222, 3218, 0));
      later(2, () => {
        if (!this.isDestroyed?.() && this.getPlayers().length === 0) {
          if (this.boss && this.boss.isRegistered?.() !== false) { fights.delete(this.boss); api.removeNpc(this.boss); }
          this.destroy?.();
        }
      });
    }
  };
  return ArenaClass;
}

function later(ticks, action, key = null) {
  core.TaskManager.submit(new (class extends core.Task {
    constructor() { super(ticks, key, false); }
    execute() { this.stop(); try { action(); } catch (error) { api.log("error", { error: String(error?.stack ?? error) }); } }
  })());
}

function standable(area, location) {
  try {
    const clip = core.RegionManager.getClipping(location.getX(), location.getY(), location.getZ(), area);
    return (clip & (LOC_ON_TILE | FLOOR_BLOCKED | core.RegionManager.BLOCKED_TILE)) === 0;
  } catch (_e) { return false; }
}

/** The nearest standable tile to a real-map tile, inside the arena copy. */
function openTile(area, [x, y, z]) {
  for (let r = 0; r < 12; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const tile = area.at([x + dx, y + dy, z]);
        if (standable(area, tile)) return tile;
      }
    }
  }
  return area.at([x, y, z]);
}

const isVorago = (npc) => fights.has(npc);
const alive = (m) => m && m.getHitpoints() > 0 && m.isRegistered?.() !== false;
const dist = (a, b) => Math.max(Math.abs(a.getX() - b.getX()), Math.abs(a.getY() - b.getY()));
const rand = (max) => core.Misc.randomInclusive(0, max);

function playersIn(npc) {
  const area = npc.getPrivateArea?.() ?? npc.getArea?.();
  return (area?.getPlayers?.() ?? []).filter((p) => alive(p));
}

/** Distance from Vorago's footprint, not his south-west tile. */
function distFrom(npc, player) {
  const size = npc.getSize?.() ?? 4;
  const l = npc.getLocation(), p = player.getLocation();
  const dx = Math.max(l.getX() - p.getX(), 0, p.getX() - (l.getX() + size - 1));
  const dy = Math.max(l.getY() - p.getY(), 0, p.getY() - (l.getY() + size - 1));
  return Math.max(dx, dy);
}

function furthest(npc) {
  let best = null;
  for (const p of playersIn(npc)) if (!best || distFrom(npc, p) > distFrom(npc, best)) best = p;
  return best;
}

function damage(player, amount) {
  if (amount <= 0 || !alive(player)) return;
  player.getCombat().getHitQueue().addPendingDamage([new core.HitDamage(amount, core.HitMask.RED)]);
}

function tileGraphic(npc, gfx, tile) {
  const viewer = playersIn(npc)[0];
  viewer?.getPacketSender().sendGlobalGraphic(new core.Graphic(gfx, 0), tile);
}

function bombAt(npc, target, gfx, homing, tile = target.getLocation()) {
  new core.Projectile(
    core.Projectile.centreOf(npc), new core.Location(tile.getX(), tile.getY(), tile.getZ()), homing ? target : null,
    gfx, BOMB_FLIGHT.delay, BOMB_FLIGHT.duration, BOMB_FLIGHT.startHeight, BOMB_FLIGHT.endHeight, npc.getPrivateArea?.(),
  ).withAngle(BOMB_FLIGHT.angle).sendProjectile();
}

function blueBomb(npc) {
  const target = furthest(npc);
  if (!target) return;
  bombAt(npc, target, GFX.blueBomb, true);
  later(BOMB_LAND_TICKS, () => {
    if (!alive(npc) || !alive(target)) return;
    target.performGraphic(new core.Graphic(GFX.blueImpact, 0, 100));
    damage(target, rand(MAX.blueBomb));
  });
}

function redBomb(npc) {
  const target = furthest(npc);
  if (!target) return;
  npc.forceChat?.("Feel the weight of the earth!");
  const groundTile = target.getLocation().clone ? target.getLocation().clone() : target.getLocation();
  bombAt(npc, target, GFX.redBomb, true);
  bombAt(npc, target, GFX.blueBomb, false, groundTile);
  later(BOMB_LAND_TICKS, () => {
    if (!alive(npc)) return;
    if (alive(target)) {
      const near = playersIn(npc).filter((p) => p !== target && dist(p.getLocation(), target.getLocation()) <= 1).length;
      target.performGraphic(new core.Graphic(GFX.redImpact, 0, 0));
      damage(target, MAX.redBase + MAX.redPerPlayer * near);
      target.sendMessage("<col=ff3030>Vorago's red bomb crashes into you!</col>");
    }
    tileGraphic(npc, GFX.blueImpact, groundTile);
    for (const p of playersIn(npc)) {
      if (dist(p.getLocation(), groundTile) <= 1) damage(p, rand(MAX.groundBlue));
    }
  });
}

function entrySlam(npc) {
  npc.performAnimation(new core.Animation(ANIM.slam));
  npc.forceChat?.("Come, then. Let us see what you are made of.");
  later(2, () => {
    if (!alive(npc)) return;
    for (const p of playersIn(npc)) {
      damage(p, Math.max(0, Math.min(p.getHitpoints() - 1, Math.floor(p.getHitpoints() * 0.7))));
      p.sendMessage("<col=ff3030>Vorago slams the ground as you arrive!</col>");
    }
  });
}

function combatClass() {
  const { CombatMethod, CombatType, PendingHit, Animation } = core;
  return class VoragoCombatMethod extends CombatMethod {
    constructor() {
      super();
      this.action = "none";
    }
    type() { return CombatType.MELEE; }
    attackDistance() { return 15; }
    attackSpeed() { return ATTACK_SPEED; }

    start(character, target) {
      const state = fights.get(character);
      if (!state || state.wornDown || !state.started) { this.action = "none"; return; }
      state.attacks++;
      const inReach = distFrom(character, target) <= 1;
      if (state.attacks % RED_EVERY === 0) {
        this.action = "red";
      } else {
        const roll = rand(inReach ? 2 : 0);
        this.action = !inReach ? "blue" : ["swipe", "blue", "both"][roll];
      }
      const anim = { swipe: rand(1) ? ANIM.swipe : ANIM.punch, both: ANIM.throwBlue, blue: ANIM.throwBlue, red: ANIM.throwRed }[this.action];
      character.performAnimation(new Animation(anim));
      if (this.action === "red") redBomb(character);
      if (this.action === "blue" || this.action === "both") blueBomb(character);
    }

    hits(character, target) {
      if (this.action !== "swipe" && this.action !== "both") return [];
      if (distFrom(character, target) > 1) return [];
      const hit = new PendingHit(character, target, this, 0);
      core.CombatFactory.applyStyleDamage?.(hit, MAX.swipe);
      // the swipe splashes onto players beside its target
      for (const p of playersIn(character)) {
        if (p !== target && dist(p.getLocation(), target.getLocation()) <= 1) damage(p, rand(MAX.swipeSplash));
      }
      return [hit];
    }

    finished() {}
  };
}

/** Install his npc bundle (definition archives, as NexAod does for the Angel of Death). */
function install() {
  const mine = BUNDLES.map((name) => JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "data", "definitions", name), "utf8")));
  const ids = new Set(mine.map((b) => b.id));
  const others = core.CacheDefinitions.getDefinitionArchiveBundles().filter((b) => !ids.has(b.id));
  const request = { bundles: [...others, ...mine], handled: false, error: null };
  api.emitCustomEvent("definition-archives:install", request);
  if (!request.handled) console.warn("[vorago] npc not installed:", request.error ?? "no handler");
  else console.info(`[vorago] installed Vorago (npc ${NPC_ID})`);
  define();
}

/**
 * His own server definition: appended npcs otherwise get the shared default (human block/death
 * animations), which would play human frames on his RS3 skeleton. Re-applied on every spawn in case a
 * later definition install cleared it.
 */
function define() {
  const { NpcDefinition, CacheDefinitions } = core;
  const current = NpcDefinition.definitions?.get?.(NPC_ID);
  if (current?.__vorago) return;
  const base = NpcDefinition.forId(STATS_FROM);
  const definition = Object.assign(Object.create(Object.getPrototypeOf(base)), base);
  let cached = null;
  try { cached = CacheDefinitions.getNpc(NPC_ID); } catch (_e) { /* not installed */ }
  Object.assign(definition, {
    id: NPC_ID, name: "Vorago", size: SIZE,
    actions: cached?.actions ? [...cached.actions] : base.actions,
    stats: Array.isArray(base.stats) ? [...base.stats] : base.stats,
    attackAnim: ANIM.swipe, defenceAnim: ANIM.block, deathAnim: ANIM.death,
    cacheHydrated: true, aggressive: false, __vorago: true,
  });
  NpcDefinition.definitions.set(NPC_ID, definition);
}

function spawnVorago(area) {
  const [x, y, z] = VORAGO_START;
  const at = openTile(area, [x, y, z]);
  define();
  const npc = api.spawnNpc({ id: NPC_ID, x: at.getX(), y: at.getY(), z: at.getZ(), wanderRadius: 0 });
  if (!npc) return null;
  npc.__skipDefaultRespawn = true;
  area.add(npc);
  area.boss = npc;
  npc.setMultiCombat?.(true);
  npc.setMaxHitpoints?.(HITPOINTS);
  npc.setHitpoints(HITPOINTS);
  npc.performAnimation(new core.Animation(ANIM.rise));
  fights.set(npc, { attacks: 0, wornDown: false, started: false, done: false });
  return npc;
}

function startFight(npc) {
  const state = fights.get(npc);
  if (!state || !alive(npc)) return;
  state.started = true;
  entrySlam(npc);
  const target = playersIn(npc)[0];
  if (target) later(3, () => alive(npc) && npc.getCombat().attack(target));
}

function wearDown(npc) {
  const state = fights.get(npc);
  state.wornDown = true;
  npc.getCombat().reset?.();
  npc.performAnimation(new core.Animation(ANIM.kneel));
  npc.forceChat?.("Enough...");
  // hold the crouch: his idle would stand him back up once the kneel ends
  const hold = () => {
    if (!fights.get(npc)?.wornDown || fights.get(npc)?.done || !alive(npc)) return;
    npc.performAnimation(new core.Animation(ANIM.kneeling));
    later(2, hold);
  };
  later(4, hold);
  for (const p of playersIn(npc)) {
    p.sendMessage("<col=ffb000>Vorago is worn down! Hit him to climb on and pry a piece of the Maul of Omens free.</col>");
  }
}

function finishPhase(npc, player) {
  const state = fights.get(npc);
  if (!state || state.done) return;
  state.done = true;
  npc.performAnimation(new core.Animation(ANIM.death));
  for (const p of playersIn(npc)) {
    p.sendMessage(`<col=00ff80>${player.getUsername?.() ?? "Someone"} climbs Vorago and frees a piece of the Maul of Omens. Phase 1 complete!</col>`);
  }
  // removed, not killed (no drop table yet), after he has sunk into the ground
  later(SINK_TICKS, () => {
    fights.delete(npc);
    api.removeNpc(npc);
  });
}

/** Keeps him above the worn-down line; the next hit after that is the climb. */
function onHit({ npc, hit }) {
  const state = fights.get(npc);
  if (!state) return;
  const floor = Math.ceil(HITPOINTS * WORN_DOWN_AT);
  if (state.wornDown) {
    hit.setTotalDamage?.(0);
    const attacker = hit.getAttacker?.();
    if (attacker?.isPlayer?.()) finishPhase(npc, attacker.getAsPlayer?.() ?? attacker);
    return;
  }
  const dmg = hit.getTotalDamage?.() ?? 0;
  if (npc.getHitpoints() - dmg <= floor) {
    hit.setTotalDamage?.(Math.max(0, npc.getHitpoints() - floor));
    later(1, () => fights.has(npc) && !fights.get(npc).wornDown && wearDown(npc));
  }
}

function rago(event) {
  const { player } = event;
  const earlier = player.getArea?.();
  if (earlier instanceof core.TemplatedInstanceArea) earlier.leave?.(player, false);
  // The client only receives replaced regions around the player's real tile, and an instance lives
  // elsewhere: stream the arena's region to them before building the copy (as the AoD arena does).
  const regions = core.MapRegionReplacementManager;
  if (!regions.getRegionIds().includes(OSRS_REGION)) regions.replaceMapRegion(OSRS_REGION, REGION_PACK);
  regions.sendReplacementToPlayer(player, OSRS_REGION);
  const area = new (arenaClass())();
  area.enter(player);
  player.moveTo(openTile(area, PLAYER_START));
  player.sendMessage("You enter the Borehole: Vorago's phase 1 arena. Logging out or teleporting away ends it.");
  const npc = spawnVorago(area);
  if (!npc) { player.sendMessage("Vorago could not be spawned."); return true; }
  later(RISE_TICKS + 1, () => startFight(npc));
  return true;
}

module.exports = {
  name: "Vorago",
  register(pluginApi) {
    api = pluginApi;
    core = api.core;
    api.onServerStartup(() => {
      try { install(); } catch (e) { console.warn("[vorago] install failed:", e?.message ?? e); }
    });
    api.registerNpcCombatMethodProvider([NPC_ID], combatClass(), { singleton: false });
    api.onNpcHitModify(onHit);
    api.registerCommand("rago", rago, core.PlayerRights.DEVELOPER, "Vorago phase 1 test: fight him in a private arena");
    // ::ragoanim <seq>: Vorago in your lair plays that animation (and stops fighting for 10 ticks).
    // Takes a custom seq (60200-60267) or his RS3 seq id (20316-20383).
    api.registerCommand("ragoanim", (event) => {
      let seq = Number((event.parts ?? [])[1]);
      if (seq >= 20316 && seq <= 20383) seq = seqOf(seq);
      if (!Object.values(ANIM).includes(seq)) {
        event.player.sendMessage(`Ported animations: ${Object.entries(ANIM).map(([k, v]) => `${k} ${v}`).join(", ")}`);
        return true;
      }
      const area = event.player.getArea?.();
      const npc = area?.boss;
      if (!npc || !fights.has(npc) || !Number.isInteger(seq)) { event.player.sendMessage("Use ::ragoanim <animation id> in a ::rago lair."); return true; }
      const state = fights.get(npc);
      state.started = false;
      npc.getCombat().reset?.();
      npc.performAnimation(new core.Animation(seq));
      event.player.sendMessage(`Vorago plays animation ${seq}.`);
      later(10, () => { state.started = true; });
      return true;
    }, core.PlayerRights.DEVELOPER, "Vorago test: play an animation on him");
  },
};
