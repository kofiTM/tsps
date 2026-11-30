"use strict";

/**
 * Wave 2: the Pestilent Bloat.
 *
 * Wiki ("Theatre of Blood/Strategies", Pestilent Bloat; Pestilent Bloat):
 * - It walks a fixed loop round the central tank. While it walks, flies hit everyone in its
 *   line of sight for up to 20 every tick (Protect from Missiles takes off 25%), and damage
 *   dealt to it is halved.
 * - It walks for 34-42 ticks (38-46 at first; four more if nobody hit it during the last
 *   rest; at least 5 after turning round), then shuts down for 32 ticks. On the 30th it
 *   stomps for 40-80 and its Defence comes back.
 * - It can turn round, at most once every 32 ticks of walking.
 * - Below 90%, hands fall from the ceiling while it walks, marked by shadows, for 30-50 and a
 *   stun. Between 40% and 60% it runs; below 40% it switches between walking and running each
 *   time it's hit.
 * Cache: the Bloat (8359, size 5) and the room. RuneLite (gameval): its animations (8082
 * asleep, 8083/8084 flies) and graphics (1568/1569 flies, 1570-1573 falling flesh, 1575 the
 * stun).
 * Captured: the flies (1568 at the player, 1569 the small ones) landing a tick after they
 * leave. Estimates: the loop's corners, the flies spreading to players next to the one hit,
 * sixteen hands a volley every five ticks landing three ticks after their shadows, the stun's
 * length and the odds of turning round.
 */

const Shared = require("./Shared.TheatreOfBlood");
const Raid = require("./RaidState.TheatreOfBlood");

const BLOAT = 8359;
/** The loop's corners (south-west tiles), walked NW -> SW -> SE -> NE (estimate). */
const CORNERS = [{ x: 3288, y: 4451 }, { x: 3288, y: 4440 }, { x: 3299, y: 4440 }, { x: 3299, y: 4451 }];
const START = { x: 3299, y: 4445, z: 0 };
/** The floor round the tank, where hands can fall. */
const FLOOR = { minX: 3288, maxX: 3303, minY: 4440, maxY: 4455, tank: { minX: 3293, maxX: 3298, minY: 4445, maxY: 4450 } };

/**
 * Its own animations (gamevals tob_bloat_*): 8080 ready (stand), 8081 walk - the cache's NPC definition
 * plays those - and 8082 asleep, 33 ticks, its stomp sounds at ticks 29.6-29.9 (frame 101-103). 8083/8084
 * belong to the flies' graphics (1568/1569), not to it.
 */
const ANIMATION = { ASLEEP: 8082 };
const GRAPHIC = { FLIES: 1568, FLY_IMPACT: 1569, FLESH: [1570, 1571, 1572, 1573], STUNNED: 1575 };
/** As captured: the flies land a tick after they leave, whatever the distance. */
const FLIES_PROJECTILE = { delay: 0, duration: 30, perTile: 0, startHeight: 0, endHeight: 0, angle: 0, progress: 12 };

const WALK = { first: [38, 46], later: [34, 42], unhit: 4, afterTurn: 5 };
const SLEEP = { ticks: 32, stomp: 30, min: 40, max: 80 };
const TURN = { cooldown: 32, chance: 0.05 };
/** Wiki (Pestilent Bloat): "rapid hits of 10-20 every tick"; Protect from Missiles takes 25% off. */
const FLIES = { min: 10, max: 20, protected: 0.75 };
/**
 * Hands land as their falling-flesh graphic (seq 8088, 168 cycles - 5.6 ticks) reaches the floor: five
 * ticks after the shadow (it was three, the flesh still in mid-air). Wiki: the fall was slowed a tick in
 * June 2018. Ones already falling still land if it shuts down meanwhile.
 */
const HANDS = { below: 0.9, count: 16, every: 5, landAfter: 5, min: 30, max: 50, stun: 5 };

/** A clear line from one tile to another (projectile rules, west to east as RegionManager wants). */
function clearLine(from, to, area) {
  const { RegionManager } = Shared.core();
  const [a, b] = from.x <= to.x ? [from, to] : [to, from];
  return RegionManager.canProjectileMove(a.x, a.y, b.x, b.y, a.z ?? 0, 1, 1, area);
}

/**
 * Wiki (Mod Ash): its own line-of-sight check - every tile on the side of its 5x5 nearest the player
 * (both sides when the player is off a corner), any one of them with a clear view is enough.
 */
function bloatSees(bloat, player, area) {
  const at = bloat.getLocation();
  const size = bloat.getSize?.() ?? 5;
  const to = player.getLocation ? Shared.tileOf(player) : player;
  const minX = at.getX();
  const maxX = minX + size - 1;
  const minY = at.getY();
  const maxY = minY + size - 1;
  const tiles = [];
  const column = to.x < minX ? minX : to.x > maxX ? maxX : null;
  const row = to.y < minY ? minY : to.y > maxY ? maxY : null;
  if (column != null) for (let y = minY; y <= maxY; y++) tiles.push({ x: column, y, z: at.getZ() });
  if (row != null) for (let x = minX; x <= maxX; x++) tiles.push({ x, y: row, z: at.getZ() });
  if (!tiles.length) return true;
  return tiles.some((tile) => clearLine(tile, to, area));
}

function inFloor(tile) {
  const { tank } = FLOOR;
  return tile.x >= FLOOR.minX && tile.x <= FLOOR.maxX && tile.y >= FLOOR.minY && tile.y <= FLOOR.maxY
    && !(tile.x >= tank.minX && tile.x <= tank.maxX && tile.y >= tank.minY && tile.y <= tank.maxY);
}

class BloatRoom extends Raid.Room {
  /** ::tobphase: the Bloat has no phases - killed. */
  /** ::tobkillboss: dead now, every phase skipped - a real hit of all it has, so it dies as a kill does. */
  killBoss() {
    const npc = this.bloat;
    if (!npc || npc.getHitpoints() <= 0) return "The Bloat isn't here.";
    Shared.damage(npc, npc.getHitpoints());
    return "The Bloat: killed.";
  }

  skipPhase() {
    if (!this.bloat) return "It isn't here yet.";
    // A real hit of all it has left: dies as a kill does (set to 0 it stood there after the room ended).
    Shared.damage(this.bloat, this.bloat.getHitpoints());
    return "The Bloat: killed.";
  }

  onBuild() {
    this.bloat = this.spawn(BLOAT, START, { scripted: true });
    if (!this.bloat) return;
    this.state = { asleep: false, walkLeft: Shared.random(...WALK.first), sleepTicks: 0, turnCooldown: TURN.cooldown,
      sinceTurn: 99, corner: 3, reverse: false, hitWhileAsleep: true, running: false, handTicks: 0 };
    this.headTo(CORNERS[3]);
  }

  healthBar() {
    const bloat = this.bloat;
    return bloat ? { current: Math.max(0, bloat.getHitpoints()), maximum: bloat.getMaxHitpoints() } : null;
  }

  onComplete() {
    this.state = null;
  }

  /** Damage dealt to it while it walks is halved (Raid.* calls this from the hit hook). */
  modifyHit(npc, hit) {
    if (npc !== this.bloat || !this.state) return;
    // Wiki: below 40% it switches between walking and running with every attack, hit or miss.
    const share = npc.getHitpoints() / Math.max(1, npc.getMaxHitpoints());
    if (share < 0.4) this.state.running = !this.state.running;
    // Attacked while down: its next walk isn't four ticks longer (this was never set, so every walk was).
    if (this.state.asleep) {
      this.state.hitWhileAsleep = true;
      return;
    }
    if (!hit.rolledResistance) {
      for (const part of hit.getHits?.() ?? []) part.setDamage(Math.floor(part.getDamage() / 2));
      hit.updateTotalDamage?.();
    }
  }

  /** The walking half, taken off the rolled hitsplats (Raid.roomResistsRolledHit) so its last hitpoint can go. */
  resistance(npc) {
    return npc === this.bloat && this.state && !this.state.asleep ? 1 / 2 : 1;
  }

  tick() {
    const bloat = this.bloat;
    if (!bloat) return;
    if (bloat.getHitpoints() <= 0) {
      if (this.isStarted()) this.complete();
      return;
    }
    const state = this.state;
    if (!state) return;
    if (state.asleep) {
      this.tickAsleep();
      return;
    }
    this.walk();
    if (!this.isStarted()) return;
    this.flies();
    this.tickHands();
    if (--state.walkLeft <= 0 && state.sinceTurn >= WALK.afterTurn) this.fallAsleep();
  }

  // -------------------------------------------------------------- walking

  headTo(corner) {
    Shared.walkStraight(this.bloat, { ...corner, z: 0 });
  }

  /** Corner to corner round the tank; running doubles the steps; now and then it turns. */
  walk() {
    const state = this.state;
    const bloat = this.bloat;
    const share = bloat.getHitpoints() / Math.max(1, bloat.getMaxHitpoints());
    const runs = share < 0.6 && (share >= 0.4 || state.running);
    bloat.setMovementSteps?.(runs ? 2 : 1);
    state.sinceTurn++;
    // Wiki: a change of speed, like a turn, keeps it up five ticks more.
    if (state.ran !== undefined && state.ran !== runs) state.sinceTurn = 0;
    state.ran = runs;
    if (this.isStarted() && --state.turnCooldown <= 0 && Math.random() < TURN.chance) {
      state.turnCooldown = TURN.cooldown;
      state.sinceTurn = 0;
      state.reverse = !state.reverse;
      // Back the way it came, to the corner it last passed (it went on to the one after next, cutting across
      // the ring and into the tank).
      state.corner = (state.corner + (state.reverse ? 3 : 1)) % 4;
      this.headTo(CORNERS[state.corner]);
      return;
    }
    const at = Shared.tileOf(bloat);
    const target = CORNERS[state.corner];
    if (at.x === target.x && at.y === target.y) {
      state.corner = (state.corner + (state.reverse ? 3 : 1)) % 4;
      this.headTo(CORNERS[state.corner]);
    } else if (!bloat.getMovementQueue().hasRoute?.()) {
      this.headTo(target);
    }
  }

  // -------------------------------------------------------------- flies

  /**
   * Everyone it can see takes 10-20 a tick. Wiki: the flies spread to the players they can see, "even if
   * the Bloat cannot directly see those players" (it was only those standing beside them).
   */
  flies() {
    const bloat = this.bloat;
    const players = this.fighters();
    const seen = players.filter((player) => bloatSees(bloat, player, this.area));
    if (seen.length === 0) return;
    const bitten = new Set(seen);
    for (const player of seen) {
      for (const other of players) {
        if (!bitten.has(other) && clearLine(Shared.tileOf(player), Shared.tileOf(other), this.area)) bitten.add(other);
      }
    }
    for (const player of bitten) {
      const ticks = Shared.projectile(this.area, bloat, player, GRAPHIC.FLIES, FLIES_PROJECTILE);
      const damage = Shared.random(FLIES.min, FLIES.max);
      this.later(Math.max(0, ticks - 1), () => {
        if (player.getHitpoints() <= 0) return;
        player.performGraphic(Shared.gfx(GRAPHIC.FLY_IMPACT));
        Shared.damage(player, Shared.isProtected(player, "ranged") ? Math.floor(damage * FLIES.protected) : damage);
      });
    }
  }

  // -------------------------------------------------------------- sleeping

  fallAsleep() {
    const { Animation } = Shared.core();
    const state = this.state;
    state.asleep = true;
    state.sleepTicks = 0;
    // Counted, so each bot specs once a down (Bots.fightBloat).
    state.downs = (state.downs ?? 0) + 1;
    state.hitWhileAsleep = false;
    const bloat = this.bloat;
    bloat.getMovementQueue().reset();
    bloat.performAnimation(new Animation(ANIMATION.ASLEEP));
  }

  /** It lies still for 32 ticks; on the 30th it stomps everyone it can see. */
  tickAsleep() {
    const state = this.state;
    state.sleepTicks++;
    if (state.sleepTicks === SLEEP.stomp) {
      for (const player of this.fighters()) {
        // Out of its sight - round a corner of the tank, as the guides say to run - it misses.
        if (bloatSees(this.bloat, player, this.area)) Shared.damage(player, Shared.random(SLEEP.min, SLEEP.max));
      }
      Shared.restoreDefence(this.bloat);
    }
    if (state.sleepTicks < SLEEP.ticks) return;
    state.asleep = false;
    state.walkLeft = Shared.random(...WALK.later) + (state.hitWhileAsleep ? 0 : WALK.unhit);
    this.headTo(CORNERS[state.corner]);
  }

  // -------------------------------------------------------------- falling hands

  /** Below 90%, while it walks: a volley every five ticks, landing as their fall ends (HANDS.landAfter). */
  tickHands() {
    const state = this.state;
    const bloat = this.bloat;
    if (bloat.getHitpoints() / Math.max(1, bloat.getMaxHitpoints()) >= HANDS.below) return;
    state.handTicks++;
    if (state.handTicks < HANDS.every) return;
    state.handTicks = 0;
    const tiles = new Map();
    for (let tries = 0; tiles.size < HANDS.count && tries < HANDS.count * 20; tries++) {
      const tile = { x: Shared.random(FLOOR.minX, FLOOR.maxX), y: Shared.random(FLOOR.minY, FLOOR.maxY), z: 0 };
      if (inFloor(tile) && !(state.lastHands ?? []).some((last) => last.x === tile.x && last.y === tile.y)) tiles.set(`${tile.x},${tile.y}`, tile);
    }
    const hands = [...tiles.values()];
    state.lastHands = hands;
    for (const tile of hands) Shared.graphicAt(this.area, Shared.randomOf(GRAPHIC.FLESH), tile);
    // Their shadows, as players see them (the bots keep off: Bots.dodgeHands).
    this.fallingHands = this.fallingHands ?? new Map();
    for (const tile of hands) this.fallingHands.set(`${tile.x},${tile.y}`, hands);
    // Landing whatever it does meanwhile (it used to drop a volley still falling when it shut down).
    this.later(HANDS.landAfter, () => {
      for (const [spot, volley] of [...(this.fallingHands ?? new Map())]) if (volley === hands) this.fallingHands.delete(spot);
      if (this.state) this.landHands(hands);
    });
  }

  landHands(tiles) {
    const { TimerKey } = Shared.core();
    for (const player of this.fighters()) {
      const at = Shared.tileOf(player);
      if (!tiles.some((tile) => tile.x === at.x && tile.y === at.y)) continue;
      Shared.damage(player, Shared.random(HANDS.min, HANDS.max));
      player.performGraphic(Shared.gfx(GRAPHIC.STUNNED, { height: 92 }));
      player.getTimers?.().registers?.(TimerKey.STUN, HANDS.stun);
      player.getMovementQueue().reset();
    }
  }
}

/** Combat forms only; presentation forms and room scenery do not qualify. */
function describeEncounters({ npcIds }) {
  for (const id of Object.values(BLOATS)) npcIds.add(id);
}

module.exports = function registerBloat(api) {
  Shared.bind(api);
  api.onCustomEvent("bestiary:encounters", describeEncounters);
  Raid.registerRoom("BLOAT", BloatRoom);
};

Object.assign(module.exports, { BloatRoom, CORNERS, FLOOR, inFloor, bloatSees });
