"use strict";

/**
 * Server custom (kofi, 2026-11-23): runecrafting for progressive bots, the normal way (talisman on the ruins).
 *
 * A trip: talisman and essence from its bank (EarnedGear, as supplies), walk to the ruins, use the talisman on
 * them, Craft-rune at the altar, out through the portal: "success", and the activity's next step banks the runes.
 * Non-ironmen without a talisman or essence put them on their shopping list (urgent) and stop; the planner buys
 * them. Ironmen with no essence mine their own: Aubury's Teleport into the Rune Essence mine, mine a full bag,
 * out through the mine portal, then on to the ruins. Rune Mysteries must be complete (the group checks it).
 * Everything goes through the Runecrafting and Mining plugins' own handlers, as a player's clicks would.
 */

const { playerState } = require("../ActionState.PlayerBots");
const EarnedGear = require("../../lib/EarnedGear.PlayerBots");
const { clearMovementRequest, peekMovementRequest, requestMovement } = require("../../behaviours/navigation/Navigation.PlayerBots");

// The altars bots use the normal way (ruins on land they may go to), from runecrafting-ruins.json and the
// Runecrafting plugin (talisman, ruins loc, altar, portal, outside tile, altar destination, rune essence allowed).
const ALTARS = {
  air: { talisman: 1438, ruins: 34813, altar: 34760, portal: 34748, outside: [2983, 3288], inside: [2841, 4829], runeEssence: true, rune: 556 },
  mind: { talisman: 1448, ruins: 34814, altar: 34761, portal: 34749, outside: [2980, 3511], inside: [2793, 4828], runeEssence: true, rune: 558 },
  water: { talisman: 1444, ruins: 34815, altar: 34762, portal: 34750, outside: [3182, 3162], inside: [2725, 4832], runeEssence: true, rune: 555 },
  earth: { talisman: 1440, ruins: 34816, altar: 34763, portal: 34751, outside: [3302, 3477], inside: [2657, 4830], runeEssence: true, rune: 557 },
  // Al Kharid (2026-11-23: the toll is free and Al Kharid is open to the bots).
  fire: { talisman: 1442, ruins: 34817, altar: 34764, portal: 34752, outside: [3310, 3252], inside: [2576, 4848], runeEssence: true, rune: 554 },
  body: { talisman: 1446, ruins: 34818, altar: 34765, portal: 34753, outside: [3050, 3442], inside: [2522, 4833], runeEssence: true, rune: 559 },
};
const PURE_ESSENCE = 7936;
const RUNE_ESSENCE = 1436;
const ESSENCE_ROCK = 34773;
const MINE_PORTAL = 34825;
const MINE_CENTRE = { x: 2913, y: 4832 };
const AUBURY = { x: 3253, y: 3402, z: 0 };
const AUBURY_NAMES = new Set(["Aubury"]);

const CLICK_MS = 3000;
const ARRIVE = 5;
const NEAR_OBJECT = 25;
const NO_PROGRESS_MS = 90000;

const tileOf = (loc) => ({ x: loc.getX(), y: loc.getY(), z: loc.getZ() });
const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** Every object id this action searches for: tracked by the bots' object index at boot (PluginBoot). */
function runecraftObjectIds() {
  const ids = new Set([ESSENCE_ROCK, MINE_PORTAL]);
  for (const altar of Object.values(ALTARS)) for (const id of [altar.ruins, altar.altar, altar.portal]) ids.add(id);
  return [...ids];
}

function createRunecraftAction(spec, world) {
  const core = world.core;
  const altar = ALTARS[spec.altar] ?? null;
  const stateFor = (player) => playerState(action, player, () => ({
    lastClickAt: 0, walkTo: null, bestDistance: Infinity, closerAt: 0, phase: null, phaseSince: 0, crafted: false, moved: false, position: null,
  }));

  const inventory = (player) => player.getInventory();
  const essenceIds = () => (altar?.runeEssence ? [PURE_ESSENCE, RUNE_ESSENCE] : [PURE_ESSENCE]);
  const essenceCarried = (player) => essenceIds().reduce((sum, id) => sum + inventory(player).getAmount(id), 0);
  const near = (player, xy, tiles) => {
    const here = tileOf(player.getLocation());
    return here.z === 0 && chebyshev(here, { x: xy[0] ?? xy.x, y: xy[1] ?? xy.y }) <= tiles;
  };

  function setPhase(bot, phase, nowMs) {
    if (bot.phase !== phase) {
      bot.phase = phase;
      bot.phaseSince = nowMs;
      bot.walkTo = null;
    }
  }

  function walk(player, bot, x, y, nowMs) {
    const here = tileOf(player.getLocation());
    const distance = chebyshev(here, { x, y });
    if (!bot.walkTo || bot.walkTo.x !== x || bot.walkTo.y !== y) {
      bot.walkTo = { x, y };
      bot.bestDistance = distance;
      bot.closerAt = nowMs;
    } else if (distance < bot.bestDistance) {
      bot.bestDistance = distance;
      bot.closerAt = nowMs;
    } else if (nowMs - bot.closerAt > NO_PROGRESS_MS) {
      return "stuck";
    }
    if (distance <= ARRIVE) return "there";
    if (!player.getMovementQueue().size() && !peekMovementRequest(player)) {
      requestMovement(player, x, y, { nowMs, z: 0, reason: "brain_runecraft_walk", basicPather: true });
    }
    return "walking";
  }

  function nearestObject(player, id) {
    const here = tileOf(player.getLocation());
    let best = null;
    let bestDistance = Infinity;
    for (const object of world.objectSearch?.findCandidatesByIds?.(player, [id], { regionRadius: 1, z: here.z, privateArea: player.getPrivateArea?.() ?? null }) ?? []) {
      const distance = chebyshev(tileOf(object.getLocation()), here);
      if (distance <= NEAR_OBJECT && distance < bestDistance) {
        best = object;
        bestDistance = distance;
      }
    }
    return best;
  }

  const clickTypeOf = (object, option) => {
    const definition = core.CacheDefinitions?.getObject?.(object.getId());
    const actions = definition?.getActions?.() ?? definition?.actions ?? [];
    const index = Array.isArray(actions) ? actions.findIndex((action) => String(action ?? "").toLowerCase() === option.toLowerCase()) : -1;
    return index < 0 ? 1 : index + 1;
  };

  function clickObject(player, bot, object, option, nowMs) {
    if (nowMs - bot.lastClickAt < CLICK_MS || player.getMovementQueue().size() > 0) return;
    bot.lastClickAt = nowMs;
    clearMovementRequest(player);
    const at = object.getLocation();
    player.getMovementQueue().walkToObject(object, {
      execute: () => world.emitObjectInteraction?.({
        player, object, objectId: object.getId(), clickType: clickTypeOf(object, option),
        location: { x: at.getX(), y: at.getY(), z: at.getZ() },
        sourceLocation: tileOf(player.getLocation()), handled: false,
      }),
    });
  }

  function useItemOn(player, bot, object, itemId, nowMs) {
    if (nowMs - bot.lastClickAt < CLICK_MS || player.getMovementQueue().size() > 0) return;
    const items = inventory(player).getItems();
    const slot = items.findIndex((item) => item?.getId?.() === itemId);
    if (slot < 0) return;
    bot.lastClickAt = nowMs;
    clearMovementRequest(player);
    const at = object.getLocation();
    player.getMovementQueue().walkToObject(object, {
      execute: () => world.emitItemOnObject?.({
        player, object, objectId: object.getId(), item: items[slot], itemId, itemSlot: slot, interfaceType: 3214,
        location: { x: at.getX(), y: at.getY(), z: at.getZ() }, handled: false,
      }),
    });
  }

  /** Talisman in the bag (from its bank); false when it has none (non-irons: noted to buy). */
  function haveTalisman(player) {
    if (inventory(player).getAmount(altar.talisman) > 0) return true;
    if (EarnedGear.isEarned(player)) EarnedGear.withdraw(player, altar.talisman, 1);
    if (inventory(player).getAmount(altar.talisman) > 0) return true;
    if (EarnedGear.isEarned(player) && !EarnedGear.isIron(player)) EarnedGear.stock(player, `talisman:${altar.talisman}`, [altar.talisman], { low: 1, buy: 1 });
    return false;
  }

  /** Essence in the bag (its bank's, pure first); 0 when there is none to take. */
  function takeEssence(player) {
    let carried = essenceCarried(player);
    if (carried > 0 || !EarnedGear.isEarned(player)) return carried;
    for (const id of essenceIds()) {
      const room = inventory(player).getFreeSlots();
      if (room <= 0) break;
      EarnedGear.withdraw(player, id, inventory(player).getAmount(id) + room);
    }
    carried = essenceCarried(player);
    if (carried <= 0 && !EarnedGear.isIron(player)) EarnedGear.stock(player, "rc-essence", [PURE_ESSENCE], { low: 28, buy: 500 });
    return carried;
  }

  const inMine = (player) => near(player, MINE_CENTRE, 60);

  /** Ironmen: into Aubury's mine, a full bag, out again. "running" while busy, "done" with a full bag, "failed". */
  function mine(player, bot, nowMs) {
    if (inMine(player)) {
      if (inventory(player).isFull()) {
        const portal = nearestObject(player, MINE_PORTAL);
        if (portal) clickObject(player, bot, portal, "Use", nowMs);
        return "running";
      }
      const busy = Number(player.getAnimation?.()?.getId?.() ?? -1) >= 0;
      if (!busy) {
        const rock = nearestObject(player, ESSENCE_ROCK);
        if (rock) clickObject(player, bot, rock, "Mine", nowMs);
      }
      return "running";
    }
    if (inventory(player).getAmount(PURE_ESSENCE) + inventory(player).getAmount(RUNE_ESSENCE) >= inventory(player).capacity?.() - 2 || inventory(player).isFull()) return "done";
    const step = walk(player, bot, AUBURY.x, AUBURY.y, nowMs);
    if (step === "stuck") return "failed";
    if (step !== "there") return "running";
    if (nowMs - bot.lastClickAt < CLICK_MS) return "running";
    const npc = core.World.getNpcsNear(player.getLocation(), 12, player.getPrivateArea?.() ?? null)
      .find((candidate) => AUBURY_NAMES.has(String(candidate.getDefinition?.()?.getName?.() ?? "")));
    if (!npc) return "running";
    const actions = npc.getDefinition?.()?.getActions?.() ?? [];
    const index = actions.findIndex((action) => /^teleport$/i.test(String(action ?? "")));
    if (index < 0) return "failed";
    bot.lastClickAt = nowMs;
    const at = npc.getLocation();
    player.getMovementQueue().walkToEntity(npc, () => world.emitNpcInteraction?.({
      player, npc, npcId: npc.getId(), npcIndex: npc.getIndex(), clickType: index + 1,
      location: { x: at.getX(), y: at.getY(), z: at.getZ() }, handled: false,
    }), 1);
    return "running";
  }

  const action = {
    id: "runecraft",
    update(ctx) {
      const { player, nowMs } = ctx;
      if (!altar) return "failed";
      const bot = stateFor(player);
      const loc = player.getLocation();
      const position = `${loc.getX()},${loc.getY()},${loc.getZ()}`;
      if (position !== bot.position) {
        bot.position = position;
        bot.moved = true;
      }

      // Inside the altar: craft, then out through the portal.
      if (near(player, altar.inside, 40)) {
        if (essenceCarried(player) > 0) {
          setPhase(bot, "craft", nowMs);
          const object = nearestObject(player, altar.altar);
          if (object) clickObject(player, bot, object, "Craft-rune", nowMs);
          return "running";
        }
        bot.crafted = true;
        setPhase(bot, "leave", nowMs);
        const portal = nearestObject(player, altar.portal);
        if (portal) clickObject(player, bot, portal, "Use", nowMs);
        return "running";
      }
      // Out again after crafting: the trip is done (the next step banks the runes).
      if (bot.crafted) {
        bot.crafted = false;
        return "success";
      }

      // Ironmen mining their own essence (also while in the mine).
      if (bot.phase === "mine" || inMine(player)) {
        const result = mine(player, bot, nowMs);
        if (result === "failed") return "failed";
        if (result === "running") return "running";
        setPhase(bot, null, nowMs);
      }

      if (!haveTalisman(player)) return "failed";
      if (takeEssence(player) <= 0) {
        if (!EarnedGear.isIron(player)) return "failed";
        setPhase(bot, "mine", nowMs);
        return "running";
      }

      // To the ruins, then the talisman on them.
      setPhase(bot, "ruins", nowMs);
      const ruins = near(player, altar.outside, NEAR_OBJECT) ? nearestObject(player, altar.ruins) : null;
      if (ruins) {
        useItemOn(player, bot, ruins, altar.talisman, nowMs);
        return "running";
      }
      const step = walk(player, bot, altar.outside[0], altar.outside[1], nowMs);
      return step === "stuck" ? "failed" : "running";
    },
    stop(ctx) {
      const bot = stateFor(ctx.player);
      clearMovementRequest(ctx.player);
      bot.phase = null;
      bot.crafted = false;
      bot.walkTo = null;
      bot.position = null;
    },
    madeProgress(ctx) {
      const bot = stateFor(ctx.player);
      const moved = bot.moved;
      bot.moved = false;
      return moved;
    },
    describe(ctx) {
      const bot = stateFor(ctx.player);
      return `runecraft ${spec.altar} phase=${bot.phase ?? "start"} essence=${altar ? essenceCarried(ctx.player) : 0}`;
    },
  };
  return action;
}

module.exports = { createRunecraftAction, runecraftObjectIds, RUNECRAFT_ALTARS: ALTARS };
