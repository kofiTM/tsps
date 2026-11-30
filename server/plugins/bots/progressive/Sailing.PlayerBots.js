"use strict";
/**
 * Live Sailing for progressive bots (server custom, kofi, 2026-11-26, Fable watchdog). Kofi: "implement sailing to the
 * live world", then "get it all done": upgrades, loot and real steering. Shipwreck salvaging, the way Sailing is
 * trained from level 15.
 *
 * A bot with 15+ Sailing (the Living World trains the first levels) owns a boat moored at The Pandemonium: a raft, a
 * skiff from SKIFF_LEVEL, a sloop from SLOOP_LEVEL (given, not charged yet). Before each trip the best salvaging hook
 * its level allows is built on it, and a salvaging station where the boat has room for one. It goes to The
 * Pandemonium's dock (teleported), boards, and SAILS to a raised shipwreck its level allows when one is within
 * STEER_TILES: the helm's heading and full sail, the server's own boat movement. There it salvages with Auto-skill's
 * salvaging job (managed, key "salvage:boat": the server's reel-in chance and XP; with a station that job sorts the
 * salvage into loot). When the wreck sinks it sails to the next. A full bag: loot is banked ashore (station), or the
 * salvage goes overboard (no station). After TRIP_MS it sails back to its mooring and steps ashore.
 *
 * Fallback, as in the first version: when no wreck is near enough, or the boat makes no headway (land in the way), the
 * boat is moored beside the wreck (a docked boat keeps its place at sea, Sailing.board puts it back there).
 * Not in the live world: port tasks, charting, trials, crew and sea combat (Living World, Minigames.Living.js).
 *
 * The server's modules are loaded 90 s after start, never while plugins load (that broke Construction at 03:27).
 */
const path = require("path");

const DOCK = "the_pandemonium";
const MAX_BOTS = 12; // 6 until 2026-11-27 (near mode: more boats may be in front of a player)
const MIN_LEVEL = 15;
const SKIFF_LEVEL = 30;
const SLOOP_LEVEL = 55;
const TRIP_MS = 12 * 60 * 1000;
const PHASE_MS = 3 * 60 * 1000;
const STEER_TILES = 170;
const STALL_MS = 20000;
const ARRIVE_TILES = 5;
const FINE = 128;
// Where the boat is moored round a wreck (tiles from it) when it can't sail there: inside a hook's reach of 8.
const OFFSETS = [[-5, 0], [5, 0], [0, -5], [0, 5], [-4, -4], [4, 4], [-4, 4], [4, -4], [-6, 2], [6, -2], [2, 6], [-2, -6]];
const BOAT_TYPES = ["raft", "skiff", "sloop"];
const ABOARD_ATTRIBUTE = "bot:aboard";

function createLiveSailing({ core, api, log, addLog, noteProblem }) {
  const { Skill, Location } = core;
  const createdAt = Date.now();
  const root = path.join(__dirname, "..", "..", "..");
  let EarnedGear = null;
  try {
    EarnedGear = require("../lib/EarnedGear.PlayerBots");
  } catch {
    EarnedGear = null;
  }
  let mods = null;
  let loadTriedAt = 0;
  function load() {
    if (mods) return mods;
    const now = Date.now();
    if (now - createdAt < 90000 || now - loadTriedAt < 60000) return null;
    loadTriedAt = now;
    try {
      const sailingDir = path.join(root, "src", "main", "typescript", "elvarg", "game", "content", "sailing");
      const { Sailing } = require(path.join(sailingDir, "Sailing"));
      const { BoatMoveMode } = require(path.join(sailingDir, "Boat"));
      const { angleFromCoordDelta } = require(path.join(sailingDir, "HeadingUtils"));
      const { CacheDefinitions } = require(path.join(root, "src", "main", "typescript", "elvarg", "game", "cache", "CacheDefinitions"));
      const Facilities = require(path.join(root, "plugins", "skills", "sailing", "BoatFacilities.Sailing"));
      const Wrecks = require(path.join(root, "plugins", "skills", "sailing", "Shipwrecks.Salvaging"));
      const Content = require(path.join(root, "plugins", "skills", "sailing", "SailingContent.Sailing"));
      const Varbits = require(path.join(root, "plugins", "skills", "sailing", "BoatVarbits.Sailing"));
      if (typeof Sailing?.board !== "function" || typeof Wrecks?.all !== "function" || !Sailing.getDock(DOCK)) throw new Error("Sailing isn't ready");
      mods = { Sailing, BoatMoveMode, angleFromCoordDelta, CacheDefinitions, Facilities, Wrecks, Content, Varbits };
      // Sea charting (kofi, 2026-11-27): the plugin's own charting, for bots that chart (run.mode "charting").
      // Port tasks (kofi, 2026-11-27: "Real courier tasks: take one from the board, load the crates, deliver to the ledger").
      try {
        const dir = path.join(root, "plugins", "skills", "sailing", "porttasks");
        mods.Ports = { Common: require(path.join(dir, "Common.PortTasks")), Board: require(path.join(dir, "Board.PortTasks")),
          Ledger: require(path.join(dir, "Ledger.PortTasks")) };
      } catch {
        mods.Ports = null;
      }
      // Crew (kofi, 2026-11-27: "Crew: hire them and put them on stations"): the plugin's own crew state and jobs.
      try {
        const dir = path.join(root, "plugins", "skills", "sailing", "crew");
        mods.Crew = { Common: require(path.join(dir, "Common.Crew")), Assign: require(path.join(dir, "Assign.Crew")) };
      } catch {
        mods.Crew = null;
      }
      try {
        mods.Charting = require(path.join(root, "plugins", "skills", "sailing", "charting", "Common.Charting"));
      } catch {
        mods.Charting = null;
      }
      log("progressive_sailing_ready", { dock: DOCK, wrecks: Wrecks.all().length, steering: typeof angleFromCoordDelta === "function" && BoatMoveMode != null });
    } catch (error) {
      log("progressive_sailing_failed", { phase: "load", why: String(error?.message ?? error) });
    }
    return mods;
  }
  const ready = () => Boolean(load());
  const active = new Map(); // bot name -> player
  const liveCount = () => {
    let count = 0;
    for (const [name, player] of active) {
      if (player?.isRegistered?.()) count++;
      else active.delete(name);
    }
    return count;
  };
  const levelOf = (player) => player.getSkillManager().getCurrentLevel(Skill.SAILING);
  const xpOf = (player) => Number(player.getSkillManager().getExperience?.(Skill.SAILING) ?? 0);
  const managed = (player, action, options = {}) => {
    const request = { ...options, action, player };
    api.emitCustomEvent("autoskill:managed-work", request);
    return request;
  };

  /** Whether this bot may start a sailing trip now. */
  function available(player) {
    if (!ready()) return false;
    const name = String(player.getUsername?.() ?? "").toLowerCase();
    if (!active.has(name) && liveCount() >= MAX_BOTS) return false;
    return levelOf(player) >= MIN_LEVEL && levelOf(player) < 99;
  }

  const rowName = (row) => String(mods.CacheDefinitions.getDbRow(row)?.string(mods.Facilities.FACILITY.name) ?? "");
  const rowLevel = (row) => {
    try {
      return Number(mods.Facilities.facilityRequirements(row)?.sailing) || 1;
    } catch {
      return 1;
    }
  };
  /** The best row matching `pattern` this boat type can take at `level`: { hotspot, row, name } or null. */
  function bestSpot(type, pattern, level, notHotspot = -1) {
    let best = null;
    for (const hotspot of mods.Facilities.hotspotsOf(type)) {
      if (hotspot.id === notHotspot) continue;
      hotspot.allowed.forEach((row, index) => {
        if (!pattern.test(rowName(row))) return;
        const need = rowLevel(row);
        // The lowest tier always counts (a first hook), a better one from its Sailing level.
        const lowest = !hotspot.allowed.slice(0, index).some((other) => pattern.test(rowName(other)));
        if (need > level && !lowest) return;
        if (!best || need > best.need) best = { hotspot: hotspot.id, row, name: rowName(row), need };
      });
      if (best) break;
    }
    return best;
  }
  // Paying for upgrades (kofi's Sailing list, 2026-11-27: "Paying for boats and upgrades with the bot's coins"). What a
  // facility is built from (the cache's own materials for it) is bought at guide price out of the bot's coins, bag and
  // bank, keeping UPGRADE_RESERVE; an ironman must own the materials themselves, and they are used up. A boat's first
  // hook, lowest tier, stays free (a bot with nothing could never start). true = paid, or nothing to pay; false = it
  // can't yet, the upgrade waits for a later trip. Any error here builds as before this change, so trips never stop on it.
  const UPGRADE_RESERVE = 20000;
  const COINS_ID = 995;
  function payForFacility(player, row, run) {
    try {
      const materials = mods.Facilities.facilityRequirements(row)?.materials ?? [];
      if (!materials.length || !EarnedGear?.total || !EarnedGear?.takeSome) return true;
      if (EarnedGear.isIron?.(player)) {
        if (!materials.every(([id, amount]) => EarnedGear.total(player, Number(id)) >= Number(amount))) return false;
        for (const [id, amount] of materials) EarnedGear.takeSome(player, Number(id), Number(amount));
        return true;
      }
      let cost = 0;
      for (const [id, amount] of materials) cost += (Number(core.ItemDefinition?.forId?.(Number(id))?.getGuidePrice?.()) || 0) * (Number(amount) || 0);
      cost = Math.ceil(cost);
      if (!(cost > 0)) return true;
      if (EarnedGear.total(player, COINS_ID) < cost + UPGRADE_RESERVE) return false;
      EarnedGear.takeSome(player, COINS_ID, cost);
      run.spent = (run.spent ?? 0) + cost;
      return true;
    } catch {
      return true;
    }
  }
  const wantedType = (level) => (level >= SLOOP_LEVEL ? "sloop" : level >= SKIFF_LEVEL ? "skiff" : "raft");
  /** Its boat for this trip, with the best hook (and a station) its level allows built on it; null with run.why. */
  function boatFor(player, run) {
    const { Sailing, Facilities, Content, Varbits } = mods;
    const level = levelOf(player);
    const state = player.getSailing();
    const afloat = () => state.boats.filter((boat) => boat.location.kind !== "sunk");
    // The biggest type its level allows that takes a hook, given if it has none of it (or of anything bigger).
    const wanted = BOAT_TYPES.slice(0, BOAT_TYPES.indexOf(wantedType(level)) + 1).reverse().find((type) => bestSpot(type, /salvaging hook/i, level));
    if (!wanted) { run.why = "no boat type takes a salvaging hook"; return null; }
    const rank = (boat) => BOAT_TYPES.indexOf(boat.type);
    let boat = afloat().filter((each) => bestSpot(each.type, /salvaging hook/i, level)).sort((a, b) => rank(b) - rank(a))[0] ?? null;
    if (!boat || rank(boat) < BOAT_TYPES.indexOf(wanted)) {
      const given = Sailing.giveBoat(player, wanted, DOCK, Content.randomBoatName?.() ?? [0, 0, 0]);
      if (given) {
        boat = given;
        run.newBoat = wanted;
        run.told = false;
      } else if (!boat) {
        run.why = "it can't own another boat";
        return null;
      }
    }
    const built = [];
    const hook = bestSpot(boat.type, /salvaging hook/i, level);
    if (hook && Facilities.facilityAt(boat, hook.hotspot) !== hook.row) {
      // A boat with no hook gets the lowest tier free; the best hook its level allows is paid for (payForFacility).
      const bare = Facilities.facilityAt(boat, hook.hotspot) === undefined;
      const lowest = bare ? bestSpot(boat.type, /salvaging hook/i, 1) : null;
      const free = Boolean(lowest && lowest.hotspot === hook.hotspot && lowest.row === hook.row);
      if (free || payForFacility(player, hook.row, run)) {
        Facilities.setFacility(boat, hook.hotspot, hook.row);
        built.push(hook.name);
      } else if (lowest && lowest.hotspot === hook.hotspot) {
        Facilities.setFacility(boat, lowest.hotspot, lowest.row);
        built.push(lowest.name);
        run.waits = hook.name;
      } else {
        run.waits = hook.name;
      }
    }
    const station = bestSpot(boat.type, /^salvaging station$/i, level, hook?.hotspot ?? -1);
    if (station && rowLevel(station.row) <= level && Facilities.facilityAt(boat, station.hotspot) !== station.row) {
      if (payForFacility(player, station.row, run)) {
        Facilities.setFacility(boat, station.hotspot, station.row);
        built.push(station.name);
      } else {
        run.waits = run.waits ? `${run.waits}, ${station.name}` : station.name;
      }
    }
    // The hook it really has (a better one it can't pay for yet waits).
    const hookRow = hook ? Facilities.facilityAt(boat, hook.hotspot) : undefined;
    run.hook = hookRow !== undefined ? rowName(hookRow) || hook.name : null;
    run.station = Boolean(station && Facilities.facilityAt(boat, station.hotspot) === station.row);
    if (built.length) run.built = built;
    try {
      Varbits.sendBoatVarbits?.(player);
    } catch {
      // only the client's view of the boat
    }
    return boat;
  }
  /** Raised wrecks its level allows: the best type first, the nearest to `from` (a tile) first among them. */
  function wrecksFor(player, tried, from) {
    const { Wrecks } = mods;
    const level = levelOf(player);
    const open = Wrecks.all().filter((wreck) => wreck.raised && (Wrecks.wreckType(wreck.type)?.level ?? 99) <= level
      && !tried.has(`${wreck.x},${wreck.y}`));
    const far = (wreck) => Math.max(Math.abs(wreck.x - from.x), Math.abs(wreck.y - from.y));
    // What it can sail to comes first; among those, and among the rest, the best type and then the nearest.
    const typeLevel = (wreck) => Wrecks.wreckType(wreck.type)?.level ?? 0;
    return open.sort((a, b) => Number(far(a) > STEER_TILES) - Number(far(b) > STEER_TILES) || typeLevel(b) - typeLevel(a) || far(a) - far(b));
  }
  // --- a way over water (kofi, 2026-11-26: real steering). The boat can't cross land, and a straight heading from The
  // Pandemonium's mooring runs into the island: a breadth-first search over a grid of GRID-tile steps, a node open when
  // the sea is sailable all round it (room for the hull), gives the waypoints the helm is pointed at one after another.
  const GRID = 4;
  const CLEAR = 5;
  const sailable = (x, y, level) => {
    try {
      return core.BoatManager?.isSailable?.(x, y, level) === true;
    } catch {
      return false;
    }
  };
  const openSea = (x, y, level, clear = CLEAR) => {
    for (const dx of [-clear, 0, clear]) for (const dy of [-clear, 0, clear]) if (!sailable(x + dx, y + dy, level)) return false;
    return true;
  };
  /** Waypoints (tiles) from `from` to within `reach` of `to`, or null when there is no way over water. */
  function route(from, to, reach, level = 0) {
    const pad = 64;
    const minX = Math.min(from.x, to.x) - pad, maxX = Math.max(from.x, to.x) + pad;
    const minY = Math.min(from.y, to.y) - pad, maxY = Math.max(from.y, to.y) + pad;
    const key = (x, y) => `${x},${y}`;
    const start = { x: from.x, y: from.y };
    const cameFrom = new Map([[key(start.x, start.y), null]]);
    const queue = [start];
    let found = null;
    for (let head = 0; head < queue.length && queue.length < 20000; head++) {
      const node = queue[head];
      if (cheb(node, to) <= Math.max(reach, GRID)) { found = node; break; }
      for (const [dx, dy] of [[GRID, 0], [-GRID, 0], [0, GRID], [0, -GRID], [GRID, GRID], [GRID, -GRID], [-GRID, GRID], [-GRID, -GRID]]) {
        const x = node.x + dx, y = node.y + dy;
        if (x < minX || x > maxX || y < minY || y > maxY || cameFrom.has(key(x, y))) continue;
        // Beside where it starts and where it is going there is a wreck or a dock in the way of full sea room (07:48:
        // "no way over water" from beside one wreck to the next): 2 tiles of room there, CLEAR on the open sea.
        const clear = cheb({ x, y }, start) <= 10 || cheb({ x, y }, to) <= 10 ? 2 : CLEAR;
        if (!openSea(x, y, level, clear) || !openSea(node.x + dx / 2, node.y + dy / 2, level, clear)) continue;
        cameFrom.set(key(x, y), node);
        queue.push({ x, y });
      }
    }
    if (!found) return null;
    const path = [];
    for (let node = found; node; node = cameFrom.get(key(node.x, node.y))) path.unshift(node);
    path.shift(); // where it is
    return path;
  }
  const tileOfBoat = (instance) => ({ x: Math.floor(instance.fineX / FINE), y: Math.floor(instance.fineY / FINE) });
  const cheb = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

  function activityFor(record) {
    const runs = new WeakMap();
    const name = String(record.profile.name).toLowerCase();
    const stopBoat = (player) => {
      const instance = mods?.Sailing.instanceAboard(player);
      if (instance) instance.moveMode = mods.BoatMoveMode.Stopped;
    };
    /** Off the boat (it stays where it is), at The Pandemonium's landing. */
    const ashore = (player) => {
      try {
        if (mods?.Sailing.instanceAboard(player)) {
          managed(player, "stop");
          stopBoat(player);
          mods.Sailing.disembark(player, DOCK);
        }
      } catch (error) {
        log("progressive_sailing_failed", { bot: record.profile.name, phase: "ashore", why: String(error?.message ?? error) });
      }
      player.setAttribute?.(ABOARD_ATTRIBUTE, false);
    };
    /** What it brought back goes to its bank; its own things stay. */
    const bankLoot = (player, run) => {
      if (!EarnedGear?.bankAll || !run?.keep) return 0;
      let banked = 0;
      for (const item of [...player.getInventory().getItems()]) {
        const id = item?.getId?.();
        if (!Number.isInteger(id) || id < 0 || run.keep.has(id)) continue;
        try {
          banked += player.getInventory().getAmount(id);
          EarnedGear.bankAll(player, id);
        } catch {
          // stays in its bag
        }
      }
      player.getInventory().refreshItems?.();
      return banked;
    };
    const end = (player, run, result, why) => {
      ashore(player);
      // Its boat is back at its mooring for the next trip (and for boarding by hand).
      try {
        const boat = run?.slot !== undefined ? player.getSailing().boats.find((each) => each.slot === run.slot) : null;
        if (boat && boat.location.kind === "docked") boat.location = { kind: "docked", dock: DOCK };
      } catch {
        // it stays where it was left
      }
      if (run) run.loot = (run.loot ?? 0) + bankLoot(player, run);
      const gained = Math.round(xpOf(player) - (run?.startXp ?? xpOf(player)));
      if (result === "failed") {
        addLog?.(record.profile, `Gave up on sailing (${why})`);
        log("progressive_sailing_failed", { bot: record.profile.name, phase: run?.phase ?? null, why, xp: gained });
        noteProblem?.(record, "quest_failed", { why: `live sailing: ${why}`, quest: "live_sailing", step: run?.phase ?? null });
      } else {
        addLog?.(record.profile, run?.mode === "voyage" ? `Sailed ${run.legs ?? 0} legs between ports (${run.what}${run.courier ? `, ${run.tasks ?? 0} delivered` : ""}): +${gained.toLocaleString("en-GB")} Sailing XP` : run?.mode === "charting" ? `Charted ${run.charted ?? 0} spots at sea from its boat: +${gained.toLocaleString("en-GB")} Sailing XP` : `Salvaged shipwrecks from its boat: +${gained.toLocaleString("en-GB")} Sailing XP${run?.loot ? `, ${run.loot} items of loot banked` : ""}`);
        log("progressive_sailing_done", { bot: record.profile.name, xp: gained, wrecks: run?.wrecks ?? 0, level: levelOf(player), boat: run?.type ?? null,
          mode: run?.mode ?? "salvaging", tasks: run?.tasks ?? 0, legs: run?.legs ?? 0, charted: run?.charted ?? 0, hook: run?.hook ?? null, station: run?.station === true, sailed: run?.sailed ?? 0, moored: run?.moored ?? 0, loot: run?.loot ?? 0, home: run?.home ?? null });
      }
      runs.delete(player);
      active.delete(name);
      record.questStep = null;
      return result;
    };
    const enter = (run, phase, nowMs) => {
      run.phase = phase;
      run.since = nowMs;
      run.best = Infinity;
      run.bestAt = nowMs;
      run.path = null;
      record.questStep = `Sailing: ${phase}`;
    };
    /** Steers towards `to` (a tile): "arrived" within `reach`, "stalled" with no headway for STALL_MS, else "sailing". */
    const steer = (player, run, to, reach, nowMs) => {
      const instance = mods.Sailing.instanceAboard(player);
      if (!instance) return "stalled";
      const at = tileOfBoat(instance);
      const distance = cheb(at, to);
      if (distance <= reach) {
        instance.moveMode = mods.BoatMoveMode.Stopped;
        run.path = null;
        return "arrived";
      }
      // The way over water, found once for this leg; no way is a stall (the caller moors beside the wreck instead).
      if (!run.path || run.pathTo !== `${to.x},${to.y}`) {
        run.path = route(at, to, reach, instance.level ?? 0);
        run.pathTo = `${to.x},${to.y}`;
        if (!run.path) {
          instance.moveMode = mods.BoatMoveMode.Stopped;
          run.stallWhy = "no way over water";
          return "stalled";
        }
      }
      while (run.path.length > 1 && cheb(at, run.path[0]) <= 3) run.path.shift();
      const next = run.path.length > 1 ? run.path[0] : to;
      const left = run.path.length * GRID + cheb(at, next);
      if (left < run.best) { run.best = left; run.bestAt = nowMs; run.progress = true; }
      if (nowMs - run.bestAt > STALL_MS) {
        instance.moveMode = mods.BoatMoveMode.Stopped;
        run.stallWhy = "no headway";
        run.path = null;
        return "stalled";
      }
      instance.heading = mods.angleFromCoordDelta(next.x - at.x, next.y - at.y);
      instance.moveMode = distance <= reach + 6 ? mods.BoatMoveMode.Half : mods.BoatMoveMode.Full;
      return "sailing";
    };
    /** The boat moored beside `wreck` and boarded there (the first version's way). True once aboard. */
    const moorBeside = (player, run, boat, wreck) => {
      run.offset = (run.offset ?? 0) + 1;
      const [dx, dy] = OFFSETS[run.offset % OFFSETS.length];
      if (run.offset % OFFSETS.length === 0) run.tried.add(`${wreck.x},${wreck.y}`);
      boat.location = { kind: "docked", dock: DOCK,
        at: { fineX: (wreck.x + dx) * FINE + FINE / 2, fineY: (wreck.y + dy) * FINE + FINE / 2, level: wreck.z ?? 0, angle: 0 } };
      const refusal = mods.Sailing.board(player, DOCK, boat.slot);
      if (refusal) {
        run.why = String(refusal);
        boat.location = { kind: "docked", dock: DOCK };
        return false;
      }
      run.moored = (run.moored ?? 0) + 1;
      return true;
    };
    const action = {
      id: "live_sailing",
      update(ctx) {
        const { player, nowMs } = ctx;
        if (!ready()) return "failed";
        if (player.getHitpoints?.() <= 0) return "running";
        const { Sailing, Wrecks } = mods;
        let run = runs.get(player);
        if (!run) {
          run = { startXp: xpOf(player), startedAt: nowMs, tried: new Set(), wrecks: 0, lastXp: xpOf(player), lastXpAt: nowMs };
          runs.set(player, run);
          active.set(name, player);
          enter(run, "going to The Pandemonium", nowMs);
        }
        try {
          const dock = Sailing.getDock(DOCK);
          const mooring = { x: Math.floor(dock.mooring.fineX / FINE), y: Math.floor(dock.mooring.fineY / FINE) };
          if (run.phase === "going to The Pandemonium") {
            if (Sailing.instanceAboard(player)) ashore(player);
            player.setAttribute?.(ABOARD_ATTRIBUTE, true);
            player.moveTo(new Location(dock.landing.x, dock.landing.y, dock.landing.z ?? 0));
            run.keep = new Set(player.getInventory().getItems().map((item) => item?.getId?.()).filter((id) => Number.isInteger(id) && id >= 0));
            enter(run, "boarding", nowMs);
            run.progress = true;
            return "running";
          }
          if (run.phase === "boarding") {
            if (nowMs - run.since < 2400) return "running";
            if (nowMs - run.since > PHASE_MS) return end(player, run, "failed", run.why ?? "couldn't moor by a shipwreck");
            player.setAttribute?.(ABOARD_ATTRIBUTE, true);
            const boat = boatFor(player, run);
            if (!boat) return end(player, run, "failed", run.why ?? "no boat");
            run.slot = boat.slot;
            run.type = boat.type;
            // Its crew, hired and given their stations before it boards (once a trip).
            if (!run.crewed) {
              run.crewed = true;
              try {
                const kind = run.mode ?? (record.nearSea?.kind === "voyage" || record.nearSea?.kind === "charting" ? record.nearSea.kind : "salvaging");
                const crew = crewUp(player, boat, run, kind);
                if (crew?.hired.length) addLog?.(record.profile, `Hired crew: ${crew.hired.join(", ")}`);
                if (crew?.crew) {
                  log("progressive_sailing_crew", { bot: record.profile.name, boat: boat.type, level: levelOf(player), hired: crew.hired, crew: crew.crew,
                    aboard: crew.aboard, stationed: crew.stationed, hook: run.crewHook ?? null, trip: kind });
                }
              } catch (error) {
                log("progressive_sailing_failed", { bot: record.profile.name, phase: "crew", why: String(error?.message ?? error) });
              }
            }
            if (run.newBoat && !run.told) {
              run.told = true;
              addLog?.(record.profile, `Got a ${run.newBoat}, moored at The Pandemonium`);
              log("progressive_sailing_boat", { bot: record.profile.name, type: run.newBoat, hook: run.hook ?? null, station: run.station });
            }
            if (run.built) {
              addLog?.(record.profile, `Built on its ${boat.type}: ${run.built.join(", ").toLowerCase()}${run.spent ? ` (materials ${run.spent.toLocaleString("en-GB")} coins)` : ""}`);
              log("progressive_sailing_upgrade", { bot: record.profile.name, boat: boat.type, built: run.built, level: levelOf(player), spent: run.spent ?? 0, waits: run.waits ?? null });
              run.built = null;
            }
            // Sea charting (kofi, 2026-11-27: "work on them being able to do the other tasks so i can see them doing it"):
            // a bot whose background job was charting the seas charts for real: its boat is moored beside the nearest
            // plain chart spot it hasn't charted, then it sails from spot to spot and charts each (the plugin's own
            // charting: the Captain's log, the XP, the sea and ocean bonuses) until the trip's time is up.
            if (record.nearSea?.kind === "voyage" && record.nearSea.to) {
              // Mid-voyage: on its boat at the open sea nearest where it was on paper, under sail for its destination.
              const hint = record.nearSea;
              record.nearSea = null;
              const start = seaNear(hint.x, hint.y);
              if (!start) return end(player, run, "failed", "no open sea where its voyage was");
              boat.location = { kind: "docked", dock: DOCK, at: { fineX: start.x * FINE + FINE / 2, fineY: start.y * FINE + FINE / 2, level: 0, angle: 0 } };
              const refusal = Sailing.board(player, DOCK, boat.slot);
              if (refusal) {
                boat.location = { kind: "docked", dock: DOCK };
                return end(player, run, "failed", String(refusal));
              }
              run.mode = "voyage";
              run.what = hint.what ?? "a voyage";
              run.target = { x: hint.to[0], y: hint.to[1], z: 0 };
              run.port = hint.to[2] ?? null;
              // A courier: the task it is carrying is a real one, taken from the board of the port it left.
              if (run.what === "a courier task" && mods.Ports && hint.from) {
                try {
                  const held = courierHeld(player).find((each) => each.task.destination === run.port && (each.slot.taken ?? 0) >= (each.task.amount ?? 1));
                  const task = held?.task ?? courierAccept(player, hint.from, run.port);
                  if (task) addLog?.(record.profile, `Courier task: ${task.name} (${task.amount ?? 1} crate${(task.amount ?? 1) === 1 ? "" : "s"})`);
                  run.courier = true;
                } catch (error) {
                  log("progressive_sailing_failed", { bot: record.profile.name, phase: "courier", why: String(error?.message ?? error) });
                }
              }
              enter(run, "voyage", nowMs);
              run.progress = true;
              return "running";
            }
            if (record.nearSea?.kind === "charting" && mods.Charting) run.mode = "charting";
            if (run.mode === "charting") {
              const from = record.nearSea ?? run.chartFrom ?? mooring;
              record.nearSea = null;
              const spot = chartSpotsFor(player, run.tried, from)[0];
              if (!spot) return end(player, run, run.charted ? "success" : "failed", "no chart spot left to chart");
              const beside = { x: spot.location[0], y: spot.location[1], z: 0 };
              if (!moorBeside(player, run, boat, beside)) return "running";
              run.chartFrom = beside;
              run.spot = spot.uid;
              run.target = beside;
              enter(run, "charting", nowMs);
              run.progress = true;
              return "running";
            }
            // Near mode: came in for a player out at sea: the raised wreck nearest that place, moored beside it at once.
            const hint = record.nearSea ?? null;
            record.nearSea = null;
            const far = (each) => Math.max(Math.abs(each.x - hint.x), Math.abs(each.y - hint.y));
            const hinted = hint ? wrecksFor(player, run.tried, hint).sort((a, b) => far(a) - far(b))[0] ?? null : null;
            const wreck = hinted ?? wrecksFor(player, run.tried, mooring)[0];
            if (!wreck) {
              if (!run.tried.size) return end(player, run, "failed", `no raised shipwreck for Sailing ${levelOf(player)}`);
              run.tried.clear();
              return "running";
            }
            run.target = { x: wreck.x, y: wreck.y, z: wreck.z ?? 0 };
            run.wreck = `${wreck.x},${wreck.y}`;
            // Near enough to sail to, and not a wreck the boat already failed to reach: from its mooring, under sail.
            if (!hinted && !run.noSteer && cheb(mooring, wreck) <= STEER_TILES) {
              boat.location = { kind: "docked", dock: DOCK };
              const refusal = Sailing.board(player, DOCK, boat.slot);
              if (!refusal) {
                enter(run, "sailing to a shipwreck", nowMs);
                run.progress = true;
                return "running";
              }
              run.why = String(refusal);
            }
            if (!moorBeside(player, run, boat, wreck)) return "running";
            enter(run, "salvaging", nowMs);
            run.progress = true;
            return "running";
          }
          if (run.phase === "sailing to a shipwreck") {
            if (!Sailing.instanceAboard(player)) return end(player, run, "failed", "it is no longer on its boat");
            const wreck = Wrecks.all().find((each) => each.raised && `${each.x},${each.y}` === run.wreck);
            // The wreck sank on the way, or the boat makes no headway: another wreck, moored beside it if need be.
            const state = wreck ? steer(player, run, run.target, ARRIVE_TILES, nowMs) : "gone";
            if (state === "sailing") return "running";
            if (state === "arrived") {
              run.sailed = (run.sailed ?? 0) + 1;
              enter(run, "salvaging", nowMs);
              run.progress = true;
              return "running";
            }
            if (state === "stalled") {
              run.noSteer = true;
              run.stalls = (run.stalls ?? 0) + 1;
              log("progressive_sailing_stalled", { bot: record.profile.name, at: tileOfBoat(Sailing.instanceAboard(player)), to: run.target, why: run.stallWhy ?? null });
            } else {
              run.tried.add(run.wreck);
            }
            // Next: steer on from here when it can, else ashore and moored beside one.
            const here = tileOfBoat(Sailing.instanceAboard(player));
            const next = run.noSteer ? null : wrecksFor(player, run.tried, here).find((each) => cheb(here, each) <= STEER_TILES);
            if (next) {
              run.target = { x: next.x, y: next.y, z: next.z ?? 0 };
              run.wreck = `${next.x},${next.y}`;
              enter(run, "sailing to a shipwreck", nowMs);
              return "running";
            }
            ashore(player);
            enter(run, "boarding", nowMs);
            return "running";
          }
          if (run.phase === "voyage") {
            const instance = Sailing.instanceAboard(player);
            if (!instance) return end(player, run, "failed", "it is no longer on its boat");
            if (run.pauseUntil && nowMs < run.pauseUntil) return "running";
            const state = steer(player, run, run.target, 8, nowMs);
            if (state === "sailing") return "running";
            const here = tileOfBoat(instance);
            if (state === "arrived") {
              run.legs = (run.legs ?? 0) + 1;
              run.stalls = 0;
              // A leg sailed: Sailing XP by its length (an estimate: 4 XP a tile, as a courier task pays for its distance).
              let wantNext = null;
              let delivered = 0;
              if (run.courier && run.port) {
                try {
                  const result = courierAtPort(player, run.port);
                  delivered = result.delivered;
                  wantNext = result.next;
                  run.tasks = (run.tasks ?? 0) + delivered;
                } catch (error) {
                  log("progressive_sailing_failed", { bot: record.profile.name, phase: "courier", why: String(error?.message ?? error) });
                }
              }
              run.wantNext = wantNext;
              // No task paid for this leg: the estimate (not for couriers, whose XP is the task's own).
              if (!run.courier) {
                try { mods.Charting?.addXp?.(player, Math.max(40, Math.round((run.legTiles ?? 80) * 4))); } catch { /* no XP for this leg */ }
              }
              if (nowMs - run.startedAt > TRIP_MS) return end(player, run, "success");
              run.pauseUntil = nowMs + 6000;
            } else {
              run.stalls = (run.stalls ?? 0) + 1;
              log("progressive_sailing_stalled", { bot: record.profile.name, at: here, to: run.target, why: run.stallWhy ?? null, voyage: true });
              if (run.stalls >= 3) return end(player, run, run.legs ? "success" : "failed", "no way over water to its port");
            }
            // The next port: one in reach of here that isn't where it is.
            const reachable = portList().filter((port) => port.buoy && (Number(port.level) || 1) <= levelOf(player))
              .map((port) => ({ port, far: cheb(here, port.buoy) })).filter((each) => each.far >= 40 && each.far <= 160);
            const next = (state === "arrived" && run.wantNext ? reachable.find((each) => each.port.id === run.wantNext) : null)
              ?? reachable.sort(() => Math.random() - 0.5)[0];
            if (!next) return end(player, run, run.legs ? "success" : "failed", "no port in reach");
            run.target = { x: next.port.buoy.x, y: next.port.buoy.y, z: 0 };
            run.port = next.port.id;
            run.legTiles = next.far;
            enter(run, "voyage", nowMs);
            return "running";
          }
          if (run.phase === "charting") {
            const instance = Sailing.instanceAboard(player);
            if (!instance) return end(player, run, "failed", "it is no longer on its boat");
            if (nowMs - run.startedAt > TRIP_MS) return end(player, run, "success");
            if (run.pauseUntil && nowMs < run.pauseUntil) return "running";
            const spot = plainChartSpots().find((each) => each.uid === run.spot);
            const state = spot && !mods.Charting.isCharted(player, spot) ? steer(player, run, run.target, ARRIVE_TILES, nowMs) : "next";
            if (state === "sailing") return "running";
            if (state === "arrived") {
              try {
                player.performAnimation(new (mods.Charting.core().Animation)(13302));
                mods.Charting.complete(player, spot);
                run.charted = (run.charted ?? 0) + 1;
                run.progress = true;
              } catch (error) {
                log("progressive_sailing_failed", { bot: record.profile.name, phase: "charting", why: String(error?.message ?? error) });
              }
              run.tried.add(`${run.target.x},${run.target.y}`);
              run.pauseUntil = nowMs + 3000;
            } else if (state === "stalled") {
              run.tried.add(`${run.target.x},${run.target.y}`);
              log("progressive_sailing_stalled", { bot: record.profile.name, at: tileOfBoat(instance), to: run.target, why: run.stallWhy ?? null, charting: true });
            }
            const here = tileOfBoat(instance);
            const next = chartSpotsFor(player, run.tried, here).find((each) => cheb(here, { x: each.location[0], y: each.location[1] }) <= STEER_TILES);
            if (!next) return end(player, run, run.charted ? "success" : "failed", "no chart spot in reach");
            run.spot = next.uid;
            run.target = { x: next.location[0], y: next.location[1], z: 0 };
            enter(run, "charting", nowMs);
            return "running";
          }
          if (run.phase === "salvaging") {
            const xp = xpOf(player);
            if (xp !== run.lastXp) { run.lastXp = xp; run.lastXpAt = nowMs; run.progress = true; }
            const instance = Sailing.instanceAboard(player);
            if (!instance) return end(player, run, "failed", "it is no longer on its boat");
            if (nowMs - run.startedAt > TRIP_MS) {
              managed(player, "stop");
              if (run.noSteer || cheb(tileOfBoat(instance), mooring) > STEER_TILES) return end(player, run, "success");
              enter(run, "sailing home", nowMs);
              return "running";
            }
            const query = managed(player, "query");
            const inventory = player.getInventory();
            if (inventory.getFreeSlots() <= 1 && (!run.station || !query.running)) {
              if (run.station) {
                // Loot from the station: banked ashore, then back to the wrecks.
                managed(player, "stop");
                ashore(player);
                run.loot = (run.loot ?? 0) + bankLoot(player, run);
                enter(run, "boarding", nowMs);
                return "running";
              }
              // No station on this boat: the salvage goes overboard.
              for (const item of inventory.getItems()) {
                const id = item?.getId?.();
                if (Number.isInteger(id) && id >= 0 && !run.keep.has(id)) inventory.delete(id, inventory.getAmount(id));
              }
              inventory.refreshItems?.();
            }
            if (query.running) {
              if (nowMs - run.lastXpAt > PHASE_MS) {
                managed(player, "stop");
                run.tried.add(run.wreck);
                run.lastXpAt = nowMs;
                enter(run, "next wreck", nowMs);
              }
              return "running";
            }
            if (nowMs - run.since < 1800) return "running";
            const started = managed(player, "start", { key: "salvage:boat" });
            if (started.running) {
              if (!run.salvagedHere) { run.salvagedHere = true; run.wrecks++; }
              return "running";
            }
            // Nothing in reach (the wreck sank, or the hook can't reach from here): on to another.
            run.why = String(started.reason ?? "no wreck in reach");
            run.misses = (run.misses ?? 0) + 1;
            if (run.misses > 40) return end(player, run, run.wrecks > 0 ? "success" : "failed", run.why);
            run.salvagedHere = false;
            run.tried.add(run.wreck);
            enter(run, "next wreck", nowMs);
            return "running";
          }
          if (run.phase === "next wreck") {
            const instance = Sailing.instanceAboard(player);
            if (!instance) return end(player, run, "failed", "it is no longer on its boat");
            const here = tileOfBoat(instance);
            let next = run.noSteer ? null : wrecksFor(player, run.tried, here).find((each) => cheb(here, each) <= STEER_TILES);
            if (!next && !run.noSteer && run.tried.size) {
              run.tried.clear();
              next = wrecksFor(player, run.tried, here).find((each) => cheb(here, each) <= STEER_TILES);
            }
            if (next) {
              run.target = { x: next.x, y: next.y, z: next.z ?? 0 };
              run.wreck = `${next.x},${next.y}`;
              enter(run, "sailing to a shipwreck", nowMs);
              return "running";
            }
            ashore(player);
            enter(run, "boarding", nowMs);
            return "running";
          }
          if (run.phase === "sailing home") {
            if (!Sailing.instanceAboard(player)) return end(player, run, "success");
            const state = nowMs - run.since > PHASE_MS ? "stalled" : steer(player, run, mooring, 6, nowMs);
            if (state === "sailing") return "running";
            run.home = state === "arrived" ? "sailed" : "from the sea";
            return end(player, run, "success");
          }
        } catch (error) {
          return end(player, run, "failed", String(error?.message ?? error));
        }
        return end(player, run, "failed", `unknown phase ${run.phase}`);
      },
      stop(ctx) {
        ashore(ctx.player);
        runs.delete(ctx.player);
        active.delete(name);
        record.questStep = null;
      },
      madeProgress(ctx) {
        const run = runs.get(ctx.player);
        if (!run?.progress) return false;
        run.progress = false;
        return true;
      },
      describe(ctx) {
        const run = runs.get(ctx.player);
        return `live sailing: ${run?.phase ?? "starting"}${run?.why ? ` note=${run.why}` : ""}`;
      },
    };
    return { id: "live_sailing", label: "Sailing (salvaging)", resolver: false, resolves: null, mode: "questing", capacity: 100000, repeat: false,
      ephemeral: false, manual: true, failureCooldownMs: 30 * 60 * 1000, requires: [], setup: [], actions: [action], produces: [], site: null };
  }

  // --- Voyages (kofi, 2026-11-26: Zezima stuck on a Frost Dragons task, "this is where sailing comes into play") ---
  // Some monsters live on islands only a boat reaches (Frost dragons under Grimstone, Sailing 87). A bot whose task is
  // there takes its boat: the boat is moored at the island's port and the bot steps ashore there. The crossing itself
  // is not sailed tile by tile (hundreds of tiles of open sea): it is the same as a ferry's fade.
  let ports = null;
  let spawns = null;
  const portList = () => {
    if (!ports) {
      try {
        ports = require(path.join(root, "plugins", "skills", "sailing", "data", "sailing-ports.json")).filter((port) => port?.id && port.landing);
      } catch {
        ports = [];
      }
    }
    return ports;
  };
  /** Where the monsters of that name stand: the middle of their spawns, on the surface map (a cave's y less 6400). */
  function monsterSpot(monster) {
    if (!spawns) {
      try {
        spawns = require(path.join(root, "data", "definitions", "npc-spawns.json"));
      } catch {
        spawns = [];
      }
    }
    const want = String(monster ?? "").toLowerCase().replace(/s$/, "");
    if (!want) return null;
    const found = spawns.filter((spawn) => String(spawn.name ?? "").toLowerCase() === want);
    if (!found.length) return null;
    const x = Math.round(found.reduce((sum, spawn) => sum + spawn.x, 0) / found.length);
    const y = Math.round(found.reduce((sum, spawn) => sum + spawn.y, 0) / found.length);
    return { x, y: y >= 6400 ? y - 6400 : y, count: found.length };
  }
  /** The island port by those monsters (within 160 tiles), or null. */
  function portFor(monster) {
    const spot = monsterSpot(monster);
    if (!spot) return null;
    return portList().filter((port) => port.mooringPoint === true)
      .map((port) => ({ port, far: Math.max(Math.abs(port.landing.x - spot.x), Math.abs(port.landing.y - spot.y)) }))
      .filter((each) => each.far <= 160).sort((a, b) => a.far - b.far)[0]?.port ?? null;
  }
  /**
   * Takes the bot by its boat to the island its task's monsters are on. Returns { port, name } when it has landed there,
   * or { why } when it can't (no such island, its Sailing too low, no boat).
   */
  function voyageFor(player, monster, profile = null) {
    if (!ready()) return { why: "Sailing isn't ready" };
    const port = portFor(monster);
    if (!port) return { why: "no island port by them" };
    const level = levelOf(player);
    if (level < (Number(port.level) || 1)) return { why: `needs Sailing ${port.level} to sail to ${port.name ?? port.id}`, port: port.id };
    const { Sailing } = mods;
    if (!Sailing.getDock(port.id)) return { why: `${port.id} has no dock` };
    try {
      if (Sailing.instanceAboard(player)) Sailing.disembark(player, DOCK);
      const run = {};
      const boat = boatFor(player, run);
      if (!boat) return { why: run.why ?? "no boat" };
      boat.location = { kind: "docked", dock: port.id };
      const state = player.getSailing();
      state.activeBoatSlot = boat.slot;
      // It has moored there: what that unlocks is unlocked (the Grimstone Dungeon's fairy ring, DLP).
      const moored = (state.mooredDocks ??= []);
      if (!moored.includes(port.id)) moored.push(port.id);
      player.moveTo(new Location(port.landing.x, port.landing.y, port.landing.z ?? 0));
      try {
        mods.Varbits.sendBoatVarbits?.(player);
      } catch {
        // only the client's view
      }
      if (profile) addLog?.(profile, `Sailed its ${boat.type} to ${port.name ?? port.id} for its ${String(monster).toLowerCase()}`);
      log("progressive_sailing_voyage", { bot: player.getUsername?.(), to: port.id, monster, boat: boat.type, level });
      return { port: port.id, name: port.name ?? port.id };
    } catch (error) {
      log("progressive_sailing_failed", { bot: player.getUsername?.(), phase: "voyage", why: String(error?.message ?? error) });
      return { why: String(error?.message ?? error) };
    }
  }

  // Server custom (kofi, 2026-11-27, Fable watchdog): near mode at sea ("build loading in already at sea"). A background
  // bot on a Sailing job is placed at a raised shipwreck its level allows; when a player is near that wreck the bot logs in
  // (at The Pandemonium's landing, where every trip starts) and its first boarding moors its boat beside the wreck nearest
  // that place, so it is on its boat out at sea 2 or 3 seconds later (record.nearSea, used once).
  // --- crew (kofi, 2026-11-27: "Crew: hire them and put them on stations"). A bot hires every crewmate it qualifies
  // for (the plugin's own check: its Sailing level, quests, diaries) into its free crew slots (one from Sailing 40, up
  // to five at 95), without the meeting and the talk a player has with each. On a salvaging trip its boat gets a second
  // salvaging hook where it has the room, and its crew are stationed on the hooks they have the Deckhandiness for (not
  // the one the bot casts itself). The plugin brings them aboard a tick after boarding and starts them at their
  // stations: they salvage into the cargo hold and the captain gets a share of the XP. On other trips, on a boat with no
  // hook for them, or with no room in the hold, they are on deck. A raft holds no crew, a skiff 2, a sloop 5. ---
  const CREW_HOOK_KIND = 7; // crew_facility of salvaging hooks (crew/Salvage.Crew.js)
  function crewUp(player, boat, run, kind) {
    if (!mods.Crew) return null;
    const { Common, Assign } = mods.Crew;
    const capacity = Number(Assign.crewCapacity(boat)) || 0;
    if (capacity <= 0 || Common.slotLimit(player) <= 0) return null;
    const hired = [];
    for (const crew of Common.all()) {
      if (Common.freeSlot(player) < 0) break;
      if (Common.slotOf(player, crew.id) >= 0 || !Common.meetsRequirements(player, crew)) continue;
      const known = Common.isRecruited(player, crew.id);
      if (Common.recruit(player, crew, true) >= 0 && !known) hired.push(crew.name);
    }
    const state = Common.state(player);
    const wanted = state.slots.map(() => Common.POSITION.IDLE);
    let stationed = 0;
    if (kind === "salvaging") {
      const level = levelOf(player);
      const own = bestSpot(boat.type, /salvaging hook/i, level);
      const spare = own ? bestSpot(boat.type, /salvaging hook/i, level, own.hotspot) : null;
      if (spare && mods.Facilities.facilityAt(boat, spare.hotspot) !== spare.row && payForFacility(player, spare.row, run)) {
        mods.Facilities.setFacility(boat, spare.hotspot, spare.row);
        run.crewHook = spare.name;
      }
      const jobs = Assign.crewFacilities(boat).filter((job) => job.kind === CREW_HOOK_KIND && job.hotspot !== own?.hotspot);
      let slotsLeft = capacity;
      for (let slot = 0; slot < state.slots.length && stationed < jobs.length && slotsLeft > 0; slot++) {
        const crew = Common.byId(state.slots[slot]);
        if (!crew) continue;
        slotsLeft--;
        const [stat, need] = jobs[stationed].requirement ?? [];
        if (stat && Common.statOf(boat, crew, stat) < need) continue;
        wanted[slot] = jobs[stationed].position;
        stationed++;
      }
    }
    Common.update(player, (crew) => {
      for (let slot = 0; slot < wanted.length; slot++) if (crew.slots[slot]) crew.positions[slot] = wanted[slot];
    }, false);
    return { hired, crew: state.slots.filter(Boolean).length, aboard: Math.min(capacity, state.slots.filter(Boolean).length), stationed };
  }

  /** Plain chart spots (a loc at sea with Chart: no drink, spyglass, duck, mermaid or troll), nearest to `from` first. */
  const plainChartSpots = () => (mods?.Charting?.spotsOfType?.("generic") ?? [])
    .filter((spot) => Array.isArray(spot.location) && Array.isArray(spot.flavour) && !spot.drink && !spot.marker);
  function chartSpotsFor(player, tried, from) {
    const far = (spot) => Math.max(Math.abs(spot.location[0] - from.x), Math.abs(spot.location[1] - from.y));
    return plainChartSpots().filter((spot) => !tried.has(`${spot.location[0]},${spot.location[1]}`) && !mods.Charting.isCharted(player, spot))
      .sort((a, b) => far(a) - far(b));
  }
  function chartSpots(level) {
    if (!ready() || level < MIN_LEVEL) return [];
    return plainChartSpots().map((spot) => [spot.location[0], spot.location[1], 0]);
  }
  // Voyages (kofi, 2026-11-27 16:55: "i wanna be mid sea and coming accross them sailing to their destination like on
  // land"): a bot whose background Sailing job is courier tasks, bounty tasks, trawling or the trials sails from port to
  // port for real. Legs: two ports' buoys 40 to 160 tiles apart, both open at its Sailing level.
  function voyageLegs(level) {
    if (!ready() || level < MIN_LEVEL) return [];
    const open = portList().filter((port) => port.buoy && (Number(port.level) || 1) <= level);
    const legs = [];
    for (const a of open) {
      for (const b of open) {
        if (a.id >= b.id) continue;
        const far = Math.max(Math.abs(a.buoy.x - b.buoy.x), Math.abs(a.buoy.y - b.buoy.y));
        if (far >= 40 && far <= 160) legs.push([a.buoy.x, a.buoy.y, b.buoy.x, b.buoy.y, a.id, b.id]);
      }
    }
    return legs;
  }
  // --- real courier tasks for bots, with the plugin's own task state: the task is taken from the port's notice board
  // (its 8 drawn tasks), its crates count as loaded at the cargo port, and at the destination the plugin's own
  // completion runs (Sailing XP, the reward bag, the tasks-completed count, the board redrawn). The crates are not
  // carried by hand or shown in the hold: the bot is at the helm, not on the dock. ---
  const courierHeld = (player) => mods.Ports.Common.slots(player).map((slot, index) => ({ slot, index, task: slot ? mods.Ports.Common.taskById(slot.id) : null }))
    .filter((each) => each.task?.type === "courier");
  /** Takes a courier task from `portId`'s board (to `wantTo` when it has one), within reach of a boat. Returns the task or null. */
  function courierAccept(player, portId, wantTo = null) {
    const { Common, Board } = mods.Ports;
    if (!Common.DATA.boards?.[portId]) return null;
    const here = portList().find((port) => port.id === portId);
    const inReach = (id) => {
      const port = portList().find((each) => each.id === id);
      return !!port?.buoy && !!here?.buoy && cheb(here.buoy, port.buoy) <= 160 && (Number(port.level) || 1) <= levelOf(player);
    };
    const offers = Board.boardTasks(player, portId).map((row) => Common.taskByRow(row))
      .filter((task) => task?.type === "courier" && task.questDelivery !== true && task.cargoPort === portId && inReach(task.destination) && !Board.refusal(player, task));
    const task = offers.find((each) => each.destination === wantTo) ?? (wantTo ? null : offers[0]) ?? null;
    if (!task) return null;
    const held = Common.slots(player);
    const free = held.findIndex((slot, i) => !slot && i < Common.slotLimit(player));
    if (free < 0) return null;
    held[free] = { id: task.id, taken: task.amount ?? 1, delivered: 0 };
    Common.setSlots(player, held);
    return task;
  }
  /** At a port: delivers what is owed here, loads what waits here, takes a new task. Returns { delivered, next } (next: a port id). */
  function courierAtPort(player, portId) {
    const { Common, Ledger } = mods.Ports;
    let delivered = 0;
    for (const { slot, index, task } of courierHeld(player)) {
      if (task.destination !== portId || (slot.taken ?? 0) < (task.amount ?? 1)) continue;
      const held = Common.slots(player);
      held[index] = { ...slot, delivered: task.amount ?? 1 };
      Common.setSlots(player, held);
      Ledger.complete(player, index, task);
      try { player.getPacketSender?.()?.sendInterfaceRemoval?.(); } catch { /* the delivery box stays */ }
      delivered++;
    }
    for (const { slot, index, task } of courierHeld(player)) {
      if (task.cargoPort !== portId || (slot.taken ?? 0) >= (task.amount ?? 1)) continue;
      const held = Common.slots(player);
      held[index] = { ...slot, taken: task.amount ?? 1 };
      Common.setSlots(player, held);
    }
    const taken = courierAccept(player, portId);
    const loaded = courierHeld(player).find((each) => (each.slot.taken ?? 0) >= (each.task.amount ?? 1));
    return { delivered, next: taken?.destination ?? loaded?.task.destination ?? courierHeld(player)[0]?.task.cargoPort ?? null };
  }

  /** The open-sea tile nearest (x, y), searched out to 48 tiles, or null. */
  function seaNear(x, y) {
    for (let radius = 0; radius <= 48; radius += 4) {
      for (let dx = -radius; dx <= radius; dx += 4) {
        for (let dy = -radius; dy <= radius; dy += 4) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
          if (openSea(x + dx, y + dy, 0)) return { x: x + dx, y: y + dy };
        }
      }
    }
    return null;
  }
  function seaSpots(level) {
    if (!ready() || level < MIN_LEVEL) return [];
    const { Wrecks } = mods;
    return Wrecks.all().filter((wreck) => wreck.raised && (Wrecks.wreckType(wreck.type)?.level ?? 99) <= level)
      .map((wreck) => [wreck.x, wreck.y, wreck.z ?? 0]);
  }
  function landing() {
    if (!ready()) return null;
    const dock = mods.Sailing.getDock(DOCK);
    return dock?.landing ? [dock.landing.x, dock.landing.y, dock.landing.z ?? 0] : null;
  }
  /**
   * The sea tile [x, y] of the boat `player` is aboard, or null when ashore. Someone on a boat stands on its deck, which
   * is far off the map (deckBaseX / deckBaseY): at sea they are where the boat is (near mode, Progressive.PlayerBots.js).
   */
  // Watchdog (2026-11-28 01:00): this only answered for a player on their OWN boat once the Sailing modules had loaded
  // (instanceAboard), so Kofi on a deck at 8225,1640 stayed "off the map" and no sailing bot came in beside him. The
  // server's own answer for anyone on any deck is BoatManager.rootLocation (the tile under their deck tile), which is
  // on `core` from the start. A position off the map that still can't be placed is logged once a boot, with why.
  let seaWhyLogged = false;
  function seaTileOf(player) {
    let why = null;
    try {
      const manager = core.BoatManager;
      const boat = manager?.getBoatAboard?.(player);
      if (boat && typeof manager.rootLocation === "function") {
        const root = manager.rootLocation(player);
        const x = root?.getX?.();
        const y = root?.getY?.();
        if (Number.isFinite(x) && Number.isFinite(y) && x < 6400) return [x, y];
        why = `rootLocation gave ${x},${y}`;
      } else if (!manager?.getBoatAboard) why = "core.BoatManager has no getBoatAboard";
      else why = `not on a boat deck (area ${player.getArea?.()?.constructor?.name ?? "none"})`;
      const instance = mods?.Sailing?.instanceAboard?.(player);
      if (instance && Number.isFinite(instance.fineX) && Number.isFinite(instance.fineY)) {
        return [Math.floor(instance.fineX / FINE), Math.floor(instance.fineY / FINE)];
      }
    } catch (error) {
      why = String(error?.message ?? error);
    }
    const at = player?.getLocation?.();
    if (!seaWhyLogged && at && at.getX() > 6400) {
      seaWhyLogged = true;
      log("progressive_sailing_sea_tile_unknown", { who: player.getUsername?.(), at: `${at.getX()},${at.getY()},${at.getZ()}`, why });
    }
    return null;
  }
  return { available, activityFor, liveCount, ready, voyageFor, portFor, seaSpots, chartSpots, voyageLegs, landing, seaTileOf };
}

module.exports = { createLiveSailing, ABOARD_ATTRIBUTE };
