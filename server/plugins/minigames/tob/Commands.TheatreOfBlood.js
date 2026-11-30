"use strict";

/** Developer commands for testing the Theatre of Blood. */

const Shared = require("./Shared.TheatreOfBlood");
const Raid = require("./RaidState.TheatreOfBlood");

/** ::tob - to Ver Sinhaza, by the notice board. */
function toVerSinhaza({ player }) {
  player.moveTo(Shared.loc({ x: 3667, y: 3219, z: 0 }));
  return true;
}

/** ::tobcomplete - completes the room your party has reached. */
function completeRoom({ player }) {
  const raid = Raid.raidOf(player);
  if (!raid?.room) {
    player.sendMessage("You're not in the Theatre of Blood.");
    return true;
  }
  raid.room.start();
  raid.room.complete();
  return true;
}

/** ::tobphase - the room your party is in skips to its boss's next phase (Room.skipPhase), for testing. */
function skipPhase({ player }) {
  const room = Raid.raidOf(player)?.room;
  if (!room) {
    player.sendMessage("You're not in the Theatre of Blood.");
    return true;
  }
  if (!room.isStarted()) {
    player.sendMessage("Start the fight first.");
    return true;
  }
  player.sendMessage(room.skipPhase?.() ?? "This room has no phases to skip.");
  return true;
}

/** ::tobkillboss - the room's boss dead at once, every phase skipped (Room.killBoss), for testing. */
function killBoss({ player }) {
  const room = Raid.raidOf(player)?.room;
  if (!room) {
    player.sendMessage("You're not in the Theatre of Blood.");
    return true;
  }
  if (!room.isStarted()) {
    player.sendMessage("Start the fight first.");
    return true;
  }
  if (room.isCompleted()) {
    player.sendMessage("This room's boss is already beaten.");
    return true;
  }
  player.sendMessage(room.killBoss?.() ?? "This room has no boss to kill.");
  return true;
}

/** Ticks after ::tobroom enters the theatre for you before it moves the party on (your arrival done first). */
const ENTER_THEN_JUMP_TICKS = 6;

/**
 * ::tobroom <MAIDEN|BLOAT|NYLOCAS|SOTETSEG|XARPUS|VERZIK|REWARDS> - moves your party to a room; outside the
 * theatre it enters with your bot team first.
 */
function jumpToRoom({ player, parts }) {
  const raid = Raid.raidOf(player);
  const key = String(parts?.[1] ?? "").toUpperCase();
  if (!Shared.ROOMS[key]) {
    player.sendMessage(`Use ::tobroom <${Shared.ROOM_ORDER.join("|")}>.`);
    return true;
  }
  // Not in the theatre yet (kofi): in with the bot team first (::tobenter), then on to the room once you're
  // inside - moved there in the same tick, the entry's own arrival landed after and put you back at the Maiden.
  if (!raid) {
    enterTheatre({ player });
    if (!Raid.raidOf(player)) return true;
    Shared.later(player, ENTER_THEN_JUMP_TICKS, () => jumpToRoom({ player, parts }));
    return true;
  }
  // Straight to the vault (::tobloot, ::tobroom REWARDS) skips the raid, so it brings ::tobmaxpoints with it (kofi):
  // everyone on full points and a certain purple. A raid played through keeps its own points.
  if (key === "REWARDS" && !raid.maxPoints) {
    raid.maxPoints = true;
    player.sendMessage("Skipping to the loot: everyone gets the most points, and a purple is certain.");
  }
  const room = raid.buildRoom(key);
  // A bot team follows on its own, each a few ticks apart as through the passage (Bots: Team.nextRoom).
  for (const member of raid.players) if (!member.__tobTeamBot) raid.follow(member);
  player.sendMessage(`Your party moves to ${room.def.name}.`);
  return true;
}

/** ::tobloot - straight to Verzik's vault, as ::tobroom REWARDS: your bot team with you, entering first if outside. */
function toVault({ player }) {
  return jumpToRoom({ player, parts: ["tobroom", "REWARDS"] });
}

/** ::tobenter - a party of your own, the raid begun and you inside, with no lobby (testing the bots). */
function enterTheatre({ player }) {
  const Parties = require("./Parties.TheatreOfBlood");
  if (Raid.raidOf(player)) {
    player.sendMessage("You're already in the Theatre of Blood.");
    return true;
  }
  if (!Parties.partyOf(player)) Parties.create(player);
  const raid = Raid.begin(player);
  if (!raid) {
    player.sendMessage("Couldn't start a raid.");
    return true;
  }
  raid.enter(player);
  return true;
}

/** ::tobcross - through the room's barrier into its fight, as its Pass does (the Maiden's at x 3185). */
function crossBarrier({ player }) {
  const raid = Raid.raidOf(player);
  const room = raid?.room;
  if (!room || raid.member(player).roomKey !== room.key || raid.member(player).inFight) {
    player.sendMessage("Use ::tobcross in a room of the Theatre of Blood, before its fight.");
    return true;
  }
  // From the barrier's east side, as a player who walked up to it (the jail and the bots use that tile).
  const at = Shared.tileOf(player);
  player.moveTo(Shared.loc({ x: 3186, y: 4446, z: at.z }));
  room.enterFight(player, { x: 3185, y: 4446, face: 1 });
  player.moveTo(Shared.loc({ x: 3184, y: 4446, z: at.z }));
  return true;
}

/**
 * Kills one of your raid's bots (named, or one at random) with a hit of all its hitpoints, so it dies as
 * anyone does there (the jail, then back after the fight) - for testing the bots' deaths (kofi).
 */
function killBot({ player, parts }) {
  const raid = Raid.raidOf(player);
  if (!raid) {
    player.sendMessage("Use ::tobkillbot in the Theatre of Blood with your bot team.");
    return true;
  }
  const wanted = parts.slice(1).join(" ").toLowerCase();
  // Not one already dead: the jail gives back their hitpoints.
  const bots = raid.players.filter((other) => other !== player && other.isPlayerBot?.() && other.getHitpoints() > 0 && !raid.member(other).jailed);
  const bot = wanted ? bots.find((other) => other.getUsername().toLowerCase() === wanted) : bots[Math.floor(Math.random() * bots.length)];
  if (!bot) {
    player.sendMessage(wanted ? `No bot called ${wanted} alive in your raid.` : "No bot alive in your raid.");
    return true;
  }
  const { HitDamage, HitMask } = Shared.core();
  bot.getCombat().getHitQueue().addPendingDamage([new HitDamage(bot.getHitpoints(), HitMask.RED)]);
  player.sendMessage(`Killing ${bot.getUsername()}.`);
  return true;
}

/**
 * ::tobmaxpoints - for testing the loot (kofi): everyone in your raid keeps the most points a raid gives, room
 * after room to the vault, whatever the damage or deaths, and the vault's purple is certain (yours or a bot's).
 */
function maxPoints({ player }) {
  const raid = Raid.raidOf(player);
  if (!raid) {
    player.sendMessage("Use ::tobmaxpoints in the Theatre of Blood (at the Maiden, before the raid's loot).");
    return true;
  }
  raid.maxPoints = true;
  player.sendMessage("Everyone in this raid now has the most points, kept to the vault, and a purple is certain.");
  return true;
}

module.exports = function registerTheatreCommands(api) {
  const { DEVELOPER } = api.core.PlayerRights;
  api.registerCommand("tob", toVerSinhaza, DEVELOPER, "To Ver Sinhaza, by the Theatre of Blood notice board");
  api.registerCommand("tobcomplete", completeRoom, DEVELOPER, "Completes the Theatre of Blood room your party has reached");
  api.registerCommand("tobkillboss", killBoss, DEVELOPER, "Kills the Theatre room's boss at once, every phase skipped (::tobphase skips one phase)");
  api.registerCommand("tobphase", skipPhase, DEVELOPER, "Skips the Theatre room's boss to its next phase (Maiden's crab waves, Vasilias, Sotetseg's mazes, Xarpus, Verzik)");
  api.registerCommand("tobroom", jumpToRoom, DEVELOPER, "Moves your party to a Theatre room (entering with your bot team first if you're not inside): ::tobroom MAIDEN|BLOAT|NYLOCAS|SOTETSEG|XARPUS|VERZIK|REWARDS");
  api.registerCommand("tobloot", toVault, DEVELOPER, "Moves your party straight to Verzik's vault (the loot room), entering with your bot team first if you're not inside");
  api.registerCommand("tobenter", enterTheatre, DEVELOPER, "Straight into the Theatre of Blood with your bot team (no lobby)");
  api.registerCommand("tobcross", crossBarrier, DEVELOPER, "Through the Theatre room's barrier into its fight");
  api.registerCommand("tobmaxpoints", maxPoints, DEVELOPER, "Testing the loot: everyone in your raid keeps the most points to the vault, and a purple is certain");
  api.registerCommand("tobkillbot", killBot, DEVELOPER, "Kill one of your raid's bots to test a death: ::tobkillbot [name] (random if none)");
};
module.exports.enterTheatre = enterTheatre;
