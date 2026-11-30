"use strict";

/**
 * Server custom (kofi, 2026-11-12): the Eldritch crossbow's special, Split Soul, after RuneScape 3's
 * (https://runescape.wiki/w/Eldritch_crossbow). Custom item 50018 and its seven dyes (custom-items.json); it used to
 * borrow the Zaryte crossbow's Evoke through aliasBase, and this entry now takes precedence over it.
 *
 * 25% energy (RS3: 25% adrenaline), instant (skipAttack: the duel rule and disabled-special hooks still apply).
 * For 30 seconds (kofi: RS3's is 15), every ranged hit of the crossbow that lands sends a purple soul from you to the
 * target, and a tick later the target takes 4x what Soul Split would have healed you, as its own dark-purple
 * heal-style hitsplat. RS3's Soul Split heal is 10% of the first 2,000 damage, 5% of the next 2,000 and 1.25% above
 * that; RS3 life points are 10x OSRS hitpoints, so the bands here are 200 and 400 and the cap is 1,000.
 * While it lasts: the crossbow attacks every 3 ticks (kofi), and your overhead is Nex's Soul Split icon in purple
 * (head icon 100, drawn by the client). Unwielding the crossbow ends it; recasting renews the 30 seconds.
 * As in RS3 it does nothing against players.
 */
const ID = "eldritch_crossbow";
const ACTIVE_UNTIL = "eldritch-crossbow:split-soul-until";
/** Read by PrayerHandler.getHeadHint: a head icon that wins over the player's prayers. */
const HEAD_ICON_OVERRIDE = "headIconOverride";

const ELDRITCH_CROSSBOW = 50018;
/** Its dyes: Barrows, shadow, blood, ice, Third Age, Aurora, Soul. */
const ELDRITCH_CROSSBOW_DYED = [50098, 50099, 50100, 50101, 50102, 50103, 50104];
const ELDRITCH_CROSSBOW_IDS = Object.freeze([ELDRITCH_CROSSBOW, ...ELDRITCH_CROSSBOW_DYED]);

const DRAIN = 25;
const DURATION_TICKS = 50; // 30 seconds
const ATTACK_SPEED = 3;
const MULTIPLIER = 4;
const BANDS = [{ upTo: 200, share: 0.1 }, { upTo: 400, share: 0.05 }, { upTo: Infinity, share: 0.0125 }];
const CAP = 1000;

/** Client-side: head icon 100 = Nex's Soul Split icon tinted purple; hitsplat 1000 = the heal splat in dark purple. */
const SPLIT_SOUL_HEAD_ICON = 100;
const SPLIT_SOUL_HITSPLAT = 1000;
// Custom spotanim 60022: Nex's Soul Split soul (2009, model 43216) recoloured purple. Cast: the Fractured staff's cast
// look on the player, which reads as a dark burst.
const LOOK = { SOUL: 60022, SOUL_FLIGHT: 30, SOUL_HEIGHTS: [36, 36], CAST_GFX: 1730 };
const STARTED_MESSAGE = "<col=8a2be2>Split Soul: your shots tear at your target's soul for 30 seconds.</col>";
const FADED_MESSAGE = "<col=8a2be2>Split Soul fades.</col>";

let core = null;

function asPlayer(entity) {
  return entity?.isPlayer?.() ? entity.getAsPlayer() : null;
}

function now() {
  return core.World.getProcessCycle();
}

function wieldsEldritch(player) {
  const id = player?.getEquipment?.()?.getItems?.()?.[core.Equipment.WEAPON_SLOT]?.getId?.();
  return ELDRITCH_CROSSBOW_IDS.includes(id);
}

function active(player) {
  return Number(player?.getAttribute?.(ACTIVE_UNTIL) ?? -1) >= now();
}

function isRanged(combatType) {
  return combatType === core.CombatType.RANGED || String(combatType?.name?.() ?? combatType?.name ?? combatType).toUpperCase().includes("RANGED");
}

/** What RS3's Soul Split would heal for `damage`, times four, capped. */
function splitSoulDamage(damage) {
  let left = damage, from = 0, heal = 0;
  for (const band of BANDS) {
    const width = Math.min(left, band.upTo - from);
    if (width <= 0) break;
    heal += width * band.share;
    left -= width;
    from = band.upTo;
  }
  return Math.min(CAP, Math.floor(heal * MULTIPLIER));
}

function later(ticks, action) {
  const { Task, TaskManager } = core;
  TaskManager.submit(new (class extends Task {
    constructor() {
      super(Math.max(0, ticks), "eldritch-crossbow", ticks <= 0);
    }

    execute() {
      this.stop();
      try {
        action();
      } catch (error) {
        console.error("[eldritch crossbow] delayed effect failed", error);
      }
    }
  })());
}

function setHeadIcon(player, icon) {
  player.setAttribute(HEAD_ICON_OVERRIDE, icon);
  player.getAppearance().setHeadHint(core.PrayerHandler.getHeadHint(player));
}

function end(player, message) {
  player.setAttribute(ACTIVE_UNTIL, -1);
  if (player.getAttribute(HEAD_ICON_OVERRIDE) === SPLIT_SOUL_HEAD_ICON) setHeadIcon(player, -1);
  if (message && player.isRegistered?.()) player.sendMessage(FADED_MESSAGE);
}

/** One watcher per cast: ends it when time runs out or the crossbow leaves the main hand; a recast takes over. */
function watch(player, until) {
  const { Task, TaskManager } = core;
  TaskManager.submit(new (class extends Task {
    constructor() {
      super(1, "eldritch-crossbow:split-soul", false);
    }

    execute() {
      try {
        if (Number(player.getAttribute(ACTIVE_UNTIL) ?? -1) !== until) return this.stop(); // renewed or ended
        if (!player.isRegistered?.()) return this.stop();
        if (!wieldsEldritch(player) || now() > until) {
          this.stop();
          end(player, true);
        }
      } catch (error) {
        this.stop();
        console.error("[eldritch crossbow] watcher failed", error);
      }
    }
  })());
}

/** A landed ranged hit of the crossbow during Split Soul: the purple soul flies, the damage lands a tick later. */
function onHitResolved(event) {
  try {
    const player = asPlayer(event.attacker);
    const target = event.target;
    if (!player || !target || target.isPlayer?.() || !active(player) || !wieldsEldritch(player)) return;
    const hit = event.hit;
    if (!isRanged(hit?.getCombatMethod?.()?.type?.()) || !hit.isAccurate?.()) return;
    const dealt = hit.getTotalDamage?.() ?? 0;
    if (dealt <= 0) return;
    const damage = splitSoulDamage(dealt);
    if (damage <= 0) return;
    const { Projectile } = core;
    const [startHeight, endHeight] = LOOK.SOUL_HEIGHTS;
    new Projectile(Projectile.centreOf(player), Projectile.centreOf(target), target, LOOK.SOUL, 0, LOOK.SOUL_FLIGHT,
      startHeight, endHeight, player.getPrivateArea?.() ?? null).withSource(player).sendProjectile();
    later(1, () => {
      if (!target.isRegistered?.() || target.getHitpoints() <= 0) return;
      const { HitDamage, HitMask } = core;
      const splat = new HitDamage(damage, HitMask.RED).setSource(player).setSplatTypes(SPLIT_SOUL_HITSPLAT, SPLIT_SOUL_HITSPLAT);
      target.getCombat().getHitQueue().addPendingDamage([splat]);
    });
  } catch (error) {
    console.error("[eldritch crossbow] split soul failed", error);
  }
}

/** Every 3 ticks while Split Soul lasts. */
function onAttackSpeed(event) {
  const player = asPlayer(event.attacker);
  if (!player || !active(player) || !wieldsEldritch(player) || !isRanged(event.combatType)) return;
  event.speed = ATTACK_SPEED;
}

module.exports = function registerEldritchCrossbowSpecialAttack(api) {
  core = api.core;
  const { Animation, CombatMethod, CombatSpecial, CombatType, Graphic } = api.core;

  class SplitSoulCombatMethod extends CombatMethod {
    hits() {
      return null;
    }

    type() {
      return CombatType.RANGED;
    }

    start(character) {
      const player = asPlayer(character);
      if (!player) return;
      CombatSpecial.drain(player, DRAIN);
      const until = now() + DURATION_TICKS;
      player.setAttribute(ACTIVE_UNTIL, until);
      setHeadIcon(player, SPLIT_SOUL_HEAD_ICON);
      player.performGraphic(new Graphic(LOOK.CAST_GFX));
      player.sendMessage(STARTED_MESSAGE);
      watch(player, until);
    }
  }

  api.registerCombatSpecial({
    id: ID,
    itemIds: [...ELDRITCH_CROSSBOW_IDS],
    drainAmount: DRAIN,
    strengthMultiplier: 1,
    accuracyMultiplier: 1,
    traits: { skipAttack: true },
    combatMethod: new SplitSoulCombatMethod(),
  });
  api.onCombatHitResolved(onHitResolved);
  api.onAttackSpeed(onAttackSpeed);
  // A logout mid-special must not leave the purple icon on the saved appearance.
  api.onPlayerLogout((event) => {
    const player = event?.player ?? event;
    if (player?.getAttribute?.(HEAD_ICON_OVERRIDE) === SPLIT_SOUL_HEAD_ICON) player.setAttribute(HEAD_ICON_OVERRIDE, -1);
  });
};

module.exports.ELDRITCH_CROSSBOW_IDS = ELDRITCH_CROSSBOW_IDS;
module.exports.splitSoulDamage = splitSoulDamage;
