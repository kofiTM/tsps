/**
 * ::admin - the admin tools window. One window for working on a player: pick a target (Players,
 * Find player, Use self), then teleport them, edit their skills, quests, rank, inventory,
 * equipment and bank, apply cheats, or spawn NPCs and items. Everything acts on the target,
 * except spawning, which happens around the admin.
 *
 * The window is the client's (client/game/plugins/adminpanel, drawn like ::watchdogs); this
 * plugin sends it each view over the "admin-panel" plugin-message channel and answers what is
 * clicked there. Each tab is a view in adminpanel/ that lists rows and the actions on them.
 *
 * Client -> server: tab, select, action, move, move-tab, bank-tab, preset, wide, find, self,
 * search, pick, answer, teleport-to, close. Server -> client: view, results, prompt, closed.
 */
const Layout = require("./adminpanel/Layout.AdminPanel");
const Players = require("./adminpanel/Players.AdminPanel");
const Teleports = require("./adminpanel/Teleports.AdminPanel");
const Editor = require("./adminpanel/Editor.AdminPanel");
const Containers = require("./adminpanel/Containers.AdminPanel");
const Cheats = require("./adminpanel/Cheats.AdminPanel");
const Spawn = require("./adminpanel/Spawn.AdminPanel");
const Search = require("./adminpanel/Search.AdminPanel");

const CHANNEL = "admin-panel";
const COMMAND = "admin";

const VIEWS = [
  Players.VIEW, Teleports.VIEW, ...Editor.VIEWS,
  Containers.INVENTORY, Containers.EQUIPMENT, Containers.BANK, Containers.ADD_ITEM,
  Cheats.VIEW, Spawn.NPCS, Spawn.ITEMS,
];
const VIEW_BY_KEY = new Map(VIEWS.map((view) => [view.key, view]));

let pluginApi;
let core;
const states = new WeakMap();

function stateOf(admin) {
  let state = states.get(admin);
  if (!state) {
    state = {
      open: false, target: admin, view: "players", rows: new Map(), selected: undefined, expanded: new Set(),
      addTo: null, npcs: [], bankTab: 0, prompt: null, promptSeq: 0,
    };
    states.set(admin, state);
  }
  return state;
}

const allowed = (admin) => core.PluginManager.playerHasCommandRights(admin, COMMAND);
const rankOf = (player) => player?.getRights?.()?.getId?.() ?? 0;

/** A plugin message carries at most 16 KB (ClientProtocol MAX_PLUGIN_MESSAGE_BYTES), with room to spare here. */
const MESSAGE_BYTES = 12000;
// Escaping can double a chunk's text inside its message, so a chunk holds half the budget.
const CHUNK_CHARS = 5000;
let chunkIds = 0;

/**
 * Sends one message, or a big one (the players list, the teleports) as numbered chunks of its
 * JSON that the client joins back together before reading.
 */
function send(admin, data) {
  const session = admin.getSession?.();
  if (!session?.sendClientPacket) return;
  const text = JSON.stringify(data);
  if (Buffer.byteLength(text, "utf8") <= MESSAGE_BYTES) {
    session.sendClientPacket(core.encodePluginMessage(CHANNEL, data));
    return;
  }
  const id = ++chunkIds;
  const count = Math.ceil(text.length / CHUNK_CHARS);
  for (let index = 0; index < count; index++) {
    const part = text.slice(index * CHUNK_CHARS, (index + 1) * CHUNK_CHARS);
    session.sendClientPacket(core.encodePluginMessage(CHANNEL, { type: "chunk", id, index, count, text: part }));
  }
}

function isOnline(player) {
  let found = false;
  core.World.getPlayers().forEach((candidate) => { if (candidate === player) found = true; });
  return found;
}

/** The target, or the admin again once the target has logged out. */
function targetOf(admin) {
  const state = stateOf(admin);
  if (state.target !== admin && (!state.target || !isOnline(state.target))) {
    state.target = admin;
    say(admin, "Your target logged out; editing yourself again.");
  }
  return state.target;
}

/** Staff may edit themselves, anyone of a lower rank, or anyone at all as a developer. */
function canEdit(admin, target) {
  return target === admin || rankOf(admin) > rankOf(target) || rankOf(admin) === core.PlayerRights.DEVELOPER.getId();
}

function say(admin, text) {
  admin.sendMessage(`[Admin] ${text}`);
}

/** Asks in the window; the answer comes back as "answer" and is checked against the rights again. */
function ask(admin, kind, title, then) {
  const state = stateOf(admin);
  const id = ++state.promptSeq;
  state.prompt = { id, kind, then };
  send(admin, { type: "prompt", id, kind, title });
}

function setTarget(admin, player) {
  if (!canEdit(admin, player)) {
    say(admin, `You can't edit ${player.getDisplayName()}: their rank is not below yours.`);
    return false;
  }
  stateOf(admin).target = player;
  say(admin, `Now editing ${player.getDisplayName()}.`);
  return true;
}

/** What a view's code gets: who is acting on whom, and the window's helpers. */
function contextFor(admin) {
  const state = stateOf(admin);
  const target = targetOf(admin);
  return {
    api: pluginApi, core, admin, target, state,
    targetName: target.getDisplayName?.() ?? target.getUsername?.() ?? "player",
    say: (text) => say(admin, text),
    refresh: () => render(admin),
    open: (key) => openView(admin, key),
    setTarget: (player) => setTarget(admin, player),
    canEdit: (player) => canEdit(admin, player),
    askAmount: (title, then) => ask(admin, "number", title, then),
    askText: (title, then) => ask(admin, "text", title, then),
    save: (player, reason) => pluginApi.emitCustomEvent("persistence:save", { player, reason: `admin-${reason}` }),
  };
}

/** A row as the client sees it: actions become their labels; server-only fields stay here. */
function clientRow(row) {
  const { actions, toggle, select, data, ...rest } = row;
  return { ...rest, ...(toggle ? { toggle: true } : {}), actions: (actions ?? []).map((action) => action.label) };
}

/** Sends the open view. */
function render(admin) {
  const state = stateOf(admin);
  if (!state.open) return;
  const view = VIEW_BY_KEY.get(state.view);
  const context = contextFor(admin);
  const rows = view.rows ? view.rows(context) ?? [] : [];
  state.rows = new Map(rows.filter((row) => !row.header).map((row) => [row.id, row]));
  const mainTab = view.tab;
  const parent = view.parent?.(context) ?? view.key;
  send(admin, {
    type: "view", view: view.key, layout: view.layout, tab: mainTab,
    tabs: Layout.MAIN_TABS.map(([label]) => label),
    subs: (Layout.SUB_TABS[mainTab] ?? []).map(([label, key]) => [label, key, key === parent]),
    title: view.spawns ? `Spawning as: ${admin.getDisplayName()}` : `Target: ${context.targetName}`,
    topHint: view.topHint?.(context) ?? "",
    hint: view.hint ?? "Select an entry to see its preview and actions.",
    wide: view.wide?.(context) ? { label: view.wide(context).label, at: view.wide(context).at } : null,
    rows: rows.map(clientRow),
    extra: view.extra?.(context) ?? {},
  });
}

function openView(admin, key) {
  const view = VIEW_BY_KEY.get(key);
  if (!view) return;
  const state = stateOf(admin);
  state.view = key;
  state.selected = undefined;
  render(admin);
}

function open({ player, parts = [] }) {
  const state = stateOf(player);
  state.open = true;
  const wanted = String(parts[1] ?? "").toLowerCase();
  const named = wanted && VIEWS.find((view) => view.key === wanted || (wanted.length >= 3 && view.key.startsWith(wanted)));
  const last = VIEW_BY_KEY.get(state.view);
  openView(player, named?.key ?? (last && !last.search ? state.view : "players"));
  return true;
}

const viewOf = (admin) => VIEW_BY_KEY.get(stateOf(admin).view);
const rowOf = (admin, id) => stateOf(admin).rows.get(Number(id));

const HANDLERS = {
  tab(admin, { view }) {
    if (VIEW_BY_KEY.has(view)) openView(admin, view);
  },
  select(admin, { id }) {
    const row = rowOf(admin, id);
    if (!row) return;
    const state = stateOf(admin);
    if (row.toggle) {
      if (state.expanded.has(row.toggle)) state.expanded.delete(row.toggle);
      else state.expanded.add(row.toggle);
      render(admin);
      return;
    }
    state.selected = row.id;
    row.select?.(contextFor(admin));
  },
  action(admin, { id, index }) {
    rowOf(admin, id)?.actions?.[Number(index)]?.run(contextFor(admin));
  },
  move(admin, { from, to }) {
    const source = rowOf(admin, from);
    const target = rowOf(admin, to);
    if (source && target && source !== target) viewOf(admin).drop?.(contextFor(admin), source, target);
  },
  "move-tab"(admin, { from, tab }) {
    const source = rowOf(admin, from);
    if (source) viewOf(admin).dropOnTab?.(contextFor(admin), source, Number(tab));
  },
  "bank-tab"(admin, { tab }) {
    viewOf(admin).openTab?.(contextFor(admin), Number(tab));
  },
  preset(admin, { index }) {
    viewOf(admin).preset?.(contextFor(admin), Number(index));
  },
  wide(admin) {
    const context = contextFor(admin);
    viewOf(admin).wide?.(context)?.run(context);
  },
  find(admin) {
    ask(admin, "text", "Enter the name of an online player:", (name) => {
      const found = Players.findOnline(core, name);
      if (!found) say(admin, `No online player matches "${name}".`);
      else if (setTarget(admin, found)) render(admin);
    });
  },
  self(admin) {
    setTarget(admin, admin);
    render(admin);
  },
  search(admin, { query }) {
    const view = viewOf(admin);
    if (!view.search) return;
    send(admin, { type: "results", query: String(query ?? ""), ...Search.find(view.search, String(query ?? "")) });
  },
  pick(admin, { id, index }) {
    const view = viewOf(admin);
    if (view.search) view.pick(contextFor(admin), Number(id), Number(index));
  },
  answer(admin, { prompt, value }) {
    const state = stateOf(admin);
    const pending = state.prompt;
    if (!pending || pending.id !== prompt) return;
    state.prompt = null;
    if (pending.kind === "number") {
      const amount = Math.floor(Number(value));
      if (Number.isFinite(amount)) pending.then(amount);
    } else {
      pending.then(String(value ?? "").trim());
    }
  },
  /** A destination from the client's own list (the bundled Shortest Path teleports): checked here. */
  "teleport-to"(admin, { x, y, z, name }) {
    Teleports.teleportTo(contextFor(admin), [x, y, z].map(Number), String(name ?? "").slice(0, 80));
  },
  close(admin) {
    const state = stateOf(admin);
    state.open = false;
    state.prompt = null;
  },
};

/** "network:plugin-message" on our channel: only while the window is open, only with the rank. */
function onMessage(event) {
  if (event?.channel !== CHANNEL) return;
  event.handled = true;
  const admin = event.player;
  const data = event.data ?? {};
  const state = stateOf(admin);
  if (!state.open) return;
  if (!allowed(admin)) {
    state.open = false;
    send(admin, { type: "closed" });
    return;
  }
  HANDLERS[data.type]?.(admin, data);
}

/** Temporary NPCs go when the admin who spawned them logs out. */
function onLogout({ player }) {
  const state = states.get(player);
  if (state?.npcs?.length) Spawn.clearNpcs({ core, state, say: () => {} });
}

module.exports = {
  name: "AdminPanel",
  description: "Adds ::admin, a staff window to pick a player and teleport, edit, cheat for and spawn around them.",
  register(api) {
    pluginApi = api;
    core = api.core;
    Search.init(api);
    api.registerCommand(COMMAND, open, core?.PlayerRights?.ADMINISTRATOR, "Open the admin tools window (optional view: players, teleports, skills, bank...)");
    api.onCustomEvent("network:plugin-message", onMessage);
    api.onPlayerLogout?.(onLogout);
  },
  _test: { CHANNEL, VIEW_BY_KEY, stateOf, canEdit, clientRow },
};
