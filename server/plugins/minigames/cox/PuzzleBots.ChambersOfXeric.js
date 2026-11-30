"use strict";

/**
 * Server custom (kofi, 2026-11-07): the Chambers of Xeric bots in the puzzle rooms (claude/cox-bots-plan.md, step 3).
 * Every action goes through the room's own code, as a player's click does (the room's handlers, its methods).
 *
 * - Ice Demon (frozen): four bots a brazier each, the fifth helping. Each chops kindling from the room's saplings
 *   (Resources chopSapling: a chop gives up to Woodcutting/12 here), lights its brazier with 12+ (IceDemon useBrazier:
 *   the tinderbox roll, every tick), then keeps chopping and fuelling it until the storm's gone. Thawed, the fight is
 *   RoomBots'.
 * - Thieving: every bot picks the nearest closed chest no teammate has (ThievingRoom.tryChest, every tick until it
 *   opens), and with 10+ grubs (or no chest left) empties them into the trough (deposit) - until the scavenger sleeps.
 * - Tightrope: the first ranger crosses (TightropeRoom.cross), takes the keystone and dispels the barrier with it; the
 *   rest kill the guards (RoomBots).
 * - Crabs: each tick the orb's path is worked out from where it is (the room's own rules: a tile a tick, a crab ahead
 *   turns it clockwise and gives it its colour, two at once or a wall fizzle it). Not lined up for a fresh orb, the
 *   melee bot lures a crab into place (kofi 22:09): the one crab move within its wander radius that sends the next orb
 *   onto an unlit crystal - it stands beside that tile on the far side so the crab walks onto it, then smashes it there
 *   to hold it. As the orb comes, the last crab it meets is given that crystal's colour just before it gets there:
 *   smashed red, struck blue with magic, green with ranged. Bots keep off its path.
 */

const Gear = require("../toa/Gear.TombsOfAmascut");
const Resources = require("./Resources.ChambersOfXeric");
const IceDemon = require("./IceDemon.ChambersOfXeric");
const Tightrope = require("./Tightrope.ChambersOfXeric");
const Crabs = require("./Crabs.ChambersOfXeric");

let core = null;
let note = () => {};

function init(pluginCore, log) {
  core = pluginCore;
  note = log;
}

const ITEM = { KINDLING: 20799, GRUBS: 20885 };
const OBJECT = { SAPLING: 29763, BRAZIER: 29747, LIT_BRAZIER: 29748, CHEST: 29742, TROUGH: 29746, TROUGH_FULL: 29874 };
/** Kindling to light a brazier with, and to top a lit one up with. */
const LIGHT_WITH = 12;
const FUEL_WITH = 8;
/** Grubs held before going to the trough. */
const GRUBS_TO_DEPOSIT = 10;
/** Ticks after starting across the rope before it counts as over (the walk starts 2 ticks on, a tile a tick). */
const CROSS_TICKS = 14;
/** How far ahead (ticks) the crab's colour is set: a struck colour lasts 12 ticks. */
const COLOUR_AHEAD = 9;
const SMASH_AHEAD = 15;
const SIM_STEPS = 80;
const STATUS_EVERY = 10;

const OPEN_MASK = 0x1280100;

function tileKey(location) {
  return `${location.getX()},${location.getY()}`;
}

function free(map, x, y, z) {
  try {
    return (core.RegionManager.getClipping(x, y, z, map) & OPEN_MASK) === 0;
  } catch (error) {
    return true;
  }
}

/** Walks beside an object/NPC footprint (a side tile, not a corner); true once it's there. */
function goNextTo(team, bot, location, sizeX = 1, sizeY = sizeX) {
  const here = bot.getLocation();
  const z = here.getZ();
  const x0 = location.getX();
  const y0 = location.getY();
  const sides = [];
  for (let i = 0; i < sizeX; i++) sides.push([x0 + i, y0 - 1], [x0 + i, y0 + sizeY]);
  for (let i = 0; i < sizeY; i++) sides.push([x0 - 1, y0 + i], [x0 + sizeX, y0 + i]);
  if (sides.some(([x, y]) => here.getX() === x && here.getY() === y)) return true;
  const open = sides.filter(([x, y]) => free(team.raid.map, x, y, z));
  const choices = open.length ? open : sides;
  choices.sort((a, b) => Math.max(Math.abs(a[0] - here.getX()), Math.abs(a[1] - here.getY()))
    - Math.max(Math.abs(b[0] - here.getX()), Math.abs(b[1] - here.getY())));
  const [x, y] = choices[0];
  const key = `${x},${y}`;
  if (bot.__coxWalkTo !== key || !bot.getMovementQueue().isMovings?.()) {
    bot.__coxWalkTo = key;
    bot.setRunning(true);
    core.PathFinder.calculateWalkRoute(bot, x, y);
  }
  return false;
}

function busy(bot) {
  return !!bot.__coxAction;
}

function stopFighting(bot) {
  if (bot.getCombat().getTarget?.()) bot.getCombat().reset();
}

function face(bot, location) {
  bot.setPositionToFace?.(location);
}

function nearest(bot, objects) {
  const here = bot.getLocation();
  return objects.slice().sort((a, b) => a.getLocation().getDistance(here) - b.getLocation().getDistance(here))[0] ?? null;
}

function sizeOf(object) {
  try {
    const def = core.CacheDefinitions.getObject(object.getId());
    const x = def?.sizeX ?? 1;
    const y = def?.sizeY ?? 1;
    return (object.getFace?.() ?? 0) % 2 === 1 ? [y, x] : [x, y];
  } catch (error) {
    return [1, 1];
  }
}

function status(team, bot, text) {
  if (bot.__coxStatus === text && team.tick % STATUS_EVERY !== 0) return;
  bot.__coxStatus = text;
  note(`  ${bot.getUsername()}: ${text}`);
}

// ------------------------------------------------------------------ the Ice Demon

function chop(team, room, bot) {
  if (busy(bot) && bot.__coxDoing === "chop") return;
  const saplings = room.templateObjects([OBJECT.SAPLING]).filter((object) => !object.__coxFelled && object.isRegistered?.() !== false);
  const sapling = nearest(bot, saplings);
  if (!sapling) {
    status(team, bot, "ice demon - no sapling standing, waiting");
    return;
  }
  if (!goNextTo(team, bot, sapling.getLocation(), ...sizeOf(sapling))) return;
  face(bot, sapling.getLocation());
  bot.__coxDoing = "chop";
  Resources.chopSapling({ player: bot, object: sapling, option: "Chop" });
  status(team, bot, `ice demon - chopping kindling (${bot.getInventory().getAmount(ITEM.KINDLING)} held)`);
}

function brazierObject(room, index) {
  const lit = room.braziers.get(index)?.object;
  if (lit) return lit;
  const tile = room.brazierTiles()[index];
  return room.templateObjects([OBJECT.BRAZIER, OBJECT.LIT_BRAZIER]).find((object) => object.getLocation().getX() === tile.getX()
    && object.getLocation().getY() === tile.getY()) ?? null;
}

function iceDemon(team, room, bot, index) {
  if (room.stage !== "frozen") return false;
  stopFighting(bot);
  // Its brazier: its own (the first four), else the lit one with least kindling (or the first unlit).
  let mine = index < 4 ? index : null;
  if (mine === null) {
    const lit = [...room.braziers.entries()].sort((a, b) => a[1].kindling - b[1].kindling)[0];
    mine = lit ? lit[0] : [0, 1, 2, 3].find((i) => !room.braziers.has(i)) ?? 0;
  }
  const kindling = bot.getInventory().getAmount(ITEM.KINDLING);
  const isLit = room.braziers.has(mine);
  const ready = isLit ? kindling >= FUEL_WITH : kindling >= LIGHT_WITH;
  if (!ready) {
    chop(team, room, bot);
    return true;
  }
  if (busy(bot) && bot.__coxDoing === "light") return true;
  const brazier = brazierObject(room, mine);
  if (!brazier) return true;
  if (busy(bot) && bot.__coxDoing === "chop") bot.__coxAction?.stop?.();
  if (!goNextTo(team, bot, brazier.getLocation(), ...sizeOf(brazier))) return true;
  face(bot, brazier.getLocation());
  bot.__coxDoing = isLit ? "fuel" : "light";
  IceDemon.useBrazier({ player: bot, object: brazier, option: isLit ? "Fuel" : "Light" });
  status(team, bot, `ice demon - ${isLit ? "fuelling" : "lighting"} brazier ${mine} with ${kindling} kindling`);
  return true;
}

// ------------------------------------------------------------------ Thieving

function thieving(team, room, bot) {
  if (room.fed || room.completed) return false;
  stopFighting(bot);
  const held = bot.getInventory().getAmount(ITEM.GRUBS);
  const claimed = new Set(team.bots.filter((other) => other !== bot && other.__coxChest).map((other) => other.__coxChest));
  const closed = room.templateObjects([OBJECT.CHEST]).filter((chest) => !room.chests.has(tileKey(chest.getLocation())));
  const open = closed.filter((chest) => !claimed.has(tileKey(chest.getLocation())));
  if (held >= GRUBS_TO_DEPOSIT || (held > 0 && open.length === 0)) {
    bot.__coxChest = null;
    const trough = room.templateObjects([OBJECT.TROUGH, OBJECT.TROUGH_FULL])[0] ?? room.trough.object;
    if (!trough) return true;
    if (!goNextTo(team, bot, trough.getLocation(), ...sizeOf(trough))) return true;
    face(bot, trough.getLocation());
    room.deposit(bot, trough);
    status(team, bot, `thieving - ${held} grubs into the trough (${room.eaten}/${room.needed} eaten)`);
    return true;
  }
  let chest = bot.__coxChest ? closed.find((object) => tileKey(object.getLocation()) === bot.__coxChest) : null;
  if (!chest) {
    chest = nearest(bot, open);
    bot.__coxChest = chest ? tileKey(chest.getLocation()) : null;
  }
  if (!chest) {
    status(team, bot, "thieving - every chest open, waiting for them to lock again");
    return true;
  }
  if (!goNextTo(team, bot, chest.getLocation(), ...sizeOf(chest))) return true;
  face(bot, chest.getLocation());
  // One try a tick (the room's own roll), as a player's click repeats.
  if (!room.tryChest(bot, chest)) bot.__coxChest = null;
  status(team, bot, `thieving - picking a chest (${held} grubs)`);
  return true;
}

// ------------------------------------------------------------------ Tightrope

function crosserOf(team) {
  const living = team.bots.filter((bot) => bot.isRegistered?.());
  return living.find((bot) => bot.__coxRole === "rdps") ?? living[0] ?? null;
}

function tightrope(team, room, bot) {
  if (room.completed || !room.barrier) return false;
  if (crosserOf(team) !== bot) return false;
  stopFighting(bot);
  const { PrayerHandler } = core;
  if (PrayerHandler.PROTECT_FROM_MAGIC != null && !PrayerHandler.isActivated(bot, PrayerHandler.PROTECT_FROM_MAGIC)) {
    PrayerHandler.activatePrayerPrayerId(bot, PrayerHandler.PROTECT_FROM_MAGIC);
  }
  if (bot.__coxBalancing || (bot.__coxCrossUntil ?? 0) > team.tick) return true;
  const inventory = bot.getInventory();
  if (inventory.contains(Tightrope.KEYSTONE)) {
    const barrier = room.barrier;
    if (!goNextTo(team, bot, barrier.getLocation(), ...sizeOf(barrier))) return true;
    face(bot, barrier.getLocation());
    room.dispel(bot);
    note(`  ${bot.getUsername()}: tightrope - keystone into the barrier`);
    return true;
  }
  const keystone = room.templateObjects([Tightrope.OBJECT.KEYSTONE])[0];
  if (bot.__coxCrossed && keystone) {
    if (!goNextTo(team, bot, keystone.getLocation(), ...sizeOf(keystone))) return true;
    face(bot, keystone.getLocation());
    Tightrope.takeKeystone({ player: bot, object: keystone, option: "Take" });
    note(`  ${bot.getUsername()}: tightrope - took the keystone`);
    return true;
  }
  const rope = nearest(bot, room.templateObjects([Tightrope.OBJECT.TIGHTROPE]));
  if (!rope) return true;
  if (!goNextTo(team, bot, rope.getLocation(), ...sizeOf(rope))) return true;
  const end = room.farEnd(rope);
  room.cross(bot, rope);
  bot.__coxCrossed = true;
  // The walk starts 2 ticks on, a tile a tick, to a tile past the far end; a little slack.
  bot.__coxCrossUntil = team.tick + (end ? Math.ceil(end.getDistance(rope.getLocation())) + 5 : CROSS_TICKS);
  note(`  ${bot.getUsername()}: tightrope - crossing for the keystone`);
  return true;
}

// ------------------------------------------------------------------ Crabs

/** How far from its home a crab can be lured (they spawn with a wander radius of 3), and ticks a lure is given. */
const LURE_RADIUS = 3;
const LURE_GIVE_UP = 45;

function colourOf(crab, raid, ahead) {
  const form = crab.getNpcTransformationId() > 0 ? crab.getNpcTransformationId() : crab.getId();
  if (form === Crabs.CRAB.WHITE) return Crabs.CRAB.WHITE;
  return crab.__coxColourUntil != null && crab.__coxColourUntil > raid.ticks + ahead ? form : Crabs.CRAB.WHITE;
}

function crabHome(crab) {
  if (!crab.__coxHome) crab.__coxHome = { x: crab.getLocation().getX(), y: crab.getLocation().getY() };
  return crab.__coxHome;
}

/**
 * An orb's path by the room's rules (CrabsRoom.moveFocus): from `start` heading `direction`, a tile a tick; a crab
 * ahead turns it clockwise (two at once fizzle it), a wall fizzles it, a crystal ends it. `moved` puts crabs on other
 * tiles (a lure being planned): crab -> {x, y}.
 */
function simulate(room, start, direction, moved = new Map()) {
  const { Location, RegionManager } = core;
  let at = start;
  const tiles = [];
  const met = [];
  const crabAt = (x, y) => room.crabs.find((crab) => {
    if (!crab.isRegistered()) return false;
    const spot = moved.get(crab);
    return spot ? spot.x === x && spot.y === y : crab.getLocation().getX() === x && crab.getLocation().getY() === y;
  }) ?? null;
  for (let step = 0; step < SIM_STEPS; step++) {
    tiles.push(tileKey(at));
    const crystal = room.crystalTiles.findIndex((tile) => tile.getX() === at.getX() && tile.getY() === at.getY());
    if (crystal >= 0) return { tiles, met, crystal, steps: step };
    let turns = 0;
    let moved_ = false;
    while (!moved_) {
      const [dx, dy] = Crabs.DIRECTIONS[direction];
      const x = at.getX() + dx;
      const y = at.getY() + dy;
      const crab = crabAt(x, y);
      if (crab) {
        met.push({ crab, step });
        if (++turns >= 2) return { tiles, met, crystal: -1, steps: step };
        direction = (direction + 1) & 3;
        continue;
      }
      const next = new Location(x, y, at.getZ());
      const atCrystal = room.crystalTiles.some((tile) => tile.equals(next));
      if (!atCrystal && RegionManager.blocked(next, room.map)) return { tiles, met, crystal: -1, steps: step };
      at = next;
      moved_ = true;
    }
  }
  return { tiles, met, crystal: -1, steps: SIM_STEPS };
}

/** The orb now in the room's path. */
function orbPath(room) {
  const focus = room.focus;
  if (!focus?.isRegistered?.()) return null;
  return simulate(room, focus.getLocation(), room.direction);
}

/** A fresh orb's path (where it appears, and its first heading - CrabsRoom.sendFocus). */
function freshPath(room, moved) {
  const spot = Crabs.FOCUS_TILES[room.record.variant];
  return simulate(room, room.tile(spot.x, spot.y), (room.record.variant + room.record.rotation) & 3, moved);
}

/** A crystal can be lit by this path if it ends there unlit and its colour can be had (white: no crab coloured on the way). */
function lights(room, path) {
  if (!path || path.crystal < 0 || room.lit[path.crystal]) return false;
  // White: every crab it meets still white (a colour can't be undone, only waited out); else a crab to give it the colour.
  if (Crabs.NEEDS[path.crystal] === Crabs.FOCUS.WHITE) return path.met.every((entry) => colourOf(entry.crab, room.raid, entry.step) === Crabs.CRAB.WHITE);
  return path.met.length > 0;
}

/**
 * Where to lure a crab (kofi 22:09: "lure the crabs into place then smash"): the one crab move (within its wander
 * radius) that sends a fresh orb onto an unlit crystal - as the pros set the crabs up. Kept while it still works.
 */
function planLure(team, room) {
  const lure = room.__coxLure;
  if (lure && lure.crab.isRegistered() && !room.lit[lure.crystal] && team.tick - lure.since < LURE_GIVE_UP) {
    const check = freshPath(room, new Map([[lure.crab, lure.to]]));
    if (lights(room, check) && check.crystal === lure.crystal && check.met.some((entry) => entry.crab === lure.crab)) return lure;
  }
  if (lure) note(`  crabs: lure of a crab to ${lure.to.x},${lure.to.y} dropped`);
  room.__coxLure = null;
  // Already lined up as they stand: nothing to move.
  const now = freshPath(room);
  if (lights(room, now)) return null;
  let best = null;
  const z = room.crystalTiles[0].getZ();
  const crabTiles = new Set(room.crabs.filter((crab) => crab.isRegistered()).map((crab) => tileKey(crab.getLocation())));
  const crystalTiles = new Set(room.crystalTiles.map(tileKey));
  for (const crab of room.crabs) {
    if (!crab.isRegistered()) continue;
    const home = crabHome(crab);
    for (let dx = -LURE_RADIUS; dx <= LURE_RADIUS; dx++) {
      for (let dy = -LURE_RADIUS; dy <= LURE_RADIUS; dy++) {
        const to = { x: home.x + dx, y: home.y + dy };
        const key = `${to.x},${to.y}`;
        if (crabTiles.has(key) || crystalTiles.has(key) || !free(room.map, to.x, to.y, z)) continue;
        const path = freshPath(room, new Map([[crab, to]]));
        if (!lights(room, path) || !path.met.some((entry) => entry.crab === crab)) continue;
        const walk = Math.max(Math.abs(crab.getLocation().getX() - to.x), Math.abs(crab.getLocation().getY() - to.y));
        if (!best || walk < best.walk) best = { crab, to, walk, crystal: path.crystal, tiles: new Set(path.tiles) };
      }
    }
  }
  if (!best) return null;
  room.__coxLure = { ...best, since: team.tick };
  note(`  crabs: lure a crab ${best.walk} tiles to ${best.to.x},${best.to.y} - the next orb then reaches crystal ${best.crystal}`);
  return room.__coxLure;
}

const STRIKE = {
  [Crabs.CRAB.RED]: { style: "melee", role: "mdps" },
  [Crabs.CRAB.BLUE]: { style: "mage", role: "mage" },
  [Crabs.CRAB.GREEN]: { style: "range", role: "rdps" },
};

/** Once per tick for the room: the orb's path now and which bot colours which crab; the lure for the orbs to come. */
function planCrabs(team, room) {
  if (room.__coxPlannedAt === room.raid.ticks) return room.__coxPlan;
  room.__coxPlannedAt = room.raid.ticks;
  const path = orbPath(room);
  const plan = { path, strike: null, lure: planLure(team, room) };
  if (path && path.crystal >= 0 && !room.lit[path.crystal]) {
    const need = Crabs.NEEDS[path.crystal];
    const needCrab = Crabs.CRAB.WHITE + (need - Crabs.FOCUS.WHITE);
    const last = path.met[path.met.length - 1];
    if (need !== Crabs.FOCUS.WHITE && last) {
      const has = colourOf(last.crab, room.raid, last.step);
      if (has !== needCrab && last.step <= (needCrab === Crabs.CRAB.RED ? SMASH_AHEAD : COLOUR_AHEAD)) {
        const job = STRIKE[needCrab];
        const living = team.bots.filter((bot) => bot.isRegistered?.());
        const striker = living.find((bot) => bot.__coxRole === job.role) ?? living[0];
        plan.strike = { crab: last.crab, colour: needCrab, style: job.style, bot: striker, crystal: path.crystal };
      }
    }
  }
  room.__coxPlan = plan;
  const summary = `${path?.crystal ?? "none"}:${plan.strike?.colour ?? "-"}`;
  if (path && room.__coxPlanNote !== summary) {
    room.__coxPlanNote = summary;
    note(`  crabs: orb ends ${path.crystal >= 0 ? `at crystal ${path.crystal}${room.lit[path.crystal] ? " (lit)" : ""}` : "nowhere (fizzles)"}`
      + `${plan.strike ? ` - ${plan.strike.bot.getUsername()} to colour its last crab (${plan.strike.style})` : ""}`);
  }
  return plan;
}

function lurerOf(team) {
  const living = team.bots.filter((bot) => bot.isRegistered?.());
  return living.find((bot) => bot.__coxRole === "mdps") ?? living[0] ?? null;
}

/**
 * The lure: stand beside the crab's new tile on its far side (off the orbs' way), so the crab walks onto it to reach
 * the bot; once it's there the bot stays beside it (it keeps biting rather than wandering), smashing it to hold it
 * when the crystal wants red or it's about to wander (a hammer's stun stops it moving).
 */
function lureCrab(team, room, bot, lure, avoid, plan) {
  const { crab, to } = lure;
  const here = bot.getLocation();
  const z = here.getZ();
  const at = crab.getLocation();
  const onTile = at.getX() === to.x && at.getY() === to.y;
  const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => ({ x: to.x + dx, y: to.y + dy }))
    .filter((spot) => free(room.map, spot.x, spot.y, z) && !avoid.has(`${spot.x},${spot.y}`)
      && !room.crabs.some((other) => other !== crab && other.getLocation().getX() === spot.x && other.getLocation().getY() === spot.y));
  if (!sides.length) return false;
  let stand;
  if (onTile) {
    // Already beside it: stay; else the nearest side.
    stand = sides.find((spot) => spot.x === here.getX() && spot.y === here.getY())
      ?? sides.sort((a, b) => Math.max(Math.abs(a.x - here.getX()), Math.abs(a.y - here.getY())) - Math.max(Math.abs(b.x - here.getX()), Math.abs(b.y - here.getY())))[0];
  } else {
    // The side farthest from the crab: it comes through the lure tile to reach the bot.
    stand = sides.sort((a, b) => Math.max(Math.abs(b.x - at.getX()), Math.abs(b.y - at.getY())) - Math.max(Math.abs(a.x - at.getX()), Math.abs(a.y - at.getY())))[0];
  }
  if (here.getX() !== stand.x || here.getY() !== stand.y) {
    stopFighting(bot);
    const key = `${stand.x},${stand.y}`;
    if (bot.__coxWalkTo !== key || !bot.getMovementQueue().isMovings?.()) {
      bot.__coxWalkTo = key;
      bot.setRunning(true);
      core.PathFinder.calculateWalkRoute(bot, stand.x, stand.y);
    }
    status(team, bot, `crabs - luring a crab to ${to.x},${to.y} (it's at ${at.getX()},${at.getY()})`);
    return true;
  }
  face(bot, at);
  if (!onTile) {
    status(team, bot, `crabs - waiting beside ${to.x},${to.y} for the crab`);
    return true;
  }
  // In place: held with a smash (it can't walk while stunned) - red is what the orb then takes, which is what a red
  // crystal wants; for the others the strike before the orb arrives (planCrabs) gives it the right colour.
  const need = Crabs.NEEDS[lure.crystal];
  const stunned = crab.__coxColourUntil != null && crab.__coxColourUntil > room.raid.ticks;
  // Not while an orb's on its way to it (its colour for that one is planCrabs' to give).
  const orbComing = plan?.path?.met?.some((entry) => entry.crab === crab);
  if (need !== Crabs.FOCUS.WHITE && !stunned && !orbComing && (bot.__coxSmashAt ?? -10) + 3 <= team.tick) {
    Gear.wearStyle(bot, "melee");
    bot.__coxSmashAt = team.tick;
    room.smash(bot, crab);
    note(`  ${bot.getUsername()}: crabs - crab in place at ${to.x},${to.y}, smashed to hold it`);
  } else {
    status(team, bot, `crabs - holding the crab at ${to.x},${to.y}`);
  }
  return true;
}

function crabs(team, room, bot) {
  if (room.completed) return false;
  const plan = planCrabs(team, room);
  const avoid = new Set([...(plan?.path?.tiles ?? []), ...(plan?.lure?.tiles ?? [])]);
  if (plan?.strike?.bot === bot) {
    const { crab, colour, style } = plan.strike;
    if (colour === Crabs.CRAB.RED) {
      Gear.wearStyle(bot, "melee");
      if (!goNextTo(team, bot, crab.getLocation(), crab.getSize?.() ?? 1)) return true;
      face(bot, crab.getLocation());
      if ((bot.__coxSmashAt ?? -10) + 3 <= team.tick) {
        bot.__coxSmashAt = team.tick;
        room.smash(bot, crab);
      }
      return true;
    }
    Gear.wearStyle(bot, style);
    if (bot.getCombat().getTarget?.() !== crab) bot.getCombat().attack(crab);
    return true;
  }
  if (plan?.lure && lurerOf(team) === bot && lureCrab(team, room, bot, plan.lure, avoid, plan)) return true;
  // Everyone else: off the orbs' way, else near its owner (the follow).
  const here = bot.getLocation();
  if (avoid.has(tileKey(here))) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
      const x = here.getX() + dx;
      const y = here.getY() + dy;
      if (avoid.has(`${x},${y}`) || !free(team.raid.map, x, y, here.getZ())) continue;
      stopFighting(bot);
      core.PathFinder.calculateWalkRoute(bot, x, y);
      return true;
    }
  }
  stopFighting(bot);
  return false;
}

// ------------------------------------------------------------------ the Muttadiles' tendrils

/**
 * Through the noxious tendrils after their owner (kofi 00:28: "they didn't cross the noxious tendrils like i did" -
 * they fought from the wrong side and did nothing): beside the nearest tendril, then its own pass (the room's
 * passTendrils, as a click: two tiles on).
 */
function tendrils(team, room, bot) {
  if (room.completed || !room.tendrilCrossers || !(room.tendrils ?? []).length) return false;
  const owner = team.owner.getUsername();
  const name = bot.getUsername();
  if (!room.tendrilCrossers.has(owner) || room.tendrilCrossers.has(name)) return false;
  if (bot.__coxBalancing) return true;
  if (bot.getCombat().getTarget?.()) bot.getCombat().reset();
  const tendril = nearest(bot, room.tendrils.filter((object) => object.isRegistered?.() !== false));
  if (!tendril) return false;
  if (!goNextTo(team, bot, tendril.getLocation(), 1, 1)) return true;
  if (bot.getMovementQueue().isMovings?.()) return true;
  room.passTendrils(bot, tendril);
  bot.__coxCrossUntil = team.tick + 4;
  note(`  ${name}: through the tendrils after ${owner}`);
  return true;
}

// ------------------------------------------------------------------ the dispatch

/** A bot's tick in a puzzle room: true while the puzzle has it (the room's fight or the follow otherwise). */
function tick(team, room, bot) {
  if (!room) return false;
  const index = team.bots.indexOf(bot);
  switch (room.key) {
    case "ICE_DEMON": return iceDemon(team, room, bot, index);
    case "CREATURE_KEEPER": return thieving(team, room, bot);
    case "DEATHLY_ROOM": return tightrope(team, room, bot);
    case "CRAB_PUZZLE": return crabs(team, room, bot);
    case "MUTTADILES": return tendrils(team, room, bot);
    default: return false;
  }
}

module.exports = { init, tick, orbPath };
