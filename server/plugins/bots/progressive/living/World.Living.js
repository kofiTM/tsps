"use strict";

/**
 * Living World background (server custom, kofi, 2026-11-25).
 *
 * Luka's Living World idea on the progressive bots: only so many bots are live in the game (::pbots count for the
 * normal bots, living.alwaysCap for the ironmen, Group Ironman teams and Zezima). Every other bot whose break is over
 * keeps playing "on paper" here, in the background, until a live bot logs out for a break and it swaps in:
 *
 *   capture(record)  at logout: what the bot has (tools, method inputs, coins), its quests and quest points
 *   step(nowMs)      every progressive tick, within a small time budget: background bots work jobs (Luka's methods,
 *                    data/living/world-methods.json: XP and ticks per action, levels, tools, inputs, outputs, loot)
 *                    and do quests they meet the requirements for (the quest engine's own scripts and requirements)
 *   apply(record)    at login: the XP, items, coins spent and quests done in the background go onto the real account
 *                    (bank, or the team bank for a Group Ironman), and it is saved at once
 *   summary(filter)  the ::wd "Living World" tab
 *
 * While in the background, profile.xp and profile.total move with the work, so ::wd Highscores stay current.
 * Ironmen never use the GE here: they only take quests with nothing to buy. Group Ironman members don't use up
 * method inputs (their bank is shared), they gather and fight; what they get goes to the team bank.
 *
 * A bot works in the background only after a live session has been captured since it was last seen live (a restart
 * that skipped the logout leaves an old capture: it waits for its next live session). Bossing: not yet.
 */

const fs = require("fs");
const path = require("path");

const METHODS_PATH = path.join(__dirname, "..", "..", "data", "living", "world-methods.json");
const GUIDE_PATH = path.join(__dirname, "..", "..", "data", "living", "quest-guide.json");
const DIARY_PATH = path.join(__dirname, "..", "..", "data", "living", "diary-requirements.json");
const DIARY_MINUTES = [30, 90];
const DIARY_CHANCE = 0.25;
const QUEST_MINUTES_MEMBERS = [20, 60];
const squash = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^the/, "");
const MINUTE_MS = 60000;
const TICKS_PER_MINUTE = 100;
const XP_CAP = 200000000;
// (28 Nov 02:25: 4 ms played about 270 bots a minute at about 1 ms a bot, so with 5,000 accounts a bot's turn came
// round after 18 minutes, past the 15-minute gap, and its time was thrown away: the background work stopped.)
const STEP_BUDGET_MS = 20;
const STEP_MAX_PROFILES = 40;
const MIN_STEP_MS = MINUTE_MS;
// Longer than this since the last step: the server was down, that time isn't played.
const GAP_MS = 30 * MINUTE_MS;
const JOB_MINUTES = [10, 30];
const QUEST_MINUTES = [15, 35];
const QUEST_CHANCE = 0.35;
const EFFICIENCY = 0.85;
const FEED_KEPT = 60;
const HOUR_MS = 60 * MINUTE_MS;
const F2P_SKILLS = new Set(["attack", "strength", "defence", "hitpoints", "ranged", "magic", "prayer", "cooking", "woodcutting",
  "fishing", "firemaking", "crafting", "smithing", "mining", "runecrafting"]);
const MELEE = ["attack", "strength", "defence"];
const STARTER_TOOLS = ["BRONZE_AXE", "BRONZE_PICKAXE", "SMALL_FISHING_NET", "TINDERBOX", "BRONZE_SHORTSWORD"];
const SOLO_IRON = new Set(["ironman", "hardcore"]);

const rand = (low, high) => low + Math.random() * (high - low);
const pretty = (text) => String(text ?? "").replace(/_/g, " ");

// RuneScape's XP table (level 1-99).
const LEVEL_XP = (() => {
  const table = [0, 0];
  let points = 0;
  for (let level = 1; level < 99; level++) {
    points += Math.floor(level + 300 * Math.pow(2, level / 7));
    table[level + 1] = Math.floor(points / 4);
  }
  return table;
})();
function levelFor(xp) {
  let level = 1;
  while (level < 99 && xp >= LEVEL_XP[level + 1]) level++;
  return level;
}

function createLivingWorld(hub, options = {}) {
  const { api, core, config, roster, records, log } = hub;
  const settings = config.living?.background ?? {};
  const Skill = core.Skill;
  const skillList = Skill.values().filter((skill) => String(skill.getName?.() ?? "").toLowerCase() && String(skill.getName?.()).toLowerCase() !== "skill");
  const skillIndex = new Map(skillList.map((skill) => [String(skill.getName()).toLowerCase(), skill.getIndex()]));
  const skillByIndex = new Map(skillList.map((skill) => [skill.getIndex(), skill]));
  const itemId = (name) => {
    const id = core.ItemIdentifiers?.[name];
    return Number.isInteger(id) ? id : null;
  };
  const COINS = itemId("COINS") ?? 995;
  const membersTotal = () => Math.max(1, Math.floor(Number(config.area?.membersTotalLevel ?? 200)));
  const isLive = options.isLive ?? ((profile) => !!records.get(String(profile?.name ?? "").toLowerCase())?.player?.isRegistered?.());
  const questEngine = () => hub.questEngine ?? null;
  // Builds (living/Builds.Living.js): capped skills never go past their cap here either; skillers never fight.
  const builds = options.builds ?? null;

  // --- the methods (resolved to item ids; a method naming an item this server doesn't have is left out) ---
  const methods = [];
  const watched = new Set([COINS]); // the items a capture records
  // Server custom (kofi, 2026-11-26, watchdog): the Slayer helmet's pieces and colours (Bossing.Living.js) and what the
  // Nightmare Zone imbues (Minigames.Living.js) are recorded too, so those add-ons go by what the bot really owns.
  {
    const colours = ["", "BLACK_", "GREEN_", "RED_", "PURPLE_", "TURQUOISE_", "HYDRA_", "TWISTED_", "ARAXYTE_", "TZTOK_", "VAMPYRIC_", "TZKAL_"];
    const masks = ["BLACK_MASK", ...Array.from({ length: 10 }, (unused, index) => `BLACK_MASK_${index + 1}_`)];
    const keys = [...colours.flatMap((colour) => [`${colour}SLAYER_HELMET`, `${colour}SLAYER_HELMET_I_`]),
      ...masks.flatMap((key) => [key, `${key}${key.endsWith("_") ? "" : "_"}I_`]),
      "KBD_HEADS", "KQ_HEAD", "ABYSSAL_HEAD", "DARK_CLAW", "VORKATHS_HEAD", "ALCHEMICAL_HYDRA_HEADS", "TWISTED_HORNS", "ARAXYTE_HEAD",
      "BERSERKER_RING", "BERSERKER_RING_I_", "ARCHERS_RING", "ARCHERS_RING_I_", "SEERS_RING", "SEERS_RING_I_", "WARRIOR_RING", "WARRIOR_RING_I_",
      "RING_OF_SUFFERING", "RING_OF_SUFFERING_I_", "SALVE_AMULET", "SALVE_AMULET_I_", "SALVE_AMULET_E_", "SALVE_AMULET_EI_",
      "TREASONOUS_RING", "TREASONOUS_RING_I_", "TYRANNICAL_RING", "TYRANNICAL_RING_I_", "RING_OF_THE_GODS", "RING_OF_THE_GODS_I_",
      "GRANITE_RING", "GRANITE_RING_I_",
      // The Avernic defender: a Theatre of Blood hilt on a dragon defender.
      "DRAGON_DEFENDER", "AVERNIC_DEFENDER_HILT", "AVERNIC_DEFENDER"];
    for (const key of keys) {
      const id = core.ItemIdentifiers?.[key];
      if (Number.isInteger(id)) watched.add(id);
    }
  }
  try {
    const raw = JSON.parse(fs.readFileSync(METHODS_PATH, "utf8")).methods ?? {};
    for (const [key, def] of Object.entries(raw)) {
      if (!skillIndex.has(def.skill)) continue;
      const ids = (record = {}) => {
        const out = [];
        for (const [name, amount] of Object.entries(record)) {
          const id = itemId(name);
          if (id === null) return null;
          out.push([id, Number(amount) || 1]);
        }
        return out;
      };
      const inputs = ids(def.inputs);
      const loot = ids(def.loot);
      const toolNames = [...(def.tools ?? []), ...(def.tool ? [def.tool] : [])];
      const tools = toolNames.map(itemId);
      const output = def.output ? itemId(def.output) : null;
      if (!inputs || !loot || tools.includes(null) || (def.output && output === null)) continue;
      const fight = !!def.npc && !def.spell;
      for (const [id] of inputs) watched.add(id);
      for (const id of tools) watched.add(id);
      methods.push({ key, skill: def.skill, level: Number(def.level ?? 1), requires: def.requires ?? {}, xp: Number(def.xp),
        ticks: Math.max(1, Number(def.ticks)), activity: def.activity ?? pretty(key), inputs, loot, tools: fight ? [] : tools,
        output, makes: Math.max(1, Number(def.makes ?? 1)), hpXp: Number(def.hitpointsXp ?? 0), fight, quest: def.quest ?? null,
        minCombat: Number(def.minCombat ?? 0), members: !F2P_SKILLS.has(def.skill),
        // The monster a spell is practised on (magic's strike spells: not a fight on paper), for its place (atlasSites).
        castAt: !fight && def.npc && def.spell && typeof def.npc === "string" ? def.npc.toLowerCase() : null,
        // Kofi, 2026-11-27 22:07 ("have the poor players glassblow", "for early crafting"): `poor` in the method list
        // (glassblowing) keeps a method to bots short of coins, up to `maxLevel` in its skill (workChoices).
        poorOnly: def.poor === true, maxLevel: Number(def.maxLevel) || 0 });
    }
  } catch (error) {
    log("living_world_methods_failed", { error: String(error?.message ?? error) });
  }
  // Kofi (2026-11-27, "make sure this is done for every single skill in its own way"): what a background job uses, for
  // the Lookup's bag: "living:job-kit" { profile } -> kit { tools, inputs, output, loot, starter } of its work method.
  try {
    api?.onCustomEvent?.("living:job-kit", (request) => {
      const doing = request?.profile?.lw?.doing;
      if (doing?.kind !== "work") return;
      const method = methods.find((entry) => entry.key === doing.key);
      if (!method || method.fight) return;
      request.kit = { skill: method.skill, tools: [...method.tools], inputs: method.inputs.map(([id, amount]) => [id, amount]), output: method.output,
        loot: method.loot.map(([id]) => id), starter: STARTER_TOOLS.map(itemId).filter((id) => id !== null) };
    });
  } catch {
    // the Lookup falls back to its own list
  }
  const starterTools = STARTER_TOOLS.map(itemId).filter((id) => id !== null);

  // --- Quests (Kofi, 2026-11-25: "add every single quest to living world ... only members quests"): the optimal quest
  // guide's order (each quest after the quests it needs) and requirements; the server's own quests (QuestRuntime). ---
  let QuestRuntime = null;
  try {
    QuestRuntime = require(path.join(__dirname, "..", "..", "..", "quests", "QuestRuntime"));
  } catch {
    QuestRuntime = null;
  }
  let freeQuests = new Set();
  try {
    freeQuests = new Set([...(require(path.join(__dirname, "..", "..", "..", "quests", "Quests.plugin.js")).F2P_QUESTS ?? [])].map((name) => squash(name).replace(/i$/, "")));
  } catch {
    freeQuests = new Set();
  }
  const registered = () => QuestRuntime?.getRegisteredQuests?.() ?? [];
  const isFree = (quest) => freeQuests.has(squash(quest.key).replace(/i$/, "")) || freeQuests.has(squash(quest.name).replace(/i$/, ""));
  let guide = null; // [{ key, name, quest, reqs: [[skill | "qp" | "combat", level]], points }], members only
  function questGuide() {
    if (guide) return guide;
    const byName = new Map(registered().map((quest) => [squash(quest.name), quest]));
    const list = [];
    try {
      // Server custom (kofi, 2026-11-26): the guide lists Recipe for Disaster as its subquests, the server has one quest:
      // one entry at the Culinaromancer's place, the subquests' requirements combined (it was never done here before).
      const rfdReqs = [];
      for (const entry of JSON.parse(fs.readFileSync(GUIDE_PATH, "utf8")).quests ?? []) {
        const rfd = /^recipe for disaster\s*-/i.test(String(entry.name));
        const quest = byName.get(squash(rfd ? "Recipe for Disaster" : entry.name));
        if (!quest || isFree(quest)) continue; // not on this server, or free-to-play (done live)
        const reqs = (entry.reqs ?? []).map((req) => {
          const name = String(req.skill).toLowerCase();
          const kind = name === "quest points" ? "qp" : name === "combat level" ? "combat" : name === "runecraft" ? "runecrafting" : name;
          return [kind, Number(req.level) || 0, req.boostable === true];
        }).filter(([kind]) => kind === "qp" || kind === "combat" || skillIndex.has(kind));
        if (rfd) {
          for (const req of reqs) {
            const at = rfdReqs.findIndex(([kind]) => kind === req[0]);
            if (at < 0) rfdReqs.push(req);
            else if (req[1] > rfdReqs[at][1]) rfdReqs[at] = req;
          }
          if (/culinaromancer/i.test(String(entry.name))) {
            list.push({ key: quest.key, name: quest.name, quest, reqs: rfdReqs, points: Number(quest.questPoints) || 10, minutes: [180, 300], whole: true });
          }
          continue;
        }
        list.push({ key: quest.key, name: quest.name, quest, reqs, points: Number(quest.questPoints) || 1 });
      }
    } catch (error) {
      log("living_world_guide_failed", { error: String(error?.message ?? error) });
    }
    if (registered().length) guide = list; // the quests register after this plugin: ask again until they're there
    return list;
  }
  // --- The tryhard quest rush (server custom, kofi, 2026-11-26): data/living/quest-rush.json, targets in order and each
  // quest's prerequisite quests (OSRS Wiki). A tryhard personality does the first quest of the first unfinished target's
  // tree whose prerequisites are done (free-to-play ones too, which everyone else does live). ---
  const RUSH_PATH = path.join(__dirname, "..", "..", "data", "living", "quest-rush.json");
  const tryhard = (profile) => /^tryhard/.test(String(profile?.persona ?? ""));
  let rush = null;
  function questRush() {
    if (rush) return rush;
    const quests = registered();
    const empty = { targets: [], prereqs: new Map(), entryOf: () => null };
    if (!quests.length) return empty;
    let data = {};
    try {
      data = JSON.parse(fs.readFileSync(RUSH_PATH, "utf8"));
    } catch (error) {
      log("living_quest_rush_failed", { error: String(error?.message ?? error) });
    }
    const byName = new Map(quests.map((quest) => [squash(quest.name), quest]));
    const unknown = new Set();
    const keyOf = (name) => {
      const key = byName.get(squash(name))?.key ?? null;
      if (!key) unknown.add(name);
      return key;
    };
    const prereqs = new Map();
    for (const [name, needs] of Object.entries(data.prereqs ?? {})) {
      const key = keyOf(name);
      if (key) prereqs.set(key, (needs ?? []).map(keyOf).filter(Boolean));
    }
    const entries = new Map(questGuide().map((entry) => [entry.key, entry]));
    const extra = new Map(Object.entries(data.reqs ?? {}).map(([name, reqs]) => [squash(name), reqs]));
    const entryOf = (key) => {
      if (!entries.has(key)) {
        const quest = quests.find((each) => each.key === key);
        if (!quest) return null;
        const reqs = (extra.get(squash(quest.name)) ?? []).filter(([kind]) => kind === "qp" || kind === "combat" || skillIndex.has(kind))
          .map(([kind, need]) => [kind, Number(need) || 0, false]);
        entries.set(key, { key, name: quest.name, quest, reqs, points: Number(quest.questPoints) || 1 });
      }
      return entries.get(key);
    };
    rush = { targets: (data.targets ?? []).map(keyOf).filter(Boolean), prereqs, entryOf };
    log("living_quest_rush_ready", { targets: rush.targets.length, trees: prereqs.size, notOnServer: [...unknown] });
    return rush;
  }
  /** The next quest of the rush for `done` (a Set of quest keys): an entry, or null (all done, or blocked). */
  function rushQuest(done, usable) {
    const { targets, prereqs, entryOf } = questRush();
    const seen = new Set();
    const walk = (key) => {
      if (done.has(key) || seen.has(key)) return null;
      seen.add(key);
      for (const need of prereqs.get(key) ?? []) {
        if (done.has(need)) continue;
        return walk(need); // the prerequisite first (null: it can't do it, so not this one either)
      }
      const entry = entryOf(key);
      return entry && usable(entry) ? entry : null;
    };
    for (const target of targets) {
      const entry = walk(target);
      if (entry) return entry;
    }
    return null;
  }
  // --- Barrows gloves (kofi, 2026-11-26): with Recipe for Disaster done, a pair from the Culinaromancer's chest (130,000
  // coins), once per bot; every Group Ironman member its own. ---
  const BARROWS_GLOVES = itemId("BARROWS_GLOVES");
  const BARROWS_GLOVES_PRICE = 130000;
  function barrowsGloves(profile) {
    const lw = profile.lw;
    if (profile.barrowsGloves || BARROWS_GLOVES === null || !lw?.gain || !lw.quests?.includes("recipe_for_disaster")) return;
    if ((Number(lw.items?.[COINS]) || 0) < BARROWS_GLOVES_PRICE) return;
    addItem(lw, COINS, -BARROWS_GLOVES_PRICE);
    addItem(lw, BARROWS_GLOVES, 1);
    profile.barrowsGloves = true;
    push("job", nameOf(profile), "Bought Barrows gloves from the Culinaromancer's chest");
    hub.addLog?.(profile, "Bought Barrows gloves from the Culinaromancer's chest (130,000 coins) (Living World)");
  }

  // --- Achievement diaries (Kofi, 2026-11-25: "lets add achievement diaries now too, all bots are gonna need requirements
  // to get them done in the living world"): every area's tiers in order (easy before medium...), each once its
  // requirements are met (data/living/diary-requirements.json, from the OSRS Wiki); a tier that needs a boss, raid or
  // minigame waits (blockers: bossing comes next). Completed on the account at login: every task, the reward claimed. ---
  let Diaries = null;
  let DiaryProgress = null;
  try {
    Diaries = require(path.join(__dirname, "..", "..", "..", "achievements", "diaries", "Data.AchievementDiaries"));
    DiaryProgress = require(path.join(__dirname, "..", "..", "..", "achievements", "diaries", "Progress.AchievementDiaries"));
  } catch {
    Diaries = null;
  }
  let diaryReqs = {};
  try {
    diaryReqs = JSON.parse(fs.readFileSync(DIARY_PATH, "utf8")).diaries ?? {};
  } catch {
    diaryReqs = {};
  }
  const TIER_ORDER = ["easy", "medium", "hard", "elite"];
  /** Completed diary tiers ({ area: [tiers] }) of a player or a save stand-in. */
  function completedDiaries(player) {
    const done = {};
    for (const diary of Diaries?.DIARIES ?? []) {
      for (const tier of TIER_ORDER) {
        try {
          if (DiaryProgress.isTierComplete(player, diary, tier)) (done[diary.key] ??= []).push(tier);
        } catch {
          // a diary that can't read it
        }
      }
    }
    return done;
  }
  const trainable = () => new Set([...methods.map((method) => (method.fight ? "attack" : method.skill)), "attack", "strength", "defence", "hitpoints", "ranged",
    // Construction (Mahogany Homes) and Sailing are trained in living/Minigames.Living.js (kofi, 2026-11-26).
    "construction", "sailing"]);
  let questKeyByName = null;
  const questKey = (name) => {
    questKeyByName ??= registered().length ? new Map(registered().map((quest) => [squash(quest.name), quest.key])) : null;
    return questKeyByName?.get(squash(name)) ?? null;
  };
  /**
   * The diary tier it can do now ({ area, tier, name }), and the skills still to train for the next tier it could reach
   * by training (goal), or nulls. Ironmen and GIMs too (diaries aren't GE work).
   */
  function nextDiary(profile) {
    const lw = profile.lw;
    if (!lw?.diaries || !Array.isArray(lw.quests) || !Diaries) return { ready: null, goal: null };
    const xp = profile.xp ?? [];
    const level = (name) => levelFor(Number(xp[skillIndex.get(name)]) || 0);
    const total = Number(profile.total) || totalOf(xp);
    const canTrain = trainable();
    let goal = null;
    for (const tier of TIER_ORDER) {
      for (const diary of Diaries.DIARIES) {
        const done = lw.diaries[diary.key] ?? [];
        if (done.includes(tier)) continue;
        const index = TIER_ORDER.indexOf(tier);
        if (index > 0 && !done.includes(TIER_ORDER[index - 1])) continue;
        const req = diaryReqs[diary.key]?.[tier];
        if (!req) continue;
        // Kofi, 2026-11-26: a tier that waits for a minigame, activity or boss opens once the bot has done it.
        if (req.blockers?.length && !blockersOpen(profile, req.blockers, diary.key, tier)) continue;
        const keys = (req.quests ?? []).map(questKey);
        if (keys.some((key) => !key)) continue; // a quest this server doesn't have
        if (builds && Object.entries(req.skills).some(([skill, need]) => builds.capOf(profile, skill) < need)) continue;
        const missing = Object.entries(req.skills).filter(([skill, need]) => skillIndex.has(skill) && level(skill) < need);
        const questsDone = keys.every((key) => lw.quests.includes(key));
        const ok = !missing.length && questsDone && lw.qp >= (req.qp ?? 0) && combatOf(xp) >= (req.combat ?? 0) && total >= (req.total ?? 0);
        if (ok) return { ready: { area: diary.key, tier, name: diary.name }, goal };
        if (!goal && missing.length && missing.every(([skill]) => canTrain.has(skill))) goal = Object.fromEntries(missing);
      }
    }
    return { ready: null, goal };
  }

  /** Every quest the server has that this player (or save stand-in) has completed. */
  function completedQuests(player) {
    const done = [];
    for (const quest of registered()) {
      try {
        if (quest.isComplete(player)) done.push(quest.key);
      } catch {
        // a quest that can't read it
      }
    }
    return done;
  }

  // --- what's going on (::wd Living World tab) ---
  const feed = []; // [at, kind, name, text]
  const problems = []; // [at, name, text]
  const stats = { stepMs: 0, steps: 0, peakMs: 0, events: [] }; // events: [at, kind]
  const push = (kind, name, text) => {
    feed.push([Date.now(), kind, name, text]);
    if (feed.length > FEED_KEPT) feed.splice(0, feed.length - FEED_KEPT);
    stats.events.push([Date.now(), kind]);
    if (stats.events.length > 5000) stats.events.splice(0, stats.events.length - 5000);
  };
  const problem = (name, text) => {
    problems.push([Date.now(), name, text]);
    if (problems.length > 40) problems.splice(0, problems.length - 40);
    log("living_world_problem", { bot: name, text });
  };

  const allProfiles = () => [...(roster.bots ?? []), ...(roster.irons ?? []), ...(roster.gims ?? [])].filter(Boolean);

  // --- Wealth (Kofi, 2026-11-25: ::wd Money & items should count the Living World too): everything a bot not in the
  // game has (bag, worn, own bank; a GIM's team bank is counted once per team by the watchdog), from its logout or its
  // save (read one a tick, in the background), kept in memory; its background gains go on top when asked. ---
  const wealth = new Map(); // lower-case name -> Map(item id -> amount)
  // Server custom (kofi, 2026-11-26, watchdog: "this isnt taking into account the living worlds items and money too"):
  // background bots' wealth was read from their saves one per step and kept in memory only, so after every restart
  // ::wd Money & items counted 75 of 3,440 for an hour. Now: kept in data/saves/living-wealth.json (loaded at boot,
  // written every 2 min when changed), several saves read per step within the step's time budget, and a bot that
  // just left the game is re-read first (its save has what it earned live).
  const WEALTH_PATH = path.join(process.cwd(), "data", "saves", "living-wealth.json");
  const wealthAt = new Map(); // lower-case name -> when its wealth was read
  const wealthFirst = new Set(); // lower-case names to read before the others
  let wealthDirty = false;
  let wealthWriting = false;
  let wealthSavedAt = Date.now();
  try {
    const cached = JSON.parse(fs.readFileSync(WEALTH_PATH, "utf8"));
    for (const [name, entry] of Object.entries(cached.bots ?? {})) {
      if (!Array.isArray(entry?.items)) continue;
      wealth.set(name, new Map(entry.items.map(([id, amount]) => [Number(id), Number(amount) || 0])));
      wealthAt.set(name, Number(entry.at) || 0);
    }
  } catch {
    // none yet: counted as the scan goes
  }
  function saveWealth(nowMs) {
    if (!wealthDirty || wealthWriting || nowMs - wealthSavedAt < 2 * 60 * 1000) return;
    wealthDirty = false;
    wealthWriting = true;
    wealthSavedAt = nowMs;
    const bots = {};
    for (const [name, items] of wealth) bots[name] = { at: wealthAt.get(name) ?? 0, items: [...items] };
    const temp = `${WEALTH_PATH}.tmp`;
    fs.promises.writeFile(temp, JSON.stringify({ bots }))
      .then(() => fs.promises.rename(temp, WEALTH_PATH))
      .catch((error) => log("living_wealth_save_failed", { error: String(error?.message ?? error) }))
      .finally(() => { wealthWriting = false; });
  }
  function wealthSet(profile, items) {
    const name = String(profile.name).toLowerCase();
    wealth.set(name, items);
    wealthAt.set(name, Date.now());
    wealthDirty = true;
  }
  function tallyItems(lists) {
    const items = new Map();
    for (const list of lists) {
      for (const item of list ?? []) {
        const id = item?.getId?.();
        const amount = Number(item?.getAmount?.()) || 0;
        if (Number.isInteger(id) && id >= 0 && amount > 0) items.set(id, (items.get(id) ?? 0) + amount);
      }
    }
    return items;
  }
  function wealthFromSave(profile, save) {
    const tabs = [...(save.getBanks?.() ?? [])].map(([, list]) => list);
    wealthSet(profile, tallyItems([save.getInventory?.(), save.getEquipment?.(), ...tabs]));
  }
  function wealthFromKit(profile) {
    const items = new Map();
    for (const [name, amount] of config.starterKit ?? []) {
      const id = itemId(name);
      if (id !== null) items.set(id, (items.get(id) ?? 0) + Math.max(1, Number(amount) || 1));
    }
    wealthSet(profile, items);
  }
  /** What a bot not in the game has now (its summary and its background gains), or null when not known yet. */
  function wealthOf(profile) {
    const base = wealth.get(String(profile.name).toLowerCase());
    if (!base) return null;
    const items = new Map(base);
    for (const [key, amount] of Object.entries(profile.lw?.gain?.items ?? {})) {
      const id = Number(key);
      const next = (items.get(id) ?? 0) + (Number(amount) || 0);
      if (next > 0) items.set(id, next);
      else items.delete(id);
    }
    return items;
  }
  let wealthCursor = 0;
  /** One bot's wealth from its save (or its starter kit when it has none): the next not in the game with none yet. */
  function readWealth(profile) {
    let save = null;
    try {
      save = core.GameConstants?.PLAYER_PERSISTENCE?.load?.(profile.name) ?? null;
    } catch {
      save = null;
    }
    if (save) wealthFromSave(profile, save);
    else if (profile.lw?.born) wealthFromKit(profile);
    else wealthSet(profile, new Map());
  }
  /** Reads bots' wealth while the step has time left (at most 8 saves): first those that just left the game. */
  const WEALTH_READS = 8;
  const WEALTH_BUDGET_MS = 2;
  function scanWealth(nowMs, started = performanceNow(), maxReads = WEALTH_READS) {
    saveWealth(nowMs);
    const timeLeft = () => performanceNow() - started < WEALTH_BUDGET_MS;
    let reads = 0;
    if (wealthFirst.size) {
      const byName = new Map(allProfiles().map((profile) => [String(profile.name).toLowerCase(), profile]));
      for (const name of [...wealthFirst]) {
        if (reads >= maxReads || !timeLeft()) return;
        wealthFirst.delete(name);
        const profile = byName.get(name);
        if (!profile || isLive(profile)) continue;
        readWealth(profile);
        reads++;
      }
    }
    const profiles = allProfiles();
    for (let looked = 0; looked < Math.min(profiles.length, 400) && reads < maxReads && timeLeft(); looked++) {
      const profile = profiles[wealthCursor % profiles.length];
      wealthCursor = (wealthCursor + 1) % Math.max(1, profiles.length);
      const name = String(profile.name).toLowerCase();
      if (isLive(profile) || profile.special === "zezima") continue;
      // Known, and not back from the game since it was read (a capture after the read means the save changed).
      // (Read 10 s after the capture at the earliest: the logout save is written by then.)
      const captured = Number(profile.lw?.capturedAt) || 0;
      if (wealth.has(name) && !(captured > (wealthAt.get(name) ?? 0) && nowMs - captured > 10000)) continue;
      readWealth(profile);
      reads++;
    }
  }
  const nameOf = (profile) => profile.displayName ?? profile.name;
  const kindOf = (profile) => profile.mode === "hardcore" ? "Hardcore" : profile.mode === "ironman" ? "Ironman"
    : String(profile.mode ?? "").startsWith("group") ? `GIM ${hub.gimTeams?.find((team) => team.id === profile.team)?.name ?? profile.team}`
      : builds && profile.build && profile.build !== "main" ? `Progressive (${builds.label(profile)})` : "Progressive";
  const isGim = (profile) => String(profile?.mode ?? "").startsWith("group");
  const isIron = (profile) => SOLO_IRON.has(profile?.mode) || isGim(profile);
  const emptyGain = () => ({ id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, xp: {}, items: {}, quests: [], diaries: [], minutes: 0, jobs: 0 });
  // Server custom (kofi, 2026-11-26, watchdog): the gain id put on a player is saved with them, so a gain is never put on
  // twice (the roster is now saved a few seconds after a swap-in, not straight away: that write was a lag spike).
  const APPLIED_GAIN = "living:applied-gain";
  try { api?.persistAttribute?.(APPLIED_GAIN, ""); } catch { /* old api */ }
  // Server custom (kofi, 2026-11-25): Group Ironman team chores (living/Chores.Living.js, data/living/team-chores.json):
  // 1-2 background members of a team now and then gather and craft what the team is short of. (Put back 22:55: a save
  // from an older copy at 22:11 had dropped these hooks.)
  // Server custom (kofi, 2026-11-26, watchdog): minigames in the background (living/Minigames.Living.js,
  // data/living/minigames.json): Pest Control (void, elite void), Barbarian Assault (Fighter torso), Wintertodt, Tempoross,
  // Zalcano, Mahogany Homes (Construction) and the small activities diary tiers wait for; pets come live with their bot.
  let minigames;
  const minigamesOf = () => {
    if (minigames !== undefined) return minigames;
    try {
      minigames = require("./Minigames.Living").createMinigames({
        core, hub, api, log, allProfiles, builds, nameOf, push, isGim, isIron, membersTotal,
        inBackground: (profile, nowMs) => inBackground(profile, nowMs),
        levelOf: (profile, skill) => levelFor(Number(profile.xp?.[skillIndex.get(skill)]) || 0),
        combatOf: (profile) => Number(profile.combat) || combatOf(profile.xp ?? []),
        addXp: (profile, skill, amount) => addXp(profile, skill, amount),
        addItem: (lw, id, amount) => addItem(lw, id, amount),
        questKnown: (key) => {
          const list = registered();
          if (!list.length) return true;
          const want = squash(key);
          return list.some((quest) => squash(quest.key) === want || squash(quest.name) === want);
        },
        questTotal: () => registered().length,
        priceOf: (id) => priceOf(id),
      });
    } catch (error) {
      minigames = null;
      log("living_minigames_failed", { error: String(error?.stack ?? error) });
    }
    return minigames;
  };
  // Kofi, 2026-11-27 23:24 (gambling): "only make it so it happens in the living world if the player isnt around, but
  // if he is then have it all translate out to the live world like how it is normally". living/Gambling.Living.js: a
  // background bot with a gambling personality now and then, between two jobs, goes to one of the Grand Exchange's
  // hosts. That is a job with a place, so near mode brings the bot into the game when a player is there and it bets at
  // the host in front of them; with no player there its round is played here, on the coins it has in the background, and
  // recorded for Lookup > Gambling the same.
  let paperGambling;
  const gamblingOf = () => {
    if (paperGambling !== undefined) return paperGambling;
    try {
      paperGambling = require("./Gambling.Living").createPaperGambling({
        hub, config, log, isIron, coinsId: COINS,
        addItem: (lw, id, amount) => addItem(lw, id, amount),
      });
    } catch (error) {
      paperGambling = null;
      log("living_gambling_failed", { error: String(error?.stack ?? error) });
    }
    return paperGambling;
  };
  // Server custom (kofi, 2026-11-27 22:49 to 28 Nov 01:21; living/Pking.Living.js): PKing on paper. Who the PKers are and
  // their sets, the Wilderness worlds (at most five, only for bots in the Wilderness), trips and fights, the standing
  // high-risk pair, Oda the roamer, and ::wd's Wilderness section.
  let paperPking;
  const pkingOf = () => {
    if (paperPking !== undefined) return paperPking;
    try {
      paperPking = require("./Pking.Living").createPaperPking({
        hub, config, log, isIron, isLive, allProfiles, nameOf, push, itemId, builds, coinsId: COINS,
        inBackground: (profile, nowMs) => inBackground(profile, nowMs),
        addItem: (lw, id, amount) => addItem(lw, id, amount),
        addXp: (profile, skill, amount) => addXp(profile, skill, amount),
        priceOf: (id) => priceOf(id),
        levelOf: (profile, skill) => levelFor(Number(profile.xp?.[skillIndex.get(skill)]) || 0),
        xpOf: (profile, skill) => Number(profile.xp?.[skillIndex.get(skill)]) || 0,
        combatLevelOf: (profile) => Number(profile.combat) || combatOf(profile.xp ?? []),
        skillNames: () => [...skillIndex.keys()],
        nameOfItem: (id) => String(core.ItemDefinition?.forId?.(id)?.getName?.() ?? `item ${id}`),
        retotal: (profile) => {
          profile.total = totalOf(profile.xp ?? []);
          profile.combat = combatOf(profile.xp ?? []);
          if (profile.lw) profile.lw.totalAtCapture = profile.total;
        },
        endJob: (profile, nowMs) => finish(profile, nowMs),
        // (As Progressive's nameTaken: no bot, no saved account and nobody online has it.)
        nameFree: (name) => {
          const lower = String(name).toLowerCase();
          return ![...allProfiles(), roster.zezima].some((bot) => bot?.name?.toLowerCase() === lower)
            && !(core.PLAYER_PROFILES ?? [undefined]).some((kind) => core.GameConstants?.PLAYER_PERSISTENCE?.exists?.(name, kind) === true)
            && !core.World.getPlayerByName?.(name);
        },
      });
    } catch (error) {
      paperPking = null;
      log("living_pk_failed", { error: String(error?.stack ?? error) });
    }
    return paperPking;
  };
  /** Whether what a diary tier waits for (a minigame, an activity, a boss) is done: Minigames.Living.js blockersMet. */
  const blockersOpen = (profile, blockers, area, tier) => {
    try {
      return minigamesOf()?.blockersMet(profile, blockers, area, tier) === true;
    } catch (error) {
      log("living_minigames_blockers_failed", { error: String(error?.message ?? error) });
      return false;
    }
  };
  let chores;
  const choresOf = () => {
    if (chores !== undefined) return chores;
    try {
      chores = require("./Chores.Living").createChores({
        core, hub, log, allProfiles,
        levelOf: (profile, skill) => levelFor(Number(profile.xp?.[skillIndex.get(skill)]) || 0),
        combatLevelOf: (profile) => Number(profile.combat) || combatOf(profile.xp ?? []),
        addXp: (profile, skill, amount) => addXp(profile, skill, amount),
        addItem: (lw, id, amount) => addItem(lw, id, amount),
      });
    } catch (error) {
      chores = null;
      log("living_chores_failed", { error: String(error?.stack ?? error) });
    }
    return chores;
  };
  // Server custom (kofi, 2026-11-25): bossing in the background (living/Bossing.Living.js, data/living/bosses.json):
  // every boss, Slayer points and boss tasks, GIM team bosses, raids, Jad / Inferno / Colosseum, Lookup KC and loot.
  let bossing;
  const bossingOf = () => {
    if (bossing !== undefined) return bossing;
    try {
      bossing = require("./Bossing.Living").createBossing({
        core, hub, api, log, allProfiles, builds, nameOf, push, isGim, isIron, isLive, membersTotal,
        inBackground: (profile, nowMs) => inBackground(profile, nowMs),
        levelOf: (profile, skill) => levelFor(Number(profile.xp?.[skillIndex.get(skill)]) || 0),
        combatOf: (profile) => Number(profile.combat) || combatOf(profile.xp ?? []),
        addXp: (profile, skill, amount) => addXp(profile, skill, amount),
        addItem: (lw, id, amount) => addItem(lw, id, amount),
        questKnown: (key) => {
          const list = registered();
          if (!list.length) return true;
          const want = squash(key);
          return list.some((quest) => squash(quest.key) === want || squash(quest.name) === want);
        },
      });
    } catch (error) {
      bossing = null;
      log("living_bossing_failed", { error: String(error?.stack ?? error) });
    }
    return bossing;
  };

  function totalOf(xp) {
    let total = 0;
    for (const index of skillIndex.values()) total += levelFor(Number(xp?.[index]) || 0);
    return total;
  }
  function combatOf(xp) {
    const level = (name) => levelFor(Number(xp?.[skillIndex.get(name)]) || 0);
    const base = 0.25 * (level("defence") + Math.max(10, level("hitpoints")) + Math.floor(level("prayer") / 2));
    const melee = 0.325 * (level("attack") + level("strength"));
    const range = 0.325 * Math.floor(level("ranged") * 1.5);
    const mage = 0.325 * Math.floor(level("magic") * 1.5);
    return Math.floor(base + Math.max(melee, range, mage));
  }

  // --- capture (logout) ---
  function capture(record) {
    const player = record.player;
    const profile = record.profile;
    // (Zezima is never in the background, but for a boss trip: Progressive.PlayerBots.js zezimaBossTick.)
    if (!player || !profile || record.test || record.self || (profile.special === "zezima" && !record.lwTrip)) return;
    // A Hardcore's wiped life: nothing of it carries on in the background.
    if (player.getAttribute?.("bot-skip-persistence") === true || profile.resetting) {
      profile.lw = null;
      return;
    }
    try {
      const EarnedGear = require("../../lib/EarnedGear.PlayerBots");
      const items = {};
      for (const id of watched) {
        const amount = EarnedGear.total(player, id);
        if (amount > 0) items[id] = amount;
      }
      // Every quest it has completed (the guide's order, method unlocks such as Druidic Ritual for Herblore).
      const quests = completedQuests(player);
      const diaries = completedDiaries(player);
      const previous = profile.lw ?? null;
      profile.lw = {
        capturedAt: Date.now(), lastAt: Date.now(), items, quests, diaries,
        qp: Number(player.getAttribute?.("quest.points")) || 0,
        // Gains not yet put on the account (a login that failed to apply them) stay.
        gain: previous?.gain && (previous.gain.jobs > 0 || previous.gain.quests?.length || previous.gain.diaries?.length) ? previous.gain : emptyGain(),
        doing: null, total: { xp: 0, quests: 0, minutes: 0 },
      };
      try {
        const banks = player.getBanks?.() ?? [];
        wealth.set(String(profile.name).toLowerCase(), tallyItems([player.getInventory?.()?.getItems?.(), player.getEquipment?.()?.getItems?.(),
          ...banks.slice(0, -1).map((bank) => bank?.getItems?.())]));
      } catch {
        // read from its save later
      }
      profile.lw.totalAtCapture = Number(profile.total) || 0;
      // Swapped out for a bot that needs the GE (Progressive geSwap): it carries on the same skill here, no break.
      // Server custom (kofi, 2026-11-25 23:45): a Living World stint (Progressive's teamTrips, Tick Perfect): the job it came
      // for first (pickJob), or the group boss a teammate pulled it into; then the usual loop until the stint is up.
      if (!record.lwTrip && !record.lwJoin && resumeJob(profile, Date.now())) {
        delete record.lwContinue;
        push("out", nameOf(profile), `Back in the Living World: carries on ${profile.lw.doing.label}`);
      } else if (record.lwTrip || record.lwJoin) {
        const nowMs = Date.now();
        const join = record.lwJoin ?? null;
        profile.lw.trip = { intent: join ? "group" : record.lwTrip, at: nowMs, stayMs: rand(45, 150) * MINUTE_MS, picked: !!join };
        // The boss it walked to in the game (Zezima's boss trips): that one, not one picked here.
        if (record.lwBoss) profile.lw.trip.boss = String(record.lwBoss);
        delete record.lwBoss;
        if (join) profile.lw.doing = { ...join, left: Math.max(5, (Number(join.left) || 20) - (nowMs - (Number(join.startedAt) || nowMs)) / MINUTE_MS) };
        delete record.lwTrip;
        delete record.lwJoin;
        const what = { boss: "to boss", quest: "to quest", gather: "to gather for the team", farm: "for a farming run", group: "pulled in by the team for a group boss" };
        push("out", nameOf(profile), `Went into the Living World ${what[profile.lw.trip.intent] ?? ""}`);
      } else if (record.lwContinue) {
        const carried = continueJob(profile, record.lwContinue, Date.now());
        delete record.lwContinue;
        push("out", nameOf(profile), carried ? `Swapped into the Living World: carries on ${carried}` : "Swapped into the Living World");
      } else {
        push("out", nameOf(profile), "Logged out: works in the background when its break is over");
      }
      try { bossingOf()?.capture(record, profile); } catch (error) { log("living_bossing_capture_failed", { error: String(error?.stack ?? error) }); }
    } catch (error) {
      problem(nameOf(profile), `capture failed: ${error?.message ?? error}`);
    }
  }

  /**
   * A new account that has never played starts here (Kofi, 2026-11-25: no login spike): level 3 with the starter kit,
   * no quests. Its real save and starter kit come at its first login, with what it did here on top.
   */
  function born(profile, kit = []) {
    if (!profile || profile.lw) return;
    // Oda, the roamer (living/Pking.Living.js naming): while he does not exist yet, this new account is him.
    try { pkingOf()?.naming(profile); } catch (error) { log("living_pk_naming_failed", { error: String(error?.message ?? error) }); }
    const items = {};
    for (const [name, amount] of kit) {
      const id = itemId(name);
      if (id !== null) items[id] = (items[id] ?? 0) + Math.max(1, Number(amount) || 1);
    }
    const xp = [];
    for (const index of skillIndex.values()) xp[index] = 0;
    xp[skillIndex.get("hitpoints")] = LEVEL_XP[10];
    profile.xp = xp;
    profile.total = totalOf(xp);
    profile.combat = combatOf(xp);
    profile.lw = { capturedAt: Date.now(), lastAt: Date.now(), items, quests: [], diaries: {}, qp: 0, gain: emptyGain(), doing: null,
      total: { xp: 0, quests: 0, minutes: 0 }, born: true, totalAtCapture: profile.total };
    wealthFromKit(profile);
    // The PK cast (living/Pking.Living.js born): while it is short, a new account is born a PKer at its archetype's levels.
    try { pkingOf()?.born(profile); } catch (error) { log("living_pk_born_failed", { bot: profile?.name, error: String(error?.stack ?? error) }); }
    push("born", nameOf(profile), `New account: starts in the background (${builds ? builds.label(profile) : "main"})`);
  }

  /** A capture newer than its last live sighting (else what it had may have changed since). */
  const fresh = (profile) => !!profile.lw && profile.lw.capturedAt + 5000 >= (Date.parse(profile.seen ?? "") || 0);
  /**
   * In the background now: break over, not online, and a fresh capture, or saved levels to work from ("light": Kofi,
   * 2026-11-25, 660 bots waited for a live session first). Light: it gathers and fights with the tools its levels
   * allow, no methods that use up items and no quests (its bank and quests aren't known) until its next live session.
   */
  function inBackground(profile, nowMs) {
    if (!profile || profile.resetting || profile.special === "zezima") return false;
    if ((profile.restUntil ?? 0) > nowMs) return false;
    if (!fresh(profile) && !Array.isArray(profile.xp)) return false;
    return !isLive(profile);
  }
  /**
   * A full capture from the bot's real save (Kofi, 2026-11-25: every bot quests in the background): what it has (bag,
   * worn, bank), its completed quests and quest points, its XP. For a bot not seen since its last capture (a restart
   * skipped its logout) or never captured. Null when it has no save (born in the background) or it can't be read.
   */
  function captureFromSave(profile, nowMs) {
    let save = null;
    try {
      save = core.GameConstants?.PLAYER_PERSISTENCE?.load?.(profile.name) ?? null;
    } catch {
      save = null;
    }
    if (!save) return false;
    const attributes = save.attributes ?? {};
    const stand = { getAttribute: (key) => attributes[key], getUsername: () => profile.name };
    wealthFromSave(profile, save);
    const items = {};
    const add = (item) => {
      const id = item?.getId?.();
      const amount = Number(item?.getAmount?.()) || 0;
      if (Number.isInteger(id) && id >= 0 && amount > 0 && watched.has(id)) items[id] = (items[id] ?? 0) + amount;
    };
    for (const item of save.getInventory?.() ?? []) add(item);
    for (const item of save.getEquipment?.() ?? []) add(item);
    for (const [, list] of save.getBanks?.() ?? []) for (const item of list ?? []) add(item);
    // Its XP: the save's, or what the profile knows if more (background XP not yet on the account).
    const experience = save.getSkills?.()?.experience ?? [];
    profile.xp ??= [];
    for (const index of skillIndex.values()) {
      const saved = Number(experience[index]) || 0;
      if (saved > (Number(profile.xp[index]) || 0)) profile.xp[index] = saved;
    }
    const previous = profile.lw ?? null;
    profile.lw = {
      capturedAt: nowMs, lastAt: nowMs, items, quests: [...new Set([...completedQuests(stand), ...(previous?.gain?.quests ?? [])])],
      diaries: (() => {
        const done = completedDiaries(stand);
        for (const [area, tier] of previous?.gain?.diaries ?? []) if (!(done[area] ??= []).includes(tier)) done[area].push(tier);
        return done;
      })(),
      qp: (Number(attributes["quest.points"]) || 0) + (previous?.gain?.quests?.length ?? 0), fromSave: true,
      gain: previous?.gain && (previous.gain.jobs > 0 || previous.gain.quests?.length) ? previous.gain : emptyGain(),
      doing: null, total: previous?.total ?? { xp: 0, quests: 0, minutes: 0 }, totalAtCapture: totalOf(profile.xp),
    };
    return true;
  }

  function makeLight(profile, nowMs) {
    const previous = profile.lw ?? null;
    profile.lw = { capturedAt: nowMs, lastAt: nowMs, items: {}, quests: null, qp: 0, light: true,
      gain: previous?.gain && (previous.gain.jobs > 0 || previous.gain.quests?.length) ? previous.gain : emptyGain(),
      doing: null, total: previous?.total ?? { xp: 0, quests: 0, minutes: 0 }, totalAtCapture: Number(profile.total) || 0 };
  }

  // --- choosing work ---
  function weightFor(profile, skill, level) {
    const persona = config.personas?.[profile.persona]?.weights ?? {};
    const group = MELEE.includes(skill) || skill === "hitpoints" ? "melee" : skill;
    let weight = Number(persona[group] ?? 1) || 1;
    if ((profile.habits?.favourites ?? []).includes(skill)) weight *= 1.5;
    const interest = builds?.buildOf(profile)?.interests?.[skill];
    if (interest) weight *= interest;
    // Working towards its next quest's requirements (Kofi: "work towards them if needed").
    const goal = profile.lw?.questGoal;
    if (goal && (goal[skill] > level || (goal.combat && ["attack", "strength", "defence", "hitpoints", "ranged", "magic"].includes(skill)))) weight *= tryhard(profile) ? 14 : 6;
    // And towards its next achievement diary tier's.
    if (profile.lw?.diaryGoal?.[skill] > level) weight *= 4;
    // Lower skills are wanted more, as the live planner does.
    weight *= 0.3 + (99 - level) / 50;
    return Math.max(0.05, weight);
  }

  function trainingSkill(profile, xp, method) {
    if (!method.fight) return method.skill;
    // Ranged and magic fights need ammo or runes it may not have: background fights are melee, lowest skill first,
    // only skills its build may still train.
    const level = (name) => levelFor(Number(xp[skillIndex.get(name)]) || 0);
    const open = builds ? builds.meleeSkills(profile, level) : MELEE;
    // Ranged (arrows assumed): range pures and archers mostly, others now and then; melee capped: Ranged only.
    if (rangedOpen(profile, level)) {
      const interests = builds?.buildOf(profile)?.interests ?? {};
      const prefers = profile.lastStyle === "ranged" || profile.persona === "archer"
        || (interests.ranged ?? 0) >= Math.max(1, ...MELEE.map((name) => interests[name] ?? 0));
      if (!open.length || Math.random() < (prefers ? 0.75 : 0.15)) return "ranged";
    }
    if (!open.length) return null;
    return open.reduce((low, next) => ((Number(xp[skillIndex.get(next)]) || 0) < (Number(xp[skillIndex.get(low)]) || 0) ? next : low));
  }

  const rangedOpen = (profile, level) => !(builds?.peaceful(profile)) && level("ranged") < (builds ? builds.capOf(profile, "ranged") : 99);

  const CHINCHOMPA_IDS = new Set(["CHINCHOMPA", "CHINCHOMPA_2", "RED_CHINCHOMPA", "RED_CHINCHOMPA_2", "BLACK_CHINCHOMPA"].map(itemId).filter((id) => id !== null));
  // --- Supplies and money sense (server custom, kofi, 2026-11-26 03:06: "make sure they are capable of collecting,
  // gathering, buying or making all items needed for anything that can be done with living bots, and have logic around what
  // to buy and sell with money making") ---
  // A method whose tool or inputs a bot lacks used to be skipped. Now: everyone but ironmen buys them (the tool once, the
  // inputs for about half an hour of the job, at guide prices, never from its last SUPPLY_RESERVE coins); ironmen buy
  // tools (shops sell them) and gather or make the inputs themselves: what they are short of is noted (`wanted`) and the
  // methods that produce it are picked first. Group Ironmen may use their share of the team's stock (amount / team size).
  // Money sense: a bot short of coins (under POOR_COINS) works its most profitable method first (value of what it makes
  // less what it uses up, guide prices) and never buys inputs for a method that loses money; a comfortable one trains
  // for XP as before, and buys inputs for a loss-making method only as training it can afford.
  const SUPPLY_RESERVE = 100000;
  const POOR_COINS = 150000;
  const SUPPLY_MINUTES = 30;
  // Guide prices are looked up for every method at every job pick: kept for ten minutes.
  const worthCache = new Map();
  let worthCacheAt = 0;
  const worth = (id) => {
    if (id === COINS) return 1;
    const now = Date.now();
    if (now - worthCacheAt > 10 * MINUTE_MS) {
      worthCache.clear();
      worthCacheAt = now;
    }
    let price = worthCache.get(id);
    if (price === undefined) {
      price = priceOf(id);
      worthCache.set(id, price);
    }
    return price;
  };
  const valueOf = (method) => (method.output !== null ? worth(method.output) * method.makes : 0) + method.loot.reduce((sum, [id, amount]) => sum + worth(id) * amount, 0);
  const costOf = (method) => method.inputs.reduce((sum, [id, amount]) => sum + worth(id) * amount, 0);
  const toolPrice = (id) => Math.max(50, priceOf(id));
  const tradeable = (id) => core.ItemDefinition?.forId?.(id)?.isTradeable?.() !== false;
  /** Buys what the chosen method lacks (workChoices marked it): true when the job can go ahead. */
  function buySupplies(profile, method, supply) {
    const lw = profile.lw;
    let budget = (Number(lw.items[COINS]) || 0) - SUPPLY_RESERVE;
    let spent = 0;
    for (const id of supply.tools ?? []) {
      const price = toolPrice(id);
      if (budget < price) return false;
      addItem(lw, COINS, -price);
      addItem(lw, id, 1);
      budget -= price;
      spent += price;
    }
    let bought = 0;
    if (supply.inputs) {
      const per = Math.max(1, costOf(method));
      const want = Math.ceil(SUPPLY_MINUTES * TICKS_PER_MINUTE / method.ticks);
      bought = Math.min(want, Math.floor(budget / per));
      if (bought < 14) return false;
      for (const [id, amount] of method.inputs) addItem(lw, id, amount * bought);
      addItem(lw, COINS, -Math.ceil(per * bought));
      spent += Math.ceil(per * bought);
    }
    if (spent > 0) {
      stats.supplies = (stats.supplies ?? 0) + 1;
      log("living_supplies_bought", { bot: profile.name, for: method.key, actions: bought, tools: (supply.tools ?? []).length, coins: spent });
      if (spent >= 50000) hub.addLog?.(profile, `Bought supplies for ${method.activity} (${spent.toLocaleString("en-GB")} coins) (Living World)`);
    }
    return true;
  }
  function workChoices(profile) {
    const lw = profile.lw;
    const xp = profile.xp ?? [];
    const level = (name) => levelFor(Number(xp[skillIndex.get(name)]) || 0);
    const members = (Number(profile.total) || totalOf(xp)) >= membersTotal();
    const combat = combatOf(xp);
    const owned = (id) => lw.light === true || (Number(lw.items[id]) || 0) > 0 || starterTools.includes(id);
    const bySkill = new Map();
    const peaceful = builds?.peaceful(profile) === true;
    const meleeOpen = !builds || builds.meleeSkills(profile, level).length > 0 || rangedOpen(profile, level);
    // Supplies and money sense (see buySupplies).
    const iron = isIron(profile);
    const coins = Number(lw.items[COINS]) || 0;
    const budget = lw.light === true ? 0 : coins - SUPPLY_RESERVE;
    const poor = !iron && lw.light !== true && coins < POOR_COINS;
    const share = isGim(profile) ? 1 / Math.max(1, Number(hub.gimTeams?.find?.((team) => team.id === profile.team)?.size) || 5) : 1;
    const supply = new Map(); // method -> { tools: [ids to buy], inputs: true when bought }
    const wanted = new Set(); // what an ironman is short of for a method it could otherwise do
    for (const method of methods) {
      if (method.members && !members) continue;
      if (method.fight && (peaceful || !meleeOpen)) continue;
      if (builds && !method.fight && (peaceful && ["slayer", "magic", "ranged"].includes(method.skill)
        || level(method.skill) >= builds.capOf(profile, method.skill))) continue;
      if (method.quest && !(lw.quests ?? []).includes(method.quest)) continue;
      const trains = method.fight ? "attack" : method.skill;
      if ((method.fight ? Math.max(level("attack"), level("ranged")) : level(trains)) < method.level) continue;
      if (method.minCombat && combat < method.minCombat) continue;
      // A method for the poor (glassblowing): only a bot short of coins, and only for its early levels.
      if (method.poorOnly && (!poor || (method.maxLevel > 0 && level(method.skill) > method.maxLevel))) continue;
      if (Object.entries(method.requires).some(([name, need]) => skillIndex.has(name) && level(name) < need)) continue;
      // A tool it lacks: bought when it can afford it (a tool it can't trade for, such as a quest's, it must own).
      const lackTools = method.tools.filter((id) => !owned(id));
      if (lackTools.length && (lackTools.some((id) => !tradeable(id)) || lackTools.reduce((sum, id) => sum + toolPrice(id), 0) > budget)) continue;
      let buyInputs = false;
      const profit = (valueOf(method) - costOf(method)) / method.ticks;
      if (method.inputs.length) {
        // A Group Ironman uses its share of the team's stock (the bank is shared).
        const actions = Math.min(...method.inputs.map(([id, amount]) => Math.floor((Number(lw.items[id]) || 0) * share / amount)));
        if (actions < 14) {
          if (iron) {
            // Ironmen gather or make their own: noted, so a method that produces it is picked first.
            for (const [id, amount] of method.inputs) if ((Number(lw.items[id]) || 0) * share < amount * 14) wanted.add(id);
            continue;
          }
          const cost = costOf(method) * 14;
          // (A method for the poor is bought for even when what it makes sells for less than its supplies: cheap XP.)
          if (cost > budget || (poor && profit <= 0 && !method.poorOnly)) continue;
          buyInputs = true;
        }
      }
      if (lackTools.length || buyInputs) supply.set(method, { tools: lackTools, inputs: buyInputs });
      const key = method.fight ? "combat" : method.skill;
      const rate = method.xp / method.ticks;
      const list = bySkill.get(key) ?? [];
      list.push([method, rate, profit]);
      bySkill.set(key, list);
    }
    const choices = [];
    let bestProfit = 0;
    for (const list of bySkill.values()) for (const [, , profit] of list) bestProfit = Math.max(bestProfit, profit);
    for (const [key, list] of bySkill) {
      // Short of coins: its best earner first. An ironman: what makes the inputs it is short of first. Else: best XP.
      const makesWanted = (method) => wanted.size > 0 && method.output !== null && wanted.has(method.output);
      // (A method for the poor comes before the rest of its skill for a bot short of coins.)
      list.sort((a, b) => (poor ? Number(b[0].poorOnly) - Number(a[0].poorOnly) : 0) || (poor ? b[2] - a[2] : 0)
        || (Number(makesWanted(b[0])) - Number(makesWanted(a[0]))) || b[1] - a[1]);
      const lead = key === "combat" ? Math.min(...MELEE.map(level)) : level(key);
      let weight = weightFor(profile, key === "combat" ? "attack" : key, lead);
      if (poor && bestProfit > 0 && list[0][2] >= bestProfit * 0.6) weight *= 3;
      if (list.some(([method]) => makesWanted(method))) weight *= 2.5;
      choices.push({ key, methods: list.slice(0, 3).map(([method]) => method), weight, supply, poor, wanted });
    }
    return choices;
  }

  /**
   * The next members quest in the guide's order it hasn't done (F2P ones are left to its live sessions; one its build can
   * never meet is skipped). Returns { entry, missing }: missing is [[skill | "qp" | "combat", level]] still to reach.
   */
  function nextQuest(profile) {
    const lw = profile.lw;
    if (!Array.isArray(lw?.quests)) return null;
    const xp = profile.xp ?? [];
    const level = (name) => levelFor(Number(xp[skillIndex.get(name)]) || 0);
    const done = new Set(lw.quests);
    const members = (Number(profile.total) || totalOf(xp)) >= membersTotal();
    if (!members) return null;
    const usable = (entry) => !(builds && entry.reqs.some(([kind, need]) => skillIndex.has(kind) && builds.capOf(profile, kind) < need))
      && !(builds?.peaceful(profile) && entry.reqs.some(([kind]) => kind === "combat"));
    const missingOf = (entry) => entry.reqs.filter(([kind, need]) => (kind === "qp" ? lw.qp < need
      : kind === "combat" ? combatOf(xp) < need : level(kind) < need));
    let guidePick = null;
    for (const entry of questGuide()) {
      if (done.has(entry.key) || !usable(entry)) continue;
      // Recipe for Disaster (the whole quest) waits for the members quests it needs (quest-rush.json).
      if (entry.whole && (questRush().prereqs.get(entry.key) ?? []).some((key) => !done.has(key) && questGuide().some((other) => other.key === key))) continue;
      guidePick = { entry, missing: missingOf(entry) };
      break;
    }
    // Server custom (kofi, 2026-11-26): tryhard personalities rush the target quests and everything they need; short of
    // quest points they follow the guide like everyone else.
    if (tryhard(profile)) {
      const entry = rushQuest(done, usable);
      if (entry) {
        const missing = missingOf(entry);
        if (!missing.some(([kind]) => kind === "qp") || !guidePick) return { entry, missing, rush: true };
      }
    }
    return guidePick;
  }

  function questChoices(profile) {
    const engine = questEngine();
    const lw = profile.lw;
    if (!engine?.scripts || !Array.isArray(lw.quests)) return [];
    const xp = profile.xp ?? [];
    const iron = isIron(profile);
    const total = Number(profile.total) || totalOf(xp);
    const combat = combatOf(xp);
    const coins = Number(lw.items[COINS]) || 0;
    return engine.scripts.filter((script) => {
      if (lw.quests.includes(script.key)) return false;
      if (!engine.runtimeQuest?.(script.key)) return false;
      const needs = script.requires ?? {};
      if (needs.members && total < membersTotal()) return false;
      if (needs.combat && combat < needs.combat) return false;
      if (needs.qp && lw.qp < needs.qp) return false;
      if (needs.quests && !needs.quests.every((key) => lw.quests.includes(key))) return false;
      if (needs.skills && Object.entries(needs.skills).some(([skill, need]) => {
        const index = core.Skill[skill]?.getIndex?.() ?? skillIndex.get(String(skill).toLowerCase());
        return index === undefined || levelFor(Number(xp[index]) || 0) < need;
      })) return false;
      const cost = Number(engine.costOf?.(script) ?? 0);
      if (!Number.isFinite(cost)) return false;
      if (iron) return cost <= 0; // no GE for ironmen
      return coins >= Math.ceil(cost * 1.1) + 50;
    });
  }

  /** Its next job in the background is the skill it was training live (group: the planner's group). The job's name, or null. */
  function continueJob(profile, group, nowMs) {
    const key = ["melee", "ranged", "slayer"].includes(group) ? "combat" : group;
    const choice = workChoices(profile).find((entry) => entry.key === key);
    if (!choice) return null;
    const method = choice.methods[0];
    const xp = profile.xp ?? [];
    const level = (name) => levelFor(Number(xp[skillIndex.get(name)]) || 0);
    const trains = !method.fight ? method.skill : group === "ranged" && rangedOpen(profile, level) ? "ranged" : trainingSkill(profile, xp, method);
    if (!trains) return null;
    profile.lw.doing = { kind: "work", key: method.key, trains, label: method.activity, left: rand(...JOB_MINUTES), startedAt: nowMs, xp: 0 };
    return method.activity;
  }

  // Kofi, 2026-11-27 22:35 ("g.e feels empty now"): a bot that comes into the game beside a player (near mode) goes back
  // to the job it had, at the same place, so a place a player has visited keeps its people. Until now it took a new job
  // when it left, often somewhere else, and a restart with bots in the game scattered them the same way: the Grand
  // Exchange went from 23 background jobs to 2 in an hour of visits and restarts. Progressive's near mode keeps the job
  // on the profile (lwResume) as the bot comes in; it is taken up here at logout (capture) or, after a restart, at
  // the bot's next background step.
  function resumeJob(profile, nowMs) {
    const job = profile?.lwResume;
    if (!job || !profile.lw) return false;
    delete profile.lwResume;
    const method = job.kind === "work" ? methods.find((each) => each.key === job.key) : null;
    if (!method) return false;
    // (Not a job it can no longer do: a Hardcore that died and started over while it was in the game.)
    if (!method.fight && levelFor(Number((profile.xp ?? [])[skillIndex.get(method.skill)]) || 0) < method.level) return false;
    profile.lw.doing = { kind: "work", key: job.key, trains: job.trains, label: job.label, left: Math.max(10, Number(job.left) || 20), startedAt: nowMs, xp: 0 };
    if (Array.isArray(job.at)) {
      profile.lw.doing.at = [Number(job.at[0]), Number(job.at[1]), Number(job.at[2]) || 0];
      profile.lw.doing.atV = 4;
      profile.lw.doing.walk = false;
      profile.lw.lastPlace = profile.lw.doing.at;
    }
    return true;
  }

  function pickJob(profile, nowMs) {
    const lw = profile.lw;
    const next = nextQuest(profile);
    lw.questGoal = next?.missing?.length ? Object.fromEntries(next.missing.filter(([kind]) => skillIndex.has(kind) || kind === "combat")) : null;
    const diary = nextDiary(profile);
    lw.diaryGoal = diary.goal;
    barrowsGloves(profile);
    // Server custom (kofi, 2026-11-25 23:45): the job a member came into the Living World for (Tick Perfect's stints).
    if (lw.trip && !lw.trip.picked) {
      lw.trip.picked = true;
      const order = { boss: ["boss", "quest", "gather"], quest: ["quest", "boss", "gather"], gather: ["gather", "boss", "quest"],
        farm: ["farm", "gather", "quest"] }[lw.trip.intent] ?? [];
      for (const want of order) {
        let job = null;
        try {
          if (want === "boss") job = bossingOf()?.pick(profile, nowMs, { force: true }) ?? null;
          else if (want === "gather" || want === "farm") job = choresOf()?.pick(profile, nowMs, { force: true, farm: want === "farm" }) ?? null;
          else if (want === "quest" && next && !next.missing.length) {
            job = { kind: "quest", key: next.entry.key, points: next.entry.points, label: `Questing: ${next.entry.name}`, left: rand(...QUEST_MINUTES_MEMBERS), startedAt: nowMs, xp: 0 };
          }
        } catch (error) {
          log("living_trip_pick_failed", { error: String(error?.message ?? error) });
        }
        if (job) {
          lw.doing = job;
          lw.trip.job = want;
          return true;
        }
      }
    }
    // A PK trip (living/Pking.Living.js): the likeliest job for a PKer, never the only one. For any bot strong enough,
    // now and then, a trip to the Revenant Caves (kind "wild") comes from the same call.
    let pkTrip = null;
    try { pkTrip = pkingOf()?.pick(profile, nowMs) ?? null; } catch (error) { log("living_pk_pick_failed", { error: String(error?.stack ?? error) }); }
    if (pkTrip) {
      lw.doing = pkTrip;
      return true;
    }
    // A gambling trip to the Grand Exchange, by its gambling personality (living/Gambling.Living.js).
    let bet = null;
    try { bet = gamblingOf()?.pick(profile, nowMs) ?? null; } catch (error) { log("living_gambling_pick_failed", { error: String(error?.message ?? error) }); }
    if (bet) {
      lw.doing = bet;
      return true;
    }
    if (diary.ready && Math.random() < DIARY_CHANCE) {
      const { area, tier, name } = diary.ready;
      lw.doing = { kind: "diary", key: `${area}:${tier}`, label: `Achievement diary: ${name} ${tier}`, left: rand(...DIARY_MINUTES), startedAt: nowMs, xp: 0 };
      return true;
    }
    // Server custom (kofi, 2026-11-25): quests a boss it's close to is locked behind come sooner (Bossing.Living.js).
    let questChance = QUEST_CHANCE;
    try { questChance = bossingOf()?.questChance?.(profile, next?.entry) ?? QUEST_CHANCE; } catch { questChance = QUEST_CHANCE; }
    if (next?.rush) questChance = Math.max(questChance, 0.9);
    if (next && !next.missing.length && Math.random() < questChance) {
      const span = next.entry.minutes ?? QUEST_MINUTES_MEMBERS;
      lw.doing = { kind: "quest", key: next.entry.key, points: next.entry.points, label: `Questing: ${next.entry.name}`, left: rand(...span), startedAt: nowMs, xp: 0 };
      return true;
    }
    if (false) {
      const quests = questChoices(profile);
      if (quests.length) {
        quests.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
        const script = quests[Math.floor(Math.random() * Math.min(3, quests.length))];
        const cost = isIron(profile) ? 0 : Math.max(0, Math.ceil(Number(questEngine().costOf?.(script) ?? 0)));
        if (cost > 0) {
          lw.items[COINS] = Math.max(0, (Number(lw.items[COINS]) || 0) - cost);
          lw.gain.items[COINS] = (Number(lw.gain.items[COINS]) || 0) - cost;
        }
        const minutes = rand(...QUEST_MINUTES);
        lw.doing = { kind: "quest", key: script.key, label: `Questing: ${script.name ?? pretty(script.key)}`, left: minutes, startedAt: nowMs, xp: 0 };
        return true;
      }
    }
    const chore = choresOf()?.pick(profile, nowMs) ?? null;
    if (chore) {
      lw.doing = chore;
      return true;
    }
    let bossJob = null;
    try { bossJob = bossingOf()?.pick(profile, nowMs) ?? null; } catch (error) { log("living_bossing_pick_failed", { error: String(error?.stack ?? error) }); }
    if (bossJob) {
      lw.doing = bossJob;
      return true;
    }
    let minigameJob = null;
    try { minigameJob = minigamesOf()?.pick(profile, nowMs) ?? null; } catch (error) { log("living_minigames_pick_failed", { error: String(error?.stack ?? error) }); }
    if (minigameJob) {
      lw.doing = minigameJob;
      return true;
    }
    const choices = workChoices(profile);
    if (!choices.length) {
      lw.doing = { kind: "idle", label: "Resting at a bank (nothing it can do)", left: 10, startedAt: nowMs, xp: 0 };
      return true;
    }
    let roll = Math.random() * choices.reduce((sum, choice) => sum + choice.weight, 0);
    const choice = choices.find((entry) => (roll -= entry.weight) < 0) ?? choices[0];
    // Its best earner when short of coins, or what makes the inputs an ironman is short of: the first of the three.
    const first = choice.methods[0];
    const directed = choice.poor || (choice.wanted?.size > 0 && first.output !== null && choice.wanted.has(first.output));
    const method = directed ? first : choice.methods[Math.floor(Math.random() * choice.methods.length)];
    const lacking = choice.supply?.get(method);
    if (lacking) {
      let ok = false;
      try {
        ok = buySupplies(profile, method, lacking);
      } catch (error) {
        log("living_supplies_failed", { bot: profile.name, error: String(error?.message ?? error) });
      }
      if (!ok) {
        lw.doing = { kind: "idle", label: "Between jobs", left: 5, startedAt: nowMs, xp: 0 };
        return true;
      }
    }
    const trains = trainingSkill(profile, profile.xp ?? [], method);
    if (!trains) {
      lw.doing = { kind: "idle", label: "Between jobs", left: 5, startedAt: nowMs, xp: 0 };
      return true;
    }
    lw.doing = { kind: "work", key: method.key, trains, label: method.activity, left: rand(...JOB_MINUTES), startedAt: nowMs, xp: 0 };
    return true;
  }

  // --- playing the time ---
  function addXp(profile, name, amount) {
    const index = skillIndex.get(name);
    if (index === undefined || !(amount > 0)) return 0;
    profile.xp ??= [];
    const before = Number(profile.xp[index]) || 0;
    const allowed = builds ? Math.min(amount, builds.room(profile, name, before)) : amount;
    const after = Math.min(XP_CAP, before + allowed);
    const added = after - before;
    if (added <= 0) return 0;
    profile.xp[index] = Math.floor(after);
    profile.lw.gain.xp[index] = (Number(profile.lw.gain.xp[index]) || 0) + added;
    return added;
  }
  const addItem = (lw, id, amount) => {
    if (!amount) return;
    lw.items[id] = Math.max(0, (Number(lw.items[id]) || 0) + amount);
    lw.gain.items[id] = (Number(lw.gain.items[id]) || 0) + amount;
  };

  function play(profile, minutes, nowMs) {
    const lw = profile.lw;
    let left = minutes;
    let guard = 0;
    while (left > 0.01 && guard++ < 20) {
      if (!lw.doing && resumeJob(profile, nowMs)) { /* back at the job it had before it came into the game */ }
      else if (!lw.doing || lw.doing.left <= 0.01) pickJob(profile, nowMs);
      const doing = lw.doing;
      const used = Math.min(left, doing.left);
      doing.left -= used;
      left -= used;
      lw.gain.minutes += used;
      lw.total.minutes += used;
      if (doing.kind === "work") {
        const method = methods.find((entry) => entry.key === doing.key);
        if (!method) {
          doing.left = 0;
          continue;
        }
        const level = levelFor(Number(profile.xp?.[skillIndex.get(doing.trains)]) || 0);
        const speed = EFFICIENCY * (1 + Math.min(0.4, Math.max(0, level - method.level) / 50));
        let actions = Math.floor(used * TICKS_PER_MINUTE / method.ticks * speed + Math.random());
        for (const [id, amount] of method.inputs) actions = Math.min(actions, Math.floor((Number(lw.items[id]) || 0) / amount));
        if (actions <= 0) {
          doing.left = 0;
          continue;
        }
        for (const [id, amount] of method.inputs) addItem(lw, id, -amount * actions);
        let gained = addXp(profile, doing.trains, method.xp * actions);
        if (method.hpXp) gained += addXp(profile, "hitpoints", method.hpXp * actions);
        // Kofi, 2026-11-26 03:19: "with hunter also have them drop anything that isnt chinchompas": a hunter's catch that
        // isn't a chinchompa is dropped (the XP is what it was after); chinchompas are kept for chinning.
        if (method.output !== null && !(method.skill === "hunter" && !CHINCHOMPA_IDS.has(method.output))) addItem(lw, method.output, method.makes * actions);
        for (const [id, amount] of method.loot) addItem(lw, id, amount * actions);
        doing.xp += gained;
        lw.total.xp += gained;
      } else if (doing.kind === "chore") {
        const gained = choresOf()?.work(profile, doing, used) ?? 0;
        doing.xp += gained;
        lw.total.xp += gained;
      } else if (doing.kind === "boss" || doing.kind === "slayer") {
        let gained = 0;
        try { gained = bossingOf()?.work(profile, doing, used) ?? 0; } catch (error) { doing.left = 0; log("living_bossing_work_failed", { error: String(error?.stack ?? error) }); }
        doing.xp += gained;
        lw.total.xp += gained;
      } else if (doing.kind === "minigame") {
        let gained = 0;
        try { gained = minigamesOf()?.work(profile, doing, used) ?? 0; } catch (error) { doing.left = 0; log("living_minigames_work_failed", { error: String(error?.stack ?? error) }); }
        doing.xp += gained;
        lw.total.xp += gained;
      } else if (doing.kind === "pk" || doing.kind === "wild") {
        // (A PK trip, or another Wilderness job of Pking.Living.js: the Revenant Caves.)
        let gained = 0;
        try { gained = pkingOf()?.work(profile, doing, used, nowMs) ?? 0; } catch (error) { doing.left = 0; log("living_pk_work_failed", { error: String(error?.stack ?? error) }); }
        doing.xp += gained;
        lw.total.xp += gained;
      } else if (doing.kind === "gamble" && doing.left <= 0.01) {
        // A player is at the Grand Exchange: the bet is not played here, the bot waits a few minutes for room in the game.
        let wait = false;
        try { wait = gamblingOf()?.waits(profile, doing) === true; } catch { wait = false; }
        if (wait) doing.left = 1;
      }
      if (doing.left <= 0.01) finish(profile, nowMs);
    }
    profile.total = totalOf(profile.xp ?? []);
    profile.combat = combatOf(profile.xp ?? []);
  }

  /**
   * Kofi, 2026-11-25: "if a bot needs to do a big sale, upgrade or shopping trip at g.e have them be swapped with a bot
   * to the live world". A normal bot (the GE isn't for ironmen) whose background work left it a big sale (its gains worth
   * GE_SALE gp or more) or new gear to buy (its total level up GE_UPGRADE_LEVELS since its last live session, or coins
   * for upgrades) wants to go live: Progressive brings it in first, swapping out a live bot that has played a while.
   */
  const GE_SALE = 300000;
  const GE_UPGRADE_LEVELS = 15;
  const GE_COINS = 1000000;
  const priceOf = (id) => Math.max(0, Number(core.ItemDefinition?.forId?.(id)?.getGuidePrice?.() ?? 0) || 0);
  function checkWantsLive(profile) {
    const lw = profile.lw;
    if (!lw || profile.mode || profile.special) return;
    let value = 0;
    for (const [key, amount] of Object.entries(lw.gain?.items ?? {})) if (amount > 0 && Number(key) !== COINS) value += priceOf(Number(key)) * amount;
    const levels = (Number(profile.total) || 0) - (Number(lw.totalAtCapture) || Number(profile.total) || 0);
    const coins = Number(lw.items?.[COINS]) || 0;
    const reason = value >= GE_SALE ? `a big sale at the GE (${Math.round(value / 1000).toLocaleString("en-GB")}k of gains)`
      : levels >= GE_UPGRADE_LEVELS ? `gear upgrades at the GE (+${levels} total levels)`
        : coins >= GE_COINS && levels >= 5 ? "shopping at the GE" : null;
    if (reason && lw.wantsLive !== reason) {
      if (!lw.wantsLive) push("ge", nameOf(profile), `Wants to go live for ${reason}`);
      lw.wantsLive = reason;
    }
  }
  /** Why a background bot wants to go live (a GE trip), or null. */
  const wantsLive = (profile) => profile?.lw?.wantsLive ?? null;

  // Kofi (2026-11-27): "allow them to sell what they arent gonna use or need in the living world too". At the end of
  // each background job a bot that is not an ironman sells, at 98% of the guide price, what it has got in the
  // background and has no use for. Kept: its tools; one of every piece of combat, boss and Slayer gear (stacks of
  // ammunition whole); SELL_KEEP_INPUT of anything a training method uses up (SELL_KEEP_STACK of a stackable one), so
  // its own logs, ore, bars, fish and runes still feed its skilling; potions, bones, seeds, clues and keys; a stock of
  // food; and anything untradeable or with no price. Only background gains are sold, never what it logged out with.
  const SELL_KEEP_INPUT = 500;
  const SELL_KEEP_STACK = 5000;
  const SELL_KEEP_FOOD = 200;
  const SELL_NEVER = /(cannon|chinchompa|potion|brew|restore|bones$|ashes$|seed$|seeds$|sapling|clue scroll|casket|key$|totem|tokkul|splinters|essence$|talisman|tiara|teleport|tablet)/i;
  const SELL_FOOD = /^(shrimps|anchovies|sardine|herring|mackerel|trout|cod|pike|salmon|tuna|lobster|bass|swordfish|monkfish|shark|anglerfish|karambwan|manta ray|dark crab|cooked chicken|cooked meat)$/i;
  let sellSets = null;
  function sellKeeps() {
    if (sellSets) return sellSets;
    const inputs = new Set();
    const tools = new Set(starterTools);
    const gear = new Set();
    for (const method of methods) {
      for (const [id] of method.inputs) inputs.add(id);
      for (const id of method.tools) tools.add(id);
    }
    try {
      const tiers = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "definitions", "bot-combat-gear.json"), "utf8")).combat_training ?? {};
      for (const list of Object.values(tiers)) {
        for (const tier of Array.isArray(list) ? list : []) {
          for (const name of [...(tier.weapons ?? []), ...(tier.ammo ?? []), ...Object.values(tier.armour ?? {}).flat()]) {
            const id = name ? itemId(name) : null;
            if (id !== null) gear.add(id);
          }
        }
      }
    } catch {
      // the boss and Slayer lists below still count
    }
    const request = { ids: [] };
    try { api?.emitCustomEvent?.("living:keep-ids", request); } catch { /* none added */ }
    for (const id of request.ids) if (Number.isInteger(id)) gear.add(id);
    // What a capture records beyond coins, inputs and tools (helmets, rings, defenders): kept whole.
    const special = new Set([...watched].filter((id) => id !== COINS && !inputs.has(id) && !tools.has(id)));
    // Not kept until the add-ons had loaded their lists (they load a while after the start).
    if (request.ids.length === 0) return { inputs, tools, gear, special, early: true };
    sellSets = { inputs, tools, gear, special };
    return sellSets;
  }
  function sellSpare(profile) {
    const lw = profile.lw;
    if (!lw?.gain?.items || isIron(profile) || profile.special) return;
    const sets = sellKeeps();
    if (sets.early) return;
    // A PKer's sets are not for sale (living/Pking.Living.js keepOf: item id -> how many it keeps).
    let pkKeep = null;
    try { pkKeep = pkingOf()?.keepOf(profile) ?? null; } catch { pkKeep = null; }
    let coins = 0;
    let kinds = 0;
    let best = null;
    for (const [key, gained] of Object.entries(lw.gain.items)) {
      const id = Number(key);
      const owned = Number(lw.items[id]) || 0;
      if (id === COINS || !(gained > 0) || owned <= 0 || sets.tools.has(id) || sets.special.has(id) || !tradeable(id)) continue;
      const definition = core.ItemDefinition?.forId?.(id);
      const name = String(definition?.getName?.() ?? "");
      const price = priceOf(id);
      if (price <= 0 || !name || SELL_NEVER.test(name)) continue;
      const stackable = definition?.isStackable?.() === true;
      const keep = sets.gear.has(id) ? (stackable ? SELL_KEEP_STACK : 1)
        : sets.inputs.has(id) ? (stackable ? SELL_KEEP_STACK : SELL_KEEP_INPUT)
          : SELL_FOOD.test(name) ? SELL_KEEP_FOOD : 0;
      const spare = Math.floor(Math.min(gained, owned - Math.max(keep, pkKeep?.get(id) ?? 0)));
      if (spare <= 0) continue;
      const got = Math.floor(price * spare * 0.98);
      if (got <= 0) continue;
      addItem(lw, id, -spare);
      coins += got;
      kinds++;
      if (!best || got > best[1]) best = [`${spare} x ${name}`, got];
    }
    if (coins <= 0) return;
    addItem(lw, COINS, coins);
    lw.sold = (Number(lw.sold) || 0) + coins;
    if (coins >= 20000) {
      log("living_world_sold", { bot: profile.name, coins, kinds, most: best?.[0] });
      hub.addLog?.(profile, `Sold ${kinds} kind${kinds === 1 ? "" : "s"} of items it had no use for: ${coins.toLocaleString("en-GB")} coins (most from ${best?.[0]}; Living World)`);
    }
  }

  function finish(profile, nowMs) {
    const lw = profile.lw;
    const doing = lw.doing;
    if (!doing) return;
    // Where this job was (on land): its next job's walk starts from here.
    if (Array.isArray(doing.at) && !doing.sea) lw.lastPlace = doing.at;
    try {
      sellSpare(profile);
    } catch (error) {
      log("living_world_sell_failed", { bot: profile?.name, error: String(error?.message ?? error) });
    }
    try {
      checkWantsLive(profile);
    } catch {
      // checked again at its next job
    }
    if (doing.kind === "quest") {
      if (!lw.quests.includes(doing.key)) {
        lw.quests.push(doing.key);
        lw.gain.quests.push(doing.key);
        lw.qp += Number(doing.points ?? questGuide().find((entry) => entry.key === doing.key)?.points ?? 1) || 1;
        lw.total.quests++;
        push("quest", nameOf(profile), `Completed ${doing.label.replace(/^Questing: /, "")} in the background`);
        hub.addLog?.(profile, `Completed ${doing.label.replace(/^Questing: /, "")} (Living World)`);
      }
    } else if (doing.kind === "diary") {
      const [area, tier] = String(doing.key).split(":");
      lw.diaries ??= {};
      if (!(lw.diaries[area] ??= []).includes(tier)) {
        lw.diaries[area].push(tier);
        (lw.gain.diaries ??= []).push([area, tier]);
        push("diary", nameOf(profile), `Completed the ${doing.label.replace(/^Achievement diary: /, "")} diary in the background`);
        hub.addLog?.(profile, `Completed the ${doing.label.replace(/^Achievement diary: /, "")} diary (Living World)`);
      }
    } else if (doing.kind === "chore" && (doing.units ?? 0) > 0) {
      lw.gain.jobs++;
      const text = choresOf()?.describe(doing) ?? doing.label;
      push("job", nameOf(profile), `${text}, +${Math.floor(doing.xp).toLocaleString("en-GB")} XP`);
      hub.addLog?.(profile, `${text} (Living World)`);
    } else if (doing.kind === "boss" || doing.kind === "slayer") {
      let text = null;
      try { text = bossingOf()?.finish(profile, doing) ?? null; } catch { text = null; }
      if (text) {
        lw.gain.jobs++;
        push("job", nameOf(profile), text);
      }
    } else if (doing.kind === "minigame") {
      let text = null;
      try { text = minigamesOf()?.finish(profile, doing) ?? null; } catch (error) { text = null; log("living_minigames_finish_failed", { error: String(error?.stack ?? error) }); }
      if (text) {
        lw.gain.jobs++;
        push("job", nameOf(profile), text);
        hub.addLog?.(profile, `${text} (Living World)`);
      }
    } else if (doing.kind === "pk" || doing.kind === "wild") {
      let text = null;
      try { text = pkingOf()?.finish(profile, doing, nowMs) ?? null; } catch (error) { text = null; log("living_pk_finish_failed", { error: String(error?.stack ?? error) }); }
      if (text) {
        lw.gain.jobs++;
        push("job", nameOf(profile), text);
      }
    } else if (doing.kind === "gamble") {
      let text = null;
      try { text = gamblingOf()?.finish(profile, doing, nowMs) ?? null; } catch (error) { text = null; log("living_gambling_finish_failed", { error: String(error?.stack ?? error) }); }
      if (text) push("job", nameOf(profile), text);
    } else if (doing.kind === "work" && doing.xp > 0) {
      lw.gain.jobs++;
      push("job", nameOf(profile), `${doing.label}: +${Math.floor(doing.xp).toLocaleString("en-GB")} ${pretty(doing.trains)} XP`);
    }
    lw.doing = null;
  }

  /**
   * Kofi, 2026-11-27 22:26-22:27 (Zezima): "implement him going to bosses in the live world", "when he gets to the boss
   * let him enter the living world to kill it". He walks to the boss in the game (Auto-bossing's trip), logs out at its
   * lair (lw.trip.boss), and that one boss trip is played here; nothing else, he is never in the background otherwise.
   * When it is over (lw.trip.over) Progressive brings him back into the game, where his kills, loot and XP are written
   * to his account like any other background gain.
   */
  function playBossTrip(profile, minutes, nowMs) {
    const lw = profile.lw;
    const trip = lw?.trip;
    if (!trip || trip.over) return;
    lw.gain ??= emptyGain();
    lw.total ??= { xp: 0, quests: 0, minutes: 0 };
    if (!trip.picked) {
      trip.picked = true;
      let job = null;
      try { job = bossingOf()?.startFor?.(profile, trip.boss, nowMs) ?? null; } catch (error) { log("living_boss_trip_start_failed", { bot: profile.name, error: String(error?.stack ?? error) }); }
      if (!job) {
        trip.over = true;
        trip.failed = true;
        log("living_boss_trip_refused", { bot: profile.name, boss: trip.boss ?? null });
        return;
      }
      lw.doing = job;
      log("living_boss_trip_started", { bot: profile.name, boss: trip.boss, label: job.label, minutes: Math.round(job.left) });
    }
    const doing = lw.doing;
    if (!doing || doing.kind !== "boss") {
      trip.over = true;
      return;
    }
    const used = Math.min(minutes, doing.left);
    doing.left -= used;
    lw.gain.minutes += used;
    lw.total.minutes += used;
    let gained = 0;
    try { gained = bossingOf()?.work(profile, doing, used) ?? 0; } catch (error) { doing.left = 0; log("living_bossing_work_failed", { error: String(error?.stack ?? error) }); }
    doing.xp += gained;
    lw.total.xp += gained;
    if (doing.left <= 0.01) {
      trip.result = { kills: Number(doing.kills) || 0, deaths: Number(doing.deaths) || 0, xp: Math.floor(Number(doing.xp) || 0), failed: doing.failed === true };
      finish(profile, nowMs);
      trip.over = true;
      log("living_boss_trip_over", { bot: profile.name, boss: trip.boss, ...trip.result });
    }
  }

  // Server custom (kofi, 2026-11-25): a background bot whose own training takes it to the members total level (200) is
  // announced like a live one (Progressive's broadcastMembersUnlocked), once (profile.membersUnlocked). One already past it
  // (the starter boost, or before this) is marked without a broadcast; at most 3 broadcasts a minute, the rest marked quietly.
  const membersBroadcasts = [];
  function membersReached(profile, before, nowMs) {
    if (profile.membersUnlocked === true || profile.mode === "hardcore" && profile.resetting) return;
    const needed = membersTotal();
    const total = Number(profile.total) || totalOf(profile.xp ?? []);
    if (total < needed) return;
    profile.membersUnlocked = true;
    if (before >= needed) return;
    while (membersBroadcasts.length && nowMs - membersBroadcasts[0] > MINUTE_MS) membersBroadcasts.shift();
    hub.addLog?.(profile, `Reached ${needed} total level: members land unlocked (Living World)`);
    if (membersBroadcasts.length >= 3) return;
    membersBroadcasts.push(nowMs);
    try {
      hub.broadcastMembersUnlocked?.({ getDisplayName: () => nameOf(profile) }, profile, needed);
    } catch {
      // the flag is set either way
    }
  }

  let cursor = 0;
  const boostAsked = new WeakSet();
  let stepCost = { at: Date.now(), steps: 0, looked: 0, worked: 0, ms: 0, boost: 0, place: 0, placed: 0, kinds: {}, worst: [0, "", "", ""] };
  function step(nowMs = Date.now()) {
    if (settings.enabled === false || !methods.length) return;
    const started = performanceNow();
    const profiles = allProfiles();
    if (!profiles.length) return;
    let looked = 0;
    let worked = 0;
    let savesRead = 0;
    const benchFrom = Math.max(0, Math.floor(Number(config?.living?.playAccounts) || 0));
    const benchBots = (roster.bots ?? []).length;
    while (looked < profiles.length && worked < STEP_MAX_PROFILES && performanceNow() - started < STEP_BUDGET_MS) {
      const profile = profiles[cursor % profiles.length];
      cursor = (cursor + 1) % profiles.length;
      looked++;
      // Benched (kofi, 28 Nov 02:31: "just cut the roster its okay", "we will find a fix for it in the future"): accounts
      // past living.playAccounts in the bots list are not played, but for the born PKers. Nothing is deleted.
      if (benchFrom > 0 && cursor > benchFrom && cursor <= benchBots && !profile?.pk?.cast) continue;
      if (!inBackground(profile, nowMs)) continue;
      // Not fresh, or light: read its save (one a step: a save read is the costly part), else light.
      // (Also one captured before diaries were tracked: its save says which tiers it has done.)
      if (!fresh(profile) || ((profile.lw?.light || profile.lw?.diaries === undefined) && !profile.lw.saveTried)) {
        if (!savesRead) {
          savesRead++;
          if (!captureFromSave(profile, nowMs)) {
            if (!fresh(profile)) makeLight(profile, nowMs);
            profile.lw.saveTried = true;
          }
        } else if (!fresh(profile)) {
          continue; // its turn to read comes
        }
      }
      const lw = profile.lw;
      lw.gain ??= emptyGain();
      lw.total ??= { xp: 0, quests: 0, minutes: 0 };
      // (A job's place left in lastAt by the 27 Nov mistake goes where it belongs; this step is skipped, the next is normal.)
      if (Array.isArray(lw.lastAt)) {
        lw.lastPlace = lw.lastAt;
        lw.lastAt = nowMs;
      }
      // From the end of its break (or its logout) at the earliest.
      const from = Math.max(lw.lastAt ?? nowMs, profile.restUntil ?? 0);
      const elapsed = nowMs - from;
      if (elapsed > GAP_MS) {
        lw.lastAt = nowMs;
        continue;
      }
      if (elapsed < MIN_STEP_MS) continue;
      lw.lastAt = nowMs;
      try {
        // The starter boost (Progressive's paperBoost): claimed and planned here for a bot that hasn't logged in yet.
        const boostFrom = performanceNow();
        // (28 Nov 02:40: for a bot with no boost, Progressive's claim reads the whole bots list to count the boosts given,
        // about 1.5 ms, and it did so at every turn of every such bot: two thirds of the step. Such a bot is asked once
        // a start; one with a boost still to put on paper is asked as before.)
        const boostState = profile.randomBoost;
        if (boostState ? boostState.pending && !boostState.paper : !boostAsked.has(profile)) {
          boostAsked.add(profile);
          options.beforeWork?.(profile);
        }
        stepCost.boost += performanceNow() - boostFrom;
        const totalBefore = Number(profile.total) || totalOf(profile.xp ?? []);
        const kindBefore = String(profile.lw?.doing?.kind ?? "none");
        const playFrom = performanceNow();
        play(profile, elapsed / MINUTE_MS, nowMs);
        const playMs = performanceNow() - playFrom;
        const cost = (stepCost.kinds[kindBefore] ??= [0, 0, 0]);
        cost[0]++; cost[1] += playMs; if (playMs > cost[2]) cost[2] = playMs;
        if (playMs > stepCost.worst[0]) stepCost.worst = [playMs, kindBefore, String(profile.lw?.doing?.kind ?? "none"), String(profile.lw?.doing?.key ?? "")];
        membersReached(profile, totalBefore, nowMs);
        // Its job's place, and its walk there from its last job's place, are worked out as the job starts, whether or
        // not a player is on (setPlacer: Progressive's near mode), so bots are already on their way when a player logs in.
        if (placer && profile.lw?.doing && profile.lw.doing.at === undefined) {
          const placeFrom = performanceNow();
          try {
            placeOf(profile, placer(nowMs));
          } catch (error) {
            log("living_near_place_failed", { bot: nameOf(profile), error: String(error?.message ?? error) });
          }
          stepCost.place += performanceNow() - placeFrom;
          stepCost.placed++;
        }
      } catch (error) {
        lw.doing = null;
        problem(nameOf(profile), `background work failed: ${error?.message ?? error}`);
      }
      worked++;
    }
    // Once a minute, what the step cost (28 Nov 02:20: the background work thinned out to about 125 bots a minute some
    // minutes after each start; this line says how many were looked at and played, and which kind of job took the time).
    stepCost.steps++; stepCost.looked += looked; stepCost.worked += worked; stepCost.ms += performanceNow() - started;
    if (nowMs - stepCost.at >= MINUTE_MS) {
      log("living_step_cost", { steps: stepCost.steps, looked: stepCost.looked, played: stepCost.worked, ms: Math.round(stepCost.ms), boostMs: Math.round(stepCost.boost), placeMs: Math.round(stepCost.place), placed: stepCost.placed,
        kinds: Object.fromEntries(Object.entries(stepCost.kinds).map(([kind, [count, ms, peak]]) => [kind, [count, Math.round(ms), Math.round(peak)]])),
        worst: [Math.round(stepCost.worst[0]), ...stepCost.worst.slice(1)] });
      stepCost = { at: nowMs, steps: 0, looked: 0, worked: 0, ms: 0, boost: 0, place: 0, placed: 0, kinds: {}, worst: [0, "", "", ""] };
    }
    // PKing: who has left the Wilderness, the standing high-risk pair and Oda (every 15 s; living/Pking.Living.js tick).
    try { pkingOf()?.tick(nowMs); } catch (error) { log("living_pk_tick_failed", { error: String(error?.stack ?? error) }); }
    // Zezima inside a boss's lair (his boss trips): he is not one of the lists stepped above, so his trip is played here.
    try {
      const zezima = roster.zezima;
      if (zezima?.bossTrip?.phase === "inside" && zezima.lw?.trip && !zezima.lw.trip.over && !isLive(zezima)) {
        const lw = zezima.lw;
        const elapsed = nowMs - (Number(lw.lastAt) || nowMs);
        if (elapsed > GAP_MS || elapsed < 0) lw.lastAt = nowMs;
        else if (elapsed >= MIN_STEP_MS) {
          lw.lastAt = nowMs;
          playBossTrip(zezima, elapsed / MINUTE_MS, nowMs);
        }
      }
    } catch (error) {
      log("living_boss_trip_failed", { error: String(error?.stack ?? error) });
    }
    // (Its own 2 ms each step: behind the background work it hardly ever ran, so ::wd counted 75 bots after an hour.)
    {
      try {
        scanWealth(nowMs, performanceNow(), savesRead ? 1 : WEALTH_READS);
      } catch {
        // next step
      }
    }
    const spent = performanceNow() - started;
    stats.steps++;
    stats.stepMs += spent;
    stats.peakMs = Math.max(stats.peakMs, spent);
  }
  const performanceNow = () => Number(process.hrtime.bigint()) / 1e6;

  // --- apply (login) ---
  function setXp(manager, skill, xp) {
    const level = levelFor(xp);
    try {
      manager.setCurrentLevel(skill, Math.max(level, Number(manager.getCurrentLevel?.(skill)) || 0), false);
    } catch {
      // keeps its current level
    }
    if (typeof manager.setMaxLevels === "function") manager.setMaxLevels(skill, level, false);
    else manager.setMaxLevel?.(skill, level, false);
    if (typeof manager.setExperience === "function") manager.setExperience(skill, xp);
    else manager.setExperiences?.(skill, xp, false);
  }

  function apply(record) {
    const profile = record.profile;
    const player = record.player;
    const lw = profile?.lw;
    if (!lw?.gain || !player) return;
    const gain = lw.gain;
    gain.id ??= `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    if (player.getAttribute?.(APPLIED_GAIN) === gain.id) {
      lw.gain = emptyGain();
      lw.doing = null;
      lw.wantsLive = null;
      return;
    }
    const xpTotal = Object.values(gain.xp).reduce((sum, value) => sum + (Number(value) || 0), 0);
    if (!(xpTotal > 0) && !gain.quests.length && !(gain.diaries ?? []).length && !Object.keys(gain.items).length) {
      lw.doing = null;
      lw.wantsLive = null;
      return;
    }
    try {
      const EarnedGear = require("../../lib/EarnedGear.PlayerBots");
      const manager = player.getSkillManager();
      for (const [index, amount] of Object.entries(gain.xp)) {
        const skill = skillByIndex.get(Number(index));
        if (!skill || !(amount > 0)) continue;
        const now = Number(manager.getExperience(skill)) || 0;
        setXp(manager, skill, Math.min(XP_CAP, Math.floor(now + amount)));
      }
      manager.updateSkills?.();
      let itemsIn = 0;
      for (const [key, amount] of Object.entries(gain.items)) {
        const id = Number(key);
        if (amount > 0) {
          EarnedGear.putAway(player, id, Math.floor(amount));
          itemsIn += amount;
        } else if (amount < 0) {
          EarnedGear.takeSome(player, id, Math.floor(-amount));
        }
      }
      // Kofi, 2026-11-27 17:55 ("these seem to keep spawning at the g.e", Mithril seeds, Gold bars and Diamonds on the
      // floor): a quest's own reward code drops what doesn't fit the bag at the player's feet (Waterfall Quest: 2
      // diamonds, 2 gold bars, 40 mithril seeds), so a bot that came in with a full bag left its reward on the floor
      // where it logged in: the Grand Exchange for a GE visitor. Whatever lands on the ground under its name while its
      // background progress is written (quests, diary tiers, boss unlocks) goes to its bank instead.
      const groundManager = core.ItemOnGroundManager ?? api.getItemOnGroundManager?.() ?? null;
      const groundOwned = () => {
        try {
          return groundManager?.ownedBy?.(player.getUsername?.()) ?? [];
        } catch {
          return [];
        }
      };
      const groundBefore = new Set(groundOwned());
      const done = [];
      const byKey = new Map(registered().map((quest) => [quest.key, quest]));
      for (const key of gain.quests) {
        const quest = byKey.get(key);
        if (!quest) continue;
        if (!quest.isComplete(player)) quest.complete?.(player, { scroll: false, announce: false });
        if (quest.isComplete(player)) done.push(key);
      }
      // Diary tiers done in the background: every task, then the reward claimed (to the bank; lamps are rubbed later).
      let diaryTiers = 0;
      for (const [area, tier] of gain.diaries ?? []) {
        const diary = Diaries?.BY_KEY?.get(area);
        if (!diary?.tiers?.[tier]) continue;
        for (const task of diary.tiers[tier].tasks) DiaryProgress.completeTask(player, diary, task.key, { silent: true });
        if (DiaryProgress.isTierComplete(player, diary, tier) && !DiaryProgress.claimedTiers(player, diary).has(tier)) {
          for (const id of diary.tiers[tier].rewardItems ?? []) EarnedGear.putAway(player, id, 1);
          DiaryProgress.claimTier(player, diary, tier);
        }
        diaryTiers++;
      }
      try { bossingOf()?.applyLogin(record); } catch (error) { log("living_bossing_login_failed", { error: String(error?.stack ?? error) }); }
      // Rewards that overflowed to the floor just now: off the ground and into its bank.
      try {
        let swept = 0;
        const kinds = [];
        for (const dropped of groundOwned()) {
          if (groundBefore.has(dropped)) continue;
          const item = dropped.getItem?.();
          const id = item?.getId?.();
          const amount = Math.floor(Number(item?.getAmount?.()) || 0);
          if (!Number.isInteger(id) || id < 0 || amount <= 0) continue;
          groundManager.deregister(dropped);
          EarnedGear.putAway(player, id, amount);
          swept += amount;
          if (!kinds.includes(id)) kinds.push(id);
        }
        if (swept) log("living_world_rewards_banked", { bot: profile.name, items: swept, ids: kinds.slice(0, 8) });
      } catch (error) {
        log("living_world_rewards_sweep_failed", { bot: profile.name, error: String(error?.message ?? error) });
      }
      player.setAttribute?.(APPLIED_GAIN, gain.id);
      try {
        api.emitCustomEvent?.("persistence:save", { player, reason: "living-world" });
      } catch {
        // the next autosave catches it
      }
      const text = `Back from the Living World: ${Math.round(gain.minutes)} min, +${Math.floor(xpTotal).toLocaleString("en-GB")} XP`
        + `${itemsIn ? `, ${Math.floor(itemsIn).toLocaleString("en-GB")} items banked` : ""}${done.length ? `, ${done.length} quest${done.length === 1 ? "" : "s"}` : ""}`
        + `${diaryTiers ? `, ${diaryTiers} diary tier${diaryTiers === 1 ? "" : "s"}` : ""}`;
      hub.addLog?.(profile, text);
      push("in", nameOf(profile), text.replace(/^Back from the Living World: /, "Swapped in: "));
      lw.gain = emptyGain();
      lw.doing = null;
      lw.wantsLive = null;
      hub.saveRoster?.("soon");
    } catch (error) {
      problem(nameOf(profile), `couldn't put background progress on the account: ${error?.message ?? error}`);
    }
  }

  // --- ::wd ---
  function summary(filter = "all") {
    const nowMs = Date.now();
    const fits = (profile) => filter === "iron" ? SOLO_IRON.has(profile.mode) : filter === "gim" ? isGim(profile) : true;
    const profiles = allProfiles().filter(fits);
    let background = 0;
    let resting = 0;
    let waiting = 0;
    const rows = [];
    for (const profile of profiles) {
      if (isLive(profile)) continue;
      if ((profile.restUntil ?? 0) > nowMs) {
        resting++;
        continue;
      }
      if (!inBackground(profile, nowMs)) {
        waiting++;
        continue;
      }
      background++;
      const lw = profile.lw ?? {}; // a light one starts at its first step
      const pending = Object.values(lw.gain?.xp ?? {}).reduce((sum, value) => sum + (Number(value) || 0), 0);
      rows.push([nameOf(profile), kindOf(profile), lw.doing?.label ?? "Between jobs", Math.round(Math.max(0, lw.doing?.left ?? 0)),
        Math.floor(pending), lw.gain?.quests?.length ?? 0, Number(profile.total) || 0]);
    }
    rows.sort((a, b) => b[4] - a[4]);
    const hour = stats.events.filter(([at]) => nowMs - at < HOUR_MS);
    const countKind = (kind) => hour.filter(([, k]) => k === kind).length;
    const show = (name) => filter === "all" || profiles.some((profile) => nameOf(profile) === name);
    let bossingSummary = null;
    try { bossingSummary = bossingOf()?.summary?.(fits) ?? null; } catch { bossingSummary = null; }
    let minigamesSummary = null;
    try { minigamesSummary = minigamesOf()?.summary?.(fits) ?? null; } catch { minigamesSummary = null; }
    // The Wilderness (kofi, 2026-11-28: "add a wilderness section in ::wd"): Pking.Living.js summary.
    let wildernessSummary = null;
    try { wildernessSummary = pkingOf()?.summary?.(fits) ?? null; } catch { wildernessSummary = null; }
    return {
      bossing: bossingSummary,
      wilderness: wildernessSummary,
      minigames: minigamesSummary,
      caps: options.caps?.() ?? null,
      background, resting, waiting,
      engine: { avgMs: stats.steps ? Number((stats.stepMs / stats.steps).toFixed(2)) : 0, peakMs: Number(stats.peakMs.toFixed(2)), methods: methods.length },
      hour: { jobs: countKind("job"), quests: countKind("quest"), swapsIn: countKind("in"), swapsOut: countKind("out"), born: countKind("born"), ge: countKind("ge"), diaries: countKind("diary") },
      rows: rows.slice(0, 40),
      feed: [...feed].filter(([, , name]) => show(name)).reverse().slice(0, 30).map(([at, kind, name, text]) => [Math.round((nowMs - at) / 1000), kind, name, text]),
      problems: [...problems].filter(([, name]) => show(name)).reverse().slice(0, 10).map(([at, name, text]) => [Math.round((nowMs - at) / 1000), name, text]),
    };
  }

  log("living_world_ready", { methods: methods.length, watchedItems: watched.size });
  /** Server custom (kofi, 2026-11-26, watchdog): ::wd "Remove" takes items off a background bot (gone at its next swap-in). */
  function takeAway(profile, id, amount) {
    const lw = profile?.lw;
    if (!lw || !(amount > 0)) return 0;
    lw.gain ??= emptyGain();
    lw.items ??= {};
    if (lw.items[id] !== undefined) lw.items[id] = Math.max(0, (Number(lw.items[id]) || 0) - amount);
    lw.gain.items[id] = (Number(lw.gain.items[id]) || 0) - amount;
    hub.saveRoster?.();
    return amount;
  }
  /** A bot that has just logged in takes one of its pets out (Minigames.Living.js petOut). */
  const petOut = (record) => {
    try {
      minigamesOf()?.petOut(record);
    } catch (error) {
      log("living_minigames_pet_failed", { error: String(error?.message ?? error) });
    }
  };
  // Server custom (kofi, 2026-11-27, Fable watchdog): where a background bot "is" (near mode, Progressive.PlayerBots.js
  // nearTick). A skilling job's place is one of its Auto-skill sites (plugins/bots/data/autoskill-methods.json), the same
  // one for the whole job; a method with no site of its own uses a site of its skill. Bossing, Slayer, minigames, quests
  // and diaries have no place yet: those bots stay on paper. Read once, 90 s or more after start (lazy).
  // The Grand Exchange is where bank-standers gather: of a job's places it counts three times as much as its distance
  // gives it (kofi, 2026-11-27 22:35: "g.e feels empty now").
  const GE_SITE = [3164, 3487, 0];
  const WEST_BANK_SITE = [3184, 3436, 0];
  const HUB_PULL = 3;
  const GE_REASK_BEFORE = 1795819131756; // jobs placed before this (27 Nov 22:40) are asked once more, see placeOf
  let siteMaps = null;
  function loadSites() {
    const byKey = new Map();
    const bySkill = new Map();
    // What each site is: "bank" (a bank or the Grand Exchange: bank-standing jobs) or "site" (a range, furnace, anvil ...).
    const kinds = new Map();
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "data", "autoskill-methods.json"), "utf8")).methods ?? [];
      for (const method of Array.isArray(raw) ? raw : Object.values(raw)) {
        // Kofi, 2026-11-27 17:09: firemaking may be at a bank, only not inside it: such a bot comes in 8 to 11 tiles
        // from the bank's tile (Progressive.PlayerBots.js nearTick), out in the street.
        const sites = (method.sites ?? []).map((site) => site.at).filter((at) => Array.isArray(at) && at.length >= 2);
        if (!sites.length) continue;
        for (const site of method.sites ?? []) {
          if (!Array.isArray(site.at) || site.at.length < 2) continue;
          kinds.set(`${site.at[0]},${site.at[1]},${site.at[2] ?? 0}`, /bank|grand-exchange/i.test(String(site.name ?? "")) ? "bank" : "site");
        }
        byKey.set(method.id, sites);
        if (!bySkill.has(method.skill)) bySkill.set(method.skill, []);
        bySkill.get(method.skill).push(...sites);
      }
    } catch (error) {
      log("living_near_sites_failed", { error: String(error?.message ?? error) });
    }
    // Every bank among the sites (the Grand Exchange is one): where magic that fights nothing is cast (below).
    const banks = [...kinds].filter(([, kind]) => kind === "bank").map(([key]) => key.split(",").map(Number));
    return { byKey, bySkill, kinds, banks, hubs: new Set([GE_SITE.join(",")]) };
  }
  /** "bank", "site" or null (a place from the atlas, or a point on a walk) for a place a job was given. */
  function siteKindOf(at) {
    if (!Array.isArray(at)) return null;
    siteMaps ??= loadSites();
    return siteMaps.kinds?.get(`${at[0]},${at[1]},${at[2] ?? 0}`) ?? null;
  }
  // Kofi, 2026-11-27 16:39: quest, Slayer and Sailing bots come in too. data/living/places.json: a quest's first
  // place in its live script, a Slayer task's master, the port landings for Sailing jobs.
  let otherPlaces = null;
  function loadPlaces() {
    try {
      return JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "data", "living", "places.json"), "utf8"));
    } catch (error) {
      log("living_near_places_failed", { error: String(error?.message ?? error) });
      return {};
    }
  }
  const isSailingJob = (doing) => doing?.kind === "minigame" && String(doing.key ?? "").startsWith("sailing_");
  // Sailing voyages (courier and bounty tasks, trawling, the trials): the bot is on a leg between two ports and its
  // place moves along it, there and back, at about a tile a second (Sailing.PlayerBots.js voyageLegs).
  const VOYAGE_JOBS = { sailing_courier_tasks: "a courier task", sailing_bounty_tasks: "a bounty task", sailing_deep_sea_trawling: "deep sea trawling",
    sailing_barracuda_trials: "the Barracuda Trials" };
  function voyageAt(doing, nowMs) {
    const [ax, ay, bx, by, aName, bName] = doing.voy.leg;
    const ms = Math.max(30000, Math.max(Math.abs(ax - bx), Math.abs(ay - by)) * 1000);
    const turn = ((nowMs - doing.voy.t0) % (2 * ms)) / ms;
    const back = turn > 1;
    const part = back ? 2 - turn : turn;
    doing.voyTo = back ? [ax, ay, aName] : [bx, by, bName];
    doing.voyFrom = back ? bName : aName;
    return [Math.round(ax + (bx - ax) * part), Math.round(ay + (by - ay) * part), 0];
  }
  // Every skill and area (kofi, 2026-11-27 17:08: "fix every bot appearing first for all areas and skills on the map"):
  // jobs with no site in the method list take a place from Auto-skill's atlas (its trees, rocks, fishing spots, stalls,
  // people to pickpocket, courses, hunter creatures and monsters, all over the map). undefined = the atlas isn't built
  // yet (asked again later), null = it has nothing for this job.
  const ATLAS_PREFIX = { woodcutting: ["chop:"], mining: ["mine:"], fishing: ["fish:"], thieving: ["pick:", "steal:"], agility: ["run:"],
    hunter: ["trap:", "net:", "falcon:"] };
  const ATLAS_SKIP_WORDS = new Set(["logs", "ore", "fish", "raw", "normal", "the", "and"]);
  // Which of a job's places a bot goes to (kofi, 2026-11-27: "fix every bot appearing first for all areas and skills on
  // the map"; at 18:31 no bot was in range of Lumbridge castle). Not one of a kind's biggest places anywhere on the map,
  // but one near where the bot last was (its last job's place, else where it logged out, else Lumbridge), as a player
  // trains near where they are: a far place is still possible and a bigger place a little likelier. A bot under the
  // members total level only gets places on free-to-play land.
  // Watchdog (2026-11-28 02:55): the Wilderness on the map and under it (the Revenant Caves, the deep dungeons).
  const wildTile = (x, y) => x >= 2944 && x <= 3392 && ((y >= 3520 && y <= 3967) || (y >= 9920 && y <= 10431));
  function nearPlace(profile, entries, noWild = false) {
    const origin = Array.isArray(profile.lw?.lastPlace) ? profile.lw.lastPlace
      : profile.location ? [Number(profile.location.x) || 3222, Number(profile.location.y) || 3218] : [3222, 3218];
    const surface = (y) => (y > 6400 ? y - 6400 : y);
    const free = (Number(profile.total) || 0) < membersTotal();
    let sum = 0;
    const choices = [];
    for (const entry of entries) {
      for (const place of entry.places ?? []) {
        if (noWild && wildTile(place[0], place[1])) continue;
        if (free) {
          // Whether a place is on members land is worked out once and kept on the place (every place of every kind is
          // offered now, thousands of them: asking for each at every job start would cost too much).
          if (place[4] === undefined) {
            try { place[4] = core.WorldDefinition?.isMembersArea?.(place[0], place[1]) === true ? 1 : 0; } catch { place[4] = 0; }
          }
          if (place[4]) continue;
        }
        const far = Math.max(Math.abs(place[0] - origin[0]), Math.abs(surface(place[1]) - surface(origin[1])));
        const weight = (1 + Math.sqrt(Number(place[3]) || 1)) / (1 + (far / 80) ** 2);
        sum += weight;
        choices.push([weight, place]);
      }
    }
    if (!choices.length) return null;
    let roll = Math.random() * sum;
    const chosen = choices.find(([weight]) => (roll -= weight) < 0) ?? choices[choices.length - 1];
    return [[chosen[1][0], chosen[1][1], chosen[1][2] ?? 0]];
  }
  function atlasSites(profile, doing, options) {
    const method = methods.find((each) => each.key === doing.key) ?? null;
    const fight = method?.fight === true || method?.fight != null && Boolean(method.fight);
    // Kofi, 2026-11-27 ("fix every bot appearing first for all areas and skills on the map"): magic was the one skill
    // with no place at all (21:27 check: all 45 magic jobs unplaced). A spell practised on a monster (the strike spells)
    // is at that monster; ore mined to be superheated is at its rocks.
    const castAt = !fight && method?.castAt ? method.castAt : null;
    const skill = method?.skill ?? doing.trains;
    const prefixes = fight || castAt ? ["fight:"] : skill === "magic" && /mining/.test(String(doing.key)) ? ["mine:"] : ATLAS_PREFIX[skill];
    if (!prefixes) return null;
    if (typeof options?.atlas !== "function") return undefined;
    const entries = options.atlas(prefixes);
    if (!entries) return undefined;
    let fit = [];
    if (castAt) {
      const nameOf = (entry) => entry.key.toLowerCase().split(":").slice(3).join(":");
      fit = entries.filter((entry) => nameOf(entry) === castAt);
      if (!fit.length) fit = entries.filter((entry) => nameOf(entry).includes(castAt));
    } else if (fight) {
      const combat = Number(profile.combat) || 3;
      fit = entries.filter((entry) => {
        const [, level, slayer] = entry.key.split(":");
        return Number(slayer) === 0 && Number(level) <= combat && Number(level) >= Math.max(1, combat * 0.3);
      });
    } else {
      const words = String(doing.key).toLowerCase().split(/[-_ ]/).filter((word) => word.length > 2 && !ATLAS_SKIP_WORDS.has(word));
      fit = entries.filter((entry) => words.some((word) => entry.key.toLowerCase().includes(word)));
      // Watchdog (2026-11-28 02:55): a job whose words match no place took ANY place of its skill, the Wilderness
      // included ("checking bird snares in the Feldip Hills" at the Wilderness salamanders, 3298,3671), and was then
      // attacked there. A job placed by this fallback stays out of the Wilderness.
      if (!fit.length) return nearPlace(profile, entries, true);
    }
    if (!fit.length) return null;
    return nearPlace(profile, fit);
  }
  let placer = null; // (nowMs) => the options placeOf takes (the atlas and the sea), from Progressive's near mode
  function setPlacer(make) {
    placer = typeof make === "function" ? make : null;
  }
  function placeOf(profile, options = null) {
    const doing = profile?.lw?.doing;
    if (!doing) return null;
    if (doing.voy) return voyageAt(doing, Date.now());
    if (VOYAGE_JOBS[doing.key] && doing.kind === "minigame") {
      if (typeof options?.sea !== "function") return null;
      const legs = options.sea(levelFor(Number(profile.xp?.[skillIndex.get("sailing")]) || 0), "voyage");
      if (!legs?.length) return null;
      doing.voy = { leg: legs[Math.floor(Math.random() * legs.length)], t0: Date.now() - Math.floor(Math.random() * 120000) };
      doing.sea = true;
      doing.seaKind = "voyage";
      doing.voyWhat = VOYAGE_JOBS[doing.key];
      return voyageAt(doing, Date.now());
    }
    // A skilling, fighting or Slayer place in the Wilderness (kept from before 27 Nov 21:36, when those were first left
    // out: Progressive.PlayerBots.js nearShut) is given up and asked again, and so is a last place there.
    if (Array.isArray(doing.at) && !doing.sea && (doing.kind === "work" || doing.kind === "slayer") && options?.shut?.(doing.at[0], doing.at[1]) === true) {
      if (Array.isArray(profile.lw.lastPlace) && options.shut(profile.lw.lastPlace[0], profile.lw.lastPlace[1]) === true) delete profile.lw.lastPlace;
      delete doing.at;
      delete doing.walk;
    }
    // One time: a job placed at the Varrock west bank before 22:40 on 27 Nov, whose method can also be done at the Grand
    // Exchange, is asked again now that the Grand Exchange pulls harder (it had 2 jobs to the west bank's 72).
    if (Array.isArray(doing.at) && doing.kind === "work" && !doing.geAsked && (Number(doing.startedAt) || 0) < GE_REASK_BEFORE
      && doing.at[0] === WEST_BANK_SITE[0] && doing.at[1] === WEST_BANK_SITE[1]) {
      doing.geAsked = 1;
      siteMaps ??= loadSites();
      const own = siteMaps.byKey.get(doing.key) ?? siteMaps.bySkill.get(doing.trains) ?? [];
      if (own.some((site) => site[0] === GE_SITE[0] && site[1] === GE_SITE[1])) {
        delete doing.at;
        delete doing.walk;
      }
    }
    // "No place" kept before every skill had one (atV under 4: magic got its places on 27 Nov at 21:30) is asked
    // again; a place found is kept as it was.
    if (doing.at !== undefined && !(doing.at === false && doing.atV !== 4)) return doing.at ? walkPoint(doing) ?? doing.at : null;
    doing.atV = 4;
    let sites = null;
    if (doing.kind === "work") {
      siteMaps ??= loadSites();
      sites = siteMaps.byKey.get(doing.key) ?? null;
      if (!sites) {
        const fromAtlas = atlasSites(profile, doing, options);
        if (fromAtlas === undefined) return null;
        sites = fromAtlas ?? siteMaps.bySkill.get(doing.trains) ?? null;
        // Kofi, 2026-11-27 21:18 (the Grand Exchange's alchers are progressive bots now): magic cast on things out of
        // the bank (high alchemy, enchanting jewellery, superheating bought ore) is bank-standing work, at a bank near
        // the bot; the Grand Exchange is one of those banks.
        if (!sites && doing.trains === "magic" && /^alchemy-|enchant|superheat-item/.test(String(doing.key)) && siteMaps.banks?.length) sites = siteMaps.banks;
      }
    } else {
      otherPlaces ??= loadPlaces();
      if (doing.kind === "quest") sites = otherPlaces.quests?.[doing.key] ? [otherPlaces.quests[doing.key]] : null;
      else if (doing.kind === "slayer") {
        // At its task's monsters when the atlas has them, else by its master.
        const monster = String(doing.monster ?? "").toLowerCase().replace(/s$/, "");
        if (monster) {
          if (typeof options?.atlas !== "function") return null;
          const entries = options.atlas(["fight:"]);
          if (!entries) return null;
          // Watchdog (2026-11-28 02:55): the task's own monster first ("pyrefiend", "pyrefiends"); a name that only
          // contains it comes second, and never a revenant for a task that is not revenants (Pyrefiend tasks were
          // placed at the Revenant pyrefiends in the Revenant Caves, 3169,10158).
          const named = entries.map((entry) => [entry, entry.key.toLowerCase().split(":").slice(3).join(":")]);
          let fit = named.filter(([, name]) => name === monster || name === `${monster}s`);
          if (!fit.length) fit = named.filter(([, name]) => name.includes(monster) && (monster.includes("revenant") || !name.includes("revenant")));
          if (fit.length) sites = nearPlace(profile, fit.map(([entry]) => entry));
        }
        if (!sites) {
          const master = Object.keys(otherPlaces.masters ?? {}).find((name) => String(doing.label ?? "").includes(name));
          sites = master ? [otherPlaces.masters[master]] : null;
        }
      } else if (isSailingJob(doing)) {
        // Out at sea, at a raised shipwreck its Sailing level allows (Sailing.PlayerBots.js seaSpots); asked again
        // next time while the sea can't be read yet (nothing kept).
        if (typeof options?.sea !== "function") return null;
        const kind = doing.key === "sailing_sea_charting" ? "charting" : "wreck";
        sites = options.sea(levelFor(Number(profile.xp?.[skillIndex.get("sailing")]) || 0), kind);
        if (sites?.length) { doing.sea = true; doing.seaKind = kind; }
      }
    }
    // Of several places on land (a method's banks and stations) the bot takes one near where it last was, as nearPlace
    // does for trees and monsters, and a bot under the members total level one on free-to-play land when there is one
    // (20:00 check: fletchers hopped between the Varrock and Catherby banks at random, 370 tiles apart, so most walks
    // were "too far"). At sea, and with one place, as before.
    let at = null;
    if (sites?.length > 1 && !doing.sea) {
      const origin = Array.isArray(profile.lw?.lastPlace) ? profile.lw.lastPlace
        : profile.location ? [Number(profile.location.x) || 3222, Number(profile.location.y) || 3218] : [3222, 3218];
      const surface = (y) => (y > 6400 ? y - 6400 : y);
      const free = (Number(profile.total) || 0) < membersTotal();
      const onFreeLand = (site) => {
        try { return core.WorldDefinition?.isMembersArea?.(site[0], site[1]) !== true; } catch { return true; }
      };
      const allowed = free && sites.some(onFreeLand) ? sites.filter(onFreeLand) : sites;
      let sum = 0;
      const weights = allowed.map((site) => {
        const far = Math.max(Math.abs(site[0] - origin[0]), Math.abs(surface(site[1]) - surface(origin[1])));
        const weight = (siteMaps?.hubs?.has(`${site[0]},${site[1]},${site[2] ?? 0}`) ? HUB_PULL : 1) / (1 + (far / 80) ** 2);
        sum += weight;
        return weight;
      });
      let roll = Math.random() * sum;
      at = allowed[weights.findIndex((weight) => (roll -= weight) < 0)] ?? allowed[allowed.length - 1];
    } else if (sites?.length) {
      at = sites[Math.floor(Math.random() * sites.length)];
    }
    doing.at = at ? [Number(at[0]), Number(at[1]), Number(at[2]) || 0] : false;
    if (!doing.at) return null;
    // Walking between jobs (kofi, 2026-11-27 17:31: "if on paper a bot runs into where i am ... can they spawn in until
    // they leave ... to simulate bots moving throughout the world"): from its last job's place to this one, on the
    // surface, 30 to 400 tiles apart, at about 2.5 tiles a second from the moment the job began. Further apart, or to or
    // from underground or upstairs, it counts as a teleport: no walk.
    // (lastPlace: the last job's place. Until 18:47 on 27 Nov this was kept in lw.lastAt by mistake, which is the time of
    // the bot's last background step, so a minute later it was a time again and no walk was ever made.)
    const from = profile.lw.lastPlace;
    if (!doing.sea && Array.isArray(from)) {
      const far = Math.max(Math.abs(from[0] - doing.at[0]), Math.abs(from[1] - doing.at[1]));
      const surface = from[1] < 6400 && doing.at[1] < 6400 && !(from[2] > 0) && !(doing.at[2] > 0);
      doing.walk = surface && far >= 30 && far <= 400 ? { from: [from[0], from[1]], t0: Number(doing.startedAt) || Date.now(), ms: Math.round(far / 2.5 * 1000) } : false;
    }
    if (!doing.sea) profile.lw.lastPlace = doing.at;
    return walkPoint(doing) ?? doing.at;
  }
  /** Where a bot walking to its job is now (a straight line from its last place), or null once it has arrived. */
  function walkPoint(doing) {
    const walk = doing.walk;
    if (!walk || !doing.at) return null;
    const part = (Date.now() - walk.t0) / walk.ms;
    if (!(part >= 0 && part < 1)) return null;
    // Along the route Auto-skill's planner found for it (setWalkRoute), tile by tile; else the straight line.
    if (Array.isArray(walk.route) && walk.route.length > 1) {
      const spot = walk.route[Math.min(walk.route.length - 1, Math.floor(part * walk.route.length))];
      return [spot[0], spot[1], spot[2] ?? 0];
    }
    return [Math.round(walk.from[0] + (doing.at[0] - walk.from[0]) * part), Math.round(walk.from[1] + (doing.at[1] - walk.from[1]) * part), 0];
  }
  /** A bot's walk between jobs while it lasts: { doing, from, to, routed } (routed: the planner has been asked), else null. */
  function walkOf(profile) {
    const doing = profile?.lw?.doing;
    const walk = doing?.walk;
    if (!walk || !doing.at) return null;
    const part = (Date.now() - walk.t0) / walk.ms;
    if (!(part >= 0 && part < 1)) return null;
    return { doing, from: walk.from, to: doing.at, routed: walk.route !== undefined };
  }
  /**
   * The way on foot Auto-skill's planner found for a walk (kofi, 2026-11-27 17:34: "can the path on paper not be the
   * auto-skill pathing?"): tiles along it, or null when it found none (the straight line stays). The walk then lasts as
   * long as the route is, at the same 2.5 tiles a second from the same start.
   */
  function setWalkRoute(doing, tiles) {
    const walk = doing?.walk;
    if (!walk) return;
    if (!Array.isArray(tiles) || tiles.length < 2) {
      walk.route = false;
      return;
    }
    walk.route = tiles.map((tile) => [Number(tile[0]), Number(tile[1]), Number(tile[2]) || 0]);
    let length = 0;
    for (let i = 1; i < walk.route.length; i++) {
      length += Math.max(Math.abs(walk.route[i][0] - walk.route[i - 1][0]), Math.abs(walk.route[i][1] - walk.route[i - 1][1]));
    }
    walk.ms = Math.max(walk.ms, Math.round(length / 2.5 * 1000));
  }
  /** The planner group that carries a background job on in the live world, or null. */
  function groupOf(profile) {
    const doing = profile?.lw?.doing;
    if (!doing) return null;
    if (doing.kind === "quest") return "quests";
    if (doing.kind === "slayer") return "slayer";
    if (isSailingJob(doing)) return "sailing";
    if (doing.kind !== "work") return null;
    const skill = String(doing.trains ?? "");
    return MELEE.includes(skill) || skill === "hitpoints" ? "melee" : skill || null;
  }

  return { placeOf, setPlacer, groupOf, siteKindOf, walkOf, setWalkRoute, petOut, capture, apply, step, summary, inBackground, born, completedQuests, completedDiaries, questGuide, wealthOf, wantsLive, takeAway, methodsCount: () => methods.length,
    // The bosses the background can fight (Bossing.Living.js), for Zezima's boss trips.
    bossKeys: () => {
      try { return bossingOf()?.keys?.() ?? []; } catch { return []; }
    } };
}

module.exports = { createLivingWorld, levelFor };
