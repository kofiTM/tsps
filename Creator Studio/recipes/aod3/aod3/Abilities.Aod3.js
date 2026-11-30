/**
 * Nex, Angel of Death's abilities, as the RS3 950 server scripts them (Ataraxia950, activities/aod/ability and
 * npc). Ticks, tiles, lines and the order of things are that server's; life points are divided by 100.
 * Each ability is a list of fight.at(tick, ...) steps, plus an "effect" for whatever goes on by itself afterwards
 * (orbs, burning smoke, a pool, the blood reavers walking to her). Every effect has a clear(), so nothing an
 * ability put in the arena is left behind when the fight ends. (RS3's own server leaves the Shadow Pool on screen
 * for ever: it "removes" the graphic by sending graphic -1, which the client ignores. Here the pool is an object
 * and it is taken away.)
 */
const Common = require("./Common.Aod3");
const Arena = require("./Arena.Aod3");

const STALAGMITES = ["stalagmite1", "stalagmite2", "stalagmite3"];
const data = () => Common.data;
const key = ([x, y]) => x + "," + y;
const shuffled = (list) => { const out = list.slice(); for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; } return out; };
const here = (player) => player?.isRegistered?.() && player.getHitpoints() > 0;

/** Damage nothing stops, in RS3 life points (a hundredth is a hitpoint; under one is a chance of one). Nothing is shown for none. */
function hurt(player, lifePoints) {
  const amount = Common.hp(lifePoints);
  if (amount > 0 && here(player)) Common.Nex().damage(player, amount);
  return amount;
}

function graphicAt(fight, tile, id) {
  if (id == null || id < 0) return;
  Common.Nex().tileGraphic(fight.players(), fight.area.local(tile), id);
}

/** The lines of tiles between the quadrants: the row and the column through the middle, but not beside her. */
function crossTiles() {
  const { WALK, CENTRE } = Common, out = [];
  for (let v = WALK.min; v <= WALK.max; v++) {
    if (Math.abs(v - CENTRE[0]) <= 1) continue;
    out.push([v, CENTRE[1]], [CENTRE[0], v]);
  }
  return out;
}

// ------------------------------------------------------------------ which one is next

/** Stages 1 and 2: the Elements, then Shadow Orbs, in turn. Stage 3: Smoke Wall, Shadow Pool, Ice Prison. Her last stand: half the time the dome, else Freeze, Shadow Traps, Virus in turn. */
function next(fight) {
  const turn = fight.abilityTurn++;
  if (fight.phase <= 2) return turn % 2 === 0 ? elements(fight) : shadowOrbs(fight);
  if (fight.phase === 3) return [smokeWall, shadowPool, icePrison][turn % 3](fight);
  if (Math.random() < 0.5) return instantKill(fight);
  const cycle = [freeze, shadowTraps, virus];
  fight.lastStandTurn = (fight.lastStandTurn ?? -1) + 1;
  let ability = cycle[fight.lastStandTurn % 3];
  if (ability === freeze && fight.crystalsDown.has("ice")) { fight.lastStandTurn++; ability = shadowTraps; }
  return ability(fight);
}

// ------------------------------------------------------------------ Power from the Elements

function elements(fight) {
  const { CORNERS, CENTRE, ELEMENT_OF, ANIM } = Common;
  const Nex = Common.Nex(), boss = fight.boss, area = fight.area, d = data();
  const corner = Common.pick(Object.keys(CORNERS)), element = ELEMENT_OF[corner];
  const cross = crossTiles(), stalagmites = [];
  let marked = [], over = false;
  const lower = () => { for (const object of stalagmites.splice(0)) Arena.remove(area, object); };
  const finish = () => { if (over) return; over = true; fight.release(); };
  fight.hold();
  fight.say(d.lines.elements[0]);
  fight.at(1, () => fight.live() && boss.performAnimation(Nex.animation(ANIM.leave)));
  fight.at(5, () => {
    if (!fight.live()) return;
    boss.moveTo(area.local([CENTRE[0] - 1, CENTRE[1] - 1]));
    boss.performAnimation(Nex.animation(ANIM.land));
    boss.setPositionToFace?.(area.local(CORNERS[corner]));
  });
  const frost = () => { if (fight.live()) cross.forEach((tile, i) => { if (i % 2 === 0) graphicAt(fight, tile, d.effects.iceGround); }); };
  fight.at(6, frost);
  fight.at(8, frost);
  fight.at(9, () => {
    if (!fight.live()) return;
    for (const tile of cross) { const object = Arena.place(area, Common.pick(STALAGMITES), tile, { solid: true }); if (object) stalagmites.push(object); }
    const on = new Set(cross.map(key));
    for (const player of fight.alive()) if (on.has(key(fight.localOf(player)))) hurt(player, Common.randomInt(750, 1750));
    marked = fight.alive().filter((player) => Common.quadrantOf(fight.localOf(player)) === corner);
    for (const other of Object.keys(CORNERS)) if (other !== corner) spawnReaver(fight, other);
  });
  fight.at(10, () => {
    if (!fight.live()) return;
    fight.say(d.lines.elements[1]);
    boss.performAnimation(Nex.animation(ANIM.charge));
  });
  for (const tick of [12, 15, 17]) {
    fight.at(tick, () => {
      if (!fight.live() || over) return;
      marked = marked.filter(here);
      if (!marked.length) { fight.enrage += fight.players().length * 3; finish(); return; }   // nobody took it: she grows stronger
      for (const player of marked) {
        Nex.projectile(area.local(CORNERS[corner]), player, { ...d.effects.projectiles[element], start: 0, end: 30, angle: 16, area });
        Common.later(1, () => {
          if (!here(player) || fight.stopped) return;
          player.performGraphic(Nex.graphic(d.effects.impacts[element]));
          hurt(player, 350);
        });
      }
    });
  }
  fight.at(18, lower);
  fight.at(19, finish);
  const until = fight.tick + 20;
  fight.effects.push({ process: (f) => f.tick < until, clear: lower });
}

/** A blood reaver in a quadrant: it waits, then walks to her. Reaching her it gives her half its life and hurts everyone. */
function spawnReaver(fight, corner) {
  const d = data(), s = d.softened.reaver, Nex = Common.Nex();
  const npc = Arena.spawn(fight.area, d.npcs.reaver, Common.REAVER_AT[corner]);
  if (!npc) return;
  npc.setAggressive?.(false);
  npc.setFlag?.("combat:no-retaliate");
  npc.setFlag?.("movement:walk-through-entities");
  npc.setMaxHitpoints?.(s.hitpoints);
  npc.setHitpoints(s.hitpoints);
  npc.__aod3 = { kind: "reaver", fight };
  fight.minions.add(npc);
  let wait = s.waitTicks;
  const gone = () => { fight.minions.delete(npc); if (npc.isRegistered?.()) Common.api.removeNpc(npc); };
  fight.effects.push({
    process(f) {
      if (!npc.isRegistered?.() || npc.getHitpoints() <= 0) { f.minions.delete(npc); return false; }
      if (wait-- > 0) return true;
      const c = f.centre(), at = npc.getLocation();
      const dx = c.getX() - at.getX(), dy = c.getY() - at.getY();
      if (Math.max(Math.abs(dx), Math.abs(dy)) <= Common.SIZE - 1) {
        const life = npc.getHitpoints();
        Nex.healNpc(f.boss, Math.floor(life / 2), d.hitpoints);
        f.say(d.lines.sacrifice);
        const hit = Math.min(s.sacrificeCap ?? Infinity, Math.floor(life * s.sacrificeShare));
        for (const player of f.alive()) Nex.damage(player, hit);
        f.enrage += f.players().length * 2;
        gone();
        return false;
      }
      const mq = npc.getMovementQueue();
      mq.reset();
      mq.walkStep(Math.sign(dx), Math.sign(dy));
      return true;
    },
    clear: gone,
  });
}

// ------------------------------------------------------------------ Shadow Orbs

function shadowOrbs(fight) {
  const Nex = Common.Nex(), d = data(), area = fight.area;
  const perPlayer = d.orbs?.perPlayer ?? 3, life = d.orbs?.ticks ?? 40;
  fight.hold();
  fight.say(d.lines.orbs);
  fight.boss.performAnimation(Nex.animation(Common.ANIM.orbs));
  fight.at(6, () => fight.live() && fight.release());
  const given = new Map(), orbs = [];
  let nextDrop = fight.tick + 6, pending = 0, cleared = false;
  const clear = () => { cleared = true; for (const orb of orbs.splice(0)) Arena.remove(area, orb.object); };
  fight.effects.push({
    process(f) {
      if (f.tick >= nextDrop) {
        nextDrop = f.tick + 2;
        for (const player of f.alive()) {
          const had = given.get(player) ?? 0;
          if (had >= perPlayer) continue;
          given.set(player, had + 1);
          const tile = f.localOf(player);
          graphicAt(f, tile, d.effects.shadowGround);
          pending++;
          Common.later(1, () => {
            pending--;
            if (cleared || !f.live()) return;
            const object = Arena.place(area, "orb", tile);
            if (object) orbs.push({ object, tile, until: f.tick + life });
          });
        }
      }
      for (let i = orbs.length - 1; i >= 0; i--) if (f.tick >= orbs[i].until) { Arena.remove(area, orbs[i].object); orbs.splice(i, 1); }
      if (orbs.length) {
        const on = new Set(orbs.map((orb) => key(orb.tile)));
        for (const player of f.alive()) if (on.has(key(f.localOf(player)))) hurt(player, Common.randomInt(88, 144));
      }
      const wanting = f.alive().some((player) => (given.get(player) ?? 0) < perPlayer);
      return orbs.length > 0 || pending > 0 || wanting;
    },
    clear,
  });
}

// ------------------------------------------------------------------ her Praesul (stage 2)

function praesulSummon(fight) {
  const { CORNERS, ELEMENT_OF, AMALGAMATION_AT } = Common;
  const Nex = Common.Nex(), d = data(), area = fight.area;
  const [first, second, third] = d.lines.praesul;
  fight.hold();
  fight.say(first);
  fight.at(5, () => fight.live() && fight.say(second));
  fight.at(10, () => fight.live() && fight.say(third));
  fight.at(12, () => {
    if (!fight.live()) return;
    fight.release();
    for (const corner of Object.keys(CORNERS)) {
      Nex.projectile(area.local(CORNERS[corner]), area.local(AMALGAMATION_AT[corner]), { ...d.effects.projectiles[ELEMENT_OF[corner]], start: 0, end: 120, angle: 20, area });
    }
  });
  fight.at(16, () => {
    if (!fight.live()) return;
    for (const corner of Object.keys(CORNERS)) {
      const tile = AMALGAMATION_AT[corner];
      graphicAt(fight, tile, d.effects.explosion);
      spawnAmalgamation(fight, corner);
      for (const player of fight.alive()) if (Common.distance(fight.localOf(player), tile) <= 3) hurt(player, d.amalgamation.summonHit);
    }
    fight.tell(d.lines.amalgamations);
  });
}

/** An amalgamation: it stands still. Left alone for 53 ticks it becomes its mage at full life; killed first, the mage comes at half. */
function spawnAmalgamation(fight, corner) {
  const d = data(), element = Common.ELEMENT_OF[corner];
  const npc = Arena.spawn(fight.area, d.npcs.amalgamations[element], Common.AMALGAMATION_AT[corner]);
  if (!npc) { spawnPraesul(fight, element, false); return; }
  npc.setAggressive?.(false);
  npc.setFlag?.("combat:no-retaliate");
  npc.setFlag?.("combat:no-regen");
  npc.getMovementQueue().setBlockMovement(true).reset();
  npc.setMaxHitpoints?.(d.amalgamation.hitpoints);
  npc.setHitpoints(d.amalgamation.hitpoints);
  npc.__aod3 = { kind: "amalgamation", element, fight };
  fight.minions.add(npc);
  fight.amalgamations[element] = npc;
  const until = fight.tick + d.amalgamation.ticks;
  fight.effects.push({
    process(f) {
      if (f.amalgamations[element] !== npc) return false;                 // killed: its mage is already on the way
      if (!npc.isRegistered?.() || npc.getHitpoints() <= 0) return false;
      if (f.tick < until) return true;
      delete f.amalgamations[element];
      f.minions.delete(npc);
      Common.api.removeNpc(npc);
      spawnPraesul(f, element, false);
      return false;
    },
    clear() { /* the fight removes its minions */ },
  });
}

/** Killed before its time (the game is about to remove it): its mage arrives weakened. */
function amalgamationKilled(fight, element) {
  if (!fight.amalgamations[element]) return;
  delete fight.amalgamations[element];
  fight.at(2, () => fight.live() && spawnPraesul(fight, element, true));
}

/** One of her four mages. It stands where it arrives and casts at someone every five ticks. */
function spawnPraesul(fight, element, weak) {
  const d = data(), Nex = Common.Nex(), s = d.praesul;
  if (fight.praesul[element]) return;
  const npc = Arena.spawn(fight.area, d.npcs.praesul[element], Common.PRAESUL_AT[Common.QUADRANT_OF[element]]);
  if (!npc) { praesulDied(fight, element); return; }
  const life = weak ? s.weakHitpoints : s.hitpoints;
  npc.setAggressive?.(false);
  npc.setFlag?.("combat:no-retaliate");
  npc.setFlag?.("combat:no-regen");
  npc.getMovementQueue().setBlockMovement(true).reset();
  npc.setMaxHitpoints?.(life);
  npc.setHitpoints(life);
  npc.__aod3 = { kind: "praesul", element, fight };
  fight.minions.add(npc);
  fight.praesul[element] = npc;
  let nextCast = fight.tick + s.attackEvery;
  fight.effects.push({
    process(f) {
      if (f.praesul[element] !== npc || !npc.isRegistered?.() || npc.getHitpoints() <= 0) return false;
      if (f.tick < nextCast) return true;
      nextCast = f.tick + s.attackEvery;
      const alive = f.alive();
      if (!alive.length) return true;
      const target = Common.pick(alive);
      npc.setMobileInteraction(target);
      npc.performAnimation(Nex.animation(s.anim));
      const cycles = Nex.projectile(npc, target, { ...d.effects.projectiles[element], start: 46, angle: 16, progress: 64 });
      Nex.strike(npc, target, "magic", s.maxHit, Nex.landsIn(cycles), { prayed: (style) => (style === "magic" ? d.prayerFactor : 1), landed: () => {
        if (d.effects.impacts[element] > 0 && here(target)) target.performGraphic(Nex.graphic(d.effects.impacts[element]));
      } });
      return true;
    },
    clear() { /* the fight removes its minions */ },
  });
}

/** A mage is dead: its crystal's turn in her last stand is fixed by when. */
function praesulDied(fight, element) {
  if (fight.praesul[element]) delete fight.praesul[element];
  if (!fight.mageOrder.includes(element)) fight.mageOrder.push(element);
}

// ------------------------------------------------------------------ stage 3

function escalation(fight) {
  const [first, second, third] = data().lines.escalation;
  fight.hold();
  fight.say(first);
  fight.at(5, () => fight.live() && fight.say(second));
  fight.at(10, () => fight.live() && fight.say(third));
  fight.at(12, () => fight.live() && fight.release());
}

/** Smoke Wall: a line of smoke through one or two players, right across the arena, burning for half a minute. */
function smokeWall(fight) {
  const Nex = Common.Nex(), d = data(), { WALK } = Common;
  fight.hold();
  fight.boss.performAnimation(Nex.animation(Common.ANIM.smoke));
  fight.say(d.lines.smokeWall);
  const targets = shuffled(fight.alive()).slice(0, 2), walls = [];
  for (const player of targets) {
    const from = Common.pick(["north", "south", "east", "west"]), [x, y] = fight.localOf(player);
    walls.push(from === "north" || from === "south" ? { axis: 0, value: x } : { axis: 1, value: y });
    player.sendMessage(d.lines.smokeFrom.replace("%s", from));
  }
  if (targets.length === 1) {                                  // alone: a second line, across the first
    const [x, y] = fight.localOf(targets[0]);
    walls.push(walls[0].axis === 0 ? { axis: 1, value: y } : { axis: 0, value: x });
  }
  const start = fight.tick + 6, until = fight.tick + 55;
  fight.at(6, () => fight.live() && fight.release());
  fight.effects.push({
    process(f) {
      if (f.tick >= until) return false;
      if (f.tick < start) return true;
      if ((f.tick - start) % 3 === 0) {
        for (const wall of walls) for (let v = WALK.min; v <= WALK.max; v += 2) graphicAt(f, wall.axis === 0 ? [wall.value, v] : [v, wall.value], d.effects.smokeGround);
      }
      for (const player of f.alive()) {
        const at = f.localOf(player);
        if (walls.some((wall) => Math.abs(at[wall.axis] - wall.value) <= 1)) hurt(player, Common.randomInt(25, 50));
      }
      return true;
    },
    clear() { /* only graphics: they end by themselves */ },
  });
}

/**
 * Shadow Pool: a pool of black smoke thrown at the middle of the arena. Someone has to stand within two tiles of
 * it while it settles (ten ticks); if nobody does, everyone shares 750. Either way the pool is then taken away.
 */
function shadowPool(fight) {
  const Nex = Common.Nex(), d = data(), area = fight.area;
  const tile = [Common.randomInt(24, 41), Common.randomInt(24, 41)];
  fight.hold();
  fight.say(d.lines.pool);
  fight.at(2, () => {
    if (!fight.live()) return;
    fight.boss.setPositionToFace?.(area.local(tile));
    fight.boss.performAnimation(Nex.animation(Common.ANIM.magic));
  });
  fight.at(3, () => {
    if (!fight.live()) return;
    Nex.projectile(fight.boss, area.local(tile), { ...d.effects.projectiles.shadow, start: 0, end: 90, angle: 16, area });
    fight.tell(d.lines.poolCast);
    fight.release();
  });
  fight.at(6, () => {
    if (!fight.live()) return;
    graphicAt(fight, tile, d.effects.shadowGround);
    const pool = Arena.place(area, "pool", tile);
    const until = fight.tick + 10;
    let soakedBy = null;
    fight.effects.push({
      process(f) {
        if (!soakedBy) soakedBy = f.alive().find((player) => Common.distance(f.localOf(player), tile) <= 2) ?? null;
        if (f.tick < until) return true;
        Arena.remove(area, pool);
        const alive = f.alive();
        if (soakedBy) {
          const near = alive.filter((player) => Common.distance(f.localOf(player), tile) <= 2);
          for (const player of near) hurt(player, 150 / near.length);
          f.tell(d.lines.poolSoaked.replace("%s", soakedBy.getUsername?.() ?? "Someone"));
        } else {
          for (const player of alive) hurt(player, 750 / alive.length);
        }
        return false;
      },
      clear() { Arena.remove(area, pool); },
    });
  });
}

/** Ice Prison: one or two players are frozen where they stand, and five ticks later an icicle comes down on each. */
function icePrison(fight) {
  const d = data(), s = d.softened.icePrison, area = fight.area;
  const { CombatFactory } = Common.core;
  const targets = shuffled(fight.alive()).slice(0, 2);
  fight.say(d.lines.prison[0]);
  for (const player of targets) {
    player.sendMessage(d.lines.prisonFeet);
    CombatFactory.freeze(player, (5 + s.pinTicks) * 0.6);
  }
  fight.at(5, () => {
    if (!fight.live()) return;
    fight.say(d.lines.prison[1]);
    const pinned = [];
    for (const player of targets) {
      if (!here(player)) continue;
      const tile = fight.localOf(player);
      const icicle = Arena.place(area, Common.pick(STALAGMITES), tile);
      pinned.push({ player, icicle });
      player.sendMessage(d.lines.prisonPinned);
      for (const [dx, dy] of [[0, 0], [-2, -2], [2, -2], [-2, 2], [2, 2]]) graphicAt(fight, [tile[0] + dx, tile[1] + dy], d.effects.iceGround);
      for (const other of fight.alive()) {
        if (targets.includes(other)) continue;
        const gap = Common.distance(fight.localOf(other), tile);
        if (gap > 2) continue;
        hurt(other, 500 / Math.max(1, gap));
        CombatFactory.freeze(other, 5);
      }
    }
    const from = fight.tick, until = fight.tick + s.pinTicks;
    const free = () => { for (const pin of pinned.splice(0)) Arena.remove(area, pin.icicle); };
    fight.effects.push({
      process(f) {
        if (f.tick >= until) { free(); return false; }
        if ((f.tick - from) % 2 === 0 && f.tick > from) {
          for (const pin of pinned) {
            if (!here(pin.player)) continue;
            const crowded = f.alive().some((other) => other !== pin.player && Common.distance(f.localOf(other), f.localOf(pin.player)) <= 2);
            hurt(pin.player, crowded ? 300 : 200);
          }
        }
        return true;
      },
      clear: free,
    });
  });
}

// ------------------------------------------------------------------ her last stand (stage 4)

/** Below a fifth of her life: she cannot be hurt until the crystals are broken, and her magic heals her while the blood crystal stands. */
function lastStand(fight) {
  const d = data();
  fight.say(d.lines.lastStand);
  fight.shielded = true;
  fight.healing = true;
  fight.boss.getMovementQueue().reset();
  // a mage that never came (the fight was skipped ahead) counts as dead, or its crystal could never be broken
  for (const element of Object.keys(Common.QUADRANT_OF)) {
    const pillar = fight.area.pillars[element];
    if (pillar?.isRegistered?.()) pillar.setHitpoints(d.crystal.hitpoints);
    if (!fight.praesul[element] && !fight.amalgamations[element] && !fight.mageOrder.includes(element)) fight.mageOrder.push(element);
  }
  fight.nextAbilityTick = Math.min(fight.nextAbilityTick, fight.tick + 20);
}

/** A crystal breaks (the game is about to remove its pillar): the dead pillar stands in its place. */
function crystalBroken(fight, element, npc) {
  const d = data(), area = fight.area;
  fight.crystalsDown.add(element);
  const [x, y] = Common.PILLAR_AT[element];
  graphicAt(fight, [x + 1, y + 1], d.effects.tileBlast);
  if (element === "blood") fight.healing = false;
  if (area.pillars[element] === npc) delete area.pillars[element];
  fight.at(2, () => { if (!fight.stopped) Arena.place(area, "deadpillar", [x, y]); });
  if (fight.crystalsDown.size >= 4) fight.shielded = false;
}

/** Freeze: the cold of the ice crystal. Anyone who stays within twelve tiles of it for ten ticks is hurt and frozen. */
function freeze(fight) {
  const { CombatFactory } = Common.core;
  const corner = Common.CORNERS.ne, until = fight.tick + 30, cold = new Map();
  fight.effects.push({
    process(f) {
      if (f.tick >= until || f.crystalsDown.has("ice")) return false;
      const alive = f.alive();
      for (const player of alive) {
        if (Common.distance(f.localOf(player), corner) > 12) { cold.delete(player); continue; }
        const ticks = (cold.get(player) ?? 0) + 1;
        cold.set(player, ticks);
        if (ticks >= 10 && ticks % 2 === 0) {
          const crowded = alive.some((other) => other !== player && Common.distance(f.localOf(other), f.localOf(player)) <= 2);
          hurt(player, crowded ? 300 : 200);
          CombatFactory.freeze(player, 5);
        }
      }
      return true;
    },
    clear() { /* nothing in the arena */ },
  });
}

/** Shadow Traps: two to six traps for everyone, one every three ticks under their feet; three ticks later each one goes off. */
function shadowTraps(fight) {
  const Nex = Common.Nex(), d = data(), area = fight.area;
  fight.boss.performAnimation(Nex.animation(Common.ANIM.traps));
  const left = new Map(fight.alive().map((player) => [player, Common.randomInt(2, 6)])), traps = [];
  let nextTrap = fight.tick + 1;
  const clear = () => { for (const trap of traps.splice(0)) Arena.remove(area, trap.object); };
  fight.effects.push({
    process(f) {
      if (f.tick >= nextTrap) {
        nextTrap = f.tick + 3;
        for (const [player, count] of left) {
          if (!here(player) || count <= 0) { left.delete(player); continue; }
          left.set(player, count - 1);
          const tile = f.localOf(player);
          traps.push({ object: Arena.place(area, "trap", tile), tile, at: f.tick + 3 });
        }
      }
      for (let i = traps.length - 1; i >= 0; i--) {
        const trap = traps[i];
        if (f.tick < trap.at) continue;
        graphicAt(f, trap.tile, d.effects.shadowGround);
        for (const player of f.alive()) if (key(f.localOf(player)) === key(trap.tile)) hurt(player, Common.randomInt(250, 480));
        Arena.remove(area, trap.object);
        traps.splice(i, 1);
      }
      return traps.length > 0 || [...left.values()].some((count) => count > 0);
    },
    clear,
  });
}

/** Virus: later it takes up to 15 levels from attack, strength, magic and ranged, and then 500 prayer (50 points here). */
function virus(fight) {
  const Nex = Common.Nex(), d = data(), { Skill } = Common.core;
  fight.boss.performAnimation(Nex.animation(Common.ANIM.virus));
  const infected = fight.alive();
  for (const player of infected) player.sendMessage(d.lines.virus);
  fight.at(25, () => {
    for (const player of infected) {
      if (!here(player)) continue;
      for (const skill of ["ATTACK", "STRENGTH", "MAGIC", "RANGED"]) if (Skill[skill] != null) player.getSkillManager().decreaseCurrentLevel(Skill[skill], Common.randomInt(1, 15), 1);
    }
  });
  fight.at(40, () => {
    for (const player of infected) if (here(player)) player.getSkillManager().decreaseCurrentLevel(Skill.PRAYER, 50, 0);
  });
}

/**
 * The full force of the elements: a dome appears over the middle and one player is marked. 17 ticks later the four
 * elements fly at them; outside the dome that is the end of them. Inside it they live, and where they stand 21 ticks
 * after that becomes a bomb that goes off every three ticks until she dies.
 */
function instantKill(fight) {
  const { CORNERS, CENTRE, ELEMENT_OF } = Common;
  const Nex = Common.Nex(), d = data(), area = fight.area;
  const victim = Common.pick(fight.alive());
  if (!victim) return;
  const dome = Arena.place(area, "dome", [CENTRE[0] - 2, CENTRE[1] - 2]);
  const lift = () => Arena.remove(area, dome);
  victim.sendMessage(d.lines.marked);
  fight.at(17, () => {
    if (!fight.live() || !here(victim)) return;
    for (const corner of Object.keys(CORNERS)) Nex.projectile(area.local(CORNERS[corner]), victim, { ...d.effects.projectiles[ELEMENT_OF[corner]], start: 0, end: 60, angle: 20, area });
  });
  fight.at(19, () => {
    lift();
    if (!fight.live() || !here(victim)) return;
    const tile = fight.localOf(victim);
    graphicAt(fight, tile, d.effects.explosion);
    if (Common.distance(tile, CENTRE) > 2) { Nex.damage(victim, d.softened.instantKill.hit); return; }
    victim.sendMessage(d.lines.domeSaved);
  });
  fight.at(40, () => {
    if (!fight.live() || !here(victim)) return;
    const tile = fight.localOf(victim);
    let nextBlast = fight.tick;
    fight.effects.push({
      process(f) {
        if (f.tick < nextBlast) return true;
        nextBlast = f.tick + 3;
        graphicAt(f, tile, d.effects.tileBlast);
        for (const player of f.alive()) if (Common.distance(f.localOf(player), tile) <= 3) hurt(player, 90);
        return true;                                          // until she dies
      },
      clear() { /* only graphics */ },
    });
  });
  const until = fight.tick + 21;
  fight.effects.push({ process: (f) => f.tick < until, clear: lift });
}

/** For ::aod3ability: one of them now, by name. */
const BY_NAME = { elements, orbs: shadowOrbs, smoke: smokeWall, pool: shadowPool, prison: icePrison, freeze, traps: shadowTraps, virus, dome: instantKill };

module.exports = { next, elements, shadowOrbs, praesulSummon, escalation, smokeWall, shadowPool, icePrison, lastStand, crystalBroken, freeze, shadowTraps, virus, instantKill,
  amalgamationKilled, praesulDied, spawnPraesul, BY_NAME };
