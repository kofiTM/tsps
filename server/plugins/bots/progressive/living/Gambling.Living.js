"use strict";

/**
 * Gambling in the Living World (kofi, 2026-11-27 23:24: "only make it so it happens in the living world if the player
 * isnt around, but if he is then have it all translate out to the live world like how it is normally").
 *
 * A background bot with a gambling personality (../Gambling.PlayerBots.js: one for good, drawn from its name; how often
 * and what share of its coins) now and then, between two jobs, goes to one of the Grand Exchange's gambling hosts. That
 * is a job like any other, with a place: the host's side.
 *  - A player at the Grand Exchange: near mode brings the bot into the game there (Progressive.PlayerBots.js nearTick)
 *    and it walks to the host and bets its real coins in front of them. Nothing is played here; a bot that found no
 *    room to come in waits a few minutes, then leaves without betting.
 *  - Nobody there: the round is played here when its minutes are up, at the host's own odds (data/definitions
 *    bot-dice.json and bot-flowers.json), on the coins it has in the background, which are written to its account at
 *    its next login like every other background gain or cost. The round is recorded for Lookup > Gambling the same
 *    way as one played at the host (gamble/GambleStats.PlayerBots.js), under the bot's name and the host's.
 * Ironmen never gamble. Settings: living.gambling in bot-progressive.json (paper false: none of this; paperChance: a
 * bot's chance between two jobs, times its personality's `often`; paperMinutes: how long it is at the host for).
 */

const fs = require("fs");
const path = require("path");
const { settingsOf, personalityFor, stakeFromCoins, stakeWords, pair, rand, DEFAULTS, COIN_STACK, STAND_SIDE } = require("../Gambling.PlayerBots");

const ROOT = path.join(__dirname, "..", "..", "..", ".."); // Server/server
const WAITS = 6; // minutes a bot waits to get into the game when a player is at the Grand Exchange

function createPaperGambling({ hub, config, log, isIron, addItem, coinsId = 995, root = ROOT }) {
  let cache = { at: -Infinity, hosts: [] };
  const readJson = (file) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
    } catch {
      return null;
    }
  };

  /** The placed hosts with their game's odds (read again once a minute). */
  function hosts(nowMs) {
    if (nowMs - cache.at < 60000) return cache.hosts;
    const list = [];
    for (const [game, definition, spotFile, fallback] of [["dice", "data/definitions/bot-dice.json", "data/saves/bot-dice-spot.json", "55x2 Dicing"],
      ["flowers", "data/definitions/bot-flowers.json", "data/saves/bot-flowers-spot.json", "HotCold Host"]]) {
      const settings = readJson(definition);
      const spot = readJson(spotFile);
      if (!settings || settings.enabled === false || !Number.isInteger(spot?.x) || !Number.isInteger(spot?.y)) continue;
      const host = { game, x: spot.x, y: spot.y, z: spot.z ?? 0, name: settings.name ?? fallback, multiplier: Math.max(1, Number(settings.game?.multiplier ?? 2)) };
      if (game === "dice") host.winAbove = Number(settings.game?.winAbove ?? 55);
      else {
        host.flowers = (settings.flowers ?? []).filter((flower) => Number(flower?.weight) > 0 && flower.name && flower.side);
        if (!host.flowers.length) continue;
      }
      list.push(host);
    }
    cache = { at: nowMs, hosts: list };
    return list;
  }

  /** A player is at the Grand Exchange (within near mode's reach of the host's side): the bet is theirs to see. */
  const watched = (doing) => Array.isArray(doing?.at) && hub.playerNear?.(doing.at[0], doing.at[1]) === true;

  /** Between two jobs: a gambling trip for this bot now, or null. */
  function pick(profile, nowMs) {
    const set = settingsOf(config);
    const lw = profile?.lw;
    if (set.enabled === false || set.paper === false || !lw || profile.special || isIron(profile) || (lw.gambleAt ?? 0) > nowMs) return null;
    const personality = personalityFor(set, profile);
    if (!(personality.often > 0) || Math.random() >= Number(set.paperChance ?? DEFAULTS.paperChance) * personality.often) return null;
    // It has to be able to pay its kind of bet now (the stake itself is decided at the host).
    if (!(stakeFromCoins(set, personality, Number(lw.items?.[coinsId]) || 0) > 0)) return null;
    const placed = hosts(nowMs);
    if (!placed.length) return null;
    const host = placed[Math.floor(Math.random() * placed.length)];
    const [least, most] = pair(set.paperMinutes, DEFAULTS.paperMinutes);
    const [restLeast, restMost] = pair(set.restMinutes, DEFAULTS.restMinutes);
    lw.gambleAt = nowMs + rand(restLeast, restMost) * 60000 / Math.max(0.5, personality.often);
    const side = STAND_SIDE[host.game] ?? [1, 0];
    return { kind: "gamble", key: host.game, label: `Gambling at the Grand Exchange (${host.game === "dice" ? "dice" : "flower"} host)`,
      left: rand(least, most), startedAt: nowMs, xp: 0, at: [host.x + side[0], host.y + side[1], host.z], atV: 4 };
  }

  /** Its minutes are up with a player at the Grand Exchange: true to wait another minute for room in the game. */
  function waits(profile, doing) {
    if (doing.bet || !watched(doing)) return false;
    doing.waits = (Number(doing.waits) || 0) + 1;
    return doing.waits <= WAITS;
  }

  /** The end of the trip: the round, played here unless a player is there. The line for the Living World's feed, or null. */
  function finish(profile, doing, nowMs) {
    if (doing.bet) return null;
    doing.bet = true;
    const lw = profile.lw;
    if (watched(doing)) {
      log("living_gamble_left", { bot: profile.name, game: doing.key, why: "a player is at the Grand Exchange and there was no room to come in" });
      return null;
    }
    const host = hosts(nowMs).find((each) => each.game === doing.key);
    if (!host) return null;
    const set = settingsOf(config);
    const personality = personalityFor(set, profile);
    const coins = Number(lw.items?.[coinsId]) || 0;
    const stake = personality.often > 0 ? stakeFromCoins(set, personality, coins) : 0;
    if (!(stake > 0)) return null;
    let won = false;
    let data = null;
    if (host.game === "dice") {
      const roll = 1 + Math.floor(Math.random() * 100);
      won = roll > host.winAbove;
      data = { roll };
    } else {
      let at = Math.random() * host.flowers.reduce((sum, flower) => sum + Number(flower.weight), 0);
      const flower = host.flowers.find((each) => (at -= Number(each.weight)) < 0) ?? host.flowers[host.flowers.length - 1];
      const call = Math.random() < 0.5 ? "hot" : "cold";
      won = flower.side === call;
      data = { call, flower: flower.name, side: flower.side };
    }
    const payout = Math.min(COIN_STACK, Math.floor(stake * host.multiplier));
    addItem(lw, coinsId, won ? payout - stake : -stake);
    const left = Number(lw.items?.[coinsId]) || 0;
    try {
      const GambleStats = require("../../gamble/GambleStats.PlayerBots");
      GambleStats.record({ game: host.game, host: host.name, gambler: profile.name, bet: { coins: stake, tokens: 0 }, won,
        payout: { coins: payout, tokens: 0 }, detail: GambleStats.detailOf(host.game, data) });
    } catch (error) {
      log("living_gamble_record_failed", { bot: profile.name, error: String(error?.message ?? error) });
    }
    const where = host.game === "dice" ? "the dice host" : "the flower host";
    const how = host.game === "dice" ? `rolled ${data.roll}` : `called ${data.call}, ${data.flower}`;
    const text = won ? `Won at ${where}: staked ${stakeWords(stake)}, paid ${stakeWords(payout)} (${how})`
      : `Lost ${stakeWords(stake)} at ${where} (${how}; ${stakeWords(left)} left)`;
    hub.addLog?.(profile, `${text} (Living World)`);
    log("living_gamble", { bot: profile.name, game: host.game, personality: personality.id, persona: profile.persona ?? null, stake, won,
      detail: how, coinsBefore: coins, coinsAfter: left });
    return `Gambling: ${won ? `won ${stakeWords(payout - stake)}` : `lost ${stakeWords(stake)}`} at ${where}`;
  }

  return { pick, waits, finish, hosts };
}

module.exports = { createPaperGambling };
