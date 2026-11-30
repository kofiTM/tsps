"use strict";
// Server custom (kofi, 2026-11-24): the house's teleports as one list, for Auto-skill's travel (and, later, the
// progressive bots, who'll use the player's house). Read from the saved layout, so it works from outside the house.
//
// "construction:house-teleports" { player, owner?, list }: pushes { key, kind, label, tile: [x, y, z], at? } for
// every teleport built in `owner`'s house (default: the player's own). `at` ([x, y, z]) is the furniture's tile, only
// while the player stands in that house. Portal frames, the portal nexus, the jewellery box, the mounted glory and
// the mythical cape, and the superior garden's spirit tree and fairy ring (the networks' own checks: Tree Gnome
// Village, Fairytale II started, and a dramen or lunar staff wielded, or carried to wield: `staff` on ring entries).
// Wilderness destinations are left out.
// "construction:house-teleport" { player, key, handled, refused }: uses that teleport, as its own menu would, once
// the player stands in the house within reach of the furniture (REACH tiles). The teleport's own checks still apply.
const { api, TeleportHandler, TeleportType, Wilderness, Location } = require("./Core.Construction");
const Data = require("./Data.Construction");

// From the piece's loc tile (its south-west corner): a 3x3 nexus is used from up to 4 tiles off it.
const REACH = 5;
const lazy = (name) => require(`./${name}.Construction`);
const tileArray = (location) => location && [location.getX(), location.getY(), location.getZ()];
const BOX_NAMES = { BASIC_JEWELLERY_BOX: "Basic Jewellery Box", FANCY_JEWELLERY_BOX: "Fancy Jewellery Box", ORNATE_JEWELLERY_BOX: "Ornate Jewellery Box" };

/** Every piece of furniture in the saved layout, with where it stands in the save ({ plane, x, y }). */
function furnitureOf(save) {
  const out = [];
  (save?.rooms ?? []).forEach((plane, z) => (plane ?? []).forEach((column, x) => (column ?? []).forEach((room, y) => {
    for (const furniture of Object.values(room?.furnitureByLocation ?? {})) if (furniture?.buildableKey) out.push(furniture);
  })));
  return out;
}

/** The furniture's loc in the loaded house, found among the house's own locs. */
function furnitureObject(house, furniture) {
  for (const object of house.getObjects?.() ?? []) {
    const at = object.getLocation();
    if (house.getFurnitureAt(at, object.getId(), object.getType?.() ?? 10) === furniture) return object;
  }
  return null;
}

function furnitureTile(house, furniture) {
  const object = furnitureObject(house, furniture);
  return object ? tileArray(object.getLocation()) : null;
}

/** What the player clicks to walk up to the piece: its loc id and its menu options. */
function clickable(player, house, furniture) {
  const object = furnitureObject(house, furniture);
  if (!object) return {};
  const definition = api.core.ObjectDefinition?.forPlayer?.(object.getId(), player) ?? api.core.ObjectDefinition?.forId?.(object.getId());
  return { at: tileArray(object.getLocation()), objectId: object.getId(), options: (definition?.getInteractions?.() ?? []).filter(Boolean) };
}

/** The owner's saved layout and nexus slots: from the owner online, else the bots' cached copy (an offline owner). */
function ownerState(owner) {
  if (owner && typeof owner.getAttribute === "function") {
    const save = lazy("House").houseStateFor(owner);
    let slots = [];
    for (const furniture of furnitureOf(save)) {
      if (lazy("Nexus").TIERS?.[furniture.buildableKey]) slots = lazy("Nexus").stateOf(owner, furniture)?.slots ?? [];
    }
    return { save, slots };
  }
  return null;
}

function entries(player, owner, state = ownerState(owner)) {
  const save = state?.save;
  if (!save || save.owned === false) return [];
  const list = [];
  const add = (furniture, entry) => {
    const tile = typeof entry.tile?.getX === "function" ? entry.tile : Array.isArray(entry.tile) ? new Location(...entry.tile) : null;
    if (!tile || Wilderness.isInLocation(tile)) return;
    list.push({ ...entry, tile: tileArray(tile), furniture });
  };
  for (const furniture of furnitureOf(save)) {
    const key = furniture.buildableKey;
    if (key.endsWith("_PORTAL_FRAME")) {
      const known = lazy("Portals").houseDestinations();
      for (const name of furniture.destinations ?? []) {
        const destination = known.find(data => data.name === name);
        if (destination) add(furniture, { key: `portal:${name}`, kind: "portal", label: name, name, tile: destination.destination });
      }
    } else if (lazy("Nexus").TIERS?.[key]) {
      const Nexus = lazy("Nexus");
      const slots = state.slots ?? [];
      for (const id of slots) {
        const destination = Nexus.destinations().get(id);
        if (destination?.tile) add(furniture, { key: `nexus:${id}`, kind: "nexus", label: destination.name, id, tile: destination.tile });
      }
    } else if (BOX_NAMES[key]) {
      const Box = lazy("JewelleryBox");
      const slots = Box.BOX_DATA.boxes[BOX_NAMES[key]]?.slots ?? 0;
      Box.DESTINATIONS.slice(0, slots).forEach((destination, slot) => {
        if (Box.destinationOpen(player, destination)) add(furniture, { key: `box:${slot}`, kind: "box", label: destination.label, slot, tile: Box.destinationTile(player, slot) });
      });
    } else if (key === "MOUNTED_AMULET_OF_GLORY") {
      lazy("Mounted").gloryDestinations().forEach(entry => add(furniture, { key: `glory:${entry.label}`, kind: "glory", label: entry.label, tile: entry.tile }));
    }
    if (key === "SPIRIT_TREE" || key === "SPIRIT_TREE_AND_FAIRY_RING") {
      const trees = { player, list: [] };
      api.emitCustomEvent("spirit-trees:destinations", trees);
      for (const tree of trees.list) {
        const check = { player, name: tree.name, check: true, allowed: false };
        api.emitCustomEvent("spirit-trees:travel", check);
        if (check.allowed) add(furniture, { key: `tree:${tree.name}`, kind: "tree", label: `spirit tree to ${tree.name}`, name: tree.name, tile: tree.location });
      }
    }
    if (key === "FAIRY_RING" || key === "SPIRIT_TREE_AND_FAIRY_RING") {
      const rings = { list: [] };
      api.emitCustomEvent("fairy-rings:destinations", rings);
      for (const ring of rings.list) {
        const check = { player, code: ring.code, check: true, allowed: false };
        api.emitCustomEvent("fairy-rings:travel", check);
        if (check.allowed) add(furniture, { key: `ring:${ring.code}`, kind: "ring", label: `fairy ring ${ring.code}`, code: ring.code, staff: true, tile: check.location ?? ring.location });
      }
    }
    if (key === "MOUNTED_MYTHICAL_CAPE") {
      add(furniture, { key: "cape:myths", kind: "cape", label: "Myths' Guild", tile: lazy("Mounted").MYTHS_GUILD });
    }
  }
  return list;
}

function listEvent(request) {
  const { player } = request ?? {};
  if (!player || !Array.isArray(request.list)) return;
  // Server custom (kofi, 2026-11-24): `ownerName`: another player's house (the bots use Kofi's), from them online or,
  // offline, from the bots' cached copy of their house (`virtual`: no house to stand in, so the teleport is straight).
  if (request.ownerName) {
    const online = api.core.World.getPlayerByName?.(String(request.ownerName));
    const state = online ? ownerState(online) : cachedState(request.ownerName);
    if (online) remember(online);
    if (!state) return;
    request.virtual = !guestHouse(online, request.ownerName);
    for (const { furniture, ...entry } of entries(player, online, state)) request.list.push(entry);
    request.pool = poolTier(state.save);
    return;
  }
  const owner = request.owner ?? player;
  const house = lazy("House").houseFor(player);
  const inside = house && house.owner === owner && !house.buildingMode ? house : null;
  for (const { furniture, ...entry } of entries(player, owner)) {
    request.list.push(inside ? { ...entry, ...clickable(player, inside, furniture) } : entry);
  }
}

function useEvent(request) {
  const { player, key } = request ?? {};
  if (!player || !key) return;
  const house = lazy("House").houseFor(player);
  const refuse = (why) => { request.refused = why; };
  if (!house || house.buildingMode) return refuse("Not in a house you can use teleports in.");
  const entry = entries(player, house.owner).find(value => value.key === key);
  if (!entry) return refuse("That teleport isn't built.");
  const at = furnitureTile(house, entry.furniture);
  const here = player.getLocation();
  if (!at || at[2] !== here.getZ() || Math.max(Math.abs(at[0] - here.getX()), Math.abs(at[1] - here.getY())) > REACH) return refuse("Too far from it.");
  request.handled = true;
  const tile = new Location(...entry.tile);
  switch (entry.kind) {
    case "portal": {
      if (!TeleportHandler.checkReqs(player, tile)) return refuse("The teleport's requirements aren't met.");
      TeleportHandler.teleport(player, lazy("Portals").landingTile(entry.name, tile), TeleportType.NORMAL, false);
      api.emitCustomEvent("construction:portal", { player, destination: entry.name });
      return;
    }
    case "nexus": return void lazy("Nexus").teleportTo(player, house, entry.id);
    case "box": return void lazy("JewelleryBox").teleport(player, entry.slot);
    case "tree": {
      const travel = { player, name: entry.name, handled: false };
      api.emitCustomEvent("spirit-trees:travel", travel);
      if (!travel.handled) { request.handled = false; refuse("The spirit tree can't take you there."); }
      return;
    }
    case "ring": {
      const travel = { player, code: entry.code, from: new Location(...at), handled: false };
      api.emitCustomEvent("fairy-rings:travel", travel);
      if (!travel.handled) { request.handled = false; refuse("The fairy ring needs a dramen or lunar staff wielded."); }
      return;
    }
    case "glory": case "cape": return void lazy("Mounted").teleport(player, entry.tile);
  }
}

// ---- Server custom (kofi, 2026-11-24): bots in Kofi's house ----
// His house is open to the bots at all times: while he is online with it loaded they visit it as guests (seen at the
// pool and the teleports); offline, they use what his saved layout has (`data/saves/poh-for-bots.json`, refreshed when
// he logs in and out), straight. The pool (any tier) is drunk from on every visit.
const fs = require("node:fs");
const path = require("node:path");
const CACHE_FILE = path.join(__dirname, "..", "..", "..", "data", "saves", "poh-for-bots.json");
const POOLS = ["RESTORATION_POOL", "REVITALISATION_POOL", "REJUVENATION_POOL", "FANCY_REJUVENATION_POOL", "ORNATE_REJUVENATION_POOL"];
let cache = null;
function readCache() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8")); } catch { cache = {}; }
  return cache;
}
function remember(owner) {
  try {
    const state = ownerState(owner);
    if (!state?.save || state.save.owned === false) return;
    const all = readCache();
    all[String(owner.getUsername()).toLowerCase()] = { save: state.save, slots: state.slots, at: new Date().toISOString() };
    fs.writeFileSync(CACHE_FILE, JSON.stringify(all));
  } catch { /* the bots keep the last copy */ }
}
function cachedState(name) {
  return readCache()[String(name).toLowerCase()] ?? null;
}
function poolTier(save) {
  let tier = -1;
  for (const furniture of furnitureOf(save)) tier = Math.max(tier, POOLS.indexOf(furniture.buildableKey));
  return tier;
}
/** The owner's house a guest may arrive in now (loaded, open to visitors, not in building mode), else null: the
 *  shared house (House.sharedHouse: Kofi's, kept loaded after he logs out) by name, or the owner's house he's in. */
function guestHouse(owner, name = null) {
  const House = lazy("House");
  const ownerName = String(name ?? owner?.getUsername?.() ?? "").toLowerCase();
  const shared = ownerName && ownerName === String(House.SHARED_HOUSE_OWNER ?? "").toLowerCase() ? House.sharedHouse?.() : null;
  const house = shared ?? (owner ? House.houseFor(owner) : null);
  return house && !house.buildingMode && !house.save.locked && (shared || house.owner === owner) ? house : null;
}
/** In as a guest. */
function arrive(player, house) {
  const House = lazy("House");
  if (House.houseFor(player) !== house) House.arriveAsGuest?.(player, house.owner, house);
  return House.houseFor(player) === house;
}
function restorePool(player, tier) {
  if (tier < 0) return;
  try { require("../../objects/RejuvenationPool.plugin").restoreFromPool(player, tier); } catch { /* no pool plugin */ }
}

/**
 * "construction:guest-teleport" { player, ownerName, key, handled, refused, visited }: a bot (or anyone) uses that
 * teleport of `ownerName`'s house, drinking from its pool first. With the house loaded it arrives as a guest beside the
 * pool, then beside the piece, and leaves by it (`visited`); otherwise the pool's restore and the teleport are straight.
 */
function guestTeleport(request) {
  const { player, ownerName, key } = request ?? {};
  if (!player || !ownerName || !key) return;
  const online = api.core.World.getPlayerByName?.(String(ownerName));
  const house = guestHouse(online, ownerName);
  const state = online ? ownerState(online) : house ? ownerState(house.owner) : cachedState(ownerName);
  const entry = state ? entries(player, online ?? house?.owner, state).find((value) => value.key === key) : null;
  if (!entry) { request.refused = "That teleport isn't built."; return; }
  const tier = poolTier(state.save);
  const tile = new Location(...entry.tile);
  if (!TeleportHandler.checkReqs(player, tile)) { request.refused = "The teleport's requirements aren't met."; return; }
  request.handled = true;
  if (!house || !arrive(player, house)) return straight();
  request.visited = true;
  const pool = house.getObjects?.().find((object) => POOLS.some((name) => (Data.BUILDABLE_BY_KEY?.get?.(name)?.objectIds ?? []).includes(object.getId())));
  const piece = furnitureTile(house, entry.furniture);
  // Server custom (kofi, 2026-11-24): a free tile next to the piece, not one tile east of its corner (bots stood inside
  // the pool and behind the jewellery box). The nearest tile around it nothing blocks, out to 4 tiles.
  const { RegionManager } = api.core;
  const beside = (at) => {
    if (!at) return null;
    for (let radius = 1; radius <= 4; radius++) {
      const ring = [];
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dy = -radius; dy <= radius; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
          ring.push(new Location(at[0] + dx, at[1] + dy, at[2]));
        }
      }
      // Straight sides before corners.
      ring.sort((a, b) => (Math.abs(a.getX() - at[0]) + Math.abs(a.getY() - at[1])) - (Math.abs(b.getX() - at[0]) + Math.abs(b.getY() - at[1])));
      const free = ring.find((tile) => { try { return !RegionManager.blocked(tile, house); } catch { return false; } });
      if (free) return free;
    }
    return new Location(at[0] + 1, at[1], at[2]);
  };
  if (pool && tier >= 0) player.moveTo(beside(tileArray(pool.getLocation())));
  const { Task, TaskManager } = api.core;
  let ticks = 0;
  TaskManager.submit(new (class extends Task {
    constructor() { super(1, player, false); }
    execute() {
      ticks++;
      if (!player.isRegistered?.() || lazy("House").houseFor(player) !== house) { this.stop(); return; }
      if (ticks === 2 && tier >= 0) restorePool(player, tier);
      if (ticks === 4 && piece) player.moveTo(beside(piece));
      if (ticks >= 6) { this.stop(); leaveBy(player, house, entry, tile); }
    }
  })());
  function straight() {
    restorePool(player, tier);
    TeleportHandler.teleport(player, tile, TeleportType.NORMAL, false);
  }
}
function leaveBy(player, house, entry, tile) {
  switch (entry.kind) {
    case "nexus": return void lazy("Nexus").teleportTo(player, house, entry.id);
    case "box": return void lazy("JewelleryBox").teleport(player, entry.slot);
    case "glory": case "cape": return void lazy("Mounted").teleport(player, entry.tile);
    // The spirit tree (Tree Gnome Village) and fairy ring (a dramen or lunar staff wielded, Fairytale II started) as
    // their networks take a player; straight when the network won't take this one now.
    case "tree": {
      const travel = { player, name: entry.name, handled: false };
      api.emitCustomEvent("spirit-trees:travel", travel);
      if (!travel.handled) TeleportHandler.teleport(player, tile, TeleportType.NORMAL, false);
      return;
    }
    case "ring": {
      const at = furnitureTile(house, entry.furniture);
      const travel = { player, code: entry.code, from: at ? new Location(...at) : null, handled: false };
      api.emitCustomEvent("fairy-rings:travel", travel);
      if (!travel.handled) TeleportHandler.teleport(player, tile, TeleportType.NORMAL, false);
      return;
    }
    default: return void TeleportHandler.teleport(player, tile, TeleportType.NORMAL, false);
  }
}

/**
 * "construction:guest-altar" { player, ownerName, itemId, handled, refused }: a bot visits the owner's house (loaded,
 * open to guests) and offers `itemId` bones at its altar, beside it, as using them on it does (BoneAltars' loop, the
 * altar's and the always-lit burners' bonus). Only a real visit: refused while the house isn't loaded.
 */
const ALTARS = ["OAK_ALTAR", "TEAK_ALTAR", "CLOTH_ALTAR", "MAHOGANY_ALTAR", "LIMESTONE_ALTAR", "MARBLE_ALTAR", "GILDED_ALTAR"];
function guestAltar(request) {
  const { player, ownerName, itemId } = request ?? {};
  if (!player || !ownerName || !Number.isInteger(itemId)) return;
  const online = api.core.World.getPlayerByName?.(String(ownerName));
  const house = guestHouse(online, ownerName);
  if (!house) { request.refused = "the house isn't loaded (since the last restart its owner hasn't logged in)"; return; }
  if (!arrive(player, house)) { request.refused = "couldn't get in as a guest"; return; }
  const altarIds = new Set(ALTARS.flatMap((key) => Data.BUILDABLE_BY_KEY?.get?.(key)?.objectIds ?? []));
  const altar = house.getObjects?.().find((object) => altarIds.has(object.getId()));
  if (!altar) { request.refused = "the house has no altar"; return; }
  request.handled = true;
  const at = altar.getLocation();
  player.moveTo(new Location(at.getX(), at.getY() - 1, at.getZ()));
  // `offer: false`: only in beside the altar (Auto-skill's altar job offers, and fetches more at Phials).
  if (request.offer === false) return;
  const { Task, TaskManager } = api.core;
  TaskManager.submit(new (class extends Task {
    constructor() { super(2, player, false); }
    execute() {
      this.stop();
      if (lazy("House").houseFor(player) !== house) return;
      player.setPositionToFace?.(altar.getLocation());
      lazy("Altars").offerHouseBones({ player, location: altar.getLocation(), objectId: altar.getId(), object: altar, itemId });
    }
  })());
}

/** "construction:guest-leave" { player }: out of the house it's in, by the house portal. */
function guestLeave(request) {
  const player = request?.player;
  const house = player ? lazy("House").houseFor(player) : null;
  if (!house) return;
  try { house.exitHouse(player, lazy("Estate").houseExit(house.save)); request.handled = true; } catch { /* stays */ }
}

function attachHouseTeleports(pluginApi) {
  pluginApi.onCustomEvent("construction:guest-altar", guestAltar);
  pluginApi.onCustomEvent("construction:guest-leave", guestLeave);
  pluginApi.onCustomEvent("construction:house-teleports", listEvent);
  pluginApi.onCustomEvent("construction:house-teleport", useEvent);
  pluginApi.onCustomEvent("construction:guest-teleport", guestTeleport);
  // The bots' copy of each player's house, for when they're offline.
  pluginApi.onPlayerLogin?.(({ player }) => { if (player?.isPlayerBot?.() !== true) remember(player); });
  pluginApi.onPlayerLogout?.(({ player }) => { if (player?.isPlayerBot?.() !== true) remember(player); });
}

Object.assign(module.exports, { attachHouseTeleports, _test: { furnitureOf } });
