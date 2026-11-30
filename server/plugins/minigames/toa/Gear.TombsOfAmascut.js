"use strict";

/**
 * Server custom (kofi, 2026-11-06): the Tombs of Amascut bots' three-way switch and supplies, shared by every
 * path's play (CrondisBots.TombsOfAmascut.js, and the paths to come).
 * - wearStyle(bot, "melee" | "range" | "mage"): its whole set for that style on (BotKits SETS), as clicks on
 *   each item (EquipPacketListener, as the Theatre's bots switch); the Lightbearer, treads and arrows stay on.
 * - offensivePrayer(style): Piety, Rigour or Augury for it.
 * - restockPotions(bot): its potions back to its kit's (kofi: topped up as they walk into each path).
 */

const Kits = require("./BotKits.TombsOfAmascut");

let core = null;

function init(pluginCore) {
  core = pluginCore;
}

function item(name) {
  return core.ItemIdentifiers[name];
}

function slotOf(bot, id) {
  const items = bot.getInventory().getItems();
  for (let slot = 0; slot < items.length; slot++) if (items[slot]?.getId?.() === id) return slot;
  return -1;
}

function wearing(bot, name) {
  return bot.getEquipment().getItems().some((entry) => entry?.getId?.() === item(name));
}

/** Puts on whatever of `names` it carries. True if anything changed. */
function wear(bot, names) {
  let changed = false;
  for (const name of names) {
    if (wearing(bot, name)) continue;
    const id = item(name);
    const slot = slotOf(bot, id);
    if (slot < 0) continue;
    core.EquipPacketListener.equip(bot, id, slot, core.Inventory.INTERFACE_ID);
    changed = true;
  }
  return changed;
}

/** Its whole set for `style` ("melee", "range" or "mage"); its role's own when none is given. */
function wearStyle(bot, style = null) {
  const wanted = style ?? Kits.ROLE_STYLE[bot.__toaRole] ?? "range";
  // Its role's own set for the style (the bowfa ranger's crystal), else the shared one.
  const set = Kits.setFor(bot.__toaRole, wanted);
  if (!set) return false;
  const changed = wear(bot, set);
  bot.__toaStyle = wanted;
  return changed;
}

/** The style of the weapon in its hand. */
function styleInHand(bot) {
  const weapon = bot.getEquipment().getItems()[core.Equipment.WEAPON_SLOT]?.getId?.();
  for (const style of Object.keys(Kits.SETS)) {
    if (Kits.setFor(bot.__toaRole, style).some((name) => item(name) === weapon)) return style;
  }
  return Kits.ROLE_STYLE[bot.__toaRole] ?? "range";
}

const OFFENSIVE = { melee: "PIETY", range: "RIGOUR", mage: "AUGURY" };

/** The offensive prayer for `style` (the weapon in hand's when none is given). */
function offensivePrayer(bot, style = null) {
  return OFFENSIVE[style ?? styleInHand(bot)] ?? "RIGOUR";
}

/** Its potions back to its kit's (every dose of each taken out, its 4-dose ones put back) - kept to its free space. */
function restockPotions(bot) {
  const inventory = bot.getInventory();
  let added = 0;
  for (const prefix of Kits.POTIONS) {
    const want = Kits.potionsOf(bot.__toaRole, prefix);
    if (!want) continue;
    for (const dose of [1, 2, 3, 4]) {
      const id = core.ItemIdentifiers[`${prefix}_${dose}_`];
      if (Number.isInteger(id)) inventory.delete(id, 28);
    }
    const full = core.ItemIdentifiers[`${prefix}_4_`];
    for (let i = 0; i < want && inventory.getFreeSlots() > 0; i++) {
      inventory.adds(full, 1);
      added++;
    }
  }
  inventory.refreshItems?.();
  return added;
}

/** Below this run energy a bot drinks its extended stamina; and how long after a dose before another. */
const RUN_ENERGY_MIN = 40;
const STAMINA_GAP_TICKS = 5;

/**
 * Running at all times (kofi 22:44): run back on every tick it's off, and a dose of its extended stamina when its
 * energy's under RUN_ENERGY_MIN (a click on the potion, as a player drinks one). `tick` is the team's tick.
 */
function keepRunning(bot, tick) {
  // A bot stepping a floor puzzle walks (Scabaras: every tile it crosses counts).
  if (bot.__toaWalkOnly) {
    if (bot.isRunningReturn?.()) bot.setRunning(false);
    return false;
  }
  if (!bot.isRunningReturn?.()) bot.setRunning(true);
  if ((bot.getRunEnergy?.() ?? 100) >= RUN_ENERGY_MIN || tick < (bot.__toaStaminaAt ?? 0)) return false;
  for (const dose of [1, 2, 3, 4]) {
    const id = core.ItemIdentifiers[`EXTENDED_STAMINA_POTION_${dose}_`];
    if (!Number.isInteger(id)) continue;
    const slot = slotOf(bot, id);
    if (slot < 0) continue;
    core.ItemActionPacketListener.handleAction(bot, core.Inventory.INTERFACE_ID, id, slot, 1);
    bot.__toaStaminaAt = tick + STAMINA_GAP_TICKS;
    return true;
  }
  return false;
}

module.exports = { init, wear, wearStyle, styleInHand, offensivePrayer, restockPotions, keepRunning };
