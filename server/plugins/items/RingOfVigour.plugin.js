/**
 * Ring of vigour, ported from RS3 (https://runescape.wiki/w/Ring_of_vigour). Custom item 50336
 * (scripts/rs3-port/port_rings.py; RS3 item 19669).
 *
 * RS3: "When the Weapon Special attack ability is used, it only requires 90% of the normally
 * required adrenaline or special attack energy", and drains that 90%: a 50% special needs and
 * costs 45%, a 25% one 22.5%. This server's RS3 weapons spend special attack energy where RS3
 * spends adrenaline, so the ring discounts every special's energy cost by 10%, both when the
 * energy is checked and when it is drained. Only the cost is read from the ring slot at that
 * moment, so (as in RS3) switching the ring on just before a special gets the discount.
 *
 * Its other RS3 effect (10% adrenaline kept after an ultimate ability) has nothing to act on:
 * there are no ultimate abilities here.
 */
let core;

const RING_OF_VIGOUR = 50336;
const COST_MULTIPLIER = 0.9;

function wearsVigour(player) {
  const ringId = Number(player.getEquipment().get(core.Equipment.RING_SLOT)?.getId?.());
  return ringId === RING_OF_VIGOUR;
}

/** 90% of the special's cost while the ring is worn. */
function specialCost(entity, cost) {
  if (!entity?.isPlayer?.() || !wearsVigour(entity.getAsPlayer())) return cost;
  return cost * COST_MULTIPLIER;
}

module.exports = {
  name: "RingOfVigour",
  description: "A worn Ring of vigour (RS3) makes special attacks need and drain 90% of their energy cost.",
  members: true,
  RING_OF_VIGOUR,
  _test: { specialCost },
  register(api) {
    core = api.core;
    api.registerSpecialEnergyCostModifier(specialCost);
  },
};
