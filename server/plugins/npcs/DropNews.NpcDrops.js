"use strict";

/**
 * World news for a rare drop (kofi: as RuneScape 3 broadcasts them), seen by everyone online:
 * "News: <name> received a drop: <item> from <source>!". A bot's names whose team it was with (kofi):
 * "... (in kofi's raid)". Used by the boss drops (NpcDrops), Nex, the Theatre of Blood's chests and
 * the boss bots' off-screen kills (BossBotKills).
 *
 * What's news (kofi, 2026-11-22: "rarer than 1/100" alone let sharks, seeds and papyrus through):
 * `isNewsworthy` - a drop rarer than 1/100 that is either on a Bosses or Raids page of the
 * collection log (uniques, pets, jars) or worth NEWS_MIN_VALUE or more at the Grand Exchange.
 * Never clue scrolls, keys, totems or ensouled heads.
 */
const { ItemDefinition } = require("../../src/main/typescript/elvarg/game/definition/ItemDefinition");

const COLOUR = "ef1020";
/** A rare that isn't in a boss's collection log is still news at this Grand Exchange value. */
const NEWS_MIN_VALUE = 1_000_000;
/** Rare-flagged drops that are never news. */
const NEVER_NEWS = /clue scroll|clue box|scroll box|ensouled|totem|key \(|brimstone key|larran|key piece/i;
/** The collection log tabs whose items are a boss's uniques. */
const UNIQUE_TABS = new Set(["bosses", "raids"]);

/** An item's guide price (the Grand Exchange's; a custom item's quote or store value), or 0. */
function guidePrice(itemId) {
  try {
    return Number(ItemDefinition.forId(itemId)?.getGuidePrice?.() ?? 0) || 0;
  } catch {
    return 0;
  }
}

/** Whether the item is on a Bosses or Raids page of the collection log (false before it's loaded). */
function isBossUnique(itemId) {
  try {
    const Data = require("../achievements/collectionlog/Data.CollectionLog");
    return Data.categoriesOf(itemId).some((category) => UNIQUE_TABS.has(String(category.tab?.name ?? "").toLowerCase()));
  } catch {
    return false;
  }
}

/** Whether a drop ({ itemId, rare }, its `name`) is world news. */
function isNewsworthy(drop, name) {
  if (!drop?.rare || !name || NEVER_NEWS.test(name)) return false;
  return isBossUnique(drop.itemId) || guidePrice(drop.itemId) >= NEWS_MIN_VALUE;
}

/**
 * `item` the item's name, `amount` its count, `source` where from, `owner` the human a bot was with,
 * `group` "raid"/"team". `name` instead of `player` for someone not online (a boss bot's off-screen kill).
 */
function announce(core, { player = null, name = null, item, amount = 1, source, owner = null, group = "team" }) {
  const who = player?.getUsername?.() ?? name;
  if (!who || !item) return;
  const what = amount > 1 ? `${amount} x ${item}` : item;
  const from = source ? ` from ${source}` : "";
  const bot = player?.isPlayerBot?.() === true;
  const whose = bot && owner && owner !== player ? ` (in ${owner.getUsername()}'s ${group})` : "";
  core.World.sendMessage(`<col=${COLOUR}>News: ${who} received a drop: ${what}${from}!${whose}</col>`);
}

/** The human a bot was with among `players` (the first real player), or null. */
function humanOf(players) {
  return [...(players ?? [])].find((each) => each && each.isPlayerBot?.() !== true) ?? null;
}

module.exports = { announce, humanOf, isNewsworthy, isBossUnique, guidePrice, NEWS_MIN_VALUE };
