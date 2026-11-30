"use strict";

/**
 * Server custom (kofi, 2026-11-25): Prayer at the Chaos Temple's altar in the Wilderness (level 38) for the progressive
 * bots (activity prayer_chaos_altar). Kofi: "for now let them use wildy chaos altar ... the auto walk knows how to get
 * there". The bot takes a bag of its best bones out of its bank (bought at the GE by its Prayer supplies), sets its land
 * open to the Wilderness for the trip ("progressive:wild-open", Progressive's area limit), walks there through Auto-skill's
 * route planner (autoskill:managed-work "walk"; tablets and spells on the way, none inside the Wilderness), uses the
 * bones on the altar (an ordinary item-on-object click: BoneAltars offers one every 4 ticks, 3.5x XP, half kept), and
 * when the bones are gone walks back out to Edgeville and shuts its land again. Fails at once without 10+ bones.
 */

const EarnedGear = require("../../lib/EarnedGear.PlayerBots");
const { playerState } = require("../ActionState.PlayerBots");

const ALTAR = { x: 2947, y: 3820, z: 0 };
const STAND = { x: 2949, y: 3820, z: 0 };
const OUT = { x: 3094, y: 3491, z: 0 }; // Edgeville bank, out of the Wilderness
const WILD_OPEN = "progressive:wild-open";
const MAX_MS = 25 * 60 * 1000;
const NO_XP_MS = 60 * 1000;
const INVENTORY_WIDGET = 3214; // the inventory, as Auto-skill's own item clicks (farm.js, driver.js)
// Best first; superior dragon bones need 70 Prayer to offer.
const BONES = [["SUPERIOR_DRAGON_BONES", 70], ["DRAGON_BONES", 1], ["WYVERN_BONES", 1], ["DAGANNOTH_BONES", 1], ["LAVA_DRAGON_BONES", 1],
  ["BABYDRAGON_BONES", 1], ["JOGRE_BONES", 1], ["BIG_BONES", 1], ["BAT_BONES", 1], ["BONES", 1]];

/** Its best bones with at least `least` owned: { id, total } or null. */
function bestBones(player, core, least = 10) {
  const prayer = player.getSkillManager().getMaxLevel(core.Skill.PRAYER);
  for (const [key, level] of BONES) {
    const id = core.ItemIdentifiers?.[key];
    if (!Number.isInteger(id) || prayer < level) continue;
    const total = EarnedGear.total(player, id);
    if (total >= least) return { id, total };
  }
  return null;
}

function createChaosAltarAction(spec, world) {
  const core = world.core;
  const managed = (player, action, options = {}) => {
    const request = { ...options, action, player };
    world.emitCustomEvent?.("autoskill:managed-work", request);
    return request;
  };
  const prayerXp = (player) => Number(player.getSkillManager().getExperience?.(core.Skill.PRAYER) ?? 0);
  const stateFor = (player) => playerState(action, player, () => ({ phase: null, since: 0, bones: null, startXp: 0, xp: 0, xpAt: 0, walking: false, reason: null }));
  const near = (player, at, reach) => {
    const here = player.getLocation();
    return here.getZ() === at.z && Math.max(Math.abs(here.getX() - at.x), Math.abs(here.getY() - at.y)) <= reach;
  };
  let altarId = null;
  const altarObject = () => {
    if (altarId === null) {
      try {
        altarId = core.CacheDefinitions?.getObjId?.("chaosaltar") ?? -1;
      } catch {
        altarId = -1;
      }
    }
    return altarId;
  };

  /** Walks to `to` (Auto-skill's planner): "walking", "arrived" or "failed". */
  function walkTo(player, bot, to, name, reach) {
    if (near(player, to, reach)) return "arrived";
    if (!bot.walking) {
      const started = managed(player, "walk", { at: to, name, reach });
      if (started.reason || !started.running) {
        bot.reason = started.reason ?? "couldn't set off";
        return "failed";
      }
      bot.walking = true;
      return "walking";
    }
    const query = managed(player, "query");
    if (query.running) return "walking";
    bot.walking = false;
    if (near(player, to, reach + 2)) return "arrived";
    bot.reason = query.reason ?? "didn't get there";
    return "failed";
  }

  function pack(player, bones) {
    const inventory = player.getInventory();
    for (const item of inventory.getItems()) {
      const id = item?.getId?.();
      if (Number.isInteger(id) && id >= 0 && id !== bones && item.getAmount() > 0) EarnedGear.bankAll(player, id);
    }
    EarnedGear.withdraw(player, bones, 27);
  }

  function finish(player, bot, result) {
    if (bot.walking) managed(player, "stop");
    player.setAttribute?.(WILD_OPEN, false);
    bot.phase = null;
    bot.walking = false;
    return result;
  }

  const action = {
    id: "chaosAltar",
    update(ctx) {
      const { player, nowMs } = ctx;
      const bot = stateFor(player);
      if (!bot.phase) {
        const best = bestBones(player, core);
        if (!best) {
          bot.reason = "fewer than 10 bones";
          return "failed";
        }
        bot.bones = best.id;
        pack(player, best.id);
        if (player.getInventory().getAmount(best.id) <= 0) {
          bot.reason = "couldn't take its bones out";
          return "failed";
        }
        player.setAttribute?.(WILD_OPEN, true);
        bot.phase = "there";
        bot.since = nowMs;
        bot.startXp = prayerXp(player);
        bot.xp = bot.startXp;
        bot.xpAt = nowMs;
      }
      if (nowMs - bot.since > MAX_MS) bot.phase = "out";
      if (bot.phase === "there") {
        const walking = walkTo(player, bot, STAND, "the Chaos Temple", 3);
        if (walking === "walking") return "running";
        if (walking === "failed") return finish(player, bot, "failed");
        bot.phase = "offer";
        bot.xpAt = nowMs;
        bot.clickedAt = 0;
      }
      if (bot.phase === "offer") {
        const xp = prayerXp(player);
        if (xp > bot.xp) {
          bot.xp = xp;
          bot.xpAt = nowMs;
        }
        const inventory = player.getInventory();
        const slot = inventory.getItems().findIndex((item) => item?.getId?.() === bot.bones && item.getAmount() > 0);
        if (slot < 0) {
          bot.phase = "out";
        } else if (nowMs - bot.xpAt > 6000 && nowMs - (bot.clickedAt ?? 0) > 6000) {
          // Not offering (just arrived, or the loop stopped): the bones used on the altar, as a player does.
          bot.clickedAt = nowMs;
          const sent = core.dispatchClientMessages?.(player, [{ type: "item_on_object", objectId: altarObject(), x: ALTAR.x, y: ALTAR.y,
            itemId: bot.bones, slot, widgetId: INVENTORY_WIDGET }]);
          if (sent === false) bot.reason = "the click didn't go";
          if (nowMs - bot.xpAt > NO_XP_MS) bot.phase = "out";
          return "running";
        } else {
          return "running";
        }
      }
      if (bot.phase === "out") {
        const walking = walkTo(player, bot, OUT, "Edgeville", 4);
        if (walking === "walking" && nowMs - bot.since < MAX_MS + 10 * 60 * 1000) return "running";
        return finish(player, bot, prayerXp(player) > bot.startXp ? "success" : "failed");
      }
      return "running";
    },
    stop(ctx) {
      const bot = stateFor(ctx.player);
      finish(ctx.player, bot, "failed");
    },
    madeProgress(ctx) {
      const bot = stateFor(ctx.player);
      return Boolean(bot.phase) && (bot.walking || Date.now() - bot.xpAt < NO_XP_MS);
    },
    describe(ctx) {
      const bot = stateFor(ctx.player);
      return bot.phase ? `chaos altar: ${bot.phase === "there" ? "walking to the temple" : bot.phase === "offer" ? "offering bones" : "walking out"}`
        : `chaos altar${bot.reason ? ` stopped: ${bot.reason}` : ""}`;
    },
  };
  return action;
}

module.exports = { createChaosAltarAction, bestBones, WILD_OPEN };
