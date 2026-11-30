"use strict";
// The PK cast: recurring player killers who bank at their home (Edgeville, or Varrock east bank for F2P builds;
// data/pk.json homes), walk over the ditch to fight in the low Wilderness and walk back to the bank
// to restock when their food runs low or their trip is over, as real PKers do. Most log in already
// out there mid-trip (logInOut), so the fighting is in the Wilderness and only some are at the bank;
// one who dies comes back at the bank. Each has one build of tsps's own (data/definitions/pvp-bot-loadouts.json),
// pinned so the same face always comes back as the same kind of PKer, with their own levels on it
// (a main needn't be maxed: 92s) and often their own spec weapon (data/pk.json). tsps's PvP brain
// does the fighting, and its rules for a bot killed in the Wilderness apply (DeathLoot.PlayerBots):
// a real killer gets blood money and what a player's death would drop, and the bot's kit comes
// back free when it restocks at the bank.
const fs = require("node:fs");
const path = require("node:path");
const { createPersonas, guardPersonas } = require("./persona");
const { createTactics } = require("./tactics");
const { createPins } = require("./pins");
const { createNaton } = require("./naton");
const { loadNatonModel } = require("./natonModel");
const { createTakeover } = require("./takeover");

const COMBAT = ["ATTACK", "DEFENCE", "STRENGTH", "HITPOINTS", "RANGED", "PRAYER", "MAGIC"];
// Skill capes by the skill in their name: one for a skill under 99 can't be worn.
const CAPE_SKILLS = { attack: 0, defence: 1, strength: 2, hitpoints: 3, ranging: 4, prayer: 5, magic: 6 };
// A PKer's gear level aims at this tier's range (fashion.json tiers).
const PKER_TIER = "pker";
const FIGHT_CHECK_MS = 3000;
// A fight goes nowhere when, in combat this long, neither side loses enough to be dead within the second at that
// rate, its food counted at the third a bite: the PKer leaves it, as a player would.
const STALEMATE_MS = 60000;
const STALEMATE_DEATH_MS = 10 * 60000;
const FOOD_HEAL = 15;
// The Wilderness's south edge, the ditch at Edgeville and north of the Grand Exchange, which a run home crosses; and
// how near the opponent a runner was fighting must be to count as on its heels.
const DITCH_Y = 3520;
const CHASE_TILES = 12;
// A runner that hasn't moved this long (not frozen) is stuck: it teleports.
const RUN_STUCK_MS = 6000;
// The hybrid class's skill (centre, spread) before hybrids sat higher (11-03): a hybrid rolled then is
// moved once onto the class's spread now, keeping its place in the old one.
const HYBRID_SKILL_BEFORE = [62, 22];
const HYBRID_SKILL_VERSION = 1;
const HOME_TILES = 6;
const WALK_RETRIES = 3;
// A walk standing still this long starts afresh; a PKer between fights strolls to a spot this near.
const STALL_MS = 6000;
const ROAM_TILES = 24;
// A hunting PKer (Bounty Hunter) holds its prey as its target this long between re-aims, fights them within the
// first distance when it may attack them, else walks up to the second and waits there, and turns its walk towards
// them again when they've moved the third from its end.
const HUNT_HOLD_MS = 60000;
const HUNT_CHASE_TILES = 12;
const HUNT_CLOSE_TILES = 2;
const HUNT_REAIM_TILES = 4;
const DITCH_WAIT_Y = DITCH_Y + 7;
const OFF_MS = 30_000;
// Prey too shallow for their levels' gap: the PKer waits this many tiles past the first deep enough one straight north
// of them (within this much of it), and looks this far north for it.
const HUNT_WAIT_DEEPER = 3;
const HUNT_WAIT_TILES = 2;
const HUNT_MEET_SEARCH = 160;

function combatLevel(stats) {
  const [attack, defence, strength, hp, ranged, prayer, magic] = stats;
  const base = Math.floor((defence + hp + Math.floor(prayer / 2)) * 0.2535) + 1;
  return Math.min(126, Math.max(3, Math.floor(base + Math.max((attack + strength) * 0.325, Math.floor(ranged * 1.5) * 0.325, Math.floor(magic * 1.5) * 0.325))));
}

/** The same numbers for the same name, so a PKer from before styles still gets one look for good. */
function seededRandom(text) {
  let seed = 0;
  for (const char of String(text)) seed = (Math.imul(seed, 31) + char.charCodeAt(0)) | 0;
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function weighted(pairs, random) {
  const total = pairs.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = random() * total;
  for (const [value, weight] of pairs) {
    if ((roll -= weight) < 0) return value;
  }
  return pairs[pairs.length - 1]?.[0];
}

/** `bots(file)` loads a module of tsps's bots plugin. Throws when tsps has changed too much. */
/** `react(kind, bot, member, other)`: a PKer engaging a real player ("fight") or running ("flee"), for
 *  the director to put words to. */
/** `fashion` (fashion.js) and `skillCapes` (looks.json's, by skill): what a PKer's gear level does to
 *  their own pieces, and the capes of their 99s. */
function createPk({ api, core, data, bots, say, verbose = false, react = () => {}, fashion = null, skillCapes = {} }) {
  const loadoutsFile = path.join(process.cwd(), "data", "definitions", "pvp-bot-loadouts.json");
  const tspsData = JSON.parse(fs.readFileSync(loadoutsFile, "utf8"));
  const archetypes = new Map(tspsData.archetypes.map((archetype) => [archetype.id, archetype]));
  const { applyGeneratedPvpLoadout } = bots("behaviours/policies/PvpLoadoutPolicy.PlayerBots.js");
  const { buildRoamingPvpMetadata, getPvpProfile } = bots("behaviours/pvp/PvpAssignment.PlayerBots.js");
  const { createWalkToAction } = bots("brain/actions/WalkTo.PlayerBots.js");
  const { clearMovementRequest } = bots("behaviours/navigation/Navigation.PlayerBots.js");
  const { setModePvp } = bots("behaviours/state/State.PlayerBots.js");
  const { getActiveBotRuntime } = bots("runtime/RuntimeRegistry.PlayerBots.js");
  for (const [name, value] of Object.entries({ applyGeneratedPvpLoadout, buildRoamingPvpMetadata, getPvpProfile, createWalkToAction, setModePvp, getActiveBotRuntime })) {
    if (typeof value !== "function") throw new Error(`${name} is gone`);
  }
  let isFood;
  try {
    ({ isFoodItem: isFood } = require(path.join(__dirname, "..", "..", "items", "Food.plugin")));
  } catch {
    isFood = null;
  }
  if (typeof isFood !== "function") {
    const foods = /shark|karambwan|anglerfish|manta ray|monkfish|lobster|swordfish|tuna|pie|cake|pizza|potato|sea turtle|dark crab/i;
    isFood = (id) => foods.test(core.ItemDefinition.forId(id)?.getName?.() ?? "");
  }

  // Where each archetype is offered: its first Edgeville loadout, else any (tsps picks the
  // archetype from the bot's loadout, so the pinned one must be in it).
  const loadoutOf = new Map();
  for (const loadout of [...tspsData.loadouts].sort((a, b) => Number(b.tags?.includes("edge")) - Number(a.tags?.includes("edge")))) {
    for (const id of loadout.archetypes ?? []) if (!loadoutOf.has(id)) loadoutOf.set(id, loadout.id);
  }
  // tsps runs a bot as a hybrid (switching styles, praying) when its loadout is tagged "hybrid"
  // (PvpAssignment's preferredCombatStyle); data.hybridShare keeps those rare, as at Edgeville.
  const loadoutTags = new Map(tspsData.loadouts.map((loadout) => [loadout.id, loadout.tags ?? []]));
  const engagementPlans = data.tactics?.engagementPlans ?? {};
  const isHybrid = (archetypeId) => !engagementPlans[archetypeId] && (loadoutTags.get(loadoutOf.get(archetypeId)) ?? []).includes("hybrid");
  const builds = data.builds.filter((build) => archetypes.has(build.archetype) && loadoutOf.has(build.archetype));

  // Personalities and skill (persona.js): a build's class, and the lowest tier tsps lets play it.
  const TIER_ORDER = ["novice", "standard", "veteran", "elite"];
  function classOf(archetypeId) {
    const tags = loadoutTags.get(loadoutOf.get(archetypeId)) ?? [];
    const defence = Number(archetypes.get(archetypeId)?.stats?.[1] ?? 99);
    if (tags.includes("f2p")) return "f2p";
    if (defence <= 1) return "pure";
    if (defence < 60) return "zerker";
    return isHybrid(archetypeId) ? "hybrid" : "main";
  }
  const minimumTier = (archetypeId) => {
    const allowed = allowedProfiles(archetypes.get(archetypeId) ?? {});
    return TIER_ORDER.find((id) => allowed.includes(id)) ?? "novice";
  };
  const personas = data.personas ? createPersonas({ data: data.personas, archetypes, classOf, minimumTier, getPvpProfile }) : null;
  const missing = data.builds.length - builds.length;
  if (missing > 0) say(`${missing} PK builds name archetypes this tsps doesn't have; left out`);
  if (builds.length === 0) throw new Error("no PK build matches tsps's archetypes");

  const itemId = (key) => core.ItemIdentifiers[key];
  const specs = data.specs.melee.filter((spec) => Number.isInteger(itemId(spec.item)));
  const specIds = new Set(specs.map((spec) => itemId(spec.item)));
  for (const key of tspsData.combat?.specWeapons ?? []) if (Number.isInteger(itemId(key))) specIds.add(itemId(key));
  const meleeSpecIds = new Set(specs.map((spec) => itemId(spec.item)));
  const flat = (entry) => (Array.isArray(entry) ? entry.flatMap(flat) : entry && typeof entry === "object" ? flat(entry.item ?? []) : [entry]);
  const carriesMeleeSpec = (archetype) => (archetype.inventory ?? []).flatMap(flat).some((key) => meleeSpecIds.has(itemId(key)));

  // Their own look (data.styles): a piece of their own in some slots and their own kind or colour of
  // the build's body and legs, always one their levels can wear. Kept for good, put on at every restock.
  const styleOptions = (options) => (options ?? []).map((option) => ({ ...option, id: itemId(option.item) })).filter((option) => Number.isInteger(option.id));
  const styleSlots = Object.entries(data.styles?.slots ?? {}).map(([slot, options]) => [slot, styleOptions(options)]);
  const styleFamilies = (data.styles?.families ?? []).map((family) => ({ match: family.match.map((text) => text.toLowerCase()), options: styleOptions(family.options) }));
  const STYLE_SLOT = { head: 0, cape: 1, neck: 2, body: 4, shield: 5, legs: 7, hands: 9, feet: 10, ring: 12 };
  const LEVEL_OF = { attack: 0, defence: 1, strength: 2, ranged: 4, magic: 6 };
  // A piece is wearable by the needs listed with it and tsps's own item requirements (gloves have Defence ones).
  const wearable = (option, levels) => Object.entries(LEVEL_OF).every(([need, index]) => levels[index] >= (option[need] ?? 1)) && wears(levels, option.item);
  // F2P builds wear only what tsps's own F2P kits do (its item data has no members flag): their pieces and pools.
  const f2pItems = new Set();
  for (const archetype of tspsData.archetypes) {
    if (!(loadoutTags.get(loadoutOf.get(archetype.id)) ?? []).includes("f2p")) continue;
    for (const key of [...Object.values(archetype.equipment ?? {}), ...(archetype.inventory ?? [])].flatMap(flat)) {
      if (typeof key !== "string") continue;
      for (const item of key.startsWith("@") ? tspsData.pools?.[key.slice(1)] ?? [] : [key]) f2pItems.add(item);
    }
  }

  /** A PKer's own look: pieces by weight and, with a gear level, by how near their gear is to it; then,
   *  by their taste for fashion (their build's `kind`), clue pieces in the slots that matter least. */
  function newStyle(levels, random = Math.random, gear = null, kind = null) {
    const chance = data.styles?.chance ?? 0;
    const aim = fashion && gear != null ? fashion.aim(PKER_TIER, gear) : null;
    const pick = (options) => {
      const fits = options.filter((option) => wearable(option, levels) && (kind !== "f2p" || f2pItems.has(option.item)));
      if (fits.length === 0 || random() >= chance) return null;
      return aim == null ? weighted(fits.map((option) => [option.item, option.weight ?? 1]), random)
        : fashion.nearest(fits, aim, random, (option) => fashion.gearOf(option.item))?.item ?? null;
    };
    const slots = {};
    for (const [slot, options] of styleSlots) {
      const item = pick(options);
      if (item) slots[slot] = item;
    }
    // A 99 in a combat skill: its cape some of the time, trimmed for two or more.
    const capes = COMBAT.filter((key, index) => levels[index] >= 99 && skillCapes[key]).map((key) => skillCapes[key]);
    if (capes.length > 0 && random() < (data.styles?.skillCapes ?? 0)) {
      const [plain, trimmed] = capes[Math.floor(random() * capes.length)];
      const cape = capes.length > 1 && trimmed ? trimmed : plain;
      if (Number.isInteger(itemId(cape))) slots.cape = cape;
    }
    const families = {};
    styleFamilies.forEach((family, index) => {
      const item = pick(family.options);
      if (item) families[index] = item;
    });
    const [mean, spread] = data.fashion?.taste?.[kind] ?? [0, 0];
    const taste = Math.max(0, Math.min(1, mean + (random() * 2 - 1) * spread));
    if (taste > 0) dressUp(slots, levels, gear, kind, taste, random);
    return { slots, families, ...(taste > 0 ? { fashion: Math.round(taste * 100) / 100 } : {}) };
  }

  function allowedProfiles(archetype) {
    const ids = Object.keys(data.profiles);
    if (Array.isArray(archetype.minimumProfileIds) && archetype.minimumProfileIds.length > 0) return ids.filter((id) => archetype.minimumProfileIds.includes(id));
    const tier = Number(archetype.minimumConfidenceTier ?? 0);
    return ids.filter((id) => Number(getPvpProfile(id)?.confidenceTier ?? 2) >= tier);
  }

  /** A new PKer's build: a tsps archetype, their own levels on it, often their own spec weapon. A
   *  hybrid one hybridShare of the time (or as `hybrid` says), else one that sticks to a style. */
  function newBuild(random = Math.random, { hybrid, f2p, gear = null } = {}) {
    // An F2P build f2pShare of the time (their home is the GE's), else a members' one.
    const f2pShare = Number(data.f2pShare);
    const wantF2p = f2p ?? (Number.isFinite(f2pShare) ? random() < f2pShare : null);
    const share = Number(data.hybridShare);
    const wantHybrid = wantF2p ? false : hybrid ?? (Number.isFinite(share) ? random() < share : null);
    let pool = wantF2p == null ? builds : builds.filter((entry) => (classOf(entry.archetype) === "f2p") === wantF2p);
    if (wantHybrid != null) pool = pool.filter((entry) => isHybrid(entry.archetype) === wantHybrid);
    let build = weighted((pool.length > 0 ? pool : builds).map((entry) => [entry, entry.weight ?? 1]), random);
    // A personality and skill first; a build tsps keeps for better players goes to someone that good:
    // anyone less picks another of the same class that suits them, as novices play simpler builds.
    const persona = personas ? personas.roll(build.archetype, combatLevel(archetypes.get(build.archetype).stats), random) : null;
    if (persona && isHybrid(build.archetype)) persona.hybridSkill = HYBRID_SKILL_VERSION;
    if (persona) {
      const rank = (tier) => TIER_ORDER.indexOf(tier);
      const earned = personas.tierFor(persona, null);
      if (rank(minimumTier(build.archetype)) > rank(earned)) {
        const fits = (pool.length > 0 ? pool : builds).filter((entry) => classOf(entry.archetype) === classOf(build.archetype) && rank(minimumTier(entry.archetype)) <= rank(earned));
        if (fits.length > 0) build = weighted(fits.map((entry) => [entry, entry.weight ?? 1]), random);
        else persona.skill = Math.max(persona.skill, personas.threshold(minimumTier(build.archetype)));
      }
    }
    const archetype = archetypes.get(build.archetype);
    const levels = [...archetype.stats];
    if (random() < (data.vary?.chance ?? 0)) {
      COMBAT.forEach((key, index) => {
        const floor = data.vary.floors?.[key];
        if (levels[index] === 99 && floor && random() < 0.7) levels[index] = floor + Math.floor(random() * (99 - floor));
      });
    }
    let spec = null;
    if (carriesMeleeSpec(archetype) && random() < (data.specs.chance ?? 0)) {
      const fits = specs.filter((entry) => levels[0] >= (entry.attack ?? 1) && levels[2] >= (entry.strength ?? 1));
      // The dearest specs (above a medium risker's cap) mostly go to the rich, the ones who'd risk them.
      const wealth = Math.max(0, Number(gear ?? 50)) / 50;
      const weightOf = (entry) => (entry.weight ?? 1) * (valueOf(itemId(entry.item)) > (RISK.caps?.medium ?? Infinity) ? wealth * wealth : 1);
      if (fits.length > 0) spec = weighted(fits.map((entry) => [entry.item, weightOf(entry)]), random);
    }
    // The tier the skill earns; without personas, a tier by weight.
    const profiles = allowedProfiles(archetype);
    const profile = persona ? personas.tierFor(persona, archetype.id)
      : weighted((profiles.length > 0 ? profiles : ["standard"]).map((id) => [id, data.profiles[id] ?? 1]), random);
    return { archetype: archetype.id, loadout: loadoutOf.get(archetype.id), profile, levels, spec, combat: combatLevel(levels), style: newStyle(levels, random, gear, classOf(archetype.id)), persona };
  }

  /** Gives every PKer from before personalities one (always the same for the same name) and the tier
   *  their skill earns. A hybrid's skill from before hybrids sat higher is moved once onto the hybrid
   *  class's spread now (its place in the old one kept: HYBRID_SKILL_BEFORE). Returns how many changed. */
  function backfillPersonas(members) {
    if (!personas) return 0;
    let changed = 0;
    const [centre, spread] = data.personas?.classes?.hybrid?.skill ?? HYBRID_SKILL_BEFORE;
    for (const member of members) {
      const pk = member.pk;
      if (!pk || !archetypes.has(pk.archetype)) continue;
      const before = `${pk.persona?.type}|${pk.persona?.skill}|${pk.persona?.manners}|${pk.profile}`;
      pk.persona ??= personas.forName(member.name, pk.archetype, pk.combat ?? combatLevel(pk.levels ?? []));
      personas.migrate(pk.persona);
      if (isHybrid(pk.archetype) && pk.persona.hybridSkill !== HYBRID_SKILL_VERSION) {
        const [oldCentre, oldSpread] = HYBRID_SKILL_BEFORE;
        pk.persona.skill = Math.round(Math.max(1, Math.min(99, centre + (Number(pk.persona.skill) - oldCentre) * (spread / oldSpread))));
        pk.persona.hybridSkill = HYBRID_SKILL_VERSION;
      }
      pk.profile = personas.tierFor(pk.persona, pk.archetype);
      if (`${pk.persona.type}|${pk.persona.skill}|${pk.persona.manners}|${pk.profile}` !== before) changed++;
    }
    return changed;
  }

  /** Brings the cast's hybrids down to hybridShare: the extra ones get a new build that sticks to a
   *  style (and a look for it), keeping their name. Returns how many changed. */
  function rebalance(members) {
    const share = Number(data.hybridShare);
    if (!Number.isFinite(share)) return 0;
    const pkers = members.filter((member) => member.pk);
    const hybrids = pkers.filter((member) => isHybrid(member.pk.archetype));
    const extra = hybrids.length - Math.round(share * pkers.length);
    for (let changed = 0; changed < extra; changed++) {
      const member = hybrids.splice(Math.floor(Math.random() * hybrids.length), 1)[0];
      member.pk = newBuild(Math.random, { hybrid: false });
      member.levels = { ...(member.levels ?? {}), combat: member.pk.combat };
    }
    return Math.max(0, extra);
  }

  /** tsps's PvP state for a PKer, with their build pinned. */
  function metadata(member) {
    const pk = member.pk;
    const config = { pvp: { loadoutWeights: [pk.loadout], profileWeights: [pk.profile] } };
    const meta = buildRoamingPvpMetadata({ config, excludeF2p: false });
    return { ...meta, profileId: pk.profile, loadoutId: pk.loadout, generatedArchetypeId: pk.archetype,
      preferredCombatStyle: engagementPlans[pk.archetype] ? "range" : meta.preferredCombatStyle };
  }

  const byName = new Map(); // bot username (lowercase) -> member, while online

  // A PKer keeps their build after a fight (pins.js): tsps forgets the pinned archetype as each one
  // starts. Without tsps's preset builder, builds can change after the first fight (logged once).
  let pins = null;
  try {
    pins = createPins({ bots });
  } catch (error) {
    say(`PKers' builds can change after a fight: ${error?.message ?? error}`);
  }

  /** "player-bots:pvp-loadout": tsps has built a PKer's preset; their own build if tsps picked
   *  another, then their own levels, spec weapon and a cape their levels can wear go on it before tsps
   *  puts it on them. */
  function onLoadout({ player, state, preset }) {
    const member = byName.get(String(player?.getUsername?.() ?? "").toLowerCase());
    if (!member || !preset) return;
    const picked = pins?.repin(player, state, preset, member.pk.archetype);
    if (picked) note(player, `keeps their build (tsps had picked ${picked})`);
    const stats = preset.getStats?.();
    if (Array.isArray(stats) && stats.length >= COMBAT.length) member.pk.levels.forEach((level, index) => { stats[index] = level; });
    const inventory = preset.getInventory?.() ?? [];
    if (!engagementPlans[member.pk.archetype] && member.pk.spec && Number.isInteger(itemId(member.pk.spec))) {
      const slot = inventory.findIndex((item) => meleeSpecIds.has(item?.getId?.()));
      if (slot >= 0) inventory[slot] = new core.Item(itemId(member.pk.spec), 1);
    }
    const equipment = preset.getEquipment?.() ?? [];
    equipment.forEach((item, index) => {
      const name = String(item?.getDefinition?.()?.getName?.() ?? "").toLowerCase();
      const skill = Object.keys(CAPE_SKILLS).find((key) => name.startsWith(`${key} cape`));
      if (skill && (stats?.[CAPE_SKILLS[skill]] ?? 99) < 99 && Number.isInteger(itemId(data.capeInstead))) {
        equipment[index] = new core.Item(itemId(data.capeInstead), 1);
      }
    });
    // Their own look on the build: their pieces, and their kind of the build's body and legs. tsps's kit is
    // a list in its own order, not by slot: a piece takes the place of what the kit has in its slot.
    const style = member.pk.style ?? (member.pk.style = newStyle(member.pk.levels, seededRandom(member.name), member.gear, classOf(member.pk.archetype)));
    const slotOf = (item) => item?.getDefinition?.()?.getEquipmentType?.()?.getSlot?.() ?? -1;
    // A piece above what they risk this session stays at the bank; a shield-slot piece only takes the place of
    // the kit's own (a two-hander has none); no top at all is a look of its own.
    const cap = capOf(member);
    for (const [slot, key] of Object.entries(style.slots ?? {})) {
      if (STYLE_SLOT[slot] == null) continue;
      const index = equipment.findIndex((item) => slotOf(item) === STYLE_SLOT[slot]);
      if (key === NO_TOP) {
        if (index >= 0) equipment.splice(index, 1);
        continue;
      }
      if (!Number.isInteger(itemId(key)) || (cap != null && valueOf(itemId(key)) > cap)) continue;
      const piece = new core.Item(itemId(key), 1);
      if (index >= 0) equipment[index] = piece;
      else if (slot !== "shield") equipment.push(piece);
    }
    equipment.forEach((item, index) => {
      const name = String(item?.getDefinition?.()?.getName?.() ?? "").toLowerCase();
      const family = name ? styleFamilies.findIndex((entry) => entry.match.some((text) => name.includes(text))) : -1;
      const key = family >= 0 ? style.families?.[family] : null;
      if (key && Number.isInteger(itemId(key)) && (cap == null || valueOf(itemId(key)) <= cap)) equipment[index] = new core.Item(itemId(key), 1);
    });
    capRisk(member, preset);
    // What they go out in, once a session, for the verbose log.
    if (verbose && !dressedThisSession.has(member)) {
      dressedThisSession.add(member);
      const worn = equipment.filter(Boolean).map((item) => item.getDefinition?.()?.getName?.() ?? item.getId?.()).join(", ");
      const carried = [...equipment, ...(preset.getInventory?.() ?? [])].reduce((sum, item) => sum + worth(item), 0);
      note(player, `goes out in ${worn} (${riskOf(member) ?? "?"} risk, carrying ${Math.round(carried / 1000)}K)`);
    }
  }
  const dressedThisSession = new WeakSet(); // members whose kit the verbose log has shown this session

  const between = ([min, max], random = Math.random) => min + random() * (max - min);
  const tile = (place) => new core.Location(place.x, place.y, place.z ?? 0);
  const near = (player, place, tiles) => {
    const at = player.getLocation();
    return at.getZ() === (place.z ?? 0) && Math.max(Math.abs(at.getX() - place.x), Math.abs(at.getY() - place.y)) <= tiles;
  };
  const nearAt = (a, b, tiles) => a.z === b.z && Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= tiles;
  const foodLeft = (player) => player.getInventory().getValidItems().filter((item) => isFood(item.getId())).length;
  const minFoodOf = (trip) => (trip.minFood ??= Array.isArray(data.minFood) ? Math.round(between(data.minFood)) : Number(data.minFood ?? 2));
  const inCombat = (player) => !!(player.getCombat?.()?.getTarget?.() || player.getCombat?.()?.getAttacker?.());
  const scatter = (place, radius) => ({ x: place.x + Math.round((Math.random() * 2 - 1) * radius), y: place.y + Math.round((Math.random() * 2 - 1) * radius), z: place.z ?? 0 });
  /** A tile within `radius` of `place` that nothing stands on (a bank booth, a wall), else the place itself. */
  function freeTile(place, radius) {
    const regions = api.getRegionManager?.() ?? null;
    for (let attempt = 0; attempt < 12; attempt++) {
      const candidate = tile(scatter(place, radius));
      if (!regions?.blocked?.(candidate, null)) return candidate;
    }
    return tile(place);
  }

  const trips = new WeakMap(); // bot -> { phase, until, walk, tries, leaving, restocked }
  const note = (player, text) => verbose && say(`${player.getUsername?.()} (PKer) ${text}`);
  const lastTile = new WeakMap();

  // Bounty Hunter in the open Wilderness (0-tsps-bounty): a PKer given a real player to hunt heads out for them
  // straight from the bank, walks to them over the Wilderness and fights them first (its tsps PvP target).
  const hunts = new Map(); // bot username (lowercase) -> the real player it hunts
  const offUntil = new WeakMap(); // player -> when rogue PKers may engage again
  const assignedTo = (bot) => hunts.get(bot.getUsername().toLowerCase()) ?? null;
  const huntOf = (bot) => {
    const hunted = assignedTo(bot);
    return hunted && hunted.isRegistered?.() !== false && core.Wilderness?.isIn?.(hunted) === true ? hunted : null;
  };
  const tileOf = (player) => {
    const at = player.getLocation();
    return { x: at.getX(), y: at.getY(), z: at.getZ() };
  };
  const tilesApart = (a, b) => Math.max(Math.abs(a.getLocation().getX() - b.getLocation().getX()), Math.abs(a.getLocation().getY() - b.getLocation().getY()));
  // Keep near a quarry at the ditch so the hunt can resume as soon as it crosses the PvP line.
  function ditchWaitTile(bot) {
    const quarry = assignedTo(bot);
    if (!quarry || quarry.isRegistered?.() === false) return null;
    const { x, y, z } = tileOf(quarry);
    if (z !== 0 || Math.abs(y - DITCH_Y) > 6) return null;
    const goal = { x, y: DITCH_WAIT_Y, z };
    return core.Wilderness.isInLocation(tile(goal)) ? goal : null;
  }

  /** Clear this pairing on one actor, including a target that only the bot brain has picked. */
  function dropOpponent(player, other, nowMs) {
    const combat = player.getCombat();
    const pvp = getActiveBotRuntime().runtime?.botStatesByName.get(player.getUsername())?.pvp;
    if (pvp && (pvp.targetPlayer === other || pvp.targetUsername === other.getUsername())) {
      pvp.targetPlayer = null;
      pvp.targetUsername = null;
      pvp.endsAt = 0;
      pvp.nextActionAt = nowMs + 1200;
      if (!combat.getTarget()) player.getMovementQueue().reset();
      if (naton?.isEnrolled(player)) naton.unenroll(player);
      clearMovementRequest(player);
    }
    if (combat.getTarget() === other) combat.reset();
  }

  function partWays(a, b, nowMs) {
    dropOpponent(a, b, nowMs);
    dropOpponent(b, a, nowMs);
    // Release the old pairing in singles. Pending hits and the logout timer still run normally.
    a.getCombat().clearAttackerIf(b);
    b.getCombat().clearAttackerIf(a);
  }

  function walkAway(bot, player) {
    const at = tileOf(bot);
    const distance = tilesApart(bot, player);
    for (const [dx, dy] of [[5, 0], [-5, 0], [0, 5], [0, -5]]) {
      const goal = { x: at.x + dx, y: at.y + dy, z: at.z };
      if (near(player, goal, distance + 1) || !core.Wilderness.isInLocation(tile(goal))) continue;
      // An exact local route keeps the bot from settling for a blocked spot beside the player.
      if (core.PathFinder.calculateRoute(bot, 0, goal.x, goal.y, 0, 0, 0, 0, false) > 0) return;
    }
  }

  function onOff(player) {
    const nowMs = Date.now();
    offUntil.set(player, nowMs + OFF_MS);
    const combat = player.getCombat();
    for (const bot of new Set([...player.getLocalPlayers(), combat.getTarget(), combat.getAttacker()])) {
      if (bot?.isPlayerBot?.() !== true || assignedTo(bot) === player) continue;
      const botCombat = bot.getCombat();
      const trip = trips.get(bot);
      if (botCombat.getTarget() !== player && combat.getAttacker() !== bot &&
          combat.getTarget() !== bot && trip?.state?.pvp?.targetPlayer !== player) continue;
      partWays(bot, player, nowMs);
      if (!inCombat(bot) && !bot.getForceMovement?.()) walkAway(bot, player);
    }
  }

  /** Whether a hunting PKer may attack its prey where they both are now: tsps's own check (the Wilderness level
   *  against their levels' gap, singles, ...), as a player's Attack click asks it. */
  function mayAttack(bot, hunted) {
    try {
      const { CombatFactory, CanAttackResponse } = core;
      return CombatFactory.canAttackPermission(bot, hunted, false, CombatFactory.getMethod(bot)) === CanAttackResponse.CAN_ATTACK;
    } catch {
      return true; // tsps's fight loop decides, then
    }
  }
  /** Whether a PKer is in a fight that's really on: hit in the last few seconds (tsps drops an attacker 6 s after
   *  its last hit), or after a target close by that it may attack. A target it may not attack, or far off (a
   *  hybrid's Naton model goes on after one anywhere in the Wilderness), isn't a fight. */
  function fighting(bot) {
    const combat = bot.getCombat?.();
    if (combat?.getAttacker?.()?.getCombat?.()?.getTarget?.() === bot) return true;
    const target = combat?.getTarget?.();
    return !!target && tilesApart(bot, target) <= HUNT_CHASE_TILES && mayAttack(bot, target);
  }
  /** Where a hunting PKer waits for prey too shallow for their combat levels' gap: tsps's rule, as in OSRS, is that the
   *  gap must fit the shallower of the two Wilderness levels, so a PKer who knows it goes to where it would. That's the
   *  first tile straight north of the prey (the Wilderness deepens northwards) at a level the gap fits, a few tiles
   *  past it so it stands at that level itself. Null when the prey is deep enough already (something else stops the
   *  fight: singles, a safe spot), or no level near fits. */
  function meetingTile(bot, hunted) {
    const levelAt = core.Wilderness?.levelAt;
    if (typeof levelAt !== "function") return null;
    const gap = Math.abs(bot.getSkillManager().getCombatLevel() - hunted.getSkillManager().getCombatLevel());
    const at = tileOf(hunted);
    if (levelAt.call(core.Wilderness, at.x, at.y) >= gap) return null;
    for (let y = at.y + 1; y <= at.y + HUNT_MEET_SEARCH; y++) {
      if (levelAt.call(core.Wilderness, at.x, y) >= gap) return { x: at.x, y: y + HUNT_WAIT_DEEPER, z: at.z };
    }
    return null;
  }
  /** Puts a hunting PKer on its prey once the normal combat checks permit the fight. */
  function aimAt(ctx, hunted) {
    const pvp = ctx.state?.pvp;
    if (!pvp || pvp.retreat || pvp.targetPlayer === hunted) return;
    setModePvp(ctx.player, ctx.state, hunted, ctx.nowMs, HUNT_HOLD_MS, getActiveBotRuntime().behaviorMode, { allowInCombatTransition: true });
  }

  // Personalities at work. tsps asks for a bot's profile by its state, so each state maps to its member.
  const memberOf = (player) => byName.get(String(player?.getUsername?.() ?? "").toLowerCase()) ?? null;
  const traitsOf = (member) => (member?.pk?.persona && personas ? personas.traits(member.pk.persona) : null);
  /** The skill a PKer plays at (persona.js: as rolled, lifted), or null without one. */
  const skillOf = (persona) => (persona && personas ? personas.skillOf(persona) : null);
  const memberByState = new WeakMap();
  const nextAggroAt = new WeakMap();
  const hpShare = (player) => {
    const most = player?.getSkillManager?.()?.getMaxLevel?.(core.Skill.HITPOINTS) ?? 99;
    return (player?.getHitpoints?.() ?? most) / Math.max(1, most);
  };

  /** A bot's personality, traits and own profile, by its tsps state; null for anyone not in the cast (or lent one:
   *  another plugin's bot fighting with the PKers' fighting and a personality of its own, `lend` below). */
  function personaOf(state) {
    const member = state ? memberByState.get(state) : null;
    const persona = member?.pk?.persona ?? (state ? lentPersonas.get(state) : null);
    if (!persona || !personas) return null;
    return { persona, traits: personas.traits(persona), profile: personas.profileFor(persona, state.pvp?.profileId ?? member?.pk?.profile ?? personas.tierFor(persona, null)) };
  }

  // Skilled fighting (tactics.js): XP drops, the maul, saving the special, eating out of KO range,
  // each as often as the PKer's skill says.
  // Hybrid PKers fight with Naton1's trained NH model (naton1/osrs-pvp-reinforcement-learning, GPL-3.0)
  // while their trip is out fighting: naton.js is his game environment, natonModel.js his policy run
  // in JavaScript (data/naton), takeover.js stops tsps's own fight decisions meanwhile; tsps's brain
  // still finds their fights and runs their retreat. A PKer acts on the model's answer as often as
  // their skill says (naton.attention), so a weak hybrid isn't a perfect one.
  const drivenStates = new WeakSet();
  // The PKers' fighting lent to another plugin's PvP bots (the arena's, `lend` below): the skill each fights at
  // with the tactics, and where else than the Wilderness Naton's model fights (an arena's floors).
  const lentSkills = new WeakMap(); // bot state -> skill (0-100)
  const lentPersonas = new WeakMap(); // bot state -> personality ({ type, skill }), when the plugin gave one
  const fightAreas = []; // tile -> whether a fight is there
  let naton = null;
  let takeover = null;
  let tactics = null;
  if (data.naton && data.naton.enabled !== false) {
    try {
      const brain = loadNatonModel(path.join(__dirname, "..", "data", "naton"), data.naton.model ?? "FineTunedNh");
      const riskTaking = data.tactics?.riskTaking;
      naton = createNaton({ bots, api, brain, model: brain.name, riskTaking,
        specialGate: { healthyAbove: riskTaking?.pressureBelow ?? 0.6, plausible: 0.75 },
        rangedBoosts: data.tactics?.potions,
        defend: (player, target, state) => tactics?.defendHybrid(player, target, state, data.naton.survival),
        inFightArea: (tile) => fightAreas.some((inside) => inside(tile)) });
      if (naton.ok === false) throw new Error(`tsps has changed (${[].concat(naton.why ?? []).join(", ")})`);
      takeover = createTakeover({ bots, api, driven: (player) => naton.isEnrolled(player) });
    } catch (error) {
      naton = null;
      say(`hybrid PKers fight with the tactics instead of Naton's model: ${error?.message ?? error}`);
    }
  }

  // A tsps that has changed too much leaves them to its brain; the rest of the cast carries on.
  try {
    tactics = data.tactics && personas
      ? createTactics({ bots, api, data: data.tactics, skillOf: (state) => (drivenStates.has(state) ? null : skillOf(memberByState.get(state)?.pk?.persona) ?? lentSkills.get(state) ?? null),
        buildClassOf: (state) => {
          const archetypeId = memberByState.get(state)?.pk?.archetype;
          return archetypeId ? classOf(archetypeId) : null;
        },
        traitsOf: (state) => traitsOf(memberByState.get(state)) ?? (personas && lentPersonas.has(state) ? personas.traits(lentPersonas.get(state)) : null),
        // Running for it (tactics runForIt): tsps's escape at once, home to the bank on a trip of ours, or for a
        // runner (runsOnFoot) a run for the bank on foot.
        escape: (player, pvp, nowMs, food, request) => {
          if (player?.getAttribute?.("player-bots:no-retreat") === true) return; // CUSTOM(tsps-pk)
          const why = `${food} food left, no special, no KO in reach`;
          if (runsOnFoot(player, request?.state)) startRun(player, request.state, nowMs, why, request);
          else {
            startEscape(player, pvp, nowMs, 0);
            note(player, `runs for it: ${why}`);
          }
        } })
      : null;
  } catch (error) {
    say(`PKers fight as tsps has them: ${error?.message ?? error}`);
  }

  /** How likely a PKer is to go for a real player in reach now: their personality's aggro, rolled
   *  once every aggroEverySeconds (0 in between). */
  function aggroOf(player) {
    const traits = traitsOf(memberOf(player));
    if (!traits) return null;
    const now = Date.now();
    if (now < (nextAggroAt.get(player) ?? 0)) return { aggro: 0 };
    nextAggroAt.set(player, now + between(data.personas?.aggroEverySeconds ?? [20, 40]) * 1000);
    return { aggro: traits.aggro };
  }

  /** tsps's own escape for a PKer (a run of `runMs`, then a teleport below level 20), home to its bank. One who
   *  decides to leave clicks the teleport at once (runMs 0): running first, auto-retaliate off, only gave the
   *  opponent free hits. */
  function startEscape(player, pvp, nowMs, runMs = 5000) {
    pvp.retreat = { tryTeleport: true, autoRetaliate: player.autoRetaliateReturn?.() ?? true, teleportStarted: false, runUntilMs: Number(nowMs ?? Date.now()) + runMs };
    escapeHome(player, pvp);
    player.setAutoRetaliate?.(false);
    clearMovementRequest?.(player);
    player.getMovementQueue?.()?.reset?.();
  }
  /** tsps's escape teleports a bot to one of its PvP hotspots (the Varrock ditch), picked once the run's grace is
   *  over; a PKer on a trip of ours escapes to its bank. Set as each escape turn passes through
   *  "player-bots:pvp-defensive-action", which the support turn's do too: those skip the trip's own update for as
   *  long as the escape lasts, so the trip can't be the one to set it. Every escapee landed on the hotspot's one tile. */
  function escapeHome(player, pvp) {
    if (pvp?.retreat && !pvp.retreat.destination && trips.has(player)) pvp.retreat.destination = freeTile(homeOf(memberOf(player)), 2);
  }

  // Leaving on foot (Luka 11-06: "not everybody teleports, many of them just re-run back to the bank to fill up"): a
  // PKer leaving a fight below level 20 either teleports home (startEscape) or runs for its bank, auto-retaliate off,
  // back over the ditch, as most do at the ditch. The share who run falls with the depth (escape.runShare in pk.json:
  // most at levels 1-5, few at 11-19), and where each PKer stands in it is its own (from its name), so a runner runs
  // every time. With someone on it, a runner sizes the run up first, as a player does (Luka 11-06: "approximate the
  // damage the enemy can deal to them on the way out and have food for that"): it runs when its hitpoints and food
  // cover what the chaser could do on the way (runCovered), else it teleports like the rest. It runs the turn it
  // decides, is thought for every tick while it runs (onFullAttention), and eats on the way to keep out of the
  // chaser's reach (onRunnerEatAt); one whose food can't keep it there any more teleports after all, a level or more
  // from the ditch, as does one stuck (RUN_STUCK_MS). From level 20 tsps's escape runs on foot anyway.
  let runnersOn = false; // installPersonas: the runners' turns (onDefensiveAction) and the ditch (onRetreatDitch)
  const runnerRolls = new Map();
  function runnerRoll(player) {
    const name = String(player?.getUsername?.() ?? "").toLowerCase();
    if (!runnerRolls.has(name)) {
      let hash = 0x811c9dc5;
      for (let i = 0; i < name.length; i++) hash = Math.imul(hash ^ name.charCodeAt(i), 0x01000193) >>> 0;
      runnerRolls.set(name, hash / 0x100000000);
    }
    return runnerRolls.get(name);
  }
  /** Who is on a runner's heels: its attacker, else the opponent it was fighting while still near; a player either
   *  way, or null. */
  function chaserOf(player, state) {
    const alive = (who) => who?.isPlayer?.() === true && who.isRegistered?.() !== false && Number(who.getHitpoints?.() ?? 0) > 0;
    const attacker = player.getCombat?.()?.getAttacker?.();
    if (alive(attacker)) return attacker;
    const target = state?.pvp?.targetPlayer;
    return alive(target) && near(player, tileOf(target), CHASE_TILES) ? target : null;
  }
  /** What the chaser could do to a runner (tactics threatOf: their next hit's most and their burst), or null. */
  const threatTo = (player, state) => {
    const chaser = chaserOf(player, state);
    const threat = chaser ? tactics?.threatOf?.(chaser, player, state) : null;
    return threat ? { ...threat, by: chaser } : null;
  };
  /** A run home sized up, as a player does before running: the ticks to the ditch (two tiles a tick running, one
   *  walking), a hit of the chaser's every escape.expect.attackTicks of them at expect.hitShare of their next hit's
   *  most, and their burst on top, which the runner keeps out of all the way; against its hitpoints and its food
   *  (FOOD_HEAL a bite). True with nobody on its heels who could hurt it. */
  function runCovered(player, state) {
    const threat = threatTo(player, state);
    if (!threat) return true;
    const expect = data.escape?.expect ?? {};
    const tiles = Math.max(0, player.getLocation().getY() - DITCH_Y);
    const ticks = tiles / (Number(player.getRunEnergy?.() ?? 0) > 0 ? 2 : 1);
    const hits = Math.ceil(ticks / Math.max(1, Number(expect.attackTicks ?? 4)));
    const cost = threat.burst + hits * threat.hit * Number(expect.hitShare ?? 0.5);
    return Number(player.getHitpoints?.() ?? 0) + foodLeft(player) * FOOD_HEAL > cost;
  }
  function runsOnFoot(player, state) {
    const bands = data.escape?.runShare;
    if (!runnersOn || !trips.has(player) || !Array.isArray(bands) || core.Wilderness?.isIn?.(player) !== true) return false;
    const at = player.getLocation();
    const level = Number(core.Wilderness.levelAt(at.getX(), at.getY()));
    const band = bands.find((entry) => level < Number(entry.below));
    return !!band && runnerRoll(player) < Number(band.share) && runCovered(player, state);
  }
  /** A runner's escape: tsps's retreat, so its brain stops fighting, but one that never teleports (its runUntilMs
   *  never comes); runHome steers it for the bank on foot, its first steps and bite on the turn it decides (a player
   *  runs the moment they decide to: a runner that stood until its next turn, auto-retaliate off, took free hits).
   *  `request`: its "player-bots:pvp-defensive-action" turn, when it decides in one. */
  function startRun(player, state, nowMs, why, request = null) {
    const pvp = state.pvp;
    pvp.retreat = { tryTeleport: false, autoRetaliate: player.autoRetaliateReturn?.() ?? true, teleportStarted: false, runUntilMs: Infinity, onFoot: true };
    escapeHome(player, pvp);
    player.setAutoRetaliate?.(false);
    clearMovementRequest?.(player);
    player.getMovementQueue?.()?.reset?.();
    note(player, `runs for the bank on foot (${why})`);
    runHome(request ?? { player, state, nowMs, result: null });
  }
  /** A runner's turn (startRun): back over the ditch, the run is over and the trip walks on to the bank (no teleport
   *  on the way either: trip.ranHome); frozen, tsps's retreat fights back where it stands; with too little food left
   *  to keep out of the chaser's burst, tsps's retreat teleports it home; else a run for the bank, with the trip's own
   *  walk (tsps's ditch crossing takes it over: onRetreatDitch), eating on the way (retreat.threat: onRunnerEatAt).
   *  True when it took the turn. */
  function runHome(request) {
    const { player, state, nowMs } = request;
    const pvp = state.pvp;
    const retreat = pvp.retreat;
    const running = { handled: true, status: "running" };
    if (player.getForceMovement?.() != null) {
      request.result = running; // the jump over the ditch
      return true;
    }
    const bank = homeOf(memberOf(player));
    const walkHome = () => createWalkToAction({ ...scatter(bank, 2), radius: 3 });
    if (core.Wilderness?.isIn?.(player) !== true) {
      player.setAutoRetaliate?.(retreat.autoRetaliate);
      pvp.retreat = null;
      const trip = trips.get(player);
      if (trip) Object.assign(trip, { phase: "home", walk: walkHome(), tries: 0, movedAt: nowMs, ranHome: true });
      note(player, "is back over the ditch, walking to the bank");
      request.result = running;
      return true;
    }
    if (player.getTimers?.()?.has?.(core.TimerKey?.FREEZE) === true) {
      if (retreat.frame) retreat.frame.lastProgressAt = nowMs; // held, not stuck
      return false;
    }
    const combat = player.getCombat?.();
    const at = player.getLocation();
    const level = Number(core.Wilderness.levelAt(at.getX(), at.getY()));
    const teleblocked = combat?.getTeleblockTimer?.()?.finished?.() === false;
    const threat = (retreat.threat = threatTo(player, state));
    const hp = Number(player.getHitpoints?.() ?? 0);
    const food = foodLeft(player);
    if (level >= 2 && !teleblocked && threat && hp + food * FOOD_HEAL <= threat.burst) {
      Object.assign(retreat, { onFoot: false, tryTeleport: true, runUntilMs: 0, walk: null, frame: null, threat: null });
      note(player, `teleports after all (${hp} hp, ${food} food, ${threat.by.getUsername?.() ?? "the chaser"} hits up to ${Math.round(threat.burst)})`);
      return false;
    }
    if (combat?.getTarget?.()) combat.reset?.();
    player.setCombatFollowing?.(null);
    player.setFollowing?.(null);
    player.setRunning?.(Number(player.getRunEnergy?.() ?? 0) > 0);
    const here = `${at.getX()},${at.getY()},${at.getZ()}`;
    if (!retreat.frame || here !== retreat.lastTile) Object.assign(retreat, { frame: { lastProgressAt: nowMs }, lastTile: here });
    // Straight for the ditch, as a player runs: a walk due south to its far side, which tsps's ditch crossing takes
    // (onRetreatDitch: it walks the bot to the ditch, clicks Cross and waits for the jump). Not the bank: a walk that
    // long gets a planned route, joining a cached one at its nearest waypoint, behind the bot as often as not
    // (runners ran deeper first); not the near side either: tsps's own dispatch found no route there for many of
    // them, then skipped the walk on a cooldown, and they stood under fire.
    const leg = () => createWalkToAction({ x: at.getX(), y: DITCH_Y - 3, z: at.getZ(), radius: 1 });
    // One that can't get anywhere (no move in RUN_STUCK_MS, not frozen) teleports, as a player stuck would.
    if (!teleblocked && nowMs - Number(retreat.frame?.lastProgressAt ?? nowMs) > RUN_STUCK_MS) {
      Object.assign(retreat, { onFoot: false, tryTeleport: true, runUntilMs: 0, walk: null, frame: null, threat: null });
      note(player, `teleports after all (stuck at ${here})`);
      return false;
    }
    retreat.walk ??= leg();
    if (retreat.walk.update({ player, state, nowMs, frame: retreat.frame }) !== "running") {
      Object.assign(retreat, { walk: leg(), frame: { lastProgressAt: nowMs } });
    }
    request.result = running;
    return true;
  }
  /** "player-bots:pvp-defensive-action", after the tactics' own (keepFighting: one that's winning brews on): a runner
   *  out of food runs for its bank on foot, where tsps's escape would teleport. */
  function onOutOfFood(request) {
    const { player, state, nowMs } = request ?? {};
    if (player?.getAttribute?.("player-bots:no-retreat") === true) return; // CUSTOM(tsps-pk): fights to the end
    const pvp = state?.pvp;
    if (!pvp || pvp.retreat || request.result || foodLeft(player) > 0 || !runsOnFoot(player, state)) return;
    startRun(player, state, nowMs, "out of food", request);
  }
  /** "player-bots:eat-at", after the tactics' own: a runner eats to keep out of its chaser's burst (as runHome last
   *  read it this turn), up to escape.eatUpTo of its hitpoints, as a player eats on the way out. */
  function onRunnerEatAt(eatAt) {
    const retreat = eatAt?.state?.pvp?.retreat;
    const burst = retreat?.onFoot === true ? Number(retreat.threat?.burst ?? 0) : 0;
    if (!(burst > 0) || !eatAt.player) return;
    const most = Math.max(1, Number(eatAt.player.getSkillManager?.()?.getMaxLevel?.(core.Skill.HITPOINTS) ?? 99));
    eatAt.ratio = Math.max(Number(eatAt.ratio ?? 0), Math.min(Number(data.escape?.eatUpTo ?? 0.9), (burst + 1) / most));
  }
  /** "player-bots:full-attention": a runner is thought for every tick, wherever it is (tsps thinks for a bot in a
   *  fight away from real players every 10 to 20 ticks): its steps and its bites on the way are a tick's matter. */
  function onFullAttention(request) {
    if (request?.entry?.state?.pvp?.retreat?.onFoot === true) request.full = true;
  }
  /** "player-bots:retreat-ditch": tsps keeps a retreating bot north of the ditch (its escape runs deeper, or
   *  teleports); a runner's run takes it over, back to its bank. */
  function onRetreatDitch(request) {
    if (request?.state?.pvp?.retreat?.onFoot === true) request.blocked = false;
  }

  /** "player-bots:pvp-defensive-action": a PKer whose personality runs (fleeHp) does so when the fight
   *  turns, with tsps's own retreat (run, or teleport home below level 20), home to its bank. */
  function onDefensiveAction(request) {
    const { player, state, target, nowMs } = request ?? {};
    if (player?.getAttribute?.("player-bots:no-retreat") === true) return; // CUSTOM(tsps-pk): fights to the end
    const pvp = state?.pvp;
    escapeHome(player, pvp);
    if (pvp?.retreat?.onFoot && !request.result) {
      runHome(request);
      return;
    }
    // A runner walking on to its bank after its run: no teleport on the way for want of food (tsps's own escape).
    const trip = trips.get(player);
    if (pvp && !pvp.retreat && !request.result && trip?.ranHome && trip.phase === "home") {
      request.result = { handled: false, status: "running" };
      return;
    }
    if (!pvp || pvp.retreat || request.result) return;
    const member = memberOf(player);
    const fleeHp = Number(traitsOf(member)?.fleeHp ?? 0);
    const share = hpShare(player);
    if (!(fleeHp > 0) || share > fleeHp || (target && hpShare(target) <= share)) return;
    if (runsOnFoot(player, state)) startRun(player, state, nowMs, `at ${Math.round(share * 100)}% hp`, request);
    else {
      startEscape(player, pvp, nowMs);
      note(player, `runs at ${Math.round(share * 100)}% hp`);
    }
    react("flee", player, member, target);
  }

  /** A PKer's fight that goes nowhere: in combat for STALEMATE_MS, at a rate (food counted, FOOD_HEAL a bite) that
   *  would see neither it nor its opponent dead within STALEMATE_DEATH_MS. Two of tsps's defence pures (Attack and
   *  Strength 1, Defence 75: 0s and recoil) fought for 15 minutes and more, and a PKer chased one it never reached
   *  (tsps's give-up on an unreachable target starts over at each step). The measure goes on while the opponent
   *  flips between its target and its attacker: each opponent is measured from when it was first seen. The
   *  opponent when it goes nowhere, else null; kept in trip.duel, a fresh one after each verdict. */
  function stalemate(player, trip, nowMs) {
    const combat = player.getCombat?.();
    const opponent = combat?.getTarget?.() ?? combat?.getAttacker?.() ?? null;
    if (!opponent?.isPlayer?.() || !inCombat(player)) {
      trip.duel = null;
      return null;
    }
    const reserve = (fighter) => Number(fighter.getHitpoints?.() ?? 0) + foodLeft(fighter) * FOOD_HEAL;
    const duel = (trip.duel ??= { since: nowMs, mine: reserve(player), seen: new Map() });
    const name = String(opponent.getUsername?.() ?? "");
    if (!duel.seen.has(name)) duel.seen.set(name, { at: nowMs, reserve: reserve(opponent) });
    if (nowMs - duel.since < STALEMATE_MS) return null;
    const lasts = (left, lost, span) => (lost > 0 && span > 0 ? (left * span) / lost : Infinity);
    const theirs = duel.seen.get(name);
    const soonest = Math.min(
      lasts(reserve(player), duel.mine - reserve(player), nowMs - duel.since),
      lasts(reserve(opponent), theirs.reserve - reserve(opponent), nowMs - theirs.at),
    );
    trip.duel = null;
    return soonest > STALEMATE_DEATH_MS ? opponent : null;
  }

  // Where PKers live: each home's bank, and the Wilderness places its trips go to. Edgeville (data.spot,
  // data.wild) is everyone's but the build classes another home is for (data.homes: F2P builds bank at the
  // Grand Exchange and PK north of it).
  const HOMES = [
    { ...data.spot, wild: data.wild },
    ...(data.homes ?? []).filter((home) => Array.isArray(home.wild) && home.wild.length > 0),
  ];
  /** A PKer's home: the first one for their build's class, else Edgeville. */
  function homeOf(member) {
    const kind = member?.pk?.archetype ? classOf(member.pk.archetype) : null;
    return HOMES.find((home) => home.classes?.includes(kind)) ?? HOMES[0];
  }

  // Combat bands (data.bands): each home's builds cover every band of `width` combat levels between
  // their lowest and highest, so whatever build a player loads, some PKers there are about their level.
  const BANDS = { width: 3, minCast: 4, minOut: 2, reach: 30, hpFloor: 40, ...(data.bands ?? {}) };
  const HITPOINTS = 3;
  const PRAYER = 5;

  /** A home's bands from `low` to `high`: which one a combat level is in, and each one's label. */
  function bandsFrom(low, high) {
    const width = Math.max(1, Number(BANDS.width) || 3);
    const count = Math.floor((high - low) / width) + 1;
    return {
      low, high, width, count, minOut: BANDS.minOut,
      of: (combat) => Math.max(0, Math.min(count - 1, Math.floor((combat - low) / width))),
      label: (band) => `${low + band * width}-${Math.min(high, low + band * width + width - 1)}`,
    };
  }

  /** Each home's bands (by home id), from its PKers' lowest combat level to their highest. */
  function homeBands(members) {
    const ranges = new Map();
    for (const member of members) {
      if (!member.pk || !archetypes.has(member.pk.archetype)) continue;
      const id = homeOf(member).id;
      const combat = Number(member.pk.combat);
      const range = ranges.get(id) ?? [combat, combat];
      ranges.set(id, [Math.min(range[0], combat), Math.max(range[1], combat)]);
    }
    return new Map([...ranges].map(([id, [low, high]]) => [id, bandsFrom(low, high)]));
  }

  // What a build's gear needs (tsps's item requirements, in COMBAT's order): its kit's own items, the
  // easiest item of each pool tsps picks from (it picks ones the levels can wear), its spec weapon and
  // the pieces of its look.
  const NO_NEEDS = COMBAT.map(() => 0);
  function requirementsOf(key) {
    const id = itemId(key);
    const needs = Number.isInteger(id) ? core.ItemDefinition.forId?.(id)?.getRequirements?.() : null;
    return Array.isArray(needs) ? COMBAT.map((_, index) => Number(needs[index]) || 0) : NO_NEEDS;
  }
  const total = (needs) => needs.reduce((sum, need) => sum + need, 0);
  function gearNeeds(build) {
    const archetype = archetypes.get(build.archetype);
    let needs = NO_NEEDS;
    const add = (key) => {
      if (typeof key !== "string") return;
      const more = key.startsWith("@")
        ? (tspsData.pools?.[key.slice(1)] ?? []).map(requirementsOf).sort((a, b) => total(a) - total(b))[0] ?? NO_NEEDS
        : requirementsOf(key);
      needs = needs.map((need, index) => Math.max(need, more[index]));
    };
    Object.values(archetype?.equipment ?? {}).forEach(add);
    (archetype?.inventory ?? []).flatMap(flat).forEach(add);
    add(build.spec);
    Object.values(build.style?.slots ?? {}).forEach(add);
    Object.values(build.style?.families ?? {}).forEach(add);
    return needs;
  }

  /** `levels` moved to a combat level in [low, high], as real accounts differ: down by Hitpoints (not
   *  below hpFloor) and Prayer first, then the melee or ranged levels their combat comes from; up by
   *  Hitpoints, the style they fight with, then Prayer. Never their Defence or Magic, and never below
   *  what their gear needs (`needs`). Null when the band is out of reach. */
  function shiftLevels(levels, low, high, needs = NO_NEEDS, random = Math.random) {
    const next = [...levels];
    const target = low + Math.floor(random() * (high - low + 1));
    const hpFloor = Math.max(BANDS.hpFloor, needs[HITPOINTS]);
    const prayerFloor = Math.max(1, needs[PRAYER]);
    const styles = () => {
      const melee = (next[0] + next[2]) * 0.325;
      const range = Math.floor(next[4] * 1.5) * 0.325;
      const mage = Math.floor(next[6] * 1.5) * 0.325;
      return melee >= range && melee >= mage ? [2, 0] : range >= mage ? [4] : [];
    };
    const down = () => {
      if (next[HITPOINTS] > hpFloor && (next[PRAYER] <= prayerFloor || random() < 0.6)) next[HITPOINTS]--;
      else if (next[PRAYER] > prayerFloor) next[PRAYER]--;
      else {
        const stat = styles().find((index) => next[index] > Math.max(1, needs[index]));
        if (stat == null) return false;
        next[stat]--;
      }
      return true;
    };
    for (let step = 0; step < 400 && combatLevel(next) > target; step++) if (!down()) return null;
    const [attack, , strength, , ranged, , magic] = levels;
    const style = (attack + strength) * 0.325 >= Math.max(Math.floor(ranged * 1.5), Math.floor(magic * 1.5)) * 0.325 ? [2, 0]
      : ranged >= magic ? [4] : [6];
    for (let step = 0; step < 400 && combatLevel(next) < target; step++) {
      const stat = [HITPOINTS, ...style, PRAYER].find((index) => next[index] < 99);
      if (stat == null) return null;
      next[stat]++;
    }
    const combat = combatLevel(next);
    return combat >= low && combat <= high ? next : null;
  }

  /** A PKer's own skill cape (newStyle) once their levels moved: off without its 99, untrimmed with one 99. */
  function fitCape(build) {
    const cape = build.style?.slots?.cape;
    if (!cape) return;
    const nines = COMBAT.filter((key, index) => build.levels[index] >= 99 && skillCapes[key]).length;
    COMBAT.forEach((key, index) => {
      const [plain, trimmed] = skillCapes[key] ?? [];
      if (cape !== plain && cape !== trimmed) return;
      if (build.levels[index] < 99) delete build.style.slots.cape;
      else if (cape === trimmed && nines < 2) build.style.slots.cape = plain;
    });
  }

  /** Fills each home's thin combat bands up to minCast PKers from its biggest bands within `reach` levels
   *  (their levels moved by shiftLevels; name, build, look and personality kept). Returns how many moved. */
  function fillBands(members, random = Math.random) {
    let moved = 0;
    const pkers = members.filter((member) => member.pk && archetypes.has(member.pk.archetype) && member.pk.levels?.length >= COMBAT.length);
    for (const [id, bands] of homeBands(pkers)) {
      const home = pkers.filter((member) => homeOf(member).id === id);
      const count = Array(bands.count).fill(0);
      for (const member of home) count[bands.of(member.pk.combat)]++;
      for (let band = 0; band < bands.count; band++) {
        const low = bands.low + band * bands.width;
        const high = Math.min(bands.high, low + bands.width - 1);
        while (count[band] < BANDS.minCast) {
          const donors = home.filter((member) => {
            const from = bands.of(member.pk.combat);
            return from !== band && count[from] > BANDS.minCast + 2 && Math.abs(member.pk.combat - (low + high) / 2) <= BANDS.reach;
          }).sort((a, b) => count[bands.of(b.pk.combat)] - count[bands.of(a.pk.combat)] || Math.abs(a.pk.combat - low) - Math.abs(b.pk.combat - low));
          let member = null;
          let levels = null;
          for (const donor of donors) {
            levels = shiftLevels(donor.pk.levels, low, high, gearNeeds(donor.pk), random);
            if (levels) {
              member = donor;
              break;
            }
          }
          if (!member) break;
          count[bands.of(member.pk.combat)]--;
          member.pk.levels = levels;
          member.pk.combat = combatLevel(levels);
          member.levels = { ...(member.levels ?? {}), combat: member.pk.combat };
          fitCape(member.pk);
          count[band]++;
          moved++;
        }
      }
    }
    return moved;
  }

  // Risk (data.risk): what a PKer brings this session, low, medium or high, rolled as they come in from how rich
  // they are (their gear level), and low for a while after a big loss. Nothing they bring is worth more than
  // their risk's cap (tsps's GE prices): a dearer piece becomes the dearest of its pool under it, else a fallback
  // of its slot and style (data.risk.fallbacks). High riskers bring their whole kit; risk keeps Protect Item on.
  const RISK = { high: 0.07, medium: 0.25, caps: {}, lossHours: [2, 6], leaveAfterDeath: {}, fallbacks: {}, ...(data.risk ?? {}) };
  const SLOT_NAMES = { 0: "head", 1: "cape", 2: "amulet", 3: "weapon", 4: "body", 5: "shield", 7: "legs", 9: "hands", 10: "feet", 12: "ring", 13: "ammo" };
  const WEAPON_SLOT = 3;
  const sessionRisk = new Map(); // member name (lowercase) -> their risk this session, while tracked
  const valueOf = (id) => {
    const definition = Number.isInteger(id) ? core.ItemDefinition.forId?.(id) : null;
    return definition && definition.isTradeable?.() !== false ? Number(definition.getGrandExchangeValue?.() ?? 0) : 0;
  };
  const worth = (item) => (item ? valueOf(item.getId?.()) * Math.max(1, item.getAmount?.() ?? 1) : 0);
  const wears = (levels, key) => requirementsOf(key).every((need, index) => (levels[index] ?? 1) >= need);

  /** A PKer's risk for a session: low after a big loss, else high or medium by chance, more often the richer. */
  function rollRisk(member, random = Math.random) {
    if ((member.pk?.lowRiskUntil ?? 0) > Date.now()) return "low";
    const wealth = Math.max(0, Number(member.gear ?? 50)) / 50;
    if (random() < Math.min(0.6, RISK.high * wealth * wealth)) return "high";
    if (random() < Math.min(0.8, RISK.medium * wealth)) return "medium";
    return "low";
  }
  const riskOf = (member) => (member?.name ? sessionRisk.get(member.name.toLowerCase()) ?? null : null);
  const capOf = (member) => RISK.caps?.[riskOf(member)] ?? null;

  /** What an item is for by its bonuses (tsps's cache order): "melee", "ranged", "magic", or null for neither. */
  function styleOf(item) {
    const bonuses = item?.getDefinition?.()?.getBonuses?.() ?? [];
    const melee = Math.max(bonuses[0] ?? 0, bonuses[1] ?? 0, bonuses[2] ?? 0, bonuses[10] ?? 0);
    const magic = Math.max(bonuses[3] ?? 0, (bonuses[12] ?? 0) * 10);
    const ranged = Math.max(bonuses[4] ?? 0, bonuses[11] ?? 0);
    const best = Math.max(melee, magic, ranged);
    return best <= 0 ? null : best === magic ? "magic" : best === ranged ? "ranged" : "melee";
  }

  /** The dearest piece for `item`'s slot within `cap` that `levels` can wear: from the pool tsps picked it from,
   *  else the fallbacks for its style (the weapon's, for a piece of neither). Null when none fits. */
  function cheaperFor(item, archetype, levels, cap, weaponStyle) {
    const name = SLOT_NAMES[item?.getDefinition?.()?.getEquipmentType?.()?.getSlot?.() ?? -1];
    if (!name) return null;
    const source = archetype?.equipment?.[name];
    const pool = typeof source === "string" && source.startsWith("@") ? tspsData.pools?.[source.slice(1)] ?? [] : [];
    const usable = (keys) => keys.filter((key) => Number.isInteger(itemId(key)) && valueOf(itemId(key)) <= cap && wears(levels, key));
    const fallbacks = RISK.fallbacks?.[name] ?? {};
    const fromPool = usable(pool).sort((a, b) => valueOf(itemId(b)) - valueOf(itemId(a)));
    return fromPool[0] ?? usable(fallbacks[styleOf(item) ?? weaponStyle ?? "melee"] ?? fallbacks.any ?? [])[0] ?? null;
  }

  /** A spec weapon within `cap` the levels can use, by weight; null when none is. */
  function cheaperSpec(levels, cap) {
    const options = specs.filter((spec) => valueOf(itemId(spec.item)) <= cap && levels[0] >= (spec.attack ?? 1) && levels[2] >= (spec.strength ?? 1));
    return options.length > 0 ? weighted(options.map((spec) => [spec.item, spec.weight ?? 1]), Math.random) : null;
  }

  /** A build's own pieces (tsps's archetype, not a pool's pick): what its bracket fights with, brought whatever
   *  else its PKer risks, as players of it do (an AGS pure brings its AGS). How often a bracket comes up is
   *  data.builds' weights, so dear brackets stay as rare as players of them are. */
  function ownPieces(archetype) {
    return new Set([...Object.values(archetype?.equipment ?? {}), ...(archetype?.inventory ?? [])].flatMap(flat)
      .filter((key) => typeof key === "string" && !key.startsWith("@")).map(itemId).filter(Number.isInteger));
  }

  /** Nothing in a PKer's kit above their risk's cap but their build's own pieces (onLoadout): a dearer piece
   *  becomes a cheaper one of its slot and style, a spec weapon of their own the build's own (or a cheaper one),
   *  anything else stays at the bank. Stackables (ammunition, runes) are what the build fights with and stay;
   *  so does a weapon with nothing cheaper to take its place. Whoever still carries something dear protects it. */
  function capRisk(member, preset) {
    const cap = capOf(member);
    const archetype = archetypes.get(member.pk.archetype);
    const own = ownPieces(archetype);
    const levels = member.pk.levels;
    const equipment = preset.getEquipment?.() ?? [];
    const inventory = preset.getInventory?.() ?? [];
    const slotOf = (item) => item?.getDefinition?.()?.getEquipmentType?.()?.getSlot?.() ?? -1;
    if (cap != null) {
      const weaponStyle = styleOf(equipment.find((item) => slotOf(item) === WEAPON_SLOT));
      const buildSpec = [...own].find((id) => meleeSpecIds.has(id));
      for (const list of [equipment, inventory]) {
        for (let index = list.length - 1; index >= 0; index--) {
          const item = list[index];
          if (!item || own.has(item.getId?.()) || item.getDefinition?.()?.isStackable?.() || worth(item) <= cap) continue;
          const spec = meleeSpecIds.has(item.getId?.());
          const key = spec ? (buildSpec != null ? keyOfId(buildSpec) : cheaperSpec(levels, cap)) : cheaperFor(item, archetype, levels, cap, weaponStyle);
          if (key) list[index] = new core.Item(itemId(key), 1);
          else if (list !== equipment || slotOf(item) !== WEAPON_SLOT) list.splice(index, 1);
        }
      }
    }
    const dear = [...equipment, ...inventory].some((item) => item && !item.getDefinition?.()?.isStackable?.() && worth(item) > (RISK.caps?.low ?? Infinity));
    if (dear) protecting.add(member.name.toLowerCase());
    else protecting.delete(member.name.toLowerCase());
  }
  const protecting = new Set(); // member names (lowercase) carrying something dear this session
  let keysById = null;
  const keyOfId = (id) => (keysById ??= new Map(Object.entries(core.ItemIdentifiers ?? {}).map(([key, value]) => [value, key]))).get(id) ?? null;

  /** A PKer out in the Wilderness with something dear on them (a medium or high risker, or a build whose own
   *  pieces are dear, such as an AGS pure) keeps Protect Item on, as players do. */
  function protectItem(bot, member) {
    const prayers = core.PrayerHandler;
    const name = member?.name?.toLowerCase?.();
    if (!prayers || !name || core.Wilderness?.isIn?.(bot) !== true) return;
    if (!protecting.has(name) && !["medium", "high"].includes(riskOf(member))) return;
    const prayer = prayers.PROTECT_ITEM;
    if (!Number.isInteger(prayer) || prayers.isActivated?.(bot, prayer)) return;
    const skills = bot.getSkillManager?.();
    if ((skills?.getMaxLevel?.(core.Skill.PRAYER) ?? 0) < 25 || (skills?.getCurrentLevel?.(core.Skill.PRAYER) ?? 0) <= 0) return;
    prayers.activatePrayerPrayerId?.(bot, prayer);
  }

  // Fashion (data.fashion): clue scroll rewards (tsps's clue-caskets.json, each tier's uniques and mega-rares) in
  // the slots that matter least, as players wear them: as often as a PKer's taste for looks says (by build
  // class), from the clue tiers their wealth reaches (gear level), only what their levels can wear, and for a
  // fashion-minded pure now and then no top at all.
  const FASHION_SLOTS = { head: 0, cape: 1, neck: 2, body: 4, shield: 5, legs: 7, hands: 9, feet: 10 };
  const NO_TOP = "NONE";
  const fashionPieces = (() => {
    if (!data.fashion) return [];
    let tables;
    try {
      tables = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "definitions", "clue-caskets.json"), "utf8")).tables ?? {};
    } catch {
      say("PKers wear no clue pieces: tsps has no data/definitions/clue-caskets.json");
      return [];
    }
    const keyOf = new Map();
    for (const [key, id] of Object.entries(core.ItemIdentifiers ?? {})) if (Number.isInteger(id) && !keyOf.has(id)) keyOf.set(id, key);
    const slotNames = new Map(Object.entries(FASHION_SLOTS).map(([name, slot]) => [slot, name]));
    const pieces = new Map();
    for (const [tier, table] of Object.entries(tables)) {
      for (const entry of table.entries ?? []) {
        const mega = /mega/i.test(entry.section ?? "");
        const key = keyOf.get(entry.item_id);
        if (!key || pieces.has(key) || (!mega && !/uniques/i.test(entry.section ?? ""))) continue;
        const definition = core.ItemDefinition.forId?.(entry.item_id);
        const slot = slotNames.get(definition?.getEquipmentType?.()?.getSlot?.());
        if (!slot || definition?.isTradeable?.() === false) continue;
        pieces.set(key, { key, slot, tier: mega ? "mega" : tier, weight: Number(entry.weight) || 1, needs: requirementsOf(key) });
      }
    }
    // Fashion that isn't a clue reward (data.fashion.extra: the Castle Wars halos, say), as tier "extra".
    for (const extra of data.fashion.extra ?? []) {
      const definition = Number.isInteger(itemId(extra.item)) ? core.ItemDefinition.forId?.(itemId(extra.item)) : null;
      const slot = slotNames.get(definition?.getEquipmentType?.()?.getSlot?.());
      if (slot) pieces.set(extra.item, { key: extra.item, slot, tier: "extra", weight: Number(extra.weight) || 1, needs: requirementsOf(extra.item) });
    }
    return [...pieces.values()];
  })();

  /** Clue pieces in the slots a PKer's taste puts fashion in (newStyle): a clue tier first (data.fashion
   *  tierWeights, among those their gear level reaches: tiers), then a piece of it by how often clues give it. */
  function dressUp(slots, levels, gear, kind, taste, random) {
    const reach = data.fashion?.tiers ?? {};
    const tierWeights = data.fashion?.tierWeights ?? {};
    for (const slot of Object.keys(FASHION_SLOTS)) {
      if ((slot === "body" || slot === "legs") && !(data.fashion?.bodyAndLegs ?? []).includes(kind)) continue;
      if (random() >= taste) continue;
      if (slot === "body" && random() < (data.fashion?.noTop ?? 0)) {
        slots.body = NO_TOP;
        continue;
      }
      const options = fashionPieces.filter((piece) => piece.slot === slot && (gear ?? 50) >= (reach[piece.tier] ?? 0)
        && piece.needs.every((need, index) => (levels[index] ?? 1) >= need));
      if (options.length === 0) continue;
      const tier = weighted([...new Set(options.map((piece) => piece.tier))].map((name) => [name, tierWeights[name] ?? 1]), random);
      slots[slot] = weighted(options.filter((piece) => piece.tier === tier).map((piece) => [piece.key, piece.weight]), random);
    }
  }

  /** Where a PKer heads in the Wilderness: some stay by the ditch (levels 1-2), some go deeper (3-6). */
  function wildFor(member) {
    const roam = traitsOf(member)?.roam;
    const places = homeOf(member).wild;
    const level = (place) => Math.floor((place.y - 3520) / 8) + 1;
    const spots = roam === "ditch" ? places.filter((place) => level(place) <= 2)
      : roam === "deep" ? places.filter((place) => level(place) >= 3) : places;
    return spots.length > 0 ? spots : places;
  }

  // Lent PKers (player-bots:lend): tsps fills its Wilderness slots with them, where they go as its brain
  // sends them. Their trips here are only what personaUpkeep needs.
  const lentTrips = new WeakMap(); // bot -> { lastTarget }
  const { getWildernessHotspot } = bots("behaviours/pvp/WildernessHotspotRegistry.PlayerBots.js");
  /** The Wilderness level at the middle of a slot tsps fills (its region, or its pen's area), or null. */
  function wildernessLevelOf(details) {
    const area = details?.regionBounds ?? (details?.hotspotId ? getWildernessHotspot?.(details.hotspotId)?.area : null);
    if (!area || !Number.isFinite(area.minY) || !Number.isFinite(area.maxY)) return null;
    return Math.max(1, Math.floor(((area.minY + area.maxY) / 2 - 3520) / 8) + 1);
  }
  /** Whether a PKer's personality goes to Wilderness `level`: a rat stays by the ditch, a hunter goes deep. */
  function roamsTo(member, level) {
    if (level == null) return true;
    const roam = traitsOf(member)?.roam;
    return roam === "ditch" ? level <= 2 : roam === "deep" ? level >= 3 : true;
  }

  /** Every tick of a PKer's trip: their own eat threshold (tsps clears its cache on every change of
   *  mode), and an opening word when they take on a real player. */
  function personaUpkeep(ctx, trip, member) {
    const pvp = ctx.state?.pvp;
    if (!pvp || !member?.pk?.persona) return;
    memberByState.set(ctx.state, member);
    protectItem(ctx.player, member);
    const own = personaOf(ctx.state)?.profile;
    if (own && (pvp.cachedEatAtHpRatio !== own.eatAtHpRatio || pvp.cachedEatAtHpRatioProfileId !== pvp.profileId)) {
      pvp.cachedEatAtHpRatio = own.eatAtHpRatio;
      pvp.cachedEatAtHpRatioProfileId = pvp.profileId;
    }
    const targetName = pvp.targetUsername ?? null;
    if (targetName === trip.lastTarget) return;
    trip.lastTarget = targetName;
    const target = targetName ? core.World.getPlayerByName?.(targetName) : null;
    if (!target || target.isPlayerBot?.() === true) return;
    note(ctx.player, `goes for ${targetName} [${member.pk.persona.type} ${skillOf(member.pk.persona)}]`);
    react("fight", ctx.player, member, target);
  }

  /** Naton's model drives a hybrid PKer while their trip is out fighting, against the target tsps's
   *  brain found for them; it lets go at the bank, on the way and when they die. */
  function natonUpkeep(ctx, trip, member) {
    if (!naton) return;
    const { player, state } = ctx;
    // Not while a hunting PKer (Bounty Hunter) walks to its prey or waits at its side: the model's fight goes on
    // with a player anywhere in the Wilderness, however far, and its steps cancel the walk.
    const drive = trip.phase === "fight" && !trip.chase && !trip.waiting && state?.pvp?.preferredCombatStyle === "hybrid" &&
      member?.pk?.persona && (player.getHitpoints?.() ?? 0) > 0;
    if (drive) {
      const { from = 0.6, to = 1 } = data.naton.attention ?? {};
      const skill = skillOf(member.pk.persona) ?? 50;
      const target = state.pvp.targetPlayer?.isRegistered?.() === true ? state.pvp.targetPlayer : null;
      if (!naton.isEnrolled(player)) note(player, `fights with Naton's model (attention ${Math.round((from + (to - from) * skill / 100) * 100)}%)`);
      naton.enroll(player, { state, target, attention: from + (to - from) * skill / 100 });
      drivenStates.add(state);
    } else if (naton.isEnrolled(player)) {
      naton.unenroll(player);
      drivenStates.delete(state);
    }
  }

  /** The PK trip: bank and restock, walk out over the ditch, fight with tsps's PvP brain, walk back. */
  function activity(fight) {
    const tripAction = {
      id: "populationPkTrip",
      // Banking is progress; walking is when they move, so a walk that's stuck fails and is retried.
      madeProgress(ctx) {
        const trip = trips.get(ctx.player);
        // A hunting PKer walking to its prey (trip.chase) makes progress by moving, as on its walks; waiting at its
        // prey's side is progress too.
        if (trip?.phase === "fight" && trip.waiting && assignedTo(ctx.player)) return true;
        if (trip?.phase === "fight" && !trip.chase) return fight.madeProgress?.(ctx) !== false;
        if (trip?.phase !== "out" && trip?.phase !== "home" && !trip?.chase) return true;
        const at = ctx.player.getLocation();
        const here = `${at.getX()},${at.getY()},${at.getZ()}`;
        const moved = here !== lastTile.get(ctx.player);
        lastTile.set(ctx.player, here);
        return moved || ctx.player.getForceMovement?.() != null;
      },
      update(ctx) {
        const { player, nowMs } = ctx;
        const member = memberOf(player);
        const bank = homeOf(member);
        // The eastern bank route can cross the native Varrock ditch hotspot.
        const allowHotspots = bank.allowHotspots === true;
        let trip = trips.get(player);
        if (trip) trip.state = ctx.state;
        if (!trip) {
          // One who logged in out in the Wilderness (loginPlace) is mid-trip, geared up as they spawned.
          const out = !near(player, bank, 12) && core.Wilderness?.isIn?.(player) === true;
          trip = out
            ? { phase: "fight", until: nowMs + between(data.tripMinutes) * 60000, checkAt: 0, tries: 0 }
            : { phase: near(player, bank, 12) ? "bank" : "home", until: nowMs + between(data.bankSeconds) * 1000, tries: 0 };
          trip.state = ctx.state;
          trips.set(player, trip);
          if (out) note(player, "logged in out in the Wilderness");
        }
        personaUpkeep(ctx, trip, member);
        natonUpkeep(ctx, trip, member);
        if ((player.getHitpoints?.() ?? 1) <= 0 || player.isDyingReturn?.() === true) {
          trip.phase = "dead";
          return "running";
        }
        switch (trip.phase) {
          case "dead":
            // tsps puts a PKer back where they logged in: the bank.
            Object.assign(trip, { phase: near(player, bank, 12) ? "bank" : "home", restocked: false, until: nowMs + between(data.bankSeconds) * 1000, walk: null, ranHome: false });
            note(player, trip.phase === "bank" ? "is back at the bank after dying, restocking" : "walks back to the bank after dying");
            return "running";
          case "bank": {
            // Restock once per visit, out of combat: tsps builds their pinned preset afresh.
            if (!trip.restocked && !inCombat(player)) {
              trip.restocked = true;
              applyGeneratedPvpLoadout(player, ctx.state, { api });
            }
            // A hunting PKer goes as soon as it's restocked, towards its prey.
            const hunted = huntOf(player);
            const huntTile = hunted ? tileOf(hunted) : ditchWaitTile(player);
            if (trip.leaving || (nowMs < trip.until && !(huntTile && trip.restocked))) return "running";
            const goal = huntTile ?? scatter(pickOne(wildFor(member)), 4);
            Object.assign(trip, { phase: "out", walk: createWalkToAction({ ...goal, radius: huntTile ? 2 : 3, allowHotspots: allowHotspots || !!huntTile }), huntTile, tries: 0, minFood: undefined });
            note(player, hunted ? `heads out over the ditch after ${hunted.getUsername()} (Bounty Hunter)` : "heads out over the ditch");
            return "running";
          }
          case "out":
          case "home": {
            const outward = trip.phase === "out";
            // Out after a real player (Bounty Hunter): the walk follows them, and close by in the Wilderness, it's a fight.
            const hunted = outward ? huntOf(player) : null;
            if (hunted && core.Wilderness?.isIn?.(player) === true && tilesApart(player, hunted) <= HUNT_CHASE_TILES) {
              Object.assign(trip, { phase: "fight", until: nowMs + between(data.tripMinutes) * 60000, checkAt: 0, roam: null, roamAt: null, chase: null });
              note(player, `has caught up with ${hunted.getUsername()} (Bounty Hunter)`);
              return "running";
            }
            const huntTile = hunted ? tileOf(hunted) : outward ? ditchWaitTile(player) : null;
            if (huntTile && (!trip.huntTile || !nearAt(trip.huntTile, huntTile, HUNT_REAIM_TILES))) {
              trip.huntTile = huntTile;
              trip.walk = createWalkToAction({ ...huntTile, radius: 2, allowHotspots: true });
            }
            const freshWalk = () => {
              const goal = huntTile ?? (outward ? scatter(pickOne(wildFor(member)), 4) : scatter(bank, 2));
              return createWalkToAction({ ...goal, radius: huntTile ? 2 : 3, allowHotspots: allowHotspots || !!huntTile });
            };
            // Over the ditch and attacked: they fight, rather than walk on taking hits.
            if (outward && inCombat(player) && core.Wilderness?.isIn?.(player) === true) {
              Object.assign(trip, { phase: "fight", until: nowMs + between(data.tripMinutes) * 60000, checkAt: 0, roam: null, roamAt: null });
              note(player, "is out PKing (attacked on the way)");
              return "running";
            }
            // A walk that stands still for a while (stuck on a wall in the bank, say) starts afresh,
            // rather than leaving them standing about for tsps's minute.
            const at = player.getLocation();
            const here = `${at.getX()},${at.getY()},${at.getZ()}`;
            if (here !== trip.lastTile) Object.assign(trip, { lastTile: here, movedAt: nowMs });
            else if (nowMs - (trip.movedAt ?? nowMs) > STALL_MS && !inCombat(player) && player.getForceMovement?.() == null) {
              Object.assign(trip, { walk: freshWalk(), movedAt: nowMs });
            }
            const result = trip.walk?.update(ctx) ?? "failed";
            if (result === "running") return "running";
            if (result === "failed" && ++trip.tries < WALK_RETRIES) {
              trip.walk = freshWalk();
              return "running";
            }
            if (outward) {
              Object.assign(trip, { phase: "fight", until: nowMs + between(data.tripMinutes) * 60000, checkAt: 0 });
              note(player, "is out PKing");
            } else {
              Object.assign(trip, { phase: "bank", restocked: false, until: nowMs + between(data.bankSeconds) * 1000, ranHome: false });
              note(player, "is back at the bank to restock");
            }
            return "running";
          }
          case "fight":
          default: {
            // Out of food in a fight, tsps's brain escapes by teleport, to a PvP hotspot of its own
            // (the Varrock ditch); a PKer escapes home instead (escapeHome), and restocks there.
            const retreat = ctx.state?.pvp?.retreat;
            escapeHome(player, ctx.state?.pvp);
            if (!retreat && near(player, bank, 12) && core.Wilderness?.isIn?.(player) !== true) {
              Object.assign(trip, { phase: "bank", restocked: false, until: nowMs + between(data.bankSeconds) * 1000, ranHome: false });
              note(player, "escaped home to the bank, restocking");
              return "running";
            }
            // A hunt (Bounty Hunter) keeps the trip going while there's food.
            const hunted = huntOf(player);
            const ditch = hunted ? null : ditchWaitTile(player);
            if (nowMs >= (trip.checkAt ?? 0)) {
              trip.checkAt = nowMs + FIGHT_CHECK_MS;
              // A fight going nowhere is left as a player would: tsps's escape, home to restock. Never a hunter's
              // fight with its Bounty Hunter prey.
              const pointless = !retreat && ctx.state?.pvp ? stalemate(player, trip, nowMs) : null;
              if (pointless && pointless !== hunted) {
                const why = `leaves a fight going nowhere with ${pointless.getUsername?.() ?? "someone"}`;
                if (runsOnFoot(player, ctx.state)) startRun(player, ctx.state, nowMs, why);
                else {
                  startEscape(player, ctx.state.pvp, nowMs, 0);
                  note(player, why);
                }
                return "running";
              }
              // A fight it can't win any more is left by the tactics (runForIt), through the trip's escape home.
              const spent = foodLeft(player) <= minFoodOf(trip) || (nowMs >= trip.until && !hunted && !ditch) || trip.leaving;
              if (spent && !inCombat(player)) {
                if (ctx.state?.pvp) ctx.state.pvp.targetUsername = null;
                Object.assign(trip, { phase: "home", walk: createWalkToAction({ ...scatter(bank, 2), radius: 3, allowHotspots }), tries: 0 });
                note(player, `walks back to the bank (${trip.leaving ? "done for now" : foodLeft(player) <= minFoodOf(trip) ? "low on food" : "trip over"})`);
                return "running";
              }
            }
            // Hunting (Bounty Hunter): after the prey wherever they are in the Wilderness, rather than roaming. Close
            // by, they're its target in tsps's fight loop when it may attack them. When the prey is too shallow for
            // their levels' gap, it goes to the first place north of them deep enough to fight and waits there for
            // them (meetingTile); when something else stops it (they're in a fight in singles), it walks up to them
            // and waits at their side.
            if ((hunted || ditch) && !retreat) {
              trip.waiting = false;
              const { CombatFactory, CanAttackResponse } = core;
              const ready = hunted && near(player, tileOf(hunted), HUNT_CHASE_TILES) &&
                CombatFactory.canAttackByPolicy(player, hunted) === CanAttackResponse.CAN_ATTACK;
              if (ready) {
                const combat = player.getCombat();
                const attacker = combat.getAttacker();
                const attackingBot = attacker?.isPlayerBot?.() && attacker.getCombat().getTarget() === player ? attacker : null;
                const other = combat.getTarget() ?? attackingBot ?? ctx.state?.pvp?.targetPlayer;
                if (other?.isPlayer?.() && other !== hunted && near(player, tileOf(other), HUNT_CHASE_TILES)) {
                  player.forceChat("off");
                  if (other.isPlayerBot()) partWays(player, other, nowMs);
                  else dropOpponent(player, other, nowMs);
                }
              }
              const canStart = ready && mayAttack(player, hunted);
              if (canStart || (!ready && fighting(player))) {
                trip.chase = null;
                if (canStart) aimAt(ctx, hunted);
                fight.update(ctx);
                return "running";
              }
              // Drop the combat click while walking to the target or waiting for legal range.
              if (player.getCombat?.()?.getTarget?.()) player.getCombat().reset?.();
              const meet = ditch ?? meetingTile(player, hunted);
              const goal = meet ?? tileOf(hunted);
              const radius = meet ? HUNT_WAIT_TILES : HUNT_CLOSE_TILES;
              if (!near(player, goal, radius)) {
                const moved = trip.chaseTile && !nearAt(trip.chaseTile, goal, HUNT_REAIM_TILES);
                if (!trip.chase || moved) {
                  if (meet && hunted && !trip.chaseTile?.meet) note(player, `waits for ${hunted.getUsername()} at ${meet.x},${meet.y}, where their levels' gap fits (Bounty Hunter)`);
                  trip.chaseTile = { ...goal, meet: !!meet };
                  // A player can wait inside a hotspot normally reserved for its own bots.
                  trip.chase = createWalkToAction({ ...goal, radius, allowHotspots: true });
                }
                if (trip.chase.update(ctx) !== "running") trip.chase = null;
                return "running";
              }
              trip.chase = null;
              trip.waiting = true;
              return "running";
            }
            trip.waiting = false;
            trip.chase = null;
            // Between fights a PKer walks about the low Wilderness looking for one, as players do;
            // a fight (or tsps's brain picking a target) comes first.
            const engaged = inCombat(player) || !!ctx.state?.pvp?.targetUsername;
            const roamDelay = () => nowMs + between(data.roamSeconds ?? [20, 60]) * 1000;
            if (trip.roam && !engaged) {
              if (trip.roam.update(ctx) !== "running") Object.assign(trip, { roam: null, roamAt: roamDelay() });
              return "running";
            }
            if (engaged) Object.assign(trip, { roam: null, roamAt: null });
            else if (nowMs >= (trip.roamAt ??= roamDelay())) {
              trip.roam = createWalkToAction({ ...scatter(pickNear(wildFor(member), player, ROAM_TILES), 3), radius: 2 });
              return "running";
            }
            // tsps's fight loop never ends by itself; the trip ends it.
            fight.update(ctx);
            return "running";
          }
        }
      },
      stop(ctx) {
        if (ctx?.player) clearMovementRequest?.(ctx.player);
      },
    };
    return {
      id: "population_pk", resolver: false, resolves: null, mode: "pvp", capacity: 100000, repeat: true,
      ephemeral: false, manual: false, failureCooldownMs: 5000, requires: [], setup: [],
      actions: [tripAction], produces: [], site: null,
    };
  }

  function pickOne(list) {
    return list[Math.floor(Math.random() * list.length)];
  }

  /** One of `places` within `tiles` of the player (any of them when none is). */
  function pickNear(places, player, tiles) {
    const at = player.getLocation();
    const close = places.filter((place) => Math.max(Math.abs(place.x - at.getX()), Math.abs(place.y - at.getY())) <= tiles);
    return pickOne(close.length > 0 ? close : places);
  }

  return {
    spot: data.spot,
    /** Every PK home: its bank (id, x, y, z, radius, crowd, nearTiles), Edgeville's first. */
    homes: HOMES.map(({ wild, classes, ...bank }) => bank),
    /** The id of a PKer's home bank. */
    homeIdOf: (member) => homeOf(member).id,
    newBuild,
    rebalance,
    backfillPersonas,
    fillBands,
    homeBands,
    /** Puts the personalities to work in tsps's PvP brain (persona.js) and its retreat event; which
     *  parts are on, or null without personas. */
    installPersonas() {
      if (!personas) return null;
      const on = guardPersonas({ api, personaOf, traitsOfPlayer: aggroOf });
      api.onCustomEvent?.("player-bots:pvp-defensive-action", onDefensiveAction);
      api.onCustomEvent?.("player-bots:retreat-ditch", onRetreatDitch);
      api.onCustomEvent?.("player-bots:full-attention", onFullAttention);
      runnersOn = Array.isArray(data.escape?.runShare) && typeof tactics?.threatOf === "function";
      return { ...on, flee: true, runners: runnersOn, types: Object.keys(data.personas.types ?? {}).length };
    },
    /** Puts Naton's model to work for hybrid PKers (naton.js, takeover.js); what's on, or null. */
    installNaton() {
      if (!naton) return null;
      return { ...naton.install({ ticks: true }), ...takeover.install(), model: naton.model ?? data.naton.model ?? "FineTunedNh" };
    },
    /** Puts skilled fighting to work in tsps's PvP brain (tactics.js); which habits are on, or null. */
    installTactics() {
      const on = tactics ? tactics.install() : null;
      // After the tactics' own turns: a PKer that brews on stays (keepFighting), else a runner out of food runs home;
      // a runner eats by its chaser, not by the tactics' fight eating.
      if (personas) api.onCustomEvent?.("player-bots:pvp-defensive-action", onOutOfFood);
      if (personas) api.onCustomEvent?.("player-bots:eat-at", onRunnerEatAt);
      return on;
    },
    /** The skill a PKer plays at (persona.js), or null. */
    skillOf: (persona) => skillOf(persona),
    /** A PKer's personality traits (persona.js), or null. */
    traitsOf: (member) => traitsOf(member),
    metadata,
    activity,
    onLoadout,
    combatLevel,
    /** Whether Naton's model drives a PKer now (its weapons are the model's to switch). */
    isDriven: (player) => naton?.isEnrolled?.(player) === true,
    /** The PKers' fighting for another plugin's PvP bots (the arena's), which can't install its own beside
     *  this: the tactics at a skill, Naton's model on a target, and places besides the Wilderness where the
     *  model fights. */
    lend: {
      tactics: () => tactics != null,
      naton: () => naton != null,
      /** `state`'s bot fights with the tactics at `skill` (0-100); with `persona` (from `persona` below), with its
       *  personality too: its traits in the tactics (careful, risk, bait) and its own profile (tsps's tier, nudged). */
      fightWith(state, skill, persona = null) {
        if (!state) return;
        lentSkills.set(state, skill);
        if (persona) lentPersonas.set(state, persona);
      },
      /** A new personality and skill as the cast rolls them, for a bot of a build class (pure, zerker, main, hybrid,
       *  f2p) at a combat level: { type, skill }, or null without personalities. */
      persona(buildClass, combat, random = Math.random) {
        return personas ? personas.roll(null, combat, random, buildClass) : null;
      },
      /** The skill a personality plays at (as the cast's: lifted), its tsps tier and its traits. */
      skillOf: (persona) => skillOf(persona),
      tierFor: (persona) => (personas && persona ? personas.tierFor(persona, null) : null),
      traitsOf: (persona) => (personas && persona ? personas.traits(persona) : null),
      /** Naton's model drives `bot` against `target` ({ target, state, attention }). */
      enroll(bot, options) {
        naton?.enroll?.(bot, options);
      },
      /** Back to tsps's own brain. */
      forget(bot, state) {
        if (state) {
          lentSkills.delete(state);
          lentPersonas.delete(state);
        }
        if (naton?.isEnrolled?.(bot)) naton.unenroll(bot);
      },
      /** `inside(tile)`: more ground where Naton's model fights. */
      fightArea(inside) {
        if (typeof inside === "function") fightAreas.push(inside);
      },
      /** How closely a bot of a skill follows the model (data.naton.attention: { from, to }). */
      attention: data.naton?.attention ?? null,
    },
    /** Bounty Hunter in the open Wilderness (0-tsps-bounty): the PKers it can give a real player as a target, and
     *  their hunt of that player. */
    bounty: {
      off: onOff,
      canAttack(request) {
        const until = offUntil.get(request.target);
        if (until && until > Date.now() && assignedTo(request.attacker) !== request.target) {
          request.allow = false;
        }
      },
      onAttackStarted({ attacker, target }) {
        if (offUntil.has(attacker) && target.isPlayerBot?.() && assignedTo(target) !== attacker &&
            !attacker.getCombat().isAutoRetaliating()) {
          offUntil.delete(attacker);
        }
      },
      /** Active members' builds eligible for Bounty Hunter: { bot, combat, inWilderness, prey }. */
      candidates() {
        const out = [];
        for (const [name, member] of byName) {
          if (classOf(member.pk.archetype) === "f2p") continue;
          const bot = core.World.getPlayerByName?.(name);
          const trip = bot ? trips.get(bot) : null;
          if (!trip || trip.leaving || bot.isRegistered?.() === false || (bot.getHitpoints?.() ?? 0) <= 0) continue;
          out.push({ bot, combat: bot.getSkillManager().getCombatLevel(), inWilderness: core.Wilderness?.isIn?.(bot) === true, prey: hunts.get(name) ?? null });
        }
        return out;
      },
      /** `bot` hunts `player`: out from the bank to them, and they're its target first. */
      hunt(bot, player) {
        hunts.set(String(bot.getUsername()).toLowerCase(), player);
        note(bot, `hunts ${player.getUsername()} (Bounty Hunter)`);
      },
      /** The hunt is over: `bot` lets its prey go (as its target too, out of a fight). */
      stop(bot) {
        const name = String(bot?.getUsername?.() ?? "").toLowerCase();
        const prey = hunts.get(name);
        if (!hunts.delete(name)) return;
        const trip = trips.get(bot);
        const pvp = trip?.state?.pvp;
        if (pvp && prey && pvp.targetPlayer === prey && !inCombat(bot)) {
          pvp.targetPlayer = null;
          pvp.targetUsername = null;
        }
        if (trip) Object.assign(trip, { chase: null, huntTile: null });
      },
    },
    /** Whether a PK build (a member's `pk`) is a pure's or a zerker's: low Defence. */
    isPure: (build) => ["pure", "zerker"].includes(classOf(build?.archetype)),
    /** A PKer comes in (logs in, or is lent to tsps): known by name from now, with this session's risk. */
    track(member) {
      byName.set(member.name.toLowerCase(), member);
      sessionRisk.set(member.name.toLowerCase(), rollRisk(member));
    },
    untrack(member) {
      byName.delete(member.name.toLowerCase());
      sessionRisk.delete(member.name.toLowerCase());
      protecting.delete(member.name.toLowerCase());
      hunts.delete(member.name.toLowerCase());
      dressedThisSession.delete(member);
    },
    /** A PKer's risk this session ("low", "medium", "high"), or null when they aren't in. */
    riskOf,
    /** Whether a PKer who just died logs out rather than going out again: by their risk (a high risker who
     *  lost it all always does) and personality (data.risk.leaveAfterDeath). */
    leavesAfterDeath(member, random = Math.random) {
      const risk = riskOf(member) ?? "low";
      if (risk === "high") return true;
      const rules = RISK.leaveAfterDeath ?? {};
      const chance = Number(rules[risk] ?? (risk === "high" ? 1 : 0)) + Number(rules.byPersona?.[member?.pk?.persona?.type] ?? 0);
      return random() < Math.max(0, Math.min(1, chance));
    },
    /** A PKer who died as a medium or high risker: low risk for data.risk.lossHours, as if rebuilding their bank.
     *  True when that changed them (their cast entry, to save). */
    noteLoss(member, nowMs = Date.now()) {
      if (!["medium", "high"].includes(riskOf(member))) return false;
      member.pk.lowRiskUntil = Math.round(nowMs + between(RISK.lossHours) * 3600000);
      sessionRisk.set(member.name.toLowerCase(), "low");
      return true;
    },
    /** A PKer to lend to tsps for one of its Wilderness slots (player-bots:lend), from `free`: one whose
     *  personality goes where the slot is (a rat stays by the ditch, a hunter goes deep), never an F2P build
     *  (tsps's Wilderness bots are members'), and mostly one near `levels` (the real players' combat levels
     *  there, as data.match has it at the ditch). Null when none fits. */
    lendFor(details, free, levels = []) {
      const level = wildernessLevelOf(details);
      const fits = free.filter((member) => classOf(member.pk.archetype) !== "f2p" && roamsTo(member, level));
      if (fits.length === 0) return null;
      const match = { chance: 0, spread: 0, ...(data.match ?? {}) };
      const near = levels.length > 0 ? levels[Math.floor(Math.random() * levels.length)] : null;
      const close = near == null ? [] : fits.filter((member) => Math.abs(Number(member.pk.combat) - near) <= match.spread);
      const pool = close.length > 0 && Math.random() < match.chance ? close : fits;
      return pool[Math.floor(Math.random() * pool.length)];
    },
    /** A lent PKer is in as tsps's bot: their state is theirs from now (personality, skill, tactics). */
    lentIn(player, state, member) {
      if (state) memberByState.set(state, member);
    },
    /** A lent PKer, every few ticks: their own eat threshold, and an opening word on a real player. */
    lentUpkeep(player, state, member) {
      if (!state) return;
      let trip = lentTrips.get(player);
      if (!trip) lentTrips.set(player, (trip = { lastTarget: null }));
      personaUpkeep({ player, state }, trip, member);
    },
    /** A PKer died. Their brain doesn't run while they're dead, so their trip learns it here; tsps
     *  brings them back at the bank, where it picks up: restock, then out again. */
    died(bot) {
      const trip = trips.get(bot);
      if (!trip) return;
      Object.assign(trip, { phase: "dead", walk: null });
      // An escape cut short by death is over: tsps would finish its teleport after the respawn.
      if (trip.state?.pvp) trip.state.pvp.retreat = null;
    },
    /** A dead PKer is back at the bank (the director's respawn): their gear and food go on at once,
     *  or tsps's brain would see no food and escape by teleport to a PvP hotspot of its own. */
    respawned(bot, initialState) {
      const state = trips.get(bot)?.state ?? initialState;
      if (!state) return;
      try {
        applyGeneratedPvpLoadout(bot, state, { api });
      } catch (error) {
        note(bot, `couldn't restock on respawning: ${error?.message ?? error}`);
      }
    },
    /** Sends a PKer whose session is over back to the bank (and keeps them there). */
    sendHome(bot) {
      const trip = trips.get(bot);
      if (trip) trip.leaving = true;
    },
    /** One line on where a PKer's trip stands, for the verbose log. */
    describe(bot) {
      const trip = trips.get(bot);
      const at = bot.getLocation?.();
      const prayers = core.PrayerHandler ?? {};
      const overheads = { PROTECT_FROM_MELEE: "melee", PROTECT_FROM_MISSILES: "missiles", PROTECT_FROM_MAGIC: "magic", SMITE: "smite", REDEMPTION: "redemption", RETRIBUTION: "retribution" };
      const praying = Object.entries(overheads).filter(([key]) => Number.isInteger(prayers[key]) && prayers.isActivated?.(bot, prayers[key]) === true).map(([, name]) => name);
      const persona = memberOf(bot)?.pk?.persona;
      const risk = riskOf(memberOf(bot));
      const protecting = Number.isInteger(prayers.PROTECT_ITEM) && prayers.isActivated?.(bot, prayers.PROTECT_ITEM) === true;
      return `${trip?.phase ?? "no trip"}, hp ${bot.getHitpoints?.() ?? "?"}, food ${foodLeft(bot)}, at ${at?.getX?.()},${at?.getY?.()}${inCombat(bot) ? ", in combat" : ""}, ${trip?.state?.pvp?.preferredCombatStyle ?? "?"}${praying.length > 0 ? `, praying ${praying.join("+")}` : ""}${risk ? `, ${risk} risk${protecting ? " (protect item)" : ""}` : ""}${persona ? ` <${persona.type} ${skillOf(persona)} ${trip?.state?.pvp?.profileId ?? "?"}>` : ""}`;
    },
    /** Whether a leaving PKer can log out now: at the bank and out of combat. */
    readyToLeave: (bot) => near(bot, homeOf(memberOf(bot)), HOME_TILES + 6) && !inCombat(bot),
    spawnTile: (home = HOMES[0]) => tile(scatter(home, home.radius ?? 3)),
    /** Where a PKer logging in appears: most often (logInOut) out in the low Wilderness mid-trip, at
     *  one of the wild spots logInAwayTiles or more from every real player ({ x, y, z } entries), so
     *  nobody pops up in front of them; null for the bank. */
    loginPlace(players, member = null) {
      if (Math.random() >= (data.logInOut ?? 0)) return null;
      const away = data.logInAwayTiles ?? 16;
      const unseen = wildFor(member).filter((place) => players.every((player) => (player.z ?? 0) !== (place.z ?? 0)
        || Math.max(Math.abs(player.x - place.x), Math.abs(player.y - place.y)) >= away));
      return unseen.length > 0 ? { ...pickOne(unseen), radius: 4 } : null;
    },
  };
}

module.exports = { createPk, COMBAT };
