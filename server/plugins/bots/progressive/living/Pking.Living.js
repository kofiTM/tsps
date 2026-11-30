"use strict";

/**
 * PKing in the Living World, stage 1: on paper (server custom, kofi).
 *
 * Kofi, 2026-11-27 22:49: "i want them to have the pk logic in both the live and living world ... feel free to add all
 * of the pkers in the pk bots files to the living bots and give them pk personalities, integrate them into living world
 * but make sure pking isnt the only thing they are always doing, just most likely. give them a load of gear sets in
 * their bank ect and make sure they pick up loot they pk and either keep or sell". 23:01: "maybe make it 5000 bots all
 * together in the living world"; Hardcores: "keep them out for now". 23:44: "remember to add all pk sets to the pking".
 * 23:45: "add atleast always 2 high risk pk bots always in the wilderness with max skill". 28 Nov 00:21: "multiple
 * worlds to simulate multiple wildernesses for living bots to join when going to wildy". 00:53: "have up to 5 worlds at
 * a time", "these worlds only exist for bots in the wilderness". 00:54: "add a wilderness section in ::wd".
 *
 * Who: a normal bot (no ironman, no Group Ironman, not Zezima) that is a cast account (born a PKer, at the levels of one
 * of the server's PvP archetypes), has a PK build (data/living/builds.json) or the pvp-regular personality. What it is
 * as a PKer is made once, from its name, and kept on profile.pk: class, personality, manners, skill, sets, record.
 *
 * Sets: every archetype of data/definitions/pvp-bot-loadouts.json. A set is the archetype's equipment and inventory
 * with every choice settled by the bot's name. Its gear is real items in the bot's background bank (on its account at
 * its next login), kept from the background seller by keepOf. Food, potions, runes and ammunition are paid for in
 * coins when the trip is over.
 *
 * Worlds: at most living.pk.worlds.max (never more than 5), each with its own Wilderness of about perWorld bots. A bot
 * has a world only while it is in the Wilderness (profile.lw.wild). A new world opens only when the others are full.
 * World 1 is the game.
 *
 * A trip (job kind "pk"): bank, walk, the Wilderness, back. There it meets PKers of the same world at the same spot
 * whose combat level is within the spot's Wilderness level of its own. A fight is decided from skill, the worth of both
 * sets, personality and luck: a kill, an escape, or both walking away. The one who attacked is skulled. What the loser
 * does not keep comes off its items for real and is carried by the winner until it banks (or dies in turn).
 *
 * The standing pair: living.pk.elite.out cast PKers with skill 100, in a high-risk set, are in the Wilderness at all
 * times. When one leaves, the next sets off.
 *
 * Oda (kofi, 28 Nov 01:21: "have 1 max level roamer too, we are going to call him oda, he is the best solo pker ever
 * always roaming and trying to find good fights, have him use max gear", "he will be going through bosses in wildy and
 * rev caves and can be anywhere in wildy trying to kill anybody in his sights"): the first account born after this goes
 * in is named Oda, maxed in every skill, with all three high-risk sets. He is always out, moves to another spot every
 * few minutes (the boss lairs and the Revenant Caves among them), hops worlds, and goes for the dearest target in range.
 *
 * Every bot in (kofi, 28 Nov 01:38: "allow every bot in, implement revenant caves for the bots with al of the drops, all
 * of the bosses too with pker bots sometimes being in search mode for each hot spot to try find some bots to kill", "bot
 * escape ad fight back decisions will have to be implemented into it too"): any background bot whose job is in the
 * Wilderness (its place is there, it is on a Wilderness boss, or it is killing revenants) has a world too and can be
 * attacked. Attacked, it decides: a bot whose job is a fight may stand and fight back (and can kill the PKer and take
 * its set), anyone else runs, and getting away is harder the deeper in it is (Luka's escape settings stop at level 20).
 * A dead one loses what it was carrying but its three dearest items (four with Protect Item). A PKer in search mode
 * goes round the hot spots looking for such bots. Hardcore Ironmen are never in a world (kofi: "keep them out").
 * Revenants: a job (kind "wild") whose every kill is rolled by the server's own revenant drops
 * (plugins/npcs/revenants/Drops.Revenants.js); the loot is carried until the bot banks.
 *
 * Not here yet (stage 2): PKers in the game. A pk job has no place, so near mode never brings one in.
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..", ".."); // Server/server
const SKILLS = ["attack", "defence", "strength", "hitpoints", "ranged", "prayer", "magic"];
const SLOTS = { head: "HEAD_SLOT", cape: "CAPE_SLOT", weapon: "WEAPON_SLOT", amulet: "AMULET_SLOT", body: "BODY_SLOT", shield: "SHIELD_SLOT",
  legs: "LEG_SLOT", hands: "HANDS_SLOT", feet: "FEET_SLOT", ring: "RING_SLOT", ammo: "AMMUNITION_SLOT" };
const MINUTE = 60000;
// Used up on a trip, never dropped as loot: food, potions (a dose number at the end), runes, ammunition, teleports.
const SUPPLY = /_[1-4]_$|POTION|BREW|RESTORE|SHARK|KARAMBWAN|ANGLERFISH|MANTA|LOBSTER|SWORDFISH|TUNA|PIZZA|CAKE|SALMON|TROUT|MONKFISH|_RUNE$|ARROW|BOLT|DART|JAVELIN|KNIFE|TELEPORT|TABLET/;

const LEVEL_XP = (() => {
  const table = [0, 0];
  let points = 0;
  for (let level = 1; level < 99; level++) {
    points += Math.floor(level + 300 * Math.pow(2, level / 7));
    table[level + 1] = Math.floor(points / 4);
  }
  return table;
})();

const DEFAULTS = {
  enabled: true,
  cast: 450,
  chance: 0.5,
  byPersona: { "pvp-regular": 1.3, "skilling-regular": 0.6, "quest-and-diary": 0.7 },
  minCombat: 20,
  tripMinutes: [8, 25],
  walkMinutes: [1, 3],
  restMinutes: [4, 15],
  restAfterDeath: [10, 40],
  sets: { low: [3, 3], medium: [2, 2], high: [1, 1] },
  risk: { high: 0.07, medium: 0.25, caps: { low: 250000, medium: 3000000 } },
  worlds: { max: 5, perWorld: 100, hopAfterMinutes: 4 },
  elite: { count: 8, out: 2, regear: true },
  roamer: { enabled: true, name: "Oda", moveMinutes: [3, 7], tripMinutes: [25, 40] },
  search: { chance: 0.2, perMinute: 0.03, moveMinutes: [2, 4] },
  // In the game (kofi, 28 Nov 19:03): a World 1 trip at `spot` has a place, the PvP brain's Edgeville hotspot for its
  // combat level [id, least, most, x, y], so Progressive's near mode brings it in beside a player (LivePking.PlayerBots.js).
  live: { enabled: true, max: 30, spot: "edgeville", hotspots: [["edge_starters", 3, 56, 3080, 3533], ["edge_low", 57, 82, 3088, 3534],
    ["edge_mid", 83, 101, 3096, 3538], ["edge_med", 102, 116, 3102, 3534], ["edge_mains", 117, 126, 3108, 3540]] },
  prey: { fightBack: 0.25, keep: 3, escape: [[6, 0.8], [11, 0.65], [20, 0.5], [30, 0.4], [99, 0.3]] },
  revenants: { enabled: true, chance: 0.04, minCombat: 80, minutes: [20, 45], bankAt: 600000, supplies: 30000,
    byPersona: { "money-maker": 2, "pvm-regular": 1.5, "collection-logger": 1.5, "pvp-regular": 1.5 } },
  fight: { perMinute: 0.16, crowd: 8, sharpness: 3, flee: 0.12, draw: 0.1 },
  spots: [
    { id: "edgeville", label: "the Edgeville ditch", level: 5, weight: 10, sees: ["wild-low"] },
    { id: "varrock", label: "the Varrock ditch", level: 5, weight: 3, f2p: true, sees: ["wild-low"] },
    { id: "ferox", label: "the Ferox Enclave gates", level: 14, weight: 3, minCombat: 60, sees: ["wild-mid"] },
    { id: "revenants", label: "the Revenant Caves", level: 25, weight: 2, minCombat: 70, deep: true, sees: ["wild-mid"] },
    { id: "chaos-temple", label: "the Chaos Temple", level: 38, weight: 1.5, minCombat: 70, deep: true, sees: ["wild-deep"] },
    { id: "mage-bank", label: "the Mage Arena bank", level: 52, weight: 1.5, minCombat: 90, deep: true, rich: true, sees: ["wild-deep"] },
    // Where a bot with a job in the Wilderness is when its place is none of the named ones (never a PK trip's choice).
    { id: "wild-low", label: "the low Wilderness", level: 8, weight: 0 },
    { id: "wild-mid", label: "the middle Wilderness", level: 20, weight: 0, deep: true },
    { id: "wild-deep", label: "the deep Wilderness", level: 40, weight: 0, deep: true },
    { id: "artio", label: "Artio's cave", level: 21, weight: 0.15, minCombat: 90, deep: true, boss: true },
    { id: "calvarion", label: "Calvar'ion's tomb", level: 21, weight: 0.15, minCombat: 90, deep: true, boss: true },
    { id: "crazy-archaeologist", label: "the Crazy Archaeologist's ruins", level: 23, weight: 0.15, minCombat: 90, deep: true, boss: true },
    { id: "spindel", label: "Spindel's chasm", level: 29, weight: 0.15, minCombat: 90, deep: true, boss: true },
    { id: "chaos-fanatic", label: "the Chaos Fanatic's altar", level: 42, weight: 0.15, minCombat: 90, deep: true, boss: true },
    { id: "scorpia", label: "Scorpia's cave", level: 54, weight: 0.15, minCombat: 90, deep: true, boss: true },
    { id: "venenatis", label: "Venenatis' lair", level: 28, weight: 0.3, minCombat: 90, deep: true, boss: true },
    { id: "vetion", label: "Vet'ion's rest", level: 33, weight: 0.3, minCombat: 90, deep: true, boss: true },
    { id: "callisto", label: "Callisto's den", level: 40, weight: 0.3, minCombat: 90, deep: true, boss: true },
    { id: "kbd-ladder", label: "the King Black Dragon's ladder", level: 42, weight: 0.3, minCombat: 90, deep: true, boss: true, exposure: 0.25 },
    { id: "chaos-elemental", label: "the Chaos Elemental", level: 50, weight: 0.3, minCombat: 90, deep: true, boss: true },
  ],
};

/**
 * PK personalities. The first eight are Luka's (plugins/0-tsps-pk/data/pk.json personas.types); the rest are ways
 * people PK in RuneScape that his cast has no name for. On paper each is a handful of leanings:
 *   aggro   how readily it starts a fight            first   how often it is the one who attacks (and is skulled)
 *   flee    how readily it runs when losing          chase   how well it stops one who runs
 *   tough   how hard it is to finish off             ko      how often its fights end in a kill, either way
 *   risk    how dear a set it brings (0 to 1)        skill   added to its skill
 *   deep    its pull to the deep Wilderness          keen    how often it goes PKing at all
 */
const TYPES = {
  rusher: { label: "Rusher", aggro: 1.45, first: 0.9, flee: 0.08, chase: 0.05, tough: 0.8, ko: 1.35, risk: 0.6 },
  tank: { label: "Tank", aggro: 0.7, first: 0.3, flee: 0.05, chase: 0, tough: 1.6, ko: 0.75, risk: 0.05 },
  rat: { label: "Rat", aggro: 0.6, first: 0.75, flee: 0.5, chase: 0, tough: 1.1, ko: 0.9, risk: 0, bully: true, search: 2 },
  sweat: { label: "Sweat", aggro: 1.2, first: 0.6, flee: 0.06, chase: 0.1, tough: 1.15, ko: 1.1, risk: 0.3, skill: 5, hop: 1.6, search: 0.5 },
  clown: { label: "Clown", aggro: 1, first: 0.5, flee: 0.15, chase: 0, tough: 0.85, ko: 0.9, risk: 0.4, skill: -8 },
  hunter: { label: "Hunter", aggro: 1.6, first: 0.9, flee: 0.05, chase: 0.25, tough: 1, ko: 1.15, risk: 0.5, deep: 3, search: 2 },
  gentleman: { label: "Gentleman", aggro: 0.9, first: 0.5, flee: 0, chase: 0, tough: 1, ko: 1, risk: 0.35, search: 0.2 },
  toxic: { label: "Toxic", aggro: 1.3, first: 0.8, flee: 0.3, chase: 0.1, tough: 0.95, ko: 1, risk: 0.3, search: 1.3 },
  anti: { label: "Anti-PKer", aggro: 0.5, first: 0, flee: 0.05, chase: 0.1, tough: 1.2, ko: 1.05, risk: 0.3, anti: true },
  ragger: { label: "Ragger", aggro: 1.5, first: 0.95, flee: 0.4, chase: 0.15, tough: 1.1, ko: 0.6, risk: -1, search: 1.5 },
  "risk-fighter": { label: "Risk fighter", aggro: 1, first: 0.5, flee: 0, chase: 0, tough: 1, ko: 1.1, risk: 0.95, search: 0.3 },
  "ko-artist": { label: "KO artist", aggro: 1.2, first: 0.7, flee: 0.1, chase: 0.05, tough: 0.8, ko: 1.6, risk: 0.45 },
  "deep-roamer": { label: "Deep Wilderness roamer", aggro: 0.9, first: 0.7, flee: 0.15, chase: 0.2, tough: 1, ko: 1, risk: 0.4, deep: 4, search: 2.5 },
  teamer: { label: "Clan teamer", aggro: 1.2, first: 0.85, flee: 0.2, chase: 0.2, tough: 1, ko: 1.1, risk: 0.3, team: true },
  returner: { label: "Returning veteran", aggro: 0.8, first: 0.5, flee: 0.15, chase: 0, tough: 1, ko: 1, risk: 0.3, skill: -12, keen: 0.7 },
  "streak-chaser": { label: "Streak chaser", aggro: 1.3, first: 0.8, flee: 0.05, chase: 0.1, tough: 1, ko: 1.1, risk: 0.5, streak: true },
  "loot-banker": { label: "Careful banker", aggro: 0.9, first: 0.6, flee: 0.3, chase: 0, tough: 1.1, ko: 1, risk: 0.2, banks: true },
  newbie: { label: "First-timer", aggro: 0.6, first: 0.3, flee: 0.5, chase: 0, tough: 0.8, ko: 0.9, risk: 0.5, skill: -25, keen: 0.6, search: 0.5 },
};
// The standing pair's pool (kofi, 28 Nov 01:20: "just make sure they are 100 skill at all times", "always making the
// right decisions"): whatever its personality is called, in a fight it has no bad habit. It eats and prays on time (hard
// to finish), lands its knockouts, catches the ones who run, leaves when leaving is right, and never starts a fight it
// is likelier to lose.
// Oda, the roamer: all of that and more. The best solo PKer there is.
const ROAMER = { label: "Roamer", aggro: 2.4, first: 0.95, flee: 0.55, chase: 0.5, tough: 2, ko: 1.4, risk: 1, elite: true, roamer: true, edge: 1.4, hop: 4 };
const ELITE = { label: "Elite", aggro: 1.3, first: 0.7, flee: 0.25, chase: 0.25, tough: 1.6, ko: 1.2, risk: 1, elite: true };
// By class: Luka's weights for his eight (they add up to 100), and how many in a hundred take one of the others.
const LUKA_WEIGHTS = {
  pure: { rusher: 26, hunter: 15, toxic: 16, rat: 10, sweat: 12, clown: 7, gentleman: 7, tank: 7 },
  zerker: { rusher: 18, hunter: 13, toxic: 14, rat: 10, sweat: 12, clown: 9, gentleman: 12, tank: 12 },
  main: { rusher: 10, hunter: 12, toxic: 12, rat: 10, sweat: 14, clown: 10, gentleman: 14, tank: 18 },
  hybrid: { rusher: 8, hunter: 16, toxic: 14, rat: 12, sweat: 24, clown: 4, gentleman: 10, tank: 12 },
  f2p: { rusher: 18, hunter: 10, toxic: 14, rat: 12, sweat: 6, clown: 22, gentleman: 10, tank: 8 },
};
const MORE_WEIGHTS = {
  pure: { ragger: 9, "ko-artist": 10, "risk-fighter": 4, anti: 3, teamer: 6, returner: 4, "streak-chaser": 5, "loot-banker": 4, newbie: 6, "deep-roamer": 2 },
  zerker: { ragger: 5, "ko-artist": 7, "risk-fighter": 6, anti: 5, teamer: 7, returner: 6, "streak-chaser": 5, "loot-banker": 5, newbie: 4, "deep-roamer": 4 },
  main: { ragger: 4, "ko-artist": 6, "risk-fighter": 7, anti: 9, teamer: 7, returner: 7, "streak-chaser": 4, "loot-banker": 6, newbie: 4, "deep-roamer": 7 },
  hybrid: { ragger: 2, "ko-artist": 4, "risk-fighter": 10, anti: 8, teamer: 6, returner: 5, "streak-chaser": 6, "loot-banker": 4, newbie: 1, "deep-roamer": 8 },
  f2p: { ragger: 10, "ko-artist": 8, "risk-fighter": 2, anti: 3, teamer: 5, returner: 3, "streak-chaser": 4, "loot-banker": 4, newbie: 14, "deep-roamer": 0 },
};
// The Wilderness bosses of the background's boss list (data/living/bosses.json) and where a bot fighting one is.
const WILD_BOSSES = { callisto: "callisto", artio: "artio", venenatis: "venenatis", spindel: "spindel", vetion: "vetion", calvarion: "calvarion",
  scorpia: "scorpia", chaos_elemental: "chaos-elemental", chaos_fanatic: "chaos-fanatic", crazy_archaeologist: "crazy-archaeologist",
  king_black_dragon: "kbd-ladder" };
// Revenants: [name in Data.Revenants.js, combat level, hitpoints, how common in a trip].
const REVENANT_LIST = [["IMP", 7, 10, 1], ["GOBLIN", 15, 14, 2], ["PYREFIEND", 52, 48, 4], ["HOBGOBLIN", 60, 72, 4], ["CYCLOPS", 82, 110, 5],
  ["HELLHOUND", 90, 80, 5], ["DEMON", 98, 80, 6], ["ORK", 105, 105, 6], ["DARK_BEAST", 120, 140, 5], ["KNIGHT", 126, 143, 5], ["DRAGON", 135, 155, 4]];
const REV_UNIQUES = new Set([22557, 22547, 22552, 22542]); // amulet of avarice, Craw's bow, Thammaron's sceptre, Viggora's chainmace
const FIGHT_SKILLS = new Set(["attack", "strength", "defence", "ranged", "magic", "hitpoints", "slayer"]);
/** The Wilderness level of a tile (0: not in it): the surface, and the dungeons under it. */
function wildLevel(x, y) {
  if (!(x >= 2944 && x <= 3391)) return 0;
  if (y >= 3520 && y <= 3967) return Math.floor((y - 3520) / 8) + 1;
  if (y >= 9920 && y <= 10431) return Math.min(56, Math.floor((y - 9920) / 8) + 1);
  return 0;
}
const CLASS_SKILL = { pure: [58, 24], zerker: [54, 24], main: [50, 26], hybrid: [75, 15], f2p: [36, 24] };
const MANNERS = { quiet: 25, friendly: 34, competitive: 21, playful: 13, banter: 7 };

function hash(text) {
  let value = 2166136261;
  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}
/** A random source that always gives the same numbers for the same text (a bot's name and what is being drawn). */
function seeded(text) {
  let state = hash(text) || 1;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const pairOf = (value, fallback) => (Array.isArray(value) && value.length === 2 && value.every((each) => Number.isFinite(Number(each)))
  ? [Math.min(Number(value[0]), Number(value[1])), Math.max(Number(value[0]), Number(value[1]))] : fallback);
const between = ([low, high], random = Math.random) => low + random() * (high - low);
function weighted(entries, random = Math.random) {
  const total = entries.reduce((sum, [, weight]) => sum + Math.max(0, Number(weight) || 0), 0);
  if (!(total > 0)) return entries[0]?.[0] ?? null;
  let at = random() * total;
  for (const [item, weight] of entries) if ((at -= Math.max(0, Number(weight) || 0)) < 0) return item;
  return entries[entries.length - 1][0];
}
const gp = (value) => (value >= 1e9 ? `${(value / 1e9).toFixed(2)}b` : value >= 1e6 ? `${(value / 1e6).toFixed(1)}m`
  : value >= 1000 ? `${Math.round(value / 1000)}k` : `${Math.round(value)}`);
const tierName = (skill) => (skill >= 80 ? "elite" : skill >= 55 ? "veteran" : skill >= 25 ? "standard" : "novice");

function createPaperPking({ hub, config, log, isIron, isLive, inBackground, allProfiles, nameOf, push, addItem, addXp, itemId, priceOf,
  levelOf, xpOf, combatLevelOf, retotal, endJob, nameFree = null, skillNames = null, nameOfItem = null, builds = null, coinsId = 995, root = ROOT }) {
  let made = { from: undefined, set: null };
  function settings() {
    const raw = config?.living?.pk ?? null;
    if (made.set && made.from === raw) return made.set;
    const merged = { ...DEFAULTS, ...(raw ?? {}) };
    for (const each of ["sets", "risk", "worlds", "elite", "roamer", "search", "prey", "revenants", "fight", "live"]) merged[each] = { ...DEFAULTS[each], ...(raw?.[each] ?? {}) };
    merged.risk.caps = { ...DEFAULTS.risk.caps, ...(raw?.risk?.caps ?? {}) };
    merged.worlds.max = clamp(Math.floor(Number(merged.worlds.max) || 5), 1, 5); // kofi: "have up to 5 worlds at a time"
    merged.worlds.perWorld = Math.max(2, Math.floor(Number(merged.worlds.perWorld) || 100));
    if (!Array.isArray(merged.spots) || !merged.spots.length) merged.spots = DEFAULTS.spots;
    made = { from: raw, set: merged };
    return merged;
  }
  const key = (profile) => String(profile?.name ?? "").toLowerCase();
  const leaningsOf = (pk) => (pk?.roamer ? ROAMER : pk?.elite ? ELITE : TYPES[pk?.type] ?? TYPES.gentleman);
  const coinsOf = (profile) => Number(profile?.lw?.items?.[coinsId]) || 0;
  const tierOf = (worth) => {
    const caps = settings().risk.caps;
    return worth <= Number(caps.low) ? "low" : worth <= Number(caps.medium) ? "medium" : "high";
  };

  // --- The sets: every PvP archetype, and which of them the cast is born as ---
  let loaded = null;
  function data() {
    if (loaded) return loaded;
    const read = (file) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
      } catch {
        return null;
      }
    };
    const file = read("data/definitions/pvp-bot-loadouts.json") ?? {};
    const cast = read("plugins/0-tsps-pk/data/pk.json") ?? {};
    const hybrids = new Set();
    for (const loadout of file.loadouts ?? []) {
      if ((loadout.tags ?? []).some((tag) => tag === "hybrid" || tag === "nh")) for (const id of loadout.archetypes ?? []) hybrids.add(id);
    }
    const archetypes = new Map();
    for (const entry of file.archetypes ?? []) {
      if (!entry?.id || !Array.isArray(entry.stats) || entry.stats.length < 7) continue;
      const defence = Number(entry.stats[1]) || 1;
      // Luka's classes (population/pk.js classOf).
      const cls = /^f2p_/.test(entry.id) ? "f2p" : defence <= 1 ? "pure" : defence < 60 ? "zerker" : hybrids.has(entry.id) ? "hybrid" : "main";
      archetypes.set(entry.id, { ...entry, cls, starter: /^starter_/.test(entry.id), highRisk: /^highrisk_/.test(entry.id),
        label: entry.id.replace(/_/g, " "), power: entry.stats.reduce((sum, value) => sum + (Number(value) || 0), 0) });
    }
    // The cast: Luka's builds by his weights, and every other archetype but the starters (they are for low bots) and
    // the high-risk three (the standing pair's), so no set is left out (kofi: "add all pk sets to the pking").
    const weights = new Map((cast.builds ?? []).filter((entry) => archetypes.has(entry?.archetype)).map((entry) => [entry.archetype, Number(entry.weight) || 0]));
    for (const arch of archetypes.values()) if (!weights.has(arch.id) && !arch.starter && !arch.highRisk) weights.set(arch.id, 0.6);
    loaded = { archetypes, pools: file.pools ?? {}, castBuilds: [...weights].filter(([, weight]) => weight > 0), highRisk: [...archetypes.values()].filter((arch) => arch.highRisk),
      classes: cast.personas?.classes ?? {}, manners: cast.personas?.mannerWeights ?? MANNERS };
    const byClass = {};
    for (const arch of archetypes.values()) byClass[arch.cls] = (byClass[arch.cls] ?? 0) + 1;
    log("living_pk_ready", { archetypes: archetypes.size, castBuilds: loaded.castBuilds.length, highRisk: loaded.highRisk.length, byClass, types: Object.keys(TYPES).length });
    return loaded;
  }

  const unknown = new Set();
  const idOf = (name) => {
    const id = itemId(name);
    if (id === null && !unknown.has(name)) {
      unknown.add(name);
      log("living_pk_unknown_item", { item: name });
    }
    return id;
  };
  const kits = new Map();
  /**
   * This bot's own version of a set, every choice in the archetype settled by its name: worn [slot, id, amount], bag
   * [id, amount], gear (what it must own, and loses or keeps on a death), extras (pieces with no price: earned, never
   * lost), supplies for one trip, the gear's worth and the supplies' cost.
   */
  function kitOf(name, arch) {
    const cacheKey = `${String(name).toLowerCase()}|${arch.id}`;
    let kit = kits.get(cacheKey);
    if (kit) return kit;
    const random = seeded(`kit:${cacheKey}`);
    const one = (value) => {
      if (value == null) return null;
      // "@name" is one of the file's item pools.
      if (typeof value === "string") return value.startsWith("@") ? one(data().pools[value.slice(1)] ?? null) : [value, 1];
      if (Array.isArray(value)) return value.length ? one(value[Math.floor(random() * value.length)]) : null;
      if (typeof value === "object") {
        const item = value.item ?? value.magicStaff;
        return typeof item === "string" ? [item, Math.max(1, Math.floor(Number(value.amount ?? value.repeat ?? 1)) || 1)] : null;
      }
      return null;
    };
    const worn = [];
    const bag = new Map();
    const gear = new Map();
    const extras = new Map();
    const supplies = new Map();
    const add = (map, id, amount) => map.set(id, (map.get(id) ?? 0) + amount);
    const sort = (itemName, id, amount, used) => {
      if (used) add(supplies, id, amount);
      else if (priceOf(id) > 0) add(gear, id, amount);
      else add(extras, id, amount);
    };
    for (const [slot, value] of Object.entries(arch.equipment ?? {})) {
      const picked = one(value);
      const id = picked ? idOf(picked[0]) : null;
      if (id === null || !SLOTS[slot]) continue;
      worn.push([SLOTS[slot], id, picked[1]]);
      sort(picked[0], id, picked[1], slot === "ammo" || SUPPLY.test(picked[0]));
    }
    let slots = 0;
    for (const entry of arch.inventory ?? []) {
      const picked = one(entry);
      const id = picked ? idOf(picked[0]) : null;
      if (id === null) continue;
      const plain = entry !== null && typeof entry === "object" && !Array.isArray(entry);
      const stack = plain && entry.amount != null;
      add(bag, id, picked[1]);
      slots += stack ? 1 : picked[1];
      sort(picked[0], id, picked[1], stack || (plain && entry.repeat != null) || SUPPLY.test(picked[0]));
    }
    const fill = typeof arch.fill === "string" ? idOf(arch.fill) : null;
    if (fill !== null && slots < 28) {
      add(bag, fill, 28 - slots);
      add(supplies, fill, 28 - slots);
    }
    const value = (map) => [...map].reduce((sum, [id, amount]) => sum + priceOf(id) * amount, 0);
    kit = { arch: arch.id, worn, bag: [...bag], gear: [...gear], extras: [...extras], supplies: [...supplies], worth: value(gear), cost: value(supplies) };
    kits.set(cacheKey, kit);
    return kit;
  }

  // --- Who is a PKer, and what it is as one ---
  const eligible = (profile) => !!profile && !profile.special && !profile.test && !profile.team && !isIron(profile);
  function isPker(profile) {
    if (!eligible(profile)) return false;
    if (profile.pk?.cast) return true;
    if (builds?.peaceful?.(profile)) return false;
    return !!builds?.buildOf?.(profile)?.pk || profile.persona === "pvp-regular";
  }
  const levelsOf = (profile) => SKILLS.map((name) => levelOf(profile, name));
  // Hitpoints is no requirement: nothing in a set needs it.
  const fits = (levels, arch) => [0, 1, 2, 4, 5, 6].every((index) => levels[index] >= (Number(arch.stats[index]) || 1));
  /** The archetypes a PKer of this class can wear at these levels: its own class's, and until it reaches one, the starters. */
  function wearable(cls, levels, elite = false) {
    const all = [...data().archetypes.values()].filter((arch) => fits(levels, arch) && (!arch.highRisk || elite));
    const own = all.filter((arch) => !arch.starter && (arch.cls === cls || (cls === "main" && arch.cls === "hybrid") || (cls === "hybrid" && arch.cls === "main")));
    return own.length ? own : all.filter((arch) => arch.starter);
  }

  /** Its sets, given once (kofi: "give them a load of gear sets in their bank"): by worth, so many kinds and copies of each. */
  function giveSets(profile, pk) {
    if (pk.given) return;
    const set = settings();
    const random = seeded(`sets:${key(profile)}`);
    const choices = wearable(pk.cls, levelsOf(profile), pk.elite === true)
      .map((arch) => ({ arch, kit: kitOf(profile.name, arch), score: arch.power + random() * 60 }))
      .sort((a, b) => b.score - a.score);
    if (!choices.length) return; // too low for even a starter set yet: asked again at its next pick
    const names = [];
    let worth = 0;
    let cost = 0;
    const give = (choice, copies) => {
      for (const [id, amount] of choice.kit.gear) addItem(profile.lw, id, amount * copies);
      // Pieces nobody can buy (a fire cape, a defender): a cast PKer has earned them, any other bot wears its own.
      if (pk.cast) for (const [id, amount] of choice.kit.extras) if (!(Number(profile.lw.items[id]) > 0)) addItem(profile.lw, id, amount);
      pk.sets[choice.arch.id] = (pk.sets[choice.arch.id] ?? 0) + copies;
      names.push(`${copies} x ${choice.arch.label}`);
      worth += choice.kit.worth * copies;
      cost = Math.max(cost, choice.kit.cost);
    };
    const home = pk.archetype ? choices.find((choice) => choice.arch.id === pk.archetype) : null;
    if (home) give(home, pk.elite ? 2 : 1);
    for (const tier of ["low", "medium", "high"]) {
      const [kinds, copies] = pairOf(set.sets[tier], DEFAULTS.sets[tier]);
      const pool = choices.filter((choice) => choice !== home && !choice.arch.highRisk && tierOf(choice.kit.worth) === tier);
      for (const choice of pool.slice(0, Math.max(0, Math.floor(kinds)))) give(choice, Math.max(1, Math.floor(copies)));
    }
    if (!names.length) return;
    pk.given = true;
    // A cast PKer starts with coins for its first trips' food and potions (a new account has next to none).
    if (pk.cast) addItem(profile.lw, coinsId, Math.round(Math.max(200000, cost * 15) * (pk.elite ? 20 : 1)));
    hub.addLog?.(profile, `PK sets in its bank: ${names.join(", ")} (worth ${gp(worth)})`);
    log("living_pk_sets", { bot: profile.name, cls: pk.cls, type: pk.type, skill: pk.skill, sets: names, worth });
  }

  /** profile.pk, made once from its name; null when it is not a PKer (or has no background bank yet). */
  function identity(profile) {
    const pk = profile?.pk;
    if (pk?.v === 1 && pk.type) return pk;
    // (Not one whose bank is not known yet, "light": what it was given would be gone when its save is read.)
    if (settings().enabled === false || !isPker(profile) || !profile.lw?.items || !profile.lw.gain || profile.lw.light) return null;
    const random = seeded(`pk:${key(profile)}`);
    const cast = pk?.cast === true;
    const cls = cast ? data().archetypes.get(pk.archetype)?.cls ?? "main" : data().archetypes.get(builds?.buildOf?.(profile)?.pk)?.cls ?? "main";
    const weights = { ...(data().classes[cls]?.weights ?? LUKA_WEIGHTS[cls] ?? LUKA_WEIGHTS.main), ...(MORE_WEIGHTS[cls] ?? {}) };
    const type = pk?.roamer ? "hunter" : pk?.elite ? weighted([["sweat", 3], ["hunter", 2], ["risk-fighter", 3], ["ko-artist", 2]], random)
      : weighted(Object.entries(weights).filter(([id]) => TYPES[id]), random);
    const [mean, spread] = pairOfSkill(data().classes[cls]?.skill, CLASS_SKILL[cls] ?? CLASS_SKILL.main);
    const bell = Math.sqrt(-2 * Math.log(1 - random() * 0.999999)) * Math.cos(2 * Math.PI * random());
    const skill = pk?.elite ? 100 : Math.round(clamp(mean + spread * bell + Number(TYPES[type]?.skill ?? 0), 1, 99));
    profile.pk = { ...(pk ?? {}), v: 1, cls, type, manners: weighted(Object.entries(data().manners), random), skill,
      home: cls === "f2p" ? "varrock-east" : "edgeville", sets: pk?.sets ?? {},
      rec: pk?.rec ?? { kills: 0, deaths: 0, won: 0, lost: 0, streak: 0, best: 0, trips: 0 } };
    giveSets(profile, profile.pk);
    return profile.pk;
  }
  // Luka writes a class's skill as [mean, spread]: not a low-high pair, so the order is kept.
  function pairOfSkill(value, fallback) {
    return Array.isArray(value) && value.length === 2 && value.every((each) => Number.isFinite(Number(each))) ? [Number(value[0]), Number(value[1])] : fallback;
  }

  // --- The cast: new accounts born as PKers ---
  let castCount = null;
  let eliteCount = null;
  function countCast() {
    if (castCount !== null) return;
    castCount = 0;
    eliteCount = 0;
    for (const profile of allProfiles()) {
      if (profile?.pk?.cast) castCount++;
      if (profile?.pk?.elite && !profile.pk.roamer) eliteCount++;
    }
  }
  /**
   * A new account (World.Living.js born): while the cast is short it is born a PKer, at the combat levels of one of the
   * archetypes, with those levels as its own caps (Builds.Living.js reads profile.pk.caps: a cast pure stays a pure).
   * The first living.pk.elite.count of them are the standing pair's pool: maxed, skill 100, a high-risk set.
   */
  // The PKers and the standing pair's pool, read from the roster once a minute (never the whole roster every 15 seconds).
  let known = { at: -Infinity, pkers: [], pool: [] };
  function knownPkers(nowMs) {
    if (nowMs >= known.at && nowMs - known.at < MINUTE) return known;
    const pkers = allProfiles().filter((profile) => profile?.pk?.type);
    known = { at: nowMs, pkers, pool: pkers.filter((profile) => profile.pk.elite === true && !profile.pk.roamer) };
    return known;
  }
  let roamer; // Oda's profile once he exists (undefined: not looked for yet)
  function roamerOf() {
    if (roamer === undefined) roamer = allProfiles().find((profile) => profile?.pk?.roamer === true) ?? null;
    return roamer;
  }
  /**
   * Before a new account is set up (World.Living.js born, first thing): while there is no Oda yet, this one is him, by
   * name too when the name is free (the account has no save yet, so nothing else knows its name).
   */
  function naming(profile) {
    const set = settings();
    if (set.enabled === false || set.roamer.enabled === false || !eligible(profile) || profile.pk || roamerOf()) return false;
    const name = String(set.roamer.name ?? "Oda").trim();
    if (name && profile.name !== name) {
      if (nameFree?.(name) === true) profile.name = name;
      else log("living_pk_roamer_name_taken", { wanted: name, kept: profile.name });
    }
    profile.pk = { cast: true, roamer: true, elite: true };
    roamer = profile;
    return true;
  }
  function born(profile) {
    const set = settings();
    if (set.enabled === false || !eligible(profile) || !profile.lw) return false;
    if (profile.pk?.roamer && !profile.pk.archetype) return bornRoamer(profile);
    if (profile.pk) return false;
    countCast();
    if (castCount >= Math.max(0, Math.floor(Number(set.cast) || 0))) return false;
    const random = seeded(`cast:${key(profile)}`);
    const elite = eliteCount < Math.max(0, Math.floor(Number(set.elite.count) || 0)) && data().highRisk.length > 0;
    const arch = elite ? data().highRisk[eliteCount % data().highRisk.length] : data().archetypes.get(weighted(data().castBuilds, random));
    if (!arch) return false;
    const stats = arch.stats.map((value) => clamp(Math.floor(Number(value) || 1), 1, 99));
    // Its own caps: Defence for every pure and zerker, and Attack and Prayer where the build holds them down.
    const caps = {};
    if (stats[1] < 70) caps.defence = stats[1];
    if (stats[1] < 60 && stats[5] < 70) caps.prayer = stats[5];
    if (stats[1] <= 1 && stats[0] < 75) caps.attack = stats[0];
    if (builds) profile.build = "main";
    profile.pk = { cast: true, archetype: arch.id, caps, ...(elite ? { elite: true } : {}) };
    SKILLS.forEach((name, index) => {
      const level = name === "hitpoints" ? Math.max(10, stats[index]) : stats[index];
      const short = LEVEL_XP[level] - xpOf(profile, name);
      if (short > 0) addXp(profile, name, short);
    });
    retotal?.(profile);
    castCount++;
    if (elite) eliteCount++;
    const pk = identity(profile);
    if (elite) known.at = -Infinity; // the pool has one more
    hub.addLog?.(profile, `Born a PKer: ${arch.label} (${pk?.cls ?? arch.cls}, ${TYPES[pk?.type]?.label ?? "PKer"}, ${tierName(pk?.skill ?? 50)} skill)`);
    log("living_pk_cast", { bot: profile.name, archetype: arch.id, cls: pk?.cls ?? arch.cls, type: pk?.type ?? null, skill: pk?.skill ?? null, elite, cast: castCount });
    return true;
  }

  /** Oda: maxed in every skill, every high-risk set twice over, and coins to keep him fed. */
  function bornRoamer(profile) {
    const sets = data().highRisk;
    if (!sets.length) return false;
    countCast();
    if (builds) profile.build = "main";
    profile.pk = { cast: true, roamer: true, elite: true, archetype: sets[0].id, caps: {} };
    for (const name of skillNames?.() ?? SKILLS) {
      const short = LEVEL_XP[99] - xpOf(profile, name);
      if (short > 0) addXp(profile, name, short);
    }
    retotal?.(profile);
    castCount++;
    const pk = identity(profile);
    if (!pk) return false;
    for (const arch of sets) {
      const kit = kitOf(profile.name, arch);
      const have = Number(pk.sets[arch.id]) || 0;
      for (const [id, amount] of kit.gear) {
        const need = amount * 2 - (Number(profile.lw.items[id]) || 0);
        if (need > 0) addItem(profile.lw, id, need);
      }
      for (const [id, amount] of kit.extras) if (!(Number(profile.lw.items[id]) > 0)) addItem(profile.lw, id, amount);
      pk.sets[arch.id] = Math.max(have, 2);
    }
    pk.given = true;
    hub.addLog?.(profile, "Born the roamer: maxed, in max gear, the best solo PKer there is");
    log("living_pk_roamer", { bot: profile.name, sets: sets.map((arch) => arch.id), combat: combatLevelOf(profile) });
    return true;
  }

  // --- Its sets: what it owns, what the seller must leave, buying another ---
  function ownedKits(profile, pk) {
    const levels = levelsOf(profile);
    const items = profile.lw.items;
    const list = [];
    for (const [id, copies] of Object.entries(pk.sets ?? {})) {
      if (!(copies > 0)) continue;
      const arch = data().archetypes.get(id);
      if (!arch || !fits(levels, arch)) continue;
      const kit = kitOf(profile.name, arch);
      // (A piece gone some other way: the set is no longer whole.)
      if (!kit.gear.every(([item, amount]) => (Number(items[item]) || 0) >= amount)) {
        pk.sets[id] = 0;
        continue;
      }
      list.push({ arch, kit, tier: tierOf(kit.worth) });
    }
    return list;
  }
  /** What the background seller leaves alone (World.Living.js sellSpare): every piece of every set it has. */
  function keepOf(profile) {
    const pk = profile?.pk;
    if (!pk?.sets) return null;
    const keep = new Map();
    for (const [id, copies] of Object.entries(pk.sets)) {
      const arch = copies > 0 ? data().archetypes.get(id) : null;
      if (!arch) continue;
      for (const [item, amount] of kitOf(profile.name, arch).gear) keep.set(item, (keep.get(item) ?? 0) + amount * copies);
    }
    return keep;
  }
  /**
   * One more set it can wear, paid for in coins at guide prices (pieces it already has are not bought twice): the
   * cheapest when it has none to go out in, else a dearer one than its best when it can pay for it twice over.
   */
  function buySet(profile, pk, upgrade) {
    const lw = profile.lw;
    const coins = coinsOf(profile);
    const best = upgrade ? ownedKits(profile, pk).reduce((most, each) => Math.max(most, each.kit.worth), 0) : 0;
    const choices = wearable(pk.cls, levelsOf(profile), pk.elite === true).map((arch) => {
      const kit = kitOf(profile.name, arch);
      const have = Number(pk.sets[arch.id]) || 0;
      const missing = kit.gear.reduce((sum, [id, amount]) => sum + Math.max(0, amount * (have + 1) - (Number(lw.items[id]) || 0)) * priceOf(id), 0);
      return { arch, kit, have, missing };
    }).filter((choice) => (upgrade ? choice.have === 0 && choice.kit.worth > best && choice.missing * 2 <= coins : choice.missing <= coins));
    if (!choices.length) return null;
    choices.sort((a, b) => (upgrade ? b.kit.worth - a.kit.worth : a.missing - b.missing));
    const choice = choices[0];
    for (const [id, amount] of choice.kit.gear) {
      const need = amount * (choice.have + 1) - (Number(lw.items[id]) || 0);
      if (need > 0) addItem(lw, id, need);
    }
    if (choice.missing > 0) addItem(lw, coinsId, -Math.round(choice.missing));
    pk.sets[choice.arch.id] = choice.have + 1;
    hub.addLog?.(profile, `Bought a PK set: ${choice.arch.label} (${gp(choice.missing)} at the Grand Exchange; Living World)`);
    log("living_pk_bought", { bot: profile.name, set: choice.arch.id, paid: Math.round(choice.missing), worth: choice.kit.worth, upgrade: upgrade === true });
    return choice;
  }

  // --- Worlds: only for bots in the Wilderness (kofi, 28 Nov 00:53) ---
  const wild = new Map(); // lower-case name -> { profile, doing, world, spot, since, busyUntil, alone, skulled }
  let rebuilt = false;
  function rebuild() {
    if (rebuilt) return;
    rebuilt = true;
    for (const profile of allProfiles()) {
      const at = profile?.lw?.wild;
      if (!at) continue;
      const doing = profile.lw.doing;
      if (doing?.kind === "pk" && !doing.over && Number.isInteger(at.world)) {
        wild.set(key(profile), { profile, doing, world: at.world, spot: doing.key, since: Number(at.since) || Date.now(), busyUntil: 0, alone: 0, skulled: doing.skulled === true });
      } else delete profile.lw.wild;
    }
  }
  const spotOf = (id) => settings().spots.find((spot) => spot.id === id) ?? settings().spots[0];
  function worldCounts() {
    const counts = new Map();
    for (const entry of wild.values()) counts.set(entry.world, (counts.get(entry.world) ?? 0) + 1);
    return counts;
  }
  /** PKers this one could fight now: same world, same spot, within the spot's Wilderness level, not in a fight. */
  function foesFor(profile, world, spot, combat, nowMs) {
    const name = key(profile);
    const list = [];
    for (const [other, entry] of wild) {
      if (other === name || entry.prey || entry.world !== world || entry.spot !== spot.id || entry.busyUntil > nowMs || entry.doing.over) continue;
      if (Math.abs(combatLevelOf(entry.profile) - combat) > Number(spot.level)) continue;
      list.push(entry);
    }
    return list;
  }
  /**
   * Into the Wilderness: the world it joins. World 1 first, then world 2, and so on: a world only takes bots when the
   * ones before it are full (kofi: "any more than 100 in the wilderness being in different worlds", "the player and
   * viewable bots always being in world one"). All of them full: the emptiest.
   */
  function worldFor() {
    const set = settings();
    const counts = worldCounts();
    let emptiest = 1;
    for (let world = 1; world <= set.worlds.max; world++) {
      if ((counts.get(world) ?? 0) < set.worlds.perWorld) return world;
      if ((counts.get(world) ?? 0) < (counts.get(emptiest) ?? 0)) emptiest = world;
    }
    return emptiest;
  }
  function enter(profile, doing, nowMs) {
    rebuild();
    const spot = spotOf(doing.key);
    const world = doing.forceWorld ?? worldFor();
    profile.lw.wild = { world, since: nowMs };
    doing.world = world;
    doing.label = `PKing at ${spot.label} (World ${world})`;
    const entry = { profile, doing, world, spot: spot.id, since: nowMs, busyUntil: 0, alone: 0, skulled: doing.skulled === true };
    wild.set(key(profile), entry);
    return entry;
  }
  function leave(profile) {
    wild.delete(key(profile));
    if (profile?.lw?.wild) delete profile.lw.wild;
  }

  // --- Every bot in: the others in the Wilderness (kofi, 28 Nov 01:38) ---
  const hardcore = (profile) => /hardcore/.test(String(profile?.mode ?? ""));
  /**
   * Where in the Wilderness this bot's job is, or null: { id (a spot), level }. A PK trip is not asked (it has its own
   * entry), nor a quest, diary or minigame (their jobs end in a reward, and are left to finish in peace).
   */
  function preySpotOf(profile) {
    const doing = profile?.lw?.doing;
    if (!doing || doing.pkOut || !["work", "slayer", "boss", "wild", "chore"].includes(doing.kind)) return null;
    const named = doing.kind === "wild" ? doing.key : doing.kind === "boss" ? WILD_BOSSES[doing.key] : null;
    if (named) {
      const spot = spotOf(named);
      return { id: spot.id, level: Number(spot.level) || 20 };
    }
    if (doing.kind === "boss") return null;
    const at = doing.at;
    const level = Array.isArray(at) && at.length >= 2 ? wildLevel(Number(at[0]), Number(at[1])) : 0;
    return level > 0 ? { id: level <= 10 ? "wild-low" : level <= 30 ? "wild-mid" : "wild-deep", level } : null;
  }
  function enterPrey(profile, spot, nowMs) {
    const world = worldFor();
    profile.lw.wild = { world, since: nowMs, prey: true };
    // (What it has as it comes in: on a death, what its job has brought in since is what it was carrying.)
    // (Nobody is on it the moment it arrives: the first few minutes are its own.)
    const entry = { profile, doing: profile.lw.doing, world, spot: spot.id, level: spot.level, prey: true, since: nowMs, busyUntil: nowMs + 3 * MINUTE, alone: 0,
      skulled: false, items0: { ...profile.lw.items } };
    wild.set(key(profile), entry);
    return entry;
  }
  /**
   * The bots a PKer here may attack: others of its world at its spot, or on the stretch of Wilderness its spot looks
   * onto, whose combat level is within their own Wilderness level of the PKer's.
   */
  function preyFor(profile, world, spot, combat, nowMs) {
    const sees = spot.sees ?? [];
    const list = [];
    for (const entry of wild.values()) {
      if (!entry.prey || entry.world !== world || entry.busyUntil > nowMs) continue;
      if (entry.spot !== spot.id && !(sees.includes(entry.spot) && entry.level <= Number(spot.level) + 6)) continue;
      if (entry.profile.lw?.doing !== entry.doing || entry.doing.pkOut) continue;
      if (Math.abs(combatLevelOf(entry.profile) - combat) > entry.level) continue;
      // (Someone fighting the King Black Dragon is only in the Wilderness on the way to the ladder.)
      if (Math.random() >= Number(spotOf(entry.spot).exposure ?? 1)) continue;
      list.push(entry);
    }
    return list;
  }
  /** Its job is a fight, so it has the gear and the food to stand its ground. */
  function isFighter(profile) {
    const doing = profile?.lw?.doing;
    if (!doing || builds?.peaceful?.(profile)) return false;
    return doing.kind === "boss" || doing.kind === "slayer" || doing.kind === "wild" || (doing.kind === "work" && FIGHT_SKILLS.has(String(doing.trains ?? "")));
  }
  const carry = (doing, id, amount) => {
    const bag = new Map(doing.loot ?? []);
    bag.set(id, (bag.get(id) ?? 0) + amount);
    doing.loot = [...bag];
    doing.lootValue = Math.round((Number(doing.lootValue) || 0) + priceOf(id) * amount);
  };
  /**
   * A bot that is not on a PK trip is out of the Wilderness (it got away, or died and came back): it is not attacked
   * again on this job. A revenant trip ends there; any other job carries on (it is another file's to end).
   */
  function sendHome(entry, minutes) {
    entry.doing.pkOut = true;
    if (entry.doing.kind === "wild") entry.doing.left = Math.min(Number(entry.doing.left) || 0, minutes);
    wild.delete(key(entry.profile));
    if (entry.profile.lw?.wild) delete entry.profile.lw.wild;
  }
  const whereOf = (entry, spot) => (entry.spot === spot.id || !/^wild-/.test(entry.spot) ? spotOf(entry.spot).label : `the Wilderness (level ${entry.level})`);

  /** The bot it attacked fought back and won: the PKer dies skulled, and what it loses goes to that bot. */
  function killedByPrey(me, prey, spot, nowMs) {
    const dead = me.profile;
    const victor = prey.profile;
    const arch = data().archetypes.get(me.doing.set);
    const units = [];
    for (const [id, amount] of (arch ? kitOf(dead.name, arch).gear : [])) for (let n = 0; n < amount; n++) units.push(id);
    units.sort((a, b) => priceOf(b) - priceOf(a));
    const taken = new Map();
    let value = 0;
    for (const id of units.slice(levelOf(dead, "prayer") >= 25 ? 1 : 0)) {
      if (!((Number(dead.lw.items[id]) || 0) > 0)) continue;
      addItem(dead.lw, id, -1);
      taken.set(id, (taken.get(id) ?? 0) + 1);
      value += priceOf(id);
    }
    if (taken.size && dead.pk.sets[me.doing.set] > 0) dead.pk.sets[me.doing.set] -= 1;
    for (const [id, amount] of me.doing.loot ?? []) {
      taken.set(id, (taken.get(id) ?? 0) + amount);
      value += priceOf(id) * amount;
    }
    me.doing.loot = [];
    me.doing.lootValue = 0;
    // Its winnings: into its loot bag when it is killing revenants (it still has to bank them), else to its bank.
    // (An ironman takes nothing from a player it kills, as in the game: the PKer has lost it all the same.)
    const takes = !isIron(victor);
    for (const [id, amount] of taken) {
      if (!takes) break;
      if (prey.doing.kind === "wild") carry(prey.doing, id, amount);
      else addItem(victor.lw, id, amount);
    }
    const made = takes ? Math.round(value) : 0;
    dead.pk.rec.deaths++;
    dead.pk.rec.streak = 0;
    dead.pk.rec.lost = Math.round((Number(dead.pk.rec.lost) || 0) + value);
    if (victor.pk?.rec) {
      victor.pk.rec.kills++;
      victor.pk.rec.won = Math.round((Number(victor.pk.rec.won) || 0) + made);
    }
    const where = whereOf(prey, spot);
    events.push([nowMs, "kill", made]);
    recent.push([nowMs, nameOf(victor), nameOf(dead), where, me.world, made]);
    if (recent.length > 40) recent.splice(0, recent.length - 40);
    try {
      hub.api?.emitCustomEvent?.("bots:journal-pk", { killer: victor.name, victim: dead.name, combat: combatLevelOf(dead), loot: takes ? [...taken] : [], value: Math.round(value), made });
    } catch { /* the Lookup's PvP page misses this one */ }
    hub.addLog?.(victor, `Fought back and killed the PKer ${nameOf(dead)} at ${where}${made > 0 ? `: ${gp(made)} of loot` : ""} (World ${me.world}; Living World)`);
    hub.addLog?.(dead, `Attacked ${nameOf(victor)} at ${where}, who fought back and killed it${value > 0 ? `: lost ${gp(value)}` : ""} (World ${me.world}; Living World)`);
    if (made >= 1000000) push?.("pk", nameOf(victor), `Fought back and killed the PKer ${nameOf(dead)} at ${where} (World ${me.world}), ${gp(made)} of loot`);
    log("living_pk_kill", { killer: victor.name, victim: dead.name, spot: prey.spot, world: me.world, loot: Math.round(value), foughtBack: true, job: prey.doing.kind,
      victimSkill: dead.pk.skill });
    me.doing.died = { by: nameOf(victor), lost: Math.round(value) };
    endTrip(me, 0.5);
    dead.lw.pkAt = nowMs + between(pairOf(settings().restAfterDeath, DEFAULTS.restAfterDeath)) * MINUTE;
  }

  /** A bot dies to a PKer: it loses what it was carrying but its dearest three items (four with Protect Item). */
  function killPrey(me, prey, spot, nowMs) {
    const victim = prey.profile;
    const doing = prey.doing;
    // What it was carrying: a revenant killer's loot bag; anyone else, what its job has brought in since it came in.
    const carried = [];
    if (doing.kind === "wild") for (const [id, amount] of doing.loot ?? []) carried.push([id, amount]);
    else {
      for (const [text, amount] of Object.entries(victim.lw.items)) {
        const id = Number(text);
        const more = Math.floor((Number(amount) || 0) - (Number(prey.items0?.[text]) || 0));
        if (more > 0 && id !== coinsId && priceOf(id) > 0) carried.push([id, more]);
      }
    }
    carried.sort((a, b) => priceOf(b[0]) - priceOf(a[0]));
    let keeps = Math.max(0, Math.floor(Number(settings().prey.keep) || 3)) + (levelOf(victim, "prayer") >= 25 ? 1 : 0);
    const taken = [];
    const kept = [];
    let value = 0;
    for (const [id, amount] of carried) {
      const stays = Math.min(amount, keeps);
      keeps -= stays;
      if (stays > 0) kept.push([id, stays]);
      let lost = amount - stays;
      if (doing.kind !== "wild") {
        lost = Math.min(lost, Number(victim.lw.items[id]) || 0);
        if (lost > 0) addItem(victim.lw, id, -lost);
      }
      if (lost <= 0) continue;
      taken.push([id, lost]);
      value += priceOf(id) * lost;
    }
    if (doing.kind === "wild") {
      doing.loot = kept;
      doing.lootValue = Math.round(kept.reduce((sum, [id, amount]) => sum + priceOf(id) * amount, 0));
    }
    for (const [id, amount] of taken) carry(me.doing, id, amount);
    me.doing.kills++;
    const won = me.profile.pk.rec;
    won.kills++;
    won.streak = (Number(won.streak) || 0) + 1;
    won.best = Math.max(Number(won.best) || 0, won.streak);
    won.won = Math.round((Number(won.won) || 0) + value);
    const where = whereOf(prey, spot);
    events.push([nowMs, "kill", Math.round(value)]);
    recent.push([nowMs, nameOf(me.profile), nameOf(victim), where, me.world, Math.round(value)]);
    if (recent.length > 40) recent.splice(0, recent.length - 40);
    try {
      hub.api?.emitCustomEvent?.("bots:journal-pk", { killer: me.profile.name, victim: victim.name, combat: combatLevelOf(victim), loot: taken, value: Math.round(value) });
    } catch { /* the Lookup's PvP page misses this one */ }
    hub.addLog?.(me.profile, `Killed ${nameOf(victim)} at ${where}${value > 0 ? `: ${gp(value)} of loot` : ""} (World ${me.world}; Living World)`);
    hub.addLog?.(victim, `Killed by the PKer ${nameOf(me.profile)} at ${where}${value > 0 ? `: lost ${gp(value)}` : " and lost nothing"} (World ${me.world}; Living World)`);
    if (value >= 1000000) push?.("pk", nameOf(me.profile), `Killed ${nameOf(victim)} at ${where} (World ${me.world}), ${gp(value)} of loot`);
    if (value >= 100000) log("living_pk_kill", { killer: me.profile.name, victim: victim.name, spot: prey.spot, world: me.world, loot: Math.round(value), prey: true,
      job: doing.kind, killerSkill: me.profile.pk.skill });
    doing.pked = { by: nameOf(me.profile), lost: Math.round(value) };
    sendHome(prey, 0.5);
  }

  /**
   * A PKer attacks a bot that is not PKing. The bot decides (kofi: "bot escape ad fight back decisions"): one whose job
   * is a fight may stand and fight back, likelier the higher its level against the PKer's; anyone else runs, and getting
   * away is harder the deeper in the Wilderness it is and the better the PKer. Returns the PKer's XP.
   */
  function hunt(me, prey, spot, nowMs) {
    const set = settings();
    const mine = leaningsOf(me.profile.pk);
    const victim = prey.profile;
    me.skulled = true;
    me.doing.skulled = true;
    me.busyUntil = nowMs + between([0.5, 2]) * MINUTE;
    prey.busyUntil = nowMs + 3 * MINUTE;
    bout(nowMs, me.busyUntil - nowMs, me, prey, whereOf(prey, spot));
    me.doing.fights++;
    events.push([nowMs, "hunt", 0]);
    me.doing.food = Math.max(0, Number(me.doing.food) - between([0.05, 0.2]));
    const level = Number(prey.level) || Number(spot.level) || 10;
    const myCombat = combatLevelOf(me.profile);
    const theirCombat = combatLevelOf(victim);
    const where = whereOf(prey, spot);
    const stands = isFighter(victim) && Math.random() < clamp(Number(set.prey.fightBack) + (theirCombat - myCombat) * 0.02 + (victim.pk?.type ? 0.25 : 0), 0.03, 0.85);
    if (stands) {
      const theirPower = (0.6 + (victim.pk?.type ? clamp(Number(victim.pk.skill) || 50, 1, 100) : 30) / 100 * 0.9) * (1 + clamp(theirCombat - 70, 0, 56) / 180)
        * (1 + clamp(theirCombat - myCombat, -15, 15) * 0.012);
      const myPower = powerOf(me, null) * (1 + clamp(myCombat - theirCombat, -15, 15) * 0.012);
      const sharp = Number(set.fight.sharpness) || 3;
      if (Math.random() >= Math.pow(myPower, sharp) / (Math.pow(myPower, sharp) + Math.pow(theirPower, sharp))) {
        // The hunter is the hunted now: it gets away, or dies to the bot it attacked.
        me.doing.food = Math.max(0, Number(me.doing.food) - between([0.3, 0.6]));
        if (Math.random() < clamp(0.3 + Number(mine.flee ?? 0.1), 0.05, 0.9)) {
          events.push([nowMs, "escape", 0]);
          hub.addLog?.(victim, `Fought off the PKer ${nameOf(me.profile)} at ${where} (World ${me.world}; Living World)`);
          hub.addLog?.(me.profile, `Attacked ${nameOf(victim)} at ${where}, was beaten back and got away (Living World)`);
          endTrip(me, 1);
        } else killedByPrey(me, prey, spot, nowMs);
        return train(me, 0.5);
      }
    } else {
      // It runs. (Luka's escape, data/pk.json escape.runShare: most get back over the ditch from under level 6, fewer
      // from under 11 and under 20; past that nothing teleports out.)
      const row = (Array.isArray(set.prey.escape) ? set.prey.escape : DEFAULTS.prey.escape).find(([below]) => level < Number(below));
      const base = Number(row?.[1] ?? 0.2);
      if (Math.random() < clamp(base - Number(mine.chase ?? 0) * 0.5 - ((mine.elite ? 100 : Number(me.profile.pk.skill) || 50) - 50) / 250, 0.05, 0.92)) {
        events.push([nowMs, "escape", 0]);
        hub.addLog?.(victim, `Got away from the PKer ${nameOf(me.profile)} at ${where} (World ${me.world}; Living World)`);
        prey.doing.fled = nameOf(me.profile);
        sendHome(prey, 1);
        return 0;
      }
    }
    killPrey(me, prey, spot, nowMs);
    afterFight(me, spot, nowMs, true);
    return train(me, 0.5);
  }

  /** Search mode: on to the hot spot with the most bots it may attack, in its own world first. */
  function searchMove(me, combat, nowMs) {
    const set = settings();
    const counts = worldCounts();
    let best = null;
    for (let world = 1; world <= set.worlds.max; world++) {
      const count = counts.get(world) ?? 0;
      if (count <= 0 || (world !== me.world && count >= set.worlds.perWorld)) continue;
      for (const each of set.spots) {
        const found = preyFor(me.profile, world, each, combat, nowMs).length;
        const score = found * (world === me.world ? 2 : 1);
        if (found > 0 && (!best || score > best.score)) best = { spot: each, world, score };
      }
    }
    const f2p = me.profile.pk.cls === "f2p";
    const others = set.spots.filter((each) => each.id !== me.spot && (f2p ? each.f2p === true || each.id === "wild-low" : true));
    const next = best?.spot ?? others[Math.floor(Math.random() * others.length)];
    if (!next) return;
    me.spot = next.id;
    me.world = best?.world ?? me.world;
    me.alone = 0;
    me.doing.key = next.id;
    me.doing.world = me.world;
    me.doing.label = `Searching ${next.label} for a kill (World ${me.world})`;
    if (me.profile.lw.wild) me.profile.lw.wild.world = me.world;
  }

  // --- Revenants (kofi: "implement revenant caves for the bots with al of the drops") ---
  let revenantDrops; // the server's own: plugins/npcs/revenants, loaded at first use
  function revDrops() {
    if (revenantDrops !== undefined) return revenantDrops;
    try {
      const dir = path.join(root, "plugins", "npcs", "revenants");
      const ids = require(path.join(dir, "Data.Revenants")).REVENANTS;
      const roll = require(path.join(dir, "Drops.Revenants")).rollDrops;
      revenantDrops = typeof roll === "function" && ids ? { roll, ids } : null;
    } catch (error) {
      revenantDrops = null;
      log("living_pk_revenants_failed", { error: String(error?.message ?? error) });
    }
    return revenantDrops;
  }
  /** Between two jobs: a trip to the Revenant Caves for this bot now, or null. Any bot strong enough, never a Hardcore. */
  function pickWild(profile, nowMs) {
    const set = settings();
    const rev = set.revenants;
    if (set.enabled === false || rev.enabled === false || !profile?.lw?.items || !profile.lw.gain || profile.lw.light) return null;
    if (profile.special || profile.test || profile.team || hardcore(profile) || builds?.peaceful?.(profile)) return null;
    if ((Number(profile.lw.revAt) || 0) > nowMs) return null;
    const lean = Number(rev.byPersona?.[profile.persona] ?? 1) * (profile.pk?.type ? 1.5 : 1);
    if (Math.random() >= clamp(Number(rev.chance) * lean, 0, 0.5)) return null;
    if (combatLevelOf(profile) < Number(rev.minCombat) || !revDrops()) return null;
    const cost = isIron(profile) ? 0 : Math.min(coinsOf(profile), Math.max(0, Math.floor(Number(rev.supplies) || 0)));
    if (cost > 0) addItem(profile.lw, coinsId, -cost);
    profile.lw.revAt = nowMs + 60 * MINUTE;
    return { kind: "wild", key: "revenants", label: "Killing revenants in the Revenant Caves", left: between(pairOf(rev.minutes, DEFAULTS.revenants.minutes)),
      startedAt: nowMs, xp: 0, at: false, atV: 4, kills: 0, loot: [], lootValue: 0, banked: 0 };
  }
  /** Its loot bag goes into the bank (and onto the Lookup's Loot page). */
  function bankWild(profile, doing) {
    const drops = [];
    let value = 0;
    for (const [id, amount] of doing.loot ?? []) {
      addItem(profile.lw, id, amount);
      drops.push([id, amount]);
      value += priceOf(id) * amount;
    }
    doing.loot = [];
    doing.lootValue = 0;
    doing.banked = Math.round((Number(doing.banked) || 0) + value);
    const kills = Math.max(0, Number(doing.kills) - (Number(doing.told) || 0));
    if (drops.length && kills > 0) {
      try {
        hub.api?.emitCustomEvent?.("bots:journal-kills", { name: profile.name, source: "Revenants", kills, drops });
      } catch { /* the Lookup's Loot page misses this bag */ }
      doing.told = doing.kills;
    }
    return value;
  }
  function workWild(profile, doing, minutes, nowMs) {
    if (doing.pkOut) return 0;
    const drops = revDrops();
    if (!drops) {
      doing.left = 0;
      return 0;
    }
    const combat = combatLevelOf(profile);
    const kills = Math.floor(minutes * clamp(50 + (combat - 80) * 1.6, 40, 130) / 60 + Math.random());
    if (kills <= 0) return 0;
    const list = REVENANT_LIST.filter(([, level]) => level <= combat + 15).map((row) => [row, row[3]]);
    const ranged = levelOf(profile, "ranged");
    const magic = levelOf(profile, "magic");
    const melee = Math.max(levelOf(profile, "strength"), levelOf(profile, "attack"));
    const style = ranged >= magic && ranged >= melee ? "ranged" : magic >= melee ? "magic" : "strength";
    let gained = 0;
    for (let n = 0; n < kills; n++) {
      const [name, level, hitpoints] = weighted(list);
      let rolled = [];
      try {
        rolled = drops.roll({ npcId: drops.ids[name], combat: level, skulled: false, onTask: false, ownsLootingBag: true }) ?? [];
      } catch {
        rolled = [];
      }
      for (const drop of rolled) {
        if (!Number.isInteger(drop?.itemId) || !(drop.amount > 0)) continue;
        carry(doing, drop.itemId, drop.amount);
        if (REV_UNIQUES.has(drop.itemId)) {
          const item = nameOfItem?.(drop.itemId) ?? `item ${drop.itemId}`;
          hub.addLog?.(profile, `Rare drop: ${item} from a revenant (Living World)`);
          push?.("job", nameOf(profile), `Rare drop: ${item} from a revenant`);
          log("living_pk_revenant_rare", { bot: profile.name, item });
        }
      }
      gained += (addXp(profile, style, hitpoints * 4) || (style === "strength" ? addXp(profile, "attack", hitpoints * 4) : 0)) + addXp(profile, "hitpoints", Math.round(hitpoints * 1.33));
    }
    doing.kills += kills;
    // What it carries is worth too much to risk: it banks and comes back.
    if (doing.lootValue >= Number(settings().revenants.bankAt)) bankWild(profile, doing);
    return gained || 0;
  }
  function finishWild(profile, doing, nowMs) {
    leave(profile);
    bankWild(profile, doing);
    const pked = doing.pked ?? null;
    const kills = `${doing.kills} kill${doing.kills === 1 ? "" : "s"}`;
    const text = pked ? `Revenant Caves: killed by the PKer ${pked.by} after ${kills}${pked.lost > 0 ? `, lost ${gp(pked.lost)}` : ""}${doing.banked > 0 ? ` (${gp(doing.banked)} banked)` : ""}`
      : doing.fled ? `Revenant Caves: got away from the PKer ${doing.fled} after ${kills}${doing.banked > 0 ? `, ${gp(doing.banked)} of loot banked` : ""}`
        : `Revenant Caves: ${kills}, ${gp(doing.banked)} of loot banked`;
    hub.addLog?.(profile, `${text} (Living World)`);
    if (pked || doing.banked >= 1000000) log("living_pk_revenants", { bot: profile.name, kills: doing.kills, banked: doing.banked, pked: !!pked, lost: pked?.lost ?? 0 });
    events.push([nowMs, "revs", doing.kills]);
    return doing.kills > 0 ? text : null;
  }

  // --- A trip ---
  const events = []; // [at, kind (trip | fight | kill | escape), value]
  // The fights going on (kofi, 28 Nov 03:03: "let me press world 1 or world 2 on here and see what fights are actually
  // going on"): [until, world, attacker, defender, where]. On paper a fight is decided as it starts; it is shown for as
  // long as it would have lasted.
  const bouts = [];
  function bout(nowMs, lasts, me, other, where) {
    bouts.push([nowMs + lasts, me.world, nameOf(me.profile), nameOf(other.profile), where]);
    if (bouts.length > 400) bouts.splice(0, bouts.length - 400);
  }
  const recent = []; // [at, killer, victim, where, world, loot value]
  function rollRisk(pk) {
    const set = settings();
    const lean = Number(TYPES[pk.type]?.risk ?? 0.3);
    if (lean < 0) return "low"; // a ragger brings nothing worth having
    const high = Number(set.risk.high) * (0.4 + 2 * lean);
    const medium = Number(set.risk.medium) * (0.4 + 2 * lean);
    const roll = Math.random();
    return roll < high ? "high" : roll < high + medium ? "medium" : "low";
  }
  function chooseKit(owned, tier) {
    const order = ["low", "medium", "high"];
    const same = owned.filter((each) => each.tier === tier);
    if (same.length) return same[Math.floor(Math.random() * same.length)];
    const cheaper = owned.filter((each) => order.indexOf(each.tier) < order.indexOf(tier)).sort((a, b) => b.kit.worth - a.kit.worth);
    return cheaper[0] ?? [...owned].sort((a, b) => a.kit.worth - b.kit.worth)[0];
  }
  function chooseSpot(pk, tier, combat) {
    const type = TYPES[pk.type] ?? {};
    const spots = settings().spots.filter((spot) => (pk.cls === "f2p" ? spot.f2p === true : true) && combat >= Number(spot.minCombat ?? 0));
    const options = (spots.length ? spots : settings().spots.slice(0, 1)).map((spot) => [spot, Number(spot.weight ?? 1) * (spot.deep ? Number(type.deep ?? 1) : 1)
      * (spot.rich && tier === "high" ? 3 : 1) * (spot.f2p && pk.cls !== "f2p" ? 0.3 : 1)]);
    return weighted(options);
  }

  /**
   * Between two jobs: a PK trip for this bot now, or null. The likeliest job for a PKer, never the only one (kofi:
   * "make sure pking isnt the only thing they are always doing, just most likely"). force: the standing pair's.
   */
  function pick(profile, nowMs) {
    return pickTrip(profile, nowMs) ?? pickWild(profile, nowMs);
  }
  function pickTrip(profile, nowMs, force = null) {
    const set = settings();
    if (set.enabled === false) return null;
    const pk = identity(profile);
    if (!pk) return null;
    const lw = profile.lw;
    const type = TYPES[pk.type] ?? TYPES.gentleman;
    if (!force) {
      if ((Number(lw.pkAt) || 0) > nowMs) return null;
      const lean = Number(set.byPersona?.[profile.persona] ?? 1) * Number(type.keen ?? 1);
      if (Math.random() >= clamp(Number(set.chance) * lean, 0, 0.95)) return null;
    }
    if (!pk.given) giveSets(profile, pk);
    const combat = combatLevelOf(profile);
    if (!force && combat < Number(set.minCombat)) return null;
    let owned = ownedKits(profile, pk);
    if (!owned.length) {
      // Nothing to go out in: it buys the cheapest set it can wear, or does something else until it has the coins.
      if (!buySet(profile, pk, false)) {
        lw.pkAt = nowMs + 30 * MINUTE;
        return null;
      }
      owned = ownedKits(profile, pk);
      if (!owned.length) return null;
    } else if (!force && Math.random() < 0.1 && buySet(profile, pk, true)) owned = ownedKits(profile, pk);
    let chosen = force?.standing ? [...owned].sort((a, b) => (Number(b.arch.highRisk) - Number(a.arch.highRisk)) || (b.kit.worth - a.kit.worth))[0] : chooseKit(owned, force?.risk ?? rollRisk(pk));
    // Its food and potions are bought as it sets off.
    if (coinsOf(profile) < chosen.kit.cost) {
      const cheap = owned.filter((each) => each.kit.cost <= coinsOf(profile)).sort((a, b) => b.kit.worth - a.kit.worth)[0];
      if (cheap) chosen = cheap;
      else if (!force) {
        lw.pkAt = nowMs + 30 * MINUTE;
        return null;
      }
    }
    const paid = Math.min(coinsOf(profile), Math.round(chosen.kit.cost));
    if (paid > 0) addItem(lw, coinsId, -paid);
    const spot = force?.spot ? spotOf(force.spot) : chooseSpot(pk, chosen.tier, combat);
    const walk = force?.standing ? 0.2 : between(pairOf(set.walkMinutes, DEFAULTS.walkMinutes)) * (spot.deep ? 2 : 1);
    const has = (id) => (Number(lw.items[id]) || 0) > 0;
    const extras = new Set(chosen.kit.extras.map(([id]) => id));
    const doing = { kind: "pk", key: spot.id, label: `PKing at ${spot.label}`, startedAt: nowMs,
      left: between(pk.roamer ? pairOf(set.roamer.tripMinutes, DEFAULTS.roamer.tripMinutes) : pairOf(set.tripMinutes, DEFAULTS.tripMinutes)) + walk,
      xp: 0, at: false, atV: 4, set: chosen.arch.id, risk: chosen.tier, worth: Math.round(chosen.kit.worth), cost: paid, toGo: walk,
      worn: chosen.kit.worn.filter(([, id]) => !extras.has(id) || has(id)), bag: chosen.kit.bag.filter(([id]) => !extras.has(id) || has(id)).slice(0, 28),
      food: 1, restocks: 0, kills: 0, fights: 0, loot: [], lootValue: 0 };
    if (force?.spot) doing.forceWorld = 1; // called to the ditch for a player: the game's world
    if (force?.standing) doing.standing = true;
    // Search mode (kofi: "pker bots sometimes being in search mode for each hot spot to try find some bots to kill").
    else if (Math.random() < clamp(Number(set.search.chance) * Number(type.search ?? 1), 0, 0.9)) doing.search = true;
    hub.addLog?.(profile, `Set off to PK at ${spot.label} in its ${chosen.arch.label} set (${chosen.tier} risk, ${gp(chosen.kit.worth)}; Living World)`);
    return doing;
  }

  function endTrip(entry, minutes) {
    if (entry.doing.standing) nextTick = 0; // one of the standing pair is leaving: the next sets off at once
    entry.doing.over = true;
    entry.doing.left = Math.min(Number(entry.doing.left) || 0, minutes);
    leave(entry.profile);
  }
  /** How strong it is in this fight: skill first, then the worth of what it wears, its food, the level gap, its team. */
  function powerOf(entry, against) {
    const pk = entry.profile.pk;
    let power = (0.6 + (pk.elite ? 100 : clamp(Number(pk.skill) || 50, 1, 100)) / 100 * 0.9)
      * (1 + 0.18 * Math.log10(Math.max(1, (Number(entry.doing.worth) || 0) / 50000)))
      * (0.75 + 0.25 * clamp(Number(entry.doing.food) || 0, 0, 1));
    power *= Number(leaningsOf(pk).edge ?? 1);
    if (against) power *= 1 + clamp(combatLevelOf(entry.profile) - combatLevelOf(against.profile), -15, 15) * 0.012;
    if (TYPES[pk.type]?.team) {
      let allies = 0;
      for (const other of wild.values()) if (other !== entry && other.world === entry.world && other.spot === entry.spot && TYPES[other.profile.pk?.type]?.team) allies++;
      power *= 1 + Math.min(3, allies) * 0.08;
    }
    return power;
  }
  /** A fight's XP, by what the set fights with. Melee goes to Strength, then Attack; never to Defence. */
  function train(entry, share) {
    const id = String(entry.doing.set);
    const style = /nh|hybrid|tribrid|ancient|blast|bind|mage|sotd|staff/.test(id) ? "magic" : /msb|rcb|dcb|bow|ballista|range|blowpipe|maple/.test(id) ? "ranged" : "melee";
    const amount = Math.round(between([500, 1400]) * share);
    let gained = style === "melee" ? addXp(entry.profile, "strength", amount) || addXp(entry.profile, "attack", amount) : addXp(entry.profile, style, amount);
    gained += addXp(entry.profile, "hitpoints", Math.round(amount / 3));
    return gained || 0;
  }

  function kill(winner, loser, spot, nowMs) {
    const dead = loser.profile;
    const arch = data().archetypes.get(loser.doing.set);
    const kit = arch ? kitOf(dead.name, arch) : null;
    // The one who attacked is skulled and keeps nothing; anyone else keeps its three dearest. Protect Item: one more.
    const keep = (loser.skulled ? 0 : 3) + (levelOf(dead, "prayer") >= 25 ? 1 : 0);
    const units = [];
    for (const [id, amount] of kit?.gear ?? []) for (let n = 0; n < amount; n++) units.push(id);
    units.sort((a, b) => priceOf(b) - priceOf(a));
    const lost = new Map();
    for (const id of units.slice(keep)) lost.set(id, (lost.get(id) ?? 0) + 1);
    const taken = [];
    let value = 0;
    for (const [id, amount] of lost) {
      const take = Math.min(amount, Number(dead.lw.items[id]) || 0);
      if (take <= 0) continue;
      addItem(dead.lw, id, -take);
      taken.push([id, take]);
      value += priceOf(id) * take;
    }
    if (taken.length && dead.pk.sets[loser.doing.set] > 0) dead.pk.sets[loser.doing.set] -= 1;
    // What the dead one carried from its own kills goes to its killer too.
    for (const [id, amount] of loser.doing.loot ?? []) {
      taken.push([id, amount]);
      value += priceOf(id) * amount;
    }
    loser.doing.loot = [];
    loser.doing.lootValue = 0;
    const carried = new Map(winner.doing.loot ?? []);
    for (const [id, amount] of taken) carried.set(id, (carried.get(id) ?? 0) + amount);
    winner.doing.loot = [...carried];
    winner.doing.lootValue = Math.round((Number(winner.doing.lootValue) || 0) + value);
    winner.doing.kills++;
    const won = winner.profile.pk.rec;
    won.kills++;
    won.streak = (Number(won.streak) || 0) + 1;
    won.best = Math.max(Number(won.best) || 0, won.streak);
    won.won = Math.round((Number(won.won) || 0) + value);
    dead.pk.rec.deaths++;
    dead.pk.rec.streak = 0;
    dead.pk.rec.lost = Math.round((Number(dead.pk.rec.lost) || 0) + value);
    events.push([nowMs, "kill", Math.round(value)]);
    recent.push([nowMs, nameOf(winner.profile), nameOf(dead), spot.label, winner.world, Math.round(value)]);
    if (recent.length > 40) recent.splice(0, recent.length - 40);
    try {
      hub.api?.emitCustomEvent?.("bots:journal-pk", { killer: winner.profile.name, victim: dead.name, combat: combatLevelOf(dead), loot: taken, value: Math.round(value) });
    } catch { /* the Lookup's PvP page misses this one */ }
    hub.addLog?.(winner.profile, `Killed ${nameOf(dead)} at ${spot.label}${value > 0 ? `: ${gp(value)} of loot` : ""} (World ${winner.world}; Living World)`);
    hub.addLog?.(dead, `Died to ${nameOf(winner.profile)} at ${spot.label}${value > 0 ? `: lost ${gp(value)}` : " and kept its things"} (World ${loser.world}; Living World)`);
    if (value >= 1000000) push?.("pk", nameOf(winner.profile), `Killed ${nameOf(dead)} at ${spot.label} (World ${winner.world}), ${gp(value)} of loot`);
    if (value >= 100000) log("living_pk_kill", { killer: winner.profile.name, victim: dead.name, spot: spot.id, world: winner.world, loot: Math.round(value), risk: loser.doing.risk,
      skulled: loser.skulled === true, killerSkill: winner.profile.pk.skill, victimSkill: dead.pk.skill });
    loser.doing.died = { by: nameOf(winner.profile), lost: Math.round(value) };
    endTrip(loser, 0.5);
    const rest = between(pairOf(settings().restAfterDeath, DEFAULTS.restAfterDeath)) * (loser.doing.risk === "high" ? 3 : loser.doing.risk === "medium" ? 1.5 : 1);
    dead.lw.pkAt = nowMs + rest * MINUTE;
  }

  function afterFight(entry, spot, nowMs, killed) {
    if (entry.doing.over) return;
    const type = leaningsOf(entry.profile.pk);
    if (killed && type.streak) entry.doing.left = Math.min(Number(entry.doing.left) + 4, 40);
    if (killed && type.banks && entry.doing.lootValue >= 100000) return endTrip(entry, 1.5);
    if (entry.doing.food > 0.25) return undefined;
    // Out of food. At the ditch it teleports to the bank, restocks and runs back (kofi: "the edge bots tele to edgeville
    // and run back"); deeper in, it goes home.
    const full = [...(data().archetypes.has(entry.doing.set) ? kitOf(entry.profile.name, data().archetypes.get(entry.doing.set)).supplies : [])]
      .reduce((sum, [id, amount]) => sum + priceOf(id) * amount, 0);
    const cost = Math.round(full * (1 - entry.doing.food));
    if (Number(spot.level) > 5 || entry.doing.left < 4 || coinsOf(entry.profile) < cost) return endTrip(entry, 1.5);
    if (cost > 0) addItem(entry.profile.lw, coinsId, -cost);
    entry.doing.cost = Math.round((Number(entry.doing.cost) || 0) + cost);
    entry.doing.food = 1;
    entry.doing.restocks++;
    entry.doing.toGo = between([1, 2]);
    leave(entry.profile); // at the bank it has no world; it joins one again when it is back over the ditch
    return undefined;
  }

  function fight(me, foe, spot, nowMs) {
    const set = settings();
    bout(nowMs, between([0.7, 2]) * MINUTE, me, foe, spot.label);
    const mine = leaningsOf(me.profile.pk);
    const theirs = leaningsOf(foe.profile.pk);
    // The one who went looking attacked, and is skulled (an anti-PKer only ever hits someone already skulled).
    if (!mine.anti) {
      me.skulled = true;
      me.doing.skulled = true;
    }
    const sharp = Number(set.fight.sharpness) || 3;
    const mePower = Math.pow(powerOf(me, foe), sharp);
    const foePower = Math.pow(powerOf(foe, me) * (theirs.anti ? 1.12 : 1), sharp);
    const meWins = Math.random() < mePower / (mePower + foePower);
    const winner = meWins ? me : foe;
    const loser = meWins ? foe : me;
    const winType = meWins ? mine : theirs;
    const loseType = meWins ? theirs : mine;
    const ko = Math.max(0.3, (Number(winType.ko ?? 1) + Number(loseType.ko ?? 1)) / 2);
    const fleeChance = clamp((Number(set.fight.flee) + Number(loseType.flee ?? 0.1) - Number(winType.chase ?? 0)) / ko, 0.02, 0.85);
    const drawChance = clamp(Number(set.fight.draw) * Number(loseType.tough ?? 1) / ko, 0, 0.5);
    const busy = between([1, 3]) * MINUTE;
    me.busyUntil = nowMs + busy;
    foe.busyUntil = nowMs + busy;
    me.doing.fights++;
    foe.doing.fights++;
    events.push([nowMs, "fight", 0]);
    winner.doing.food = Math.max(0, Number(winner.doing.food) - between([0.15, 0.4]));
    loser.doing.food = Math.max(0, Number(loser.doing.food) - between([0.35, 0.7]));
    const gained = train(me, meWins ? 1 : 0.7);
    const theirGain = train(foe, meWins ? 0.7 : 1);
    foe.doing.xp = (Number(foe.doing.xp) || 0) + theirGain;
    if (foe.profile.lw.total) foe.profile.lw.total.xp = (Number(foe.profile.lw.total.xp) || 0) + theirGain;
    const roll = Math.random();
    let killed = false;
    if (roll < fleeChance) {
      events.push([nowMs, "escape", 0]);
      hub.addLog?.(loser.profile, `Got away from ${nameOf(winner.profile)} at ${spot.label} (World ${loser.world}; Living World)`);
      endTrip(loser, 1);
    } else if (roll >= fleeChance + drawChance) {
      kill(winner, loser, spot, nowMs);
      killed = true;
    }
    afterFight(winner, spot, nowMs, killed);
    afterFight(loser, spot, nowMs, false);
    return gained;
  }

  /** Nobody for it here: a world that has someone, else another spot in its own world that has. */
  function hop(me, spot, combat, nowMs) {
    me.alone = 0;
    const set = settings();
    const counts = worldCounts();
    let best = null;
    for (let world = 1; world <= set.worlds.max; world++) {
      const count = counts.get(world) ?? 0;
      if (world === me.world || count <= 0 || count >= set.worlds.perWorld) continue;
      const foes = foesFor(me.profile, world, spot, combat, nowMs).length;
      if (foes > 0 && (!best || foes > best.foes)) best = { world, foes };
    }
    if (best) {
      me.world = best.world;
      me.doing.world = best.world;
      me.doing.label = `PKing at ${spot.label} (World ${best.world})`;
      me.doing.hops = (Number(me.doing.hops) || 0) + 1;
      if (me.profile.lw.wild) me.profile.lw.wild.world = best.world;
      return;
    }
    const pk = me.profile.pk;
    const other = set.spots.filter((each) => each.id !== spot.id && (pk.cls === "f2p" ? each.f2p === true : true) && combat >= Number(each.minCombat ?? 0))
      .map((each) => [each, foesFor(me.profile, me.world, each, combat, nowMs).length]).filter(([, foes]) => foes > 0).sort((a, b) => b[1] - a[1])[0];
    if (!other) return;
    me.spot = other[0].id;
    me.doing.key = other[0].id;
    me.doing.label = `PKing at ${other[0].label} (World ${me.world})`;
    me.doing.toGo = 1.5;
  }

  /** Oda moves on: to the spot and world with the dearest target he may attack, else to any other spot. */
  function roam(me, spot, combat, nowMs) {
    const set = settings();
    const counts = worldCounts();
    let best = null;
    for (const each of set.spots) {
      for (let world = 1; world <= set.worlds.max; world++) {
        if (!(counts.get(world) > 0) || (each.id === spot.id && world === me.world)) continue;
        const dearest = foesFor(me.profile, world, each, combat, nowMs).reduce((most, foe) => Math.max(most, Number(foe.doing.worth) || 0), 0);
        if (dearest > 0 && (!best || dearest > best.dearest)) best = { spot: each, world, dearest };
      }
    }
    if (!best) {
      // No PKer for him anywhere: where the most bots he may attack are ("anybody in his sights").
      for (const each of set.spots) {
        for (let world = 1; world <= set.worlds.max; world++) {
          if (!(counts.get(world) > 0)) continue;
          const found = preyFor(me.profile, world, each, combat, nowMs).length;
          if (found > 0 && (!best || found > best.dearest)) best = { spot: each, world, dearest: found };
        }
      }
    }
    const others = set.spots.filter((each) => each.id !== spot.id);
    const next = best?.spot ?? others[Math.floor(Math.random() * others.length)] ?? spot;
    const world = best?.world ?? me.world;
    me.spot = next.id;
    me.world = world;
    me.alone = 0;
    me.doing.key = next.id;
    me.doing.world = world;
    me.doing.label = `PKing at ${next.label} (World ${world})`;
    me.doing.moves = (Number(me.doing.moves) || 0) + 1;
    if (me.profile.lw.wild) me.profile.lw.wild.world = world;
  }

  /** The minutes of a trip: the walk, then the Wilderness. Returns the XP it gained. */
  function work(profile, doing, minutes, nowMs) {
    if (doing.kind === "wild") return workWild(profile, doing, minutes, nowMs);
    const pk = profile.pk;
    if (!pk?.type || doing.over) return 0;
    let left = minutes;
    if (doing.toGo > 0) {
      const used = Math.min(left, doing.toGo);
      doing.toGo -= used;
      left -= used;
      if (doing.toGo > 0.01) return 0;
      doing.toGo = 0;
    }
    rebuild();
    let me = wild.get(key(profile));
    if (!me || me.doing !== doing) me = enter(profile, doing, nowMs);
    // Its place in the game: only while it is at the live spot in World 1.
    const liveSet = settings().live;
    const liveHere = liveSet.enabled !== false && me.world === 1 && doing.key === liveSet.spot && !doing.over;
    if (liveHere && !doing.live) {
      const level = combatLevelOf(profile);
      const spotRow = (liveSet.hotspots ?? []).find(([, least, most]) => level >= least && level <= most);
      if (spotRow) {
        doing.live = { hotspot: spotRow[0], area: { minX: spotRow[3] - 8, maxX: spotRow[3] + 8, minY: spotRow[4] - 8, maxY: spotRow[4] + 8 } };
        doing.at = [spotRow[3], spotRow[4], 0];
        doing.atV = 4;
        doing.walk = false;
      }
    } else if (!liveHere && doing.live) {
      delete doing.live;
      doing.at = false;
    }
    if (left <= 0 || me.busyUntil > nowMs) return 0;
    const set = settings();
    const type = leaningsOf(pk);
    let spot = spotOf(doing.key);
    const combat = combatLevelOf(profile);
    if (type.roamer) {
      // Always roaming: every few minutes he is somewhere else, where the dearest target in range is, in any world.
      doing.roam = (Number.isFinite(doing.roam) ? doing.roam : between(pairOf(set.roamer.moveMinutes, DEFAULTS.roamer.moveMinutes))) - left;
      if (doing.roam <= 0) {
        doing.roam = between(pairOf(set.roamer.moveMinutes, DEFAULTS.roamer.moveMinutes));
        roam(me, spot, combat, nowMs);
        spot = spotOf(doing.key);
      }
    }
    if (doing.search && !type.roamer) {
      // Search mode: every few minutes it is at the hot spot with the most bots it may attack.
      doing.roam = (Number.isFinite(doing.roam) ? doing.roam : 0) - left;
      if (doing.roam <= 0) {
        doing.roam = between(pairOf(set.search.moveMinutes, DEFAULTS.search.moveMinutes));
        searchMove(me, combat, nowMs);
        spot = spotOf(doing.key);
      }
    }
    let around = foesFor(profile, me.world, spot, combat, nowMs);
    const prey = type.anti ? [] : preyFor(profile, me.world, spot, combat, nowMs);
    // A searcher (and Oda) is after anyone; the rest fight PKers first, and take a bot when nobody else is about or now and then.
    if (prey.length && (around.length === 0 || Math.random() < (doing.search || type.roamer ? 0.7 : 0.3))) {
      me.alone = 0;
      // How soon it finds one: a searcher sooner, and the more PKers share the spot the fewer bots there are to go round
      // (so a bot in a busy place is found about once an hour, not once a minute).
      let hunters = 0;
      for (const other of wild.values()) if (!other.prey && other.world === me.world && other.spot === me.spot) hunters++;
      const pace = Number(set.search.perMinute) * Number(type.aggro ?? 1) * (doing.search || type.roamer ? 1.5 : 0.6) * Math.min(1, prey.length / Math.max(1, hunters));
      if (Math.random() >= 1 - Math.exp(-pace * left)) return 0;
      const target = type.bully ? [...prey].sort((a, b) => combatLevelOf(a.profile) - combatLevelOf(b.profile))[0] : prey[Math.floor(Math.random() * prey.length)];
      return hunt(me, target, spot, nowMs);
    }
    if (!around.length) {
      // (kofi: "they can go to other wildy worlds to search to pk")
      me.alone += left;
      if (me.alone >= Number(set.worlds.hopAfterMinutes) / Number(type.hop ?? 1)) hop(me, spot, combat, nowMs);
      return 0;
    }
    me.alone = 0;
    if (type.anti) around = around.filter((foe) => foe.skulled);
    if (type.elite) around = around.filter((foe) => powerOf(me, foe) >= powerOf(foe, me));
    if (type.bully) {
      const mine = powerOf(me, null);
      const weaker = around.filter((foe) => powerOf(foe, null) < mine);
      if (weaker.length) around = weaker;
    }
    if (!around.length) return 0;
    const rate = Number(set.fight.perMinute) * Number(type.aggro ?? 1) * Math.min(1, 0.2 + around.length / Math.max(1, Number(set.fight.crowd)));
    if (Math.random() >= 1 - Math.exp(-rate * left)) return 0;
    // (Oda looks for good fights: the dearest set in sight.)
    const foe = type.roamer ? [...around].sort((a, b) => (Number(b.doing.worth) || 0) - (Number(a.doing.worth) || 0))[0] : around[Math.floor(Math.random() * around.length)];
    return fight(me, foe, spot, nowMs);
  }

  /** Loot it can use: when what it has banked makes one more whole set it can wear, that set is its own (the rest is sold). */
  function absorb(profile, pk) {
    const lw = profile.lw;
    const made = [];
    for (let guard = 0; guard < 4; guard++) {
      const keep = keepOf(profile) ?? new Map();
      const next = wearable(pk.cls, levelsOf(profile), pk.elite === true).find((arch) => {
        const kit = kitOf(profile.name, arch);
        return kit.gear.length > 0 && (Number(pk.sets[arch.id]) || 0) < 3
          && kit.gear.every(([id, amount]) => (Number(lw.items[id]) || 0) - (keep.get(id) ?? 0) >= amount);
      });
      if (!next) break;
      pk.sets[next.id] = (Number(pk.sets[next.id]) || 0) + 1;
      made.push(next.label);
    }
    if (made.length) hub.addLog?.(profile, `Kept loot it can use: ${made.join(", ")} (now a set of its own)`);
    return made.length;
  }

  /** The end of a trip: back at the bank. The line for the Living World's feed, or null when nothing happened. */
  function finish(profile, doing, nowMs) {
    if (doing.kind === "wild") return finishWild(profile, doing, nowMs);
    if (doing.standing) nextTick = 0;
    leave(profile);
    const pk = profile.pk;
    const lw = profile.lw;
    if (!pk?.rec || !lw) return null;
    const set = settings();
    const spot = spotOf(doing.key);
    const died = doing.died ?? null;
    // Food and potions it brings back unused are worth half of what it paid.
    if (!died && doing.food > 0.1 && doing.cost > 0) addItem(lw, coinsId, Math.round(doing.cost * Math.min(1, doing.food) * 0.5));
    // The standing pair's pool and Oda start every trip from the same gear (kofi, 28 Nov 01:27: "their items and loot
    // will get reset everytime"): what they win is counted on their record and in the Lookup, not kept.
    const keeps = pk.elite !== true;
    let banked = 0;
    for (const [id, amount] of doing.loot ?? []) {
      if (keeps) addItem(lw, id, amount);
      banked += priceOf(id) * amount;
    }
    doing.loot = [];
    if (banked > 0 && keeps) absorb(profile, pk);
    pk.rec.trips = (Number(pk.rec.trips) || 0) + 1;
    if (!(Number(lw.pkAt) > nowMs)) lw.pkAt = nowMs + between(pairOf(set.restMinutes, DEFAULTS.restMinutes)) * MINUTE;
    events.push([nowMs, "trip", 0]);
    const where = `${spot.label}${doing.world ? ` (World ${doing.world})` : ""}`;
    const kills = `${doing.kills} kill${doing.kills === 1 ? "" : "s"}`;
    const text = died ? `PKing at ${where}: died to ${died.by}${died.lost > 0 ? `, lost ${gp(died.lost)}` : ""}${doing.kills ? ` after ${kills}` : ""}`
      : doing.kills ? `PKing at ${where}: ${kills}, ${keeps ? "banked" : "took"} ${gp(banked)} of loot`
        : doing.fights ? `PKing at ${where}: ${doing.fights} fight${doing.fights === 1 ? "" : "s"}, no kill`
          : `PKing at ${where}: found nobody to fight`;
    hub.addLog?.(profile, `${text} (Living World)`);
    if (died || doing.kills || doing.standing) log("living_pk_trip", { bot: profile.name, spot: spot.id, world: doing.world ?? null, set: doing.set, risk: doing.risk, kills: doing.kills, fights: doing.fights,
      died: !!died, banked: Math.round(banked), restocks: doing.restocks, standing: doing.standing === true });
    return doing.fights || died ? text : null;
  }

  // --- The standing pair (kofi: "atleast always 2 high risk pk bots always in the wilderness with max skill") ---
  const standingOut = (profile) => profile?.lw?.doing?.kind === "pk" && profile.lw.doing.standing === true && !profile.lw.doing.over;
  function send(profile, nowMs) {
    const pk = identity(profile);
    if (!pk) return false;
    pk.skill = 100; // at all times
    profile.restUntil = 0; // the pool takes no breaks
    if (!ownedKits(profile, pk).some((each) => each.arch.highRisk) && settings().elite.regear !== false) {
      // The pair never stands empty and never goes out in less than its high-risk set: one that has lost it is geared
      // again (kofi, 28 Nov 01:20: "leave them how they are, if a bot manages to kill them then they can get the free gear").
      const arch = (pk.roamer ? data().highRisk[Math.floor(Math.random() * data().highRisk.length)] : null) ?? data().archetypes.get(pk.archetype) ?? data().highRisk[0];
      if (!arch) return false;
      const kit = kitOf(profile.name, arch);
      for (const [id, amount] of kit.gear) {
        const need = amount - (Number(profile.lw.items[id]) || 0);
        if (need > 0) addItem(profile.lw, id, need);
      }
      pk.sets[arch.id] = Math.max(1, Number(pk.sets[arch.id]) || 0);
      if (coinsOf(profile) < kit.cost * 3) addItem(profile.lw, coinsId, Math.round(kit.cost * 10));
      hub.addLog?.(profile, `Geared again for the Wilderness: ${arch.label}`);
      log("living_pk_regear", { bot: profile.name, set: arch.id, worth: Math.round(kit.worth) });
      events.push([nowMs, "regear", Math.round(kit.worth)]);
    }
    // Its coins are reset too: always enough for food and potions, never a fortune.
    const fund = 5000000;
    if (coinsOf(profile) !== fund) addItem(profile.lw, coinsId, fund - coinsOf(profile));
    try {
      if (profile.lw.doing) endJob?.(profile, nowMs);
    } catch { /* its job is replaced below */ }
    const doing = pickTrip(profile, nowMs, { risk: "high", standing: true });
    if (!doing) return false;
    profile.lw.doing = doing;
    pk.sentAt = nowMs;
    log("living_pk_standing", { bot: profile.name, spot: doing.key, set: doing.set, worth: doing.worth });
    return true;
  }
  let nextTick = 0;
  let nextStatus = 0;
  // A player is by the live spot (Progressive's near mode says so twice a minute): PKers of about their level set off
  // for it now, and then PKers with someone of their own level there, so there are fights to see (kofi, 28 Nov 20:46:
  // "edgeville didnt seem active enough", "atleast half of them are close level to the player").
  let viewer = { at: 0, combat: 0 };
  try {
    hub.api?.onCustomEvent?.("living:pk-viewer", ({ combat }) => { viewer = { at: Date.now(), combat: Number(combat) || 126 }; });
  } catch { /* nobody is called to the ditch */ }
  function callToDitch(nowMs) {
    const liveSet = settings().live;
    if (liveSet.enabled === false || nowMs - viewer.at > 90000) return;
    const there = [];
    for (const entry of wild.values()) if (!entry.prey && entry.world === 1 && entry.spot === liveSet.spot) there.push(combatLevelOf(entry.profile));
    let onWay = 0;
    for (const profile of knownPkers(nowMs).pkers) if (profile.lw?.doing?.kind === "pk" && profile.lw.doing.forceWorld && !profile.lw.doing.over) onWay++;
    if (onWay >= Math.floor(Number(liveSet.max) || 30) * 2) return;
    const free = knownPkers(nowMs).pkers.filter((profile) => profile.lw && profile.lw.doing?.kind !== "pk" && !profile.pk.elite && !isLive(profile)
      && (!inBackground || inBackground(profile, nowMs)) && combatLevelOf(profile) >= Number(settings().minCombat));
    const near = free.filter((profile) => Math.abs(combatLevelOf(profile) - viewer.combat) <= 6);
    const paired = free.filter((profile) => there.some((level) => Math.abs(level - combatLevelOf(profile)) <= 3));
    // One or two of the player's level (kofi, 20:50: "not half, just a few atleast 1 or 2"); the rest are PKers with
    // someone of their own level already there, or two of one level to start a new pair when nobody is.
    const nearThere = there.filter((level) => Math.abs(level - viewer.combat) <= 6).length;
    const mixed = free.sort(() => Math.random() - 0.5);
    const seed = mixed[0] ? [mixed[0], ...mixed.filter((profile) => profile !== mixed[0] && Math.abs(combatLevelOf(profile) - combatLevelOf(mixed[0])) <= 3).slice(0, 1)] : [];
    const chosen = [...(nearThere < 2 ? near.sort(() => Math.random() - 0.5).slice(0, 2 - nearThere) : []), ...paired.sort(() => Math.random() - 0.5).slice(0, 3), ...seed];
    let sent = 0;
    for (const profile of new Set(chosen)) {
      try {
        const trip = pickTrip(profile, nowMs, { spot: liveSet.spot });
        if (!trip) continue;
        try { if (profile.lw.doing) endJob?.(profile, nowMs); } catch { /* replaced below */ }
        trip.toGo = 0.2;
        profile.lw.doing = trip;
        sent++;
      } catch { /* the next one */ }
    }
    if (sent) log("living_pk_called", { viewer: viewer.combat, sent, near: near.length, paired: paired.length, there: there.length });
  }
  let scanFrom = 0;
  /** Every 15 seconds: who has left the Wilderness some other way, and the standing pair. */
  function tick(nowMs) {
    if (nowMs < nextTick) return;
    nextTick = nowMs + 15000;
    const set = settings();
    if (set.enabled === false) return;
    rebuild();
    for (const [name, entry] of wild) {
      if (entry.profile.lw?.doing === entry.doing && !entry.doing.over && !entry.doing.pkOut && !isLive(entry.profile)
        && (!entry.prey || !inBackground || inBackground(entry.profile, nowMs))) continue;
      wild.delete(name);
      if (entry.profile.lw?.wild) delete entry.profile.lw.wild;
    }
    // Every bot in: whoever's job is in the Wilderness has a world while it is there. Hardcores are never in one.
    // (A quarter of the roster each time: every bot is looked at once a minute, and the pass stays short.)
    const profiles = allProfiles();
    if (scanFrom >= profiles.length) scanFrom = 0;
    const scanTo = Math.min(profiles.length, scanFrom + Math.ceil(profiles.length / 4));
    for (let index = scanFrom; index < scanTo; index++) {
      const profile = profiles[index];
      const doing = profile?.lw?.doing;
      if (!doing || doing.kind === "pk") continue;
      const spot = preySpotOf(profile);
      const name = key(profile);
      const entry = wild.get(name);
      if (!spot || hardcore(profile) || profile.special || isLive(profile) || (inBackground && !inBackground(profile, nowMs))) {
        if (entry?.prey) {
          wild.delete(name);
          if (profile.lw.wild) delete profile.lw.wild;
        }
        continue;
      }
      if (entry?.prey && entry.doing === doing) {
        entry.spot = spot.id;
        entry.level = spot.level;
      } else if (!entry) enterPrey(profile, spot, nowMs);
    }
    scanFrom = scanTo >= profiles.length ? 0 : scanTo;
    if (nowMs >= nextStatus) {
      // One line every ten minutes instead of one a fight (the watchdog's view of the Wilderness).
      nextStatus = nowMs + 10 * MINUTE;
      const now = summary();
      log("living_pk_status", { worlds: now.worlds, out: now.out, others: now.others, pkers: now.pkers, cast: now.cast, hour: now.hour, pair: now.pair.map((row) => row[0]) });
    }
    try { callToDitch(nowMs); } catch (error) { log("living_pk_call_failed", { error: String(error?.stack ?? error) }); }
    // Oda never rests: when his trip is over the next begins.
    const oda = set.roamer.enabled === false ? null : roamerOf();
    if (oda?.pk?.type && oda.lw && !isLive(oda) && !standingOut(oda)) send(oda, nowMs);
    const wanted = Math.max(0, Math.floor(Number(set.elite.out) || 0));
    if (!wanted) return;
    const pool = knownPkers(nowMs).pool;
    let out = pool.filter(standingOut).length;
    if (out >= wanted) return;
    const free = pool.filter((profile) => profile.lw && !isLive(profile) && !standingOut(profile) && (inBackground ? inBackground(profile, nowMs) || (profile.restUntil ?? 0) > nowMs : true))
      .sort((a, b) => (Number(a.pk.sentAt) || 0) - (Number(b.pk.sentAt) || 0));
    for (const profile of free) {
      if (out >= wanted) break;
      if (send(profile, nowMs)) out++;
    }
  }

  // --- ::wd, the Wilderness section ---
  function summary(fitsFilter = () => true) {
    rebuild();
    const nowMs = Date.now();
    while (events.length && nowMs - events[0][0] > 60 * MINUTE) events.shift();
    const count = (kind) => events.filter(([, each]) => each === kind).length;
    const set = settings();
    const fighting = new Map();
    const going = bouts.filter((each) => each[0] > nowMs);
    for (const each of going) fighting.set(each[1], (fighting.get(each[1]) ?? 0) + 1);
    const worlds = [...worldCounts()].sort((a, b) => a[0] - b[0]).map(([world, bots]) => [world, bots, fighting.get(world) ?? 0]);
    const setLabel = (doing) => `${data().archetypes.get(doing.set)?.label ?? doing.set} (${gp(Number(doing.worth) || 0)})`;
    const out = [...wild.values()].filter((entry) => !entry.prey && fitsFilter(entry.profile));
    const bySpot = new Map();
    let others = 0;
    for (const entry of wild.values()) {
      if (!fitsFilter(entry.profile)) continue;
      const row = bySpot.get(entry.spot) ?? [0, 0];
      row[entry.prey ? 1 : 0]++;
      if (entry.prey) others++;
      bySpot.set(entry.spot, row);
    }
    const spots = [...bySpot].map(([id, [pkersThere, othersThere]]) => [spotOf(id).label, pkersThere, othersThere]).sort((a, b) => (b[1] + b[2]) - (a[1] + a[2])).slice(0, 8);
    const rows = [...out].sort((a, b) => (b.doing.kills - a.doing.kills) || (b.doing.worth - a.doing.worth)).slice(0, 12)
      .map((entry) => [nameOf(entry.profile), `${entry.profile.pk.cls}, ${TYPES[entry.profile.pk.type]?.label ?? entry.profile.pk.type}`, spotOf(entry.spot).label, entry.world,
        setLabel(entry.doing), entry.doing.kills, Math.round(Number(entry.doing.lootValue) || 0), Math.round(Math.max(0, Number(entry.doing.left) || 0))]);
    let pkers = 0;
    let cast = 0;
    const top = [];
    const pair = [];
    let roaming = null;
    for (const profile of knownPkers(nowMs).pkers) {
      const pk = profile?.pk;
      if (!pk?.type || !fitsFilter(profile)) continue;
      pkers++;
      if (pk.cast) cast++;
      if (pk.rec?.kills > 0) top.push([nameOf(profile), pk.rec.kills, pk.rec.deaths, Math.round(Number(pk.rec.won) || 0), Number(pk.rec.best) || 0, pk.skill]);
      if (pk.roamer) {
        const doing = profile.lw?.doing?.kind === "pk" ? profile.lw.doing : null;
        roaming = [nameOf(profile), doing ? spotOf(doing.key).label : "at the bank", Number(doing?.world) || 0, doing ? setLabel(doing) : "", Number(doing?.kills) || 0,
          Number(pk.rec?.kills) || 0, Number(pk.rec?.deaths) || 0, Math.round(Number(pk.rec?.won) || 0)];
      }
      if (pk.elite && !pk.roamer && standingOut(profile)) {
        const doing = profile.lw.doing;
        pair.push([nameOf(profile), spotOf(doing.key).label, Number(doing.world) || 0, setLabel(doing), doing.kills, Math.round(Math.max(0, Number(doing.left) || 0))]);
      }
    }
    top.sort((a, b) => b[1] - a[1]);
    return { worlds, max: set.worlds.max, perWorld: set.worlds.perWorld, out: out.length, others, spots, pkers, cast,
      hour: { trips: count("trip"), fights: count("fight"), hunts: count("hunt"), kills: count("kill"), escapes: count("escape"),
        loot: events.reduce((sum, [, kind, value]) => sum + (kind === "kill" ? value : 0), 0) },
      fightsNow: going.slice(-40).map(([until, world, a, b, where]) => [world, a, b, where, Math.round((until - nowMs) / 1000)]),
      pair, roamer: roaming, rows, top: top.slice(0, 6),
      kills: [...recent].reverse().slice(0, 10).map(([at, killer, victim, where, world, value]) => [Math.round((nowMs - at) / 1000), killer, victim, where, world, value]) };
  }

  return { naming, born, identity, isPker, pick, pickWild, work, finish, keepOf, tick, summary, leave, kitOf, data, settings };
}

module.exports = { createPaperPking, TYPES, DEFAULTS, seeded, gp };
