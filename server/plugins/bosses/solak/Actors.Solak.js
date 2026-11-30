/**
 * The other NPCs of Solak's fight, as the RS3 950 server scripts them (Ataraxia950: Native950SolakActors): his rooted
 * limbs and core, the volatile rootlings and the lashers they become, the anima eruptions and the storm, Erethdor in
 * the mind, his manifestations, and Solak's conscience. Each is an NPC carrying
 *   npc.__solak = { kind, fight, realm, max, add }
 * where `add` holds its own state and, if it does anything by itself, a tick(fight) that the fight calls every tick.
 * Life points are RS3's; a hundredth of one is a hitpoint here.
 */
const Common = require("./Common.Solak");
const Arena = require("./Arena.Solak");

const data = () => Common.data;
const here = (player) => player?.isRegistered?.() && player.getHitpoints() > 0;

function make(fight, id, tile, lifePoints, kind, { realm = "ground", size = 1, walks = false, add = {} } = {}) {
  const npc = Arena.spawn(fight.area, id, Arena.freeTile(fight.area, tile, size, realm), realm);
  if (!npc) { console.warn(`[solak] NPC ${id} (${kind}) is not in the game`); return null; }
  if (walks) { npc.setAggressive?.(false); npc.setFlag?.("combat:no-retaliate"); npc.setFlag?.("combat:no-regen"); }
  else Arena.still(npc);
  const max = Common.health(lifePoints);
  npc.setMaxHitpoints?.(max);
  npc.setHitpoints(max);
  add.npc = npc;
  npc.__solak = { kind, fight, realm, max, add };
  fight.adds.add(npc);
  return npc;
}

/** Takes one out of the fight without a death (its time ran out, the phase moved on). */
function remove(fight, npc) {
  if (!npc) return;
  if (npc.__solak) npc.__solak.gone = true;
  fight.adds.delete(npc);
  if (npc.isRegistered?.()) Common.api.removeNpc(npc);
}

/** The players an add can reach: alive, in its realm, within `range` tiles of it. */
function inReach(fight, npc, range) {
  const realm = npc.__solak.realm, at = fight.localOf(npc);
  return fight.alive().filter((player) => fight.realmOf(player) === realm && Common.distance(fight.localOf(player), at) <= range);
}

/** One step toward the nearest player of its realm, when none is within `range`. */
function approach(fight, npc, range) {
  const realm = npc.__solak.realm, at = fight.localOf(npc);
  let best = null, gap = Infinity;
  for (const player of fight.alive()) { if (fight.realmOf(player) !== realm) continue; const g = Common.distance(fight.localOf(player), at); if (g < gap) { gap = g; best = player; } }
  if (!best || gap <= range) return;
  const to = fight.localOf(best), dx = Math.sign(to[0] - at[0]), dy = Math.sign(to[1] - at[1]);
  if (!Arena.walkable(fight.area, [at[0] + dx, at[1] + dy], realm)) return;
  const mq = npc.getMovementQueue();
  mq.reset();
  mq.walkStep(dx, dy);
}

// ------------------------------------------------------------------ phase 1

const limb = (fight, id, tile, lifePoints) => make(fight, id, tile, lifePoints, "limb");
const core = (fight, tile, lifePoints) => make(fight, data().npcs.core, tile, lifePoints, "core", { size: 3 });

/**
 * Eight volatile rootlings in a ring. Each becomes a Blightbound lasher when its time comes (70 ticks, four more for
 * each place round the ring; every hit on it buys one more tick, up to fifty), with the life it has left, and what
 * it had left also goes to the next one round the ring. Kill them before they turn.
 */
function rootlings(fight) {
  const d = data(), p = d.phase1.rootlings, ring = [];
  const life = p.lifePoints + p.perExtraPlayer * (fight.group - 1);
  d.tiles.rootlings.forEach((tile, ordinal) => {
    const add = {
      ordinal, ring, due: fight.tick + p.turnsIn + ordinal * p.turnsInPerPlace, turned: false,
      tick(f) {
        const npc = this.npc;
        if (this.turned || !npc.isRegistered?.() || npc.getHitpoints() <= 0 || f.tick < this.due) return;
        this.turned = true;
        const remaining = npc.getHitpoints();
        const next = ring[(ordinal + 1) % ring.length];
        if (next && next !== npc && next.isRegistered?.() && next.getHitpoints() > 0 && !next.__solak.add.turned) {
          const grown = next.getHitpoints() + remaining;
          if (grown > next.__solak.max) { next.__solak.max = grown; next.setMaxHitpoints?.(grown); }
          next.setHitpoints(grown);
        }
        const at = f.localOf(npc);
        remove(f, npc);
        lasher(f, at, remaining * 100);
      },
    };
    add.latest = add.due + p.latestAfter;
    const npc = make(fight, d.npcs.rootling, tile, life, "rootling", { add });
    if (npc) ring.push(npc);
  });
  return ring;
}

/** A Blightbound lasher: every four ticks it shoots everyone it can reach within ten tiles. */
function lasher(fight, tile, lifePoints) {
  const d = data(), l = d.lasher;
  const add = {
    nextAttack: fight.tick + l.attackEvery,
    tick(f) {
      const npc = this.npc;
      if (!npc.isRegistered?.() || npc.getHitpoints() <= 0) return;
      const targets = inReach(f, npc, l.range);
      if (targets.length === 0) { approach(f, npc, l.range - 2); return; }
      if (f.tick < this.nextAttack) return;
      this.nextAttack = f.tick + l.attackEvery;
      npc.setMobileInteraction?.(targets[0]);
      if (d.anims.lasherAttack > 0) npc.performAnimation(Common.Nex().animation(d.anims.lasherAttack));
      for (const player of targets) f.hit(npc, player, "ranged", l.maxHit, { prayerFactor: l.prayerFactor, delay: 1 });
    },
  };
  return make(fight, d.npcs.lasher, tile, lifePoints, "lasher", { walks: true, add });
}

// ------------------------------------------------------------------ phase 2

const eruption = (fight, tile, lifePoints) => make(fight, data().npcs.eruption, tile, lifePoints, "eruption");
const storm = (fight, tile, lifePoints) => make(fight, data().npcs.storm, tile, lifePoints, "storm", { realm: "air" });

/** An eruption fell: an updraft forms there, and eleven ticks later whoever stands in it is lifted to the storm. */
function eruptionFell(fight, npc) {
  const d = data(), s = d.phase2.storm, at = fight.localOf(npc);
  fight.eruptions++;
  fight.tell(d.lines.updraft);
  const mark = Arena.place(fight.area, "updraft", at);
  fight.at(s.updraftTicks, () => {
    Arena.remove(fight.area, mark);
    if (fight.stage !== "fighting" || fight.phase !== 2 || !fight.storm?.isRegistered?.()) return;
    for (const player of fight.ground()) {
      const tile = fight.localOf(player);
      if (Common.distance(tile, at) > s.updraftRadius) continue;
      player.getMovementQueue?.().reset?.();
      // straight up, as RS3 has it; but never south of the row the game client needs to keep the great tree (data: tiles._about)
      player.moveTo(fight.area.local([tile[0], Math.max(d.tiles.sceneRow, tile[1])], "air"));
      fight.airReturn = fight.tick + s.airTicks;
      player.sendMessage(d.lines.inTheAir);
    }
  });
}

// ------------------------------------------------------------------ phase 3: Erethdor, in Solak's mind

/**
 * Erethdor fights with a ranger's abilities, one every four ticks, in RS3's own order with their own costs and
 * cooldowns (adrenaline, as a player has it). Every hit is a share of 1,828 life points.
 */
function erethdor(fight, tile, lifePoints) {
  const d = data(), e = d.phase3.erethdor;
  const strike = (f, npc, player, low, high, delay = 1) => f.hit(npc, player, "ranged", e.base * high, { always: true, least: e.base * low, prayerFactor: e.prayerFactor, delay });
  const add = {
    adrenaline: 0, turn: 0, channel: 0, ready: new Array(9).fill(0), nextAttack: fight.tick + e.attackEvery, target: null,
    tick(f) {
      const npc = this.npc, now = f.tick;
      if (!npc.isRegistered?.() || npc.getHitpoints() <= 0) return;
      const near = inReach(f, npc, e.range);
      if (near.length === 0) { approach(f, npc, e.range - 2); return; }
      if (now < this.channel || now < this.nextAttack) return;
      const p = near.includes(this.target) ? this.target : (this.target = near[0]);
      const at = f.localOf(p), mind = f.mindPlayers();
      npc.setMobileInteraction?.(p);
      npc.performAnimation(Common.Nex().animation(e.anim));
      const pickNo = this.turn++ % 8, ready = this.ready, gain = (n) => { this.adrenaline = Math.min(100, this.adrenaline + n); };
      if (pickNo === 0 && this.adrenaline >= 60 && now >= ready[0]) {                       // Deadshot
        this.adrenaline -= 60; ready[0] = now + 50;
        for (let i = 0; i < 4; i++) strike(f, npc, p, 0.63, 0.75);
      } else if (pickNo === 1 && this.adrenaline >= 100 && now >= ready[1]) {              // Incendiary Shot, six ticks on
        this.adrenaline -= 100; ready[1] = now + 100;
        f.at(6, () => { if (npc.isRegistered?.() && npc.getHitpoints() > 0 && here(p) && f.inMind(p)) for (const q of f.mindPlayers()) if (Common.distance(f.localOf(q), f.localOf(p)) <= 1) strike(f, npc, q, 2.7, 3.3, 0); });
      } else if (pickNo === 2 && this.adrenaline >= 25) {                                  // Snap Shot
        this.adrenaline -= 25;
        strike(f, npc, p, 0.81, 0.93); strike(f, npc, p, 0.81, 0.93);
      } else if (pickNo === 3 && this.adrenaline >= 25) {                                  // Bombardment
        this.adrenaline -= 25;
        for (const q of mind) if (Common.distance(f.localOf(q), at) <= 2) strike(f, npc, q, 1.32, 1.56);
      } else if (pickNo === 4 && this.adrenaline >= 20 && now >= ready[4]) {               // Corruption Shot: five hits, each a fifth less
        this.adrenaline -= 20; ready[4] = now + 25;
        const first = Common.randomInt(1645, 2011);
        bleed(f, npc, p, 5, 2, (k) => first * (1 - 0.2 * k));
      } else if (pickNo === 5 && now >= ready[5]) {                                        // Fragmentation Shot: doubled if you move
        gain(8); ready[5] = now + 25;
        const value = Common.randomInt(457, 566), stood = f.localOf(p).join(",");
        bleed(f, npc, p, 5, 2, () => value * (f.localOf(p).join(",") === stood ? 1 : 2));
      } else if (pickNo === 6 && now >= ready[6]) {                                        // Snipe: three ticks to aim
        ready[6] = now + 100; this.channel = now + 3;
        f.at(3, () => { if (npc.isRegistered?.() && npc.getHitpoints() > 0 && here(p) && f.inMind(p)) strike(f, npc, p, 2.25, 2.7, 0); });
      } else if (pickNo === 7 && now >= ready[7]) {                                        // Ricochet
        ready[7] = now + 17; gain(9);
        strike(f, npc, p, 0.75, 0.85);
        let found = 0;
        for (const q of mind) if (q !== p && Common.distance(f.localOf(q), at) <= 5 && found++ < 2) strike(f, npc, q, 0.75, 0.85);
        for (let i = Math.min(found, 2); i < 2; i++) strike(f, npc, p, 0.15, 0.2);
      } else {                                                                             // Piercing Shot
        gain(9);
        strike(f, npc, p, 0.45, 0.55); strike(f, npc, p, 0.45, 0.55);
        ready[6] = Math.max(now, ready[6] - 8);
      }
      this.nextAttack = now + e.attackEvery;
    },
  };
  return make(fight, d.npcs.erethdor, tile, lifePoints, "erethdor", { realm: "mind", walks: true, add });
}

/** A bleed from one of Erethdor's shots: `hits` hits, `every` ticks apart, while its victim stays in the mind. */
function bleed(fight, npc, player, hits, every, lifePointsOf) {
  let done = 0, next = fight.tick + every;
  fight.effects.push({
    process(f) {
      if (!npc.isRegistered?.() || npc.getHitpoints() <= 0 || !here(player) || !f.inMind(player)) return false;
      if (f.tick < next) return true;
      next = f.tick + every;
      const amount = Common.hp(lifePointsOf(done) * (Common.Nex().protectedStyle(player) === "ranged" ? data().phase3.erethdor.prayerFactor : 1));
      if (amount > 0) Common.Nex().damage(player, amount);
      return ++done < hits;
    },
  });
}

// ------------------------------------------------------------------ phase 4

/** Solak's conscience, kneeling in his own mind. Players cannot hurt it; Erethdor's manifestations can. */
const conscience = (fight, tile, lifePoints) => make(fight, data().npcs.conscience, tile, lifePoints, "conscience", { realm: "mind", size: 3 });

/** Life points off his conscience; at nothing Erethdor has him. */
function hurtConscience(fight, lifePoints) {
  const npc = fight.conscience;
  if (!npc?.isRegistered?.()) return;
  const left = npc.getHitpoints() - Common.hp(lifePoints);
  if (left > 0) { npc.setHitpoints(left); return; }
  npc.setHitpoints(1);
  fight.wipe();
}

/**
 * A manifestation of Erethdor. In the mind it wears down Solak's conscience (or shoots whoever attacks it); each of
 * its attacks is stronger than the one before. Killed there, it appears in the grove and shoots everyone it can reach.
 */
function manifestation(fight, tile, realm, attacks) {
  const d = data(), m = d.phase4.manifestation, physical = realm === "ground";
  const add = {
    physical, attacks, target: null, nextAttack: fight.tick + m.attackEvery,
    tick(f) {
      const npc = this.npc;
      if (!npc.isRegistered?.() || npc.getHitpoints() <= 0 || f.tick < this.nextAttack) return;
      this.nextAttack = f.tick + m.attackEvery;
      const damage = m.damage * (1 + this.attacks++ * d.softened.manifestations.growth) * (f.erethdorKilled ? m.weakerAfterErethdor : 1);
      const near = inReach(f, npc, 10), p = near.includes(this.target) ? this.target : null;
      npc.performAnimation(Common.Nex().animation(m.anim));
      if (p) { npc.setMobileInteraction?.(p); f.hit(npc, p, physical ? "ranged" : "magic", damage, { always: true, least: damage, prayerFactor: m.prayerFactor, delay: 1 }); }
      else if (!physical) hurtConscience(f, damage);
      else for (const q of near) f.hit(npc, q, "ranged", damage, { always: true, prayerFactor: m.prayerFactor, delay: 1 });
    },
  };
  return make(fight, d.npcs.manifestation, tile, m.lifePoints, "manifestation", { realm, walks: physical, add });
}

// ------------------------------------------------------------------ the hooks (called by Fight.Solak.js)

const zero = (hit) => { for (const part of hit.getHits()) part.setDamage(0); hit.updateTotalDamage(); };
const total = (hit) => hit.getHits().reduce((sum, part) => sum + part.getDamage(), 0);

/** A hit on one of them: only from its own realm; some cannot be hurt by players at all. */
function modifyHit(fight, npc, hit, attacker) {
  const own = npc.__solak, lines = data().lines;
  if (own.gone || own.kind === "conscience" || own.kind === "storm" || own.kind === "standing") { zero(hit); return; }
  if (attacker && fight.realmOf(attacker) !== own.realm) { zero(hit); attacker.sendMessage(own.kind === "erethdor" ? lines.erethdorMind : lines.notInArena); return; }
  if (total(hit) <= 0) return;
  if (own.kind === "rootling") own.add.due = Math.min(own.add.latest, own.add.due + 1);
  if ((own.kind === "manifestation" || own.kind === "erethdor") && attacker) own.add.target = attacker;
}

/** One of them reached nothing: what its death sets off happens now, once. */
function beforeDeath(fight, npc) {
  const own = npc.__solak;
  if (own.gone || own.fell) return;
  own.fell = true;
  fight.adds.delete(npc);
  if (own.kind === "limb") fight.limbDied();
  else if (own.kind === "core") fight.phaseTwo();
  else if (own.kind === "eruption") eruptionFell(fight, npc);
  else if (own.kind === "erethdor") { fight.erethdorKilled = true; fight.erethdorNpc = null; fight.phaseFour(); }
  else if (own.kind === "manifestation" && !own.add.physical) manifestation(fight, fight.localOf(npc), "ground", own.add.attacks);
}

/** The game finished its death. (Everything was done as it fell; this is for a death the game did not announce first.) */
function died(fight, npc) {
  if (!npc.__solak.fell && !npc.__solak.gone) beforeDeath(fight, npc);
}

module.exports = { make, remove, limb, core, rootlings, lasher, eruption, storm, erethdor, conscience, hurtConscience, manifestation, modifyHit, beforeDeath, died };
