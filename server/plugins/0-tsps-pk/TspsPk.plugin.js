"use strict";
// Luka's PvP brain (tsps-bot-framework, 0-tsps-population), the PK part only, ported 2026-11-25 for the
// Deadman Tournament: his PKers' personalities and skill (persona.js), their tactics on top of the PvP brain
// (tactics.js: XP drops, KO planning, special energy, eating as players eat, brews and restores) and Naton1's
// trained NH model (naton.js, natonModel.js, takeover.js; GPL-3.0, see data/naton/NOTICE.md).
//
// Nothing here changes a bot on its own. It lends the fighting (pk.lend, the same `lend` Luka's LMS bots use)
// to a plugin that asks for it, through globalThis[Symbol.for("tsps-population.pvp")]:
//   lend.persona(buildClass, combat, random)  a personality and skill for a bot
//   lend.fightWith(state, skill, persona)     the tactics at that skill (skill null: personality only)
//   lend.enroll(bot, { target, state, attention }) / lend.forget(bot, state)   Naton's model on / off
//   lend.fightArea(tile => bool)              where else than the Wilderness the model may fight
// Luka's Living World, Edgeville PK cast, LMS bots and prayer rules are NOT part of this port.
// A bot with the attribute "player-bots:no-retreat" never runs for it (tactics.js runForIt).
// World config "TspsPk:enabled": false switches it off.
const { bots, onBrainConfigured } = require("./population/hooks");
const { createPk } = require("./population/pk");
const PK_DATA = require("./data/pk.json");

const KEY = Symbol.for("tsps-population.pvp");
const say = (message) => console.info(`[tsps-pk] ${message}`);

module.exports = {
  name: "TspsPk",
  register(api) {
    globalThis[KEY] = null;
    if (api.getPluginConfig?.("TspsPk:enabled", true) === false) {
      say("off (world config TspsPk:enabled)");
      return;
    }
    api.onCustomEvent("player-bots:brain-configured", onBrainConfigured);
    // Every handler Luka's code registers is timed (ms per event, per minute), so its cost shows in the log.
    const cost = new Map();
    const timed = Object.create(api);
    timed.onCustomEvent = (name, handler) => api.onCustomEvent(name, (payload) => {
      const started = performance.now();
      try {
        return handler(payload);
      } finally {
        const entry = cost.get(name) ?? { ms: 0, n: 0 };
        entry.ms += performance.now() - started;
        entry.n++;
        cost.set(name, entry);
      }
    });
    // Naton's model asks its policy at the end of each tick (core World.process fires "world:tick-end"); without
    // that event it never acts at all (2026-11-28: the 1v1 bots held one weapon and never ate). Checked each minute.
    let tickEnds = 0;
    api.onCustomEvent("world:tick-end", () => {
      tickEnds++;
    });
    setInterval(() => {
      if (tickEnds === 0 && globalThis[KEY]?.naton?.()) {
        console.warn("[tsps-pk] WARNING: no world:tick-end events this minute - Naton's model can't act (World.process must emit it)");
      }
      tickEnds = 0;
      const total = [...cost.values()].reduce((sum, entry) => sum + entry.ms, 0);
      if (total >= 50) {
        const top = [...cost.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, 6)
          .map(([name, entry]) => `${name} ${Math.round(entry.ms)}ms/${entry.n}`).join(", ");
        say(`cost this minute: ${Math.round(total)}ms (${top})`);
      }
      cost.clear();
    }, 60000).unref?.();
    let pk;
    try {
      pk = createPk({ api: timed, core: api.core, data: { ...PK_DATA, count: 0 }, bots, say });
    } catch (error) {
      console.warn(`[tsps-pk] off: this server's PvP bot code has changed (${error?.stack ?? error})`);
      return;
    }
    const parts = {};
    for (const [name, install] of [["personas", "installPersonas"], ["tactics", "installTactics"], ["naton", "installNaton"]]) {
      try {
        const on = pk[install]?.() ?? null;
        parts[name] = on;
        const off = on && typeof on === "object" ? Object.keys(on).filter((part) => on[part] === false) : [];
        say(`${name}: ${on ? "on" : "OFF"}${off.length ? ` (missing: ${off.join(", ")})` : ""}`);
      } catch (error) {
        parts[name] = null;
        console.warn(`[tsps-pk] ${name} off: ${error?.stack ?? error}`);
      }
    }
    globalThis[KEY] = pk.lend;
    say(`lent to other plugins: tactics ${pk.lend.tactics() ? "yes" : "no"}, Naton's model ${pk.lend.naton() ? "yes" : "no"}`);
  },
};
