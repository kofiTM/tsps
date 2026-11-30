"use strict";

/**
 * Server custom (kofi, 2026-11-07): the Tombs of Amascut bots on the Path of Apmeken - the Test of Companionship
 * (Apmeken.TombsOfAmascut.js) and Ba-Ba (BaBa.TombsOfAmascut.js), played as the Wiki's strategy has it (Tombs of
 * Amascut/Strategies). Run from Bots.TombsOfAmascut.js each tick for a bot in either room; the rooms' own actions are
 * called as a player's clicks would be. Crossing in with the owner is the Crondis play's.
 *
 * The puzzle room (eight waves of baboons; Apmeken's Sight senses a problem, the team fixes it in time):
 * - Each bot is given a hammer and neutralising potions as the room starts (the crates' - the room takes them back).
 * - Vents: the nearest bots each stand on a vent and pour; roof supports: the nearest bots each hammer one; as many as
 *   the room needs. Corruption: everyone on one tile (the owner's, if they're in the fight) and one bot pours.
 * - The rest kill baboons with ranged (Wiki: "Ranged one-hits Brawlers and Throwers"): shamans first (thralls pile
 *   up), then volatiles, mages and throwers, brawlers, thralls, and cursed baboons last.
 * - Protect from Melee (Wiki's easy strategy); off venom pools; away from a volatile about to explode.
 *
 * Ba-Ba (Wiki: her melee fully blocked by Protect from Melee):
 * - The fang on her (the bowfa bot keeps its bow).
 * - Out of her slam's shadow, off the tiles the rubble's falling on.
 * - Her rock throw: beside debris, an unopened sarcophagus or a baboon before it lands (fully blocks it), no more
 *   than each can cover.
 * - Rolling stones (66% and 33%): everyone on ranged, spread across the five lanes at the wall, each shooting the
 *   boulder in its lane (the cracked one breaks in a hit); a boulder about to reach it: a lane over.
 */

const Shared = require("./Shared.TombsOfAmascut");
const Crondis = require("./CrondisBots.TombsOfAmascut");
const Gear = require("./Gear.TombsOfAmascut");
const Kits = require("./BotKits.TombsOfAmascut");

const { watchOwner, cross, walk, think, tileOf, reach, at, consume, pray } = Crondis;

// ------------------------------------------------------------------ the puzzle room's own values (Apmeken)

const VENTS = [{ x: 3800, y: 5284 }, { x: 3816, y: 5284 }, { x: 3816, y: 5276 }, { x: 3800, y: 5276 }];
const ROOF_SKULLS = [{ x: 3804, y: 5288 }, { x: 3812, y: 5288 }, { x: 3812, y: 5272 }, { x: 3804, y: 5272 }];
const ROOFS = [{ x: 3803, y: 5289 }, { x: 3811, y: 5289 }, { x: 3811, y: 5269 }, { x: 3803, y: 5269 }];
const GATHER = { x: 3808, y: 5280 };
const POTIONS = 100;
/**
 * Each baboon's weakness (Wiki, Path of Apmeken's kill table: mages and shamans with ranged, throwers with melee,
 * cursed with ranged, brawlers and thralls with magic) - the full switch (kofi 08:32: no Twisted bow on them; the
 * shadow for magic, Torva and the fang for melee, the Ascension crossbows for ranged).
 */
const WEAK_TO = { melee: "mage", thrall: "mage", ranged: "melee", magic: "range", shaman: "range", cursed: "range", volatile: "range" };
/** For the room, in place of two things it never uses there (back once it's done): the crossbows and their bolts. */
const SET_ASIDE = ["TOXIC_BLOWPIPE", "BOOK_OF_THE_DEAD"];
const CROSSBOWS = "ASCENSION_CROSSBOWS";
const CROSSBOW_BOLTS = ["DIAMOND_ASCENSION_BOLTS_E_", 1000];
const QUIVER_ATTRIBUTE = "dizanas-quiver";
/** Kill order (lower first). */
const PRIORITY = { shaman: 0, volatile: 1, magic: 2, ranged: 2, melee: 3, thrall: 4, cursed: 5 };

// ------------------------------------------------------------------ Ba-Ba's room (BaBa)

const SARCOPHAGI = [
  { x: 3803, y: 5416 }, { x: 3808, y: 5416 }, { x: 3813, y: 5416 }, { x: 3818, y: 5416 },
  { x: 3803, y: 5400 }, { x: 3808, y: 5400 }, { x: 3813, y: 5400 }, { x: 3818, y: 5400 },
];
const COVER_COST = { rubble: 10, sarcophagus: 30, baboon: 12 };
const PIT_WALL_X = 3798;
const LANES = [5401, 5404, 5407, 5410, 5413]; // each 3 tiles tall
/** Into cover once the rock's this close to being thrown (it's thrown, then lands 7 ticks later). */
const COVER_BEFORE = 6;

let core = null;
let note = () => {};

function init(pluginCore, log) {
  core = pluginCore;
  note = log;
}

const tileKey = (x, y) => `${x},${y}`;

function isPuzzle(room) {
  return room?.key === "APMEKEN_PUZZLE";
}

function isBaBa(room) {
  return room?.key === "APMEKEN_BOSS";
}

function alive(npc) {
  return !!npc && npc.getHitpoints() > 0 && npc.isRegistered?.() !== false;
}

function free(room, tile) {
  return Shared.floorFree(room.area, { x: tile.x, y: tile.y, z: 0 });
}

function attack(bot, npc) {
  if (!alive(npc)) return;
  if (bot.getCombat().getTarget?.() !== npc) bot.getCombat().attack(npc);
}

function goTile(bot, tile) {
  if (at(bot, tile)) return true;
  bot.getCombat().clearInteraction?.();
  walk(bot, tile);
  return false;
}

/** The nearest tile to `here` (within `radius`) passing `ok`. */
function nearestTile(room, here, radius, ok) {
  let best = null;
  let bestDistance = Infinity;
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -radius; dy <= radius; dy++) {
      const tile = { x: here.x + dx, y: here.y + dy };
      if (!free(room, tile) || !ok(tile)) continue;
      const distance = Math.abs(dx) + Math.abs(dy);
      if (distance < bestDistance) {
        best = tile;
        bestDistance = distance;
      }
    }
  }
  return best;
}

// ------------------------------------------------------------------ the puzzle room

function supplies(bot) {
  const { ItemIdentifiers } = core;
  const inventory = bot.getInventory();
  // The crossbows in for two things the room never needs, their bolts in Dizana's quiver (the worn arrows stay).
  if (!bot.__apmKit) {
    bot.__apmKit = { aside: [] };
    for (const name of SET_ASIDE) {
      const id = ItemIdentifiers[name];
      if (inventory.contains(id)) {
        inventory.delete(id, 1);
        bot.__apmKit.aside.push(name);
      }
    }
    if (bot.__toaRole !== "bowfa" && inventory.getFreeSlots() > 1) inventory.adds(ItemIdentifiers[CROSSBOWS], 1);
    bot.__apmKit.quiver = bot.getAttribute?.(QUIVER_ATTRIBUTE) ?? null;
    bot.setAttribute?.(QUIVER_ATTRIBUTE, { id: ItemIdentifiers[CROSSBOW_BOLTS[0]], amount: CROSSBOW_BOLTS[1] });
  }
  if (!inventory.contains(ItemIdentifiers.HAMMER) && inventory.getFreeSlots() > 0) inventory.adds(ItemIdentifiers.HAMMER, 1);
  if (!inventory.contains(ItemIdentifiers.NEUTRALISING_POTION) && inventory.getFreeSlots() > 0) inventory.adds(ItemIdentifiers.NEUTRALISING_POTION, POTIONS);
}

/** Who fixes what this time round (team level, when the room's problem appears): the nearest bot to each. */
function assignFixes(team, room) {
  if (!room.active) {
    room.__apmFix = null;
    return;
  }
  if (room.__apmFix && room.__apmFix.special === room.special) return;
  const bots = team.bots.filter((bot) => alive(bot) && room.inChallenge(bot));
  const fix = { special: room.special, jobs: new Map() };
  if (room.special === 2) {
    // Corruption: all on one tile, one pours.
    fix.pourer = bots[0] ?? null;
    note(`  apmeken: corruption - all gathering, ${fix.pourer?.getUsername() ?? "nobody"} pours`);
  } else {
    const spots = room.special === 0 ? VENTS : ROOF_SKULLS;
    const free2 = bots.slice();
    for (let i = 0; i < spots.length && fix.jobs.size < room.required && free2.length; i++) {
      free2.sort((a, b) => reach(tileOf(a), spots[i]) - reach(tileOf(b), spots[i]));
      fix.jobs.set(free2.shift(), i);
    }
    note(`  apmeken: ${room.special === 0 ? "vents" : "roof supports"} (${room.required} needed) - ${[...fix.jobs].map(([bot, i]) => `${bot.getUsername()} #${i + 1}`).join(", ")}`);
  }
  room.__apmFix = fix;
}

/** Off a venom pool, away from a volatile baboon about to burst. */
function puzzleDodge(room, bot) {
  const here = tileOf(bot);
  const exploding = [...(room.baboons ?? [])].filter((b) => alive(b) && b.__toaBaboon?.explodeTicks > 0).map(tileOf);
  const bad = (tile) => room.pools?.has?.(tileKey(tile.x, tile.y)) || exploding.some((e) => reach(e, tile) <= 1);
  if (!bad(here)) return false;
  const safe = nearestTile(room, here, 3, (tile) => !bad(tile));
  if (!safe) return false;
  goTile(bot, safe);
  return true;
}

function puzzleTick(team, room, bot) {
  supplies(bot);
  pray(bot, ["PROTECT_FROM_MELEE"]);
  if (consume(team, bot)) return true;
  if (puzzleDodge(room, bot)) return true;
  const fix = room.__apmFix;
  if (room.active && fix) {
    if (fix.special === 2) {
      const owner = team.owner;
      const ownerIn = room.challengePlayers().includes(owner);
      const gather = ownerIn ? tileOf(owner) : GATHER;
      if (!goTile(bot, gather)) return true;
      const everyone = room.challengePlayers();
      if (bot === fix.pourer && everyone.every((p) => tileOf(p).x === gather.x && tileOf(p).y === gather.y) && !everyone.every((p) => room.cleansed?.has(p))) {
        room.pourPotion(bot);
        think(bot, "poured - corruption cleansed");
      }
      return true;
    }
    const job = fix.jobs.get(bot);
    if (job !== undefined && !room.done[job]) {
      if (fix.special === 0) {
        if (!goTile(bot, VENTS[job])) return true;
        room.pourPotion(bot);
        think(bot, `neutralised vent #${job + 1}`);
      } else {
        if (reach(tileOf(bot), ROOF_SKULLS[job]) > 1) {
          goTile(bot, ROOF_SKULLS[job]);
          return true;
        }
        room.repairRoof(bot, { getLocation: () => Shared.loc({ ...ROOFS[job], z: 0 }) });
        think(bot, `repaired roof support #${job + 1}`);
      }
      return true;
    }
  }
  // The baboons: kill order, then nearest, no more than two bots on one; each with the style it's weak to.
  const here = tileOf(bot);
  const on = new Map();
  for (const other of team.bots) {
    const target = other !== bot && other.getCombat().getTarget?.();
    if (target) on.set(target, (on.get(target) ?? 0) + 1);
  }
  const baboons = [...(room.baboons ?? [])].filter((b) => alive(b) && !b.isUntargetable?.() && b.__toaBaboon?.explodeTicks === 0);
  const others = baboons.filter((b) => b.__toaBaboon.kind !== "cursed");
  const pool = others.length ? others : baboons;
  pool.sort((a, b) => (PRIORITY[a.__toaBaboon.kind] ?? 3) - (PRIORITY[b.__toaBaboon.kind] ?? 3)
    || (on.get(a) ?? 0) - (on.get(b) ?? 0) || reach(tileOf(a), here) - reach(tileOf(b), here));
  const target = pool.find((b) => (on.get(b) ?? 0) < 2) ?? pool[0];
  if (!target) return true;
  const style = WEAK_TO[target.__toaBaboon.kind] ?? "range";
  wearFor(bot, style);
  pray(bot, ["PROTECT_FROM_MELEE", Gear.offensivePrayer(bot, style)]);
  if (bot.getCombat().getTarget?.() !== target) think(bot, `apmeken: ${target.__toaBaboon.kind} baboon - ${style === "range" ? (bot.__toaRole === "bowfa" ? "bowfa" : "ascension crossbows") : style === "mage" ? "shadow" : "fang"}`);
  attack(bot, target);
  return true;
}

/** Its set for `style`; for range the Ascension crossbows in hand (the bowfa bot keeps its bow). */
function wearFor(bot, style) {
  if (style !== "range" || bot.__toaRole === "bowfa") {
    Gear.wearStyle(bot, style);
    return;
  }
  // The range set without the Twisted bow, the crossbows in its place (or the set would put the bow back on each tick).
  Gear.wear(bot, [...Kits.setFor(bot.__toaRole, "range").filter((name) => name !== "TWISTED_BOW"), CROSSBOWS]);
  bot.__toaStyle = "range";
}

// ------------------------------------------------------------------ Ba-Ba

function sizeOf(npc) {
  return npc?.getSize?.() ?? 1;
}

/** Tiles beside a square (not diagonal) - where its cover counts (BaBa adjacentNoDiagonal). */
function besideSquare(x, y, size) {
  const tiles = [];
  for (let i = 0; i < size; i++) {
    tiles.push({ x: x + i, y: y - 1 }, { x: x + i, y: y + size }, { x: x - 1, y: y + i }, { x: x + size, y: y + i });
  }
  return tiles;
}

function underHer(baba, tile) {
  const a = tileOf(baba);
  const size = sizeOf(baba);
  return tile.x >= a.x && tile.x < a.x + size && tile.y >= a.y && tile.y < a.y + size;
}

/** Inside her slam's shadow (BaBa slam: a square out to length - 1, and the tips at length). */
function inSlam(room, tile) {
  const slam = room.state?.slam;
  if (!slam) return false;
  const length = room.settingsCache?.shaking || slam.fast ? 3 : 2;
  const dx = Math.abs(tile.x - slam.centre.getX());
  const dy = Math.abs(tile.y - slam.centre.getY());
  if (dx > length || dy > length) return false;
  if ((dx === length && dy !== 0) || (dy === length && dx !== 0)) return false;
  return true;
}

function rubbleFalling(room, tile) {
  if (!(room.rubbleTicks > 0)) return false;
  return (room.rockTiles ?? []).some((l) => l.getX() === tile.x && l.getY() === tile.y);
}

function babaUnsafe(room, tile) {
  return inSlam(room, tile) || rubbleFalling(room, tile) || underHer(room.baba, tile);
}

/** Cover from the rock: each bot to a tile beside debris, a closed sarcophagus or a baboon, within what each covers. */
function coverFor(team, room, bot) {
  const here = tileOf(bot);
  const claims = new Map();
  for (const other of team.bots) {
    if (other !== bot && other.__apmCover) claims.set(other.__apmCover.id, (claims.get(other.__apmCover.id) ?? 0) + 1);
  }
  const options = [];
  room.rubble?.forEach((rubble) => {
    if (!alive(rubble)) return;
    const l = tileOf(rubble);
    options.push({ id: `rubble${l.x},${l.y}`, room: Math.floor(rubble.getHitpoints() / COVER_COST.rubble), tiles: besideSquare(l.x, l.y, sizeOf(rubble)) });
  });
  room.sarcophagi?.forEach((s, i) => {
    if (s.open) return;
    options.push({ id: `sarco${i}`, room: Math.floor(s.health / COVER_COST.sarcophagus), tiles: besideSquare(SARCOPHAGI[i].x, SARCOPHAGI[i].y, 2) });
  });
  room.baboons?.forEach((baboon, i) => {
    if (!alive(baboon)) return;
    const l = tileOf(baboon);
    options.push({ id: `baboon${i}`, room: Math.floor(baboon.getHitpoints() / COVER_COST.baboon), tiles: besideSquare(l.x, l.y, 1) });
  });
  let best = null;
  let bestDistance = Infinity;
  for (const option of options) {
    if ((claims.get(option.id) ?? 0) >= option.room) continue;
    for (const tile of option.tiles) {
      if (!free(room, tile) || babaUnsafe(room, tile)) continue;
      const distance = reach(tile, here);
      if (distance < bestDistance) {
        best = { id: option.id, tile };
        bestDistance = distance;
      }
    }
  }
  return best;
}

/** The rolling stones: lanes at the wall, the boulder in its lane shot down. */
function boulders(team, room, bot) {
  Gear.wearStyle(bot, "range");
  pray(bot, ["PROTECT_FROM_MELEE", Gear.offensivePrayer(bot, "range")]);
  const index = Math.max(0, team.bots.indexOf(bot)) % LANES.length;
  const rolling = [...(room.boulders ?? [])].filter(alive);
  const laneOf = (y) => LANES.findIndex((top) => y >= top && y <= top + 2);
  // A boulder about to reach this lane's spot: a lane over without one near.
  const near = (lane) => rolling.some((b) => laneOf(tileOf(b).y) === lane && tileOf(b).x <= PIT_WALL_X + 3);
  let lane = bot.__apmLane ?? index;
  if (near(lane)) {
    const clear = [lane - 1, lane + 1, lane - 2, lane + 2].find((l) => l >= 0 && l < LANES.length && !near(l));
    if (clear !== undefined) lane = clear;
  }
  bot.__apmLane = lane;
  const spot = { x: PIT_WALL_X + 1, y: LANES[lane] + 1 };
  if (!at(bot, spot) && free(room, spot) && reach(tileOf(bot), spot) > 0) {
    if (near(laneOf(tileOf(bot).y)) || reach(tileOf(bot), spot) > 1) {
      goTile(bot, spot);
      return true;
    }
  }
  const mine = rolling.filter((b) => laneOf(tileOf(b).y) === lane).sort((a, b) => tileOf(a).x - tileOf(b).x)[0];
  const any = rolling.sort((a, b) => tileOf(a).x - tileOf(b).x)[0];
  const target = mine ?? any;
  if (target) attack(bot, target);
  return true;
}

function babaTick(team, room, bot) {
  const baba = room.baba;
  if (!alive(baba) || !room.state) return true;
  if (consume(team, bot)) return true;
  if ((room.state.script?.length ?? 0) > 0) return boulders(team, room, bot);
  bot.__apmLane = undefined;
  const bowfa = bot.__toaRole === "bowfa";
  const style = bowfa ? "range" : "melee";
  Gear.wearStyle(bot, style);
  pray(bot, ["PROTECT_FROM_MELEE", Gear.offensivePrayer(bot, style)]);
  const here = tileOf(bot);
  // Out of the slam, off falling rubble, out from under her.
  if (babaUnsafe(room, here)) {
    const safe = nearestTile(room, here, 4, (tile) => !babaUnsafe(room, tile));
    if (safe) {
      goTile(bot, safe);
      return true;
    }
  }
  // The rock: into cover before it lands.
  const state = room.state;
  const rockSoon = (state.rockThrow > 0 && state.rockThrow <= COVER_BEFORE) || state.rockImpact > 0;
  if (rockSoon) {
    const held = bot.__apmCover;
    const cover = held && !babaUnsafe(room, held.tile) ? held : coverFor(team, room, bot);
    if (cover) {
      if (bot.__apmCover?.id !== cover.id) think(bot, `ba-ba: into cover by ${cover.id}`);
      bot.__apmCover = cover;
      if (!at(bot, cover.tile)) {
        goTile(bot, cover.tile);
        return true;
      }
      // In cover: hitting her from here if she's in reach, else waiting.
      if (bowfa) attack(bot, baba);
      return true;
    }
  } else {
    bot.__apmCover = null;
  }
  attack(bot, baba);
  return true;
}

// ------------------------------------------------------------------ per tick

function teamTick(team, room) {
  if (!isPuzzle(room) && !isBaBa(room)) return;
  if (!room.isCompleted()) watchOwner(team, room);
  if (isPuzzle(room) && room.isStarted?.()) assignFixes(team, room);
}

function tick(team, room, bot) {
  if (!isPuzzle(room) && !isBaBa(room)) return false;
  if (room.isCompleted()) {
    if (bot.__apmKit && isPuzzle(room)) {
      const { ItemIdentifiers } = core;
      const inventory = bot.getInventory();
      // The crossbows back out (worn or carried), the bow back in hand, what was set aside back, the ruby bolts back.
      Gear.wearStyle(bot, Kits.ROLE_STYLE[bot.__toaRole] ?? "range");
      inventory.delete(ItemIdentifiers[CROSSBOWS], 28);
      for (const name of bot.__apmKit.aside) inventory.adds(ItemIdentifiers[name], 1);
      bot.setAttribute?.(QUIVER_ATTRIBUTE, bot.__apmKit.quiver);
      bot.__apmKit = null;
      inventory.refreshItems?.();
    }
    if (bot.__apmIn) {
      bot.__apmIn = false;
      bot.__apmCover = null;
      core.PrayerHandler.deactivatePrayers(bot);
      if (bot.getCombat().getTarget?.()) bot.getCombat().reset();
      think(bot, `${room.key} done`);
    }
    return false;
  }
  const state = watchOwner(team, room);
  if (!state.crossed) return false;
  if (bot.getHitpoints() <= 0 || room.raid.member(bot).ghost) return true;
  if (cross(team, room, bot, state.crossed)) return true;
  bot.__apmIn = true;
  if (!room.isStarted()) return true;
  return isPuzzle(room) ? puzzleTick(team, room, bot) : babaTick(team, room, bot);
}

module.exports = { init, tick, teamTick, isPuzzle, isBaBa };
