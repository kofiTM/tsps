"use strict";

/**
 * Server custom (kofi 22:35): the Chambers of Xeric bots against Tekton, as the pros do it (Wiki, Tekton; The Oatrix's
 * Tekton guide), by the room's own rules (TektonRoom.fight / swing):
 * - He faces his target and swings every 3 ticks; a stab or crush lands a tick later on the side he faces, a slash two
 *   ticks later on that side and the side to his right. Nobody on a corner is ever hit.
 * - Lured to the middle: while he rises and walks, they wait in the room's middle (between his anvil and the way in),
 *   so he plants there, far from his anvil (kofi: "take tekton to middle").
 * - Around him (kofi: "circle it to avoid hits"): everyone he isn't swinging at stands behind him or on his left - the
 *   sides no swing reaches - and hits him from there. The one he's swinging at stands by a corner and steps onto the
 *   corner the moment the swing starts (the room's fight, watched), back in once it's landed.
 * - Walking back to his anvil he's hit as he goes; at the anvil (no damage) they keep moving, 2 tiles every 2 ticks,
 *   out of the sparks' way.
 */

const Gear = require("../toa/Gear.TombsOfAmascut");

let core = null;
let note = () => {};

function init(pluginCore, log) {
  core = pluginCore;
  note = log;
}

const FACINGS = ["south", "west", "north", "east"];
const SAFE_FOR = (facing, slash) => {
  const hit = new Set([facing]);
  if (slash !== false) hit.add(FACINGS[(FACINGS.indexOf(facing) + 1) % 4]);
  return FACINGS.filter((side) => !hit.has(side));
};
const SPARK_STEP_TICKS = 2;
const STATUS_EVERY = 10;
const OPEN_MASK = 0x1280100;

function free(room, x, y, z) {
  try {
    return (core.RegionManager.getClipping(x, y, z, room.map) & OPEN_MASK) === 0;
  } catch (error) {
    return true;
  }
}

function at(bot, tile) {
  return bot.getLocation().getX() === tile.x && bot.getLocation().getY() === tile.y;
}

function walk(bot, tile) {
  const key = `${tile.x},${tile.y}`;
  if (bot.__coxTekWalk === key && bot.getMovementQueue().isMovings?.()) return;
  bot.__coxTekWalk = key;
  if (bot.getCombat().getTarget?.()) bot.getCombat().reset();
  bot.setRunning(true);
  core.PathFinder.calculateWalkRoute(bot, tile.x, tile.y);
}

/** The tiles along each side of him, and his four corners. */
function around(room) {
  const npc = room.tekton;
  const base = npc.getLocation();
  const size = npc.getSize();
  const x0 = base.getX();
  const y0 = base.getY();
  const z = base.getZ();
  const sides = { south: [], north: [], west: [], east: [] };
  for (let i = 0; i < size; i++) {
    sides.south.push({ x: x0 + i, y: y0 - 1, side: "south" });
    sides.north.push({ x: x0 + i, y: y0 + size, side: "north" });
    sides.west.push({ x: x0 - 1, y: y0 + i, side: "west" });
    sides.east.push({ x: x0 + size, y: y0 + i, side: "east" });
  }
  for (const side of FACINGS) sides[side] = sides[side].filter((tile) => free(room, tile.x, tile.y, z));
  const corners = [
    { x: x0 - 1, y: y0 - 1 }, { x: x0 + size, y: y0 - 1 }, { x: x0 - 1, y: y0 + size }, { x: x0 + size, y: y0 + size },
  ].filter((tile) => free(room, tile.x, tile.y, z));
  return { sides, corners, z };
}

/** The room's fight, watched: each swing's facing, whether it's a slash, and when it lands. */
function watchRoom(room) {
  if (room.__coxTekWatched) return;
  room.__coxTekWatched = true;
  const fight = room.fight;
  room.fight = function watchedFight(...args) {
    const before = this.swings;
    const anim = this.anim;
    let style = null;
    this.anim = (id, ...rest) => {
      if (Array.isArray(id)) style = id;
      return anim.call(this, id, ...rest);
    };
    try {
      return fight.apply(this, args);
    } finally {
      this.anim = anim;
      if (this.swings !== before && this.target) {
        // The style from its animation pair (stab, slash, crush - ANIM.SLASH is [7483, 7494]).
        const slash = Array.isArray(style) && (style[0] === 7483 || style[0] === 7494);
        const facing = this.facingTowards(this.target.getLocation());
        this.__coxSwing = { facing, slash, target: this.target, landsAt: this.raid.ticks + (slash ? 2 : 1) };
      }
    }
  };
}

/** The room's middle: halfway from his anvil to the way in. */
function middleOf(room) {
  const home = room.home;
  const safe = room.safeTile;
  if (!home || !safe) return null;
  return { x: Math.round((home.getX() + safe.getX()) / 2), y: Math.round((home.getY() + safe.getY()) / 2) };
}

/** True while Tekton has the bot (positioned, dodging or hitting). */
function tick(team, room, bot) {
  if (!room || room.key !== "TEKTON") return false;
  const tekton = room.tekton;
  if (!tekton?.isRegistered?.() || tekton.getHitpoints() <= 0 || room.state === "dead") return false;
  watchRoom(room);
  const now = room.raid.ticks;
  const { PrayerHandler } = core;
  if (room.state !== "idle") {
    for (const name of ["PROTECT_FROM_MELEE", "PIETY"]) {
      const prayer = PrayerHandler[name];
      if (prayer != null && !PrayerHandler.isActivated(bot, prayer)) PrayerHandler.activatePrayerPrayerId(bot, prayer);
    }
  }
  Gear.wearStyle(bot, "melee");
  // Rising or walking to someone: wait in the middle so he comes there.
  if (room.state === "rising" || room.state === "engaging") {
    const middle = middleOf(room);
    if (middle) {
      const spot = { x: middle.x + ((team.bots.indexOf(bot) % 3) - 1), y: middle.y + (Math.floor(team.bots.indexOf(bot) / 3) - 1) };
      if (!at(bot, spot)) walk(bot, spot);
      else if (bot.getCombat().getTarget?.()) bot.getCombat().reset();
      if (bot.__coxTekState !== room.state) note(`  ${bot.getUsername()}: tekton - waiting in the middle (${spot.x},${spot.y}) for him`);
    }
    bot.__coxTekState = room.state;
    return true;
  }
  bot.__coxTekState = room.state;
  // At the anvil (no damage): keep moving out of the sparks' way.
  if (room.state === "anvil") {
    if (bot.getCombat().getTarget?.()) bot.getCombat().reset();
    if (now - (bot.__coxSparkStep ?? -10) >= SPARK_STEP_TICKS) {
      bot.__coxSparkStep = now;
      const here = bot.getLocation();
      const z = here.getZ();
      const options = [[2, 0], [-2, 0], [0, 2], [0, -2], [2, 2], [-2, -2], [2, -2], [-2, 2]]
        .map(([dx, dy]) => ({ x: here.getX() + dx, y: here.getY() + dy }))
        .filter((tile) => free(room, tile.x, tile.y, z) && room.raid.roomAt(new core.Location(tile.x, tile.y, z)) === room);
      if (options.length) walk(bot, options[Math.floor(Math.random() * options.length)]);
    }
    return true;
  }
  // Walking back to the anvil: hit him as he goes.
  if (room.state !== "fighting") {
    if (bot.getCombat().getTarget?.() !== tekton) bot.getCombat().attack(tekton);
    return true;
  }
  // Fighting: where it should be, by his facing.
  const { sides, corners } = around(room);
  const target = room.target;
  const swing = room.__coxSwing && room.__coxSwing.landsAt >= now ? room.__coxSwing : null;
  if (target === bot) {
    // His target: by a corner, onto it while a swing's coming, back in once it's landed.
    const facing = room.facingTowards(bot.getLocation());
    const mySide = sides[facing] ?? [];
    const corner = corners.slice().sort((a, b) => Math.max(Math.abs(a.x - bot.getLocation().getX()), Math.abs(a.y - bot.getLocation().getY()))
      - Math.max(Math.abs(b.x - bot.getLocation().getX()), Math.abs(b.y - bot.getLocation().getY())))[0];
    if (swing && swing.target === bot && corner) {
      if (!at(bot, corner)) {
        walk(bot, corner);
        note(`  ${bot.getUsername()}: tekton - ${swing.slash ? "slash" : "swing"} coming, onto the corner ${corner.x},${corner.y}`);
      }
      return true;
    }
    // Back in on the end of its side nearest a corner (one step out for the next swing).
    const spot = corner ? mySide.slice().sort((a, b) => Math.max(Math.abs(a.x - corner.x), Math.abs(a.y - corner.y))
      - Math.max(Math.abs(b.x - corner.x), Math.abs(b.y - corner.y)))[0] : mySide[0];
    if (spot && !at(bot, spot) && !mySide.some((tile) => at(bot, tile))) {
      walk(bot, spot);
      return true;
    }
    if (bot.getCombat().getTarget?.() !== tekton) bot.getCombat().attack(tekton);
    return true;
  }
  // Everyone else: behind him or on his left (no swing reaches there), hitting him from there.
  const facing = target ? room.facingTowards(target.getLocation()) : (swing?.facing ?? "south");
  const safeSides = SAFE_FOR(facing, true);
  const safeTiles = safeSides.flatMap((side) => sides[side] ?? []);
  const taken = new Set(team.bots.filter((other) => other !== bot && other.__coxTekSpot).map((other) => other.__coxTekSpot));
  const onSafe = safeTiles.find((tile) => at(bot, tile));
  if (onSafe) {
    bot.__coxTekSpot = `${onSafe.x},${onSafe.y}`;
    if (bot.getCombat().getTarget?.() !== tekton) bot.getCombat().attack(tekton);
  } else {
    const here = bot.getLocation();
    const spot = safeTiles.filter((tile) => !taken.has(`${tile.x},${tile.y}`))
      .sort((a, b) => Math.max(Math.abs(a.x - here.getX()), Math.abs(a.y - here.getY())) - Math.max(Math.abs(b.x - here.getX()), Math.abs(b.y - here.getY())))[0]
      ?? corners[0];
    if (spot) {
      bot.__coxTekSpot = `${spot.x},${spot.y}`;
      walk(bot, spot);
    }
  }
  if (team.tick % STATUS_EVERY === 0) {
    note(`  tekton ${bot.getUsername()}: ${onSafe ? `hitting from his ${onSafe.side}` : "moving round"} (he faces ${facing}), `
      + `tekton ${tekton.getHitpoints()} hp, hp ${bot.getHitpoints()}`);
  }
  return true;
}

module.exports = { init, tick };
