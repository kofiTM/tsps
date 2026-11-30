"use strict";

/**
 * Progressive bots betting at the Grand Exchange's dice and flower hosts (kofi, 2026-11-27 22:59: "implement bots
 * at the g.e in the same way they got chosen for g.e bots to get money out of their bank and gamble some, create
 * gambling personalities and different levels of risk that each personality might risk for now").
 *
 * Chosen as the Grand Exchange's own bots were (ge/GeHub.PlayerBots.js): each host has its own timer; when it is up,
 * the host is free and no progressive bot is already there, one bot standing at the Grand Exchange is picked, walks
 * to the host, bets, and goes back to what it was doing. The hub says which bots can be taken off their task
 * (`hooks.canTake`) and switches the picked one over (`hooks.start`). Only while a player is at the Grand Exchange
 * (`hooks.watched`): with nobody there gambling is the Living World's alone.
 *
 * The hosts (plugins/bots/gamble) already take bets from bots: "gamble:npc-round" { game, player, stake, accepted },
 * a flower bettor's "gamble:npc-call" { player, call }, and the host's answer "gamble:npc-round-done"
 * { player, game, won, payout }. A bot's round moves no items in the host's code (the Grand Exchange's own bots carry
 * nothing), so for a progressive bot, whose coins are real, the stake is taken here when the host accepts the bet
 * (carried coins first, then the bank) and the payout is banked here when it wins. The host records every round under
 * the bot's name (Lookup > Gambling, kept for good), and Lookup's Cash shows the coins going and coming.
 *
 * Who bets, how often and how much is the bot's gambling personality: one for good, drawn from its name, with the
 * odds leaning by its playing personality (`byPersona`: a money-maker rarely gambles, a PvP regular often goes big).
 * Each personality has how often it is picked (`often`), what share of its spare coins it stakes (`stake`, least to
 * most) and what it never stakes (`keep`). Ironmen never bet. Settings: `living.gambling` in
 * data/definitions/bot-progressive.json; what is not set there is DEFAULTS below.
 *
 * Kofi, 23:24: "only make it so it happens in the living world if the player isnt around, but if he is then have it all
 * translate out to the live world like how it is normally". A background bot decides to gamble by the same
 * personality (living/Gambling.Living.js): with no player at the Grand Exchange its round is played there, on paper;
 * with one there near mode brings it into the game and `arrive` here sends it straight to its host to bet.
 *
 * Not built yet (Kofi: "eventually"): going again to double a win, or to win back a loss.
 */

const fs = require("fs");
const path = require("path");

const COIN_STACK = 2147483647;
const HOST_FILES = { dice: "bot-dice-spot.json", flowers: "bot-flowers-spot.json" };
const STAND_SIDE = { dice: [-1, 0], flowers: [1, 0] }; // west of the dicer, east of the flower host, as the hub's bots
const DEFAULTS = {
  enabled: true,
  reach: 25, // tiles from a host: only a bot this near is picked
  minCoins: 150000, // carried and banked: a bot with less is never picked
  keep: 50000, // never staked (a personality can have its own)
  minStake: 100000, // the hosts' own least and most
  maxStake: 1000000000,
  everySeconds: [45, 150], // per host, from one progressive bettor to the next
  restMinutes: [10, 30], // the same bot's next bet at the soonest (divided by its personality's `often`)
  tradeSeconds: [4, 8], // from the bet line to the host taking it, as a trade takes
  payoutSeconds: [4, 7],
  personalities: {
    never: { weight: 40, often: 0, stake: [0, 0] },
    careful: { weight: 24, often: 0.5, stake: [0.01, 0.04] },
    regular: { weight: 18, often: 1, stake: [0.04, 0.12] },
    chancer: { weight: 10, often: 1.6, stake: [0.1, 0.3] },
    "high-roller": { weight: 5, often: 2.2, stake: [0.25, 0.6] },
    "all-in": { weight: 3, often: 3, stake: [0.6, 1], keep: 0 },
  },
  byPersona: {},
  betLines: ["{stake}", "{stake} pls", "{stake} on it", "{stake} lets go", "ok {stake}"],
  callLines: ["{call}", "{call}", "{call} pls", "{call} lets go"],
  winLines: ["ez", "gz me", "lets goo", "ty", "finally"],
  loseLines: ["rip", "unlucky", "gg", "again later", "wow"],
  cleanedLines: ["cleaned", "im cleaned", "cleaned gg", "well thats my bank"],
  cleanedBelow: 25000, // coins left after a loss: it says a cleaned line
  paper: true, // background bots gamble too (living/Gambling.Living.js)
  paperChance: 0.03, // a background bot between two jobs, times its personality's `often`
  paperMinutes: [3, 6], // how long it is at the host for
};

/** A number from 0 to 1 that is always the same for the same text. */
function seeded(text) {
  let hash = 2166136261;
  for (const char of String(text ?? "").toLowerCase()) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return hash / 4294967296;
}
const rand = (min, max) => min + Math.random() * (max - min);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const pair = (value, fallback) => (Array.isArray(value) && value.length === 2 && value.every((part) => Number.isFinite(Number(part)))
  ? [Number(value[0]), Math.max(Number(value[0]), Number(value[1]))] : fallback);
/** As players bet: to 10k under a million, to 100k under ten million, to the million above. */
function roundBet(raw) {
  const unit = raw < 1000000 ? 10000 : raw < 10000000 ? 100000 : 1000000;
  return Math.floor(raw / unit) * unit;
}
/** "250k", "2.5m", "1b": the stake as a bot would type it. */
function stakeWords(coins) {
  if (coins >= 1000000000) return `${+(coins / 1000000000).toFixed(2)}b`;
  if (coins >= 1000000) return `${+(coins / 1000000).toFixed(1)}m`;
  return `${Math.round(coins / 1000)}k`;
}

/** The gambling settings: living.gambling in bot-progressive.json over DEFAULTS. */
function settingsOf(config) {
  const own = config?.living?.gambling ?? {};
  return { ...DEFAULTS, ...own, personalities: own.personalities ?? DEFAULTS.personalities, byPersona: own.byPersona ?? DEFAULTS.byPersona };
}

/** A bot's gambling personality: { id, often, stake: [least, most], keep, lines }, the same every time for the same bot. */
function personalityFor(set, profile) {
  const lean = set.byPersona?.[profile?.persona] ?? {};
  const entries = Object.entries(set.personalities ?? {})
    .map(([id, type]) => [id, type, Math.max(0, Number(type?.weight ?? 0) * Number(lean[id] ?? 1))])
    .filter(([, , weight]) => weight > 0);
  const total = entries.reduce((sum, [, , weight]) => sum + weight, 0);
  if (!(total > 0)) return { id: "never", often: 0, stake: [0, 0], keep: Number(set.keep), lines: null };
  let roll = seeded(`gamble:${profile?.name}`) * total;
  const [id, type] = entries.find(([, , weight]) => (roll -= weight) < 0) ?? entries[entries.length - 1];
  return { id, often: Math.max(0, Number(type.often ?? 0)), stake: pair(type.stake, [0, 0]),
    keep: Math.max(0, Number(type.keep ?? set.keep)), lines: Array.isArray(type.betLines) && type.betLines.length ? type.betLines : null };
}

/** What a bot with `coins` would stake now (0: nothing): a share of what it has above `keep`, by its personality. */
function stakeFromCoins(set, personality, coins) {
  if (!(coins >= Number(set.minCoins))) return 0;
  const spare = coins - personality.keep;
  const [least, most] = personality.stake;
  if (!(spare > 0) || !(most > 0)) return 0;
  // A win doubles the stake: never more than the coin stack can take.
  const room = Math.max(0, COIN_STACK - coins);
  const stake = roundBet(Math.min(spare * rand(least, most), Number(set.maxStake), room));
  return stake >= Number(set.minStake) ? stake : 0;
}

function createGambling({ api, log, config, addLog, coinsTotal, putAway, isIron, liveBot, say, face, unface, cheer, makeWalk, makeWait,
  savesDir, coinsId = 995 }) {
  const settings = () => settingsOf(config);
  const keyOf = (name) => String(name ?? "").toLowerCase();
  const nextAt = new Map(); // game -> when that host's next progressive bettor is picked
  const atHost = new Map(); // game -> the round a progressive bot is at that host for
  const open = new Map(); // bot's name (lower case) -> its round, from the stake taken to the host's answer
  const misses = new Map(); // game -> bets in a row that host didn't take
  let hostCache = { at: 0, list: [] };
  let nextScanAt = 0;

  /** The placed hosts: [{ game, x, y, z }] (from the hosts' own save files, read at most twice a minute). */
  function hosts(nowMs) {
    if (nowMs - hostCache.at < 30000) return hostCache.list;
    const list = [];
    for (const [game, file] of Object.entries(HOST_FILES)) {
      try {
        const spot = JSON.parse(fs.readFileSync(path.join(savesDir, file), "utf8"));
        if (Number.isInteger(spot?.x) && Number.isInteger(spot?.y)) list.push({ game, x: spot.x, y: spot.y, z: spot.z ?? 0 });
      } catch {
        // that host isn't placed
      }
    }
    hostCache = { at: nowMs, list };
    return list;
  }

  const personalityOf = (profile) => personalityFor(settings(), profile);
  const stakeFor = (player, personality) => stakeFromCoins(settings(), personality, coinsTotal(player));

  /** Takes `amount` coins: carried first, then from the bank tabs (as Quests.PlayerBots.js pay). */
  function takeCoins(player, amount) {
    if (coinsTotal(player) < amount) return false;
    let left = amount;
    const carried = Math.min(left, player.getInventory().getAmount(coinsId));
    if (carried > 0) player.getInventory().deleteNumber(coinsId, carried);
    left -= carried;
    for (const bank of (player.getBanks?.() ?? []).slice(0, -1)) {
      if (left <= 0) break;
      const take = Math.min(left, bank?.getAmount?.(coinsId) ?? 0);
      if (take > 0) bank.deleteNumber(coinsId, take);
      left -= take;
    }
    return left <= 0;
  }

  /** Coins to the bot's bank; when it has logged out meanwhile they wait on its profile for its next login (settle). */
  function give(round, coins) {
    if (!(coins > 0)) return null;
    const player = liveBot(round.name);
    if (player) {
      putAway(player, coinsId, coins);
      api.emitCustomEvent?.("persistence:save", { player, reason: "gamble" });
      return true;
    }
    if (round.profile) round.profile.gambleOwed = Math.min(COIN_STACK, Math.floor(Number(round.profile.gambleOwed ?? 0)) + coins);
    return false;
  }

  /** At login: coins a round paid out while the bot was logged out. */
  function settle(record) {
    const profile = record?.profile;
    const owed = Math.floor(Number(profile?.gambleOwed ?? 0));
    if (!(owed > 0) || !record.player?.isRegistered?.()) return;
    delete profile.gambleOwed;
    putAway(record.player, coinsId, Math.min(owed, Math.max(0, COIN_STACK - coinsTotal(record.player))));
    log("progressive_gamble_settled", { bot: profile.name, coins: owed });
  }

  const hostBusy = (game) => {
    const status = { game, busy: false };
    api.emitCustomEvent?.("gamble:host-status", status);
    return status.busy === true;
  };

  /** The host's answer: the round is settled here, whether or not the bot's own action is still running. */
  function roundDone(event) {
    const name = keyOf(event?.player?.getUsername?.());
    const round = open.get(name);
    if (!round || round.game !== event.game) return;
    open.delete(name);
    const won = event.won === true;
    const handedBack = !won && event.payout == null; // a flower bet nobody called
    const payout = won ? Math.min(COIN_STACK, Math.floor(Number(event.payout?.coins ?? 0) + Number(event.payout?.tokens ?? 0) * 1000))
      : handedBack ? round.stake : 0;
    let banked = null;
    try {
      banked = round.taken ? give(round, payout) : null;
    } catch (error) {
      log("progressive_gamble_payout_failed", { bot: round.name, payout, error: String(error?.message ?? error) });
    }
    const player = liveBot(round.name);
    if (!won && player) api.emitCustomEvent?.("persistence:save", { player, reason: "gamble" });
    const coinsAfter = player ? coinsTotal(player) : null;
    round.result = { won, handedBack, payout, coinsAfter };
    log("progressive_gamble", { bot: round.name, game: round.game, personality: round.personality, stake: round.stake, won, handedBack,
      payout, banked, coinsBefore: round.coinsBefore, coinsAfter });
    if (round.profile) {
      const where = round.game === "dice" ? "the dice host" : "the flower host";
      addLog(round.profile, handedBack ? `Bet ${stakeWords(round.stake)} at ${where}: no call, handed back`
        : won ? `Won at ${where}: staked ${stakeWords(round.stake)}, paid ${stakeWords(payout)}`
          : `Lost ${stakeWords(round.stake)} at ${where}${coinsAfter != null ? ` (${stakeWords(coinsAfter)} left)` : ""}`);
    }
  }

  /** A stake the host never answered for (the host removed mid-round): back to the bot after 3 minutes. */
  function sweep(nowMs) {
    for (const [name, round] of open) {
      if (nowMs - round.takenAt < 180000) continue;
      open.delete(name);
      let banked = null;
      try { banked = round.taken ? give(round, round.stake) : null; } catch { banked = null; }
      log("progressive_gamble_timeout", { bot: round.name, game: round.game, stake: round.stake, banked });
    }
  }

  /** The bet itself, as one action of the bot's brain: bet line, the host takes it, the call, the result, a word after. */
  function betAction(round, host, set) {
    const over = () => {
      if (round.over) return;
      round.over = true;
      try { round.onOver?.(); } catch { /* the hub's own note */ }
    };
    const finish = (ctx, why) => {
      over();
      unface(ctx?.player);
      if (why) log("progressive_gamble_end", { bot: round.name, game: round.game, why });
      return "success";
    };
    return {
      id: "gamble_bet",
      update(ctx) {
        const now = ctx.nowMs;
        const player = ctx.player;
        if (round.phase === "arrive") {
          const here = player.getLocation();
          // The walk gave up short of the host: no bet.
          if (here.getZ() !== host.z || Math.max(Math.abs(here.getX() - host.x), Math.abs(here.getY() - host.y)) > 3) return finish(ctx, "not at the host");
          face(player, host.x, host.y, host.z);
          say(player, pick(round.lines ?? set.betLines ?? DEFAULTS.betLines).replace("{stake}", stakeWords(round.stake)));
          const [least, most] = pair(set.tradeSeconds, DEFAULTS.tradeSeconds);
          round.phase = "offer";
          round.askAt = now + rand(least, most) * 1000;
          return "running";
        }
        if (round.phase === "offer") {
          if (now < round.askAt) return "running";
          // A player is trading or playing: the bot waits its turn (up to a minute).
          if (hostBusy(host.game)) {
            round.waitFrom ||= now;
            if (now - round.waitFrom > round.waitMs) return finish(ctx, "host busy");
            round.askAt = now + 1000;
            return "running";
          }
          if (coinsTotal(player) < round.stake) return finish(ctx, "coins spent meanwhile");
          const event = { game: host.game, player, stake: { coins: round.stake, tokens: 0 }, accepted: false };
          api.emitCustomEvent?.("gamble:npc-round", event);
          if (!event.accepted) {
            misses.set(host.game, (misses.get(host.game) ?? 0) + 1);
            return finish(ctx, "host didn't take it");
          }
          misses.delete(host.game);
          round.taken = takeCoins(player, round.stake);
          if (!round.taken) log("progressive_gamble_no_coins", { bot: round.name, stake: round.stake });
          round.takenAt = now;
          open.set(keyOf(round.name), round);
          round.phase = "playing";
          round.until = now + 90000;
          round.callAt = now + rand(1500, 4000);
          return "running";
        }
        if (round.phase === "playing") {
          if (host.game === "flowers" && !round.called && now >= round.callAt) {
            round.called = true;
            const call = Math.random() < 0.5 ? "hot" : "cold";
            say(player, pick(set.callLines ?? DEFAULTS.callLines).replace("{call}", call));
            api.emitCustomEvent?.("gamble:npc-call", { player, call });
          }
          if (round.result) {
            const [least, most] = pair(set.payoutSeconds, DEFAULTS.payoutSeconds);
            round.phase = "after";
            round.sayAt = round.result.handedBack ? 0 : now + rand(800, 2000);
            // A win waits for the host's payout "trade" before walking off.
            round.until = now + (round.result.won ? rand(least, most) * 1000 + 1500 : rand(3000, 5000));
            return "running";
          }
          // No answer in a minute and a half: the bot moves on, and the stake comes back by itself (sweep).
          return now >= round.until ? finish(ctx, "no answer") : "running";
        }
        if (round.sayAt && now >= round.sayAt) {
          round.sayAt = 0;
          const { won, coinsAfter } = round.result;
          const cleaned = !won && coinsAfter != null && coinsAfter < Number(set.cleanedBelow ?? DEFAULTS.cleanedBelow);
          say(player, pick(won ? set.winLines ?? DEFAULTS.winLines : cleaned ? set.cleanedLines ?? DEFAULTS.cleanedLines : set.loseLines ?? DEFAULTS.loseLines));
          if (won) cheer(player);
        }
        return now >= round.until ? finish(ctx, null) : "running";
      },
      stop(ctx) {
        over();
        unface(ctx?.player);
      },
      madeProgress: () => true,
      describe: () => `betting ${stakeWords(round.stake)} at the ${host.game} host`,
    };
  }

  /** One bot for this host: by its personality's `often`, with a stake it can pay. */
  function choose(host, nowMs, list, hooks, set) {
    const pool = [];
    for (const record of list) {
      const player = record?.player;
      const profile = record?.profile;
      if (!player?.isRegistered?.() || !profile || (record.gambleRestUntil ?? 0) > nowMs || open.has(keyOf(profile.name))) continue;
      const at = player.getLocation();
      if (at.getZ() !== host.z || Math.max(Math.abs(at.getX() - host.x), Math.abs(at.getY() - host.y)) > Number(set.reach)) continue;
      if (isIron(player, profile)) continue;
      const personality = personalityOf(profile);
      if (!(personality.often > 0) || !hooks.canTake(record)) continue;
      pool.push({ record, personality });
    }
    const [restLeast, restMost] = pair(set.restMinutes, DEFAULTS.restMinutes);
    for (let tries = 0; tries < 6 && pool.length; tries++) {
      let roll = Math.random() * pool.reduce((sum, entry) => sum + entry.personality.often, 0);
      let index = pool.findIndex((entry) => (roll -= entry.personality.often) < 0);
      if (index < 0) index = pool.length - 1;
      const { record, personality } = pool[index];
      const stake = stakeFor(record.player, personality);
      // Either way it is not looked at again for a while: it has just bet, or it has too little for its kind of bet.
      record.gambleRestUntil = nowMs + rand(restLeast, restMost) * 60000 / Math.max(0.5, personality.often);
      if (stake > 0) return { record, personality, stake, pool: pool.length };
      pool.splice(index, 1);
    }
    return null;
  }

  /**
   * Each tick (it looks every 2 seconds): a host whose timer is up gets one bot. `records`: the hub's live records;
   * `hooks.watched(host)`: a player is there to see it; `hooks.canTake(record)`: it can leave its task now;
   * `hooks.start(record, activity, label, nowMs)`: switch it over.
   */
  function tick(nowMs, records, hooks) {
    const set = settings();
    if (set.enabled === false || nowMs < nextScanAt) return;
    nextScanAt = nowMs + 2000;
    if (open.size) sweep(nowMs);
    const [gapLeast, gapMost] = pair(set.everySeconds, DEFAULTS.everySeconds);
    const gap = () => rand(gapLeast, gapMost) * 1000;
    let list = null;
    for (const host of hosts(nowMs)) {
      if (!nextAt.has(host.game)) {
        nextAt.set(host.game, nowMs + gap());
        continue;
      }
      if (nowMs < nextAt.get(host.game)) continue;
      // Kofi, 23:24: "only make it so it happens in the living world if the player isnt around". With nobody at the
      // Grand Exchange no live bot is taken to a host (the visitors there on their own trades included): gambling is
      // then the Living World's (living/Gambling.Living.js).
      if (hooks.watched && !hooks.watched(host)) {
        nextAt.set(host.game, nowMs + 10000);
        continue;
      }
      const there = atHost.get(host.game);
      if (there && !there.over && nowMs - there.startedAt < 4 * 60000) continue;
      // A host that didn't take three bets in a row (switched off) is left alone for ten minutes.
      if ((misses.get(host.game) ?? 0) >= 3) {
        misses.delete(host.game);
        nextAt.set(host.game, nowMs + 600000);
        continue;
      }
      if (hostBusy(host.game)) {
        nextAt.set(host.game, nowMs + 5000);
        continue;
      }
      list ??= [...records];
      const chosen = choose(host, nowMs, list, hooks, set);
      if (!chosen) {
        nextAt.set(host.game, nowMs + 20000);
        continue;
      }
      const { record, personality, stake } = chosen;
      const profile = record.profile;
      const { round, activity, hostName } = build(record, host, personality, stake, nowMs, set, { waitMs: 60000, onOver: null });
      if (!hooks.start(record, activity, `betting at the ${hostName} host`, nowMs)) {
        record.gambleRestUntil = 0;
        nextAt.set(host.game, nowMs + 5000);
        continue;
      }
      atHost.set(host.game, round);
      nextAt.set(host.game, nowMs + gap());
      addLog(profile, `Going to the ${hostName} host with ${stakeWords(stake)} of its ${stakeWords(round.coinsBefore)} (${personality.id})`);
      log("progressive_gamble_start", { bot: profile.name, game: host.game, personality: personality.id, persona: profile.persona ?? null, stake,
        coins: round.coinsBefore, pool: chosen.pool });
    }
  }

  /** The round and the activity that plays it: the walk to the host's side, a breath, the bet. */
  function build(record, host, personality, stake, nowMs, set, { waitMs, onOver }) {
    const profile = record.profile;
    const wanted = set.hosts?.[host.game]?.standSide;
    const side = Array.isArray(wanted) && wanted.length === 2 && wanted.every(Number.isInteger) ? wanted : STAND_SIDE[host.game] ?? [1, 0];
    const round = { name: profile.name, profile, game: host.game, personality: personality.id, lines: personality.lines, stake, phase: "arrive",
      startedAt: nowMs, takenAt: 0, taken: false, over: false, result: null, coinsBefore: coinsTotal(record.player), waitMs, onOver };
    const activity = { id: "progressive_gamble", resolver: false, resolves: null, mode: "roaming", capacity: 100000, repeat: false, ephemeral: false,
      manual: true, failureCooldownMs: 0, requires: [], setup: [],
      actions: [makeWalk({ x: host.x + side[0], y: host.y + side[1], z: host.z, radius: 0 }), makeWait({ seconds: rand(0.6, 2) }), betAction(round, host, set)],
      produces: [], site: null };
    return { round, activity, hostName: host.game === "dice" ? "dice" : "flower" };
  }

  /**
   * A bot that decided to gamble in the background and has just come into the game for it (a player is at the Grand
   * Exchange): its first activity, straight to its host. Null when it can't bet after all. `onOver`: called once when
   * its bet is over, however it ends.
   */
  function arrive(record, game, nowMs, onOver = null) {
    const set = settings();
    const player = record?.player;
    const profile = record?.profile;
    if (set.enabled === false || !player?.isRegistered?.() || !profile || isIron(player, profile) || open.has(keyOf(profile.name))) return null;
    const placed = hosts(nowMs);
    const host = placed.find((each) => each.game === game) ?? placed[0];
    if (!host) return null;
    const personality = personalityOf(profile);
    const stake = personality.often > 0 ? stakeFor(player, personality) : 0;
    if (!(stake > 0)) return null;
    const [restLeast, restMost] = pair(set.restMinutes, DEFAULTS.restMinutes);
    record.gambleRestUntil = nowMs + rand(restLeast, restMost) * 60000 / Math.max(0.5, personality.often);
    // Two bots can be on their way to one host: the second waits its turn longer than a bot picked on the spot.
    const { round, activity, hostName } = build(record, host, personality, stake, nowMs, set, { waitMs: 150000, onOver });
    // The host's own timer waits behind a bot that came in to bet.
    const [gapLeast, gapMost] = pair(set.everySeconds, DEFAULTS.everySeconds);
    nextAt.set(host.game, Math.max(nextAt.get(host.game) ?? 0, nowMs + rand(gapLeast, gapMost) * 1000));
    addLog(profile, `Came into the game to gamble: to the ${hostName} host with ${stakeWords(stake)} of its ${stakeWords(round.coinsBefore)} (${personality.id})`);
    log("progressive_gamble_start", { bot: profile.name, game: host.game, personality: personality.id, persona: profile.persona ?? null, stake,
      coins: round.coinsBefore, from: "living world" });
    return activity;
  }

  return { tick, arrive, roundDone, settle, personalityOf, stakeFor, open };
}

module.exports = { createGambling, settingsOf, personalityFor, stakeFromCoins, roundBet, stakeWords, seeded, pair, rand, DEFAULTS, COIN_STACK, STAND_SIDE };
