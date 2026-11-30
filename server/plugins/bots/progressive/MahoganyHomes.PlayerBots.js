"use strict";

/**
 * Live Construction for progressive bots: Mahogany Homes contracts in Varrock (server custom, kofi, 2026-11-26 03:16:
 * "implement construction ... into both live and living world"; Fable watchdog).
 *
 * Kofi's rule stands (bots don't use a player-owned house), so Construction is trained the way players do without one:
 * Mahogany Homes (plugins/skills/construction/MahoganyHomes.Construction.js, the server's own). A bot:
 *   1. buys a saw, a hammer, planks of its tier (plain / oak / teak / mahogany at 1 / 20 / 50 / 70) and steel bars at the
 *      Grand Exchange (what it already owns comes out of its bank first), and has the starter house the contractors ask
 *      for (the game's "construction:grant-house", paid for with the Wiki's 1,000 coins);
 *   2. walks to Marlo in Varrock and takes a contract of its tier (the plugin's own `assign`). Only Varrock's three homes
 *      for now: a contract for another city is handed back and asked for again, so every trip is a short walk it can make;
 *   3. walks to the client's home and does the work, a hotspot every few seconds, through the plugin's own handler
 *      (`hotspotOption`: the planks and bars used, the animation, the Construction XP), in place rather than by walking to
 *      each piece of furniture (homes have two floors; the route quests do their parts the same way);
 *   4. talks to the client for the contract's XP, Carpenter points and the cup of tea, and goes back to Marlo while it
 *      has planks for another.
 * At most MAX_BOTS do this at once (a new live activity: kept small until it has proved itself). Not for ironmen yet
 * (they would have to make their own planks). Everything that goes wrong ends the trip with the contract handed back.
 */
const MAX_BOTS = 8;
const CITIES = new Set(["varrock"]);
const CONTRACTOR = { name: "Marlo", id: 10429, at: { x: 3241, y: 3471, z: 0 } };
const PLANKS = 18;
const STEEL_BARS = 2;
const WORK_MS = 2400;
const PHASE_MS = 5 * 60 * 1000;
const MAX_CONTRACTS = 3;
const WORK_STATES = new Set([1, 3, 4]); // broken, old furniture, an empty space

function createMahoganyHomes({ core, api, log, helpers, addLog, noteProblem }) {
  const { World, ItemIdentifiers: I, Skill } = core;
  // The server's Mahogany Homes module is only asked for once the game is running (a bot is planning): required while
  // the plugins were still loading, it pulled Construction's files in before their own plugin had set them up, and
  // Construction.plugin.js failed to initialise (03:27, fixed 03:31).
  let Homes = null;
  let homesTriedAt = 0;
  const bornAt = Date.now();
  function loadHomes() {
    if (Homes) return Homes;
    const now = Date.now();
    if (now - bornAt < 90000 || now - homesTriedAt < 60000) return null;
    homesTriedAt = now;
    try {
      const loaded = require("../../skills/construction/MahoganyHomes.Construction");
      if (loaded?.assign && loaded?.TIERS) Homes = loaded;
    } catch (error) {
      log("progressive_mahogany_load_failed", { error: String(error?.message ?? error) });
    }
    return Homes;
  }
  let EarnedGear = null;
  try {
    EarnedGear = require("../lib/EarnedGear.PlayerBots");
  } catch {
    EarnedGear = null;
  }
  const ready = () => !!(loadHomes() && Homes?.assign && Homes?.contractOf && Homes?.hotspotOption && Homes?.talkToClient && Homes?.TIERS && helpers?.walk && helpers?.stepBuy);
  const active = new Map(); // bot name -> player
  const levelOf = (player) => player.getSkillManager().getCurrentLevel(Skill.CONSTRUCTION);
  const tierIndex = (player) => {
    const level = levelOf(player);
    let index = 0;
    Homes.TIERS.forEach((tier, at) => { if (level >= tier.level) index = at; });
    return index;
  };
  const kit = (player) => {
    const tier = Homes.TIERS[tierIndex(player)];
    return [[I.SAW, 1], [I.HAMMER, 1], [tier.plank, PLANKS], [I.STEEL_BAR, STEEL_BARS]];
  };
  /**
   * The kit in its bag. The GE step makes room by banking what the bag held, and a hammer it already owned went back to
   * the bank with the rest: every first trip ended "out of planks" with no hammer to work with (03:34).
   */
  function packKit(player) {
    const inventory = player.getInventory();
    for (const [id, amount] of kit(player)) {
      const short = Math.min(amount, has(player, id)) - inventory.getAmount(id);
      try {
        if (short > 0 && EarnedGear?.withdraw) EarnedGear.withdraw(player, id, short);
      } catch {
        // checked below
      }
    }
    inventory.refreshItems?.();
    return inventory.getAmount(I.SAW) > 0 && inventory.getAmount(I.HAMMER) > 0;
  }
  const has = (player, id) => (EarnedGear?.total ? EarnedGear.total(player, id) : player.getInventory().getAmount(id));
  const liveCount = () => {
    let count = 0;
    for (const [name, player] of active) {
      if (player?.isRegistered?.()) count++;
      else active.delete(name);
    }
    return count;
  };

  /** Whether this bot may start a Mahogany Homes trip now. */
  function available(player) {
    if (!ready() || !EarnedGear || EarnedGear.isIron(player)) return false;
    const name = String(player.getUsername?.() ?? "").toLowerCase();
    if (!active.has(name) && liveCount() >= MAX_BOTS) return false;
    if (levelOf(player) >= 99) return false;
    // It can pay for what it lacks, with something left over.
    const cost = kit(player).reduce((sum, [id, amount]) => sum + Math.max(0, amount - has(player, id)) * (helpers.geBuyPrice?.(id) ?? 0), 0);
    return (helpers.coinsTotal?.(player) ?? 0) >= cost + 30000;
  }

  function activityFor(record) {
    const runs = new WeakMap();
    const abandon = (player) => {
      try {
        if (Homes.contractOf(player)) Homes.setContract(player, null);
      } catch {
        // the contract stays for a player-style finish later
      }
    };
    const fail = (player, run, why) => {
      abandon(player);
      addLog?.(record.profile, `Gave up on Mahogany Homes (${why})`);
      log("progressive_mahogany_failed", { bot: record.profile.name, phase: run?.phase ?? null, why });
      noteProblem?.(record, "quest_failed", { why: `mahogany homes: ${why}`, quest: "mahogany_homes", step: run?.phase ?? null });
      runs.delete(player);
      active.delete(String(record.profile.name).toLowerCase());
      return "failed";
    };
    const enter = (run, phase, nowMs) => {
      run.phase = phase;
      run.since = nowMs;
      run.at = null;
      run.tries = 0;
      run.near = {};
      record.questStep = `Mahogany Homes: ${phase}`;
    };
    const action = {
      id: "mahogany_homes",
      update(ctx) {
        const { player, state, nowMs } = ctx;
        if (!ready()) return "failed";
        if (player.getHitpoints?.() <= 0 || player.isTeleportingReturn?.()) return "running";
        let run = runs.get(player);
        if (!run) {
          run = { contracts: 0, startXp: player.getSkillManager().getExperience?.(Skill.CONSTRUCTION) ?? 0, buy: { profile: record.profile } };
          runs.set(player, run);
          active.set(String(record.profile.name).toLowerCase(), player);
          enter(run, "buying planks", nowMs);
          // The contractors only deal with someone who has a house (the server's rule): the starter house, paid for.
          try {
            const request = { player, granted: false };
            api?.emitCustomEvent?.("construction:grant-house", request);
            if (request.granted) {
              if (EarnedGear?.takeSome) EarnedGear.takeSome(player, I.COINS, 1000);
              addLog?.(record.profile, "Bought a house from the estate agent (1,000 coins) to work for Mahogany Homes");
            }
          } catch (error) {
            log("progressive_mahogany_house_failed", { bot: record.profile.name, error: String(error?.message ?? error) });
          }
        }
        run.progress = true;
        if (nowMs - run.since > PHASE_MS) return fail(player, run, `${run.phase} took too long`);

        if (run.phase === "buying planks") {
          const result = helpers.stepBuy(ctx, run.buy, { items: () => kit(player) });
          if (result === "failed") return fail(player, run, run.buy.failed ?? "couldn't buy the planks");
          if (result === "next") {
            if (!packKit(player)) return fail(player, run, "no saw or hammer in its bag after shopping");
            enter(run, "getting a contract", nowMs);
          }
          return "running";
        }

        if (run.phase === "getting a contract") {
          if (helpers.driveDialogue(player, [])) return "running";
          const contract = Homes.contractOf(player);
          const home = contract ? Homes.HOMES.find((entry) => entry.key === contract.home) : null;
          if (contract && home && CITIES.has(home.city) && home.area) {
            run.home = home;
            addLog?.(record.profile, `Mahogany Homes: a ${String(Homes.TIERS[contract.tier]?.name ?? "").toLowerCase()} contract in ${home.city.replace(/^./, (first) => first.toUpperCase())}`);
            enter(run, "walking to the home", nowMs);
            return "running";
          }
          if (!helpers.walk(player, state, CONTRACTOR.at, nowMs, 5, "mahogany_walk") && !helpers.nearEnough(player, run.near, CONTRACTOR.at, nowMs)) return "running";
          run.at ??= nowMs;
          if (nowMs - run.at < WORK_MS) return "running";
          run.at = nowMs;
          if (++run.tries > 12) return fail(player, run, "no Varrock contract after 12 tries");
          // A contract for another city: handed back, and another asked for.
          if (contract) Homes.setContract(player, null);
          Homes.assign(player, CONTRACTOR.id, tierIndex(player));
          return "running";
        }

        if (run.phase === "walking to the home") {
          const area = run.home.area;
          const to = { x: Math.floor((area.minX + area.maxX) / 2), y: Math.floor((area.minY + area.maxY) / 2), z: 0 };
          const here = player.getLocation();
          const inside = here.getX() >= area.minX - 2 && here.getX() <= area.maxX + 2 && here.getY() >= area.minY - 2 && here.getY() <= area.maxY + 2;
          if (!inside && !helpers.walk(player, state, to, nowMs, 6, "mahogany_walk") && !helpers.nearEnough(player, run.near, to, nowMs)) return "running";
          helpers.stopAutoWalk?.(player);
          enter(run, "working on the home", nowMs);
          return "running";
        }

        if (run.phase === "working on the home") {
          run.at ??= nowMs;
          if (nowMs - run.at < WORK_MS) return "running";
          run.at = nowMs;
          const contract = Homes.contractOf(player);
          if (!contract) return fail(player, run, "the contract is gone");
          if (!Homes.remaining(contract)) {
            enter(run, "talking to the client", nowMs);
            return "running";
          }
          const hotspot = run.home.hotspots.find((entry) => WORK_STATES.has(contract.states[entry.index]));
          if (!hotspot) return fail(player, run, "work left that isn't on the home");
          const before = contract.states[hotspot.index];
          Homes.hotspotOption({ player, objectId: hotspot.loc });
          if (Homes.contractOf(player)?.states?.[hotspot.index] === before && ++run.tries > 3) {
            const inventory = player.getInventory();
            log("progressive_mahogany_stuck", { bot: record.profile.name, hotspot: hotspot.index, kind: hotspot.kind, state: before, tier: contract.tier,
              planks: inventory.getAmount(Homes.TIERS[contract.tier].plank), bars: inventory.getAmount(I.STEEL_BAR), saw: inventory.getAmount(I.SAW), hammer: inventory.getAmount(I.HAMMER) });
            return fail(player, run, "out of planks or steel bars");
          }
          return "running";
        }

        if (run.phase === "talking to the client") {
          const contract = Homes.contractOf(player);
          if (!contract) {
            // Paid: the contract's XP and points are in.
            run.contracts++;
            const tier = Homes.TIERS[tierIndex(player)];
            if (run.contracts >= MAX_CONTRACTS || player.getInventory().getAmount(tier.plank) < 10 || !available(player)) {
              const xp = (player.getSkillManager().getExperience?.(Skill.CONSTRUCTION) ?? 0) - run.startXp;
              addLog?.(record.profile, `Mahogany Homes: ${run.contracts} contract${run.contracts === 1 ? "" : "s"} done${xp > 0 ? `, +${Math.floor(xp).toLocaleString("en-GB")} Construction XP` : ""}`);
              log("progressive_mahogany_done", { bot: record.profile.name, contracts: run.contracts, xp: Math.floor(xp) });
              runs.delete(player);
              active.delete(String(record.profile.name).toLowerCase());
              record.questStep = null;
              return "success";
            }
            enter(run, "getting a contract", nowMs);
            return "running";
          }
          if (helpers.driveDialogue(player, ["yes"])) return "running";
          run.at ??= 0;
          if (nowMs - run.at < WORK_MS) return "running";
          run.at = nowMs;
          if (++run.tries > 20) return fail(player, run, "the client didn't pay");
          const npc = World.getNpcsNear?.(player.getLocation(), 28, player.getPrivateArea?.() ?? null)
            ?.find((candidate) => candidate.getId?.() === run.home.client);
          // The client is somewhere in the home (perhaps upstairs): spoken to from where it stands.
          Homes.talkToClient({ player, npcId: run.home.client, npc: npc ?? { getId: () => run.home.client } });
          return "running";
        }
        return fail(player, run, `unknown phase ${run.phase}`);
      },
      stop(ctx) {
        runs.delete(ctx.player);
        active.delete(String(record.profile.name).toLowerCase());
        record.questStep = null;
        helpers.stopAutoWalk?.(ctx.player);
      },
      madeProgress(ctx) {
        const run = runs.get(ctx.player);
        if (!run?.progress) return false;
        run.progress = false;
        return true;
      },
      describe(ctx) {
        return `mahogany homes: ${runs.get(ctx.player)?.phase ?? "starting"}`;
      },
    };
    return { id: "mahogany_homes", label: "Mahogany Homes", resolver: false, resolves: null, mode: "questing", capacity: 100000, repeat: false,
      ephemeral: false, manual: true, failureCooldownMs: 30 * 60 * 1000, requires: [], setup: [], actions: [action], produces: [], site: null };
  }

  return { available, activityFor, liveCount, ready };
}

module.exports = { createMahoganyHomes };
