const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { join, dirname } = require("node:path");
const { runInNewContext } = require("node:vm");

// Exercise real make-run startup/restocking with only the travel service replaced. A pathfinding failure must
// not reinterpret an explicit Varrock choice as permission to bank at the nearer Cooking Guild.
const filename = join(__dirname, "../plugins/0-tsps-autoskill/autoskill/driver.js");
const ownRequire = createRequire(filename);
const varrock = { key: "bank:3185,3436,0", label: "Varrock bank", at: { x: 3185, y: 3436, z: 0 }, booths: [], bankers: [] };
const guild = { key: "bank:3145,3449,0", label: "Cooking Guild bank", at: { x: 3145, y: 3449, z: 0 }, booths: [], bankers: [] };

function harness({ listed = [guild, varrock], all = listed, arrive = false, bankInfo } = {}) {
  const walked = [], messages = [];
  const module = { exports: {} };
  const require = (name) => name === "./travel" ? { createTravel: () => ({ available: () => true,
    walk: async (_, at) => { walked.push(at); return arrive ? "arrived" : "No route"; } }) } : ownRequire(name);
  runInNewContext(readFileSync(filename, "utf8"), { require, module, exports: module.exports, __dirname: dirname(filename), console });
  const recipe = { key: "cook:lobster", label: "Cook lobster", doing: "cooking lobster", skill: "Cooking", inputs: [] };
  const player = {
    getLocation: () => ({ getX: () => 3160, getY: () => 3440, getZ: () => 0 }),
    getInventory: () => ({ getItems: () => [], getAmount: () => 0 }),
    getSkillManager: () => ({ getMaxLevel: () => 99 }), getHitpoints: () => 99,
    getInterfaceId: () => -1, getPacketSender: () => ({ sendMessage: (message) => messages.push(message) }),
    getUsername: () => "BankChoiceTest",
  };
  const driver = module.exports.createDriver({
    api: { onCustomEvent() {}, onNpcDeath() {} }, core: { World: { getProcessCycle: () => 0 }, Bank: {}, Skill: { HITPOINTS: 3 } },
    settings: {}, scanner: { banks: (_, __, options) => options?.radius === Infinity ? all : listed, bankInfo },
    maker: { recipeOf: () => recipe, unavailable: () => null, hasSet: () => false }, say() {}, onChange() {},
  });
  return { driver, player, walked, messages, plan: { family: "make", whenFull: varrock.key, picks: [{ key: recipe.key, weight: 1 }] } };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("an unreachable selected bank stops a cooking run without trying nearer banks", async () => {
  const h = harness();
  assert.equal(h.driver.start(h.player, h.plan), null);
  await settle();
  assert.deepEqual(h.walked, [varrock.at]);
  assert.match(h.messages.at(-1), /couldn't reach Varrock bank.*Choose another bank/);
  assert.equal(h.driver.status(h.player), null);
});

test("a reachable selected bank is used even when Cooking Guild is nearer", async () => {
  const h = harness({ arrive: true });
  assert.equal(h.driver.start(h.player, h.plan), null);
  await settle();
  assert.deepEqual(h.walked, [varrock.at]);
  assert.match(h.messages.at(-1), /no one to bank with there/); // This fixture has no booths; reaching them is enough.
});

test("a chosen bank outside the nearby scan is resolved from the complete bank list", async () => {
  const h = harness({ listed: [guild], all: [guild, varrock] });
  assert.equal(h.driver.start(h.player, h.plan), null);
  await settle();
  assert.deepEqual(h.walked, [varrock.at]);
});

test("an unavailable bank is not replaced, even when resuming a recent run", () => {
  const h = harness({ listed: [guild] });
  assert.match(h.driver.start(h.player, { ...h.plan, recent: true }), /selected bank is unavailable/);
  assert.deepEqual(h.walked, []);
});

test("nearest-bank plans still try another bank after a route failure", async () => {
  const h = harness();
  assert.equal(h.driver.start(h.player, { ...h.plan, whenFull: "bank:nearest" }), null);
  await settle();
  assert.deepEqual(h.walked, [guild.at, varrock.at]);
});

test("an automatically suggested atlas bank can fall back after a route failure", async () => {
  const h = harness();
  assert.equal(h.driver.start(h.player, { ...h.plan, bank: varrock, fallbackBanks: [guild, varrock] }), null);
  await settle();
  assert.deepEqual(structuredClone(h.walked), [varrock.at, guild.at]);
});

test("a bank whose access check fails is skipped before any walking", async () => {
  const h = harness({ bankInfo: (bank) => ({ reason: bank.key === varrock.key ? "Needs an unlock" : null }) });
  assert.equal(h.driver.start(h.player, { ...h.plan, bank: varrock, fallbackBanks: [guild] }), null);
  await settle();
  assert.deepEqual(h.walked, [guild.at]);
});


// Real combat loop and death/loot callbacks; only travel, the world clock and game entities are stand-ins.
function combatHarness({ food = 28, selected = 5, fighting = true, slots = 28, drops = null, packIds, supplySettings } = {}) {
  const FOOD = 333, LOOT = 1739;
  const item = (id) => ({ getId: () => id, getAmount: () => 1 });
  const pack = (packIds ?? Array.from({ length: slots }, (_, i) => i < food ? FOOD : LOOT)).map(item);
  const attributes = new Map();
  const packets = [], walked = [], messages = [];
  let cycle = 0, hp = 99, active = false, death, finishedKit;
  const at = { x: 3257, y: 3267, z: 0 };
  const location = { getX: () => at.x, getY: () => at.y, getZ: () => at.z };
  const definition = { getName: () => "Cow" };
  const npc = { getId: () => 81, getCurrentDefinition: () => definition, getLocation: () => location,
    getHitpoints: () => active ? 8 : 0, isRegistered: () => true };
  const groundItems = (drops ?? [{ id: LOOT }]).map((drop) => ({
    getItem: () => item(drop.id), getTick: () => drop.age ?? 0,
    getPosition: () => ({ getX: () => at.x + (drop.dx ?? 0), getY: () => at.y, getZ: () => at.z }),
  }));
  const player = {
    getAttribute: (key) => attributes.get(key), setAttribute: (key, value) => attributes.set(key, value),
    getLocation: () => location, getUsername: () => "FullFoodTest", getInterfaceId: () => -1,
    getHitpoints: () => hp, getSkillManager: () => ({ getMaxLevel: () => 99 }),
    getInventory: () => ({ getItems: () => pack, getFreeSlots: () => 28 - pack.length,
      getAmount: (id) => pack.filter((each) => each.getId() === id).length }),
    getPacketSender: () => ({ sendMessage: (message) => messages.push(message) }),
  };
  const module = { exports: {} };
  const require = (name) => {
    if (name === "./travel") return { createTravel: () => ({ available: () => true,
      walk: async (_, destination) => { walked.push(destination); return "No route"; } }) };
    if (name.endsWith("Food.plugin")) return { isFoodItem: (id) => id === FOOD };
    return ownRequire(name);
  };
  runInNewContext(readFileSync(filename, "utf8"), { require, module, exports: module.exports, __dirname: dirname(filename), console });
  const kind = { unavailable: () => null, fight: fighting, skill: fighting ? "Combat" : "Mining", active: () => active, produces: [LOOT] };
  const driver = module.exports.createDriver({
    api: { onCustomEvent() {}, onNpcDeath(callback) { death = callback; }, getItemOnGroundManager: () => ({
      ownedBy: () => groundItems, exists: (ground) => groundItems.includes(ground),
    }) },
    core: { World: { getProcessCycle: () => cycle }, Bank: {}, Skill: { HITPOINTS: 3 },
      ItemDefinition: { forId: (id) => ({ isStackable: () => false, getHighAlchValue: () => id === 526 ? 1 : id * 10 }) },
      dispatchClientMessages: (_, sent) => {
        packets.push(...sent);
        for (const packet of sent) {
          if (packet.type === "npc_option") active = true;
          if (packet.type === "inventory_action" && packet.option === "Eat") { pack.splice(packet.slot, 1); hp = 99; }
          if (packet.type === "ground_item_action" && pack.length < 28) {
            const index = groundItems.findIndex((drop) => drop.getItem().getId() === packet.itemId && drop.getPosition().getX() === packet.x);
            if (index >= 0) { pack.push(item(packet.itemId)); groundItems.splice(index, 1); }
          }
          if (packet.type === "inventory_action" && packet.option === "Bury") pack[packet.slot] = item(-1);
        }
        return true;
      },
    },
    settings: { scanRadius: 30, buryBones: Boolean(drops) },
    scanner: { banks: () => [varrock], kindOf: () => kind, gathering: () => false, fightKey: () => "fight:cow",
      toolIds: new Set(), targets: () => [{ ...at, kind: "npc", index: 1, npcId: 81, npc, clickType: 2 }] },
    supplies: supplySettings ?? { picks: () => new Map([[FOOD, selected]]), isSupply: (id) => id === FOOD, isFood: (id) => id === FOOD,
      nextDrink: () => null, lootWorth: () => 0 },
    maker: { bankCount: () => 100, isBone: (id) => id === 526 }, say() {},
    onChange(_, running, job) { if (!running) finishedKit = job.kit; },
  });
  const plan = { whenFull: varrock.key, autoBank: true,
    picks: [{ key: fighting ? "fight:cow" : "mine:ore", label: fighting ? "Cows" : "Ore", weight: 1 }] };
  const advance = async (ticks) => {
    for (let i = 0; i < ticks; i++) { cycle++; driver.tick(); await settle(); }
  };
  return { driver, player, plan, pack, packets, walked, messages, advance,
    get finishedKit() { return finishedKit; },
    hurt: () => { hp = 20; }, kill: () => { active = false; death({ killer: player, npc, location: at }); } };
}

test("a fresh combat run selects the most carried food for refills and Resume keeps that selection", (t) => {
  const TROUT = 333, LOBSTER = 379, PRAYER_POTION = 2434;
  const Food = require("../plugins/items/Food.plugin");
  const { createSupplies } = require("../plugins/0-tsps-autoskill/autoskill/supplies");
  t.mock.method(Food, "isFoodItem", (id) => id === TROUT || id === LOBSTER);
  const supplySettings = createSupplies({ api: { persistAttribute() {} }, core: {}, settings: {} });
  const h = combatHarness({ packIds: [...Array(5).fill(TROUT), ...Array(6).fill(LOBSTER)], supplySettings });
  supplySettings.setAmount(h.player, TROUT, 12);
  supplySettings.setAmount(h.player, PRAYER_POTION, 2);

  assert.equal(h.driver.start(h.player, h.plan), null);
  const selected = new Map([[LOBSTER, 6], [PRAYER_POTION, 2]]);
  assert.deepEqual(supplySettings.picks(h.player), selected);
  assert.equal(h.driver.pause(h.player), true);
  assert.equal(h.finishedKit.get(LOBSTER), 6);
  assert.equal(h.finishedKit.has(TROUT), false);

  h.pack.splice(5, 6);
  assert.equal(h.driver.resume(h.player), null);
  assert.deepEqual(supplySettings.picks(h.player), selected);
  h.driver.stop(h.player);
});

test("food detection requires five of one type and keeps the configured amount for a matching pick", (t) => {
  const TROUT = 333, LOBSTER = 379, NOTED_LOBSTER = 380;
  const Food = require("../plugins/items/Food.plugin");
  const { createSupplies } = require("../plugins/0-tsps-autoskill/autoskill/supplies");
  t.mock.method(Food, "isFoodItem", (id) => id === TROUT || id === LOBSTER);
  const supplies = createSupplies({ api: { persistAttribute() {} }, core: {}, settings: {} });
  const { player } = combatHarness();
  supplies.setAmount(player, TROUT, 18);

  supplies.selectCarriedFood(player, new Map([[LOBSTER, 4], [TROUT, 3], [NOTED_LOBSTER, 25]]));
  assert.deepEqual(supplies.picks(player), new Map([[TROUT, 18]]));
  supplies.selectCarriedFood(player, new Map([[LOBSTER, 5], [TROUT, 5]]));
  assert.deepEqual(supplies.picks(player), new Map([[TROUT, 18]]), "the existing selection wins a tie");
  supplies.selectCarriedFood(player, new Map([[LOBSTER, 5]]));
  assert.deepEqual(supplies.picks(player), new Map([[LOBSTER, 5]]), "exactly five qualifies");
});

test("keep picks override loot exclusions and survive a pause and resume", () => {
  const HIDE = 1739;
  const h = combatHarness({ packIds: [HIDE, HIDE, 333] });
  const plan = { ...h.plan, keepItems: [[HIDE, 2]] };
  assert.equal(h.driver.start(h.player, plan), null);
  assert.equal(h.driver.pause(h.player), true);
  assert.equal(h.finishedKit.get(HIDE), 2);
  assert.equal(h.driver.resume(h.player), null);
  h.driver.stop(h.player);
  assert.equal(h.finishedKit.get(HIDE), 2);
});

test("combat starts with 28 selected food even when the food tab asks for only five", async () => {
  const h = combatHarness();
  assert.equal(h.driver.start(h.player, h.plan), null);
  await settle();
  assert.ok(h.packets.some((packet) => packet.type === "npc_option"), h.messages.join(" / "));
  assert.equal(h.pack.length, 28);
  assert.deepEqual(h.walked, []);
  h.driver.stop(h.player);
});

test("a full food inventory does not top up missing supplies before fighting", async () => {
  const h = combatHarness({ food: 27, selected: 28 });
  assert.equal(h.driver.start(h.player, h.plan), null);
  await settle();
  assert.ok(h.packets.some((packet) => packet.type === "npc_option"));
  assert.deepEqual(h.walked, []);
  h.driver.stop(h.player);
});

test("starting combat with 27 food and an empty slot skips a one-food top-up", async () => {
  const h = combatHarness({ food: 27, selected: 28, slots: 27 });
  assert.equal(h.driver.start(h.player, h.plan), null);
  await settle();
  assert.ok(h.packets.some((packet) => packet.type === "npc_option"), h.messages.join(" / "));
  assert.deepEqual(h.walked, []);
  h.driver.stop(h.player);
});

test("full combat skips drops, then picks them up after eating creates space", async () => {
  const h = combatHarness();
  assert.equal(h.driver.start(h.player, h.plan), null);
  await settle();
  await h.advance(2);
  h.kill();
  await h.advance(5);
  assert.ok(h.packets.filter((packet) => packet.type === "npc_option").length >= 2, "combat continues after the kill");
  assert.ok(!h.packets.some((packet) => packet.type === "ground_item_action"), "no pickup attempts while full");
  assert.deepEqual(h.walked, [], "full supplies do not trigger banking");
  h.hurt();
  await h.advance(8);
  assert.ok(h.packets.some((packet) => packet.option === "Eat"));
  assert.equal(h.pack.length, 27, "eating creates a slot");
  h.kill();
  await h.advance(6);
  assert.ok(h.packets.some((packet) => packet.type === "ground_item_action"), h.messages.join(" / "));
  assert.equal(h.pack.length, 28);
  assert.deepEqual(h.walked, [], "food plus loot still allows combat while food remains");
  h.driver.stop(h.player);
});

test("full loot without food still goes to the chosen bank", async () => {
  const h = combatHarness({ food: 0 });
  assert.equal(h.driver.start(h.player, h.plan), null);
  await settle();
  assert.deepEqual(h.walked, [varrock.at]);
  h.driver.stop(h.player);
});

test("gathering with a full backpack still banks even if it carries food", async () => {
  const h = combatHarness({ fighting: false });
  assert.equal(h.driver.start(h.player, h.plan), null);
  await settle();
  assert.deepEqual(h.walked, [varrock.at]);
  h.driver.stop(h.player);
});


test("current-kill useful loot wins scarce space over old bones and older valuable piles", async () => {
  const h = combatHarness({ food: 26, selected: 26, slots: 26, drops: [
    { id: 526, age: 40, dx: 1 }, // Stored first: the old behavior picked these bones first.
    { id: 9000, age: 40, dx: 1 },
    { id: 526, age: 0 },
    { id: 1001, age: 0 },
    { id: 1002, age: 0 },
  ] });
  assert.equal(h.driver.start(h.player, h.plan), null);
  await settle(); await h.advance(2); h.kill(); await h.advance(6);
  assert.deepEqual(h.packets.filter((packet) => packet.type === "ground_item_action").map((packet) => packet.itemId), [1002, 1001]);
  assert.ok(!h.packets.some((packet) => packet.option === "Bury"));
  h.driver.stop(h.player);
});

test("with room, current rewards are collected before older loot, and bones are buried last", async () => {
  const h = combatHarness({ food: 20, selected: 20, slots: 20, drops: [
    { id: 526, age: 40, dx: 1 }, { id: 9000, age: 40, dx: 1 },
    { id: 526, age: 0 }, { id: 1001, age: 0 },
  ] });
  assert.equal(h.driver.start(h.player, h.plan), null);
  await settle(); await h.advance(2); h.kill(); await h.advance(12);
  const actions = h.packets.filter((packet) => packet.type === "ground_item_action" || packet.option === "Bury");
  assert.deepEqual(actions.slice(0, 4).map((packet) => [packet.itemId, packet.x]), [[1001, 3257], [9000, 3258], [526, 3257], [526, 3258]]);
  assert.equal(actions[4].option, "Bury");
  h.driver.stop(h.player);
});
