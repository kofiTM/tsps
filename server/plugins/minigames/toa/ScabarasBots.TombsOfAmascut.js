"use strict";

/**
 * Server custom (kofi, 2026-11-07): the Tombs of Amascut bots on the Path of Scabaras - the Test of Isolation puzzles
 * (Scabaras.TombsOfAmascut.js) and Kephri (Kephri.TombsOfAmascut.js), played as the pros do (Wiki: Path of Scabaras;
 * Tombs of Amascut/Strategies). Run from Bots.TombsOfAmascut.js each tick for a bot in either room; the rooms' own
 * actions are called as a player's clicks would be. Crossing in with the owner is the Crondis play's.
 *
 * The puzzle room: four puzzles behind fire gates, two on each path (west then east - an east one only works once
 * the west one across the room is done), then the matching tiles at the far end.
 * - The team splits: north path and south path. One solver per puzzle; the rest wait off its plates (a plate counts
 *   whoever crosses it), coming on through once it's done.
 * - Solvers walk, not run, while on a floor puzzle (every tile crossed counts).
 * - Lights: the plates to step worked out (a step flips it and both neighbours) and stepped, nothing else touched.
 * - Addition: the tablet's number, and the shortest walk over the numbered plates that adds to it exactly.
 * - Memory: the button pressed, the sequence watched, the plates stepped back in order, no other plate crossed.
 * - Obelisks: struck in order with the bow from the chamber's west end (Wiki: range keeps the rocks off you).
 * - Matching: one bot on each side; each pair turned together, all nine.
 *
 * Kephri (Wiki: weakest to stab; Protect from Magic takes two thirds off her fireballs):
 * - Everyone on her with Osmumten's fang; the bowfa bot keeps its bow (kofi).
 * - Protect from Magic; Protect from Missiles while the spitting scarab lives (its spit is the bigger threat).
 * - A fireball's shadow on its tile: a step off it. An egg about to burst within a tile: a step away.
 * - Shielded (asleep): every bot on the swarm nearest her - they heal her if they reach her.
 * - Her overlords: the rangers and mages on the spitter, then the arcane scarab; a melee bot on the soldier.
 */

const Shared = require("./Shared.TombsOfAmascut");
const Crondis = require("./CrondisBots.TombsOfAmascut");
const Gear = require("./Gear.TombsOfAmascut");

const { watchOwner, cross, walk, think, tileOf, reach, at, consume, pray } = Crondis;

// ------------------------------------------------------------------ the puzzle room's own values (Scabaras)

const PUZZLE = { LIGHT: "LIGHT", SUM: "SUM", PILLAR: "PILLAR", MEMORY: "MEMORY" };
const BASE_PUZZLE_TILES = [{ x: 3539, y: 5283 }, { x: 3556, y: 5283 }, { x: 3539, y: 5271 }, { x: 3556, y: 5271 }];
const GATE_X = [3549, 3564, 3549, 3564];
const MEMORY_OFFSETS = [[2, 4], [1, 3], [2, 2], [3, 5], [3, 3], [3, 1], [4, 4], [4, 2], [5, 3]];
const SUM_OFFSETS = [
  [[1, 1], [4, 4], [5, 4]], [[2, 2], [4, 2], [4, 5]], [[2, 5], [3, 3], [5, 1]],
  [[4, 1], [5, 2], [3, 4]], [[3, 1], [5, 3]], [[1, 2], [2, 3], [2, 4]],
  [[1, 4], [3, 2], [3, 5]], [[1, 3], [4, 3]], [[1, 5], [2, 1], [5, 5]],
];
const LIGHT_OFFSETS = [[1, 1], [1, 3], [1, 5], [3, 5], [5, 5], [5, 3], [5, 1], [3, 1]];
const BUTTON_OFFSET = [-1, 5];
const MATCH_BASE_TILES = [{ x: 3568, y: 5271 }, { x: 3568, y: 5283 }]; // south, north
const MATCH_OFFSETS = [[1, 1], [3, 1], [5, 1], [1, 3], [3, 3], [5, 3], [1, 5], [3, 5], [5, 5]];
/** Each side's puzzles, west first. */
const SIDE_PUZZLES = { north: [0, 1], south: [2, 3] };
/**
 * The room's two way in (kofi 08:01: all through the owner's door, the north half stuck on the south path - there's no
 * way across but the shortcuts): the tile just outside each barrier.
 */
const ENTRY = { north: { x: 3531, y: 5286 }, south: { x: 3531, y: 5274 } };
/** Ticks between turning one matching pair and the next (the room settles a pair a tick after both are up). */
const MATCH_GAP = 2;
/** Ticks between obelisk strikes (the room resets the order after 5 without a correct one). */
const OBELISK_GAP = 2;
/** The bow's draw, shown on each strike. */
const OBELISK_STRIKE_ANIMATION = 426;
/** A solver's status line in the log every this many ticks. */
const SOLVER_STATUS_TICKS = 5;

// ------------------------------------------------------------------ Kephri's room (Kephri)

const KEPHRI_TILE = { x: 3549, y: 5406 };
const KEPHRI_SIZE = 5;
const MARK_TICKS = 3;

let core = null;
let note = () => {};

function init(pluginCore, log) {
  core = pluginCore;
  note = log;
}

const tileKey = (x, y) => `${x},${y}`;

function isPuzzle(room) {
  return room?.key === "SCABARAS_PUZZLE";
}

function isKephri(room) {
  return room?.key === "SCABARAS_BOSS";
}

function alive(npc) {
  return !!npc && npc.getHitpoints() > 0 && npc.isRegistered?.() !== false;
}

function free(room, tile) {
  return Shared.floorFree(room.area, { x: tile.x, y: tile.y, z: 0 });
}

// ------------------------------------------------------------------ the puzzle room: walking

/** One tile on at a time, walking (its whole path decided by the puzzle play, never the pathfinder). */
function stepTo(bot, tile) {
  bot.__toaWalkOnly = true;
  if (bot.isRunningReturn?.()) bot.setRunning(false);
  if (at(bot, tile)) return true;
  if (bot.getMovementQueue().isMovings?.()) return false;
  bot.__toaWalkTo = null;
  walk(bot, tile);
  return false;
}

/** The chamber of puzzle `index`: its tiles a solver may walk on. */
function chamberOf(index) {
  const base = BASE_PUZZLE_TILES[index];
  return { minX: base.x - 4, maxX: GATE_X[index] - 1, minY: base.y, maxY: base.y + 6 };
}

/** Shortest orthogonal path in the chamber from `from` to `to`, never on a tile in `avoid` (bar `to`). */
function pathIn(room, index, from, to, avoid) {
  const box = chamberOf(index);
  const start = tileKey(from.x, from.y);
  const goal = tileKey(to.x, to.y);
  if (start === goal) return [];
  const previous = new Map([[start, null]]);
  const queue = [from];
  while (queue.length) {
    const tile = queue.shift();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const next = { x: tile.x + dx, y: tile.y + dy };
      const k = tileKey(next.x, next.y);
      if (previous.has(k)) continue;
      if (next.x < box.minX || next.x > box.maxX || next.y < box.minY || next.y > box.maxY) continue;
      if (k !== goal && (avoid.has(k) || !free(room, next))) continue;
      previous.set(k, tileKey(tile.x, tile.y));
      if (k === goal) {
        const path = [];
        for (let at2 = goal; at2 && at2 !== start; at2 = previous.get(at2)) {
          const [x, y] = at2.split(",").map(Number);
          path.unshift({ x, y });
        }
        return path;
      }
      queue.push(next);
    }
  }
  return null;
}

/** Plates of a puzzle as a set of keys. */
function plates(index, offsets) {
  const base = BASE_PUZZLE_TILES[index];
  return new Set(offsets.map(([dx, dy]) => tileKey(base.x + dx, base.y + dy)));
}

/** Where a puzzle's helpers wait, and its solver starts: the chamber's west end, off every plate. */
function holdTile(room, index) {
  const base = BASE_PUZZLE_TILES[index];
  for (const [dx, dy] of [[-3, 3], [-2, 3], [-3, 2], [-3, 4], [-2, 2], [-2, 4]]) {
    const tile = { x: base.x + dx, y: base.y + dy };
    if (free(room, tile)) return tile;
  }
  return { x: base.x - 3, y: base.y + 3 };
}

/** Where a puzzle's helpers wait: just west of its chamber, out of its rockfall and off its plates. */
function waitTile(room, index) {
  const base = BASE_PUZZLE_TILES[index];
  for (const [dx, dy] of [[-5, 3], [-5, 2], [-5, 4], [-6, 3], [-6, 2], [-6, 4]]) {
    const tile = { x: base.x + dx, y: base.y + dy };
    if (free(room, tile)) return tile;
  }
  return holdTile(room, index);
}

/** Walks the path to `to` (avoiding `avoid`), a tile a tick; true once there. */
function walkPath(room, bot, index, to, avoid) {
  const here = tileOf(bot);
  if (here.x === to.x && here.y === to.y) return true;
  const path = pathIn(room, index, here, to, avoid);
  if (!path || !path.length) {
    // Out of the chamber (coming in): the pathfinder to its west end, which is off the plates.
    const hold = holdTile(room, index);
    if (!at(bot, hold)) {
      bot.__toaWalkOnly = false;
      walk(bot, hold);
    }
    return false;
  }
  stepTo(bot, path[0]);
  return false;
}

// ------------------------------------------------------------------ the puzzles

/** Lights: which plates to step (each flips itself and its two neighbours on the ring) to light all eight. */
function lightSteps(lights) {
  const n = lights.length;
  let best = null;
  for (let mask = 0; mask < 1 << n; mask++) {
    const state = lights.slice();
    for (let i = 0; i < n; i++) {
      if (!(mask & (1 << i))) continue;
      for (const j of [i - 1, i, i + 1]) state[(j + n) % n] = !state[(j + n) % n];
    }
    if (!state.every(Boolean)) continue;
    const steps = [];
    for (let i = 0; i < n; i++) if (mask & (1 << i)) steps.push(i);
    if (!best || steps.length < best.length) best = steps;
  }
  return best ?? [];
}

function solveLight(room, bot, index) {
  const base = BASE_PUZZLE_TILES[index];
  const all = plates(index, LIGHT_OFFSETS);
  const steps = lightSteps(room.lights);
  const here = tileOf(bot);
  const onPlate = LIGHT_OFFSETS.findIndex(([dx, dy]) => base.x + dx === here.x && base.y + dy === here.y);
  // The next plate - not the one it's standing on (stepping off and back would flip it twice).
  const next = steps.find((i) => i !== onPlate);
  if (next === undefined) {
    if (steps.length) {
      // Only the plate it's on is left: off it to a free tile, then back on.
      const off = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => ({ x: here.x + dx, y: here.y + dy }))
        .find((tile) => !all.has(tileKey(tile.x, tile.y)) && free(room, tile));
      if (off) stepTo(bot, off);
    }
    return;
  }
  const [dx, dy] = LIGHT_OFFSETS[next];
  if (bot.__scabLog !== `light${next}`) think(bot, `lights: stepping plate ${next + 1} (${steps.map((i) => i + 1).join(", ")} to do)`);
  bot.__scabLog = `light${next}`;
  walkPath(room, bot, index, { x: base.x + dx, y: base.y + dy }, all);
}

/** Addition: value of each numbered plate. */
function sumValues(index) {
  const base = BASE_PUZZLE_TILES[index];
  const values = new Map();
  SUM_OFFSETS.forEach((tiles, value) => {
    for (const [dx, dy] of tiles) values.set(tileKey(base.x + dx, base.y + dy), value + 1);
  });
  return values;
}

/** The fewest steps over the plates, from `from`, that add exactly `need` (each plate stepped onto adds its value). */
function sumPath(room, index, from, need) {
  const values = sumValues(index);
  const start = `${from.x},${from.y},0`;
  const previous = new Map([[start, null]]);
  const queue = [{ x: from.x, y: from.y, total: 0 }];
  while (queue.length) {
    const state = queue.shift();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = state.x + dx;
      const y = state.y + dy;
      const value = values.get(tileKey(x, y));
      if (!value) continue; // only plate to plate (off the grid would be walking round, never needed)
      const total = state.total + value;
      if (total > need) continue;
      const k = `${x},${y},${total}`;
      if (previous.has(k)) continue;
      previous.set(k, `${state.x},${state.y},${state.total}`);
      if (total === need) {
        const path = [];
        for (let at2 = k; at2 && at2 !== start; at2 = previous.get(at2)) {
          const [px, py] = at2.split(",").map(Number);
          path.unshift({ x: px, y: py });
        }
        return path;
      }
      queue.push({ x, y, total });
    }
  }
  return null;
}

function solveSum(room, bot, index) {
  const base = BASE_PUZZLE_TILES[index];
  const values = sumValues(index);
  const here = tileOf(bot);
  const need = room.sumGoal - room.sum;
  const plan = bot.__scabSum;
  // Arrived on the plan's next plate: counted (the room added it as it was stepped on).
  if (plan && plan.path.length && at(bot, plan.path[0])) {
    plan.total += values.get(tileKey(plan.path[0].x, plan.path[0].y)) ?? 0;
    plan.path.shift();
  }
  // A plan still good (the room's total where the plan expects it): on along it.
  if (plan && plan.total === room.sum && plan.goal === room.sumGoal && plan.path.length) {
    stepTo(bot, plan.path[0]);
    return;
  }
  bot.__scabSum = null;
  // Into the grid from its west side (column 1's west neighbour, off the plates), then the walk that adds up.
  const onGrid = values.has(tileKey(here.x, here.y));
  let from = here;
  if (!onGrid) {
    const entry = { x: base.x, y: base.y + 3 };
    if (!at(bot, entry)) {
      walkPath(room, bot, index, entry, new Set(values.keys()));
      return;
    }
    from = entry;
  }
  const path = sumPath(room, index, from, need);
  if (!path) return;
  bot.__scabSum = { path, total: room.sum, goal: room.sumGoal };
  think(bot, `addition: ${room.sumGoal} - walking ${path.map((tile) => values.get(tileKey(tile.x, tile.y))).join(" + ")}${room.sum ? ` (on ${room.sum})` : ""}`);
}

function solveMemory(room, bot, index) {
  const base = BASE_PUZZLE_TILES[index];
  const all = plates(index, MEMORY_OFFSETS);
  // No sequence yet: to the button and press it.
  if (!room.sequence) {
    const by = { x: base.x + BUTTON_OFFSET[0] - 1, y: base.y + BUTTON_OFFSET[1] };
    const stand = free(room, by) ? by : { x: base.x + BUTTON_OFFSET[0], y: base.y + BUTTON_OFFSET[1] - 1 };
    if (!walkPath(room, bot, index, stand, all)) return;
    if (bot.__scabPressedAt && Shared.cycle() - bot.__scabPressedAt < 3) return;
    bot.__scabPressedAt = Shared.cycle();
    room.pressButton(bot);
    think(bot, "memory: pressed the button");
    return;
  }
  // Still being shown: watch (where it stands).
  if (room.sequenceShown !== -1) return;
  const target = MEMORY_OFFSETS[room.sequence[room.sequenceStep]];
  if (!target) return;
  const tile = { x: base.x + target[0], y: base.y + target[1] };
  if (bot.__scabLog !== `mem${room.sequenceStep}`) think(bot, `memory: step ${room.sequenceStep + 1} of 5`);
  bot.__scabLog = `mem${room.sequenceStep}`;
  walkPath(room, bot, index, tile, all);
}

function solvePillar(room, bot, index) {
  bot.__toaWalkOnly = false;
  // The bow (range 10 - Wiki: struck from range, the rocks never reach you).
  Gear.wearStyle(bot, "range");
  const hold = holdTile(room, index);
  if (!at(bot, hold)) {
    walk(bot, hold);
    return;
  }
  const wanted = room.obeliskIndex > 4 ? room.obeliskOrder[0] : room.obeliskOrder[room.obeliskIndex];
  const obelisk = (room.obelisks ?? []).find((o) => o.__toaObelisk === wanted);
  if (!obelisk) return;
  // Struck as a click on "Hit" does, one every OBELISK_GAP ticks (kofi 08:04: shot with the bow, the arrows came in
  // over the room's 5-tick limit between strikes and it kept resetting - and dropping rocks on the team).
  if (Shared.cycle() < (bot.__scabStrikeAt ?? 0)) return;
  bot.__scabStrikeAt = Shared.cycle() + OBELISK_GAP;
  bot.getCombat().reset?.();
  bot.setPositionToFace?.(obelisk.getLocation());
  bot.performAnimation?.(new core.Animation(OBELISK_STRIKE_ANIMATION));
  room.hitObelisk(bot, obelisk);
  think(bot, `obelisks: struck number ${Math.min(room.obeliskIndex, 5)} of 5${room.obeliskIndex > 4 ? " (all lit - one more strike finishes it)" : ""}`);
}

/** The room's index for a puzzle at a position, and whether its other-side prerequisite is done (Scabaras canUse). */
function usable(room, index) {
  if (index === 1) return room.completed[2];
  if (index === 3) return room.completed[0];
  return true;
}

function solve(room, bot, index) {
  const type = room.rotation[index];
  if (type === PUZZLE.LIGHT) solveLight(room, bot, index);
  else if (type === PUZZLE.SUM) solveSum(room, bot, index);
  else if (type === PUZZLE.MEMORY) solveMemory(room, bot, index);
  else solvePillar(room, bot, index);
}

// ------------------------------------------------------------------ the puzzle room: who does what

function sides(team, room) {
  if (room.__scabSides) {
    const living = (list) => list.filter((bot) => team.bots.includes(bot) && bot.getHitpoints() > 0);
    return { north: living(room.__scabSides.north), south: living(room.__scabSides.south) };
  }
  const bots = team.bots.filter((bot) => bot.getHitpoints() > 0);
  const north = bots.filter((_, i) => i % 2 === 0);
  const south = bots.filter((_, i) => i % 2 === 1);
  room.__scabSides = { north, south };
  note(`  scabaras: north ${north.map((b) => b.getUsername()).join(", ")}; south ${south.map((b) => b.getUsername()).join(", ")}; puzzles ${room.rotation.join(", ")}`);
  return { north, south };
}

function puzzleTick(team, room, bot) {
  const split = sides(team, room);
  const side = split.north.includes(bot) ? "north" : "south";
  const mine = split[side];
  if (!mine.length) return false;
  pray(bot, ["PROTECT_FROM_MISSILES"]);
  if (consume(team, bot)) return true;
  const [west, east] = SIDE_PUZZLES[side];
  const current = !room.completed[west] ? west : !room.completed[east] ? east : null;
  if (current !== null) {
    const solver = current === west ? mine[0] : mine[1] ?? mine[0];
    if (bot === solver && usable(room, current)) {
      if (team.tick % SOLVER_STATUS_TICKS === 0) {
        const here = tileOf(bot);
        const type = room.rotation[current];
        const detail = type === PUZZLE.SUM ? `sum ${room.sum}/${room.sumGoal}` : type === PUZZLE.LIGHT ? `lights ${room.lights.map((l) => (l ? 1 : 0)).join("")}`
          : type === PUZZLE.MEMORY ? `memory step ${room.sequenceStep}${room.sequence ? "" : " (no sequence)"}${room.sequenceShown !== -1 ? " (showing)" : ""}` : `obelisks ${room.obeliskIndex}/5`;
        note(`  scabaras solver ${bot.getUsername()} (${side}) on puzzle ${current + 1} ${type} at ${here.x},${here.y}: ${detail}${bot.isRunningReturn?.() ? ", running" : ""}`);
      }
      solve(room, bot, current);
      return true;
    }
    // One per side kills the scarabs on its path (kofi 08:17), from where the helpers wait - ranged, so it never walks
    // onto the plates after one.
    const solvers = [mine[0], mine[1] ?? mine[0]];
    const helpers = mine.filter((other) => !solvers.includes(other));
    const killer = helpers.find((other) => ["mage", "rdps", "bowfa"].includes(other.__toaRole)) ?? helpers[0];
    if (bot === killer) {
      const scarab = [...(room.scarabs ?? [])].filter((npc) => alive(npc) && !!npc.__toaSouth === (side === "south"))
        .sort((p, q) => reach(tileOf(p), tileOf(bot)) - reach(tileOf(q), tileOf(bot)))[0];
      if (scarab) {
        const style = bot.__toaRole === "mage" ? "mage" : "range";
        Gear.wearStyle(bot, style);
        pray(bot, ["PROTECT_FROM_MISSILES", Gear.offensivePrayer(bot, style)]);
        bot.__toaWalkOnly = false;
        if (bot.getCombat().getTarget?.() !== scarab) {
          bot.getCombat().attack(scarab);
          think(bot, `killing the ${side} path's scarab`);
        }
        return true;
      }
    }
    // Waiting just outside the chamber (kofi 08:04: holding inside it, they were in the rockfall).
    bot.__toaWalkOnly = false;
    const hold = waitTile(room, current);
    if (!at(bot, hold) && reach(tileOf(bot), hold) > 1) walk(bot, hold);
    return true;
  }
  bot.__toaWalkOnly = false;
  // Both of this side's done: the matcher to its grid once all four are; the rest hold till the room's done.
  if (!room.completed.every(Boolean)) return true;
  const matcher = mine[0];
  if (bot !== matcher) return false;
  const base = MATCH_BASE_TILES[side === "north" ? 1 : 0];
  const stand = { x: base.x, y: base.y + 3 };
  if (!at(bot, stand)) walk(bot, stand);
  return true;
}

/** The matching pairs, both sides at once (team level, once both matchers are at their grids). */
function matchTick(team, room) {
  if (!room.completed?.every?.(Boolean) || room.isCompleted()) return;
  const split = sides(team, room);
  const north = split.north[0];
  const south = split.south[0];
  if (!north || !south) return;
  const northStand = { x: MATCH_BASE_TILES[1].x, y: MATCH_BASE_TILES[1].y + 3 };
  const southStand = { x: MATCH_BASE_TILES[0].x, y: MATCH_BASE_TILES[0].y + 3 };
  if (reach(tileOf(north), northStand) > 1 || reach(tileOf(south), southStand) > 1) return;
  const state = (room.__scabMatch = room.__scabMatch ?? { key: 0, at: 0 });
  if (team.tick < state.at || state.key > 8) return;
  const k = state.key;
  const northTile = MATCH_OFFSETS[room.matchNorth.indexOf(k)];
  const southTile = MATCH_OFFSETS[room.matchSouth.indexOf(k)];
  room.turnMatchTile(north, Shared.loc({ x: MATCH_BASE_TILES[1].x + northTile[0], y: MATCH_BASE_TILES[1].y + northTile[1], z: 0 }));
  room.turnMatchTile(south, Shared.loc({ x: MATCH_BASE_TILES[0].x + southTile[0], y: MATCH_BASE_TILES[0].y + southTile[1], z: 0 }));
  note(`  scabaras: matching pair ${k + 1} of 9`);
  state.key++;
  state.at = team.tick + MATCH_GAP;
}

// ------------------------------------------------------------------ Kephri

/** Her fireballs' shadows (the room's bombs call), with when they land. */
function watchBombs(room) {
  if (room.__kephriWatched) return;
  room.__kephriWatched = true;
  room.__kephriMarks = new Map();
  const bombs = room.bombs.bind(room);
  room.bombs = (regular) => {
    const lands = Shared.cycle() + MARK_TICKS;
    for (const player of room.challengePlayers()) {
      const l = player.getLocation();
      const spread = room.aerialAssault ? 1 : 0;
      for (let dx = -spread; dx <= spread; dx++) for (let dy = -spread; dy <= spread; dy++) room.__kephriMarks.set(tileKey(l.getX() + dx, l.getY() + dy), lands);
    }
    return bombs(regular);
  };
}

function marked(room, tile) {
  const lands = room.__kephriMarks?.get(tileKey(tile.x, tile.y));
  return lands !== undefined && lands >= Shared.cycle();
}

function dung(room, tile) {
  return room.dung?.has?.(tileKey(tile.x, tile.y)) === true;
}

/** Tiles off her 5x5 (0 under her, 1 beside). */
function offHer(tile) {
  const dx = tile.x < KEPHRI_TILE.x ? KEPHRI_TILE.x - tile.x : Math.max(0, tile.x - (KEPHRI_TILE.x + KEPHRI_SIZE - 1));
  const dy = tile.y < KEPHRI_TILE.y ? KEPHRI_TILE.y - tile.y : Math.max(0, tile.y - (KEPHRI_TILE.y + KEPHRI_SIZE - 1));
  return Math.max(dx, dy);
}

/** A plain egg about to burst within a tile of `tile`. */
function eggDanger(room, tile) {
  if (!(room.eggFuse > 0 && room.eggFuse <= 3)) return false;
  for (const egg of room.eggs ?? []) {
    if (egg.__toaEgg !== "plain" || !alive(egg)) continue;
    if (reach(tileOf(egg), tile) <= 1) return true;
  }
  return false;
}

function unsafe(room, tile) {
  return marked(room, tile) || dung(room, tile) || eggDanger(room, tile) || !free(room, tile) || offHer(tile) === 0;
}

/** Off a fireball's shadow, dung or a bursting egg: the nearest safe tile (beside her if it was beside her). */
function dodge(room, bot) {
  const here = tileOf(bot);
  if (!unsafe(room, here)) return false;
  const besideHer = offHer(here) === 1;
  let best = null;
  let bestScore = Infinity;
  for (let dx = -2; dx <= 2; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      const tile = { x: here.x + dx, y: here.y + dy };
      if ((!dx && !dy) || unsafe(room, tile)) continue;
      const score = reach(tile, here) + (besideHer && offHer(tile) !== 1 ? 2 : 0);
      if (score < bestScore) {
        best = tile;
        bestScore = score;
      }
    }
  }
  if (!best) return false;
  bot.getCombat().clearInteraction?.();
  bot.__toaWalkTo = null;
  walk(bot, best);
  return true;
}

function attack(bot, npc) {
  if (!alive(npc)) return;
  if (bot.getCombat().getTarget?.() !== npc) bot.getCombat().attack(npc);
}

const ROLE_STYLE = { mdps: "melee", rdps: "range", bowfa: "range", mage: "mage" };

function kephriTick(team, room, bot) {
  const kephri = room.kephri;
  if (!alive(kephri)) return true;
  bot.__toaWalkOnly = false;
  const bowfa = bot.__toaRole === "bowfa";
  const overlords = [...(room.overlords ?? [])].filter(alive);
  const spitter = overlords.find((o) => o.__toaOverlord?.kind === "spitting");
  const arcane = overlords.find((o) => o.__toaOverlord?.kind === "arcane" && !(o.__toaOverlord.flying > 0));
  const soldier = overlords.find((o) => o.__toaOverlord?.kind === "soldier");
  const arcaneCharging = arcane && arcane.__toaOverlord.charges >= 6;
  const overhead = spitter && !arcaneCharging ? "PROTECT_FROM_MISSILES" : "PROTECT_FROM_MAGIC";
  if (consume(team, bot)) return true;
  if (dodge(room, bot)) {
    pray(bot, [overhead]);
    return true;
  }

  // Asleep behind her shield: the swarm nearest her, each bot with its own role's weapon.
  if (room.shieldTicks > 0) {
    const style = ROLE_STYLE[bot.__toaRole] ?? "range";
    Gear.wearStyle(bot, style);
    pray(bot, [overhead, Gear.offensivePrayer(bot, style)]);
    const swarm = [...(room.swarms ?? [])].filter((s) => alive(s) && !s.__toaSwarm?.fading)
      .sort((a, b) => offHer(tileOf(a)) - offHer(tileOf(b)))[0];
    if (swarm) {
      attack(bot, swarm);
      return true;
    }
    // None up yet: the overlords if any, else wait off her.
    const add = spitter ?? arcane ?? soldier;
    if (add) attack(bot, add);
    return true;
  }

  // Her overlords: rangers and mages on the spitter, then the arcane; one melee bot on the soldier.
  const ranged = ["rdps", "bowfa", "mage"].includes(bot.__toaRole);
  const soldierBot = team.bots.find((b) => b.__toaRole === "mdps" && b.getHitpoints() > 0);
  let target = kephri;
  let style = bowfa ? "range" : "melee";
  if (ranged && (spitter || arcane)) {
    target = spitter ?? arcane;
    style = ROLE_STYLE[bot.__toaRole];
  } else if (soldier && bot === soldierBot) {
    target = soldier;
    style = "melee";
  }
  Gear.wearStyle(bot, style);
  pray(bot, [overhead, Gear.offensivePrayer(bot, style)]);
  if (bot.__scabTarget !== target) think(bot, `kephri: on ${target === kephri ? "Kephri" : target.__toaOverlord?.kind ?? "an add"} (${style})`);
  bot.__scabTarget = target;
  attack(bot, target);
  return true;
}

// ------------------------------------------------------------------ per tick

function teamTick(team, room) {
  if (isPuzzle(room)) {
    if (!room.isCompleted()) watchOwner(team, room);
    if (room.isStarted?.()) matchTick(team, room);
    return;
  }
  if (isKephri(room)) {
    watchBombs(room);
    if (!room.isCompleted()) watchOwner(team, room);
  }
}

function tick(team, room, bot) {
  if (!isPuzzle(room) && !isKephri(room)) return false;
  if (room.isCompleted()) {
    if (bot.__scabIn) {
      bot.__scabIn = false;
      bot.__toaWalkOnly = false;
      core.PrayerHandler.deactivatePrayers(bot);
      if (bot.getCombat().getTarget?.()) bot.getCombat().reset();
      think(bot, `${room.key} done`);
    }
    return false;
  }
  const state = watchOwner(team, room);
  if (!state.crossed) return false;
  if (bot.getHitpoints() <= 0 || room.raid.member(bot).ghost) return true;
  // The puzzle room: each half in through its own path's barrier, the moment the owner's through.
  if (isPuzzle(room) && !room.inChallenge(bot)) {
    if (team.tick < (bot.__toaCrossAt ?? 0)) return true;
    const side = sides(team, room).north.includes(bot) ? "north" : "south";
    const from = ENTRY[side];
    if (!at(bot, from)) bot.moveTo(Shared.loc({ x: from.x, y: from.y, z: 0 }));
    room.passBarrier(bot, { x: from.x + 1 }, true);
    think(bot, `through the ${side} barrier into SCABARAS_PUZZLE`);
    return true;
  }
  if (cross(team, room, bot, state.crossed)) return true;
  bot.__scabIn = true;
  if (!room.isStarted()) return true;
  return isPuzzle(room) ? puzzleTick(team, room, bot) : kephriTick(team, room, bot);
}

module.exports = { init, tick, teamTick, isPuzzle, isKephri, lightSteps, sumPath };
