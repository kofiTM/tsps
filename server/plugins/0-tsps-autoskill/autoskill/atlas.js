"use strict";
const { offLimits } = require("./scan");
// The world atlas: everything auto-skill can do, wherever it is in the world, so the window can offer "Lobsters" from
// Lumbridge rather than only what stands about the player (Luka 11-21: "stand in Lumbridge, pick Fish lobster, it checks
// what I need ... shows locations ... picks the closest bank ... runs there").
//
// The index is built once, in the background, after the server starts:
//
//   - NPC spawns (tsps's spawn definitions): monsters, fishing spots, people to pickpocket, Slayer masters, creatures to
//     trap or net -- each asked of the scanner (scan.js worldKeysForSpawn), so a spawn is the same kind of job the
//     survey around a player finds;
//   - the map's objects, read straight out of each region's file in the cache (never loaded into the world, so nothing
//     is held but the index): rocks, trees, stalls, stations and course starts. Registered methods stay in the
//     catalogue even when the map has no usable site for them.
//
// Each kind's tiles are gathered into places: tiles within a few map chunks of each other are one place, named by the
// town nearest it (the scanner's townNear), with how many targets it has. What a player needs for a kind (its level, a
// tool carried or in the bank), whether its places are open to them (members, the Wilderness, a quest or a level on the
// way, from the route planner's own preflight), the bank nearest each place, and the plan a trip there follows -- all
// asked per player, when the window wants them.

const { chebyshev, tileOf, above, direction } = require("./scan");
const { createWild } = require("./wild");

// A camp fits in a small group of adjacent cells, even when targets continue beyond it.
const CELL_SHIFT = 4;
// How much of the cache's map one slice of the build reads before it yields to the game.
const SLICE_MS = 6;
// Preflight the nearest few sites. The driver also validates the route it actually runs.
const ROUTE_CHECKS = 6;
// The bank looked for about a place.
const BANK_RADIUS = 200;
// A place out of town is named from the nearest town this close ("North-east of Rellekka").
const OUT_OF_TOWN = 400;
const UNDERGROUND_Y = 6400;
// The skills a row can be filed under, in the stats tab's order (Combat and Minigames are the window's own).
const SKILLS = ["Combat", "Slayer", "Mining", "Smithing", "Fishing", "Cooking", "Firemaking", "Woodcutting", "Fletching",
  "Crafting", "Runecraft", "Herblore", "Agility", "Thieving", "Hunter", "Farming", "Construction", "Prayer", "Magic",
  "Ranged", "Sailing", "Minigames"];

function hashKey(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  return (hash >>> 1) || 1;
}

/** Tiles gathered into places: cells side by side are one place, at the target nearest its middle. */
function clusterTiles(tiles) {
  const cells = new Map();
  for (const tile of tiles) {
    const key = `${tile.x >> CELL_SHIFT},${tile.y >> CELL_SHIFT},${tile.z}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(tile);
  }
  const seen = new Set();
  const places = [];
  for (const [start] of cells) {
    if (seen.has(start)) continue;
    const [originX, originY] = start.split(",").map(Number);
    const members = [];
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const key = queue.pop();
      members.push(...cells.get(key));
      const [cx, cy, z] = key.split(",").map(Number);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          if (Math.abs(cx + dx - originX) > 1 || Math.abs(cy + dy - originY) > 1) continue;
          const next = `${cx + dx},${cy + dy},${z}`;
          if (cells.has(next) && !seen.has(next)) { seen.add(next); queue.push(next); }
        }
      }
    }
    const mid = { x: members.reduce((sum, t) => sum + t.x, 0) / members.length, y: members.reduce((sum, t) => sum + t.y, 0) / members.length };
    const at = members.reduce((best, tile) => (Math.hypot(tile.x - mid.x, tile.y - mid.y) < Math.hypot(best.x - mid.x, best.y - mid.y) ? tile : best));
    places.push({ ...at, count: members.length });
  }
  return places.sort((a, b) => b.count - a.count);
}

function createAtlas({ core, settings = {}, scanner, maker = null, travel = null, describeBlockers = null, minigames = [], questDone = null, say = () => {} }) {
  const { CacheMaps, readTemplateRegion, NpcSpawnDefinition, Location } = core;
  const index = new Map(); // kind key -> [{ x, y, z, count, name, members, wild }]
  const recipesByPlayer = new WeakMap();
  const contextByPlayer = new WeakMap();
  const npcsOf = new Map(); // fight key -> the NPC ids it covers (a fight's loot preview asks their drop tables)
  const bankSearches = new Map();
  let bankList = []; // every bank on the map: { key, name, label, at }, keyed as the scanner keys them
  const state = { status: "idle", done: 0, total: 0, startedAt: 0, ms: 0 };
  const routeChecks = new WeakMap(); // player -> Map(placeId -> { pending, missing, why })
  const ids = new Map(); // row id -> key
  const idOf = (key) => {
    const id = hashKey(key);
    ids.set(id, key);
    return id;
  };

  const inWilderness = (place) => Boolean(core.Wilderness?.isInLocation?.(new Location(place.x, place.y, place.z)));
  const membersArea = (place) => Boolean(core.WorldDefinition?.isMembersArea?.(place.x, place.y));
  const membersWorld = () => core.WorldDefinition?.isMembersWorld?.() !== false;
  /** A place's name: the town nearest it (above ground for a cave), else where it is on the map. */
  function placeName(place) {
    const under = place.y >= UNDERGROUND_Y;
    const top = { x: place.x, y: under ? place.y - UNDERGROUND_Y : place.y, z: 0 };
    const town = scanner.townNear?.(top);
    if (town) return under ? `${town.name} (underground)` : town.name;
    // Out of town: which way from the nearest one ("South of Sophanem"), as a player would say it.
    const nearest = scanner.townNearest?.(top);
    if (nearest && nearest.tiles <= OUT_OF_TOWN) {
      const way = direction(nearest.town, top);
      return `${capital(way)} of ${nearest.town.name}${under ? " (underground)" : ""}`;
    }
    return under ? `Underground (${place.x}, ${place.y})` : `Out at ${place.x}, ${place.y}`;
  }

  // ---------------------------------------------------------------- the build

  /** Reads the world in slices; answers a promise for when the index is done. */
  function build() {
    if (state.status === "building" || state.status === "ready") return state.promise;
    state.status = "building";
    state.startedAt = Date.now();
    state.promise = buildIndex().catch((error) => {
      state.status = "failed";
      throw error;
    });
    return state.promise;
  }

  async function buildIndex() {
    await new Promise(setImmediate);
    const tiles = new Map((scanner.worldKeys?.() ?? []).map((key) => [key, []]));
    const add = (key, x, y, z, target = null, name = null) => {
      if (!tiles.has(key)) tiles.set(key, []);
      tiles.get(key).push({ x, y, z, ...(target && { target }), ...(name && { name }) });
    };
    const spawnKeys = new Map();
    const bankTiles = [];
    for (const spawn of NpcSpawnDefinition?.all?.() ?? []) {
      const id = spawn.getId();
      if (!spawnKeys.has(id)) spawnKeys.set(id, scanner.worldKeysForSpawn(id));
      const at = spawn.getPosition();
      for (const key of spawnKeys.get(id)) {
        add(key, at.getX(), at.getY(), at.getZ());
        if (key.startsWith("fight:")) (npcsOf.get(key) ?? npcsOf.set(key, new Set()).get(key)).add(id);
      }
      if (scanner.isBanker?.(id)) bankTiles.push({ kind: "banker", npcId: id, x: at.getX(), y: at.getY(), z: at.getZ() });
    }
    for (const { key, x, y, z, name } of scanner.worldSites?.() ?? []) add(key, x, y, z, null, name);
    const bankIds = scanner.bankObjectIds?.() ?? new Set();
    const regions = CacheMaps?.getRegionIds?.() ?? [];
    if (regions.length && !readTemplateRegion) throw new Error("The world catalogue needs the server's map reader.");
    state.total = regions.length;
    const objectKeys = new Map();
    let next = 0;
    while (next < regions.length) {
      const until = performance.now() + SLICE_MS;
      while (next < regions.length && performance.now() < until) {
        const regionId = regions[next++];
        let region;
        try { region = readTemplateRegion(regionId); } catch { continue; }
        if (!region) continue;
        const baseX = (regionId >> 8) << 6;
        const baseY = (regionId & 0xff) << 6;
        for (const chunk of region.chunks) {
          for (const object of chunk) {
            const { id, localX, localY, plane, face } = object;
            // Use the same playable plane as RegionManager, including the bridge at the Gnome log.
            const z = plane - Number(Boolean(region.settings[(1 << 12) | (localX << 6) | localY] & 2));
            if (z < 0) continue;
            if (!objectKeys.has(id)) objectKeys.set(id, {
              gather: scanner.worldKeysForObject(id), make: maker?.worldKeysForObject?.(id) ?? [],
              course: scanner.isCourseStart?.(id), bank: bankIds.has(id),
            });
            const keys = objectKeys.get(id);
            const x = baseX + localX, y = baseY + localY;
            if (keys.course) {
              for (const site of scanner.courseSites(id, { x, y, z })) add(site.key, site.x, site.y, site.z, null, site.name);
            }
            if (keys.bank && (object.type === 10 || object.type === 11)) bankTiles.push({ kind: "booth", id, x, y, z });
            for (const key of keys.gather) add(key, x, y, z);
            if (!keys.make.length) continue;
            const definition = core.ObjectDefinition?.forId?.(id);
            const width = definition?.getSizeX?.() ?? 1;
            const height = definition?.getSizeY?.() ?? 1;
            const target = { id, x, y, z, sizeX: face & 1 ? height : width, sizeY: face & 1 ? width : height };
            for (const key of keys.make) add(key, x, y, z, target, key.startsWith("altar:") ? `${key.slice(6)} altar` : null);
          }
        }
      }
      state.done = next;
      if (next < regions.length) await new Promise(setImmediate);
    }
    for (const [key, list] of tiles) {
      index.set(key, clusterTiles(list).map((place, at) => ({ ...place, id: `${key}@${at}`, name: place.name ?? placeName(place),
        members: membersArea(place), wild: inWilderness(place) })));
    }
    bankList = groupBanks(bankTiles, scanner.BANK_GROUP_TILES ?? 12).map((bank) => {
      const name = scanner.bankInfo?.(bank)?.name ?? bankName(bank.at);
      return { ...bank, name, label: name, members: membersArea(bank.at), wild: inWilderness(bank.at) };
    });
    state.status = "ready";
    state.ms = Date.now() - state.startedAt;
    say(`atlas: ${index.size} kinds of job in ${[...index.values()].reduce((sum, places) => sum + places.length, 0)} places, from ${regions.length} map regions, in ${Math.round(state.ms / 100) / 10}s`);
    return index;
  }

  /** A bank's name: the town it's in, as the scanner names banks. */
  function bankName(at) {
    const under = at.y >= UNDERGROUND_Y;
    const top = under ? { x: at.x, y: at.y - UNDERGROUND_Y, z: 0 } : at;
    const town = scanner.townNear?.(top);
    if (town) return `${town.name} bank${under ? " underground" : at.z > 0 ? " upstairs" : ""}`;
    const nearest = scanner.townNearest?.(top);
    return nearest && nearest.tiles <= OUT_OF_TOWN ? `Bank ${direction(nearest.town, top)} of ${nearest.town.name}` : "Bank";
  }
  /** Banks nearest a tile (the underground reckoned from above, another floor counted as a long way). */
  function banksNear(at, max = 1, radius = BANK_RADIUS) {
    const key = `${at.x},${at.y},${at.z}:${max}:${radius}`;
    if (bankSearches.has(key)) return bankSearches.get(key);
    const banks = bankList.filter((bank) => (membersWorld() || !bank.members) && (settings.wildernessSkilling || !bank.wild))
      .map((bank) => ({ ...bank, tiles: distance(at, bank.at) })).filter((bank) => bank.tiles <= radius)
      .sort((a, b) => a.tiles - b.tiles).slice(0, max);
    if (state.status === "ready") {
      if (bankSearches.size >= 4096) bankSearches.clear();
      bankSearches.set(key, banks);
    }
    return banks;
  }

  function bankOptions(player, place) {
    const from = place.bankAt ?? place;
    return banksNear(from, Infinity, Infinity).map((bank) => ({ ...bank, locked: scanner.bankInfo?.(bank, player, from)?.reason ?? null }));
  }

  // ---------------------------------------------------------------- the catalog

  const distance = (from, to) => chebyshev(above(from), above(to)) + Math.abs(from.z - to.z) * 15
    + ((from.y >= UNDERGROUND_Y) !== (to.y >= UNDERGROUND_Y) ? 15 : 0);
  const skillLevel = (player, skill) => {
    const enumSkill = core.Skill?.[skill === "Runecraft" ? "RUNECRAFTING" : String(skill).toUpperCase()];
    return enumSkill != null ? player.getSkillManager().getMaxLevel(enumSkill) : 1;
  };
  const combatLevel = (player) => player.getSkillManager?.().getCombatLevel?.() ?? 3;
  const icon = (kind) => (kind?.produces ?? []).find(Number.isInteger) ?? -1;

  /** A kind's level the player must have: the skill's for skilling, Slayer's for a Slayer monster, none for a fight. */
  function requirementOf(key, kind) {
    if (kind?.fight) {
      const slayer = Number(key.split(":")[2]) || 0;
      return slayer > 1 ? { skill: "Slayer", level: slayer } : null;
    }
    return kind?.level > 1 ? { skill: kind.skill, level: kind.level } : null;
  }

  /**
   * A row's name as a player asks for it: fishing by its fish ("Lobster", "Swordfish and tuna") rather than its spot,
   * everything else as the scanner names it.
   */
  function labelOf(key, kind) {
    if (!key.startsWith("fish:")) return kind.label;
    const fish = [...new Set((kind.produces ?? []).map((id) => name(id)).filter((each) => /^Raw /.test(each))
      .map((each) => each.slice(4)))];
    if (!fish.length) return kind.label.replace(/ \(.*\)$/, "");
    const list = fish.length > 2 ? `${fish.slice(0, -1).join(", ")} and ${fish.at(-1)}` : fish.join(" and ");
    return capital(list);
  }

  /** Every row the window lists for the player: the world's jobs by skill, what their bank makes, and the minigames. */
  function catalog(player) {
    const rows = [];
    const here = tileOf(player.getLocation());
    const owned = maker?.owned?.(player);
    const task = scanner.slayerTask?.(player);
    const contextual = new Map((scanner.contextMethods?.(player) ?? []).map((method) => [method.key, method]));
    contextByPlayer.set(player, contextual);
    for (const [key, places] of index) {
      const kind = scanner.kindOf(player, key);
      if (!kind) continue;
      const requirement = requirementOf(key, kind);
      const skill = SKILLS.includes(kind.skill) ? kind.skill : "Combat";
      const short = requirement && skillLevel(player, requirement.skill) < requirement.level ? `Needs ${requirement.skill} ${requirement.level}` : null;
      const locked = allSitesLocked(places, player) || (!places.length ? "No usable location in this world" : null);
      const missing = !short && !locked ? needs(player, key, kind, owned).lines.find((line) => line.state === "missing") : null;
      rows.push({
        id: idOf(key), key, skill, label: labelOf(key, kind), level: kind.fight ? kind.fight.combat : kind.level ?? 1,
        fight: Boolean(kind.fight), icon: icon(kind), places: places.length, tiles: nearestDistance(here, places, player),
        task: Boolean(task && kind.fight && places.some((place) => [...(npcsOf.get(key) ?? [])]
          .some((id) => scanner.onTaskId?.(player, id, new Location(place.x, place.y, place.z), true)))),
        minigame: key === "mlm:veins",
        locked: short ?? locked ?? missing?.text ?? null, family: kind.travelOnly ? "travel" : "gather",
        detail: kind.travelOnly ? "Manual activity · go there" : undefined,
      });
    }
    // Two spots giving the same fish say how they're fished ("Anchovies and shrimps (small net)").
    const named = new Map();
    for (const row of rows) if (row.key.startsWith("fish:")) (named.get(row.label) ?? named.set(row.label, []).get(row.label)).push(row);
    for (const same of named.values()) {
      if (same.length < 2) continue;
      for (const row of same) {
        const method = String(scanner.kindOf(player, row.key)?.label ?? "").replace(/ spot.*$/, "").toLowerCase();
        if (method) row.label = `${row.label} (${method})`;
      }
    }
    if (scanner.slayerTask) rows.push({
      id: idOf("slayer:task"), key: "slayer:task", skill: "Slayer", label: task ? `Slayer task: ${task.name}` : "Slayer task",
      level: 1, icon: -1, places: 0, locked: task ? null : "Get a task from a Slayer master", family: "gather",
      detail: task ? `${task.count} left` : "No task",
    });
    for (const method of contextual.values()) {
      const { key, at, where } = method;
      const kind = scanner.kindOf(player, key);
      if (!kind) continue;
      const missing = needs(player, key, kind, owned).lines.find((line) => line.state === "missing");
      rows.push({ id: idOf(key), key, skill: kind.skill, label: kind.label, level: kind.level ?? 1, icon: icon(kind),
        family: "gather", tiles: at ? distance(here, at) : 0, places: at ? 1 : 0, local: !at, where, locked: method.reason ?? missing?.text ?? null });
    }
    const recipes = new Map((maker?.worldRecipes?.(player, (key) => index.get(key) ?? []) ?? []).map((recipe) => [recipe.key, recipe]));
    recipesByPlayer.set(player, recipes);
    const siteSummary = new Map();
    for (const recipe of recipes.values()) {
      const locationKey = recipe.siteKey ?? recipe.at?.name ?? "inventory";
      if (!siteSummary.has(locationKey)) {
        const sites = sitesFor(player, recipe.key, recipe, here);
        siteSummary.set(locationKey, { count: sites.length, nearest: nearestDistance(here, sites, player), locked: allSitesLocked(sites, player) });
      }
      const { count, nearest, locked } = siteSummary.get(locationKey);
      rows.push({ id: idOf(recipe.key), key: recipe.key, skill: recipe.skill, label: recipe.label, level: recipe.level,
        icon: recipe.icon, places: count, tiles: nearest, family: "make",
        locked: recipe.reason ?? locked, detail: recipe.count > 0 ? `${recipe.count} with your supplies` : "Supplies needed" });
    }
    for (const game of minigames) {
      const short = game.level > 1 && skillLevel(player, game.skill === "Minigames" ? "Combat" : game.skill) < game.level &&
        !(game.skill === "Combat" && combatLevel(player) >= game.level) ? `Needs ${game.skill} ${game.level}`
        : game.quest && questDone && !questDone(player, game.quest) ? `Needs the quest ${game.quest}` : null;
      rows.push({ id: idOf(`minigame:${game.key}`), key: `minigame:${game.key}`, skill: game.skill, minigame: true, label: game.name,
        level: game.level ?? 1, icon: game.icon ?? -1, places: 1, family: game.start ? "gather" : "travel",
        locked: short ?? (!membersWorld() && game.members !== false ? "Members only" : null),
        detail: game.start ? "minigame" : "minigame · go there" });
    }
    return rows;
  }

  // ---------------------------------------------------------------- what the player needs

  const has = (player, id) => player.getInventory().contains(id) || Boolean(player.getEquipment?.()?.contains?.(id));
  const inBank = (player, id) => (maker?.bankCount?.(player, id) ?? 0) > 0;
  let shopsByItem = null;
  /** The shops that sell an item, by name (shops.json has no places, so the player is told where, not walked). */
  function shopsSelling(id) {
    if (!shopsByItem) {
      shopsByItem = new Map();
      try {
        for (const shop of require(require("node:path").resolve("data/definitions/shops.json"))) {
          for (const stock of shop.originalStock ?? []) {
            if (!shopsByItem.has(stock.id)) shopsByItem.set(stock.id, []);
            if (!shop.generalStore) shopsByItem.get(stock.id).push(shop.name);
          }
        }
      } catch { /* none known */ }
    }
    return shopsByItem.get(id) ?? [];
  }

  /**
   * What a kind asks of the player: its level, and each tool -- carried, in the bank (the trip takes it out), or
   * missing (with the shops that sell one). `ready` is whether the trip can go.
   */
  function needs(player, key, kind = scanner.kindOf(player, key), owned = maker?.owned?.(player)) {
    const recipe = recipesByPlayer.get(player)?.get(key);
    if (recipe) {
      const have = skillLevel(player, recipe.skill);
      const lines = [{ text: `${recipe.skill} ${recipe.level}`, state: have >= recipe.level ? "met" : "missing", detail: `you: ${have}` }];
      if (recipe.reason && recipe.reason !== `Needs ${lines[0].text}`) lines.push({ text: recipe.reason, state: "missing", detail: "" });
      if (recipe.count > 0) lines.push({ text: "Supplies", state: "met", detail: `${recipe.count} available` });
      return { lines, withdraw: [], ready: !recipe.reason };
    }
    const lines = [];
    const requirement = kind ? requirementOf(key, kind) : null;
    if (requirement) {
      const have = skillLevel(player, requirement.skill);
      lines.push({ text: `${requirement.skill} ${requirement.level}`, state: have >= requirement.level ? "met" : "missing", detail: `you: ${have}` });
    }
    const withdraw = [];
    const tools = scanner.toolNeeds?.(key) ?? [];
    for (const need of tools) {
      const usable = need.items.filter((item) => !item.skill || skillLevel(player, item.skill) >= item.level);
      const carried = usable.find((item) => has(player, item.id));
      if (carried) { lines.push({ text: name(carried.id), state: "met", detail: "carried" }); continue; }
      const banked = usable.find((item) => owned ? owned(item.id) > 0 : inBank(player, item.id));
      if (banked) {
        const bankAmount = need.consumed ? Math.min(1000, maker?.bankCount?.(player, banked.id) ?? 0) : 1;
        if (bankAmount > 0) {
          lines.push({ text: name(banked.id), state: "met", detail: "in the bank, taken on the way" });
          withdraw.push([banked.id, bankAmount]);
          continue;
        }
      }
      const shops = shopsSelling(need.items[need.items.length - 1]?.id ?? need.items[0]?.id);
      // `tool`: what would do, for buying one at the Grand Exchange (fullauto.js).
      lines.push({ text: `Needs ${need.label}`, state: "missing", detail: shops.length ? `buy one: ${shops.slice(0, 2).join(", ")}` : "you have none",
        tool: { ...need, usable } });
    }
    // Patch state is surveyed at the destination. A planned bank withdrawal satisfies the corresponding tool check.
    const reason = scanner.localSurvey?.(key) ? null : kind?.unavailable?.(player);
    const toolReason = tools.length && (/^(mine|mlm|star|chop|fish|track):/.test(key)
      || (/^trap:/.test(key) && !/^trap:monkey:/.test(key))) && /^Needs /i.test(reason ?? "");
    if (reason && !toolReason && reason !== (requirement && `Needs ${requirement.skill} ${requirement.level}`)) {
      lines.push({ text: reason, state: "missing", detail: "" });
    }
    return { lines, withdraw, ready: lines.every((line) => line.state === "met") };
  }
  const name = (id) => core.ItemDefinition.forId(id)?.getName?.() ?? `item ${id}`;
  const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

  // ---------------------------------------------------------------- places

  // (For a bot the Wilderness is open to, a Wilderness place is not closed: wild.js `bot`. With no player given, and
  // for a person, the answer is the one it always was.)
  const wildBots = createWild({ core, settings });
  const siteLock = (place, player = null) => !membersWorld() && place.members ? "Members only"
    : place.wild && !settings.wildernessSkilling && !wildBots.bot(player) ? "Wilderness activities disabled" : null;
  const allSitesLocked = (places, player = null) => places.length && places.every((place) => siteLock(place, player)) ? siteLock(places[0], player) : null;
  const nearestDistance = (here, places, player = null) => {
    const open = places.filter((place) => !siteLock(place, player));
    return (open.length ? open : places).reduce((nearest, place) => Math.min(nearest, distance(here, place)), Infinity);
  };
  function sitesFor(player, key, recipe = recipesByPlayer.get(player)?.get(key), here = tileOf(player.getLocation())) {
    if (recipe) {
      if (recipe.siteKey) return index.get(recipe.siteKey) ?? [];
      const at = recipe.at ?? here;
      return [{ ...at, id: key, name: at.name ?? "In your inventory", count: 1, members: Boolean(recipe.at && membersArea(at)),
        wild: Boolean(recipe.at && inWilderness(at)), atBank: !recipe.at }];
    }
    const method = contextByPlayer.get(player)?.get(key);
    if (method?.at) return [{ ...method.at, id: `${key}:${method.at.x},${method.at.y}`, name: method.where ?? placeName(method.at), count: 1,
      members: membersArea(method.at), wild: inWilderness(method.at) }];
    const game = key.startsWith("minigame:") ? minigames.find((each) => `minigame:${each.key}` === key) : null;
    return game ? [{ id: key, x: game.at[0], y: game.at[1], z: game.at[2] ?? 0, count: 1, name: game.where ?? game.name, members: game.members !== false }]
      : index.get(key) ?? [];
  }

  /** A kind's places for the player, nearest first: the bank nearest each, and whatever closes it to them. */
  function places(player, key) {
    const here = tileOf(player.getLocation());
    // Server custom (kofi, 2026-11-24): nothing inside the Cooking Guild (make.js offLimits).
    const list = sitesFor(player, key).filter((place) => !offLimits(place));
    const checks = routeChecks.get(player);
    return list.map((place) => {
      // As the crow flies with a cave reckoned from the land above it, another floor or the way in or out of the ground
      // counted as a stair's worth (Edgeville's dungeon giants are near Edgeville, not 6,000 tiles off).
      const tiles = distance(here, place);
      const bankAt = scanner.bankOrigin?.(player, place).surface ?? place;
      const check = checks?.get(place.id);
      const locked = siteLock(place, player) ?? check?.why ?? null;
      return { ...place, tiles, bankAt, locked, checking: Boolean(check?.pending) };
    }).sort((a, b) => Number(Boolean(a.locked)) - Number(Boolean(b.locked)) || a.tiles - b.tiles);
  }

  /**
   * The route planner's preflight for a kind's nearest places (travel.js), one at a time; `done` is called as each
   * answer comes in so the window can draw it. A way that needs something (a quest, a level, an item) closes the place.
   */
  function checkRoutes(player, key, done = () => {}) {
    if (!travel?.preflight) return;
    let checks = routeChecks.get(player);
    if (!checks) routeChecks.set(player, (checks = new Map()));
    const here = tileOf(player.getLocation());
    const queue = places(player, key).filter((place) => !place.atBank && !siteLock(place, player)).slice(0, ROUTE_CHECKS)
      .filter((place) => checks.get(place.id)?.from !== `${here.x},${here.y},${here.z}`);
    if (!queue.length) return;
    const from = `${here.x},${here.y},${here.z}`;
    queue.forEach((place) => checks.set(place.id, { pending: true, from }));
    const ctx = { player, stopped: () => !player.isRegistered?.(), busy: () => false, send: () => {}, sleep: () => Promise.resolve() };
    (async () => {
      for (const place of queue) {
        try {
          const result = await travel.preflight(ctx, place, { reach: place.target ? Math.max(place.target.sizeX, place.target.sizeY) : 3 });
          const why = !result?.legs && result?.missing?.length ? describeBlockers?.(result.missing) ?? "the way there is closed to you" : null;
          if (checks.get(place.id)?.from === from) checks.set(place.id, { pending: false, from, why: why ? capital(why) : null });
        } catch {
          if (checks.get(place.id)?.from === from) checks.set(place.id, { pending: false, from, why: null });
        }
        done(place);
      }
    })();
  }

  // ---------------------------------------------------------------- the plan

  /**
   * The trip a choice makes: the bank on the way when anything must be banked or taken out (what isn't needed goes in:
   * logs, bones, whatever was forgotten), then the walk to the place, then the run with its bank. Steps are the window's
   * words for it; `trip` is driver.js's.
   */
  function tripFor(player, { key, place, bank, plan, food = null, useChosenBank = false }) {
    const destination = { x: place.x, y: place.y, z: place.z, name: place.name };
    if (plan.family === "travel") {
      return { steps: [`walk to ${place.name}`], trip: { place: destination, plan } };
    }
    const need = needs(player, key);
    const steps = [];
    // The food picked for a fight is kept as well: carried, it's what the fight eats, never something to bank first.
    // Server custom (kofi, 2026-11-26): a player's trip keeps only the tools and bait this job uses; another job's go in
    // the bank with the rest ("changing from fishing to agility left my rod and worms in my inventory"). Every tool was
    // kept before, whatever the job. Bots' trips, and jobs whose kit isn't known here, keep them all as before.
    const clearTools = player.isPlayerBot?.() !== true && /^(mine|mlm|star|chop|fish|run|steal|pick|fight):/.test(key);
    const ownTools = clearTools ? (scanner.toolNeeds?.(key) ?? []).flatMap((each) => each.items.map((item) => item.id)) : [...(scanner.toolIds ?? [])];
    const keep = new Set([...need.withdraw.map(([id]) => id), ...ownTools, ...(food?.ids ?? []),
      ...(plan.keepItems ?? []).map(([id]) => id)]);
    const carried = player.getInventory().getItems().filter((item) => item && item.getAmount() > 0);
    const coins = core.ItemIdentifiers?.COINS;
    if (scanner.keepSupplies?.(key)) for (const item of carried) keep.add(item.getId());
    const junk = carried.filter((item) => !keep.has(item.getId()) && item.getId() !== coins);
    const withdraw = [...need.withdraw, ...(food?.withdraw ?? [])];
    if (Number.isInteger(coins)) keep.add(coins);
    const here = tileOf(player.getLocation());
    // The bank on the way: the least walked from here, to it, and on to the place (Lumbridge to Karamja banks at
    // Draynor, not Al Kharid behind its toll gate), among the few nearest the player.
    // The scanner's banks about the player are the ones its bank runs have always used, so they're known to be reachable.
    const onTheWay = () => (scanner.banks?.(player, here, { radius: BANK_RADIUS, max: 6 }) ?? []).filter((bank) => !bank.locked)
      .map((each) => ({ each, walk: each.distance + chebyshev(above(each.at), above(place)) }))
      .sort((a, b) => a.walk - b.walk)[0]?.each ?? null;
    // Server custom (kofi, 2026-11-26): a player's trip banks at the place's own bank (Catherby's, for Catherby's lobsters)
    // unless a bank stands close to where they are now. "On the way" is reckoned as the crow flies, so from Musa Point
    // it chose the Crafting Guild's bank across the sea, then Falador's, and walked to Catherby from there (Kofi: "why
    // didn't it just tele to Catherby?"). Bots' trips are as before.
    const BANK_HERE_TILES = 40;
    const BANK_AT_PLACE_TILES = 80;
    const atPlace = player.isPlayerBot?.() !== true && bank && !bank.locked && bank.at
      && chebyshev(above(bank.at), above(place)) <= BANK_AT_PLACE_TILES ? bank : null;
    const bankHere = () => (scanner.banks?.(player, here, { radius: BANK_HERE_TILES, max: 3 }) ?? []).some((each) => !each.locked && each.distance <= BANK_HERE_TILES);
    const prepBank = junk.length || withdraw.length
      ? (useChosenBank ? bank : atPlace && !bankHere() ? atPlace : onTheWay() ?? bank) : null;
    // The window joins these into one line ("Bank at Lumbridge, take out a lobster pot, walk 212 tiles to Musa Point,
    // fish"), so each is short and lower case after the first.
    if (prepBank) {
      steps.push(`bank at ${prepBank.label.replace(/ \(.*\)$/, "").replace(/ bank$/, "")}`);
      if (junk.length) steps.push(`deposit ${summary(junk)}`);
      if (withdraw.length) steps.push(`take out ${withdraw.map(([id, amount]) => (amount > 1 ? `${amount} x ${name(id).toLowerCase()}` : name(id).toLowerCase())).join(", ")}`);
    }
    steps.push(`walk ${place.tiles} tiles to ${place.name}`);
    // The bank it uses when full is the window's own Bank row, so the line ends with what it does there.
    steps.push(plan.doing ?? "start");
    return { steps, ready: need.ready, trip: { prepBank, keep: [...keep], withdraw, deposit: junk.length > 0, place: destination, plan, clearTools } };
  }
  const summary = (items) => {
    const counts = new Map();
    for (const item of items) counts.set(item.getId(), (counts.get(item.getId()) ?? 0) + item.getAmount());
    const parts = [...counts].slice(0, 3).map(([id, amount]) => `${amount > 1 ? `${amount} x ` : ""}${name(id).toLowerCase()}`);
    return parts.join(", ") + (counts.size > 3 ? `, and ${counts.size - 3} more` : "");
  };

  return { build, catalog, needs, places, checkRoutes, tripFor, kindOf: (player, key) => scanner.kindOf(player, key), keyOf: (id) => ids.get(id) ?? null, idOf, status: () => ({ ...state }),
    ready: () => state.status === "ready", kinds: () => index.size, keys: () => [...index.keys()], placesOf: (key) => index.get(key) ?? [], banksNear, bankOptions, combatKit: scanner.combatKit,
    bankCount: () => bankList.length, npcIdsOf: (key) => [...(npcsOf.get(key) ?? [])], SKILLS };
}

/**
 * Bank tiles grouped as the scanner groups them (scan.js banks()): from a fixed order, a tile within `tiles` of a group's
 * first tile joins it, and the group's key is that first tile's, so the key a trip carries is the one the run finds there.
 */
function groupBanks(places, tiles = 12) {
  const order = (a, b) => a.z - b.z || a.x - b.x || a.y - b.y;
  const clusters = [];
  for (const place of [...places].sort(order)) {
    const cluster = clusters.find((each) => each.seed.z === place.z && chebyshev(each.seed, place) <= tiles);
    if (cluster) cluster.places.push(place);
    else clusters.push({ seed: place, places: [place] });
  }
  return clusters.map(({ seed, places: members }) => {
    const booths = members.filter((place) => place.kind === "booth");
    const anchor = (booths.length ? booths : members)[0];
    return { key: `bank:${seed.x},${seed.y},${seed.z}`, at: { x: anchor.x, y: anchor.y, z: anchor.z },
      booths, bankers: members.filter((place) => place.kind === "banker") };
  });
}

module.exports = { createAtlas, clusterTiles, groupBanks, hashKey, SKILLS };
