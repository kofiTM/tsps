"use strict";
// Keeps a population PKer in its assigned build when the shared preset builder picks another
// archetype from its loadout. At gear-up, replace that preset using the same builder and the
// archetype saved for this PKer.
const PICKED = /:([^:]+)$/;

function createPins({ bots }) {
  const policy = bots("behaviours/policies/PvpLoadoutPolicy.PlayerBots.js");
  const build = policy.__testing?.buildGeneratedPreset;
  if (typeof build !== "function") throw new Error("tsps's preset builder is gone");

  /** Puts `archetypeId`'s preset into `preset` if tsps picked another; the one tsps picked when it
   *  did, else null. */
  function repin(player, state, preset, archetypeId) {
    if (!archetypeId || !state?.pvp || typeof preset?.getName !== "function") return null;
    const picked = PICKED.exec(String(preset.getName()))?.[1];
    if (!picked || picked === archetypeId) return null;
    const own = build(player, { ...state, pvp: { ...state.pvp, generatedArchetypeId: archetypeId } })?.preset;
    if (!own || PICKED.exec(String(own.getName()))?.[1] !== archetypeId) return null;
    preset.setName(own.getName());
    preset.setInventory(own.getInventory());
    preset.setEquipment(own.getEquipment());
    preset.setStats(own.getStats());
    preset.setSpellbook(own.getSpellbook());
    preset.setAutocastSpellId?.(own.getAutocastSpellId?.() ?? -1);
    return picked;
  }

  return { repin };
}

module.exports = { createPins };
