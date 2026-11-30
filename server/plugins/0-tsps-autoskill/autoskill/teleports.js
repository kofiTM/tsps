"use strict";
// Server custom (kofi, 2026-11-24): before a long walk, teleport closer with the closest teleport the player has.
// The player leans on their house: a Teleport to house tablet (or already being home), then the house's own
// portals, nexus, jewellery box or mounted glory (Construction's "construction:house-teleports"). Otherwise a
// teleport tablet in the inventory. Everything is done with the player's own clicks, except the house furniture's
// menus, which Construction's "construction:house-teleport" answers once the player has walked up to the piece.
// Later the progressive bots will use this with the player's house (owner), as Construction's list already allows.
// ::autoskill tele on|off turns it on or off per player (on by default).
const ATTRIBUTE = "autoskill:teleports";
const INVENTORY_WIDGET = 3214;
const HOUSE_TABLET = "teleport to house";
// A teleport has to save at least this many tiles of walking to be worth a tablet.
const MIN_SAVING = 50;
// Rough cost of each step, in tiles walked: casting a teleport, the walk to the furniture inside the house.
const CAST_COST = 6;
const HOUSE_WALK_COST = 12;
const HOUSE_BONUS = 8;
const WAIT_TICKS = 14;
const HOUSE_TABLET_ID = 8013;
const TELEPORT_RUNES = new Set(["law rune", "air rune", "earth rune", "fire rune", "water rune", "astral rune", "soul rune", "blood rune", "dust rune", "mist rune", "smoke rune", "lava rune", "mud rune", "steam rune"]);
// Why each long walk did or didn't teleport, for checking it works (logs/autoskill-teleports.log).
const LOG_FILE = require("node:path").join(__dirname, "..", "..", "..", "logs", "autoskill-teleports.log");
function log(event, data) {
  try { require("node:fs").appendFileSync(LOG_FILE, `${new Date().toISOString()} ${event} ${JSON.stringify(data)}\n`); } catch { /* logging only */ }
}

const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const tileOf = (location) => ({ x: location.getX(), y: location.getY(), z: location.getZ() });
// Underground (y 6400 above its surface) is compared with the surface above it.
const surface = (tile) => (tile.y >= 6400 && tile.y < 10400 ? { ...tile, y: tile.y - 6400 } : tile);
const distance = (a, b) => chebyshev(surface(a), surface(b)) + (a.z === b.z ? 0 : 10);
// Server custom (kofi, 2026-11-25, watchdog): islands with no walk off them. A teleport landing on one is only used for a
// goal on the same island: the Ape Atoll teleport looked "closest" for Karamja and the south, and bots were stranded
// there with "no route" to anywhere (Rick 07, Emmalol; Zezima took it too).
const ISLANDS = [
  { name: "Ape Atoll", minX: 2690, maxX: 2815, minY: 2690, maxY: 2815 },
  { name: "Lunar Isle", minX: 2050, maxX: 2190, minY: 3840, maxY: 3970 },
  { name: "Waterbirth Island", minX: 2495, maxX: 2565, minY: 3705, maxY: 3775 },
  { name: "Harmony Island", minX: 3775, maxX: 3830, minY: 2825, maxY: 2885 },
];
// Server custom (kofi, 2026-11-26): ground that is far further on foot than as the crow flies. Falador to Catherby is 100
// tiles on the map and three times that round or over White Wolf Mountain, so Camelot's teleport "saved nothing" and the
// walk went on foot (Kofi: "why didn't it just tele to Catherby?"). Players' choices only; bots' are as before.
const BARRIERS = [{ name: "White Wolf Mountain", minY: 3300, maxY: 3560, west: 2850, east: 2870, extra: 200 }];
const walkCost = (a, b) => {
  const from = surface(a), to = surface(b);
  const extra = BARRIERS.filter((each) => [from, to].every((tile) => tile.y >= each.minY && tile.y <= each.maxY)
    && ((from.x <= each.west && to.x >= each.east) || (to.x <= each.west && from.x >= each.east)))
    .reduce((sum, each) => sum + each.extra, 0);
  return distance(a, b) + extra;
};
const islandOf = (tile) => {
  if (!tile) return null;
  const at = surface(tile);
  return ISLANDS.find((island) => at.x >= island.minX && at.x <= island.maxX && at.y >= island.minY && at.y <= island.maxY) ?? null;
};
const strandedOn = (tile, goal) => {
  const island = islandOf(tile);
  return island !== null && islandOf(goal) !== island;
};

function createTeleports({ core, emit }) {
  const { SpellTeleports, LunarSpells, ArceuusSpells, ItemDefinition, Wilderness, MagicSpellbook, CacheDefinitions, PluginManager, Skill } = core;
  let spells = null;
  const spellTile = (name) => {
    if (!spells) {
      spells = new Map();
      for (const book of [SpellTeleports, LunarSpells, ArceuusSpells]) {
        for (const spell of book?.getTeleportDestinations?.() ?? []) if (spell.destination) spells.set(spell.name, spell.destination);
      }
    }
    return spells.get(name) ?? null;
  };
  const enabled = (player) => player.getAttribute?.(ATTRIBUTE) !== false;
  const inWild = (tile) => Boolean(Wilderness?.isInLocation?.(new core.Location(tile.x, tile.y, tile.z)));
  const houseOf = (player) => {
    const area = player.getPrivateArea?.();
    return area && area.constructor?.name === "PlayerHouseInstance" ? area : null;
  };
  const atHome = (player) => houseOf(player)?.owner === player;

  /** Tablets in the inventory: { slot, itemId, name, tile }. */
  function tablets(player) {
    const out = [];
    player.getInventory().getItems().forEach((item, slot) => {
      if (!item || item.getId() < 0) return;
      const name = String(ItemDefinition.forId(item.getId())?.getName?.() ?? "").toLowerCase();
      if (name === HOUSE_TABLET) return out.push({ slot, itemId: item.getId(), name, house: true });
      if (!name.endsWith(" teleport")) return;
      const at = spellTile(name);
      if (at) out.push({ slot, itemId: item.getId(), name, tile: tileOf(at) });
    });
    return out;
  }

  /**
   * Teleport spells the player can cast now (kofi, 2026-11-24: "didnt use runes to teleport to ardougne"): on their
   * spellbook, Magic level, runes (a staff's or the rune pouch's count, as the cast checks them), and not quest-locked.
   * Teleport to House is left out: the house route is the tablet's. { name, tile, widget }.
   */
  function castable(player, { house = false } = {}) {
    const out = [];
    const book = player.getSpellbook?.();
    const magic = player.getSkillManager().getCurrentLevel(Skill.MAGIC);
    const lists = [[SpellTeleports, MagicSpellbook?.NORMAL], [LunarSpells, MagicSpellbook?.LUNAR], [ArceuusSpells, MagicSpellbook?.ARCEUUS]];
    for (const [list, fallbackBook] of lists) {
      for (const spell of list?.getTeleportDestinations?.() ?? []) {
        if (!spell?.destination || (spell.name === HOUSE_TABLET) !== house) continue;
        if ((spell.spellbook ?? fallbackBook) !== book || (spell.level ?? 1) > magic) continue;
        const widget = CacheDefinitions?.getSpellByName?.(spell.name);
        if (!widget || !hasRunes(player, book, spell.runes ?? [])) continue;
        const lock = { player, name: spell.name, action: "cast this spell", refusal: null };
        emit("magic:teleport-quest-lock", lock);
        if (lock.refusal) continue;
        out.push({ name: spell.name, tile: tileOf(spell.destination), widget });
      }
    }
    return out;
  }

  function hasRunes(player, book, runes) {
    const short = [];
    for (const rune of runes) {
      if (!rune) continue;
      const id = rune.getId(), amount = rune.getAmount();
      if (PluginManager?.emitSpellRuneBypass?.(player, book, 0, id) === true) continue;
      const have = player.getInventory().getAmount(id);
      if (have < amount) short.push(new rune.constructor(id, amount - have));
    }
    return short.length === 0 || PluginManager?.checkSpellRuneSource?.(player, short) === true;
  }

  async function castHome(job, spell) {
    if (!spell) return false;
    const { widgetId, itemId } = spell.widget;
    job.send({ type: "widget_action", widgetId, groupId: widgetId >>> 16, childId: widgetId & 0xffff, buttonNum: 1, option: "Cast", itemId });
    return waitFor(job, () => atHome(job.player), 20);
  }

  async function castTeleport(job, spell) {
    const { player } = job;
    const from = tileOf(player.getLocation());
    const { widgetId, itemId } = spell.widget;
    job.send({ type: "widget_action", widgetId, groupId: widgetId >>> 16, childId: widgetId & 0xffff, buttonNum: 1, option: "Cast", itemId });
    return waitFor(job, () => distance(tileOf(player.getLocation()), from) > 15);
  }

  // Server custom (kofi, 2026-11-24): a bot uses its owner's house (Kofi's: "bot:poh-owner"), never one of its own.
  // Server custom (kofi, 2026-11-25): bots stay out of every house for now ("stop all bots from using poh"): no house
  // tablet, spell or house teleport for a bot; it uses its tablets and spells instead. BOTS_USE_HOUSE brings it back.
  const BOTS_USE_HOUSE = false;
  const isBot = (player) => player.isPlayerBot?.() === true;
  const pohOwner = (player) => (isBot(player) && BOTS_USE_HOUSE ? player.getAttribute?.("bot:poh-owner") ?? null : null);
  const noHouse = (player) => isBot(player) && !BOTS_USE_HOUSE;
  function houseTeleports(player) {
    const owner = pohOwner(player);
    const request = owner ? { player, ownerName: owner, list: [] } : { player, list: [] };
    emit("construction:house-teleports", request);
    return request.list.map(entry => ({ ...entry, tile: { x: entry.tile[0], y: entry.tile[1], z: entry.tile[2] } }));
  }

  /** The best way to get closer to `goal`, or null when walking is as good. */
  function choose(player, goal) {
    const here = tileOf(player.getLocation());
    const home = atHome(player);
    const far = player.isPlayerBot?.() === true ? distance : walkCost;
    const walk = home ? Infinity : far(here, goal);
    if (walk < MIN_SAVING) return null;
    const held = tablets(player);
    const houseTab = noHouse(player) ? null : held.find(tablet => tablet.house);
    // No tablet: the Teleport to House spell, when it can be cast (kofi, 2026-11-24).
    const houseSpell = !home && !houseTab && !pohOwner(player) && !noHouse(player) ? castable(player, { house: true })[0] ?? null : null;
    let best = null;
    const consider = (option) => {
      const tile = option.tablet?.tile ?? option.spell?.tile ?? option.teleport?.tile ?? null;
      if (tile && strandedOn(tile, goal)) return;
      if (!best || option.cost < best.cost) best = option;
    };
    // Server custom (kofi, 2026-11-25): bots use their own tablets and spells again (2026-11-24 to 25: the house only).
    for (const tablet of held) {
      if (!tablet.house && !inWild(tablet.tile)) consider({ kind: "tablet", tablet, cost: CAST_COST + far(tablet.tile, goal) });
    }
    for (const spell of castable(player)) {
      if (!inWild(spell.tile)) consider({ kind: "spell", spell, cost: CAST_COST + far(spell.tile, goal) });
    }
    if (!noHouse(player) && (home || houseTab || houseSpell)) {
      const reach = (home ? 0 : CAST_COST) + HOUSE_WALK_COST - HOUSE_BONUS;
      for (const teleport of houseTeleports(player)) consider({ kind: "house", houseTab, houseSpell, teleport, cost: reach + far(teleport.tile, goal) });
    }
    if (!best || walk - best.cost < MIN_SAVING) return null;
    return best;
  }

  async function waitFor(job, test, ticks = WAIT_TICKS) {
    for (let tick = 0; tick < ticks; tick++) {
      if (job.stopped()) return false;
      if (test()) return true;
      await job.sleep(1);
    }
    return test();
  }

  async function breakTablet(job, tablet) {
    const { player } = job;
    const item = player.getInventory().getItems()[tablet.slot];
    if (!item || item.getId() !== tablet.itemId) return false;
    const from = tileOf(player.getLocation());
    job.send({ type: "inventory_action", slot: tablet.slot, itemId: tablet.itemId, widgetId: INVENTORY_WIDGET, option: "Break" });
    return waitFor(job, () => tablet.house ? atHome(player) : distance(tileOf(player.getLocation()), from) > 15, tablet.house ? 20 : WAIT_TICKS);
  }

  // The option that walks the player up to a piece without taking them anywhere: it opens the piece's own menu, shut
  // again before Construction's "construction:house-teleport" is used from beside it. The mounted glory and cape are
  // clicked on the destination itself, as a player does.
  const WALK_UP_OPTIONS = { portal: ["enter"], nexus: ["teleport menu"], box: ["teleport menu"], tree: ["travel", "tree"], ring: ["configure", "ring-configure"] };
  const NEAR_FURNITURE = 4;

  /** A bot: one tablet broken, then its owner's house (a guest visit when the house is loaded, else straight). */
  async function guestRoute(job, chosen) {
    const { player } = job;
    const owner = pohOwner(player);
    const tab = chosen.houseTab;
    const item = tab ? player.getInventory().getItems()[tab.slot] : null;
    if (!item || item.getId() !== HOUSE_TABLET_ID) return false;
    const from = tileOf(player.getLocation());
    const request = { player, ownerName: owner, key: chosen.teleport.key, handled: false, refused: null, visited: false };
    emit("construction:guest-teleport", request);
    if (!request.handled) { log("teleport_failed", { player: player.getUsername?.(), key: chosen.teleport.key, refused: request.refused }); return false; }
    player.getInventory().delete(HOUSE_TABLET_ID, 1);
    player.getInventory().refreshItems?.();
    log("teleport_guest", { player: player.getUsername?.(), owner, key: chosen.teleport.key, visited: request.visited });
    return waitFor(job, () => !houseOf(player) && distance(tileOf(player.getLocation()), from) > 15, 30);
  }

  async function useHouseTeleport(job, chosen) {
    const { player } = job;
    if (pohOwner(player)) return guestRoute(job, chosen);
    const before = tileOf(player.getLocation());
    const cameIn = !atHome(player);
    if (cameIn && !(chosen.houseTab ? await breakTablet(job, chosen.houseTab) : await castHome(job, chosen.houseSpell))) return false;
    // The house is built around the player: give it a tick or two, then find the furniture.
    await job.sleep(2);
    const entry = houseTeleports(player).find(value => value.key === chosen.teleport.key);
    let moved = false;
    try { moved = Boolean(entry?.at) && await useFurniture(job, entry); } catch (error) { log("teleport_error", { player: player.getUsername?.(), error: String(error?.stack ?? error) }); }
    if (!moved) log("teleport_failed", { player: player.getUsername?.(), key: chosen.teleport.key, found: Boolean(entry), at: entry?.at ?? null, options: entry?.options ?? null, refused: job.lastHouseRefusal ?? null });
    // Still in the house: back out to where the tablet was broken, so the walk starts where it would have.
    if (!moved && cameIn && houseOf(player)) {
      job.send({ type: "interface_close" });
      emit("construction:exit-house", { player, to: new core.Location(before.x, before.y, before.z), handled: false });
      await waitFor(job, () => !houseOf(player), 6);
    }
    return moved;
  }

  async function useFurniture(job, entry) {
    const { player } = job;
    job.lastHouseRefusal = null;
    const target = { x: entry.at[0], y: entry.at[1], z: entry.at[2] };
    const direct = entry.kind === "glory" || entry.kind === "cape";
    const wanted = direct ? [entry.kind === "cape" ? "teleport" : String(entry.label).toLowerCase()] : WALK_UP_OPTIONS[entry.kind] ?? [];
    const action = (entry.options ?? []).find(option => wanted.includes(String(option).toLowerCase()));
    if (!action) { job.lastHouseRefusal = `no ${wanted.join("/")} option`; return false; }
    // The ring's own menu wants the staff wielded already.
    const swap = entry.staff ? await wieldFairyStaff(job) : null;
    if (swap === false) { job.lastHouseRefusal = "no staff to wield"; return false; }
    const away = () => !houseOf(player) && distance(tileOf(player.getLocation()), entry.tile) <= 10;
    let left = false;
    job.send({ type: "object_option", id: entry.objectId, x: target.x, y: target.y, action });
    if (direct) {
      left = await waitFor(job, away, 25);
    } else {
      const beside = await waitFor(job, () => distance(tileOf(player.getLocation()), target) <= NEAR_FURNITURE && !job.busy(), 25);
      if (beside) {
        await job.sleep(1);
        job.send({ type: "interface_close" });
        await job.sleep(1);
        const request = { player, key: entry.key, handled: false, refused: null };
        emit("construction:house-teleport", request);
        job.lastHouseRefusal = request.refused;
        left = request.handled && await waitFor(job, away);
      } else job.lastHouseRefusal = "didn't reach it";
    }
    if (swap) await wieldBack(job, swap);
    return left;
  }

  const FAIRY_STAFFS = () => [core.ItemIdentifiers?.DRAMEN_STAFF, core.ItemIdentifiers?.LUNAR_STAFF].filter(Number.isInteger);
  const weaponId = (player) => player.getEquipment?.()?.get?.(core.Equipment.WEAPON_SLOT)?.getId?.() ?? -1;
  const slotOf = (player, ids) => player.getInventory().getItems().findIndex(item => item && ids.includes(item.getId()));

  /**
   * The fairy ring wants a dramen (or lunar) staff wielded. Null when one is already wielded (or none is needed),
   * false when there's none to wield, else what was wielded before, to wield back after the trip.
   */
  async function wieldFairyStaff(job) {
    const { player } = job;
    const staffs = FAIRY_STAFFS();
    if (staffs.includes(weaponId(player))) return null;
    const slot = slotOf(player, staffs);
    // None carried: the elite Lumbridge & Draynor diary lets the ring work without one (Construction's list checked).
    if (slot < 0) return null;
    const before = weaponId(player);
    const item = player.getInventory().getItems()[slot];
    job.send({ type: "inventory_action", slot, itemId: item.getId(), widgetId: INVENTORY_WIDGET, option: "Wield" });
    const worn = await waitFor(job, () => staffs.includes(weaponId(player)), 4);
    return worn ? { before } : false;
  }

  async function wieldBack(job, { before }) {
    const { player } = job;
    if (before < 0) return;
    await waitFor(job, () => !job.busy(), 6);
    const slot = slotOf(player, [before]);
    if (slot < 0) return;
    const option = (core.CacheDefinitions?.getItem?.(before)?.inventoryActions ?? []).find(action => /^(wield|wear|equip)$/i.test(String(action ?? ""))) ?? "Wield";
    job.send({ type: "inventory_action", slot, itemId: before, widgetId: INVENTORY_WIDGET, option });
  }

  /** Teleports closer to `goal` when that saves a long walk. True when the player moved. */
  async function before(job, goal) {
    const { player } = job;
    if (!enabled(player) || job.noTeleports || goal?.area || inWild(goal) || inWild(tileOf(player.getLocation()))) return false;
    if (houseOf(player) && !atHome(player)) return false;
    let chosen = null;
    const here = tileOf(player.getLocation());
    try { chosen = choose(player, goal); } catch (error) { log("teleport_error", { player: player.getUsername?.(), error: String(error?.stack ?? error) }); return false; }
    const walk = distance(here, goal);
    if (!chosen) {
      if (walk >= MIN_SAVING) {
        let house = [];
        try { house = houseTeleports(player).map(entry => entry.key); } catch { /* listed for the log only */ }
        log("teleport_skipped", { player: player.getUsername?.(), from: here, goal: { x: goal.x, y: goal.y, z: goal.z }, walk,
          tablets: tablets(player).map(tablet => tablet.name), spells: castable(player).map(spell => spell.name),
          houseSpell: castable(player, { house: true }).length > 0, book: String(player.getSpellbook?.()?.name ?? player.getSpellbook?.() ?? ""), house: house.slice(0, 12) });
      }
      return false;
    }
    log("teleport_chosen", { player: player.getUsername?.(), from: here, goal: { x: goal.x, y: goal.y, z: goal.z }, walk,
      kind: chosen.kind, via: chosen.kind === "tablet" ? chosen.tablet.name : chosen.kind === "spell" ? chosen.spell.name : chosen.teleport.key, cost: chosen.cost });
    const label = chosen.kind === "tablet" ? chosen.tablet.name : chosen.kind === "spell" ? chosen.spell.name : `your house's ${chosen.teleport.label}`;
    // Not said in the chat (kofi, 2026-11-24: too much in the chat box); the panel and the log say it.
    void label;
    const moved = chosen.kind === "tablet" ? await breakTablet(job, chosen.tablet)
      : chosen.kind === "spell" ? await castTeleport(job, chosen.spell) : await useHouseTeleport(job, chosen);
    log("teleport_done", { player: player.getUsername?.(), moved, at: tileOf(player.getLocation()) });
    return moved;
  }

  /**
   * What a bank trip never banks while teleports are on: the house tablet, teleport tablets, a dramen or lunar staff
   * (the house's fairy ring). Kofi's five house tablets went into the bank at Edgeville and the walk back to Catherby
   * was on foot (2026-11-24).
   */
  function keeps(player, id, carried = null) {
    if (!enabled(player) || !Number.isInteger(id) || id < 0) return false;
    if (id === HOUSE_TABLET_ID || FAIRY_STAFFS().includes(id)) return true;
    const name = String(ItemDefinition.forId(id)?.getName?.() ?? "").toLowerCase();
    // The teleport spells' runes and the rune pouch stay too, so the spells can still be cast after a bank trip.
    // Runes only when the run started with them, so crafted or looted runes are still banked.
    if (/^(divine )?rune pouch/.test(name)) return true;
    if (TELEPORT_RUNES.has(name)) return Boolean(carried?.has?.(id));
    return name.endsWith(" teleport") && spellTile(name) !== null;
  }

  /** A Teleport to house tablet carried, or the player at home. */
  function hasHouseRoute(player) {
    if (noHouse(player)) return false;
    if (pohOwner(player)) return enabled(player) && player.getInventory().getAmount(HOUSE_TABLET_ID) > 0;
    return enabled(player) && (atHome(player) || player.getInventory().getAmount(HOUSE_TABLET_ID) > 0
      || castable(player, { house: true }).length > 0);
  }

  /** The best of the house's teleports towards `goal`, as choose() costs it, or null (no tablet, nothing built). */
  function houseRoute(player, goal) {
    if (!hasHouseRoute(player)) return null;
    const reach = (atHome(player) ? 0 : CAST_COST) + HOUSE_WALK_COST - HOUSE_BONUS;
    let best = null;
    for (const teleport of houseTeleports(player)) {
      const cost = reach + distance(teleport.tile, goal);
      if (!best || cost < best.cost) best = { teleport, cost };
    }
    return best;
  }

  /**
   * A bot's straight house trip towards `goal` (the bots' own travel, Slayer's): the best of its owner's house
   * teleports when it saves a long walk and a tablet is in its bag; true once it's on its way.
   */
  function botHouseTrip(player, goal) {
    if (!pohOwner(player) || player.getInventory().getAmount(HOUSE_TABLET_ID) <= 0) return false;
    const here = tileOf(player.getLocation());
    const walk = distance(here, goal);
    const route = houseRoute(player, goal);
    if (!route || walk - route.cost < MIN_SAVING) return false;
    const request = { player, ownerName: pohOwner(player), key: route.teleport.key, handled: false, refused: null, visited: false };
    emit("construction:guest-teleport", request);
    if (!request.handled) return false;
    player.getInventory().delete(HOUSE_TABLET_ID, 1);
    player.getInventory().refreshItems?.();
    log("teleport_guest", { player: player.getUsername?.(), owner: pohOwner(player), key: route.teleport.key, visited: request.visited, via: "bot travel" });
    return true;
  }

  return { before, choose, keeps, enabled, hasHouseRoute, houseRoute, botHouseTrip, wieldFairyStaff, wieldBack, HOUSE_TABLET_ID, ATTRIBUTE };
}

module.exports = { createTeleports, ATTRIBUTE };
