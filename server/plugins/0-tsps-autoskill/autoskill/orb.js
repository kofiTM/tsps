"use strict";
// The Auto-skill orb: a minimap orb mounted in the slot OSRS keeps for its Store orb (orbs:orb_store). tsps never
// shows the Store orb, so the slot is free, and the cache's own layout has it in every gameframe; while the Activity
// Adviser shows, the orb sits right of it (SPOT). It's built as the Adviser's is, from the game's own sprites: the
// orbs' ring, a coloured face and an icon. The face stays yellow; while the player is auto-skilling the ring is
// lit, with the orbs' own brighter ring (the one they show under the mouse).

const ORB_GROUP_ID = 30406;
const ORBS_GROUP = 160;
const STORE_ORB_SLOT = (ORBS_GROUP << 16) | 43;
const ORB = { size: 34, face: 26 };
// The minimap orbs' round backing (orbs:cr_backing) and its brighter ring; a yellow face in the style of the
// Adviser's orange one (sprite 4547); and a golden flaming emblem (sprite 5220, seen nowhere else on screen). Each
// is drawn at its own size, so no pixel is scaled.
const BACKING_SPRITE = 2138;
const FACE_SPRITE = 1062;
const LIT_RING_SPRITE = 3517;
const SKILLING_ICON_SPRITE = 5220;
const ICON = { width: 24, height: 24 };
// Where the orb sits. Its slot is the store orb's, and the game moves the Activity Adviser into that slot whenever
// the store button is off (script 8219), which in tsps it always is; drawn after the orb, the Adviser hides it. So
// while the Adviser shows, the orb moves on to the next place along the arc, right of the Adviser.
const SPOT = { adviserSlot: { x: 85, y: 143 }, besideAdviser: { x: 118, y: 149 } };

// There was a bank orb here too, right of this one, which opened the banks window. Luka had it taken away on 11-13:
// two orbs of ours on the arc is enough, and the banks window is now the auto-skill orb's own right-click "Banks"
// (and ::banks), where it costs no room at all. Its old place along the arc is the contracts orb's now.
const ORBS_ROOT = (ORBS_GROUP << 16) | 0;

const COMPONENT = { ROOT: 0, BACKING: 1, FACE: 2, LIT_RING: 3, ICON: 4, CLICK: 5 };

const rail = require("./orbRail");

/** An orb's widgets: the ring, its face, the lit ring (hidden), its icon and the click (its menu's `actions`), on
 *  `root`. */
function orbGroup(widgets, groupId, { root, face, icon, iconSize = ICON, label, actions = ["Open"] }) {
  const { createWidgetGroup, FLAG_OP1, FLAG_OP2, FLAG_OP3, TYPE_GRAPHIC, TYPE_RECTANGLE } = widgets;
  const group = createWidgetGroup(groupId);
  const { add } = group;
  const top = add(COMPONENT.ROOT, -1, root);
  const centred = (width, height = width) => ({ rawWidth: width, rawHeight: height, width, height, xPositionMode: 1, yPositionMode: 1 });
  add(COMPONENT.BACKING, top, { type: TYPE_GRAPHIC, spriteId: BACKING_SPRITE, ...centred(ORB.size) });
  add(COMPONENT.FACE, top, { type: TYPE_GRAPHIC, spriteId: face, ...centred(ORB.face) });
  add(COMPONENT.LIT_RING, top, { type: TYPE_GRAPHIC, spriteId: LIT_RING_SPRITE, ...centred(ORB.size), hidden: true, isHidden: true });
  add(COMPONENT.ICON, top, { type: TYPE_GRAPHIC, spriteId: icon, ...centred(iconSize.width, iconSize.height) });
  add(COMPONENT.CLICK, top, {
    type: TYPE_RECTANGLE, filled: true, opacity: 255, ...centred(ORB.face),
    actions, opBase: `<col=ff9040>${label}</col>`, flags: [FLAG_OP1, FLAG_OP2, FLAG_OP3].slice(0, actions.length).reduce((sum, bit) => sum | bit, 0),
  });
  return { groupId, widgets: group.widgets };
}

// The auto-skill orb's menu: one option, Open, and it opens the auto-skill window (window.js) -- and closes it again
// when the window is already up, so the orb toggles it. Luka on 11-13: a left-click is the window, and there is no
// right-click menu on it at all. Banks was a right-click option under it (it has ::banks), and before that the
// left-click opened a simpler autopilot window, which is gone ("we don't need a simple mode anymore; this covers
// everything").
const ORB_ACTIONS = ["Open"];

function buildOrb(widgets) {
  return orbGroup(widgets, ORB_GROUP_ID, { root: { widthMode: 1, heightMode: 1 }, face: FACE_SPRITE, icon: SKILLING_ICON_SPRITE, label: "Auto-skill", actions: ORB_ACTIONS });
}

/** Puts the orb in the minimap's orbs (right of the Activity Adviser while `adviser` shows), lit while `running`. */
function mountOrb(player, running, adviser) {
  const sender = player.getPacketSender();
  sender.sendSubInterface(STORE_ORB_SLOT, ORB_GROUP_ID, 1);
  const spot = adviser ? SPOT.besideAdviser : SPOT.adviserSlot;
  sender.sendInterfacePosition(STORE_ORB_SLOT, spot.x, spot.y);
  showRunning(player, running);
}

function showRunning(player, running) {
  player.getPacketSender().sendInterfaceDisplayState((ORB_GROUP_ID << 16) | COMPONENT.LIT_RING, !running);
}

const ORB_BUTTON = (ORB_GROUP_ID << 16) | COMPONENT.CLICK;

module.exports = {
  ORB_GROUP_ID, ORBS_GROUP, ORBS_ROOT, STORE_ORB_SLOT, ORB_BUTTON, ORB_ACTIONS,
  rail, buildOrb, mountOrb, showRunning, orbGroup, SPOT, COMPONENT,
};
