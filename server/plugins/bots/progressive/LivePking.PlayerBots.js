"use strict";
/**
 * PKers in the game (kofi, 28 Nov 2026 19:03 to 19:17): "the wildy bots are in the living world in the wildy and not in
 * my world when im around? im at edge and cant see nobody and no fights"; "are the pkers not just living world pkers? why
 * are they seperate with different kits?"; "lets get it done bro".
 *
 * A Living World PKer on a PK trip at the Edgeville ditch in World 1 (living/Pking.Living.js gives that trip a place)
 * comes into the game when a player is near, as any background bot does (Progressive's near mode). This file is what
 * happens next: it puts on the set it took, out of its own bank (the paper bank is on the account by then), and fights
 * on the server's PvP brain (the stock "pvp" activity, brain/pvp/PvpController) at the Edgeville hotspot of its combat
 * level. Nothing is given to it but the food and potions its trip already paid for: the attribute
 * "player-bots:fixed-loadout" stops the PvP brain generating gear or tuning levels (PvpLoadoutPolicy). What it loses in
 * a fight it has lost; what it carries when it leaves goes back to its bank (the Living World's capture at logout).
 * One that has lost its weapon (it died) goes back to the background.
 */
const path = require("path");
const SRC = path.join(__dirname, "..", "..", "..", "src", "main", "typescript", "elvarg");
const FIXED = "player-bots:fixed-loadout";

function createLivePking({ runtime, registry, log, addLog, EarnedGear, logOut, api = null, profileOf = null, maxFights = () => 4 }) {
  let Item = null;
  let Equipment = null;
  const live = new Map(); // name -> { record, since, set }
  function core() {
    Item ??= require(path.join(SRC, "game", "model", "Item")).Item;
    Equipment ??= require(path.join(SRC, "game", "model", "container", "impl", "Equipment")).Equipment;
  }
  function fromBank(player, id, amount) {
    let left = amount;
    for (const tab of EarnedGear.bankTabs(player) ?? []) {
      if (left <= 0) break;
      const take = Math.min(tab.getAmount?.(id) ?? 0, left);
      if (take > 0) {
        tab.deleteNumber(id, take);
        left -= take;
      }
    }
    return amount - left;
  }
  const count = () => {
    // (One just logging in is not registered yet: it is only dropped once it has been gone a while.)
    for (const [name, entry] of live) if (!entry.record.player?.isRegistered?.() && Date.now() - entry.since > 20000) live.delete(name);
    return live.size;
  };

  /** The bot has just logged in beside a player: its set on, the PvP brain's state, and the activity to run. */
  function arrive(record, nowMs) {
    const pk = record.nearPk;
    const player = record.player;
    const profile = record.profile;
    const name = player?.getUsername?.();
    const state = name ? runtime.botStatesByName?.get?.(name) : null;
    const activity = registry.byId.get("pvp");
    if (!pk || !player || !state || !activity) {
      log("living_pk_live_failed", { bot: profile?.name, why: !state ? "no brain state" : !activity ? "no pvp activity" : "no trip" });
      return null;
    }
    core();
    const equipment = player.getEquipment();
    const inventory = player.getInventory();
    let worn = 0;
    let weapon = false;
    const missing = [];
    for (const [slotName, id, amount] of pk.worn ?? []) {
      const slot = Equipment[slotName];
      if (!Number.isInteger(slot) || !Number.isInteger(id)) continue;
      const had = equipment.getItems()[slot];
      if (had?.getId?.() === id) { worn++; if (slot === Equipment.WEAPON_SLOT) weapon = true; continue; }
      const got = fromBank(player, id, Math.max(1, amount || 1)) || (inventory.getAmount(id) > 0 ? (inventory.deleteNumber(id, 1), 1) : 0);
      if (!got) { missing.push(id); continue; }
      if ((had?.getId?.() ?? -1) >= 0) EarnedGear.putAway(player, had.getId(), had.getAmount?.() ?? 1);
      equipment.set(slot, new Item(id, got));
      worn++;
      if (slot === Equipment.WEAPON_SLOT) weapon = true;
    }
    if (!weapon) {
      log("living_pk_live_failed", { bot: profile.name, why: "its set is not in its bank", set: pk.set, missing: missing.slice(0, 6) });
      return null;
    }
    // What it had on it from its last job (ore, tools, teleports) goes into its bank first (kofi, 19:24: "why is their
    // inventory loaded with junk"): a PK trip carries its set's bag and nothing else.
    for (const id of [...new Set((inventory.getItems?.() ?? []).map((item) => item?.getId?.() ?? -1).filter((each) => each >= 0))]) EarnedGear.bankAll(player, id);
    // Its bag: gear switches out of its bank; the food, potions and runes are what the trip paid for as it set off.
    let carried = 0;
    for (const [id, amount] of pk.bag ?? []) {
      if (!Number.isInteger(id) || inventory.getFreeSlots() <= 0) continue;
      const count = Math.max(1, amount || 1);
      const got = fromBank(player, id, count);
      inventory.adds(id, got > 0 ? got : count);
      carried++;
    }
    equipment.refreshItems?.();
    inventory.refreshItems?.();
    try {
      require(path.join(SRC, "game", "model", "equipment", "BonusManager")).BonusManager?.update?.(player);
    } catch { /* its bonuses are worked out at its first hit */ }
    try {
      const { Flag } = require(path.join(SRC, "game", "model", "Flag"));
      player.getUpdateFlag?.()?.flag?.(Flag.APPEARANCE);
    } catch { /* its look updates when it next changes anything */ }
    player.setAttribute?.(FIXED, true);
    // The PvP brain's state: a PvP-only bot at its hotspot, in the set it wears.
    state.mode = "pvp";
    state.autonomy ??= {};
    state.autonomy.allowedAutonomousModes = ["pvp"];
    state.autonomy.nextDecisionAt = nowMs + 2000;
    state.autonomy.nextModeValidationAt = nowMs + 2000;
    state.pvp ??= {};
    Object.assign(state.pvp, { phase: "seeking", nextActionAt: nowMs + 2000, hotspotId: pk.hotspot, loadoutId: pk.set, loadoutPending: false,
      profileId: pk.skill >= 80 ? "elite" : pk.skill >= 55 ? "veteran" : pk.skill >= 25 ? "standard" : "novice",
      targetUsername: null, targetPlayer: null, retreat: null, bankTrip: null });
    // How it fights comes from the PvP brain's own profile for its skill (when it retreats, how much it risks); without
    // these the brain read "retreat at any hitpoints" and ran as each fight began (kofi, 19:24).
    let fighter = null;
    try {
      fighter = require("../behaviours/pvp/PvpProfileRegistry.PlayerBots").getPvpProfile(state.pvp.profileId);
    } catch { fighter = null; }
    Object.assign(state.pvp, { profileId: fighter?.id ?? state.pvp.profileId, engagementStyle: "hotspot", preferredCombatStyle: pk.style ?? "melee",
      escapeThreshold: Number.isFinite(fighter?.retreatHpRatio) ? fighter.retreatHpRatio : 0.25,
      riskTolerance: Number.isFinite(fighter?.riskTolerance) ? fighter.riskTolerance : 0.5,
      confidenceTier: fighter?.confidenceTier ?? state.pvp.profileId });
    if (pk.area) {
      state.roaming ??= {};
      state.roaming.roamBounds = { ...pk.area, z: 0 };
      state.roaming.nextWalkAt = nowMs + 3000;
    }
    live.set(name, { record, since: nowMs, set: pk.set, bag: pk.bag ?? [], combat: pk.combat ?? 3, close: pk.close === true });
    addLog(profile, `Came into the game at the Edgeville ditch in its ${String(pk.set).replace(/_/g, " ")} set (${worn} pieces, ${carried} in the bag)`);
    log("living_pk_live_in", { bot: profile.name, set: pk.set, hotspot: pk.hotspot, worn, carried, missing: missing.length, skill: pk.skill ?? null, live: live.size });
    return activity;
  }

  const worthOf = (id) => {
    try { return Math.max(0, Number(new Item(id, 1).getDefinition?.()?.getValue?.()) || 0); } catch { return 0; }
  };
  /**
   * Out of food (kofi, 28 Nov 19:38: "handle it for me please"): the PvP brain walks it to the Edgeville bank. Once it is
   * out of the Wilderness on that trip it buys its bag again with its own coins (bag, then bank) and goes back; one
   * that cannot pay is done for this trip and goes back to the background.
   */
  function restock(name, entry) {
    const player = entry.record.player;
    const state = runtime.botStatesByName?.get?.(name);
    if (!state?.pvp?.bankTrip) return;
    const at = player.getLocation();
    if (at.getY() >= 3520 && at.getY() <= 3967) return; // still on its way out
    if ((player.getCombat?.()?.getAttacker?.() ?? null) !== null) return;
    const inventory = player.getInventory();
    const needs = [];
    let cost = 0;
    for (const [id, amount] of entry.bag) {
      const short = Math.max(0, (amount || 1) - inventory.getAmount(id));
      if (short > 0) { needs.push([id, short]); cost += worthOf(id) * short; }
    }
    const COINS = 995;
    let coins = inventory.getAmount(COINS);
    for (const tab of EarnedGear.bankTabs(player) ?? []) coins += tab.getAmount?.(COINS) ?? 0;
    if (cost > coins) {
      live.delete(name);
      player.setAttribute?.(FIXED, null);
      addLog(entry.record.profile, "Out of food and cannot pay for more: back to the bank for good this trip");
      log("living_pk_live_out", { bot: entry.record.profile?.name, why: "out of food, cannot pay", cost, coins });
      logOut(entry.record);
      return;
    }
    let pay = cost;
    const held = Math.min(pay, inventory.getAmount(COINS));
    if (held > 0) { inventory.deleteNumber(COINS, held); pay -= held; }
    if (pay > 0) fromBank(player, COINS, pay);
    for (const [id, short] of needs) if (inventory.getFreeSlots() > 0) inventory.adds(id, short);
    inventory.refreshItems?.();
    state.pvp.bankTrip = null;
    state.pvp.retreat = null;
    state.pvp.phase = "seeking";
    state.pvp.nextActionAt = Date.now() + 1500;
    entry.restocks = (entry.restocks ?? 0) + 1;
    addLog(entry.record.profile, `Restocked at the Edgeville bank for ${cost} coins and went back out`);
    log("living_pk_live_restock", { bot: entry.record.profile?.name, cost, items: needs.length, restocks: entry.restocks });
  }
  // Kills in the game count on the PKer's own record (::wd's top PKers), with the gold made and lost for its Lookup.
  try {
    api?.onPlayerDefeated?.((event) => {
      const killer = profileOf?.(event?.killer?.getUsername?.());
      const victim = profileOf?.(event?.victim?.getUsername?.());
      if (event?.killer === event?.victim) return;
      if (killer?.pk?.rec) { killer.pk.rec.kills++; killer.pk.rec.streak = (Number(killer.pk.rec.streak) || 0) + 1; killer.pk.rec.best = Math.max(Number(killer.pk.rec.best) || 0, killer.pk.rec.streak); }
      if (victim?.pk?.rec) { victim.pk.rec.deaths++; victim.pk.rec.streak = 0; }
      if (killer?.pk?.rec || victim?.pk?.rec) log("living_pk_live_kill", { killer: event?.killer?.getUsername?.() ?? null, victim: event?.victim?.getUsername?.() ?? null });
    });
    api?.onPlayerDeathDrops?.((event) => {
      if (!event?.killer || !event.player || event.killer === event.player) return;
      core();
      const killer = profileOf?.(event.killer.getUsername?.());
      const victim = profileOf?.(event.player.getUsername?.());
      if (!killer?.pk?.rec && !victim?.pk?.rec) return;
      let value = 0;
      for (const item of event.items ?? []) value += worthOf(item?.getId?.() ?? item?.id) * (item?.getAmount?.() ?? item?.amount ?? 1);
      value = Math.round(value);
      if (killer?.pk?.rec) killer.pk.rec.won = Math.round((Number(killer.pk.rec.won) || 0) + value);
      if (victim?.pk?.rec) victim.pk.rec.lost = Math.round((Number(victim.pk.rec.lost) || 0) + value);
      api.emitCustomEvent?.("bots:journal-pk-gold", { killer: event.killer.getUsername?.(), victim: event.player.getUsername?.(), value });
    });
  } catch (error) {
    log("living_pk_live_failed", { why: `kill hooks: ${error?.message ?? error}` });
  }
  // Every 5 seconds: one that has no weapon left (it died and came back without its set) goes back to the background.
  const timer = setInterval(() => {
    try {
      core();
      for (const [name, entry] of live) {
        const player = entry.record.player;
        if (!player?.isRegistered?.()) { if (Date.now() - entry.since > 20000) live.delete(name); continue; }
        if ((player.getHitpoints?.() ?? 1) <= 0 || player.isDyingReturn?.() === true) continue;
        const weapon = player.getEquipment().getItems()[Equipment.WEAPON_SLOT];
        if ((weapon?.getId?.() ?? -1) >= 0) {
          restock(name, entry);
          continue;
        }
        if (Date.now() - entry.since < 15000) continue;
        live.delete(name);
        player.setAttribute?.(FIXED, null);
        addLog(entry.record.profile, "Lost its set in the Wilderness: back to the bank");
        log("living_pk_live_out", { bot: entry.record.profile?.name, why: "no weapon (died)", minutes: Math.round((Date.now() - entry.since) / 60000) });
        logOut(entry.record);
      }
    } catch (error) {
      log("living_pk_live_tick_failed", { error: String(error?.stack ?? error) });
    }
  }, 5000);
  timer.unref?.();
  /**
   * At most living.pk.live.fights fights at once (kofi, 28 Nov 20:53: "too many fights are going on at once, lower it to
   * a max of 3 or 4"). Every second: the PKers that are fighting are counted (two to a fight); the rest only look for
   * a fight while there is room for one more, one pair at a time, and otherwise wait (the PvP brain looks for a
   * target when its nextActionAt has passed, so that time is kept ahead for them). A player can still attack anyone.
   */
  const gate = setInterval(() => {
    try {
      const idle = [];
      let fighting = 0;
      for (const [name, entry] of live) {
        const player = entry.record.player;
        if (!player?.isRegistered?.()) continue;
        const combat = player.getCombat?.();
        const state = runtime.botStatesByName?.get?.(name);
        if (!state?.pvp) continue;
        if (combat?.getTarget?.() || combat?.getAttacker?.() || state.pvp.targetUsername) fighting++;
        else idle.push(state);
      }
      const room = Math.max(0, Math.floor(maxFights()) - Math.ceil(fighting / 2));
      const now = Date.now();
      idle.sort(() => Math.random() - 0.5);
      idle.forEach((state, index) => {
        // One seeker a second when there is room; everyone else is held.
        if (room > 0 && index === 0) { if (Number(state.pvp.nextActionAt) > now + 1500) state.pvp.nextActionAt = now; }
        else state.pvp.nextActionAt = now + 4000;
      });
    } catch (error) {
      log("living_pk_live_tick_failed", { error: String(error?.stack ?? error) });
    }
  }, 1000);
  gate.unref?.();
  /** Asked for its next activity while it is in the game for its trip: the PvP brain again, while it has its weapon. */
  function keep(record, nowMs) {
    core();
    const player = record.player;
    const name = player?.getUsername?.();
    const state = name ? runtime.botStatesByName?.get?.(name) : null;
    const armed = (player?.getEquipment?.().getItems()[Equipment.WEAPON_SLOT]?.getId?.() ?? -1) >= 0;
    if (!name || !live.has(name) || !armed || !state?.pvp) {
      log("living_pk_live_keep_no", { bot: record.profile?.name, name: name ?? null, tracked: !!name && live.has(name), armed, state: !!state?.pvp });
      return null;
    }
    state.mode = "pvp";
    state.autonomy ??= {};
    state.autonomy.allowedAutonomousModes = ["pvp"];
    state.pvp.phase = "seeking";
    state.pvp.nextActionAt = nowMs + 1000;
    const kept = live.get(name);
    kept.asked = (kept.asked ?? 0) + 1;
    if (kept.asked <= 3) log("living_pk_live_kept", { bot: record.profile?.name, asked: kept.asked, seconds: Math.round((nowMs - kept.since) / 1000) });
    return registry.byId.get("pvp") ?? null;
  }
  /**
   * May a PKer of this combat level come in now? (kofi, 20:46: "atleast half of them are close level to the player".)
   * One within 6 levels of the player always may. Anyone else only while they are the smaller half, and only with
   * someone to fight: at the ditch a fight needs levels within the Wilderness level of each other (2 or 3 there).
   */
  function wants(combat, viewer, max = 30) {
    if (Math.abs(combat - viewer) <= 6) return true;
    let close = 0;
    let others = 0;
    let partner = false;
    let alone = 0;
    const far = [];
    for (const entry of live.values()) {
      if (entry.close) { close++; continue; }
      others++;
      far.push(entry.combat);
      if (Math.abs(entry.combat - combat) <= 3) partner = true;
    }
    for (const level of far) if (far.filter((each) => Math.abs(each - level) <= 3).length < 2) alone++;
    // (kofi, 20:50: "okay not half, just a few atleast 1 or 2": two places are kept for PKers of the player's level.)
    if (live.size >= max - Math.max(0, 2 - close)) return false;
    return partner || alone === 0;
  }
  return { arrive, count, keep, wants };
}

module.exports = { createLivePking };
