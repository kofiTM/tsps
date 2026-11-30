"use strict";

/**
 * Server custom (kofi, 2026-11-23): the progressive bots' auto-skill groups (fletching, smithing, cooking,
 * firemaking, farming, herblore, prayer), run through Auto-skill (plugins/0-tsps-autoskill, from Luka's tsps bot
 * framework) the way his Living World bodies run theirs: `autoskill:managed-work` with the bot as the player, so
 * the clicks, levels, tools, XP and banking are the skills' own, exactly as for a player who presses Start.
 *
 * spec.skill: the skill. The methods come from plugins/bots/data/autoskill-methods.json (Luka's catalogue of
 * training methods, kept to sites on the bots' land); each has a level, tools, inputs, and either a make recipe
 * (made from the bank at the station near it: an anvil, a range, a furnace, or in the bag) or a gather job (farm
 * patches).
 *
 * Which method: the highest-level one its level and quests allow that it already has the tools and inputs for
 * (bag and bank), skipping methods that failed in the last AVOID_MS. None ready: of its best few methods, the one
 * whose inputs cost least goes on its shopping list (EarnedGear.stock, urgent: two inventories' worth) and the
 * action fails, so the planner's GE trip buys them (as Craft.PlayerBots.js does).
 *
 * Then it walks to the method's nearest site it may use, and starts the job. While Auto-skill runs it the action
 * is "running" (progress = XP coming in); when the job ends, any XP gained is "success" (the activity banks next),
 * none is "failed" with Auto-skill's own reason in the log, and that method is avoided for a while.
 */

const { playerState } = require("../ActionState.PlayerBots");
// Server custom (kofi, 2026-11-25): tanning (a method with `tan`: the tanner's row) clicks the tanning interface.
let PluginManager = null;
try {
  PluginManager = require(require("path").join(__dirname, "..", "..", "..", "..", "src", "main", "typescript", "elvarg", "plugins", "PluginManager")).PluginManager;
} catch {
  PluginManager = null;
}
const TANNING_GROUP = 324;
const TAN_WAIT_MS = 20000;
const EarnedGear = require("../../lib/EarnedGear.PlayerBots");
let TeamBank = null;
try { TeamBank = require("../../lib/TeamBank.PlayerBots"); } catch { TeamBank = null; }
const onTeam = (player) => Boolean(TeamBank?.teamBankOf?.(player));
const { allowedAt } = require("../AreaLimit.PlayerBots");
const { clearMovementRequest, peekMovementRequest, requestMovement } = require("../../behaviours/navigation/Navigation.PlayerBots");

// Watchdog (2026-11-26 18:05): the cooking site "barbarian-fire" (fire 43475 at 3106,3432) is out of the catalogue: every
// logged cooking "station produced nothing" (21 of 21) was at that fire, none at a range. Cause not found.
let METHODS = [];
try {
  METHODS = require("../../data/autoskill-methods.json").methods ?? [];
} catch {
  METHODS = [];
}

const ARRIVE = 6;
const WALK_STALL_MS = 120000;
const AVOID_MS = 20 * 60 * 1000;
const GROWING_WAIT_MS = 40 * 60 * 1000;
// Of the best methods its level allows, how many are weighed for price when it has to buy (the cheapest wins).
const SHOP_AMONG = 3;
const INVENTORY = 28;
const TRIPS_TO_BUY = 2;
// A job that gives no XP for this long is stopped (stuck at a station, an empty patch).
const NO_XP_MS = 3 * 60 * 1000;
const AVOID_ATTRIBUTE = "bot:autoskill-avoid";

const tileOf = (loc) => ({ x: loc.getX(), y: loc.getY(), z: loc.getZ() });
const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

// Kofi, 2026-11-27 22:03 ("make sure its bonfire firemaking at g.e and not lines"): a firemaking method with `bonfire`
// ({ spots: [[x, y, z] ...], bank: [[x, y, z] ...] }) is one fire the bots keep going together, as the Grand
// Exchange's own bonfire bots did (ge/GeHub.PlayerBots.js updateBonfire). The first bot there walks onto the spot and
// lights one log (the Firemaking plugin's own lighting); after that every log is added to that fire through
// Auto-skill's "make:tend" recipe, which turns it into a Forester's Campfire that lasts while it is fed. Each bot
// stands on its own tile beside the fire; out of logs it walks to the booths, fills its bag and comes back to its
// tile. A fire that has gone out is lit again by the next bot that needs it. Nothing is ever lit in a line.
const BONFIRES = new Map(); // the spots (as text) -> { spot, lighter, since, failures, offUntil, tiles: Map(player -> "x,y") }
const BONFIRE_LIGHT_MS = 25000;
const BONFIRE_RING = [[0, -1], [1, 0], [-1, 0], [0, 1], [1, -1], [-1, -1], [1, 1], [-1, 1]];
let firemakingPlugin; // plugins/skills/Firemaking.plugin.js, looked up at the first bonfire
function firemaking() {
  if (firemakingPlugin !== undefined) return firemakingPlugin;
  try {
    firemakingPlugin = require("../../../skills/Firemaking.plugin");
  } catch {
    firemakingPlugin = null;
  }
  return firemakingPlugin;
}

/**
 * Server custom (kofi, 2026-11-23): atlas mode (spec.atlas: woodcutting, mining, fishing, thieving, agility). The bot
 * uses Auto-skill as a player does with its window: the world's jobs for the skill (the atlas's rows, the whole map),
 * the best few its level allows that need nothing it lacks (one of them, so bots spread out), that job's nearest place
 * it may go, and the trip the window plans for it: the bank on the way, the tools out, Auto-skill's walk there, the
 * run, banking when full (autoskill:managed-work "jobs", "places", "trip"). A tool it lacks for its best job goes on
 * its GE list (the planner's GE trip buys it), as supplies do in recipe mode. Running while Auto-skill runs it
 * (progress: XP, or the walk moving); stopped when the planner moves it on.
 */
const ATLAS_SKIP = /^(drift|salvage|star|mlm|farm|build|altar|rumour):/;
const ATLAS_AMONG = 3;
const ATLAS_NO_PROGRESS_MS = 4 * 60 * 1000;
const CONSUMED_STOCK = { low: 100, buy: 1000 };
const FIGHT_FOOD = 20;
// A fight trip ends when the bot is below this share of its Hitpoints with no food left in its bag.
const FIGHT_HURT = 0.5;

// Server custom (kofi, 2026-11-24): the Gemstone Crab (Auto-skill's gemcrab.js) is the bots' AFK combat training: a
// fighting bot that can get there (Children of the Sun done) goes to it while fewer than the wanted number are there,
// 5 to 10 at a time (re-picked every half an hour), so most of the time 5-10 bots are training on it.
const GEM_CRAB_KEY = "gemcrab:train";
const GEM_CRAB_WANTED = { min: 5, max: 10, everyMs: 30 * 60 * 1000 };
const GEM_CRAB_SEEN_MS = 90 * 1000;
const gemCrabSeen = new Map();
const gemCrabTarget = { count: 0, until: 0 };
function gemCrabWanted(nowMs) {
  if (nowMs >= gemCrabTarget.until) {
    gemCrabTarget.count = GEM_CRAB_WANTED.min + Math.floor(Math.random() * (GEM_CRAB_WANTED.max - GEM_CRAB_WANTED.min + 1));
    gemCrabTarget.until = nowMs + GEM_CRAB_WANTED.everyMs;
  }
  return gemCrabTarget.count;
}
function gemCrabCount(nowMs) {
  let count = 0;
  for (const [player, at] of gemCrabSeen) {
    if (nowMs - at > GEM_CRAB_SEEN_MS || player.isRegistered?.() === false) gemCrabSeen.delete(player);
    else count++;
  }
  return count;
}

function createAtlasAction(spec, world) {
  const core = world.core;
  const skillEnum = core.Skill?.[String(spec.skill ?? "").toUpperCase()];
  const skillName = spec.fight ? "Combat" : String(spec.skill ?? "").replace(/^./, (first) => first.toUpperCase());
  // Server custom (kofi, 2026-11-24): spec.fight: combat training through Auto-skill's fights (the atlas's Combat rows,
  // a monster's combat level as the row's level). Progress is XP in any combat skill.
  const COMBAT_SKILLS = ["ATTACK", "STRENGTH", "DEFENCE", "RANGED", "MAGIC", "HITPOINTS"].map((name) => core.Skill?.[name]).filter(Boolean);
  const combatLevel = (player) => Number(player.getSkillManager().getCombatLevel?.() ?? 3);
  const hurtWithoutFood = (player) => {
    const max = Number(player.getSkillManager().getMaxLevel(core.Skill?.HITPOINTS) ?? 10) || 10;
    if (Number(player.getHitpoints?.() ?? max) >= max * FIGHT_HURT) return false;
    const foods = new Set(EarnedGear.foodsFor(player));
    return !player.getInventory().getItems().some((item) => item && foods.has(item.getId()));
  };
  const emit = (name, request) => {
    world.emitCustomEvent?.(name, request);
    return request;
  };
  const managed = (player, action, options = {}) => emit("autoskill:managed-work", { ...options, action, player });
  const level = (player) => (spec.fight ? combatLevel(player) : player.getSkillManager().getMaxLevel(skillEnum));
  const xpOf = (player) => (spec.fight
    ? COMBAT_SKILLS.reduce((sum, skill) => sum + Number(player.getSkillManager().getExperience?.(skill) ?? 0), 0)
    : Number(player.getSkillManager().getExperience?.(skillEnum) ?? 0));
  const stateFor = (player) => playerState(action, player, () => ({
    job: null, started: false, startXp: 0, lastXp: 0, lastAt: null, progressAt: 0, moved: false, reason: null,
  }));
  const avoided = (player) => {
    let map = player.getAttribute?.(AVOID_ATTRIBUTE);
    if (!(map instanceof Map)) {
      map = new Map();
      player.setAttribute?.(AVOID_ATTRIBUTE, map);
    }
    return map;
  };
  const usableFor = (player, need) => (need.items ?? []).filter((item) => !item.skill ||
    player.getSkillManager().getMaxLevel(core.Skill?.[String(item.skill).toUpperCase()]) >= (item.level ?? 1));

  /**
   * What its best job lacks, bought or saved for (kofi, 2026-11-23): the best job its level allows is often shut only
   * by an item (a harpoon for sharks, feathers for fly fishing, a better axe). A tool goes on its wish list (the
   * cheapest that works, so it saves for a harpoon, not a dragon one): bought on the next GE trip when it can afford
   * it, else its savings goal (money-making weighs more until it can). Bait and the like go on its supply list.
   * Its old wants for this skill are cleared first, so they follow its best job.
   */
  function wantFor(player, row) {
    const prefix = `autoskill:${skillName}:`;
    for (const key of [...EarnedGear.wishes(player).keys()]) if (key.startsWith(prefix)) EarnedGear.wishes(player).delete(key);
    for (const key of [...EarnedGear.needs(player).keys()]) if (key.startsWith(prefix)) EarnedGear.needs(player).delete(key);
    if (!row || !/^Needs /.test(String(row.locked ?? ""))) return [];
    const price = (id) => Number(core.ItemDefinition?.forId?.(id)?.getValue?.() ?? 0) || 1;
    const wanted = [];
    for (const need of managed(player, "tools", { key: row.key }).tools ?? []) {
      const usable = usableFor(player, need).map((item) => item.id).filter(Number.isInteger);
      if (!usable.length || usable.some((id) => EarnedGear.total(player, id) > 0)) continue;
      if (need.consumed) {
        EarnedGear.stock(player, `${prefix}${need.label}`, [usable[0]], CONSUMED_STOCK);
      } else {
        const cheapestFirst = [...usable].sort((a, b) => price(a) - price(b));
        EarnedGear.wish(player, `${prefix}${need.label}`, cheapestFirst[0], { kind: "tool", candidates: cheapestFirst });
      }
      wanted.push(need.label);
    }
    return wanted;
  }

  /** The Gemstone Crab as its fight, while fewer than the wanted number of bots are on it; else null. */
  function gemCrabJob(player, nowMs) {
    if (!spec.fight || (avoided(player).get(`atlas:${GEM_CRAB_KEY}`) ?? 0) > nowMs) return null;
    if (gemCrabCount(nowMs) >= gemCrabWanted(nowMs)) return null;
    const quest = emit("quest:is-complete", { player, key: "children_of_the_sun", complete: false });
    if (!quest.complete) return null;
    const places = managed(player, "places", { key: GEM_CRAB_KEY }).places ?? [];
    const place = places.find((each) => !each.locked && !each.wild);
    if (!place) return null;
    gemCrabSeen.set(player, nowMs);
    return { key: GEM_CRAB_KEY, label: "Gemstone Crab", place };
  }

  /** Its next job ({ key, label, place }), or null with bot.reason. */
  function choose(player, bot, nowMs) {
    const crab = gemCrabJob(player, nowMs);
    if (crab) return crab;
    const rows = managed(player, "jobs", { skill: skillName }).rows;
    if (spec.fight && !EarnedGear.hasFood(player) && !player.getInventory().getItems().some((item) => item && EarnedGear.foodsFor(player).includes(item.getId()))) {
      bot.reason = "no food to fight with";
      return null;
    }
    if (!rows) {
      bot.reason = "Auto-skill's atlas isn't ready";
      return null;
    }
    const lv = level(player);
    const avoid = avoided(player);
    // A fight: monsters from about half its combat level to a few above it (as combat training's stages had them).
    const low = Math.max(1, Math.floor(lv / 2) - 2);
    const high = lv + (lv < 10 ? 3 : 5);
    const fit = rows.filter((row) => row.family === "gather" && Boolean(row.fight) === Boolean(spec.fight) && !row.minigame && !row.local && !ATLAS_SKIP.test(row.key)
      && (row.places ?? 0) > 0 && (spec.fight ? (row.level ?? 1) >= low && (row.level ?? 1) <= high && !/duck/i.test(row.label ?? "") : (row.level ?? 1) <= lv)
      && (avoid.get(`atlas:${row.key}`) ?? 0) <= nowMs)
      .sort((a, b) => (b.level ?? 1) - (a.level ?? 1));
    // The best job of all, if an item is all that shuts it: bought or saved for, while it trains on what it can.
    const wanted = wantFor(player, fit[0]);
    if (wanted.length && wanted.join() !== bot.wantedNote) {
      bot.wantedNote = wanted.join();
      world.emitCustomEvent?.("bots:progress-note", { player, text: `Wants ${wanted.join(" and ")} for ${fit[0].label} (buying or saving up)` });
    }
    const open = fit.filter((row) => !row.locked);
    // Its best few, one of them at random (bots spread over jobs rather than queueing at one tree).
    for (const row of [...open.slice(0, ATLAS_AMONG)].sort(() => Math.random() - 0.5).concat(open.slice(ATLAS_AMONG))) {
      const places = managed(player, "places", { key: row.key }).places ?? [];
      const place = places.find((each) => !each.locked && !each.wild && !each.atBank && allowedAt(player, each.x, each.y, each.z ?? 0));
      if (place) return { key: row.key, label: row.label, place };
      avoid.set(`atlas:${row.key}`, nowMs + AVOID_MS);
    }
    bot.reason = wanted.length ? `${fit[0].label} needs ${wanted.join(" and ")} (buying or saving up)`
      : fit.length ? `nowhere it may go for ${skillName.toLowerCase()}` : `no ${skillName.toLowerCase()} job at its level`;
    return null;
  }

  /** The job's tools and bait in the bag (out of its bank), the rest banked. A tool it has none of: its name. */
  function packKit(player, job) {
    const inventory = player.getInventory();
    const worn = (id) => (player.getEquipment?.()?.getAmount?.(id) ?? 0) > 0;
    const keep = new Set();
    const coins = core.ItemIdentifiers?.COINS;
    if (Number.isInteger(coins)) keep.add(coins);
    let lacking = null;
    for (const need of managed(player, "tools", { key: job.key }).tools ?? []) {
      const usable = usableFor(player, need).map((item) => item.id).filter(Number.isInteger);
      const carried = usable.find((id) => inventory.getAmount(id) > 0 || worn(id));
      if (carried != null) {
        keep.add(carried);
        continue;
      }
      const banked = usable.find((id) => EarnedGear.total(player, id) > 0);
      if (banked == null) {
        lacking ??= need.label;
        continue;
      }
      keep.add(banked);
      EarnedGear.withdraw(player, banked, need.consumed ? Math.min(1000, EarnedGear.total(player, banked)) : 1);
    }
    // Server custom (kofi, 2026-11-25): its teleport tablets go with it (up to 3 of each it owns, out of its bank), so
    // Auto-skill's walks can start with one (teleports.js); no house tablets for bots for now (2026-11-24: 5 of them).
    for (const name of ["VARROCK_TELEPORT", "FALADOR_TELEPORT", "CAMELOT_TELEPORT", "LUMBRIDGE_TELEPORT"]) {
      const tab = core.ItemIdentifiers?.[name];
      if (!Number.isInteger(tab) || EarnedGear.total(player, tab) <= 0) continue;
      keep.add(tab);
      if (inventory.getAmount(tab) <= 0) EarnedGear.withdraw(player, tab, 3);
    }
    // And a dramen or lunar staff it owns (the house's fairy ring takes it with one carried).
    for (const id of [core.ItemIdentifiers?.DRAMEN_STAFF, core.ItemIdentifiers?.LUNAR_STAFF].filter(Number.isInteger)) {
      const worn = (player.getEquipment?.()?.getAmount?.(id) ?? 0) > 0;
      if (worn || EarnedGear.total(player, id) <= 0) continue;
      keep.add(id);
      if (inventory.getAmount(id) <= 0) EarnedGear.withdraw(player, id, 1);
      break;
    }
    // A fight: food out of the bank too (its best it owns, up to FIGHT_FOOD); Auto-skill eats it as a player's run does.
    if (spec.fight) {
      for (const id of EarnedGear.foodsFor(player)) {
        if (EarnedGear.total(player, id) <= 0) continue;
        keep.add(id);
        if (inventory.getAmount(id) < FIGHT_FOOD) EarnedGear.withdraw(player, id, FIGHT_FOOD);
        break;
      }
      // Server custom (kofi, 2026-11-25): potions too (Auto-skill drinks them: prayer below 30%, a boost worn off):
      // prayer potions first (or super restores), then the combat potion for its style, best dose first.
      const POTIONS = [
        [["PRAYER_POTION_4_", "PRAYER_POTION_3_", "PRAYER_POTION_2_", "PRAYER_POTION_1_", "SUPER_RESTORE_4_", "SUPER_RESTORE_3_"], 4],
        [spec.skill === "ranged" ? ["RANGING_POTION_4_", "RANGING_POTION_3_", "DIVINE_RANGING_POTION_4_"]
          : spec.skill === "magic" ? ["MAGIC_POTION_4_", "MAGIC_POTION_3_"]
          : ["DIVINE_SUPER_COMBAT_POTION_4_", "SUPER_COMBAT_POTION_4_", "SUPER_COMBAT_POTION_3_", "COMBAT_POTION_4_", "COMBAT_POTION_3_"], 2],
      ];
      for (const [names, amount] of POTIONS) {
        for (const name of names) {
          const id = core.ItemIdentifiers?.[name];
          if (!Number.isInteger(id) || EarnedGear.total(player, id) <= 0) continue;
          keep.add(id);
          if (inventory.getAmount(id) < amount) EarnedGear.withdraw(player, id, amount);
          break;
        }
      }
    }
    for (const item of inventory.getItems()) {
      const id = item?.getId?.();
      if (Number.isInteger(id) && id >= 0 && item.getAmount() > 0 && !keep.has(id)) EarnedGear.bankAll(player, id);
    }
    return lacking;
  }

  function fail(player, bot, nowMs, why) {
    // Server custom (kofi, 2026-11-25): a patch still growing isn't a failure: the method waits (GROWING_WAIT_MS) and
    // the run counts as done, so the bot does something else meanwhile and comes back (it was 180 "failures" an hour).
    if (/^Growing\b|nothing more you can do on the patches/i.test(String(why ?? ""))) {
      if (bot.method) avoided(player).set(bot.method.id, nowMs + GROWING_WAIT_MS);
      if (bot.job) avoided(player).set(`atlas:${bot.job.key}`, nowMs + GROWING_WAIT_MS);
      bot.reason = why;
      bot.job = null;
      bot.started = false;
      return "success";
    }
    world.emitCustomEvent?.("bots:autoskill-failed", { player, skill: spec.skill, job: bot.job?.label ?? null, why });
    // Server custom (kofi, 2026-11-25): a job it has no way to reach (Prifddinas without Song of the Elves, Shayzien
    // without the boat) is left for 3 hours, not 20 minutes: the agility runs kept picking them.
    const unreachable = /no way there from here/i.test(String(why ?? ""));
    if (bot.job) avoided(player).set(`atlas:${bot.job.key}`, nowMs + (unreachable ? 9 * AVOID_MS : AVOID_MS));
    bot.reason = why;
    bot.job = null;
    bot.started = false;
    return "failed";
  }

  // Server custom (kofi, 2026-11-26 03:19, watchdog): "with hunter also have them drop anything that isnt chinchompas".
  // On a Hunter trip, once the bag is filling up, whatever it has caught that isn't a chinchompa (meat, furs, feathers,
  // bones, butterflies) is dropped: the trip goes on instead of ending on a full bag, and the chinchompas are kept for
  // chinning. What it set off with (its traps and kit, coins) is never dropped.
  const HUNTER_KEEP = new Set(["CHINCHOMPA", "CHINCHOMPA_2", "RED_CHINCHOMPA", "RED_CHINCHOMPA_2", "BLACK_CHINCHOMPA", "COINS"]
    .map((key) => core.ItemIdentifiers?.[key]).filter(Number.isInteger));
  function dropHunterJunk(player, bot, nowMs) {
    if (nowMs - (bot.junkAt ?? 0) < 5000) return;
    bot.junkAt = nowMs;
    const inventory = player.getInventory?.();
    if (!inventory || !bot.kitIds || inventory.getFreeSlots() > 6) return;
    let dropped = 0;
    for (const item of [...(inventory.getItems?.() ?? [])]) {
      const id = item?.getId?.() ?? -1;
      if (id < 0 || HUNTER_KEEP.has(id) || bot.kitIds.has(id)) continue;
      inventory.deleteNumber(id, item.getAmount?.() ?? 1);
      dropped++;
    }
    if (dropped) inventory.refreshItems?.();
  }
  const action = {
    id: "autoSkill",
    update(ctx) {
      const { player, nowMs } = ctx;
      const bot = stateFor(player);
      if (!skillEnum) return "failed";
      if (bot.started) {
        const xp = xpOf(player);
        const at = player.getLocation();
        const tile = `${at.getX()},${at.getY()},${at.getZ()}`;
        if (xp !== bot.lastXp || tile !== bot.lastAt) {
          bot.lastXp = xp;
          bot.lastAt = tile;
          bot.progressAt = nowMs;
          bot.moved = true;
        }
        if (bot.job?.key === GEM_CRAB_KEY) gemCrabSeen.set(player, nowMs);
        const query = managed(player, "query");
        // Server custom (kofi, 2026-11-24): hurt with no food left, the fight trip ends here, so the bot's own food
        // buying and banking take over (Auto-skill's retreat to a bank stood bots on 6 HP where it found no route).
        // The Gemstone Crab hits 1 at most: only nearly dead counts there.
        const crabHurt = bot.job?.key === GEM_CRAB_KEY ? Number(player.getHitpoints?.() ?? 10) <= 2 && hurtWithoutFood(player) : null;
        if (query.running && spec.fight && (crabHurt ?? hurtWithoutFood(player))) {
          managed(player, "stop");
          bot.started = false;
          world.emitCustomEvent?.("bots:progress-note", { player, text: "Out of food and hurt: stopped fighting to restock" });
          if (xp - bot.startXp > 0) {
            bot.job = null;
            return "success";
          }
          return fail(player, bot, nowMs, "hurt with no food left");
        }
        if (query.running) {
          if (spec.skill === "hunter") {
            try {
              dropHunterJunk(player, bot, nowMs);
            } catch {
              // the trip goes on
            }
          }
          if (nowMs - bot.progressAt > ATLAS_NO_PROGRESS_MS) {
            managed(player, "stop");
            return fail(player, bot, nowMs, "no XP and no walking for 4 minutes");
          }
          return "running";
        }
        bot.started = false;
        if (xp - bot.startXp > 0) {
          bot.job = null;
          return "success";
        }
        return fail(player, bot, nowMs, query.reason ?? "the trip ended with no XP");
      }
      bot.job = choose(player, bot, nowMs);
      if (!bot.job) return "failed";
      // Server custom (kofi, 2026-11-24): its kit ready before it sets off, through the bots' own bank (Auto-skill's
      // bank-screen clicks don't get items out for a bot): the job's tools and bait taken out, the rest of the bag
      // (bar coins and the kit) put away, so the trip has nothing to bank on the way.
      const missingTool = packKit(player, bot.job);
      if (missingTool) return fail(player, bot, nowMs, `its bank has no ${missingTool} after all`);
      const started = managed(player, "trip", bot.job);
      if (started.reason || !started.running) return fail(player, bot, nowMs, started.reason ?? "Auto-skill didn't set off");
      bot.started = true;
      // What it set off with (Hunter: never dropped, see dropHunterJunk).
      bot.kitIds = new Set((player.getInventory?.()?.getItems?.() ?? []).map((item) => item?.getId?.() ?? -1).filter((id) => id >= 0));
      bot.startXp = xpOf(player);
      bot.lastXp = bot.startXp;
      bot.progressAt = nowMs;
      bot.moved = true;
      bot.reason = null;
      return "running";
    },
    stop(ctx) {
      const bot = stateFor(ctx.player);
      if (bot.started) managed(ctx.player, "stop");
      bot.started = false;
      bot.job = null;
    },
    madeProgress(ctx) {
      const bot = stateFor(ctx.player);
      const moved = bot.moved;
      bot.moved = false;
      return moved;
    },
    describe(ctx) {
      const bot = stateFor(ctx.player);
      const doing = bot.job ? `${bot.job.label} at ${bot.job.place?.name ?? "?"}` : "choosing";
      return `autoskill ${spec.skill} (atlas): ${doing}${bot.started ? " (running)" : ""}${bot.reason ? ` note=${bot.reason}` : ""} level=${level(ctx.player)}`;
    },
  };
  return action;
}

function createAutoSkillAction(spec, world) {
  if (spec.atlas === true) return createAtlasAction(spec, world);
  const core = world.core;
  const I = core.ItemIdentifiers ?? {};
  const skillEnum = core.Skill?.[String(spec.skill ?? "").toUpperCase()];
  const idOf = (name) => (Number.isInteger(I[name]) ? I[name] : null);
  const methods = METHODS.filter((method) => method.skill === spec.skill).map((method) => ({
    ...method,
    toolIds: (method.tools ?? []).map(idOf).filter((id) => id != null),
    inputIds: Object.entries(method.inputs ?? {}).map(([name, amount]) => ({ id: idOf(name), amount: Math.max(1, Number(amount) || 1) }))
      .filter((input) => input.id != null),
    key: method.recipe ? method.recipe.replace(/\{(\w+)\}/g, (_, name) => String(idOf(name))) : null,
  }));
  const stateFor = (player) => playerState(action, player, () => ({
    method: null, site: null, started: false, startXp: 0, lastXp: 0, lastXpAt: 0,
    walkTo: null, bestDistance: Infinity, closerAt: 0, moved: false, reason: null,
  }));
  const emit = (name, request) => {
    world.emitCustomEvent?.(name, request);
    return request;
  };
  const managed = (player, action, options = {}) => emit("autoskill:managed-work", { ...options, action, player });
  const level = (player) => player.getSkillManager().getMaxLevel(skillEnum);
  const xpOf = (player) => Number(player.getSkillManager().getExperience?.(skillEnum) ?? 0);
  const questDone = (player, key) => !key || emit("quest:is-complete", { player, key, complete: false }).complete === true;
  const avoided = (player) => {
    let map = player.getAttribute?.(AVOID_ATTRIBUTE);
    if (!(map instanceof Map)) {
      map = new Map();
      player.setAttribute?.(AVOID_ATTRIBUTE, map);
    }
    return map;
  };
  const allowedSites = (player, method) => (method.sites ?? [])
    .map((site) => ({ name: site.name, x: site.at[0], y: site.at[1], z: site.at[2] ?? 0 }))
    .filter((site) => allowedAt(player, site.x, site.y, site.z));
  const perTrip = (method) => {
    const each = method.inputIds.reduce((sum, input) => sum + input.amount, 0);
    return each > 0 ? Math.max(1, Math.floor((INVENTORY - method.toolIds.length) / each)) : 0;
  };
  const ready = (player, method) => method.toolIds.every((id) => EarnedGear.total(player, id) > 0) &&
    method.inputIds.every((input) => EarnedGear.total(player, input.id) >= input.amount);
  const priceOf = (id) => Number(core.ItemDefinition?.forId?.(id)?.getValue?.() ?? 0) || 1;

  const coinsOf = (player) => (Number.isInteger(I.COINS) ? EarnedGear.total(player, I.COINS) : 0);
  /** The methods it may do now, best (highest level) first. */
  function eligible(player, nowMs) {
    const lv = level(player);
    const avoid = avoided(player);
    // Kofi, 2026-11-27 22:03 (the bonfire): of two methods as good as each other the one with the nearer site comes
    // first, so a bot at the Grand Exchange tends the bonfire there and a bot at another bank burns its logs there.
    const here = tileOf(player.getLocation());
    const farOf = new Map();
    const far = (method) => {
      if (!farOf.has(method)) {
        farOf.set(method, Math.min(Infinity, ...allowedSites(player, method).map((site) => (site.z === here.z ? chebyshev(site, here) : 10000))));
      }
      return farOf.get(method);
    };
    return methods
      .filter((method) => method.level <= lv && (avoid.get(method.id) ?? 0) <= nowMs && questDone(player, method.quest))
      .filter((method) => allowedSites(player, method).length > 0)
      // Server custom (kofi, 2026-11-25): `minCoins` (superior dragon bones: the mega rich only); `rank` (a bone's XP)
      // orders methods of the same level, best first.
      .filter((method) => !(method.minCoins > 0) || coinsOf(player) >= method.minCoins)
      // Kofi, 2026-11-27 22:07 ("have the poor players glassblow", "for early crafting"): `maxCoins` keeps a method to a
      // bot with fewer coins than that, `maxLevel` to a bot at or under that level in the skill (the native-glass-*
      // methods; their `priority` puts them first for the bots they are open to).
      .filter((method) => !(method.maxCoins > 0) || coinsOf(player) < method.maxCoins)
      .filter((method) => !(method.maxLevel > 0) || lv <= method.maxLevel)
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || b.level - a.level || (b.rank ?? 0) - (a.rank ?? 0) || far(a) - far(b));
  }

  /** Picks a method; none ready: puts the cheapest of its best few on the shopping list. */
  function choose(player, bot, nowMs) {
    const list = eligible(player, nowMs);
    if (!list.length) {
      bot.reason = "no method its level, quests and land allow";
      return null;
    }
    const method = list.find((candidate) => ready(player, candidate));
    const cost = (candidate) => candidate.inputIds.reduce((sum, input) => sum + priceOf(input.id) * input.amount, 0) * perTrip(candidate)
      + candidate.toolIds.filter((id) => EarnedGear.total(player, id) <= 0).reduce((sum, id) => sum + priceOf(id), 0);
    // Server custom (kofi, 2026-11-23): the supplies for its best few methods are always on its list (the cheapest of
    // them): bought when it can afford them, else saved for. Urgent only when it has nothing it can make now; while
    // it makes something lower, they're bought with spare coins.
    // Server custom (kofi, 2026-11-25): ranked methods (Prayer's bones) buy the best it can afford, a fifth of its
    // coins at most for the trips; else the cheapest of its best few as before.
    const ranked = list.some((candidate) => candidate.rank > 0)
      ? [...list].sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0)).find((candidate) => cost(candidate) * TRIPS_TO_BUY <= coinsOf(player) / 5)
      : null;
    const buy = ranked ?? list.filter((candidate) => !candidate.noBuy).slice(0, SHOP_AMONG).sort((a, b) => cost(a) - cost(b))[0];
    if (!buy) {
      if (method) return method;
      bot.reason = `nothing to make from its own bank for ${spec.skill}`;
      return null;
    }
    if (method && buy.level <= method.level) return method;
    // Server custom (kofi, 2026-11-24): an Ironman or Group Ironman makes only from what it has (bag, bank, team bank):
    // its inputs come from its own gathering and loot, never a shop list. Tools still go on its list (NPC shops sell them).
    if (EarnedGear.isIron(player)) {
      if (method) return method;
      for (const id of buy.toolIds) if (EarnedGear.total(player, id) <= 0) EarnedGear.stock(player, `autoskill:${id}`, [id], { low: 1, buy: 1 });
      bot.reason = `nothing to make from its own bank for ${spec.skill}`;
      return null;
    }
    const keys = [];
    for (const id of buy.toolIds) {
      if (EarnedGear.total(player, id) <= 0) {
        EarnedGear.stock(player, `autoskill:${id}`, [id], { low: 1, buy: 1 });
        keys.push(`autoskill:${id}`);
      }
    }
    // Ranked methods (bones) buy as many trips as a fifth of its coins covers, up to 20.
    const trips = buy.rank > 0 && cost(buy) > 0
      ? perTrip(buy) * Math.max(TRIPS_TO_BUY, Math.min(20, Math.floor(coinsOf(player) / 5 / cost(buy))))
      : perTrip(buy) * TRIPS_TO_BUY;
    for (const input of buy.inputIds) {
      EarnedGear.stock(player, `autoskill:${input.id}`, [input.id], { low: input.amount, buy: input.amount * Math.max(1, trips) });
      keys.push(`autoskill:${input.id}`);
    }
    if (method) {
      for (const key of keys) {
        const need = EarnedGear.needs(player).get(key);
        if (need) need.urgent = false;
      }
      return method;
    }
    bot.reason = `needs supplies for ${buy.activity ?? buy.id} (on its GE list: bought, or saved for)`;
    return null;
  }

  function walk(player, bot, to, nowMs) {
    const here = tileOf(player.getLocation());
    const distance = here.z === to.z ? chebyshev(here, to) : Infinity;
    if (!bot.walkTo || bot.walkTo.x !== to.x || bot.walkTo.y !== to.y) {
      bot.walkTo = { x: to.x, y: to.y };
      bot.bestDistance = distance;
      bot.closerAt = nowMs;
      bot.autoWalk = null;
    }
    // Server custom (kofi, 2026-11-25): a site further than a short walk is walked to through Auto-skill's route planner
    // (doors, stairs, boats, spirit trees, fairy rings, the Zanaris shed with a dramen staff): "couldn't reach" the
    // Zanaris cosmic altar, the Lumbridge water and Edgeville body ruins and the farms was most runecrafting and farming
    // failures. The plain walk below is only the last few tiles, or what Auto-skill found no way for.
    if (distance > AUTO_WALK_TILES && bot.autoWalk !== "failed") {
      if (!bot.autoWalk) {
        carryFairyStaff(player);
        const started = managed(player, "walk", { at: { x: to.x, y: to.y, z: to.z ?? 0 }, name: bot.site?.name ?? "the site", reach: ARRIVE });
        bot.autoWalk = started.reason || !started.running ? "failed" : "walking";
        if (bot.autoWalk === "walking") {
          bot.closerAt = nowMs;
          return "walking";
        }
      } else {
        const query = managed(player, "query");
        if (query.running) {
          bot.closerAt = nowMs;
          return "walking";
        }
        const now = tileOf(player.getLocation());
        if (now.z === to.z && chebyshev(now, to) <= ARRIVE + 2) return "there";
        bot.autoWalk = "failed";
        if (/no way there from here/i.test(String(query.reason ?? ""))) return "stuck";
      }
    }
    if (bot.walkTo && bot.closerAt === nowMs) {
      // just started
    } else if (distance < bot.bestDistance) {
      bot.bestDistance = distance;
      bot.closerAt = nowMs;
      bot.moved = true;
    } else if (nowMs - bot.closerAt > WALK_STALL_MS) {
      return "stuck";
    }
    if (distance <= ARRIVE) return "there";
    if (!player.getMovementQueue().size() && !peekMovementRequest(player)) {
      requestMovement(player, to.x, to.y, { nowMs, z: to.z, reason: "brain_autoskill_walk", basicPather: true });
    }
    return "walking";
  }

  const AUTO_WALK_TILES = 20;
  /** A dramen or lunar staff it owns goes along (Zanaris' shed, fairy rings): Auto-skill wields it there. */
  function carryFairyStaff(player) {
    for (const id of [core.ItemIdentifiers?.DRAMEN_STAFF, core.ItemIdentifiers?.LUNAR_STAFF].filter(Number.isInteger)) {
      if ((player.getEquipment?.()?.getAmount?.(id) ?? 0) > 0 || player.getInventory().getAmount(id) > 0) return;
      if (EarnedGear.total(player, id) > 0 && player.getInventory().getFreeSlots() > 0) {
        EarnedGear.withdraw(player, id, 1);
        return;
      }
    }
  }

  /** Tools and a gather job's inputs (seeds) in the bag, from the bank. */
  function carry(player, method) {
    if (method.key) {
      // Server custom (kofi, 2026-11-24): a managed make job starts only with its set in the bag (Auto-skill's hasSet:
      // "The bot is missing the recipe or supplies", 19 times in 6 h), and a Group Ironman's bank is the team's, which
      // Auto-skill's bank screen doesn't show: its tools and a bag of inputs come out of the bank (EarnedGear) first.
      const keep = new Set([...method.toolIds, ...method.inputIds.map((input) => input.id)]);
      for (const item of player.getInventory().getItems()) {
        const id = item?.getId?.();
        if (Number.isInteger(id) && id >= 0 && item.getAmount() > 0 && !keep.has(id)) EarnedGear.bankAll(player, id);
      }
      for (const id of method.toolIds) if (player.getInventory().getAmount(id) <= 0) EarnedGear.withdraw(player, id, 1);
      for (const input of method.inputIds) EarnedGear.withdraw(player, input.id, input.amount * Math.max(1, perTrip(method)));
      return;
    }
    // Server custom (kofi, 2026-11-25): a full bag first goes to the bank (keeping the tools and seeds), so they fit
    // ("Needs a rake" / "No seeds to plant" with them in the bank: 160 farming failures).
    if (player.getInventory().getFreeSlots() < method.toolIds.length + method.inputIds.length + 2) {
      const keep = new Set([...method.toolIds, ...method.inputIds.map((input) => input.id),
        core.ItemIdentifiers?.DRAMEN_STAFF, core.ItemIdentifiers?.LUNAR_STAFF, core.ItemIdentifiers?.COINS]);
      for (const item of player.getInventory().getItems()) {
        const id = item?.getId?.();
        if (Number.isInteger(id) && id >= 0 && item.getAmount() > 0 && !keep.has(id)) EarnedGear.bankAll(player, id);
      }
    }
    for (const id of method.toolIds) if (player.getInventory().getAmount(id) <= 0) EarnedGear.withdraw(player, id, 1);
    for (const input of method.inputIds) {
      if (player.getInventory().getAmount(input.id) < input.amount) EarnedGear.withdraw(player, input.id, input.amount * Math.max(1, perTrip(method)));
    }
  }

  function fail(player, bot, nowMs, why) {
    // Server custom (kofi, 2026-11-25): a patch still growing is a wait, not a failure (see the atlas action's fail).
    if (/^Growing\b|nothing more you can do on the patches/i.test(String(why ?? ""))) {
      if (bot.method) avoided(player).set(bot.method.id, nowMs + GROWING_WAIT_MS);
      bot.reason = why;
      return "success";
    }
    world.emitCustomEvent?.("bots:autoskill-failed", { player, skill: spec.skill, job: bot.method?.activity ?? bot.method?.id ?? null, why });
    // A site it has no way to reach is left for 3 hours.
    const unreachable = /couldn't reach|no way there from here/i.test(String(why ?? ""));
    if (bot.method) avoided(player).set(bot.method.id, nowMs + (unreachable ? 9 * AVOID_MS : AVOID_MS));
    bot.reason = why;
    return "failed";
  }

  /**
   * Server custom (kofi, 2026-11-25): a tanning method: its hides (a bag's worth) and the fee out of the bank, the tanner's
   * Trade, the row's Tan All; done when the leather shows up (no XP for tanning), then it's banked for the crafting.
   */
  function tanStep(player, bot, nowMs) {
    const inventory = player.getInventory();
    const hide = bot.method.inputIds[0]?.id;
    const leather = idOf(bot.method.output);
    const coins = I.COINS;
    if (!Number.isInteger(hide) || !Number.isInteger(leather)) return fail(player, bot, nowMs, "no hide or leather for that tan");
    if (bot.tanAt) {
      if (inventory.getAmount(leather) > (bot.tanFrom ?? 0)) {
        const made = inventory.getAmount(leather) - (bot.tanFrom ?? 0);
        EarnedGear.bankAll(player, leather);
        bot.tanAt = 0;
        bot.method = null;
        bot.site = null;
        world.emitCustomEvent?.("bots:progress-note", { player, text: `Tanned ${made} hides into leather for crafting` });
        return "success";
      }
      if (nowMs - bot.tanAt > TAN_WAIT_MS) {
        bot.tanAt = 0;
        return fail(player, bot, nowMs, "the tanner didn't tan them");
      }
      return "running";
    }
    // A bag of hides and the fee (20 a hide at Ellis), everything else banked.
    for (const item of inventory.getItems()) {
      const id = item?.getId?.();
      if (Number.isInteger(id) && id >= 0 && item.getAmount() > 0 && id !== hide && id !== coins) EarnedGear.bankAll(player, id);
    }
    if (inventory.getAmount(hide) <= 0) EarnedGear.withdraw(player, hide, Math.max(1, inventory.getFreeSlots() - 1));
    const hides = inventory.getAmount(hide);
    if (hides <= 0) return fail(player, bot, nowMs, "no hides to tan");
    const fee = hides * Math.max(1, Number(bot.method.fee ?? 20));
    if (Number.isInteger(coins) && inventory.getAmount(coins) < fee) EarnedGear.withdraw(player, coins, fee - inventory.getAmount(coins));
    if (Number.isInteger(coins) && inventory.getAmount(coins) < Math.max(1, Number(bot.method.fee ?? 20))) return fail(player, bot, nowMs, "no coins for the tanner");
    const names = new Set(bot.method.tanners ?? ["Ellis"]);
    const tanner = (core.World.getNpcsNear?.(player.getLocation(), 12, player.getPrivateArea?.() ?? null) ?? [])
      .find((npc) => names.has(String((npc.getCurrentDefinition?.(player) ?? npc.getDefinition?.())?.getName?.() ?? "")));
    if (!tanner || !PluginManager) return fail(player, bot, nowMs, "no tanner here");
    const options = (tanner.getCurrentDefinition?.(player) ?? tanner.getDefinition?.())?.getActions?.() ?? [];
    const trade = options.findIndex((option) => /^trade$/i.test(String(option ?? "")));
    const at = tanner.getLocation();
    bot.tanFrom = inventory.getAmount(leather);
    bot.tanAt = nowMs;
    player.getMovementQueue().walkToEntity(tanner, () => {
      world.emitNpcInteraction?.({
        player, npc: tanner, npcId: tanner.getId(), npcIndex: tanner.getIndex(), clickType: trade < 0 ? 3 : trade + 1,
        location: { x: at.getX(), y: at.getY(), z: at.getZ() }, handled: false,
      });
      PluginManager.emitInterfaceActionClick({ player, buttonId: (TANNING_GROUP << 16) | (124 + bot.method.tan), action: 1, slot: -1, handled: false });
    }, 1);
    return "running";
  }

  // ---- the bonfire (see BONFIRES above) ----
  const locOf = (tile) => new core.Location(tile[0], tile[1], tile[2] ?? 0);
  const standsOn = (player, tile) => {
    const here = tileOf(player.getLocation());
    return here.x === tile[0] && here.y === tile[1] && here.z === (tile[2] ?? 0);
  };
  const onTheMove = (player) => (player.getMovementQueue?.()?.size?.() ?? 0) > 0 || Boolean(peekMovementRequest(player));
  const goTo = (player, tile, nowMs, reason) => {
    if (!onTheMove(player)) requestMovement(player, tile[0], tile[1], { nowMs, z: tile[2] ?? 0, reason, basicPather: true });
  };
  /** The fire this method's bots share: its spot is the first of the method's spots with a fire on it, else the first a fire can be lit on. */
  function bonfireOf(method) {
    const spots = (method.bonfire?.spots ?? []).filter((spot) => Array.isArray(spot) && spot.length >= 2);
    const key = JSON.stringify(spots);
    let fire = BONFIRES.get(key);
    if (!fire) {
      fire = { spot: null, lighter: null, since: 0, failures: 0, offUntil: 0, tiles: new Map() };
      BONFIRES.set(key, fire);
    }
    if (!fire.spot) {
      const plugin = firemaking();
      const lit = (spot) => {
        try { return plugin?.botFireAt?.(locOf(spot)) != null; } catch { return false; }
      };
      const free = (spot) => {
        try { return plugin?.isFireTileBlocked?.(locOf(spot), null) !== true; } catch { return false; }
      };
      fire.spot = spots.find(lit) ?? spots.find(free) ?? null;
    }
    return fire;
  }
  /** Its own tile beside the fire (kept while it is in the game): the first free one, the cardinal sides first. */
  function bonfireTile(fire, player) {
    for (const [other] of fire.tiles) if (!other?.isRegistered?.()) fire.tiles.delete(other);
    const taken = new Set([...fire.tiles].filter(([other]) => other !== player).map(([, tile]) => tile));
    const mine = fire.tiles.get(player);
    if (mine && !taken.has(mine)) return mine.split(",").map(Number);
    const [x, y, z] = [fire.spot[0], fire.spot[1], fire.spot[2] ?? 0];
    // Beside the fire already (the bot that lit it steps off to the west): that tile is its own, if nobody has it.
    const here = tileOf(player.getLocation());
    if (here.z === z && chebyshev(here, { x, y }) === 1 && !taken.has(`${here.x},${here.y},${z}`)) {
      fire.tiles.set(player, `${here.x},${here.y},${z}`);
      return [here.x, here.y, z];
    }
    for (const [dx, dy] of BONFIRE_RING) {
      const tile = [x + dx, y + dy, z];
      if (taken.has(`${tile[0]},${tile[1]},${z}`)) continue;
      let blocked = false;
      try { blocked = core.RegionManager?.blocked?.(locOf(tile), null) === true; } catch { blocked = false; }
      if (blocked) continue;
      fire.tiles.set(player, `${tile[0]},${tile[1]},${z}`);
      return tile;
    }
    // All eight taken: it shares the south side.
    return [x, y - 1, z];
  }
  /**
   * What a bonfire bot does before its job starts: "ready" (the fire burns and it stands on its tile beside it), "wait"
   * (walking, lighting, or waiting for the bot that is lighting) or "failed" (no spot a fire can be lit on).
   */
  function bonfireStep(player, bot, nowMs) {
    const plugin = firemaking();
    const fire = bonfireOf(bot.method);
    if (!plugin || !fire.spot || nowMs < fire.offUntil) return "failed";
    const spot = fire.spot;
    let burning = null;
    try { burning = plugin.botFireAt?.(locOf(spot)) ?? null; } catch { burning = null; }
    if (!burning) {
      // No fire: one bot walks onto the spot and lights a log there; the rest wait for it.
      const lighter = fire.lighter;
      if (lighter && lighter !== player && lighter.isRegistered?.() && nowMs - fire.since < BONFIRE_LIGHT_MS) return "wait";
      if (lighter !== player) {
        fire.lighter = player;
        fire.since = nowMs;
      }
      if (nowMs - fire.since > BONFIRE_LIGHT_MS) {
        // It couldn't get there or the log never caught: someone else tries; four times and the spot is looked for again.
        fire.lighter = null;
        fire.failures += 1;
        if (fire.failures >= 4) {
          fire.failures = 0;
          fire.spot = null;
          fire.offUntil = nowMs + 10 * 60 * 1000;
          return "failed";
        }
        return "wait";
      }
      if (plugin.isFiremakingActive?.(player)) return "wait";
      if (!standsOn(player, spot)) {
        goTo(player, spot, nowMs, "brain_bonfire_light");
        return "wait";
      }
      if (onTheMove(player)) return "wait";
      if (plugin.startBotInventoryFiremaking?.(player, bot.method.inputIds[0]?.id) === false) fire.since = Math.min(fire.since, nowMs - BONFIRE_LIGHT_MS + 3000);
      else world.log?.("bot_bonfire_lighting", { bot: player.getUsername?.(), x: spot[0], y: spot[1] });
      return "wait";
    }
    if (fire.lighter === player) fire.lighter = null;
    fire.failures = 0;
    // The log it lit is still catching, or it is stepping off it.
    if (plugin.isFiremakingActive?.(player)) return "wait";
    const tile = bonfireTile(fire, player);
    if (!standsOn(player, tile)) {
      goTo(player, tile, nowMs, "brain_bonfire_tile");
      return "wait";
    }
    if (onTheMove(player)) return "wait";
    try { player.setPositionToFace?.(locOf(spot)); } catch { /* facing is cosmetic */ }
    return "ready";
  }
  /**
   * A bonfire bot out of logs: to the booths, a moment there, a bag of logs out, and back (bonfireStep then takes it to
   * its tile). "wait" while on the way, "ready" when the bag is full again, "empty" when the bank has no more.
   */
  function bonfireRefill(player, bot, nowMs) {
    const run = bot.refill;
    const booths = (bot.method.bonfire?.bank ?? []).filter((tile) => Array.isArray(tile) && tile.length >= 2);
    if (!booths.length) run.phase = "fill";
    if (run.phase === "toBank") {
      run.tile ??= booths[Math.floor(Math.random() * booths.length)];
      const here = tileOf(player.getLocation());
      const near = here.z === (run.tile[2] ?? 0) && chebyshev(here, { x: run.tile[0], y: run.tile[1] }) <= 1;
      if (!near && nowMs - run.at < 30000) {
        goTo(player, run.tile, nowMs, "brain_bonfire_bank");
        return "wait";
      }
      run.phase = "banking";
      run.until = nowMs + 1800 + Math.random() * 2600;
      return "wait";
    }
    if (run.phase === "banking" && nowMs < run.until) return "wait";
    carry(player, bot.method);
    bot.refill = null;
    return player.getInventory().getAmount(bot.method.inputIds[0]?.id) > 0 ? "ready" : "empty";
  }

  const action = {
    id: "autoSkill",
    update(ctx) {
      const { player, nowMs } = ctx;
      const bot = stateFor(player);
      if (!skillEnum) return "failed";
      if (bot.started) {
        const xp = xpOf(player);
        if (xp !== bot.lastXp) {
          bot.lastXp = xp;
          bot.lastXpAt = nowMs;
          bot.moved = true;
        }
        const query = managed(player, "query");
        const bonfire = Boolean(bot.method?.bonfire);
        if (query.running) {
          // A bonfire bot out of logs goes to the booths itself and comes back to its own tile (bonfireRefill); left to
          // Auto-skill's own bank run every bot would come back to the one tile nearest the booths.
          if (bonfire && player.getInventory().getAmount(bot.method.inputIds[0]?.id) <= 0) {
            managed(player, "stop");
            bot.started = false;
            bot.fed = (bot.fed ?? 0) + Math.max(0, xp - bot.startXp);
            bot.refill = { phase: "toBank", at: nowMs, tile: null, until: 0 };
            bot.walkTo = null;
            return "running";
          }
          if (nowMs - bot.lastXpAt > NO_XP_MS) {
            managed(player, "stop");
            return fail(player, bot, nowMs, "no XP for 3 minutes");
          }
          return "running";
        }
        bot.started = false;
        const gained = xp - bot.startXp;
        // The bonfire went out under it (or it ran out of logs with the job): with logs left it goes round again, the
        // fire lit anew if need be. Twice in a row with no XP is a failure like any other.
        if (bonfire) {
          bot.fed = (bot.fed ?? 0) + Math.max(0, gained);
          bot.dry = gained > 0 ? 0 : (bot.dry ?? 0) + 1;
          if (bot.dry < 2 && ready(player, bot.method)) {
            if (player.getInventory().getAmount(bot.method.inputIds[0]?.id) <= 0) bot.refill = { phase: "toBank", at: nowMs, tile: null, until: 0 };
            bot.walkTo = null;
            return "running";
          }
          const fed = bot.fed;
          bot.fed = 0;
          bot.dry = 0;
          bot.packed = false;
          bonfireOf(bot.method).tiles.delete(player);
          if (fed > 0) {
            bot.method = null;
            bot.site = null;
            return "success";
          }
          return fail(player, bot, nowMs, query.reason ?? "the job ended with no XP");
        }
        if (gained > 0) {
          bot.method = null;
          return "success";
        }
        return fail(player, bot, nowMs, query.reason ?? "the job ended with no XP");
      }
      bot.method ??= choose(player, bot, nowMs);
      if (!bot.method) return "failed";
      if (!bot.site) {
        const here = tileOf(player.getLocation());
        bot.site = allowedSites(player, bot.method).sort((a, b) => chebyshev(a, here) - chebyshev(b, here))[0] ?? null;
        if (!bot.site) return fail(player, bot, nowMs, "no site it may use");
        // A bonfire bot walks to the booths beside the fire (never onto the fire's own tile: only the bot that lights
        // it stands there); its tile by the fire and the booths are both within reach of that.
        if (bot.method.bonfire) {
          const spot = bonfireOf(bot.method).spot;
          const booth = (bot.method.bonfire.bank ?? []).find((tile) => Array.isArray(tile) && tile.length >= 2) ?? (spot ? [spot[0], spot[1] - 2, spot[2] ?? 0] : null);
          if (booth) bot.site = { name: `${bot.site.name} bonfire`, x: booth[0], y: booth[1], z: booth[2] ?? 0 };
        }
      }
      const step = walk(player, bot, bot.site, nowMs);
      if (step === "stuck") return fail(player, bot, nowMs, `couldn't reach ${bot.site.name}`);
      if (step !== "there") return "running";
      if (Number.isInteger(bot.method.tan)) return tanStep(player, bot, nowMs);
      if (bot.method.bonfire) {
        if (bot.refill) {
          const filled = bonfireRefill(player, bot, nowMs);
          if (filled === "wait") return "running";
          if (filled === "empty") {
            const fed = bot.fed ?? 0;
            bot.fed = 0;
            bot.packed = false;
            bonfireOf(bot.method).tiles.delete(player);
            if (fed > 0) {
              bot.method = null;
              bot.site = null;
              return "success";
            }
            return fail(player, bot, nowMs, "out of logs for the bonfire");
          }
        } else if (!bot.packed || player.getInventory().getAmount(bot.method.inputIds[0]?.id) <= 0) {
          // Its tinderbox and a bag of logs out of the bank, the rest of its bag in (once; then only when it has no logs).
          carry(player, bot.method);
          bot.packed = true;
        }
        // It is at its site: the walk's "no closer for two minutes" clock is not for the minutes it spends here.
        bot.closerAt = nowMs;
        const fireStep = bonfireStep(player, bot, nowMs);
        if (fireStep === "failed") return fail(player, bot, nowMs, "nowhere to light the bonfire");
        if (fireStep !== "ready") {
          bot.moved = true;
          return "running";
        }
      } else {
        carry(player, bot.method);
      }
      const options = bot.method.key ? { recipe: bot.method.key } : { ...(bot.method.gather ?? {}) };
      const started = managed(player, "start", options);
      if (!started.running) return fail(player, bot, nowMs, started.reason ?? "Auto-skill didn't start it");
      bot.started = true;
      bot.startXp = xpOf(player);
      bot.lastXp = bot.startXp;
      bot.lastXpAt = nowMs;
      bot.moved = true;
      bot.reason = null;
      return "running";
    },
    stop(ctx) {
      const bot = stateFor(ctx.player);
      if (bot.started) managed(ctx.player, "stop");
      clearMovementRequest(ctx.player);
      if (bot.method?.bonfire) {
        const fire = bonfireOf(bot.method);
        fire.tiles.delete(ctx.player);
        if (fire.lighter === ctx.player) fire.lighter = null;
      }
      bot.started = false;
      bot.method = null;
      bot.site = null;
      bot.walkTo = null;
      bot.refill = null;
      bot.packed = false;
      bot.fed = 0;
      bot.dry = 0;
    },
    madeProgress(ctx) {
      const bot = stateFor(ctx.player);
      const moved = bot.moved;
      bot.moved = false;
      return moved;
    },
    describe(ctx) {
      const bot = stateFor(ctx.player);
      const doing = bot.method ? `${bot.method.activity ?? bot.method.id}${bot.site ? ` at ${bot.site.name}` : ""}` : "choosing";
      return `autoskill ${spec.skill}: ${doing}${bot.started ? " (running)" : ""}${bot.reason ? ` note=${bot.reason}` : ""} level=${level(ctx.player)}`;
    },
  };
  return action;
}

/**
 * Server custom (kofi, 2026-11-24): whether `player` could make something for `skill` now from what it has (bag, bank,
 * team bank) at its level: the planner opens a make skill to Ironman and Group Ironman bots only then.
 */
function hasReadyMethod(player, skill, core) {
  const I = core?.ItemIdentifiers ?? {};
  const skillEnum = core?.Skill?.[String(skill ?? "").toUpperCase()];
  if (!skillEnum) return false;
  const lv = player.getSkillManager().getMaxLevel(skillEnum);
  const idOf = (name) => (Number.isInteger(I[name]) ? I[name] : null);
  return METHODS.some((method) => {
    if (method.skill !== skill || (method.level ?? 1) > lv) return false;
    const tools = (method.tools ?? []).map(idOf);
    const inputs = Object.entries(method.inputs ?? {}).map(([name, amount]) => [idOf(name), Math.max(1, Number(amount) || 1)]);
    if (tools.some((id) => id == null) || inputs.some(([id]) => id == null)) return false;
    return tools.every((id) => EarnedGear.total(player, id) > 0) && inputs.every(([id, amount]) => EarnedGear.total(player, id) >= amount);
  });
}

/** How many batches of its best ready method for `skill` it could make from what it has (0: none ready). */
function readyAmount(player, skill, core) {
  const I = core?.ItemIdentifiers ?? {};
  const skillEnum = core?.Skill?.[String(skill ?? "").toUpperCase()];
  if (!skillEnum) return 0;
  const lv = player.getSkillManager().getMaxLevel(skillEnum);
  const idOf = (name) => (Number.isInteger(I[name]) ? I[name] : null);
  let best = 0;
  for (const method of METHODS) {
    if (method.skill !== skill || (method.level ?? 1) > lv) continue;
    const tools = (method.tools ?? []).map(idOf);
    const inputs = Object.entries(method.inputs ?? {}).map(([name, amount]) => [idOf(name), Math.max(1, Number(amount) || 1)]);
    if (!inputs.length || tools.some((id) => id == null || EarnedGear.total(player, id) <= 0) || inputs.some(([id]) => id == null)) continue;
    best = Math.max(best, Math.min(...inputs.map(([id, amount]) => Math.floor(EarnedGear.total(player, id) / amount))));
  }
  return best;
}

module.exports = { createAutoSkillAction, AVOID_ATTRIBUTE, hasReadyMethod, readyAmount };
