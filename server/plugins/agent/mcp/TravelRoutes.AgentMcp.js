// Route planning for travel_to: A* over tile collision on every floor, joined by transports
// (doors, stairs, shortcuts, boats ...) from plugins/agent/data/transports.json and closed doors
// found on the map. A transport is an edge from the tile a player clicks it from to where it
// takes them; the walk between transports follows the server's collision.
//
// Pure: collision, doors and which transports may be used are passed in.

// Collision flags, as in RsmodRouteFinding.
const WALL_NORTH_WEST = 0x1;
const WALL_NORTH = 0x2;
const WALL_NORTH_EAST = 0x4;
const WALL_EAST = 0x8;
const WALL_SOUTH_EAST = 0x10;
const WALL_SOUTH = 0x20;
const WALL_SOUTH_WEST = 0x40;
const WALL_WEST = 0x80;
const LOC = 0x100;
const FLOOR_BLOCKED = 0x200000 | 0x40000;
const BLOCKED = LOC | FLOOR_BLOCKED;

// Walls that stop a step into a tile, by the direction of the step.
const STRAIGHT = [
  { dx: 0, dy: 1, wall: WALL_SOUTH },
  { dx: 1, dy: 0, wall: WALL_WEST },
  { dx: 0, dy: -1, wall: WALL_NORTH },
  { dx: -1, dy: 0, wall: WALL_EAST },
];
const DIAGONAL = [
  { dx: 1, dy: 1, corner: WALL_SOUTH_WEST | WALL_SOUTH | WALL_WEST, x: WALL_WEST, y: WALL_SOUTH },
  { dx: -1, dy: 1, corner: WALL_SOUTH_EAST | WALL_SOUTH | WALL_EAST, x: WALL_EAST, y: WALL_SOUTH },
  { dx: 1, dy: -1, corner: WALL_NORTH_WEST | WALL_NORTH | WALL_WEST, x: WALL_WEST, y: WALL_NORTH },
  { dx: -1, dy: -1, corner: WALL_NORTH_EAST | WALL_NORTH | WALL_EAST, x: WALL_EAST, y: WALL_NORTH },
];

// Tiles searched per plan: bounds the cost of proving a goal unreachable.
const MAX_EXPANSIONS = 600000;
// A door costs a few steps more than walking past it, so open ways are preferred.
const DOOR_COST = 4;
// The goal tile may itself be blocked (a rock, a counter): this close counts.
const GOAL_REACH = 1;
// CUSTOM(autoskill-routes): how far north of the ground above it an underground map lies, for the heuristic below.
const UNDERGROUND_Y = 6400;
// Split a long auto-skill search across event-loop turns so game ticks and stop clicks keep running.
const SEARCH_SLICE_EXPANSIONS = 2048;
const SEARCH_SLICE_MS = 8;

const MAP_SIZE = 16384;
const PLANE_SIZE = MAP_SIZE * MAP_SIZE;
const key = (x, y, z) => z * PLANE_SIZE + x * MAP_SIZE + y;
const unkey = (k) => ({ z: Math.floor(k / PLANE_SIZE), x: Math.floor(k / MAP_SIZE) % MAP_SIZE, y: k % MAP_SIZE });
const onMap = (x, y, z) => x >= 0 && x < MAP_SIZE && y >= 0 && y < MAP_SIZE && z >= 0;
const above = (y) => (y >= UNDERGROUND_Y ? y - UNDERGROUND_Y : y);
const transportSpan = (x, y, tx, ty) => Math.max(Math.abs(x - tx), Math.abs(above(y) - above(ty)));

/** Binary min-heap of keys by f-score. */
class Heap {
  constructor() {
    this.items = [];
    this.scores = [];
  }
  push(item, score) {
    const { items, scores } = this;
    let index = items.length;
    items.push(item);
    scores.push(score);
    while (index > 0) {
      const up = (index - 1) >> 1;
      if (scores[up] <= score) break;
      items[index] = items[up];
      scores[index] = scores[up];
      index = up;
    }
    items[index] = item;
    scores[index] = score;
  }
  pop() {
    const { items, scores } = this;
    const top = items[0];
    const lastItem = items.pop();
    const lastScore = scores.pop();
    if (items.length > 0) {
      let index = 0;
      for (;;) {
        let child = index * 2 + 1;
        if (child >= items.length) break;
        if (child + 1 < items.length && scores[child + 1] < scores[child]) child += 1;
        if (scores[child] >= lastScore) break;
        items[index] = items[child];
        scores[index] = scores[child];
        index = child;
      }
      items[index] = lastItem;
      scores[index] = lastScore;
    }
    return top;
  }
  get size() {
    return this.items.length;
  }
  get bestScore() {
    return this.scores[0] ?? Infinity;
  }
}

/** Transport rows indexed by the tile they are clicked from. */
function indexTransports(data) {
  const byOrigin = new Map();
  const [from, to, menu, id, ...fields] = data.columns;
  for (const [type, rows] of Object.entries(data.transports)) {
    for (const row of rows) {
      const transport = { type, from: row[0], to: row[1], menu: row[2], id: row[3] };
      fields.forEach((field, index) => {
        if (row[4 + index] != null) transport[field] = row[4 + index];
      });
      const at = key(...transport.from);
      if (!byOrigin.has(at)) byOrigin.set(at, []);
      byOrigin.get(at).push(transport);
    }
  }
  return byOrigin;
}

/**
 * @param from {x, y, z}
 * @param to {x, y, z}
 * @param getFlag (x, y, z) => collision flags; a tile outside the map should report BLOCKED
 * @param transportsAt (x, y, z) => transports clicked from that tile
 * @param doorAt (x, y, z, otherX, otherY) => a closed door/gate on that edge as a transport-like
 *   { menu, id, object }, or null; used where no transport row crosses the wall
 * @param usable (transport) => true when the route may take it
 * @param goalReach how close to `to` counts as there (0: the exact tile)
 * @returns {{ steps: {x, y, z, via?}[], cost, expansions } | null} where `via` is the transport
 *   that reached that step (walks have none)
 */
function searchToTile({ from, to, goalReach = GOAL_REACH, ...options }) {
  // Estimating in the space above ground points the search towards a dungeon's entrance.
  const goalY = above(to.y);
  const heuristic = (x, y) => Math.max(0, Math.abs(x - to.x) - goalReach, Math.abs(above(y) - goalY) - goalReach);
  const atGoal = (x, y, z) => z === to.z && Math.max(Math.abs(x - to.x), Math.abs(y - to.y)) <= goalReach;
  return searchTravel({ ...options, from, atGoal, heuristic });
}

function planTravel(options) {
  return searchToTile(options).next().value;
}

async function finishInSlices(search, stopped = () => false) {
  while (!stopped()) {
    const { done, value } = search.next();
    if (done) return value;
    await new Promise(setImmediate);
  }
  return null;
}

function planTravelAsync({ stopped, ...options }) {
  return finishInSlices(searchToTile({ ...options, slice: SEARCH_SLICE_EXPANSIONS }), stopped);
}

/** Search once for the reachable destination with the lowest route cost plus its optional preference penalty. */
async function planTravelToAny({ destinations, goalReach = GOAL_REACH, stopped, allowGoal, ...options }) {
  if (destinations.length === 0) return null;
  const goals = new Map();
  const projected = [];
  for (const destination of destinations) {
    const { x, y, z } = destination;
    const reach = destination.reach ?? goalReach;
    const extent = Math.max(1, destination.size ?? 1) - 1;
    const penalty = Number.isSafeInteger(destination.routePenalty) ? Math.max(0, destination.routePenalty) : 0;
    let hasGoal = false;
    for (let dx = -reach; dx <= reach + extent; dx++) {
      for (let dy = -reach; dy <= reach + extent; dy++) {
        const tx = x + dx, ty = y + dy;
        if (!onMap(tx, ty, z) || (allowGoal && !allowGoal(tx, ty, z))) continue;
        const tile = key(tx, ty, z);
        const other = goals.get(tile);
        if (!other || penalty < other.penalty) goals.set(tile, { destination, penalty });
        hasGoal = true;
      }
    }
    if (hasGoal) projected.push({ minX: x - reach, maxX: x + extent + reach, minY: above(y) - reach,
      maxY: above(y) + extent + reach, penalty });
  }
  if (goals.size === 0) return null;
  const heuristic = (x, y) => {
    const surfaceY = above(y);
    let nearest = Infinity;
    for (const bounds of projected) {
      const distance = Math.max(0, bounds.minX - x, x - bounds.maxX, bounds.minY - surfaceY, surfaceY - bounds.maxY) + bounds.penalty;
      if (distance < nearest) nearest = distance;
      if (nearest === 0) break;
    }
    return nearest;
  };
  const goal = (x, y, z) => goals.get(key(x, y, z));
  const search = searchTravel({
    ...options, atGoal: (x, y, z) => goal(x, y, z) !== undefined, penaltyAtGoal: (x, y, z) => goal(x, y, z).penalty,
    heuristic, costOfTransport: walkingTransportCost, slice: SEARCH_SLICE_EXPANSIONS,
  });
  const route = await finishInSlices(search, stopped);
  if (!route) return null;
  const end = route.steps.at(-1);
  return { ...route, destination: goal(end.x, end.y, end.z).destination };
}

function defaultTransportCost(x, y, tx, ty, transport) {
  const span = transportSpan(x, y, tx, ty);
  return Math.max(1, transport.ticks ?? span, span <= 1 ? DOOR_COST : 0);
}

// CUSTOM(mapwalk): use this cost for automated walking instead of pricing long portal rides by their animation time.
function walkingTransportCost(x, y, tx, ty, transport) {
  // Charge at least the distance in the heuristic's coordinate space. An instant ride
  // across the map should not turn an ordinary walk into a chain of minigame portals.
  const span = transportSpan(x, y, tx, ty);
  return Math.max(1, span, transport.ticks ?? 0, span <= 1 ? DOOR_COST : 0);
}

function* searchTravel({
  from, atGoal, heuristic, getFlag, transportsAt, doorAt = () => null, usable = () => true,
  maxExpansions = MAX_EXPANSIONS, costOfTransport = defaultTransportCost, slice = 0, allowStep, penaltyAtGoal,
}) {
  if (!onMap(from.x, from.y, from.z)) return null;
  // One compact page per visited map square and floor. A world-spanning search can run
  // to completion without keeping several hash-table entries for every visited tile.
  const pages = new Map();
  const pageKey = (x, y, z) => z * 65536 + (x >> 6) * 256 + (y >> 6);
  const tileIndex = (x, y) => (x & 63) * 64 + (y & 63);
  const via = new Map();
  const open = new Heap();
  let expansions = 0;
  let found = null;
  let bestGoalScore = Infinity;
  let sliceStartedAt = slice ? performance.now() : 0;

  function enqueue(x, y, z, cost, previous, transport) {
    const region = pageKey(x, y, z);
    let page = pages.get(region);
    if (!page) {
      page = { costs: new Int32Array(4096), parents: new Float64Array(4096) };
      pages.set(region, page);
    }
    const index = tileIndex(x, y);
    const stored = page.costs[index];
    // Zero is unseen and a negative value marks a closed tile.
    if (stored < 0 || (stored > 0 && cost + 1 >= stored)) return;
    const next = key(x, y, z);
    page.costs[index] = cost + 1;
    page.parents[index] = previous + 1;
    if (transport) via.set(next, transport);
    else via.delete(next);
    open.push(next, cost + heuristic(x, y));
  }

  enqueue(from.x, from.y, from.z, 0, -1);

  while (open.bestScore < bestGoalScore && expansions < maxExpansions) {
    const current = open.pop();
    const { x, y, z } = unkey(current);
    const page = pages.get(pageKey(x, y, z));
    const index = tileIndex(x, y);
    const stored = page.costs[index];
    if (stored < 0) continue;
    page.costs[index] = -stored;
    expansions += 1;
    if (atGoal(x, y, z)) {
      const penalty = penaltyAtGoal?.(x, y, z) ?? 0;
      const score = stored - 1 + penalty;
      if (score < bestGoalScore) {
        found = current;
        bestGoalScore = score;
      }
      // A zero-penalty goal has no remaining cost. Otherwise keep exploring cheaper alternatives.
      if (!penalty) break;
    }
    const relax = (nx, ny, nz, stepCost, transport) => {
      if (!onMap(nx, ny, nz) || (allowStep && !allowStep(x, y, z, nx, ny, nz))) return;
      enqueue(nx, ny, nz, stored - 1 + stepCost, current, transport);
    };
    for (const move of STRAIGHT) {
      const nx = x + move.dx;
      const ny = y + move.dy;
      const flag = getFlag(nx, ny, z);
      if (flag & FLOOR_BLOCKED) continue;
      // A closed door blocking its whole tile (a diagonal door, a gate loc) is opened like one in a wall.
      const onTile = (flag & LOC) !== 0;
      if (onTile || flag & move.wall) {
        // Through a wall only by a closed door with no transport row of its own.
        if (transportsAt(x, y, z).some(({ to: [tx, ty, tz] }) => tx === nx && ty === ny && tz === z)) continue;
        const found = onTile ? doorAt(nx, ny, z, x, y) : doorAt(nx, ny, z, x, y) ?? doorAt(x, y, z, nx, ny);
        const door = found && { ...found, from: [x, y, z], to: [nx, ny, z] };
        // CUSTOM(mapwalk): include unmet tolls when comparing diagnostic routes through native doors.
        if (door && usable(door)) relax(nx, ny, z, costOfTransport(x, y, nx, ny, door), door);
        continue;
      }
      relax(nx, ny, z, 1, null);
    }
    for (const move of DIAGONAL) {
      const nx = x + move.dx;
      const ny = y + move.dy;
      if (getFlag(nx, ny, z) & (BLOCKED | move.corner)) continue;
      if (getFlag(nx, y, z) & (BLOCKED | move.x)) continue;
      if (getFlag(x, ny, z) & (BLOCKED | move.y)) continue;
      relax(nx, ny, z, 1, null);
    }
    for (const transport of transportsAt(x, y, z)) {
      if (!usable(transport)) continue;
      const [tx, ty, tz] = transport.to;
      if (onMap(tx, ty, tz)) relax(tx, ty, tz, costOfTransport(x, y, tx, ty, transport), transport);
    }
    if (slice && (expansions % slice === 0 || (expansions % 32 === 0 && performance.now() - sliceStartedAt >= SEARCH_SLICE_MS))) {
      yield;
      sliceStartedAt = performance.now();
    }
  }
  if (found === null) return null;
  const steps = [];
  for (let at = found; at >= 0;) {
    const tile = unkey(at);
    const page = pages.get(pageKey(tile.x, tile.y, tile.z));
    const transport = via.get(at);
    steps.push(transport ? { ...tile, via: transport } : tile);
    at = page.parents[tileIndex(tile.x, tile.y)] - 1;
  }
  steps.reverse();
  const end = steps[steps.length - 1];
  const cost = -pages.get(pageKey(end.x, end.y, end.z)).costs[tileIndex(end.x, end.y)] - 1;
  return { steps, cost, expansions };
}

/**
 * The requirements of a transport a player doesn't meet, as readable reasons, in the
 * Shortest Path table's notation: skills "30 Agility;50 Strength"; items "COINS=30",
 * "AXE=1&MACHETE=1" (all of), "AIR_RUNE=3|DUST_RUNE=3" (any of), a quantity of 0 meaning
 * none held; quests by name; varbits/varps "538=1", ">", "<", "&" (bits set), "@" (a
 * cooldown, not checked); an item alternative UNLOCK_<NAME> is an account unlock (a stored
 * canoe axe, a diary). `player` reads the state: level(skill name) (undefined when unknown),
 * count(item ids), unlocked(name without UNLOCK_; false when the server doesn't track it),
 * questComplete(name), varbit(id), varp(id).
 */
function unmetRequirements(transport, itemGroups, player, emit) {
  const reasons = [];
  const list = (text) => String(text ?? "").split(";").map((entry) => entry.trim()).filter(Boolean);
  for (const entry of list(transport.skills)) {
    const [level, ...name] = entry.split(/\s+/);
    const current = player.level(name.join(" "));
    if (current === undefined) reasons.push(`skill ${entry} (unknown here)`);
    else if (current < Number(level)) reasons.push(entry);
  }
  for (const all of String(transport.items ?? "").replace(/\s+/g, "").toUpperCase().split("&").filter(Boolean)) {
    const met = all.split("|").filter(Boolean).some((option) => {
      const [name, quantity] = option.split("=");
      if (name.startsWith("UNLOCK_")) return player.unlocked(name.slice("UNLOCK_".length)) === true;
      const ids = itemGroups[name] ?? (Number.isInteger(Number(name)) ? [Number(name)] : []);
      const required = Number(quantity) || 0;
      const held = player.count(ids);
      return required === 0 ? held === 0 : held >= required;
    });
    if (!met) reasons.push(`items ${all}`);
  }
  const quests = list(transport.quests);
  // A native quest can declare the requirement of the transport it owns.
  emit?.("travel:quest-requirements", { transport, quests });
  for (const name of new Set(quests)) {
    if (!player.questComplete(name)) reasons.push(`quest ${name}`);
  }
  for (const [field, read, label] of [["varbits", player.varbit, "varbit"], ["varps", player.varp, "varp"]]) {
    for (const entry of list(transport[field])) {
      const match = /^(\d+)([=&@<>])(\d+)$/.exec(entry);
      if (!match || match[2] === "@") continue;
      const value = Number(read(Number(match[1])) ?? 0);
      const wanted = Number(match[3]);
      const met = match[2] === "=" ? value === wanted : match[2] === ">" ? value > wanted
        : match[2] === "<" ? value < wanted : (value & wanted) !== 0;
      if (!met) reasons.push(`${label} ${entry} (is ${value})`);
    }
  }
  return reasons;
}

/** The steps split into walks (tile lists) and the transports between them. */
function toLegs(steps) {
  const legs = [];
  let walk = [steps[0]];
  for (const step of steps.slice(1)) {
    if (!step.via) {
      walk.push(step);
      continue;
    }
    if (walk.length > 1) legs.push({ kind: "walk", tiles: walk });
    legs.push({ kind: "transport", transport: step.via, arrive: { x: step.x, y: step.y, z: step.z } });
    walk = [{ x: step.x, y: step.y, z: step.z }];
  }
  if (walk.length > 1) legs.push({ kind: "walk", tiles: walk });
  return legs;
}

// skipWalks: tiles walked either side of an area change, so its enter and leave hooks run on a
// real step; and the shortest stretch worth moving over in one hop instead of walking.
const SKIP_MARGIN = 3;
const MIN_SKIP = 5;

/**
 * A walk leg's tiles split into stretches to skip and stretches to walk, as steps from tiles[0]:
 * `{ skip: i }` moves straight to tiles[i]; `{ walk: i }` walks to it. A walk covers `margin`
 * tiles either side of every change of `areaAt` (an Area's hooks, a multi-combat or wilderness
 * edge) and every tile `unsafe` marks; a skip shorter than `minSkip` is walked instead.
 */
function skipPlan(tiles, { areaAt, unsafe = () => false, margin = SKIP_MARGIN, minSkip = MIN_SKIP }) {
  const last = tiles.length - 1;
  const areas = tiles.map(areaAt);
  const walk = tiles.map(unsafe);
  for (let i = 1; i <= last; i++) {
    if (areas[i] === areas[i - 1]) continue;
    for (let j = Math.max(0, i - margin); j <= Math.min(last, i + margin - 1); j++) walk[j] = true;
  }
  const steps = [];
  for (let at = 0; at < last;) {
    let end = at + 1;
    const skipping = !walk[end];
    while (end < last && !walk[end + 1] === skipping) end++;
    const kind = skipping && end - at >= minSkip ? "skip" : "walk";
    const previous = steps[steps.length - 1];
    if (kind === "walk" && previous && "walk" in previous) previous.walk = end;
    else steps.push({ [kind]: end });
    at = end;
  }
  return steps;
}

module.exports = { planTravel, planTravelAsync, planTravelToAny, walkingTransportCost, toLegs, indexTransports, unmetRequirements, skipPlan, key, BLOCKED };
