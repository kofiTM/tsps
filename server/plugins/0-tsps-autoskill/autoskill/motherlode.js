"use strict";
// The Motherlode Mine (members): pay-dirt mined from its ore veins, washed in Prospector Percy's machine and collected
// from the sack, from tsps's own mine (areas/motherlode: its veins, `Veins.veins`; the player's sack and machine as it
// keeps them, `State.MotherlodeMine`; the hoppers, the sack and the struts, `Machine.MotherlodeMine`):
//
//   pay-dirt mined from the nearest vein on the player's level until the inventory is full (or the sack can hold no
//   more), put in the hopper (Deposit); once the sack can't take another load, it's searched and the ore banked (the
//   mine's bank chest) until it's empty, then mining again. With both wheels jammed and pay-dirt waiting,
//   a carried hammer fixes one, or the player searches a nearby hammer crate first.
//
// Each step is a click the player could make, so the mine runs as it always does (its levels, pace, ores, XP).
const path = require("node:path");

const pluginFile = (...parts) => require(path.join(__dirname, "..", "..", ...parts));

const LOWER_HOPPER = [3748, 5672];
const UPPER_HOPPER = [3755, 5677];
const BANK_CHEST = [3761, 5666];
const LOWER_LANDING = [3755, 5672, 0];
const UPPER_LANDING = [3755, 5675, 0];
const LOWER_LADDER = { id: 19044, x: 3755, y: 5673 };
const UPPER_LADDER = { id: 19045, x: 3755, y: 5674 };
const APPROACHES = [[-1, 0, 0x8, 0x80], [1, 0, 0x80, 0x8], [0, -1, 0x2, 0x20], [0, 1, 0x20, 0x2]];
const FLOOR_BLOCKED = 0x200000 | 0x40000;
const LOC_BLOCKED = 0x100;

function createMotherlode({ core }) {
  const { MapObjects, ObjectDefinition, ObjectIdentifiers, RegionManager, Skill } = core;
  const members = core.WorldDefinition?.isMembersWorld?.() !== false;
  let modules;
  const load = () => {
    if (modules === undefined) {
      try {
        modules = members ? {
          Mine: pluginFile("areas", "motherlode", "State.MotherlodeMine"),
          Veins: pluginFile("areas", "motherlode", "Veins.MotherlodeMine"),
          Machine: pluginFile("areas", "motherlode", "Machine.MotherlodeMine"),
          Rockfalls: pluginFile("areas", "motherlode", "Rockfalls.MotherlodeMine"),
          Crates: pluginFile("areas", "motherlode", "Crates.MotherlodeMine"),
          Mining: pluginFile("skills", "Mining.plugin"),
        } : null;
      } catch (error) {
        console.warn(`[tsps-autoskill] no motherlode mine: ${error?.message ?? error}`);
        modules = null;
      }
    }
    return modules;
  };
  // Its veins are put up as the server starts.
  const mine = () => {
    const loaded = load();
    return loaded && loaded.Veins.veins?.size ? loaded : null;
  };
  const inMine = (tile) => {
    const box = mine()?.Mine.MINE;
    return Boolean(box) && tile.z === box.z && tile.x >= box.minX && tile.x <= box.maxX && tile.y >= box.minY && tile.y <= box.maxY;
  };
  const tileOfPlayer = (player) => {
    const at = player.getLocation();
    return { x: at.getX(), y: at.getY(), z: at.getZ() };
  };
  const upper = (tile) => Boolean(mine()?.Mine.isUpperLevel(tile.x, tile.y, tile.z));
  /** The object `id` standing at the tile, or null. */
  const objectAt = (id, x, y, z) => {
    RegionManager.getClipping(x, y, z, null);
    return (MapObjects.mapObjects.get(MapObjects.getHash(x, y, z)) ?? [])
      .find((object) => object.getId() === id && object.getLocation().getX() === x && object.getLocation().getY() === y &&
        object.getLocation().getZ() === z && !object.getPrivateArea?.()) ?? null;
  };
  function target(player, object, action) {
    if (!object) return null;
    const id = object.getId();
    const definition = ObjectDefinition.forPlayer(id, player);
    const option = definition?.getInteractions()?.find((entry) => entry?.toLowerCase() === action.toLowerCase());
    if (!option) return null;
    const at = object.getLocation();
    const rotated = object.getFace() % 2 === 1;
    return { id, x: at.getX(), y: at.getY(), z: at.getZ(), action: option,
      sizeX: rotated ? definition.getSizeY() : definition.getSizeX(),
      sizeY: rotated ? definition.getSizeX() : definition.getSizeY() };
  }

  /** The veins with ore within `radius` of `around`, on the player's level (the upper one only once Percy's let them up). */
  function veinsNear(player, around, radius) {
    const { Mine, Veins } = mine() ?? {};
    if (!Veins || !inMine(around)) return [];
    const state = Mine.stateOf(player);
    const onUpper = upper(around);
    const found = [];
    for (const vein of Veins.veins.values()) {
      const [x, y] = vein.tile;
      const distance = Math.max(Math.abs(x - around.x), Math.abs(y - around.y));
      if (distance > radius || vein.upper !== onUpper || (vein.upper && !state.upperLevel)) continue;
      const veinTarget = target(player, objectAt(vein.oreId, x, y, around.z), "Mine");
      if (veinTarget) found.push({ ...veinTarget, kind: "object", option: veinTarget.action, distance });
    }
    return found.sort((a, b) => a.distance - b.distance);
  }

  /** The player's sack and machine: { sack, capacity, machine, space, held } (pay-dirt carried). */
  function status(player) {
    const { Mine } = mine();
    const state = Mine.stateOf(player);
    return { sack: Mine.sackTotal(state), capacity: Mine.capacity(state), machine: state.machine.length, space: Mine.space(state),
      held: player.getInventory().getAmount(Mine.PAY_DIRT) };
  }

  /** Prefer the upper hopper when on the upper level and the player has unlocked it. */
  function hopper(player) {
    const { Mine, Machine } = mine();
    const state = Mine.stateOf(player);
    const tiles = upper(tileOfPlayer(player)) && state.upperHopper ? [UPPER_HOPPER, LOWER_HOPPER] : [LOWER_HOPPER];
    for (const [x, y] of tiles) {
      const object = objectAt(Machine.HOPPER, x, y, Mine.MINE.z);
      const station = target(player, object, "Deposit");
      if (!station) continue;
      const route = { object, objectId: Machine.HOPPER, destination: null };
      Machine.routeToHopper(route);
      return { ...station, approach: route.destination };
    }
    return null;
  }

  /** The sack's Search, as a click. */
  function sack(player) {
    const { Mine, Machine } = mine();
    const box = Mine.MINE;
    for (let x = 3744; x <= 3752; x++) {
      for (let y = 5655; y <= 5663; y++) {
        const station = target(player, objectAt(Machine.SACK, x, y, box.z), "Search");
        if (station) return station;
      }
    }
    return null;
  }

  const byDistance = (player, targets) => {
    const here = tileOfPlayer(player);
    const distance = ({ x, y }) => Math.max(Math.abs(here.x - x), Math.abs(here.y - y));
    return targets.filter(Boolean).sort((a, b) => distance(a) - distance(b));
  };

  function struts(player) {
    const { Mine, Machine } = mine();
    return byDistance(player, Machine.struts.filter((strut) => strut.broken).map(({ strut: [x, y] }) =>
      target(player, objectAt(Machine.BROKEN_STRUT, x, y, Mine.MINE.z), "Hammer")));
  }

  function hammerCrates(player) {
    const { Mine, Crates } = mine();
    return byDistance(player, [...Crates.CRATES].filter(([, item]) => item === "hammer").map(([key]) => {
      const [x, y] = key.split(",").map(Number);
      return target(player, objectAt(ObjectIdentifiers.CRATE_8, x, y, Mine.MINE.z), "Search");
    }));
  }

  function bankChest(around) {
    if (!inMine(around)) return null;
    const [x, y] = BANK_CHEST;
    const id = ObjectIdentifiers.BANK_CHEST_10;
    return objectAt(id, x, y, around.z) ? { kind: "booth", id, x, y, z: around.z } : null;
  }

  let rockTiles;
  // The travel planner can use the mine's opened passages via ordinary Mine or Climb clicks.
  function addRoutes({ player, area, edges }) {
    if (area || !inMine(tileOfPlayer(player))) return;
    const { Mine, Rockfalls, Mining } = mine();
    if (Mine.stateOf(player).upperLevel) {
      const ladder = ({ id, x, y }, from, to) => ({ type: "mine-ladder", id, menu: "Climb Ladder", object: { x, y },
        from, to, ticks: 2, exactLanding: true });
      edges.push(ladder(LOWER_LADDER, LOWER_LANDING, UPPER_LANDING), ladder(UPPER_LADDER, UPPER_LANDING, LOWER_LANDING));
    }
    if (!Mining.findBestPickaxe(player)) return;
    const { minX, maxX, minY, maxY, z } = Mine.MINE;
    const ids = [...Rockfalls.ROCKFALLS];
    if (!rockTiles) {
      const tiles = new Set(Rockfalls.cleared.map(({ object }) => [object.getLocation().getX(), object.getLocation().getY()].join(",")));
      for (let x = minX; x <= maxX; x++) {
        for (let y = minY; y <= maxY; y++) {
          if (ids.some((id) => objectAt(id, x, y, z))) tiles.add([x, y].join(","));
        }
      }
      rockTiles = [...tiles].map((key) => key.split(",").map(Number));
    }
    for (const [x, y] of rockTiles) {
      const id = ids.find((candidate) => objectAt(candidate, x, y, z));
      if (id == null) continue;
      const clip = RegionManager.getClipping(x, y, z, null);
      for (const [dx, dy, out, into] of APPROACHES) {
        const [fx, fy] = [x + dx, y + dy];
        if (RegionManager.getClipping(fx, fy, z, null) & (out | FLOOR_BLOCKED | LOC_BLOCKED)) continue;
        if (clip & (into | FLOOR_BLOCKED)) continue;
        edges.push({ type: "mine-rockfall", id, menu: "Mine Rockfall", object: { x, y },
          from: [fx, fy, z], to: [x, y, z], ticks: 3 });
      }
    }
  }

  const mining = (player) => Boolean(mine()?.Veins.miners?.has?.(player));
  const flowing = () => Boolean(mine()?.Machine.isFlowing());
  const payDirt = () => mine()?.Mine.PAY_DIRT ?? -1;
  // What the sack gives: the mine's ores and golden nuggets.
  const produceIds = () => (mine()?.Mine.ORES ?? []).map((ore) => ore.item).filter(Number.isInteger);
  const level = (player) => player.getSkillManager().getMaxLevel(Skill.MINING);

  return {
    available: () => Boolean(mine()), loaded: () => Boolean(load()), inMine, veinsNear, status, hopper, sack, struts, bankChest,
    hammerCrates, addRoutes, mining, flowing, payDirt, produceIds, level,
    worldSites: () => {
      const loaded = mine();
      return loaded ? [...loaded.Veins.veins.values()].filter((vein) => !vein.upper)
        .map(({ tile: [x, y] }) => ({ x, y, z: loaded.Mine.MINE.z, key: "mlm:veins", name: "Motherlode Mine" })) : [];
    },
    seams: () => {
      const loaded = load();
      return { motherlode: !members || Boolean(loaded && loaded.Veins.veins instanceof Map && loaded.Veins.miners instanceof Map
        && typeof loaded.Mine.stateOf === "function" && typeof loaded.Mine.space === "function" && typeof loaded.Mine.sackTotal === "function"
        && Number.isInteger(loaded.Machine.HOPPER) && Number.isInteger(loaded.Machine.SACK) && typeof loaded.Machine.isFlowing === "function"
        && Array.isArray(loaded.Machine.struts)) };
    },
  };
}

module.exports = { createMotherlode };
