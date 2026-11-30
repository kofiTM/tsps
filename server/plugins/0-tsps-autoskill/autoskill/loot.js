"use strict";
// Loot picks: what auto-skill picks up from each monster it fights, the player's choice, from the monster's own drop
// table (tsps's NpcDrops, asked with npc-drops:describe). One row per item it drops (bonus drops and tertiary ones
// such as clue scrolls too), with its chance; the shared tables it rolls (herbs, gems, seeds, the rare drop table) are
// written out item by item too, each with its own chance (Luka 11-21: "make sure to write out the seeds, gems etc"),
// after the monster's own drops. A monster with no picks of the player's keeps the rule in settings: stackables,
// bones to bury and ashes to scatter, and anything worth lootMinValue to alch.
//
// Bury bones and Scatter ashes: bones and ashes picked up are buried or scattered as they're picked up, or kept.
// Picks and both choices are saved with the player.

const PICKS_ATTRIBUTE = "autoskill:loot-picks"; // { "<fight key>": [the item ids taken] }
const BURY_ATTRIBUTE = "autoskill:bury-bones";
const SCATTER_ATTRIBUTE = "autoskill:scatter-ashes";
// Shared tables roll each other (rare -> gem -> mega-rare): as deep as tsps rolls them.
const SHARED_DEPTH = 4;

/** "Always", "1 in 128". */
function chanceText(chance) {
  if (!(chance > 0) || chance >= 1) return "Always";
  return `1 in ${Math.max(2, Math.round(1 / chance)).toLocaleString("en-GB")}`;
}

function createLoot({ api, core, settings, maker }) {
  const rowsByNpc = new Map(); // npc id -> rows ({ key, label, detail, ids, amount, chance }), or null when unknown
  api.persistAttribute(PICKS_ATTRIBUTE, {});
  api.persistAttribute(BURY_ATTRIBUTE, settings.buryBones !== false);
  api.persistAttribute(SCATTER_ATTRIBUTE, settings.scatterAshes !== false);

  const definition = (id) => core.ItemDefinition.forId(id);
  const unnoted = (id) => definition(id)?.unNote?.() ?? id;
  const isBone = (id) => Boolean(maker?.isBone?.(id));
  const isAsh = (id) => Boolean(maker?.isAsh?.(id));
  const buries = (player) => player.getAttribute(BURY_ATTRIBUTE) !== false;
  const scatters = (player) => player.getAttribute(SCATTER_ATTRIBUTE) !== false;

  /** Whether tsps answers npc-drops:describe (loading nothing). */
  function answers() {
    const request = { answered: false };
    api.emitCustomEvent("npc-drops:describe", request);
    return request.answered === true;
  }

  /**
   * Every item a shared table can give, through the tables it rolls in turn, each with its chance a kill: the chance the
   * table is rolled at all (`chance`) times the item's share of it. A seed table's levels are pools of their own: an item
   * in several keeps its best chance.
   */
  function sharedItems(shared, name, chance, add, depth = 0) {
    if (depth > SHARED_DEPTH) return;
    for (const entry of shared?.get?.(name) ?? []) {
      const share = Number(entry.weight) > 0 && Number(entry.outOf) > 0 ? entry.weight / entry.outOf : 0;
      if (!(share > 0)) continue;
      if (entry.ref) sharedItems(shared, entry.ref, chance * share, add, depth + 1);
      else if (Number.isInteger(entry.itemId)) add(entry.itemId, null, chance * share, entry.quantity);
    }
  }

  /** The rows of what monster `npcId` drops, best known first (always, then commonest), shared tables last. */
  function rowsOf(npcId, player) {
    if (rowsByNpc.has(npcId)) return rowsByNpc.get(npcId);
    const request = { npcId, player, table: null, shared: null, answered: false };
    api.emitCustomEvent("npc-drops:describe", request);
    const table = request.table;
    if (!table) {
      rowsByNpc.set(npcId, null);
      return null;
    }
    const items = new Map();
    const fromShared = new Map();
    const chanceOf = (entry) => (Number(entry.rarity) > 0 ? Number(entry.rarity)
      : Number(entry.weight) > 0 && Number(entry.out_of) > 0 ? entry.weight / entry.out_of : 1);
    const addItem = (id, name, chance, quantity, into = items) => {
      const itemId = unnoted(id);
      if (into === fromShared && items.has(itemId)) into = items;
      const most = Math.max(1, ...(Array.isArray(quantity) ? quantity.map(Number).filter(Number.isFinite) : [1]));
      const row = into.get(itemId);
      if (row) {
        row.chance = Math.max(row.chance, chance);
        row.amount = Math.max(row.amount, most);
        return;
      }
      const label = name || definition(itemId)?.getName?.() || `Item ${itemId}`;
      into.set(itemId, { key: `item:${itemId}`, label, ids: [itemId], amount: most, chance });
    };
    for (const entry of [...(table.entries ?? []), ...(table.tertiary ?? [])]) {
      if (entry.nothing) continue;
      const chance = chanceOf(entry);
      if (entry.shared_table) {
        sharedItems(request.shared, entry.shared_table, chance, (id, name, each, quantity) => addItem(id, name, each, quantity, fromShared));
        continue;
      }
      if (Number.isInteger(entry.item_id)) addItem(entry.item_id, entry.name, chance, entry.quantity);
      for (const bonus of entry.bonus_drops ?? []) {
        if (Number.isInteger(bonus.item_id)) addItem(bonus.item_id, bonus.name, chance, bonus.quantity);
      }
    }
    const commonest = (a, b) => b.chance - a.chance || a.label.localeCompare(b.label);
    for (const id of items.keys()) fromShared.delete(id);
    const rows = [...[...items.values()].sort(commonest), ...[...fromShared.values()].sort(commonest)]
      .map((row) => ({ ...row, detail: chanceText(row.chance) }));
    rowsByNpc.set(npcId, rows);
    return rows;
  }

  /** The rule for a monster with no picks: stackables, bones and ashes (to bury and scatter), anything worth taking. */
  function byDefault(player, id, amount) {
    if (isBone(id)) return buries(player);
    if (isAsh(id)) return scatters(player);
    const item = definition(id);
    if (item?.isStackable?.() || item?.isNoted?.()) return true;
    return (item?.getHighAlchValue?.() ?? 0) * amount >= (settings.lootMinValue ?? 100);
  }

  /** The player's picks for a monster (its fight key), or null while they've made none. */
  function picksOf(player, key) {
    const all = player.getAttribute(PICKS_ATTRIBUTE);
    const ids = all && typeof all === "object" ? all[key] : null;
    return Array.isArray(ids) ? new Set(ids) : null;
  }

  /** The rows a monster's drops make (`monster`: a scanned fight row, { key, npcIds }), or null when unknown. */
  function rowsFor(player, monster) {
    const npcId = monster?.npcIds?.[0];
    return Number.isInteger(npcId) ? rowsOf(npcId, player) : null;
  }
  const termsByNpc = new Map();
  function searchTerms(player, npcId) {
    if (!Number.isInteger(npcId) || npcId < 0) return "";
    if (!termsByNpc.has(npcId)) termsByNpc.set(npcId, (rowsOf(npcId, player) ?? []).map(({ label }) => label.toLowerCase()).join(" | "));
    return termsByNpc.get(npcId);
  }

  /** Whether the player takes what a row of `monster`'s drops gives. */
  function picked(player, monster, row) {
    const picks = picksOf(player, monster.key);
    if (picks) return row.ids.some((id) => picks.has(id));
    return row.ids.some((id) => byDefault(player, id, row.amount));
  }

  /** Ticks or unticks a row: from then on, the monster's picks are the player's own. */
  function toggle(player, monster, row) {
    const rows = rowsFor(player, monster) ?? [];
    const picks = picksOf(player, monster.key) ?? new Set(rows.filter((each) => picked(player, monster, each)).flatMap((each) => each.ids));
    const on = !row.ids.some((id) => picks.has(id));
    for (const id of row.ids) {
      if (on) picks.add(id);
      else picks.delete(id);
    }
    const all = player.getAttribute(PICKS_ATTRIBUTE);
    player.setAttribute(PICKS_ATTRIBUTE, { ...(all && typeof all === "object" ? all : {}), [monster.key]: [...picks] });
  }

  /** Whether the player takes `item` (on the ground) from a monster of fight key `key`. */
  function takes(player, key, item) {
    const id = item.getId();
    const picks = key ? picksOf(player, key) : null;
    if (picks) return picks.has(unnoted(id));
    return byDefault(player, id, item.getAmount());
  }

  return {
    rowsFor, searchTerms, picked, toggle, takes, isBone, isAsh, buries, scatters,
    setBuries: (player, on) => player.setAttribute(BURY_ATTRIBUTE, Boolean(on)),
    setScatters: (player, on) => player.setAttribute(SCATTER_ATTRIBUTE, Boolean(on)),
    answers,
  };
}

module.exports = { createLoot, chanceText };
