"use strict";
// Auto-skill's loot picks (loot.js): a monster's drops one row an item, the shared tables it rolls written out item by
// item with their own chances (Luka 11-21: "make sure to write out the seeds, gems etc").
const test = require("node:test");
const assert = require("node:assert/strict");
const { createLoot } = require("../plugins/0-tsps-autoskill/autoskill/loot");

const NAMES = { 526: "Bones", 1623: "Uncut sapphire", 1621: "Uncut emerald", 5318: "Potato seed", 5296: "Toadflax seed", 995: "Coins" };
function standIn() {
  const handlers = new Map();
  const api = {
    persistAttribute: () => {},
    onCustomEvent: (name, handler) => handlers.set(name, handler),
    emitCustomEvent: (name, request) => handlers.get(name)?.(request),
  };
  const core = { ItemDefinition: { forId: (id) => ({ getName: () => NAMES[id] ?? `Item ${id}`, unNote: () => id }) } };
  const shared = new Map([
    // The gem table: half the time nothing, else a sapphire or an emerald.
    ["gem", [{ nothing: true, weight: 64, outOf: 128 }, { itemId: 1623, weight: 32, outOf: 128 }, { itemId: 1621, weight: 32, outOf: 128 }]],
    // The rare table rolls the gem table a quarter of the time.
    ["rareDrop", [{ ref: "gem", weight: 32, outOf: 128 }, { itemId: 995, weight: 96, outOf: 128 }]],
    ["seed", [{ itemId: 5318, weight: 3, outOf: 4 }, { itemId: 5296, weight: 1, outOf: 4 }]],
  ]);
  api.onCustomEvent("npc-drops:describe", (request) => {
    request.answered = true;
    request.table = { entries: [
      { item_id: 526, name: "Bones", rarity: 1 },
      { shared_table: "seed", weight: 1, out_of: 8 },
      { shared_table: "rareDrop", weight: 1, out_of: 64 },
    ] };
    request.shared = shared;
  });
  const attributes = new Map();
  const player = { getAttribute: (key) => attributes.get(key), setAttribute: (key, value) => attributes.set(key, value) };
  return { loot: createLoot({ api, core, settings: {}, maker: null }), player };
}

test("the seeds, gems and the rare table are written out item by item, each with its chance", () => {
  const { loot, player } = standIn();
  const rows = loot.rowsFor(player, { key: "fight:28:0:Hill Giant", npcIds: [2098] });
  assert.deepEqual(rows.map((row) => row.label), ["Bones", "Potato seed", "Toadflax seed", "Coins", "Uncut emerald", "Uncut sapphire"],
    "the monster's own drops first, then each shared table's items, commonest first");
  const detail = Object.fromEntries(rows.map((row) => [row.label, row.detail]));
  assert.equal(detail.Bones, "Always");
  assert.equal(detail["Potato seed"], "1 in 11", "1/8 x 3/4");
  assert.equal(detail["Toadflax seed"], "1 in 32", "1/8 x 1/4");
  assert.equal(detail["Uncut sapphire"], "1 in 1,024", "1/64 x 32/128 x 32/128, through the gem table the rare table rolls");
  assert.ok(rows.every((row) => row.ids.length === 1), "one item a row, picked on its own");
  assert.ok(!rows.some((row) => /\(\d+\)$/.test(row.label)), "no grouped rows");
});

test("each written-out item is ticked on its own", () => {
  const { loot, player } = standIn();
  const monster = { key: "fight:28:0:Hill Giant", npcIds: [2098] };
  const rows = loot.rowsFor(player, monster);
  const toadflax = rows.find((row) => row.label === "Toadflax seed");
  const potato = rows.find((row) => row.label === "Potato seed");
  const potatoBefore = loot.picked(player, monster, potato);
  const toadflaxBefore = loot.picked(player, monster, toadflax);
  loot.toggle(player, monster, toadflax);
  assert.equal(loot.picked(player, monster, toadflax), !toadflaxBefore, "the seed ticked flips");
  assert.equal(loot.picked(player, monster, potato), potatoBefore, "ticking one seed leaves the others as they were");
});
