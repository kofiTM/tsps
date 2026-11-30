"use strict";
// Server custom (kofi, 2026-11-28 00:02: "add the trips to the player auto-bossing, use it the same as auto skill and
// lets start implementing that aswell"): Auto-bossing's trips. A trip takes a player, or a bot, to the way in to a
// boss's lair: the same walk Auto-skill makes to a bank or back to a job (driver.walkTo: the route planner's doors,
// stairs, ladders, boats, spirit trees, fairy rings and the walker's own teleports; free, and any click of a player's
// stops it). Where each boss's trip ends is `at` in ../data/bosses.json; a boss with none has no trip yet, and the
// Wilderness bosses (`wild`) have none for now.
//
//   A player   the Auto-bossing window's Go there (bossWindow.js), or ::autoboss <boss>.
//   A bot      "autoboss:managed-trip" { player, action, boss }, used as "autoskill:managed-work" is:
//                action "start"  boss: a key or a name. Answers reason (why not; null once it is off) and running.
//                action "query"  running, and when it has ended reason: "You've reached <boss> (<where>)." or
//                                "You stop walking: <why>".
//                action "stop"   ends it.
//                action "list"   (no player needed) bosses: [{ key, name, kind, where, wild, at }].
//
// What a trip is not, yet: the requirements, the gear and supplies, the fight, the banking and the loot. Those are the
// rest of Auto-bossing (HANDOFF-autobossing-2026-11-28.md in the project folder). Nothing here reads or changes
// anything of Auto-skill's own: it only calls the walk.

const BOSSES = (() => {
  try { return require("../data/bosses.json").bosses ?? []; } catch { return []; }
})();
// How near the walk has to end (tiles): the way in is a door, a gate, a boat or a cave mouth.
const REACH = 3;
const slug = (name) => String(name ?? "").toLowerCase().replace(/'/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/** `walkTo(player, place, options)`, `managed(player)`, `managedOutcome(player)`, `stop(player)`: the Auto-skill driver's. */
function createBossTrips({ walkTo, managed, managedOutcome, stop }) {
  const rows = BOSSES.map((boss) => ({ ...boss, key: boss.key ?? slug(boss.name) }));
  const byKey = new Map(rows.map((boss) => [boss.key, boss]));
  /** A boss by its key or its name (any case; "The" may be left off). */
  function find(which) {
    if (which && typeof which === "object") return which;
    const text = String(which ?? "").trim().toLowerCase();
    if (!text) return null;
    return byKey.get(text) ?? byKey.get(slug(text)) ?? rows.find((boss) => boss.name.toLowerCase() === text || boss.name.toLowerCase().replace(/^the /, "") === text)
      ?? rows.find((boss) => boss.name.toLowerCase().startsWith(text)) ?? null;
  }
  const placeOf = (boss) => (Array.isArray(boss?.at) && boss.at.length >= 2 && boss.at.every(Number.isInteger)
    ? { x: boss.at[0], y: boss.at[1], z: boss.at[2] ?? 0 } : null);
  const nameOf = (boss) => (boss.where ? `${boss.name} (${boss.where})` : boss.name);
  /** Why there is no trip to this boss, or null. */
  function whyNot(boss) {
    if (!boss) return "That boss isn't on the list.";
    if (boss.wild === true) return `${boss.name} is in the Wilderness: Auto-bossing doesn't go there yet.`;
    if (!placeOf(boss)) return `The way to ${boss.name} isn't set up yet.`;
    return null;
  }
  /** Sets the player off to the boss (a bot: `managed`, so its brain can query and stop it). Why not, or null once they're off. */
  function start(player, which, { managed: asBot = false } = {}) {
    const boss = find(which);
    const refused = whyNot(boss);
    if (refused) return refused;
    return walkTo(player, { name: nameOf(boss), at: placeOf(boss) }, asBot ? { managed: true, reach: REACH } : { reach: REACH }) ?? null;
  }
  /** "autoboss:managed-trip": a bot's trip, as "autoskill:managed-work" runs a bot's work. */
  function onManaged(request) {
    if (!request) return;
    if (request.action === "list") {
      request.bosses = rows.map((boss) => ({ key: boss.key, name: boss.name, kind: boss.kind, where: boss.where ?? null, wild: boss.wild === true,
        at: placeOf(boss) ? [...boss.at] : null }));
      return;
    }
    const { player, action } = request;
    if (player?.isPlayerBot?.() !== true) return;
    if (action === "start") request.reason = start(player, request.boss, { managed: true });
    if (action === "stop" && managed(player)) stop(player);
    request.running = managed(player);
    if (action === "query") request.reason = managedOutcome(player);
  }
  return { rows, find, placeOf, nameOf, whyNot, start, onManaged, REACH };
}

module.exports = { createBossTrips, slug };
