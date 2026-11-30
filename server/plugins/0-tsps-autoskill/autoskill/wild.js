"use strict";
// The Wilderness (his call, 11-08: kept out, with PKers about in his world). Nothing in it is offered to gather (its
// Agility course, rocks, trees, fishing spots, hunting grounds, a star landed there), and no bank, station or altar in it
// is used, unless the settings' `wildernessSkilling` is true: the code for it all stays, that setting turns it on.
// Fighting there stays out either way (scan.js's fightable, the Slayer walk's spawns).
//
// Watchdog for the progressive bots (kofi, 2026-11-27 22:00 and 22:30: "completely open the wilderness to all progress
// bots"; asked whether for bots only or for players too, he chose bots only): with the settings' `wildernessBots` true a
// player bot is let into the Wilderness for skilling, its stations and its fights, whatever `wildernessSkilling` says.
// A Hardcore Ironman bot is not (a death there wipes it). For a person nothing changes: every function here takes the
// player last, and with no player, or a player who is not a bot, it answers exactly as it did before.
function createWild({ core, settings }) {
  /** A bot the Wilderness is open to (never a person). */
  const bot = (player = null) => settings.wildernessBots === true && Boolean(player) && player.isPlayerBot?.() === true
    && !/hardcore/.test(String(player.getAttribute?.("ironman:mode") ?? ""));
  const allowed = (player = null) => settings.wildernessSkilling === true || bot(player);
  /** Whether the box `radius` about `around` touches the Wilderness while it's kept out (else no tile needs asking). */
  const near = (around, radius, player = null) => !allowed(player) && Boolean(core.Wilderness?.intersectsArea?.(
    around.x - radius, around.x + radius, around.y - radius, around.y + radius, around.z));
  /** Whether a tile ({ x, y, z }) or a Location is in the Wilderness while it's kept out (its safe spots aren't). */
  const out = (where, player = null) => {
    if (allowed(player) || !where) return false;
    const location = typeof where.getX === "function" ? where : new core.Location(where.x, where.y, where.z ?? 0);
    return Boolean(core.Wilderness?.isInLocation?.(location));
  };
  return { allowed, near, out, bot };
}

module.exports = { createWild };
