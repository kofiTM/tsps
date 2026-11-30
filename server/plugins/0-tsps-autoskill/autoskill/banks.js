"use strict";
// The banks window, the bank orb's (orb.js): every bank auto-skill knows of (scan.js banks: its bankers anywhere, and
// the booths and chests about), nearest first, with how far and which way. One is picked (OSRS's radio buttons; the
// nearest to start with), and Go to walks the player there (driver.js walkTo: the travel planner's route, with their
// own clicks; free, and any click of theirs stops it). While they walk, the window says where to, with Stop.
//
// Laid out as tsps's windows are: the standard frame and title, a list with pages turned by the arrows above it, and
// OSRS's green button bottom right.

const { tileOf } = require("./scan");

const GROUP_ID = 30409;
const MAIN_MODAL = (161 << 16) | 16;
const FRAME_SCRIPT = 227;
const MODAL = { width: 380, height: 300 };
const MARGIN = 12;
const HEADER_Y = 38;
const ROWS_Y = 60;
const ROWS = 8;
const ROW_PITCH = 22;
const SMALL = 18;
const PAGE = { prevX: 254, textX: 274, textWidth: 74, nextX: MODAL.width - MARGIN - SMALL };
// OSRS's green button, the login screen's (titlebutton, 147x41), at 4/5 of its size, as the presets window has it.
const MAIN_BUTTON_SPRITE = 500;
const MAIN_BUTTON = { width: 118, height: 33 };
// options_radio_buttons: off, and on.
const RADIO = { off: 697, on: 699 };

const FONT_SMALL = 494;
const FONT_BOLD = 496;
const COLOUR_TITLE = 0xff981f;
const COLOUR_HEADER = 0xffd27f;
const COLOUR_TEXT = 0xe8ded0;
const COLOUR_MUTED = 0xc5b79b;
const COLOUR_PANEL = 0x211b16;
const COLOUR_MAIN_LABEL = 0xffffff;
const BUTTON_COLOUR = 0x2b241b;
const BUTTON_HOVER_COLOUR = 0x3a3125;

const COMPONENT = {
  ROOT: 0, FRAME: 1, HEADER: 10, PANEL: 11, EMPTY: 12, NOTE: 13,
  PAGE_PREV: 20, PAGE_PREV_LABEL: 21, PAGE_NEXT: 22, PAGE_NEXT_LABEL: 23, PAGE_TEXT: 24,
  GO: 30, GO_LABEL: 31, STOP: 32, STOP_LABEL: 33,
};
const ROW = 100;
const RADIO_OFF = 110;
const RADIO_ON = 120;
const NAME = 130;
const WHERE = 140;

// Every bank, however far (the bank orb lists them all).
const EVERYWHERE = { radius: Infinity, max: Infinity };
const EMPTY = "No bank is known from here.";

const uid = (component) => (GROUP_ID << 16) | component;
const allOps = (count) => Array.from({ length: count }, (_, index) => 1 << (index + 1)).reduce((sum, bit) => sum | bit, 0);

function buildBanks(widgets) {
  const { createWidgetGroup, FLAG_OP1, TYPE_TEXT, TYPE_GRAPHIC, TYPE_RECTANGLE } = widgets;
  const group = createWidgetGroup(GROUP_ID);
  const { add } = group;
  const root = add(COMPONENT.ROOT, -1, {
    rawWidth: MODAL.width, rawHeight: MODAL.height, width: MODAL.width, height: MODAL.height, xPositionMode: 1, yPositionMode: 1,
  });
  add(COMPONENT.FRAME, root, { widthMode: 1, heightMode: 1, width: MODAL.width, height: MODAL.height });
  const hidden = { hidden: true, isHidden: true };
  const ops = (actions) => ({ actions, flags: allOps(actions.length) });
  const text = (component, x, y, width, height, overrides = {}) => add(component, root, {
    type: TYPE_TEXT, rawX: x, rawY: y, rawWidth: width, rawHeight: height, width, height, text: "",
    fontId: FONT_SMALL, textColor: COLOUR_TEXT, textShadowed: true, yTextAlignment: 1, ...overrides,
  });
  const graphic = (component, x, y, width, height, spriteId, overrides = {}) => add(component, root, {
    type: TYPE_GRAPHIC, rawX: x, rawY: y, rawWidth: width, rawHeight: height, width, height, spriteId, ...overrides,
  });
  const rect = (component, x, y, width, height, overrides = {}) => add(component, root, {
    type: TYPE_RECTANGLE, rawX: x, rawY: y, rawWidth: width, rawHeight: height, width, height, filled: true, ...overrides,
  });
  const small = (component, labelComponent, x, y, label, action) => {
    rect(component, x, y, SMALL, SMALL, { color: BUTTON_COLOUR, mouseOverColor: BUTTON_HOVER_COLOUR, textColor: BUTTON_COLOUR, opacity: 32, ...ops([action]), ...hidden });
    text(labelComponent, x, y, SMALL, SMALL, { text: label, textColor: COLOUR_HEADER, xTextAlignment: 1, fontId: FONT_BOLD, ...hidden });
  };
  const width = MODAL.width - 2 * MARGIN;

  // The header: what the list is, and its pages.
  text(COMPONENT.HEADER, MARGIN, HEADER_Y, 200, 18, { text: "Nearest first", textColor: COLOUR_HEADER });
  small(COMPONENT.PAGE_PREV, COMPONENT.PAGE_PREV_LABEL, PAGE.prevX, HEADER_Y, "<lt>", "Previous page");
  text(COMPONENT.PAGE_TEXT, PAGE.textX, HEADER_Y, PAGE.textWidth, SMALL, { textColor: COLOUR_MUTED, xTextAlignment: 1, ...hidden });
  small(COMPONENT.PAGE_NEXT, COMPONENT.PAGE_NEXT_LABEL, PAGE.nextX, HEADER_Y, "<gt>", "Next page");

  // The banks: a radio button, the bank, and how far which way.
  rect(COMPONENT.PANEL, MARGIN - 2, ROWS_Y - 2, width + 4, ROWS * ROW_PITCH + 2, { color: COLOUR_PANEL, opacity: 32 });
  text(COMPONENT.EMPTY, MARGIN + 8, ROWS_Y + 4, width - 16, ROW_PITCH * 2, { textColor: COLOUR_MUTED, yTextAlignment: 0, ...hidden });
  for (let index = 0; index < ROWS; index++) {
    const y = ROWS_Y + index * ROW_PITCH;
    rect(ROW + index, MARGIN, y, width, ROW_PITCH - 2, { color: 0x000000, mouseOverColor: 0xffffff, opacity: 225, ...ops(["Pick"]), ...hidden });
    graphic(RADIO_OFF + index, MARGIN + 4, y + 2, 16, 16, RADIO.off, hidden);
    graphic(RADIO_ON + index, MARGIN + 4, y + 2, 16, 16, RADIO.on, hidden);
    text(NAME + index, MARGIN + 26, y, 170, ROW_PITCH - 2, { textColor: COLOUR_TITLE, ...hidden });
    text(WHERE + index, MARGIN + 196, y, width - 202, ROW_PITCH - 2, { textColor: COLOUR_MUTED, xTextAlignment: 2, ...hidden });
  }

  // The footer: a word on the bank picked (or where the player's walking), and Go to or Stop.
  const button = { x: MODAL.width - MARGIN - MAIN_BUTTON.width, y: MODAL.height - MARGIN - MAIN_BUTTON.height };
  text(COMPONENT.NOTE, MARGIN, button.y, button.x - MARGIN - 8, MAIN_BUTTON.height, { textColor: COLOUR_MUTED });
  const box = { rawX: button.x, rawY: button.y, rawWidth: MAIN_BUTTON.width, rawHeight: MAIN_BUTTON.height, width: MAIN_BUTTON.width, height: MAIN_BUTTON.height };
  for (const [component, label, labelComponent] of [[COMPONENT.GO, "Go to", COMPONENT.GO_LABEL], [COMPONENT.STOP, "Stop", COMPONENT.STOP_LABEL]]) {
    add(component, root, { type: TYPE_GRAPHIC, ...box, spriteId: MAIN_BUTTON_SPRITE, actions: [label], flags: FLAG_OP1, ...hidden });
    add(labelComponent, root, {
      type: TYPE_TEXT, ...box, text: label, fontId: FONT_BOLD, textColor: COLOUR_MAIN_LABEL, textShadowed: true, xTextAlignment: 1, yTextAlignment: 1, ...hidden,
    });
  }
  return { groupId: GROUP_ID, widgets: group.widgets };
}

/**
 * The window's state and drawing. `scanner.banks(player, around, { radius, max })` lists the banks, nearest first ({ key,
 * name, where, at }); `driver` walks: walkTo(player, bank) (null, or why not), walking(player) (the bank's name, or
 * null), stop(player, why).
 */
function createBanks({ scanner, driver }) {
  const views = new WeakMap();
  const view = (player) => {
    let state = views.get(player);
    if (!state) views.set(player, (state = { banks: [], page: 0, picked: null, note: "" }));
    return state;
  };
  const isOpen = (player) => player.getInterfaceId?.() === GROUP_ID;
  const pages = (state) => Math.max(1, Math.ceil(state.banks.length / ROWS));

  /** The banks from where the player stands; the one picked stays picked while it's listed, else the nearest. */
  function look(player) {
    const state = view(player);
    state.banks = scanner.banks(player, tileOf(player.getLocation()), EVERYWHERE);
    if (!state.banks.some((bank) => bank.key === state.picked)) state.picked = state.banks[0]?.key ?? null;
    const at = state.banks.findIndex((bank) => bank.key === state.picked);
    state.page = at >= 0 ? Math.floor(at / ROWS) : 0;
  }

  function open(player) {
    const state = view(player);
    state.note = "";
    if (!driver.walking(player)) look(player);
    player.setInterfaceId(GROUP_ID);
    player.getPacketSender().sendSubInterface(MAIN_MODAL, GROUP_ID, 0, { postScripts: [{ scriptId: FRAME_SCRIPT, args: [uid(COMPONENT.FRAME), "Banks"] }] });
    render(player);
  }

  function render(player) {
    if (!isOpen(player)) return;
    const state = view(player);
    const sender = player.getPacketSender();
    const set = (component, text) => sender.sendString(text, uid(component));
    const show = (component, visible) => sender.sendInterfaceDisplayState(uid(component), !visible);
    const walking = driver.walking(player);

    const total = pages(state);
    for (const component of [COMPONENT.PAGE_PREV, COMPONENT.PAGE_PREV_LABEL, COMPONENT.PAGE_NEXT, COMPONENT.PAGE_NEXT_LABEL, COMPONENT.PAGE_TEXT]) show(component, total > 1);
    if (total > 1) set(COMPONENT.PAGE_TEXT, `Page ${state.page + 1} of ${total}`);

    const rows = state.banks.slice(state.page * ROWS, state.page * ROWS + ROWS);
    show(COMPONENT.EMPTY, state.banks.length === 0);
    if (state.banks.length === 0) set(COMPONENT.EMPTY, EMPTY);
    for (let index = 0; index < ROWS; index++) {
      const bank = rows[index];
      const picked = Boolean(bank) && bank.key === state.picked;
      for (const base of [ROW, NAME, WHERE]) show(base + index, Boolean(bank));
      show(RADIO_OFF + index, Boolean(bank) && !picked);
      show(RADIO_ON + index, picked);
      if (!bank) continue;
      set(NAME + index, bank.name);
      set(WHERE + index, bank.where);
    }

    const chosen = state.banks.find((bank) => bank.key === state.picked);
    const note = state.note || (walking ? `Walking to ${walking}. Any click of yours stops it too.`
      : chosen ? `${chosen.name}: ${chosen.where}.` : "");
    set(COMPONENT.NOTE, note);
    for (const [component, visible] of [
      [COMPONENT.GO, !walking && Boolean(chosen)], [COMPONENT.GO_LABEL, !walking && Boolean(chosen)],
      [COMPONENT.STOP, Boolean(walking)], [COMPONENT.STOP_LABEL, Boolean(walking)],
    ]) show(component, visible);
  }

  function onClick({ player, buttonId }) {
    if (!isOpen(player)) return false;
    const state = view(player);
    const component = buttonId & 0xffff;
    state.note = "";
    if (component >= ROW && component < ROW + ROWS) {
      const bank = state.banks[state.page * ROWS + (component - ROW)];
      if (bank) state.picked = bank.key;
    } else if (component === COMPONENT.PAGE_PREV || component === COMPONENT.PAGE_NEXT) {
      const total = pages(state);
      state.page = (state.page + (component === COMPONENT.PAGE_NEXT ? 1 : total - 1)) % total;
    } else if (component === COMPONENT.GO && !driver.walking(player)) {
      const bank = state.banks.find((each) => each.key === state.picked);
      const refused = bank ? driver.walkTo(player, bank) : "Pick a bank first.";
      if (!refused) {
        player.getPacketSender().sendInterfaceRemoval();
        return true;
      }
      state.note = refused;
    } else if (component === COMPONENT.STOP && driver.walking(player)) {
      driver.stop(player, "You stop walking.", { byPlayer: true });
      look(player);
    }
    render(player);
    return true;
  }

  const clickable = [
    COMPONENT.PAGE_PREV, COMPONENT.PAGE_NEXT, COMPONENT.GO, COMPONENT.STOP,
    ...Array.from({ length: ROWS }, (_, index) => ROW + index),
  ].map(uid);

  return { open, render, onClick, clickable, isOpen };
}

module.exports = { GROUP_ID, buildBanks, createBanks };
