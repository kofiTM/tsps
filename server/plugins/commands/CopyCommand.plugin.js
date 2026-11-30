"use strict";

/**
 * ::copy <player> - a developer takes on an online player's inventory and worn equipment.
 * Every slot is copied as it is (amounts, charges and other item meta included) into the same
 * slot. What the developer had in their inventory and worn goes to their bank first, so nothing
 * is lost. The other player's items are left untouched.
 */

const USAGE = "Use ::copy <player>.";

let pluginApi = null;

function core() {
  return pluginApi.core;
}

/** Everything after the command word ("::copy some name" -> "some name"). */
function targetName(raw) {
  return String(raw ?? "").replace(/^\S+/, "").trim().replace(/_/g, " ");
}

/** The online player with this name, or else the only one whose name starts with it. */
function findOnlinePlayer(name) {
  const { World } = core();
  const exact = World.getPlayerByName(name);
  if (exact) return exact;
  const wanted = name.toLowerCase();
  const matches = [];
  World.getPlayers().forEach((player) => {
    const username = player?.getUsername?.();
    if (typeof username === "string" && username.toLowerCase().startsWith(wanted)) matches.push(player);
  });
  return matches.length === 1 ? matches[0] : null;
}

function isRealItem(item) {
  return item && item.getId() > 0 && item.getAmount() > 0;
}

/** Puts every item in the container into the player's bank and empties it. */
function bankAll(player, container) {
  const { Bank } = core();
  for (const item of container.getCopiedItems()) {
    if (isRealItem(item)) player.getBank(Bank.getTabForItem(player, item.getId())).add(item, false);
  }
  container.resetItems();
}

/** Same slot, cloned item: the source container is never shared or changed. */
function copySlots(from, to) {
  const items = from.getCopiedItems();
  for (let slot = 0; slot < items.length; slot++) {
    if (isRealItem(items[slot])) to.setItem(slot, items[slot]);
  }
}

function copyLoadout(player, target) {
  const { Flag, WeaponInterfaceManager, Autocasting } = core();
  const inventory = player.getInventory();
  const equipment = player.getEquipment();

  bankAll(player, inventory);
  bankAll(player, equipment);
  copySlots(target.getInventory(), inventory);
  copySlots(target.getEquipment(), equipment);

  player.setSpecialActivated?.(false);
  player.getPacketSender().sendSpecialAttackState?.(false);
  Autocasting.setAutocast(player, null);
  WeaponInterfaceManager.assign(player);
  pluginApi.getBonusManager().update(player);
  inventory.refreshItems();
  equipment.refreshItems();
  player.getUpdateFlag().flag(Flag.APPEARANCE);
}

function copyCommand({ player, raw }) {
  const name = targetName(raw);
  if (!name) {
    player.sendMessage(USAGE);
    return true;
  }
  const target = findOnlinePlayer(name);
  if (!target) {
    player.sendMessage(`No online player called ${name} (or more than one starts with that).`);
    return true;
  }
  if (target === player) {
    player.sendMessage("You can't copy yourself.");
    return true;
  }
  copyLoadout(player, target);
  pluginApi.emitCustomEvent("persistence:save", { player, reason: "loadout-copy" });
  player.sendMessage(`You copied ${target.getUsername()}'s inventory and worn equipment. Your own items went to your bank.`);
  return true;
}

module.exports = {
  name: "CopyCommand",
  description: "Developer ::copy <player> command that copies an online player's inventory and worn equipment (own items go to the bank).",
  register(api) {
    pluginApi = api;
    api.registerCommand("copy", copyCommand, api.core.PlayerRights.DEVELOPER, "Copy a player's inventory and worn gear (yours goes to the bank)");
  },
  copyCommand,
};
