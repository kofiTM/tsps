"use strict";
// Server custom (kofi, 2026-11-26): Full auto-skill, and buying what an activity needs at the Grand Exchange.
//
//   Buying: an activity locked only by things that can be bought (a tool: a pickaxe, a rod and its bait; a recipe's
//   tools and what it's made from) is unlocked by a trip to the Grand Exchange first (driver.js buyTrip): the player
//   walks there, takes the coins out of the bank, pays the guide price, and the items land in their bank, as the
//   progressive bots shop. The trip to the activity then takes them out as it always does. A level or a quest can't be
//   bought, so those stay locked. Ironmen and free worlds (for members' items) are refused as the Exchange refuses them.
//
//   Full auto-skill (the window's two buttons, ::autoskill full | fullbuy): a session that picks a skill at random
//   (never the one just done), does the best thing in it the player can do (the highest-level activity open to them;
//   for fights the strongest monster that is still easy), for a time drawn between 30 minutes and 2 hours, then picks
//   again. "(buy items)" also takes activities locked by something buyable, and buys it. A task that ends early
//   (nothing left, no way there) is left out for the rest of the session and the next is picked; several in a row
//   ending at once end the session. A click of the player's own pauses as ever (Resume carries on); the panel's X,
//   Stop, ::autoskill stop and a walk stopped by hand end the session.
//
// Players only: a bot never has a session, and nothing here is reached from autoskill:managed-work.
const fs = require("node:fs");
const path = require("node:path");
const { inputIds } = require("./make");

const LOG_FILE = path.join(__dirname, "..", "..", "..", "logs", "autoskill-fullauto.log");
const MIN_MINUTES = 30;
const MAX_MINUTES = 120;
// The session looks at its player this often (ticks), and a player with no run for this many looks is given the next.
const LOOK_TICKS = 5;
const IDLE_LOOKS = 2;
// A task that ran for less than this ended early: left out for the session.
const EARLY_SECONDS = 90;
const MAX_EARLY_RUNNING = 6;
// Of everything the player owns in coins: what a session may spend on one task, what a hand-picked one may.
const AUTO_BUDGET = 0.25;
const MANUAL_BUDGET = 0.5;
// A tool better than the cheapest is bought when it costs no more than this share of the player's coins.
const TOOL_SHARE = 0.05;
const BATCHES = 10;
const STACK_SETS = 500;
// Never picked by a session: a Slayer task and Hunter rumours (a master's), contracts, minigames, what's done where
// the player stands (their house, their boat), a shooting star, and alching (it turns the bank's items into coins).
const NEVER = /^(slayer:|rumour:|farm:contract|minigame:|build:|salvage:|altar:|star:|make:(alch|lowalch|spell|enchant|bolts))/;
// A fight is taken only when it is easy: the monster's level and its hardest hit against the player's.
const EASY = 0.7;

function log(event, data) {
  try { fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${event} ${JSON.stringify(data)}\n`); } catch { /* logging only */ }
}

function createFullAuto({ core, atlas, scanner, maker, driver, supplies = null, isReal = () => true, random = Math.random }) {
  const { ItemDefinition, CacheDefinitions, WorldDefinition, PluginManager, Skill } = core;
  const COINS = core.ItemIdentifiers?.COINS ?? 995;
  const sessions = new Map();
  const message = (player, text) => player.getPacketSender().sendMessage(text);
  const name = (id) => ItemDefinition.forId(id)?.getName?.() ?? `item ${id}`;
  const stackable = (id) => Boolean(ItemDefinition.forId(id)?.isStackable?.());
  const membersWorld = () => WorldDefinition?.isMembersWorld?.() !== false;
  const price = (id) => {
    const definition = ItemDefinition.forId(id);
    return Math.max(1, Math.floor(Number(definition?.getGuidePrice?.() ?? definition?.getGrandExchangeValue?.() ?? 1) || 1));
  };
  /** What the Grand Exchange sells this player: a tradeable item, a members' one only on a members' world. */
  const sold = (id) => {
    if (!Number.isInteger(id) || id < 0 || id === COINS) return false;
    const definition = ItemDefinition.forId(id);
    if (!definition || definition.isTradeable?.() === false) return false;
    if (!membersWorld() && CacheDefinitions?.getItem?.(id)?.isMembers === true) return false;
    return true;
  };
  const wealth = (player) => player.getInventory().getAmount(COINS) + (maker?.bankCount?.(player, COINS) ?? 0);
  const gp = (amount) => `${Math.round(amount).toLocaleString("en-GB")} gp`;
  const lower = (text) => `${String(text).charAt(0).toLowerCase()}${String(text).slice(1)}`;

  /** Whether the Exchange takes this player's offers at all (an ironman's are refused, and told so by their own mode). */
  function mayBuy(player, itemId) {
    const request = { player, itemId, sell: false, quantity: 1, accepted: true };
    try { PluginManager?.emitCustomEvent?.("ge:offer-confirmed", request); } catch { /* as accepted */ }
    return request.accepted !== false;
  }

  // ---------------------------------------------------------------------------------------------- what to buy

  /** One tool need (atlas.js needs: its line's `tool`): the item to buy and how many, or null. */
  function toolPurchase(need, coins) {
    const usable = (need.usable?.length ? need.usable : need.items).map((item) => item.id).filter(sold);
    if (!usable.length) return null;
    const byPrice = [...new Set(usable)].sort((a, b) => price(a) - price(b));
    // The best one that costs little next to what the player has, else the cheapest.
    const id = [...byPrice].reverse().find((each) => price(each) <= coins * TOOL_SHARE) ?? byPrice[0];
    let amount = 1;
    if (need.consumed) {
      amount = stackable(id) ? Math.max(50, Math.min(2000, Math.floor((coins * 0.1) / price(id)))) : 5;
    }
    return { id, amount };
  }

  /** A gathering activity locked only by tools the player has none of: what to buy. */
  function gatherShopping(player, key, coins) {
    const need = atlas.needs(player, key);
    const missing = need.lines.filter((line) => line.state === "missing");
    if (!missing.length || !missing.every((line) => line.tool)) return null;
    const items = missing.map((line) => toolPurchase(line.tool, coins));
    return items.every(Boolean) ? items : null;
  }

  /** A recipe locked only by its tools or what it's made from: what to buy, sized to `budget`. */
  function makeShopping(player, key, budget, owned = maker.owned(player)) {
    const recipe = maker.recipeOf?.(key, player);
    if (!recipe?.inputs?.length || !recipe.skillEnum) return null;
    if (player.getSkillManager().getMaxLevel(recipe.skillEnum) < recipe.level) return null;
    const buy = new Map();
    const want = (id, amount) => { if (amount > 0) buy.set(id, Math.max(buy.get(id) ?? 0, amount)); };
    for (const tool of recipe.tools ?? []) if (owned(tool) < 1) want(tool, stackable(tool) ? STACK_SETS : 1);
    if (recipe.anyTool && !recipe.anyTool.some((tool) => owned(tool) > 0)) want(recipe.anyTool.find(sold) ?? recipe.anyTool[0], 1);
    if (recipe.runecraft && !recipe.runecraft.enters && owned(recipe.runecraft.talisman) < 1) want(recipe.runecraft.talisman, 1);
    const toolCost = [...buy].reduce((sum, [id, amount]) => sum + price(id) * amount, 0);
    // A set is one product's worth. An inventory holds so many; so many inventories are bought for, as the budget allows.
    let perInventory = STACK_SETS;
    try {
      const solid = maker.batch(player, recipe).inputs.find((input) => Number.isFinite(input.amount));
      const per = solid ? recipe.inputs.find((input) => input.id === solid.id)?.per ?? 1 : 0;
      if (solid && per > 0) perInventory = Math.max(1, Math.floor(solid.amount / per));
    } catch { /* a stack's worth */ }
    const firstOf = (input) => inputIds(input).find(sold) ?? input.id;
    const setCost = recipe.inputs.reduce((sum, input) => sum + price(firstOf(input)) * input.per, 0);
    const affordable = Math.floor(Math.max(0, budget - toolCost) / Math.max(1, setCost));
    const sets = Math.min(perInventory * BATCHES, affordable);
    if (sets < 1) return null;
    for (const input of recipe.inputs) {
      const have = inputIds(input).reduce((sum, id) => sum + owned(id), 0);
      want(firstOf(input), sets * input.per - have);
    }
    if (!buy.size || ![...buy.keys()].every(sold)) return null;
    // With these bought, is it open? (A spell missing from this world, a quest, a station nowhere: those aren't bought.)
    const after = (id) => owned(id) + (buy.get(id) ?? 0);
    if (maker.unavailable(player, recipe, null, { owned: after, world: true })) return null;
    if (!(maker.makeable(player, recipe, after) >= 1)) return null;
    return [...buy].map(([id, amount]) => ({ id, amount }));
  }

  /**
   * What Start buys for a locked row, or null when buying doesn't open it (or the player can't pay):
   * { items: [{ id, amount }], cost, text, costText }. `manual`: picked by hand in the window (a larger budget).
   */
  function shopping(player, row, { manual = false, owned = null, coins = wealth(player) } = {}) {
    if (!row?.locked || !isReal(player) || row.family === "recent" || row.family === "travel" || row.minigame || row.local) return null;
    if (/^Needs \w+ \d+$/.test(String(row.locked)) || /^(Members only|Wilderness|No usable location)/.test(String(row.locked))) return null;
    let items = null;
    try {
      items = row.family === "make" ? makeShopping(player, row.key, coins * (manual ? MANUAL_BUDGET : AUTO_BUDGET), owned ?? maker.owned(player))
        : gatherShopping(player, row.key, coins);
    } catch (error) {
      console.warn(`[tsps-autoskill] shopping failed for ${row.key}: ${error?.stack ?? error}`);
      return null;
    }
    if (!items?.length || !items.every((item) => sold(item.id) && item.amount > 0)) return null;
    const cost = items.reduce((sum, item) => sum + price(item.id) * item.amount, 0);
    if (!Number.isSafeInteger(cost) || cost > coins) return null;
    const text = items.slice(0, 3).map((item) => `${item.amount > 1 ? `${item.amount.toLocaleString("en-GB")} x ` : ""}${name(item.id).toLowerCase()}`).join(", ")
      + (items.length > 3 ? ` and ${items.length - 3} more` : "");
    return { items, cost, text, costText: gp(cost) };
  }

  // ---------------------------------------------------------------------------------------------- starting a row

  const banksOf = (player, place) => atlas.bankOptions?.(player, place) ?? atlas.banksNear(place.bankAt ?? place, Infinity, Infinity);
  const freshRow = (player, key) => atlas.catalog(player).find((row) => row.key === key) ?? null;

  /** Starts a catalogue row as the window's Start does with nothing changed: nearest open place, nearest bank, banking
   *  by itself. Answers why not, or null once it's off. */
  function launch(player, row, { limit = null } = {}) {
    if (!row) return "That activity isn't known any more.";
    if (row.locked) return `${row.locked}.`;
    const places = atlas.places(player, row.key);
    const place = places.find((each) => !each.locked) ?? null;
    if (!place) return places[0]?.locked ? `${places[0].name}: ${lower(places[0].locked)}.` : "Nowhere to do that is known.";
    const banks = banksOf(player, place);
    const bank = banks.find((each) => !each.locked) ?? null;
    const fallbackBanks = bank ? banks.filter((each) => !each.locked && each.key !== bank.key).slice(0, 3) : [];
    const picks = [{ key: row.key, label: row.label, weight: 1 }];
    if (row.family === "make") {
      if (!bank) return "No bank is known for it.";
      return driver.start(player, { family: "make", picks, whenFull: bank.key, bank, fallbackBanks,
        site: place.atBank ? null : place.target ?? place, limit });
    }
    const fight = Boolean(row.fight);
    const plan = {
      family: "gather", picks, autoBank: true, drop: false, limit, foodConfigured: fight,
      whenFull: bank?.key ?? "bank:nearest", bank, fallbackBanks, killClosest: false,
      doing: atlas.kindOf?.(player, row.key)?.doing ?? null,
    };
    const foodPicks = fight && supplies ? [...(supplies.picks?.(player) ?? new Map())] : [];
    const food = fight && supplies ? { ids: foodPicks.map(([id]) => id),
      withdraw: foodPicks.filter(([id, amount]) => amount > player.getInventory().getAmount(id)) } : null;
    const need = atlas.needs(player, row.key);
    if (!need.ready) {
      const missing = need.lines.find((line) => line.state === "missing");
      return `You can't yet: ${missing?.text ?? "something's missing"}.`;
    }
    const made = atlas.tripFor(player, { key: row.key, place, bank, plan, food, useChosenBank: false });
    if (place.tiles <= 12 && !made.trip.prepBank) return driver.start(player, plan);
    return driver.startTrip(player, made.trip);
  }

  /**
   * The Grand Exchange first, then the row. `done(refused)` is told how the start went (null: it's off); a trip that
   * fails on the way stops as any walk does. Answers why the trip can't begin, or null.
   */
  function buyThenStart(player, row, shop, { limit = null, done = null } = {}) {
    if (!shop) return "There's nothing to buy for that.";
    if (!mayBuy(player, shop.items[0].id)) return "You can't use the Grand Exchange.";
    const refused = driver.buyTrip(player, {
      items: shop.items, cost: shop.cost, label: shop.text,
      then: () => {
        const bought = freshRow(player, row.key);
        const why = launch(player, bought, { limit });
        if (why) message(player, `You've bought ${shop.text}, but auto-skilling can't start: ${lower(why)}`);
        done?.(why);
      },
    });
    if (!refused) log("buy", { player: player.getUsername?.(), key: row.key, items: shop.items, cost: shop.cost });
    return refused;
  }

  // ---------------------------------------------------------------------------------------------- the session

  const easyFight = (player, row) => {
    if ((Number(String(row.key).split(":")[2]) || 0) > 1) return false;
    const combat = player.getSkillManager?.()?.getCombatLevel?.() ?? 3;
    const hitpoints = player.getSkillManager?.()?.getMaxLevel?.(Skill?.HITPOINTS) ?? 10;
    const npc = (atlas.npcIdsOf?.(row.key) ?? []).find((id) => Number.isInteger(id) && id >= 0);
    const maxHit = Number.isInteger(npc) ? core.NpcDefinition?.forId?.(npc)?.getMaxHit?.() ?? 0 : 0;
    return Math.max(row.level / Math.max(1, combat), (4 * maxHit) / Math.max(1, hitpoints)) <= EASY;
  };
  const eligible = (player, row) => row.family !== "travel" && row.family !== "recent" && !row.local && !NEVER.test(row.key)
    && (!row.minigame || row.key === "mlm:veins") && row.places !== 0 && (!row.fight || easyFight(player, row));

  /** The next task: { row, shop } (shop: what to buy first), or null when nothing is left. */
  function choose(player, session) {
    const rows = atlas.catalog(player).filter((row) => eligible(player, row) && !session.out.has(row.key));
    const bySkill = new Map();
    for (const row of rows) {
      if (row.locked && !session.buy) continue;
      // A recipe with nothing to make it from is a locked row: without buying, only what the bank already makes.
      if (!bySkill.has(row.skill)) bySkill.set(row.skill, []);
      bySkill.get(row.skill).push(row);
    }
    const skills = [...bySkill.keys()];
    // Never the skill just done, while there's another.
    const order = skills.map((skill) => ({ skill, at: random() + (skill === session.skill && skills.length > 1 ? 10 : 0) }))
      .sort((a, b) => a.at - b.at).map((each) => each.skill);
    const coins = wealth(player);
    let owned = null;
    for (const skill of order) {
      // The best method for the player's level: the highest-level activity open to them, the nearest of equals.
      const best = bySkill.get(skill).sort((a, b) => (b.level ?? 1) - (a.level ?? 1) || (a.tiles ?? Infinity) - (b.tiles ?? Infinity));
      let tried = 0;
      for (const row of best) {
        if (!row.locked) return { row, shop: null };
        if (!session.canBuy || ++tried > 25) continue;
        owned ??= maker.owned(player);
        const shop = shopping(player, row, { owned, coins });
        if (shop) return { row, shop };
      }
    }
    return null;
  }

  function end(player, why = null) {
    const session = sessions.get(player);
    if (!session) return false;
    sessions.delete(player);
    log("end", { player: player.getUsername?.(), why, tasks: session.tasks });
    if (why && player.isRegistered?.() !== false) message(player, why);
    return true;
  }

  function next(player, session) {
    const picked = choose(player, session);
    if (!picked) {
      end(player, session.buy ? "Full auto-skill stops: there's nothing left it can do or buy for."
        : "Full auto-skill stops: there's nothing left it can do. Full auto-skill (buy items) also buys what an activity needs.");
      return;
    }
    const { row, shop } = picked;
    const minutes = MIN_MINUTES + Math.floor(random() * (MAX_MINUTES - MIN_MINUTES + 1));
    const limit = { seconds: minutes * 60 };
    session.key = row.key;
    session.skill = row.skill;
    session.launchedAt = Date.now();
    session.ranAt = null;
    session.idle = 0;
    session.tasks += 1;
    const refused = shop
      ? buyThenStart(player, row, shop, { limit, done: (why) => { if (why) session.out.add(row.key); } })
      : launch(player, row, { limit });
    log("task", { player: player.getUsername?.(), key: row.key, skill: row.skill, level: row.level, minutes, buy: shop?.items ?? null, refused });
    if (refused) {
      // Counted here; the look that finds the player idle doesn't count it again.
      session.out.add(row.key);
      session.early += 1;
      session.key = null;
      return;
    }
    message(player, `<col=ff9040>Full auto-skill:</col> ${row.skill}, ${lower(row.label)}, for ${minutes} minutes${shop ? ` (buying ${shop.text} for ${shop.costText} first)` : ""}.`);
  }

  /** The window's two buttons and ::autoskill full | fullbuy. Answers why not, or null once the session is on. */
  function start(player, { buy = false } = {}) {
    if (!isReal(player)) return "Full auto-skill is for players.";
    if (!atlas.ready()) return "Auto-skill is still mapping the world. Try again in a moment.";
    sessions.delete(player);
    if (driver.active?.(player) || driver.isPaused?.(player)) driver.cancel(player, null);
    const session = { buy, canBuy: false, out: new Set(), key: null, skill: null, launchedAt: 0, ranAt: null, idle: 0, early: 0, tasks: 0, startedAt: Date.now() };
    // An ironman's session never shops (the Exchange refuses them; asked once, here).
    if (buy) session.canBuy = mayBuy(player, 1511);
    if (!choose(player, session)) return buy ? "There's nothing you can do or buy for right now." : "There's nothing unlocked to do right now.";
    sessions.set(player, session);
    log("start", { player: player.getUsername?.(), buy, canBuy: session.canBuy });
    message(player, `<col=ff9040>Full auto-skill${buy ? " (buy items)" : ""}</col> is on: it picks what to train and switches every ${MIN_MINUTES} minutes to ${MAX_MINUTES / 60} hours. Close the run panel to stop it.`);
    next(player, session);
    return null;
  }

  let ticks = 0;
  function tick() {
    if (!sessions.size || ++ticks % LOOK_TICKS !== 0) return;
    for (const [player, session] of [...sessions]) {
      try {
        if (player.isRegistered?.() === false) { sessions.delete(player); continue; }
        if (driver.active(player) || driver.isPaused(player)) {
          session.idle = 0;
          if (driver.active(player) && !driver.walking(player)) session.ranAt ??= Date.now();
          continue;
        }
        if (++session.idle < IDLE_LOOKS) continue;
        // The task is over. One that hardly ran is left out from here on.
        const ran = session.ranAt ? (Date.now() - session.ranAt) / 1000 : 0;
        if (session.key && ran < EARLY_SECONDS) {
          session.out.add(session.key);
          session.early += 1;
        } else session.early = 0;
        if (session.early >= MAX_EARLY_RUNNING) {
          end(player, "Full auto-skill stops: the last few things it tried all ended straight away.");
          continue;
        }
        next(player, session);
      } catch (error) {
        console.warn(`[tsps-autoskill] full auto failed for ${player.getUsername?.()}: ${error?.stack ?? error}`);
        end(player, "Full auto-skill stops.");
      }
    }
  }

  return {
    start, end, tick, shopping, buyThenStart, launch,
    active: (player) => sessions.has(player),
    // The player started something themselves (the window's Start): the session gives way without a word.
    manual: (player) => { sessions.delete(player); },
    _test: { choose, sessions, toolPurchase, makeShopping, gatherShopping },
  };
}

module.exports = { createFullAuto, MIN_MINUTES, MAX_MINUTES };
