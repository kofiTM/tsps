"use strict";

const { equipStyleGear } = require("./PvpCombatRuntimeCache.PlayerBots");
const { restorePrimaryWeapon } = require("./PvpSpecWeaponPolicy.PlayerBots");

const { CombatSpecial } = require("../../../../src/main/typescript/elvarg/game/content/combat/CombatSpecial");
const { CombatType } = require("../../../../src/main/typescript/elvarg/game/content/combat/CombatType");
const { TimerKey } = require("../../../../src/main/typescript/elvarg/util/timers/TimerKey");
const { DamageFormulas } = require("../../../../src/main/typescript/elvarg/game/content/combat/formula/DamageFormulas");
const { ItemDefinition } = require("../../../../src/main/typescript/elvarg/game/definition/ItemDefinition");
const { PrayerHandler } = require("../../../../src/main/typescript/elvarg/game/content/PrayerHandler");
const { Equipment } = require("../../../../src/main/typescript/elvarg/game/model/container/impl/Equipment");
const { Skill } = require("../../../../src/main/typescript/elvarg/game/model/Skill");
const { EquipPacketListener } = require("../../../../src/main/typescript/elvarg/net/packet/impl/EquipPacketListener");
const { getPvpProfile } = require("../pvp/PvpAssignment.PlayerBots");
const { randomInRange } = require("../navigation/Navigation.PlayerBots");
const {
  canUseKitSpecial,
  getAmmoId,
  getPvpCombatSnapshot,
  getWeaponId,
  invalidatePvpCombatSnapshot,
  resolveInventorySlotByItemId,
  getSpecAmmoIds,
  isFinisherSwitch,
  resolveConfiguredSpecWeaponId,
  useRapidAttackStyle,
  usesPvpStyles, // CUSTOM(population)
  COMBAT_ITEM_IDS,
} = require("./PvpCombatRuntimeCache.PlayerBots");

const POST_SPEC_SWITCHBACK_DELAY_MIN_MS = 700;
const POST_SPEC_SWITCHBACK_DELAY_MAX_MS = 1300;
const ONE_TICK_ATTACK_WINDOW_TICKS = 2;
const ONE_TICK_FAST_CHECK_COOLDOWN_MS = 450;
const SWITCHBACK_RETRY_COOLDOWN_MS = 450;
const PRESSURE_SPEC_TARGET_HP_RATIO = 0.6;
// A bot that pulls its KO weapon out keeps it only while a KO looks possible; after
// this long without the fight ending it stows the weapon and goes back to the main
// DPS weapon (issue #441).
// Server custom (kofi, 2026-11-09): spec weapons only come out to spec, then straight back.
const SPEC_WEAPON_HOLD_MIN_MS = 1800;
const SPEC_WEAPON_HOLD_MAX_MS = 2600;

function markSpecUsed(pvp, nowMs) {
  pvp.lastSpecAt = nowMs;
  pvp.specSwitchbackAt =
    nowMs + randomInRange(POST_SPEC_SWITCHBACK_DELAY_MIN_MS, POST_SPEC_SWITCHBACK_DELAY_MAX_MS);
  pvp.nextSwitchbackCheckAt = pvp.specSwitchbackAt;
}

/**
 * Tracks how long the bot has been holding a non-primary spec weapon and returns true
 * once it should give up and stow it. Call every combat tick before switching back.
 */
function trackSpecWeaponHold(pvp, player, nowMs) {
  const currentWeaponId = getWeaponId(player);
  const primaryWeaponId = Number(pvp?.generatedPrimaryWeaponId ?? -1);
  if (!isFinisherSwitch(currentWeaponId, primaryWeaponId, player)) {
    pvp.heldSpecWeaponId = 0;
    pvp.specWeaponStowAt = 0;
    return false;
  }
  if (pvp.heldSpecWeaponId !== currentWeaponId) {
    pvp.heldSpecWeaponId = currentWeaponId;
    pvp.specWeaponStowAt = nowMs + randomInRange(SPEC_WEAPON_HOLD_MIN_MS, SPEC_WEAPON_HOLD_MAX_MS);
    return false;
  }
  return nowMs >= Number(pvp.specWeaponStowAt ?? 0);
}

/** Multiplier the special's owner declares for burst-finisher prediction. */
function getFinisherDamageMultiplier(special) {
  const value = Number(special?.getMetadata?.()?.finisherDamageMultiplier ?? 1);
  return Number.isFinite(value) && value > 0 ? value : 1;
}

function getSpecialForWeaponId(weaponId) {
  if (!Number.isInteger(weaponId) || weaponId <= 0) {
    return null;
  }
  return CombatSpecial.getForWeaponId(weaponId);
}

function hitpointsRatio(player) {
  const current = Math.max(0, Number(player?.getHitpoints?.() ?? 0));
  const maxLevel = player?.getSkillManager?.()?.getMaxLevel?.(Skill.HITPOINTS);
  const max = Math.max(1, Number(maxLevel ?? current ?? 1));
  return current / max;
}

function isSpecFinisher(player, target, state, special, weaponId) {
  if (!special || !target) return false;
  const hp = Math.max(0, Number(target.getHitpoints()));
  if (hp === 0) return false;
  const type = special.getCombatMethod().type();
  const bonusIndex = type === CombatType.MELEE ? 0 : type === CombatType.RANGED ? 1 : 2;
  const equipped = player.getEquipment();
  const weapon = ItemDefinition.forId(weaponId);
  const bonusFor = (id) => id > 0 ? Number(ItemDefinition.forId(id).getBonuses()?.[10 + bonusIndex] ?? 0) : 0;
  const currentBonus = Number(player.getBonusManager().getOtherBonus()[bonusIndex] ?? 0);
  let projectedBonus = currentBonus;
  if (getWeaponId(player) !== weaponId) {
    projectedBonus += bonusFor(weaponId) - bonusFor(getWeaponId(player));
    if (weapon.isDoubleHanded()) projectedBonus -= bonusFor(equipped.get(Equipment.SHIELD_SLOT)?.getId());
  }
  const ammoId = Number(state?.pvp?.generatedSpecAmmoId ?? -1);
  if (type === CombatType.RANGED && ammoId > 0) {
    projectedBonus += bonusFor(ammoId) - bonusFor(getAmmoId(player));
  }
  let maxHit;
  if (type === CombatType.MAGIC) {
    if (weaponId !== COMBAT_ITEM_IDS.magicFinisherWeapon) return false;
    maxHit = DamageFormulas.getVolatileNightmareStaffBaseMaxHit(player) * (1 + projectedBonus / 100);
  } else {
    const base = type === CombatType.MELEE
      ? DamageFormulas.calculateMaxMeleeHit(player, false)
      : DamageFormulas.calculateMaxRangedHit(player, false);
    // ponytail: approximate switched gear from the existing max hit; set effects and
    // rounding can differ. Use a full equipment projection if exact prediction is needed.
    maxHit = Math.max(0, (base - 0.5) * Math.max(0, projectedBonus + 64) /
      Math.max(1, currentBonus + 64) + 0.5) * special.getStrengthMultiplier();
  }
  maxHit *= getFinisherDamageMultiplier(special);
  // A plausible high roll, not a guaranteed maximum; delayed godsword damage is excluded.
  return hp <= Math.floor(maxHit * 0.75);
}

function isVeteranOrEliteProfile(profile) {
  return profile?.id === "veteran" || profile?.id === "elite";
}

function isWithinMeleeRange(player, target) {
  const playerLoc = player?.getLocation?.();
  const targetLoc = target?.getLocation?.();
  if (!playerLoc || !targetLoc) {
    return false;
  }
  if (playerLoc.getZ?.() !== targetLoc.getZ?.()) {
    return false;
  }
  return Number(playerLoc.getDistance?.(targetLoc) ?? 99) <= 1;
}

function resolveInventoryWeapon(player, weaponId, snapshot = null, preferredSlot = -1) {
  if (!player || !Number.isInteger(weaponId) || weaponId <= 0) {
    return null;
  }
  const slot = resolveInventorySlotByItemId(player, weaponId, snapshot, preferredSlot);
  if (slot < 0) {
    return null;
  }
  return {
    weaponId,
    slot,
    special: getSpecialForWeaponId(weaponId),
  };
}

// Server custom (kofi, 2026-11-10): a bot can be told never to spec with some weapons
// (attribute player-bots:banned-specs, an array of item ids), e.g. the magic shortbow.
function bannedSpecIds(player) {
  const banned = player?.getAttribute?.("player-bots:banned-specs");
  return Array.isArray(banned) ? banned : null;
}

function isBannedSpecial(player, special) {
  const banned = bannedSpecIds(player);
  if (!banned || !special) return false;
  const ids = special.getIdentifiers?.() ?? [];
  return ids.some((id) => banned.includes(id));
}

function resolveInventorySpecWeapon(player, state, snapshot = null) {
  const found = resolveInventorySpecWeaponAny(player, state, snapshot);
  const banned = bannedSpecIds(player);
  if (!found || !banned || !banned.includes(found.weaponId)) return found;
  const inventory = player?.getInventory?.();
  if (!inventory) return null;
  for (const weaponId of SUPPORTED_SPEC_WEAPONS) {
    if (banned.includes(weaponId)) continue;
    const slot = inventory.getSlotForItemId?.(weaponId) ?? -1;
    if (slot >= 0) return { weaponId, slot, special: getSpecialForWeaponId(weaponId) };
  }
  return null;
}

function resolveInventorySpecWeaponAny(player, state, snapshot = null) {
  // CUSTOM(population): a spec weapon only when the kit can use its special (canUseKitSpecial), never the main weapon.
  const candidateFor = (weaponId, slot) => {
    const candidate = resolveInventoryWeapon(player, weaponId, snapshot, slot);
    return candidate && canUseKitSpecial(player, weaponId, candidate.special) ? candidate : null;
  };
  for (const cached of [snapshot?.preferredSpecCandidate, snapshot?.fallbackSpecCandidate]) {
    if (!cached) continue;
    const candidate = candidateFor(cached.weaponId, cached.slot);
    if (candidate) return candidate;
  }

  const primary = Number(state?.pvp?.generatedPrimaryWeaponId ?? -1);
  for (const item of player?.getInventory?.()?.getItems?.() ?? []) {
    const id = item?.getId?.();
    if (!(id > 0) || id === primary || resolveConfiguredSpecWeaponId(id) <= 0) continue;
    const candidate = candidateFor(id);
    if (candidate) return candidate;
  }
  return null;
}

function shouldPressureSpec(player, state, profile) {
  const ownHpRatio = hitpointsRatio(player);
  if (ownHpRatio > Number(profile?.specPressureHpRatio ?? 0.3)) {
    return false;
  }
  const lastTaken = Number(state?.pvp?.lastDamageTakenAt ?? 0);
  return lastTaken > 0;
}

function canSpecTarget(player, target, special, weaponId = getWeaponId(player)) {
  if (!target || !special || !canUseKitSpecial(player, weaponId, special)) return false;
  if (isBannedSpecial(player, special)) return false;
  const hp = Number(target.getHitpoints());
  if (hp <= 0) return false;
  const protection = PrayerHandler.getProtectingPrayer(special.getCombatMethod().type());
  // No melee spec while frozen out of reach (it would queue and whiff, wasting the spec).
  if (special.getCombatMethod().type() === CombatType.MELEE && player.getTimers?.()?.has?.(TimerKey.FREEZE)) {
    const a = player.getLocation();
    const b = target.getLocation();
    if (Math.max(Math.abs(a.getX() - b.getX()), Math.abs(a.getY() - b.getY())) > 1) return false;
  }
  return target.getPrayerActive?.()?.[protection] !== true &&
    player.getSpecialPercentage() >= (special.getDrainAmountForWeaponId?.(weaponId) ?? special.getDrainAmount());
}

function shouldUseSpecNow(player, target, state, profile, special, weaponId) {
  if (!canSpecTarget(player, target, special, weaponId) || resolveConfiguredSpecWeaponId(weaponId) <= 0) return false;
  const finisher = isSpecFinisher(player, target, state, special, weaponId);
  const primary = Number(state?.pvp?.generatedPrimaryWeaponId ?? -1);
  if (!finisher && (hitpointsRatio(target) > PRESSURE_SPEC_TARGET_HP_RATIO ||
      isFinisherSwitch(weaponId, primary, player))) return false;
  const reliability = Number(profile?.specUseChance ?? 0.3);
  const chance = finisher ? Math.min(0.995, reliability + 0.08) :
    reliability * (shouldPressureSpec(player, state, profile) ? 0.3 : 0.15);
  return Math.random() < chance;
}

function equipWeaponFromInventory(player, state, slot, weaponId) {
  if (slot < 0 || weaponId <= 0) {
    return false;
  }
  EquipPacketListener.equip(
    player,
    weaponId,
    slot,
    require("../../../../src/main/typescript/elvarg/game/model/container/impl/Inventory").Inventory.INTERFACE_ID
  );
  const switched = getWeaponId(player) === weaponId;
  if (switched) {
    invalidatePvpCombatSnapshot(state);
  }
  return switched;
}

function equipAmmoFromInventory(player, state, ammoId, snapshot = null) {
  if (!player || !Number.isInteger(ammoId) || ammoId <= 0) {
    return false;
  }
  if (getAmmoId(player) === ammoId) {
    return true;
  }
  const slot = resolveInventorySlotByItemId(player, ammoId, snapshot);
  if (slot < 0) {
    return false;
  }
  EquipPacketListener.equip(
    player,
    ammoId,
    slot,
    require("../../../../src/main/typescript/elvarg/game/model/container/impl/Inventory").Inventory.INTERFACE_ID
  );
  const equipped =
    player?.getEquipment?.()?.get?.(Equipment.AMMUNITION_SLOT)?.getId?.() === ammoId
  if (equipped) {
    invalidatePvpCombatSnapshot(state);
  }
  return equipped;
}

function equipSpecWeapon(player, state, candidate, snapshot) {
  if (!equipWeaponFromInventory(player, state, candidate.slot, candidate.weaponId)) return false;
  const ammoIds = getSpecAmmoIds(candidate.weaponId);
  if (!ammoIds || ammoIds.has(getAmmoId(player))) return true;
  for (const ammoId of ammoIds) {
    if (equipAmmoFromInventory(player, state, ammoId, snapshot)) return true;
  }
  return false;
}

function maybeSwitchBackToPrimaryWeapon(context) {
  const { player, state, nowMs } = context ?? {};
  const pvp = state?.pvp;
  if (!player || !pvp) {
    return false;
  }
  const currentWeaponId = getWeaponId(player);
  const primaryWeaponId = Number(pvp.generatedPrimaryWeaponId ?? -1);
  if (!isFinisherSwitch(currentWeaponId, primaryWeaponId, player)) {
    pvp.heldSpecWeaponId = 0;
    pvp.specWeaponStowAt = 0;
    pvp.nextSwitchbackCheckAt = 0;
    return false;
  }
  if (nowMs < Number(pvp.holdWeaponUntil ?? 0) || player.getCombat?.()?.isSpecialAttackQueued?.() === true) return false;
  const stowDue = trackSpecWeaponHold(pvp, player, nowMs);
  if (nowMs < Number(pvp.nextSwitchbackCheckAt ?? 0)) {
    return false;
  }
  if (player?.isSpecialActivated?.() === true && !stowDue) {
    pvp.nextSwitchbackCheckAt = nowMs + SWITCHBACK_RETRY_COOLDOWN_MS;
    return false;
  }
  const earliestSwitchbackAt =
    Number(pvp.specSwitchbackAt ?? 0) ||
    Number(pvp.lastSpecAt ?? 0) + POST_SPEC_SWITCHBACK_DELAY_MIN_MS;
  if (!stowDue && nowMs < earliestSwitchbackAt) {
    pvp.nextSwitchbackCheckAt = earliestSwitchbackAt;
    return false;
  }
  const attackWindowOpen = player?.getCombat?.()?.willAttackBeReadyIn?.(1) === true;
  if (!attackWindowOpen) {
    pvp.nextSwitchbackCheckAt = nowMs + SWITCHBACK_RETRY_COOLDOWN_MS;
    return false;
  }
  const switched = restorePrimaryWeapon(player, state);
  pvp.nextSwitchbackCheckAt = switched ? 0 : nowMs + SWITCHBACK_RETRY_COOLDOWN_MS;
  return switched;
}

function tryActivateSpecial(player, target) {
  const special = player?.getCombatSpecial?.();
  if (!canSpecTarget(player, target, special)) {
    return false;
  }
  if (player?.isSpecialActivated?.() === true) {
    return true;
  }
  equipStyleGear(player, special.getCombatMethod().type());
  if (special.getCombatMethod().type() === CombatType.RANGED && usesPvpStyles(player)) useRapidAttackStyle(player); // CUSTOM(population): our bots' only
  player.getCombat().setCastSpell(null);
  player.getCombat().setAutocastSpell(null);
  const before = player?.isSpecialActivated?.() === true;
  const beforePercentage = Number(player?.getSpecialPercentage?.() ?? 0);
  const beforeQueued =
    player?.getCombat?.()?.isSpecialAttackQueued?.() === true;
  CombatSpecial.activate(player);
  const afterActivated = player?.isSpecialActivated?.() === true;
  const afterPercentage = Number(player?.getSpecialPercentage?.() ?? 0);
  const afterQueued =
    player?.getCombat?.()?.isSpecialAttackQueued?.() === true;
  return (
    before !== afterActivated ||
    afterActivated === true ||
    afterQueued !== beforeQueued ||
    afterPercentage < beforePercentage
  );
}

function maybeUseOneTickAttack(context, profile) {
  const { player, state, target, nowMs, scheduleSpecReview } = context ?? {};
  const pvp = state?.pvp;
  if (!player || !pvp || !target || !isVeteranOrEliteProfile(profile)) {
    return false;
  }

  const cooldownMs = Math.max(600, Number(profile?.oneTickCooldownMs ?? 3000));
  if (nowMs < Number(pvp.lastOneTickAt ?? 0) + cooldownMs) {
    return false;
  }
  const attackWindowOpen =
    player?.getCombat?.()?.willAttackBeReadyIn?.(ONE_TICK_ATTACK_WINDOW_TICKS) === true;
  if (!attackWindowOpen) {
    if (nowMs >= Number(pvp.nextOneTickCheckAt ?? 0)) {
      pvp.nextOneTickCheckAt = nowMs + ONE_TICK_FAST_CHECK_COOLDOWN_MS;
    }
    return false;
  }
  if (nowMs < Number(pvp.nextOneTickCheckAt ?? 0)) {
    return false;
  }
  pvp.nextOneTickCheckAt = nowMs + ONE_TICK_FAST_CHECK_COOLDOWN_MS;

  const combatSnapshot = getPvpCombatSnapshot(player, state, nowMs);
  const oneTickBaseChance = Number(profile?.oneTickUseChance ?? 0);
  const gmaulChance = Math.min(
    0.98,
    oneTickBaseChance + Number(profile?.oneTickGmaulChance ?? 0)
  );
  const isMaul = (id) => resolveConfiguredSpecWeaponId(id) === COMBAT_ITEM_IDS.oneTickWeapon;
  const currentWeaponId = getWeaponId(player);
  const gmaulCandidate = isMaul(currentWeaponId)
    ? { weaponId: currentWeaponId, slot: -1, special: getSpecialForWeaponId(currentWeaponId) }
    : resolveInventoryWeapon(player, [...combatSnapshot.slotByItemId.keys()].find(isMaul), combatSnapshot);

  if (
    gmaulCandidate &&
    shouldUseSpecNow(player, target, state, profile, gmaulCandidate.special, gmaulCandidate.weaponId) &&
    isWithinMeleeRange(player, target) &&
    Math.random() <= Math.max(0.05, gmaulChance)
  ) {
    if (
      gmaulCandidate.slot >= 0 &&
      !equipWeaponFromInventory(player, state, gmaulCandidate.slot, gmaulCandidate.weaponId)
    ) {
      return false;
    }
    if (tryActivateSpecial(player, target)) {
      pvp.lastOneTickAt = nowMs;
      markSpecUsed(pvp, nowMs);
      scheduleSpecReview?.(state, nowMs);
      return true;
    }
  }

  const inventorySpec = resolveInventorySpecWeapon(player, state, combatSnapshot);
  if (!inventorySpec || isMaul(inventorySpec.weaponId)) {
    return false;
  }
  if (!shouldUseSpecNow(player, target, state, profile, inventorySpec.special, inventorySpec.weaponId)) return false;

  let switchChance = Number(profile?.oneTickSwitchChance ?? 0);
  if (isSpecFinisher(player, target, state, inventorySpec.special, inventorySpec.weaponId)) {
    switchChance += 0.12;
  }
  if (Math.random() > Math.max(0.05, Math.min(0.98, switchChance))) {
    return false;
  }

  if (!equipSpecWeapon(player, state, inventorySpec, combatSnapshot)) return false;
  if (tryActivateSpecial(player, target)) {
    pvp.lastOneTickAt = nowMs;
    markSpecUsed(pvp, nowMs);
    scheduleSpecReview?.(state, nowMs);
    return true;
  }
  return false;
}

function maybeUseSpecialAttack(context) {
  const { player, state, target, nowMs, scheduleSpecReview } = context ?? {};
  const pvp = state?.pvp;
  if (!player || !pvp || !target) {
    return false;
  }

  if (nowMs < Number(pvp.holdWeaponUntil ?? 0)) return false;
  // Keep a committed special until the combat engine fires it or its target becomes unsuitable.
  const combat = player.getCombat();
  if (player.isSpecialActivated?.() || combat.isSpecialAttackQueued?.()) {
    if (canSpecTarget(player, target, player.getCombatSpecial?.())) return false;
    player.setSpecialActivated(false);
    combat.setSpecialAttackQueued(false);
    player.getPacketSender().sendSpecialAttackState(false);
  }

  // A held KO weapon is stowed once the hold expires, even while spec review is cooling
  // down or a pressure script owns the tick.
  const stowDue = trackSpecWeaponHold(pvp, player, nowMs);
  if (stowDue && player.getCombat().willAttackBeReadyIn(1) && !player.isSpecialActivated?.()) {
    if (restorePrimaryWeapon(player, state)) {
      scheduleSpecReview?.(state, nowMs);
      return true;
    }
  }

  if (!player.getCombat().willAttackBeReadyIn(1)) return false;
  if (pvp.pressureAttackReviewed) return false;
  if (pvp.backstep && player.getCombat().getAttackDelay() > 1) return false;
  if (pvp.backstep) pvp.nextSpecReviewAt = 0;

  const profile = context?.profile ?? getPvpProfile(pvp.profileId);
  const canCheckOneTick =
    isVeteranOrEliteProfile(profile) &&
    nowMs >= Number(pvp.lastOneTickAt ?? 0) + Math.max(600, Number(profile?.oneTickCooldownMs ?? 3000)) &&
    nowMs >= Number(pvp.nextOneTickCheckAt ?? 0);
  if (canCheckOneTick && maybeUseOneTickAttack(context, profile)) {
    return true;
  }
  if (nowMs < Number(pvp.nextSpecReviewAt ?? 0)) {
    return false;
  }

  const currentWeaponId = getWeaponId(player);
  const currentSpecial = player?.getCombatSpecial?.() ?? getSpecialForWeaponId(currentWeaponId);

  // Only listed spec weapons spec (never the whip/tentacle or other main weapons).
  if (SUPPORTED_SPEC_WEAPONS.includes(currentWeaponId) &&
      shouldUseSpecNow(player, target, state, profile, currentSpecial, currentWeaponId)) {
    const activated = tryActivateSpecial(player, target);
    if (activated) {
      markSpecUsed(pvp, nowMs);
      scheduleSpecReview?.(state, nowMs);
      return true;
    }
  }

  const combatSnapshot = getPvpCombatSnapshot(player, state, nowMs);
  const inventorySpec = resolveInventorySpecWeapon(player, state, combatSnapshot);
  const switchChance = Number(profile?.specSwitchChance ?? 0.4);
  const finisher =
    inventorySpec && isSpecFinisher(player, target, state, inventorySpec.special, inventorySpec.weaponId);
  if (
    inventorySpec &&
    resolveConfiguredSpecWeaponId(inventorySpec.weaponId) > 0 &&
    (finisher || Math.random() <= switchChance) &&
    shouldUseSpecNow(player, target, state, profile, inventorySpec.special, inventorySpec.weaponId)
  ) {
    if (equipSpecWeapon(player, state, inventorySpec, combatSnapshot)) {
      const activated = tryActivateSpecial(player, target);
      if (activated) {
        markSpecUsed(pvp, nowMs);
      }
      scheduleSpecReview?.(state, nowMs);
      return true;
    }
  }

  if (
    isFinisherSwitch(currentWeaponId, Number(pvp.generatedPrimaryWeaponId ?? -1), player) &&
    currentSpecial &&
    !player?.isSpecialActivated?.()
  ) {
    restorePrimaryWeapon(player, state);
  }

  scheduleSpecReview?.(state, nowMs);
  return false;
}

module.exports = {
  canSpecTarget,
  isSpecFinisher,
  resolveInventorySpecWeapon,
  trackSpecWeaponHold,
  maybeSwitchBackToPrimaryWeapon,
  maybeUseSpecialAttack,
};
