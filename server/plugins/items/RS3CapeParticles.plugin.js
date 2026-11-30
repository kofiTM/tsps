/**
 * RS3 capes with particles (scripts/rs3-port/port_capes.py): the master skill capes (120 capes,
 * here needing 99 in their skill), the Completionist cape and (t), the Master completionist cape
 * and (t), and the Master max cape (port_max_capes.py).
 *
 * data/definitions/custom-particles.json carries each cape's particle emitters (per sex, in OSRS
 * model space, each corner on a cape bone) and the RS3 emitter configs, effectors and sprite
 * textures they use. It is sent at login as the "customParticles" dataset, which the client draws
 * (client/render/particles). An empty packet first clears the client's copy, then the rows follow in
 * packets kept well under the 64 KB transport limit. A file that doesn't validate is logged and
 * not sent: the capes still work, without particles.
 *
 * ::rs3capes (developer) spawns every one of these capes: inventory first, then the bank.
 */
const fs = require("fs");
const path = require("path");

const DATASET = "customParticles";
const PACKET_BUDGET = 48000;   // JSON characters a packet; the transport limit is 65535 compressed

let core = null;
let packets = [];
let capeIds = [];

function finite(...values) {
  return values.every((v) => typeof v === "number" && Number.isFinite(v));
}

/** Throws on the first thing in the file the client could not use. */
function validate(data) {
  if (!data || data.version !== 1) throw new Error("unsupported custom-particles version");
  const { configs = {}, effectors = {}, textures = {}, items = {} } = data;
  for (const [id, png] of Object.entries(textures)) {
    if (typeof png !== "string" || png.length === 0 || png.length > 40000) throw new Error(`texture ${id} is not a small PNG`);
  }
  for (const [id, c] of Object.entries(configs)) {
    if (!textures[String(c.texture)]) throw new Error(`config ${id} uses missing texture ${c.texture}`);
    for (const key of ["speed", "size", "life", "rate", "colour", "angles"]) {
      if (!Array.isArray(c[key]) || !finite(...c[key])) throw new Error(`config ${id} has a bad ${key}`);
    }
    for (const ef of c.globalEffectors ?? []) if (!effectors[String(ef)]) throw new Error(`config ${id} uses missing effector ${ef}`);
  }
  for (const [id, item] of Object.entries(items)) {
    for (const sex of ["male", "female"]) {
      const list = item[sex] === "male" ? item.male : item[sex];
      if (!Array.isArray(list)) throw new Error(`item ${id} has no ${sex} emitters`);
      for (const e of list) {
        if (!configs[String(e.config)]) throw new Error(`item ${id} uses missing config ${e.config}`);
        if (!Array.isArray(e.corners) || e.corners.length !== 3 || !e.corners.every((c) => Array.isArray(c) && c.length === 4 && finite(...c))) {
          throw new Error(`item ${id} has a bad emitter`);
        }
      }
    }
  }
}

/** The dataset's rows, split into packets: textures, configs, effectors, then items. */
function buildPackets(data) {
  const rows = [
    ...Object.entries(data.textures).map(([id, png]) => ({ kind: "texture", id: Number(id), png })),
    ...Object.entries(data.effectors).map(([id, e]) => ({ kind: "effector", id: Number(id), ...e })),
    ...Object.entries(data.configs).map(([id, c]) => ({ kind: "config", id: Number(id), ...c })),
    ...Object.entries(data.items).map(([id, item]) => ({ kind: "item", id: Number(id), ...item })),
  ];
  const out = [];
  let current = [];
  let size = 0;
  for (const row of rows) {
    const length = JSON.stringify(row).length;
    if (length > PACKET_BUDGET) throw new Error(`particle row ${row.kind} ${row.id} is ${length} characters`);
    if (size + length > PACKET_BUDGET && current.length) { out.push(current); current = []; size = 0; }
    current.push(row);
    size += length;
  }
  if (current.length) out.push(current);
  return out;
}

function load(api) {
  const file = path.resolve(process.cwd(), "data", "definitions", "custom-particles.json");
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    validate(data);
    packets = buildPackets(data);
    capeIds = Object.keys(data.items).map(Number).sort((a, b) => a - b);
    api.log("loaded", { capes: capeIds.length, configs: Object.keys(data.configs).length, packets: packets.length });
  } catch (error) {
    packets = [];
    capeIds = [];
    api.log("particles disabled", { file, error: String(error?.message ?? error) });
  }
}

function sendParticles({ player }) {
  if (player.isPlayerBot?.() || packets.length === 0) return;
  const sender = player.getPacketSender();
  sender.sendContentData("server", [{ key: DATASET, rows: [] }]);
  for (const rows of packets) sender.sendContentData("server", [{ key: DATASET, rows }]);
}

function toBank(player, id) {
  const { Bank, Item } = core;
  player.getBank(Bank.getTabForItem(player, id)).add(new Item(id, 1), false);
}

/** ::rs3capes - every RS3 cape with particles: free inventory slots first, the rest to the bank. */
function spawnCapes({ player }) {
  if (capeIds.length === 0) {
    player.sendMessage("The RS3 capes aren't loaded (see the server log for RS3CapeParticles).");
    return true;
  }
  const inventory = player.getInventory();
  let held = 0;
  let banked = 0;
  for (const id of capeIds) {
    if (inventory.getFreeSlots() > 0) { inventory.adds(id, 1); held++; }
    else { toBank(player, id); banked++; }
  }
  player.sendMessage(`Spawned ${capeIds.length} RS3 capes: ${held} in your inventory` + (banked ? `, ${banked} in your bank.` : "."));
  return true;
}

module.exports = {
  name: "RS3CapeParticles",
  description: "Sends the RS3 capes' particle definitions at login and adds ::rs3capes.",
  _test: { validate, buildPackets },
  register(api) {
    core = api.core;
    load(api);
    api.onPlayerLogin(sendParticles);
    api.registerCommand("rs3capes", spawnCapes, api.core.PlayerRights.DEVELOPER,
      "Spawn every RS3 master cape and completionist cape (inventory first, then bank)");
  },
};
