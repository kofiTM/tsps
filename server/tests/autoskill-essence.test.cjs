const assert = require("node:assert/strict");
const path = require("node:path");
const { before, test } = require("node:test");
const { Server } = require("../dist/Server");
Server.installProductionPathResolver();
const { CachePipeline } = require("../dist/game/cache/CachePipeline");
const { PluginManager } = require("../dist/plugins/PluginManager");
const { Player } = require("../dist/game/entity/impl/player/Player");
const { BotPlayerSession } = require("../dist/net/BotPlayerSession");
const { createMaker } = require("../plugins/0-tsps-autoskill/autoskill/make");
const core = PluginManager.getCoreApi();
const events = new Map();
let scanner, api;
let members = true;
const npcs = [];
const bankSpawns = [];
before(async () => {
  await CachePipeline.initialize(path.resolve(__dirname, ".."));
  core.ObjectDefinition.init();
  core.RegionManager.init();
  core.RegionManager.loadMapFiles(2913, 4832);
  const runtime = { ...core, World: { ...core.World, getNpcs: () => npcs, getNpcsNear: () => [] },
    WorldDefinition: { ...core.WorldDefinition, isMembersWorld: () => members },
    NpcSpawnDefinition: { all: () => bankSpawns },
    NpcDefinition: { forId: (id) => id === -2 ? { getActions: () => ["Bank"] } : core.NpcDefinition.forId(id) } };
  const noop = () => {};
  api = new Proxy({ core: runtime, getTaskManager: () => ({ submit: noop }), getObjectManager: () => ({}),
    onCustomEvent: (name, fn) => { if (!events.has(name)) events.set(name, []); events.get(name).push(fn); },
    emitCustomEvent: (name, payload) => { for (const fn of events.get(name) ?? []) fn(payload); },
  }, { get: (target, key) => target[key] ?? noop });
  require("../plugins/skills/Mining.plugin").register(api);
  require("../plugins/skills/Runecrafting.plugin").register(api);
  scanner = require("../plugins/0-tsps-autoskill/autoskill/scan").createScanner({ api, core: runtime,
    settings: { scanRadius: 30, bankRadius: 200, maxBanks: 8 } });
});
function miner(level = 1) {
  const p = new Player(new BotPlayerSession());
  p.getSkillManager().setCurrentLevel(core.Skill.MINING, level);
  p.getInventory().addItem(new core.Item(core.ItemIdentifiers.BRONZE_PICKAXE, 1));
  p.getLocation = () => new core.Location(2913, 4832, 0);
  return p;
}
test("essence scanner recognizes the current cache outcrops and names the actual output", () => {
  for (const [level, member, expected] of [[1,true,"Rune essence"], [29,true,"Rune essence"], [30,true,"Pure essence"], [99,false,"Rune essence"]]) {
    members = member;
    const p = miner(level);
    const kind = scanner.kindOf(p, "mine:Rune Essence");
    assert.equal(kind.label, expected);
    assert.equal(kind.unavailable(p), null);
    assert.deepEqual(kind.produces, [core.ItemIdentifiers.RUNE_ESSENCE, core.ItemIdentifiers.PURE_ESSENCE], "both outputs can be banked across a level-up");
    const targets = scanner.targets(p, "mine:Rune Essence", { x:2913,y:4832,z:0 }, 30);
    assert.equal(targets.length, 4, "all four current-cache outcrops recognized");
    assert.ok(targets.every((target) => target.option === "Mine"));
    assert.equal(scanner.kindAt(p, { type:"object_option", ...targets[0], action:"Mine" }).label, expected);
  }
  members = true;
});
test("mine bank searches use the actual wizard return rather than isolated map coordinates", () => {
  const p = miner();
  p.setAttribute("runecrafting:essence-mine-return", [2682,3326,0]);
  const request = { player:p, at:{x:2913,y:4832,z:0}, surface:null };
  api.emitCustomEvent("travel:surface", request);
  assert.deepEqual(request.surface, {x:2682,y:3326,z:0});
  const outside = { player:p, at:{x:3253,y:3402,z:0}, surface:null };
  api.emitCustomEvent("travel:surface", outside);
  assert.equal(outside.surface, null);
  p.setAttribute("runecrafting:essence-mine-return", [3253,3402,0]);
  for (const [x,y] of [[3253,3420],[2913,4818]]) bankSpawns.push({getId:()=>-2,getPosition:()=>new core.Location(x,y,0)});
  const banks = scanner.banks(p, {x:2913,y:4832,z:0});
  assert.equal(banks.length, 1, "a map-near but disconnected bank is outside the real bank search radius");
  assert.deepEqual(banks[0].at,{x:3253,y:3420,z:0});
  assert.equal(banks[0].distance,18);
  assert.match(banks[0].label,/18 tiles north, via essence portal/);
  bankSpawns.length=0;
});
test("mine route connections return through real portals and enforce the wizard quest gate", () => {
  const p = miner();
  p.setAttribute("runecrafting:essence-mine-return", [3253,3402,0]);
  const from={x:2913,y:4832,z:0}, to={x:3253,y:3420,z:0};
  const exit = { player:p, from,to,connections:null };
  api.emitCustomEvent("travel:connections", exit);
  assert.equal(exit.connections.length, 4);
  assert.ok(exit.connections.every((route) => route.menu === "Use Portal" && route.to.join() === "3253,3402,0"));
  npcs.push({getId:()=>2886,getLocation:()=>new core.Location(3253,3401,0),getCurrentDefinition:()=>({getName:()=>"Aubury",getActions:()=>["Talk-to",null,"Teleport"]})});
  const entry = { player:p,from:to,to:from,connections:null };
  api.emitCustomEvent("travel:connections", entry);
  assert.deepEqual(entry.connections, [], "incomplete Rune Mysteries cannot route into the mine");
  p.setAttribute("quest.rune_mysteries.stage", 6);
  api.emitCustomEvent("travel:connections", entry);
  assert.equal(entry.connections.length, 1);
  assert.equal(entry.connections[0].menu, "Teleport Aubury");
  assert.deepEqual(entry.connections[0].to, [2913,4832,0]);
  const within = {player:p,from,to:{x:2927,y:4814,z:0},connections:null};
  api.emitCustomEvent("travel:connections", within);
  assert.equal(within.connections,null,"ordinary mine walks stay ordinary");
});

test("the Air Altar defaults to air runes with the ingredients and levels for mist runes", () => {
  require("../plugins/skills/Cooking.plugin").register(api);
  require("../plugins/skills/Smithing.plugin").register(api);
  require("../plugins/skills/Crafting.plugin").register(api);
  const player = new Player(new BotPlayerSession());
  player.getLocation = () => new core.Location(2984, 3290, 0);
  core.RegionManager.loadMapFiles(2984, 3290);
  player.getSkillManager().setMaxLevels(core.Skill.RUNECRAFTING, 20, false);
  const { PURE_ESSENCE, AIR_TALISMAN, WATER_TALISMAN, WATER_RUNE } = core.ItemIdentifiers;
  const stock = [[PURE_ESSENCE, 428], [AIR_TALISMAN, 1], [WATER_TALISMAN, 1], [WATER_RUNE, 428]];
  const maker = createMaker({
    core: { ...api.core, Bank: { layout: () => stock.map(([id, amount]) => ({ item: new core.Item(id, amount) })) } },
    settings: { alchRows: 0 },
  });
  const air = maker.rows(player).find((row) => row.key === "make:rc:Air");
  assert.ok(air, "the nearby Air Altar is listed");
  const mist = air.options.find((option) => option.key === "make:rccombo:Air:WATER");
  assert.equal(mist?.available, true, "mist is an available choice at the Air Altar");
  assert.equal(air.options[air.best].label, "Craft air runes");
  assert.equal(air.options[air.best].count, 428);
});

test("world recipes list distant altars and missing supplies, and pin the selected altar", () => {
  require("../plugins/skills/ectofuntus/Common.Ectofuntus").init(api);
  require("../plugins/skills/ralosrise/Common.RalosRise").init(api);
  const player = new Player(new BotPlayerSession());
  player.getLocation = () => new core.Location(3222, 3218, 0);
  const { AIR_TALISMAN, PURE_ESSENCE } = core.ItemIdentifiers;
  const airRuins = { id: 34813, x: 2984, y: 3290, z: 0, sizeX: 3, sizeY: 3 };
  const locations = (key) => key === "altar:Air" ? [{ target: airRuins }] : [];
  const stock = [[AIR_TALISMAN, 1]];
  const maker = createMaker({
    core: { ...api.core, Bank: { layout: () => stock.map(([id, amount]) => ({ item: new core.Item(id, amount) })) } },
    settings: { alchRows: 0 },
  });
  const recipes = maker.worldRecipes(player, locations);
  const air = recipes.find((row) => row.key === "make:rc:Air");
  assert.match(air.reason, /essence/i);
  assert.equal(air.siteKey, "altar:Air");
  assert.ok(recipes.some((row) => row.key === "make:rc:Nature" && row.reason));

  stock.push([PURE_ESSENCE, 28]);
  assert.equal(maker.worldRecipes(player, locations).find((row) => row.key === air.key).reason, null);
  assert.deepEqual(maker.recipeOf(air.key, player, airRuins).runecraft.at, airRuins);
  assert.equal(maker.recipeOf("make:rc:Fire", player, airRuins), null);
});
