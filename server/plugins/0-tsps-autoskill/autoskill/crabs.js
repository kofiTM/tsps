"use strict";
// Crab traps (Hunter, members; Varlamore's crab holes): the holes about a player, from Hunter's own crab code
// (Crabs.Hunter: its holes, `bases`, each one's crab, `species`, and the player's traps as it keeps them, `states`: a
// value a hole, 0 a bare hole, 1 a trap built, 2 baited, 3 and up full), and what each needs next:
//
//   a bare hole built on (a plank, a bucket and two nails used, a saw and a hammer carried, Construction 10: Hunter's own
//   Build-trap); a trap baited (fish offcuts, or fine ones for rainbow crabs) while the player has fewer baited than
//   Hunter allows; a full one emptied (the crab, Hunter XP; Hunter baits it again itself when there's bait). A baited
//   trap fills in seconds: the run waits for it, and ends only when nothing more can be done.
//
// Each step is a click the player could make on the hole, so Hunter runs as it always does (its levels, timing, XP).
// Its interface is farm.js's, so the driver tends these as it tends patches and bird houses.
const path = require("node:path");

const pluginFile = (...parts) => require(path.join(__dirname, "..", "..", ...parts));

const NAILS = ["BRONZE_NAILS", "IRON_NAILS", "STEEL_NAILS", "BLACK_NAILS", "MITHRIL_NAILS", "ADAMANTITE_NAILS", "RUNE_NAILS"];
const TICK_MS = 600;

function createCrabs({ core }) {
  const { MapObjects, ObjectDefinition, CacheDefinitions, RegionManager, Skill } = core;
  const members = core.WorldDefinition?.isMembersWorld?.() !== false;
  let modules;
  const load = () => {
    if (modules === undefined) {
      try {
        modules = members ? { Crabs: pluginFile("skills", "hunter", "Crabs.Hunter"), H: pluginFile("skills", "hunter", "Context.Hunter").H } : null;
      } catch (error) {
        console.warn(`[tsps-autoskill] no crab traps: ${error?.message ?? error}`);
        modules = null;
      }
    }
    return modules;
  };
  // Its holes are found as the server starts.
  const hunter = () => {
    const loaded = load();
    return loaded && loaded.Crabs.bases?.size ? loaded : null;
  };
  const I = () => core.ItemIdentifiers ?? {};
  const level = (player, skill = Skill.HUNTER) => player.getSkillManager().getCurrentLevel(skill);
  const holds = (player, item) => Number.isInteger(item) && item > 0 && (player.getInventory().contains(item)
    || player.getEquipment().getItems().some((each) => each?.getId() === item));
  const itemName = (item) => CacheDefinitions.getItem(item)?.name ?? `item ${item}`;
  const hasHammer = (player) => [I().HAMMER, I().IMCANDO_HAMMER, I().IMCANDO_HAMMER_OFF_HAND_].some((item) => holds(player, item));
  const nails = (player) => NAILS.map((key) => I()[key]).find((id) => Number.isInteger(id) && player.getInventory().getAmount(id) >= 2) ?? null;
  const canBuild = (player) => level(player, Skill.CONSTRUCTION) >= 10 && holds(player, I().SAW) && hasHammer(player)
    && player.getInventory().contains(I().PLANK) && player.getInventory().contains(I().BUCKET) && nails(player) !== null;

  /** The player's trap in a hole as Hunter keeps it: 0 a bare hole, 1 built, 2 baited, 3+ full. */
  const valueOf = (player, base) => Number(hunter().Crabs.states(player)?.[base.id]?.value ?? 0);
  /** How many traps the player has baited or full (Hunter's limit counts them). */
  const working = (player) => Object.values(hunter().Crabs.states(player) ?? {}).filter((state) => Number(state?.value) >= 2).length;
  const allowed = (player) => Math.min(5, 1 + Math.floor(level(player) / 20));

  /** The crab holes within `radius` of `around`. */
  function holesNear(around, radius) {
    const { Crabs } = hunter();
    const found = [];
    RegionManager.getClipping(around.x, around.y, around.z, null);
    for (let x = around.x - radius; x <= around.x + radius; x++) {
      for (let y = around.y - radius; y <= around.y + radius; y++) {
        for (const object of MapObjects.mapObjects.get(MapObjects.getHash(x, y, around.z)) ?? []) {
          const at = object.getLocation();
          if (at.getX() !== x || at.getY() !== y || !Crabs.bases.has(object.getId())) continue;
          found.push({ base: { id: object.getId(), x, y, z: around.z }, object, distance: Math.max(Math.abs(x - around.x), Math.abs(y - around.y)) });
        }
      }
    }
    return found;
  }

  /**
   * What the hole needs next that the player can do now, as a click: { step, click, doing, needsSlot }, or why there's
   * nothing: { wait: true, soon: true } (filling), { blocked: "Needs ..." }, { idle: why }.
   */
  function stepFor(player, base, object) {
    const { Crabs } = hunter();
    const crab = Crabs.species(object);
    if (!crab) return { idle: "not a crab hole" };
    const value = valueOf(player, base);
    const name = itemName(crab.items[0]).toLowerCase();
    const click = (action) => ({ type: "object_option", id: base.id, x: base.x, y: base.y, action });
    if (value === 0) {
      if (!canBuild(player)) return { blocked: level(player, Skill.CONSTRUCTION) < 10 ? "Needs Construction 10" : "Needs a plank, a bucket, two nails, a saw and a hammer" };
      return { step: "build", click: click("Build-trap"), doing: "Building a crab trap." };
    }
    if (value === 1) {
      if (level(player) < crab.level) return { blocked: `Needs Hunter ${crab.level}` };
      if (working(player) >= allowed(player)) return { idle: "as many traps baited as you may" };
      if (!player.getInventory().contains(crab.bait)) return { idle: `no ${itemName(crab.bait).toLowerCase()}` };
      return { step: "bait", click: click("Bait"), doing: `Baiting a trap for ${name}s.` };
    }
    // Baited: full within the crab's own few ticks (15, a rainbow crab's 25).
    if (value === 2) return { wait: true, soon: true, noun: `trap for ${name}s`, readyAt: Date.now() + crab.ticks * TICK_MS };
    return { step: "empty", click: click("Empty"), doing: `Taking a ${name} from a trap.`, needsSlot: true };
  }

  /** Every hole about and its next step, nearest first. */
  function survey(player, around, radius) {
    if (!hunter()) return [];
    return holesNear(around, radius).map(({ base, object, distance }) => ({ patch: base, object, distance, key: `crabs:${base.id}`, ...stepFor(player, base, object) }))
      .filter((entry) => !entry.step || entry.click).sort((a, b) => a.distance - b.distance);
  }

  /** Why there's nothing to do: a sentence for the chat, or (`short`) a few words for the window's row. */
  function idleReason(entries, short = false) {
    if (entries.length === 0) return short ? "No crab holes here" : "there are no crab holes here";
    const blocked = entries.find((entry) => entry.blocked);
    if (blocked && !entries.some((entry) => entry.step || entry.wait)) {
      return short ? blocked.blocked : `${blocked.blocked.charAt(0).toLowerCase()}${blocked.blocked.slice(1)} for a crab trap`;
    }
    const idle = entries.find((entry) => entry.idle && /^no /.test(entry.idle));
    if (idle) return short ? `No ${idle.idle.slice(3)}` : `you have ${idle.idle} for your crab traps`;
    if (entries.some((entry) => entry.wait)) return short ? "Filling" : "your crab traps are filling";
    return short ? "Nothing to do" : "there's nothing to do with the crab traps here";
  }

  /** A change in the trap or the inventory: something happened. */
  const signature = (player, base) => {
    const carried = player.getInventory().getItems().reduce((sum, item) => sum + (item && item.getId() >= 0 ? item.getAmount() : 0), 0);
    return JSON.stringify([valueOf(player, base), carried]);
  };

  // What emptying a trap gives: the crabs.
  const produceIds = () => [I().RED_CRAB_2, I().BLUE_CRAB, I().RAINBOW_CRAB, I().RAINBOW_CRAB_4, I().RAINBOW_CRAB_7].filter(Number.isInteger);

  return {
    isHole: (id) => hunter()?.Crabs.bases.has(id) ?? false,
    available: () => Boolean(hunter()), loaded: () => Boolean(load()), survey, idleReason, signature, produceIds,
    nothingMore: "there's nothing more you can do with the crab traps here now",
    waiting: "Waiting for the crab traps to fill.",
    leprechaun: () => null, notable: () => false, weeds: () => -1,
    seams: () => {
      const loaded = load();
      return { crabtraps: !members || Boolean(loaded && loaded.Crabs.bases instanceof Map && typeof loaded.Crabs.species === "function"
        && typeof loaded.Crabs.states === "function") };
    },
  };
}

module.exports = { createCrabs };
