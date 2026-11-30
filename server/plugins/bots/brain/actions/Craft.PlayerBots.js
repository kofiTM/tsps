"use strict";

/**
 * Server custom (kofi, 2026-11-23): Crafting for progressive bots, in and around Al Kharid.
 *
 * spec.method:
 *   leather    cowhides -> Ellis (Al Kharid tanner, "Trade", tan all soft leather) -> needle on the leather ->
 *              the best leather item its level allows (gloves 1, boots 7, cowl 9, vambraces 11, body 14, chaps 18).
 *   jewellery  gold bars (+ a cut gem from 20) and the mould -> the Al Kharid furnace -> the best gold or gem
 *              ring/necklace/amulet its level allows (gold ring 5 ... diamond necklace 56).
 *   gems       chisel on uncut sapphires (20), emeralds (27), rubies (34), diamonds (43).
 *
 * Materials and tools come out of its bank (EarnedGear.withdraw); what it lacks goes on its shopping list
 * (EarnedGear.stock, urgent) and the action fails, so the planner buys them at the GE. Everything goes
 * through the Crafting and Tanning plugins' own handlers, as a player's clicks would: the make menus are
 * answered (CreationMenu.execute, the jewellery interface's own button) instead of clicked.
 * "success" once the bag has nothing left to craft: the activity's next step banks the products.
 * Ironmen: no GE for leather, bars or gems, so the group is closed to them (bot-progressive.json).
 */

const path = require("path");
const { playerState } = require("../ActionState.PlayerBots");
const EarnedGear = require("../../lib/EarnedGear.PlayerBots");
const { clearMovementRequest, peekMovementRequest, requestMovement } = require("../../behaviours/navigation/Navigation.PlayerBots");

let PluginManager = null;
try {
  PluginManager = require(path.join(__dirname, "..", "..", "..", "..", "src", "main", "typescript", "elvarg", "plugins", "PluginManager")).PluginManager;
} catch {
  PluginManager = null;
}
let MapObjects = null;
try {
  MapObjects = require(path.join(__dirname, "..", "..", "..", "..", "src", "main", "typescript", "elvarg", "game", "entity", "impl", "object", "MapObjects")).MapObjects;
} catch {
  MapObjects = null;
}
let CRAFTING = null;
try {
  CRAFTING = require(path.join(__dirname, "..", "..", "..", "skills", "data", "crafting.json"));
} catch {
  CRAFTING = null;
}
let FURNACE_NAMES = new Set(["Furnace"]);
try {
  FURNACE_NAMES = new Set(require(path.join(__dirname, "..", "..", "..", "skills", "data", "furnaces.json")).names);
} catch {
  // the plain name
}

const NEEDLE = 1733;
const THREAD = 1734;
const COWHIDE = 1739;
const SOFT_LEATHER = 1741;
const CHISEL = 1755;
const GOLD_BAR = 2357;
const COINS = 995;
// Al Kharid: Ellis the tanner, the furnace (by the bank).
const ELLIS = { x: 3274, y: 3192, z: 0 };
const FURNACE = { x: 3275, y: 3186, z: 0 };
const TAN_ALL_SOFT = (324 << 16) | 124; // Tanning.plugin.js: row 0 (soft leather), option "All"
const GOLD_INTERFACE = 446;
const JEWELLERY_MENU_ATTRIBUTE = "crafting:jewellery-menu";
const MAKE_ALL = 28;
// F2P gems (crafting.json gems.recipes), cheapest first.
const F2P_GEMS = ["SAPPHIRE", "EMERALD", "RUBY", "DIAMOND"];
// What one trip carries: hides/leather/gems by the free slots; jewellery bars (with a gem each: half). Orders are
// one trip (27, or 13 with gems; 10 thread): bigger ones were more than a low-level bot could pay for.
const TOOL_SLOTS = 3;

const CLICK_MS = 3000;
const ARRIVE = 4;
const NO_PROGRESS_MS = 90000;
const IDLE_DONE_MS = 6000;

const tileOf = (loc) => ({ x: loc.getX(), y: loc.getY(), z: loc.getZ() });
const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

function createCraftAction(spec, world) {
  const core = world.core;
  const I = core.ItemIdentifiers ?? {};
  const Skill = core.Skill;
  const method = spec.method;
  const stateFor = (player) => playerState(action, player, () => ({
    lastClickAt: 0, walkTo: null, bestDistance: Infinity, closerAt: 0, moved: false, position: null, busyUntil: 0, lastXp: -1, idleSince: 0,
  }));
  const inventory = (player) => player.getInventory();
  const level = (player) => player.getSkillManager().getCurrentLevel(Skill.CRAFTING);
  const xpOf = (player) => Number(player.getSkillManager().getExperience?.(Skill.CRAFTING) ?? 0);

  // --- recipes from the Crafting plugin's data ---
  const leatherRecipes = () => (CRAFTING?.leather?.LEATHER ?? [])
    .map((recipe) => ({ id: I[recipe.item], level: recipe.level, leather: recipe.leather ?? 1 }))
    .filter((recipe) => Number.isInteger(recipe.id));
  const gemRecipes = () => (CRAFTING?.gems?.recipes ?? [])
    .filter((recipe) => F2P_GEMS.includes(recipe.cut))
    .map((recipe) => ({ uncut: I[recipe.uncut], cut: I[recipe.cut], level: recipe.level }))
    .filter((recipe) => Number.isInteger(recipe.uncut) && Number.isInteger(recipe.cut));
  /** Gold products the jewellery interface makes, F2P only: { id, level, mould, gem, button }. */
  const goldProducts = () => {
    const gold = CRAFTING?.gold;
    if (!gold) return [];
    const out = [];
    for (const type of gold.types ?? []) {
      if (!["ring", "necklace", "amulet"].includes(type.name)) continue;
      type.products.forEach(([item, needed], index) => {
        const gemName = gold.gems[index];
        if (gemName !== null && !F2P_GEMS.includes(gemName)) return;
        const id = I[item];
        const mould = I[type.mould];
        const gem = gemName === null ? null : I[gemName];
        if (!Number.isInteger(id) || !Number.isInteger(mould) || (gemName !== null && !Number.isInteger(gem))) return;
        out.push({ id, level: needed, mould, gem, button: (GOLD_INTERFACE << 16) | type.components[index] });
      });
    }
    return out;
  };

  function walk(player, bot, to, nowMs) {
    const here = tileOf(player.getLocation());
    const distance = here.z === to.z ? chebyshev(here, to) : Infinity;
    if (!bot.walkTo || bot.walkTo.x !== to.x || bot.walkTo.y !== to.y) {
      bot.walkTo = { x: to.x, y: to.y };
      bot.bestDistance = distance;
      bot.closerAt = nowMs;
    } else if (distance < bot.bestDistance) {
      bot.bestDistance = distance;
      bot.closerAt = nowMs;
    } else if (nowMs - bot.closerAt > NO_PROGRESS_MS) {
      return "stuck";
    }
    if (distance <= ARRIVE) return "there";
    if (!player.getMovementQueue().size() && !peekMovementRequest(player)) {
      requestMovement(player, to.x, to.y, { nowMs, z: to.z, reason: "brain_craft_walk", basicPather: true });
    }
    return "walking";
  }

  /** Busy making things (the plugin's make loop): XP still coming in, or an animation. */
  function busy(player, bot, nowMs) {
    const xp = xpOf(player);
    if (xp !== bot.lastXp) {
      bot.lastXp = xp;
      bot.idleSince = nowMs;
      bot.moved = true;
      return true;
    }
    if (Number(player.getAnimation?.()?.getId?.() ?? -1) >= 0) return true;
    return nowMs < bot.busyUntil || nowMs - bot.idleSince < IDLE_DONE_MS;
  }

  function slotOf(player, id) {
    return inventory(player).getItems().findIndex((item) => item?.getId?.() === id);
  }

  /** `tool` on `material` in the bag, then the make menu answered for `productId` (all of them). */
  function useOn(player, bot, tool, material, productId, nowMs) {
    if (nowMs - bot.lastClickAt < CLICK_MS || !PluginManager) return;
    const items = inventory(player).getItems();
    const a = slotOf(player, tool);
    const b = slotOf(player, material);
    if (a < 0 || b < 0) return;
    bot.lastClickAt = nowMs;
    bot.busyUntil = nowMs + 4000;
    PluginManager.emitItemOnItem({
      player, usedItem: items[a], usedItemId: tool, usedItemSlot: a,
      usedWithItem: items[b], usedWithItemId: material, usedWithItemSlot: b, handled: false,
    });
    const menu = player.getCreationMenu?.();
    if (menu) {
      player.getPacketSender().closeCreationMenu?.();
      const pick = menu.getItems().includes(productId) ? productId : menu.getItems()[0];
      menu.execute(pick, MAKE_ALL);
    }
  }

  /** Tools in the bag (from the bank); the ones it has none of are noted to buy. False when one is missing. */
  function tools(player, ids) {
    let all = true;
    for (const id of ids) {
      if (inventory(player).getAmount(id) > 0) continue;
      EarnedGear.withdraw(player, id, id === THREAD ? 30 : 1);
      if (inventory(player).getAmount(id) > 0) continue;
      EarnedGear.stock(player, `craft:${id}`, [id], { low: 1, buy: id === THREAD ? 10 : 1 });
      all = false;
    }
    return all;
  }

  /** Up to `amount` of `id` from the bank into the bag; when it has none at all, `buy` of it is noted. */
  function materials(player, id, amount, buy) {
    if (inventory(player).getAmount(id) <= 0) EarnedGear.withdraw(player, id, amount);
    const carried = inventory(player).getAmount(id);
    if (carried <= 0 && buy > 0) EarnedGear.stock(player, `craft:${id}`, [id], { low: 1, buy });
    return carried;
  }

  function nearNpc(player, name) {
    return (core.World.getNpcsNear?.(player.getLocation(), 12, player.getPrivateArea?.() ?? null) ?? [])
      .find((npc) => String((npc.getCurrentDefinition?.(player) ?? npc.getDefinition?.())?.getName?.() ?? "") === name) ?? null;
  }

  function furnaceNear(player) {
    if (!MapObjects) return null;
    const here = tileOf(player.getLocation());
    let best = null;
    for (let x = here.x - 8; x <= here.x + 8; x++) {
      for (let y = here.y - 8; y <= here.y + 8; y++) {
        for (const object of MapObjects.mapObjects.get(MapObjects.getHash(x, y, here.z)) ?? []) {
          const at = object?.getLocation?.();
          if (!at || at.getX() !== x || at.getY() !== y) continue;
          const name = core.ObjectDefinition?.forId?.(object.getId())?.getName?.() ?? object.getDefinition?.()?.name;
          if (FURNACE_NAMES.has(name) && (!best || chebyshev(tileOf(at), here) < chebyshev(tileOf(best.getLocation()), here))) best = object;
        }
      }
    }
    return best;
  }

  // --- leather ---
  function leather(player, bot, nowMs) {
    const recipes = leatherRecipes().filter((recipe) => recipe.level <= level(player));
    const product = recipes.sort((a, b) => b.level - a.level)[0];
    if (!product) return "failed";
    if (inventory(player).getAmount(SOFT_LEATHER) > 0) {
      if (busy(player, bot, nowMs)) return "running";
      if (!tools(player, [NEEDLE, THREAD])) return "failed";
      useOn(player, bot, NEEDLE, SOFT_LEATHER, product.id, nowMs);
      return "running";
    }
    if (inventory(player).getAmount(COWHIDE) > 0) {
      // Ellis tans them (1 coin each).
      if (inventory(player).getAmount(COINS) < inventory(player).getAmount(COWHIDE)) EarnedGear.withdraw(player, COINS, inventory(player).getAmount(COWHIDE) + 10);
      const step = walk(player, bot, ELLIS, nowMs);
      if (step === "stuck") return "failed";
      if (step !== "there" || nowMs - bot.lastClickAt < CLICK_MS) return "running";
      const ellis = nearNpc(player, "Ellis");
      if (!ellis || !PluginManager) return "running";
      bot.lastClickAt = nowMs;
      const actions = (ellis.getCurrentDefinition?.(player) ?? ellis.getDefinition?.())?.getActions?.() ?? [];
      const trade = actions.findIndex((option) => /^trade$/i.test(String(option ?? "")));
      const at = ellis.getLocation();
      player.getMovementQueue().walkToEntity(ellis, () => {
        world.emitNpcInteraction?.({
          player, npc: ellis, npcId: ellis.getId(), npcIndex: ellis.getIndex(), clickType: trade < 0 ? 3 : trade + 1,
          location: { x: at.getX(), y: at.getY(), z: at.getZ() }, handled: false,
        });
        PluginManager.emitInterfaceActionClick({ player, buttonId: TAN_ALL_SOFT, action: 1, slot: -1, handled: false });
      }, 1);
      return "running";
    }
    if (bot.crafted) return "success";
    // A trip's worth: leather first (already tanned), else hides to tan. Everything missing goes on the
    // shopping list at once (tools and hides), so one GE trip covers it.
    const haveTools = tools(player, [NEEDLE, THREAD]);
    const room = Math.max(0, inventory(player).getFreeSlots());
    if (materials(player, SOFT_LEATHER, room, 0) > 0) return haveTools ? "running" : "failed";
    EarnedGear.withdraw(player, COINS, room + 10);
    if (materials(player, COWHIDE, Math.max(0, inventory(player).getFreeSlots()), 27) > 0) return haveTools ? "running" : "failed";
    return "failed";
  }

  // --- gold jewellery at the Al Kharid furnace ---
  function jewellery(player, bot, nowMs) {
    const products = goldProducts().filter((product) => product.level <= level(player)).sort((a, b) => b.level - a.level);
    // The best it can make with what it has; the best overall is what it buys for next time.
    const best = products[0];
    if (!best) return "failed";
    const canMake = (product) => inventory(player).getAmount(GOLD_BAR) > 0 && inventory(player).getAmount(product.mould) > 0 &&
      (product.gem === null || inventory(player).getAmount(product.gem) > 0);
    const product = products.find(canMake);
    if (product) {
      if (busy(player, bot, nowMs)) return "running";
      const step = walk(player, bot, FURNACE, nowMs);
      if (step === "stuck") return "failed";
      if (step !== "there" || nowMs - bot.lastClickAt < CLICK_MS) return "running";
      const furnace = furnaceNear(player);
      if (!furnace || !PluginManager) return "running";
      bot.lastClickAt = nowMs;
      bot.busyUntil = nowMs + 5000;
      const slot = slotOf(player, GOLD_BAR);
      const at = furnace.getLocation();
      player.getMovementQueue().walkToObject(furnace, {
        execute: () => {
          world.emitItemOnObject?.({
            player, object: furnace, objectId: furnace.getId(), item: inventory(player).getItems()[slot], itemId: GOLD_BAR, itemSlot: slot,
            interfaceType: 3214, location: { x: at.getX(), y: at.getY(), z: at.getZ() }, handled: false,
          });
          const menu = player.getAttribute?.(JEWELLERY_MENU_ATTRIBUTE);
          if (menu) menu.amount = MAKE_ALL;
          PluginManager.emitInterfaceActionClick({ player, buttonId: product.button, action: 1, slot: -1, handled: false });
          bot.crafted = true;
        },
      });
      return "running";
    }
    if (bot.crafted) return "success";
    // A trip: the best product it already owns everything for (bank or bag); with none, the best
    // product's mould, bars and gems go on the shopping list.
    const owned = (id) => id === null || EarnedGear.total(player, id) > 0;
    const ready = products.find((candidate) => owned(candidate.mould) && owned(GOLD_BAR) && owned(candidate.gem));
    if (ready) {
      tools(player, [ready.mould]);
      const room = Math.max(0, inventory(player).getFreeSlots());
      const bars = ready.gem === null ? room : Math.floor(room / 2);
      if (bars <= 0) return "failed";
      materials(player, GOLD_BAR, bars, 0);
      if (ready.gem !== null) materials(player, ready.gem, Math.max(1, inventory(player).getAmount(GOLD_BAR)), 0);
      return canMake(ready) ? "running" : "failed";
    }
    tools(player, [best.mould]);
    materials(player, GOLD_BAR, 0, best.gem === null ? 27 : 13);
    if (best.gem !== null) materials(player, best.gem, 0, 13);
    return "failed";
  }

  // --- gem cutting ---
  function gems(player, bot, nowMs) {
    const recipes = gemRecipes().filter((recipe) => recipe.level <= level(player)).sort((a, b) => b.level - a.level);
    if (!recipes.length) return "failed";
    const carried = recipes.find((recipe) => inventory(player).getAmount(recipe.uncut) > 0);
    if (carried) {
      if (busy(player, bot, nowMs)) return "running";
      if (!tools(player, [CHISEL])) return "failed";
      useOn(player, bot, CHISEL, carried.uncut, carried.cut, nowMs);
      bot.crafted = true;
      return "running";
    }
    if (bot.crafted) return "success";
    const haveChisel = tools(player, [CHISEL]);
    for (const recipe of recipes) {
      if (materials(player, recipe.uncut, Math.max(0, inventory(player).getFreeSlots()), 27) > 0) return haveChisel ? "running" : "failed";
    }
    return "failed";
  }

  const action = {
    id: "craft",
    update(ctx) {
      const { player, nowMs } = ctx;
      const bot = stateFor(player);
      const loc = player.getLocation();
      const position = `${loc.getX()},${loc.getY()},${loc.getZ()}`;
      if (position !== bot.position) {
        bot.position = position;
        bot.moved = true;
      }
      if (method === "leather") {
        const result = leather(player, bot, nowMs);
        if (inventory(player).getAmount(SOFT_LEATHER) > 0 && result === "running") bot.crafted = true;
        return result;
      }
      if (method === "jewellery") return jewellery(player, bot, nowMs);
      if (method === "gems") return gems(player, bot, nowMs);
      return "failed";
    },
    stop(ctx) {
      const bot = stateFor(ctx.player);
      clearMovementRequest(ctx.player);
      bot.walkTo = null;
      bot.position = null;
      bot.crafted = false;
    },
    madeProgress(ctx) {
      const bot = stateFor(ctx.player);
      const moved = bot.moved;
      bot.moved = false;
      return moved;
    },
    describe(ctx) {
      const bot = stateFor(ctx.player);
      return `craft ${method} crafted=${!!bot.crafted} level=${level(ctx.player)}`;
    },
  };
  return action;
}

module.exports = { createCraftAction };
