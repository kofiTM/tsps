"use strict";

/**
 * Server custom (kofi, 2026-11-22): ::botdrops - the boss bots' last 500 drops, every bot and every
 * boss together, newest first, in the quest journal (group 119, the scroll every quest's journal uses).
 * It holds 210 lines, so 500 come in pages of PAGE_SIZE: ::botdrops (newest), ::botdrops 2, ::botdrops 3.
 *
 * From the shared drop book (Memory.BossBots): the kills beside you (Nex, the Theatre, the Tombs,
 * Chambers) and the off-screen ones (BossBotKills). A drop is timed (`at`) since today; older
 * off-screen kills get theirs once from logs/boss-bot-kills.log. Older raid and Nex drops were never
 * timed: they come after every timed one, under "earlier".
 */
const fs = require("fs");
const path = require("path");
const Memory = require("./bossbots/Memory.BossBots");
const DropNews = require("../npcs/DropNews.NpcDrops");
const { CacheDefinitions } = require("../../src/main/typescript/elvarg/game/cache/CacheDefinitions");
const { BOSSES } = require("./bossbots/Bosses.BossBots");

const SHOWN = 500;
const PAGE_SIZE = 200;
/** A line's most characters (the journal's width); the items are cut to fit. */
const LINE_WIDTH = 78;
const TIMED_MARK = "__drops-timed";
const KILL_LOG = path.join(process.cwd(), "logs", "boss-bot-kills.log");

// The quest journal, as QuestRuntime opens it.
const JOURNAL_GROUP = 119;
const JOURNAL_TITLE_CHILD = 5;
const JOURNAL_CLOSE_CHILD = 8;
const JOURNAL_SWITCH_CHILD = 9;
const JOURNAL_FIRST_LINE_CHILD = 11;
const VARP_QJ_LINES = 4398;
const SCRIPT_QJ_RESET = 5240;
const SCRIPT_QJ_SCROLL = 2523;
const FLOATER_OVERLAY_UID = (161 << 16) | 18;

const OWN_NAMES = { nex: "Nex", tob: "Theatre of Blood", toa: "Tombs of Amascut", cox: "Chambers of Xeric" };
/** Boss names as the kill log writes them, by their lower-case section key. */
const bossNames = new Map();

function sectionName(section) {
  const [, key, variant] = /^(.+?)(?: \[(.+)\])?$/.exec(section) ?? [null, section, null];
  const name = OWN_NAMES[key] ?? bossNames.get(key) ??
    (BOSSES[key]?.name ?? key).replace(/(^|[\s(-])([a-z])/g, (all, gap, letter) => gap + letter.toUpperCase());
  return variant ? `${name} (${variant})` : name;
}

/**
 * Once: the off-screen kills' times, from their log lines ("<bot> killed <boss>: <items>"), onto the
 * drops kept before drops were timed - a bot's kills at a boss line up with its log lines in order.
 */
function timeOldDrops() {
  const books = Memory.allBooks();
  let text = "";
  try {
    text = fs.readFileSync(KILL_LOG, "utf8");
  } catch {
    // No log: nothing to time.
  }
  const times = new Map();
  for (const line of text.split("\n")) {
    const match = /^(\S+Z) (.+?) killed (.+?): /.exec(line);
    if (!match) continue;
    const at = Date.parse(match[1]);
    if (!Number.isFinite(at)) continue;
    const boss = match[3].toLowerCase();
    bossNames.set(boss, match[3]);
    const key = `${match[2]}\n${boss}`;
    if (!times.has(key)) times.set(key, []);
    times.get(key).push(at);
  }
  if (books[TIMED_MARK] === true) return 0;
  let timed = 0;
  for (const [bot, sections] of Object.entries(books)) {
    if (!sections || typeof sections !== "object") continue;
    for (const [section, entry] of Object.entries(sections)) {
      if (!Array.isArray(entry?.drops)) continue;
      const firstTimed = entry.drops.find((drop) => Number.isFinite(drop.at))?.at ?? Infinity;
      const untimed = entry.drops.filter((drop) => !Number.isFinite(drop.at));
      const logged = (times.get(`${bot}\n${section}`) ?? []).filter((at) => at < firstTimed);
      untimed.forEach((drop, index) => {
        const at = logged[logged.length - untimed.length + index];
        if (Number.isFinite(at)) {
          drop.at = at;
          timed++;
        }
      });
    }
  }
  books[TIMED_MARK] = true;
  Memory.saveDrops();
  return timed;
}

/** Every drop in the book, newest first (timed ones by time; untimed after them). */
function allDrops() {
  const drops = [];
  for (const [bot, sections] of Object.entries(Memory.allBooks())) {
    if (!sections || typeof sections !== "object") continue;
    for (const [section, entry] of Object.entries(sections)) {
      if (!Array.isArray(entry?.drops)) continue;
      entry.drops.forEach((drop, index) => drops.push({ bot, section, index, ...drop }));
    }
  }
  return drops.sort((a, b) => {
    const at = (b.at ?? -1) - (a.at ?? -1);
    return at !== 0 ? at : b.index - a.index;
  });
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n) => String(n).padStart(2, "0");

function when(at) {
  if (!Number.isFinite(at)) return "earlier";
  const date = new Date(at);
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

let itemIds = null;
/** An item's id by its name (the first unnoted one), for judging older drops' rares. */
function itemIdOf(name) {
  if (!itemIds) {
    itemIds = new Map();
    const count = CacheDefinitions.getCounts?.().items ?? 40000;
    for (let id = 0; id < count; id++) {
      let item;
      try {
        item = CacheDefinitions.getItem(id);
      } catch {
        continue;
      }
      const key = item?.name?.toLowerCase?.();
      if (!key || key === "null" || itemIds.has(key)) continue;
      if (item.noted || item.certTemplate > 0 || item.notedTemplate > 0) continue;
      itemIds.set(key, id);
    }
  }
  return itemIds.get(String(name).toLowerCase()) ?? null;
}

/**
 * Its rare, by today's rule (DropNews.isNewsworthy): older drops were marked rare at 1/100, so a
 * shark or a seed would light up.
 */
function realRare(drop) {
  if (!drop.rare) return null;
  const itemId = itemIdOf(drop.rare);
  return itemId != null && DropNews.isNewsworthy({ itemId, rare: true }, drop.rare) ? drop.rare : null;
}

function lineOf(drop) {
  const head = `${when(drop.at)} ${drop.bot} - ${sectionName(drop.section)}: `;
  let items = (drop.items ?? []).join(", ") || "nothing";
  const room = Math.max(12, LINE_WIDTH - head.length);
  if (items.length > room) items = `${items.slice(0, room - 3)}...`;
  const rare = realRare(drop);
  // A rare's line is red all through, like its world news.
  const body = rare ? `<col=ef1020>${items}</col>` : items;
  return `<col=7f0000>${when(drop.at)}</col> <col=000080>${drop.bot}</col> - ${sectionName(drop.section)}: ${body}`;
}

function open(player, page) {
  const drops = allDrops().slice(0, SHOWN);
  const pages = Math.max(1, Math.ceil(drops.length / PAGE_SIZE));
  page = Math.min(Math.max(1, page), pages);
  const shown = drops.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const first = (page - 1) * PAGE_SIZE + 1;
  const lines = [
    drops.length === 0
      ? "No boss bot drops yet."
      : `Drops ${first}-${first + shown.length - 1} of the last ${drops.length}, newest first.` +
        (pages > 1 ? ` Pages: ${Array.from({ length: pages }, (_, i) => (i + 1 === page ? `<col=7f0000>${i + 1}</col>` : `::botdrops ${i + 1}`)).join(" ")}` : ""),
    ...shown.map(lineOf),
  ];
  const packet = player.getPacketSender();
  const updater = player.getFrameUpdater?.();
  const setText = (uid, text) => {
    updater?.clear?.(uid);
    packet.sendString(String(text ?? ""), uid);
  };
  packet.sendConfig(VARP_QJ_LINES, lines.length);
  packet.sendSubInterface(FLOATER_OVERLAY_UID, JOURNAL_GROUP, 0);
  packet.sendInterfaceFlagsRange((JOURNAL_GROUP << 16) | JOURNAL_CLOSE_CHILD, -1, -1, 1 << 1);
  packet.sendInterfaceFlagsRange((JOURNAL_GROUP << 16) | JOURNAL_SWITCH_CHILD, -1, -1, 1 << 1);
  packet.sendInterfaceScript(SCRIPT_QJ_RESET, []);
  setText((JOURNAL_GROUP << 16) | JOURNAL_TITLE_CHILD, `<col=7f0000>Boss bot drops${pages > 1 ? ` (page ${page}/${pages})` : ""}</col>`);
  lines.forEach((line, index) => setText((JOURNAL_GROUP << 16) | (JOURNAL_FIRST_LINE_CHILD + index), line));
  packet.sendInterfaceScript(SCRIPT_QJ_SCROLL, [0, lines.length]);
}

module.exports = {
  name: "BotDrops",
  description: "::botdrops: the boss bots' last 500 drops, newest first, in the quest journal.",
  register(api) {
    api.onServerStartup?.(() => {
      try {
        const timed = timeOldDrops();
        if (timed > 0) console.log(`[BotDrops] gave ${timed} older drops their times from boss-bot-kills.log`);
      } catch (error) {
        console.warn(`[BotDrops] timing older drops failed: ${error?.message ?? error}`);
      }
    });
    api.registerCommand("botdrops", ({ player, parts }) => {
      const page = Number.parseInt(parts?.[1] ?? "1", 10);
      open(player, Number.isFinite(page) ? page : 1);
      return true;
    }, undefined, "The boss bots' last 500 drops, newest first (::botdrops [page])");
  },
  _test: { allDrops, lineOf, sectionName, timeOldDrops, when, realRare },
};
