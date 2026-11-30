"use strict";

/**
 * Server custom (kofi, 2026-11-25): Magic by High Alchemy for the progressive bots (activity magic_alching).
 *
 * Kofi: "make sure they don't alch their items, only items they don't need or a bunch of items they've bought from
 * the GE for alch profit". What it alchs is asked of the progressive plugin ("progressive:alch-list" { player, list }):
 * what its bank clean-up would sell (outgrown gear, spare copies, loot it has no use for) and the items it bought at
 * the GE to alch at a profit. One cast every ALCH_TICKS (as a player: the spell's own delay), a nature rune and 5 fire
 * runes (none with a fire staff) each, 65 Magic XP, the item's high alch value in coins to its bank
 * (EarnedGear.highAlch), with the spell's animation and graphic. It stands where it is (the GE after a trip, mostly).
 * Ends when there's nothing left to alch, no runes, or after MAX_MS; success when it gained Magic XP.
 */

const EarnedGear = require("../../lib/EarnedGear.PlayerBots");
const { playerState } = require("../ActionState.PlayerBots");

const ALCH_TICKS = 5;
const MAX_MS = 25 * 60 * 1000;
const ANIMATION = 713;
const GRAPHIC = 113;

function createAlchAction(spec, world) {
  const core = world.core;
  const emit = (name, request) => {
    world.emitCustomEvent?.(name, request);
    return request;
  };
  const magicXp = (player) => Number(player.getSkillManager().getExperience?.(core.Skill.MAGIC) ?? 0);
  const stateFor = (player) => playerState(action, player, () => ({ since: 0, startXp: 0, ticks: 0, casts: 0, reason: null }));

  const action = {
    id: "alch",
    update(ctx) {
      const { player, nowMs } = ctx;
      const bot = stateFor(player);
      if (!bot.since) {
        bot.since = nowMs;
        bot.startXp = magicXp(player);
        bot.ticks = 0;
        bot.casts = 0;
        try {
          player.getMovementQueue?.()?.reset?.();
        } catch {
          // standing still is cosmetic
        }
      }
      const done = () => {
        const gained = magicXp(player) > bot.startXp;
        bot.since = 0;
        return gained ? "success" : "failed";
      };
      if (nowMs - bot.since > MAX_MS) return done();
      if (++bot.ticks % ALCH_TICKS !== 0) return "running";
      if (EarnedGear.alchCasts(player) <= 0) { bot.reason = "no runes"; return done(); }
      const list = emit("progressive:alch-list", { player, list: [] }).list ?? [];
      const next = list.find(([id, amount]) => Number.isInteger(id) && amount > 0);
      if (!next) { bot.reason = "nothing to alch"; return done(); }
      const result = EarnedGear.highAlch(player, [[next[0], 1]]);
      if (result.casts <= 0) { bot.reason = "the alch did nothing"; return done(); }
      bot.casts += result.casts;
      bot.castAt = nowMs;
      try {
        player.performAnimation?.(new core.Animation(ANIMATION));
        if (core.Graphic) player.performGraphic?.(new core.Graphic(GRAPHIC, 100));
      } catch {
        // the cast still counts
      }
      emit("progressive:alched", { player, id: next[0], coins: result.coins });
      return "running";
    },
    stop(ctx) {
      const bot = stateFor(ctx.player);
      bot.since = 0;
    },
    madeProgress(ctx) {
      const bot = stateFor(ctx.player);
      return Boolean(bot.since) && Date.now() - (bot.castAt ?? bot.since) < 60000;
    },
    describe(ctx) {
      const bot = stateFor(ctx.player);
      return bot.since ? `high alching (${bot.casts} cast${bot.casts === 1 ? "" : "s"})` : `alching${bot.reason ? ` stopped: ${bot.reason}` : ""}`;
    },
  };
  return action;
}

module.exports = { createAlchAction };
