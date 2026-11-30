/**
 * Developer commands for Solak (::solak).
 *  ::solak                 his arena. Solak stands in the middle: Talk to him (or Quick start) to begin.
 *  ::solakstart            the same as Quick start.
 *  ::solakphase <2|3|4>    (once he is fighting) straight to that phase, as if the one before had been won.
 *  ::solakspecial <name>   one special now: seed, rootlings, roots, arrow, bombs, linked, limbs, animabombs, rain,
 *                          crush, leak, siphon, burst.
 *  ::solakhp <number>      his life to that number.
 *  ::solakkill             his end now (phase 4 first, if he is not there yet).
 *  ::solakmind             into Solak's mind, or back out, without asking Merethiel.
 *  ::solakblight <number>  your blight stacks.
 *  ::solakanim [RS3 id]    plays one of his 32 RS3 animations on him; without an id, the list and what is known of each.
 *  ::solakend              ends the fight; Solak waits again.
 *  ::solakleave            out of the arena.
 */
const Common = require("./Common.Solak");
const Arena = require("./Arena.Solak");
const Fight = require("./Fight.Solak");
const Specials = require("./Specials.Solak");
const Actors = require("./Actors.Solak");

const arg = (event) => (event.parts ?? [])[1];

/** The fight `player` is in, once he is fighting; else a message and null. */
function fighting(player) {
  const fight = Arena.arenaOf(player)?.fight;
  if (fight && !fight.stopped && fight.stage === "fighting" && fight.boss?.isRegistered?.()) return fight;
  player.sendMessage(Arena.arenaOf(player) ? "He is not fighting: Talk to Solak (or ::solakstart) first." : "Use ::solak first.");
  return null;
}

function solak(event) {
  const { player } = event;
  Arena.open(player);
  player.sendMessage("Solak, Guardian of the Grove (RS3). Talk to him, or Quick start, to begin. ::solakleave to go.");
  return true;
}

function solakstart(event) {
  const { player } = event;
  const area = Arena.arenaOf(player);
  if (!area) { player.sendMessage("Use ::solak first."); return true; }
  if (area.fight && area.fight.stage !== "ended") { player.sendMessage("He is already fighting. ::solakend first."); return true; }
  Fight.start(area, player);
  return true;
}

/** Straight to phase `n`, one phase at a time, each as if it had been won. */
function skipTo(fight, n) {
  const d = Common.data, max = fight.maxHitpoints, boss = fight.boss;
  const lifeUnder = (share) => boss.setHitpoints(Math.max(1, Math.min(boss.getHitpoints(), Math.floor(max * share))));
  if (n >= 2 && fight.phase < 2) {
    for (const npc of [...fight.adds]) Actors.remove(fight, npc);
    fight.events = [];
    fight.sweep();
    fight.unroot();
    lifeUnder(d.solak.damageKept.phase1);
    fight.phaseTwo();
  }
  if (n >= 3 && fight.phase < 3) {
    for (const npc of [...fight.adds]) if (npc.__solak?.kind === "eruption" || npc.__solak?.kind === "lasher") Actors.remove(fight, npc);
    fight.events = [];
    fight.sweep();
    fight.eruptions = 4;
    fight.corruption = 0;
    fight.untargetable = false;
    lifeUnder(d.solak.damageKept.phase2);
    fight.phaseThree();
  }
  if (n >= 4 && fight.phase < 4) {
    lifeUnder(d.solak.damageKept.phase3);
    fight.phaseFour();
  }
}

function solakphase(event) {
  const { player } = event;
  const fight = fighting(player);
  if (!fight) return true;
  const n = Number(arg(event));
  if (![2, 3, 4].includes(n)) { player.sendMessage("::solakphase 2, 3 or 4"); return true; }
  if (fight.phase >= n) { player.sendMessage(`He is in phase ${fight.phase} already. ::solakend and start again to go back.`); return true; }
  skipTo(fight, n);
  player.sendMessage(`Phase ${fight.phase}.`);
  return true;
}

function solakspecial(event) {
  const { player } = event;
  const fight = fighting(player);
  if (!fight) return true;
  const special = Specials.BY_NAME[String(arg(event) ?? "").toLowerCase()];
  if (!special) { player.sendMessage("::solakspecial " + Object.keys(Specials.BY_NAME).join(" | ")); return true; }
  special(fight);
  return true;
}

function solakhp(event) {
  const { player } = event;
  const fight = fighting(player);
  if (!fight) return true;
  const n = Math.floor(Number(arg(event)));
  if (!(n >= 1)) { player.sendMessage("::solakhp <number>"); return true; }
  fight.boss.setHitpoints(Math.min(fight.maxHitpoints, n));
  return true;
}

function solakkill(event) {
  const { player } = event;
  const fight = fighting(player);
  if (!fight) return true;
  skipTo(fight, 4);
  fight.untargetable = false;
  fight.busyUntil = 0;
  Common.Nex().damage(fight.boss, fight.boss.getHitpoints());
  return true;
}

function solakmind(event) {
  const { player } = event;
  const fight = fighting(player);
  if (!fight) return true;
  if (fight.inMind(player)) fight.exitMind(player);
  else { fight.mind.set(player, fight.tick); player.moveTo(fight.area.local(Common.data.tiles.mindEnter, "mind")); }
  return true;
}

function solakblight(event) {
  const { player } = event;
  const fight = fighting(player);
  if (!fight) return true;
  const n = Math.floor(Number(arg(event)));
  if (!(n >= 0)) { player.sendMessage(`You carry ${fight.blightOf(player)} blight. ::solakblight <number> sets it.`); return true; }
  fight.setBlight(player, n);
  player.sendMessage(`You carry ${n} blight.`);
  return true;
}

/** What is known of each of his RS3 animations, for the list. */
function animations() {
  const a = Common.data.anims, out = [];
  const known = { stand: "31737 his stand", turn: "31738 his turn", walk: "31739 his walk", freedStand: "31743 the freed Solak's stand", auto: "31763 melee auto", conscienceStand: "31768 his conscience's stand", rootedStand: "31774 the rooted stand", leak: "31797 Blight Leak", phaseFour: "31848 the phase-4 change" };
  for (const [key, text] of Object.entries(known)) out.push([+text.slice(0, 5), a[key], text.slice(6)]);
  for (const [rs3, id] of Object.entries(a.unknown)) out.push([+rs3, id, "use not known"]);
  return out.sort((x, y) => x[0] - y[0]);
}

function solakanim(event) {
  const { player } = event;
  const area = Arena.arenaOf(player);
  if (!area) { player.sendMessage("Use ::solak first."); return true; }
  const list = animations(), wanted = Number(arg(event));
  if (!wanted) {
    player.sendMessage("His 32 RS3 animations (::solakanim <RS3 id> plays one on him):");
    for (let i = 0; i < list.length; i += 4) player.sendMessage(list.slice(i, i + 4).map(([rs3, , what]) => `${rs3} ${what}`).join("; "));
    return true;
  }
  const row = list.find(([rs3, id]) => rs3 === wanted || id === wanted);
  if (!row) { player.sendMessage(`${wanted} is not one of his animations. ::solakanim lists them.`); return true; }
  const npc = area.fight?.boss?.isRegistered?.() ? area.fight.boss : area.before;
  if (!npc?.isRegistered?.()) { player.sendMessage("Solak is not standing here."); return true; }
  npc.performAnimation(Common.Nex().animation(row[1]));
  player.sendMessage(`RS3 ${row[0]} (${row[2]}), game animation ${row[1]}.`);
  return true;
}

function solakend(event) {
  const { player } = event;
  const area = Arena.arenaOf(player);
  if (!area) { player.sendMessage("Use ::solak first."); return true; }
  if (area.fight) area.fight.end(false); else Arena.standBefore(area);
  player.sendMessage("Fight ended. Solak waits in the middle again.");
  return true;
}

function solakleave(event) {
  const { player } = event;
  if (!Arena.arenaOf(player)) { player.sendMessage("You are not in the ::solak arena."); return true; }
  Arena.leave(player);
  return true;
}

module.exports = { solak, solakstart, solakphase, solakspecial, solakhp, solakkill, solakmind, solakblight, solakanim, solakend, solakleave, skipTo, animations };
