"use strict";

/**
 * Progressive bots' watchdog (server custom, kofi, 2026-11-22).
 *
 * Every few seconds it looks at each bot and asks: is it still getting somewhere?
 *
 *   idle            standing on one tile, not fighting, no XP, no items changing
 *   same_area       inside one 8x8 square for a long time with no XP (pacing back and forth)
 *   animation_loop  replaying an animation on one tile with no XP and no items changing
 *   fight_no_xp     "in combat" but no XP (attacking over a fence, a target it can't hit)
 *   no_xp           moving about, but no XP at all for a long time (lost, wrong place)
 *   replan_loop     its activity keeps ending straight away (confused: can't start anything)
 *   no_brain        nothing is driving it
 *   outside_area    it ended up off its allowed land
 *
 * A problem is written to logs/progressive-bots-problems.log (one JSON line, with what the
 * bot was doing, where, its brain frames and what was done about it), counted in
 * data/saves/progressive-bots-problems-summary.json (by reason, activity and map square), and
 * fixed with a ladder of recoveries that grows if the same bot keeps getting stuck:
 *
 *   1st  restart: same task, fresh start where it stands (new target, new route)
 *   2nd  move:    put it on the nearest safe spot (a town/bank tile), same task again
 *   3rd+ home:    put it in Lumbridge with a different task; flagged "needs a look"
 *
 * Strikes are forgotten after `strikeWindowMinutes` without trouble.
 */

const fs = require("fs");
const path = require("path");
// Server custom (kofi, 2026-11-23): each bot's own land (members land only from area.membersTotalLevel).
const { allowedAt } = require("../brain/AreaLimit.PlayerBots");

const LOG_PATH = path.join(process.cwd(), "logs", "progressive-bots-problems.log");
// In data/saves (nodemon ignores it): a .json the dev server watches would restart it on every problem.
const SUMMARY_PATH = path.join(process.cwd(), "data", "saves", "progressive-bots-problems-summary.json");
const RECENT_KEPT = 200;
const SQUARE = 8;
// A bot is only judged stuck after its brain has had this many runs to do something.
const MIN_BRAIN_RUNS = 6;

const DEFAULTS = Object.freeze({
  checkSeconds: 5,
  idleMinutes: 3,
  areaMinutes: 8,
  animationLoopMinutes: 2,
  fightNoXpMinutes: 3,
  noXpMinutes: 12,
  replansPerTenMinutes: 6,
  strikeWindowMinutes: 30,
  avoidGroupMinutes: 20,
  home: { id: "lumbridge", x: 3222, y: 3218, z: 0 },
  safeSpots: [],
});

const minutes = (value, fallback) => Math.max(0.25, Number(value ?? fallback)) * 60000;
const squareOf = (x, y, z) => `${z}:${Math.floor(x / SQUARE)}:${Math.floor(y / SQUARE)}`;

function totalXp(player, Skill) {
  const manager = player.getSkillManager?.();
  if (!manager) return 0;
  let sum = 0;
  for (const skill of Skill.values()) sum += Number(manager.getExperience?.(skill) ?? 0) || 0;
  return sum;
}

function inventoryKey(player) {
  const items = player.getInventory?.()?.getItems?.() ?? [];
  let hash = 0;
  for (const item of items) {
    const id = item?.getId?.() ?? -1;
    if (id < 0) continue;
    hash = (hash * 31 + id * 7 + (item.getAmount?.() ?? 1)) >>> 0;
  }
  return hash;
}

function createWatchdog({ config, core, runtime, log, f2p, actions }) {
  const settings = { ...DEFAULTS, ...(config.watchdog ?? {}) };
  const { Skill, Location } = core;
  const checkMs = Math.max(1, Number(settings.checkSeconds)) * 1000;
  const limits = {
    idle: minutes(settings.idleMinutes, 3),
    area: minutes(settings.areaMinutes, 8),
    animation: minutes(settings.animationLoopMinutes, 2),
    fight: minutes(settings.fightNoXpMinutes, 3),
    noXp: minutes(settings.noXpMinutes, 12),
    window: minutes(settings.strikeWindowMinutes, 30),
    avoid: minutes(settings.avoidGroupMinutes, 20),
  };
  // Only spots inside the bot's allowed land: a safe spot that is itself off-limits sends it round in circles.
  const safeSpots = (settings.safeSpots ?? []).filter((spot) => Number.isFinite(spot?.x) && Number.isFinite(spot?.y) && (!f2p || f2p(spot.x, spot.y)));
  const home = settings.home ?? DEFAULTS.home;

  // --- report ---
  const summary = (() => {
    try {
      return JSON.parse(fs.readFileSync(SUMMARY_PATH, "utf8"));
    } catch {
      return null;
    }
  })() ?? { since: new Date().toISOString(), total: 0, byReason: {}, byActivity: {}, byRecovery: {}, squares: {}, needsALook: {}, recent: [] };
  let summaryTimer = null;
  function writeSummary() {
    if (summaryTimer) return;
    summaryTimer = setTimeout(() => {
      summaryTimer = null;
      try {
        fs.mkdirSync(path.dirname(SUMMARY_PATH), { recursive: true });
        fs.writeFileSync(SUMMARY_PATH, JSON.stringify(summary, null, 1));
      } catch {
        // never breaks the bots
      }
    }, 3000);
  }

  function report(incident) {
    try {
      fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
      fs.appendFileSync(LOG_PATH, `${incident.at} ${JSON.stringify(incident)}\n`);
    } catch {
      // never breaks the bots
    }
    log("progressive_problem", { bot: incident.bot, reason: incident.reason, recovery: incident.recovery });
    const bump = (table, key) => {
      if (key != null) table[key] = (table[key] ?? 0) + 1;
    };
    summary.total += 1;
    bump(summary.byReason, incident.reason);
    bump(summary.byActivity, `${incident.group ?? "?"}/${incident.activity ?? "?"}`);
    bump(summary.byRecovery, incident.recovery);
    const square = `${Math.floor(incident.x / SQUARE) * SQUARE},${Math.floor(incident.y / SQUARE) * SQUARE},${incident.z}`;
    const entry = summary.squares[square] ?? (summary.squares[square] = { count: 0, reasons: {}, activities: {} });
    entry.count += 1;
    bump(entry.reasons, incident.reason);
    bump(entry.activities, incident.activity);
    if (incident.needsALook) summary.needsALook[incident.bot] = { at: incident.at, reason: incident.reason, x: incident.x, y: incident.y, z: incident.z };
    summary.recent = [...summary.recent, {
      at: incident.at, bot: incident.bot, reason: incident.reason, recovery: incident.recovery,
      activity: incident.activity, x: incident.x, y: incident.y, z: incident.z,
    }].slice(-RECENT_KEPT);
    writeSummary();
  }

  // --- per-bot watch ---
  function watchOf(record, nowMs) {
    if (!record.watch) {
      record.watch = {
        nextCheckAt: nowMs + Math.random() * checkMs,
        tile: null, tileSince: nowMs,
        square: null, squareSince: nowMs,
        xp: null, xpAt: nowMs,
        inventory: null, inventoryAt: nowMs,
        animationGen: null, animationId: null, animationLoopSince: 0,
        fightSince: 0,
        replans: [],
        strikes: [],
        // Brain runs seen since it last moved / last got XP: a far-away bot's brain may only run
        // every 30-60 s when the bot task is busy; that is waiting its turn, not being stuck.
        brainTick: null, ticksSinceTile: 0, ticksSinceXp: 0,
      };
    }
    return record.watch;
  }

  /** Called by the hub whenever the planner hands out a task, so plan churn is seen. */
  function notePlan(record, nowMs) {
    const watch = watchOf(record, nowMs);
    watch.replans = [...watch.replans.filter((at) => nowMs - at < 600000), nowMs];
  }

  /** A shopping or bank trip is an errand, not churn (Kofi, 2026-11-26): the plan just noted doesn't count. */
  function forgivePlan(record, nowMs) {
    watchOf(record, nowMs).replans.pop();
  }

  /** Forgets the clocks (after a recovery, or a deliberate change). */
  function resetClocks(record, nowMs) {
    const watch = watchOf(record, nowMs);
    watch.tile = null;
    watch.square = null;
    watch.xp = null;
    watch.inventory = null;
    watch.tileSince = watch.squareSince = watch.xpAt = watch.inventoryAt = nowMs;
    watch.animationLoopSince = 0;
    watch.fightSince = 0;
    watch.replans = [];
    watch.ticksSinceTile = 0;
    watch.ticksSinceXp = 0;
  }

  function diagnose(record, nowMs) {
    const player = record.player;
    const watch = watchOf(record, nowMs);
    const entry = runtime.entriesByUsername?.get?.(record.profile.name);
    const at = player.getLocation();
    const x = at.getX();
    const y = at.getY();
    const z = at.getZ();
    // Did its brain run since the last look?
    const brainTick = entry?.brain?.lastTickAt ?? null;
    if (brainTick !== watch.brainTick) {
      watch.brainTick = brainTick;
      watch.ticksSinceTile += 1;
      watch.ticksSinceXp += 1;
    }
    // Moved?
    const tile = `${x},${y},${z}`;
    if (tile !== watch.tile) {
      watch.tile = tile;
      watch.tileSince = nowMs;
      watch.ticksSinceTile = 0;
    }
    const square = squareOf(x, y, z);
    if (square !== watch.square) {
      watch.square = square;
      watch.squareSince = nowMs;
    }
    // Earning?
    const xp = totalXp(player, Skill);
    if (watch.xp === null || xp > watch.xp) {
      // Earning where it stands is fine: only time without XP counts.
      watch.xpAt = nowMs;
      watch.squareSince = nowMs;
      watch.ticksSinceXp = 0;
    }
    watch.xp = xp;
    const inventory = inventoryKey(player);
    if (inventory !== watch.inventory) {
      watch.inventory = inventory;
      watch.inventoryAt = nowMs;
    }
    // Animating on the spot?
    const generation = player.getAnimationGeneration?.() ?? 0;
    const animationId = player.getAnimation?.()?.getId?.() ?? -1;
    const animating = watch.animationGen !== null && generation > watch.animationGen && animationId > 0;
    if (animating && animationId === watch.animationId) {
      watch.animationLoopSince ||= nowMs;
    } else if (!animating || animationId !== watch.animationId) {
      watch.animationLoopSince = animating ? nowMs : 0;
    }
    watch.animationGen = generation;
    watch.animationId = animationId;
    const combat = player.getCombat?.();
    const fighting = !!(combat?.getTarget?.() || combat?.getAttacker?.());
    if (fighting) watch.fightSince ||= nowMs;
    else watch.fightSince = 0;

    const sinceXp = nowMs - watch.xpAt;
    const busyChanging = nowMs - watch.inventoryAt < limits.idle;
    const roaming = record.doing?.group === "idle";
    if (entry?.manuallyControlled || entry?.behaviorPaused) return null;
    if (!entry?.brain || entry.brain.stopped) return "no_brain";
    // Its own limit, not just the F2P test: a low-level bot in the members land was never moved out (2026-11-23).
    // A bot on Slayer may go anywhere but the Wilderness (its own limit says so; Slayer.tick, 2026-11-23).
    const slayerOpen = player.getAttribute?.("progressive:slayer-open") === true;
    // Server custom (kofi, 2026-11-24): a bot in a house (Kofi's, as a guest at the altar) is where it means to be.
    const inHouse = player.getPrivateArea?.()?.constructor?.name === "PlayerHouseInstance";
    // Server custom (kofi, 2026-11-26): a bot on its boat (Sailing.PlayerBots.js) is on a deck far off the map, where it means to be.
    const aboard = player.getAttribute?.("bot:aboard") === true;
    if (f2p && !inHouse && !aboard && ((!slayerOpen && !f2p(x, y)) || !allowedAt(player, x, y, z))) return "outside_area";
    if (watch.replans.length >= Number(settings.replansPerTenMinutes ?? 6)) return "replan_loop";
    // Not enough brain runs to judge it yet: it is waiting its turn, not stuck.
    if (watch.ticksSinceTile < MIN_BRAIN_RUNS && watch.ticksSinceXp < MIN_BRAIN_RUNS) return null;
    if (fighting) {
      return nowMs - watch.fightSince >= limits.fight && sinceXp >= limits.fight ? "fight_no_xp" : null;
    }
    if (watch.animationLoopSince && nowMs - watch.animationLoopSince >= limits.animation &&
        sinceXp >= limits.animation && !busyChanging && nowMs - watch.tileSince >= limits.animation) {
      return "animation_loop";
    }
    if (nowMs - watch.tileSince >= limits.idle && sinceXp >= limits.idle && !busyChanging && !roaming) return "idle";
    if (nowMs - watch.squareSince >= limits.area && sinceXp >= limits.area && !roaming) return "same_area";
    // Quests walk, buy and talk for long stretches without XP: only idleness counts for them.
    if (sinceXp >= limits.noXp && watch.ticksSinceXp >= MIN_BRAIN_RUNS * 2 && !roaming && !["quests", "shopping"].includes(record.doing?.group)) return "no_xp";
    return null;
  }

  function nearestSafeSpot(x, y, z) {
    let best = null;
    let bestDistance = Infinity;
    for (const spot of safeSpots) {
      if ((spot.z ?? 0) !== z && z === 0) continue;
      const distance = Math.max(Math.abs(spot.x - x), Math.abs(spot.y - y));
      if (distance < bestDistance) {
        best = spot;
        bestDistance = distance;
      }
    }
    // Underground or far from everything: home.
    return best && bestDistance <= 400 ? best : home;
  }

  function snapshot(record, nowMs) {
    const player = record.player;
    const entry = runtime.entriesByUsername?.get?.(record.profile.name);
    const brain = entry?.brain;
    let frames = null;
    try {
      frames = (brain?.frames ?? []).map((frame) => {
        const action = frame.action?.();
        let described = null;
        try {
          described = action?.describe?.(brain.context(frame, nowMs)) ?? null;
        } catch {
          described = null;
        }
        return { activity: frame.behaviour?.id, step: frame.actionIndex, action: action?.id ?? null, state: frame.state, describe: described, failReason: frame.failReason ?? null };
      });
    } catch {
      frames = null;
    }
    const at = player.getLocation();
    const watch = record.watch;
    const items = (player.getInventory?.()?.getItems?.() ?? []).filter((item) => (item?.getId?.() ?? -1) >= 0).length;
    return {
      x: at.getX(), y: at.getY(), z: at.getZ(),
      group: record.doing?.group ?? null,
      activity: record.doing?.activityId ?? null,
      style: record.doing?.style ?? null,
      doingMinutes: Math.round((nowMs - (record.doing?.since ?? nowMs)) / 6000) / 10,
      stillMinutes: Math.round((nowMs - watch.tileSince) / 6000) / 10,
      noXpMinutes: Math.round((nowMs - watch.xpAt) / 6000) / 10,
      animation: watch.animationId,
      inCombat: !!watch.fightSince,
      hp: player.getHitpoints?.() ?? null,
      inventorySlotsUsed: items,
      interfaceOpen: Number(player.getInterfaceId?.() ?? -1),
      frames,
      lastError: brain?.lastError ? String(brain.lastError?.message ?? brain.lastError) : null,
      brainLastRanSecondsAgo: brain?.lastTickAt ? Math.round((nowMs - brain.lastTickAt) / 1000) : null,
      brainRunsSinceMoved: watch.ticksSinceTile,
    };
  }

  function recover(record, reason, nowMs) {
    const watch = watchOf(record, nowMs);
    watch.strikes = [...watch.strikes.filter((at) => nowMs - at < limits.window), nowMs];
    const before = snapshot(record, nowMs);
    let recovery;
    let to = null;
    const strike = watch.strikes.length;
    if (reason === "no_brain") {
      recovery = "reattach";
      actions.restart(record, nowMs, { fresh: true });
    } else if (reason === "outside_area") {
      to = nearestSafeSpot(before.x, before.y, before.z);
      recovery = "move";
      actions.moveTo(record, to);
      actions.restart(record, nowMs, { fresh: false });
    } else if (strike <= 1) {
      recovery = "restart";
      actions.restart(record, nowMs, { fresh: reason === "replan_loop" });
    } else if (strike === 2) {
      to = nearestSafeSpot(before.x, before.y, before.z);
      recovery = "move";
      actions.moveTo(record, to);
      actions.restart(record, nowMs, { fresh: reason === "replan_loop" });
    } else {
      to = home;
      recovery = "home";
      actions.moveTo(record, to);
      if (record.doing?.group) actions.avoid(record, record.doing.group, nowMs + limits.avoid);
      actions.restart(record, nowMs, { fresh: true });
    }
    resetClocks(record, nowMs);
    watch.strikes = watch.strikes.slice(-10);
    const incident = {
      at: new Date(nowMs).toISOString(),
      bot: record.profile.name,
      persona: record.profile.persona,
      reason,
      recovery,
      strike,
      to: to ? { id: to.id ?? null, x: to.x, y: to.y, z: to.z ?? 0 } : null,
      needsALook: recovery === "home",
      ...before,
    };
    report(incident);
    actions.onProblem?.(record, incident);
    return recovery;
  }

  /** One look at one bot (the hub calls this every tick; it rate-limits itself). */
  function check(record, nowMs) {
    const player = record.player;
    if (!player?.isRegistered?.()) return null;
    const watch = watchOf(record, nowMs);
    if (nowMs < watch.nextCheckAt) return null;
    watch.nextCheckAt = nowMs + checkMs;
    if ((player.getHitpoints?.() ?? 1) <= 0 || player.isDyingReturn?.() === true || player.isTeleportingReturn?.()) return null;
    const reason = diagnose(record, nowMs);
    return reason ? recover(record, reason, nowMs) : null;
  }

  /** A hand reset (::pbot <name> reset [home]). */
  function manualReset(record, nowMs, toHome = false) {
    const at = record.player.getLocation();
    const to = toHome ? home : nearestSafeSpot(at.getX(), at.getY(), at.getZ());
    actions.moveTo(record, to);
    actions.restart(record, nowMs, { fresh: toHome });
    resetClocks(record, nowMs);
    report({ at: new Date(nowMs).toISOString(), bot: record.profile.name, persona: record.profile.persona, reason: "manual", recovery: toHome ? "home" : "move", strike: 0, to, needsALook: false, ...snapshot(record, nowMs), x: at.getX(), y: at.getY(), z: at.getZ() });
    return to;
  }

  /**
   * Server custom (kofi, 2026-11-23): a task that gave up by itself (a quest step or shopping trip that
   * failed): logged as a problem like the watchdog's own, so it shows on the Problems tab. No recovery:
   * the bot already moves on. `details` ({ why, quest, step }) are kept on the incident.
   */
  function noteProblem(record, reason, details = {}, nowMs = Date.now()) {
    if (!record?.player) return;
    watchOf(record, nowMs);
    const incident = {
      at: new Date(nowMs).toISOString(), bot: record.profile.name, persona: record.profile.persona, reason,
      recovery: "gave up", strike: 0, to: null, needsALook: false, ...snapshot(record, nowMs), ...details, quiet: true,
    };
    report(incident);
    actions.onProblem?.(record, incident);
  }

  return { check, notePlan, forgivePlan, manualReset, noteProblem, summary, nearestSafeSpot, LOG_PATH, SUMMARY_PATH };
}

module.exports = { createWatchdog, totalXp };
