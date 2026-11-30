/**
 * Player editor: Inventory, Equipment and Bank, and the item search that adds to them.
 *
 *   Inventory  the 28 slots as the inventory draws them. Select a slot for its preview; set, add
 *              to or remove its quantity, or remove the stack (also on its right-click menu).
 *              Drag a slot onto another to swap them.
 *   Equipment  the worn slots as the equipment tab draws them; select one to unequip, delete or
 *              change its amount. Add item wears what's picked in its own slot, unchecked.
 *   Bank       the bank's tabs (Main, Tab 1... and New) over the tab's slots. A click sets an
 *              item's quantity; right-click adds or removes. Drag onto a slot to swap, onto a tab
 *              (or New) to put it there.
 */
const { WORN_LAYOUT, BANK_TABS } = require("./Layout.AdminPanel");

const MAX_AMOUNT = 2147483647;
const INVENTORY_SLOTS = 28;
const BANK_ID_STEP = 2000;

const itemName = (core, id) => core.ItemDefinition.forId(id)?.getName?.() ?? `Item ${id}`;
const isStackable = (core, id) => core.ItemDefinition.forId(id)?.isStackable?.() === true;
const valid = (item) => item?.getId?.() > 0 && item.getAmount() > 0;

function refuseOthers(context) {
  if (context.canEdit(context.target)) return false;
  context.say(`You can't edit ${context.targetName}: their rank is not below yours.`);
  return true;
}

function itemPanel(context, item, where, slotText) {
  const { core } = context;
  const stackable = isStackable(core, item.getId());
  return {
    title: itemName(core, item.getId()),
    subtitle: `For ${context.targetName}'s ${where}`,
    info: `${stackable ? "Stackable" : "One per slot"} / Item ${item.getId()}${item.getAmount() > 1 ? ` / x${item.getAmount().toLocaleString("en-US")}` : ""}`,
    description: core.ItemDefinition.forId(item.getId())?.getExamine?.() ?? "",
  };
}

/** The container a row's item is in, read fresh: the target can change between ticks. */
const containerOf = (context, data) => (data.tab === undefined ? context.target.getInventory() : context.target.getBank(data.tab));
const placeOf = (data) => (data.tab === undefined ? "inventory" : "bank");

function changed(context, data, text) {
  if (data.tab === undefined) context.target.getInventory().refreshItems();
  context.save(context.target, placeOf(data));
  context.refresh();
  context.say(text);
}

/** Sets, adds to or takes from the amount of this item (0 removes it). */
function applyQuantity(context, data, mode, amount) {
  if (refuseOthers(context)) return;
  const { core } = context;
  const container = containerOf(context, data);
  const held = container.getAmount(data.id);
  const wanted = mode === "set" ? amount : mode === "add" ? held + amount : held - amount;
  const goal = Math.max(0, Math.min(MAX_AMOUNT, wanted));
  if (goal > held) {
    const room = data.tab === undefined ? container.getAddableAmount(new core.Item(data.id, goal - held)) : goal - held;
    if (room > 0) container.add(new core.Item(data.id, room), false);
  } else if (goal < held) {
    container.delete(data.id, held - goal);
  }
  const now = containerOf(context, data).getAmount(data.id);
  changed(context, data, `Set ${itemName(core, data.id)} to ${now} in ${context.targetName}'s ${placeOf(data)}.`);
}

function askQuantity(context, data, mode) {
  const verb = { set: "Set", add: "Add to", remove: "Remove from" }[mode];
  context.askAmount(`${verb} ${itemName(context.core, data.id)} quantity for ${context.targetName}?${mode === "set" ? " (0 removes)" : ""}`,
    (amount) => applyQuantity(context, data, mode, Math.max(0, amount)));
}

function removeStack(context, data) {
  if (refuseOthers(context)) return;
  const container = containerOf(context, data);
  const item = container.getItems()[data.slot];
  if (!item || item.getId() !== data.id) return;
  container.deleteAtSlot(data.slot, item.getAmount(), false);
  changed(context, data, `Removed ${item.getAmount().toLocaleString("en-US")} x ${itemName(context.core, data.id)} from ${context.targetName}'s ${placeOf(data)}.`);
}

function quantityActions(data) {
  return [
    { label: "Set quantity", run: (ctx) => askQuantity(ctx, data, "set") },
    { label: "Add quantity", run: (ctx) => askQuantity(ctx, data, "add") },
    { label: "Remove quantity", run: (ctx) => askQuantity(ctx, data, "remove") },
    { label: "Remove stack", run: (ctx) => removeStack(ctx, data) },
  ];
}

function inventoryRows(context) {
  const items = context.target.getInventory().getItems();
  return Array.from({ length: INVENTORY_SLOTS }, (_, slot) => {
    const item = items[slot];
    if (!valid(item)) return { id: slot + 1, name: "", empty: true, data: { slot, id: -1 }, actions: [] };
    const data = { slot, id: item.getId() };
    return {
      id: slot + 1, name: itemName(context.core, item.getId()), icon: item.getId(), amount: item.getAmount(),
      showAmount: item.getAmount() > 1 || isStackable(context.core, item.getId()),
      panel: itemPanel(context, item, "inventory", `Slot ${slot + 1}`), data, actions: quantityActions(data),
    };
  });
}

function dropInventory(context, source, target) {
  if (refuseOthers(context)) return;
  context.target.getInventory().swap(source.data.slot, target.data.slot).refreshItems();
  context.save(context.target, "inventory");
  context.refresh();
  context.say(`Moved ${source.data.id > 0 ? itemName(context.core, source.data.id) : "the empty slot"} in ${context.targetName}'s inventory.`);
}

/** Into the inventory, else the bank. */
function stow(context, item) {
  const { core, target } = context;
  const inventory = target.getInventory();
  if (inventory.getAddableAmount(item) >= item.getAmount()) {
    inventory.add(item, true);
    return "inventory";
  }
  const bankId = core.ItemDefinition.forId(item.getId()).unNote?.() ?? item.getId();
  target.getBank(core.Bank.getTabForItem(target, bankId)).add(new core.Item(bankId, item.getAmount()), false);
  return "bank";
}

function wornChanged(context, text) {
  const { core, target, api } = context;
  core.WeaponInterfaceManager.assign(target);
  api.getBonusManager?.()?.update?.(target);
  target.getEquipment().refreshItems();
  target.getUpdateFlag().flag(core.Flag.APPEARANCE);
  context.save(target, "equipment");
  context.refresh();
  context.say(text);
}

function unequip(context, slot, keep) {
  if (refuseOthers(context)) return;
  const equipment = context.target.getEquipment();
  const item = equipment.getItems()[slot];
  if (!valid(item)) return;
  const copy = new context.core.Item(item.getId(), item.getAmount());
  equipment.setItem(slot, new context.core.Item(-1, 0));
  const where = keep ? stow(context, copy) : null;
  wornChanged(context, keep
    ? `Moved ${itemName(context.core, copy.getId())} to ${context.targetName}'s ${where}.`
    : `Deleted ${itemName(context.core, copy.getId())} from ${context.targetName}'s equipment.`);
}

function setWornAmount(context, slot, amount) {
  if (amount <= 0) {
    unequip(context, slot, false);
    return;
  }
  if (refuseOthers(context)) return;
  const equipment = context.target.getEquipment();
  const item = equipment.getItems()[slot];
  if (!valid(item)) return;
  equipment.setItem(slot, new context.core.Item(item.getId(), Math.min(MAX_AMOUNT, amount)));
  wornChanged(context, `Set ${itemName(context.core, item.getId())} to ${amount} in ${context.targetName}'s equipment.`);
}

function equipmentRows(context) {
  const { core } = context;
  const items = context.target.getEquipment().getItems();
  return WORN_LAYOUT.map(([label, key, column, line, emptySprite], index) => {
    const slot = core.Equipment[key];
    const item = items[slot];
    const place = { id: index + 1, column, line, emptySprite, name: label };
    if (!valid(item)) {
      return { ...place, empty: true, panel: { title: label, subtitle: `For ${context.targetName}'s equipment`, info: "Nothing worn",
        description: "Add item wears an item here, with no requirement checks." }, actions: [] };
    }
    return {
      ...place, name: itemName(core, item.getId()), icon: item.getId(), amount: item.getAmount(),
      showAmount: item.getAmount() > 1,
      panel: itemPanel(context, item, "equipment", label),
      actions: [
        { label: "Unequip", run: (ctx) => unequip(ctx, slot, true) },
        { label: "Delete", run: (ctx) => unequip(ctx, slot, false) },
        ...(item.getAmount() > 1 || isStackable(core, item.getId())
          ? [{ label: "Set quantity", run: (ctx) => ctx.askAmount(`Set ${itemName(core, item.getId())} quantity? (0 removes)`, (amount) => setWornAmount(ctx, slot, amount)) }]
          : []),
      ],
    };
  });
}

/** Wears an item in its own slot, without requirements; what it replaces is stowed. */
function wear(context, id, amount) {
  const { core, target } = context;
  const slot = core.CacheDefinitions.getItem(id)?.wearPos ?? -1;
  if (!Number.isInteger(slot) || slot < 0) {
    context.say(`${itemName(core, id)} can't be worn.`);
    return;
  }
  const equipment = target.getEquipment();
  const definition = core.ItemDefinition.forId(id);
  const freed = [slot];
  if (slot === core.Equipment.WEAPON_SLOT && definition?.isDoubleHanded?.()) freed.push(core.Equipment.SHIELD_SLOT);
  if (slot === core.Equipment.SHIELD_SLOT && core.ItemDefinition.forId(equipment.getItems()[core.Equipment.WEAPON_SLOT]?.getId?.() ?? -1)?.isDoubleHanded?.()) {
    freed.push(core.Equipment.WEAPON_SLOT);
  }
  for (const taken of freed) {
    const old = equipment.getItems()[taken];
    const sameStack = taken === slot && old?.getId?.() === id && definition?.isStackable?.();
    if (valid(old) && !sameStack) {
      stow(context, new core.Item(old.getId(), old.getAmount()));
      equipment.setItem(taken, new core.Item(-1, 0));
    }
  }
  const current = equipment.getItems()[slot];
  const total = current?.getId?.() === id ? Math.min(MAX_AMOUNT, current.getAmount() + amount) : (definition?.isStackable?.() ? amount : 1);
  equipment.setItem(slot, new core.Item(id, total));
  wornChanged(context, `Added ${total} x ${itemName(core, id)} to ${context.targetName}'s equipment.`);
}

/** The bank tabs that hold something; the main tab always shows. */
function usedTabs(context) {
  const tabs = [0];
  for (let tab = 1; tab < BANK_TABS; tab++) {
    if ((context.target.getBank(tab)?.getItems?.() ?? []).some(valid)) tabs.push(tab);
  }
  return tabs;
}

function firstEmptyTab(context) {
  for (let tab = 1; tab < BANK_TABS; tab++) {
    if (!(context.target.getBank(tab)?.getItems?.() ?? []).some(valid)) return tab;
  }
  return undefined;
}

function bankRows(context) {
  if (!usedTabs(context).includes(context.state.bankTab)) context.state.bankTab = 0;
  const tab = context.state.bankTab;
  const rows = [];
  (context.target.getBank(tab)?.getItems?.() ?? []).forEach((item, slot) => {
    if (!valid(item)) return;
    const data = { tab, slot, id: item.getId() };
    rows.push({
      id: tab * BANK_ID_STEP + slot + 1, name: itemName(context.core, item.getId()), icon: item.getId(), amount: item.getAmount(), showAmount: true,
      panel: itemPanel(context, item, "bank", tab === 0 ? "Main tab" : `Tab ${tab}`), data, actions: quantityActions(data),
    });
  });
  return rows;
}

/** The tab row: [label, tab number, active]; the last is "New" (tab -1) while there's room. */
function bankExtra(context) {
  const tabs = usedTabs(context).map((tab) => [tab === 0 ? "Main" : `Tab ${tab}`, tab, tab === context.state.bankTab]);
  if (firstEmptyTab(context) !== undefined) tabs.push(["New", -1, false]);
  return { bankTabs: tabs };
}

function openBankTab(context, tab) {
  if (!usedTabs(context).includes(tab)) return;
  context.state.bankTab = tab;
  context.refresh();
}

function dropBank(context, source, target) {
  if (refuseOthers(context)) return;
  if (source.data.tab !== target.data.tab) {
    dropOnBankTab(context, source, target.data.tab);
    return;
  }
  context.target.getBank(source.data.tab).swap(source.data.slot, target.data.slot);
  context.save(context.target, "bank");
  context.refresh();
  context.say(`Moved ${itemName(context.core, source.data.id)} in ${context.targetName}'s bank.`);
}

/** Onto a tab (-1 = New): out of its own tab and in at the end of that one. */
function dropOnBankTab(context, source, tab) {
  if (refuseOthers(context)) return;
  const to = tab === -1 ? firstEmptyTab(context) : tab;
  const data = source.data;
  if (to === undefined || data?.tab === undefined || data.tab === to) return;
  const bank = context.target.getBank(data.tab);
  const item = bank.getItems()[data.slot];
  if (!item || item.getId() !== data.id) return;
  const amount = item.getAmount();
  bank.deleteAtSlot(data.slot, amount, false);
  context.target.getBank(to).add(new context.core.Item(data.id, amount), false);
  context.state.bankTab = to;
  context.save(context.target, "bank");
  context.refresh();
  context.say(`Moved ${itemName(context.core, data.id)} to ${to === 0 ? "the main tab" : `tab ${to}`} of ${context.targetName}'s bank.`);
}

/** Puts a searched item where the admin came from. */
function addItem(context, id, amount) {
  if (refuseOthers(context)) return;
  const { core, target, state } = context;
  if (!core.CacheDefinitions.hasItem(id)) return;
  if (state.addTo === "equipment") {
    wear(context, id, amount);
    return;
  }
  if (state.addTo === "bank") {
    const bankId = core.ItemDefinition.forId(id).unNote?.() ?? id;
    target.getBank(core.Bank.getTabForItem(target, bankId)).add(new core.Item(bankId, amount), false);
    context.save(target, "bank");
    context.say(`Added ${amount} x ${itemName(core, bankId)} to ${context.targetName}'s bank.`);
    return;
  }
  const inventory = target.getInventory();
  const room = inventory.getAddableAmount(new core.Item(id, amount));
  if (room <= 0) {
    context.say(`${context.targetName}'s inventory has no room for ${itemName(core, id)}.`);
    return;
  }
  inventory.add(new core.Item(id, room), true);
  context.save(target, "inventory");
  context.say(`Added ${room} x ${itemName(core, id)} to ${context.targetName}'s inventory${room < amount ? ` (only ${room} fit)` : ""}.`);
}

const addItemButton = (from) => () => ({ at: "top", label: "Add item", run: (ctx) => { ctx.state.addTo = from; ctx.open("add-item"); } });

const INVENTORY = {
  key: "inventory", layout: "inventory", tab: 2, rows: inventoryRows, drop: dropInventory, wide: addItemButton("inventory"),
};
const EQUIPMENT = { key: "equipment", layout: "equipment", tab: 2, rows: equipmentRows, wide: addItemButton("equipment") };
const BANK = {
  key: "bank", layout: "bank", tab: 2, rows: bankRows, extra: bankExtra, drop: dropBank, dropOnTab: dropOnBankTab,
  openTab: openBankTab, wide: addItemButton("bank"),
};

/** The name search behind Add item: Add 1 and Add quantity, into state.addTo. */
const ADD_ITEM = {
  key: "add-item", layout: "search", tab: 2, search: "items",
  parent: (context) => context.state.addTo ?? "inventory",
  hint: "Search for an item, select it to preview it, then add one or a quantity.",
  extra: (context) => ({ buttons: ["Add 1", "Add quantity"], subtitle: `For ${context.targetName}'s ${context.state.addTo ?? "inventory"}` }),
  wide: (context) => ({ at: "status", label: "Back to slots", run: (ctx) => ctx.open(context.state.addTo ?? "inventory") }),
  pick(context, id, index) {
    if (index === 0) addItem(context, id, 1);
    else if (index === 1) {
      context.askAmount(`How many ${itemName(context.core, id)} for ${context.targetName}?`, (amount) => {
        if (amount > 0) addItem(context, id, Math.min(MAX_AMOUNT, amount));
      });
    }
  },
};

module.exports = { INVENTORY, EQUIPMENT, BANK, ADD_ITEM, addItem, wear, applyQuantity };
