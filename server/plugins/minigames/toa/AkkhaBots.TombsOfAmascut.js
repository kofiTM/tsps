"use strict";

/**
 * Server custom (kofi, 2026-11-06): the Tombs of Amascut bots against Akkha (Path of Het's boss,
 * Akkha.TombsOfAmascut.js), played as the pros do. Run from Bots.TombsOfAmascut.js each tick for a bot in the room;
 * crossing in with the owner is the Crondis play's (CrondisBots: watchOwner / cross).
 *
 * Wiki (Akkha; Tombs of Amascut/Strategies) and the butterfly guides:
 * - His form decides his prayers: melee form - hurt only by magic; ranged form - only by melee; magic form - only
 *   by ranged. Every bot switches to that style (its three-way switch), the shadow when he's melee. The bowfa bot keeps
 *   its bow all fight (kofi 23:37).
 * - Protection prayer against his style; Protect from Magic in the final stand.
 * - Roles: one tank (the mage, else the ranger) who is always closest to him, so he comes back to it after every special
 *   (Wiki: he targets whoever is nearest his centre). In his melee form the tank kites him (the butterfly: shoot with
 *   the shadow, run off before he's in reach) - he only ever reaches it if it's cornered. Everyone else stands 5-8
 *   tiles off him ("non-butterflying players stand off at the compass points"), the melee going in only in his ranged
 *   form (hurt only by melee) and back out before his magic form ends (so the tank is closest when melee comes).
 * - Detonate: everyone on the tank's tile (stacked, no one's in another's plus).
 * - Trailing orbs: no one moves while they materialise.
 * - Memory blast: the lit quadrants watched as they light; for each blast, in the quadrant lit for it.
 * - Shadows (80/60/40/20%): all on one shadow (the nearest the tank's); once it's down the fight moves into its quadrant -
 *   he's only hurt standing there, and its shadow can't blast it - the tank leads him in.
 * - Final stand: melee on the real shadow (it alone takes melee) until it moves corner; the white orbs stepped aside from.
 */

const Shared = require("./Shared.TombsOfAmascut");
const Crondis = require("./CrondisBots.TombsOfAmascut");
const Gear = require("./Gear.TombsOfAmascut");

const { watchOwner, cross, walk, think, tileOf, reach, at, consume, pray } = Crondis;

// ------------------------------------------------------------------ the room's own values (Akkha.TombsOfAmascut.js)

const QUADRANT_BASE = { x: 3681, y: 5408 };
const ARENA = { minX: 3671, minY: 5398, maxX: 3690, maxY: 5417 };
/** The quadrant lights in his memory: object id -> quadrant (Akkha: QUADRANT_LIGHTS). */
const LIGHT_QUADRANT = { 45871: 0, 45869: 1, 45870: 2, 45868: 3 };
/** A tile in each quadrant close to the middle (off his 3x3 at the memory tile), to stand in for a memory blast. */
const MEMORY_SAFE = [{ x: 3682, y: 5410 }, { x: 3684, y: 5406 }, { x: 3679, y: 5405 }, { x: 3679, y: 5409 }];
/** Deep in each quadrant (where its shadow stood): the tank leads him in here once that shadow's down. */
const LURE = [{ x: 3686, y: 5412 }, { x: 3686, y: 5403 }, { x: 3675, y: 5403 }, { x: 3675, y: 5412 }];
const DIRECTION = {
  NORTH: [0, 1], SOUTH: [0, -1], EAST: [1, 0], WEST: [-1, 0],
  NORTH_EAST: [1, 1], NORTH_WEST: [-1, 1], SOUTH_EAST: [1, -1], SOUTH_WEST: [-1, -1],
};

/** His form -> the style it's hurt by (Akkha filterDamage), and the prayer against it. */
const WEAK_TO = { melee: "mage", ranged: "melee", magic: "range" };
const PROTECT = { melee: "PROTECT_FROM_MELEE", ranged: "PROTECT_FROM_MISSILES", magic: "PROTECT_FROM_MAGIC" };
/** The tank, by role, first found. */
const TANK_ROLES = ["mage", "rdps", "mdps", "bowfa"];

/** The kiter runs once he's this near (tiles off his 3x3), to a tile at least KITE_TO off; attacks from KITE_SHOOT. */
const KITE_RUN_AT = 2;
const KITE_TO = 3;
const KITE_SHOOT = 3;
/**
 * The circle kite (kofi 23:50: circle him, never hit, never out of the mages' range): round the middle of the fight's
 * area at this radius - the whole arena, or the one quadrant he can be hurt in while shadows stand.
 */
const ARENA_CENTRE = { x: 3680.5, y: 5407.5 };
const ARENA_RADIUS = 5.5;
const QUADRANT_CENTRES = [{ x: 3685.5, y: 5412.5 }, { x: 3685.5, y: 5402.5 }, { x: 3675.5, y: 5402.5 }, { x: 3675.5, y: 5412.5 }];
const QUADRANT_RADIUS = 3.5;
/** How far round the circle each run goes (degrees), tried in this order. */
const KITE_STEPS = [75, 100, 55, 130, 35];
/** Everyone else: inside the circle, this far off his 3x3, near the middle (well in range of him). */
const POST_MIN = 3;
const POST_MAX = 8;
/** How far ahead an unstable orb is stepped away from. */
const ORB_LOOKAHEAD = 2;
/** A status line in the log every this many ticks. */
const STATUS_TICKS = 5;

let core = null;
let note = () => {};

function init(pluginCore, log) {
  core = pluginCore;
  note = log;
}

const tileKey = (x, y) => `${x},${y}`;

function isAkkha(room) {
  return room?.key === "HET_BOSS";
}

function quadrantOf(tile) {
  if (tile.x >= QUADRANT_BASE.x) return tile.y >= QUADRANT_BASE.y ? 0 : 1;
  return tile.y >= QUADRANT_BASE.y ? 3 : 2;
}

/** Tiles from `tile` to his 3x3 (0 underneath, 1 beside). */
function offHim(room, tile) {
  const a = tileOf(room.akkha);
  const dx = tile.x < a.x ? a.x - tile.x : Math.max(0, tile.x - (a.x + 2));
  const dy = tile.y < a.y ? a.y - tile.y : Math.max(0, tile.y - (a.y + 2));
  return Math.max(dx, dy);
}

function alive(npc) {
  return !!npc && npc.getHitpoints() > 0 && npc.isRegistered?.() !== false;
}

// ------------------------------------------------------------------ watching the room

/** The quadrants as they light for a memory blast, and how many of its blasts have gone (the room's own calls). */
function watchMemory(room) {
  if (room.__akkhaWatched) return;
  room.__akkhaWatched = true;
  room.__akkhaLights = [];
  room.__akkhaBlasts = 0;
  const setObject = room.setObject.bind(room);
  room.setObject = (id, tile, ...rest) => {
    if (LIGHT_QUADRANT[id] !== undefined) room.__akkhaLights.push(LIGHT_QUADRANT[id]);
    return setObject(id, tile, ...rest);
  };
  const memoryBlast = room.memoryBlast.bind(room);
  room.memoryBlast = (...args) => {
    room.__akkhaLights = [];
    room.__akkhaBlasts = 0;
    note("  akkha: memory blast");
    return memoryBlast(...args);
  };
  const quadrantBlast = room.quadrantBlast.bind(room);
  room.quadrantBlast = (fromShadow, quadrants) => {
    if (!fromShadow) room.__akkhaBlasts++;
    return quadrantBlast(fromShadow, quadrants);
  };
}

/** The quadrant whose shadow is down (he can be hurt only there while the others live); null with no shadows up. */
function clearedQuadrant(room) {
  const shadows = room.shadows ?? [];
  if (!shadows.some(alive)) return null;
  const down = [0, 1, 2, 3].filter((q) => !alive(shadows[q]));
  return down.length ? down[0] : -1; // -1: all four up - one must be killed
}

/** The team's tank: the one picked, while it lives; else the first by TANK_ROLES. */
function tankOf(team, room) {
  const current = room.__akkhaTank;
  const rank = (bot) => {
    const at = TANK_ROLES.indexOf(bot.__toaRole);
    return at < 0 ? TANK_ROLES.length : at;
  };
  const living = team.bots.filter((bot) => bot.getHitpoints() > 0 && room.inChallenge(bot));
  // The mage if one's in (kofi 23:50: a melee was made tank, crossing in first), else the next role down.
  const best = living.slice().sort((a, b) => rank(a) - rank(b))[0] ?? null;
  const keep = current && living.includes(current) && (!best || rank(current) <= rank(best));
  if (keep) return current;
  if (best && best !== current) {
    room.__akkhaTank = best;
    note(`  akkha: ${best.getUsername()} (${best.__toaRole}) tanks`);
  }
  return best;
}

function circleOf(area) {
  return area !== null && area >= 0 ? { centre: QUADRANT_CENTRES[area], radius: QUADRANT_RADIUS } : { centre: ARENA_CENTRE, radius: ARENA_RADIUS };
}

function inArea(room, tile, quadrant) {
  if (tile.x < ARENA.minX || tile.x > ARENA.maxX || tile.y < ARENA.minY || tile.y > ARENA.maxY) return false;
  if (quadrant !== null && quadrant >= 0 && quadrantOf(tile) !== quadrant) return false;
  if (room.akkha && offHim(room, tile) === 0) return false;
  for (const orb of room.trailOrbs?.keys?.() ?? []) {
    const o = tileOf(orb);
    if (o.x === tile.x && o.y === tile.y) return false;
  }
  return Shared.floorFree(room.area, { ...tile, z: 1 });
}

// ------------------------------------------------------------------ moving and attacking

function stop(bot) {
  bot.getCombat().clearInteraction?.();
}

function attack(bot, npc) {
  if (!alive(npc)) return;
  if (bot.getCombat().getTarget?.() !== npc) bot.getCombat().attack(npc);
}

/**
 * At Akkha only when it'll land (kofi 23:58: 0s while he was protecting): never while he's on a quadrant whose shadow
 * stands (immune), never with a weapon he's praying against - the switch to `style` has to be in its hand first.
 */
function attackAkkha(room, bot, style) {
  const akkha = room.akkha;
  if (!alive(akkha)) return;
  const inHand = Gear.styleInHand(bot);
  const immune = room.onShadedQuadrant?.() === true;
  // The bowfa bot keeps its bow (kofi): only at him in his magic form, the one range hurts.
  const prayedAgainst = !room.standing && WEAK_TO[room.style] !== style;
  if (immune || prayedAgainst || inHand !== style) {
    if (bot.getCombat().getTarget?.() === akkha) stop(bot);
    const why = immune ? "immune (shaded quadrant)" : prayedAgainst ? `he's praying against ${style}` : `${inHand} in hand, wants ${style}`;
    if (bot.__akkhaHeld !== why) think(bot, `holding off Akkha: ${why}`);
    bot.__akkhaHeld = why;
    return;
  }
  bot.__akkhaHeld = null;
  attack(bot, akkha);
}

/**
 * The circle kite (kofi 00:40: the corner-to-corner zig-zagged - he steps every tick, so the corners never held): the
 * tank runs round him on the ring of tiles RING off his 3x3, always the same way round (back the other way only at a
 * wall), two tiles a tick against his one, so he's turning after it and never reaches it. It stops to shoot only
 * when he's at least RING off and its attack is ready - one tick still, then on round.
 */
/** Ring 4 off his 3x3 (kofi 07:48: at 3 he closed to 1 and hit): after his step it's still 3 off. */
const RING = 4;

/**
 * Leading him somewhere in his melee form (kofi 07:48: walked straight past him to the quadrant and took hits): a run of
 * 1-2 tiles that gets nearer `goal`, only onto tiles at least 3 off him; round the ring if nothing nearer is safe.
 */
function kiteToward(room, bot, goal) {
  const here = tileOf(bot);
  let best = null;
  let bestScore = Infinity;
  for (let dx = -2; dx <= 2; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      if (!dx && !dy) continue;
      const tile = { x: here.x + dx, y: here.y + dy };
      if (!onFloor(tile, 0) || !inArea(room, tile, null) || offHim(room, tile) < 3) continue;
      const score = Math.hypot(tile.x - goal.x, tile.y - goal.y) - offHim(room, tile) * 0.3;
      if (score < bestScore) {
        best = tile;
        bestScore = score;
      }
    }
  }
  return best ?? ringStep(room, bot, null);
}

/** The arena's real floor (the room's quadrant columns - it's an octagon, the corners are wall). */
const FLOOR_COLUMNS = [
  [[3681, 5408, 5417], [3682, 5408, 5417], [3683, 5408, 5416], [3684, 5408, 5416], [3685, 5408, 5416], [3686, 5408, 5415], [3687, 5408, 5414], [3688, 5408, 5413], [3689, 5408, 5412], [3690, 5408, 5409]],
  [[3681, 5398, 5407], [3682, 5398, 5407], [3683, 5399, 5407], [3684, 5399, 5407], [3685, 5399, 5407], [3686, 5400, 5407], [3687, 5401, 5407], [3688, 5402, 5407], [3689, 5403, 5407], [3690, 5406, 5407]],
  [[3671, 5406, 5407], [3672, 5403, 5407], [3673, 5402, 5407], [3674, 5401, 5407], [3675, 5400, 5407], [3676, 5399, 5407], [3677, 5399, 5407], [3678, 5399, 5407], [3679, 5398, 5407], [3680, 5398, 5407]],
  [[3671, 5408, 5409], [3672, 5408, 5412], [3673, 5408, 5413], [3674, 5408, 5414], [3675, 5408, 5415], [3676, 5408, 5416], [3677, 5408, 5416], [3678, 5408, 5416], [3679, 5408, 5417], [3680, 5408, 5417]],
];
const FLOOR = new Set();
for (const columns of FLOOR_COLUMNS) for (const [x, first, last] of columns) for (let y = first; y <= last; y++) FLOOR.add(tileKey(x, y));
/** Kept this far in from the arena's wall (room to run round). */
const WALL_MARGIN = 1;

function onFloor(tile, margin = 0) {
  for (let dx = -margin; dx <= margin; dx++) for (let dy = -margin; dy <= margin; dy++) if (!FLOOR.has(tileKey(tile.x + dx, tile.y + dy))) return false;
  return true;
}

/**
 * The circle kite (kofi 07:58: the ring round him ran it into the outside wall): round a fixed circle in the middle of
 * the fight's area - the arena, or the quadrant he's hurt in - always the same way round, on real floor a tile in from
 * the wall, never nearer him than 3. He chases on the inside of it, so he's always led round the middle.
 */
function ringStep(room, bot, quadrant) {
  const here = tileOf(bot);
  const { centre, radius } = circleOf(quadrant);
  const angleOf = (t) => Math.atan2(t.y - centre.y, t.x - centre.x);
  const mine = angleOf(here);
  const dir = bot.__akkhaSpin ?? -1; // -1 clockwise
  for (const way of [dir, -dir]) {
    let best = null;
    let bestScore = -Infinity;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        if (!dx && !dy) continue;
        const tile = { x: here.x + dx, y: here.y + dy };
        if (!onFloor(tile, WALL_MARGIN) || !inArea(room, tile, quadrant) || offHim(room, tile) < 3) continue;
        let turn = (angleOf(tile) - mine) * way;
        while (turn < -Math.PI) turn += Math.PI * 2;
        while (turn > Math.PI) turn -= Math.PI * 2;
        if (turn <= 0) continue;
        // On round, on the circle, away from him.
        const offCircle = Math.abs(Math.hypot(tile.x - centre.x, tile.y - centre.y) - radius);
        const score = turn * 4 - offCircle + Math.min(offHim(room, tile), 5) * 0.3;
        if (score > bestScore) {
          best = tile;
          bestScore = score;
        }
      }
    }
    if (best) {
      bot.__akkhaSpin = way;
      return best;
    }
  }
  return null;
}

/** A free tile for a post: POST_MIN..POST_MAX off him, in the area, not another bot's, nearest where it is. */
function postFor(team, room, bot, quadrant) {
  const here = tileOf(bot);
  const { centre } = circleOf(quadrant);
  const held = bot.__akkhaPost;
  if (held && inArea(room, held, quadrant)) {
    const off = offHim(room, held);
    if (off >= POST_MIN - 1 && off <= POST_MAX + 1) return held;
  }
  const taken = new Set(team.bots.filter((other) => other !== bot && other.__akkhaPost).map((other) => tileKey(other.__akkhaPost.x, other.__akkhaPost.y)));
  let best = null;
  let bestScore = Infinity;
  for (let x = ARENA.minX; x <= ARENA.maxX; x++) {
    for (let y = ARENA.minY; y <= ARENA.maxY; y++) {
      const tile = { x, y };
      if (taken.has(tileKey(x, y))) continue;
      const off = offHim(room, tile);
      if (off < POST_MIN || off > POST_MAX) continue;
      if (!inArea(room, tile, quadrant)) continue;
      // Near the middle (so in range wherever he's led round), then near where it stands.
      const score = Math.hypot(tile.x - centre.x, tile.y - centre.y) * 2 + reach(tile, here) * 0.5;
      if (score < bestScore) {
        best = tile;
        bestScore = score;
      }
    }
  }
  bot.__akkhaPost = best;
  return best;
}

/**
 * The circle kite: he's close - on round the circle (the way it's been going) to a tile well off him; the other way
 * if that's blocked. Never off the circle's area, so he's always led round the middle, in everyone's range.
 */
function kite(room, bot, quadrant) {
  const here = tileOf(bot);
  const { centre, radius } = circleOf(quadrant);
  const spin = bot.__akkhaSpin ?? -1; // clockwise first
  const angle = Math.atan2(here.y - centre.y, here.x - centre.x);
  for (const way of [spin, -spin]) {
    for (const degrees of KITE_STEPS) {
      const turn = angle + way * (degrees * Math.PI) / 180;
      for (const r of [radius, radius - 1, radius + 1]) {
        const tile = { x: Math.round(centre.x + r * Math.cos(turn)), y: Math.round(centre.y + r * Math.sin(turn)) };
        if (tile.x === here.x && tile.y === here.y) continue;
        if (!inArea(room, tile, quadrant) || offHim(room, tile) < KITE_TO) continue;
        bot.__akkhaSpin = way;
        stop(bot);
        walk(bot, tile);
        return true;
      }
    }
  }
  return false;
}

/** An unstable orb rolling at its tile within ORB_LOOKAHEAD: a step off its line. */
function dodgeOrbs(room, bot, quadrant) {
  const here = tileOf(bot);
  for (const orb of room.unstableOrbs ?? []) {
    const [dx, dy] = DIRECTION[orb.__toaDirection] ?? [0, 0];
    const o = tileOf(orb);
    let coming = false;
    for (let step = 0; step <= ORB_LOOKAHEAD; step++) if (o.x + dx * step === here.x && o.y + dy * step === here.y) coming = true;
    if (!coming) continue;
    for (const [sx, sy] of [[dy, dx], [-dy, -dx], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const tile = { x: here.x + sx, y: here.y + sy };
      if (!sx && !sy) continue;
      if (!inArea(room, tile, null)) continue;
      walk(bot, tile);
      return true;
    }
  }
  return false;
}

// ------------------------------------------------------------------ the fight

function fight(team, room, bot) {
  const tank = tankOf(team, room);
  const isTank = bot === tank;
  const bowfa = bot.__toaRole === "bowfa";

  // Final stand: melee on the real shadow (Protect from Magic against the white orbs), its orbs dodged.
  if (room.standing) {
    pray(bot, ["PROTECT_FROM_MAGIC", Gear.offensivePrayer(bot, bowfa ? "range" : "melee")]);
    Gear.wearStyle(bot, bowfa ? "range" : "melee");
    if (consume(team, bot)) return true;
    if (dodgeOrbs(room, bot, null)) return true;
    const real = (room.finalShadows ?? []).find((shadow) => alive(shadow) && shadow.__toaFinal?.real);
    if (real) attack(bot, real);
    return true;
  }

  const akkha = room.akkha;
  if (!alive(akkha)) return true;
  const form = room.style;
  const style = bowfa ? "range" : WEAK_TO[form];
  Gear.wearStyle(bot, style);
  pray(bot, [PROTECT[form], Gear.offensivePrayer(bot, style)]);
  if (consume(team, bot)) return true;
  const here = tileOf(bot);

  // Memory blast: in the quadrant lit for the next blast.
  if ((room.memory?.length ?? 0) > 0) {
    stop(bot);
    const lights = room.__akkhaLights ?? [];
    const next = lights[room.__akkhaBlasts ?? 0];
    if (next !== undefined && quadrantOf(here) !== next) {
      walk(bot, MEMORY_SAFE[next]);
      if (bot.__akkhaMemoryFor !== `${lights.length}:${room.__akkhaBlasts}`) think(bot, `memory: to the ${["north-east", "south-east", "south-west", "north-west"][next]} quadrant`);
      bot.__akkhaMemoryFor = `${lights.length}:${room.__akkhaBlasts}`;
    }
    return true;
  }

  // Detonate: all stacked on one tile (the tank's, as it stood when he cast it).
  if (room.detonationTicks > 0) {
    if (!room.__akkhaStack) {
      room.__akkhaStack = tank ? tileOf(tank) : here;
      note(`  akkha: detonate - stacking on ${room.__akkhaStack.x},${room.__akkhaStack.y}`);
    }
    const stack = room.__akkhaStack;
    if (!at(bot, stack)) {
      stop(bot);
      walk(bot, stack);
    } else if (reach(here, tileOf(akkha)) <= 10) attackAkkha(room, bot, style);
    return true;
  }
  room.__akkhaStack = null;

  // Trailing orbs: not a step while they materialise - attacks only from where it stands.
  if (room.trailing?.()) {
    bot.getMovementQueue().reset?.();
    if (offHim(room, here) <= (style === "melee" ? 1 : 8)) attackAkkha(room, bot, style);
    else stop(bot);
    return true;
  }

  // Shadows: all four up - everyone on the one nearest the tank. One down - the fight in its quadrant.
  const cleared = clearedQuadrant(room);
  if (cleared === -1) {
    // The shadow of the quadrant he's standing in (kofi 00:25: the one nearest the tank was killed, he was never got
    // into its quadrant and stayed immune) - he's hurt the moment it's down, no leading him anywhere. Kept till it's down.
    const a = tileOf(akkha);
    const his = (room.shadows ?? [])[quadrantOf({ x: a.x + 1, y: a.y + 1 })];
    const held = room.__akkhaShadowTarget;
    const usable = (shadow) => alive(shadow) && !shadow.__toaShadow?.immune;
    const target = usable(held) ? held : usable(his) ? his
      : (room.shadows ?? []).filter(usable).sort((p, q) => reach(tileOf(p), a) - reach(tileOf(q), a))[0];
    if (target) {
      if (room.__akkhaShadowTarget !== target) note(`  akkha: shadows up - all on the ${["north-east", "south-east", "south-west", "north-west"][target.__toaShadow.index]} one`);
      room.__akkhaShadowTarget = target;
      // Its quadrant isn't the one he's in (his own shadow came back immune): whoever he's on starts leading him
      // there now, so he's in it the moment it's down (it cost ~20 s at 00:40, standing round him immune).
      const into = target.__toaShadow.index;
      const hisCentre = { x: a.x + 1, y: a.y + 1 };
      const onBot = (room.target ?? akkha.getCombat().getTarget?.()) === bot;
      if (onBot && quadrantOf(hisCentre) !== into) {
        stop(bot);
        const step = room.style === "melee" ? kiteToward(room, bot, LURE[into]) : LURE[into];
        if (step && !at(bot, step)) {
          bot.__toaWalkTo = null;
          walk(bot, step);
        }
        if (bot.__akkhaLuring !== into) think(bot, `leading him into the ${["north-east", "south-east", "south-west", "north-west"][into]} quadrant (its shadow's coming down)`);
        bot.__akkhaLuring = into;
        return true;
      }
      Gear.wearStyle(bot, bowfa ? "range" : "mage");
      attack(bot, target);
      return true;
    }
  }
  const area = cleared === null ? null : cleared;

  // Whoever he's on (the tank, nearly always): leads him into the quadrant he's hurt in; in his melee form, the kite.
  const targeted = (room.target ?? akkha.getCombat().getTarget?.()) === bot;
  if (targeted || (isTank && !team.bots.includes(room.target))) {
    const off = offHim(room, here);
    // He has to be in the cleared quadrant to be hurt: lead him there.
    // His own centre has to be in (kofi 00:04: it stopped once it was in itself, he stayed out - immune, all holding):
    // to the far corner of the quadrant and waiting there till he's followed it in.
    const centre = { x: tileOf(akkha).x + 1, y: tileOf(akkha).y + 1 };
    if (area !== null && area >= 0 && quadrantOf(centre) !== area) {
      stop(bot);
      const step = form === "melee" ? kiteToward(room, bot, LURE[area]) : LURE[area];
      if (step && !at(bot, step)) {
        bot.__toaWalkTo = null;
        walk(bot, step);
      }
      if (bot.__akkhaLuring !== area) think(bot, `leading him into the ${["north-east", "south-east", "south-west", "north-west"][area]} quadrant`);
      bot.__akkhaLuring = area;
      return true;
    }
    if (form === "melee" && targeted) {
      // On a corner of his: shooting. Off one: round to the nearest (a step or two - it runs, he walks).
      // A shot when it's well off him and its attack's ready (one tick still); otherwise on round the ring.
      // A shot (kofi 07:58: it never shot - the kite cancelled each one before it fired): stood still till it's
      // left (its attack delay starts) - two ticks at most, or he's at 1.
      const delay = bot.getCombat().getAttackDelay?.() ?? 0;
      if (bot.__akkhaShooting !== undefined && bot.__akkhaShooting !== null) {
        if (delay > 0 || team.tick - bot.__akkhaShooting >= 2 || off <= 1) bot.__akkhaShooting = null;
        else return true;
      }
      if (off >= KITE_SHOOT && delay <= 0 && Gear.styleInHand(bot) === style && !room.onShadedQuadrant?.()) {
        bot.getMovementQueue().reset?.();
        attackAkkha(room, bot, style);
        bot.__akkhaShooting = team.tick;
        return true;
      }
      const go = ringStep(room, bot, area);
      if (go) {
        stop(bot);
        bot.__toaWalkTo = null;
        walk(bot, go);
      }
      return true;
    }
    // Ranged and magic forms: closest of all to him, at him with his weakness.
    attackAkkha(room, bot, style);
    return true;
  }

  // The rest: in on him with melee in his ranged form (the only one melee hurts); else at their posts, attacking.
  if (style === "melee") {
    bot.__akkhaPost = null;
    attackAkkha(room, bot, style);
    return true;
  }
  const post = postFor(team, room, bot, area);
  if (post && !at(bot, post) && (offHim(room, here) < POST_MIN || offHim(room, here) > POST_MAX + 1 || (area !== null && area >= 0 && quadrantOf(here) !== area))) {
    stop(bot);
    walk(bot, post);
    return true;
  }
  attackAkkha(room, bot, style);
  return true;
}

// ------------------------------------------------------------------ per tick

/** Once a tick for the team: the owner's crossing read, the room's memory watched. */
function teamTick(team, room) {
  if (!isAkkha(room)) return;
  watchMemory(room);
  // A status line every STATUS_TICKS for the log (kofi tests; this shows what the fight looked like).
  if (room.isStarted() && !room.isCompleted() && alive(room.akkha) && team.tick % STATUS_TICKS === 0) {
    const a = tileOf(room.akkha);
    const centre = { x: a.x + 1, y: a.y + 1 };
    const target = room.target?.getUsername?.() ?? "none";
    const tank = room.target && team.bots.includes(room.target) ? room.target : null;
    const t = tank ? tileOf(tank) : null;
    const shadows = (room.shadows ?? []).map((shadow) => (alive(shadow) ? (shadow.__toaShadow?.immune ? "I" : "S") : "-")).join("");
    note(`  akkha status: ${room.style} form, hp ${room.akkha.getHitpoints()}, at ${a.x},${a.y} (quadrant ${quadrantOf(centre)}), on ${target}`
      + `${room.onShadedQuadrant?.() ? ", IMMUNE" : ""}, shadows ${shadows}`
      + (t ? `, his target at ${t.x},${t.y} (${offHim(room, t)} off him)` : "")
      + `${room.memory?.length ? ", memory" : ""}${room.trailing?.() ? ", orbs" : ""}${room.detonationTicks > 0 ? ", detonate" : ""}`);
  }
  if (!room.isCompleted()) watchOwner(team, room);
}

/** Each tick for a bot in Akkha's room: true when this play took it, false to gather round its owner. */
function tick(team, room, bot) {
  if (!isAkkha(room)) return false;
  if (room.isCompleted()) {
    if (bot.__akkhaIn) {
      bot.__akkhaIn = false;
      bot.__akkhaPost = null;
      core.PrayerHandler.deactivatePrayers(bot);
      if (bot.getCombat().getTarget?.()) bot.getCombat().reset();
      think(bot, "HET_BOSS done");
    }
    return false;
  }
  const state = watchOwner(team, room);
  if (!state.crossed) return false;
  if (bot.getHitpoints() <= 0 || room.raid.member(bot).ghost) return true;
  if (cross(team, room, bot, state.crossed)) return true;
  bot.__akkhaIn = true;
  if (!room.isStarted()) return true;
  return fight(team, room, bot);
}

module.exports = { init, tick, teamTick, isAkkha };
