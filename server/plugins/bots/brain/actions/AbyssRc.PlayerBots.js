"use strict";

/**
 * Server custom (kofi, 2026-11-25): Runecrafting through the Abyss for the progressive bots (activity
 * runecrafting_abyss). Kofi: "add the abyss, we are opening wildy now. get this working 100%". The doc's plan:
 *
 *   1  out of its bank: a teleport tablet (the way out, every trip; without one it isn't offered) and pure essence;
 *   2  the Wilderness opened for the trip ("progressive:wild-open"), walked (Auto-skill's planner) from wherever it
 *      is to the Mage of Zamorak north of the Edgeville ditch (level 5), and his Teleport clicked (Runecrafting's
 *      own: the outer ring, prayer drained, skulled);
 *   3  through the outer ring by a Passage (no skill, never fails), the nearest one;
 *   4  through the rift of the best altar it may use (Law 54, Nature 44, Chaos 35, Cosmic 27 with Lost City);
 *   5  Craft-rune on that altar; the tablet broken to get out; the Wilderness shut again.
 *
 * Every click is the player's own (core.dispatchClientMessages): npc_option, object_option, inventory_action.
 * A step that doesn't happen within STEP_MS ends the trip (the tablet is still tried, to get out).
 */

const EarnedGear = require("../../lib/EarnedGear.PlayerBots");
const { playerState } = require("../ActionState.PlayerBots");

const MAGE = { x: 3106, y: 3556, z: 0 };
const MAGE_IDS = [3228];
const OUTER_LANDING = { x: 3063, y: 4824 };
const INNER = { x: 3039, y: 4834 };
const INNER_REACH = 10;
const ABYSS_BOX = { minX: 3000, maxX: 3080, minY: 4790, maxY: 4880 };
const WILD_OPEN = "progressive:wild-open";
const STEP_MS = 90 * 1000;
const INVENTORY_WIDGET = 3214;
const TABLETS = ["VARROCK_TELEPORT", "LUMBRIDGE_TELEPORT", "FALADOR_TELEPORT", "CAMELOT_TELEPORT"];
// [rift object key, rune key, Runecraft level, quest needed]
const RIFTS = [["LAW_RIFT", "LAW_RUNE", 54, null], ["NATURE_RIFT", "NATURE_RUNE", 44, null], ["CHAOS_RIFT", "CHAOS_RUNE", 35, null],
  ["COSMIC_RIFT", "COSMIC_RUNE", 27, "lost_city"]];

const cheb = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const tileOf = (location) => ({ x: location.getX(), y: location.getY(), z: location.getZ() });
const inAbyss = (tile) => tile.x >= ABYSS_BOX.minX && tile.x <= ABYSS_BOX.maxX && tile.y >= ABYSS_BOX.minY && tile.y <= ABYSS_BOX.maxY;

/** The tablet it would take out: an id or null. */
function tabletOf(player, core) {
  for (const key of TABLETS) {
    const id = core.ItemIdentifiers?.[key];
    if (Number.isInteger(id) && EarnedGear.total(player, id) > 0) return id;
  }
  return null;
}

/** The rift it would use: { rift, rune, level } or null. */
function riftFor(player, core, questDone) {
  const level = player.getSkillManager().getMaxLevel(core.Skill.RUNECRAFTING ?? core.Skill.RUNECRAFT);
  for (const [riftKey, runeKey, need, quest] of RIFTS) {
    const rift = core.ObjectIdentifiers?.[riftKey];
    const rune = core.ItemIdentifiers?.[runeKey];
    if (!Number.isInteger(rift) || !Number.isInteger(rune) || level < need) continue;
    if (quest && !questDone(player, quest)) continue;
    return { rift, rune, level: need };
  }
  return null;
}

function createAbyssRcAction(spec, world) {
  const core = world.core;
  const emit = (name, request) => {
    world.emitCustomEvent?.(name, request);
    return request;
  };
  const managed = (player, action, options = {}) => emit("autoskill:managed-work", { ...options, action, player });
  const questDone = (player, key) => emit("quest:is-complete", { player, key, complete: false }).complete === true;
  const click = (player, packet) => core.dispatchClientMessages?.(player, [packet]) !== false;
  const stateFor = (player) => playerState(action, player, () => ({ phase: null, at: 0, since: 0, rift: null, tablet: null, walking: false,
    clickedAt: 0, reason: null, startXp: 0 }));
  const rcSkill = () => core.Skill.RUNECRAFTING ?? core.Skill.RUNECRAFT;
  const rcXp = (player) => Number(player.getSkillManager().getExperience?.(rcSkill()) ?? 0);

  /** Map objects with one of `ids` within `radius` of `around` (its plane), nearest first. */
  function objectsNear(around, ids, radius) {
    const { MapObjects, RegionManager } = core;
    if (!MapObjects?.mapObjects) return [];
    const wanted = new Set(ids.filter(Number.isInteger));
    const found = [];
    try {
      RegionManager?.loadMapFiles?.(around.x, around.y);
    } catch {
      // the region is loaded already, or not at all
    }
    for (let x = around.x - radius; x <= around.x + radius; x++) {
      for (let y = around.y - radius; y <= around.y + radius; y++) {
        for (const object of MapObjects.mapObjects.get(MapObjects.getHash(x, y, around.z ?? 0)) ?? []) {
          if (!wanted.has(object.getId())) continue;
          const at = object.getLocation();
          if (at.getX() !== x || at.getY() !== y) continue;
          found.push({ id: object.getId(), x, y, distance: cheb({ x, y }, around) });
        }
      }
    }
    return found.sort((a, b) => a.distance - b.distance);
  }
  function objectsNamed(around, name, option, radius) {
    const { MapObjects, ObjectDefinition } = core;
    if (!MapObjects?.mapObjects) return [];
    const found = [];
    for (let x = around.x - radius; x <= around.x + radius; x++) {
      for (let y = around.y - radius; y <= around.y + radius; y++) {
        for (const object of MapObjects.mapObjects.get(MapObjects.getHash(x, y, around.z ?? 0)) ?? []) {
          const definition = ObjectDefinition?.forId?.(object.getId());
          if (definition?.getName?.() !== name || !(definition?.getInteractions?.() ?? []).includes(option)) continue;
          const at = object.getLocation();
          if (at.getX() !== x || at.getY() !== y) continue;
          found.push({ id: object.getId(), x, y, distance: cheb({ x, y }, around) });
        }
      }
    }
    return found.sort((a, b) => a.distance - b.distance);
  }

  function pack(player, bot) {
    const keep = new Set([bot.tablet, core.ItemIdentifiers?.PURE_ESSENCE].filter(Number.isInteger));
    for (const item of player.getInventory().getItems()) {
      const id = item?.getId?.();
      if (Number.isInteger(id) && id >= 0 && item.getAmount() > 0 && !keep.has(id)) EarnedGear.bankAll(player, id);
    }
    EarnedGear.withdraw(player, bot.tablet, 1);
    EarnedGear.withdraw(player, core.ItemIdentifiers.PURE_ESSENCE, 27 - 1);
  }

  function next(bot, phase, nowMs) {
    bot.phase = phase;
    bot.at = nowMs;
    bot.clickedAt = 0;
    bot.outFrom = null;
  }

  function breakTablet(player, bot) {
    const slot = player.getInventory().getItems().findIndex((item) => item?.getId?.() === bot.tablet && item.getAmount() > 0);
    if (slot < 0) return false;
    return click(player, { type: "inventory_action", slot, itemId: bot.tablet, widgetId: INVENTORY_WIDGET, option: "Break" });
  }

  function end(player, bot, result, reason = null) {
    if (bot.walking) managed(player, "stop");
    player.setAttribute?.(WILD_OPEN, false);
    bot.phase = null;
    bot.walking = false;
    if (reason) bot.reason = reason;
    return result;
  }

  const action = {
    id: "abyssRc",
    update(ctx) {
      const { player, nowMs } = ctx;
      const bot = stateFor(player);
      const here = tileOf(player.getLocation());
      if (!bot.phase) {
        bot.tablet = tabletOf(player, core);
        bot.rift = riftFor(player, core, questDone);
        if (!bot.tablet) return end(player, bot, "failed", "no teleport tablet to get out");
        if (!bot.rift) return end(player, bot, "failed", "no rift for its level");
        if (EarnedGear.total(player, core.ItemIdentifiers.PURE_ESSENCE) < 10) return end(player, bot, "failed", "fewer than 10 pure essence");
        pack(player, bot);
        if (player.getInventory().getAmount(bot.tablet) <= 0 || player.getInventory().getAmount(core.ItemIdentifiers.PURE_ESSENCE) <= 0) {
          return end(player, bot, "failed", "couldn't take its essence and tablet out");
        }
        bot.since = nowMs;
        bot.startXp = rcXp(player);
        player.setAttribute?.(WILD_OPEN, true);
        next(bot, "mage", nowMs);
      }
      const late = nowMs - bot.at > STEP_MS;
      if (bot.phase === "mage") {
        if (inAbyss(here)) { next(bot, "ring", nowMs); return "running"; }
        if (cheb(here, MAGE) > 6 || here.z !== 0) {
          if (!bot.walking) {
            const started = managed(player, "walk", { at: MAGE, name: "the Mage of Zamorak", reach: 3 });
            if (started.reason || !started.running) return end(player, bot, "failed", started.reason ?? "couldn't set off for the Mage");
            bot.walking = true;
            bot.at = nowMs;
            return "running";
          }
          const query = managed(player, "query");
          if (query.running) return nowMs - bot.at > 15 * 60 * 1000 ? end(player, bot, "failed", "the walk took too long") : "running";
          bot.walking = false;
          if (cheb(tileOf(player.getLocation()), MAGE) > 8) return end(player, bot, "failed", query.reason ?? "didn't reach the Mage");
          bot.at = nowMs;
        }
        if (nowMs - bot.clickedAt > 6000) {
          const npc = (core.World.getNpcsNear?.(player.getLocation(), 10, null) ?? [])
            .find((candidate) => MAGE_IDS.includes(candidate.getId?.()) || candidate.getCurrentDefinition?.(player)?.getName?.() === "Mage of Zamorak");
          const actions = npc?.getCurrentDefinition?.(player)?.getActions?.() ?? [];
          const option = actions.indexOf("Teleport");
          if (!npc || option < 0) return late ? end(player, bot, "failed", "no Mage of Zamorak to teleport with") : "running";
          bot.clickedAt = nowMs;
          click(player, { type: "npc_option", index: npc.getIndex(), clickType: option + 1 });
        }
        return late ? end(player, bot, "failed", "the Mage didn't teleport it") : "running";
      }
      if (bot.phase === "ring") {
        if (cheb(here, INNER) <= INNER_REACH) { next(bot, "rift", nowMs); return "running"; }
        if (!inAbyss(here)) { breakTablet(player, bot); return end(player, bot, "failed", "left the Abyss"); }
        if (nowMs - bot.clickedAt > 8000) {
          const passage = objectsNear(here, [core.ObjectIdentifiers?.PASSAGE_4], 30)[0];
          if (!passage) { breakTablet(player, bot); return end(player, bot, "failed", "no passage into the inner ring"); }
          bot.clickedAt = nowMs;
          click(player, { type: "object_option", id: passage.id, x: passage.x, y: passage.y, action: "Go-through" });
        }
        if (late) { breakTablet(player, bot); return end(player, bot, "failed", "couldn't get through the outer ring"); }
        return "running";
      }
      if (bot.phase === "rift") {
        if (!inAbyss(here)) { next(bot, "craft", nowMs); return "running"; }
        if (nowMs - bot.clickedAt > 6000) {
          const rift = objectsNear(here, [bot.rift.rift], 20)[0];
          if (!rift) { breakTablet(player, bot); return end(player, bot, "failed", "no rift there"); }
          bot.clickedAt = nowMs;
          click(player, { type: "object_option", id: rift.id, x: rift.x, y: rift.y, action: "Exit-through" });
        }
        if (late) { breakTablet(player, bot); return end(player, bot, "failed", "the rift didn't take it"); }
        return "running";
      }
      if (bot.phase === "craft") {
        const essence = player.getInventory().getAmount(core.ItemIdentifiers.PURE_ESSENCE);
        if (essence <= 0) { next(bot, "out", nowMs); return "running"; }
        if (nowMs - bot.clickedAt > 6000) {
          const altar = objectsNamed(here, "Altar", "Craft-rune", 20)[0];
          if (!altar) { breakTablet(player, bot); return end(player, bot, "failed", "no altar there"); }
          bot.clickedAt = nowMs;
          click(player, { type: "object_option", id: altar.id, x: altar.x, y: altar.y, action: "Craft-rune" });
        }
        if (late) next(bot, "out", nowMs);
        return "running";
      }
      if (bot.phase === "out") {
        if (cheb(here, bot.outFrom ?? here) > 15) {
          return end(player, bot, rcXp(player) > bot.startXp ? "success" : "failed", rcXp(player) > bot.startXp ? null : "crafted nothing");
        }
        if (nowMs - bot.clickedAt > 6000) {
          bot.outFrom = here;
          bot.clickedAt = nowMs;
          if (!breakTablet(player, bot)) return end(player, bot, rcXp(player) > bot.startXp ? "success" : "failed", "no tablet left to get out");
        }
        if (late) return end(player, bot, rcXp(player) > bot.startXp ? "success" : "failed", "the tablet didn't take it out");
        return "running";
      }
      return "running";
    },
    stop(ctx) {
      end(ctx.player, stateFor(ctx.player), "failed");
    },
    madeProgress(ctx) {
      const bot = stateFor(ctx.player);
      return Boolean(bot.phase) && (bot.walking || Date.now() - bot.at < STEP_MS);
    },
    describe(ctx) {
      const bot = stateFor(ctx.player);
      return bot.phase ? `abyss runecrafting: ${bot.phase}` : `abyss runecrafting${bot.reason ? ` stopped: ${bot.reason}` : ""}`;
    },
  };
  return action;
}

module.exports = { createAbyssRcAction, tabletOf, riftFor };
