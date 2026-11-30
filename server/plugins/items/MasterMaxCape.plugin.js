/**
 * The RS3 Master max cape (50339), Master completionist cape (50366) and Master completionist cape
 * (t) (50367) merge like the OSRS max cape (skillcapes/MaxCape.SkillCapes.js): one of the OSRS max
 * cape's merge items (fire cape, infernal cape, god capes, imbued god capes, Ava's accumulator /
 * assembler, Masori assembler, Ardougne cloak, mythical cape, blessed Dizana's quiver, and their
 * Trouver-locked (l) copies) used on the cape makes that variant in the item's colours, with matching
 * particles (the fire and infernal ones with the OSRS max capes' animated lava). The Master max cape
 * needs its hood carried and gives the matching hood too; the completionist capes have no hood.
 * A knife takes a merged cape apart again into its cape and the item (a carried matching hood turns
 * back into the Master max hood). Preset copies never merge. ::rs3capes (RS3CapeParticles) spawns them all.
 *
 * Items, colours and particles: scripts/rs3-port/port_master_max_variants.py, which writes
 * data/master-max-capes.json (this plugin's table). Each variant's stats come from the OSRS merged
 * max cape it matches.
 */
const DATA = require("./data/master-max-capes.json");
const CAPES_DATA = require("./data/skillcapes.json");

const NAVY = "<col=000080>";
const BLACK = "<col=000000>";
const PRESET_TEXT = "Preset items cannot be used for this.";

let api;
let core;
/** base cape id -> { base, items: OSRS item id -> { variant, cape (merged cape id), locked } } */
const BY_BASE = new Map();
/** merged cape id -> { base, variant, item (OSRS item id) } */
const BY_CAPE = new Map();
let notBlessed = -1;

function load() {
  BY_BASE.clear();
  BY_CAPE.clear();
  for (const base of DATA.bases) {
    const items = new Map();
    for (const variant of base.variants) {
      for (const entry of variant.items) {
        const item = core.CacheDefinitions.getObjId(entry.item);
        if (!Number.isInteger(item)) {
          console.warn(`[master-max-cape] unknown item gameval ${entry.item}`);
          continue;
        }
        items.set(item, { variant, cape: entry.cape, locked: entry.locked === true });
        BY_CAPE.set(entry.cape, { base, variant, item });
      }
    }
    BY_BASE.set(base.cape, { base, items });
  }
  notBlessed = core.CacheDefinitions.getObjId(CAPES_DATA.combinedNotBlessed) ?? -1;
  console.info(`[master-max-cape] ${DATA.bases.length} capes, ${BY_CAPE.size} merged capes`);
}

function itemName(id) {
  return core.ItemDefinition.forId(id)?.getName?.() ?? "item";
}

/** Preset (and other untradeable or unbankable) copies keep their restrictions, so they never convert. */
function restricted(item) {
  const { Item } = core;
  return !!item && (item.isPresetItem?.() === true
    || item.getMetaValue?.(Item.PRESET_META) === true
    || item.getMetaValue?.(Item.UNTRADEABLE_META) === true
    || item.getMetaValue?.(Item.UNBANKABLE_META) === true);
}

function plainSlot(inventory, itemId) {
  return inventory.getItems().findIndex((item) => item && item.getId() === itemId && !restricted(item));
}

function itemBox(player, itemId, text, second = null) {
  const chain = new core.DialogueChainBuilder();
  chain.add(second === null
    ? new core.ItemStatementDialogue(0, itemId, text)
    : new core.DoubleItemStatementDialogue(0, itemId, second, text));
  player.getDialogueManager().startDialogues(chain);
}

function merge(player, base, itemId, entry) {
  const inventory = player.getInventory();
  const slots = [base.cape, ...(base.hood ? [base.hood] : []), itemId].map((id) => plainSlot(inventory, id));
  if (slots.some((slot) => slot < 0)) return;
  for (const slot of slots) inventory.deleteAtSlot(slot, 1);
  inventory.adds(entry.cape, 1);
  if (base.hood && entry.variant.hood) inventory.adds(entry.variant.hood, 1);
  itemBox(player, entry.cape, `You combine ${entry.variant.label} and your ${base.name} as one.`);
}

function mergeOnUse(event) {
  const { player, usedItem, usedWithItem, usedItemId, usedWithItemId } = event;
  const target = BY_BASE.get(usedItemId) ?? BY_BASE.get(usedWithItemId);
  if (!target) return;
  const { base } = target;
  const other = usedItemId === base.cape ? usedWithItemId : usedItemId;
  if (other === notBlessed) {
    event.handled = true;
    player.sendMessage(`You can only combine a Blessed dizana's quiver with a ${base.name}.`);
    return;
  }
  const entry = target.items.get(other);
  if (!entry) return;
  event.handled = true;
  if (restricted(usedItem) || restricted(usedWithItem)) {
    player.sendMessage(PRESET_TEXT);
    return;
  }
  if (base.hood && !player.getInventory().contains(base.hood)) {
    player.sendMessage("You need your master max hood to be able to combine those.");
    return;
  }
  const name = itemName(other);
  if (entry.locked) {
    api.sendMultiChatboxPrompt(player, `Combine your ${name} with your ${base.name}?`,
      `Yes - combine this item with your ${base.name}.`, () => merge(player, base, other, entry),
      "No! I don't want to lose my item.", () => {});
  } else {
    api.sendMultiChatboxPrompt(player, `You will lose your ${name} if you proceed!`,
      `Yes - combine this item with your ${base.name} and lose it.`, () => merge(player, base, other, entry),
      "No! I don't want to lose my item.", () => {});
  }
}

function disassemble(player, capeId) {
  const entry = BY_CAPE.get(capeId);
  const inventory = player.getInventory();
  if (!entry || !inventory.contains(capeId)) return;
  if (inventory.getFreeSlots() < 1) {
    player.sendMessage("You don't have enough inventory space to disassemble that.");
    return;
  }
  const name = itemName(capeId);
  inventory.deleteNumber(capeId, 1);
  inventory.adds(entry.base.cape, 1);
  inventory.adds(entry.item, 1);
  if (entry.base.hood && entry.variant.hood && inventory.contains(entry.variant.hood)) {
    inventory.deleteNumber(entry.variant.hood, 1);
    inventory.adds(entry.base.hood, 1);
  }
  itemBox(player, entry.base.cape, `You disassemble your ${NAVY}${name}${BLACK} back into its original form.`, entry.item);
}

function disassembleOnUse(event) {
  const { player, usedItemId, usedWithItemId } = event;
  const knife = core.ItemIdentifiers.KNIFE;
  const capeId = usedItemId === knife ? usedWithItemId : usedWithItemId === knife ? usedItemId : null;
  const entry = capeId === null ? null : BY_CAPE.get(capeId);
  if (!entry) return;
  event.handled = true;
  const name = itemName(capeId);
  api.sendMultiChatboxPrompt(player, `Disassemble the ${name}?`,
    `Yes - get back the ${entry.base.name} and ${itemName(entry.item)}.`, () => disassemble(player, capeId),
    "No, leave it as is.", () => {});
}

module.exports = {
  name: "MasterMaxCape",
  description: "Merges the OSRS max cape's merge items into the RS3 Master max cape, and takes them apart with a knife.",
  _test: { BY_BASE, BY_CAPE, mergeOnUse, disassembleOnUse, merge, disassemble, load },
  register(pluginApi) {
    api = pluginApi;
    core = api.core;
    api.onServerStartup(() => {
      try { load(); } catch (error) { console.warn("[master-max-cape] load failed:", error?.message ?? error); }
    });
    api.onItemOnItem(mergeOnUse);
    api.onItemOnItem(disassembleOnUse);
  },
};
