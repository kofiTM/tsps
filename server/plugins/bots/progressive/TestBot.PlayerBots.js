"use strict";

/**
 * "Progressive Test": a hand-driven progressive bot for checking tasks (server custom, kofi, 2026-11-22).
 *
 * ::progbot spawns it on your tile (or calls it back) and opens a chatbox menu, paged like the
 * rotten potato's: pick a task, its tier, a place and how to get there (walk or teleport), then
 * follow it. It runs the same brain, F2P fence and watchdog as the 200 progressive bots, so what
 * you see is what they do; every problem the watchdog finds is also whispered to you.
 *
 * It is not saved (no player file) and keeps its task until you change it. Levels are raised (or
 * lowered, for combat stages) to what the chosen task needs.
 *
 * ::progbot            menu (spawns it on your tile the first time)
 * ::progbot here       bring it to you
 * ::progbot off        log it out
 * Places: data/definitions/bot-progressive-places.json.
 */

const fs = require("fs");
const path = require("path");
const { applyLevels } = require("../brain/SiteSpawner.PlayerBots");
const { createTravelActivity } = require("../ai/Activities.PlayerBots");

const NAME = "Progressive Test";
const PLACES_PATH = path.join(process.cwd(), "data", "definitions", "bot-progressive-places.json");
const ACTIVITIES_PATH = path.join(process.cwd(), "data", "definitions", "bot-activities.json");
const STYLE_ATTRIBUTE = "bot:combat-style";
const MAX_OPTIONS = 5;
const PAGE_SIZE = 4;
const MORE = "More...";
const STYLE_SKILLS = { melee: ["attack", "strength", "defence"], ranged: ["ranged"], magic: ["magic"] };

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

/** combat_training's stages ({ id, minLevel, npcLevels }), lowest first. */
function combatStages() {
  const raw = readJson(ACTIVITIES_PATH, {});
  const training = (raw.activities ?? []).find((activity) => activity.id === "combat_training");
  const action = (training?.actions ?? []).find((entry) => entry.type === "trainCombat");
  return [...(action?.stages ?? [])].sort((a, b) => a.minLevel - b.minLevel);
}

function registerTestBot(hub) {
  const { api, core, runtime, registry, records, groups, levelsById, log, watchdog } = hub;
  const { Location, PlayerRights } = core;
  const key = NAME.toLowerCase();
  const stages = combatStages();
  let owner = null;

  const record = () => {
    const found = records.get(key);
    return found?.player?.isRegistered?.() ? found : null;
  };
  const tell = (player, text) => player?.sendMessage?.(`[${NAME}] ${text}`);
  const places = () => readJson(PLACES_PATH, { places: {} }).places ?? {};

  // Problems the watchdog finds on the test bot go to whoever is driving it.
  hub.problemListeners.push((rec, incident) => {
    if (!rec.test || !owner?.isRegistered?.()) return;
    tell(owner, `problem: ${incident.reason} doing ${incident.activity ?? "?"} at ${incident.x},${incident.y},${incident.z} ` +
      `(${incident.noXpMinutes} min no XP) -> ${incident.recovery}${incident.to ? ` to ${incident.to.id ?? `${incident.to.x},${incident.to.y}`}` : ""}`);
  });

  /** Chatbox menu of [label, handler] entries, four to a page with "More..." (as the rotten potato). */
  function menu(player, title, entries, page = 0) {
    const paged = entries.length > MAX_OPTIONS;
    const shown = paged ? entries.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE) : entries;
    const labels = shown.map(([label]) => String(label).slice(0, 60));
    if (paged) labels.push(MORE);
    const next = (page + 1) * PAGE_SIZE < entries.length ? page + 1 : 0;
    const chain = new core.DialogueChainBuilder();
    chain.add(new core.OptionDialogue(0, {
      executeOption(option) {
        player.getDialogueManager().reset();
        player.getPacketSender().sendInterfaceRemoval();
        const index = Number(option) - 1;
        if (paged && index === shown.length) return menu(player, title, entries, next);
        try {
          shown[index]?.[1](player);
        } catch (error) {
          tell(player, `that failed: ${String(error?.message ?? error)}`);
          log("progressive_test_menu_failed", { error: String(error?.stack ?? error) });
        }
      },
    }, ...labels).setTitle(title));
    player.getDialogueManager().startDialogues(chain);
  }

  function spawnAt(player) {
    const existing = record();
    if (existing) return existing;
    const tile = player.getLocation().clone();
    const bot = runtime.spawnPvpBot(tile, { username: NAME, activity: "progressive", persistent: false, mode: "roaming" });
    if (!bot) {
      tell(player, "could not log in (name in use, bot spawning off, or the world is full).");
      return null;
    }
    hub.prepareBot(bot);
    hub.giveStarterKit(bot);
    const rec = {
      profile: { name: NAME, persona: "test", history: [] },
      player: bot,
      index: -1,
      test: true,
      sessionEndsAt: Infinity,
      doing: null,
      offlineSince: 0,
    };
    records.set(key, rec);
    const roam = registry.byId.get("roam");
    if (roam) rec.queued = { activity: roam, doing: { group: "idle", activityId: "roam", style: null } };
    hub.attach(rec, Date.now());
    log("progressive_test_spawned", { by: player.getUsername?.(), x: tile.getX(), y: tile.getY() });
    tell(player, "here. It is fresh (level 3) and waits for a task.");
    return rec;
  }

  function brainOf(rec) {
    return runtime.entriesByUsername?.get?.(rec.profile.name)?.brain ?? null;
  }

  function setLevels(rec, levels) {
    applyLevels(rec.player, levels);
    rec.player.getSkillManager?.()?.updateSkills?.();
    try {
      rec.player.getPacketSender?.()?.sendSkills?.();
    } catch {
      // only matters to a client
    }
  }

  /** Raises (combat: puts into the stage's band) the levels the task needs. Returns what changed. */
  function fitLevels(rec, choice) {
    const levels = hub.levelsOf(rec.player);
    const changes = {};
    if (choice.stage) {
      const index = stages.findIndex((stage) => stage.id === choice.stage.id);
      const ceiling = stages[index + 1]?.minLevel ?? 100;
      for (const skill of STYLE_SKILLS[choice.style] ?? []) {
        const level = levels[skill] ?? 1;
        if (level < choice.stage.minLevel || level >= ceiling) changes[skill] = choice.stage.minLevel;
      }
      // Enough Hitpoints to survive the band.
      const hp = Math.max(10, choice.stage.minLevel);
      if ((levels.hitpoints ?? 10) < hp) changes.hitpoints = hp;
    } else {
      const skill = groups[choice.group]?.skills?.[0];
      const need = levelsById.get(choice.activityId) ?? 1;
      if (skill && (levels[skill] ?? 1) < need) changes[skill] = need;
    }
    if (Object.keys(changes).length) setLevels(rec, changes);
    return changes;
  }

  function startTask(player, choice, place, how) {
    const rec = record();
    if (!rec) return tell(player, "is not logged in (::progbot).");
    owner = player;
    const nowMs = Date.now();
    const activity = hub.activityFor(rec, choice.activityId);
    if (!activity) return tell(player, `no activity ${choice.activityId}.`);
    const changes = fitLevels(rec, choice);
    if (choice.style) rec.player.setAttribute(STYLE_ATTRIBUTE, choice.style);
    const doing = { group: choice.group, activityId: choice.activityId, style: choice.style ?? null };
    const label = choice.label;
    const brain = brainOf(rec);
    const state = runtime.entriesByUsername?.get?.(rec.profile.name)?.state;
    hub.stopEverything(rec.player);
    if (place && how === "teleport") {
      rec.player.moveTo(new Location(place.x, place.y, place.z ?? 0));
      if (state) state.home = { x: place.x, y: place.y, z: place.z ?? 0 };
    }
    if (place && how === "walk") {
      rec.queued = { activity, doing };
      rec.doing = { group: "travel", activityId: `walk to ${place.name}`, style: null, since: nowMs };
      if (state) state.home = { x: place.x, y: place.y, z: place.z ?? 0 };
      const travel = createTravelActivity(place);
      if (brain && !brain.stopped) brain.replaceRoot(travel, nowMs);
      else hub.attach(rec, nowMs);
    } else {
      if (!place && state) {
        const at = rec.player.getLocation();
        state.home = { x: at.getX(), y: at.getY(), z: at.getZ() };
      }
      rec.queued = null;
      rec.doing = { ...doing, since: nowMs };
      if (brain && !brain.stopped) brain.replaceRoot(activity, nowMs);
      else {
        rec.queued = { activity, doing };
        hub.attach(rec, nowMs);
      }
    }
    hub.resetMovementState?.(rec.player);
    rec.watch = null; // fresh watchdog clocks for the new task
    const levelNote = Object.keys(changes).length ? ` Levels set: ${Object.entries(changes).map(([skill, level]) => `${skill} ${level}`).join(", ")}.` : "";
    const where = place ? `${how === "walk" ? "walking to" : "teleported to"} ${place.name} (${place.x},${place.y})` : "here";
    tell(player, `${label}: ${where}.${levelNote}`);
    log("progressive_test_task", { by: player.getUsername?.(), activity: choice.activityId, style: choice.style, stage: choice.stage?.id, place, how, changes });
  }

  // --- menus ---
  function chooseHow(player, choice, place) {
    if (!place) return startTask(player, choice, null, null);
    menu(player, `${place.name}: how?`, [
      ["Walk there (tests the route)", (p) => startTask(p, choice, place, "walk")],
      ["Teleport there", (p) => startTask(p, choice, place, "teleport")],
      ["Back", (p) => choosePlace(p, choice)],
    ]);
  }

  function choosePlace(player, choice) {
    const list = places()[choice.placesKey] ?? [];
    const entries = [["Right here (nearest spot)", (p) => chooseHow(p, choice, null)]];
    for (const place of list) {
      const extra = place.npcs ? ` - ${place.npcs}` : place.count ? ` (${place.count})` : "";
      entries.push([`${place.name}${extra}`, (p) => chooseHow(p, choice, place)]);
    }
    menu(player, `${choice.label}: where?`, entries);
  }

  function chooseTier(player, groupId) {
    const group = groups[groupId];
    if (!group) return;
    if (group.quests) {
      const engine = hub.questEngine;
      if (!engine) return tell(player, "the quest engine isn't loaded.");
      return menu(player, "Which quest?", engine.scripts.map((script) => [
        `${script.name} (items ~${engine.costOf(script).toLocaleString("en-GB")} gp)`,
        (p) => {
          const rec = record();
          if (!rec) return;
          // The test bot is given the coins for the items, so any quest can be tried at once.
          const need = Math.ceil(engine.costOf(script) * 1.2) + 100;
          const coins = core.ItemIdentifiers.COINS;
          const have = rec.player.getInventory().getAmount(coins);
          if (have < need) rec.player.getInventory().adds(coins, need - have);
          rec.player.setAttribute?.(`progressive:quest-failed:${script.key}`, 0);
          startTask(p, { group: groupId, activityId: `quest_${script.key}`, label: script.name, quest: true }, null, null);
        },
      ]));
    }
    if (group.style) {
      const entries = stages.map((stage) => [
        `${stage.id} (level ${stage.minLevel}+, NPCs ${stage.npcLevels.min}-${stage.npcLevels.max})`,
        (p) => choosePlace(p, {
          group: groupId, activityId: group.activity, style: group.style, stage,
          label: `${groupId} ${stage.id}`, placesKey: `combat:${stage.id}`,
        }),
      ]);
      return menu(player, `${groupId}: which stage?`, entries);
    }
    const activities = registry.activities
      .filter((activity) => (group.modes ?? []).includes(activity.mode) && !activity.resolver && !activity.ephemeral)
      .filter((activity) => !(hub.config.excludeActivities ?? []).includes(activity.id))
      .sort((a, b) => (levelsById.get(a.id) ?? 1) - (levelsById.get(b.id) ?? 1));
    if (!activities.length) return tell(player, `nothing to do for ${groupId}.`);
    menu(player, `${groupId}: which?`, activities.map((activity) => [
      `${activity.id.replace(/_/g, " ")} (level ${levelsById.get(activity.id) ?? 1})`,
      (p) => choosePlace(p, { group: groupId, activityId: activity.id, label: activity.id.replace(/_/g, " "), placesKey: activity.id }),
    ]));
  }

  function chooseGroup(player) {
    menu(player, "Which task?", Object.keys(groups).map((groupId) => [groupId, (p) => chooseTier(p, groupId)]));
  }

  function status(player) {
    const rec = record();
    if (!rec) return tell(player, "is not logged in (::progbot).");
    const nowMs = Date.now();
    const at = rec.player.getLocation();
    tell(player, `cb ${hub.combatLevel(rec.player)}, total ${hub.totalLevel(rec.player)}, at ${at.getX()},${at.getY()},${at.getZ()}: ${hub.describe(rec, nowMs)}.`);
    const levels = hub.levelsOf(rec.player);
    const shown = [...new Set(Object.values(groups).flatMap((group) => group.skills ?? []))];
    player.sendMessage(shown.map((skill) => `${skill.slice(0, 4)} ${levels[skill] ?? 1}`).join(", "));
    const brain = brainOf(rec);
    for (const frame of brain?.frames ?? []) {
      let text = "";
      try {
        text = frame.action?.()?.describe?.(brain.context(frame, nowMs)) ?? "";
      } catch {
        text = "";
      }
      player.sendMessage(`- ${frame.behaviour?.id} step ${frame.actionIndex} (${frame.action?.()?.id ?? "?"}, ${frame.state}) ${text}`.slice(0, 200));
    }
    const watch = rec.watch;
    if (watch) player.sendMessage(`Watchdog: still ${Math.round((nowMs - watch.tileSince) / 1000)}s, no XP ${Math.round((nowMs - watch.xpAt) / 1000)}s, strikes ${watch.strikes?.length ?? 0}.`);
  }

  function levelsMenu(player) {
    const rec = record();
    if (!rec) return tell(player, "is not logged in (::progbot).");
    const set = (levels, label) => (p) => {
      setLevels(rec, levels);
      tell(p, `levels: ${label}.`);
    };
    menu(player, "Set its levels", [
      ["Fresh (level 3)", set({ all: 1, hitpoints: 10 }, "fresh")],
      ["Everything 20", set({ all: 20 }, "all 20")],
      ["Everything 40", set({ all: 40 }, "all 40")],
      ["Everything 60", set({ all: 60 }, "all 60")],
      ["Everything 99", set({ all: 99 }, "all 99")],
      ["Back", (p) => mainMenu(p)],
    ]);
  }

  function bringHere(player) {
    const rec = record();
    if (!rec) return;
    const nowMs = Date.now();
    hub.stopEverything(rec.player);
    rec.player.moveTo(player.getLocation().clone());
    const state = runtime.entriesByUsername?.get?.(rec.profile.name)?.state;
    if (state) {
      const at = player.getLocation();
      state.home = { x: at.getX(), y: at.getY(), z: at.getZ() };
    }
    const brain = brainOf(rec);
    const activity = rec.doing?.activityId ? hub.activityFor(rec, rec.doing.activityId) : null;
    if (brain && activity) brain.replaceRoot(activity, nowMs);
    rec.watch = null;
    tell(player, "brought to you; carrying on.");
  }

  function mainMenu(player) {
    const rec = record() ?? spawnAt(player);
    if (!rec) return;
    owner = player;
    menu(player, NAME, [
      ["Give it a task", (p) => chooseGroup(p)],
      ["Let the planner choose", (p) => {
        const r = record();
        if (!r) return;
        r.queued = null;
        const next = hub.choose(r, Date.now());
        const brain = brainOf(r);
        if (next && brain) brain.replaceRoot(next, Date.now());
        r.sessionEndsAt = Infinity;
        tell(p, `planner picked: ${hub.describe(r, Date.now())}.`);
      }],
      ["What is it doing?", (p) => status(p)],
      ["Bring it here", (p) => bringHere(p)],
      ["Set its levels", (p) => levelsMenu(p)],
      ["Reset to nearest safe spot", (p) => {
        const r = record();
        if (!r) return;
        const to = watchdog.manualReset(r, Date.now(), false);
        tell(p, `moved to ${to.id ?? `${to.x},${to.y}`} and restarted.`);
      }],
      ["Log it out", (p) => {
        const r = record();
        if (!r) return;
        r.player.getForcedLogoutTimer?.().start?.(0);
        r.player.requestLogout?.();
        records.delete(key);
        tell(p, "logged out.");
      }],
    ]);
  }

  api.registerCommand?.("progbot", ({ player, parts }) => {
    const arg = String(parts?.[1] ?? "").toLowerCase();
    if (arg === "here") {
      if (!record()) spawnAt(player);
      else bringHere(player);
      return;
    }
    if (arg === "off") {
      const r = record();
      if (r) {
        r.player.getForcedLogoutTimer?.().start?.(0);
        r.player.requestLogout?.();
        records.delete(key);
      }
      tell(player, "logged out.");
      return;
    }
    if (arg === "status") return status(player);
    mainMenu(player);
  }, PlayerRights?.OWNER, "Progressive Test bot: spawn on your tile and pick its task (::progbot [here|status|off])");

  return { mainMenu };
}

module.exports = { registerTestBot, combatStages };
