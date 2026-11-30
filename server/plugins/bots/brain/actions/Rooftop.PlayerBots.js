"use strict";

/**
 * Server custom (kofi, 2026-11-23): rooftop agility laps for progressive bots.
 *
 * The course data is the Agility plugin's own (plugins/skills/agility/courses): obstacles by `index`, in lap
 * order. The bot reads its lap progress ("agility.progress" { course, index }, kept by the plugin) to know the
 * next obstacle, finds it nearby (world.objectSearch), walks up and clicks it as a player does, and waits while
 * the obstacle plays (ObstacleRunner.isBusy). On the ground it starts again at obstacle 1; far from the course
 * it walks to `start` first.
 *
 * Marks of Grace: the ones the course drops for it (its own, on the roof it is on) are picked up on the way.
 * After `laps` laps (a random count in [min, max]) holding at least one mark, the action ends with "success"
 * so the activity's next step banks them. Marks are never sold, dropped or alched (EarnedGear cleanup keeps them).
 *
 * Food: eats what it carries below half HP (falls hurt); low with none left it stops ("failed").
 */

const { playerState } = require("../ActionState.PlayerBots");
const EarnedGear = require("../../lib/EarnedGear.PlayerBots");
const { clearMovementRequest, peekMovementRequest, requestMovement } = require("../../behaviours/navigation/Navigation.PlayerBots");

let COURSES = [];
let ObstacleRunner = null;
try {
  ({ COURSES } = require("../../../skills/agility/courses/Courses.Agility"));
  ObstacleRunner = require("../../../skills/agility/ObstacleRunner.Agility");
} catch {
  // no agility plugin: the action always fails
}
let isFoodItem = () => false;
try {
  isFoodItem = require("../../../items/Food.plugin").isFoodItem ?? isFoodItem;
} catch {
  // no food plugin
}

// Marks of Grace pickup (2026-11-23: back on; the lag was the object index, not the marks).
const MARKS_ON = true;
const PROGRESS_ATTRIBUTE = "agility.progress";
const LAPS_ATTRIBUTE = "agility.laps";
// A click every this often at most (an obstacle needs a moment to start).
const CLICK_MS = 2400;
// Obstacles are looked for this far away (tiles).
const OBSTACLE_TILES = 40;
// Marks are only gone for this close; one it couldn't reach is left for a while.
const MARK_TILES = 12;
const MARK_TRY_MS = 12000;
const MARK_SKIP_MS = 60000;
// The same obstacle for this long with no XP: give up (watchdog-friendly).
const STUCK_MS = 90000;
// Walking to the course start without getting closer for this long: give up.
const NO_PROGRESS_MS = 90000;
const START_ARRIVE = 6;
// An obstacle "busy" for longer than this is stuck (the longest course obstacle takes about 10 s).
const BUSY_STUCK_MS = 20000;
const EAT_BELOW = 0.5;
const GIVE_UP_BELOW = 0.35;

const tileOf = (loc) => ({ x: loc.getX(), y: loc.getY(), z: loc.getZ() });
const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const randomInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

// Server custom (kofi, 2026-11-23): every course's ground start, for getting a bot down off a roof.
const COURSE_STARTS = new Map(); // course key -> { x, y, z }
// A bot this close to a course start (and above the ground) is taken to be on that course.
const ROOF_RESCUE_TILES = 80;

/** The ground start of the course a bot on a roof at x,y,z is on, or null (on the ground, or nowhere near one). */
function rooftopRescueSpot(x, y, z) {
  if (!(z > 0)) return null;
  let best = null;
  let bestDistance = Infinity;
  for (const start of COURSE_STARTS.values()) {
    const distance = Math.max(Math.abs(start.x - x), Math.abs(start.y - y));
    if (distance <= ROOF_RESCUE_TILES && distance < bestDistance) {
      best = start;
      bestDistance = distance;
    }
  }
  return best;
}

function createRooftopAction(spec, world) {
  const core = world.core;
  const course = COURSES.find((entry) => entry.key === spec.course) ?? null;
  const start = spec.start ? { x: Number(spec.start[0]), y: Number(spec.start[1]), z: Number(spec.start[2] ?? 0) } : null;
  if (course && start && Number.isFinite(start.x) && Number.isFinite(start.y)) COURSE_STARTS.set(course.key, start);
  const lapsMin = Math.max(1, Number(spec.laps?.[0] ?? 6));
  const lapsMax = Math.max(lapsMin, Number(spec.laps?.[1] ?? 12));
  const byIndex = new Map();
  for (const obstacle of course?.obstacles ?? []) {
    if (obstacle.index == null) continue;
    const list = byIndex.get(obstacle.index) ?? [];
    list.push(obstacle);
    byIndex.set(obstacle.index, list);
  }
  const finalIndex = course?.finalIndex ?? Math.max(0, ...byIndex.keys());
  const idsAt = (index) => [...new Set((byIndex.get(index) ?? []).flatMap((obstacle) => (Array.isArray(obstacle.object) ? obstacle.object : [obstacle.object])))]
    .filter(Number.isInteger);
  const MARK = core.ItemIds?.MARK_OF_GRACE ?? core.ItemIdentifiers?.MARK_OF_GRACE;
  const manager = () => core.ItemOnGroundManager ?? world.api?.getItemOnGroundManager?.() ?? null;

  const stateFor = (player) => playerState(action, player, () => ({
    lapsAtStart: null, tripLaps: randomInt(lapsMin, lapsMax), lastClickAt: 0, index: 0, indexSince: 0, xp: -1, xpAt: 0,
    mark: null, markSince: 0, skippedMarks: new WeakMap(), bestDistance: Infinity, closerAt: 0, moved: false, position: null,
  }));

  const lapsDone = (player) => Number(player.getAttribute?.(LAPS_ATTRIBUTE)?.[course.key] ?? 0);

  function nextIndex(player) {
    const progress = player.getAttribute?.(PROGRESS_ATTRIBUTE);
    let next = progress?.course === course.key ? Number(progress.index) + 1 : 1;
    if (!(next >= 1) || next > finalIndex) next = 1;
    // On the ground (a fall, or not started): from the top.
    if (player.getLocation().getZ() === 0) next = 1;
    return next;
  }

  function clickTypeFor(obstacle, object) {
    if (!obstacle?.option) return 1;
    const definition = core.CacheDefinitions?.getObject?.(object.getId());
    const actions = definition?.getActions?.() ?? definition?.actions ?? [];
    const index = Array.isArray(actions) ? actions.indexOf(obstacle.option) : -1;
    return index < 0 ? 1 : index + 1;
  }

  function nearestObstacle(player, index) {
    const ids = idsAt(index);
    if (!ids.length) return null;
    const loc = player.getLocation();
    const here = tileOf(loc);
    const candidates = world.objectSearch?.findCandidatesByIds?.(player, ids, {
      regionRadius: 1, z: loc.getZ(), privateArea: player.getPrivateArea?.() ?? null,
    }) ?? [];
    let best = null;
    let bestDistance = Infinity;
    for (const object of candidates) {
      const at = object.getLocation?.();
      if (!at || at.getZ() !== loc.getZ()) continue;
      const distance = chebyshev(tileOf(at), here);
      if (distance <= OBSTACLE_TILES && distance < bestDistance) {
        best = object;
        bestDistance = distance;
      }
    }
    return best;
  }

  /** Its own course mark on this plane, close by, not given up on. */
  function nearestMark(player, bot, nowMs) {
    const ground = manager();
    if (!ground?.ownedBy || !Number.isInteger(MARK)) return null;
    const here = tileOf(player.getLocation());
    let best = null;
    let bestDistance = Infinity;
    for (const item of ground.ownedBy(player.getUsername()) ?? []) {
      if (item?.getItem?.()?.getId?.() !== MARK || item.getgoesGlobal?.()) continue;
      if ((bot.skippedMarks.get(item) ?? 0) > nowMs) continue;
      const at = item.getPosition?.();
      if (!at || at.getZ() !== here.z) continue;
      const distance = chebyshev(tileOf(at), here);
      if (distance <= MARK_TILES && distance < bestDistance) {
        best = item;
        bestDistance = distance;
      }
    }
    return best;
  }

  function eat(player) {
    const timers = player.getTimers?.();
    if (core.TimerKey && timers?.has?.(core.TimerKey.FOOD)) return false;
    const items = player.getInventory().getItems();
    const slot = items.findIndex((item) => item && isFoodItem(item.getId()));
    if (slot < 0 || !core.ItemActionPacketListener?.handleAction || !core.Inventory) return false;
    core.ItemActionPacketListener.handleAction(player, core.Inventory.INTERFACE_ID, items[slot].getId(), slot, 1);
    return true;
  }
  const hasFood = (player) => player.getInventory().getItems().some((item) => item && isFoodItem(item.getId()));

  const action = {
    id: "rooftop",
    update(ctx) {
      const { player, nowMs } = ctx;
      if (!course || !byIndex.size) return "failed";
      const bot = stateFor(player);
      const loc = player.getLocation();
      const position = `${loc.getX()},${loc.getY()},${loc.getZ()}`;
      if (position !== bot.position) {
        bot.position = position;
        bot.moved = true;
      }
      if (bot.lapsAtStart === null) bot.lapsAtStart = lapsDone(player);

      // An obstacle playing: wait for it.
      // Server custom (kofi, 2026-11-23): Zezima sat on the Ardougne roof after the 4th gap with the obstacle still
      // "busy" (obstacle=0 in its describe). Past BUSY_STUCK_MS it logs what the obstacle task was doing, finishes it,
      // and clears a stale lock (no task behind it) so the lap carries on.
      if (ObstacleRunner?.isBusy?.(player)) {
        bot.busySince ||= nowMs;
        if (nowMs - bot.busySince < BUSY_STUCK_MS) return "running";
        const task = player.getAttribute?.("agility.obstacle");
        world.log?.("bot_rooftop_busy_stuck", {
          bot: player.getUsername?.(), at: position, course: course.key,
          progress: player.getAttribute?.(PROGRESS_ATTRIBUTE) ?? null,
          task: task ? { ticksRun: task.ticksRun, step: task.index, steps: task.steps?.length ?? null, finished: task.finished === true,
            walking: Array.isArray(task.walkPath) ? task.walkPath.length : null, wait: task.waitTicks ?? null } : null,
        });
        ObstacleRunner.completeNow?.(player);
        if (ObstacleRunner.isBusy(player)) {
          player.setAttribute?.("agility.obstacle", null);
          player.getMovementQueue?.()?.setBlockMovement?.(false);
          player.getCombat?.()?.releaseFullStall?.();
        }
        bot.busySince = 0;
        return "running";
      }
      bot.busySince = 0;

      const skills = player.getSkillManager();
      const hp = Number(skills.getCurrentLevel(core.Skill.HITPOINTS) ?? 0);
      const maxHp = Math.max(1, Number(skills.getMaxLevel(core.Skill.HITPOINTS) ?? 1));
      if (hp / maxHp < EAT_BELOW && eat(player)) return "running";
      if (hp / maxHp < GIVE_UP_BELOW && !hasFood(player)) {
        if (EarnedGear.isEarned(player)) EarnedGear.stock(player, "food", EarnedGear.foodsFor(player), { low: 28, buy: 100 });
        return "failed";
      }

      const xp = Number(skills.getExperience?.(core.Skill.AGILITY) ?? 0);
      if (xp !== bot.xp) {
        bot.xp = xp;
        bot.xpAt = nowMs;
      }

      // Enough laps this trip, with marks to bank: done (the activity banks them next).
      const marksHeld = Number.isInteger(MARK) ? player.getInventory().getAmount(MARK) : 0;
      const index = nextIndex(player);
      if (lapsDone(player) - bot.lapsAtStart >= bot.tripLaps && index === 1) {
        if (marksHeld > 0 && loc.getZ() === 0) return "success";
        if (marksHeld <= 0) {
          bot.lapsAtStart = lapsDone(player);
          bot.tripLaps = randomInt(lapsMin, lapsMax);
        }
      }

      // Its marks first, when one is on this roof and close.
      // Server custom (kofi, 2026-11-23): Marks of Grace pickup is off for now (lag hunt); MARKS_ON brings it back.
      let mark = MARKS_ON && bot.mark && (bot.skippedMarks.get(bot.mark) ?? 0) <= nowMs ? bot.mark : null;
      if (MARKS_ON && !mark && nowMs - (bot.markCheckAt ?? 0) >= 2000) {
        bot.markCheckAt = nowMs;
        mark = nearestMark(player, bot, nowMs);
      }
      if (mark && mark.isRegistered?.() !== false && player.getInventory().getAddableAmount?.(mark.getItem()) !== 0) {
        if (bot.mark !== mark) {
          bot.mark = mark;
          bot.markSince = nowMs;
        }
        const at = mark.getPosition();
        if (at.getX() === loc.getX() && at.getY() === loc.getY() && at.getZ() === loc.getZ()) {
          manager()?.pickup?.(player, mark);
          bot.mark = null;
          return "running";
        }
        if (nowMs - bot.markSince > MARK_TRY_MS) {
          bot.skippedMarks.set(mark, nowMs + MARK_SKIP_MS);
          bot.mark = null;
        } else {
          // Once per mark, as a player's click: the bounded player pathfinder, which gives up when the mark is
          // on another roof. (2026-11-23: the bot navigator here searched for a route between roofs every tick,
          // 8-12 s ticks.)
          if (bot.markWalked !== mark) {
            bot.markWalked = mark;
            clearMovementRequest(player);
            player.getMovementQueue().walkToGroundItem(at.clone?.() ?? at, () => {
              if (mark.isRegistered?.() !== false) manager()?.pickup?.(player, mark);
            });
          }
          return "running";
        }
      } else {
        bot.mark = null;
      }

      if (index !== bot.index) {
        bot.index = index;
        bot.indexSince = nowMs;
      } else if (nowMs - bot.indexSince > STUCK_MS && nowMs - bot.xpAt > STUCK_MS) {
        return "failed";
      }

      // Looked for only when it could click (not every tick).
      if (nowMs - bot.lastClickAt < CLICK_MS || player.getMovementQueue().size() > 0) return "running";
      const object = nearestObstacle(player, index);
      if (!object) {
        bot.lastClickAt = nowMs;
        // Not near the course (or not on its roof): walk to its start.
        if (!start || loc.getZ() !== 0) return nowMs - bot.indexSince > STUCK_MS ? "failed" : "running";
        const distance = chebyshev(tileOf(loc), start);
        if (distance < bot.bestDistance) {
          bot.bestDistance = distance;
          bot.closerAt = nowMs;
        } else if (nowMs - bot.closerAt > NO_PROGRESS_MS) {
          return "failed";
        }
        if (distance > START_ARRIVE && !player.getMovementQueue().size() && !peekMovementRequest(player)) {
          requestMovement(player, start.x, start.y, { nowMs, z: start.z, reason: "brain_rooftop_walk", basicPather: true });
        }
        return "running";
      }
      bot.bestDistance = Infinity;
      bot.closerAt = nowMs;

      if (nowMs - bot.lastClickAt < CLICK_MS) return "running";
      if (player.getMovementQueue().size() > 0) return "running";
      bot.lastClickAt = nowMs;
      clearMovementRequest(player);
      const obstacle = (byIndex.get(index) ?? []).find((entry) =>
        (Array.isArray(entry.object) ? entry.object : [entry.object]).includes(object.getId())) ?? null;
      const objectLoc = object.getLocation();
      player.getMovementQueue().walkToObject(object, {
        execute: () => world.emitObjectInteraction?.({
          player, object, objectId: object.getId(), clickType: clickTypeFor(obstacle, object),
          location: { x: objectLoc.getX(), y: objectLoc.getY(), z: objectLoc.getZ() },
          sourceLocation: { x: player.getLocation().getX(), y: player.getLocation().getY(), z: player.getLocation().getZ() },
          handled: false,
        }),
      });
      return "running";
    },
    stop(ctx) {
      const bot = stateFor(ctx.player);
      clearMovementRequest(ctx.player);
      // Server custom (kofi, 2026-11-23): stopped up on the course (its task changed, the watchdog restarted
      // it): back down at the start, as at the end of a lap. Roofs have no stairs, so no walk could leave
      // (Zezima stood on the Ardougne roof trying to walk to Vannaka).
      const at = ctx.player.getLocation?.();
      if (start && at && at.getZ() > 0 && !ObstacleRunner?.isBusy?.(ctx.player) &&
          Math.max(Math.abs(at.getX() - start.x), Math.abs(at.getY() - start.y)) <= ROOF_RESCUE_TILES) {
        ctx.player.moveTo?.(new core.Location(start.x, start.y, start.z ?? 0));
      }
      bot.lapsAtStart = null;
      bot.tripLaps = randomInt(lapsMin, lapsMax);
      bot.mark = null;
      bot.position = null;
    },
    madeProgress(ctx) {
      const bot = stateFor(ctx.player);
      const moved = bot.moved;
      bot.moved = false;
      return moved;
    },
    describe(ctx) {
      const bot = stateFor(ctx.player);
      return `rooftop ${course?.key ?? spec.course} obstacle=${bot.index}${ObstacleRunner?.isBusy?.(ctx.player) ? " busy" : ""} laps=${bot.lapsAtStart === null ? 0 : lapsDone(ctx.player) - bot.lapsAtStart}/${bot.tripLaps}`;
    },
  };
  return action;
}

/**
 * Server custom (kofi, 2026-11-23): every course's obstacle object ids, tracked by the object index at boot
 * (PluginBoot). A new id first seen mid-game rebuilt the whole index in one tick: 11.7 s per new obstacle.
 */
function rooftopObjectIds() {
  const ids = new Set();
  for (const course of COURSES ?? []) {
    for (const obstacle of course?.obstacles ?? []) {
      for (const id of Array.isArray(obstacle.object) ? obstacle.object : [obstacle.object]) {
        if (Number.isInteger(id)) ids.add(id);
      }
    }
  }
  return [...ids];
}

module.exports = { createRooftopAction, rooftopObjectIds, rooftopRescueSpot };
