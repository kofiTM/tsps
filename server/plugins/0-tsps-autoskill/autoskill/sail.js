"use strict";
// Sailing (members): salvaging from the player's boat, as it's trained. The player sails to a shipwreck site themself
// (the steering is theirs); there, the boat's salvaging hook nearest a raised wreck is deployed (Sailing's own reel-in:
// its level, chance and XP a salvage), and once the inventory is full the salvage is sorted at the boat's salvaging
// station (Sort-salvage, the loot it finds), and the hook deployed again, for as long as a raised wreck is within a hook's
// reach. A salvaged wreck sinks in its time and another of the site's rises, perhaps out of reach: then the run ends and
// sailing on is the player's. From tsps's own Sailing: the boat aboard (BoatManager), its deck's locs (its spec) at
// their deck tiles, each hook's place in the world (Salvaging's hookTile), the raised wrecks (Shipwrecks).
const path = require("node:path");

const pluginFile = (...parts) => require(path.join(__dirname, "..", "..", ...parts));
const STATION = "Salvaging station";

function createSailor({ core }) {
  const { ObjectDefinition, Skill } = core;
  const members = core.WorldDefinition?.isMembersWorld?.() !== false;
  let modules;
  const load = () => {
    if (modules === undefined) {
      try {
        modules = members && core.BoatManager ? {
          Salvaging: pluginFile("skills", "sailing", "Salvaging.Sailing"),
          Wrecks: pluginFile("skills", "sailing", "Shipwrecks.Salvaging"),
          Content: pluginFile("skills", "sailing", "SailingContent.Sailing"),
        } : null;
      } catch (error) {
        console.warn(`[tsps-autoskill] no sailing: ${error?.message ?? error}`);
        modules = null;
      }
    }
    return modules;
  };
  const boatOf = (player) => core.BoatManager?.getBoatAboard?.(player) ?? null;

  /** The boat's deck locs: { id, x, y (the deck tile a click names), name, actions, loc }. */
  function deck(player, boat) {
    return (core.BoatManager.getSpec(boat)?.locs ?? []).filter((loc) => loc.shape === 10).map((loc) => {
      const definition = ObjectDefinition.forPlayer(loc.id, player);
      return { id: loc.id, x: boat.deckBaseX + loc.x, y: boat.deckBaseY + loc.y, name: definition?.getName?.() ?? "",
        actions: (definition?.getInteractions?.() ?? []).filter(Boolean), loc };
    });
  }

  /** The hooks with a raised wreck in reach, the nearest first: { hook, wreck, type }. */
  function hooksInReach(player) {
    const m = load();
    const boat = boatOf(player);
    if (!m || !boat) return [];
    const reach = m.Salvaging.HOOK_RANGE ?? 8;
    return deck(player, boat).filter((each) => m.Salvaging.hookTierOf(each.name) >= 0 && each.actions[0] === "Deploy").map((hook) => {
      const at = m.Salvaging.hookTile(boat, hook.loc);
      const wreck = m.Wrecks.raisedWreckNear(at.x, at.y, at.level, reach);
      return wreck ? { hook, wreck, type: m.Wrecks.wreckType(wreck.type), distance: m.Wrecks.distanceTo(wreck, at.x, at.y) } : null;
    }).filter(Boolean).sort((a, b) => a.distance - b.distance);
  }
  /** The boat's salvaging station, or null. */
  const stationOf = (player) => {
    const boat = boatOf(player);
    return boat ? deck(player, boat).find((each) => each.name === STATION && each.actions.includes("Sort-salvage")) ?? null : null;
  };
  /** Every salvage there is (Sailing's sorting table), by item id. */
  const salvageIds = () => {
    try { return new Set(Object.keys(load()?.Content.content().salvage.salvage ?? {}).map(Number)); } catch { return new Set(); }
  };
  const salvageCarried = (player) => {
    const ids = salvageIds();
    return player.getInventory().getItems().reduce((sum, item) => sum + (item && ids.has(item.getId()) ? item.getAmount() : 0), 0);
  };

  /** The Gather kind: salvaging the wrecks in reach. */
  const kind = () => ({
    skill: "Sailing", label: "Salvaging: Search shipwrecks", detail: "", countless: true, doing: "salvaging shipwrecks", level: 1,
    produces: [...salvageIds()], salvage: true, active: () => false,
    // On a boat, at the level of the wreck in reach; with none in reach, the run sorts what it has and ends (its step).
    unavailable: (player) => {
      if (!boatOf(player)) return "Not on a boat";
      const reach = hooksInReach(player);
      const needed = reach[0]?.type?.level ?? 1;
      return player.getSkillManager().getCurrentLevel(Skill.SAILING) < needed ? `Needs Sailing ${needed}` : null;
    },
    hooks: (player) => hooksInReach(player),
    station: (player) => stationOf(player),
    salvageCarried: (player) => salvageCarried(player),
  });

  return {
    available: () => Boolean(load()), kind,
    /** The row for a player on a boat with a wreck in reach, or null. */
    row: (player) => {
      if (!load() || !boatOf(player)) return null;
      const reach = hooksInReach(player);
      return reach.length ? { detail: `${reach[0].type?.name ?? "Shipwreck"}, Sailing ${reach[0].type?.level ?? 1}` } : null;
    },
    seams: () => {
      const m = load();
      return { sailing: !members || Boolean(m && typeof m.Salvaging.hookTile === "function" && typeof m.Salvaging.hookTierOf === "function"
        && typeof m.Wrecks.raisedWreckNear === "function" && typeof core.BoatManager?.getBoatAboard === "function" && typeof core.BoatManager?.getSpec === "function") };
    },
  };
}

module.exports = { createSailor };
