"use strict";
const { tileOf } = require("./scan");
const { TRAIN_STEPS, TRAIN_NAMES } = require("./supplies");
// The world Auto-skill window opens on the skill grid. Each skill opens a searchable catalogue with activity details,
// location and bank choices, and run settings. Start passes the selected setup to the existing activity runner.
//
//   +-------------------------------------------------------------------+
//   | Auto-skill                                              (o)  [x]  |
//   | [Search..........................................................] |
//   | < Skills  Fishing   [ ] Hide locked   | [ic] Lobster              |
//   | [ic] Shrimps                lvl 1     |      Fishing 40 · 9 places|
//   | [ic] Trout                 lvl 20     |---------------------------|
//   | [ic] Lobster               lvl 40     | Where   Musa Point · 212 >|
//   | [ic] Swordfish            needs 50    | Bank    Port Sarim · 31  >|
//   | ...                                   | Needs   All set          >|
//   |                                       | When full  Bank by itself  |
//   |                                       | Bank at Lumbridge, take a  |
//   | Time ||||||||....  2 h 14 min                                      |
//   | Ready.                                              [  Start  ]    |
//   +-------------------------------------------------------------------+
//
// The left side is the game's own custom list (the client's search box, virtual list and tabs, as ::teleports has
// them). It opens on the player's recent runs and every skill; a skill opens its activities (each once, with the item it
// gives as its icon, in level order: locked ones say "needs 50", and Hide locked takes them out), and "< Skills" goes
// back. The search box across the top searches everything from the skills list, and the skill's own activities inside
// one (Luka 11-21: "fill the whole top with a search that searches either all if the user hasn't picked or within the
// skill if picked"). Everything is switched and filtered client-side; a skill picked is the server sending the tab.
//
// The right side is the chosen activity: where (its places, nearest first, closed ones marked from the route planner's
// own preflight), the bank (the one nearest the place, or another), what it needs (level, tools carried or in the bank),
// and for a fight its food (with when it eats and what it trains) and its loot: every drop of the monster, a tick each,
// a page at a time, as the old window had it (Luka 11-21: "show all loot in an easy way like with arrows like we had
// before and let me pick individual items"). Each row opens its own short list in the panel; Back returns. The last
// lines say what Start will do. Start walks there by the travel planner, banking what isn't needed and taking out what
// is on the way (driver.js startTrip), and starts.
//
// The window is the game view's own size, 512x330, in every layout (Luka 11-21: "I liked the not as tall version").
//
// Built from OSRS's own pieces, as the plugin's other windows are: the standard frame (script 227), the options
// checkboxes, the login screen's green button, the stats tab's skill icons, the game's fonts and colours. A monster
// shows as a miniature of itself (Luka 11-21: "for enemies, figure out better icons, maybe miniatures").

const GROUP_ID = 30405;
const MAIN_MODAL = (161 << 16) | 16;
const FRAME_SCRIPT = 227;
// The fixed layout's game view: the main modal (161:16) is 512x334 in every layout.
const MODAL = { width: 512, height: 330 };

const FONT_SMALL = 494;
const FONT_BOLD = 496;
const COLOUR = {
  title: 0xff981f, header: 0xffd27f, text: 0xe8ded0, muted: 0xc5b79b, panel: 0x211b16, button: 0x2b241b, hover: 0x3a3125,
  white: 0xffffff, track: 0x15110d, fill: 0xd4a017, edge: 0x5a4a35,
};
const COL = { good: "7fd35f", bad: "ff6a5f", warn: "ffb347", muted: "c5b79b", header: "ffd27f", off: "9a8c74" };
const CHECKBOX = { off: 697, on: 699 };
const MAIN_BUTTON_SPRITE = 500;
const MAIN_BUTTON = { width: 118, height: 33 };

// The skills use the stats tab's order. Activity lists are opened from the grid, one skill at a time.
const SKILLS = ["Attack", "Hitpoints", "Mining", "Strength", "Agility", "Smithing", "Defence", "Herblore", "Fishing",
  "Ranged", "Thieving", "Cooking", "Prayer", "Crafting", "Firemaking", "Magic", "Fletching", "Woodcutting", "Runecraft",
  "Slayer", "Farming", "Construction", "Hunter", "Sailing"];
const SHORTCUTS = ["Combat", "Minigames", "All activities", "Recent"];
// Server custom (kofi, 2026-11-26): the last two shortcut buttons are Full auto-skill and Full auto-skill (buy items)
// (fullauto.js) in place of All activities and Recent. The two tabs keep their places in TABS (the client's tab
// components are numbered by them); their buttons start a session instead of opening the list.
const FULL_AUTO = { "All activities": { caption: "Full auto-skill", buy: false }, Recent: { caption: "Full auto-skill (buy items)", buy: true } };
const SHORTCUT_WIDTHS = [84, 84, 124, 185];
const TABS = ["Skills", ...SKILLS, ...SHORTCUTS];
const TAB = Object.fromEntries(TABS.map((name, index) => [name, index]));
// The stats tab's own 25x25 skill icons (cache sprites, RuneLite's SpriteID.SKILL_*).
const SKILL_SPRITE = {
  Attack: 197, Strength: 198, Defence: 199, Ranged: 200, Prayer: 201, Magic: 202, Hitpoints: 203, Agility: 204, Herblore: 205,
  Thieving: 206, Crafting: 207, Fletching: 208, Mining: 209, Smithing: 210, Fishing: 211, Cooking: 212, Firemaking: 213,
  Woodcutting: 214, Runecraft: 215, Slayer: 216, Farming: 217, Hunter: 220, Construction: 221, Sailing: 228,
};
// The combat skills all list the monsters; a fight picked from one trains it (supplies.js trainAs).
const COMBAT_TABS = { Attack: "attack", Strength: "strength", Defence: "defence", Hitpoints: null, Ranged: "rapid" };
// The search's groups: the monsters once, then the other skills, then the minigames that aren't a skill's.
const SEARCH_GROUPS = ["Combat", ...SKILLS, "Minigames"];
const MINIGAMES_ITEM = 6570; // a fire cape
const BONES_ITEM = 526;

// ---- the layout (y from the top, or from the bottom for the foot) ----
const MARGIN = 10;
const SEARCH = { x: MARGIN, y: 33, width: 512 - 2 * MARGIN, height: 20 };
const HEAD_Y = 57;
const LEFT = { x: MARGIN, width: 226 };
const FOOT = 54; // the foot's height, from the bottom
const LIST = { x: MARGIN, y: 100, width: 210, rowHeight: 22, slots: 10 };
const RIGHT = { x: 244, y: 57, width: 258 };
const GRID = { y: 59, columns: 4, width: 119, height: 26, gap: 5 };
const OVERVIEW = { y: 99, pitch: 16, rows: 9 };
const SUB = { y: 119, pitch: 22, rows: 7 };
const STEP = { minusX: RIGHT.x + RIGHT.width - 82, textX: RIGHT.x + RIGHT.width - 64, textWidth: 44, plusX: RIGHT.x + RIGHT.width - 20 };
const TIME = { x: 42, segments: 12, segmentWidth: 6, gap: 1, height: 9 };
TIME.width = TIME.segments * (TIME.segmentWidth + TIME.gap) - TIME.gap;
const BOX = 16;

const COMPONENT = {
  ROOT: 0, FRAME: 1, SEARCH_BOX: 5, SEARCH_INPUT: 6, BACK_SKILLS: 7, BACK_SKILLS_LABEL: 8, CRUMB: 9,
  HIDE_BOX: 10, HIDE_OFF: 11, HIDE_ON: 12, HIDE_LABEL: 13, LIST_PANEL: 14, LIST_VIEW: 15, LIST_SCROLLBAR: 16,
  DATA: 17, LAYOUT: 18,
  SORT: 800, SORT_LABEL: 801, TASK_FILTER: 802, TASK_LABEL: 803, LEVEL_FILTER: 804, LEVEL_LABEL: 805, GRID_TITLE: 806,
  PANEL: 140, HEAD_ICON: 141, TITLE: 142, SUBTITLE: 143, DIVIDER: 144, EMPTY: 145, PLAN: 146,
  BACK: 190, BACK_LABEL: 191, SUB_TITLE: 192, PREV: 193, PREV_LABEL: 194, PAGE: 195, NEXT: 196, NEXT_LABEL: 197,
  TIME_LABEL: 500, TIME_TRACK: 501, TIME_TEXT: 502, NOTE: 503, START: 504, START_LABEL: 505, STOP: 506, STOP_LABEL: 507,
};
// The catalog goes out in parts, a hidden text each (a text packet holds 64 KB): a few thousand rows need a dozen.
const DATA_PARTS = [COMPONENT.DATA, ...Array.from({ length: 40 }, (_, index) => 700 + index)];
const DATA_PART_BYTES = 56000;
const ROW_BACK = 30;
const ROW_ICON = 1000;
const ROW_LABEL = 1100;
const ROW_DETAIL = 1200;
const OV_ROW = 150;
const OV_LABEL = 160;
const OV_VALUE = 170;
const OV_MORE = 180;
const SUB_ROW = 200;
const SUB_OFF = 210;
const SUB_ON = 220;
const SUB_LABEL = 230;
const SUB_DETAIL = 240;
const SUB_MINUS = 250;
const SUB_MINUS_LABEL = 260;
const SUB_PLUS = 270;
const SUB_PLUS_LABEL = 280;
const SUB_AMOUNT = 290;
const SUB_ICON = 300;
const TAB_PART = 400; // the tabs' own components: never shown, the list's tab is the server's to set
const TAB_LABEL = 430;
const TIME_SEGMENT = 510;
const GRID_BUTTON = 850;
const GRID_ICON = 900;
const GRID_LABEL = 950;
const SORTS = [["level", "Level"], ["best", "Best fit"], ["nearest", "Nearest"], ["name", "Name"]];
const TASK_FILTER_LABEL = "My task";
const LEVEL_FILTER_LABEL = "Near level";
const FULL = [["bank-auto", "Bank by itself"], ["bank", "Open the bank for me"], ["drop", "Drop it"], ["stop", "Stop"]];
const LIMITS = [
  { label: "Until I stop", value: null },
  ...[[15, "After 15 minutes"], [30, "After 30 minutes"], [60, "After 1 hour"], [120, "After 2 hours"]]
    .map(([minutes, label]) => ({ label, value: { seconds: minutes * 60 } })),
];
const limitText = (value) => LIMITS.find((each) => each.value === value)?.label ?? LIMITS[0].label;
const SKILL_HINT = "Pick an activity or use the search. Select a locked activity to see what it needs.";
const HIDE_ATTRIBUTE = "autoskill:hide-locked";
const ROW_ACTIONS = ["Select", "Start"];
const OP = { SELECT: 1, START: 2 };

const uid = (component) => (GROUP_ID << 16) | component;
const allOps = (count) => Array.from({ length: count }, (_, index) => 1 << (index + 1)).reduce((sum, bit) => sum | bit, 0);
const col = (colour, text) => `<col=${colour}>${text}</col>`;
const capital = (text) => `${String(text).charAt(0).toUpperCase()}${String(text).slice(1)}`;
const clip = (text, length) => (String(text).length > length ? `${String(text).slice(0, length - 1).trimEnd()}...` : String(text));

// ------------------------------------------------------------------------------------------------ the widget group

function buildAtlasWindow(widgets) {
  const { createWidgetGroup, FLAG_OP1, TYPE_TEXT, TYPE_GRAPHIC, TYPE_RECTANGLE } = widgets;
  const FLAG_OP2 = widgets.FLAG_OP2 ?? (1 << 2);
  const group = createWidgetGroup(GROUP_ID);
  const { add } = group;
  const root = add(COMPONENT.ROOT, -1, {
    rawWidth: MODAL.width, rawHeight: MODAL.height, width: MODAL.width, height: MODAL.height, xPositionMode: 1, yPositionMode: 1,
  });
  add(COMPONENT.FRAME, root, { widthMode: 1, heightMode: 1, width: 0, height: 0 });
  const hidden = { hidden: true, isHidden: true };
  const ops = (actions) => ({ actions, flags: allOps(actions.length) });
  const at = (x, y, width, height) => ({ rawX: x, rawY: y, rawWidth: width, rawHeight: height, width, height });
  // Stretches down to `bottom` pixels above the window's bottom edge.
  const tall = (x, y, width, bottom) => ({ rawX: x, rawY: y, rawWidth: width, rawHeight: y + bottom, width, height: y + bottom, heightMode: 1 });
  // Kept `fromBottom` pixels above the window's bottom edge.
  const low = (x, fromBottom, width, height) => ({ ...at(x, fromBottom, width, height), yPositionMode: 2 });
  const text = (component, place, overrides = {}, parent = root) => add(component, parent, {
    type: TYPE_TEXT, ...place, text: "", fontId: FONT_SMALL, textColor: COLOUR.text, textShadowed: true, yTextAlignment: 1, ...overrides,
  });
  const graphic = (component, place, spriteId, overrides = {}, parent = root) => add(component, parent, { type: TYPE_GRAPHIC, ...place, spriteId, ...overrides });
  const item = (component, place, overrides = {}, parent = root) => add(component, parent, { type: TYPE_GRAPHIC, ...place, itemQuantityMode: 0, ...overrides });
  const rect = (component, place, overrides = {}, parent = root) => add(component, parent, {
    type: TYPE_RECTANGLE, ...place, filled: true, color: COLOUR.panel, opacity: 32, ...overrides,
  });
  const button = (component, label, place, caption, action, overrides = {}) => {
    rect(component, place, { color: COLOUR.button, mouseOverColor: COLOUR.hover, ...ops([action]), ...overrides });
    text(label, place, { text: caption, textColor: COLOUR.header, xTextAlignment: 1, fontId: FONT_BOLD, ...overrides });
  };
  const small = (component, label, x, y, caption, action, overrides = {}) => button(component, label, at(x, y, BOX, BOX), caption, action, overrides);

  // ---- the top: the search box across the window, and the list's own line ----
  rect(COMPONENT.SEARCH_BOX, at(SEARCH.x, SEARCH.y, SEARCH.width, SEARCH.height), { color: COLOUR.button, mouseOverColor: COLOUR.hover, ...ops(["Search"]) });
  text(COMPONENT.SEARCH_INPUT, at(SEARCH.x + 6, SEARCH.y, SEARCH.width - 12, SEARCH.height), { ...ops(["Search"]) });
  const smallLabel = { ...hidden, fontId: FONT_SMALL };
  button(COMPONENT.BACK_SKILLS, COMPONENT.BACK_SKILLS_LABEL, at(LEFT.x, HEAD_Y, 58, BOX + 2), "<lt> Skills", "Back to the skills", smallLabel);
  text(COMPONENT.CRUMB, at(LEFT.x + 64, HEAD_Y, 83, BOX + 2), { textColor: COLOUR.header });
  button(COMPONENT.SORT, COMPONENT.SORT_LABEL, at(LEFT.x + 150, HEAD_Y, 76, BOX + 2), "Sort", "Change sort order", smallLabel);
  const hideX = LEFT.x + LEFT.width - 79;
  rect(COMPONENT.HIDE_BOX, at(hideX, HEAD_Y + 22, 79, BOX), { color: 0x000000, mouseOverColor: 0xffffff, opacity: 255, ...ops(["Toggle"]) });
  graphic(COMPONENT.HIDE_OFF, at(hideX, HEAD_Y + 22, BOX, BOX), CHECKBOX.off);
  graphic(COMPONENT.HIDE_ON, at(hideX, HEAD_Y + 22, BOX, BOX), CHECKBOX.on, hidden);
  text(COMPONENT.HIDE_LABEL, at(hideX + 19, HEAD_Y + 22, 60, BOX), { text: "Hide locked" });
  button(COMPONENT.LEVEL_FILTER, COMPONENT.LEVEL_LABEL, at(LEFT.x, HEAD_Y + 21, 71, BOX + 2), LEVEL_FILTER_LABEL, "Filter by danger", smallLabel);
  button(COMPONENT.TASK_FILTER, COMPONENT.TASK_LABEL, at(LEFT.x + 74, HEAD_Y + 21, 71, BOX + 2), TASK_FILTER_LABEL, "Filter Slayer task", smallLabel);

  text(COMPONENT.GRID_TITLE, at(MARGIN, 34, 492, 24), { fontId: FONT_BOLD, textColor: COLOUR.header, text: "Choose a skill" });
  TABS.slice(1).forEach((skill, index) => {
    // The shortcut row's four buttons have widths of their own (the two Full auto-skill ones are longer).
    const shortcut = index - SKILLS.length;
    const width = shortcut >= 0 ? SHORTCUT_WIDTHS[shortcut] ?? GRID.width : GRID.width;
    const x = shortcut >= 0 ? MARGIN + SHORTCUT_WIDTHS.slice(0, shortcut).reduce((sum, each) => sum + each + GRID.gap, 0)
      : MARGIN + (index % GRID.columns) * (GRID.width + GRID.gap);
    const y = index < SKILLS.length ? GRID.y + Math.floor(index / GRID.columns) * (GRID.height + GRID.gap) : 245;
    const caption = FULL_AUTO[skill]?.caption ?? skill;
    const sprite = SKILL_SPRITE[skill] ?? (skill === "Combat" ? SKILL_SPRITE.Attack : null);
    rect(GRID_BUTTON + index, at(x, y, width, GRID.height), { color: COLOUR.button, mouseOverColor: COLOUR.hover, ...ops([caption]) });
    if (sprite) graphic(GRID_ICON + index, at(x + 4, y + 1, 25, 25), sprite);
    text(GRID_LABEL + index, at(x + (sprite ? 34 : 4), y, width - (sprite ? 37 : 8), GRID.height),
      { xTextAlignment: sprite ? 0 : 1, text: caption, ...(FULL_AUTO[skill] ? { textColor: COLOUR.title } : {}) });
  });

  // ---- the list ----
  for (const component of DATA_PARTS) add(component, root, { type: TYPE_TEXT, ...hidden });
  add(COMPONENT.LAYOUT, root, { type: TYPE_TEXT, ...hidden });
  rect(COMPONENT.LIST_PANEL, tall(LIST.x - 2, LIST.y - 2, LEFT.width + 4, FOOT - 2));
  const list = add(COMPONENT.LIST_VIEW, root, { ...tall(LIST.x, LIST.y, LIST.width, FOOT), scrollWidth: LIST.width, scrollHeight: 0 });
  add(COMPONENT.LIST_SCROLLBAR, root, { ...tall(LIST.x + LIST.width, LIST.y, 16, FOOT), noClickThrough: true });
  for (let slot = 0; slot < LIST.slots; slot++) {
    rect(ROW_BACK + slot, at(0, 0, LIST.width - 2, LIST.rowHeight - 2), {
      color: 0x000000, mouseOverColor: 0xffffff, opacity: 225, ...ops(ROW_ACTIONS),
    }, list);
    item(ROW_ICON + slot, at(2, 0, 25, 22), {}, list);
    text(ROW_LABEL + slot, at(30, 0, LIST.width - 99, LIST.rowHeight - 2), { ...ops(ROW_ACTIONS), flags: FLAG_OP1 | FLAG_OP2 }, list);
    text(ROW_DETAIL + slot, at(LIST.width - 64, 0, 58, LIST.rowHeight - 2), { textColor: COLOUR.muted, xTextAlignment: 2 }, list);
  }
  // The tabs' components the client's tabs need: hidden, never clicked (the server sets the tab with the layout).
  TABS.forEach((_, index) => {
    rect(TAB_PART + index, at(0, 0, 1, 1), hidden);
    text(TAB_LABEL + index, at(0, 0, 1, 1), hidden);
  });

  // ---- the right side: the chosen activity ----
  rect(COMPONENT.PANEL, tall(RIGHT.x, RIGHT.y, RIGHT.width, FOOT - 2));
  item(COMPONENT.HEAD_ICON, at(RIGHT.x + 4, RIGHT.y + 3, 36, 32));
  text(COMPONENT.TITLE, at(RIGHT.x + 44, RIGHT.y + 2, RIGHT.width - 50, 18), { fontId: FONT_BOLD, textColor: COLOUR.title });
  text(COMPONENT.SUBTITLE, at(RIGHT.x + 44, RIGHT.y + 19, RIGHT.width - 50, 16), { textColor: COLOUR.muted });
  rect(COMPONENT.DIVIDER, at(RIGHT.x + 4, RIGHT.y + 39, RIGHT.width - 8, 1), { color: COLOUR.edge, opacity: 96 });
  text(COMPONENT.EMPTY, at(RIGHT.x + 8, OVERVIEW.y, RIGHT.width - 16, 120), { textColor: COLOUR.muted, yTextAlignment: 0 });
  for (let row = 0; row < OVERVIEW.rows; row++) {
    const y = OVERVIEW.y + row * OVERVIEW.pitch;
    rect(OV_ROW + row, at(RIGHT.x + 2, y, RIGHT.width - 4, OVERVIEW.pitch - 1), { color: 0x000000, mouseOverColor: 0xffffff, opacity: 225, ...ops(["Change"]), ...hidden });
    text(OV_LABEL + row, at(RIGHT.x + 8, y, 60, OVERVIEW.pitch - 1), { textColor: COLOUR.muted, ...hidden });
    text(OV_VALUE + row, at(RIGHT.x + 68, y, RIGHT.width - 90, OVERVIEW.pitch - 1), hidden);
    text(OV_MORE + row, at(RIGHT.x + RIGHT.width - 18, y, 12, OVERVIEW.pitch - 1), { text: "<gt>", textColor: COLOUR.header, fontId: FONT_BOLD, ...hidden });
  }
  text(COMPONENT.PLAN, at(RIGHT.x + 8, OVERVIEW.y + OVERVIEW.rows * OVERVIEW.pitch + 2, RIGHT.width - 16, 29), { textColor: COLOUR.muted, yTextAlignment: 0, ...hidden });

  // A row's own list (places, banks, what it needs, food, loot), with Back and the page arrows.
  button(COMPONENT.BACK, COMPONENT.BACK_LABEL, at(RIGHT.x + 4, OVERVIEW.y - 3, 44, 18), "Back", "Back", hidden);
  text(COMPONENT.SUB_TITLE, at(RIGHT.x + 54, OVERVIEW.y - 3, 120, 18), { textColor: COLOUR.header, fontId: FONT_BOLD, ...hidden });
  small(COMPONENT.PREV, COMPONENT.PREV_LABEL, RIGHT.x + RIGHT.width - 78, OVERVIEW.y - 2, "<lt>", "Previous page", hidden);
  text(COMPONENT.PAGE, at(RIGHT.x + RIGHT.width - 60, OVERVIEW.y - 2, 38, BOX), { textColor: COLOUR.muted, xTextAlignment: 1, ...hidden });
  small(COMPONENT.NEXT, COMPONENT.NEXT_LABEL, RIGHT.x + RIGHT.width - 20, OVERVIEW.y - 2, "<gt>", "Next page", hidden);
  for (let row = 0; row < SUB.rows; row++) {
    const y = SUB.y + row * SUB.pitch;
    rect(SUB_ROW + row, at(RIGHT.x + 2, y, RIGHT.width - 4, SUB.pitch - 2), { color: 0x000000, mouseOverColor: 0xffffff, opacity: 225, ...ops(["Choose"]), ...hidden });
    graphic(SUB_OFF + row, at(RIGHT.x + 6, y + 2, BOX, BOX), CHECKBOX.off, hidden);
    graphic(SUB_ON + row, at(RIGHT.x + 6, y + 2, BOX, BOX), CHECKBOX.on, hidden);
    item(SUB_ICON + row, at(RIGHT.x + 24, y, 24, SUB.pitch - 2), hidden);
    text(SUB_LABEL + row, at(RIGHT.x + 26, y, 150, SUB.pitch - 2), hidden);
    text(SUB_DETAIL + row, at(RIGHT.x + 120, y, RIGHT.width - 126, SUB.pitch - 2), { textColor: COLOUR.muted, xTextAlignment: 2, ...hidden });
    small(SUB_MINUS + row, SUB_MINUS_LABEL + row, STEP.minusX, y + 2, "<lt>", "Less", hidden);
    text(SUB_AMOUNT + row, at(STEP.textX, y, STEP.textWidth, SUB.pitch - 2), { xTextAlignment: 1, ...hidden });
    small(SUB_PLUS + row, SUB_PLUS_LABEL + row, STEP.plusX, y + 2, "<gt>", "More", hidden);
  }

  // ---- the foot: auto-skill time, what's going on, and Start (Stop while a run goes on) ----
  text(COMPONENT.TIME_LABEL, low(LEFT.x, 34, 30, 16), { text: "Time", textColor: COLOUR.muted, ...hidden });
  rect(COMPONENT.TIME_TRACK, low(TIME.x, 37, TIME.width, TIME.height), { color: COLOUR.track, ...hidden });
  for (let index = 0; index < TIME.segments; index++) {
    rect(TIME_SEGMENT + index, low(TIME.x + index * (TIME.segmentWidth + TIME.gap), 37, TIME.segmentWidth, TIME.height), { color: COLOUR.fill, opacity: 0, ...hidden });
  }
  text(COMPONENT.TIME_TEXT, low(TIME.x + TIME.width + 8, 34, 220, 16), { textColor: COLOUR.muted, ...hidden });
  text(COMPONENT.NOTE, low(LEFT.x, 12, MODAL.width - 2 * MARGIN - MAIN_BUTTON.width - 8, 18), { textColor: COLOUR.muted });
  const box = low(MODAL.width - MARGIN - MAIN_BUTTON.width, 5, MAIN_BUTTON.width, MAIN_BUTTON.height);
  for (const [component, label, caption] of [[COMPONENT.START, COMPONENT.START_LABEL, "Start"], [COMPONENT.STOP, COMPONENT.STOP_LABEL, "Stop"]]) {
    add(component, root, { type: TYPE_GRAPHIC, ...box, spriteId: MAIN_BUTTON_SPRITE, actions: [caption], flags: FLAG_OP1, ...hidden });
    add(label, root, { type: TYPE_TEXT, ...box, text: caption, fontId: FONT_BOLD, textColor: COLOUR.white, textShadowed: true, xTextAlignment: 1, yTextAlignment: 1, ...hidden });
  }

  return {
    groupId: GROUP_ID, widgets: group.widgets,
    search: {
      inputComponent: COMPONENT.SEARCH_INPUT, backgroundComponent: COMPONENT.SEARCH_BOX, dataComponent: COMPONENT.DATA,
      extraDataComponents: DATA_PARTS.slice(1), maxLength: 40, placeholder: col("8f7f66", "Search..."),
      caret: "|", textTemplate: "%s", focusColor: COLOUR.hover, blurColor: COLOUR.button, focusOnOpen: false,
    },
    list: {
      viewComponent: COMPONENT.LIST_VIEW, scrollbarComponent: COMPONENT.LIST_SCROLLBAR, slotCount: LIST.slots, columns: 1,
      rowHeight: LIST.rowHeight, backgroundStart: ROW_BACK, iconStart: ROW_ICON, iconBaseY: 0, labelStart: ROW_LABEL,
      itemLabel: "%name", detailStart: ROW_DETAIL, detailLabel: "%detail", headerLabel: col("ff981f", "%name"), clickable: true,
      // The panel's head fills the moment a row is clicked; the rest is the server's, a tick later.
      // The head's icon (an item, a skill's icon or a monster's miniature) is the client's alone: the server shows or
      // hides it.
      select: { op: OP.SELECT, texts: { t: COMPONENT.TITLE, s: COMPONENT.SUBTITLE, e: COMPONENT.EMPTY }, iconComponent: COMPONENT.HEAD_ICON,
        showComponents: [COMPONENT.HEAD_ICON] },
    },
    tabs: {
      components: TABS.map((_, index) => TAB_PART + index), labelComponents: TABS.map((_, index) => TAB_LABEL + index),
      labels: TABS, layoutComponent: COMPONENT.LAYOUT, clearQuery: true,
    },
  };
}

// ------------------------------------------------------------------------------------------------ the controller

/**
 * `atlas` (atlas.js) answers what there is to do and where; `startTrip`/`start`/`goBack`/`stop`/`status` are the run
 * (driver.js); `recent` the player's recent runs; `loot` the drop picks; `supplies` the food, eating, training and
 * full-inventory choices; `bank` the auto-skill time.
 */
function createAtlasWindow({ api = null, core, atlas, recent = null, startTrip, start, goBack = null, stop, status,
  bank = null, loot = null, supplies = null, minigames = [], taskCamp = null, fullAuto = null }) {
  const views = new WeakMap();
  api?.persistAttribute?.(HIDE_ATTRIBUTE, false);
  const isOpen = (player) => player.getInterfaceId?.() === GROUP_ID;
  const message = (player, text) => player.getPacketSender().sendMessage(text);
  const view = (player) => {
    let state = views.get(player);
    if (!state) {
      views.set(player, (state = {
        tab: TAB.Skills, rows: [], byId: new Map(), selected: null, panel: "main", page: 0, place: null, bankKey: null,
        full: null, limit: null, sort: "level", taskOnly: false, nearLevel: false, parts: [],
        keep: new Set(), taskCamp: null,
        note: "", hidden: new Map(), positions: new Map(), lines: [], shown: [], skillHead: null,
      }));
    }
    return state;
  };
  const hideLocked = (player) => player.getAttribute?.(HIDE_ATTRIBUTE) === true;

  // ---- the rows ----

  /** Every activity the list can show, numbered from 1 for this sending (short ids keep the tabs' layout small). */
  function collect(player) {
    const rows = atlas.catalog(player).map((row) => ({ ...row }));
    // The player's recent runs, every one (the one just done where they stand too), newest first: `order` keeps that.
    (recent?.rows?.(player, { nearby: true }) ?? []).forEach((entry, order) => {
      rows.push({ key: entry.key, skill: "Recent", label: entry.label, level: 1, ...iconOfRecent(player, entry), places: 1,
        locked: entry.available ? null : entry.reason ?? "Not now", family: "recent", recent: entry.recent, detail: entry.detail, order });
    });
    const combat = player.getSkillManager?.()?.getCombatLevel?.() ?? 3;
    const hp = player.getSkillManager?.()?.getMaxLevel?.(core.Skill?.HITPOINTS) ?? 10;
    rows.forEach((row, index) => {
      row.id = index + 1;
      const item = Number.isInteger(row.icon) && row.icon >= 0;
      // A monster is a miniature of itself; the slayer task and a skill's minigame its skill's icon.
      if (row.fight) {
        row.npc = npcOf(row.key);
        if (row.npc < 0 && !item) row.icon = fightIcon(player, row);
        row.maxHit = row.npc >= 0 ? core.NpcDefinition?.forId?.(row.npc)?.getMaxHit?.() ?? 0 : 0;
        const ratio = Math.max(row.level / Math.max(1, combat), 4 * row.maxHit / Math.max(1, hp));
        row.danger = ratio <= 0.7 ? 0 : ratio <= 1.2 ? 1 : ratio <= 1.8 ? 2 : 3;
      } else if (row.key === "slayer:task") row.sprite = SKILL_SPRITE.Slayer;
      else if (row.minigame && !item) {
        if (SKILL_SPRITE[row.skill] || row.skill === "Combat") row.sprite = SKILL_SPRITE[row.skill] ?? SKILL_SPRITE.Attack;
        else row.icon = MINIGAMES_ITEM;
      }
    });
    return rows;
  }
  const npcOf = (key) => (atlas.npcIdsOf?.(key) ?? []).find((id) => Number.isInteger(id) && id >= 0) ?? -1;
  function iconOfRecent(player, entry) {
    const pick = entry.recent?.picks?.[0];
    const kind = pick ? atlas.kindOf?.(player, pick.key) : null;
    const npc = kind?.fight ? npcOf(pick.key) : -1;
    return npc >= 0 ? { npc } : { icon: (kind?.produces ?? []).find(Number.isInteger) ?? -1 };
  }
  // A monster without a known npc: what it always drops (big bones for a giant, ashes for a demon), else bones.
  const fightIcons = new Map();
  function fightIcon(player, row) {
    if (fightIcons.has(row.key)) return fightIcons.get(row.key);
    let icon = BONES_ITEM;
    try {
      const drops = loot?.rowsFor?.(player, monsterFor(row)) ?? [];
      const always = drops.find((drop) => !(drop.chance < 1) && drop.ids?.length) ?? null;
      if (always) icon = always.ids[0];
    } catch { /* bones */ }
    fightIcons.set(row.key, icon);
    return icon;
  }
  const monsterFor = (row) => ({ key: row.key, label: row.label, npcIds: atlas.npcIdsOf?.(row.key) ?? [] });
  const isSlayerFight = (row) => row.fight && (Number(String(row.key).split(":")[2]) || 0) > 1;
  const levelShort = (row) => /^Needs \w+ \d+$/.test(String(row.locked ?? ""));
  const isCombat = (row) => row.fight || (row.minigame && row.skill === "Combat");
  const fightTab = (skill) => skill === "Combat" || skill === "Slayer" || skill === "Magic" || skill in COMBAT_TABS;
  const inSkill = (row, skill) => (skill === "Combat" || skill in COMBAT_TABS ? isCombat(row) || row.skill === skill
    : skill === "Slayer" ? row.skill === "Slayer" || isSlayerFight(row)
      : skill === "Magic" ? row.fight || row.skill === "Magic"
      : skill === "Minigames" ? row.minigame
        : skill === "Fishing" && ["aerial:molch", "drift:nets"].includes(row.key) ? true
        : row.skill === skill);
  /** Combat monsters are listed once in All activities. */
  const groupOf = (row) => (isCombat(row) ? "Combat" : row.key === "slayer:task" ? "Slayer"
    : row.minigame && !SKILL_SPRITE[row.skill] ? "Minigames" : row.skill);

  /** What a row says on its right: its level, or what it still needs. */
  function detailOf(row) {
    if (row.family === "recent") return row.locked ? "locked" : "";
    if (row.key === "slayer:task") return row.detail ?? "";
    if (row.locked) return levelShort(row) ? `needs ${String(row.locked).match(/\d+$/)[0]}` : "locked";
    if (row.fight) return `${row.level} · ${DANGER[row.danger]}`;
    return row.level > 1 || row.fight ? `lvl ${row.level}` : "";
  }
  function subtitleOf(row) {
    if (row.family === "recent") return row.detail ?? "Where you were";
    if (row.family === "make") return `${row.skill} ${row.level} · ${row.detail ?? "from your bank"}`;
    if (row.key === "slayer:task") return `Slayer · ${row.detail ?? ""}`;
    if (row.minigame || row.family === "travel") return row.detail ?? "Go there";
    const places = `${row.places} ${row.places === 1 ? "place" : "places"}`;
    return row.fight ? `Lvl ${row.level} · ${DANGER[row.danger]}${row.maxHit > 0 ? ` · Max hit ${row.maxHit}` : ""}${row.task ? " · Task" : ""}`
      : `${row.skill} ${row.level} · ${places}`;
  }
  const DANGER = ["Easy", "Fair", "Risky", "Deadly"];
  const clientRow = (player, row) => ({
    id: row.id, name: row.label, ...(row.npc >= 0 ? { npc: row.npc } : Number.isInteger(row.icon) && row.icon >= 0 ? { icon: row.icon } : {}),
    ...(row.sprite >= 0 ? { sprite: row.sprite } : {}), detail: detailOf(row),
    terms: row.fight ? `monster ${loot?.searchTerms?.(player, row.npc) ?? ""}` : row.minigame ? `${row.skill} minigame` : row.skill,
    panel: { t: row.label, s: subtitleOf(row), e: "" },
  });

  const byLevel = (a, b) => (a.level ?? 1) - (b.level ?? 1) || a.label.localeCompare(b.label);
  const byDistance = (a, b) => (a.tiles ?? Infinity) - (b.tiles ?? Infinity);
  const byBest = (a, b) => Number(Boolean(a.locked)) - Number(Boolean(b.locked))
    || (a.danger ?? 0) - (b.danger ?? 0) || byDistance(a, b);
  const sorter = (sort) => ({ level: byLevel, best: byBest, nearest: byDistance, name: (a, b) => a.label.localeCompare(b.label) })[sort] ?? byLevel;
  const belongs = (row, skill) => skill === "All activities" ? row.family !== "recent" : inSkill(row, skill);
  const tabRows = (state) => state.tab === TAB.Skills ? [] : state.rows.filter((row) => belongs(row, TABS[state.tab]));

  function sendRows(player) {
    const state = view(player);
    state.rows = collect(player);
    state.byId = new Map(state.rows.map((row) => [row.id, row]));
    if (state.skillHead) state.skillHead.count = tabRows(state).length;
    sendTab(player, true);
  }
  /** Send each activity once and only when its list is opened. The grid needs no catalogue packets. */
  function sendTab(player, reset = false) {
    const state = view(player);
    const rows = tabRows(state);
    const sender = player.getPacketSender();
    if (!reset) {
      sendLayout(player, rows);
      return;
    }
    const parts = [[]];
    let bytes = 2;
    for (const activity of rows) {
      const row = clientRow(player, activity);
      const size = Buffer.byteLength(JSON.stringify(row), "latin1") + 1;
      if (bytes + size > DATA_PART_BYTES && parts.at(-1).length) {
        parts.push([]);
        bytes = 2;
      }
      parts.at(-1).push(row);
      bytes += size;
    }
    if (parts.length > DATA_PARTS.length) throw new Error(`Auto-skill needs ${parts.length} catalogue parts for ${TABS[state.tab]}`);
    const encoded = parts.map((part) => JSON.stringify(part));
    for (let index = 0; index < Math.max(encoded.length, state.parts.length); index++) {
      const next = encoded[index] ?? "[]";
      if (next !== state.parts[index]) sender.sendString(next, uid(DATA_PARTS[index]));
    }
    state.parts = encoded;
    player.getFrameUpdater?.()?.clear(uid(COMPONENT.SEARCH_INPUT));
    sender.sendString("", uid(COMPONENT.SEARCH_INPUT));
    sendLayout(player, rows, true);
  }
  function skillPanel(skill, count) {
    if (!count) return { t: skill, s: "Nothing to do yet", e: `Auto-skill has nothing for ${skill} yet.` };
    const train = COMBAT_TABS[skill];
    const how = skill === "Hitpoints" ? "Every fight trains Hitpoints. " : train === "rapid" ? "A fight picked here shoots on rapid. "
      : train ? `A fight picked here trains ${skill}. ` : "";
    return { t: skill, s: `${count} things to do`, e: `${how}${SKILL_HINT}` };
  }
  function sendLayout(player, rows, open = false) {
    const state = view(player);
    const skill = TABS[state.tab];
    const kept = rows.filter((row) => (!hideLocked(player) || !row.locked)
      && (!state.taskOnly || row.task || row.key === "slayer:task") && (!state.nearLevel || (row.fight && row.danger <= 1)));
    // Recent is newest first, whatever the sort: its rows are all level 1, so sorted by level they came out by name
    // (his 11-23 list: Banshees, Cave crawlers, Hill Giants ..., the willows he'd just chopped nowhere).
    const compare = skill === "Recent" ? (a, b) => (a.order ?? 0) - (b.order ?? 0) : sorter(state.sort);
    const ordered = (list) => list.sort((a, b) => compare(a, b) || byLevel(a, b)).map((row) => row.id);
    const section = (header, list) => list.length ? [{ header }, ...ordered(list)] : [];
    const list = skill === "All activities" && state.sort === "level"
      ? SEARCH_GROUPS.flatMap((group) => section(group, kept.filter((row) => groupOf(row) === group)))
      : ordered(kept);
    const layout = { tabs: TABS.map((_, index) => index === state.tab ? list : []), ...(open && { active: state.tab }) };
    player.getPacketSender().sendString(JSON.stringify(layout), uid(COMPONENT.LAYOUT));
  }

  // ---- what the chosen row is ----

  const kindOf = (player, row) => atlas.kindOf?.(player, row.key) ?? null;
  const game = (row) => (row?.minigame ? minigames.find((each) => `minigame:${each.key}` === row.key) ?? null : null);
  const placed = (row) => row && !row.local && (row.family === "gather" || row.family === "travel" || row.family === "make") && row.key !== "slayer:task";
  const isFight = (row) => Boolean(row?.fight) || row?.key === "slayer:task";
  const placesOf = (player, state) => (placed(state.selected) ? atlas.places(player, state.selected.key) : []);
  /** The place picked: the player's choice, else the nearest open one. */
  const placeOf = (player, state, places = placesOf(player, state)) => places.find((place) => place.id === state.place)
    ?? places.find((place) => !place.locked) ?? places[0] ?? null;
  const bankAnchor = (player, state) => placeOf(player, state)
    ?? (state.selected?.key === "slayer:task" ? tileOf(player.getLocation()) : null);
  const banksOf = (player, place) => {
    if (!place) return [];
    return atlas.bankOptions?.(player, place) ?? atlas.banksNear(place.bankAt ?? place, Infinity, Infinity);
  };
  function bankOf(state, banks) {
    return state.bankKey ? banks.find((bank) => bank.key === state.bankKey) : banks.find((bank) => !bank.locked);
  }
  const fullOf = (player, state) => state.full
    ?? (supplies?.dropWhenFull?.(player) ? "drop" : supplies && !supplies.autoBank(player) ? "bank" : "bank-auto");
  function setFull(player, state, value) {
    state.full = value;
    if (!supplies) return;
    supplies.setDropWhenFull(player, value === "drop");
    if (value === "bank" || value === "bank-auto") supplies.setAutoBank(player, value === "bank-auto");
  }
  const fullText = (value) => FULL.find(([key]) => key === value)?.[1] ?? "Bank by itself";
  const foodPicks = (player) => [...(supplies?.picks?.(player) ?? new Map())];
  const itemName = (id) => core.ItemDefinition.forId(id)?.getName?.() ?? `item ${id}`;
  function keepOptions(player, state, place = placeOf(player, state)) {
    const { selected: row } = state;
    if (!isFight(row)) return null;
    const target = row.key === "slayer:task" ? state.taskCamp : place;
    const kit = atlas.combatKit?.(player, target?.key ?? row.key, target);
    const inventory = new Map();
    for (const item of player.getInventory().getItems()) {
      if (item?.getAmount() > 0) inventory.set(item.getId(), (inventory.get(item.getId()) ?? 0) + item.getAmount());
    }
    return { reason: kit?.reason, rows: [...inventory].map(([id, amount]) => ({
      id, amount, auto: kit?.items.get(id), keep: kit?.items.has(id) || state.keep.has(id),
    })) };
  }
  function foodText(player) {
    const picks = foodPicks(player);
    const eat = supplies?.eatAt ? ` · eats below ${supplies.eatAt(player)}%` : "";
    if (!picks.length) return `${col(COL.warn, "None picked")}${eat}`;
    const [id, amount] = picks[0];
    return clip(`${amount} x ${itemName(id)}${picks.length > 1 ? ` +${picks.length - 1}` : ""}${eat}`, 34);
  }
  const lootRows = (player, row) => (row?.fight && loot ? loot.rowsFor(player, monsterFor(row)) ?? null : null);
  function lootText(player, row) {
    const rows = lootRows(player, row);
    if (!rows) return "As usual";
    const taken = rows.filter((each) => loot.picked(player, monsterFor(row), each)).length;
    return `Takes ${taken} of ${rows.length} drops`;
  }

  /** The plan Start hands the driver for the chosen row, and the trip there. */
  function planFor(player, state, keep = keepOptions(player, state)) {
    const row = state.selected;
    if (!row) return { refused: "Pick something on the left first." };
    if (row.locked) return { refused: `${row.locked}.` };
    if (keep?.reason) return { refused: `${keep.reason}.` };
    const full = fullOf(player, state);
    const options = { autoBank: full === "bank-auto", drop: full === "drop", limit: state.limit, foodConfigured: isFight(row) };
    if (keep) options.keepItems = keep.rows.filter((item) => item.keep).map(({ id, amount }) => [id, amount]);
    if (row.family === "recent") {
      if (!goBack) return { refused: "Walking back needs the route planner, and this server has none." };
      const entry = row.recent;
      return { goBack: entry, plan: { family: "gather", picks: entry.picks, whenFull: full === "stop" ? "stop" : entry.whenFull, recent: true,
        killClosest: entry.killClosest === true, ...options } };
    }
    const place = placeOf(player, state);
    const banks = banksOf(player, place ?? bankAnchor(player, state));
    const bank = bankOf(state, banks) ?? null;
    if (state.bankKey && !bank) return { refused: "The selected bank is no longer available." };
    if (bank?.locked) return { refused: `${bank.name}: ${bank.locked}.` };
    const fallbackBanks = bank && !state.bankKey
      ? banks.filter((each) => !each.locked && each.key !== bank.key).slice(0, 3)
      : [];
    const banking = { bank, fallbackBanks };
    const picks = [{ key: row.key, label: row.label, weight: 1 }];
    if (row.family === "make") {
      if (!place) return { refused: "No usable location is known." };
      if (place.locked) return { refused: `${place.name}: ${place.locked}.` };
      if (!bank) return { refused: "Choose a bank for this activity." };
      return { plan: { family: "make", picks, whenFull: bank.key, ...banking, site: place.atBank ? null : place.target ?? place, limit: state.limit }, place };
    }
    if (row.key === "slayer:task") {
      const selectedBank = state.bankKey ? bank : null;
      return { plan: { family: "gather", picks, bank: selectedBank, whenFull: full === "stop" ? "stop" : selectedBank?.key ?? "bank:nearest-task", ...options } };
    }
    if (row.local) return { plan: { family: "gather", picks, whenFull: "stop", limit: state.limit } };
    if (!place) return { refused: "Nowhere to do that is known." };
    if (place.locked) return { refused: `${place.name}: ${place.locked.charAt(0).toLowerCase()}${place.locked.slice(1)}.` };
    const minigame = game(row);
    let plan;
    if (row.family === "travel") plan = { family: "travel", picks: [] };
    else if (minigame?.start) plan = { family: "gather", picks: [{ key: minigame.start, label: row.label, weight: 1 }], ...banking, whenFull: bank?.key ?? "bank:nearest", ...options };
    else {
      plan = {
        family: "gather", picks, ...options,
        whenFull: full === "stop" ? "stop" : full === "drop" ? "drop" : bank?.key ?? "bank:nearest",
        ...banking,
        killClosest: Boolean(row.fight && supplies?.killClosest?.(player)), doing: kindOf(player, row)?.doing ?? null,
      };
    }
    const food = isFight(row) && supplies ? { ids: foodPicks(player).map(([id]) => id), withdraw: foodWanted(player) } : null;
    const made = atlas.tripFor(player, { key: row.key, place, bank, plan, food, useChosenBank: Boolean(state.bankKey) });
    return { plan, trip: made.trip, steps: made.steps, place, needs: row.family === "travel" ? null : atlas.needs(player, row.key) };
  }
  const foodWanted = (player) => foodPicks(player).filter(([id, amount]) => amount > player.getInventory().getAmount(id));

  // ---- drawing ----

  function render(player) {
    if (!isOpen(player)) return;
    const state = view(player);
    const sender = player.getPacketSender();
    const show = (component, visible) => {
      if (state.hidden.get(component) === !visible) return;
      state.hidden.set(component, !visible);
      sender.sendInterfaceDisplayState(uid(component), !visible);
    };
    const set = (component, value) => sender.sendString(String(value ?? ""), uid(component));
    const move = (component, x, y) => {
      const key = `${x},${y}`;
      if (state.positions.get(component) === key) return;
      state.positions.set(component, key);
      sender.sendInterfacePosition(uid(component), x, y);
    };
    const running = status(player);
    const keep = state.selected ? keepOptions(player, state) : null;
    const planned = state.selected ? planFor(player, state, keep) : null;

    // The list's own line: the way back from a skill, and where the list is.
    const inSkillTab = state.tab !== TAB.Skills;
    for (const component of [COMPONENT.BACK_SKILLS, COMPONENT.BACK_SKILLS_LABEL]) show(component, inSkillTab);
    const skill = TABS[state.tab];
    const grid = !inSkillTab;
    show(COMPONENT.GRID_TITLE, grid);
    for (let index = 0; index < TABS.length - 1; index++) {
      show(GRID_BUTTON + index, grid);
      show(GRID_LABEL + index, grid);
      if (SKILL_SPRITE[TABS[index + 1]] || TABS[index + 1] === "Combat") show(GRID_ICON + index, grid);
    }
    for (const component of [COMPONENT.SEARCH_BOX, COMPONENT.SEARCH_INPUT, COMPONENT.CRUMB, COMPONENT.LIST_PANEL,
      COMPONENT.LIST_VIEW, COMPONENT.LIST_SCROLLBAR, COMPONENT.SORT, COMPONENT.SORT_LABEL, COMPONENT.HIDE_BOX, COMPONENT.HIDE_LABEL,
      COMPONENT.PANEL, COMPONENT.DIVIDER, COMPONENT.TITLE, COMPONENT.SUBTITLE]) show(component, inSkillTab);
    set(COMPONENT.CRUMB, skill);
    set(COMPONENT.SORT_LABEL, `${SORTS.find(([id]) => id === state.sort)?.[1] ?? "Level"} <gt>`);
    show(COMPONENT.HIDE_ON, inSkillTab && hideLocked(player));
    show(COMPONENT.HIDE_OFF, inSkillTab && !hideLocked(player));
    const filters = inSkillTab && (fightTab(skill) || skill === "All activities");
    for (const component of [COMPONENT.TASK_FILTER, COMPONENT.TASK_LABEL, COMPONENT.LEVEL_FILTER, COMPONENT.LEVEL_LABEL]) show(component, filters);
    if (filters) {
      set(COMPONENT.TASK_LABEL, state.taskOnly ? col(COL.good, TASK_FILTER_LABEL) : TASK_FILTER_LABEL);
      set(COMPONENT.LEVEL_LABEL, state.nearLevel ? col(COL.good, LEVEL_FILTER_LABEL) : LEVEL_FILTER_LABEL);
    }

    renderPanel(player, state, planned, keep, show, set, move);

    // The foot.
    const time = bank ? bank(player) : null;
    for (const component of [COMPONENT.TIME_LABEL, COMPONENT.TIME_TRACK, COMPONENT.TIME_TEXT]) show(component, Boolean(time));
    const lit = time && time.max > 0 ? Math.round((time.seconds / time.max) * TIME.segments) : 0;
    for (let index = 0; index < TIME.segments; index++) show(TIME_SEGMENT + index, Boolean(time) && index < Math.max(lit, time?.seconds > 0 ? 1 : 0));
    if (time) set(COMPONENT.TIME_TEXT, `${time.text} of auto-skill time left`);
    // Server custom (kofi, 2026-11-26): a row locked only by something buyable says what Start will buy first.
    const shop = !running && !state.note ? shopFor(player, state.selected) : null;
    set(COMPONENT.NOTE, state.note ? col(COL.warn, clip(state.note, 70)) : running ? col(COL.header, clip(running, 70))
      : shop ? col(COL.warn, clip(`Start buys ${shop.text} at the Grand Exchange first (${shop.costText}).`, 74)) : footHint(state, planned));
    set(COMPONENT.START_LABEL, state.selected?.family === "travel" ? "Go there" : "Start");
    for (const component of [COMPONENT.START, COMPONENT.START_LABEL]) show(component, !running && Boolean(state.selected));
    for (const component of [COMPONENT.STOP, COMPONENT.STOP_LABEL]) show(component, Boolean(running));
  }
  function footHint(state, planned) {
    if (!state.selected) return atlas.ready() ? (state.tab === TAB.Skills ? "" : "Choose an activity.") : "Mapping the world for auto-skill...";
    if (planned.refused) return col(COL.bad, clip(planned.refused, 60));
    if (planned.needs && !planned.needs.ready) return col(COL.bad, `Missing: ${planned.needs.lines.find((line) => line.state === "missing")?.text ?? "something"}`);
    return state.selected.family === "travel" ? "Walks to the activity entrance."
      : clip([state.selected.label, planned.place?.atBank ? null : planned.place?.name, planned.plan.bank?.name].filter(Boolean).join(" · "), 66);
  }

  /** The overview's rows for the chosen activity: { label, value, open?, cycle? }. */
  function overviewRows(player, state, keep) {
    const row = state.selected;
    const lines = [];
    if (row.family === "recent") {
      lines.push({ label: "Where", value: clip(row.detail ?? "Where you were", 32) });
      if (row.recent?.bank?.name) lines.push({ label: "Bank", value: clip(row.recent.bank.name, 32) });
      lines.push({ label: "When full", value: fullText(fullOf(player, state)), cycle: "full" });
      return lines;
    }
    if (placed(row)) {
      const places = placesOf(player, state);
      const place = placeOf(player, state, places);
      if (place) {
        const where = place.locked ? col(COL.bad, `${clip(place.name, 22)} · locked`)
          : place.atBank ? place.name : `${clip(place.name, 24)} ${col(COL.muted, `· ${place.tiles} tiles`)}`;
        lines.push({ label: "Where", value: where, open: places.length > 1 || place.locked ? "places" : null });
        if (row.family !== "travel") {
          const bankChoice = bankOf(state, banksOf(player, place));
          lines.push({ label: "Bank", value: bankChoice ? `${clip(bankChoice.name.replace(/ bank$/, ""), 24)} ${col(COL.muted, `· ${bankChoice.tiles}`)}` : col(COL.warn, "None available"), open: "banks" });
        }
      }
    } else if (row.local) lines.push({ label: "Where", value: clip(row.where, 32) });
    else if (row.key === "slayer:task") {
      lines.push({ label: "Where", value: "Your task's nearest spot" });
      lines.push({ label: "Bank", value: state.bankKey ? bankOf(state, banksOf(player, bankAnchor(player, state)))?.name ?? "Choose a bank" : "Nearest to the task", open: "banks" });
    }
    const need = row.family === "travel" ? null : atlas.needs(player, row.key);
    if (need) {
      const missing = need.lines.filter((line) => line.state === "missing");
      const value = keep?.reason ? col(COL.bad, clip(keep.reason, 32))
        : missing.length ? col(COL.bad, clip(`Missing: ${missing[0].text}${missing.length > 1 ? ` +${missing.length - 1}` : ""}`, 32))
        : col(COL.good, need.withdraw.length ? "All set (some from bank)" : "All set");
      lines.push({ label: "Needs", value, open: need.lines.length || keep?.reason ? "needs" : null });
    } else if (row.locked) {
      lines.push({ label: "Needs", value: col(COL.bad, clip(row.locked, 32)) });
    }
    if (isFight(row) && supplies) {
      lines.push({ label: "Train", value: supplies.trainName(player), open: "train" });
      lines.push({ label: "Food", value: foodText(player), open: "food" });
    }
    if (row.fight && loot) lines.push({ label: "Loot", value: lootText(player, row), open: "loot" });
    if (keep) {
      const count = keep.rows.filter((item) => item.keep).length;
      lines.push({ label: "Keep", value: count ? `${count} item${count === 1 ? "" : "s"}` : "Choose inventory items", open: "keep" });
    }
    if (row.family === "gather" && !game(row) && !row.local) lines.push({ label: "When full", value: fullText(fullOf(player, state)), open: "full" });
    if (row.family !== "travel") lines.push({ label: "Stop", value: limitText(state.limit), open: "limit" });
    return lines.slice(0, OVERVIEW.rows);
  }

  function renderPanel(player, state, planned, keep, show, set, move) {
    const row = state.selected;
    const sender = player.getPacketSender();
    // The head's icon is the client's, drawn from the row clicked; the server only says whether it shows. Sent every
    // time: the client shows it itself on a click, so the server's own record of it can be out of date.
    sender.sendInterfaceDisplayState(uid(COMPONENT.HEAD_ICON), !row);
    let empty = "";
    if (row) {
      set(COMPONENT.TITLE, row.label);
      set(COMPONENT.SUBTITLE, subtitleOf(row));
    } else if (state.skillHead) {
      const head = skillPanel(state.skillHead.skill, state.skillHead.count);
      set(COMPONENT.TITLE, head.t);
      set(COMPONENT.SUBTITLE, head.s);
      empty = head.e;
    } else {
      set(COMPONENT.TITLE, "Auto-skill");
      set(COMPONENT.SUBTITLE, atlas.ready() ? `${state.rows.length} things to do` : "Mapping the world...");
      empty = "Pick a skill on the left, or search for anything at the top. "
        + "Auto-skill walks you there, banks what you don't need, takes out what you do, and starts.";
    }
    const panel = row || state.panel === "sort" ? state.panel : null;
    show(COMPONENT.EMPTY, state.tab !== TAB.Skills && !panel);
    set(COMPONENT.EMPTY, empty);
    const main = panel === "main";
    const lines = main ? overviewRows(player, state, keep) : [];
    for (let index = 0; index < OVERVIEW.rows; index++) {
      const line = lines[index];
      show(OV_ROW + index, Boolean(line && (line.open || line.cycle)));
      show(OV_LABEL + index, Boolean(line));
      show(OV_VALUE + index, Boolean(line));
      show(OV_MORE + index, Boolean(line?.open));
      if (!line) continue;
      set(OV_LABEL + index, line.label);
      set(OV_VALUE + index, line.value);
    }
    state.lines = lines;
    show(COMPONENT.PLAN, main);
    if (main) set(COMPONENT.PLAN, planText(state, planned));

    // A row's own list.
    const sub = Boolean(panel) && !main;
    for (const component of [COMPONENT.BACK, COMPONENT.BACK_LABEL, COMPONENT.SUB_TITLE]) show(component, sub);
    const list = sub ? subRows(player, state, keep) : [];
    const pages = Math.max(1, Math.ceil(list.length / SUB.rows));
    state.page = Math.min(state.page, pages - 1);
    for (const component of [COMPONENT.PREV, COMPONENT.PREV_LABEL, COMPONENT.PAGE, COMPONENT.NEXT, COMPONENT.NEXT_LABEL]) show(component, sub && pages > 1);
    if (pages > 1) set(COMPONENT.PAGE, `${state.page + 1}/${pages}`);
    if (sub) set(COMPONENT.SUB_TITLE, { sort: "Sort by", places: "Where", banks: "Bank", needs: "Requirements",
      food: "Food and potions", train: "Combat style", loot: "Loot", keep: "Keep items", full: "When full", limit: "Stop after" }[panel] ?? "");
    const shown = list.slice(state.page * SUB.rows, state.page * SUB.rows + SUB.rows);
    state.shown = shown;
    for (let index = 0; index < SUB.rows; index++) {
      const entry = shown[index];
      const stepped = Boolean(entry?.amount);
      show(SUB_ROW + index, Boolean(entry?.pick));
      show(SUB_OFF + index, Boolean(entry && entry.mark !== undefined && !entry.mark));
      show(SUB_ON + index, Boolean(entry?.mark));
      show(SUB_ICON + index, Boolean(entry?.icon >= 0));
      show(SUB_LABEL + index, Boolean(entry));
      show(SUB_DETAIL + index, Boolean(entry && !stepped));
      for (const component of [SUB_MINUS + index, SUB_MINUS_LABEL + index, SUB_AMOUNT + index, SUB_PLUS + index, SUB_PLUS_LABEL + index]) show(component, stepped);
      if (!entry) continue;
      // The label sits after the tick, and after the item's icon when it has one.
      const indent = (entry.mark !== undefined ? 20 : 4) + (entry.icon >= 0 ? 26 : 0);
      move(SUB_LABEL + index, RIGHT.x + 6 + indent, SUB.y + index * SUB.pitch);
      if (entry.icon >= 0) {
        move(SUB_ICON + index, RIGHT.x + 6 + (entry.mark !== undefined ? 20 : 0), SUB.y + index * SUB.pitch);
        sender.sendItemOnInterfaces(uid(SUB_ICON + index), entry.icon, 1);
      }
      set(SUB_LABEL + index, entry.label);
      set(SUB_DETAIL + index, entry.detail ?? "");
      if (stepped) set(SUB_AMOUNT + index, entry.amount);
    }
  }

  function planText(state, planned) {
    if (planned.refused) return col(COL.bad, clip(planned.refused, 90));
    if (planned.goBack) return "Walks back to where you were, then picks up where you left off.";
    if (!planned.trip) {
      if (state.selected.family === "make") {
        const action = planned.place.atBank ? "Refills at" : "Refills between trips at";
        return `${action} ${planned.plan.bank.name}.`;
      }
      return "Starts where you stand.";
    }
    return clip(capital(`${(planned.steps ?? []).join(", ")}.`), 110);
  }

  /** A sub-list's entries: { label, detail?, mark? (a tick), icon? (an item), amount? (< n >), pick, value, step? }. */
  function subRows(player, state, keep) {
    const row = state.selected;
    switch (state.panel) {
      case "sort":
        return SORTS.map(([value, label]) => ({ label, value, mark: state.sort === value, pick: true }));
      case "places": {
        const places = placesOf(player, state);
        const chosen = placeOf(player, state, places);
        return places.map((place) => ({
          label: place.locked ? col(COL.off, clip(place.name, 26)) : clip(place.name, 26), mark: place.id === chosen?.id, pick: true, value: place,
          detail: place.locked ? col(COL.bad, place.locked.startsWith("Members") ? "members" : "locked") : place.checking ? "checking..." : `${place.tiles} tiles`,
        }));
      }
      case "banks": {
        const place = bankAnchor(player, state);
        const options = banksOf(player, place);
        const chosen = bankOf(state, options);
        const banks = options.map((each) => ({ label: each.locked ? col(COL.off, clip(each.name, 26)) : clip(each.name, 26),
          detail: each.locked ? col(COL.bad, clip(each.locked, 23)) : `${each.tiles} tiles`,
          mark: each.key === chosen?.key, pick: true, value: each }));
        if (row.key === "slayer:task") banks.unshift({ label: "Nearest to the task", mark: !state.bankKey, pick: true, value: {} });
        return banks;
      }
      case "needs": {
        const need = atlas.needs(player, row.key);
        const lines = keep?.reason ? [{ state: "missing", text: keep.reason, detail: "" }, ...need.lines] : need.lines;
        return lines.map((line) => ({
          label: col(line.state === "met" ? COL.good : COL.bad, clip(line.text, 24)),
          detail: line.state === "met" ? (/bank/.test(line.detail) ? "from your bank" : line.detail) : clip(line.detail, 22),
        }));
      }
      case "train":
        return TRAIN_STEPS.map((key) => ({ label: TRAIN_NAMES[key], mark: supplies.trainAs?.(player) === key, pick: true, value: key }));
      case "full":
        return FULL.map(([value, label]) => ({ label, value, mark: fullOf(player, state) === value, pick: true }));
      case "limit":
        return LIMITS.map(({ label, value }) => ({ label, value, mark: state.limit === value, pick: true }));
      case "food": {
        const steps = supplies ? [
          { label: "Eat below", amount: `${supplies.eatAt(player)}%`, step: "eat" },
        ] : [];
        const picks = supplies?.picks?.(player) ?? new Map();
        const list = supplies?.rows?.(player) ?? [];
        if (!list.length) return [...steps, { label: col(COL.off, "No food or potions in your bank.") }];
        return [...steps, ...list.map((entry) => ({ label: clip(entry.label, picks.has(entry.id) ? 16 : 22), mark: picks.has(entry.id), icon: entry.id, pick: true, value: entry,
          detail: clip(entry.detail, 18), amount: picks.has(entry.id) ? String(picks.get(entry.id)) : null }))];
      }
      case "keep": {
        if (!keep?.rows.length) return [{ label: "Inventory is empty." }];
        return [...keep.rows].sort((a, b) => Number(Boolean(b.auto)) - Number(Boolean(a.auto)))
          .map(({ id, amount, auto, keep }) => ({ label: clip(itemName(id), 22), icon: id, mark: keep,
            detail: auto ?? (amount > 1 ? `×${amount}` : ""), pick: !auto, value: id }));
      }
      case "loot": {
        // Bones and ashes, then every drop the monster has, commonest first, a tick each.
        const monster = monsterFor(row);
        const drops = lootRows(player, row);
        const choices = [
          ...(supplies?.worthText ? [{ label: "Always loot over", amount: supplies.worthText(player), step: "worth" }] : []),
          { label: "Bury bones", mark: loot.buries(player), pick: true, toggle: "bury" },
          { label: "Scatter ashes", mark: loot.scatters(player), pick: true, toggle: "scatter" },
        ];
        if (!drops) return [...choices, { label: col(COL.off, "What it drops isn't known.") }];
        return [...choices, ...drops.map((drop) => ({ label: clip(drop.label, 20), mark: loot.picked(player, monster, drop), icon: drop.ids?.[0] ?? -1,
          detail: drop.detail ?? "", pick: true, drop }))];
      }
      default: return [];
    }
  }

  // ---- opening, choosing, starting ----

  function open(player) {
    const state = view(player);
    state.tab = TAB.Skills;
    state.hidden = new Map();
    state.positions = new Map();
    state.note = "";
    player.setInterfaceId(GROUP_ID);
    player.getPacketSender().sendSubInterface(MAIN_MODAL, GROUP_ID, 0, { postScripts: [{ scriptId: FRAME_SCRIPT, args: [uid(COMPONENT.FRAME), "Auto-skill"] }] });
    state.selected = null;
    state.keep.clear();
    state.panel = "main";
    state.skillHead = null;
    sendRows(player);
    render(player);
    // The map is read in the background after the server starts: the list fills in when it's done.
    if (!atlas.ready()) {
      atlas.build().then(() => {
        if (!isOpen(player)) return;
        state.selected = null;
        sendRows(player);
        render(player);
      }).catch(() => {
        if (!isOpen(player)) return;
        state.note = "The world catalogue couldn't load. Try reopening Auto-skill.";
        render(player);
      });
    }
  }
  function toggle(player) {
    if (isOpen(player)) player.getPacketSender().sendInterfaceRemoval();
    else open(player);
  }
  function showTab(player, state, tab) {
    state.tab = tab;
    state.selected = null;
    state.panel = "main";
    state.note = "";
    state.sort = fightTab(TABS[tab]) ? "best" : "level";
    state.taskOnly = false;
    state.nearLevel = false;
    state.skillHead = tab === TAB.Skills ? null : { skill: TABS[tab], count: tabRows(state).length };
    sendTab(player, true);
  }

  /**
   * A fight eats what the player carries: the biggest stack of food (5 or more) is picked, as the run picks it when it
   * starts, so the trip doesn't bank it first (Luka 11-21: "full inventory of lobsters ... should auto pick if I have
   * them in my inventory").
   */
  function pickCarriedFood(player) {
    const carried = new Map();
    for (const item of player.getInventory().getItems?.() ?? []) {
      if (item && item.getAmount() > 0) carried.set(item.getId(), (carried.get(item.getId()) ?? 0) + item.getAmount());
    }
    supplies?.selectCarriedFood?.(player, carried);
  }

  function choose(player, state, row) {
    if (isFight(row)) pickCarriedFood(player);
    state.selected = row;
    state.taskCamp = row.key === "slayer:task" && !row.locked ? taskCamp?.(player) : null;
    state.panel = "main";
    state.page = 0;
    state.place = null;
    state.bankKey = null;
    state.note = "";
    if (placed(row) && !row.minigame && !row.locked) {
      atlas.checkRoutes(player, row.key, () => {
        if (isOpen(player) && state.selected === row) render(player);
      });
    }
  }

  /** Server custom (kofi, 2026-11-26): what Start buys at the Grand Exchange for a locked row, or null (fullauto.js). */
  function shopFor(player, row) {
    if (!fullAuto || !row?.locked) return null;
    try { return fullAuto.shopping(player, row, { manual: true }); } catch { return null; }
  }

  function begin(player, state) {
    // Something started by hand takes over from a Full auto-skill session.
    fullAuto?.manual?.(player);
    // Locked only by what can be bought: the Grand Exchange first, then the activity (nearest place, nearest bank).
    const shop = shopFor(player, state.selected);
    if (shop) return fullAuto.buyThenStart(player, state.selected, shop, { limit: state.limit });
    const planned = planFor(player, state);
    if (planned.refused) return planned.refused;
    if (planned.goBack) return goBack(player, planned.goBack, planned.plan);
    if (planned.needs && !planned.needs.ready) {
      const missing = planned.needs.lines.find((line) => line.state === "missing");
      return `You can't yet: ${missing ? `${missing.text}${missing.detail ? ` (${missing.detail})` : ""}` : "something's missing"}.`;
    }
    if (!planned.trip) return start(player, planned.plan);
    // Already there with nothing to bank or take out: start where they stand.
    const there = planned.place && planned.place.tiles <= 12 && !planned.trip.prepBank;
    if (there && planned.plan.family !== "travel") return start(player, planned.plan);
    return startTrip(player, planned.trip);
  }

  function onClick({ player, buttonId, slot, opId }) {
    if (!isOpen(player)) return false;
    const state = view(player);
    const component = buttonId & 0xffff;
    state.note = "";

    if (component >= GRID_BUTTON && component < GRID_BUTTON + TABS.length - 1) {
      const auto = fullAuto ? FULL_AUTO[TABS[component - GRID_BUTTON + 1]] : null;
      if (state.tab === TAB.Skills && auto) {
        // Full auto-skill, or Full auto-skill (buy items): the session starts and the window closes.
        const refused = fullAuto.start(player, { buy: auto.buy });
        if (!refused) { player.getPacketSender().sendInterfaceRemoval(); return true; }
        state.note = refused;
      } else if (state.tab === TAB.Skills) showTab(player, state, component - GRID_BUTTON + 1);
      render(player);
      return true;
    }
    if ((component >= ROW_LABEL && component < ROW_LABEL + LIST.slots)
      || (component >= ROW_BACK && component < ROW_BACK + LIST.slots)) {
      const row = state.byId.get(slot);
      if (!row || state.tab === TAB.Skills || !belongs(row, TABS[state.tab])) return true;
      if (state.selected !== row) {
        choose(player, state, row);
        // A monster picked from Attack, Strength, Defence or Ranged trains that skill.
        const train = COMBAT_TABS[TABS[state.tab]];
        if (row.fight && train) supplies?.setTrainAs?.(player, train);
      }
      if (opId === OP.START) {
        const refused = begin(player, state);
        if (refused) state.note = refused;
        else { player.getPacketSender().sendInterfaceRemoval(); return true; }
      }
      render(player);
      return true;
    }
    if (component === COMPONENT.BACK_SKILLS) {
      showTab(player, state, TAB.Skills);
      render(player);
      return true;
    }
    if (component === COMPONENT.SORT && state.tab !== TAB.Skills) {
      state.panel = state.panel === "sort" ? "main" : "sort";
      state.page = 0;
      render(player);
      return true;
    }
    if ([COMPONENT.HIDE_BOX, COMPONENT.TASK_FILTER, COMPONENT.LEVEL_FILTER].includes(component)) {
      if (component === COMPONENT.HIDE_BOX) player.setAttribute?.(HIDE_ATTRIBUTE, !hideLocked(player));
      if (component === COMPONENT.TASK_FILTER) state.taskOnly = !state.taskOnly;
      if (component === COMPONENT.LEVEL_FILTER) state.nearLevel = !state.nearLevel;
      state.selected = null;
      state.panel = "main";
      sendTab(player);
      render(player);
      return true;
    }
    if (component === COMPONENT.START) {
      const refused = begin(player, state);
      if (refused) state.note = refused;
      else { player.getPacketSender().sendInterfaceRemoval(); return true; }
      render(player);
      return true;
    }
    if (component === COMPONENT.STOP) {
      stop(player, "You stop auto-skilling.", { byPlayer: true });
      render(player);
      return true;
    }
    if (!state.selected && state.panel !== "sort") return true;

    // The overview's rows.
    if (component >= OV_ROW && component < OV_ROW + OVERVIEW.rows) {
      const line = state.lines?.[component - OV_ROW];
      if (line?.open) { state.panel = line.open; state.page = 0; }
      else if (line?.cycle === "full") setFull(player, state, FULL[(FULL.findIndex(([key]) => key === fullOf(player, state)) + 1) % FULL.length][0]);
      render(player);
      return true;
    }
    if (component === COMPONENT.BACK) {
      state.panel = "main";
      state.page = 0;
      render(player);
      return true;
    }
    if (component === COMPONENT.PREV || component === COMPONENT.NEXT) {
      state.page = Math.max(0, state.page + (component === COMPONENT.NEXT ? 1 : -1));
      render(player);
      return true;
    }
    // A sub-list's row: a place, a bank, a food ticked, a drop ticked.
    if (component >= SUB_ROW && component < SUB_ROW + SUB.rows) {
      const entry = state.shown?.[component - SUB_ROW];
      if (state.panel === "sort" && entry?.pick) {
        state.sort = entry.value;
        state.panel = "main";
        sendLayout(player, tabRows(state), true);
      } else if (state.panel === "places" && entry?.value) {
        if (entry.value.locked) state.note = `${entry.value.name}: ${entry.value.locked}`;
        else { state.place = entry.value.id; state.bankKey = null; state.panel = "main"; }
      } else if (state.panel === "banks" && entry?.value) {
        if (entry.value.locked) state.note = `${entry.value.name}: ${entry.value.locked}`;
        else { state.bankKey = entry.value.key ?? null; state.panel = "main"; }
      } else if (state.panel === "train" && entry?.pick) {
        supplies.setTrainAs(player, entry.value);
        state.panel = "main";
      } else if (state.panel === "full" && entry?.pick) {
        setFull(player, state, entry.value);
        state.panel = "main";
      } else if (state.panel === "limit" && entry?.pick) {
        state.limit = entry.value;
        state.panel = "main";
      } else if (state.panel === "food" && entry?.value) {
        supplies?.toggle(player, entry.value.id);
      } else if (state.panel === "keep" && entry?.pick) {
        if (state.keep.has(entry.value)) state.keep.delete(entry.value);
        else state.keep.add(entry.value);
      } else if (state.panel === "loot" && entry) {
        if (entry.toggle === "bury") loot.setBuries(player, !loot.buries(player));
        else if (entry.toggle === "scatter") loot.setScatters(player, !loot.scatters(player));
        else if (entry.drop) loot.toggle(player, monsterFor(state.selected), entry.drop);
      }
      render(player);
      return true;
    }
    // A sub-list's < and >: how many of a food, when it eats, what it trains.
    const amountRow = [[SUB_MINUS, false], [SUB_PLUS, true]].find(([first]) => component >= first && component < first + SUB.rows);
    if (amountRow) {
      const entry = state.shown?.[component - amountRow[0]];
      const up = amountRow[1];
      if (entry?.step === "eat") supplies?.stepEatAt(player, up);
      else if (entry?.step === "worth") supplies?.stepWorth(player, up);
      else if (entry?.step === "train") supplies?.stepTrainAs(player, up);
      else if (entry?.value?.id !== undefined) supplies?.bump(player, entry.value.id, up ? 1 : -1);
      render(player);
      return true;
    }
    render(player);
    return true;
  }

  function onClosed() {}

  const clickable = [
    COMPONENT.BACK_SKILLS, COMPONENT.HIDE_BOX, COMPONENT.SORT, COMPONENT.TASK_FILTER, COMPONENT.LEVEL_FILTER,
    COMPONENT.START, COMPONENT.STOP, COMPONENT.BACK, COMPONENT.PREV, COMPONENT.NEXT,
    ...Array.from({ length: TABS.length - 1 }, (_, index) => GRID_BUTTON + index),
    ...Array.from({ length: LIST.slots }, (_, index) => ROW_LABEL + index),
    ...Array.from({ length: LIST.slots }, (_, index) => ROW_BACK + index),
    ...Array.from({ length: OVERVIEW.rows }, (_, index) => OV_ROW + index),
    ...Array.from({ length: SUB.rows }, (_, index) => [SUB_ROW + index, SUB_MINUS + index, SUB_PLUS + index]).flat(),
  ].map(uid);

  return { open, toggle, render, onClick, onClosed, clickable, isOpen, message, _test: { view, collect, planFor, overviewRows, subRows, sendRows } };
}

module.exports = { GROUP_ID, COMPONENT, TABS, SKILLS, SKILL_SPRITE, GRID_BUTTON, GRID_ICON, GRID_LABEL, DATA_PARTS, buildAtlasWindow, createAtlasWindow, uid };
