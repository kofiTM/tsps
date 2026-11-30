"use strict";

/**
 * Earned gear: bots with the `bot:earned-gear` attribute (progressive bots) only wear and wield
 * what they own (equipment, inventory or bank), instead of having the best tier for their level
 * created for them. What they would have liked to wear is kept as a wish list
 * (`bot:gear-wishes`), which the progressive hub turns into GE shopping trips or savings goals.
 *
 * Swaps are real: the item taken off goes to the bank (or the bag if the bank is full), the
 * item put on comes out of the bag or the bank.
 */

const EARNED_ATTRIBUTE = "bot:earned-gear";
const WISHES_ATTRIBUTE = "bot:gear-wishes";
// Prefer selling at the GE in a full-inventory choice (set while saving up).
const PREFER_SELL_ATTRIBUTE = "bot:prefer-sell";
// Per slot/tool, every piece its levels allow, best first: what it has outgrown is below the best it owns.
const RANKS_ATTRIBUTE = "bot:gear-ranks";

let Bank = null;
try {
  Bank = require("../../../src/main/typescript/elvarg/game/model/container/impl/Bank").Bank;
} catch {
  Bank = null;
}
let Item = null;
try {
  Item = require("../../../src/main/typescript/elvarg/game/model/Item").Item;
} catch {
  Item = null;
}

function isEarned(player) {
  return player?.getAttribute?.(EARNED_ATTRIBUTE) === true;
}

/** The Group Ironman team bank (TeamBank.PlayerBots.js), or null. Required lazily (no load-order cycle). */
let TeamBankModule;
function teamBankOf(player) {
  if (TeamBankModule === undefined) {
    try {
      TeamBankModule = require("./TeamBank.PlayerBots");
    } catch {
      TeamBankModule = null;
    }
  }
  return TeamBankModule?.teamBankOf?.(player) ?? null;
}

/** Bank tabs that hold items (not the search tab). */
function bankTabs(player) {
  // Server custom (kofi, 2026-11-23): a Group Ironman team bot's only bank is its team's (TeamBank).
  const team = teamBankOf(player);
  if (team) return [team];
  const banks = player?.getBanks?.() ?? [];
  const total = Bank?.TOTAL_BANK_TABS ?? banks.length;
  const search = Bank?.BANK_SEARCH_TAB_INDEX ?? banks.length - 1;
  const tabs = [];
  for (let tab = 0; tab < Math.min(total, banks.length); tab++) {
    if (tab !== search && banks[tab]) tabs.push(banks[tab]);
  }
  return tabs;
}

function owns(player, id) {
  if (!Number.isInteger(id) || id < 0) return false;
  if (player.getInventory?.()?.getAmount?.(id) > 0) return true;
  if (player.getEquipment?.()?.getAmount?.(id) > 0) return true;
  return bankTabs(player).some((bank) => bank.getAmount?.(id) > 0);
}

/** Takes one `id` (or `amount`) out of the bag or the bank. True when it was there. */
function takeOut(player, id, amount = 1) {
  const inventory = player.getInventory();
  if (inventory.getAmount(id) >= amount) {
    inventory.deleteNumber(id, amount);
    inventory.refreshItems?.();
    return true;
  }
  for (const bank of bankTabs(player)) {
    if ((bank.getAmount?.(id) ?? 0) >= amount) {
      bank.deleteNumber(id, amount);
      return true;
    }
  }
  return false;
}

/** Puts a taken-off item away: the bank, or the bag when the bank is full. */
function putAway(player, id, amount = 1) {
  if (!Number.isInteger(id) || id < 0 || amount <= 0) return;
  const team = teamBankOf(player);
  if (team) {
    team.adds(id, amount);
    return;
  }
  const tabs = bankTabs(player);
  const bank = tabs.find((tab) => tab.getAmount?.(id) > 0) ?? tabs[0];
  const bankFull = Bank?.freeSlots ? Bank.freeSlots(player) <= 0 : false;
  if (bank && (!bankFull || bank.getAmount?.(id) > 0)) {
    bank.adds(id, amount);
    return;
  }
  player.getInventory().adds(id, amount);
  player.getInventory().refreshItems?.();
}

/**
 * Wears `id` in `slot` (taking it from the bag/bank and putting the old one away).
 * Returns true when the slot changed.
 */
function wear(player, slot, id) {
  const equipment = player.getEquipment();
  const existing = equipment.getItems()[slot];
  const existingId = existing?.getId?.() ?? -1;
  if (existingId === id) return false;
  if (Number.isInteger(id) && id >= 0 && !takeOut(player, id)) return false;
  if (existingId >= 0) putAway(player, existingId, existing.getAmount?.() ?? 1);
  equipment.set(slot, Item ? new Item(Number.isInteger(id) ? id : -1, 1) : null);
  return true;
}

function wishes(player) {
  let map = player?.getAttribute?.(WISHES_ATTRIBUTE);
  if (!(map instanceof Map)) {
    map = new Map();
    player?.setAttribute?.(WISHES_ATTRIBUTE, map);
  }
  return map;
}

/** Records (or clears, with id null) what the bot would like for `key` (e.g. "melee:3", "axe"). */
/**
 * Server custom (kofi, 2026-11-23): "owns" for wanting gear. A Group Ironman team bot wants a piece until it wears or
 * carries one itself, or its team has a copy per member (up to setGearCopies, 4): so teams collect several sets of
 * the best gear and eventually don't share. Everyone else: owns.
 */
let gearCopies = 4;
function setGearCopies(copies) {
  gearCopies = Math.max(1, Math.floor(Number(copies) || 4));
}
function ownsEnough(player, id) {
  const team = teamBankOf(player);
  if (!team) return owns(player, id);
  if (!Number.isInteger(id) || id < 0) return false;
  if ((player.getEquipment?.()?.getAmount?.(id) ?? 0) > 0 || (player.getInventory?.()?.getAmount?.(id) ?? 0) > 0) return true;
  // Server custom (kofi, 2026-11-25): a focus team's bank sets `copies` (one per member).
  return TeamBankModule.teamCopies(team, id) >= Math.min(Number(team.copies) || gearCopies, Math.max(1, team.size ?? 1));
}

function wish(player, key, id, info = {}) {
  const map = wishes(player);
  if (!Number.isInteger(id) || id < 0 || ownsEnough(player, id)) {
    map.delete(key);
    return;
  }
  map.set(key, { id, ...info, at: Date.now() });
}

// Never sold as outgrown: gear that is best for a Slayer task or a boss, whatever else it owns
// (bot-progressive.json "keepGear", item names, case ignored).
let keepNames = new Set();
function setKeep(names) {
  keepNames = new Set((names ?? []).map((name) => String(name).trim().toLowerCase()).filter(Boolean));
}
function kept(id) {
  if (!keepNames.size || !Item) return false;
  const name = String(new Item(id, 1).getDefinition?.()?.getName?.() ?? "").toLowerCase();
  return keepNames.has(name);
}

function ranks(player) {
  let map = player?.getAttribute?.(RANKS_ATTRIBUTE);
  if (!(map instanceof Map)) {
    map = new Map();
    player?.setAttribute?.(RANKS_ATTRIBUTE, map);
  }
  return map;
}

/** Remembers the pieces for `key` (e.g. "melee:3", "axe"), best first. */
function rank(player, key, ids) {
  ranks(player).set(key, (ids ?? []).filter((id) => Number.isInteger(id) && id >= 0));
}

/**
 * Gear it has outgrown: banked or carried pieces ranked below the best piece it owns for that
 * slot, and not the best it owns for any other slot or tool. [[id, amount]].
 */
function outgrown(player) {
  const lists = [...ranks(player).values()];
  const stillBest = new Set();
  const below = new Set();
  for (const list of lists) {
    const bestIndex = list.findIndex((id) => owns(player, id));
    if (bestIndex < 0) continue;
    stillBest.add(list[bestIndex]);
    for (const id of list.slice(bestIndex + 1)) below.add(id);
  }
  const equipment = player.getEquipment();
  const result = [];
  for (const id of below) {
    if (stillBest.has(id) || kept(id)) continue;
    let amount = player.getInventory().getAmount(id);
    for (const bank of bankTabs(player)) amount += bank.getAmount?.(id) ?? 0;
    // A worn copy stays on; spares go.
    if (equipment.getAmount?.(id) > 0 && amount <= 0) continue;
    if (amount > 0) result.push([id, amount]);
  }
  return result;
}

/** Takes every `id` out of the bag and bank. Returns how many it took. */
function takeAll(player, id) {
  let taken = 0;
  const inventory = player.getInventory();
  const carried = inventory.getAmount(id);
  if (carried > 0) {
    inventory.deleteNumber(id, carried);
    inventory.refreshItems?.();
    taken += carried;
  }
  for (const bank of bankTabs(player)) {
    const held = bank.getAmount?.(id) ?? 0;
    if (held > 0) {
      bank.deleteNumber(id, held);
      taken += held;
    }
  }
  return taken;
}

// --- supplies (food, runes, arrows, bait, fishing tools): its own stock, bought in bulk ---
const NEEDS_ATTRIBUTE = "bot:supply-needs";

/** How many it has: bag, bank and worn. */
function total(player, id) {
  if (!Number.isInteger(id) || id < 0) return 0;
  let amount = (player.getInventory?.()?.getAmount?.(id) ?? 0) + (player.getEquipment?.()?.getAmount?.(id) ?? 0);
  for (const bank of bankTabs(player)) amount += bank.getAmount?.(id) ?? 0;
  return amount;
}

function needs(player) {
  let map = player?.getAttribute?.(NEEDS_ATTRIBUTE);
  if (!(map instanceof Map)) {
    map = new Map();
    player?.setAttribute?.(NEEDS_ATTRIBUTE, map);
  }
  return map;
}

/**
 * Supplies for `key` ("food", "rune:556", "ammo", "bait:314", "tool:303"): `candidates` are what
 * its levels allow, best first. Returns the best one it has any of (or null), and notes what to
 * buy: the best candidate when it has fewer than `low` of it. Urgent when it has none it can use
 * (bought before gear upgrades); otherwise only bought with spare coins.
 */
function stock(player, key, candidates, { low = 1, buy = 1 } = {}) {
  const list = (candidates ?? []).filter((id) => Number.isInteger(id) && id >= 0);
  const use = list.find((id) => total(player, id) > 0) ?? null;
  const top = list[0];
  const map = needs(player);
  if (Number.isInteger(top) && total(player, top) < low) {
    map.set(key, { id: top, low, amount: Math.max(1, buy - total(player, top)), urgent: use === null || total(player, use) < low, at: Date.now() });
  } else {
    map.delete(key);
  }
  return use;
}

/** Moves `id` from the bank into the bag until the bag holds `amount` (or the bank runs out). */
function withdraw(player, id, amount) {
  const inventory = player.getInventory();
  let missing = amount - inventory.getAmount(id);
  for (const bank of bankTabs(player)) {
    if (missing <= 0) break;
    const held = bank.getAmount?.(id) ?? 0;
    const take = Math.min(held, missing);
    if (take <= 0) continue;
    const stackable = Item ? new Item(id, 1).getDefinition?.()?.isStackable?.() === true : true;
    const room = stackable ? (inventory.getAmount(id) > 0 || inventory.getFreeSlots() > 0 ? take : 0) : Math.min(take, inventory.getFreeSlots());
    if (room <= 0) break;
    bank.deleteNumber(id, room);
    inventory.adds(id, room);
    missing -= room;
  }
  inventory.refreshItems?.();
  return inventory.getAmount(id);
}

/** Puts every `id` in the bag back in the bank. */
function bankAll(player, id) {
  const amount = player.getInventory().getAmount(id);
  if (amount <= 0) return;
  player.getInventory().deleteNumber(id, amount);
  putAway(player, id, amount);
  player.getInventory().refreshItems?.();
}

// --- ironmen: no Grand Exchange; from 55 Magic they High Alch what they don't need ---
const IRON_MODE_ATTRIBUTE = "ironman:mode";
const IRON_MODES = ["ironman", "hardcore", "ultimate", "group", "group-hardcore", "group-unranked"];
const HIGH_ALCH_LEVEL = 55;
const HIGH_ALCH_XP = 65;
let ItemDefinition = null;
try {
  ItemDefinition = require("../../../src/main/typescript/elvarg/game/definition/ItemDefinition").ItemDefinition;
} catch {
  ItemDefinition = null;
}
let Skill = null;
try {
  Skill = require("../../../src/main/typescript/elvarg/game/model/Skill").Skill;
} catch {
  Skill = null;
}
const definitionOf = (id) => ItemDefinition?.forId?.(id) ?? (Item ? new Item(id, 1).getDefinition?.() : null);
const nameOf = (id) => String(definitionOf(id)?.getName?.() ?? "");

function isIron(player) {
  return IRON_MODES.includes(player?.getAttribute?.(IRON_MODE_ATTRIBUTE));
}

const NATURE = () => idByName("Nature rune");
const FIRE = () => idByName("Fire rune");
const idCache = new Map();
function idByName(name) {
  if (idCache.has(name)) return idCache.get(name);
  let id = null;
  try {
    const ids = require("../../../src/main/typescript/elvarg/util/ItemIdentifiers").ItemIdentifiers;
    id = ids?.[name.toUpperCase().replace(/ /g, "_")] ?? null;
  } catch {
    id = null;
  }
  idCache.set(name, id);
  return id;
}

/** Its weapon is a fire staff (unlimited fire runes). */
function fireStaff(player) {
  const weapon = player.getEquipment?.()?.getItems?.()?.[3]?.getId?.() ?? -1;
  const name = nameOf(weapon).toLowerCase();
  return weapon >= 0 && /staff/.test(name) && /(fire|lava|smoke|steam)/.test(name);
}

/** How many High Alchemy casts it has the level and runes for. */
function alchCasts(player) {
  const magic = Skill ? player.getSkillManager?.()?.getMaxLevel?.(Skill.MAGIC) ?? 1 : 1;
  if (magic < HIGH_ALCH_LEVEL) return 0;
  const natures = total(player, NATURE());
  const fires = fireStaff(player) ? Infinity : Math.floor(total(player, FIRE()) / 5);
  return Math.max(0, Math.min(natures, fires));
}

/** Takes `amount` of `id` from the bag, then the bank. Returns how many it took. */
function takeSome(player, id, amount) {
  let taken = 0;
  const inventory = player.getInventory();
  const carried = Math.min(amount, inventory.getAmount(id));
  if (carried > 0) {
    inventory.deleteNumber(id, carried);
    taken += carried;
  }
  for (const bank of bankTabs(player)) {
    if (taken >= amount) break;
    const take = Math.min(amount - taken, bank.getAmount?.(id) ?? 0);
    if (take > 0) {
      bank.deleteNumber(id, take);
      taken += take;
    }
  }
  inventory.refreshItems?.();
  return taken;
}

/**
 * High Alchemy on `list` [[id, amount]] (bag first, then bank): a nature rune and 5 fire runes
 * (none with a fire staff) a cast, 65 Magic XP, the item's high alch value in coins (to the bank).
 * Coins and runes are never alched. Returns { casts, coins, items: [[id, amount]] }.
 */
function highAlch(player, list) {
  let casts = alchCasts(player);
  const result = { casts: 0, coins: 0, items: [] };
  const coinsId = idByName("Coins");
  const staff = fireStaff(player);
  for (const [id, wanted] of list) {
    if (casts <= 0) break;
    if (id === coinsId || /rune$/i.test(nameOf(id))) continue;
    if (definitionOf(id)?.isTradeable?.() === false) continue;
    const value = Math.max(0, Number(definitionOf(id)?.getHighAlchValue?.() ?? 0) || 0);
    if (value <= 0) continue;
    const amount = takeSome(player, id, Math.min(wanted, casts));
    if (amount <= 0) continue;
    takeSome(player, NATURE(), amount);
    if (!staff) takeSome(player, FIRE(), amount * 5);
    casts -= amount;
    result.casts += amount;
    result.coins += value * amount;
    result.items.push([id, amount]);
  }
  if (result.casts > 0) {
    if (Skill) player.getSkillManager?.()?.addExperiences?.(Skill.MAGIC, HIGH_ALCH_XP * result.casts);
    if (coinsId != null) putAway(player, coinsId, Math.min(result.coins, 2147483647 - total(player, coinsId)));
  }
  return result;
}

// Food it buys and eats by Hitpoints level, best first (as TrainCombat's own list).
const FOOD_LADDER = [
  [55, "SWORDFISH"], [40, "LOBSTER"], [30, "TUNA"], [25, "SALMON"], [20, "PIKE"], [10, "TROUT"],
  [5, "HERRING"], [5, "SARDINE"], [1, "ANCHOVIES"], [1, "SHRIMPS"], [1, "COOKED_CHICKEN"], [1, "COOKED_MEAT"], [1, "BREAD"],
];
// Favour a full-inventory choice holding this action ("cook": a fisher with no food cooks its catch).
const PREFER_ACTION_ATTRIBUTE = "bot:prefer-action";

/** The food its Hitpoints level allows, best first. */
function foodsFor(player) {
  const hitpoints = Skill ? player.getSkillManager?.()?.getMaxLevel?.(Skill.HITPOINTS) ?? 10 : 10;
  return FOOD_LADDER.filter(([minLevel]) => hitpoints >= minLevel).map(([, key]) => idByName(key)).filter((id) => Number.isInteger(id));
}

/** Any food at all: bag or bank. */
function hasFood(player) {
  return foodsFor(player).some((id) => total(player, id) > 0);
}

// --- bank clean-up: what it doesn't need is sold (GE) or alched (ironmen) on its trips ---
const TOOL_NAMES = /^(small fishing net|big fishing net|fishing rod|fly fishing rod|harpoon|lobster pot|tinderbox|hammer|chisel|knife|needle|shears|bucket|pot|.* axe|.* pickaxe)$/i;
const SUPPLY_NAMES = /( rune|arrows?|feather|fishing bait)$/i;
// Server custom (kofi, 2026-11-23): Marks of Grace are kept for the Graceful outfit (never sold, dropped or alched).
// Server custom (kofi, 2026-11-25): dragonhides and dragon leather (crafting) and dragon-class bones (the Chaos altar) too.
const KEEP_NAMES = /^(clue scroll|reward casket|mark of grace)|( talisman| essence|^tiara| tiara| dragonhide| dragon leather)$|^(dragon|superior dragon|lava dragon|wyvern|drake|hydra|dagannoth|wyrm|babydragon|baby dragon) bones$/i;
// Teleports it keeps (Teleports.PlayerBots.js buys and uses them): tablets, the teleport jewellery
// (any charge), and the unlimited ones.
const TELEPORT_NAMES = /( teleport$|^(amulet of (eternal )?glory|games necklace|ring of dueling|combat bracelet|skills necklace|ring of wealth|digsite pendant|necklace of passage|burning amulet|slayer ring|ring of returning|ectophial|royal seed pod|xeric's talisman|drakan's medallion|enchanted lyre|ring of the elements|giantsoul amulet))/i;

/** Its gear rankings as plain data (kept in its roster entry over restarts). */
function exportRanks(player) {
  return Object.fromEntries(ranks(player));
}
function importRanks(player, saved) {
  if (!saved || typeof saved !== "object") return;
  const map = ranks(player);
  for (const [key, ids] of Object.entries(saved)) if (!map.has(key) && Array.isArray(ids)) map.set(key, ids.filter(Number.isInteger));
}

/**
 * What it can do without, from the bag and the bank: [[id, amount]]. Kept: coins, food, runes,
 * arrows, bait, tools, clue scrolls, keepGear, `keep` (quest items), the best piece of each
 * ranking (and one spare), and one of any other wearable. Everything else goes, with outgrown
 * gear (ranked below the best it owns) and spare copies.
 */
function cleanup(player, keep = new Set()) {
  // Server custom (kofi, 2026-11-23): a team bank holds teammates' gear and supplies: nothing is outgrown there.
  if (teamBankOf(player)) return [];
  const counts = new Map();
  const add = (container) => {
    for (const item of container?.getItems?.() ?? []) {
      const id = item?.getId?.() ?? -1;
      if (id >= 0 && item.getAmount() > 0) counts.set(id, (counts.get(id) ?? 0) + item.getAmount());
    }
  };
  add(player.getInventory());
  for (const bank of bankTabs(player)) add(bank);
  const coinsId = idByName("Coins");
  const foods = new Set(foodsFor(player));
  const best = new Set();
  const ranked = new Set();
  for (const list of ranks(player).values()) {
    const index = list.findIndex((id) => owns(player, id));
    if (index >= 0) best.add(list[index]);
    for (const id of list) ranked.add(id);
  }
  const worn = (id) => player.getEquipment?.()?.getAmount?.(id) > 0;
  const result = [];
  for (const [id, amount] of counts) {
    const name = nameOf(id);
    if (!name || id === coinsId || foods.has(id) || keep.has(id) || kept(id)) continue;
    if (TELEPORT_NAMES.test(name)) continue;
    if (TOOL_NAMES.test(name) || SUPPLY_NAMES.test(name) || KEEP_NAMES.test(name)) {
      // One of each tool is plenty.
      if (TOOL_NAMES.test(name) && !definitionOf(id)?.isStackable?.() && amount > 1) result.push([id, amount - 1]);
      continue;
    }
    const wearable = (definitionOf(id)?.getEquipmentType?.()?.getSlot?.() ?? -1) >= 0;
    if (best.has(id)) {
      // The best it owns: one spare beside the worn one (two if none is worn).
      const spare = amount - (worn(id) ? 1 : 2);
      if (spare > 0) result.push([id, spare]);
      continue;
    }
    if (ranked.has(id) && !best.has(id)) {
      // Ranked below the best it owns for every list it is in: outgrown.
      result.push([id, amount]);
      continue;
    }
    if (wearable) {
      // Gear outside its rankings (another style's, a clue reward): keep one.
      if (amount > 1) result.push([id, amount - 1]);
      continue;
    }
    result.push([id, amount]);
  }
  return result;
}

module.exports = {
  exportRanks,
  importRanks,
  cleanup,
  FOOD_LADDER,
  PREFER_ACTION_ATTRIBUTE,
  foodsFor,
  hasFood,
  isIron,
  alchCasts,
  highAlch,
  takeSome,
  HIGH_ALCH_LEVEL,
  NEEDS_ATTRIBUTE,
  total,
  needs,
  stock,
  withdraw,
  bankAll,
  setKeep,
  kept,
  RANKS_ATTRIBUTE,
  rank,
  outgrown,
  takeAll,
  bankTabs,
  EARNED_ATTRIBUTE,
  WISHES_ATTRIBUTE,
  PREFER_SELL_ATTRIBUTE,
  isEarned,
  owns,
  ownsEnough,
  setGearCopies,
  takeOut,
  putAway,
  wear,
  wishes,
  wish,
};
