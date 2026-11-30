"use strict";

/**
 * Progressive bots' looting (server custom, kofi, 2026-11-22).
 *
 * While a progressive bot trains combat, after each kill it picks up its drops that are worth it
 * (bones, coins, anything worth `minValue` GE coins or more a stack), buries bones on the spot
 * (Prayer XP, as a player burying would get), and when its bag is nearly full it walks to the
 * nearest bank (F2P land only) and banks what it looted, then goes back to training.
 *
 * Training is paused with the "bot:pause-training" attribute (TrainCombat.PlayerBots.js) while it
 * loots or banks, so the two never fight over where the bot walks.
 *
 * Config: bot-progressive.json "loot" { minValue, bankBelowFreeSlots, radius }.
 */

const { requestMovement, peekMovementRequest, clearMovementRequest } = require("../behaviours/navigation/Navigation.PlayerBots");
const { BANK_BOOTH_IDS } = require("../lib/BankBooths.PlayerBots");

const PAUSE_ATTRIBUTE = "bot:pause-training";
// Server custom (kofi, 2026-11-25): Slayer too (ironmen and GIMs hunt with combat training; a bot on Slayer through
// Auto-skill is left to Auto-skill's own looting). Dragonhides always picked up; dragon-class bones kept (banked for the
// Chaos altar), not buried.
const COMBAT_GROUPS = new Set(["melee", "ranged", "magic", "slayer"]);
const HIDE_NAMES = /( dragonhide| dragon leather)$/i;
const GOOD_BONES = /^(dragon|superior dragon|lava dragon|wyvern|drake|hydra|dagannoth|wyrm|babydragon|baby dragon) bones$/i;
const PAUSE_MS = 12000;
const BANK_PAUSE_MS = 6 * 60 * 1000;
const BURY_ANIMATION = 827;
const STUCK_MS = 20000;

function createLooter(hub) {
  const { core, api, world, log, config } = hub;
  const settings = { minValue: 25, bankBelowFreeSlots: 3, radius: 10, ...(config.loot ?? {}) };
  const { ItemIdentifiers, Location } = core;
  const manager = core.ItemOnGroundManager ?? api.getItemOnGroundManager?.();
  let Bank = null;
  try {
    Bank = require("../../../src/main/typescript/elvarg/game/model/container/impl/Bank").Bank;
  } catch {
    Bank = null;
  }
  const states = new WeakMap();
  // Counted and logged every 5 minutes ("progressive_loot_stats"), so looting can be checked at a glance.
  const stats = { pickups: 0, buried: 0, banked: 0, since: Date.now() };
  const STATS_MS = 5 * 60 * 1000;
  const stateOf = (player) => {
    let state = states.get(player);
    if (!state) states.set(player, (state = { phase: "idle", target: null, since: 0, lastTile: null, movedAt: 0 }));
    return state;
  };

  const boneCache = new Map();
  function isBone(itemId) {
    if (boneCache.has(itemId)) return boneCache.get(itemId);
    const request = { itemId, bone: null };
    api.emitCustomEvent?.("prayer:bone", request);
    const bone = !!request.bone && request.bone.groundOnly !== true;
    boneCache.set(itemId, bone);
    return bone;
  }
  const value = (itemId, amount) => {
    const definition = core.ItemDefinition?.forId?.(itemId);
    const base = core.ItemDefinition?.forId?.(definition?.unNote?.() ?? itemId) ?? definition;
    return (Number(base?.getGuidePrice?.() ?? 0) || 0) * amount;
  };
  const stackable = (itemId) => core.ItemDefinition?.forId?.(itemId)?.isStackable?.() === true;

  function worthIt(player, ground) {
    const item = ground.getItem?.();
    const id = item?.getId?.() ?? -1;
    const amount = item?.getAmount?.() ?? 1;
    if (id < 0) return false;
    if (id === ItemIdentifiers.COINS || isBone(id)) return true;
    if (HIDE_NAMES.test(String(core.ItemDefinition?.forId?.(id)?.getName?.() ?? ""))) return true;
    // Clue scrolls and caskets (worth nothing on the GE): always (Clues.PlayerBots.js does them).
    if (/^(Clue scroll|Reward casket) \(/i.test(core.ItemDefinition?.forId?.(id)?.getName?.() ?? "")) return true;
    return value(id, amount) >= settings.minValue;
  }

  function roomFor(player, ground) {
    const inventory = player.getInventory();
    const id = ground.getItem().getId();
    if (stackable(id) && inventory.getAmount(id) > 0) return true;
    return inventory.getFreeSlots() > 0;
  }

  function nearbyLoot(player) {
    const here = player.getLocation();
    const owned = manager?.ownedBy?.(player.getUsername()) ?? [];
    return owned
      .filter((ground) => {
        const pos = ground.getPosition?.();
        if (!pos || pos.getZ() !== here.getZ()) return false;
        if (Math.max(Math.abs(pos.getX() - here.getX()), Math.abs(pos.getY() - here.getY())) > settings.radius) return false;
        return !ground.isPendingRemoval?.() && worthIt(player, ground) && roomFor(player, ground);
      })
      .sort((a, b) => here.getDistance(a.getPosition()) - here.getDistance(b.getPosition()));
  }

  function bury(player, itemId) {
    const inventory = player.getInventory();
    if (inventory.getAmount(itemId) <= 0) return;
    inventory.deleteNumber(itemId, 1);
    stats.buried += 1;
    const request = { player, itemId, handled: false };
    api.emitCustomEvent?.("prayer:bury", request);
    try {
      player.performAnimation?.(new core.Animation(BURY_ANIMATION));
    } catch {
      // the animation is only for show
    }
  }

  function walk(player, to, nowMs, reason) {
    if (player.getMovementQueue().size() > 0 || peekMovementRequest(player)) return;
    const state = hub.runtime.entriesByUsername?.get?.(player.getUsername())?.state;
    requestMovement(player, to.x, to.y, { state, nowMs, z: to.z ?? 0, reason, basicPather: true });
  }

  function pause(player, ms, nowMs) {
    player.setAttribute?.(PAUSE_ATTRIBUTE, nowMs + ms);
  }
  function resume(player, state) {
    player.setAttribute?.(PAUSE_ATTRIBUTE, 0);
    state.phase = "idle";
    state.target = null;
  }

  /** Banks everything it carries except its training supplies (food, runes). */
  function depositLoot(player) {
    if (!Bank) return 0;
    const keep = new Set([ItemIdentifiers.TROUT, ItemIdentifiers.AIR_RUNE, ItemIdentifiers.MIND_RUNE, ItemIdentifiers.WATER_RUNE,
      ItemIdentifiers.EARTH_RUNE, ItemIdentifiers.FIRE_RUNE, ItemIdentifiers.CHAOS_RUNE, ItemIdentifiers.DEATH_RUNE].filter(Number.isInteger));
    const inventory = player.getInventory();
    const items = inventory.getItems();
    let banked = 0;
    for (let slot = 0; slot < items.length; slot++) {
      const item = items[slot];
      const id = item?.getId?.() ?? -1;
      if (id < 0 || keep.has(id)) continue;
      try {
        Bank.deposit(player, id, slot, item.getAmount(), true);
        banked += 1;
      } catch {
        // a full bank keeps it
      }
    }
    inventory.refreshItems?.();
    return banked;
  }

  function nearestBank(player) {
    const loc = player.getLocation();
    return world.objectSearch?.findNearestIndexedLocation?.(player, [...BANK_BOOTH_IDS], { regionRadius: 8 }) ?? null;
  }

  /** Something alive is fighting it (a dead monster can stay its "attacker" for a moment). */
  function beingHit(player) {
    const attacker = player.getCombat?.()?.getAttacker?.();
    return !!attacker && (attacker.getHitpoints?.() ?? 0) > 0 && attacker.isRegistered?.() !== false;
  }

  /** One look at one bot (called from the progressive tick). */
  function tick(record, nowMs) {
    if (nowMs - stats.since >= STATS_MS) {
      log("progressive_loot_stats", { pickups: stats.pickups, buried: stats.buried, bankTrips: stats.banked, minutes: 5 });
      stats.pickups = stats.buried = stats.banked = 0;
      stats.since = nowMs;
    }
    const player = record.player;
    if (!player?.isRegistered?.() || !COMBAT_GROUPS.has(record.doing?.group)) return;
    if (record.doing?.group === "slayer") {
      const query = { player, action: "query" };
      api.emitCustomEvent?.("autoskill:managed-work", query);
      if (query.running === true) return;
    }
    if ((player.getHitpoints?.() ?? 1) <= 0 || player.isTeleportingReturn?.()) return;
    const state = stateOf(player);
    const loc = player.getLocation();
    const tile = `${loc.getX()},${loc.getY()},${loc.getZ()}`;
    if (tile !== state.lastTile) {
      state.lastTile = tile;
      state.movedAt = nowMs;
    }
    // Bury what it carries between fights.
    if (!beingHit(player)) {
      for (const item of player.getInventory().getItems()) {
        const id = item?.getId?.() ?? -1;
        if (id >= 0 && isBone(id) && !GOOD_BONES.test(String(core.ItemDefinition?.forId?.(id)?.getName?.() ?? ""))) {
          bury(player, id);
          return;
        }
      }
    }
    if (state.phase === "bank") {
      if (nowMs - state.since > BANK_PAUSE_MS) {
        log("progressive_loot_bank_gave_up", { bot: record.profile.name });
        return resume(player, state);
      }
      const bank = state.target;
      if (!bank) return resume(player, state);
      const away = Math.max(Math.abs(bank.x - loc.getX()), Math.abs(bank.y - loc.getY()));
      if (away <= 2 && (bank.z ?? 0) === loc.getZ()) {
        const banked = depositLoot(player);
        stats.banked += 1;
        hub.addLog?.(record.profile, `Banked ${banked} stacks of loot`);
        return resume(player, state);
      }
      walk(player, bank, nowMs, "loot_bank_walk");
      return;
    }
    // Being hit: fight first. Its own next attack can wait: training already picks a new target
    // within a second of a kill, so the looter claims the bot as soon as there is loot.
    if (beingHit(player)) return;
    if (player.getInventory().getFreeSlots() < settings.bankBelowFreeSlots) {
      const bank = nearestBank(player);
      if (bank) {
        state.phase = "bank";
        state.target = bank;
        state.since = nowMs;
        pause(player, BANK_PAUSE_MS, nowMs);
        clearMovementRequest(player);
        return;
      }
    }
    const loot = nearbyLoot(player)[0];
    if (!loot) {
      if (state.phase === "loot") resume(player, state);
      return;
    }
    if (state.phase !== "loot") {
      state.phase = "loot";
      state.since = nowMs;
    }
    // Something it can't get to (a fence): leave it.
    if (nowMs - state.movedAt > STUCK_MS && nowMs - state.since > STUCK_MS) {
      return resume(player, state);
    }
    pause(player, PAUSE_MS, nowMs);
    const pos = loot.getPosition();
    if (pos.getX() === loc.getX() && pos.getY() === loc.getY()) {
      manager.pickup(player, loot);
      stats.pickups += 1;
      return;
    }
    walk(player, { x: pos.getX(), y: pos.getY(), z: pos.getZ() }, nowMs, "loot_pickup");
  }

  return { tick };
}

module.exports = { createLooter };
