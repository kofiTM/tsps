"use strict";
// The run panel (Luka 11-13: "make it feel like an actual RuneScape bot. So when you start it, it shows an OSRS
// component box top left of the game, and it shows the activity, like how long it has been doing it, how many. How
// much XP in which skills, and the loot ... and also add a stop button to stop the bot"). A small box over the top
// left of the game view, up while a run goes on and gone the moment it ends:
//
//   Auto-skill             [-] [x]
//   Chopping yew trees
//   at Seers' Village
//   Time                  1:23:45
//   Done             148 (712/hr)
//   [icon] Woodcutting  25.3k (121k/hr)
//   Loot            34 (12.4k gp)
//                      [ Pause ]
//
// Built from the game's own parts, as the plugin's windows are (window.js, banks.js): OSRS's fonts and colours, the
// stats tab's own 25x25 skill icons, and the windows' own button. What it says is the run's own tally (driver.js
// summary): the words it already shows in chat, the counts it already keeps, the XP the skills hand it, and what it
// picked up.
//
// Where it sits: the gameframe's overlay pane (161:8), the slot the game's own minigame overlays use (Barrows, Pest
// Control, the Inferno), addressed through the 161 child for every layout. tsps keeps one sub-interface a target
// (PacketSender.rememberSubInterface), so the panel is mounted with mountSubInterface and closed through its own
// mount: a minigame overlay that takes the slot is never closed by us, and the panel never evicts the orbs, the XP
// counter, the chat or the tabs, which hang off other children.
//
// Pause and Resume, not Stop (Luka 11-13: "instead of stopping it, make it a pause and resume ... when I click
// around on the screen, don't stop the bot, just pause it, but make it so that if I close it using a top right X,
// then it stops the bot completely"). Pause hands the player their character back on the tick they ask for it, with
// everything the run has done kept and its clock and rates standing still; Resume picks it up where it left off,
// walking back there first if they have moved away. A click of their own in the world pauses the same way, so it no
// longer ends a run. The close box at the top right is the only full stop.
//
// [-] rolls it up to its title bar with the button still on it, for a player who wants the corner back; [+] rolls it
// down again. The choice is kept with the player.

const GROUP_ID = 30420;
// toplevel_osrs_stretch:overlay — the game's own minigame-overlay pane, mapped onto whichever layout is up.
const OVERLAY_TARGET = (161 << 16) | 8;
const COLLAPSED_ATTRIBUTE = "autoskill:panel-collapsed";

const WIDTH = 182;
// Clear of the game's own opponent bar (hpbar_hud, 161:2), which names what the player is fighting in the same
// corner: the panel starts under it, so a fight's hitpoints are never covered.
const TOP = 58;
const PAD = 6;
const TITLE_Y = 5;
const TITLE_HEIGHT = 14;
const DOING_Y = 21;
const WHERE_Y = 34;
const ROW_HEIGHT = 13;
const TIME_Y = 49;
const DONE_Y = 62;
const SKILLS_Y = 78;
const SKILL_PITCH = 21;
const SKILL_ROWS = 3;
const BUTTON = { width: 62, height: 22 };
// The title bar's two boxes, at its right: the roll-up, then the close box.
const BOX = 14;
// The box is only as tall as the run needs: a mining run shows one skill, a fight up to three. A component can't be
// resized once it's built, so the box is built at each height and the one that fits is the one shown, with the loot
// line and Stop moved up to meet it.
const LOOT_Y = (rows) => SKILLS_Y + rows * SKILL_PITCH + 3;
const STOP_Y = (rows) => LOOT_Y(rows) + ROW_HEIGHT + 4;
const BOX_HEIGHT = (rows) => STOP_Y(rows) + BUTTON.height + PAD;
const STOP_X = WIDTH - PAD - BUTTON.width;
const HEIGHT = BOX_HEIGHT(SKILL_ROWS);
// Rolled up: the title bar alone, with Stop beside the [+].
const COLLAPSED_HEIGHT = 30;
const CLOSE = { x: WIDTH - PAD - BOX, y: TITLE_Y, size: BOX };
const MINIMISE = { x: CLOSE.x - 2 - BOX, y: TITLE_Y, size: BOX };
const COLLAPSED_ACTION = { x: MINIMISE.x - 4 - BUTTON.width, y: 4 };
// The stats tab's own skill icons (client/rs/skill/skillIcons.ts), by the name tsps's Skill gives.
const SKILL_ICON = {
  Attack: 197, Strength: 198, Defence: 199, Ranged: 200, Prayer: 201, Magic: 202, Hitpoints: 203,
  Agility: 204, Herblore: 205, Thieving: 206, Crafting: 207, Fletching: 208, Mining: 209, Smithing: 210,
  Fishing: 211, Cooking: 212, Firemaking: 213, Woodcutting: 214, Runecrafting: 215, Slayer: 216,
  Farming: 217, Hunter: 220, Construction: 221, Sailing: 228,
};
const SKILL_ICON_SIZE = 25;
const OVERALL_ICON = 222;
// A graphic's sprite can't be changed once the group is built (tsps sends no such packet), so every skill's icon is
// built on every row and the run's own is the one shown.
const SKILL_NAMES = Object.keys(SKILL_ICON);

// The windows' own fonts and colours (window.js), so the panel is of a piece with them.
const FONT_SMALL = 494;
const FONT_BOLD = 496;
const COLOUR_TITLE = 0xff981f;
const COLOUR_HEADER = 0xffd27f;
const COLOUR_TEXT = 0xe8ded0;
const COLOUR_MUTED = 0xc5b79b;
const COLOUR_PANEL = 0x211b16;
const COLOUR_BORDER = 0x5d5447;
const BUTTON_COLOUR = 0x2b241b;
const BUTTON_HOVER_COLOUR = 0x3a3125;
const STOP_COLOUR = 0x4a1f1f;
const STOP_HOVER_COLOUR = 0x6a2a2a;
const RESUME_COLOUR = 0x1f4a1f;
const RESUME_HOVER_COLOUR = 0x2a6a2a;
// Pause has a body of its own, as Resume and the close box do: the windows' button brown is too near the panel's own
// fill to read as a button over the game.
const PAUSE_COLOUR = 0x4a3f1f;
const PAUSE_HOVER_COLOUR = 0x6a5a2a;
// The box itself: dark enough to read over grass and stone, light enough to see the game through.
const PANEL_OPACITY = 60;
const BORDER_OPACITY = 40;

// The client draws a group's components in the order of their numbers, so the box's own border and fill come first
// and everything written on it after; a background numbered above the text would paint over it.
const BORDER_BASE = 1; // the box at each height: 0 to SKILL_ROWS skill rows
const PANEL_BASE = BORDER_BASE + SKILL_ROWS + 1;
const COMPONENT = {
  ROOT: 0, BORDER_SHUT: 9, PANEL_SHUT: 10,
  TITLE: 11, MINIMISE: 12, MINIMISE_LABEL: 13,
  DOING: 14, WHERE: 15,
  TIME_LABEL: 16, TIME: 17, DONE_LABEL: 18, DONE: 19, LOOT_LABEL: 20, LOOT: 21,
  PAUSE: 22, PAUSE_LABEL: 23, RESUME: 24, RESUME_LABEL: 25, CLOSE: 26, CLOSE_LABEL: 27,
};
const SKILL_NAME_BASE = 30;
const SKILL_XP_BASE = 40;
// Row `index`'s icon for the skill at `skill` in SKILL_NAMES; the last of each row is the total-level icon, for a
// skill the stats tab has no icon for.
const SKILL_ICON_BASE = 100;
const SKILL_ICON_SLOTS = SKILL_NAMES.length + 1;
const iconComponent = (row, skill) => SKILL_ICON_BASE + row * SKILL_ICON_SLOTS + skill;
const iconSlotOf = (name) => {
  const at = SKILL_NAMES.indexOf(name);
  return at < 0 ? SKILL_NAMES.length : at;
};

const uid = (component) => (GROUP_ID << 16) | component;
const allOps = (count) => Array.from({ length: count }, (_, index) => 1 << (index + 1)).reduce((sum, bit) => sum | bit, 0);

/** "1:23:45", "23:45", "0:07". */
function clock(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = whole % 60;
  const pad = (value) => String(value).padStart(2, "0");
  return hours ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${minutes}:${pad(rest)}`;
}

/** "148", "25.3k", "121k", "1.2m": the game's own short numbers, with a decimal while one still tells you something. */
function compact(value) {
  const number = Math.round(Number(value) || 0);
  if (Math.abs(number) >= 1_000_000) return `${(number / 1_000_000).toFixed(number % 1_000_000 === 0 ? 0 : 1)}m`;
  if (Math.abs(number) >= 100_000) return `${Math.round(number / 1000)}k`;
  if (Math.abs(number) >= 1000) return `${(number / 1000).toFixed(1)}k`;
  return String(number);
}

// The widest the doing line gets before it is cut: a text component doesn't wrap, and a run of two or three kinds
// ("Pickpocketing men and fighting cows") ran out past the box's edge.
const DOING_CHARS = 30;
// The title bar is narrower: it ends where the roll-up and close boxes start ("Auto-skill: resuming" fits).
const TITLE_CHARS = 21;

/** A line cut to fit the box, at a word where it can be. */
function fit(text, most = DOING_CHARS) {
  const line = String(text ?? "");
  if (line.length <= most) return line;
  const cut = line.slice(0, most - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > most / 2 ? cut.slice(0, space) : cut).replace(/[\s,]+$/, "")}...`;
}

/** "712/hr", or "" before there's enough of a run to reckon one from. */
const rate = (perHour) => (perHour === null || !(perHour > 0) ? "" : ` <col=9f9f9f>(${compact(perHour)}/hr)</col>`);

function buildPanel(widgets) {
  const { createWidgetGroup, TYPE_TEXT, TYPE_GRAPHIC, TYPE_RECTANGLE } = widgets;
  const group = createWidgetGroup(GROUP_ID);
  const { add } = group;
  // The box hangs off the overlay pane's top left corner.
  const root = add(COMPONENT.ROOT, -1, { rawX: 0, rawY: TOP, rawWidth: WIDTH, rawHeight: HEIGHT, width: WIDTH, height: HEIGHT });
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

  // The box: a border and its fill, one pair at full height and one rolled up (a component can't be resized once
  // it's built, so the two heights are two pairs, and only one shows).
  for (let rows = 0; rows <= SKILL_ROWS; rows++) {
    const height = BOX_HEIGHT(rows);
    rect(BORDER_BASE + rows, 0, 0, WIDTH, height, { color: COLOUR_BORDER, opacity: BORDER_OPACITY, ...(rows === SKILL_ROWS ? {} : hidden) });
    rect(PANEL_BASE + rows, 1, 1, WIDTH - 2, height - 2, { color: COLOUR_PANEL, opacity: PANEL_OPACITY, ...(rows === SKILL_ROWS ? {} : hidden) });
  }
  rect(COMPONENT.BORDER_SHUT, 0, 0, WIDTH, COLLAPSED_HEIGHT, { color: COLOUR_BORDER, opacity: BORDER_OPACITY, ...hidden });
  rect(COMPONENT.PANEL_SHUT, 1, 1, WIDTH - 2, COLLAPSED_HEIGHT - 2, { color: COLOUR_PANEL, opacity: PANEL_OPACITY, ...hidden });

  // The title bar: what's running, and the roll-up button.
  text(COMPONENT.TITLE, PAD, TITLE_Y, MINIMISE.x - PAD - 4, TITLE_HEIGHT, { textColor: COLOUR_TITLE, fontId: FONT_BOLD });
  rect(COMPONENT.MINIMISE, MINIMISE.x, MINIMISE.y, MINIMISE.size, MINIMISE.size, {
    color: BUTTON_COLOUR, mouseOverColor: BUTTON_HOVER_COLOUR, textColor: BUTTON_COLOUR, opacity: 32, ...ops(["Hide"]),
  });
  text(COMPONENT.MINIMISE_LABEL, MINIMISE.x, MINIMISE.y, MINIMISE.size, MINIMISE.size, {
    text: "-", textColor: COLOUR_HEADER, xTextAlignment: 1, fontId: FONT_BOLD,
  });

  // What it's doing, and where.
  text(COMPONENT.DOING, PAD, DOING_Y, WIDTH - 2 * PAD, ROW_HEIGHT, { textColor: COLOUR_HEADER });
  text(COMPONENT.WHERE, PAD, WHERE_Y, WIDTH - 2 * PAD, ROW_HEIGHT, { textColor: COLOUR_MUTED });

  // The counters: a label left, its number right.
  const left = (component, y, label) => text(component, PAD, y, 70, ROW_HEIGHT, { text: label, textColor: COLOUR_MUTED });
  const right = (component, y) => text(component, PAD + 70, y, WIDTH - 2 * PAD - 70, ROW_HEIGHT, { xTextAlignment: 2 });
  left(COMPONENT.TIME_LABEL, TIME_Y, "Time");
  right(COMPONENT.TIME, TIME_Y);
  left(COMPONENT.DONE_LABEL, DONE_Y, "Done");
  right(COMPONENT.DONE, DONE_Y);

  // The XP gained, a row a skill, with the stats tab's own icon.
  for (let index = 0; index < SKILL_ROWS; index++) {
    const y = SKILLS_Y + index * SKILL_PITCH;
    for (let slot = 0; slot < SKILL_ICON_SLOTS; slot++) {
      const spriteId = slot < SKILL_NAMES.length ? SKILL_ICON[SKILL_NAMES[slot]] : OVERALL_ICON;
      graphic(iconComponent(index, slot), PAD - 2, y - 3, SKILL_ICON_SIZE, SKILL_ICON_SIZE, spriteId, hidden);
    }
    text(SKILL_NAME_BASE + index, PAD + 29, y, 69, SKILL_PITCH - 2, { textColor: COLOUR_TEXT, ...hidden });
    text(SKILL_XP_BASE + index, PAD + 98, y, WIDTH - 2 * PAD - 98, SKILL_PITCH - 2, { xTextAlignment: 2, ...hidden });
  }

  left(COMPONENT.LOOT_LABEL, LOOT_Y(SKILL_ROWS), "Loot");
  right(COMPONENT.LOOT, LOOT_Y(SKILL_ROWS));

  // Pause, and Resume in its place while the run is paused: one of the two shows, so each keeps its own colour and
  // its own word in the menu.
  const action = (component, label, colours) => {
    rect(component, STOP_X, STOP_Y(SKILL_ROWS), BUTTON.width, BUTTON.height, {
      color: colours[0], mouseOverColor: colours[1], textColor: colours[0], opacity: 32, ...ops([label]), ...hidden,
    });
    text(component + 1, STOP_X, STOP_Y(SKILL_ROWS) + 3, BUTTON.width, BUTTON.height - 6, {
      text: label, textColor: COLOUR_HEADER, xTextAlignment: 1, fontId: FONT_BOLD, ...hidden,
    });
  };
  action(COMPONENT.PAUSE, "Pause", [PAUSE_COLOUR, PAUSE_HOVER_COLOUR]);
  action(COMPONENT.RESUME, "Resume", [RESUME_COLOUR, RESUME_HOVER_COLOUR]);
  // The close box, as OSRS windows have one at their top right: the only full stop.
  rect(COMPONENT.CLOSE, CLOSE.x, CLOSE.y, CLOSE.size, CLOSE.size, {
    color: STOP_COLOUR, mouseOverColor: STOP_HOVER_COLOUR, textColor: STOP_COLOUR, opacity: 32, ...ops(["Stop auto-skill"]),
  });
  text(COMPONENT.CLOSE_LABEL, CLOSE.x, CLOSE.y, CLOSE.size, CLOSE.size, {
    text: "x", textColor: COLOUR_HEADER, xTextAlignment: 1, fontId: FONT_BOLD,
  });
  return { groupId: GROUP_ID, widgets: group.widgets };
}

/**
 * The panel's mounting and drawing. `summary(player)` is driver.js's run tally (null when nothing's running):
 * { title, doing, where, seconds, actions, actionsPerHour, xp: [{ skill, gained, perHour }], loot: { items, worth },
 * slayerRemaining?, stopped }. Slayer uses the authoritative assignment count instead of completed actions.
 */
function createPanel({ summary, pause, resume, stop, api }) {
  api?.persistAttribute?.(COLLAPSED_ATTRIBUTE, false);
  // The mount this session owns, so a minigame overlay that takes the slot is never closed by us.
  const mounts = new WeakMap();
  const drawn = new WeakMap();
  const collapsed = (player) => player.getAttribute?.(COLLAPSED_ATTRIBUTE) === true;
  const isReal = (player) => player != null && player.isPlayerBot?.() !== true && player.isRegistered?.() !== false;

  /** Whether our panel is still the one mounted on the overlay pane. */
  const ours = (player) => {
    const mount = mounts.get(player);
    if (!mount) return false;
    const sender = player.getPacketSender();
    const now = typeof sender.getSubInterfaceAt === "function" ? sender.getSubInterfaceAt(OVERLAY_TARGET) : null;
    return now ? now.groupId === GROUP_ID : true;
  };

  function show(player) {
    if (!isReal(player) || ours(player)) return;
    const sender = player.getPacketSender();
    sender.sendSubInterface(OVERLAY_TARGET, GROUP_ID, 1);
    // The mount tsps kept for it, so the panel can later be closed by its own mount and never by its target alone.
    mounts.set(player, sender.getSubInterfaceAt?.(OVERLAY_TARGET) ?? { targetUid: OVERLAY_TARGET, groupId: GROUP_ID, type: 1 });
    drawn.delete(player);
  }

  function hide(player) {
    const mount = mounts.get(player);
    mounts.delete(player);
    drawn.delete(player);
    if (!mount || !isReal(player)) return;
    const sender = player.getPacketSender();
    if (typeof sender.closeSubInterfaceMount === "function") sender.closeSubInterfaceMount(mount);
    else if (ours(player)) sender.closeSubInterface(OVERLAY_TARGET);
  }

  /** Draws the run's numbers, sending only what changed since the last draw. */
  function render(player) {
    const info = summary(player);
    if (!info) return hide(player);
    show(player);
    if (!ours(player)) return;
    const sender = player.getPacketSender();
    const was = drawn.get(player) ?? { text: new Map(), shown: new Map(), spot: new Map(), icon: new Map() };
    const set = (component, value) => {
      if (was.text.get(component) === value) return;
      was.text.set(component, value);
      sender.sendString(String(value), uid(component));
    };
    const display = (component, visible) => {
      if (was.shown.get(component) === visible) return;
      was.shown.set(component, visible);
      sender.sendInterfaceDisplayState(uid(component), !visible);
    };
    const place = (component, x, y) => {
      const key = `${x},${y}`;
      if (was.spot.get(component) === key) return;
      was.spot.set(component, key);
      sender.sendInterfacePosition(uid(component), x, y);
    };

    const shut = collapsed(player);
    const skills = info.xp.slice(0, SKILL_ROWS);
    const rows = skills.length;
    for (let height = 0; height <= SKILL_ROWS; height++) {
      display(BORDER_BASE + height, !shut && height === rows);
      display(PANEL_BASE + height, !shut && height === rows);
    }
    display(COMPONENT.BORDER_SHUT, shut);
    display(COMPONENT.PANEL_SHUT, shut);
    set(COMPONENT.MINIMISE_LABEL, shut ? "+" : "-");
    // Pause while it runs, Resume while it waits; rolled up, the button moves beside the title bar's boxes.
    const buttonX = shut ? COLLAPSED_ACTION.x : STOP_X;
    const buttonY = shut ? COLLAPSED_ACTION.y : STOP_Y(rows);
    for (const component of [COMPONENT.PAUSE, COMPONENT.RESUME]) {
      const on = Boolean(info.paused) === (component === COMPONENT.RESUME);
      place(component, buttonX, buttonY);
      place(component + 1, buttonX, buttonY + 3);
      display(component, on);
      display(component + 1, on);
    }
    place(COMPONENT.LOOT_LABEL, PAD, LOOT_Y(rows));
    place(COMPONENT.LOOT, PAD + 70, LOOT_Y(rows));
    set(COMPONENT.TITLE, fit(info.title, TITLE_CHARS));

    const body = [COMPONENT.DOING, COMPONENT.WHERE, COMPONENT.TIME_LABEL, COMPONENT.TIME,
      COMPONENT.DONE_LABEL, COMPONENT.DONE, COMPONENT.LOOT_LABEL, COMPONENT.LOOT];
    for (const component of body) display(component, !shut);
    for (let index = 0; index < SKILL_ROWS; index++) {
      const row = skills[index];
      // Only the skill's own icon is touched: a row that put up all twenty-four would drown the rest of the draw.
      const visible = !shut && Boolean(row);
      const lit = visible ? iconSlotOf(row.skill) : -1;
      if (was.icon.get(index) !== lit) {
        if (was.icon.has(index) && was.icon.get(index) >= 0) display(iconComponent(index, was.icon.get(index)), false);
        if (lit >= 0) display(iconComponent(index, lit), true);
        was.icon.set(index, lit);
      }
      display(SKILL_NAME_BASE + index, visible);
      display(SKILL_XP_BASE + index, visible);
      if (!row) continue;
      set(SKILL_NAME_BASE + index, row.skill);
      set(SKILL_XP_BASE + index, `${compact(row.gained)} xp${rate(row.perHour)}`);
    }
    if (shut) {
      drawn.set(player, was);
      return;
    }
    set(COMPONENT.DOING, fit(info.doing));
    set(COMPONENT.WHERE, fit(info.where));
    set(COMPONENT.TIME, clock(info.seconds));
    const remaining = Number.isFinite(info.slayerRemaining) ? Math.max(0, Math.floor(info.slayerRemaining)) : null;
    set(COMPONENT.DONE_LABEL, remaining === null ? "Done" : "Enemies left");
    set(COMPONENT.DONE, remaining !== null ? compact(remaining)
      : info.actions === null ? "-" : `${compact(info.actions)}${rate(info.actionsPerHour)}`);
    set(COMPONENT.LOOT, info.loot.items > 0
      ? `${compact(info.loot.items)}${info.loot.worth > 0 ? ` <col=9f9f9f>(${compact(info.loot.worth)} gp)</col>` : ""}`
      : "nothing yet");
    drawn.set(player, was);
  }

  function onClick({ player, buttonId }) {
    const component = buttonId & 0xffff;
    // The close box is the only full stop: the run ends, the pause is let go of, and the panel comes down.
    if (component === COMPONENT.CLOSE) {
      stop(player);
      hide(player);
      return true;
    }
    if (component === COMPONENT.PAUSE) {
      pause(player);
      render(player);
      return true;
    }
    if (component === COMPONENT.RESUME) {
      resume(player);
      render(player);
      return true;
    }
    if (component === COMPONENT.MINIMISE) {
      // The last draw is kept, not thrown away: it is what says which skill icon is up and so has to come down.
      player.setAttribute(COLLAPSED_ATTRIBUTE, !collapsed(player));
      render(player);
      return true;
    }
    return true;
  }

  return {
    render, hide, show, onClick,
    clickable: [COMPONENT.PAUSE, COMPONENT.RESUME, COMPONENT.CLOSE, COMPONENT.MINIMISE].map(uid),
    isUp: (player) => ours(player),
  };
}

module.exports = { GROUP_ID, OVERLAY_TARGET, COLLAPSED_ATTRIBUTE, buildPanel, createPanel, clock, compact, fit };
