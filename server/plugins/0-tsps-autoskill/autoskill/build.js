"use strict";
// Construction (members): training in the player's own house, in building mode, as it's done: a piece built on a space
// in the room they stand in, removed, and built again while the materials last. From tsps's own house: the room's
// spaces (the house's hotspotTiles, each matched to its room's hotspot), what a space builds (hotspotChoices, in its
// menu's order), whether a piece can be built (getBuildMaterials: the level, a saw and hammer, the materials), what
// stands on a space now (the objects at its tile). A space is a row for the best piece the player can build there now,
// the highest level one ("Build oak larders").
//
// Out of a piece's planks (or other material) with their noted form carried and a servant in the house, the notes are
// given to the servant to un-note (Un-note, as many as fit), and building goes on once they're back with them.
//
// The house's altar (Prayer, in any mode): bones the player carries offered on it (a bone used on the altar, which the
// game repeats while that kind lasts, at the altar's and its lit burners' bonus), a row a kind of bone; out of them with
// their notes carried, the servant un-notes more, as for planks.
const path = require("node:path");

const pluginFile = (...parts) => require(path.join(__dirname, "..", "..", ...parts));

// The chatbox's options (MultiChatboxPrompt): an answer is its number on this widget.
const OPTIONS_WIDGET = (219 << 16) | 1;
// The build menu's list (poh_furniture_creation:2): a piece is picked by its place in the menu, from 1.
const BUILD_LIST_CHILD = 2;
// An altar this near the player is the one offered on (the chapel they stand in).
const ALTAR_TILES = 10;
// The house's altars, by their pieces' keys (Oak altar to Gilded altar).
const ALTAR_PIECE = /_ALTAR$/;

function createBuilder({ core, plural = (name) => `${name}s` }) {
  const { World, ObjectDefinition, CacheDefinitions, Location, MapObjects, Skill } = core;
  const members = core.WorldDefinition?.isMembersWorld?.() !== false;
  let modules;
  const load = () => {
    if (modules === undefined) {
      try {
        modules = members ? {
          Data: pluginFile("skills", "construction", "Data.Construction"),
          House: pluginFile("skills", "construction", "House.Construction"),
          Instance: pluginFile("skills", "construction", "Instance.Construction"),
          Servants: pluginFile("skills", "construction", "Servants.Construction"),
          Ids: pluginFile("skills", "construction", "Ids.Construction"),
        } : null;
      } catch (error) {
        console.warn(`[tsps-autoskill] no construction: ${error?.message ?? error}`);
        modules = null;
      }
    }
    return modules;
  };
  const buildMenu = () => {
    try { return load()?.Ids.iface("poh_furniture_creation") ?? -1; } catch { return -1; }
  };
  const itemName = (id) => CacheDefinitions.getItem(id)?.name ?? `item ${id}`;
  const pieceName = (buildable) => (buildable.name ?? buildable.key.replace(/_/g, " ")).toLowerCase();

  /** The player's own house, when they're in it in building mode. */
  function houseOf(player) {
    const m = load();
    const house = player.getPrivateArea?.();
    return m && house instanceof m.Instance.PlayerHouseInstance && m.House.isBuildingMode(player) ? house : null;
  }

  /** The room the player stands in: { house, room, position }, or null. */
  function roomOf(player) {
    const house = houseOf(player);
    const at = player.getLocation();
    const position = house?.getRoomPositionAt({ x: at.getX(), y: at.getY(), z: at.getZ() });
    const room = position ? house.getRoom(position) : null;
    return room ? { house, room, position } : null;
  }

  /** The room's spaces, by hotspot: key -> { hotspot, tiles: [{ id, x, y, plane }] }. */
  function spacesOf(player) {
    const here = roomOf(player);
    if (!here) return new Map();
    const { Data } = load();
    const spaces = new Map();
    for (const tile of here.house.hotspotTiles(here.position)) {
      const hotspot = Data.hotspotIn(here.room.roomKey, tile.id);
      if (!hotspot) continue;
      if (!spaces.has(hotspot.key)) spaces.set(hotspot.key, { hotspot, tiles: [] });
      spaces.get(hotspot.key).tiles.push(tile);
    }
    return spaces;
  }

  /** The pieces a space's menu lists, in its order (the house's own choices, hidden upgrades left out). */
  const menuOf = (hotspotKey) => (load()?.House.hotspotChoices(hotspotKey) ?? []).filter((buildable) => !buildable.hidden);

  /** Whether the player can build the piece now: the house's own check (level, tools, materials), quietly. */
  const buildable = (player, piece) => {
    const house = houseOf(player);
    return Boolean(house) && load().House.getBuildMaterials(player, house, null, piece) instanceof Map;
  };
  /** The piece's materials short: [{ itemId, missing }] for the plain ones (planks, cloth, bars...), else null. */
  const shortOf = (player, piece) => (piece.materials ?? []).filter((material) => Number.isInteger(material.itemId))
    .map((material) => ({ itemId: material.itemId, missing: material.amount - player.getInventory().getAmount(material.itemId) }))
    .filter((entry) => entry.missing > 0);
  /** The servant in the house now (hired, home), or null. */
  const servantOf = (player) => {
    const ids = new Set((load()?.Servants.SERVANTS ?? []).flatMap((servant) => [servant.id, servant.id + 1]));
    return (World.getNpcsNear(player.getLocation(), 30, player.getPrivateArea?.()) ?? []).find((npc) => ids.has(npc.getId())) ?? null;
  };
  /** The noted form of a material carried, when there's a servant to un-note it. */
  const notedOf = (player, itemId) => {
    const note = CacheDefinitions.getItem(itemId)?.note;
    return Number.isInteger(note) && note >= 0 && player.getInventory().getAmount(note) > 0 ? note : -1;
  };
  /** Whether a servant could bring what the piece is short of (its noted form carried). */
  const refillable = (player, piece) => {
    const short = shortOf(player, piece);
    return short.length > 0 && short.every((entry) => notedOf(player, entry.itemId) >= 0) && Boolean(servantOf(player));
  };

  /** The best piece the player can build on a space now (or once a servant un-notes their materials). */
  function bestPiece(player, hotspotKey) {
    const level = player.getSkillManager().getCurrentLevel(Skill.CONSTRUCTION);
    const candidates = menuOf(hotspotKey).filter((piece) => (piece.level ?? 1) <= level && (buildable(player, piece) || refillable(player, piece)));
    return candidates.sort((a, b) => (b.level ?? 1) - (a.level ?? 1))[0] ?? null;
  }

  /** The rows for the room the player stands in: a space each, its best piece. */
  function rows(player) {
    const found = [];
    for (const [key, { hotspot }] of spacesOf(player)) {
      const piece = bestPiece(player, key);
      if (piece) found.push({ key: `build:${key}:${piece.key}`, hotspot, piece });
    }
    return found;
  }

  /** The space's tile nearest the player, and what stands on it: a piece (to remove), or nothing, the space itself as the
   *  house's template has it (to build: the click the client sends, the space's own id on its tile). */
  function spotOf(player, hotspotKey) {
    const space = spacesOf(player).get(hotspotKey);
    if (!space) return null;
    const here = player.getLocation();
    const area = player.getPrivateArea?.();
    const tile = [...space.tiles].sort((a, b) => Math.max(Math.abs(a.x - here.getX()), Math.abs(a.y - here.getY()))
      - Math.max(Math.abs(b.x - here.getX()), Math.abs(b.y - here.getY())))[0];
    for (const object of MapObjects.getObjectsAt(new Location(tile.x, tile.y, tile.plane), area) ?? []) {
      const actions = (ObjectDefinition.forPlayer(object.getId(), player)?.getInteractions?.() ?? []).filter(Boolean);
      if (actions.includes("Remove")) return { id: object.getId(), x: object.getLocation().getX(), y: object.getLocation().getY(), built: true };
    }
    return { id: tile.id, x: tile.x, y: tile.y, built: false };
  }

  /** The Gather kind for building a piece on a space. */
  function kind(hotspotKey, buildableKey) {
    const m = load();
    const piece = m?.Data.BUILDABLE_BY_KEY.get(buildableKey);
    const hotspot = m?.Data.HOTSPOT_BY_KEY.get(hotspotKey);
    if (!piece || !hotspot) return null;
    const many = plural(pieceName(piece));
    const index = menuOf(hotspotKey).findIndex((each) => each.key === buildableKey);
    return {
      skill: "Construction", label: `Build ${many}`, detail: `Construction ${piece.level ?? 1}`, countless: true,
      doing: `building ${many}`, level: piece.level ?? 1, produces: [], build: true,
      active: () => false,
      // The house and the space; the materials are the run's to see to (a servant sent, or the end: build step).
      unavailable: (player) => {
        if (!houseOf(player)) return "Not in building mode";
        if (!spotOf(player, hotspotKey)) return "That space isn't here";
        if (index < 0) return "Not in the menu";
        return null;
      },
      outOf: (player) => {
        const short = shortOf(player, piece)[0];
        return short ? `you're out of ${plural(itemName(short.itemId).toLowerCase())}` : "you can't build it now";
      },
      spot: (player) => spotOf(player, hotspotKey),
      ready: (player) => buildable(player, piece),
      short: (player) => shortOf(player, piece),
      servant: (player) => servantOf(player),
      noted: (player, itemId) => notedOf(player, itemId),
      capacity: (player) => {
        const save = load()?.House.houseStateFor?.(player);
        return (load()?.Servants.SERVANTS ?? []).find((servant) => servant.id === save?.servant?.id)?.capacity ?? 0;
      },
      menu: { group: buildMenu(), child: BUILD_LIST_CHILD, index: index + 1 },
      piece,
    };
  }

  // ---- The house's altar: bones offered on it ----

  // Prayer's bones (bones.json), by item id; ground-only ones aren't carried.
  let bones = null;
  const boneTable = () => {
    if (bones) return bones;
    try {
      bones = new Map(pluginFile("skills", "data", "bones.json").bones.filter((bone) => !bone.groundOnly)
        .map((bone) => [CacheDefinitions.getObjId?.(bone.obj), bone]).filter(([id]) => Number.isInteger(id)));
    } catch { bones = new Map(); }
    return bones;
  };
  /** The altar in the house nearest the player, within ALTAR_TILES: { id, x, y }, or null. */
  function altarNear(player) {
    const m = load();
    const house = player.getPrivateArea?.();
    if (!m || !(house instanceof m.Instance.PlayerHouseInstance)) return null;
    const at = player.getLocation();
    let best = null;
    for (let dx = -ALTAR_TILES; dx <= ALTAR_TILES; dx++) {
      for (let dy = -ALTAR_TILES; dy <= ALTAR_TILES; dy++) {
        const x = at.getX() + dx;
        const y = at.getY() + dy;
        for (const object of MapObjects.getObjectsAt(new Location(x, y, at.getZ()), house) ?? []) {
          const furniture = house.getFurnitureAt?.({ x, y, z: at.getZ() }, object.getId(), object.getType?.() ?? 10);
          if (!furniture || !ALTAR_PIECE.test(furniture.buildableKey ?? "")) continue;
          const distance = Math.max(Math.abs(dx), Math.abs(dy));
          if (!best || distance < best.distance) best = { id: object.getId(), x: object.getLocation().getX(), y: object.getLocation().getY(), distance };
        }
      }
    }
    return best;
  }
  /** The bones the player could offer at the altar here: a row a kind carried (or noted, with a servant to un-note). */
  function altarRows(player) {
    if (!altarNear(player)) return [];
    const servant = Boolean(servantOf(player));
    // Server custom (kofi, 2026-11-24): noted bones count without a servant too (Phials un-notes them, driver phialsRun).
    void servant;
    return [...boneTable().keys()].filter((id) => player.getInventory().getAmount(id) > 0 || notedOf(player, id) >= 0)
      .map((id) => ({ key: `altar:${id}`, boneId: id }));
  }
  /** The Gather kind for offering a kind of bone at the house's altar. */
  function altarKind(boneId) {
    const bone = boneTable().get(boneId);
    if (!bone) return null;
    const name = itemName(boneId).toLowerCase();
    return {
      skill: "Prayer", label: `Offer ${name} at the altar`, detail: "", countless: true, level: bone.level ?? 1, produces: [],
      offering: true, doing: `offering ${name}`, active: () => false, bone: boneId, name,
      unavailable: (player) => {
        if (!altarNear(player)) return "No altar here";
        if (player.getInventory().getAmount(boneId) === 0 && !(notedOf(player, boneId) >= 0)) return `Out of ${name}`;
        return null;
      },
      altarOf: (player) => altarNear(player),
      carried: (player) => player.getInventory().getAmount(boneId),
      // For the servant (the driver's servantRun): out of them, more un-noted.
      short: (player) => (player.getInventory().getAmount(boneId) > 0 ? [] : [{ itemId: boneId, missing: player.getInventory().getFreeSlots?.() ?? 1 }]),
      servant: (player) => servantOf(player),
      noted: (player, itemId) => notedOf(player, itemId),
      capacity: (player) => {
        const save = load()?.House.houseStateFor?.(player);
        return (load()?.Servants.SERVANTS ?? []).find((servant) => servant.id === save?.servant?.id)?.capacity ?? 0;
      },
    };
  }

  return {
    altarRows, altarKind, altarNear,
    worldKeys: () => {
      const data = load()?.Data;
      if (!data) return [];
      const furniture = [...data.HOTSPOT_BY_KEY.keys()].flatMap((hotspot) => menuOf(hotspot).map((piece) => `build:${hotspot}:${piece.key}`));
      return [...new Set(furniture), ...[...boneTable().keys()].map((id) => `altar:${id}`)];
    },
    available: () => Boolean(load()), rows, kind, houseOf, optionsWidget: OPTIONS_WIDGET, pieceName,
    seams: () => {
      const m = load();
      return { construction: !members || Boolean(m && typeof m.House.getBuildMaterials === "function" && typeof m.House.hotspotChoices === "function"
        && typeof m.House.isBuildingMode === "function" && typeof m.Instance.PlayerHouseInstance === "function" && typeof m.Data.hotspotIn === "function"
        && Array.isArray(m.Servants.SERVANTS)) };
    },
  };
}

module.exports = { createBuilder };
