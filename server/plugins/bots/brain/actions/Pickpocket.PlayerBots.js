"use strict";

/**
 * Server custom (kofi, 2026-11-23): pickpocketing for progressive bots (men and women, Knights of Ardougne...).
 *
 * Sticky: the bot picks one NPC of the given names, walks up once and keeps pickpocketing that same NPC
 * every attempt (2-tick cooldown) until it is stunned, the NPC walks off, dies or is in combat, or the
 * attempts stop giving XP. Only then does it look again (nearby first, then the nearest cluster of those
 * NPCs on its allowed land). Each attempt is a few cheap checks, not a fresh search and walk.
 *
 * It carries food from its bank (by Hitpoints, as fighters do), eats below half HP, and stops with
 * "failed" when it is low and has no food left (the planner then buys some).
 * Bots get coins straight away instead of coin pouches (Pickpocket.Thieving.js).
 */

const { playerState } = require("../ActionState.PlayerBots");
const { nearestClusters, npcClustersFor } = require("../NpcClusterIndex.PlayerBots");
const { filterAllowed, allowedAt } = require("../AreaLimit.PlayerBots");
const EarnedGear = require("../../lib/EarnedGear.PlayerBots");
const { canReachSpot } = require("../../behaviours/navigation/LongRoutes.PlayerBots");
const { clearMovementRequest, peekMovementRequest, requestMovement } = require("../../behaviours/navigation/Navigation.PlayerBots");

let isFoodItem = () => false;
try {
  isFoodItem = require("../../../items/Food.plugin").isFoodItem ?? isFoodItem;
} catch {
  // no food plugin: it never eats
}

// An attempt every two ticks (the pickpocket cooldown is 1.2 s), with a little slack.
const ATTEMPT_MS = 1300;
// Nearby NPCs are looked for within this; farther ones mean walking to a cluster.
const SEARCH_RADIUS = 14;
// A target farther than this from the bot is dropped (it wandered off).
const LEASH_TILES = 10;
// Within this of a cluster's centre the bot has arrived.
const SITE_ARRIVE = 8;
const SPREAD_DISTANCE = 150;
// Nothing gained for this long: the target (or site) is no good, try another.
const STALE_MS = 45000;
const NO_PROGRESS_MS = 60000;
const IDLE_MS = 60000;
const TARGET_AVOID_MS = 2 * 60 * 1000;
const SITE_AVOID_MS = 10 * 60 * 1000;
const EAT_BELOW = 0.5;
const GIVE_UP_BELOW = 0.35;
const FOOD_CARRY = 10;
const FOOD_LOW = 28;
const FOOD_BUY = 100;
const CLAIM_MS = 15000;

// One thief per NPC: npc -> { player, until }.
const CLAIMS = new WeakMap();
// Cluster key -> thieves walking to or working it.
const SITE_OCCUPANTS = new Map();
const occupants = (key) => {
  let set = SITE_OCCUPANTS.get(key);
  if (!set) SITE_OCCUPANTS.set(key, (set = new Set()));
  return set;
};

const tile = (loc) => ({ x: loc.getX(), y: loc.getY(), z: loc.getZ() });
const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

function createPickpocketAction(spec, world) {
  const core = world.core;
  const names = new Set((Array.isArray(spec.npcs) ? spec.npcs : [spec.npcs]).filter(Boolean).map(String));
  const label = String(spec.label ?? [...names][0] ?? "npc");
  const clusterKey = `pickpocket:${[...names].sort().join("|")}`;
  const routeExists = world.routes?.canReachSpot ?? canReachSpot;

  const nameOf = (definition) => String(definition?.getName?.() ?? definition?.name ?? "");
  const clickTypeOf = (npc) => {
    const actions = npc.getCurrentDefinition?.()?.getActions?.() ?? npc.getDefinition?.()?.getActions?.() ?? [];
    const index = actions.findIndex((action) => /^pickpocket$/i.test(String(action ?? "")));
    return index >= 0 ? index + 1 : 0;
  };
  const stateFor = (player) => playerState(action, player, () => ({
    target: null, targetSince: 0, lastAttemptAt: 0, xp: -1, xpAt: 0,
    site: null, bestDistance: Infinity, closerAt: 0, idleSince: 0,
    avoidedTargets: new WeakMap(), avoidedSites: new Map(), foodIds: new Set(), provisioned: false, moved: false, position: null,
  }));

  const usable = (player, npc, nowMs, bot) => {
    if (!npc || npc.isRegistered?.() === false || !(npc.getHitpoints?.() > 0)) return false;
    if (!names.has(nameOf(npc.getDefinition?.())) || clickTypeOf(npc) === 0) return false;
    if (core.CombatFactory?.inCombat?.(npc)) return false;
    if ((bot.avoidedTargets.get(npc) ?? 0) > nowMs) return false;
    const claim = CLAIMS.get(npc);
    if (claim && claim.player !== player && claim.until > nowMs && claim.player.isRegistered?.() !== false) return false;
    const at = npc.getLocation();
    return at.getZ() === player.getLocation().getZ() && allowedAt(player, at.getX(), at.getY(), at.getZ());
  };

  function dropTarget(player, bot, nowMs, avoid = false) {
    if (bot.target) {
      if (avoid) bot.avoidedTargets.set(bot.target, nowMs + TARGET_AVOID_MS);
      if (CLAIMS.get(bot.target)?.player === player) CLAIMS.delete(bot.target);
    }
    bot.target = null;
  }

  function leaveSite(player, bot, nowMs, avoidMs = 0) {
    if (!bot.site) return;
    if (avoidMs) bot.avoidedSites.set(bot.site.key, nowMs + avoidMs);
    occupants(bot.site.key).delete(player);
    bot.site = null;
    bot.idleSince = 0;
    clearMovementRequest(player);
  }

  /** The nearest usable NPC around the bot (one getNpcsNear, only when it has no target). */
  function findNearby(player, bot, nowMs) {
    const here = tile(player.getLocation());
    let best = null;
    let bestDistance = Infinity;
    for (const npc of core.World.getNpcsNear(player.getLocation(), SEARCH_RADIUS, player.getPrivateArea?.() ?? null)) {
      if (!usable(player, npc, nowMs, bot)) continue;
      const distance = chebyshev(tile(npc.getLocation()), here);
      if (distance < bestDistance) {
        best = npc;
        bestDistance = distance;
      }
    }
    return best;
  }

  /** The least crowded reachable cluster of these NPCs. null: the route planner is busy, ask again. */
  function selectSite(player, bot, nowMs) {
    const here = tile(player.getLocation());
    const index = npcClustersFor(world, clusterKey, (definition) => (names.has(nameOf(definition)) ? "target" : null));
    const clusters = filterAllowed(player, nearestClusters(index, ["target"], here))
      .filter((cluster) => (bot.avoidedSites.get(cluster.key) ?? 0) <= nowMs);
    const score = (cluster) => occupants(cluster.key).size / cluster.count + cluster.distance / SPREAD_DISTANCE;
    for (const cluster of clusters.sort((a, b) => score(a) - score(b))) {
      const reachable = routeExists(player, cluster, nowMs);
      if (reachable === undefined) return null;
      if (reachable !== true) {
        bot.avoidedSites.set(cluster.key, nowMs + SITE_AVOID_MS);
        continue;
      }
      bot.site = { key: cluster.key, x: cluster.x, y: cluster.y, z: cluster.z };
      bot.bestDistance = Infinity;
      bot.closerAt = nowMs;
      bot.idleSince = 0;
      occupants(cluster.key).add(player);
      return true;
    }
    return false;
  }

  /** Food from its bank (earned bots), as much as FOOD_CARRY; the planner buys more when it runs out. */
  function provision(player, bot) {
    bot.provisioned = true;
    if (!EarnedGear.isEarned(player)) return;
    const foods = EarnedGear.foodsFor(player);
    const best = EarnedGear.stock(player, "food", foods, { low: FOOD_LOW, buy: FOOD_BUY });
    const inventory = player.getInventory();
    const carried = foods.reduce((sum, id) => sum + inventory.getAmount(id), 0);
    if (Number.isInteger(best) && carried < FOOD_CARRY) {
      EarnedGear.withdraw(player, best, inventory.getAmount(best) + FOOD_CARRY - carried);
      bot.foodIds.add(best);
    }
  }

  /** Eats one piece of food from the bag (as the PvP bots do). True when it ate. */
  function eat(player) {
    const timers = player.getTimers?.();
    if (core.TimerKey && (timers?.has?.(core.TimerKey.FOOD) || timers?.has?.(core.TimerKey.STUN))) return false;
    const inventory = player.getInventory();
    const items = inventory.getItems();
    const slot = items.findIndex((item) => item && isFoodItem(item.getId()));
    if (slot < 0 || !core.ItemActionPacketListener?.handleAction || !core.Inventory) return false;
    core.ItemActionPacketListener.handleAction(player, core.Inventory.INTERFACE_ID, items[slot].getId(), slot, 1);
    return true;
  }
  const hasFood = (player) => player.getInventory().getItems().some((item) => item && isFoodItem(item.getId()));

  function attempt(player, bot, npc, nowMs) {
    bot.lastAttemptAt = nowMs;
    CLAIMS.set(npc, { player, until: nowMs + CLAIM_MS });
    const at = npc.getLocation();
    const here = player.getLocation();
    const fire = () => world.emitNpcInteraction?.({
      player, npc, npcId: npc.getId(), npcIndex: npc.getIndex(), clickType: clickTypeOf(npc),
      location: { x: at.getX(), y: at.getY(), z: at.getZ() }, handled: false,
    });
    // Next to it (not diagonal): pick its pocket again from where it stands. Otherwise step up first.
    const dx = Math.abs(at.getX() - here.getX());
    const dy = Math.abs(at.getY() - here.getY());
    if (dx + dy === 1) {
      fire();
      return;
    }
    player.getMovementQueue().walkToEntity(npc, fire, 1);
  }

  const action = {
    id: "pickpocket",
    update(ctx) {
      const { player, nowMs } = ctx;
      const bot = stateFor(player);
      const skills = player.getSkillManager();
      const loc = player.getLocation();
      const position = `${loc.getX()},${loc.getY()},${loc.getZ()}`;
      if (position !== bot.position) {
        bot.position = position;
        bot.moved = true;
      }
      if (!bot.provisioned) provision(player, bot);

      // Hitpoints: eat below half; low with nothing to eat, stop (the planner gets food).
      const hp = Number(skills.getCurrentLevel(core.Skill.HITPOINTS) ?? 0);
      const maxHp = Math.max(1, Number(skills.getMaxLevel(core.Skill.HITPOINTS) ?? 1));
      if (hp / maxHp < EAT_BELOW && eat(player)) return "running";
      if (hp / maxHp < GIVE_UP_BELOW && !hasFood(player)) {
        if (EarnedGear.isEarned(player)) EarnedGear.stock(player, "food", EarnedGear.foodsFor(player), { low: FOOD_LOW, buy: FOOD_BUY });
        return "failed";
      }
      if (player.getInventory().isFull() && player.getInventory().getAmount(core.ItemIdentifiers.COINS) <= 0) return "failed";
      // Stunned (a failed attempt): wait it out, then carry on with the same target.
      if (core.TimerKey && player.getTimers?.()?.has?.(core.TimerKey.STUN)) return "running";

      // No XP for a while from this target: something is wrong with it (out of reach, the wrong one).
      const xp = Number(skills.getExperience?.(core.Skill.THIEVING) ?? 0);
      if (xp !== bot.xp) {
        bot.xp = xp;
        bot.xpAt = nowMs;
      } else if (bot.target && nowMs - bot.xpAt > STALE_MS) {
        dropTarget(player, bot, nowMs, true);
        bot.xpAt = nowMs;
      }

      // The sticky loop: same NPC, attempt after attempt.
      if (bot.target) {
        const near = chebyshev(tile(bot.target.getLocation()), tile(loc)) <= LEASH_TILES;
        if (!near || !usable(player, bot.target, nowMs, bot)) {
          dropTarget(player, bot, nowMs);
        } else {
          if (nowMs - bot.lastAttemptAt >= ATTEMPT_MS && player.getMovementQueue().size() === 0) attempt(player, bot, bot.target, nowMs);
          return "running";
        }
      }

      if (player.getMovementQueue().size() > 0 || peekMovementRequest(player)) return "running";

      const found = findNearby(player, bot, nowMs);
      if (found) {
        bot.target = found;
        bot.targetSince = nowMs;
        bot.xpAt = nowMs;
        bot.idleSince = 0;
        attempt(player, bot, found, nowMs);
        return "running";
      }

      // None around: walk to the nearest cluster of them.
      if (!bot.site) {
        const selected = selectSite(player, bot, nowMs);
        if (selected === null) return "running";
        if (!selected) return "failed";
      }
      const fromSite = chebyshev(tile(loc), bot.site);
      if (fromSite < bot.bestDistance) {
        bot.bestDistance = fromSite;
        bot.closerAt = nowMs;
      } else if (fromSite > SITE_ARRIVE && nowMs - bot.closerAt >= NO_PROGRESS_MS) {
        leaveSite(player, bot, nowMs, SITE_AVOID_MS);
        return "running";
      }
      if (fromSite > SITE_ARRIVE) {
        requestMovement(player, bot.site.x, bot.site.y, { nowMs, z: bot.site.z, reason: "brain_pickpocket_walk", basicPather: true });
        return "running";
      }
      // At the site and nobody to rob (all claimed, wandered off): wait a while, then another site.
      bot.idleSince ||= nowMs;
      if (nowMs - bot.idleSince >= IDLE_MS) leaveSite(player, bot, nowMs, SITE_AVOID_MS);
      return "running";
    },
    stop(ctx) {
      const { player, nowMs } = ctx;
      const bot = stateFor(player);
      dropTarget(player, bot, nowMs ?? Date.now());
      leaveSite(player, bot, nowMs ?? Date.now());
      // Food is provisioned for thieving only: what is left goes back to the bank.
      if (EarnedGear.isEarned(player)) for (const id of bot.foodIds) EarnedGear.bankAll(player, id);
      bot.foodIds.clear();
      bot.provisioned = false;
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
      const target = bot.target ? `${nameOf(bot.target.getDefinition?.())}@${bot.target.getLocation().getX()},${bot.target.getLocation().getY()}` : "none";
      return `pickpocket ${label} target=${target} site=${bot.site ? `${bot.site.x},${bot.site.y}` : "none"}`;
    },
  };
  return action;
}

module.exports = { createPickpocketAction };
