/**
 * Solak's specials, as the RS3 950 server scripts them (Ataraxia950: Native950SolakEncounter). He counts his autos
 * down; at nothing the next special of the phase's own order is used, and it says how many autos come before the one
 * after. Ticks, tiles and lines are that server's; life points are RS3's (a hundredth is a hitpoint here). The few
 * numbers that are not RS3's come from "softened" in data/solak.json, each with RS3's own beside it.
 *
 * RS3 draws nearly all of this with particles, which the game cannot show: where a special lands on a tile, a
 * glowing marker stands there instead ("mark"), so that there is something to step away from.
 */
const Common = require("./Common.Solak");
const Arena = require("./Arena.Solak");
const Actors = require("./Actors.Solak");

const data = () => Common.data;
const here = (player) => player?.isRegistered?.() && player.getHitpoints() > 0;
const going = (fight) => !fight.stopped && fight.stage === "fighting";
const between = ([low, high]) => Common.randomInt(low, high);

/** A marker on an arena tile for `ticks` ticks. */
function mark(fight, tile, ticks, symbol = "mark") {
  const object = Arena.place(fight.area, symbol, tile);
  if (object) fight.at(ticks, () => Arena.remove(fight.area, object));
  return object;
}

// ------------------------------------------------------------------ which one is next (RS3: special())

function next(fight) {
  const d = data(), every = d.solak.attackEvery;
  fight.bombCast = false;
  if (fight.phase === 1) {
    if (fight.boss.getHitpoints() <= fight.maxHitpoints * d.solak.damageKept.phase1) { fight.limbs(); return; }
    switch (fight.special++ % 6) {
      case 0: seed(fight); fight.autos = 3; break;
      case 1: Actors.rootlings(fight); fight.erethdor(d.lines.rootlings); fight.autos = 14; break;
      case 2: if (fight.rootAt !== Infinity || fight.special > 6) roots(fight, false); fight.rootAt = Infinity; fight.autos = 7; break;
      case 3: bombs(fight, 2, false); fight.autos = 7; break;
      case 4: if (fight.special < 6) bombs(fight, 2, false); fight.autos = 3; break;      // the second pair of bombs only the first time round
      default: fight.limbs(); return;
    }
  } else if (fight.phase === 2) {
    if (fight.eruptions < 4) { fight.autos = 1; return; }                                  // only autos until the four eruptions are dead
    if (!fight.p2Opened) { fight.p2Opened = true; fight.autos = d.phase2.openingAutos; return; }
    switch (fight.special++ % 9) {
      case 0: animaBombs(fight); fight.autos = 12; break;
      case 1: rain(fight); fight.autos = 7; break;
      case 2: crush(fight); fight.autos = 4; break;
      case 3: rain(fight); fight.autos = 7; break;
      case 4: tornado(fight); fight.autos = 7; break;
      case 5: roots(fight, true); fight.autos = 4; break;
      case 6: bombs(fight, 3, true); fight.autos = 3; break;
      case 7: roots(fight, true); fight.autos = 4; break;
      default: rain(fight); fight.autos = 6; break;
    }
  } else if (fight.phase === 3) {
    if (fight.special++ % 2 === 0) { bombs(fight, 3, true); fight.autos = 2; } else { siphon(fight); fight.autos = 4; }
  } else fight.autos = d.phase4.autosBetween;
  fight.nextAttackTick = fight.tick + every + (fight.bombCast ? d.phase1.bombs.autoDelay : 0);
}

// ------------------------------------------------------------------ phase 1

/** A tile in the open, anywhere in the arena. */
function openTile(fight) {
  for (let i = 0; i < 30; i++) { const tile = [Common.randomInt(11, 51), Common.randomInt(9, 40)]; if (Arena.walkable(fight.area, tile) && !Common.anchored(tile)) return tile; }
  return data().tiles.centre;
}

/**
 * Earthen seed: one falls for each player, somewhere in the arena. Stand under it as it lands (ten ticks) or
 * everyone is hurt and blighted. Five ticks later it bursts.
 */
function seed(fight) {
  const d = data(), s = d.phase1.seed;
  fight.erethdor(d.lines.seed);
  for (const player of fight.ground()) {
    const at = openTile(fight);
    player.sendMessage(d.lines.seedFalling.replace("%s", Common.direction(fight.localOf(player), at)));
    mark(fight, at, s.landsIn, "seed");
    fight.at(s.landsIn, () => {
      if (!going(fight) || fight.phase !== 1) return;
      const caught = fight.ground().some((q) => Common.distance(fight.localOf(q), at) <= s.catchRadius);
      if (!caught) for (const q of fight.ground()) fight.hurt(q, between(s.missed), s.missedBlight);
    });
  }
  fight.at(s.burstsIn, () => { if (going(fight) && fight.phase === 1) for (const q of fight.ground()) fight.hurt(q, between(d.softened.seedBurst.damage)); });
}

/**
 * Roots. Phase 1: up to two players are warned, and some ticks later roots rush the tile each stands on. Phase 2
 * (`arrow`): his target, five ticks on. For four ticks anyone on or beside that tile is hurt, blighted and held.
 */
function roots(fight, arrow) {
  const d = data(), r = d.phase1.roots;
  let picks = fight.ground();
  if (picks.length === 0) return;
  fight.erethdor(arrow ? d.lines.rootsArrow : d.lines.roots);
  if (arrow && fight.target && picks.includes(fight.target)) picks = [fight.target];
  else { const turn = Common.randomInt(0, picks.length - 1); picks = picks.slice(turn).concat(picks.slice(0, turn)); }
  for (const victim of picks.slice(0, arrow ? 1 : 2)) {
    const delay = arrow ? r.arrowDelay : between(r.delay);
    if (!arrow) victim.sendMessage(d.lines.rootsWarning.replace("%s", Math.floor(delay * 0.6)));
    fight.at(delay, () => {
      if (!going(fight) || !here(victim) || fight.realmOf(victim) !== "ground") return;
      const at = fight.localOf(victim);
      mark(fight, at, r.ticks + 1, "roots");
      for (let offset = 1; offset <= r.ticks; offset++) fight.at(offset, () => {
        if (!going(fight)) return;
        for (const q of fight.ground()) if (Common.distance(fight.localOf(q), at) <= r.radius) { fight.hurt(q, r.damage, r.blight); fight.bind(q, r.bindTicks); }
      });
    });
  }
}

/** Is `tile` on the straight line of tiles from `a` to `z`? */
function onLine(a, z, tile) {
  const steps = Math.max(Math.abs(z[0] - a[0]), Math.abs(z[1] - a[1]));
  for (let i = 0; i <= steps; i++) {
    const x = a[0] + Math.trunc((z[0] - a[0]) * i / Math.max(1, steps)), y = a[1] + Math.trunc((z[1] - a[1]) * i / Math.max(1, steps));
    if (x === tile[0] && y === tile[1]) return true;
  }
  return false;
}

/**
 * Deadly blight bombs: `count` players other than his target begin to fester; eight ticks later each bursts where
 * they stand, on everyone within three tiles. `linked` (phases 2 and 3): roots then run between the first two.
 */
function bombs(fight, count, linked) {
  const d = data(), b = d.phase1.bombs, r = d.phase1.roots;
  let choices = fight.ground().filter((player) => player !== fight.target);
  if (choices.length === 0) choices = fight.ground();
  const victims = [];
  while (choices.length > 0 && victims.length < count) victims.push(choices.splice(Common.randomInt(0, choices.length - 1), 1)[0]);
  fight.bombCast = true;
  for (const player of victims) player.sendMessage(d.lines.bomb);
  fight.at(b.fuse, () => {
    if (!going(fight)) return;
    const stood = victims.filter((player) => here(player) && fight.realmOf(player) === "ground");
    for (const player of stood) {
      const at = fight.localOf(player);
      mark(fight, at, 2);
      for (const q of fight.ground()) if (Common.distance(fight.localOf(q), at) <= b.radius) fight.hurt(q, d.softened.bombs.damage);
    }
    if (!linked || stood.length < 2) return;
    const a = fight.localOf(stood[0]), z = fight.localOf(stood[1]);
    for (let delay = 1; delay <= r.ticks; delay++) fight.at(delay, () => {
      if (!going(fight)) return;
      for (const q of fight.ground()) if (!victims.includes(q) && onLine(a, z, fight.localOf(q))) { fight.hurt(q, r.damage, r.blight); fight.bind(q, r.bindTicks); }
    });
  });
}

// ------------------------------------------------------------------ phase 2

/** Anima bombs: eight, three ticks apart; each rises under every player and bursts three ticks later, stronger each time. */
function animaBombs(fight) {
  const d = data(), a = d.phase2.animaBombs;
  fight.erethdor(d.lines.animaBombs);
  for (let i = 0; i < a.count; i++) fight.at(i * a.every + a.first, () => {
    if (!going(fight) || fight.phase !== 2) return;
    for (const player of fight.ground()) {
      const at = fight.localOf(player);
      player.sendMessage(d.lines.animaBombUnder);
      mark(fight, at, a.fuse);
      fight.at(a.fuse, () => { if (going(fight)) for (const q of fight.ground()) if (Common.distance(fight.localOf(q), at) <= a.radius) fight.hurt(q, Math.min(a.damageMost, a.damagePerBomb * (i + 1))); });
    }
    fight.corruption = Math.max(0, fight.corruption - a.corruption);
  });
}

/** The Blessing of Nature appears north of the middle with its three charges. */
function placeDome(fight) {
  const d = data();
  if (!fight.blessing) fight.blessing = Arena.place(fight.area, "blessing", d.tiles.blessing);
  fight.domeCharges = d.phase2.rain.domeCharges;
}

/** The dome two autos before each rain, his cry one auto before it (RS3: prerain). */
function prerain(fight) {
  if (fight.phase !== 2 || !fight.p2Opened || fight.eruptions < 4) return;
  const upcoming = fight.special % 9;
  if (upcoming !== 1 && upcoming !== 3 && upcoming !== 8) return;
  if (fight.autos === 2 && fight.domeFor !== fight.special) { fight.domeFor = fight.special; placeDome(fight); }
  if (fight.autos === 1 && fight.rainYellFor !== fight.special) { fight.rainYellFor = fight.special; fight.erethdor(data().lines.rain); }
}

/** Blight rain: five waves, ten ticks apart. Under a released Nature's Blessing a wave does a quarter and blights less. */
function rain(fight) {
  const d = data(), r = d.phase2.rain;
  if (fight.domeFor !== fight.special - 1) { fight.domeFor = fight.special - 1; placeDome(fight); }
  if (fight.rainYellFor !== fight.special - 1) { fight.rainYellFor = fight.special - 1; fight.erethdor(d.lines.rain); }
  for (let i = 1; i <= r.waves; i++) fight.at(i * r.every, () => {
    if (!going(fight) || fight.phase !== 2) return;
    if (i === 1) for (const player of fight.ground()) fight.releaseBlessing(player);       // softened: RS3 has an action button for this
    for (const player of fight.ground()) {
      const safe = fight.sheltered(player);
      fight.hurt(player, safe ? r.damageUnderDome : r.damage, safe ? r.blightUnderDome : r.blight);
    }
    fight.corruption = Math.max(0, fight.corruption - r.corruption);
  });
}

/**
 * Binding crush: a player is dragged south of the middle and held; six ticks later his hand comes down there. On
 * that tile or beside it: death. Within three: 3,000. The hand stays rooted for ten ticks: run up it.
 */
function crush(fight) {
  const d = data(), c = d.phase2.crush, ground = fight.ground();
  if (ground.length === 0) return;
  const victim = Common.pick(ground), at = d.tiles.crush;
  fight.erethdor(d.lines.crush);
  fight.hold(c.busy);
  fight.at(c.dragIn, () => {
    if (!going(fight) || !here(victim) || fight.realmOf(victim) !== "ground") return;
    victim.getMovementQueue?.().reset?.();
    victim.moveTo(fight.area.local(at));
    fight.bind(victim, d.softened.crush.bindTicks);
    mark(fight, at, c.crushIn);
    fight.at(c.crushIn, () => {
      if (!going(fight)) return;
      for (const q of fight.ground()) {
        const gap = Common.distance(fight.localOf(q), at);
        if (gap <= c.killRadius) { Common.Nex().damage(q, q.getHitpoints()); fight.erethdor(d.lines.crushKill); }
        else if (gap <= c.shockRadius) fight.hit(fight.boss, q, "melee", c.shock, { always: true, least: c.shock });
      }
      if (fight.hand) Arena.remove(fight.area, fight.hand);
      const hand = fight.hand = Arena.place(fight.area, "hand", at);
      fight.at(c.handTicks, () => { if (fight.hand === hand) { Arena.remove(fight.area, hand); fight.hand = null; } });
    });
  });
}

/** Blight Leak: he spins for fifteen ticks and five waves of blight go out, three ticks apart. */
function tornado(fight) {
  const d = data(), t = d.phase2.tornado;
  fight.erethdor(d.lines.tornado);
  fight.boss.performAnimation(Common.Nex().animation(d.anims.leak));
  fight.hold(t.busy);
  for (let i = 1; i <= t.hits; i++) fight.at(i * t.every, () => {
    if (!going(fight) || fight.phase !== 2) return;
    for (const player of fight.ground()) fight.hurt(player, d.softened.tornado.damage, t.blight);
    fight.corruption = Math.max(0, fight.corruption - t.corruption);
  });
}

// ------------------------------------------------------------------ phases 3 and 4

/** Blight siphon: everyone is held three ticks; from the fifth tick the blight drawn out of them grows until he is stunned. */
function siphon(fight) {
  const d = data();
  fight.siphonStart = fight.tick;
  fight.stunHits = 0;
  fight.erethdor(d.lines.siphon);
  for (const player of fight.ground()) fight.bind(player, d.phase3.siphon.stunTicks);
}

/** Burst of Nature: eight ticks to stop it. Unstopped it hurts everyone, wherever they are; then two blight bombs. */
function burst(fight) {
  const d = data(), b = d.phase4.burst;
  fight.bursting = true;
  fight.stunHits = 0;
  const mine = ++fight.generation;
  fight.erethdor(d.lines.burst);
  fight.at(b.charge, () => {
    if (!going(fight) || fight.generation !== mine) return;
    fight.bursting = false;
    fight.burstAt = fight.tick + b.every;
    for (const player of fight.alive()) fight.hurt(player, d.softened.burst.damage);
    bombs(fight, 2, false);
    delayAuto(fight);
  });
}

/** Bombs thrown outside his own order of specials also hold his next auto back a tick. */
function delayAuto(fight) {
  fight.nextAttackTick = Math.max(fight.nextAttackTick, fight.tick) + data().phase1.bombs.autoDelay;
}

/**
 * A player's hit landed on him. While he siphons or charges the burst, enough of them is the stun RS3 asks for
 * (softened: see data/solak.json). The siphon stops; a burst being charged is lost and he throws two bombs instead.
 */
function struck(fight, attacker) {
  const d = data();
  if (fight.siphonStart === 0 && !fight.bursting) return;
  const needed = (fight.bursting ? d.softened.burst.hitsToStun : d.softened.siphon.hitsToStun) * Math.max(1, fight.ground().length - 2);
  if (++fight.stunHits < needed) return;
  fight.stunHits = 0;
  fight.tell(d.lines.stunned.replace("%s", attacker.getUsername?.() ?? "Someone"));
  fight.siphonStart = 0;
  if (!fight.bursting) return;
  fight.bursting = false;
  fight.generation++;
  fight.burstAt = fight.tick + d.phase4.burst.every;
  fight.erethdor(d.lines.burstStopped);
  bombs(fight, 2, false);
  delayAuto(fight);
}

/** For ::solakspecial. */
const BY_NAME = {
  seed, rootlings: (fight) => { Actors.rootlings(fight); fight.erethdor(data().lines.rootlings); }, roots: (fight) => roots(fight, false), arrow: (fight) => roots(fight, true),
  bombs: (fight) => bombs(fight, 2, false), linked: (fight) => bombs(fight, 3, true), limbs: (fight) => fight.limbs(),
  animabombs: animaBombs, rain, crush, leak: tornado, siphon, burst,
};

module.exports = { next, prerain, seed, roots, bombs, animaBombs, placeDome, rain, crush, tornado, siphon, burst, struck, delayAuto, mark, onLine, BY_NAME };
