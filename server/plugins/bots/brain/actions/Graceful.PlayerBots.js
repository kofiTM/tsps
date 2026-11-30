"use strict";

/**
 * Server custom (kofi, 2026-11-25): the Graceful outfit as an Agility goal for the progressive bots (activity
 * agility_graceful). Marks of Grace it picks up on the courses are saved (never sold, dropped or alched); once it has
 * enough for its next missing piece it walks to Grace in the Rogues' Den (Auto-skill's route planner, autoskill:managed-work
 * "walk") and buys every piece it can afford there, in the Wiki's order and prices (marks of grace; bag, then bank).
 * The pieces go to its bank. GRACEFUL lists the pieces; `nextPiece` is shared with the planner's gate.
 */

const EarnedGear = require("../../lib/EarnedGear.PlayerBots");
const { playerState } = require("../ActionState.PlayerBots");

const GRACE = { x: 3050, y: 4962, z: 1 };
const MAX_MS = 15 * 60 * 1000;
// [ItemIdentifiers key, marks] cheapest first (Wiki: Grace's Graceful Clothing).
const GRACEFUL = [["GRACEFUL_GLOVES", 30], ["GRACEFUL_HOOD", 35], ["GRACEFUL_BOOTS", 40], ["GRACEFUL_CAPE", 40], ["GRACEFUL_TOP", 55], ["GRACEFUL_LEGS", 60]];

/** The cheapest piece it doesn't own yet: { id, cost } or null. */
function nextPiece(player, core) {
  for (const [key, cost] of GRACEFUL) {
    const id = core.ItemIdentifiers?.[key];
    if (!Number.isInteger(id)) continue;
    const worn = (player.getEquipment?.()?.getAmount?.(id) ?? 0) > 0;
    if (!worn && EarnedGear.total(player, id) <= 0) return { id, cost, key };
  }
  return null;
}

function marksOf(player, core) {
  const mark = core.ItemIdentifiers?.MARK_OF_GRACE;
  return Number.isInteger(mark) ? EarnedGear.total(player, mark) : 0;
}

function createGracefulAction(spec, world) {
  const core = world.core;
  const managed = (player, action, options = {}) => {
    const request = { ...options, action, player };
    world.emitCustomEvent?.("autoskill:managed-work", request);
    return request;
  };
  const stateFor = (player) => playerState(action, player, () => ({ since: 0, walking: false, reason: null, bought: 0 }));
  const near = (player) => {
    const at = player.getLocation();
    return at.getZ() === GRACE.z && Math.max(Math.abs(at.getX() - GRACE.x), Math.abs(at.getY() - GRACE.y)) <= 4;
  };

  const action = {
    id: "graceful",
    update(ctx) {
      const { player, nowMs } = ctx;
      const bot = stateFor(player);
      const finish = (result, reason = null) => {
        if (bot.walking) managed(player, "stop");
        bot.since = 0;
        bot.walking = false;
        bot.reason = reason;
        return result;
      };
      if (!bot.since) {
        bot.since = nowMs;
        bot.bought = 0;
        const piece = nextPiece(player, core);
        if (!piece || marksOf(player, core) < piece.cost) return finish("failed", "not enough marks");
      }
      if (nowMs - bot.since > MAX_MS) return finish("failed", "took too long");
      if (!near(player)) {
        if (!bot.walking) {
          const started = managed(player, "walk", { at: GRACE, name: "Grace in the Rogues' Den", reach: 3 });
          if (started.reason || !started.running) return finish("failed", started.reason ?? "couldn't set off");
          bot.walking = true;
          return "running";
        }
        const query = managed(player, "query");
        if (query.running) return "running";
        bot.walking = false;
        if (!near(player)) return finish("failed", query.reason ?? "didn't get there");
      }
      // At Grace: every piece it can afford, cheapest first.
      const mark = core.ItemIdentifiers?.MARK_OF_GRACE;
      for (let piece = nextPiece(player, core); piece && marksOf(player, core) >= piece.cost; piece = nextPiece(player, core)) {
        if (EarnedGear.takeSome(player, mark, piece.cost) < piece.cost) break;
        EarnedGear.putAway(player, piece.id, 1);
        bot.bought += 1;
        world.emitCustomEvent?.("bots:progress-note", { player, text: `Bought ${core.ItemDefinition?.forId?.(piece.id)?.getName?.() ?? piece.key} from Grace (${piece.cost} marks of grace)` });
      }
      return finish(bot.bought > 0 ? "success" : "failed", bot.bought > 0 ? null : "bought nothing");
    },
    stop(ctx) {
      const bot = stateFor(ctx.player);
      if (bot.walking) managed(ctx.player, "stop");
      bot.since = 0;
      bot.walking = false;
    },
    madeProgress(ctx) {
      const bot = stateFor(ctx.player);
      return Boolean(bot.since) && bot.walking;
    },
    describe(ctx) {
      const bot = stateFor(ctx.player);
      return bot.since ? "going to Grace for Graceful" : `graceful${bot.reason ? ` stopped: ${bot.reason}` : ""}`;
    },
  };
  return action;
}

module.exports = { createGracefulAction, nextPiece, marksOf };
