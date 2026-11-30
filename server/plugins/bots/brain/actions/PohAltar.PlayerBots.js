"use strict";

/**
 * Server custom (kofi, 2026-11-24): Prayer at Kofi's house altar for the progressive bots (activity poh_prayer). While
 * he has his house loaded (open to guests), a bot with bones (bag or bank) goes in as a guest and offers them at his
 * altar (gilded: 350% with both burners, which are always lit), and leaves by the portal when they run out. While the
 * house isn't loaded the action fails at once and the planner picks something else (Auto-skill's Prayer).
 * Whose house: the bot's "bot:poh-owner" (bot-progressive.json poh.owner).
 */

const EarnedGear = require("../../lib/EarnedGear.PlayerBots");
const { playerState } = require("../ActionState.PlayerBots");

// Best first: the bones it offers are the best it has.
const BONES = ["SUPERIOR_DRAGON_BONES", "DAGANNOTH_BONES", "LAVA_DRAGON_BONES", "HYDRA_BONES", "DRAKE_BONES", "WYVERN_BONES",
  "DRAGON_BONES", "WYRM_BONES", "OURG_BONES", "BABYDRAGON_BONES", "BIG_BONES", "BONES"];
const NO_XP_MS = 3 * 60000;
const MAX_MS = 30 * 60 * 1000;
const NOTED_TRIP = 500;

function createPohAltarAction(spec, world) {
  const core = world.core;
  const I = core.ItemIdentifiers ?? {};
  const bonesIds = BONES.map((name) => I[name]).filter(Number.isInteger);
  const emit = (name, request) => {
    world.emitCustomEvent?.(name, request);
    return request;
  };
  const prayerXp = (player) => Number(player.getSkillManager().getExperience?.(core.Skill.PRAYER) ?? 0);
  const inHouse = (player) => player.getPrivateArea?.()?.constructor?.name === "PlayerHouseInstance";
  const stateFor = (player) => playerState(action, player, () => ({ started: false, bones: null, xp: 0, startXp: 0, xpAt: 0, since: 0, reason: null }));

  function leave(player) {
    if (inHouse(player)) emit("construction:guest-leave", { player });
  }

  const managed = (player, act, options = {}) => emit("autoskill:managed-work", { ...options, action: act, player });

  /** Its bones out of the bank: a bag of them, the rest noted, and Phials' 5 coins each to un-note them. */
  function pack(player, bones) {
    for (const item of player.getInventory().getItems()) {
      const id = item?.getId?.();
      if (Number.isInteger(id) && id >= 0 && id !== bones && id !== I.COINS && item.getAmount() > 0) EarnedGear.bankAll(player, id);
    }
    const note = core.CacheDefinitions?.getItem?.(bones)?.note;
    const total = EarnedGear.total(player, bones);
    if (Number.isInteger(note) && note >= 0 && total > 25) {
      const noted = Math.min(NOTED_TRIP, total - 25);
      let left = noted;
      for (const bank of EarnedGear.bankTabs?.(player) ?? []) {
        const take = Math.min(left, bank.getAmount?.(bones) ?? 0);
        if (take <= 0) continue;
        bank.deleteNumber(bones, take);
        left -= take;
      }
      if (noted - left > 0) player.getInventory().adds(note, noted - left);
      const coins = (noted - left) * 5;
      if (Number.isInteger(I.COINS) && player.getInventory().getAmount(I.COINS) < coins) EarnedGear.withdraw(player, I.COINS, coins);
    }
    EarnedGear.withdraw(player, bones, 25);
    player.getInventory().refreshItems?.();
  }

  const action = {
    id: "pohAltar",
    update(ctx) {
      const { player, nowMs } = ctx;
      const bot = stateFor(player);
      const owner = player.getAttribute?.("bot:poh-owner");
      if (!owner) { bot.reason = "no house to use"; return "failed"; }
      if (bot.started) {
        const xp = prayerXp(player);
        if (xp > bot.xp) { bot.xp = xp; bot.xpAt = nowMs; }
        const query = managed(player, "query");
        if (query.running && nowMs - bot.since < MAX_MS) return "running";
        if (query.running) managed(player, "stop");
        bot.started = false;
        leave(player);
        if (prayerXp(player) > bot.startXp) return "success";
        bot.reason = query.reason ?? "no XP";
        return "failed";
      }
      const bones = bonesIds.find((id) => EarnedGear.total(player, id) > 0);
      if (bones == null) { bot.reason = "no bones"; return "failed"; }
      pack(player, bones);
      const entered = emit("construction:guest-altar", { player, ownerName: owner, itemId: bones, offer: false, handled: false, refused: null });
      if (!entered.handled) { bot.reason = entered.refused ?? "the house isn't open"; return "failed"; }
      const started = managed(player, "start", { key: `altar:${bones}` });
      if (started.reason || !started.running) { leave(player); bot.reason = started.reason ?? "Auto-skill didn't start"; return "failed"; }
      Object.assign(bot, { started: true, bones, xp: prayerXp(player), startXp: prayerXp(player), xpAt: nowMs, since: nowMs, reason: null });
      world.emitCustomEvent?.("bots:progress-note", { player, text: `Offering ${core.ItemDefinition?.forId?.(bones)?.getName?.() ?? "bones"} at ${owner}'s altar (Auto-skill)` });
      return "running";
    },
    stop(ctx) {
      const bot = stateFor(ctx.player);
      if (bot.started) { managed(ctx.player, "stop"); leave(ctx.player); }
      bot.started = false;
    },
    madeProgress(ctx) {
      const bot = stateFor(ctx.player);
      return bot.started && Date.now() - bot.xpAt < NO_XP_MS;
    },
    describe(ctx) {
      const bot = stateFor(ctx.player);
      const name = bot.bones != null ? core.ItemDefinition?.forId?.(bot.bones)?.getName?.() ?? "bones" : "bones";
      return bot.started ? `offering ${String(name).toLowerCase()} at ${ctx.player.getAttribute?.("bot:poh-owner")}'s altar` : `poh altar${bot.reason ? ` note=${bot.reason}` : ""}`;
    },
  };
  return action;
}

module.exports = { createPohAltarAction };
