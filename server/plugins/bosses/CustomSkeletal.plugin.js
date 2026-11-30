/**
 * Custom skeletal animation data for the client (client/custom/seqs/CustomSkeletal.ts).
 *
 * Skeletal ports (scripts/rs3-port/rs3skel.py, docs/rs3-skeletal-port-guide.md) keep an RS3 boss's
 * own bones: the model carries bone weights (data/models, custom-models.json), and this plugin sends
 * the two other pieces, listed per group in data/definitions/custom-skeletal.json:
 *
 *   { "<group>": { "bases": [{ "id", "file" }], "anims": [{ "id", "file", "name" }] } }
 *
 * with the files under data/skeletal/. A group is sent to a player the first time a plugin asks for
 * it in their session (a boss's animations are several hundred KB: only its visitors pay for them):
 *
 *   api.emitCustomEvent("custom-skeletal:send", { player, group: "zuk2" });
 *
 * Every packet stays under the 64 KB protocol limit: rows are packed greedily and an animation is
 * split into parts when it is too large for one packet. Bots are sent nothing.
 */
const fs = require("fs");
const path = require("path");

const INDEX = "data/definitions/custom-skeletal.json";
const ROOT = "data/skeletal";
const PACKET_LIMIT = 60000;      // encoded packet bytes (the protocol limit is 65535)
const PART_BYTES = 30000;        // raw bytes per animation part (40 KB of base64, before deflate)

let api = null;
const groups = new Map();        // group -> packets (arrays of rows)
const sent = new WeakMap();      // player -> Set of groups sent this session

/** Encoded size of a packet with these rows; Infinity when the encoder refuses it (over 64 KB it throws). */
function packetSize(rows) {
  try {
    return api.core.encodeContentData("server", [{ key: "customSkeletal", rows }]).length;
  } catch (_error) {
    return Infinity;
  }
}

function readFile(file) {
  const root = path.resolve(process.cwd(), ROOT);
  const full = path.resolve(root, file);
  if (!full.startsWith(root + path.sep)) throw new Error(`path escapes ${ROOT}: ${file}`);
  return fs.readFileSync(full);
}

function load() {
  groups.clear();
  const file = path.resolve(process.cwd(), INDEX);
  if (!fs.existsSync(file)) return;
  const index = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const [group, entry] of Object.entries(index)) {
    try {
      const rows = [];
      for (const base of entry.bases ?? []) {
        rows.push({ kind: "base", id: base.id, data: readFile(base.file).toString("base64") });
      }
      for (const anim of entry.anims ?? []) {
        const data = readFile(anim.file);
        const parts = Math.max(1, Math.ceil(data.length / PART_BYTES));
        for (let part = 0; part < parts; part++) {
          rows.push({ kind: "anim", id: anim.id, part, parts,
            data: data.subarray(part * PART_BYTES, (part + 1) * PART_BYTES).toString("base64") });
        }
      }
      // Greedy packing: bases first, so an animation never arrives before its skeleton.
      const packets = [];
      let current = [];
      for (const row of rows) {
        if (packetSize([row]) > PACKET_LIMIT) throw new Error(`row ${row.kind} ${row.id} is over the packet limit`);
        if (current.length && packetSize([...current, row]) > PACKET_LIMIT) { packets.push(current); current = []; }
        current.push(row);
      }
      if (current.length) packets.push(current);
      groups.set(group, packets);
      console.info(`[custom-skeletal] ${group}: ${(entry.bases ?? []).length} base(s), ${(entry.anims ?? []).length} animation(s), ${packets.length} packet(s)`);
    } catch (error) {
      console.warn(`[custom-skeletal] ${group} not loaded:`, error?.message ?? error);
    }
  }
}

function send({ player, group }) {
  if (!player?.getSession?.() || player.isPlayerBot?.()) return;
  const packets = groups.get(group);
  if (!packets) { console.warn(`[custom-skeletal] unknown group ${group}`); return; }
  let seen = sent.get(player);
  if (!seen) sent.set(player, (seen = new Set()));
  if (seen.has(group)) return;
  seen.add(group);
  const sender = player.getPacketSender();
  for (const rows of packets) sender.sendContentData("server", [{ key: "customSkeletal", rows }]);
}

module.exports = {
  name: "CustomSkeletal",
  register(pluginApi) {
    api = pluginApi;
    api.onServerStartup(() => {
      try { load(); } catch (error) { console.warn("[custom-skeletal] load failed:", error?.message ?? error); }
    });
    api.onCustomEvent("custom-skeletal:send", send);
    // A new session starts with an empty client registry.
    api.onPlayerLogin(({ player }) => { sent.delete(player); });
  },
};
