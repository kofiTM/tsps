"use strict";

/**
 * Server custom (kofi, 2026-11-25): protection prayers for the progressive bots in their fights ("add protection and
 * pots too"). While a bot fights an NPC (it attacks the bot, or the bot it) it prays against that NPC's attack style
 * (Protect from Melee / Missiles / Magic, CombatFactory.getMethod(npc).type()), if its Prayer level allows and it has
 * prayer points (the prayer itself drains them as for a player). Turned off a few seconds after the fight. Its
 * prayer and combat potions are drunk by Auto-skill's own supplies (a prayer potion or restore below 30%), the bot
 * taking them out of its bank for the fight (brain/actions/AutoSkill.PlayerBots.js).
 *
 * Kofi: "make sure they know they don't need and don't use prayer for anything that is weak": only a monster worth
 * it gets a prayer: its combat level at least THREAT_SHARE of the bot's (and at least THREAT_MIN), or the bot below
 * LOW_HP of its hitpoints. Against anything weaker the prayer stays off (and is turned off if it was on).
 */

const OFF_AFTER_MS = 8000;
const CHECK_EVERY_MS = 1200;
const THREAT_SHARE = 0.75;
const THREAT_MIN = 40;
const LOW_HP = 0.5;

function createCombatPrayers({ api, core }) {
  let handler = null;
  try {
    handler = api.getPrayerHandler?.() ?? null;
  } catch {
    handler = null;
  }
  const state = new WeakMap(); // player -> { prayer, lastFight, checkedAt }
  const styleOf = (npc) => {
    try {
      return core.CombatFactory?.getMethod?.(npc)?.type?.() ?? null;
    } catch {
      return null;
    }
  };
  function prayerFor(type) {
    if (!handler) return null;
    if (type === core.CombatType?.MAGIC) return handler.PROTECT_FROM_MAGIC;
    if (type === core.CombatType?.RANGED) return handler.PROTECT_FROM_MISSILES;
    return handler.PROTECT_FROM_MELEE;
  }
  function opponent(player) {
    const combat = player.getCombat?.();
    const attacker = combat?.getAttacker?.();
    if (attacker?.isNpc?.() && attacker.getHitpoints?.() > 0) return attacker;
    const target = combat?.getTarget?.();
    if (target?.isNpc?.() && target.getHitpoints?.() > 0) return target;
    return null;
  }
  /** Worth a prayer: a monster near its own strength, or the bot low on hitpoints. */
  function threatening(player, npc) {
    const npcLevel = Number((npc.getCurrentDefinition?.() ?? npc.getDefinition?.())?.getCombatLevel?.() ?? 0) || 0;
    const own = Number(player.getSkillManager().getCombatLevel?.() ?? 3) || 3;
    const maxHp = player.getSkillManager().getMaxLevel(core.Skill.HITPOINTS) || 10;
    const hp = Number(player.getHitpoints?.() ?? maxHp);
    return hp <= maxHp * LOW_HP || npcLevel >= Math.max(THREAT_MIN, own * THREAT_SHARE);
  }
  function off(player, own) {
    if (own.prayer != null && handler?.isActivated?.(player, own.prayer)) handler.deactivatePrayer(player, own.prayer);
    own.prayer = null;
  }

  /** Each tick for each online bot. */
  function update(player, nowMs) {
    if (!handler || player?.isPlayerBot?.() !== true) return;
    let own = state.get(player);
    if (!own) state.set(player, (own = { prayer: null, lastFight: 0, checkedAt: 0 }));
    if (nowMs - own.checkedAt < CHECK_EVERY_MS) return;
    own.checkedAt = nowMs;
    const npc = opponent(player);
    if (!npc) {
      if (own.prayer != null && nowMs - own.lastFight > OFF_AFTER_MS) off(player, own);
      return;
    }
    own.lastFight = nowMs;
    if (!threatening(player, npc)) {
      if (own.prayer != null) off(player, own);
      return;
    }
    const wanted = prayerFor(styleOf(npc));
    if (wanted == null) return;
    if (player.getSkillManager().getCurrentLevel(core.Skill.PRAYER) <= 0) return;
    if (handler.isActivated(player, wanted)) {
      own.prayer = wanted;
      return;
    }
    try {
      if (handler.canUse && core.PrayerData?.prayerData && !handler.canUse(player, core.PrayerData.prayerData.get(wanted), false)) return;
      if (own.prayer != null && own.prayer !== wanted) off(player, own);
      handler.activatePrayerPrayerId(player, wanted);
      if (handler.isActivated(player, wanted)) own.prayer = wanted;
    } catch {
      // no prayer this fight
    }
  }

  return { update };
}

module.exports = { createCombatPrayers };
