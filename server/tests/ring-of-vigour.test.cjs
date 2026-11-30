// Run after `yarn build`: node --test tests/ring-of-vigour.test.cjs
const assert = require("node:assert/strict");
const { test } = require("node:test");

const { Server } = require("../dist/Server");
Server.installProductionPathResolver();

const { Equipment } = require("../dist/game/model/container/impl/Equipment");
const { CombatSpecial } = require("../dist/game/content/combat/CombatSpecial");
const Effects = require("../dist/game/content/combat/EquipmentEffects");
const Vigour = require("../plugins/items/RingOfVigour.plugin");

Vigour.register({
  core: { Equipment },
  registerSpecialEnergyCostModifier: Effects.registerSpecialEnergyCostModifier,
});

function createPlayer(ringId, energy = 100) {
  const equipment = new Array(14).fill(null).map(() => ({ getId: () => -1 }));
  equipment[Equipment.RING_SLOT] = { getId: () => ringId };
  const player = {
    isPlayer: () => true,
    getAsPlayer: () => player,
    getEquipment: () => ({ get: (slot) => equipment[slot] }),
    getSpecialPercentage: () => energy,
  };
  return player;
}

test("a worn ring of vigour makes a special cost 90% of its energy (50% -> 45%, 25% -> 22.5%)", () => {
  const player = createPlayer(Vigour.RING_OF_VIGOUR);
  assert.equal(CombatSpecial.cost(player, null, 50, "check").cost, 45);
  assert.equal(CombatSpecial.cost(player, null, 50, "drain").cost, 45);
  assert.equal(CombatSpecial.cost(player, null, 25, "drain").cost, 22.5);
  assert.equal(CombatSpecial.cost(player, null, 100, "drain").cost, 90);
});

test("with the ring, 45% energy is enough for a 50% special; without it, it isn't", () => {
  assert.equal(CombatSpecial.affordable(createPlayer(Vigour.RING_OF_VIGOUR, 45), null, 50), true);
  assert.equal(CombatSpecial.affordable(createPlayer(-1, 45), null, 50), false);
});

test("no ring, another ring or a non-player pays the full cost", () => {
  assert.equal(Vigour._test.specialCost(createPlayer(-1), 50), 50);
  assert.equal(Vigour._test.specialCost(createPlayer(6737), 50), 50);
  assert.equal(Vigour._test.specialCost({ isPlayer: () => false }, 50), 50);
});
