"use strict";

/**
 * Server custom (kofi, 2026-11-07): the Chambers of Xeric bots against the Great Olm (claude/cox-bots-plan.md, step 4),
 * as the pros play it (Wiki, Great Olm and Chambers of Xeric/Strategies; the We Do Raids advanced guide):
 *
 * - Hands: the mage (right) hand with Magic by everyone but one melee bot, who holds the melee (left) hand with melee -
 *   never into its clench (no damage, or in the last phase the infinity sign heals it). The mage hand down, everyone
 *   on the melee hand in melee. Last claw phase (the hands must fall within 34 ticks of each other or rise again): the
 *   melee hand kept above the mage hand, and once the mage hand falls everyone swaps to melee and finishes the melee hand.
 * - Head (the final stand): everyone Ranged on the head (the only style it takes in full - Wiki: 66% off the rest).
 * - Prayers: against the head's style as it switches (orbs: Magic, crystals: Missiles); a sphere coming at it, the
 *   sphere's colour (red Melee, green Missiles, purple Magic) - it's re-prayed after the launch saps it, before it lands.
 * - Dodging, every tick, by what the room shows: acid pools, a crystal burst's seedling under it, crystal bombs (4 tiles),
 *   lightning columns, falling crystals (the transitions' 3x3, and as the target: moving every 2 ticks), a fire wall's
 *   row (out of it, past the flames), acid drip and deep burn (moving to fresh tiles, away from the others), and onto a
 *   life siphon's safe tile in the final stand.
 */

const Shared = require("./Shared.ChambersOfXeric");
const Gear = require("../toa/Gear.TombsOfAmascut");

let core = null;
let note = () => {};

const PRAY = { melee: "PROTECT_FROM_MELEE", missiles: "PROTECT_FROM_MISSILES", magic: "PROTECT_FROM_MAGIC" };
const GFX = { LIGHTNING: 1356, SIPHON: 1363, TRANSITION_CRYSTAL: 1446 };
/** How long a sighting counts as a hazard (ticks): a lightning column, a falling crystal (lands 3 ticks on), a siphon. */
const HOLD = { LIGHTNING: 3, CRYSTAL: 4, SIPHON: 6, BOMB: 11 };
const BOMB_RADIUS = 3;
const DODGE_RADIUS = 5;
/** Last claw phase: the melee hand kept this much (a share of its health) above the mage hand. */
const HAND_LEAD = 0.1;
const STATUS_EVERY = 10;

/** The bots' sightings, by raid: lightning columns, falling crystals, siphon tiles, bombs. */
function hazardsOf(raid) {
  raid.__coxOlmHazards ??= { lightning: new Map(), crystals: new Map(), siphon: [], bombs: [] };
  return raid.__coxOlmHazards;
}

function init(pluginCore, log) {
  core = pluginCore;
  note = log;
  // What the chamber shows everyone (Shared.graphicAt): lightning, transition crystals' shadows, siphon shields.
  if (!Shared.__coxBotsGraphics) {
    Shared.__coxBotsGraphics = true;
    const graphicAt = Shared.graphicAt;
    Shared.graphicAt = function watched(viewers, id, location, options) {
      try {
        if (location && (id === GFX.LIGHTNING || id === GFX.SIPHON || id === GFX.TRANSITION_CRYSTAL)) {
          const raid = [...(viewers ?? [])].map((player) => require("./RaidState.ChambersOfXeric").raidOf(player)).find(Boolean);
          if (raid) {
            const hazards = hazardsOf(raid);
            const x = location.getX();
            const y = location.getY();
            if (id === GFX.LIGHTNING) hazards.lightning.set(x, raid.ticks + HOLD.LIGHTNING);
            else if (id === GFX.TRANSITION_CRYSTAL) hazards.crystals.set(`${x},${y}`, { x, y, until: raid.ticks + HOLD.CRYSTAL });
            else hazards.siphon.push({ x, y, until: raid.ticks + HOLD.SIPHON });
          }
        }
      } catch (error) {
        // a sighting missed - never the graphic
      }
      return graphicAt.apply(this, arguments);
    };
  }
}

/** The room's crystal bombs, where they land (its own randomTile picks, watched while it throws them). */
function watchRoom(room) {
  if (room.__coxBotsWatched) return;
  room.__coxBotsWatched = true;
  const throwBombs = room.crystalBombs;
  room.crystalBombs = function watchedBombs(...args) {
    const randomTile = this.randomTile;
    const picked = [];
    this.randomTile = (...tileArgs) => {
      const tile = randomTile.apply(this, tileArgs);
      if (tile) picked.push(tile);
      return tile;
    };
    try {
      return throwBombs.apply(this, args);
    } finally {
      this.randomTile = randomTile;
      const hazards = hazardsOf(this.raid);
      for (const tile of picked) hazards.bombs.push({ x: tile.getX(), y: tile.getY(), until: this.raid.ticks + HOLD.BOMB });
      if (picked.length) note(`  olm: crystal bombs at ${picked.map((tile) => `${tile.getX()},${tile.getY()}`).join(" ")}`);
    }
  };
}

/** What the Olm tells a bot: a sphere at it, chosen for the falling crystals, acid on it, burning. */
function watchBot(bot, team) {
  if (bot.__coxOlmEars) return;
  bot.__coxOlmEars = true;
  const sendMessage = bot.sendMessage;
  bot.sendMessage = function heard(text, ...rest) {
    try {
      const said = String(text ?? "");
      const now = team.raid.ticks;
      if (said.includes("sphere of aggression")) bot.__coxSphere = { prayer: "melee", until: now + 8 };
      else if (said.includes("sphere of accuracy")) bot.__coxSphere = { prayer: "missiles", until: now + 8 };
      else if (said.includes("sphere of magical power")) bot.__coxSphere = { prayer: "magic", until: now + 8 };
      else if (said.includes("chosen you as its target")) bot.__coxCrystalTarget = now + 25;
      else if (said.includes("smothered you in acid")) bot.__coxDripping = now + 21;
      else if (said.includes("burning overwhelming power")) bot.__coxBurning = now + 42;
    } catch (error) {
      // never in the way of the message
    }
    return sendMessage.call(this, text, ...rest);
  };
}

const alive = (npc) => !!npc && npc.isRegistered?.() && npc.getHitpoints() > 0 && !npc.__coxDown;
const share = (npc) => npc.getHitpoints() / Math.max(1, npc.getMaxHitpoints());

function pray(bot, names) {
  const { PrayerHandler, Skill } = core;
  if (bot.getSkillManager().getCurrentLevel(Skill.PRAYER) <= 0) return;
  for (const name of names) {
    const prayer = PrayerHandler[name];
    if (prayer != null && !PrayerHandler.isActivated(bot, prayer)) PrayerHandler.activatePrayerPrayerId(bot, prayer);
  }
}

// ------------------------------------------------------------------ the hands and the head

/**
 * Its target and style: the head in Ranged in the final stand; else the hands - the melee hand held by one melee bot
 * (never into its clench, kept above the mage hand in the last phase), everyone else Magic on the mage hand; with the
 * mage hand down, everyone melee on the melee hand.
 */
function targetFor(team, room, bot) {
  if (room.finalStand()) return alive(room.head) ? { npc: room.head, style: "range", what: "the head" } : null;
  const left = room.leftClaw;
  const right = room.rightClaw;
  const leftUp = alive(left);
  const rightUp = alive(right);
  const living = team.bots.filter((other) => other.isRegistered?.());
  const holder = living.find((other) => other.__coxRole === "mdps") ?? null;
  const clenched = leftUp && left.__coxClenched === true;
  if (rightUp) {
    let holdMelee = bot === holder && leftUp && !clenched;
    // The last claw phase: the melee hand never ahead of the mage hand (they must fall together - the mage hand first).
    if (holdMelee && room.isLastPhase() && share(left) - HAND_LEAD <= share(right)) holdMelee = false;
    if (holdMelee) return { npc: left, style: "melee", what: "the melee hand" };
    return { npc: right, style: "mage", what: "the mage hand" };
  }
  if (leftUp && !clenched) return { npc: left, style: "melee", what: "the melee hand" };
  return null;
}

// ------------------------------------------------------------------ dodging

function dangerAt(team, room, bot, x, y) {
  const raid = room.raid;
  const now = raid.ticks;
  const key = `${x},${y}`;
  const hazards = hazardsOf(raid);
  if (room.pools.has(key)) return "acid";
  if (room.clusters?.has(key)) return "crystal burst";
  if ((hazards.lightning.get(x) ?? -1) >= now) return "lightning";
  for (const crystal of hazards.crystals.values()) {
    if (crystal.until >= now && Math.max(Math.abs(crystal.x - x), Math.abs(crystal.y - y)) <= 1) return "falling crystal";
  }
  for (const bomb of hazards.bombs) {
    if (bomb.until >= now && Math.max(Math.abs(bomb.x - x), Math.abs(bomb.y - y)) <= BOMB_RADIUS) return "crystal bomb";
  }
  // A fire wall: the row between its two lines of flame (and the flames).
  const fires = [...room.npcs].filter((npc) => npc.__coxFireWall && npc.isRegistered?.());
  if (fires.length) {
    const rows = new Set(fires.map((fire) => fire.getLocation().getY()));
    const xs = fires.map((fire) => fire.getLocation().getX());
    const inX = x >= Math.min(...xs) && x <= Math.max(...xs);
    if (inX && (rows.has(y) || (rows.has(y + 1) && rows.has(y - 1)))) return "fire wall";
  }
  // Burning, or near one who is: apart (it spreads to those beside).
  const others = [...raid.players].filter((other) => other !== bot && room.inChamber(other.getLocation()));
  const burning = (bot.__coxBurning ?? 0) > now;
  for (const other of others) {
    const near = Math.max(Math.abs(other.getLocation().getX() - x), Math.abs(other.getLocation().getY() - y)) <= 1;
    if (near && (burning || (other.__coxBurning ?? 0) > now)) return "deep burn";
  }
  return null;
}

/** Must it move now? Its tile's dangerous, or it's the falling crystals' target (every 2 ticks) or dripping acid. */
function mustMove(team, room, bot) {
  const here = bot.getLocation();
  const now = room.raid.ticks;
  const danger = dangerAt(team, room, bot, here.getX(), here.getY());
  if (danger) return danger;
  if ((bot.__coxCrystalTarget ?? 0) > now && now - (bot.__coxMovedAt ?? -10) >= 2) return "falling crystals on me";
  if ((bot.__coxDripping ?? 0) > now && now - (bot.__coxMovedAt ?? -10) >= 2) return "acid drip";
  return null;
}

/** The head attacks within the next 2 ticks (its attackWait), and isn't turning between sides. */
function headSoon(room) {
  return !room.transitioning && !!room.head?.isRegistered?.() && (room.attackWait ?? 99) <= 2;
}

function inFacedZone(room, tile) {
  try {
    return room.inZone(tile, room.direction);
  } catch (error) {
    return false;
  }
}

/** The open, safe tiles beside a claw's footprint (where melee reaches it). */
function meleeSpots(team, room, bot, npc) {
  const { Location, RegionManager } = core;
  const base = npc.getLocation();
  const size = npc.getSize?.() ?? 1;
  const z = bot.getLocation().getZ();
  const tiles = [];
  for (let i = 0; i < size; i++) {
    tiles.push([base.getX() + i, base.getY() - 1], [base.getX() + i, base.getY() + size], [base.getX() - 1, base.getY() + i], [base.getX() + size, base.getY() + i]);
  }
  return tiles.map(([x, y]) => new Location(x, y, z))
    .filter((tile) => room.inChamber(tile) && !RegionManager.blocked(tile, room.map) && !dangerAt(team, room, bot, tile.getX(), tile.getY()));
}

/** The nearest safe open tile in the chamber (off the tile it's on), nearer its target when it can; `ok` narrows it. */
function safeTile(team, room, bot, target, ok = null) {
  const here = bot.getLocation();
  const { Location, RegionManager } = core;
  let best = null;
  let bestScore = Infinity;
  for (let dx = -DODGE_RADIUS; dx <= DODGE_RADIUS; dx++) {
    for (let dy = -DODGE_RADIUS; dy <= DODGE_RADIUS; dy++) {
      if (!dx && !dy) continue;
      const x = here.getX() + dx;
      const y = here.getY() + dy;
      const tile = new Location(x, y, here.getZ());
      if (!room.inChamber(tile) || RegionManager.blocked(tile, room.map)) continue;
      if (dangerAt(team, room, bot, x, y)) continue;
      if (ok && !ok(tile)) continue;
      let score = Math.max(Math.abs(dx), Math.abs(dy)) * 10;
      if (target) score += target.getLocation().getDistance(tile);
      if (score < bestScore) {
        best = tile;
        bestScore = score;
      }
    }
  }
  return best;
}

function walkTo(bot, tile) {
  const key = `${tile.getX()},${tile.getY()}`;
  if (bot.__coxOlmWalk === key && bot.getMovementQueue().isMovings?.()) return;
  bot.__coxOlmWalk = key;
  bot.setRunning(true);
  core.PathFinder.calculateWalkRoute(bot, tile.getX(), tile.getY());
}

// ------------------------------------------------------------------ a bot's tick

function tick(team, room, bot) {
  if (!room || room.key !== "OLM") return false;
  if (room.dead || room.raid.completed) return false;
  watchRoom(room);
  watchBot(bot, team);
  const owner = team.owner;
  const inside = room.inChamber(bot.getLocation());
  // Past the barrier with its owner (the barrier's one way: through with them).
  if (!inside) {
    if (room.inChamber(owner.getLocation())) {
      bot.moveTo(owner.getLocation().clone());
      note(`  ${bot.getUsername()}: into the olm's chamber with ${owner.getUsername()}`);
      return true;
    }
    return false;
  }
  const now = room.raid.ticks;
  const plan = targetFor(team, room, bot);
  // Prayers: a sphere's colour while one's on its way to it; else against the head's style.
  if (alive(room.head) || room.leftClaw || room.rightClaw) {
    const sphere = (bot.__coxSphere?.until ?? 0) > now ? bot.__coxSphere.prayer : null;
    const prayers = [PRAY[sphere ?? (room.ranging ? "missiles" : "magic")]];
    if (plan) prayers.push(Gear.offensivePrayer(bot, plan.style));
    pray(bot, prayers);
  }
  // The final stand's life siphon: onto one of its two safe tiles.
  const hazards = hazardsOf(room.raid);
  const siphon = hazards.siphon.filter((tile) => tile.until >= now);
  if (siphon.length) {
    const here = bot.getLocation();
    const spot = siphon.sort((a, b) => Math.max(Math.abs(a.x - here.getX()), Math.abs(a.y - here.getY()))
      - Math.max(Math.abs(b.x - here.getX()), Math.abs(b.y - here.getY())))[0];
    if (here.getX() !== spot.x || here.getY() !== spot.y) {
      walkTo(bot, new core.Location(spot.x, spot.y, here.getZ()));
      if (bot.__coxSiphonNoted !== spot.until) {
        bot.__coxSiphonNoted = spot.until;
        note(`  ${bot.getUsername()}: olm - life siphon, onto the shield at ${spot.x},${spot.y}`);
      }
    }
    return true;
  }
  // Out of harm's way first.
  const reason = mustMove(team, room, bot);
  if (reason) {
    const tile = safeTile(team, room, bot, plan?.npc ?? null);
    if (tile) {
      walkTo(bot, tile);
      bot.__coxMovedAt = now;
      if (bot.__coxDodged !== `${reason}@${now}`) {
        bot.__coxDodged = `${reason}@${now}`;
        note(`  ${bot.getUsername()}: olm - dodging (${reason}) to ${tile.getX()},${tile.getY()}`);
      }
      return true;
    }
  }
  if (!plan) {
    if (bot.getCombat().getTarget?.()) bot.getCombat().reset();
    // Nothing to hit: still out of the head's way.
    const away = headSoon(room) && inFacedZone(room, bot.getLocation()) ? safeTile(team, room, bot, null, (tile) => !inFacedZone(room, tile)) : null;
    if (away) walkTo(bot, away);
    return true;
  }
  Gear.wearStyle(bot, plan.style);
  const here = bot.getLocation();
  if (plan.style === "melee") {
    // Melee: its own clear tile beside the claw (kofi 22:42: they'd walk onto the acid to reach it) - out of the head's
    // zone when one is, and only attacking from there; none clear, it waits off the danger.
    const spots = meleeSpots(team, room, bot, plan.npc);
    const outOfHead = spots.filter((tile) => !inFacedZone(room, tile));
    const choices = headSoon(room) && outOfHead.length ? outOfHead : spots;
    const standing = choices.find((tile) => tile.getX() === here.getX() && tile.getY() === here.getY());
    if (!standing) {
      if (bot.getCombat().getTarget?.()) bot.getCombat().reset();
      const spot = choices.sort((a, b) => a.getDistance(here) - b.getDistance(here))[0];
      if (spot) walkTo(bot, spot);
      return true;
    }
  } else if (headSoon(room) && inFacedZone(room, here)) {
    // Ranged and Magic: out of the zone the head faces before it attacks (it only attacks that zone - Olm.standard,
    // the spheres - and turns, skipping the attack, when it's empty).
    const away = safeTile(team, room, bot, plan.npc, (tile) => !inFacedZone(room, tile));
    if (away) {
      walkTo(bot, away);
      if (bot.__coxHeadNoted !== now) {
        bot.__coxHeadNoted = now;
        note(`  ${bot.getUsername()}: olm - out of the head's zone before it attacks, to ${away.getX()},${away.getY()}`);
      }
      return true;
    }
  }
  if (bot.getCombat().getTarget?.() !== plan.npc) bot.getCombat().attack(plan.npc);
  if (team.tick % STATUS_EVERY === 0) {
    note(`  olm ${bot.getUsername()}: ${plan.style} on ${plan.what} (${plan.npc.getHitpoints()}/${plan.npc.getMaxHitpoints()}), `
      + `phase ${room.phase}/${room.totalPhases}, praying ${room.ranging ? "missiles" : "magic"}, hp ${bot.getHitpoints()}`);
  }
  return true;
}

module.exports = { init, tick, targetFor };
