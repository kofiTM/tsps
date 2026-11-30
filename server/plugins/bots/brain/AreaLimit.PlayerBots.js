"use strict";

/**
 * Server custom (kofi, 2026-11-22): an optional per-bot "where may I go" test.
 * A bot with a limit only picks training clusters, fishing spots, shops, trees,
 * rocks, banks, furnaces and ranges whose tile passes it (progressive bots: F2P
 * land only). Bots without one are unaffected.
 */
const LIMITS = new WeakMap();

/** `test(x, y, z)` -> true when the tile is allowed; null removes the limit. */
function setAreaLimit(player, test) {
  if (!player) return;
  if (typeof test === "function") LIMITS.set(player, test);
  else LIMITS.delete(player);
}

function allowedAt(player, x, y, z = 0) {
  const test = player ? LIMITS.get(player) : null;
  return !test || test(x, y, z) === true;
}

/** Keeps the clusters/spots ({ x, y, z }) a bot may go to. */
function filterAllowed(player, list) {
  const test = player ? LIMITS.get(player) : null;
  return test ? list.filter((entry) => test(entry.x, entry.y, entry.z ?? 0) === true) : list;
}

/** Object search with every bot's limit applied (findCandidatesByIds, findNearestIndexedLocation). */
function limitObjectSearch(search) {
  if (!search) return search;
  const limited = Object.create(search);
  limited.findCandidatesByIds = (player, ids, options) => {
    const found = search.findCandidatesByIds?.(player, ids, options) ?? [];
    if (!LIMITS.has(player)) return found;
    return found.filter((object) => {
      const at = object?.getLocation?.();
      return !at || allowedAt(player, at.getX(), at.getY(), at.getZ());
    });
  };
  limited.findNearestIndexedLocation = (player, ids, options = {}) => {
    if (!LIMITS.has(player)) return search.findNearestIndexedLocation?.(player, ids, options) ?? null;
    const accept = options.accept;
    return search.findNearestIndexedLocation?.(player, ids, {
      ...options,
      accept: (id, x, y, z) => allowedAt(player, x, y, z) && (accept ? accept(id, x, y, z) !== false : true),
    }) ?? null;
  };
  return limited;
}

/**
 * Server custom (kofi, 2026-11-23): the bot's limit as `{ key, test(x, y) }` for the long-route planner,
 * or null. `key` groups bots with the same limit (test.limitKey(), e.g. "f2p"/"members"), so they share
 * planned routes; a route planned round off-limits land is never handed to an unlimited bot, or back.
 */
function routeLimitFor(player) {
  const test = player ? LIMITS.get(player) : null;
  if (!test) return null;
  const key = typeof test.limitKey === "function" ? String(test.limitKey()) : "limited";
  return { key, test: (x, y, z = 0) => test(x, y, z) === true };
}

module.exports = { setAreaLimit, allowedAt, filterAllowed, limitObjectSearch, routeLimitFor };
