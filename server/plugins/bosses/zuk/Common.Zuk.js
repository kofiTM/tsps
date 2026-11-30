/**
 * TzKal-Zuk Unchained - shared state, the fight's data and small helpers (docs/zuk-unchained.md).
 *
 * A server-custom team fight against TzKal-Zuk outside the Inferno run, in a private copy of his
 * room (the Inferno's own coordinates, as the Inferno's runs do). data/zuk.json holds every number,
 * line and camera shot; it is read again on every ::zuk so the cutscene can be tuned without a restart.
 */
const fs = require("fs");
const path = require("path");

const DATA_FILE = path.join(__dirname, "data", "zuk.json");

let api = null;
let core = null;
let data = null;

function init(pluginApi) {
  api = pluginApi;
  core = pluginApi.core;
  reload();
}

/** Reads data/zuk.json again. False (and the old data kept) if it doesn't parse. */
function reload() {
  try {
    data = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    return true;
  } catch (e) {
    console.warn("[zuk] data/zuk.json:", e?.message ?? e);
    return false;
  }
}

/** Runs `action` `ticks` ticks from now (at least one). */
function later(ticks, action) {
  core.TaskManager.submit(new (class extends core.Task {
    constructor() { super(Math.max(1, ticks), null, false); }
    execute() { this.stop(); try { action(); } catch (e) { console.error("[zuk]", e); } }
  })());
}

/** Runs `step` every tick until it returns true. */
function everyTick(step) {
  core.TaskManager.submit(new (class extends core.Task {
    constructor() { super(1, null, false); }
    execute() {
      let done = true;
      try { done = step() === true; } catch (e) { console.error("[zuk]", e); }
      if (done) this.stop();
    }
  })());
}

const cycle = () => core.World.getProcessCycle();
const tile = ([x, y], z = 0) => new core.Location(x, y, z);
const randomInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const alive = (mob) => mob != null && mob.getHitpoints() > 0 && mob.isRegistered();

/** An ItemIdentifiers name ("SARADOMIN_BREW_4_") as its id, or null with a warning. */
function item(name) {
  const id = core.ItemIdentifiers[name];
  if (!Number.isInteger(id)) console.warn(`[zuk] no item ${name}`);
  return Number.isInteger(id) ? id : null;
}

module.exports = {
  init, reload, later, everyTick, cycle, tile, randomInt, pick, alive, item,
  get api() { return api; },
  get core() { return core; },
  get data() { return data; },
};
