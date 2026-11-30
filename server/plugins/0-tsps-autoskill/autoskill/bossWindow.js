"use strict";
// Server custom (kofi, 2026-11-26): the Auto-bossing window, the Auto-bossing orb's (bossOrb.js). Its first page is
// two buttons, Solo bosses and Group bosses; either opens that kind's bosses (../data/bosses.json) as a grid of
// buttons, each with the boss's picture and name, pages turned by the arrows, with Back to the two buttons. Picking
// a boss marks it and says so at the foot, with Go there beside it when the boss has a trip (bossTrips.js, kofi
// 2026-11-28: "add the trips to the player auto-bossing"): the walk to the way in to its lair. The fight itself is
// still to come for every boss but one. Player-only, and it touches nothing the progressive bots' Auto-skill uses.
//
// A boss with a run (kofi 2026-11-28 00:28 and 00:52: Nex, bossNex.js) says at the foot where the run has to be
// started ("make sure there is a warning that the auto skill has to be started in the nex lobby"), and shows Start in
// Go there's place once the player is there. Start closes the window: the run asks how many bots in the chatbox.
//
// Laid out as the Auto-skill window's "Choose a skill" grid is (atlas-window.js; kofi 08:08: "look a little more like
// the one on the right"): the same size, four buttons across in the same colours. A boss's picture is an item's (its
// pet, or a drop of its own: `icon` in the list), which the cache already has.

const BOSSES = (() => {
  try { return require("../data/bosses.json").bosses ?? []; } catch { return []; }
})();

const GROUP_ID = 30414;
const MAIN_MODAL = (161 << 16) | 16;
const FRAME_SCRIPT = 227;
const MODAL = { width: 512, height: 330 };
const MARGIN = 10;
const TITLE_Y = 34;
const SMALL = 18;
const BACK = { width: 44 };
const PAGE = { textWidth: 74 };
PAGE.nextX = MODAL.width - MARGIN - SMALL;
PAGE.textX = PAGE.nextX - 2 - PAGE.textWidth;
PAGE.prevX = PAGE.textX - 2 - SMALL;
// The bosses' grid: an item's picture is 36x32, so a button is taller than a skill's.
const GRID = { y: 59, columns: 4, rows: 6, width: 119, height: 34, gap: 5 };
const CELLS = GRID.columns * GRID.rows;
const ICON = { width: 36, height: 32 };
// The first page's two buttons, side by side.
const KIND_BUTTON = { y: GRID.y, width: (MODAL.width - 2 * MARGIN - GRID.gap) / 2, height: 112 };

const FONT_SMALL = 494;
const FONT_BOLD = 496;
const COLOUR = { title: 0xff981f, header: 0xffd27f, text: 0xe8ded0, muted: 0xc5b79b, button: 0x2b241b, hover: 0x3a3125 };

const COMPONENT = {
  ROOT: 0, FRAME: 1, HEADER: 10, EMPTY: 12, NOTE: 13,
  PAGE_PREV: 20, PAGE_PREV_LABEL: 21, PAGE_NEXT: 22, PAGE_NEXT_LABEL: 23, PAGE_TEXT: 24,
  BACK: 30, BACK_LABEL: 31,
  SOLO: 40, SOLO_TITLE: 41, SOLO_COUNT: 42, SOLO_ABOUT: 43,
  GROUP: 50, GROUP_TITLE: 51, GROUP_COUNT: 52, GROUP_ABOUT: 53,
  GO: 60, GO_LABEL: 61,
  START: 62, START_LABEL: 63,
};
// The foot's Go there (a picked boss's trip), on its right.
const GO = { width: 76, height: 20 };
const CELL = 100;
const CELL_ICON = 150;
const CELL_NAME = 200;

const KINDS = {
  solo: { title: "Solo bosses", about: "Bosses fought alone.", button: COMPONENT.SOLO, parts: [COMPONENT.SOLO, COMPONENT.SOLO_TITLE, COMPONENT.SOLO_COUNT, COMPONENT.SOLO_ABOUT] },
  group: { title: "Group bosses", about: "Raids and bosses fought in a team.", button: COMPONENT.GROUP, parts: [COMPONENT.GROUP, COMPONENT.GROUP_TITLE, COMPONENT.GROUP_COUNT, COMPONENT.GROUP_ABOUT] },
};
const LIST_PARTS = [COMPONENT.BACK, COMPONENT.BACK_LABEL];
const PAGE_PARTS = [COMPONENT.PAGE_PREV, COMPONENT.PAGE_PREV_LABEL, COMPONENT.PAGE_NEXT, COMPONENT.PAGE_NEXT_LABEL, COMPONENT.PAGE_TEXT];

const uid = (component) => (GROUP_ID << 16) | component;
const allOps = (count) => Array.from({ length: count }, (_, index) => 1 << (index + 1)).reduce((sum, bit) => sum | bit, 0);
const hasIcon = (boss) => Number.isInteger(boss?.icon) && boss.icon >= 0;
/** A kind's bosses, by name. */
const bossesOf = (kind) => BOSSES.filter((boss) => boss.kind === kind).sort((a, b) => a.name.replace(/^The /, "").localeCompare(b.name.replace(/^The /, "")));

function buildBossWindow(widgets) {
  const { createWidgetGroup, TYPE_TEXT, TYPE_GRAPHIC, TYPE_RECTANGLE } = widgets;
  const group = createWidgetGroup(GROUP_ID);
  const { add } = group;
  const root = add(COMPONENT.ROOT, -1, {
    rawWidth: MODAL.width, rawHeight: MODAL.height, width: MODAL.width, height: MODAL.height, xPositionMode: 1, yPositionMode: 1,
  });
  add(COMPONENT.FRAME, root, { widthMode: 1, heightMode: 1, width: MODAL.width, height: MODAL.height });
  const hidden = { hidden: true, isHidden: true };
  const ops = (actions) => ({ actions, flags: allOps(actions.length) });
  const at = (x, y, width, height) => ({ rawX: x, rawY: y, rawWidth: width, rawHeight: height, width, height });
  const text = (component, place, overrides = {}) => add(component, root, {
    type: TYPE_TEXT, ...place, text: "", fontId: FONT_SMALL, textColor: COLOUR.text, textShadowed: true, yTextAlignment: 1, ...overrides,
  });
  const rect = (component, place, overrides = {}) => add(component, root, { type: TYPE_RECTANGLE, ...place, filled: true, ...overrides });
  const item = (component, place, overrides = {}) => add(component, root, { type: TYPE_GRAPHIC, ...place, itemQuantityMode: 0, ...overrides });
  const button = (component, labelComponent, place, label, action) => {
    rect(component, place, { color: COLOUR.button, mouseOverColor: COLOUR.hover, ...ops([action]), ...hidden });
    text(labelComponent, place, { text: label, textColor: COLOUR.header, xTextAlignment: 1, fontId: FONT_BOLD, ...hidden });
  };
  const width = MODAL.width - 2 * MARGIN;

  // The title row: what's shown, and on a list, Back and its pages.
  button(COMPONENT.BACK, COMPONENT.BACK_LABEL, at(MARGIN, TITLE_Y + 3, BACK.width, SMALL), "Back", "Back");
  text(COMPONENT.HEADER, at(MARGIN, TITLE_Y, 300, 24), { fontId: FONT_BOLD, textColor: COLOUR.header });
  button(COMPONENT.PAGE_PREV, COMPONENT.PAGE_PREV_LABEL, at(PAGE.prevX, TITLE_Y + 3, SMALL, SMALL), "<lt>", "Previous page");
  text(COMPONENT.PAGE_TEXT, at(PAGE.textX, TITLE_Y + 3, PAGE.textWidth, SMALL), { textColor: COLOUR.muted, xTextAlignment: 1, ...hidden });
  button(COMPONENT.PAGE_NEXT, COMPONENT.PAGE_NEXT_LABEL, at(PAGE.nextX, TITLE_Y + 3, SMALL, SMALL), "<gt>", "Next page");

  // The first page: Solo bosses and Group bosses.
  Object.values(KINDS).forEach((kind, index) => {
    const x = MARGIN + index * (KIND_BUTTON.width + GRID.gap);
    const [box, title, count, about] = kind.parts;
    rect(box, at(x, KIND_BUTTON.y, KIND_BUTTON.width, KIND_BUTTON.height), { color: COLOUR.button, mouseOverColor: COLOUR.hover, ...ops([kind.title]) });
    text(title, at(x, KIND_BUTTON.y + 24, KIND_BUTTON.width, 22), { text: kind.title, fontId: FONT_BOLD, textColor: COLOUR.title, xTextAlignment: 1 });
    text(count, at(x, KIND_BUTTON.y + 48, KIND_BUTTON.width, 18), { xTextAlignment: 1 });
    text(about, at(x + 8, KIND_BUTTON.y + 68, KIND_BUTTON.width - 16, 30), { text: kind.about, textColor: COLOUR.muted, xTextAlignment: 1, yTextAlignment: 0 });
  });

  // A kind's bosses: a button each, its picture and its name.
  text(COMPONENT.EMPTY, at(MARGIN + 8, GRID.y + 4, width - 16, 40), { textColor: COLOUR.muted, yTextAlignment: 0, ...hidden });
  for (let index = 0; index < CELLS; index++) {
    const x = MARGIN + (index % GRID.columns) * (GRID.width + GRID.gap);
    const y = GRID.y + Math.floor(index / GRID.columns) * (GRID.height + GRID.gap);
    rect(CELL + index, at(x, y, GRID.width, GRID.height), { color: COLOUR.button, mouseOverColor: COLOUR.hover, ...ops(["Pick"]), ...hidden });
    item(CELL_ICON + index, at(x + 2, y + 1, ICON.width, ICON.height), hidden);
    text(CELL_NAME + index, at(x + ICON.width + 5, y, GRID.width - ICON.width - 8, GRID.height), hidden);
  }

  // The foot: a word on what to do, or on the boss picked, and Go there for a boss with a trip.
  text(COMPONENT.NOTE, at(MARGIN, MODAL.height - MARGIN - 24, width - GO.width - 6, 24), { textColor: COLOUR.muted });
  button(COMPONENT.GO, COMPONENT.GO_LABEL, at(MODAL.width - MARGIN - GO.width, MODAL.height - MARGIN - 22, GO.width, GO.height), "Go there", "Go there");
  // Start, a boss's run (bossNex.js), in Go there's place: shown instead of it where the run can be started.
  button(COMPONENT.START, COMPONENT.START_LABEL, at(MODAL.width - MARGIN - GO.width, MODAL.height - MARGIN - 22, GO.width, GO.height), "Start", "Start");
  return { groupId: GROUP_ID, widgets: group.widgets };
}

/**
 * The window's state and drawing. `onPick(player, boss)` hears a boss picked (optional). `trips` (bossTrips.js, optional):
 * `whyNot(boss)` says why a boss has no trip (null: it has one) and `start(player, boss)` sets the player off (why not,
 * or null once they're walking). `runs` (bossNex.js, optional): `has(boss)` a boss with a run, `here(player)` whether the
 * player is where it starts, `note(player, { canGo })` its words at the foot, `whyNot(player)` and `start(player)`.
 */
function createBossWindow({ onPick, trips = null, runs = null } = {}) {
  const lists = { solo: bossesOf("solo"), group: bossesOf("group") };
  const views = new WeakMap();
  const view = (player) => {
    let state = views.get(player);
    if (!state) views.set(player, (state = { kind: null, page: 0, picked: null, refused: null }));
    return state;
  };
  const isOpen = (player) => player.getInterfaceId?.() === GROUP_ID;
  const rowsOf = (state) => lists[state.kind] ?? [];
  const pages = (state) => Math.max(1, Math.ceil(rowsOf(state).length / CELLS));

  function open(player) {
    const state = view(player);
    state.kind = null;
    state.page = 0;
    state.picked = null;
    state.refused = null;
    player.setInterfaceId(GROUP_ID);
    player.getPacketSender().sendSubInterface(MAIN_MODAL, GROUP_ID, 0, { postScripts: [{ scriptId: FRAME_SCRIPT, args: [uid(COMPONENT.FRAME), "Auto-bossing"] }] });
    render(player);
  }

  function toggle(player) {
    if (isOpen(player)) player.getPacketSender().sendInterfaceRemoval();
    else open(player);
  }

  function render(player) {
    if (!isOpen(player)) return;
    const state = view(player);
    const sender = player.getPacketSender();
    const set = (component, text) => sender.sendString(text, uid(component));
    const show = (component, visible) => sender.sendInterfaceDisplayState(uid(component), !visible);
    const listing = state.kind != null;

    for (const [key, kind] of Object.entries(KINDS)) {
      for (const component of kind.parts) show(component, !listing);
      if (!listing) set(kind.parts[2], `${lists[key].length} bosses`);
    }
    for (const component of LIST_PARTS) show(component, listing);
    const total = listing ? pages(state) : 1;
    for (const component of PAGE_PARTS) show(component, listing && total > 1);
    if (listing && total > 1) set(COMPONENT.PAGE_TEXT, `Page ${state.page + 1} of ${total}`);
    sender.sendInterfacePosition?.(uid(COMPONENT.HEADER), listing ? MARGIN + BACK.width + 8 : MARGIN, TITLE_Y);
    set(COMPONENT.HEADER, listing ? `${KINDS[state.kind].title} (${rowsOf(state).length})` : "Choose a kind of boss");

    const cells = listing ? rowsOf(state).slice(state.page * CELLS, state.page * CELLS + CELLS) : [];
    const empty = listing && rowsOf(state).length === 0;
    show(COMPONENT.EMPTY, empty);
    if (empty) set(COMPONENT.EMPTY, "No bosses are listed here yet.");
    for (let index = 0; index < CELLS; index++) {
      const boss = cells[index];
      show(CELL + index, Boolean(boss));
      show(CELL_NAME + index, Boolean(boss));
      show(CELL_ICON + index, hasIcon(boss));
      if (!boss) continue;
      if (hasIcon(boss)) sender.sendItemOnInterfaces?.(uid(CELL_ICON + index), boss.icon, 1);
      set(CELL_NAME + index, boss.name === state.picked ? `<col=ffffff>${boss.name}</col>` : boss.name);
    }

    const picked = listing ? rowsOf(state).find((boss) => boss.name === state.picked) : null;
    // A picked boss with a trip: Go there walks the player to the way in. The fight is theirs for now.
    const noTrip = picked ? (trips ? trips.whyNot(picked) : "Auto-bossing runs are coming soon.") : null;
    // A picked boss with a run: where it has to be started is said, and Start takes Go there's place once they're there.
    let runNote = null;
    let canStart = false;
    if (picked && runs) {
      try {
        if (runs.has(picked)) {
          canStart = runs.here(player) === true;
          runNote = String(runs.note(player, { canGo: Boolean(trips) && !noTrip && !canStart }) ?? "");
        }
      } catch (error) {
        runNote = null;
        canStart = false;
        console.warn(`[tsps-autoskill] auto-bossing run couldn't be described: ${error?.stack ?? error}`);
      }
    }
    const canGo = Boolean(picked) && Boolean(trips) && !noTrip && !canStart;
    show(COMPONENT.GO, canGo);
    show(COMPONENT.GO_LABEL, canGo);
    show(COMPONENT.START, canStart);
    show(COMPONENT.START_LABEL, canStart);
    const about = picked ? `<col=ffffff>${picked.name}</col>${picked.where ? ` (${picked.where})` : ""}` : "";
    // A run's words are long: its boss goes by its name alone there.
    const lead = picked && runNote != null ? `<col=ffffff>${picked.name}</col>` : about;
    set(COMPONENT.NOTE, !listing ? "Pick Solo or Group to see its bosses."
      : !picked ? "Pick a boss."
        : state.refused ? `${lead}: ${state.refused}`
          : runNote != null ? `${lead}: ${runNote}`
            : canGo ? `${about}: Go there walks you to it. The fight isn't automated yet.`
              : `${about}: ${noTrip}`);
  }

  function onClick({ player, buttonId }) {
    if (!isOpen(player)) return false;
    const state = view(player);
    const component = buttonId & 0xffff;
    const kind = Object.keys(KINDS).find((key) => KINDS[key].button === component);
    if (kind && state.kind == null) {
      state.kind = kind;
      state.page = 0;
      state.picked = null;
      state.refused = null;
    } else if (component === COMPONENT.BACK) {
      state.kind = null;
      state.picked = null;
      state.refused = null;
    } else if (state.kind != null && (component === COMPONENT.PAGE_PREV || component === COMPONENT.PAGE_NEXT)) {
      const total = pages(state);
      state.page = (state.page + (component === COMPONENT.PAGE_NEXT ? 1 : total - 1)) % total;
    } else if (state.kind != null && component >= CELL && component < CELL + CELLS) {
      const boss = rowsOf(state)[state.page * CELLS + (component - CELL)];
      if (boss) {
        state.picked = boss.name;
        state.refused = null;
        onPick?.(player, boss);
      }
    } else if (component === COMPONENT.GO && state.kind != null && state.picked && trips) {
      // Go there: the trip starts and the window closes; a trip that can't start says why at the foot.
      const boss = rowsOf(state).find((entry) => entry.name === state.picked);
      let refused = "That boss isn't on the list.";
      try {
        refused = boss ? trips.start(player, boss) : refused;
      } catch (error) {
        refused = "The walk couldn't start.";
        console.warn(`[tsps-autoskill] auto-bossing trip failed to start: ${error?.stack ?? error}`);
      }
      if (!refused) {
        player.getPacketSender().sendInterfaceRemoval();
        return true;
      }
      state.refused = refused;
    } else if (component === COMPONENT.START && state.kind != null && state.picked && runs) {
      // Start: a run that can't start says why at the foot. One that can closes the window first, as it asks how many
      // bots in the chatbox, which a closing window would take down with it.
      const boss = rowsOf(state).find((entry) => entry.name === state.picked);
      let refused = "That boss isn't on the list.";
      try {
        refused = boss && runs.has(boss) ? runs.whyNot(player) : refused;
      } catch (error) {
        refused = "Auto-bossing couldn't start.";
        console.warn(`[tsps-autoskill] auto-bossing run couldn't be checked: ${error?.stack ?? error}`);
      }
      if (!refused) {
        player.getPacketSender().sendInterfaceRemoval();
        let late = null;
        try {
          late = runs.start(player);
        } catch (error) {
          late = "Auto-bossing couldn't start.";
          console.warn(`[tsps-autoskill] auto-bossing run failed to start: ${error?.stack ?? error}`);
        }
        if (late) player.getPacketSender().sendMessage(late);
        return true;
      }
      state.refused = refused;
    }
    render(player);
    return true;
  }

  const clickable = [
    COMPONENT.BACK, COMPONENT.PAGE_PREV, COMPONENT.PAGE_NEXT, COMPONENT.SOLO, COMPONENT.GROUP, COMPONENT.GO, COMPONENT.START,
    ...Array.from({ length: CELLS }, (_, index) => CELL + index),
  ].map(uid);

  return { open, toggle, render, onClick, clickable, isOpen, lists };
}

module.exports = { GROUP_ID, COMPONENT, CELL, CELL_ICON, CELL_NAME, CELLS, buildBossWindow, createBossWindow };
