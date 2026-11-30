"use strict";

/**
 * Server custom (kofi, 2026-11-23): Luka's tsps bot framework (Living World) pieces in the progressive bots.
 *
 * - Personalities: his ten playstyles (all-rounder, PvM regular, skilling regular, clan regular, quest and diary
 *   chaser, milestone grinder, collection logger, money maker, minigame regular, PvP regular; bot-progressive.json
 *   `personas`) replace the old eight. Each bot also gets habits of its own, once: two favourite skills (the groups
 *   that train them weigh more) and how chatty it is (habits.chatty, Luka's ranges). The old personalities are
 *   moved over once (roster.personaV2): warrior and archer -> PvM regular, mage -> quest and diary chaser, skiller ->
 *   skilling regular, lumberjack -> milestone grinder, miner -> money maker, fisher -> clan regular, all-rounder ->
 *   all-rounder; the old one's skill becomes a favourite and its style its outfit style (profile.lastStyle).
 *
 * - Learning from failures (living/Learning.Living.js, his contextual bandit, unchanged): every task that ends is a
 *   lesson about its group at the bot's combat band: XP gained +0.3, none -0.5, a watchdog problem -0.5, a death -4.
 *   Each bot keeps its own (profile.learned, saved in the roster) and the whole population shares one per band, so
 *   the planner weighs a group by what it (or bots at its level) learned: what keeps failing falls out of favour,
 *   what works is picked more (x0.06 .. x2.2).
 *
 * - Chat (living/Chat.Living.js, his public chat, with data/living/phrases.json and spots.json): only where a real
 *   player can read it: lines by place and by what they're doing, questions between bots answered in their own
 *   levels, "gz" at level-ups, hellos back to a greeting, answers to a player who talks to them (a local model via
 *   tsps's Ollama provider when OLLAMA_URL is set, else his written lines). Each bot types in its own way.
 */

const fs = require("fs");
const path = require("path");
const { createLearning } = require("./Learning.Living");
const { createChat } = require("./Chat.Living");
const { createVoice } = require("./Voice.Living");

const DATA = path.join(__dirname, "..", "..", "data", "living");
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA, file), "utf8"));
  } catch {
    return fallback;
  }
};

// Old personality -> [new one, favourite skill, outfit style].
const MOVE = {
  allrounder: ["all-rounder", null, null],
  warrior: ["pvm-regular", "attack", "melee"],
  archer: ["pvm-regular", "ranged", "ranged"],
  mage: ["quest-and-diary", "magic", "magic"],
  skiller: ["skilling-regular", null, null],
  lumberjack: ["milestone-grinder", "woodcutting", null],
  miner: ["money-maker", "mining", null],
  fisher: ["clan-regular", "fishing", null],
};
// Luka's favourites (habits.favourites) the progressive bots can train.
const FAVOURITES = ["woodcutting", "fishing", "mining", "cooking", "crafting", "smithing", "fletching", "farming", "herblore",
  "agility", "thieving", "runecrafting", "firemaking"];
const FAVOURITE_BOOST = [1.6, 1.35];
const CHATTY = [0.16, 0.84];
// What a planner group is doing, in Luka's chat words (phrases.jobs).
const CHAT_MODE = { melee: "combat_training", ranged: "combat_training", magic: "combat_training", slayer: "combat_training",
  woodcutting: "woodcutting", mining: "mining", fishing: "fishing" };
const CHAT_EVERY_MS = 1200;

function createLiving({ api, core, config, log, records, allProfiles, groupsOf, combatLevel, addLog }) {
  const random = Math.random;
  const pick = (list) => list[Math.floor(random() * list.length)];

  // --- habits and favourites ---
  function habitsOf(profile) {
    if (!profile || profile.special === "zezima") return profile?.habits ?? { chatty: 0.3, favourites: [] };
    if (!profile.habits) {
      const favourites = [];
      while (favourites.length < 2) {
        const skill = pick(FAVOURITES);
        if (!favourites.includes(skill)) favourites.push(skill);
      }
      profile.habits = { chatty: Number((CHATTY[0] + random() * (CHATTY[1] - CHATTY[0])).toFixed(2)), favourites };
    }
    return profile.habits;
  }

  /** Once: the old personalities moved onto Luka's (roster.personaV2), with their skill kept as a favourite. */
  function moveOldPersonalities(roster) {
    if (roster.personaV2 === "2026-11-23") return 0;
    let moved = 0;
    for (const profile of allProfiles()) {
      if (!profile || profile.special === "zezima") continue;
      const move = MOVE[profile.persona];
      if (!move) continue;
      const [persona, favourite, style] = move;
      const habits = habitsOf(profile);
      if (favourite) habits.favourites = [favourite, ...habits.favourites.filter((skill) => skill !== favourite)].slice(0, 2);
      if (style && !profile.lastStyle) profile.lastStyle = style;
      profile.oldPersona = profile.persona;
      profile.persona = persona;
      moved++;
    }
    roster.personaV2 = "2026-11-23";
    log("progressive_personas_moved", { moved });
    return moved;
  }

  // --- learning ---
  const learning = createLearning();
  learning.seed(allProfiles().filter(Boolean));
  const lessonFor = (group) => ({ kind: "work", key: group, site: `group:${group}` });
  const totalXp = (player) => {
    let sum = 0;
    for (const skill of Object.values(core.Skill ?? {})) {
      if (typeof skill !== "object" || skill == null) continue;
      try {
        sum += Number(player.getSkillManager().getExperience(skill) ?? 0);
      } catch {
        // not a skill entry
      }
    }
    return sum;
  };
  const learnable = (group) => group && !["idle", "shopping", "bank", "test"].includes(group);

  /** The task the bot is leaving: a lesson (XP gained or not), unless a problem already counted. */
  function settle(record, player) {
    const doing = record.learnDoing;
    record.learnDoing = null;
    if (!doing || !learnable(doing.group) || !player) return;
    if (doing.failed) return;
    const gained = totalXp(player) - doing.xp;
    learning.finished(record.profile, combatLevel(player), lessonFor(doing.group), gained > 0);
  }

  /** The planner's weights, times favourites and what's been learned. */
  function weigh(record, player, weights, groups) {
    const habits = habitsOf(record.profile);
    const cb = combatLevel(player);
    for (const [group, spec] of Object.entries(groups)) {
      let factor = learning.factor(record.profile, cb, [`site:group:${group}`]);
      (habits.favourites ?? []).forEach((skill, index) => {
        if ((spec.skills ?? []).includes(skill)) factor *= FAVOURITE_BOOST[index] ?? 1;
      });
      if (factor !== 1) weights[group] = Number(weights[group] ?? 1) * factor;
    }
    return weights;
  }

  /** A task starts: what it gains is judged when it ends. */
  function started(record, player, group) {
    settle(record, player);
    if (learnable(group)) record.learnDoing = { group, xp: totalXp(player), failed: false };
  }

  function problem(record) {
    const doing = record.learnDoing;
    if (!doing || doing.failed || !record.player) return;
    doing.failed = true;
    learning.finished(record.profile, combatLevel(record.player), lessonFor(doing.group), false);
  }

  function died(record) {
    const doing = record.learnDoing;
    if (!doing || !record.player) return;
    doing.failed = true;
    const at = record.player.getLocation?.();
    learning.died(record.profile, combatLevel(record.player), lessonFor(doing.group), at ? [at.getX(), at.getY(), at.getZ()] : null);
  }

  // --- chat ---
  const phrases = readJson("phrases.json", {});
  const spots = readJson("spots.json", { spots: [] }).spots ?? [];
  const settings = {
    chatRadius: 15, ambientEverySeconds: [30, 90], chatCooldownMinutes: [2, 6],
    chat: { mentionChance: 0.02, mentionTiles: 6, repeatMinutes: 15, holidayChance: 0.3, busyCrowd: 8, exchangeChance: 0.25,
      questionAnswerChance: 0.5, gz: { low: 0.1, mid: 0.25, high: 0.5 } },
    voice: { enabled: true, perMinute: 12, timeoutMs: 9000 },
    ...(config.living?.chat ?? {}),
  };
  const chatOn = config.living?.chatEnabled !== false;
  function modelFor() {
    if (!process.env.OLLAMA_URL) return null;
    try {
      const { OllamaProvider } = require("../../ai/providers/OllamaProvider.PlayerBots");
      const own = (api.getPluginConfig?.("PlayerBots:ai")?.providers ?? []).find((entry) => entry.provider === "ollama")?.model;
      const provider = new OllamaProvider({ model: own ?? "qwen3:8b", timeoutMs: settings.voice.timeoutMs ?? 9000 });
      return { model: provider.model, generate: (request) => provider.generate(request) };
    } catch {
      return null;
    }
  }
  const spotOf = (at) => spots.find((spot) => Math.max(Math.abs(spot.x - at.getX()), Math.abs(spot.y - at.getY())) <= (spot.radius ?? 8) + 4)?.id ?? null;
  const entries = new Map(); // name -> chat entry (same object each time: the chat keeps state on it)
  function entryOf(record) {
    const name = record.profile.name;
    let entry = entries.get(name);
    if (!entry || entry.bot !== record.player) {
      entry = { bot: record.player, member: { name, chatty: habitsOf(record.profile).chatty, tier: null } };
      entries.set(name, entry);
    }
    const group = record.doing?.group;
    entry.mode = CHAT_MODE[group] ?? group ?? "roam";
    entry.kind = group === "shopping" || group === "bank" ? "travelling" : null;
    try {
      entry.spotId = spotOf(record.player.getLocation());
    } catch {
      entry.spotId = null;
    }
    return entry;
  }
  function online() {
    const list = [];
    for (const record of records.values()) {
      if (record.test || record.self || !record.player?.isRegistered?.()) continue;
      list.push(entryOf(record));
    }
    return list;
  }
  const realPlayers = () => {
    const out = [];
    core.World?.getPlayers?.()?.forEach?.((player) => {
      if (player && player.isPlayerBot?.() !== true) out.push(player);
    });
    return out;
  };
  const describeEntry = (entry) => {
    const record = records.get(entry.member.name.toLowerCase());
    const levels = {};
    for (const skill of ["attack", "strength", "defence", "ranged", "magic", "woodcutting", "mining", "fishing"]) {
      try {
        levels[skill] = entry.bot.getSkillManager().getMaxLevel(core.Skill[skill.toUpperCase()]);
      } catch {
        // skip
      }
    }
    return { place: entry.spotId?.replace(/_/g, " ") ?? "somewhere", doing: String(record?.doing?.activityId ?? "playing").replace(/_/g, " "),
      combat: combatLevel(entry.bot), levels, goal: null, temper: null };
  };
  const model = chatOn ? modelFor() : null;
  const voice = model ? createVoice({ settings, describe: describeEntry, generate: model.generate, model: model.model }) : null;
  const chat = chatOn ? createChat({ core, phrases, settings, voice, random,
    log: (entry, line, how) => log("progressive_chat", { bot: entry.member.name, line, how: how ?? undefined }) }) : null;
  let nextChatAt = 0;

  function tick(nowMs) {
    if (!chat || nowMs < nextChatAt) return;
    nextChatAt = nowMs + CHAT_EVERY_MS;
    const players = realPlayers();
    if (!players.length) return;
    try {
      chat.tick(nowMs, players, online());
    } catch (error) {
      log("progressive_chat_failed", { error: String(error?.message ?? error) });
    }
  }

  function levelUp(player, skill, level) {
    if (!chat) return;
    try {
      chat.levelUp(player, String(skill?.getName?.() ?? skill ?? ""), Number(level), online(), realPlayers());
    } catch (error) {
      log("progressive_chat_failed", { error: String(error?.message ?? error) });
    }
  }

  api.onSocialPacket?.((event) => {
    if (!chat || event?.packet?.type !== "public_chat" || event.player?.isPlayerBot?.() === true) return;
    try {
      chat.onPublicChat(event.player, event.packet.text, online());
    } catch (error) {
      log("progressive_chat_failed", { error: String(error?.message ?? error) });
    }
  });

  log("progressive_living", { learning: true, chat: Boolean(chat), voice: Boolean(voice), phrases: Object.keys(phrases).length, spots: spots.length });
  void addLog;
  return { habitsOf, moveOldPersonalities, weigh, started, problem, died, tick, levelUp, learning };
}

module.exports = { createLiving, MOVE };
