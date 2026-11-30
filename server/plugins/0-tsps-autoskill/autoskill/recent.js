"use strict";
// Recent runs (his ask 11-13): where the player last auto-skilled, kept with them, so the full window's skill column can
// offer to go back to it from afar ("at the bank, I now need to run close for the mob I'm usually killing to appear").
// A run is recorded as it starts (gathering or fighting): what it did (its picks and
// shares), where (where it started), and the bank it used. The same picks started again within RECENT_SAME_TILES of a
// place kept, or by the same town on the same floor, move it to the front, newest first, never twice. The window lists the ones away from where the player stands as rows of their own ("Cows,
// by Lumbridge", "51 tiles north-east"); ticked and started, the player walks there (the travel planner's route, as
// the banks window's walk) and the run starts on arriving.
const { chebyshev, tileOf, direction, above, underground } = require("./scan");

const RECENT_ATTRIBUTE = "autoskill:recent";
const RECENT_KEEP = 6;
const RECENT_SAME_TILES = 20;
// Kinds tied to where the player is in a way a walk can't bring back (a house, a boat, a master's word).
const NOT_KEPT = /^(build|altar|salvage|slayer|rumour|farm:contract)/;

/** How far a recent run is, in the banks' words: "51 tiles north-east, underground", "upstairs". */
function detailOf(entry, tiles, here) {
  const floor = underground(entry.at) !== underground(here) ? (underground(here) ? ", above ground" : ", underground")
    : entry.at.z > here.z ? ", upstairs" : entry.at.z < here.z ? ", downstairs" : "";
  if (tiles === 0) return floor ? floor.slice(2) : "here";
  return `${tiles} ${tiles === 1 ? "tile" : "tiles"} ${direction(above(here), above(entry.at))}${floor}`;
}

function createRecent({ api, scanner, settings }) {
  api.persistAttribute(RECENT_ATTRIBUTE, []);

  const saved = (player) => {
    const list = player.getAttribute(RECENT_ATTRIBUTE);
    return Array.isArray(list) ? list.filter((each) => each && Array.isArray(each.picks) && each.picks.length && each.at) : [];
  };
  const keys = (entry) => entry.picks.map((pick) => pick.key).sort().join("|");
  const same = (a, b) => keys(a) === keys(b) && a.at.z === b.at.z && underground(a.at) === underground(b.at)
    && (chebyshev(a.at, b.at) <= RECENT_SAME_TILES || (Boolean(a.town) && a.town === b.town));

  /** A run starting at `home` with `plan` ({ picks, whenFull }), kept at the front of the player's recent runs. */
  function record(player, plan, home) {
    const picks = (plan.picks ?? []).filter((pick) => !NOT_KEPT.test(pick.key))
      .map((pick) => ({ key: pick.key, label: pick.label, weight: pick.weight ?? 1 }));
    if (picks.length === 0 || picks.length !== (plan.picks ?? []).length) return;
    const doing = picks.map((pick) => scanner.kindOf(player, pick.key)?.doing ?? pick.label.toLowerCase());
    const bank = plan.bank?.key && plan.bank?.at
      ? { key: String(plan.bank.key), name: String(plan.bank.name ?? "Bank"), at: { ...plan.bank.at } } : null;
    const entry = {
      picks, at: { x: home.x, y: home.y, z: home.z }, whenFull: String(plan.whenFull ?? "stop"), bank,
      killClosest: plan.killClosest === true && picks.every((pick) => pick.key.startsWith("fight:")),
      town: scanner.townNear?.(home)?.name ?? null, doing: doing.join(" and "),
    };
    player.setAttribute(RECENT_ATTRIBUTE, [entry, ...saved(player).filter((each) => !same(each, entry))].slice(0, RECENT_KEEP));
  }

  /**
   * The windows' rows for the recent runs: { key, label, detail, available, reason, recent }, the latest first. The
   * Auto-skill window (atlas-window.js) lists them all (`nearby`), the one just done where the player stands too ("here");
   * the window of what's around (window.js) only those away from the player (another floor, or further than it looks),
   * as what's near is its own rows. The Auto-skill window used to get only those too, so the run the player had just
   * done, where they still stood, was never in its Recent (his 11-23 report: Draynor's willows missing).
   */
  function rows(player, { nearby = false } = {}) {
    const here = tileOf(player.getLocation());
    // How far, as the banks are measured: an underground tile (y + 6400) reckoned from the land above it, or a run in
    // the sewers read as thousands of tiles away (his 11-13 screenshot: "Skeletons, 6251 tiles north-east").
    const elsewhere = (entry) => entry.at.z !== here.z || underground(entry.at) !== underground(here)
      || chebyshev(above(entry.at), above(here)) > settings.scanRadius;
    return saved(player).map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => nearby || elsewhere(entry))
      .map(({ entry, index }) => {
        // One name a kind: two rows of the same monster were listed as "Skeletons, Skeletons" (his 11-13 screenshot).
        const kinds = entry.picks.map((pick) => scanner.kindOf(player, pick.key));
        const names = [...new Set(entry.picks.map((pick, i) => kinds[i]?.label ?? pick.label))].join(", ");
        const tiles = chebyshev(above(entry.at), above(here));
        const why = kinds.map((kind) => kind ? kind.unavailable(player) : "it's not known any more").find(Boolean);
        return {
          key: `recent:${index}:${entry.at.x},${entry.at.y},${entry.at.z}`,
          label: entry.town ? `${names}, by ${entry.town}` : names,
          detail: detailOf(entry, tiles, here),
          available: !why, reason: why ?? null, recent: entry, skill: "Recent",
        };
      });
  }

  return { record, rows };
}

module.exports = { createRecent };
