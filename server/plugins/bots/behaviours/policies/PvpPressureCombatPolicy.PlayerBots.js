"use strict";

const { CombatType } = require("../../../../src/main/typescript/elvarg/game/content/combat/CombatType");
const { CombatSpells } = require("../../../../src/main/typescript/elvarg/game/content/combat/magic/CombatSpells");
const { MagicSpellbook } = require("../../../../src/main/typescript/elvarg/game/model/MagicSpellbook");
const { Skill } = require("../../../../src/main/typescript/elvarg/game/model/Skill");
const { EquipPacketListener } = require("../../../../src/main/typescript/elvarg/net/packet/impl/EquipPacketListener");
const { TimerKey } = require("../../../../src/main/typescript/elvarg/util/timers/TimerKey");
const { Inventory } = require("../../../../src/main/typescript/elvarg/game/model/container/impl/Inventory");
const { Equipment } = require("../../../../src/main/typescript/elvarg/game/model/container/impl/Equipment");
const { ItemDefinition } = require("../../../../src/main/typescript/elvarg/game/definition/ItemDefinition");
const { DamageFormulas } = require("../../../../src/main/typescript/elvarg/game/content/combat/formula/DamageFormulas");
const { AccuracyFormulasDpsCalc } = require("../../../../src/main/typescript/elvarg/game/content/combat/formula/AccuracyFormulasDpsCalc");
const { WeaponProfiles } = require("../../../../src/main/typescript/elvarg/game/content/combat/WeaponProfile");
const { COMBAT_STYLE_BY_CATEGORY_ATTRIBUTE } = require("../../../../src/main/typescript/elvarg/game/content/combat/FightType");
const {
  equipStyleGear,
  resolveOffensiveSpell,
  BOW_INTERFACES,
  CROSSBOW_INTERFACES,
  getAmmoId,
  getPvpCombatSnapshot,
  getWeaponId,
  invalidatePvpCombatSnapshot,
  isRangedInterface,
  resolveInventorySlotByItemId,
  isStaffInterface,
  resolveCurrentCombatType,
  classifyWeaponInterface,
  useRapidAttackStyle,
  usesPvpStyles, // CUSTOM(population)
  PLAIN_KO_WEAPON_IDS,
} = require("./PvpCombatRuntimeCache.PlayerBots");

const PRESSURE_WINDOW_TICKS = 1;
const MELEE_DISTANCE_TILES = 1;
const PLAUSIBLE_FINISHER_ROLL = 0.75;
const MIN_FINISHER_ACCURACY = 0.25;
const MIN_DEDICATED_KO_CHANCE = 0.05;
const PRESSURE_RETRY_COOLDOWN_MS = 450;
const PRESSURE_FAILURE_COOLDOWN_MS = 300;
const FREEZE_SPELLS = Object.freeze({
  veteran: CombatSpells.SNARE,
  elite: CombatSpells.ENTANGLE,
});

let PrayerHandler = null;
let ServerPerf = null;

/** Called once from PvpController's constructor, before any tick() runs. */
function initPvpPressureCombatPolicyCoreAccess(api) {
  PrayerHandler = api.getPrayerHandler();
  ServerPerf = api.getServerPerf();
}

function isVeteranOrEliteProfile(profile) {
  return profile?.id === "veteran" || profile?.id === "elite";
}

// The bot has no established combat type until it picks a style, so callers can
// pass null. getProtectingPrayer only accepts a real CombatType, so map anything
// else to -1 (no prayer) instead of throwing.
function protectingPrayerFor(combatType) {
  if (
    combatType !== CombatType.MELEE &&
    combatType !== CombatType.RANGED &&
    combatType !== CombatType.MAGIC
  ) {
    return -1;
  }
  return PrayerHandler.getProtectingPrayer(combatType);
}

function getDistance(player, target) {
  const playerLoc = player?.getLocation?.();
  const targetLoc = target?.getLocation?.();
  if (!playerLoc || !targetLoc || playerLoc.getZ?.() !== targetLoc.getZ?.()) {
    return 99;
  }
  return Number(playerLoc.getDistance?.(targetLoc) ?? 99);
}

function getTargetHpRatio(target) {
  const current = Math.max(
    0,
    Number(target?.getHitpoints?.() ?? 0)
  );
  let max = current;
  if (target?.isPlayer?.() === true) {
    max = Number(target?.getSkillManager?.()?.getMaxLevel?.(Skill.HITPOINTS) ?? current ?? 1);
  }
  return current / Math.max(1, max);
}

function isAttackWindowOpen(player) {
  return player?.getCombat?.()?.willAttackBeReadyIn?.(PRESSURE_WINDOW_TICKS) === true;
}

// Query native reach and speed with the prospective weapon, before changing equipment.
function weaponView(candidate, definition) {
  const items = [];
  items[Equipment.WEAPON_SLOT] = { getId: () => candidate.weaponId, getDefinition: () => definition };
  return {
    getEquipment: () => ({ getItems: () => items }),
    getWeapon: () => candidate.weaponInterface,
    getFightType: () => null,
  };
}

function needsExternalAmmo(candidate) {
  return BOW_INTERFACES.has(candidate.weaponInterface) || CROSSBOW_INTERFACES.has(candidate.weaponInterface);
}

function selectRangedPressureWeapon(candidates, distance) {
  let fastestInRange = null;
  let longestReach = null;
  for (const candidate of candidates.values()) {
    if (needsExternalAmmo(candidate) && !candidate.ammo) continue;
    const view = weaponView(candidate, ItemDefinition.forId(candidate.weaponId));
    const range = WeaponProfiles.attackDistance(view, 6);
    if (!longestReach || range > longestReach.range) longestReach = { candidate, range };
    if (range < distance) continue;
    const speed = WeaponProfiles.attackSpeed(view, candidate.weaponInterface.getSpeed());
    if (!fastestInRange || speed < fastestInRange.speed) fastestInRange = { candidate, speed };
  }
  return fastestInRange?.candidate ?? longestReach?.candidate;
}

/** A plain melee KO is a reachable, plausible hit, not just an opponent below 45% HP. */
function isReachableMeleeFinisher(player, target, candidate, context, primaryType) {
  if (!candidate || context.targetPrayers[protectingPrayerFor(CombatType.MELEE)] === true) return false;
  const definition = ItemDefinition.forId(candidate.weaponId);
  const weaponInterface = candidate.weaponInterface;
  const view = weaponView(candidate, definition);
  if (context.distance > WeaponProfiles.meleeAttackDistance(view, MELEE_DISTANCE_TILES)) return false;
  const hp = Number(target.getHitpoints?.() ?? 0);
  if (!(hp > 0)) return false;

  const currentId = getWeaponId(player);
  const bonusFor = (id, index) => id > 0 ? Number(ItemDefinition.forId(id)?.getBonuses?.()?.[index] ?? 0) : 0;
  const offhand = currentId !== candidate.weaponId && definition.isDoubleHanded()
    ? player.getEquipment().get(Equipment.SHIELD_SLOT)?.getId?.() ?? -1 : -1;
  const projectBonus = (current, index) => currentId === candidate.weaponId ? current
    : current + bonusFor(candidate.weaponId, index) - bonusFor(currentId, index) - bonusFor(offhand, index);
  const strength = Number(player.getBonusManager().getOtherBonus()[0] ?? 0);
  const projectedStrength = projectBonus(strength, 10);
  // Same switched-strength projection as the native special-finisher policy. It is deliberately
  // a plausible ceiling, not an incoming roll; full-set effects and switched armour can differ.
  const base = DamageFormulas.calculateMaxMeleeHit(player, false);
  const maximum = Math.max(0, (base - 0.5) * Math.max(0, projectedStrength + 64) / Math.max(1, strength + 64) + 0.5);
  if (hp > Math.floor(maximum * PLAUSIBLE_FINISHER_ROLL)) return false;

  // Use the style that the normal equip path will restore, and the opponent's actual defence.
  // A nominal KO with almost no chance of landing is not a reason to abandon ranged pressure.
  const styles = weaponInterface.getFightType();
  const remembered = player.getAttribute(COMBAT_STYLE_BY_CATEGORY_ATTRIBUTE)?.[weaponInterface.getCategory()];
  const style = styles.find(type => type.getChildId() === remembered)
    ?? styles.find(type => remembered === undefined && type === player.getFightType())
    ?? styles.reduce((first, type) => type.getChildId() < first.getChildId() ? type : first);
  const index = style.getBonusType();
  if (index < 0 || index > 2) return false;
  const attackBonus = projectBonus(Number(player.getBonusManager().getAttackBonus()[index] ?? 0), index);
  const attackRoll = Math.floor(AccuracyFormulasDpsCalc.effectiveAttackLevel(player) * Math.max(0, attackBonus + 64));
  const accuracy = AccuracyFormulasDpsCalc.hitChance(attackRoll, AccuracyFormulasDpsCalc.defenseMeleeRoll(target, index));
  // A melee kit's dedicated KO weapon can take the higher-variance swing. A ranged
  // kit still needs the usual accuracy before giving up reliable pressure.
  if (primaryType !== CombatType.MELEE || !PLAIN_KO_WEAPON_IDS.has(candidate.weaponId)) return accuracy >= MIN_FINISHER_ACCURACY;
  const maxHit = Math.floor(maximum);
  return accuracy * (maxHit - hp + 1) / (maxHit + 1) >= MIN_DEDICATED_KO_CHANCE;
}

function equipInventoryItem(player, slot, itemId) {
  if (!player || slot < 0 || itemId <= 0) {
    return false;
  }
  EquipPacketListener.equip(player, itemId, slot, Inventory.INTERFACE_ID);
  return true;
}

function isLikelyMeleeThreat(target) {
  const targetWeapon = target?.getWeapon?.();
  if (!targetWeapon) {
    return false;
  }
  if (isStaffInterface(targetWeapon) || isRangedInterface(targetWeapon)) {
    return false;
  }
  return true;
}

function canUseMagicPressure(player) {
  return resolveOffensiveSpell(player) != null;
}

function shouldUseFreeze(player, profile, magicCandidate, pressureContext) {
  if (!magicCandidate || !isVeteranOrEliteProfile(profile)) {
    return false;
  }
  if (player?.getSpellbook?.() !== MagicSpellbook.NORMAL) {
    return false;
  }
  if (!pressureContext?.targetLikelyMeleeThreat) {
    return false;
  }
  if (pressureContext?.targetFrozen || pressureContext?.targetFreezeImmune) {
    return false;
  }
  return Math.random() <= Number(profile?.nextHitFreezeChance ?? profile?.freezeUseChance ?? 0);
}

function buildPressureContext(player, target, state) {
  const targetPrayers = target?.getPrayerActive?.() ?? [];
  let currentCombatType = null;
  const runtimeSnapshot = state?.pvp?.runtimeCombatSnapshot?.snapshot ?? null;
  if (runtimeSnapshot?.currentCombatType != null) {
    currentCombatType = runtimeSnapshot.currentCombatType;
  } else {
    currentCombatType = resolveCurrentCombatType(
      player,
      player?.getWeapon?.(),
      getWeaponId(player)
    );
  }
  return {
    targetPrayers,
    targetHpRatio: getTargetHpRatio(target),
    distance: getDistance(player, target),
    preferredStyle: state?.pvp?.preferredCombatStyle,
    targetFrozen: target?.getTimers?.().has?.(TimerKey.FREEZE) === true,
    targetFreezeImmune: target?.getTimers?.().has?.(TimerKey.FREEZE_IMMUNITY) === true,
    targetLikelyMeleeThreat: isLikelyMeleeThreat(target),
    magicPressureAvailable: canUseMagicPressure(player),
    currentCombatType,
  };
}

function isCurrentStyleAlreadyGoodEnough(pressureContext) {
  if (!pressureContext) {
    return false;
  }
  const currentCombatType = pressureContext.currentCombatType;
  if (!Number.isInteger(currentCombatType)) {
    return false;
  }
  const targetPrayers = pressureContext.targetPrayers ?? [];
  try {
    const protectingPrayer = PrayerHandler.getProtectingPrayer(currentCombatType);
    if (targetPrayers[protectingPrayer] === true) {
      return false;
    }
  } catch (_error) {
    // No direct protection prayer mapping; fall through to positional checks.
  }

  const distance = Number(pressureContext.distance ?? 99);
  if (currentCombatType === CombatType.MELEE) {
    return distance <= MELEE_DISTANCE_TILES;
  }
  if (currentCombatType === CombatType.RANGED) {
    return distance > MELEE_DISTANCE_TILES;
  }
  if (currentCombatType === CombatType.MAGIC) {
    if (
      pressureContext.targetLikelyMeleeThreat &&
      !pressureContext.targetFrozen &&
      !pressureContext.targetFreezeImmune
    ) {
      return false;
    }
    return true;
  }
  return false;
}

function scoreCandidate(candidate, state, profile, pressureContext) {
  if (!candidate) {
    return Number.NEGATIVE_INFINITY;
  }
  const targetPrayers = pressureContext?.targetPrayers ?? [];
  const distance = Number(pressureContext?.distance ?? 99);
  const preferredStyle = pressureContext?.preferredStyle ?? state?.pvp?.preferredCombatStyle;
  let score = candidate.current ? 0.45 : 0.2;

  if (candidate.combatType === CombatType.MAGIC && pressureContext?.magicPressureAvailable !== true) {
    return Number.NEGATIVE_INFINITY;
  }

  try {
    const protectingPrayer = PrayerHandler.getProtectingPrayer(candidate.combatType);
    if (targetPrayers[protectingPrayer] === true) {
      score -= 1.4;
    } else {
      score += 0.7;
    }
  } catch (_error) {
    score += 0.2;
  }

  if (
    (candidate.combatType === CombatType.MAGIC && preferredStyle === "hybrid") ||
    (candidate.combatType === CombatType.RANGED && preferredStyle === "range") ||
    (candidate.combatType === CombatType.MELEE && preferredStyle === "melee")
  ) {
    score += 0.12;
  }

  if (candidate.combatType === CombatType.MELEE) {
    if (distance <= MELEE_DISTANCE_TILES) {
      score += 0.95;
    } else {
      score -= 1.1;
    }
    if (pressureContext?.meleeFinisher === candidate) {
      score += 0.95;
    }
    if (pressureContext?.targetFrozen) {
      score += 0.2;
    }
  } else if (candidate.combatType === CombatType.RANGED) {
    if (distance > MELEE_DISTANCE_TILES) {
      score += 0.65;
    }
    if (pressureContext?.targetFrozen) {
      score += 0.55;
    }
    if (!candidate.ammo && needsExternalAmmo(candidate)) {
      score -= 2;
    }
  } else if (candidate.combatType === CombatType.MAGIC) {
    if (pressureContext?.targetLikelyMeleeThreat) {
      score += 0.45;
    }
    if (!pressureContext?.targetFrozen && !pressureContext?.targetFreezeImmune) {
      score += 0.25;
    }
  }

  return score;
}

function chooseBestCandidate(candidates, state, profile, pressureContext) {
  let bestCandidate = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const candidate of candidates.values()) {
    const score = scoreCandidate(candidate, state, profile, pressureContext);
    if (score > bestScore) {
      bestScore = score;
      bestCandidate = candidate;
    }
  }
  return bestCandidate;
}

function maybeEquipCandidate(player, candidate, state) {
  if (!candidate) {
    return false;
  }
  const weaponSlot = resolveInventorySlotByItemId(
    player,
    candidate.weaponId,
    state?.pvp?.runtimeCombatSnapshot?.snapshot ?? null,
    candidate.slot
  );
  if (weaponSlot >= 0 && getWeaponId(player) !== candidate.weaponId) {
    equipInventoryItem(player, weaponSlot, candidate.weaponId);
    invalidatePvpCombatSnapshot(state);
  }
  const ammoId = candidate.ammo?.ammoId ?? candidate.ammo?.itemId ?? -1;
  const ammoSlot = resolveInventorySlotByItemId(
    player,
    ammoId,
    state?.pvp?.runtimeCombatSnapshot?.snapshot ?? null,
    candidate.ammo?.slot ?? -1
  );
  if (
    candidate.ammo &&
    ammoSlot >= 0 &&
    getAmmoId(player) !== (candidate.ammo.ammoId ?? candidate.ammo.itemId)
  ) {
    equipInventoryItem(player, ammoSlot, candidate.ammo.ammoId ?? candidate.ammo.itemId);
    invalidatePvpCombatSnapshot(state);
  }
  if (getWeaponId(player) !== candidate.weaponId) return false;
  if (equipStyleGear(player, candidate.combatType)) invalidatePvpCombatSnapshot(state);
  return true;
}

function tryQueuedSpecialAttack(player, target) {
  const combat = player?.getCombat?.();
  if (!combat || !target) {
    return false;
  }
  const graniteQueued = combat.isSpecialAttackQueued?.() === true;
  if (player?.isSpecialActivated?.() !== true && !graniteQueued) {
    return false;
  }
  combat.attack(target);
  return true;
}

function executePressureStyle(player, target, candidate, state) {
  const combat = player?.getCombat?.();
  if (!combat || !candidate) {
    return false;
  }
  if (!maybeEquipCandidate(player, candidate, state)) {
    return false;
  }
  if (candidate.combatType === CombatType.MAGIC) {
    const spell = resolveOffensiveSpell(player);
    if (!spell) return false;
    if (isStaffInterface(player.getWeapon())) {
      const { Autocasting } = require("../../../../src/main/typescript/elvarg/game/content/combat/magic/Autocasting");
      Autocasting.setAutocast(player, spell);
    }
    combat.castSpellOn(target, spell);
  } else {
    if (candidate.combatType === CombatType.RANGED && usesPvpStyles(player)) useRapidAttackStyle(player); // CUSTOM(population): our bots' only
    combat.setCastSpell(null);
    combat.setAutocastSpell(null);
    combat.attack(target);
  }
  return true;
}

function schedulePressureCheck(state, nowMs, delayMs) {
  if (!state?.pvp) {
    return false;
  }
  state.pvp.nextPressureCheckAt = nowMs + Math.max(100, Math.floor(delayMs));
  return true;
}

function maybeRunPressureCombatScript(context) {
  const {
    player,
    state,
    target,
    nowMs,
    profile,
    scheduleCombatAction,
    scheduleFreezeReview,
  } = context ?? {};
  const pvp = state?.pvp;
  if (!player || !target || !pvp || !profile) {
    return { handled: false, forcedCombatType: null };
  }
  if (!isAttackWindowOpen(player)) {
    pvp.pressureAttackReviewed = false;
    return { handled: false, forcedCombatType: null };
  }
  // Hold the selected setup until this attack opportunity has passed. This also
  // prevents repeated rolls while chasing or waiting for a clear attack tile.
  if (pvp.pressureAttackReviewed || pvp.lastSpecAt === nowMs) {
    return { handled: true, forcedCombatType: null };
  }
  if (nowMs < Number(pvp.nextPressureCheckAt ?? 0)) {
    return { handled: false, forcedCombatType: null };
  }

  const queuedSpecialHandled = ServerPerf.measurePhase(
    "bot.pvp.pressure_script.queued_special",
    () => tryQueuedSpecialAttack(player, target)
  );
  if (queuedSpecialHandled) {
    pvp.lastPressureScriptAt = nowMs;
    schedulePressureCheck(state, nowMs, PRESSURE_RETRY_COOLDOWN_MS);
    scheduleCombatAction?.(state, nowMs);
    const combatSnapshot = getPvpCombatSnapshot(player, state, nowMs);
    return {
      handled: true,
      forcedCombatType:
        combatSnapshot?.currentCombatType ??
        resolveCurrentCombatType(player, player?.getWeapon?.(), getWeaponId(player)),
    };
  }

  const cooldownMs = Math.max(200, Number(profile?.nextHitScriptCooldownMs ?? 450));
  if (nowMs < Number(pvp.lastPressureScriptAt ?? 0) + cooldownMs) {
    return { handled: false, forcedCombatType: null };
  }
  pvp.pressureAttackReviewed = true;
  if (Math.random() > Number(profile?.nextHitScriptChance ?? 1)) {
    schedulePressureCheck(state, nowMs, PRESSURE_FAILURE_COOLDOWN_MS);
    return { handled: false, forcedCombatType: null };
  }

  const combatSnapshot = ServerPerf.measurePhase("bot.pvp.pressure_script.snapshot", () =>
    getPvpCombatSnapshot(player, state, nowMs)
  );
  const candidates = new Map(combatSnapshot?.styleCandidatesByType);
  const pressureContext = ServerPerf.measurePhase("bot.pvp.pressure_script.context", () =>
    buildPressureContext(player, target, state)
  );
  if (!pressureContext.magicPressureAvailable) candidates.delete(CombatType.MAGIC);
  const primaryId = Number(pvp.generatedPrimaryWeaponId ?? -1);
  const primaryType = primaryId > 0 ? classifyWeaponInterface(ItemDefinition.forId(primaryId)?.getWeaponInterface?.()) : null;
  const meleeFinisher = pressureContext.targetHpRatio <= Number(profile.nextHitMeleeFinisherHpRatio ?? 0.45)
    ? [combatSnapshot?.meleeKoCandidate, candidates.get(CombatType.MELEE)].find((candidate) =>
      isReachableMeleeFinisher(player, target, candidate, pressureContext, primaryType)) ?? null
    : null;
  pressureContext.meleeFinisher = meleeFinisher;
  const rangedAlternates = primaryType === CombatType.MELEE && combatSnapshot?.rangedCandidates?.size > 1;
  if (rangedAlternates) {
    const ranged = selectRangedPressureWeapon(combatSnapshot.rangedCandidates, pressureContext.distance);
    if (ranged) candidates.set(CombatType.RANGED, ranged);
  }
  const primaryCandidate = candidates.get(primaryType);
  const primaryNeedsAmmo = primaryCandidate && needsExternalAmmo(primaryCandidate);
  const primaryAvailable = primaryCandidate && (!primaryNeedsAmmo || primaryCandidate.ammo);
  const primaryProtected = pressureContext.targetPrayers[protectingPrayerFor(primaryType)] === true;
  const hybrid = pvp.preferredCombatStyle === "hybrid";
  // A plain KO weapon can substitute for a depleted or prayer-blocked ordinary attack.
  if (combatSnapshot?.meleeKoCandidate && !candidates.has(CombatType.MELEE) &&
      (!primaryAvailable || (hybrid && primaryProtected))) {
    candidates.set(CombatType.MELEE, combatSnapshot.meleeKoCandidate);
  }
  if (!meleeFinisher && !hybrid && primaryAvailable &&
      (primaryType === CombatType.RANGED || primaryType === CombatType.MAGIC)) candidates.delete(CombatType.MELEE);
  if (candidates.size > 1) pressureContext.preferredStyle = "hybrid";
  if (
    !meleeFinisher &&
    candidates.size < 2 &&
    pressureContext.currentCombatType !== CombatType.MAGIC &&
    pressureContext.preferredStyle !== "hybrid" &&
    ServerPerf.measurePhase("bot.pvp.pressure_script.fast_keep_style", () =>
      isCurrentStyleAlreadyGoodEnough(pressureContext)
    )
  ) {
    schedulePressureCheck(state, nowMs, PRESSURE_RETRY_COOLDOWN_MS);
    return {
      handled: false,
      forcedCombatType: pressureContext?.currentCombatType ?? null,
    };
  }
  const magicCandidate = candidates.get(CombatType.MAGIC) ?? null;
  const switchIntervalMs = ({ novice: 7200, standard: 4800, veteran: 3600, elite: 2400 })[profile.id] ?? 4800;
  const canSwitchStyle = nowMs >= Number(pvp.lastStyleSwitchAt ?? 0) + switchIntervalMs;
  const shouldFreeze = canSwitchStyle && ServerPerf.measurePhase("bot.pvp.pressure_script.freeze_check", () =>
    shouldUseFreeze(player, profile, magicCandidate, pressureContext)
  );
  if (shouldFreeze) {
    if (
      ServerPerf.measurePhase("bot.pvp.pressure_script.freeze_cast", () =>
        maybeEquipCandidate(player, magicCandidate, state)
      )
    ) {
      player.getCombat?.().castSpellOn?.(target, FREEZE_SPELLS[profile.id]);
      pvp.lastStyleSwitchAt = nowMs;
      pvp.lastFreezeAt = nowMs;
      pvp.lastPressureScriptAt = nowMs;
      schedulePressureCheck(state, nowMs, PRESSURE_RETRY_COOLDOWN_MS);
      scheduleCombatAction?.(state, nowMs);
      scheduleFreezeReview?.(state, nowMs);
      return { handled: true, forcedCombatType: CombatType.MAGIC };
    }
  }

  let bestCandidate = ServerPerf.measurePhase("bot.pvp.pressure_script.choose_candidate", () =>
    meleeFinisher ?? chooseBestCandidate(candidates, state, profile, pressureContext)
  );
  const currentCandidate = [...candidates.values()].find((candidate) => candidate.current);
  if (currentCandidate && bestCandidate && bestCandidate !== currentCandidate && !meleeFinisher &&
      (!canSwitchStyle || scoreCandidate(bestCandidate, state, profile, pressureContext) <
        scoreCandidate(currentCandidate, state, profile, pressureContext) + 0.6)) {
    bestCandidate = currentCandidate;
  }
  if (!bestCandidate) {
    schedulePressureCheck(state, nowMs, PRESSURE_FAILURE_COOLDOWN_MS);
    return { handled: false, forcedCombatType: null };
  }
  if (bestCandidate.combatType !== pressureContext.currentCombatType && !meleeFinisher) {
    const currentProtected = pressureContext.targetPrayers[
      protectingPrayerFor(pressureContext.currentCombatType)
    ] === true;
    const candidateProtected = pressureContext.targetPrayers[
      protectingPrayerFor(bestCandidate.combatType)
    ] === true;
    const switchChance = Math.min(0.995,
      Number(profile?.nextHitStyleSwitchChance ?? profile?.switchChance ?? 0.5) +
      (currentProtected && !candidateProtected ? 0.1 : 0));
    if (Math.random() > switchChance) {
      schedulePressureCheck(state, nowMs, PRESSURE_FAILURE_COOLDOWN_MS);
      return { handled: false, forcedCombatType: null };
    }
  }
  if (
    !ServerPerf.measurePhase("bot.pvp.pressure_script.execute_style", () =>
      executePressureStyle(player, target, bestCandidate, state)
    )
  ) {
    schedulePressureCheck(state, nowMs, PRESSURE_FAILURE_COOLDOWN_MS);
    return { handled: false, forcedCombatType: null };
  }

  if (bestCandidate.combatType !== pressureContext.currentCombatType) pvp.lastStyleSwitchAt = nowMs;
  pvp.lastPressureScriptAt = nowMs;
  schedulePressureCheck(state, nowMs, PRESSURE_RETRY_COOLDOWN_MS);
  scheduleCombatAction?.(state, nowMs);
  return { handled: true, forcedCombatType: bestCandidate.combatType };
}

module.exports = {
  initPvpPressureCombatPolicyCoreAccess,
  maybeRunPressureCombatScript,
};
