"use strict";

/**
 * Slayer task teleport (server custom, kofi, 2026-11-23): a teleport tablet (custom item 50448,
 * custom-items.json, the house tablet's look) whose Break takes you to your current Slayer task's
 * monsters. Works for players and bots alike; progressive bots on a Slayer task break one after
 * banking (Slayer.PlayerBots.js), Zezima starts with 10,000. Not sold anywhere yet.
 *
 * Where it goes: the live NPCs the Slayer plugin counts for the task (Data.npcCountsFor), grouped
 * by area; the biggest group wins, inside the task's Konar area when it has one. Never into the
 * Wilderness (above or below ground), an instance or a private area. The landing is a free tile
 * next to one of the group's monsters. Boss tasks and tasks with no such monsters in the world:
 * "nowhere to take you", the tablet is kept.
 *
 * The spot is cached per task for CACHE_MS (monsters wander, the groups don't move).
 *
 * Server custom (kofi, 2026-11-23, from Luka's tsps bot framework): groups standing at one of the task's Wiki
 * locations (0-tsps-autoskill/data/slayer-task-locations.json, its slayer-locations.js) win over any other, so
 * the tablet goes where the Wiki says the task is done (and names the place), not to a stray spawn.
 */

const path = require("path");

const ITEM_ID = 50448;
const ITEM_NAME = "Slayer task teleport";
const GROUP_TILES = 12;
const CACHE_MS = 10 * 60 * 1000;

let api = null;
let core = null;
let Tasks = null;
let Data = null;
const cache = new Map(); // taskId:area -> { at, spot }
// The Wiki's task locations (Luka's framework, in 0-tsps-autoskill); null when that plugin is gone.
let wikiLocations;
function wiki() {
  if (wikiLocations !== undefined) return wikiLocations;
  try {
    wikiLocations = require(path.join(__dirname, "..", "0-tsps-autoskill", "autoskill", "slayer-locations")).slayerLocations;
  } catch {
    wikiLocations = null;
  }
  return wikiLocations;
}
/** The Wiki location (with its name) this spawn stands at for the task, or null. */
function wikiSpotFor(task, x, y, z) {
  const table = wiki();
  if (!table) return null;
  const label = { name: task.task?.name || task.task?.displayName || "", bossId: task.bossId ?? null };
  try {
    return table.spot(label, { x, y, z }) ?? null;
  } catch {
    return null;
  }
}

function loadSlayer() {
  if (Tasks && Data) return true;
  try {
    Tasks = require(path.join(__dirname, "..", "skills", "slayer", "Tasks.Slayer"));
    Data = require(path.join(__dirname, "..", "skills", "slayer", "Data.Slayer"));
  } catch {
    Tasks = null;
    Data = null;
  }
  return !!(Tasks?.current && Data?.npcCountsFor);
}

function inWilderness(x, y) {
  if (x >= 2944 && x <= 3392 && y >= 3520 && y <= 3967) return true;
  if (x >= 2944 && x <= 3392 && y >= 9920 && y <= 10431) return true;
  return false;
}

/** Your current task (Tasks.current) or null. */
function taskOf(player) {
  if (!loadSlayer()) return null;
  try {
    return Tasks.current(player);
  } catch {
    return null;
  }
}

/**
 * Where the task's monsters are: { x, y, z, count, name } (a free tile next to one of the biggest
 * group), or null. `accept(x, y, z)` may narrow it further (a bot's area limit).
 */
function destinationFor(player, accept = null) {
  const task = taskOf(player);
  if (!task || !task.taskId || task.bossId) return null;
  const key = `${task.taskId}:${task.area?.id ?? 0}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_MS && (!accept || !cached.spot || accept(cached.spot.x, cached.spot.y, cached.spot.z))) {
    return cached.spot;
  }
  const found = [];
  for (const npc of core.World.getNpcs?.() ?? []) {
    if (!npc || npc.isRegistered?.() === false || npc.getPrivateArea?.()) continue;
    const definition = npc.getCurrentDefinition?.() ?? npc.getDefinition?.();
    if (!Data.npcCountsFor(task.taskId, npc.getId?.(), definition?.getName?.())) continue;
    const at = npc.getSpawnPosition?.() ?? npc.getLocation?.();
    if (!at) continue;
    const x = at.getX();
    const y = at.getY();
    const z = at.getZ();
    // Instances live far out (x or y past 6400 on another plane, or the instance range); the Wilderness never.
    if (inWilderness(x, y) || x >= 6400 || (accept && !accept(x, y, z))) continue;
    if (task.area && Data.inArea && !Data.inArea(task.area, at)) continue;
    const place = wikiSpotFor(task, x, y, z);
    found.push({ npc, x, y, z, name: definition?.getName?.() ?? "monster", place: place?.name ?? null });
  }
  // Server custom (kofi, 2026-11-23): only groups at a Wiki task location when there are any.
  const atWiki = found.filter((one) => one.place);
  const pool = atWiki.length ? atWiki : found;
  let best = null;
  for (const one of pool) {
    const count = pool.filter((other) => other.z === one.z && Math.max(Math.abs(other.x - one.x), Math.abs(other.y - one.y)) <= GROUP_TILES).length;
    if (!best || count > best.count) best = { ...one, count };
  }
  const spot = best ? landingNear(best) : null;
  cache.set(key, { at: Date.now(), spot });
  return spot;
}

/** A free tile next to the monster's spawn (the spawn itself as a last resort). */
function landingNear(best) {
  const blocked = (x, y, z) => {
    try {
      return core.RegionManager?.blocked?.(new core.Location(x, y, z), null) === true;
    } catch {
      return false;
    }
  };
  for (let radius = 1; radius <= 3; radius++) {
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dy = -radius; dy <= radius; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
        if (!blocked(best.x + dx, best.y + dy, best.z)) {
          return { x: best.x + dx, y: best.y + dy, z: best.z, count: best.count, name: best.place ? `${best.name} (${best.place})` : best.name, place: best.place ?? null };
        }
      }
    }
  }
  return { x: best.x, y: best.y, z: best.z, count: best.count, name: best.place ? `${best.name} (${best.place})` : best.name, place: best.place ?? null };
}

/**
 * Breaks a tablet from `player`'s inventory towards its task. True when the teleport started.
 * `quiet`: no chat messages (bots).
 */
function breakTablet(player, { quiet = false, accept = null, onArrival = null } = {}) {
  const say = (text) => {
    if (!quiet) player.sendMessage?.(text);
  };
  if (!player.getInventory().contains(ITEM_ID)) return false;
  const task = taskOf(player);
  if (!task || !task.taskId) {
    say("You don't have a Slayer task.");
    return false;
  }
  if (task.bossId) {
    say("This tablet can't take you to a boss task.");
    return false;
  }
  const spot = destinationFor(player, accept);
  if (!spot) {
    say("The tablet has nowhere to take you for this task.");
    return false;
  }
  const destination = new core.Location(spot.x, spot.y, spot.z);
  if (!core.TeleportHandler.checkReqs(player, destination)) return false;
  const useUp = () => player.getInventory().deleteNumber(ITEM_ID, 1);
  core.TeleportHandler.teleport(player, destination, core.TeleportType.TELE_TAB, false, () => {
    say(`You arrive near your task: ${spot.name}.`);
    onArrival?.();
  }, useUp);
  return true;
}

module.exports = {
  name: "SlayerTaskTeleport",
  description: "The Slayer task teleport tablet: Break takes you to your current Slayer task's monsters (never the Wilderness).",
  ITEM_ID,
  ITEM_NAME,
  destinationFor,
  breakTablet,
  /** For callers that load this file themselves (the progressive bots): the server core, if not registered yet. */
  useCore(serverCore) {
    if (!core && serverCore) core = serverCore;
  },
  register(pluginApi) {
    api = pluginApi;
    core = pluginApi.core;
    api.onItemAction(ITEM_NAME, { Break: (event) => breakTablet(event.player) });
  },
};
