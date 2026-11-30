/**
 * TzKal-Zuk Unchained - the fight (docs/zuk-unchained.md). One ZukFight per arena, ticked once a
 * game tick from its own task. Every number is in data/zuk.json.
 *
 *   intro      the cutscene (Cutscene.Zuk): everyone locked, Zuk breaks out of his prison.
 *   fighting   four phases by Zuk's hitpoints (phases[].from, a fraction of his maximum):
 *     1 The Prison Breaks       his blast (behind the glyph or take it) and magma bombs.
 *     2 Fire of the Ancestors   a JalTok-Jad (two for 4+ fighters) and flame walls on one half.
 *     3 The Healers Rise        four Jal-MejJak heal him until hit; he attacks faster, at two targets.
 *     4 Unchained               the glyph shatters: his blast hits everyone (lower), more bombs.
 *     A Jal-Xil and Jal-Zek pair comes on a timer all fight, for the glyph first.
 *   over       he's dead: loot for every real player still in the arena, then everyone out.
 *
 * Zuk, the glyph and the healers are driven from here, never by the combat engine (as Zuk.Inferno).
 */
const Common = require("./Common.Zuk");
const Cutscene = require("./Cutscene.Zuk");
const Bots = require("./Bots.Zuk");
const Loot = require("./Loot.Zuk");

// The map around his prison, as Zuk.Inferno has it.
const GLYPH_OBJECT = 30338;
const GLYPH_OBJECT_ROTATION = 3;
const FALLING_ROCKS = [{ id: 30343, x: 2273, y: 5364 }, { id: 30344, x: 2268, y: 5364 }];
const WALL_PATCHES = [
  { id: 30339, x: 2275, y: 5364, rotation: 3 }, { id: 30340, x: 2267, y: 5364, rotation: 1 },
  { id: 30341, x: 2275, y: 5366, rotation: 3 }, { id: 30342, x: 2267, y: 5366, rotation: 1 },
];
// His health overlay (Zuk.Inferno): interface 596 reads these varbits. Sent on a 1200 scale, his
// own maximum: a team's Zuk has more hitpoints than the varbit was made for.
const HUD = 596;
const OVERLAY_HUD_UID = (161 << 16) | 8;
const VARBIT_HUD_HITPOINTS = 5653;
const VARBIT_HUD_MAX = 5654;
const HUD_SCALE = 1200;
/**
 * How far npcs are seen in the arena. The default 15 tiles left Zuk unseen from the south of the room,
 * where the intro puts everyone (about 21 tiles from his prison): the client was never told he was
 * there, so neither he nor the camera's focus on him showed (kofi, 2026-11-12). Doom of Mokhaiotl
 * widens it the same way.
 */
const NPC_VIEW_DISTANCE = 32;

const fights = new Set();

class ZukFight {
  constructor(area, owner, { sceneOnly = false, botCount = 3 } = {}) {
    this.area = area;
    this.owner = owner;
    this.sceneOnly = sceneOnly;
    this.botCount = botCount;
    this.members = new Set([owner]);
    this.bots = [];
    this.stage = "intro";
    this.stopped = false;
    this.closing = false;
    this.phase = 0;
    this.zuk = null;
    this.aod = null;
    this.glyph = null;
    this.rocks = [];
    this.healers = [];
    this.jads = [];
    this.set = [];
    this.hazards = [];
    this.hud = new Map();
    this.lastHitBy = new Map();
    this.scene = null;
    area.fight = this;
  }

  // ---------------------------------------------------------------- who's here

  /** Everyone in the fight still logged in (bots too). */
  everyone() { return [...this.members].filter((p) => p?.isRegistered?.()); }

  /** The real players, who see the camera and the HUD. */
  viewers() { return this.everyone().filter((p) => !p.isPlayerBot?.() && p.getSession?.()); }

  /** Everyone still standing, for his attacks. */
  fighters() { return this.everyone().filter((p) => p.getHitpoints() > 0 && p.getArea?.() === this.area); }

  // ---------------------------------------------------------------- set-up

  open() {
    const { arena } = Common.data;
    fights.add(this);
    this.area.enter(this.owner);
    this.owner.setNpcViewDistance?.(NPC_VIEW_DISTANCE);
    this.owner.moveTo(Common.tile(arena.starts[0]));
    this.owner.getCombat().reset();
    this.placeMap();
    this.spawnGlyph();
    this.bots = Bots.spawn(this, this.botCount);
    for (const bot of this.bots) this.members.add(bot.player);
    Common.everyTick(() => this.process());
    // A tick for the bots to arrive, then the intro.
    Common.later(2, () => {
      if (this.stopped) return;
      this.scene = Cutscene.play(this, Common.data.cutscene.events, () => this.afterIntro(), { lock: true });
    });
  }

  placeMap() {
    const { GameObject, ObjectManager } = Common.core;
    const { glyph } = Common.data.arena;
    ObjectManager.deregister(new GameObject(GLYPH_OBJECT, Common.tile(glyph.spawn), 10, GLYPH_OBJECT_ROTATION, this.area), true);
    this.rocks = FALLING_ROCKS.map(({ id, x, y }) => {
      const rock = new GameObject(id, Common.tile([x, y]), 10, 3, this.area);
      ObjectManager.register(rock, true);
      return rock;
    });
    for (const { id, x, y, rotation } of WALL_PATCHES) {
      ObjectManager.register(new GameObject(id, Common.tile([x, y]), 10, rotation, this.area), true);
    }
  }

  spawn(id, at, { target = null } = {}) {
    const npc = Common.api.spawnNpc({ id, x: at[0], y: at[1], z: 0, owner: this.owner, wanderRadius: 0 });
    if (!npc) return null;
    npc.__skipDefaultRespawn = true;
    npc.__zukFight = this;
    this.area.add(npc);
    if (target) npc.getCombat().attack(target);
    return npc;
  }

  spawnGlyph() {
    const Npcs = Common.core.NpcIdentifiers;
    const { glyph: spec } = Common.data;
    const glyph = this.spawn(Npcs.COL_00FFFF_ANCESTRAL_GLYPH_COL, Common.data.arena.glyph.spawn);
    if (!glyph) return;
    const extra = Math.max(0, this.botCount);
    glyph.setMaxHitpoints?.(spec.hitpoints + spec.perExtraFighter * extra);
    glyph.setHitpoints(spec.hitpoints + spec.perExtraFighter * extra);
    glyph.setScriptedMovement(true);
    glyph.setFlag("movement:ignore-clipping");
    glyph.setFlag("combat:no-retaliate");
    this.glyph = glyph;
    this.glyphWait = 0;
    this.glyphRested = false;
  }

  /** Zuk himself, at the cutscene's zukSpawn, as he answers her (or when the fight starts, if it was skipped first). */
  spawnZuk() {
    if (this.zuk) return this.zuk;
    const zuk = this.spawn(Common.core.NpcIdentifiers.TZKAL_ZUK, Common.data.arena.zuk);
    if (!zuk) {
      console.warn("[zuk] TzKal-Zuk did not spawn at", Common.data.arena.zuk);
      this.owner.sendMessage("<col=ef1020>[zuk] TzKal-Zuk failed to spawn - tell Claude.</col>");
      return null;
    }
    console.info(`[zuk] TzKal-Zuk spawned (npc index ${zuk.getIndex()}) at ${Common.data.arena.zuk}`);
    const { base, perExtraFighter } = Common.data.hitpoints;
    this.maxHp = base + perExtraFighter * Math.max(0, this.members.size - 1);
    zuk.setMaxHitpoints?.(this.maxHp);
    zuk.setHitpoints(this.maxHp);
    zuk.setFlag("combat:no-retaliate");
    zuk.setFlag?.("combat:no-regen");
    this.zuk = zuk;
    return zuk;
  }

  glyphTo([x, y]) {
    if (!Common.alive(this.glyph)) return;
    const movement = this.glyph.getMovementQueue();
    movement.reset();
    movement.addSteps(Common.tile([x, y]));
  }

  botsSay(lines) { Bots.say(this, lines, 0.7); }

  /** The Angel of Death, for the story scenes: she never fights here and can't be attacked. */
  spawnAod(at, anim) {
    if (this.aod?.isRegistered?.()) Common.api.removeNpc(this.aod);
    const aod = this.spawn(Common.data.aod.id, at);
    if (!aod) {
      console.warn("[zuk] the Angel of Death didn't spawn (NexAod.plugin.js installs her npc)");
      this.owner.sendMessage("<col=ef1020>[zuk] The Angel of Death failed to spawn - tell Claude.</col>");
      return null;
    }
    aod.setFlag("combat:no-retaliate");
    aod.getMovementQueue().setBlockMovement(true).reset();
    if (anim) aod.performAnimation(new Common.core.Animation(anim));
    this.aod = aod;
    return aod;
  }

  /** She rises out of sight (`anim`) and is gone `after` ticks later. */
  leaveAod(anim, after) {
    const aod = this.aod;
    if (!aod) return;
    if (anim) aod.performAnimation(new Common.core.Animation(anim));
    this.aod = null;
    Common.later(after, () => { if (aod.isRegistered?.()) Common.api.removeNpc(aod); });
  }

  /**
   * Everyone held in an Ice Prison for the intro (kofi): Nex's stalagmites (aod.prison.object, as
   * Specials.Nex places them) on the walkable tiles round each one, until release().
   */
  imprison() {
    const { GameObject, ObjectManager, RegionManager, Graphic } = Common.core;
    const spec = Common.data.aod.prison;
    this.release();
    for (const player of this.everyone()) {
      if (player.getArea?.() !== this.area) continue;
      const at = player.getLocation();
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dy === 0) continue;
        const tile = at.transform(dx, dy);
        if (RegionManager.blocked(tile, this.area)) continue;
        const loc = new GameObject(spec.object, tile, 10, 0, this.area);
        ObjectManager.register(loc, true);
        this.prisonLocs.push(loc);
      }
      if (spec.gfx) player.performGraphic(new Graphic(spec.gfx));
    }
  }

  release() {
    for (const loc of this.prisonLocs ?? []) Common.core.ObjectManager.deregister(loc, true);
    this.prisonLocs = [];
  }

  /** Everyone to a set of tiles in arena: "intro" (watching from the south) or "starts" (the fight's). */
  place(set) {
    const tiles = Common.data.arena[set === "intro" ? "introStarts" : "starts"] ?? Common.data.arena.starts;
    const people = [this.owner, ...this.bots.map((b) => b.player)];
    people.forEach((player, i) => {
      if (!player?.isRegistered?.() || player.getArea?.() !== this.area) return;
      player.getMovementQueue().reset();
      player.moveTo(Common.tile(tiles[i % tiles.length]));
    });
  }

  /** ::zukskip */
  skipIntro() { this.scene?.skip?.(); }

  afterIntro() {
    if (this.stopped) return;
    this.release();
    this.spawnZuk();
    if (this.sceneOnly) {
      this.stage = "idle";
      for (const player of this.viewers()) player.sendMessage("Cutscene over. ::zukscene to watch it again, ::zukend to leave.");
      return;
    }
    this.begin();
  }

  begin() {
    const now = Common.cycle();
    const { timing } = Common.data;
    this.stage = "fighting";
    this.nextAttackAt = now + timing.firstAttackTicks;
    this.nextBombAt = -1;
    this.nextWallAt = -1;
    this.summonAt = now + timing.summonFirstTicks;
    for (const player of this.viewers()) this.openHud(player);
    this.enterPhase(1);
  }

  // ---------------------------------------------------------------- the tick

  process() {
    if (this.stopped) return true;
    for (const npc of [this.zuk, this.glyph, ...this.healers]) npc?.getCombat().getLastAttack().reset();
    Bots.process(this);
    this.hazards = this.hazards.filter((h) => h.landAt >= Common.cycle());
    if (this.stage !== "fighting") return false;
    if (!this.zuk || this.zuk.getHitpoints() <= 0) { this.win(); return false; }
    if (!this.fighters().some((p) => !p.isPlayerBot?.())) { this.close(false); return true; }
    this.checkPhase();
    for (const player of this.viewers()) this.updateHud(player);
    this.sweepGlyph();
    this.summons();
    this.tendHealers();
    const now = Common.cycle();
    const phase = this.phaseData();
    if (now >= this.nextAttackAt) {
      this.nextAttackAt = now + phase.attackTicks;
      this.strike(phase);
    }
    if (phase.bombEvery > 0 && now >= this.nextBombAt) {
      this.nextBombAt = now + phase.bombEvery;
      this.bombs(phase);
    }
    if (phase.flameWallEvery > 0 && now >= this.nextWallAt) {
      this.nextWallAt = now + phase.flameWallEvery;
      this.flameWall();
    }
    return false;
  }

  phaseData() { return Common.data.phases.find((p) => p.n === this.phase) ?? Common.data.phases[0]; }

  checkPhase() {
    const fraction = this.zuk.getHitpoints() / this.maxHp;
    for (const phase of Common.data.phases) {
      if (phase.n > this.phase && fraction <= phase.from) this.enterPhase(phase.n);
    }
  }

  enterPhase(n, { skipped = false } = {}) {
    if (n <= this.phase) return;
    this.phase = n;
    const phase = this.phaseData();
    const now = Common.cycle();
    for (const player of this.viewers()) player.sendMessage(`<col=ef1020>Phase ${n}: ${phase.name}</col>`);
    if (phase.say) this.zuk?.forceChat(phase.say);
    if (phase.bombEvery > 0 && this.nextBombAt === -1) this.nextBombAt = now + Math.ceil(phase.bombEvery / 2);
    if (phase.flameWallEvery > 0 && this.nextWallAt === -1) this.nextWallAt = now + 6;
    if (phase.jads) this.summonJads(phase.jads);
    if (phase.healers) this.summonHealers(phase.healers);
    if (phase.shatterGlyph) this.shatterGlyph();
    if (phase.cut && !skipped && Common.data.cuts?.[phase.cut]) Cutscene.play(this, Common.data.cuts[phase.cut], null);
    Bots.phaseTalk(this, n);
  }

  /** ::zukphase <n>: his hitpoints to the start of phase n; the phases between run, without their cuts. */
  skipToPhase(n) {
    const phase = Common.data.phases.find((p) => p.n === n);
    if (!phase || !this.zuk || this.stage !== "fighting") return false;
    this.zuk.setHitpoints(Math.min(this.zuk.getHitpoints(), Math.floor(this.maxHp * phase.from)));
    for (let p = this.phase + 1; p < n; p++) this.enterPhase(p, { skipped: true });
    return true;
  }

  // ---------------------------------------------------------------- the glyph

  sweepGlyph() {
    const { glyph } = this;
    if (!Common.alive(glyph) || glyph.getMovementQueue().size() > 0) return;
    if (this.glyphWait > 0) { this.glyphWait--; return; }
    const { west, east } = Common.data.arena.glyph;
    const at = glyph.getLocation();
    const end = [west, east].find(([x, y]) => at.getX() === x && at.getY() === y);
    if (end && !this.glyphRested) {
      this.glyphRested = true;
      this.glyphWait = this.phase >= 2 ? Common.data.glyph.fastPauseTicks : Common.data.glyph.pauseTicks;
      return;
    }
    this.glyphRested = false;
    this.glyphTo(end === west ? east : end === east ? west : Math.random() < 0.5 ? west : east);
  }

  /** The x of the glyph's middle, or null once it's gone. */
  glyphMiddle() {
    if (!Common.alive(this.glyph)) return null;
    return this.glyph.getLocation().getX() + Math.floor(Common.data.arena.glyph.size / 2);
  }

  shielded(player) {
    const middle = this.glyphMiddle();
    if (middle == null) return false;
    const { shieldRows, shieldReach } = Common.data.arena;
    const at = player.getLocation();
    return at.getY() >= shieldRows.minY && at.getY() <= shieldRows.maxY && Math.abs(at.getX() - middle) <= shieldReach;
  }

  shatterGlyph() {
    const glyph = this.glyph;
    if (!Common.alive(glyph)) return;
    for (const player of this.viewers()) player.sendMessage("<col=ef1020>The Ancestral Glyph shatters!</col>");
    glyph.getMovementQueue().reset();
    this.glyph = null;
    Common.api.removeNpc(glyph);
  }

  // ---------------------------------------------------------------- his attacks

  strike(phase) {
    const { Animation, Projectile } = Common.core;
    const spec = Common.data.attacks.blast;
    const zuk = this.zuk;
    const fighters = this.fighters();
    if (fighters.length === 0) return;
    zuk.performAnimation(new Animation(spec.anim));
    if (phase.blastAll) {
      for (const target of fighters) this.blastAt(target, phase.blastMax ?? spec.max, "fire of the ancestors");
      return;
    }
    const count = Math.min(fighters.length, (phase.blastTargets ?? 1) + Math.floor((fighters.length - 1) / 3));
    for (const target of shuffled(fighters).slice(0, count)) {
      const damage = Common.randomInt(0, spec.max);
      if (this.shielded(target) && Common.alive(this.glyph)) {
        const glyph = this.glyph;
        Projectile.createProjectile(zuk, glyph, spec.projectile, 40, Projectile.arrivalCycles(zuk, glyph), 43, 31).sendProjectile();
        Common.later(Projectile.arrivalTicks(zuk, glyph), () => {
          if (!Common.alive(glyph)) return;
          glyph.performAnimation(new Animation(spec.glyphBlockAnim));
          glyph.setHitpoints(Math.max(0, glyph.getHitpoints() - damage));
          if (glyph.getHitpoints() <= 0) this.shatterGlyph();
        });
      } else {
        this.blastAt(target, spec.max, "zuk's blast", damage);
      }
    }
  }

  blastAt(target, max, cause, damage = Common.randomInt(0, max)) {
    const { Projectile } = Common.core;
    const spec = Common.data.attacks.blast;
    Projectile.createProjectile(this.zuk, target, spec.projectile, 40, Projectile.arrivalCycles(this.zuk, target), 43, 31).sendProjectile();
    Common.later(Projectile.arrivalTicks(this.zuk, target), () => this.hit(target, damage, cause));
  }

  hit(target, damage, cause) {
    if (this.stopped || !Common.alive(target) || target.getArea?.() !== this.area) return;
    const { HitDamage, HitMask } = Common.core;
    this.lastHitBy.set(target, { cause, at: Common.cycle() });
    if (this.stage === "fighting" && damage >= target.getHitpoints() && this.lastStanding(target)) {
      damage = Math.max(0, target.getHitpoints() - 1);
      this.lose(target);
    }
    target.getCombat().getHitQueue().addPendingDamage([new HitDamage(damage, damage > 0 ? HitMask.RED : HitMask.BLUE)]);
  }

  /** Magma bombs: a fireball lobbed at where each target stands; it bursts round the tile. */
  bombs(phase) {
    const { Projectile } = Common.core;
    const spec = Common.data.attacks.bomb;
    const targets = shuffled(this.fighters()).slice(0, phase.bombTargets ?? 1);
    for (const target of targets) {
      const spot = target.getLocation().clone();
      new Projectile(Projectile.centreOf(this.zuk), spot, null, spec.projectile, 60, Projectile.arrivalCycles(this.zuk, spot) + 30, 0, 0, this.area)
        .sendProjectile();
      const ticks = Projectile.arrivalTicks(this.zuk, spot) + 1;
      this.hazards.push({ kind: "bomb", tile: spot, radius: spec.radius, landAt: Common.cycle() + ticks });
      Common.later(ticks, () => {
        if (this.stopped) return;
        this.graphic(spec.impactGfx, spot);
        for (const player of this.fighters()) {
          const at = player.getLocation();
          if (Math.max(Math.abs(at.getX() - spot.getX()), Math.abs(at.getY() - spot.getY())) <= spec.radius) {
            this.hit(player, Common.randomInt(spec.min, spec.max), "magma bomb");
          }
        }
      });
    }
  }

  /** A flame wall: one half of the room lights up, then burns; the seam down the middle is safe. */
  flameWall() {
    const spec = Common.data.attacks.flameWall;
    const { room, seamX } = Common.data.arena;
    const side = Math.random() < 0.5 ? "west" : "east";
    const now = Common.cycle();
    const landAt = now + spec.warnTicks;
    this.hazards.push({ kind: "wall", side, landAt });
    // His blast waits for it: one thing to dodge at a time.
    this.nextAttackAt = Math.max(this.nextAttackAt, landAt + 2);
    for (const player of this.viewers()) player.sendMessage(`<col=ff7000>${spec.warn[side]}</col>`);
    this.zuk?.forceChat(side === "west" ? "Burn, west!" : "Burn, east!");
    const tiles = [];
    const [fromX, toX] = side === "west" ? [room.minX, seamX - 1] : [seamX + 1, room.maxX];
    for (let x = fromX; x <= toX; x += spec.gridStep) for (let y = room.minY; y <= room.maxY; y += spec.gridStep) tiles.push(Common.tile([x, y]));
    for (const spot of tiles) this.graphic(spec.warnGfx, spot);
    Common.later(spec.warnTicks, () => {
      if (this.stopped) return;
      for (const spot of tiles) this.graphic(spec.fireGfx, spot);
      for (const player of this.fighters()) {
        const at = player.getLocation();
        const inside = side === "west" ? at.getX() < seamX : at.getX() > seamX;
        if (inside && at.getY() >= room.minY && at.getY() <= room.maxY) this.hit(player, Common.randomInt(spec.min, spec.max), "flame wall");
      }
    });
  }

  graphic(id, spot) {
    const graphic = new Common.core.Graphic(id);
    for (const player of this.viewers()) player.getPacketSender().sendGraphic(graphic, spot);
  }

  // ---------------------------------------------------------------- his help

  randomFighter() { return Common.pick(this.fighters()) ?? this.owner; }

  summons() {
    const now = Common.cycle();
    if (now < this.summonAt) return;
    this.summonAt = now + Common.data.timing.summonEveryTicks;
    if (this.set.some(Common.alive)) return;
    const Npcs = Common.core.NpcIdentifiers;
    const { summons } = Common.data.attacks;
    this.set = [
      this.summonFighter(Npcs.JAL_XIL_2, summons.ranger),
      this.summonFighter(Npcs.JAL_ZEK_2, summons.mager),
    ].filter(Boolean);
  }

  /** For the glyph first (as in the Inferno), a fighter once it's gone or they're hit. */
  summonFighter(id, at) {
    const target = Common.alive(this.glyph) ? this.glyph : this.randomFighter();
    const npc = this.spawn(id, at, { target });
    npc?.getCombat().setAttackDelay(Common.data.attacks.summons.attackDelay);
    return npc;
  }

  summonJads(count) {
    const Npcs = Common.core.NpcIdentifiers;
    const spots = Common.data.attacks.summons.jads;
    const total = Math.min(spots.length, count + (this.members.size >= 4 ? 1 : 0));
    for (let i = 0; i < total; i++) {
      const jad = this.spawn(Npcs.JALTOK_JAD_2, spots[i], { target: this.randomFighter() });
      if (jad) this.jads.push(jad);
    }
  }

  summonHealers() {
    const spec = Common.data.attacks.healer;
    const now = Common.cycle();
    for (const at of spec.spots) {
      const healer = this.spawn(Common.core.NpcIdentifiers.JAL_MEJJAK, at);
      if (!healer) continue;
      healer.setFlag("combat:no-retaliate");
      healer.performAnimation(new Common.core.Animation(spec.spawnAnim));
      healer.__zukNextAct = now + 3;
      this.healers.push(healer);
    }
  }

  /** Jal-MejJak heal Zuk until hit, then rain fire round whoever hit them. */
  tendHealers() {
    const { Projectile, Animation } = Common.core;
    const spec = Common.data.attacks.healer;
    const now = Common.cycle();
    this.healers = this.healers.filter(Common.alive);
    for (const healer of this.healers) {
      if (now < healer.__zukNextAct) continue;
      healer.__zukNextAct = now + spec.actTicks;
      healer.performAnimation(new Animation(spec.actAnim));
      const angry = healer.__zukAngryAt;
      if (!angry || !Common.alive(angry) || angry.getArea?.() !== this.area) {
        const zuk = this.zuk;
        Projectile.createProjectile(healer, zuk, spec.projectile, 40, Projectile.arrivalCycles(healer, zuk), 43, 31).sendProjectile();
        Common.later(Projectile.arrivalTicks(healer, zuk), () => {
          if (Common.alive(healer) && zuk.getHitpoints() > 0) zuk.heal(Common.randomInt(spec.healMin, spec.healMax));
        });
        continue;
      }
      for (let i = 0; i < 3; i++) {
        const spot = angry.getLocation().transform(Common.randomInt(-2, 2), Common.randomInt(-2, 2));
        new Projectile(Projectile.centreOf(healer), spot, null, spec.projectile, 40, Projectile.arrivalCycles(healer, spot), 43, 0, this.area).sendProjectile();
        Common.later(Projectile.arrivalTicks(healer, spot), () => {
          for (const player of this.fighters()) if (player.getLocation().isWithinDistance(spot, 1)) this.hit(player, Common.randomInt(spec.blastMin, spec.blastMax), "healer fire");
        });
      }
    }
  }

  /** A hit on a healer turns it; a hit on a summon still on the glyph turns that too. */
  provoked(attacker, target) {
    if (this.healers.includes(target)) { target.__zukAngryAt = attacker; return; }
    if (target.getCombat().getTarget?.() === this.glyph) target.getCombat().attack(attacker);
  }

  // ---------------------------------------------------------------- HUD

  openHud(player) {
    const sender = player.getPacketSender();
    sender.sendVarbit(VARBIT_HUD_MAX, HUD_SCALE);
    sender.sendSubInterface(OVERLAY_HUD_UID, HUD, 1);
    this.hud.delete(player);
  }

  updateHud(player) {
    const value = Math.max(0, Math.round((this.zuk.getHitpoints() / this.maxHp) * HUD_SCALE));
    if (this.hud.get(player) === value) return;
    this.hud.set(player, value);
    player.getPacketSender().sendVarbit(VARBIT_HUD_HITPOINTS, value);
  }

  closeHud(player) {
    if (!player.getSession?.()) return;
    const sender = player.getPacketSender();
    sender.sendVarbit(6719, 0);
    sender.closeSubInterface?.(OVERLAY_HUD_UID);
    sender.sendCameraReset();
  }

  // ---------------------------------------------------------------- the end

  win() {
    if (this.stage === "over") return;
    this.stage = "over";
    this.winners = this.viewers().filter((p) => p.getHitpoints() > 0);
    for (const player of this.viewers()) player.sendMessage("<col=ef1020>TzKal-Zuk has been defeated!</col>");
    Bots.say(this, Common.data.botTalk.won, 0.8);
    this.clearHelp();
    // Her return (cuts.outroWin), then the loot.
    Common.later(3, () => {
      if (this.stopped) return;
      const outro = Common.data.cuts?.outroWin;
      if (!outro) { this.close(true); return; }
      Cutscene.play(this, outro, () => this.close(true), { lock: true });
    });
  }

  /**
   * The last real fighter would fall: they're left on 1 hitpoint instead, and see her keep her
   * promise (cuts.outroLoss) before they're put out.
   */
  lose(player) {
    if (this.stage !== "fighting") return;
    this.stage = "over";
    for (const viewer of this.viewers()) viewer.sendMessage("<col=ef1020>You have been defeated...</col>");
    this.clearHelp();
    player.getCombat().reset();
    const outro = Common.data.cuts?.outroLoss;
    if (!outro) { this.close(false); return; }
    Cutscene.play(this, outro, () => this.close(false), { lock: true });
  }

  /** True if `player` is the only real player still standing. */
  lastStanding(player) {
    if (player.isPlayerBot?.()) return false;
    const real = this.fighters().filter((p) => !p.isPlayerBot?.());
    return real.length === 1 && real[0] === player;
  }

  clearHelp() {
    for (const npc of [...this.healers, ...this.jads, ...this.set]) if (npc?.isRegistered?.()) Common.api.removeNpc(npc);
    this.healers = [];
    this.jads = [];
    this.set = [];
  }

  /** Someone left the arena (teleported, logged out, walked out or was moved out by the end). */
  left(player, logout) {
    if (!this.members.has(player)) return;
    this.members.delete(player);
    if (player.isPlayerBot?.()) return;
    player.setNpcViewDistance?.(null);
    if (!logout) this.closeHud(player);
    if (!this.closing && !this.everyone().some((p) => !p.isPlayerBot?.())) this.close(false);
  }

  died(player) {
    const cause = this.lastHitBy.get(player)?.cause ?? "zuk";
    if (player.isPlayerBot?.()) {
      Bots.died(this, player, cause);
      return;
    }
    player.sendMessage(`You were burnt down by ${cause}. Your items are safe.`);
    this.lastHitBy.delete(player);
    player.moveTo(Common.tile(Common.data.arena.exit));
  }

  close(won) {
    if (this.closing) return;
    this.closing = true;
    this.stage = "over";
    const winners = won ? (this.winners ?? []) : [];
    for (const player of this.viewers()) {
      player.setNpcViewDistance?.(null);
      this.closeHud(player);
      Cutscene.controls(player, false);
      player.getCombat().reset();
      player.getMovementQueue().setBlockMovement(false);
      player.moveTo(Common.tile(Common.data.arena.exit));
    }
    for (const player of winners) if (player.isRegistered?.()) Loot.give(player);
    this.release();
    Bots.leave(this);
    for (const npc of [this.zuk, this.aod, this.glyph, ...this.healers, ...this.jads, ...this.set]) if (npc?.isRegistered?.()) Common.api.removeNpc(npc);
    this.stopped = true;
    fights.delete(this);
    Common.later(2, () => { if (!this.area.isDestroyed()) this.area.destroy(); });
  }
}

function shuffled(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** combat hit hook: healers and summons turn on whoever hits them. */
function onHit({ attacker, target }) {
  const fight = target?.__zukFight;
  if (!fight || fight.stopped || !attacker?.isPlayer?.()) return;
  fight.provoked(attacker, target);
}

/**
 * Player hit hook: a summon's or Jad's hit (through the combat engine) that would drop the last real
 * fighter leaves them on 1 and starts the loss scene, as his own hits do (hit()).
 */
function onPlayerHit({ hit }) {
  const target = hit?.getTarget?.();
  const fight = target?.getArea?.()?.fight;
  if (!fight || fight.stopped || !(fight instanceof ZukFight) || fight.stage !== "fighting") return;
  if (hit.getTotalDamage() < target.getHitpoints() || !fight.lastStanding(target)) return;
  let left = Math.max(0, target.getHitpoints() - 1);
  for (const part of hit.getHits()) { const d = Math.min(part.getDamage(), left); part.setDamage(d); left -= d; }
  hit.updateTotalDamage();
  fight.lose(target);
}

module.exports = { ZukFight, onHit, onPlayerHit, fights };
