/**
 * TzKal-Zuk Unchained - its own drop table (data/zuk.json loot): for each real player still standing
 * when he dies, the "always" drops, one roll on the weighted table and a roll for each unique
 * (1 in `chance`). Given once they're out of the arena: into the inventory, or on the floor beside them.
 * A pet goes through npc-drops:roll as the Inferno's does, so Pets.plugin.js makes it a follower.
 */
const Common = require("./Common.Zuk");

function roll() {
  const { loot } = Common.data;
  const drops = [];
  for (const entry of loot.always ?? []) drops.push(drop(entry));
  const total = (loot.table ?? []).reduce((sum, e) => sum + (e.weight ?? 1), 0);
  let r = Math.random() * total;
  for (const entry of loot.table ?? []) {
    r -= entry.weight ?? 1;
    if (r < 0) { drops.push(drop(entry)); break; }
  }
  for (const entry of loot.uniques ?? []) {
    if (Math.floor(Math.random() * entry.chance) === 0) drops.push({ ...drop(entry), unique: true, pet: entry.pet === true });
  }
  return drops.filter((d) => d.id != null);
}

function drop({ item, amount = [1, 1] }) {
  return { id: Common.item(item), name: item, amount: Common.randomInt(amount[0], amount[1]) };
}

function give(player) {
  const { api, core } = Common;
  for (const d of roll()) {
    if (d.pet) {
      const drops = [{ itemId: d.id, amount: 1 }];
      api.emitCustomEvent("npc-drops:roll", { player, drops });
      if (drops.length === 0) { player.sendMessage("<col=ef1020>You have a funny feeling like you're being followed...</col>"); continue; }
    }
    put(player, d.id, d.amount);
    if (d.unique) {
      api.emitCustomEvent("collection-log:obtain", { player, itemId: d.id, amount: d.amount });
      player.sendMessage(`<col=ef1020>Rare drop: ${core.ItemDefinition.forId(d.id).getName?.() ?? d.name}!</col>`);
    }
  }
  player.sendMessage("Your loot from TzKal-Zuk is in your inventory (or at your feet).");
}

function put(player, id, amount) {
  const { core } = Common;
  const inventory = player.getInventory();
  const stackable = core.ItemDefinition.forId(id).isStackable();
  if ((stackable && inventory.contains(id)) || inventory.getFreeSlots() > (stackable ? 0 : amount - 1)) {
    inventory.adds(id, amount);
    return;
  }
  core.ItemOnGroundManager.registerLocation(player, new core.Item(id, amount), player.getLocation().clone(), null);
}

module.exports = { roll, give };
