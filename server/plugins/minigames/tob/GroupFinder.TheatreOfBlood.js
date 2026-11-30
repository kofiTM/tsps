"use strict";

/**
 * Server custom (kofi, 2026-11-22): the boss bots in the Theatre of Blood's Grouping channel (Osrs Tob
 * Cc), and a team of them on "/lft".
 *
 * - Every boss bot (King of TOB and the shared roster) is in the channel's member list.
 * - "/lft" said in the channel: four bots answer in it and log in at Ver Sinhaza (::tob), one per role
 *   (BotKits TEAMS[4]); the tank is always a bot (kofi: for now), King of TOB unless he's already in
 *   someone else's raid. They follow their player about Ver Sinhaza.
 * - Their player makes a party at the notice board: they're in it at once (no applying).
 * - Their player goes in: the Theatre's bot team (Bots.TheatreOfBlood, Team.fill) takes these four in
 *   with them instead of making new ones (handOver), and runs them as ever from there.
 * - Gone (logged out, back to the roster) when their player logs out, waits WAIT_LIMIT, or goes far
 *   from Ver Sinhaza without going in.
 */
const Shared = require("./Shared.TheatreOfBlood");
const Parties = require("./Parties.TheatreOfBlood");
const Raid = require("./RaidState.TheatreOfBlood");
const Kits = require("./BotKits.TheatreOfBlood");
const King = require("./King.TheatreOfBlood");
const Roster = require("../../bosses/bossbots/Roster.BossBots");
const Kit = require("../../bosses/bossbots/Kit.BossBots");

const CHANNEL = "osrs tob cc";
/** ::tob's tile, by the notice board: where the team logs in. */
const MEET = { x: 3667, y: 3219, z: 0 };
/** The tank first (King of TOB's role), then the rest of the 4-scale team. */
const TANK_ROLE = "mdps";
const ROLES = [TANK_ROLE, ...Kits.TEAMS[4].filter((role, index, all) => !(role === TANK_ROLE && all.indexOf(TANK_ROLE) === index))];
/** Ticks: waiting for a party and the way in (15 minutes), and away from Ver Sinhaza (1 minute). */
const WAIT_LIMIT = 1500;
const AWAY_LIMIT = 100;
const FOLLOW_EVERY = 2;
/** Ticks before the first answer, and between one bot's answer and the next (kofi: one by one). */
const FIRST_ANSWER = [3, 6];
const NEXT_ANSWER = [4, 9];
const LFT = /^\/?\s*lft\s*$/i;

const ANSWERS = ["+1", "im in", "count me in", "inv", "same, lets go", "down", "ye im free", "on my way"];
const KING_ANSWER = "The King answers. Make your party, I'll take the front.";

let api = null;
let core = null;
let channelKey = null;
let tick = 0;
/** Player -> { owner, bots: [{ player, role }], since, away } */
const finders = new Map();

const randomInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const pick = (list) => list[Math.floor(Math.random() * list.length)];

function Bots() {
  return require("./Bots.TheatreOfBlood");
}

function say(name, text) {
  api.emitCustomEvent("friends-chat:system-say", { key: CHANNEL, name, text });
}

function taken(name) {
  return !!core.World.getPlayerByName(name) || core.World.getAddPlayerQueue().some((queued) => queued?.getUsername?.() === name);
}

function nearMeet() {
  return { x: MEET.x + randomInt(-2, 2), y: MEET.y + randomInt(-2, 2), z: MEET.z };
}

/** "/lft" in the channel: four bots answer and come to Ver Sinhaza. */
function lookingForTeam(owner) {
  if (!owner || owner.isPlayerBot?.() === true) return;
  if (Raid.raidOf(owner)) {
    owner.sendMessage("You're already in the Theatre of Blood.");
    return;
  }
  if (finders.has(owner)) {
    owner.sendMessage("Your team is already waiting for you at Ver Sinhaza (::tob).");
    return;
  }
  // They answer one by one, each logging in at Ver Sinhaza as it does (answer).
  const finder = { owner, bots: [], since: tick, away: 0, answers: [] };
  let at = tick + randomInt(...FIRST_ANSWER);
  ROLES.forEach((role, index) => {
    finder.answers.push({ role, at, first: index === 0 });
    at += randomInt(...NEXT_ANSWER);
  });
  finders.set(owner, finder);
}

/** One bot answers the /lft in the channel and logs in at Ver Sinhaza; the last tells its player where. */
function answer(finder, { role, first }) {
  const name = role === TANK_ROLE && first && !taken(King.NAME) ? King.NAME : Kit.freeName("Tob Helper");
  const player = Bots().spawnBot(role, nearMeet(), name);
  if (player) {
    finder.bots.push({ player, role, born: tick });
    say(name, name === King.NAME ? KING_ANSWER : pick(ANSWERS));
  }
  if (finder.answers.length > 0) return;
  if (finder.bots.length === 0) {
    finders.delete(finder.owner);
    finder.owner.sendMessage("Nobody answered: no bots could log in.");
    return;
  }
  finder.owner.sendMessage(`<col=7f0000>${finder.bots.map((bot) => bot.player.getUsername()).join(", ")} answered your /lft. They're waiting at Ver Sinhaza (::tob): make a party at the notice board and they'll join.</col>`);
}

/** Its bots back to the roster (logged out), out of any party first. */
function disband(finder, why) {
  finders.delete(finder.owner);
  const Lobby = require("./Lobby.TheatreOfBlood");
  for (const { player } of finder.bots) {
    if (!player?.isRegistered?.() || Raid.raidOf(player)) continue;
    try {
      Lobby.leaveParty(player);
    } catch {
      // Not in one.
    }
    Bots().logout(player);
  }
  if (why && finder.owner?.isRegistered?.()) finder.owner.sendMessage(why);
}

/**
 * Bots.TheatreOfBlood's Team.fill, as its player reaches the Maiden: the bots that answered their /lft
 * and are in their raid ([{ player, role }]), handed over to the team (none: it makes its own).
 */
function handOver(owner, raid) {
  const finder = finders.get(owner);
  if (!finder) return [];
  finders.delete(owner);
  return finder.bots.filter(({ player }) => player?.isRegistered?.() && player.getHitpoints() > 0 && raid.players.includes(player));
}

/** Into their player's party the moment there's one they lead (no applying). */
function joinParty(finder) {
  const party = Parties.partyOf(finder.owner);
  if (!party || party.raid || !party.isLeader(finder.owner)) return;
  let changed = false;
  for (const { player } of finder.bots) {
    if (!player?.isRegistered?.() || party.has(player) || party.members.length >= Shared.MAX_PARTY_SIZE) continue;
    const before = Parties.partyOf(player);
    if (before && before !== party) continue;
    party.apply(player);
    if (party.accept(player)) changed = true;
  }
  if (changed) require("./Lobby.TheatreOfBlood").refreshParty(party);
}

/** Close behind their player about Ver Sinhaza, each its own spot. */
function follow(finder) {
  const at = finder.owner.getLocation();
  finder.bots.forEach(({ player }, index) => {
    if (!player?.isRegistered?.() || Raid.raidOf(player)) return;
    const here = player.getLocation();
    if (here.getZ() !== at.getZ()) return;
    const distance = Math.max(Math.abs(here.getX() - at.getX()), Math.abs(here.getY() - at.getY()));
    if (distance <= 2) return;
    const offsets = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
    const [dx, dy] = offsets[index % offsets.length];
    core.PathFinder.calculateWalkRoute(player, at.getX() + dx, at.getY() + dy);
  });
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
    // A new bot is only in the world a tick after it's made: gone only once it has been in and left
    // (kofi: checked on the next tick, the whole team was dropped and never joined the party).
    for (const bot of finder.bots) if (bot.player?.isRegistered?.()) bot.seen = true;
    finder.bots = finder.bots.filter((bot) => bot.player?.isRegistered?.() || (!bot.seen && tick - bot.born < 10));
    if (finder.bots.length === 0 && finder.answers.length === 0) {
      finders.delete(owner);
      continue;
    }
    // In the theatre: the bot team has them from the Maiden's room (handOver).
    if (Raid.raidOf(owner)) continue;
    if (tick - finder.since > WAIT_LIMIT) {
      disband(finder, "Your /lft team got tired of waiting and logged out.");
      continue;
    }
    finder.away = Shared.inVerSinhaza(owner.getLocation()) ? 0 : finder.away + 1;
    if (finder.away > AWAY_LIMIT) {
      disband(finder, "You left Ver Sinhaza, so your /lft team logged out.");
      continue;
    }
    joinParty(finder);
    if (tick % FOLLOW_EVERY === 0 && Shared.inVerSinhaza(owner.getLocation())) follow(finder);
  }
}

module.exports = function registerGroupFinder(pluginApi) {
  api = pluginApi;
  core = pluginApi.core;
  channelKey = core.DisplayNames.key(CHANNEL);
  api.onCustomEvent("grouping:channel-members", (request) => {
    if (request?.key !== channelKey) return;
    request.members.push(King.NAME, ...Roster.NAMES);
  });
  api.onCustomEvent("grouping:channel-chat", ({ key, player, text }) => {
    if (key === channelKey && LFT.test(String(text ?? ""))) lookingForTeam(player);
  });
  api.onPlayerLogout(({ player }) => {
    const finder = finders.get(player);
    if (finder) disband(finder, null);
  });
  const task = new core.Task(1);
  task.execute = process;
  core.TaskManager.submit(task);
};

Object.assign(module.exports, { handOver, finders, lookingForTeam, ROLES, CHANNEL });
