/**
 * Spawn tab: NPCs and items by name, around the admin (not the target).
 *
 *   Spawn 1 under me  one on the admin's own tile.
 *   Spawn X           a batch, each on its own tile the admin could walk to, within ten tiles.
 *   Clear my NPCs     removes the NPCs this admin spawned from the window. They also go when the
 *                     admin logs out; items are ordinary ground items.
 */
const SPREAD_RADIUS = 10;
const MAX_NPC_BATCH = 50;
const MAX_ITEM_TILES = 50;
const MAX_NPC_TYPE_ID = 0xffff;
const STEPS = ["NORTH", "SOUTH", "EAST", "WEST"];

/** Tiles the admin could walk to within the radius, nearest first, starting with their own. */
function reachableTiles(core, from, count, privateArea) {
  const start = from.clone();
  const seen = new Set([`${start.getX()},${start.getY()}`]);
  const queue = [start];
  const tiles = [];
  while (queue.length > 0 && tiles.length < count) {
    const tile = queue.shift();
    tiles.push(tile);
    for (const name of STEPS) {
      const direction = core.Direction[name];
      const next = tile.transform(direction.x, direction.y);
      const key = `${next.getX()},${next.getY()}`;
      if (seen.has(key)) continue;
      if (Math.abs(next.getX() - start.getX()) > SPREAD_RADIUS || Math.abs(next.getY() - start.getY()) > SPREAD_RADIUS) continue;
      seen.add(key);
      if (core.RegionManager.canMoveposition(tile, direction, 1, privateArea)) queue.push(next);
    }
  }
  return tiles;
}

const npcName = (core, id) => core.NpcDefinition.forId(id)?.getName?.() ?? `NPC ${id}`;

function spawnNpcAt(context, id, tile) {
  const { core, admin, state } = context;
  const npc = core.NPC.create(id, tile.clone());
  if (!(npc.getHitpoints?.() > 0)) npc.setHitpoints?.(10);
  if (!core.World.getNpcs().add(npc)) return null;
  admin.getPrivateArea?.()?.add?.(npc);
  state.npcs.push(npc);
  return npc;
}

function spawnNpcs(context, id, amount) {
  const { core, admin } = context;
  if (!Number.isInteger(id) || id < 0 || id > MAX_NPC_TYPE_ID || core.CacheDefinitions.hasDefinition?.("npc", id) === false) {
    context.say(`NPC ${id} is not loaded in this world.`);
    return;
  }
  const wanted = Math.max(1, Math.min(MAX_NPC_BATCH, amount));
  const tiles = amount === 1 ? [admin.getLocation().clone()] : reachableTiles(core, admin.getLocation(), wanted, admin.getPrivateArea?.() ?? null);
  let spawned = 0;
  for (const tile of tiles) {
    if (!spawnNpcAt(context, id, tile)) {
      context.say("The world NPC limit has been reached.");
      break;
    }
    spawned++;
  }
  const where = amount === 1 ? "under you" : "on separate tiles near you";
  const limited = amount > MAX_NPC_BATCH ? ` (at most ${MAX_NPC_BATCH} at once)` : spawned < wanted ? ` (only ${spawned} reachable tiles)` : "";
  context.say(`Spawned ${spawned}/${wanted} ${npcName(core, id)} (${id}) ${where}${limited}. Clear my NPCs removes only your panel spawns.`);
}

function spawnItems(context, id, amount) {
  const { core, admin } = context;
  if (!core.CacheDefinitions.hasItem(id)) return;
  const name = core.ItemDefinition.forId(id)?.getName?.() ?? `Item ${id}`;
  if (amount === 1 || core.ItemDefinition.forId(id)?.isStackable?.()) {
    core.ItemOnGroundManager.registerLocation(admin, new core.Item(id, amount), admin.getLocation().clone());
    context.say(`Spawned ${amount} x ${name} under you.`);
    return;
  }
  const tiles = reachableTiles(core, admin.getLocation(), Math.min(amount, MAX_ITEM_TILES), admin.getPrivateArea?.() ?? null);
  for (const tile of tiles) core.ItemOnGroundManager.registerLocation(admin, new core.Item(id, 1), tile);
  context.say(`Spawned ${tiles.length} x ${name} on separate tiles near you${tiles.length < amount ? ` (at most ${MAX_ITEM_TILES})` : ""}.`);
}

function clearNpcs(context) {
  const { core, state } = context;
  let removed = 0;
  for (const npc of state.npcs.splice(0)) {
    core.World.getRemoveNPCQueue().push(npc);
    removed++;
  }
  context.say(`Removed ${removed} of your spawned NPCs.`);
}

function searchView(key, search, spawn, noun) {
  return {
    key, layout: "search", tab: 4, search, spawns: true,
    topHint: (context) => `Spawns under ${context.admin.getDisplayName()} or nearby`,
    hint: `Search for ${noun}, select it to preview it, then spawn one under you or a batch on separate tiles within ten tiles.`,
    extra: () => ({ buttons: ["Spawn 1 under me", "Spawn X"], subtitle: "Temporary. Removed on logout." }),
    wide: () => ({ at: "status", label: "Clear my NPCs", run: clearNpcs }),
    pick(context, id, index) {
      if (index === 0) spawn(context, id, 1);
      else if (index === 1) {
        context.askAmount("How many? Each goes on its own reachable tile within ten tiles.", (amount) => {
          if (amount > 0) spawn(context, id, amount);
        });
      }
    },
  };
}

const NPCS = searchView("spawn-npcs", "npcs", spawnNpcs, "an NPC");
const ITEMS = searchView("spawn-items", "items", spawnItems, "an item");

module.exports = { NPCS, ITEMS, clearNpcs, reachableTiles, spawnNpcs, spawnItems };
