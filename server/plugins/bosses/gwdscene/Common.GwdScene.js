/**
 * God Wars story scenes - shared state and helpers. Each scene is a json timeline in ./data/
 * (read again on every ::gwdscene1, or ::gwdreload). Npc attack/block/death animations default to
 * data/definitions/npc-combat-defs.json; a scene's own `anims` table overrides them.
 */
const fs = require("fs");
const path = require("path");

const DATA_DIR = path.join(__dirname, "data");
const COMBAT_DEFS = path.join(process.cwd(), "data", "definitions", "npc-combat-defs.json");

let api = null;
let core = null;
const scenes = new Map();
let combatAnims = {};

function init(pluginApi) {
  api = pluginApi;
  core = pluginApi.core;
  reload();
}

/** Reads every data/*.json again. False (old data kept for that file) if one doesn't parse. */
function reload() {
  let ok = true;
  for (const file of fs.readdirSync(DATA_DIR).filter((f) => f.endsWith(".json"))) {
    try {
      scenes.set(path.basename(file, ".json"), JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), "utf8")));
    } catch (e) {
      ok = false;
      console.warn(`[gwdscene] ${file}:`, e?.message ?? e);
    }
  }
  try {
    combatAnims = JSON.parse(fs.readFileSync(COMBAT_DEFS, "utf8")).npcs ?? {};
  } catch (e) {
    console.warn("[gwdscene] npc-combat-defs.json:", e?.message ?? e);
  }
  return ok;
}

/** An npc's attack / block / death animation: the scene's table, then the combat defs. */
function anim(scene, npcId, role) {
  const own = scene?.anims?.[String(npcId)]?.[role];
  if (Number.isInteger(own)) return own;
  const def = combatAnims[String(npcId)]?.anims?.[role];
  return Number.isInteger(def) ? def : null;
}

/** Runs `action` `ticks` ticks from now (at least one). */
function later(ticks, action) {
  core.TaskManager.submit(new (class extends core.Task {
    constructor() { super(Math.max(1, ticks), null, false); }
    execute() { this.stop(); try { action(); } catch (e) { console.error("[gwdscene]", e); } }
  })());
}

/** Runs `step` every tick until it returns true. */
function everyTick(step) {
  core.TaskManager.submit(new (class extends core.Task {
    constructor() { super(1, null, false); }
    execute() {
      let done = true;
      try { done = step() === true; } catch (e) { console.error("[gwdscene]", e); }
      if (done) this.stop();
    }
  })());
}

module.exports = {
  init, reload, anim, later, everyTick,
  scene: (name) => scenes.get(name) ?? null,
  get api() { return api; },
  get core() { return core; },
};
