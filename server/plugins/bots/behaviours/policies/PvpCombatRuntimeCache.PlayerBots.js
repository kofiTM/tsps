"use strict";

const { CombatType } = require("../../../../src/main/typescript/elvarg/game/content/combat/CombatType");
const { Equipment } = require("../../../../src/main/typescript/elvarg/game/model/container/impl/Equipment");
const { WeaponInterfaces } = require("../../../../src/main/typescript/elvarg/game/content/combat/WeaponInterfaces");
const { ItemIdentifiers } = require("../../../../src/main/typescript/elvarg/util/ItemIdentifiers");

const { MagicSpellbook } = require("../../../../src/main/typescript/elvarg/game/model/MagicSpellbook");
const { Skill } = require("../../../../src/main/typescript/elvarg/game/model/Skill");
const { EquipmentRequirements } = require("../../../../src/main/typescript/elvarg/game/model/equipment/EquipmentRequirements");
const { PVP_LOADOUT_DEFINITIONS } = require("../pvp/PvpLoadoutRegistry.PlayerBots");

const CURRENT_PRESET_ATTRIBUTE = "pvp:current-preset";

// Runes in the pack or a rune pouch (the core's own check, Spell.canCast): an inventory-only check
// leaves a pouch mage with no spell, so it drops magic and swings its staff.
function hasSpellRunes(player, spell) {
  const { Spell } = require("../../../../src/main/typescript/elvarg/game/content/combat/magic/Spell");
  const { PluginManager } = require("../../../../src/main/typescript/elvarg/plugins/PluginManager");
  const short = Spell.inventoryShortfall(player, spell.itemsToConsume(player) ?? []);
  return short.length === 0 || PluginManager.checkSpellRuneSource(player, short) === true;
}

// Resolve from the loadout, not autocast: Wilderness weapon switches clear autocast.
function resolveOffensiveSpell(player) {
  const { CombatSpells } = require("../../../../src/main/typescript/elvarg/game/content/combat/magic/CombatSpells");
  const presetSpell = CombatSpells.getCombatSpell(player.getAttribute?.(CURRENT_PRESET_ATTRIBUTE)?.getAutocastSpellId?.() ?? -1);
  const spells = presetSpell ? [presetSpell] : player.getSpellbook() === MagicSpellbook.ANCIENT
    ? [CombatSpells.ICE_BARRAGE, CombatSpells.ICE_BLITZ, CombatSpells.ICE_BURST, CombatSpells.ICE_RUSH]
    : [];
  return spells.find((spell) => spell.getSpellbook() === player.getSpellbook() &&
    spell.levelRequired() <= player.getSkillManager().getCurrentLevel(Skill.MAGIC) &&
    hasSpellRunes(player, spell) &&
    player.getEquipment().containsAllItem(spell.equipmentRequired(player) ?? [])) ?? null;
}

function equipStyleGear(player, combatType) {
  const { EquipPacketListener } = require("../../../../src/main/typescript/elvarg/net/packet/impl/EquipPacketListener");
  const { Inventory } = require("../../../../src/main/typescript/elvarg/game/model/container/impl/Inventory");
  const equipment = player.getEquipment();
  const twoHanded = equipment.get(Equipment.WEAPON_SLOT).getDefinition().isDoubleHanded();
  // ponytail: individual bonuses approximate switch sets; explicit sets are needed
  // if future loadouts carry competing armour with full-set effects.
  const score = (item) => {
    const b = item.getDefinition().getBonuses() ?? [];
    const attack = combatType === CombatType.MAGIC ? (b[3] ?? 0) :
      combatType === CombatType.RANGED ? (b[4] ?? 0) : Math.max(...b.slice(0, 3), 0);
    const strength = b[combatType === CombatType.MAGIC ? 12 : combatType === CombatType.RANGED ? 11 : 10] ?? 0;
    return attack + strength * 2 + b.slice(5, 10).reduce((sum, value) => sum + value, 0) * 0.01;
  };
  const bestBySlot = new Map();
  for (const item of [...equipment.getItems(), ...player.getInventory().getItems()]) {
    if (!item || item.getId() <= 0) continue;
    const definition = item.getDefinition();
    const slot = definition.getEquipmentType().getSlot();
    if (slot < 0 || slot === Equipment.WEAPON_SLOT || slot === Equipment.AMMUNITION_SLOT ||
        (slot === Equipment.SHIELD_SLOT && twoHanded)) continue;
    // Only consider gear the player could actually put on; the equip itself goes
    // through the same gate in EquipPacketListener.
    if (EquipmentRequirements.getUnmet(player, definition) != null) continue;
    const best = bestBySlot.get(slot);
    if (!best || score(item) > score(best)) bestBySlot.set(slot, item);
  }
  let changed = false;
  for (const [slot, item] of bestBySlot) {
    const id = item.getId();
    if (equipment.get(slot).getId() === id) continue;
    // Every equip can move inventory entries; resolve the live slot each time.
    const inventorySlot = resolveInventorySlotByItemId(player, id);
    if (inventorySlot >= 0) {
      EquipPacketListener.equip(player, id, inventorySlot, Inventory.INTERFACE_ID);
      changed ||= equipment.get(slot).getId() === id;
    }
  }
  return changed;
}

const STAFF_INTERFACES = new Set([
  WeaponInterfaces.STAFF,
  WeaponInterfaces.ANCIENT_STAFF,
]);
const RANGED_INTERFACES = new Set([
  WeaponInterfaces.SHORTBOW,
  WeaponInterfaces.LONGBOW,
  WeaponInterfaces.DARK_BOW,
  WeaponInterfaces.CROSSBOW,
  WeaponInterfaces.KARILS_CROSSBOW,
  WeaponInterfaces.KNIFE,
  WeaponInterfaces.OBBY_RINGS,
  WeaponInterfaces.THROWNAXE,
  WeaponInterfaces.DART,
  WeaponInterfaces.JAVELIN,
  WeaponInterfaces.BLOWPIPE,
]);
const BOW_INTERFACES = new Set([
  WeaponInterfaces.SHORTBOW,
  WeaponInterfaces.LONGBOW,
  WeaponInterfaces.DARK_BOW,
]);
const CROSSBOW_INTERFACES = new Set([
  WeaponInterfaces.CROSSBOW,
  WeaponInterfaces.KARILS_CROSSBOW,
]);
function resolveConfiguredItemIds(keys, label) {
  if (!Array.isArray(keys)) throw new Error("[pvp bot loadouts] " + label + " must be an array");
  return keys.map((key) => {
    const id = ItemIdentifiers[key];
    if (!Number.isInteger(id)) throw new Error("[pvp bot loadouts] " + label + " has unknown ItemIdentifiers key " + key);
    return id;
  });
}

const combatDefinitions = PVP_LOADOUT_DEFINITIONS.combat ?? {};
const ARROW_IDS = new Set(resolveConfiguredItemIds(combatDefinitions.arrows, "combat.arrows"));
const BOLT_IDS = new Set(resolveConfiguredItemIds(combatDefinitions.bolts, "combat.bolts"));
const SPEC_WEAPON_IDS = new Set(resolveConfiguredItemIds(combatDefinitions.specWeapons, "combat.specWeapons"));
const SUPPORTED_SPEC_WEAPONS = Object.freeze([...SPEC_WEAPON_IDS]);
const RANGED_ONLY_SPEC_WEAPON_IDS = new Set(resolveConfiguredItemIds(
  combatDefinitions.rangedOnlySpecWeapons ?? [], "combat.rangedOnlySpecWeapons"
));
const RANGED_SPEC_COMPANIONS = new Set(resolveConfiguredItemIds(
  combatDefinitions.rangedSpecCompanions ?? [], "combat.rangedSpecCompanions"
));
const UTILITY_WEAPONS = new Set(resolveConfiguredItemIds(
  combatDefinitions.utilityWeapons ?? [], "combat.utilityWeapons"
));
const PLAIN_KO_WEAPON_IDS = new Set(resolveConfiguredItemIds(combatDefinitions.koWeapons, "combat.koWeapons"));
const SPEC_AMMO_BY_WEAPON = new Map(Object.entries(combatDefinitions.specAmmo).map(([weapon, ammo]) => [
  resolveConfiguredItemIds([weapon], "combat.specAmmo")[0],
  new Set(resolveConfiguredItemIds(ammo, "combat.specAmmo." + weapon)),
]));
const COMBAT_ITEM_IDS = Object.freeze(Object.fromEntries(
  Object.entries(combatDefinitions.specialCases ?? {}).map(([name, key]) => [
    name,
    resolveConfiguredItemIds([key], "combat.specialCases." + name)[0],
  ])
));
const START_COMBAT_POTION_NAMES = new Set(combatDefinitions.startCombatPotions ?? []);
// The PK roster treats non-pures with 60+ Defence as mains or hybrids.
const MAIN_BUILD_DEFENCE = 60;

let CombatSpecial;
let WeaponInterfaceManager;
let FightStyle;
let Autocasting;
const pvpBuilds = new WeakMap();

function initPvpCombatRuntimeCacheCoreAccess(api) {
  ({ CombatSpecial, WeaponInterfaceManager, FightStyle, Autocasting } = api.core);
  api.onCustomEvent?.("equipment:changed", applyPvpStyleOnEquip); // CUSTOM(population): our bots' attack styles
  api.onCustomEvent?.("combat:attack-started", applyPvpStyleOnAttack); // CUSTOM(population)
}

// Poisoned, ornamented and upgraded variants share their registered special family.
function resolveConfiguredSpecWeaponId(weaponId) {
  if (SPEC_WEAPON_IDS.has(weaponId)) return weaponId;
  const special = CombatSpecial?.getForWeaponId(weaponId);
  return special?.getIdentifiers().find((id) => SPEC_WEAPON_IDS.has(id)) ?? -1;
}

function canUseKitSpecial(player, weaponId, special = CombatSpecial?.getForWeaponId(weaponId)) {
  const rangedOnly = RANGED_ONLY_SPEC_WEAPON_IDS.has(weaponId) ||
    special?.getIdentifiers?.().some((id) => RANGED_ONLY_SPEC_WEAPON_IDS.has(id));
  if (!rangedOnly) return true;

  const isOffStyleWeapon = (item) => {
    const definition = item?.getDefinition?.();
    return !RANGED_SPEC_COMPANIONS.has(item?.getId?.()) &&
      definition?.getEquipmentType?.()?.getSlot() === Equipment.WEAPON_SLOT &&
      !isRangedInterface(definition.getWeaponInterface());
  };
  const equipped = player.getEquipment?.()?.get?.(Equipment.WEAPON_SLOT);
  const carried = player.getInventory?.()?.getItems?.() ?? [];
  if (isOffStyleWeapon(equipped) || carried.some(isOffStyleWeapon)) return false;
  return player.getSpellbook?.() !== MagicSpellbook.ANCIENT || !resolveOffensiveSpell(player);
}

function getSpecAmmoIds(weaponId) {
  return SPEC_AMMO_BY_WEAPON.get(resolveConfiguredSpecWeaponId(weaponId));
}

function isFinisherSwitch(weaponId, primaryWeaponId, player) {
  if (!(primaryWeaponId > 0 && weaponId > 0) || weaponId === primaryWeaponId) return false;
  if (PLAIN_KO_WEAPON_IDS.has(weaponId)) return true;
  // A ranged-only special can still be an ordinary ranged switch in a mixed kit.
  return resolveConfiguredSpecWeaponId(weaponId) > 0 && (!player || canUseKitSpecial(player, weaponId));
}

// CUSTOM(population): attack styles, through applyPvpStyleOnAttack below. Upstream's bots never change a weapon's
// style; here every bot takes a build's styles (usesPvpStyles), but in a bench's server (keepUpstreamStyles).
function useRapidAttackStyle(player) {
  if (player.getFightType?.()?.isRapid?.() === true) return;
  const rapid = player.getWeapon?.()?.getFightType?.()?.find((type) => type.isRapid());
  if (rapid) WeaponInterfaceManager?.changeCombatStyle(player, rapid.getChildId());
}

function selectMeleeFightType(weapon, stats, current) {
  if (!FightStyle) return null;
  const [attack, defence, strength] = stats ?? [99, 99, 99];
  const { AGGRESSIVE, DEFENSIVE, ACCURATE, CONTROLLED } = FightStyle;
  const trainsDefence = attack === 1 && strength === 1 && defence > 1;
  const types = weapon?.getFightType?.() ?? [];
  const preferred = trainsDefence ? DEFENSIVE : AGGRESSIVE;
  if (current?.getStyle() === preferred && types.includes(current)) return current;
  const type = types.find((type) => type.getStyle() === preferred);
  if (type || trainsDefence) return type ?? null;

  // Mains can use shared XP. Other builds can use Attack-only if they aren't 1-Defence pures.
  const main = defence >= MAIN_BUILD_DEFENCE;
  if (main) {
    const shared = types.find((type) => type.getStyle() === CONTROLLED);
    if (shared) return shared;
  }
  if (defence > 1 || attack === 99) {
    const accurate = types.find((type) => type.getStyle() === ACCURATE);
    if (accurate) return accurate;
  }
  return null;
}

function useMeleeAttackStyle(player) {
  const current = player.getFightType?.();
  const type = selectMeleeFightType(player.getWeapon?.(), pvpBuilds.get(player), current);
  if (type && type !== current) WeaponInterfaceManager?.changeCombatStyle(player, type.getChildId());
}

function usePvpBuildStyle(player, combatType) {
  if (!FightStyle) return;
  if (combatType === CombatType.RANGED) useRapidAttackStyle(player);
  else if (combatType === CombatType.MELEE) useMeleeAttackStyle(player);
  else if (combatType === CombatType.MAGIC && player.getFightType()?.getStyle() === FightStyle.DEFENSIVE) {
    const types = player.getWeapon().getFightType();
    const offensive = types.find((type) => type.getStyle() === FightStyle.AGGRESSIVE)
      ?? types.find((type) => type.getStyle() !== FightStyle.DEFENSIVE);
    if (!offensive) return;
    const autocast = player.getCombat()?.getAutocastSpell();
    if (WeaponInterfaceManager.changeCombatStyle(player, offensive.getChildId()) && autocast) {
      Autocasting.setAutocast(player, autocast);
    }
  }
}

function setPvpAttackStyleBuild(player, stats) {
  if (!stats) {
    pvpBuilds.delete(player);
    return;
  }
  pvpBuilds.set(player, stats);
  applyPvpStyleOnEquip({ player });
}

// CUSTOM(population): the attack styles a build fights in: Rapid on a bow, and on a melee weapon the style its
// levels allow. In our worlds every bot fights in them, tsps's own too (Luka 11-23: "Rapid should always be
// preferred in combat no matter personality"). A bench's server keeps tsps's bots as upstream's, the weapon's style,
// for its reference (keepUpstreamStyles, from the PK and LMS benches before any bot spawns): there only the bots
// our code opts in (usePvpStyles: the PKers' tactics, Naton's model) take ours. From 11-19 to 11-23 the benches
// gave their reference ours too: tsps's bows shot as fast as ours, and the PK bench's K/D fell from 5 to 1.8.
const ourStyles = new WeakSet();
let stylesForAll = true;

/** A bench's server: tsps's own bots keep the style their weapon is in, as upstream's; `on` false: every bot
 *  takes a build's styles again. */
function keepUpstreamStyles(on = true) {
  stylesForAll = !on;
}

function usePvpStyles(player) {
  if (ourStyles.has(player)) return;
  ourStyles.add(player);
  applyPvpStyleOnEquip({ player });
}

function usesPvpStyles(player) {
  return stylesForAll || ourStyles.has(player);
}

function applyPvpStyleOnEquip({ player, slot }) {
  if ((slot == null || slot === Equipment.WEAPON_SLOT) && pvpBuilds.has(player) && usesPvpStyles(player)) { // CUSTOM(population)
    const weapon = player.getWeapon();
    usePvpBuildStyle(player, resolveCurrentCombatType(player, weapon, getWeaponId(player)) ?? CombatType.MELEE);
  }
}

// This also covers an immediate special and any weapon change that bypassed the equip packet.
function applyPvpStyleOnAttack({ attacker, method }) {
  if (pvpBuilds.has(attacker) && usesPvpStyles(attacker)) usePvpBuildStyle(attacker, method.type()); // CUSTOM(population)
}

function getWeaponId(player) {
  return player?.getEquipment?.()?.get?.(Equipment.WEAPON_SLOT)?.getId?.() ?? -1;
}

function getAmmoId(player) {
  return player?.getEquipment?.()?.get?.(Equipment.AMMUNITION_SLOT)?.getId?.() ?? -1;
}

function resolveInventorySlotByItemId(player, itemId, snapshot = null, preferredSlot = -1) {
  if (!player || !Number.isInteger(itemId) || itemId <= 0) {
    return -1;
  }
  const inventoryItems = player?.getInventory?.()?.getItems?.() ?? [];
  const validatedPreferredSlot = Number.isInteger(preferredSlot) ? preferredSlot : -1;
  if (validatedPreferredSlot >= 0) {
    const item = inventoryItems[validatedPreferredSlot];
    if (item?.getId?.() === itemId) {
      return validatedPreferredSlot;
    }
  }
  const snapshotSlot = snapshot?.slotByItemId?.get?.(itemId);
  if (Number.isInteger(snapshotSlot) && snapshotSlot >= 0) {
    const item = inventoryItems[snapshotSlot];
    if (item?.getId?.() === itemId) {
      return snapshotSlot;
    }
  }
  return player?.getInventory?.()?.getSlotForItemId?.(itemId) ?? -1;
}

function isStaffInterface(weaponInterface) {
  return STAFF_INTERFACES.has(weaponInterface);
}

function isRangedInterface(weaponInterface) {
  return RANGED_INTERFACES.has(weaponInterface);
}

function classifyWeaponInterface(weaponInterface) {
  if (!weaponInterface) {
    return null;
  }
  if (isStaffInterface(weaponInterface)) {
    return CombatType.MAGIC;
  }
  if (isRangedInterface(weaponInterface)) {
    return CombatType.RANGED;
  }
  if (weaponInterface === WeaponInterfaces.UNARMED) {
    return null;
  }
  return CombatType.MELEE;
}

function resolveCurrentCombatType(player, weaponInterface, currentWeaponId) {
  const combat = player?.getCombat?.();
  if (
    combat?.getCastSpell?.() != null ||
    (combat?.getAutocastSpell?.() != null &&
      (isStaffInterface(weaponInterface) || player?.getEquipment?.()?.hasStaffEquipped?.() === true))
  ) {
    return CombatType.MAGIC;
  }
  if (player?.isSpecialActivated?.() === true && resolveConfiguredSpecWeaponId(currentWeaponId) > 0) {
    const specialCombatMethod = player?.getCombatSpecial?.()?.getCombatMethod?.();
    const specialType = specialCombatMethod?.type?.();
    if (Number.isInteger(specialType)) {
      return specialType;
    }
  }
  return classifyWeaponInterface(weaponInterface);
}

function cloneAmmoCandidate(ammo) {
  if (!ammo) {
    return null;
  }
  return {
    ammoId: ammo.ammoId,
    slot: ammo.slot,
  };
}

function buildCombatSnapshot(player, state, nowMs) {
  const pvp = state?.pvp;
  const inventoryItems = player?.getInventory?.()?.getItems?.() ?? [];
  const currentWeaponInterface = player?.getWeapon?.() ?? null;
  const currentWeaponId = getWeaponId(player);
  const currentAmmoId = getAmmoId(player);
  const currentCombatType = resolveCurrentCombatType(
    player,
    currentWeaponInterface,
    currentWeaponId
  );
  const generatedPrimaryWeaponId = Number(pvp?.generatedPrimaryWeaponId ?? -1);
  const generatedSpecWeaponId = Number(pvp?.generatedSpecWeaponId ?? -1);
  const slotByItemId = new Map();
  const styleCandidatesByType = new Map();
  const rangedCandidates = new Map();
  let meleeKoCandidate = null;
  const considerStyle = (candidate) => {
    const { weaponId, combatType, slot } = candidate;
    if (weaponId !== generatedPrimaryWeaponId && UTILITY_WEAPONS.has(weaponId)) return;
    if (isFinisherSwitch(weaponId, generatedPrimaryWeaponId, player)) {
      if (combatType === CombatType.MELEE && PLAIN_KO_WEAPON_IDS.has(weaponId)) meleeKoCandidate ??= candidate;
      return;
    }
    if (combatType === CombatType.RANGED) rangedCandidates.set(weaponId, candidate);
    const existing = styleCandidatesByType.get(combatType);
    if (!existing || weaponId === generatedPrimaryWeaponId || (slot < 0 && existing.weaponId !== generatedPrimaryWeaponId)) {
      styleCandidatesByType.set(combatType, candidate);
    }
  };
  let firstArrow = null;
  let firstBolt = null;
  let preferredSpecCandidate = null;
  let fallbackSpecCandidate = null;

  firstArrow = ARROW_IDS.has(currentAmmoId) ? { ammoId: currentAmmoId, slot: -1 } : null;
  firstBolt = BOLT_IDS.has(currentAmmoId) ? { ammoId: currentAmmoId, slot: -1 } : null;
  for (let slot = 0; slot < inventoryItems.length; slot++) {
    const id = inventoryItems[slot]?.getId?.();
    if (!firstArrow && ARROW_IDS.has(id)) firstArrow = { ammoId: id, slot };
    if (!firstBolt && BOLT_IDS.has(id)) firstBolt = { ammoId: id, slot };
  }

  for (let slot = 0; slot < inventoryItems.length; slot++) {
    const item = inventoryItems[slot];
    const itemId = item?.getId?.() ?? -1;
    if (itemId <= 0) {
      continue;
    }

    if (!slotByItemId.has(itemId)) {
      slotByItemId.set(itemId, slot);
    }

    const weaponInterface = item?.getDefinition?.()?.getWeaponInterface?.();
    const combatType = classifyWeaponInterface(weaponInterface);
    if (combatType == null) continue;

    if (!preferredSpecCandidate && itemId === generatedSpecWeaponId) {
      preferredSpecCandidate = { weaponId: itemId, slot };
    } else if (!fallbackSpecCandidate && itemId !== generatedPrimaryWeaponId && resolveConfiguredSpecWeaponId(itemId) > 0) {
      fallbackSpecCandidate = { weaponId: itemId, slot };
    }

    let ammo = null;
    if (BOW_INTERFACES.has(weaponInterface)) {
      ammo =
        currentAmmoId > 0 && ARROW_IDS.has(currentAmmoId)
          ? { ammoId: currentAmmoId, slot: -1 }
          : cloneAmmoCandidate(firstArrow);
    } else if (CROSSBOW_INTERFACES.has(weaponInterface)) {
      ammo =
        currentAmmoId > 0 && BOLT_IDS.has(currentAmmoId)
          ? { ammoId: currentAmmoId, slot: -1 }
          : cloneAmmoCandidate(firstBolt);
    }

    considerStyle({ combatType, weaponId: itemId, slot, weaponInterface, ammo, current: false });
  }

  const currentWeaponType = classifyWeaponInterface(currentWeaponInterface);
  if (currentWeaponId > 0 && currentWeaponType != null) {
    let currentAmmo = null;
    if (BOW_INTERFACES.has(currentWeaponInterface)) {
      currentAmmo =
        currentAmmoId > 0 && ARROW_IDS.has(currentAmmoId)
          ? { ammoId: currentAmmoId, slot: -1 }
          : cloneAmmoCandidate(firstArrow);
    } else if (CROSSBOW_INTERFACES.has(currentWeaponInterface)) {
      currentAmmo =
        currentAmmoId > 0 && BOLT_IDS.has(currentAmmoId)
          ? { ammoId: currentAmmoId, slot: -1 }
          : cloneAmmoCandidate(firstBolt);
    }
    considerStyle({
      combatType: currentWeaponType,
      weaponId: currentWeaponId,
      slot: -1,
      weaponInterface: currentWeaponInterface,
      ammo: currentAmmo,
      current: currentWeaponType === currentCombatType,
    });
  }

  // Ancients can be manually cast without a staff (notably the NH pure preset).
  if (!styleCandidatesByType.has(CombatType.MAGIC) && player.getSpellbook() === MagicSpellbook.ANCIENT) {
    const castingWeapon = isFinisherSwitch(currentWeaponId, generatedPrimaryWeaponId, player)
      ? [...styleCandidatesByType.values()].find((candidate) => candidate.weaponId === generatedPrimaryWeaponId)
      : { weaponId: currentWeaponId, slot: -1, weaponInterface: currentWeaponInterface };
    if (castingWeapon) styleCandidatesByType.set(CombatType.MAGIC, {
      ...castingWeapon, combatType: CombatType.MAGIC, ammo: null, current: false,
    });
  }

  return {
    nowMs,
    currentWeaponId,
    currentAmmoId,
    currentWeaponInterface,
    currentCombatType,
    slotByItemId,
    styleCandidatesByType,
    rangedCandidates,
    meleeKoCandidate,
    preferredSpecCandidate,
    fallbackSpecCandidate,
  };
}

function getPvpCombatSnapshot(player, state, nowMs) {
  const pvp = state?.pvp;
  if (!player || !pvp) {
    return null;
  }
  const cached = pvp.runtimeCombatSnapshot ?? null;
  const currentWeaponId = getWeaponId(player);
  const currentAmmoId = getAmmoId(player);
  const currentWeaponInterface = player?.getWeapon?.() ?? null;
  const combat = player?.getCombat?.();
  const castSpellId = combat?.getCastSpell?.()?.spellId?.() ?? null;
  const autocastSpellId = combat?.getAutocastSpell?.()?.spellId?.() ?? null;
  const specialActive = player?.isSpecialActivated?.() === true;
  if (
    cached &&
    cached.currentWeaponId === currentWeaponId &&
    cached.currentAmmoId === currentAmmoId &&
    cached.currentWeaponInterface === currentWeaponInterface &&
    cached.castSpellId === castSpellId &&
    cached.autocastSpellId === autocastSpellId &&
    cached.specialActive === specialActive &&
    cached.generatedPrimaryWeaponId === Number(pvp?.generatedPrimaryWeaponId ?? -1) &&
    cached.generatedPrimaryAmmoId === Number(pvp?.generatedPrimaryAmmoId ?? -1) &&
    cached.generatedSpecWeaponId === Number(pvp?.generatedSpecWeaponId ?? -1) &&
    cached.generatedSpecAmmoId === Number(pvp?.generatedSpecAmmoId ?? -1)
  ) {
    cached.nowMs = nowMs;
    return cached.snapshot;
  }
  const snapshot = buildCombatSnapshot(player, state, nowMs);
  pvp.runtimeCombatSnapshot = {
    nowMs,
    currentWeaponId,
    currentAmmoId,
    currentWeaponInterface,
    castSpellId,
    autocastSpellId,
    specialActive,
    generatedPrimaryWeaponId: Number(pvp?.generatedPrimaryWeaponId ?? -1),
    generatedPrimaryAmmoId: Number(pvp?.generatedPrimaryAmmoId ?? -1),
    generatedSpecWeaponId: Number(pvp?.generatedSpecWeaponId ?? -1),
    generatedSpecAmmoId: Number(pvp?.generatedSpecAmmoId ?? -1),
    snapshot,
  };
  return snapshot;
}

function invalidatePvpCombatSnapshot(state) {
  if (state?.pvp) {
    state.pvp.runtimeCombatSnapshot = null;
  }
}

module.exports = {
  equipStyleGear,
  resolveOffensiveSpell,
  ARROW_IDS,
  BOLT_IDS,
  COMBAT_ITEM_IDS,
  BOW_INTERFACES,
  CROSSBOW_INTERFACES,
  SPEC_WEAPON_IDS,
  SUPPORTED_SPEC_WEAPONS,
  PLAIN_KO_WEAPON_IDS,
  canUseKitSpecial,
  setPvpAttackStyleBuild,
  useMeleeAttackStyle,
  useRapidAttackStyle,
  usePvpStyles, // CUSTOM(population)
  usesPvpStyles, // CUSTOM(population)
  keepUpstreamStyles, // CUSTOM(population)
  getSpecAmmoIds,
  initPvpCombatRuntimeCacheCoreAccess,
  isFinisherSwitch,
  resolveConfiguredSpecWeaponId,
  START_COMBAT_POTION_NAMES,
  classifyWeaponInterface,
  getAmmoId,
  getPvpCombatSnapshot,
  getWeaponId,
  invalidatePvpCombatSnapshot,
  resolveInventorySlotByItemId,
  isRangedInterface,
  isStaffInterface,
  resolveCurrentCombatType,
};
