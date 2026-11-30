"use strict";

/**
 * Slayer for progressive bots (members: they need the members total level, see area.membersTotalLevel).
 *
 * 1. No task: walk to a Slayer master and get one through the server's own Slayer code
 *    (plugins/skills/slayer: Tasks.assign, the same as the Assignment option). Turael (Burthorpe)
 *    for anyone; Vannaka (Edgeville Dungeon) from 40 combat. A task it can't find anywhere it may
 *    go is swapped at Turael (he replaces tasks, as in OSRS; the streak resets).
 * 2. A task: pick melee, ranged or magic from the monster's weakest defence and what the bot wants
 *    to level, then train on that monster only (TrainCombat's "bot:train-target") until the
 *    task is done. Kills, Slayer XP and points come from the Slayer plugin as for a player.
 *
 * Dwarf cannon: later.
 */

const path = require("path");
// Server custom (kofi, 2026-11-23): its best gear on (the task's own pieces first) before Auto-skill fights.
let dressBest = () => false;
try {
  ({ dressBest } = require("../brain/actions/TrainCombat.PlayerBots"));
} catch {
  // no TrainCombat: Auto-skill fights in what it wears
}
const { allowedAt } = require("../brain/AreaLimit.PlayerBots");
const { requestMovement, peekMovementRequest } = require("../behaviours/navigation/Navigation.PlayerBots");

const TARGET_ATTRIBUTE = "bot:train-target";
const STYLE_ATTRIBUTE = "bot:combat-style";
// Where to stand if the NPC can't be found in the world.
// Server custom (kofi, 2026-11-24): every master's own spot (Wiki), so a master the world search misses is still
// used: Zezima only ever went to Vannaka and Turael, as Nieve (now "Steve" after Monkey Madness II), Duradel and the
// rest weren't found under their first name.
const MASTER_FALLBACKS = {
  Vannaka: { x: 3146, y: 9913, z: 0 },
  Turael: { x: 2931, y: 3536, z: 0 },
  Mazchna: { x: 3510, y: 3507, z: 0 },
  Chaeldar: { x: 2445, y: 4431, z: 0 },
  "Konar quo Maten": { x: 1308, y: 3786, z: 0 },
  Nieve: { x: 2432, y: 3423, z: 0 },
  Duradel: { x: 2869, y: 2982, z: 1 },
  Spria: { x: 3091, y: 3267, z: 0 },
};
// Server custom (kofi, 2026-11-23): every Slayer master in the Slayer plugin's data (slayer-masters.json:
// Turael, Spria, Mazchna, Vannaka, Chaeldar, Konar, Nieve, Duradel, Mortimer), the best one it qualifies
// for (combat, Slayer level) first. Wilderness masters (Krystilia) are left out.
let MASTERS = null;
// Trips this far (or between the surface and the underground) are teleported (travelTo).
const TELEPORT_TILES = 60;
const GE = { x: 3164, y: 3487, z: 0 };
const TRAVEL_COOLDOWN_MS = 60000;
// Zezima's replan after a new task (time for the house trip to land him at the GE), then the GE trip.
const PREP_REPLAN_MS = 20000;
const TAB_ID = 50448; // Slayer task teleport (plugins/items/SlayerTaskTeleport.plugin.js)
const SLAYER_OPEN_ATTRIBUTE = "progressive:slayer-open";
const NEAR = 2;
// Vannaka is in Edgeville Dungeon: down the Edgeville trapdoor, back up its ladder (the route
// planner doesn't take a trapdoor, so a plain walk to his square heads north into the Wilderness).
const UNDERGROUND_Y = 6400;
const EDGEVILLE = { trapdoor: { x: 3097, y: 3468, z: 0 }, below: { x: 3096, y: 9867, z: 0 }, above: { x: 3096, y: 3468, z: 0 } };
const CLIMB_ANIMATION = 827;
const CLIMB_MS = 1200;
const TALK_WAIT_MS = 2500;
const WALK_GIVE_UP_MS = 6 * 60 * 1000;
const RESET_AFTER_FAILS = 2;
// Server custom (kofi, 2026-11-23): a task is fought through Auto-skill (its "slayer:task" run: the Wiki task
// locations, finding the monsters, fighting, eating, banking; never the Wilderness for a bot), in melee. A run that
// makes no progress (no Slayer XP and no walking) this long is stopped; one Auto-skill refuses or gives up sends
// that task back to the bots' own hunt (TrainCombat) for a while.
const AUTOSKILL_ID = "slayer_autoskill";
const AUTOSKILL_NO_PROGRESS_MS = 5 * 60 * 1000;
const AUTOSKILL_FALLBACK_MS = 30 * 60 * 1000;
const AUTOSKILL_FOOD = { carry: 14, low: 28, buy: 100 };
// Melee within this many levels of its best style is close enough to fight the task in it through Auto-skill.
const AUTOSKILL_MELEE_SLACK = 10;

function createSlayer(hub) {
  const { core, log, addLog, registry } = hub;
  const load = (file) => {
    try {
      return require(path.join(__dirname, "..", "..", "skills", "slayer", file));
    } catch (error) {
      log("progressive_slayer_load_failed", { file, error: String(error?.message ?? error) });
      return null;
    }
  };
  const Tasks = load("Tasks.Slayer");
  const Data = load("Data.Slayer");
  if (!Tasks?.current || !Data?.get) return null;
  let TaskTab = null;
  try {
    TaskTab = require(path.join(__dirname, "..", "..", "items", "SlayerTaskTeleport.plugin"));
    TaskTab.useCore?.(core);
  } catch {
    TaskTab = null;
  }
  let EarnedGear = null;
  try {
    EarnedGear = require("../lib/EarnedGear.PlayerBots");
  } catch {
    EarnedGear = null;
  }
  function masters() {
    if (MASTERS) return MASTERS;
    try {
      MASTERS = [...(Data.get().masters?.values?.() ?? [])]
        .filter((master) => master.wilderness !== true && master.names?.length)
        .map((master) => ({ name: master.names[0], combat: Number(master.combat) || 0, slayer: Number(master.slayer) || 1,
          fallback: MASTER_FALLBACKS[master.names[0]] ?? null }))
        .sort((a, b) => b.combat - a.combat || b.slayer - a.slayer);
    } catch {
      MASTERS = [];
    }
    if (!MASTERS.length) MASTERS = [{ name: "Vannaka", combat: 40, slayer: 1, fallback: MASTER_FALLBACKS.Vannaka }, { name: "Turael", combat: 0, slayer: 1, fallback: MASTER_FALLBACKS.Turael }];
    return MASTERS;
  }

  // --- travel (server custom, kofi, 2026-11-23) ---
  // Ways to travel, tried in order before the fallbacks: (player, to, purpose) => true when it set off.
  // The player-owned house (portals to each master and task, the jewellery box) is meant to go here.
  const travelMethods = [];
  const lastTravel = new WeakMap();
  const far = (player, to) => {
    const here = player.getLocation();
    const below = (y) => y > UNDERGROUND_Y;
    return below(here.getY()) !== below(to.y) || here.getZ() !== (to.z ?? 0) ||
      Math.max(Math.abs(here.getX() - to.x), Math.abs(here.getY() - to.y)) > TELEPORT_TILES;
  };
  function freeTileNear(to) {
    const blocked = (x, y) => {
      try {
        return core.RegionManager?.blocked?.(new core.Location(x, y, to.z ?? 0), null) === true;
      } catch {
        return false;
      }
    };
    for (let radius = 1; radius <= 3; radius++) {
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dy = -radius; dy <= radius; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) === radius && !blocked(to.x + dx, to.y + dy)) return { x: to.x + dx, y: to.y + dy, z: to.z ?? 0 };
        }
      }
    }
    return { x: to.x, y: to.y, z: to.z ?? 0 };
  }
  /** A plain teleport (standard spellbook look) until the house's ways exist. */
  function teleport(player, to) {
    const destination = new core.Location(to.x, to.y, to.z ?? 0);
    if (core.TeleportHandler?.checkReqs && !core.TeleportHandler.checkReqs(player, destination)) return false;
    if (core.TeleportHandler?.teleport && core.TeleportType?.NORMAL) {
      core.TeleportHandler.teleport(player, destination, core.TeleportType.NORMAL, false);
    } else {
      player.moveTo?.(destination);
    }
    return true;
  }
  // --- the GE by ring of wealth (server custom, kofi, 2026-11-23) ---
  const RING_CHARGES = [5, 4, 3, 2, 1];
  const ringIds = () => RING_CHARGES.map((charges) => hub.teleports?.idByName?.(`Ring of wealth (${charges})`)).filter(Number.isInteger);
  /** A charged ring of wealth in its bag (out of its bank) for the trip: true when it carries one. */
  function carryRing(player) {
    const ids = ringIds();
    if (ids.some((id) => player.getInventory().getAmount(id) > 0 || player.getEquipment?.()?.getAmount?.(id) > 0)) return true;
    const owned = ids.find((id) => EarnedGear?.total?.(player, id) > 0);
    if (!Number.isInteger(owned) || player.getInventory().getFreeSlots() <= 0) return false;
    EarnedGear.withdraw(player, owned, 1);
    return player.getInventory().getAmount(owned) > 0;
  }
  /** A ring of wealth charge to the GE (Teleports' jewellery list). The label, or null. */
  function ringToGe(player) {
    const option = (hub.teleports?.options?.(player) ?? [])
      .find((entry) => /^Ring of wealth/.test(entry.label) && Math.max(Math.abs(entry.to.x - GE.x), Math.abs(entry.to.y - GE.y)) <= 20);
    if (!option) return null;
    if (!teleport(player, freeTileNear({ x: option.to.x, y: option.to.y, z: 0 }))) return null;
    option.use();
    return option.label;
  }

  /** A Slayer task teleport out of its bag, else its bank. */
  function tabReady(player) {
    if (player.getInventory().contains(TAB_ID)) return true;
    if (!EarnedGear?.owns?.(player, TAB_ID) || player.getInventory().getFreeSlots() <= 0) return false;
    if (!EarnedGear.takeOut(player, TAB_ID, 1)) return false;
    player.getInventory().adds(TAB_ID, 1);
    return true;
  }
  /**
   * Gets `player` to `to` ({ x, y, z }; purpose "bank", "master" or "task") when it is far: a travel
   * method, then for a task its Slayer task teleport, then a plain teleport. True when it set off.
   */
  function travelTo(record, to, purpose) {
    const player = record.player;
    const nowMs = Date.now();
    if (!to || !far(player, to) || nowMs - (lastTravel.get(player) ?? 0) < TRAVEL_COOLDOWN_MS) return false;
    lastTravel.set(player, nowMs);
    let how = null;
    // Server custom (kofi, 2026-11-24): to a task, its Slayer task teleport comes first (Zezima carries them), the house after.
    if (purpose === "task" && TaskTab?.breakTablet && tabReady(player)) {
      if (TaskTab.breakTablet(player, { quiet: true, accept: (x, y, z) => allowedAt(player, x, y, z),
        onArrival: () => player.setAttribute?.("bot:train-reselect", true) })) how = "Slayer task teleport";
    }
    for (const method of (how ? [] : travelMethods)) {
      try {
        if (method(player, to, purpose) === true) {
          how = method.label ?? "house";
          break;
        }
      } catch {
        // the next way
      }
    }
    if (!how && purpose === "task" && TaskTab?.breakTablet && tabReady(player)) {
      if (TaskTab.breakTablet(player, { quiet: true, accept: (x, y, z) => allowedAt(player, x, y, z),
        onArrival: () => player.setAttribute?.("bot:train-reselect", true) })) how = "Slayer task teleport";
    }
    if (!how && purpose === "bank") how = ringToGe(player);
    if (!how && teleport(player, freeTileNear(to))) how = "teleport";
    // At the task: the combat action picks its site again from where it lands (TrainCombat RESELECT_ATTRIBUTE).
    if (how && purpose === "task" && how !== "Slayer task teleport") player.setAttribute?.("bot:train-reselect", true);
    if (how) log("progressive_slayer_travel", { bot: record.profile.name, purpose, how, to: `${to.x},${to.y},${to.z ?? 0}` });
    return !!how;
  }

  const spots = new Map(); // master name -> { x, y, z }
  function masterSpot(name) {
    if (spots.has(name)) return spots.get(name);
    let spot = null;
    // Any of the master's names (Nieve / Steve, Duradel / Kuradal, Turael / Aya).
    const names = new Set(masterEntry(name)?.names ?? [name]);
    try {
      for (const npc of core.World.getNpcs?.() ?? []) {
        const npcName = (npc?.getCurrentDefinition?.() ?? npc?.getDefinition?.())?.getName?.();
        if (names.has(npcName)) {
          const at = npc.getLocation();
          spot = { x: at.getX(), y: at.getY(), z: at.getZ() };
          break;
        }
      }
    } catch {
      spot = null;
    }
    spot ??= masters().find((master) => master.name === name)?.fallback ?? null;
    spots.set(name, spot);
    return spot;
  }
  const masterEntry = (name) => Data.get().masterByName?.get?.(name) ?? null;
  const combatOf = (player) => player.getSkillManager().getCombatLevel();

  /** Masters this bot may use: its combat is enough and it may walk there. */
  function mastersFor(player, record = null) {
    const nowMs = Date.now();
    const slayerLevel = player.getSkillManager().getMaxLevel?.(core.Skill.SLAYER) ?? 1;
    return masters().filter((master) => {
      if ((record?.slayerAvoid?.[master.name] ?? 0) > nowMs) return false;
      const spot = masterSpot(master.name);
      return combatOf(player) >= master.combat && slayerLevel >= master.slayer && spot && allowedAt(player, spot.x, spot.y, spot.z) && masterEntry(master.name);
    });
  }

  /** Slayer is on offer: members (Turael's Burthorpe is members land) and a master it can reach. */
  function available(player) {
    const turael = masterSpot("Turael");
    if (!turael || !allowedAt(player, turael.x, turael.y, turael.z)) return false;
    return mastersFor(player).length > 0;
  }

  const taskOf = (player) => {
    try {
      return Tasks.current(player);
    } catch {
      return null;
    }
  };
  const taskLabel = (task) => `${task.count} ${task.task?.displayName ?? task.task?.name ?? "monsters"}`;

  // --- style: the monster's weakest defence, and what the bot wants to level ---
  const DEF = { stab: 10, slash: 11, crush: 12, magic: 13, ranged: 14 };
  function sampleDefinition(taskId) {
    for (const spawn of core.NpcSpawnDefinition?.all?.() ?? []) {
      const id = spawn.getId();
      const definition = core.NpcDefinition?.forId?.(id);
      const name = definition?.getName?.();
      if (definition && name && Data.npcCountsFor(taskId, id, name)) return definition;
    }
    return null;
  }
  function chooseStyle(player, taskId) {
    const manager = player.getSkillManager();
    const level = (skill) => manager.getMaxLevel(core.Skill[skill]);
    const melee = Math.min(level("ATTACK"), level("STRENGTH"), level("DEFENCE"));
    const levels = { melee, ranged: level("RANGED"), magic: level("MAGIC") };
    const stats = sampleDefinition(taskId)?.getStats?.() ?? [];
    const defence = {
      melee: Math.min(stats[DEF.stab] ?? 0, stats[DEF.slash] ?? 0, stats[DEF.crush] ?? 0),
      ranged: stats[DEF.ranged] ?? 0,
      magic: stats[DEF.magic] ?? 0,
    };
    const top = Math.max(...Object.values(defence));
    const typical = Math.max(...Object.values(levels));
    const scores = {};
    for (const style of ["melee", "ranged", "magic"]) {
      // A style it has barely touched only if the monster is weak to it and it is low level.
      if (style !== "melee" && levels[style] < 10 && combatOf(player) > 20) continue;
      const weakness = (top - defence[style]) / (Math.abs(top) + 20);
      const behind = Math.max(0, typical - levels[style]) / Math.max(10, typical);
      scores[style] = 0.6 * weakness + 0.4 * behind + Math.random() * 0.1;
    }
    return Object.entries(scores).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "melee";
  }

  // --- Server custom (kofi, 2026-11-23, from Luka's tsps bot framework): the gear a task needs ---
  // The Slayer plugin's own rules (skills/data/slayer-gear.json): protection (earmuffs, a nose peg, a mirror
  // shield...; a Slayer helmet covers most), items worn to hurt them (a lit bug lantern), and the monsters only a
  // leaf-bladed weapon hurts (kurask, turoth). TrainCombat wears what it owns (SLAYER_GEAR_ATTRIBUTE); what it
  // lacks goes on its GE wish list, and the task is swapped rather than fought without it.
  let SlayerGear = null;
  try {
    SlayerGear = require(path.join(__dirname, "..", "..", "skills", "data", "slayer-gear.json"));
  } catch {
    SlayerGear = null;
  }
  const itemKeyOf = (name) => String(name).toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
  const itemId = (name) => {
    const id = core.ItemIdentifiers?.[itemKeyOf(name)];
    return Number.isInteger(id) && id >= 0 ? id : null;
  };
  const LEAF_BLADED = ["Leaf-bladed battleaxe", "Leaf-bladed sword", "Leaf-bladed spear"];
  const taskNames = new Map(); // taskId -> Set of monster names that count for it
  function namesFor(taskId) {
    if (taskNames.has(taskId)) return taskNames.get(taskId);
    const names = new Set();
    for (const spawn of core.NpcSpawnDefinition?.all?.() ?? []) {
      const definition = core.NpcDefinition?.forId?.(spawn.getId());
      const name = definition?.getName?.();
      if (definition && name && !names.has(name) && Data.npcCountsFor(taskId, spawn.getId(), name)) names.add(name);
    }
    taskNames.set(taskId, names);
    return names;
  }
  // Server custom (kofi, 2026-11-26, watchdog): every colour counts (the bots recolour their helmets).
  const ownsSlayerHelm = (player) => ["Slayer", "Black slayer", "Green slayer", "Red slayer", "Purple slayer", "Turquoise slayer", "Hydra slayer",
    "Twisted slayer", "Araxyte slayer", "Tztok slayer", "Vampyric slayer", "Tzkal slayer"].flatMap((name) => [`${name} helmet`, `${name} helmet (i)`])
    .map(itemId).some((id) => id != null && EarnedGear?.owns?.(player, id));
  /** [{ label, ids, covered }]: each piece of gear the task needs; covered when it owns one (or a Slayer helmet does it). */
  function gearFor(player, taskId) {
    if (!SlayerGear) return [];
    const names = namesFor(taskId);
    const needs = [];
    const add = (label, itemNames, helmetCovers = false) => {
      if (needs.some((need) => need.label === label)) return;
      const ids = itemNames.map(itemId).filter((id) => id != null);
      if (!ids.length) return;
      const covered = (helmetCovers && ownsSlayerHelm(player)) || ids.some((id) => EarnedGear?.owns?.(player, id));
      needs.push({ label, ids, covered });
    };
    for (const monster of SlayerGear.monsters ?? []) {
      if (!monster.names.some((name) => names.has(name))) continue;
      const own = monster.protection.filter((name) => name !== "Slayer helmet");
      add(own.join(" or ") || "Slayer helmet", own.length ? own : ["Slayer helmet"], monster.protection.includes("Slayer helmet"));
    }
    for (const rule of SlayerGear.needsWorn ?? []) {
      if (rule.names.some((name) => names.has(name))) add(rule.worn.join(" or "), rule.worn);
    }
    if ((SlayerGear.immune?.names ?? []).some((name) => names.has(name))) add("a leaf-bladed weapon", LEAF_BLADED);
    // Server custom (kofi, 2026-11-24): the rest of the task's useful gear (data/definitions/bot-slayer-gear.json):
    // dragonfire and wyvern shields (required), weakness weapons (dragon hunter lance, demonbane, keris, crush, flails),
    // salve amulet, black mask / Slayer helmet... Optional pieces are goals (bought, or saved for) and worn when owned;
    // only `required` ones swap the task. Group Ironman teams count enough copies for the team (ownsEnough).
    for (const rule of slayerGoals()) {
      if (![...names].some((name) => rule.pattern.test(name))) continue;
      if (needs.some((need) => need.label === rule.label)) continue;
      const covered = rule.ids.some((id) => EarnedGear?.ownsEnough?.(player, id) ?? EarnedGear?.owns?.(player, id));
      needs.push({ label: rule.label, ids: rule.ids, covered, optional: !rule.required, style: rule.style ?? null });
    }
    return needs;
  }
  let goalRules = null;
  function slayerGoals() {
    if (goalRules) return goalRules;
    goalRules = [];
    try {
      const data = require(path.join(process.cwd(), "data", "definitions", "bot-slayer-gear.json"));
      for (const rule of data.gear ?? []) {
        const ids = (rule.items ?? []).map((key) => core.ItemIdentifiers?.[key]).filter((id) => Number.isInteger(id) && id >= 0);
        if (ids.length) goalRules.push({ ...rule, ids, pattern: new RegExp(rule.match, "i") });
      }
    } catch (error) {
      log?.("progressive_slayer_goals_failed", { error: String(error?.message ?? error) });
    }
    return goalRules;
  }

  /**
   * Walks to `from` and climbs to `to` (trapdoor or ladder: the climb animation, then the move).
   * True once it is at `to`.
   */
  function climb(ctx, run, from, to) {
    const { player, state, nowMs } = ctx;
    const here = player.getLocation();
    if (Math.max(Math.abs(here.getX() - to.x), Math.abs(here.getY() - to.y)) <= 3 && here.getZ() === to.z) {
      run.climbAt = 0;
      return true;
    }
    if (run.climbAt) {
      if (nowMs - run.climbAt >= CLIMB_MS) {
        player.moveTo?.(new core.Location(to.x, to.y, to.z));
        run.climbAt = 0;
      }
      return false;
    }
    const away = Math.max(Math.abs(here.getX() - from.x), Math.abs(here.getY() - from.y));
    if (away <= 1 && here.getZ() === from.z) {
      player.performAnimation?.(new core.Animation(CLIMB_ANIMATION));
      run.climbAt = nowMs;
      return false;
    }
    if (player.getMovementQueue().size() > 0 || peekMovementRequest(player)) return false;
    requestMovement(player, from.x, from.y, { state, nowMs, z: from.z, reason: "slayer_climb_walk", basicPather: true });
    return false;
  }

  // --- the walk to a far master through Auto-skill (server custom, kofi, 2026-11-25) ---
  // Kofi: bots get to Nieve by the spirit tree to the Gnome Stronghold. A far master is walked to by Auto-skill's route
  // planner (autoskill:managed-work "walk"), which takes spirit trees, fairy rings (with a dramen or lunar staff it owns:
  // taken out of the bank for the walk), charter ships, carpets and its own teleport tablets. Only when it finds no way
  // does the old straight teleport (travelTo) still take the bot there.
  const AUTO_WALK_GIVE_UP_MS = 15 * 60 * 1000;
  const managedWork = (player, action, options = {}) => {
    const request = { ...options, action, player };
    (hub.api ?? hub.world)?.emitCustomEvent?.("autoskill:managed-work", request);
    return request;
  };
  function carryFairyStaff(player) {
    try {
      for (const id of [core.ItemIdentifiers?.DRAMEN_STAFF, core.ItemIdentifiers?.LUNAR_STAFF].filter(Number.isInteger)) {
        if ((player.getEquipment?.()?.getAmount?.(id) ?? 0) > 0 || player.getInventory().getAmount(id) > 0) return;
        if ((EarnedGear?.total?.(player, id) ?? 0) > 0 && player.getInventory().getFreeSlots() > 0) {
          EarnedGear.withdraw(player, id, 1);
          return;
        }
      }
    } catch {
      // walks without
    }
  }
  /** "walking", "arrived" or "failed" (then for the rest of this run). */
  function autoWalkTo(player, run, spot, name) {
    if (!run.auto) {
      carryFairyStaff(player);
      const started = managedWork(player, "walk", { at: { x: spot.x, y: spot.y, z: spot.z ?? 0 }, name, reach: 3 });
      run.auto = started.reason || !started.running ? { failed: true, why: started.reason ?? "didn't set off" } : { running: true };
      if (run.auto.failed) log("progressive_slayer_autowalk_failed", { bot: player.getUsername?.(), to: name, why: run.auto.why });
      return run.auto.failed ? "failed" : "walking";
    }
    if (run.auto.failed) return "failed";
    if (run.auto.arrived) return "arrived";
    const query = managedWork(player, "query");
    if (query.running) return "walking";
    run.auto.running = false;
    if (/^You've reached /.test(String(query.reason ?? ""))) run.auto.arrived = true;
    else {
      run.auto.failed = true;
      log("progressive_slayer_autowalk_failed", { bot: player.getUsername?.(), to: name, why: query.reason ?? null });
    }
    return run.auto.arrived ? "arrived" : "failed";
  }

  // --- getting (or swapping) a task at a master ---
  function getTaskActivity(record, swap) {
    const runs = new WeakMap();
    const action = {
      id: "slayer_get_task",
      update(ctx) {
        const { player, state, nowMs } = ctx;
        let run = runs.get(player);
        if (!run) {
          const choices = swap ? mastersFor(player, record).filter((master) => master.name === "Turael") : mastersFor(player, record);
          const master = choices[0];
          if (!master) return "failed";
          run = { master, startedAt: nowMs, atSince: 0 };
          runs.set(player, run);
          record.questStep = `Slayer: ${swap ? "swapping the task at" : "getting a task from"} ${master.name}`;
        }
        if (nowMs - run.startedAt > (run.auto && !run.auto.failed ? AUTO_WALK_GIVE_UP_MS : WALK_GIVE_UP_MS)) {
          if (run.auto?.running) managedWork(player, "stop");
          addLog(record.profile, `Couldn't reach ${run.master.name} for a Slayer task`);
          // Try the other master next time.
          record.slayerAvoid = { ...(record.slayerAvoid ?? {}), [run.master.name]: nowMs + 30 * 60 * 1000 };
          runs.delete(player);
          return "failed";
        }
        const spot = masterSpot(run.master.name);
        // Back up to the surface once it has the task (Vannaka).
        if (run.done) return climb(ctx, run, EDGEVILLE.below, EDGEVILLE.above) ? "success" : "running";
        // Server custom (kofi, 2026-11-23): a far master (Zanaris, Shilo, Mount Karuulm...) is teleported to.
        if (far(player, spot)) {
          const walking = autoWalkTo(player, run, spot, run.master.name);
          if (walking === "walking") return "running";
          if (walking === "failed") {
            travelTo(record, spot, "master");
            return "running";
          }
        }
        // Down to the master first when he is underground and the bot isn't.
        if (spot.y > UNDERGROUND_Y && player.getLocation().getY() < UNDERGROUND_Y) {
          climb(ctx, run, EDGEVILLE.trapdoor, EDGEVILLE.below);
          return "running";
        }
        // Server custom (kofi, 2026-11-23): up to the surface first when the master is up there (a task
        // from Vannaka swapped at Turael). Walking from the dungeon skipped the teleport (surface trips
        // only) and came out by the Wilderness ditch; from the Edgeville trapdoor it teleports (games
        // necklace to Burthorpe) or walks the land route via Taverley.
        if (spot.y < UNDERGROUND_Y && player.getLocation().getY() > UNDERGROUND_Y) {
          climb(ctx, run, EDGEVILLE.below, EDGEVILLE.above);
          return "running";
        }
        const here = player.getLocation();
        const away = Math.max(Math.abs(here.getX() - spot.x), Math.abs(here.getY() - spot.y));
        if (here.getZ() !== spot.z || away > NEAR) {
          run.atSince = 0;
          if (player.getMovementQueue().size() > 0 || peekMovementRequest(player)) return "running";
          requestMovement(player, spot.x, spot.y, { state, nowMs, z: spot.z, reason: "slayer_master_walk", basicPather: true });
          return "running";
        }
        run.atSince ||= nowMs;
        if (nowMs - run.atSince < TALK_WAIT_MS) return "running";
        const entry = masterEntry(run.master.name);
        if (swap) Tasks.clear(player);
        let result = null;
        try {
          result = Tasks.assign(player, entry);
        } catch (error) {
          log("progressive_slayer_assign_failed", { bot: record.profile.name, master: run.master.name, error: String(error?.message ?? error) });
        }
        runs.delete(player);
        const task = taskOf(player);
        if (!task) {
          addLog(record.profile, `${run.master.name} gave no Slayer task${result?.refused ? `: ${result.refused}` : ""}`);
          record.avoid = { ...(record.avoid ?? {}), slayer: nowMs + 30 * 60 * 1000 };
          return "failed";
        }
        record.slayerFails = 0;
        record.slayerMaster = run.master.name;
        addLog(record.profile, `${run.master.name}: ${result?.line ?? `kill ${taskLabel(task)}`}`);
        log("progressive_slayer_task", { bot: record.profile.name, master: run.master.name, task: task.task?.displayName, count: task.count });
        // Server custom (kofi, 2026-11-24): Zezima goes home straight after a new task (house tablet), out by the
        // house's jewellery box to the GE (else his ring of wealth), stocks up there (the planner's GE trip comes
        // first when it replans), and only then breaks a Slayer task teleport to the task (activityFor, "task").
        if (record.profile?.special === "zezima") {
          record.slayerPrep = { taskId: task.taskId, stage: "ge", since: nowMs };
          lastTravel.delete(player);
          travelTo(record, GE, "bank");
          addLog(record.profile, `New task ${taskLabel(task)}: home, then the GE for supplies, then a Slayer task teleport`);
          record.sessionEndsAt = Math.min(record.sessionEndsAt ?? Infinity, nowMs + PREP_REPLAN_MS);
          return "success";
        }
        // Underground (Vannaka): climb back out before the hunt, unless the hunt teleports anyway.
        if (player.getLocation().getY() > UNDERGROUND_Y && !TaskTab) {
          run.done = true;
          run.startedAt = nowMs;
          runs.set(player, run);
          return "running";
        }
        return "success";
      },
      stop(ctx) {
        runs.delete(ctx.player);
        record.questStep = null;
      },
      madeProgress(ctx) {
        return !!runs.get(ctx.player);
      },
      describe(ctx) {
        const run = runs.get(ctx.player);
        return `slayer ${swap ? "swap" : "task"} at ${run?.master?.name ?? "?"}`;
      },
    };
    return {
      id: "slayer_get_task", label: "Slayer task", resolver: false, resolves: null, mode: "slayer",
      capacity: 100000, repeat: false, ephemeral: false, manual: true, failureCooldownMs: 10 * 60 * 1000,
      requires: [], setup: [], actions: [action], produces: [], site: null,
    };
  }

  /**
   * The Slayer group's activity now: get a task, swap one it can't do, or hunt it (the registry's
   * combat_training, aimed at the task's monster in the chosen style).
   */
  function activityFor(record) {
    const player = record.player;
    const task = taskOf(player);
    if (!task) return getTaskActivity(record, false);
    const taskId = task.taskId;
    // Server custom (kofi, 2026-11-24): Zezima back from the GE for this task: a Slayer task teleport there.
    // Only once he is at the GE (or it's been 3 minutes), so a replan before the house trip lands doesn't skip it.
    if (record.slayerPrep?.taskId === taskId && record.slayerPrep.stage === "ge"
      && (!far(player, GE) || Date.now() - record.slayerPrep.since > 3 * 60000)) {
      record.slayerPrep.stage = "task";
      const spot = TaskTab?.destinationFor?.(player, (x, y, z) => allowedAt(player, x, y, z));
      if (spot) {
        lastTravel.delete(player);
        if (travelTo(record, spot, "task")) addLog(record.profile, `Stocked up: teleporting to the task (${spot.name})`);
      }
    }
    // Last hunt found nowhere to go for this task's monsters.
    if (player.getAttribute?.("bot:target-unreachable") === `slayer:${taskId}`) {
      player.setAttribute?.("bot:target-unreachable", null);
      // Server custom (kofi, 2026-11-23): none near it, but the task's monsters are somewhere it may go: one
      // teleport there (task tab, else plain) before the task counts as unreachable.
      const spot = record.slayerTeleported === taskId ? null : TaskTab?.destinationFor?.(player, (x, y, z) => allowedAt(player, x, y, z));
      let went = false;
      if (spot) {
        record.slayerTeleported = taskId;
        lastTravel.delete(player);
        went = travelTo(record, spot, "task");
        if (went) addLog(record.profile, `Teleporting to the task: ${spot.name} (${spot.count} there)`);
      }
      if (!went) record.slayerFails = (record.slayerFails ?? 0) + 1;
      if (!went && record.slayerFails >= RESET_AFTER_FAILS) {
        record.slayerFails = 0;
        addLog(record.profile, `Can't find ${task.task?.displayName ?? "the task's monsters"} anywhere it may go: swapping the task at Turael`);
        return getTaskActivity(record, true);
      }
    }
    // Server custom (kofi, 2026-11-23): gear the task needs. Missing gear goes on its GE list and the task is
    // swapped (it can't hurt kurask without a leaf-bladed weapon; banshees drain it without earmuffs).
    let gear = gearFor(player, taskId);
    let missing = gear.filter((need) => !need.covered && !need.optional);
    // Server custom (kofi, 2026-11-24): Zezima gets what the task needs (banked for him), so his tasks are done, not
    // swapped at Turael for want of a bug lantern or earmuffs.
    if (missing.length && record.profile.special === "zezima") {
      for (const need of missing) EarnedGear?.putAway?.(player, need.ids[0], 1);
      addLog(record.profile, `Got ${missing.map((need) => need.label).join(", ")} for ${taskLabel(task)}`);
      log("progressive_slayer_gear_given", { bot: record.profile.name, task: task.task?.displayName, items: missing.map((need) => need.label) });
      gear = gearFor(player, taskId);
      missing = gear.filter((need) => !need.covered && !need.optional);
    }
    if (missing.length) {
      for (const need of missing) EarnedGear?.wish?.(player, `slayer:${need.label}`, need.ids[0], { kind: "slayer", candidates: need.ids });
      addLog(record.profile, `Slayer task ${taskLabel(task)} needs ${missing.map((need) => need.label).join(", ")}: on its GE list, swapping the task at Turael`);
      log("progressive_slayer_gear_missing", { bot: record.profile.name, task: task.task?.displayName, missing: missing.map((need) => need.label) });
      player.setAttribute?.("bot:slayer-gear", null);
      return getTaskActivity(record, true);
    }
    // The goals it lacks are its savings goals (or bought on its next GE trip); what it owns is worn on the task.
    for (const need of gear.filter((each) => each.optional && !each.covered)) {
      EarnedGear?.wish?.(player, `slayer:${need.label}`, need.ids[0], { kind: "slayer", candidates: need.ids });
    }
    player.setAttribute?.("bot:slayer-gear", gear.map(({ label, ids, style }) => ({ label, ids, style })));
    const leafOnly = gear.some((need) => need.label === "a leaf-bladed weapon");
    // Server custom (kofi, 2026-11-23): fought through Auto-skill, unless it fights better in another style or
    // Auto-skill gave up on this task lately (then the hunt below, as before).
    const hunting = record.slayerHunt?.taskId === taskId && record.slayerHunt.until > Date.now();
    // Server custom (kofi, 2026-11-24): every style on Slayer: the task's weakness picks it (chooseStyle: the monster's
    // lowest defence, and the bot's levels), Zezima included; melee goes through Auto-skill, ranged and magic hunt.
    const weakStyle = leafOnly ? "melee"
      : record.slayerStyle?.taskId === taskId && record.slayerStyle.picked ? record.slayerStyle.style : chooseStyle(player, taskId);
    // Melee and ranged go through Auto-skill (it fights with what's worn); magic hunts (it needs its autocast).
    const autoStyle = weakStyle === "ranged" ? "ranged" : "melee";
    if (!hunting && hub.api && !EarnedGear?.isIron?.(player) && weakStyle !== "magic" && (weakStyle === "ranged" || meleeFits(player, record, leafOnly))) {
      if (record.slayerStyle?.taskId !== taskId || record.slayerStyle?.style !== autoStyle) {
        record.slayerStyle = { taskId, style: autoStyle, picked: true };
        addLog(record.profile, `Slayer task: ${taskLabel(task)}, through Auto-skill (${autoStyle})`);
      }
      player.setAttribute(STYLE_ATTRIBUTE, autoStyle);
      player.setAttribute?.("bot:target-magic", Number(sampleDefinition(taskId)?.getStats?.()?.[4] ?? 0) || 0);
      player.setAttribute(TARGET_ATTRIBUTE, {
        key: `slayer:${taskId}`,
        matches: (definition) => Data.npcCountsFor(taskId, definition?.getId?.(), definition?.getName?.()),
        done: (who) => (taskOf(who)?.taskId ?? null) !== taskId,
      });
      record.slayerTask = { taskId, name: task.task?.displayName ?? "?", style: autoStyle, autoskill: true };
      return autoSkillActivity(record, taskId);
    }
    // Server custom (kofi, 2026-11-23): Zezima always does Slayer in melee (Ghrazi rapier, or the Scythe on
    // 3x3+ monsters by his bis BIG_WEAPON); the Twisted bow is for bosses weak to it, not Slayer tasks.
    const style = weakStyle;
    if (record.slayerStyle?.taskId !== taskId || record.slayerStyle?.style !== style) {
      record.slayerStyle = { taskId, style, picked: true };
      addLog(record.profile, `Slayer task: ${taskLabel(task)}, using ${style}`);
    }
    player.setAttribute(STYLE_ATTRIBUTE, style);
    player.setAttribute?.("bot:target-magic", Number(sampleDefinition(taskId)?.getStats?.()?.[4] ?? 0) || 0);
    player.setAttribute(TARGET_ATTRIBUTE, {
      key: `slayer:${taskId}`,
      matches: (definition) => Data.npcCountsFor(taskId, definition?.getId?.(), definition?.getName?.()),
      done: (who) => (taskOf(who)?.taskId ?? null) !== taskId,
    });
    record.slayerTask = { taskId, name: task.task?.displayName ?? "?", style };
    return registry.byId.get("combat_training") ?? null;
  }

  // --- Server custom (kofi, 2026-11-23): the task through Auto-skill ---
  const autoskill = (player, action, options = {}) => {
    const request = { ...options, action, player };
    hub.api?.emitCustomEvent?.("autoskill:managed-work", request);
    return request;
  };
  const slayerXp = (player) => Number(player.getSkillManager().getExperience?.(core.Skill.SLAYER) ?? 0);
  /** Melee is its fighting style for Auto-skill: within AUTOSKILL_MELEE_SLACK of its best style (or a leaf-bladed task). */
  function meleeFits(player, record, leafOnly) {
    if (record.profile?.special === "zezima" || leafOnly) return true;
    const level = (skill) => player.getSkillManager().getMaxLevel(core.Skill[skill]);
    const melee = Math.max(level("ATTACK"), level("STRENGTH"));
    return melee + AUTOSKILL_MELEE_SLACK >= Math.max(level("RANGED"), level("MAGIC"));
  }
  /** Food for the trip, out of its bank (what it lacks goes on its GE list, as the hunt's does). */
  function packFood(player) {
    if (!EarnedGear?.foodsFor) return;
    const foods = EarnedGear.foodsFor(player);
    const food = EarnedGear.stock(player, "food", foods, { low: AUTOSKILL_FOOD.low, buy: AUTOSKILL_FOOD.buy });
    const carried = foods.reduce((sum, id) => sum + player.getInventory().getAmount(id), 0);
    if (Number.isInteger(food) && carried < AUTOSKILL_FOOD.carry) EarnedGear.withdraw(player, food, AUTOSKILL_FOOD.carry - carried);
  }
  function backToHunt(record, taskId, why) {
    record.slayerHunt = { taskId, until: Date.now() + AUTOSKILL_FALLBACK_MS };
    addLog(record.profile, `Auto-skill couldn't do the Slayer task (${why}): hunting it the old way for a while`);
    log("progressive_slayer_autoskill_fallback", { bot: record.profile.name, taskId, why });
  }
  function autoSkillActivity(record, taskId) {
    const runs = new WeakMap();
    const action = {
      id: AUTOSKILL_ID,
      update(ctx) {
        const { player, nowMs } = ctx;
        let run = runs.get(player);
        if (!run) {
          run = { started: false, travelled: false, waitUntil: 0, xp: slayerXp(player), lastXp: slayerXp(player), lastAt: null, progressAt: nowMs, moved: true };
          runs.set(player, run);
        }
        if ((taskOf(player)?.taskId ?? null) !== taskId) {
          if (run.started) autoskill(player, "stop");
          runs.delete(player);
          return "success";
        }
        if (!run.started) {
          // A far task: its task teleport (or a plain one) first, as the hunt does; Auto-skill walks the rest.
          if (!run.travelled) {
            run.travelled = true;
            const spot = TaskTab?.destinationFor?.(player, (x, y, z) => allowedAt(player, x, y, z));
            if (spot && travelTo(record, spot, "task")) {
              run.waitUntil = nowMs + 6000;
              return "running";
            }
          }
          if (run.waitUntil > nowMs) return "running";
          packFood(player);
          dressBest(player, record.slayerStyle?.taskId === taskId && record.slayerStyle.style === "ranged" ? "ranged" : "melee");
          const started = autoskill(player, "start", { key: "slayer:task" });
          if (started.reason || !started.running) {
            // Server custom (kofi, 2026-11-26: "this is where sailing comes into play"): monsters only a boat reaches
            // (Frost dragons under Grimstone): it sails to their island once, and Auto-skill starts again from there.
            const unreachable = /no reachable (.+?) are available/i.exec(String(started.reason ?? ""));
            if (unreachable && !run.sailed) {
              run.sailed = true;
              let voyage = null;
              try {
                voyage = hub.liveSailing?.()?.voyageFor?.(player, unreachable[1], record.profile) ?? null;
              } catch (error) {
                voyage = { why: String(error?.message ?? error) };
              }
              if (voyage?.port) {
                run.waitUntil = nowMs + 4000;
                return "running";
              }
              if (voyage?.why) log("progressive_slayer_no_voyage", { bot: record.profile.name, monster: unreachable[1], why: voyage.why });
            }
            runs.delete(player);
            backToHunt(record, taskId, started.reason ?? "it didn't start");
            return "failed";
          }
          run.started = true;
          run.progressAt = nowMs;
          return "running";
        }
        const xp = slayerXp(player);
        const at = player.getLocation();
        const tile = `${at.getX()},${at.getY()},${at.getZ()}`;
        if (xp !== run.lastXp || tile !== run.lastAt) {
          run.lastXp = xp;
          run.lastAt = tile;
          run.progressAt = nowMs;
          run.moved = true;
        }
        const query = autoskill(player, "query");
        if (query.running) {
          if (nowMs - run.progressAt <= AUTOSKILL_NO_PROGRESS_MS) return "running";
          autoskill(player, "stop");
          runs.delete(player);
          backToHunt(record, taskId, "no Slayer XP and no walking for 5 minutes");
          return "failed";
        }
        runs.delete(player);
        // Its run ended: bag full, out of food, the task done. Some XP: it banks and goes again.
        if (xp > run.xp || !taskOf(player)) return "success";
        backToHunt(record, taskId, query.reason ?? "the run ended with no Slayer XP");
        return "failed";
      },
      stop(ctx) {
        const run = runs.get(ctx.player);
        if (run?.started) autoskill(ctx.player, "stop");
        runs.delete(ctx.player);
      },
      madeProgress(ctx) {
        const run = runs.get(ctx.player);
        const moved = run?.moved === true;
        if (run) run.moved = false;
        return moved;
      },
      describe(ctx) {
        const run = runs.get(ctx.player);
        return `slayer task through Auto-skill${run?.started ? " (running)" : " (setting off)"}`;
      },
    };
    return {
      id: AUTOSKILL_ID, label: "Slayer task (Auto-skill)", resolver: false, resolves: null, mode: "slayer",
      capacity: 100000, repeat: false, ephemeral: false, manual: true, failureCooldownMs: 60 * 1000,
      requires: [], setup: [], actions: [action], produces: [], site: null,
    };
  }

  function describe(record) {
    const task = taskOf(record.player);
    if (!task) return "Getting a Slayer task";
    return `Slayer task: kill ${taskLabel(task)} (${record.slayerTask?.style ?? "melee"}${record.slayerMaster ? `, from ${record.slayerMaster}` : ""})`;
  }

  /**
   * Server custom (kofi, 2026-11-23), every progressive tick: a bot on Slayer (or banking for it) may go
   * anywhere but the Wilderness (SLAYER_OPEN_ATTRIBUTE, read by its area limit); a bank trip far from the
   * GE teleports there; hunting far from the task's monsters breaks a Slayer task teleport.
   */
  function tick(record, nowMs, brain = null) {
    const player = record.player;
    if (!player?.isRegistered?.()) return;
    const onSlayer = record.doing?.group === "slayer" || record.queued?.doing?.group === "slayer" ||
      (record.doing?.group === "bank" && (record.slayerUntil ?? 0) > nowMs);
    if (player.getAttribute?.(SLAYER_OPEN_ATTRIBUTE) !== onSlayer) player.setAttribute?.(SLAYER_OPEN_ATTRIBUTE, onSlayer);
    if (!onSlayer || player.getPrivateArea?.()) return;
    // It takes a way back to the GE with it (its ring of wealth, out of its bank).
    if (record.doing?.group === "slayer") carryRing(player);
    const combat = player.getCombat?.();
    if (combat?.getTarget?.() || combat?.getAttacker?.()) return;
    let actions = [];
    try {
      actions = (brain?.frames ?? []).map((frame) => frame.action?.()?.id ?? null);
    } catch {
      actions = [];
    }
    const banking = record.doing?.group === "bank" || actions.some((id) => /bank/i.test(String(id ?? "")));
    if (banking) {
      // Server custom (kofi, 2026-11-24): one GE teleport per bank trip. Every tick it sent Zezima to the GE again
      // while the bank trip walked him back to the nearest bank (Ardougne by skills necklace): a loop once a minute.
      const trip = record.doing?.since ?? 0;
      if (record.slayerBankTravel !== trip) {
        record.slayerBankTravel = trip;
        travelTo(record, GE, "bank");
      }
      return;
    }
    if (record.doing?.group !== "slayer" || !(actions.includes("trainCombat") || actions.includes(AUTOSKILL_ID))) return;
    const task = taskOf(player);
    // Task done (or gone): back to a master now, not when the Slayer session runs out. The hunt kept ending
    // "success" and starting again with no task (Zezima stood "Getting a Slayer task" for the rest of his trip).
    if (!task) {
      if (nowMs - (record.slayerDoneAt ?? 0) > 20000) {
        record.slayerDoneAt = nowMs;
        if (record.slayerTask) {
          addLog(record.profile, `Slayer task done: ${record.slayerTask.name}`);
          log("progressive_slayer_task_done", { bot: record.profile.name, task: record.slayerTask.name });
          record.slayerTask = null;
        }
        record.sessionEndsAt = Math.min(record.sessionEndsAt ?? nowMs, nowMs);
      }
      return;
    }
    if (!task || task.bossId || !TaskTab?.destinationFor || !actions.includes("trainCombat")) return;
    const spot = TaskTab.destinationFor(player, (x, y, z) => allowedAt(player, x, y, z));
    if (spot) travelTo(record, spot, "task");
  }

  /** Adds a way to travel (the house): (player, to, purpose) => true when it set off; `label` names it. */
  function addTravelMethod(method, label = "house") {
    if (typeof method !== "function") return;
    method.label = label;
    travelMethods.push(method);
  }

  return { available, activityFor, describe, taskOf, tick, addTravelMethod, masters, TARGET_ATTRIBUTE, SLAYER_OPEN_ATTRIBUTE };
}

module.exports = { createSlayer };
