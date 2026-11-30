"use strict";

/**
 * ::bethebot (server custom, kofi, 2026-11-22): your own account plays as a progressive bot, so a
 * whole progression can be watched from level 3, mistakes and all.
 *
 * It uses ::botme's controller (runtime.enableControllerForPlayer) and then hands the character
 * to the progressive planner: the same 10-30 min task choices, F2P fence, Grand Exchange selling,
 * watchdog (its problems are told to you in chat) and Lookup log/loot/cash as the 200 bots.
 * Your password, rank and display name are left alone. Its personality, task history, log and
 * loot are kept in data/saves/progressive-bots.json under `selfBots`, so ::bethebot again carries on.
 *
 * ::bethebot [persona]   start (persona: allrounder, warrior, archer, mage, skiller, lumberjack, miner, fisher)
 * ::bethebot off         give control back (logging out does too)
 * ::bethebot status      what it is doing
 */

const { setAreaLimit } = require("../brain/AreaLimit.PlayerBots");
const { rollPersona } = require("./Planner.PlayerBots");

const BOT_ATTRIBUTE = "progressive:bot";
const SELL_AT_ATTRIBUTE = "bot:sell-at";
const STYLE_ATTRIBUTE = "bot:combat-style";

function registerBeTheBot(hub) {
  const { api, core, config, runtime, records, roster, saveRoster, log } = hub;
  const { PlayerRights } = core;
  const personas = config.personas ?? {};
  const keyOf = (player) => String(player.getUsername?.() ?? "").toLowerCase();

  // The watchdog's problems go to the player whose account it is.
  hub.problemListeners.push((record, incident) => {
    if (!record.self || !record.player?.isRegistered?.()) return;
    record.player.sendMessage?.(`[bethebot] problem: ${incident.reason.replace(/_/g, " ")} doing ` +
      `${incident.activity ?? "?"} at ${incident.x},${incident.y} -> ${incident.recovery}`);
  });

  function profileFor(player, persona) {
    roster.selfBots ??= {};
    const key = keyOf(player);
    let profile = roster.selfBots[key];
    if (!profile) {
      profile = { name: player.getUsername(), persona: persona ?? rollPersona(personas), born: new Date().toISOString(), history: [], sessions: 0, self: true };
      roster.selfBots[key] = profile;
    } else if (persona) {
      profile.persona = persona;
    }
    saveRoster();
    return profile;
  }

  function stop(player, why) {
    const key = keyOf(player);
    const record = records.get(key);
    if (!record?.self) return false;
    records.delete(key);
    hub.snapshotRecord?.(record);
    saveRoster(true);
    player.setAttribute?.(BOT_ATTRIBUTE, false);
    player.setAttribute?.(SELL_AT_ATTRIBUTE, null);
    player.setAttribute?.(STYLE_ATTRIBUTE, null);
    setAreaLimit(player, null);
    hub.stopEverything(player);
    runtime.disableControllerForPlayer(player);
    log("bethebot_off", { player: player.getUsername?.(), why });
    return true;
  }

  function start(player, persona) {
    const key = keyOf(player);
    if (records.get(key)?.self) {
      player.sendMessage("bethebot is already on (::bethebot off to stop).");
      return;
    }
    const enabled = runtime.enableControllerForPlayer(player);
    if (!enabled?.ok) {
      player.sendMessage(`bethebot: could not take over your character (${enabled?.reason ?? "unknown"}). Is ::botme on? (::botme off first)`);
      return;
    }
    const profile = profileFor(player, persona);
    // What a progressive bot carries: the marker (Lookup, loot, log), GE selling and the F2P fence.
    player.setAttribute?.(BOT_ATTRIBUTE, true);
    player.setAttribute?.(SELL_AT_ATTRIBUTE, "grand-exchange");
    if (hub.f2p) setAreaLimit(player, (x, y) => hub.f2p(x, y));
    const record = { profile, player, index: -1, self: true, sessionEndsAt: 0, doing: null, offlineSince: 0 };
    records.set(key, record);
    if (!hub.attach(record, Date.now())) {
      stop(player, "attach_failed");
      player.sendMessage("bethebot: the planner could not start. Nothing changed.");
      return;
    }
    hub.addLog(profile, "Handed over to the planner (::bethebot)");
    log("bethebot_on", { player: player.getUsername?.(), persona: profile.persona });
    player.sendMessage(`bethebot on: you are a ${profile.persona} progressive bot. Now: ${hub.describe(record, Date.now())}.`);
    player.sendMessage(`::lookup ${player.getUsername()} shows its Lookup window. ::bethebot off takes back control.`);
  }

  api.registerCommand?.("bethebot", ({ player, parts }) => {
    const arg = String(parts?.[1] ?? "").toLowerCase();
    if (arg === "off" || arg === "stop") {
      if (!stop(player, "command")) player.sendMessage("bethebot is not on.");
      else player.sendMessage("bethebot off: you're in control again.");
      return;
    }
    if (arg === "status") {
      const record = records.get(keyOf(player));
      if (!record?.self) return player.sendMessage("bethebot is not on.");
      player.sendMessage(`bethebot (${record.profile.persona}): ${hub.describe(record, Date.now())}`);
      return;
    }
    if (arg && !personas[arg]) {
      player.sendMessage(`Personas: ${Object.keys(personas).join(", ")}`);
      return;
    }
    start(player, arg || null);
  }, PlayerRights?.ADMINISTRATOR, "Your account plays as a progressive bot: ::bethebot [persona|off|status]");

  // Logging out ends it (the controller entry goes with the player).
  api.onPlayerLogout?.(({ player }) => {
    if (records.get(keyOf(player))?.self) stop(player, "logout");
  });

  return { start, stop };
}

module.exports = { registerBeTheBot };
