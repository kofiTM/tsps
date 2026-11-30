/**
 * TzKal-Zuk Unchained (server custom): a team fight against TzKal-Zuk outside the Inferno run, with a
 * camera cutscene intro, four phases, new attacks, helper bots and its own drop table.
 * docs/zuk-unchained.md. The units are in plugins/bosses/zuk/:
 *   Common    shared helpers and data/zuk.json (every number, line and camera shot)
 *   Arena     the private copy of his room
 *   Cutscene  the intro and the phase cuts (timelines in the data)
 *   Fight     the fight's tick: phases, his attacks, the glyph, summons, healers, HUD, the end
 *   Bots      the helper bots
 *   Loot      the drop table
 *   Commands  ::zuk, ::zukscene, ::zukskip, ::zukend, ::zukphase, ::zukshot, ::zukcam, ::zukreload
 * Jal-Xil, Jal-Zek and JalTok-Jad fight with the Inferno's combat (Inferno.plugin.js).
 *
 * The story: it follows the Angel of Death's fight. Defeated, she flees to Mor Ul Rek and makes Zuk a
 * bargain - burn the players who humbled her and she ascends him to godhood; refuse and she freezes
 * the volcano and every TzHaar in it. Her death (aod:defeated, Fight.AngelOfDeath) unlocks it.
 */
const Common = require("./zuk/Common.Zuk");
const Arena = require("./zuk/Arena.Zuk");
const Fight = require("./zuk/Fight.Zuk");
const Commands = require("./zuk/Commands.Zuk");
const Kit = require("./bossbots/Kit.BossBots");

const STORY_UNLOCKED_ATTRIBUTE = "zuk:story-unlocked";

/** A death in the arena is safe: out to the Inferno's exit with everything (a bot logs out). */
function arenaDeath(event) {
  const fight = Arena.arenaOf(event.player)?.fight;
  if (!fight || fight.stopped) return;
  event.handled = true;
  fight.died(event.player);
}

/** The Angel of Death has fallen: each real player there sees her flee, and the story is unlocked. */
function aodDefeated({ players }) {
  for (const player of players ?? []) {
    if (!player?.isRegistered?.()) continue;
    player.setAttribute(STORY_UNLOCKED_ATTRIBUTE, true);
    player.sendMessage("<col=7fd4ff>Wounded, the Angel of Death tears open the ground and flees... towards Mor Ul Rek.</col>");
  }
}

function keepItems(event) {
  if (Arena.arenaOf(event.player)) event.shouldDrop = false;
}

module.exports = {
  name: "Zuk",
  description: "TzKal-Zuk Unchained: a custom team Zuk fight with a cutscene intro, phases, helper bots and loot (::zuk).",
  members: true,
  register(api) {
    const { PlayerRights } = api.core;
    Common.init(api);
    Kit.init(api);
    api.onPlayerDeath(arenaDeath);
    api.onShouldDropItemsOnDeath(keepItems);
    api.onCombatHitResolved(Fight.onHit);
    api.onPlayerHitModify(Fight.onPlayerHit);
    api.persistAttribute(STORY_UNLOCKED_ATTRIBUTE, false);
    api.onCustomEvent("aod:defeated", aodDefeated);
    api.registerCommand("zuk", Commands.zuk, PlayerRights.DEVELOPER, "TzKal-Zuk Unchained: ::zuk [bots 0-4] (cutscene, then the fight)");
    api.registerCommand("zukscene", Commands.zukscene, PlayerRights.DEVELOPER, "TzKal-Zuk Unchained: the cutscene only (::zukscene [bots])");
    api.registerCommand("zukskip", Commands.zukskip, PlayerRights.DEVELOPER, "In ::zuk: skip the cutscene");
    api.registerCommand("zukend", Commands.zukend, PlayerRights.DEVELOPER, "In ::zuk: end the fight");
    api.registerCommand("zukphase", Commands.zukphase, PlayerRights.DEVELOPER, "In ::zuk: skip to phase <n>");
    api.registerCommand("zukshot", Commands.zukshot, PlayerRights.DEVELOPER, "Hold the camera on the Zuk intro's shot <n>");
    api.registerCommand("zukcam", Commands.zukcam, PlayerRights.DEVELOPER, "Reset your camera");
    api.registerCommand("zukreload", Commands.zukreload, PlayerRights.DEVELOPER, "Reload plugins/bosses/zuk/data/zuk.json");
  },
};
