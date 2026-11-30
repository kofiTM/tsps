"use strict";

/**
 * Server custom (kofi, 2026-11-07): the Chambers of Xeric bots' play in each combat room (claude/cox-bots-plan.md, step 2).
 * Each tick, for a bot in its owner's room: the room's target for it, the style to hit it with (its whole switch on,
 * Gear.wearStyle - the Tombs' kits), the protection prayer and its offensive one. Nothing to fight: false, and it keeps
 * near its owner (Bots.ChambersOfXeric follow).
 *
 * Per room (Wiki, Chambers of Xeric/Strategies, as the plan):
 * - Tekton: melee only (immune to Ranged, a fifth from Magic); Protect from Melee; nothing while he's at the anvil.
 * - Muttadiles: the small one first, then the large once he's out, everyone with Ranged (the Wiki's style for them:
 *   no Ranged defence, and out of their bite); Protect from Missiles.
 * - Vanguards: each hit with its weakness, by their defences (Monsters.ChambersOfXeric, the Wiki's): the melee one with
 *   Magic (its Ranged defence is 400), the ranged one with melee (its Magic defence is 400), the magic one with Ranged
 *   (its crush defence is 400); kept within the room's reset band of each other (VanguardRoom.unbalanced: a third /
 *   40% of their hitpoints); Protect from Missiles.
 * - Vasa: Protect from Magic through his special (those beside him take nothing with it); while he siphons a crystal,
 *   the crystal with melee (immune to Ranged, a third from Magic); walking, Vasa himself at range; Protect from Missiles.
 * - Mystics: the nearest, with Ranged (the Wiki's style for them); Protect from Magic.
 * - Shamans: the nearest not mid-jump (never their spawn), with Ranged (no Ranged defence; melee stood the bots in
 *   their bites, on brews the whole fight - logs/cox-bots.log); Protect from Missiles.
 * - Guardians: a dragon pickaxe (only pickaxes hurt them); Protect from Melee; their set back on after.
 * - Vespula: flying, only Ranged/Magic (mage at range, the rest Ranged); landed, the portal with melee (never while she
 *   flies - hitting it then enrages her); Protect from Missiles.
 * - Ice demon: Magic once thawed (the owner lights the braziers for now); Protect from Magic.
 * - Tightrope (Deathly mage and ranger): the rangers first under Protect from Missiles (their max hit is 70 to the
 *   mages' 22), then the mages under Protect from Magic.
 * - Scavengers: left alone (they never stop coming - a pass-through room).
 */

const Gear = require("../toa/Gear.TombsOfAmascut");
const Kits = require("../toa/BotKits.TombsOfAmascut");

let core = null;
let note = () => {};

function init(pluginCore, log) {
  core = pluginCore;
  note = log;
}

const PRAY = { melee: "PROTECT_FROM_MELEE", missiles: "PROTECT_FROM_MISSILES", magic: "PROTECT_FROM_MAGIC" };
/** Brew below these hitpoints (kofi 22:03: a share of the max read wrong - brews every 2 ticks at 66), a sanfew below this prayer; ticks between doses. */
const EAT_AT = 55;
const PRAY_AT = 30;
const CONSUME_TICKS = 3;
const STATUS_EVERY = 10;

const VANGUARD = { MELEE: 7527, RANGED: 7528, MAGIC: 7529 };
/** By their defences (Monsters.ChambersOfXeric): melee 150s / Magic 20 / Ranged 400; ranged 55-100 / 400 / 300; magic 315-400 / 110 / 50. */
const VANGUARD_WEAK = { [VANGUARD.MELEE]: "mage", [VANGUARD.RANGED]: "melee", [VANGUARD.MAGIC]: "range" };
const MUTTADILE_LARGE = 7563;
/** Tekton's form at his anvil: no damage taken (TektonRoom.modifyHit). */
const TEKTON_ANVIL = 7545;
const TIGHTROPE = { RANGER: 7559, MAGE: 7560 };

function alive(npc) {
  return !!npc && npc.isRegistered?.() !== false && npc.getHitpoints() > 0;
}

function formOf(npc) {
  const form = npc.getNpcTransformationId?.() ?? -1;
  return form > 0 ? form : npc.getId();
}

function distance(a, b) {
  return a.getLocation().getDistance(b.getLocation());
}

function nearest(bot, npcs) {
  return npcs.filter(alive).sort((a, b) => distance(bot, a) - distance(bot, b))[0] ?? null;
}

function roleStyle(bot) {
  return Kits.ROLE_STYLE[bot.__coxRole] ?? "range";
}

/** Ranged for those who don't fight with Magic (Vasa, Vespula, the Tightrope's guards). */
function rangedStyle(bot) {
  return roleStyle(bot) === "mage" ? "mage" : "range";
}

function pray(bot, names) {
  const { PrayerHandler, Skill } = core;
  if (bot.getSkillManager().getCurrentLevel(Skill.PRAYER) <= 0) return;
  for (const name of names) {
    const prayer = PrayerHandler[name];
    if (prayer != null && !PrayerHandler.isActivated(bot, prayer)) PrayerHandler.activatePrayerPrayerId(bot, prayer);
  }
}

function slotOf(bot, id) {
  const items = bot.getInventory().getItems();
  for (let slot = 0; slot < items.length; slot++) if (items[slot]?.getId?.() === id) return slot;
  return -1;
}

/** A dose of the first potion it has of `prefix` (1 dose up to 4), as a click on it. */
function sip(bot, prefix) {
  for (const dose of [1, 2, 3, 4]) {
    const id = core.ItemIdentifiers[`${prefix}_${dose}_`];
    if (!Number.isInteger(id)) continue;
    const slot = slotOf(bot, id);
    if (slot < 0) continue;
    core.ItemActionPacketListener.handleAction(bot, core.Inventory.INTERFACE_ID, id, slot, 1);
    return true;
  }
  return false;
}

function consume(team, bot) {
  if (team.tick < (bot.__coxConsumeAt ?? 0)) return;
  const { Skill } = core;
  const skills = bot.getSkillManager();
  const hp = bot.getHitpoints();
  if (hp < EAT_AT && sip(bot, "SARADOMIN_BREW")) {
    bot.__coxConsumeAt = team.tick + CONSUME_TICKS;
    note(`  ${bot.getUsername()}: hp ${bot.getHitpoints()} - a brew`);
    return;
  }
  // A sanfew (the Tombs' kits), else a super restore (the scyther's King kit).
  if (skills.getCurrentLevel(Skill.PRAYER) < PRAY_AT && (sip(bot, "SANFEW_SERUM") || sip(bot, "SUPER_RESTORE"))) {
    bot.__coxConsumeAt = team.tick + CONSUME_TICKS;
    note(`  ${bot.getUsername()}: low prayer - a sanfew`);
  }
}

function attack(bot, npc) {
  if (bot.getCombat().getTarget?.() !== npc) bot.getCombat().attack(npc);
}

function stopAttacking(bot) {
  if (bot.getCombat().getTarget?.()) bot.getCombat().reset();
}

// ------------------------------------------------------------------ each room: { target, style, protect } or null

function tekton(room) {
  if (!alive(room.tekton) || room.state === "anvil" || room.state === "dead" || formOf(room.tekton) === TEKTON_ANVIL) return { protect: alive(room.tekton) ? "melee" : null };
  return { target: room.tekton, style: "melee", protect: "melee" };
}

function muttadiles(room) {
  const protect = "missiles";
  if (alive(room.small)) return { target: room.small, style: "range", protect };
  if (alive(room.large) && formOf(room.large) === MUTTADILE_LARGE) return { target: room.large, style: "range", protect };
  return alive(room.large) ? { protect } : null;
}

/** Vanguards: its weakness' one, never pushing one so far below the others that they reset. */
function vanguards(room, bot) {
  if (room.stage !== "fighting") return room.stage === "buried" ? null : { protect: "missiles" };
  const living = (room.living?.() ?? room.vanguards).filter(alive).filter((npc) => !npc.__coxShell);
  if (!living.length) return null;
  const limit = (room.raid.scale >= 5 ? 1 / 3 : 0.4) * Math.max(...living.map((npc) => npc.getMaxHitpoints()));
  const allowed = living.filter((npc) => {
    const others = living.filter((other) => other !== npc);
    if (!others.length) return true;
    return Math.max(...others.map((other) => other.getHitpoints())) - npc.getHitpoints() < limit * 0.6;
  });
  const choices = allowed.length ? allowed : living;
  const mine = choices.find((npc) => VANGUARD_WEAK[npc.__coxForm ?? formOf(npc)] === roleStyle(bot));
  const target = mine ?? choices.sort((a, b) => b.getHitpoints() - a.getHitpoints())[0];
  return { target, style: VANGUARD_WEAK[target.__coxForm ?? formOf(target)] ?? roleStyle(bot), protect: "missiles" };
}

function vasa(room, bot) {
  if (room.state === "asleep" || room.state === "dead") return null;
  if (room.state === "waking" || room.state === "special") return { protect: "magic" };
  if (room.state === "siphoning") {
    const crystal = room.crystals?.[room.current];
    if (alive(crystal)) return { target: crystal, style: "melee", protect: "missiles" };
    return { protect: "missiles" };
  }
  if (alive(room.vasa)) return { target: room.vasa, style: rangedStyle(bot), protect: "missiles" };
  return null;
}

function mystics(room, bot) {
  const target = nearest(bot, room.mystics ?? []);
  return target ? { target, style: "range", protect: "magic" } : null;
}

function shamans(room, bot) {
  const living = (room.living?.() ?? room.shamans ?? []).filter((npc) => !npc.__coxJumping);
  const target = nearest(bot, living);
  if (target) return { target, style: "range", protect: "missiles" };
  return (room.shamans ?? []).some(alive) ? { protect: "missiles" } : null;
}

function guardians(room, bot) {
  const target = nearest(bot, (room.living?.() ?? room.guardians ?? []).filter((npc) => !npc.__coxCrumbled));
  return target ? { target, style: "pickaxe", protect: "melee" } : null;
}

function vespula(room, bot) {
  if (room.completed) return null;
  const landed = (room.landedUntil ?? 0) > room.raid.ticks;
  if (landed && alive(room.portal)) return { target: room.portal, style: "melee", protect: "missiles" };
  if (alive(room.vespula)) return { target: room.vespula, style: rangedStyle(bot), protect: "missiles" };
  return null;
}

function iceDemon(room) {
  if (room.stage !== "fighting" || !alive(room.demon)) return room.stage === "dead" ? null : { protect: room.stage === "thawing" ? "magic" : null };
  return { target: room.demon, style: "mage", protect: "magic" };
}

function tightrope(room, bot) {
  const guards = (room.guards ?? []).filter(alive);
  const ranger = nearest(bot, guards.filter((npc) => npc.getId() === TIGHTROPE.RANGER));
  if (ranger) return { target: ranger, style: rangedStyle(bot), protect: "missiles" };
  const mage = nearest(bot, guards);
  return mage ? { target: mage, style: rangedStyle(bot), protect: "magic" } : null;
}

function scavengers(room, bot) {
  const target = nearest(bot, room.beasts ?? []);
  return target ? { target, style: roleStyle(bot), protect: "melee" } : null;
}

const ROOMS = {
  TEKTON: tekton,
  MUTTADILES: muttadiles,
  VANGUARD: vanguards,
  VASA_NISTIRIO: vasa,
  DARK_ALTAR_ROOM: mystics,
  LIZARDMEN_SHAMAN: shamans,
  GUARDIANS: guardians,
  VESPULA: vespula,
  ICE_DEMON: iceDemon,
  DEATHLY_ROOM: tightrope,
  // The scavengers aren't fought (kofi 22:03): the room never empties (one replaces each that dies, Scavengers'
  // capture), so the bots walk through with their owner, only hitting back at one that goes for them.
};

/** Its switch for `style`: the dragon pickaxe in hand for the Guardians, else its whole set. */
function wearFor(bot, style) {
  if (style === "pickaxe") {
    Gear.wear(bot, ["DRAGON_PICKAXE"]);
    bot.__coxPickaxe = true;
    return;
  }
  bot.__coxPickaxe = false;
  Gear.wearStyle(bot, style);
}

/** Back to its own set and prayers off - between fights. */
function standDown(bot) {
  if (bot.__coxFighting) {
    bot.__coxFighting = false;
    stopAttacking(bot);
    core.PrayerHandler.deactivatePrayers(bot);
  }
  if (bot.__coxPickaxe || (bot.__toaStyle && bot.__toaStyle !== roleStyle(bot))) wearFor(bot, roleStyle(bot));
}

/** One bot's tick in its room: true while the room has it busy (fighting, or praying against what's coming). */
function tick(team, room, bot) {
  const plan = room ? ROOMS[room.key]?.(room, bot) : null;
  if (!plan) {
    standDown(bot);
    return false;
  }
  const prayers = [];
  if (plan.protect) prayers.push(PRAY[plan.protect]);
  if (plan.target) {
    wearFor(bot, plan.style);
    prayers.push(Gear.offensivePrayer(bot, plan.style === "pickaxe" ? "melee" : plan.style));
  }
  if (prayers.length) {
    pray(bot, prayers);
    bot.__coxFighting = true;
  }
  if (!plan.target) {
    stopAttacking(bot);
    return false;
  }
  attack(bot, plan.target);
  if (team.tick % STATUS_EVERY === 0) {
    note(`  ${room.key} ${bot.getUsername()}: ${plan.style} on ${plan.target.getDefinition?.()?.getName?.() ?? formOf(plan.target)} `
      + `(${plan.target.getHitpoints()} hp), praying ${plan.protect ?? "nothing"}, hp ${bot.getHitpoints()}`);
  }
  return true;
}

module.exports = { init, tick, ROOMS, consume };
