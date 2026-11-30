"use strict";
// The Auto-skill window, the orb's click (and ::autoskill). It asks one question first -- **which skill** -- and
// everything after follows from the answer (Luka 11-14: "make it skill-based. So instead of showing the gather etc.,
// it shows based on which skills you train ... you can expand, and then it shows everything within that skill
// category ... everything should be based on what you select in the first step").
//
//   +---------------------------------------------------------------+
//   | Auto-skill                                                     |
//   | SKILL            | Chopping here                   < 1/2 >     |
//   | [ic] Woodcutting3| [x] Willow tree          12 tiles north     |
//   | [ic] Mining     5| [ ] Oak tree             18 tiles north-east|
//   | [ic] Combat     2| [ ] Yew tree             26 tiles east      |
//   | [ic] Cooking    4|                                             |
//   | [ic] Recent     2|                                             |
//   |------------------+---------------------------------------------|
//   | Bank: [ Draynor Village bank (12 tiles north)              v ] |
//   | [x] Bank by itself  [ ] Drop when full      ( Loot ) ( Food )  |
//   | Auto-skill time |||||||......  2 h 14 min          [  Start  ] |
//   +---------------------------------------------------------------+
//
// The left column is the skills that have something to offer where the player stands -- Woodcutting only when there
// are trees about, Cooking only when their bank holds something to cook -- each with the stats tab's own icon and how
// many jobs it has. Picking one fills the right column with that skill's jobs, nearest first: the trees about, the
// rocks about, the monsters about, and the things the bank makes for that skill, which are the same thing to a player
// ("I want to train Cooking") however differently the plugin reaches them.
//
// What the right column shows besides the jobs follows the skill too. Loot picks, Bury bones and Scatter ashes are
// fighting ideas, so Loot and Food only appear for Combat (Luka: "the loot doesn't matter if I pick skilling"); the
// bank line and Bank by itself / Drop when full apply to everything that fills a pack. The player's recent runs are a
// row of their own at the foot of the skill column rather than rows mixed in with what is near, so they are a click
// away without clogging the list.
//
// Ticking several jobs of one skill shares the haul between them (- and +, a part each). A thing the bank makes is
// ticked the same way, with < and > where it can be made into more than one thing. Start sets the player off
// (driver.js) and the window closes; while a run goes on the window says what it's doing, with Stop.
//
// Laid out in OSRS's own style, as the plugin's other windows are: the standard frame and title, the stats tab's skill
// icons, OSRS's checkboxes, a dropdown with the scrollbar's arrows, and the green button bottom right.

const { chebyshev, tileOf, direction, above } = require("./scan");

const GROUP_ID = 30407;
// How far apart one bank's booths stand: the player's bank is found again by where it is, not by its key alone.
const BANK_SAME_TILES = 12;
const TASK_BANK = "bank:nearest-task";
const TASK_BANK_LABEL = "Closest to Slayer camp";
const MAIN_MODAL = (161 << 16) | 16;
const FRAME_SCRIPT = 227;
// The fixed layout's game view is 512x334, and the window is centred in it, so this is as large as it can be and
// still fit every layout the game has.
const MODAL = { width: 512, height: 330 };
const MARGIN = 10;
const HEAD_Y = 36;
const ROWS_Y = 54;
// The skill column, and the jobs beside it.
const SKILLS = { x: MARGIN, width: 120, rows: 9, pitch: 22, icon: 25 };
const JOBS = { x: SKILLS.x + SKILLS.width + 8, rows: 9, pitch: 22 };
JOBS.width = MODAL.width - MARGIN - JOBS.x;
JOBS.labelX = JOBS.x + 26;
JOBS.detailX = JOBS.labelX + 182;
const ROWS = JOBS.rows;
const LIST_HEIGHT = JOBS.rows * JOBS.pitch;
// The foot: the bank line, the options line, and the time bar with the main button.
const FOOT_Y = ROWS_Y + LIST_HEIGHT + 6;
const BANK_ROW = { y: FOOT_Y, height: 20, labelWidth: 38 };
const OPTIONS_ROW = { y: FOOT_Y + 25, height: 16 };
const MAIN_ROW = { y: FOOT_Y + 46 };
const DROPDOWN = { x: MARGIN + BANK_ROW.labelWidth, y: BANK_ROW.y, height: BANK_ROW.height, rowPitch: 18, options: 8 };
DROPDOWN.width = MODAL.width - MARGIN - DROPDOWN.x;
// The bank line sits at the foot, so its list opens upwards, over the jobs, rather than out of the window. The
// rows are filled from the bottom one up (render), so a list of three banks sits on the dropdown instead of
// floating where eight banks would have reached (Luka 11-14: "the menu pops up way above it and it's detached").
DROPDOWN.listY = DROPDOWN.y - DROPDOWN.options * DROPDOWN.rowPitch - 1;
// The page arrows, in the jobs column's header.
const PAGE = { nextX: MODAL.width - MARGIN - 18, textWidth: 70 };
PAGE.textX = PAGE.nextX - 4 - PAGE.textWidth;
PAGE.prevX = PAGE.textX - 4 - 18;
// OSRS's green button, the login screen's (titlebutton, 147x41), at 4/5 of its size, as the other windows have it.
const MAIN_BUTTON_SPRITE = 500;
const MAIN_BUTTON = { width: 118, height: 33 };
const BUTTON = { height: 19, width: 64 };
const SHARE = { size: 16, textWidth: 30 };
// The share column, at the jobs' right edge: - value +.
SHARE.plusX = MODAL.width - MARGIN - SHARE.size;
SHARE.textX = SHARE.plusX - 2 - SHARE.textWidth;
SHARE.minusX = SHARE.textX - 2 - SHARE.size;
const MAX_WEIGHT = 9;
// The time bar: blocks that light up as auto-skill time is earned.
// The green button's corner is kept clear: everything else on the last two lines ends before it.
const MAIN_LEFT = MODAL.width - MARGIN - MAIN_BUTTON.width - 8;
const TIME = { y: MAIN_ROW.y + 6, labelWidth: 84, segments: 12, segmentWidth: 6, gap: 1, height: 10 };
TIME.x = MARGIN + 64 + 22 + TIME.labelWidth;
TIME.width = TIME.segments * (TIME.segmentWidth + TIME.gap) - TIME.gap;
// Always take, on the Loot view: a short caption and < value >.
const WORTH = { labelWidth: 28 };
// Looking again is a refresh, not a sentence: the game's own refresh icon (SpriteID.REFRESH) in the title bar, left
// of the frame's close box (Luka 11-14: "look again is a refresh, place it top right by the x or something with a
// fitting icon").
const REFRESH_SPRITE = 1412;
const REFRESH = { x: MODAL.width - 62, y: 8, size: 20 };

const FONT_SMALL = 494;
const FONT_BOLD = 496;
const COLOUR_TITLE = 0xff981f;
const COLOUR_HEADER = 0xffd27f;
const COLOUR_TEXT = 0xe8ded0;
const COLOUR_MUTED = 0xc5b79b;
const COLOUR_OFF = 0x9a8c74;
const COLOUR_PANEL = 0x211b16;
const COLOUR_PICKED = 0x3a3125;
const COLOUR_MAIN_LABEL = 0xffffff;
const BUTTON_COLOUR = 0x2b241b;
const BUTTON_HOVER_COLOUR = 0x3a3125;
const TIME_TRACK_COLOUR = 0x15110d;
const TIME_FILL_COLOUR = 0xd4a017;
const DROPDOWN_ROW_COLOUR = 0x1a1511;
const DROPDOWN_HOVER_COLOUR = 0x3a3125;
// options_radio_buttons: off, and on (a tick); scrollbar_v2's arrows for the dropdown.
const CHECKBOX = { off: 697, on: 699 };
const ARROW_DOWN_SPRITE = 788;
const ARROW_UP_SPRITE = 773;
// The stats tab's own 25x25 skill icons, by the label this window displays (client/rs/skill/skillIcons.ts). Combat
// stands for the fighting skills together, and wears Attack's; a run of the player's own is the total-level icon.
const SKILL_ICON = {
  Attack: 197, Strength: 198, Defence: 199, Ranged: 200, Prayer: 201, Magic: 202, Hitpoints: 203,
  Agility: 204, Herblore: 205, Thieving: 206, Crafting: 207, Fletching: 208, Mining: 209, Smithing: 210,
  Fishing: 211, Cooking: 212, Firemaking: 213, Woodcutting: 214, Runecraft: 215, Slayer: 216,
  Farming: 217, Hunter: 220, Construction: 221, Sailing: 228, Combat: 197, Recent: 222,
};
const SKILL_NAMES = Object.keys(SKILL_ICON);
const ICON_SLOTS = SKILL_NAMES.length;
// Where a skill comes in the column: the gathering skills a player trains out in the world first, then the ones fed
// from a bank, then Combat, with the player's own recent runs last.
const SKILL_ORDER = [
  "Combat", "Woodcutting", "Mining", "Fishing", "Hunter", "Thieving", "Agility", "Farming", "Construction", "Sailing",
  "Slayer", "Cooking", "Firemaking", "Crafting", "Fletching", "Smithing", "Herblore", "Runecraft", "Magic",
  "Prayer", "Recent",
];
const RECENT = "Recent";

const COMPONENT = {
  ROOT: 0, FRAME: 1, SKILL_PANEL: 2, JOB_PANEL: 3, FOOT_LINE: 4,
  SKILL_HEAD: 10, JOB_HEAD: 11, EMPTY: 12,
  PAGE_PREV: 13, PAGE_PREV_LABEL: 14, PAGE_TEXT: 15, PAGE_NEXT: 16, PAGE_NEXT_LABEL: 17,
  BANK_LABEL: 18, DROPDOWN_BOX: 19, DROPDOWN_LABEL: 20, DROPDOWN_SHUT: 21, DROPDOWN_OPEN: 22,
  AUTO_BANK_BOX: 23, AUTO_BANK_OFF: 24, AUTO_BANK_ON: 25, AUTO_BANK_LABEL: 26,
  DROP_BOX: 27, DROP_OFF: 28, DROP_ON: 29, DROP_LABEL: 30,
  LOOT_BUTTON: 31, LOOT_BUTTON_LABEL: 32, FOOD_BUTTON: 33, FOOD_BUTTON_LABEL: 34, BACK_BUTTON: 35, BACK_BUTTON_LABEL: 36,
  TIME_LABEL: 37, TIME_TEXT: 38, TIME_TRACK: 39,
  STATUS: 40, RESCAN: 41, RESCAN_LABEL: 42,
  START: 43, START_LABEL: 44, STOP: 45, STOP_LABEL: 46,
  BURY_BOX: 50, BURY_OFF: 51, BURY_ON: 52, BURY_LABEL: 53,
  SCATTER_BOX: 54, SCATTER_OFF: 55, SCATTER_ON: 56, SCATTER_LABEL: 57,
  WORTH_LABEL: 58, WORTH_PREV: 59, WORTH_PREV_LABEL: 60, WORTH_TEXT: 61, WORTH_NEXT: 62, WORTH_NEXT_LABEL: 63,
  NOTE: 64, SKILL_PREV: 65, SKILL_PREV_LABEL: 66, SKILL_NEXT: 67, SKILL_NEXT_LABEL: 68,
  // The one "you are here" box on the skill column, moved to whichever row the player is on (IF_SETPOSITION).
  // 79, so it draws over the rows (70-78) and under their names (80-88): a component draws in its own number's
  // order, and at 69 the row's own rect went over the top of it and the pick was marked by nothing at all.
  SKILL_HERE: 79,
};
// The skill column takes 70-98 (its rows, names and counts) and the jobs column 100-198, so the controls added
// later live above the dropdown's own list and the time bar.
const LATE = {
  MONSTER_PREV: 260, MONSTER_PREV_LABEL: 261, MONSTER_NEXT: 262, MONSTER_NEXT_LABEL: 263, JOB_HEAD_INSET: 264,
  EAT_LABEL: 265, EAT_PREV: 266, EAT_PREV_LABEL: 267, EAT_TEXT: 268, EAT_NEXT: 269, EAT_NEXT_LABEL: 270,
  TRAIN_LABEL: 271, TRAIN_PREV: 272, TRAIN_PREV_LABEL: 273, TRAIN_TEXT: 274, TRAIN_NEXT: 275, TRAIN_NEXT_LABEL: 276,
  CLOSEST_BOX: 277, CLOSEST_OFF: 278, CLOSEST_ON: 279, CLOSEST_LABEL: 280, COMBAT_HEAD: 281,
};
Object.assign(COMPONENT, LATE);
// The skill column: a row, its name, its count, and every skill's icon on it (a graphic's sprite can't be changed
// once the group is built, so each row carries them all and shows the one it wants).
const SKILL_ROW = 70;
const SKILL_NAME = 80;
const SKILL_COUNT = 90;
const SKILL_ICON_BASE = 1000;
const skillIcon = (row, slot) => SKILL_ICON_BASE + row * ICON_SLOTS + slot;
// The jobs column.
const JOB_ROW = 100;
const JOB_OFF = 110;
const JOB_ON = 120;
const JOB_LABEL = 130;
const JOB_DETAIL = 140;
const JOB_MINUS = 150;
const JOB_MINUS_LABEL = 160;
const JOB_SHARE = 170;
const JOB_PLUS = 180;
const JOB_PLUS_LABEL = 190;
// The dropdown's list.
// The bank's list, numbered above the skill icons (SKILL_ICON_BASE and up), since a component draws in its own
// number's order and a list that opens over the column has to be over its icons too. A strip behind each row,
// then the row, then its label.
const OPTION_BACK = 2000;
const OPTION_ROW = 2010;
const OPTION_LABEL = 2030;

const TIME_SEGMENT = 240;
const BUTTON_LABEL = (button) => button + 1;

const SKILL_HEAD = "SKILL";
const EMPTY = {
  skills: "There's nothing to train here. Stand by some rocks, trees, a fishing spot or some monsters, or by a bank with something to make.",
  jobs: "Nothing for this skill where you stand.",
  loot: "What it drops isn't known.",
  food: "Your bank and inventory have no food or potions.",
  recent: "Nowhere yet. Auto-skill somewhere and it's kept here, to walk back to.",
};
// In the Wilderness, kept out (wild.js): why the lists are empty.
const WILDERNESS = "Auto-skill stays out of the Wilderness. Step out of it, then look again (the refresh, top right).";
const HINT = {
  jobs: "Tick what to train on, then Start.",
  loot: "Tick what to take when it dies; Take: taken anyway, whatever's ticked.",
  food: "Tick what a fight takes from the bank, when it eats, and what it trains.",
  recent: "Tick where to go back to, then Start.",
};

const uid = (component) => (GROUP_ID << 16) | component;
const allOps = (count) => Array.from({ length: count }, (_, index) => 1 << (index + 1)).reduce((sum, bit) => sum | bit, 0);
const amount = (count) => String(count).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const capitalise = (text) => `${String(text).charAt(0).toUpperCase()}${String(text).slice(1)}`;

function buildWindow(widgets) {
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
  const small = (component, labelComponent, x, y, label, action, overrides = {}) => {
    rect(component, x, y, SHARE.size, SHARE.size, {
      color: BUTTON_COLOUR, mouseOverColor: BUTTON_HOVER_COLOUR, textColor: BUTTON_COLOUR, opacity: 32, ...ops([action]), ...overrides,
    });
    text(labelComponent, x, y, SHARE.size, SHARE.size, { text: label, textColor: COLOUR_HEADER, xTextAlignment: 1, fontId: FONT_BOLD, ...overrides });
  };
  const button = (component, x, y, width, label, action, overrides = {}) => {
    rect(component, x, y, width, BUTTON.height, {
      color: BUTTON_COLOUR, mouseOverColor: BUTTON_HOVER_COLOUR, textColor: BUTTON_COLOUR, opacity: 32, ...ops([action]), ...overrides,
    });
    text(BUTTON_LABEL(component), x, y + 2, width, BUTTON.height - 4, {
      text: label, textColor: COLOUR_HEADER, xTextAlignment: 1, fontId: FONT_BOLD, ...overrides,
    });
  };
  const tick = (box, off, on, label, x, y, width, caption) => {
    rect(box, x, y, width, SHARE.size, { color: 0x000000, mouseOverColor: 0xffffff, opacity: 255, ...ops(["Toggle"]) });
    graphic(off, x, y, 16, 16, CHECKBOX.off);
    graphic(on, x, y, 16, 16, CHECKBOX.on, hidden);
    text(label, x + 20, y, width - 20, SHARE.size, { text: caption, textColor: COLOUR_TEXT });
  };

  // The two columns' backing and their headers.
  rect(COMPONENT.SKILL_PANEL, SKILLS.x - 2, ROWS_Y - 2, SKILLS.width + 4, LIST_HEIGHT + 4, { color: COLOUR_PANEL, opacity: 32 });
  rect(COMPONENT.JOB_PANEL, JOBS.x - 2, ROWS_Y - 2, JOBS.width + 4, LIST_HEIGHT + 4, { color: COLOUR_PANEL, opacity: 32 });
  rect(COMPONENT.FOOT_LINE, MARGIN, FOOT_Y - 6, MODAL.width - 2 * MARGIN, 1, { color: COLOUR_PANEL, opacity: 64 });
  text(COMPONENT.SKILL_HEAD, SKILLS.x + 2, HEAD_Y, SKILLS.width - 40, 16, { text: SKILL_HEAD, textColor: COLOUR_HEADER, fontId: FONT_BOLD });
  small(COMPONENT.SKILL_PREV, COMPONENT.SKILL_PREV_LABEL, SKILLS.x + SKILLS.width - 36, HEAD_Y, "<lt>", "Previous", hidden);
  small(COMPONENT.SKILL_NEXT, COMPONENT.SKILL_NEXT_LABEL, SKILLS.x + SKILLS.width - 16, HEAD_Y, "<gt>", "Next", hidden);
  small(COMPONENT.MONSTER_PREV, COMPONENT.MONSTER_PREV_LABEL, JOBS.x + 2, HEAD_Y, "<lt>", "Previous", hidden);
  small(COMPONENT.MONSTER_NEXT, COMPONENT.MONSTER_NEXT_LABEL, JOBS.x + 20, HEAD_Y, "<gt>", "Next", hidden);
  text(COMPONENT.JOB_HEAD, JOBS.x + 2, HEAD_Y, PAGE.prevX - JOBS.x - 8, 16, { textColor: COLOUR_HEADER, fontId: FONT_BOLD });
  text(COMPONENT.JOB_HEAD_INSET, JOBS.x + 42, HEAD_Y, PAGE.prevX - JOBS.x - 48, 16, { textColor: COLOUR_HEADER, fontId: FONT_BOLD, ...hidden });
  text(COMPONENT.COMBAT_HEAD, JOBS.x + 2, HEAD_Y, 100, 16, { textColor: COLOUR_HEADER, fontId: FONT_BOLD, ...hidden });
  tick(COMPONENT.CLOSEST_BOX, COMPONENT.CLOSEST_OFF, COMPONENT.CLOSEST_ON, COMPONENT.CLOSEST_LABEL,
    JOBS.x + 110, HEAD_Y, 108, "Kill closest");
  small(COMPONENT.PAGE_PREV, COMPONENT.PAGE_PREV_LABEL, PAGE.prevX, HEAD_Y, "<lt>", "Previous page", hidden);
  text(COMPONENT.PAGE_TEXT, PAGE.textX, HEAD_Y, PAGE.textWidth, SHARE.size, { textColor: COLOUR_MUTED, xTextAlignment: 1, ...hidden });
  small(COMPONENT.PAGE_NEXT, COMPONENT.PAGE_NEXT_LABEL, PAGE.nextX, HEAD_Y, "<gt>", "Next page", hidden);

  // The skill column: a row a skill, with every skill's icon on it and the one it wants shown. The row itself is
  // the click target and is there for every skill shown -- hiding it for all but the current one left the column
  // unclickable (Luka 11-14: "I can't hover and click on the skills to shift skill").
  for (let index = 0; index < SKILLS.rows; index++) {
    const y = ROWS_Y + index * SKILLS.pitch;
    rect(SKILL_ROW + index, SKILLS.x, y, SKILLS.width, SKILLS.pitch - 2, {
      color: 0x000000, mouseOverColor: 0xffffff, opacity: 225, ...ops(["Choose"]), ...hidden,
    });
    for (let slot = 0; slot < ICON_SLOTS; slot++) {
      graphic(skillIcon(index, slot), SKILLS.x + 2, y - 2, SKILLS.icon, SKILLS.icon, SKILL_ICON[SKILL_NAMES[slot]], hidden);
    }
    text(SKILL_NAME + index, SKILLS.x + 30, y, SKILLS.width - 54, SKILLS.pitch - 2, { textColor: COLOUR_TEXT, ...hidden });
    text(SKILL_COUNT + index, SKILLS.x + SKILLS.width - 26, y, 22, SKILLS.pitch - 2, { textColor: COLOUR_MUTED, xTextAlignment: 2, ...hidden });
  }
  // The skill the window is showing: one box, moved to its row as the pick changes (IF_SETPOSITION). It is built
  // after the rows and numbered 79, so it lies over the row it marks and under that row's name and count, and it
  // carries no option of its own, so the row beneath goes on taking the hover and the click.
  rect(COMPONENT.SKILL_HERE, SKILLS.x, ROWS_Y, SKILLS.width, SKILLS.pitch - 2, { color: COLOUR_PICKED, opacity: 80, ...hidden });

  // The jobs column: a tick box, what it is, where it is, and its share of the haul.
  text(COMPONENT.EMPTY, JOBS.x + 6, ROWS_Y + 4, JOBS.width - 12, JOBS.pitch * 3, { textColor: COLOUR_MUTED, yTextAlignment: 0, ...hidden });
  for (let index = 0; index < JOBS.rows; index++) {
    const y = ROWS_Y + index * JOBS.pitch;
    rect(JOB_ROW + index, JOBS.x, y, JOBS.width, JOBS.pitch - 2, { color: 0x000000, mouseOverColor: 0xffffff, opacity: 225, ...ops(["Tick"]), ...hidden });
    graphic(JOB_OFF + index, JOBS.x + 4, y + 3, 16, 16, CHECKBOX.off, hidden);
    graphic(JOB_ON + index, JOBS.x + 4, y + 3, 16, 16, CHECKBOX.on, hidden);
    text(JOB_LABEL + index, JOBS.labelX, y, JOBS.detailX - JOBS.labelX - 2, JOBS.pitch - 2, { textColor: COLOUR_TITLE, ...hidden });
    text(JOB_DETAIL + index, JOBS.detailX, y, SHARE.minusX - JOBS.detailX - 6, JOBS.pitch - 2, { textColor: COLOUR_MUTED, xTextAlignment: 2, ...hidden });
    small(JOB_MINUS + index, JOB_MINUS_LABEL + index, SHARE.minusX, y + 3, "-", "Less", hidden);
    text(JOB_SHARE + index, SHARE.textX, y, SHARE.textWidth, JOBS.pitch - 2, { textColor: COLOUR_TEXT, xTextAlignment: 1, ...hidden });
    small(JOB_PLUS + index, JOB_PLUS_LABEL + index, SHARE.plusX, y + 3, "+", "More", hidden);
  }

  // The bank line.
  text(COMPONENT.BANK_LABEL, MARGIN, BANK_ROW.y + 2, BANK_ROW.labelWidth, 16, { text: "Bank:", textColor: COLOUR_HEADER });
  rect(COMPONENT.DROPDOWN_BOX, DROPDOWN.x, DROPDOWN.y, DROPDOWN.width, DROPDOWN.height, {
    color: BUTTON_COLOUR, mouseOverColor: BUTTON_HOVER_COLOUR, textColor: BUTTON_COLOUR, opacity: 32, ...ops(["Choose"]),
  });
  text(COMPONENT.DROPDOWN_LABEL, DROPDOWN.x + 8, DROPDOWN.y + 2, DROPDOWN.width - 30, 16, { textColor: COLOUR_TEXT });
  graphic(COMPONENT.DROPDOWN_SHUT, DROPDOWN.x + DROPDOWN.width - 18, DROPDOWN.y + 5, 12, 12, ARROW_DOWN_SPRITE);
  graphic(COMPONENT.DROPDOWN_OPEN, DROPDOWN.x + DROPDOWN.width - 18, DROPDOWN.y + 5, 12, 12, ARROW_UP_SPRITE, hidden);

  // The options line: what to do with a full pack, and (fighting only) the loot and food views.
  tick(COMPONENT.AUTO_BANK_BOX, COMPONENT.AUTO_BANK_OFF, COMPONENT.AUTO_BANK_ON, COMPONENT.AUTO_BANK_LABEL,
    MARGIN, OPTIONS_ROW.y, 102, "Bank by itself");
  tick(COMPONENT.DROP_BOX, COMPONENT.DROP_OFF, COMPONENT.DROP_ON, COMPONENT.DROP_LABEL,
    MARGIN + 108, OPTIONS_ROW.y, 104, "Drop when full");
  // Fighting's own, and only a fight's: bones buried, ashes scattered, and the least a drop must be worth to take.
  const lootX = MARGIN + BUTTON.width + 8;
  // The Food view's own: the share of their hitpoints a fight waits for before it eats.
  text(COMPONENT.EAT_LABEL, lootX, OPTIONS_ROW.y, 84, SHARE.size, { text: "Eat below", textColor: COLOUR_TEXT });
  small(COMPONENT.EAT_PREV, COMPONENT.EAT_PREV_LABEL, lootX + 56, OPTIONS_ROW.y, "<lt>", "Less");
  text(COMPONENT.EAT_TEXT, lootX + 76, OPTIONS_ROW.y, 44, SHARE.size, { textColor: COLOUR_TEXT, xTextAlignment: 1 });
  small(COMPONENT.EAT_NEXT, COMPONENT.EAT_NEXT_LABEL, lootX + 122, OPTIONS_ROW.y, "<gt>", "More");
  // And what the fight trains: the attack style the run sets before it swings (supplies.js trainAs).
  text(COMPONENT.TRAIN_LABEL, lootX + 154, OPTIONS_ROW.y, 44, SHARE.size, { text: "Train", textColor: COLOUR_TEXT });
  small(COMPONENT.TRAIN_PREV, COMPONENT.TRAIN_PREV_LABEL, lootX + 192, OPTIONS_ROW.y, "<lt>", "Previous");
  text(COMPONENT.TRAIN_TEXT, lootX + 212, OPTIONS_ROW.y, 68, SHARE.size, { textColor: COLOUR_TEXT, xTextAlignment: 1 });
  small(COMPONENT.TRAIN_NEXT, COMPONENT.TRAIN_NEXT_LABEL, lootX + 282, OPTIONS_ROW.y, "<gt>", "Next");
  tick(COMPONENT.BURY_BOX, COMPONENT.BURY_OFF, COMPONENT.BURY_ON, COMPONENT.BURY_LABEL,
    lootX, OPTIONS_ROW.y, 78, "Bury bones");
  tick(COMPONENT.SCATTER_BOX, COMPONENT.SCATTER_OFF, COMPONENT.SCATTER_ON, COMPONENT.SCATTER_LABEL,
    lootX + 84, OPTIONS_ROW.y, 92, "Scatter ashes");
  text(COMPONENT.WORTH_LABEL, lootX + 182, OPTIONS_ROW.y, WORTH.labelWidth, SHARE.size, { text: "Take", textColor: COLOUR_TEXT });
  small(COMPONENT.WORTH_PREV, COMPONENT.WORTH_PREV_LABEL, lootX + 182 + WORTH.labelWidth, OPTIONS_ROW.y, "<lt>", "Less");
  text(COMPONENT.WORTH_TEXT, lootX + 202 + WORTH.labelWidth, OPTIONS_ROW.y, 40, SHARE.size, { textColor: COLOUR_TEXT, xTextAlignment: 1 });
  small(COMPONENT.WORTH_NEXT, COMPONENT.WORTH_NEXT_LABEL, lootX + 244 + WORTH.labelWidth, OPTIONS_ROW.y, "<gt>", "More");
  // The two views a fight has of its own, and the way back from them.
  button(COMPONENT.LOOT_BUTTON, MAIN_LEFT - 2 * BUTTON.width - 6, OPTIONS_ROW.y - 2, BUTTON.width, "Loot", "Open");
  button(COMPONENT.FOOD_BUTTON, MAIN_LEFT - BUTTON.width, OPTIONS_ROW.y - 2, BUTTON.width, "Food", "Open");
  // Back leads the loot and food lines, so a fight's own options have the room they need beside it.
  button(COMPONENT.BACK_BUTTON, MARGIN, OPTIONS_ROW.y - 2, BUTTON.width, "Back", "Open", hidden);
  rect(COMPONENT.RESCAN, REFRESH.x, REFRESH.y, REFRESH.size, REFRESH.size, {
    color: BUTTON_COLOUR, mouseOverColor: BUTTON_HOVER_COLOUR, textColor: BUTTON_COLOUR, opacity: 32,
    actions: ["Look again"], flags: allOps(1),
  });
  graphic(COMPONENT.RESCAN_LABEL, REFRESH.x + 2, REFRESH.y + 2, 16, 16, REFRESH_SPRITE);

  // The time bar, and what the run is doing while one goes on.
  text(COMPONENT.TIME_LABEL, MARGIN + BUTTON.width + 22, TIME.y - 3, TIME.labelWidth, 16, { text: "Auto-skill time", textColor: COLOUR_MUTED, ...hidden });
  rect(COMPONENT.TIME_TRACK, TIME.x, TIME.y, TIME.width, TIME.height, { color: TIME_TRACK_COLOUR, opacity: 32, ...hidden });
  for (let index = 0; index < TIME.segments; index++) {
    rect(TIME_SEGMENT + index, TIME.x + index * (TIME.segmentWidth + TIME.gap), TIME.y, TIME.segmentWidth, TIME.height, {
      color: TIME_FILL_COLOUR, opacity: 0, ...hidden,
    });
  }
  text(COMPONENT.TIME_TEXT, TIME.x + TIME.width + 8, TIME.y - 3, MAIN_LEFT - BUTTON.width - TIME.x - TIME.width - 16, 16, { textColor: COLOUR_MUTED, ...hidden });
  const lineX = MARGIN + BUTTON.width + 22;
  text(COMPONENT.STATUS, lineX, MAIN_ROW.y + 2, MAIN_LEFT - lineX - 4, 16, { textColor: COLOUR_HEADER, ...hidden });
  text(COMPONENT.NOTE, lineX, MAIN_ROW.y + 2, MAIN_LEFT - lineX - 4, 16, { textColor: COLOUR_MUTED, ...hidden });

  // Start, and Stop in its place while a run goes on.
  const box = {
    rawX: MODAL.width - MARGIN - MAIN_BUTTON.width, rawY: MODAL.height - MARGIN - MAIN_BUTTON.height - 4,
    rawWidth: MAIN_BUTTON.width, rawHeight: MAIN_BUTTON.height, width: MAIN_BUTTON.width, height: MAIN_BUTTON.height,
  };
  for (const [component, label] of [[COMPONENT.START, "Start"], [COMPONENT.STOP, "Stop"]]) {
    add(component, root, { type: TYPE_GRAPHIC, ...box, spriteId: MAIN_BUTTON_SPRITE, actions: [label], flags: FLAG_OP1, ...hidden });
    add(BUTTON_LABEL(component), root, {
      type: TYPE_TEXT, ...box, text: label, fontId: FONT_BOLD, textColor: COLOUR_MAIN_LABEL, textShadowed: true,
      xTextAlignment: 1, yTextAlignment: 1, ...hidden,
    });
  }

  // The dropdown's list, added last so it is drawn over everything. Each of its rows is backed by a solid strip
  // the width of the window (OPTION_BACK, under the rows): the list's own left edge
  // otherwise fell down the middle of the skill column and cut its names in half ("Fl", "M"), which reads as a
  // window drawn wrong rather than as a menu. A strip a row, so the panel is only ever as tall as the list is.
  for (let index = 0; index < DROPDOWN.options; index++) {
    const y = DROPDOWN.listY + index * DROPDOWN.rowPitch;
    rect(OPTION_BACK + index, MARGIN, y, MODAL.width - MARGIN * 2, DROPDOWN.rowPitch,
      { color: DROPDOWN_ROW_COLOUR, opacity: 0, ...hidden });
    rect(OPTION_ROW + index, DROPDOWN.x, y, DROPDOWN.width, DROPDOWN.rowPitch, {
      color: DROPDOWN_ROW_COLOUR, mouseOverColor: DROPDOWN_HOVER_COLOUR, opacity: 16, ...ops(["Pick"]), ...hidden,
    });
    text(OPTION_LABEL + index, DROPDOWN.x + 8, y, DROPDOWN.width - 16, DROPDOWN.rowPitch, { textColor: COLOUR_TEXT, ...hidden });
  }
  return { groupId: GROUP_ID, widgets: group.widgets };
}

/**
 * The window's state and drawing.
 *
 * `scan(player)` answers what is around: `rows` (what can be gathered or fought, each with the skill it trains),
 * `makes` (what the bank makes, each a group of options with its skill), `banks`, `recent` and `wilderness`.
 * `start`/`stop`/`status` are the run (driver.js), `bank` the auto-skill time, `loot` the drop picks, `supplies` the
 * food and potions, and `goBack` walks to a recent run and starts it there.
 */
function createWindow({ scan, start, stop, status, bank, loot = null, supplies = null, goBack = null, taskBankPreview = null, taskLoot = null }) {
  const views = new WeakMap();
  const isOpen = (player) => player.getInterfaceId?.() === GROUP_ID;
  const message = (player, text) => player.getPacketSender().sendMessage(text);
  const view = (player) => {
    let state = views.get(player);
    if (!state) {
      views.set(player, (state = {
        skill: null, mode: "jobs", rows: [], makes: [], banks: [], recentRows: [], supplyRows: [],
        picks: new Map(), choice: new Map(), whenFull: null, taskBank: null, taskBankRequest: null, dropdown: false, note: "",
        killClosest: supplies?.killClosest?.(player) === true,
        page: { jobs: 0, loot: 0, food: 0, recent: 0 }, skillPage: 0,
        lootMonster: null, lootRows: [], taskMonsters: [], lootFor: undefined, lootUnknown: false, wilderness: false,
      }));
    }
    return state;
  };

  // ---- what there is to do, by skill ----

  /** A gather row's skill as the column names it: everything a fight trains is Combat. */
  const skillOf = (row) => (row.key?.startsWith("fight:") || row.skill === "Combat" ? "Combat" : row.skill ?? "Other");
  /** Every job of one skill: what is around to do, then what the bank makes for it. */
  const jobsOf = (state, skill) => (skill === RECENT ? state.recentRows
    : [...state.rows.filter((row) => skillOf(row) === skill), ...state.makes.filter((row) => row.skill === skill)]);
  /** The skills with something to offer here, in the column's own order, with the player's recent runs last. */
  function skillsOf(state) {
    const counts = new Map();
    const note = (skill, ready) => {
      const was = counts.get(skill) ?? { all: 0, ready: 0 };
      counts.set(skill, { all: was.all + 1, ready: was.ready + (ready ? 1 : 0) });
    };
    for (const row of state.rows) note(skillOf(row), row.available !== false);
    for (const row of state.makes) note(row.skill, Boolean(row.options?.some((option) => option.available)));
    if (goBack && state.recentRows.length > 0) {
      counts.set(RECENT, { all: state.recentRows.length, ready: state.recentRows.filter((row) => row.available).length });
    }
    return [...counts.keys()].sort((a, b) => {
      const order = SKILL_ORDER.indexOf(a) - SKILL_ORDER.indexOf(b);
      return SKILL_ORDER.includes(a) && SKILL_ORDER.includes(b) ? order : a.localeCompare(b);
    }).map((skill) => ({ skill, ...counts.get(skill) }));
  }
  /** A skill with nothing that can be done right now (no axe, too low a level) is greyed, not hidden. */
  const anyReady = (state, skill) => jobsOf(state, skill).some((row) => shownRow(state, row).available !== false);
  const isMake = (row) => row?.family === "make";
  // What a thing the bank makes offers now: the player's choice of it, else the one make.js offers first.
  const optionOf = (state, row) => row.options.find((option) => option.key === state.choice.get(row.key))
    ?? row.options[row.best] ?? row.options[0];
  /**
   * What a row says on its right. The column's header already names the skill, so the skill's own name is dropped
   * out of it: "43 here, Woodcutting 1" is "43 here, lvl 1" here, which fits the column on one line.
   */
  const shortDetail = (state, detail) => String(detail ?? "")
    .replace(new RegExp(`\\b${String(state.skill ?? "")} (\\d+)`), "lvl $1")
    .replace(/\blevel (\d+)/, "lvl $1");
  /** A row as the list shows it: what it is, where or what it needs, and whether it can be done now. */
  const shownRow = (state, row) => {
    if (!isMake(row)) return { label: row.label, detail: row.detail, available: row.available, reason: row.reason };
    const option = optionOf(state, row);
    return {
      label: option.label, detail: option.count > 0 ? `${amount(option.count)} in the bank` : option.detail,
      available: option.available, reason: option.reason, choices: row.options.length,
    };
  };
  const listOf = (state) => (state.mode === "loot" ? state.lootRows : state.mode === "food" ? state.supplyRows
    : state.mode === "recent" ? state.recentRows : jobsOf(state, state.skill));
  const pages = (state) => Math.max(1, Math.ceil(listOf(state).length / ROWS));
  const pageOf = (state) => state.page[state.mode] ?? 0;
  const setPage = (state, value) => { state.page[state.mode] = value; };
  const checkedRows = (state) => [...state.picks.keys()]
    .map((key) => allRows(state).find((row) => row.key === key)).filter(Boolean);
  const allRows = (state) => [...state.rows, ...state.makes, ...state.recentRows];
  const picked = (state) => checkedRows(state);
  const selectedAssignment = (state) => state.skill === "Slayer" && state.picks.has("slayer:task");
  const fighting = (state) => state.skill === "Combat" || selectedAssignment(state);
  // Nothing is ever ticked for the player. The old window ticked a skill's first job to make Start always mean
  // something, which quietly chose normal trees every time (Luka 11-14: "it always auto-selects normal trees in
  // woodcutting for some reason ... make sure this doesn't carry on"). The window asks; it never decides.
  const shareOf = (state, row) => {
    const rows = picked(state).filter((each) => !isMake(each));
    const total = rows.reduce((sum, each) => sum + (state.picks.get(each.key) ?? 0), 0);
    return total > 0 ? Math.round(((state.picks.get(row.key) ?? 0) * 100) / total) : 0;
  };

  // ---- the monsters a fight's Loot view works from ----
  /**
   * The monsters the player TICKED, not everything standing about. The view is for saying what to keep off what
   * you are going to kill, so a mine full of scorpions you never ticked has no business in it (Luka 11-14:
   * "base the loot selection on what enemies u selected on the combat tab, doesn't make sense to show all close
   * enemies there"). With none ticked there is nothing to set loot for, and the Loot button stands down.
   */
  const monsters = (state) => selectedAssignment(state) ? state.taskMonsters : state.rows
    .filter((row) => row.key.startsWith("fight:") && row.npcIds?.length > 0 && state.picks.has(row.key));
  const monsterOf = (state) => monsters(state).find((row) => row.key === state.lootMonster) ?? null;
  function lootRows(player, state) {
    // Ticking jobs can change the selection without a rescan or a monster-arrow click.
    const selected = monsters(state);
    const monster = selected.find((row) => row.key === state.lootMonster) ?? selected[0] ?? null;
    state.lootMonster = monster?.key ?? null;
    if (!loot || state.lootFor === state.lootMonster) return;
    const rows = monster ? loot.rowsFor(player, monster) : [];
    state.lootRows = rows ?? [];
    state.lootUnknown = Boolean(monster) && !rows;
    state.lootFor = state.lootMonster;
    state.page.loot = 0;
  }

  // ---- the bank the run uses ----

  const isTaskRow = (row) => row.key === "slayer:task"
    || (row.key?.startsWith("fight:") && (row.task === true || row.onTask === true));
  const taskRows = (state) => picked(state).filter(isTaskRow);
  // Automatic banking belongs to this selection; it never overwrites the ordinary saved bank.
  function refreshTaskBank(player, state) {
    state.taskBank = null;
    state.taskBankRequest = null;
    if (state.whenFull !== TASK_BANK) return;
    const rows = taskRows(state);
    if (!rows.length) {
      state.whenFull = bankKept(player, state);
      return;
    }
    if (!taskBankPreview) return;
    const request = state.taskBankRequest = {};
    const expired = () => state.taskBankRequest !== request;
    Promise.resolve(taskBankPreview(player, rows, expired)).then((bank) => {
      if (expired()) return;
      state.taskBank = bank;
      render(player);
    }, (error) => {
      if (!expired()) console.warn("[tsps-autoskill] could not preview a Slayer bank", error);
    });
  }
  const taskBankLabel = (state) => state.taskBank?.name
    ? `${state.taskBank.name} (closest to Slayer camp)` : TASK_BANK_LABEL;

  // The bank the player picked, kept with them (supplies.js) so a relog doesn't lose it.
  const bankPicked = (player, state) => (supplies?.bankChoice ? supplies.bankChoice(player) : state.chosenBank ?? null);
  function pickBank(player, state, choice) {
    state.chosenBank = choice;
    supplies?.setBankChoice?.(player, choice === "stop" ? "stop" : { ...choice, from: tileOf(player.getLocation()) });
    return choice === "stop" ? "stop" : choice.key;
  }
  /** "44 tiles north-east", from where the player stands. */
  function farOff(player, at) {
    const here = tileOf(player.getLocation());
    const tiles = chebyshev(above(at), above(here));
    if (tiles === 0) return "here";
    const way = direction(above(here), above(at));
    return `${tiles} ${tiles === 1 ? "tile" : "tiles"}${way && way !== "here" ? ` ${way}` : " away"}`;
  }
  /** An explicit pick survives movement and shorter scan results; without a pick, offer the nearest bank. */
  function bankKept(player, state) {
    const saved = bankPicked(player, state);
    if (saved === "stop") return "stop";
    if (saved) {
      const found = state.banks.find((each) => each.key === saved.key)
        ?? state.banks.find((each) => each.at.z === saved.at.z && chebyshev(each.at, saved.at) <= BANK_SAME_TILES);
      if (found) return pickBank(player, state, { key: found.key, name: found.name, at: found.at });
      return saved.key;
    }
    // Merely suggesting the nearest bank is not a user selection to persist.
    return state.banks[0]?.key ?? "stop";
  }
  /** A bank's key as a tile: `bank:3093,3493,0`. */
  function bankTile(key) {
    const [, x, y, z] = /^bank:(-?\d+),(-?\d+),(-?\d+)$/.exec(String(key ?? "")) ?? [];
    return x === undefined ? null : { x: Number(x), y: Number(y), z: Number(z) };
  }
  // The bank line means the bank wherever you are, fighting included: a fight needs it for food and potions
  // (Luka 11-14: "when you practice combat, you should also be able to pick a bank location"). The monster whose
  // drops the Loot view is showing has its own arrows in that view's header instead.
  const choices = (state) => {
    const automatic = taskRows(state).length ? [{ key: TASK_BANK, label: taskBankLabel(state) }] : [];
    return [...automatic, ...state.banks.slice(0, DROPDOWN.options - automatic.length - 1),
      { key: "stop", label: "No bank (stop when full)" }];
  };

  // ---- looking around ----

  function look(player) {
    const state = view(player);
    const found = scan(player);
    state.rows = found.rows;
    state.makes = found.makes ?? [];
    state.recentRows = found.recent ?? [];
    state.wilderness = Boolean(found.wilderness);
    state.banks = found.banks.slice(0, DROPDOWN.options - 1);
    if (state.whenFull !== TASK_BANK) state.whenFull = bankKept(player, state);
    state.supplyRows = supplies ? supplies.rows(player) : [];
    if (supplies?.killClosest) state.killClosest = supplies.killClosest(player);
    // A pick of something that isn't here any more goes.
    for (const key of [...state.picks.keys()]) {
      const row = allRows(state).find((each) => each.key === key);
      if (!row || shownRow(state, row).available === false) state.picks.delete(key);
    }
    for (const [key, recipeKey] of state.choice) {
      const row = state.makes.find((each) => each.key === key);
      if (!row?.options.some((option) => option.key === recipeKey)) {
        state.choice.delete(key);
        state.picks.delete(key);
      }
    }
    // The skill showing: the one they were on while it still has something, else the first with something to do.
    // The skill they were on, while there is something of it to do here; else the first skill that can be done now
    // (Combat by the cows, Woodcutting by the trees), so the window opens on something useful wherever they are.
    const skills = skillsOf(state);
    const keep = skills.some((each) => each.skill === state.skill) && (state.skill === RECENT || anyReady(state, state.skill));
    if (!keep) {
      const best = skills.find((each) => each.skill !== RECENT && each.ready > 0)
        ?? skills.find((each) => each.skill !== RECENT) ?? skills[0];
      if (best?.skill !== state.skill) state.picks.clear();
      state.skill = best?.skill ?? null;
    }
    refreshTaskBank(player, state);
    const near = monsters(state);
    if (!near.some((row) => row.key === state.lootMonster)) state.lootMonster = near[0]?.key ?? null;
    // Unticking the last monster leaves nothing to show loot for: back to the jobs rather than an empty view.
    if (state.mode === "loot" && near.length === 0) state.mode = "jobs";
    state.lootFor = undefined;
    if (state.mode === "loot") lootRows(player, state);
    if (state.mode !== "jobs" && !fighting(state) && state.mode !== "recent") state.mode = "jobs";
    const skillPages = Math.max(1, Math.ceil(skills.length / SKILLS.rows));
    state.skillPage = Math.min(state.skillPage, skillPages - 1);
    for (const mode of ["jobs", "loot", "food", "recent"]) state.page[mode] = Math.min(state.page[mode] ?? 0, pages({ ...state, mode }) - 1);
  }

  function open(player) {
    const state = view(player);
    state.dropdown = false;
    state.note = "";
    state.mode = state.mode === "loot" || state.mode === "food" ? "jobs" : state.mode;
    if (!status(player)) look(player);
    player.setInterfaceId(GROUP_ID);
    player.getPacketSender().sendSubInterface(MAIN_MODAL, GROUP_ID, 0, { postScripts: [{ scriptId: FRAME_SCRIPT, args: [uid(COMPONENT.FRAME), "Auto-skill"] }] });
    render(player);
  }

  /** The orb's click: the window up, or down again when it's already up. */
  function toggle(player) {
    if (isOpen(player)) player.getPacketSender().sendInterfaceRemoval();
    else open(player);
  }

  function render(player) {
    if (!isOpen(player)) return;
    const state = view(player);
    const sender = player.getPacketSender();
    const show = (component, visible) => sender.sendInterfaceDisplayState(uid(component), !visible);
    const set = (component, value) => sender.sendString(String(value ?? ""), uid(component));
    const running = status(player);
    const fight = fighting(state);
    const onJobs = state.mode === "jobs" || state.mode === "recent";

    // ---- the skill column ----
    const skills = skillsOf(state);
    const skillPages = Math.max(1, Math.ceil(skills.length / SKILLS.rows));
    state.skillPage = Math.min(state.skillPage, skillPages - 1);
    for (const component of [COMPONENT.SKILL_PREV, COMPONENT.SKILL_PREV_LABEL, COMPONENT.SKILL_NEXT, COMPONENT.SKILL_NEXT_LABEL]) show(component, skillPages > 1);
    const shownSkills = skills.slice(state.skillPage * SKILLS.rows, state.skillPage * SKILLS.rows + SKILLS.rows);
    // The "you are here" box goes to the row the player is on, and nowhere when the page doesn't hold it.
    const hereRow = shownSkills.findIndex((entry) => entry && entry.skill === state.skill);
    show(COMPONENT.SKILL_HERE, hereRow >= 0);
    if (hereRow >= 0) sender.sendInterfacePosition(uid(COMPONENT.SKILL_HERE), SKILLS.x, ROWS_Y + hereRow * SKILLS.pitch);
    for (let index = 0; index < SKILLS.rows; index++) {
      const entry = shownSkills[index];
      // Every skill shown is clickable; the one the player is on is marked by the box above, not by this row.
      show(SKILL_ROW + index, Boolean(entry));
      show(SKILL_NAME + index, Boolean(entry));
      show(SKILL_COUNT + index, Boolean(entry));
      const slot = entry ? SKILL_NAMES.indexOf(entry.skill) : -1;
      for (let each = 0; each < ICON_SLOTS; each++) show(skillIcon(index, each), each === slot);
      if (!entry) {
        set(SKILL_NAME + index, "");
        set(SKILL_COUNT + index, "");
        continue;
      }
      const name = entry.skill === RECENT ? "Recent runs" : entry.skill;
      const off = entry.ready === 0;
      set(SKILL_NAME + index, off ? `<col=${COLOUR_OFF.toString(16)}>${name}</col>` : name);
      set(SKILL_COUNT + index, off ? `<col=${COLOUR_OFF.toString(16)}>${entry.all}</col>` : String(entry.all));
    }

    // ---- the jobs column ----
    const rows = listOf(state);
    const page = Math.min(pageOf(state), pages(state) - 1);
    setPage(state, page);
    const shown = rows.slice(page * ROWS, page * ROWS + ROWS);
    const heads = {
      jobs: state.skill === RECENT ? "Where you were" : state.skill ? `${state.skill} here` : "Nothing here",
      recent: "Where you were",
      loot: monsterOf(state) ? `What ${monsterOf(state).label.toLowerCase()} drop` : "Loot",
      food: "Food and potions from your bank",
    };
    // On the Loot view the header is pushed right to make room for the arrows that change which monster it shows.
    const inset = state.mode === "loot" && monsters(state).length > 1;
    for (const component of [COMPONENT.MONSTER_PREV, COMPONENT.MONSTER_PREV_LABEL, COMPONENT.MONSTER_NEXT, COMPONENT.MONSTER_NEXT_LABEL]) show(component, inset);
    const combatOptions = state.skill === "Combat" && state.mode === "jobs";
    show(COMPONENT.JOB_HEAD, !inset && !combatOptions);
    show(COMPONENT.JOB_HEAD_INSET, inset);
    show(COMPONENT.COMBAT_HEAD, combatOptions);
    for (const component of [COMPONENT.CLOSEST_BOX, COMPONENT.CLOSEST_LABEL]) show(component, combatOptions);
    show(COMPONENT.CLOSEST_ON, combatOptions && state.killClosest);
    show(COMPONENT.CLOSEST_OFF, combatOptions && !state.killClosest);
    set(combatOptions ? COMPONENT.COMBAT_HEAD : inset ? COMPONENT.JOB_HEAD_INSET : COMPONENT.JOB_HEAD, heads[state.mode] ?? "");
    const total = pages(state);
    for (const component of [COMPONENT.PAGE_PREV, COMPONENT.PAGE_PREV_LABEL, COMPONENT.PAGE_NEXT, COMPONENT.PAGE_NEXT_LABEL, COMPONENT.PAGE_TEXT]) show(component, total > 1);
    if (total > 1) set(COMPONENT.PAGE_TEXT, `${page + 1} of ${total}`);

    const empty = state.wilderness ? WILDERNESS
      : skills.length === 0 ? EMPTY.skills
        : state.mode === "loot" && state.lootUnknown ? EMPTY.loot
          : rows.length === 0 ? (EMPTY[state.mode] ?? EMPTY.jobs) : null;
    show(COMPONENT.EMPTY, Boolean(empty));
    if (empty) set(COMPONENT.EMPTY, empty);

    const several = picked(state).filter((row) => !isMake(row)).length > 1;
    for (let index = 0; index < JOBS.rows; index++) {
      const row = shown[index];
      // What a tick means depends on the view: a job is ticked in this window's own picks, a drop in the monster's
      // loot rules (loot.js), a supply in the supplies picked (supplies.js).
      const on = Boolean(row) && (state.mode === "loot" ? Boolean(monsterOf(state) && loot?.picked(player, monsterOf(state), row))
        : state.mode === "food" ? Boolean(row.picked)
          : state.picks.has(row.key));
      const look = row ? shownRow(state, row) : null;
      const makeRow = isMake(row);
      const foodRow = state.mode === "food";
      show(JOB_ROW + index, Boolean(row));
      show(JOB_LABEL + index, Boolean(row));
      show(JOB_DETAIL + index, Boolean(row));
      show(JOB_OFF + index, Boolean(row) && !on);
      show(JOB_ON + index, on);
      // The share steppers on a job, how many to take on a supply, what to make it into on a make row.
      const steppers = Boolean(row) && (makeRow ? look.choices > 1 : foodRow ? on : on && several && state.mode === "jobs" && !(fight && state.killClosest));
      for (const base of [JOB_MINUS, JOB_MINUS_LABEL, JOB_SHARE, JOB_PLUS, JOB_PLUS_LABEL]) show(base + index, steppers);
      if (!row) {
        set(JOB_LABEL + index, "");
        set(JOB_DETAIL + index, "");
        set(JOB_SHARE + index, "");
        continue;
      }
      set(JOB_MINUS_LABEL + index, makeRow ? "<lt>" : "-");
      set(JOB_PLUS_LABEL + index, makeRow ? "<gt>" : "+");
      const off = look.available === false;
      set(JOB_LABEL + index, off ? `<col=${COLOUR_OFF.toString(16)}>${look.label}</col>` : look.label);
      const right = off ? look.reason ?? look.detail ?? "" : shortDetail(state, look.detail);
      set(JOB_DETAIL + index, off ? `<col=${COLOUR_OFF.toString(16)}>${right}</col>` : right);
      set(JOB_SHARE + index, !steppers || makeRow ? ""
        : foodRow ? String(supplies?.picks(player)?.get(row.id) ?? "") : `${shareOf(state, row)}%`);
    }

    // ---- the foot: the bank, the options, the time and the buttons ----
    for (const component of [COMPONENT.BANK_LABEL, COMPONENT.DROPDOWN_BOX, COMPONENT.DROPDOWN_LABEL]) show(component, true);
    show(COMPONENT.DROPDOWN_SHUT, !state.dropdown);
    show(COMPONENT.DROPDOWN_OPEN, state.dropdown);
    const savedBank = bankPicked(player, state);
    const chosen = state.whenFull === "stop" ? null : state.banks.find((each) => each.key === state.whenFull)
      ?? (savedBank?.key === state.whenFull ? savedBank : null);
    const at = chosen ? null : bankTile(state.whenFull);
    set(COMPONENT.DROPDOWN_LABEL, state.whenFull === TASK_BANK ? taskBankLabel(state)
      : chosen ? (chosen.via ? chosen.label : `${chosen.name} (${farOff(player, chosen.at)})`)
      : at ? `Bank (${farOff(player, at)})` : "No bank (stop when full)");
    const options = choices(state);
    // Filled from the bottom row up, so the list always sits against the dropdown however few banks there are.
    const first = DROPDOWN.options - Math.min(options.length, DROPDOWN.options);
    for (let index = 0; index < DROPDOWN.options; index++) {
      const option = state.dropdown ? options[index - first] : null;
      show(OPTION_BACK + index, Boolean(option));
      show(OPTION_ROW + index, Boolean(option));
      show(OPTION_LABEL + index, Boolean(option));
      if (!option) continue;
      // scan()'s own label already ends in where the bank is, so the list names it and this measures it again:
      // "Varrock bank (30 tiles south-east)", not that with its own distance after it twice.
      set(OPTION_LABEL + index, option.at && !option.via ? `${option.name ?? option.label} (${farOff(player, option.at)})` : option.label);
    }

    // What a full pack does: everything that fills one. A fight also has bones, ashes and what a drop must be worth.
    const packOptions = onJobs;
    for (const component of [COMPONENT.AUTO_BANK_BOX, COMPONENT.AUTO_BANK_LABEL, COMPONENT.DROP_BOX, COMPONENT.DROP_LABEL]) show(component, packOptions);
    const autoBank = supplies ? supplies.autoBank(player) : false;
    const dropping = supplies ? supplies.dropWhenFull(player) : false;
    show(COMPONENT.AUTO_BANK_ON, packOptions && autoBank);
    show(COMPONENT.AUTO_BANK_OFF, packOptions && !autoBank);
    show(COMPONENT.DROP_ON, packOptions && dropping);
    show(COMPONENT.DROP_OFF, packOptions && !dropping);
    // Bones and ashes are a fighting idea: they show on a fight's own Loot view and nowhere else.
    const lootOptions = state.mode === "loot" && fight;
    for (const component of [COMPONENT.BURY_BOX, COMPONENT.BURY_LABEL, COMPONENT.SCATTER_BOX, COMPONENT.SCATTER_LABEL,
      COMPONENT.WORTH_LABEL, COMPONENT.WORTH_PREV, COMPONENT.WORTH_PREV_LABEL, COMPONENT.WORTH_TEXT,
      COMPONENT.WORTH_NEXT, COMPONENT.WORTH_NEXT_LABEL]) show(component, lootOptions);
    const foodOptions = state.mode === "food" && Boolean(supplies?.eatAt);
    for (const component of [COMPONENT.EAT_LABEL, COMPONENT.EAT_PREV, COMPONENT.EAT_PREV_LABEL, COMPONENT.EAT_TEXT,
      COMPONENT.EAT_NEXT, COMPONENT.EAT_NEXT_LABEL]) show(component, foodOptions);
    if (foodOptions) set(COMPONENT.EAT_TEXT, `${supplies.eatAt(player)}%`);
    const trainOptions = state.mode === "food" && Boolean(supplies?.trainAs);
    for (const component of [COMPONENT.TRAIN_LABEL, COMPONENT.TRAIN_PREV, COMPONENT.TRAIN_PREV_LABEL,
      COMPONENT.TRAIN_TEXT, COMPONENT.TRAIN_NEXT, COMPONENT.TRAIN_NEXT_LABEL]) show(component, trainOptions);
    if (trainOptions) set(COMPONENT.TRAIN_TEXT, supplies.trainName(player));
    show(COMPONENT.BURY_ON, lootOptions && Boolean(loot?.buries(player)));
    show(COMPONENT.BURY_OFF, lootOptions && !loot?.buries(player));
    show(COMPONENT.SCATTER_ON, lootOptions && Boolean(loot?.scatters(player)));
    show(COMPONENT.SCATTER_OFF, lootOptions && !loot?.scatters(player));
    if (lootOptions) {
      const least = supplies?.lootWorth?.(player) ?? 0;
      set(COMPONENT.WORTH_TEXT, least > 0 ? `${supplies.worthText(player)}+` : "Off");
    }

    // Loot and Food belong to a fight; Back comes out of them.
    for (const component of [COMPONENT.LOOT_BUTTON, COMPONENT.LOOT_BUTTON_LABEL])
      show(component, fight && onJobs && (selectedAssignment(state) || monsters(state).length > 0));
    for (const component of [COMPONENT.FOOD_BUTTON, COMPONENT.FOOD_BUTTON_LABEL]) show(component, fight && onJobs && Boolean(supplies));
    for (const component of [COMPONENT.BACK_BUTTON, COMPONENT.BACK_BUTTON_LABEL]) show(component, !onJobs);
    for (const component of [COMPONENT.RESCAN, COMPONENT.RESCAN_LABEL]) show(component, !running);

    // The auto-skill time left, while a world has it on.
    // The last line says one thing: what went wrong if anything did, else what the run is doing, else the time left.
    const time = bank ? bank(player) : null;
    const showTime = Boolean(time) && !running && !state.note;
    for (const component of [COMPONENT.TIME_LABEL, COMPONENT.TIME_TEXT, COMPONENT.TIME_TRACK]) show(component, showTime);
    const lit = time && time.max > 0 ? Math.round((time.seconds / time.max) * TIME.segments) : 0;
    for (let index = 0; index < TIME.segments; index++) {
      show(TIME_SEGMENT + index, showTime && index < Math.max(lit, time && time.seconds > 0 ? 1 : 0));
    }
    if (showTime) set(COMPONENT.TIME_TEXT, `${time.text} left`);
    show(COMPONENT.STATUS, Boolean(running) && !state.note);
    if (running) set(COMPONENT.STATUS, running);
    show(COMPONENT.NOTE, Boolean(state.note) || (!running && !time));
    set(COMPONENT.NOTE, state.note || (running ? "" : HINT[state.mode] ?? ""));
    for (const component of [COMPONENT.START, BUTTON_LABEL(COMPONENT.START)]) show(component, !running && state.mode !== "loot" && state.mode !== "food");
    for (const component of [COMPONENT.STOP, BUTTON_LABEL(COMPONENT.STOP)]) show(component, Boolean(running));
  }

  /** The plan the ticked rows make, handed to driver.js. */
  function begin(player, state) {
    const rows = picked(state);
    if (rows.length === 0) return "Tick something first.";
    const makes = rows.filter(isMake);
    const recent = rows.find((row) => row.recent);
    if (recent) {
      if (!goBack) return "Walking back needs the route planner, and this server has none.";
      const entry = recent.recent;
      return goBack(player, entry, {
        // The dropdown's bank, not the one the run used before: the player may have changed it since.
        family: "gather", picks: entry.picks, whenFull: state.whenFull ?? entry.whenFull, recent: true,
        killClosest: entry.killClosest === true,
        autoBank: Boolean(supplies?.autoBank(player)), drop: Boolean(supplies?.dropWhenFull(player)),
      });
    }
    if (makes.length > 0) {
      const bankKey = state.whenFull === "stop" ? null : state.whenFull;
      if (!bankKey) return "Making works from a bank: pick one first.";
      const picks = makes.map((row) => optionOf(state, row)).filter((option) => option.available)
        .map((option) => ({ key: option.key, label: option.label, weight: 1 }));
      if (picks.length === 0) return "Your bank can't make that now.";
      return start(player, { family: "make", picks, whenFull: bankKey });
    }
    return start(player, {
      family: "gather",
      picks: rows.map((row) => ({ key: row.key, label: row.label, weight: state.picks.get(row.key) ?? 1 })),
      whenFull: state.whenFull,
      killClosest: fighting(state) && state.killClosest,
      autoBank: Boolean(supplies?.autoBank(player)),
      drop: Boolean(supplies?.dropWhenFull(player)),
    });
  }

  function onClick({ player, buttonId }) {
    if (!isOpen(player)) return false;
    const state = view(player);
    const component = buttonId & 0xffff;
    state.note = "";
    const rows = listOf(state);
    const page = pageOf(state);

    // A skill picked: the first step, and everything else follows it.
    if (component >= SKILL_ROW && component < SKILL_ROW + SKILLS.rows) {
      const skills = skillsOf(state);
      const entry = skills[state.skillPage * SKILLS.rows + (component - SKILL_ROW)];
      if (entry && entry.skill !== state.skill) {
        state.skill = entry.skill;
        state.mode = entry.skill === RECENT ? "recent" : "jobs";
        state.picks.clear();
        refreshTaskBank(player, state);
        state.page.jobs = 0;
      }
      render(player);
      return true;
    }
    // A job ticked. Ticking across the divide (a thing the bank makes against a thing out here) clears the other
    // side, since a run is one or the other.
    if (component >= JOB_ROW && component < JOB_ROW + JOBS.rows) {
      const row = rows[page * ROWS + (component - JOB_ROW)];
      if (row) {
        if (state.mode === "loot") {
          const monster = monsterOf(state);
          if (monster) loot?.toggle(player, monster, row);
        } else if (state.mode === "food") {
          supplies?.toggle(player, row.id);
          state.supplyRows = supplies ? supplies.rows(player) : [];
        } else if (shownRow(state, row).available === false) {
          state.note = shownRow(state, row).reason ?? "You can't do that here.";
        } else if (state.picks.has(row.key)) {
          state.picks.delete(row.key);
          refreshTaskBank(player, state);
        } else {
          // A run is either things out here or things the bank makes, never both.
          const mixed = picked(state).some((each) => isMake(each) !== isMake(row) || Boolean(each.recent) !== Boolean(row.recent));
          if (mixed) state.picks.clear();
          const firstTask = isTaskRow(row) && !taskRows(state).length;
          state.picks.set(row.key, 1);
          if (firstTask) state.whenFull = TASK_BANK;
          refreshTaskBank(player, state);
        }
      }
      render(player);
      return true;
    }
    // A share, or the choice of what a thing is made into.
    if ((component >= JOB_MINUS && component < JOB_MINUS + JOBS.rows) || (component >= JOB_PLUS && component < JOB_PLUS + JOBS.rows)) {
      const up = component >= JOB_PLUS;
      const row = rows[page * ROWS + (component - (up ? JOB_PLUS : JOB_MINUS))];
      if (row && isMake(row)) {
        const at = row.options.indexOf(optionOf(state, row));
        const next = (at + (up ? 1 : row.options.length - 1)) % row.options.length;
        state.choice.set(row.key, row.options[next].key);
      } else if (row && state.mode === "food") {
        // How many of this food or potion a trip takes.
        supplies?.bump(player, row.id, up ? 1 : -1);
        state.supplyRows = supplies ? supplies.rows(player) : [];
      } else if (row && state.picks.has(row.key) && !(fighting(state) && state.killClosest)) {
        const weight = state.picks.get(row.key) ?? 1;
        state.picks.set(row.key, Math.max(1, Math.min(MAX_WEIGHT, weight + (up ? 1 : -1))));
      }
      render(player);
      return true;
    }
    // The dropdown.
    if (component === COMPONENT.DROPDOWN_BOX) {
      state.dropdown = !state.dropdown;
      render(player);
      return true;
    }
    if (component >= OPTION_ROW && component < OPTION_ROW + DROPDOWN.options) {
      // The rows are filled from the bottom up, so the row clicked counts from there too.
      const listed = choices(state);
      const first = DROPDOWN.options - Math.min(listed.length, DROPDOWN.options);
      const option = listed[component - OPTION_ROW - first];
      if (option) {
        state.whenFull = option.key === TASK_BANK ? TASK_BANK
          : option.key === "stop" ? pickBank(player, state, "stop")
          : pickBank(player, state, { key: option.key, name: option.name, at: option.at });
        refreshTaskBank(player, state);
      }
      state.dropdown = false;
      render(player);
      return true;
    }
    if (component === COMPONENT.MONSTER_PREV || component === COMPONENT.MONSTER_NEXT) {
      const near = monsters(state);
      const at = Math.max(0, near.findIndex((row) => row.key === state.lootMonster));
      state.lootMonster = near[(at + (component === COMPONENT.MONSTER_NEXT ? 1 : near.length - 1)) % near.length]?.key ?? null;
      lootRows(player, state);
      render(player);
      return true;
    }
    if (component === COMPONENT.SKILL_PREV || component === COMPONENT.SKILL_NEXT) {
      const total = Math.max(1, Math.ceil(skillsOf(state).length / SKILLS.rows));
      state.skillPage = (state.skillPage + (component === COMPONENT.SKILL_NEXT ? 1 : total - 1)) % total;
      render(player);
      return true;
    }
    if (component === COMPONENT.PAGE_PREV || component === COMPONENT.PAGE_NEXT) {
      const total = pages(state);
      setPage(state, (page + (component === COMPONENT.PAGE_NEXT ? 1 : total - 1)) % total);
      render(player);
      return true;
    }
    if (component === COMPONENT.CLOSEST_BOX) {
      if (fighting(state) && state.mode === "jobs") {
        state.killClosest = !state.killClosest;
        supplies?.setKillClosest?.(player, state.killClosest);
      }
      render(player);
      return true;
    }
    if (component === COMPONENT.AUTO_BANK_BOX) {
      const on = !supplies?.autoBank(player);
      supplies?.setAutoBank?.(player, on);
      if (on) supplies?.setDropWhenFull?.(player, false);
      render(player);
      return true;
    }
    if (component === COMPONENT.DROP_BOX) {
      const on = !supplies?.dropWhenFull(player);
      supplies?.setDropWhenFull?.(player, on);
      if (on) supplies?.setAutoBank?.(player, false);
      render(player);
      return true;
    }
    if (component === COMPONENT.BURY_BOX) {
      loot?.setBuries?.(player, !loot.buries(player));
      render(player);
      return true;
    }
    if (component === COMPONENT.SCATTER_BOX) {
      loot?.setScatters?.(player, !loot.scatters(player));
      render(player);
      return true;
    }
    if (component === COMPONENT.EAT_PREV || component === COMPONENT.EAT_NEXT) {
      supplies?.stepEatAt?.(player, component === COMPONENT.EAT_NEXT);
      render(player);
      return true;
    }
    if (component === COMPONENT.TRAIN_PREV || component === COMPONENT.TRAIN_NEXT) {
      supplies?.stepTrainAs?.(player, component === COMPONENT.TRAIN_NEXT);
      render(player);
      return true;
    }
    if (component === COMPONENT.WORTH_PREV || component === COMPONENT.WORTH_NEXT) {
      supplies?.stepWorth?.(player, component === COMPONENT.WORTH_NEXT);
      render(player);
      return true;
    }
    if (component === COMPONENT.LOOT_BUTTON) {
      state.mode = "loot";
      state.dropdown = false;
      if (selectedAssignment(state)) {
        state.taskMonsters = taskLoot?.(player) ?? [];
        state.lootFor = undefined;
      }
      lootRows(player, state);
      render(player);
      return true;
    }
    if (component === COMPONENT.FOOD_BUTTON) {
      state.mode = "food";
      state.dropdown = false;
      state.supplyRows = supplies ? supplies.rows(player) : [];
      render(player);
      return true;
    }
    if (component === COMPONENT.BACK_BUTTON) {
      state.mode = state.skill === RECENT ? "recent" : "jobs";
      state.dropdown = false;
      render(player);
      return true;
    }
    if (component === COMPONENT.RESCAN) {
      look(player);
      render(player);
      return true;
    }
    if (component === COMPONENT.START) {
      const refused = begin(player, state);
      if (refused) {
        state.note = refused;
        render(player);
        return true;
      }
      player.getPacketSender().sendInterfaceRemoval();
      return true;
    }
    if (component === COMPONENT.STOP) {
      stop(player, "You stop auto-skilling.", { byPlayer: true });
      look(player);
      render(player);
      return true;
    }
    render(player);
    return true;
  }

  function onClosed(player) {
    const state = view(player);
    state.dropdown = false;
    state.taskBankRequest = null;
  }

  const clickable = [
    COMPONENT.DROPDOWN_BOX, COMPONENT.RESCAN, COMPONENT.START, COMPONENT.STOP, COMPONENT.PAGE_PREV, COMPONENT.PAGE_NEXT,
    COMPONENT.AUTO_BANK_BOX, COMPONENT.DROP_BOX, COMPONENT.BURY_BOX, COMPONENT.SCATTER_BOX, COMPONENT.CLOSEST_BOX,
    COMPONENT.WORTH_PREV, COMPONENT.WORTH_NEXT, COMPONENT.LOOT_BUTTON, COMPONENT.FOOD_BUTTON, COMPONENT.BACK_BUTTON,
    COMPONENT.SKILL_PREV, COMPONENT.SKILL_NEXT, COMPONENT.MONSTER_PREV, COMPONENT.MONSTER_NEXT,
    COMPONENT.EAT_PREV, COMPONENT.EAT_NEXT, COMPONENT.TRAIN_PREV, COMPONENT.TRAIN_NEXT,
    ...Array.from({ length: SKILLS.rows }, (_, index) => SKILL_ROW + index),
    ...Array.from({ length: JOBS.rows }, (_, index) => [JOB_ROW, JOB_MINUS, JOB_PLUS].map((base) => base + index)).flat(),
    ...Array.from({ length: DROPDOWN.options }, (_, index) => OPTION_ROW + index),
  ].map(uid);

  return { open, toggle, render, onClick, onClosed, clickable, isOpen, message };
}

module.exports = { GROUP_ID, COMPONENT, buildWindow, createWindow };
