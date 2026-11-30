/**
 * Nex, Angel of Death as RS3 has her (::aod3): ids, the arena's coordinates and small helpers.
 *
 * Her model, animations and NPC row were ported by Creator Studio (recipes/aod3.json); the arena by
 * recipes/aod3-arena.json (RS3 map square 3628 -> game map square 8515). The fight is the RS3 950 server's
 * (Ataraxia950, activities/aod). Arena coordinates are region-local, as RS3's: [32, 32] is the middle.
 * This is separate from the owner's own Angel of Death (::aod, plugins/bosses/aod): nothing here touches it.
 */
const fs = require("fs");
const path = require("path");

const BOSS = 60000;                       // "Nex, Angel of Death" (custom-definitions.json), 3x3
const SIZE = 3;
const REGION_ID = 8515;
const REGION = { chunkX: 264, chunkY: 536, width: 8, height: 8 };
const BUNDLE = "aod3-arena";
const CENTRE = [32, 32];
const PLAYER_START = [32, 22];
const SHARD_AT = [32, 35];
const WALK = { min: 15, max: 49 };
const CORNERS = { ne: [51, 51], nw: [13, 51], se: [51, 13], sw: [13, 13] };
/** The element of each quadrant: its pillar, its amalgamation, its Praesul, its crystal. */
const ELEMENT_OF = { ne: "ice", nw: "blood", sw: "smoke", se: "shadow" };
const QUADRANT_OF = { ice: "ne", blood: "nw", smoke: "sw", shadow: "se" };
const AMALGAMATION_AT = { ne: [37, 37], nw: [27, 37], sw: [27, 27], se: [37, 27] };
const PRAESUL_AT = { ne: [42, 42], nw: [22, 42], sw: [22, 22], se: [42, 22] };
const REAVER_AT = PRAESUL_AT;
const PILLAR_AT = { blood: [12, 50], ice: [50, 50], smoke: [12, 12], shadow: [50, 12] };   // RS3's own placements (3x3)
/** Her animations (custom-seqs.json), each one RS3's own. */
const ANIM = { stand: 60500, walk: 60501, block: 60502, traps: 60503, magic: 60504, virus: 60505, melee: 60506,
  arrive: 60507, leave: 60508, land: 60509, charge: 60510, smoke: 60511, death: 60512, orbs: 60513 };

let api = null;
let core = null;
let data = null;
let objects = {};

/** Nex's shared helpers (shouts, projectiles, styled hits): plugins/bosses/nex/Common.Nex.js. */
const Nex = () => {
  const common = require("../nex/Common.Nex");
  if (!common.core && api) common.init(api);
  return common;
};

function init(pluginApi) {
  api = pluginApi;
  core = pluginApi.core;
  data = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "aod3.json"), "utf8"));
}

/** The arena's object bundle; fills `objects` (symbol -> object id) for what the fight puts down itself. */
function loadBundle() {
  const file = path.resolve(process.cwd(), "data", "definitions", BUNDLE + ".json");
  const bundle = JSON.parse(fs.readFileSync(file, "utf8"));
  const found = {}, prefix = BUNDLE.replace(/[^a-zA-Z0-9_]/g, "_") + "_";   // symbols hold letters, digits and "_" only
  for (const row of bundle.definitions ?? []) {
    if (row.kind === "loc" && String(row.symbol).startsWith(prefix)) found[row.symbol.slice(prefix.length)] = row.id;
  }
  objects = found;
  return bundle;
}

/** Runs `action` `ticks` ticks from now (at least one). */
function later(ticks, action) {
  core.TaskManager.submit(new (class extends core.Task {
    constructor() { super(Math.max(1, ticks), null, false); }
    execute() { this.stop(); try { action(); } catch (e) { console.error("[aod3]", e); } }
  })());
}

const randomInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const pick = (list) => list[Math.floor(Math.random() * list.length)];
/** RS3 life points as hitpoints: a hundredth, and what is left over is a chance of one more (37 = 0, or 1 about a third of the time). */
function hp(lifePoints) {
  const v = lifePoints / 100, whole = Math.floor(v);
  return whole + (Math.random() < v - whole ? 1 : 0);
}
/** Which quadrant an arena tile is in, or null on the cross between them. */
function quadrantOf([x, y]) {
  if (x === CENTRE[0] || y === CENTRE[1]) return null;
  return (y > CENTRE[1] ? "n" : "s") + (x > CENTRE[0] ? "e" : "w");
}
const insideWalk = ([x, y]) => x >= WALK.min && x <= WALK.max && y >= WALK.min && y <= WALK.max;
const distance = ([ax, ay], [bx, by]) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));

module.exports = {
  init, loadBundle, later, randomInt, pick, hp, quadrantOf, insideWalk, distance, Nex,
  BOSS, SIZE, REGION_ID, REGION, BUNDLE, CENTRE, PLAYER_START, SHARD_AT, WALK, CORNERS, ELEMENT_OF, QUADRANT_OF,
  AMALGAMATION_AT, PRAESUL_AT, REAVER_AT, PILLAR_AT, ANIM,
  get api() { return api; },
  get core() { return core; },
  get data() { return data; },
  get objects() { return objects; },
};
