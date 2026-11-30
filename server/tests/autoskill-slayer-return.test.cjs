const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");
// Reuse the established driver fixture without executing its separate test suite.
const harnessFile = join(__dirname, "autoskill-slayer.test.cjs");
const harnessSource = readFileSync(harnessFile, "utf8").split('test("Slayer skips')[0]
  .replace("sendInterfaceRemoval: () => {}", "sendInterfaceRemoval: () => {}, sendClientScript: () => {}")
  .replace("api: { onCustomEvent", "api: { getItemOnGroundManager: () => state.groundManager, onCustomEvent")
  .replace("settings: { scanRadius: 30 },", "settings: { scanRadius: 30 }, lootRules: { rowsFor: () => [], takes: (_, __, item) => item.getId() === 995, buries: () => false, scatters: () => false },");
const fixtureModule = { exports: {} };
runInNewContext(harnessSource + "\nmodule.exports = { slayerHarness };", {
  require: createRequire(harnessFile), module: fixtureModule, __dirname, console, setImmediate,
});
const { slayerHarness } = fixtureModule.exports;
const loc = (x, y = 0, z = 0) => ({ getX: () => x, getY: () => y, getZ: () => z });

const COINS = 995, FOOD = 333, TOOL = 946;
const item = (id, amount = 1) => ({ getId: () => id, getAmount: () => amount });
const bankAt = (x, openable = true) => ({
  key: "bank:" + x + ",0,0", name: "Bank " + x, label: "Bank " + x, at: { x, y: 0, z: 0 }, bankers: [],
  booths: openable ? [{ id: x, x, y: 0, z: 0 }] : [],
});

async function activeSlayer({ banks = [bankAt(25)], bankChoice = "stop", autoBank = false, foodStock = 20, combat = false, selectedBank = null } = {}) {
  const h = slayerHarness({ supplyPicks: new Map([[FOOD, 5]]) });
  h.state.banksAt = () => banks;
  h.state.pack.push(item(TOOL), item(FOOD));
  h.state.stock.set(FOOD, foodStock);
  let withdrawId;
  const withdraw = (id, amount) => {
    const count = Math.min(amount, h.state.stock.get(id) ?? 0, 28 - h.state.pack.length);
    for (let i = 0; i < count; i++) h.state.pack.push(item(id));
    h.state.stock.set(id, (h.state.stock.get(id) ?? 0) - count);
  };
  h.state.onPacket = packet => {
    if (h.state.onBankPacket?.(packet) === false) return;
    if (packet.type === "object_option" && packet.action === "Bank") h.state.bankOpen = true;
    if (packet.type === "interface_close") h.state.bankOpen = false;
    if (!h.state.bankOpen) return;
    if (packet.option === "Deposit-All") {
      const amount = h.player.getInventory().getAmount(packet.itemId);
      h.state.stock.set(packet.itemId, (h.state.stock.get(packet.itemId) ?? 0) + amount);
      h.state.pack = h.state.pack.filter(each => each.getId() !== packet.itemId);
    }
    if (packet.option === "Withdraw-X") withdrawId = packet.itemId;
    if (packet.type === "dialogue_amount") withdraw(withdrawId, packet.amount);
    if (packet.option === "Withdraw-All") withdraw(packet.itemId, Infinity);
    if (packet.option === "Withdraw-1") withdraw(packet.itemId, 1);
  };
  const picks = combat ? [{ key: "fight:25:1:Wolf", label: "Wolf", weight: 1 }] : h.plan.picks;
  assert.equal(h.driver.start(h.player, { ...h.plan, picks, whenFull: bankChoice, autoBank, bank: selectedBank }), null);
  await h.advance(4);
  return h;
}
function complete(h, masterId = h.state.task.master) {
  h.state.task = null; h.state.active = false;
  h.emit("slayer:task-completed", { player: h.player, master: masterId });
}

function finishedAt(h, bankX) {
  assert.equal(h.player.getLocation().getX(), bankX);
  assert.equal(h.driver.running().length, 0);
  assert.equal(h.driver.isPaused(h.player), false);
  assert.equal(h.state.bankOpen, false);
  assert.ok(h.messages.at(-1).includes("Your Slayer task is done. Auto-skill stopped at Bank " + bankX), h.messages.join(" / "));
}

test("both Slayer and on-task Combat bank the loot and finish at the selected bank", async () => {
  for (const combat of [false, true]) {
    const bank = bankAt(30);
    const h = await activeSlayer({ banks: [bankAt(25), bank], bankChoice: bank.key, combat });
    const attacks = h.packets.filter((packet) => packet.type === "npc_option").length;
    const before = h.walked.length;
    h.state.pack.push(item(COINS, 20), item(1739));
    complete(h);
    await h.advance(16);
    assert.deepEqual(Array.from(h.walked.slice(before), (step) => step.x), [30]);
    assert.equal(h.state.bankPlans, undefined, "an explicit bank is used directly");
    assert.equal(h.state.stock.get(COINS), 20);
    assert.equal(h.state.stock.get(1739), 1);
    assert.equal(h.player.getInventory().getAmount(TOOL), 1);
    assert.equal(h.player.getInventory().getAmount(FOOD), 5);
    assert.equal(h.packets.filter((packet) => packet.type === "npc_option").length, attacks);
    finishedAt(h, 30);
  }
});

test("the selected bank is used at completion even with Stop when full", async () => {
  const h = await activeSlayer({ banks: [bankAt(25)], selectedBank: bankAt(30) });
  const before = h.walked.length;
  complete(h);
  await h.advance(16);
  assert.deepEqual(Array.from(h.walked.slice(before), (step) => step.x), [30]);
  finishedAt(h, 30);
});

test("completion chooses a reachable automatic fallback when the first bank cannot open", async () => {
  const h = await activeSlayer({ banks: [bankAt(23, false), bankAt(25)] });
  const before = h.walked.length;
  complete(h); await h.advance(12);
  assert.deepEqual(Array.from(h.walked.slice(before), step => step.x), [23, 25]);
  assert.equal(h.player.getInventory().getAmount(FOOD), 5);
  finishedAt(h, 25);
});

test("a completed assignment shares a successful bank visit already in progress", async () => {
  const h = await activeSlayer({ bankChoice: "bank:nearest-task", autoBank: true });
  h.state.pack = [item(TOOL), item(COINS, 20)];
  h.state.onBankPacket = packet => {
    if (packet.type === "object_option" && packet.action === "Bank") complete(h);
  };
  await h.advance(20);
  assert.equal(h.packets.filter(packet => packet.type === "object_option" && packet.action === "Bank").length, 1);
  assert.equal(h.state.stock.get(COINS), 20);
  assert.equal(h.player.getInventory().getAmount(FOOD), 5);
  finishedAt(h, 25);
});

test("cleared, replaced, and mismatched-master tasks never trigger a completion bank trip", async () => {
  for (const mode of ["cancel", "reassigned", "wrong-master"]) {
    const h = await activeSlayer();
    const before = h.walked.length;
    if (mode === "cancel") { h.state.task = null; h.state.active = false; }
    else if (mode === "wrong-master") complete(h, 3);
    else { h.emit("slayer:task-assigned", { player: h.player }); complete(h); }
    await h.advance(8);
    assert.equal(h.walked.length, before, mode);
    assert.equal(h.driver.running().length, 0, mode);
  }
});

test("the final kill's selected loot is processed before finishing at the bank", async () => {
  const h = await activeSlayer(); let lying = true;
  const drop = item(COINS, 20);
  const ground = { getItem: () => drop, getPosition: () => loc(21), getTick: () => 0 };
  h.state.groundManager = { ownedBy: () => lying ? [ground] : [], exists: () => lying };
  h.state.onBankPacket = packet => {
    if (packet.type === "ground_item_action") {
      lying = false;
      h.state.pack.push(drop);
    }
  };
  h.emit("npc:death", { killer: h.player, npc: h.npc, location: { x: 21, y: 0, z: 0 } });
  complete(h); await h.advance(16);
  assert.equal(lying, false);
  assert.equal(h.state.stock.get(COINS), 20);
  finishedAt(h, 25);
});

test("manual stopping during completion bank planning cancels movement and arrival", async () => {
  const h = await activeSlayer();
  const before = h.walked.length;
  h.state.onBankPlan = () => h.driver.stop(h.player, null, { byPlayer: true });
  complete(h);
  await h.advance(8);
  assert.equal(h.walked.length, before);
  assert.equal(h.messages.some((text) => /stopped at Bank/.test(text)), false);
  assert.equal(h.driver.running().length, 0);
});

test("a genuine final kill while paused resumes banking without revisiting camp", async () => {
  const h = await activeSlayer(); assert.equal(h.driver.pause(h.player), true);
  const before = h.walked.length;
  complete(h); await h.advance(3);
  assert.equal(h.walked.length, before, "a paused completion must not move the player");
  const attacks = h.packets.filter(packet => packet.type === "npc_option").length;
  assert.equal(h.driver.resume(h.player), null); await h.advance(12);
  assert.deepEqual(Array.from(h.walked.slice(before), step => step.x), [25]);
  assert.equal(h.packets.filter(packet => packet.type === "npc_option").length, attacks);
  finishedAt(h, 25);
});

test("pausing the completion bank route preserves task completion for Resume", async () => {
  const h = await activeSlayer();
  const before = h.walked.length;
  h.state.onBankPlan = () => h.driver.pause(h.player);
  complete(h);
  await h.advance(8);
  assert.equal(h.driver.isPaused(h.player), true);
  assert.equal(h.walked.length, before);
  h.state.onBankPlan = null;
  assert.equal(h.driver.resume(h.player), null);
  await h.advance(12);
  assert.deepEqual(Array.from(h.walked.slice(before), (step) => step.x), [25]);
  finishedAt(h, 25);
});

test("pausing during the bank stop resumes the remaining transfers with the original kit", async () => {
  const h = await activeSlayer();
  h.state.pack.push(item(COINS, 20), item(1739));
  h.state.onBankPacket = packet => {
    if (packet.option === "Deposit-All" && packet.itemId === COINS) assert.equal(h.driver.pause(h.player), true);
  };
  complete(h); await h.advance(10);
  assert.equal(h.driver.isPaused(h.player), true);
  assert.equal(h.player.getInventory().getAmount(1739), 1);
  assert.equal(h.player.getLocation().getX(), 25);
  assert.equal(h.driver.resume(h.player), null); await h.advance(12);
  assert.equal(h.state.stock.get(COINS), 20);
  assert.equal(h.state.stock.get(1739), 1);
  assert.equal(h.player.getInventory().getAmount(FOOD), 5);
  assert.equal(h.walked.filter(step => step.x === 25).length, 1);
  finishedAt(h, 25);
});

test("failed deposits pause the task at the bank until the remaining loot can be banked", async () => {
  const h = await activeSlayer();
  h.state.pack.push(item(COINS, 20));
  h.state.onBankPacket = packet => packet.option !== "Deposit-All";
  complete(h); await h.advance(10);
  assert.equal(h.driver.isPaused(h.player), true);
  assert.equal(h.player.getInventory().getAmount(COINS), 20);
  assert.equal(h.player.getLocation().getX(), 25);
  assert.match(h.messages.at(-1), /some loot couldn't be deposited/);
  h.state.onBankPacket = null;
  assert.equal(h.driver.resume(h.player), null); await h.advance(12);
  assert.equal(h.state.stock.get(COINS), 20);
  finishedAt(h, 25);
});

test("running out of the configured food still leaves the run stopped at the bank", async () => {
  const h = await activeSlayer({ foodStock: 0 });
  h.state.pack = [item(TOOL), item(COINS, 20)];
  complete(h);
  await h.advance(10);
  assert.equal(h.state.stock.get(COINS), 20);
  assert.ok(h.messages.some((text) => /couldn't replenish all your food/.test(text)));
  finishedAt(h, 25);
});

test("reassignment during banking cancels the remaining transfers", async () => {
  const h = await activeSlayer();
  h.state.pack.push(item(COINS, 20), item(1739));
  h.state.onBankPacket = packet => {
    if (packet.option !== "Deposit-All") return;
    h.state.task = { name: "wolves", count: 5, taskId: 1, master: 1, area: null };
    h.emit("slayer:task-assigned", { player: h.player });
  };
  complete(h); await h.advance(12);
  assert.equal(h.packets.filter(packet => packet.option === "Deposit-All").length, 1);
  assert.equal(h.packets.some(packet => packet.option?.startsWith("Withdraw")), false);
  assert.equal(h.player.getLocation().getX(), 25);
  assert.equal(h.driver.running().length, 0);
  assert.match(h.messages.at(-1), /completion trip was cancelled/);
});

test("a completed paused bank trip cannot resume after another assignment, even with the same master", async () => {
  const h = await activeSlayer(); h.driver.pause(h.player); complete(h);
  h.emit("slayer:task-assigned", { player: h.player });
  h.state.task = { name: "wolves", count: 10, taskId: 1, master: 1, area: null };
  const before = h.walked.length;
  assert.match(h.driver.resume(h.player), /assignment changed|task changed/i);
  await h.advance(3); assert.equal(h.walked.length, before);
});

test("a full inventory leaves final loot in place and the run still ends at the bank", async () => {
  const h = await activeSlayer(); h.state.freeSlots = 0;
  const item = { getId: () => 995, getAmount: () => 20 };
  const ground = { getItem: () => item, getPosition: () => loc(21), getTick: () => 0 };
  h.state.groundManager = { ownedBy: () => [ground], exists: () => true };
  h.emit("npc:death", { killer: h.player, npc: h.npc, location: { x: 21, y: 0, z: 0 } });
  complete(h); await h.advance(10);
  assert.equal(h.packets.some(packet => packet.type === "ground_item_action"), false);
  finishedAt(h, 25);
});
