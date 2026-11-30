/**
 * Nex, Angel of Death as RS3 has her: ::aod3. Her own RS3 model and animations (NPC 60000), her RS3 arena
 * (map square 8515) and the RS3 fight. Everything here was made with Creator Studio:
 *   recipes/aod3.json         her model, her fourteen animations, her NPC row and combat line
 *   recipes/aod3-arena.json   the arena (ground, painted floor, scenery, the objects the fight puts down) and
 *                             these scripts, written into the game together
 * The units are in plugins/bosses/aod3/: Common, Arena (the instance and its objects), Fight (her turn, the
 * stages, the end), Abilities, Commands. plugins/bosses/aod3/data/aod3.json holds every number and line.
 * This is separate from the owner's own Angel of Death (AngelOfDeath.plugin.js: ::aod, ::aod1) and touches none of it.
 */
const Common = require("./aod3/Common.Aod3");
const Arena = require("./aod3/Arena.Aod3");
const Fight = require("./aod3/Fight.Aod3");
const Commands = require("./aod3/Commands.Aod3");

module.exports = {
  name: "Aod3",
  register(api) {
    Common.init(api);
    Fight.attach(api);
    api.onServerStartup(Arena.startup);
    // Handlers are found by an object's name; each one answers only for this arena's own object.
    api.onObjectInteraction("Flowing energy", { Investigate: Arena.investigate, Leave: Arena.leaveByEnergy });
    api.onObjectInteraction("Teleport shard", {
      Leave: (event) => Arena.shardOption(event, "leave"),
      Search: (event) => Arena.shardOption(event, "search"),
      "Quick exit": (event) => Arena.shardOption(event, "quick-exit"),
    });
    const dev = api.core.PlayerRights.DEVELOPER;
    api.registerCommand("aod3", Commands.aod3, dev, "Nex, Angel of Death as RS3 has her: her arena (Investigate the Flowing energy)");
    api.registerCommand("aod3start", Commands.aod3start, dev, "In ::aod3: start the fight");
    api.registerCommand("aod3phase", Commands.aod3phase, dev, "In ::aod3: her life to just under stage <2|3|4>");
    api.registerCommand("aod3ability", Commands.aod3ability, dev, "In ::aod3: one ability now (elements, orbs, smoke, pool, prison, freeze, traps, virus, dome)");
    api.registerCommand("aod3hp", Commands.aod3hp, dev, "In ::aod3: her life to <number>");
    api.registerCommand("aod3kill", Commands.aod3kill, dev, "In ::aod3: her death now");
    api.registerCommand("aod3end", Commands.aod3end, dev, "In ::aod3: end the fight, put the Flowing energy back");
    api.registerCommand("aod3leave", Commands.aod3leave, dev, "Leave the ::aod3 arena");
  },
};
