"use strict";
const { ATTRIBUTE: TELEPORTS_ATTRIBUTE } = require("./teleports");
/**
 * Auto-skill. The orb by the minimap (orb.js) opens the auto-skill window (atlas-window.js), and closes it again: its
 * click toggles it. That window offers everything auto-skill can do anywhere in the world (the atlas, atlas.js, read from
 * the cache's map at startup), walks the player there and starts; ::autoskill here opens the older window of what's
 * around the player (window.js), described below. ::banks opens the banks window (banks.js): every bank known, nearest first; Go to walks the
 * player to the one picked.
 *
 * While a run goes on, the run panel (panel.js) sits over the top left of the game view: what it's doing and where,
 * how long it has been at it, how many it has done and how many an hour, the XP each skill has gained and its rate,
 * what it has picked up and what that's worth, and Stop. It goes up as the run starts and comes down as it ends.
 *
 * The full auto-skill window (window.js), the orb's right-click Open full (and ::autoskill), lists what can be gathered near the
 * player and the banks nearest (scan.js). The player ticks what to gather, sets each kind's share of the haul,
 * picks where to go when full, and Start sets them gathering (driver.js): with their own clicks, as a player
 * does, so tsps's skills run as they always do (levels, tools, speed, XP). Rocks and trees that deplete are left
 * for the next one of the kind the shares need; a full inventory goes to the bank (opened for the player to bank;
 * when they close it, back and on), on the floor, or ends it. Anything the player does themselves stops it, as do
 * logging out and the window's Stop.
 *
 * The window's rows from the bank, under each skill, do the bank-loop skills the same way (make.js): what the
 * player's bank and inventory
 * make, made a full inventory at a time at the range, furnace, anvil or wheel near the bank (or in the inventory),
 * back to the bank for the next, until the bank runs out.
 */
const path = require("node:path");
const DEFAULTS = require("../data/settings.json");
const { ORBS_GROUP, ORB_BUTTON, rail, buildOrb, mountOrb, showRunning } = require("./orb");
const { BOSS_ORB_BUTTON, NEXT: BOSS_ORB_SPOT, buildBossOrb, attachBossOrb } = require("./bossOrb");
const { buildBossWindow, createBossWindow } = require("./bossWindow");
// Server custom (kofi, 2026-11-28): Auto-bossing's trips (bossTrips.js). Loaded apart, so a fault in it leaves Auto-skill
// and the window as they were.
let createBossTrips = null;
try {
  ({ createBossTrips } = require("./bossTrips"));
} catch (error) {
  console.warn(`[tsps-autoskill] auto-bossing trips are off: ${error?.message ?? error}`);
}
// Server custom (kofi, 2026-11-28): Auto-bossing's first run, Nex (bossNex.js and its seat, bossNexSeat.js). Loaded apart,
// as the trips are: a fault in it leaves Auto-skill, the window and the trips as they were.
let createBossNex = null;
try {
  ({ createBossNex } = require("./bossNex"));
} catch (error) {
  console.warn(`[tsps-autoskill] auto-bossing's Nex run is off: ${error?.message ?? error}`);
}
const { GROUP_ID: HERE_GROUP_ID, buildWindow, createWindow } = require("./window");
const { GROUP_ID, buildAtlasWindow, createAtlasWindow } = require("./atlas-window");
const { createAtlas } = require("./atlas");
const MINIGAMES = (() => {
  try { return require("../data/minigames.json").minigames ?? []; } catch { return []; }
})();
const { buildPanel, createPanel } = require("./panel");
const { buildBanks, createBanks } = require("./banks");
const { createScanner } = require("./scan");
const { createDriver } = require("./driver");
const { createMaker } = require("./make");
const { createTimeBank } = require("./timebank");
const { createLoot } = require("./loot");
const { createSupplies } = require("./supplies");
const { createRecent } = require("./recent");
const { createFullAuto } = require("./fullauto");

const CONFIG_KEY = "TspsAutoSkill";
const PREFIX = "[tsps-autoskill]";
// The orbs come with the gameframe at login; the orb goes in a couple of ticks after.
const MOUNT_AFTER_TICKS = 2;

const tspsPlugin = (file) => require(path.join(__dirname, "..", "..", file));

function startAutoSkill(api) {
  const settings = { ...DEFAULTS, ...(api.getPluginConfig?.(CONFIG_KEY) ?? {}) };
  if (settings.enabled === false) return;
  const core = api.core;
  const say = (text) => console.log(`${PREFIX} ${text}`);
  const isReal = (player) => player != null && player.isPlayerBot?.() !== true && player.isRegistered?.() !== false;
  let widgets = null;
  try {
    widgets = tspsPlugin("interface/widgetGroup");
    if (typeof widgets.createWidgetGroup !== "function") throw new Error("createWidgetGroup is gone");
  } catch (error) {
    console.warn(`${PREFIX} off: this tsps has changed (${error?.message ?? error})`);
    return;
  }

  const scanner = createScanner({ api, core, settings });
  const maker = createMaker({ core, settings });
  // What's picked up from each monster fought (a fight's own Loot view), and bones buried, ashes scattered.
  const loot = createLoot({ api, core, settings, maker });
  // Bank by itself, Drop when full, the food and potions taken on a fight's trips, and Always take (supplies.js).
  const supplies = createSupplies({ api, core, settings, maker });
  // Where the player last auto-skilled, offered from afar in the window (recent.js).
  const recent = createRecent({ api, scanner, settings });
  let driver = null;
  // Auto-skill time, earned by skilling by hand (XP gained while not auto-skilling) and spent auto-skilling.
  const timeBank = createTimeBank({ api, core, settings, isAutoSkilling: (player) => Boolean(driver?.status(player)) });
  // The run panel (panel.js), drawn over the game view while a run goes on; made here so onChange can raise and drop
  // it, and given the same stop a click on the world makes.
  let panel = null;
  // The orb's ring lit while a run goes on -- the walk back to a recent run, and the walk to a bank the banks window
  // sent them on, which was the bank orb's own ring before that orb was taken away.
  // Server custom (kofi, 2026-11-26): Full auto-skill and Grand Exchange buying (fullauto.js), made once the atlas is.
  let fullAuto = null;
  const onChange = (player, running, job, info) => {
    if (player.isPlayerBot?.() === true) return;
    showRunning(player, running);
    panel?.render(player);
    // The player's own stop (Stop, a click during a walk, starting something else) ends a Full auto-skill session; a
    // pause doesn't (its Resume carries the task on).
    if (!running && info?.byPlayer && fullAuto?.active(player) && !driver?.isPaused?.(player)) {
      fullAuto.end(player, "Full auto-skill is off. Start it again from the Auto-skill window.");
    }
  };
  driver = createDriver({ api, core, settings, scanner, say, onChange, timeBank, maker, lootRules: loot, supplies, recent });
  api.onCustomEvent("autoskill:managed-work", (request) => {
    const { player, action } = request;
    if (player?.isPlayerBot?.() !== true) return;
    if (action === "start") request.reason = driver.startManaged(player, request);
    if (action === "stop" && driver.managed(player)) driver.stop(player, null);
    // Server custom (kofi, 2026-11-23): progressive bots use Auto-skill as a player does with its window: the
    // world's jobs for a skill (the atlas's rows), a job's places (nearest first), the tools it takes, and the
    // trip the window plans (bank on the way, the tools out, the walk, the run, banking when full), run managed so
    // the bot's brain can query and stop it.
    if (action === "jobs") request.rows = atlas.ready() ? atlas.catalog(player).filter((row) => row.skill === request.skill) : null;
    if (action === "places") request.places = atlas.ready() ? atlas.places(player, request.key) : null;
    if (action === "tools") request.tools = scanner.toolNeeds?.(request.key) ?? [];
    if (action === "trip") request.reason = startBotTrip(player, request);
    // Server custom (kofi, 2026-11-24): a bot's straight trip through its owner's house (teleports.js botHouseTrip).
    if (action === "house-trip") {
      request.went = driver.travel?.teleports?.botHouseTrip?.(player, request.at) === true;
    }
    // Server custom (kofi, 2026-11-24): a walk with Auto-skill's route planner (doors, stairs, ladders, the bots'
    // quest walks): { at: { x, y, z }, name, reach }.
    if (action === "walk") request.reason = request.at ? driver.walkTo(player, { name: request.name ?? "there", at: request.at }, { managed: true, reach: request.reach }) : "No place given.";
    request.running = driver.managed(player);
    if (action === "query") request.reason = driver.managedOutcome(player);
  });
  // Server custom (kofi, 2026-11-27, Fable watchdog): a walking route between two tiles for a walker who isn't in the
  // world (the bots' near mode), from the route planner's read-only planPaper (travel.js). request.promise resolves to
  // the tiles along it ([x, y, z], thinned) or null. Nothing of Auto-skill's own is read or changed by it.
  api.onCustomEvent("autoskill:paper-route", (request) => {
    if (!request?.player || !request.from || !request.to) return;
    request.promise = driver?.travel?.planPaper?.(request.player, request.from, request.to, request.options ?? {}) ?? null;
  });
  // Server custom (kofi, 2026-11-27, Fable watchdog): every kind's places, asked without a player (the bots' near mode
  // places background bots at the trees, rocks, fishing spots, stalls, courses and monsters of their jobs). Read only.
  api.onCustomEvent("autoskill:atlas-index", (request) => {
    if (!atlas.ready() || typeof atlas.keys !== "function") return;
    // Every place of every kind (kofi, 2026-11-27 21:10: "make the change just make sure it doesnt effect player autoskill"):
    // until then only each kind's 8 biggest. Copies only: the atlas's own lists are not handed out or changed.
    request.index = atlas.keys().map((key) => ({ key, places: atlas.placesOf(key).map((place) => [place.x, place.y, place.z ?? 0, place.count ?? 1]) }))
      .filter((entry) => entry.places.length);
  });
  // Server custom (kofi, 2026-11-23): a bot's trip to a job (the window's own plan for it), managed.
  function startBotTrip(player, { key, label, place }) {
    if (!atlas.ready()) return "The atlas isn't ready yet.";
    if (driver.status(player)) return "That bot is already working.";
    // A full bag ends the run: the bot banks with its own code (its activity's bank step) and sets off again. Auto-skill's
    // bank-screen clicks don't work for a bot ("the bank wouldn't open", 2026-11-24).
    const plan = { picks: [{ key, label: label ?? key, weight: 100 }], whenFull: "stop", doing: label ?? key };
    const { trip } = atlas.tripFor(player, { key, place, bank: null, plan });
    return driver.startTrip(player, { ...trip, managed: true });
  }
  // The world atlas (atlas.js): every place auto-skill can work, read from the cache's map after the server starts.
  const atlas = createAtlas({
    core, settings, scanner, maker, travel: driver.travel, minigames: MINIGAMES, say,
    questDone: (player, name) => {
      const request = { player, name, complete: false };
      api.emitCustomEvent("quest:is-complete", request);
      return request.complete === true;
    },
    describeBlockers: (missing) => {
      const reasons = [...new Set((missing[0] ?? []).map((reason) => {
        const text = String(reason);
        const quest = /^quest (.+)$/.exec(text);
        if (quest) return `the quest ${quest[1]}`;
        if (/^items /.test(text)) return "an item you don't have";
        if (/^(varbit|varp) /.test(text)) return "something you haven't done yet";
        return text;
      }))];
      return reasons.length ? `the way there needs ${reasons.join(" and ")}` : null;
    },
  });
  const timeLeft = (player) => (timeBank.enabled ? {
    seconds: timeBank.balance(player), max: timeBank.max(),
    text: timeBank.describe(timeBank.balance(player)), maxText: timeBank.describe(timeBank.max()),
  } : null);
  // The Auto-skill window (atlas-window.js): anything, anywhere, picked from one list; the orb's and ::autoskill's.
  fullAuto = createFullAuto({ core, atlas, scanner, maker, driver, supplies, isReal });
  const window = createAtlasWindow({
    api, core, atlas, recent, minigames: MINIGAMES, fullAuto,
    taskCamp: driver.taskCampPreview,
    startTrip: (player, trip) => driver.startTrip(player, trip),
    start: (player, plan) => driver.start(player, plan),
    goBack: (player, entry, plan) => driver.walkTo(player, { name: `where you were ${entry.doing}`, at: entry.at }, { then: plan }),
    stop: (player, why, options) => driver.stop(player, why, options),
    status: (player) => driver.status(player),
    bank: timeLeft, loot, supplies,
  });
  // The window of what's around the player (window.js), ::autoskill here: several jobs at once, shared by weight.
  const here = createWindow({
    scan: (player) => ({ ...scanner.scan(player), makes: maker.rows(player), recent: recent.rows(player) }),
    // A recent run gone back to: walked there (the travel planner's route), and started on arriving.
    goBack: (player, entry, plan) => driver.walkTo(player, { name: `where you were ${entry.doing}`, at: entry.at }, { then: plan }),
    start: (player, plan) => driver.start(player, plan),
    taskBankPreview: driver.taskBankPreview,
    taskLoot: driver.taskLoot,
    stop: (player, why, options) => driver.stop(player, why, options),
    status: (player) => driver.status(player),
    bank: timeLeft,
    loot,
    supplies,
  });

  panel = createPanel({
    api,
    summary: (player) => driver.summary(player),
    pause: (player) => driver.pause(player, "Auto-skill is paused. Resume it in the panel."),
    // Resume answers why it can't, when it can't (no auto-skill time left, nothing there any more).
    resume: (player) => {
      const refused = driver.resume(player);
      if (refused) player.getPacketSender().sendMessage(refused);
    },
    // The close box: the only full stop.
    stop: (player) => {
      fullAuto?.end(player, "Full auto-skill is off.");
      return driver.cancel(player, "You stop auto-skilling.");
    },
  });
  const banks = createBanks({ scanner, driver });

  api.registerCustomInterface(buildAtlasWindow(widgets));
  api.registerCustomInterface(buildWindow(widgets));
  api.registerCustomInterface(buildPanel(widgets));
  api.registerCustomInterface(buildBanks(widgets));
  api.registerCustomInterface(buildOrb(widgets));
  // The orbs' rail (orbRail.js), the one host group on the minimap orbs' root that any add-on's orb rides. This
  // plugin keeps none of its own on it now, but it owns the rail and registers it, so a group is there to mount.
  rail.register(api, widgets);
  // Server custom (kofi, 2026-11-24): the Auto-bossing orb (bossOrb.js), on the rail right of the Auto-skill orb.
  api.registerCustomInterface(buildBossOrb(widgets));
  const bossOrbAdviser = new WeakMap();
  attachBossOrb((player) => (isReal(player) && player.getAttribute?.(core.MOBILE_CLIENT_ATTRIBUTE) !== true
    ? (bossOrbAdviser.get(player) ? BOSS_ORB_SPOT.besideAdviser : BOSS_ORB_SPOT.adviserSlot) : null));
  // Server custom (kofi, 2026-11-26): the orb opens the Auto-bossing window (bossWindow.js), and closes it again:
  // Solo bosses and Group bosses, then that kind's bosses. Player-only; the runs themselves are to come.
  api.registerCustomInterface(buildBossWindow(widgets));
  // Server custom (kofi, 2026-11-28: "add the trips to the player auto-bossing, use it the same as auto skill"): a trip
  // is the walk to the way in to a boss's lair, made with Auto-skill's own walk (driver.walkTo). A player starts one
  // with the window's Go there or ::autoboss <boss>; a bot with "autoboss:managed-trip", as it starts its skilling with
  // "autoskill:managed-work" (bossTrips.js has the event's words).
  let bossTrips = null;
  try {
    bossTrips = createBossTrips ? createBossTrips({
      walkTo: (player, place, options) => driver.walkTo(player, place, options),
      managed: (player) => driver.managed(player),
      managedOutcome: (player) => driver.managedOutcome(player),
      stop: (player) => driver.stop(player, null),
    }) : null;
  } catch (error) {
    bossTrips = null;
    console.warn(`${PREFIX} auto-bossing trips are off: ${error?.message ?? error}`);
  }
  if (bossTrips) {
    api.onCustomEvent("autoboss:managed-trip", (request) => {
      try {
        bossTrips.onManaged(request);
      } catch (error) {
        if (request) request.reason = "The trip couldn't start.";
        console.warn(`${PREFIX} auto-bossing trip failed: ${error?.stack ?? error}`);
      }
    });
  }
  // Server custom (kofi, 2026-11-28 00:28 and 00:52): Nex, started in her lobby (bossNex.js): the player's bot team asked
  // for with /lft, a private fight entered and fought as her bots fight it, home when the Saradomin brews run out.
  // Player-only, on a tick of its own. Of Auto-skill it only asks whether the player is on a run, and ends that run
  // before its own starts.
  let bossNex = null;
  try {
    bossNex = createBossNex ? createBossNex({
      api, core, isReal, say,
      skilling: (player) => driver.active?.(player) ?? Boolean(driver.status(player)),
      stopSkilling: (player) => driver.stop(player, "You stop auto-skilling.", { byPlayer: true }),
    }) : null;
  } catch (error) {
    bossNex = null;
    console.warn(`${PREFIX} auto-bossing's Nex run is off: ${error?.message ?? error}`);
  }
  const bossWindow = createBossWindow({ trips: bossTrips, runs: bossNex });
  api.onInterfaceActionButton(bossWindow.clickable, (event) => bossWindow.onClick(event));
  api.onInterfaceActionButton([BOSS_ORB_BUTTON], ({ player }) => {
    if (isReal(player)) bossWindow.toggle(player);
    return true;
  });
  api.registerCommand("autoboss", ({ player, parts }) => {
    if (!isReal(player)) return true;
    // ::autoboss <boss>: straight off on that boss's trip (a name, the start of one, or its key); alone, the window.
    const which = (parts ?? []).slice(1).join(" ").trim();
    // ::autoboss nex [4|2|1] in her lobby starts her run (bossNex.js); anywhere else it is the trip to her, as before.
    try {
      if (which && bossNex?.command(player, which)) return true;
    } catch (error) {
      console.warn(`${PREFIX} auto-bossing's Nex run failed to start: ${error?.stack ?? error}`);
    }
    if (which && bossTrips) {
      const refused = bossTrips.start(player, which);
      if (refused) player.sendMessage?.(refused);
      return true;
    }
    bossWindow.open(player);
    return true;
  }, undefined, "Open auto-bossing, or ::autoboss <boss> to walk to one");
  api.onInterfaceActionButton(window.clickable, (event) => window.onClick(event));
  api.onInterfaceActionButton(here.clickable, (event) => here.onClick(event));
  api.onInterfaceActionButton(panel.clickable, (event) => panel.onClick(event));
  api.onInterfaceActionButton(banks.clickable, (event) => banks.onClick(event));
  // The orb opens the auto-skill window (window.js), and closes it again when it's already up: one option, no
  // right-click menu (Luka 11-13). The banks window is ::banks.
  api.onInterfaceActionButton([ORB_BUTTON], ({ player }) => {
    if (isReal(player)) window.toggle(player);
    return true;
  });
  api.onCustomEvent("interface:closed", ({ player, interfaceId }) => {
    if (interfaceId === GROUP_ID) window.onClosed(player);
    if (interfaceId === HERE_GROUP_ID) here.onClosed(player);
  });
  // ::autoskill opens the window (the orb's, for a client without it); ::autoskill here the one of what's around;
  // ::autoskill stop stops.
  api.persistAttribute?.(TELEPORTS_ATTRIBUTE, true);
  api.registerCommand("autoskill", ({ player, parts }) => {
    const word = String(parts?.[1] ?? "").toLowerCase();
    if (word === "stop") {
      fullAuto?.end(player, "Full auto-skill is off.");
      driver.stop(player, "You stop auto-skilling.", { byPlayer: true });
    }
    // Server custom (kofi, 2026-11-26): ::autoskill full | fullbuy, the window's two Full auto-skill buttons.
    else if (word === "full" || word === "fullbuy") {
      const refused = isReal(player) ? fullAuto?.start(player, { buy: word === "fullbuy" }) : null;
      if (refused) player.getPacketSender?.()?.sendMessage?.(refused);
    }
    else if (word === "tele" || word === "teleports") {
      // Server custom (kofi, 2026-11-24): ::autoskill tele on|off, the long-walk teleports (teleports.js).
      const choice = String(parts?.[2] ?? "").toLowerCase();
      const on = choice === "on" ? true : choice === "off" ? false : player.getAttribute(TELEPORTS_ATTRIBUTE) === false;
      player.setAttribute(TELEPORTS_ATTRIBUTE, on);
      player.getPacketSender?.()?.sendMessage?.(`Auto-skill teleports are ${on ? "on: long walks start with your house or a tablet" : "off"}.`);
    }
    else if (word === "here") here.open(player);
    else window.open(player);
    return true;
  }, undefined, "Open auto-skill");
  // Server custom (kofi, 2026-11-23): ::bethebot (the progressive bots' old "play my account") now opens Auto-skill.
  api.registerCommand("bethebot", ({ player }) => {
    if (!isReal(player)) return true;
    player.getPacketSender?.()?.sendMessage?.("::bethebot is now Auto-skill: pick what to do, and it plays it for you.");
    window.open(player);
    return true;
  }, undefined, "Open auto-skill (was: your account plays as a progressive bot)");
  // ::banks opens the banks window, as the orb's right-click Banks does (and for a client without the orb).
  api.registerCommand("banks", ({ player }) => {
    banks.open(player);
    return true;
  }, undefined, "Open the banks list");
  // Whether the client shows the Activity Adviser, read from what the server sent it, as the game's own check reads
  // it (script 2481): Tutorial Island done (varp 281, or 2686, at 1000 or more) and the Adviser not hidden in the
  // settings (varbit 5368). The orb makes room for it (orb.js).
  const ADVISER = { tutorialVarps: [281, 2686], done: 1000, hiddenVarbit: 5368 };
  const adviserShown = (player) => {
    const sender = player.getPacketSender();
    if (typeof sender.getVarp !== "function") return true;
    const done = ADVISER.tutorialVarps.some((varp) => sender.getVarp(varp) >= ADVISER.done);
    return done && (typeof sender.getVarbit !== "function" || sender.getVarbit(ADVISER.hiddenVarbit) === 0);
  };

  // The orb: after login, after the welcome screen's Play (which sends the gameframe again), whenever the orbs are
  // mounted anew (a switch between the desktop and mobile layouts), and when Tutorial Island is done.
  const mountAt = new Map();
  let ticks = 0;
  const mount = (player) => {
    if (!isReal(player) || player.getAttribute?.(core.MOBILE_CLIENT_ATTRIBUTE) === true) return;
    const adviser = adviserShown(player);
    mountOrb(player, Boolean(driver.status(player)), adviser);
    bossOrbAdviser.set(player, adviser);
    rail.mount(player);
    // A fresh gameframe takes every overlay with it; a run that's still going gets its panel back.
    panel.render(player);
  };
  api.onPlayerLogin(({ player }) => {
    if (isReal(player)) mountAt.set(player, ticks + MOUNT_AFTER_TICKS);
  });
  api.onCustomEvent("gameframe:ready", ({ player }) => mountAt.set(player, ticks + 1));
  api.onCustomEvent("interface:opened", ({ player, groupId }) => {
    if (groupId === ORBS_GROUP) mountAt.set(player, ticks + 1);
  });
  api.onCustomEvent("tutorial:completed", ({ player }) => {
    if (isReal(player)) mountAt.set(player, ticks + 1);
  });
  api.onPlayerLogout(({ player }) => {
    mountAt.delete(player);
    fullAuto?.end(player, null);
    driver.stop(player, null);
  });

  class AutoSkillTick extends core.Task {
    constructor() {
      super(1, "tsps-autoskill", false);
    }
    execute() {
      ticks++;
      try {
        for (const [player, at] of mountAt) {
          if (at > ticks) continue;
          mountAt.delete(player);
          mount(player);
        }
        driver.tick();
        fullAuto?.tick();
        // The panel counts up with the run: redrawn each tick, and only what changed is sent.
        for (const player of driver.running()) if (isReal(player)) panel.render(player);
      } catch (error) {
        console.warn(`${PREFIX} tick failed: ${error?.stack ?? error}`);
      }
    }
  }

  // Each part hooked into tsps, on or off, in one line once the server is up (the seam check after a tsps update).
  const seams = ((globalThis[Symbol.for("tsps-addons.seams")] ??= { addons: {}, telling: false }).addons.autoskill = {
    window: true, atlas: true, panel: true, timeBank: timeBank.seams.experience, ...scanner.seams, ...driver.seams,
  });
  // The drop tables answer npc-drops:describe (tsps's NpcDrops) once every plugin has registered.
  const makeSeams = () => Object.assign(seams, maker.seams(), scanner.lateSeams(), { lootTables: loot.answers() });
  api.onServerStartup(() => {
    core.TaskManager.submit(new AutoSkillTick());
    // Native Hunter, Farming and minigame startup hooks fill the tables the atlas reads.
    setImmediate(async () => {
      try {
        await atlas.build();
        makeSeams();
        console.info(`[tsps-seams] autoskill ${JSON.stringify(seams)}`);
        say(`on: Auto-skill orb and world catalogue, local scan radius ${settings.scanRadius} tiles`);
      } catch (error) {
        console.warn(`${PREFIX} atlas failed: ${error?.stack ?? error}`);
      }
    });
  });
}

module.exports = { startAutoSkill };
