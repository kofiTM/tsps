"use strict";

// Living World's learning from experience: a contextual bandit, the simplest kind of reinforcement learning.
//
// Each finished job is an experience: what was tried (the job at its place, and the place itself), the bot's combat
// band when it tried, and how it went (the reward). A bot keeps its own running value for each thing it has tried, and
// the whole population keeps a shared one per combat band, as players learn from each other (the wiki, a clan, the
// bank chat). The planner then weighs every place and job by what the bot (else the population at its level) has learned:
// somewhere it keeps dying or failing falls out of favour until it's moved up a band, and what works is picked more.
//
// Rewards: a job done +0.3, a job failed -0.5, no safe way there -2, a death -4 (to the job under way and its place both). Values are
// exponential moving averages, so old lessons fade as new ones come in.

const BANDS = [10, 20, 40, 70, 100];
const REWARD = { success: 0.3, failure: -0.5, unsafe: -2, death: -4 };
const OWN_LIMIT = 48;
const OWN_RATE = 0.3;
const SHARED_TRUST = 4;
// A bot's say in the shared table grows with how often it tried, up to this.
const SHARED_WEIGHT = 10;
const SHARPNESS = 1.1;
const FLOOR = 0.06;
const CEILING = 2.2;

/** A combat level's band: 3-9, 10-19, 20-39, 40-69, 70-99, 100+. A new band is a fresh start for what's dangerous. */
const bandOf = (combatLevel) => BANDS.findIndex((top) => combatLevel < top) === -1 ? BANDS.length : BANDS.findIndex((top) => combatLevel < top);

/** The things a job teaches about: the job at its place, and the place. */
function lessonsOf(task) {
  if (!task?.site) return [];
  const doing = task.kind === "work" || task.kind === "quest" || task.kind === "supply" || task.kind === "upgrade" ? `${task.kind}:${task.key ?? task.stock ?? ""}@${task.site}` : null;
  return [`site:${task.site}`, ...(doing ? [doing] : [])];
}

function createLearning() {
  // The population's table is exactly the sum of what the bots themselves hold (each lesson's value in thousandths,
  // weighted by how often that bot tried it), kept in whole numbers: a reload rebuilds it to the same digit, so a
  // restored world plays on exactly as the saved one would have.
  const shared = new Map();
  const weightOf = (entry) => Math.min(SHARED_WEIGHT, entry.n);
  function share(key, entry, sign) {
    const all = shared.get(key) ?? { s: 0, w: 0 };
    const weight = weightOf(entry) * sign;
    all.s += Math.round(entry.v * 1000) * weight;
    all.w += weight;
    if (all.w <= 0) shared.delete(key);
    else shared.set(key, all);
  }

  function learn(account, band, lessons, reward) {
    const own = account.learned ??= {};
    for (const lesson of lessons) {
      const key = `${lesson}|${band}`;
      const mine = own[key] ?? { v: 0, n: 0 };
      if (own[key]) share(key, mine, -1);
      // The first few experiences count fully; after that a running average.
      const rate = Math.max(OWN_RATE, 1 / (mine.n + 1));
      const next = { v: Number((mine.v + rate * (reward - mine.v)).toFixed(3)), n: Math.min(999, mine.n + 1) };
      // Re-inserted, so the most recently learned lessons are last (and kept).
      delete own[key];
      own[key] = next;
      share(key, next, 1);
    }
    // Only the most recent lessons are kept by each bot (insertion order is recency).
    const keys = Object.keys(own);
    for (let index = 0; index < keys.length - OWN_LIMIT; index++) {
      share(keys[index], own[keys[index]], -1);
      delete own[keys[index]];
    }
  }

  /** What's known of a lesson at a band: the bot's own, leaning on the population's until it has tried a few times. */
  function value(account, lesson, band) {
    const key = `${lesson}|${band}`;
    const mine = account.learned?.[key];
    const all = shared.get(key);
    const groupWeight = all ? Math.min(1, all.w / SHARED_TRUST) : 0;
    const group = all ? all.s / all.w / 1000 * groupWeight : 0;
    if (!mine) return group;
    const ownWeight = Math.min(1, mine.n / 3);
    return mine.v * ownWeight + group * (1 - ownWeight);
  }

  return {
    bandOf,
    /** Rebuilds the population's table from every account's own lessons (at load; nothing extra is saved). */
    seed(accounts) {
      shared.clear();
      for (const account of accounts) {
        for (const [key, entry] of Object.entries(account.learned ?? {})) share(key, entry, 1);
      }
    },
    /** A finished job: done or not. */
    finished(account, combatLevel, task, succeeded) {
      if (task?.kind === "idle" || task?.kind === "hangout" || task?.kind === "street-market" || task?.inspectOnly) return;
      learn(account, bandOf(combatLevel), lessonsOf(task), succeeded ? REWARD.success : REWARD.failure);
    },
    /** No safe way there at this level: a strong lesson about the place, short of a death. */
    unsafe(account, combatLevel, task) {
      learn(account, bandOf(combatLevel), lessonsOf(task), REWARD.unsafe);
    },
    /** A death, charged to the job under way and its place (and the place the bot died, if it was somewhere else). */
    died(account, combatLevel, task, diedAt) {
      const lessons = [...lessonsOf(task), ...(diedAt ? [`area:${diedAt[0] >> 5},${diedAt[1] >> 5},${diedAt[2]}`] : [])];
      learn(account, bandOf(combatLevel), lessons, REWARD.death);
    },
    /** How much the planner should favour a place or a job there: below 1 where it went badly, above 1 where it went well. */
    factor(account, combatLevel, lessons) {
      const band = bandOf(combatLevel);
      let total = 0;
      for (const lesson of lessons) total += value(account, lesson, band);
      return Math.min(CEILING, Math.max(FLOOR, Math.exp(SHARPNESS * total)));
    },
    /** Whether what's been learned of somewhere (no safe way, deaths) says to leave it out at this level for now. */
    avoid(account, combatLevel, lesson) {
      return value(account, lesson, bandOf(combatLevel)) <= -0.9;
    },
    /** Whether somewhere has killed this bot (or others at its level) often enough to keep away from it for now. */
    deadly(account, combatLevel, lesson) {
      return value(account, lesson, bandOf(combatLevel)) <= -1.5;
    },
    lessonsOf,
    shared,
  };
}

module.exports = { createLearning, bandOf, lessonsOf, REWARD };
