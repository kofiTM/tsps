"use strict";

const Shared = require("./Shared.ChambersOfXeric");
const Raid = require("./RaidState.ChambersOfXeric");

/** ::cox - to Mount Quidamortem, by the recruiting board. */
function toMount({ player }) {
  player.moveTo(Shared.loc({ x: 1234, y: 3566 }));
  return true;
}

/** ::coxlayout - the raid's layout and the room you are in. */
function showLayout({ player }) {
  const raid = Raid.raidOf(player);
  if (!raid?.map) {
    player.sendMessage("You are not in a raid.");
    return true;
  }
  player.sendMessage(`Layout: ${raid.layout.challenge ? "Challenge Mode" : raid.layout.pattern}`);
  raid.layout.floors.forEach((floor, index) => {
    player.sendMessage(`Floor ${index + 1}: ${floor.map((chunk) => chunk.room).join(", ")}`);
  });
  const corners = raid.rooms.filter((entry) => entry.record.gridX !== undefined)
    .map((entry) => `${entry.record.index}:${entry.key}@${raid.map.getBaseX() + entry.record.gridX * 32},${raid.map.getBaseY() + entry.record.gridY * 32},${entry.record.plane}`);
  player.sendMessage(`Rooms: ${corners.join(" ")}`);
  const room = raid.roomAt(player.getLocation());
  player.sendMessage(`You are in: ${room ? `${room.key} (version ${room.record.variant}, turned ${room.record.rotation})` : "no room"}`);
  return true;
}

/** ::coxpoints <amount> - gives you points in your raid. */
function givePoints({ player, parts }) {
  const raid = Raid.raidOf(player);
  const amount = Math.trunc(Number(parts?.[1]));
  if (!raid || !(amount > 0)) {
    player.sendMessage("Use ::coxpoints <amount> inside a started raid.");
    return true;
  }
  raid.addPoints(player, amount);
  return true;
}

/** ::coxnext - to the next floor's start (or the Olm's chamber). */
function nextFloor({ player }) {
  const raid = Raid.raidOf(player);
  if (!raid?.map) return true;
  const plane = player.getLocation().getZ();
  const end = raid.rooms.find((room) => room.key === "FLOOR_END_DOWNSTAIRS" && room.record.plane === plane);
  raid.devAssisted = true;
  if (end?.record.bound) player.moveTo(raid.map.landing(end.record.bound));
  return true;
}

// ------------------------------------------------------------------ testing (kofi 22:14: the rotten potato's Chambers menu)

/** ::coxenter [5|3|2] - straight into a raid of your own with a bot team (Bots.ChambersOfXeric). */
function enterWithBots({ player, parts }) {
  if (Raid.raidOf(player)) {
    player.sendMessage("You're already in a raid.");
    return true;
  }
  const count = Math.trunc(Number(parts?.[1])) || 5;
  require("./Bots.ChambersOfXeric").enterWithBots(player, count);
  return true;
}

/** The raid started (as the leader's "Begin the raid."), for the skips. */
function started(player) {
  const raid = Raid.raidOf(player);
  if (!raid?.map) {
    player.sendMessage("You are not in a raid.");
    return null;
  }
  if (raid.stage === Raid.STAGE.WAITING) raid.start();
  return raid;
}

/** The Olm's chamber, outside its barrier (cache tile 3232,5726), or inside it (3232,5735). */
function olmTile(raid, inside) {
  const olm = raid.olmRoom;
  if (!olm) return null;
  return raid.map.landing(olm.t(3232, inside ? 5735 : 5726));
}

/** ::coxolm - to the Great Olm's barrier (your bots come with you). */
function toOlm({ player }) {
  const raid = started(player);
  if (!raid) return true;
  const tile = olmTile(raid, false);
  if (!tile) {
    player.sendMessage("This raid has no Olm chamber.");
    return true;
  }
  player.moveTo(tile);
  player.sendMessage("To the Great Olm.");
  return true;
}

/** ::coxkillroom - kills what's fighting in the room you're in (the Olm: its death, as the head's). */
function killRoom({ player }) {
  const raid = started(player);
  if (!raid) return true;
  const room = raid.roomAt(player.getLocation());
  if (!room) {
    player.sendMessage("You're not in a room.");
    return true;
  }
  if (room === raid.olmRoom) {
    room.risen = true;
    room.defeated();
    return true;
  }
  // The large muttadile takes nothing submerged: up first, or it never dies and the way on stays shut (kofi 00:28).
  if (room.key === "MUTTADILES" && room.largeState === "submerged") room.largeState = "out";
  let killed = 0;
  for (const npc of [...room.npcs]) {
    if (!npc.isRegistered?.() || npc.getHitpoints() <= 0) continue;
    Shared.damage(npc, npc.getHitpoints());
    killed++;
  }
  player.sendMessage(`${killed} killed in ${room.key}.`);
  return true;
}

/**
 * ::coxloot - the raid done and on to the ancient chest, a purple guaranteed (kofi, as the Tombs' skip): the
 * forced purple already picked for a bot stays, else it's yours.
 */
function skipToLoot({ player }) {
  const raid = started(player);
  if (!raid) return true;
  const tile = olmTile(raid, true);
  if (!tile) {
    player.sendMessage("This raid has no Olm chamber.");
    return true;
  }
  raid.forcedLoot = raid.forcedLoot ?? { player, unique: true };
  player.moveTo(tile);
  const olm = raid.olmRoom;
  olm.risen = true;
  Shared.later(raid, 2, () => {
    if (!raid.completed && !raid.destroyed) olm.defeated();
  });
  player.sendMessage("The Great Olm falls - to the ancient chest.");
  return true;
}

/** ::coxclear - completes the room you are in: a puzzle's own ending, or its monsters go and its exit opens. */
function clearRoom({ player }) {
  const raid = Raid.raidOf(player);
  const room = raid?.roomAt(player.getLocation());
  if (!room || raid.stage === Raid.STAGE.WAITING) {
    player.sendMessage("Use ::coxclear in a room of a started raid.");
    return true;
  }
  // A cleared room earns no Combat Achievements, and nor does the rest of the raid.
  raid.devAssisted = true;
  if (room.devFinish) {
    room.devFinish(player);
  } else {
    room.cleanup();
    room.clearExit();
  }
  player.sendMessage(`Cleared ${room.key}.`);
  return true;
}

module.exports = function registerCoxCommands(api) {
  const { DEVELOPER } = api.core.PlayerRights;
  api.registerCommand("cox", toMount, DEVELOPER);
  api.registerCommand("coxlayout", showLayout, DEVELOPER);
  api.registerCommand("coxpoints", givePoints, DEVELOPER);
  api.registerCommand("coxnext", nextFloor, DEVELOPER);
  api.registerCommand("coxenter", enterWithBots, DEVELOPER);
  api.registerCommand("coxolm", toOlm, DEVELOPER);
  api.registerCommand("coxkillroom", killRoom, DEVELOPER);
  api.registerCommand("coxloot", skipToLoot, DEVELOPER);
  api.registerCommand("coxclear", clearRoom, DEVELOPER);
};
