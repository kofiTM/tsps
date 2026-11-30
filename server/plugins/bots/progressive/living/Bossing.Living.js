"use strict";

/**
 * Bossing in the Living World background (server custom, kofi, 2026-11-25).
 *
 * Kofi: every boss available in the background; bots meet each boss's lowest Wiki entry (levels, quests, Slayer level
 * and task), earn Slayer points and unlock boss tasks ("Like a boss"), do the quests bosses are locked behind, work
 * towards one of each item a boss needs (Wiki strategies: budget, then best in slot); GIM teams do team bosses together;
 * Jad, the Inferno and the Colosseum can be failed; loot is kept (gear, uniques, supplies) or sold / alched; every kill
 * counts in the bot's Lookup (Boss KC, Boss loot); rare drops are broadcast; ::wd Living World shows Bossing and Group
 * bossing.
 *
 * Data: plugins/bots/data/living/bosses.json. Drops are rolled from the server's real tables ("npc-drops:roll-unattended",
 * as BossBotKills does); raids, Barrows and the challenges use their own small tables there. Nothing spawns in the world.
 *
 * World.Living.js calls: pick(profile, nowMs) (a job: boss or slayer), work(profile, doing, minutes) -> XP gained,
 * finish(profile, doing) -> feed text, capture(record, profile) at logout, applyLogin(record) at login,
 * questChance(profile, entry), summary(filter, fits).
 */

const fs = require("fs");
const path = require("path");

const DATA_PATH = path.join(__dirname, "..", "..", "data", "living", "bosses.json");
const MASTERS_PATH = path.join(__dirname, "..", "..", "..", "skills", "data", "slayer-masters.json");
const MINUTE_MS = 60000;
const HOUR_MS = 60 * MINUTE_MS;
const BOSS_CHANCE = 0.22;
const SLAYER_CHANCE = 0.12;
const RARE_BROADCASTS_PER_MINUTE = 6;
const NOT_A_RARE = /clue scroll|scroll box|ensouled|totem|key \(|brimstone key|larran/i;
const KEEP_NAME = /(potion|brew|restore|shark|anglerfish|karambwan|manta ray|dark crab|bones$|dragonhide|dragon leather|seed$|seeds$|clue scroll|casket|key$|totem|tokkul|splinters)/i;
const BARROWS_PIECES = ["Ahrim's hood", "Ahrim's robetop", "Ahrim's robeskirt", "Ahrim's staff", "Dharok's helm", "Dharok's platebody",
  "Dharok's platelegs", "Dharok's greataxe", "Guthan's helm", "Guthan's platebody", "Guthan's chainskirt", "Guthan's warspear",
  "Karil's coif", "Karil's leathertop", "Karil's leatherskirt", "Karil's crossbow", "Torag's helm", "Torag's platebody",
  "Torag's platelegs", "Torag's hammers", "Verac's helm", "Verac's brassard", "Verac's plateskirt", "Verac's flail"];
const MELEE = ["attack", "strength", "defence"];

let DropNews = null;
try {
  DropNews = require("../../../npcs/DropNews.NpcDrops");
} catch {
  DropNews = null;
}
let EarnedGear = null;
try {
  EarnedGear = require("../../lib/EarnedGear.PlayerBots");
} catch {
  EarnedGear = null;
}

const rand = (low, high) => low + Math.random() * (high - low);
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const squash = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const roll = (count) => Math.floor(count) + (Math.random() < count - Math.floor(count) ? 1 : 0);

function createBossing(options) {
  const { core, hub, api, log, allProfiles, levelOf, combatOf, addXp, addItem, isGim, isIron, isLive, inBackground, nameOf,
    push, builds, membersTotal, questKnown } = options;
  const emit = (name, request) => {
    try { api?.emitCustomEvent?.(name, request); } catch { /* a listener failed */ }
    return request;
  };
  let data = { bosses: [], slayer: {} };
  try {
    data = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
  } catch (error) {
    log("living_bossing_load_failed", { error: String(error?.message ?? error) });
  }
  let masters = [];
  try {
    const raw = JSON.parse(fs.readFileSync(MASTERS_PATH, "utf8"));
    masters = Object.values(raw.masters ?? {}).map((master) => ({ name: master.names?.[0], combat: Number(master.combat) || 0,
      slayer: Number(master.slayer) || 1, points: Number(master.points) || 0, wild: master.wilderness === true }))
      .filter((master) => master.name && !master.wild);
    data.streakMultipliers = raw.streakMultipliers ?? [];
    data.freeTasks = Number(raw.freeTasks ?? 4);
  } catch {
    masters = [];
  }
  const slayerCfg = data.slayer ?? {};
  const bosses = (data.bosses ?? []).map((boss) => ({ kind: "boss", ...boss, levels: boss.levels ?? {}, quests: boss.quests ?? [],
    gear: { budget: boss.gear?.budget ?? [], bis: boss.gear?.bis ?? [] } }));
  const byKey = new Map(bosses.map((boss) => [boss.key, boss]));

  // --- item names to ids (ItemIdentifiers first, else the cache once) ---
  let nameIndex = null;
  const unknownNames = new Set();
  function itemIdOf(name) {
    if (!name) return null;
    const guess = String(name).toUpperCase().replace(/'/g, "").replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
    for (const key of [guess, `${guess}_`]) {
      const id = core.ItemIdentifiers?.[key];
      if (Number.isInteger(id)) return id;
    }
    if (!nameIndex) {
      nameIndex = new Map();
      try {
        const count = Number(core.CacheDefinitions?.getCounts?.()?.items ?? 0);
        for (let id = 0; id < count; id++) {
          const item = core.CacheDefinitions.getItem(id);
          const key = String(item?.name ?? "").toLowerCase();
          if (!key || key === "null" || nameIndex.has(key)) continue;
          if (Number(item?.notedTemplate ?? item?.noteTemplate ?? -1) >= 0) continue;
          nameIndex.set(key, id);
        }
      } catch (error) {
        log("living_bossing_items_failed", { error: String(error?.message ?? error) });
      }
    }
    const id = nameIndex.get(String(name).toLowerCase());
    if (!Number.isInteger(id) && !unknownNames.has(name)) {
      unknownNames.add(name);
      log("living_bossing_unknown_item", { name });
    }
    return Number.isInteger(id) ? id : null;
  }
  const itemName = (id) => {
    try { return core.ItemDefinition?.forId?.(id)?.getName?.() ?? `item ${id}`; } catch { return `item ${id}`; }
  };
  const gearIds = new Map(); // boss key -> { budget: [ids], bis: [ids] }
  function gearOf(boss) {
    if (!gearIds.has(boss.key)) {
      gearIds.set(boss.key, { budget: boss.gear.budget.map(itemIdOf).filter(Number.isInteger), bis: boss.gear.bis.map(itemIdOf).filter(Number.isInteger) });
    }
    return gearIds.get(boss.key);
  }
  let keepIds = null;
  function keepSet() {
    if (keepIds) return keepIds;
    keepIds = new Set();
    for (const boss of bosses) {
      const gear = gearOf(boss);
      for (const id of [...gear.budget, ...gear.bis]) keepIds.add(id);
      for (const [name] of boss.uniques ?? []) { const id = itemIdOf(name); if (id !== null) keepIds.add(id); }
      for (const name of [boss.reward, boss.pet].filter(Boolean)) { const id = itemIdOf(name); if (id !== null) keepIds.add(id); }
    }
    for (const name of BARROWS_PIECES) { const id = itemIdOf(name); if (id !== null) keepIds.add(id); }
    return keepIds;
  }

  // --- drop tables ---
  let npcIds = null;
  const missingTables = new Set();
  function npcIdOf(name) {
    if (!npcIds || !npcIds.size) {
      const request = emit("npc-drops:bosses", { list: [] });
      npcIds = new Map((request.list ?? []).map((boss) => [String(boss.name).toLowerCase(), boss.npcId]));
    }
    return npcIds.get(String(name).toLowerCase()) ?? fileNpcId(name);
  }
  // Watchdog (2026-11-26, kofi: "please add scurrius, make sure all bosses and their loot is working correctly"):
  // Scurrius has drop tables (data/definitions/npc-drops.json: scurrius, NPC 7221) but the drops plugin doesn't list
  // him as a boss, so the 282 kills bots had made of him gave no loot. A name the boss list lacks is looked up in the
  // drop file itself (an NPC of that name, or wiki page, with a table).
  let fileNpcs = null;
  function fileNpcId(name) {
    if (!fileNpcs) {
      fileNpcs = new Map();
      try {
        const file = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "..", "..", "data", "definitions", "npc-drops.json"), "utf8"));
        for (const npc of Object.values(file.npcs ?? {})) {
          if (!Number.isInteger(npc?.npc_id) || !(npc.tables ?? []).length) continue;
          for (const key of [npc.name, npc.wiki_page, npc.cache_name]) {
            const lower = String(key ?? "").toLowerCase();
            if (lower && !fileNpcs.has(lower)) fileNpcs.set(lower, npc.npc_id);
          }
        }
      } catch (error) {
        log("living_bossing_drop_file_failed", { error: String(error?.message ?? error) });
      }
    }
    return fileNpcs.get(String(name).toLowerCase()) ?? null;
  }
  function rollTable(name) {
    const npcId = npcIdOf(name);
    if (!Number.isInteger(npcId)) {
      if (!missingTables.has(name)) {
        missingTables.add(name);
        log("living_bossing_no_table", { boss: name });
      }
      return null;
    }
    const request = emit("npc-drops:roll-unattended", { npcId, drops: [] });
    return (request.drops ?? []).filter((drop) => Number.isInteger(drop?.itemId) && drop.amount > 0);
  }

  // --- the bot's own state ---
  const lv = (profile, skill) => levelOf(profile, skill);
  const doneQuest = (profile, key) => {
    if (!questKnown(key)) return true; // a quest this server doesn't have doesn't lock anything
    const quests = profile.lw?.quests;
    if (!Array.isArray(quests)) return false;
    const want = squash(key);
    return quests.some((done) => squash(done) === want || squash(done).startsWith(want) || want.startsWith(squash(done)) && squash(done).length > 8);
  };
  const ownedIds = (profile) => {
    const lw = profile.lw ?? {};
    const owned = new Set(lw.bossGear ?? []);
    for (const [id, amount] of Object.entries(lw.items ?? {})) if (Number(amount) > 0) owned.add(Number(id));
    for (const [id, amount] of Object.entries(lw.gain?.items ?? {})) if (Number(amount) > 0) owned.add(Number(id));
    if (isGim(profile)) {
      for (const mate of allProfiles()) {
        if (mate === profile || !isGim(mate) || mate.team !== profile.team) continue;
        for (const id of mate.lw?.bossGear ?? []) owned.add(id);
        for (const [id, amount] of Object.entries(mate.lw?.gain?.items ?? {})) if (Number(amount) > 0) owned.add(Number(id));
      }
    }
    return owned;
  };
  function tierOf(profile, boss) {
    const gear = gearOf(boss);
    const owned = ownedIds(profile);
    // Server custom (kofi, 2026-11-25 23:55): the Bow of Faerdhinen ((c) counts as one) only with the full crystal armour.
    const c = crystalIds();
    if (c.bowfaC !== null && c.bowfa !== null && owned.has(c.bowfaC)) owned.add(c.bowfa);
    if (![c.helm, c.body, c.legs].every((id) => id !== null && owned.has(id))) {
      owned.delete(c.bowfa);
      owned.delete(c.bowfaC);
    }
    const bis = gear.bis.filter((id) => owned.has(id)).length;
    const budget = gear.budget.filter((id) => owned.has(id)).length;
    if (bis >= Math.min(2, gear.bis.length || 99)) return "bis";
    if (budget >= Math.min(2, gear.budget.length || 99) || bis > 0) return "budget";
    // Light (unknown bank) bots well past the levels fight as if they had the budget gear.
    if (profile.lw?.light && Object.entries(boss.levels).every(([skill, need]) => lv(profile, skill) >= need + 8)) return "budget";
    return gear.budget.length ? "none" : "budget";
  }
  const TIER = { none: { kph: 0.55, risk: 2, success: 0.5 }, budget: { kph: 0.85, risk: 1, success: 0.8 }, bis: { kph: 1.15, risk: 0.5, success: 1.1 } };
  function levelMargin(profile, boss) {
    const entries = Object.entries(boss.levels);
    if (!entries.length) return 1;
    let sum = 0;
    for (const [skill, need] of entries) {
      const rec = boss.rec?.[skill] ?? need + 15;
      sum += clamp((lv(profile, skill) - need) / Math.max(1, rec - need), 0, 1);
    }
    return sum / entries.length;
  }
  function slayerOf(profile) {
    const lw = profile.lw;
    lw.slayer ??= { points: 0, base: null, unlocks: [], streak: 5, task: null };
    return lw.slayer;
  }

  /** Whether `profile` may do `boss` now (on its own; teams are checked by the caller). */
  function meets(profile, boss, { forTask = false } = {}) {
    const total = Number(profile.total) || 0;
    if (total < membersTotal()) return false;
    if (builds?.peaceful?.(profile)) return false;
    if ((Number(combatOf(profile)) || 3) < (boss.combat ?? 0)) return false;
    for (const [skill, need] of Object.entries(boss.levels)) {
      if (lv(profile, skill) < need) return false;
      if (builds?.capOf && builds.capOf(profile, skill) < need) return false;
    }
    for (const key of boss.quests) if (!doneQuest(profile, key)) return false;
    if (boss.slayer) {
      if (lv(profile, "slayer") < boss.slayer) return false;
      const task = slayerOf(profile).task;
      if (!forTask && !(task && (task.boss === boss.key || task.cat === boss.task))) return false;
    }
    if (boss.needsItem) {
      const id = itemIdOf(boss.needsItem);
      if (id !== null && !ownedIds(profile).has(id) && !(profile.lw?.capes ?? []).includes(boss.needsItem)) return false;
    }
    for (const [key, kills] of Object.entries(boss.needsKc ?? {})) if ((profile.lw?.bossKc?.[key] ?? 0) < kills) return false;
    return true;
  }

  const teammates = (profile) => allProfiles().filter((mate) => mate !== profile && isGim(mate) && mate.team === profile.team);
  const pvmLeaning = (profile) => /pvm|milestone|collection/i.test(String(profile.persona ?? "")) ? 1.6 : 1;

  // --- picking a job ---
  function pick(profile, nowMs, { force = false } = {}) {
    if (!profile.lw || builds?.peaceful?.(profile)) return null;
    const slayer = slayerOf(profile);
    // On a Slayer task that leads to a boss it can fight: that first.
    if (slayer.task && slayer.task.kills > 0) {
      const boss = slayer.task.boss ? byKey.get(slayer.task.boss) : bosses.find((entry) => entry.task === slayer.task.cat && meets(profile, entry));
      if (boss && meets(profile, boss)) return startBoss(profile, boss, nowMs, { onTask: true });
      slayer.task = null;
    }
    if (!force && Math.random() < SLAYER_CHANCE * pvmLeaning(profile) && canSlay(profile)) return startSlayer(profile, nowMs);
    if (!force && Math.random() >= BOSS_CHANCE * pvmLeaning(profile) * (isGim(profile) ? 1.3 : 1)) return null;
    const options = bosses.filter((boss) => meets(profile, boss));
    if (!options.length) return null;
    const weights = options.map((boss) => {
      let weight = 1 + (boss.combat ?? 0) / 60;
      if (boss.kind === "challenge") weight *= (profile.lw?.capes ?? []).includes(boss.reward) && boss.key === "fight_caves" ? 0.2 : 1.4;
      if (isGim(profile) && boss.team && boss.team.max > 1) weight *= 2;
      if (tierOf(profile, boss) === "none") weight *= 0.4;
      return weight;
    });
    let left = Math.random() * weights.reduce((sum, weight) => sum + weight, 0);
    const index = weights.findIndex((weight) => (left -= weight) < 0);
    return startBoss(profile, options[index < 0 ? 0 : index], nowMs);
  }

  function startBoss(profile, boss, nowMs, { onTask = false } = {}) {
    const span = boss.kind === "challenge" ? (boss.key === "inferno" ? [90, 150] : boss.key === "fight_caves" ? [50, 90] : [40, 70]) : [20, 40];
    let size = 1;
    let members = null;
    const team = boss.team;
    if (team && team.max > 1) {
      if (isGim(profile)) {
        // A GIM team: 1 or 2 teammates, or the whole team, come along (Kofi, 2026-11-25 23:36). Background ones first (they
        // drop what they were doing); for an always-live team (Tick Perfect) live ones are pulled in too (Progressive's lwJoin).
        const able = teammates(profile).filter((mate) => mate.lw?.doing?.kind !== "boss" && !mate.lwJoin && meets(mate, boss));
        const background = able.filter((mate) => mate.lw && inBackground(mate, nowMs));
        const live = hub.alwaysLiveTeam?.(profile.team) ? able.filter((mate) => isLive(mate)) : [];
        const room = Math.max(1, team.max - 1);
        const roll = Math.random();
        const want = Math.max((team.min ?? 1) - 1, Math.min(room, roll < 0.4 ? 1 : roll < 0.75 ? 2 : room));
        const shuffle = (list) => list.map((mate) => [Math.random(), mate]).sort((a, b) => a[0] - b[0]).map(([, mate]) => mate);
        const joiners = [...shuffle(background), ...shuffle(live)].slice(0, want);
        if (joiners.length + 1 < (team.min ?? 1)) {
          if (!(team.solo > 0)) return null;
        } else {
          size = joiners.length + 1;
          members = [nameOf(profile), ...joiners.map(nameOf)];
          const run = `${profile.team}:${boss.key}:${nowMs}`;
          for (const mate of joiners) {
            const doing = { kind: "boss", key: boss.key, label: `Group bossing: ${boss.name} with the team`, left: rand(...span), startedAt: nowMs, xp: 0,
              kills: 0, deaths: 0, team: size, run, members, leader: false };
            if (isLive(mate)) mate.lwJoin = { at: nowMs, doing };
            else mate.lw.doing = doing;
          }
          members.run = run;
        }
      } else if ((team.min ?? 1) > 1 || team.solo === 0) {
        // Everyone else finds a group most of the time (a world's teams), else skips it.
        if (Math.random() < 0.5) return null;
        size = Math.max(team.min ?? 2, Math.min(team.max, 2 + Math.floor(Math.random() * 3)));
      }
    }
    if (size === 1 && team && !(team.solo > 0) && (team.min ?? 1) > 1) return null;
    const label = size > 1 ? `Group bossing: ${boss.name} (team of ${size})` : boss.kind === "challenge" ? `Attempting ${boss.name}` : `Bossing: ${boss.name}`;
    const task = onTask ? slayerOf(profile).task : null;
    return { kind: "boss", key: boss.key, label: task ? `${label} (Slayer task)` : label, left: rand(...span), startedAt: nowMs, xp: 0, kills: 0, deaths: 0,
      team: size, run: members?.run ?? null, members, leader: true, onTask: Boolean(task) };
  }

  /**
   * Kofi, 2026-11-27 22:27 (Zezima's boss trips: "when he gets to the boss let him enter the living world to kill it"):
   * the boss a bot has travelled to in the game, started for it here. Null when it can't fight that boss (levels,
   * quests, an item or kills it needs) or no group was found for a team boss.
   */
  function startFor(profile, key, nowMs) {
    const boss = byKey.get(key);
    if (!boss || !profile?.lw || !meets(profile, boss, { forTask: true })) return null;
    let job = null;
    for (let tries = 0; tries < 4 && !job; tries++) job = startBoss(profile, boss, nowMs);
    return job;
  }

  // --- Slayer ---
  function canSlay(profile) {
    return (Number(profile.total) || 0) >= membersTotal() && (Number(combatOf(profile)) || 3) >= 40 && !builds?.peaceful?.(profile);
  }
  function masterFor(profile) {
    const combat = Number(combatOf(profile)) || 3;
    const slay = lv(profile, "slayer");
    return masters.filter((master) => combat >= master.combat && slay >= master.slayer && master.points > 0)
      .sort((a, b) => b.points - a.points)[0] ?? masters.find((master) => master.name === "Turael") ?? null;
  }
  function startSlayer(profile, nowMs) {
    const master = masterFor(profile);
    const slay = lv(profile, "slayer");
    const slayer = slayerOf(profile);
    // A boss task (Like a boss, Konar / Nieve / Duradel), else a regular task: the ones a Slayer boss hangs on by weight.
    const bossTasks = slayer.unlocks.includes(slayerCfg.likeABoss?.name ?? "Like a boss") && (slayerCfg.bossTaskMasters ?? []).includes(master?.name);
    let task = null;
    if (bossTasks && Math.random() < Number(slayerCfg.bossTaskChance ?? 0.08)) {
      const options = bosses.filter((boss) => boss.kind === "boss" && !((boss.team?.min ?? 1) > 1) && meets(profile, boss, { forTask: true }));
      const boss = options[Math.floor(Math.random() * options.length)];
      if (boss) task = { boss: boss.key, kills: Math.floor(rand(3, 35)), master: master?.name };
    }
    if (!task) {
      const cats = (slayerCfg.categories ?? []).filter(([, level]) => slay >= level);
      let pickCat = null;
      for (const [cat, , chance] of cats) if (!pickCat && Math.random() < chance) pickCat = cat;
      task = { cat: pickCat ?? "other", kills: pickCat ? Math.floor(rand(10, 30)) : 0, master: master?.name };
    }
    const what = task.boss ? `boss task (${byKey.get(task.boss)?.name})` : task.cat === "other" ? "a task" : `${task.cat}s`;
    return { kind: "slayer", key: "slayer", label: `Slayer: ${what} from ${master?.name ?? "a master"}`, left: rand(...(slayerCfg.taskMinutes ?? [35, 70])),
      startedAt: nowMs, xp: 0, task };
  }
  function slayerXpPerHour(level) {
    let rate = 12000;
    for (const [from, xp] of slayerCfg.xpPerHour ?? []) if (level >= from) rate = xp;
    return rate;
  }
  function streakPoints(master, streak) {
    if (!master?.points) return 0;
    if (streak <= Number(data.freeTasks ?? 4)) return 0;
    for (const [every, times] of data.streakMultipliers ?? []) if (streak % every === 0) return master.points * times;
    return master.points;
  }
  // --- Slayer helmet and Combat Achievements (server custom, kofi, 2026-11-26: "introduce the slayer helm and upgrades
  // ... through slayer unlocks and the tzkal zuk helm for when bots finish all combat achievements") ---
  // A black mask (bought at the GE, or a Cave horror drop for an ironman) is made into a Slayer helmet with the
  // "Malevolent masquerade" unlock (400 points, 55 Crafting, 10 Defence, the parts from a Slayer master). Recolours: a
  // boss head and 1,000 points each (King black bonnet, Kalphite khat...), TzTok / Vampyric / Tzkal from the Elite /
  // Master / Grandmaster Combat Achievements. Imbued at the Nightmare Zone (Minigames.Living.js). Its items are in
  // World.Living.js' watched list, so what the bot really owns is what counts.
  const helmCfg = { unlockCost: 400, crafting: 55, defence: 10, partsCost: 5000, maskPrice: 900000, maskSlayer: 58, maskQuest: "Cabin Fever",
    maskChance: 0.03, recolourCost: 1000, boost: { mask: 1.08, helm: 1.1, imbued: 1.13 }, ...(slayerCfg.helmet ?? {}) };
  const helmItem = (key) => {
    const id = core.ItemIdentifiers?.[key];
    return Number.isInteger(id) ? id : null;
  };
  // In rank order: a bot wears the highest colour it has unlocked.
  const HELM_COLOURS = ["", "BLACK_", "GREEN_", "RED_", "PURPLE_", "TURQUOISE_", "HYDRA_", "TWISTED_", "ARAXYTE_", "TZTOK_", "VAMPYRIC_", "TZKAL_"];
  const HELM_HEADS = [["BLACK_", "KBD_HEADS", "King black bonnet"], ["GREEN_", "KQ_HEAD", "Kalphite khat"], ["RED_", "ABYSSAL_HEAD", "Unholy helmet"],
    ["PURPLE_", "DARK_CLAW", "Dark Mantle"], ["TURQUOISE_", "VORKATHS_HEAD", "Undead Head"], ["HYDRA_", "ALCHEMICAL_HYDRA_HEADS", "Use more head"],
    ["TWISTED_", "TWISTED_HORNS", "Twisted Vision"], ["ARAXYTE_", "ARAXYTE_HEAD", "Eye see you"]];
  const HELM_CA = [["TZTOK_", 4], ["VAMPYRIC_", 5], ["TZKAL_", 6]]; // Elite, Master, Grandmaster
  const MASK_KEYS = ["BLACK_MASK", ...Array.from({ length: 10 }, (unused, index) => `BLACK_MASK_${index + 1}_`)];
  const ownsItem = (profile, id) => id !== null && (Number(profile.lw?.items?.[id]) || 0) > 0;
  const helmKey = (colour, imbued) => `${colour}SLAYER_HELMET${imbued ? "_I_" : ""}`;
  function helmOf(profile) {
    for (let rank = HELM_COLOURS.length - 1; rank >= 0; rank--) {
      for (const imbued of [true, false]) {
        const id = helmItem(helmKey(HELM_COLOURS[rank], imbued));
        if (ownsItem(profile, id)) return { id, rank, imbued };
      }
    }
    return null;
  }
  function maskOf(profile) {
    for (const imbued of [true, false]) {
      for (const key of MASK_KEYS) {
        const id = helmItem(imbued ? `${key}${key.endsWith("_") ? "" : "_"}I_` : key);
        if (ownsItem(profile, id)) return { id, imbued };
      }
    }
    return null;
  }
  /** Slayer XP on a task with the helmet (or mask) on: its accuracy and damage bonus as a faster task. */
  function helmBoost(profile) {
    const helm = helmOf(profile);
    if (helm) return helm.imbued ? helmCfg.boost.imbued : helmCfg.boost.helm;
    return maskOf(profile) ? helmCfg.boost.mask : 1;
  }
  // Combat Achievements in the background, tied to the server's real task list (Kofi, 2026-11-26: "tie them to the real
  // tasks"): every task in plugins/achievements/combatachievements (read from the cache: its tier, its monster, its
  // kill count). A background bot fights no real fight, so a task counts as done from its kills of that task's monster:
  // a kill-count task at its own count, any other task (perfect, speed, restriction...) after `practice` kills for its
  // tier. A tier is done as the server does it: every task of that tier and the tiers below. Kills are kept on the bot
  // (profile.kcAll); a monster the background has no boss for goes by combat level and total boss kills.
  const caCfg = { practice: [3, 10, 25, 60, 120, 250], otherCombat: [40, 60, 80, 95, 105, 115], otherKills: [10, 50, 200, 600, 1500, 4000],
    ...(data.combatAchievements ?? {}) };
  const CA_NAMES = ["Easy", "Medium", "Hard", "Elite", "Master", "Grandmaster"];
  const CA_ALIASES = [[/^dk/, "dagannoth_kings"], [/tztokjad/, "fight_caves"], [/tzkalzuk/, "inferno"], [/solheredit|colosseum/, "fortis_colosseum"],
    [/corruptedhunllef|corruptedgauntlet/, "corrupted_gauntlet"], [/crystallinehunllef|^thegauntlet|^gauntlet/, "the_gauntlet"], [/nightmare/, "the_nightmare"],
    [/chambersofxeric/, "chambers_of_xeric"], [/theatreofblood/, "theatre_of_blood"], [/tombsofamascut/, "tombs_of_amascut"]];
  const CA_MINIGAMES = ["wintertodt", "tempoross", "zalcano"];
  const caSquash = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const caCreatedAt = Date.now();
  let caTasks = null; // [{ tier, source: boss key | "mg:<key>" | null, need }]
  function caLoad() {
    if (caTasks) return caTasks;
    // Not while plugins are still loading (requiring a server module early broke Construction at 03:27).
    if (Date.now() - caCreatedAt < 90000) return null;
    try {
      const Data = require(path.join(__dirname, "..", "..", "..", "achievements", "combatachievements", "Data.CombatAchievements"));
      const sourceOf = new Map();
      const find = (name) => {
        const a = caSquash(name);
        const swapped = /^(.+), the$/i.exec(String(name)) ? caSquash(`the ${/^(.+), the$/i.exec(String(name))[1]}`) : a;
        for (const [pattern, key] of CA_ALIASES) if (pattern.test(a) && byKey.has(key)) return key;
        for (const key of CA_MINIGAMES) if (a === key) return `mg:${key}`;
        const hit = bosses.find((boss) => [caSquash(boss.key), caSquash(boss.name)].some((each) => each === a || each === swapped || each === `the${a}`));
        return hit?.key ?? null;
      };
      const list = [];
      for (const task of Data.tasks().values()) {
        const name = task.monster?.name ?? "";
        if (!sourceOf.has(name)) sourceOf.set(name, find(name));
        const tier = clamp(Number(task.tier) || 1, 1, 6);
        list.push({ tier, source: sourceOf.get(name), need: Number(task.killCount) > 0 ? Number(task.killCount) : caCfg.practice[tier - 1] });
      }
      if (!list.length) return null;
      caTasks = list;
      log("living_combat_achievements_ready", { tasks: list.length, perTier: CA_NAMES.map((unused, index) => list.filter((task) => task.tier === index + 1).length),
        monsters: sourceOf.size, noBoss: [...sourceOf].filter(([, source]) => !source).map(([name]) => name).slice(0, 40) });
    } catch (error) {
      log("living_combat_achievements_failed", { error: String(error?.message ?? error) });
    }
    return caTasks;
  }
  /** { tier (0-6), done, total }: its Combat Achievements as the background counts them. */
  function caProgress(profile) {
    const tasks = caLoad();
    if (!tasks) return null;
    const kc = profile.kcAll ?? {};
    const mgKc = profile.mg?.kc ?? {};
    const totalKills = Object.values(kc).reduce((sum, kills) => sum + (Number(kills) || 0), 0);
    const combat = Number(combatOf(profile)) || 3;
    const open = [0, 0, 0, 0, 0, 0];
    let done = 0;
    for (const task of tasks) {
      const ok = task.source === null
        ? combat >= caCfg.otherCombat[task.tier - 1] && totalKills >= caCfg.otherKills[task.tier - 1]
        : (task.source.startsWith("mg:") ? Number(mgKc[task.source.slice(3)]) || 0 : Number(kc[task.source]) || 0) >= task.need;
      if (ok) done++;
      else open[task.tier - 1]++;
    }
    let tier = 0;
    while (tier < 6 && open[tier] === 0) tier++;
    return { tier, done, total: tasks.length };
  }
  function caTier(profile) {
    const progress = caProgress(profile);
    if (!progress) return Number(profile.ca) || 0;
    profile.caDone = [progress.done, progress.total];
    return progress.tier;
  }
  const CA_TIERS = CA_NAMES.map((name) => ({ name }));
  /** After a task: an ironman's black mask from Cave horrors (about one task in thirty once it can be assigned them). */
  function maskRoll(profile) {
    if (!profile.lw?.items || helmOf(profile) || maskOf(profile)) return;
    if (lv(profile, "slayer") < helmCfg.maskSlayer || !doneQuest(profile, helmCfg.maskQuest) || Math.random() >= helmCfg.maskChance) return;
    const id = helmItem("BLACK_MASK_10_") ?? helmItem("BLACK_MASK");
    if (id === null) return;
    addItem(profile.lw, id, 1);
    hub.addLog?.(profile, "Got a Black mask from a Cave horror task (Living World)");
    log("living_slayer_mask", { bot: profile.name, how: "drop" });
  }
  /** The mask bought, the helmet made, and its best colour put on. Called after a Slayer task and after boss kills. */
  function helmUpkeep(profile) {
    if (!profile.lw?.items) return;
    const slayer = slayerOf(profile);
    const tier = caTier(profile);
    if (tier > (Number(profile.ca) || 0)) {
      profile.ca = tier;
      hub.addLog?.(profile, `Completed the ${CA_TIERS[tier - 1].name} Combat Achievements (Living World)`);
      log("living_combat_achievements", { bot: profile.name, tier: CA_TIERS[tier - 1].name });
    }
    let helm = helmOf(profile);
    if (!helm) {
      const canMake = slayer.points >= helmCfg.unlockCost && lv(profile, "crafting") >= helmCfg.crafting && lv(profile, "defence") >= helmCfg.defence;
      let mask = maskOf(profile);
      if (!mask && canMake && !isIron(profile) && coinsOf(profile) >= helmCfg.maskPrice + helmCfg.partsCost + tactics.reserve) {
        const id = helmItem("BLACK_MASK");
        if (id !== null) {
          addItem(profile.lw, COINS_ID, -helmCfg.maskPrice);
          addItem(profile.lw, id, 1);
          hub.addLog?.(profile, `Bought a Black mask for ${helmCfg.maskPrice.toLocaleString("en-GB")} coins (Living World)`);
          log("living_slayer_mask", { bot: profile.name, how: "bought" });
          mask = { id, imbued: false };
        }
      }
      if (!mask || !canMake || coinsOf(profile) < helmCfg.partsCost) return;
      const made = helmItem(helmKey("", mask.imbued));
      if (made === null) return;
      slayer.points -= helmCfg.unlockCost;
      slayer.bought = [...new Set([...(slayer.bought ?? []), "Malevolent masquerade"])];
      addItem(profile.lw, COINS_ID, -helmCfg.partsCost);
      addItem(profile.lw, mask.id, -1);
      addItem(profile.lw, made, 1);
      hub.addLog?.(profile, `Made a Slayer helmet${mask.imbued ? " (i)" : ""}: Malevolent masquerade for ${helmCfg.unlockCost} Slayer points (Living World)`);
      log("living_slayer_helm", { bot: profile.name, imbued: mask.imbued });
      helm = { id: made, rank: 0, imbued: mask.imbued };
    }
    // Recolours it has unlocked (kept on the bot), and one more if it has the head and the points.
    const unlocked = new Set(profile.helmColours ?? []);
    for (const [colour, headKey, unlock] of HELM_HEADS) {
      const head = helmItem(headKey);
      if (unlocked.has(colour) || !ownsItem(profile, head) || slayer.points < helmCfg.recolourCost || helmItem(helmKey(colour, false)) === null) continue;
      slayer.points -= helmCfg.recolourCost;
      slayer.bought = [...new Set([...(slayer.bought ?? []), unlock])];
      addItem(profile.lw, head, -1);
      unlocked.add(colour);
      hub.addLog?.(profile, `Unlocked "${unlock}" for ${helmCfg.recolourCost.toLocaleString("en-GB")} Slayer points (Living World)`);
      break;
    }
    for (const [colour, need] of HELM_CA) if ((Number(profile.ca) || 0) >= need) unlocked.add(colour);
    profile.helmColours = [...unlocked];
    let best = helm.rank;
    for (let rank = HELM_COLOURS.length - 1; rank > helm.rank; rank--) {
      if (unlocked.has(HELM_COLOURS[rank]) && helmItem(helmKey(HELM_COLOURS[rank], helm.imbued)) !== null) { best = rank; break; }
    }
    if (best === helm.rank) return;
    const next = helmItem(helmKey(HELM_COLOURS[best], helm.imbued));
    addItem(profile.lw, helm.id, -1);
    addItem(profile.lw, next, 1);
    const colourName = HELM_COLOURS[best].replace(/_$/, "").toLowerCase();
    hub.addLog?.(profile, `Recoloured its Slayer helmet: ${colourName.charAt(0).toUpperCase()}${colourName.slice(1)} slayer helmet${helm.imbued ? " (i)" : ""} (Living World)`);
    log("living_slayer_helm_colour", { bot: profile.name, colour: colourName });
  }
  /** An Avernic defender hilt (Theatre of Blood) goes on its dragon defender (Kofi, 2026-11-26). */
  function avernic(profile) {
    const hilt = helmItem("AVERNIC_DEFENDER_HILT");
    const dragon = helmItem("DRAGON_DEFENDER");
    const made = helmItem("AVERNIC_DEFENDER");
    if (made === null || !ownsItem(profile, hilt) || !ownsItem(profile, dragon)) return;
    addItem(profile.lw, hilt, -1);
    addItem(profile.lw, dragon, -1);
    addItem(profile.lw, made, 1);
    hub.addLog?.(profile, "Made an Avernic defender: the hilt on its dragon defender (Living World)");
    log("living_avernic_defender", { bot: profile.name });
  }
  function helmSafe(profile, withRoll = false) {
    try {
      if (withRoll) maskRoll(profile);
      if (profile.lw?.items) avernic(profile);
      helmUpkeep(profile);
    } catch (error) {
      log("living_slayer_helm_failed", { error: String(error?.message ?? error) });
    }
  }
  function finishSlayerTask(profile, task) {
    const slayer = slayerOf(profile);
    slayer.streak = (slayer.streak ?? 5) + 1;
    const master = masters.find((entry) => entry.name === task.master) ?? masterFor(profile);
    const earned = streakPoints(master, slayer.streak);
    slayer.points += earned;
    const like = slayerCfg.likeABoss ?? { name: "Like a boss", cost: 200, combat: 75 };
    let bought = false;
    if (!slayer.unlocks.includes(like.name) && slayer.points >= like.cost && (Number(combatOf(profile)) || 3) >= like.combat) {
      slayer.points -= like.cost;
      slayer.unlocks.push(like.name);
      slayer.bought = [...(slayer.bought ?? []), like.name];
      bought = true;
      hub.addLog?.(profile, `Unlocked "${like.name}" with Slayer points (boss tasks) (Living World)`);
    }
    helmSafe(profile, true);
    return { earned, bought };
  }

  // --- combat XP for a fight ---
  function combatXp(profile, boss, minutes, share = 1) {
    const perHour = clamp(60000 + 1200 * ((boss.combat ?? 80) - 70), 30000, 160000) * share;
    const total = perHour * minutes / 60;
    const style = boss.style ?? "melee";
    const skills = style === "ranged" ? ["ranged"] : style === "magic" ? ["magic"] : style === "tribrid" ? ["ranged", "magic", "strength"]
      : (() => {
        // Melee: its lowest of attack / strength / defence its build may train.
        const open = MELEE.filter((skill) => !builds?.capOf || builds.capOf(profile, skill) > lv(profile, skill));
        const list = open.length ? open : ["strength"];
        return [list.sort((a, b) => lv(profile, a) - lv(profile, b))[0]];
      })();
    let gained = 0;
    for (const skill of skills) gained += addXp(profile, skill, total / skills.length) || 0;
    gained += addXp(profile, "hitpoints", total / 3) || 0;
    return gained;
  }

  // --- loot ---
  const stats = { events: [], rares: [], broadcasts: [] };
  const event = (kind, boss, count = 1, extra = null) => {
    stats.events.push([Date.now(), kind, boss, count, extra]);
    if (stats.events.length > 6000) stats.events.splice(0, stats.events.length - 6000);
  };
  // --- Prifddinas crystal (server custom, kofi, 2026-11-25 23:55-23:59) ---
  // "Instead of seeds, have them get the crystal armour pieces and the bows; all weapon and armour upgrades are done in the
  // Living World." The Gauntlet's seeds (corrupted too) are sung at the singing bowl (Wiki: helm 1 armour seed + 50 shards at
  // 70 Smithing and Crafting, legs 2 + 100 at 72, body 3 + 150 at 74; Crystal bow 1 weapon seed + 40 at 78; Bow of Faerdhinen
  // 1 enhanced seed + 100 at 82), after Song of the Elves, up to one of each a member (the team size), a whole set first.
  // The Bow of Faerdhinen is no use without the full crystal armour (tierOf here, TrainCombat live). Charging it on ranged
  // trips spends shards that count towards its corruption: at crystal.corruptShards (10,000) it becomes the (c).
  const crystalCfg = { chargePerHour: 120, corruptShards: 10000, ...(data.crystal ?? {}) };
  let crystal = null;
  function crystalIds() {
    if (crystal) return crystal;
    const id = (name) => {
      const value = core.ItemIdentifiers?.[name];
      return Number.isInteger(value) ? value : null;
    };
    crystal = {
      armourSeed: id("CRYSTAL_ARMOUR_SEED"), weaponSeed: id("CRYSTAL_WEAPON_SEED"), enhancedSeed: id("ENHANCED_CRYSTAL_WEAPON_SEED"),
      shard: id("CRYSTAL_SHARD"), helm: id("CRYSTAL_HELM"), body: id("CRYSTAL_BODY"), legs: id("CRYSTAL_LEGS"), bow: id("CRYSTAL_BOW"),
      bowfa: id("BOW_OF_FAERDHINEN"), bowfaC: id("BOW_OF_FAERDHINEN_C_"),
    };
    // Other ids of the same thing (alternate seeds, the older shards item) count as the main one.
    crystal.alias = new Map([["CRYSTAL_ARMOUR_SEED_2", "armourSeed"], ["CRYSTAL_WEAPON_SEED_2", "weaponSeed"], ["CRYSTAL_WEAPON_SEED_3", "weaponSeed"],
      ["ENHANCED_CRYSTAL_WEAPON_SEED_2", "enhancedSeed"], ["ENHANCED_CRYSTAL_WEAPON_SEED_3", "enhancedSeed"], ["CRYSTAL_SHARDS", "shard"],
      ["BOW_OF_FAERDHINEN_2", "bowfa"], ["BOW_OF_FAERDHINEN_C__2", "bowfaC"], ["BOW_OF_FAERDHINEN_C__3", "bowfaC"]]
      .map(([name, key]) => [id(name), crystal[key]]).filter(([from, to]) => from !== null && to !== null));
    crystal.all = new Set([crystal.armourSeed, crystal.weaponSeed, crystal.enhancedSeed, crystal.shard, crystal.helm, crystal.body,
      crystal.legs, crystal.bow, crystal.bowfa, crystal.bowfaC].filter((value) => value !== null));
    // [makes, seed, seeds, shards, Smithing and Crafting level]; helm, legs, body first: a whole set before the bows.
    crystal.recipes = [["helm", "armourSeed", 1, 50, 70], ["legs", "armourSeed", 2, 100, 72], ["body", "armourSeed", 3, 150, 74],
      ["bowfa", "enhancedSeed", 1, 100, 82], ["bow", "weaponSeed", 1, 40, 78]];
    return crystal;
  }
  const hasFullCrystal = (profile) => {
    const c = crystalIds();
    return [c.helm, c.body, c.legs].every((id) => id !== null && copiesOf(profile, id) > 0);
  };
  function sing(profile) {
    const c = crystalIds();
    if (c.shard === null || !doneQuest(profile, "song_of_the_elves")) return;
    const want = isGim(profile) ? teamSizeOf(profile) : 1;
    const made = [];
    for (let guard = 0; guard < 12; guard++) {
      const options = c.recipes.filter(([out, seed, seeds, shards, level]) => c[out] !== null && c[seed] !== null
        && lv(profile, "smithing") >= level && lv(profile, "crafting") >= level
        && copiesOf(profile, c[seed]) >= seeds && copiesOf(profile, c.shard) >= shards
        && copiesOf(profile, c[out]) + (out === "bowfa" && c.bowfaC !== null ? copiesOf(profile, c.bowfaC) : 0) < want);
      if (!options.length) break;
      options.sort((a, b) => copiesOf(profile, c[a[0]]) - copiesOf(profile, c[b[0]]));
      const [out, seed, seeds, shards] = options[0];
      addItem(profile.lw, c[seed], -seeds);
      addItem(profile.lw, c.shard, -shards);
      addItem(profile.lw, c[out], 1);
      made.push(itemName(c[out]));
    }
    if (!made.length) return;
    hub.addLog?.(profile, `Singing bowl (Prifddinas): made ${made.join(", ")} (Living World)`);
    push?.("job", nameOf(profile), `Sang ${made.join(", ")} at the singing bowl in Prifddinas`);
  }
  // Kofi 23:58: "if they are just charging bowfa along the way it eventually will become corrupted".
  function chargeBowfa(profile, boss, minutes) {
    const c = crystalIds();
    if (c.bowfa === null || c.bowfaC === null || c.shard === null || !["ranged", "tribrid"].includes(boss.style)) return;
    if (copiesOf(profile, c.bowfaC) > 0 || copiesOf(profile, c.bowfa) <= 0 || !hasFullCrystal(profile)) return;
    const spend = Math.min(Math.floor(copiesOf(profile, c.shard)), Math.round(Number(crystalCfg.chargePerHour) * minutes / 60));
    if (spend > 0) {
      addItem(profile.lw, c.shard, -spend);
      profile.bowfaCharged = (Number(profile.bowfaCharged) || 0) + spend;
    }
    const left = Math.max(0, (Number(crystalCfg.corruptShards) || 10000) - (Number(profile.bowfaCharged) || 0));
    if (copiesOf(profile, c.shard) < left) return;
    if (left > 0) addItem(profile.lw, c.shard, -left);
    addItem(profile.lw, c.bowfa, -1);
    addItem(profile.lw, c.bowfaC, 1);
    profile.bowfaCharged = 0;
    hub.addLog?.(profile, "Corrupted its Bow of Faerdhinen: Bow of Faerdhinen (c), no more charging (Living World)");
    push?.("job", nameOf(profile), "Corrupted its Bow of Faerdhinen: Bow of Faerdhinen (c)");
  }

  // Server custom (kofi, 2026-11-25 23:41): boss gear and uniques are kept up to one a member (the team size; 1 for a solo
  // bot), counting the team bank, what members had at their last logout and their background gains; the spares are
  // alched (ironmen, Group Ironman teams too) or sold.
  const teamSizeOf = (profile) => Math.max(1, Number(hub.gimTeams?.find?.((entry) => entry.id === profile.team)?.size) || 1);
  let TeamBankModule = null;
  function copiesOf(profile, id) {
    const gain = (mate) => Math.max(0, Number(mate.lw?.gain?.items?.[id]) || 0);
    const held = (mate) => Math.max(0, Number(mate.lw?.bossGearCount?.[id]) || 0);
    if (!isGim(profile) || profile.team == null) return held(profile) + gain(profile);
    const mates = allProfiles().filter((mate) => isGim(mate) && mate.team === profile.team);
    let bank = 0;
    try {
      TeamBankModule ??= require("../../lib/TeamBank.PlayerBots");
      const team = TeamBankModule.bankFor?.(`team${profile.team}`);
      if (team) bank = TeamBankModule.teamCopies ? TeamBankModule.teamCopies(team, id) : team.getAmount(id);
    } catch {
      bank = 0;
    }
    return Math.max(bank, ...mates.map(held)) + mates.reduce((sum, mate) => sum + gain(mate), 0);
  }
  function route(profile, id, amount) {
    const lw = profile.lw;
    // Crystal seeds, shards and gear: all kept (sung or charged with, never alched or sold).
    const c = crystalIds();
    if (c.alias.has(id)) id = c.alias.get(id);
    if (c.all.has(id)) {
      addItem(lw, id, amount);
      return;
    }
    const name = itemName(id);
    const definition = core.ItemDefinition?.forId?.(id);
    const tradeable = definition?.isTradeable?.() !== false;
    if (keepSet().has(id) && tradeable && !KEEP_NAME.test(name)) {
      const keep = Math.max(0, Math.min(amount, (isGim(profile) ? teamSizeOf(profile) : 1) - copiesOf(profile, id)));
      if (keep > 0) addItem(lw, id, keep);
      amount -= keep;
      if (amount <= 0) return;
    } else if (keepSet().has(id) || KEEP_NAME.test(name) || !tradeable || /^coins$/i.test(name)) {
      addItem(lw, id, amount);
      return;
    }
    const coins = core.ItemIdentifiers?.COINS ?? 995;
    if (isIron(profile)) {
      const alch = Number(definition?.getHighAlchValue?.() ?? 0) || 0;
      if (alch > 0) addItem(lw, coins, Math.floor(alch * amount));
      else addItem(lw, id, amount);
      return;
    }
    const price = Number(DropNews?.guidePrice?.(id) ?? definition?.getValue?.() ?? 0) || 0;
    if (price > 0) addItem(lw, coins, Math.floor(price * amount * 0.98));
    else addItem(lw, id, amount);
  }
  // Server custom (kofi, 2026-11-25 23:15): only drops the roll itself marks rare (DropNews.isNewsworthy: the table's rare
  // flag, a collection-log unique or 1M+), raid purples, Barrows pieces and pets; "Mole claw from Giant Mole" was broadcast
  // because the collection log alone counted (the claw and skin drop every kill).
  function rareCheck(profile, boss, id, amount) {
    const name = itemName(id);
    if (NOT_A_RARE.test(name)) return;
    // Server custom (kofi, 2026-11-26, watchdog): counted on the bot, for Lookup's Boss KC tab ("Rare drops").
    profile.rares = (Number(profile.rares) || 0) + 1;
    const now = Date.now();
    stats.rares.push([now, nameOf(profile), name, boss.name]);
    if (stats.rares.length > 40) stats.rares.splice(0, stats.rares.length - 40);
    event("rare", boss.name);
    hub.addLog?.(profile, `Rare drop: ${amount > 1 ? `${amount} x ` : ""}${name} from ${boss.name} (Living World)`);
    while (stats.broadcasts.length && now - stats.broadcasts[0] > MINUTE_MS) stats.broadcasts.shift();
    if (stats.broadcasts.length >= RARE_BROADCASTS_PER_MINUTE) return;
    stats.broadcasts.push(now);
    try {
      DropNews?.announce?.(core, { name: nameOf(profile), item: name, amount, source: boss.name });
    } catch (error) {
      log("living_bossing_news_failed", { error: String(error?.message ?? error) });
    }
  }
  /** One kill's (or chest's, raid's) loot for this bot: [[id, amount]] after routing, with the KC name. */
  function lootFor(profile, boss) {
    const drops = new Map();
    const rares = new Set();
    const add = (id, amount, rare = false) => {
      if (!Number.isInteger(id) || !(amount > 0)) return;
      drops.set(id, (drops.get(id) ?? 0) + amount);
      if (rare) rares.add(id);
    };
    let kcName = boss.name;
    const coins = core.ItemIdentifiers?.COINS ?? 995;
    if (boss.kind === "barrows") {
      if (Math.random() < 1 / 15) add(itemIdOf(BARROWS_PIECES[Math.floor(Math.random() * BARROWS_PIECES.length)]), 1, true);
      add(coins, Math.floor(rand(20000, 45000)));
      kcName = "Barrows";
    } else if (boss.kind === "raid" || (boss.uniques ?? []).length) {
      // A raid's chest, and bosses whose loot is a chest or has no drop table on this server (the Gauntlets, the
      // Grotesque Guardians): coins for the common loot, and now and then one of its uniques.
      if (boss.kind !== "raid") kcName = boss.name;
      add(coins, Math.floor(Number(boss.commonCoins ?? 200000) * rand(0.7, 1.3)));
      if (Math.random() < Number(boss.purple ?? 0.03)) {
        const list = boss.uniques ?? [];
        let left = Math.random() * list.reduce((sum, [, weight]) => sum + weight, 0);
        const [name] = list.find(([, weight]) => (left -= weight) < 0) ?? list[0] ?? [];
        add(itemIdOf(name), 1, true);
      }
      // The raid's pet (Olmlet, Lil' zik, Tumeken's guardian): bosses.json `pet` and `petChance`.
      if (boss.pet && Math.random() < 1 / Number(boss.petChance ?? 650)) add(itemIdOf(boss.pet), 1, true);
    } else {
      const names = Array.isArray(boss.drop) ? boss.drop : [boss.name];
      const tableName = names[Math.floor(Math.random() * names.length)];
      kcName = tableName;
      const rolled = rollTable(tableName);
      if (rolled) {
        for (const drop of rolled) {
          let rare = false;
          try { rare = Boolean(DropNews?.isNewsworthy?.(drop, itemName(drop.itemId))); } catch { rare = false; }
          add(drop.itemId, drop.amount, rare);
        }
      }
      else add(coins, Math.floor((boss.combat ?? 100) * rand(150, 450)));
    }
    return { drops, kcName, rares };
  }

  // --- playing ---
  function work(profile, doing, used) {
    if (doing.kind === "slayer") return workSlayer(profile, doing, used);
    const boss = byKey.get(doing.key);
    if (!boss) {
      doing.left = 0;
      return 0;
    }
    const lw = profile.lw;
    if (!doing.geared) {
      doing.geared = true;
      try {
        buyGear(profile, gearOf(boss).budget, gearOf(boss).bis, GEAR_RESERVE + (Number(boss.supplies) || 0) * 2, boss.name);
      } catch (error) {
        log("living_gear_buy_failed", { bot: profile.name, boss: boss.key, error: String(error?.message ?? error) });
      }
    }
    const tier = TIER[tierOf(profile, boss)];
    const margin = levelMargin(profile, boss);
    // Normal bots pay for food and potions; out of coins it fights slower (worse food).
    let supplyFactor = 1;
    if (!isIron(profile) && boss.supplies > 0) {
      const coins = core.ItemIdentifiers?.COINS ?? 995;
      const cost = Math.floor(boss.supplies * used / 60);
      if ((Number(lw.items?.[coins]) || 0) >= cost) addItem(lw, coins, -cost);
      else supplyFactor = 0.6;
    }
    if (boss.kind === "challenge") return workChallenge(profile, doing, used, boss, tier, margin);
    const teamBoost = doing.team > 1 ? 1 + 0.15 * (doing.team - 1) : (boss.team?.solo > 0 && boss.team.solo < 1 ? boss.team.solo : 1);
    const kph = Number(boss.kph ?? 10) * tier.kph * (0.8 + 0.4 * margin) * supplyFactor * teamBoost;
    // A death ends the trip (on paper: it walks back, the trip's over).
    const risk = Number(boss.risk ?? 0.05) * tier.risk * (1.4 - 0.6 * margin);
    const died = Math.random() < 1 - Math.pow(1 - risk, used / 30);
    const minutes = died ? used * Math.random() : used;
    const kills = roll(kph * minutes / 60);
    let gained = combatXp(profile, boss, minutes, doing.team > 1 ? 0.8 : 1);
    const share = doing.team > 1 ? 1 / doing.team : 1;
    const journal = new Map(); // kc name -> { kills, drops: Map }
    for (let kill = 0; kill < kills; kill++) {
      const mine = Math.random() < share;
      const { drops, kcName, rares } = mine ? lootFor(profile, boss) : { drops: new Map(), rares: new Set(), kcName: Array.isArray(boss.drop) && boss.drop.length ? boss.drop[Math.floor(Math.random() * boss.drop.length)] : boss.name };
      const entry = journal.get(kcName) ?? { kills: 0, drops: new Map() };
      entry.kills++;
      for (const [id, amount] of drops) {
        route(profile, id, amount);
        if (rares.has(id)) rareCheck(profile, boss, id, amount);
        entry.drops.set(id, (entry.drops.get(id) ?? 0) + amount);
      }
      journal.set(kcName, entry);
    }
    try {
      if ((kills > 0 && (boss.key === "the_gauntlet" || boss.key === "corrupted_gauntlet")) || Math.random() < 0.05) sing(profile);
      chargeBowfa(profile, boss, minutes);
    } catch (error) {
      log("living_crystal_failed", { error: String(error?.stack ?? error) });
    }
    if (kills > 0) {
      doing.kills += kills;
      lw.bossKc = { ...(lw.bossKc ?? {}), [boss.key]: (lw.bossKc?.[boss.key] ?? 0) + kills };
      // Every kill it has ever made, kept on the bot for its Combat Achievements (lw is rebuilt at each logout).
      profile.kcAll = { ...(profile.kcAll ?? {}), [boss.key]: Math.max(Number(profile.kcAll?.[boss.key]) || 0, (Number(lw.bossKc[boss.key]) || 0) - kills) + kills };
      helmSafe(profile);
      event(doing.team > 1 ? "teamkill" : "kill", boss.name, kills, doing.team > 1 ? doing.run ?? `pug:${nameOf(profile)}` : null);
      for (const [kcName, entry] of journal) {
        emit("bots:journal-boss-kills", { name: profile.name, boss: kcName, kills: entry.kills, drops: [...entry.drops] });
      }
      // On a Slayer task: kills count down, Slayer XP as a task kill.
      const task = slayerOf(profile).task;
      if (doing.onTask && task) {
        gained += addXp(profile, "slayer", kills * Math.max(150, (boss.combat ?? 100) * 1.5)) || 0;
        task.kills -= kills;
        if (task.kills <= 0) {
          const result = finishSlayerTask(profile, task);
          slayerOf(profile).task = null;
          doing.taskDone = result;
          doing.left = Math.min(doing.left, 0.01);
        }
      }
    }
    if (died) {
      doing.deaths++;
      doing.left = 0;
      event("death", boss.name);
      if (!isIron(profile)) addItem(lw, core.ItemIdentifiers?.COINS ?? 995, -Math.min(Number(lw.items?.[core.ItemIdentifiers?.COINS ?? 995]) || 0, Math.floor((boss.supplies ?? 50000) / 2)));
    }
    return gained;
  }

  function workChallenge(profile, doing, used, boss, tier, margin) {
    const lw = profile.lw;
    doing.elapsed = (doing.elapsed ?? 0) + used;
    let gained = combatXp(profile, boss, used, 0.7);
    if (doing.left > 0.01) return gained; // the attempt plays out to its end
    const base = Number(boss.baseSuccess ?? 0.3);
    const cap = boss.key === "inferno" ? 0.45 : boss.key === "fortis_colosseum" ? 0.35 : 0.9;
    const chance = clamp(base + (cap - base) * margin * tier.success, 0.02, cap);
    const success = Math.random() < chance;
    lw.attempts = { ...(lw.attempts ?? {}), [boss.key]: (lw.attempts?.[boss.key] ?? 0) + 1 };
    if (!success) {
      doing.failed = true;
      doing.wave = boss.key === "inferno" ? Math.floor(rand(20, 69)) : boss.key === "fight_caves" ? Math.floor(rand(30, 63)) : Math.floor(rand(3, 12));
      event("fail", boss.name);
      return gained;
    }
    doing.kills = 1;
    const first = !(lw.capes ?? []).includes(boss.reward);
    lw.capes = [...new Set([...(lw.capes ?? []), boss.reward])];
    const rewardId = itemIdOf(boss.reward);
    const drops = new Map();
    if (rewardId !== null && (first || boss.key !== "fight_caves")) drops.set(rewardId, 1);
    for (const [name, amount] of boss.rewardItems ?? []) { const id = itemIdOf(name); if (id !== null) drops.set(id, amount); }
    if (boss.pet && Math.random() < 1 / Number(boss.petChance ?? 200)) { const id = itemIdOf(boss.pet); if (id !== null) drops.set(id, 1); }
    const petId = boss.pet ? itemIdOf(boss.pet) : null;
    for (const [id, amount] of drops) {
      route(profile, id, amount);
      if (id === petId) rareCheck(profile, boss, id, amount);
    }
    const kcName = boss.key === "fight_caves" ? "TzTok-Jad" : boss.key === "inferno" ? "TzKal-Zuk" : "Sol Heredit";
    lw.bossKc = { ...(lw.bossKc ?? {}), [boss.key]: (lw.bossKc?.[boss.key] ?? 0) + 1 };
    emit("bots:journal-boss-kills", { name: profile.name, boss: kcName, kills: 1, drops: [...drops] });
    event("cape", boss.name, 1, boss.reward);
    if (first || boss.key !== "fight_caves") {
      const text = `<col=ef1020>${nameOf(profile)} has defeated ${kcName} and earned ${/^[aeiou]/i.test(boss.reward) ? "an" : "a"} ${boss.reward.replace(/ \(uncharged\)$/i, "")}!</col>`;
      broadcast(text);
      hub.addLog?.(profile, `Completed ${boss.name}: ${boss.reward} (Living World)`);
    }
    return gained;
  }
  function broadcast(text) {
    const { World, resolveChatHighlights } = core;
    World?.getPlayers?.()?.forEach?.((reader) => {
      if (!reader || reader.isPlayerBot?.() === true) return;
      try {
        const transparent = reader.getPacketSender().getVarbit?.(4608) === 1;
        reader.sendMessage(resolveChatHighlights ? resolveChatHighlights(text, transparent) : text.replace(/<col=\w+>|<\/col>/g, ""));
      } catch {
        reader.sendMessage(text.replace(/<col=\w+>|<\/col>/g, ""));
      }
    });
  }

  // --- Slayer tactics (server custom, kofi, 2026-11-26 02:52: "techniques to get slayer ect done, add the dwarf cannon for
  // them to use for slayer too so they can get it done quicker"; OSRS Wiki, Slayer training and Dwarf multicannon) ---
  // Dwarf multicannon: after Dwarf Cannon a bot buys one from Nulodion for 750,000 coins once it can spare them (kept on
  // profile.cannon; the parts and the ammo mould go to its bank). On a task it can be set up for (about 6 in 10) it fires
  // steel cannonballs: the bot's own first (ironmen smith theirs: world-methods' cannonball method), then bought ones,
  // and the task goes about half as fast again, with Ranged XP from the cannon. Bursting / barraging: with Desert Treasure
  // I and 70 Magic (Ice Burst) or 94 (Ice Barrage) the stackable tasks (about 2 in 10: dust devils, nechryael, smoke
  // devils, abyssal demons) are barraged for the best Slayer XP, trained as Magic, paid for in runes. Never its last coins.
  const tactics = { reserve: 250000,
    cannon: { quest: "Dwarf Cannon", cost: 750000, share: 0.6, ballsPerHour: 2200, ballPrice: 200, slayer: 1.5, rangedXpPerBall: 14 },
    burst: { quest: "Desert Treasure I", share: 0.22, slayerLevel: 65, burstMagic: 70, barrageMagic: 94, burstSlayer: 1.8, barrageSlayer: 2.3,
      burstCostPerHour: 500000, barrageCostPerHour: 1100000, castsPerHour: 900 },
    ...(slayerCfg.tactics ?? {}) };
  const COINS_ID = core.ItemIdentifiers?.COINS ?? 995;
  const BALL_ID = core.ItemIdentifiers?.STEEL_CANNONBALL ?? 2;
  const coinsOf = (profile) => Number(profile.lw?.items?.[COINS_ID]) || 0;
  // Kofi, 03:04: "model a rune supply for them, group ironmen too": ironmen cast runes they own (Ice Burst 2 death, 4 chaos,
  // 4 water; Ice Barrage 4 death, 2 blood, 6 water), stocked by their rune runs (living/Minigames.Living.js rune_supply:
  // shop runs and runecrafting). Short of runes, the task is done by hand and a rune run is asked for (profile.runeWant).
  const runeId = (key) => core.ItemIdentifiers?.[key];
  const SPELL_RUNES = { burst: [[runeId("DEATH_RUNE"), 2], [runeId("CHAOS_RUNE"), 4], [runeId("WATER_RUNE"), 4]],
    barrage: [[runeId("DEATH_RUNE"), 4], [runeId("BLOOD_RUNE"), 2], [runeId("WATER_RUNE"), 6]] };
  /** The share (0-1) of `casts` its own runes cover. */
  const runesCover = (profile, kind, casts) => Math.min(1, ...SPELL_RUNES[kind].map(([id, per]) =>
    (Number.isInteger(id) ? (Number(profile.lw?.items?.[id]) || 0) / Math.max(1, per * casts) : 0)));
  function buyCannon(profile) {
    if (profile.cannon === true) return true;
    const cfg = tactics.cannon;
    if (!doneQuest(profile, cfg.quest) || coinsOf(profile) < cfg.cost + tactics.reserve) return false;
    addItem(profile.lw, COINS_ID, -cfg.cost);
    for (const key of ["CANNON_BASE", "CANNON_STAND", "CANNON_BARRELS", "CANNON_FURNACE", "AMMO_MOULD"]) {
      const id = core.ItemIdentifiers?.[key];
      if (Number.isInteger(id)) addItem(profile.lw, id, 1);
    }
    profile.cannon = true;
    hub.addLog?.(profile, `Bought a dwarf multicannon from Nulodion for ${cfg.cost.toLocaleString("en-GB")} coins (Living World)`);
    log("living_slayer_cannon_bought", { bot: profile.name });
    return true;
  }
  /** How this task is done ("barrage" | "burst" | "cannon" | "none"), decided once when its work starts. */
  function slayerTactic(profile, doing) {
    if (doing.tactic) return doing.tactic;
    let tactic = "none";
    const burst = tactics.burst;
    const magic = lv(profile, "magic");
    if (!doing.task?.boss && magic >= burst.burstMagic && lv(profile, "slayer") >= burst.slayerLevel
      && doneQuest(profile, burst.quest) && Math.random() < burst.share) {
      let kind = magic >= burst.barrageMagic ? "barrage" : "burst";
      if (isIron(profile)) {
        // Its own runes: half an hour of casts at least, Ice Burst if it has no blood runes for Ice Barrage.
        const halfHour = burst.castsPerHour / 2;
        if (kind === "barrage" && runesCover(profile, "barrage", halfHour) < 1) kind = "burst";
        if (runesCover(profile, kind, halfHour) >= 1) tactic = kind;
        else profile.runeWant = Date.now();
      } else if (coinsOf(profile) >= tactics.reserve + burst[`${kind}CostPerHour`]) {
        tactic = kind;
      }
    }
    if (tactic === "none" && !doing.task?.boss && Math.random() < tactics.cannon.share && buyCannon(profile)) {
      const balls = Number(profile.lw?.items?.[BALL_ID]) || 0;
      if (balls >= 200 || (!isIron(profile) && coinsOf(profile) >= tactics.reserve + tactics.cannon.ballPrice * 1000)) tactic = "cannon";
    }
    doing.tactic = tactic;
    if (tactic !== "none") doing.label = `${doing.label} (${tactic === "cannon" ? "with the cannon" : tactic === "barrage" ? "barraging" : "bursting"})`;
    return tactic;
  }
  // Watchdog (2026-11-26, kofi: "the bots arent getting slayer loot ... this is in living world"): a background Slayer
  // task gave Slayer XP and points and no drops at all. A task is now a named monster the bot could be sent to (by its
  // Slayer and combat level), killed at SLAYER_KILLS_PER_HOUR (more with a cannon or bursting), and every kill rolls the
  // monster's real drop table ("npc-drops:roll-unattended"), handled as boss drops are (route: gear it can use is kept,
  // an ironman alchs the rest, others sell it). Kills and drops go to its journal ("bots:journal-kills": the lookup's
  // Loot tab). Boss tasks are left to the boss trip. [name, Slayer level, combat level]
  // --- gear bought in the background (kofi, 2026-11-27: "let them buy the boss gear too, if needed for a specific boss,
  // if they earn a 2nd one let them sell it. do this to slayer too and all bosses so in the end they can atleast have 1 of
  // each best in slot ... if they dont have anything or enough cash for what they need they can try without for slower
  // kills"). At the start of a boss trip or Slayer task a bot that is not an ironman buys the pieces of that job's gear
  // it lacks: the budget set first, then best in slot from the cheapest up, with its own coins at the guide price,
  // keeping a reserve and GEAR_BUYS_PER_JOB at most, so the set fills up over many trips. Untradeable pieces are never
  // bought. A second copy that drops later is sold by route() (it keeps one). This replaces "no buying maxed gear".
  const GEAR_BUYS_PER_JOB = 3;
  const GEAR_RESERVE = 150000;
  const gearPrice = (id) => {
    const definition = core.ItemDefinition?.forId?.(id);
    if (definition?.isTradeable?.() === false) return 0;
    return Math.max(0, Number(DropNews?.guidePrice?.(id) ?? definition?.getGuidePrice?.() ?? definition?.getValue?.() ?? 0) || 0);
  };
  function buyGear(profile, budgetIds, bisIds, reserve, what) {
    const lw = profile.lw;
    if (!lw?.items || isIron(profile) || profile.special) return [];
    const owned = ownedIds(profile);
    const wanted = [...budgetIds.filter((id) => !owned.has(id)),
      ...bisIds.filter((id) => !owned.has(id)).sort((a, b) => gearPrice(a) - gearPrice(b))];
    const bought = [];
    let spent = 0;
    for (const id of wanted) {
      if (bought.length >= GEAR_BUYS_PER_JOB) break;
      const price = gearPrice(id);
      if (price <= 0 || coinsOf(profile) - price < reserve) continue;
      addItem(lw, COINS_ID, -price);
      addItem(lw, id, 1);
      owned.add(id);
      spent += price;
      bought.push(itemName(id));
    }
    if (bought.length) {
      hub.addLog?.(profile, `Bought ${bought.join(", ")} for ${what} (${spent.toLocaleString("en-GB")} coins, Living World)`);
      log("living_gear_bought", { bot: profile.name, for: what, items: bought, coins: spent });
    }
    return bought;
  }
  // Slayer gear: data/living/slayer-gear.json (the general set by style, and each monster's Slayer equipment).
  let slayerGearFile = null;
  function slayerGear() {
    if (slayerGearFile) return slayerGearFile;
    try {
      slayerGearFile = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "data", "living", "slayer-gear.json"), "utf8"));
    } catch (error) {
      log("living_slayer_gear_file_failed", { error: String(error?.message ?? error) });
      slayerGearFile = { styles: {}, needs: {} };
    }
    return slayerGearFile;
  }
  const idsOf = (names) => (names ?? []).map(itemIdOf).filter(Number.isInteger);
  function slayerSet(style) {
    const set = slayerGear().styles?.[style] ?? slayerGear().styles?.melee ?? {};
    return { budget: idsOf(set.budget), bis: idsOf(set.bis) };
  }
  /** The Slayer equipment this monster needs that the bot lacks (a Slayer helmet covers the face pieces). */
  function slayerNeeds(profile, monster) {
    const owned = ownedIds(profile);
    const helm = Boolean(helmOf(profile));
    const covers = new Set(slayerGear().helmCovers ?? []);
    return (slayerGear().needs?.[monster] ?? []).filter((name) => !(helm && covers.has(name)))
      .map((name) => [name, itemIdOf(name)]).filter(([, id]) => Number.isInteger(id) && !owned.has(id));
  }
  function slayerGearUp(profile, doing, style) {
    const lw = profile.lw;
    if (!lw?.items || !doing.monster) return;
    // The monster's own equipment from the Slayer master's shop (anyone may buy there, ironmen too).
    for (const [name, id] of slayerNeeds(profile, doing.monster)) {
      const price = Math.max(Number(slayerGear().shopPrice) || 500, gearPrice(id));
      if (coinsOf(profile) < price) continue;
      addItem(lw, COINS_ID, -price);
      addItem(lw, id, 1);
      log("living_gear_bought", { bot: profile.name, for: `Slayer: ${doing.monster}`, items: [name], coins: price, shop: true });
    }
    const set = slayerSet(style);
    buyGear(profile, set.budget, set.bis, GEAR_RESERVE + (tactics.reserve ?? 0), `Slayer (${style})`);
  }
  /** How fast the task goes with the gear it has: none / budget / best in slot, halved without the monster's equipment. */
  function slayerGearFactor(profile, doing, style) {
    const cfg = slayerGear();
    const set = slayerSet(style);
    const owned = ownedIds(profile);
    const bis = set.bis.filter((id) => owned.has(id)).length;
    const budget = set.budget.filter((id) => owned.has(id)).length;
    const tier = bis >= 2 ? "bis" : budget >= 2 || bis > 0 || profile.lw?.light ? "budget" : "none";
    const missing = doing.monster && slayerNeeds(profile, doing.monster).length > 0;
    return (Number(cfg.factor?.[tier]) || 1) * (missing ? Number(cfg.missingNeed) || 0.5 : 1);
  }
  /** "living:keep-ids" { ids }: every piece of boss and Slayer gear, for the background sale (World.Living.js sellSpare). */
  try {
    api?.onCustomEvent?.("living:keep-ids", (request) => {
      if (!Array.isArray(request?.ids)) return;
      request.ids.push(...keepSet());
      for (const style of Object.keys(slayerGear().styles ?? {})) request.ids.push(...slayerSet(style).budget, ...slayerSet(style).bis);
      for (const names of Object.values(slayerGear().needs ?? {})) request.ids.push(...idsOf(names));
    });
  } catch {
    // the sale keeps what its own lists name
  }
  /** "living:job-gear" { name, ids }: the gear ids of a bot's background job, best last (the Lookup dresses it from these). */
  try {
    api?.onCustomEvent?.("living:job-gear", (request) => {
      const profile = request?.profile;
      const doing = profile?.lw?.doing;
      if (!doing) return;
      if (doing.kind === "boss") {
        const boss = byKey.get(doing.key);
        if (boss) request.ids = [...gearOf(boss).budget, ...gearOf(boss).bis];
      } else if (doing.kind === "slayer") {
        const style = /burst|barrage/.test(String(doing.tactic ?? "")) ? "magic" : profile.lw?.style ?? "melee";
        const set = slayerSet(style);
        request.ids = [...set.budget, ...set.bis, ...idsOf(slayerGear().needs?.[doing.monster] ?? [])];
      }
    });
  } catch {
    // the Lookup falls back to its own picks
  }
  const SLAYER_KILLS_PER_HOUR = 110;
  const SLAYER_MONSTERS = [["Hill Giant", 1, 20], ["Moss giant", 1, 35], ["Lesser demon", 1, 50], ["Ankou", 1, 60], ["Fire giant", 1, 65],
    ["Dagannoth", 1, 70], ["Greater demon", 1, 75], ["Blue dragon", 1, 80], ["Black demon", 1, 85], ["Crawling Hand", 5, 10],
    ["Cave crawler", 10, 20], ["Banshee", 15, 25], ["Rockslug", 20, 30], ["Cockatrice", 25, 35], ["Pyrefiend", 30, 40],
    ["Basilisk", 40, 50], ["Infernal Mage", 45, 55], ["Bloodveld", 50, 60], ["Jelly", 52, 60], ["Turoth", 55, 65], ["Wyrm", 62, 70],
    ["Aberrant spectre", 60, 70], ["Dust devil", 65, 75], ["Kurask", 70, 75], ["Gargoyle", 75, 80], ["Nechryael", 80, 85],
    ["Drake", 84, 90], ["Abyssal demon", 85, 90], ["Dark beast", 90, 95], ["Smoke devil", 93, 95], ["Hydra", 95, 100]];
  let slayerPool = null;
  function slayerMonsterFor(profile) {
    if (!slayerPool) {
      slayerPool = SLAYER_MONSTERS.filter(([name]) => Number.isInteger(npcIdOf(name)));
      log("living_slayer_loot_ready", { monsters: slayerPool.length, missing: SLAYER_MONSTERS.filter(([name]) => !slayerPool.some(([has]) => has === name)).map(([name]) => name) });
    }
    const slay = lv(profile, "slayer");
    const combat = Number(combatOf(profile)) || 3;
    const open = slayerPool.filter(([, needSlayer, needCombat]) => slay >= needSlayer && combat >= needCombat)
      .sort((a, b) => (b[1] * 2 + b[2]) - (a[1] * 2 + a[2])).slice(0, 6);
    return open.length ? open[Math.floor(Math.random() * open.length)][0] : null;
  }
  function slayerLoot(profile, doing, used, rate) {
    if (doing.task?.boss) return;
    doing.monster ??= slayerMonsterFor(profile) ?? "";
    if (!doing.monster) return;
    doing.killCarry = (doing.killCarry ?? 0) + SLAYER_KILLS_PER_HOUR * rate * used / 60;
    const kills = Math.min(60, Math.floor(doing.killCarry));
    if (kills <= 0) return;
    doing.killCarry -= kills;
    const drops = new Map();
    for (let kill = 0; kill < kills; kill++) {
      for (const drop of rollTable(doing.monster) ?? []) drops.set(drop.itemId, (drops.get(drop.itemId) ?? 0) + drop.amount);
    }
    for (const [id, amount] of drops) route(profile, id, amount);
    doing.slain = (doing.slain ?? 0) + kills;
    emit("bots:journal-kills", { name: profile.name, source: doing.monster, kills, drops: [...drops] });
  }
  function workSlayer(profile, doing, used) {
    const slay = lv(profile, "slayer");
    let tactic = slayerTactic(profile, doing);
    let slayerRate = 1;
    let style = profile.lw?.style ?? "melee";
    let extra = 0;
    if (tactic === "cannon") {
      const cfg = tactics.cannon;
      const wanted = Math.round(cfg.ballsPerHour * used / 60);
      const own = Math.min(wanted, Number(profile.lw?.items?.[BALL_ID]) || 0);
      let bought = 0;
      if (own < wanted && !isIron(profile)) bought = Math.min(wanted - own, Math.max(0, Math.floor((coinsOf(profile) - tactics.reserve) / cfg.ballPrice)));
      const fired = own + bought;
      if (own > 0) addItem(profile.lw, BALL_ID, -own);
      if (bought > 0) addItem(profile.lw, COINS_ID, -bought * cfg.ballPrice);
      doing.balls = (doing.balls ?? 0) + fired;
      // Out of cannonballs: the rest of the task is done by hand.
      if (fired < wanted * 0.5) doing.tactic = "none";
      slayerRate = 1 + (cfg.slayer - 1) * (wanted > 0 ? fired / wanted : 0);
      extra += addXp(profile, "ranged", fired * cfg.rangedXpPerBall) || 0;
    } else if (tactic === "burst" || tactic === "barrage") {
      const cfg = tactics.burst;
      const cost = Math.ceil(cfg[`${tactic}CostPerHour`] * used / 60);
      if (isIron(profile)) {
        const casts = cfg.castsPerHour * used / 60;
        const cover = runesCover(profile, tactic, casts);
        for (const [id, per] of SPELL_RUNES[tactic]) if (Number.isInteger(id)) addItem(profile.lw, id, -Math.min(Number(profile.lw.items?.[id]) || 0, Math.ceil(per * casts * cover)));
        doing.casts = (doing.casts ?? 0) + casts * cover;
        slayerRate = 1 + (cfg[`${tactic}Slayer`] - 1) * cover;
        if (cover >= 0.5) style = "magic";
        if (cover < 1) {
          // Out of runes: the rest by hand, and a rune run next.
          doing.tactic = "none";
          profile.runeWant = Date.now();
        }
      } else if (coinsOf(profile) - cost < tactics.reserve) {
        doing.tactic = "none";
        tactic = "none";
      } else {
        addItem(profile.lw, COINS_ID, -cost);
        doing.runes = (doing.runes ?? 0) + cost;
        slayerRate = cfg[`${tactic}Slayer`];
        style = "magic";
      }
    }
    // Kofi (2026-11-27): the task's gear, bought once at its start; the gear it has sets its speed; and the watchdog
    // line names the monster and how many are left ("i want it to say what the task is and how many they have left").
    try {
      if (!doing.task?.boss) {
        doing.monster ??= slayerMonsterFor(profile) ?? "";
        if (!doing.geared) {
          doing.geared = true;
          slayerGearUp(profile, doing, style);
        }
        slayerRate *= slayerGearFactor(profile, doing, style);
        if (doing.monster) {
          doing.count ??= Math.max(10, Math.round(SLAYER_KILLS_PER_HOUR * slayerRate * (Math.max(0, Number(doing.left) || 0) + used) / 60));
          const left = Math.max(doing.left > 0.01 ? 1 : 0, doing.count - (Number(doing.slain) || 0));
          const how = doing.tactic === "cannon" ? " (with the cannon)" : doing.tactic === "barrage" ? " (barraging)" : doing.tactic === "burst" ? " (bursting)" : "";
          const plural = /s$/i.test(doing.monster) ? doing.monster : `${doing.monster}s`;
          doing.label = `Slayer: ${plural}, ${left} left to kill (${doing.task?.master ?? "a master"}'s task)${how}`;
        }
      }
    } catch (error) {
      log("living_slayer_gear_failed", { bot: profile.name, error: String(error?.message ?? error) });
    }
    try {
      slayerLoot(profile, doing, used, slayerRate);
    } catch (error) {
      log("living_slayer_loot_failed", { bot: profile.name, error: String(error?.message ?? error) });
    }
    let gained = (addXp(profile, "slayer", slayerXpPerHour(slay) * slayerRate * helmBoost(profile) * used / 60) || 0) + extra;
    const fake = { combat: clamp((Number(combatOf(profile)) || 60) - 10, 30, 110), style };
    gained += combatXp(profile, fake, used, 0.9 * (style === "magic" ? 1.3 : 1));
    if (doing.left <= 0.01 && !doing.done) {
      doing.done = true;
      const task = doing.task ?? {};
      if (task.boss || (task.cat && task.cat !== "other" && task.kills > 0 && bosses.some((boss) => boss.task === task.cat && meets(profile, boss, { forTask: true })))) {
        // The task's monsters are done another way, or it goes to the boss next: the task carries on to the boss.
        slayerOf(profile).task = { ...task };
        doing.toBoss = true;
      } else {
        doing.result = finishSlayerTask(profile, task);
      }
      event("slayer", doing.task?.boss ? byKey.get(doing.task.boss)?.name ?? "boss task" : doing.task?.cat ?? "task");
    }
    return gained;
  }

  function finish(profile, doing) {
    if (doing.kind === "slayer") {
      const points = doing.result?.earned ?? 0;
      if (doing.toBoss) return `${doing.label}: off to the boss for it`;
      const used = doing.balls ? `, ${Math.floor(doing.balls).toLocaleString("en-GB")} cannonballs fired` : doing.runes ? `, ${Math.floor(doing.runes).toLocaleString("en-GB")} coins of runes`
        : doing.casts ? `, ${Math.floor(doing.casts).toLocaleString("en-GB")} casts of its own runes` : "";
      return `${doing.label}: done${points ? `, +${points} Slayer points` : ""}${doing.result?.bought ? ", unlocked Like a boss" : ""}${used}, +${Math.floor(doing.xp).toLocaleString("en-GB")} XP`;
    }
    const boss = byKey.get(doing.key);
    if (!boss) return null;
    if (boss.kind === "challenge") {
      return doing.failed ? `${boss.name}: died at wave ${doing.wave} (failed attempt)` : `${boss.name}: completed! ${boss.reward}`;
    }
    const bits = [`${doing.kills} kill${doing.kills === 1 ? "" : "s"}`];
    if (doing.deaths) bits.push("died, trip over");
    if (doing.taskDone) bits.push(`task done +${doing.taskDone.earned} points`);
    return `${doing.label}: ${bits.join(", ")}, +${Math.floor(doing.xp).toLocaleString("en-GB")} XP`;
  }

  // --- logout and login ---
  /** At logout: its real Slayer points and unlocks, and which boss gear it owns (bag, worn, bank or team bank). */
  function capture(record, profile) {
    const player = record?.player;
    if (!player || !profile?.lw) return;
    const lw = profile.lw;
    const task = emit("slayer:current-task", { player, points: 0, task: null });
    const like = emit("slayer:has-unlock", { player, name: slayerCfg.likeABoss?.name ?? "Like a boss", unlocked: false });
    lw.slayer = { points: Number(task.points) || 0, base: Number(task.points) || 0,
      unlocks: like.unlocked ? [slayerCfg.likeABoss?.name ?? "Like a boss"] : [], streak: lw.slayer?.streak ?? 5, task: null };
    if (EarnedGear) {
      const owned = new Set();
      const counts = {};
      for (const id of new Set([...keepSet(), ...crystalIds().all])) {
        const amount = EarnedGear.total(player, id);
        if (amount > 0) {
          owned.add(id);
          counts[id] = amount;
        }
      }
      lw.bossGear = [...owned];
      lw.bossGearCount = counts;
      for (const boss of bosses.filter((entry) => entry.kind === "challenge")) {
        const id = itemIdOf(boss.reward);
        if (id !== null && owned.has(id)) lw.capes = [...new Set([...(lw.capes ?? []), boss.reward])];
      }
    }
  }

  /** At login: background Slayer on the account, and its next boss's gear on its wish list. */
  function applyLogin(record) {
    const player = record?.player;
    const profile = record?.profile;
    const lw = profile?.lw;
    if (!player || !lw) return;
    const slayer = lw.slayer;
    if (slayer) {
      if (slayer.base !== null && slayer.base !== undefined) {
        emit("slayer:bot-sync", { player, points: slayer.points, unlocks: slayer.bought ?? [] });
      } else if (slayer.points > 0 || slayer.bought?.length) {
        const current = emit("slayer:current-task", { player, points: 0 }).points ?? 0;
        emit("slayer:bot-sync", { player, points: Number(current) + Math.max(0, slayer.points), unlocks: slayer.bought ?? [] });
      }
      slayer.bought = [];
    }
    // Gear goals: the budget gear (Wiki strategies) of the boss it's working towards, bought or saved for; best in slot
    // comes from the bosses and raids themselves (Kofi: no buying maxed gear).
    if (!EarnedGear?.wish) return;
    const combat = Number(combatOf(profile)) || 3;
    const target = bosses.filter((boss) => boss.combat <= combat + 10 && gearOf(boss).budget.length)
      .sort((a, b) => b.combat - a.combat).find((boss) => gearOf(boss).budget.some((id) => EarnedGear.total(player, id) <= 0));
    if (!target) return;
    let wished = 0;
    for (const id of gearOf(target).budget) {
      if (wished >= 3) break;
      if (EarnedGear.total(player, id) > 0) continue;
      if (core.ItemDefinition?.forId?.(id)?.isTradeable?.() === false) continue;
      try {
        EarnedGear.wish(player, `boss:${target.key}:${id}`, id, { kind: "gear" });
        wished++;
      } catch {
        // not a wearable it can rank
      }
    }
    if (wished) hub.addLog?.(profile, `Working towards ${target.name}: ${wished} piece${wished === 1 ? "" : "s"} of its gear on the list`);
  }

  /** The quest a boss it's close to needs: questing more likely (it does the quests in the guide's order, prerequisites first). */
  function questChance(profile, entry) {
    if (!entry?.key) return null;
    const combat = Number(combatOf(profile)) || 3;
    const wanted = bosses.some((boss) => boss.combat <= combat + 15 && boss.quests.some((key) => squash(key) === squash(entry.key)) );
    if (wanted) return 0.6;
    // Any boss it's close to that's locked behind quests it hasn't done: quest a bit more (the guide walks it there).
    const locked = bosses.some((boss) => boss.combat <= combat + 10 && boss.quests.some((key) => !doneQuest(profile, key)));
    return locked ? 0.35 : null;
  }

  // --- ::wd Living World: Bossing and Group bossing ---
  function summary(fits = () => true) {
    const now = Date.now();
    const hour = stats.events.filter(([at]) => now - at < HOUR_MS);
    const kills = new Map();
    let deaths = 0;
    let rares = 0;
    let capes = 0;
    let fails = 0;
    for (const [, kind, boss, count] of hour) {
      if (kind === "kill" || kind === "teamkill") kills.set(boss, (kills.get(boss) ?? 0) + count);
      if (kind === "death") deaths++;
      if (kind === "rare") rares++;
      if (kind === "cape") capes++;
      if (kind === "fail") fails++;
    }
    const solo = [];
    const groups = new Map();
    const bossCounts = new Map();
    let slayers = 0;
    for (const profile of allProfiles()) {
      const doing = profile.lw?.doing;
      if (!doing || !fits(profile) || isLive(profile)) continue;
      if (doing.kind === "slayer") { slayers++; continue; }
      if (doing.kind !== "boss") continue;
      const boss = byKey.get(doing.key);
      if (!boss) continue;
      bossCounts.set(boss.name, (bossCounts.get(boss.name) ?? 0) + 1);
      if (doing.team > 1 && doing.run) {
        const group = groups.get(doing.run) ?? { boss: boss.name, team: isGim(profile) ? (hub.gimTeams?.find?.((entry) => entry.id === profile.team)?.name ?? `Team ${profile.team}`) : "Group", members: [], kills: 0, left: 0 };
        group.members.push(nameOf(profile));
        group.kills = Math.max(group.kills, doing.kills);
        group.left = Math.max(group.left, Math.round(doing.left));
        groups.set(doing.run, group);
      } else if (solo.length < 25) {
        solo.push([nameOf(profile), boss.name, doing.kills ?? 0, Math.round(Math.max(0, doing.left)), doing.team > 1 ? doing.team : 1]);
      }
    }
    return {
      hour: { kills: [...kills.values()].reduce((sum, value) => sum + value, 0), deaths, rares, capes, fails },
      bosses: [...bossCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([name, bots]) => [name, bots, kills.get(name) ?? 0]),
      slayers,
      solo,
      groups: [...groups.values()].slice(0, 15).map((group) => [group.team, group.boss, group.members, group.kills, group.left]),
      rares: stats.rares.filter(([at]) => now - at < HOUR_MS * 6).slice(-12).reverse().map(([at, bot, item, boss]) => [Math.round((now - at) / 1000), bot, item, boss]),
    };
  }

  log("living_bossing_ready", { bosses: bosses.length, masters: masters.length });
  // Watchdog (2026-11-26): every boss's loot checked once, two minutes after start (the drops plugin loads late): each
  // drop table is found and rolled 20 times, and every unique, reward, pet and gear name is an item this server has.
  // One line, living_bossing_audit: what is wrong is named in it.
  setTimeout(() => {
    try {
      const noTable = [];
      const emptyRolls = [];
      const unknown = new Set();
      const check = (name) => { if (name && itemIdOf(name) === null) unknown.add(name); };
      let tables = 0;
      for (const boss of bosses) {
        for (const [name] of boss.uniques ?? []) check(name);
        for (const [name] of boss.rewardItems ?? []) check(name);
        check(boss.reward);
        check(boss.pet);
        if (boss.kind === "raid" || boss.kind === "challenge" || boss.kind === "barrows") continue;
        for (const name of Array.isArray(boss.drop) ? boss.drop : [boss.name]) {
          if (!Number.isInteger(npcIdOf(name))) { noTable.push(name); continue; }
          tables++;
          let items = 0;
          for (let roll = 0; roll < 20; roll++) items += (rollTable(name) ?? []).length;
          if (!items) emptyRolls.push(name);
        }
      }
      for (const piece of BARROWS_PIECES) check(piece);
      log("living_bossing_audit", { bosses: bosses.length, tables, noTable, emptyRolls, unknownItems: [...unknown],
        raids: bosses.filter((boss) => boss.kind === "raid").map((boss) => `${boss.name}: ${(boss.uniques ?? []).length} uniques${boss.pet ? `, pet ${boss.pet}` : ""}`) });
    } catch (error) {
      log("living_bossing_audit_failed", { error: String(error?.stack ?? error).slice(0, 400) });
    }
  }, 120000);
  return { pick, work, finish, capture, applyLogin, questChance, summary, count: () => bosses.length, startFor, keys: () => bosses.map((boss) => boss.key) };
}

module.exports = { createBossing };
