"use strict";

/**
 * Server custom (kofi, 2026-11-26): the Nex bot team is found the way the Theatre of Blood's is
 * (tob/GroupFinder.TheatreOfBlood), in Nex's Grouping channel (Osrs Nex Cc). The Ancient Barrier
 * no longer asks which bots to bring, and the bots cost nothing over the instance fee.
 *
 * - Every boss bot on the shared roster is in the channel's member list.
 * - "/lft" said in the channel, with how many: "/lft 4" or "lft +4" (two melee, two rangers; a bare
 *   "/lft" too), "/lft 2" (the duo) or "/lft 1" (the lone ranger). "/lft 0" sends a waiting team home.
 * - They answer in the channel one by one, each logging in at the Ancient Prison's safe room (Nex's
 *   lobby, by the bank) as it does, and walk to the barrier to wait there.
 * - Their player starts a private fight at the barrier: Bots.Nex's team takes them in with them
 *   (handOver) instead of making new ones, and runs them as ever from there.
 * - Gone (logged out, back to the roster) when their player logs out or keeps them waiting WAIT_LIMIT.
 */
const Common = require("./Common.Nex");
const Roster = require("../bossbots/Roster.BossBots");

const CHANNEL = "osrs nex cc";
/** How many were asked for -> Bots.Nex's team. */
const SIZES = { 1: "solo", 2: "duo", 4: "four" };
/** "/lft", "/lft 2", "lft +4": the number is how many bots. */
const LFT = /^\/?\s*lft(?:\s*\+?\s*(\d+))?\s*$/i;
/** Where each waits, west of the Ancient Barrier (2909,5202), leaving its player the tiles in front of it. */
const WAIT_TILES = [[2907, 5201], [2907, 5204], [2906, 5202], [2906, 5203]];
/** Ticks: waiting for their player to go in (15 minutes). */
const WAIT_LIMIT = 1500;
const WALK_EVERY = 4;
/** Ticks before the first answer, and between one bot's answer and the next (one by one). */
const FIRST_ANSWER = [3, 6];
const NEXT_ANSWER = [4, 9];
const ANSWERS = ["+1", "im in", "count me in", "inv", "same, lets go", "down", "ye im free", "on my way", "omw to the barrier", "nex? im there"];

let api = null;
let core = null;
let channelKey = null;
let tick = 0;
/** Player -> { owner, size, bots: [{ player, role, spot, born, seen }], answers, since } */
const finders = new Map();

const randomInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const pick = (list) => list[Math.floor(Math.random() * list.length)];

function Bots() {
  return require("./Bots.Nex");
}

function say(name, text) {
  api.emitCustomEvent("friends-chat:system-say", { key: CHANNEL, name, text });
}

/** In the safe room, by Ashuelot Reis's bank: where each logs in. */
function lobbyTile() {
  const room = Common.data.prison.safeRoom;
  return new core.Location(randomInt(room.minX + 2, room.maxX - 3), randomInt(room.minY + 4, room.maxY - 4), room.z ?? 0);
}

/** "/lft <n>" in the channel: that many bots answer and come to the barrier. */
function lookingForTeam(owner, asked) {
  if (!owner || owner.isPlayerBot?.() === true) return;
  const waiting = finders.get(owner);
  if (asked === 0) {
    if (waiting) disband(waiting, "Your /lft team logged out.");
    else owner.sendMessage("You have no /lft team waiting.");
    return;
  }
  const size = SIZES[asked ?? 4];
  if (!size) {
    owner.sendMessage("Nex teams come as 4, 2 or 1: say /lft 4, /lft 2 or /lft 1 (/lft 0 sends a waiting team home).");
    return;
  }
  if (require("./Instance.Nex").instanceOf(owner)) {
    owner.sendMessage("You're already in a fight with Nex.");
    return;
  }
  if (waiting) {
    owner.sendMessage("Your team is already waiting at the Ancient Barrier. Say /lft 0 to send them home first.");
    return;
  }
  // They answer one by one, each logging in at the lobby as it does (answer).
  const finder = { owner, size, bots: [], since: tick, answers: [] };
  let at = tick + randomInt(...FIRST_ANSWER);
  Bots().TEAMS[size].forEach((role, index) => {
    finder.answers.push({ role, at, spot: WAIT_TILES[index % WAIT_TILES.length] });
    at += randomInt(...NEXT_ANSWER);
  });
  finders.set(owner, finder);
}

/** One bot answers the /lft in the channel and logs in at the lobby; the last tells its player where. */
function answer(finder, { role, spot }) {
  const player = Bots().spawnWaiting(role, finder.size, lobbyTile());
  if (player) {
    finder.bots.push({ player, role, spot, born: tick });
    say(player.getUsername(), pick(ANSWERS));
  }
  if (finder.answers.length > 0) return;
  if (finder.bots.length === 0) {
    finders.delete(finder.owner);
    finder.owner.sendMessage("Nobody answered: no bots could log in.");
    return;
  }
  const names = finder.bots.map((bot) => bot.player.getUsername()).join(", ");
  finder.owner.sendMessage(`<col=7f0000>${names} answered your /lft. They're waiting at the Ancient Barrier: start a private fight and they'll go in with you.</col>`);
}

/** Its bots back to the roster (logged out). */
function disband(finder, why) {
  finders.delete(finder.owner);
  for (const { player } of finder.bots) Bots().logout(player);
  if (why && finder.owner?.isRegistered?.()) finder.owner.sendMessage(why);
}

/** The team waiting for `owner` ("four", "duo" or "solo"), or null: what the barrier sends in with them. */
function teamFor(owner) {
  return finders.get(owner)?.size ?? null;
}

/**
 * Bots.Nex's onEntered, as their player enters their private fight: the team asked for and the bots
 * that answered and are still there ({ size, bots: [{ player, role }] }), or null. Any that hadn't
 * answered yet are made by the team itself.
 */
function handOver(owner) {
  const finder = finders.get(owner);
  if (!finder) return null;
  finders.delete(owner);
  return { size: finder.size, bots: finder.bots.filter(({ player }) => player?.isRegistered?.() && player.getHitpoints() > 0) };
}

/** Each to its own spot by the barrier, and facing it once there. */
function wait(finder) {
  for (const { player, spot } of finder.bots) {
    if (!player?.isRegistered?.()) continue;
    const here = player.getLocation();
    if (here.getX() === spot[0] && here.getY() === spot[1]) continue;
    player.setRunning(false);
    core.PathFinder.calculateWalkRoute(player, spot[0], spot[1]);
  }
}

function process() {
  tick++;
  for (const finder of [...finders.values()]) {
    const { owner } = finder;
    if (!owner?.isRegistered?.()) {
      disband(finder, null);
      continue;
    }
    while (finder.answers.length > 0 && tick >= finder.answers[0].at) answer(finder, finder.answers.shift());
    if (!finders.has(owner)) continue;
    // A new bot is only in the world a tick after it's made: gone only once it has been in and left.
    for (const bot of finder.bots) if (bot.player?.isRegistered?.()) bot.seen = true;
    finder.bots = finder.bots.filter((bot) => bot.player?.isRegistered?.() || (!bot.seen && tick - bot.born < 10));
    if (finder.bots.length === 0 && finder.answers.length === 0) {
      finders.delete(owner);
      continue;
    }
    if (tick - finder.since > WAIT_LIMIT) {
      disband(finder, "Your /lft team got tired of waiting at the Ancient Barrier and logged out.");
      continue;
    }
    if (tick % WALK_EVERY === 0) wait(finder);
  }
}

module.exports = function registerGroupFinder(pluginApi) {
  api = pluginApi;
  core = pluginApi.core;
  channelKey = core.DisplayNames.key(CHANNEL);
  api.onCustomEvent("grouping:channel-members", (request) => {
    if (request?.key !== channelKey) return;
    request.members.push(...Roster.NAMES);
  });
  api.onCustomEvent("grouping:channel-chat", ({ key, player, text }) => {
    if (key !== channelKey) return;
    const match = LFT.exec(String(text ?? ""));
    if (match) lookingForTeam(player, match[1] === undefined ? null : Number(match[1]));
  });
  api.onPlayerLogout(({ player }) => {
    const finder = finders.get(player);
    if (finder) disband(finder, null);
  });
  const task = new core.Task(1);
  task.execute = process;
  core.TaskManager.submit(task);
};

Object.assign(module.exports, { handOver, teamFor, finders, lookingForTeam, CHANNEL, SIZES, LFT, WAIT_TILES });
