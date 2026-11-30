"use strict";

/**
 * Server custom (kofi, 2026-11-23): progressive bots open the doors and gates next to them.
 *
 * The brain's own door opener (brain/DoorOpening) only clicks a door when its route planner proves
 * that door is the blocker, and the quest/shop walks don't go through it at all, so bots stood in
 * front of closed doors until the watchdog moved them (Wizards' Tower, houses, castle doors).
 *
 * Every progressive tick (2 game ticks), for each progressive bot outside a private area:
 *  - Ordinary doors/gates within DOOR_TILES (1, diagonals too) that are closed get opened through the
 *    normal Doors handler (Open / Release), so they shut again on their own after 500 ticks as usual.
 *    Toll gates are left alone (they cost coins).
 *  - Pass-through doors (open, step the clicker across, shut again: quest and guild doors, which never
 *    stay open) are clicked only when the bot is walking somewhere on the other side of the door and has
 *    stood still next to it for PASS_STILL_MS: a bot just walking past is never pulled through. The door's
 *    own handler decides who may pass (quest stage, levels), as for a player.
 *
 * Log: progressive-bots.log `progressive_door_opened` / `progressive_door_passed` (NEAR_DOORS_LOG=0 off).
 */

const { MapObjects } = require("../../../src/main/typescript/elvarg/game/entity/impl/object/MapObjects");
const { isClosedDoor, passOption, definitionFor } = require("../brain/DoorOpening.PlayerBots");
const { peekMovementRequest } = require("../behaviours/navigation/Navigation.PlayerBots");

const DOOR_TILES = 1;
// A door opened (or tried) is left alone this long: a locked door is not clicked every tick.
const DOOR_RETRY_MS = 15000;
const PASS_STILL_MS = 2400;
const PASS_RETRY_MS = 8000;
const MAX_TRACKED = 4000;
const TOLL = /^pay-toll/i;

function createNearDoors({ world, log, emit = null }) {
  let Doors = null;
  try {
    Doors = require("../../objects/Doors.plugin");
  } catch {
    Doors = null;
  }
  const doorTried = new Map(); // door key -> ms when it may be clicked again
  const still = new WeakMap(); // player -> { x, y, z, since }
  const passTried = new WeakMap(); // player -> ms
  const logging = process.env.NEAR_DOORS_LOG !== "0";

  function keyOf(object) {
    const at = object.getLocation();
    return `${object.getId()}:${at.getX()},${at.getY()},${at.getZ()}`;
  }

  /** Where the bot is walking to: its brain request, else its movement queue's destination. */
  function headingTo(player) {
    const request = peekMovementRequest(player);
    if (request && Number.isFinite(request.x) && Number.isFinite(request.y)) return { x: request.x, y: request.y };
    const destination = player.getMovementQueue?.()?.getDestination?.();
    if (destination) return { x: destination.getX(), y: destination.getY() };
    return null;
  }

  /** True when `to` lies on the other side of the door's boundary from `from`. */
  function across(crossing, object, from, to) {
    if (Number.isFinite(crossing.crossX)) return (from.x < crossing.crossX) !== (to.x < crossing.crossX);
    if (Number.isFinite(crossing.crossY)) return (from.y < crossing.crossY) !== (to.y < crossing.crossY);
    // A diagonal or thick gate: heading closer to the target than the bot is by going through it.
    const door = object.getLocation();
    const far = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    return far({ x: door.getX(), y: door.getY() }, to) + 1 < far(from, to);
  }

  function click(player, object, clickType) {
    const at = object.getLocation();
    const here = player.getLocation();
    world.emitObjectInteraction?.({
      player,
      object,
      definition: definitionFor(object, player),
      objectId: object.getId(),
      clickType,
      location: { x: at.getX(), y: at.getY(), z: at.getZ() },
      sourceLocation: { x: here.getX(), y: here.getY(), z: here.getZ() },
      handled: false,
    });
  }

  function forBot(player, nowMs) {
    if (!player?.isRegistered?.() || player.getPrivateArea?.()) return;
    // Watchdog (2026-11-28 01:35): not while Auto-skill is walking or working this bot. Its route opens its own doors
    // and gates: when this opener got there first, Auto-skill's "Open" click a moment later shut the gate again and the
    // walk ended "a transport on the way is blocked" (39 of 55 failed "Open ..." transports in 8 hours came within 8 s
    // of this opener on the same bot; Zezima at the Edgeville Dungeon gate on his way to Bryophyta, 01:01).
    const auto = { player, action: "query" };
    try { emit?.("autoskill:managed-work", auto); } catch { /* no Auto-skill */ }
    if (auto.running === true) return;
    const here = player.getLocation();
    const hx = here.getX();
    const hy = here.getY();
    const hz = here.getZ();
    let mark = still.get(player);
    if (!mark || mark.x !== hx || mark.y !== hy || mark.z !== hz) {
      mark = { x: hx, y: hy, z: hz, since: nowMs };
      still.set(player, mark);
    }
    for (let x = hx - DOOR_TILES; x <= hx + DOOR_TILES; x++) {
      for (let y = hy - DOOR_TILES; y <= hy + DOOR_TILES; y++) {
        const bucket = MapObjects.mapObjects.get(MapObjects.getHash(x, y, hz));
        if (!bucket) continue;
        for (const object of bucket) {
          const at = object?.getLocation?.();
          // The bucket hash can collide with another area: only the real tile counts.
          if (!at || at.getX() !== x || at.getY() !== y || at.getZ() !== hz) continue;
          if (!isClosedDoor(object, player)) continue;
          const clickType = passOption(object, player);
          const option = String(definitionFor(object, player)?.getInteractions?.()?.[clickType - 1] ?? "");
          if (TOLL.test(option)) continue;
          const crossing = Doors?.passThroughCrossing?.(object.getId(), x, y, hz, object.getFace?.()) ?? null;
          if (crossing) {
            // Quest/guild door: only to get where it is going, after standing at it for a moment.
            const to = headingTo(player);
            if (!to || !across(crossing, object, { x: hx, y: hy }, to)) continue;
            if (nowMs - mark.since < PASS_STILL_MS || nowMs < (passTried.get(player) ?? 0)) continue;
            passTried.set(player, nowMs + PASS_RETRY_MS);
            click(player, object, clickType);
            if (logging) log("progressive_door_passed", { bot: player.getUsername?.(), door: keyOf(object), to });
            return; // one click per bot per tick
          }
          const key = keyOf(object);
          if (nowMs < (doorTried.get(key) ?? 0)) continue;
          if (doorTried.size > MAX_TRACKED) {
            for (const [old, until] of doorTried) if (until <= nowMs) doorTried.delete(old);
          }
          doorTried.set(key, nowMs + DOOR_RETRY_MS);
          click(player, object, clickType);
          if (logging) log("progressive_door_opened", { bot: player.getUsername?.(), door: key });
          return;
        }
      }
    }
  }

  return {
    /** `players`: the progressive bots online. Never throws into the caller's tick. */
    tick(players, nowMs = Date.now()) {
      for (const player of players) {
        try {
          forBot(player, nowMs);
        } catch (error) {
          log("progressive_door_failed", { bot: player?.getUsername?.(), error: String(error?.message ?? error) });
        }
      }
    },
  };
}

module.exports = { createNearDoors };
