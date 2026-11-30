const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const { runInNewContext } = require("node:vm");
const { createTransportActions } = require("../plugins/0-tsps-autoskill/autoskill/transport-actions");
const carpetData = require("../plugins/world/data/magic-carpets.json");
const fareData = require("../plugins/world/data/charter-ships.json");

class Location {
  constructor(x, y, z = 0) { this.x = x; this.y = y; this.z = z; }
  getX() { return this.x; } getY() { return this.y; } getZ() { return this.z; }
  getDistance(other) { return Math.max(Math.abs(this.x - other.getX()), Math.abs(this.y - other.getY())); }
}
const packed = (x, y, z = 0) => (z << 28) | (x << 14) | y;

function harness() {
  const events = new Map(), quests = new Set(), packets = [], attributes = new Map();
  const vars = new Map(), stages = new Map();
  let coins = 10000, ring = false, hardDiary = false, cheap = false, cargo = false, stopped = false;
  let weapon = 0, eliteDiary = false, fairyAccess = true, light = false, overrideDestination = null, houseBuilt = false;
  let location = new Location(3039, 3192), open = -1, prompt = null, locked = false, currentDialogue = null;
  class NpcDialogue { constructor(id, text) { this.id = id; this.text = text; } getNpcId() { return this.id; } getText() { return this.text; } }
  class PlayerDialogue { constructor(text) { this.text = text; } getText() { return this.text; } }
  class ActionDialogue { constructor(automatic) { this.automatic=automatic; } isSelfAdvancing() { return this.automatic; } }
  class OptionDialogue { static OPTIONS_WIDGET_ID = (219 << 16) | 1; constructor(options) { this.options = options; } getOptions() { return this.options; } }
  const ports = [
    { slug: "portsarim", name: "Port Sarim", id: 1, x: 3039, y: 3192, z: 0 },
    { slug: "brimhaven", name: "Brimhaven", id: 2, x: 2760, y: 3238, z: 1 },
    { slug: "porttyras", name: "Port Tyras", id: 3, x: 2142, y: 3121, z: 1 },
    { slug: "crandor", name: "Crandor", id: 4, x: 2830, y: 3260, z: 1 },
  ];
  const fairyRings = [
    { code: "BKS", x: 2412, y: 4434 }, { code: "DIR", x: 3038, y: 5348 },
    { code: "AJQ", x: 2735, y: 5221 }, { code: "BJS", x: 2147, y: 3075 },
    { code: "DKR", x: 3129, y: 3496 },
    { code: "AIS", x: 1639, y: 3677 }, { code: "AKP", x: 3284, y: 2706 },
  ];
  const cache = {
    getDbTableId: () => 1, getDbColumn: (_, name) => name,
    getDbRowName: (id) => `chartering_destination_${ports.find((row) => row.id === id).slug}`,
    getDbTableRows: (table) => table === 89 ? fairyRings.map((ring, index) => ({
      columns: new Map([[0, [index]], [1, [index]], [2, [packed(ring.x, ring.y)]], [3, [ring.code]], [8, [ring.code]]]),
    })) : ports.map((port) => ({ id: port.id,
      int: (name) => name.endsWith("port_coord") ? packed(port.x, port.y, port.z) : name.endsWith("_id") ? port.id : 0,
      string: (name) => name.endsWith("name") ? port.name : "",
      column: () => [packed(port.x - 6, port.y - 6, port.z), packed(port.x + 6, port.y + 6, port.z)],
    })),
    getVarbitId: (name) => name, getVarpId: (name) => name,
    getObjId: (name) => name, getInterfaceId: () => 400,
    getComponentId: (name) => name === "sailing_menu:content" ? (400 << 16) | 5 : (401 << 16) | 4,
  };
  const spawns = [{ getId: () => 1331, getPosition: () => new Location(3039, 3192) }];
  const player = {
    getLocation: () => location, getPrivateArea: () => null,
    getInventory: () => ({ getAmount: () => coins, contains: () => cargo, getItems: () => light ? [{ getId: () => 33 }] : [] }),
    getEquipment: () => ({ get: (slot) => slot === 3 ? { getId: () => weapon } : ring ? { getId: () => 6465 } : null,
      getItems: () => [{ getId: () => weapon }] }),
    getPacketSender: () => ({ getVarbit: (id) => vars.get(id) ?? 0, getVarp: (id) => vars.get(id) ?? 0,
      getChatboxGroupId: () => currentDialogue instanceof NpcDialogue ? 231 : currentDialogue instanceof OptionDialogue ? 219 : 217 }),
    getAttribute: (name) => attributes.get(name), getInterfaceId: () => open,
    getMovementQueue: () => ({ isMovementBlocked: () => locked }),
    getSkillManager: () => ({ getMaxLevel: () => 99 }), getSailing: () => ({ mooredDocks: [] }),
    getDialogueManager: () => ({ isActive: () => currentDialogue !== null, getCurrent: () => currentDialogue }),
  };
  const core = {
    CacheDefinitions: cache, Location, Equipment: { RING_SLOT: 12, WEAPON_SLOT: 3 }, ItemIdentifiers: { COINS: 995, RING_OF_CHAROS_A_: 6465, DRAMEN_STAFF: 772, LUNAR_STAFF: 9084 },
    NpcDialogue, PlayerDialogue, OptionDialogue, ActionDialogue,
    ObjectIdentifiers: { GANGPLANK_19: 11209, GANGPLANK_20: 11210, GANGPLANK_21: 11211, GANGPLANK_22: 11212 }, ItemDefinition: { forId: (id) => ({ getName: () => id === 33 ? "Lit candle" : "Staff" }) },
    Wilderness: { isInLocation: (at) => at.getX() === 3129 && at.getY() === 3496 },
    NpcSpawnDefinition: { all: () => spawns }, NpcDefinition: { forId: () => ({ getName: () => "Trader Crewmember" }) },
    MultiChatboxPrompt: { getPending: () => prompt, OPTIONS_WIDGET_ID: (219 << 16) | 1 },
    Skill: { values: () => [{ getName: () => "Farming" }, { getName: () => "Sailing" }] },
    Task: class {}, Mobile: { onBeforeTeleport() {} },
  };
  const emit = (name, request) => {
    if (name === "quest:is-complete") request.complete = quests.has(request.key ?? request.name);
    if (name === "diary:is-complete") request.complete = request.diary === "lumbridge" ? eliteDiary : hardDiary;
    if (name === "fairy-rings:access") request.allowed = fairyAccess;
    if (name === "quest:get-stage") request.stage = stages.get(request.key);
    if (name === "construction:spirit-tree") request.built = houseBuilt;
    if (name === "fairy-rings:destination" && overrideDestination && request.code === "DIR") request.destination = overrideDestination;
    if (name === "rogue-trader:cheap-flights") request.cheap = cheap;
    for (const handler of events.get(name) ?? []) handler(request);
  };
  core.PluginManager = { emitCustomEvent: emit };
  const api = { core, emitCustomEvent: emit,
    onCustomEvent: (name, handler) => { if (!events.has(name)) events.set(name, []); events.get(name).push(handler); },
    persistAttribute() {}, onPlayerLogin() {}, onNpcsInteraction() {}, onNpcInteraction() {},
    onInterfaceActionClick() {}, onNpcDialogueCondition() {}, onCanTeleport() {}, onPlayerLogout() {}, onObjectInteraction() {}, onCanAttack() {}, log() {},
  };
  const registered = ["Tree Gnome Village", "The Grand Tree", "Song of the Elves", "The Path of Glouphrie", "Pandemonium"];
  for (const name of ["CharterShips", "MagicCarpets", "SpiritTrees", "FairyRings"]) {
    const filename = path.join(__dirname, `../plugins/world/${name}.plugin.js`);
    const ownRequire = createRequire(filename), module = { exports: {} };
    const require = (request) => request.endsWith("/game/model/Location") ? { Location }
      : request.endsWith("/game/model/Direction") ? { Direction: {} }
      : request.endsWith("/game/cache/CacheDefinitions") ? { CacheDefinitions: cache }
      : request === "../quests/QuestRuntime"
      ? { getRegisteredQuests: () => registered.map((name) => ({ name, isComplete: () => quests.has(name), getStage: () => stages.get(name) ?? 0 })) }
      : ownRequire(request);
    runInNewContext(readFileSync(filename, "utf8"), { module, exports: module.exports, require, __dirname: path.dirname(filename), console });
    module.exports.register(api);
  }
  const actions = createTransportActions({ core, emit });
  const job = { player, send: (packet) => packets.push(packet), stopped: () => stopped };
  const edges = (type) => actions.extraEdges(player).filter((edge) => edge.type === type);
  const set = (values) => {
    if ("coins" in values) coins = values.coins; if ("ring" in values) ring = values.ring;
    if ("weapon" in values) weapon = values.weapon; if ("eliteDiary" in values) eliteDiary = values.eliteDiary;
    if ("fairyAccess" in values) fairyAccess = values.fairyAccess; if ("light" in values) light = values.light;
    if ("overrideDestination" in values) overrideDestination = values.overrideDestination;
    if ("houseBuilt" in values) houseBuilt = values.houseBuilt;
    if ("hardDiary" in values) hardDiary = values.hardDiary; if ("cheap" in values) cheap = values.cheap;
    if ("cargo" in values) cargo = values.cargo; if ("open" in values) open = values.open;
    if ("prompt" in values) prompt = values.prompt; if ("locked" in values) locked = values.locked;
    if ("location" in values) location = new Location(...values.location); if ("stopped" in values) stopped = values.stopped;
    if ("dialogue" in values) currentDialogue = values.dialogue;
  };
  return { actions, player, job, edges, set, quests, vars, stages, attributes, packets, core, api, spawns };
}

test("charter planning uses canonical fare discounts, cargo and quest gates", () => {
  const h = harness();
  const base = fareData.fares["Port Sarim|Brimhaven"];
  const brim = () => h.edges("charter_ships").find((edge) => edge.info === "Brimhaven");
  assert.equal(brim().action.fare, base);
  h.set({ coins: base - 1 }); assert.equal(brim(), undefined);
  h.set({ ring: true, coins: base / 2 }); assert.equal(brim().action.fare, base / 2);
  h.quests.add("cabin_fever"); h.set({ coins: base / 4 }); assert.equal(brim().action.fare, base / 4);
  assert.ok(!h.edges("charter_ships").some((edge) => edge.info === "Port Tyras"));
  h.vars.set("regicide_quest", 15); h.set({ coins: 10000 });
  assert.ok(h.edges("charter_ships").some((edge) => edge.info === "Port Tyras"));
  h.vars.set("dragonquest", 3);
  assert.ok(!h.edges("charter_ships").some((edge) => edge.info === "Crandor"), "the crew refuses Crandor despite the map's quest row");
  h.set({ cargo: true }); assert.equal(h.edges("charter_ships").length, 0);
});

test("charters use the real deck, normal marker action and exact fare confirmation", () => {
  const h = harness(), state = {};
  const edge = h.edges("charter_ships").find((edge) => edge.info === "Brimhaven");
  assert.deepEqual(Array.from(edge.to), [2760, 3238, 1]);
  h.set({ open: 400 });
  assert.equal(h.actions.advance(h.job, edge, state), "pending");
  assert.equal(h.packets[0].type, "widget_action"); assert.equal(h.packets[0].slot, 3);
  h.actions.advance(h.job, edge, state); assert.equal(h.packets.length, 1, "queued action is not resent every tick");
  const title = `Sail to Brimhaven for ${edge.action.fare.toLocaleString("en-US")} coins?`;
  h.set({ open: -1, prompt: { title, options: ["Yes.", "Choose again.", "Yes, and don't ask again.", "Cancel."] } });
  h.actions.advance(h.job, edge, state);
  assert.deepEqual(h.packets[1], { type: "dialogue_continue", widgetId: (219 << 16) | 1, childIndex: 1 });
  h.set({ prompt: null, location: [2760, 3238, 0] });
  assert.equal(h.actions.advance(h.job, edge, state), "pending", "shore coordinates on another plane are not the deck");
  h.set({ location: edge.to, locked: true }); assert.equal(h.actions.advance(h.job, edge, state), "pending");
  h.set({ locked: false }); assert.equal(h.actions.advance(h.job, edge, state), "arrived");
});

test("carpets use current quest/diary fares and captured final walk-off tiles", () => {
  const h = harness();
  const edgeFor = (key) => h.edges("magic_carpets").find((edge) => edge.action.key === key);
  assert.equal(edgeFor("shantay-pass>uzer"), undefined);
  h.quests.add("the_golem"); assert.ok(edgeFor("shantay-pass>uzer"));
  h.set({ coins: 0 }); assert.equal(h.edges("magic_carpets").length, 0);
  h.set({ hardDiary: true });
  const edge = edgeFor("shantay-pass>bedabin-camp");
  assert.equal(edge.action.fare, 0);
  assert.deepEqual(Array.from(edge.to), [...carpetData.routes.find((route) => route.from === "shantay-pass" && route.to === "bedabin-camp").walkOff, 0]);
  h.set({ prompt: { title: "Carpet rides are free!", options: ["Uzer", "Bedabin camp", "Pollnivneach", "Cancel"] } });
  assert.equal(h.actions.advance(h.job, edge, {}), "pending"); assert.equal(h.packets[0].childIndex, 2);
  h.set({ prompt: null, location: edge.to }); h.attributes.set("magic-carpets:ride", {});
  assert.equal(h.actions.advance(h.job, edge, {}), "pending", "passing the landing mid-flight is not completion");
  h.attributes.delete("magic-carpets:ride"); assert.equal(h.actions.advance(h.job, edge, {}), "arrived");
});

test("spirit tree query and actual menu enforce network and origin access", () => {
  const h = harness();
  assert.equal(h.edges("spirit_trees").length, 0);
  h.quests.add("Tree Gnome Village");
  let edges = h.edges("spirit_trees");
  assert.ok(edges.length > 0);
  assert.ok(!edges.some((edge) => edge.action.originName === "Gnome Stronghold"));
  h.quests.add("The Grand Tree"); edges = h.edges("spirit_trees");
  assert.ok(edges.some((edge) => edge.action.originName === "Gnome Stronghold"));
  const edge = edges.find((edge) => edge.action.key === "Grand Exchange>Tree Gnome Village");
  const choices = []; choices[edge.action.slot] = { tree: { name: edge.action.label }, to: edge.to };
  h.attributes.set("spirit-trees:menu", { from: "Grand Exchange", choices }); h.set({ open: 187 });
  assert.equal(h.actions.advance(h.job, edge, {}), "pending");
  assert.deepEqual(h.packets[0], { type: "dialogue_continue", widgetId: (187 << 16) | 3, childIndex: 0 });
  choices[0].to = null;
  assert.equal(h.actions.advance(h.job, edge, {}), "blocked", "a greyed-out current choice is never clicked");
});

test("live requirements are rechecked and unknown confirmations/cancellation send nothing", () => {
  const h = harness(), edge = h.edges("charter_ships").find((edge) => edge.info === "Brimhaven");
  assert.equal(h.actions.check(h.player, edge).ok, true);
  h.set({ coins: 0 }); assert.equal(h.actions.check(h.player, edge).ok, false);
  h.set({ prompt: { title: "Warning! Enter the Wilderness?", options: ["Yes.", "No."] } });
  assert.equal(h.actions.advance(h.job, edge, {}), "blocked");
  h.set({ prompt: { title: "Really proceed?", options: ["Yes.", "No."] } });
  assert.equal(h.actions.advance(h.job, edge, {}), "blocked");
  h.set({ stopped: true }); assert.equal(h.actions.advance(h.job, edge, {}), "stopped");
  assert.equal(h.packets.length, 0);
});


test("fairy ring queries honor staff, access, code quests, light and explicit Wilderness policy", () => {
  const h = harness();
  assert.equal(h.edges("fairy_rings").length, 0, "inventory staff does not replace an equipped staff");
  h.set({ weapon: 772 });
  assert.ok(h.edges("fairy_rings").length > 0);
  assert.ok(!h.edges("fairy_rings").some((edge) => edge.info === "BJS"));
  h.quests.add("regicide"); assert.ok(h.edges("fairy_rings").some((edge) => edge.info === "BJS"));
  h.quests.add("death_to_the_dorgeshuun");
  assert.ok(!h.edges("fairy_rings").some((edge) => edge.info === "AJQ"));
  h.vars.set(3865, 2);
  assert.ok(!h.edges("fairy_rings").some((edge) => edge.info === "AJQ"), "disabled warning does not make darkness safe");
  h.set({ light: true }); assert.ok(h.edges("fairy_rings").some((edge) => edge.info === "AJQ"));
  assert.ok(!h.edges("fairy_rings").some((edge) => edge.info === "DKR"));
  const dangerous = h.actions.extraEdges(h.player, { allowWilderness: true }).find((edge) => edge.type === "fairy_rings" && edge.info === "DKR");
  assert.ok(dangerous); assert.equal(h.actions.check(h.player, dangerous).ok, false);
  assert.equal(h.actions.check(h.player, dangerous, { allowWilderness: true }).ok, true);
  h.set({ weapon: 0, eliteDiary: true }); assert.ok(h.edges("fairy_rings").length > 0);
  h.set({ fairyAccess: false }); assert.equal(h.edges("fairy_rings").length, 0);
});

test("fairy ring edges include solid-centre approaches and authoritative resolved landings", () => {
  const h = harness(); h.set({ weapon: 9084 });
  let edges = h.edges("fairy_rings").filter((edge) => edge.action.key === "BKS>DIR");
  assert.equal(edges.length, 9);
  assert.ok(edges.some((edge) => edge.from[0] === 2411 && edge.from[1] === 4434));
  h.set({ overrideDestination: new Location(3010, 5300) });
  edges = h.edges("fairy_rings").filter((edge) => edge.action.key === "BKS>DIR");
  assert.deepEqual(Array.from(edges[0].to), [3010, 5300, 0]);
});

test("fairy rings rotate actual dials then confirm once, without editing player varbits", () => {
  const h = harness(); h.set({ weapon: 772 });
  const edge = h.edges("fairy_rings").find((edge) => edge.action.key === "BKS>DIR");
  const state = {};
  h.set({ location: edge.from, open: 398 });
  assert.equal(h.actions.advance(h.job, edge, state), "pending");
  assert.equal(h.packets[0].childId, 19, "A to D turns the first dial anticlockwise once");
  assert.equal(h.vars.get(3985), undefined, "only the real packet handler changes a dial");
  h.actions.advance(h.job, edge, state); assert.equal(h.packets.length, 1, "do not enqueue another turn before acknowledgement");
  h.vars.set(3985, 1); h.actions.advance(h.job, edge, state);
  assert.equal(h.packets[1].childId, 23, "P to R needs two anticlockwise turns");
  h.vars.set(3987, 1); h.actions.advance(h.job, edge, state);
  assert.equal(h.packets[2].childId, 23);
  h.vars.set(3987, 2); h.actions.advance(h.job, edge, state);
  assert.equal(h.packets[3].childId, 26);
  h.actions.advance(h.job, edge, state); assert.equal(h.packets.length, 4);
  h.set({ open: -1, location: edge.to }); h.vars.set(12393, 1);
  assert.equal(h.actions.advance(h.job, edge, state), "pending", "arrival animation must release busy first");
  h.vars.set(12393, 0); assert.equal(h.actions.advance(h.job, edge, state), "arrived");
});

test("fairy ring warnings, stale dials and cancellation never get auto-acknowledged", () => {
  const h = harness(); h.set({ weapon: 772 });
  const edge = h.edges("fairy_rings").find((edge) => edge.action.key === "BKS>DIR");
  h.set({ open: 578, location: edge.from });
  assert.equal(h.actions.advance(h.job, edge, {}), "blocked");
  h.set({ open: 398, location: [3200, 3200, 0] });
  assert.equal(h.actions.advance(h.job, edge, {}), "blocked");
  h.set({ stopped: true, location: edge.from });
  assert.equal(h.actions.advance(h.job, edge, {}), "stopped");
  assert.equal(h.packets.length, 0);
});


/** Execute the actual quest owner registration, using its canonical source spawn rows and map-helper contract. */
function billHarness() {
  const h = harness();
  const spawnRows = require("../data/definitions/npc-spawns.json").filter((row) => row.id === 4013 || row.id === 4016);
  h.spawns.push(...spawnRows.map((row) => ({ getId: () => row.id, getPosition: () => new Location(row.x, row.y, row.level) })));
  const planks = [
    { id: 11209, at: [3709,3496,0], from: [3708,3496,0], to: [3713,3496,1] },
    { id: 11210, at: [3711,3496,1], from: [3713,3496,1], to: [3708,3496,0] },
    { id: 11211, at: [3684,2953,0], from: [3684,2954,0], to: [3684,2949,1] },
    { id: 11212, at: [3684,2951,1], from: [3684,2949,1], to: [3684,2954,0] },
  ];
  const objects = new Map(planks.map((row) => [row.at.join(","), [{ getId: () => row.id, getLocation: () => new Location(...row.at), row }]]));
  h.core.MapObjects = { mapObjects: objects, getHash: (x,y,z) => [x,y,z].join(",") };
  h.core.RegionManager = { loadMapFiles() {} };
  h.core.NpcIdentifiers = { BILL_TEACH:4011, BILL_TEACH_2:4012, BILL_TEACH_3:4014, BILL_TEACH_4:4015, BILL_TEACH_5:4016 };
  for (const name of ["CRAFTING","SMITHING","AGILITY","RANGED"]) h.core.Skill[name] = { getIndex: () => 0 };
  // Server custom (kofi, 2026-11-25): Bill's lift is offered by plugins/world/BillTeachLift.plugin.js (not the quest
  // file); quest completion comes through "quest:is-complete" as everywhere else.
  const filename = path.join(__dirname, "../plugins/world/BillTeachLift.plugin.js");
  const ownRequire = createRequire(filename), module = { exports: {} };
  const liftRequire = (name) => name === "../objects/ClimbLinks" ? {
    landingTile: (object) => new Location(...object.row.from), crossDestination: (object) => new Location(...object.row.to),
  } : ownRequire(name);
  runInNewContext(readFileSync(filename,"utf8"), { module, exports:module.exports, require:liftRequire, console });
  module.exports.register(h.api);
  h.bill = () => h.edges("bill_teach");
  return h;
}

test("Bill Teach owner supplies actual deck Talk-to, true landings and map-derived gangplanks only after completion", () => {
  const h = billHarness();
  assert.equal(h.bill().length, 0);
  h.quests.add("cabin_fever");
  const edges = h.bill(), outward = edges.find((edge) => edge.action.key === "port>mos"), home = edges.find((edge) => edge.action.key === "mos>port");
  assert.deepEqual(Array.from(outward.from), [3713,3497,1]); assert.equal(outward.id,4014);
  assert.equal(outward.menu,"Talk-to Bill Teach"); assert.deepEqual(Array.from(outward.to),[3665,2980,0]);
  assert.deepEqual(Array.from(home.from),[3683,2948,1]); assert.deepEqual(Array.from(home.to),[3679,3494,0]);
  const boarding = edges.find((edge) => edge.id === 11209);
  assert.deepEqual(Array.from(boarding.from),[3708,3496,0]); assert.deepEqual(Array.from(boarding.to),[3713,3496,1]);
  assert.deepEqual({ ...boarding.object },{ x:3709,y:3496,z:0 });
  assert.equal(h.actions.supports({type:"ships",menu:"Travel Bill Teach"}),true,"replace the stale retail shortcut");
  assert.equal(h.actions.supports({type:"transports",menu:"Cross Gangplank",id:11209}),true);
  assert.equal(h.actions.supports({type:"transports",menu:"Cross Gangplank",id:2083}),false,"unrelated ship access is untouched");
  h.quests.clear(); assert.equal(h.actions.check(h.player,outward).ok,false);
});

test("Bill Teach uses exact ordinary transcript packets and requires its real unlocked landing", () => {
  const h=billHarness(); h.quests.add("cabin_fever");
  const edge=h.bill().find((each)=>each.action.key==="port>mos"), state={};
  const { NpcDialogue,PlayerDialogue }=h.core;
  const actual=require("../data/definitions/npc-dialogues.json")["Bill Teach"].variants["standard-dialogue-after-completing-cabin-fever-on-board-the-adventurous"];
  h.set({location:edge.from,dialogue:new NpcDialogue(edge.id,actual[0].npc.replace("[lad/lass/kid]","lass"))});
  assert.equal(h.actions.advance(h.job,edge,state),"pending");
  assert.deepEqual(h.packets[0],{type:"dialogue_continue",widgetId:231<<16,childIndex:-1});
  h.actions.advance(h.job,edge,state); assert.equal(h.packets.length,1,"same pending native entry is not continued twice");
  // NpcDialogues.presentMenu resets DialogueManager and uses the native multi-chatbox prompt.
  h.set({dialogue:null,prompt:{title:"Select an option",options:actual[1].options.map((option)=>option.text)}});
  assert.equal(h.actions.advance(h.job,edge,state),"pending");
  assert.deepEqual(h.packets[1],{type:"dialogue_continue",widgetId:(219<<16)|1,childIndex:2});
  h.actions.advance(h.job,edge,state); assert.equal(h.packets.length,2,"the queued prompt choice is sent once");
  const lift=actual[1].options[1].steps[0];
  h.set({prompt:null,dialogue:new PlayerDialogue(lift.player)}); assert.equal(h.actions.advance(h.job,edge,state),"pending");
  h.set({dialogue:new NpcDialogue(edge.id,lift.steps[0].steps[0].npc.replace("[lad/lass/kid]","lad"))});
  assert.equal(h.actions.advance(h.job,edge,state),"pending"); assert.equal(h.packets.length,4);
  h.set({dialogue:null,location:[3684,2953,0]}); assert.equal(h.actions.advance(h.job,edge,state),"pending","imported shoreline is not arrival");
  h.set({location:edge.to,locked:true}); assert.equal(h.actions.advance(h.job,edge,state),"pending");
  h.set({locked:false}); assert.equal(h.actions.advance(h.job,edge,state),"arrived");
});

test("Bill Teach does not answer other NPCs, unexpected choices, warning prompts, or a cancelled route", () => {
  const h=billHarness(); h.quests.add("cabin_fever");
  const edge=h.bill().find((each)=>each.action.key==="port>mos"), state={};
  const {NpcDialogue,OptionDialogue}=h.core;
  h.set({dialogue:new NpcDialogue(4011,edge.action.dialogue.intro)});
  assert.equal(h.actions.advance(h.job,edge,state),"blocked");
  h.set({dialogue:new OptionDialogue([edge.action.dialogue.choice])});
  assert.equal(h.actions.advance(h.job,edge,state),"blocked","unowned options are not enough");
  h.set({dialogue:new NpcDialogue(edge.id,"Would ye like to sail into the Wilderness?")});
  assert.equal(h.actions.advance(h.job,edge,state),"blocked");
  h.set({dialogue:null,prompt:{title:"Sail to the Wilderness?",options:["Yes.","No."]}});
  assert.equal(h.actions.advance(h.job,edge,state),"blocked");
  h.set({stopped:true}); assert.equal(h.actions.advance(h.job,edge,state),"stopped"); assert.equal(h.packets.length,0);
});

test("an unclaimed Bill reward uses ordinary continuation and replans rather than reporting ferry arrival", () => {
  const h=billHarness(); h.quests.add("cabin_fever");
  const edge=h.bill().find((each)=>each.action.key==="port>mos"), state={};
  const actual=require("../data/definitions/npc-dialogues.json")["Cabin Fever"].variants["end-of-quest-cutscene-claiming-the-loot-from-bill-teach-after-the-quest"];
  h.set({location:edge.from,dialogue:new h.core.PlayerDialogue(actual[0].player)});
  assert.equal(h.actions.advance(h.job,edge,state),"pending");
  h.set({dialogue:new h.core.NpcDialogue(edge.id,actual[1].text)}); assert.equal(h.actions.advance(h.job,edge,state),"pending");
  h.set({dialogue:null}); h.vars.set(edge.action.dialogue.rewardVarbit,1);
  assert.equal(h.actions.advance(h.job,edge,state),"replan"); assert.equal(h.packets.length,2);
});


test("charter origins resolve nameless transformed crew while retaining the real spawn id and tile", () => {
  const h=harness();
  h.core.NpcDefinition.forId=(id)=>({getName:()=>id===1331 || id===1334 ? "null" : id===9001 ? "Trader Crewmember" : "Sailor"});
  h.core.CacheDefinitions.getNpc=(id)=>({transforms:id===1331 ? [-1,9000,9001] : id===9000 ? [1331] : []});
  const edge=h.edges("charter_ships").find((each)=>each.info==="Brimhaven");
  assert.ok(edge,"the raw nameless Catherby-style multi-NPC still exposes its charter route");
  assert.equal(edge.id,1331,"click resolution retains the source spawn rather than pretending to spawn a child");
  assert.equal(edge.menu,"Charter Trader Crewmember");
  assert.deepEqual(edge.from,[3039,3192,0]);
  assert.equal(h.actions.check(h.player,edge).ok,true);
});


test("Bill's prompt requires a verified intro, exact title and only the shipped ferry options", () => {
  const h=billHarness(); h.quests.add("cabin_fever");
  const edge=h.bill().find((each)=>each.action.key==="port>mos"), state={};
  h.set({prompt:{title:"Select an option",options:edge.action.dialogue.options}});
  assert.equal(h.actions.advance(h.job,edge,state),"blocked","the same words in an unowned prompt are not sufficient");
  h.set({prompt:null,dialogue:new h.core.NpcDialogue(edge.id,edge.action.dialogue.intro)});
  assert.equal(h.actions.advance(h.job,edge,state),"pending");
  h.set({dialogue:null,prompt:{title:"Make a purchase?",options:edge.action.dialogue.options}});
  assert.equal(h.actions.advance(h.job,edge,state),"blocked");
  h.set({prompt:{title:"Select an option",options:[edge.action.dialogue.choice,"Pay a deposit."]}});
  assert.equal(h.actions.advance(h.job,edge,state),"blocked");
  h.set({prompt:{title:"Select an option",options:["No thanks, Cap'n."]}});
  assert.equal(h.actions.advance(h.job,edge,state),"blocked","no missing choice fallback");
  assert.equal(h.packets.length,1);
});

test("Bill's recognized chain waits for self-advancing actions without sending a continue", () => {
  const h=billHarness(); h.quests.add("cabin_fever");
  const edge=h.bill().find((each)=>each.action.key==="port>mos"), state={};
  h.set({dialogue:new h.core.ActionDialogue(true)});
  assert.equal(h.actions.advance(h.job,edge,state),"blocked","an unrelated timed action is not treated as ferry progress");
  h.set({dialogue:new h.core.NpcDialogue(edge.id,edge.action.dialogue.intro)});
  assert.equal(h.actions.advance(h.job,edge,state),"pending");
  h.set({dialogue:new h.core.ActionDialogue(true)});
  assert.equal(h.actions.advance(h.job,edge,state),"pending"); assert.equal(h.packets.length,1);
  h.set({dialogue:new h.core.ActionDialogue(false)});
  assert.equal(h.actions.advance(h.job,edge,state),"blocked","non-automatic unknown actions fail closed");
});


test("route previews share native fairy-ring stage and first-visit locks", () => {
  const h = harness(); h.set({ weapon: 772 });
  assert.ok(!h.edges("fairy_rings").some((edge) => edge.info === "AIS"));
  assert.ok(!h.edges("fairy_rings").some((edge) => edge.info === "AKP"));
  h.vars.set("varlamore_visited", 1);
  h.stages.set("beneath_cursed_sands", 13);
  assert.ok(h.edges("fairy_rings").some((edge) => edge.info === "AIS"));
  assert.ok(!h.edges("fairy_rings").some((edge) => edge.info === "AKP"));
  h.stages.set("beneath_cursed_sands", 14);
  assert.ok(h.edges("fairy_rings").some((edge) => edge.info === "AKP"));
});

test("spirit tree route previews retain native partial-quest access and never serialize a private-house sentinel", () => {
  const h = harness(); h.quests.add("Tree Gnome Village"); h.set({ houseBuilt: true });
  const before = h.edges("spirit_trees");
  assert.ok(before.every((edge) => Array.isArray(edge.from) && Array.isArray(edge.to)));
  assert.ok(!before.some((edge) => edge.action.originName === "Your house" || edge.action.label === "Your house"));
  assert.ok(!before.some((edge) => edge.action.label === "Poison Waste"));
  h.stages.set("The Path of Glouphrie", 38);
  const after = h.edges("spirit_trees");
  assert.ok(after.some((edge) => edge.action.label === "Poison Waste"));
  const village = after.find((edge) => edge.action.key === "Grand Exchange>Tree Gnome Village");
  assert.equal(village.action.slot, 0, "filtering a private destination preserves native menu indices");
});
