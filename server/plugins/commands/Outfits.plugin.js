/**
 * ::outfit - cosmetic outfits. A saved outfit is the look of what the player was wearing; wearing one
 * shows it over the real equipment (Player.setDisplayedEquipment), so stats, bonuses and the worn items
 * themselves never change. Thirty slots per account. In the Wilderness the real gear shows.
 */
const OUTFITS_ATTRIBUTE = "outfits:saved";
const ACTIVE_ATTRIBUTE = "outfits:active";
const SLOT_COUNT = 30;
const PAGE_SIZE = 4;
const MAX_NAME_LENGTH = 20;
const RESERVED_NAMES = new Set(["save", "off", "none", "real", "list", "rename", "delete", "clear", "help"]);

let pluginApi;
let core;
/** Players with an outfit switched on: the only ones the movement hook looks at. */
const wearing = new WeakSet();
/** Player -> the displayed-equipment map this plugin set, so another plugin's (a carpet ride) is left alone. */
const shown = new WeakMap();

function armourSlots() {
  const { HEAD_SLOT, CAPE_SLOT, AMULET_SLOT, BODY_SLOT, LEG_SLOT, HANDS_SLOT, FEET_SLOT } = core.Equipment;
  return [HEAD_SLOT, CAPE_SLOT, AMULET_SLOT, BODY_SLOT, LEG_SLOT, HANDS_SLOT, FEET_SLOT];
}

function outfitsOf(player) {
  const saved = player.getAttribute(OUTFITS_ATTRIBUTE);
  return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
}

function filledSlots(player) {
  const outfits = outfitsOf(player);
  return Object.keys(outfits).map(Number)
    .filter((slot) => Number.isInteger(slot) && slot >= 1 && slot <= SLOT_COUNT && outfits[slot]?.items)
    .sort((a, b) => a - b);
}

function activeSlot(player) {
  const slot = Number(player.getAttribute(ACTIVE_ATTRIBUTE));
  return Number.isInteger(slot) && slot >= 1 && slot <= SLOT_COUNT && outfitsOf(player)[slot]?.items ? slot : 0;
}

function firstFreeSlot(player) {
  const outfits = outfitsOf(player);
  for (let slot = 1; slot <= SLOT_COUNT; slot++) if (!outfits[slot]?.items) return slot;
  return 0;
}

function label(player, slot) {
  return `${slot}. ${outfitsOf(player)[slot].name}`;
}

function cleanName(text) {
  return String(text ?? "").replace(/[^a-z0-9 ]/gi, "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH).trim();
}

/** Why a name can't be used, or null. A number or a command word would be read as something else. */
function nameProblem(name) {
  if (!name) return `Outfit names are up to ${MAX_NAME_LENGTH} letters, numbers and spaces.`;
  if (/^\d+$/.test(name)) return "An outfit's name can't be just a number.";
  if (RESERVED_NAMES.has(name.toLowerCase().split(" ")[0])) return `An outfit's name can't start with "${name.split(" ")[0]}".`;
  return null;
}

function parseSlot(text) {
  if (!/^\d+$/.test(String(text ?? ""))) return 0;
  const slot = Number(text);
  return slot >= 1 && slot <= SLOT_COUNT ? slot : 0;
}

/** The filled slot a typed word names: its number, or its name (any case). */
function findOutfit(player, text) {
  const slot = parseSlot(text);
  const outfits = outfitsOf(player);
  if (slot) return outfits[slot]?.items ? slot : 0;
  const wanted = cleanName(text).toLowerCase();
  if (!wanted) return 0;
  return filledSlots(player).find((candidate) => outfits[candidate].name.toLowerCase() === wanted) ?? 0;
}

/** The look of what is really worn: equipment slot -> item id, armour and both hands (no ring or ammunition). */
function wornLook(player) {
  const { WEAPON_SLOT, SHIELD_SLOT } = core.Equipment;
  const worn = player.getEquipment().getItems();
  const items = {};
  for (const slot of [...armourSlots(), WEAPON_SLOT, SHIELD_SLOT]) {
    const id = worn[slot]?.getId?.() ?? -1;
    if (id > 0) items[slot] = id;
  }
  return items;
}

/**
 * What an outfit shows in each slot. Armour slots show the outfit exactly, an empty one included. The hands
 * follow the outfit only when it has something for them, so an outfit saved without a weapon leaves the real one showing.
 */
function overridesFor(outfit) {
  const { WEAPON_SLOT, SHIELD_SLOT } = core.Equipment;
  const overrides = {};
  for (const slot of armourSlots()) overrides[slot] = outfit.items[slot] ?? -1;
  if (outfit.items[WEAPON_SLOT] != null) {
    overrides[WEAPON_SLOT] = outfit.items[WEAPON_SLOT];
    overrides[SHIELD_SLOT] = outfit.items[SHIELD_SLOT] ?? -1;
  } else if (outfit.items[SHIELD_SLOT] != null) {
    overrides[SHIELD_SLOT] = outfit.items[SHIELD_SLOT];
  }
  return overrides;
}

/** Real gear shows where players can be attacked, so nobody hides what they are risking. */
function realGearOnly(player) {
  return core.Wilderness.isInLocation(player.getLocation());
}

/** Puts the active outfit on show, or takes this plugin's one down. `changed` redraws an outfit already showing. */
function refresh(player, changed = false) {
  const slot = activeSlot(player);
  const mine = shown.get(player);
  const current = player.getDisplayedEquipment();
  if (!slot || realGearOnly(player)) {
    if (mine && current === mine) player.setDisplayedEquipment(null);
    shown.delete(player);
    if (!slot) wearing.delete(player);
    return;
  }
  wearing.add(player);
  if (current && current !== mine) return; // another plugin's display (a carpet ride): it wins until it ends
  if (current && !changed) return;
  player.setDisplayedEquipment(overridesFor(outfitsOf(player)[slot]));
  shown.set(player, player.getDisplayedEquipment());
}

function wear(player, slot) {
  player.setAttribute(ACTIVE_ATTRIBUTE, slot);
  refresh(player, true);
  player.sendMessage(realGearOnly(player)
    ? `Outfit ${label(player, slot)} is on. It shows once you leave the Wilderness.`
    : `You are now wearing outfit ${label(player, slot)}. Your real gear and stats are unchanged.`);
}

function showRealGear(player) {
  const wasOn = activeSlot(player) !== 0;
  player.setAttribute(ACTIVE_ATTRIBUTE, 0);
  refresh(player);
  player.sendMessage(wasOn ? "Your outfit is off. Your real gear shows again." : "You aren't wearing an outfit.");
}

function save(player, slot, name) {
  const items = wornLook(player);
  if (Object.keys(items).length === 0) {
    player.sendMessage("You aren't wearing anything to save as an outfit.");
    return;
  }
  const problem = nameProblem(name);
  if (problem) {
    player.sendMessage(problem);
    return;
  }
  const other = findOutfit(player, name);
  if (other && other !== slot) {
    player.sendMessage(`Outfit ${label(player, other)} already has that name.`);
    return;
  }
  player.setAttribute(OUTFITS_ATTRIBUTE, { ...outfitsOf(player), [slot]: { name, items } });
  if (activeSlot(player) === slot) refresh(player, true);
  player.sendMessage(`Saved what you are wearing as outfit ${slot}. ${name}. Wear it with ::outfit ${slot}.`);
}

function rename(player, slot, name) {
  const problem = nameProblem(name);
  if (problem) {
    player.sendMessage(problem);
    return;
  }
  const other = findOutfit(player, name);
  if (other && other !== slot) {
    player.sendMessage(`Outfit ${label(player, other)} already has that name.`);
    return;
  }
  const outfits = outfitsOf(player);
  player.setAttribute(OUTFITS_ATTRIBUTE, { ...outfits, [slot]: { ...outfits[slot], name } });
  player.sendMessage(`Outfit ${slot} is now called ${name}.`);
}

function remove(player, slot) {
  const outfits = { ...outfitsOf(player) };
  const name = outfits[slot].name;
  const wasOn = activeSlot(player) === slot;
  delete outfits[slot];
  player.setAttribute(OUTFITS_ATTRIBUTE, outfits);
  if (wasOn) {
    player.setAttribute(ACTIVE_ATTRIBUTE, 0);
    refresh(player);
  }
  player.sendMessage(`Deleted outfit ${slot}. ${name}.${wasOn ? " Your real gear shows again." : ""}`);
}

function askName(player, title, then) {
  player.setEnteredSyntaxAction({ execute: (text) => then(cleanName(text)) });
  player.getPacketSender().sendEnterInputPrompt(title);
}

function askSaveNew(player) {
  const slot = firstFreeSlot(player);
  if (!slot) {
    player.sendMessage(`All ${SLOT_COUNT} outfit slots are full. Delete one, or save over one from "Change an outfit".`);
    return;
  }
  askName(player, `Name for outfit ${slot}:`, (name) => save(player, slot, name));
}

function openMenu(player) {
  const count = filledSlots(player).length;
  const active = activeSlot(player);
  const options = [
    "Wear an outfit", () => pickOutfit(player, 0, wear),
    "Save what I'm wearing", () => askSaveNew(player),
    "Change an outfit (rename, save over, delete)", () => pickOutfit(player, 0, openOutfit),
  ];
  if (active) options.push("Show my real gear", () => showRealGear(player));
  options.push("Close", () => {});
  pluginApi.sendMultiChatboxPrompt(player,
    `Outfits (${count}/${SLOT_COUNT})${active ? ` - wearing ${label(player, active)}` : ""}`, ...options);
}

/** A page of saved outfits to click; `then(player, slot)` gets the choice. */
function pickOutfit(player, page, then) {
  const slots = filledSlots(player);
  if (slots.length === 0) {
    player.sendMessage('You have no saved outfits yet. Choose "Save what I\'m wearing" first.');
    return;
  }
  const pages = Math.ceil(slots.length / PAGE_SIZE);
  const options = [];
  for (const slot of slots.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
    options.push(label(player, slot), () => then(player, slot));
  }
  if (pages > 1) options.push("More outfits...", () => pickOutfit(player, (page + 1) % pages, then));
  else options.push("Back", () => openMenu(player));
  pluginApi.sendMultiChatboxPrompt(player, pages > 1 ? `Choose an outfit (page ${page + 1} of ${pages})` : "Choose an outfit", ...options);
}

function openOutfit(player, slot) {
  pluginApi.sendMultiChatboxPrompt(player, `Outfit ${label(player, slot)}`,
    "Wear it", () => wear(player, slot),
    "Save what I'm wearing over it", () => save(player, slot, outfitsOf(player)[slot].name),
    "Rename it", () => askName(player, `New name for outfit ${slot}:`, (name) => rename(player, slot, name)),
    "Delete it", () => confirmDelete(player, slot),
    "Back", () => openMenu(player));
}

function confirmDelete(player, slot) {
  pluginApi.sendMultiChatboxPrompt(player, `Delete outfit ${label(player, slot)}?`,
    "Yes, delete it", () => { if (outfitsOf(player)[slot]?.items) remove(player, slot); },
    "No", () => {});
}

function listOutfits(player) {
  const slots = filledSlots(player);
  if (slots.length === 0) {
    player.sendMessage("You have no saved outfits. Save one with ::outfit save <name>.");
    return;
  }
  const active = activeSlot(player);
  player.sendMessage(`Your outfits (${slots.length}/${SLOT_COUNT}):`);
  for (let index = 0; index < slots.length; index += 3) {
    player.sendMessage(slots.slice(index, index + 3)
      .map((slot) => (slot === active ? `<col=006000>${label(player, slot)} (on)</col>` : label(player, slot))).join("   "));
  }
}

function sendHelp(player) {
  player.sendMessage("::outfit - open the outfit menu");
  player.sendMessage("::outfit save <name> - save what you're wearing (::outfit save 5 <name> for slot 5)");
  player.sendMessage("::outfit <number or name> - wear it over your real gear    ::outfit off - show your real gear");
  player.sendMessage("::outfit list    ::outfit rename <number> <new name>    ::outfit delete <number or name>");
}

/** ::outfit save [slot] [name]: a slot number first picks the slot; a name already in use saves over that outfit. */
function saveCommand(player, args) {
  let slot = parseSlot(args[0]);
  let name = cleanName(args.slice(slot ? 1 : 0).join(" "));
  if (!slot) slot = (name && findOutfit(player, name)) || firstFreeSlot(player);
  if (!slot) {
    player.sendMessage(`All ${SLOT_COUNT} outfit slots are full. Save over one with ::outfit save <number> <name>.`);
    return;
  }
  if (!name) name = outfitsOf(player)[slot]?.name ?? `Outfit ${slot}`;
  save(player, slot, name);
}

function outfitCommand({ player, parts }) {
  const args = parts.slice(1);
  const word = (args[0] ?? "").toLowerCase();
  if (args.length === 0) {
    openMenu(player);
  } else if (word === "save") {
    saveCommand(player, args.slice(1));
  } else if (word === "off" || word === "none" || word === "real") {
    showRealGear(player);
  } else if (word === "list") {
    listOutfits(player);
  } else if (word === "help") {
    sendHelp(player);
  } else if (word === "rename") {
    const slot = findOutfit(player, args[1]);
    if (!slot || !parseSlot(args[1])) player.sendMessage("Use ::outfit rename <number> <new name>, with the number of a saved outfit.");
    else rename(player, slot, cleanName(args.slice(2).join(" ")));
  } else if (word === "delete" || word === "clear") {
    const slot = findOutfit(player, args.slice(1).join(" "));
    if (!slot) player.sendMessage("You have no outfit by that number or name. See them with ::outfit list.");
    else remove(player, slot);
  } else {
    const slot = findOutfit(player, args.join(" "));
    if (!slot) player.sendMessage("You have no outfit by that number or name. See them with ::outfit list, or ::outfit help.");
    else wear(player, slot);
  }
  return true;
}

function loggedIn({ player }) {
  if (activeSlot(player)) refresh(player);
}

/** Crossing into or out of the Wilderness, or the end of another plugin's display, changes what shows. */
function locationChanged({ player }) {
  if (wearing.has(player)) refresh(player);
}

function equipmentChanged({ player }) {
  if (player && wearing.has(player)) refresh(player);
}

function init(api) {
  pluginApi = api;
  core = api.core;
}

module.exports = {
  name: "Outfits",
  description: "::outfit saves the look of what you are wearing into 30 slots and shows a saved one over your real gear, without changing the gear or its stats.",
  register(api) {
    init(api);
    api.persistAttribute(OUTFITS_ATTRIBUTE);
    api.persistAttribute(ACTIVE_ATTRIBUTE, 0);
    api.registerCommand("outfit", outfitCommand, undefined, "Save and wear cosmetic outfits over your real gear (30 slots)");
    api.registerCommand("outfits", outfitCommand, undefined, "Save and wear cosmetic outfits over your real gear (30 slots)");
    api.onPlayerLogin(loggedIn);
    api.onPlayerLocationChange(locationChanged);
    api.onCustomEvent("equipment:changed", equipmentChanged);
  },
};
