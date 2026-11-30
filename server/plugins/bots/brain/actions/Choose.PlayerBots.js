"use strict";

const { playerState } = require("../ActionState.PlayerBots");
const { clearMovementRequest } = require("../../behaviours/navigation/Navigation.PlayerBots");
// Server custom (kofi, 2026-11-22): a bot saving up for gear (progressive) favours selling.
const PREFER_SELL_ATTRIBUTE = "bot:prefer-sell";
const PREFER_SELL_FACTOR = 8;
// Server custom (kofi, 2026-11-22): "bot:prefer-action" (e.g. "cook": a progressive bot with no
// food cooks its catch) favours an option holding that action.
const PREFER_ACTION_ATTRIBUTE = "bot:prefer-action";
const holds = (specs, type) => (specs ?? []).some((entry) => entry?.type === type ||
  (entry?.type === "choose" && (entry.options ?? []).some((option) => holds(option.actions, type))));
const sells = (specs) => (specs ?? []).some((entry) => entry?.type === "sellItems" ||
  (entry?.type === "choose" && (entry.options ?? []).some((option) => sells(option.actions))));

/**
 * Weighted choice between short action lists, re-rolled every time the action
 * starts, then run in order. Lets one activity vary what a bot does at a step,
 * e.g. on a full inventory: bank, drop, sell, or smelt then bank/sell/drop.
 *
 * JSON: { "type": "choose", "options": [ { "weight": 2, "actions": [ ... ] }, ... ] }
 */
function createChooseAction(spec, compileAction) {
  const options = (spec.options ?? [])
    .map((option) => ({
      weight: Math.max(0, Number(option.weight ?? 1)),
      sells: sells(option.actions),
      specs: option.actions ?? [],
      actions: (option.actions ?? []).map(compileAction),
    }))
    .filter((option) => option.weight > 0 && option.actions.length > 0);
  if (!options.length) {
    throw new Error("[bot activities] choose needs options with a weight and actions");
  }
  const totalWeight = options.reduce((sum, option) => sum + option.weight, 0);
  const stateFor = (player) => playerState(action, player, () => ({ option: null, index: 0 }));
  const current = (bot) => bot.option?.actions[bot.index] ?? null;

  const action = {
    id: "choose",
    update(ctx) {
      const bot = stateFor(ctx.player);
      if (!bot.option) {
        const preferSell = ctx.player.getAttribute?.(PREFER_SELL_ATTRIBUTE) === true;
        const preferAction = ctx.player.getAttribute?.(PREFER_ACTION_ATTRIBUTE) ?? null;
        const weightOf = (option) => option.weight *
          (preferAction && holds(option.specs, preferAction) ? PREFER_SELL_FACTOR * 2 : preferSell && option.sells ? PREFER_SELL_FACTOR : 1);
        let roll = Math.random() * options.reduce((sum, option) => sum + weightOf(option), 0);
        bot.option = options.find((option) => (roll -= weightOf(option)) < 0) ?? options[options.length - 1];
        bot.index = 0;
      }
      const step = current(bot);
      const result = step.update(ctx);
      if (result === "success") {
        step.stop?.(ctx);
        // As between brain actions: the next step must not inherit this one's walk,
        // nor an interface it left open (busy() would stall it).
        clearMovementRequest(ctx.player);
        if (Number(ctx.player.getInterfaceId?.() ?? -1) > 0) ctx.player.getPacketSender?.()?.sendInterfaceRemoval?.();
        bot.index += 1;
        if (bot.index < bot.option.actions.length) {
          return "running";
        }
        bot.option = null;
        return "success";
      }
      if (result === "failed") {
        step.stop?.(ctx);
        bot.option = null;
      }
      return result;
    },
    stop(ctx) {
      const bot = stateFor(ctx.player);
      current(bot)?.stop?.(ctx);
      bot.option = null;
    },
    madeProgress(ctx) {
      return current(stateFor(ctx.player))?.madeProgress?.(ctx) === true;
    },
    describe(ctx) {
      const step = current(stateFor(ctx.player));
      return step?.describe?.(ctx) ?? `choose -> ${step?.id ?? "next roll"}`;
    },
  };
  return action;
}

module.exports = {
  createChooseAction,
};
