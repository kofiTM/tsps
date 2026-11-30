"use strict";
// The cast's public chat, as OSRS's is: mostly quiet, and what's said comes from somewhere (data/phrases.json): the
// place (newbies asking for help in Lumbridge, PK talk at Edgeville, the GE's crowd), what they're doing (jobs), what
// just happened (a level-up, theirs or a real player's, and "gz" from the others there), and each other: a question
// gets an answer from someone else there, in their own levels, and maybe a word back. A real player who talks to
// someone, by name or in a conversation they're having, gets an answer from the local model (voice.js) when it's
// there, else from these lines; a greeting gets hellos back. Each member types in a way of their own (styleOf).
const { named } = require("./names");

const GREETING = /\b(hi+|hey+|hello+|yo+|sup|hiya|heya|howdy)\b/i;
const SKILLS = [
  [/\b(wc|woodcut\w*)\b/i, "woodcutting", "WOODCUTTING"],
  [/\b(mining|mine)\b/i, "mining", "MINING"],
  [/\b(fishing|fish)\b/i, "fishing", "FISHING"],
  [/\b(cb|combat)\b/i, "combat", null],
];
const LEVEL = /\b(lvls?|levels?)\b/i;
// "are you a bot", "u botting?", "ur a bot" (not "do you know which npc sells feathers").
const BOT = /\b(are|r)\s+(u|you)\s+(an?\s+)?(bot|ai|npc)\b|\b(u|you)\s+(an?\s+)?(bot|botting|npc|ai)\b|\bur\s+(an?\s+)?bot\b|\bbotting\b/i;
// What a job's own skill is called in chat, for "wc lvl?" between members.
const SHORT = { woodcutting: "wc", mining: "mining", fishing: "fishing", combat_training: "cb" };
const SKILL_KEY = { wc: "WOODCUTTING", mining: "MINING", fishing: "FISHING" };
// How players write a skill in chat ("70 wc", "99 str").
const CHAT_NAME = {
  attack: "att", strength: "str", defence: "def", hitpoints: "hp", ranged: "range", prayer: "pray", magic: "mage",
  woodcutting: "wc", firemaking: "fm", runecrafting: "rc", runecraft: "rc", fletching: "fletch", construction: "con",
  herblore: "herb", agility: "agil", thieving: "thieving", crafting: "crafting", smithing: "smithing", combat: "cb",
};
// Places where people talk more: banks, the GE, the parks.
const SOCIAL = /bank|grand_exchange|edgeville|park|lumbridge|square|ferox/;
const CONVERSATION_MS = 120000;
const DIRECT_REPLY_MS = 5000;
const AREA_CHAT_MS = 35000;
const MAX_AMBIENT_AREAS = 8;
// How a member types, theirs for good (from their name): most as the lines are written, some capitalising and
// spelling words out, each with a laugh of their own, some with more typos than others.
const LAUGHS = ["lol", "lol", "lol", "lmao", "xd", "haha", "lool", "lul"];
function styleOf(name) {
  let seed = 0;
  for (const char of String(name)) seed = (seed * 31 + char.charCodeAt(0)) >>> 0;
  const next = () => ((seed = (seed * 1103515245 + 12345) >>> 0) % 1000) / 1000;
  return { proper: next() < 0.2, laugh: LAUGHS[Math.floor(next() * LAUGHS.length)], typos: next() < 0.3 ? 0.08 : 0.02 };
}

/** `text` as `style` types it: their laugh, words spelt out and a capital for a proper typist, now and then a
 *  typo (two letters swapped or one missed). */
function typed(text, style, random) {
  let line = String(text).replace(/\blol\b/g, style.laugh);
  if (style.proper) {
    line = line.replace(/\bu\b/g, "you").replace(/\bur\b/g, "your").replace(/\bpls\b/g, "please").replace(/\bim\b/g, "i'm").replace(/\bdont\b/g, "don't");
    line = line.replace(/\bi\b/g, "I");
    line = line.charAt(0).toUpperCase() + line.slice(1);
  }
  if (random() >= style.typos) return line;
  const words = line.split(" ");
  const long = words.map((word, i) => (/^[a-z]{5,}$/.test(word) ? i : -1)).filter((i) => i >= 0);
  if (long.length === 0) return line;
  const i = long[Math.floor(random() * long.length)];
  const word = words[i];
  const k = 1 + Math.floor(random() * (word.length - 2));
  words[i] = random() < 0.5 ? word.slice(0, k) + word[k + 1] + word[k] + word.slice(k + 2) : word.slice(0, k) + word.slice(k + 1);
  return words.join(" ");
}

function fitPublicChat(text) {
  const line = text.replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
  if (line.startsWith("::")) return "";
  if (line.length <= 80) return line;
  const opening = line.slice(0, 77);
  const space = opening.lastIndexOf(" ");
  return `${space > 54 ? opening.slice(0, space) : opening}...`;
}

/** `goalLine(member)`: a line of their own about their goal or what they got since they were last seen, or null
 *  (goals.js). `voice`: the local model's answers (voice.js), or null. `log(entry, text, how)`: each line said, for
 *  the verbose log (`how` is "model" for the voice's). */
function createChat({ core, phrases, settings, goalLine = null, dialogue = null, voice = null, log = null, random = Math.random }) {
  const lastSpoke = new Map();
  const styles = new Map(); // member name -> how they type (styleOf)
  const recent = new Map(); // line or question as written -> when it was last said: nothing comes round again soon
  const queue = [];
  const talking = new Map(); // member name -> { player, until }: a real player talking with them
  const lastDirectReply = new Map();
  const lastAreaLine = new Map();
  const privateAreaIds = new WeakMap();
  let nextPrivateAreaId = 1;
  let nextAmbientAt = 0;
  const chat = settings.chat ?? {};
  const between = ([min, max]) => min + random() * (max - min);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const repeatMs = (chat.repeatMinutes ?? 15) * 60000;
  const privateArea = (player) => player.getPrivateArea?.() ?? null;
  function cellOf(player) {
    const area = privateArea(player);
    if (area != null && !privateAreaIds.has(area)) privateAreaIds.set(area, nextPrivateAreaId++);
    const at = player.getLocation();
    return { area: `${privateAreaIds.get(area) ?? 0}:${at.getZ()}`, x: at.getX() >> 5, y: at.getY() >> 5 };
  }
  const keyOf = (area, x, y) => `${area}:${x}:${y}`;
  function repeatPrefix(speaker) {
    if (!dialogue || !speaker) return "";
    const { area, x, y } = cellOf(speaker.bot);
    return `${keyOf(area, x, y)}:`;
  }
  /** A line of `list` nobody has said for repeatMinutes, or null. */
  const fresh = (list, nowMs, speaker = null) => {
    const prefix = repeatPrefix(speaker);
    const left = (list ?? []).filter((line) => nowMs - (recent.get(prefix + line) ?? -Infinity) > repeatMs);
    return left.length > 0 ? pick(left) : null;
  };
  const near = (a, b, tiles) =>
    a.getZ() === b.getZ() && Math.max(Math.abs(a.getX() - b.getX()), Math.abs(a.getY() - b.getY())) <= tiles;
  const hearEachOther = (a, b, tiles) => privateArea(a) === privateArea(b) && near(a.getLocation(), b.getLocation(), tiles);
  const fill = (text, values) => String(text).replace(/\{(\w+)\}/g, (all, key) => (values[key] != null ? String(values[key]) : all));

  function say(entry, text, nowMs, how = null) {
    if (!text || entry.bot.isRegistered?.() !== true) return false;
    const name = entry.member.name;
    if (!styles.has(name)) styles.set(name, styleOf(name));
    const words = typed(text, styles.get(name), random);
    const line = dialogue ? fitPublicChat(words) : words;
    if (!line) return false;
    core.ChatPacketListener.handleText(entry.bot, line);
    lastSpoke.set(name, nowMs);
    recent.set(repeatPrefix(entry) + text, nowMs);
    log?.(entry, line, how);
    return true;
  }

  function later(entry, text, minMs, maxMs, how = null, stillHere = null, onSaid = null) {
    queue.push({ at: Date.now() + minMs + random() * (maxMs - minMs), entry, text, how, stillHere, onSaid });
  }

  function around(at, online) {
    return online.filter((entry) => entry.bot.isRegistered?.() === true && near(entry.bot.getLocation(), at, settings.chatRadius));
  }

  /** Whether `player` is in a fight: after someone, or someone after them. */
  function fighting(player) {
    const combat = player?.getCombat?.();
    return Boolean(combat?.getTarget?.() || combat?.getAttacker?.());
  }

  /** Today's holiday lines (phrases.holidays: month-day ranges, which may wrap the year). */
  function holidayLines(nowMs) {
    const date = new Date(nowMs);
    const today = (date.getMonth() + 1) * 100 + date.getDate();
    const monthDay = (text) => {
      const [month, day] = String(text).split("-").map(Number);
      return month * 100 + day;
    };
    return (phrases.holidays ?? []).filter(({ from, to }) => {
      const [start, end] = [monthDay(from), monthDay(to)];
      return start <= end ? today >= start && today <= end : today >= start || today <= end;
    }).flatMap((holiday) => holiday.lines ?? []);
  }

  const levelOf = (entry, key) => {
    const skills = entry.bot.getSkillManager?.();
    return key ? skills?.getMaxLevel?.(core.Skill?.[key]) : skills?.getCombatLevel?.() ?? entry.bot.getCombatLevel?.();
  };

  /** What `speaker` says on their own: a holiday line now and then, a word to a real player close by (rarely),
   *  their goal, else what their place or their job has them say, never what someone said a little while ago.
   *  Null for nothing that fits. */
  function ownLine(speaker, names, nowMs) {
    const holiday = fresh(holidayLines(nowMs), nowMs);
    if (holiday && random() < (chat.holidayChance ?? 0)) return holiday;
    if (names.length > 0 && phrases.mentions?.length > 0 && random() < (chat.mentionChance ?? 0)) {
      return fill(pick(phrases.mentions), { name: pick(names) });
    }
    const goal = goalLine?.(speaker.member);
    if (goal) return goal;
    const endgame = speaker.member.tier === "endgame" ? fresh(phrases.ambient?.endgame, nowMs) : null;
    if (endgame && random() < 0.5) return endgame;
    if (speaker.kind === "pk") return fresh([...(phrases.ambient?.pk ?? []), ...(phrases.ambient?.pkHomes?.[speaker.spotId] ?? [])], nowMs);
    const place = phrases.places?.[speaker.spotId];
    const job = speaker.kind === "bankstand"
      ? phrases.jobs?.bankstand?.[speaker.member.bankstand]
      : phrases.jobs?.[speaker.kind === "travelling" ? "travelling" : speaker.mode];
    const own = [place, job].filter((lines) => Array.isArray(lines) && lines.length > 0);
    return own.length > 0 ? fresh(pick(own), nowMs) ?? fresh(own.flat(), nowMs) : null;
  }

  /** A question `asker` puts to the others there (phrases.exchanges for their place, or anywhere), answered by
   *  one of `others` in their own levels and maybe a word back from the asker; a level question only about what
   *  the asker is training, to someone training it too when there is one. Nothing asked a little while ago.
   *  False when none fits. */
  function exchange(asker, others, nowMs) {
    if (dialogue) {
      const available = others.filter(({ member }) => nowMs - (lastSpoke.get(member.name) ?? 0) > 20_000);
      if (available.length === 0) return false;
      const conversation = dialogue.exchange(asker, available, (lines) => fresh(lines, nowMs, asker), pick, nowMs);
      if (!conversation) return false;
      const { question, answerer, reply, follow } = conversation;
      const stillHere = () => asker.bot.isRegistered() && answerer.bot.isRegistered() && !fighting(asker.bot) && !fighting(answerer.bot) &&
        hearEachOther(asker.bot, answerer.bot, 10);
      if (!say(asker, question, nowMs)) return false;
      later(answerer, reply, 2400, 6000, null, stillHere, (deliveredAt) => {
        conversation.onReply?.(deliveredAt);
        if (follow && random() < 0.6) later(asker, follow, 2900, 5700, null, stillHere);
      });
      lastSpoke.set(answerer.member.name, nowMs);
      return true;
    }
    const short = SHORT[asker.mode] ?? null;
    const fits = (phrases.exchanges ?? []).filter((entry) =>
      (entry.where?.includes(asker.spotId) || (entry.where?.includes("any") && asker.kind !== "pk")) && (!entry.skill || short));
    if (fits.length === 0 || others.length === 0) return false;
    const chosen = pick(fits);
    const pairs = (chosen.pairs ?? []).filter(([question]) => nowMs - (recent.get(question) ?? -Infinity) > repeatMs);
    const [question, answers] = pairs.length > 0 ? pick(pairs) : [];
    if (!question || !answers?.length) return false;
    const same = chosen.skill ? others.filter((entry) => entry.mode === asker.mode) : [];
    const answerer = pick(same.length > 0 ? same : others);
    const skill = chosen.skill ? short : null;
    const key = skill ? SKILL_KEY[skill] ?? null : null;
    const values = { skill, level: skill ? levelOf(answerer, key) : null, mine: skill ? levelOf(asker, key) : null };
    if (skill && !Number.isFinite(values.level)) return false;
    recent.set(question, nowMs);
    say(asker, fill(question, values), nowMs);
    later(answerer, fill(pick(answers), values), 3000, 8000);
    if (chosen.back?.length && random() < 0.5) later(asker, fill(pick(chosen.back), values), 11000, 15000);
    lastSpoke.set(answerer.member.name, nowMs);
    return true;
  }

  /** "wc lvl?": the answer in this bot's own words, or null when it isn't a level question. */
  function levelAnswer(text, entry) {
    if (!LEVEL.test(text)) return null;
    const asked = SKILLS.find(([pattern]) => pattern.test(text));
    if (!asked) return null;
    const [, skill, key] = asked;
    const level = levelOf(entry, key);
    if (!Number.isFinite(level)) return null;
    return fill(pick(phrases.levels), { level, skill: CHAT_NAME[skill] ?? skill });
  }

  /** `entry` answers a real player: their level when asked it (exact) or a laugh at "are you a bot" from these
   *  lines, else through the local model when it's there (in character), else these lines. */
  function answer(entry, player, text) {
    const nowMs = Date.now();
    if (dialogue && nowMs - (lastDirectReply.get(entry.member.name) ?? -Infinity) < DIRECT_REPLY_MS) return;
    talking.set(entry.member.name, { player: player.getUsername?.(), until: Date.now() + CONVERSATION_MS });
    const situation = dialogue?.answer(entry, text);
    const written = situation ?? (BOT.test(text) && phrases.botAnswers?.length ? pick(phrases.botAnswers) : null) ?? levelAnswer(text, entry);
    const scripted = () => {
      const reply = written ?? (GREETING.test(text) ? pick(phrases.greetings) : pick(phrases.named));
      return dialogue ? directReply(entry, player, reply, nowMs) : later(entry, reply, 1500, 4000);
    };
    if (written || !voice?.available) return scripted();
    voice.reply(entry, player, text).then((line) => (line ? later(entry, line, 400, 1600, "model") : scripted())).catch(scripted);
  }

  function directReply(entry, player, line, nowMs) {
    if (!line || nowMs - (lastDirectReply.get(entry.member.name) ?? -Infinity) < DIRECT_REPLY_MS) return;
    lastDirectReply.set(entry.member.name, nowMs);
    later(entry, line, 1500, 4000, null, () => player.isRegistered() && hearEachOther(player, entry.bot, settings.chatRadius));
  }

  function livingAmbient(online, nowMs, quietFor) {
    for (const [line, at] of recent) if (nowMs - at > repeatMs) recent.delete(line);
    for (const [cell, at] of lastAreaLine) if (nowMs - at > AREA_CHAT_MS) lastAreaLine.delete(cell);
    const cells = new Map();
    for (const entry of online) {
      if (fighting(entry.bot)) continue;
      const { area, x, y } = cellOf(entry.bot);
      const key = keyOf(area, x, y);
      if (!cells.has(key)) cells.set(key, { key, area, x, y, people: [], speakers: [] });
      const cell = cells.get(key);
      cell.people.push(entry);
      if (!lastAreaLine.has(key) && nowMs - (lastSpoke.get(entry.member.name) ?? 0) > quietFor && random() < 0.2 + entry.member.chatty * 0.6) {
        cell.speakers.push(entry);
      }
    }
    const slots = [...cells.values()].filter((cell) => cell.speakers.length > 0);
    const speakers = [];
    while (slots.length && speakers.length < MAX_AMBIENT_AREAS) {
      const [cell] = slots.splice(Math.floor(random() * slots.length), 1);
      const speaker = pick(cell.speakers);
      if (speakers.some((other) => hearEachOther(speaker.bot, other.bot, settings.chatRadius * 2))) continue;
      const others = [];
      for (let x = cell.x - 1; x <= cell.x + 1; x++) {
        for (let y = cell.y - 1; y <= cell.y + 1; y++) {
          for (const entry of cells.get(keyOf(cell.area, x, y))?.people ?? []) {
            if (entry !== speaker && hearEachOther(speaker.bot, entry.bot, 10)) others.push(entry);
          }
        }
      }
      const exchanged = others.length && random() < (chat.exchangeChance ?? 0.25) && exchange(speaker, others, nowMs);
      if (exchanged || say(speaker, fresh(dialogue.remarks(speaker), nowMs, speaker), nowMs)) {
        lastAreaLine.set(cell.key, nowMs);
        speakers.push(speaker);
      }
    }
  }

  return {
    tick(nowMs, players, online) {
      for (let i = queue.length - 1; i >= 0; i--) {
        if (queue[i].at > nowMs) continue;
        const [item] = queue.splice(i, 1);
        if ((!item.stillHere || item.stillHere()) && say(item.entry, item.text, nowMs, item.how)) item.onSaid?.(nowMs);
      }
      if (nowMs < nextAmbientAt) return;
      const nearby = dialogue ? online : [...new Set(players.flatMap((player) => around(player.getLocation(), online)))];
      // Most people say nothing: a line every ambientEverySeconds, a little more often in a crowd (busyCrowd a
      // step, at most three times as often) and in a social place (a bank, the GE, a park).
      const busy = Math.min(3, Math.max(1, nearby.length / (chat.busyCrowd ?? 8)));
      const social = nearby.some((entry) => SOCIAL.test(entry.spotId ?? "")) ? 1.4 : 1;
      nextAmbientAt = nowMs + (between(settings.ambientEverySeconds) * 1000) / (busy * social);
      const quietFor = between(settings.chatCooldownMinutes) * 60000;
      if (dialogue) return livingAmbient(nearby, nowMs, quietFor);
      // Nobody in a fight makes small talk, or gets asked their level mid-fight.
      const candidates = nearby.filter(
        (entry) => !fighting(entry.bot) && nowMs - (lastSpoke.get(entry.member.name) ?? 0) > quietFor && random() < 0.2 + entry.member.chatty * 0.6
      );
      if (candidates.length === 0) return;
      const speaker = pick(candidates);
      const at = speaker.bot.getLocation();
      const others = nearby.filter((entry) => entry !== speaker && !fighting(entry.bot) && near(entry.bot.getLocation(), at, 10));
      if (others.length > 0 && random() < (chat.exchangeChance ?? 0.25) && exchange(speaker, others, nowMs)) return;
      // Only someone standing close gets a word by name.
      const names = players.filter((player) => !fighting(player) && near(player.getLocation(), at, chat.mentionTiles ?? 6)).map((player) => player.getUsername?.()).filter(Boolean);
      const line = ownLine(speaker, names, nowMs);
      if (line) say(speaker, line, nowMs);
    },

    /** A level-up near a real player: a member's own ("71 wc", "99 fishing!!!"), and "gz" from others there at
     *  the fireworks, more surely when they said it; or a real player's, with "gz" from the members around them.
     *  As often as chat.gz says by how big a level it is. */
    levelUp(player, skill, level, online, players) {
      const at = player?.getLocation?.();
      if (!at || !skill || !Number.isFinite(level)) return;
      const watched = players.some((real) => near(real.getLocation(), at, settings.chatRadius));
      if (!watched) return;
      const chance = level >= 99 ? 1 : level >= 90 ? chat.gz?.high ?? 0.5 : level >= 50 ? chat.gz?.mid ?? 0.25 : chat.gz?.low ?? 0.1;
      const values = { skill: CHAT_NAME[skill.toLowerCase()] ?? skill.toLowerCase(), level, name: player.getUsername?.() };
      const member = online.find((entry) => entry.bot === player);
      if (!member && player.isPlayerBot?.() === true) return;
      const others = around(at, online).filter((entry) => entry.bot !== player && !fighting(entry.bot));
      const announced = member != null && random() < Math.min(1, chance * 1.5);
      if (announced) later(member, fill(pick(level >= 99 ? phrases.events?.level99 ?? [] : phrases.events?.levelUp ?? []), values), 600, 2000);
      if (random() >= (announced ? 0.8 : chance)) return;
      const cheering = [...others].sort(() => random() - 0.5).slice(0, level >= 99 ? 4 : random() < 0.3 ? 2 : 1);
      cheering.forEach((entry, i) => {
        const lines = level >= 99 ? phrases.events?.gz99 : random() < 0.3 ? phrases.events?.gzLevel : phrases.events?.gz;
        if (lines?.length) later(entry, fill(pick(lines), values), 2500 + i * 1500, 5000 + i * 2500);
      });
      if (member && cheering.length > 0 && phrases.events?.thanks?.length && random() < 0.5) later(member, pick(phrases.events.thanks), 8000, 11000);
    },

    /** A PKer's word at a fight's start or end (phrases[group][tone], e.g. pkKill.toxic), as often as
     *  `chance` says, when a real player is near enough to read it; said `delay` [min, max] ms later. */
    event(entry, group, tone, players, chance, delay = [600, 1800]) {
      const lines = phrases[group]?.[tone] ?? phrases[group]?.neutral;
      if (!lines?.length || random() >= chance) return false;
      const at = entry.bot.getLocation?.();
      if (!at || !players.some((player) => near(player.getLocation(), at, settings.chatRadius))) return false;
      later(entry, pick(lines), delay[0], delay[1]);
      return true;
    },

    /** A goodbye from a member about to leave, when a real player is near enough to read it. */
    farewell(entry, players, nowMs) {
      if (!phrases.departing?.length || random() >= (settings.travel?.farewellChance ?? 0)) return;
      const at = entry.bot.getLocation?.();
      if (at && players.some((player) => near(player.getLocation(), at, settings.chatRadius))) say(entry, pick(phrases.departing), nowMs);
    },

    /** A real player said something: whoever they named, or are talking with, answers; a level question gets an
     *  answer from someone; a greeting, hellos back; a question to everyone, sometimes an answer from someone. */
    onPublicChat(player, text, online) {
      if (!player || player.isPlayerBot?.() === true || !text) return;
      const inRange = around(player.getLocation(), online);
      const nearby = dialogue ? inRange.filter(({ bot }) => privateArea(player) === privateArea(bot)) : inRange;
      if (nearby.length === 0) return;
      const nowMs = Date.now();
      const asked = dialogue?.address(text, nearby) ?? named(text, nearby.map((entry) => ({ name: entry.member.name, entry })))?.entry
        ?? nearby.find((entry) => talking.get(entry.member.name)?.player === player.getUsername?.() && talking.get(entry.member.name).until > nowMs)
        ?? null;
      if (asked) {
        answer(asked, player, text);
        return;
      }
      const someone = pick(nearby);
      const level = (dialogue && LEVEL.test(text) ? dialogue.answer(someone, text) : null) ?? levelAnswer(text, someone);
      const greet = (entry, line, min, max) => dialogue ? directReply(entry, player, line, nowMs) : later(entry, line, min, max);
      if (level && random() < 0.8) {
        greet(someone, level, 2000, 5000);
        return;
      }
      if (GREETING.test(text)) {
        const shuffled = [...nearby].sort(() => random() - 0.5);
        const count = shuffled.length > 1 && random() < 0.4 ? 2 : 1;
        shuffled.slice(0, count).forEach((entry, i) => greet(entry, pick(phrases.greetings), 1500 + i * 2500, 4000 + i * 3000));
        return;
      }
      // A question to whoever's there ("anyone know ...?"): now and then someone answers.
      if (/\?\s*$/.test(text) && random() < (chat.questionAnswerChance ?? 0.5)) answer(someone, player, text);
    },
  };
}

module.exports = { createChat };
