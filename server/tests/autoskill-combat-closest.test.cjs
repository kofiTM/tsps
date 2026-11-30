const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { join, dirname } = require("node:path");
const { runInNewContext } = require("node:vm");
const filename = join(__dirname, "../plugins/0-tsps-autoskill/autoskill/driver.js");
const ownRequire = createRequire(filename);
const loc = (x) => ({ getX: () => x, getY: () => 0, getZ: () => 0 });
const settle = () => new Promise((resolve) => setImmediate(resolve));

function combatHarness({ killClosest = true, combat = true } = {}) {
  const packets = [], recorded = [], messages = [], missing = new Set(), declined = new Set();
  const prefix = combat ? "fight" : "mine";
  const keys = [`${prefix}:wolves`, `${prefix}:white-wolves`];
  let cycle = 0, active = false, death, current = null;
  const player = { getLocation: () => loc(0), getUsername: () => "ClosestTest", getInterfaceId: () => -1,
    getHitpoints: () => 99, getSkillManager: () => ({ getMaxLevel: () => 99 }),
    getInventory: () => ({ getItems: () => [], getAmount: () => 0, getFreeSlots: () => 28 }),
    getPacketSender: () => ({ sendMessage: (message) => messages.push(message) }) };
  const targets = new Map();
  const makeNpc = (index, x, key) => {
    const npc = { getId: () => index, getIndex: () => index, getLocation: () => loc(x),
      getHitpoints: () => 8, isRegistered: () => true, getCurrentDefinition: () => ({ getName: () => key }) };
    return { kind: "npc", npc, index, npcId: index, clickType: 2, x, y: 0, z: 0, key };
  };
  targets.set(keys[0], [makeNpc(1, 20, keys[0])]); targets.set(keys[1], [makeNpc(2, 3, keys[1])]);
  const module = { exports: {} };
  const require = (name) => name === "./travel" ? { createTravel: () => ({ available: () => true }) } : ownRequire(name);
  runInNewContext(readFileSync(filename, "utf8"), { module, exports: module.exports, require, __dirname: dirname(filename), console });
  const driver = module.exports.createDriver({
    api: { onCustomEvent() {}, onNpcDeath(fn) { death = fn; } },
    core: { World: { getProcessCycle: () => cycle }, Bank: {}, Skill: { HITPOINTS: 3 },
      dispatchClientMessages: (_, sent) => {
        packets.push(...sent);
        for (const packet of sent) if (packet.type === "npc_option") {
          current = [...targets.values()].flat().find((target) => target.index === packet.index); active = !declined.has(packet.index);
        }
        return true;
      } },
    settings: { scanRadius: 30 },
    scanner: { banks: () => [], toolIds: new Set(), gathering: () => false,
      kindOf: (_, key) => ({ fight: combat, skill: combat ? "Combat" : "Mining", produces: [],
        unavailable: () => missing.has(key) ? "Missing required gear" : null, active: () => active }),
      targets: (_, key) => targets.get(key) ?? [], fightKey: (definition) => definition.getName() },
    recent: { record: (_, plan) => recorded.push(plan) }, say() {}, onChange() {},
  });
  const plan = { killClosest, whenFull: "stop", picks: [
    { key: keys[0], label: "Wolves", weight: 9 }, { key: keys[1], label: "White wolves", weight: 1 },
  ] };
  const advance = async (ticks) => { for (let i = 0; i < ticks; i++) { cycle++; driver.tick(); await settle(); } };
  const kill = () => { active = false; death({ killer: player, npc: current.npc, location: { x: current.x, y: 0, z: 0 } }); };
  return { driver, player, plan, targets, keys, makeNpc, packets, recorded, messages, missing, declined, advance, kill };
}
const attacks = (h) => h.packets.filter((packet) => packet.type === "npc_option").map((packet) => packet.index);

test("Kill closest chooses across all selected types instead of their 90/10 shares", async () => {
  const h = combatHarness(); assert.equal(h.driver.start(h.player, h.plan), null); await h.advance(4);
  assert.deepEqual(attacks(h), [2]);
  for (let count = 0; count < 4; count++) { h.kill(); await h.advance(4); }
  assert.deepEqual(attacks(h), [2, 2, 2, 2, 2], "over-share kills never force a distant type in closest mode");
  assert.deepEqual(h.plan.picks.map((pick) => pick.weight), [9, 1]);
  h.driver.stop(h.player);
});

test("weighted Combat remains the default when Kill closest is off or absent", async () => {
  for (const mode of [false, undefined]) {
    const h = combatHarness(); h.plan.killClosest = mode;
    h.driver.start(h.player, h.plan); await h.advance(3);
    assert.deepEqual(attacks(h), [1]); h.driver.stop(h.player);
  }
});

test("closest selection respects current gear and another player's occupied monster", async () => {
  const h = combatHarness();
  const occupied = h.targets.get(h.keys[1])[0]; occupied.npc.getCombat = () => ({ getTarget: () => ({}) });
  h.targets.get(h.keys[1]).push(h.makeNpc(3, 8, h.keys[1]));
  h.missing.add(h.keys[0]);
  h.driver.start(h.player, h.plan); await h.advance(3);
  assert.deepEqual(attacks(h), [3]); h.driver.stop(h.player);
});

test("a closest NPC whose attack never starts rests while another nearby selected target is tried", async () => {
  const h = combatHarness(); h.declined.add(2);
  h.targets.get(h.keys[1]).push(h.makeNpc(3, 8, h.keys[1]));
  h.driver.start(h.player, h.plan); await h.advance(8);
  assert.deepEqual(attacks(h), [2, 3], "the failed closest candidate is neither retried nor replaced by a farther high-weight kind");
  h.driver.stop(h.player);
});

test("an eligible selected monster attacking the player takes priority over proximity", async () => {
  const h = combatHarness();
  h.targets.get(h.keys[0])[0].npc.getCombat = () => ({ getTarget: () => h.player });
  h.driver.start(h.player, h.plan); await h.advance(3);
  assert.deepEqual(attacks(h), [1]); h.driver.stop(h.player);
});

test("closest mode finishes the current fight then reevaluates the available selected monsters", async () => {
  const h = combatHarness(); h.driver.start(h.player, h.plan); await h.advance(4);
  h.targets.set(h.keys[0], [h.makeNpc(3, 1, h.keys[0])]); await h.advance(5);
  assert.deepEqual(attacks(h), [2], "a closer spawn does not interrupt an active fight");
  h.kill(); await h.advance(4);
  assert.deepEqual(attacks(h), [2, 3]); h.driver.stop(h.player);
});

test("pause and Resume preserve closest mode and original weights", async () => {
  const h = combatHarness(); h.driver.start(h.player, h.plan); await h.advance(4);
  assert.equal(h.driver.pause(h.player), true); assert.equal(h.driver.resume(h.player), null); await h.advance(4);
  assert.deepEqual(attacks(h), [2, 2]);
  assert.ok(h.recorded.every((plan) => plan.killClosest === true));
  assert.deepEqual(h.recorded.at(-1).picks.map((pick) => pick.weight), [9, 1]);
  h.driver.stop(h.player);
});

test("a closest flag on non-Combat selections never replaces their weighted ordering", async () => {
  const h = combatHarness({ combat: false }); h.driver.start(h.player, h.plan); await h.advance(3);
  assert.deepEqual(attacks(h), [1]); h.driver.stop(h.player);
});

test("recent runs persist closest mode and weights while old entries retain weighted behavior", () => {
  const { createRecent } = require("../plugins/0-tsps-autoskill/autoskill/recent");
  const attributes = new Map();
  const player = { getAttribute: (key) => attributes.get(key), setAttribute: (key, value) => attributes.set(key, value), getLocation: () => loc(0) };
  const dependencies = { api: { persistAttribute() {} }, settings: { scanRadius: 30 },
    scanner: { kindOf: () => ({ doing: "fighting wolves", unavailable: () => null }) } };
  const recent = createRecent(dependencies);
  const plan = { killClosest: true, whenFull: "stop", picks: [
    { key: "fight:wolf", label: "Wolves", weight: 9 }, { key: "fight:white", label: "White wolves", weight: 1 },
  ] };
  recent.record(player, plan, { x: 100, y: 0, z: 0 });
  const restored = createRecent(dependencies).rows(player)[0].recent;
  assert.equal(restored.killClosest, true); assert.deepEqual(restored.picks, plan.picks);
  recent.record(player, { ...plan, killClosest: undefined }, { x: 100, y: 0, z: 0 });
  assert.equal(recent.rows(player)[0].recent.killClosest, false);
});

test("the saved Combat preference starts off and is restored independently of the window", () => {
  const { createSupplies } = require("../plugins/0-tsps-autoskill/autoskill/supplies");
  const defaults = new Map(), attributes = new Map();
  const player = { getAttribute: (key) => attributes.get(key) ?? defaults.get(key), setAttribute: (key, value) => attributes.set(key, value) };
  const deps = { api: { persistAttribute: (key, value) => defaults.set(key, value) }, core: {}, settings: {} };
  const supplies = createSupplies(deps);
  assert.equal(defaults.get("autoskill:kill-closest"), false); assert.equal(supplies.killClosest(player), false);
  supplies.setKillClosest(player, true); assert.equal(createSupplies(deps).killClosest(player), true);
  supplies.setKillClosest(player, false); assert.equal(supplies.killClosest(player), false);
});
