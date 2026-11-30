"use strict";

/**
 * Progressive bots (server custom, kofi, 2026-11-22).
 *
 * Saved accounts that start as fresh level-3s and play the game up by themselves. Each
 * bot is a real persistent player (levels, XP, items and bank kept by the normal player
 * save) plus a personality kept here in data/saves/progressive-bots.json. Every 10-30
 * minutes, or when its activity ends, the planner (Planner.PlayerBots.js) picks what it
 * does next from every activity its levels allow; the ordinary bot brain then plays it
 * (combat training, woodcutting, mining, fishing... through the real skill plugins, so
 * all XP is earned).
 *
 * For now they stay on F2P land (AreaLimit.PlayerBots.js), outside the Wilderness.
 *
 * Config: data/definitions/bot-progressive.json. Command: ::pbots, ::pbot <name>.
 * Log: logs/progressive-bots.log (PROGRESSIVE_BOTS_LOG=0 to silence).
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { attachBrain } = require("../brain/AttachBrain.PlayerBots");
const { setAreaLimit } = require("../brain/AreaLimit.PlayerBots");
const { chooseName } = require("../ai/Names.PlayerBots");
const { planNext, rollPersona } = require("./Planner.PlayerBots");
const { createWatchdog } = require("./Watchdog.PlayerBots");
const { registerTestBot, combatStages } = require("./TestBot.PlayerBots");
const { registerLookup } = require("./Lookup.PlayerBots");
const EarnedGear = require("../lib/EarnedGear.PlayerBots");
// Server custom (kofi, 2026-11-23): Group Ironman teams share one bank each.
const TeamBank = require("../lib/TeamBank.PlayerBots");
// Server custom (kofi, 2026-11-24): what an iron could make now (make skills through Auto-skill).
const AutoSkillMethods = require("../brain/actions/AutoSkill.PlayerBots");
const { createTravelActivity } = require("../ai/Activities.PlayerBots");
const { createIronShops } = require("./IronShops.PlayerBots");
const { registerBeTheBot } = require("./BeTheBot.PlayerBots");
const { createQuestEngine } = require("./Quests.PlayerBots");
const { createLooter } = require("./Looter.PlayerBots");
const { createClues } = require("./Clues.PlayerBots");
const { createSlayer } = require("./Slayer.PlayerBots");
const { createNearDoors } = require("./NearDoors.PlayerBots");
let dressBest = () => false;
try {
  ({ dressBest } = require("../brain/actions/TrainCombat.PlayerBots"));
} catch {
  // no dressing: gear goes on when it fights
}
const { createTeleports } = require("../lib/Teleports.PlayerBots");
const { setTravelHook, requestMovement: requestBotMovement, peekMovementRequest: peekBotMovement } = require("../behaviours/navigation/Navigation.PlayerBots");
// The style a personality wears outside combat (and Zezima's from his config).
// pvm-regular / pvp-regular: Luka's personalities (living/Living.PlayerBots.js); bots moved from archer or mage keep
// their own style (profile.lastStyle wins).
const MAIN_STYLE = { warrior: "melee", archer: "ranged", mage: "magic", "pvm-regular": "melee", "pvp-regular": "melee" };
const { registerWatchdogs } = require("./Watchdogs.PlayerBots");
// Server custom (kofi, 2026-11-25): Luka's Living World in the background (living/World.Living.js).
const { createLivingWorld } = require("./living/World.Living");
// Server custom (kofi, 2026-11-25): Luka's builds for the normal bots (pures, skillers, zerkers): living/Builds.Living.js.
const { createBuilds } = require("./living/Builds.Living");

const CONFIG_PATH = path.join(process.cwd(), "data", "definitions", "bot-progressive.json");
const ACTIVITIES_PATH = path.join(process.cwd(), "data", "definitions", "bot-activities.json");
const SAVE_PATH = path.join(process.cwd(), "data", "saves", "progressive-bots.json");
const LOG_PATH = path.join(process.cwd(), "logs", "progressive-bots.log");
const BOT_ATTRIBUTE = "progressive:bot";
// The Wilderness, above and below ground (a Slayer bot may go anywhere else).
function inWildernessBox(x, y) {
  return x >= 2944 && x <= 3392 && ((y >= 3520 && y <= 3967) || (y >= 9920 && y <= 10431));
}
// Tasks done on the ground floor: a bot upstairs with one of these is walked down (tick).
const GROUND_GROUPS = new Set(["melee", "ranged", "magic", "woodcutting", "mining", "fishing", "slayer", "crafting",
  // Server custom (kofi, 2026-11-23): the Auto-skill groups (Luka's tsps bot framework).
  "fletching", "smithing", "cooking", "firemaking", "prayer", "farming", "herblore", "hunter"]);
const DOWNSTAIRS_EVERY_MS = 10000;
const STYLE_ATTRIBUTE = "bot:combat-style";
const HISTORY_KEPT = 30;
const LOG_KEPT = 60;
const LOOT_KEPT = 100;
const SELL_AT_ATTRIBUTE = "bot:sell-at";
// Fewer free bag slots than this when a new task starts: bank everything first.
const BANK_FIRST_BELOW = 14;
let progressiveBankTrip = null;
const SNAPSHOT_MS = 60000;
// Server custom (kofi, 2026-11-26, watchdog): the roster is ~17 MB; writing it every 2 s (indented) cost 50-125 ms of
// the tick each time (slow ProgressiveTick). Plain JSON, written at most every 30 s; "soon" saves within 5 s.
const SAVE_DEBOUNCE_MS = 30000;
const SAVE_SOON_MS = 5000;
// A due switch that hits a fight or an overlay tries again this much later.
const SWITCH_RETRY_MS = 20000;
// A bot that logged out (or never got in) is brought back after this long.
const RESPAWN_DELAY_MS = 15000;

const LOG_ON = process.env.PROGRESSIVE_BOTS_LOG !== "0";
function fileLog(botApi, event, data = {}) {
  if (LOG_ON) {
    try {
      fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
      fs.appendFileSync(LOG_PATH, `${new Date().toISOString()} ${event} ${JSON.stringify(data)}\n`);
    } catch {
      // logging never breaks the bots
    }
  }
  try {
    botApi?.log?.(event, data);
  } catch {
    // ignore
  }
}

const rand = (min, max) => min + Math.random() * (max - min);
const between = (pair, fallback) => (Array.isArray(pair) && pair.length === 2 ? pair.map(Number) : fallback);

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

/** A password nobody can log in with: these accounts are only ever played by the server. */
function lockedPassword() {
  return `${crypto.randomBytes(16).toString("hex")}:${crypto.randomBytes(32).toString("hex")}`;
}

/** Required level per activity id (bot-activities.json `fields.level`, through `fieldsFrom`). */
function activityLevels() {
  const raw = readJson(ACTIVITIES_PATH, {});
  const fields = new Map();
  const levels = new Map();
  for (const definition of raw.activities ?? []) {
    const own = definition.fieldsFrom ? { ...(fields.get(definition.fieldsFrom) ?? {}), ...(definition.fields ?? {}) } : definition.fields ?? {};
    fields.set(definition.id, own);
    levels.set(definition.id, Number(own.level ?? 1) || 1);
  }
  return levels;
}

/**
 * The F2P test: inside a world.json "f2p" zone (x/y only, every plane), and outside the
 * config's `exclude` boxes (the Wilderness, above and below ground).
 */
function createF2pTest(core, config) {
  let WorldDefinition = core?.WorldDefinition ?? null;
  if (!WorldDefinition?.getWorldDefinition) {
    try {
      WorldDefinition = require("../../../src/main/typescript/elvarg/game/definition/WorldDefinition");
    } catch {
      WorldDefinition = null;
    }
  }
  const zones = (WorldDefinition?.getWorldDefinition?.()?.zones ?? [])
    .filter((zone) => zone.tags?.includes?.("f2p") && zone.minX !== undefined);
  const exclude = (config.area?.exclude ?? []).filter((box) => Number.isFinite(box?.minX));
  // Server custom (kofi, 2026-11-23): world.json's "pvp" zones are always off limits too (the Wilderness Slayer Cave,
  // the Wilderness boss lairs and other PvP land outside the exclude boxes), now that the whole map is open.
  const pvp = (WorldDefinition?.getWorldDefinition?.()?.zones ?? [])
    .filter((zone) => zone.tags?.includes?.("pvp") && zone.minX !== undefined);
  // Members land opened region by region (config area.members), on top of the F2P zones.
  const members = (config.area?.members ?? []).filter((box) => Number.isFinite(box?.minX) && box.enabled !== false);
  const inBox = (box, x, y) => x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY;
  if (!zones.length && !members.length) return null;
  // Server custom (kofi, 2026-11-25): "remove the wilderness restriction fully": with area.wildernessOpen the Wilderness
  // (surface, caves, the Slayer cave, the lairs: world.json's "pvp" zones) is open to every bot, F2P ones too.
  const wildOpen = config.area?.wildernessOpen === true;
  const wild = (x, y) => inWildernessBox(x, y) || pvp.some((zone) => inBox(zone, x, y));
  const shut = (x, y) => exclude.some((box) => inBox(box, x, y)) || (!wildOpen && pvp.some((zone) => inBox(zone, x, y)));
  const free = (x, y) => ((zones.some((zone) => inBox(zone, x, y)) && !shut(x, y)) || (wildOpen && wild(x, y) && !exclude.some((box) => inBox(box, x, y))));
  const any = (x, y) => (((zones.some((zone) => inBox(zone, x, y)) || members.some((box) => inBox(box, x, y))) && !shut(x, y))
    || (wildOpen && wild(x, y) && !exclude.some((box) => inBox(box, x, y))));
  // `any`: F2P and the open members land; `.free`: F2P only (a bot below the members total level).
  any.free = free;
  any.pvp = (x, y) => pvp.some((zone) => inBox(zone, x, y));
  return any;
}

function startProgressiveBots(options = {}) {
  const { api, botApi, runtime, registry, world, resetMovementState } = options;
  const config = readJson(CONFIG_PATH, null);
  const core = api?.core;
  if (!config || !core || !runtime || !registry) return null;
  if (config.enabled === false) return null; // the whole feature off: no bots, no commands
  const log = (event, data) => fileLog(botApi, event, data);
  const { Skill, Item, ItemIdentifiers, Location, PlayerRights } = core;
  const persistence = core.GameConstants?.PLAYER_PERSISTENCE;
  const groups = config.groups ?? {};
  const personas = config.personas ?? {};
  const levelsById = activityLevels();
  const f2p = config.area?.f2pOnly === false ? null : createF2pTest(core, config);
  if (config.area?.f2pOnly !== false && !f2p) log("progressive_no_f2p_zones", {});
  const [sessionMin, sessionMax] = between(config.sessionMinutes, [10, 30]);

  // --- roster (personality, history; levels and items live in the player save) ---
  const roster = readJson(SAVE_PATH, null) ?? { bots: [] };
  if (!Array.isArray(roster.bots)) roster.bots = [];
  // Ironmen (config "irons": { ironman, hardcore }): their own list, on top of `count`.
  if (!Array.isArray(roster.irons)) roster.irons = [];
  // Group Ironman teams (config "gimTeams"): their own list, always on, like the ironmen (2026-11-23).
  if (!Array.isArray(roster.gims)) roster.gims = [];
  // Server custom (kofi, 2026-11-23): sessions left over from before a restart sent bots straight back
  // out on login (session already over) with a 20-240 min break, until 42 of 500 were online. Once:
  // those breaks are lifted (roster.sessionFix marks it done).
  if (roster.sessionFix !== "2026-11-23") {
    for (const profile of roster.bots) {
      if (profile) {
        profile.restUntil = 0;
        profile.sessionUntil = 0;
      }
    }
    roster.sessionFix = "2026-11-23";
  }
  // Server custom (kofi, 2026-11-25): builds (living/Builds.Living.js). Existing normal bots get one their levels still
  // fit (else main); new ones roll by Luka's weights. Saved with the roster at its next save.
  let builds = null;
  try {
    builds = createBuilds({ core, log });
    for (const profile of roster.bots) if (profile) builds.assign(profile);
  } catch (error) {
    builds = null;
    log("progressive_builds_failed", { error: String(error?.stack ?? error) });
  }
  const ironCounts = { ironman: Math.max(0, Math.floor(Number(config.irons?.ironman ?? 0))), hardcore: Math.max(0, Math.floor(Number(config.irons?.hardcore ?? 0))) };
  const ironTotal = ironCounts.ironman + ironCounts.hardcore;
  // Server custom (kofi, 2026-11-25): a slot keeps the mode it was made with. The old rule (slot < ironman count)
  // turned the hardcores in slots 20-39 into ironmen when the counts went from 20/20 to 50/50. A new slot takes
  // whichever mode is short of its count.
  const ironModeFor = (slot) => {
    const saved = roster.irons[slot]?.mode;
    if (saved === "ironman" || saved === "hardcore") return saved;
    const have = { ironman: 0, hardcore: 0 };
    for (const profile of roster.irons) if (profile && profile.mode in have) have[profile.mode]++;
    return have.ironman < ironCounts.ironman ? "ironman" : "hardcore";
  };
  // Server custom (kofi, 2026-11-23): Group Ironman teams (config "gimTeams": [{ name, size }], 2-5 each), always on,
  // Group Ironman mode, one shared team bank each and no bank of their own (TeamBank.PlayerBots.js).
  const gimTeams = (config.gimTeams ?? []).map((team, index) => ({ id: index + 1, name: String(team?.name ?? `Group ${index + 1}`),
    size: Math.max(0, Math.min(5, Math.floor(Number(team?.size ?? 0)))), boost: team?.boost ?? null,
    // Server custom (kofi, 2026-11-25): `focus` (the team plays its best: chores, together, a BIS copy each, double pots) and
    // `featured` (the #1 team: milestone broadcasts). Tick Perfect.
    focus: team?.focus === true, featured: team?.featured === true,
    // Server custom (kofi, 2026-11-25 23:30): `alwaysLive` (Tick Perfect): always in, never on a team break.
    alwaysLive: team?.alwaysLive === true,
    // Server custom (kofi, 2026-11-26): a team's own personality (Tick Perfect: "tryhard-tick-perfect"), every member's.
    persona: personas[team?.persona] ? String(team.persona) : null })).filter((team) => team.size > 0);
  const alwaysLiveTeam = (id) => gimTeams.find((team) => team.id === id)?.alwaysLive === true;
  // Server custom (kofi, 2026-11-25 23:45): a member of an always-live team on a Living World stint (teamTrips): it stays in
  // the Living World loop until the stint is up, then it's free to come back live. Never on a break either way.
  const onTrip = (profile, nowMs) => {
    const trip = profile?.lw?.trip;
    return !!trip && nowMs - (Number(trip.at) || 0) < (Number(trip.stayMs) || 0);
  };
  /**
   * A team's one-off level boost (gimTeams[].boost: { skills: [min, max], combat: [min, max] }), the first time each
   * member logs in: every skill rolled in `skills` and the combat skills in `combat`, only ever raised, with the XP
   * to match; marked in the roster (profile.boosted) and saved at once. Tick Perfect starts as members this way.
   */
  const COMBAT_SKILL_NAMES = new Set(["attack", "strength", "defence", "hitpoints", "ranged", "magic", "prayer"]);
  function boostLevels(bot, profile, boost) {
    const manager = bot.getSkillManager?.();
    // Server custom (kofi, 2026-11-25): a boost with a new `id` runs once more (Tick Perfect's best-team boost).
    if (!manager || (profile.boosted && (profile.boostedId ?? null) === (boost?.id ?? null))) return;
    let SkillManager = null;
    try {
      ({ SkillManager } = require(path.join(__dirname, "..", "..", "..", "src", "main", "typescript", "elvarg", "game", "content", "skill", "SkillManager")));
    } catch {
      SkillManager = null;
    }
    if (!SkillManager?.getExperienceForLevel) return;
    const roll = (band, fallback) => {
      const [low, high] = Array.isArray(band) && band.length === 2 ? band.map(Number) : fallback;
      return Math.floor(low + Math.random() * (high - low + 1));
    };
    for (const skill of Skill.values()) {
      const name = String(skill.getName?.() ?? "").toLowerCase();
      if (!name || name === "skill") continue;
      let level = COMBAT_SKILL_NAMES.has(name) ? roll(boost.combat, [35, 45]) : roll(boost.skills, [20, 35]);
      level = Math.max(name === "hitpoints" ? 10 : 1, Math.min(99, level));
      if (level <= Number(manager.getMaxLevel(skill) ?? 1)) continue;
      manager.setCurrentLevel(skill, level, false).setMaxLevels(skill, level, false).setExperience(skill, SkillManager.getExperienceForLevel(level));
    }
    manager.updateSkills?.();
    try {
      bot.getPacketSender?.()?.sendSkills?.();
    } catch {
      // only matters to a client
    }
    profile.boosted = new Date().toISOString();
    profile.boostedId = boost?.id ?? null;
    addLog(profile, `Team boost: started at total level ${totalLevel(bot)} (members)`);
    log("gim_boost", { bot: profile.name, total: totalLevel(bot) });
    saveRoster();
    try {
      api.emitCustomEvent?.("persistence:save", { player: bot, reason: "gim-boost" });
    } catch {
      // the next autosave catches it
    }
  }
  /**
   * Server custom (kofi, 2026-11-25 23:40): a team boost's `kit` (Tick Perfect: "they still didn't get the gear and bank
   * update"; no boss items, they earn those): perMember items x the team size and the team totals, into the team bank,
   * once per team. The combat routine wears the best its levels allow.
   */
  function grantTeamKit(teamEntry) {
    if (!TeamBank?.bankFor) return;
    roster.lwTeams ??= {};
    const state = (roster.lwTeams[teamEntry.id] ??= {});
    state.kitsGiven ??= state.kitId ? [state.kitId] : [];
    // `kit` and any later `kits` (Kofi 23:59: one Bow of Faerdhinen set to start with), each once, one a call.
    const kit = [teamEntry?.boost?.kit, ...(teamEntry?.boost?.kits ?? [])].find((entry) => entry?.id && !state.kitsGiven.includes(entry.id));
    if (!kit) return;
    const bank = TeamBank.bankFor(`team${teamEntry.id}`);
    if (!bank) return;
    let given = 0;
    const missing = [];
    const add = (name, amount) => {
      const id = ItemIdentifiers[name];
      if (!Number.isInteger(id)) {
        missing.push(name);
        return;
      }
      bank.adds(id, Math.max(1, Math.floor(Number(amount) || 1)));
      given++;
    };
    for (const name of kit.perMember ?? []) add(name, teamEntry.size);
    for (const [name, amount] of Object.entries(kit.team ?? {})) add(name, amount);
    state.kitId = kit.id;
    state.kitsGiven.push(kit.id);
    state.kitAt = new Date().toISOString();
    log("gim_team_kit", { team: teamEntry.name, kit: kit.id, items: given, missing });
    saveRoster();
  }
  /**
   * Server custom (kofi, 2026-11-24): a one-time random boost for 100 random bots (config randomBoost; false turns it
   * off, a new `id` runs it again on another 100). A few (8) go to about 1500 total level, the rest to 200-1000. Each
   * gets the levels, coins in its bank to match (about total^2 x 3-6: ~0.2-0.6M at 200, 3-6M at 1000, 7-13M at 1500,
   * spent on gear and tools by its usual Grand Exchange upgrade trips), and the quests to match: every free one, the
   * two quetzal quests, and a share of the members ones that grows with its total level. Normal bots only (not Zezima,
   * not ironmen or Group Ironman teams). Picked once, applied when each one logs in.
   */
  const RANDOM_BOOST = config.randomBoost === false ? null : {
    id: "2026-11-24c", count: 100, high: 8, highTotal: [1400, 1600], lowTotal: [200, 1000], coinsPerTotalSquared: [3, 6],
    ...(config.randomBoost ?? {}),
  };
  // The first 100 normal bots to log in get it (kofi 16:45: start straight away); 8 of them (spread out) the ~1500.
  function claimRandomBoost(profile) {
    if (!RANDOM_BOOST || !profile || profile.special || profile.team || isIronProfile(profile)) return;
    if (profile.randomBoost?.id === RANDOM_BOOST.id) return;
    if (profile.randomBoost?.pending) delete profile.randomBoost;
    const given = roster.bots.filter((each) => each?.randomBoost?.id === RANDOM_BOOST.id);
    if (given.length >= RANDOM_BOOST.count) return;
    const highGiven = given.filter((each) => each.randomBoost.high).length;
    const left = RANDOM_BOOST.count - given.length;
    const high = highGiven < RANDOM_BOOST.high && (Math.random() < RANDOM_BOOST.high / RANDOM_BOOST.count * 2 || left <= RANDOM_BOOST.high - highGiven);
    const roll = ([low, top]) => Math.floor(low + Math.random() * (top - low + 1));
    profile.randomBoost = { id: RANDOM_BOOST.id, high, target: roll(high ? RANDOM_BOOST.highTotal : RANDOM_BOOST.lowTotal), pending: true };
  }
  const boostSkills = () => Skill.values().filter((skill) => { const name = String(skill.getName?.() ?? "").toLowerCase(); return name && name !== "skill"; });
  /**
   * Server custom (kofi, 2026-11-25): the boost's levels (skill name -> level), planned once: the target total spread over
   * every skill (combat a bit higher), none past randomBoost.maxLevel (70: "don't make them too op") or its build's caps
   * (a pure keeps its Defence, a skiller stays combat 3).
   */
  function planBoostLevels(profile, boost) {
    const skills = boostSkills();
    const names = skills.map((skill) => String(skill.getName()).toLowerCase());
    const maxLevel = Math.max(1, Math.min(99, Math.floor(Number(RANDOM_BOOST?.maxLevel ?? 99))));
    const floor = (index) => (names[index] === "hitpoints" ? 10 : 1);
    const ceiling = (index) => Math.max(floor(index), Math.min(maxLevel, builds?.capOf(profile, names[index]) ?? 99));
    const reachable = names.reduce((sum, _, index) => sum + ceiling(index), 0);
    const target = Math.min(Number(boost.target) || 0, reachable);
    const weights = names.map((name, index) => (ceiling(index) <= floor(index) ? 0 : (0.6 + Math.random() * 0.8) * (COMBAT_SKILL_NAMES.has(name) ? 1.2 : 1)));
    const sum = weights.reduce((a, b) => a + b, 0) || 1;
    const levels = names.map((_, index) => Math.max(floor(index), Math.min(ceiling(index), Math.round(target * weights[index] / sum))));
    let total = levels.reduce((a, b) => a + b, 0);
    for (let guard = 0; total !== target && guard < 20000; guard++) {
      const index = Math.floor(Math.random() * names.length);
      const step = total < target ? 1 : -1;
      const next = levels[index] + step;
      if (next < floor(index) || next > ceiling(index)) continue;
      levels[index] = next;
      total += step;
    }
    return Object.fromEntries(names.map((name, index) => [name, levels[index]]));
  }
  /**
   * Server custom (kofi, 2026-11-25): the boost for a bot in the background (Living World): claimed there, its planned
   * levels in its saved XP (Highscores) and coins it can count on; the account gets the same levels, quests, coins and
   * gear at its first login (applyRandomBoost, regearRandomBoost: still pending).
   */
  function paperBoost(profile) {
    if (!RANDOM_BOOST || !profile?.lw) return;
    claimRandomBoost(profile);
    const boost = profile.randomBoost;
    if (!boost?.pending || boost.paper) return;
    const levels = boost.levels ?? (boost.levels = planBoostLevels(profile, boost));
    profile.xp ??= [];
    for (const skill of boostSkills()) {
      const level = levels[String(skill.getName()).toLowerCase()] ?? 1;
      const xp = experienceFor(level);
      if ((Number(profile.xp[skill.getIndex()]) || 0) < xp) profile.xp[skill.getIndex()] = xp;
    }
    const total = Object.values(levels).reduce((a, b) => a + b, 0);
    const [low, high] = RANDOM_BOOST.coinsPerTotalSquared ?? [3, 6];
    profile.lw.items[ItemIdentifiers.COINS] = (Number(profile.lw.items[ItemIdentifiers.COINS]) || 0) + Math.round(total * total * (low + high) / 2);
    boost.paper = new Date().toISOString();
    addLog(profile, `Starter boost in the background: ${total} total level planned (quests, coins and gear at its first login)`);
  }
  function applyRandomBoost(bot, profile) {
    const boost = profile.randomBoost;
    if (!boost?.pending) return;
    const manager = bot.getSkillManager?.();
    let SkillManager = null;
    try {
      ({ SkillManager } = require(path.join(__dirname, "..", "..", "..", "src", "main", "typescript", "elvarg", "game", "content", "skill", "SkillManager")));
    } catch {
      SkillManager = null;
    }
    if (!manager || !SkillManager?.getExperienceForLevel) return;
    const before = totalLevel(bot) ?? 0;
    // Quests first (their XP rewards count towards the target): every free one and the quetzal two, then a share of the rest that grows with its total level.
    let quests = 0;
    try {
      const QuestRuntime = require(path.join(__dirname, "..", "..", "quests", "QuestRuntime"));
      const free = new Set(require(path.join(__dirname, "..", "..", "quests", "Quests.plugin.js")).F2P_QUESTS ?? []);
      const squash = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^the/, "").replace(/i$/, "");
      const freeKeys = new Set([...free].map(squash));
      const share = Math.max(0.1, Math.min(0.9, (boost.target - 200) / 1400));
      const keys = new Set(["children_of_the_sun", "twilights_promise"]);
      for (const quest of QuestRuntime.getRegisteredQuests?.() ?? []) {
        if (freeKeys.has(squash(quest.key)) || freeKeys.has(squash(quest.name)) || Math.random() < share) keys.add(quest.key);
      }
      const request = { player: bot, keys, quests: 0, items: [] };
      api.emitCustomEvent?.("quest:complete-all", request);
      quests = request.quests ?? 0;
      for (const { id, amount } of request.items ?? []) EarnedGear.putAway(bot, id, amount);
    } catch (error) {
      log("progressive_random_boost_quests_failed", { bot: profile.name, error: String(error?.message ?? error) });
    }
    // Levels: the target total spread over every skill (combat a bit higher), each a little random, never lowered.
    // Server custom (kofi, 2026-11-25): planned once (planBoostLevels), the same in the background and live.
    const skills = boostSkills();
    const planned = boost.levels ?? (boost.levels = planBoostLevels(profile, boost));
    const levels = skills.map((skill) => planned[String(skill.getName()).toLowerCase()] ?? 1);
    skills.forEach((skill, index) => {
      if (levels[index] <= Number(manager.getMaxLevel(skill) ?? 1)) return;
      manager.setCurrentLevel(skill, levels[index], false).setMaxLevels(skill, levels[index], false)
        .setExperience(skill, SkillManager.getExperienceForLevel(levels[index]));
    });
    manager.updateSkills?.();
    const after = totalLevel(bot) ?? 0;
    // Coins to match (gear and tools come from its usual upgrade trips to the Grand Exchange).
    const [low, high] = RANDOM_BOOST?.coinsPerTotalSquared ?? [3, 6];
    const room = 2147483647 - EarnedGear.total(bot, ItemIdentifiers.COINS);
    const coins = Math.max(0, Math.min(room, Math.round(after * after * (low + Math.random() * (high - low)))));
    if (coins > 0) EarnedGear.putAway(bot, ItemIdentifiers.COINS, coins);
    try {
      bot.getPacketSender?.()?.sendSkills?.();
    } catch {
      // only matters to a client
    }
    boost.pending = false;
    boost.applied = new Date().toISOString();
    boost.total = totalLevel(bot) ?? after;
    addLog(profile, `Random boost: ${before} -> ${boost.total} total level, ${quests} quests done, ${gp(coins)} coins banked`);
    log("progressive_random_boost", { bot: profile.name, from: before, to: boost.total, target: boost.target, quests, coins });
    saveRoster();
    try {
      api.emitCustomEvent?.("persistence:save", { player: bot, reason: "random-boost" });
    } catch {
      // the next autosave catches it
    }
  }
  /**
   * Server custom (kofi, 2026-11-24 17:18): the random boost's second package ("it didn't look like they got much"): for
   * each of the boosted bots, once, gear for its levels in every style (the best piece per slot it can wear from the
   * combat gear tiers, data/definitions/bot-combat-gear.json), ammo and runes, the best axe and pickaxe it can use,
   * fishing and crafting tools, food and potions for its level, 25 house tablets and more coins (total^2 x 4-8). All
   * banked; its best is put on straight away.
   */
  const REGEAR_ID = "2026-11-24-regear-2"; // -2: kept, not sold (17:25); only what it lacks again, no second coins
  let combatGear = null;
  const gearTiers = () => {
    if (combatGear) return combatGear;
    try {
      combatGear = require(path.join(process.cwd(), "data", "definitions", "bot-combat-gear.json")).combat_training;
    } catch {
      combatGear = {};
    }
    return combatGear;
  };
  function regearRandomBoost(bot, profile) {
    const boost = profile?.randomBoost;
    if (!boost || boost.pending || boost.regear === REGEAR_ID) return;
    const manager = bot.getSkillManager();
    const byIndex = new Map(Skill.values().map((skill) => [skill.getIndex(), skill]));
    const level = (name) => Number(manager.getMaxLevel(Skill[name]) ?? 1);
    const allowed = (id) => {
      try {
        const requirements = new Item(id, 1).getDefinition().getRequirements() ?? [];
        return !requirements.some((required, index) => byIndex.get(index) && required > manager.getMaxLevel(byIndex.get(index)));
      } catch {
        return false;
      }
    };
    const grade = (id) => {
      try {
        return Math.max(0, ...(new Item(id, 1).getDefinition().getRequirements() ?? []).map((value) => Number(value) || 0));
      } catch {
        return 0;
      }
    };
    const idOf = (key) => (key == null ? null : ItemIdentifiers[key]);
    // Server custom (kofi, 2026-11-25): nothing needing more than randomBoost.gearMaxLevel (70): no Torva or maxed gear,
    // those come from bosses and raids.
    const gearMax = Number(RANDOM_BOOST?.gearMaxLevel ?? 99);
    const best = (keys) => {
      const ids = [...new Set(keys.map(idOf))].filter((id) => Number.isInteger(id) && id >= 0 && allowed(id) && grade(id) <= gearMax);
      if (!ids.length) return null;
      const top = Math.max(...ids.map(grade));
      const tied = ids.filter((id) => grade(id) === top);
      return tied[Math.floor(Math.random() * tied.length)];
    };
    const given = [];
    const keepIds = new Set(boost.keepIds ?? []);
    const give = (id, amount = 1) => {
      if (!Number.isInteger(id) || id < 0 || amount <= 0) return;
      keepIds.add(id);
      // Given before (an earlier package) and still had: not again.
      if (EarnedGear.total(bot, id) >= amount || (amount === 1 && EarnedGear.owns(bot, id))) return;
      EarnedGear.putAway(bot, id, Math.max(1, amount - EarnedGear.total(bot, id)));
      given.push(`${amount > 1 ? `${amount.toLocaleString("en-GB")} ` : ""}${itemName(id)}`);
    };
    // Gear: every style, the best it can wear per slot.
    const tiers = gearTiers();
    for (const list of [tiers.gearTiers, tiers.rangedTiers, tiers.magicTiers]) {
      if (!Array.isArray(list)) continue;
      const weapon = best(list.flatMap((tier) => tier.weapons ?? []));
      if (weapon != null) give(weapon);
      const slots = new Map();
      for (const tier of list) for (const [slot, keys] of Object.entries(tier.armour ?? {})) slots.set(slot, [...(slots.get(slot) ?? []), ...keys]);
      for (const keys of slots.values()) { const id = best(keys); if (id != null) give(id); }
      const ammo = best(list.flatMap((tier) => tier.ammo ?? []));
      if (ammo != null) give(ammo, 1000);
    }
    // Runes for its combat spells (its staff gives the elemental ones).
    const magic = level("MAGIC");
    give(ItemIdentifiers.MIND_RUNE, 1000);
    if (magic >= 35) give(ItemIdentifiers.CHAOS_RUNE, 1000);
    if (magic >= 59) give(ItemIdentifiers.DEATH_RUNE, 1000);
    if (magic >= 62) give(ItemIdentifiers.BLOOD_RUNE, 500);
    // Skilling tools: the best axe and pickaxe it can use, and the rest of the kit.
    const toolFor = (lv, list) => [...list].reverse().find(([need]) => lv >= need)?.[1];
    const METALS = [[1, "BRONZE"], [1, "IRON"], [6, "STEEL"], [11, "BLACK"], [21, "MITHRIL"], [31, "ADAMANT"], [41, "RUNE"], [61, "DRAGON"]];
    give(ItemIdentifiers[`${toolFor(level("WOODCUTTING"), METALS)}_AXE`]);
    give(ItemIdentifiers[`${toolFor(level("MINING"), METALS)}_PICKAXE`]);
    for (const key of ["SMALL_FISHING_NET", "FISHING_ROD", "FLY_FISHING_ROD", "LOBSTER_POT", "HARPOON", "TINDERBOX", "HAMMER", "CHISEL", "KNIFE", "NEEDLE", "SPADE", "RAKE", "SEED_DIBBER", "SECATEURS", "WATERING_CAN_8_"]) give(ItemIdentifiers[key]);
    give(ItemIdentifiers.FEATHER, 1000);
    give(ItemIdentifiers.FISHING_BAIT, 1000);
    give(ItemIdentifiers.THREAD, 100);
    // Food and potions for its level.
    const combat = Number(manager.getCombatLevel?.() ?? 3);
    const food = combat >= 90 ? ["SHARK", 300] : combat >= 70 ? ["MONKFISH", 250] : combat >= 50 ? ["SWORDFISH", 200] : combat >= 30 ? ["LOBSTER", 150] : ["TROUT", 100];
    give(ItemIdentifiers[food[0]], food[1]);
    const total = totalLevel(bot) ?? 0;
    if (total >= 700) {
      give(ItemIdentifiers.PRAYER_POTION_4_, 30);
      if (level("ATTACK") >= 45 && level("STRENGTH") >= 45 && level("DEFENCE") >= 45) give(ItemIdentifiers.SUPER_COMBAT_POTION_4_, 20);
      if (level("RANGED") >= 40) give(ItemIdentifiers.RANGING_POTION_4_, 20);
    }
    // Server custom (kofi, 2026-11-25): teleport tablets instead of 25 house tablets (no house for bots for now).
    for (const tab of ["VARROCK_TELEPORT", "FALADOR_TELEPORT", "CAMELOT_TELEPORT", "LUMBRIDGE_TELEPORT"]) give(ItemIdentifiers[tab], 5);
    // More coins.
    const room = 2147483647 - EarnedGear.total(bot, ItemIdentifiers.COINS);
    const [regearLow, regearHigh] = RANDOM_BOOST?.regearCoinsPerTotalSquared ?? [4, 8];
    const coins = boost.regearCoins || boost.regear ? 0 : Math.max(0, Math.min(room, Math.round(total * total * (regearLow + Math.random() * (regearHigh - regearLow)))));
    if (coins > 0) EarnedGear.putAway(bot, ItemIdentifiers.COINS, coins);
    boost.regearCoins = boost.regearCoins || coins || true;
    // What it was given is kept: never sold as "outgrown" or "not needed" (sellable).
    boost.keepIds = [...keepIds];
    boost.regear = REGEAR_ID;
    boost.regearAt = new Date().toISOString();
    try {
      dressBest(bot, profile.lastStyle ?? MAIN_STYLE[profile.persona] ?? "melee");
    } catch {
      // worn at its next plan
    }
    addLog(profile, `Random boost gear: ${given.length} kinds of items and ${gp(coins)} more coins banked (${given.slice(0, 12).join(", ")}${given.length > 12 ? ", ..." : ""})`);
    log("progressive_random_boost_gear", { bot: profile.name, total, items: given.length, coins });
    saveRoster();
    try {
      api.emitCustomEvent?.("persistence:save", { player: bot, reason: "random-boost-gear" });
    } catch {
      // the next autosave catches it
    }
  }
  const gimSlots = gimTeams.flatMap((team) => Array.from({ length: team.size }, (_, member) => ({ team: team.id, member })));
  const GIM_MODE = String(config.gimMode ?? "group");
  const alwaysProfile = (index) => (index === "zezima" ? roster.zezima
    : String(index).startsWith("gim:") ? roster.gims[Number(String(index).slice(4))] : roster.irons[Number(String(index).slice(5))]);
  // Zezima (config "zezima"): one maxed bot, rank #1, always the first to log in (Slayer and bossing work).
  const zezimaOn = config.zezima?.enabled !== false && !!config.zezima;
  const ZEZIMA_SLOT = "zezima";
  let saveTimer = null;
  let saveDueAt = 0;
  function saveRoster(now = false) {
    const write = () => {
      saveTimer = null;
      try {
        fs.mkdirSync(path.dirname(SAVE_PATH), { recursive: true });
        const temp = `${SAVE_PATH}.tmp`;
        fs.writeFileSync(temp, JSON.stringify(roster));
        fs.renameSync(temp, SAVE_PATH);
      } catch (error) {
        log("progressive_save_failed", { error: String(error?.message ?? error) });
      }
    };
    if (now === "soon") {
      // Several swaps in a row share one write.
      if (saveTimer && saveDueAt <= Date.now() + SAVE_SOON_MS) return;
      if (saveTimer) clearTimeout(saveTimer);
      saveDueAt = Date.now() + SAVE_SOON_MS;
      saveTimer = setTimeout(write, SAVE_SOON_MS);
    } else if (now) {
      if (saveTimer) clearTimeout(saveTimer);
      write();
    } else if (!saveTimer) {
      saveDueAt = Date.now() + SAVE_DEBOUNCE_MS;
      saveTimer = setTimeout(write, SAVE_DEBOUNCE_MS);
    }
  }

  const records = new Map(); // lower-case name -> live record
  // Server custom (kofi, 2026-11-23): Luka's personalities, learning from failures and chat (living/Living.PlayerBots.js).
  let living = null;
  try {
    const { createLiving } = require("./living/Living.PlayerBots");
    living = createLiving({
      api, core, config, log, records,
      allProfiles: () => [...roster.bots, ...roster.irons, ...roster.gims, roster.zezima],
      groupsOf: () => groups,
      combatLevel: (player) => combatLevel(player),
      addLog: (...args) => addLog(...args),
    });
    if (living.moveOldPersonalities(roster)) saveRoster(true);
  } catch (error) {
    living = null;
    log("progressive_living_failed", { error: String(error?.stack ?? error?.message ?? error) });
  }
  // ::pbots count is remembered (roster.target) over the file's count.
  let target = Math.max(0, Math.floor(Number(roster.target ?? config.count ?? 0)));
  // Server custom (kofi, 2026-11-25): the Living World background (set once the hub exists, below).
  let livingWorld = null;
  let running = false;
  let nextSpawnAt = 0;

  function nameTaken(name) {
    const lower = name.toLowerCase();
    return [...roster.bots, ...roster.irons, ...roster.gims, roster.zezima].some((bot) => bot?.name?.toLowerCase() === lower) ||
      (core.PLAYER_PROFILES ?? [undefined]).some((profile) => persistence?.exists?.(name, profile) === true) ||
      !!core.World.getPlayerByName(name);
  }

  /** Roster slot `index`: a number (normal bots) or "iron:<n>" (ironmen). */
  function profileFor(index) {
    if (index === ZEZIMA_SLOT) {
      if (!roster.zezima) {
        const name = String(config.zezima?.name ?? "Zezima");
        if ((core.PLAYER_PROFILES ?? [undefined]).some((profile) => persistence?.exists?.(name, profile) === true)) {
          log("zezima_existing_save", { name, note: "an account with this name already has a save: Zezima uses it" });
        }
        roster.zezima = { name, persona: "zezima", special: "zezima", born: new Date().toISOString(),
          start: (config.starts ?? [])[0]?.id ?? null, history: [], sessions: 0 };
        saveRoster();
      }
      return roster.zezima;
    }
    if (typeof index === "string" && index.startsWith("gim:")) {
      const slot = Number(index.slice(4));
      const spec = gimSlots[slot];
      if (!spec) return null;
      const teamPersona = gimTeams.find((team) => team.id === spec.team)?.persona ?? null;
      if (roster.gims[slot]) return Object.assign(roster.gims[slot], { mode: GIM_MODE, team: spec.team }, teamPersona ? { persona: teamPersona } : {});
      const gimName = chooseName(config.names ?? "realistic", 7000 + slot, nameTaken);
      if (!gimName) return null;
      const gimStarts = config.starts ?? [];
      // A team starts together.
      roster.gims[slot] = { name: gimName, persona: teamPersona ?? rollPersona(personas), born: new Date().toISOString(),
        start: gimStarts.length ? gimStarts[spec.team % gimStarts.length].id : null, history: [], sessions: 0, mode: GIM_MODE, team: spec.team, lives: 1 };
      saveRoster();
      return roster.gims[slot];
    }
    const ironSlot = typeof index === "string" && index.startsWith("iron:") ? Number(index.slice(5)) : null;
    const list = ironSlot !== null ? roster.irons : roster.bots;
    const at = ironSlot ?? index;
    if (list[at]) {
      // The mode follows the config's split (a slot always is what the config says).
      if (ironSlot !== null) list[at].mode = ironModeFor(ironSlot);
      return list[at];
    }
    const name = chooseName(config.names ?? "realistic", ironSlot !== null ? 5000 + ironSlot : index, nameTaken);
    if (!name) return null;
    const starts = config.starts ?? [];
    const profile = {
      name,
      persona: rollPersona(personas),
      born: new Date().toISOString(),
      start: starts.length ? starts[at % starts.length].id : null,
      history: [],
      sessions: 0,
      ...(ironSlot !== null ? { mode: ironModeFor(ironSlot), lives: 1 } : {}),
    };
    if (ironSlot === null) builds?.assign(profile);
    list[at] = profile;
    saveRoster();
    return profile;
  }

  function startTile(profile) {
    if (profile.location) return new Location(profile.location.x, profile.location.y, profile.location.z ?? 0);
    const starts = config.starts ?? [];
    const place = starts.find((start) => start.id === profile.start) ?? starts[0] ?? { x: 3222, y: 3218, z: 0, spread: 4 };
    const spread = Math.max(0, Math.floor(place.spread ?? 4));
    const offset = () => Math.floor(Math.random() * (spread * 2 + 1)) - spread;
    return new Location(place.x + offset(), place.y + offset(), place.z ?? 0);
  }

  function levelsOf(player) {
    const manager = player.getSkillManager();
    const levels = {};
    for (const skill of Skill.values()) {
      const name = String(skill.getName?.() ?? skill.toString?.() ?? "").toLowerCase();
      if (!name) continue;
      const level = manager.getMaxLevel(skill);
      // Server custom (kofi, 2026-11-24): past 99 the goal is 200M XP: a 99 counts as its virtual level (from its XP,
      // up to 126, and 127 at 200M), so a maxed bot keeps training its lowest-XP skills towards 200M.
      levels[name] = level >= 99 ? virtualLevel(Number(manager.getExperience?.(skill) ?? 0)) : level;
    }
    return levels;
  }
  const VIRTUAL_XP = (() => {
    const table = [0, 0];
    let points = 0;
    for (let level = 1; level < 127; level++) {
      points += Math.floor(level + 300 * Math.pow(2, level / 7));
      table[level + 1] = Math.floor(points / 4);
    }
    return table;
  })();
  function virtualLevel(xp) {
    if (xp >= 200000000) return 127;
    let level = 99;
    while (level < 126 && xp >= VIRTUAL_XP[level + 1]) level++;
    return level;
  }

  function totalLevel(player) {
    try {
      return player.getSkillManager().getTotalLevel();
    } catch {
      return null;
    }
  }

  function combatLevel(player) {
    try {
      return player.getSkillManager().getCombatLevel();
    } catch {
      return null;
    }
  }

  // Quests (Quests.PlayerBots.js): offered as the "quests" group once a bot can pay for the items.
  // Server custom (kofi, 2026-11-23): doors and gates next to a bot get opened (NearDoors).
  let nearDoors = null;
  try {
    nearDoors = createNearDoors({ world, log, emit: (name, request) => api.emitCustomEvent?.(name, request) });
  } catch (error) {
    log("progressive_near_doors_failed", { error: String(error?.stack ?? error) });
  }
  let questEngine = null;
  try {
    questEngine = createQuestEngine({ core, world, log, api, addLog: (...args) => addLog(...args),
      // Server custom (kofi, 2026-11-24): a members quest waits for the members land (config area.membersTotalLevel).
      membersOpen: (player) => (totalLevel(player) ?? 0) >= Math.floor(Number(config.area?.membersTotalLevel ?? 200)),
      // Server custom (kofi, 2026-11-23): failed quest steps and shopping trips go to the watchdog's problems.
      noteProblem: (...args) => { try { geWalkRescue(...args); } catch { /* the problem is still noted */ } return watchdog?.noteProblem?.(...args); } });
  } catch (error) {
    log("progressive_quests_failed", { error: String(error?.stack ?? error) });
  }
  // Server custom (kofi, 2026-11-26, watchdog): live Construction: Mahogany Homes contracts in Varrock
  // (MahoganyHomes.PlayerBots.js; group `construction` with "mahogany": true in bot-progressive.json).
  let mahogany = null;
  try {
    if (questEngine?.helpers) {
      mahogany = require("./MahoganyHomes.PlayerBots").createMahoganyHomes({ core, api, log, helpers: questEngine.helpers,
        addLog: (...args) => addLog(...args), noteProblem: (...args) => watchdog?.noteProblem?.(...args) });
    }
  } catch (error) {
    log("progressive_mahogany_failed", { error: String(error?.stack ?? error) });
  }
  // Server custom (kofi, 2026-11-26, watchdog): live Sailing: shipwreck salvaging from the bot's own boat
  // (Sailing.PlayerBots.js; group `sailing` with "liveSailing": true in bot-progressive.json).
  let liveSailing = null;
  try {
    liveSailing = require("./Sailing.PlayerBots").createLiveSailing({ core, api, log,
      addLog: (...args) => addLog(...args), noteProblem: (...args) => watchdog?.noteProblem?.(...args) });
  } catch (error) {
    log("progressive_sailing_failed", { phase: "create", why: String(error?.stack ?? error) });
  }
  // Slayer (Slayer.PlayerBots.js): set once the hub exists, below.
  let slayer = null;
  /** A registry activity, or a quest's own activity built for this bot. */
  function activityFor(record, id) {
    if (id === "slayer") return slayer?.activityFor(record) ?? null;
    if (id === "mahogany_homes") return mahogany?.activityFor(record) ?? null;
    if (id === "live_sailing") return liveSailing?.activityFor(record) ?? null;
    const activity = registry.byId.get(id);
    if (activity) return activity;
    const script = questEngine?.scripts.find((entry) => `quest_${entry.key}` === id);
    return script ? questEngine.activityFor(script, record) : null;
  }

  /** The activities of each group the bot may start right now (levels, room, cooldown). */
  function optionsFor(player, nowMs) {
    const result = {};
    // Broke off a fight with no food (TrainCombat's safety): no fighting until it has rested.
    const resting = Number(player.getAttribute?.("bot:rest-until") ?? 0) > nowMs;
    for (const [groupId, group] of Object.entries(groups)) {
      if (resting && (group.style || group.slayer)) {
        result[groupId] = [];
        continue;
      }
      if (group.slayer) {
        result[groupId] = slayer?.available(player) ? [{ id: "slayer", level: 1 }] : [];
        continue;
      }
      // Server custom (kofi, 2026-11-23): a group that needs a quest first (runecrafting: Rune Mysteries).
      if (group.quest && !questEngine?.runtimeQuest?.(group.quest)?.isComplete?.(player)) {
        result[groupId] = [];
        continue;
      }
      // Server custom (kofi, 2026-11-23): a members-only group (thieving) opens with the members land.
      if (group.members && (totalLevel(player) ?? 0) < Math.floor(Number(config.area?.membersTotalLevel ?? 200))) {
        result[groupId] = [];
        continue;
      }
      // Server custom (kofi, 2026-11-23): a group ironmen can't supply (crafting: leather, bars and gems come from the GE).
      if (group.notIron && EarnedGear.isIron(player)) {
        result[groupId] = [];
        continue;
      }
      // Server custom (kofi, 2026-11-26): Sailing by salvaging shipwrecks from its own boat (a few bots at a time).
      if (group.liveSailing) {
        let open = false;
        try {
          open = liveSailing?.available(player) === true;
        } catch (error) {
          log("progressive_sailing_failed", { phase: "available", why: String(error?.message ?? error) });
        }
        result[groupId] = open ? [{ id: "live_sailing", level: 1 }] : [];
        continue;
      }
      // Server custom (kofi, 2026-11-26): Construction through Mahogany Homes (a few bots at a time).
      if (group.mahogany) {
        let open = false;
        try {
          open = mahogany?.available(player) === true;
        } catch (error) {
          log("progressive_mahogany_failed", { error: String(error?.message ?? error) });
        }
        result[groupId] = open ? [{ id: "mahogany_homes", level: 1 }] : [];
        continue;
      }
      if (group.quests) {
        // Ironmen: only quests with nothing to buy (the quest scripts buy their items at the GE), e.g. Rune Mysteries (2026-11-23).
        result[groupId] = questEngine ? questEngine.available(player)
          .filter(({ script }) => !EarnedGear.isIron(player) || !(script?.buy?.length > 0))
          .map(({ id }) => ({ id, level: 1 })) : [];
        continue;
      }
      // Server custom (kofi, 2026-11-24): a make skill opens to an Ironman or Group Ironman only when it can make
      // something from what it has (`ironNeedsReady`; AutoSkill.hasReadyMethod): it never shops for inputs.
      if (group.ironNeedsReady && EarnedGear.isIron(player)
        && !(group.skills ?? []).some((skill) => AutoSkillMethods.hasReadyMethod(player, skill, core))) {
        result[groupId] = [];
        continue;
      }
      // Server custom (kofi, 2026-11-23): Ironman and Group Ironman bots keep their own code where a group runs
      // through Auto-skill for the rest (`ironModes`: Auto-skill's supplies come from the GE).
      const modes = group.ironModes && EarnedGear.isIron(player) ? group.ironModes : group.modes ?? [];
      // Server custom (kofi, 2026-11-24): melee and ranged train through Auto-skill's fights; Hardcore bots keep combat
      // training's own safety (flee at half health, nothing above their level): `hardcoreActivity`.
      const hardcore = /hardcore/.test(String(player.getAttribute?.("ironman:mode") ?? ""));
      // Server custom (kofi, 2026-11-25): `activities` lists more than one (magic: combat, or alching once it's ready);
      // ironmen keep `activity`.
      const ids = group.activities && !EarnedGear.isIron(player)
        ? group.activities.filter((id) => id !== "magic_alching" || alchReady(player))
        : group.activity
        ? [hardcore && group.hardcoreActivity ? group.hardcoreActivity : group.activity]
        : registry.activities
          .filter((activity) => modes.includes(activity.mode) && !activity.resolver && !activity.ephemeral)
          .map((activity) => activity.id);
      result[groupId] = ids
        .filter((id) => !(config.excludeActivities ?? []).includes(id))
        // Server custom (kofi, 2026-11-25): activities that only open when ready (Graceful once it has the marks).
        .filter((id) => !ACTIVITY_GATES[id] || ACTIVITY_GATES[id](player))
        // Graceful, when ready, is the group's only choice (a goal, not a training tier).
        .filter((id, _index, all) => !all.includes("agility_graceful") || id === "agility_graceful")
        .filter((id) => registry.pickActivity(player, nowMs, { allowed: [id] }))
        .map((id) => ({ id, level: levelsById.get(id) ?? 1 }));
    }
    return result;
  }

  // --- teleports: the richer, the likelier to teleport instead of walking a long way ---
  let teleports = null;
  try {
    teleports = createTeleports({ core, log });
    setTravelHook(teleports.travel);
  } catch (error) {
    log("progressive_teleports_failed", { error: String(error?.stack ?? error) });
  }

  // --- gear upgrades: buy what it can afford, save up for the rest ---
  EarnedGear.setKeep(config.keepGear ?? []);
  const money = {
    reserve: Math.max(0, Number(config.money?.reserveCoins ?? 50)),
    // While saving, these groups weigh this much more in the planner (they earn coins).
    boost: config.money?.savingBoost ?? { woodcutting: 1.6, mining: 1.6, fishing: 1.6, melee: 1.2 },
    maxPrice: Math.max(1, Number(config.money?.maxItemPrice ?? 5000000)),
    // Outgrown gear worth at least this (GE price) is worth a selling trip on its own.
    // Server custom (kofi, 2026-11-24): a sell-only GE trip waits for 25k worth (it went after every task for 28 jugs).
    sellAtLeast: Math.max(0, Number(config.money?.sellOutgrownAtLeast ?? 25000)),
  };
  const gp = (value) => Math.floor(value).toLocaleString("en-GB");

  /** What it still wants (cheapest first), with GE prices. */
  // Ironmen buy from NPC shops (their own stock) instead of the GE: an item no shop it can reach
  // sells is not bought (drops, clues, its own skilling).
  let ironShops = null;
  const shopsForIrons = () => (ironShops ??= createIronShops({ core, log, f2p }));
  function priceFor(player, id) {
    // Untradeable (an Infernal max cape): never bought, at the GE or a shop.
    if (core.ItemDefinition?.forId?.(id)?.isTradeable?.() === false) return 0;
    if (!EarnedGear.isIron(player)) return questEngine?.geBuyPrice?.(id) ?? 0;
    return shopsForIrons().shopFor(player, id) ? shopsForIrons().priceOf(id) : 0;
  }

  function wishList(player) {
    if (!questEngine?.geBuyPrice) return [];
    const seen = new Set();
    const list = [];
    // The best piece it can afford that beats what it owns (Torva later, rune now); none affordable:
    // the best one it could buy at all, as a savings goal. Untradeables (no price) are skipped.
    const cash = (questEngine?.coinsTotal?.(player) ?? 0) - money.reserve;
    for (const [key, entry] of EarnedGear.wishes(player)) {
      const ranked = Array.isArray(entry?.candidates) && entry.candidates.length ? entry.candidates : [entry?.id];
      const ownedAt = ranked.findIndex((id) => EarnedGear.ownsEnough(player, id));
      const better = (ownedAt < 0 ? ranked : ranked.slice(0, ownedAt))
        .map((id) => ({ id, price: priceFor(player, id) }))
        .filter(({ id, price }) => Number.isInteger(id) && price > 0 && price <= money.maxPrice);
      const pick = better.find(({ price }) => price <= cash) ?? better[0];
      if (!pick || seen.has(pick.id)) continue;
      seen.add(pick.id);
      list.push({ key, id: pick.id, name: itemName(pick.id), price: pick.price, kind: entry.kind ?? "gear" });
    }
    return list.sort((a, b) => a.price - b.price);
  }

  /** Supplies it is short of (EarnedGear.stock), urgent first, with GE prices. */
  function supplyList(player) {
    if (!questEngine?.geBuyPrice) return [];
    const list = [];
    for (const [key, entry] of [...EarnedGear.needs(player)]) {
      if (!Number.isInteger(entry?.id) || !(entry.amount > 0)) continue;
      // Bought (or found) since it was noted: no longer needed.
      if (EarnedGear.total(player, entry.id) >= Math.max(1, Number(entry.low ?? 1))) {
        EarnedGear.needs(player).delete(key);
        continue;
      }
      const each = priceFor(player, entry.id);
      if (!(each > 0) || each > money.maxPrice) continue;
      list.push({ key, id: entry.id, name: itemName(entry.id), each, amount: entry.amount, urgent: entry.urgent === true });
    }
    return list.sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.each * a.amount - b.each * b.amount);
  }

  /**
   * Upgrades it can afford: a GE trip. Otherwise the cheapest one becomes its savings goal
   * (money-making tasks weigh more and full bags go to the GE).
   */
  function gearPlan(record, nowMs) {
    const player = record.player;
    // Teleports it keeps stocked once it can afford them (spare coins only).
    try {
      teleports?.stockUp(player);
    } catch {
      // no teleports this time
    }
    try {
      potionStockUp(record);
    } catch {
      // no potions this time
    }
    try {
      alchStockUp(record);
    } catch (error) {
      log("progressive_alch_stock_failed", { bot: record.profile?.name, error: String(error?.message ?? error) });
    }
    const list = wishList(player);
    const iron = EarnedGear.isIron(player);
    if (iron) ironHousekeeping(record);
    // What it has outgrown is sold at the GE on the same trip, so it counts towards the upgrades.
    // (An ironman alched it already, or keeps it until it can.)
    // Bank clean-up rides along: outgrown gear, spare copies and loot it has no use for.
    const outgrown = iron ? [] : sellable(player);
    const outgrownValue = outgrown.reduce((sum, [id, amount]) => sum + Math.floor((questEngine?.geBuyPrice?.(id) ?? 0) * amount * 0.98), 0);
    const cash = (questEngine?.coinsTotal?.(player) ?? 0) + outgrownValue;
    const buy = [];
    let spent = 0;
    const budget = () => cash - money.reserve - spent;
    // Supplies (food, runes, arrows, bait, tools): as many as it can afford, at least a quarter.
    const supplies = supplyList(player);
    const buySupply = (entry) => {
      const amount = Math.min(entry.amount, Math.floor(budget() / entry.each));
      if (amount < Math.max(1, Math.ceil(entry.amount / 4))) return false;
      buy.push({ ...entry, amount, price: entry.each * amount, supply: true });
      spent += entry.each * amount;
      return true;
    };
    // 1. Supplies it can't do without (none it can use left).
    const urgentMissed = supplies.filter((entry) => entry.urgent && !buySupply(entry));
    // 2. Gear upgrades, cheapest first.
    for (const entry of list) {
      if (entry.price > budget()) break;
      buy.push(entry);
      spent += entry.price;
    }
    // 3. Better supplies than it has, with what is left.
    for (const entry of supplies.filter((entry) => !entry.urgent)) buySupply(entry);
    // Saving for: an urgent supply first, then the cheapest upgrade it can't afford.
    const goal = urgentMissed[0]
      ? { ...urgentMissed[0], price: urgentMissed[0].each * Math.max(1, Math.ceil(urgentMissed[0].amount / 4)) }
      : list.find((entry) => !buy.includes(entry)) ?? null;
    record.saving = goal && !buy.length ? { id: goal.id, name: goal.name, price: goal.price, have: cash } : null;
    player.setAttribute?.(EarnedGear.PREFER_SELL_ATTRIBUTE, record.saving != null);
    record.wishes = list.slice(0, 6).map((entry) => ({ name: entry.name, price: entry.price }));
    record.supplies = supplies.slice(0, 6).map((entry) => ({ name: entry.name, amount: entry.amount, price: entry.each * entry.amount, urgent: entry.urgent }));
    const benched = (record.avoid?.shopping ?? 0) > nowMs;
    const sellTrip = outgrown.length > 0 && outgrownValue >= money.sellAtLeast;
    if ((!buy.length && !sellTrip) || benched || !questEngine?.shoppingActivityFor) return null;
    // An ironman goes to one shop a trip: the one with what it wants most, and buys all it can there.
    let shop = null;
    if (iron) {
      const first = shopsForIrons().shopFor(player, buy[0].id);
      if (!first) return null;
      const here = buy.filter((entry) => shopsForIrons().shopFor(player, entry.id)?.shopId === first.shopId);
      buy.length = 0;
      buy.push(...here);
      spent = here.reduce((sum, entry) => sum + entry.price, 0);
      shop = { stand: first.stand, name: first.name, priceOf: (id) => shopsForIrons().priceOf(id) };
    }
    // Watchdog (2026-11-26): supplies it buys are kept for 6 hours (sellable): a bot bought 56 wool to spin, sold it as
    // "not needed" on its next trip and bought it again (half of the replan loops).
    if (record.profile && buy.some((entry) => entry.supply)) {
      const kept = { ...(record.profile.supplyKeep ?? {}) };
      const at = Date.now();
      for (const [id, since] of Object.entries(kept)) if (Number(since) < at - SUPPLY_KEEP_MS) delete kept[id];
      for (const entry of buy) if (entry.supply && Number.isInteger(entry.id)) kept[entry.id] = at;
      record.profile.supplyKeep = kept;
    }
    const names = buy.map((entry) => (entry.supply ? `${gp(entry.amount)} ${entry.name}` : entry.name));
    if (outgrown.length) names.push(`sell ${outgrown.length} item${outgrown.length === 1 ? "" : "s"} it doesn't need`);
    const label = names.join(", ");
    const sell = outgrown.length ? (who) => sellingNow(who) : null;
    return {
      activity: questEngine.shoppingActivityFor(record,
        buy.map((entry) => (entry.supply ? [entry.id, entry.amount, "supply"] : [entry.id, 1, "gear"])), label, EarnedGear.ownsEnough, sell, EarnedGear.takeSome, shop),
      label, spent, buying: buy.length > 0, where: shop?.name ?? "the GE",
    };
  }

  /** Items quests are about to use are never sold. */
  let questItemIds = null;
  const questItems = () => (questItemIds ??= new Set((questEngine?.scripts ?? [])
    .flatMap((script) => script.buy ?? []).map(([key]) => ItemIdentifiers[key]).filter(Number.isInteger)));
  /** What it would sell: outgrown gear, spares and loot (EarnedGear.cleanup), worth something. */
  // Zezima keeps everything he was gifted (spare capes, rings and weapons included).
  let zezimaGiftIds = null;
  const zezimaGifts = () => (zezimaGiftIds ??= new Set((config.zezima?.gifts ?? [])
    .map((gift) => giftId(Array.isArray(gift) ? gift[0] : gift)).filter(Number.isInteger)));
  // A gift is an item key or (a custom item without one, e.g. the Slayer task teleport 50448) its id.
  function giftId(key) {
    return Number.isInteger(key) ? key : ItemIdentifiers[key];
  }
  // Server custom (kofi, 2026-11-23): crafting materials and tools it bought (Craft.PlayerBots.js) are kept, not sold
  // by the bank clean-up before it uses them. Its products (leather items, jewellery) are still sold.
  let craftingKeepIds = null;
  const craftingKeep = () => (craftingKeepIds ??= new Set([
    "COWHIDE", "LEATHER", "NEEDLE", "THREAD", "CHISEL", "GOLD_BAR", "RING_MOULD", "NECKLACE_MOULD", "AMULET_MOULD",
    "UNCUT_SAPPHIRE", "UNCUT_EMERALD", "UNCUT_RUBY", "UNCUT_DIAMOND", "SAPPHIRE", "EMERALD", "RUBY", "DIAMOND",
    // Server custom (kofi, 2026-11-24): moulds, and Auto-skill's cooking inputs (it bought them to cook).
    "BRACELET_MOULD", "TIARA_MOULD", "TOMATO", "PIZZA_BASE", "CHEESE", "POT_OF_FLOUR", "JUG_OF_WATER", "BUCKET_OF_WATER",
    "INCOMPLETE_PIZZA", "UNCOOKED_PIZZA", "PIE_SHELL", "PASTRY_DOUGH", "BREAD_DOUGH", "GRAPES", "JUG_OF_WINE",
  ].map((key) => ItemIdentifiers[key]).filter(Number.isInteger)));
  // Seeds are farming's (Auto-skill plants them): never sold.
  const isSeed = (id) => /\bseeds?$|sapling$/i.test(String(core.ItemDefinition?.forId?.(id)?.getName?.() ?? ""));
  // ---- Server custom (kofi, 2026-11-25): Magic by High Alchemy ----
  // Kofi: alch only what it doesn't need, or items bought at the GE for an alch profit. Its alch list: the items it
  // bought for that (profile.alchStock, id -> bought at) first, then what a GE trip would sell (sellable) whose
  // high alch value beats selling it. With spare coins it buys the best-margin items of ALCH_ITEMS (high alch value,
  // less the GE price and a nature rune, at least ALCH_MIN_MARGIN), plus nature and fire runes.
  const ALCH_LEVEL = 55;
  const ALCH_SPARE_COINS = 500000; // never buys alch stock unless it has this much after its reserve
  const ALCH_MIN_MARGIN = 40;
  const ALCH_ITEMS = ["Rune platebody", "Rune platelegs", "Rune plateskirt", "Rune 2h sword", "Rune battleaxe", "Rune kiteshield",
    "Rune full helm", "Rune longsword", "Rune scimitar", "Rune warhammer", "Rune chainbody", "Rune sq shield", "Rune med helm",
    "Rune pickaxe", "Rune axe", "Dragon dagger", "Dragon longsword", "Dragon battleaxe", "Dragon mace", "Dragon med helm",
    "Yew longbow", "Yew shortbow", "Magic longbow", "Magic shortbow", "Green d'hide body", "Blue d'hide body",
    "Red d'hide body", "Black d'hide body", "Adamant platebody", "Adamant platelegs", "Mithril platebody", "Onyx ring",
    "Battlestaff", "Air battlestaff", "Water battlestaff", "Earth battlestaff", "Fire battlestaff", "Mystic robe top",
    "Granite maul", "Rune dart", "Diamond bolts", "Dragonstone ring"];
  const alchValue = (id) => Math.max(0, Number(core.ItemDefinition?.forId?.(id)?.getHighAlchValue?.() ?? 0) || 0);
  const natureId = () => core.ItemIdentifiers?.NATURE_RUNE;
  function alchList(player) {
    const profile = recordFor(player)?.profile;
    const list = [];
    for (const key of Object.keys(profile?.alchStock ?? {})) {
      const id = Number(key);
      const have = EarnedGear.total(player, id);
      if (have > 0) list.push([id, have]);
      // Kept a while after it was put on the shopping list, so the trip that buys it still counts it as alch stock.
      else if (Date.now() - Number(profile.alchStock[key] ?? 0) > 2 * 60 * 60 * 1000) delete profile.alchStock[key];
    }
    if (!EarnedGear.isIron(player)) {
      for (const [id, amount] of sellable(player)) {
        const ge = Math.floor((questEngine?.geBuyPrice?.(id) ?? 0) * 0.98);
        if (alchValue(id) > ge && !list.some(([other]) => other === id)) list.push([id, amount]);
      }
    }
    return list;
  }
  // Server custom (kofi, 2026-11-25): the Graceful outfit as an Agility goal (brain/actions/Graceful.PlayerBots.js).
  const Graceful = require("../brain/actions/Graceful.PlayerBots");
  const gracefulReady = (player) => {
    const piece = Graceful.nextPiece(player, core);
    return Boolean(piece) && Graceful.marksOf(player, core) >= piece.cost;
  };
  // The chaos altar (brain/actions/ChaosAltar.PlayerBots.js): members land, 10+ bones, never a Hardcore (a Wilderness
  // death wipes it).
  const ChaosAltar = require("../brain/actions/ChaosAltar.PlayerBots");
  const chaosAltarReady = (player) => !/hardcore/.test(String(player.getAttribute?.("ironman:mode") ?? ""))
    && (totalLevel(player) ?? 0) >= Math.max(0, Number(config.area?.membersTotalLevel ?? 200))
    && Boolean(ChaosAltar.bestBones(player, core));
  // The Abyss (brain/actions/AbyssRc.PlayerBots.js): members land, never a Hardcore, Enter the Abyss done, a teleport
  // tablet to get out, a rift for its level and 10+ pure essence.
  const AbyssRc = require("../brain/actions/AbyssRc.PlayerBots");
  const questComplete = (player, key) => {
    const request = { player, key, complete: false };
    api.emitCustomEvent?.("quest:is-complete", request);
    return request.complete === true;
  };
  const abyssReady = (player) => !/hardcore/.test(String(player.getAttribute?.("ironman:mode") ?? ""))
    && (totalLevel(player) ?? 0) >= Math.max(0, Number(config.area?.membersTotalLevel ?? 200))
    && questComplete(player, "enter_the_abyss") && AbyssRc.tabletOf(player, core) != null
    && AbyssRc.riftFor(player, core, questComplete) != null
    && EarnedGear.total(player, core.ItemIdentifiers?.PURE_ESSENCE) >= 10;
  const ACTIVITY_GATES = { agility_graceful: gracefulReady, magic_alching: (player) => alchReady(player), prayer_chaos_altar: chaosAltarReady,
    runecrafting_abyss: abyssReady };
  // Watchdog (2026-11-26): altar runecrafting is offered to a normal bot only once it owns the talisman and essence
  // (asked for at the GE here, as the action itself does when it fails). It started with neither, failed at once and
  // was picked again: "replan loop" on air / water runecrafting. Ironmen mine their own essence.
  try {
    const altars = require("../brain/actions/Runecraft.PlayerBots").RUNECRAFT_ALTARS ?? {};
    const essenceIds = [core.ItemIdentifiers?.PURE_ESSENCE, core.ItemIdentifiers?.RUNE_ESSENCE].filter(Number.isInteger);
    for (const [key, altar] of Object.entries(altars)) {
      if (ACTIVITY_GATES[`${key}_runecrafting`] || !Number.isInteger(altar?.talisman)) continue;
      ACTIVITY_GATES[`${key}_runecrafting`] = (player) => {
        if (EarnedGear.isIron(player) || !EarnedGear.isEarned?.(player)) return true;
        const talisman = EarnedGear.total(player, altar.talisman) > 0;
        const essence = essenceIds.some((id) => EarnedGear.total(player, id) > 0);
        if (!talisman) EarnedGear.stock?.(player, `talisman:${altar.talisman}`, [altar.talisman], { low: 1, buy: 1 });
        if (!essence && essenceIds.length) EarnedGear.stock?.(player, "rc-essence", [essenceIds[0]], { low: 28, buy: 500 });
        return talisman && essence;
      };
    }
  } catch (error) {
    log("progressive_rc_gate_failed", { error: String(error?.message ?? error) });
  }
  function alchReady(player) {
    if (EarnedGear.isIron(player)) return false;
    if (player.getSkillManager().getMaxLevel(core.Skill.MAGIC) < ALCH_LEVEL) return false;
    if (EarnedGear.alchCasts(player) < 5) return false;
    return alchList(player).reduce((sum, [, amount]) => sum + amount, 0) >= 5;
  }
  // Server custom (kofi, 2026-11-25): potions for its fights, bought with spare coins (never urgent): prayer potions
  // first (Kofi: prioritise prayer pots), then the combat potion for what it trains. Auto-skill drinks them.
  function potionStockUp(record) {
    const player = record.player;
    if (EarnedGear.isIron(player)) {
      ironFarmTools(record);
      return;
    }
    const needs = EarnedGear.needs(player);
    for (const key of [...needs.keys()]) if (key.startsWith("potion:")) needs.delete(key);
    const coins = (questEngine?.coinsTotal?.(player) ?? 0) - money.reserve;
    const sm = player.getSkillManager();
    const lv = (name) => { const skill = core.Skill[name] ?? (name === "RUNECRAFTING" ? core.Skill.RUNECRAFT : null); return skill ? sm.getMaxLevel(skill) : 0; };
    const I = core.ItemIdentifiers ?? {};
    const want = (key, id, low, buy) => { if (Number.isInteger(id)) EarnedGear.stock(player, `potion:${key}`, [id], { low, buy }); };
    if (coins >= 150000 && lv("PRAYER") >= 37) want("prayer", I.PRAYER_POTION_4_, 4, 20);
    if (coins >= 400000 && lv("ATTACK") >= 45 && lv("STRENGTH") >= 45 && lv("DEFENCE") >= 45) want("combat", I.SUPER_COMBAT_POTION_4_, 2, 10);
    else if (coins >= 200000 && lv("ATTACK") >= 30) want("combat", I.COMBAT_POTION_4_, 2, 10);
    if (coins >= 300000 && lv("RANGED") >= 50) want("ranging", I.RANGING_POTION_4_, 2, 10);
    // Abyss runecrafting (2026-11-25): pure essence and a few tablets to get out, once it can go.
    if (lv("RUNECRAFTING") >= 35 && questComplete(player, "enter_the_abyss")) {
      if (coins >= 50000) want("abyss-essence", I.PURE_ESSENCE, 27, 270);
      if (coins >= 50000) want("abyss-tablet", I.VARROCK_TELEPORT, 3, 15);
    }
    for (const [key, need] of needs) if (key.startsWith("potion:")) need.urgent = false;
  }

  // Server custom (kofi, 2026-11-25): an ironman or Group Ironman with herb seeds (its own, or the team bank's) keeps
  // the farming tools (shops sell them), so its Farming opens (ironNeedsReady) and it grows herbs for its potions.
  const HERB_SEED_KEYS = ["GUAM_SEED", "RANARR_SEED", "TOADFLAX_SEED", "IRIT_SEED", "AVANTOE_SEED", "KWUARM_SEED", "SNAPDRAGON_SEED",
    "CADANTINE_SEED", "LANTADYME_SEED", "DWARF_WEED_SEED", "TORSTOL_SEED"];
  function ironFarmTools(record) {
    const player = record.player;
    const I = core.ItemIdentifiers ?? {};
    const seeds = HERB_SEED_KEYS.some((key) => Number.isInteger(I[key]) && EarnedGear.total(player, I[key]) > 0);
    if (!seeds || player.getSkillManager().getMaxLevel(core.Skill.FARMING) < 9) return;
    for (const key of ["RAKE", "SEED_DIBBER", "SPADE", "SECATEURS"]) {
      if (Number.isInteger(I[key])) EarnedGear.stock(player, `farmtool:${key}`, [I[key]], { low: 1, buy: 1 });
    }
  }

  function alchStockUp(record) {
    const player = record.player;
    const profile = record.profile;
    if (!profile || EarnedGear.isIron(player) || player.getSkillManager().getMaxLevel(core.Skill.MAGIC) < ALCH_LEVEL) return;
    const needs = EarnedGear.needs(player);
    for (const key of [...needs.keys()]) if (key.startsWith("alch:")) needs.delete(key);
    const coins = (questEngine?.coinsTotal?.(player) ?? 0) - money.reserve;
    const nature = natureId();
    if (!Number.isInteger(nature)) return;
    const naturePrice = questEngine?.geBuyPrice?.(nature) ?? 0;
    // Runes once it alches at all: nature runes, and fire runes unless it has a fire staff.
    if (coins > 100000 || alchList(player).length) {
      EarnedGear.stock(player, "alch:nature", [nature], { low: 100, buy: 500 });
      const fire = core.ItemIdentifiers?.FIRE_RUNE;
      if (Number.isInteger(fire)) EarnedGear.stock(player, "alch:fire", [fire], { low: 500, buy: 2500 });
    }
    if (coins < ALCH_SPARE_COINS) return;
    // At most a fifth of its spare coins on stock, the best margin first; nothing while it still holds stock.
    if (Object.keys(profile.alchStock ?? {}).some((id) => EarnedGear.total(player, Number(id)) > 0)) return;
    let best = null;
    for (const name of ALCH_ITEMS) {
      const id = teleports?.idByName?.(name) ?? null;
      if (!Number.isInteger(id)) continue;
      const price = questEngine?.geBuyPrice?.(id) ?? 0;
      if (!(price > 0)) continue;
      const margin = alchValue(id) - price - naturePrice;
      if (margin >= ALCH_MIN_MARGIN && (!best || margin > best.margin)) best = { id, price, margin };
    }
    if (!best) return;
    const amount = Math.max(1, Math.min(500, Math.floor((coins / 5) / best.price)));
    EarnedGear.stock(player, `alch:${best.id}`, [best.id], { low: 1, buy: amount });
    profile.alchStock = { ...(profile.alchStock ?? {}), [best.id]: Date.now() };
    for (const [key, need] of needs) if (key.startsWith("alch:")) need.urgent = false;
    log("progressive_alch_stock", { bot: profile.name, item: itemName(best.id), amount, margin: best.margin });
  }
  api.onCustomEvent?.("progressive:alch-list", (request) => {
    if (request?.player && recordFor(request.player)) request.list = alchList(request.player);
  });

  /** Server custom (kofi, 2026-11-25): an item that teleports (its options, or a known teleport item's name). */
  const teleportItems = new Map();
  const TELEPORT_OPTION = /teleport|^rub$|^break$|^commune$|^empty$|^reminisce$|^travel$|^kandarin monastery$|^cabbage patch$|^gnome glider$/i;
  const TELEPORT_NAME = /teleport|ectophial|seed pod|glory|games necklace|ring of dueling|skills necklace|combat bracelet|ring of wealth|ardougne cloak|karamja gloves|explorer's ring|desert amulet|morytania legs|fremennik sea boots|kandarin headgear|western banner|falador shield|varrock armour|wilderness sword|lyre|xeric's talisman|drakan's medallion|camulet|memoirs|chronicle|dramen staff|lunar staff|ring of shadows|pharaoh's sceptre|slayer ring|digsite pendant|necklace of passage|burning amulet|ring of the elements|teleport crystal|quest point cape|achievement diary cape|crafting cape|max cape|music cape|construct\. cape|ring of returning|tele/i;
  function isTeleportItem(id) {
    if (teleportItems.has(id)) return teleportItems.get(id);
    let yes = false;
    try {
      const name = String(core.ItemDefinition?.forId?.(id)?.getName?.() ?? "");
      if (/lamp|book of knowledge|tome of experience/i.test(name)) yes = false;
      else if (TELEPORT_NAME.test(name)) yes = true;
      else {
        const options = require(path.join(__dirname, "..", "..", "..", "src", "main", "typescript", "elvarg", "game", "cache", "CacheDefinitions")).CacheDefinitions.getItem(id)?.inventoryActions ?? [];
        yes = [...options].some((option) => option && TELEPORT_OPTION.test(String(option)));
      }
    } catch {
      yes = false;
    }
    teleportItems.set(id, yes);
    return yes;
  }
  function sellable(player) {
    const profile = recordFor(player)?.profile;
    const keep = profile?.special === "zezima" ? new Set([...questItems(), ...zezimaGifts(), ...craftingKeep()]) : new Set([...questItems(), ...craftingKeep()]);
    // Server custom (kofi, 2026-11-24): the random boost's gear package is kept.
    for (const id of profile?.randomBoost?.keepIds ?? []) keep.add(id);
    // Server custom (kofi, 2026-11-25): what it bought to alch is alched, not sold back.
    for (const id of Object.keys(profile?.alchStock ?? {})) keep.add(Number(id));
    // Watchdog (2026-11-26): supplies bought in the last 6 hours are still to be used.
    for (const [id, since] of Object.entries(profile?.supplyKeep ?? {})) if (Number(since) > Date.now() - SUPPLY_KEEP_MS) keep.add(Number(id));
    // Server custom (kofi, 2026-11-25: "keep things for teleports"): anything that teleports (quest rewards such as the
    // ectophial or an Ardougne cloak, jewellery, tablets, staves for fairy rings) is never sold.
    for (const container of [player.getInventory?.(), player.getEquipment?.(), ...(EarnedGear.bankTabs?.(player) ?? [])]) {
      for (const item of container?.getItems?.() ?? []) {
        const id = item?.getId?.();
        if (Number.isInteger(id) && id >= 0 && isTeleportItem(id)) keep.add(id);
      }
    }
    // Server custom (kofi, 2026-11-24): what a trip already tried to sell and still has (it couldn't be taken: worn,
    // say) is left alone for 2 hours; "sell 1 item it doesn't need" trips looped, the top replan_loop cause.
    const tried = profile?.sellTried ?? {};
    const now = Date.now();
    // Untradeables are never sold (or alched): kept in the bank.
    return EarnedGear.cleanup(player, keep).filter(([id]) => core.ItemDefinition?.forId?.(id)?.isTradeable?.() !== false).filter(([id]) => (questEngine?.geBuyPrice?.(id) ?? 0) > 1)
      .filter(([id]) => !(Number(tried[id] ?? 0) > now - SELL_RETRY_MS) && !isSeed(id));
  }
  const SELL_RETRY_MS = 2 * 60 * 60 * 1000;
  const SUPPLY_KEEP_MS = 6 * 60 * 60 * 1000;
  /** The list a shopping trip sells, noted as tried (sellable skips it for a while if it's still there after). */
  function sellingNow(player) {
    const list = sellable(player);
    const profile = recordFor(player)?.profile;
    if (profile) {
      const tried = { ...(profile.sellTried ?? {}) };
      const now = Date.now();
      for (const [id] of list) tried[id] = now;
      for (const [id, at] of Object.entries(tried)) if (Number(at) < now - SELL_RETRY_MS) delete tried[id];
      profile.sellTried = tried;
      log("progressive_selling", { bot: profile.name, items: list.map(([id, amount]) => `${amount}x ${itemName(id)} (${id})`) });
    }
    return list;
  }

  // Server custom (kofi, 2026-11-25): d'hide tiers (pieces and the leather each takes) for the surplus alching.
  const DHIDE_TIERS = ["GREEN", "BLUE", "RED", "BLACK"].map((tier) => ({
    hide: ItemIdentifiers[`${tier}_DRAGONHIDE`], leather: ItemIdentifiers[`${tier}_DRAGON_LEATHER`],
    pieces: [[ItemIdentifiers[`${tier}_DHIDE_BODY`], 3], [ItemIdentifiers[`${tier}_DHIDE_CHAPS`], 2], [ItemIdentifiers[`${tier}_DHIDE_VAMBRACES`], 1]]
      .filter(([id]) => Number.isInteger(id)),
  })).filter((tier) => Number.isInteger(tier.hide));
  function surplusForAlch(record) {
    const player = record.player;
    const bank = TeamBank.teamBankOf(player);
    const size = bank ? Math.max(1, Number(gimTeams.find((entry) => entry.id === record.profile.team)?.size ?? bank.size ?? 1)) : 1;
    const copies = (id) => (bank ? TeamBank.teamCopies(bank, id) : EarnedGear.total(player, id));
    const out = [];
    for (const tier of DHIDE_TIERS) {
      let leatherNeeded = 0;
      for (const [id, leather] of tier.pieces) {
        const have = copies(id);
        // A team's extra pieces (one a member is kept); a solo ironman's bank clean-up already alchs its spares.
        if (bank && have > size) out.push([id, have - size]);
        leatherNeeded += Math.max(0, size - have) * leather;
      }
      const leatherHeld = Number.isInteger(tier.leather) ? copies(tier.leather) : 0;
      const hidesSpare = copies(tier.hide) - Math.max(0, leatherNeeded - leatherHeld);
      if (hidesSpare > 0) out.push([tier.hide, hidesSpare]);
    }
    return out;
  }

  /**
   * Ironman upkeep when it plans: from 55 Magic (with nature runes) it High Alchs what it has
   * outgrown and sells its haul by alching; otherwise general stores take its haul.
   */
  function ironHousekeeping(record) {
    const player = record.player;
    const casts = EarnedGear.alchCasts(player);
    player.setAttribute?.(SELL_AT_ATTRIBUTE, casts > 0 ? "high-alch" : "general-store");
    if (casts <= 0) return;
    // Server custom (kofi, 2026-11-25): plus what the team (or the solo ironman) has beyond its needs: d'hide pieces past one
    // a member, and hides past what the missing pieces take ("only alch the extra that's not needed for the team").
    const spare = [...EarnedGear.cleanup(player, questItems()), ...surplusForAlch(record)];
    if (!spare.length) return;
    const done = EarnedGear.highAlch(player, spare);
    if (done.casts > 0) {
      addLog(record.profile, `High alched ${done.items.map(([id, amount]) => `${amount > 1 ? `${amount} ` : ""}${itemName(id)}`).join(", ")} it doesn't need for ${gp(done.coins)} coins`);
      log("iron_alch", { bot: record.profile.name, casts: done.casts, coins: done.coins, why: "outgrown" });
    }
  }

  /**
   * Server custom (kofi, 2026-11-23): how a Group Ironman team plays right now, shared by its members.
   * - The team's needs first: little food in the team bank (fewer than gimFoodPerMember a member) = everyone fishes
   *   and cooks it (the catch is cooked and banked).
   * - Otherwise, every 30-60 min (gimModeMinutes), "together" (gimTogetherChance): the first member to plan picks a
   *   skill group and the rest follow it, walking to that member first; or "split": each picks a skill its teammates
   *   aren't doing, gathering skills weigh more, and what they gather is banked for the team.
   */
  const teamStates = new Map(); // team id -> { mode, group, leader, until, goal, id }
  const TEAM_GATHERING = ["woodcutting", "mining", "fishing", "runecrafting", "thieving"];
  function teamMembersOnline(teamId) {
    return [...records.values()].filter((other) => other.profile?.team === teamId && other.player?.isRegistered?.());
  }
  function teamFood(record) {
    const bank = TeamBank.teamBankOf(record.player);
    if (!bank) return Infinity;
    let food = 0;
    for (const id of EarnedGear.foodsFor(record.player)) food += TeamBank.teamCopies(bank, id);
    return food;
  }
  const RAW_FOOD_BATCH = 28;
  // Server custom (kofi, 2026-11-25): prayer potions (any dose) in the team bank.
  const PRAYER_POT_KEYS = ["PRAYER_POTION_4_", "PRAYER_POTION_3_", "PRAYER_POTION_2_", "PRAYER_POTION_1_"];
  function teamPrayerPots(record) {
    const bank = TeamBank.teamBankOf(record.player);
    if (!bank) return Infinity;
    return PRAYER_POT_KEYS.map((key) => core.ItemIdentifiers?.[key]).filter(Number.isInteger)
      .reduce((sum, id) => sum + TeamBank.teamCopies(bank, id), 0);
  }
  const teamSize = (teamId) => gimTeams.find((entry) => entry.id === teamId)?.size ?? 1;
  function teamDirection(record, nowMs) {
    const teamId = record.profile.team;
    const team = gimTeams.find((entry) => entry.id === teamId);
    let state = teamStates.get(teamId);
    const foodLow = teamFood(record) < Math.max(1, Number(config.gimFoodPerMember ?? 50)) * (team?.size ?? 1);
    // A food run ends once the bank has enough; a mode ends on its timer.
    const stale = !state || nowMs >= state.until || (state.goal === "food" && !foodLow) || (state.goal !== "food" && foodLow);
    if (stale) {
      const [low, high] = between(config.gimModeMinutes, [30, 60]);
      const together = foodLow || Math.random() < (team?.focus ? 0.6 : Number(config.gimTogetherChance ?? 0.35));
      state = {
        id: nowMs, mode: together ? "together" : "split", goal: foodLow ? "food" : null,
        group: foodLow ? "fishing" : null, leader: null, until: nowMs + rand(low, high) * 60000,
      };
      teamStates.set(teamId, state);
      log("gim_team_mode", { team: team?.name ?? teamId, mode: state.mode, goal: state.goal, minutes: Math.round((state.until - nowMs) / 60000) });
    }
    // Server custom (kofi, 2026-11-24): a food run through Auto-skill: fish until the team bank holds a bag of raw fish
    // it can cook, then cook it at a range (Auto-skill's cooking), then fish again, until the team has its food.
    if (state.goal === "food") {
      state.group = AutoSkillMethods.readyAmount(record.player, "cooking", core) >= RAW_FOOD_BATCH ? "cooking" : "fishing";
    }
    if (record.profile.teamModeSeen !== state.id) {
      record.profile.teamModeSeen = state.id;
      addLog(record.profile, state.goal === "food" ? "Team is low on food: everyone fishing and cooking it for the team bank"
        : state.mode === "together" ? "Team training together" : "Team splitting up: different skills, everything banked for the team");
    }
    return state;
  }

  /** The planner's pick, set up for the brain (combat style), with the session timer reset. */
  // Server custom (kofi, 2026-11-26): Barrows gloves. With Recipe for Disaster done a bot buys a pair from the
  // Culinaromancer's chest (130,000 coins; ironmen too, it's a shop), at its next task change. A Group Ironman member
  // buys its own once the team bank has no spare (each wears one). TrainCombat wears them (best under best-in-slot).
  const BARROWS_GLOVES_PRICE = 130000;
  let rfdQuest = null;
  function barrowsGloves(record) {
    const player = record.player;
    const profile = record.profile;
    const gloves = ItemIdentifiers.BARROWS_GLOVES;
    if (!Number.isInteger(gloves) || record.test || !profile || profile.special) return;
    if (!rfdQuest) {
      rfdQuest = require(path.join(__dirname, "..", "..", "quests", "QuestRuntime")).getRegisteredQuests?.()
        .find((quest) => quest.key === "recipe_for_disaster") ?? null;
    }
    if (!rfdQuest?.isComplete?.(player)) return;
    if (EarnedGear.owns(player, gloves)) {
      profile.barrowsGloves = true;
      return;
    }
    if (EarnedGear.total(player, ItemIdentifiers.COINS) < BARROWS_GLOVES_PRICE) return;
    EarnedGear.takeSome(player, ItemIdentifiers.COINS, BARROWS_GLOVES_PRICE);
    EarnedGear.putAway(player, gloves, 1);
    profile.barrowsGloves = true;
    addLog(profile, "Bought Barrows gloves from the Culinaromancer's chest (130,000 coins)");
    log("progressive_barrows_gloves", { bot: profile.name });
  }

  function choose(record, nowMs, forceGroup = null) {
    // A PKer in the game for its PK trip stays on the PvP brain while it still has its set: nothing here (shopping,
    // selling what it "doesn't need", a new plan) takes over. 28 Nov 19:27: 23 seconds after coming in the first ones
    // were sent shopping and sold the set they were fighting in (kofi: "these guys just randomly ran off mid fight").
    if (record.pkLive) {
      let again = null;
      try { again = livePking?.keep(record, nowMs) ?? null; } catch (error) { again = null; log("living_pk_live_failed", { bot: record.profile?.name, why: `keep: ${error?.stack ?? error}` }); }
      if (again) return again;
      // Its trip in the game is over (no weapon, or its state is gone): back to the background, never on to shopping.
      record.pkLive = false;
      log("living_pk_live_out", { bot: record.profile?.name, why: "trip over (asked for a new plan without its set)" });
      try { logOut(record); } catch { /* the near sweep takes it out */ }
      return null;
    }
    const player = record.player;
    try {
      barrowsGloves(record);
    } catch (error) {
      log("progressive_barrows_gloves_failed", { bot: record.profile?.name, error: String(error?.message ?? error) });
    }
    // Server custom (kofi, 2026-11-26): a GE visitor from the Living World does its GE trip, the bank run, and leaves.
    if (record.geVisit && !forceGroup) {
      const visiting = geVisitNext(record, nowMs);
      if (visiting) return visiting;
    }
    // A task lined up behind a walk (::progbot "walk there"): it starts when the walk ends.
    if (record.queued && !forceGroup) {
      const { activity, doing } = record.queued;
      record.queued = null;
      record.doing = { ...doing, since: nowMs };
      living?.started(record, player, doing.group);
      record.sessionEndsAt = record.test ? Infinity
        : doing.group === "slayer" && (record.slayerUntil ?? 0) > nowMs ? record.slayerUntil
          : nowMs + rand(sessionMin, sessionMax) * 60000;
      return activity;
    }
    const profile = record.profile;
    const persona = personas[profile.persona] ?? {};
    // Server custom (kofi, 2026-11-25): the Wilderness is opened by a trip's own action, never left open between tasks.
    player.setAttribute?.("progressive:wild-open", false);
    // Server custom (kofi, 2026-11-23): a new task for a bot left up on a rooftop course: down to the course
    // start first (roofs have no stairs; every walk from up there stalls).
    try {
      const at = player.getLocation();
      const down = require("../brain/actions/Rooftop.PlayerBots").rooftopRescueSpot(at.getX(), at.getY(), at.getZ());
      if (down) {
        player.moveTo?.(new Location(down.x, down.y, down.z ?? 0));
        addLog(profile, "Climbed down off the agility course");
      }
    } catch {
      // never blocks planning
    }
    // Server custom (kofi, 2026-11-24): XP lamps and books (quest rewards, the genie's) are used, not left in the bank.
    if (profile.special !== "zezima") useLamps(record);
    // Server custom (kofi, 2026-11-24 19:14): Twisted bows taken off every bot but Zezima, once (they earn one later).
    if (profile.special !== "zezima" && !profile.tbowRemoved) removeTwistedBows(record);
    // The random boost's gear package, for a boosted bot already online.
    try { regearRandomBoost(player, profile); } catch (error) { log("progressive_random_boost_gear_failed", { bot: profile.name, error: String(error?.message ?? error) }); }
    // A bot that fled a fight stopped hitting back; a new task fights back again.
    player.setAutoRetaliate?.(true);
    // Combat trains on any monster of its level again unless Slayer aims it (Slayer sets it each time).
    player.setAttribute?.("bot:train-target", null);
    let available = optionsFor(player, nowMs);
    // Groups the watchdog benched after repeated trouble sit out for a while.
    for (const [group, until] of Object.entries(record.avoid ?? {})) {
      if (until > nowMs && !forceGroup) delete available[group];
      else if (until <= nowMs) delete record.avoid[group];
    }
    if (forceGroup) available = { [forceGroup]: available[forceGroup] ?? [] };
    // Near mode (kofi, 2026-11-27 21:18: the Grand Exchange's alchers are progressive bots now): a bot whose background
    // job was magic at a bank (alching, enchanting) carries on with High Alchemy when it has the runes and things to alch.
    if (forceGroup === "magic" && record.nearBank && available.magic.some((option) => option.id === "magic_alching")) {
      available.magic = available.magic.filter((option) => option.id === "magic_alching");
    }
    // A Slayer trip (config slayerTripMinutes, 1-2 h) keeps it on Slayer: task, hunt, next task.
    const onSlayerTrip = !forceGroup && (record.slayerUntil ?? 0) > nowMs && (available.slayer?.length ?? 0) > 0;
    if (onSlayerTrip) available = { slayer: available.slayer };
    else if (!forceGroup && (record.slayerUntil ?? 0) > nowMs) record.slayerUntil = 0;
    watchdog?.notePlan(record, nowMs);
    // No food at all: food goes on the shopping list as urgent (bought before anything else), and
    // until it has some it does no fighting: it skills, and a fisher cooks its own catch.
    const foodless = !record.test && !EarnedGear.hasFood(player) &&
      !player.getInventory().getItems().some((item) => item && EarnedGear.foodsFor(player).includes(item.getId()));
    if (foodless) EarnedGear.stock(player, "food", EarnedGear.foodsFor(player), { low: 28, buy: 100 });
    player.setAttribute?.(EarnedGear.PREFER_ACTION_ATTRIBUTE, foodless ? "cook" : null);
    // Upgrades first: it can afford one, so it goes to the GE (not the test bot, not when told what to do).
    const shopping = record.test || forceGroup ? null : gearPlan(record, nowMs);
    if (shopping) {
      record.sessionEndsAt = nowMs + 20 * 60000;
      record.doing = { group: "shopping", activityId: "progressive_shopping", style: null, since: nowMs };
      // Kofi (2026-11-26): an errand is not churn; several shopping trips in a row were "replan loop".
      watchdog?.forgivePlan?.(record, nowMs);
      addLog(profile, shopping.buying
        ? `Going to ${shopping.where} to buy ${shopping.label} (about ${gp(shopping.spent)} coins)`
        : `Going to ${shopping.where} to ${shopping.label}`);
      log("progressive_shopping", { bot: profile.name, items: shopping.label, coins: shopping.spent });
      if (foodless) addLog(profile, "Out of food: buying some before any more fighting");
      return shopping.activity;
    }
    if (foodless && !forceGroup) {
      for (const [groupId, group] of Object.entries(groups)) if (group.style || group.slayer) delete available[groupId];
      if (profile.foodlessNoted !== true) {
        profile.foodlessNoted = true;
        addLog(profile, "No food and can't get any yet: skilling (and cooking its catch) until it has some");
      }
    } else {
      profile.foodlessNoted = false;
    }
    let weights = forceGroup ? {} : { ...(persona.weights ?? {}) };
    if (record.saving && !forceGroup) {
      for (const [groupId, factor] of Object.entries(money.boost)) weights[groupId] = Number(weights[groupId] ?? 1) * Number(factor);
      if (record.savingFor !== record.saving.id) {
        record.savingFor = record.saving.id;
        addLog(profile, `Saving up for ${record.saving.name} (${gp(record.saving.have)} / ${gp(record.saving.price)} coins)`);
      }
    } else {
      record.savingFor = null;
    }
    // Group Ironman teams: the team's needs and mode (teamDirection) steer the pick.
    const teamState = profile.team && !forceGroup && !record.test ? teamDirection(record, nowMs) : null;
    if (teamState) {
      // What they gather goes in the team bank (cooked, when it's food the team is short of).
      player.setAttribute?.(EarnedGear.PREFER_ACTION_ATTRIBUTE, foodless || teamState.goal === "food" ? "cook" : "bank");
      if (teamState.mode === "together" && teamState.group && (available[teamState.group]?.length ?? 0) > 0) {
        available = { [teamState.group]: available[teamState.group] };
      } else if (teamState.mode === "split") {
        const busy = new Set(teamMembersOnline(profile.team).filter((other) => other !== record).map((other) => other.doing?.group).filter(Boolean));
        for (const groupId of Object.keys(available)) {
          const base = Number(weights[groupId] ?? 1);
          weights[groupId] = base * (busy.has(groupId) ? 0.25 : 1) * (TEAM_GATHERING.includes(groupId) ? 1.5 : 1);
        }
      }
      // Server custom (kofi, 2026-11-25): the team wants potions for its PvM, prayer potions first: while the team bank
      // holds fewer than gimPotsPerMember prayer potions a member, Herblore (prayer potions are its first choice) and
      // Farming (herbs first) weigh much more. Snape grass gathering comes later (Kofi).
      if (teamState.goal !== "food" && teamPrayerPots(record) < Math.max(1, Number(config.gimPotsPerMember ?? 5)) * teamSize(profile.team)
        * (gimTeams.find((entry) => entry.id === profile.team)?.focus ? 2 : 1)) {
        if (weights.herblore != null) weights.herblore = Number(weights.herblore) * 4;
        if (weights.farming != null) weights.farming = Number(weights.farming) * 2.5;
      }
    }
    // Server custom (kofi, 2026-11-24): a quest with a priority (Children of the Sun, then Twilight's Promise: the quetzals
    // to Varlamore) is done first, as soon as it's open to the bot.
    if (!forceGroup && !record.test && profile.special !== "zezima") {
      const questGroup = Object.keys(groups).find((groupId) => groups[groupId]?.quests);
      const ids = new Set((available[questGroup] ?? []).map((option) => option.id));
      const first = questGroup && questEngine?.available?.(player)
        .filter((option) => option.priority > 0 && ids.has(option.id)).sort((a, b) => b.priority - a.priority)[0];
      if (first) available = { [questGroup]: (available[questGroup] ?? []).filter((option) => option.id === first.id) };
    }
    // Server custom (kofi, 2026-11-25 23:37): an always-live team (Tick Perfect) farms in the Living World only (its herb
    // runs, teamTrips "farm"), never live.
    if (!forceGroup && profile.team != null && alwaysLiveTeam(profile.team) && available.farming) {
      const kept = { ...available };
      delete kept.farming;
      if (Object.keys(kept).length) available = kept;
    }
    if (living && !forceGroup) living.weigh(record, player, weights, groups);
    // Server custom (kofi, 2026-11-25): its build: groups it can't train are dropped, its interests weigh more.
    if (builds && !forceGroup) {
      for (const group of Object.keys(available)) weights[group] ??= 1;
      const manager = player.getSkillManager();
      const drop = builds.weigh(profile, weights, (name) => {
        const skill = Skill[String(name).toUpperCase()];
        return skill ? manager.getMaxLevel(skill) : 1;
      });
      if (drop.length) {
        const kept = { ...available };
        for (const group of drop) delete kept[group];
        if (Object.keys(kept).length) available = kept;
      }
    }
    const plan = planNext({
      groups,
      weights,
      levels: levelsOf(player),
      history: profile.history ?? [],
      options: available,
      lowerTierChance: Number(config.lowerTierChance ?? 0.15),
    });
    // The test bot keeps the task it was given until told otherwise.
    record.sessionEndsAt = record.test ? Infinity : nowMs + rand(sessionMin, sessionMax) * 60000;
    if (!plan) {
      record.doing = { group: "idle", activityId: "roam", since: nowMs };
      log("progressive_nothing_to_do", { bot: profile.name });
      return registry.byId.get("roam") ?? null;
    }
    const activity = activityFor(record, plan.activityId);
    if (!activity) return null;
    // Training together: the first to plan leads; the rest take its group and walk to it first when far away.
    if (teamState?.mode === "together") {
      if (!teamState.group) teamState.group = plan.group;
      if (!teamState.leader || !records.get(teamState.leader)?.player?.isRegistered?.()) teamState.leader = profile.name.toLowerCase();
      const leader = records.get(teamState.leader)?.player;
      if (leader && leader !== player && plan.group === teamState.group) {
        const there = leader.getLocation();
        const here = player.getLocation();
        if (there.getZ() === here.getZ() && Math.max(Math.abs(there.getX() - here.getX()), Math.abs(there.getY() - here.getY())) > 25) {
          if (plan.style) player.setAttribute(STYLE_ATTRIBUTE, plan.style);
          record.queued = { activity, doing: { group: plan.group, activityId: plan.activityId, style: plan.style ?? null } };
          record.doing = { group: "travel", activityId: `joining ${leader.getDisplayName?.() ?? teamState.leader}`, style: null, since: nowMs };
          addLog(profile, `Walking to ${leader.getDisplayName?.() ?? teamState.leader} to train together (${plan.activityId.replace(/_/g, " ")})`);
          return createTravelActivity({ x: there.getX(), y: there.getY(), z: there.getZ() });
        }
      }
    }
    // A new Slayer trip: 1-2 hours of it (a bank trip first still counts towards it).
    if (plan.group === "slayer" && !record.test && !((record.slayerUntil ?? 0) > nowMs)) {
      const [tripMin, tripMax] = between(config.slayerTripMinutes, [60, 120]);
      record.slayerUntil = nowMs + rand(tripMin, tripMax) * 60000;
      addLog(profile, `Slayer trip: about ${Math.round((record.slayerUntil - nowMs) / 60000)} min`);
    }
    // A bag full of other things (starter kit, quest items, loot) stops gathering and looting before
    // it starts: bank everything first, then the new task (it waits behind the bank trip).
    // Our own copy of the registry's bank trip: that one is an ephemeral overlay, and an ephemeral
    // root takes the whole brain away when it ends.
    const registryTrip = registry.byId.get("bank_trip");
    const bankTrip = registryTrip ? (progressiveBankTrip ??= { ...registryTrip, id: "progressive_bank_trip", ephemeral: false, capacity: 100000 }) : null;
    if (bankTrip && !record.test && plan.group !== "quests" && player.getInventory?.()?.getFreeSlots?.() < BANK_FIRST_BELOW) {
      if (plan.style) player.setAttribute(STYLE_ATTRIBUTE, plan.style);
      record.queued = { activity, doing: { group: plan.group, activityId: plan.activityId, style: plan.style ?? null } };
      record.doing = { group: "bank", activityId: "progressive_bank_trip", style: null, since: nowMs };
      watchdog?.forgivePlan?.(record, nowMs);
      addLog(profile, `Banking first (bag nearly full), then ${plan.activityId.replace(/_/g, " ")}`);
      return bankTrip;
    }
    if (plan.style) player.setAttribute(STYLE_ATTRIBUTE, plan.style);
    // Its best gear on, always: the style it is about to fight with, or its main one.
    try {
      const style = plan.style ?? (profile.special === "zezima" ? config.zezima?.style ?? "melee" : profile.lastStyle ?? MAIN_STYLE[profile.persona] ?? "melee");
      if (plan.style) profile.lastStyle = plan.style;
      dressBest(player, style);
    } catch (error) {
      log("progressive_dress_failed", { bot: profile.name, error: String(error?.message ?? error) });
    }
    // A quest runs until it is done or gives up, not until the session timer (45 min at most).
    if (plan.group === "quests") record.sessionEndsAt = record.test ? Infinity : nowMs + 45 * 60000;
    // A Slayer trip runs to its end, not the session timer.
    if (plan.group === "slayer" && (record.slayerUntil ?? 0) > nowMs) record.sessionEndsAt = record.slayerUntil;
    record.doing = { group: plan.group, activityId: plan.activityId, style: plan.style, since: nowMs };
    living?.started(record, player, plan.group);
    record.lastScores = plan.scores;
    profile.history = [...(profile.history ?? []), plan.group].slice(-HISTORY_KEPT);
    addLog(profile, `Started ${plan.activityId.replace(/_/g, " ")}${plan.style ? ` (${plan.style})` : ""}`);
    profile.sessions = (profile.sessions ?? 0) + 1;
    saveRoster();
    log("progressive_plan", {
      bot: profile.name, persona: profile.persona, group: plan.group, activity: plan.activityId,
      style: plan.style, score: plan.score, scores: plan.scores, total: totalLevel(player), combat: combatLevel(player),
    });
    return activity;
  }

  // Ironman mode (plugins/modes/ironman): the attribute, varbits and chat icon together.
  let IronCommon = null;
  try {
    IronCommon = require(path.join(__dirname, "..", "..", "modes", "ironman", "Common.Ironman"));
  } catch {
    IronCommon = null;
  }
  function setIronMode(bot, mode) {
    try {
      if (IronCommon?.setMode && IronCommon.data) IronCommon.setMode(bot, mode);
      else bot.setAttribute("ironman:mode", mode);
    } catch {
      bot.setAttribute("ironman:mode", mode);
    }
    // Stays hardcore however it died (it starts over instead: hardcoreDied).
    if (mode === "hardcore") bot.setAttribute(IronCommon?.HARDCORE_DEAD_ATTRIBUTE ?? "ironman:hardcore-dead", null);
  }
  const isIronProfile = (profile) => ["ironman", "hardcore", "group", "group-hardcore", "group-unranked"].includes(profile?.mode);

  /**
   * Ironmen show who they are: "Iron <name>" / "HC <name>" (12 characters at most, as OSRS
   * names), made once from the account name and kept; the account itself keeps its name.
   */
  function ironDisplayName(profile) {
    const prefix = profile.mode === "hardcore" ? "HC " : String(profile.mode).startsWith("group") ? "GIM " : "Iron ";
    if (profile.displayName?.startsWith(prefix)) return profile.displayName;
    const base = profile.name.replace(/[^A-Za-z0-9]/g, "");
    const taken = new Set([...roster.bots, ...roster.irons, ...roster.gims].filter((entry) => entry && entry !== profile)
      .flatMap((entry) => [entry.name, entry.displayName]).filter(Boolean).map((name) => name.toLowerCase()));
    const room = 12 - prefix.length;
    let name = `${prefix}${base.slice(0, room)}`;
    for (let n = 2; taken.has(name.toLowerCase()) || core.World.getPlayerByName?.(name); n++) {
      name = `${prefix}${base.slice(0, room - String(n).length)}${n}`;
    }
    profile.displayName = name;
    saveRoster();
    return name;
  }

  // --- members boost (server custom, kofi, 2026-11-23): 100 bots raised to the members total level ---
  // Once (roster.boost200Picked): the 100 normal bots with the highest total level are picked (profile.boost200);
  // each is raised to exactly area.membersTotalLevel (200) total the next time it is online, by levelling its
  // lowest F2P skill one level at a time, so it opens the members land and members skills (thieving, agility,
  // slayer) and explores what is added. Logged in its Lookup log and progressive-bots.log (progressive_boost).
  const BOOST_COUNT = 100;
  const BOOST_SKILLS = new Set(["attack", "strength", "defence", "hitpoints", "ranged", "prayer", "magic", "cooking",
    "woodcutting", "fishing", "firemaking", "crafting", "smithing", "mining", "runecrafting"]);
  const experienceFor = (level) => {
    let points = 0;
    for (let lvl = 1; lvl < level; lvl++) points += Math.floor(lvl + 300 * Math.pow(2, lvl / 7));
    return Math.floor(points / 4);
  };
  function pickBoosted() {
    if (roster.boost200Picked) return;
    const picked = [...(roster.bots ?? [])].filter(Boolean)
      .sort((a, b) => (Number(b.total) || 0) - (Number(a.total) || 0)).slice(0, BOOST_COUNT);
    for (const profile of picked) profile.boost200 = true;
    roster.boost200Picked = new Date().toISOString();
    saveRoster();
    log("progressive_boost_picked", { count: picked.length, lowestTotal: picked.at(-1)?.total ?? null });
  }
  function boostTo200(record) {
    const profile = record.profile;
    if (profile?.boost200 !== true) return;
    const player = record.player;
    const goal = Math.max(1, Math.floor(Number(config.area?.membersTotalLevel ?? 200)));
    const skills = player.getSkillManager();
    const pool = Skill.values().filter((skill) => BOOST_SKILLS.has(String(skill.getName?.() ?? skill.name ?? "").toLowerCase()));
    if (!pool.length) return;
    const before = totalLevel(player) ?? 0;
    let total = before;
    let guard = 0;
    // Server custom (kofi, 2026-11-25): never past its build's caps (a pure keeps its Defence).
    const capOf = (skill) => builds?.capOf(profile, String(skill.getName?.() ?? "").toLowerCase()) ?? 99;
    while (total < goal && guard++ < 2000) {
      const open = pool.filter((entry) => skills.getMaxLevel(entry) < capOf(entry));
      if (!open.length) break;
      const skill = open.reduce((low, next) => (skills.getMaxLevel(next) < skills.getMaxLevel(low) ? next : low));
      const level = skills.getMaxLevel(skill) + 1;
      if (level > 99) break;
      skills.setMaxLevels?.(skill, level, false);
      skills.setExperiences?.(skill, experienceFor(level), false);
      skills.setCurrentLevel(skill, level, false);
      total = totalLevel(player) ?? total + 1;
    }
    for (const skill of pool) skills.updateSkill?.(skill);
    if (core.Flag?.APPEARANCE) player.getUpdateFlag?.()?.flag?.(core.Flag.APPEARANCE);
    profile.boost200 = "done";
    profile.total = total;
    addLog(profile, `Boosted to ${total} total level (was ${before}): members land and skills open`);
    log("progressive_boost", { bot: profile.name, from: before, to: total });
    saveRoster();
    api.emitCustomEvent?.("persistence:save", { player, reason: "members-boost" });
  }

  /** 99 in everything (every login: nothing drains it), and his starting coins once, in the bank. */
  const LEVEL_99_EXPERIENCE = 13034431;
  /** An item that only gives XP (lamps, the books and tomes of experience). */
  const xpReward = (id) => /lamp|book of knowledge|tome of experience|experience (book|tome)|genie|xp\b|lump of/i.test(String(core.ItemDefinition?.forId?.(id)?.getName?.() ?? ""))
    && !/oil lamp|bullseye lantern|candle lantern|bug lantern|lantern lens/i.test(String(core.ItemDefinition?.forId?.(id)?.getName?.() ?? ""));
  /**
   * Server custom (kofi, 2026-11-24): a bot's XP lamps and books come out of its bank (a Group Ironman team's shared
   * bank, so the team's lamps go to whichever member plans first) and are rubbed or read, each on the bot's lowest
   * eligible skill (XpReward.plugin.js picks for bots). Checked when it picks a new task.
   */
  const LAMP_OPTIONS = /^(rub|read|claim|use|activate)$/i;
  function lampOption(id) {
    let options = [];
    try {
      options = require("../../../src/main/typescript/elvarg/game/cache/CacheDefinitions").CacheDefinitions.getItem(id)?.inventoryActions ?? [];
    } catch {
      options = [];
    }
    return [...options].find((option) => option && LAMP_OPTIONS.test(String(option))) ?? null;
  }
  function removeTwistedBows(record) {
    const player = record.player;
    const id = ItemIdentifiers.TWISTED_BOW;
    if (!Number.isInteger(id)) return;
    let removed = 0;
    try {
      const equipment = player.getEquipment();
      equipment.getItems().forEach((item, slot) => {
        if (item?.getId?.() === id) { equipment.set(slot, new Item(-1, 1)); removed++; }
      });
      equipment.refreshItems?.();
      const inventory = player.getInventory();
      const carried = inventory.getAmount(id);
      if (carried > 0) { inventory.deleteNumber(id, carried); removed += carried; inventory.refreshItems?.(); }
      for (const bank of EarnedGear.bankTabs?.(player) ?? []) {
        const amount = bank.getAmount?.(id) ?? 0;
        if (amount > 0) { bank.deleteNumber?.(id, amount); removed += amount; }
      }
      for (const [key, wish] of [...EarnedGear.wishes(player)]) if (wish?.id === id) EarnedGear.wishes(player).delete(key);
      const boost = record.profile.randomBoost;
      if (boost?.keepIds) boost.keepIds = boost.keepIds.filter((each) => each !== id);
      record.profile.tbowRemoved = new Date().toISOString();
      if (removed) {
        addLog(record.profile, `Twisted bow taken away (${removed}): it earns one later`);
        log("progressive_tbow_removed", { bot: record.profile.name, removed });
        try { dressBest(player, "ranged"); } catch { /* next plan */ }
      }
      saveRoster();
    } catch (error) {
      log("progressive_tbow_remove_failed", { bot: record.profile?.name, error: String(error?.message ?? error) });
    }
  }

  // Server custom (kofi, 2026-11-24 17:10): they weren't rubbing them, so every XP lamp and book was taken away.
  // Server custom (kofi, 2026-11-25: quest rewards "get and use rewards too, lamps ect"): now they are used, as a player
  // does: each XP lamp, book and tome (bag and bank, a team's bank too) is clicked with its own option (Rub, Read...),
  // and the skill screen picks for the bot (XpReward.plugin.js: its lowest skill it may still train, never one its build
  // caps). One nothing answers (an item with no reward handler) is taken away as before, so it isn't tried again.
  let CacheDefinitionsForLamps = null;
  const REWARD_OPTIONS = ["rub", "read", "open", "claim", "use", "activate"];
  function useLamps(record) {
    const player = record.player;
    try {
      CacheDefinitionsForLamps ??= require(path.join(__dirname, "..", "..", "..", "src", "main", "typescript", "elvarg", "game", "cache", "CacheDefinitions")).CacheDefinitions;
      const PluginManager = require(path.join(__dirname, "..", "..", "..", "src", "main", "typescript", "elvarg", "plugins", "PluginManager")).PluginManager;
      const inventory = player.getInventory();
      // From the bank into the bag first, as much as fits.
      for (const bank of EarnedGear.bankTabs?.(player) ?? []) {
        for (const item of [...(bank.getItems?.() ?? [])]) {
          const id = item?.getId?.();
          if (!Number.isInteger(id) || id < 0 || !xpReward(id)) continue;
          const room = inventory.getFreeSlots?.() ?? 0;
          if (room <= 0) break;
          const stackable = core.ItemDefinition?.forId?.(id)?.isStackable?.() === true;
          const take = Math.min(bank.getAmount?.(id) ?? 0, stackable ? Number.MAX_SAFE_INTEGER : room);
          if (take <= 0) continue;
          bank.deleteNumber(id, take);
          inventory.adds(id, take);
        }
      }
      inventory.refreshItems?.();
      let used = 0;
      let removed = 0;
      for (let guard = 0; guard < 60; guard++) {
        const items = inventory.getItems();
        const slot = items.findIndex((item) => Number.isInteger(item?.getId?.()) && item.getId() >= 0 && xpReward(item.getId()));
        if (slot < 0) break;
        const item = items[slot];
        const id = item.getId();
        const before = inventory.getAmount(id);
        const actions = (CacheDefinitionsForLamps?.getItem?.(id)?.inventoryActions ?? []).map((action) => String(action ?? "").toLowerCase());
        const clickType = actions.findIndex((action) => REWARD_OPTIONS.includes(action)) + 1;
        if (clickType > 0) {
          try {
            PluginManager.emitItemAction({ player, interfaceId: -1, item, itemId: id, slot, clickType, handled: false });
          } catch {
            // nothing answered
          }
          // A dialogue some rewards open ("Are you sure?"): the bot can't answer it, so it's closed.
          try {
            player.getPacketSender?.()?.sendInterfaceRemoval?.();
          } catch {
            // nothing open
          }
        }
        if (inventory.getAmount(id) < before) {
          used++;
          continue;
        }
        // Not used (nothing answers it, or it can't be used now): taken away, as before.
        inventory.deleteNumber(id, before);
        removed += before;
      }
      inventory.refreshItems?.();
      if (used) addLog(record.profile, `Used ${used} XP reward${used === 1 ? "" : "s"} (lamps, books)`);
      if (removed) {
        addLog(record.profile, `Threw away ${removed} XP lamps and books it couldn't use`);
        log("progressive_lamps_removed", { bot: record.profile?.name, removed });
      }
    } catch (error) {
      log("progressive_lamps_failed", { bot: record.profile?.name, error: String(error?.message ?? error) });
    }
  }
  api.onCustomEvent?.("xpreward:bot-chose", ({ player, name, used }) => {
    const record = recordFor(player);
    if (!record || !used) return;
    addLog(record.profile, `Used an XP reward on ${name}`);
    log("progressive_lamp_used", { bot: record.profile.name, skill: name });
  });
  function makeZezima(bot, profile) {
    const skills = bot.getSkillManager();
    for (const skill of Skill.values()) {
      try {
        // Server custom (kofi, 2026-11-24): only raised to 99, never set back: every login used to reset his XP to the
        // 99 mark, so nothing he earned past it stayed. He trains on towards 200M.
        if (Number(skills.getExperience?.(skill) ?? 0) >= LEVEL_99_EXPERIENCE) continue;
        skills.setMaxLevels?.(skill, 99, false);
        skills.setExperiences?.(skill, LEVEL_99_EXPERIENCE, false);
        skills.setCurrentLevel(skill, 99, false);
      } catch {
        // a skill this server leaves out
      }
    }
    // His coins from the config, once: raising `zezima.coins` later tops him up by the difference
    // (to the 2,147,483,647 stack at most). He buys his own gear and supplies with it.
    const wanted = Math.max(0, Math.min(2147483647, Math.floor(Number(config.zezima?.coins ?? 100000000))));
    const given = Number(profile.coinsGivenAmount ?? (profile.coinsGiven === true ? 100000000 : 0)) || 0;
    if (wanted > given) {
      const room = 2147483647 - EarnedGear.total(bot, ItemIdentifiers.COINS);
      const add = Math.max(0, Math.min(wanted - given, room));
      if (add > 0) EarnedGear.putAway(bot, ItemIdentifiers.COINS, add);
      profile.coinsGiven = true;
      profile.coinsGivenAmount = wanted;
      saveRoster();
    }
    // His look (config zezima.appearance): male, the classic outfit; worn under his armour.
    try {
      const look = config.zezima?.appearance;
      const appearance = bot.getAppearance?.();
      if (look && appearance) {
        appearance.setLook(0, Number(look.gender ?? 0));
        appearance.set();
        for (const [index, value] of Object.entries(look.look ?? {})) appearance.setLook(Number(index), Number(value));
        bot.setAttribute?.("appearance:pronouns", 0);
      }
    } catch (error) {
      log("zezima_appearance_failed", { error: String(error?.message ?? error) });
    }
    // One-time gifts (config zezima.gifts: item keys), e.g. untradeables he can't buy yet. Banked once each.
    // An entry is an item key (one) or [item key, amount].
    // Taken away once each (config zezima.remove: item keys), wherever he has them: a wrong item he was given.
    for (const key of config.zezima?.remove ?? []) {
      const id = ItemIdentifiers[key];
      profile.removed ??= [];
      if (!Number.isInteger(id) || profile.removed.includes(key)) continue;
      let gone = EarnedGear.takeAll(bot, id);
      const worn = bot.getEquipment().getItems();
      for (let slot = 0; slot < worn.length; slot++) {
        if (worn[slot]?.getId?.() === id) {
          bot.getEquipment().set(slot, new Item(-1, 1));
          gone += 1;
        }
      }
      bot.getEquipment().refreshItems?.();
      profile.removed.push(key);
      if (gone > 0) addLog(profile, `Removed ${gone} ${itemName(id)}`);
      saveRoster();
    }
    // Given again whenever he lacks it (a forced restart can lose a bank that wasn't saved yet);
    // a stack (runes, arrows) only once he has none of it left. His save is written straight after.
    let gave = false;
    for (const gift of config.zezima?.gifts ?? []) {
      const [key, amount] = Array.isArray(gift) ? gift : [gift, 1];
      const id = giftId(key);
      profile.gifted ??= [];
      if (!Number.isInteger(id) || EarnedGear.total(bot, id) > 0) continue;
      const count = Math.max(1, Math.floor(Number(amount) || 1));
      EarnedGear.putAway(bot, id, count);
      if (!profile.gifted.includes(key)) profile.gifted.push(key);
      addLog(profile, `Given ${count > 1 ? `${count.toLocaleString("en-GB")} ` : ""}${itemName(id)}`);
      gave = true;
    }
    if (gave) {
      saveRoster();
      api.emitCustomEvent?.("persistence:save", { player: bot, reason: "zezima-gifts" });
    }
    // Server custom (kofi, 2026-11-24): every quest done (as ::quest all does, no scrolls), so he can go anywhere and
    // use any master, spellbook and teleport as a tester. Reward items go in his bank.
    try {
      const request = { player: bot, quests: 0, items: [] };
      api.emitCustomEvent?.("quest:complete-all", request);
      // Rewards kept, XP lamps and the like left out (he's maxed).
      for (const { id, amount } of request.items ?? []) if (!xpReward(id)) EarnedGear.putAway(bot, id, amount);
      if (request.quests > 0) {
        addLog(profile, `Completed ${request.quests} quests (all of them, as a tester)`);
        log("progressive_zezima_quests", { bot: profile.name, quests: request.quests, items: (request.items ?? []).length });
        saveRoster();
        api.emitCustomEvent?.("persistence:save", { player: bot, reason: "zezima-quests" });
      }
    } catch (error) {
      log("progressive_zezima_quests_failed", { error: String(error?.message ?? error) });
    }
    // Server custom (kofi, 2026-11-24): the XP lamps and books his quests gave are taken out of his bank (once).
    if (!profile.xpRewardsCleared) {
      let removed = 0;
      for (const bank of EarnedGear.bankTabs?.(bot) ?? []) {
        for (const item of [...(bank.getItems?.() ?? [])]) {
          const id = item?.getId?.();
          if (!Number.isInteger(id) || id < 0 || !xpReward(id)) continue;
          const amount = bank.getAmount?.(id) ?? 0;
          if (amount > 0) { bank.deleteNumber?.(id, amount); removed += amount; }
        }
      }
      profile.xpRewardsCleared = new Date().toISOString();
      if (removed) addLog(profile, `Took ${removed} XP lamps and books out of his bank`);
      saveRoster();
    }
    // He never walks far: always teleports when he can.
    bot.setAttribute("bot:always-teleport", true);
    // His best-in-slot lists (bought at the GE like any upgrade, his main style first).
    if (config.zezima?.bis) bot.setAttribute("bot:bis", config.zezima.bis);
    if (core.Flag?.APPEARANCE) bot.getUpdateFlag?.()?.flag?.(core.Flag.APPEARANCE);
  }

  /** What every progressive bot gets at login (the test bot too). `profile`: its roster entry. */
  function prepareBot(bot, profile = null) {
    // The spawn path rolls a random display name; these bots show their own name (::pbot matches it).
    bot.setDisplayName?.(isIronProfile(profile) ? ironDisplayName(profile) : bot.getUsername());
    if (core.Flag?.APPEARANCE) bot.getUpdateFlag?.()?.flag?.(core.Flag.APPEARANCE);
    bot.setAttribute(BOT_ATTRIBUTE, true);
    // Server custom (kofi, 2026-11-24): whose house the bots use (config poh.owner, Kofi's): its pool and teleports
    // (Auto-skill's teleports.js, Construction's guest teleport), with a Teleport to house tablet.
    bot.setAttribute("bot:poh-owner", config.poh?.enabled === false ? null : config.poh?.owner ?? null);
    // Server custom (kofi, 2026-11-25): every warning screen off for the bots (the Wilderness ditch's, caves'), as a
    // player who ticked "don't show again": their walks (Auto-skill's) can't answer one, and the Wilderness is open now.
    try {
      const Warnings = require("../../world/warningscreens/Shared.WarningScreens");
      for (let warning = 1; warning <= Warnings.HIGHEST_WARNING; warning++) bot.setAttribute(Warnings.stateAttribute(warning), Warnings.OFF);
    } catch {
      // warnings as for players
    }
    // Logs, ore and fish they sell go to the Grand Exchange, not a general store (SellItems).
    // Ironmen can't use the GE: general stores, or High Alchemy from 55 Magic (set when it plans).
    bot.setAttribute(SELL_AT_ATTRIBUTE, isIronProfile(profile) ? "general-store" : "grand-exchange");
    // Server custom (kofi, 2026-11-25): its build's level caps (skill -> level), so combat training picks a style it may
    // train (TrainCombat.PlayerBots.js); the XP block below holds the caps.
    const build = builds && profile ? builds.buildOf(profile) : null;
    bot.setAttribute("bot:build-caps", build && Object.keys(build.caps).length ? { ...build.caps, peaceful: build.peaceful === true } : null);
    if (build && Object.keys(build.caps).length) bot.setAttribute("autoskill:train-as", "as-set");
    if (isIronProfile(profile)) setIronMode(bot, profile.mode);
    // Group Ironman teams: its bank is the team's (its own bank is moved into it, now and every few ticks).
    if (profile?.team) {
      const teamEntry = gimTeams.find((team) => team.id === profile.team);
      const teamBank = TeamBank.attach(bot, `team${profile.team}`, teamEntry?.size);
      // Server custom (kofi, 2026-11-25): a focus team collects a best-in-slot copy for every member (EarnedGear.ownsEnough).
      if (teamBank && teamEntry?.focus) teamBank.copies = teamEntry.size;
    }
    const teamBoost = profile?.team ? gimTeams.find((team) => team.id === profile.team)?.boost : null;
    if (teamBoost) boostLevels(bot, profile, teamBoost);
    if (teamBoost?.kit) grantTeamKit(gimTeams.find((team) => team.id === profile.team));
    // Server custom (kofi, 2026-11-24): the one-time random boost (planned once, here at the first login after it).
    if (profile && !profile.special && !profile.team) {
      claimRandomBoost(profile);
      applyRandomBoost(bot, profile);
      regearRandomBoost(bot, profile);
    }
    if (profile?.ranks) EarnedGear.importRanks(bot, profile.ranks);
    if (profile?.special === "zezima") makeZezima(bot, profile);
    // Gear and tools are its own: it wears the best it owns and buys or saves up for upgrades.
    bot.setAttribute(EarnedGear.EARNED_ATTRIBUTE, true);
    bot.setPasswordHashWithSalt?.(lockedPassword());
    if (PlayerRights?.NONE) bot.setRights?.(PlayerRights.NONE);
    bot.setAutoRetaliate(true);
    api.emitCustomEvent?.("account:refresh-chat-icons", { player: bot });
    const respawn = config.respawn;
    if (respawn) bot.__botResolveRespawnLocation = () => new Location(respawn.x, respawn.y, respawn.z ?? 0);
    // Members land opens at `area.membersTotalLevel` total level (200); below it, F2P land only.
    if (f2p) {
      const needed = Math.max(0, Math.floor(Number(config.area?.membersTotalLevel ?? 200)));
      let member = false;
      let checkedAt = 0;
      const limit = (x, y) => {
        const nowMs = Date.now();
        if (!member && nowMs - checkedAt > 5000) {
          checkedAt = nowMs;
          member = (totalLevel(bot) ?? 0) >= needed;
          if (member && profile && profile.membersUnlocked !== true) {
            profile.membersUnlocked = true;
            addLog(profile, `Reached ${needed} total level: members land unlocked`);
            broadcastMembersUnlocked(bot, profile, needed);
            saveRoster();
          }
        }
        // Server custom (kofi, 2026-11-23): on Slayer (Slayer.tick sets it), anywhere but the Wilderness:
        // dungeons, far masters and task areas (travel is by teleport there).
        if (bot.getAttribute?.("progressive:slayer-open") === true) return config.area?.wildernessOpen === true || (!inWildernessBox(x, y) && !f2p.pvp(x, y));
        // Server custom (kofi, 2026-11-25): "we are opening wildy": a Wilderness trip (the chaos altar, the Abyss) opens
        // the Wilderness for its length ("progressive:wild-open", set by the trip's own action).
        if (member && bot.getAttribute?.("progressive:wild-open") === true && inWildernessBox(x, y)) return true;
        return member ? f2p(x, y) : f2p.free(x, y);
      };
      // Server custom (kofi, 2026-11-23): bots with the same land share planned routes (AreaLimit.routeLimitFor).
      limit.limitKey = () => (bot.getAttribute?.("progressive:slayer-open") === true ? "slayer"
        : member && bot.getAttribute?.("progressive:wild-open") === true ? "wild" : member ? "members" : "f2p");
      setAreaLimit(bot, limit);
    }
  }

  function giveStarterKit(bot) {
    for (const [key, amount] of config.starterKit ?? []) {
      const id = ItemIdentifiers[key];
      if (Number.isInteger(id)) bot.getInventory().addItem(new Item(id, Math.max(1, Number(amount) || 1)));
      else log("progressive_unknown_item", { item: key });
    }
  }

  // ---- Kofi, 2026-11-27 22:24-22:27 and 2026-11-28 00:02: Zezima's boss trips ----
  // "how comes zezima has never ever done any bosses"; "implement him going to bosses in the live world"; "when he gets
  // to the boss let him enter the living world to kill it"; "unless its wildy bosses"; "add the trips to the player
  // auto-bossing, use it the same as auto skill". Now and then (zezima.bossTrips in the settings) he leaves what he is
  // doing at a safe point and walks to a boss with Auto-bossing's trip ("autoboss:managed-trip": the Auto-skill plugin's
  // bossTrips.js, used as his skilling uses "autoskill:managed-work"): a boss that has a trip, is not in the Wilderness
  // and that the Living World can fight. At its lair he logs out and the Living World plays that one boss trip
  // (living/World.Living.js playBossTrip: kills, loot and deaths by his levels and gear, as for every other bot). When
  // it is over he logs in again, and his kills, loot and XP are written to his account. A walk that finds no way sends
  // him in from where he stopped (as by a teleport), so a missing route never keeps him from bossing; why is in his log.
  const ZEZ_TRIP_ACTIVITY = "zezima_boss_trip";
  const zezTrips = () => config.zezima?.bossTrips ?? {};
  const zezInside = () => roster.zezima?.bossTrip?.phase === "inside";
  /** A boss for his next trip: one with a trip, out of the Wilderness, that the Living World knows and hasn't refused him lately. */
  function zezimaBossChoice(profile, nowMs) {
    const request = { action: "list" };
    api.emitCustomEvent?.("autoboss:managed-trip", request);
    const known = new Set(livingWorld?.bossKeys?.() ?? []);
    const skip = profile.bossSkip ?? {};
    const options = (request.bosses ?? []).filter((boss) => Array.isArray(boss.at) && boss.wild !== true && known.has(boss.key) && !((skip[boss.key] ?? 0) > nowMs));
    return options.length ? options[Math.floor(Math.random() * options.length)] : null;
  }
  /** The walk to the boss, as an activity of his brain; at its end record.zezEnter says to go in (zezimaBossTick does it). */
  function zezimaTripActivity(record, boss, nowMs) {
    const walkMs = Math.max(2, Number(zezTrips().walkMinutes ?? 25)) * 60000;
    const state = { started: false, ended: false, since: nowMs };
    const travel = {
      id: "boss_trip_walk",
      update(ctx) {
        const { player } = ctx;
        const now = ctx.nowMs;
        if (state.ended) return "running"; // waiting for the hub to take him in
        let why = null;
        if (!state.started) {
          state.started = true;
          const request = { player, action: "start", boss: boss.key };
          api.emitCustomEvent?.("autoboss:managed-trip", request);
          if (!request.reason && request.running) return "running";
          why = request.reason ? String(request.reason) : "the trip didn't start";
        } else {
          const query = { player, action: "query" };
          api.emitCustomEvent?.("autoboss:managed-trip", query);
          if (query.running) {
            if (now - state.since < walkMs) return "running";
            api.emitCustomEvent?.("autoboss:managed-trip", { player, action: "stop" });
            why = "the walk took too long";
          } else if (!/^You've reached /.test(String(query.reason ?? ""))) {
            why = String(query.reason ?? "the walk ended").replace(/^You stop walking: /, "");
          }
        }
        state.ended = true;
        record.zezEnter = { boss, why, at: now };
        return "running";
      },
      stop(ctx) {
        if (state.started && !state.ended && ctx?.player) api.emitCustomEvent?.("autoboss:managed-trip", { player: ctx.player, action: "stop" });
      },
      madeProgress: () => true,
      describe: () => `walking to ${boss.name}`,
    };
    return { id: ZEZ_TRIP_ACTIVITY, resolver: false, resolves: null, mode: "roaming", capacity: 100000, repeat: false, ephemeral: false,
      manual: true, failureCooldownMs: 0, requires: [], setup: [], actions: [travel], produces: [], site: null };
  }
  function zezimaBossTick(nowMs) {
    const profile = roster.zezima;
    if (!zezimaOn || !profile || !livingWorld || zezTrips().enabled === false) return;
    const record = records.get(profile.name.toLowerCase());
    const player = record?.player;
    const online = player?.isRegistered?.() === true;
    const trip = profile.bossTrip ?? null;
    const [everyLeast, everyMost] = between(zezTrips().everyMinutes, [45, 90]);
    if (trip?.phase === "inside") {
      // In the lair: out again when the Living World has played the trip, or after three hours whatever happened.
      if (online) return; // still logging out
      if (profile.lw?.trip?.over === true || !profile.lw?.trip || nowMs - trip.since > 3 * 60 * 60000) {
        trip.phase = "back";
        profile.bossTripBackAt = nowMs;
        log("zezima_boss_trip_out", { boss: trip.key, minutes: Math.round((nowMs - trip.since) / 60000), result: profile.lw?.trip?.result ?? null,
          refused: profile.lw?.trip?.failed === true });
        saveRoster();
      }
      return;
    }
    if (trip?.phase === "back") {
      if (!online) return; // the spawn loop brings him in
      const result = profile.lw?.trip?.result ?? null;
      if (profile.lw?.trip?.failed === true) {
        // The Living World wouldn't start that boss for him (something it needs): not tried again for a day.
        profile.bossSkip = { ...(profile.bossSkip ?? {}), [trip.key]: nowMs + 24 * 60 * 60000 };
        addLog(profile, `Couldn't fight ${trip.name} (it needs something he hasn't got): back out`);
      } else if (result) {
        addLog(profile, `Back from ${trip.name}: ${result.failed ? "the attempt failed" : `${result.kills} kill${result.kills === 1 ? "" : "s"}`}${result.deaths ? ", died" : ""}, +${Number(result.xp).toLocaleString("en-GB")} XP`);
      } else {
        addLog(profile, `Back from ${trip.name}`);
      }
      profile.bossTrip = null;
      profile.bossTripNextAt = nowMs + rand(everyLeast, Math.max(everyLeast, everyMost)) * 60000;
      saveRoster();
      return;
    }
    if (!online) return;
    if (record.zezEnter) {
      // The walk is over: in he goes (logged out here, the Living World takes it from there).
      const { boss, why } = record.zezEnter;
      record.zezEnter = null;
      const at = player.getLocation();
      profile.bossTrip = { key: boss.key, name: boss.name, phase: "inside", since: nowMs, walked: !why };
      profile.loggedOutAt = nowMs;
      profile.restUntil = nowMs;
      profile.sessionUntil = 0;
      record.lwTrip = "boss";
      record.lwBoss = boss.key;
      addLog(profile, why ? `Found no way on foot to ${boss.name} (${why}): teleported the rest of the way and went in to fight`
        : `Reached ${boss.name}${boss.where ? ` (${boss.where})` : ""} and went in to fight`);
      log("zezima_boss_trip_in", { boss: boss.key, walked: !why, why: why ?? null, at: `${at.getX()},${at.getY()},${at.getZ()}`, wanted: boss.at });
      logOut(record);
      saveRoster();
      return;
    }
    if (trip?.phase === "going") {
      // His walk was taken from him (a restart of his task, a session switch): the trip is off, the next one comes sooner.
      if (record.doing?.activityId !== ZEZ_TRIP_ACTIVITY && nowMs - trip.since > 60000) {
        log("zezima_boss_trip_dropped", { boss: trip.key, doing: record.doing?.activityId ?? null });
        profile.bossTrip = null;
        profile.bossTripNextAt = nowMs + 10 * 60000;
      }
      return;
    }
    // No trip on: is it time for one?
    profile.bossTripNextAt ??= nowMs + Math.max(0, Number(zezTrips().firstAfterMinutes ?? 4)) * 60000;
    if (zezBootAt === 0) {
      // After a server start the first trip comes firstAfterMinutes in, so it can be watched.
      zezBootAt = nowMs;
      // Watchdog (2026-11-28 01:00): only when his last trip ended a full gap ago. On a night of restarts he was sent
      // out 4 minutes after every start and spent most of it inside a lair (back 00:55:56, next already 00:59:58).
      const gapMs = Math.max(1, Number(zezTrips().everyMinutes?.[0] ?? 45)) * 60000;
      if (nowMs - (Number(profile.bossTripBackAt) || 0) >= gapMs) {
        profile.bossTripNextAt = Math.min(profile.bossTripNextAt, nowMs + Math.max(0, Number(zezTrips().firstAfterMinutes ?? 4)) * 60000);
      }
    }
    if (nowMs < profile.bossTripNextAt) return;
    const entry = runtime.entriesByUsername?.get?.(profile.name);
    const brain = entry?.brain;
    if (!entry || entry.manuallyControlled || entry.behaviorPaused || !brain || brain.stopped || record.test || record.self) return;
    const combat = player.getCombat?.();
    const fighting = Boolean(combat?.getTarget?.() || combat?.getAttacker?.()) || player.getHitpoints?.() <= 0;
    // At the safe point a session switch waits for (nothing on top of his task, no fight), and not out of a shopping
    // trip or a step with a Slayer master or a quest...
    const safe = brain.frames.length === 1 && !fighting && !record.questStep && record.doing?.group !== "shopping";
    // ...or, three minutes past due and still not there, from wherever he is, the way the bots' own watchdog restarts a
    // task (28 Nov 00:15-00:19: he stood upstairs at Duradel's for minutes "getting a task" and no trip could start).
    // Never out of a fight.
    const overdue = nowMs - profile.bossTripNextAt > 3 * 60000;
    if (!safe && !(overdue && !fighting)) {
      if (nowMs - (record.zezWaitLogAt ?? 0) > 60000) {
        record.zezWaitLogAt = nowMs;
        log("zezima_boss_trip_waiting", { frames: brain.frames.length, fighting, step: record.questStep ?? null, doing: record.doing?.activityId ?? null,
          dueFor: Math.round((nowMs - profile.bossTripNextAt) / 1000) });
      }
      return;
    }
    const boss = zezimaBossChoice(profile, nowMs);
    if (!boss) {
      profile.bossTripNextAt = nowMs + 10 * 60000;
      log("zezima_boss_trip_none", {});
      return;
    }
    profile.bossTrip = { key: boss.key, name: boss.name, phase: "going", since: nowMs };
    record.sessionEndsAt = nowMs + (Math.max(2, Number(zezTrips().walkMinutes ?? 25)) + 5) * 60000;
    const left = record.doing?.activityId ?? null;
    record.doing = { group: "travel", activityId: ZEZ_TRIP_ACTIVITY, style: null, since: nowMs };
    addLog(profile, `Setting off to ${boss.name}${boss.where ? ` (${boss.where})` : ""} for a boss trip`);
    log("zezima_boss_trip_start", { boss: boss.key, to: boss.at, from: `${player.getLocation().getX()},${player.getLocation().getY()},${player.getLocation().getZ()}`,
      forced: !safe, left, step: record.questStep ?? null });
    if (!safe) {
      stopEverything(player);
      record.questStep = null;
    }
    brain.replaceRoot(zezimaTripActivity(record, boss, nowMs), nowMs);
    resetMovementState?.(player);
  }
  let zezBootAt = 0;

  // ---- Kofi, 2026-11-27 22:59: progressive bots bet at the Grand Exchange's dice and flower hosts ----
  // "implement bots at the g.e in the same way they got chosen for g.e bots to get money out of their bank and gamble
  // some, create gambling personalities and different levels of risk". Gambling.PlayerBots.js has who bets, how much and
  // the round itself. Here: which bots it may take (gambleBrain: at the same safe point a session switch waits for, and
  // only off a task the bot can take up again), the switch itself (gambleHooks.start), and the way back to the task it
  // had, with what was left of its session (gambleBack). Settings: living.gambling in bot-progressive.json.
  const GAMBLE_NOT_FROM = new Set(["shopping", "travel", "quests", "slayer"]);
  // Living World PKers in the game at the Edgeville ditch (kofi, 28 Nov 19:17; LivePking.PlayerBots.js).
  let livePking = null;
  try {
    livePking = require("./LivePking.PlayerBots").createLivePking({ runtime, registry, log, EarnedGear, api, maxFights: () => Number(config.living?.pk?.live?.fights ?? 4), profileOf: (name) => records.get(String(name ?? "").toLowerCase())?.profile ?? null,
      addLog: (profile, text) => addLog(profile, text), logOut: (record) => logOut(record) });
  } catch (error) {
    livePking = null;
    log("living_pk_live_failed", { why: String(error?.stack ?? error) });
  }
  let gambling = null;
  try {
    gambling = require("./Gambling.PlayerBots").createGambling({
      api,
      log,
      config,
      addLog: (profile, text) => addLog(profile, text),
      coinsTotal: (player) => questEngine?.coinsTotal?.(player) ?? 0,
      putAway: (player, id, amount) => EarnedGear.putAway(player, id, amount),
      isIron: (player, profile) => isIronProfile(profile) || EarnedGear.isIron(player),
      liveBot: (name) => {
        const player = records.get(String(name ?? "").toLowerCase())?.player;
        return player?.isRegistered?.() ? player : null;
      },
      say: (player, text) => {
        if (!text || !player?.isRegistered?.()) return;
        try {
          if (core.ChatPacketListener?.handleText) {
            core.ChatPacketListener.handleText(player, text);
            return;
          }
        } catch {
          // falls back to overhead text
        }
        player.forceChat?.(text);
      },
      face: (player, x, y, z) => {
        try {
          const target = new Location(x, y, z ?? 0);
          if (typeof player.forcePositionToFace === "function") player.forcePositionToFace(target);
          else player.setPositionToFace?.(target);
        } catch {
          // facing is cosmetic
        }
      },
      unface: (player) => {
        try { player?.setPositionToFace?.(null); } catch { /* facing just lapses */ }
      },
      cheer: (player) => {
        try { if (core.Animation) player.performAnimation?.(new core.Animation(862)); } catch { /* the cheer is cosmetic */ }
      },
      makeWalk: (spec) => require("../brain/actions/WalkTo.PlayerBots").createWalkToAction(spec),
      makeWait: (spec) => require("../brain/actions/Wait.PlayerBots").createWaitAction(spec),
      savesDir: path.join(process.cwd(), "data", "saves"),
      coinsId: ItemIdentifiers.COINS,
    });
    api.onCustomEvent?.("gamble:npc-round-done", (event) => {
      try {
        gambling?.roundDone(event);
      } catch (error) {
        log("progressive_gamble_done_failed", { error: String(error?.stack ?? error) });
      }
    });
  } catch (error) {
    gambling = null;
    log("progressive_gambling_unavailable", { error: String(error?.message ?? error) });
  }
  /** The brain of a bot the hosts' timers may take off its task now, or null. */
  function gambleBrain(record) {
    if (record.test || record.self || record.profile?.special || !record.doing) return null;
    const entry = runtime.entriesByUsername?.get?.(record.profile.name);
    if (!entry || entry.manuallyControlled || entry.behaviorPaused) return null;
    const brain = entry.brain;
    if (!brain || brain.stopped || brain.frames.length !== 1) return null;
    const player = record.player;
    const combat = player.getCombat?.();
    if (combat?.getTarget?.() || combat?.getAttacker?.() || player.getHitpoints?.() <= 0) return null;
    const { group, activityId } = record.doing;
    // A Grand Exchange visitor only while it stands trading there, never off its buying trip or its walks.
    if (record.geVisit) return activityId === "trading at the Grand Exchange" ? brain : null;
    if (GAMBLE_NOT_FROM.has(group)) return null;
    // Standing about, or a task it can take up again afterwards.
    return group === "idle" || registry.byId.has(activityId) ? brain : null;
  }
  const gambleHooks = {
    // Only in front of a player (kofi, 23:24); with near mode off every bot is in the game, so always.
    watched: (host) => !nearOn() || hub.playerNear(host.x, host.y),
    canTake: (record) => gambleBrain(record) != null,
    start(record, activity, label, nowMs) {
      const brain = gambleBrain(record);
      if (!brain) return false;
      const doing = record.doing;
      // A bank-stander's job waits in nearGroup (nearNext), a visitor's next step in its visit (choose).
      record.gambleBack = !record.geVisit && !record.nearGroup && registry.byId.has(doing.activityId)
        ? { doing: { ...doing }, sessionEndsAt: record.sessionEndsAt } : null;
      record.sessionEndsAt = nowMs + 6 * 60000;
      record.doing = { group: "idle", activityId: label, style: null, since: nowMs };
      // A gambler walks up with its coins and nothing else (kofi, 28 Nov 21:27: "they seem to be keeping unneeeded items
      // in invent": Lukers bet with a talisman, a steering wheel, an axe, a pickaxe and ten lobsters on him). What it
      // carries goes into its bank; the task it goes back to takes out what it needs when it is planned again.
      try {
        const bag = record.player.getInventory();
        const held = [...new Set((bag.getItems?.() ?? []).map((item) => item?.getId?.() ?? -1).filter((id) => id >= 0 && id !== ItemIdentifiers.COINS))];
        for (const id of held) EarnedGear.bankAll(record.player, id);
        if (held.length) log("progressive_gamble_banked", { bot: record.profile?.name, kinds: held.length });
      } catch (error) {
        log("progressive_gamble_bank_failed", { bot: record.profile?.name, error: String(error?.message ?? error) });
      }
      brain.replaceRoot(activity, nowMs);
      resetMovementState?.(record.player);
      return true;
    },
  };
  /** After a bet: the task the bot was on when it was picked, with what was left of its session. */
  function gambleBack(record, nowMs) {
    const back = record.gambleBack;
    if (!back) return null;
    record.gambleBack = null;
    // Planned again, in the same group, the way any task is started (kofi, 28 Nov 21:21: RuneWizard "stuck here alching
    // after gambling" with an empty bag: the old task was put back as it was, without the start that takes its runes
    // and items out of the bank). Only when the planner has nothing for that group is the old task put back as before.
    let planned = null;
    try { planned = back.doing.group && groups[back.doing.group] ? choose(record, nowMs, back.doing.group) : null; } catch { planned = null; }
    if (planned) {
      record.sessionEndsAt = Math.max(Number(back.sessionEndsAt) || 0, nowMs + 2 * 60000);
      return planned;
    }
    let next = null;
    try { next = activityFor(record, back.doing.activityId); } catch { next = null; }
    if (!next) return null;
    record.doing = back.doing;
    record.sessionEndsAt = Math.max(Number(back.sessionEndsAt) || 0, nowMs + 2 * 60000);
    return next;
  }

  function attach(record, nowMs) {
    try { gambling?.settle(record); } catch { /* paid at its next login */ }
    // Near mode: a bot that came in beside a player carries on what it was doing in the background, when it can.
    let first = null;
    // Kofi, 2026-11-27 21:49 ("have afk and bank standing be a thing ... like the normal bots ... when they load in
    // while bank standing"): some of the bots that come in at a bank stand there AFK first (bankStandActivity); the job
    // they had (nearGroup) is kept for when they are done (nearNext).
    // A bot that had gone gambling in the background and came in because a player is at the Grand Exchange goes
    // straight to its host and bets there (Gambling.PlayerBots.js arrive); one that can't bet after all plans as usual.
    if (record.nearGamble) {
      const { game } = record.nearGamble;
      try {
        first = gambling?.arrive(record, game, nowMs, () => { record.nearGamble = null; }) ?? null;
      } catch (error) {
        first = null;
        log("progressive_gamble_arrive_failed", { bot: record.profile?.name, error: String(error?.message ?? error) });
      }
      if (first) {
        record.sessionEndsAt = nowMs + 6 * 60000;
        record.doing = { group: "idle", activityId: `betting at the ${game === "dice" ? "dice" : "flower"} host`, style: null, since: nowMs };
      } else {
        record.nearGamble = null;
      }
    }
    // A PKer on a trip at the Edgeville ditch puts on the set it took and fights on the PvP brain (LivePking).
    if (!first && record.nearPk) {
      try { first = livePking?.arrive(record, nowMs) ?? null; } catch (error) { first = null; log("living_pk_live_failed", { bot: record.profile?.name, why: String(error?.stack ?? error) }); }
      if (first) {
        record.sessionEndsAt = nowMs + 25 * 60000;
        // (activityId is the PvP brain's own id: the session switch then sees "same activity" and leaves the fight alone.
        // 19:50: with a label here the brain was restarted every two seconds, so nobody ever attacked.)
        record.doing = { group: "pking", activityId: "pvp", style: null, since: nowMs };
        record.pkLive = true;
        record.nearGroup = null;
        record.nearStand = false;
      } else {
        // Its set is not all there (sold or lost since it set off): it does not stay at the ditch to skill or shop.
        setTimeout(() => { try { logOut(record); } catch { /* the near sweep takes it out */ } }, 3000);
      }
      record.nearPk = null;
    }
    if (!first && record.nearStand) {
      record.nearStand = false;
      try { first = bankStandActivity(record, nowMs); } catch (error) { first = null; log("living_near_bank_stand_failed", { bot: record.profile?.name, error: String(error?.message ?? error) }); }
    }
    if (!first && record.nearGroup) {
      try { first = choose(record, nowMs, record.nearGroup); } catch { first = null; }
      record.nearGroup = null;
      record.nearBank = false;
    }
    first ??= choose(record, nowMs);
    if (!first) return false;
    return attachBrain({
      runtime,
      registry,
      world,
      bot: record.player,
      activity: first,
      home: { x: record.player.getLocation().getX(), y: record.player.getLocation().getY(), z: record.player.getLocation().getZ() },
      resetMovementState,
      chooseNext: (now) => nearNext(record, now) ?? gambleBack(record, now) ?? choose(record, now),
    });
  }
  /** After bank-standing: the job the bot had in the background (the group kept from when it came in), once. */
  function nearNext(record, nowMs) {
    if (!record.nearGroup) return null;
    const group = record.nearGroup;
    record.nearGroup = null;
    let next = null;
    try { next = choose(record, nowMs, group); } catch { next = null; }
    record.nearBank = false;
    return next;
  }
  // ---- Kofi, 2026-11-27 21:49: AFK and bank standing, as the Grand Exchange's own bank-standers did ----
  // A bot that comes in at a bank or the Grand Exchange beside a player (near mode) is, one time in three, just
  // bank-standing: it stays on the tile it came in on by the booths, faces the nearest booth and does nothing for 3 to 8
  // minutes (turning back to the booth every 20 to 70 seconds, as the old bank-standers did), then gets on with the job
  // it had. Settings: living.near.bankStand { chance, minutes: [least, most] }; chance 0 turns it off. While it stands
  // its group is "idle", which the bots' own watchdog reads as "meant to be standing" (Watchdog.PlayerBots.js roaming).
  let boothTools; // { MapObjects, isUsableBankBooth }, or false when they could not be loaded
  function nearestBooth(at) {
    if (boothTools === undefined) {
      try {
        boothTools = { MapObjects: require("../../../src/main/typescript/elvarg/game/entity/impl/object/MapObjects").MapObjects,
          isUsableBankBooth: require("../lib/BankBooths.PlayerBots").isUsableBankBooth };
        if (!boothTools.MapObjects || typeof boothTools.isUsableBankBooth !== "function") boothTools = false;
      } catch {
        boothTools = false;
      }
    }
    if (!boothTools) return null;
    const z = at.getZ();
    let best = null;
    let bestFar = Infinity;
    for (let x = at.getX() - 4; x <= at.getX() + 4; x++) {
      for (let y = at.getY() - 4; y <= at.getY() + 4; y++) {
        const far = Math.max(Math.abs(x - at.getX()), Math.abs(y - at.getY()));
        if (far >= bestFar) continue;
        const objects = boothTools.MapObjects.mapObjects?.get?.(boothTools.MapObjects.getHash(x, y, z)) ?? [];
        for (const object of objects) {
          const loc = object?.getLocation?.();
          if (!loc || loc.getX() !== x || loc.getY() !== y || loc.getZ() !== z) continue;
          if (!boothTools.isUsableBankBooth(object.getId())) continue;
          best = [x, y, z];
          bestFar = far;
          break;
        }
      }
    }
    return best;
  }
  function bankStandActivity(record, nowMs) {
    const { createWaitAction } = require("../brain/actions/Wait.PlayerBots");
    const [least, most] = between(nearCfg().bankStand?.minutes, [3, 8]);
    const standMs = Math.round(rand(Math.max(0.5, least), Math.max(0.5, least, most)) * 60000);
    let booth = null;
    try { booth = nearestBooth(record.player.getLocation()); } catch { booth = null; }
    const faceBooth = () => ({
      id: "face_booth",
      update(ctx) {
        try {
          if (booth) {
            const target = new Location(booth[0], booth[1], booth[2] ?? 0);
            if (typeof ctx.player.forcePositionToFace === "function") ctx.player.forcePositionToFace(target);
            else ctx.player.setPositionToFace?.(target);
          }
        } catch {
          // facing is cosmetic
        }
        return "success";
      },
      stop() {},
      madeProgress: () => true,
      describe: () => "face the bank booth",
    });
    const actions = [];
    for (let left = standMs; left > 0;) {
      const part = Math.min(left, Math.round(rand(20, 70)) * 1000);
      actions.push(faceBooth(), createWaitAction({ seconds: part / 1000 }));
      left -= part;
    }
    actions.push({
      id: "face_clear",
      update(ctx) {
        try { ctx.player.setPositionToFace?.(null); } catch { /* facing just lapses */ }
        return "success";
      },
      stop() {},
      madeProgress: () => true,
      describe: () => "stop facing the booth",
    });
    record.sessionEndsAt = nowMs + standMs + 5 * 60000;
    record.doing = { group: "idle", activityId: "bank standing", style: null, since: nowMs };
    addLog(record.profile, "Bank standing for a few minutes (AFK) before getting on with its job");
    log("living_near_bank_stand", { bot: record.profile.name, minutes: Math.round(standMs / 6000) / 10, booth: booth ? `${booth[0]},${booth[1]}` : null });
    return { id: "bank_standing", resolver: false, resolves: null, mode: "roaming", capacity: 100000, repeat: false, ephemeral: false,
      manual: true, failureCooldownMs: 0, requires: [], setup: [], actions, produces: [], site: null };
  }

  // ---- Server custom (kofi, 2026-11-26 01:40, watchdog): GE visitors ----
  // Kofi: "have g.e buyers be able to spawn in to do what they gotta do, with a maximum of 10 at a time, when a bot is
  // done it will go back to the living world and swap with somebody else"; "come from outside the g.e to the g.e";
  // "if some have teleports available let them use it"; "run from g.e to varrock bank before switching back".
  // A background bot that wants the GE (living/World.Living.js wantsLive) logs in on one of living.geVisitors extra
  // slots (10; not counted in the ::pbots count, and no live bot is swapped out for it any more). One last seen at the
  // GE comes in at a town nearby and walks in; one elsewhere comes from where it was (its shopping walk uses the
  // teleports it owns). It does its GE trips (gearPlan: sales, upgrades, supplies; 3 at most), runs to Varrock west bank
  // and goes back to the Living World, which frees the slot for the next one. 25 minutes at most.
  const GE_VISITORS = Math.max(0, Math.floor(Number(config.living?.geVisitors ?? 10)));
  const GE_VISIT_MAX_MS = 25 * 60000;
  const GE_TILE = { x: 3165, y: 3486, z: 0 };
  const GE_BANK_RUN = { x: 3185, y: 3436, z: 0 }; // Varrock west bank
  const GE_ENTRIES = [{ x: 3213, y: 3424 }, { x: 3253, y: 3420 }, { x: 3082, y: 3420 }, { x: 3094, y: 3491 }]; // Varrock square, east bank, Barbarian Village, Edgeville bank
  // Kofi, 01:55: "they are running in and instantly out, let them stay for a short while to simulate buying and
  // selling": after its trips a visitor moves between spots around the GE booths, standing 15-35 s at each of three.
  const GE_LINGER_SPOTS = [{ x: 3164, y: 3486 }, { x: 3165, y: 3486 }, { x: 3164, y: 3493 }, { x: 3165, y: 3493 }, { x: 3161, y: 3490 }, { x: 3168, y: 3489 }];
  function geLingerActivity() {
    const { createWaitAction } = require("../brain/actions/Wait.PlayerBots");
    const { createWalkToAction } = require("../brain/actions/WalkTo.PlayerBots");
    const actions = [];
    let last = -1;
    for (let stop = 0; stop < 3; stop++) {
      let pick = Math.floor(Math.random() * GE_LINGER_SPOTS.length);
      if (pick === last) pick = (pick + 1) % GE_LINGER_SPOTS.length;
      last = pick;
      actions.push(createWalkToAction({ ...GE_LINGER_SPOTS[pick], z: 0, radius: 1 }), createWaitAction({ seconds: rand(15, 35) }));
    }
    return { id: "ge_visit_linger", resolver: false, resolves: null, mode: "roaming", capacity: 100000, repeat: false, ephemeral: false,
      manual: true, failureCooldownMs: 0, requires: [], setup: [], actions, produces: [], site: null };
  }
  let pendingGeVisit = null; // { key, why } while spawn() runs for a visitor
  let pendingNear = null; // { key, tile, group } while spawn() runs for a bot coming in beside a player (near mode)
  let nextGeVisitAt = 0;
  const nearGe = (x, y, z) => (z ?? 0) === 0 && Math.max(Math.abs(x - GE_TILE.x), Math.abs(y - GE_TILE.y)) <= 30;
  function geEntryTile(profile) {
    const at = profile.location;
    if (!at || !nearGe(at.x, at.y, at.z)) return null;
    const spot = GE_ENTRIES[Math.floor(Math.random() * GE_ENTRIES.length)];
    return new Location(spot.x, spot.y, 0);
  }
  /**
   * Watchdog (2026-11-28 12:10): a Grand Exchange visitor comes in where it last stood. One whose last tile has no way
   * out (Kai Irl at 3219,3420 in Varrock: "no route" to the GE at 00:42 and again at 12:02, shopping given up both
   * times) failed the same way at every visit. When a visitor's shopping fails on the walk to the GE it is put on the
   * nearest of the towns visitors come in at, and that is where it stands from then on.
   */
  function geWalkRescue(record, reason, detail) {
    if (reason !== "shopping_failed" || !record?.geVisit || !/walk to the GE/i.test(String(detail?.why ?? ""))) return;
    const player = record.player;
    if (!player?.isRegistered?.()) return;
    const at = player.getLocation();
    const spot = [...GE_ENTRIES].sort((a, b) => Math.max(Math.abs(a.x - at.getX()), Math.abs(a.y - at.getY()))
      - Math.max(Math.abs(b.x - at.getX()), Math.abs(b.y - at.getY())))[0];
    player.moveTo?.(new Location(spot.x, spot.y, 0));
    record.profile.location = { x: spot.x, y: spot.y, z: 0 };
    log("living_world_ge_visit_rescued", { bot: record.profile.name, from: `${at.getX()},${at.getY()},${at.getZ()}`, to: `${spot.x},${spot.y},0` });
  }
  /** A visitor's next activity: a GE trip, the walk in, the run to the bank, then nothing (it leaves). */
  function geVisitNext(record, nowMs) {
    const visit = record.geVisit;
    const player = record.player;
    const profile = record.profile;
    const at = player.getLocation();
    const atGe = nearGe(at.getX(), at.getY(), at.getZ());
    if (visit.phase === "trip" && nowMs - visit.since < GE_VISIT_MAX_MS) {
      let shopping = null;
      if (visit.trips < 3) {
        try {
          shopping = gearPlan(record, nowMs);
        } catch (error) {
          log("living_world_ge_visit_plan_failed", { bot: profile.name, error: String(error?.message ?? error) });
        }
      }
      if (shopping) {
        visit.trips++;
        record.sessionEndsAt = nowMs + 20 * 60000;
        record.doing = { group: "shopping", activityId: "progressive_shopping", style: null, since: nowMs };
        addLog(profile, shopping.buying
          ? `GE visit: going to ${shopping.where} to buy ${shopping.label} (about ${gp(shopping.spent)} coins)`
          : `GE visit: going to ${shopping.where} to ${shopping.label}`);
        log("progressive_shopping", { bot: profile.name, items: shopping.label, coins: shopping.spent, geVisit: true });
        return shopping.activity;
      }
      if (!atGe && !visit.walkedIn) {
        visit.walkedIn = true;
        // Nothing to buy or sell after all, and far away (SweatyDds set off on foot from the Stronghold of Security: a
        // 1.7 s search in one tick): it comes in at a town near the GE instead. This is its login tick, so nobody sees it.
        if (at.getZ() !== 0 || at.getY() > 6400 || Math.max(Math.abs(at.getX() - GE_TILE.x), Math.abs(at.getY() - GE_TILE.y)) > 110) {
          const spot = GE_ENTRIES[Math.floor(Math.random() * GE_ENTRIES.length)];
          player.moveTo?.(new Location(spot.x, spot.y, 0));
        }
        record.sessionEndsAt = nowMs + 10 * 60000;
        record.doing = { group: "travel", activityId: "walking to the GE", style: null, since: nowMs };
        addLog(profile, "GE visit: heading to the Grand Exchange");
        return createTravelActivity(GE_TILE);
      }
      if (atGe && !visit.lingered) {
        visit.lingered = true;
        record.sessionEndsAt = nowMs + 4 * 60000;
        record.doing = { group: "shopping", activityId: "trading at the Grand Exchange", style: null, since: nowMs };
        addLog(profile, "GE visit: trading at the Grand Exchange");
        return geLingerActivity();
      }
      if (atGe) {
        visit.phase = "toBank";
        // On foot (Kofi: "have them run from g.e to varrock bank"): its Varrock teleport cut this walk short. The travel
        // hook (lib/Teleports.PlayerBots.js) skips teleports while "bot:teleport-last" is recent.
        player.setAttribute?.("bot:teleport-last", nowMs + 10 * 60000);
        record.sessionEndsAt = nowMs + 6 * 60000;
        record.doing = { group: "travel", activityId: "running to Varrock west bank", style: null, since: nowMs };
        addLog(profile, "GE visit: done at the Grand Exchange, running to Varrock west bank");
        return createTravelActivity(GE_BANK_RUN);
      }
    }
    visit.phase = "leave";
    record.sessionEndsAt = nowMs + 60000;
    record.doing = { group: "idle", activityId: "roam", since: nowMs };
    return registry.byId.get("roam") ?? null;
  }
  /** Each tick for a live visitor: true once it has gone back to the Living World. */
  function geVisitTick(record, nowMs) {
    const visit = record.geVisit;
    if (visit.phase !== "leave" && nowMs - visit.since < GE_VISIT_MAX_MS) return false;
    const combat = record.player.getCombat?.();
    if (combat?.getAttacker?.() || combat?.getTarget?.()) return false;
    const profile = record.profile;
    profile.loggedOutAt = nowMs;
    profile.restUntil = 0;
    profile.sessionUntil = 0;
    addLog(profile, `GE visit over (${Math.max(1, Math.round((nowMs - visit.since) / 60000))} min): back to the Living World`);
    log("living_world_ge_visit_out", { bot: profile.name, trips: visit.trips, minutes: Math.round((nowMs - visit.since) / 60000), phase: visit.phase });
    logOut(record);
    saveRoster();
    return true;
  }
  /** Brings the next background bot that wants the GE in on a free visitor slot (one every 5 s). */
  function geVisitors(nowMs) {
    if (!livingWorld || GE_VISITORS <= 0 || nowMs < nextGeVisitAt) return;
    nextGeVisitAt = nowMs + 5000;
    let live = 0;
    for (const record of records.values()) if (record.geVisit && record.player?.isRegistered?.()) live++;
    if (live >= GE_VISITORS) return;
    const index = roster.bots.findIndex((profile, slot) => profile && !profile.resetting && livingWorld.wantsLive(profile)
      && livingWorld.inBackground(profile, nowMs) && !records.get(profile.name.toLowerCase())?.player?.isRegistered?.()
      && (retryAt.get(`ge:${slot}`) ?? 0) <= nowMs);
    if (index < 0) return;
    const profile = roster.bots[index];
    const why = livingWorld.wantsLive(profile);
    pendingGeVisit = { key: profile.name.toLowerCase(), why };
    let result = "failed";
    try {
      result = spawn(index);
    } finally {
      pendingGeVisit = null;
    }
    if (result !== "spawned") {
      retryAt.set(`ge:${index}`, nowMs + 60000);
      return;
    }
    if (profile.lw) profile.lw.wantsLive = null;
    addLog(profile, `GE visit: in from the Living World for ${why}`);
    log("living_world_ge_visit_in", { bot: profile.name, why, live: live + 1, cap: GE_VISITORS });
  }

  /** Logs in bot `index`: "spawned", "online", "retry" or "failed". */
  function spawn(index) {
    const profile = profileFor(index);
    if (!profile) {
      log("progressive_no_name", { index });
      return "failed";
    }
    const key = profile.name.toLowerCase();
    if (records.get(key)?.player?.isRegistered?.()) return "online";
    if (core.World.getPlayerByName(profile.name)) return "retry";
    // New = never logged in as a progressive bot before. (persistence.exists() said "no save" for bots
    // that have one, so every login handed out another starter kit and filled their bags.)
    // Server custom (kofi, 2026-11-25): an account born in the background (Living World) has history but no save yet.
    const isNew = profile.kitGiven !== true && (profile.lwBorn === true || (!(profile.sessions > 0) && !(profile.history?.length > 0)));
    profile.kitGiven = true;
    const tile = (pendingNear?.key === key ? pendingNear.tile : null) ?? (pendingGeVisit?.key === key ? geEntryTile(profile) : null) ?? startTile(profile);
    const bot = runtime.spawnPvpBot(tile, { username: profile.name, activity: "progressive", persistent: true, mode: "roaming" });
    if (!bot) {
      log("progressive_spawn_failed", { bot: profile.name });
      return "retry";
    }
    prepareBot(bot, profile);
    if (isNew && profile.special !== "zezima") {
      giveStarterKit(bot);
      // Server custom (kofi, 2026-11-23): saved straight away. Autosave is only every ~10 min and nodemon
      // restarts on Windows skip the shutdown save, so kits were lost (bots with no axe, pickaxe or net).
      try {
        api.emitCustomEvent?.("persistence:save", { player: bot, reason: "progressive-starter-kit" });
      } catch {
        // the next autosave catches it
      }
    }
    // Friends lists see it come online (a player's login does this; the bot spawn path doesn't).
    try {
      bot.getRelations?.()?.updateLists?.(true);
    } catch {
      // no friends list update
    }
    // Server custom (kofi, 2026-11-23): every login is a new session (rotate() times it from here); an end
    // time saved before a restart would log it straight back out.
    profile.sessionFrom = Date.now();
    profile.sessionUntil = 0;
    addLog(profile, isNew ? "Logged in for the first time" : "Logged in");
    const record = { profile, player: bot, index, sessionEndsAt: 0, doing: null, lastScores: null, offlineSince: 0, loggedInAt: Date.now() };
    if (pendingGeVisit?.key === key) record.geVisit = { since: Date.now(), phase: "trip", trips: 0, walkedIn: false, why: pendingGeVisit.why };
    if (pendingNear?.key === key) { record.near = { since: Date.now(), farSince: 0, site: pendingNear.site ?? null }; record.nearGroup = pendingNear.group ?? null; record.nearSea = pendingNear.sea ?? null; record.nearBank = pendingNear.bank === true; record.nearStand = pendingNear.stand === true; record.nearGamble = pendingNear.gamble ? { game: pendingNear.gamble, at: Date.now() } : null; }
    records.set(key, record);
    if (pendingNear?.key === key && pendingNear.pk) record.nearPk = pendingNear.pk;
    // Server custom (kofi, 2026-11-25): what it did in the background (Living World) goes on the account now.
    try {
      livingWorld?.apply(record);
    } catch (error) {
      log("living_world_apply_failed", { bot: profile.name, error: String(error?.message ?? error) });
    }
    const nowMs = Date.now();
    if (!attach(record, nowMs)) log("progressive_attach_failed", { bot: profile.name });
    log("progressive_spawned", { bot: profile.name, persona: profile.persona, isNew, x: tile.getX(), y: tile.getY() });
    return "spawned";
  }

  function logOut(record) {
    const player = record.player;
    if (!player?.isRegistered?.()) return;
    snapshot(record);
    // Server custom (kofi, 2026-11-25): what it has, for its work in the background (Living World).
    try {
      livingWorld?.capture(record);
    } catch (error) {
      log("living_world_capture_failed", { bot: record.profile?.name, error: String(error?.message ?? error) });
    }
    player.getForcedLogoutTimer?.().start?.(0);
    player.requestLogout?.();
  }

  function snapshot(record) {
    const player = record.player;
    if (!player?.isRegistered?.()) return;
    const at = player.getLocation();
    const profile = record.profile;
    // Never keep a tile outside the allowed land (a bot that died in a dungeon, say).
    profile.location = !f2p || f2p(at.getX(), at.getY()) ? { x: at.getX(), y: at.getY(), z: at.getZ() } : null;
    profile.total = totalLevel(player);
    profile.combat = combatLevel(player);
    // Server custom (kofi, 2026-11-23): XP per skill (by skill index), for ::wd Highscores while it is offline.
    try {
      const skills = player.getSkillManager();
      const xp = [];
      for (const skill of Skill.values()) xp[skill.getIndex()] = Math.floor(Number(skills.getExperience(skill)) || 0);
      profile.xp = xp;
    } catch {
      // keeps the last one
    }
    // What it knows about its gear (best first per slot/tool), so a restart doesn't forget it.
    profile.ranks = EarnedGear.exportRanks(player);
    profile.seen = new Date().toISOString();
  }

  /** Switches a bot whose session is up, at a safe point (no fight, no overlay on top). */
  function maybeSwitch(record, nowMs) {
    if (nowMs < record.sessionEndsAt) return;
    const player = record.player;
    const entry = runtime.entriesByUsername?.get?.(record.profile.name);
    if (entry?.manuallyControlled || entry?.behaviorPaused) return;
    const brain = entry?.brain;
    if (!brain || brain.stopped) {
      attach(record, nowMs);
      return;
    }
    const combat = player.getCombat?.();
    if (brain.frames.length !== 1 || combat?.getTarget?.() || combat?.getAttacker?.() || player.getHitpoints?.() <= 0) {
      record.sessionEndsAt = nowMs + SWITCH_RETRY_MS;
      return;
    }
    const from = record.doing?.activityId ?? null;
    const next = choose(record, nowMs);
    if (!next) return;
    if (next.id === from && brain.frames[0]?.behaviour?.id === from) return; // same activity: carry on
    brain.replaceRoot(next, nowMs);
    resetMovementState?.(player);
  }

  // --- what the Lookup window shows: log, loot, cash ---
  function recordFor(player) {
    if (player?.getAttribute?.(BOT_ATTRIBUTE) !== true) return null;
    return records.get(String(player.getUsername?.() ?? "").toLowerCase()) ?? null;
  }
  // Anyone who wants every bot's log line as it happens (::watchdogs' live feed).
  const logListeners = [];
  function addLog(profile, text) {
    profile.log = [...(profile.log ?? []), { at: Date.now(), text }].slice(-LOG_KEPT);
    saveRoster();
    for (const listener of logListeners) {
      try {
        listener(profile, text);
      } catch {
        // a listener never breaks the bots
      }
    }
  }
  const itemName = (id) => {
    try {
      return core.ItemDefinition?.forId?.(id)?.getName?.() ?? `item ${id}`;
    } catch {
      return `item ${id}`;
    }
  };
  /** Coins carried and banked. */
  function cashOf(player) {
    const coins = ItemIdentifiers.COINS;
    const carried = player.getInventory?.()?.getAmount?.(coins) ?? 0;
    let banked = 0;
    for (const bank of player.getBanks?.() ?? []) banked += bank?.getAmount?.(coins) ?? 0;
    // The last tab is the bank search's view of the others: don't count it twice.
    const tabs = player.getBanks?.() ?? [];
    if (tabs.length) banked -= tabs[tabs.length - 1]?.getAmount?.(coins) ?? 0;
    return { carried, banked: Math.max(0, banked), total: carried + Math.max(0, banked) };
  }
  const formatCoins = (value) => Number(value || 0).toLocaleString("en-GB");

  api.onCustomEvent?.("bots:ge-sale", ({ player, sold, total }) => {
    const record = recordFor(player);
    if (!record) return;
    const profile = record.profile;
    profile.cash = { ...(profile.cash ?? {}), earned: (profile.cash?.earned ?? 0) + total, sales: (profile.cash?.sales ?? 0) + 1 };
    const what = sold.map((sale) => `${sale.amount} ${itemName(sale.itemId)}`).join(", ");
    addLog(profile, `Sold ${what} at the Grand Exchange for ${formatCoins(total)} coins`);
  });
  api.onCustomEvent?.("npc-drops:generated", ({ player, npcId, npc, drops }) => {
    const record = recordFor(player);
    if (!record || !Array.isArray(drops) || !drops.length) return;
    const source = (() => {
      try {
        return npc?.getDefinition?.()?.getName?.() ?? core.NpcDefinition?.forId?.(npcId)?.getName?.() ?? `npc ${npcId}`;
      } catch {
        return `npc ${npcId}`;
      }
    })();
    const at = Date.now();
    const entries = drops
      .filter((drop) => Number.isInteger(drop?.itemId) && drop.amount > 0)
      .map((drop) => ({ at, itemId: drop.itemId, name: itemName(drop.itemId), amount: drop.amount, source }));
    // Drops themselves are kept in the Lookup journal (data/saves/bot-journal.json) for every bot.
    if (!entries.length) return;
    record.profile.kills = (record.profile.kills ?? 0) + 1;
    saveRoster();
  });
  api.onPlayerLevelUp?.(({ player, skill, newLevel }) => {
    living?.levelUp(player, skill, newLevel); // bots nearby say gz, to real players too
    const record = recordFor(player);
    if (!record) return;
    // Server custom (kofi, 2026-11-25): a 99 in the featured team is broadcast.
    if (Number(newLevel) === 99 && record.profile.team) {
      const featured = gimTeams.find((team) => team.id === record.profile.team && team.featured);
      if (featured) {
        const skillName = String(skill?.getName?.() ?? skill ?? "").replace(/^./, (first) => first.toUpperCase());
        broadcastTeam(`<col=ef7f10>${player.getDisplayName?.() ?? record.profile.name} of ${featured.name}, the #1 Group Ironman team, has reached 99 ${skillName}!</col>`);
      }
    }
    const name = String(skill?.getName?.() ?? skill ?? "").toLowerCase();
    addLog(record.profile, `Reached ${newLevel} ${name}`);
  });
  api.onPlayerDeath?.((event) => {
    const record = recordFor(event?.player);
    if (!record) return;
    living?.died(record);
    const at = event.player.getLocation?.();
    addLog(record.profile, `Died${at ? ` at ${at.getX()},${at.getY()}` : ""} doing ${record.doing?.activityId?.replace(/_/g, " ") ?? "?"}`);
  });
  // Server custom (kofi, 2026-11-23): a line for its log from its actions (Auto-skill: what it's buying or saving for).
  api.onCustomEvent?.("bots:progress-note", ({ player, text }) => {
    const record = recordFor(player);
    if (record && text) addLog(record.profile, String(text));
  });
  // Why an Auto-skill job didn't work out (brain/actions/AutoSkill.PlayerBots.js), for the log.
  api.onCustomEvent?.("bots:autoskill-failed", ({ player, skill, job, why }) => {
    const record = recordFor(player);
    if (record) log("progressive_autoskill_failed", { bot: record.profile.name, skill, job: job ?? undefined, why });
  });
  api.onCustomEvent?.("bots:alched", ({ player, items, coins }) => {
    const record = recordFor(player);
    if (!record) return;
    addLog(record.profile, `High alched ${items.map(([id, amount]) => `${amount > 1 ? `${amount} ` : ""}${itemName(id)}`).join(", ")} for ${formatCoins(coins)} coins`);
  });

  // --- Hardcore Ironman bots: one life. A death that counts (items lost) is told to the whole
  // world, then the account is wiped (its save unmade: only the name is kept) and it starts over
  // as a brand-new Hardcore with the same name, as on OSRS's Hardcore worlds. ---
  const HARDCORE_RESET_DELAY_MS = 4000;
  // Server custom (kofi, 2026-11-24): a progressive bot reaching the members total level (area.membersTotalLevel, 200)
  // is announced to every real player, once per bot (profile.membersUnlocked).
  function broadcastMembersUnlocked(player, profile, needed) {
    const name = player.getDisplayName?.() ?? profile?.name ?? "A bot";
    const text = `<col=ef7f10>${name} has reached ${needed} total level and unlocked members!</col>`;
    const { World, resolveChatHighlights } = core;
    World.getPlayers().forEach((reader) => {
      if (!reader || reader.isPlayerBot?.() === true) return;
      try {
        const transparent = reader.getPacketSender().getVarbit?.(4608) === 1;
        reader.sendMessage(resolveChatHighlights ? resolveChatHighlights(text, transparent) : text.replace(/<col=\w+>|<\/col>/g, ""));
      } catch {
        reader.sendMessage(text.replace(/<col=\w+>|<\/col>/g, ""));
      }
    });
    log("progressive_members_broadcast", { bot: name, total: needed });
  }

  function broadcastHardcoreDeath(player, record) {
    const hit = player.getCombat?.()?.getHitQueue?.()?.getLastAppliedHit?.() ?? null;
    const source = hit?.getSource?.() ?? null;
    const npc = source?.isNpc?.() ? source.getDefinition?.()?.getName?.() : null;
    const at = player.getLocation();
    const query = { x: at.getX(), y: at.getY(), base: true, name: null };
    api.emitCustomEvent?.("league:area-at", query);
    const cb = combatLevel(player) ?? "?";
    const life = record.profile.lives ?? 1;
    const text = `<col=ef1020>${player.getDisplayName?.() ?? record.profile.name}(${cb}) the Hardcore Ironman ` +
      `${npc ? `was killed by ${npc}` : "has died"}${query.name ? ` in ${query.name}` : ""}, ` +
      `ending life ${life}, and must start over.</col>`;
    const { World, resolveChatHighlights } = core;
    World.getPlayers().forEach((reader) => {
      if (!reader || reader.isPlayerBot?.() === true) return;
      try {
        const transparent = reader.getPacketSender().getVarbit?.(4608) === 1;
        reader.sendMessage(resolveChatHighlights ? resolveChatHighlights(text, transparent) : text.replace(/@\w+@|<\/col>/g, ""));
      } catch {
        reader.sendMessage(text.replace(/@\w+@|<\/col>/g, ""));
      }
    });
  }

  async function wipeSave(name) {
    try {
      // Server custom (kofi, 2026-11-27, Fable watchdog): the save store as it is now. `persistence` above is read while
      // plugins load, before plugins/persistence has set the real store, so it was the empty stand-in: no save was ever
      // found and no dead Hardcore was wiped (hardcore_reset wiped:false, 47 of 47).
      const store = core.GameConstants?.PLAYER_PERSISTENCE ?? persistence;
      await store?.flush?.();
      if (typeof store?.updateOffline !== "function") return false;
      return await store.updateOffline(name, (save) => save.unmake(), "hardcore-bot-reset");
    } catch (error) {
      log("hardcore_reset_failed", { bot: name, error: String(error?.stack ?? error) });
      return false;
    }
  }

  function hardcoreDied(record) {
    const profile = record.profile;
    if (profile.resetting) return;
    const player = record.player;
    broadcastHardcoreDeath(player, record);
    const cb = combatLevel(player);
    const total = totalLevel(player);
    profile.pastLives = [...(profile.pastLives ?? []), { life: profile.lives ?? 1, combat: cb, total, died: new Date().toISOString() }].slice(-20);
    profile.resetting = true;
    addLog(profile, `Died as a Hardcore Ironman (life ${profile.lives ?? 1}, combat ${cb}, total ${total}): starting over`);
    log("hardcore_died", { bot: profile.name, life: profile.lives ?? 1, combat: cb, total });
    saveRoster(true);
    setTimeout(() => {
      const name = profile.name;
      // Nothing of this life is written again: the logout does not save it.
      player.setAttribute?.("bot-skip-persistence", true);
      logOut(record);
      let tries = 0;
      const poll = async () => {
        if (core.World.getPlayerByName(name) === player && ++tries < 300) {
          setTimeout(poll, 100);
          return;
        }
        const wiped = await wipeSave(name);
        // A fresh start: new personality and history, starter kit at the next login.
        Object.assign(profile, {
          persona: rollPersona(personas), history: [], sessions: 0, kitGiven: false, location: null,
          cash: {}, clues: {}, ranks: {}, lives: (profile.lives ?? 1) + 1, born: new Date().toISOString(), resetting: false,
        });
        profile.membersUnlocked = false; // a new life announces members again
        // Server custom (kofi, 2026-11-27): the dead life's levels and Living World state go too (they were kept, so it
        // carried on in the background with everything and "reached total level 200" was announced right after the death).
        try {
          delete profile.lw;
          profile.xp = null;
          profile.lwBorn = true;
          livingWorld?.born?.(profile, config.starterKit ?? []);
        } catch (error) {
          log("hardcore_reset_living_failed", { bot: name, error: String(error?.message ?? error) });
        }
        profile.log = [{ at: Date.now(), text: wiped ? `Started over (life ${profile.lives})` : "Started over (the old save could not be wiped)" }];
        api.emitCustomEvent?.("bots:journal-reset", { name });
        records.delete(name.toLowerCase());
        saveRoster(true);
        log("hardcore_reset", { bot: name, wiped, life: profile.lives });
      };
      poll();
    }, HARDCORE_RESET_DELAY_MS);
  }

  api.onCustomEvent?.("player:died", (event) => {
    const record = recordFor(event?.player);
    if (!record || record.profile.mode !== "hardcore" || event.itemsLost === false) return;
    hardcoreDied(record);
  });

  api.onCustomEvent?.("quest:stage-changed", ({ player, key, stage }) => {
    const record = recordFor(player);
    if (!record) return;
    addLog(record.profile, `Quest ${key}: stage ${stage}`);
  });

  // --- watchdog: finds stuck/looping/confused bots, logs them and puts them right ---
  const problemListeners = [];
  function stopEverything(player) {
    player.getCombat?.()?.reset?.();
    player.setCombatFollowing?.(null);
    player.setFollowing?.(null);
    player.setPositionToFace?.(null);
    player.getMovementQueue?.()?.reset?.();
    if (Number(player.getInterfaceId?.() ?? -1) > 0) player.getPacketSender?.()?.sendInterfaceRemoval?.();
    resetMovementState?.(player);
  }
  const watchdog = createWatchdog({
    config,
    core,
    runtime,
    log,
    f2p,
    actions: {
      /** Same task from a fresh start (fresh: let the planner pick a new one). */
      restart(record, nowMs, { fresh = false } = {}) {
        const player = record.player;
        // A full bag is usually why it stopped: a fresh pick banks first.
        if (!record.test && (player.getInventory?.()?.getFreeSlots?.() ?? 28) < BANK_FIRST_BELOW) fresh = true;
        stopEverything(player);
        const entry = runtime.entriesByUsername?.get?.(record.profile.name);
        const brain = entry?.brain;
        const keep = !fresh || record.test;
        const same = keep && record.doing?.activityId && record.doing.group !== "travel" ? activityFor(record, record.doing.activityId) : null;
        const next = same ?? choose(record, nowMs);
        if (!next) return;
        if (brain && !brain.stopped) brain.replaceRoot(next, nowMs);
        else attach(record, nowMs);
        resetMovementState?.(player);
      },
      moveTo(record, spot) {
        const player = record.player;
        stopEverything(player);
        const tile = new Location(spot.x, spot.y, spot.z ?? 0);
        player.moveTo?.(tile);
        const state = runtime.entriesByUsername?.get?.(record.profile.name)?.state;
        if (state) state.home = { x: spot.x, y: spot.y, z: spot.z ?? 0 };
      },
      avoid(record, group, untilMs) {
        if (!record.test) record.avoid = { ...(record.avoid ?? {}), [group]: untilMs };
      },
      onProblem(record, incident) {
        living?.problem(record);
        if (!incident.quiet) addLog(record.profile, `Got stuck (${incident.reason.replace(/_/g, " ")}) doing ${incident.activity?.replace(/_/g, " ") ?? "?"}: ${incident.recovery}`);
        for (const listener of problemListeners) {
          try {
            listener(record, incident);
          } catch {
            // ignore
          }
        }
      },
    },
  });

  // --- the rotation: `accounts` normal bots, `target` of them online at once; each plays a while
  // (population.sessionMinutes), logs out, rests (population.breakMinutes) and comes back. ---
  const population = {
    accounts: Math.max(0, Math.floor(Number(config.population?.accounts ?? 0))),
    session: between(config.population?.sessionMinutes, [30, 300]),
    rest: between(config.population?.breakMinutes, [20, 240]),
  };
  const accounts = () => Math.max(target, population.accounts);
  const isNormalRecord = (record) => !record.profile.mode && record.profile.special !== "zezima";
  /** Normal slots that may log in now, the one offline longest (or never played) first. */
  function rotationOrder(nowMs) {
    const ready = [];
    for (let index = 0; index < accounts(); index++) {
      const profile = roster.bots[index];
      if (profile && (profile.restUntil ?? 0) > nowMs) continue;
      if (profile && records.get(profile.name.toLowerCase())?.player?.isRegistered?.()) continue;
      // Server custom (kofi, 2026-11-25): a session a restart cut short first, then never played, then off longest.
      // Kofi, 2026-11-25: one that needs the GE (a big sale, upgrades) goes before everyone.
      ready.push([index, livingWorld?.wantsLive?.(profile) ? -2 : (profile?.sessionUntil ?? 0) > nowMs ? -1 : profile?.loggedOutAt ?? 0]);
    }
    return ready.sort((a, b) => a[1] - b[1]).slice(0, 50).map(([index]) => index);
  }
  /** A normal bot's session is up: log it out (not mid-fight) and give it a break. */
  function rotate(record, nowMs) {
    // Server custom (kofi, 2026-11-25): the solo ironmen take breaks too (living.alwaysCap); GIM teams: rotateTeams.
    const soloIron = ["ironman", "hardcore"].includes(record.profile?.mode) && !record.profile?.resetting;
    if ((!isNormalRecord(record) && !soloIron) || record.test || record.self || record.geVisit || record.near) return;
    const profile = record.profile;
    if (!profile.sessionUntil || profile.sessionUntil < (profile.sessionFrom ?? 0)) {
      profile.sessionFrom = nowMs;
      profile.sessionUntil = nowMs + rand(population.session[0], population.session[1]) * 60000;
      return;
    }
    if (nowMs < profile.sessionUntil) return;
    const combat = record.player.getCombat?.();
    if (combat?.getAttacker?.() || combat?.getTarget?.()) return;
    profile.loggedOutAt = nowMs;
    profile.restUntil = nowMs + rand(population.rest[0], population.rest[1]) * 60000;
    profile.sessionUntil = 0;
    addLog(profile, `Logged out (back in about ${Math.round((profile.restUntil - nowMs) / 60000)} min)`);
    logOut(record);
    saveRoster();
  }

  // --- Server custom (kofi, 2026-11-25): the always-on bots under a cap (Living World) ---
  // living.alwaysCap (60) of Zezima, the ironmen and the Group Ironman bots are live at once: Zezima, then
  // living.gimTeamsLive (5) whole teams, then the ironmen (the one off longest first). The rest work in the
  // background (living/World.Living.js) and swap in when a live one takes a break.
  const alwaysCap = () => Math.max(0, Math.floor(Number(config.living?.alwaysCap ?? 60)));
  const teamsLiveWanted = () => Math.max(0, Math.floor(Number(config.living?.gimTeamsLive ?? 5)));
  const isOnline = (profile) => !!profile && !!records.get(profile.name.toLowerCase())?.player?.isRegistered?.();
  const teamSlotsOf = () => {
    const slots = new Map();
    gimSlots.forEach((spec, slot) => {
      if (!slots.has(spec.team)) slots.set(spec.team, []);
      slots.get(spec.team).push(slot);
    });
    return slots;
  };
  const teamState = (id) => {
    roster.lwTeams ??= {};
    roster.lwTeams[id] ??= {};
    return roster.lwTeams[id];
  };
  function teamsNow(nowMs) {
    const slots = teamSlotsOf();
    const live = [];
    const ready = [];
    for (const [id, list] of slots) {
      if (list.some((slot) => isOnline(roster.gims[slot]))) live.push(id);
      else if (alwaysLiveTeam(id) || (teamState(id).restUntil ?? 0) <= nowMs) ready.push(id);
    }
    // A team whose session a restart cut short first (Kofi, 2026-11-25: the new teams took the old ones' places), then
    // never played, then the one off longest.
    const cut = (id) => ((teamState(id).sessionUntil ?? 0) > nowMs ? 0 : 1);
    const forced = (id) => (alwaysLiveTeam(id) ? 0 : 1);
    ready.sort((a, b) => forced(a) - forced(b) || cut(a) - cut(b) || (teamState(a).lastLive ?? 0) - (teamState(b).lastLive ?? 0));
    return { slots, live, ready };
  }
  function alwaysWanted(nowMs) {
    const wanted = [];
    let bodies = 0;
    if (zezimaOn) {
      wanted.push(ZEZIMA_SLOT);
      bodies++;
    }
    const { slots, live, ready } = teamsNow(nowMs);
    // An always-live team (Tick Perfect) is wanted even past gimTeamsLive: another team gives up its place at its next break.
    const chosen = [...ready.filter((id) => alwaysLiveTeam(id)), ...live];
    for (const id of chosen) {
      if (!alwaysLiveTeam(id)) continue;
      teamState(id).restUntil = 0;
      for (const slot of slots.get(id) ?? []) {
        const profile = roster.gims[slot];
        if (profile && (profile.restUntil ?? 0) > nowMs) profile.restUntil = 0;
      }
    }
    for (const id of ready) {
      if (chosen.includes(id)) continue;
      if (chosen.length >= teamsLiveWanted()) break;
      chosen.push(id);
    }
    for (const id of chosen) {
      for (const slot of slots.get(id) ?? []) {
        // On a Living World stint: it plays there (logged in, in the Living World) until the stint is up.
        if (alwaysLiveTeam(id) && !isOnline(roster.gims[slot]) && onTrip(roster.gims[slot], nowMs)) continue;
        wanted.push(`gim:${slot}`);
        bodies++;
      }
    }
    const ironReady = [];
    for (let slot = 0; slot < ironTotal; slot++) {
      const profile = roster.irons[slot];
      if (isOnline(profile)) {
        wanted.push(`iron:${slot}`);
        bodies++;
      } else if (!profile || ((profile.restUntil ?? 0) <= nowMs && !profile.resetting)) {
        // A session a restart cut short goes first.
        ironReady.push([slot, (profile?.sessionUntil ?? 0) > nowMs ? -1 : profile?.loggedOutAt ?? 0]);
      }
    }
    ironReady.sort((a, b) => a[1] - b[1]);
    for (const [slot] of ironReady) {
      if (bodies >= alwaysCap()) break;
      wanted.push(`iron:${slot}`);
      bodies++;
    }
    return wanted;
  }
  // Server custom (kofi, 2026-11-25): the featured team (Tick Perfect, "the #1 team") is broadcast to every real player at
  // each 500 of team total level (live levels, or the background's) and when a member reaches 99.
  let milestonesAt = 0;
  function broadcastTeam(text) {
    const { World, resolveChatHighlights } = core;
    World.getPlayers().forEach((reader) => {
      if (!reader || reader.isPlayerBot?.() === true) return;
      try {
        const transparent = reader.getPacketSender().getVarbit?.(4608) === 1;
        reader.sendMessage(resolveChatHighlights ? resolveChatHighlights(text, transparent) : text.replace(/<col=\w+>|<\/col>/g, ""));
      } catch {
        reader.sendMessage(text.replace(/<col=\w+>|<\/col>/g, ""));
      }
    });
  }
  function teamTotal(team) {
    let sum = 0;
    for (const profile of roster.gims ?? []) {
      if (!profile || profile.team !== team.id) continue;
      const record = records.get(String(profile.name).toLowerCase());
      sum += record?.player?.isRegistered?.() ? (totalLevel(record.player) ?? 0) : Number(profile.total) || 0;
    }
    return sum;
  }
  function teamMilestones(nowMs) {
    if (nowMs - milestonesAt < 60000) return;
    milestonesAt = nowMs;
    roster.teamMilestones ??= {};
    for (const team of gimTeams) {
      if (!team.featured) continue;
      const step = Math.floor(teamTotal(team) / 500) * 500;
      const last = roster.teamMilestones[team.id];
      if (last === undefined || step < last) {
        roster.teamMilestones[team.id] = step;
        saveRoster();
        continue;
      }
      if (step > last) {
        roster.teamMilestones[team.id] = step;
        saveRoster();
        broadcastTeam(`<col=ef7f10>${team.name}, the #1 Group Ironman team, has reached ${step.toLocaleString("en-GB")} total level!</col>`);
        log("gim_team_milestone", { team: team.name, total: step });
      }
    }
  }

  /**
   * Server custom (kofi, 2026-11-25 23:36-23:45): an always-live team's members (Tick Perfect) decide now and then to go
   * into the Living World: to boss, quest, gather for the team, or a farming run (their farming is only done there). It
   * starts with that job and stays in the Living World loop for a stint (45-150 min), then is free to come back live; no
   * breaks, so it's always logged in, live or in the Living World. A teammate starting a group boss there can pull live
   * members in (Bossing.Living.js: profile.lwJoin).
   */
  const TRIP_AFTER_MS = 25 * 60000;
  const FARM_EVERY_MS = 85 * 60000;
  function goTrip(record, intent, join, nowMs) {
    const profile = record.profile;
    profile.loggedOutAt = nowMs;
    profile.restUntil = nowMs;
    profile.sessionUntil = 0;
    if (join) record.lwJoin = join;
    else record.lwTrip = intent;
    delete profile.lwJoin;
    const what = join ? `to join the team: ${join.label ?? "a group boss"}`
      : { boss: "to boss", quest: "to quest", gather: "to gather resources for the team", farm: "for a farming run" }[intent] ?? "";
    addLog(profile, `Went into the Living World ${what}`);
    log("gim_lw_trip", { bot: profile.name, intent: join ? "group" : intent });
    logOut(record);
  }
  function teamTrips(nowMs) {
    for (const team of gimTeams) {
      if (team.persona) {
        for (const slot of teamSlotsOf().get(team.id) ?? []) {
          const member = roster.gims[slot];
          if (member && member.persona !== team.persona) {
            member.persona = team.persona;
            addLog(member, `Personality: ${personas[team.persona]?.label ?? team.persona}`);
          }
        }
      }
      if (team.boost?.kit) grantTeamKit(team);
      if (!team.alwaysLive) continue;
      const profiles = (teamSlotsOf().get(team.id) ?? []).map((slot) => roster.gims[slot]).filter(Boolean);
      const away = profiles.filter((profile) => !isOnline(profile) && onTrip(profile, nowMs)).length;
      const state = teamState(team.id);
      for (const profile of profiles) {
        const record = records.get(profile.name.toLowerCase());
        if (!record?.player?.isRegistered?.() || record.test) continue;
        const fight = record.player.getCombat?.();
        if (fight?.getAttacker?.() || fight?.getTarget?.()) continue;
        if (profile.lwJoin) {
          if (nowMs - (Number(profile.lwJoin.at) || 0) < 10 * 60000) {
            goTrip(record, null, profile.lwJoin.doing, nowMs);
            saveRoster();
            return;
          }
          delete profile.lwJoin;
        }
        if (nowMs - (record.loggedInAt ?? nowMs) < TRIP_AFTER_MS || nowMs < (record.nextTripCheck ?? 0)) continue;
        if (String(record.doing?.group ?? "").includes("quest")) continue;
        record.nextTripCheck = nowMs + 2 * 60000;
        let intent = null;
        const farming = Number(record.player.getSkillManager?.()?.getMaxLevel?.(Skill.FARMING) ?? 1) || 1;
        if (farming >= 32 && nowMs - (state.lastFarmAt ?? 0) >= FARM_EVERY_MS && away < 3) intent = "farm";
        else if (away < 2 && Math.random() < 0.07) {
          const cb = Number(combatLevel(record.player)) || 3;
          const options = [["boss", cb >= 60 ? 4 : 0], ["quest", 3], ["gather", 2]];
          let roll = Math.random() * options.reduce((sum, [, weight]) => sum + weight, 0);
          intent = (options.find(([, weight]) => (roll -= weight) < 0) ?? options[1])[0];
        }
        if (!intent) continue;
        if (intent === "farm") state.lastFarmAt = nowMs;
        goTrip(record, intent, null, nowMs);
        saveRoster();
        return; // one a tick
      }
    }
  }

  /** A live GIM team's session is up: the whole team logs out for a break (not mid-fight), another team swaps in. */
  function rotateTeams(nowMs) {
    const { slots, live, ready } = teamsNow(nowMs);
    for (const id of live) {
      const state = teamState(id);
      state.lastLive = nowMs;
      if (alwaysLiveTeam(id)) continue; // no team breaks (Kofi, 2026-11-25 23:30)
      if (!state.sessionUntil || state.sessionUntil < (state.sessionFrom ?? 0)) {
        state.sessionFrom = nowMs;
        state.sessionUntil = nowMs + rand(population.session[0], population.session[1]) * 60000;
        continue;
      }
      if (nowMs < state.sessionUntil) continue;
      // Keep gimTeamsLive teams in (an always-live team doesn't count): with no team ready to take its place, it plays on a while.
      if (live.filter((other) => !alwaysLiveTeam(other)).length <= teamsLiveWanted() - gimTeams.filter((team) => team.alwaysLive).length && !ready.length) {
        state.sessionUntil = nowMs + 10 * 60000;
        continue;
      }
      const members = (slots.get(id) ?? []).map((slot) => roster.gims[slot]).filter(Boolean)
        .map((profile) => records.get(profile.name.toLowerCase())).filter((record) => record?.player?.isRegistered?.());
      if (members.some((record) => {
        const combat = record.player.getCombat?.();
        return combat?.getAttacker?.() || combat?.getTarget?.();
      })) continue;
      const restUntil = nowMs + rand(population.rest[0], population.rest[1]) * 60000;
      state.restUntil = restUntil;
      state.sessionUntil = 0;
      for (const record of members) {
        record.profile.loggedOutAt = nowMs;
        record.profile.restUntil = restUntil;
        record.profile.sessionUntil = 0;
        addLog(record.profile, `Team break: logged out with the team (back in about ${Math.round((restUntil - nowMs) / 60000)} min)`);
        logOut(record);
      }
      log("gim_team_break", { team: id, members: members.length, minutes: Math.round((restUntil - nowMs) / 60000) });
      saveRoster();
      return; // one team a tick
    }
  }

  let looter = null; // set once the hub exists (createLooter below)
  let clues = null; // clue scrolls are completed on the spot (Clues.PlayerBots.js)
  const retryAt = new Map(); // roster index -> when a blocked login is tried again
  let lastSnapshotAt = Date.now();
  // Server custom (kofi, 2026-11-25): protection prayers in fights (CombatPrayers.PlayerBots.js).
  let combatPrayers = null;
  try {
    combatPrayers = require("./CombatPrayers.PlayerBots").createCombatPrayers({ api, core });
  } catch (error) {
    log("progressive_combat_prayers_failed", { error: String(error?.message ?? error) });
  }

  /**
   * Kofi, 2026-11-25: "if a bot needs to do a big sale, upgrade or shopping trip at g.e have them be swapped with a bot
   * to the live world". With the normal cap full and a background bot wanting the GE (living/World.Living.js
   * wantsLive), the live normal bot that has played longest (20 min at least, not fighting) starts its break now; the
   * wanting bot takes its place (it goes first in rotationOrder). One swap every 30 s.
   */
  let nextGeSwapAt = 0;
  // What the Living World can carry on for a bot swapped out (Kofi: "make sure they are already doing something and can
  // continue in the living world"): a skill being trained, not a GE trip, quest, walk, bank trip or nothing.
  const CONTINUES = new Set(["melee", "ranged", "slayer", "woodcutting", "mining", "fishing", "thieving", "agility", "runecrafting",
    "crafting", "fletching", "smithing", "cooking", "firemaking", "prayer", "farming", "herblore", "hunter"]);
  const onGeTrip = (record) => /\b(ge|grand.?exchange|shop|shopping|sell|buy|bank)\b/i.test(`${record.doing?.group ?? ""} ${record.doing?.activityId ?? ""} ${record.questStep ?? ""}`);
  function geSwap(nowMs, normalOnline) {
    if (!livingWorld || normalOnline < target || nowMs < nextGeSwapAt) return;
    nextGeSwapAt = nowMs + 30000;
    const wanting = roster.bots.find((profile) => profile && livingWorld.wantsLive(profile) && livingWorld.inBackground(profile, nowMs));
    if (!wanting) return;
    let longest = null;
    for (const record of records.values()) {
      if (!isNormalRecord(record) || record.test || record.self || !record.player?.isRegistered?.()) continue;
      if (!CONTINUES.has(record.doing?.group) || onGeTrip(record) || record.questStep) continue;
      const from = record.profile.sessionFrom ?? nowMs;
      if (nowMs - from < 20 * 60000) continue;
      const combat = record.player.getCombat?.();
      if (combat?.getAttacker?.() || combat?.getTarget?.()) continue;
      if (!longest || from < (longest.profile.sessionFrom ?? nowMs)) longest = record;
    }
    if (!longest) return;
    // Straight into the Living World, carrying on what it was doing (no break): its capture starts that job there.
    const profile = longest.profile;
    const group = longest.doing.group;
    profile.loggedOutAt = nowMs;
    profile.restUntil = 0;
    profile.sessionUntil = 0;
    longest.lwContinue = group;
    addLog(profile, `Swapped into the Living World (carries on ${group}): ${wanting.displayName ?? wanting.name} needs the GE`);
    log("living_world_ge_swap", { out: profile.name, carriesOn: group, in: wanting.name, why: livingWorld.wantsLive(wanting) });
    logOut(longest);
    saveRoster();
  }

  // --- Server custom (kofi, 2026-11-27, Fable watchdog): near mode (living.near). Kofi: "incorporating all of the living
  // world bots into the live world ... only when im within 30-40 tiles of where they are standing", "remove them always
  // being there 24/7". With living.near.enabled no bot is kept online by a count: a background bot whose job has a place
  // (World.Living.js placeOf: skilling jobs) logs in at that place when a real player comes within `tiles` of it, carries
  // the job on through Auto-skill, and goes back to the background `leaveSeconds` after the last player has gone
  // `tiles + 16` away. At most `max` at once. Zezima stays on; GE visitors still come in on their own slots. ---
  const nearCfg = () => config.living?.near ?? {};
  const nearOn = () => nearCfg().enabled === true && !!livingWorld?.placeOf;
  let nextNearAt = 0;
  let nextNearSeenAt = 0;
  // Real routes for bots walking between jobs on paper (kofi, 2026-11-27 17:34: "can the path on paper not be the
  // auto-skill pathing?"): when such a walk's straight line passes within 100 tiles of a player, Auto-skill's route
  // planner is asked once for the way on foot (autoskill:paper-route, read only), and the bot's place then moves along
  // that route. One search at a time, one asked for per scan at most; a walk with no way found keeps its straight line.
  let paperBusy = false;
  const paperRoutes = { asked: 0, found: 0, none: 0 };
  const nearLine = (point, from, to, range) => {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const span = dx * dx + dy * dy;
    const part = span ? Math.max(0, Math.min(1, ((point[0] - from[0]) * dx + (point[1] - from[1]) * dy) / span)) : 0;
    return Math.max(Math.abs(from[0] + dx * part - point[0]), Math.abs(from[1] + dy * part - point[1])) <= range;
  };
  function planWalk(profile, walk, viewer) {
    const request = { player: viewer, from: { x: walk.from[0], y: walk.from[1], z: 0 }, to: { x: walk.to[0], y: walk.to[1], z: walk.to[2] ?? 0 },
      options: { reach: 4, budget: 120000, every: 6 }, promise: null };
    try {
      api.emitCustomEvent?.("autoskill:paper-route", request);
    } catch {
      request.promise = null;
    }
    if (typeof request.promise?.then !== "function") return false; // the planner isn't there yet: asked again at a later scan
    paperBusy = true;
    paperRoutes.asked++;
    const startedAt = Date.now();
    request.promise.then((tiles) => {
      const found = Array.isArray(tiles) && tiles.length > 1;
      livingWorld?.setWalkRoute?.(walk.doing, found ? tiles : null);
      if (found) paperRoutes.found++;
      else paperRoutes.none++;
      log("living_near_route", { bot: profile.name, from: walk.from, to: [walk.to[0], walk.to[1]], points: found ? tiles.length : 0, ms: Date.now() - startedAt });
    }).catch((error) => {
      livingWorld?.setWalkRoute?.(walk.doing, null);
      paperRoutes.none++;
      log("living_near_route_failed", { bot: profile.name, error: String(error?.message ?? error) });
    }).finally(() => {
      paperBusy = false;
    });
    return true;
  }
  // Watchdog (2026-11-27 21:36): no background job is placed in the Wilderness or on other PvP land. Auto-skill's atlas
  // lists the rocks, trees, monsters and hunting grounds there too, but Auto-skill never offers them (wild.js,
  // wildernessSkilling false), so a bot could not train there live; the 21:33 roster had 21 skilling and fighting jobs
  // placed there (three mines at levels 7, 9 and 30, monsters at level 7, hunting grounds at levels 19 and 32).
  // Kofi, 2026-11-27 22:30 ("completely open the wilderness to all progress bots, even in the living world"): with
  // area.wildernessOpen (true since 25 Nov) nothing is shut, so background jobs are placed in the Wilderness again.
  // Setting area.wildernessOpen to false shuts it in the game and in the background alike.
  const nearShut = (x, y) => config.area?.wildernessOpen !== true && (inWildernessBox(x, y) || f2p?.pvp?.(x, y) === true);
  // Auto-skill's atlas, every kind's places (autoskill:atlas-index), read once it is built.
  let atlasIndex = null;
  const atlasEntries = (prefixes) => {
    if (!atlasIndex) {
      const request = { index: null };
      api.emitCustomEvent?.("autoskill:atlas-index", request);
      if (!Array.isArray(request.index) || !request.index.length) return null;
      let wildOut = 0;
      for (const entry of request.index) {
        const kept = (entry.places ?? []).filter((place) => !nearShut(place[0], place[1]));
        wildOut += (entry.places?.length ?? 0) - kept.length;
        entry.places = kept;
      }
      atlasIndex = request.index.filter((entry) => entry.places.length);
      const count = (prefix) => atlasIndex.filter((entry) => entry.key.startsWith(prefix)).length;
      log("living_near_atlas", { kinds: atlasIndex.length, wildOut, chop: count("chop:"), mine: count("mine:"), fish: count("fish:"), fight: count("fight:"), run: count("run:"),
        steal: count("steal:"), pick: count("pick:") });
    }
    return atlasIndex.filter((entry) => prefixes.some((prefix) => entry.key.startsWith(prefix)));
  };
  const nearBootAt = Date.now();
  // What placeOf needs to give a job its place: Auto-skill's atlas, and the sea (read 90 s or more after start).
  const placeOptions = (nowMs = Date.now()) => (nowMs - nearBootAt > 90000 && liveSailing?.seaSpots ? { atlas: atlasEntries, shut: nearShut, sea: (level, kind) => (kind === "voyage" ? liveSailing.voyageLegs?.(level) : kind === "charting" ? liveSailing.chartSpots?.(level) : null) ?? liveSailing.seaSpots(level) } : { atlas: atlasEntries, shut: nearShut });
  let placerSet = false;
  function nearTick(nowMs) {
    if (nowMs < nextNearAt) return;
    nextNearAt = nowMs + 3000;
    const tiles = Math.max(8, Math.floor(Number(nearCfg().tiles ?? 40)));
    const max = Math.max(0, Math.floor(Number(nearCfg().max ?? 60)));
    const leaveMs = Math.max(10, Number(nearCfg().leaveSeconds ?? 45)) * 1000;
    const humans = [];
    const viewers = [];
    core.World.getPlayers().forEach((reader) => {
      if (!reader || reader.isPlayerBot?.() === true || !reader.isRegistered?.()) return;
      const at = reader.getLocation?.();
      if (!at) return;
      // Watchdog (2026-11-27 22:20): a player on a boat stands on its deck, far off the map (Kofi at 8224,1625 from
      // 22:14); at sea they are where the boat is. Until now near mode measured from the deck's tile, so no sailing bot
      // could ever come in beside a sailing player: the reason nothing at sea had been seen since 16:47.
      let here = [at.getX(), at.getY()];
      try { here = liveSailing?.seaTileOf?.(reader) ?? here; } catch { /* ashore */ }
      humans.push(here);
      viewers.push({ player: reader, at: here });
    });
    const within = (x, y, range) => humans.some(([hx, hy]) => Math.abs(hx - x) <= range && Math.abs(hy - y) <= range);
    // A player by the Edgeville ditch: the Living World sends PKers of about their level there (Pking.Living.js), and
    // at least half of those that come in are close to that level (kofi, 28 Nov 20:46).
    let pkViewer = null;
    for (const viewer of viewers) {
      if (viewer.at[0] >= 3040 && viewer.at[0] <= 3150 && viewer.at[1] >= 3495 && viewer.at[1] <= 3580) {
        pkViewer = Number(viewer.player.getSkillManager?.()?.getCombatLevel?.()) || 126;
        break;
      }
    }
    if (pkViewer !== null) { try { api.emitCustomEvent?.("living:pk-viewer", { combat: pkViewer }); } catch { /* next pass */ } }
    let live = 0;
    let out = 0;
    // Kofi, 2026-11-27 17:05 ("bots are firemaking on eachothers spot"): at most `perSite` bots come in for one place, and
    // each comes in on its own free tile up to 6 tiles from it, not all on the place's one tile.
    const perSite = Math.max(1, Math.floor(Number(nearCfg().perSite ?? 5)));
    // Kofi, 2026-11-27 21:17 ("yeah sure add the 15 bank standers too"): a bank (or the Grand Exchange) takes more.
    const perBank = Math.max(perSite, Math.floor(Number(nearCfg().perBank ?? 15)));
    const atSite = new Map();
    const gamblersIn = new Map(); // game -> bots in the game on their way to that host's bet (living/Gambling.Living.js)
    const taken = new Set();
    // Watchdog (2026-11-28 00:55): `taken` only knew the tiles given out at this scan, and a bank looks 1 tile around
    // its booth, so past about 8 bots the next ones all came in on the booth's own tile (most visible at the Grand
    // Exchange). Now the tiles of bots already in the game count as taken.
    // Kofi, 2026-11-28 00:57: "its okay for them to stack on each other, but i do want them to full ring too". So the
    // ring around the place is filled first, every free tile of it, and only then do bots share a tile of the ring.
    const freeTile = (at, outside = false, near = 6) => {
      const z = at[2] ?? 0;
      const open = (x, y) => {
        try { return core.RegionManager?.blocked?.(new Location(x, y, z), null) !== true; } catch { return true; }
      };
      const ring = [];
      const reach = outside ? 11 : near;
      for (let x = at[0] - reach; x <= at[0] + reach; x++) {
        for (let y = at[1] - reach; y <= at[1] + reach; y++) {
          // `outside` (a firemaking bot at a bank): 8 to 11 tiles off, out of the building; else up to `near` tiles.
          if (outside && Math.max(Math.abs(x - at[0]), Math.abs(y - at[1])) < 8) continue;
          if (open(x, y)) ring.push([x, y]);
        }
      }
      if (!ring.length) return at;
      const free = ring.filter(([x, y]) => !taken.has(`${x},${y}`));
      const from = free.length ? free : ring;
      const [x, y] = from[Math.floor(Math.random() * from.length)];
      taken.add(`${x},${y}`);
      return [x, y, z];
    };
    for (const record of records.values()) {
      if (record.test || record.self || record.geVisit || !record.player?.isRegistered?.()) continue;
      if (record.near?.site) atSite.set(record.near.site, (atSite.get(record.near.site) ?? 0) + 1);
      if (record.nearGamble && nowMs - record.nearGamble.at < 5 * 60000) gamblersIn.set(record.nearGamble.game, (gamblersIn.get(record.nearGamble.game) ?? 0) + 1);
      if (record.profile?.special === "zezima") continue;
      const at = record.player.getLocation();
      taken.add(`${at.getX()},${at.getY()}`);
      // (A bot on its boat is on a deck far off the map too: it is where its boat is.)
      let seaAt = null;
      try { seaAt = liveSailing?.seaTileOf?.(record.player) ?? null; } catch { seaAt = null; }
      const close = seaAt ? within(seaAt[0], seaAt[1], tiles + 16) : within(at.getX(), at.getY(), tiles + 16);
      if (!record.near) record.near = { since: nowMs, farSince: 0, old: true }; // was online before near mode: treated the same
      if (close) {
        record.near.farSince = 0;
        live++;
        continue;
      }
      if (!record.near.farSince) record.near.farSince = record.near.old ? nowMs - leaveMs : nowMs;
      const combat = record.player.getCombat?.();
      if (nowMs - record.near.farSince < leaveMs || out >= 10 || combat?.getAttacker?.() || combat?.getTarget?.() || record.questStep) {
        live++;
        continue;
      }
      const profile = record.profile;
      profile.loggedOutAt = nowMs;
      profile.restUntil = 0;
      profile.sessionUntil = 0;
      profile.nearOutAt = nowMs;
      if (CONTINUES.has(record.doing?.group)) record.lwContinue = record.doing.group;
      logOut(record);
      out++;
    }
    let came = 0;
    let routeAsked = false;
    const seen = { inRange: 0, full: 0, notBackground: 0, justLeft: 0, waiting: 0, noPlace: 0 };
    if (humans.length && live < max) {
      const lists = [[roster.bots, (slot) => slot], [roster.irons, (slot) => `iron:${slot}`], [roster.gims, (slot) => `gim:${slot}`]];
      scan: for (const [list, indexOf] of lists) {
        for (let slot = 0; slot < list.length; slot++) {
          const profile = list[slot];
          if (!profile?.lw?.doing) continue;
          if (nowMs - (profile.nearOutAt ?? 0) < 120000) { seen.justLeft++; continue; }
          // Sailing jobs are out at sea (a raised wreck); the sea is read 90 s or more after start.
          const at = livingWorld.placeOf(profile, placeOptions(nowMs));
          if (!at) { seen.noPlace++; continue; }
          // A walk whose line passes within 100 tiles of a player gets its real route (once; one search at a time).
          if (!paperBusy && !routeAsked) {
            const walk = livingWorld.walkOf?.(profile);
            if (walk && !walk.routed) {
              const viewer = viewers.find((each) => nearLine(each.at, walk.from, walk.to, 100));
              if (viewer) {
                routeAsked = true;
                planWalk(profile, walk, viewer.player);
              }
            }
          }
          if (!within(at[0], at[1], tiles)) continue;
          seen.inRange++;
          // A bot walking to its job is at a point on its way (no place cap there); once in, it walks on to work.
          const walking = !!profile.lw.doing.at && (at[0] !== profile.lw.doing.at[0] || at[1] !== profile.lw.doing.at[1]) && !profile.lw.doing.sea;
          const siteKey = `${at[0]},${at[1]}`;
          const capHere = !walking && livingWorld.siteKindOf?.(at) === "bank" ? perBank : perSite;
          // A bot gambling in the background comes in to bet at its host in front of the player (kofi, 23:24: "if he
          // is then have it all translate out to the live world"): two at most on their way to one host at a time.
          const gambleFor = profile.lw.doing.kind === "gamble" ? String(profile.lw.doing.key) : null;
          if (gambleFor ? (gamblersIn.get(gambleFor) ?? 0) >= 2 : !profile.lw.doing.voy && profile.lw.doing.kind !== "pk" && (atSite.get(siteKey) ?? 0) >= capHere) { seen.full++; continue; }
          if (!livingWorld.inBackground(profile, nowMs) || records.get(profile.name.toLowerCase())?.player?.isRegistered?.()) { seen.notBackground++; continue; }
          const index = indexOf(slot);
          if ((retryAt.get(`near:${index}`) ?? 0) > nowMs) { seen.waiting++; continue; }
          // PKers in the game: living.pk.live.max of them at once.
          const pkTrip = profile.lw.doing.kind === "pk" && profile.lw.doing.live ? profile.lw.doing : null;
          if (pkTrip && livePking && pkViewer !== null && !livePking.wants(Number(profile.combat) || 3, pkViewer, Math.max(0, Number(config.living?.pk?.live?.max ?? 30)))) { seen.waiting++; continue; }
          if (profile.lw.doing.kind === "pk" && (!pkTrip || !livePking || livePking.count() >= Math.max(0, Number(config.living?.pk?.live?.max ?? 30)))) { seen.full++; continue; }
          // At sea it logs in at the landing every trip starts from and is on its boat beside the wreck moments later.
          const atSea = profile.lw.doing.sea === true;
          // On a planned route the bot comes in on the route's own tile (a tile the planner walked); else a free tile near.
          const onRoute = walking && Array.isArray(profile.lw.doing.walk?.route) && !taken.has(`${at[0]},${at[1]}`);
          if (onRoute) taken.add(`${at[0]},${at[1]}`);
          // Kofi, 2026-11-27 18:33 ("this guy is just standing there thieving nothing": a crafting bot working on the road
          // outside the Varrock west bank): where a bot comes in depends on its place. A bank-standing job comes in inside
          // the bank by the booths (1 tile from its spot); a job at a station (range, furnace, anvil, wheel, altar, patch)
          // within 3 tiles of it; anything else (trees, rocks, fishing spots, monsters) within 6. A job that lights fires
          // (firemaking, cooking on its own fire) at a bank still comes in 8 to 11 tiles off, out in the street.
          const siteKind = walking ? null : livingWorld.siteKindOf?.(at) ?? null;
          const lightsFires = profile.lw.doing.trains === "firemaking" || /outside/i.test(String(profile.lw.doing.key ?? ""));
          const land = atSea ? liveSailing?.landing?.() : onRoute ? at
            : freeTile(at, !walking && lightsFires && siteKind === "bank", siteKind === "bank" ? 1 : siteKind === "site" ? 3 : 6);
          if (!land) continue;
          pendingNear = { key: profile.name.toLowerCase(), tile: new Location(land[0], land[1], land[2] ?? 0), group: livingWorld.groupOf(profile),
            site: gambleFor ? null : siteKey, bank: siteKind === "bank", gamble: gambleFor,
            pk: pkTrip ? { set: pkTrip.set, worn: pkTrip.worn, bag: pkTrip.bag, hotspot: pkTrip.live.hotspot, area: pkTrip.live.area, skill: Number(profile.pk?.skill) || 50,
              combat: Number(profile.combat) || 3, close: pkViewer !== null && Math.abs((Number(profile.combat) || 3) - pkViewer) <= 6 } : null,
            stand: siteKind === "bank" && !lightsFires && Math.random() < Math.max(0, Math.min(1, Number(nearCfg().bankStand?.chance ?? 0.33))),
            sea: atSea ? { x: at[0], y: at[1], kind: profile.lw.doing.seaKind ?? "wreck", to: profile.lw.doing.voyTo ?? null, from: profile.lw.doing.voyFrom ?? null, what: profile.lw.doing.voyWhat ?? null } : null };
          // The job it has now is kept on its profile: it goes back to it, at the same place, when it leaves the game
          // or the server restarts (World.Living.js resumeJob). Kofi, 22:35: "g.e feels empty now".
          const had = profile.lw.doing;
          const resume = had?.kind === "work" && !atSea && Array.isArray(had.at)
            ? { kind: "work", key: had.key, trains: had.trains, label: had.label, left: had.left, at: [had.at[0], had.at[1], had.at[2] ?? 0] } : null;
          let result = "failed";
          try {
            result = spawn(index);
            if (result === "spawned" && resume) profile.lwResume = resume;
          } catch (error) {
            log("living_near_spawn_failed", { bot: profile.name, error: String(error?.message ?? error) });
          } finally {
            pendingNear = null;
          }
          if (result !== "spawned") {
            retryAt.set(`near:${index}`, nowMs + 60000);
            continue;
          }
          if (!gambleFor) addLog(profile, walking ? "Came in from the Living World on its way to its next job (a player is near)" : "Came in from the Living World (a player is near)");
          if (walking) seen.walking = (seen.walking ?? 0) + 1;
          if (gambleFor) gamblersIn.set(gambleFor, (gamblersIn.get(gambleFor) ?? 0) + 1);
          else atSite.set(siteKey, (atSite.get(siteKey) ?? 0) + 1);
          came++;
          // `perScan` in the near settings: how many come in at one scan. 4 again since 22:40 (kofi: "im happy with the
          // 1.4 second tick, g.e feels empty now"); it was 2 for ten minutes. With Kofi at the Grand Exchange
          // at 22:20, 45 bots came in within 40 s and the bots' task ran 200 to 500 ms on 17 ticks (the game's worst
          // tick 1.4 s); each login also writes the bot's background progress to its account.
          if (live + came >= max || came >= Math.max(1, Math.floor(Number(nearCfg().perScan ?? 4)))) break scan;
        }
      }
    }
    // What the scan saw, twice a minute while a player is on (for testing near mode).
    if (humans.length && nowMs >= nextNearSeenAt) {
      nextNearSeenAt = nowMs + 30000;
      log("living_near_seen", { players: humans.slice(0, 3).map(([x, y]) => `${x},${y}`), live, max, ...seen, routes: { ...paperRoutes } });
    }
    if (came || out) {
      log("living_near", { players: humans.length, live: live + came, max, in: came, out });
      saveRoster();
    }
  }

  function tick() {
    const nowMs = Date.now();
    living?.tick(nowMs);
    try {
      if (!placerSet && nearOn() && livingWorld?.setPlacer) {
        livingWorld.setPlacer(placeOptions);
        placerSet = true;
      }
      if (running && nearOn()) nearTick(nowMs);
    } catch (error) {
      log("living_near_failed", { error: String(error?.stack ?? error) });
    }
    // Server custom (kofi, 2026-11-25): background bots work (Living World); GIM teams take their breaks as teams.
    try {
      livingWorld?.step(nowMs);
    } catch (error) {
      log("living_world_step_failed", { error: String(error?.stack ?? error) });
    }
    try {
      if (running) seedBackground(nowMs);
    } catch (error) {
      log("living_world_seed_failed", { error: String(error?.stack ?? error) });
    }
    try {
      if (running && !nearOn()) {
        rotateTeams(nowMs);
        teamTrips(nowMs);
      }
    } catch (error) {
      log("living_world_teams_failed", { error: String(error?.stack ?? error) });
    }
    try {
      teamMilestones(nowMs);
    } catch (error) {
      log("gim_team_milestone_failed", { error: String(error?.stack ?? error) });
    }
    // Keep `target` bots online, one login per spawnEverySeconds.
    if (running && nowMs >= nextSpawnAt) {
      // Online now: the always-on ones (Zezima, ironmen) and the normal bots, counted apart.
      let normalOnline = 0;
      let alwaysMissing = false;
      for (const record of records.values()) {
        if (record.test || record.self || !record.player?.isRegistered?.()) continue;
        if (isNormalRecord(record) && !record.geVisit) normalOnline++; // GE visitors have their own slots
      }
      // Server custom (kofi, 2026-11-25): only living.alwaysCap of them (Zezima, gimTeamsLive whole teams, ironmen).
      // Near mode (living.near): nobody is kept online by a count, only Zezima; the rest come in beside players (nearTick).
      // (Not Zezima while he is in a boss's lair in the Living World: zezimaBossTick brings him back.)
      const always = (nearOn() ? (zezimaOn ? [ZEZIMA_SLOT] : []) : alwaysWanted(nowMs)).filter((index) => index !== ZEZIMA_SLOT || !zezInside());
      const wantNormal = nearOn() ? 0 : target;
      for (const index of always) {
        const profile = alwaysProfile(index);
        if (!profile || !records.get(profile.name.toLowerCase())?.player?.isRegistered?.()) alwaysMissing = true;
      }
      try {
        if (GE_VISITORS > 0) geVisitors(nowMs);
        else geSwap(nowMs, normalOnline);
      } catch (error) {
        log("living_world_ge_swap_failed", { error: String(error?.message ?? error) });
      }
      if (alwaysMissing || normalOnline < wantNormal) {
        // Zezima and the ironmen first (always on), then the normal bot that has waited longest.
        const slots = [...always, ...(normalOnline < wantNormal ? rotationOrder(nowMs) : [])];
        for (const index of slots) {
          const profile = index === ZEZIMA_SLOT ? roster.zezima
            : typeof index === "string" ? alwaysProfile(index) : roster.bots[index];
          // A Hardcore that died is being wiped: it logs in again once that is done.
          if (profile?.resetting) continue;
          const record = profile ? records.get(profile.name.toLowerCase()) : null;
          if (record?.player?.isRegistered?.()) continue;
          if (record && nowMs - record.offlineSince < RESPAWN_DELAY_MS) continue;
          // A name that can't log in right now (someone online has it) waits; the rest carry on.
          if ((retryAt.get(index) ?? 0) > nowMs) continue;
          const result = spawn(index);
          if (result === "retry" || result === "failed") {
            retryAt.set(index, nowMs + RESPAWN_DELAY_MS * 4);
            if (record) record.offlineSince = nowMs;
            continue;
          }
          if (result === "spawned") break; // one login per spawnEverySeconds
        }
        nextSpawnAt = nowMs + Math.max(0.2, Number(config.spawnEverySeconds ?? 2)) * 1000;
      }
    }
    for (const record of records.values()) {
      if (!record.player?.isRegistered?.()) {
        if (!record.offlineSince) record.offlineSince = nowMs;
        continue;
      }
      record.offlineSince = 0;
      try {
        combatPrayers?.update(record.player, nowMs);
      } catch {
        // prayers are a help, not a must
      }
      try {
        keepBuildStyle(record, nowMs);
      } catch {
        // the XP block still holds the caps
      }
      try {
        // Server custom (kofi, 2026-11-26): a few seconds after login one of its pets comes out (a random one each time).
        if (!record.petChecked && nowMs - (record.loggedInAt ?? nowMs) > 6000) {
          record.petChecked = true;
          livingWorld?.petOut?.(record);
        }
        if (record.geVisit && geVisitTick(record, nowMs)) continue;
        rotate(record, nowMs);
        if (!record.player?.isRegistered?.()) continue;
      } catch (error) {
        log("progressive_rotate_failed", { bot: record.profile.name, error: String(error?.message ?? error) });
      }
      try {
        maybeSwitch(record, nowMs);
      } catch (error) {
        log("progressive_switch_failed", { bot: record.profile.name, error: String(error?.stack ?? error) });
        record.sessionEndsAt = nowMs + SWITCH_RETRY_MS;
      }
      try {
        looter?.tick(record, nowMs);
      } catch (error) {
        log("progressive_loot_failed", { bot: record.profile.name, error: String(error?.stack ?? error) });
      }
      try {
        clues?.tick(record, nowMs);
      } catch (error) {
        log("progressive_clue_tick_failed", { bot: record.profile.name, error: String(error?.stack ?? error) });
      }
      try {
        slayer?.tick?.(record, nowMs, runtime.entriesByUsername?.get?.(record.profile.name)?.brain ?? null);
      } catch (error) {
        log("progressive_slayer_tick_failed", { bot: record.profile.name, error: String(error?.stack ?? error) });
      }
      try {
        watchdog.check(record, nowMs);
      } catch (error) {
        log("progressive_watchdog_failed", { bot: record.profile.name, error: String(error?.stack ?? error) });
      }
    }
    // Server custom (kofi, 2026-11-23): a ground-floor task (trees, rocks, spots, monsters) for a bot left upstairs
    // on the surface (Lumbridge castle after the bank or a quest): down the stairs first. They stood up there
    // searching that floor until the watchdog moved them.
    for (const record of records.values()) {
      const player = record.player;
      if (!player?.isRegistered?.() || !GROUND_GROUPS.has(record.doing?.group)) continue;
      // Watchdog (2026-11-28 00:55): a bot getting or swapping a Slayer task is where its master is, and Duradel is
      // upstairs (2869,2982,1). This fix walked Zezima down every 12 s while he waited to talk, so the wait started
      // again each time and he never got the task (1,365 times on 27 Nov). The Slayer step looks after floors itself.
      if (/^Slayer: (getting a task from|swapping the task at) /.test(String(record.questStep ?? ""))) continue;
      const loc = player.getLocation();
      if (loc.getZ() === 0 || loc.getY() > 6400 || player.getPrivateArea?.()) continue;
      if (nowMs - (record.downstairsAt ?? 0) < DOWNSTAIRS_EVERY_MS) continue;
      // Server custom (kofi, 2026-11-23): Auto-skill takes it where its job is, upstairs too (the Slayer Tower).
      const autoskill = { player, action: "query" };
      api.emitCustomEvent?.("autoskill:managed-work", autoskill);
      if (autoskill.running === true) continue;
      if (peekBotMovement(player) || player.getMovementQueue?.()?.size?.() > 0) continue;
      record.downstairsAt = nowMs;
      try {
        requestBotMovement(player, loc.getX(), loc.getY(), { state: null, nowMs, z: 0, reason: "progressive_downstairs", basicPather: true });
        log("progressive_downstairs", { bot: record.profile.name, group: record.doing.group, at: `${loc.getX()},${loc.getY()},${loc.getZ()}` });
      } catch (error) {
        log("progressive_downstairs_failed", { bot: record.profile.name, error: String(error?.message ?? error) });
      }
    }
    // Kofi, 2026-11-27 22:26: Zezima's boss trips (the walk there, in, and back out).
    try {
      zezimaBossTick(nowMs);
    } catch (error) {
      log("zezima_boss_trip_failed", { error: String(error?.stack ?? error) });
    }
    // Kofi, 2026-11-27 22:59: each gambling host's timer picks a bot standing at the Grand Exchange (Gambling.PlayerBots.js).
    try {
      gambling?.tick(nowMs, records.values(), gambleHooks);
    } catch (error) {
      log("progressive_gamble_tick_failed", { error: String(error?.stack ?? error) });
    }
    // Members boost (once): picked bots are raised to 200 total as soon as they are online.
    try {
      pickBoosted();
      for (const record of records.values()) {
        if (record.player?.isRegistered?.() && record.profile?.boost200 === true) boostTo200(record);
      }
    } catch (error) {
      log("progressive_boost_failed", { error: String(error?.stack ?? error) });
    }
    // Doors and gates next to a bot (NearDoors): ordinary ones opened, quest doors passed when it heads through.
    if (nearDoors) {
      const online = [];
      for (const record of records.values()) if (record.player?.isRegistered?.()) online.push(record.player);
      nearDoors.tick(online, nowMs);
    }
    if (nowMs - lastSnapshotAt >= SNAPSHOT_MS) {
      lastSnapshotAt = nowMs;
      for (const record of records.values()) snapshot(record);
      saveRoster();
    }
  }

  function start() {
    if (running) return;
    running = true;
    log("progressive_started", { target, f2pOnly: !!f2p });
  }

  const TaskBase = core.Task;
  class ProgressiveTick extends TaskBase {
    constructor() {
      super(2, "progressive-bots", false);
    }
    execute() {
      try {
        tick();
      } catch (error) {
        log("progressive_tick_failed", { error: String(error?.stack ?? error) });
      }
    }
  }
  (api.getTaskManager?.() ?? core.TaskManager).submit(new ProgressiveTick());
  if (typeof api.onServerStartup === "function") {
    // startOnBoot false: nothing logs in until ::pbots on (the test bot, ::progbot, always works).
    // ::pbots off is remembered (roster.paused): they stay off through restarts until ::pbots on.
    if (config.startOnBoot !== false && roster.paused !== true) {
      api.onServerStartup(() => setTimeout(start, Math.max(0, Number(config.startDelaySeconds ?? 30)) * 1000));
    }
  }
  api.onServerShutdown?.(() => {
    for (const record of records.values()) snapshot(record);
    saveRoster(true);
  });

  // --- commands ---
  const minutes = (ms) => `${Math.max(0, Math.round(ms / 60000))}m`;
  function describe(record, nowMs) {
    const doing = record.doing;
    const what = doing ? `${doing.group}${doing.style ? "" : ` (${doing.activityId})`}` : "nothing";
    return `${what} ${minutes(nowMs - (doing?.since ?? nowMs))}, switch in ${minutes(record.sessionEndsAt - nowMs)}`;
  }
  function findRecord(name) {
    const lower = String(name ?? "").toLowerCase().replace(/_/g, " ");
    return records.get(lower)
      ?? [...records.values()].find((record) => record.profile.displayName?.toLowerCase() === lower)
      ?? [...records.values()].find((record) => record.profile.name.toLowerCase().startsWith(lower) || record.profile.displayName?.toLowerCase().startsWith(lower)) ?? null;
  }

  const command = config.command ?? "pbots";
  api.registerCommand?.(command, ({ player, parts }) => {
    const arg = String(parts?.[1] ?? "").toLowerCase();
    const nowMs = Date.now();
    if (arg === "on") {
      roster.paused = false;
      saveRoster(true);
      start();
      running = true;
      player.sendMessage(`Progressive bots on: ${target} wanted.`);
      return;
    }
    if (arg === "off") {
      running = false;
      for (const record of records.values()) if (!record.test && !record.self) logOut(record);
      roster.paused = true;
      saveRoster(true);
      player.sendMessage("Progressive bots logging out. They stay off, restarts too, until ::pbots on.");
      return;
    }
    if (arg === "problems") {
      const summary = watchdog.summary;
      const top = (table, n = 6) => Object.entries(table).sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, count]) => `${key} ${count}`).join(", ") || "-";
      player.sendMessage(`Problems since ${String(summary.since).slice(0, 16)}: ${summary.total}. Reasons: ${top(summary.byReason)}`);
      player.sendMessage(`Activities: ${top(summary.byActivity, 5)}. Fixes: ${top(summary.byRecovery)}`);
      const squares = Object.entries(summary.squares).sort((a, b) => b[1].count - a[1].count).slice(0, 5);
      if (squares.length) player.sendMessage(`Worst spots: ${squares.map(([tile, entry]) => `${tile} x${entry.count} (${top(entry.reasons, 2)})`).join("; ")}`);
      const look = Object.entries(summary.needsALook).slice(-5);
      if (look.length) player.sendMessage(`Needs a look: ${look.map(([name, entry]) => `${name} (${entry.reason} at ${entry.x},${entry.y})`).join(", ")}`);
      const count = Math.max(1, Math.min(15, Math.floor(Number(parts?.[2]) || 5)));
      for (const incident of summary.recent.slice(-count)) {
        player.sendMessage(`${incident.at.slice(11, 19)} ${incident.bot}: ${incident.reason} doing ${incident.activity ?? "?"} at ${incident.x},${incident.y},${incident.z} -> ${incident.recovery}`);
      }
      player.sendMessage("Full details: logs/progressive-bots-problems.log");
      return;
    }
    if (arg === "count") {
      const wanted = Math.max(0, Math.min(1000, Math.floor(Number(parts?.[2]))));
      if (!Number.isFinite(wanted)) {
        player.sendMessage(`Usage: ::${command} count <n> (now ${target})`);
        return;
      }
      target = wanted;
      roster.target = wanted;
      roster.paused = false;
      saveRoster(true);
      const sorted = [...records.values()].sort((a, b) => b.index - a.index);
      for (const record of sorted) if (record.index >= target && !record.geVisit) logOut(record); // GE visitors finish their visit
      start();
      player.sendMessage(`Progressive bots: now ${target} wanted (kept through restarts; ::pbots count ${config.count} for the file's number).`);
      return;
    }
    const online = [...records.values()].filter((record) => record.player?.isRegistered?.());
    const byGroup = {};
    for (const record of online) {
      const group = record.doing?.group ?? "starting";
      byGroup[group] = (byGroup[group] ?? 0) + 1;
    }
    player.sendMessage(`Progressive bots: ${online.length} online / ${target} wanted, ${roster.bots.length} accounts${running ? "" : " (off)"}.`);
    player.sendMessage(Object.entries(byGroup).map(([group, count]) => `${group} ${count}`).join(", ") || "nobody online yet");
    const top = online.sort((a, b) => (totalLevel(b.player) ?? 0) - (totalLevel(a.player) ?? 0)).slice(0, 5);
    for (const record of top) {
      player.sendMessage(`${record.profile.name} (${record.profile.persona}) cb ${combatLevel(record.player)} total ${totalLevel(record.player)}: ${describe(record, nowMs)}`);
    }
    player.sendMessage(`::${command} on|off|count <n>|problems [n], ::pbot <name> [next|do <group>|go|reset [home]]`);
  }, PlayerRights?.OWNER, "Progressive bots: status, on/off, count <n>");

  api.registerCommand?.("pbot", ({ player, parts }) => {
    const nowMs = Date.now();
    const record = findRecord(parts?.[1]);
    if (!record) {
      player.sendMessage("Usage: ::pbot <name> [next|do <group>|go|reset [home]]  (spaces as _)");
      return;
    }
    const bot = record.player;
    const action = String(parts?.[2] ?? "").toLowerCase();
    if (!bot?.isRegistered?.()) {
      player.sendMessage(`${record.profile.name} is offline.`);
      return;
    }
    if (action === "go") {
      player.moveTo?.(bot.getLocation().clone());
      return;
    }
    if (action === "reset") {
      const toHome = String(parts?.[3] ?? "").toLowerCase() === "home";
      const to = watchdog.manualReset(record, nowMs, toHome);
      player.sendMessage(`${record.profile.name}: moved to ${to.id ?? `${to.x},${to.y}`} and restarted (${describe(record, nowMs)}).`);
      return;
    }
    if (action === "next" || action === "do") {
      const group = action === "do" ? String(parts?.[3] ?? "").toLowerCase() : null;
      if (group && !groups[group]) {
        player.sendMessage(`Groups: ${Object.keys(groups).join(", ")}`);
        return;
      }
      const next = choose(record, nowMs, group);
      const brain = runtime.entriesByUsername?.get?.(record.profile.name)?.brain;
      if (next && brain) {
        brain.replaceRoot(next, nowMs);
        resetMovementState?.(bot);
      } else if (next) {
        attach(record, nowMs);
      }
      player.sendMessage(`${record.profile.name}: now ${describe(record, nowMs)}`);
      return;
    }
    const levels = levelsOf(bot);
    const shown = [...new Set(Object.values(groups).flatMap((group) => group.skills ?? []))]
      .map((skill) => `${skill.slice(0, 4)} ${levels[skill] ?? 1}`).join(", ");
    const at = bot.getLocation();
    player.sendMessage(`${record.profile.name} (${record.profile.persona}), cb ${combatLevel(bot)}, total ${totalLevel(bot)}, at ${at.getX()},${at.getY()}`);
    player.sendMessage(`Doing: ${describe(record, nowMs)}`);
    const cash = cashOf(bot);
    player.sendMessage(`Cash: ${formatCoins(cash.total)} (carried ${formatCoins(cash.carried)}, banked ${formatCoins(cash.banked)}), earned at the GE ${formatCoins(record.profile.cash?.earned ?? 0)}`);
    player.sendMessage(shown);
    if (record.lastScores) player.sendMessage(`Last choice: ${Object.entries(record.lastScores).map(([group, score]) => `${group} ${score}`).join(", ")}`);
    player.sendMessage(`Recent: ${(record.profile.history ?? []).slice(-8).join(" > ") || "-"}`);
  }, PlayerRights?.OWNER, "One progressive bot: ::pbot <name> [next|do <group>|go|reset [home]]");

  const stagesCache = combatStages();
  const hub = {
    liveSailing: () => liveSailing,
    api, core, config, runtime, registry, world, resetMovementState, records, groups, levelsById, f2p, log,
    choose, attach, prepareBot, giveStarterKit, stopEverything, describe, watchdog, problemListeners,
    levelsOf, combatLevel, totalLevel, cashOf, recordFor, addLog, combatStages: () => stagesCache,
    roster, saveRoster, snapshotRecord: snapshot, activityFor, questEngine, logListeners,
  };
  // Server custom (kofi, 2026-11-23): the Group Ironman teams (::gimwd) and their shared banks.
  hub.gimTeams = gimTeams;
  hub.alwaysLiveTeam = alwaysLiveTeam;
  // Kofi, 2026-11-27 23:24 (gambling "only ... in the living world if the player isnt around"): whether a player is
  // within near mode's reach of a tile. With near mode off nobody can be brought in, so it is always "no".
  hub.playerNear = (x, y) => {
    if (!nearOn()) return false;
    const range = Math.max(8, Math.floor(Number(nearCfg().tiles ?? 40)));
    let near = false;
    core.World.getPlayers().forEach((reader) => {
      if (near || !reader || reader.isPlayerBot?.() === true || !reader.isRegistered?.()) return;
      const at = reader.getLocation?.();
      if (at && Math.abs(at.getX() - x) <= range && Math.abs(at.getY() - y) <= range) near = true;
    });
    return near;
  };
  // Server custom (kofi, 2026-11-25): the Living World announces a background bot reaching the members total level too.
  hub.broadcastMembersUnlocked = broadcastMembersUnlocked;
  // A copy of the best gear per member, up to gimGearCopies (4): teams stop sharing in the end.
  EarnedGear.setGearCopies(config.gimGearCopies ?? 4);
  hub.teamBank = TeamBank;
  TeamBank.startSweeper(core);
  registerTestBot(hub);
  try {
    looter = createLooter(hub);
  } catch (error) {
    log("progressive_looter_failed", { error: String(error?.stack ?? error) });
  }
  try {
    hub.teleports = teleports; // Slayer: the ring of wealth to the GE (Teleports.options)
    hub.questEngine = questEngine; // the watchdog's Quests tab: which quests the bots have a script for
    slayer = createSlayer(hub);
    // Server custom (kofi, 2026-11-24): Slayer trips go through Kofi's house when a bot carries a house tablet.
    slayer.addTravelMethod?.((player, to) => {
      const request = { player, action: "house-trip", at: { x: to.x, y: to.y, z: to.z ?? 0 }, went: false };
      api.emitCustomEvent?.("autoskill:managed-work", request);
      return request.went === true;
    }, "Kofi's house");
    hub.slayer = slayer;
    // What a GE trip would sell (Lookup shows the same list).
    hub.sellable = sellable;
  } catch (error) {
    log("progressive_slayer_failed", { error: String(error?.stack ?? error) });
  }
  try {
    clues = createClues(hub);
  } catch (error) {
    log("progressive_clues_failed", { error: String(error?.stack ?? error) });
  }
  // Server custom (kofi, 2026-11-25): Luka's Living World in the background (living/World.Living.js), ::wd tab.
  try {
    livingWorld = createLivingWorld(hub, {
      builds,
      beforeWork: (profile) => paperBoost(profile),
      isLive: (profile) => isOnline(profile),
      caps: () => {
        const nowMs = Date.now();
        let normalLive = 0;
        let alwaysLive = 0;
        let geLive = 0; // GE visitors (their own slots, not part of the normal count)
        for (const record of records.values()) {
          if (record.test || record.self || !record.player?.isRegistered?.()) continue;
          if (record.geVisit) geLive++;
          else if (isNormalRecord(record)) normalLive++;
          else alwaysLive++;
        }
        const teams = teamsNow(nowMs);
        return { normalLive, normalCap: target, geLive, geCap: GE_VISITORS, alwaysLive, alwaysCap: alwaysCap(), teamsLive: teams.live.length,
          teamsWanted: teamsLiveWanted(), teamsTotal: teams.slots.size, accounts: roster.bots.length + roster.irons.length + roster.gims.length + (roster.zezima ? 1 : 0) };
      },
    });
    hub.livingWorld = livingWorld;
  } catch (error) {
    livingWorld = null;
    log("living_world_failed", { error: String(error?.stack ?? error) });
  }
  hub.builds = builds;
  // Normal bots by name (lower case), for the XP block before a login's record exists.
  let byNameSize = -1;
  let byName = new Map();
  const profileByName = (name) => {
    if (byNameSize !== roster.bots.length) {
      byName = new Map(roster.bots.filter(Boolean).map((profile) => [profile.name.toLowerCase(), profile]));
      byNameSize = roster.bots.length;
    }
    return byName.get(name) ?? null;
  };
  // Server custom (kofi, 2026-11-25): a build's capped skills never go past the cap (combat, quests, anything): the XP
  // is refused at the cap, or cut down to what's left below it.
  if (builds && typeof api.onCanGainExperience === "function") {
    api.onCanGainExperience((event) => {
      try {
        const name = String(event.player?.getUsername?.() ?? "").toLowerCase();
        if (!name || event.player?.getAttribute?.(BOT_ATTRIBUTE) !== true) return;
        const profile = records.get(name)?.profile ?? profileByName(name);
        if (!profile || !builds.eligible(profile)) return;
        const skillName = String(event.skill?.getName?.() ?? "").toLowerCase();
        if (builds.capOf(profile, skillName) >= 99) return;
        const now = Number(event.player.getSkillManager().getExperience(event.skill)) || 0;
        const room = builds.room(profile, skillName, now);
        if (room <= 0) {
          event.allow = false;
          return;
        }
        const rate = Number(core.GameConstants?.EXPERIENCE_MULTIPLIER ?? 1) || 1;
        const multiplier = Number(event.multiplier ?? 1) || 1;
        const gain = Number(event.experience) * rate * multiplier;
        if (gain > room) event.multiplier = multiplier * (room / gain);
      } catch {
        // the XP goes through
      }
    });
  }
  // Server custom (kofi, 2026-11-25): new accounts are born in the background (no login spike): up to
  // population.accounts, living.background.newPerMinute (10) a minute. Their save and starter kit come at their first login.
  let nextBirthAt = 0;
  /**
   * Server custom (kofi, 2026-11-25): a bot with a build never fights on a style its caps stop (a pure on Defensive,
   * Controlled or Longrange): every 20 s its style is checked and moved to one it can train (Strength's first, then
   * Attack's, then Rapid for ranged). Auto-skill fights keep the style the bot has ("as set").
   */
  const STYLE_SKILLS = { ACCURATE: ["attack"], AGGRESSIVE: ["strength"], DEFENSIVE: ["defence"], CONTROLLED: ["attack", "strength", "defence"] };
  function keepBuildStyle(record, nowMs) {
    const profile = record.profile;
    if (!builds || !builds.eligible(profile) || nowMs - (record.styleCheckedAt ?? 0) < 20000) return;
    record.styleCheckedAt = nowMs;
    const build = builds.buildOf(profile);
    if (!Object.keys(build.caps).length) return;
    const player = record.player;
    const manager = player.getSkillManager();
    const open = (name) => manager.getMaxLevel(Skill[name.toUpperCase()]) < builds.capOf(profile, name);
    const FightStyle = core.FightStyle ?? {};
    const styleName = (type) => Object.keys(STYLE_SKILLS).find((key) => FightStyle[key] === type?.getStyle?.()) ?? null;
    const current = player.getFightType?.();
    const name = styleName(current);
    if (!name || STYLE_SKILLS[name].every(open)) return;
    const types = player.getWeapon?.()?.getFightType?.() ?? [];
    const list = Array.isArray(types) ? types : Object.values(types);
    const better = list.find((type) => type?.isRapid?.() === true && styleName(type) !== "DEFENSIVE")
      ?? list.find((type) => styleName(type) === "AGGRESSIVE" && open("strength"))
      ?? list.find((type) => styleName(type) === "ACCURATE" && open("attack"))
      ?? list.find((type) => styleName(type) && STYLE_SKILLS[styleName(type)].every(open));
    if (!better || better === current) return;
    player.setFightType?.(better);
    log("build_style_fixed", { bot: profile.name, build: build.id, from: name, to: styleName(better) });
  }
  function seedBackground(nowMs) {
    if (!livingWorld || config.living?.background?.enabled === false || nowMs < nextBirthAt) return;
    const perMinute = Math.max(0, Number(config.living?.background?.newPerMinute ?? 10));
    if (!perMinute) return;
    nextBirthAt = nowMs + 60000 / perMinute;
    // The GIM team members and the ironmen not made yet first (Kofi: the new teams showed nobody), then normal bots.
    const missing = [
      ...gimSlots.map((_, slot) => (roster.gims[slot] ? null : `gim:${slot}`)),
      ...Array.from({ length: ironTotal }, (_, slot) => (roster.irons[slot] ? null : `iron:${slot}`)),
    ].filter(Boolean);
    for (const index of missing) {
      const profile = profileFor(index);
      if (!profile) continue;
      profile.lwBorn = true;
      profile.kitGiven = false;
      livingWorld.born(profile, config.starterKit ?? []);
      addLog(profile, "Born in the Living World (background): first login later");
      saveRoster();
      return;
    }
    for (let index = 0; index < population.accounts; index++) {
      if (roster.bots[index]) continue;
      const profile = profileFor(index);
      if (!profile) return;
      profile.lwBorn = true;
      profile.kitGiven = false;
      livingWorld.born(profile, config.starterKit ?? []);
      addLog(profile, "Born in the Living World (background): first login later");
      saveRoster();
      return;
    }
  }
  /**
   * Server custom (kofi, 2026-11-24): exactly what a bot is doing, for the watchdog's lists ("Melee: killing goblins",
   * "Fishing: Sharks (harpoon) at Catherby", "Quest: Witch's Potion: talk (2/5)"), from its fight target, its quest
   * step, or its brain's current action; null when nothing more is known than the task group.
   */
  const capital = (text) => String(text ?? "").replace(/^./, (first) => first.toUpperCase());
  const plural = (name) => {
    const lower = String(name).toLowerCase();
    return /s$/.test(lower) ? lower : /(ch|sh|x)$/.test(lower) ? `${lower}es` : /[^aeiou]y$/.test(lower) ? `${lower.slice(0, -1)}ies` : `${lower}s`;
  };
  hub.exactDoing = (record) => {
    try {
      const player = record?.player;
      const doing = record?.doing;
      if (!player || !doing) return null;
      const group = capital(doing.group);
      if (doing.group === "quests" && record.questStep) return `Quest: ${record.questStep}`;
      const target = player.getCombat?.()?.getTarget?.();
      const targetName = target && !target.isPlayer?.() ? (target.getDefinition?.()?.getName?.() ?? null) : null;
      if (targetName) return `${group}: killing ${plural(targetName)}`;
      const entry = runtime.entriesByUsername?.get?.(record.profile.name);
      const brain = entry?.brain;
      const nowMs = Date.now();
      for (const frame of [...(brain?.frames ?? [])].reverse()) {
        let text = null;
        try {
          text = frame.action?.()?.describe?.(brain.context(frame, nowMs)) ?? null;
        } catch {
          text = null;
        }
        if (!text) continue;
        const auto = /^autoskill [a-z]+(?: \(atlas\))?: (.*)$/.exec(text);
        if (auto) {
          const what = auto[1].split(/ \(running\)| note=| level=/)[0].trim();
          if (what && what !== "choosing") return `${group}: ${doing.activityId === "autoskill_combat" ? `killing ${what.charAt(0).toLowerCase()}${what.slice(1)}` : what}`;
          continue;
        }
        if (/^offering /.test(text)) return `${group}: ${text}`;
        const train = /target=([^@]+)@/.exec(text);
        if (train && train[1] !== "none") return `${group}: killing ${plural(train[1])}`;
      }
      return null;
    } catch {
      return null;
    }
  };
  try {
    registerWatchdogs(hub);
  } catch (error) {
    log("watchdogs_register_failed", { error: String(error?.stack ?? error) });
  }
  // Server custom (kofi, 2026-11-23): ::bethebot is replaced by Auto-skill (plugins/0-tsps-autoskill, Luka's tsps
  // bot framework): the orb by the minimap, ::autoskill, and ::bethebot now open its window. To bring the old
  // "your account plays as a progressive bot" back, call registerBeTheBot(hub) here again and drop the alias in
  // 0-tsps-autoskill/autoskill/main.js.
  void registerBeTheBot;
  try {
    registerLookup(hub);
  } catch (error) {
    log("lookup_register_failed", { error: String(error?.stack ?? error) });
  }

  log("progressive_registered", { count: target, accounts: roster.bots.length, enabled: config.enabled === true });
  return {
    start,
    get online() {
      return [...records.values()].filter((record) => record.player?.isRegistered?.()).length;
    },
  };
}

module.exports = { startProgressiveBots, createF2pTest };
