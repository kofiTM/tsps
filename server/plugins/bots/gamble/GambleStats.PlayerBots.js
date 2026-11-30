"use strict";

/**
 * Gambling records (server custom, kofi, 2026-11-23): every round at the dice host (55x2) and the
 * hot/cold flower host, for the gambler (bot or player) and for the host (the house's side).
 * Shown in Lookup > Gambling (Lookup.PlayerBots.js `data.gamble`, client BotLookupWindow.tsx GambleTab).
 *
 * Money is in coins, platinum tokens counted at TOKEN_VALUE (1,000 coins). A gambler's round:
 * won = payout - bet, lost = -bet. The host's is the same round the other way round.
 * A flower bet nobody called is traded back and not counted.
 *
 * Saved to data/saves/bot-gamble-stats.json (debounced; data/saves is ignored by nodemon).
 */

const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "..", "..", "..", "data", "saves", "bot-gamble-stats.json");
const TOKEN_VALUE = 1000;
const RECENT_KEPT = 15;
const SAVE_DELAY_MS = 2000;

let stats = null;
let saveTimer = null;

function load() {
  if (stats) return stats;
  try {
    stats = JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {
    stats = {};
  }
  if (!stats || typeof stats !== "object") stats = {};
  // Once: every round the hosts ever logged (since 2026-11-07), rebuilt from their logs.
  if (!stats.__backfilled2) {
    try {
      stats = backfill();
    } catch {
      // keep what there is
    }
    stats.__backfilled2 = new Date().toISOString(); // 2: rounds carry their detail (call/flower, roll)
    save();
  }
  return stats;
}

/**
 * Every round in logs/dice-bot.log (dice_roll) and logs/flower-bot.log (flowers_reveal), oldest first: the
 * records from before Lookup > Gambling existed. The logs hold every round up to now, so this replaces the file.
 */
function backfill() {
  stats = {};
  const logs = path.join(__dirname, "..", "..", "..", "logs");
  const sources = [["dice-bot.log", "dice_roll", "dice", "dice_spawned", "55x2 Dicing"],
    ["flower-bot.log", "flowers_reveal", "flowers", "flowers_spawned", "HotCold Host"]];
  for (const [file, event, game, spawned, defaultHost] of sources) {
    let text = "";
    try {
      text = fs.readFileSync(path.join(logs, file), "utf8");
    } catch {
      continue;
    }
    let host = defaultHost;
    for (const line of text.split("\n")) {
      const space = line.indexOf(" ");
      const second = line.indexOf(" ", space + 1);
      if (space < 0 || second < 0) continue;
      const kind = line.slice(space + 1, second);
      if (kind !== event && kind !== spawned) continue;
      let data = null;
      try {
        data = JSON.parse(line.slice(second + 1));
      } catch {
        continue;
      }
      if (kind === spawned) {
        if (data?.name) host = data.name;
        continue;
      }
      const at = Date.parse(line.slice(0, space));
      roundAt({ game, host, gambler: data?.name, bet: data?.bet, won: !!data?.won, payout: data?.payout, detail: detailOf(game, data) },
        Number.isFinite(at) ? at : Date.now());
    }
  }
  return stats;
}

function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      fs.writeFileSync(FILE, JSON.stringify(stats));
    } catch {
      // next round saves again
    }
  }, SAVE_DELAY_MS);
}

/** A stake ({ coins, tokens }) in coins. */
function valueOf(stake) {
  if (!stake) return 0;
  return (Number(stake.coins) || 0) + (Number(stake.tokens) || 0) * TOKEN_VALUE;
}

function entryFor(name, host) {
  const all = stats ?? load();
  const key = String(name ?? "").toLowerCase();
  if (!key) return null;
  all[key] ??= { name, host: false, rounds: 0, wins: 0, losses: 0, staked: 0, net: 0, biggestWin: 0, biggestLoss: 0, games: {}, recent: [] };
  const entry = all[key];
  entry.name = name;
  if (host) entry.host = true;
  return entry;
}

function add(entry, { game, stake, won, net, other, at, detail = "" }) {
  entry.rounds += 1;
  if (won) entry.wins += 1;
  else entry.losses += 1;
  entry.staked += stake;
  entry.net += net;
  if (net > entry.biggestWin) entry.biggestWin = net;
  if (-net > entry.biggestLoss) entry.biggestLoss = -net;
  entry.games[game] = (entry.games[game] ?? 0) + 1;
  entry.recent.push([at, game, stake, won ? 1 : 0, net, other, detail]);
  if (entry.recent.length > RECENT_KEPT) entry.recent.splice(0, entry.recent.length - RECENT_KEPT);
}

/**
 * One finished round. `game` "dice" | "flowers", `host` the host's name, `gambler` the player's name,
 * `bet` and `payout` stakes ({ coins, tokens }), `won` whether the gambler won.
 */
function record(round) {
  try {
    load();
    roundAt(round, Date.now());
    save();
  } catch {
    // never breaks a round
  }
}

/** What happened in the round: "called hot, Purple (cold)" / "rolled 73". */
function detailOf(game, data) {
  if (game === "flowers" && data?.call) {
    const side = data.side === "house" ? "house" : data.side;
    return `called ${data.call}, ${data.flower ?? "?"}${side ? ` (${side})` : ""}`;
  }
  if (game === "dice" && Number.isFinite(Number(data?.roll))) return `rolled ${data.roll}`;
  return "";
}

function roundAt({ game, host, gambler, bet, won, payout, detail = "" }, at) {
  {
    const stake = valueOf(bet);
    if (stake <= 0 || !gambler) return;
    const gamblerNet = won ? valueOf(payout) - stake : -stake;
    const player = entryFor(gambler, false);
    if (player) add(player, { game, stake, won: !!won, net: gamblerNet, other: host ?? null, at, detail });
    const house = host ? entryFor(host, true) : null;
    if (house) add(house, { game, stake, won: !won, net: -gamblerNet, other: gambler, at, detail });
  }
}

/** What Lookup shows for `name`, or null when it never gambled or hosted. */
function view(name, nowMs = Date.now()) {
  const entry = load()[String(name ?? "").toLowerCase()];
  if (!entry || !entry.rounds) return null;
  return {
    host: !!entry.host,
    rounds: entry.rounds,
    wins: entry.wins,
    losses: entry.losses,
    staked: entry.staked,
    net: entry.net,
    biggestWin: entry.biggestWin,
    biggestLoss: entry.biggestLoss,
    games: entry.games,
    // Newest first: [game, stake, won 1/0, net, seconds ago, the other side, what happened].
    recent: [...entry.recent].reverse().map(([at, game, stake, won, net, other, detail]) =>
      [game, stake, won, net, Math.max(0, Math.round((nowMs - at) / 1000)), other ?? "", detail ?? ""]),
  };
}

module.exports = { record, view, valueOf, detailOf, TOKEN_VALUE };
