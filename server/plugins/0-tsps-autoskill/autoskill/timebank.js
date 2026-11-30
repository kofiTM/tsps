"use strict";
// Auto-skill time, earned by playing (Luka: "for each manual XP point the player gets, they get time for the auto
// skilling ... it should feel like a reward and something you fill up"). Every XP a player gains by their own hand,
// not while auto-skilling, adds to a bank of auto-skill time; auto-skilling spends it a second a second, and stops
// when it's empty.
//
// Each XP is worth the share of an hour it takes at a normal manual rate for that skill's level: the larger of
// minXpPerHour and xpPerHourPerLevel x level, at the world's XP rate. So an hour of play earns about
// botSecondsPerPlaySecond hours of auto-skilling, whatever the player's levels, and a little skilling earns a little
// time. The bank fills to maxHours, as Bloobs' time bank fills to its cap (36 hours there, banked from AFK time); a
// new player starts with starterMinutes.

const BANK_ATTRIBUTE = "autoskill:time-bank";
const STARTED_ATTRIBUTE = "autoskill:time-bank-started";
const DEFAULTS = { enabled: true, botSecondsPerPlaySecond: 1, maxHours: 12, starterMinutes: 30, minXpPerHour: 5000, xpPerHourPerLevel: 1000 };

/** "1 h 23 min", "45 min", "under a minute". */
function describeTime(seconds) {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return seconds > 0 ? "under a minute" : "none";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? (rest ? `${hours} h ${rest} min` : `${hours} h`) : `${minutes} min`;
}

function createTimeBank({ api, core, settings, isAutoSkilling }) {
  const config = { ...DEFAULTS, ...(settings.timeBank ?? {}) };
  const enabled = config.enabled !== false;
  const max = () => config.maxHours * 3600;
  const worldRate = () => Number(core.WorldDefinition?.getWorldDefinition?.()?.experienceMultiplier) || 1;
  const isReal = (player) => player != null && player.isPlayerBot?.() !== true;
  const balance = (player) => Math.max(0, Number(player.getAttribute(BANK_ATTRIBUTE)) || 0);
  const store = (player, seconds) => player.setAttribute(BANK_ATTRIBUTE, Math.max(0, Math.min(max(), seconds)));
  // Told once each time the bank fills, not saved.
  const toldFull = new WeakSet();

  api.persistAttribute(BANK_ATTRIBUTE, 0);
  api.persistAttribute(STARTED_ATTRIBUTE, false);

  /** The auto-skill time `experience` XP in `skill` earns at the player's level. */
  function earned(player, skill, experience) {
    const level = player.getSkillManager().getMaxLevel(skill);
    const perHour = Math.max(config.minXpPerHour, config.xpPerHourPerLevel * level) * worldRate();
    return (experience * 3600 * config.botSecondsPerPlaySecond) / perHour;
  }

  function onExperience({ player, skill, experience }) {
    if (!enabled || !isReal(player) || !(experience > 0) || isAutoSkilling(player)) return;
    const before = balance(player);
    if (before >= max()) return;
    store(player, before + earned(player, skill, experience));
    if (balance(player) >= max() && !toldFull.has(player)) {
      toldFull.add(player);
      player.getPacketSender().sendMessage(`<col=0b6c0b>Your auto-skill time is full: ${describeTime(max())}.</col>`);
    }
  }

  if (enabled) {
    if (typeof api.onExperienceGained === "function") api.onExperienceGained(onExperience);
    else api.onCustomEvent("skills:experience-gained", onExperience);
    // A player new to it starts with a little time, to try it.
    api.onPlayerLogin(({ player }) => {
      if (!isReal(player) || player.getAttribute(STARTED_ATTRIBUTE) === true) return;
      player.setAttribute(STARTED_ATTRIBUTE, true);
      store(player, balance(player) + config.starterMinutes * 60);
    });
  }

  /** Spends `seconds` of the player's time; answers what's left. */
  function spend(player, seconds) {
    if (!enabled) return Infinity;
    const left = Math.max(0, balance(player) - seconds);
    store(player, left);
    if (left < max()) toldFull.delete(player);
    return left;
  }

  return {
    enabled,
    balance: (player) => (enabled ? balance(player) : Infinity),
    max,
    spend,
    describe: (seconds) => describeTime(seconds),
    seams: { experience: typeof api.onExperienceGained === "function" || typeof api.onCustomEvent === "function" },
  };
}

module.exports = { createTimeBank, describeTime };
