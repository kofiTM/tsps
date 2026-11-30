"use strict";

/**
 * God Wars story cutscenes (server custom, kofi 2026-11-13). The first one, ::gwdscene1, tells how
 * Nex came to her prison, in five acts, from the OSRS / RS Wiki's lore (docs in data/gwdscene1.json):
 *   I    The Angel of Death   - Zaros is gone; Nex leads his last army; Saradomin's knights lure her
 *                               into the ice caves and their priests freeze her and her army asleep.
 *   II   The Godsword         - a thousand years on: Kree'arra's aviansie carry the godsword, K'ril's
 *                               demons ambush them, Graardor and Zilyana come to help, the alliance
 *                               breaks, a four-way battle in the Temple of Lost Ancients.
 *   III  The Ritual           - war-weary Saradominists (Ashuelot Reis) follow a stranger's "ritual
 *                               to wake Guthix" - it wakes Nex instead; the stranger is Sliske.
 *   IV   The Four United      - Nex breaks out and slaughters every side; the four generals join
 *                               forces, drive her back past the Frozen Door and reseal it.
 *   V    Frozen in Time       - a follower of Guthix freezes the whole temple; the voice behind the door.
 *
 * The scene plays in a private copy of the God Wars Dungeon and the Ancient Prison. You watch it
 * invisible (as ::invis) and locked; the camera follows whoever acts. Units in ./gwdscene/:
 *   Common   data and small helpers      Stage   the private map copy
 *   Scene    the timeline player         Commands the commands
 */
const Common = require("./gwdscene/Common.GwdScene");
const Commands = require("./gwdscene/Commands.GwdScene");

module.exports = {
  name: "GwdScene",
  description: "God Wars story cutscenes: ::gwdscene1 (how Nex was imprisoned).",
  members: true,
  register(api) {
    const { PlayerRights } = api.core;
    Common.init(api);
    api.registerCommand("gwdscene1", Commands.gwdscene1, PlayerRights.DEVELOPER, "God Wars story: how Nex was imprisoned (::gwdscene1 [act 1-5])");
    api.registerCommand("gwdskip", Commands.gwdskip, PlayerRights.DEVELOPER, "In a God Wars story scene: skip to the end");
    api.registerCommand("gwdreload", Commands.gwdreload, PlayerRights.DEVELOPER, "Reload plugins/bosses/gwdscene/data/*.json");
  },
};
