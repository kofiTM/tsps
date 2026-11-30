"use strict";

/**
 * Group Ironman team chores in the Living World background (server custom, kofi, 2026-11-25).
 *
 * Kofi: "have living bots, especially group ironman, have 1 or 2 occasionally go around collecting resources: snape
 * grass, secondaries for herbs; flax to spin into bowstrings; gem mining and crafting jewellery, enchanted for
 * teleports; hides, tanned and made into d'hide for each member of the team if they don't have Armadyl or Karil's".
 * Background only (on paper), as the rest of the Living World.
 *
 * A chore is one unit of a whole chain (data/living/team-chores.json): e.g. one ring of dueling = gold ore and a gem
 * mined, the bar smelted, the gem cut, the ring crafted, a cosmic rune crafted and the ring enchanted; one d'hide set =
 * six dragons killed, six hides tanned, body, chaps and vambraces crafted. `ticks` per unit covers all of it, walking
 * and banking included; `xp` per unit goes to each skill (builds' caps still hold: World's addXp); what it `makes`
 * goes on the account at its next login like any background gain, which for a team member is the team bank.
 *
 * Who: a background team member, now and then (`chance` at a job pick), at most `perTeam` members of a team at once,
 * only for chores its levels allow, and only while the team is short: the team bank (and what members wear and carry
 * while online) plus what members made in the background and haven't banked yet, under `stock` x team size. The d'hide
 * sets: while fewer of the team's members have a ranged body (Armadyl, Karil's, any d'hide body) than the team has
 * members, the best set its Crafting, Ranged and combat allow. Nothing is used up from the team bank (no tanning
 * fee, no runes taken): the chain makes its own.
 */

const fs = require("fs");
const path = require("path");

const DATA_PATH = path.join(__dirname, "..", "..", "data", "living", "team-chores.json");
const TICKS_PER_MINUTE = 100;
const EFFICIENCY = 0.85;

let TeamBank = null;
try {
  TeamBank = require("../../lib/TeamBank.PlayerBots");
} catch {
  TeamBank = null;
}

const rand = (low, high) => low + Math.random() * (high - low);

function createChores({ core, hub, log, allProfiles, levelOf, combatLevelOf, addXp, addItem }) {
  const itemId = (name) => {
    const id = core.ItemIdentifiers?.[name];
    return Number.isInteger(id) ? id : null;
  };
  let data = { chores: [] };
  try {
    data = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
  } catch (error) {
    log?.("living_chores_load_failed", { error: String(error?.message ?? error) });
  }
  const chance = Number(data.chance ?? 0.3);
  const perTeam = Math.max(1, Math.floor(Number(data.perTeam ?? 2)));
  const minutes = Array.isArray(data.minutes) ? data.minutes.map(Number) : [20, 40];
  const toIds = (record = {}) => {
    const out = [];
    for (const [name, amount] of Object.entries(record)) {
      const id = itemId(name);
      if (id === null) return null;
      out.push([id, Number(amount) || 0]);
    }
    return out;
  };
  const chores = [];
  for (const chore of data.chores ?? []) {
    const makes = toIds(chore.makes);
    const stock = toIds(chore.stock);
    if (!makes || !stock || !makes.length) {
      log?.("living_chore_skipped", { key: chore.key, why: "an item this server doesn't have" });
      continue;
    }
    chores.push({ ...chore, makes, stock, ticks: Math.max(1, Number(chore.ticks) || 1), weight: Number(chore.weight ?? 1) || 1 });
  }
  const rangedBodies = (data.rangedBodies ?? []).map(itemId).filter((id) => id !== null);

  const isGim = (profile) => String(profile?.mode ?? "").startsWith("group");
  const teamSize = (team) => Math.max(1, Number(hub.gimTeams?.find?.((entry) => entry.id === team)?.size ?? 1));
  const teammates = (team) => allProfiles().filter((profile) => isGim(profile) && profile.team === team);

  /** The team's copies of `id`: its bank (and what members online wear and carry), plus background gains not yet banked. */
  function teamHas(team, id) {
    let copies = 0;
    try {
      const bank = TeamBank?.bankFor?.(`team${team}`);
      if (bank) copies += TeamBank.teamCopies ? TeamBank.teamCopies(bank, id) : bank.getAmount(id);
    } catch {
      // the bank isn't loaded: pending gains only
    }
    for (const mate of teammates(team)) copies += Math.max(0, Number(mate.lw?.gain?.items?.[id]) || 0);
    return copies;
  }

  function meets(profile, needs = {}) {
    for (const [skill, level] of Object.entries(needs)) {
      const have = skill === "combat" ? Number(combatLevelOf(profile)) || 3 : levelOf(profile, skill);
      if (have < Number(level)) return false;
    }
    return true;
  }

  /** How short the team is for `chore`, 0 when it has enough (stock), or the members without a ranged body. */
  function shortage(profile, chore) {
    const size = teamSize(profile.team);
    if (chore.need === "rangedBody") {
      const bodies = rangedBodies.reduce((sum, id) => sum + teamHas(profile.team, id), 0);
      return Math.max(0, size - bodies);
    }
    let worst = 0;
    for (const [id, perMember] of chore.stock) {
      const wanted = perMember * size;
      const have = teamHas(profile.team, id);
      if (have < wanted) worst = Math.max(worst, (wanted - have) / Math.max(1, wanted));
    }
    return worst;
  }

  /** A chore for a background team member now (a `doing` for World's pickJob), or null. */
  function pick(profile, nowMs, { force = false, farm } = {}) {
    if (!isGim(profile) || profile.team == null || !chores.length) return null;
    // A focus team (Tick Perfect) does its chores twice as often, up to 3 members at once.
    const focus = hub.gimTeams?.find?.((entry) => entry.id === profile.team)?.focus === true;
    if (!force && Math.random() >= (focus ? Math.min(0.9, chance * 2) : chance)) return null;
    const busy = teammates(profile.team).filter((mate) => mate !== profile && mate.lw?.doing?.kind === "chore").length;
    if (busy >= (focus ? perTeam + 1 : perTeam)) return null;
    // D'hide: only the best set its levels allow.
    const sets = chores.filter((chore) => chore.need === "rangedBody" && meets(profile, chore.needs)).sort((a, b) => (b.tier ?? 0) - (a.tier ?? 0));
    const options = [];
    for (const chore of chores) {
      // A farming stint (Tick Perfect, Kofi 23:37) wants a farm chore; a gathering one anything else.
      if (farm !== undefined && Boolean(chore.farm) !== farm) continue;
      if (chore.need === "rangedBody" && chore !== sets[0]) continue;
      if (!meets(profile, chore.needs)) continue;
      const short = shortage(profile, chore);
      if (!(short > 0)) continue;
      options.push([chore, chore.weight * (0.5 + Math.min(1, short))]);
    }
    if (!options.length) return null;
    let roll = Math.random() * options.reduce((sum, [, weight]) => sum + weight, 0);
    const [chore] = options.find(([, weight]) => (roll -= weight) < 0) ?? options[0];
    return { kind: "chore", key: chore.key, label: chore.label, left: rand(minutes[0] ?? 20, minutes[1] ?? 40), startedAt: nowMs, xp: 0, units: 0 };
  }

  /** `used` minutes of a chore: units made, XP and the team's items. Returns the XP gained. */
  function work(profile, doing, used) {
    const chore = chores.find((entry) => entry.key === doing.key);
    if (!chore) {
      doing.left = 0;
      return 0;
    }
    const units = Math.floor(used * TICKS_PER_MINUTE / chore.ticks * EFFICIENCY + Math.random());
    if (units <= 0) return 0;
    let gained = 0;
    for (const [skill, xp] of Object.entries(chore.xp ?? {})) gained += addXp(profile, skill, Number(xp) * units) || 0;
    for (const [id, amount] of chore.makes) addItem(profile.lw, id, amount * units);
    doing.units = (doing.units ?? 0) + units;
    return gained;
  }

  /** What a finished chore made, for the feed and the bot's log. */
  function describe(doing) {
    const chore = chores.find((entry) => entry.key === doing.key);
    if (!chore || !(doing.units > 0)) return null;
    const what = chore.makes.map(([id, amount]) => {
      let name = `item ${id}`;
      try { name = core.ItemDefinition?.forId?.(id)?.getName?.() ?? name; } catch { /* id */ }
      return `${(amount * doing.units).toLocaleString("en-GB")} ${name}`;
    }).join(", ");
    return `${chore.label.replace(/^Team chore: /, "Team chore: ")} (${what} for the team bank)`;
  }

  log?.("living_chores_ready", { chores: chores.length });
  return { pick, work, describe, count: () => chores.length };
}

module.exports = { createChores };
