"use strict";
// Bird houses (Hunter, members; Fossil Island's Verdant Valley and Mushroom Meadow): the spaces about a player, from
// Hunter's own birdhouse code (Birdhouses.Hunter: its spaces, `bases`, and the player's houses as it keeps them, its
// "hunter.birdhouses" attribute a house a space), and what each needs next:
//
//   an empty space built on (a bird house carried, else one made there from logs, a clockwork, a hammer and a chisel,
//   the best the player's logs and levels allow, as Hunter's Build does); a house short of seed filled (seeds used on
//   it: hop, allotment, flower, bush and the low herb seeds, Hunter's own seed values; the valuable herb seeds, ranarr
//   and up, are never put in); a full house, once its 50 minutes are up, reset (emptied and built again, its clockwork
//   reused) when logs, a hammer and a chisel are carried, else emptied. A house still catching is waited for: the run
//   ends with all of them catching, the first one's time told.
//
// Each step is a click the player could make: an option on the space or the house, or a seed used on it, so Hunter
// runs as it always does (its levels, timing, loot, XP). Its interface is farm.js's, so the driver tends both alike.
const path = require("node:path");

const pluginFile = (...parts) => require(path.join(__dirname, "..", "..", ...parts));

const INVENTORY_WIDGET = 3214;
const MINUTE_MS = 60_000;
const SEEDS_FULL = 10;

function createBirds({ core }) {
  const { MapObjects, ObjectDefinition, CacheDefinitions, RegionManager, Skill } = core;
  const members = core.WorldDefinition?.isMembersWorld?.() !== false;
  // Hunter's modules, loaded when first needed (after it has registered).
  let modules;
  const load = () => {
    if (modules === undefined) {
      try {
        modules = members ? { Birdhouses: pluginFile("skills", "hunter", "Birdhouses.Hunter"), H: pluginFile("skills", "hunter", "Context.Hunter").H } : null;
      } catch (error) {
        console.warn(`[tsps-autoskill] no bird houses: ${error?.message ?? error}`);
        modules = null;
      }
    }
    return modules;
  };
  // Its spaces are found as the server starts.
  const hunter = () => {
    const loaded = load();
    return loaded && loaded.Birdhouses.bases?.size && Array.isArray(loaded.H?.data?.birdhouses) ? loaded : null;
  };
  const I = () => core.ItemIdentifiers ?? {};
  const level = (player, skill = Skill.HUNTER) => player.getSkillManager().getCurrentLevel(skill);
  const holds = (player, item) => Number.isInteger(item) && item > 0 && (player.getInventory().contains(item)
    || player.getEquipment().getItems().some((each) => each?.getId() === item));
  // Hunter's own tool check: an Imcando hammer is a hammer.
  const hasHammer = (player) => [I().HAMMER, I().IMCANDO_HAMMER, I().IMCANDO_HAMMER_OFF_HAND_].some((item) => holds(player, item));
  const slotOf = (player, item) => player.getInventory().getItems().findIndex((each) => each && each.getId() === item && each.getAmount() > 0);
  const itemName = (item) => CacheDefinitions.getItem(item)?.name ?? `item ${item}`;

  /** The player's house on a space as Hunter keeps it (read only), or null when the space is empty. */
  function stateOf(player, base) {
    const house = player.getAttribute?.(hunter().Birdhouses.ATTRIBUTE)?.[base.id];
    return house && Number.isInteger(house.tier) && Number.isInteger(house.seeds) ? house : null;
  }

  /** The bird house spaces within `radius` of `around`. */
  function spacesNear(around, radius) {
    const { Birdhouses } = hunter();
    const found = [];
    RegionManager.getClipping(around.x, around.y, around.z, null);
    for (let x = around.x - radius; x <= around.x + radius; x++) {
      for (let y = around.y - radius; y <= around.y + radius; y++) {
        for (const object of MapObjects.mapObjects.get(MapObjects.getHash(x, y, around.z)) ?? []) {
          const at = object.getLocation();
          if (at.getX() !== x || at.getY() !== y || !Birdhouses.bases.has(object.getId())) continue;
          found.push({ base: { id: object.getId(), x, y, z: around.z }, object, distance: Math.max(Math.abs(x - around.x), Math.abs(y - around.y)) });
        }
      }
    }
    return found;
  }

  // Hunter's Build: a carried house the player has the level for, else the best tier their logs and levels make.
  const carriedHouse = (player) => [...hunter().H.data.birdhouses].reverse().find((tier) => player.getInventory().contains(tier.item) && level(player) >= tier.level) ?? null;
  const logTier = (player) => [...hunter().H.data.birdhouses].reverse().find((tier) => player.getInventory().contains(tier.logs)
    && level(player) >= tier.level && level(player, Skill.CRAFTING) >= tier.crafting) ?? null;
  const canMake = (player) => Boolean(logTier(player)) && hasHammer(player) && holds(player, I().CHISEL);
  /** The seed carried to fill a house with: the one carried most of, of the cheap kinds (Hunter's value 1). */
  const seedFor = (player) => {
    const { Birdhouses } = hunter();
    let best = null;
    for (const item of player.getInventory().getItems()) {
      if (!item || item.getAmount() <= 0 || Birdhouses.seedValue(item.getId()) !== 1) continue;
      const amount = player.getInventory().getAmount(item.getId());
      if (!best || amount > best.amount) best = { item: item.getId(), amount };
    }
    return best?.item ?? -1;
  };
  // Why no house can go up: a house above the player's level, or what it's made with.
  const buildBlock = (player) => {
    const tiers = hunter().H.data.birdhouses;
    const carried = tiers.find((tier) => player.getInventory().contains(tier.item));
    if (carried) return `Needs Hunter ${carried.level}`;
    const logs = tiers.find((tier) => player.getInventory().contains(tier.logs));
    if (!logs) return "Needs a bird house, or logs";
    if (level(player) < logs.level || level(player, Skill.CRAFTING) < logs.crafting) return `Needs Hunter ${logs.level} and Crafting ${logs.crafting}`;
    if (!hasHammer(player) || !holds(player, I().CHISEL)) return "Needs a hammer and a chisel";
    return "Needs a clockwork";
  };

  /**
   * What the space needs next that the player can do now, as a click: { step, click, doing, needsSlot },
   * or why there's nothing: { wait: true, readyAt } (catching), { blocked: "Needs a hammer and a chisel" }, { idle: why }.
   */
  function stepFor(player, base) {
    const { Birdhouses, H } = hunter();
    const house = stateOf(player, base);
    const click = (action) => ({ type: "object_option", id: base.id, x: base.x, y: base.y, action });
    if (!house) {
      const carried = carriedHouse(player);
      if (carried) return { step: "build", click: click("Build"), doing: `Putting up the ${itemName(carried.item).toLowerCase()}.` };
      const tier = logTier(player);
      if (tier && canMake(player) && player.getInventory().contains(I().CLOCKWORK)) {
        return { step: "build", click: click("Build"), doing: `Building a ${itemName(tier.item).toLowerCase()}.` };
      }
      return { blocked: buildBlock(player) };
    }
    const name = itemName(H.data.birdhouses[house.tier]?.item ?? -1).toLowerCase();
    if (house.seeds < SEEDS_FULL) {
      const seed = seedFor(player);
      const slot = seed >= 0 ? slotOf(player, seed) : -1;
      if (slot < 0) return { idle: `no seeds for the ${name}` };
      return {
        step: "seed", click: { type: "item_on_object", objectId: base.id, x: base.x, y: base.y, itemId: seed, slot, widgetId: INVENTORY_WIDGET },
        doing: `Filling the ${name} with ${itemName(seed).toLowerCase()}s.`,
      };
    }
    if (!Birdhouses.ready(house)) return { wait: true, readyAt: house.filled + Birdhouses.DURATION, noun: name };
    // Its loot: a clockwork, feathers and nests (the dead birds fall to the floor).
    if (canMake(player)) return { step: "reset", click: click("Reset"), doing: `Emptying the ${name} and building it again.`, needsSlot: true };
    return { step: "empty", click: click("Empty"), doing: `Emptying the ${name}.`, needsSlot: true };
  }

  /** Every space about and its next step, nearest first. */
  function survey(player, around, radius) {
    if (!hunter()) return [];
    return spacesNear(around, radius).map(({ base, object, distance }) => ({ patch: base, object, distance, key: `birds:${base.id}`, ...stepFor(player, base) }))
      .filter((entry) => !entry.step || entry.click).sort((a, b) => a.distance - b.distance);
  }

  /** "about 45 minutes" ("45 min" short), "a moment". */
  const howLong = (ms, short) => {
    const minutes = Math.round(ms / MINUTE_MS);
    if (minutes < 1) return short ? "now" : "a moment";
    return short ? `${minutes} min` : `about ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  };
  /** Why there's nothing to do: a sentence for the chat, or (`short`) a few words for the window's row. */
  function idleReason(entries, short = false) {
    if (entries.length === 0) return short ? "No bird house spaces here" : "there are no bird house spaces here";
    const blocked = entries.find((entry) => entry.blocked);
    if (blocked) return short ? blocked.blocked : `${blocked.blocked.charAt(0).toLowerCase()}${blocked.blocked.slice(1)} for a bird house`;
    const idle = entries.find((entry) => entry.idle);
    if (idle) return short ? "No seeds for them" : `you have ${idle.idle}`;
    const catching = entries.filter((entry) => entry.wait).sort((a, b) => a.readyAt - b.readyAt)[0];
    if (catching) {
      return short ? `Catching (${howLong(catching.readyAt - Date.now(), true)})`
        : `your bird houses here are all catching; the first is ready in ${howLong(catching.readyAt - Date.now())}`;
    }
    return short ? "Nothing to do" : "there's nothing to do with the bird houses here";
  }

  /** A change in the house or the inventory: something happened. */
  const signature = (player, base) => {
    const house = stateOf(player, base);
    const carried = player.getInventory().getItems().reduce((sum, item) => sum + (item && item.getId() >= 0 ? item.getAmount() : 0), 0);
    return JSON.stringify([house?.tier, house?.seeds, house?.filled, carried]);
  };

  // What emptying a house gives: feathers and bird nests (clue nests among them).
  const produceIds = () => [I().FEATHER, I().BIRD_NEST, I().BIRD_NEST_2, I().BIRD_NEST_3, I().BIRD_NEST_4, I().BIRD_NEST_5, I().BIRD_NEST_6].filter(Number.isInteger);

  return {
    isSpace: (id) => hunter()?.Birdhouses.bases.has(id) ?? false,
    available: () => Boolean(hunter()), loaded: () => Boolean(load()), survey, idleReason, signature, produceIds,
    nothingMore: "there's nothing more you can do with the bird houses here now",
    // Not a farm: no leprechaun to note at, no weeds.
    leprechaun: () => null, notable: () => false, weeds: () => -1,
    seams: () => {
      const loaded = load();
      return { birdhouses: !members || Boolean(loaded && loaded.Birdhouses.bases instanceof Map && typeof loaded.Birdhouses.ATTRIBUTE === "string"
        && typeof loaded.Birdhouses.ready === "function" && typeof loaded.Birdhouses.seedValue === "function" && Number.isFinite(loaded.Birdhouses.DURATION)) };
    },
  };
}

module.exports = { createBirds };
