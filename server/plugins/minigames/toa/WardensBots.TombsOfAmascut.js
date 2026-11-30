"use strict";

/**
 * Server custom (kofi, 2026-11-07): the Tombs of Amascut bots against the Wardens (Wardens.TombsOfAmascut.js), played as
 * the Wiki's strategy has it (Tombs of Amascut/Strategies, The Wardens). Run from Bots.TombsOfAmascut.js each tick for
 * a bot in either Wardens room; the rooms' own actions are called as a player's clicks would be.
 *
 * - Osmumten: each bot says Begin the moment its owner has.
 * - Phase one (the obelisk): one ranger blocks Tumeken's trough (Wiki: block one side - desynced specials, and the team
 *   picks its phase-two Warden: Elidinis'); the rest shoot the obelisk (its weakest style is ranged) from south of it,
 *   off the orbs' lines; out of the UFOs' squares; Elidinis' charged shot: spread out; Tumeken's: all on one tile.
 * - Phase two: the style the Warden isn't praying (Elidinis' starts open to magic, Tumeken's to ranged; it swaps each
 *   down); the prayer against each throw as it's thrown, and against the divine projectile; out of the obelisk's
 *   zaps, converging beams, lightning skulls (the two tiles each way from a skull are safe) and windmill beam; off the
 *   tile an imprisonment's coming to. Core out: everyone on it with the fang (Wiki: melee always max-hits it, x5).
 * - Phase three: shooting her from tiles the next floor slam won't touch; siphons: each bot on its own, with the fang;
 *   off any tile a phantom's bomb, rubble or the last stand's lightning is coming to; kept to the front of the floor as
 *   it falls away behind.
 * - The bowfa bot keeps its bow throughout (kofi), holding off when the bow can't hurt.
 */

const Shared = require("./Shared.TombsOfAmascut");
const Crondis = require("./CrondisBots.TombsOfAmascut");
const Gear = require("./Gear.TombsOfAmascut");
const Data = require("./WardensData.TombsOfAmascut");

const { watchOwner, cross, walk, think, tileOf, reach, at, consume, pray } = Crondis;

// ------------------------------------------------------------------ the rooms' own values (Wardens)

const OBELISK_MIDDLE = { x: 3808, y: 5154 };
/** Tumeken's orbs all pass this tile first (its three ORB_PATHS from 3810,5154): stood on, it takes every orb. */
const TUMEKEN_BLOCK = { x: 3811, y: 5154 };
/** Phase one: shooting spots south of the obelisk, off the orb lines (y 5152-5156). */
const P1_SPOTS = [];
for (let y = 5149; y >= 5145; y -= 2) for (let x = 3802; x <= 3814; x += 2) P1_SPOTS.push({ x, y });
const STACK_TILE = { x: 3808, y: 5148 };
const GRAPHIC = { INCOMING: 1447, THUNDER_INCOMING: 1446, RUBBLE_BASE: 2250, WHEEL_START: 2236 };
/** The moving Warden's thrown attacks (Wardens PROJECTILE.MAGE / RANGED): its style shows as it's thrown, 3 ticks before the hit is rolled. */
const THROWN = { 2224: "magic", 2241: "ranged" };
/** The obelisk's attacks, how long each runs from its opening (Wardens OBELISK_CLOSES), and a windmill spoke's glow before it strikes. */
const OBELISK_ATTACKS = ["BEAM", "WINDMILL", "SKULLS"];
const OBELISK_RUNS = { BEAM: 13, WINDMILL: 37, SKULLS: 21 };
const WHEEL_STRIKES_IN = 4;
const SKULL_LANDS_IN = 5;
/** Player -> { style, until }: what the moving Warden has thrown at them (Shared.tileProjectile, watched). */
const thrownAt = new WeakMap();
/** Phase three's floor (WardensFinalRoom FLOOR_MIN, 21 x 9). */
const FLOOR_MIN = { x: 3926, y: 5157 };
const PROTECT = { magic: "PROTECT_FROM_MAGIC", ranged: "PROTECT_FROM_MISSILES", melee: "PROTECT_FROM_MELEE" };

let core = null;
let note = () => {};

function init(pluginCore, log) {
  core = pluginCore;
  note = log;
  // The Warden's throws (kofi's copy took upstream's Wardens room, 2026-11-26: it rolls the hit as it lands, so the
  // room's strike comes too late to pray against - the projectile is what a player reads the style from).
  if (!Shared.__wardBotsProjectiles) {
    Shared.__wardBotsProjectiles = true;
    const tileProjectile = Shared.tileProjectile;
    Shared.tileProjectile = function watched(area, from, to, id, options) {
      try {
        const style = THROWN[id];
        if (style && to?.isPlayerBot?.() === true) thrownAt.set(to, { style, until: Shared.cycle() + 5 });
      } catch (error) {
        // a throw missed - never the projectile
      }
      return tileProjectile.apply(this, arguments);
    };
  }
}

const tileKey = (x, y) => `${x},${y}`;

function isP1(room) {
  return room?.key === "WARDENS_P1";
}

function isP3(room) {
  return room?.key === "WARDENS_P3";
}

function alive(npc) {
  return !!npc && npc.getHitpoints() > 0 && npc.isRegistered?.() !== false;
}

function free(room, tile) {
  return Shared.floorFree(room.area, { x: tile.x, y: tile.y, z: 1 });
}

function attack(bot, npc) {
  if (!alive(npc)) return;
  if (bot.getCombat().getTarget?.() !== npc) bot.getCombat().attack(npc);
}

function goTile(bot, tile) {
  if (at(bot, tile)) return true;
  bot.getCombat().clearInteraction?.();
  bot.__toaWalkTo = null;
  walk(bot, tile);
  return false;
}

function locKey(location) {
  return location.getX ? tileKey(location.getX(), location.getY()) : tileKey(location.x, location.y);
}

// ------------------------------------------------------------------ watching the rooms

/** The rooms' own calls watched: specials, the tiles about to be hit, what each throw at each player is. */
function watch(room) {
  if (room.__wardWatched) return;
  room.__wardWatched = true;
  room.__wardMarks = new Map(); // tile -> cycle it's safe again
  room.__wardIncoming = new Map(); // player -> { style, until }
  const mark = (location, ticks) => room.__wardMarks.set(locKey(location), Shared.cycle() + ticks);
  const graphic = room.graphic.bind(room);
  room.graphic = (id, location, options) => {
    // Imprisonment, Kephri's phantom: the incoming shadow; Ba-Ba's phantom: rubble; the last stand: lightning.
    // The obelisk's skull bombs: the shadow is the skull's centre, its 7x7 struck as it lands (obeliskDanger).
    if (id === GRAPHIC.INCOMING) {
      if (obeliskAttack(room) === "SKULLS") {
        room.__wardSkulls = (room.__wardSkulls ?? []).filter((skull) => skull.until >= Shared.cycle());
        room.__wardSkulls.push({ x: location.getX ? location.getX() : location.x, y: location.getY ? location.getY() : location.y, until: Shared.cycle() + SKULL_LANDS_IN });
      } else {
        mark(location, 5);
      }
    }
    // The windmill: a spoke glows, and strikes as the next one glows.
    if (id === GRAPHIC.WHEEL_START && obeliskAttack(room) === "WINDMILL") mark(location, WHEEL_STRIKES_IN);
    if (id === GRAPHIC.THUNDER_INCOMING) mark(location, 5);
    if (id >= GRAPHIC.RUBBLE_BASE && id <= GRAPHIC.RUBBLE_BASE + 2) mark(location, 6);
    return graphic(id, location, options);
  };
  const strike = room.strike.bind(room);
  room.strike = (attacker, player, method, style, ...rest) => {
    if (style && player) room.__wardIncoming.set(player, { style, until: Shared.cycle() + 5 });
    return strike(attacker, player, method, style, ...rest);
  };
  if (typeof room.sendDivine === "function") {
    const divine = room.sendDivine.bind(room);
    room.sendDivine = (kind) => {
      room.__wardDivine = { style: kind.style, until: Shared.cycle() + 7 };
      note(`  wardens: divine ${kind.style} - praying it`);
      return divine(kind);
    };
  }
  if (typeof room.sendBall === "function") {
    const ball = room.sendBall.bind(room);
    room.sendBall = (warden) => {
      room.__wardBall = { elidinis: warden.key === "elidinis", until: Shared.cycle() + 15 };
      note(`  wardens: ${warden.key === "elidinis" ? "Elidinis' shot - spreading out" : "Tumeken's shot - stacking"}`);
      return ball(warden);
    };
  }
  if (typeof room.sendTraps === "function") {
    const traps = room.sendTraps.bind(room);
    room.sendTraps = (key) => {
      room.__wardTraps = { tiles: key === "elidinis" ? Data.ELIDINIS_TRAPS : Data.TUMEKEN_TRAPS, until: Shared.cycle() + 12 };
      return traps(key);
    };
  }
  if (typeof room.floorSlam === "function") {
    // The slam's tiles are hit 1-3 ticks after it starts, by when the room's already on the next pattern (kofi 09:02:
    // dodging the next one, they stepped into this one): this one's tiles kept as danger till it's landed.
    const slam = room.floorSlam.bind(room);
    room.floorSlam = () => {
      room.__wardSlam = { pattern: room.floorRotation, until: Shared.cycle() + 3 };
      return slam();
    };
  }
  if (typeof room.openObelisk === "function") {
    // The obelisk opens for its next attack (Wardens openObelisk: beam, windmill, skulls in turn): which, and for how long.
    const open = room.openObelisk.bind(room);
    room.openObelisk = () => {
      const kind = OBELISK_ATTACKS[room.obeliskAttack ?? 0] ?? "BEAM";
      room.__wardObelisk = { kind, until: Shared.cycle() + OBELISK_RUNS[kind] + 2 };
      if (kind === "SKULLS") room.__wardSkulls = [];
      note(`  wardens: the obelisk opens - ${kind.toLowerCase()}`);
      return open();
    };
  }
}

/** The obelisk attack that's running ("BEAM", "WINDMILL", "SKULLS"), or null. */
function obeliskAttack(room) {
  const running = room.__wardObelisk;
  return running && running.until >= Shared.cycle() ? running.kind : null;
}

/** The skulls on their way down: each one's landing tile (its shadow, watched in room.graphic). */
function skullCentres(room) {
  const now = Shared.cycle();
  return (room.__wardSkulls ?? []).filter((skull) => skull.until >= now);
}

// ------------------------------------------------------------------ danger

function marked(room, tile) {
  const until = room.__wardMarks?.get(tileKey(tile.x, tile.y));
  return until !== undefined && until >= Shared.cycle();
}

function inTraps(room, tile) {
  const traps = room.__wardTraps;
  if (!traps || traps.until < Shared.cycle()) return false;
  return traps.tiles.some(([x, y]) => tile.x >= x && tile.x <= x + 2 && tile.y >= y && tile.y <= y + 2);
}

/** Phase two's obelisk attacks about to land on `tile`. */
function obeliskDanger(room, tile) {
  const dx = tile.x - OBELISK_MIDDLE.x;
  const dy = tile.y - OBELISK_MIDDLE.y;
  // Its zaps (the ring two out) and the tiles beside it (Wiki: avoid them).
  if (Math.max(Math.abs(dx), Math.abs(dy)) <= 2) return true;
  const attack = obeliskAttack(room);
  if (!attack) return false;
  if (attack === "BEAM") {
    // Converging beams: the centre lines and the arena's edges.
    return dx === 0 || dy === 0 || Math.abs(dy) >= 11 || Math.abs(dx) >= 10;
  }
  if (attack === "SKULLS") {
    // Lightning skulls: 7x7, bar the two tiles each way from the skull.
    return skullCentres(room).some((c) => {
      const sx = tile.x - c.x;
      const sy = tile.y - c.y;
      if (Math.abs(sx) > 3 || Math.abs(sy) > 3) return false;
      return !((sx === 0 && sy !== 0 && Math.abs(sy) < 3) || (sy === 0 && sx !== 0 && Math.abs(sx) < 3));
    });
  }
  // Windmill: the lit spokes are marked as they glow (room.graphic, watched).
  return false;
}

/** Phase three's next floor slam. */
function slamDanger(room, tile) {
  if (room.phase !== 2 || room.skullAttack) return false;
  const hits = (pattern) => (Data.FLOOR_ATTACKS[pattern] ?? []).some((group) => group.some(([x, y]) => x === tile.x && y === tile.y));
  // The slam landing now, and the next one.
  const landing = room.__wardSlam && room.__wardSlam.until >= Shared.cycle() ? room.__wardSlam.pattern : null;
  return (landing !== null && hits(landing)) || hits(room.floorRotation);
}

function danger(room, tile) {
  if (!free(room, tile) || marked(room, tile)) return true;
  if (isP1(room)) return room.phase === 0 ? inTraps(room, tile) : obeliskDanger(room, tile);
  // The last stand: the rows that have fallen, and the next to go (the room's own floorEdge, its last standing row).
  const edge = typeof room.floorEdge === "function" ? room.floorEdge() : FLOOR_MIN.y + 8 - Math.floor((room.floorIndex ?? 0) / 4);
  return slamDanger(room, tile) || (room.phase === 3 && tile.y > edge - 1);
}

/** The nearest tile to `from` that's safe (and passes `ok`), within `radius`. */
function safeNear(room, from, radius, ok = () => true) {
  let best = null;
  let bestDistance = Infinity;
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -radius; dy <= radius; dy++) {
      const tile = { x: from.x + dx, y: from.y + dy };
      if (danger(room, tile) || !ok(tile)) continue;
      const distance = Math.max(Math.abs(dx), Math.abs(dy)) + (Math.abs(dx) + Math.abs(dy)) * 0.01;
      if (distance < bestDistance) {
        best = tile;
        bestDistance = distance;
      }
    }
  }
  return best;
}

/** Off a dangerous tile: true when it moved. */
function dodge(room, bot) {
  const here = tileOf(bot);
  if (!danger(room, here)) return false;
  const safe = safeNear(room, here, 6);
  if (!safe) return false;
  goTile(bot, safe);
  return true;
}

// ------------------------------------------------------------------ prayers

function prayFor(room, bot, style) {
  const now = Shared.cycle();
  const divine = room.__wardDivine && room.__wardDivine.until >= now ? room.__wardDivine.style : null;
  const struck = room.__wardIncoming?.get(bot);
  const thrown = thrownAt.get(bot);
  const incoming = thrown && thrown.until >= now ? thrown : struck;
  const coming = divine ?? (incoming && incoming.until >= now ? incoming.style : null);
  pray(bot, [PROTECT[coming ?? "magic"], Gear.offensivePrayer(bot, style)]);
}

// ------------------------------------------------------------------ phase one and two (WARDENS_P1)

function p1Tick(team, room, bot) {
  const bowfa = bot.__toaRole === "bowfa";
  if (room.phase === 0) {
    // The obelisk: ranged (its weakest), the mage with the shadow.
    const style = bot.__toaRole === "mage" ? "mage" : "range";
    Gear.wearStyle(bot, style);
    prayFor(room, bot, style);
    if (consume(team, bot)) return true;
    if (dodge(room, bot)) return true;
    const blocker = team.bots.find((b) => b.__toaRole === "bowfa" && alive(b)) ?? team.bots.find((b) => b.__toaRole === "rdps" && alive(b));
    const ball = room.__wardBall && room.__wardBall.until >= Shared.cycle() ? room.__wardBall : null;
    let spot;
    if (ball && !ball.elidinis) {
      spot = STACK_TILE; // Tumeken's: all on one tile
    } else if (bot === blocker && !ball) {
      spot = TUMEKEN_BLOCK;
    } else {
      // Spread: a spot of its own, two from any other's.
      const index = Math.max(0, team.bots.indexOf(bot));
      const taken = team.bots.filter((b) => b !== bot && b.__wardSpot).map((b) => b.__wardSpot);
      const ok = (tile) => !danger(room, tile) && taken.every((t) => Math.max(Math.abs(t.x - tile.x), Math.abs(t.y - tile.y)) >= 2);
      spot = bot.__wardSpot && ok(bot.__wardSpot) ? bot.__wardSpot : P1_SPOTS.slice(index).concat(P1_SPOTS).find(ok) ?? P1_SPOTS[index % P1_SPOTS.length];
    }
    bot.__wardSpot = spot;
    if (!danger(room, spot) && !at(bot, spot)) {
      goTile(bot, spot);
      return true;
    }
    attack(bot, room.obelisk);
    return true;
  }
  // Phase two.
  bot.__wardSpot = null;
  if (room.isStoned?.(bot)) {
    prayFor(room, bot, "range");
    return true;
  }
  const moving = room.moving;
  if (room.down && alive(room.core)) {
    // The core: the fang (Wiki: melee always max-hits it, and five-fold).
    const style = bowfa ? "range" : "melee";
    Gear.wearStyle(bot, style);
    prayFor(room, bot, style);
    if (consume(team, bot)) return true;
    if (dodge(room, bot)) return true;
    if (bot.__wardCoreLogged !== room.core) think(bot, "wardens: on the core");
    bot.__wardCoreLogged = room.core;
    attack(bot, room.core);
    return true;
  }
  const wanted = moving && room.forms && moving.getId() === room.forms.magic ? "mage" : "range";
  const style = bowfa ? "range" : wanted;
  Gear.wearStyle(bot, style);
  prayFor(room, bot, style);
  if (consume(team, bot)) return true;
  if (dodge(room, bot)) return true;
  // The warden's charge or its moving about: a safe spot within range of it.
  if (!alive(moving) || moving.isUntargetable?.() || room.down) return true;
  if (style !== wanted) {
    if (bot.getCombat().getTarget?.() === moving) bot.getCombat().clearInteraction?.();
    return true;
  }
  attack(bot, moving);
  return true;
}

// ------------------------------------------------------------------ phase three (WARDENS_P3)

function p3Tick(team, room, bot) {
  const warden = room.warden;
  if (!alive(warden)) return true;
  const bowfa = bot.__toaRole === "bowfa";
  // Siphons: each bot on its own one, with the fang (they break only to melee).
  if (room.skullAttack) {
    const open = (room.siphons ?? []).filter((s) => alive(s) && s.__toaSiphon && !s.__toaSiphon.spent);
    if (open.length) {
      Gear.wearStyle(bot, "melee");
      prayFor(room, bot, "melee");
      if (consume(team, bot)) return true;
      const index = Math.max(0, team.bots.indexOf(bot));
      const siphon = open[index % open.length];
      attack(bot, siphon);
      return true;
    }
  }
  const style = bowfa ? "range" : bot.__toaRole === "mage" ? "mage" : "range";
  Gear.wearStyle(bot, style);
  prayFor(room, bot, style);
  if (consume(team, bot)) return true;
  if (dodge(room, bot)) return true;
  // Before a slam (or as the floor falls): a safe tile near the front.
  const here = tileOf(bot);
  if (room.phase === 2 && !room.skullAttack && room.attackTicks <= 3 && slamDanger(room, here)) {
    const safe = safeNear(room, here, 6);
    if (safe) {
      goTile(bot, safe);
      return true;
    }
  }
  if (room.skullAttack) return true;
  attack(bot, warden);
  return true;
}

// ------------------------------------------------------------------ per tick

function teamTick(team, room) {
  if (!isP1(room) && !isP3(room)) return;
  watch(room);
  if (isP1(room) && !room.isCompleted()) watchOwner(team, room);
}

function tick(team, room, bot) {
  if (!isP1(room) && !isP3(room)) return false;
  if (room.isCompleted()) {
    if (bot.__wardIn) {
      bot.__wardIn = false;
      core.PrayerHandler.deactivatePrayers(bot);
      if (bot.getCombat().getTarget?.()) bot.getCombat().reset();
      think(bot, `${room.key} done`);
    }
    return false;
  }
  if (bot.getHitpoints() <= 0 || room.raid.member(bot).ghost) return true;
  // Osmumten: Begin once its owner has.
  if (isP1(room) && !room.isStarted() && room.ready?.has?.(team.owner) && !room.ready.has(bot)) {
    room.setReady(bot);
    think(bot, "told Osmumten to begin");
  }
  if (isP1(room) && !room.inChallenge(bot)) {
    const state = watchOwner(team, room);
    if (!state.crossed) return false;
    if (cross(team, room, bot, state.crossed)) return true;
    return true;
  }
  if (!room.inChallenge(bot)) return false;
  bot.__wardIn = true;
  if (!room.isStarted()) return true;
  return isP1(room) ? p1Tick(team, room, bot) : p3Tick(team, room, bot);
}

module.exports = { init, tick, teamTick, isP1, isP3 };
