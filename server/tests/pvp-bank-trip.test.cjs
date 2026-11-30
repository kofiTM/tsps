// node --test tests/pvp-bank-trip.test.cjs (after yarn build)
// Server custom (kofi, 2026-11-12): Edgeville PvP bots restock at the bank (brain/pvp/PvpBankTrip).
const assert = require("node:assert/strict");
const { test } = require("node:test");
const path = require("path");
const { Server } = require("../dist/Server");
Server.installProductionPathResolver();
process.env.PVP_BANK_LOG = "0";
const { Location } = require("../dist/game/model/Location");
const Trip = require("../plugins/bots/brain/pvp/PvpBankTrip.PlayerBots");
const Policy = require("../plugins/bots/behaviours/policies/PvpLoadoutPolicy.PlayerBots");
// Food names need the cache; sharks (385) are the bots' food here.
require("../plugins/items/Food.plugin").isFoodItem = (id) => id === 385;
const { TeleportHandler } = require("../dist/game/model/teleportation/TeleportHandler");
const teleports = [];
TeleportHandler.checkReqs = () => true;
TeleportHandler.teleport = (player, to) => { teleports.push([player, to]); player.moveTo(to); };
const { peekMovementRequest, clearMovementRequest } = require("../plugins/bots/behaviours/navigation/Navigation.PlayerBots");

// The real Edgeville bank, as the map has it (booths and the tiles in front).
const BOOTH = { x: 3095, y: 3491, z: 0 };
Trip._test.setBank("edgeville", { booths: [BOOTH], spots: [{ x: 3094, y: 3491, z: 0, booth: BOOTH }] });

function makeBot({ x = 3088, y = 3534, weapon = 4151, food = 10, attrs = {} } = {}) {
  let loc = new Location(x, y, 0);
  const equipment = Array.from({ length: 14 }, () => null);
  if (weapon) equipment[3] = { getId: () => weapon };
  equipment[4] = { getId: () => 1127 };
  const inventory = Array.from({ length: food }, () => ({ getId: () => 385 })); // sharks
  let attacker = null;
  const bot = {
    faced: null,
    isPlayerBot: () => true,
    getAttribute: (key) => attrs[key],
    getPrivateArea: () => null,
    getHitpoints: () => 99,
    isDyingReturn: () => false,
    isTeleportingReturn: () => false,
    getForceMovement: () => null,
    teleblocked: false,
    getCombat: () => ({ getTarget: () => null, getAttacker: () => attacker, getTeleblockTimer: () => ({ finished: () => !bot.teleblocked }) }),
    getWildernessLevel: () => 2,
    getCombatFollowing: () => null,
    getLocation: () => loc,
    getMovementQueue: () => ({ size: () => 0, reset() {} }),
    setPositionToFace(at) { bot.faced = at; },
    setRunning() {},
    getRunEnergy: () => 100,
    getInventory: () => ({ getItems: () => inventory }),
    getEquipment: () => ({ getItems: () => equipment }),
    getUsername: () => "Test Pker",
    moveTo(to) { loc = to; },
    attackedBy(who) { attacker = who; },
  };
  return bot;
}

function makeState(extra = {}) {
  return { home: { x: 3088, y: 3534, z: 0 }, pvp: { hotspotId: "edge_low", loadoutPending: false, ...extra } };
}

test("Edgeville spots use the bank; other spots, Deadman and recruited bots don't", () => {
  assert.equal(Trip.usesBankTrips(makeBot(), makeState()), true);
  assert.equal(Trip.usesBankTrips(makeBot(), makeState({ hotspotId: "varrock_ditch" })), false);
  assert.equal(Trip.usesBankTrips(makeBot({ attrs: { "player-bots:fixed-loadout": true } }), makeState()), false);
  assert.equal(Trip.usesBankTrips(makeBot({ attrs: { "bot-recruit-owner-username": "kofi" } }), makeState()), false);
});

test("no gear appears on a bank bot away from the bank; a bot that lost its weapon is sent to bank", () => {
  const geared = makeBot();
  const state = makeState();
  assert.equal(Policy.applyGeneratedPvpLoadout(geared, state, {}), false);
  assert.equal(state.pvp.loadoutPending, false, "a fight starting doesn't send it to the bank");
  const naked = makeBot({ weapon: 0 });
  const nakedState = makeState();
  assert.equal(Policy.applyGeneratedPvpLoadout(naked, nakedState, {}), false);
  assert.equal(nakedState.pvp.loadoutPending, true);
});

test("death respawns an Edgeville bot in Edgeville, outside the bank", () => {
  const tile = Trip.respawnTileFor("edge_mid");
  assert.ok(Math.abs(tile.getX() - 3087) <= 2 && Math.abs(tile.getY() - 3496) <= 2, `${tile.getX()},${tile.getY()}`);
  assert.equal(tile.getZ(), 0);
  assert.equal(Trip.respawnTileFor("varrock_ditch"), null);
});

test("after a kill: waits, walks to the booth, banks, restocks there and heads back", (t) => {
  const real = Policy.applyGeneratedPvpLoadout;
  const calls = [];
  Policy.applyGeneratedPvpLoadout = (player, state, options) => { calls.push(options); return true; };
  t.after(() => { Policy.applyGeneratedPvpLoadout = real; });
  const bot = makeBot();
  const state = makeState({ loadoutPending: true });
  let now = 1_000_000;
  assert.equal(Trip.tick({ player: bot, state, nowMs: now }), true, "waits a moment (its loot) first, where it is");
  assert.equal(state.pvp.bankTrip.phase, "wait");
  now += 6000;
  bot.teleblocked = true; // teleblocked in the Wilderness: it runs
  assert.equal(Trip.tick({ player: bot, state, nowMs: now }), true);
  assert.equal(state.pvp.bankTrip.phase, "walk");
  assert.equal(teleports.length, 0);
  const walk = peekMovementRequest(bot);
  assert.deepEqual([walk.x, walk.y, walk.reason], [3094, 3491, "pvp_bank_trip"]);
  // Attacked on the way: the fight has the turn, the trip waits.
  bot.attackedBy({});
  assert.equal(Trip.tick({ player: bot, state, nowMs: now + 600 }), false);
  bot.attackedBy(null);
  clearMovementRequest(bot);
  bot.moveTo(new Location(3094, 3491, 0));
  assert.equal(Trip.tick({ player: bot, state, nowMs: now += 1200 }), true);
  assert.equal(state.pvp.bankTrip.phase, "bank");
  assert.deepEqual([bot.faced.getX(), bot.faced.getY()], [3095, 3491], "faces the booth");
  assert.equal(calls.length, 0, "nothing until it's stood there a few seconds");
  now += 8000;
  assert.equal(Trip.tick({ player: bot, state, nowMs: now }), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].atBank, true);
  assert.equal(state.pvp.bankTrip, null);
  assert.equal(state.pvp.loadoutPending, false);
  assert.equal(peekMovementRequest(bot)?.reason, "pvp_bank_return", "walks back out to its spot");
  assert.equal(Trip.tick({ player: bot, state, nowMs: now + 600 }), false, "stocked up: no new trip");
});

test("low on food between fights is a reason to bank; a full inventory isn't", () => {
  const config = Trip._test.bankConfig("edgeville");
  const has = (food) => Trip._test.needsRestock(makeBot({ food }), makeState(), config, Policy.needsLoadoutRestore);
  assert.equal(has(2), "low_food");
  assert.equal(has(10), null);
});

test("a trip that can't finish gears the bot where it is", (t) => {
  const real = Policy.applyGeneratedPvpLoadout;
  const calls = [];
  Policy.applyGeneratedPvpLoadout = (player, state, options) => { calls.push(options); return true; };
  t.after(() => { Policy.applyGeneratedPvpLoadout = real; });
  const bot = makeBot();
  const state = makeState({ loadoutPending: true });
  Trip.tick({ player: bot, state, nowMs: 0 });
  Trip.tick({ player: bot, state, nowMs: 6000 });
  Trip.tick({ player: bot, state, nowMs: 121_000 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].atBank, true);
  assert.equal(state.pvp.bankTrip, null);
});

test("in the Wilderness it uses the Edgeville teleport, then walks to the booth", (t) => {
  const real = Policy.applyGeneratedPvpLoadout;
  Policy.applyGeneratedPvpLoadout = () => true;
  t.after(() => { Policy.applyGeneratedPvpLoadout = real; });
  teleports.length = 0;
  const bot = makeBot();
  const state = makeState({ loadoutPending: true });
  Trip.tick({ player: bot, state, nowMs: 0 });
  assert.equal(Trip.tick({ player: bot, state, nowMs: 6000 }), true);
  assert.equal(teleports.length, 1);
  assert.deepEqual([teleports[0][1].getX(), teleports[0][1].getY()], [3087, 3496], "the glory's Edgeville landing");
  // Out of the Wilderness now: walks the last bit, no second teleport.
  clearMovementRequest(bot);
  assert.equal(Trip.tick({ player: bot, state, nowMs: 8000 }), true);
  assert.equal(teleports.length, 1);
  assert.equal(peekMovementRequest(bot)?.reason, "pvp_bank_trip");
});

test("a bot out of food retreats with the Edgeville teleport", () => {
  const tile = Trip.retreatTileFor(makeBot(), makeState());
  assert.deepEqual([tile.getX(), tile.getY()], [3087, 3496]);
});

test("an empty-handed bot in Edgeville doesn't keep 'retreating': it goes to bank", (t) => {
  const { PvpDefensiveActionNode } = require("../plugins/bots/behaviours/nodes/pvp/PvpDefensiveActionNode.PlayerBots");
  const stops = [];
  const node = new PvpDefensiveActionNode({ api: { emitCustomEvent() {} }, setPhase() {}, stopPvp: (p, s, n, why) => stops.push(why) });
  // Respawned outside the bank: no weapon, no food.
  const bot = makeBot({ x: 3087, y: 3496, weapon: 0, food: 0 });
  bot.autoRetaliateReturn = () => true;
  bot.setAutoRetaliate = () => {};
  const state = makeState();
  assert.equal(node.tick({ player: bot, state, nowMs: 0 }).handled, false);
  assert.equal(state.pvp.retreat, undefined, "no retreat started");
  // One already going when it landed in Edgeville is ended, and the bank takes over.
  state.pvp.retreat = { autoRetaliate: true, teleportStarted: false, destination: new Location(3087, 3496, 0) };
  assert.equal(node.tick({ player: bot, state, nowMs: 600 }).handled, false);
  assert.equal(state.pvp.retreat, null);
  assert.equal(state.pvp.loadoutPending, true);
  assert.deepEqual(stops, ["retreated"]);
  // The trip then starts from there.
  const real = Policy.applyGeneratedPvpLoadout;
  Policy.applyGeneratedPvpLoadout = () => true;
  t.after(() => { Policy.applyGeneratedPvpLoadout = real; });
  Trip.tick({ player: bot, state, nowMs: 1000 });
  assert.equal(state.pvp.bankTrip?.phase, "wait");
});
