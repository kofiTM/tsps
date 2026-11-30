"use strict";

/**
 * Wave 1: the Maiden of Sugadinti.
 *
 * Wiki (The Maiden of Sugadinti; "Theatre of Blood/Strategies"):
 * - Every 10 ticks she attacks: Blackstorm at the nearest player (ties by party order), always
 *   landing, for up to 36.5 + 3.5 x the Nylocas Matomenos that have reached her; Protect from
 *   Magic halves it. It drains the target's combat stats by (damage + 1) / 5 half the time,
 *   which stats by their highest attack bonus.
 * - Or blood: a splat on every player's tile and two more in the 5x5 round the furthest of them. A splat
 *   hurts anyone on it for 10 + 2 x those Matomenos, heals her the same and drains prayer.
 *   She can't throw blood again for her next two attacks.
 * - A splat turns into a blood spawn (120 hitpoints) 10% of the time, 20% if someone stood on
 *   it; at most eight. Blood spawns wander leaving trails that hurt for 5-13 and heal her.
 * - At 70%, 50% and 30% she changes form and two Matomenos per player (at most ten) come from
 *   the north and south walls, walking straight to her; each one that reaches her heals her
 *   twice its remaining hitpoints. Freezing them stops them.
 * Cache: her forms 8360-8363, dying 8364/8365, Matomenos 8366, blood spawn 8367, the waiting
 * Maiden loc 32972, the pool of blood left after her (32973), the trail loc 32984.
 * RuneLite (gameval): her animations (8091 blood, 8092 Blackstorm, 8093/8094 dying) and the
 * projectiles and graphic (1577 shadow, 1578 blood, 1579 lingering blood).
 * Captured: the attacks every 10 ticks, the projectiles' timing and arcs, the sounds (176
 * Blackstorm, 3547 blood), the Matomenos' spawn tiles. Estimates: the blood-or-Blackstorm
 * odds (1 in 4; the captures show about one blood throw in five attacks), splats lasting 10
 * ticks and the blood-spawn roll 9 ticks in, prayer drained by half the splat damage, blood
 * spawns' wander, the trails' life.
 */

const Shared = require("./Shared.TheatreOfBlood");
const Raid = require("./RaidState.TheatreOfBlood");

const NPC = { FORMS: [8360, 8361, 8362, 8363], DYING: 8364, MATOMENOS: 8366, BLOOD_SPAWN: 8367 };
const OBJECT = { WAITING: 32972, POOL: 32973, TRAIL: 32984 };
const SPAWN = { x: 3162, y: 4444, z: 0 };
const ANIMATION = { BLOOD: 8091, BLACKSTORM: 8092 };
const GRAPHIC = { SHADOW: 1577, BLOOD: 1578, LINGERING: 1579 };
/** As captured: launch cycle, flight per tile, arc (angle), start offset (progress), heights. */
const PROJECTILE = {
  BLACKSTORM: { delay: 109, duration: 0, perTile: 10, startHeight: 0, endHeight: 0, angle: 0, progress: 11 },
  BLOOD: { delay: 20, duration: 0, perTile: 15, startHeight: 40, endHeight: 0, angle: 15, progress: 11 },
  /** The two splats thrown round a player leave later. */
  BLOOD_EXTRA: { delay: 45, duration: 0, perTile: 15, startHeight: 40, endHeight: 0, angle: 15, progress: 11 },
};
const SOUND = { BLACKSTORM: 176, BLOOD: 3547 };

const ATTACK_TICKS = 10;
const BLOOD_CHANCE = 4;
const BLOOD_COOLDOWN = 2;
const BLACKSTORM = { base: 36.5, perNylo: 3.5 };
const SPLAT = { base: 10, perNylo: 2, ticks: 10, spawnRoll: 9 };
/**
 * Wiki (Blood spawn): Normal mode's spawn has 120 hitpoints, scaled by team size. The NPC definition
 * carries the Entry-mode 7 (monsters-complete.json, generated), so its hitpoints are set here.
 */
/** Her room ends at its barrier (x 3185): blood spawns stay west of it (one wandered out and a ranger chased it through - kofi). */
const ROOM_MAX_X = 3184;
const BLOOD_SPAWN = { hitpoints: 120, max: 8, chance: 0.1, steppedChance: 0.2, radius: 10, step: 3, wanderChance: 1 / 3 };
const TRAIL = { ticks: 40, min: 5, max: 13 };
const THRESHOLDS = [0.7, 0.5, 0.3];
const MAX_MATOMENOS = 10;
/** Five spawn tiles each side, N then S, as captured: four along the wall, one by the east end. */
/**
 * A Matomenos reaching her stands against her while it's consumed: its death animation (cache seq 8097,
 * elemental_death - the cache has no other absorb animation for it; 59 client cycles, 2 ticks), then
 * she heals. The heal waits for it to finish.
 */
const CONSUME = { ANIM: 8097, TICKS: 2, STEP_IN: 2 };
const MATOMENOS_TILES = [
  { x: 3173, y: 4456 }, { x: 3177, y: 4456 }, { x: 3181, y: 4456 }, { x: 3185, y: 4456 }, { x: 3185, y: 4454 },
  { x: 3173, y: 4436 }, { x: 3177, y: 4436 }, { x: 3181, y: 4436 }, { x: 3185, y: 4436 }, { x: 3185, y: 4438 },
];

const key = (tile) => `${tile.x},${tile.y}`;

class MaidenRoom extends Raid.Room {
  /** ::tobphase: down to her next crab wave's share (70/50/30%), or dead after the last. */
  /** ::tobkillboss: dead now, every phase skipped - a real hit of all it has, so it dies as a kill does. */
  killBoss() {
    const npc = this.maiden;
    if (!npc || npc.getHitpoints() <= 0) return "The Maiden isn't here.";
    Shared.damage(npc, npc.getHitpoints());
    return "The Maiden: killed.";
  }

  skipPhase() {
    const npc = this.maiden;
    if (!npc) return "She isn't here yet.";
    const next = THRESHOLDS[this.form ?? 0];
    if (next == null) {
      Shared.damage(npc, npc.getHitpoints());
      return "The Maiden: killed.";
    }
    npc.setHitpoints(Math.max(1, Math.floor(npc.getMaxHitpoints() * next)));
    return `The Maiden: down to ${Math.round(next * 100)}% (crab wave ${(this.form ?? 0) + 1}).`;
  }

  onBuild() {
    this.maiden = null;
    this.waiting = this.placeObject(OBJECT.WAITING, SPAWN, 10, 3);
  }

  onStart() {
    const { ObjectManager } = Shared.core();
    ObjectManager.deregister(this.waiting, true);
    this.objects = this.objects.filter((object) => object !== this.waiting);
    this.maiden = this.spawn(NPC.FORMS[0], SPAWN, { face: Shared.facing("EAST"), scripted: true });
    if (!this.maiden) return;
    this.maiden.getMovementQueue().setBlockMovement(true);
    this.ticks = 0;
    this.form = 0;
    this.nylosAbsorbed = 0;
    this.bloodCooldown = 0;
    this.splats = new Map();
    this.trails = new Map();
    // Tiles her blood is flying at (key -> its landing): seen as it's thrown, so they can be left.
    this.aimed = new Map();
    this.matomenos = new Set();
    this.bloodSpawns = new Set();
  }

  healthBar() {
    const maiden = this.maiden;
    return maiden ? { current: Math.max(0, maiden.getHitpoints()), maximum: maiden.getMaxHitpoints() } : null;
  }

  tick() {
    const maiden = this.maiden;
    if (!this.isStarted() || !maiden) return;
    if (maiden.getHitpoints() <= 0) {
      this.complete();
      return;
    }
    this.ticks++;
    this.checkForms();
    this.tickSplats();
    this.tickMatomenos();
    this.tickBloodSpawns();
    if (this.ticks % ATTACK_TICKS === 0) this.attack();
  }

  onComplete() {
    for (const npc of [...this.matomenos, ...this.bloodSpawns]) this.despawn(npc);
    for (const trail of this.trails.values()) Shared.core().ObjectManager.deregister(trail.object, true);
    this.trails.clear();
    this.splats.clear();
    this.placeObject(OBJECT.POOL, SPAWN, 10, 3);
  }

  // -------------------------------------------------------------- attacks

  attack() {
    const targets = this.fighters();
    if (targets.length === 0) return;
    if (this.bloodCooldown > 0) this.bloodCooldown--;
    if (this.bloodCooldown === 0 && Shared.random(1, BLOOD_CHANCE) === 1) this.throwBlood(targets);
    else this.blackstorm(targets);
  }

  /** The nearest player to her, ties going to the first in the party's order. */
  nearest(targets) {
    let best = null;
    for (const player of targets) {
      if (!best || Shared.distanceTo(this.maiden, player.getLocation()) < Shared.distanceTo(this.maiden, best.getLocation())) best = player;
    }
    return best;
  }

  /** The player furthest from her, ties going to the first in the party's order. */
  furthest(targets) {
    let best = null;
    for (const player of targets) {
      if (!best || Shared.distanceTo(this.maiden, player.getLocation()) > Shared.distanceTo(this.maiden, best.getLocation())) best = player;
    }
    return best;
  }

  blackstorm(targets) {
    const { Animation } = Shared.core();
    const target = this.nearest(targets);
    const maiden = this.maiden;
    maiden.setMobileInteraction?.(target);
    maiden.performAnimation(new Animation(ANIMATION.BLACKSTORM));
    Shared.areaSound(this.area, maiden, SOUND.BLACKSTORM);
    const ticks = Shared.projectile(this.area, maiden, target, GRAPHIC.SHADOW, PROJECTILE.BLACKSTORM);
    const maxHit = BLACKSTORM.base + BLACKSTORM.perNylo * this.nylosAbsorbed;
    const hit = this.strike(maiden, target, "magic", maxHit, Math.max(1, ticks - 1), { accurate: true, prayerMultiplier: 0.5 });
    if (hit.getTotalDamage() > 0 && Math.random() < 0.5) {
      this.later(Math.max(1, ticks - 1), () => drainStats(target, hit.getTotalDamage()));
    }
  }

  throwBlood(targets) {
    const { Animation } = Shared.core();
    this.bloodCooldown = BLOOD_COOLDOWN + 1;
    this.maiden.performAnimation(new Animation(ANIMATION.BLOOD));
    Shared.areaSound(this.area, this.maiden, SOUND.BLOOD);
    const tiles = targets.map((player) => Shared.tileOf(player));
    // Wiki: the two extra splats go round the player standing furthest from her (three on them).
    const centre = Shared.tileOf(this.furthest(targets));
    for (let extra = 0; extra < 2; extra++) {
      tiles.push({ x: centre.x + Shared.random(-2, 2), y: centre.y + Shared.random(-2, 2), z: 0 });
    }
    const aimed = new Set();
    for (const [index, tile] of tiles.entries()) {
      if (aimed.has(key(tile)) || this.splats.has(key(tile)) || !Shared.floorFree(this.area, tile)) continue;
      aimed.add(key(tile));
      const ticks = Shared.projectile(this.area, this.maiden, tile, GRAPHIC.BLOOD, index < targets.length ? PROJECTILE.BLOOD : PROJECTILE.BLOOD_EXTRA);
      this.aimed.set(key(tile), this.ticks + ticks);
      this.later(ticks, () => {
        this.aimed.delete(key(tile));
        this.landSplat(tile);
      });
    }
  }

  landSplat(tile) {
    if (this.splats.has(key(tile))) return;
    Shared.graphicAt(this.area, GRAPHIC.LINGERING, tile);
    const stepped = this.fighters().some((player) => Shared.tileOf(player).x === tile.x && Shared.tileOf(player).y === tile.y);
    this.splats.set(key(tile), { tile, ticks: SPLAT.ticks, stepped });
    this.later(SPLAT.spawnRoll, () => {
      const splat = this.splats.get(key(tile));
      this.rollBloodSpawn(tile, splat?.stepped || stepped);
    });
  }

  rollBloodSpawn(tile, stepped) {
    // None once she's dead: blood still landing as she died rolled one after onComplete cleared them, and
    // it was left standing after the kill (kofi).
    if (this.isCompleted() || !this.maiden || this.maiden.getHitpoints() <= 0) return;
    if (this.bloodSpawns.size >= BLOOD_SPAWN.max || tile.x > ROOM_MAX_X) return;
    if (Math.random() >= (stepped ? BLOOD_SPAWN.steppedChance : BLOOD_SPAWN.chance)) return;
    const spawn = this.spawn(NPC.BLOOD_SPAWN, tile, { scale: false, scripted: true });
    if (!spawn) return;
    const hitpoints = Math.max(1, Math.floor(BLOOD_SPAWN.hitpoints * Shared.MODES[this.raid.mode].hitpoints(this.raid.size)));
    spawn.setMaxHitpoints?.(hitpoints);
    spawn.setHitpoints(hitpoints);
    spawn.__home = tile;
    this.bloodSpawns.add(spawn);
  }

  // -------------------------------------------------------------- the floor

  /** Splats and trails hurt whoever stands on them each tick, and heal her as much. */
  tickSplats() {
    for (const [tileKey, splat] of this.splats) {
      if (--splat.ticks <= 0) this.splats.delete(tileKey);
    }
    for (const [tileKey, trail] of this.trails) {
      if (--trail.ticks <= 0) {
        Shared.core().ObjectManager.deregister(trail.object, true);
        this.trails.delete(tileKey);
      }
    }
    for (const player of this.fighters()) {
      const here = key(Shared.tileOf(player));
      const splat = this.splats.get(here);
      if (splat) {
        splat.stepped = true;
        const damage = SPLAT.base + SPLAT.perNylo * this.nylosAbsorbed;
        Shared.damage(player, damage);
        Shared.heal(this.maiden, damage);
        const { Skill } = Shared.core();
        player.getSkillManager().decreaseCurrentLevel?.(Skill.PRAYER, Math.floor(damage / 2), 0);
      } else if (this.trails.has(here)) {
        const damage = Shared.random(TRAIL.min, TRAIL.max);
        Shared.damage(player, damage);
        Shared.heal(this.maiden, damage);
      }
    }
  }

  // -------------------------------------------------------------- forms and Matomenos

  checkForms() {
    const share = this.maiden.getHitpoints() / Math.max(1, this.maiden.getMaxHitpoints());
    while (this.form < THRESHOLDS.length && share <= THRESHOLDS[this.form]) {
      this.form++;
      this.maiden.setNpcTransformationId?.(NPC.FORMS[this.form]);
      this.spawnMatomenos();
    }
  }

  /** Two per player in the fight, at most ten; with fewer than five players, random tiles. */
  spawnMatomenos() {
    const count = Math.min(MAX_MATOMENOS, 2 * Math.max(1, this.fighters().length));
    const tiles = count >= MATOMENOS_TILES.length ? MATOMENOS_TILES : Shared.shuffle(MATOMENOS_TILES).slice(0, count);
    for (const tile of tiles) {
      // As captured: those from the north wall face south-west, those from the south north-west.
      const face = Shared.facing(tile.y > SPAWN.y ? "SOUTH_WEST" : "NORTH_WEST");
      const nylo = this.spawn(NPC.MATOMENOS, { ...tile, z: 0 }, { scripted: true, face });
      if (!nylo) continue;
      // Hers, for the freeze chance her Matomenos have (freezeMatomenos), and which spawn it came from
      // (MATOMENOS_TILES: N1-N4 and the north's east end, then S1-S4 and the south's).
      nylo.__maidenRoom = this;
      nylo.__spawnIndex = MATOMENOS_TILES.indexOf(tile);
      // Wiki (strategy): they can be "frozen on top of each other in front of Maiden" - they walk
      // through one another into the same tiles, which is how the clumps form (blocking each other,
      // they spread round her front and never stacked).
      nylo.setFlag?.(Shared.core().NPC.WALK_THROUGH_ENTITIES_FLAG, true);
      this.matomenos.add(nylo);
    }
  }

  /** A Matomenos being consumed takes no damage: hits still in the air when it started do nothing (kofi). */
  modifyHit(npc, hit) {
    if (npc?.__consumeAt == null) return;
    for (const part of hit.getHits?.() ?? []) part.setDamage(0);
  }

  /** Each walks to her unless frozen; one that reaches her heals her twice its hitpoints. */
  tickMatomenos() {
    const { PathFinder } = Shared.core();
    for (const nylo of [...this.matomenos]) {
      if (nylo.getHitpoints() <= 0 || !nylo.isRegistered()) {
        this.matomenos.delete(nylo);
        continue;
      }
      // Reaching her is arriving at her front (Wiki: they walk straight to her and heal her if they
      // reach her): beside her body, side on - not brushing a corner of it on the way round, which
      // counted crabs still walking in and left the freezers no time (an estimate of the tile rule).
      // Being consumed (kofi: in OSRS they stand against her as she takes them in): the heal when it's
      // done, and only if it's still alive - one killed meanwhile heals her nothing.
      if (nylo.__consumeAt != null) {
        if (this.ticks < nylo.__consumeAt) continue;
        Shared.heal(this.maiden, 2 * nylo.getHitpoints());
        this.nylosAbsorbed++;
        this.matomenos.delete(nylo);
        this.despawn(nylo);
        continue;
      }
      // Reached her: on into her body (kofi: touching her square it still looked a step short - her model
      // sits in from its edge), then consumed there.
      if (nylo.__steppingIn) {
        const at = Shared.tileOf(nylo);
        const to = nylo.__stepTo;
        const there = at.x === to.x && at.y === to.y;
        // Frozen on the way in, it holds where it is (kofi: one frozen short of its last tile was consumed a few
        // seconds later, its tries running out) - on again only once the freeze is gone.
        if (!there && Shared.frozen(nylo)) continue;
        // One step at a time through her edge: on again till it's there (a few tries at most).
        if (!there && nylo.__stepTries++ < CONSUME.STEP_IN + 1) {
          if (!nylo.getMovementQueue().hasRoute?.()) Shared.walkStraight(nylo, to);
          continue;
        }
        nylo.__steppingIn = false;
        const { Animation } = Shared.core();
        nylo.setPositionToFace?.(this.maiden.getLocation().transform(3, 3));
        nylo.performAnimation(new Animation(CONSUME.ANIM));
        nylo.__consumeAt = this.ticks + CONSUME.TICKS;
        // Being taken in, it can't be attacked any more (kofi: killed mid-animation); hits already flying do nothing (modifyHit).
        nylo.setUntargetable?.(true);
        continue;
      }
      // Frozen, it stays put - touching her square or not (kofi: two frozen ones a step off her model were
      // eaten). One frozen while stepping in waits there too, till its freeze is gone.
      if (Shared.frozen(nylo)) continue;
      if (reached(nylo, this.maiden)) {
        const at = Shared.tileOf(nylo);
        const m = this.maiden.getLocation();
        const mSize = this.maiden.getSize?.() ?? 6;
        const nSize = nylo.getSize?.() ?? 2;
        // Toward the middle of her, CONSUME.STEP_IN tiles, along the side it reached.
        const dx = at.x >= m.getX() + mSize ? -1 : at.x + nSize <= m.getX() ? 1 : 0;
        const dy = at.y >= m.getY() + mSize ? -1 : at.y + nSize <= m.getY() ? 1 : 0;
        nylo.__steppingIn = true;
        nylo.__stepTries = 0;
        nylo.__stepTo = { x: at.x + dx * CONSUME.STEP_IN, y: at.y + dy * CONSUME.STEP_IN, z: at.z };
        Shared.walkStraight(nylo, nylo.__stepTo);
        continue;
      }
      if (Shared.frozen(nylo) || nylo.getMovementQueue().hasRoute?.()) continue;
      // Wiki (strategy): they walk straight to her and the north and south ones "meet in the centre" in
      // front of her, where they clump. Each aimed at the middle of her east side (aiming at the corner
      // on its own side kept the two groups four tiles apart, so they never clumped).
      PathFinder.calculateWalkRoute(nylo, SPAWN.x + 6, SPAWN.y + 2);
    }
  }

  /**
   * Blood spawns wander round where they appeared, leaving trails behind them: a short walk to a free
   * tile near (within BLOOD_SPAWN.step, inside BLOOD_SPAWN.radius of home, never into her) now and then.
   * (A route to a random far tile often failed in silence, and they stood still - kofi saw it.)
   */
  tickBloodSpawns() {
    for (const spawn of [...this.bloodSpawns]) {
      if (spawn.getHitpoints() <= 0 || !spawn.isRegistered()) {
        this.bloodSpawns.delete(spawn);
        continue;
      }
      this.leaveTrail(Shared.tileOf(spawn));
      if (Shared.frozen(spawn) || spawn.getMovementQueue().isMovings?.() || Math.random() >= BLOOD_SPAWN.wanderChance) continue;
      const home = spawn.__home;
      const at = Shared.tileOf(spawn);
      for (let attempt = 0; attempt < 8; attempt++) {
        const tile = { x: at.x + Shared.random(-BLOOD_SPAWN.step, BLOOD_SPAWN.step), y: at.y + Shared.random(-BLOOD_SPAWN.step, BLOOD_SPAWN.step), z: at.z };
        if ((tile.x === at.x && tile.y === at.y) || tile.x > ROOM_MAX_X || Math.abs(tile.x - home.x) > BLOOD_SPAWN.radius || Math.abs(tile.y - home.y) > BLOOD_SPAWN.radius) continue;
        if (!Shared.floorFree(this.area, tile) || Shared.distanceTo(this.maiden, tile) === 0) continue;
        Shared.core().PathFinder.calculateWalkRoute(spawn, tile.x, tile.y);
        break;
      }
    }
  }

  leaveTrail(tile) {
    const existing = this.trails.get(key(tile));
    if (existing) {
      existing.ticks = TRAIL.ticks;
      return;
    }
    const { GameObject, ObjectManager } = Shared.core();
    const object = new GameObject(OBJECT.TRAIL, Shared.loc(tile), 10, Shared.random(0, 3), this.area);
    ObjectManager.register(object, true);
    this.trails.set(key(tile), { object, ticks: TRAIL.ticks });
  }

  destroy() {
    if (this.trails) {
      for (const trail of this.trails.values()) Shared.core().ObjectManager.deregister(trail.object, true);
      this.trails.clear();
    }
    super.destroy();
  }
}

/** A Matomenos beside her body, side on (sharing a row or column with it, not only a corner). */
function reached(nylo, maiden) {
  // Touching her (gap counts touching as 1). It used to vanish the tick it stepped in, so it looked to stop
  // short (kofi); now it stands there while consumed (CONSUME).
  if (gap(nylo, maiden) > 1) return false;
  const n = nylo.getLocation();
  const m = maiden.getLocation();
  const nSize = nylo.getSize?.() ?? 1;
  const mSize = maiden.getSize?.() ?? 1;
  const rows = n.getY() <= m.getY() + mSize - 1 && n.getY() + nSize - 1 >= m.getY();
  const columns = n.getX() <= m.getX() + mSize - 1 && n.getX() + nSize - 1 >= m.getX();
  return rows || columns;
}

/** Chebyshev distance between two actors' footprints: 1 when they touch, 0 when they overlap. */
function gap(a, b) {
  const box = (actor) => {
    const at = actor.getLocation();
    const size = actor.getSize?.() ?? 1;
    return { minX: at.getX(), minY: at.getY(), maxX: at.getX() + size - 1, maxY: at.getY() + size - 1 };
  };
  const first = box(a);
  const second = box(b);
  const dx = Math.max(0, second.minX - first.maxX, first.minX - second.maxX);
  const dy = Math.max(0, second.minY - first.maxY, first.minY - second.maxY);
  return Math.max(dx, dy);
}

/**
 * Wiki (The Maiden of Sugadinti, 9 January 2020; Nylocas Matomenos): the chance of freezing one of her
 * Matomenos rises with the caster's effective magic attack, sure at +140 - an attack roll of
 * (base Magic + 9) x 204. Below that the chance here is the roll's share of it (an estimate). An ice
 * spell that lands with damage freezes as anywhere; one that doesn't (a splash, or a 0) gets a second
 * roll, so the two together come to that chance.
 */
/** How long (ticks) a caster's chance from its cast stands for its barrage's landing. */
const CAST_CHANCE_TICKS = 10;
const ICE_FREEZE_TICKS = { ICE_RUSH: 8, ICE_BURST: 16, ICE_BLITZ: 24, ICE_BARRAGE: 32 };

function freezeChance(player, npc) {
  const { AccuracyFormulasDpsCalc, Skill } = Shared.core();
  const attack = AccuracyFormulasDpsCalc.attackMagicRoll(player, npc);
  const sure = (player.getSkillManager().getMaxLevel(Skill.MAGIC) + 9) * 204;
  return Math.min(1, attack / sure);
}

/**
 * Rolled as the barrage lands (onCombatHitResolved), as a freeze lands with its spell: rolled at the
 * cast it froze a crab 2 ticks after any barrage, near or far, before the spell had flown (watched).
 */
/**
 * The freeze chance worked out as the barrage is cast (onNpcHitModify), in the gear it was cast in: worked
 * out as it landed, the caster was back in its ranged gear and a sure freeze came out at 38% (watched).
 */
function stashFreezeChance({ npc, hit }) {
  if (npc?.getId?.() !== NPC.MATOMENOS || !hit?.getAttacker?.()?.isPlayer?.() || !hit.getSpell?.()) return;
  const player = hit.getAttacker().getAsPlayer();
  const { AccuracyFormulasDpsCalc } = Shared.core();
  hit.__freezeChance = freezeChance(player, npc);
  hit.__landChance = AccuracyFormulasDpsCalc.hitChance(AccuracyFormulasDpsCalc.attackMagicRoll(player, npc), AccuracyFormulasDpsCalc.defenseMagicRoll(npc));
}

function freezeMatomenos({ target, hit }) {
  const npc = target;
  if (npc?.getId?.() !== NPC.MATOMENOS || !(npc.__maidenRoom instanceof MaidenRoom)) return;
  const attacker = hit?.getAttacker?.();
  if (!attacker?.isPlayer?.()) return;
  const { CombatSpells, CombatFactory, AccuracyFormulasDpsCalc, TimerKey } = Shared.core();
  const name = Object.keys(ICE_FREEZE_TICKS).find((spell) => CombatSpells[spell] === hit.getSpell?.());
  if (!name || npc.getTimers?.().has?.(TimerKey.FREEZE)) return;
  // A hit that lands with damage freezes the usual way.
  if (hit.isAccurate?.() && hit.getTotalDamage() > 0) return;
  const player = attacker.getAsPlayer();
  // The caster's chance as it cast (Bots: in its mage set), else as the hit was made.
  const cast = player.__barrageChance && Shared.cycle() - player.__barrageChance.at <= CAST_CHANCE_TICKS ? player.__barrageChance : null;
  const wanted = cast?.chance ?? hit.__freezeChance ?? freezeChance(player, npc);
  const landed = cast?.land ?? hit.__landChance ?? AccuracyFormulasDpsCalc.hitChance(AccuracyFormulasDpsCalc.attackMagicRoll(player, npc), AccuracyFormulasDpsCalc.defenseMagicRoll(npc));
  const second = landed >= 1 ? 1 : Math.max(0, (wanted - landed) / (1 - landed));
  if (Math.random() < second) CombatFactory.freezeTicks(npc, ICE_FREEZE_TICKS[name], null, attacker, "ice");
}

/** Wiki: (damage + 1) / 5 off the stats behind the target's highest attack bonus. */
function drainStats(player, damage) {
  const { Skill } = Shared.core();
  const bonuses = player.getBonusManager?.()?.getAttackBonus?.() ?? [];
  let best = 0;
  for (let i = 1; i < 5; i++) if ((bonuses[i] ?? 0) > (bonuses[best] ?? 0)) best = i;
  const amount = Math.floor((damage + 1) / 5);
  if (amount <= 0) return;
  const skills = best <= 2 ? [Skill.ATTACK, Skill.STRENGTH] : best === 3 ? [Skill.MAGIC] : [Skill.RANGED];
  const manager = player.getSkillManager();
  for (const skill of skills) manager.decreaseCurrentLevel?.(skill, amount, 1);
  player.sendMessage("Your stats are drained.");
}

/** Combat forms only; presentation forms and room scenery do not qualify. */
function describeEncounters({ npcIds }) {
  for (const ids of Object.values(NPCS)) {
    for (const id of [...ids.FORMS, ids.MATOMENOS, ids.BLOOD_SPAWN]) npcIds.add(id);
  }
}

module.exports = function registerMaiden(api) {
  Shared.bind(api);
  api.onCustomEvent("bestiary:encounters", describeEncounters);
  Raid.registerRoom("MAIDEN", MaidenRoom);
  api.onNpcHitModify(stashFreezeChance);
  api.onCombatHitResolved(freezeMatomenos);
};

Object.assign(module.exports, { MaidenRoom, NPC, MATOMENOS_TILES, gap, drainStats, freezeChance, freezeMatomenos });
