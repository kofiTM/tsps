/**
 * TzKal-Zuk Unchained - the arena: a private copy of Zuk's room at the Inferno's own coordinates
 * (as each Inferno run is). Multi-combat; the Ancestral Glyph can't be attacked; Zuk and his healers
 * never attack through the combat engine (Fight.Zuk drives them). Leaving it - a teleport, a logout,
 * walking out - takes a fighter out of the fight, and the arena closes when its last real player goes.
 */
const Common = require("./Common.Zuk");

let ZukArena = null;

function areaClass() {
  const { PrivateArea, Boundary } = Common.core;
  ZukArena ??= class extends PrivateArea {
    constructor(owner) {
      const { minX, maxX, minY, maxY } = Common.data.arena.bounds;
      super([new Boundary(minX, maxX, minY, maxY, 0)]);
      this.owner = owner;
      this.fight = null;
      this.zukArena = true;
    }

    isMulti() { return true; }

    canAttack(attacker, target) {
      const fight = this.fight;
      if (!fight) return null;
      if (attacker?.isPlayer?.() && (target === fight.glyph || target === fight.aod)) return false;
      if (attacker?.isNpc?.() && (attacker === fight.zuk || attacker === fight.glyph || fight.healers.includes(attacker))) return false;
      if (fight.stage !== "fighting") return false;
      return null;
    }

    postLeave(mobile, logout) {
      super.postLeave(mobile, logout);
      if (mobile?.isPlayer?.()) this.fight?.left(mobile, logout);
    }
  };
  return ZukArena;
}

/** A new arena for `owner`, who is moved into it. */
function open(owner) {
  const Arena = areaClass();
  const area = new Arena(owner);
  return area;
}

/** The arena `player` is in, or null. */
function arenaOf(player) {
  const area = player?.getArea?.();
  return area?.zukArena === true ? area : null;
}

module.exports = { open, arenaOf };
