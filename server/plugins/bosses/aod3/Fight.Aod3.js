/**
 * One fight with Nex, Angel of Death in an ::aod3 arena, as the RS3 950 server scripts it (Ataraxia950,
 * activities/aod: AoDController, AoDNex and the ability classes). Driven by its own tick task, on the pattern of
 * the owner's Fight.AngelOfDeath: at(ticks, action), her shouts, the HUD.
 *
 *   start      the Flowing energy is interrupted: four elements fly in from the corners, an explosion, and she
 *              lands in the middle (tick 6) and speaks (tick 8). From then she can be attacked.
 *   stage 1    her attacks (melee beside her two times in three, else magic at everyone) and, every 30 to 50
 *              seconds, Power from the Elements and Shadow Orbs in turn.
 *   stage 2    below 70%: she calls her Praesul. Four amalgamations; each becomes its mage.
 *   stage 3    below 60%: Smoke Wall, Shadow Pool, Ice Prison in turn.
 *   stage 4    below 20%: her last stand. She cannot be hurt until the four crystals are broken, in the order her
 *              mages died, and heals from her magic until the blood crystal is gone.
 * Abilities.Aod3.js holds the abilities; this file holds her turn, the stages, the hooks and the end.
 */
const Common = require("./Common.Aod3");
const Arena = require("./Arena.Aod3");
const Abilities = () => require("./Abilities.Aod3");

class Fight {
  constructor(area) {
    this.area = area;
    this.tick = 0;
    this.events = [];
    this.stage = "starting";       // starting -> fighting -> dying -> ended
    this.phase = 1;                // RS3's "stage" 1 to 4
    this.boss = null;
    this.stopped = false;
    this.busy = false;             // she is in the middle of an ability: no attacks, no walking
    this.nextAttackTick = Infinity;
    this.nextAbilityTick = Infinity;
    this.abilityTurn = 0;
    this.target = null;
    this.enrage = 0;               // percent added to her hits, everyone
    this.personal = new Map();     // player -> { stacks, until }: three more percent for each melee hit on the same player
    this.effects = [];             // things that go on by themselves: { process(fight) -> false when over, clear() }
    this.minions = new Set();      // every NPC the fight spawned (not the pillars: they are the arena's)
    this.amalgamations = {};       // element -> npc
    this.praesul = {};             // element -> npc
    this.mageOrder = [];           // the elements, in the order their mages died
    this.crystalsDown = new Set();
    this.shielded = false;
    this.healing = false;
    this.hudShown = new Set();
    this.lastHud = null;
  }

  /** Runs `action` `ticks` ticks into the fight (at least one). */
  at(ticks, action) {
    this.events.push({ tick: this.tick + Math.max(1, ticks), action });
  }

  players() {
    return this.area.getPlayers().filter((player) => player?.isRegistered?.());
  }

  alive() {
    return this.players().filter((player) => player.getHitpoints() > 0);
  }

  live() {
    return !this.stopped && this.stage === "fighting" && !!this.boss?.isRegistered?.() && this.boss.getHitpoints() > 0;
  }

  say(text) {
    Common.Nex().say(this.boss, this.players(), text);
  }

  tell(text) {
    for (const player of this.players()) player.sendMessage(text);
  }

  /** Her middle tile. */
  centre() {
    return this.boss.getLocation().transform(Common.SIZE >> 1, Common.SIZE >> 1);
  }

  /** Chebyshev distance from a tile to her 3x3 body. */
  distanceTo(location) {
    return Common.Nex().distanceToBody(location, this.boss.getLocation(), Common.SIZE);
  }

  localOf(mobile) {
    return this.area.localOf(mobile.getLocation());
  }

  process() {
    if (this.stopped) return;
    this.tick++;
    const due = this.events.filter((event) => event.tick <= this.tick);
    this.events = this.events.filter((event) => event.tick > this.tick);
    for (const event of due) {
      try { event.action(); } catch (e) { console.error("[aod3] fight event", e); }
      if (this.stopped) return;
    }
    if (this.boss) for (const player of this.players()) if (!this.hudShown.has(player)) this.showHud(player);
    if (this.stage === "fighting") {
      // an effect may start another one (an amalgamation becoming its mage): those go on a fresh list, so none is lost
      const running = this.effects;
      this.effects = [];
      const kept = running.filter((effect) => {
        try { return effect.process(this) !== false; } catch (e) { console.error("[aod3] effect", e); try { effect.clear?.(this); } catch (_e) { /* gone */ } return false; }
      });
      this.effects = kept.concat(this.effects);
      if (this.stopped) return;
      try { this.act(); } catch (e) { console.error("[aod3] her turn", e); }
    }
    this.updateHud();
  }

  // ------------------------------------------------------------------ the start

  /** The Flowing energy was interrupted by `player`. */
  begin(player) {
    const { data, CORNERS, CENTRE, ELEMENT_OF } = Common;
    const Nex = Common.Nex();
    const name = player?.getUsername?.() ?? "Someone";
    this.tell(data.lines.interrupted.replace("%s", name));
    Arena.remove(this.area, this.area.energy);
    this.area.energy = null;
    this.enrage = -10 * Math.max(1, this.players().length);
    const middle = this.area.local(CENTRE);
    for (const corner of Object.keys(CORNERS)) {
      Nex.projectile(this.area.local(CORNERS[corner]), middle, { ...data.effects.projectiles[ELEMENT_OF[corner]], start: 0, end: 150, angle: 20, area: this.area });
    }
    this.at(5, () => Nex.tileGraphic(this.players(), middle, data.effects.explosion));
    this.at(6, () => {
      const boss = Arena.spawn(this.area, Common.BOSS, [CENTRE[0] - 1, CENTRE[1] - 1]);
      if (!boss) { this.tell("She did not arrive: NPC " + Common.BOSS + " is not in the game."); this.end(false); return; }
      boss.setAggressive?.(false);
      boss.setFlag?.("movement:walk-through-entities");
      boss.setFlag?.("combat:no-regen");
      boss.setMaxHitpoints?.(data.hitpoints);
      boss.setHitpoints(data.hitpoints);
      boss.__aod3 = { kind: "boss", fight: this };
      this.boss = boss;
      boss.faceTile?.(this.area.local(Common.PLAYER_START));
      boss.performAnimation(Nex.animation(Common.ANIM.arrive));
    });
    this.at(8, () => {
      if (!this.boss?.isRegistered?.()) return;
      this.say(data.lines.arrive);
      this.stage = "fighting";
      this.nextAttackTick = this.tick + data.attackEvery;
      this.nextAbilityTick = this.tick + Common.randomInt(...data.abilityFirst);
    });
  }

  // ------------------------------------------------------------------ her turn

  act() {
    const { data } = Common;
    const boss = this.boss;
    if (!boss?.isRegistered?.() || boss.getHitpoints() <= 0) return;
    const alive = this.alive();
    if (alive.length === 0) { this.target = null; return; }
    for (const [player, own] of this.personal) if (this.tick >= own.until || !alive.includes(player)) this.personal.delete(player);
    if (this.busy) return;
    if (this.checkPhase()) return;
    if (!this.target || !alive.includes(this.target)) this.retarget(alive);
    if (this.tick >= this.nextAbilityTick) {
      this.nextAbilityTick = this.tick + Common.randomInt(...data.abilityEvery);
      Abilities().next(this);
      if (this.busy) return;
    }
    this.move();
    if (this.tick < this.nextAttackTick) return;
    this.attack(alive);
    this.nextAttackTick = this.tick + data.attackEvery;
  }

  /** Whoever is nearest (RS3 keeps the player she is fighting; alone that is the same thing). */
  retarget(alive = this.alive()) {
    let best = null, bestDistance = Infinity;
    for (const player of alive) {
      const d = this.distanceTo(player.getLocation());
      if (d < bestDistance) { best = player; bestDistance = d; }
    }
    this.target = best;
    if (best) this.boss.setMobileInteraction(best);
  }

  /** She walks at her target until she is beside them; in her last stand she stays where she is. */
  move() {
    const target = this.target;
    if (!target || this.phase >= 4) return;
    const d = this.distanceTo(target.getLocation());
    if (d === 1) return;
    const centre = this.centre(), at = target.getLocation(), mq = this.boss.getMovementQueue();
    let dx = Math.sign(at.getX() - centre.getX()), dy = Math.sign(at.getY() - centre.getY());
    if (d === 0) { dx = -dx || 1; dy = -dy; }      // under her: she steps off them
    const [x, y] = this.area.localOf(this.boss.getLocation());
    if (!Common.insideWalk([x + dx, y + dy]) || !Common.insideWalk([x + dx + Common.SIZE - 1, y + dy + Common.SIZE - 1])) return;
    mq.reset();
    mq.walkStep(dx, dy);
  }

  /** What her hits on `player` are multiplied by: her rage, and three percent for each melee she landed on them lately. */
  multiplier(player) {
    const own = this.personal.get(player);
    return Math.max(0.5, 1 + (this.enrage + (own ? own.stacks : 0)) / 100);
  }

  attack(alive) {
    const target = this.target;
    if (!target) return;
    const beside = this.distanceTo(target.getLocation()) <= 1;
    if (this.phase < 4 && beside && Math.random() < 2 / 3) this.melee(target, alive);
    else this.magic(alive);
  }

  /** Melee: her target, and anyone within two tiles of the point between them. */
  melee(target, alive) {
    const { data, ANIM } = Common;
    const Nex = Common.Nex();
    const boss = this.boss;
    boss.setMobileInteraction(target);
    boss.performAnimation(Nex.animation(ANIM.melee));
    const halved = (style) => (style === "melee" ? data.prayerFactor : 1);
    Nex.strike(boss, target, "melee", data.maxHit * this.multiplier(target), 1, { prayed: halved, landed: (damage) => {
      if (damage <= 0) return;
      const own = this.personal.get(target) ?? { stacks: 0, until: 0 };
      own.stacks += 3; own.until = this.tick + 17;          // ten seconds after the last one
      this.personal.set(target, own);
      target.sendMessage(data.lines.hiss);
    } });
    const c = this.centre(), t = target.getLocation();
    const mid = [Math.round((c.getX() + t.getX()) / 2), Math.round((c.getY() + t.getY()) / 2)];
    for (const other of alive) {
      if (other === target) continue;
      const at = other.getLocation();
      if (Common.distance([at.getX(), at.getY()], mid) <= 2) Nex.strike(boss, other, "melee", data.splashHit * this.multiplier(other), 1, { prayed: halved });
    }
  }

  /** Magic: a bolt at every player. While she heals (her last stand, until the blood crystal breaks) each one feeds her. */
  magic(alive) {
    const { data, ANIM } = Common;
    const Nex = Common.Nex();
    const boss = this.boss;
    boss.performAnimation(Nex.animation(ANIM.magic));
    const halved = (style) => (style === "magic" ? data.prayerFactor : 1);
    for (const player of alive) {
      const cycles = Nex.projectile(boss, player, { ...data.effects.projectiles.magic, start: 46, angle: 5, progress: 84 });
      Nex.strike(boss, player, "magic", data.maxHit * this.multiplier(player), Nex.landsIn(cycles), { prayed: halved, landed: (damage) => {
        if (data.effects.impacts.magic > 0) player.performGraphic(Nex.graphic(data.effects.impacts.magic, { height: 124 }));
        if (damage > 0 && this.healing && this.live()) Nex.healNpc(boss, damage, data.hitpoints);
      } });
    }
  }

  /** She stops for an ability; release() gives her back her turn. */
  hold() {
    this.busy = true;
    this.boss.getMovementQueue().reset();
    this.boss.setMobileInteraction(null);
  }

  release(inTicks = 1) {
    this.busy = false;
    this.nextAttackTick = Math.max(this.nextAttackTick, this.tick + inTicks);
    if (this.live()) this.retarget();
  }

  // ------------------------------------------------------------------ the stages

  /** The next stage once her life is under its share (one at a time, in order). Returns true if one began. */
  checkPhase() {
    const { phases, hitpoints } = Common.data;
    const share = this.boss.getHitpoints() / hitpoints;
    if (this.phase === 1 && share < phases.praesul) { this.phase = 2; Abilities().praesulSummon(this); return true; }
    if (this.phase === 2 && share < phases.escalation) { this.phase = 3; this.abilityTurn = 0; Abilities().escalation(this); return true; }
    if (this.phase === 3 && share < phases.lastStand) { this.phase = 4; this.abilityTurn = 0; Abilities().lastStand(this); return true; }
    return false;
  }

  /** The crystal that can be broken now: the first one, in the order the mages died, that still stands. */
  nextCrystal() {
    for (const element of this.mageOrder) if (!this.crystalsDown.has(element)) return element;
    return null;
  }

  // ------------------------------------------------------------------ HUD

  hudValues() {
    return { npcId: Common.BOSS, current: Math.max(0, this.boss?.getHitpoints?.() ?? 0), maximum: Common.data.hitpoints };
  }

  showHud(player) {
    if (!this.boss || this.stage === "ended") return;
    this.hudShown.add(player);
    Common.api.emitCustomEvent("boss-hud:show", { player, ...this.hudValues() });
  }

  updateHud() {
    if (!this.boss) return;
    const values = this.hudValues();
    if (this.lastHud && this.lastHud.current === values.current) return;
    this.lastHud = values;
    for (const player of this.hudShown) Common.api.emitCustomEvent("boss-hud:update", { player, ...values, force: false });
  }

  playerLeft(player) {
    if (this.hudShown.delete(player)) Common.api.emitCustomEvent("boss-hud:hide", { player });
    this.personal.delete(player);
    if (this.target === player) this.target = null;
  }

  // ------------------------------------------------------------------ the end

  /** Everything the abilities left in the arena, gone: orbs, pools, traps, stalagmites, the dome, her helpers. */
  clearField() {
    for (const effect of this.effects) { try { effect.clear?.(this); } catch (e) { console.error("[aod3] clear", e); } }
    this.effects = [];
    for (const npc of [...this.minions]) if (npc?.isRegistered?.()) Common.api.removeNpc(npc);
    this.minions.clear();
    this.amalgamations = {};
    this.praesul = {};
    for (const object of [...this.area.placed]) if (object !== this.area.energy && object !== this.area.shard) Arena.remove(this.area, object);
  }

  /** Her life reached nothing: nothing more happens to anyone while she falls. */
  dying() {
    if (this.stage !== "fighting") return;
    this.stage = "dying";
    this.busy = true;
    this.events = [];
    this.clearField();
    try { Common.Nex().tileGraphic(this.players(), this.centre(), Common.data.effects.explosion); } catch (e) { console.error("[aod3] death graphic", e); }
    this.at(18, () => this.defeated());       // in case the game does not report her death (her fall is 15 ticks)
  }

  /** She is gone: the two lines, and the Teleport shard north of the middle. */
  defeated() {
    if (this.stage === "ended") return;
    const { lines } = Common.data;
    this.tell(lines.defeated);
    this.tell(lines.expired);
    if (!this.area.shard) this.area.shard = Arena.place(this.area, "shard", Common.SHARD_AT);
    this.end(true);
  }

  /** She died (`killed`) or the fight was ended (::aod3end, the arena closing). */
  end(killed) {
    if (this.stage === "ended") return;
    this.stage = "ended";
    for (const player of [...this.hudShown]) this.playerLeft(player);
    try { this.clearField(); } catch (e) { console.error("[aod3] clear field", e); }
    if (this.boss?.isRegistered?.() && (!killed || this.boss.getHitpoints() > 0)) Common.api.removeNpc(this.boss);
    // the pillars stand again for the next one
    try { Arena.spawnPillars(this.area); } catch (e) { console.error("[aod3] pillars", e); }
    if (this.area.fight === this) this.area.fight = null;
    this.stopped = true;
    this.events = [];
  }
}

/** Starts a fight in `area`, driven by a tick task of its own. */
function start(area, player) {
  if (area.fight && area.fight.stage !== "ended") return area.fight;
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
  try { fight.begin(player); } catch (e) { console.error("[aod3] start", e); fight.end(false); }
  return fight;
}

// ------------------------------------------------------------------ hooks

const zero = (hit) => { for (const part of hit.getHits()) part.setDamage(0); hit.updateTotalDamage(); };
const tellAttacker = (hit, text) => { const attacker = hit.getAttacker?.(); if (attacker?.isPlayer?.()) attacker.getAsPlayer().sendMessage(text); };

/** What may be hurt, and when. Only NPCs this fight (or its arena) made carry __aod3. */
function modifyHit({ npc, hit }) {
  const own = npc?.__aod3;
  if (!own) return;
  const { lines } = Common.data;
  if (own.kind === "boss") {
    const fight = own.fight;
    if (!fight || fight.stopped || fight.stage !== "fighting") { zero(hit); return; }
    if (fight.shielded) { zero(hit); tellAttacker(hit, lines.shielded); }
    return;
  }
  if (own.kind === "crystal") {
    const fight = own.area?.fight;
    if (fight && !fight.stopped && fight.stage === "fighting" && fight.phase >= 4 && !fight.crystalsDown.has(own.element) && fight.nextCrystal() === own.element) return;
    zero(hit);
    tellAttacker(hit, lines.crystalImmune);
  }
}

function beforeDeath(event) {
  const npc = event.npc;
  const own = npc?.__aod3;
  if (!own) return;
  if (own.kind === "boss") {
    const fight = own.fight;
    if (fight && !fight.stopped && fight.stage === "fighting") fight.dying();
    return;
  }
  if (own.kind === "crystal") {
    // its pillar goes with it; the fight stands the dead pillar in its place
    const fight = own.area?.fight;
    if (fight && !fight.stopped && fight.stage === "fighting" && !fight.crystalsDown.has(own.element)) Abilities().crystalBroken(fight, own.element, npc);
    return;
  }
  if (own.kind === "amalgamation") {
    const fight = own.fight;
    if (fight && !fight.stopped && fight.stage === "fighting") Abilities().amalgamationKilled(fight, own.element);
  }
}

function npcDied({ npc }) {
  const own = npc?.__aod3;
  if (!own) return;
  const fight = own.fight;
  if (!fight) return;
  fight.minions.delete(npc);
  if (own.kind === "boss") { fight.defeated(); return; }
  if (own.kind === "praesul" && !fight.stopped) Abilities().praesulDied(fight, own.element);
}

/** Her attacks are the fight's, never the engine's. */
function scriptedClass() {
  const { CombatMethod, CombatType } = Common.core;
  return class Aod3ScriptedCombat extends CombatMethod {
    start() {}
    hits() { return []; }
    attackSpeed() { return 100; }
    attackDistance() { return 64; }
    canAttack() { return false; }
    type() { return CombatType.MAGIC; }
  };
}

function attach(api) {
  api.registerNpcCombatMethodProvider(Common.BOSS, scriptedClass());
  api.onNpcHitModify(modifyHit);
  api.onNpcBeforeDeath(beforeDeath);
  api.onNpcDeath(npcDied);
  api.onPlayerBeforeDeath(Arena.beforePlayerDeath);
}

module.exports = { Fight, start, attach };
