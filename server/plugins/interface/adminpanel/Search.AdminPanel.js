/**
 * The name searches behind Add item and Spawn: every item or NPC the cache names, ranked exact
 * name, then names starting with the query, then names containing it. A number finds that id.
 * The index is built on the first search.
 */
const LIMIT = 60;
const MIN_QUERY = 2;

let core;
let itemIndex = null;
let npcIndex = null;

function items() {
  if (itemIndex) return itemIndex;
  itemIndex = [];
  const count = core.CacheDefinitions.getCounts().items;
  for (let id = 1; id < count; id++) {
    const type = core.CacheDefinitions.getItem(id);
    const name = type?.name;
    if (!name || name === "null" || type.placeholderTemplate >= 0) continue;
    itemIndex.push({ id, name, lower: name.toLowerCase(), noted: type.noteTemplate >= 0 });
  }
  return itemIndex;
}

function npcs() {
  if (npcIndex) return npcIndex;
  npcIndex = [];
  const count = core.CacheDefinitions.getCounts().npcs;
  for (let id = 1; id < count; id++) {
    const type = core.CacheDefinitions.getNpc(id);
    const name = type?.name;
    if (!name || name === "null") continue;
    npcIndex.push({ id, name, lower: name.toLowerCase(), level: type.combatLevel ?? 0 });
  }
  return npcIndex;
}

function matches(entries, query) {
  const text = query.trim().toLowerCase();
  if (/^\d+$/.test(text)) return entries.filter((entry) => entry.id === Number(text));
  if (text.length < MIN_QUERY) return [];
  const exact = [];
  const starts = [];
  const contains = [];
  for (const entry of entries) {
    if (entry.lower === text) exact.push(entry);
    else if (entry.lower.startsWith(text)) starts.push(entry);
    else if (entry.lower.includes(text)) contains.push(entry);
  }
  return [...exact, ...starts, ...contains];
}

function itemRow(entry) {
  const type = core.CacheDefinitions.getItem(entry.id);
  const stackable = core.ItemDefinition.forId(entry.id)?.isStackable?.();
  return {
    id: entry.id, name: entry.name, detail: entry.noted ? " (noted)" : "", icon: entry.id,
    panel: { title: entry.name, info: `${stackable ? "Stackable" : "One per slot"} / Item ${entry.id}`, description: type?.examine ?? "" },
  };
}

function npcRow(entry) {
  const hp = core.NpcDefinition.forId(entry.id)?.getHitpoints?.() ?? 0;
  return {
    id: entry.id, name: entry.name, detail: entry.level > 0 ? ` (level ${entry.level})` : "", npc: entry.id,
    panel: {
      title: entry.name, info: `Level ${entry.level}${hp ? ` / ${hp} HP` : ""} / NPC ${entry.id}`,
      description: "Temporary NPCs. Removed on logout. Spawn X places each on a separate reachable tile within 10 tiles.",
    },
  };
}

/** `kind` "items" or "npcs": { total, rows } for the first LIMIT matches. */
function find(kind, query) {
  const found = matches(kind === "npcs" ? npcs() : items(), query);
  return { total: found.length, rows: found.slice(0, LIMIT).map(kind === "npcs" ? npcRow : itemRow) };
}

function init(api) {
  core = api.core;
}

module.exports = { init, find, _reset: () => { itemIndex = null; npcIndex = null; } };
