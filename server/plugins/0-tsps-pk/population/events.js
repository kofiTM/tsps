"use strict";
// tsps's plugin events, as the population's parts listen to them (CUSTOM.md, "Events we added to tsps").

const LISTENING = Symbol.for("tsps-population.listening");

/** Calls `registry[key](payload)` on each `eventName`. A part listens once per server: tsps never reloads a
 *  plugin, but the PK bench installs the population's parts as well, and a second install takes the
 *  handler over (its registry entry) instead of adding a listener. False without tsps's events. */
function listen(api, registry, eventName, key) {
  const listening = (registry[LISTENING] ??= new Set());
  const name = `${eventName} ${key}`;
  if (listening.has(name)) return true;
  if (typeof api?.onCustomEvent !== "function") return false;
  listening.add(name);
  api.onCustomEvent(eventName, (payload) => registry[key]?.(payload));
  return true;
}

module.exports = { listen };
