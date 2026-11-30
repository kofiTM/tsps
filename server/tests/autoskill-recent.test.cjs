const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createRecent } = require("../plugins/0-tsps-autoskill/autoskill/recent");

// Auto-skill's recent runs (recent.js), with stand-in players: the Auto-skill window lists every one, newest first,
// the one just done where the player stands too (Luka 11-23: Draynor's willows, just chopped, missing from Recent),
// and a run done again moves to the top, never listed twice.
const DRAYNOR = { x: 3088, y: 3232, z: 0 };
const VARROCK = { x: 3221, y: 3414, z: 3 };
const SHAYZIEN = { x: 1500, y: 3620, z: 0 };
const TOWNS = [{ name: "Draynor Village", at: DRAYNOR }, { name: "Varrock", at: VARROCK }, { name: "Shayzien", at: SHAYZIEN }];
const KINDS = {
  "tree:willow": { label: "Willow trees", doing: "chopping willow trees" },
  "fight:hill-giant": { label: "Hill Giants", doing: "fighting hill giants" },
  "agility:varrock": { label: "Varrock Rooftop", doing: "running the Varrock Rooftop" },
};

function harness() {
  const attributes = new Map();
  let at = { ...DRAYNOR };
  const player = {
    getAttribute: (name) => attributes.get(name),
    setAttribute: (name, value) => attributes.set(name, value),
    getLocation: () => ({ getX: () => at.x, getY: () => at.y, getZ: () => at.z }),
  };
  const scanner = {
    kindOf: (_, key) => KINDS[key] ? { ...KINDS[key], unavailable: () => null } : null,
    townNear: (tile) => TOWNS.find((town) => Math.max(Math.abs(town.at.x - tile.x), Math.abs(town.at.y - tile.y)) < 60) ?? null,
  };
  const recent = createRecent({ api: { persistAttribute() {} }, scanner, settings: { scanRadius: 15 } });
  const run = (key, home) => recent.record(player, { picks: [{ key, label: KINDS[key].label, weight: 1 }], whenFull: "bank:nearest" }, home);
  return { recent, player, run, moveTo: (tile) => { at = { ...tile }; } };
}
const labels = (rows) => rows.map((row) => row.label);

test("the Auto-skill window lists the run just done where the player stands, at the top", () => {
  const h = harness();
  h.run("fight:hill-giant", SHAYZIEN);
  h.run("agility:varrock", VARROCK);
  h.run("tree:willow", DRAYNOR);
  h.moveTo({ x: DRAYNOR.x + 2, y: DRAYNOR.y + 1, z: 0 });
  const rows = h.recent.rows(h.player, { nearby: true });
  assert.deepEqual(labels(rows), ["Willow trees, by Draynor Village", "Varrock Rooftop, by Varrock", "Hill Giants, by Shayzien"]);
  assert.match(rows[0].detail, /^2 tiles /);
  assert.equal(rows[0].available, true);
});

test("the window of what's around keeps only the runs away from the player", () => {
  const h = harness();
  h.run("agility:varrock", VARROCK);
  h.run("tree:willow", DRAYNOR);
  h.moveTo(DRAYNOR);
  assert.deepEqual(labels(h.recent.rows(h.player)), ["Varrock Rooftop, by Varrock"]);
});

test("a run done again moves back to the top, once", () => {
  const h = harness();
  h.run("tree:willow", DRAYNOR);
  h.run("agility:varrock", VARROCK);
  h.run("fight:hill-giant", SHAYZIEN);
  // The willows again, at another tree by Draynor (more than 20 tiles from the first): the same run, to the top.
  h.run("tree:willow", { x: DRAYNOR.x + 25, y: DRAYNOR.y + 5, z: 0 });
  h.moveTo({ x: 3000, y: 3000, z: 0 });
  assert.deepEqual(labels(h.recent.rows(h.player, { nearby: true })),
    ["Willow trees, by Draynor Village", "Hill Giants, by Shayzien", "Varrock Rooftop, by Varrock"]);
});

test("six are kept, the oldest let go", () => {
  const h = harness();
  for (let index = 0; index < 8; index++) h.run("tree:willow", { x: 2000 + index * 100, y: 4000, z: 0 });
  const rows = h.recent.rows(h.player, { nearby: true });
  assert.equal(rows.length, 6);
  assert.equal(rows[0].recent.at.x, 2700, "the newest first");
});
