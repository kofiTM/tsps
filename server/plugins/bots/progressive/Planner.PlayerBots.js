"use strict";

/**
 * Progressive bots' planner (no game code, so it is testable on its own).
 *
 * Every choice scores each group of bot-progressive.json (melee, ranged, magic,
 * woodcutting, mining, fishing...) the bot can do right now:
 *
 *   score = persona weight x need x variety x jitter
 *
 * - need: how far the group's weakest skill trails the bot's typical level
 *   (median of every tracked skill, +10), so weak skills get picked up.
 * - variety: the group done last counts 0.35, one of the three before 0.7.
 * - jitter: 0.75-1.25, so two identical bots still drift apart.
 *
 * Inside the winning group the bot does the highest tier its levels allow (yews over
 * willows), or one tier lower `lowerTierChance` of the time.
 */

const VARIETY_LAST = 0.35;
const VARIETY_RECENT = 0.7;
const RECENT = 3;
const NEED_FLOOR = 0.2;

function median(values) {
  if (!values.length) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** The skills every group trains, deduplicated (the ones the planner balances). */
function trackedSkills(groups) {
  return [...new Set(Object.values(groups).flatMap((group) => group.skills ?? []))];
}

/** How much the bot needs a group: its weakest skill against the bot's typical level. */
function needOf(group, levels, typical) {
  if (Number.isFinite(group.need)) return group.need;
  if (!(group.skills ?? []).length) return 1;
  const weakest = Math.min(...(group.skills ?? []).map((skill) => levels[skill] ?? 1));
  return Math.max(NEED_FLOOR, (typical + 10 - weakest) / 10);
}

function varietyOf(groupId, history) {
  const recent = history.slice(-RECENT - 1);
  if (recent.length && recent[recent.length - 1] === groupId) return VARIETY_LAST;
  return recent.includes(groupId) ? VARIETY_RECENT : 1;
}

/**
 * options:
 *   groups      bot-progressive.json `groups`
 *   weights     the persona's weights (group -> number, default 1)
 *   levels      skill name -> level
 *   history     group ids done before, oldest first
 *   options     group id -> [{ id, level }] activities the bot may start now (requires met, room)
 *   lowerTierChance, random
 * Returns { group, activityId, style, score, scores } or null when nothing is possible.
 */
function planNext({ groups, weights = {}, levels, history = [], options, lowerTierChance = 0.15, random = Math.random }) {
  const typical = median(trackedSkills(groups).map((skill) => levels[skill] ?? 1));
  const scores = {};
  let best = null;
  for (const [groupId, group] of Object.entries(groups)) {
    const choices = options[groupId] ?? [];
    const weight = Number(weights[groupId] ?? 1);
    if (!choices.length || !(weight > 0)) continue;
    const score = weight * needOf(group, levels, typical) * varietyOf(groupId, history) * (0.75 + random() * 0.5);
    scores[groupId] = Math.round(score * 100) / 100;
    if (!best || score > best.score) best = { groupId, group, choices, score };
  }
  if (!best) return null;
  const tiers = [...best.choices].sort((a, b) => b.level - a.level);
  const tier = tiers.length > 1 && random() < lowerTierChance ? tiers[1] : tiers[0];
  return {
    group: best.groupId,
    activityId: tier.id,
    style: best.group.style ?? null,
    score: Math.round(best.score * 100) / 100,
    scores,
  };
}

/** Picks a key of `table` ({ key: { chance } }) by its chance. */
function rollPersona(table, random = Math.random) {
  const entries = Object.entries(table ?? {});
  const total = entries.reduce((sum, [, persona]) => sum + Math.max(0, Number(persona.chance ?? 1)), 0);
  let roll = random() * total;
  for (const [id, persona] of entries) {
    roll -= Math.max(0, Number(persona.chance ?? 1));
    if (roll < 0) return id;
  }
  return entries[0]?.[0] ?? "allrounder";
}

module.exports = { planNext, rollPersona, needOf, median, trackedSkills };
