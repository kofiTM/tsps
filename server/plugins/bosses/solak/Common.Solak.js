/**
 * Solak, Guardian of the Grove as RS3 has him (::solak): ids, the arena's coordinates and small helpers.
 *
 * His model, animations and NPC rows were ported by Creator Studio (recipes/solak.json, solak-lasher.json,
 * solak-rootling.json, solak-core.json); the arena by recipes/solak-arena.json (RS3 map square 6464 -> game map
 * square 8517). The fight is the RS3 950 server's (Ataraxia950: Native950SolakRun, Native950SolakEncounter,
 * Native950SolakActors). Tiles are the arena's own, as RS3's: RS3 x - 4096, y - 3200; [31, 25] is the middle.
 *
 * RS3 runs this fight on three planes of one map square: the grove (plane 0), the air round the Anima storm
 * (plane 1) and Solak's mind (plane 2). All three look like the grove: what differs is who can see whom. The game
 * client draws every plane above the one you stand on, so three planes here would be three groves drawn through
 * one another. Instead the instance holds three copies of the square side by side, 128 tiles apart, far enough
 * that nothing in one is ever sent to a player in another: "ground", "air" and "mind".
 */
const fs = require("fs");
const path = require("path");

const REGION_ID = 8517;
const REGION = { chunkX: 264, chunkY: 552, width: 8, height: 8 };
const BUNDLE = "solak-arena";
const SIZE = 3;
/** The instance is 24 x 24 chunks; each realm is the whole square, copied at this tile offset. */
const GRID_CHUNKS = 24;
const REALMS = { ground: [0, 0], mind: [128, 0], air: [0, 128] };

let api = null;
let core = null;
let data = null;
let objects = {};
let anchors = new Set();

/** Nex's shared helpers (shouts, projectiles, styled hits): plugins/bosses/nex/Common.Nex.js. */
const Nex = () => {
  const common = require("../nex/Common.Nex");
  if (!common.core && api) common.init(api);
  return common;
};

function init(pluginApi) {
  api = pluginApi;
  core = pluginApi.core;
  data = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "solak.json"), "utf8"));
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

/**
 * Arena tiles on which a standing piece of the grove's scenery is anchored (fourteen of them can be walked on). The
 * game keeps one object of a shape in a tile's slot, and in a private copy of a map square the client hides the
 * scenery piece anchored on a tile for good once an object of the fight's is put there. The list is written by the
 * area port beside the fight's data (recipes/solak-arena.json: "anchorsFile"); Arena.place() keeps off these tiles.
 */
function loadAnchors() {
  try { setAnchors(JSON.parse(fs.readFileSync(path.join(__dirname, "data", "scenery-anchors.json"), "utf8")).tiles ?? []); }
  catch (e) { anchors = new Set(); console.warn("[solak] no list of scenery anchors (" + (e?.code ?? e?.message ?? e) + "): a mark of the fight's may hide a piece of the grove"); }
  return anchors.size;
}
function setAnchors(list) { anchors = new Set(list.map(([x, y]) => x + "," + y)); }
const anchored = ([x, y]) => anchors.has(x + "," + y);

/** Runs `action` `ticks` ticks from now (at least one). */
function later(ticks, action) {
  core.TaskManager.submit(new (class extends core.Task {
    constructor() { super(Math.max(1, ticks), null, false); }
    execute() { this.stop(); try { action(); } catch (e) { console.error("[solak]", e); } }
  })());
}

const randomInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const pick = (list) => list[Math.floor(Math.random() * list.length)];
/** RS3 life points of damage as hitpoints: a hundredth, and what is left over is a chance of one more. */
function hp(lifePoints) {
  const v = lifePoints / 100, whole = Math.floor(v);
  return whole + (Math.random() < v - whole ? 1 : 0);
}
/** RS3 life points of an NPC's health as hitpoints (at least one). */
const health = (lifePoints) => Math.max(1, Math.round(lifePoints / 100));
const distance = ([ax, ay], [bx, by]) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));
/** Inside the arena's own bounds (RS3's "inside": x 8 to 54, y 6 to 43). */
function inside([x, y]) {
  const [x0, y0, x1, y1] = data.tiles.inside;
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}
/** "north-east", "south", "beneath": where `to` lies from `from` (the seed's warning). */
function direction(from, to) {
  const y = to[1] > from[1] ? "north" : to[1] < from[1] ? "south" : "", x = to[0] > from[0] ? "east" : to[0] < from[0] ? "west" : "";
  return y ? (x ? y + "-" + x : y) : x || "beneath";
}

module.exports = {
  init, loadBundle, loadAnchors, setAnchors, anchored, later, randomInt, pick, hp, health, distance, inside, direction, Nex,
  REGION_ID, REGION, BUNDLE, SIZE, GRID_CHUNKS, REALMS,
  get api() { return api; },
  get core() { return core; },
  get data() { return data; },
  get objects() { return objects; },
};
