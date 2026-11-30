const assert = require("node:assert/strict");
const { test } = require("node:test");
const { planTravel, planTravelAsync, planTravelToAny, BLOCKED } = require("../plugins/agent/mcp/TravelRoutes.AgentMcp");

const origin = { x: 3200, y: 3200, z: 0 };
const nearby = { x: 3204, y: 3200, z: 0, routePenalty: 20 };
const suitable = { x: 3210, y: 3200, z: 0 };
const corridor = (until = 3210) => ({
  from: origin, goalReach: 0, stopped: () => false, transportsAt: () => [],
  getFlag: (x, y, z) => x >= origin.x && x <= until && y === origin.y && z === origin.z ? 0 : BLOCKED,
});

test("a manageable Slayer camp wins when the extra walk is smaller than the risk penalty", async () => {
  const route = await planTravelToAny({ ...corridor(), destinations: [nearby, suitable] });
  assert.equal(route.destination, suitable);
  assert.equal(route.cost, 10, "the result still reports the physical travel cost");
});

test("a stronger camp remains available when the better camp cannot be reached", async () => {
  const route = await planTravelToAny({ ...corridor(3206), destinations: [nearby, suitable] });
  assert.equal(route.destination, nearby);
  assert.equal(route.cost, 4);
});

test("a shared approach tile prefers the more suitable NPC", async () => {
  const strong = { ...nearby, reach: 1 };
  const weak = { ...nearby, routePenalty: 0, reach: 1 };
  const route = await planTravelToAny({ ...corridor(), destinations: [strong, weak] });
  assert.equal(route.destination, weak);
  assert.equal(route.cost, 3);
});

test("unsafe goals can all be removed before expanding a route", async () => {
  const route = await planTravelToAny({
    ...corridor(), destinations: [nearby], allowGoal: () => false,
    getFlag: () => assert.fail("the world should not be searched for a prohibited goal"),
  });
  assert.equal(route, null);
});

test("a long single-destination search yields and agrees with the synchronous route", async () => {
  const to = { x: 5500, y: origin.y, z: origin.z };
  const options = { ...corridor(to.x), to };
  const expected = planTravel(options);
  assert.equal(expected.cost, 2300);
  let turned = false;
  setImmediate(() => { turned = true; });
  const route = await planTravelAsync(options);
  assert.equal(turned, true);
  assert.deepEqual(route, expected);
});

test("stopping between route batches discards the unfinished route", async () => {
  const to = { x: 5500, y: origin.y, z: origin.z };
  let cancelled = false;
  setImmediate(() => { cancelled = true; });
  const route = await planTravelAsync({ ...corridor(to.x), to, stopped: () => cancelled });
  assert.equal(route, null);
});
