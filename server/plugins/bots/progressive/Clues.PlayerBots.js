"use strict";

/**
 * Clue scrolls, for now: a progressive bot that gets a clue scroll (any tier, beginner to master)
 * completes it on the spot. The scroll becomes its tier's reward casket, which is opened through
 * the server's own Treasure Trails casket code (same reward tables, completion counts, milestones
 * and collection log as a player), and the reward screen is claimed straight into the bag.
 *
 * What it gets: gear it could wear goes to its bank to keep (earned gear may wear it); everything
 * else is sold at the GE price minus the 2% fee, coins to the bank (Lookup > Cash counts it).
 * A clue scroll in the rewards (elite -> master) is done the same way next check.
 */

const path = require("path");
const EarnedGear = require("../lib/EarnedGear.PlayerBots");

const CHECK_EVERY_MS = 3000;
const MIN_FREE_SLOTS = 8;
const GE_FEE = 0.02;
const CLUE_NAME = /^Clue scroll \((beginner|easy|medium|hard|elite|master)\)$/i;
const CASKET_NAME = /^Reward casket \((beginner|easy|medium|hard|elite|master)\)$/i;
const MIMIC_NAME = /^mimic$/i;

function createClues(hub) {
  const { core, log, addLog } = hub;
  const { ItemIdentifiers } = core;
  const trails = path.join(__dirname, "..", "..", "treasuretrails");
  const load = (file) => {
    try {
      return require(path.join(trails, file));
    } catch (error) {
      log("progressive_clues_load_failed", { file, error: String(error?.message ?? error) });
      return null;
    }
  };
  const Caskets = load("trails/Caskets.TreasureTrails");
  const Runtime = load("trails/Runtime.TreasureTrails");
  const Tiers = load("trails/Tiers.TreasureTrails");
  const Beginner = load("beginner/Rewards.BeginnerTreasureTrails");
  const BeginnerRuntime = load("beginner/Runtime.BeginnerTreasureTrails");
  const RewardScreen = load("CasketRewardScreen.plugin");
  const nextCheck = new WeakMap();

  const definition = (id) => core.ItemDefinition?.forId?.(id) ?? null;
  const nameOf = (id) => definition(id)?.getName?.() ?? `item ${id}`;
  const gp = (value) => Math.floor(value).toLocaleString("en-GB");
  const priceOf = (id) => {
    const def = definition(id);
    const base = definition(def?.unNote?.() ?? id) ?? def;
    return Math.max(0, Number(base?.getGuidePrice?.() ?? 0) || 0);
  };

  const casketFor = (tierName) => {
    if (tierName === "beginner") return BeginnerRuntime?.data?.()?.casket ?? null;
    const tier = Tiers?.byName?.get(tierName);
    return tier && Runtime?.data ? Runtime.data(tier)?.casket ?? null : null;
  };
  const opener = (tierName) => (tierName === "beginner" ? Beginner?.open : Caskets?.open);

  /** Wearable, and its levels allow it: kept. */
  function keepable(player, id) {
    const def = definition(definition(id)?.unNote?.() ?? id);
    const slot = def?.getEquipmentType?.()?.getSlot?.() ?? -1;
    if (!(slot >= 0)) return false;
    const requirements = def.getRequirements?.() ?? [];
    const manager = player.getSkillManager();
    const skills = core.Skill?.values?.() ?? [];
    return !requirements.some((required, index) => skills[index] && required > manager.getMaxLevel(skills[index]));
  }

  function counts(player) {
    const map = new Map();
    for (const item of player.getInventory().getItems()) {
      const id = item?.getId?.() ?? -1;
      if (id >= 0 && item.getAmount() > 0) map.set(id, (map.get(id) ?? 0) + item.getAmount());
    }
    return map;
  }

  function bankTab(player) {
    return (player.getBanks?.() ?? []).slice(0, -1).find(Boolean) ?? null;
  }

  /** Opens the casket in `slot` (the clue became it). Returns what landed in the bag. */
  function openCasket(player, slot, tierName) {
    const before = counts(player);
    const open = opener(tierName);
    if (!open) throw new Error("treasure trails not loaded");
    const event = { player, slot, item: player.getInventory().getItems()[slot] };
    open(event);
    if (event.error) throw event.error;
    // The reward screen holds the items until it is closed: claim them now.
    RewardScreen?.settle?.({ player });
    player.getPacketSender?.()?.sendInterfaceRemoval?.();
    const after = counts(player);
    const gained = [];
    for (const [id, amount] of after) {
      const extra = amount - (before.get(id) ?? 0);
      if (extra > 0) gained.push([id, extra]);
    }
    return gained;
  }

  /** Keeps the gear (bank), sells the rest at the GE price. */
  function settle(record, tierName, gained) {
    const player = record.player;
    const inventory = player.getInventory();
    const kept = [];
    const sold = [];
    const alched = [];
    let alchCoins = 0;
    let total = 0;
    for (const [id, amount] of gained) {
      const name = nameOf(id);
      if (CLUE_NAME.test(name) || CASKET_NAME.test(name)) continue; // the next check does it
      if (MIMIC_NAME.test(name)) {
        inventory.deleteNumber(id, amount);
        continue;
      }
      if (id === ItemIdentifiers.COINS) {
        inventory.deleteNumber(id, amount);
        EarnedGear.putAway(player, id, amount);
        kept.push(`${gp(amount)} coins`);
        continue;
      }
      inventory.deleteNumber(id, amount);
      // Ironmen: no GE. Alched from 55 Magic (with nature runes), otherwise kept in the bank.
      if (EarnedGear.isIron(player) && !keepable(player, id)) {
        const banked = definition(id)?.unNote?.() ?? id;
        EarnedGear.putAway(player, banked, amount);
        const done = EarnedGear.alchCasts(player) > 0 ? EarnedGear.highAlch(player, [[banked, amount]]) : null;
        if (done?.casts > 0) {
          alched.push(`${done.casts > 1 ? `${gp(done.casts)} ` : ""}${name}`);
          alchCoins += done.coins;
        } else {
          kept.push(`${amount > 1 ? `${gp(amount)} ` : ""}${name}`);
        }
        continue;
      }
      // Untradeable rewards are kept, never sold.
      if (keepable(player, id) || definition(id)?.isTradeable?.() === false) {
        EarnedGear.putAway(player, definition(id)?.unNote?.() ?? id, amount);
        kept.push(`${amount > 1 ? `${gp(amount)} ` : ""}${name}`);
        continue;
      }
      const coins = Math.floor(priceOf(id) * amount * (1 - GE_FEE));
      sold.push({ itemId: id, amount, coins });
      total += coins;
    }
    inventory.refreshItems?.();
    if (total > 0) {
      const bank = bankTab(player);
      if (bank) bank.adds(ItemIdentifiers.COINS, Math.min(total, 2147483647 - (bank.getAmount(ItemIdentifiers.COINS) ?? 0)));
      else inventory.adds(ItemIdentifiers.COINS, total);
      // Counts as a GE sale (Lookup > Cash: earned at the GE).
      hub.api?.emitCustomEvent?.("bots:ge-sale", { player, sold: sold.map(({ itemId, amount }) => ({ itemId, amount })), total });
    }
    const profile = record.profile;
    profile.clues = { ...(profile.clues ?? {}), [tierName]: (profile.clues?.[tierName] ?? 0) + 1 };
    const parts = [];
    if (kept.length) parts.push(`kept ${kept.join(", ")}`);
    if (sold.length) parts.push(`sold ${sold.length} item${sold.length === 1 ? "" : "s"} for ${gp(total)} coins`);
    if (alched.length) parts.push(`high alched ${alched.join(", ")} for ${gp(alchCoins)} coins`);
    addLog(profile, `Completed a ${tierName} clue scroll${parts.length ? `: ${parts.join("; ")}` : ""}`);
    log("progressive_clue", { bot: profile.name, tier: tierName, kept, sold: sold.map((s) => [s.itemId, s.amount]), coins: total });
  }

  /** Every few seconds: any clue scroll (or casket) in the bag is done now. */
  function tick(record, nowMs) {
    const player = record.player;
    if (!player?.isRegistered?.() || (nextCheck.get(player) ?? 0) > nowMs) return;
    nextCheck.set(player, nowMs + CHECK_EVERY_MS);
    if (player.getHitpoints?.() <= 0) return;
    const inventory = player.getInventory();
    const items = inventory.getItems();
    for (let slot = 0; slot < items.length; slot++) {
      const item = items[slot];
      const id = item?.getId?.() ?? -1;
      if (id < 0 || item.getAmount() < 1) continue;
      const name = nameOf(id);
      const clue = CLUE_NAME.exec(name);
      const casket = clue ? null : CASKET_NAME.exec(name);
      if (!clue && !casket) continue;
      const tierName = (clue ?? casket)[1].toLowerCase();
      const casketId = casket ? id : casketFor(tierName);
      if (!Number.isInteger(casketId)) continue;
      try {
        // Room for the rewards first (a full bag would drop them on the floor): the next bank trip makes it.
        if (inventory.getFreeSlots() < MIN_FREE_SLOTS) return;
        // The scroll becomes its casket in the same slot (scrolls don't stack).
        if (clue) inventory.setItem(slot, new core.Item(casketId, 1));
        const gained = openCasket(player, slot, tierName);
        settle(record, tierName, gained);
      } catch (error) {
        log("progressive_clue_failed", { bot: record.profile.name, tier: tierName, error: String(error?.stack ?? error).slice(0, 600) });
        // Leave it: no retry storm (the scroll or casket stays in the bag).
        nextCheck.set(player, nowMs + 10 * 60 * 1000);
      }
      return; // one per check
    }
  }

  /** A clue scroll item of the tier (the first one its catalogue knows). */
  function scrollFor(tierName) {
    if (tierName === "beginner") return BeginnerRuntime?.data?.()?.scroll ?? null;
    const tier = Tiers?.byName?.get(tierName);
    const byItem = tier && Runtime?.data ? Runtime.data(tier)?.byItem : null;
    return byItem ? byItem.keys().next().value ?? null : null;
  }

  // Test: ::pbotclue <bot> [tier] puts a clue scroll in a progressive bot's bag; it does it within a few seconds.
  hub.api?.registerCommand?.("pbotclue", ({ player, parts }) => {
    const args = (parts ?? []).slice(1);
    const tiers = ["beginner", "easy", "medium", "hard", "elite", "master"];
    const tierName = tiers.includes(String(args[args.length - 1] ?? "").toLowerCase()) ? String(args.pop()).toLowerCase() : "easy";
    const wanted = args.join(" ").replace(/_/g, " ").trim().toLowerCase();
    if (!wanted) {
      player.sendMessage("Usage: ::pbotclue <bot name> [beginner|easy|medium|hard|elite|master]");
      return;
    }
    const record = [...hub.records.values()].find((entry) => entry.profile.name.toLowerCase() === wanted)
      ?? [...hub.records.values()].find((entry) => entry.profile.name.toLowerCase().startsWith(wanted));
    if (!record?.player?.isRegistered?.()) {
      player.sendMessage(`No online progressive bot called ${wanted}.`);
      return;
    }
    const scroll = scrollFor(tierName);
    if (!Number.isInteger(scroll)) {
      player.sendMessage(`No ${tierName} clue scroll found (treasure trails not loaded?).`);
      return;
    }
    record.player.getInventory().forceAdd?.(record.player, new core.Item(scroll, 1)) ?? record.player.getInventory().adds(scroll, 1);
    nextCheck.delete(record.player);
    player.sendMessage(`Gave ${record.profile.name} a ${tierName} clue scroll; see their Lookup > Log in a few seconds.`);
  }, core.PlayerRights?.OWNER, "Give a progressive bot a clue scroll: ::pbotclue <name> [tier]");

  return { tick };
}

module.exports = { createClues };
