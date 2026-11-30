"use strict";

/**
 * ::sexy            - every outfit piece made in Creator Studio on 29 Nov 2026 goes to the inventory (the rest to the bank).
 * ::sexy <set>      - wear one set: what was worn on the body and legs goes to the bank.
 * Sets: black, beach, red, white, pink, halter, dancer, harness, thong, corset, sequin, slip, bustier, boots.
 * Add a set here when a new one is ported.
 */

const SETS = {
  beach: { name: "Beach Summer Fun", body: 50449, legs: 50450 },
  black: { name: "Black bikini", body: 50451, legs: 50452 },
  red: { name: "Red lace", body: 50453, legs: 50454 },
  white: { name: "White lace", body: 50455, legs: 50456 },
  pink: { name: "Pink silk", body: 50457, legs: 50458 },
  halter: { name: "Purple halter", body: 50459, legs: 50460 },
  dancer: { name: "Dancer", body: 50461, legs: 50462 },
  harness: { name: "Black harness", body: 50463, legs: 50464 },
  thong: { name: "Orange thong bikini", body: 50465, legs: 50466 },
  corset: { name: "Burgundy corset", body: 50467, legs: 50468 },
  sequin: { name: "Sequin halter dress", body: 50469, legs: 50470 },
  slip: { name: "Red slip dress", body: 50471, legs: 50472 },
  bustier: { name: "Black bustier dress", body: 50473, legs: 50474 },
  boots: { name: "Black bikini with thigh boots", body: 50451, legs: 50475 },
};
const USAGE = `Use ::sexy for every piece, or ::sexy <${Object.keys(SETS).join("|")}> to wear one set.`;

let pluginApi = null;

function toBank(player, item) {
  const { Bank } = pluginApi.core;
  player.getBank(Bank.getTabForItem(player, item.getId())).add(item, false);
}

/** Every piece: inventory first, the bank when it is full. */
function giveAll(player) {
  const { Item } = pluginApi.core;
  const inventory = player.getInventory();
  let banked = 0;
  for (const set of Object.values(SETS)) {
    for (const id of [set.body, set.legs]) {
      const item = new Item(id, 1);
      if (inventory.getFreeSlots() > 0) inventory.add(item);
      else { toBank(player, item); banked += 1; }
    }
  }
  player.sendMessage(`You get ${Object.keys(SETS).length} outfits${banked ? ` (${banked} pieces went to your bank)` : ""}. ::sexy <name> wears one.`);
}

function wear(player, set) {
  const { Item, Equipment, Flag } = pluginApi.core;
  const equipment = player.getEquipment();
  for (const [slot, id] of [[Equipment.BODY_SLOT, set.body], [Equipment.LEG_SLOT, set.legs]]) {
    const worn = equipment.getItems()[slot];
    if (worn && worn.getId() > 0 && worn.getAmount() > 0) toBank(player, worn);
    equipment.setItem(slot, new Item(id, 1));
  }
  pluginApi.getBonusManager().update(player);
  equipment.refreshItems();
  player.getUpdateFlag().flag(Flag.APPEARANCE);
  player.sendMessage(`You put on the ${set.name} set. What you wore on your body and legs went to your bank.`);
}

function sexy({ player, parts }) {
  const which = String(parts?.[1] ?? "").toLowerCase();
  if (!which) { giveAll(player); return true; }
  const set = SETS[which];
  if (!set) { player.sendMessage(USAGE); return true; }
  wear(player, set);
  return true;
}

module.exports = {
  name: "SexyOutfits",
  description: "Developer ::sexy command: gives every Creator Studio outfit piece, or wears one set by name.",
  register(api) {
    pluginApi = api;
    api.registerCommand("sexy", sexy, api.core.PlayerRights.DEVELOPER, "Outfits from Creator Studio: ::sexy for all, ::sexy <set> to wear one");
  },
  SETS,
};
