// Run after `yarn build`: node --test tests/admin-panel.test.cjs
// ::admin: the views the server sends the client's window ("admin-panel" plugin messages) and the
// actions behind its buttons (levels, quantities, ranks, teleports, modes, spawns), on stand-in players.
const assert = require("node:assert/strict");
const { test, before } = require("node:test");
const path = require("node:path");

const { Server } = require("../dist/Server");
Server.installProductionPathResolver();

const { CachePipeline } = require("../dist/game/cache/CachePipeline");
const { RegionManager } = require("../dist/game/collision/RegionManager");
const { PluginManager } = require("../dist/plugins/PluginManager");
const AdminPanel = require("../plugins/interface/AdminPanel.plugin");
const TeleportInterface = require("../plugins/interface/TeleportInterface.plugin");
const Teleports = require("../plugins/interface/adminpanel/Teleports.AdminPanel");

const { CHANNEL, stateOf } = AdminPanel._test;
const commands = new Map();
const events = new Map();
const online = [];
let core;

function on(name, handler) {
  if (!events.has(name)) events.set(name, []);
  events.get(name).push(handler);
}
const emit = (name, request) => (events.get(name) ?? []).forEach((handler) => handler(request));

before(async () => {
  await CachePipeline.initialize(path.resolve(__dirname, ".."));
  RegionManager.init();
  core = {
    ...PluginManager.getCoreApi(),
    World: { getPlayers: () => ({ forEach: (fn) => online.forEach(fn) }), getNpcs: () => ({ add: () => true }), getRemoveNPCQueue: () => [] },
    PluginManager: { playerHasCommandRights: (player) => player.rank >= 2 },
    WeaponInterfaceManager: { assign() {} },
    CombatSpecial: { updateBar() {} },
    TeleportHandler: { checkReqs: () => true, teleport() {} },
    // The real limit (ClientProtocol MAX_PLUGIN_MESSAGE_BYTES): the panel must stay under it.
    encodePluginMessage: (channel, data) => {
      if (Buffer.byteLength(JSON.stringify({ channel, data }), "utf8") > 16384) throw new Error("Plugin message is too large");
      return { channel, data };
    },
  };
  const api = {
    core,
    registerCustomInterface() {},
    registerContentEndpoint() {},
    registerCommand: (name, handler, rank) => commands.set(name, { handler, rank }),
    onInterfaceActionButton() {},
    onCustomEvent: on,
    onPlayerLogout() {},
    persistAttribute() {},
    emitCustomEvent: emit,
  };
  AdminPanel.register(api);
  TeleportInterface.register(api);
  on("quest:admin-list", (request) => { request.quests = [{ key: "xmarks", name: "X Marks the Spot", stage: 0, completion: 6, state: "not started" }]; });
  on("quest:admin-set", (request) => { request.player.quest = request.action; request.result = "X Marks the Spot: done."; });
  on("admin:modes", (request) => { request.modes = { noclip: request.player.noclip === true, "infinite-runes": request.player.runes === true }; });
  on("admin:set-mode", (request) => {
    if (request.mode === "noclip") request.player.noclip = request.on;
    if (request.mode === "infinite-runes") request.player.runes = request.on;
    request.applied = true;
  });
});

/** A container of `size` slots: as much of ItemContainer as the panel uses. */
function container(size, stackAll = false) {
  const items = Array.from({ length: size }, () => null);
  const stackable = (id) => stackAll || core.ItemDefinition.forId(id)?.isStackable?.();
  const self = {
    items,
    getItems: () => items,
    getAmount: (id) => items.reduce((sum, item) => sum + (item?.getId() === id ? item.getAmount() : 0), 0),
    getAddableAmount: (item) => item.getAmount(),
    add(item) {
      const at = items.findIndex((slot) => slot?.getId() === item.getId());
      if (at >= 0 && stackable(item.getId())) items[at] = new core.Item(item.getId(), items[at].getAmount() + item.getAmount());
      else if (stackable(item.getId())) items[items.indexOf(null)] = new core.Item(item.getId(), item.getAmount());
      else for (let n = 0; n < item.getAmount(); n++) items[items.indexOf(null)] = new core.Item(item.getId(), 1);
      return self;
    },
    delete(id, amount) {
      let left = amount;
      for (let slot = 0; slot < items.length && left > 0; slot++) {
        const item = items[slot];
        if (item?.getId() !== id) continue;
        const taken = Math.min(left, item.getAmount());
        items[slot] = item.getAmount() - taken > 0 ? new core.Item(id, item.getAmount() - taken) : null;
        left -= taken;
      }
      return self;
    },
    deleteAtSlot(slot) { items[slot] = null; return self; },
    swap(a, b) { [items[a], items[b]] = [items[b], items[a]]; return self; },
    setItem(slot, item) { items[slot] = item.getId() > 0 ? item : null; return self; },
    refreshItems: () => self,
    open() { self.opened = true; },
  };
  return self;
}

function player(name, rank = 4) {
  const sent = [];
  const chunks = new Map();
  const messages = [];
  // As the client does: chunks are joined back into the message they came from.
  const receive = (data) => {
    if (data.type !== "chunk") return sent.push(data);
    const parts = chunks.get(data.id) ?? [];
    parts[data.index] = data.text;
    chunks.set(data.id, parts);
    if (parts.filter((part) => part !== undefined).length === data.count) sent.push(JSON.parse(parts.join("")));
  };
  const levels = new Map();
  const skills = {
    getCurrentLevel: (skill) => levels.get(skill)?.current ?? (skill === core.Skill.HITPOINTS ? 10 : 1),
    getMaxLevel: (skill) => levels.get(skill)?.max ?? (skill === core.Skill.HITPOINTS ? 10 : 1),
    getExperience: () => 0,
    getCombatLevel: () => 3,
    setCurrentLevels(skill, level) { levels.set(skill, { ...(levels.get(skill) ?? {}), current: level }); return this; },
    setCurrentLevel(skill, level) { levels.set(skill, { ...(levels.get(skill) ?? {}), current: level }); return this; },
    setMaxLevel(skill, level) { levels.set(skill, { ...(levels.get(skill) ?? {}), max: level }); return this; },
    setExperience() { return this; },
  };
  let rights = core.PlayerRights.fromId(rank);
  const location = new core.Location(3222, 3218, 0);
  const self = {
    name, sent, messages,
    inventory: container(28), equipment: container(14), banks: Array.from({ length: 11 }, () => container(800, true)),
    get rank() { return rights.getId(); },
    getUsername: () => name, getDisplayName: () => name,
    getRights: () => rights, setRights: (value) => { rights = value; },
    getLocation: () => location,
    moveTo(to) { self.movedTo = [to.getX(), to.getY(), to.getZ()]; },
    getSession: () => ({ sendClientPacket: (packet) => receive(packet.data) }),
    getPacketSender: () => ({ sendRunEnergy() { return this; } }),
    sendMessage: (message) => messages.push(message),
    getSkillManager: () => skills,
    getInventory: () => self.inventory, getEquipment: () => self.equipment,
    getBank: (tab) => self.banks[tab], getCurrentBankTab: () => 0,
    getUpdateFlag: () => ({ flag() {} }),
    getSpellbook: () => core.MagicSpellbook.NORMAL,
    getRunEnergy: () => 100, setRunEnergy() {}, getSpecialPercentage: () => 100, setSpecialPercentage() {},
    setPoisonDamage() {}, getCombat: () => ({ reset() {} }),
    getPrivateArea: () => null,
  };
  online.push(self);
  return self;
}

const message = (who, data) => emit("network:plugin-message", { player: who, channel: CHANNEL, data });
const last = (who, type) => [...who.sent].reverse().find((data) => data.type === type);
const view = (who) => last(who, "view");
const row = (who, match) => view(who).rows.find(match);
const open = (who, name = "") => commands.get("admin").handler({ player: who, parts: ["admin", ...(name ? [name] : [])] });
const answer = (who, value) => message(who, { type: "answer", prompt: last(who, "prompt").id, value });

test("::admin is for administrators and up, and leaves ::wd to the Watchdog", () => {
  assert.equal(commands.get("admin").rank, core.PlayerRights.ADMINISTRATOR);
  assert.equal(commands.has("wd"), false);
});

test("::admin opens on Players: everyone online, with Edit player / Go to / Bring here", () => {
  const admin = player("Admin");
  const other = player("Zezima", 0);
  // A busy world: hundreds online is far past one plugin message, so the view comes in chunks.
  for (let n = 0; n < 420; n++) player(`Bot number ${n}`, 0);
  open(admin);
  const sent = view(admin);
  assert.equal(sent.view, "players");
  assert.equal(sent.title, "Target: Admin");
  assert.deepEqual(sent.tabs, ["Players", "Teleports", "Player editor", "Cheats", "Spawn"]);
  const zezima = row(admin, (candidate) => candidate.name === "Zezima");
  assert.deepEqual(zezima.actions, ["Edit player", "Go to", "Bring here"]);
  assert.ok(sent.rows.length > 420, "every player, past the 16 KB message limit");
  message(admin, { type: "action", id: zezima.id, index: 0 });
  assert.equal(stateOf(admin).target, other);
  assert.equal(view(admin).title, "Target: Zezima");
  message(admin, { type: "action", id: zezima.id, index: 2 });
  assert.deepEqual(other.movedTo, [3222, 3218, 0]);
  message(admin, { type: "self" });
  assert.equal(stateOf(admin).target, admin);
});

test("nothing happens for a closed window or without the rank", () => {
  const sneaky = player("Sneaky", 0);
  message(sneaky, { type: "tab", view: "skills" });
  assert.equal(sneaky.sent.length, 0);
  stateOf(sneaky).open = true;
  message(sneaky, { type: "tab", view: "skills" });
  assert.equal(last(sneaky, "closed")?.type, "closed");
  assert.equal(last(sneaky, "view"), undefined);
});

test("a staff member can't target someone of their own rank or above, unless a developer", () => {
  const admin = player("Admin2", 2);
  const owner = player("Owner", 3);
  open(admin);
  message(admin, { type: "find" });
  answer(admin, "own");
  assert.equal(stateOf(admin).target, admin);
  assert.match(admin.messages.at(-1), /rank is not below yours/);
  const dev = player("Dev", 4);
  open(dev);
  message(dev, { type: "find" });
  answer(dev, "Owner");
  assert.equal(stateOf(dev).target, owner);
});

test("Teleports: the server's destinations in a section, a click moves the target; any tile from the client's list", () => {
  const admin = player("Teleporter");
  open(admin, "teleports");
  const sent = view(admin);
  assert.equal(sent.layout, "tree");
  assert.equal(sent.topHint, "Click a destination to teleport");
  assert.equal(sent.wide.label, "Enter coordinates");
  const section = sent.rows.find((candidate) => candidate.toggle && candidate.depth === 0);
  assert.equal(section.name, "Server destinations");
  assert.ok(sent.rows.filter((candidate) => candidate.searchOnly).length > 200, "closed sections are still searchable");
  message(admin, { type: "select", id: section.id });
  assert.equal(row(admin, (candidate) => candidate.id === section.id).open, true);
  const group = row(admin, (candidate) => candidate.toggle && candidate.depth === 1);
  message(admin, { type: "select", id: group.id });
  const destination = row(admin, (candidate) => !candidate.toggle && !candidate.searchOnly);
  message(admin, { type: "select", id: destination.id });
  assert.ok(Array.isArray(admin.movedTo), "moved on click");
  message(admin, { type: "teleport-to", name: "Varrock Teleport", x: 3213, y: 3424, z: 0 });
  assert.deepEqual(admin.movedTo, [3213, 3424, 0]);
  message(admin, { type: "teleport-to", name: "Nowhere", x: 99999, y: 1, z: 0 });
  assert.deepEqual(admin.movedTo, [3213, 3424, 0], "off the map is refused");
  message(admin, { type: "wide" });
  answer(admin, "3087 3496 0");
  assert.deepEqual(admin.movedTo, [3087, 3496, 0]);
  assert.equal(Teleports.parseCoordinates("1,2,9"), null);
});

test("Skills: the stats-tab grid; set, step and presets", () => {
  const admin = player("Skiller");
  open(admin, "skills");
  const sent = view(admin);
  assert.equal(sent.layout, "skills");
  assert.equal(sent.rows.length, 24);
  assert.equal(sent.rows[0].name, "Attack");
  assert.equal(sent.rows[0].stat, 0);
  assert.deepEqual(sent.extra.presets, ["Max all", "Max combat", "Reset all", "Restore"]);
  const attack = sent.rows[0];
  message(admin, { type: "action", id: attack.id, index: 0 });
  answer(admin, "82");
  assert.equal(admin.getSkillManager().getMaxLevel(core.Skill.ATTACK), 82);
  message(admin, { type: "action", id: attack.id, index: 2 });
  assert.equal(admin.getSkillManager().getMaxLevel(core.Skill.ATTACK), 83);
  message(admin, { type: "preset", index: 1 });
  assert.equal(admin.getSkillManager().getMaxLevel(core.Skill.HITPOINTS), 99);
  assert.equal(admin.getSkillManager().getMaxLevel(core.Skill.FISHING), 1);
  message(admin, { type: "preset", index: 2 });
  assert.equal(admin.getSkillManager().getMaxLevel(core.Skill.HITPOINTS), 10);
});

test("Quests and Staff", () => {
  const dev = player("Questor");
  open(dev, "quests");
  message(dev, { type: "action", id: row(dev, (candidate) => candidate.name === "X Marks the Spot").id, index: 0 });
  assert.equal(dev.quest, "complete");
  const owner = player("Ranked", 3);
  const mod = player("Mod", 1);
  open(owner, "staff");
  assert.deepEqual(view(owner).rows.map((candidate) => candidate.name), ["Player", "Moderator", "Admin"], "only ranks below the owner's");
  stateOf(owner).target = mod;
  open(owner, "staff");
  message(owner, { type: "action", id: row(owner, (candidate) => candidate.name === "Admin").id, index: 0 });
  assert.equal(mod.rank, 2);
});

test("Inventory: quantities, remove stack and drag to move; Add item searches and adds", () => {
  const admin = player("Holder");
  admin.inventory.items[0] = new core.Item(995, 50000);
  admin.inventory.items[1] = new core.Item(4151, 1);
  open(admin, "inventory");
  assert.equal(view(admin).layout, "inventory");
  assert.equal(view(admin).rows.length, 28);
  const coins = row(admin, (candidate) => candidate.icon === 995);
  assert.equal(coins.amount, 50000);
  message(admin, { type: "action", id: coins.id, index: 0 });
  answer(admin, "250000");
  assert.equal(admin.inventory.getAmount(995), 250000);
  const whip = row(admin, (candidate) => candidate.icon === 4151);
  message(admin, { type: "move", from: whip.id, to: whip.id + 5 });
  assert.equal(admin.inventory.items[6].getId(), 4151);
  message(admin, { type: "action", id: row(admin, (candidate) => candidate.icon === 995).id, index: 3 });
  assert.equal(admin.inventory.getAmount(995), 0);
  message(admin, { type: "wide" });
  assert.equal(view(admin).layout, "search");
  message(admin, { type: "search", query: "rune scimitar" });
  const scimitar = last(admin, "results").rows.find((candidate) => candidate.name === "Rune scimitar");
  message(admin, { type: "pick", id: scimitar.id, index: 0 });
  assert.equal(admin.inventory.getAmount(scimitar.id), 1);
});

test("Equipment: the paperdoll; Add item wears it; Unequip stows it", () => {
  const admin = player("Wearer");
  open(admin, "equipment");
  const head = row(admin, (candidate) => candidate.name === "Head");
  assert.deepEqual([head.column, head.line, head.emptySprite], [1, 0, 156]);
  message(admin, { type: "wide" });
  message(admin, { type: "pick", id: 4151, index: 0 });
  assert.equal(admin.equipment.items[core.Equipment.WEAPON_SLOT].getId(), 4151);
  message(admin, { type: "wide" });
  assert.equal(view(admin).view, "equipment", "Back to slots");
  message(admin, { type: "action", id: row(admin, (candidate) => candidate.icon === 4151).id, index: 0 });
  assert.equal(admin.equipment.items[core.Equipment.WEAPON_SLOT], null);
  assert.equal(admin.inventory.getAmount(4151), 1);
});

test("Bank: tabs over the slots; Set quantity; drag onto New makes a tab", () => {
  const admin = player("Banker");
  admin.banks[0].items[0] = new core.Item(995, 1000);
  admin.banks[0].items[1] = new core.Item(4151, 20);
  open(admin, "bank");
  assert.deepEqual(view(admin).extra.bankTabs, [["Main", 0, true], ["New", -1, false]]);
  message(admin, { type: "action", id: row(admin, (candidate) => candidate.icon === 995).id, index: 0 });
  answer(admin, "250000");
  assert.equal(admin.banks[0].getAmount(995), 250000);
  message(admin, { type: "move-tab", from: row(admin, (candidate) => candidate.icon === 4151).id, tab: -1 });
  assert.equal(admin.banks[1].getAmount(4151), 20);
  assert.equal(admin.banks[0].getAmount(4151), 0);
  assert.deepEqual(view(admin).extra.bankTabs[1], ["Tab 1", 1, true]);
});

test("Cheats: sections, modes through AdminCommands, infinite runes among them", () => {
  const admin = player("Cheater");
  open(admin, "cheats");
  assert.equal(view(admin).layout, "tree-panel");
  const modes = row(admin, (candidate) => candidate.toggle && candidate.name === "Temporary modes");
  message(admin, { type: "select", id: modes.id });
  const runes = row(admin, (candidate) => candidate.name.startsWith("Infinite runes"));
  assert.equal(runes.searchOnly, undefined, "open section");
  message(admin, { type: "action", id: runes.id, index: 0 });
  assert.equal(admin.runes, true);
  const noclip = row(admin, (candidate) => candidate.name.startsWith("Noclip"));
  message(admin, { type: "action", id: noclip.id, index: 0 });
  assert.equal(admin.noclip, true);
  assert.match(admin.messages.at(-1), /Noclip: Enable applied to Cheater/);
});

test("Spawn: NPC search with models, Spawn X on separate reachable tiles, Clear my NPCs", () => {
  const admin = player("Spawner");
  open(admin, "spawn-npcs");
  assert.equal(view(admin).title, "Spawning as: Spawner");
  assert.equal(view(admin).topHint, "Spawns under Spawner or nearby");
  message(admin, { type: "search", query: "goblin" });
  const goblin = last(admin, "results").rows[0];
  assert.match(goblin.name, /Goblin/);
  assert.equal(goblin.npc, goblin.id, "a model to preview");
  message(admin, { type: "pick", id: goblin.id, index: 1 });
  answer(admin, "5");
  assert.equal(stateOf(admin).npcs.length, 5);
  const tiles = new Set(stateOf(admin).npcs.map((npc) => `${npc.getLocation().getX()},${npc.getLocation().getY()}`));
  assert.equal(tiles.size, 5, "each on its own tile");
  message(admin, { type: "wide" });
  assert.equal(stateOf(admin).npcs.length, 0);
});
