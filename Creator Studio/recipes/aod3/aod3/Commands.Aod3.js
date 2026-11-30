/**
 * Developer commands for the RS3 Angel of Death (separate from the owner's ::aod, ::aod1 and ::aod2).
 *  ::aod3                  her RS3 arena. The Flowing energy stands in the middle: Investigate it and answer Yes.
 *  ::aod3start             the same as answering Yes.
 *  ::aod3phase <2|3|4>     (once she is fighting) her life to just under that stage's start: 70%, 60%, 20%.
 *  ::aod3ability <name>    one ability now: elements, orbs, smoke, pool, prison, freeze, traps, virus, dome.
 *  ::aod3hp <number>       her life to that number.
 *  ::aod3kill              her death now.
 *  ::aod3end               ends the fight and puts the Flowing energy back.
 *  ::aod3leave             out of the arena.
 */
const Common = require("./Common.Aod3");
const Arena = require("./Arena.Aod3");
const Fight = require("./Fight.Aod3");
const Abilities = require("./Abilities.Aod3");

const arg = (event) => (event.parts ?? [])[1];

/** The fight `player` is in, once she is fighting; else a message and null. */
function fighting(player) {
  const fight = Arena.arenaOf(player)?.fight;
  if (fight && !fight.stopped && fight.stage === "fighting" && fight.boss?.isRegistered?.()) return fight;
  player.sendMessage(Arena.arenaOf(player) ? "She is not fighting yet: Investigate the Flowing energy (or ::aod3start) and wait for her to land." : "Use ::aod3 first.");
  return null;
}

function aod3(event) {
  const { player } = event;
  Arena.open(player);
  player.sendMessage("Nex, Angel of Death (RS3). Investigate the Flowing energy in the middle to start. ::aod3leave to go.");
  return true;
}

function aod3start(event) {
  const { player } = event;
  const area = Arena.arenaOf(player);
  if (!area) { player.sendMessage("Use ::aod3 first."); return true; }
  if (area.fight && area.fight.stage !== "ended") { player.sendMessage("She is already here. ::aod3end first."); return true; }
  Arena.remove(area, area.shard); area.shard = null;
  Fight.start(area, player);
  return true;
}

function aod3phase(event) {
  const { player } = event;
  const fight = fighting(player);
  if (!fight) return true;
  const n = Number(arg(event));
  const share = { 2: Common.data.phases.praesul, 3: Common.data.phases.escalation, 4: Common.data.phases.lastStand }[n];
  if (share == null) { player.sendMessage("::aod3phase 2, 3 or 4"); return true; }
  fight.boss.setHitpoints(Math.max(1, Math.floor(Common.data.hitpoints * share) - 1));
  player.sendMessage(`Her life is just under ${Math.round(share * 100)}%. Stages come one at a time: stage ${n} begins when she is free.`);
  return true;
}

function aod3ability(event) {
  const { player } = event;
  const fight = fighting(player);
  if (!fight) return true;
  const ability = Abilities.BY_NAME[String(arg(event) ?? "").toLowerCase()];
  if (!ability) { player.sendMessage("::aod3ability " + Object.keys(Abilities.BY_NAME).join(" | ")); return true; }
  if (fight.busy) { player.sendMessage("She is in the middle of something. Try again in a few seconds."); return true; }
  ability(fight);
  return true;
}

function aod3hp(event) {
  const { player } = event;
  const fight = fighting(player);
  if (!fight) return true;
  const n = Math.floor(Number(arg(event)));
  if (!(n >= 1)) { player.sendMessage("::aod3hp <number>"); return true; }
  fight.boss.setHitpoints(Math.min(Common.data.hitpoints, n));
  return true;
}

function aod3kill(event) {
  const { player } = event;
  const fight = fighting(player);
  if (!fight) return true;
  fight.shielded = false;
  Common.Nex().damage(fight.boss, fight.boss.getHitpoints());
  return true;
}

function aod3end(event) {
  const { player } = event;
  const area = Arena.arenaOf(player);
  if (!area) { player.sendMessage("Use ::aod3 first."); return true; }
  area.fight?.end(false);
  Arena.remove(area, area.shard); area.shard = null;
  Arena.placeEnergy(area);
  player.sendMessage("Fight ended. The Flowing energy is back in the middle.");
  return true;
}

function aod3leave(event) {
  const { player } = event;
  if (!Arena.arenaOf(player)) { player.sendMessage("You are not in the ::aod3 arena."); return true; }
  Arena.leave(player);
  return true;
}

module.exports = { aod3, aod3start, aod3phase, aod3ability, aod3hp, aod3kill, aod3end, aod3leave };
