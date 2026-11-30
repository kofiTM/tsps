const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { join, dirname } = require("node:path");
const { runInNewContext } = require("node:vm");
const { planTravelToAny, BLOCKED } = require("../plugins/agent/mcp/TravelRoutes.AgentMcp");
const filename = join(__dirname, "../plugins/0-tsps-autoskill/autoskill/driver.js");
const ownRequire = createRequire(filename);
const loc = (x, y = 0, z = 0) => ({ getX: () => x, getY: () => y, getZ: () => z });

const SLAYER_TEST_FOOD = 333;
const SLAYER_TEST_POTION = 2434;
const testItem = (id, amount = 1) => ({ getId: () => id, getAmount: () => amount });

function slayerHarness({ missing = null, reachable = (x) => x >= 20, allowed = () => true, failApproach = false, supplyPicks = null } = {}) {
  const walked = [], planned = [], packets = [], messages = [], avoided = [];
  const hooks = new Map();
  let position = loc(0), approachFailed = false, cycle = 0;
  const definition = { getName: () => "Wolf", getCombatLevel: () => 25, getSlayerLevel: () => 1 };
  const state = { active: true, availableAt: 0, onApproach: null, onPacket: null, onPlan: null, arrive: undefined, worldNpcs: [], targetsAt: null, wilderness: null, dialogues: [], allowedContexts: [], spawnXs: [10, 20, 30], spawnDefinitions: new Map(), targets: [], task: { name: "wolves", count: 10, taskId: 1, master: 1, area: null } };
  state.pack = [];
  state.stock = new Map();
  state.hitpoints = 99;
  const player = { getLocation: () => position, getUsername: () => "SlayerTest", getHitpoints: () => state.hitpoints,
    getSkillManager: () => ({ getMaxLevel: () => 99, getCombatLevel: () => 22 }), getInterfaceId: () => -1,
    getLocalNpcs: () => state.worldNpcs, getCombat: () => ({ getAttacker: () => state.attacker }),
    getInventory: () => ({
      getItems: () => state.pack,
      getAmount: (id) => state.pack.filter((item) => item.getId() === id).reduce((amount, item) => amount + item.getAmount(), 0),
      getFreeSlots: () => state.freeSlots ?? 28 - state.pack.length,
    }),
    getPacketSender: () => ({ sendMessage: (message) => messages.push(message), sendInterfaceRemoval: () => {} }),
    getDialogueManager: () => ({ startDialogues: (chain) => state.dialogues.push(chain.menu) }),
  };
  const npc = { getId: () => 1, getIndex: () => 1, getHitpoints: () => 8, getCurrentDefinition: () => definition,
    getLocation: () => loc(position.getX() + 1), isRegistered: () => true };
  state.targets = [npc];
  const keyOf = (definition) => `fight:${definition.getCombatLevel()}:${definition.getSlayerLevel()}:${definition.getName()}`;
  const profile = (definition) => ({ key: keyOf(definition), label: definition.getName(), routePenalty: definition.routePenalty ?? 0, reason: missing, respawnTicks: definition.getRespawn?.() ?? 25 });
  const taskTarget = (_, each, options = {}) => each && each.eligible !== false && each.isRegistered() && each.getHitpoints() > 0
    && (!state.wilderness?.(each.getLocation().getX()) || options.allowWilderness === true)
    ? { ...profile(each.getCurrentDefinition()), kind: "npc", npc: each, npcId: each.getId(), index: each.getIndex(), clickType: each.clickType ?? 2, option: each.option ?? "Attack", reach: each.reach, area: null, x: each.getLocation().getX(), y: each.getLocation().getY(), z: each.getLocation().getZ() } : null;
  const travel = { available: () => true,
    planNearest: async (ctx, destinations, reach, avoid = new Set(), origin) => {
      if (!destinations.length || ctx.stopped?.()) return null;
      if (destinations[0]?.bank) {
        const banks = destinations.map((destination) => destination.bank);
        (state.bankPlans ??= []).push({ banks, origin });
        state.onBankPlan?.();
        if (ctx.stopped?.()) return null;
        const destination = destinations.find(({ bank }) => state.bankReachable?.(bank) ?? true);
        return destination ? { destination, legs: [] } : null;
      }
      state.allowedContexts.push(ctx.allowWilderness === true);
      planned.push({ xs: Array.from(destinations, (tile) => tile.x), reach });
      avoided.push(Array.from(avoid));
      const destination = destinations.find((tile) => reachable(tile.x));
      state.onPlan?.(destination);
      return destination ? { destination, legs: [], arrive: state.arrive } : null;
    },
    walk: async (ctx, tile, reach, options) => {
      walked.push({ ...tile, reach, far: options?.far });
      state.walkContexts ??= [];
      state.walkContexts.push(ctx.allowWilderness === true);
      if (failApproach && tile.x === 21 && !approachFailed) {
        approachFailed = true;
        options.avoid.add("closed gate");
        return "The way there is blocked.";
      }
      position = loc(tile.x, tile.y, tile.z);
      if (ctx.maxRouteExpansions !== undefined) {
        ctx.send({ type: "move", worldX: tile.x, worldY: tile.y });
        state.onEscape?.(tile);
      }
      return "arrived";
    },
    walkToNpc: async (ctx, each, options) => {
      const at = each.getLocation();
      const result = await travel.walk(ctx, { x: at.getX(), y: at.getY(), z: at.getZ() }, 1, options);
      state.onApproach?.(each);
      return result;
    },
  };
  const module = { exports: {} };
  const require = (name) => {
    if (name === "./travel") return { createTravel: () => travel };
    if (name.endsWith("Food.plugin")) return { isFoodItem: (id) => id === SLAYER_TEST_FOOD };
    return ownRequire(name);
  };
  runInNewContext(readFileSync(filename, "utf8"), { require, module, exports: module.exports, __dirname: dirname(filename), console });
  const task = state.task;
  const driver = module.exports.createDriver({
    api: { onCustomEvent(name, fn) { hooks.set(name, fn); }, onNpcDeath(fn) { hooks.set("npc:death", fn); } },
    core: { World: { getProcessCycle: () => cycle, getNpcsNear: () => state.targets, getNpcs: () => state.worldNpcs },
      Bank: {
        isOpen: () => state.bankOpen === true,
        layout: () => [...state.stock].map(([id, amount]) => ({ item: testItem(id, amount) })),
        displayItemId: (item) => item.getId(),
      }, Skill: { HITPOINTS: 3 },
      ObjectDefinition: { forPlayer: () => ({ getInteractions: () => ["Bank"] }) },
      ItemDefinition: { forId: (id) => ({ getName: () => "Item " + id, isStackable: () => false }) },
      Location: function(x,y,z) { return loc(x,y,z); },
      OptionDialogue: class { constructor(_, action, ...options) { this.action=action; this.options=options; } setTitle(title) { this.title=title; return this; } execute(option) { this.action.executeOption(option); } },
      DialogueChainBuilder: class { add(menu) { this.menu=menu; return this; } },
      NpcSpawnDefinition: { all: () => state.spawnXs.map((x) => ({ getId: () => 1, getPosition: () => loc(x) })) },
      NpcDefinition: { forId: () => definition }, dispatchClientMessages: (_, sent) => { packets.push(...sent); for (const packet of sent) state.onPacket?.(packet); return true; } },
    settings: { scanRadius: 30 },
    scanner: { slayerTask: () => state.task, isBoss: () => false, onTaskId: (_, __, at) => allowed(at.getX()), onTask: () => true,
      banks: (_, around, { max } = {}) => (state.banksAt?.(around) ?? []).slice(0, max),
      fightKey: keyOf, kindOf: () => ({ fight: true, unavailable: () => missing, active: () => state.active }),
      taskSpawn: (_, __, at, npc, options = {}) => allowed(at.getX()) && (!state.wilderness?.(at.getX()) || options.allowWilderness === true) ? profile(state.spawnDefinitions.get(at.getX()) ?? definition) : null, taskTarget,
      taskTargets: (_, around, radius, options) => cycle >= state.availableAt ? (state.targetsAt?.(position) ?? state.targets)
        .map((each) => taskTarget(player, each, options)).filter((target) => target && target.z === around.z
          && Math.max(Math.abs(target.x - around.x), Math.abs(target.y - around.y)) <= radius) : [],
      toolIds: new Set(), gathering: () => false,
      targets: () => [{ kind: "npc", npc, index: 1, npcId: 1, clickType: 2 }],
    },
    supplies: supplyPicks ? {
      picks: () => supplyPicks, isFood: (id) => id === SLAYER_TEST_FOOD,
      isSupply: (id) => id === SLAYER_TEST_FOOD || id === SLAYER_TEST_POTION,
      selectCarriedFood: (_, carried) => state.selectCarriedFood?.(carried),
      nextDrink: () => null, lootWorth: () => 0,
    } : null,
    maker: { bankCount: (_, id) => state.stock.get(id) ?? 0 }, say() {}, onChange() {},
  });
  const plan = { whenFull: "stop", picks: [{ key: "slayer:task", label: "Slayer task", weight: 1 }] };
  const advance = async (ticks = 1) => { for (let i = 0; i < ticks; i++) { cycle++; driver.tick(); await settle(); } };
  return { driver, player, plan, walked, planned, packets, messages, avoided, advance, state, npc,
    moveTo: (x, y, z) => { position = loc(x, y, z); }, emit: (name, payload) => hooks.get(name)?.(payload) };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("Slayer skips an unreachable closest spawn and fights at the next reachable location", async () => {
  const h = slayerHarness();
  assert.equal(h.driver.start(h.player, h.plan), null);
  await h.advance(4);
  assert.equal(h.walked[0].x, 20);
  assert.deepEqual(h.planned, [{ xs: [10, 20, 30], reach: 1 }], "each eligible spawn in the area is available to one search");
  assert.ok(h.walked.every((walk) => walk.far));
  assert.ok(h.packets.some((packet) => packet.type === "npc_option"), h.messages.join(" / "));
  h.driver.stop(h.player);
});

test("Slayer selects food from the starting pack before travelling to the assignment", async () => {
  const h = slayerHarness({ supplyPicks: new Map() });
  h.state.pack = Array.from({ length: 5 }, () => testItem(SLAYER_TEST_FOOD));
  const selected = [];
  h.state.selectCarriedFood = (carried) => selected.push(carried.get(SLAYER_TEST_FOOD));
  h.state.onPlan = () => assert.deepEqual(selected, [5]);
  assert.equal(h.driver.start(h.player, h.plan), null);
  await h.advance(4);
  assert.deepEqual(selected, [5]);
  assert.ok(h.packets.some((packet) => packet.type === "npc_option"));
  h.driver.stop(h.player);
});

test("a failed final approach tries another spawn instead of attacking through a fence", async () => {
  const h = slayerHarness({ failApproach: true });
  assert.equal(h.driver.start(h.player, h.plan), null);
  await h.advance(4);
  assert.deepEqual(h.walked.slice(0, 4).map((walk) => walk.x), [20, 21, 30, 31]);
  assert.deepEqual(h.avoided, [[], ["closed gate"]], "the next search excludes the gate that failed");
  assert.ok(h.packets.some((packet) => packet.type === "npc_option"));
  h.driver.stop(h.player);
});

test("task area eligibility is checked per spawn, including repeated NPC ids", async () => {
  const h = slayerHarness({ reachable: () => true, allowed: (x) => x >= 20 });
  assert.equal(h.driver.start(h.player, h.plan), null);
  await h.advance(4);
  assert.equal(h.walked[0].x, 20);
  h.driver.stop(h.player);
});

test("missing required gear refuses Start before routing or creating a run", () => {
  const h = slayerHarness({ missing: "Equip Earmuffs or Slayer helmet" });
  assert.match(h.driver.start(h.player, h.plan), /Cannot start Slayer: Equip Earmuffs or Slayer helmet/);
  assert.equal(h.planned.length, 0);
  assert.equal(h.walked.length, 0);
  assert.equal(h.driver.running().length, 0);
});

test("no reachable task location stops after one shared route search", async () => {
  const h = slayerHarness({ reachable: () => false });
  assert.equal(h.driver.start(h.player, h.plan), null);
  assert.equal(h.planned.length, 1);
  await h.advance(4);
  assert.ok(h.messages.some((message) => /no reachable wolves/.test(message)));
  assert.equal(h.walked.length, 0);
  assert.equal(h.driver.running().length, 0);
});

test("the nearest reachable spawn can be found past a dozen inaccessible ones", async () => {
  const from = { x: 3200, y: 3420, z: 0 };
  const inaccessible = Array.from({ length: 12 }, (_, index) => ({ x: 3201 + index, y: 3424, z: 0 }));
  const reachable = { x: 3220, y: 3420, z: 0 };
  const farther = { x: 3230, y: 3420, z: 0 };
  const route = await planTravelToAny({
    from, destinations: [...inaccessible, farther, reachable], transportsAt: () => [],
    getFlag: (x, y, z) => (x >= 3200 && x <= 3240 && y === 3420 && z === 0 ? 0 : BLOCKED),
    stopped: () => false,
  });
  assert.equal(route?.destination, reachable);
  assert.deepEqual(route.steps.at(-1), { x: 3219, y: 3420, z: 0 });
});

test("a long Slayer route search yields so a pending stop can cancel it", async () => {
  let stopped = false;
  const search = planTravelToAny({
    from: { x: 3200, y: 3420, z: 0 }, destinations: [{ x: 7700, y: 3420, z: 0 }], transportsAt: () => [],
    getFlag: (x, y, z) => (x >= 3200 && x <= 7700 && y === 3420 && z === 0 ? 0 : BLOCKED),
    stopped: () => stopped,
  });
  setImmediate(() => { stopped = true; });
  assert.equal(await search, null);
  assert.equal(stopped, true);
});

test("a temporarily empty spawn waits for respawn before attacking", async () => {
  const h = slayerHarness(); h.state.availableAt = 8;
  assert.equal(h.driver.start(h.player, h.plan), null);
  await h.advance(4);
  assert.equal(h.packets.filter((p) => p.type === "npc_option").length, 0);
  assert.equal(h.driver.running().length, 1);
  await h.advance(8);
  assert.ok(h.packets.some((p) => p.type === "npc_option"));
  assert.equal(h.planned.length, 1, "does not abandon a known respawning location");
  h.driver.stop(h.player);
});

test("continued Slayer combat chooses an equivalent variant and routes it before clicking", async () => {
  const h = slayerHarness();
  assert.equal(h.driver.start(h.player, h.plan), null);
  await h.advance(4);
  const otherDefinition = { getName: () => "White wolf", getCombatLevel: () => 38, getSlayerLevel: () => 1 };
  const other = { ...h.npc, getId: () => 2, getIndex: () => 2, getCurrentDefinition: () => otherDefinition };
  h.state.targets = [other]; h.state.active = false;
  const before = h.walked.length;
  await h.advance(6);
  assert.ok(h.packets.some((p) => p.type === "npc_option" && p.index === 2));
  assert.ok(h.walked.length > before, "later monsters also use the NPC-aware route");
  h.driver.stop(h.player);
});

function localWolf(h, index, x, respawnTicks = 25) {
  const definition = { ...h.npc.getCurrentDefinition(), getRespawn: () => respawnTicks };
  return { ...h.npc, getId: () => index, getIndex: () => index, getLocation: () => loc(x),
    getHitpoints: () => 8, getCurrentDefinition: () => definition };
}
function killWolf(h, npc) {
  npc.getHitpoints = () => 0;
  h.state.active = false;
  const at = npc.getLocation();
  h.emit("npc:death", { killer: h.player, npc, location: { x: at.getX(), y: at.getY(), z: at.getZ() } });
}
const attacks = (h) => h.packets.filter((packet) => packet.type === "npc_option").map((packet) => packet.index);

test("Slayer stays with the closest free wolf in its local pack, independent of scanner order", async () => {
  const h = slayerHarness(); h.npc.getLocation = () => loc(20);
  h.driver.start(h.player, h.plan); await h.advance(4);
  const near = localWolf(h, 2, 23), local = localWolf(h, 3, 28), distant = localWolf(h, 4, 42);
  h.state.targets = [distant, local, near];
  h.state.onPacket = () => { h.state.active = true; };
  killWolf(h, h.npc); await h.advance(5);
  assert.deepEqual(attacks(h), [1, 2]);
  assert.ok(!h.walked.some((walk) => walk.x === 42), "does not approach the distant wolf first");
  h.driver.stop(h.player);
});

test("a dead nearby pack gets its actual respawn grace even while distant wolves are alive", async () => {
  const h = slayerHarness(); h.npc.getLocation = () => loc(20);
  h.npc.getCurrentDefinition = () => ({ getName: () => "Wolf", getCombatLevel: () => 25, getSlayerLevel: () => 1, getRespawn: () => 60 });
  h.driver.start(h.player, h.plan); await h.advance(4);
  h.state.targets = [localWolf(h, 2, 42)];
  h.state.onPacket = () => { h.state.active = true; };
  killWolf(h, h.npc); await h.advance(40);
  assert.deepEqual(attacks(h), [1], "uses the NPC's 60-tick respawn instead of the default 25");
  assert.ok(!h.walked.some((walk) => walk.x === 42));
  h.state.targets.push(localWolf(h, 3, 21)); await h.advance(4);
  assert.deepEqual(attacks(h), [1, 3], "immediately takes the returning local wolf");
  h.driver.stop(h.player);
});

test("arrival at a temporarily dead local spawn waits instead of approaching a distant living wolf", async () => {
  const h = slayerHarness(); h.npc.getLocation = () => loc(20);
  h.state.targets = [localWolf(h, 2, 42)];
  assert.equal(h.driver.start(h.player, h.plan), null); await h.advance(15);
  assert.deepEqual(attacks(h), []);
  assert.deepEqual(h.walked.map((walk) => walk.x), [20], "waits at the routed local population");
  h.state.targets.push(h.npc); await h.advance(4);
  assert.deepEqual(attacks(h), [1]);
  assert.equal(h.planned.length, 1);
  h.driver.stop(h.player);
});

test("Slayer expands after a bounded empty-pack wait and settles at the new pack", async () => {
  const h = slayerHarness(); h.npc.getLocation = () => loc(20);
  h.driver.start(h.player, h.plan); await h.advance(4);
  const next = localWolf(h, 2, 42); h.state.targets = [next];
  h.state.onPacket = () => { h.state.active = true; };
  killWolf(h, h.npc); await h.advance(20);
  assert.deepEqual(attacks(h), [1]);
  await h.advance(20); assert.deepEqual(attacks(h), [1, 2]);
  h.state.targets = [localWolf(h, 3, 44)];
  killWolf(h, next); await h.advance(5);
  assert.deepEqual(attacks(h), [1, 2, 3], "does not keep returning to the depleted old camp");
  assert.equal(h.planned.length, 1, "a nearby fallback needs no new global destination search");
  h.driver.stop(h.player);
});

test("a task monster targeting the player takes priority over the local respawn wait", async () => {
  const h = slayerHarness(); h.npc.getLocation = () => loc(20);
  h.driver.start(h.player, h.plan); await h.advance(4);
  const threat = localWolf(h, 2, 42);
  threat.getCombat = () => ({ getTarget: () => h.player });
  h.state.targets = [threat]; h.state.onPacket = () => { h.state.active = true; };
  killWolf(h, h.npc); await h.advance(5);
  assert.deepEqual(attacks(h), [1, 2]);
  h.driver.stop(h.player);
});

test("the current pack wins over a closer outer wolf after a defensive fight", async () => {
  const h = slayerHarness(); h.npc.getLocation = () => loc(20);
  h.driver.start(h.player, h.plan); await h.advance(4);
  const threat = localWolf(h, 2, 42);
  threat.getCombat = () => ({ getTarget: () => h.player });
  h.state.targets = [threat]; h.state.onPacket = () => { h.state.active = true; };
  killWolf(h, h.npc); await h.advance(5);
  assert.deepEqual(attacks(h), [1, 2]);
  h.state.targets = [localWolf(h, 3, 43), localWolf(h, 4, 24)];
  killWolf(h, threat); await h.advance(5);
  assert.deepEqual(attacks(h), [1, 2, 4], "defence does not move the camp to the attacker");
  h.driver.stop(h.player);
});

test("an occupied local wolf is left alone while another local wolf is available", async () => {
  const h = slayerHarness(); h.npc.getLocation = () => loc(20);
  h.driver.start(h.player, h.plan); await h.advance(4);
  const occupied = localWolf(h, 2, 21); occupied.getCombat = () => ({ getTarget: () => ({}) });
  h.state.targets = [occupied, localWolf(h, 3, 25), localWolf(h, 4, 42)];
  h.state.onPacket = () => { h.state.active = true; };
  killWolf(h, h.npc); await h.advance(5);
  assert.deepEqual(attacks(h), [1, 3]);
  h.driver.stop(h.player);
});

test("an NPC that leaves the assignment area during its approach is not clicked", async () => {
  const h = slayerHarness();
  h.state.onApproach = (npc) => { npc.eligible = false; };
  assert.equal(h.driver.start(h.player, h.plan), null);
  await h.advance(5);
  assert.equal(h.packets.filter((p) => p.type === "npc_option").length, 0);
  h.driver.stop(h.player);
});

test("a task with the same name but a changed area stops before another attack", async () => {
  const h = slayerHarness();
  assert.equal(h.driver.start(h.player, h.plan), null);
  await h.advance(4);
  const count = h.packets.filter((p) => p.type === "npc_option").length;
  h.state.task = { ...h.state.task, area: "a different dungeon" }; h.state.active = false;
  await h.advance(6);
  assert.equal(h.packets.filter((p) => p.type === "npc_option").length, count);
  assert.equal(h.driver.running().length, 0);
});

const Equipment = require("../plugins/skills/slayer/Equipment.Slayer");
const CaveHorror = require("../plugins/skills/slayer/CaveHorror.Slayer");
const names = new Map([[1, "Slayer helmet (i)"], [2, "Earmuffs"], [3, "Leaf-bladed sword"],
  [4, "Broad bolts"], [5, "Lit bug lantern"], [6, "Mirror shield"], [7, "Witchwood icon"]]);
const magicDart = {};
const core = { Equipment: { HEAD_SLOT: 0, WEAPON_SLOT: 1, AMMUNITION_SLOT: 2, AMULET_SLOT: 3 },
  CombatType: { MELEE: "melee", RANGED: "ranged", MAGIC: "magic" }, CombatSpells: { MAGIC_DART: magicDart },
  ItemDefinition: { forId: (id) => ({ getName: () => names.get(id) ?? "" }) } };
Equipment.init({ core, emitCustomEvent() {} });
CaveHorror.init({ core });
function equipped(ids = [], type = "melee", spell = null) {
  const items = ids.map((id) => ({ getId: () => id }));
  return { getEquipment: () => ({ getItems: () => items, get: (slot) => items[slot] }),
    getCombat: () => ({ resolveMethodForCurrentCycle: () => ({ type: () => type }), getAutocastSpell: () => spell }) };
}
function reason(name, player) {
  const request = { npcName: name, player, reason: null };
  Equipment.requirements(request); CaveHorror.requirements(request);
  return request.reason;
}
test("protective Slayer gear must be equipped, with helmet protection accepted", () => {
  assert.match(reason("Banshee", equipped()), /Equip Earmuffs or Slayer helmet/);
  assert.equal(reason("Banshee", equipped([2])), null);
  assert.equal(reason("Dust devil", equipped([1])), null);
  assert.match(reason("Basilisk", equipped([1])), /Mirror shield/);
  assert.equal(reason("Basilisk", equipped([6])), null);
  assert.match(reason("Harpie Bug Swarm", equipped()), /Lit bug lantern/);
  assert.equal(reason("Harpie Bug Swarm", equipped([5])), null);
  assert.match(reason("Cave horror", equipped()), /Witchwood icon/);
  assert.equal(reason("Cave horror", equipped([0, 0, 0, 7])), null);
  assert.equal(reason("Wolf", equipped()), null);
});
test("damage-immune Slayer monsters require a compatible active attack setup", () => {
  assert.match(reason("Kurask", equipped()), /leaf-bladed/);
  assert.equal(reason("Kurask", equipped([0, 3])), null);
  assert.match(reason("Turoth", equipped([0, 3], "ranged")), /broad ammunition/);
  assert.equal(reason("Turoth", equipped([0, 0, 4], "ranged")), null);
  assert.match(reason("Turoth", equipped([], "magic")), /Magic Dart/);
  assert.equal(reason("Turoth", equipped([], "magic", magicDart)), null);
});


function taskScannerHarness() {
  const { createScanner } = require("../plugins/0-tsps-autoskill/autoskill/scan");
  const makeDef = (name, combat, actions = [null, "Attack"]) => ({ getName: () => name, getCombatLevel: () => combat,
    getSlayerLevel: () => 1, getActions: () => actions, getRespawn: () => 25 });
  const definitions = new Map([[60001, makeDef("Wolf", 25)], [60002, makeDef("White wolf", 38)],
    [60003, makeDef("Assigned boss", 200)], [60004, makeDef("Dormant wolf", 0, ["Disturb"])],
    [60005, makeDef("Unclickable wolf", 25, [])]]);
  const state = { task: { name: "wolves", taskId: 1, bossId: null }, targets: [], area: null, gear: null, playerCombat: 22, matching: new Set([60001,60002,60003,60005]), queries: [] };
  const player = { getLocation: () => loc(0), getPrivateArea: () => state.area,
    getSkillManager: () => ({ getCombatLevel: () => state.playerCombat }) };
  const npc = (id = 60001, props = {}) => ({ getId: () => id, getIndex: () => id, getLocation: () => loc(1),
    getCurrentDefinition: () => definitions.get(id), getHitpoints: () => 8, isRegistered: () => true, isVisible: () => true,
    getPrivateArea: () => null, ...props });
  const core = { Skill: {}, World: { getNpcsNear: () => state.targets }, Location: function(x,y,z) { return loc(x,y,z); },
    ItemDefinition: { forId: () => null }, NpcDefinition: { forId: (id) => definitions.get(id) },
    CacheDefinitions: { getNpc: (id) => ({ params: new Map(id === 60003 ? [[1361, 1]] : []) }) },
    Wilderness: { isInLocation: (at) => at.getY() >= 100 } };
  const api = { onCustomEvent() {}, emitCustomEvent(name, request) {
    if (name === "slayer:current-task") request.task = state.task;
    if (name === "slayer:on-task") {
      state.queries.push(request);
      request.onTask = state.matching.has(request.npcId) && request.npc?.eligible !== false && request.location.getX() < 50;
    }
    if (name === "slayer:requirements") request.reason = state.gear;
    if (name === "slayer:target-profile" && request.npcId === 60004)
      request.profile = { npcId: 60002, option: "Disturb", reach: 10, reason: state.gear };
  } };
  const warn = console.warn;
  let scanner;
  try {
    console.warn = () => {};
    const { createSlayerLocations } = require("../plugins/0-tsps-autoskill/autoskill/slayer-locations");
    const slayerLocations = createSlayerLocations({ tasks: [{ name: "Wolves", locations: [
      { name: "Fixture camp", points: [[1,0,0],[1,100,0]] },
    ] }] });
    scanner = createScanner({ api, core, settings: {}, slayerLocations });
  }
  finally { console.warn = warn; }
  return { scanner, state, player, npc };
}

test("task scanner groups all eligible variants and rechecks actual task area and equipment", () => {
  const h = taskScannerHarness();
  const first = h.npc(), second = h.npc(60002), outside = h.npc(60001, { getLocation: () => loc(55) });
  h.state.targets = [first, second, outside];
  const rows = h.scanner.taskTargets(h.player, { x: 0, y: 0, z: 0 }, 30);
  assert.deepEqual(rows.map((row) => row.key), ["fight:25:1:Wolf", "fight:38:1:White wolf"]);
  assert.ok(h.state.queries.every((query) => query.requireCurrentTask === true && query.npc));
  first.eligible = false;
  assert.equal(h.scanner.taskTarget(h.player, first), null, "live instance eligibility is not a stale spawn check");
  h.state.gear = "Equip a required item";
  assert.equal(h.scanner.taskTarget(h.player, second).reason, h.state.gear);
  assert.equal(h.scanner.taskSpawn(h.player, 60005, loc(1)), null, "a matching but unclickable form is not a destination");
});

test("task scanner respects visibility, life, ownership and the player's own instance", () => {
  const h = taskScannerHarness();
  for (const props of [{ getHitpoints: () => 0 }, { isRegistered: () => false }, { isVisible: () => false },
    { isPet: () => true }, { getOwner: () => ({}) }, { getPrivateArea: () => ({}) }, { isMultiCombat: () => true }])
    assert.equal(h.scanner.taskTarget(h.player, h.npc(60001, props)), null);
  const area = {}; h.state.area = area;
  assert.ok(h.scanner.taskTarget(h.player, h.npc(60001, { getPrivateArea: () => area, getOwner: () => h.player })));
  assert.equal(h.scanner.taskTarget(h.player, h.npc()), null, "a public NPC is not reachable from an instance");
  assert.equal(h.scanner.taskSpawn(h.player, 60001, loc(1,100)), null, "Wilderness remains excluded");
});

test("only an explicitly assigned boss passes the task boss policy", () => {
  const h = taskScannerHarness();
  const boss = h.npc(60003, { isMultiCombat: () => true });
  assert.equal(h.scanner.taskTarget(h.player, boss), null);
  h.state.task = { name: "Assigned boss", taskId: 98, bossId: 7 };
  assert.ok(h.scanner.taskTarget(h.player, boss));
  h.state.matching.delete(60003);
  assert.equal(h.scanner.taskTarget(h.player, boss), null, "a different boss still fails the authoritative task match");
});

test("owner-provided dormant forms retain canonical task identity and real activation option", () => {
  const h = taskScannerHarness();
  const dormant = h.npc(60004);
  const row = h.scanner.taskTarget(h.player, dormant);
  assert.equal(row.npcId, 60004); assert.equal(row.combatNpcId, 60002);
  assert.equal(row.key, "fight:38:1:White wolf");
  assert.equal(row.option, "Disturb"); assert.equal(row.clickType, 1); assert.equal(row.reach, 10);
  const query = h.state.queries.at(-1);
  assert.equal(query.npc, dormant); assert.equal(query.npcId, 60002); assert.equal(query.requireCurrentTask, true);
});


test("pausing and resuming an automatic task retains variant selection and strict eligibility", async () => {
  const h = slayerHarness();
  assert.equal(h.driver.start(h.player, h.plan), null); await h.advance(4);
  assert.equal(h.driver.pause(h.player), true);
  const otherDefinition = { getName: () => "White wolf", getCombatLevel: () => 38, getSlayerLevel: () => 1 };
  h.state.targets = [{ ...h.npc, getId: () => 2, getIndex: () => 2, getCurrentDefinition: () => otherDefinition }];
  assert.equal(h.driver.resume(h.player), null); await h.advance(5);
  assert.ok(h.packets.some((p) => p.type === "npc_option" && p.index === 2));
  h.driver.stop(h.player);
});


test("dormant activation transitions directly into combat without resting the surfaced NPC", async () => {
  const h = slayerHarness();
  h.npc.option = "Disturb"; h.npc.clickType = 1; h.npc.reach = 10;
  h.state.onPacket = (packet) => { if (packet.type === "npc_option" && packet.clickType === 1) { h.npc.option = "Attack"; h.npc.clickType = 2; } };
  assert.equal(h.driver.start(h.player, h.plan), null);
  await h.advance(8);
  assert.deepEqual(h.packets.filter((p) => p.type === "npc_option").slice(0, 2).map((p) => p.clickType), [1, 2]);
  h.driver.stop(h.player);
});

test("a completed local population can reroute to another known task location", async () => {
  const h = slayerHarness(); h.state.spawnXs.push(200);
  assert.equal(h.driver.start(h.player, h.plan), null); await h.advance(4);
  const second = { ...h.npc, getId: () => 2, getIndex: () => 2 };
  h.state.targetsAt = (at) => at.getX() >= 200 ? [second] : [];
  h.state.active = false;
  await h.advance(310);
  assert.ok(h.walked.some((walk) => walk.x === 200), "searches a different site after the bounded local wait");
  assert.ok(h.packets.some((packet) => packet.type === "npc_option" && packet.index === 2));
  h.driver.stop(h.player);
});

test("a live cache morph is matched by its resolved task identity", () => {
  const h = taskScannerHarness();
  const morph = h.npc(60005, { getContentId: () => 60002, getCurrentDefinition: () => h.npc(60002).getCurrentDefinition() });
  const row = h.scanner.taskTarget(h.player, morph);
  assert.equal(row.combatNpcId, 60002); assert.equal(row.key, "fight:38:1:White wolf");
  assert.equal(h.state.queries.at(-1).npc, morph);
});


test("Wilderness-only tasks ask before creating a run or issuing any movement", async () => {
  const h = slayerHarness(); h.state.wilderness = () => true;
  assert.equal(h.driver.start(h.player, h.plan), null);
  assert.equal(h.state.dialogues.length, 0, "waits for the Auto-skill window to finish closing");
  await h.advance(1);
  assert.equal(h.state.dialogues.length, 1); assert.equal(h.driver.running().length, 0);
  assert.equal(h.planned.length, 0); assert.equal(h.walked.length, 0); assert.equal(h.packets.length, 0);
  h.state.dialogues[0].execute(2); await h.advance(2);
  assert.equal(h.driver.running().length, 0); assert.equal(h.walked.length, 0);
});

test("Wilderness consent is scoped to the run, reused on Resume, and requested again by fresh Start", async () => {
  const h = slayerHarness(); h.state.wilderness = () => true;
  h.driver.start(h.player, h.plan); await h.advance(1); h.state.dialogues[0].execute(1); await h.advance(4);
  assert.ok(h.packets.some((p) => p.type === "npc_option"));
  assert.ok(h.state.allowedContexts.every(Boolean));
  assert.equal(h.driver.pause(h.player), true);
  assert.equal(h.driver.resume(h.player), null); await h.advance(4);
  assert.equal(h.state.dialogues.length, 1, "Resume keeps consent for this assignment only");
  h.driver.stop(h.player);
  assert.equal(h.driver.start(h.player, h.plan), null);
  await h.advance(1);
  assert.equal(h.state.dialogues.length, 2); assert.equal(h.driver.running().length, 0);
});

test("a stale Wilderness confirmation cannot approve a reassignment with identical fields", async () => {
  const h = slayerHarness(); h.state.wilderness = () => true;
  h.driver.start(h.player, h.plan);
  await h.advance(1);
  h.emit("slayer:task-assigned", { player: h.player });
  h.state.dialogues[0].execute(1); await h.advance(2);
  assert.equal(h.driver.running().length, 0); assert.equal(h.walked.length, 0);
  assert.match(h.messages.at(-1), /task or run changed/);
});

test("public task locations remain preferred without requesting Wilderness access", async () => {
  const h = slayerHarness({ reachable: () => true }); h.state.wilderness = (x) => x >= 20;
  assert.equal(h.driver.start(h.player, h.plan), null); await h.advance(4);
  assert.equal(h.state.dialogues.length, 0);
  assert.deepEqual(h.planned[0].xs, [10]); assert.deepEqual(h.state.allowedContexts, [false]);
  h.driver.stop(h.player);
});

test("missing gear refuses a Wilderness task before offering entry consent", () => {
  const h = slayerHarness({ missing: "Equip Earmuffs or Slayer helmet" }); h.state.wilderness = () => true;
  assert.match(h.driver.start(h.player, h.plan), /Cannot start Slayer: Equip Earmuffs/);
  assert.equal(h.state.dialogues.length, 0); assert.equal(h.planned.length, 0);
});


test("Wilderness permission is opt-in at the real scanner boundary", () => {
  const h = taskScannerHarness();
  const npc = h.npc(60001, { getLocation: () => loc(1, 100) });
  assert.equal(h.scanner.taskTarget(h.player, npc), null);
  assert.ok(h.scanner.taskTarget(h.player, npc, { allowWilderness: true }));
  npc.eligible = false;
  assert.equal(h.scanner.taskTarget(h.player, npc, { allowWilderness: true }), null, "permission never bypasses the actual task match");
});


test("the exact area-tagged approach tile from the route is used instead of an NPC's anchor", async () => {
  const h = slayerHarness(); h.state.arrive = { x: 18, y: 0, z: 0, area: null };
  assert.equal(h.driver.start(h.player, h.plan), null); await h.advance(4);
  assert.equal(h.walked[0].x, 18); assert.equal(h.walked[0].reach, 0); assert.equal(h.walked[0].area, null);
  h.driver.stop(h.player);
});

test("a known spawn that dies during route search waits for its respawn", async () => {
  const h = slayerHarness();
  h.npc.getLocation = () => loc(20); h.state.worldNpcs = [h.npc];
  h.state.onPlan = () => { h.npc.getHitpoints = () => 0; h.state.onPlan = null; };
  assert.equal(h.driver.start(h.player, h.plan), null); await h.advance(4);
  assert.equal(h.driver.running().length, 1); assert.equal(h.packets.filter((p) => p.type === "npc_option").length, 0);
  h.npc.getHitpoints = () => 8; await h.advance(5);
  assert.ok(h.packets.some((p) => p.type === "npc_option"));
  h.driver.stop(h.player);
});

test("cancelling before the deferred Wilderness prompt prevents it from appearing", async () => {
  const h = slayerHarness(); h.state.wilderness = () => true;
  h.driver.start(h.player, h.plan);
  assert.equal(h.driver.cancel(h.player), true); await h.advance(2);
  assert.equal(h.state.dialogues.length, 0); assert.equal(h.walked.length, 0);
});


function scoredWolf(h, index, x, combat, penalty) {
  const npc = localWolf(h, index, x);
  const definition = { ...npc.getCurrentDefinition(), getCombatLevel: () => combat, routePenalty: penalty };
  npc.getCurrentDefinition = () => definition;
  return npc;
}

test("Slayer camps carry soft level costs and keep reachable higher-level fallbacks", async () => {
  for (const onlyStrongerReachable of [false, true]) {
    const h = slayerHarness({ reachable: x => !onlyStrongerReachable || x === 10 });
    h.state.spawnDefinitions.set(10, { ...h.npc.getCurrentDefinition(), getCombatLevel: () => 42, routePenalty: 80 });
    let selected;
    h.state.onPlan = destination => { selected = destination; };
    assert.equal(h.driver.start(h.player, h.plan), null); await h.advance(4);
    assert.deepEqual(h.planned[0].xs, [20, 30, 10], "distance plus level cost, never filtering out stronger spawns");
    assert.equal(h.walked[0].x, onlyStrongerReachable ? 10 : 20);
    assert.equal(selected.routePenalty, onlyStrongerReachable ? 80 : 0, "the planner receives the full soft cost");
    assert.ok(attacks(h).length > 0);
    h.driver.stop(h.player);
  }
});

test("arrival chooses a suitable member of the same camp instead of a closer overlevel variant", async () => {
  const h = slayerHarness();
  h.state.targets = [scoredWolf(h, 2, 21, 42, 80), scoredWolf(h, 3, 26, 22, 0)];
  assert.equal(h.driver.start(h.player, h.plan), null); await h.advance(4);
  assert.deepEqual(attacks(h), [3]);
  h.driver.stop(h.player);
});

test("continued Slayer level preference keeps defenders and the current pack ahead of distant weak targets", async () => {
  const h = slayerHarness(); h.npc.getLocation = () => loc(20);
  h.driver.start(h.player, h.plan); await h.advance(4);
  h.state.onPacket = () => { h.state.active = true; };
  const strong = scoredWolf(h, 2, 21, 42, 80), weak = scoredWolf(h, 3, 27, 22, 0), far = scoredWolf(h, 4, 34, 22, 0);
  h.state.targets = [strong, far, weak];
  killWolf(h, h.npc); await h.advance(5);
  assert.deepEqual(attacks(h), [1, 3], "a suitable local variant beats a closer stronger one");
  h.state.targets = [far, strong];
  killWolf(h, weak); await h.advance(5);
  assert.deepEqual(attacks(h), [1, 3, 2], "the local pack still beats a cheaper distant target");
  const defender = scoredWolf(h, 5, 42, 72, 200);
  defender.getCombat = () => ({ getTarget: () => h.player });
  h.state.targets = [scoredWolf(h, 6, 22, 22, 0), defender];
  killWolf(h, strong); await h.advance(5);
  assert.deepEqual(attacks(h), [1, 3, 2, 5], "an eligible attacker takes priority regardless of level cost");
  h.driver.stop(h.player);
});

test("Slayer suitability uses surfaced combat level without relaxing eligibility or gear", () => {
  const h = taskScannerHarness();
  assert.equal(h.scanner.taskSpawn(h.player, 60001, loc(1)).routePenalty, 12);
  h.state.playerCombat = 25;
  assert.equal(h.scanner.taskSpawn(h.player, 60001, loc(1)).routePenalty, 0);
  h.state.playerCombat = 40;
  assert.equal(h.scanner.taskSpawn(h.player, 60002, loc(1)).routePenalty, 0);
  h.state.playerCombat = 22;
  const dormant = h.scanner.taskTarget(h.player, h.npc(60004));
  assert.equal(dormant.combatLevel, 38);
  assert.equal(dormant.routePenalty, 64, "dormant level zero does not make a strong encounter look easy");
  h.state.playerCombat = NaN;
  assert.equal(h.scanner.taskSpawn(h.player, 60002, loc(1)).routePenalty, 0, "unknown player level has a neutral cost");
  h.state.playerCombat = 126;
  h.state.gear = "Required item missing";
  assert.equal(h.scanner.taskSpawn(h.player, 60002, loc(1)).reason, h.state.gear);
  assert.equal(h.scanner.taskSpawn(h.player, 60003, loc(1)), null, "low cost cannot grant an unassigned boss");
  assert.equal(h.scanner.taskSpawn(h.player, 60002, loc(1,100)), null, "low cost cannot authorize Wilderness");
  h.state.matching.clear();
  assert.equal(h.scanner.taskSpawn(h.player, 60002, loc(1)), null, "the exact task check still applies");
});

test("Slayer scanner ranks distance plus level cost and restores nearest ordering after leveling", () => {
  const h = taskScannerHarness();
  const nearStrong = h.npc(60002), farWeak = h.npc(60001, { getLocation: () => loc(6), getSpawnPosition: () => loc(1) });
  h.state.targets = [nearStrong, farWeak];
  h.state.playerCombat = 30;
  assert.deepEqual(h.scanner.taskTargets(h.player, { x: 0, y: 0, z: 0 }, 30).map(t => t.npcId), [60001, 60002]);
  h.state.playerCombat = 50;
  assert.deepEqual(h.scanner.taskTargets(h.player, { x: 0, y: 0, z: 0 }, 30).map(t => t.npcId), [60002, 60001]);
});

const { createTravel } = require("../plugins/0-tsps-autoskill/autoskill/travel");

function walkingFixture({ x = 196, y = 200, z = 0, area = null, floor, isWild = () => false, emit = () => {} } = {}) {
  class Location {
    constructor(x, y, z) { this.x = x; this.y = y; this.z = z; }
    getX() { return this.x; }
    getY() { return this.y; }
    getZ() { return this.z; }
  }
  const empty = { getItems: () => [] };
  const player = {
    getLocation: () => new Location(x, y, z), getPrivateArea: () => area,
    getInventory: () => empty, getEquipment: () => empty, getPacketSender: () => ({}),
  };
  const region = { isLoaded: () => true, hasFloor: floor };
  const core = {
    Location,
    RegionManager: {
      getRegion: () => region, getRegionid: () => region,
      getClipping: (tx, ty, plane, scene) => ty === 200 && (scene
        ? tx >= 196 && tx <= 200 && plane === 1 : tx >= 196 && tx <= 212 && plane === (area ? 0 : z)) ? 0 : BLOCKED,
    },
    MapObjects: { mapObjects: new Map(), getHash: () => "" },
    Wilderness: { isInLocation: (where) => isWild(where.getX()), intersectsArea: () => true },
  };
  return {
    travel: createTravel({ core, emit }), ctx: { player, stopped: () => false, slayer: true },
    moveTo: (tx, ty, tz) => { x = tx; y = ty; z = tz; },
  };
}

test("a normal Slayer route stays outside Wilderness and can walk out when already inside", async () => {
  const isWild = (x) => x >= 202 && x <= 205;
  const across = { x: 207, y: 200, z: 0, area: null };
  const outside = walkingFixture({ isWild });
  assert.equal(await outside.travel.planNearest(outside.ctx, [across], 0), null);
  assert.equal((await outside.travel.planNearest({ ...outside.ctx, allowWilderness: true }, [across], 0)).destination, across);
  const inside = walkingFixture({ x: 204, isWild });
  assert.equal((await inside.travel.planNearest(inside.ctx, [across], 0)).destination, across);
});

test("an instance uses its own clipping and an advertised exit to reach public spawns", async () => {
  const area = { usesTemplateMap: () => true };
  const exit = { type: "transports", from: [200, 200, 1], to: [204, 200, 0], menu: "Use Portal", ticks: 1 };
  const { travel, ctx } = walkingFixture({
    area, z: 1, emit: (event, request) => {
      if (event === "travel:connections" && request.from.area === area && request.to.area === null) request.connections = [exit];
    },
  });
  const target = { x: 211, y: 200, z: 0, area: null };
  const route = await travel.planNearest(ctx, [target], 0);
  assert.ok(route);
  assert.deepEqual(route.arrive, target);
  assert.deepEqual(route.legs.map((leg) => leg.kind), ["walk", "transport", "walk"]);
  assert.equal(route.legs[0].area, area);
  assert.equal(route.legs[1].transport, exit);
  assert.equal(route.legs[2].area, null);
});

test("the route can end on the far side of a dormant monster's footprint", async () => {
  const destination = { x: 201, y: 195, z: 0, size: 3, reach: 3 };
  const { travel, ctx } = walkingFixture();
  const route = await travel.planNearest(ctx, [destination], 1);
  assert.equal(route?.destination, destination);
  assert.deepEqual(route.arrive, { x: 198, y: 200, z: 0, area: null });
});

test("ordinary clipping alone does not let a Slayer route walk through an empty upper floor", async () => {
  const from = walkingFixture({ z: 1, floor: (x) => x !== 199 });
  const here = { x: 198, y: 200, z: 1, area: null };
  const across = { x: 200, y: 200, z: 1, area: null };
  assert.deepEqual((await from.travel.planNearest(from.ctx, [here], 0)).arrive, here);
  assert.equal(await from.travel.planNearest(from.ctx, [across], 0), null);
});

test("regular walks block missing upper floors and still walk between tiles on a real floor", async () => {
  const { travel, ctx, moveTo } = walkingFixture({ x: 198, z: 1, floor: (x) => x !== 199 });
  const packets = [];
  const walking = {
    ...ctx, slayer: false, busy: () => false, sleep: async () => {},
    send(packet) {
      packets.push(packet);
      moveTo(packet.worldX, packet.worldY, 1);
    },
  };
  assert.equal(await travel.walk(walking, { x: 200, y: 200, z: 1 }, 0), "There's no way there from here.");
  assert.deepEqual(packets, []);
  assert.equal(await travel.walk(walking, { x: 197, y: 200, z: 1 }, 0), "arrived");
  assert.equal(packets[0]?.worldX, 197);
});

test("task scanner rejects unlisted camps but preserves a listed spawn that has wandered", () => {
  const h = taskScannerHarness();
  const outside = h.npc(60001, { getLocation: () => loc(10) });
  assert.equal(h.scanner.taskTarget(h.player, outside), null, "canonical task credit alone does not authorize an unlisted camp");
  const wandered = h.npc(60002, { getLocation: () => loc(10), getSpawnPosition: () => loc(1) });
  assert.equal(h.scanner.taskTarget(h.player, wandered).wikiLocation, "Fixture camp");
  const arrivedFromOutside = h.npc(60001, { getLocation: () => loc(1), getSpawnPosition: () => loc(10) });
  assert.equal(h.scanner.taskTarget(h.player, arrivedFromOutside), null, "walking near a listed spawn does not relabel an unlisted NPC");
  h.state.matching.clear();
  assert.equal(h.scanner.taskTarget(h.player, wandered), null, "Wiki membership never grants Slayer credit");
});

test("Slayer escapes a stronger incidental NPC before resuming the same camp", async () => {
  const h = slayerHarness();
  const wolf = {
    ...h.npc, getLocation: () => loc(21),
  };
  const stronger = {
    eligible: false, getId: () => 9, getIndex: () => 9, getHitpoints: () => 25,
    getLocation: () => loc(22), getSpawnPosition: () => loc(22),
    getCurrentDefinition: () => ({
      getCombatLevel: () => 70, getName: () => "Ice warrior", getAggressionRange: () => 8,
    }),
    getCombat: () => ({ getTarget: () => pursuing ? h.player : null }),
  };
  let pursuing = false;
  let refuge = null;
  h.state.targets = [wolf];
  h.state.worldNpcs = [stronger];
  h.state.onEscape = (tile) => { refuge = tile; pursuing = false; };
  assert.equal(h.driver.start(h.player, h.plan), null);
  await h.advance(3);
  assert.deepEqual(attacks(h), [1], "the intended wolf counts even above the player's combat level");

  pursuing = true; // NPC targets the player before the first hit is recorded.
  await h.advance(1);
  assert.ok(refuge);
  assert.ok(Math.max(Math.abs(refuge.x - 22), Math.abs(refuge.y)) > 8, "route ends outside aggression range");
  assert.ok(h.packets.some((packet) => packet.type === "move" && packet.run === true), "escape uses a run click");
  assert.deepEqual(attacks(h), [1], "the stronger incidental monster is not attacked");
  h.state.attacker = stronger;
  await h.advance(4);
  assert.deepEqual(attacks(h), [1], "last attacker must expire before returning");

  h.state.attacker = null;
  await h.advance(5);
  assert.deepEqual(attacks(h), [1, 1], "returns to the same wolf camp once pursuit clears");
  assert.equal(h.driver.running().length, 1);
  h.driver.cancel(h.player);
});

test("Slayer rebuilds its walking route after a safety detour changes position", async () => {
  const { travel, ctx, moveTo } = walkingFixture();
  const steps = [];
  ctx.busy = () => false;
  ctx.send = ({ worldX, worldY }) => steps.push({ x: worldX, y: worldY });
  ctx.sleep = async () => {
    if (steps.length === 1) {
      moveTo(197, 200, 0);
      return true;
    }
    const { x, y } = steps.at(-1);
    moveTo(x, y, 0);
    return false;
  };
  const initialLegs = [{ kind: "walk", area: null, tiles: [{ x: 196, y: 200, z: 0 }, { x: 204, y: 200, z: 0 }] }];
  const goal = { x: 212, y: 200, z: 0, area: null };
  assert.equal(await travel.walk(ctx, goal, 0, { initialLegs }), "arrived");
  assert.deepEqual(steps.slice(0, 2), [{ x: 204, y: 200 }, { x: 198, y: 200 }], "replans from the refuge");
  assert.deepEqual(steps.at(-1), { x: 212, y: 200 }, "still arrives at the original destination");
});

function taskBank(x, name, booths = true) {
  const at = { x, y: 0, z: 0 };
  return { at, key: "bank:" + x + ",0,0", name, label: name, bankers: [],
    booths: booths ? [{ ...at, id: x }] : [] };
}

test("Slayer previews a bank near its targets and resolves reachable banks from the actual camp", async () => {
  const h = slayerHarness();
  const bankAtStart = taskBank(1, "Starting bank");
  const unreachable = taskBank(22, "Restricted bank");
  const available = taskBank(24, "Reachable bank");
  h.state.banksAt = (at) => at.x >= 10 ? [unreachable, available] : [bankAtStart];
  h.state.bankReachable = (bank) => bank !== unreachable;
  h.state.onPacket = (packet) => { if (packet.type === "object_option") h.state.bankOpen = true; };
  h.state.freeSlots = 0;

  assert.equal(await h.driver.taskBankPreview(h.player, h.plan.picks), available, "preview checks reachability from the predicted camp");
  assert.equal(h.state.bankPlans[0].origin.x, 20);
  assert.deepEqual(h.walked, [], "preview does not move the player");
  assert.equal(h.driver.start(h.player, { ...h.plan, whenFull: "bank:nearest-task" }), null);
  await h.advance(3);
  assert.equal(h.state.bankPlans[1].origin.x, 21, "actual bank search starts where the run reaches the task");
  assert.deepEqual(h.walked.map((step) => step.x), [20, 21, available.at.x]);
  assert.ok(h.packets.some((packet) => packet.type === "object_option" && packet.x === available.at.x));
  h.driver.cancel(h.player);
});

test("an unusable automatic Slayer bank is retried, and an explicit override is used as picked", async () => {
  const unavailable = taskBank(22, "Unusable bank", false);
  const fallback = taskBank(24, "Fallback bank");
  const explicit = taskBank(28, "Chosen bank");
  for (const whenFull of ["bank:nearest-task", explicit.key]) {
    const h = slayerHarness();
    h.state.banksAt = () => [unavailable, fallback, explicit];
    h.state.onPacket = (packet) => { if (packet.type === "object_option") h.state.bankOpen = true; };
    h.state.freeSlots = 0;

    assert.equal(h.driver.start(h.player, { ...h.plan, whenFull }), null);
    await h.advance(3);
    if (whenFull === explicit.key) {
      assert.deepEqual(h.walked.map((step) => step.x), [20, 21, explicit.at.x]);
      assert.equal(h.state.bankPlans, undefined, "explicit picks bypass the automatic search");
    } else {
      assert.deepEqual(h.walked.map((step) => step.x), [20, 21, unavailable.at.x, fallback.at.x]);
      assert.ok(!h.state.bankPlans[1].banks.includes(unavailable));
      assert.equal(h.state.bankPlans[1].origin.x, 21, "retry still chooses from the camp");
    }
    h.driver.cancel(h.player);
  }
});

test("Combat with a selected on-task monster looks for its automatic bank from that monster", async () => {
  const h = slayerHarness();
  const bank = taskBank(23, "Combat bank");
  h.npc.getLocation = () => loc(20);
  h.state.banksAt = (at) => at.x === 20 ? [bank] : [];
  h.state.onPacket = (packet) => { if (packet.type === "object_option") h.state.bankOpen = true; };
  h.state.freeSlots = 0;
  const plan = { ...h.plan, whenFull: "bank:nearest-task", picks: [{ key: "fight:25:1:Wolf", label: "Wolf", weight: 1 }] };

  assert.equal(await h.driver.taskBankPreview(h.player, plan.picks), bank);
  assert.equal(h.driver.start(h.player, plan), null);
  await h.advance(3);
  assert.equal(h.state.bankPlans[0].origin.x, 20);
  assert.deepEqual(h.walked.map((step) => step.x), [bank.at.x]);
  assert.ok(h.packets.some((packet) => packet.type === "object_option"));
  h.driver.cancel(h.player);
});

test("resuming after a pickup at the edge of a Slayer camp goes straight to the next monster", async () => {
  const h = slayerHarness();
  h.npc.getLocation = () => loc(20);
  h.state.pack.push(testItem(SLAYER_TEST_FOOD));
  h.driver.start(h.player, h.plan);
  await h.advance(4);
  killWolf(h, h.npc);
  h.state.targets = [localWolf(h, 2, 29)];
  assert.equal(h.driver.pause(h.player), true);
  h.moveTo(29);
  h.state.pack.push(testItem(526));
  const walksBeforeResume = h.walked.length;
  assert.equal(h.driver.resume(h.player), null);
  await h.advance(5);
  assert.deepEqual(attacks(h), [1, 2]);
  assert.deepEqual(h.walked.slice(walksBeforeResume).map((step) => step.x), [29]);
  assert.equal(h.planned.length, 1, "keeps the established camp instead of routing to it again");
  h.driver.stop(h.player);
});

function stockSlayerBank(h, { refill = true } = {}) {
  const bank = taskBank(24, "Reachable bank");
  h.state.banksAt = () => [taskBank(22, "Blocked bank"), bank];
  h.state.bankReachable = (candidate) => candidate === bank;
  h.state.stock.set(SLAYER_TEST_FOOD, 5);
  h.state.onPacket = (packet) => {
    if (packet.type === "object_option") {
      h.state.bankOpen = true;
      h.state.attacker = null;
    }
    if (packet.type === "inventory_action" && packet.option === "Eat") {
      h.state.pack.splice(packet.slot, 1);
      h.state.hitpoints = 99;
    }
    if (packet.option === "Deposit-All") {
      h.state.pack = h.state.pack.filter((item) => item.getId() !== packet.itemId);
    }
    if (refill && packet.option === "Withdraw-1") h.state.pack.push(testItem(packet.itemId));
    if (packet.type === "interface_close") h.state.bankOpen = false;
  };
  return { ...h.plan, whenFull: "bank:nearest-task", autoBank: true };
}

test("Slayer restocks its carried food promptly during a fight, even with only a potion selected", async () => {
  const h = slayerHarness({ supplyPicks: new Map([[SLAYER_TEST_POTION, 1]]) });
  h.npc.getLocation = () => loc(20);
  h.state.pack.push(testItem(SLAYER_TEST_FOOD));
  const plan = stockSlayerBank(h);
  assert.equal(h.driver.start(h.player, plan), null);
  await h.advance(4);
  assert.deepEqual(attacks(h), [1]);
  assert.deepEqual(h.walked.map((step) => step.x), [20, 20, 20]);

  h.state.hitpoints = 40;
  h.state.attacker = h.npc;
  await h.advance(12);

  assert.ok(h.packets.some((packet) => packet.option === "Withdraw-1" && packet.itemId === SLAYER_TEST_FOOD));
  assert.deepEqual(h.walked.map((step) => step.x).slice(3, 5), [24, 20], "banks at the reachable bank and returns to camp");
  assert.equal(h.state.pack[0]?.getId(), SLAYER_TEST_FOOD);
  assert.ok(attacks(h).length >= 2, "combat resumes after restocking");
  h.state.hitpoints = 40;
  await h.advance(12);
  assert.equal(h.packets.filter((packet) => packet.option === "Withdraw-1" && packet.itemId === SLAYER_TEST_FOOD).length, 2,
    "a later genuine shortage can refill even if there has been no kill yet");
  h.driver.stop(h.player);
});

test("Slayer Resume remembers depleted food and deposits the item picked up during pause", async () => {
  const h = slayerHarness({ supplyPicks: new Map() });
  h.npc.getLocation = () => loc(20);
  h.state.pack.push(testItem(SLAYER_TEST_FOOD));
  assert.equal(h.driver.start(h.player, stockSlayerBank(h)), null);
  await h.advance(4);
  assert.equal(h.driver.pause(h.player), true);
  h.state.pack = [testItem(526)];
  h.moveTo(21);
  assert.equal(h.driver.resume(h.player), null);
  await h.advance(12);

  assert.ok(h.packets.some((packet) => packet.option === "Deposit-All" && packet.itemId === 526));
  assert.ok(h.packets.some((packet) => packet.option === "Withdraw-1" && packet.itemId === SLAYER_TEST_FOOD));
  assert.equal(h.state.pack[0]?.getId(), SLAYER_TEST_FOOD);
  assert.equal(h.planned.length, 1, "the saved camp is used after the bank");
  h.driver.stop(h.player);
});

test("Slayer stops at the bank if its food withdrawal does not replenish the pack", async () => {
  const h = slayerHarness({ supplyPicks: new Map([[SLAYER_TEST_FOOD, 1]]) });
  h.npc.getLocation = () => loc(20);
  h.state.pack.push(testItem(SLAYER_TEST_FOOD));
  assert.equal(h.driver.start(h.player, stockSlayerBank(h, { refill: false })), null);
  await h.advance(4);
  h.state.hitpoints = 40;
  await h.advance(13);

  assert.equal(h.player.getLocation().getX(), 24);
  assert.equal(h.driver.status(h.player), null);
  assert.match(h.messages.at(-1), /bank couldn't replenish your food/i);
  assert.deepEqual(attacks(h), [1]);
});

test("Slayer uses a reachable bank for food with no full-inventory banking selected", async () => {
  for (const refill of [true, false]) {
    const h = slayerHarness({ supplyPicks: new Map([[SLAYER_TEST_FOOD, 1]]) });
    h.npc.getLocation = () => loc(20);
    h.state.pack.push(testItem(SLAYER_TEST_FOOD));
    const plan = { ...stockSlayerBank(h, { refill }), whenFull: "stop", autoBank: false };
    assert.equal(h.driver.start(h.player, plan), null);
    await h.advance(4);
    h.state.pack = [];
    await h.advance(14);

    assert.ok(h.packets.some((packet) => packet.option === "Withdraw-1" && packet.itemId === SLAYER_TEST_FOOD));
    if (refill) {
      assert.equal(h.player.getLocation().getX(), 20);
      assert.ok(attacks(h).length >= 2);
      h.driver.stop(h.player);
    } else {
      assert.equal(h.player.getLocation().getX(), 24);
      assert.equal(h.driver.status(h.player), null);
      assert.match(h.messages.at(-1), /bank couldn't replenish your food/i);
    }
  }
});

test("resuming from outside an approved Wilderness camp keeps the assignment consent and returns to that camp once", async () => {
  const h = slayerHarness();
  h.state.wilderness = () => true;
  h.npc.getLocation = () => loc(20);
  assert.equal(h.driver.start(h.player, h.plan), null);
  await h.advance(1);
  h.state.dialogues[0].execute(1);
  await h.advance(4);
  assert.equal(h.driver.pause(h.player), true);
  h.moveTo(120);
  const before = h.walked.length;
  assert.equal(h.driver.resume(h.player), null);
  await h.advance(4);

  assert.equal(h.state.dialogues.length, 1);
  assert.equal(h.planned.length, 1);
  assert.deepEqual(h.walked.slice(before).map((step) => step.x), [20, 20], "returns to the saved camp and approaches the next NPC");
  assert.ok(h.state.walkContexts.slice(before).every(Boolean), "the same assignment keeps its Wilderness travel permission");
  h.driver.stop(h.player);
});
