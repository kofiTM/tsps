"use strict";

/**
 * Server custom (kofi): the Grouping tab's activity list.
 *
 * 2026-11-26 (kofi: "remove all from grouping system and just replace with group bosses for now"):
 * the list is the group bosses only. Those the cache already lists (data/grouping-bosses.json
 * cacheActivities: Dagannoth Kings, God Wars, Royal Titans, Theatre of Blood, Tombs of Amascut) keep
 * their own chat-channels; the bosses added on 2026-11-22 (its activities) each have theirs
 * (Channels.Grouping). The minigames and skilling activities are off the list; their channels
 * still exist for anyone who types the name.
 *
 * The tab's scripts build the list from enum 848 (activity -> name), counting up from 1 until enum
 * 849 (activity -> its chat-channel) gives none, and only keep a chosen activity numbered 1 to 30.
 * So the bosses are sent in alphabetical order numbered from 1, as overrides of both enums, at
 * login. Enum 850 (activity -> suggested world) is sent empty: none of them has one. The Teleport
 * button reads the same list (MinigameTeleports: nameAt).
 */
const DATA = require("./data/grouping-bosses.json");
const BOSSES = DATA.activities;

const SENDER = "grouping-bosses";
const NAMES_ENUM = 848;
const CHANNELS_ENUM = 849;
const WORLDS_ENUM = 850;

let listed = null;

/** The list in the tab's order: [{ name, owner }], slot 1 first. */
function list(core) {
  if (listed) return listed;
  const names = core.CacheDefinitions.getEnumValues(NAMES_ENUM);
  const channels = core.CacheDefinitions.getEnumValues(CHANNELS_ENUM);
  const kept = new Set(DATA.cacheActivities ?? []);
  const entries = [];
  // The cache's own string is each channel's owner (it has no-break spaces; the tab's script compares it to tell Join from Leave).
  for (const [id, name] of names) {
    if (kept.has(name) && typeof channels.get(id) === "string") entries.push({ name, owner: channels.get(id) });
  }
  for (const boss of BOSSES) entries.push({ name: boss.name, owner: boss.owner });
  entries.sort((a, b) => a.name.localeCompare(b.name, "en"));
  listed = entries;
  return listed;
}

function rows(core) {
  const entries = list(core);
  return [
    { enumId: NAMES_ENUM, valueType: "s", defaultValue: "", entries: entries.map((entry, index) => [index + 1, entry.name]) },
    { enumId: CHANNELS_ENUM, valueType: "s", defaultValue: "", entries: entries.map((entry, index) => [index + 1, entry.owner]) },
    { enumId: WORLDS_ENUM, valueType: "i", defaultValue: -1, entries: [] },
  ];
}

let boundCore = null;

module.exports = {
  name: "GroupingBosses",
  description: "The Grouping tab's activity list: the group bosses, each with its own chat-channel.",
  BOSSES,
  /** The list's last slot (before the server has started: as many as there can be). */
  lastSlot: () => (boundCore ? list(boundCore).length : BOSSES.length + (DATA.cacheActivities ?? []).length),
  /** The activity's name at a slot of the list (1 on), or undefined. */
  nameAt: (slot) => (boundCore && Number.isInteger(slot) && slot > 0 ? list(boundCore)[slot - 1]?.name : undefined),
  register(api) {
    const core = api.core;
    boundCore = core;
    api.onPlayerLogin(({ player }) => {
      try {
        player.getPacketSender().sendContentData(SENDER, [{ key: "enumOverrides", rows: rows(core) }]);
      } catch (error) {
        console.warn("[GroupingBosses] list not sent", error?.message ?? error);
      }
    });
  },
  _test: { list, rows },
};
