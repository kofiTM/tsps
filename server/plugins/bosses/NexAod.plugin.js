/**
 * Angel of Death: Nex at 1.7x size, the boss of the Angel of Death arena (::aod1 idle, ::aod fight).
 *
 * npc 17000 is appended after the cache's own npcs (data/definitions/angel-of-death.json, written
 * by scripts/rs3-port/angel_of_death.py): Nex's definition renamed, scaled x1.7 and given a 5x5
 * footprint. She is idle for now; her fight comes later.
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const ANGEL_OF_DEATH = 17000;
const BUNDLES = ["angel-of-death.json", "angel-of-death-pet.json", "aod-amalgamations.json", "aod-minions.json"];   // + her amalgamations 17007-17010 (aod_amalgamations.py)
const { defineCombat } = require("./aod/Definitions.AngelOfDeath");
/** Her custom animations (scripts/rs3-port/aod_fall.py: the fall from the sky, seq 60100). */
const SEQS_FILE = path.join("data", "definitions", "custom-seqs.json");
let seqRows = [];

function install(api) {
  const core = api.core;
  // Her (npc 17000) and her pet Lil' Angel (npc 17005, scripts/rs3-port/aod_pet.py; Pets.plugin.js has its row).
  const mine = BUNDLES.map((name) => JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "data", "definitions", name), "utf8")));
  const ids = new Set(mine.map((b) => b.id));
  const others = core.CacheDefinitions.getDefinitionArchiveBundles().filter((b) => !ids.has(b.id));
  const request = { bundles: [...others, ...mine], handled: false, error: null };
  api.emitCustomEvent("definition-archives:install", request);
  if (!request.handled) console.warn("[nexaod] Angel of Death not installed:", request.error ?? "no handler");
  else console.info("[nexaod] installed Angel of Death (npc " + ANGEL_OF_DEATH + ") and Lil' Angel (npc 17005)");
  // Her npc-combat-defs.json row (Nex's attack 9180 / no block / death 9184): appended npcs miss it otherwise.
  if (request.handled) defineCombat(api, [ANGEL_OF_DEATH, 17007, 17008, 17009, 17010, 17011, 17012, 17013, 17014]);   // + the amalgamations (static: no anims)
}

/**
 * One packet holds 65,535 bytes after compression, and every boss ported from RS3 adds animations. So the rows are cut
 * into as many packets as they need: rows in order, a new packet when the next row would take one past
 * SEQ_PACKET_BYTES. The first packet goes as "customSeqs" (the client starts its list again with these rows), the
 * rest as "customSeqsMore" (added to the list). Creator Studio plans with the same rule (lib/serverdata.js
 * seqPacketSizes), so keep the two alike.
 */
const SEQ_PACKET_BYTES = 60000;
let seqPackets = [[]];
function packSeqs(rows) {
  const size = (list) => 8 + zlib.deflateSync(Buffer.from(JSON.stringify({ gamemodeId: "server", datasets: [{ key: "customSeqsMore", rows: list }] }))).length;
  const packets = [];
  let now = [];
  for (const row of rows) {
    now.push(row);
    if (now.length > 1 && size(now) > SEQ_PACKET_BYTES) { now.pop(); packets.push(now); now = [row]; }
  }
  if (now.length || !packets.length) packets.push(now);
  return packets;
}

function loadSeqs() {
  const file = path.resolve(process.cwd(), SEQS_FILE);
  seqRows = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
  seqPackets = packSeqs(seqRows);
  console.info(`[nexaod] ${seqRows.length} custom seq(s)` + (seqPackets.length > 1 ? ` in ${seqPackets.length} packets` : ""));
}

/** The client's custom sequences (client/custom/seqs, datasets "customSeqs" and "customSeqsMore"), as definition archives are sent. */
function sendSeqs({ player }) {
  if (!player.getSession?.() || player.isPlayerBot?.()) return;   // bots render nothing
  seqPackets.forEach((rows, i) => player.getPacketSender().sendContentData("server", [{ key: i === 0 ? "customSeqs" : "customSeqsMore", rows }]));
}

module.exports = {
  name: "NexAod",
  ANGEL_OF_DEATH,
  register(api) {
    api.onServerStartup(loadSeqs);
    api.onPlayerLogin(sendSeqs);
    api.onServerStartup(() => {
      try { install(api); } catch (e) { console.warn("[nexaod] install failed:", e?.message ?? e); }
    });
  },
};
