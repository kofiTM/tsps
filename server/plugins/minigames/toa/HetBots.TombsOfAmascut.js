"use strict";

/**
 * Server custom (kofi, 2026-11-06): the Tombs of Amascut bots on the Path of Het's puzzle, the Test of Strength
 * (Het.TombsOfAmascut.js), played as the pros do. Run from Bots.TombsOfAmascut.js each tick for a bot in the room;
 * the room's own actions are called as a player's clicks would be. Crossing in with the owner is the Crondis
 * play's (CrondisBots: watchOwner / cross).
 *
 * The room (Het.TombsOfAmascut.js, Wiki: Het's Seal):
 * - A beam leaves the caster statue westward every 9 ticks, turned by clean mirrors (a mirror's rotation is the
 *   diagonal it faces), stopped by walls and dirty mirrors. Into the shield statue's 3x3: the seal is weakened and
 *   can be mined for 24 ticks, then the walls rise in the next of 5 layouts.
 * - Mirrors that can be moved: rotated either way, pushed, picked up and put down (facing north-east). Dirty fixed
 *   mirrors are cleaned with a click. Breakable walls are mined with a pickaxe (2 ticks).
 * - Wiki pro play: stand 1 tile off the seal and be mining the moment it weakens - all eight hits of the window.
 *
 * The bots:
 * - Each takes a dragon pickaxe for the room (gone when it's done).
 * - The moment a layout has settled, it's solved: the beam traced exactly as the room traces it, over every turn of
 *   the movable mirrors (with every breakable wall broken and every dirty mirror cleaned), then with one movable
 *   mirror moved to any free tile; the cheapest plan that reaches the shield is taken - only the walls and dirty
 *   mirrors on its path are mined or cleaned.
 * - Its steps go to the nearest free bots, each walking beside its mirror or wall and doing it.
 * - The rest wait 1 tile off the seal, off the beam's path; when it weakens, everyone mines it at once.
 * - A rolling orb about to reach a bot's tile: a step aside.
 */

const Shared = require("./Shared.TombsOfAmascut");
const Crondis = require("./CrondisBots.TombsOfAmascut");

const { watchOwner, cross, walk, goTo, think, tileOf, reach, at } = Crondis;

// ------------------------------------------------------------------ the room's own values (Het.TombsOfAmascut.js)

const B1 = 45463;
const B2 = 45465;
const MP = 45455;
const MS = 45456;
const MIRROR_DIRTY = 45457;
const BROKEN_WALL = 45466;
const WALL_SHAPE = 10;
const MIRROR_SHAPE = 11;
const MIRROR_ITEM = 27296;
const SEAL_TILE = { x: 3679, y: 5279 };
const CASTER_TILE = { x: 3676, y: 5279 };
const SHIELD_TILE = { x: 3682, y: 5279 };
const BEAM_START = { x: 3676, y: 5280 };
const BEAM_MAX_LENGTH = 200;
const BOUNDS = { minX: 3670, minY: 5267, maxX: 3690, maxY: 5293 };
const DIRECTION = {
  NORTH: [0, 1], SOUTH: [0, -1], EAST: [1, 0], WEST: [-1, 0],
  NORTH_EAST: [1, 1], NORTH_WEST: [-1, 1], SOUTH_EAST: [1, -1], SOUTH_WEST: [-1, -1],
};
const MIRROR_FACING = ["NORTH_EAST", "SOUTH_EAST", "SOUTH_WEST", "NORTH_WEST"];

/** A breakable wall once it's risen (Het: walls settle into the id below their rising one). */
const SETTLED_BREAKABLE = new Set([B1 - 1, B2 - 1]);

/**
 * What each kind of step costs the plan, roughly in ticks of a bot's time (walking to it dominates; a mirror put down
 * is a pick-up, a carry and the clicks to turn it). `step` is each tile of beam, so the shorter of two plans wins.
 */
const COST = { step: 0.05, mine: 4, clean: 3, rotateBase: 3, click: 1, pickup: 3, place: 7 };
/** A beam travelling one way can be turned to either side of it. */
const SIDES = { NORTH: ["WEST", "EAST"], SOUTH: ["EAST", "WEST"], EAST: ["NORTH", "SOUTH"], WEST: ["SOUTH", "NORTH"] };
/** Ticks a beam is given to land after the plan's done before it's worked out again. */
const REPLAN_AFTER = 20;
/** How far ahead along its line a rolling orb is stepped away from. */
const ORB_LOOKAHEAD = 3;
const PICKAXE = "DRAGON_PICKAXE";

let core = null;
let note = () => {};

function init(pluginCore, log) {
  core = pluginCore;
  note = log;
}

const tileKey = (x, y) => `${x},${y}`;

function inside3x3(corner, x, y) {
  return x >= corner.x && x <= corner.x + 2 && y >= corner.y && y <= corner.y + 2;
}

function objectFor(x, y) {
  return { getLocation: () => Shared.loc({ x, y, z: 0 }), x, y };
}

function isHetPuzzle(room) {
  return room?.key === "HET_PUZZLE";
}

// ------------------------------------------------------------------ the beam, as the room traces it

/** A diagonal mirror passes the beam on along the side it didn't come in from (Het: turn). */
function turn(facing, travelling) {
  const [fx, fy] = DIRECTION[facing];
  const [tx, ty] = DIRECTION[travelling];
  const incoming = [-tx, -ty];
  if (incoming[0] === fx && incoming[1] === 0) return fy > 0 ? "NORTH" : "SOUTH";
  if (incoming[0] === 0 && incoming[1] === fy) return fx > 0 ? "EAST" : "WEST";
  return null;
}

/** What's on a tile for the beam with `overlay` (key -> entry, or null for clear) over the room as it is. */
function blockerWith(room, overlay, x, y) {
  const k = tileKey(x, y);
  if (overlay.has(k)) return overlay.get(k);
  const entry = room.layout.get(k);
  if (entry) return entry.id === BROKEN_WALL ? null : entry;
  // The map's own walls and mirrors (fixed): looked up once per solve (solve fills STATIC, trace reads it).
  if (STATIC.has(k)) return STATIC.get(k);
  const tile = { x, y, z: 0 };
  const object = room.objectAt(tile, WALL_SHAPE) ?? room.objectAt(tile, MIRROR_SHAPE);
  const found = object ? { id: object.getId(), rotation: object.getFace(), x, y } : null;
  STATIC.set(k, found);
  return found;
}

/** The map's fixed objects by tile, cleared at the start of each solve (the layout's own are never cached). */
const STATIC = new Map();

/** The beam's run with `overlay`: { hit, path: [{x, y}], through: [tiles of overlay entries it passed or turned on] }. */
function trace(room, overlay) {
  let x = BEAM_START.x;
  let y = BEAM_START.y;
  let direction = "WEST";
  const path = [];
  const used = [];
  for (let i = 0; i < BEAM_MAX_LENGTH; i++) {
    x += DIRECTION[direction][0];
    y += DIRECTION[direction][1];
    const k = tileKey(x, y);
    if (overlay.has(k)) used.push(k);
    const blocker = blockerWith(room, overlay, x, y);
    const hitsShield = inside3x3(SHIELD_TILE, x, y);
    if (!blocker && !inside3x3(CASTER_TILE, x, y) && !inside3x3(SEAL_TILE, x, y) && !hitsShield) {
      path.push({ x, y });
      continue;
    }
    if (blocker && (blocker.id === MP || blocker.id === MS)) {
      const turned = turn(MIRROR_FACING[blocker.rotation & 3], direction);
      if (turned) {
        path.push({ x, y });
        direction = turned;
        continue;
      }
    }
    return { hit: hitsShield, path, used };
  }
  return { hit: false, path, used };
}

// ------------------------------------------------------------------ solving a layout

/** The rotation a mirror needs to send a beam travelling `travelling` off to `out` (the diagonal between them). */
function facingFor(travelling, out) {
  const fx = -DIRECTION[travelling][0] + DIRECTION[out][0];
  const fy = -DIRECTION[travelling][1] + DIRECTION[out][1];
  return MIRROR_FACING.findIndex((facing) => DIRECTION[facing][0] === fx && DIRECTION[facing][1] === fy);
}

/** Clicks to turn a mirror from one rotation to another (either way round). */
function clicks(from, to) {
  const cw = (to - from + 4) % 4;
  return cw === 3 ? 1 : cw;
}

/** The map's own thing on a tile for the beam (not the layout's), cached for the solve. */
function staticAt(room, x, y) {
  const k = tileKey(x, y);
  if (STATIC.has(k)) return STATIC.get(k);
  const tile = { x, y, z: 0 };
  const object = room.objectAt(tile, WALL_SHAPE) ?? room.objectAt(tile, MIRROR_SHAPE);
  const found = object ? { id: object.getId(), rotation: object.getFace(), x, y } : null;
  STATIC.set(k, found);
  return found;
}

/** A tiny binary heap on `cost`. */
class Heap {
  constructor() { this.items = []; }
  get size() { return this.items.length; }
  push(item) {
    const a = this.items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].cost <= a[i].cost) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l].cost < a[m].cost) m = l;
        if (r < a.length && a[r].cost < a[m].cost) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * The cheapest way to get the beam into the shield (Wiki pro play: read the layout, then each player does one job).
 * The beam's run is searched tile by tile from the caster, cheapest first, with every choice a team has on the way:
 * - a breakable wall in its way mined, a dirty mirror in its way cleaned;
 * - a movable mirror in its way turned to send it either side, or picked up so it passes;
 * - on any free floor tile, a movable mirror put down there facing to send it either side - as many as the room
 *   has movable mirrors (those turned where they stand can't also be carried).
 * Its choices become steps; the mirrors put down are taken from the nearest movable ones not needed where they
 * stand. The result is checked with the room's own trace. Null when the beam can't be got there.
 */
function solve(room) {
  STATIC.clear();
  const entries = [...room.layout.values()];
  const movable = entries.filter((entry) => entry.id === MP);
  const mirrors = movable.length;
  const placeable = (x, y) => {
    if (room.layout.has(tileKey(x, y))) return false;
    if (inside3x3(CASTER_TILE, x, y) || inside3x3(SEAL_TILE, x, y) || inside3x3(SHIELD_TILE, x, y)) return false;
    if (staticAt(room, x, y)) return false;
    return Shared.floorFree(room.area, { x, y, z: 0 });
  };
  const heap = new Heap();
  const done = new Set();
  heap.push({ x: BEAM_START.x, y: BEAM_START.y, dir: "WEST", used: 0, cost: 0, length: 0, prev: null, action: null });
  let goal = null;
  while (heap.size) {
    const s = heap.pop();
    if (s.goal) {
      goal = s;
      break;
    }
    const id = `${s.x},${s.y},${s.dir},${s.used}`;
    if (done.has(id)) continue;
    done.add(id);
    if (s.length >= BEAM_MAX_LENGTH) continue;
    const x = s.x + DIRECTION[s.dir][0];
    const y = s.y + DIRECTION[s.dir][1];
    const next = (dir, used, cost, action, isGoal = false) =>
      heap.push({ x, y, dir, used, cost: s.cost + COST.step + cost, length: s.length + 1, prev: s, action, goal: isGoal });
    if (inside3x3(SHIELD_TILE, x, y)) {
      next(s.dir, s.used, 0, null, true);
      continue;
    }
    if (inside3x3(CASTER_TILE, x, y) || inside3x3(SEAL_TILE, x, y)) continue;
    const entry = room.layout.get(tileKey(x, y));
    if (entry) {
      if (entry.id === BROKEN_WALL) next(s.dir, s.used, 0, null);
      else if (SETTLED_BREAKABLE.has(entry.id)) next(s.dir, s.used, COST.mine, { type: "mine", x, y });
      else if (entry.id === MP) {
        next(s.dir, s.used, COST.pickup, { type: "pickup", x, y });
        if (s.used < mirrors) {
          for (const out of SIDES[s.dir]) {
            const rotation = facingFor(s.dir, out);
            const n = clicks(entry.rotation, rotation);
            next(out, s.used + 1, n ? COST.rotateBase + n * COST.click : 0, { type: "rotate", x, y, rotation, clicks: n });
          }
        }
      } else if (entry.id === MS || entry.id === MIRROR_DIRTY) {
        const out = turn(MIRROR_FACING[entry.rotation & 3], s.dir);
        if (out) next(out, s.used, entry.id === MIRROR_DIRTY ? COST.clean : 0, entry.id === MIRROR_DIRTY ? { type: "clean", x, y } : null);
      }
      continue;
    }
    const fixed = staticAt(room, x, y);
    if (fixed) {
      if (fixed.id === MS || fixed.id === MP) {
        const out = turn(MIRROR_FACING[fixed.rotation & 3], s.dir);
        if (out) next(out, s.used, 0, null);
      }
      continue;
    }
    next(s.dir, s.used, 0, null);
    if (s.used < mirrors && placeable(x, y)) {
      for (const out of SIDES[s.dir]) {
        const rotation = facingFor(s.dir, out);
        next(out, s.used + 1, COST.place + clicks(0, rotation) * COST.click, { type: "place", x, y, rotation });
      }
    }
  }
  if (!goal) return null;
  // Its choices, caster to shield, and the beam's tiles.
  const actions = [];
  const path = [];
  for (let s = goal; s && s.prev; s = s.prev) {
    path.unshift({ x: s.x, y: s.y });
    if (s.action) actions.unshift(s.action);
  }
  // The mirrors put down come from the movable ones not turned where they stand, nearest first.
  const kept = new Set(actions.filter((a) => a.type === "rotate").map((a) => tileKey(a.x, a.y)));
  const spare = movable.filter((entry) => !kept.has(tileKey(entry.x, entry.y)));
  const steps = [];
  const taken = new Set();
  for (const action of actions) {
    if (action.type === "mine" || action.type === "clean") steps.push(action);
    else if (action.type === "rotate" && action.clicks) steps.push({ type: "rotate", x: action.x, y: action.y, rotation: action.rotation });
  }
  for (const action of actions.filter((a) => a.type === "place")) {
    const source = spare.filter((entry) => !taken.has(tileKey(entry.x, entry.y)))
      .sort((a, b) => reach(a, action) - reach(b, action))[0];
    if (!source) return null;
    taken.add(tileKey(source.x, source.y));
    steps.push({ type: "move", from: { x: source.x, y: source.y }, x: action.x, y: action.y, rotation: action.rotation });
  }
  // A mirror in the beam's way that's only to be lifted (none of the moves took it): picked up.
  for (const action of actions.filter((a) => a.type === "pickup")) {
    if (!taken.has(tileKey(action.x, action.y))) steps.push(action);
  }
  // Checked with the room's own trace, as it'll be once every step is done.
  const overlay = new Map();
  for (const step of steps) {
    if (step.type === "mine" || step.type === "pickup") overlay.set(tileKey(step.x, step.y), null);
    if (step.type === "clean") overlay.set(tileKey(step.x, step.y), { ...room.layout.get(tileKey(step.x, step.y)), id: MS });
    if (step.type === "rotate") overlay.set(tileKey(step.x, step.y), { ...room.layout.get(tileKey(step.x, step.y)), rotation: step.rotation });
    if (step.type === "move") overlay.set(tileKey(step.from.x, step.from.y), null);
  }
  for (const step of steps) {
    if (step.type === "move") overlay.set(tileKey(step.x, step.y), { id: MP, rotation: step.rotation, x: step.x, y: step.y });
  }
  const check = trace(room, overlay);
  if (!check.hit) {
    note(`  het: the plan found didn't trace into the shield (ends ${JSON.stringify(check.path.at(-1))})`);
    return null;
  }
  return { steps, cost: Math.round(goal.cost * 10) / 10, path: check.path };
}

/** The plan for the layout now standing (worked out once it's settled, again if a done plan's beam never landed). */
function planFor(team, room) {
  const state = (room.__toaHet = room.__toaHet ?? { plan: null, layout: -1, doneAt: null });
  if (room.weakenedTicks > 0 || room.risingTicks > 0) return state;
  const layoutId = room.rotation;
  const stale = state.plan && state.doneAt !== null && team.tick - state.doneAt > REPLAN_AFTER;
  if (state.layout !== layoutId || stale) {
    state.layout = layoutId;
    state.doneAt = null;
    const solved = solve(room);
    state.plan = solved ? solved.steps.map((step) => ({ ...step, by: null, done: false })) : null;
    state.path = new Set((solved?.path ?? []).map((tile) => tileKey(tile.x, tile.y)));
    note(solved ? `  het layout ${layoutId}: ${solved.steps.map((s) => `${s.type}@${s.x},${s.y}`).join(" ") || "nothing to do"} (cost ${solved.cost})`
      : `  het layout ${layoutId}: no plan found (rotations, or one mirror moved)`);
  }
  return state;
}

/** A step's done, read off the room. */
function stepDone(room, step) {
  const entry = room.layout.get(tileKey(step.x, step.y));
  if (step.type === "mine") return !entry || entry.id === BROKEN_WALL;
  if (step.type === "clean") return !entry || entry.id !== MIRROR_DIRTY;
  if (step.type === "rotate") return entry?.id === MP && entry.rotation === step.rotation;
  if (step.type === "pickup") return entry?.id !== MP;
  if (step.type === "move") return entry?.id === MP && entry.rotation === step.rotation && !room.layout.has(tileKey(step.from.x, step.from.y));
  return true;
}

// ------------------------------------------------------------------ doing the steps

/** A free tile beside (x, y) to work it from, nearest the bot, off the beam's path where it can be. */
function besideTile(room, bot, x, y, path) {
  const here = tileOf(bot);
  const options = [];
  for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const tx = x + dx;
    const ty = y + dy;
    const tile = { x: tx, y: ty, z: 0 };
    if (room.layout.has(tileKey(tx, ty)) || !Shared.floorFree(room.area, tile)) continue;
    if (inside3x3(CASTER_TILE, tx, ty) || inside3x3(SEAL_TILE, tx, ty) || inside3x3(SHIELD_TILE, tx, ty)) continue;
    options.push({ x: tx, y: ty, onPath: path?.has(tileKey(tx, ty)) ? 1 : 0 });
  }
  options.sort((a, b) => a.onPath - b.onPath || reach(a, here) - reach(b, here));
  return options[0] ?? null;
}

function slotOf(bot, id) {
  const items = bot.getInventory().getItems();
  for (let slot = 0; slot < items.length; slot++) if (items[slot]?.getId?.() === id) return slot;
  return -1;
}

/** Works its step a tick at a time; true while it has one. */
function doStep(team, room, bot, step, path) {
  const here = tileOf(bot);
  if (step.type === "move") {
    const carrying = slotOf(bot, MIRROR_ITEM) >= 0;
    if (!carrying && room.layout.get(tileKey(step.from.x, step.from.y))?.id === MP) {
      const beside = besideTile(room, bot, step.from.x, step.from.y, path);
      if (beside && !at(bot, beside)) return goTo(team, bot, beside), true;
      room.useMirror(bot, objectFor(step.from.x, step.from.y), "Pick-up");
      think(bot, `picked up the mirror at ${step.from.x},${step.from.y}`);
      return true;
    }
    if (carrying) {
      if (!at(bot, step)) return goTo(team, bot, step), true;
      room.placeMirror(bot, slotOf(bot, MIRROR_ITEM));
      think(bot, `put the mirror down at ${step.x},${step.y}`);
      return true;
    }
    // Down: turned to its facing (it goes down facing north-east), from where it stands.
    const entry = room.layout.get(tileKey(step.x, step.y));
    if (entry?.id === MP && entry.rotation !== step.rotation) {
      const cw = (step.rotation - entry.rotation + 4) % 4;
      room.useMirror(bot, objectFor(step.x, step.y), cw === 3 ? "Rotate-anticlockwise" : "Rotate-clockwise");
    }
    return true;
  }
  const beside = besideTile(room, bot, step.x, step.y, path);
  if (reach(here, step) > 1 || (beside && reach(here, step) === 0)) {
    if (beside) goTo(team, bot, beside);
    return true;
  }
  if (bot.getMovementQueue().isMovings?.()) return true;
  if (team.tick < (bot.__toaHetActAt ?? 0)) return true;
  if (step.type === "pickup") {
    room.useMirror(bot, objectFor(step.x, step.y), "Pick-up");
    think(bot, `picked up the mirror at ${step.x},${step.y} (out of the beam's way)`);
    bot.__toaHetActAt = team.tick + 1;
  } else if (step.type === "rotate") {
    const entry = room.layout.get(tileKey(step.x, step.y));
    const cw = (step.rotation - (entry?.rotation ?? 0) + 4) % 4;
    room.useMirror(bot, objectFor(step.x, step.y), cw === 3 ? "Rotate-anticlockwise" : "Rotate-clockwise");
    bot.__toaHetActAt = team.tick + 1;
  } else if (step.type === "clean") {
    room.useMirror(bot, objectFor(step.x, step.y), "Clean");
    bot.__toaHetActAt = team.tick + 1;
  } else if (step.type === "mine") {
    room.mineWall(bot, objectFor(step.x, step.y));
    bot.__toaHetActAt = team.tick + 3;
  }
  return true;
}

// ------------------------------------------------------------------ the seal and orbs

/** Tiles 1 off the seal's 3x3 (north and south of it: the statues stand west and east). */
function sealSpots() {
  const spots = [];
  for (let x = SEAL_TILE.x; x <= SEAL_TILE.x + 2; x++) {
    spots.push({ x, y: SEAL_TILE.y + 3 }, { x, y: SEAL_TILE.y - 1 });
  }
  return spots;
}

function readySpot(team, room, bot, path) {
  const taken = new Set(team.bots.filter((other) => other !== bot && other.__toaHetSpot).map((other) => tileKey(other.__toaHetSpot.x, other.__toaHetSpot.y)));
  const usable = sealSpots().filter((tile) => !room.layout.has(tileKey(tile.x, tile.y)) && Shared.floorFree(room.area, { ...tile, z: 0 }) && !path?.has(tileKey(tile.x, tile.y)));
  const spot = usable.find((tile) => !taken.has(tileKey(tile.x, tile.y))) ?? usable[0] ?? sealSpots()[0];
  return spot;
}

/** The seal's weakened: everyone at it and mining (Het: destroySeal swings until the window shuts). */
function mineSeal(team, room, bot) {
  const window = room.__toaHetWindow ?? 0;
  const spot = bot.__toaHetSpot ?? readySpot(team, room, bot, null);
  bot.__toaHetSpot = spot;
  const here = tileOf(bot);
  const seal = room.seal ? tileOf(room.seal) : SEAL_TILE;
  if (here.x < seal.x - 1 || here.x > seal.x + 3 || here.y < seal.y - 1 || here.y > seal.y + 3) {
    goTo(team, bot, spot);
    return;
  }
  if (bot.getMovementQueue().isMovings?.()) return;
  if (bot.__toaHetMined === window) return;
  bot.__toaHetMined = window;
  room.destroySeal(bot);
}

/** An orb rolling at its tile within ORB_LOOKAHEAD: a step to the side of its line. */
function dodgeOrb(room, bot) {
  const here = tileOf(bot);
  for (const orb of room.orbs ?? []) {
    const [dx, dy] = DIRECTION[orb.__toaOrb] ?? [0, 0];
    const o = tileOf(orb);
    let coming = false;
    for (let step = 1; step <= ORB_LOOKAHEAD; step++) if (o.x + dx * step === here.x && o.y + dy * step === here.y) coming = true;
    if (!coming) continue;
    for (const [sx, sy] of dx ? [[0, 1], [0, -1]] : [[1, 0], [-1, 0]]) {
      const tile = { x: here.x + sx, y: here.y + sy, z: 0 };
      if (room.layout.has(tileKey(tile.x, tile.y)) || !Shared.floorFree(room.area, tile)) continue;
      walk(bot, tile);
      return true;
    }
  }
  return false;
}

// ------------------------------------------------------------------ per tick

/** Once a tick for the team: the owner's crossing read, the layout solved, the weakened window counted. */
function teamTick(team, room) {
  if (!isHetPuzzle(room) || room.isCompleted()) return;
  watchOwner(team, room);
  if (!room.isStarted()) return;
  const weak = room.weakenedTicks > 0;
  if (weak && !room.__toaHetWasWeak) room.__toaHetWindow = (room.__toaHetWindow ?? 0) + 1;
  room.__toaHetWasWeak = weak;
  const state = planFor(team, room);
  if (!state.plan) return;
  for (const step of state.plan) if (!step.done && stepDone(room, step)) step.done = true;
  if (state.doneAt === null && state.plan.every((step) => step.done)) state.doneAt = team.tick;
  // The free bots take the steps left, nearest first.
  const busy = new Set(state.plan.filter((step) => !step.done && step.by).map((step) => step.by));
  for (const step of state.plan) {
    if (step.done || (step.by && team.bots.includes(step.by) && step.by.getHitpoints() > 0)) continue;
    const free = team.bots.filter((bot) => !busy.has(bot) && bot.getHitpoints() > 0 && bot.__toaInHet);
    if (!free.length) break;
    const target = step.type === "move" ? step.from : step;
    free.sort((a, b) => reach(tileOf(a), target) - reach(tileOf(b), target));
    step.by = free[0];
    busy.add(free[0]);
    think(free[0], `het: ${step.type} at ${step.x},${step.y}`);
  }
}

/** Each tick for a bot in the Het puzzle: true when this play took it (after crossing), false to gather round its owner. */
function tick(team, room, bot) {
  if (!isHetPuzzle(room)) return false;
  if (room.isCompleted()) {
    if (bot.__toaInHet) {
      bot.__toaInHet = false;
      bot.getInventory().delete(core.ItemIdentifiers[PICKAXE], 28);
      bot.getInventory().delete(MIRROR_ITEM, 28);
      bot.__toaHetSpot = null;
      think(bot, "HET_PUZZLE done");
    }
    return false;
  }
  const state = watchOwner(team, room);
  if (!state.crossed) return false;
  if (bot.getHitpoints() <= 0 || room.raid.member(bot).ghost) return true;
  if (cross(team, room, bot, state.crossed)) return true;
  bot.__toaInHet = true;
  if (!room.isStarted()) return true;
  // Its pickaxe for the room (Mining finds the best one it carries).
  const pickaxe = core.ItemIdentifiers[PICKAXE];
  if (!bot.getInventory().contains(pickaxe) && bot.getInventory().getFreeSlots() > 0) bot.getInventory().adds(pickaxe, 1);
  if (room.weakenedTicks > 0) {
    mineSeal(team, room, bot);
    return true;
  }
  const het = room.__toaHet ?? {};
  if (dodgeOrb(room, bot)) return true;
  const step = het.plan?.find((s) => !s.done && s.by === bot);
  if (step) {
    doStep(team, room, bot, step, het.path);
    return true;
  }
  // Nothing to do: ready 1 tile off the seal, off the beam's path (the 8-hit pro start).
  const spot = readySpot(team, room, bot, het.path);
  bot.__toaHetSpot = spot;
  if (!at(bot, spot)) goTo(team, bot, spot);
  return true;
}

module.exports = { init, tick, teamTick, isHetPuzzle, solve, trace };
