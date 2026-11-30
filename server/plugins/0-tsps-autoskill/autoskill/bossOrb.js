"use strict";
// Server custom (kofi, 2026-11-24): the Auto-bossing orb, next to the Auto-skill orb (orb.js) and built the same way:
// the orbs' ring, a face and an icon. Its face and icon are pictures of its own (crossed swords over a skull on a red
// face), which the client draws under sprite ids the cache doesn't use (-301 icon, -302 face: client
// game/plugins/botlookup/BotLookupPlugin.ts, PNGs in client/public/tsps). It rides the orbs' rail (orbRail.js), one
// place further along the arc than the Auto-skill orb. Auto-bossing itself is to come: for now its click says so.

const { orbGroup, SPOT, COMPONENT, rail } = require("./orb");

const BOSS_ORB_GROUP_ID = 30413;
const ICON_SPRITE = -301;
const FACE_SPRITE = -302;
const ICON = { width: 24, height: 24 };
const ACTIONS = ["Open"];
// One place right of the Auto-skill orb, which sits at SPOT.adviserSlot, or SPOT.besideAdviser while the Activity
// Adviser shows: the same step along the arc again.
const step = { x: SPOT.besideAdviser.x - SPOT.adviserSlot.x, y: SPOT.besideAdviser.y - SPOT.adviserSlot.y };
const NEXT = {
  adviserSlot: SPOT.besideAdviser,
  besideAdviser: { x: SPOT.besideAdviser.x + step.x, y: SPOT.besideAdviser.y + step.y - 2 },
};

function buildBossOrb(widgets) {
  return orbGroup(widgets, BOSS_ORB_GROUP_ID, {
    // Its root is the orb's own size: the rail places the root itself (the Auto-skill orb's slot is moved instead), and a
    // full-size root put the centred orb a whole orbs-area to the right, out of sight (kofi 16:29: not there).
    root: { rawWidth: 34, rawHeight: 34, width: 34, height: 34 }, face: FACE_SPRITE, icon: ICON_SPRITE, iconSize: ICON, label: "Auto-bossing", actions: ACTIONS,
  });
}

/** Claims the orb's slot on the rail. `place(player)` is where it shows, or null for a player who shouldn't see it. */
function attachBossOrb(place) {
  return rail.attach("auto-bossing", { groupId: BOSS_ORB_GROUP_ID, root: COMPONENT.ROOT, place });
}

const BOSS_ORB_BUTTON = (BOSS_ORB_GROUP_ID << 16) | COMPONENT.CLICK;

module.exports = { BOSS_ORB_GROUP_ID, BOSS_ORB_BUTTON, NEXT, buildBossOrb, attachBossOrb };
