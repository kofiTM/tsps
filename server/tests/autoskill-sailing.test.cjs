// The auto-skill adapter loads Sailing's actual owner module; no plugin registration,
// boat spawning, game loop, or save files are needed for these read-only queries.
const assert = require("node:assert/strict");
const path = require("node:path");
const { before, afterEach, test } = require("node:test");
const { Server } = require("../dist/Server");
Server.installProductionPathResolver();
const { CachePipeline } = require("../dist/game/cache/CachePipeline");
const { createSailor } = require("../plugins/0-tsps-autoskill/autoskill/sail");
let wrecks, data;
before(async () => {
  await CachePipeline.initialize(path.resolve(__dirname, ".."));
  wrecks = require("../plugins/skills/sailing/Shipwrecks.Salvaging");
  data = require("../plugins/skills/sailing/SailingContent.Sailing").content().salvage;
});
afterEach(() => { wrecks.all().length = 0; });

function fixture(members = true) {
  const locs = [{ id: 1, x: 0, y: 0, shape: 10 }, { id: 2, x: 20, y: 0, shape: 10 },
    { id: 3, x: 4, y: 2, shape: 10 }, { id: 4, x: 1, y: 1, shape: 0 }];
  const definitions = new Map([[1, ["Bronze salvaging hook", ["Deploy"]]],
    [2, ["Iron salvaging hook", ["Deploy"]]], [3, ["Salvaging station", ["Sort-salvage"]]]]);
  const boat = { deckBaseX: 10000, deckBaseY: 11000, level: 0,
    deckTileToWorld: (x, y) => ({ x: 3000 + x - 10000, y: 3000 + y - 11000 }) };
  const state = { aboard: boat, level: 99, items: [] };
  const player = { getInventory: () => ({ getItems: () => state.items }),
    getSkillManager: () => ({ getCurrentLevel: () => state.level }) };
  const core = { Skill: { SAILING: {} }, WorldDefinition: { isMembersWorld: () => members },
    BoatManager: { getBoatAboard: () => state.aboard, getSpec: () => ({ locs }) },
    ObjectDefinition: { forPlayer: (id) => ({ getName: () => definitions.get(id)?.[0] ?? "",
      getInteractions: () => definitions.get(id)?.[1] ?? [] }) } };
  return { sailor: createSailor({ core }), player, state, boat };
}
const wreck = (x, raised = true, z = 0) => ({ type: "small", x, y: 3000, z, raised, rotation: 0 });

test("auto-sailing loads the upstream owner and projects real hook ranges onto live wrecks", () => {
  const h = fixture();
  assert.equal(h.sailor.available(), true);
  assert.deepEqual(h.sailor.seams(), { sailing: true });
  const first = wreck(3005), closer = wreck(3022);
  wrecks.all().push(first, closer, wreck(3001, false), wreck(3021, true, 1));
  const hooks = h.sailor.kind().hooks(h.player);
  assert.deepEqual(hooks.map(({ hook }) => hook.id), [2, 1]);
  assert.equal(hooks[0].wreck, closer);
  assert.equal(hooks[1].wreck, first);
  assert.equal(hooks[0].type, data.wrecks.small);
  assert.equal(hooks[0].hook.x, 10020, "ordinary click still addresses the deck, not the world wreck");
  assert.match(h.sailor.row(h.player).detail, /Small shipwreck, Sailing 15/);
});

test("auto-sailing retains boat and Sailing-level checks and follows the wreck lifecycle", () => {
  const h = fixture(), target = wreck(3005);
  wrecks.all().push(target);
  const kind = h.sailor.kind();
  h.state.level = data.wrecks.small.level - 1;
  assert.equal(kind.unavailable(h.player), `Needs Sailing ${data.wrecks.small.level}`);
  h.state.level++;
  assert.equal(kind.unavailable(h.player), null);
  target.raised = false;
  assert.deepEqual(kind.hooks(h.player), []);
  assert.equal(h.sailor.row(h.player), null);
  h.state.aboard = null;
  assert.equal(kind.unavailable(h.player), "Not on a boat");
  assert.equal(h.sailor.row(h.player), null);
});

test("auto-sailing exposes the native sorting inventory and the boat's ordinary Sort-salvage target", () => {
  const h = fixture(), ids = Object.keys(data.salvage).map(Number);
  h.state.items = [{ getId: () => ids[0], getAmount: () => 3 }, null,
    { getId: () => ids.at(-1), getAmount: () => 2 }, { getId: () => 995, getAmount: () => 100 }];
  const kind = h.sailor.kind();
  assert.deepEqual(kind.produces, ids);
  assert.equal(kind.salvageCarried(h.player), 5);
  const station = kind.station(h.player);
  assert.deepEqual([station.id, station.x, station.y], [3, 10004, 11002]);
  assert.ok(station.actions.includes("Sort-salvage"));
  h.state.aboard = null;
  assert.equal(kind.station(h.player), null);
});

test("free worlds keep Sailing unavailable without reporting a broken optional seam", () => {
  const h = fixture(false);
  assert.equal(h.sailor.available(), false);
  assert.equal(h.sailor.row(h.player), null);
  assert.deepEqual(h.sailor.seams(), { sailing: true });
});
