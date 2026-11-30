/**
 * Server custom (kofi, 2026-11-25, Luka's Auto-skill travel port): Bill Teach's lift as a route edge.
 *
 * "travel:transport-options" { player, type, options } for type "bill_teach": once Cabin Fever is done, Bill's lift
 * between the Adventurous at Port Phasmatys and his ship at Mos Le'Harmless (Talk-to, "Yes Cap'n, I'd like a lift.",
 * the Bill Teach transcript's own lines), landing where Cabin Fever's `ovllfq` / `fvjsNS` put the player
 * (plugins/quests/quests/CabinFever.Quest.js: MOS_LE_HARMLESS, PORT_PHASMATYS), plus the four gangplanks onto and off
 * both decks, their landings from the map as the Ladders plugin crosses them (ClimbLinks). Auto-skill's travel talks
 * through only these lines (plugins/0-tsps-autoskill/autoskill/transport-actions.js); an unclaimed 10,000 coins
 * (varbit 1765) is claimed first, the ordinary way, and the lift asked for again.
 *
 * Kept out of the quest's own file: it only answers a question and changes nothing.
 */
const CABIN_FEVER = "cabin_fever";
const BILL_PORT_SHIP = 4014; // the Adventurous row (spawn 4013), respawned as 4014 so Talk-to exists
const BILL_MOS_SHIP = 4016;
const PORT_SHIP_TILE = [3713, 3497, 1];
const MOS_SHIP_TILE = [3683, 2948, 1];
const MOS_LE_HARMLESS = [3665, 2980, 0];
const PORT_PHASMATYS = [3679, 3494, 0];
const GOLD_VARBIT = 1765;
const GANGPLANKS = [[11209, 3709, 3496, 0], [11210, 3711, 3496, 1], [11211, 3684, 2953, 0], [11212, 3684, 2951, 1]];
const LIFT_VARIANT = "standard-dialogue-after-completing-cabin-fever-on-board-the-adventurous";
const REWARD_VARIANT = "end-of-quest-cutscene-claiming-the-loot-from-bill-teach-after-the-quest";

let api = null;
let dialogue = null;
let gangplanks = null;

function liftDialogue() {
  if (dialogue) return dialogue;
  const pages = require("../../data/definitions/npc-dialogues.json");
  const lift = pages["Bill Teach"]?.variants?.[LIFT_VARIANT] ?? [];
  const reward = pages["Cabin Fever"]?.variants?.[REWARD_VARIANT] ?? [];
  const choice = lift.find((step) => step?.type === "choice");
  const yes = choice?.options?.find((option) => /i'd like a lift/i.test(option.text ?? ""));
  const npc = [], player = [];
  const walk = (steps) => {
    for (const step of steps ?? []) {
      if (typeof step?.npc === "string") npc.push(step.npc);
      if (typeof step?.player === "string") player.push(step.player);
      walk(step?.steps);
    }
  };
  walk(yes?.steps);
  dialogue = {
    intro: lift[0]?.npc ?? "",
    options: (choice?.options ?? []).map((option) => option.text),
    choice: yes?.text ?? "",
    npc, player,
    rewardPlayer: reward.filter((step) => typeof step?.player === "string").map((step) => step.player),
    rewardNpc: reward.filter((step) => step?.type === "line" && typeof step.text === "string").map((step) => step.text),
    rewardVarbit: GOLD_VARBIT,
  };
  return dialogue;
}

/** The gangplanks' rows, found once on the map (an empty answer is asked again next time). */
function gangplankEdges() {
  if (gangplanks) return gangplanks;
  const { MapObjects, RegionManager } = api.core;
  if (!MapObjects?.mapObjects) return [];
  let ClimbLinks;
  try { ClimbLinks = require("../objects/ClimbLinks"); } catch { return []; }
  const edges = [];
  for (const [id, x, y, z] of GANGPLANKS) {
    RegionManager?.loadMapFiles?.(x, y);
    const object = (MapObjects.mapObjects.get(MapObjects.getHash(x, y, z)) ?? []).find((each) => each.getId() === id);
    const to = object && ClimbLinks.crossDestination(object);
    if (!to) continue;
    // The approach: the walkable side of this half away from where it leads (landingTile needs a hint).
    const hint = { x: x - Math.sign(to.getX() - x) * 3, y: y - Math.sign(to.getY() - y) * 3 };
    const from = ClimbLinks.landingTile(object, hint);
    if (!from) continue;
    // Offered under Bill's provider (Auto-skill swaps the route table's own rows for these gangplanks); no dialogue:
    // the ordinary Cross click, then arrived once the player stands on the far end.
    edges.push({
      type: "bill_teach", from: [from.getX(), from.getY(), from.getZ()], to: [to.getX(), to.getY(), to.getZ()],
      menu: "Cross Gangplank", id, object: { x, y, z }, ticks: 3,
      action: { provider: "bill_teach", key: `gangplank:${id}` },
    });
  }
  if (edges.length === GANGPLANKS.length) gangplanks = edges;
  return edges;
}

function questComplete(player) {
  const request = { player, key: CABIN_FEVER, name: CABIN_FEVER, complete: false };
  api.emitCustomEvent("quest:is-complete", request);
  return request.complete === true;
}

function transportOptions(request) {
  if (request?.type !== "bill_teach" || !request.player || !Array.isArray(request.options)) return;
  if (!questComplete(request.player)) return;
  const lines = liftDialogue();
  if (!lines.intro || !lines.choice) return;
  const lift = (key, from, id, to) => ({
    type: "bill_teach", from: [...from], to: [...to], id, menu: "Talk-to Bill Teach", info: key, ticks: 10,
    action: { provider: "bill_teach", key, label: key, dialogue: lines },
  });
  request.options.push(
    lift("port>mos", PORT_SHIP_TILE, BILL_PORT_SHIP, MOS_LE_HARMLESS),
    lift("mos>port", MOS_SHIP_TILE, BILL_MOS_SHIP, PORT_PHASMATYS),
    ...gangplankEdges(),
  );
}

module.exports = {
  name: "BillTeachLift",
  description: "Bill Teach's lift between Port Phasmatys and Mos Le'Harmless, offered to Auto-skill's travel as a route after Cabin Fever.",
  members: true,
  _test: { liftDialogue, reset: () => { dialogue = null; gangplanks = null; } },
  register(pluginApi) {
    api = pluginApi;
    api.onCustomEvent("travel:transport-options", transportOptions);
  },
};
