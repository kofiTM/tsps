"use strict";

/**
 * Server custom (kofi, 2026-11-12): PvP bots at a spot with a bank (bot-sites.json: the site's
 * `pvp.bank`, e.g. "edgeville", and `pvp.banks.<key>` for where it is) restock the way players
 * do - they go and use the bank - instead of their gear and supplies appearing on them:
 *
 *   - after a kill (BotLooting marks the winner `loadoutPending`), once the loot's picked up;
 *   - after a death: they respawn at the bank (Registry's respawn resolver, `respawnTileFor`);
 *   - out of food: the retreat teleports them to the bank (PvpDefensiveActionNode);
 *   - running low on food (fewer than `minFood`) between fights.
 *
 * The trip: in the Wilderness, the bank's teleport (`teleport`: Edgeville's is the amulet of glory's
 * landing, 3087,3496, up to level 30); teleblocked, deeper, or already out, it walks (across the
 * ditch: the brain's DitchCrossing does that). Then to a free tile in front of a bank booth, face the booth for `bankSeconds`, gear up there
 * (applyGeneratedPvpLoadout with `atBank`), then walk back to their spot. A fight on the way
 * pauses the trip; it carries on after. After `timeoutSeconds` the bot is geared where it is,
 * so a trip that can't finish never leaves a bot naked.
 *
 * Every other regear (a fight starting, the watchdogs) is skipped for these bots while they
 * have a weapon on (PvpLoadoutPolicy), so the bank is the only place they restock.
 * Log: logs/pvp-bank-trips.log (PVP_BANK_LOG=0 turns it off).
 */
const fs = require("fs");
const path = require("path");
const SRC = "../../../../src/main/typescript/elvarg";
const { Location } = require(`${SRC}/game/model/Location`);
const { MapObjects } = require(`${SRC}/game/entity/impl/object/MapObjects`);
const { RegionManager } = require(`${SRC}/game/collision/RegionManager`);
const { World } = require(`${SRC}/game/World`);
const { Wilderness } = require(`${SRC}/game/content/wilderness/Wilderness`);
const { TeleportHandler } = require(`${SRC}/game/model/teleportation/TeleportHandler`);
const { TeleportType } = require(`${SRC}/game/model/teleportation/TeleportType`);
const { isUsableBankBooth } = require("../../lib/BankBooths.PlayerBots");
const { requestMovement, clearMovementRequest, peekMovementRequest } = require("../../behaviours/navigation/Navigation.PlayerBots");
const { getWildernessHotspot, hotspotContainsLocation, PVP_BANKS } = require("../../behaviours/pvp/WildernessHotspotRegistry.PlayerBots");
const Food = require("../../../items/Food.plugin");

const REASON = "pvp_bank_trip";
const LOOT_WALK_REASON = "loot_kill";
const FIXED_LOADOUT_ATTRIBUTE = "player-bots:fixed-loadout";
const HOLD_PVP_ATTRIBUTE = "player-bots:hold-pvp";
const RECRUIT_OWNER_ATTRIBUTE = "bot-recruit-owner-username";
/** How often a walk is asked for again while the bot isn't moving. */
const REWALK_MS = 1800;

const DEFAULTS = Object.freeze({
  enabled: true,
  boothRadius: 8,
  startDelaySeconds: [2, 5],
  bankSeconds: [3, 7],
  timeoutSeconds: 120,
  minFood: 3,
});

const banks = new Map();

function randomInt(min, max) {
  return Math.floor(min + Math.random() * (max - min + 1));
}

function between(range, fallback) {
  const [min, max] = Array.isArray(range) ? range : fallback;
  return randomInt(Number(min), Number(max ?? min));
}

/** The name a log line uses: the one seen in game, and the account's if it differs. */
function who(player) {
  const shown = player.getDisplayName?.();
  const name = player.getUsername?.();
  return shown && shown !== name ? `${shown} [${name}]` : name;
}

function note(text) {
  if (process.env.PVP_BANK_LOG === "0") return;
  fs.appendFile(path.join(process.cwd(), "logs", "pvp-bank-trips.log"), `${new Date().toISOString()} ${text}\n`, () => {});
}

/** The bank settings for `key` (bot-sites.json pvp.banks), defaults filled in, or null. */
function bankConfig(key) {
  const raw = key ? PVP_BANKS[key] : null;
  if (!raw || !Number.isFinite(raw.x) || !Number.isFinite(raw.y)) return null;
  const config = { ...DEFAULTS, ...raw, z: raw.z ?? 0 };
  return config.enabled === false ? null : config;
}

/** The bank a bot at this state's spot uses, or null. */
function bankKeyOf(state) {
  const hotspot = state?.pvp?.hotspotId ? getWildernessHotspot(state.pvp.hotspotId) : null;
  return hotspot?.bank ?? null;
}

/** Whether this bot restocks at a bank (and nowhere else). */
function usesBankTrips(player, state) {
  if (!player || player.isPlayerBot?.() !== true || !state?.pvp) return false;
  if (player.getAttribute?.(FIXED_LOADOUT_ATTRIBUTE) === true) return false;
  if (player.getAttribute?.(RECRUIT_OWNER_ATTRIBUTE)) return false;
  if (player.getPrivateArea?.() != null) return false;
  return bankConfig(bankKeyOf(state)) != null;
}

/**
 * The bank's booths and the free tiles in front of them, found on the live map once (the
 * bankers' tiles behind the counter left out).
 */
function bankFor(key) {
  if (banks.has(key)) return banks.get(key);
  const config = bankConfig(key);
  if (!config) return null;
  const { x: cx, y: cy, z } = config;
  const radius = Math.max(1, Math.floor(config.boothRadius));
  try {
    RegionManager.loadMapFiles(cx, cy);
  } catch {
    // The map loads with the region on its own.
  }
  const booths = [];
  for (let x = cx - radius; x <= cx + radius; x++) {
    for (let y = cy - radius; y <= cy + radius; y++) {
      const objects = MapObjects.mapObjects?.get?.(MapObjects.getHash(x, y, z)) ?? [];
      for (const object of objects) {
        const loc = object?.getLocation?.();
        if (loc && loc.getX() === x && loc.getY() === y && loc.getZ() === z && isUsableBankBooth(object.getId())) {
          booths.push({ x, y, z });
          break;
        }
      }
    }
  }
  const npcTiles = new Set();
  try {
    for (const npc of World.getNpcsNear(new Location(cx, cy, z), radius + 2)) {
      const at = npc.getLocation();
      npcTiles.add(`${at.getX()},${at.getY()}`);
    }
  } catch {
    // No npcs yet: the counter blocks the bankers' side anyway.
  }
  const boothTiles = new Set(booths.map((booth) => `${booth.x},${booth.y}`));
  const spots = [];
  for (const booth of booths) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const tile = { x: booth.x + dx, y: booth.y + dy, z, booth };
      const key2 = `${tile.x},${tile.y}`;
      if (boothTiles.has(key2) || npcTiles.has(key2)) continue;
      let blocked = true;
      try {
        blocked = RegionManager.blocked(new Location(tile.x, tile.y, z), null) === true;
      } catch {
        blocked = true;
      }
      if (!blocked && !spots.some((spot) => spot.x === tile.x && spot.y === tile.y)) spots.push(tile);
    }
  }
  const bank = { key, config, booths, spots };
  // Only kept once found: a map that wasn't loaded yet is looked at again next time.
  if (spots.length > 0) {
    banks.set(key, bank);
    note(`[${key}] ${booths.length} booths, ${spots.length} spots in front: ${spots.map((s) => `${s.x},${s.y}`).join(" ")}`);
  }
  return bank;
}

/** A spot in front of a booth with nobody on it (or any spot, when all are taken). */
function pickSpot(bank, player) {
  if (!bank?.spots?.length) return null;
  const taken = new Set();
  for (const other of World.getPlayers()) {
    if (!other || other === player) continue;
    const at = other.getLocation?.();
    if (at && at.getZ() === bank.config.z) taken.add(`${at.getX()},${at.getY()}`);
    const trip = other.__pvpBankSpot;
    if (trip) taken.add(`${trip.x},${trip.y}`);
  }
  const free = bank.spots.filter((spot) => !taken.has(`${spot.x},${spot.y}`));
  const list = free.length > 0 ? free : bank.spots;
  return list[Math.floor(Math.random() * list.length)];
}

/**
 * Where a bot of this spot comes back to life (kofi): in Edgeville outside the bank - a free tile
 * within `respawn.radius` of `respawn` (default: the teleport's landing) - then it walks in to
 * bank. Null for a spot without a bank (it respawns at its spot).
 */
function respawnTileFor(hotspotId) {
  const key = getWildernessHotspot(hotspotId)?.bank ?? null;
  const config = key ? bankConfig(key) : null;
  if (!config) return null;
  const at = config.respawn ?? config.teleport;
  if (!at || !Number.isFinite(at.x) || !Number.isFinite(at.y)) return null;
  const z = at.z ?? 0;
  const radius = Math.max(0, Math.floor(Number(at.radius ?? 2)));
  for (let attempt = 0; attempt < 20; attempt++) {
    const x = at.x + randomInt(-radius, radius);
    const y = at.y + randomInt(-radius, radius);
    let blocked = true;
    try {
      blocked = RegionManager.blocked(new Location(x, y, z), null) === true;
    } catch {
      blocked = true;
    }
    if (!blocked) return new Location(x, y, z);
  }
  return new Location(at.x, at.y, z);
}

/** The bank's teleport landing (Edgeville: the glory's), or null. */
function teleportTileOf(config) {
  const tele = config?.teleport;
  if (!tele || !Number.isFinite(tele.x) || !Number.isFinite(tele.y)) return null;
  return new Location(tele.x, tele.y, tele.z ?? 0);
}

/** Where a retreating bot teleports to: its bank's teleport (or in front of a booth), or null. */
function retreatTileFor(player, state) {
  if (!usesBankTrips(player, state)) return null;
  const config = bankConfig(bankKeyOf(state));
  const landing = teleportTileOf(config);
  if (landing) return landing;
  const spot = pickSpot(bankFor(bankKeyOf(state)), player);
  return spot ? new Location(spot.x, spot.y, spot.z) : null;
}

/**
 * In the Wilderness (not too deep, not teleblocked), the bank's teleport instead of the walk.
 * True when it's cast.
 */
function teleportToBank(player, config) {
  const landing = teleportTileOf(config);
  if (!landing || !Wilderness.isIn(player)) return false;
  const level = Number(player.getWildernessLevel?.() ?? 0);
  if (level > Number(config.teleport.maxWildernessLevel ?? 30)) return false;
  if (!player.getCombat?.()?.getTeleblockTimer?.()?.finished?.()) return false;
  if (!TeleportHandler.checkReqs(player, landing, Number(config.teleport.maxWildernessLevel ?? 30))) {
    note(`${who(player)}: can't teleport (level ${level}, busy ${player.busy?.() === true})`);
    return false;
  }
  clearMovementRequest(player);
  TeleportHandler.teleport(player, landing, TeleportType.NORMAL, false);
  return true;
}

function foodCount(player) {
  return (player.getInventory?.()?.getItems?.() ?? []).filter((item) => Food.isFoodItem(item?.getId?.())).length;
}

function inCombat(player) {
  const combat = player.getCombat?.();
  return !!(combat?.getTarget?.() || combat?.getAttacker?.() || player.getCombatFollowing?.());
}

function needsRestock(player, state, config, needsLoadoutRestore) {
  if (state.pvp.loadoutPending === true || needsLoadoutRestore(player)) return "restock";
  if (foodCount(player) < Number(config.minFood ?? 0)) return "low_food";
  return null;
}

function end(player, state) {
  state.pvp.bankTrip = null;
  player.__pvpBankSpot = null;
  if (peekMovementRequest(player)?.reason === REASON) clearMovementRequest(player);
}

/** Back to a free tile of its spot (the PvP wander keeps it there after). */
function walkBack(player, state, nowMs) {
  const hotspot = getWildernessHotspot(state.pvp.hotspotId);
  const area = hotspot?.area;
  if (!area) return;
  for (let attempt = 0; attempt < 20; attempt++) {
    const x = randomInt(area.minX, area.maxX);
    const y = randomInt(area.minY, area.maxY);
    let blocked = true;
    try {
      blocked = RegionManager.blocked(new Location(x, y, area.z ?? 0), null) === true;
    } catch {
      blocked = true;
    }
    if (blocked) continue;
    requestMovement(player, x, y, { z: area.z ?? 0, state, nowMs, reason: "pvp_bank_return" });
    return;
  }
}

function restock(player, state, nowMs, api, applyGeneratedPvpLoadout, needsLoadoutRestore) {
  state.pvp.loadoutPending = true;
  const applied = applyGeneratedPvpLoadout(player, state, { api, atBank: true });
  if (!applied) return false;
  state.virtualFoodChargesRemaining = null;
  state.pvp.loadoutPending = false;
  return !needsLoadoutRestore(player);
}

/**
 * One tick of the bot's bank trip. True while the trip has the turn (the PvP action waits);
 * false when there's no trip, or it's paused for a fight.
 */
function tick({ player, state, nowMs = Date.now(), api }) {
  if (!player || !state?.pvp) return false;
  const { applyGeneratedPvpLoadout, needsLoadoutRestore } = require("../../behaviours/policies/PvpLoadoutPolicy.PlayerBots");
  if ((player.getHitpoints?.() ?? 0) <= 0 || player.isDyingReturn?.() === true) {
    if (state.pvp.bankTrip) end(player, state);
    return false;
  }
  if (!usesBankTrips(player, state)) {
    if (state.pvp.bankTrip) end(player, state);
    return false;
  }
  if (state.pvp.retreat || player.getAttribute?.(HOLD_PVP_ATTRIBUTE) === true) return false;
  if (player.isTeleportingReturn?.() || player.getForceMovement?.() != null) return !!state.pvp.bankTrip;
  // A fight comes first; the trip carries on after it.
  if (inCombat(player)) return false;

  const key = bankKeyOf(state);
  const bank = bankFor(key);
  const config = bank?.config ?? bankConfig(key);
  let trip = state.pvp.bankTrip;
  if (!trip) {
    const why = needsRestock(player, state, config, needsLoadoutRestore);
    if (!why) return false;
    // A walk back out (or the wander's) queued before the trip is dropped.
    if (peekMovementRequest(player)?.reason !== LOOT_WALK_REASON) clearMovementRequest(player);
    trip = state.pvp.bankTrip = {
      phase: "wait",
      why,
      startedAt: nowMs,
      walkAt: nowMs + between(config.startDelaySeconds, DEFAULTS.startDelaySeconds) * 1000,
      lastWalkAt: 0,
      spot: null,
      until: 0,
    };
  }

  // A trip that can't finish (no booths found, no way there) still ends with the bot geared.
  if (nowMs - trip.startedAt > Number(config.timeoutSeconds ?? DEFAULTS.timeoutSeconds) * 1000) {
    const done = restock(player, state, nowMs, api, applyGeneratedPvpLoadout, needsLoadoutRestore);
    note(`${who(player)} (${state.pvp.hotspotId}): trip timed out in phase ${trip.phase}, geared where it stood (${done ? "ok" : "failed"})`);
    end(player, state);
    if (done) walkBack(player, state, nowMs);
    return false;
  }

  if (trip.phase === "wait") {
    // Its kill's loot first (BotLooting walks it onto the drop, from its own task). It stays put
    // meanwhile: handing the turn back let the PvP wander walk it off to its spot over the ditch and
    // straight back again (kofi: "went to the ditch with nothing, jumped over it, jumped back").
    if (nowMs < trip.walkAt || peekMovementRequest(player)?.reason === LOOT_WALK_REASON) return true;
    trip.spot = pickSpot(bank, player);
    if (!trip.spot) return false; // no booths found yet: the timeout gears it up
    player.__pvpBankSpot = trip.spot;
    trip.phase = "walk";
    const from = player.getLocation();
    note(`${who(player)} (${state.pvp.hotspotId}): to the bank (${trip.why}) from ${from.getX()},${from.getY()} (wild ${Wilderness.isIn(player) ? player.getWildernessLevel?.() : "no"}) -> ${trip.spot.x},${trip.spot.y}, waited ${Math.round((nowMs - trip.startedAt) / 1000)}s`);
  }

  if (trip.phase === "walk") {
    const at = player.getLocation();
    const there = at.getZ() === trip.spot.z &&
      Math.abs(at.getX() - trip.spot.booth.x) + Math.abs(at.getY() - trip.spot.booth.y) === 1;
    if (there) {
      clearMovementRequest(player);
      player.getMovementQueue?.().reset?.();
      player.setPositionToFace?.(new Location(trip.spot.booth.x, trip.spot.booth.y, trip.spot.z));
      trip.phase = "bank";
      trip.until = nowMs + between(config.bankSeconds, DEFAULTS.bankSeconds) * 1000;
      note(`${who(player)} (${state.pvp.hotspotId}): at the booth after ${Math.round((nowMs - trip.startedAt) / 1000)}s`);
      return true;
    }
    // Still in the Wilderness: the teleport, not the run (kofi). Tried again after a fight on the way.
    if (teleportToBank(player, config)) {
      trip.teleports = (trip.teleports ?? 0) + 1;
      note(`${who(player)} (${state.pvp.hotspotId}): teleports to the bank`);
      return true;
    }
    const moving = (player.getMovementQueue?.()?.size?.() ?? 0) > 0;
    if (!moving && nowMs - trip.lastWalkAt >= REWALK_MS) {
      trip.lastWalkAt = nowMs;
      player.setRunning?.(player.getRunEnergy?.() > 0);
      requestMovement(player, trip.spot.x, trip.spot.y, { z: trip.spot.z, state, nowMs, reason: REASON });
    }
    return true;
  }

  if (trip.phase === "bank") {
    player.setPositionToFace?.(new Location(trip.spot.booth.x, trip.spot.booth.y, trip.spot.z));
    if (nowMs < trip.until) return true;
    const done = restock(player, state, nowMs, api, applyGeneratedPvpLoadout, needsLoadoutRestore);
    note(`${who(player)} (${state.pvp.hotspotId}): banked in ${Math.round((nowMs - trip.startedAt) / 1000)}s (${done ? "restocked" : "regear failed"}), back out`);
    end(player, state);
    if (done) walkBack(player, state, nowMs);
    return done;
  }

  end(player, state);
  return false;
}

module.exports = { tick, usesBankTrips, respawnTileFor, retreatTileFor, bankFor, _test: { bankConfig, needsRestock, foodCount, setBank: (key, bank) => banks.set(key, { key, config: bankConfig(key), ...bank }) } };
