"use strict";

/**
 * Lookup (server custom, kofi, 2026-11-22): right-click a player, "Lookup", and the client's Bot
 * Lookup window opens with tabs: Equipment, Skills, Quests, Goals, Log, Loot and Cash.
 *
 * Lookup takes player option slot 8 from Report (ReportAbuse.plugin.js gives it up through
 * "report:player-option-label"; reporting stays on the chatbox Report button). Progressive bots
 * show everything; anyone else shows Equipment, Skills and Quests. ::lookup <name> does the same.
 *
 * Data goes to the client on the "bot-lookup" plugin channel (client: game/plugins/botlookup).
 * While the window is open the client asks for a refresh every few seconds.
 */

const fs = require("fs");
const path = require("path");

const CHANNEL = "bot-lookup";
const OPTION_SLOT = 8;
const OPTION_LABEL = "Lookup";
const MAX_BYTES = 15000;
// Every bot's journal (log, monster/boss/PK loot, kills): data/saves is ignored by the dev server.
const JOURNAL_PATH = path.join(process.cwd(), "data", "saves", "bot-journal.json");
const LOOT_KEPT = 100;
const LOG_KEPT = 60;
const NPC_BOSS_PARAM = 1361; // NpcDrops.plugin.js: the cache marks bosses with this param
const AI_BOT_ATTRIBUTE = "ai-bots:ai";
const EQUIPMENT_SLOTS = [
  ["head", "HEAD_SLOT"], ["cape", "CAPE_SLOT"], ["neck", "AMULET_SLOT"], ["weapon", "WEAPON_SLOT"],
  ["body", "BODY_SLOT"], ["shield", "SHIELD_SLOT"], ["legs", "LEG_SLOT"], ["hands", "HANDS_SLOT"],
  ["feet", "FEET_SLOT"], ["ring", "RING_SLOT"], ["ammo", "AMMUNITION_SLOT"],
];

/** Personality -> the build it is going for and its long-term goal (skill -> level). */
const BUILDS = {
  allrounder: { personality: "All-rounder", build: "Main", goal: "Level 40 in everything it trains", levels: { attack: 40, strength: 40, defence: 40, ranged: 40, magic: 40, woodcutting: 40, mining: 40, fishing: 40 } },
  warrior: { personality: "Warrior", build: "Melee main", goal: "60 Attack, Strength and Defence", levels: { attack: 60, strength: 60, defence: 60 } },
  archer: { personality: "Archer", build: "Ranged main", goal: "70 Ranged", levels: { ranged: 70 } },
  mage: { personality: "Mage", build: "Magic main", goal: "55 Magic", levels: { magic: 55 } },
  skiller: { personality: "Skiller", build: "Skiller", goal: "60 Woodcutting, Mining and Fishing", levels: { woodcutting: 60, mining: 60, fishing: 60 } },
  lumberjack: { personality: "Lumberjack", build: "Woodcutter", goal: "60 Woodcutting (yews)", levels: { woodcutting: 60 } },
  miner: { personality: "Miner", build: "Miner", goal: "50 Mining (mithril)", levels: { mining: 50 } },
  fisher: { personality: "Fisher", build: "Fisher", goal: "40 Fishing (lobsters)", levels: { fishing: 40 } },
  // Server custom (kofi, 2026-11-23): Luka's ten Living World personalities (bot-progressive.json `personas`).
  "all-rounder": { personality: "All-rounder", build: "Main", goal: "Mixes quests, combat and skilling. Usually has a few upgrades in mind and picks one that fits the session.", levels: { attack: 40, strength: 40, defence: 40, ranged: 40, magic: 40, agility: 30 } },
  "pvm-regular": { personality: "PvM regular", build: "PvM main", goal: "Works towards harder fights and better gear. Makes time for quest unlocks, supply runs and favourite skills.", levels: { attack: 70, strength: 70, defence: 70, ranged: 70, slayer: 50 } },
  "skilling-regular": { personality: "Skilling regular", build: "Skiller", goal: "Returns to a few favourite skills for their unlocks, supplies or a cape. Mixes relaxed training with the occasional focused grind.", levels: { woodcutting: 60, mining: 60, fishing: 60, crafting: 50, farming: 40 } },
  "clan-regular": { personality: "Clan regular", build: "Social main", goal: "Likes working where there is company. Spends time skilling, fighting and catching up at familiar gathering spots.", levels: { fishing: 50, woodcutting: 50, cooking: 50 } },
  "tryhard": { personality: "Tryhard", build: "Quest rusher", goal: "Rushes Lost City, Monkey Madness I, Desert Treasure I, Recipe for Disaster (Barrows gloves), The Fremennik Exiles and Desert Treasure II with everything they need, then every other quest.", levels: { cooking: 70, magic: 75, thieving: 70, firemaking: 75 } },
  "tryhard-tick-perfect": { personality: "Tryhard (Tick Perfect)", build: "Quest rusher", goal: "Tick Perfect's own: the quest rush as a team, Barrows gloves for every member, then bossing.", levels: { cooking: 70, magic: 75, thieving: 70, firemaking: 75 } },
  "quest-and-diary": { personality: "Quest and diary chaser", build: "Quester", goal: "Likes unlocking teleports, areas and rewards. Trains the next requirement and often fits another goal in along the way.", levels: { agility: 50, magic: 55, thieving: 40 } },
  "milestone-grinder": { personality: "Milestone grinder", build: "Grinder", goal: "Can commit several sessions to a cape, gear unlock or big level goal. Takes breaks when they feel like doing something else.", levels: { mining: 70, woodcutting: 70, fishing: 70 } },
  "collection-logger": { personality: "Collection logger", build: "Collector", goal: "Likes adding something new to the collection. Pursues gear drops and trophies alongside quests, training and supply runs.", levels: { slayer: 60, attack: 60, prayer: 43 } },
  "money-maker": { personality: "Money maker", build: "Money maker", goal: "Usually has a purchase in mind. Makes money through gathering, production, combat or trading and spends it on the next upgrade.", levels: { mining: 60, smithing: 60, crafting: 60, thieving: 55 } },
  "minigame-regular": { personality: "Minigame regular", build: "Minigamer", goal: "Comes back for favourite games, useful rewards and familiar teammates.", levels: { attack: 60, ranged: 60, magic: 55 } },
  "pvp-regular": { personality: "PvP regular", build: "PvP main", goal: "Returns for fights in their preferred areas. Kit, skill, and how they act around other players vary from person to person.", levels: { attack: 75, strength: 80, ranged: 75, prayer: 52 } },
  zezima: { personality: "Rank #1", build: "Maxed main (99 all)", goal: "Slayer and bossing (coming soon)", levels: {} },
  test: { personality: "Test bot", build: "Test", goal: "Whatever ::progbot tells it", levels: {} },
};

const ago = (at, nowMs) => Math.max(0, Math.round((nowMs - Number(at || nowMs)) / 1000));
const EarnedGear = require("../lib/EarnedGear.PlayerBots");
// Server custom (kofi, 2026-11-23): a Group Ironman team bot's bank is its team's (TeamBank): Bank and Cash show that.
const teamOrOwnBanks = (target) => EarnedGear.bankTabs(target);
const pretty = (id) => String(id ?? "").replace(/_/g, " ");

function registerLookup(hub) {
  const { api, core, groups, levelsById, records, registry, runtime } = hub;
  const { Skill, Equipment, PlayerRights } = core;
  const encode = core.encodePluginMessage;
  let questRuntime = null;
  try {
    questRuntime = require(path.join(__dirname, "..", "..", "quests", "QuestRuntime"));
  } catch {
    questRuntime = null;
  }

  const recordOf = (player) => player?.__ghostRecord ?? hub.recordFor?.(player) ?? null;

  // --- Server custom (kofi, 2026-11-25): Lookup on a bot that isn't in the game (the Living World background, a break) ---
  // A stand-in answers what Lookup asks a player, from the bot's real save (gear, bag, bank, look, quest stages) and its
  // profile (levels with its background XP, background quests and items on top), so every tab works as for a live bot.
  const LEVEL_XP = [0, 0];
  for (let level = 1, points = 0; level < 99; level++) {
    points += Math.floor(level + 300 * Math.pow(2, level / 7));
    LEVEL_XP[level + 1] = Math.floor(points / 4);
  }
  const levelFor = (xp) => {
    let level = 1;
    while (level < 99 && xp >= LEVEL_XP[level + 1]) level++;
    return level;
  };
  const stack = (id, amount) => ({ getId: () => id, getAmount: () => amount, getMeta: () => null, isValid: () => id >= 0 && amount > 0 });
  const container = (items) => ({
    getItems: () => items,
    getValidItems: () => items.filter((item) => item && item.getId() >= 0 && item.getAmount() > 0),
    getAmount: (id) => items.reduce((sum, item) => sum + (item?.getId?.() === id ? Number(item.getAmount?.()) || 0 : 0), 0),
    contains: (id) => items.some((item) => item?.getId?.() === id && item.getAmount?.() > 0),
  });
  const ghostCache = new Map(); // lower-case name -> { at, ghost }
  function rosterProfile(name, prefix = false) {
    const wanted = String(name ?? "").replace(/_/g, " ").trim().toLowerCase();
    if (!wanted) return null;
    const roster = hub.roster ?? {};
    const all = [...(roster.bots ?? []), ...(roster.irons ?? []), ...(roster.gims ?? [])].filter(Boolean);
    const names = (profile) => [profile.name, profile.displayName].filter(Boolean).map((value) => String(value).toLowerCase());
    return all.find((profile) => names(profile).includes(wanted))
      ?? (prefix ? all.find((profile) => names(profile).some((value) => value.startsWith(wanted))) : null) ?? null;
  }
  function ghostFor(name, prefix = false) {
    const profile = rosterProfile(name, prefix);
    if (!profile) return null;
    if (records.get(String(profile.name).toLowerCase())?.player?.isRegistered?.()) return null; // it's live: the real one
    const key = String(profile.name).toLowerCase();
    const cached = ghostCache.get(key);
    if (cached && Date.now() - cached.at < 5000) return cached.ghost;
    let save = null;
    try {
      save = core.GameConstants?.PLAYER_PERSISTENCE?.load?.(profile.name) ?? null;
    } catch {
      save = null; // born in the background: no save yet
    }
    const lw = profile.lw ?? null;
    const gain = lw?.gain ?? { xp: {}, items: {}, quests: [] };
    const attributes = { ...(save?.attributes ?? {}) };
    // Quests done in the background count as done (their stage past any completion value).
    for (const questKey of gain.quests ?? []) attributes[`quest.${questKey}.stage`] = 9999;
    attributes["quest.points"] = (Number(attributes["quest.points"]) || 0) + (gain.quests?.length ?? 0);
    attributes["progressive:bot"] = true;
    if (profile.team && hub.teamBank?.bankFor) attributes["bot:team-bank"] = hub.teamBank.bankFor(`team${profile.team}`);
    const items = (list) => (Array.isArray(list) ? list : []).map((item) => (item?.getId?.() >= 0 ? stack(item.getId(), item.getAmount?.() ?? 1) : null));
    let inventory = items(save?.getInventory?.());
    if (!save) {
      // Not logged in yet: its starter kit, as it will have.
      inventory = (hub.config?.starterKit ?? []).map(([itemKey, amount]) => {
        const id = core.ItemIdentifiers?.[itemKey];
        return Number.isInteger(id) ? stack(id, Math.max(1, Number(amount) || 1)) : null;
      }).filter(Boolean);
    }
    const equipment = items(save?.getEquipment?.());
    // Bank tabs from the save; what it got (or used up) in the background goes in the first tab.
    const tabs = [];
    for (const [index, list] of save?.getBanks?.() ?? []) tabs[Number(index)] = items(list);
    const first = tabs[0] ?? (tabs[0] = []);
    for (const [idKey, amount] of Object.entries(gain.items ?? {})) {
      const id = Number(idKey);
      if (!(amount > 0)) continue;
      const at = first.findIndex((item) => item?.getId?.() === id);
      if (at >= 0) first[at] = stack(id, first[at].getAmount() + Math.floor(amount));
      else first.push(stack(id, Math.floor(amount)));
    }
    // Watchdog (2026-11-26, kofi: "hes chinning mm2 with no chins and no range gear ... make sure they are using their
    // own gear in the lookup, not something made up"): dressed for its background job from what it owns
    // (LookupOutfit.PlayerBots.js). What goes on comes out of the bank shown, and what comes off goes back into it.
    try {
      if (lw?.doing) {
        const owned = new Map();
        const count = (map, item) => {
          const id = item?.getId?.();
          if (Number.isInteger(id) && id >= 0) map.set(id, (map.get(id) ?? 0) + (item.getAmount?.() ?? 1));
        };
        for (const item of [...equipment, ...inventory, ...tabs.flatMap((tab) => tab ?? [])]) count(owned, item);
        const levelNamed = (name) => {
          const skill = Skill.values().find((entry) => String(entry.getName?.() ?? "").toLowerCase() === name);
          if (!skill) return 1;
          return levelFor(Math.max(Number(profile.xp?.[skill.getIndex()]) || 0, Number(save?.getSkills?.()?.experience?.[skill.getIndex()]) || 0));
        };
        const jobGear = { profile, ids: null };
        try { api.emitCustomEvent?.("living:job-gear", jobGear); } catch { /* dressed from the general picks */ }
        const jobKit = { profile, kit: null };
        try { api.emitCustomEvent?.("living:job-kit", jobKit); } catch { /* its own list */ }
        // Every bot is given the starter tools: owned even when its save doesn't list them.
        for (const id of jobKit.kit?.starter ?? []) if (!owned.has(id)) owned.set(id, 1);
        const outfit = require("./LookupOutfit.PlayerBots").outfitFor({ core, lw, profile, level: levelNamed, owned, jobGear: jobGear.ids ?? [], jobKit: jobKit.kit });
        if (outfit) {
          const before = new Map();
          for (const item of [...equipment, ...inventory]) count(before, item);
          const slotIndex = (slotKey) => (Number.isInteger(slotKey) ? slotKey : Equipment?.[slotKey]);
          for (const slotKey of outfit.clear ?? []) if (Number.isInteger(slotIndex(slotKey))) equipment[slotIndex(slotKey)] = null;
          for (const [slotKey, id, amount] of outfit.equip ?? []) if (Number.isInteger(slotIndex(slotKey))) equipment[slotIndex(slotKey)] = stack(id, Math.max(1, amount));
          if (outfit.inventory) {
            const bag = [];
            for (const [id, amount] of outfit.inventory) {
              if (core.ItemDefinition?.forId?.(id)?.isStackable?.() === true) bag.push(stack(id, amount));
              else for (let n = 0; n < amount && bag.length < 28; n++) bag.push(stack(id, 1));
            }
            inventory = bag.slice(0, 28);
          }
          const after = new Map();
          for (const item of [...equipment, ...inventory]) count(after, item);
          for (const id of new Set([...before.keys(), ...after.keys()])) {
            let back = (before.get(id) ?? 0) - (after.get(id) ?? 0);
            if (back > 0) {
              const at = first.findIndex((item) => item?.getId?.() === id);
              if (at >= 0) first[at] = stack(id, first[at].getAmount() + back);
              else first.push(stack(id, back));
            }
            for (const tab of tabs) {
              if (back >= 0 || !tab) break;
              for (let slot = 0; slot < tab.length && back < 0; slot++) {
                if (tab[slot]?.getId?.() !== id) continue;
                const take = Math.min(-back, tab[slot].getAmount());
                tab[slot] = tab[slot].getAmount() - take > 0 ? stack(id, tab[slot].getAmount() - take) : null;
                back += take;
              }
            }
          }
          for (let index = 0; index < tabs.length; index++) if (tabs[index]) tabs[index] = tabs[index].filter(Boolean);
        }
      }
    } catch (error) {
      hub.log("lookup_outfit_failed", { bot: profile.name, error: String(error?.message ?? error) });
    }
    const banks = [];
    for (let index = 0; index < tabs.length; index++) banks[index] = container(tabs[index] ?? []);
    const xpList = Array.isArray(profile.xp) ? profile.xp : [];
    const savedXp = (skill) => Number(save?.getSkills?.()?.experience?.[skill.getIndex()]) || 0;
    const xpOf = (skill) => Math.max(Number(xpList[skill.getIndex()]) || 0, savedXp(skill));
    const levelOf = (skill) => levelFor(xpOf(skill));
    const named = (name) => Skill.values().find((skill) => String(skill.getName?.() ?? "").toLowerCase() === name);
    const manager = {
      getMaxLevel: (skill) => levelOf(skill),
      getCurrentLevel: (skill) => levelOf(skill),
      getExperience: (skill) => xpOf(skill),
      getTotalLevel: () => Skill.values().filter((skill) => String(skill.getName?.() ?? "") && skill.getName() !== "Skill").reduce((sum, skill) => sum + levelOf(skill), 0),
      getCombatLevel: () => {
        const level = (name) => (named(name) ? levelOf(named(name)) : 1);
        const base = 0.25 * (level("defence") + Math.max(10, level("hitpoints")) + Math.floor(level("prayer") / 2));
        return Math.floor(base + Math.max(0.325 * (level("attack") + level("strength")), 0.325 * Math.floor(level("ranged") * 1.5),
          0.325 * Math.floor(level("magic") * 1.5)));
      },
    };
    const look = save?.getAppearance?.() ?? null;
    const ghost = {
      __ghost: true,
      getUsername: () => profile.name,
      getDisplayName: () => profile.displayName ?? profile.name,
      isRegistered: () => true,
      isPlayerBot: () => true,
      getAttribute: (attributeKey) => attributes[attributeKey],
      setAttribute: () => {},
      getSkillManager: () => manager,
      getInventory: () => container(inventory),
      getEquipment: () => container(equipment),
      getBanks: () => banks,
      getAppearance: () => ({ getLook: () => look }),
      getPacketSender: () => ({ getVarp: (varp) => Number(save?.attributes?.varps?.[varp]) || 0, getVarbit: () => 0, sendMessage: () => {} }),
      getRights: () => null,
      getLocation: () => null,
      sendMessage: () => {},
    };
    // Its Lookup record: the profile, and what it's doing in the background (or its break).
    const nowMs = Date.now();
    const doing = (profile.restUntil ?? 0) > nowMs
      ? `On a break (back in about ${Math.max(1, Math.round((profile.restUntil - nowMs) / 60000))} min)`
      : lw?.doing?.label ? `Living World: ${lw.doing.label}${lw.doing.left > 0 ? ` (${Math.round(lw.doing.left)} min left)` : ""}`
        : hub.livingWorld?.inBackground?.(profile, nowMs) ? "Living World: between jobs" : "Offline";
    ghost.__ghostRecord = { profile, player: ghost, index: -1, doing: null, ghost: true, ghostDoing: doing };
    ghostCache.set(key, { at: Date.now(), ghost });
    return ghost;
  }

  function send(player, data) {
    try {
      player.getSession?.()?.sendClientPacket?.(encode(CHANNEL, data));
      return true;
    } catch (error) {
      hub.log("lookup_send_failed", { error: String(error?.message ?? error) });
      return false;
    }
  }

  function equipmentOf(target) {
    const items = target.getEquipment?.()?.getItems?.() ?? [];
    return EQUIPMENT_SLOTS.map(([name, key]) => {
      const item = items[Equipment?.[key]];
      const id = item?.getId?.() ?? -1;
      return [name, id >= 0 ? id : -1, id >= 0 ? item.getAmount?.() ?? 1 : 0];
    });
  }

  /**
   * Server custom (kofi, 2026-11-23): the look for the Equipment tab's model: gender, the five colours
   * (hair, torso, legs, feet, skin), the seven body kits in the client's order (hair, jaw, torso, arms,
   * hands, legs, feet: Appearance look indexes 1, 7, 2, 3, 4, 5, 6) and the worn item id per slot.
   */
  function appearanceOf(target) {
    try {
      const look = target.getAppearance?.()?.getLook?.() ?? null;
      if (!Array.isArray(look) || look.length < 13) return null;
      const items = target.getEquipment?.()?.getItems?.() ?? [];
      const equip = [];
      for (let slot = 0; slot < 14; slot++) {
        const id = items[slot]?.getId?.() ?? -1;
        equip.push(Number.isInteger(id) && id >= 0 ? id : -1);
      }
      return {
        gender: Number(look[0]) === 1 ? 1 : 0,
        colors: [8, 9, 10, 11, 12].map((index) => Number(look[index]) | 0),
        kits: [1, 7, 2, 3, 4, 5, 6].map((index) => (Number.isInteger(look[index]) ? look[index] : -1)),
        equip,
      };
    } catch {
      return null;
    }
  }

  function skillsOf(target) {
    const manager = target.getSkillManager?.();
    const skills = [];
    let totalXp = 0;
    for (const skill of Skill.values()) {
      const index = skill.getIndex?.();
      if (!Number.isInteger(index) || index < 0) continue;
      const level = manager?.getMaxLevel?.(skill) ?? 1;
      const xp = Math.floor(Number(manager?.getExperience?.(skill) ?? 0));
      totalXp += xp;
      skills.push([index, level, xp]);
    }
    return { skills, totalLevel: manager?.getTotalLevel?.() ?? 0, totalXp, combat: manager?.getCombatLevel?.() ?? 3 };
  }

  function questsOf(target) {
    const list = questRuntime?.getRegisteredQuests?.() ?? [];
    const inProgress = [];
    const completed = [];
    for (const quest of list) {
      try {
        if (quest.isComplete?.(target)) completed.push(quest.name);
        else if (quest.isStarted?.(target)) inProgress.push(quest.name);
      } catch {
        // a quest that cannot answer is left out
      }
    }
    return { points: Number(target.getAttribute?.("quest.points")) || 0, inProgress, completed };
  }

  /** What the bot is working towards in its current task: the next tier it unlocks. */
  function currentGoal(record, levels) {
    const doing = record.doing;
    if (!doing || doing.group === "idle") return "Deciding what to do next";
    if (doing.group === "travel") return `Getting to ${pretty(doing.activityId).replace(/^walk to /, "")}`;
    if (doing.group === "slayer") return hub.slayer?.describe?.(record) ?? "Slayer";
    if (doing.group === "shopping") return record.questStep ? `${record.questStep} at the GE` : "Buying gear upgrades at the GE";
    if (doing.group === "quests") return record.questStep ? `Doing ${record.questStep}` : `Doing ${pretty(doing.activityId).replace(/^quest /, "")}`;
    const group = groups[doing.group];
    if (!group) return pretty(doing.activityId);
    if (group.style) {
      const skills = group.skills ?? [];
      const lowest = Math.min(...skills.map((skill) => levels[skill] ?? 1));
      const stages = hub.combatStages?.() ?? [];
      const next = stages.find((stage) => stage.minLevel > lowest);
      const names = skills.map((skill) => skill[0].toUpperCase() + skill.slice(1)).join("/");
      return next ? `Training ${names} towards ${next.minLevel} (${next.id} monsters)` : `Training ${names}`;
    }
    const skill = group.skills?.[0];
    const level = levels[skill] ?? 1;
    const tiers = registry.activities
      .filter((activity) => (group.modes ?? []).includes(activity.mode) && !activity.resolver && !activity.ephemeral)
      .filter((activity) => !(hub.config.excludeActivities ?? []).includes(activity.id))
      .map((activity) => ({ id: activity.id, level: levelsById.get(activity.id) ?? 1 }))
      .sort((a, b) => a.level - b.level);
    const next = tiers.find((tier) => tier.level > level);
    return next ? `Training ${skill} towards ${next.level} (${pretty(next.id)})` : `Training ${skill}`;
  }

  function longTermGoal(record, build, wanted, done) {
    if (!wanted.length || done < wanted.length) {
      return { longTerm: build.goal, longTermProgress: wanted.length ? `build levels ${done}/${wanted.length}` : "" };
    }
    const manager = record.player?.getSkillManager?.();
    const skills = (Skill?.values?.() ?? []).filter((skill) => { const name = String(skill.getName?.() ?? "").toLowerCase(); return name && name !== "skill"; });
    if (!manager || !skills.length) return { longTerm: build.goal, longTermProgress: "build levels done" };
    const maxed = skills.filter((skill) => Number(manager.getMaxLevel(skill) ?? 1) >= 99).length;
    if (maxed < skills.length) {
      return { longTerm: `${build.goal} Build done: now 99 in every skill, with upgrades and quests along the way.`, longTermProgress: `${maxed}/${skills.length} skills at 99` };
    }
    const capped = skills.filter((skill) => Number(manager.getExperience?.(skill) ?? 0) >= 200000000).length;
    return { longTerm: "Maxed: now 200M XP in every skill, with the best gear and every quest.", longTermProgress: `${capped}/${skills.length} skills at 200M` };
  }

  function goalsOf(record, levels) {
    const build = BUILDS[record.profile.persona] ?? BUILDS["all-rounder"];
    const wanted = Object.entries(build.levels);
    const done = wanted.filter(([skill, level]) => (levels[skill] ?? 1) >= level).length;
    const nowMs = Date.now();
    return {
      build: build.build,
      personality: build.personality,
      activity: hub.describe(record, nowMs),
      current: currentGoal(record, levels),
      // Server custom (kofi, 2026-11-24): its build's levels done, the goal moves on (it never stopped anything: upgrades
      // and quests come from its wish list and quest list at every plan): 99 in everything, then 200M XP in everything.
      ...longTermGoal(record, build, wanted, done),
      recent: (record.profile.history ?? []).slice(-6).map(pretty),
      details: gearDetails(record),
    };
  }

  /** Savings goal and the upgrades it wants (cheapest first). */
  function gearDetails(record) {
    const lines = [];
    const gp = (value) => Math.floor(Number(value) || 0).toLocaleString("en-GB");
    const mode = record.profile.mode;
    if (mode === "hardcore") {
      const past = record.profile.pastLives ?? [];
      const best = past.reduce((top, life) => Math.max(top, Number(life.total) || 0), 0);
      lines.push(`Hardcore Ironman: life ${record.profile.lives ?? 1}${past.length ? ` (${past.length} death${past.length === 1 ? "" : "s"}, best total ${best})` : ""}`);
    } else if (mode === "ironman") {
      lines.push("Ironman: no Grand Exchange (shops, drops, its own skilling; High Alchemy from 55 Magic)");
    }
    if (record.saving) {
      const have = hub.questEngine?.coinsTotal?.(record.player) ?? record.saving.have ?? 0;
      lines.push(`Saving for ${record.saving.name}: ${gp(have)} / ${gp(record.saving.price)} coins`);
    }
    if (record.supplies?.length) {
      lines.push(`Supplies to buy: ${record.supplies.map((entry) => `${gp(entry.amount)} ${entry.name} (${gp(entry.price)})${entry.urgent ? " - out of them" : ""}`).join(", ")}`);
    }
    const spare = hub.sellable?.(record.player) ?? EarnedGear.cleanup(record.player);
    if (spare.length) {
      const how = EarnedGear.isIron(record.player) ? "to alch (55 Magic) or keep" : "to sell at the GE";
      const shown = spare.slice(0, 12).map(([id, amount]) => `${amount > 1 ? `${amount} x ` : ""}${core.ItemDefinition?.forId?.(id)?.getName?.() ?? id}`);
      lines.push(`Doesn't need, ${how}: ${shown.join(", ")}${spare.length > 12 ? ` and ${spare.length - 12} more` : ""}`);
    }
    if (record.wishes?.length) {
      lines.push(`Upgrades wanted: ${record.wishes.map((entry) => `${entry.name} (${gp(entry.price)})`).join(", ")}`);
    }
    return lines;
  }

  // --- the journal: every bot's log and loot, kept across restarts ---
  const journal = (() => {
    try {
      return JSON.parse(fs.readFileSync(JOURNAL_PATH, "utf8"));
    } catch {
      return {};
    }
  })();
  let journalTimer = null;
  function saveJournal() {
    if (journalTimer) return;
    journalTimer = setTimeout(() => {
      journalTimer = null;
      // GE and other short-lived bots come and go with new names: forget those unseen for 3 days.
      const cutoff = Date.now() - 3 * 24 * 60 * 60 * 1000;
      for (const [key, entry] of Object.entries(journal)) {
        if ((entry.seen ?? 0) < cutoff && !core.World.getPlayerByName?.(key)) delete journal[key];
      }
      try {
        const temp = `${JOURNAL_PATH}.tmp`;
        fs.writeFileSync(temp, JSON.stringify(journal));
        fs.renameSync(temp, JOURNAL_PATH);
      } catch (error) {
        hub.log("lookup_journal_save_failed", { error: String(error?.message ?? error) });
        // Watchdog (2026-11-26): a failed save (the rename is refused while something else has the file open) is tried
        // again, not left until the next change.
        saveJournal();
      }
      // 20 s, was 5 s: the journal is 71 MB and is written whole on the game's thread; background Slayer adds to it often.
    }, 20000);
  }
  const keyOf = (player) => String(player?.getUsername?.() ?? "").toLowerCase();
  // A Hardcore that died starts over: its drops and kill counts start over too.
  api.onCustomEvent?.("bots:journal-reset", ({ name }) => {
    const key = String(name ?? "").toLowerCase();
    if (key && journal[key]) delete journal[key];
  });
  function entryOf(player) {
    const key = keyOf(player);
    if (!key) return null;
    let entry = journal[key];
    if (entry) entry.seen = Date.now();
    if (!entry) {
      entry = journal[key] = { log: [], loot: [], boss: [], pk: [], kills: 0, bossKills: 0, pkKills: 0, deaths: 0, seen: Date.now() };
      // Progressive bots kept their monster drops in their profile before the journal: carry them over.
      const old = recordOf(player)?.profile?.loot;
      if (Array.isArray(old)) entry.loot = old.map((drop) => [drop.at, drop.itemId, drop.amount, drop.source]).slice(-LOOT_KEPT);
    }
    return entry;
  }
  const isBot = (player) => player?.isPlayerBot?.() === true;
  function journalLog(player, text) {
    if (recordOf(player)) return; // progressive bots keep their own log (Progressive.PlayerBots.js)
    const entry = entryOf(player);
    if (!entry) return;
    entry.log = [...entry.log, [Date.now(), text]].slice(-LOG_KEPT);
    saveJournal();
  }
  // Bones and ashes are left out of the drop lists (they are buried, not kept).
  const junkCache = new Map();
  function isJunk(itemId, name = null) {
    if (!Number.isInteger(itemId) || itemId < 0) return /\b(bones?|ashes)$/i.test(String(name ?? ""));
    if (junkCache.has(itemId)) return junkCache.get(itemId);
    let itemName = "";
    try {
      itemName = core.ItemDefinition?.forId?.(itemId)?.getName?.() ?? "";
    } catch {
      itemName = "";
    }
    const junk = /\b(bones?|ashes)$/i.test(itemName);
    junkCache.set(itemId, junk);
    return junk;
  }
  function addLoot(player, list, items, source) {
    const entry = entryOf(player);
    if (!entry) return;
    const now = Date.now();
    const rows = items.filter((item) => Number.isInteger(item.id) && item.amount > 0 && !isJunk(item.id)).map((item) => [now, item.id, item.amount, source]);
    if (!rows.length) return;
    entry[list] = [...(entry[list] ?? []), ...rows].slice(-LOOT_KEPT);
    saveJournal();
  }
  const npcName = (npc, npcId) => {
    try {
      return npc?.getDefinition?.()?.getName?.() ?? core.NpcDefinition?.forId?.(npcId)?.getName?.() ?? `npc ${npcId}`;
    } catch {
      return `npc ${npcId}`;
    }
  };
  const isBoss = (npcId) => {
    try {
      return Number.isInteger(core.CacheDefinitions?.getNpc?.(Number(npcId))?.params?.get?.(NPC_BOSS_PARAM));
    } catch {
      return false;
    }
  };

  // Server custom (kofi, 2026-11-25): Living World bossing (Bossing.Living.js): kills and drops by bot name (no player in the game).
  // Server custom (kofi, 2026-11-26, watchdog): "bots:journal-boss-kc" { name, kc }: a bot's boss kill counts by name
  // (the Living World's diaries ask: living/Minigames.Living.js).
  api.onCustomEvent?.("bots:journal-boss-kc", (request) => {
    const key = String(request?.name ?? "").toLowerCase();
    if (key && journal[key]?.bossKc) request.kc = journal[key].bossKc;
  });
  api.onCustomEvent?.("bots:journal-boss-kills", ({ name, boss, kills, drops }) => {
    const key = String(name ?? "").toLowerCase();
    if (!key || !boss || !(kills > 0)) return;
    let entry = journal[key];
    if (!entry) entry = journal[key] = { log: [], loot: [], boss: [], pk: [], kills: 0, bossKills: 0, pkKills: 0, deaths: 0, seen: Date.now() };
    entry.seen = Date.now();
    // Watchdog (2026-11-26, kofi's Kai 04: "2 kills this trip", 0 on the Boss KC tab): a seeded history under this name
    // (another bot type's 100 rolled kills) was only wiped when the lookup was opened, and the wipe took the bot's real
    // kills with it. It is wiped here, before its first real kills are added.
    if (entry.seeded) {
      entry.boss = [];
      entry.bossKc = {};
      entry.bossKills = 0;
      entry.seeded = false;
      entry.seedVersion = null;
      entry.seedCleared = Date.now();
    }
    entry.bossKills = (entry.bossKills ?? 0) + kills;
    entry.bossKc = { ...(entry.bossKc ?? {}), [boss]: (entry.bossKc?.[boss] ?? 0) + kills };
    const now = Date.now();
    const rows = (drops ?? []).filter(([id, amount]) => Number.isInteger(id) && amount > 0 && !isJunk(id)).map(([id, amount]) => [now, id, amount, boss]);
    if (rows.length) entry.boss = [...(entry.boss ?? []), ...rows].slice(-LOOT_KEPT);
    saveJournal();
  });
  // Living World PKing (living/Pking.Living.js kill): a kill decided in the background, by bot name. The killer's PvP page
  // (kills, streak, victims, the last ten) and PK loot; the victim's deaths, and its streak ends.
  api.onCustomEvent?.("bots:journal-pk", ({ killer, victim, combat, loot, value, made }) => {
    const now = Date.now();
    const entryFor = (name) => {
      const key = String(name ?? "").toLowerCase();
      if (!key) return null;
      const entry = journal[key] ?? (journal[key] = { log: [], loot: [], boss: [], pk: [], kills: 0, bossKills: 0, pkKills: 0, deaths: 0, seen: now });
      entry.seen = now;
      return entry;
    };
    const won = entryFor(killer);
    const lost = entryFor(victim);
    if (!won || !lost) return;
    won.pkKills = (won.pkKills ?? 0) + 1;
    won.pkStreak = (won.pkStreak ?? 0) + 1;
    won.pkBestStreak = Math.max(won.pkBestStreak ?? 0, won.pkStreak);
    won.pkVictims = { ...(won.pkVictims ?? {}), [victim]: (won.pkVictims?.[victim] ?? 0) + 1 };
    won.pkRecent = [...(won.pkRecent ?? []), [now, victim, combat ?? null]].slice(-10);
    const victims = Object.entries(won.pkVictims);
    if (victims.length > 60) won.pkVictims = Object.fromEntries(victims.sort((a, b) => b[1] - a[1]).slice(0, 50));
    const rows = (loot ?? []).filter(([id, amount]) => Number.isInteger(id) && amount > 0 && !isJunk(id)).map(([id, amount]) => [now, id, amount, victim]);
    if (rows.length) won.pk = [...(won.pk ?? []), ...rows].slice(-LOOT_KEPT);
    lost.pkDeaths = (lost.pkDeaths ?? 0) + 1;
    lost.pkStreak = 0;
    // Kept for good (kofi, 2026-11-28 01:27: "how much made from pking players and how much lost in the lookup"): gp.
    const worth = Math.max(0, Math.floor(Number(value) || 0));
    // (made: what the killer took when that is not what the victim lost; an ironman takes nothing from a kill.)
    won.pkMade = (won.pkMade ?? 0) + (made === undefined ? worth : Math.max(0, Math.floor(Number(made) || 0)));
    lost.pkLost = (lost.pkLost ?? 0) + worth;
    saveJournal();
  });
  // A kill in the game by or of a Living World PKer (LivePking.PlayerBots.js): the gold made and lost, kept for good.
  // (The kill, the death and the loot rows are counted by onPlayerDefeated and onPlayerDeathDrops below.)
  api.onCustomEvent?.("bots:journal-pk-gold", ({ killer, victim, value }) => {
    const worth = Math.max(0, Math.floor(Number(value) || 0));
    if (!worth) return;
    const won = journal[String(killer ?? "").toLowerCase()];
    const lost = journal[String(victim ?? "").toLowerCase()];
    if (won) won.pkMade = (won.pkMade ?? 0) + worth;
    if (lost) lost.pkLost = (lost.pkLost ?? 0) + worth;
    saveJournal();
  });
  // Watchdog (2026-11-26): Living World Slayer tasks (Bossing.Living.js slayerLoot): monster kills and drops by bot name.
  api.onCustomEvent?.("bots:journal-kills", ({ name, source, kills, drops }) => {
    const key = String(name ?? "").toLowerCase();
    if (!key || !source || !(kills > 0)) return;
    let entry = journal[key];
    if (!entry) entry = journal[key] = { log: [], loot: [], boss: [], pk: [], kills: 0, bossKills: 0, pkKills: 0, deaths: 0, seen: Date.now() };
    entry.seen = Date.now();
    entry.kills = (entry.kills ?? 0) + kills;
    const now = Date.now();
    const rows = (drops ?? []).filter(([id, amount]) => Number.isInteger(id) && amount > 0 && !isJunk(id)).map(([id, amount]) => [now, id, amount, source]);
    if (rows.length) entry.loot = [...(entry.loot ?? []), ...rows].slice(-LOOT_KEPT);
    saveJournal();
  });
  api.onCustomEvent?.("npc-drops:generated", ({ player, npc, npcId, drops }) => {
    if (!isBot(player) || !Array.isArray(drops)) return;
    const boss = isBoss(npcId);
    const name = npcName(npc, npcId);
    const entry = entryOf(player);
    if (!entry) return;
    clearSeeded(player, entry);
    if (boss) {
      entry.bossKills += 1;
      entry.bossKc = { ...(entry.bossKc ?? {}), [name]: (entry.bossKc?.[name] ?? 0) + 1 };
    } else entry.kills += 1;
    addLoot(player, boss ? "boss" : "loot", drops.map((drop) => ({ id: drop.itemId, amount: drop.amount })), name);
    if (boss) journalLog(player, `Killed ${name}`);
    saveJournal();
  });
  api.onPlayerDeathDrops?.((event) => {
    const killer = event?.killer;
    if (!isBot(killer) || !event.player || killer === event.player) return;
    const items = [...(event.items ?? []), ...(event.untradeables ?? [])]
      .map((item) => ({ id: item?.getId?.() ?? item?.id, amount: item?.getAmount?.() ?? item?.amount ?? 1 }));
    addLoot(killer, "pk", items, event.player.getDisplayName?.() ?? event.player.getUsername?.() ?? "a player");
  });
  api.onPlayerDefeated?.((event) => {
    const killer = event?.killer;
    const victim = event?.victim;
    if (!victim || !killer || killer === victim) return;
    if (isBot(killer)) {
      const entry = entryOf(killer);
      const name = victim.getDisplayName?.() ?? victim.getUsername?.() ?? "a player";
      if (entry) {
        entry.pkKills += 1;
        entry.pkStreak = (entry.pkStreak ?? 0) + 1;
        entry.pkBestStreak = Math.max(entry.pkBestStreak ?? 0, entry.pkStreak);
        entry.pkVictims = { ...(entry.pkVictims ?? {}), [name]: (entry.pkVictims?.[name] ?? 0) + 1 };
        // The last 10 kills: when, who, and their combat level.
        const combat = victim.getSkillManager?.()?.getCombatLevel?.() ?? null;
        entry.pkRecent = [...(entry.pkRecent ?? []), [Date.now(), name, combat]].slice(-10);
        // Keep the victims table small: the 50 most killed.
        const victims = Object.entries(entry.pkVictims);
        if (victims.length > 60) entry.pkVictims = Object.fromEntries(victims.sort((a, b) => b[1] - a[1]).slice(0, 50));
      }
      journalLog(killer, `Killed ${name} in PvP`);
    }
    if (isBot(victim)) {
      const entry = entryOf(victim);
      if (entry) {
        entry.pkDeaths = (entry.pkDeaths ?? 0) + 1;
        entry.pkStreak = 0;
      }
    }
    saveJournal();
  });
  api.onPlayerDeath?.((event) => {
    const player = event?.player;
    if (!isBot(player)) return;
    const entry = entryOf(player);
    if (entry) entry.deaths += 1;
    const at = player.getLocation?.();
    journalLog(player, `Died${at ? ` at ${at.getX()},${at.getY()}` : ""}`);
  });
  api.onPlayerLevelUp?.(({ player, skill, newLevel }) => {
    if (!isBot(player)) return;
    journalLog(player, `Reached ${newLevel} ${String(skill?.getName?.() ?? "").toLowerCase()}`);
  });

  // --- a bossing history for bots that are meant to be bossers (the GE hub's teleporters) ---
  let bossTableList = null;
  function bossTables() {
    if (bossTableList) return bossTableList;
    const list = [];
    api.emitCustomEvent?.("npc-drops:bosses", { list });
    bossTableList = list.map((boss) => {
      let combat = 0;
      try {
        combat = Number(core.CacheDefinitions?.getNpc?.(boss.npcId)?.combatLevel ?? 0) || 0;
      } catch {
        combat = 0;
      }
      return { ...boss, combat };
    }).filter((boss) => boss.name && !/^\d+$/.test(String(boss.name)));
    return bossTableList;
  }
  /**
   * "bots:seed-boss-history" { player, tier: "boss" | "midgear", kills = 100 }: 100 kills rolled from
   * the real drop tables (NpcDrops "npc-drops:roll-unattended"), mostly at 3 favourite bosses that
   * suit its gear, spread over the last 30 days. Fills Boss loot and Boss KC; sets
   * "bot:fav-bosses" so the bot's own story (where it's going next) matches.
   */
  // Well-known bosses a player would farm (not minions, single Barrows brothers or quest bosses).
  const SEED_BOSSES = {
    boss: ["Vorkath", "Zulrah", "The Nightmare", "Phosani's Nightmare", "Corporeal Beast", "General Graardor", "Kree'arra",
      "Commander Zilyana", "K'ril Tsutsaroth", "Duke Sucellus", "Vardorvis", "The Leviathan", "The Whisperer",
      "Phantom Muspah", "Cerberus", "Alchemical Hydra", "Abyssal Sire", "Kraken", "Thermonuclear smoke devil",
      "Grotesque Guardians", "Araxxor", "Callisto", "Vet'ion", "Venenatis", "Scorpia", "Sarachnis", "Kalphite Queen"],
    midgear: ["Giant Mole", "Dagannoth Rex", "Dagannoth Prime", "Dagannoth Supreme", "King Black Dragon", "Kalphite Queen",
      "Sarachnis", "Scurrius", "Obor", "Bryophyta", "Skotizo", "Chaos Elemental", "Chaos Fanatic", "Crazy archaeologist",
      "Amoxliatl", "Kraken", "Thermonuclear smoke devil"],
  };
  const SEED_VERSION = 2;
  /**
   * Server custom (kofi, 2026-11-23): progressive bots show only their own, legit boss kills. A journal entry under
   * their name that was seeded (another bot type with that name had 100 kills rolled for show) is wiped once.
   */
  function clearSeeded(player, entry) {
    if (!entry?.seeded || !recordOf(player)) return;
    entry.boss = [];
    entry.bossKc = {};
    entry.bossKills = 0;
    entry.seeded = false;
    entry.seedVersion = null;
    entry.seedCleared = Date.now();
    saveJournal();
  }
  function seedBossHistory({ player, tier = "boss", kills = 100 }) {
    // Progressive bots earn theirs (2026-11-23).
    if (recordOf(player)) return;
    const entry = entryOf(player);
    if (!entry || (entry.seeded && entry.seedVersion === SEED_VERSION)) return;
    if (entry.seeded) {
      // An older seed (minions and quest bosses in it): roll it again.
      entry.boss = [];
      entry.bossKc = {};
      entry.bossKills = 0;
    }
    const wanted = new Set((SEED_BOSSES[tier] ?? SEED_BOSSES.boss).map((name) => name.toLowerCase()));
    const all = bossTables();
    let pool = all.filter((boss) => wanted.has(String(boss.name).toLowerCase()));
    if (pool.length < 3) pool = tier === "boss" ? all : all.filter((boss) => boss.combat > 0 && boss.combat < 320);
    if (!pool.length) return;
    const pick = (list) => list[Math.floor(Math.random() * list.length)];
    const favourites = [];
    while (favourites.length < Math.min(3, pool.length)) {
      const boss = pick(pool);
      if (!favourites.includes(boss)) favourites.push(boss);
    }
    const now = Date.now();
    const times = Array.from({ length: kills }, () => now - Math.floor(Math.random() * 30 * 24 * 60 * 60 * 1000)).sort((a, b) => a - b);
    const rows = [];
    entry.bossKc ??= {};
    for (const at of times) {
      const boss = Math.random() < 0.8 ? pick(favourites) : pick(pool);
      const drops = [];
      api.emitCustomEvent?.("npc-drops:roll-unattended", { npcId: boss.npcId, drops });
      entry.bossKc[boss.name] = (entry.bossKc[boss.name] ?? 0) + 1;
      entry.bossKills += 1;
      for (const drop of drops) {
        if (Number.isInteger(drop?.itemId) && drop.amount > 0 && !isJunk(drop.itemId)) rows.push([at, drop.itemId, drop.amount, boss.name]);
      }
    }
    entry.boss = [...(entry.boss ?? []), ...rows].sort((a, b) => a[0] - b[0]).slice(-LOOT_KEPT);
    entry.seeded = true;
    entry.seedVersion = SEED_VERSION;
    player.setAttribute?.("bot:fav-bosses", favourites.map((boss) => boss.name));
    saveJournal();
  }
  api.onCustomEvent?.("bots:seed-boss-history", (request) => {
    try {
      if (request?.player) seedBossHistory(request);
    } catch (error) {
      hub.log("lookup_seed_failed", { error: String(error?.message ?? error) });
    }
  });

  // Boss bots' raid and boss kills live in their drop book (bossbots/Memory.BossBots.js).
  const BOSS_DROPS_PATH = path.join(process.cwd(), "data", "saves", "boss-bot-drops.json");
  function bossBookLoot(target) {
    let book = null;
    try {
      book = JSON.parse(fs.readFileSync(BOSS_DROPS_PATH, "utf8"))?.[target.getUsername?.()];
    } catch {
      book = null;
    }
    if (!book) return [];
    const rows = [];
    for (const [boss, section] of Object.entries(book)) {
      if (boss === "overall" || !Array.isArray(section?.drops)) continue;
      for (const kill of section.drops) {
        for (const text of kill.items ?? []) {
          const match = /^(?:([\d,]+) x )?(.+)$/.exec(String(text));
          const amount = match?.[1] ? Number(match[1].replace(/,/g, "")) : 1;
          const name = match?.[2] ?? String(text);
          const id = core.ItemIdentifiers?.[name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "")];
          rows.push([kill.at ?? 0, Number.isInteger(id) ? id : -1, amount, boss.replace(/\b\w/g, (c) => c.toUpperCase()), name]);
        }
      }
    }
    return rows;
  }

  // --- boss kill counts: the Boss Kill Log's varps, the boss bots' drop book and the journal ---
  let killLogRows = null;
  function killLogVarps() {
    if (killLogRows) return killLogRows;
    killLogRows = [];
    try {
      const data = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "interface", "data", "kill-log.json"), "utf8"));
      for (const log of Object.values(data)) {
        for (const row of log.rows ?? []) {
          const varp = core.CacheDefinitions?.getVarpId?.(row.varp);
          if (Number.isInteger(varp) && row.name) killLogRows.push({ name: row.name, varp });
        }
      }
    } catch (error) {
      hub.log("lookup_kill_log_failed", { error: String(error?.message ?? error) });
    }
    return killLogRows;
  }
  const RAIDS = { tob: "Theatre of Blood", toa: "Tombs of Amascut", cox: "Chambers of Xeric", nex: "Nex" };
  const titled = (name) => RAIDS[name] ?? String(name).replace(/\b\w/g, (c) => c.toUpperCase());
  function bossKillCounts(target) {
    const counts = new Map();
    const put = (name, count) => {
      if (!(count > 0)) return;
      const key = String(name).toLowerCase();
      const known = counts.get(key);
      if (!known || count > known.count) counts.set(key, { name: known?.name ?? name, count });
    };
    for (const row of killLogVarps()) {
      try {
        put(row.name, Math.max(0, Number(target.getPacketSender?.()?.getVarp?.(row.varp)) || 0));
      } catch {
        // a varp this player has never had
      }
    }
    try {
      // Progressive bots: the boss bots' drop book is not theirs (2026-11-23).
      const book = recordOf(target) ? null : JSON.parse(fs.readFileSync(BOSS_DROPS_PATH, "utf8"))?.[target.getUsername?.()];
      for (const [boss, section] of Object.entries(book ?? {})) {
        if (boss !== "overall" && boss !== "__imported") put(titled(boss), Number(section?.kills) || 0);
      }
    } catch {
      // no drop book
    }
    for (const [name, count] of Object.entries(journal[keyOf(target)]?.bossKc ?? {})) put(name, count);
    return [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).map(({ name, count }) => [name, count]);
  }

  // Boss and minigame bots: each team code marks its bots with its own attribute.
  const TEAM_MARKERS = [
    ["nex:bot", "Nex", "boss"], ["tob:bot", "Theatre of Blood", "boss"], ["toa:bot", "Tombs of Amascut", "boss"],
    ["zuk:helper-bot", "TzKal-Zuk", "boss"], ["aod:prefight-bot", "Angel of Death", "boss"], ["aod:test-bot", "Angel of Death", "boss"],
    ["soul-wars:bot", "Soul Wars", "minigame"], ["last-man-standing:bot", "Last Man Standing", "minigame"],
    ["bounty-hunter:bot", "Bounty Hunter", "minigame"], ["castlewars:bot-tier", "Castle Wars", "minigame"],
    ["pest-control:bot-role", "Pest Control", "minigame"],
  ];
  const inBox = (x, y, minX, maxX, minY, maxY) => x >= minX && x <= maxX && y >= minY && y <= maxY;
  let bossRoster = null;
  function bossPersona(target) {
    if (!bossRoster) {
      try {
        bossRoster = require(path.join(__dirname, "..", "..", "bosses", "bossbots", "Roster.BossBots")).BOT_PERSONAS ?? {};
      } catch {
        bossRoster = {};
      }
    }
    return bossRoster[target.getUsername?.()] ?? bossRoster[target.getDisplayName?.()] ?? null;
  }
  function teamGoals(target) {
    const marker = TEAM_MARKERS.find(([attribute]) => {
      const value = target.getAttribute?.(attribute);
      return value !== undefined && value !== null && value !== false;
    });
    if (!marker) {
      const persona = bossPersona(target);
      if (!persona) return null;
      return { type: "Boss bot", activity: target.getAttribute?.("bot:doing") || "Between bosses", goal: target.getAttribute?.("bot:goal") || "",
        details: [`Personality: ${pretty(persona)}`] };
    }
    let [attribute, team, kind] = marker;
    const at = target.getLocation();
    // The Chambers of Xeric team is built by the ToA bot factory and wears its marker.
    if (attribute === "toa:bot" && !inBox(at.getX(), at.getY(), 3520, 3967, 5120, 5439)) team = "Chambers of Xeric";
    const combat = target.getCombat?.();
    const foe = combat?.getTarget?.() ?? combat?.getAttacker?.();
    const foeName = (() => {
      try {
        return foe?.isNpc?.() ? foe.getDefinition?.()?.getName?.() : foe?.getDisplayName?.() ?? foe?.getUsername?.();
      } catch {
        return null;
      }
    })();
    const persona = bossPersona(target);
    const details = [];
    if (persona) details.push(`Personality: ${pretty(persona)}`);
    for (const key of ["castlewars:bot-role", "pest-control:bot-role", "pest-control:bot-squad", "castlewars:bot-tier"]) {
      const value = target.getAttribute?.(key);
      if (value !== undefined && value !== null && value !== true) details.push(`${pretty(key.split(":")[1])}: ${pretty(value)}`);
    }
    const kc = bossKillCounts(target).find(([name]) => name.toLowerCase() === team.toLowerCase());
    if (kc) details.push(`${team} kill count: ${kc[1].toLocaleString("en-GB")}`);
    const said = target.getAttribute?.("bot:doing");
    return {
      type: kind === "boss" ? `Boss bot: ${team} team` : `${team} bot`,
      activity: said || (foeName ? `Fighting ${foeName}` : kind === "boss" ? `With the ${team} team` : `Playing ${team}`),
      goal: target.getAttribute?.("bot:goal") || (kind === "boss" ? `Kill ${team === "TzKal-Zuk" ? "TzKal-Zuk" : team}` : `Win at ${team}`),
      details,
    };
  }

  /** What kind of bot this is, and what it is up to (the Goals tab of a non-progressive bot). */
  function botGoals(target) {
    const entry = runtime.entriesByUsername?.get?.(target.getUsername?.());
    const state = entry?.state ?? runtime.botStatesByName?.get?.(target.getUsername?.());
    const brain = entry?.brain;
    const frame = brain?.frames?.[brain.frames.length - 1];
    let doing = null;
    try {
      doing = frame?.action?.()?.describe?.(brain.context(frame, Date.now())) ?? null;
    } catch {
      doing = null;
    }
    const bottom = brain?.frames?.[0]?.behaviour?.id ?? null;
    const pvp = state?.pvp;
    const team = teamGoals(target);
    if (team) {
      const j = entryOf(target);
      if (j) team.details.push(`Kills: ${j.kills} monsters, ${j.bossKills} bosses, ${j.pkKills} players. Deaths: ${j.deaths}`);
      return { build: "", personality: team.type, activity: team.activity, current: team.goal, longTerm: "", longTermProgress: "", recent: [], details: team.details };
    }
    const type = target.getAttribute?.(AI_BOT_ATTRIBUTE) === true ? "AI bot"
      : pvp?.hotspotId || state?.mode === "pvp" ? "PK bot"
        : bottom === "geLife" || /ge_life|ge-life/.test(String(state?.mode ?? "")) ? "Grand Exchange bot"
          : /bank/.test(String(state?.mode ?? "")) ? "Bank bot"
            : /gather/.test(String(state?.mode ?? "")) ? "Gatherer"
              : bottom ? "Skilling bot" : "Bot";
    const details = [];
    if (pvp) {
      if (pvp.profileId) details.push(`Profile: ${pretty(pvp.profileId)}`);
      if (pvp.archetypeId ?? pvp.archetype) details.push(`Setup: ${pretty(pvp.archetypeId ?? pvp.archetype)}`);
      if (pvp.hotspotId) details.push(`Hotspot: ${pretty(pvp.hotspotId)}`);
      if (pvp.phase) details.push(`Phase: ${pretty(pvp.phase)}${pvp.targetUsername ? ` (target ${pvp.targetUsername})` : ""}`);
    }
    const j = entryOf(target);
    if (j) details.push(`Kills: ${j.kills} monsters, ${j.bossKills} bosses, ${j.pkKills} players. Deaths: ${j.deaths}`);
    // A bot system can say in words what its bot is doing ("bot:doing", "bot:goal"): the GE hub does.
    const saidDoing = target.getAttribute?.("bot:doing");
    const saidGoal = target.getAttribute?.("bot:goal");
    return {
      build: pvp?.profileId ? pretty(pvp.profileId) : "",
      personality: type,
      activity: saidDoing || [bottom ? pretty(bottom) : pretty(state?.mode ?? "idle"), doing].filter(Boolean).join(": "),
      current: saidGoal || (pvp?.phase ? `${pretty(pvp.phase)}${pvp.targetUsername ? ` ${pvp.targetUsername}` : ""}` : saidDoing ? "" : pretty(state?.mode ?? "")),
      longTerm: "",
      longTermProgress: "",
      recent: [],
      details,
    };
  }

  function cashOfAny(target) {
    const coins = core.ItemIdentifiers.COINS;
    const carried = target.getInventory?.()?.getAmount?.(coins) ?? 0;
    let banked = 0;
    for (const bank of teamOrOwnBanks(target)) banked += bank?.getAmount?.(coins) ?? 0;
    return { carried, banked, total: carried + banked };
  }
  /** GE value of what it wears and carries (coins aside). */
  function wornValue(target) {
    let value = 0;
    const add = (item) => {
      const id = item?.getId?.() ?? -1;
      if (id < 0 || id === core.ItemIdentifiers.COINS) return;
      const price = Number(core.ItemDefinition?.forId?.(id)?.getGuidePrice?.() ?? 0) || 0;
      value += price * (item.getAmount?.() ?? 1);
    };
    for (const item of target.getEquipment?.()?.getItems?.() ?? []) add(item);
    for (const item of target.getInventory?.()?.getItems?.() ?? []) add(item);
    return value;
  }

  const geValue = (id) => Math.max(0, Math.floor(Number(core.ItemDefinition?.forId?.(id)?.getGuidePrice?.() ?? 0) || 0));
  const bankTabsOf = (target) => teamOrOwnBanks(target).filter(Boolean);
  // Bank tab: owners may swap a bank item for its GE value in coins.
  const canSell = (viewer) => (viewer?.getRights?.()?.getId?.() ?? 0) >= (PlayerRights?.OWNER?.getId?.() ?? 3);

  /** Bank contents in bank order, one row per item: [id, amount, GE value each]. */
  function bankOf(target) {
    const rows = new Map();
    for (const bank of bankTabsOf(target)) {
      for (const item of bank.getItems?.() ?? []) {
        const id = item?.getId?.() ?? -1;
        const amount = item?.getAmount?.() ?? 0;
        if (id < 0 || amount <= 0) continue;
        const row = rows.get(id);
        if (row) row[1] += amount;
        else rows.set(id, [id, amount, id === core.ItemIdentifiers.COINS ? 1 : geValue(id)]);
      }
    }
    return [...rows.values()];
  }

  /** Deletes every `id` from the bot's bank and adds their GE value to its banked coins. */
  function sellFromBank(viewer, target, id) {
    const coins = core.ItemIdentifiers.COINS;
    if (!Number.isInteger(id) || id < 0 || id === coins) return;
    const tabs = bankTabsOf(target);
    let amount = 0;
    for (const bank of tabs) {
      const held = bank.getAmount?.(id) ?? 0;
      if (held > 0) {
        bank.deleteNumber(id, held);
        amount += held;
      }
    }
    if (amount <= 0) return;
    const name = core.ItemDefinition?.forId?.(id)?.getName?.() ?? `item ${id}`;
    const value = geValue(id) * amount;
    // Coins stack to 2,147,483,647: the rest is lost (and said so).
    const coinTab = tabs.find((bank) => (bank.getAmount?.(coins) ?? 0) > 0) ?? tabs[0];
    const room = Math.max(0, 2147483647 - (coinTab?.getAmount?.(coins) ?? 0));
    const added = Math.min(value, room);
    if (coinTab && added > 0) coinTab.adds(coins, added);
    const text = `${viewer.getUsername?.() ?? "Staff"} swapped ${amount.toLocaleString("en-GB")} ${name} in the bank for ${added.toLocaleString("en-GB")} coins`;
    const record = recordOf(target);
    if (record) hub.addLog?.(record.profile, text);
    viewer.sendMessage?.(`${target.getDisplayName?.() ?? target.getUsername?.()}: ${amount.toLocaleString("en-GB")} x ${name} deleted, +${added.toLocaleString("en-GB")} coins${added < value ? " (coin stack full)" : ""}.`);
    hub.log?.("lookup_bank_sell", { by: viewer.getUsername?.(), bot: target.getUsername?.(), id, amount, coins: added });
  }

  function payloadFor(target, viewer = null) {
    const nowMs = Date.now();
    const record = recordOf(target);
    // Seeded history under a progressive bot's name goes before anything is read (2026-11-23).
    if (record) clearSeeded(target, entryOf(target));
    const skills = skillsOf(target);
    const data = {
      type: "open",
      name: target.getDisplayName?.() ?? target.getUsername?.(),
      username: target.getUsername?.(),
      bot: !!record,
      combat: skills.combat,
      equipment: equipmentOf(target),
      appearance: appearanceOf(target),
      skills: skills.skills,
      totalLevel: skills.totalLevel,
      totalXp: skills.totalXp,
      quests: questsOf(target),
      bossKc: bossKillCounts(target),
      // The bag, slot by slot: [item id, amount] (-1 empty).
      inventory: (target.getInventory?.()?.getItems?.() ?? []).slice(0, 28).map((item) => [item?.getId?.() ?? -1, item?.getAmount?.() ?? 0]),
    };
    if (record || isBot(target)) {
      data.bot = true;
      // Server custom (kofi, 2026-11-26, watchdog): its pets and how many rare drops it has had (Boss KC tab).
      const lookupProfile = record?.profile ?? null;
      data.pets = (lookupProfile?.pets ?? []).map((id) => core.ItemDefinition?.forId?.(id)?.getName?.() ?? `pet ${id}`);
      data.rareDrops = Number(lookupProfile?.rares) || (lookupProfile?.log ?? []).filter((line) => /^(Rare drop|Pet):/.test(String(line?.text ?? ""))).length;
      const j = entryOf(target) ?? { log: [], loot: [], boss: [], pk: [] };
      clearSeeded(target, j);
      const cash = cashOfAny(target);
      // Newest first; each row [item id (-1 unknown), amount, source, seconds ago (-1 unknown), name?].
      const rows = (list) => [...list].filter(([, id, , , name]) => !isJunk(id, name)).reverse()
        .map(([at, id, amount, source, name]) => [id, amount, source, at ? ago(at, nowMs) : -1, ...(name ? [name] : [])]);
      data.loot = rows(j.loot ?? []);
      const book = (record ? [] : bossBookLoot(target)).sort((a, b) => (a[0] || 0) - (b[0] || 0));
      data.bossLoot = rows([...(j.boss ?? []), ...book].sort((a, b) => (a[0] || 0) - (b[0] || 0)).slice(-LOOT_KEPT));
      data.pkLoot = rows(j.pk ?? []);
      data.kills = j.kills ?? 0;
      data.bossKills = (j.bossKills ?? 0) + book.length;
      data.pkKills = j.pkKills ?? 0;
      data.pvp = {
        kills: j.pkKills ?? 0,
        deaths: j.pkDeaths ?? 0,
        streak: j.pkStreak ?? 0,
        best: j.pkBestStreak ?? 0,
        // gp made from PKing and gp lost to PKers, for good (bots:journal-pk).
        made: j.pkMade ?? 0,
        lost: j.pkLost ?? 0,
        victims: Object.entries(j.pkVictims ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 5),
        // Newest first: [name, combat level, seconds ago].
        recent: [...(j.pkRecent ?? [])].reverse().map(([at, name, combat]) => [name, combat ?? 0, ago(at, nowMs)]),
      };
      // Server custom (kofi, 2026-11-23): dice/flower rounds played or hosted (Lookup > Gambling).
      try {
        data.gamble = require("../gamble/GambleStats.PlayerBots").view(target.getUsername?.(), nowMs);
      } catch {
        data.gamble = null;
      }
      data.cash = {
        carried: cash.carried,
        banked: cash.banked,
        total: cash.total,
        worn: wornValue(target),
        earned: record?.profile?.cash?.earned ?? 0,
        sales: record?.profile?.cash?.sales ?? 0,
      };
      data.bank = bankOf(target);
      data.canSell = canSell(viewer);
      if (record?.ghost) {
        try {
          data.goals = goalsOf(record, hub.levelsOf(target));
        } catch {
          data.goals = { build: "Main", personality: "", recent: [] };
        }
        data.goals.activity = record.ghostDoing;
        data.goals.current = record.ghostDoing;
        if (hub.builds?.eligible?.(record.profile)) data.goals.build = hub.builds.label(record.profile);
        data.log = [...(record.profile.log ?? [])].reverse().map((entry) => [ago(entry.at, nowMs), entry.text]);
      } else if (record) {
        data.goals = goalsOf(record, hub.levelsOf(target));
        data.log = [...(record.profile.log ?? [])].reverse().map((entry) => [ago(entry.at, nowMs), entry.text]);
      } else {
        data.goals = botGoals(target);
        data.log = [...(j.log ?? [])].reverse().map(([at, text]) => [ago(at, nowMs), text]);
      }
    }
    // Keep under the plugin message limit: trim the oldest log and loot first.
    for (let guard = 0; guard < 40 && JSON.stringify(data).length > MAX_BYTES; guard++) {
      const lists = ["loot", "bossLoot", "pkLoot", "log", "bank"].filter((key) => (data[key]?.length ?? 0) > 10)
        .sort((a, b) => data[b].length - data[a].length);
      if (!lists.length) break;
      const before = data[lists[0]].length;
      data[lists[0]].length = Math.floor(before * 0.8);
      if (lists[0] === "bank") data.bankHidden = (data.bankHidden ?? 0) + before - data.bank.length;
    }
    return data;
  }

  function open(viewer, target) {
    if (!target?.isRegistered?.()) {
      viewer.sendMessage?.("They aren't online.");
      return;
    }
    viewer.setAttribute?.("bot-lookup:target", target.getUsername?.());
    send(viewer, payloadFor(target, viewer));
  }

  // Slot 8 says Lookup instead of Report.
  api.onCustomEvent?.("report:player-option-label", (query) => {
    query.label = OPTION_LABEL;
  });
  // The label is sent at login by ReportAbuse; logged-in players get it once now too.
  const labelled = new WeakSet();
  api.onPlayerProcess?.(({ player }) => {
    if (player?.isPlayerBot?.() === true || labelled.has(player)) return;
    labelled.add(player);
    player.getPacketSender?.()?.sendPlayerOption?.(OPTION_SLOT, OPTION_LABEL, false);
  });
  // No walking over first: the window opens wherever they are (PlayerOptionPacketListener's route hook).
  api.onCustomEvent?.("player:option-route", (route) => {
    if (route.option !== OPTION_SLOT || route.handled || !route.target) return;
    route.handled = true;
    open(route.player, route.target);
  });
  api.onPlayerOption?.((event) => {
    if (event.option !== OPTION_SLOT || event.handled || !event.target) return;
    event.handled = true;
    open(event.player, event.target);
  });
  // The open window asks for fresh data.
  api.onCustomEvent?.("network:plugin-message", (event) => {
    if (event.channel !== CHANNEL) return;
    event.handled = true;
    const data = event.data ?? {};
    if (data.type === "follow" || data.type === "unfollow") {
      if (!canSell(event.player)) return;
      if (data.type === "unfollow") stopFollowing(event.player, "Stopped following.");
      else startFollowing(event.player, String(data.name ?? ""));
      return;
    }
    if (data.type === "refresh" || data.type === "open" || data.type === "bank-sell") {
      const name = String(data.name ?? event.player.getAttribute?.("bot-lookup:target") ?? "");
      const target = core.World.getPlayerByName?.(name)
        ?? [...records.values()].find((record) => record.player?.isRegistered?.() && (record.player?.getUsername?.() === name || record.player?.getDisplayName?.() === name))?.player
        ?? ghostFor(name);
      // Only owners, and only on bots (never a real player's bank), and only in the game (not a background stand-in).
      if (data.type === "bank-sell" && target?.isRegistered?.() && !target.__ghost && canSell(event.player) && (recordOf(target) || isBot(target))) {
        sellFromBank(event.player, target, Number(data.id));
      }
      if (target?.isRegistered?.()) send(event.player, payloadFor(target, event.player));
      else send(event.player, { type: "gone", name });
    }
  });

  // --- Follow (owners): teleported to a bot, and back to it whenever more than 5 tiles away ---
  const FOLLOW_RANGE = 5;
  const following = new Map(); // viewer -> bot
  function tellFollow(viewer) {
    const bot = following.get(viewer);
    send(viewer, { type: "follow", following: bot ? bot.getDisplayName?.() ?? bot.getUsername?.() : null });
  }
  function jumpTo(viewer, bot) {
    const at = bot.getLocation();
    viewer.getMovementQueue?.()?.reset?.();
    viewer.moveTo?.(new core.Location(at.getX(), at.getY(), at.getZ()));
  }
  function startFollowing(viewer, name) {
    const bot = findBot(name);
    if (!bot) {
      viewer.sendMessage?.(`No bot online called ${name}.`);
      return;
    }
    following.set(viewer, bot);
    jumpTo(viewer, bot);
    viewer.setFollowing?.(bot);
    viewer.sendMessage?.(`Following ${bot.getDisplayName?.() ?? name}. Stop with the Stop button, Lookup's Stop following, or ::unfollow.`);
    tellFollow(viewer);
  }
  function stopFollowing(viewer, message) {
    if (!following.has(viewer)) return;
    following.delete(viewer);
    viewer.setFollowing?.(null);
    if (message) viewer.sendMessage?.(message);
    tellFollow(viewer);
  }
  class FollowTask extends core.Task {
    constructor() {
      super(1, "bot-lookup-follow", false);
    }
    execute() {
      for (const [viewer, bot] of [...following]) {
        try {
          if (!viewer?.isRegistered?.()) {
            following.delete(viewer);
            continue;
          }
          if (!bot?.isRegistered?.()) {
            stopFollowing(viewer, "The bot you were following logged out.");
            continue;
          }
          const a = viewer.getLocation();
          const b = bot.getLocation();
          const far = a.getZ() !== b.getZ() || Math.max(Math.abs(a.getX() - b.getX()), Math.abs(a.getY() - b.getY())) > FOLLOW_RANGE;
          if (far) jumpTo(viewer, bot);
          if (viewer.getFollowing?.() !== bot) viewer.setFollowing?.(bot);
        } catch {
          following.delete(viewer);
        }
      }
    }
  }
  (api.getTaskManager?.() ?? core.TaskManager).submit(new FollowTask());
  api.onPlayerLogout?.(({ player }) => following.delete(player));
  // ::gift <name> <item id> <amount>: to any online player or bot (account or display name, spaces
  // allowed). What fits goes in the bag, the rest in the bank; a stack never passes 2,147,483,647.
  const MAX_STACK = 2147483647;
  function findAnyone(name) {
    const wanted = String(name ?? "").replace(/_/g, " ").trim().toLowerCase();
    if (!wanted) return null;
    const exact = core.World.getPlayerByName?.(wanted);
    if (exact?.isRegistered?.()) return exact;
    const all = [...(core.World.getPlayers?.() ?? [])].filter((player) => player?.isRegistered?.());
    const names = (player) => [player.getUsername?.(), player.getDisplayName?.()].map((value) => String(value ?? "").toLowerCase());
    return all.find((player) => names(player).includes(wanted)) ?? findBot(wanted);
  }
  api.registerCommand?.("gift", ({ player, parts }) => {
    const args = (parts ?? []).slice(1);
    const amount = Number(args.at(-1));
    const id = Number(args.at(-2));
    const name = args.slice(0, -2).join(" ");
    if (!name || !Number.isInteger(id) || id < 0 || !Number.isFinite(amount) || amount < 1) {
      player.sendMessage("Usage: ::gift <name> <item id> <amount>  (e.g. ::gift zezima 995 2147000000)");
      return;
    }
    const definition = core.ItemDefinition?.forId?.(id);
    const itemName = definition?.getName?.();
    if (!itemName || itemName === "null") {
      player.sendMessage(`There is no item ${id}.`);
      return;
    }
    const target = findAnyone(name);
    if (!target) {
      player.sendMessage(`Nobody called ${name} is online.`);
      return;
    }
    const inventory = target.getInventory();
    let left = Math.min(Math.floor(amount), MAX_STACK);
    // The bag first (as much as fits), then the bank.
    const room = Math.max(0, Math.min(left, inventory.getAddableAmount?.(new core.Item(id, left)) ?? 0, MAX_STACK - inventory.getAmount(id)));
    if (room > 0) inventory.adds(id, room);
    inventory.refreshItems?.();
    left -= room;
    let banked = 0;
    if (left > 0) {
      const tabs = teamOrOwnBanks(target).filter(Boolean);
      const bank = tabs.find((tab) => tab.getAmount?.(id) > 0) ?? tabs[0];
      if (bank) {
        banked = Math.max(0, Math.min(left, MAX_STACK - (bank.getAmount?.(id) ?? 0)));
        if (banked > 0) bank.adds(id, banked);
      }
    }
    const given = room + banked;
    const who = target.getDisplayName?.() ?? target.getUsername?.();
    if (given <= 0) {
      player.sendMessage(`${who} has no room for ${itemName} (bag and bank full, or the stack is at its limit).`);
      return;
    }
    const where = banked > 0 ? (room > 0 ? ` (${room.toLocaleString("en-GB")} in the bag, ${banked.toLocaleString("en-GB")} in the bank)` : " (in the bank)") : "";
    player.sendMessage(`Gave ${who} ${given.toLocaleString("en-GB")} x ${itemName} (${id})${where}${given < amount ? `; ${(amount - given).toLocaleString("en-GB")} didn't fit` : ""}.`);
    if (target !== player && target.isPlayerBot?.() !== true) target.sendMessage?.(`${player.getDisplayName?.() ?? "Staff"} gave you ${given.toLocaleString("en-GB")} x ${itemName}${banked > 0 ? " (some in your bank)" : ""}.`);
    const record = recordOf(target);
    if (record) hub.addLog?.(record.profile, `Given ${given.toLocaleString("en-GB")} ${itemName} by ${player.getUsername?.() ?? "staff"}`);
    hub.log?.("gift_command", { by: player.getUsername?.(), to: target.getUsername?.(), id, amount: given });
  }, PlayerRights?.OWNER, "Give anyone online (player or bot) an item: ::gift <name> <item id> <amount>");

  api.registerCommand?.("unfollow", ({ player }) => {
    if (following.has(player)) stopFollowing(player, "Stopped following.");
    else player.sendMessage("You aren't following a bot.");
  }, PlayerRights?.OWNER, "Stop following a bot (Lookup's Follow)");

  /** A bot by name: exact username or display name first, then the start of one (case and _ ignored). */
  function findBot(name) {
    const wanted = String(name ?? "").replace(/_/g, " ").trim().toLowerCase();
    if (!wanted) return null;
    const bots = (core.World.getPlayers?.()?.toArray?.() ?? [...(core.World.getPlayers?.() ?? [])])
      .filter((player) => player?.isPlayerBot?.() === true && player.isRegistered?.());
    const names = (player) => [player.getUsername?.(), player.getDisplayName?.()].map((value) => String(value ?? "").toLowerCase());
    return bots.find((player) => names(player).includes(wanted))
      ?? bots.find((player) => names(player).some((value) => value.startsWith(wanted)))
      ?? null;
  }

  api.registerCommand?.("teletobot", ({ player, parts }) => {
    const name = (parts ?? []).slice(1).join(" ");
    if (!name.trim()) {
      player.sendMessage("Usage: ::teletobot <bot name> (the start of the name is enough)");
      return;
    }
    const bot = findBot(name);
    if (!bot) {
      player.sendMessage(`No bot called ${name.replace(/_/g, " ")} is online.`);
      return;
    }
    player.moveTo?.(bot.getLocation().clone());
    const at = bot.getLocation();
    player.sendMessage(`Teleported to ${bot.getDisplayName?.() ?? bot.getUsername()} at ${at.getX()},${at.getY()},${at.getZ()}.`);
  }, PlayerRights?.OWNER, "Teleport to any bot: ::teletobot <name>");

  api.registerCommand?.("lookup", ({ player, parts }) => {
    const name = (parts ?? []).slice(1).join(" ").replace(/_/g, " ").trim();
    if (!name) {
      player.sendMessage("Usage: ::lookup <name>");
      return;
    }
    const lower = name.toLowerCase();
    const target = core.World.getPlayerByName?.(name)
      ?? [...records.values()].find((record) => record.player?.isRegistered?.() &&
        (record.profile.name.toLowerCase().startsWith(lower) || String(record.player.getDisplayName?.() ?? "").toLowerCase().startsWith(lower)))?.player
      ?? ghostFor(name, true);
    if (!target) {
      player.sendMessage(`Nobody called ${name} is online.`);
      return;
    }
    open(player, target);
  }, PlayerRights?.PLAYER ?? PlayerRights?.NONE, "Look up a player or progressive bot: ::lookup <name>");

  return { open, payloadFor };
}

module.exports = { registerLookup, BUILDS, CHANNEL };
