"use strict";
// Farming (members): the patches about a player, from tsps's own patch table (Farming's Data.CACHE.patches), and what
// each needs next, read from the player's farm as Farming keeps it (its "farming:state" attribute, a state a patch):
//
//   a dead crop dug up (a spade); a diseased one cured (plant cure, or secateurs where it's pruned); a grown one checked
//   for health where it has a check, then harvested (a spade for what's dug up; gloves for belladonna; an axe for a
//   crystal tree); weeds raked (a rake); an empty patch treated with the best compost carried, then planted with a seed
//   the player carries (the highest level one they can plant there, and enough of it, with a seed dibber; a sapling with
//   a spade); a growing allotment, flower or hops crop watered (a watering can with water). A grown tree is chopped
//   down and its stump dug up only when the player carries a sapling to plant in its place: otherwise it stands.
//
// Each step is a click the player could make: an option on the patch, or an item used on it, so Farming runs as it
// always does (its levels, tools, timing, XP). Not tended: Hespori's patch (a boss) and the redwood (cut from its
// ladder). The Tithe Farm is a minigame, not a patch here.
//
// The Farming Guild: started in it, all its patches are about, however far (its bounds as Farming's contracts check
// them); a Farming contract's crop is planted first in a Guild patch it grows in, and Guildmaster Jane is a row of her
// own ("Get a farming contract", or its seed pack collected), as a Slayer master is.
//
// Compost bins are a row of their own (`bins`, "Make compost"): a bin filled with what the player brought that it takes
// (Farming's own lists: weeds, produce, herbs; the kind already in it, so nothing is mixed; never the harvest), closed
// once full, opened once rotted (60 minutes, supercompost 90), a compost potion poured on compost and volcanic ash put on
// supercompost when carried, and its compost taken in buckets.
const path = require("node:path");

const pluginFile = (...parts) => require(path.join(__dirname, "..", "..", ...parts));

const UNTENDED = new Set(["HESPORI", "REDWOOD", "COMPOST", "BIG_COMPOST"]);
const BINS = new Set(["COMPOST", "BIG_COMPOST"]);
// The Farming Guild's bounds, as Farming's contracts check them (Guild.Farming's completeContract).
const GUILD = { minX: 1216, maxX: 1279, minY: 3712, maxY: 3775, z: 0 };
const inGuild = (tile) => tile.z === GUILD.z && tile.x >= GUILD.minX && tile.x <= GUILD.maxX && tile.y >= GUILD.minY && tile.y <= GUILD.maxY;
// What a bin makes, by Farming's tier (1 compost, 2 supercompost, 3 ultracompost, 4 rotten tomatoes).
const BIN_MADE = ["", "compost", "supercompost", "ultracompost", "rotten tomatoes"];
const BIN_PRODUCE = ["Compost", "Supercompost", "Ultracompost", "Rotten tomato"];
// How Farming names each patch ("You treat the herb patch with compost.").
const NOUNS = {
  ALLOTMENT: "allotment", HERB: "herb patch", FLOWER: "flower patch", HOPS: "hops patch", BUSH: "bush patch", TREE: "tree patch",
  FRUIT_TREE: "fruit tree patch", HARDWOOD_TREE: "hardwood tree patch", SPIRIT_TREE: "spirit tree patch", CALQUAT: "calquat tree patch",
  CACTUS: "cactus patch", MUSHROOM: "mushroom patch", BELLADONNA: "belladonna patch", ANIMA: "anima patch", CRYSTAL_TREE: "crystal tree patch",
  SEAWEED: "seaweed patch", CELASTRUS: "celastrus patch", GRAPES: "vine patch", CORAL: "coral patch",
};
// Farming's own rules: these patches start with no weeds; these crops are dug up with a spade; these take no compost.
const WEEDLESS = new Set(["GRAPES", "CORAL", "SEAWEED"]);
const DUG = new Set(["ALLOTMENT", "HERB", "HOPS", "BELLADONNA"]);
const NO_COMPOST = new Set(["ANIMA", "GRAPES", "CORAL"]);
// Trees whose wood is the crop: chopped down only to plant again (a chopped one grows back from its stump).
const CHOPPED = new Set(["TREE", "HARDWOOD_TREE", "FRUIT_TREE"]);
// The best compost first.
const COMPOSTS = ["Ultracompost", "Supercompost", "Compost"];
const HARVEST = /^(harvest|pick|pick-from|collect|take|cut|pick-[a-z-]+)$/i;
const CHOP = /^chop[ -]down$|^chop$/i;
const WATERING_CAN = /^Watering can\([1-8]\)$|^Gricoller's can$/;
const INVENTORY_WIDGET = 3214;
const MINUTE_MS = 60_000;

function createFarm({ core, hasAxe }) {
  const { World, ObjectDefinition, CacheDefinitions, Location, Skill } = core;
  const members = core.WorldDefinition?.isMembersWorld?.() !== false;
  // Farming's modules, loaded when first needed (after it has registered): the ones its plugin loaded.
  let modules;
  const load = () => {
    if (modules === undefined) {
      try {
        modules = members ? { Data: pluginFile("skills", "farming", "Data.Farming"), Patches: pluginFile("skills", "farming", "Patches.Farming"),
          Services: pluginFile("skills", "farming", "Services.Farming") } : null;
      } catch (error) {
        console.warn(`[tsps-autoskill] no farming: ${error?.message ?? error}`);
        modules = null;
      }
    }
    return modules;
  };
  // Its crop table is filled as the server starts.
  const farming = () => {
    const loaded = load();
    return loaded && loaded.Data.CROPS?.size ? loaded : null;
  };
  const id = (name) => {
    try { return farming()?.Data.itemId(name) ?? -1; } catch { return -1; }
  };
  const level = (player) => player.getSkillManager().getCurrentLevel(Skill.FARMING);
  const carries = (player, name) => {
    const item = id(name);
    return item >= 0 && (player.getInventory().contains(item) || Boolean(player.getEquipment?.()?.contains?.(item)));
  };
  const slotOf = (player, item) => player.getInventory().getItems().findIndex((each) => each && each.getId() === item && each.getAmount() > 0);
  const itemName = (item) => CacheDefinitions.getItem(item)?.name ?? `item ${item}`;
  const nounOf = (patch) => NOUNS[patch.type] ?? `${patch.type.toLowerCase().replace(/_/g, " ")} patch`;
  const cropName = (crop) => crop.name.toLowerCase();

  /** The player's state of a patch as Farming keeps it (read only); an untouched patch is weedy and empty. */
  function stateOf(player, patch) {
    const { Data, Patches } = farming();
    const farm = player.getAttribute?.(Patches.FARM_ATTRIBUTE ?? "farming:state");
    return farm?.patches?.[Data.patchKey(patch)] ?? { weeds: WEEDLESS.has(patch.type) ? 0 : 3, compost: 0, status: "growing", stage: 0, lives: 0 };
  }

  /** The patch's object nearest the player (a big patch is several), or null when it isn't there. */
  function objectOf(player, patch) {
    const here = player.getLocation();
    let best = null;
    let bestDistance = Infinity;
    for (let x = patch.x; x <= patch.maxX; x++) {
      for (let y = patch.y; y <= patch.maxY; y++) {
        const object = core.MapObjects.get(patch.id, new Location(x, y, patch.z), player.getPrivateArea?.());
        if (!object) continue;
        const distance = Math.max(Math.abs(x - here.getX()), Math.abs(y - here.getY()));
        if (distance < bestDistance) { best = object; bestDistance = distance; }
      }
    }
    return best;
  }

  /** The patches within `radius` of `around` that are tended (or the compost bins), each with its object. */
  function patchesNear(player, around, radius, bins = false) {
    const tables = farming();
    if (!tables) return [];
    const found = [];
    // In the Farming Guild: every patch of it.
    const guild = inGuild(around);
    for (const patch of tables.Data.CACHE.patches) {
      if (patch.z !== around.z || (bins ? !BINS.has(patch.type) : UNTENDED.has(patch.type))) continue;
      const dx = Math.max(patch.x - around.x, 0, around.x - patch.maxX);
      const dy = Math.max(patch.y - around.y, 0, around.y - patch.maxY);
      if (guild ? !inGuild(patch) : Math.max(dx, dy) > radius) continue;
      const object = objectOf(player, patch);
      if (object) found.push({ patch, object, distance: Math.max(dx, dy) });
    }
    return found;
  }

  /** The player's Farming contract still to grow (Farming's own, the farm's `contract`), or null. */
  const contractOf = (player) => {
    const contract = player.getAttribute?.(farming()?.Patches.FARM_ATTRIBUTE ?? "farming:state")?.contract;
    return contract && !contract.complete ? contract : null;
  };
  /** The best seed (or sapling) for the patch the player carries: the highest level one they can plant, enough of it;
   *  in a Guild patch, the Farming contract's crop first. */
  function bestSeed(player, patch) {
    const { Data } = farming();
    const farmingLevel = level(player);
    const contract = inGuild(patch) ? contractOf(player) : null;
    let best = null;
    for (const item of player.getInventory().getItems()) {
      const crop = item && item.getAmount() > 0 ? Data.SEEDS.get(item.getId()) : null;
      if (!crop || crop.type !== patch.type || crop.level > farmingLevel) continue;
      if (player.getInventory().getAmount(item.getId()) < (crop.seedCount ?? 1)) continue;
      if (contract && crop.key === contract.crop) return { item: item.getId(), crop };
      if (!best || crop.level > best.crop.level) best = { item: item.getId(), crop };
    }
    return best;
  }
  /** Guildmaster Jane near `around`, and the player's contract: { npc, contract, crop } (the crop's name), or null. */
  function contractDesk(player, around, radius) {
    if (!farming()) return null;
    const npc = (World.getNpcsNear(new Location(around.x, around.y, around.z), radius) ?? [])
      .find((each) => (each.getCurrentDefinition?.(player)?.getName?.() ?? each.getDefinition?.()?.getName?.()) === "Guildmaster Jane");
    if (!npc) return null;
    const contract = player.getAttribute?.(farming().Patches.FARM_ATTRIBUTE ?? "farming:state")?.contract ?? null;
    return { npc, contract, crop: contract ? farming().Data.CROPS.get(contract.crop)?.name ?? contract.crop.toLowerCase() : null };
  }
  const bestCompost = (player) => COMPOSTS.map((name) => id(name)).find((item) => item >= 0 && player.getInventory().contains(item)) ?? -1;
  const wateringCan = (player) => player.getInventory().getItems().find((item) => item && WATERING_CAN.test(itemName(item.getId())))?.getId() ?? -1;
  // Farming plants without a dibber only for a barbarian who has learnt how.
  const canDib = (player) => carries(player, "Seed dibber") || (player.getAttribute?.(farming().Patches.FARM_ATTRIBUTE ?? "farming:state")?.barbarian?.planting ?? 0) > 0;

  /**
   * What the patch needs next that the player can do now, as a click: { step, click, doing, needsSlot, optional },
   * or why there's nothing: { wait: true, readyAt } (growing), { blocked: "Needs a rake" }, { idle: why }.
   */
  function stepFor(player, patch, object, skipped) {
    const { Data } = farming();
    const state = stateOf(player, patch);
    const noun = nounOf(patch);
    const actions = (ObjectDefinition.forPlayer(object.getId(), player)?.getInteractions?.() ?? []).filter(Boolean);
    const option = (pattern) => actions.find((action) => pattern.test(action));
    const at = { id: object.getId(), x: object.getLocation().getX(), y: object.getLocation().getY() };
    const click = (action) => ({ type: "object_option", id: at.id, x: at.x, y: at.y, action });
    const use = (item) => {
      const slot = slotOf(player, item);
      return slot < 0 ? null : { type: "item_on_object", objectId: at.id, x: at.x, y: at.y, itemId: item, slot, widgetId: INVENTORY_WIDGET };
    };
    // An option on the patch, else the item that does the same used on it.
    const either = (pattern, tool) => (option(pattern) ? click(option(pattern)) : use(id(tool)));
    const crop = state.crop ? Data.CROPS.get(state.crop) : null;
    const seed = bestSeed(player, patch);
    const replanting = Boolean(seed);

    if (!crop) {
      if (state.scarecrow) return { idle: "a scarecrow stands in it" };
      if (state.weeds > 0) {
        if (!carries(player, "Rake")) return { blocked: "Needs a rake" };
        return { step: "rake", click: either(/^rake$/i, "Rake"), doing: `Raking the ${noun}.`, needsSlot: true };
      }
      // A vine is treated with saltpetre before it's planted (a trowel); every other patch with compost, if there's some.
      if (patch.type === "GRAPES" && !state.compost) {
        if (!carries(player, "Saltpetre") || !carries(player, "Gardening trowel")) return { blocked: "Needs saltpetre and a gardening trowel" };
        return { step: "saltpetre", click: use(id("Saltpetre")), doing: `Treating the ${noun} with saltpetre.` };
      }
      const compost = bestCompost(player);
      if (!state.compost && !NO_COMPOST.has(patch.type) && compost >= 0 && seed && !skipped("compost")) {
        return { step: "compost", click: use(compost), doing: `Treating the ${noun} with ${itemName(compost).toLowerCase()}.`, optional: true };
      }
      if (!seed) return { idle: `no seeds for the ${noun}` };
      if (seed.crop.sapling === seed.item ? !carries(player, "Spade") : !canDib(player)) return { blocked: seed.crop.sapling === seed.item ? "Needs a spade" : "Needs a seed dibber" };
      return { step: "plant", click: use(seed.item), doing: `Planting ${itemName(seed.item).toLowerCase()}${(seed.crop.seedCount ?? 1) > 1 ? "s" : ""} in the ${noun}.`, planted: seed.crop.key };
    }
    if (state.status === "dead") {
      if (!carries(player, "Spade")) return { blocked: "Needs a spade" };
      return { step: "clear", click: either(/^clear$/i, "Spade"), doing: `Clearing the dead ${cropName(crop)} from the ${noun}.`, needsSlot: false };
    }
    if (state.status === "diseased") {
      // Pruned with secateurs where the patch says so, else cured with plant cure.
      if (option(/^prune$/i)) {
        if (!carries(player, "Secateurs") && !carries(player, "Magic secateurs")) return { blocked: "Needs secateurs" };
        return { step: "cure", click: click(option(/^prune$/i)), doing: `Pruning the ${cropName(crop)}.` };
      }
      if (!carries(player, "Plant cure")) return { blocked: "Needs plant cure" };
      return { step: "cure", click: either(/^cure$/i, "Plant cure"), doing: `Curing the ${cropName(crop)}.` };
    }
    if (state.status === "grown") {
      if (crop.check && !state.checked && option(/^check-health$/i)) return { step: "check", click: click(option(/^check-health$/i)), doing: `Checking the ${cropName(crop)}'s health.` };
      // A sapling to plant in its place: the tree chopped down, then its stump dug up.
      if (state.stump) {
        if (!replanting) return { idle: "a stump grows back" };
        if (!carries(player, "Spade")) return { blocked: "Needs a spade" };
        return { step: "clear", click: either(/^clear$|^dig$/i, "Spade"), doing: `Digging up the ${cropName(crop)} stump.`, needsSlot: crop.type === "TREE" };
      }
      if (crop.produce > 0 && state.lives > 0 && !Data.WOOD_TREES.has(crop.type)) {
        const harvest = crop.type === "CRYSTAL_TREE" ? option(CHOP) : option(HARVEST);
        if (!harvest) return { idle: "grown" };
        if (DUG.has(crop.type) && !carries(player, "Spade")) return { blocked: "Needs a spade" };
        if (crop.type === "BELLADONNA" && !Data.BELLADONNA_HANDWEAR?.has?.(player.getEquipment?.()?.get?.(core.Equipment.HANDS_SLOT)?.getId?.())) return { blocked: "Needs gloves on" };
        if (["CRYSTAL_TREE", "CELASTRUS"].includes(crop.type) && !hasAxe(player)) return { blocked: "Needs an axe" };
        return { step: "harvest", click: click(harvest), doing: `Harvesting the ${noun}.`, needsSlot: true };
      }
      if (CHOPPED.has(crop.type) && replanting && option(CHOP)) {
        if (!hasAxe(player)) return { blocked: "Needs an axe" };
        return { step: "chop", click: click(option(CHOP)), doing: `Chopping down the ${cropName(crop)} to plant again.`, needsSlot: crop.type !== "FRUIT_TREE" };
      }
      return { idle: "grown" };
    }
    // Growing: watered where it can be, once a stage.
    const can = wateringCan(player);
    if (Data.WATERABLE?.has?.(patch.type) && !state.watered && can >= 0 && !skipped("water")) return { step: "water", click: use(can), doing: `Watering the ${cropName(crop)}.`, optional: true };
    const left = Math.max(0, (crop.stages ?? 0) - (state.stage ?? 0) - 1);
    return { wait: true, readyAt: (Number.isFinite(state.nextAt) ? state.nextAt : Date.now()) + left * (crop.minutes ?? 0) * MINUTE_MS, noun, crop: cropName(crop) };
  }

  // ---- Compost bins ----

  /** What an item makes in a bin, as Farming's bin takes it: "super", "compost", or null (it isn't taken; noted). */
  function compostClass(item) {
    const { Data, Services } = farming();
    const definition = CacheDefinitions.getItem(item);
    if (!definition || definition.noteTemplate >= 0) return null;
    const name = definition.name;
    const herb = [...Data.CROPS.values()].find((crop) => crop.type === "HERB" && (crop.produce === item
      || itemName(crop.produce).replace(/^Grimy /, "").toLowerCase() === name.toLowerCase()));
    if (Services.SUPER_ITEMS?.has?.(name) || (herb && Services.SUPER_HERBS?.has?.(herb.key))) return "super";
    if (Services.COMPOST_ITEMS?.has?.(name) || herb) return "compost";
    return null;
  }
  /** What goes in the bin next: something the player brought (`brought`, else anything carried) of the kind already in
   *  it (Farming asks before mixing, and mixed makes plain compost); in an empty one, the kind that fills it, the
   *  supercompost kind first. The one carried most of first, or -1. */
  function binFill(player, bin, capacity, brought) {
    const counts = { super: new Map(), compost: new Map() };
    for (const item of player.getInventory().getItems()) {
      if (!item || item.getAmount() <= 0 || (brought && !brought.has(item.getId()))) continue;
      const kind = compostClass(item.getId());
      if (kind) counts[kind].set(item.getId(), (counts[kind].get(item.getId()) ?? 0) + item.getAmount());
    }
    const total = (kind) => [...counts[kind].values()].reduce((sum, amount) => sum + amount, 0);
    const room = capacity - bin.count;
    const kind = bin.count > 0 ? (bin.super === bin.count ? "super" : "compost")
      : total("super") >= room ? "super" : total("compost") >= room ? "compost" : total("super") > total("compost") ? "super" : "compost";
    const best = [...counts[kind].entries()].sort((a, b) => b[1] - a[1])[0];
    return best ? best[0] : -1;
  }
  const carriesBucket = (player) => carries(player, "Bucket")
    || player.getInventory().getItems().some((item) => item && /^Bottomless compost bucket/.test(itemName(item.getId())));

  /** What the bin needs next that the player can do now, as stepFor answers for a patch. */
  function binStep(player, patch, object, brought, skipped) {
    const bin = stateOf(player, patch).bin ?? { count: 0, super: 0, tomatoes: 0, tier: 1, closedAt: 0, open: false };
    const big = patch.type === "BIG_COMPOST";
    const capacity = big ? 30 : 15;
    const noun = big ? "big compost bin" : "compost bin";
    const actions = (ObjectDefinition.forPlayer(object.getId(), player)?.getInteractions?.() ?? []).filter(Boolean);
    const option = (pattern, fallback) => actions.find((action) => pattern.test(action)) ?? fallback;
    const at = { id: object.getId(), x: object.getLocation().getX(), y: object.getLocation().getY() };
    const click = (action) => ({ type: "object_option", id: at.id, x: at.x, y: at.y, action });
    const use = (item) => {
      const slot = slotOf(player, item);
      return slot < 0 ? null : { type: "item_on_object", objectId: at.id, x: at.x, y: at.y, itemId: item, slot, widgetId: INVENTORY_WIDGET };
    };
    const made = BIN_MADE[bin.tier] ?? "compost";
    if (bin.open && bin.count > 0) {
      // Compost made super with a compost potion, supercompost ultra with volcanic ash, when the player has them.
      const potion = player.getInventory().getItems().find((item) => item && /^Compost potion\([1-4]\)$/.test(itemName(item.getId())))?.getId() ?? -1;
      if (bin.tier === 1 && potion >= 0 && !skipped("potion")) return { step: "potion", click: use(potion), doing: `Pouring compost potion into the ${noun}.`, optional: true };
      const ash = id("Volcanic ash");
      if (bin.tier === 2 && ash >= 0 && player.getInventory().getAmount(ash) >= (big ? 50 : 25) && !skipped("ash")) {
        return { step: "ash", click: use(ash), doing: `Adding volcanic ash to the ${noun}.`, optional: true };
      }
      if (bin.tier !== 4 && !carriesBucket(player)) return { blocked: "Needs buckets" };
      return { step: "take", click: click(option(/^take$/i, "Take")), doing: bin.tier === 4 ? `Taking the rotten tomatoes from the ${noun}.` : `Filling buckets with ${made}.`,
        needsSlot: bin.tier === 4 };
    }
    if (bin.closedAt > 0 && !bin.open) {
      const readyAt = bin.closedAt + (bin.tier === 2 ? 90 : 60) * MINUTE_MS;
      if (Date.now() < readyAt) return { wait: true, readyAt, noun, crop: made };
      return { step: "open", click: click(option(/^open$/i, "Open")), doing: `Opening the ${noun}.` };
    }
    if (bin.count >= capacity) return { step: "close", click: click(option(/^close$/i, "Close")), doing: `Closing the ${noun}.` };
    const item = binFill(player, bin, capacity, brought);
    if (item < 0) return { idle: bin.count ? `nothing more to put in the ${noun} (${bin.count} of ${capacity})` : "nothing to compost" };
    return { step: "fill", click: use(item), doing: `Filling the ${noun} with ${itemName(item).toLowerCase()}.` };
  }
  /** Every bin about and its next step, nearest first; only what the player brought (`brought`, an id map) goes in. */
  function binSurvey(player, around, radius, skipped = () => false, brought = null) {
    if (!farming()) return [];
    return patchesNear(player, around, radius, true).map(({ patch, object, distance }) => {
      const key = `farm:${farming().Data.patchKey(patch)}`;
      return { patch, object, distance, key, ...binStep(player, patch, object, brought, (step) => skipped(key, step)) };
    }).filter((entry) => !entry.step || entry.click).sort((a, b) => a.distance - b.distance);
  }
  function binIdleReason(entries, short = false) {
    if (entries.length === 0) return short ? "No compost bins here" : "there are no compost bins here";
    const blocked = entries.find((entry) => entry.blocked);
    if (blocked) return short ? blocked.blocked : `${blocked.blocked.charAt(0).toLowerCase()}${blocked.blocked.slice(1)} for the compost`;
    const rotting = entries.filter((entry) => entry.wait).sort((a, b) => a.readyAt - b.readyAt)[0];
    if (rotting) {
      return short ? `Rotting (${howLong(rotting.readyAt - Date.now(), true)})`
        : `your compost here is rotting; the ${rotting.noun}'s ${rotting.crop} is ready in ${howLong(rotting.readyAt - Date.now())}`;
    }
    const idle = entries.find((entry) => entry.idle);
    if (idle) return short ? "Nothing to compost" : `you have ${idle.idle}`;
    return short ? "Nothing to do" : "there's nothing to do with the compost bins here";
  }

  /** Every patch about and its next step, nearest first; `skipped(key, step)` leaves out an optional step tried already. */
  function survey(player, around, radius, skipped = () => false) {
    if (!farming()) return [];
    return patchesNear(player, around, radius).map(({ patch, object, distance }) => {
      const key = `farm:${farming().Data.patchKey(patch)}`;
      return { patch, object, distance, key, ...stepFor(player, patch, object, (step) => skipped(key, step)) };
    }).filter((entry) => !entry.step || entry.click).sort((a, b) => a.distance - b.distance);
  }

  /** "about 1 hour 20 minutes" ("1 h 20 min" short), "about 5 minutes", "a moment". */
  const howLong = (ms, short) => {
    const minutes = Math.round(ms / MINUTE_MS);
    if (minutes < 1) return short ? "now" : "a moment";
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (short) return [hours && `${hours} h`, rest && `${rest} min`].filter(Boolean).join(" ");
    const parts = [hours && `${hours} ${hours === 1 ? "hour" : "hours"}`, rest && `${rest} ${rest === 1 ? "minute" : "minutes"}`].filter(Boolean);
    return `about ${parts.join(" ")}`;
  };
  /** Why there's nothing to do, from the patches' own reasons (a missing tool, the soonest growing crop, no seeds):
   *  a sentence for the chat, or (`short`) a few words for the window's row. */
  function idleReason(entries, short = false) {
    if (entries.length === 0) return short ? "No patches here" : "there are no patches here";
    const blocked = entries.find((entry) => entry.blocked);
    if (blocked) return short ? blocked.blocked : `${blocked.blocked.charAt(0).toLowerCase()}${blocked.blocked.slice(1)} for the ${nounOf(blocked.patch)}`;
    const growing = entries.filter((entry) => entry.wait).sort((a, b) => a.readyAt - b.readyAt)[0];
    if (growing) {
      return short ? `Growing (${howLong(growing.readyAt - Date.now(), true)})`
        : `your crops here are all growing; the ${growing.crop} in the ${growing.noun} is ready first, in ${howLong(growing.readyAt - Date.now())}`;
    }
    const idle = entries.find((entry) => entry.idle?.startsWith("no seeds"));
    if (idle) return short ? "No seeds to plant" : `you have ${idle.idle}`;
    return short ? "Nothing to do" : "there's nothing to do on the patches here";
  }

  /** A change in the patch or the inventory: something happened. */
  const signature = (player, patch) => {
    const state = stateOf(player, patch);
    const carried = player.getInventory().getItems().reduce((sum, item) => sum + (item && item.getId() >= 0 ? item.getAmount() : 0), 0);
    return JSON.stringify([state.weeds, state.crop, state.stage, state.status, state.checked, state.compost, state.lives, state.watered, state.stump,
      state.bin ?? null, carried]);
  };

  /** A tool leprechaun near, who notes harvested produce. */
  const leprechaun = (player, around, radius) => (World.getNpcsNear(new Location(around.x, around.y, around.z), radius) ?? [])
    .find((npc) => /leprechaun/i.test(npc.getCurrentDefinition?.(player)?.getName?.() ?? npc.getDefinition?.()?.getName?.() ?? ""));
  /** Harvested produce the leprechaun notes: a crop's produce (not a tree's logs), unnoted, with a note. */
  const notable = (item) => {
    const tables = farming();
    const definition = CacheDefinitions.getItem(item);
    if (!tables || !definition || definition.noteTemplate >= 0 || !(definition.note >= 0)) return false;
    return [...tables.Data.CROPS.values()].some((crop) => crop.produce === item && !tables.Data.WOOD_TREES.has(crop.type));
  };
  const produceIds = () => {
    const tables = farming();
    return tables ? [...tables.Data.CROPS.values()].map((crop) => crop.produce).filter((item) => item > 0) : [];
  };

  // The bins, tended as the patches are (the driver's tendPatches), by the same interface.
  const bins = {
    available: () => Boolean(farming()), loaded: () => Boolean(load()), survey: binSurvey, idleReason: binIdleReason, signature,
    produceIds: () => BIN_PRODUCE.map((name) => id(name)).filter((item) => item > 0),
    nothingMore: "there's nothing more you can do with the compost bins here now",
    leprechaun: () => null, notable: () => false, weeds: () => -1,
  };

  return {
    bins, contractDesk,
    worldSites: () => (farming()?.Data.CACHE.patches ?? []).filter((patch) => BINS.has(patch.type) || !UNTENDED.has(patch.type))
      .map(({ x, y, z, type }) => ({ x, y, z, key: BINS.has(type) ? "farm:compost" : "farm:patches" })),
    // Its tables are filled as the server starts; its modules are there from the first.
    available: () => Boolean(farming()), loaded: () => Boolean(load()), survey, idleReason, signature, leprechaun, notable, produceIds, weeds: () => id("Weeds"),
    seams: () => {
      const tables = load();
      return { farming: !members || Boolean(tables && Array.isArray(tables.Data.CACHE?.patches) && tables.Data.SEEDS instanceof Map
        && typeof tables.Data.patchKey === "function" && typeof tables.Data.itemId === "function" && typeof tables.Patches.FARM_ATTRIBUTE === "string"),
        compost: !members || Boolean(tables && tables.Services.COMPOST_ITEMS instanceof Set && tables.Services.SUPER_ITEMS instanceof Set && tables.Services.SUPER_HERBS instanceof Set) };
    },
  };
}

module.exports = { createFarm };
