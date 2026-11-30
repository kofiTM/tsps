/**
 * One fight with Solak in a ::solak arena, as the RS3 950 server scripts it (Ataraxia950: Native950SolakRun and
 * Native950SolakEncounter). Driven by its own tick task: at(ticks, action), his turn, the phases, the hooks, the end.
 *
 *   phase 1   his autos (a melee that always lands, and its shards on everyone within twelve tiles of the target)
 *             and, between them, the earthen seed, the rootlings, the roots, the blight bombs. At three quarters of
 *             his life, or after the fifth special, he roots himself: both arms, both legs, then the core. The core
 *             carries its wounds from one rooting to the next; when it breaks, phase 2.
 *   phase 2   blight on everyone; four anima eruptions (each leaves an updraft to the Anima storm) and a corruption
 *             of 1,000 that his specials and your hits wear down: anima bombs, the blight rain (shelter under
 *             Nature's Blessing), the binding crush (run up the rooted hand), the Blight Leak, roots, bombs.
 *   phase 3   Erethdor is in Solak's mind. Lead Solak to the eight sigils; each one charged opens Merethiel's
 *             connection for a while. Kill Erethdor there, or charge all eight.
 *   phase 4   Solak's conscience is in the mind and Erethdor's manifestations wear it down. If it dies, everyone
 *             dies. Solak can be killed now; the Burst of Nature must be stopped.
 * Specials.Solak.js holds his specials, Actors.Solak.js the other NPCs of the fight. Every number and line is in
 * data/solak.json. Life points there are RS3's; a hundredth of one is a hitpoint here.
 */
const Common = require("./Common.Solak");
const Arena = require("./Arena.Solak");
const Specials = () => require("./Specials.Solak");
const Actors = () => require("./Actors.Solak");

const data = () => Common.data;

class Fight {
  constructor(area) {
    const d = data();
    this.area = area;
    this.tick = 0;
    this.events = [];
    this.stage = "starting";       // starting -> fighting -> won | ended
    this.stopped = false;
    this.phase = 1;
    this.boss = null;
    this.target = null;
    this.group = 1;                // how many began it: life points grow with it
    this.entrants = new Set();
    this.maxHitpoints = 1;
    // his turn (RS3's own counters)
    this.autos = d.solak.openingAutos;
    this.special = 0;
    this.busyUntil = 0;
    this.nextAttackTick = Infinity;
    this.rootAt = Infinity;
    this.bombCast = false;
    this.untargetable = false;
    // phase 1: the rooted limbs
    this.limbStage = 0;            // 0 none, 1 arms, 2 legs, 3 core
    this.limbsLeft = 0;
    this.limbDeadline = 0;
    this.coreRemaining = 0;        // life points
    this.core = null;
    // phase 2
    this.corruption = d.phase2.corruption;
    this.eruptions = 0;
    this.storm = null;
    this.airReturn = 0;
    this.p2Opened = false;
    this.domeFor = -1;
    this.rainYellFor = -1;
    this.domeCharges = 0;
    this.blessing = null;          // the Blessing of Nature object
    this.charges = new Map();      // player -> 1 while they carry Nature's Blessing
    this.domes = [];               // { tile, until, object }
    this.hand = null;
    this.cleansingAt = 0;
    // phase 3 and 4
    this.sigilCharged = new Array(8).fill(false);
    this.sigilProgress = new Array(8).fill(0);
    this.sigilMarks = new Array(8).fill(null);
    this.chargingSigil = -1;
    this.sigils = 0;
    this.connectionUntil = 0;
    this.mind = new Map();         // player -> the tick they entered Solak's mind
    this.erethdorNpc = null;       // (erethdor() is his voice)
    this.erethdorKilled = false;
    this.mindGuide = null;
    this.conscience = null;
    this.manifestAt = Infinity;
    this.siphonStart = 0;
    this.bursting = false;
    this.burstAt = Infinity;
    this.generation = 0;
    this.stunHits = 0;
    // everyone and everything else
    this.blight = new Map();       // player -> stacks: one more percent from Solak and his blight for each
    this.adds = new Set();         // every NPC the fight spawned besides Solak (each carries __solak.add)
    this.effects = [];             // things that go on by themselves: { process(fight) -> false when over, clear() }
    this.merethiel = null;
    this.freed = null;
    this.connection = null;
    this.hudShown = new Set();
    this.lastHud = null;
    this.lastExtra = null;
  }

  /** Runs `action` `ticks` ticks into the fight (at least one). */
  at(ticks, action) {
    this.events.push({ tick: this.tick + Math.max(1, ticks), action });
  }

  // ------------------------------------------------------------------ who is where

  players() {
    return this.area.getPlayers().filter((player) => player?.isRegistered?.());
  }

  alive() {
    return this.players().filter((player) => player.getHitpoints() > 0);
  }

  realmOf(mobile) {
    return this.area.realmOf(mobile.getLocation());
  }

  /** Alive and in the grove itself: the ones Solak and his blight can reach. */
  ground() {
    return this.alive().filter((player) => this.realmOf(player) === "ground");
  }

  inMind(player) {
    return this.realmOf(player) === "mind";
  }

  mindPlayers() {
    return this.alive().filter((player) => this.inMind(player));
  }

  localOf(mobile) {
    return this.area.localOf(mobile.getLocation());
  }

  /** Chebyshev distance from an arena tile to his 3x3 body, in arena tiles. */
  bodyGap([x, y]) {
    const [bx, by] = this.localOf(this.boss), gap = (v, from) => Math.max(0, from - v, v - (from + Common.SIZE - 1));
    return Math.max(gap(x, bx), gap(y, by));
  }

  live() {
    return !this.stopped && this.stage === "fighting" && !!this.boss?.isRegistered?.() && this.boss.getHitpoints() > 0;
  }

  /** Chebyshev distance from a tile to his 3x3 body. */
  distanceTo(location) {
    return Common.Nex().distanceToBody(location, this.boss.getLocation(), Common.SIZE);
  }

  // ------------------------------------------------------------------ voices

  /** Erethdor, through Solak: over his head and in the chat box. */
  erethdor(text) {
    const speaker = this.boss?.isRegistered?.() ? this.boss : this.area.before;
    speaker?.forceChat?.(text);
    this.whisper(text);
  }

  /** Erethdor in the chat box only. */
  whisper(text) {
    const line = data().lines.erethdor.replace("%s", text);
    for (const player of this.players()) player.sendMessage(line);
  }

  merethielSays(text) {
    const speaker = this.merethiel?.isRegistered?.() ? this.merethiel : this.area.merethiel;
    speaker?.forceChat?.(text);
    const line = data().lines.merethiel.replace("%s", text);
    for (const player of this.players()) player.sendMessage(line);
  }

  merethielTo(player, text) {
    player.sendMessage(data().lines.merethiel.replace("%s", text));
  }

  tell(text) {
    for (const player of this.players()) player.sendMessage(text);
  }

  /** Lines in order, `gap` ticks apart: [["erethdor", text], ["merethiel", text]]. */
  lines(gap, list) {
    list.forEach(([who, text], i) => {
      const speak = () => { if (this.stage !== "fighting" && this.stage !== "starting") return; if (who === "erethdor") this.erethdor(text); else this.merethielSays(text); };
      if (i === 0) speak(); else this.at(gap * i, speak);
    });
  }

  // ------------------------------------------------------------------ blight and damage

  blightOf(player) {
    return this.blight.get(player) ?? 0;
  }

  addBlight(player, stacks) {
    if (stacks > 0) this.blight.set(player, Math.min(1000, this.blightOf(player) + stacks));
  }

  setBlight(player, stacks) {
    if (stacks > 0) this.blight.set(player, stacks); else this.blight.delete(player);
  }

  /** Blight's own damage (nothing stops it), in RS3 life points, a hundredth more for each stack; then more stacks. */
  hurt(player, lifePoints, stacks = 0) {
    if (!player?.isRegistered?.() || player.getHitpoints() <= 0) return 0;
    const amount = Common.hp(lifePoints * (1 + this.blightOf(player) * 0.01));
    if (amount > 0) Common.Nex().damage(player, amount);
    this.addBlight(player, stacks);
    return amount;
  }

  /**
   * A hit of his with a style: up to `lifePoints`, a hundredth more for each blight stack, cut by the matching
   * protection prayer. `always`: it cannot miss (his melee); otherwise it is rolled like any NPC's attack.
   */
  hit(from, player, style, lifePoints, { always = false, least = 0, prayerFactor = data().solak.prayerFactor, delay = 0, landed = null } = {}) {
    const Nex = Common.Nex();
    const most = lifePoints * (1 + this.blightOf(player) * 0.01);
    if (always) {
      const land = () => {
        if (!player.isRegistered() || player.getHitpoints() <= 0) return;
        const rolled = least + Math.random() * (most - least);
        const amount = Common.hp(rolled * (Nex.protectedStyle(player) === style ? prayerFactor : 1));
        Nex.damage(player, amount);
        landed?.(amount);
      };
      if (delay > 0) this.at(delay, land); else land();
      return;
    }
    Nex.strike(from, player, style, Math.max(1, Math.round(most / 100)), delay, { prayed: (praying) => (praying === style ? prayerFactor : 1), landed });
  }

  /** Held in place: RS3's stun and bind. */
  bind(player, ticks) {
    try { Common.core.CombatFactory.freeze(player, ticks * 0.6); } catch (e) { console.error("[solak] bind", e); }
  }

  // ------------------------------------------------------------------ the tick

  process() {
    if (this.stopped) return;
    this.tick++;
    const due = this.events.filter((event) => event.tick <= this.tick);
    this.events = this.events.filter((event) => event.tick > this.tick);
    for (const event of due) {
      try { event.action(); } catch (e) { console.error("[solak] fight event", e); }
      if (this.stopped) return;
    }
    if (this.boss) for (const player of this.players()) if (!this.hudShown.has(player)) this.showHud(player);
    if (this.stage === "fighting") {
      if (this.players().length === 0) { this.end(false); return; }
      const running = this.effects;
      this.effects = [];
      const kept = running.filter((effect) => {
        try { return effect.process(this) !== false; } catch (e) { console.error("[solak] effect", e); try { effect.clear?.(this); } catch (_e) { /* gone */ } return false; }
      });
      this.effects = kept.concat(this.effects);
      if (this.stopped) return;
      try { this.world(); } catch (e) { console.error("[solak] world", e); }
      if (this.stopped) return;
      for (const npc of [...this.adds]) { try { npc.__solak?.add?.tick?.(this); } catch (e) { console.error("[solak] add", e); } if (this.stopped) return; }
      try { this.act(); } catch (e) { console.error("[solak] his turn", e); }
    }
    this.updateHud();
  }

  /** Everything that runs on the fight's clock and is not his turn (RS3: Native950SolakRun.tick). */
  world() {
    const d = data(), now = this.tick;
    for (const dome of this.domes.filter((x) => now >= x.until)) { Arena.remove(this.area, dome.object); this.domes.splice(this.domes.indexOf(dome), 1); }
    for (const [player, since] of [...this.mind]) {
      if (!this.players().includes(player) || !this.inMind(player)) this.mind.delete(player);
      else if (this.phase === 3 && now - since >= d.phase3.mindTicks) this.exitMind(player);
    }
    if (this.airReturn > 0 && now >= this.airReturn) {
      for (const player of this.alive()) if (this.realmOf(player) === "air") player.moveTo(this.area.local(d.tiles.airReturn));
      this.airReturn = 0;
    }
    if (this.limbStage > 0 && now >= this.limbDeadline) this.limbsTimedOut();
    if (this.phase === 2) {
      const storm = d.phase2.storm;
      if (this.storm?.isRegistered?.() && now % storm.dischargeEvery === 0) {
        for (const player of this.ground()) this.hurt(player, storm.discharge, storm.dischargeBlight);
        this.drainStorm(storm.fades);
      }
      if (this.corruption <= 0 && this.eruptions === 4) this.phaseThree();
    }
    if (this.phase === 3 && this.sigils < 8) this.chargeSigils();
    if (this.phase === 4 && this.conscience?.isRegistered?.() && now >= this.manifestAt) {
      this.manifestAt = now + d.softened.manifestations.every;
      Actors().manifestation(this, Common.pick(d.tiles.manifestations), "mind", 0);
    }
  }

  // ------------------------------------------------------------------ the start

  /** `player` challenged him. Everyone in the arena is in. */
  begin(player) {
    const d = data(), area = this.area;
    for (const p of this.players()) this.entrants.add(p);
    this.group = Math.max(1, this.entrants.size);
    this.coreRemaining = d.phase1.coreLifePointsPerPlayer * this.group;
    this.maxHitpoints = Common.health(d.solak.lifePointsBase * (this.group + 1));
    // the Solak who waited becomes the one who fights
    if (area.before?.isRegistered?.()) { area.standing.delete(area.before); Common.api.removeNpc(area.before); }
    area.before = null;
    const boss = Arena.spawn(area, d.npcs.solak, d.tiles.home);
    if (!boss) { this.tell("Solak is not in the game: NPC " + d.npcs.solak + " is missing."); this.end(false); return; }
    boss.setAggressive?.(false);
    boss.setFlag?.("movement:walk-through-entities");
    boss.setFlag?.("combat:no-regen");
    boss.setMaxHitpoints?.(this.maxHitpoints);
    boss.setHitpoints(this.maxHitpoints);
    boss.__solak = { kind: "boss", fight: this };
    this.boss = boss;
    this.merethiel = area.merethiel;
    boss.faceTile?.(area.local(d.tiles.arrive));
    this.stage = "fighting";
    this.target = player;
    boss.setMobileInteraction?.(player);
    this.nextAttackTick = this.tick + d.solak.attackEvery;
    this.rootAt = this.tick + d.solak.rootsAt;
    this.at(1, () => this.lines(3, d.lines.start));
  }

  // ------------------------------------------------------------------ his turn (RS3: Native950SolakEncounter.tick)

  act() {
    const d = data(), boss = this.boss, now = this.tick;
    if (!boss?.isRegistered?.() || boss.getHitpoints() <= 0) return;
    if (this.phase === 1 && this.limbStage === 0 && now >= this.rootAt) { this.rootAt = Infinity; Specials().roots(this, false); }
    const s = d.phase3.siphon;
    if (this.siphonStart > 0 && now >= this.siphonStart + s.startsAfter && (now - this.siphonStart) % s.every === 1) {
      const grown = 1 + Math.floor((now - this.siphonStart - s.startsAfter) / s.every);
      for (const player of this.ground()) this.hurt(player, d.softened.siphon.damage * grown, 1);
    }
    if (this.phase === 4 && now >= this.burstAt && !this.bursting) Specials().burst(this);
    const ground = this.ground();
    if (ground.length === 0) { this.target = null; boss.setMobileInteraction?.(null); return; }
    if (now < this.busyUntil) return;
    if (!this.target || !ground.includes(this.target)) this.retarget(ground);
    this.move();
    if (now < this.nextAttackTick) return;
    if (this.distanceTo(this.target.getLocation()) > d.solak.range) return;
    if (this.autos <= 0) { Specials().next(this); return; }
    this.auto(this.target, ground);
    this.autos--;
    Specials().prerain(this);
    this.nextAttackTick = now + (this.phase === 1 && this.special === 4 && this.autos < 4 ? 3 : d.solak.attackEvery);
  }

  /** Whoever is nearest (RS3 keeps the player he is fighting; alone that is the same thing). */
  retarget(ground = this.ground()) {
    let best = null, bestDistance = Infinity;
    for (const player of ground) {
      const gap = this.distanceTo(player.getLocation());
      if (gap < bestDistance) { best = player; bestDistance = gap; }
    }
    this.target = best;
    if (best) this.boss.setMobileInteraction?.(best);
  }

  /** He walks at his target until he is beside them (his reach is twenty tiles: he never has to arrive). */
  move() {
    const target = this.target;
    if (!target || this.untargetable || this.limbStage > 0) return;
    const gap = this.distanceTo(target.getLocation());
    if (gap === 1) return;
    const boss = this.boss, at = target.getLocation(), base = boss.getLocation(), half = Common.SIZE >> 1;
    let dx = Math.sign(at.getX() - (base.getX() + half)), dy = Math.sign(at.getY() - (base.getY() + half));
    if (gap === 0) { dx = -dx || 1; dy = -dy; }      // under him: he steps off them
    const [x, y] = this.area.localOf(base);
    const fits = (sx, sy) => { for (let i = 0; i < Common.SIZE; i++) for (let j = 0; j < Common.SIZE; j++) if (!Arena.walkable(this.area, [x + sx + i, y + sy + j])) return false; return true; };
    if (!fits(dx, dy)) { if (dx && fits(dx, 0)) dy = 0; else if (dy && fits(0, dy)) dx = 0; else return; }
    const mq = boss.getMovementQueue();
    mq.reset();
    mq.walkStep(dx, dy);
  }

  /** His auto: a melee on his target that always lands, and its shards (ranged) on everyone within twelve tiles of them. */
  auto(target, ground) {
    const d = data(), boss = this.boss;
    boss.setMobileInteraction?.(target);
    boss.performAnimation(Common.Nex().animation(d.anims.auto));
    this.hit(boss, target, "melee", d.solak.melee, { always: true, delay: 1 });
    const at = this.localOf(target);
    for (const other of ground) {
      if (other !== target && Common.distance(this.localOf(other), at) <= d.solak.shatterRadius) this.hit(boss, other, "ranged", d.solak.shatter, { delay: 1 });
    }
  }

  /** He stops for something; `ticks` from now his turn is his again. */
  hold(ticks) {
    this.busyUntil = ticks === Infinity ? Infinity : this.tick + ticks;
    this.boss.getMovementQueue().reset();
  }

  /** Back to his own tile in the middle. */
  home() {
    this.boss.getMovementQueue().reset();
    this.boss.moveTo(this.area.local(data().tiles.home));
  }

  /** The other Solak on the same body (rooted, or back to himself). */
  form(id) {
    try { this.boss.setNpcTransformationId?.(id === data().npcs.solak ? -1 : id); } catch (e) { console.error("[solak] form", e); }
  }

  // ------------------------------------------------------------------ phase 1: the rooted limbs

  limbs() {
    if (this.limbStage > 0) return;
    const d = data(), p = d.phase1;
    this.hold(Infinity);
    this.home();
    this.untargetable = true;
    this.form(d.npcs.rooted);
    this.limbStage = 1;
    this.limbsLeft = 2;
    this.limbDeadline = this.tick + p.limbTicks;
    const life = p.armLifePoints + p.armPerExtraPlayer * (this.group - 1);
    Actors().limb(this, d.npcs.leftArm, d.tiles.arms.left, life);
    Actors().limb(this, d.npcs.rightArm, d.tiles.arms.right, life);
  }

  limbDied() {
    if (--this.limbsLeft > 0) return;
    const d = data(), p = d.phase1;
    if (this.limbStage === 1) {
      this.limbStage = 2;
      this.limbsLeft = 2;
      this.limbDeadline = this.tick + p.limbTicks;
      const life = this.group === 6 ? 105000 : p.legLifePoints + p.legPerExtraPlayer * (this.group - 1);
      Actors().limb(this, d.npcs.leftLeg, d.tiles.legs.left, life);
      Actors().limb(this, d.npcs.rightLeg, d.tiles.legs.right, life);
    } else if (this.limbStage === 2) {
      this.limbStage = 3;
      this.limbDeadline = this.tick + p.coreTicks;
      this.core = Actors().core(this, d.tiles.core, this.coreRemaining);
    }
  }

  /** The time for this stage ran out: the core keeps its wounds and he stands again, or the limbs were not broken. */
  limbsTimedOut() {
    const d = data();
    if (this.limbStage === 3 && this.core?.isRegistered?.()) {
      this.coreRemaining = this.core.getHitpoints() * 100;
      Actors().remove(this, this.core);
      this.core = null;
      this.unroot();
      this.erethdor(d.lines.limbsHeld);
      return;
    }
    for (const npc of [...this.adds]) if (npc.__solak?.kind === "limb") Actors().remove(this, npc);
    this.unroot();
    this.erethdor(d.lines.limbsFailed);
    for (const player of this.alive()) this.hurt(player, d.phase1.failedLimbs);
    const count = this.group <= 2 ? d.phase1.lashersAfterFailure : d.phase1.lashersAfterFailureBigGroup;
    for (let i = 0; i < count; i++) Actors().lasher(this, d.tiles.lashersAfterFailure[i], d.lasher.lifePoints);
  }

  unroot() {
    this.limbStage = 0;
    this.busyUntil = 0;
    this.autos = 7;
    this.untargetable = false;
    this.form(data().npcs.solak);
  }

  // ------------------------------------------------------------------ the phases

  /** The core broke. */
  phaseTwo() {
    const d = data(), p = d.phase2;
    this.limbStage = 0;
    this.core = null;
    this.phase = 2;
    this.form(d.npcs.solak);
    this.hold(p.untargetableTicks);
    this.untargetable = true;
    this.at(p.untargetableTicks, () => { if (this.stage === "fighting" && this.phase === 2) this.untargetable = false; });
    this.autos = 6;
    this.special = 0;
    for (const player of this.alive()) { this.setBlight(player, p.blight); player.sendMessage(d.lines.phase2Blight); }
    this.merethiel = this.swapMerethiel(d.npcs.merethielCleanse);
    const life = this.group === 1 ? p.eruptionLifePoints : p.eruptionLifePointsPerPlayerInGroup * this.group;
    for (const tile of d.tiles.eruptions) Actors().eruption(this, tile, life);
    this.storm = Actors().storm(this, d.tiles.storm, p.storm.lifePointsPerPlayer * this.group);
    this.erethdor(d.lines.phase2);
    this.whisper(d.lines.phase2Whisper);
    this.at(3, () => { if (this.stage === "fighting" && this.phase === 2) this.lines(3, d.lines.phase2Merethiel.map((text) => ["merethiel", text])); });
  }

  /** Merethiel as another of her forms, on her own tile. */
  swapMerethiel(id) {
    const area = this.area, old = area.merethiel;
    if (old?.isRegistered?.()) { area.standing.delete(old); Common.api.removeNpc(old); }
    const npc = Arena.spawn(area, id, data().tiles.merethiel);
    if (npc) { Arena.still(npc); npc.__solak = { kind: "standing", area }; area.standing.add(npc); }
    area.merethiel = npc;
    return npc;
  }

  /** The corruption is gone and the four eruptions are dead. */
  phaseThree() {
    const d = data(), p = d.phase3;
    this.phase = 3;
    this.autos = 7;
    this.special = 0;
    this.busyUntil = 0;
    if (this.storm?.isRegistered?.()) Actors().remove(this, this.storm);
    this.storm = null;
    for (const player of this.alive()) if (this.realmOf(player) === "air") player.moveTo(this.area.local(d.tiles.airReturn));
    this.airReturn = 0;
    const life = this.group === 1 ? p.erethdorLifePoints : p.erethdorLifePointsTwo + p.erethdorLifePointsPerPlayerAfterTwo * (this.group - 2);
    this.erethdorNpc = Actors().erethdor(this, d.tiles.erethdor, life);
    this.mindGuide = Arena.spawn(this.area, d.npcs.merethielCleanse, d.tiles.mindGuide, "mind");
    if (this.mindGuide) { Arena.still(this.mindGuide); this.mindGuide.__solak = { kind: "standing", area: this.area }; this.adds.add(this.mindGuide); }
    d.tiles.sigils.forEach((tile, i) => { this.sigilMarks[i] = Arena.place(this.area, "sigil", tile); });
    this.lines(3, d.lines.phase3);
  }

  /** Solak within three tiles of a sigil that is not charged yet charges it: seventeen ticks in all, any order. */
  chargeSigils() {
    const d = data(), p = d.phase3;
    let near = -1;
    for (let i = 0; i < 8 && near < 0; i++) if (!this.sigilCharged[i] && this.bodyGap(d.tiles.sigils[i]) <= p.sigilRadius) near = i;
    if (near < 0) { this.chargingSigil = -1; return; }
    if (this.chargingSigil !== near) { this.chargingSigil = near; this.merethielSays(d.lines.sigil); this.erethdor(d.lines.sigilCry); }
    if (++this.sigilProgress[near] < p.sigilTicks) return;
    this.chargingSigil = -1;
    this.sigilCharged[near] = true;
    this.sigils++;
    this.connectionUntil = this.tick + p.connectionTicks;
    Arena.remove(this.area, this.sigilMarks[near]);
    this.sigilMarks[near] = Arena.place(this.area, "sigilCharged", d.tiles.sigils[near]);
    for (const player of this.ground()) if (Common.distance(this.localOf(player), d.tiles.sigils[near]) <= p.sigilBlastRadius) this.hurt(player, p.sigilBlast, p.sigilBlight);
    if (this.sigils === 8) this.phaseFour();
  }

  /** Erethdor died in the mind, or all eight sigils are charged. */
  phaseFour() {
    if (this.phase === 4) return;
    const d = data(), p = d.phase4;
    this.phase = 4;
    this.siphonStart = 0;
    this.hold(p.busy);
    this.untargetable = true;
    this.at(p.untargetableTicks, () => { if (this.stage === "fighting") this.untargetable = false; });
    for (const player of this.alive()) this.setBlight(player, 0);
    for (const player of [...this.mind.keys()]) this.exitMind(player);
    if (this.erethdorNpc?.isRegistered?.()) Actors().remove(this, this.erethdorNpc);
    this.erethdorNpc = null;
    this.home();
    this.boss.performAnimation(Common.Nex().animation(d.anims.phaseFour));
    this.conscience = Actors().conscience(this, d.tiles.conscience, p.conscienceLifePoints);
    this.manifestAt = this.tick;
    this.connectionUntil = Infinity;
    this.burstAt = this.tick + p.burst.first;
    this.autos = p.autosBetween;
    this.lines(3, d.lines.phase4);
  }

  // ------------------------------------------------------------------ Solak's mind, Merethiel's help

  /** Merethiel -> Enter / Leave Solak's mind (RS3: Native950SolakRun.realm). */
  realm(player) {
    const d = data(), lines = d.lines, now = this.tick;
    if (this.inMind(player)) {
      if (this.phase === 3 || now - (this.mind.get(player) ?? 0) < d.phase4.mindSwitchTicks) { this.merethielTo(player, this.phase === 3 ? lines.mindHeld : lines.mindTooSoon); return; }
      this.exitMind(player);
      return;
    }
    if (this.phase < 3 || now > this.connectionUntil) { this.merethielTo(player, lines.noConnection); return; }
    if (this.mind.size >= (this.phase === 3 ? d.phase3.mindPlayers : d.phase4.mindPlayers)) { this.merethielTo(player, lines.mindFull); return; }
    this.mind.set(player, now);
    if (this.phase === 3) this.addBlight(player, d.phase3.mindBlight);
    player.getMovementQueue?.().reset?.();
    player.moveTo(this.area.local(d.tiles.mindEnter, "mind"));
  }

  exitMind(player) {
    const d = data();
    this.mind.delete(player);
    if (!player?.isRegistered?.() || !this.players().includes(player)) return;
    player.getMovementQueue?.().reset?.();
    player.moveTo(this.area.local(this.erethdorKilled ? d.tiles.mindLeaveAfterErethdor : d.tiles.mindLeave));
  }

  /** His conscience -> Heal: it costs the healer. */
  healMind(player) {
    const p = data().phase4;
    if (this.stage !== "fighting" || !this.inMind(player) || !this.conscience?.isRegistered?.()) return;
    this.hurt(player, p.healCost);
    if (player.getHitpoints() <= 0) return;
    Common.Nex().healNpc(this.conscience, Common.health(p.heal), Common.health(p.conscienceLifePoints));
  }

  /** Merethiel -> Cleanse: everyone within three tiles of her loses their blight; she needs thirty ticks between. */
  cleanse(player) {
    const d = data(), p = d.phase2;
    if (this.phase < 2 || this.phase > 3) return;
    if (this.tick < this.cleansingAt) { this.merethielTo(player, d.lines.cleanseTired); return; }
    this.cleansingAt = this.tick + p.cleanseEvery;
    const near = this.area.merethiel?.isRegistered?.() ? this.area.localOf(this.area.merethiel.getLocation()) : d.tiles.merethiel;
    for (const other of this.ground()) if (Common.distance(this.localOf(other), near) <= p.cleanseRadius) this.setBlight(other, 0);
    this.area.merethiel?.forceChat?.(d.lines.cleanseOver.replace("%s", player.getUsername?.() ?? "Someone"));
    const line = d.lines.merethiel.replace("%s", d.lines.cleanse);
    for (const other of this.players()) other.sendMessage(line);
  }

  /** In the air, by the storm -> Siphon Blight: the less blight you carry, the more of the storm you take. */
  siphonStorm(player) {
    const s = data().phase2.storm;
    if (!this.storm?.isRegistered?.() || this.realmOf(player) !== "air") return;
    this.drainStorm((10 - this.blightOf(player)) * s.siphonPerMissingBlight, true);
  }

  /** Life points off the storm (or back on it, from a player heavy with blight); gone at nothing. */
  drainStorm(lifePoints, bySiphon = false) {
    const storm = this.storm;
    if (!storm?.isRegistered?.()) return;
    const max = Common.health(data().phase2.storm.lifePointsPerPlayer * this.group);
    const left = Math.max(0, Math.min(max, storm.getHitpoints() - Math.round(lifePoints / 100)));
    if (left > 0) { storm.setHitpoints(left); return; }
    Actors().remove(this, storm);
    this.storm = null;
    if (bySiphon) this.airReturn = this.tick + 1;
  }

  /** Blessing of Nature -> Commune: one of its three charges, one for each player. */
  takeBlessing(player) {
    const d = data();
    if (this.domeCharges < 1 || (this.charges.get(player) ?? 0) > 0) return;
    this.domeCharges--;
    this.charges.set(player, 1);
    if (this.domeCharges === 0 && this.blessing) { Arena.remove(this.area, this.blessing); this.blessing = null; }
    player.sendMessage(d.lines.blessingTaken);
  }

  /** The blessing a player carries, let go where they stand: shelter from the rain for ten ticks. */
  releaseBlessing(player) {
    const d = data(), p = d.phase2.rain;
    if ((this.charges.get(player) ?? 0) < 1) return false;
    this.charges.set(player, 0);
    const tile = this.localOf(player);
    this.domes.push({ tile, until: this.tick + d.softened.blessing.domeTicks, object: Arena.place(this.area, "dome", tile) });
    player.sendMessage(d.lines.blessingReleased);
    return true;
  }

  sheltered(player) {
    const at = this.localOf(player), radius = data().phase2.rain.domeRadius;
    return this.domes.some((dome) => Common.distance(dome.tile, at) <= radius);
  }

  /** Rooted hand -> Run up: 200 corruption gone, and his answer. */
  climb(player) {
    const d = data(), p = d.phase2.crush;
    if (!this.hand || this.stage !== "fighting") return;
    Arena.remove(this.area, this.hand);
    this.hand = null;
    this.corruption = Math.max(0, this.corruption - p.climbCorruption);
    player.sendMessage(d.lines.climb);
    this.hit(this.boss, player, "melee", p.climbHit, { always: true, least: p.climbHit, landed: () => player.sendMessage(d.lines.climbHit) });
    this.addBlight(player, p.climbBlight);
  }

  // ------------------------------------------------------------------ HUD

  /** The second bar: the core, the corruption, Erethdor, his conscience (RS3's interface 1185). */
  extraValues() {
    const d = data();
    if (this.phase === 1) return { current: Math.round((this.core?.isRegistered?.() ? this.core.getHitpoints() * 100 : this.coreRemaining) / 100), maximum: Common.health(d.phase1.coreLifePointsPerPlayer * this.group) };
    if (this.phase === 2) return { current: this.corruption, maximum: d.phase2.corruption };
    if (this.phase === 3) { const e = this.erethdorNpc; return { current: e?.isRegistered?.() ? e.getHitpoints() : 0, maximum: e?.__solak?.max ?? 1 }; }
    return { current: this.conscience?.isRegistered?.() ? this.conscience.getHitpoints() : 0, maximum: Common.health(d.phase4.conscienceLifePoints) };
  }

  hudValues() {
    return { npcId: data().npcs.solak, current: Math.max(0, this.boss?.getHitpoints?.() ?? 0), maximum: this.maxHitpoints };
  }

  showHud(player) {
    if (!this.boss || this.stage !== "fighting") return;
    this.hudShown.add(player);
    Common.api.emitCustomEvent("boss-hud:show", { player, ...this.hudValues() });
    Common.api.emitCustomEvent("boss-hud:extra", { player, ...this.extraValues() });
  }

  updateHud() {
    if (!this.boss || this.stage !== "fighting") return;
    const values = this.hudValues(), extra = this.extraValues();
    if (!this.lastHud || this.lastHud.current !== values.current) {
      this.lastHud = values;
      for (const player of this.hudShown) Common.api.emitCustomEvent("boss-hud:update", { player, ...values, force: false });
    }
    if (!this.lastExtra || this.lastExtra.current !== extra.current || this.lastExtra.maximum !== extra.maximum) {
      this.lastExtra = extra;
      for (const player of this.hudShown) Common.api.emitCustomEvent("boss-hud:extra", { player, ...extra });
    }
  }

  playerLeft(player) {
    if (this.hudShown.delete(player)) {
      Common.api.emitCustomEvent("boss-hud:extra", { player, current: 0, maximum: 1, hidden: true });
      Common.api.emitCustomEvent("boss-hud:hide", { player });
    }
    this.blight.delete(player);
    this.charges.delete(player);
    this.mind.delete(player);
    if (this.target === player) this.target = null;
  }

  // ------------------------------------------------------------------ the end

  /** What only lasts a few ticks (marks, a seed, roots, an updraft, the rooted hand), gone now: for a phase skipped by command, which drops the events that would have taken them away. */
  sweep() {
    const passing = new Set(["mark", "seed", "roots", "updraft", "hand"]);
    for (const entry of [...this.area.placed]) if (passing.has(entry.symbol)) Arena.remove(this.area, entry);
    this.hand = null;
  }

  /** Everything the fight left in the arena, gone: its NPCs, the sigils, domes, the hand, the blessing. */
  clearField() {
    for (const effect of this.effects) { try { effect.clear?.(this); } catch (e) { console.error("[solak] clear", e); } }
    this.effects = [];
    for (const npc of [...this.adds]) if (npc?.isRegistered?.()) Common.api.removeNpc(npc);
    this.adds.clear();
    this.core = null; this.storm = null; this.erethdorNpc = null; this.conscience = null; this.mindGuide = null;
    for (const object of [...this.area.placed]) if (object !== this.connection) Arena.remove(this.area, object);
    this.domes = []; this.hand = null; this.blessing = null; this.sigilMarks.fill(null);
  }

  /** Solak's conscience is gone: Erethdor has him, and everyone dies (the arena's safe death catches it). */
  wipe() {
    if (this.stage !== "fighting") return;
    this.erethdor(data().lines.wipe);
    const players = this.alive();
    this.end(false);
    for (const player of players) Common.Nex().damage(player, player.getHitpoints());
  }

  /** His life reached nothing in phase 4: he is free. Nothing more happens to anyone. */
  won() {
    if (this.stage !== "fighting") return;
    const d = data(), area = this.area;
    this.stage = "won";
    this.events = [];
    area.won = true;
    for (const player of [...this.mind.keys()]) this.exitMind(player);
    for (const player of this.alive()) if (this.realmOf(player) !== "ground") player.moveTo(area.local(d.tiles.afterWin));
    this.clearField();
    for (const player of this.ground()) if (this.distanceTo(player.getLocation()) <= 4) player.moveTo(area.local(d.tiles.afterWin));
    this.merethielSays(d.lines.won);
    this.at(3, () => this.freedStands());
  }

  /** The freed Solak where he fell, Merethiel at peace, and her connection as the way out. */
  freedStands() {
    if (this.stage !== "won") return;
    const d = data(), area = this.area;
    if (this.boss?.isRegistered?.()) Common.api.removeNpc(this.boss);
    const freed = Arena.spawn(area, d.npcs.freed, d.tiles.freed);
    if (freed) { Arena.still(freed); freed.__solak = { kind: "freed", area }; area.standing.add(freed); this.freed = freed; }
    this.swapMerethiel(d.npcs.merethielAfter);
    this.connection = Arena.place(area, "connection", d.tiles.connection);
    this.end(true);
  }

  /** He was freed (`killed`) or the fight was ended (::solakend, the arena closing, a wipe). */
  end(killed) {
    if (this.stage === "ended") return;
    const wasWon = this.stage === "won";
    this.stage = "ended";
    for (const player of [...this.hudShown]) this.playerLeft(player);
    this.blight.clear();
    try { this.clearField(); } catch (e) { console.error("[solak] clear field", e); }
    if (!killed) {
      if (this.boss?.isRegistered?.()) Common.api.removeNpc(this.boss);
      for (const player of this.players()) if (this.realmOf(player) !== "ground") player.moveTo(this.area.local(data().tiles.arrive));
      if (!wasWon) { try { Arena.standBefore(this.area); } catch (e) { console.error("[solak] stand before", e); } }
    }
    if (this.area.fight === this) this.area.fight = null;
    this.stopped = true;
    this.events = [];
  }
}

/** Starts a fight in `area`, driven by a tick task of its own. */
function start(area, player) {
  if (area.fight && area.fight.stage !== "ended") return area.fight;
  if (area.won) Arena.standBefore(area);
  const fight = new Fight(area);
  area.fight = fight;
  const { Task, TaskManager } = Common.core;
  TaskManager.submit(new (class extends Task {
    constructor() { super(1, null, false); }
    execute() {
      if (fight.stopped) { this.stop(); return; }
      fight.process();
    }
  })());
  try { fight.begin(player); } catch (e) { console.error("[solak] start", e); fight.end(false); }
  return fight;
}

// ------------------------------------------------------------------ hooks

const total = (hit) => hit.getHits().reduce((sum, part) => sum + part.getDamage(), 0);
const zero = (hit) => { for (const part of hit.getHits()) part.setDamage(0); hit.updateTotalDamage(); };
/** The whole hit multiplied; what is left over under one is a chance of one. */
const scale = (hit, factor) => { for (const part of hit.getHits()) { const v = part.getDamage() * factor, whole = Math.floor(v); part.setDamage(whole + (Math.random() < v - whole ? 1 : 0)); } hit.updateTotalDamage(); };
const attackerOf = (hit) => { const attacker = hit.getAttacker?.(); return attacker?.isPlayer?.() ? attacker.getAsPlayer() : null; };

/** What may be hurt, and by how much (RS3: Native950SolakEncounter.incoming and lethal, and each add's own). */
function modifyHit({ npc, hit }) {
  const own = npc?.__solak;
  if (!own || !own.fight) return;
  const fight = own.fight, d = data(), attacker = attackerOf(hit);
  if (fight.stopped || fight.stage !== "fighting") { zero(hit); return; }
  if (own.kind !== "boss") { Actors().modifyHit(fight, npc, hit, attacker); return; }
  if (attacker && fight.realmOf(attacker) !== "ground") { zero(hit); attacker.sendMessage(d.lines.notInArena); return; }
  if (fight.untargetable || fight.limbStage > 0 || (fight.phase === 4 && fight.tick < fight.busyUntil)) { zero(hit); attacker?.sendMessage(d.lines.untargetable); return; }
  const kept = d.solak.damageKept, max = fight.maxHitpoints, life = npc.getHitpoints();
  const floor = fight.phase === 1 ? kept.phase1 : fight.phase === 2 ? (fight.eruptions < 4 ? kept.phase2Eruptions : kept.phase2) : fight.phase === 3 ? kept.phase3 : 0;
  if (fight.phase === 2 && fight.eruptions === 4) fight.corruption = Math.max(0, fight.corruption - Math.max(1, Math.floor(total(hit) * d.phase2.corruptionPerLifeShare / max)));
  if (floor > 0 && life <= max * floor) scale(hit, d.solak.weakHitFactor);
  if (total(hit) > 0 && attacker) Specials().struck(fight, attacker);
  // before phase 4 he cannot die: a hit that would end him leaves him one hitpoint
  if (fight.phase < 4 && total(hit) >= life) { const part = hit.getHits()[0]; zero(hit); part.setDamage(Math.max(0, life - 1)); hit.updateTotalDamage(); }
}

function beforeDeath(event) {
  const npc = event.npc, own = npc?.__solak;
  if (!own || !own.fight) return;
  const fight = own.fight;
  if (own.kind === "boss") {
    if (fight.stopped || fight.stage !== "fighting") return;
    if (fight.phase < 4) { event.preventDeath = true; try { npc.setHitpoints(1); } catch (_e) { /* as it is */ } return; }
    fight.won();
    return;
  }
  if (!fight.stopped && fight.stage === "fighting") Actors().beforeDeath(fight, npc);
}

function npcDied({ npc }) {
  const own = npc?.__solak;
  if (!own || !own.fight) return;
  const fight = own.fight;
  fight.adds.delete(npc);
  if (own.kind === "boss") {
    if (fight.stage === "won") { fight.freedStands(); return; }
    if (fight.stopped || fight.stage !== "fighting") return;
    // He is gone and the fight did not end him. In phase 4 that is his end all the same. Before it, it should not
    // happen (no hit may finish him, and his death is refused): the fight ends cleanly instead of standing empty.
    if (fight.phase === 4) { fight.won(); fight.freedStands(); }
    else { console.warn("[solak] Solak died in phase " + fight.phase + ": fight ended"); fight.tell(data().lines.fellEarly); fight.end(false); }
    return;
  }
  if (!fight.stopped && fight.stage === "fighting") Actors().died(fight, npc);
}

/** Every attack in here is the fight's, never the engine's. */
function scriptedClass() {
  const { CombatMethod, CombatType } = Common.core;
  return class SolakScriptedCombat extends CombatMethod {
    start() {}
    hits() { return []; }
    attackSpeed() { return 100; }
    attackDistance() { return 64; }
    canAttack() { return false; }
    type() { return CombatType.MELEE; }
  };
}

function attach(api) {
  const { npcs } = data(), scripted = scriptedClass();
  for (const key of ["solak", "rooted", "conscience", "leftArm", "rightArm", "leftLeg", "rightLeg", "core", "rootling", "lasher", "storm", "eruption", "erethdor", "manifestation"]) api.registerNpcCombatMethodProvider(npcs[key], scripted);
  api.onNpcHitModify(modifyHit);
  api.onNpcBeforeDeath(beforeDeath);
  api.onNpcDeath(npcDied);
  api.onPlayerBeforeDeath(Arena.beforePlayerDeath);
}

module.exports = { Fight, start, attach };
