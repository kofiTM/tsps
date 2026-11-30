// The auto-skill run panel (plugins/0-tsps-autoskill/autoskill/panel.js): the box over the top left of the game view
// while a run goes on. Needs no server: the group is built, and the panel drawn against a stand-in player whose
// packet sender records what it is sent.
//   node --test tests/autoskill-run-panel.test.cjs
const assert = require('node:assert/strict');
const { test } = require('node:test');

const widgets = require('../plugins/interface/widgetGroup');
const {
  GROUP_ID, OVERLAY_TARGET, COLLAPSED_ATTRIBUTE, buildPanel, createPanel, clock, compact, fit,
} = require('../plugins/0-tsps-autoskill/autoskill/panel');
const { ORBS_GROUP, STORE_ORB_SLOT } = require('../plugins/0-tsps-autoskill/autoskill/orb');
const { GROUP_ID: WINDOW_GROUP } = require('../plugins/0-tsps-autoskill/autoskill/window');

const group = buildPanel(widgets);
const byComponent = new Map(group.widgets.map((widget) => [widget.uid & 0xffff, widget]));
const BOX = { width: 182, height: group.widgets[0].rawHeight };
const PAUSE = 22;
const RESUME = 24;
const CLOSE = 26;
const MINIMISE = 12;
const TITLE = 11;
const DOING = 14;
const WHERE = 15;
const TIME = 17;
const DONE_LABEL = 18;
const DONE = 19;
const LOOT = 21;
const SKILL_NAME = 30;
const SKILL_XP = 40;
const SKILL_ICON = 100;
const SKILL_ICON_SLOTS = 25;
// The stats tab's own sprites for the skills the panel can show (client/rs/skill/skillIcons.ts).
const WOODCUTTING_ICON = 214;
const MINING_ICON = 209;

/** A player whose packet sender writes down everything the panel sends it. */
function standIn() {
  const sent = { text: new Map(), shown: new Map(), spot: new Map(), mounts: [], closes: [] };
  const attributes = new Map();
  let mounted = null;
  const player = {
    sent,
    getAttribute: (key) => attributes.get(key),
    setAttribute: (key, value) => attributes.set(key, value),
    isPlayerBot: () => false,
    isRegistered: () => true,
    getPacketSender: () => ({
      sendSubInterface(targetUid, groupId, type) {
        sent.mounts.push({ targetUid, groupId, type });
        mounted = { targetUid, groupId, type };
      },
      getSubInterfaceAt: (targetUid) => (mounted && mounted.targetUid === targetUid ? mounted : undefined),
      closeSubInterfaceMount(mount) {
        if (mounted !== mount) return false;
        sent.closes.push(mount.targetUid);
        mounted = null;
        return true;
      },
      sendString(value, uid) { sent.text.set(uid & 0xffff, value); },
      sendInterfaceDisplayState(uid, hide) { sent.shown.set(uid & 0xffff, !hide); },
      sendInterfacePosition(uid, x, y) { sent.spot.set(uid & 0xffff, `${x},${y}`); },
    }),
    // What another overlay taking the pane looks like from here.
    evict(groupId) { mounted = { targetUid: OVERLAY_TARGET, groupId, type: 1 }; },
  };
  return player;
}

const run = {
  title: 'Autopilot',
  doing: 'Chopping yew trees',
  where: 'at Seers\' Village',
  seconds: 5025,
  actions: 148,
  actionsPerHour: 712,
  xp: [{ skill: 'Woodcutting', gained: 25320, perHour: 121000 }],
  loot: { items: 34, worth: 12400 },
};

function panelFor(state = { run, stopped: 0 }) {
  state.paused ??= 0;
  state.resumed ??= 0;
  const panel = createPanel({
    api: { persistAttribute() {} },
    summary: () => state.run,
    pause: () => { state.paused += 1; state.run = state.run && { ...state.run, paused: true }; },
    resume: () => { state.resumed += 1; state.run = state.run && { ...state.run, paused: false }; },
    stop: () => { state.stopped += 1; state.run = null; },
  });
  return { panel, state };
}

test('the box is built from the game\'s own parts, and every piece sits inside it', () => {
  assert.equal(group.groupId, GROUP_ID);
  assert.equal(new Set(group.widgets.map((widget) => widget.uid)).size, group.widgets.length, 'no component built twice');
  for (const widget of group.widgets.slice(1)) {
    const component = widget.uid & 0xffff;
    assert.ok(widget.rawX >= 0 && widget.rawX + widget.rawWidth <= BOX.width, `${component} inside the box across`);
    assert.ok(widget.rawY >= 0 && widget.rawY + widget.rawHeight <= BOX.height + 2, `${component} inside the box down`);
  }
  // The client draws by component number: the box's border and fill come before the text on it.
  const backgrounds = group.widgets.filter((widget) => widget.type === 3 && widget.color === 0x5d5447 || widget.color === 0x211b16);
  assert.ok(backgrounds.length >= 2);
  const lowestText = Math.min(...group.widgets.filter((widget) => widget.type === 4).map((widget) => widget.uid & 0xffff));
  assert.ok(Math.max(...backgrounds.map((widget) => widget.uid & 0xffff)) < lowestText, 'the box is painted under its words');
  // Stop and the roll-up are the only things the client may click.
  const clickable = group.widgets.filter((widget) => (widget.flags ?? 0) !== 0).map((widget) => widget.uid & 0xffff);
  assert.deepEqual(clickable.sort((a, b) => a - b), [MINIMISE, PAUSE, RESUME, CLOSE]);
  assert.deepEqual(byComponent.get(PAUSE).actions, ['Pause']);
  assert.deepEqual(byComponent.get(RESUME).actions, ['Resume']);
  assert.deepEqual(byComponent.get(CLOSE).actions, ['Stop auto-skill']);
  // Pause and Resume share one spot, so only one of them is ever up.
  assert.equal(byComponent.get(PAUSE).rawX, byComponent.get(RESUME).rawX);
  assert.equal(byComponent.get(PAUSE).rawY, byComponent.get(RESUME).rawY);
  // The close box is at the top right, as OSRS windows have one, with the roll-up beside it.
  assert.equal(byComponent.get(CLOSE).rawX + byComponent.get(CLOSE).rawWidth, BOX.width - 6);
  assert.ok(byComponent.get(MINIMISE).rawX < byComponent.get(CLOSE).rawX);
  // Each skill's own icon, on each of the three rows.
  for (let row = 0; row < 3; row++) {
    const sprites = Array.from({ length: SKILL_ICON_SLOTS }, (_, slot) => byComponent.get(SKILL_ICON + row * SKILL_ICON_SLOTS + slot).spriteId);
    assert.ok(sprites.includes(WOODCUTTING_ICON) && sprites.includes(MINING_ICON), `row ${row} has the stats tab's icons`);
    assert.equal(new Set(sprites).size, sprites.length, `row ${row} has one icon a skill`);
  }
});

test('the panel hangs off the gameframe\'s overlay pane, not a slot the game or the plugin already uses', () => {
  assert.equal(OVERLAY_TARGET, (161 << 16) | 8);
  // The orbs (and so the auto-skill and bank orbs), the XP counter, the chat, the tabs and the plugin's own windows
  // all hang off other children, so raising the panel displaces none of them.
  const taken = new Set([
    STORE_ORB_SLOT, (ORBS_GROUP << 16) | 0, (161 << 16) | 16, (161 << 16) | 18, (161 << 16) | 9,
    (161 << 16) | 93, (161 << 16) | 96, (161 << 16) | 33, (161 << 16) | 79, (161 << 16) | 2,
  ]);
  assert.ok(!taken.has(OVERLAY_TARGET));
  assert.notEqual(GROUP_ID, WINDOW_GROUP);
});

test('a run puts the panel up and fills it in; its numbers are the run\'s own', () => {
  const { panel } = panelFor();
  const player = standIn();
  panel.render(player);
  assert.deepEqual(player.sent.mounts, [{ targetUid: OVERLAY_TARGET, groupId: GROUP_ID, type: 1 }]);
  assert.equal(player.sent.text.get(TITLE), 'Autopilot');
  assert.equal(player.sent.text.get(DOING), 'Chopping yew trees');
  assert.equal(player.sent.text.get(WHERE), "at Seers' Village");
  assert.equal(player.sent.text.get(TIME), '1:23:45');
  assert.equal(player.sent.text.get(DONE_LABEL), 'Done');
  assert.match(player.sent.text.get(DONE), /^148 .*712\/hr/);
  assert.equal(player.sent.text.get(SKILL_NAME), 'Woodcutting');
  assert.match(player.sent.text.get(SKILL_XP), /^25.3k xp .*121k\/hr/);
  assert.match(player.sent.text.get(LOOT), /^34 .*12.4k gp/);
  // Woodcutting's own icon on the first row, and no other.
  const lit = Array.from({ length: SKILL_ICON_SLOTS }, (_, slot) => slot)
    .filter((slot) => player.sent.shown.get(SKILL_ICON + slot) === true);
  assert.equal(lit.length, 1);
  assert.equal(byComponent.get(SKILL_ICON + lit[0]).spriteId, WOODCUTTING_ICON);
  // The rows no skill fills stay empty.
  assert.equal(player.sent.shown.get(SKILL_NAME + 1), false);
  assert.equal(player.sent.shown.get(SKILL_NAME + 2), false);
});

test('the box is only as tall as the run needs', () => {
  const state = { run: { ...run }, stopped: 0 };
  const { panel } = panelFor(state);
  const player = standIn();
  panel.render(player);
  const shownBox = (sent) => [1, 2, 3, 4].filter((rows) => sent.shown.get(rows) === true);
  assert.deepEqual(shownBox(player.sent), [2], 'one skill: the one-row box');
  const buttonAtOne = player.sent.spot.get(PAUSE);
  state.run = { ...run, xp: [run.xp[0], { skill: 'Firemaking', gained: 400, perHour: 900 }, { skill: 'Cooking', gained: 100, perHour: 200 }] };
  panel.render(player);
  assert.deepEqual(shownBox(player.sent), [4], 'three skills: the three-row box');
  assert.notEqual(player.sent.spot.get(PAUSE), buttonAtOne, 'the button and the loot line move down with it');
});

test('a second draw sends only what changed', () => {
  const state = { run: { ...run }, stopped: 0 };
  const { panel } = panelFor(state);
  const player = standIn();
  panel.render(player);
  player.sent.text.clear();
  panel.render(player);
  assert.equal(player.sent.text.size, 0, 'nothing moved, nothing sent');
  state.run = { ...run, seconds: run.seconds + 1, actions: 149 };
  panel.render(player);
  assert.deepEqual([...player.sent.text.keys()].sort((a, b) => a - b), [TIME, DONE]);
});

test('the button is Pause while it runs and Resume while it waits', () => {
  const { panel, state } = panelFor();
  const player = standIn();
  panel.render(player);
  assert.equal(player.sent.shown.get(PAUSE), true, 'Pause while it runs');
  assert.equal(player.sent.shown.get(RESUME), false);
  panel.onClick({ player, buttonId: (GROUP_ID << 16) | PAUSE });
  assert.equal(state.paused, 1);
  assert.equal(player.sent.shown.get(PAUSE), false, 'Resume in its place while it waits');
  assert.equal(player.sent.shown.get(RESUME), true);
  assert.deepEqual(player.sent.closes, [], 'a pause never takes the panel down');
  panel.onClick({ player, buttonId: (GROUP_ID << 16) | RESUME });
  assert.equal(state.resumed, 1);
  assert.equal(player.sent.shown.get(PAUSE), true);
  assert.equal(player.sent.shown.get(RESUME), false);
});

test('a paused run keeps its numbers, with the clock and the rates standing still', () => {
  const held = { ...run, title: 'Auto-skill: paused', paused: true, actionsPerHour: 712 };
  const { panel } = panelFor({ run: held, stopped: 0 });
  const player = standIn();
  panel.render(player);
  assert.equal(player.sent.text.get(TITLE), 'Auto-skill: paused', 'it says it is paused');
  assert.equal(player.sent.text.get(TIME), '1:23:45', 'the clock is where the pause left it');
  assert.match(player.sent.text.get(DONE), /^148 /, 'and so are the counts');
  assert.match(player.sent.text.get(LOOT), /^34 /);
  assert.equal(player.sent.shown.get(DOING), true, 'the panel stays up, in full');
});

test('the close box stops the run and takes the panel down', () => {
  const { panel, state } = panelFor();
  const player = standIn();
  panel.render(player);
  panel.onClick({ player, buttonId: (GROUP_ID << 16) | CLOSE });
  assert.equal(state.stopped, 1, 'the only full stop');
  assert.equal(state.paused, 0, 'not a pause');
  assert.deepEqual(player.sent.closes, [OVERLAY_TARGET]);
  // Nothing is left up: a draw with no run going on raises nothing.
  player.sent.mounts.length = 0;
  panel.render(player);
  assert.deepEqual(player.sent.mounts, []);
});

test('the run ending on its own takes the panel down', () => {
  const state = { run: { ...run }, stopped: 0 };
  const { panel } = panelFor(state);
  const player = standIn();
  panel.render(player);
  state.run = null;
  panel.render(player);
  assert.deepEqual(player.sent.closes, [OVERLAY_TARGET]);
});

test('[-] rolls it up to its title bar, the button still on it', () => {
  const { panel } = panelFor();
  const player = standIn();
  panel.render(player);
  const open = player.sent.spot.get(PAUSE);
  panel.onClick({ player, buttonId: (GROUP_ID << 16) | MINIMISE });
  assert.equal(player.getAttribute(COLLAPSED_ATTRIBUTE), true);
  assert.equal(player.sent.text.get(MINIMISE + 1), '+');
  assert.equal(player.sent.shown.get(DOING), false, 'the body is away');
  assert.equal(player.sent.shown.get(LOOT), false);
  assert.equal(player.sent.shown.get(SKILL_NAME), false);
  assert.deepEqual(
    Array.from({ length: SKILL_ICON_SLOTS }, (_, slot) => slot).filter((slot) => player.sent.shown.get(SKILL_ICON + slot) === true),
    [], 'the skill icon comes down with it');
  assert.equal(player.sent.shown.get(TITLE) ?? true, true, 'the title bar stays');
  assert.notEqual(player.sent.spot.get(PAUSE), open, 'the button moved up beside the title');
  assert.equal(player.sent.shown.get(PAUSE), true, 'and is still there to click');
  assert.equal(player.sent.shown.get(CLOSE) ?? true, true, 'the close box stays too');
  panel.onClick({ player, buttonId: (GROUP_ID << 16) | MINIMISE });
  assert.equal(player.sent.text.get(MINIMISE + 1), '-');
  assert.equal(player.sent.shown.get(DOING), true);
  assert.equal(player.sent.spot.get(PAUSE), open);
});

test('an overlay of the game\'s own taking the pane is never closed by us', () => {
  const { panel } = panelFor();
  const player = standIn();
  panel.render(player);
  player.evict(58); // a minigame's own overlay HUD
  panel.hide(player);
  assert.deepEqual(player.sent.closes, [], 'we close only our own mount');
});

test('a line too wide for the box is cut at a word, so nothing runs past its edge', () => {
  assert.equal(fit('Mining copper rocks'), 'Mining copper rocks');
  assert.equal(fit('Pickpocketing men and fighting cows'), 'Pickpocketing men and...');
  assert.equal(fit('Supercalifragilisticexpialidociousness'), 'Supercalifragilisticexpialido...');
  const { panel } = panelFor({ run: { ...run, doing: 'Pickpocketing men and fighting cows' }, stopped: 0 });
  const player = standIn();
  panel.render(player);
  assert.equal(player.sent.text.get(DOING), 'Pickpocketing men and...');
});

test('the clock and the short numbers read as the game\'s do', () => {
  assert.equal(clock(0), '0:00');
  assert.equal(clock(7), '0:07');
  assert.equal(clock(125), '2:05');
  assert.equal(clock(5025), '1:23:45');
  assert.equal(compact(0), '0');
  assert.equal(compact(148), '148');
  assert.equal(compact(1250), '1.3k');
  assert.equal(compact(25320), '25.3k');
  assert.equal(compact(121000), '121k');
  assert.equal(compact(2500000), '2.5m');
});

test('a run with nothing picked up yet says so, and rates wait for a run to reckon them from', () => {
  const state = { run: { ...run, actionsPerHour: null, xp: [{ skill: 'Mining', gained: 70, perHour: null }], loot: { items: 0, worth: 0 } }, stopped: 0 };
  const { panel } = panelFor(state);
  const player = standIn();
  panel.render(player);
  assert.equal(player.sent.text.get(DONE), '148');
  assert.equal(player.sent.text.get(SKILL_XP), '70 xp');
  assert.equal(player.sent.text.get(LOOT), 'nothing yet');
});


test('Slayer shows enemies Left without a completed-action rate and restores Done for other runs', () => {
  const state = { run: { ...run, slayerRemaining: 52 }, stopped: 0 };
  const { panel } = panelFor(state), player = standIn();
  panel.render(player);
  assert.equal(player.sent.text.get(DONE_LABEL), 'Enemies left');
  assert.equal(player.sent.text.get(DONE), '52');
  player.sent.text.clear();
  state.run = { ...state.run, slayerRemaining: 51 };
  panel.render(player);
  assert.deepEqual([...player.sent.text], [[DONE, '51']], 'only the changed remaining count is sent');
  state.run = { ...state.run, slayerRemaining: 0, doing: 'Returning to Turael' };
  panel.render(player);
  assert.equal(player.sent.text.get(DONE), '0');
  state.run = { ...state.run, slayerRemaining: -2, paused: true };
  panel.render(player);
  assert.equal(player.sent.text.get(DONE), '0', 'remaining enemies cannot be negative');
  state.run = { ...run };
  panel.render(player);
  assert.equal(player.sent.text.get(DONE_LABEL), 'Done');
  assert.match(player.sent.text.get(DONE), /^148 .*712\/hr/);
});

// Reuse the established offline driver fixture, without executing its independent tests.
function slayerPanelFixture() {
  const { readFileSync } = require('node:fs');
  const { createRequire } = require('node:module');
  const { join } = require('node:path');
  const { runInNewContext } = require('node:vm');
  const filename = join(__dirname, 'autoskill-slayer.test.cjs');
  const source = readFileSync(filename, 'utf8').split('test("Slayer skips')[0];
  const fixture = { exports: {} };
  runInNewContext(source + '\nmodule.exports = slayerHarness;', {
    require: createRequire(filename), module: fixture, __dirname, console, setImmediate,
  });
  return fixture.exports();
}

test('the real Slayer summary follows assignment count while active and paused, not kills recorded by the run', async () => {
  const h = slayerPanelFixture();
  assert.equal(h.driver.start(h.player, h.plan), null); await h.advance(4);
  const first = h.driver.summary(h.player);
  assert.equal(first.slayerRemaining, 10);
  h.state.task = { ...h.state.task, count: 7 };
  assert.equal(h.driver.summary(h.player).slayerRemaining, 7);
  assert.equal(h.driver.summary(h.player).actions, first.actions, 'task credit and run actions are independent');
  assert.equal(h.driver.pause(h.player), true);
  const paused = h.driver.summary(h.player);
  h.state.task = { ...h.state.task, count: 5 };
  assert.equal(h.driver.summary(h.player).slayerRemaining, 5, 'manual task progress updates while paused');
  assert.equal(h.driver.summary(h.player).seconds, paused.seconds, 'the paused clock stays frozen');
  h.state.task = { ...h.state.task, count: -1 };
  assert.equal(h.driver.summary(h.player).slayerRemaining, 0);
  h.emit('slayer:task-assigned', { player: h.player });
  h.state.task = { ...h.state.task, count: 200 };
  assert.equal(h.driver.summary(h.player).slayerRemaining, 0, 'the old run never displays a replacement assignment count');
  h.driver.cancel(h.player);
});

test('the completed Slayer bank trip and its paused summary keep zero enemies left', async () => {
  const h = slayerPanelFixture();
  assert.equal(h.driver.start(h.player, h.plan), null); await h.advance(4);
  h.state.task = null; h.state.active = false;
  h.emit('slayer:task-completed', { player: h.player, master: 1 });
  assert.equal(h.driver.summary(h.player).slayerRemaining, 0);
  h.driver.pause(h.player);
  assert.equal(h.driver.summary(h.player).slayerRemaining, 0);
  h.driver.cancel(h.player);

  const banking = slayerPanelFixture();
  assert.equal(banking.driver.start(banking.player, banking.plan), null); await banking.advance(4);
  const bank = { key: 'bank:25,0,0', label: 'Bank', at: { x: 25, y: 0, z: 0 }, bankers: [],
    booths: [{ id: 25, x: 25, y: 0, z: 0 }] };
  banking.state.banksAt = () => [bank];
  let observedBank = false, observedRoute = false;
  banking.state.onPacket = packet => {
    if (packet.type === 'object_option' && packet.action === 'Bank') {
      banking.state.bankOpen = true;
      observedBank = true;
      assert.equal(banking.driver.summary(banking.player).slayerRemaining, 0);
    }
    if (packet.type === 'interface_close') banking.state.bankOpen = false;
  };
  banking.state.onBankPlan = () => {
    observedRoute = true;
    assert.equal(banking.driver.summary(banking.player).slayerRemaining, 0);
  };
  banking.state.task = null; banking.state.active = false;
  banking.emit('slayer:task-completed', { player: banking.player, master: 1 });
  await banking.advance(8);
  assert.equal(observedBank, true);
  assert.equal(observedRoute, true);
  assert.equal(banking.player.getLocation().getX(), 25);
  assert.equal(banking.driver.summary(banking.player), null, 'the panel disappears after banking');
});
