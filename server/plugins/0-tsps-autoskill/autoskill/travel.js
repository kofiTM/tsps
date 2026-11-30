"use strict";
// Walking a player somewhere with their own clicks, through doors and up and down stairs: to a bank and back.
// The route is planned by tsps's agent travel planner (plugins/agent/mcp/TravelRoutes.AgentMcp.js: the map's
// collision on every floor, joined by the live game's doors, stairs, ladders and shortcuts from
// plugins/agent/data/transports.json, with their requirements checked). It's walked as tsps's travel_to walks it:
// a walk click every 30 tiles along the path, and each door or staircase clicked from where it's used, then waited
// out until the player is through. Plans are cached per start tile and goal, as the same trips repeat.
const path = require("node:path");
const { createTransportActions } = require("./transport-actions");
const { createTeleports } = require("./teleports");

const agentFile = (...parts) => require(path.join(__dirname, "..", "..", "agent", ...parts));
// Path tiles walked per click: well inside the route finder's window.
const WALK_STEP = 30;
const WALK_TICKS = 40;
const CLICK_RADIUS = 10;
// A shut trapdoor opened on the way down is waited on this long (walking to it, and its swap to the open one).
const OPEN_TICKS = 20;
// Options a loc offers instead once it's been paid for good: Port Phasmatys' energy barriers ("Pay-toll(2-Ecto)" before
// Ghosts Ahoy, only "Pass" after it).
const OPTIONS_AFTER = { "pay-toll(2-ecto)": "pass" };
// A toll gate's own option (Al Kharid's, before Prince Ali Rescue: "Pay-toll(10gp)"). Its Open starts a guard's toll
// talk a walk can't hold, so the toll is paid with this, as tsps's bots do (DoorOpening.PlayerBots).
const TOLL_OPTION = /^pay-toll\((\d+)gp\)$/i;
const COINS = 995;
// The route catalogue records the free-passage variants of the two Al Kharid gate leaves.
const TOLL_GATE_BASE_IDS = new Map([[44050, 44598], [44051, 44599]]);
const TRAVEL_UNLOCKS = {
  CANOE_AXE: { event: "canoes:stored-axe", fields: { stored: false }, answer: "stored" },
  KARAMJA_ELITE: { event: "diary:is-complete", fields: { diary: "karamja", tier: "elite", complete: false }, answer: "complete" },
};
// A failed connection is routed around for the rest of the walk.
const MAX_AVOIDED = 4;
const BASE_ROUTE_ATTEMPTS = 3;
// Many travel menus share the same click and offer several independent routes.
const transportKey = (transport) => {
  const at = transport.from ?? (transport.object ? [transport.object.x, transport.object.y, transport.object.z] : []);
  return `${at.join(",")}>${transport.to?.join(",") ?? ""}:${transport.menu ?? transport.type ?? ""}`;
};
const ARRIVE_REACH = 2;
// Bounds the planner's work (it can expand 600k nodes); a bank near a run is never that far.
const MAX_EXPANSIONS = 200000;
// A walk to anywhere (the bank orb's Go to): the planner's own bound.
const FAR_EXPANSIONS = 600000;
// A failed map-walk plan can make a shorter diagnostic search with requirements relaxed.
const DIAGNOSE_EXPANSIONS = 300000;
// During diagnosis, prefer walking around an optional shortcut over naming its requirement.
const UNMET_REQUIREMENT_COST = 128;
const PLAN_CACHE_SIZE = 64;
// A search that finds nothing costs the whole budget -- about 2.5s of blocked server tick
// at FAR_EXPANSIONS, measured on the test world. Failures are remembered as well as successes, so one hopeless goal
// is paid for once rather than on every attempt; for this long only, since gear, quests and unlocks open routes that
// were shut (what the player buys or unlocks is theirs within the minute).
const FAILED_PLAN_MS = 60000;
// How long a region that wasn't loaded yet is treated as blocked before it is asked for
// again. One search stays fast; a map that lands a moment later is seen on the next attempt.
const MISSING_REGION_MS = 10000;
const FLOOR_EXIT_RANGE = 24;
const FLOOR_EXIT_EXPANSIONS = 2_400;
// Collision flags (the planner's own): a wall on a tile's side, and a tile nothing stands on.
const WALL = { north: 0x2, east: 0x8, south: 0x20, west: 0x80 };
const WALL_FACES = [[-1, 0], [0, 1], [1, 0], [0, -1]];
const BLOCKED = 0x100 | 0x200000 | 0x40000;

const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const tileOf = (location) => ({ x: location.getX(), y: location.getY(), z: location.getZ() });
const asTile = ([x, y, z]) => ({ x, y, z });
const sameTile = (a, b) => a.z === b.z && a.x === b.x && a.y === b.y;
const areaOf = (player) => player.getPrivateArea?.() ?? null;
const inExpectedArea = (player, tile) => !Object.hasOwn(tile, "area") || areaOf(player) === tile.area;
const optionLabel = (text) => text.replace(/<[^>]*>/g, "").trim().replace(/\.$/, "").toLowerCase();
const destinationLabel = (transport) => /^\d+:\s*(.+)$/.exec(transport.info ?? "")?.[1];

function destinationOption(options, destination) {
  if (!destination) return -1;
  const label = optionLabel(destination);
  const matches = options.filter((option) => option && optionLabel(option) === label);
  return matches.length === 1 ? options.indexOf(matches[0]) : -1;
}

/**
 * Server custom (kofi, 2026-11-25, watchdog): transports the walker can never ride, left out of every plan. Canoes open
 * the canoe interface; Elkoy's "Follow" opens a dialogue (no handler); the broken raft's Jump-to (17069) isn't built
 * (only the grapple, 17068). Draynor Manor's front doors (134/135) never open from inside ("The doors won't open"), and
 * a bot goes in through them only when its goal is inside the manor or its basement (bots took them as a shortcut,
 * then couldn't get out).
 */
const MANOR_BOXES = [{ minX: 3097, maxX: 3127, minY: 3354, maxY: 3374 }, { minX: 3088, maxX: 3120, minY: 9738, maxY: 9770 }];
function unrideable(transport, bot, goal) {
  if (transport?.type === "canoes") return true;
  const menu = String(transport?.menu ?? "");
  if (transport?.id === 17069 && /^jump-to /i.test(menu)) return true;
  if (/^follow elkoy$/i.test(menu)) return true;
  // Server custom (kofi, 2026-11-26, watchdog): the Castle Wars recruiters at the Grand Exchange and the Castle Wars portal
  // are joins to a minigame, not rides: a bot heading south-west clicked the recruiter and was "blocked" (14 times a day;
  // Kofi: "why are they trying to castle wars?"). Bots never take them.
  if (bot && /^(join castle wars|enter castle wars)/i.test(menu)) return true;
  if ((transport?.id === 134 || transport?.id === 135) && Array.isArray(transport.from) && Array.isArray(transport.to)) {
    if (transport.to[1] < transport.from[1]) return true;
    const inside = goal && MANOR_BOXES.some((box) => goal.x >= box.minX && goal.x <= box.maxX && goal.y >= box.minY && goal.y <= box.maxY);
    if (bot && !inside) return true;
  }
  return false;
}

function createTravel({ core, emit, transportTable }) {
  // Watchdog (2026-11-26): the Ferries plugin's routes, to find the one that lands by a transport's far end.
  let ferryRoutes = null;
  function ferryRouteTo(to) {
    if (!ferryRoutes) {
      try {
        ferryRoutes = Object.entries(require("../../world/data/ferries.json").routes ?? {}).filter(([, route]) => Array.isArray(route.to));
      } catch {
        ferryRoutes = [];
      }
    }
    return ferryRoutes.map(([name, route]) => [name, Math.max(Math.abs(route.to[0] - to.x), Math.abs(route.to[1] - to.y))])
      .filter(([, distance]) => distance <= 8).sort((a, b) => a[1] - b[1])[0]?.[0] ?? null;
  }
  const { RegionManager, MapObjects, ObjectDefinition, World, Location, Skill, CombatRange, Wilderness } = core;
  const actions = createTransportActions({ core, emit });
  // Server custom (kofi, 2026-11-24): what a toll gate really asks ("travel:toll-fee" { player, fee }): the Al Kharid
  // toll is free on this server, but the walk still read its "Pay-toll(10gp)" and stopped bots with no coins.
  const tollFee = (player, fee) => {
    const request = { player, fee };
    try { emit("travel:toll-fee", request); } catch { /* the listed fee */ }
    return Number.isFinite(Number(request.fee)) ? Number(request.fee) : fee;
  };
  // Server custom (kofi, 2026-11-24): a long walk teleports closer first (teleports.js): the house, then tablets.
  const teleports = createTeleports({ core, emit });
  let routes = null;
  let table = null;
  try {
    routes = agentFile("mcp", "TravelRoutes.AgentMcp.js");
    table = transportTable;
    if (!table) {
      const data = agentFile("data", "transports.json");
      table = { index: routes.indexTransports(data), itemGroups: data.itemGroups };
    }
  } catch (error) {
    console.warn(`[tsps-autoskill] no route planner, banks on another floor can't be reached: ${error?.message ?? error}`);
  }
  const plans = new Map();
  let floorExits;

  const regions = new Map();
  const clip = (x, y, z, area, map = null, bot = false) => {
    if (bot && !area && map?.hasWalkingSurface?.(x, y, z) === false) return BLOCKED;
    if (!area && z > 0 && map?.hasFloor?.(x, y, z) === false) return BLOCKED;
    const worldFlags = area ? undefined : map?.getClip?.(x, y, z);
    const flags = worldFlags ?? RegionManager.getClipping(x, y, z, area);
    return flags & (RegionManager.BLOCKED_MASK ?? BLOCKED) ? flags | BLOCKED : flags;
  };
  const getFlag = (x, y, z, area = null, bot = false) => {
    if (x < 0 || y < 0 || x >= 16384 || y >= 16384 || z < 0 || z > 3) return BLOCKED;
    if (area?.usesTemplateMap?.()) return clip(x, y, z, area);
    if (area) {
      const boundaries = area.getBoundaries?.();
      const location = new Location(x, y, z);
      if (boundaries?.length) return boundaries.some((boundary) => boundary.inside(location)) ? clip(x, y, z, area) : BLOCKED;
      if (area.hasClip?.(location)) return clip(x, y, z, area);
    }
    const region = (x >> 6) * 256 + (y >> 6);
    // getRegion loads indexed terrain synchronously. An index entry can exist
    // without clipping when its terrain is unavailable. Probe missing squares again later.
    // Empty upper-plane tiles can have zero clipping even when there is nothing to stand on.
    const known = regions.get(region);
    const ready = RegionManager.getRegionid?.(region);
    if (known === true && ready?.isLoaded?.()) return clip(x, y, z, area, ready, bot);
    if (known !== undefined && Date.now() - known < MISSING_REGION_MS && !ready?.isLoaded?.()) return BLOCKED;
    const map = ready?.isLoaded?.() ? ready : RegionManager.getRegion(x, y, !bot);
    if (map && map.isLoaded?.() !== false) {
      regions.set(region, true);
      // A region that has just arrived can open a route that was planned as impossible, so those are forgotten.
      if (known !== undefined) plans.clear();
      return clip(x, y, z, area, map, bot);
    }
    regions.set(region, Date.now());
    return BLOCKED;
  };
  function objectsAt(x, y, z, area) {
    if (area && MapObjects.getObjectsAt) return MapObjects.getObjectsAt(new Location(x, y, z), area);
    return (MapObjects.mapObjects.get(MapObjects.getHash(x, y, z)) ?? []).filter((object) => {
      const at = object.getLocation();
      return at.getX() === x && at.getY() === y && at.getZ() === z && !object.getPrivateArea?.();
    });
  }

  // A closed door or gate on the map, for walls no transport row crosses.
  const doorAt = (player, area) => (x, y, z, otherX, otherY) => {
    for (const object of objectsAt(x, y, z, area)) {
      const definition = ObjectDefinition.forPlayer(object.getId(), player);
      const name = definition?.getName?.() ?? "";
      const option = definition?.getInteractions?.()?.find((value) => /^(open|release)$/i.test(value ?? ""));
      if (!/door|gate/i.test(name) || !option) continue;
      if (object.getType?.() === 0) {
        // A door can clear its own wall edge, not other walls touching its tile.
        const [dx, dy] = WALL_FACES[object.getFace() & 3];
        if (x + dx !== otherX || y + dy !== otherY) continue;
      }
      return { type: "map-door", menu: `${option} ${name}`, id: object.getId(), object: { x, y, z } };
    }
    return null;
  };
  function requirementsFor(player, checkTolls = false) {
    const carried = [...player.getInventory().getItems(), ...player.getEquipment().getItems()].filter((item) => item && item.getAmount() > 0);
    const sender = player.getPacketSender();
    const state = {
      level: (name) => {
        const skill = Skill.values().find((each) => each.getName().toLowerCase() === name.toLowerCase());
        return skill ? player.getSkillManager().getCurrentLevel(skill) : undefined;
      },
      count: (ids) => carried.filter((item) => ids.includes(item.getId())).reduce((sum, item) => sum + item.getAmount(), 0),
      unlocked: (name) => {
        const unlock = TRAVEL_UNLOCKS[name];
        if (!unlock) return false;
        const request = { player, ...unlock.fields };
        emit(unlock.event, request);
        return request[unlock.answer] === true;
      },
      questComplete: (name) => {
        const request = { player, name, complete: false };
        emit("quest:is-complete", request);
        return request.complete === true;
      },
      varbit: (id) => sender.getVarbit(id),
      varp: (id) => sender.getVarp(id),
    };
    const tolls = new Map();
    return (transport) => {
      const missing = transport.type === "map-door" || transport.action
        ? [] : routes.unmetRequirements(transport, table.itemGroups, state, emit);
      // Server custom (kofi, 2026-11-25): the Ranging Guild door (11665) lets you in only with 40 Ranged (the doorman's
      // refusal dialogue stopped bots: "needs-input", and their shopping at Aaron's failed). The table doesn't say so.
      // Server custom (kofi, 2026-11-26): the Shantay Pass gate (4031, "SHANTAY_PASS=1|COINS=5" in the table): a bot buys
      // its pass and waterskins at the gate as it goes through (Gate.ShantayPass.js), so the desert is open to its walks.
      if (transport.id === 4031 && player.isPlayerBot?.() === true) missing.length = 0;
      if (transport.id === 11665 && Array.isArray(transport.from) && transport.from[0] - transport.from[1] < 2658 - 3438
        && (state.level("Ranged") ?? 99) < 40) missing.push("skill Ranged 40");
      // Watchdog (2026-11-28 13:50): the rocks on the Trollheim paths (3748) want climbing boots worn (3105, or rock
      // climbing boots 3107; plugins/skills/data/agility-shortcuts.json "Rocks (Troll Country)"). The table doesn't say
      // so: Zezima walked up to them and failed about ten times an hour ("Climb Rocks" blocked).
      if (transport.id === 3748 && /^climb rocks$/i.test(String(transport.menu ?? ""))) {
        let booted = false;
        try { booted = (player.getEquipment?.()?.getItems?.() ?? []).some((item) => [3105, 3107].includes(item?.getId?.())); } catch { booted = false; }
        if (!booted) missing.push("worn climbing boots");
      }
      if (checkTolls && transport.id != null) {
        const id = TOLL_GATE_BASE_IDS.get(transport.id) ?? transport.id;
        if (!tolls.has(id)) {
          const options = ObjectDefinition.forPlayer(id, player)?.getInteractions?.() ?? [];
          const toll = options.map((option) => TOLL_OPTION.exec(option ?? "")).find(Boolean);
          tolls.set(id, toll ? tollFee(player, Number(toll[1])) : 0);
        }
        const fee = tolls.get(id);
        if (fee && player.getInventory().getAmount(COINS) < fee) missing.push(`items COINS=${fee}`);
      }
      return missing;
    };
  }

  function connectionsFor(player, from, to, avoid = new Set()) {
    // Some resource areas have player-specific exits (the essence mine returns to the wizard used).
    const request = { player, from, to, connections: null };
    emit("travel:connections", request);
    return request.connections?.filter((connection) => !avoid.has(transportKey(connection)))
      .sort((a, b) => chebyshev(asTile(a.from), from) + Math.abs(a.from[2] - from.z) * 15
        - chebyshev(asTile(b.from), from) - Math.abs(b.from[2] - from.z) * 15) ?? null;
  }

  function avoidTransport(transport, avoid) {
    avoid.add(transportKey(transport));
    if (!table || transport.object || transport.action || transport.id == null) return;
    const [x, y, z] = transport.from;
    const landing = transport.to.join(",");
    // One loc can have a row for every tile it can be clicked from. A new
    // approach tile must not send the player back to the same failed ride.
    const radius = 2 * CLICK_RADIUS;
    for (let tx = x - radius; tx <= x + radius; tx++) {
      for (let ty = y - radius; ty <= y + radius; ty++) {
        for (const edge of table.index.get(routes.key(tx, ty, z)) ?? []) {
          if (edge.id === transport.id && edge.type === transport.type && edge.menu === transport.menu
            && edge.info === transport.info && edge.to.join(",") === landing) avoid.add(transportKey(edge));
        }
      }
    }
  }

  // Server custom (kofi, 2026-11-25): every walk plans with the travel networks now, so one player's answer is kept a
  // few seconds (the fairy rings alone give thousands of edges); what is ridden is checked again live (actions.check).
  const NETWORK_EDGES_MS = 5000;
  const networkCache = new WeakMap();
  function networkEdges(player, allowWilderness) {
    const cached = networkCache.get(player);
    if (cached && cached.wild === allowWilderness && Date.now() - cached.at < NETWORK_EDGES_MS) return [...cached.edges];
    const edges = actions.extraEdges(player, { allowWilderness, area: null });
    networkCache.set(player, { wild: allowWilderness, at: Date.now(), edges });
    return [...edges];
  }

  function routeInputs(player, avoid, area, {
    slayer = false, allowWilderness = false, allowAggroStep, avoidUnpaidTolls = false,
    requirements = requirementsFor(player, avoidUnpaidTolls), ignoreRequirements = false, skipTransport, goal = null,
  } = {}) {
    const bot = player.isPlayerBot?.() === true;
    // Server custom (kofi, 2026-11-25): the travel networks (charter ships, magic carpets, spirit trees, fairy rings,
    // Bill Teach) on every walk, not only Slayer's: their plugins now answer "travel:transport-options".
    const request = { player, area, edges: !area ? networkEdges(player, allowWilderness === true) : [] };
    emit("travel:route-edges", request);
    const dynamic = new Map();
    for (const transport of request.edges) {
      const slot = routes.key(...transport.from);
      if (!dynamic.has(slot)) dynamic.set(slot, []);
      dynamic.get(slot).push(transport);
    }
    const edgesAt = new Map();
    const transportsAt = (x, y, z) => {
      const slot = routes.key(x, y, z);
      const extra = dynamic.get(slot) ?? [];
      if (area) return extra;
      const fixed = table.index.get(slot);
      if (!fixed) return extra;
      if (!edgesAt.has(slot)) edgesAt.set(slot, [...fixed.filter((edge) => !actions.supports(edge)), ...extra]);
      return edgesAt.get(slot);
    };
    const risk = new Map();
    const inWilderness = (x, y, z) => {
      if (!Wilderness?.isInLocation) return false;
      // Most map squares are outside PvP. Avoid a location and area query for every tile in them.
      const left = x & ~63, bottom = y & ~63;
      const square = routes.key(left, bottom, z);
      if (!risk.has(square)) risk.set(square, Wilderness.intersectsArea?.(left, left + 63, bottom, bottom + 63, z) ?? true);
      return risk.get(square) && Wilderness.isInLocation(new Location(x, y, z));
    };
    return {
      getFlag: (x, y, z) => getFlag(x, y, z, area, bot), transportsAt, doorAt: doorAt(player, area),
      usable: (transport) => !avoid.has(transportKey(transport)) && !skipTransport?.(transport) && !unrideable(transport, bot, goal)
        && !(bot && lockedFor(player, transport))
        && (ignoreRequirements || requirements(transport).length === 0),
      allowStep: slayer && (!allowWilderness || allowAggroStep) ? (x, y, z, tx, ty, tz) =>
        (allowWilderness || !inWilderness(tx, ty, tz) || inWilderness(x, y, z))
        && (!allowAggroStep || allowAggroStep({ x, y, z, area }, { x: tx, y: ty, z: tz, area })) : undefined,
    };
  }

  /**
   * The legs from where the player is to within `reach` of `goal`, or null. Cached by player (what they can use is
   * theirs: levels, items, quests), start tile and goal. `budget`: the planner's work allowed (a far bank's walk
   * gets more). `avoid`: transports this walk found don't take the player through (by transportKey), routed around.
   */
  async function plan(job, goal, reach, {
    budget, avoid, refresh = false, cache = !job.avoidUnpaidTolls,
    requirements = requirementsFor(job.player, job.avoidUnpaidTolls), ignoreRequirements = false,
    costOfTransport = routes?.walkingTransportCost,
  }) {
    if (!routes) return null;
    const { player } = job;
    const stopped = () => job.stopped();
    const from = { ...tileOf(player.getLocation()), area: areaOf(player) };
    const options = { budget, avoid, stopped, refresh, cache, requirements, ignoreRequirements, costOfTransport };
    const connections = connectionsFor(player, from, goal, avoid);
    if (connections !== null) {
      for (const transport of connections) {
        if (!ignoreRequirements && requirements(transport).length) continue;
        const approach = await planLocal(player, from, asTile(transport.from), 1, options);
        if (stopped()) return null;
        if (!approach) continue;
        const arrive = { ...asTile(transport.to), area: null };
        const onward = await planLocal(player, arrive, goal, reach, options);
        if (stopped()) return null;
        if (onward) return [...approach, { kind: "transport", transport, arrive }, ...onward];
      }
      return null;
    }
    return planLocal(player, from, goal, reach, options);
  }

  // Server custom (kofi, 2026-11-25): a bot whose planner found no way to a goal doesn't search for it again for
  // BOT_GOAL_FAIL_MS, from wherever it stands (the plan cache is per start tile, so each step searched afresh: "lots of
  // no routes" in the console, and a search that finds nothing blocks the tick for up to ~2.5 s).
  const BOT_GOAL_FAIL_MS = 45 * 60 * 1000;
  // Server custom (kofi, 2026-11-26, watchdog): kept by bot name, not by player object, so it survives the bot logging out
  // and back in (Living World swaps): the same bots hit the same dead ends after every swap (1,134 "no route" in a night).
  const botKey = (player) => String(player?.getUsername?.() ?? "").toLowerCase() || player;
  const keyedByName = () => {
    const map = new Map();
    return {
      has: (player) => map.has(botKey(player)),
      get: (player) => map.get(botKey(player)),
      set: (player, value) => {
        if (map.size > 6000) map.delete(map.keys().next().value);
        map.set(botKey(player), value);
      },
      delete: (player) => map.delete(botKey(player)),
    };
  };
  const botGoalFailures = keyedByName(); // bot name -> Map("x,y,z~reach" -> at)
  const goalKeyOf = (goal, reach) => `${goal.x},${goal.y},${goal.z}~${reach}`;
  function botGoalFailed(player, goal, reach) {
    if (player.isPlayerBot?.() !== true) return false;
    const at = botGoalFailures.get(player)?.get(goalKeyOf(goal, reach));
    return at !== undefined && Date.now() - at < BOT_GOAL_FAIL_MS;
  }
  function rememberBotGoalFailed(player, goal, reach) {
    if (player.isPlayerBot?.() !== true) return;
    if (!botGoalFailures.has(player)) botGoalFailures.set(player, new Map());
    const map = botGoalFailures.get(player);
    if (map.size > 50) map.clear();
    map.set(goalKeyOf(goal, reach), Date.now());
  }

  async function planLocal(player, from, goal, reach, { budget, avoid, stopped, refresh, cache, requirements, ignoreRequirements, costOfTransport }) {
    if (!from.area && botGoalFailed(player, goal, reach)) return null;
    const cacheKey = cache && !from.area
      ? `${player.getUsername?.() ?? ""}@${from.x},${from.y},${from.z}>${goal.x},${goal.y},${goal.z}~${reach}~${budget}~${[...avoid].join("|")}` : null;
    const cached = cacheKey && !refresh ? plans.get(cacheKey) : undefined;
    // A remembered success stands; a remembered failure stands for FAILED_PLAN_MS.
    if (cached !== undefined) {
      if (cached.legs) return cached.legs;
      if (Date.now() - cached.at < FAILED_PLAN_MS) return null;
      plans.delete(cacheKey);
    }
    const route = await routes.planTravelAsync({
      ...routeInputs(player, avoid, from.area, { requirements, ignoreRequirements, goal }),
      from, to: goal, goalReach: Math.max(0, reach), maxExpansions: budget, stopped,
      costOfTransport,
    });
    if (stopped()) return null;
    if (!route && cache) console.warn(`[tsps-autoskill] no route${player.isPlayerBot?.() === true ? ` (${player.getUsername?.()})` : ""} from ${from.x},${from.y},${from.z} to within ${reach} of ${goal.x},${goal.y},${goal.z}`);
    if (!route && !from.area && !ignoreRequirements) rememberBotGoalFailed(player, goal, reach);
    const legs = route ? routeLegs(route, from.area) : null;
    if (cacheKey) {
      if (plans.size >= PLAN_CACHE_SIZE) plans.delete(plans.keys().next().value);
      plans.set(cacheKey, { legs, at: Date.now() });
    }
    return legs;
  }

  /** Check an entire world-map trip with the same gates the walker uses. */
  async function preflight(job, goal, { reach = 0 } = {}) {
    const { player } = job;
    const options = { budget: FAR_EXPANSIONS, avoid: new Set(), cache: false, requirements: requirementsFor(player, true) };
    const legs = await plan(job, goal, reach, options);
    const blockers = (route, requirements) => (route ?? []).filter((leg) => leg.kind === "transport")
      .map(({ transport }) => requirements(transport)).filter((missing) => missing.length);
    if (job.stopped()) return { legs: null, missing: [] };
    if (legs) {
      // Another action may have used an item while the search was in progress.
      const missing = blockers(legs, requirementsFor(player, true));
      return { legs: missing.length ? null : legs, missing };
    }
    const missing = requirementsFor(player, true);
    const diagnosis = { ...options, budget: DIAGNOSE_EXPANSIONS, requirements: missing, ignoreRequirements: true };
    const costOfTransport = (x, y, tx, ty, transport) => routes.walkingTransportCost(x, y, tx, ty, transport)
      + UNMET_REQUIREMENT_COST * missing(transport).length;
    let candidate = await plan(job, goal, reach, { ...diagnosis, costOfTransport });
    // Still explain the usual route if the wider search for a better explanation ran out of budget.
    if (!candidate && !job.stopped()) candidate = await plan(job, goal, reach, diagnosis);
    return { legs: null, missing: blockers(candidate, missing) };
  }

  function routeLegs(route, area) {
    return routes.toLegs(route.steps).map((leg) => leg.kind === "walk" ? { ...leg, area } : leg);
  }

  /** Leave an upper floor via a nearby usable staircase before planning an overland trip. */
  async function leaveUpperFloor(job, avoid = new Set()) {
    if (!routes || areaOf(job.player)) return false;
    const from = tileOf(job.player.getLocation());
    if (from.z <= 0) return false;
    if (!floorExits) {
      floorExits = new Map();
      for (const edges of table.index.values()) {
        for (const transport of edges) {
          const start = asTile(transport.from);
          const end = asTile(transport.to);
          if (end.z >= start.z || chebyshev(start, end) > 8) continue;
          const square = routes.key(start.x >> 6, start.y >> 6, start.z);
          if (!floorExits.has(square)) floorExits.set(square, []);
          floorExits.get(square).push({ ...start, transport, end });
        }
      }
    }
    const inputs = routeInputs(job.player, avoid, null);
    const destinations = [];
    for (let x = (from.x - FLOOR_EXIT_RANGE) >> 6; x <= (from.x + FLOOR_EXIT_RANGE) >> 6; x++) {
      for (let y = (from.y - FLOOR_EXIT_RANGE) >> 6; y <= (from.y + FLOOR_EXIT_RANGE) >> 6; y++) {
        for (const exit of floorExits.get(routes.key(x, y, from.z)) ?? []) {
          if (chebyshev(exit, from) > FLOOR_EXIT_RANGE || !inputs.usable(exit.transport)) continue;
          if (Wilderness?.isInLocation?.(new Location(exit.end.x, exit.end.y, exit.end.z))) continue;
          destinations.push(exit);
        }
      }
    }
    if (!destinations.length) return false;
    const find = () => routes.planTravelToAny({
      ...inputs, from, destinations, goalReach: 0, maxExpansions: FLOOR_EXIT_EXPANSIONS,
      stopped: job.stopped,
      allowStep: (_x, _y, _z, x, y, z) => z === from.z && chebyshev(from, { x, y }) <= FLOOR_EXIT_RANGE,
    });
    const route = await (job.schedulePlan ? job.schedulePlan(find) : find());
    if (!route || job.stopped()) return false;
    for (const leg of routeLegs(route, null)) {
      const result = leg.kind === "walk" ? await walkLeg(job, leg) : await transportLeg(job, leg);
      if (result !== "arrived") return false;
    }
    const { end, transport } = route.destination;
    await transportLeg(job, { kind: "transport", transport, arrive: end });
    return job.player.getLocation().getZ() < from.z;
  }

  function destinationRoute(route, area) {
    const { x, y, z } = route.steps.at(-1);
    return { destination: route.destination, arrive: { x, y, z, area }, legs: routeLegs(route, area) };
  }

  /** Pick the closest reachable task site. Each scene uses its own map and transport edges. */
  async function planNearest(job, destinations, reach, avoid = new Set(), origin = null) {
    if (!routes || destinations.length === 0 || job.stopped()) return null;
    const { player } = job;
    const from = origin ?? { ...tileOf(player.getLocation()), area: areaOf(player) };
    const allowWilderness = job.allowWilderness === true;
    const inputsByArea = new Map();
    const search = (start, goals, goalReach) => {
      if (!inputsByArea.has(start.area)) inputsByArea.set(start.area, routeInputs(player, avoid, start.area, {
        slayer: true, allowWilderness, allowAggroStep: job.allowAggroStep, avoidUnpaidTolls: job.avoidUnpaidTolls,
        skipTransport: job.skipTransport,
      }));
      return routes.planTravelToAny({
        ...inputsByArea.get(start.area), from: start, destinations: goals, goalReach,
        allowGoal: job.allowAggroStep
          ? (x, y, z) => job.allowAggroStep(start, { x, y, z, area: start.area }) : undefined,
        maxExpansions: job.maxRouteExpansions ?? (job.allowAggroStep ? FAR_EXPANSIONS : Infinity), stopped: job.stopped,
      });
    };
    if (from.area) {
      const local = await search(from, destinations.filter((goal) => goal.area === from.area), reach);
      if (local) return destinationRoute(local, from.area);
    }
    const publicGoals = destinations.filter((goal) => !goal.area);
    if (publicGoals.length === 0 || job.stopped()) return null;
    const connections = connectionsFor(player, from, publicGoals[0], avoid);
    if (connections === null) {
      if (from.area) return null;
      const route = await search(from, publicGoals, reach);
      return route && destinationRoute(route, null);
    }
    // Several portals may share a landing. Plan their approaches together and reuse each onward route.
    const landings = new Map();
    for (const transport of connections) {
      const key = transport.to.join(",");
      if (!landings.has(key)) landings.set(key, []);
      landings.get(key).push({ ...asTile(transport.from), transport });
    }
    let nearest = null;
    for (const exits of landings.values()) {
      if (job.stopped()) return null;
      const approach = await search(from, exits, 1);
      if (!approach) continue;
      const { transport } = approach.destination;
      const arrive = { ...asTile(transport.to), area: null };
      if (!allowWilderness && Wilderness?.isInLocation?.(new Location(arrive.x, arrive.y, arrive.z))) continue;
      const route = await search(arrive, publicGoals, reach);
      if (!route) continue;
      const cost = approach.cost + (transport.ticks ?? 1) + route.cost + (route.destination.routePenalty ?? 0);
      if (!nearest || cost < nearest.cost) {
        nearest = destinationRoute(route, null);
        nearest.cost = cost;
        nearest.legs = [...routeLegs(approach, from.area), { kind: "transport", transport, arrive }, ...nearest.legs];
      }
    }
    return nearest;
  }

  // The toll a player couldn't pay at a gate on their way, for the walk to say why it stopped.
  const tollShort = new WeakMap();

  /** The loc or NPC a transport is clicked on, near where it's used, and the option. `opening`: a shut trapdoor or
   *  manhole the route goes down (the route data has it open: "Climb-down Trapdoor") is opened first. */
  function resolveClick(player, transport, opening = null) {
    const from = asTile(transport.from);
    const menu = transport.menu.toLowerCase();
    // A numbered destination is a choice behind the base action (e.g. Enter).
    // Some locs also offer that same destination directly as a right-click.
    const destination = destinationLabel(transport);
    // A transport recorded by an option the loc offers only before a quest (Port Phasmatys' barrier's toll, which is
    // Pass for good after Ghosts Ahoy): the option it offers after.
    const after = Object.entries(OPTIONS_AFTER).find(([recorded]) => menu.startsWith(`${recorded} `))?.[1] ?? null;
    const optionOf = (options, name) => options[destinationOption(options, destination)]
      ?? options.filter((option) => option && menu.startsWith(`${option.toLowerCase()} `))
      .sort((a, b) => b.length - a.length)[0] ?? options.find((option) => option && `${option} ${name}`.toLowerCase() === menu)
      ?? (after ? options.find((option) => option && option.toLowerCase() === after) : undefined);
    const candidates = [];
    const area = areaOf(player);
    const origin = transport.object ?? from;
    const radius = transport.object ? 0 : CLICK_RADIUS;
    for (let x = origin.x - radius; x <= origin.x + radius; x++) {
      for (let y = origin.y - radius; y <= origin.y + radius; y++) {
        for (const object of objectsAt(x, y, from.z, area)) {
          const definition = ObjectDefinition.forPlayer(object.getId(), player);
          const name = definition?.getName?.() ?? "";
          const exact = object.getId() === transport.id;
          if (!exact && (transport.object || !menu.endsWith(` ${name.toLowerCase()}`))) continue;
          let option = optionOf(definition?.getInteractions?.() ?? [], name);
          const toll = (definition?.getInteractions?.() ?? []).find((each) => TOLL_OPTION.test(each ?? ""));
          // A free toll (the gate's plugin says so): its Open walks the player through, no coins asked.
          const fee = toll ? tollFee(player, Number(TOLL_OPTION.exec(toll)[1])) : 0;
          if (option && toll && fee > 0) {
            if (player.getInventory().getAmount(COINS) < fee) { tollShort.set(player, fee); continue; }
            option = toll;
          }
          if (option) candidates.push({ exact, distance: chebyshev({ x, y }, from), message: { type: "object_option", id: object.getId(), x, y, action: option } });
          // Shut (Draynor's sewer trapdoor, 11-13: the walk back down to the sewers was "blocked"): its Open, last.
          const shut = !option && menu.startsWith("climb-down ") && menu.endsWith(` ${name.toLowerCase()}`)
            && (definition?.getInteractions?.() ?? []).includes("Open");
          if (shut && opening) opening.push({ distance: chebyshev({ x, y }, from), message: { type: "object_option", id: object.getId(), x, y, action: "Open" } });
        }
      }
    }
    const npcs = transport.object ? [] : World.getNpcsNear(new Location(from.x, from.y, from.z), CLICK_RADIUS, area) ?? [];
    for (const npc of npcs) {
      const definition = npc.getCurrentDefinition?.(player);
      const name = definition?.getName?.() ?? "";
      const exact = npc.getId() === transport.id;
      if (!exact && !menu.endsWith(` ${name.toLowerCase()}`)) continue;
      const actions = definition?.getActions?.() ?? [];
      const option = optionOf(actions, name);
      if (option) candidates.push({ exact, distance: chebyshev(tileOf(npc.getLocation()), from), message: { type: "npc_option", index: npc.getIndex(), clickType: actions.indexOf(option) + 1 } });
    }
    candidates.sort((a, b) => Number(b.exact) - Number(a.exact) || a.distance - b.distance);
    return candidates[0]?.message ?? null;
  }

  // ---- Server custom (kofi, 2026-11-24): the Quetzal Transport System on long walks in Varlamore ----
  // Renu flies a player who has her (Twilight's Promise) between the landing sites (world/quetzals: "quetzals:sites",
  // "quetzals:fly"). A walk to somewhere in Varlamore that a site is much nearer than the player: walked to the nearest
  // Renu, flown to the site nearest the goal, then on foot. From outside Varlamore: to Fortis's Renu first (the planner
  // takes Primio from Varrock, or the house's teleports), then the flight.
  const VARLAMORE = { minX: 1150, maxX: 1900, minY: 2850, maxY: 3335 };
  const inVarlamore = (tile) => tile.z === 0 && tile.x >= VARLAMORE.minX && tile.x <= VARLAMORE.maxX && tile.y >= VARLAMORE.minY && tile.y <= VARLAMORE.maxY;
  const QUETZAL_MIN_WALK = 80;
  const QUETZAL_SAVING = 40;
  const FORTIS_SITE_ID = 1;
  const PRIMIO_TILE = { x: 3280, y: 3412, z: 0 };
  async function quetzalLeg(job, goal) {
    const { player } = job;
    if (!inVarlamore(goal)) return false;
    const here = tileOf(player.getLocation());
    if (here.z !== 0 || chebyshev(here, goal) < QUETZAL_MIN_WALK) return false;
    const request = { player, sites: [] };
    emit?.("quetzals:sites", request);
    const sites = request.sites ?? [];
    if (!sites.length) return false;
    const nearest = (tile) => [...sites].sort((a, b) => chebyshev(a, tile) - chebyshev(b, tile))[0];
    // A run may name the site (job.quetzalSite: the Gemstone Crab's is Tal Teklan, kofi 16:33).
    const best = sites.find((site) => site.id === job.quetzalSite) ?? nearest(goal);
    const flyFrom = async (from) => {
      job.noQuetzal = true;
      let went;
      try { went = await walk(job, { x: from.x, y: from.y, z: from.z }, 4, { far: true }); } finally { job.noQuetzal = false; }
      if (went !== "arrived" || job.stopped()) return false;
      const fly = { player, siteId: best.id };
      emit?.("quetzals:fly", fly);
      if (!fly.flying) return false;
      job.show?.(`Flying with Renu to ${best.name}.`);
      for (let tick = 0; tick < 12 && !job.stopped(); tick++) {
        await job.sleep(1);
        if (chebyshev(tileOf(player.getLocation()), best) <= 6) break;
      }
      return chebyshev(tileOf(player.getLocation()), best) <= 6;
    };
    if (inVarlamore(here)) {
      const from = nearest(here);
      if (from.id === best.id || chebyshev(here, from) + chebyshev(best, goal) + QUETZAL_SAVING >= chebyshev(here, goal)) return false;
      return flyFrom(from);
    }
    // Outside Varlamore: to Fortis's Renu first.
    const fortis = sites.find((site) => site.id === FORTIS_SITE_ID);
    if (!fortis || fortis.id === best.id || chebyshev(best, goal) + QUETZAL_SAVING >= chebyshev(fortis, goal)) return false;
    return flyFrom(fortis);
  }

  /**
   * Walks the player to `goal` (within `reach` tiles). `job` gives send(message), sleep(ticks) and stopped();
   * answers "arrived", or why not. A caller may supply planned legs or share failed transports across walks.
   */
  // Server custom (kofi, 2026-11-25): a transport that failed a player (the Edgeville trapdoor, Draynor Manor's doors,
  // Veos without the Kourend unlock) is routed around on that player's walks for FAILED_TRANSPORT_MS, not only for
  // the rest of the one walk: the agility and quest walks kept planning through the same blocked door.
  const FAILED_TRANSPORT_MS = 30 * 60 * 1000;
  /**
   * Server custom (kofi, 2026-11-25, watchdog): the transport took the player through, just not onto the table's exact
   * tile. The Edgeville trapdoor's Open drops you straight into the dungeon (the table expects Open, then Climb-down),
   * Morytania's staircase 16673 lands 7 tiles off: both were "blocked" and then avoided for 30 minutes (~400 a day).
   */
  function wentThrough(player, transport, arrive) {
    if (!Array.isArray(transport?.from) || !arrive) return false;
    const here = tileOf(player.getLocation());
    const from = asTile(transport.from);
    // Watchdog (2026-11-26 10:30): a failed jump at the Nature Grotto's bridge (3522) drops the player in the swamp and
    // still ends on the far bank, 2-3 tiles from the landing: 30 falls were "blocked", the bridge went on the shared bad
    // list and Nature Spirit's steps 1 and 3 "took too long". On the landing's bank (north is y >= 3331) is through.
    if (Number(transport.id) === 3522) return (here.y >= 3331) === (arrive.y >= 3331) && (from.y >= 3331) !== (arrive.y >= 3331) && chebyshev(here, arrive) <= 6;
    const moved = here.z !== from.z || chebyshev(here, from) > 6;
    // Watchdog (2026-11-26): a ferry sets the player down on the ship's deck (floor 1) by the dock the table expects
    // (floor 0): Captain Barnaby and Veos were "blocked" after a crossing that worked. A long ride that ends by the
    // landing, one floor off, went through; the route is planned again from the deck.
    if (chebyshev(here, from) > 24 && inExpectedArea(player, arrive) && Math.abs(here.z - arrive.z) === 1 && chebyshev(here, arrive) <= 24) return true;
    return moved && inExpectedArea(player, arrive) && here.z === arrive.z && chebyshev(here, arrive) <= 24;
  }
  const failedTransports = keyedByName(); // bot name -> Map(transportKey -> at)
  // Server custom (kofi, 2026-11-26, watchdog): a transport that needs input (a dialogue choice, a fairy ring code, a
  // Wilderness warning) never works for a bot, so bots skip it for good; a transport that many bots fail is skipped by
  // every bot for a while (shared), so the next bot doesn't walk to it and fail too.
  const NEVER_MS = 1e15;
  const sharedFailures = new Map(); // transportKey -> { bots: Set, at }
  const SHARED_BOTS = 4;
  const SHARED_MS = 30 * 60 * 1000;
  // Watchdog (2026-11-26, kofi's console: the same gates and doors "blocked" over and over): what SHARED_BOTS bots
  // failed is kept in logs/autoskill-bad-transports.json and skipped by every bot for BAD_MS (a day when it needs
  // input), across restarts. The server restarts every few minutes while agents work, and each restart forgot them, so
  // bots walked to the same broken gate again. Delete the file (or an entry) to have one tried again.
  const BAD_MS = 6 * 60 * 60 * 1000;
  const BAD_INPUT_MS = 24 * 60 * 60 * 1000;
  const BAD_PATH = require("node:path").join(__dirname, "..", "..", "..", "logs", "autoskill-bad-transports.json");
  const badTransports = new Map(); // transportKey -> { until, menu, id, from, why }
  try {
    const saved = JSON.parse(require("node:fs").readFileSync(BAD_PATH, "utf8"));
    for (const [key, entry] of Object.entries(saved ?? {})) if (Number(entry?.until) > Date.now()) badTransports.set(key, entry);
  } catch {
    // none saved yet
  }
  // Watchdog (2026-11-26 09:50): gates that open for some players and not others are never remembered as broken for
  // everyone. The 08:22 list shut the Paterdomus mausoleum gate (Priest in Peril), Al Kharid's toll gate and both
  // Shantay passes for every bot for 6 hours because bots without the quest, the coins or a pass had failed them, and
  // Nature Spirit then had "no route" to the grotto. Each bot still skips what it failed itself for 30 minutes.
  // 3522 (watchdog 10:30): the Nature Grotto's broken bridge fails by chance (a fall), never for good.
  // 3445, 3443 (19:35): the mausoleum's second gate and the holy barrier, on the same Priest in Peril route.
  const CONDITIONAL_IDS = new Set([3444, 44051, 44052, 2882, 2883, 4031, 41863, 3522, 3445, 3443]);
  for (const [key, entry] of badTransports) if (CONDITIONAL_IDS.has(Number(entry?.id))) badTransports.delete(key);
  /** A gate this player can't open yet, so the route doesn't count on it: the mausoleum gate before Priest in Peril. */
  const lockedSeen = new WeakMap(); // player -> { at, pip }
  function lockedFor(player, transport) {
    if (transport?.id !== 3444 && transport?.id !== 3445 && transport?.id !== 3443) return false;
    let seen = lockedSeen.get(player);
    if (!seen || Date.now() - seen.at > 60000) {
      const query = { player, key: "priest_in_peril", complete: false };
      try { emit?.("quest:is-complete", query); } catch { /* treated as not done */ }
      seen = { at: Date.now(), pip: query.complete === true };
      lockedSeen.set(player, seen);
    }
    return !seen.pip;
  }
  let badSaveAt = 0;
  function noteBad(key, transport, result) {
    if (CONDITIONAL_IDS.has(Number(transport?.id))) return;
    const now = Date.now();
    const had = badTransports.get(key);
    if (had && had.until - now > BAD_MS / 2) return;
    badTransports.set(key, { until: now + (result === "needs-input" ? BAD_INPUT_MS : BAD_MS), menu: transport.menu ?? transport.type ?? null,
      id: transport.id ?? null, from: transport.from ?? null, why: result });
    if (now - badSaveAt < 5000) return;
    badSaveAt = now;
    try {
      for (const [each, entry] of badTransports) if (entry.until <= now) badTransports.delete(each);
      require("node:fs").writeFileSync(BAD_PATH, JSON.stringify(Object.fromEntries(badTransports), null, 1));
    } catch {
      // kept in memory only
    }
  }
  function rememberFailed(player, transport, result) {
    if (!failedTransports.has(player)) failedTransports.set(player, new Map());
    const map = failedTransports.get(player);
    const scratch = new Set();
    avoidTransport(transport, scratch);
    const now = Date.now();
    const bot = player.isPlayerBot?.() === true;
    for (const key of scratch) {
      map.set(key, bot && result === "needs-input" ? now + NEVER_MS : now);
      if (!bot) continue;
      const shared = sharedFailures.get(key) ?? { bots: new Set(), at: now };
      if (now - shared.at > SHARED_MS) { shared.bots.clear(); shared.at = now; }
      shared.bots.add(botKey(player));
      if (result === "needs-input") shared.bots.add("*needs-input");
      sharedFailures.set(key, shared);
      if (shared.bots.has("*needs-input") || shared.bots.size >= SHARED_BOTS) noteBad(key, transport, result);
      if (sharedFailures.size > 3000) sharedFailures.delete(sharedFailures.keys().next().value);
    }
  }
  function addRemembered(player, avoid) {
    const now = Date.now();
    if (player.isPlayerBot?.() === true) {
      for (const [key, shared] of sharedFailures) {
        if (shared.bots.has("*needs-input") || (shared.bots.size >= SHARED_BOTS && now - shared.at <= SHARED_MS)) avoid.add(key);
      }
      for (const [key, entry] of badTransports) if (entry.until > now) avoid.add(key);
    }
    const map = failedTransports.get(player);
    if (!map) return;
    for (const [key, at] of map) {
      if (now - at > FAILED_TRANSPORT_MS) map.delete(key);
      else avoid.add(key);
    }
  }

  async function walk(job, goal, reach = 1, { far = false, initialLegs = null, avoid = new Set() } = {}) {
    const { player } = job;
    addRemembered(player, avoid);
    const slayer = job.slayer === true || Object.hasOwn(goal, "area");
    const destination = slayer ? { ...goal, area: goal.area ?? null } : goal;
    const hasArrived = (radius) => {
      const here = tileOf(player.getLocation());
      return inExpectedArea(player, destination) && here.z === destination.z && chebyshev(here, destination) <= radius;
    };
    tollShort.delete(player);
    if (!hasArrived(reach)) {
      // Server custom (kofi, 2026-11-26, watchdog): a bot going to Varlamore from the mainland goes to Primio outside
      // Varrock's east gate first (teleporting towards Varrock). Its teleport otherwise picked whatever lies nearest as
      // the crow flies (Camelot), and from Seers the planner found "no route" (Twilight's Promise, Varlamore Slayer/agility).
      if (player.isPlayerBot?.() === true && !job.toPrimio && inVarlamore(destination) && !inVarlamore(tileOf(player.getLocation()))) {
        const sun = { player, name: "Children of the Sun", complete: false };
        try { emit?.("quest:is-complete", sun); } catch { /* checked by the planner anyway */ }
        if (sun.complete === true) {
          job.toPrimio = true;
          let went;
          try { went = await walk(job, PRIMIO_TILE, 3, { far: true }); } finally { job.toPrimio = false; }
          if (job.stopped()) return "stopped";
          if (went === "arrived") {
            initialLegs = null;
            // Watchdog (2026-11-26, kofi: "fix them please"): and it flies with him there and then. It used to stand
            // by Primio while the teleport step below took it to Camelot ("nearest" to Varlamore), and from Seers
            // there was "no route" to Civitas illa Fortis (25 times an hour, the Tick Perfect team on Twilight's Promise).
            const trip = { player, to: "fortis" };
            try { emit?.("quetzals:primio", trip); } catch { /* walks on as before */ }
            if (trip.flying) {
              for (let tick = 0; tick < 25 && !job.stopped(); tick++) {
                await job.sleep(1);
                if (inVarlamore(tileOf(player.getLocation()))) break;
              }
              if (job.stopped()) return "stopped";
            }
          }
        }
      }
      let jumped = false;
      try { jumped = await teleports.before(job, destination); } catch { jumped = false; }
      if (job.stopped()) return "stopped";
      // The route planned from where the player stood no longer starts here.
      if (jumped) initialLegs = null;
      // Server custom (kofi, 2026-11-24): a long way across Varlamore goes by quetzal (quetzalLeg).
      if (!slayer && !job.noQuetzal) {
        let flew = false;
        try { flew = await quetzalLeg(job, destination); } catch { flew = false; }
        if (job.stopped()) return "stopped";
        if (flew) initialLegs = null;
      }
    }
    let avoided = 0;
    let obstruction = null;
    for (let attempt = 0; attempt < BASE_ROUTE_ATTEMPTS + avoided; attempt++) {
      // Give a changed loc or movement queue a tick before replanning.
      if (attempt > 0) await job.sleep(1);
      if (job.stopped()) return "stopped";
      if (hasArrived(reach)) return "arrived";
      let legs = attempt === 0 ? initialLegs : null;
      if (!legs) {
        const prepare = async () => slayer ? (await planNearest(job, [destination], reach, avoid))?.legs
          : plan(job, goal, reach, { budget: far ? FAR_EXPANSIONS : MAX_EXPANSIONS, avoid, refresh: attempt > 0 });
        legs = await (job.schedulePlan ? job.schedulePlan(prepare) : prepare());
      }
      if (job.stopped()) return "stopped";
      if (!legs) return obstruction ?? "There's no way there from here.";
      for (const leg of legs) {
        if (job.stopped()) return "stopped";
        let result = leg.kind === "walk" ? await walkLeg(job, leg) : await transportLeg(job, leg);
        // Watchdog (2026-11-26): a bot's climb that did nothing (the Wizards' Tower staircase 12537, "blocked" 14 times
        // in 15 minutes while other bots got up it) is clicked once more, 2 ticks on, from where the bot still stands.
        if (result === "blocked" && leg.kind === "transport" && player.isPlayerBot?.() === true
          // 11:00: the same second click for the gates and the bridge in CONDITIONAL_IDS (the mausoleum gate 3444 and the
          // grotto's bridge 3522 did nothing for a bot now and then, both ways, while others passed: Nature Spirit).
          && (/^climb/i.test(String(leg.transport?.menu ?? "")) || CONDITIONAL_IDS.has(Number(leg.transport?.id))) && Array.isArray(leg.transport?.from)) {
          const at = tileOf(player.getLocation());
          const from = asTile(leg.transport.from);
          if (at.z === from.z && chebyshev(at, from) <= 2) {
            await job.sleep(2);
            if (job.stopped()) return "stopped";
            result = await transportLeg(job, leg);
          }
        }
        // Watchdog (2026-11-26): a bot's ferryman who did nothing when clicked (Veos, 10 times a night): the crossing is
        // asked of the Ferries plugin itself (`ferries:travel`), by the route that lands where this leg goes.
        if (result === "blocked" && leg.kind === "transport" && player.isPlayerBot?.() === true && Array.isArray(leg.transport?.from) && Array.isArray(leg.transport?.to)) {
          const at = tileOf(player.getLocation());
          const from = asTile(leg.transport.from);
          const to = asTile(leg.transport.to);
          const route = at.z === from.z && chebyshev(at, from) <= 3 && chebyshev(from, to) > 24 ? ferryRouteTo(to) : null;
          if (route) {
            const voyage = { player, route, handled: false };
            emit("ferries:travel", voyage);
            if (voyage.handled) {
              for (let ticks = 0; ticks < 30; ticks++) {
                await job.sleep(1);
                if (job.stopped()) return "stopped";
                if (chebyshev(tileOf(player.getLocation()), to) <= 24) break;
              }
              if (chebyshev(tileOf(player.getLocation()), to) <= 24) result = "replan";
            }
          }
        }
        if (result === "arrived") continue;
        if (result === "stopped") return result;
        if (result === "replan") break;
        // Watchdog (2026-11-28 01:00, kofi: "get these done too"): a walk leg that stalls said nothing in the log, so a
        // walk that ended "the way there is blocked" (Zezima 34 tiles short of Cerberus at 2878,9813) could not be
        // traced to a tile. Bots only: where it stood, where the leg was going, and the walk's goal.
        if (leg.kind === "walk" && result === "blocked" && player.isPlayerBot?.() === true) {
          const here = tileOf(player.getLocation());
          const end = leg.tiles?.[leg.tiles.length - 1];
          console.warn(`[tsps-autoskill] walk blocked: ${player.getUsername?.()} at=${here.x},${here.y},${here.z}`
            + ` legEnd=${end ? `${end.x},${end.y},${end.z}` : "?"} legTiles=${leg.tiles?.length ?? 0} goal=${destination.x},${destination.y},${destination.z}`);
        }
        // Watchdog (2026-11-28 13:15): a door or gate step counts as done only on its exact far tile, and a bot that
        // kept walking was already past it when the step gave up: "blocked", with the bot standing on the other side
        // (Emma Monkk at 3260,3383, her goal inside Varrock's Chaos Temple, after "Open Door" 44784 at 3255,3388). The
        // door was then avoided for 30 minutes and the next walk there found no route. A bot on the far side of a
        // short same-floor step has gone through: the route is planned again from where it stands, nothing remembered.
        if (leg.kind === "transport" && result === "blocked" && player.isPlayerBot?.() === true
          && Array.isArray(leg.transport?.from) && Array.isArray(leg.transport?.to)) {
          const here = tileOf(player.getLocation());
          const from = asTile(leg.transport.from);
          const to = asTile(leg.transport.to);
          const steps = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
          if (from.z === to.z && here.z === to.z && steps(from, to) <= 3 && steps(here, to) < steps(here, from) && steps(here, to) <= 14) break;
        }
        const fee = tollShort.get(player);
        if (fee !== undefined && !job.avoidUnpaidTolls) return `The toll gate on the way wants ${fee} coins.`;
        tollShort.delete(player);
        if (leg.kind === "transport" && !avoid.has(transportKey(leg.transport))) {
          // Server custom (kofi, 2026-11-24): which transport, in the server log (bots' "a transport on the way is blocked").
          if (player.isPlayerBot?.() === true) {
            const here = tileOf(player.getLocation());
            console.warn(`[tsps-autoskill] transport failed: ${player.getUsername?.()} ${result} "${leg.transport.menu ?? leg.transport.type ?? "?"}" id=${leg.transport.id ?? "?"}`
              + ` from=${(leg.transport.from ?? []).join(",")} to=${(leg.transport.to ?? []).join(",")} at=${here.x},${here.y},${here.z}`
              + ` skills=${JSON.stringify(leg.transport.skills ?? leg.transport.requirements ?? null)}`);
          }
          obstruction = result === "needs-input" ? "A transport on the way needs your input." : "A transport on the way is blocked.";
          rememberFailed(player, leg.transport, result);
          if (avoided >= MAX_AVOIDED) return obstruction;
          avoidTransport(leg.transport, avoid);
          avoided++;
        }
        // A fresh plan starts on the tile we actually reached.
        break;
      }
    }
    if (hasArrived(reach)) return "arrived";
    return obstruction ?? "The way there is blocked.";
  }

  async function walkLeg(job, leg) {
    const { player } = job;
    const tiles = leg.tiles;
    const last = tiles.length - 1;
    let shortStep = false;
    let stalls = 0;
    for (let clicks = 0; clicks <= last + 1; clicks++) {
      if (job.stopped()) return "stopped";
      if (!inExpectedArea(player, leg)) return "replan";
      const here = tileOf(player.getLocation());
      if (here.z !== tiles[last].z) return "replan";
      if (sameTile(here, tiles[last])) return "arrived";
      let at = 0;
      tiles.forEach((tile, index) => {
        if (tile.z === here.z && chebyshev(tile, here) <= chebyshev(tiles[at], here)) at = index;
      });
      // Keep the ordinary walk click from taking a shortcut through PvP near the boundary.
      const nearWilderness = job.slayer && job.allowWilderness !== true && Wilderness?.intersectsArea?.(
        here.x - WALK_STEP, here.x + WALK_STEP, here.y - WALK_STEP, here.y + WALK_STEP, here.z);
      const nearAggro = job.nearAvoidedAggro?.({ ...here, area: areaOf(player) }, WALK_STEP);
      const target = tiles[Math.min(last, at + (shortStep || nearWilderness || nearAggro ? 1 : WALK_STEP))];
      job.send({ type: "move", worldX: target.x, worldY: target.y, modifierFlags: 0 });
      const result = await settle(job, WALK_TICKS, target);
      if (result === "stopped" || result === "replan") return result;
      if (result === "arrived") { shortStep = false; continue; }
      // The native route finder can fail a long click even when the next tile is clear.
      if (shortStep && sameTile(here, tileOf(player.getLocation()))) {
        // Watchdog (2026-11-28 02:40): a bot that has just teleported, logged in or landed from a jump can't move for
        // a few ticks, and two clicks 3 s apart both "failed": the leg was called blocked on a clear path (Zezima after
        // the Taverley strange floor on the way to Cerberus, at Lumbridge after a teleport, visitors at Varrock west
        // bank: 150 "walk blocked" lines in 90 minutes, most at the first tile of a walk). Bots wait and click again,
        // up to three times, before the leg counts as blocked.
        if (player.isPlayerBot?.() === true && stalls < 3) {
          stalls++;
          clicks--;
          await job.sleep(2);
          if (job.stopped()) return "stopped";
          continue;
        }
        return "blocked";
      }
      shortStep = true;
    }
    return "blocked";
  }

  // Server custom (kofi, 2026-11-25): a fairy ring on the way wants a dramen or lunar staff wielded: a carried one is
  // wielded for the ring (teleports.js wieldFairyStaff, as the house's ring does) and the old weapon wielded back after.
  async function transportLeg(job, leg) {
    // The Zanaris shed's door (2406, Lumbridge Swamp) wants the dramen staff wielded too (Lost City's door).
    const wantsStaff = leg.transport?.action?.provider === "fairy_rings" || (leg.transport?.id === 2406 && /^open door$/i.test(String(leg.transport?.menu ?? "")));
    if (!wantsStaff || !teleports?.wieldFairyStaff) return transportLegOnce(job, leg);
    const swap = await teleports.wieldFairyStaff(job);
    if (swap === false) return "blocked";
    try {
      const result = await transportLegOnce(job, leg);
      // Watchdog (2026-11-26, kofi: "add and fix everything"): a bot's fairy ring that didn't take it ("Configure Fairy
      // ring" blocked: the dials are worked by widget clicks that a bot's turn loses) asks the Fairy Rings plugin for
      // the trip by its code (`fairy-rings:travel`: the same staff, quest and code-lock checks, the same teleport).
      const action = leg.transport?.action;
      if (result === "blocked" && action?.provider === "fairy_rings" && job.player.isPlayerBot?.() === true && Array.isArray(leg.transport?.to)) {
        const player = job.player;
        const to = asTile(leg.transport.to);
        const origin = Array.isArray(action.origin) ? asTile(action.origin) : null;
        const here = tileOf(player.getLocation());
        if (origin && here.z === origin.z && chebyshev(here, origin) <= 3) {
          if ((player.getInterfaceId?.() ?? -1) > 0) player.getPacketSender?.()?.sendInterfaceRemoval?.();
          const trip = { player, code: action.label, handled: false };
          emit("fairy-rings:travel", trip);
          if (trip.handled) {
            for (let ticks = 0; ticks < 14; ticks++) {
              await job.sleep(1);
              if (job.stopped()) return "stopped";
              const at = tileOf(player.getLocation());
              if (at.z === to.z && chebyshev(at, to) <= 6) return "replan";
            }
          }
        }
      }
      return result;
    } finally {
      if (swap) await teleports.wieldBack(job, swap);
    }
  }

  async function transportLegOnce(job, leg) {
    const { player } = job;
    const { arrive } = leg;
    let { transport } = leg;
    const assisted = Boolean(transport.action) && actions.supports(transport);
    if (assisted) {
      const checked = actions.check(player, transport, { allowWilderness: job.allowWilderness === true });
      if (!checked.ok) return "blocked";
      transport = checked.transport;
    }
    const plannedLanding = asTile(transport.to);
    if (job.slayer && job.allowWilderness !== true && Wilderness?.isInLocation?.(new Location(plannedLanding.x, plannedLanding.y, plannedLanding.z))
      && !Wilderness.isInLocation(player.getLocation())) return "blocked";
    let message = resolveClick(player, transport);
    // Server custom (kofi, 2026-11-24): a door or gate on the route someone else has opened since it was planned (its
    // Open is gone: bots' quest walks to Draynor Manor stopped "a transport on the way is blocked" at the gate by
    // 3176,3316): walked through.
    if (!message && /^open /i.test(String(transport.menu ?? ""))) {
      const to = asTile(transport.to);
      job.send({ type: "move", worldX: to.x, worldY: to.y, modifierFlags: 0 });
      for (let ticks = 0; ticks < 8; ticks++) {
        const detoured = await job.sleep(1);
        if (job.stopped()) return "stopped";
        if (detoured) return "replan";
        const here = tileOf(player.getLocation());
        if (inExpectedArea(player, arrive) && here.z === arrive.z && chebyshev(here, arrive) <= ARRIVE_REACH) return "arrived";
      }
      return "blocked";
    }
    if (!message) {
      // A shut trapdoor on the way down: opened, and climbed down once it's swapped to the open one.
      const opening = [];
      resolveClick(player, transport, opening);
      const open = opening.sort((a, b) => a.distance - b.distance)[0]?.message;
      if (!open) return "blocked";
      job.send(open);
      for (let ticks = 0; ticks < OPEN_TICKS && !message; ticks++) {
        const detoured = await job.sleep(1);
        if (job.stopped()) return "stopped";
        if (detoured) return "replan";
        if (wentThrough(player, transport, arrive)) return "replan";
        message = resolveClick(player, transport);
      }
      if (!message) return "blocked";
    }
    const openBefore = player.getInterfaceId?.() ?? -1;
    const dialogueBefore = player.getDialogueManager?.()?.getCurrent?.();
    const promptBefore = core.MultiChatboxPrompt?.getPending?.(player);
    job.send(message);
    const from = asTile(transport.from);
    const reach = transport.exactLanding || (from.z === arrive.z && chebyshev(from, arrive) <= ARRIVE_REACH) ? 0 : ARRIVE_REACH;
    const landed = (here) => inExpectedArea(player, arrive) && here.z === arrive.z && chebyshev(here, arrive) <= reach;
    const patience = Math.max(4, (transport.ticks ?? 1) + 4);
    const actionState = {};
    const destination = destinationLabel(transport);
    let choseDestination = false;
    let last = tileOf(player.getLocation());
    let idle = 0;
    for (let ticks = 0; ticks < (transport.ticks ?? 1) * 2 + 30; ticks++) {
      const detoured = await job.sleep(1);
      if (job.stopped()) return "stopped";
      if (detoured) return "replan";
      const here = tileOf(player.getLocation());
      if (assisted) {
        const progress = actions.advance(job, transport, actionState);
        if (progress === "arrived") return landed(here) ? "arrived" : "replan";
        if (progress !== "pending") return progress;
      } else {
        if (landed(here) && !player.getMovementQueue?.()?.isMovementBlocked?.() && !player.getForceMovement?.()) return "arrived";
        const open = player.getInterfaceId?.() ?? -1;
        const dialogue = player.getDialogueManager?.()?.getCurrent?.();
        const prompt = core.MultiChatboxPrompt?.getPending?.(player);
        if (prompt || (dialogue && dialogue !== dialogueBefore)) {
          const nativeOptions = core.OptionDialogue && dialogue instanceof core.OptionDialogue ? dialogue.getOptions() : [];
          const choice = destinationOption(prompt?.options ?? nativeOptions, destination);
          const widgetId = prompt ? core.MultiChatboxPrompt.OPTIONS_WIDGET_ID : core.OptionDialogue?.OPTIONS_WIDGET_ID;
          // Choose only the named destination of this leg in a menu opened by the click.
          // Existing conversations, payment confirmations and warnings need the player.
          if (promptBefore || choice < 0 || !widgetId || /wilderness|confirm|are you sure/i.test(prompt?.title ?? "")) return "needs-input";
          if (!choseDestination) {
            job.send({ type: "dialogue_continue", widgetId, childIndex: choice + 1 });
            choseDestination = true;
          }
        } else if (open > 0 && open !== openBefore) {
          return "needs-input";
        }
      }
      const moved = here.x !== last.x || here.y !== last.y || here.z !== last.z;
      idle = moved || job.busy() || player.getMovementQueue?.()?.isMovementBlocked?.() ? 0 : idle + 1;
      last = here;
      if (idle >= patience) break;
    }
    if (wentThrough(player, transport, arrive)) return "replan";
    // A door opens and leaves the player in front of it: step through.
    const here = tileOf(player.getLocation());
    if (arrive.z === from.z && chebyshev(arrive, from) <= 1 && here.x === from.x && here.y === from.y && here.z === from.z) {
      // Watchdog (2026-11-28 16:30): one step, one look. A bot whose step did not take (the click a tick too early, or
      // the door or gate shut again by someone else's click: 11773, 1727/1728, 11766/11767, 883, 44784 failed with
      // the bot standing in front of them) opens it again if it has shut and steps again, up to three times.
      const tries = player.isPlayerBot?.() === true ? 3 : 1;
      for (let attempt = 0; attempt < tries; attempt++) {
        if (attempt > 0) {
          const again = resolveClick(player, transport);
          if (again) {
            job.send(again);
            await job.sleep(2);
            if (job.stopped()) return "stopped";
          }
        }
        job.send({ type: "move", worldX: arrive.x, worldY: arrive.y, modifierFlags: 0 });
        const settled = await settle(job, 5, arrive);
        if (!(settled === "stuck" || settled === "idle" || settled === "timeout")) return settled;
        if (wentThrough(player, transport, arrive)) return "replan";
      }
      return "blocked";
    }
    return "blocked";
  }

  /** Approach the live NPC using the active attack method or the interaction's own reach. */
  async function walkToNpc(job, npc, { far = false, avoid = new Set(), reach } = {}) {
    const { player } = job;
    const area = areaOf(player);
    if (area !== (npc.getPrivateArea?.() ?? null)) return "The target is in a different area.";
    for (let attempt = 0; attempt < 3; attempt++) {
      if (job.stopped()) return "stopped";
      if (npc.isRegistered?.() === false || (npc.getHitpoints?.() ?? 1) <= 0) return "The target is no longer here.";
      const method = player.getCombat?.()?.resolveMethodForCurrentCycle?.();
      if (reach === undefined && !method) return "There is no usable attack.";
      const canReach = (from) => reach === undefined
        ? CombatRange.canReach(player, method, npc, from)
        : CombatRange.withinApproachDistance(player, npc.getLocation(), reach, from);
      if (canReach(player.getLocation())) return "arrived";
      const target = tileOf(npc.getLocation());
      const range = reach ?? CombatRange.attackDistance(player, method, npc);
      const extent = reach === undefined ? Math.max(1, npc.getSize?.() ?? 1) - 1 : 0;
      const choices = [];
      for (let x = target.x - range; x <= target.x + extent + range; x++) {
        for (let y = target.y - range; y <= target.y + extent + range; y++) {
          if (getFlag(x, y, target.z, area) & BLOCKED) continue;
          if (canReach(new Location(x, y, target.z))) choices.push({ x, y, z: target.z, area });
        }
      }
      const route = await planNearest(job, choices, 0, avoid);
      if (job.stopped()) return "stopped";
      if (!route) return "There's no way to reach that monster.";
      const went = await walk(job, route.arrive, 0, { far, avoid, initialLegs: route.legs });
      if (went !== "arrived") return went;
      if (canReach(player.getLocation())) return "arrived";
    }
    return "The target moved out of reach.";
  }

  /** Waits until the player reaches `target`, or stands still for two ticks, or `maxTicks` pass. */
  async function settle(job, maxTicks, target) {
    const { player } = job;
    let last = tileOf(player.getLocation());
    let idle = 0;
    for (let ticks = 0; ticks < maxTicks; ticks++) {
      const detoured = await job.sleep(1);
      if (job.stopped()) return "stopped";
      if (detoured) return "replan";
      const here = tileOf(player.getLocation());
      if (target && here.x === target.x && here.y === target.y && here.z === target.z) return "arrived";
      const moved = here.x !== last.x || here.y !== last.y || here.z !== last.z;
      idle = moved || job.busy() ? 0 : idle + 1;
      last = here;
      if (idle >= 2) return target ? "stuck" : "idle";
    }
    return "timeout";
  }

  /**
   * The tiles an object is worked from: about its footprint (`sizeX` by `sizeY` from its corner), not blocked, and
   * with no wall between them and it. Near isn't enough: a wheel through a wall is one tile off and can't be reached.
   */
  function frontOf(object) {
    const width = object.sizeX ?? 1;
    const length = object.sizeY ?? 1;
    const tiles = [];
    for (let x = object.x - 1; x <= object.x + width; x++) {
      for (let y = object.y - 1; y <= object.y + length; y++) {
        const besideX = x < object.x || x >= object.x + width;
        const besideY = y < object.y || y >= object.y + length;
        if (besideX === besideY) continue;
        if (getFlag(x, y, object.z) & BLOCKED) continue;
        // Towards the object: the wall on this tile's side facing it, and on the object's tile facing back.
        const [here, there, dx, dy] = x < object.x ? ["east", "west", 1, 0] : x >= object.x + width ? ["west", "east", -1, 0]
          : y < object.y ? ["north", "south", 0, 1] : ["south", "north", 0, -1];
        if ((getFlag(x, y, object.z) & WALL[here]) || (getFlag(x + dx, y + dy, object.z) & WALL[there])) continue;
        tiles.push({ x, y, z: object.z });
      }
    }
    return tiles;
  }

  /** Walks the player to a tile the object is worked from (the nearest one with a way there, doors opened). */
  async function walkToObject(job, object, { far = false } = {}) {
    const fronts = frontOf(object);
    const standingOn = () => {
      const here = tileOf(job.player.getLocation());
      return fronts.some((tile) => tile.x === here.x && tile.y === here.y && tile.z === here.z);
    };
    if (fronts.length === 0) return walk(job, object, 1, { far });
    if (standingOn()) return "arrived";
    const here = tileOf(job.player.getLocation());
    for (const tile of [...fronts].sort((a, b) => chebyshev(a, here) + Math.abs(a.z - here.z) * 15 - chebyshev(b, here) - Math.abs(b.z - here.z) * 15)) {
      const went = await walk(job, tile, 0, { far });
      if (went === "stopped") return went;
      if (standingOn()) return "arrived";
    }
    return "The way there is blocked.";
  }

  // Server custom (kofi, 2026-11-27, Fable watchdog; Kofi: "its okay if you need to change the auto skill agent this one
  // time, just try not to edit nothing to break it"): a walking route between two tiles for a walker who is not in the
  // world (the bots' near mode: where a background bot is on its way between two jobs). ADDITIVE AND READ ONLY: nothing
  // above calls it and it changes nothing the walker uses. It runs the planner's own search over the same collision, map
  // doors and fixed transports, kept to what is done on foot (a door, a gate, a stile, stairs: nothing that moves the
  // walker more than PAPER_HOP tiles), with no requirement checks, no travel networks, and none of the walker's memory
  // read or written (no plan cache, no failed-goal memory, no bad-transport list). `viewer` (a player in the world) only
  // lends the map doors' definitions their view; the search stops if they leave. Resolves to the tiles along the route,
  // one every `every` tiles as [x, y, z], or null when there is no way within `budget` (never throws).
  const PAPER_HOP = 10;
  async function planPaper(viewer, from, goal, { reach = 3, budget = 40000, every = 6 } = {}) {
    try {
      if (!routes || !table?.index || !viewer || !from || !goal) return null;
      const start = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z ?? 0), area: null };
      const to = { x: Math.floor(goal.x), y: Math.floor(goal.y), z: Math.floor(goal.z ?? 0) };
      if (![start.x, start.y, start.z, to.x, to.y, to.z].every(Number.isFinite)) return null;
      const onFoot = (transport) => !Array.isArray(transport?.from) || !Array.isArray(transport?.to)
        || Math.max(Math.abs(transport.from[0] - transport.to[0]), Math.abs(transport.from[1] - transport.to[1])) <= PAPER_HOP;
      const none = [];
      const edgesAt = new Map();
      const transportsAt = (x, y, z) => {
        const slot = routes.key(x, y, z);
        const known = edgesAt.get(slot);
        if (known) return known;
        const fixed = table.index.get(slot);
        const edges = fixed ? fixed.filter((edge) => Array.isArray(edge?.to) && !actions.supports(edge)) : none;
        edgesAt.set(slot, edges);
        return edges;
      };
      const door = doorAt(viewer, null);
      const route = await routes.planTravelAsync({
        getFlag: (x, y, z) => getFlag(x, y, z, null, true),
        transportsAt,
        doorAt: (x, y, z, otherX, otherY) => {
          try { return door(x, y, z, otherX, otherY); } catch { return null; }
        },
        usable: (transport) => onFoot(transport) && !unrideable(transport, true, to),
        from: start, to, goalReach: Math.max(0, Number(reach) || 0),
        maxExpansions: Math.max(1000, Math.min(Number(budget) || 40000, MAX_EXPANSIONS)),
        stopped: () => viewer.isRegistered?.() === false,
        costOfTransport: routes.walkingTransportCost,
      });
      const steps = route?.steps;
      if (!Array.isArray(steps) || steps.length < 2) return null;
      const stride = Math.max(1, Math.floor(Number(every) || 6), Math.ceil(steps.length / 160));
      const tiles = [];
      for (let i = 0; i < steps.length; i++) {
        if (i % stride === 0 || i === steps.length - 1 || steps[i].z !== steps[i - 1]?.z) tiles.push([steps[i].x, steps[i].y, steps[i].z]);
      }
      return tiles;
    } catch (error) {
      console.warn(`[tsps-autoskill] paper route failed: ${error?.message ?? error}`);
      return null;
    }
  }

  return { teleports, walk, preflight, walkToObject, walkToNpc, planNearest, leaveUpperFloor, settle, getFlag, planPaper, available: () => Boolean(routes) };
}

module.exports = { createTravel };
