"use strict";

/**
 * Builds for the normal progressive bots (server custom, kofi, 2026-11-25), from Luka's Living World
 * (data/living/builds.json): main, level 3 skiller, range pure, low-prayer pure, g maul pure, obby mauler, zerker.
 *
 *   assign(profile)        once: a bot that has a build keeps it; one that never played rolls by weight; one that has
 *                          played gets a build its saved levels still fit (a 1 Defence bot can be a pure, a combat 3 one
 *                          a skiller), else main. Ironmen, GIMs and Zezima: none (main).
 *   capOf(profile, skill)  the highest level it may reach in that skill (99 when not capped)
 *   room(profile, skill, xp) XP it may still gain there
 *   weigh(profile, weights, groups) the planner: groups it can't train are dropped, its interests weigh more
 *   meleeSkills(profile, levels) melee skills it may train now (combat style)
 *
 * Enforced by Progressive.PlayerBots.js with an XP block (onCanGainExperience) for live bots, and by
 * living/World.Living.js in the background.
 */

const fs = require("fs");
const path = require("path");

const BUILDS_PATH = path.join(__dirname, "..", "..", "data", "living", "builds.json");
const LOADOUTS_PATH = path.join(process.cwd(), "data", "definitions", "pvp-bot-loadouts.json");
const PK_SKILLS = ["attack", "defence", "strength", "hitpoints", "ranged", "prayer", "magic"];
const MELEE = ["attack", "strength", "defence"];
const COMBAT_GROUPS = ["melee", "ranged", "magic", "slayer", "prayer"];
const IRON_MODES = new Set(["ironman", "hardcore", "group", "group-hardcore", "group-unranked"]);

const LEVEL_XP = (() => {
  const table = [0, 0];
  let points = 0;
  for (let level = 1; level < 99; level++) {
    points += Math.floor(level + 300 * Math.pow(2, level / 7));
    table[level + 1] = Math.floor(points / 4);
  }
  table[100] = 200000000;
  return table;
})();
function levelFor(xp) {
  let level = 1;
  while (level < 99 && xp >= LEVEL_XP[level + 1]) level++;
  return level;
}
// The most XP a skill may hold and stay at `level`.
const ceilingXp = (level) => (level >= 99 ? 200000000 : LEVEL_XP[level + 1] - 1);

function hash(text) {
  let value = 2166136261;
  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

function createBuilds({ core, log = () => {} }) {
  const raw = JSON.parse(fs.readFileSync(BUILDS_PATH, "utf8")).builds ?? {};
  let archetypes = [];
  try {
    archetypes = JSON.parse(fs.readFileSync(LOADOUTS_PATH, "utf8")).archetypes ?? [];
  } catch (error) {
    log("builds_loadouts_failed", { error: String(error?.message ?? error) });
  }
  const builds = new Map();
  for (const [id, spec] of Object.entries(raw)) {
    const pk = spec.pk ? archetypes.find((entry) => entry.id === spec.pk) : null;
    if (spec.pk && !pk?.stats) {
      log("builds_unknown_pk", { build: id, pk: spec.pk });
      continue;
    }
    const fromPk = (name) => pk.stats[PK_SKILLS.indexOf(name)];
    const caps = { ...Object.fromEntries((spec.limit ?? []).map((name) => [name, fromPk(name)])), ...(spec.caps ?? {}) };
    builds.set(id, { ...spec, id, caps });
  }
  if (!builds.has("main")) builds.set("main", { id: "main", label: "main", weight: 1, caps: {} });
  const main = builds.get("main");
  const skillIndex = new Map(core.Skill.values().map((skill) => [String(skill.getName?.() ?? "").toLowerCase(), skill.getIndex()]));

  const eligible = (profile) => !!profile && !IRON_MODES.has(profile.mode) && profile.special !== "zezima" && !profile.test;
  // A cast PKer keeps the caps of its own archetype, whatever its build (living/Pking.Living.js born: profile.pk.caps,
  // skill name -> level): a cast pure stays a pure in the game and in the background.
  const ownBuilds = new WeakMap();
  const buildOf = (profile) => {
    if (!eligible(profile)) return main;
    const base = builds.get(profile.build) ?? main;
    const caps = profile.pk?.caps;
    if (!caps || typeof caps !== "object" || !Object.keys(caps).length) return base;
    let own = ownBuilds.get(caps);
    if (!own || own.base !== base) {
      own = { base, build: { ...base, label: `PKer (${String(profile.pk.archetype ?? "").replace(/_/g, " ")})`, caps: { ...base.caps, ...caps }, pk: profile.pk.archetype ?? base.pk } };
      ownBuilds.set(caps, own);
    }
    return own.build;
  };

  function fits(build, profile) {
    const xp = profile.xp;
    if (!Array.isArray(xp)) {
      // Never played: level 3, fits all. Played but no saved levels (an old profile): only main is safe.
      const played = profile.sessions > 0 || profile.history?.length > 0 || profile.kitGiven === true;
      return !played || build === main;
    }
    return Object.entries(build.caps).every(([name, cap]) => {
      const index = skillIndex.get(name);
      if (index === undefined) return true;
      return levelFor(Number(xp[index]) || 0) <= cap;
    });
  }

  function assign(profile) {
    if (!eligible(profile) || builds.has(profile.build)) return buildOf(profile);
    const candidates = [...builds.values()].filter((build) => fits(build, profile));
    const total = candidates.reduce((sum, build) => sum + Number(build.weight ?? 1), 0);
    let roll = hash(`build:${profile.name}`) / 4294967296 * total;
    const chosen = candidates.find((build) => (roll -= Number(build.weight ?? 1)) < 0) ?? main;
    profile.build = chosen.id;
    return chosen;
  }

  const capOf = (profile, skill) => buildOf(profile).caps[skill] ?? 99;
  const room = (profile, skill, xp) => {
    const cap = buildOf(profile).caps[skill];
    return cap == null ? Infinity : Math.max(0, ceilingXp(cap) - xp);
  };
  const peaceful = (profile) => buildOf(profile).peaceful === true;
  const label = (profile) => buildOf(profile).label ?? "main";

  /** Melee skills it may still train (levels: skill name -> level); empty when all three are capped. */
  function meleeSkills(profile, levels) {
    if (peaceful(profile)) return [];
    return MELEE.filter((name) => (levels(name) ?? 1) < capOf(profile, name));
  }

  /** The planner's groups: what it can't train goes, its interests weigh more. Returns the groups to drop. */
  function weigh(profile, weights, levels) {
    const build = buildOf(profile);
    if (build === main) return [];
    const drop = [];
    const capped = (name) => (levels(name) ?? 1) >= capOf(profile, name);
    for (const group of Object.keys(weights)) {
      let gone = false;
      if (build.peaceful && COMBAT_GROUPS.includes(group)) gone = true;
      else if (group === "melee") gone = MELEE.every(capped);
      else if (group === "slayer") gone = MELEE.every(capped) && capped("ranged");
      else if (["ranged", "magic", "prayer"].includes(group)) gone = capped(group);
      if (gone) {
        drop.push(group);
        weights[group] = 0;
        continue;
      }
      const interest = build.interests?.[group] ?? (group === "melee"
        ? Math.max(...MELEE.map((name) => build.interests?.[name] ?? 1)) : 1);
      weights[group] = Number(weights[group] ?? 1) * interest;
    }
    return drop;
  }

  log("builds_ready", { builds: [...builds.keys()] });
  return { assign, buildOf, capOf, room, peaceful, label, meleeSkills, weigh, eligible, list: () => [...builds.values()] };
}

module.exports = { createBuilds, ceilingXp, levelFor };
