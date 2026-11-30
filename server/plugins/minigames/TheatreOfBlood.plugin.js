"use strict";

/**
 * Theatre of Blood: parties at Ver Sinhaza, the raid's rooms in their private copy of the
 * theatre, and the retrieval chest. Each unit lives in ./tob/; add one line per unit.
 */
module.exports = {
  name: "TheatreOfBlood",
  members: true,
  register(api) {
    require("./tob/Entry.TheatreOfBlood")(api);
    require("./tob/Lobby.TheatreOfBlood")(api);
    require("./tob/Raid.TheatreOfBlood")(api);
    require("./tob/Retrieval.TheatreOfBlood")(api);
    require("./tob/Supplies.TheatreOfBlood")(api);
    require("./tob/Maiden.TheatreOfBlood")(api);
    require("./tob/Bloat.TheatreOfBlood")(api);
    require("./tob/Nylocas.TheatreOfBlood")(api);
    require("./tob/Sotetseg.TheatreOfBlood")(api);
    require("./tob/Xarpus.TheatreOfBlood")(api);
    require("./tob/Verzik.TheatreOfBlood")(api);
    require("./tob/Rewards.TheatreOfBlood")(api);
    require("./tob/InfoBoard.TheatreOfBlood")(api);
    require("./tob/Residents.TheatreOfBlood")(api);
    require("./tob/Commands.TheatreOfBlood")(api);
    require("./tob/Bots.TheatreOfBlood")(api);
    // Server custom (kofi, 2026-11-22): /lft in the Grouping channel brings a bot team to Ver Sinhaza.
    require("./tob/GroupFinder.TheatreOfBlood")(api);
  },
};
