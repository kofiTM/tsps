"use strict";
// tsps's bot plugin hands its brain's runtime (bot registry, activities, world model) to other plugins once,
// at boot (player-bots:brain-configured; CUSTOM.md, "Events we added to tsps"). The population keeps it, to
// log bots of its own in.
const path = require("node:path");

const bots = (file) => require(path.join(__dirname, "..", "..", "bots", file));

let botRuntime = null;

/** player-bots:brain-configured: the runtime the population logs its bots in with. */
function onBrainConfigured({ runtime = null, registry = null, world = null, resetMovementState = null } = {}) {
  botRuntime = { runtime, registry, world, resetMovementState };
}

module.exports = { bots, onBrainConfigured, getBotRuntime: () => botRuntime };
