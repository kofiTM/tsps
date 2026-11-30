"use strict";
// PKer approaches, skill and manners are separate. The existing fight profile ID supplies combat
// tuning and target preferences. Skill sets the tier and manners supply chat and emotes.
//
// tsps asks for a bot's profile, its aggro on real players and its pile-jump chance through its events
// (player-bots:pvp-profile, pvp-real-player-aggro, pvp-pj-chance; CUSTOM.md, "Events we added to tsps"),
// and gets the personality's. A bot's own profile keeps its tier's id, as tsps compares profile ids in
// places.
const { listen } = require("./events");

const REGISTRY = Symbol.for("tsps-population.pk-personas");
const TIERS = ["novice", "standard", "veteran", "elite"];
// Profile numbers that are chances (0-1) or HP ratios; the rest (tiles, ms) only stay positive.
const CHANCE = /Chance$|Ratio$/;

/** The same numbers for the same text, so a PKer from before personalities always gets the same one. */
function seeded(text) {
  let seed = 0x9e3779b9;
  for (const char of String(text)) seed = (Math.imul(seed ^ char.charCodeAt(0), 0x85ebca6b) + 0x632be59b) | 0;
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function weighted(weights, random) {
  const entries = Object.entries(weights ?? {}).filter(([, weight]) => weight > 0);
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = random() * total;
  for (const [key, weight] of entries) {
    if ((roll -= weight) < 0) return key;
  }
  return entries[entries.length - 1]?.[0];
}

function mannersOf(data, persona) {
  const saved = persona?.manners;
  if (saved && Object.hasOwn(data?.manners ?? {}, saved)) return saved;
  return data?.types?.[persona?.type]?.legacyManners;
}

function describePersona(data, persona) {
  const type = data?.types?.[persona?.type];
  return { approach: data?.approaches?.[type?.approach], manners: data?.manners?.[mannersOf(data, persona)] };
}

/**
 * `archetypes`: tsps's archetypes by id; `classOf(archetypeId)`: its build class (pure, zerker, main,
 * hybrid, f2p); `minimumTier(archetypeId)`: the lowest tier tsps lets play it; `getPvpProfile`: tsps's
 * profiles by id.
 */
function createPersonas({ data, archetypes, classOf, minimumTier, getPvpProfile }) {
  const types = data?.types ?? {};
  const classes = data?.classes ?? {};
  const thresholds = data?.tiers ?? { standard: 25, veteran: 55, elite: 80 };
  const slide = Number(data?.slide ?? 0.6);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  // The skill a PKer plays at: what was rolled, stretched around 50 and shifted (data.lift), so the
  // same PKers keep their order and their fumblers while more of them play like sweats. What's
  // saved stays as rolled, so the lift can change without touching the cast.
  const lift = data?.lift ?? {};
  const skillOf = (persona) =>
    Math.round(clamp(50 + (Number(persona?.skill ?? 50) - 50) * Number(lift.stretch ?? 1) + Number(lift.shift ?? 0), 1, 99));

  /** A skill around the class's centre: a bell from the sum of three rolls, a little lower at low levels;
   *  now and then (anySkillChance) anything at all, as any build has its naturals and its fumblers. */
  function rollSkill(combat, cls, random) {
    const [centre, spread] = classes[cls]?.skill ?? [50, 20];
    if (random() < Number(data?.anySkillChance ?? 0)) return Math.round(1 + random() * 98);
    const bell = (random() + random() + random()) / 1.5 - 1;
    const low = combat < (data?.lowCombat?.below ?? 0) ? Number(data.lowCombat.skill ?? 0) : 0;
    const aptitude = weighted(classes[cls]?.aptitude, random);
    return Math.round(clamp(centre + bell * spread * 1.6 + low + Number(data?.aptitudeOffsets?.[aptitude] ?? 0), 1, 99));
  }

  /** The skill a tier starts at (novice 0). */
  const threshold = (tierId) => Number(thresholds[tierId] ?? 0);

  /** A new personality and skill for a PKer on this build (or, given `buildClass`, a bot of that class whatever
   *  its build: another plugin's, a Last Man Standing bot's). */
  function roll(archetypeId, combat, random = Math.random, buildClass = null) {
    const cls = buildClass ?? classOf(archetypeId);
    const type = weighted(classes[cls]?.weights ?? Object.fromEntries(Object.keys(types).map((key) => [key, 1])), random);
    const skill = rollSkill(combat, cls, random);
    const manners = weighted(data?.mannerWeights, random);
    return { type, skill, ...(manners && { manners }) };
  }

  /** The tier the skill earns, never under what tsps lets the build be played at. */
  function tierFor(persona, archetypeId) {
    const skill = skillOf(persona);
    const earned = TIERS.reduce((tier, id, index) => (index > 0 && skill >= Number(thresholds[id] ?? 101) ? index : tier), 0);
    return TIERS[Math.max(earned, TIERS.indexOf(minimumTier(archetypeId)))];
  }

  const profiles = new Map(); // "tier|skill|type" -> frozen profile

  /** The bot's own profile: its tier's, part of the way to the next tier by skill, nudged by personality. */
  function profileFor(persona, tierId) {
    const skill = skillOf(persona);
    const key = `${tierId}|${skill}|${persona.type}`;
    const cached = profiles.get(key);
    if (cached) return cached;
    const base = getPvpProfile(tierId);
    const index = TIERS.indexOf(base?.id ?? tierId);
    const next = getPvpProfile(TIERS[Math.min(TIERS.length - 1, index + 1)]) ?? base;
    const floor = index > 0 ? Number(thresholds[TIERS[index]] ?? 0) : 0;
    const ceiling = index < TIERS.length - 1 ? Number(thresholds[TIERS[index + 1]] ?? 100) : 100;
    const within = clamp((skill - floor) / Math.max(1, ceiling - floor), 0, 1) * slide;
    const nudge = types[persona.type]?.nudge ?? {};
    const out = {};
    for (const [field, value] of Object.entries(base ?? {})) {
      const toward = next?.[field];
      // tsps gates whole features on the tier number (prayers from 2, flicking from 3), so it stays whole.
      if (field === "confidenceTier") {
        out[field] = value;
      } else if (typeof value === "number") {
        let number = typeof toward === "number" ? value + (toward - value) * within : value;
        if (typeof nudge[field] === "number") number += nudge[field];
        out[field] = CHANCE.test(field) ? clamp(number, 0, field.endsWith("Ratio") ? 0.9 : 1) : Math.max(field.endsWith("Tiles") ? 3 : 0, number);
      } else if (value && typeof value === "object" && typeof value.min === "number") {
        const lerp = (part) => Math.round(value[part] + ((toward?.[part] ?? value[part]) - value[part]) * within);
        out[field] = Object.freeze({ min: lerp("min"), max: Math.max(lerp("min"), lerp("max")) });
      } else {
        out[field] = value;
      }
    }
    // A tier tsps runs without some numbers (novice has no style reaction) keeps going without them.
    for (const [field, value] of Object.entries(nudge)) {
      if (!(field in out) && typeof value === "number") out[field] = value;
    }
    out.id = base?.id ?? tierId;
    const profile = Object.freeze(out);
    profiles.set(key, profile);
    return profile;
  }

  /** A PKer from before personalities: the same personality for the same name, its skill raised to the
   *  tier tsps keeps their build for. */
  function forName(name, archetypeId, combat) {
    const persona = roll(archetypeId, combat, seeded(name));
    persona.skill = Math.max(persona.skill, threshold(minimumTier(archetypeId)));
    return persona;
  }

  const traitsByProfile = new Map();
  function traits(persona) {
    const type = types[persona?.type];
    if (!type) return null;
    const manners = mannersOf(data, persona);
    if (!manners) return type;
    const key = `${persona.type}|${manners}`;
    if (!traitsByProfile.has(key)) traitsByProfile.set(key, { ...type, ...data.manners[manners] });
    return traitsByProfile.get(key);
  }

  function migrate(persona) {
    const manners = mannersOf(data, persona);
    if (manners) persona.manners = manners;
  }

  return { roll, forName, tierFor, profileFor, threshold, skillOf, traits, migrate, TIERS };
}

/**
 * Puts the personalities to work through tsps's PvP events (CUSTOM.md, "Events we added to tsps").
 * `personaOf(state)` gives a bot's { persona, profile } by its tsps state, `traitsOfPlayer(player)` a
 * PKer's traits by player; both null for anyone else, who fights as tsps has them. Returns which parts
 * are on.
 */
function guardPersonas({ api, personaOf, traitsOfPlayer, random = Math.random }) {
  const registry = (globalThis[REGISTRY] ??= {});
  registry.profile = (request) => {
    const own = personaOf(request.state)?.profile;
    if (own) request.profile = own;
  };
  // tsps's own rule (deep Wilderness) stands; on top, a PKer goes for a real player in reach as often
  // as their personality does.
  registry.aggro = (request) => {
    if (request.prioritize || request.target?.isPlayerBot?.() === true) return;
    const traits = traitsOfPlayer(request.source);
    if (traits != null && random() < Number(traits.aggro ?? 0)) request.prioritize = true;
  };
  registry.pj = (request) => {
    const traits = personaOf(request.state)?.traits;
    if (traits && typeof traits.pj === "number") request.chance = traits.pj;
  };
  return {
    profile: listen(api, registry, "player-bots:pvp-profile", "profile"),
    aggro: listen(api, registry, "player-bots:pvp-real-player-aggro", "aggro"),
    pj: listen(api, registry, "player-bots:pvp-pj-chance", "pj"),
  };
}

module.exports = { createPersonas, describePersona, guardPersonas, seeded };
