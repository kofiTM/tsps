"use strict";
// CUSTOM(population): restore a bot’s main weapon after a temporary KO or special switch.
const { CombatSpecial } = require("../../../../src/main/typescript/elvarg/game/content/combat/CombatSpecial");
const { CombatType } = require("../../../../src/main/typescript/elvarg/game/content/combat/CombatType");
const { EquipPacketListener } = require("../../../../src/main/typescript/elvarg/net/packet/impl/EquipPacketListener");
const { Inventory } = require("../../../../src/main/typescript/elvarg/game/model/container/impl/Inventory");
const { ItemDefinition } = require("../../../../src/main/typescript/elvarg/game/definition/ItemDefinition");
const cache = require("./PvpCombatRuntimeCache.PlayerBots");

// A special armed (or a granite maul's queued) this long without landing is let go: its target out of
// reach, or fighting someone else.
const ARMED_MS = 4800;
const weaponType = (id) => cache.classifyWeaponInterface(ItemDefinition.forId(id)?.getWeaponInterface?.());
const slotOf = (player, id) => Number(player.getInventory?.()?.getSlotForItemId?.(id) ?? -1);

function stowSpecWeapon({ player, state } = {}) {
  const pvp = state?.pvp;
  if (!pvp || player?.isPlayerBot?.() !== true) return false;
  const main = Number(pvp.generatedPrimaryWeaponId ?? -1);
  const weapon = cache.getWeaponId(player);
  const temporary = cache.isFinisherSwitch(weapon, main, player);
  // A single-style ranged or magic kit can also carry an ordinary melee finisher.
  const plainFinisher = (temporary && cache.PLAIN_KO_WEAPON_IDS.has(weapon)) ||
    (main > 0 && weapon > 0 && weapon !== main && !temporary && pvp.preferredCombatStyle !== "hybrid" &&
     weaponType(weapon) === CombatType.MELEE && weaponType(main) !== CombatType.MELEE);
  const now = Date.now();
  if ((!temporary && !plainFinisher) || now < Number(pvp.holdWeaponUntil ?? 0)) {
    pvp.weaponsArmedAt = null;
    return false;
  }
  const combat = player.getCombat?.();
  // A finisher is about to swing (or running in to) while its attack is due.
  if (plainFinisher && combat?.getTarget?.() && combat.willAttackBeReadyIn?.(1) === true) return false;
  if (player.isSpecialActivated?.() === true || combat?.isSpecialAttackQueued?.() === true) {
    const since = (pvp.weaponsArmedAt ??= now);
    if (now - since < ARMED_MS) return false;
    player.setSpecialActivated?.(false);
    combat?.setSpecialAttackQueued?.(false);
    CombatSpecial.updateBar?.(player);
  }
  pvp.weaponsArmedAt = null;
  return restorePrimaryWeapon(player, state);
}

function restorePrimaryWeapon(player, state) {
  const pvp = state.pvp;
  const main = Number(pvp.generatedPrimaryWeaponId ?? -1);
  if (main <= 0 || cache.getWeaponId(player) === main) return false;
  const slot = slotOf(player, main);
  if (slot < 0) return false;
  EquipPacketListener.equip(player, main, slot, Inventory.INTERFACE_ID);
  if (cache.getWeaponId(player) !== main) return false;
  const ammo = Number(pvp.generatedPrimaryAmmoId ?? -1);
  if (ammo > 0 && cache.getAmmoId(player) !== ammo) {
    const ammoSlot = slotOf(player, ammo);
    if (ammoSlot >= 0) EquipPacketListener.equip(player, ammo, ammoSlot, Inventory.INTERFACE_ID);
  }
  const type = cache.classifyWeaponInterface?.(player.getWeapon?.());
  if (type != null) cache.equipStyleGear?.(player, type);
  if (type === CombatType.RANGED && cache.usesPvpStyles(player)) cache.useRapidAttackStyle(player); // our bots' only (usePvpStyles)
  pvp.heldSpecWeaponId = 0;
  pvp.specWeaponStowAt = 0;
  cache.invalidatePvpCombatSnapshot?.(state);
  return true;
}

module.exports = { restorePrimaryWeapon, stowSpecWeapon };
