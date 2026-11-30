// The Auto-skill window's world atlas (plugins/0-tsps-autoskill/autoskill/atlas.js) and the window over it
// (atlas-window.js). A small region fixture checks discovery on the playable plane, and a stand-in client's
// packet sender records the activity list and the window controls.
//
//   node --test tests/autoskill-atlas.test.cjs
const assert = require('node:assert/strict');
const { test } = require('node:test');

const widgets = require('../plugins/interface/widgetGroup');
const { createAtlas, clusterTiles, groupBanks, hashKey } = require('../plugins/0-tsps-autoskill/autoskill/atlas');
const { GROUP_ID, COMPONENT, TABS, SKILLS, SKILL_SPRITE, GRID_BUTTON, GRID_ICON, GRID_LABEL, DATA_PARTS,
  buildAtlasWindow, createAtlasWindow, uid } = require('../plugins/0-tsps-autoskill/autoskill/atlas-window');

test('the atlas finds wall and ground activities and keeps a registered method with no site', async () => {
  const settings = new Uint8Array(4 * 64 * 64);
  settings[(1 << 12) | (12 << 6) | 40] = 2;
  const scanner = {
    worldKeys: () => ['run:example', 'mine:example', 'chop:example'],
    worldKeysForObject: (id) => id === 9 ? ['mine:example'] : [],
    isCourseStart: (id) => id === 8,
    courseSites: (_, at) => [{ key: 'run:example', ...at, name: 'The course' }],
    kindOf: (_, key) => ({ label: key, skill: 'Agility' }),
  };
  const atlas = createAtlas({ core: {
    CacheMaps: { getRegionIds: () => [((3200 >> 6) << 8) | (3200 >> 6)] },
    readTemplateRegion: () => ({ settings, chunks: [[
      { id: 8, localX: 12, localY: 40, plane: 1, type: 22, face: 0 },
      { id: 9, localX: 14, localY: 42, plane: 0, type: 5, face: 1 },
    ]] }),
  }, scanner });
  await atlas.build();
  assert.deepEqual(atlas.placesOf('run:example').map(({ x, y, z }) => [x, y, z]), [[3212, 3240, 0]]);
  assert.deepEqual(atlas.placesOf('mine:example').map(({ x, y, z }) => [x, y, z]), [[3214, 3242, 0]]);
  const player = { getLocation: () => ({ getX: () => 3200, getY: () => 3200, getZ: () => 0 }) };
  assert.equal(atlas.catalog(player).find(({ key }) => key === 'chop:example').locked, 'No usable location in this world');
});

test('tiles close together are one place, far apart are two, biggest first', () => {
  const near = Array.from({ length: 6 }, (_, index) => ({ x: 3200 + index * 3, y: 3200, z: 0 }));
  const far = [{ x: 2600, y: 3400, z: 0 }, { x: 2602, y: 3401, z: 0 }];
  const upstairs = [{ x: 3200, y: 3200, z: 1 }];
  const places = clusterTiles([...far, ...near, ...upstairs]);
  assert.equal(places.length, 3);
  assert.equal(places[0].count, 6);
  assert.ok(near.some((tile) => tile.x === places[0].x && tile.y === places[0].y), 'a place stands on one of its own tiles');
  assert.equal(places.find((place) => place.z === 1).count, 1);
});

test('banks are keyed as the scanner keys them: by the lowest tile of each group', () => {
  const banks = groupBanks([
    { kind: 'booth', x: 3094, y: 3491, z: 0 }, { kind: 'booth', x: 3094, y: 3489, z: 0 }, { kind: 'banker', x: 3096, y: 3489, z: 0 },
    { kind: 'booth', x: 3208, y: 3220, z: 2 },
  ]);
  assert.deepEqual(banks.map((bank) => bank.key).sort(), ['bank:3094,3489,0', 'bank:3208,3220,2']);
  assert.equal(banks.find((bank) => bank.key === 'bank:3094,3489,0').at.x, 3094, 'walked to by a booth, not the banker');
  assert.ok(hashKey('fish:cage:301') > 0);
});

// ---- the window's widgets ----
const group = buildAtlasWindow(widgets);
const byComponent = new Map(group.widgets.map((widget) => [widget.uid & 0xffff, widget]));
const box = (component) => {
  const widget = byComponent.get(component);
  assert.ok(widget, `component ${component} is not in the window`);
  return { x: widget.rawX ?? 0, y: widget.rawY ?? 0, width: widget.rawWidth ?? widget.width, height: widget.rawHeight ?? widget.height, widget };
};
const clickable = (component) => Boolean(byComponent.get(component)?.actions?.filter(Boolean).length);
const covers = (outer, inner) => outer.x <= inner.x && outer.y <= inner.y
  && outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;
// The window is the fixed layout's game view in every layout: 512x330 (Luka 11-21: "I liked the not as tall version").
const HEIGHT = 330;
/** Where a component is drawn in a window `height` tall: stretched ones to the foot, bottom ones from the bottom. */
function placed(component, height = HEIGHT) {
  const { x, y, width, height: raw, widget } = box(component);
  const top = widget.yPositionMode === 2 ? height - y - raw : y;
  const tall = widget.heightMode === 1 ? height - raw : raw;
  return { x, y: top, width, height: tall };
}

test("the window is the game view's size, and everything fits in it", () => {
  assert.equal(group.groupId, GROUP_ID);
  const root = byComponent.get(COMPONENT.ROOT);
  assert.ok(!root.heightMode && root.height === HEIGHT && root.width === 512, "the game view's size, not stretched");
  const listView = byComponent.get(COMPONENT.LIST_VIEW).uid;
  for (const widget of group.widgets) {
    const component = widget.uid & 0xffff;
    if (component <= COMPONENT.FRAME || widget.parentId === listView || widget.parentUid === listView || !widget.rawWidth) continue;
    const { x, y, width, height } = placed(component);
    assert.ok(x >= 0 && y >= 0 && x + width <= 512 && y + height <= HEIGHT, `component ${component} (${x},${y} ${width}x${height}) leaves the window`);
  }
  // Nothing on the right runs out of its panel: the overview and plan, the last sub row and its arrows.
  const panel = placed(COMPONENT.PANEL);
  for (const component of [COMPONENT.PLAN, 150 + 8, 200 + 6, 230 + 6, 250 + 6, 270 + 6, 290 + 6, COMPONENT.NEXT]) {
    const at = placed(component);
    assert.ok(covers(panel, at), `component ${component} (${at.x},${at.y} ${at.width}x${at.height}) runs out of the panel`);
  }
  assert.ok(placed(COMPONENT.PANEL).y + placed(COMPONENT.PANEL).height <= placed(COMPONENT.START).y, 'the panel stops above the foot');
  assert.ok(placed(COMPONENT.LIST_VIEW).height >= 8 * group.list.rowHeight, 'the list shows eight rows at a time');
  for (const component of [...group.tabs.components, ...group.tabs.labelComponents, group.tabs.layoutComponent,
    group.search.inputComponent, group.search.dataComponent, ...group.search.extraDataComponents,
    group.list.viewComponent, group.list.scrollbarComponent, ...Object.values(group.list.select.texts), group.list.select.iconComponent]) {
    assert.ok(byComponent.has(component), `declared component ${component} is missing`);
  }
  assert.equal(group.search.focusOnOpen, false, 'the skill grid does not have an active search box');
  assert.ok(placed(COMPONENT.SEARCH_BOX).width >= 480, 'the search box spans the window');
});

test('every row and button the window draws has a click target over it, and the arrows clear their text', () => {
  for (let row = 0; row < 9; row++) {
    assert.ok(clickable(150 + row), `overview row ${row} has no option`);
    assert.ok(covers(box(150 + row), box(160 + row)) && covers(box(150 + row), box(170 + row)), `overview row ${row}'s target misses its text`);
  }
  for (let row = 0; row < 7; row++) {
    assert.ok(clickable(200 + row), `sub row ${row} has no option`);
    assert.ok(covers(box(200 + row), box(230 + row)), `sub row ${row}'s target misses its label`);
    for (const [button, label] of [[250, 260], [270, 280]]) {
      assert.ok(clickable(button + row));
      assert.ok(covers(box(button + row), box(label + row)), `button ${button + row} misses its label`);
    }
    const minus = box(250 + row);
    const amount = box(290 + row);
    const plus = box(270 + row);
    assert.ok(minus.x + minus.width <= amount.x && amount.x + amount.width <= plus.x, `row ${row}'s < amount > overlap`);
    assert.ok(plus.x + plus.width <= 502, `row ${row}'s > leaves the panel`);
  }
  assert.equal(COMPONENT.REFRESH, undefined, 'no refresh button: the list is always current (Luka 11-21)');
  for (const component of [COMPONENT.BACK_SKILLS, COMPONENT.HIDE_BOX, COMPONENT.BACK, COMPONENT.START, COMPONENT.STOP, COMPONENT.PREV, COMPONENT.NEXT]) {
    assert.ok(clickable(component), `component ${component} has no option`);
  }
  const prev = box(COMPONENT.PREV);
  const page = box(COMPONENT.PAGE);
  const next = box(COMPONENT.NEXT);
  assert.ok(prev.x + prev.width <= page.x && page.x + page.width <= next.x, 'the page arrows overlap their text');
});

// ---- the window against a stand-in player and atlas ----
function standIn(ids = Array(27).fill(379)) {
  const sent = { strings: new Map(), hidden: new Map(), items: new Map(), messages: [], prompts: [], removed: 0 };
  const attributes = new Map();
  const inventory = ids.map((id) => ({ getId: () => id, getAmount: () => 1 }));
  let interfaceId = -1;
  const sender = {
    sendSubInterface: () => sender, sendString: (text, id) => { sent.strings.set(id & 0xffff, text); return sender; },
    sendInterfaceDisplayState: (id, hide) => { sent.hidden.set(id & 0xffff, hide); return sender; },
    sendInterfacePosition: () => sender, sendItemOnInterfaces: (id, item) => { sent.items.set(id & 0xffff, item); return sender; },
    clearItemOnInterface: (id) => { sent.items.set(id & 0xffff, -1); return sender; },
    sendInterfaceRemoval: () => { sent.removed++; interfaceId = -1; return sender; },
    sendMessage: (text) => { sent.messages.push(text); return sender; }, sendEnterInputPrompt: (text) => { sent.prompts.push(text); return sender; },
  };
  const player = {
    getInterfaceId: () => interfaceId, setInterfaceId: (id) => { interfaceId = id; }, getPacketSender: () => sender,
    attributes, getAttribute: (key) => attributes.get(key), setAttribute: (key, value) => attributes.set(key, value),
    getInventory: () => ({ getItems: () => inventory, getAmount: (id) => inventory.filter((item) => item.getId() === id).length }),
  };
  return { player, sent };
}
const fightRows = (count) => Array.from({ length: count }, (_, index) => ({
  key: `fight:${(index % 300) + 1}:0:Monster ${index}`, skill: 'Combat', label: `Monster number ${index}`, level: (index % 300) + 1,
  fight: true, icon: 526, places: 3, locked: null, family: 'gather',
}));
function standInAtlas(extra = []) {
  const calls = { trips: [], checks: 0 };
  const place = { id: 'fish:cage:301@0', name: 'Musa Point', tiles: 212, x: 2925, y: 3178, z: 0, count: 9, locked: null,
    bank: { key: 'bank:3044,3234,0', name: 'Port Sarim bank', tiles: 31, at: { x: 3044, y: 3235, z: 0 } } };
  const atlas = {
    ready: () => true, status: () => ({ status: 'ready', done: 1, total: 1 }), build: () => Promise.resolve(),
    catalog: () => [
      { key: 'fish:net:303', skill: 'Fishing', label: 'Shrimps', level: 1, icon: 317, places: 20, locked: null, family: 'gather' },
      { key: 'fish:cage:301', skill: 'Fishing', label: 'Lobster', level: 40, icon: 377, places: 9, locked: null, family: 'gather' },
      { key: 'fish:harpoon:311', skill: 'Fishing', label: 'Swordfish', level: 50, icon: 371, places: 9, locked: 'Needs Fishing 50', family: 'gather' },
      ...extra,
    ],
    places: () => [place, { ...place, id: 'fish:cage:301@1', name: 'Fishing Guild', tiles: 400, locked: 'The way there needs 68 Fishing' }],
    banksNear: () => [place.bank, { key: 'bank:2946,3368,0', name: 'Falador bank', tiles: 190, at: { x: 2946, y: 3368, z: 0 } }],
    needs: () => ({ lines: [{ text: 'Fishing 40', state: 'met', detail: 'you: 52' }, { text: 'Lobster pot', state: 'met', detail: 'in the bank, taken on the way' }],
      withdraw: [[301, 1]], ready: true }),
    tripFor: (player, args) => {
      calls.trips.push(args);
      return { steps: ['bank at Lumbridge', 'take out Lobster pot', `walk ${args.place.tiles} tiles to ${args.place.name}`, 'cage fishing for lobster'],
        ready: true, trip: { prepBank: { key: 'bank:3208,3220,2' }, withdraw: [[301, 1]], keep: [301], place: args.place, plan: args.plan } };
    },
    checkRoutes: () => { calls.checks++; }, kindOf: () => ({ doing: 'fishing' }), npcIdsOf: () => [],
  };
  return { atlas, calls };
}
const core = { ItemDefinition: { forId: (id) => ({ getName: () => `Item ${id}` }), definitions: new Map() } };
const rowsSent = (sent) => DATA_PARTS.flatMap((component) => JSON.parse(sent.strings.get(component) ?? '[]'));
const layoutSent = (sent) => JSON.parse(sent.strings.get(COMPONENT.LAYOUT));
const plain = (text) => String(text ?? '').replace(/<[^>]+>/g, '');
const ROW = 1100;
const pickSkill = (window, player, skill) => window.onClick({ player, buttonId: uid(GRID_BUTTON + TABS.indexOf(skill) - 1), slot: -1, opId: 1 });

test('the list opens on the skills; a skill opens its activities in level order, and Back returns', () => {
  const { player, sent } = standIn();
  const { atlas } = standInAtlas();
  const window = createAtlasWindow({ core, atlas, startTrip: () => null, start: () => null, stop: () => {}, status: () => null });
  player.setAttribute('autoskill:atlas-tab', 'Combat');
  window.open(player);
  assert.equal(layoutSent(sent).active, 0, 'the skills grid opens first even with an old saved tab');
  assert.equal(rowsSent(sent).length, 0);
  const browsed = SKILLS.map((skill, index) => {
    assert.equal(sent.hidden.get(GRID_BUTTON + index), false);
    assert.equal(byComponent.get(GRID_ICON + index).spriteId, SKILL_SPRITE[skill]);
    assert.ok(clickable(GRID_BUTTON + index));
    return byComponent.get(GRID_LABEL + index).text;
  });
  assert.deepEqual(browsed, ['Attack', 'Hitpoints', 'Mining', 'Strength', 'Agility', 'Smithing', 'Defence', 'Herblore', 'Fishing',
    'Ranged', 'Thieving', 'Cooking', 'Prayer', 'Crafting', 'Firemaking', 'Magic', 'Fletching', 'Woodcutting', 'Runecraft', 'Slayer',
    'Farming', 'Construction', 'Hunter', 'Sailing'], 'all 24 skills are visible at once');
  pickSkill(window, player, 'Fishing');
  const rows = rowsSent(sent);
  const named = (id) => rows.find((row) => row.id === id);
  const opened = layoutSent(sent);
  assert.equal(TABS[opened.active], 'Fishing');
  assert.ok(rows.every((row) => row.id > 0 && row.id < 65536), 'every id fits the 16-bit slot a click sends');
  assert.equal(sent.strings.get(COMPONENT.TITLE), 'Fishing');
  assert.deepEqual(opened.tabs[opened.active].map((id) => named(id).name), ['Shrimps', 'Lobster', 'Swordfish'], 'level order');
  assert.equal(rows.find((row) => row.name === 'Swordfish').detail, 'needs 50');
  assert.equal(sent.hidden.get(COMPONENT.BACK_SKILLS), false, '< Skills shows inside a skill');
  assert.equal(plain(sent.strings.get(COMPONENT.CRUMB)), 'Fishing');
  window.onClick({ player, buttonId: uid(COMPONENT.BACK_SKILLS), slot: -1, opId: 1 });
  assert.equal(layoutSent(sent).active, 0);
  assert.equal(sent.hidden.get(COMPONENT.BACK_SKILLS), true);
  assert.equal(sent.hidden.get(COMPONENT.HEAD_ICON), true, 'nothing picked: no icon in the head');
});

test('picking Lobster shows where, the bank and what it needs, and Start sets off on the trip', () => {
  const { player, sent } = standIn();
  const { atlas, calls } = standInAtlas();
  const started = [];
  const window = createAtlasWindow({ core, atlas, startTrip: (who, trip) => { started.push(trip); return null; }, start: () => 'not this way',
    stop: () => {}, status: () => null });
  window.open(player);
  pickSkill(window, player, 'Fishing');
  const lobster = rowsSent(sent).find((row) => row.name === 'Lobster');
  assert.equal(lobster.icon, 377, 'the row shows the item it gives');
  window.onClick({ player, buttonId: uid(ROW), slot: lobster.id, opId: 1 });
  assert.equal(calls.checks, 1, 'the ways to its places are checked');
  const overview = [0, 1, 2, 3].map((row) => `${sent.strings.get(160 + row)}: ${plain(sent.strings.get(170 + row))}`);
  assert.deepEqual(overview, ['Where: Musa Point · 212 tiles', 'Bank: Port Sarim · 31', 'Needs: All set (some from bank)', 'When full: Bank by itself']);
  assert.match(String(sent.strings.get(COMPONENT.PLAN)), /^Bank at Lumbridge, take out Lobster pot, walk 212 tiles to Musa Point/);

  // Where opens the places; the locked one says why rather than being chosen.
  window.onClick({ player, buttonId: uid(150), slot: -1, opId: 1 });
  assert.equal(plain(sent.strings.get(231)), 'Fishing Guild');
  window.onClick({ player, buttonId: uid(201), slot: -1, opId: 1 });
  assert.match(String(sent.strings.get(COMPONENT.NOTE)), /68 Fishing/);
  window.onClick({ player, buttonId: uid(COMPONENT.BACK), slot: -1, opId: 1 });
  window.onClick({ player, buttonId: uid(154), slot: -1, opId: 1 });
  assert.equal(sent.strings.get(233), 'After 1 hour');
  window.onClick({ player, buttonId: uid(203), slot: -1, opId: 1 });

  window.onClick({ player, buttonId: uid(COMPONENT.START), slot: -1, opId: 1 });
  assert.equal(started.length, 1);
  assert.equal(started[0].place.name, 'Musa Point');
  assert.equal(started[0].plan.picks[0].key, 'fish:cage:301');
  assert.equal(started[0].plan.whenFull, 'bank:3044,3234,0', "the bank nearest the place, not the player's");
  assert.equal(started[0].plan.bank.name, 'Port Sarim bank', 'the bank goes with the plan, to be found outside the loaded map');
  assert.deepEqual(started[0].plan.limit, { seconds: 3600 });
  assert.equal(sent.removed, 1, 'the window closes as the run starts');
});

test('a locked row refuses to start and says why', () => {
  const { player, sent } = standIn();
  const { atlas } = standInAtlas();
  const window = createAtlasWindow({ core, atlas, startTrip: () => assert.fail('started'), start: () => assert.fail('started'), stop: () => {}, status: () => null });
  window.open(player);
  pickSkill(window, player, 'Fishing');
  const swordfish = rowsSent(sent).find((row) => row.name === 'Swordfish');
  window.onClick({ player, buttonId: uid(ROW), slot: swordfish.id, opId: 2 });
  assert.match(String(sent.strings.get(COMPONENT.NOTE)), /Needs Fishing 50/);
});

test('combat shows compact filters and sends checked supplies with the trip', () => {
  const { player, sent } = standIn([33, 590, 1925, 1925, 1931]);
  const { atlas, calls } = standInAtlas(fightRows(1));
  atlas.combatKit = () => ({ items: new Map([[33, 'Auto · light'], [590, 'Auto · relight']]) });
  const window = createAtlasWindow({ core, atlas, startTrip: () => null, start: () => null, stop: () => {}, status: () => null });
  const click = (component, slot = -1) => window.onClick({ player, buttonId: uid(component), slot, opId: 1 });
  window.open(player);
  pickSkill(window, player, 'Combat');
  for (const [component, label] of [[COMPONENT.LEVEL_LABEL, 'Near level'], [COMPONENT.TASK_LABEL, 'My task']]) {
    assert.equal(plain(sent.strings.get(component)), label);
    assert.equal(box(component).widget.fontId, box(COMPONENT.HIDE_LABEL).widget.fontId);
  }
  assert.ok(box(COMPONENT.TASK_FILTER).x + box(COMPONENT.TASK_FILTER).width <= box(COMPONENT.HIDE_BOX).x);
  click(ROW, rowsSent(sent).find((row) => row.name === 'Monster number 0').id);
  const labels = Array.from({ length: 9 }, (_, i) => plain(sent.strings.get(160 + i)));
  click(150 + labels.indexOf('Keep'));
  assert.equal(sent.strings.get(COMPONENT.SUB_TITLE), 'Keep items');
  assert.equal(plain(sent.strings.get(240)), 'Auto · light');
  assert.equal(sent.hidden.get(220), false);
  assert.equal(sent.hidden.get(221), false);
  assert.equal(sent.hidden.get(222), true);
  click(200); // The task's light stays protected.
  click(202);
  click(203);
  click(203);
  click(COMPONENT.BACK);
  click(COMPONENT.START);
  assert.deepEqual(calls.trips.at(-1).plan.keepItems, [[33, 1], [590, 1], [1925, 2]]);
});

test('the bank menu skips a locked chest automatically and honors an explicit different bank', () => {
  const { player, sent } = standIn();
  const { atlas } = standInAtlas([{ key: 'make:rc:Air', label: 'Craft air runes', skill: 'Runecraft', family: 'make', level: 1 }]);
  const choices = atlas.banksNear();
  const locked = { ...choices[0], key: 'bank:3012,9718,0', name: 'Mining Guild bank', locked: 'Needs Mining 60' };
  atlas.bankOptions = () => [locked, ...choices];
  const window = createAtlasWindow({ core, atlas, startTrip: () => null, start: () => null, stop: () => {}, status: () => null });
  window.open(player);
  pickSkill(window, player, 'Runecraft');
  const click = (component, slot = -1) => window.onClick({ player, buttonId: uid(component), slot, opId: 1 });
  click(ROW, rowsSent(sent).find((row) => row.name === 'Craft air runes').id);
  const plan = () => window._test.planFor(player, window._test.view(player)).plan;
  assert.equal(plan().bank.key, choices[0].key);
  assert.deepEqual(plan().fallbackBanks, [choices[1]]);
  click(151);
  assert.equal(plain(sent.strings.get(240)), 'Needs Mining 60');
  click(200);
  assert.match(plain(sent.strings.get(COMPONENT.NOTE)), /Mining Guild bank: Needs Mining 60/);
  click(202);
  assert.equal(plan().bank.key, choices[1].key);
  assert.deepEqual(plan().fallbackBanks, []);
});

test('Hide locked takes locked rows out of every tab, search included', () => {
  const { player, sent } = standIn();
  const { atlas } = standInAtlas();
  const window = createAtlasWindow({ core, atlas, startTrip: () => null, start: () => null, stop: () => {}, status: () => null });
  window.open(player);
  pickSkill(window, player, 'All activities');
  const swordfish = rowsSent(sent).filter((row) => row.name === 'Swordfish').map((row) => row.id);
  window.onClick({ player, buttonId: uid(COMPONENT.HIDE_BOX), slot: -1, opId: 1 });
  assert.ok(layoutSent(sent).tabs.every((tab) => swordfish.every((id) => !tab.includes(id))));
  assert.equal(sent.hidden.get(COMPONENT.HIDE_ON), false, 'the box is ticked');
});

test('global search and combat send thousands of unique activities without truncation', () => {
  const { player, sent } = standIn();
  const { atlas } = standInAtlas(fightRows(2500));
  const window = createAtlasWindow({ core, atlas, startTrip: () => null, start: () => null, stop: () => {}, status: () => null });
  window.open(player);
  pickSkill(window, player, 'All activities');
  assert.equal(rowsSent(sent).length, 2503);
  for (const component of [...DATA_PARTS, COMPONENT.LAYOUT]) {
    assert.ok(Buffer.byteLength(sent.strings.get(component) ?? '', 'latin1') < 64000, `component ${component} is over a text packet`);
  }
  const layout = layoutSent(sent);
  assert.equal(layout.tabs[layout.active].filter(Number.isInteger).length, 2503);
  assert.ok(layout.tabs.every((rows, index) => index === layout.active || !rows.length));
  window.onClick({ player, buttonId: uid(COMPONENT.BACK_SKILLS), opId: 1 });
  pickSkill(window, player, 'Attack');
  assert.equal(rowsSent(sent).length, 2500);
  assert.equal(new Set(rowsSent(sent).map(({ id }) => id)).size, 2500, 'no old data or duplicate rows');
});

test('a fight has food (with when it eats and what it trains) and every drop to tick, a page at a time', () => {
  const { player, sent } = standIn();
  const { atlas } = standInAtlas([{ key: 'fight:28:0:Hill Giant', skill: 'Combat', label: 'Hill Giant', level: 28, fight: true, icon: 532, places: 4, locked: null, family: 'gather' }]);
  atlas.npcIdsOf = () => [2098];
  const drops = Array.from({ length: 12 }, (_, index) => ({ key: `item:${1000 + index}`, label: `Drop ${index}`, ids: [1000 + index], amount: 1, chance: 1 / (index + 1), detail: `1 in ${index + 1}` }));
  const taken = new Set([1000]);
  let buries = true;
  const loot = {
    rowsFor: () => drops, picked: (who, monster, drop) => taken.has(drop.ids[0]),
    searchTerms: () => "limpwurt root",
    toggle: (who, monster, drop) => (taken.has(drop.ids[0]) ? taken.delete(drop.ids[0]) : taken.add(drop.ids[0])),
    buries: () => buries, scatters: () => true, setBuries: (who, on) => { buries = on; }, setScatters: () => {},
  };
  const eat = { at: 50 };
  const trained = [];
  const carriedSeen = [];
  const supplies = {
    picks: () => new Map([[333, 10]]), eatAt: () => eat.at, trainName: () => 'Strength', stepEatAt: (who, up) => { eat.at += up ? 10 : -10; }, stepTrainAs: () => {},
    setTrainAs: (who, step) => trained.push(step),
    selectCarriedFood: (who, carried) => carriedSeen.push([...carried]),
    autoBank: () => true, dropWhenFull: () => false, killClosest: () => false, setDropWhenFull: () => {}, setAutoBank: () => {},
    rows: () => [{ key: 'supply:333', id: 333, label: 'Trout', detail: '120 in bank' }], toggle: () => {}, bump: () => {},
  };
  const window = createAtlasWindow({ core, atlas, loot, supplies, startTrip: () => null, start: () => null, stop: () => {}, status: () => null });
  window.open(player);
  pickSkill(window, player, 'Strength');
  const giant = rowsSent(sent).find((row) => row.name === 'Hill Giant');
  assert.equal(giant.npc, 2098, 'a monster is a miniature of itself');
  assert.equal(giant.icon, undefined);
  assert.match(giant.terms, /limpwurt root/);
  // Picked from Strength, the fight trains Strength.
  window.onClick({ player, buttonId: uid(ROW), slot: giant.id, opId: 1 });
  assert.deepEqual(trained, ['strength']);
  // The food carried is picked as the fight is (Luka 11-21: lobsters carried were banked, not eaten).
  assert.deepEqual(carriedSeen.at(-1), [[379, 27]], 'the lobsters carried, counted');
  const labels = Array.from({ length: 9 }, (_, row) => sent.strings.get(160 + row)).filter(Boolean);
  assert.deepEqual(labels, ['Where', 'Bank', 'Needs', 'Train', 'Food', 'Loot', 'Keep', 'When full', 'Stop']);
  assert.match(plain(sent.strings.get(170 + labels.indexOf('Food'))), /10 x Item 333 · eats below 50%/);
  assert.equal(plain(sent.strings.get(170 + labels.indexOf('Loot'))), 'Takes 1 of 12 drops');

  // Food: when it eats, stepped in place.
  window.onClick({ player, buttonId: uid(150 + labels.indexOf('Food')), slot: -1, opId: 1 });
  assert.equal(sent.strings.get(230), 'Eat below');
  window.onClick({ player, buttonId: uid(270), slot: -1, opId: 1 });
  assert.equal(eat.at, 60);
  assert.equal(sent.strings.get(290), '60%');
  window.onClick({ player, buttonId: uid(COMPONENT.BACK), slot: -1, opId: 1 });

  // Loot: bones and ashes, then every drop with its icon and chance, ticked one by one, over pages.
  window.onClick({ player, buttonId: uid(150 + labels.indexOf('Loot')), slot: -1, opId: 1 });
  assert.deepEqual([230, 231, 232].map((component) => plain(sent.strings.get(component))), ['Bury bones', 'Scatter ashes', 'Drop 0']);
  assert.equal(sent.items.get(302), 1000, 'a drop shows its item');
  assert.equal(plain(sent.strings.get(243)), '1 in 2');
  assert.equal(plain(sent.strings.get(COMPONENT.PAGE)), '1/2');
  window.onClick({ player, buttonId: uid(203), slot: -1, opId: 1 });
  assert.ok(taken.has(1001), 'Drop 1 ticked');
  window.onClick({ player, buttonId: uid(200), slot: -1, opId: 1 });
  assert.equal(buries, false, 'Bury bones unticked');
  window.onClick({ player, buttonId: uid(COMPONENT.NEXT), slot: -1, opId: 1 });
  assert.equal(plain(sent.strings.get(230)), 'Drop 5');
});

// ---- the minigames the window offers (data/minigames.json) ----
test('every minigame stands where its own NPC does, under a skill the window has', () => {
  const { minigames } = require('../plugins/0-tsps-autoskill/data/minigames.json');
  const spawns = require('../data/definitions/npc-spawns.json');
  // A combat minigame is under every combat skill.
  const skills = new Set([...TABS, 'Combat']);
  assert.ok(minigames.length >= 40, 'the minigames are listed');
  const keys = new Set();
  for (const game of minigames) {
    assert.ok(!keys.has(game.key), `${game.key} twice`);
    keys.add(game.key);
    assert.ok(skills.has(game.skill), `${game.name}: no tab for ${game.skill}`);
    assert.ok(Array.isArray(game.at) && game.at.length === 3 && game.at.every(Number.isInteger), `${game.name}: at`);
    const [x, y, z] = game.at;
    const near = spawns.filter((spawn) => spawn.name === game.near && (spawn.level ?? 0) === z
      && Math.max(Math.abs(spawn.x - x), Math.abs(spawn.y - y)) <= 40);
    assert.ok(near.length, `${game.name}: no ${game.near} within 40 tiles of ${game.at}`);
  }
});

test('Recent lists the player\'s runs newest first, not by name (Luka 11-23)', () => {
  const { player, sent } = standIn();
  const { atlas } = standInAtlas();
  // As recent.js answers, newest first: the willows just chopped where the player stands, then older runs.
  const runs = ['Willow trees, by Draynor Village', 'Varrock Rooftop, by Varrock', 'Hill Giants, by Shayzien', 'Banshees, by Canifis'];
  const asked = [];
  const recent = { rows: (who, options) => {
    asked.push(options);
    return runs.map((label, index) => ({ key: `recent:${index}:3088,3232,0`, label, detail: index ? `${index * 100} tiles west` : 'here',
      available: true, reason: null, recent: { picks: [{ key: 'tree:willow', label, weight: 1 }], at: { x: 3088, y: 3232, z: 0 } } }));
  } };
  const window = createAtlasWindow({ core, atlas, recent, startTrip: () => null, start: () => null, stop: () => {}, status: () => null });
  window.open(player);
  pickSkill(window, player, 'Recent');
  const rows = rowsSent(sent);
  const opened = layoutSent(sent);
  assert.equal(TABS[opened.active], 'Recent');
  assert.deepEqual(opened.tabs[opened.active].map((id) => rows.find((row) => row.id === id).name), runs, 'newest first');
  assert.ok(asked.every((options) => options?.nearby === true), 'the run just done where the player stands is asked for too');
});
