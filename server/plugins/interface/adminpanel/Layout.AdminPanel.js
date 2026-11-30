/**
 * What the ::admin window shows where. The window itself is drawn by the client
 * (client/game/plugins/adminpanel, like the ::watchdogs window); the server sends it each view
 * over the "admin-panel" channel. These tables say how the views lay their rows out.
 */

/** The main tabs, and the view each opens. */
const MAIN_TABS = [["Players", "players"], ["Teleports", "teleports"], ["Player editor", "skills"], ["Cheats", "cheats"], ["Spawn", "spawn-npcs"]];
/** The sub-tabs under a main tab (by its index). */
const SUB_TABS = {
  2: [["Skills", "skills"], ["Quests", "quests"], ["Staff", "staff"], ["Inventory", "inventory"], ["Equipment", "equipment"], ["Bank", "bank"]],
  4: [["NPCs", "spawn-npcs"], ["Items", "spawn-items"]],
};

/** The skills as the stats tab lays them out, three across; the number is the client's stat id. */
const SKILL_GRID = [
  ["ATTACK", 0], ["HITPOINTS", 3], ["MINING", 14], ["STRENGTH", 2], ["AGILITY", 16], ["SMITHING", 13],
  ["DEFENCE", 1], ["HERBLORE", 15], ["FISHING", 10], ["RANGED", 4], ["THIEVING", 17], ["COOKING", 7],
  ["PRAYER", 5], ["CRAFTING", 12], ["FIREMAKING", 11], ["MAGIC", 6], ["FLETCHING", 9], ["WOODCUTTING", 8],
  ["RUNECRAFTING", 20], ["SLAYER", 18], ["FARMING", 19], ["HUNTER", 21], ["CONSTRUCTION", 22], ["SAILING", 23],
];

/**
 * The worn slots where the equipment tab draws them (column, row on a 3 x 5 grid), with the
 * empty slot's icon from cache enum 904 (`yarn dump:enum 904`).
 */
const WORN_LAYOUT = [
  ["Head", "HEAD_SLOT", 1, 0, 156], ["Cape", "CAPE_SLOT", 0, 1, 157], ["Amulet", "AMULET_SLOT", 1, 1, 158],
  ["Ammunition", "AMMUNITION_SLOT", 2, 1, 166], ["Weapon", "WEAPON_SLOT", 0, 2, 159], ["Body", "BODY_SLOT", 1, 2, 161],
  ["Shield", "SHIELD_SLOT", 2, 2, 162], ["Legs", "LEG_SLOT", 1, 3, 163], ["Hands", "HANDS_SLOT", 0, 4, 164],
  ["Feet", "FEET_SLOT", 1, 4, 165], ["Ring", "RING_SLOT", 2, 4, 160],
];

const BANK_TABS = 10;

module.exports = { MAIN_TABS, SUB_TABS, SKILL_GRID, WORN_LAYOUT, BANK_TABS };
