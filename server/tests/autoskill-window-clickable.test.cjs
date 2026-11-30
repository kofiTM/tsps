// The auto-skill window's clickable areas against its drawn ones
// (plugins/0-tsps-autoskill/autoskill/window.js). Needs no server: the group is built, and the window drawn
// against a stand-in player whose packet sender records what it is sent.
//
// This test exists because of a bug a live test could not see. The skill column's rows were only *shown* for the
// skill the player was already on, so every other skill was drawn (its icon, its name, its count) with no
// clickable component over it: the window looked right and could not be used (Luka 11-14, "I can't hover and
// click on the skills to shift skill"). A test that clicks a component by its id never asks whether that
// component is where the player sees it, or whether it is on screen at all -- so these ask both:
//
//   * every row that draws text has a component with an option over the same box, and
//   * every such component is shown whenever that row's text is shown.
//
//   node --test tests/autoskill-window-clickable.test.cjs
const assert = require('node:assert/strict');
const { test } = require('node:test');

const widgets = require('../plugins/interface/widgetGroup');
const { GROUP_ID, COMPONENT, buildWindow, createWindow } = require('../plugins/0-tsps-autoskill/autoskill/window');

const SKILL_ROW = 70;
const SKILL_NAME = 80;
const SKILL_COUNT = 90;
const JOB_ROW = 100;
const JOB_LABEL = 130;
const JOB_PLUS = 180;
const OPTION_BACK = 2000;
const OPTION_ROW = 2010;
const OPTION_LABEL = 2030;
const ROWS = 9;
const OPTIONS = 8;

const group = buildWindow(widgets);
const byComponent = new Map(group.widgets.map((widget) => [widget.uid & 0xffff, widget]));
const box = (component) => {
  const widget = byComponent.get(component);
  assert.ok(widget, `component ${component} is not in the window`);
  return { x: widget.rawX, y: widget.rawY, width: widget.rawWidth, height: widget.rawHeight, widget };
};
/** Whether a component carries a click option (what makes it a target rather than decoration). */
const clickable = (component) => {
  const widget = byComponent.get(component);
  return Boolean(widget && Array.isArray(widget.actions) && widget.actions.filter(Boolean).length > 0);
};
/** Whether `outer` covers `inner` entirely: a target that does not is a target the player cannot aim at. */
const covers = (outer, inner) => outer.x <= inner.x && outer.y <= inner.y
  && outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;

test('every row the window draws has a click target over the whole of it', () => {
  for (let index = 0; index < ROWS; index++) {
    assert.ok(clickable(SKILL_ROW + index), `skill row ${index} has no option on it`);
    assert.ok(covers(box(SKILL_ROW + index), box(SKILL_NAME + index)), `skill row ${index}'s target misses its name`);
    assert.ok(covers(box(SKILL_ROW + index), box(SKILL_COUNT + index)), `skill row ${index}'s target misses its count`);
    assert.ok(clickable(JOB_ROW + index), `job row ${index} has no option on it`);
    assert.ok(covers(box(JOB_ROW + index), box(JOB_LABEL + index)), `job row ${index}'s target misses its label`);
  }
  for (let index = 0; index < OPTIONS; index++) {
    assert.ok(clickable(OPTION_ROW + index), `bank option ${index} has no option on it`);
    assert.ok(covers(box(OPTION_ROW + index), box(OPTION_LABEL + index)), `bank option ${index}'s target misses its label`);
  }
});

test('the mark on the chosen skill draws over its row and under its name, and takes no click', () => {
  // A component draws in its own number's order, so the one number decides whether the mark is seen at all: under
  // the rows it was covered by the row's own rect, and over the names it would have washed them out.
  for (let index = 0; index < ROWS; index++) {
    assert.ok(COMPONENT.SKILL_HERE > SKILL_ROW + index, `the mark (${COMPONENT.SKILL_HERE}) draws under row ${index}`);
    assert.ok(COMPONENT.SKILL_HERE < SKILL_NAME + index, `the mark (${COMPONENT.SKILL_HERE}) draws over name ${index}`);
  }
  assert.equal(clickable(COMPONENT.SKILL_HERE), false, "the mark carries an option, so it takes the row's click");
  assert.ok(covers(box(SKILL_ROW), box(COMPONENT.SKILL_HERE)), "the mark is not the size of a row");
});

test("the bank's list opens against the dropdown, however few banks it holds", () => {
  const dropdown = box(COMPONENT.DROPDOWN_BOX);
  const rows = Array.from({ length: OPTIONS }, (_, index) => box(OPTION_ROW + index));
  // The rows are a column of one pitch, and the last of them sits on the dropdown's top edge.
  const pitch = rows[1].y - rows[0].y;
  assert.ok(pitch > 0, `the option rows do not run downwards (pitch ${pitch})`);
  for (let index = 1; index < OPTIONS; index++) {
    assert.equal(rows[index].y - rows[index - 1].y, pitch, `option ${index} is not one pitch below ${index - 1}`);
    assert.equal(rows[index].x, rows[0].x, `option ${index} is not in the same column`);
  }
  const bottom = rows[OPTIONS - 1];
  assert.ok(Math.abs((bottom.y + bottom.height) - dropdown.y) <= 2,
    `the lowest option ends at ${bottom.y + bottom.height}, and the dropdown starts at ${dropdown.y}`);
});

/** A player whose packet sender writes down what the window sends it. */
function standIn() {
  const shown = new Map();
  const text = new Map();
  const spot = new Map();
  const attributes = new Map();
  const sender = {
    sendString: (value, uid) => text.set(uid & 0xffff, String(value)),
    sendInterfaceDisplayState: (uid, hidden) => shown.set(uid & 0xffff, !hidden),
    sendInterfacePosition: (uid, x, y) => spot.set(uid & 0xffff, { x, y }),
    sendSubInterface: () => {},
    sendInterfaceRemoval: () => {},
    sendMessage: () => {},
    sendItemOnInterfaces: () => {},
    getVarp: () => 0,
    getVarbit: () => 0,
  };
  return {
    shown,
    text,
    spot,
    getUsername: () => "Clicker",
    getPacketSender: () => sender,
    getAttribute: (key) => attributes.get(key) ?? null,
    setAttribute: (key, value) => attributes.set(key, value),
    setInterfaceId: () => {},
    getInterfaceId: () => GROUP_ID,
    getSkillManager: () => ({ getMaxLevel: () => 99, getCurrentLevel: () => 99, getCombatLevel: () => 126 }),
    getInventory: () => ({ getItems: () => [], getAmount: () => 0, getFreeSlots: () => 28 }),
    getLocation: () => ({ getX: () => 3200, getY: () => 3200, getZ: () => 0 }),
    isRegistered: () => true,
  };
}

/** Three skills' worth of rows, each with something to do, and a couple of banks. */
const scan = () => ({
  rows: [
    { key: "mine:copper", skill: "Mining", label: "Copper rocks", detail: "9 here, Mining 1", available: true },
    { key: "mine:iron", skill: "Mining", label: "Iron rocks", detail: "4 here, Mining 15", available: true },
    { key: "chop:tree", skill: "Woodcutting", label: "Trees", detail: "12 here", available: true },
    { key: "fight:cow", skill: "Combat", label: "Cows", detail: "8 here, level 2", available: true, npcIds: [81] },
  ],
  makes: [],
  recent: [],
  // scan() hands over both a plain name and a label that already says where the bank is.
  banks: [
    { key: "varrock-east", name: "Varrock bank", label: "Varrock bank (53 tiles north-east)", at: { x: 3253, y: 3420, z: 0 } },
    { key: "varrock-west", name: "Varrock bank", label: "Varrock bank (15 tiles north-west)", at: { x: 3185, y: 3436, z: 0 } },
  ],
});

function opened() {
  const player = standIn();
  const window = createWindow({
    scan,
    start: () => null,
    stop: () => null,
    status: () => null,
    bank: () => null,
    loot: null,
    supplies: null,
  });
  window.open(player);
  return { player, window };
}

test('every skill the window draws can be clicked, not only the one the player is on', () => {
  const { player } = opened();
  const drawn = [];
  for (let index = 0; index < ROWS; index++) {
    const name = player.text.get(SKILL_NAME + index) ?? "";
    if (!name) continue;
    drawn.push(name.replace(/<[^>]+>/g, ""));
    assert.equal(player.shown.get(SKILL_ROW + index), true,
      `${name} is drawn on row ${index} with its click target hidden: the player can see it and cannot click it`);
  }
  // Three skills were scanned, so three rows are drawn, in the column's own order, and all three take a click.
  assert.deepEqual(drawn, ["Combat", "Woodcutting", "Mining"], `the column drew ${drawn.join(", ")}`);
  // And the "you are here" box is on the row of the skill that is showing, rather than standing in for the rows'
  // own click targets as it used to.
  assert.equal(player.shown.get(COMPONENT.SKILL_HERE), true, "nothing marks the skill the window is showing");
  assert.ok(player.spot.has(COMPONENT.SKILL_HERE), "the here box was never put on a row");
});

test('a job row the window draws can be clicked', () => {
  const { player } = opened();
  for (let index = 0; index < ROWS; index++) {
    const label = player.text.get(JOB_LABEL + index) ?? "";
    if (!label) continue;
    assert.equal(player.shown.get(JOB_ROW + index), true, `${label} is drawn on row ${index} with its tick box hidden`);
  }
});

test("Runecraft displays its native skill sprite and preserves the recipe selected by the player", () => {
  const player = standIn();
  const plans = [];
  const air = { key: "make:rc:Air", label: "Craft air runes", available: true };
  const mist = { key: "make:rccombo:Air:WATER", label: "Craft mist runes", available: true };
  const dust = { key: "make:rccombo:Air:EARTH", label: "Craft dust runes", available: true };
  let options = [air, mist, dust];
  const window = createWindow({
    scan: () => ({ ...scan(), rows: [], makes: [{ key: air.key, family: "make", skill: "Runecraft", best: 0, options }] }),
    start: (_, plan) => { plans.push(plan); },
    stop: () => null, status: () => null, bank: () => null,
  });
  const click = (component) => window.onClick({ player, buttonId: (GROUP_ID << 16) | component });
  window.open(player);
  assert.equal(player.text.get(SKILL_NAME), "Runecraft");
  const visibleIcons = [...byComponent].filter(([component]) => component >= 1000 && component < OPTION_BACK && player.shown.get(component));
  assert.deepEqual(visibleIcons.map(([, widget]) => widget.spriteId), [215], "the native Runecraft icon is visible");
  assert.equal(player.text.get(JOB_LABEL), air.label);

  click(JOB_PLUS);
  click(JOB_ROW);
  options = [air, dust, mist];
  click(COMPONENT.RESCAN);
  assert.equal(player.text.get(JOB_LABEL), mist.label, "refresh retains the chosen recipe after a change in positions");
  click(COMPONENT.START);
  assert.equal(plans.at(-1)?.picks[0].key, mist.key);

  options = [air, dust];
  click(COMPONENT.RESCAN);
  assert.equal(player.text.get(JOB_LABEL), air.label);
  click(COMPONENT.START);
  assert.equal(plans.length, 1, "a removed recipe can't silently start a different job");
});

test("the bank's list fills from the bottom, so two banks sit on the dropdown", () => {
  const { player, window } = opened();
  window.onClick({ player, buttonId: (GROUP_ID << 16) | COMPONENT.DROPDOWN_BOX });
  const open = [];
  for (let index = 0; index < OPTIONS; index++) {
    if (player.shown.get(OPTION_ROW + index)) open.push({ index, label: player.text.get(OPTION_LABEL + index) });
  }
  // Two banks and "No bank (stop when full)": the last three rows, against the dropdown.
  assert.equal(open.length, 3, `the list drew ${open.length} rows: ${open.map((each) => each.label).join(", ")}`);
  assert.deepEqual(open.map((each) => each.index), [OPTIONS - 3, OPTIONS - 2, OPTIONS - 1],
    `the list drew rows ${open.map((each) => each.index).join(", ")} instead of the bottom three`);
  const lowest = box(OPTION_ROW + OPTIONS - 1);
  const dropdown = box(COMPONENT.DROPDOWN_BOX);
  assert.ok(Math.abs((lowest.y + lowest.height) - dropdown.y) <= 2, "the lowest row of the list is not on the dropdown");
});

test('a bank in the list is measured once, not twice', () => {
  const { player, window } = opened();
  window.onClick({ player, buttonId: (GROUP_ID << 16) | COMPONENT.DROPDOWN_BOX });
  for (let index = 0; index < OPTIONS; index++) {
    if (!player.shown.get(OPTION_ROW + index)) continue;
    const label = player.text.get(OPTION_LABEL + index) ?? "";
    assert.ok((label.match(/\(/g) ?? []).length <= 1, `the list says "${label}", with the distance in it twice`);
  }
});

test("the bank's open list draws over the column, icons and all", () => {
  const { player, window } = opened();
  // A skill's icon is a graphic numbered SKILL_ICON_BASE (1000) and up, and a component draws in its own
  // number's order, so the list is numbered above them: otherwise the icons punched up through the open menu.
  const icons = [...player.shown.keys()].filter((component) => component >= 1000 && component < OPTION_BACK);
  assert.ok(icons.some((component) => player.shown.get(component)), "no skill icon is drawn at all");
  const highest = Math.max(...icons);
  assert.ok(OPTION_BACK > highest, `the list's strips (${OPTION_BACK}) draw under the icons (${highest})`);
  window.onClick({ player, buttonId: (GROUP_ID << 16) | COMPONENT.DROPDOWN_BOX });
  // The icons stay on -- the column keeps its icons while the menu is up, the menu simply covers them.
  assert.ok(icons.some((component) => player.shown.get(component)), "the icons were taken off for the list");
  // And every row of the list stands on a strip the width of the window, so nothing shows through beside it.
  for (let index = 0; index < OPTIONS; index++) {
    assert.equal(player.shown.get(OPTION_BACK + index), player.shown.get(OPTION_ROW + index),
      `the strip behind option ${index} does not come and go with the row`);
    assert.ok(covers(box(OPTION_BACK + index), box(OPTION_ROW + index)), `the strip does not reach under option ${index}`);
    assert.ok(OPTION_BACK + index < OPTION_ROW, "a strip draws over the list's own rows");
  }
});

test("the Loot view is for the monsters the player ticked, not everything standing about", () => {
  const { player, window } = opened();
  // Combat is the first skill the scan offered, with one fight row on it and nothing ticked yet.
  const LOOT_BUTTON = 31;
  assert.equal(player.shown.get(LOOT_BUTTON), false,
    "the Loot button is offered with no monster ticked, so it would list whatever happened to be nearby");
  // Tick the fight row (the jobs column's first row is Combat's own), and the view has something to be about.
  window.onClick({ player, buttonId: (GROUP_ID << 16) | JOB_ROW });
  assert.equal(player.shown.get(LOOT_BUTTON), true, "a ticked monster does not open the Loot view");
  // Untick it and the view has nothing again.
  window.onClick({ player, buttonId: (GROUP_ID << 16) | JOB_ROW });
  assert.equal(player.shown.get(LOOT_BUTTON), false, "the Loot button stays after the last monster is unticked");
});



function lootWindow() {
  const player = standIn(), reads = [], toggles = [], picked = new Set();
  const cow = { key: "fight:cow", skill: "Combat", label: "Cows", available: true, npcIds: [81] };
  const wolf = { key: "fight:wolf", skill: "Combat", label: "Wolves", available: true, npcIds: [106] };
  const drops = new Map([
    [cow.key, [{ key: "cowhide", label: "Cowhide", ids: [1739] }]],
    [wolf.key, [{ key: "wolf-bones", label: "Wolf bones", ids: [2859] }]],
  ]);
  let fights = [cow, wolf];
  const window = createWindow({
    scan: () => ({ ...scan(), rows: fights }), start() {}, stop() {}, status: () => null, bank: () => null,
    loot: {
      rowsFor: (_, monster) => { reads.push(monster.key); return drops.get(monster.key); },
      picked: (_, monster, row) => picked.has(monster.key + ":" + row.key),
      toggle: (_, monster, row) => { toggles.push([monster.key, row.key]); picked.add(monster.key + ":" + row.key); },
      buries: () => false, scatters: () => false,
    },
  });
  const click = component => window.onClick({ player, buttonId: (GROUP_ID << 16) | component });
  window.open(player);
  return { player, window, reads, toggles, drops, cow, wolf, click, fights: value => { fights = value; } };
}

test("Loot immediately loads the first ticked monster without using a monster arrow", () => {
  const h = lootWindow();
  h.click(JOB_ROW); h.click(COMPONENT.LOOT_BUTTON);
  assert.deepEqual(h.reads, [h.cow.key]);
  assert.equal(h.player.text.get(JOB_LABEL), "Cowhide");
  assert.equal(h.player.shown.get(JOB_ROW), true);
  assert.equal(h.player.shown.get(COMPONENT.EMPTY), false);
  assert.equal(h.player.shown.get(COMPONENT.MONSTER_NEXT), false, "one selected monster has no arrow to repair an empty view");
  h.click(JOB_ROW);
  assert.deepEqual(h.toggles, [[h.cow.key, "cowhide"]]);
  assert.equal(h.player.shown.get(120), true, "the visible drop checkbox updates for the selected monster");
});

test("Loot reselects a still-ticked monster after Back changes the selected monsters", () => {
  const h = lootWindow();
  h.drops.set(h.cow.key, Array.from({ length: ROWS + 1 }, (_, i) => ({ key: `drop-${i}`, label: `Cow drop ${i}`, ids: [i + 1] })));
  h.click(JOB_ROW); h.click(JOB_ROW + 1); h.click(COMPONENT.LOOT_BUTTON);
  assert.equal(h.player.text.get(JOB_LABEL), "Cow drop 0");
  h.click(COMPONENT.PAGE_NEXT);
  assert.equal(h.player.text.get(JOB_LABEL), `Cow drop ${ROWS}`);
  h.click(COMPONENT.MONSTER_NEXT);
  assert.equal(h.player.text.get(JOB_LABEL), "Wolf bones");
  h.click(COMPONENT.BACK_BUTTON); h.click(JOB_ROW + 1); h.click(COMPONENT.LOOT_BUTTON);
  assert.equal(h.player.text.get(JOB_LABEL), "Cow drop 0", "removing the displayed monster loads the remaining one on its first page");
  assert.equal(h.player.text.get(COMPONENT.PAGE_TEXT), "1 of 2");
  assert.deepEqual(h.reads, [h.cow.key, h.wolf.key, h.cow.key]);
  h.click(COMPONENT.BACK_BUTTON); h.click(JOB_ROW); h.click(COMPONENT.LOOT_BUTTON);
  assert.equal(h.player.shown.get(JOB_ROW), false, "a stale Loot-button packet cannot show the unticked monster's cached drops");
});

test("Loot loads again after reopening and after a new scan replaces the selected monster", () => {
  const h = lootWindow();
  h.click(JOB_ROW); h.click(COMPONENT.LOOT_BUTTON);
  h.window.onClosed(h.player); h.window.open(h.player); h.click(COMPONENT.LOOT_BUTTON);
  assert.equal(h.player.text.get(JOB_LABEL), "Cowhide");
  assert.deepEqual(h.reads, [h.cow.key, h.cow.key], "reopening invalidates the prior scan's drop-row cache");
  h.fights([h.wolf]); h.window.onClosed(h.player); h.window.open(h.player);
  assert.equal(h.player.shown.get(COMPONENT.LOOT_BUTTON), false, "a newly scanned monster stays unticked");
  h.click(JOB_ROW); h.click(COMPONENT.LOOT_BUTTON);
  assert.equal(h.player.text.get(JOB_LABEL), "Wolf bones");
  assert.deepEqual(h.reads, [h.cow.key, h.cow.key, h.wolf.key]);
});

test("Loot shows the unknown-drop message for the selected monster on first open", () => {
  const h = lootWindow(); h.drops.set(h.cow.key, null);
  h.click(JOB_ROW); h.click(COMPONENT.LOOT_BUTTON);
  assert.deepEqual(h.reads, [h.cow.key]);
  assert.equal(h.player.shown.get(JOB_ROW), false);
  assert.equal(h.player.shown.get(COMPONENT.EMPTY), true);
  assert.equal(h.player.text.get(COMPONENT.EMPTY), "What it drops isn't known.");
});

test('a chosen bank survives movement, reordered results, missing scan entries and reopening', () => {
  const player = standIn();
  let here = { x: 3180, y: 3430, z: 0 };
  player.getLocation = () => ({ getX: () => here.x, getY: () => here.y, getZ: () => here.z });
  const varrock = { key: "bank:3185,3436,0", name: "Varrock bank", at: { x: 3185, y: 3436, z: 0 } };
  const guild = { key: "bank:3145,3449,0", name: "Cooking Guild bank", at: { x: 3145, y: 3449, z: 0 } };
  let banks = [guild, varrock];
  let saved = null;
  const options = {
    scan: () => ({ ...scan(), banks }), start: () => null, stop: () => null, status: () => null, bank: () => null,
    supplies: { bankChoice: () => saved, setBankChoice: (_, choice) => { saved = choice; },
      rows: () => [], autoBank: () => true, dropWhenFull: () => false },
  };
  let window = createWindow(options);
  window.open(player);
  assert.equal(saved, null, 'suggesting a nearest bank must not persist a selection');
  window.onClick({ player, buttonId: (GROUP_ID << 16) | COMPONENT.DROPDOWN_BOX });
  window.onClick({ player, buttonId: (GROUP_ID << 16) | (OPTION_ROW + OPTIONS - 2) });
  assert.equal(saved.key, varrock.key);
  for (const available of [[varrock, guild], [guild], []]) {
    banks = available;
    here = { x: 3130, y: 3490, z: 0 };
    window = createWindow(options); // The persisted choice, not only an open window's state.
    window.open(player);
    assert.equal(saved.key, varrock.key);
    assert.match(player.text.get(COMPONENT.DROPDOWN_LABEL), /^Varrock bank/);
  }
});


test("Kill closest has a full-size checkbox without overlapping Combat's header or pagination", () => {
  assert.ok(clickable(COMPONENT.CLOSEST_BOX));
  assert.ok(covers(box(COMPONENT.CLOSEST_BOX), box(COMPONENT.CLOSEST_LABEL)));
  const heading = box(COMPONENT.COMBAT_HEAD), checkbox = box(COMPONENT.CLOSEST_BOX), page = box(COMPONENT.PAGE_PREV);
  assert.ok(heading.x + heading.width <= checkbox.x);
  assert.ok(checkbox.x + checkbox.width <= page.x);
});

test("Combat's closest checkbox hides percentages, preserves their weights, and produces the selected plan mode", () => {
  const player = standIn(), plans = [];
  const window = createWindow({ scan: () => ({ ...scan(), rows: [...scan().rows,
    { key: "fight:wolf", skill: "Combat", label: "Wolves", available: true, npcIds: [95] }] }),
    start: (_, plan) => { plans.push(plan); return null; }, stop() {}, status: () => null, bank: () => null });
  const click = (component) => window.onClick({ player, buttonId: (GROUP_ID << 16) | component });
  window.open(player); click(JOB_ROW); click(JOB_ROW + 1); click(180); click(180);
  assert.equal(player.text.get(170), "75%"); assert.equal(player.text.get(171), "25%");
  assert.equal(player.shown.get(COMPONENT.CLOSEST_OFF), true);
  click(COMPONENT.CLOSEST_BOX);
  assert.equal(player.shown.get(COMPONENT.CLOSEST_ON), true);
  for (const base of [150, 160, 170, 180, 190]) {
    assert.equal(player.shown.get(base), false); assert.equal(player.shown.get(base + 1), false);
  }
  click(180); // A stale packet for a hidden percentage control must not alter its preserved value.
  click(COMPONENT.START);
  assert.equal(plans.at(-1).killClosest, true); assert.deepEqual(plans.at(-1).picks.map((pick) => pick.weight), [3, 1]);
  click(COMPONENT.CLOSEST_BOX);
  assert.equal(player.text.get(170), "75%"); assert.equal(player.text.get(171), "25%");
  assert.equal(player.shown.get(180), true); click(COMPONENT.START);
  assert.equal(plans.at(-1).killClosest, false);
  click(COMPONENT.CLOSEST_BOX); click(SKILL_ROW + 1); // Woodcutting.
  assert.equal(player.shown.get(COMPONENT.CLOSEST_BOX), false);
  click(COMPONENT.CLOSEST_BOX); // A hidden control is ignored outside Combat.
  click(JOB_ROW); click(COMPONENT.START); assert.equal(plans.at(-1).killClosest, false);
  click(SKILL_ROW); assert.equal(player.shown.get(COMPONENT.CLOSEST_ON), true, "returning to Combat retains its preference");
});

test("returning to a recent Combat run restores its closest mode instead of the current checkbox preference", () => {
  for (const killClosest of [true, undefined]) {
    const player = standIn(), plans = [];
    const entry = { picks: [{ key: "fight:wolf", label: "Wolves", weight: 3 }], whenFull: "stop", killClosest };
    const window = createWindow({ scan: () => ({ rows: [], makes: [], banks: [], recent: [
      { key: "recent:test", label: "Wolves", available: true, recent: entry }] }),
      start() {}, stop() {}, status: () => null, bank: () => null,
      goBack: (_, __, plan) => { plans.push(plan); return null; } });
    window.open(player);
    assert.equal(player.shown.get(COMPONENT.CLOSEST_BOX), false);
    window.onClick({ player, buttonId: (GROUP_ID << 16) | JOB_ROW });
    window.onClick({ player, buttonId: (GROUP_ID << 16) | COMPONENT.START });
    assert.equal(plans[0].killClosest, killClosest === true);
    assert.deepEqual(plans[0].picks, entry.picks);
  }
});


test("Kill closest leaves Food quantities editable and stays out of Loot and Food views", () => {
  const player = standIn(); let quantity = 10;
  const supplies = { rows: () => [{ key: "supply:333", id: 333, label: "Trout", picked: true }],
    autoBank: () => false, dropWhenFull: () => false, picks: () => new Map([[333, quantity]]),
    bump: (_, __, change) => { quantity += change; } };
  const window = createWindow({ scan, supplies, start() {}, stop() {}, status: () => null, bank: () => null });
  const click = (component) => window.onClick({ player, buttonId: (GROUP_ID << 16) | component });
  window.open(player); click(JOB_ROW); click(COMPONENT.CLOSEST_BOX); click(COMPONENT.LOOT_BUTTON);
  assert.equal(player.shown.get(COMPONENT.CLOSEST_BOX), false);
  click(COMPONENT.BACK_BUTTON); click(COMPONENT.FOOD_BUTTON);
  assert.equal(player.shown.get(COMPONENT.CLOSEST_BOX), false);
  assert.equal(player.shown.get(170), true); assert.equal(player.text.get(170), "10");
  click(180); assert.equal(quantity, 11); assert.equal(player.text.get(170), "11");
  click(COMPONENT.BACK_BUTTON); assert.equal(player.shown.get(COMPONENT.CLOSEST_ON), true);
});


function taskBankWindow({ rows, preview = null, savedBank = scan().banks[1], banks = scan().banks, taskLoot, loot } = {}) {
  const player = standIn(), plans = [], writes = [], previews = [];
  let currentRows = rows, saved = savedBank;
  const window = createWindow({
    scan: () => ({ rows: currentRows, banks, makes: [], recent: [] }),
    start: (_, plan) => { plans.push(plan); return null; }, stop() {}, status: () => null, bank: () => null,
    supplies: { bankChoice: () => saved, setBankChoice: (_, choice) => { saved = choice; writes.push(choice); },
      rows: () => [], autoBank: () => false, dropWhenFull: () => true },
    taskBankPreview: (_, selected) => { previews.push(selected.map(row => row.key)); return preview; },
    taskLoot, loot,
  });
  const click = component => window.onClick({ player, buttonId: (GROUP_ID << 16) | component });
  const selectSkill = name => {
    const index = Array.from({ length: ROWS }, (_, i) => i)
      .find(i => player.text.get(SKILL_NAME + i)?.replace(/<[^>]+>/g, '') === name);
    assert.notEqual(index, undefined, `missing skill ${name}`); click(SKILL_ROW + index);
  };
  const chooseBank = label => {
    click(COMPONENT.DROPDOWN_BOX);
    const index = Array.from({ length: OPTIONS }, (_, i) => i)
      .find(i => player.shown.get(OPTION_ROW + i) && player.text.get(OPTION_LABEL + i)?.startsWith(label));
    assert.notEqual(index, undefined, `missing bank option ${label}`); click(OPTION_ROW + index);
  };
  window.open(player); writes.length = 0;
  return { player, window, plans, writes, previews, click, selectSkill, chooseBank,
    saved: () => saved, rows: value => { currentRows = value; } };
}
const assignedTaskRow = { key: 'slayer:task', skill: 'Slayer', label: 'Slayer task: Wolves', available: true };
const assignedWolfRow = { key: 'fight:wolf', skill: 'Combat', label: 'Wolves', task: true, available: true, npcIds: [95] };

test("a selected Slayer assignment shows its own loot when no local combat row is selected", () => {
  const reads = [];
  const h = taskBankWindow({
    rows: [assignedTaskRow],
    taskLoot: () => [assignedWolfRow],
    loot: {
      rowsFor: (_player, monster) => {
        reads.push(monster.key);
        return [{ key: "wolf-bones", label: "Wolf bones", ids: [2859] }];
      },
      picked: () => false, buries: () => false, scatters: () => false,
    },
  });
  h.click(JOB_ROW);
  assert.equal(h.player.shown.get(COMPONENT.LOOT_BUTTON), true);
  h.click(COMPONENT.LOOT_BUTTON);
  assert.deepEqual(reads, [assignedWolfRow.key]);
  assert.equal(h.player.text.get(JOB_LABEL), "Wolf bones");
});

test('ticking the Slayer task autofills the bank without replacing the saved ordinary bank or pack settings', () => {
  const h = taskBankWindow({ rows: [assignedTaskRow] });
  h.click(JOB_ROW);
  assert.equal(h.player.text.get(COMPONENT.DROPDOWN_LABEL), 'Closest to Slayer camp');
  assert.equal(h.writes.length, 0);
  h.click(COMPONENT.START);
  assert.equal(h.plans.at(-1).whenFull, 'bank:nearest-task');
  assert.equal(h.plans.at(-1).autoBank, false); assert.equal(h.plans.at(-1).drop, true);
  h.click(COMPONENT.RESCAN); h.window.open(h.player); h.click(COMPONENT.START);
  assert.equal(h.plans.at(-1).whenFull, 'bank:nearest-task', 'refresh/reopen must retain autofill');
  assert.equal(h.writes.length, 0);
  h.click(JOB_ROW);
  assert.match(h.player.text.get(COMPONENT.DROPDOWN_LABEL), /^Varrock bank/);
  assert.equal(h.saved().key, 'varrock-west');
});

test('a concrete camp-bank preview fills the same dropdown and a later manual choice survives refresh and deselection', async () => {
  const preview = { key: 'bank:2809,3441,0', name: 'Catherby bank', at: { x: 2809, y: 3441, z: 0 } };
  const h = taskBankWindow({ rows: [assignedWolfRow], preview });
  h.click(JOB_ROW);
  await Promise.resolve();
  assert.equal(h.player.text.get(COMPONENT.DROPDOWN_LABEL), 'Catherby bank (closest to Slayer camp)');
  assert.deepEqual(h.previews.at(-1), ['fight:wolf']);
  h.chooseBank('Varrock bank');
  const chosen = h.saved().key;
  h.click(COMPONENT.RESCAN); h.window.open(h.player); h.click(COMPONENT.START);
  assert.equal(h.plans.at(-1).whenFull, chosen);
  assert.match(h.player.text.get(COMPONENT.DROPDOWN_LABEL), /^Varrock bank/);
  h.click(JOB_ROW); assert.equal(h.saved().key, chosen);
  // Ticking a new Slayer selection autofills again; the manual bank remains the ordinary default.
  h.click(JOB_ROW); h.click(COMPONENT.START);
  assert.equal(h.plans.at(-1).whenFull, 'bank:nearest-task');
  assert.equal(h.saved().key, chosen);
  h.chooseBank('No bank'); h.click(COMPONENT.RESCAN); h.click(COMPONENT.START);
  assert.equal(h.plans.at(-1).whenFull, 'stop');
});

test('automatic camp banking is restricted to verified task rows and leaves ordinary Combat and other skills alone', () => {
  const cow = { key: 'fight:cow', skill: 'Combat', label: 'Cows', task: false, detail: 'task', available: true };
  const ore = { key: 'mine:copper', skill: 'Mining', label: 'Copper', task: true, available: true };
  const h = taskBankWindow({ rows: [cow, assignedWolfRow, ore], savedBank: 'stop' });
  h.click(JOB_ROW); h.click(COMPONENT.START);
  assert.equal(h.plans.at(-1).whenFull, 'stop', 'display text must not imply task membership');
  h.click(JOB_ROW + 1); h.click(COMPONENT.START);
  assert.equal(h.plans.at(-1).whenFull, 'bank:nearest-task');
  h.click(JOB_ROW + 1); h.click(COMPONENT.START);
  assert.equal(h.plans.at(-1).whenFull, 'stop', 'unticking the only task row restores the ordinary choice');
  h.click(JOB_ROW + 1); h.selectSkill('Mining'); h.click(JOB_ROW); h.click(COMPONENT.START);
  assert.equal(h.plans.at(-1).whenFull, 'stop', 'a task-like flag on skilling is not Slayer');
  assert.equal(h.saved(), 'stop');
});

test('task removal on rescan clears autofill, while explicit onTask rows and automatic dropdown reselection are supported', () => {
  const wolf = { ...assignedWolfRow, task: undefined, onTask: true };
  const h = taskBankWindow({ rows: [wolf] });
  h.click(JOB_ROW); h.chooseBank('No bank'); h.chooseBank('Closest to Slayer camp');
  h.click(COMPONENT.START); assert.equal(h.plans.at(-1).whenFull, 'bank:nearest-task');
  assert.equal(h.saved(), 'stop', 'automatic dropdown option must not persist over the manual choice');
  h.rows([{ ...wolf, onTask: false }]); h.click(COMPONENT.RESCAN); h.click(COMPONENT.START);
  assert.equal(h.plans.at(-1).whenFull, 'stop');
  h.click(COMPONENT.DROPDOWN_BOX);
  assert.equal(Array.from({ length: OPTIONS }, (_, i) => i).some(i => h.player.shown.get(OPTION_ROW + i)
    && h.player.text.get(OPTION_LABEL + i) === 'Closest to Slayer camp'), false);
});

test('the automatic bank entry fits the fixed dropdown alongside real banks and No bank', () => {
  const banks = Array.from({ length: OPTIONS - 1 }, (_, i) => ({ key: `bank:${3200+i},3400,0`, name: `Bank ${i}`,
    label: `Bank ${i}`, at: { x: 3200+i, y: 3400, z: 0 } }));
  const h = taskBankWindow({ rows: [assignedTaskRow], banks, savedBank: null });
  h.click(JOB_ROW); h.click(COMPONENT.DROPDOWN_BOX);
  assert.equal(Array.from({ length: OPTIONS }, (_, i) => i).filter(i => h.player.shown.get(OPTION_ROW+i)).length, OPTIONS);
  assert.equal(h.player.text.get(OPTION_LABEL), 'Closest to Slayer camp');
  assert.equal(h.player.text.get(OPTION_LABEL + OPTIONS - 1), 'No bank (stop when full)');
  h.click(OPTION_ROW + OPTIONS - 2); h.click(COMPONENT.START);
  assert.equal(h.plans.at(-1).whenFull, banks[OPTIONS-3].key, 'displayed bank row must select that bank');
});

test('an automatic bank preview that finishes after an override leaves the selected bank in the dropdown', async () => {
  let finish;
  const preview = new Promise((resolve) => { finish = resolve; });
  const h = taskBankWindow({ rows: [assignedTaskRow], preview });
  h.click(JOB_ROW);
  assert.equal(h.player.text.get(COMPONENT.DROPDOWN_LABEL), 'Closest to Slayer camp');
  h.chooseBank('Varrock bank');
  finish({ key: 'bank:2809,3441,0', name: 'Catherby bank', at: { x: 2809, y: 3441, z: 0 } });
  await preview;
  assert.match(h.player.text.get(COMPONENT.DROPDOWN_LABEL), /^Varrock bank/);
  h.click(COMPONENT.START);
  assert.equal(h.plans.at(-1).whenFull, h.saved().key);
});
