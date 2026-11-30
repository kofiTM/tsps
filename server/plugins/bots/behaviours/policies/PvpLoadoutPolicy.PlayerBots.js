"use strict";

const { applyPreset, canEquipPresetItem } = require("../../../modes/pvp/Presets.PvpMode");
const { Presetable } = require("../../../../src/main/typescript/elvarg/game/content/presets/Presetable");
const { CombatSpells } = require("../../../../src/main/typescript/elvarg/game/content/combat/magic/CombatSpells");
const { Item } = require("../../../../src/main/typescript/elvarg/game/model/Item");
const { MagicSpellbook } = require("../../../../src/main/typescript/elvarg/game/model/MagicSpellbook");
const { ItemIdentifiers } = require("../../../../src/main/typescript/elvarg/util/ItemIdentifiers");
const { Equipment } = require("../../../../src/main/typescript/elvarg/game/model/container/impl/Equipment");
const { getPvpProfile } = require("../pvp/PvpAssignment.PlayerBots");
const { archetypeCombatLevel } = require("../pvp/PvpTierLoadouts.PlayerBots");
const { getPvpLoadout, isLoadoutAvailable, PVP_LOADOUT_DEFINITIONS } = require("../pvp/PvpLoadoutRegistry.PlayerBots");
const { getWildernessHotspot } = require("../pvp/WildernessHotspotRegistry.PlayerBots");
const { canUseKitSpecial, getAmmoId, getSpecAmmoIds, getWeaponId, resolveConfiguredSpecWeaponId,
  setPvpAttackStyleBuild, useRapidAttackStyle, usesPvpStyles } = require("./PvpCombatRuntimeCache.PlayerBots"); // CUSTOM(population)
const { isFoodItem } = require("../../../items/Food.plugin");

const CURRENT_PRESET_ATTRIBUTE = "pvp:current-preset";

const ICE_BARRAGE_SPELL_ID = 12891;
const ICE_BLITZ_SPELL_ID = CombatSpells.ICE_BLITZ.spellId();
const ICE_BARRAGE_COMBAT_SPELL_ID = CombatSpells.ICE_BARRAGE.spellId();
const FIRE_BOLT_SPELL_ID = CombatSpells.FIRE_BOLT.spellId();
const FIRE_BLAST_SPELL_ID = CombatSpells.FIRE_BLAST.spellId();
const WIND_BLAST_SPELL_ID = CombatSpells.WIND_BLAST.spellId();
const BOT_LOADOUT_DEFINITIONS = PVP_LOADOUT_DEFINITIONS;

function pool(name) {
  const entries = BOT_LOADOUT_DEFINITIONS.pools[name];
  if (!Array.isArray(entries)) throw new Error("[pvp bot loadouts] unknown pool " + name);
  return Object.freeze(entries.map((key) => itemId(key, "pool " + name)));
}

function itemId(key, label) {
  const id = ItemIdentifiers[key];
  if (!Number.isInteger(id)) throw new Error("[pvp bot loadouts] " + label + " has unknown ItemIdentifiers key " + key);
  return id;
}

function itemIds(keys, label) {
  if (!Array.isArray(keys)) throw new Error("[pvp bot loadouts] " + label + " must be an array");
  return keys.map((key) => itemId(key, label));
}

function spellId(key) {
  const spell = CombatSpells[key];
  if (!spell || typeof spell.spellId !== "function") {
    throw new Error("[pvp bot loadouts] unknown CombatSpells key " + key);
  }
  return spell.spellId();
}

function magicPackages(definitions, spellCount) {
  if (!Array.isArray(definitions)) throw new Error("[pvp bot loadouts] magic packages must be an array");
  return Object.freeze(definitions.map((definition) => {
    if (!Array.isArray(definition.spells) || definition.spells.length !== spellCount) {
      throw new Error("[pvp bot loadouts] " + definition.style + " has invalid spell list");
    }
    const spells = definition.spells.map(spellId);
    return Object.freeze({
      weight: Number(definition.weight), style: definition.style, staffs: pool(definition.staffPool),
      strikeSpellId: spells[0], boltSpellId: spells[spellCount === 4 ? 1 : 0],
      blastSpellId: spells[spellCount === 4 ? 2 : 1], waveSpellId: spells[3],
    });
  }));
}

const ANCIENT_AUTOCAST_STAVES = pool("ancient_autocast_staves");
const REGULAR_AUTOCAST_STAVES = pool("regular_autocast_staves");
const REGULAR_MAGIC_PACKAGES = magicPackages(BOT_LOADOUT_DEFINITIONS.regularMagicPackages, 4);
function weightedPick(definitions, rng = Math.random) {
  if (!Array.isArray(definitions) || definitions.length === 0) {
    return null;
  }
  const totalWeight = definitions.reduce((sum, definition) => {
    const weight = Number(definition?.weight ?? 0);
    return weight > 0 ? sum + weight : sum;
  }, 0);
  if (totalWeight <= 0) {
    return definitions[0] ?? null;
  }
  let roll = rng() * totalWeight;
  for (const definition of definitions) {
    const weight = Number(definition?.weight ?? 0);
    if (weight <= 0) {
      continue;
    }
    roll -= weight;
    if (roll <= 0) {
      return definition;
    }
  }
  return definitions[definitions.length - 1] ?? null;
}

function choose(values, rng = Math.random) {
  if (!Array.isArray(values) || values.length === 0) {
    return null;
  }
  return values[Math.floor(rng() * values.length)] ?? null;
}

function matchesHotspotCombatBand(stats, state) {
  // Hotspot assignments carry their band; minigames (Castle Wars tiers) set one directly.
  const band = state?.pvp?.combatLevelRange ?? getWildernessHotspot(state?.pvp?.hotspotId)?.combatLevelRange;
  if (!band) return true;
  const level = archetypeCombatLevel(stats);
  return level >= band.min && level <= band.max;
}

/** SkillManager.getCombatLevel over a preset's [attack, defence, strength, hp, ranged, prayer, magic]. */
function presetCombatLevel(stats) {
  const [attack, defence, strength, hp, ranged, prayer, magic] = stats;
  const base = Math.floor((defence + hp + Math.floor(prayer / 2)) * 0.2535) + 1;
  return Math.min(126, Math.max(3, Math.floor(base + Math.max(
    (attack + strength) * 0.325,
    Math.floor(ranged * 1.5) * 0.325,
    Math.floor(magic * 1.5) * 0.325
  ))));
}

function hotspotCombatBand(state) {
  return state?.pvp?.combatLevelRange ?? getWildernessHotspot(state?.pvp?.hotspotId)?.combatLevelRange ?? null;
}

const PRESET_PRAYER_INDEX = 5;
const PRESET_HP_INDEX = 3;
/** Tuning never takes prayer below this (unless the build already has less), so protect prayers stay. */
const MIN_TUNED_PRAYER = 44;
/** Tuning never takes more than this much hitpoints off a build. */
const MAX_TUNED_HP_LOSS = 20;

/**
 * Nudges prayer, then hitpoints, so the build lands as close to `target` as it can.
 * Archetypes only exist at a few combat levels; this lets a hotspot's crowd cover every
 * level in its band, so a player of any level near it has someone in wilderness range.
 */
function tuneStatsToLevel(stats, target) {
  const limits = [
    [PRESET_PRAYER_INDEX, Math.min(stats[PRESET_PRAYER_INDEX], MIN_TUNED_PRAYER)],
    [PRESET_HP_INDEX, Math.max(10, Math.min(stats[PRESET_HP_INDEX], stats[PRESET_HP_INDEX] - MAX_TUNED_HP_LOSS))],
  ];
  for (const [index, floor] of limits) {
    const original = stats[index];
    let best = original;
    let bestGap = Math.abs(presetCombatLevel(stats) - target);
    if (bestGap === 0) return stats;
    for (let value = floor; value <= 99; value++) {
      stats[index] = value;
      const gap = Math.abs(presetCombatLevel(stats) - target);
      if (gap < bestGap || (gap === bestGap && Math.abs(value - original) < Math.abs(best - original))) {
        best = value;
        bestGap = gap;
      }
    }
    stats[index] = best;
  }
  return stats;
}

function canReachCombatLevel(stats, target) {
  return presetCombatLevel(tuneStatsToLevel([...stats], target)) === target;
}

function canFitHotspotCombatBand(stats, state) {
  const band = hotspotCombatBand(state);
  if (!band) return true;
  const level = presetCombatLevel(stats);
  const tuned = presetCombatLevel(tuneStatsToLevel([...stats], Math.min(band.max, Math.max(band.min, level))));
  return tuned >= band.min && tuned <= band.max;
}

/** The exact combat level this bot aims for inside its band; kept across regears. */
function resolveTargetCombatLevel(state) {
  const band = hotspotCombatBand(state);
  if (!band) return null;
  let target = Number(state?.pvp?.targetCombatLevel);
  if (!Number.isFinite(target) || target < band.min || target > band.max) {
    target = band.min + Math.floor(Math.random() * (band.max - band.min + 1));
    if (state?.pvp) state.pvp.targetCombatLevel = target;
  }
  return target;
}

function fitStatsToHotspotBand(stats, state, target) {
  const band = hotspotCombatBand(state);
  if (!band) return stats;
  if (target != null) tuneStatsToLevel(stats, target);
  const level = presetCombatLevel(stats);
  if (level < band.min || level > band.max) {
    tuneStatsToLevel(stats, Math.min(band.max, Math.max(band.min, level)));
  }
  return stats;
}

/** Low-tier bots carry a little less hitpoints; never raises a build's hitpoints. */
function lowerTierHitpoints(stats) {
  if (stats[PRESET_HP_INDEX] > 80) stats[PRESET_HP_INDEX] = Math.max(80, stats[PRESET_HP_INDEX] - 5);
  return stats;
}

function item(id, amount = 1) {
  return id == null ? null : new Item(id, amount);
}

const F2P_MAGIC_PACKAGES = magicPackages(BOT_LOADOUT_DEFINITIONS.f2pMagicPackages, 2);

function buildF2pMagicPackage(options = {}) {
  const {
    tier = "blast",
    elements = ["air", "water", "earth", "fire"],
  } = options;
  const allowedStyles = new Set(Array.isArray(elements) ? elements : ["air", "water", "earth", "fire"]);
  const packages = F2P_MAGIC_PACKAGES.filter((entry) => allowedStyles.has(entry.style));
  const selected = weightedPick(packages.length > 0 ? packages : F2P_MAGIC_PACKAGES) ?? F2P_MAGIC_PACKAGES[3];
  return {
    spellbook: MagicSpellbook.NORMAL,
    autocastSpellId: tier === "bolt" ? selected.boltSpellId : selected.blastSpellId,
    staffId: choose(selected.staffs),
    style: selected.style,
  };
}

function buildMagicPackage(profile, options = {}) {
  const confidenceTier = Number(profile?.confidenceTier ?? 2);
  const allowAncients = options.allowAncients !== false;
  const preferAncients = options.preferAncients === true;
  const hotspotId = typeof options.hotspotId === "string" ? options.hotspotId : "";

  const hotspotBias =
    hotspotId === "mage_bank" || hotspotId === "chaos_temple"
      ? 2
      : hotspotId === "revs_entrance" || hotspotId === "green_drags_gate"
      ? 1
      : hotspotId === "edge_ditch" || hotspotId === "edge_south"
      ? -1
      : 0;
  const effectiveTier = Math.max(1, confidenceTier + hotspotBias);

  const deepWildHotspot = hotspotId === "mage_bank" || hotspotId === "chaos_temple";
  const shouldUseAncients =
    allowAncients &&
    (
      preferAncients ||
      effectiveTier >= 4 ||
      (deepWildHotspot && effectiveTier >= 3)
    );

  if (shouldUseAncients) {
    const autocastSpellId =
      effectiveTier >= 4 ? ICE_BARRAGE_COMBAT_SPELL_ID : ICE_BLITZ_SPELL_ID;
    return {
      spellbook: MagicSpellbook.ANCIENT,
      autocastSpellId,
      staffId: choose(ANCIENT_AUTOCAST_STAVES),
      style: "ancient",
    };
  }

  const regularPackage = weightedPick(REGULAR_MAGIC_PACKAGES) ?? REGULAR_MAGIC_PACKAGES[3];
  let autocastSpellId = regularPackage.strikeSpellId;
  if (effectiveTier >= 4) {
    autocastSpellId = regularPackage.waveSpellId;
  } else if (effectiveTier >= 3) {
    autocastSpellId = regularPackage.blastSpellId;
  } else if (effectiveTier >= 2) {
    autocastSpellId = regularPackage.boltSpellId;
  }

  return {
    spellbook: MagicSpellbook.NORMAL,
    autocastSpellId,
    staffId: choose(regularPackage.staffs) ?? choose(REGULAR_AUTOCAST_STAVES),
    style: regularPackage.style,
  };
}

function profileAllowedForArchetype(archetype, profile) {
  const allowedProfiles = Array.isArray(archetype?.minimumProfileIds)
    ? archetype.minimumProfileIds
    : null;
  if (allowedProfiles && allowedProfiles.length > 0) {
    return allowedProfiles.includes(profile?.id ?? "standard");
  }
  const minimumConfidenceTier = Number(archetype?.minimumConfidenceTier ?? 0);
  if (minimumConfidenceTier > 0) {
    return Number(profile?.confidenceTier ?? 2) >= minimumConfidenceTier;
  }
  return true;
}

function resolveConfiguredItemId(spec, magicPackage, allowed = () => true) {
  if (spec == null) {
    return null;
  }
  const choices = Array.isArray(spec) ? spec : spec.choice;
  if (choices) {
    const candidates = choices.map((choice) => ({ choice, id: resolveConfiguredItemId(choice, magicPackage, allowed) }))
      .filter(({ choice, id }) => choice == null || id != null);
    return choose(candidates)?.id ?? null;
  }
  if (typeof spec === "string") {
    if (spec.startsWith("@")) {
      return choose(pool(spec.slice(1)).filter(allowed));
    }
    const id = spec === "magic_staff" ? magicPackage?.staffId : itemId(spec, "archetype item");
    return id != null && allowed(id) ? id : null;
  }
  if (spec.pool) {
    return choose(pool(spec.pool).filter(allowed));
  }
  if (spec.magicStaff) {
    const id = magicPackage?.staffId ?? itemId(spec.magicStaff, "archetype magicStaff");
    return allowed(id) ? id : null;
  }
  return spec.item ? resolveConfiguredItemId(spec.item, magicPackage, allowed) : null;
}

function resolveConfiguredItem(spec, magicPackage, allowed) {
  if (spec == null) {
    return null;
  }
  const amount = typeof spec === "object" && !Array.isArray(spec)
    ? Number(spec.amount ?? 1)
    : 1;
  const id = resolveConfiguredItemId(spec, magicPackage, allowed);
  return id == null ? null : item(id, amount);
}

const COSMETIC_SWAPS = new Map(Object.entries(BOT_LOADOUT_DEFINITIONS.cosmetics?.swaps ?? {}).map(([base, variants]) => [
  itemId(base, "cosmetics.swaps"), itemIds(variants, "cosmetics.swaps." + base),
]));

/** A rare bot wears up to cosmetics.maxSlots stat-identical cosmetic variants of its armour (gilded, trimmed, heraldic). */
function applyCosmeticSwaps(items, canWear = () => true, rng = Math.random) {
  const { chance = 0, maxSlots = 1 } = BOT_LOADOUT_DEFINITIONS.cosmetics ?? {};
  if (rng() >= chance) return items;
  const swappable = items.filter((entry) => COSMETIC_SWAPS.has(entry.getId()));
  const swaps = new Set();
  for (let n = 1 + Math.floor(rng() * maxSlots); n > 0 && swappable.length > swaps.size; n--) {
    let entry;
    do entry = choose(swappable, rng); while (swaps.has(entry));
    swaps.add(entry);
  }
  return items.map((entry) => {
    if (!swaps.has(entry)) return entry;
    const id = choose(COSMETIC_SWAPS.get(entry.getId()).filter(canWear), rng);
    return id == null ? entry : item(id);
  });
}

function buildConfiguredEquipment(definition, magicPackage) {
  const preset = { getStats: () => definition.stats };
  const canWear = (id) => canEquipPresetItem(preset, item(id));
  const equipment = Object.values(definition.equipment ?? {})
    .map((spec) => resolveConfiguredItem(spec, magicPackage, canWear))
    .filter((entry) => entry != null);
  return applyCosmeticSwaps(equipment, canWear);
}

function buildConfiguredInventory(definition, magicPackage) {
  const preset = { getStats: () => definition.stats };
  // Switches are worn mid-fight, so a pool only offers gear the build can wear, as equipment does.
  const wearable = (id) => item(id).getDefinition().getEquipmentType().getSlot() < 0 || canEquipPresetItem(preset, item(id));
  const inventory = [];
  for (const spec of definition.inventory ?? []) {
    const repeat = typeof spec === "object" && !Array.isArray(spec)
      ? Number(spec?.repeat ?? 1)
      : 1;
    for (let i = 0; i < repeat; i++) {
      const resolved = resolveConfiguredItem(spec, magicPackage, wearable);
      if (resolved) inventory.push(resolved);
    }
  }
  const fillId = resolveConfiguredItemId(definition.fill, magicPackage);
  while (fillId != null && inventory.length < 28) {
    inventory.push(item(fillId));
  }
  return inventory.slice(0, 28);
}

function resolveConfiguredMagicPackage(definition, profile, state) {
  const magic = definition.magic;
  if (!magic) {
    return null;
  }
  if (magic.type === "f2p") {
    return buildF2pMagicPackage(magic);
  }
  return buildMagicPackage(profile, {
    allowAncients: magic.allowAncients === true,
    preferAncients: magic.preferAncients === true,
    hotspotId: state?.pvp?.hotspotId,
  });
}

function buildConfiguredArchetype(definition) {
  if (!definition.equipment || !Array.isArray(definition.inventory)) {
    throw new Error("[pvp bot loadouts] incomplete archetype " + definition.id);
  }
  const autocastSpellId = definition.autocastSpell == null
    ? -1
    : spellId(definition.autocastSpell);
  return Object.freeze({
    id: definition.id,
    weight: Number(definition.weight),
    ...(definition.minimumProfileIds
      ? { minimumProfileIds: Object.freeze([...definition.minimumProfileIds]) }
      : {}),
    spellbook: MagicSpellbook[definition.spellbook] ?? MagicSpellbook.NORMAL,
    stats: Object.freeze([...definition.stats]),
    autocastSpellId,
    resolveMagicPackage: definition.magic
      ? (profile, state) => resolveConfiguredMagicPackage(definition, profile, state)
      : null,
    equipment: (magicPackage) => buildConfiguredEquipment(definition, magicPackage),
    inventory: (magicPackage) => buildConfiguredInventory(definition, magicPackage),
  });
}

const ARCHETYPES = Object.freeze(Object.fromEntries(
  BOT_LOADOUT_DEFINITIONS.archetypes.map((definition) => [
    definition.id,
    buildConfiguredArchetype(definition),
  ])
));

function getArchetypeChoices(loadoutId) {
  const loadout = getPvpLoadout(loadoutId);
  return (loadout?.archetypes ?? [])
    .map((archetypeId) => ARCHETYPES[archetypeId])
    .filter((entry) => entry != null);
}

function buildGeneratedPreset(player, state) {
  const loadoutId = state?.pvp?.loadoutId ?? "edge_main_melee";
  const profile = getPvpProfile(state?.pvp?.profileId);
  // Loadout and profile are drawn independently at spawn. If no archetype is
  // valid for the selected profile, use a cheap generated fallback instead of
  // bypassing the profile gate and handing low-tier bots expensive gear.
  const eligible = (entry) => {
    const stats = [...entry.stats];
    if ((profile?.confidenceTier ?? 2) <= 1) lowerTierHitpoints(stats);
    return profileAllowedForArchetype(entry, profile) && canFitHotspotCombatBand(stats, state);
  };
  const allChoices = getArchetypeChoices(loadoutId);
  const gatedChoices = allChoices.filter((entry) =>
    eligible(entry)
  );
  const hotspot = getWildernessHotspot(state?.pvp?.hotspotId);
  const fallbackChoices = hotspot
    ? [...new Set(hotspot.allowedLoadouts.filter(isLoadoutAvailable)
      .flatMap((id) => getArchetypeChoices(id)))].filter(eligible)
    : getArchetypeChoices("budget_pk");
  const choices = gatedChoices.length > 0 ? gatedChoices : fallbackChoices;
  const savedArchetypeId = state?.pvp?.generatedArchetypeId ?? null;
  // Prefer builds that can be tuned to exactly this bot's target level.
  const targetCombatLevel = resolveTargetCombatLevel(state);
  const tierStats = (entry) => {
    const stats = [...entry.stats];
    if ((profile?.confidenceTier ?? 2) <= 1) lowerTierHitpoints(stats);
    return stats;
  };
  const reachable = targetCombatLevel == null
    ? []
    : choices.filter((entry) => canReachCombatLevel(tierStats(entry), targetCombatLevel));
  const pickFrom = reachable.length > 0 ? reachable : choices;
  const archetype =
    pickFrom.find((entry) => entry.id === savedArchetypeId) ?? weightedPick(pickFrom);
  if (!archetype) {
    return null;
  }

  const stats = [...(archetype.stats ?? [99, 99, 99, 99, 99, 99, 99])];
  if ((profile?.confidenceTier ?? 2) <= 1) {
    lowerTierHitpoints(stats);
  }
  fitStatsToHotspotBand(stats, state, targetCombatLevel);
  const magicPackage =
    typeof archetype.resolveMagicPackage === "function"
      ? archetype.resolveMagicPackage(profile, state, player)
      : null;
  const resolvedSpellbook = magicPackage?.spellbook ?? archetype.spellbook ?? MagicSpellbook.NORMAL;
  const name = `PvP ${loadoutId}:${archetype.id}`;
  const generatedInventory = archetype.inventory(magicPackage, profile, state, player);
  const preset = new Presetable(
    name,
    generatedInventory,
    archetype.equipment(magicPackage, profile, state, player),
    stats,
    resolvedSpellbook,
    true,
    magicPackage?.autocastSpellId ?? archetype.autocastSpellId ?? -1
  );

  return {
    preset,
    archetypeId: archetype.id,
    profileId: profile?.id ?? "standard",
    loadoutId,
  };
}

/** True when a PvP bot has nothing on, or is wearing armour but no weapon. */
function needsLoadoutRestore(player) {
  const items = player?.getEquipment?.()?.getItems?.() ?? [];
  if (!items.some((item) => (item?.getId?.() ?? 0) > 0)) {
    return true;
  }
  return !((items[Equipment.WEAPON_SLOT]?.getId?.() ?? 0) > 0);
}

/** True when the bot wears nothing: a regear cannot disturb any fight. */
function hasNoEquipment(player) {
  const worn = player.getEquipment?.()?.getItems?.() ?? [];
  return !worn.some((item) => (item?.getId?.() ?? -1) > 0);
}

let loadoutApi;

function initPvpLoadoutPolicy(api) {
  loadoutApi = api;
}

function applyGeneratedPvpLoadout(player, state, options = {}) {
  const api = options.api ?? loadoutApi;
  if (!player || player.isPlayerBot?.() !== true) {
    return false;
  }
  // Server custom (kofi, 2026-11-09): "player-bots:fixed-loadout" bots (the Deadman Tournament's)
  // fight with what they have; nothing is generated for them, even when they're stripped.
  if (player.getAttribute?.("player-bots:fixed-loadout") === true) {
    if (state?.pvp) state.pvp.loadoutPending = false;
    return false;
  }
  // Server custom (kofi, 2026-11-12): a bot whose spot has a bank restocks there and nowhere else
  // (PvpBankTrip); only its first gear on spawning (`initial`) and the bank's (`atBank`) go on here.
  if (options.atBank !== true && options.initial !== true &&
      require("../../brain/pvp/PvpBankTrip.PlayerBots").usesBankTrips(player, state)) {
    if (state?.pvp && needsLoadoutRestore(player)) state.pvp.loadoutPending = true;
    return false;
  }
  const combat = player.getCombat?.();
  // A bot wearing nothing gears up even mid-fight: it has nothing to swap and would
  // otherwise stay naked forever in a hotspot that never lets it out of combat.
  if (
    !hasNoEquipment(player) &&
    (combat?.getTarget?.() || combat?.getAttacker?.() || player.getCombatFollowing?.())
  ) {
    if (state?.pvp) state.pvp.loadoutPending = true;
    return false;
  }
  let generated;
  try {
    api?.emitCustomEvent?.("player-bots:prepare-preset", { player, state });
    generated = buildGeneratedPreset(player, state);
    if (generated?.preset) {
      const { preset } = generated;
      api?.emitCustomEvent?.("player-bots:pvp-loadout", { player, state, preset });
      // Charge weapons through their own plugins so a freshly issued kit can use them.
      for (const item of [...preset.getEquipment(), ...preset.getInventory()]) {
        if (item?.getDefinition().getEquipmentType().getSlot() === Equipment.WEAPON_SLOT) {
          api?.emitCustomEvent?.("item:fill-charges", { player, item, handled: false });
        }
      }
    }
  } catch (error) {
    if (state?.pvp) state.pvp.loadoutPending = true;
    api?.log?.("bot_pvp_loadout_generation_failed", {
      username: player.getUsername?.(),
      error: String(error),
    });
    return false;
  }
  if (!generated?.preset) {
    if (state?.pvp) state.pvp.loadoutPending = true;
    api?.log?.("bot_pvp_loadout_failed", {
      username: player.getUsername?.(),
      loadoutId: state?.pvp?.loadoutId ?? "edge_main_melee",
    });
    return false;
  }
  player.setAttribute?.(CURRENT_PRESET_ATTRIBUTE, generated.preset);
  let applied = false;
  try {
    applied = applyPreset(player, generated.preset);
  } catch (error) {
    api?.log?.("bot_pvp_loadout_apply_error", {
      username: player.getUsername?.(),
      loadoutId: generated.loadoutId,
      archetypeId: generated.archetypeId,
      error: String(error),
    });
  }
  if (!applied) {
    if (state?.pvp) state.pvp.loadoutPending = true;
    api?.log?.("bot_pvp_loadout_apply_failed", {
      username: player.getUsername?.(),
      loadoutId: generated.loadoutId,
      archetypeId: generated.archetypeId,
    });
    return false;
  }
  const inventoryItems = player.getInventory().getItems();
  if (player.getInventory().getFreeSlots() === 0 &&
      player.getEquipment().isSlotOccupied(Equipment.SHIELD_SLOT) &&
      // Wielding into empty hands vacates the two-hander's own slot for the shield to fill,
      // so only a worn weapon being displaced costs a free slot here.
      player.getEquipment().isSlotOccupied(Equipment.WEAPON_SLOT) &&
      inventoryItems.some((item) => item?.getDefinition().isDoubleHanded())) {
    // Virtual eating never frees a slot to stow the shield during a two-handed switch.
    const foodSlot = inventoryItems.findIndex((item) => isFoodItem(item?.getId()));
    if (foodSlot >= 0) player.getInventory().deleteAtSlot(foodSlot, 1);
  }
  if (state?.pvp) {
    const pkBuild = state.mode === "pvp";
    state.pvp.loadoutPending = false;
    setPvpAttackStyleBuild(player, pkBuild ? generated.preset.getStats() : null);
    if (!pkBuild && usesPvpStyles(player)) useRapidAttackStyle(player); // CUSTOM(population): our bots' only
    state.pvp.generatedArchetypeId = generated.archetypeId;
    state.pvp.generatedPrimaryWeaponId = getWeaponId(player) > 0 ? getWeaponId(player) : null;
    state.pvp.generatedPrimaryAmmoId = getAmmoId(player) > 0 ? getAmmoId(player) : null;
    state.pvp.generatedSpecWeaponId =
      inventoryItems.find((entry) => {
        const itemId = entry?.getId?.() ?? -1;
        return itemId !== state.pvp.generatedPrimaryWeaponId && resolveConfiguredSpecWeaponId(itemId) > 0 &&
          canUseKitSpecial(player, itemId);
      })?.getId?.() ?? null;
    const specAmmoIds = getSpecAmmoIds(state.pvp.generatedSpecWeaponId);
    state.pvp.generatedSpecAmmoId = specAmmoIds
      ? inventoryItems.find((entry) => specAmmoIds.has(entry?.getId?.() ?? -1))?.getId?.() ?? null
      : null;
    state.pvp.nextVengeanceAttemptAt = 0;
  }
  api?.log?.("bot_pvp_loadout_applied", {
    username: player.getUsername?.(),
    loadoutId: generated.loadoutId,
    profileId: generated.profileId,
    archetypeId: generated.archetypeId,
  });
  api?.emitCustomEvent?.("player-bots:preset-applied", { player, state, ...generated });
  return true;
}

module.exports = {
  initPvpLoadoutPolicy,
  applyGeneratedPvpLoadout,
  needsLoadoutRestore,
  __testing: { applyCosmeticSwaps, buildGeneratedPreset, matchesHotspotCombatBand },
};
