/**
 * Solak, Guardian of the Grove as RS3 has him: ::solak. His own RS3 model and animations, his RS3 arena (map square
 * 8517) and the RS3 fight. Everything here was made with Creator Studio, and went into the game as one change:
 *   node cli.js together recipes/solak.json recipes/solak-lasher.json recipes/solak-rootling.json
 *                        recipes/solak-core.json recipes/solak-arena.json --name solak
 *   recipes/solak.json           his model, his 32 animations, his five NPC rows, the markers and the stand-ins
 *   recipes/solak-lasher.json    the Blightbound lasher      recipes/solak-rootling.json   the Volatile rootling
 *   recipes/solak-core.json      the Blight afflicted core
 *   recipes/solak-arena.json     the arena (ground, painted floor, scenery, the objects the fight puts down) and
 *                                these scripts
 * The units are in plugins/bosses/solak/: Common, Arena (the instance, the NPCs' definitions, what you click),
 * Fight (his turn, the phases, the end), Specials, Actors (the other NPCs), Commands. plugins/bosses/solak/data/solak.json
 * holds every number and line, and says which few are not RS3's.
 */
const Common = require("./solak/Common.Solak");
const Arena = require("./solak/Arena.Solak");
const Fight = require("./solak/Fight.Solak");
const Commands = require("./solak/Commands.Solak");

module.exports = {
  name: "Solak",
  register(api) {
    Common.init(api);
    Fight.attach(api);
    api.onServerStartup(Arena.startup);
    // Handlers are found by a name and an option; each one answers only for this arena's own NPC or object.
    api.onNpcInteraction("Solak, Guardian of the Grove", { "Talk to": Arena.solakTalk, "Quick start": Arena.solakQuickStart, "Exit arena": Arena.exitArena });
    api.onNpcInteraction("Solak, Guardian of the Grove (Withering)", { Heal: Arena.heal });
    api.onNpcInteraction("Anima storm", { "Siphon Blight": Arena.siphon });
    api.onNpcInteraction("Merethiel", { "Talk to": Arena.merethielTalk, Cleanse: Arena.merethielCleanse, "Exit arena": Arena.exitArena });
    api.onObjectInteraction("Blessing of Nature", { Commune: Arena.commune });
    api.onObjectInteraction("Rooted hand", { "Run up": Arena.runUp });
    api.onObjectInteraction("Merethiel's connection", { Teleport: Arena.connection });
    const dev = api.core.PlayerRights.DEVELOPER;
    api.registerCommand("solak", Commands.solak, dev, "Solak, Guardian of the Grove as RS3 has him: his arena (Talk to him, or Quick start)");
    api.registerCommand("solakstart", Commands.solakstart, dev, "In ::solak: start the fight");
    api.registerCommand("solakphase", Commands.solakphase, dev, "In ::solak: straight to phase <2|3|4>");
    api.registerCommand("solakspecial", Commands.solakspecial, dev, "In ::solak: one special now (seed, rootlings, roots, arrow, bombs, linked, limbs, animabombs, rain, crush, leak, siphon, burst)");
    api.registerCommand("solakhp", Commands.solakhp, dev, "In ::solak: his life to <number>");
    api.registerCommand("solakkill", Commands.solakkill, dev, "In ::solak: his end now");
    api.registerCommand("solakmind", Commands.solakmind, dev, "In ::solak: into Solak's mind, or back out");
    api.registerCommand("solakblight", Commands.solakblight, dev, "In ::solak: your blight stacks to <number>");
    api.registerCommand("solakanim", Commands.solakanim, dev, "In ::solak: play one of his RS3 animations (<RS3 id>), or list them");
    api.registerCommand("solakend", Commands.solakend, dev, "In ::solak: end the fight; Solak waits again");
    api.registerCommand("solakleave", Commands.solakleave, dev, "Leave the ::solak arena");
  },
};
