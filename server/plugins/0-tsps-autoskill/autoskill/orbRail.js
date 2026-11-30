"use strict";
// The orbs' rail: one host group on the minimap orbs' root, so more than one of our add-ons can hang an orb there.
//
// The orbs' own group (160) has exactly one component big enough to hold an orb of ours: its root, 160:0, the whole
// orbs area. 160:51 is 1x1 and 160:1 is 0x0, and the client draws a mounted group clipped to its host's bounds
// (renderWidgetTree: "rendered at the container's (x,y) and clipped to the container bounds"), so neither can show
// anything. Every other component of 160 is one of the game's own orbs.
//
// Only one group can live at a component: the server keeps one sub-interface per target uid
// (PacketSender.rememberSubInterface) and the client one container per group (WidgetManager.openSubInterface), and
// both drop whatever was there before. So the second add-on to mount at 160:0 took the first one's orb away --
// which is how the bank orb disappeared the day the contracts orb arrived (11-13).
//
// 160:0 therefore holds this one rail instead, a group of nothing but full-size layers, a slot to an orb. An orb is
// still its own group with its own look and its own clicks; it is mounted into its slot and placed along the arc as
// it was before. Re-opening a group at a container closes whatever was nested inside it, so mounting the rail
// mounts every orb on it again, whichever add-on asked.
//
// An add-on that has this file calls `register` with its own widgets (the definition is the same whoever builds it,
// and registering is last-wins), `attach` once for its orb, and `mount` wherever it mounted before.

const ORBS_GROUP = 160;
const ORBS_ROOT = (ORBS_GROUP << 16) | 0;
const RAIL_GROUP_ID = 30412;
const RAIL_ROOT = 0;
/** Slots run from component 1. Four is more orbs than the arc has room for beside the game's own. */
const FIRST_SLOT = 1;
const SLOTS = 4;

/** The orbs on the rail, by the name their add-on claimed: shared between add-ons, since this file is one module. */
const orbs = new Map();

const railUid = (component) => (RAIL_GROUP_ID << 16) | component;

/** The rail itself: a full-size root and its full-size slots, so a slot's orb has the whole orbs area to sit in. */
function buildRail(widgets) {
  const { createWidgetGroup } = widgets;
  const group = createWidgetGroup(RAIL_GROUP_ID);
  const { add } = group;
  const top = add(RAIL_ROOT, -1, { widthMode: 1, heightMode: 1 });
  for (let index = 0; index < SLOTS; index++) add(FIRST_SLOT + index, top, { widthMode: 1, heightMode: 1 });
  return { groupId: RAIL_GROUP_ID, widgets: group.widgets };
}

/** The rail as a custom interface. Every add-on that uses it registers it; they all build the same group. */
const register = (api, widgets) => api.registerCustomInterface(buildRail(widgets));

/**
 * An orb's place on the rail, claimed once at startup under a name of its add-on's choosing.
 *
 *   groupId  the orb's own group        root     the component of it to place (its root)
 *   place    (player) => {x, y} along the arc, or null for a player who shouldn't see it
 *   after    (player) => void, run once it is mounted: anything the mount reset, such as a lit ring
 */
function attach(key, orb) {
  const slot = orbs.get(key)?.slot ?? FIRST_SLOT + orbs.size;
  if (slot >= FIRST_SLOT + SLOTS) throw new Error(`[tsps-orb-rail] the rail has no slot left for ${key}`);
  orbs.set(key, { root: 0, ...orb, slot });
  return slot;
}

/** The rail on the orbs' root, and every orb attached to it back in its own slot and place. */
function mount(player) {
  const sender = player.getPacketSender();
  sender.sendSubInterface(ORBS_ROOT, RAIL_GROUP_ID, 1);
  for (const orb of orbs.values()) {
    const spot = orb.place?.(player) ?? null;
    if (!spot) {
      sender.closeSubInterface?.(railUid(orb.slot));
      continue;
    }
    sender.sendSubInterface(railUid(orb.slot), orb.groupId, 1);
    sender.sendInterfacePosition((orb.groupId << 16) | orb.root, spot.x, spot.y);
    orb.after?.(player);
  }
}

module.exports = { ORBS_GROUP, ORBS_ROOT, RAIL_GROUP_ID, RAIL_ROOT, FIRST_SLOT, SLOTS, orbs, buildRail, register, attach, mount };
