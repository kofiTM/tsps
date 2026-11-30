"use strict";

/**
 * Server custom (kofi, 2026-11-06): the Tombs of Amascut bots on the Path of Crondis - the Test of
 * Resourcefulness (Crondis.TombsOfAmascut.js) and Zebak (Zebak.TombsOfAmascut.js), played as the Wiki has them.
 * Run from Bots.TombsOfAmascut.js each tick for a bot in one of the two rooms; nothing in the rooms themselves
 * is changed (they're read, and their own actions called as a player's clicks would).
 *
 * Crossing (as the Theatre's bots: "a moment later each walks to where they crossed and follows them through"):
 * the owner's last tile outside the room's challenge floor is where they crossed; each bot, CROSS_DELAY ticks on,
 * walks there and passes the barrier (Room.passBarrier, Quick-Pass). A teleport crystal (the owner landed far
 * from where they were) is followed by its crystal (Room.useTeleportCrystal).
 *
 * Test of Resourcefulness (Wiki: Path of Crondis; Crocodile (Tombs of Amascut)):
 * - The palm needs 175 water and 125 more for each extra player; a container holds 100.
 * - The hazards: spear statues (rows of 10 either side of each lane) and acid trails running from the spear rows
 *   to the waterfalls. Carriers take the server's own route there and back (as a click does; a hand-made lane
 *   route of mine ran them in circles, kofi 21:51), each first picking its container up off the floor.
 * - Crocodiles go for (1) anyone carrying water within 3 tiles, (2) the palm while it has water, (3) someone
 *   without a container who hit them; one hit on a carrier spills half. Someone holding an EMPTY container who
 *   hits one is never attacked back. So: one bot (the ranger) keeps an empty container and kills crocodiles,
 *   nearest the palm first; carriers keep more than 3 tiles from any awake crocodile while carrying water.
 * - Carriers each take a different full waterfall (an emptied one refills a while later), fill, and run the
 *   lane back to the palm and water it.
 *
 * Zebak (Wiki: Zebak; Tombs of Amascut/Strategies):
 * - Ranged is best (the Twisted bow strongest at Zebak): everyone on the bow, the mage on Tumeken's shadow.
 * - His bite only reaches those beside him: they stand back, east of x STAND_MIN_X, in the bow's range.
 * - His volley is magic or ranged: the burst shows which, three ticks before it lands - the protection prayer
 *   follows it (Protect from Magic also stops his blood barrage).
 * - The roar (jugs and rocks): shelter in the three tiles east of a rock before the scream; if those are all
 *   poisoned, one rolls a jug into the rock (a broken jug washes the poison off round it).
 * - Tidal waves: each row has a gap; they step into it before the row reaches them.
 * - Never stand on acid; off it at once.
 */

const Shared = require("./Shared.TombsOfAmascut");

// ------------------------------------------------------------------ the rooms' own values (read from them)

/** Crondis.TombsOfAmascut.js */
const CONTAINER = 27295;
const WATERFALL_FULL = 45398;
const WATERFALLS = [
  { x: 3926, y: 5250, front: { x: 3926, y: 5251 } }, { x: 3940, y: 5250, front: { x: 3940, y: 5251 } },
  { x: 3926, y: 5306, front: { x: 3926, y: 5305 } }, { x: 3940, y: 5306, front: { x: 3940, y: 5305 } },
];
/** The row between the spear rows where a lane meets the palm's floor. */
const PALM_ROW_Y = 5279;
const CROCODILE_SIGHT = 3;
/** A carrier keeps this far from an awake crocodile (more than its sight). */
const CROCODILE_KEEP_AWAY = CROCODILE_SIGHT + 2;

/** Zebak.TombsOfAmascut.js */
const GRAPHIC_MAGIC_BURST = 2186;
const GRAPHIC_RANGED_BURST = 2185;
const GROUND_MIN = { x: 3926, y: 5398 };
const GROUND_MAX = { x: 3942, y: 5418 };
const WAVE_MIN_X = 3923;
const WAVE_MAX_X = 3943;
/** Out of his bite (he lies at x 3918-3926) and in the bow's range of 10. */
const STAND_MIN_X = 3932;
const STAND_MAX_X = 3936;
const STAND_MIN_Y = 5403;
const STAND_MAX_Y = 5413;
/** How long a bot swims before it climbs out where it is (the rock steps). */
const SWIM_CLIMB_TICKS = 5;
/**
 * The roar, on the room's own clock (Zebak boulderSpecial: screams 36, 38 and 40 ticks after it starts): shelter is
 * taken from SHELTER_FROM ticks in and left at SHELTER_UNTIL (kofi 23:27: never got there - the bots' own count drifted).
 */
const SHELTER_FROM = 22;
const SHELTER_UNTIL = 42;
/** How far a jug rolls (Zebak JUG_ROLL_TILES). */
const JUG_ROLL_TILES = 8;

/** Ticks after their owner crosses before each follows (the Theatre's ENTRY_STAGGER, a little more to walk there). */
// All through with the owner at once (kofi 00:09), not a few ticks apart.
const CROSS_DELAY = [0, 0];
/** Below this share of hitpoints, a brew; below this prayer, a Sanfew. */
const EAT_AT = 0.55;
const PRAY_AT = 25;
const CONSUME_TICKS = 3;

/** The three-way switch (Gear.TombsOfAmascut: each style's whole set, the Lightbearer always on). */
const Gear = require("./Gear.TombsOfAmascut");

let core = null;
let note = () => {};

const randomInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const tileKey = (x, y) => `${x},${y}`;
const reach = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

function init(pluginCore, log) {
  core = pluginCore;
  note = log;
  Gear.init(pluginCore);
}

function tileOf(entity) {
  const at = entity.getLocation();
  return { x: at.getX(), y: at.getY(), z: at.getZ() };
}

function item(name) {
  return core.ItemIdentifiers[name];
}

function think(bot, text) {
  note(`  ${bot.getUsername()} (${bot.__toaRole}): ${text}`);
}

function walk(bot, tile) {
  const at = tileOf(bot);
  if (at.x === tile.x && at.y === tile.y) return false;
  if (bot.__toaWalkTo === tileKey(tile.x, tile.y) && bot.getMovementQueue().isMovings?.()) return true;
  bot.__toaWalkTo = tileKey(tile.x, tile.y);
  core.PathFinder.calculateWalkRoute(bot, tile.x, tile.y);
  return true;
}

function at(bot, tile) {
  const here = tileOf(bot);
  return here.x === tile.x && here.y === tile.y;
}

// ------------------------------------------------------------------ gear, prayers, supplies

function slotOf(bot, id) {
  const items = bot.getInventory().getItems();
  for (let slot = 0; slot < items.length; slot++) if (items[slot]?.getId?.() === id) return slot;
  return -1;
}

function pray(bot, names) {
  const { PrayerHandler, Skill } = core;
  if (bot.getSkillManager().getCurrentLevel(Skill.PRAYER) <= 0) return;
  for (const name of names) {
    const prayer = PrayerHandler[name];
    if (prayer != null && !PrayerHandler.isActivated(bot, prayer)) PrayerHandler.activatePrayerPrayerId(bot, prayer);
  }
}

/** A dose of the first potion it has of `prefix` (4 down to 1), as a click on it. */
function sip(bot, prefix) {
  for (const dose of [1, 2, 3, 4]) {
    const id = core.ItemIdentifiers[`${prefix}_${dose}_`];
    if (!Number.isInteger(id)) continue;
    const slot = slotOf(bot, id);
    if (slot < 0) continue;
    core.ItemActionPacketListener.handleAction(bot, core.Inventory.INTERFACE_ID, id, slot, 1);
    return true;
  }
  return false;
}

/** A brew when low, a Sanfew when its prayer runs low (as the Theatre's consume). */
function consume(team, bot) {
  if (team.tick < (bot.__toaConsumeAt ?? 0)) return false;
  const { Skill } = core;
  const skills = bot.getSkillManager();
  const hp = bot.getHitpoints() / Math.max(1, skills.getMaxLevel(Skill.HITPOINTS));
  if (hp < EAT_AT && sip(bot, "SARADOMIN_BREW")) {
    bot.__toaConsumeAt = team.tick + CONSUME_TICKS;
    think(bot, `hp ${bot.getHitpoints()} - a brew`);
    return true;
  }
  if (skills.getCurrentLevel(Skill.PRAYER) < PRAY_AT && sip(bot, "SANFEW_SERUM")) {
    bot.__toaConsumeAt = team.tick + CONSUME_TICKS;
    think(bot, "low prayer - a sanfew");
  }
  return false;
}

// ------------------------------------------------------------------ crossing

/**
 * Where the owner crossed into this room's challenge (their last tile outside it), and whether by a crystal.
 * Read each tick before the bots act.
 */
function watchOwner(team, room) {
  const owner = team.owner;
  const state = (room.__toaBots = room.__toaBots ?? {});
  const inside = room.inChallenge(owner);
  const here = tileOf(owner);
  if (!inside) {
    state.outside = here;
    return state;
  }
  if (!state.crossed && state.outside) {
    state.crossed = { from: state.outside, crystal: reach(state.outside, here) > 3, at: team.tick };
    note(`  ${owner.getUsername()} crossed into ${room.key} ${state.crossed.crystal ? "by the crystal" : `at ${state.outside.x},${state.outside.y}`}`);
    for (const bot of team.bots) bot.__toaCrossAt = team.tick + randomInt(...CROSS_DELAY);
  }
  return state;
}

/** After its owner into the challenge: to where they crossed and through, or by the crystal. */
function cross(team, room, bot, crossed) {
  if (room.inChallenge(bot)) return false;
  if (team.tick < (bot.__toaCrossAt ?? 0)) return true;
  if (crossed.crystal && room.useTeleportCrystal) {
    room.useTeleportCrystal(bot, true);
    think(bot, `through by the crystal into ${room.key}`);
    return true;
  }
  const from = crossed.from;
  // Straight to where the owner crossed and through, the same tick (kofi 00:09: instantly, not one at a time).
  if (!at(bot, from)) bot.moveTo(Shared.loc({ x: from.x, y: from.y, z: from.z ?? tileOf(bot).z }));
  // The barrier is the next tile on, the way the owner went (walkThrough: two tiles across it).
  const inside = room.def.challenge ?? room.def.bounds;
  const towardX = (inside.x ?? inside.minX) < from.x ? from.x - 1 : from.x + 1;
  room.passBarrier(bot, { x: towardX }, true);
  think(bot, `through the barrier into ${room.key}`);
  return true;
}

// ------------------------------------------------------------------ Test of Resourcefulness

function isCrondisPuzzle(room) {
  return room?.key === "CRONDIS_PUZZLE";
}

function isZebak(room) {
  return room?.key === "CRONDIS_BOSS";
}

/**
 * Who does what (kofi 22:03: two crocodile killers, one wasn't enough): the ranger and the mage kill crocodiles,
 * the melee carry water. The killers carry water too while no crocodile is alive (none come for the first wave,
 * 46-50 ticks in) - at least one run each as the room begins.
 */
const KILLER_ROLES = ["rdps", "bowfa", "mage"];
/** A crocodile this near the palm is a threat (it's drinking or about to); and how many killers answer one. */
const PALM_THREAT = 4;
const RESPONDERS = 2;
/** After the first wave, a killer's water run only with the next wave at least this far off (a run is ~35 ticks). */
const WAVE_GAP_FOR_RUN = 40;

/**
 * How many kill crocodiles (kofi 22:41: "4 mages on the crocs"): up to 4, always leaving at least 2 carrying water -
 * 7 bots: 4 killers and 3 carriers; 4 bots: 2 and 2; 2 bots: 1 and 1. All on Tumeken's shadow (killCrocodiles).
 */
const MAX_KILLERS = 4;
const MIN_CARRIERS = 2;

function crondisRoles(team) {
  const want = Math.max(1, Math.min(MAX_KILLERS, team.bots.length - MIN_CARRIERS));
  // The ranged and mage roles first, then melee to make up the number.
  const ordered = [...team.bots.filter((bot) => KILLER_ROLES.includes(bot.__toaRole)), ...team.bots.filter((bot) => !KILLER_ROLES.includes(bot.__toaRole))];
  const killers = ordered.slice(0, Math.min(want, team.bots.length - 1));
  for (const bot of team.bots) bot.__toaJob = killers.includes(bot) ? "crocodiles" : "water";
}

function palmOf(room) {
  return room.palm && room.palm.getHitpoints?.() > 0 ? room.palm : room.palm ?? null;
}

/** The tile beside the palm on a lane's side, on its row. */
function palmSide(room, laneX) {
  const palm = palmOf(room);
  const p = tileOf(palm);
  const size = palm.getSize?.() ?? 1;
  return laneX < p.x ? { x: p.x - 1, y: p.y + Math.floor(size / 2) } : { x: p.x + size, y: p.y + Math.floor(size / 2) };
}

/** Within NEAR_ENOUGH of the palm's footprint (a click on it from there walks the last steps). */
function besidePalm(room, bot) {
  const palm = palmOf(room);
  const p = tileOf(palm);
  const size = palm.getSize?.() ?? 1;
  const b = tileOf(bot);
  const dx = b.x < p.x ? p.x - b.x : Math.max(0, b.x - (p.x + size - 1));
  const dy = b.y < p.y ? p.y - b.y : Math.max(0, b.y - (p.y + size - 1));
  return Math.max(dx, dy) <= NEAR_ENOUGH;
}

function awakeCrocodiles(room) {
  return [...(room.crocodiles ?? [])].filter((crocodile) => crocodile.getHitpoints() > 0 && crocodile.isRegistered?.() !== false
    && (crocodile.__toaCrocodile?.wakeAt ?? 0) <= Shared.cycle() + 1);
}

function waterfallFull(room, fall) {
  return room.objectAt({ x: fall.x, y: fall.y, z: 0 }, 10)?.getId?.() === WATERFALL_FULL;
}

/**
 * A full waterfall nobody else is heading to, nearest first. `fullOnly`: only a full one (null if none) - to
 * see if it's worth leaving the empty one it's waiting at.
 */
function pickWaterfall(team, room, bot, fullOnly = false) {
  const here = tileOf(bot);
  const claimed = new Set(team.bots.filter((other) => other !== bot).map((other) => other.__toaFall).filter(Boolean));
  // One it couldn't reach lately is left out (unless there's nothing else).
  const bad = bot.__toaBadFalls ?? {};
  const reachable = WATERFALLS.filter((fall) => (bad[`${fall.x},${fall.y}`] ?? 0) <= team.tick);
  const usable = reachable.length ? reachable : WATERFALLS;
  const falls = usable.filter((fall) => waterfallFull(room, fall) && !claimed.has(fall));
  if (fullOnly) return falls[0] ?? null;
  // More carriers than waterfalls (a 7-bot team): once all four are taken, a full one shared, else any.
  const unclaimed = usable.filter((fall) => !claimed.has(fall));
  const fullShared = usable.filter((fall) => waterfallFull(room, fall));
  const pool = falls.length ? falls : unclaimed.length ? unclaimed : fullShared.length ? fullShared : usable;
  // Out at a far end, a waterfall across on the other side can't be walked to there: through the palm's floor
  // and the spears again counts for a lot.
  const farEnd = Math.abs(here.y - PALM_ROW_Y) > 20;
  const cost = (fall) => Math.abs(here.x - fall.x) + Math.abs(here.y - fall.y)
    + (farEnd && laneOf(fall.x) !== laneOf(here.x) ? 60 : 0)
    // ...and one at the room's other end is back through both spear rows: last resort only.
    + (farEnd && Math.sign(fall.y - PALM_ROW_Y) !== Math.sign(here.y - PALM_ROW_Y) ? 200 : 0);
  return pool.sort((a, b) => cost(a) - cost(b))[0] ?? WATERFALLS[0];
}

/**
 * Straight there by the server's own route (as a click on the floor), the room's walls and openings its to
 * know (kofi 21:51: a two-leg lane route of mine sent them back and forth - in circles - when its corner tile
 * wasn't reachable). Stood still STUCK_TICKS short of it: the route's asked for again from a step aside.
 */
const STUCK_TICKS = 6;
/** A waterfall it couldn't reach is left alone this long. */
const BAD_FALL_TICKS = 60;
const NEAR_ENOUGH = 2;
/** As near a waterfall as the floor lets it (within FILL_REACH) and standing still this long: it fills from there. */
const FILL_REACH = 5;
const FILL_FROM_STILL = 2;

function goTo(team, bot, tile) {
  const here = tileOf(bot);
  const moved = !bot.__toaLastTile || bot.__toaLastTile.x !== here.x || bot.__toaLastTile.y !== here.y;
  bot.__toaLastTile = here;
  bot.__toaStill = moved ? 0 : (bot.__toaStill ?? 0) + 1;
  if (bot.__toaStill >= STUCK_TICKS) {
    bot.__toaStill = 0;
    bot.__toaWalkTo = null;
    // Can't get to its waterfall from here (kofi 22:41: Fang Ur Mum stood at the north-east fall trying for the
    // north-west one for 50 s): that one's given up for a while, and another picked.
    const fall = bot.__toaFall;
    if (fall && tile === fall.front) {
      bot.__toaBadFalls = { ...(bot.__toaBadFalls ?? {}), [`${fall.x},${fall.y}`]: team.tick + BAD_FALL_TICKS };
      bot.__toaFall = null;
      think(bot, `can't reach the waterfall at ${fall.x},${fall.y} from ${here.x},${here.y} - another one`);
      return;
    }
    think(bot, `stuck at ${here.x},${here.y} on the way to ${tile.x},${tile.y} - asking the route again`);
    core.PathFinder.calculateWalkRoute(bot, here.x + randomInt(-1, 1), here.y + randomInt(-1, 1));
    return;
  }
  walk(bot, tile);
}

// ------------------------------------------------------------------ the spears and acid (kofi 22:05: water spilled)

/**
 * Crondis.TombsOfAmascut.js's own timings, read the same way (SPEAR_ROWS, SPEAR_DELAYS, checkAcid): the map has the
 * statues 2 tiles wide at x 3925-3926 / 3932-3933 (and 3939-3940 / 3946-3947), so the floor through the spear rows
 * is x 3927-3931 and 3941-3945 - every column there is speared on some rows (the map's loc dump), so it's timing.
 */
const SPEAR_ROWS = [{ x: 3925, y: 5293 }, { x: 3939, y: 5293 }, { x: 3925, y: 5258 }, { x: 3939, y: 5258 }];
const SPEAR_DELAYS = [[0, 2, 4, 6, 8, 0, 2, 4, 6, 8], [0, 3, 6, 9, 2, 0, 3, 6, 9, 2], [2, 1, 1, 0, 0, 2, 2, 1, 1, 0], [0, 1, 2, 3, 4, 4, 3, 2, 1, 0]];
const ACID = 45403;
const ACID_BASES = [{ x: 3941, y: 5257, north: true }, { x: 3927, y: 5257, north: true }, { x: 3941, y: 5303, north: false }, { x: 3927, y: 5303, north: false }];
/** The hazard bands (spear rows and the acid's run) and the tiles just outside them, on each side. */
const BANDS = [
  { minY: 5257, maxY: 5267, palmEdge: 5268, fallEdge: 5256 },
  { minY: 5293, maxY: 5303, palmEdge: 5292, fallEdge: 5304 },
];
const LANES = { west: [3927, 3928, 3929, 3930, 3931], east: [3941, 3942, 3943, 3944, 3945] };
/** Where a carrier goes into a band: the lane column hit only by one side's spears (Statue rows, every other row). */
const LANE_ENTRY = { west: 3928, east: 3942 };
/** A tile is safe if nothing hits it now or in the next SAFE_TICKS (the room and the bots tick in either order). */
const SAFE_TICKS = 2;

function bandOf(y) {
  return BANDS.find((band) => y >= band.minY && y <= band.maxY) ?? null;
}

function laneOf(x) {
  return x < 3935 ? "west" : "east";
}

/** Speared on (x, y) at spearTick `t`. */
function spearAt(x, y, t) {
  for (let index = 0; index < SPEAR_ROWS.length; index++) {
    const row = SPEAR_ROWS[index];
    for (const east of [false, true]) {
      for (let k = 0; k < 5; k++) {
        if (row.y + k * 2 + (east ? 1 : 0) !== y) continue;
        const sx = row.x + (east ? 4 : 2);
        if (x < sx || x > sx + 2) continue;
        const d = SPEAR_DELAYS[index][k + (east ? 5 : 0)];
        if ((d + 4) % 10 === t || (d + 5) % 10 === t || (d + 6) % 10 === t) return true;
      }
    }
  }
  return false;
}

/** Acid passing (x, y) within the next SAFE_TICKS (its trail's tick count as checkAcid reads it), or about to start. */
function acidAt(room, x, y) {
  for (const trail of room.acid ?? []) {
    if (trail.x !== x) continue;
    const along = trail.north ? y - trail.y : trail.y - y;
    if (along < 1 || along > 10) continue;
    const reachAt = 1 + Math.floor((along - 1) / 3);
    for (let ahead = 0; ahead <= SAFE_TICKS; ahead++) {
      const ticks = trail.ticks - ahead;
      if (ticks < 6 - reachAt && ticks >= 6 - reachAt - 2) return true;
    }
  }
  // An acid pool just thrown at a band's edge: its trail starts in 2 ticks - the first few tiles of its column.
  for (const base of ACID_BASES) {
    if (x < base.x || x > base.x + 4) continue;
    const along = base.north ? y - base.y : base.y - y;
    if (along < 1 || along > 4) continue;
    if (room.objectAt({ x, y: base.y, z: 0 }, 10)?.getId?.() === ACID) return true;
  }
  return false;
}

function dangerous(room, x, y) {
  const now = room.spearTick ?? 0;
  for (let ahead = 0; ahead <= SAFE_TICKS; ahead++) if (spearAt(x, y, (now + ahead) % 10)) return true;
  return acidAt(room, x, y);
}

/**
 * Through a band a tile a tick, only onto a tile nothing will hit in the next ticks: straight on, else a step
 * across the lane; nothing safe ahead - it waits where it is if that's safe, else steps to any safe tile beside.
 */
function stepThrough(team, room, bot, towardY) {
  const here = tileOf(bot);
  const lane = LANES[laneOf(here.x)];
  const dy = Math.sign(towardY - here.y) || 1;
  const ok = (x, y) => (bandOf(y) ? lane.includes(x) : true) && Shared.floorFree(room.area, { x, y, z: 0 }) && !dangerous(room, x, y);
  const ahead = [{ x: here.x, y: here.y + dy }, { x: here.x - 1, y: here.y + dy }, { x: here.x + 1, y: here.y + dy }]
    .sort((a, b) => Math.abs(a.x - LANE_ENTRY[laneOf(here.x)]) - Math.abs(b.x - LANE_ENTRY[laneOf(here.x)]));
  const next = ahead.find((tile) => ok(tile.x, tile.y));
  if (next) {
    bot.__toaWaitStep = 0;
    bot.__toaWalkTo = null;
    core.PathFinder.calculateWalkRoute(bot, next.x, next.y);
    return;
  }
  if (!dangerous(room, here.x, here.y)) {
    // Waiting for the spears or acid ahead to pass.
    if ((bot.__toaWaitStep = (bot.__toaWaitStep ?? 0) + 1) === 1) think(bot, `waiting on the spears/acid at ${here.x},${here.y}`);
    bot.getMovementQueue().reset();
    return;
  }
  const around = [];
  for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) if (ox || oy) around.push({ x: here.x + ox, y: here.y + oy });
  const out = around.find((tile) => ok(tile.x, tile.y));
  bot.__toaWalkTo = null;
  if (out) core.PathFinder.calculateWalkRoute(bot, out.x, out.y);
}

/**
 * The pros' run (kofi 22:14: "they just run straight through"): running moves 2 tiles a tick, so from a band's edge
 * row (all even: 5256/5268, 5292/5304) a runner only ever stands on even rows. In these columns the spears that
 * reach them fire only on odd rows, so a straight run is never speared whatever the spear tick (worked out from the
 * room's SPEAR_ROWS/SPEAR_DELAYS for every start tick, both directions, either tick order). Walking is hit in every
 * column - they must run.
 */
const RUN_COLUMN = { south: { west: 3930, east: 3944 }, north: { west: 3927, east: 3941 } };
/** Both never-speared run columns in each lane (the same spear sums: either column of the pair is safe whenever). */
const RUN_COLUMNS = { south: { west: [3930, 3931], east: [3944, 3945] }, north: { west: [3927, 3928], east: [3941, 3942] } };
/** At most this many ticks waiting at the edge for the acid (kofi 22:59: water spilled to acid, but no long waits). */
const ACID_WAIT_MAX = 3;
/**
 * The acid (thrown every 5 ticks, its trail 2 ticks later): set off just after a throw (acidTicks 4-5 left), so the
 * next trail starts after the 6-tick run is over, and only with no trail already coming down the column.
 */
const ACID_GO_FROM = 4;
const RUN_TICKS = 6;
/** Below this run energy a runner drinks its extended stamina (walking breaks the timing). */
const RUN_ENERGY_MIN = 40;

function bandName(band) {
  return band === BANDS[0] ? "south" : "north";
}

/**
 * No acid will touch the runner on its run (kofi 22:22: a blanket "wait for a fresh throw" kept them at the edge up
 * to 16 s). Every trail that can be in column x during the run, simulated tick by tick against where the runner
 * will be (checkAcid's window, either tick order): those already running, a pool just thrown (its trail in 1-2
 * ticks), and the next throw (acidTicks on, its trail 2 ticks after - in any column, so assumed in this one).
 */
function acidClearRun(room, x, from, to) {
  const dy = Math.sign(to - from);
  const band = bandOf(from + dy);
  const base = ACID_BASES.find((b) => x >= b.x && x <= b.x + 4 && bandOf(b.north ? b.y + 1 : b.y - 1) === band);
  // Trails as { y, north, ticks at the run's start, startsIn }.
  const trails = [];
  for (const trail of room.acid ?? []) if (trail.x === x) trails.push({ y: trail.y, north: trail.north, ticks: trail.ticks, startsIn: 0 });
  if (base) {
    if (room.objectAt({ x, y: base.y, z: 0 }, 10)?.getId?.() === ACID) {
      for (const startsIn of [1, 2]) trails.push({ y: base.y, north: base.north, ticks: 6, startsIn });
    }
    const next = room.acidTicks ?? 5;
    for (const startsIn of [next + 1, next + 2, next + 3]) trails.push({ y: base.y, north: base.north, ticks: 6, startsIn });
  }
  for (const trail of trails) {
    let y = from;
    for (let j = 0; j <= RUN_TICKS + 1; j++) {
      if (j >= trail.startsIn) {
        const along = trail.north ? y - trail.y : trail.y - y;
        if (along >= 1 && along <= 10) {
          const r = 1 + Math.floor((along - 1) / 3);
          const age = j - trail.startsIn;
          for (const ticks of [trail.ticks - age, trail.ticks - age - 1]) if (ticks < 6 - r && ticks >= 6 - r - 2) return false;
        }
      }
      for (let step = 0; step < 2 && y !== to; step++) y += dy;
    }
  }
  return true;
}

/**
 * To `target` with any band in the way crossed as the pros do: to the band's edge on its run column, wait there
 * for the acid's gap, then one straight run to the far edge. A runner stopped inside a band (pushed, blocked)
 * falls back to a tile at a time (stepThrough).
 */
function travel(team, room, bot, target) {
  const here = tileOf(bot);
  const inBand = bandOf(here.y);
  if (inBand) {
    if (bot.__toaRunning && bot.getMovementQueue().isMovings?.()) return;
    // In a band without a run going (its route to the edge clipped a row in, kofi 22:44: they "walked back" a tile a
    // tick): a run from here to the far side on the run column, tanking whatever hits - never the slow step-through.
    const farY = target.y > here.y ? inBand.maxY + 1 : inBand.minY - 1;
    // The exit on a run column it can stand on (one by a statue isn't), nearest first (kofi 22:59: stuck at 3929,5257).
    const columns = [...RUN_COLUMNS[bandName(inBand)][laneOf(here.x)]].sort((a, b) => Math.abs(a - here.x) - Math.abs(b - here.x));
    const x = columns.find((cx) => Shared.floorFree(room.area, { x: cx, y: farY, z: 0 })) ?? columns[0];
    if (!bot.isRunningReturn?.()) bot.setRunning(true);
    bot.__toaRunning = true;
    bot.__toaWalkTo = null;
    core.PathFinder.calculateWalkRoute(bot, x, farY);
    think(bot, `inside the ${bandName(inBand)} spears at ${here.x},${here.y} - running out on x ${x}`);
    return;
  }
  // Set off this tick and not yet past the edge row: leave the run be.
  if (bot.__toaRunning && bot.getMovementQueue().isMovings?.()) return;
  bot.__toaRunning = false;
  const lane = laneOf(Math.abs(target.y - PALM_ROW_Y) > Math.abs(here.y - PALM_ROW_Y) ? target.x : here.x);
  const crossing = BANDS.find((band) => (here.y < band.minY && target.y >= band.minY) || (here.y > band.maxY && target.y <= band.maxY));
  if (!crossing) {
    goTo(team, bot, target);
    return;
  }
  const edgeY = here.y > crossing.maxY ? crossing.maxY + 1 : crossing.minY - 1;
  const farY = edgeY === crossing.minY - 1 ? crossing.maxY + 1 : crossing.minY - 1;
  const columns = RUN_COLUMNS[bandName(crossing)][lane].filter((cx) => Shared.floorFree(room.area, { x: cx, y: edgeY, z: 0 }));
  const pair = columns.length ? columns : [RUN_COLUMN[bandName(crossing)][lane]];
  const onEdge = here.y === edgeY && pair.includes(here.x);
  if (!onEdge) {
    // To the nearer of the pair's edge tiles.
    const nearest = [...pair].sort((a, b) => Math.abs(a - here.x) - Math.abs(b - here.x))[0];
    goTo(team, bot, { x: nearest, y: edgeY });
    return;
  }
  // At the edge: running, with energy (Gear.keepRunning drinks the stamina).
  if (!bot.isRunningReturn?.()) bot.setRunning(true);
  // Its column clear of acid: off it goes. Else the other's: a step across (same row, so the run keeps its rows).
  // Neither: a tick or two's wait, never more than ACID_WAIT_MAX - then it goes anyway.
  const other = pair.find((cx) => cx !== here.x);
  const clearHere = acidClearRun(room, here.x, edgeY, farY);
  if (!clearHere && other !== undefined && acidClearRun(room, other, edgeY, farY)) {
    bot.__toaWalkTo = null;
    core.PathFinder.calculateWalkRoute(bot, other, edgeY);
    return;
  }
  bot.__toaWaitStep = clearHere ? 0 : (bot.__toaWaitStep ?? 0) + 1;
  if (!clearHere && bot.__toaWaitStep <= ACID_WAIT_MAX) {
    bot.getMovementQueue().reset();
    return;
  }
  const x = here.x;
  bot.__toaWaitStep = 0;
  bot.__toaRunning = true;
  bot.__toaWalkTo = null;
  core.PathFinder.calculateWalkRoute(bot, x, farY);
  think(bot, `running the ${bandName(crossing)} spears straight through on x ${x} (spear tick ${room.spearTick}, acid in ${room.acidTicks})`);
}

/** The floor's water containers (Crondis CONTAINER_TILES), as each player sees their own pair. */
const CONTAINER_TILES = [{ x: 3934, y: 5273 }, { x: 3938, y: 5287 }];

/** Its container off the floor first, as a player picks theirs up (kofi: "they didn't get the bowls"). */
function fetchContainer(team, room, bot) {
  const here = tileOf(bot);
  const tile = [...CONTAINER_TILES].sort((a, b) => reach(a, here) - reach(b, here))[0];
  if (reach(here, tile) > 1) {
    goTo(team, bot, tile);
    return;
  }
  if (bot.getInventory().getFreeSlots() < 1) {
    // No room (it shouldn't happen: the kits keep a slot) - a brew drunk to make one.
    sip(bot, "SARADOMIN_BREW");
    return;
  }
  bot.getInventory().adds(CONTAINER, 1);
  think(bot, "picked up a water container");
}

/** Every 10 ticks in the puzzle, where it is and what it's after (the bot log). */
function logPuzzle(team, room, bot) {
  if (team.tick % 10 !== 0) return;
  const here = tileOf(bot);
  const goal = bot.__toaJob === "crocodiles" ? `crocodiles (${room.crocodiles?.size ?? 0})`
    : room.waterOf(bot) > 0 ? `palm with ${room.waterOf(bot)}` : bot.__toaFall ? `waterfall ${bot.__toaFall.x},${bot.__toaFall.y}` : "-";
  think(bot, `@${here.x},${here.y} hp ${bot.getHitpoints()} -> ${goal}; palm ${room.watered}/${room.goal}`);
}

function crondisPuzzle(team, room, bot) {
  if (!room.isStarted()) return false;
  logPuzzle(team, room, bot);
  if (!bot.getInventory().contains(CONTAINER)) {
    fetchContainer(team, room, bot);
    return true;
  }
  consume(team, bot);
  if (bot.__toaJob === "crocodiles") return killCrocodiles(team, room, bot);
  return carryWater(team, room, bot);
}

/**
 * The crocodile killer: an empty container (they never bite back), on Tumeken's shadow (kofi 21:56: the bow was
 * too slow - it's weak on their Magic of 30, and their magic defence is +5, so the shadow kills one fast). The one
 * nearest a carrier with water first, then nearest the palm.
 */
function killCrocodiles(team, room, bot) {
  Gear.wearStyle(bot, "mage");
  pray(bot, [Gear.offensivePrayer(bot, "mage")]);
  // Watering first (kofi 22:45): with water it always delivers it.
  if (room.waterOf(bot) > 0) return carryWater(team, room, bot);
  const target = crocodileFor(team, room, bot);
  if (!target) {
    if (bot.__toaHunting) {
      bot.__toaHunting = false;
      think(bot, "no crocodile for me - back to the water");
    }
    return carryWater(team, room, bot);
  }
  if (!bot.__toaHunting) {
    bot.__toaHunting = true;
    think(bot, "a crocodile of my own - killing it");
  }
  if (bot.getCombat().getTarget?.() !== target) {
    bot.getCombat().attack(target);
    think(bot, `on the crocodile at ${tileOf(target).x},${tileOf(target).y}`);
  }
  return true;
}

/**
 * Each crocodile its own killer (kofi 22:56: they missed one - only two answered, a third drank): every awake one,
 * those at the palm or by a carrier first, gets the nearest killer without water that hasn't one; worked out once a
 * tick for the team. A killer with none carries water.
 */
function crocodileFor(team, room, bot) {
  const state = (room.__toaCrocs = room.__toaCrocs ?? { tick: -1, owner: new Map() });
  if (state.tick !== team.tick) {
    state.tick = team.tick;
    state.owner = new Map();
    const palm = tileOf(palmOf(room));
    const carriers = team.bots.filter((other) => room.waterOf(other) > 0).map(tileOf);
    // Every one alive, waking or not (one killed before it wakes never reaches the palm).
    const crocodiles = [...(room.crocodiles ?? [])].filter((crocodile) => crocodile.getHitpoints() > 0 && crocodile.isRegistered?.() !== false);
    const urgency = (crocodile) => {
      const c = tileOf(crocodile);
      return Math.min(reach(c, palm), ...carriers.map((tile) => reach(tile, c) + 1));
    };
    crocodiles.sort((a, b) => urgency(a) - urgency(b));
    const free = team.bots.filter((other) => other.__toaJob === "crocodiles" && room.waterOf(other) <= 0 && other.getHitpoints() > 0);
    for (const crocodile of crocodiles) {
      if (!free.length) break;
      // The killer already on it keeps it; else the nearest free one.
      const already = free.find((other) => other.getCombat().getTarget?.() === crocodile);
      const c = tileOf(crocodile);
      const killer = already ?? free.sort((a, b) => reach(tileOf(a), c) - reach(tileOf(b), c))[0];
      state.owner.set(killer, crocodile);
      free.splice(free.indexOf(killer), 1);
    }
  }
  return state.owner.get(bot) ?? null;
}

/** A carrier: a full waterfall, fill, back down the lane, water the palm - away from awake crocodiles with water. */
function carryWater(team, room, bot) {
  if (bot.getCombat().getTarget?.()) bot.getCombat().reset();
  const water = room.waterOf(bot);
  if (water > 0) {
    bot.__toaFall = null;
    if (besidePalm(room, bot)) {
      room.waterPalm(bot);
      think(bot, `watered the palm (${water}) - ${room.watered}/${room.goal}`);
      return true;
    }
    // Straight to the palm with it (kofi 22:41: no holding back for crocodiles - tank a bite; the killers clear them).
    // To the palm's side it came from (the route goes round it to the nearest free tile beside it).
    const side = palmSide(room, bot.__toaLane ?? (tileOf(bot).x < 3933 ? 3926 : 3940));
    travel(team, room, bot, side);
    return true;
  }
  let fall = bot.__toaFall;
  const here = tileOf(bot);
  // There: beside it, or as near as the floor lets it get (the south falls can't be walked up to - kofi 21:56,
  // two stood 5 off them for a minute) and still there FILL_FROM_STILL ticks.
  const still = (bot.__toaStill ?? 0) >= FILL_FROM_STILL;
  const atFall = (target) => reach(here, target) <= NEAR_ENOUGH || reach(here, target.front) <= 1
    || (still && reach(here, target) <= FILL_REACH);
  // A full one nobody's after, or keep its own (waiting there for it to fill) - never a new pick every tick.
  // Out at a waterfall end it keeps its own and waits for the refill (fast in a big team) - never off to another end
  // or lane (kofi 23:03: one ran down one side, then back up and down the other). A new pick only near the palm.
  const atAnEnd = fall && Math.abs(here.y - PALM_ROW_Y) > 20;
  const better = !fall || (!atAnEnd && !waterfallFull(room, fall) && pickWaterfall(team, room, bot, true));
  if (better) {
    const next = pickWaterfall(team, room, bot);
    if (next !== fall) {
      fall = bot.__toaFall = next;
      bot.__toaLane = fall.x;
      think(bot, `to the waterfall at ${fall.x},${fall.y}`);
    }
  }
  if (atFall(fall)) {
    if (!waterfallFull(room, fall)) return true;
    room.fillAt(bot, room.objectAt({ x: fall.x, y: fall.y, z: 0 }, 10));
    think(bot, `filled at ${fall.x},${fall.y}`);
    return true;
  }
  travel(team, room, bot, fall.front);
  return true;
}

/**
 * With water and an awake crocodile close (it goes for a carrier within 3): it holds where it is till the killer's
 * cleared it, rather than stepping off and back (kofi 21:57: Shadow Step ran back and forth by the palm). Only
 * one already in its reach is stepped away from, once. HOLD_MAX ticks on it goes in anyway (the palm's drying).
 */
const HOLD_MAX = 12;

function avoidCrocodiles(team, room, bot) {
  const here = tileOf(bot);
  const near = awakeCrocodiles(room).filter((crocodile) => reach(tileOf(crocodile), here) <= CROCODILE_KEEP_AWAY);
  if (!near.length) {
    bot.__toaHeld = 0;
    return false;
  }
  bot.__toaHeld = (bot.__toaHeld ?? 0) + 1;
  if (bot.__toaHeld > HOLD_MAX) return false;
  const closest = near.sort((a, b) => reach(tileOf(a), here) - reach(tileOf(b), here))[0];
  const c = tileOf(closest);
  if (reach(c, here) <= CROCODILE_SIGHT && !bot.__toaStepped) {
    bot.__toaStepped = true;
    const dx = Math.sign(here.x - c.x);
    const dy = Math.sign(here.y - c.y);
    for (const step of [3, 2]) {
      const tile = { x: here.x + dx * step, y: here.y + dy * step, z: here.z };
      if (Shared.floorFree(room.area, tile)) {
        walk(bot, tile);
        return true;
      }
    }
  }
  if (bot.__toaHeld === 1) think(bot, `holding with my water - a crocodile at ${c.x},${c.y}`);
  bot.getMovementQueue().reset();
  bot.__toaWalkTo = null;
  return true;
}

// ------------------------------------------------------------------ Zebak

/** His volley's style, seen at its burst three ticks before it lands (wrapped once on the room). */
/**
 * The roar timed off the room's own special (its boulderSpecial wrapped, as the volleys are): the shelter window
 * opens and shuts on the room's clock, the same one its screams run on. Logged, with who was sheltered at the first.
 */
function watchRoar(room, team) {
  if (room.__toaRoarWatched || typeof room.boulderSpecial !== "function") return;
  room.__toaRoarWatched = true;
  const special = room.boulderSpecial.bind(room);
  room.boulderSpecial = (...args) => {
    const result = special(...args);
    room.__toaShelterNow = false;
    note("  zebak: the roar's started - shelter in " + SHELTER_FROM + " ticks");
    room.later(SHELTER_FROM, () => {
      room.__toaShelterNow = room.roaring === true;
      note("  zebak: shelter now (" + (room.boulders?.length ?? 0) + " rocks, roaring " + room.roaring + ")");
    });
    room.later(36, () => {
      for (const bot of team.bots) {
        if (bot.getHitpoints() <= 0) continue;
        const here = tileOf(bot);
        note("  zebak scream: " + bot.getUsername() + " at " + here.x + "," + here.y + (room.sheltered?.(here.x, here.y) ? " sheltered" : " NOT sheltered"));
      }
    });
    room.later(SHELTER_UNTIL, () => {
      room.__toaShelterNow = false;
    });
    return result;
  };
}

function watchVolleys(room, team) {
  if (room.__toaVolleysWatched || typeof room.burst !== "function") return;
  room.__toaVolleysWatched = true;
  room.__toaVolleys = [];
  const burst = room.burst.bind(room);
  room.burst = (graphicId) => {
    const style = graphicId === GRAPHIC_MAGIC_BURST ? "magic" : graphicId === GRAPHIC_RANGED_BURST ? "ranged" : null;
    if (style) room.__toaVolleys.push({ style, landsAt: Shared.cycle() + 3 });
    return burst(graphicId);
  };
}

/**
 * An owner watching ::invis isn't moved by him (kofi 22:26: the waves dragged them about and threw them into the
 * water): his push (waves and the roar), the throw into the water and the nudge off a landing rock skip them while
 * they're invisible - wrapped once on this room, as watchVolleys. Everyone else (the bots too) as before.
 */
function sparePushes(room, team) {
  if (room.__toaPushesSpared) return;
  room.__toaPushesSpared = true;
  const spared = (player) => player === team.owner && team.ownerInvisible?.() === true;
  for (const name of ["push", "startSwimming", "nudgeOff"]) {
    if (typeof room[name] !== "function") continue;
    const original = room[name].bind(room);
    room[name] = (player, ...rest) => (spared(player) ? undefined : original(player, ...rest));
  }
}

/**
 * An owner watching ::invis isn't in the fight at all (kofi 23:08: Zebak's attacks still hit them): the room's
 * challengePlayers - who its attacks, acid, spears, bites and targeting go to - leaves them out while they're
 * invisible. Wrapped once on this room from here (Zebak and the Crondis puzzle; the rooms' code unchanged).
 */
function spareInvisibleOwner(room, team) {
  if (room.__toaInvisSpared || typeof room.challengePlayers !== "function") return;
  room.__toaInvisSpared = true;
  const original = room.challengePlayers.bind(room);
  room.challengePlayers = (...args) => {
    const players = original(...args);
    if (!team.ownerInvisible?.()) return players;
    return players.filter((player) => player !== team.owner);
  };
}

function overheadFor(room) {
  const now = Shared.cycle();
  room.__toaVolleys = (room.__toaVolleys ?? []).filter((volley) => volley.landsAt >= now);
  const next = room.__toaVolleys[0];
  if (next) room.__toaLastStyle = next.style;
  // Blood barrage (Not Just a Head) is magic: Protect from Magic between volleys unless the last was ranged.
  return (next?.style ?? room.__toaLastStyle ?? "magic") === "magic" ? "PROTECT_FROM_MAGIC" : "PROTECT_FROM_MISSILES";
}

function poisoned(room, x, y) {
  return room.poison?.has(tileKey(x, y)) === true;
}

function onFloor(x, y) {
  return x >= GROUND_MIN.x && x <= GROUND_MAX.x && y >= GROUND_MIN.y && y <= GROUND_MAX.y;
}

function free(room, x, y, taken) {
  return onFloor(x, y) && !poisoned(room, x, y) && !taken.has(tileKey(x, y)) && Shared.floorFree(room.area, { x, y, z: 0 })
    && !(room.boulders ?? []).some((boulder) => { const b = tileOf(boulder); return b.x === x && b.y === y; });
}

function othersTiles(team, bot, field) {
  const taken = new Set([tileKey(tileOf(team.owner).x, tileOf(team.owner).y)]);
  for (const other of team.bots) {
    if (other === bot) continue;
    const spot = other[field];
    taken.add(spot ? tileKey(spot.x, spot.y) : tileKey(tileOf(other).x, tileOf(other).y));
  }
  return taken;
}

function zebakFight(team, room, bot) {
  if (!room.isStarted()) return false;
  const zebak = room.zebak;
  if (!zebak || zebak.getHitpoints() <= 0) return false;
  // Knocked into the water: out by the rock steps where it is.
  if (room.isSwimming?.(bot)) {
    bot.__toaSwim = (bot.__toaSwim ?? 0) + 1;
    if (bot.__toaSwim >= SWIM_CLIMB_TICKS) {
      const here = tileOf(bot);
      room.climbOut(bot, { x: Math.max(GROUND_MIN.x, Math.min(GROUND_MAX.x, here.x)), y: here.y < GROUND_MIN.y ? GROUND_MIN.y - 1 : GROUND_MAX.y + 1 });
      bot.__toaSwim = 0;
      think(bot, "out of the water by the steps");
    }
    return true;
  }
  bot.__toaSwim = 0;
  // Ranged at Zebak for everyone (Wiki: the Twisted bow strongest there; kofi 23:12: no mager, all range).
  const style = "range";
  // Its Zaryte crossbow special armed: the bow stays off till it's fired (zcbSpec).
  if (!bot.__toaZcbArmed) Gear.wearStyle(bot, style);
  pray(bot, [overheadFor(room), Gear.offensivePrayer(bot, style)]);
  // The roar's scream comes 35 ticks into it (Zebak boulderSpecial: screams at 36, 38, 40): shelter only from
  // SHELTER_BEFORE ticks before it - till then off the acid and shooting like any other time.
  // Sheltered only round the screams (36, 38, 40): from SHELTER_BEFORE ticks before the first to just after the last -
  // then straight back to clean tiles (kofi 23:23: hit, then ran for shelter after the screams, through the acid).
  const screamSoon = room.__toaShelterNow === true && room.roaring === true;
  // Off acid before anything else - even a brew (it hurts every tick it's stood in).
  if (!screamSoon && offPoison(team, room, bot)) {
    consume(team, bot);
    return true;
  }
  if (consume(team, bot)) return true;
  if (screamSoon && room.boulders?.length && shelter(team, room, bot)) return true;
  if (room.waves?.size && dodgeWaves(team, room, bot)) return true;
  if (offPoison(team, room, bot)) return true;
  if (toSpot(team, room, bot)) return true;
  if (zcbSpec(team, room, bot, zebak)) return true;
  if (bot.getCombat().getTarget?.() !== zebak) bot.getCombat().attack(zebak);
  return true;
}

/**
 * The Zaryte crossbow's special (kofi 23:16): ruby dragon bolts (e) from Dizana's quiver, the special making the bolt's
 * effect certain - a hit of a share of his current hitpoints, so it's used while he's high (above ZCB_ABOVE). At 75%
 * energy: crossbow on, special on, at him; once the energy's spent (or ZCB_TIMEOUT ticks on) back to its bow.
 */
const ZCB_COST = 75;
const ZCB_ABOVE = 0.4;
const ZCB_TIMEOUT = 6;

function zcbSpec(team, room, bot, target) {
  const energy = bot.getSpecialPercentage?.() ?? 0;
  if (bot.__toaZcbArmed) {
    const fired = energy < bot.__toaZcbFrom;
    if (fired || team.tick - bot.__toaZcbAt > ZCB_TIMEOUT) {
      bot.__toaZcbArmed = false;
      if (bot.isSpecialActivated?.()) core.CombatSpecial.activate(bot);
      Gear.wearStyle(bot, "range");
      think(bot, fired ? "zaryte crossbow spec fired - back to the bow" : "zaryte crossbow spec didn't go - back to the bow");
      return false;
    }
    if (bot.getCombat().getTarget?.() !== target) bot.getCombat().attack(target);
    return true;
  }
  const high = target.getHitpoints() / Math.max(1, target.getMaxHitpoints()) > ZCB_ABOVE;
  if (energy < ZCB_COST || !high) return false;
  Gear.wear(bot, ["ZARYTE_CROSSBOW"]);
  // Not in hand (none carried, or the equip refused): no special this time.
  if (bot.getEquipment().getItems()[core.Equipment.WEAPON_SLOT]?.getId?.() !== core.ItemIdentifiers.ZARYTE_CROSSBOW) return false;
  if (!bot.isSpecialActivated?.()) core.CombatSpecial.activate(bot);
  bot.__toaZcbArmed = true;
  bot.__toaZcbFrom = energy;
  bot.__toaZcbAt = team.tick;
  bot.getCombat().attack(target);
  think(bot, `zaryte crossbow spec (ruby bolts) at ${Math.round(100 * target.getHitpoints() / Math.max(1, target.getMaxHitpoints()))}% hp`);
  return true;
}

/** Its own clean tile east of x STAND_MIN_X (out of his bite, in the bow's range). */
function toSpot(team, room, bot) {
  const spot = bot.__toaZebakSpot;
  const taken = othersTiles(team, bot, "__toaZebakSpot");
  // A wave's gap kept as its spot (dodgeWaves) only while waves are about: after them, back to its standing area
  // (a gap can be in his bite's reach).
  const outOfArea = spot && !room.waves?.size && (spot.x < STAND_MIN_X || spot.x > STAND_MAX_X || spot.y < STAND_MIN_Y || spot.y > STAND_MAX_Y);
  if (!spot || outOfArea || poisoned(room, spot.x, spot.y) || taken.has(tileKey(spot.x, spot.y))) {
    let best = null;
    for (let tries = 0; tries < 30 && !best; tries++) {
      const x = randomInt(STAND_MIN_X, STAND_MAX_X);
      const y = randomInt(STAND_MIN_Y, STAND_MAX_Y);
      if (free(room, x, y, taken)) best = { x, y };
    }
    // The standing area all acid: the nearest clean tile to its middle, wherever it is.
    if (!best) best = cleanTileNear(team, room, bot, { x: Math.round((STAND_MIN_X + STAND_MAX_X) / 2), y: Math.round((STAND_MIN_Y + STAND_MAX_Y) / 2) }, "__toaZebakSpot");
    bot.__toaZebakSpot = best;
    if (!best) return false;
  }
  if (at(bot, bot.__toaZebakSpot)) return false;
  bot.getCombat().clearInteraction?.();
  walk(bot, bot.__toaZebakSpot);
  return true;
}

/**
 * The nearest clean tile to `from` anywhere on the floor (kofi 23:06: the whole team died standing in acid - the wave
 * special throws 16 pools that each spread 3x3, and the old 3-tile search found nothing). Out of his bite's reach
 * (x STAND_MIN_X - 4 and on) first; a clean tile in reach beats standing in acid. Null only if the floor's all acid.
 */
const BITE_SAFE_X = 3928;

function cleanTileNear(team, room, bot, from, field) {
  const taken = othersTiles(team, bot, field);
  let best = null;
  let bestScore = Infinity;
  for (let x = GROUND_MIN.x; x <= GROUND_MAX.x; x++) {
    for (let y = GROUND_MIN.y; y <= GROUND_MAX.y; y++) {
      if (!free(room, x, y, taken)) continue;
      const score = reach({ x, y }, from) + (x < BITE_SAFE_X ? 20 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = { x, y };
      }
    }
  }
  return best;
}

function offPoison(team, room, bot) {
  const here = tileOf(bot);
  if (!poisoned(room, here.x, here.y)) return false;
  const tile = cleanTileNear(team, room, bot, here, "__toaZebakSpot");
  if (!tile) return false;
  bot.__toaZebakSpot = tile;
  bot.getCombat().clearInteraction?.();
  walk(bot, tile);
  if (bot.__toaAcidLogged !== `${tile.x},${tile.y}`) think(bot, `off the acid to ${tile.x},${tile.y}`);
  bot.__toaAcidLogged = `${tile.x},${tile.y}`;
  return true;
}

/** The roar: one of the three tiles east of a rock, clean of acid; if none is clean, a jug rolled into the rock. */
function shelter(team, room, bot) {
  const taken = othersTiles(team, bot, "__toaShelter");
  const here = tileOf(bot);
  const tiles = [];
  for (const boulder of room.boulders) {
    const b = tileOf(boulder);
    for (let dx = 1; dx <= 3; dx++) tiles.push({ x: b.x + dx, y: b.y, rock: b });
  }
  const sheltered = (tile) => room.sheltered?.(tile.x, tile.y) !== false;
  let clean = tiles.filter((tile) => sheltered(tile) && !taken.has(tileKey(tile.x, tile.y)) && !poisoned(room, tile.x, tile.y));
  // A big team (two rocks, six tiles): sharing a clean shelter tile, as players stack there in OSRS.
  if (!clean.length) clean = tiles.filter((tile) => sheltered(tile) && !poisoned(room, tile.x, tile.y));
  clean.sort((a, b) => reach(a, here) - reach(b, here));
  if (clean.length) {
    if (!bot.__toaShelter || bot.__toaShelter.x !== clean[0].x || bot.__toaShelter.y !== clean[0].y) think(bot, `to shelter at ${clean[0].x},${clean[0].y}`);
    bot.__toaShelter = clean[0];
    if (!at(bot, clean[0])) {
      bot.getCombat().clearInteraction?.();
      walk(bot, clean[0]);
    }
    return true;
  }
  // Every shelter tile on acid: roll a jug into a rock (once a jug's on its way, wait in the shelter beside it).
  if (pushJug(team, room, bot)) return true;
  const any = tiles.filter((tile) => !taken.has(tileKey(tile.x, tile.y))).sort((a, b) => reach(a, here) - reach(b, here))[0];
  if (any) {
    bot.__toaShelter = any;
    if (!at(bot, any)) walk(bot, any);
  }
  return true;
}

/** A jug in a straight line (or diagonal) of a rock within its roll, pushed from the far side so it breaks on it. */
function pushJug(team, room, bot) {
  if (team.bots.some((other) => other !== bot && other.__toaPushing)) return false;
  const rolling = [...(room.jugs ?? [])].some((jug) => jug.__toaJug?.direction);
  if (rolling) return false;
  for (const jug of room.jugs ?? []) {
    const j = tileOf(jug);
    for (const boulder of room.boulders) {
      const b = tileOf(boulder);
      const dx = b.x - j.x;
      const dy = b.y - j.y;
      const straight = dx === 0 || dy === 0 || Math.abs(dx) === Math.abs(dy);
      if (!straight || reach(b, j) > JUG_ROLL_TILES || (dx === 0 && dy === 0)) continue;
      const step = { x: Math.sign(dx), y: Math.sign(dy) };
      const from = { x: j.x - step.x, y: j.y - step.y };
      if (!Shared.floorFree(room.area, { ...from, z: 0 })) continue;
      bot.__toaPushing = true;
      if (!at(bot, from)) {
        bot.getCombat().clearInteraction?.();
        walk(bot, from);
        return true;
      }
      room.moveJug(bot, jug, true);
      bot.__toaPushing = false;
      think(bot, `rolled a jug into the rock at ${b.x},${b.y}`);
      return true;
    }
  }
  bot.__toaPushing = false;
  return false;
}

/** The nearest wave row coming at it: into its gap on the same row of tiles before it arrives. */
function dodgeWaves(team, room, bot) {
  const here = tileOf(bot);
  const rows = new Map();
  for (const wave of room.waves) {
    const w = tileOf(wave);
    const north = wave.__toaWave?.north === true;
    const coming = north ? w.y <= here.y : w.y >= here.y;
    if (!coming) continue;
    const row = rows.get(w.y) ?? { y: w.y, north, xs: new Set() };
    row.xs.add(w.x);
    rows.set(w.y, row);
  }
  const next = [...rows.values()].sort((a, b) => Math.abs(a.y - here.y) - Math.abs(b.y - here.y))[0];
  if (!next || Math.abs(next.y - here.y) > 9) return false;
  if (!next.xs.has(here.x)) {
    // Already in its gap with the row still coming (kofi 22:49: they ran back and forth - out of the gap to their
    // spot and back in): it stays, shooting, and the gap's its spot now so nothing walks it back into the row.
    bot.__toaZebakSpot = { x: here.x, y: here.y };
    bot.getMovementQueue().reset();
    bot.__toaWalkTo = null;
    if (room.zebak && bot.getCombat().getTarget?.() !== room.zebak) bot.getCombat().attack(room.zebak);
    return true;
  }
  const taken = othersTiles(team, bot, "__toaWaveSpot");
  let best = null;
  for (let x = WAVE_MIN_X; x <= WAVE_MAX_X; x++) {
    if (next.xs.has(x) || !free(room, x, here.y, taken)) continue;
    if (!best || Math.abs(x - here.x) < Math.abs(best.x - here.x)) best = { x, y: here.y };
  }
  if (!best) return false;
  bot.__toaWaveSpot = best;
  bot.__toaZebakSpot = best;
  bot.getCombat().clearInteraction?.();
  walk(bot, best);
  if (bot.__toaWaveThought !== next.y) think(bot, `wave coming - into its gap at x ${best.x}`);
  bot.__toaWaveThought = next.y;
  return true;
}

// ------------------------------------------------------------------ per tick

/**
 * Each tick for a bot in its owner's room. True when the path's own play took the bot this tick (crossing, the
 * puzzle, the fight); false leaves it to the team's gathering round its owner (before the crossing, after).
 */
function tick(team, room, bot) {
  if (!isCrondisPuzzle(room) && !isZebak(room)) return false;
  if (room.isCompleted()) {
    if (bot.__toaInPath) {
      // Done: prayers off and back to its owner's side (Bots: gathering, chatting).
      bot.__toaInPath = false;
      core.PrayerHandler.deactivatePrayers(bot);
      think(bot, `${room.key} done`);
    }
    bot.__toaJob = bot.__toaFall = bot.__toaShelter = bot.__toaZebakSpot = bot.__toaWaveSpot = null;
    if (bot.getCombat().getTarget?.()) bot.getCombat().reset();
    return false;
  }
  const state = watchOwner(team, room);
  if (!state.crossed) return false;
  bot.__toaInPath = true;
  if (bot.getHitpoints() <= 0 || room.raid.member(bot).ghost) return true;
  if (cross(team, room, bot, state.crossed)) return true;
  if (isCrondisPuzzle(room)) {
    if (!bot.__toaJob) crondisRoles(team);
    return crondisPuzzle(team, room, bot);
  }
  return zebakFight(team, room, bot);
}

/** Once a tick for the team before its bots (the owner's crossing is read here too). */
function teamTick(team, room) {
  if (!isCrondisPuzzle(room) && !isZebak(room)) return;
  // An owner watching ::invis (kofi 22:22: dragged to the crocodiles): the crocodiles leave them be, and an attack
  // they were pulled into (auto-retaliate on a bite) is dropped. ToA only, from here; the room's code unchanged.
  if (isCrondisPuzzle(room) && team.ownerInvisible?.()) {
    const owner = team.owner;
    for (const crocodile of room.crocodiles ?? []) if (crocodile.getCombat().getTarget?.() === owner) crocodile.getCombat().reset();
    if ((room.crocodiles ?? new Set()).has?.(owner.getCombat().getTarget?.())) owner.getCombat().reset();
  }
  // His volleys watched from the room's first tick, so the first one's prayer is never missed.
  if (isZebak(room)) {
    watchVolleys(room, team);
    watchRoar(room, team);
    sparePushes(room, team);
  }
  spareInvisibleOwner(room, team);
  if (!room.isCompleted()) watchOwner(team, room);
}

// The crossing, walking and supplies are shared with the other paths' play (HetBots and the rest).
module.exports = { init, tick, teamTick, isCrondisPuzzle, isZebak, watchOwner, cross, walk, goTo, consume, pray, think, tileOf, reach, at, sip };
