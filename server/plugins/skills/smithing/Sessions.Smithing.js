/**
 * Smithing's make-X loops (smelting, anvil work, cannonballs): one task ticks every player's
 * session. Each cycle starts `firstDelay` ticks after the session (then every `interval`
 * ticks, or `interval(player)` read as each cycle opens): `begin(player)` runs the cycle's
 * opening (a message, the animation), and
 * `step(player)` makes the item `finishDelay` ticks later. Either returning false ends the
 * session, as do `remaining` running out and the player moving, dying or logging out.
 */
const Core = require("./Core.Smithing");
const { pauseForLevelUp, actionInterval } = require("../SkillActions");

const SESSIONS = new Map();
/** Other per-tick work (closing menus a player walked away from). */
const EVERY_TICK = [];
let tick = 0;

function start(player, { type, skill = null, remaining, interval, firstDelay = 0, finishDelay = 0, begin, step, onStop }) {
  stop(player, false);
  // Watchdog (2026-11-26 20:10, temporary): whether a bot's session starts at all ("station produced nothing").
  if (player?.isPlayerBot?.() === true) console.warn(`[smithing] bot ${player.getUsername?.()} session (${type}) started, ${remaining} to make`);
  SESSIONS.set(player, {
    type, skill, remaining, interval, finishDelay, begin, step, onStop,
    // Movement before admission (such as approaching a furnace) belongs to the old action.
    startedTick: tick,
    asked: remaining,
    freeAtStart: player.getInventory().getFreeSlots(),
    startLocation: player.getLocation().clone(),
    // The task's next run is the tick the session started on (offset 0).
    nextCycle: tick + 1 + firstDelay,
    finishAt: null,
  });
}

/**
 * A one-off timed action (godsword or shield repairs): `steps` run at their tick offsets from
 * now (offset 0 is this tick); walking off cancels the rest.
 */
function timeline(player, type, steps) {
  const ordered = [...steps].sort((a, b) => a.at - b.at);
  start(player, {
    type,
    remaining: 1,
    interval: 1,
    begin: () => true,
    step: (actor) => {
      const session = SESSIONS.get(actor);
      session.elapsed = (session.elapsed ?? -1) + 1;
      while (ordered.length && ordered[0].at <= session.elapsed) {
        if (ordered.shift().run(actor) === false) return false;
      }
      if (ordered.length) session.remaining++;
      return true;
    },
  });
}

function stop(player, resetAnimation = true) {
  const session = SESSIONS.get(player);
  if (!session) return;
  // Watchdog (2026-11-26 19:05): who stops a bot's session before it made anything (the 18:30 lines came only after
  // the job had already failed, so the stop is from somewhere else; no line at all means it never started).
  if (player?.isPlayerBot?.() === true && !session.madeAny) {
    console.warn(`[smithing] bot ${player.getUsername?.()} session (${session.type}) stopped with nothing made, ${tick - (session.startedTick ?? tick)} tick(s) in: ${new Error().stack.split("\n").slice(2, 6).map((line) => line.trim().replace(/^at /, "").replace(/\(.*[\\/]/, "(")).join(" < ")}`);
  }
  // Watchdog (2026-11-26 21:15, temporary): how every bot session ends: steps that returned true, and the inventory.
  if (player?.isPlayerBot?.() === true) {
    console.warn(`[smithing] bot ${player.getUsername?.()} session (${session.type}) ended: ${session.steps ?? 0} step(s) ok of ${session.asked}, ${tick - (session.startedTick ?? tick)} tick(s), free slots ${session.freeAtStart} -> ${player.getInventory().getFreeSlots()}`);
  }
  SESSIONS.delete(player);
  session.onStop?.(player);
  if (resetAnimation) player.performAnimation(Core.Animation.DEFAULT_RESET_ANIMATION);
}

function typeOf(player) {
  return SESSIONS.get(player)?.type ?? null;
}

function pause(event) {
  pauseForLevelUp(event, SESSIONS, (player) => stop(player, false));
}

function everyTick(fn) {
  EVERY_TICK.push(fn);
}

function advance(player, session) {
  if (session.finishAt == null && tick >= session.nextCycle) {
    // Content may work faster ("skills:action-interval", by the session's type: a league relic's 2-tick smelting).
    const pace = typeof session.interval === "function" ? session.interval(player) : session.interval;
    session.nextCycle = tick + actionInterval(Core.api, player, session.skill ?? Core.Skill.SMITHING, session.type, pace);
    if (session.begin && !session.begin(player)) return false;
    session.finishAt = tick + session.finishDelay;
  }
  if (session.finishAt == null || tick < session.finishAt) return true;
  session.finishAt = null;
  // Content may make several items in the one cycle ("skills:actions-per-cycle", a league relic's all at once).
  const actions = require("./Common.Smithing").actionsPerCycle(player, session.skill ?? Core.Skill.SMITHING, session.type);
  for (let done = 0; done < actions; done++) {
    if (!session.step(player)) {
      if (done === 0) return false;
      stop(player, false);
      return true;
    }
    session.madeAny = true;
    session.steps = (session.steps ?? 0) + 1;
    if (--session.remaining <= 0) {
      stop(player, false);
      return true;
    }
  }
  return true;
}

/** Runs one tick. Sessions started during the tick's packets get their opening this tick. */
function process() {
  tick++;
  // Watchdog (2026-11-26 21:05, temporary): proof that this task is alive and how many sessions it holds.
  if (tick % 500 === 0) console.warn(`[smithing] task tick ${tick}, ${SESSIONS.size} session(s)`);
  for (const fn of EVERY_TICK) fn();
  for (const [player, session] of SESSIONS) {
    if (!player?.isRegistered?.() || player.getHitpoints() <= 0) {
      stop(player, false);
      continue;
    }
    // A one-step route can drain between task ticks, so the queue alone misses the walk.
    // Server custom (kofi, 2026-11-24): a bot's walk up to the furnace can take one last step after the menu is
    // answered, which stopped every bot's smelting ("The selected station produced nothing"): a bot that has only
    // stepped a tile and stands still again keeps going, from where it now stands.
    const botStep = player.isPlayerBot?.() === true && player.getMovementQueue().size() === 0 && player.getForceMovement() == null
      && player.getLocation().getZ() === session.startLocation.getZ()
      && Math.max(Math.abs(player.getLocation().getX() - session.startLocation.getX()), Math.abs(player.getLocation().getY() - session.startLocation.getY())) <= 1;
    if (botStep && !player.getLocation().equals(session.startLocation)) session.startLocation = player.getLocation().clone();
    if (!botStep && (player.getMovementQueue().size() > 0 || player.getForceMovement() != null ||
        !player.getLocation().equals(session.startLocation))) {
      // Watchdog (2026-11-26 18:35): why a bot's smelting or smithing stops, in the server log (as cooking's botStop).
      if (player.isPlayerBot?.() === true) console.warn(`[smithing] bot ${player.getUsername?.()} stopped (${session.type}): moved (queue ${player.getMovementQueue().size()}, at ${player.getLocation().getX()},${player.getLocation().getY()} from ${session.startLocation.getX()},${session.startLocation.getY()})`);
      stop(player);
      continue;
    }
    // Watchdog (2026-11-26 21:05, temporary): a bot's session 20 ticks old with nothing made: its state.
    if (player.isPlayerBot?.() === true && !session.madeAny && tick - (session.startedTick ?? tick) === 20) {
      console.warn(`[smithing] bot ${player.getUsername?.()} session (${session.type}) 20 ticks old, nothing made: tick ${tick}, nextCycle ${session.nextCycle}, finishAt ${session.finishAt}, remaining ${session.remaining}, paused ${session.levelUpPaused === true}, interval ${typeof session.interval === "function" ? session.interval(player) : session.interval}, finishDelay ${session.finishDelay}`);
    }
    if (session.levelUpPaused) continue;
    if (!advance(player, session)) {
      if (player.isPlayerBot?.() === true && !session.madeAny) console.warn(`[smithing] bot ${player.getUsername?.()} stopped (${session.type}): begin or step refused before anything was made`);
      stop(player);
    }
  }
}

function createTask() {
  class SmithingTask extends Core.Task {
    constructor() {
      super(1);
    }

    execute() {
      process();
    }
  }
  return new SmithingTask();
}

function startTask() {
  Core.api.getTaskManager().submit(createTask());
}

module.exports = function attach(api) {
  api.onServerStartup(startTask);
};

Object.assign(module.exports, { start, stop, pause, typeOf, everyTick, timeline });
