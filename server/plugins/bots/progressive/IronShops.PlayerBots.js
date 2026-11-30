"use strict";

/**
 * Where an ironman progressive bot can buy an item: an NPC shop whose own stock has it (an
 * Ironman buys only a shop's own stock), with a shopkeeper standing on land the bot may use.
 * Shops come from data/definitions/shops.json (stock and shopkeeper NPC ids); shopkeepers are
 * found among the world's NPCs once and remembered. Price: the item's shop value.
 */

const fs = require("fs");
const path = require("path");
const { allowedAt } = require("../brain/AreaLimit.PlayerBots");

function createIronShops(hub) {
  const { core, log } = hub;
  let byItem = null; // item id -> [{ shopId, name, npcIds }]
  const keeperSpots = new Map(); // npc id -> [{ x, y, z }]

  function load() {
    if (byItem) return byItem;
    byItem = new Map();
    try {
      const file = path.join(process.cwd(), "data", "definitions", "shops.json");
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const shop of Array.isArray(raw) ? raw : raw.shops ?? []) {
        const npcIds = (shop.npcInteractions ?? []).flatMap((link) => link.npcIds ?? []);
        if (!npcIds.length) continue;
        for (const stock of shop.originalStock ?? []) {
          if (!Number.isInteger(stock?.id) || !(stock.amount > 0)) continue;
          if (!byItem.has(stock.id)) byItem.set(stock.id, []);
          byItem.get(stock.id).push({ shopId: shop.id, name: String(shop.name ?? "a shop").replace(/\.$/, ""), npcIds });
        }
      }
    } catch (error) {
      log("iron_shops_load_failed", { error: String(error?.message ?? error) });
    }
    return byItem;
  }

  function spotsOf(npcId) {
    if (keeperSpots.has(npcId)) return keeperSpots.get(npcId);
    const spots = [];
    try {
      for (const npc of core.World.getNpcs?.() ?? []) {
        if (!npc || npc.getId?.() !== npcId) continue;
        const at = npc.getLocation?.();
        if (at) spots.push({ x: at.getX(), y: at.getY(), z: at.getZ() });
      }
    } catch {
      // no NPC list yet: try again next time
      return [];
    }
    keeperSpots.set(npcId, spots);
    return spots;
  }

  const cheb = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

  /** The nearest shop it may use that sells `itemId`: { shopId, name, stand } or null. */
  function shopFor(player, itemId) {
    // Where this bot may go (F2P, or members land too once it has the total level).
    const allowed = (x, y) => allowedAt(player, x, y, 0);
    const loc = player.getLocation();
    const here = { x: loc.getX(), y: loc.getY() };
    // Server custom (kofi, 2026-11-25, watchdog): shops inside the Ranging Guild (Aaron's Archery Appendages) only with
    // 40 Ranged: the doorman turns the rest away ("couldn't walk to Aaron's Archery Appendages").
    const ranged = Number(player.getSkillManager?.()?.getMaxLevel?.(core.Skill?.RANGED) ?? 99);
    const inGuild = (spot) => spot.x >= 2650 && spot.x <= 2685 && spot.y >= 3410 && spot.y <= 3445;
    // Watchdog (2026-11-26 19:05): no shops in Morytania (Barkers' Haberdashery in Canifis for a black cape: 11 trips in
    // 30 minutes "took too long" / "couldn't walk"; the way in is Priest in Peril's mausoleum).
    const inMorytania = (spot) => spot.x >= 3420 && spot.x <= 3730 && spot.y >= 3160 && spot.y <= 3600;
    let best = null;
    for (const shop of load().get(itemId) ?? []) {
      for (const npcId of shop.npcIds) {
        for (const spot of spotsOf(npcId)) {
          if (!allowed(spot.x, spot.y) || spot.z !== 0 && spot.z !== loc.getZ()) continue;
          if (ranged < 40 && inGuild(spot)) continue;
          if (inMorytania(spot)) continue;
          const distance = cheb(spot, here);
          if (!best || distance < best.distance) best = { shopId: shop.shopId, name: shop.name, stand: spot, distance };
        }
      }
    }
    return best;
  }

  /** What the shop charges for one. */
  function priceOf(itemId) {
    const definition = core.ItemDefinition?.forId?.(itemId);
    return Math.max(1, Math.floor(Number(definition?.getValue?.() ?? 1) || 1));
  }

  return { shopFor, priceOf };
}

module.exports = { createIronShops };
