"use strict";
// Server custom (kofi, 2026-11-24): the Gemstone Crab (plugins/bosses/GemstoneCrab.plugin.js) as Auto-skill's AFK combat
// training, in any combat style (the run's "train as"). The crab is a ten-minute timer at one of three mines in the
// Tlati Rainforest: it never dies of its hits, it burrows when its time's up, leaves a shell its top 16 damage dealers
// may mine once each for three uncut gems, and rises at another mine. Each mine's cave (Crawl-through) leads to the mine
// it's at now, or rises at next. So a run attacks it, mines the shell when it may (with a pickaxe and room), crawls
// through the nearest cave once it's gone, and attacks it again. From further off it walks to the crab's mine (the
// route planner flies by quetzal across Varlamore when the player has Renu).
const path = require("node:path");

const pluginFile = (...parts) => require(path.join(__dirname, "..", "..", ...parts));

const KEY = "gemcrab:train";
const CRAB = 14779;
const SHELL = 14780;
const CAVE = 57631;

function createGemCrab({ core }) {
  const members = core.WorldDefinition?.isMembersWorld?.() !== false;
  let module;
  const load = () => {
    if (module === undefined) {
      try {
        module = members ? pluginFile("bosses", "GemstoneCrab.plugin")?._test ?? null : null;
      } catch (error) {
        console.warn(`[tsps-autoskill] no Gemstone Crab: ${error?.message ?? error}`);
        module = null;
      }
    }
    return module;
  };
  const spots = () => load()?.SPOTS ?? [];
  const state = () => load()?.state ?? null;
  const optionIndex = (npcId, option) => {
    const actions = core.NpcDefinition?.forId?.(npcId)?.getActions?.() ?? [];
    const index = [...actions].findIndex((each) => String(each ?? "").toLowerCase() === option.toLowerCase());
    return index >= 0 ? index + 1 : null;
  };
  /** The crab, up and fightable, or null. */
  const crab = () => {
    const s = state();
    const npc = s?.crab;
    return npc && !s.burrow && npc.isRegistered?.() !== false ? npc : null;
  };
  /** The mine it's at now, or rises at next (as its caves lead). -1 when neither is known yet. */
  const targetSpot = () => {
    const s = state();
    if (!s) return -1;
    return crab() ? s.spot : (Number.isInteger(s.nextSpot) && s.nextSpot >= 0 ? s.nextSpot : -1);
  };
  return {
    KEY, CRAB, SHELL, CAVE,
    available: () => Boolean(load()),
    spots, state, crab, targetSpot,
    attackClick: () => optionIndex(CRAB, "Attack") ?? 2,
    mineClick: () => 1,
    /** The mine whose cave is within `radius` of `tile`, or -1. */
    caveNear: (tile, radius) => spots().findIndex((spot) => Math.max(Math.abs(spot.cave[0] - tile.x), Math.abs(spot.cave[1] - tile.y)) <= radius),
    /** The mine whose area `tile` is in, or -1. */
    spotAt: (tile) => spots().findIndex(({ area }) => tile.z === 0 && tile.x >= area.minX && tile.x <= area.maxX && tile.y >= area.minY && tile.y <= area.maxY),
    worldSites: () => spots().map(({ exit: [x, y] }) => ({ x, y, z: 0, key: KEY, name: "Tlati Rainforest (Gemstone Crab)" })),
  };
}

module.exports = { createGemCrab, KEY: "gemcrab:train" };
