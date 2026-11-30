"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { playerState } = require("../ActionState.PlayerBots");
const { requestMovement, peekMovementRequest } = require("../../behaviours/navigation/Navigation.PlayerBots");
const { nearestClusters, npcClustersFor } = require("../NpcClusterIndex.PlayerBots");
const { filterAllowed } = require("../AreaLimit.PlayerBots");

// Close enough to the shopkeeper to trade (the Trade option's reach, roughly).
const TRADE_RANGE = 3;
// Not moving this long on the way to a store: give up so the activity backs off.
const STUCK_MS = 30000;

/** General stores (matched by name, like ShopManager does) -> keeper NPC id -> shop id. */
function loadGeneralStoreKeepers() {
  const file = path.join(process.cwd(), "data", "definitions", "shops.json");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const keepers = new Map();
  for (const shop of Array.isArray(raw) ? raw : raw.shops ?? []) {
    if (!/general store/i.test(shop.name ?? "")) continue;
    for (const link of shop.npcInteractions ?? []) {
      for (const npcId of link.npcIds ?? []) keepers.set(npcId, shop.id);
    }
  }
  return keepers;
}

/**
 * Walks to the nearest general store keeper (found through the NPC cluster index,
 * no hard-coded store locations) and sells the listed items through the normal
 * shop code: prices, stock and coins as for a player. Unsellable leftovers stay.
 */
/**
 * Server custom (kofi, 2026-11-22): bots with SELL_AT_ATTRIBUTE "grand-exchange" (progressive bots) sell
 * at the Grand Exchange instead: walk to a clerk's booth, a few seconds at the clerk, then each item
 * goes at its GE sell price less the GE's 2% convenience fee (capped at 5M an item), as a sell offer
 * filling at the guide price would. "bots:ge-sale" reports each sale (the Lookup window's cash).
 */
const SELL_AT_ATTRIBUTE = "bot:sell-at";
// Server custom (kofi, 2026-11-22): "high-alch" (ironman progressive bots from 55 Magic): alch the
// haul where it stands (EarnedGear.highAlch: runes, XP, coins to the bank); what it can't alch
// (out of nature runes) goes to a general store as before.
const EarnedGear = require("../../lib/EarnedGear.PlayerBots");
const GE_CLERK_STANDS = [
  { x: 3164, y: 3486, z: 0 }, { x: 3165, y: 3486, z: 0 }, { x: 3164, y: 3493, z: 0 }, { x: 3165, y: 3493, z: 0 },
];
const GE_REACHED = 2;
const GE_WAIT_MS = [3000, 7000];
const GE_FEE_CAP = 5_000_000;
const MAX_COINS = 2147483647;

function geSellPrice(core, itemId) {
  const definition = core.ItemDefinition?.forId?.(itemId);
  const base = core.ItemDefinition?.forId?.(definition?.unNote?.() ?? itemId) ?? definition;
  // The official guide price: the live quotes can hold a one-off spike (an iron longsword "bought" for 1M).
  const value = base?.getGuidePrice?.() ?? base?.getGrandExchangeSellValue?.() ?? base?.getGrandExchangeValue?.() ?? 0;
  return Math.max(1, Math.floor(Number(value) || 1));
}

function createSellItemsAction(spec, world, keepers = loadGeneralStoreKeepers()) {
  const itemIds = (spec.itemIds ?? []).filter(Number.isInteger);
  const keeperShop = (npc) => keepers.get(npc?.getDefinition?.()?.getId?.());
  const stateFor = (player) => playerState(action, player, () => ({ position: null, movedAt: 0, moved: false }));

  function nearestStore(player) {
    const loc = player.getLocation();
    const index = npcClustersFor(world, "generalStoreKeepers",
      (definition) => (keepers.has(definition?.getId?.()) ? "keeper" : null));
    // Server custom (kofi, 2026-11-22): filterAllowed keeps progressive bots on F2P land.
    return filterAllowed(player, nearestClusters(index, ["keeper"], { x: loc.getX(), y: loc.getY(), z: loc.getZ() }))[0] ?? null;
  }

  function sell(player, shopId) {
    const { ShopManager } = world.core;
    if (!ShopManager.open(player, shopId, true)) return false;
    const inventory = player.getInventory();
    for (const itemId of itemIds) {
      const amount = inventory.getAmount(itemId);
      const slot = inventory.getItems().findIndex((item) => item?.getId?.() === itemId);
      if (amount <= 0 || slot < 0) continue;
      ShopManager.handleItemContainerAction(player, {
        kind: "buy_sell", containerId: ShopManager.INVENTORY_INTERFACE_ID, slot, itemId, amount,
      });
    }
    ShopManager.close(player);
    return true;
  }

  /** Sells every listed item at the Grand Exchange price; returns the coins taken. */
  function sellAtExchange(player) {
    const core = world.core;
    const inventory = player.getInventory();
    const sold = [];
    let total = 0;
    for (const itemId of itemIds) {
      const amount = inventory.getAmount(itemId);
      if (amount <= 0) continue;
      const unit = geSellPrice(core, itemId);
      const fee = Math.min(GE_FEE_CAP, Math.floor(unit / 50));
      const coins = Math.max(0, (unit - fee) * amount);
      if (inventory.getAmount(core.ItemIdentifiers.COINS) + total + coins > MAX_COINS) break;
      inventory.deleteNumber(itemId, amount);
      total += coins;
      sold.push({ itemId, amount, unit, fee, coins });
    }
    if (total > 0) inventory.adds(core.ItemIdentifiers.COINS, total);
    inventory.refreshItems?.();
    if (sold.length) world.emitCustomEvent?.("bots:ge-sale", { player, sold, total });
    world.log?.("bot_ge_sale", { username: player.getUsername?.(), total, sold: sold.map((sale) => `${sale.itemId}x${sale.amount}`) });
    return total;
  }

  function updateExchange(ctx, bot) {
    const { player, nowMs } = ctx;
    const loc = player.getLocation();
    const here = { x: loc.getX(), y: loc.getY() };
    bot.stand ??= GE_CLERK_STANDS[Math.floor(Math.random() * GE_CLERK_STANDS.length)];
    const away = Math.max(Math.abs(bot.stand.x - here.x), Math.abs(bot.stand.y - here.y));
    if (away <= GE_REACHED && loc.getZ() === bot.stand.z) {
      // A moment at the clerk, as a player putting the offers in.
      bot.atClerkSince ??= nowMs;
      bot.moved = true;
      if (nowMs - bot.atClerkSince < (bot.clerkWait ??= GE_WAIT_MS[0] + Math.random() * (GE_WAIT_MS[1] - GE_WAIT_MS[0]))) {
        return "running";
      }
      sellAtExchange(player);
      bot.stand = null;
      bot.atClerkSince = null;
      bot.clerkWait = null;
      return "success";
    }
    if (player.getMovementQueue().size() > 0 || peekMovementRequest(player)) return "running";
    requestMovement(player, bot.stand.x, bot.stand.y, { nowMs, z: bot.stand.z, reason: "brain_sell_ge_walk", basicPather: true });
    return "running";
  }

  const action = {
    id: "sellItems",
    update(ctx) {
      const { player, nowMs } = ctx;
      const bot = stateFor(player);
      if (!itemIds.some((itemId) => player.getInventory().getAmount(itemId) > 0)) {
        bot.alched = false;
        return "success";
      }
      if (player.getAttribute?.(SELL_AT_ATTRIBUTE) === "high-alch" && !bot.alched) {
        bot.alched = true;
        const inventory = player.getInventory();
        const done = EarnedGear.highAlch(player, itemIds.map((itemId) => [itemId, inventory.getAmount(itemId)]).filter(([, amount]) => amount > 0));
        if (done.casts > 0) world.emitCustomEvent?.("bots:alched", { player, items: done.items, coins: done.coins, casts: done.casts });
        if (!itemIds.some((itemId) => inventory.getAmount(itemId) > 0)) {
          bot.alched = false;
          return "success";
        }
      }
      const atExchange = player.getAttribute?.(SELL_AT_ATTRIBUTE) === "grand-exchange";
      const loc = player.getLocation();
      const position = `${loc.getX()},${loc.getY()},${loc.getZ()}`;
      if (position !== bot.position) {
        bot.position = position;
        bot.movedAt = nowMs;
        bot.moved = true;
      } else if (nowMs - bot.movedAt > STUCK_MS && !bot.atClerkSince) {
        return "failed";
      }
      if (atExchange) return updateExchange(ctx, bot);
      const keeper = world.core.World.getNpcsNear(loc, 16, player.getPrivateArea?.() ?? null)
        .find((npc) => keeperShop(npc) !== undefined && npc.isRegistered?.() !== false);
      const at = keeper?.getLocation();
      if (at && Math.max(Math.abs(at.getX() - loc.getX()), Math.abs(at.getY() - loc.getY())) <= TRADE_RANGE) {
        bot.alched = false;
        return sell(player, keeperShop(keeper)) ? "success" : "failed";
      }
      if (player.getMovementQueue().size() > 0 || peekMovementRequest(player)) return "running";
      const store = at ? { x: at.getX(), y: at.getY(), z: at.getZ() } : nearestStore(player);
      if (!store) return "failed";
      requestMovement(player, store.x, store.y, { nowMs, z: store.z, reason: "brain_sell_walk", basicPather: true });
      return "running";
    },
    stop(ctx) {
      const bot = stateFor(ctx.player);
      bot.alched = false;
      bot.position = null;
      bot.stand = null;
      bot.atClerkSince = null;
      bot.clerkWait = null;
    },
    madeProgress(ctx) {
      const bot = stateFor(ctx.player);
      const moved = bot.moved;
      bot.moved = false;
      return moved;
    },
    describe(ctx) {
      const at = ctx.player?.getAttribute?.(SELL_AT_ATTRIBUTE) === "grand-exchange" ? " at the GE" : "";
      return `sell${at} items=${itemIds.join(",")}`;
    },
  };
  return action;
}

module.exports = {
  SELL_AT_ATTRIBUTE,
  geSellPrice,
  createSellItemsAction,
  loadGeneralStoreKeepers,
};
