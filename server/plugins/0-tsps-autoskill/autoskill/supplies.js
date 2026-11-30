"use strict";
// Banking by itself, and what a run carries (his ask 11-13). The player's own choices, saved with them:
//
//   Bank by itself (on unless unticked): a full run's bank trip banks for the player. What they came with is their kit
//   (the pickaxe, the net, the feathers, the bait, the jars, the runes, a finishing item), kept in the inventory and
//   topped up from the bank; anything else (the ores, the logs, the fish, the loot) goes in. Unticked, the bank is opened
//   and left to them, as since 11-10.
//
//   Drop when full (off unless ticked): a full inventory's gathered items (the ores, the logs, the trout) are dropped
//   and the run carries on, never to the bank for them. The bank is still gone to for the kit (out of feathers or
//   bait, more from the bank), and for what can't be dropped (gems, nests, clue scrolls, anything worth taking).
//
//   Supplies (a fight's own Food view in the window): food and potions from the player's bank to take on each trip,
//   so many of each. Food is eaten as ever (below half hitpoints); potions are drunk as they're wanted: a boost once
//   it's worn off, an antipoison when poisoned, a prayer potion or restore when prayer runs low, a stamina or energy
//   potion when run energy does.
//
//   Always take (a fight's own Loot view): anything on the floor worth at least this much (its Grand Exchange
//   price, else its High Level Alchemy value, times the stack), whether a monster dropped it or it lies near the
//   player, so nothing
//   rare is passed by because its row wasn't ticked.
const path = require("node:path");

const AUTO_BANK_ATTRIBUTE = "autoskill:auto-bank";
const DROP_ATTRIBUTE = "autoskill:drop-full";
const KILL_CLOSEST_ATTRIBUTE = "autoskill:kill-closest";
const SUPPLIES_ATTRIBUTE = "autoskill:supplies"; // { "<item id>": how many to take }
// The bank the window's dropdown is set to, kept with the player: { key, name, at: { x, y, z } }, or "stop".
const BANK_ATTRIBUTE = "autoskill:bank";
const WORTH_ATTRIBUTE = "autoskill:loot-worth";
// Always take's steps (0: off).
const WORTH_STEPS = [0, 1000, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000];
// When a fight eats: the share of the player's hitpoints it waits for before taking a bite (Luka 11-14: "add a
// percentage so I can pick at what HP he should eat, the lowest threshold of eating"). Below any of these the run
// still eats sooner when what's hitting it could take more than it has left, because a corpse eats nothing.
const EAT_ATTRIBUTE = "autoskill:eat-at";
/**
 * What a fight trains: the attack style the run sets before it swings (Luka 11-14's coverage gaps, "no way to say
 * train Defence or train Strength"). "As set" leaves the player's own style alone, as it always did; the rest are
 * the styles the weapon in hand offers, by what they teach.
 */
const TRAIN_ATTRIBUTE = "autoskill:train-as";
const TRAIN_STEPS = ["as-set", "attack", "strength", "defence", "shared", "rapid"];
const TRAIN_NAMES = {
  "as-set": "As set", attack: "Attack", strength: "Strength", defence: "Defence", shared: "All three", rapid: "Rapid",
};
const EAT_STEPS = [20, 30, 40, 50, 60, 70, 80];
const EAT_DEFAULT = 50;
const INVENTORY_SLOTS = 28;
const MIN_CARRIED_FOOD = 5;
// What a supply ticked starts at: food, and a potion.
const FOOD_AMOUNT = 10;
const POTION_AMOUNT = 1;
// A potion that restores prayer is drunk below this share of the Prayer level; run energy below this.
const PRAYER_SHARE = 0.3;
const RUN_ENERGY = 20;

/** What a potion's for, by its name (tsps's Potions: its registered potions' names). */
function potionUse(name) {
  const words = String(name ?? "").toLowerCase();
  if (/anti-?poison|antidote|anti-?venom|sanfew/.test(words)) return { use: "cure" };
  if (/prayer potion|super restore|prayer regeneration/.test(words)) return { use: "prayer" };
  if (/stamina|energy potion/.test(words)) return { use: "energy" };
  if (/combat/.test(words)) return { use: "boost", skills: /super|divine/.test(words) ? ["ATTACK", "STRENGTH", "DEFENCE"] : ["ATTACK", "STRENGTH"] };
  if (/attack/.test(words)) return { use: "boost", skills: ["ATTACK"] };
  if (/strength/.test(words)) return { use: "boost", skills: ["STRENGTH"] };
  if (/defence/.test(words)) return { use: "boost", skills: ["DEFENCE"] };
  if (/rang(ing|ed)|bastion/.test(words)) return { use: "boost", skills: ["RANGED"] };
  if (/magic|battlemage/.test(words)) return { use: "boost", skills: ["MAGIC"] };
  return { use: "other" };
}

/** "10k", "1m", "500". */
function worthText(value) {
  if (!(value > 0)) return "Off";
  if (value >= 1000000) return `${value / 1000000}m`;
  if (value >= 1000) return `${value / 1000}k`;
  return String(value);
}

function createSupplies({ api, core, settings, maker }) {
  const tspsPlugin = (...parts) => require(path.join(__dirname, "..", "..", ...parts));
  let Food = null;
  let Potions = null;
  try { Food = tspsPlugin("items", "Food.plugin"); } catch { Food = null; }
  try { Potions = tspsPlugin("items", "Potions.plugin"); } catch { Potions = null; }
  api.persistAttribute(AUTO_BANK_ATTRIBUTE, settings.autoBank !== false);
  api.persistAttribute(DROP_ATTRIBUTE, false);
  api.persistAttribute(KILL_CLOSEST_ATTRIBUTE, false);
  api.persistAttribute(SUPPLIES_ATTRIBUTE, {});
  api.persistAttribute(WORTH_ATTRIBUTE, Number(settings.lootWorth ?? 10000));
  api.persistAttribute(EAT_ATTRIBUTE, Number(settings.eatAt ?? EAT_DEFAULT));
  api.persistAttribute(TRAIN_ATTRIBUTE, String(settings.trainAs ?? TRAIN_STEPS[0]));
  api.persistAttribute(BANK_ATTRIBUTE, null);

  const definition = (id) => core.ItemDefinition.forId(id);
  const isFood = (id) => Boolean(Food?.isFoodItem?.(id));
  const potionEntry = (id) => Potions?._test?.findPotionEntry?.(id) ?? null;
  const isPotion = (id) => Boolean(Potions?.isPotionItem?.(id));
  const isSupply = (id) => isFood(id) || isPotion(id);
  /** What a potion's for ({ use, skills }), or null for anything else. */
  const potionOf = (id) => {
    const entry = potionEntry(id);
    return entry ? { ...potionUse(entry.potion?.name), name: entry.potion?.name, doses: entry.doses } : null;
  };

  /** An item stack's worth: its Grand Exchange price (else its High Level Alchemy value) times the amount. */
  function worth(id, amount = 1) {
    const item = definition(id);
    const plain = item?.isNoted?.() ? definition(item.unNote()) : item;
    if (!plain) return 0;
    const each = plain.hasGrandExchangeValue?.() ? plain.getGrandExchangeValue() : (plain.getHighAlchValue?.() ?? 0);
    return (Number(each) || 0) * Math.max(1, Number(amount) || 1);
  }

  const autoBank = (player) => player.getAttribute(AUTO_BANK_ATTRIBUTE) !== false;
  const dropWhenFull = (player) => player.getAttribute(DROP_ATTRIBUTE) === true;
  const lootWorth = (player) => {
    const value = Number(player.getAttribute(WORTH_ATTRIBUTE));
    return Number.isFinite(value) && value > 0 ? value : 0;
  };
  /** The share of their hitpoints a fight eats at, as a percentage. */
  function eatAt(player) {
    const value = Number(player.getAttribute(EAT_ATTRIBUTE));
    return EAT_STEPS.includes(value) ? value : EAT_DEFAULT;
  }
  /** What a fight trains, as the window's own word for it. */
  function trainAs(player) {
    const saved = String(player.getAttribute(TRAIN_ATTRIBUTE) ?? "");
    return TRAIN_STEPS.includes(saved) ? saved : TRAIN_STEPS[0];
  }
  const trainName = (player) => TRAIN_NAMES[trainAs(player)] ?? TRAIN_NAMES["as-set"];
  function stepTrainAs(player, up) {
    const now = TRAIN_STEPS.indexOf(trainAs(player));
    const next = (now + (up ? 1 : TRAIN_STEPS.length - 1)) % TRAIN_STEPS.length;
    player.setAttribute(TRAIN_ATTRIBUTE, TRAIN_STEPS[next]);
  }
  /** A fight picked from a combat skill in the Auto-skill window trains that skill ("attack", "rapid", ...). */
  function setTrainAs(player, step) {
    if (TRAIN_STEPS.includes(step)) player.setAttribute(TRAIN_ATTRIBUTE, step);
  }
  function stepEatAt(player, up) {
    const now = EAT_STEPS.indexOf(eatAt(player));
    const next = (now + (up ? 1 : EAT_STEPS.length - 1)) % EAT_STEPS.length;
    player.setAttribute(EAT_ATTRIBUTE, EAT_STEPS[next]);
  }
  /** Always take's value one step up or down (round from off to the top). */
  function stepWorth(player, up) {
    const now = lootWorth(player);
    let index = WORTH_STEPS.findIndex((step) => step >= now);
    if (index < 0) index = WORTH_STEPS.length - 1;
    const next = (index + (up ? 1 : WORTH_STEPS.length - 1)) % WORTH_STEPS.length;
    player.setAttribute(WORTH_ATTRIBUTE, WORTH_STEPS[next]);
  }

  /**
   * The bank the player picked in the window: { key, name, at } (where it is, so it's found again from anywhere),
   * "stop" for no bank, or null with none picked yet.
   */
  const tileOrNull = (at) => (Number.isInteger(at?.x) && Number.isInteger(at?.y) && Number.isInteger(at?.z)
    ? { x: at.x, y: at.y, z: at.z } : null);
  /**
   * The bank the player picked. It stays selected until they choose another bank. `from` is retained for
   * compatibility with existing saves; movement no longer replaces an explicit selection.
   */
  function bankChoice(player) {
    const saved = player.getAttribute(BANK_ATTRIBUTE);
    if (saved === "stop") return "stop";
    const at = tileOrNull(saved?.at);
    if (!saved?.key || !at) return null;
    return { key: String(saved.key), name: String(saved.name ?? "Bank"), at, from: tileOrNull(saved.from) };
  }
  const setBankChoice = (player, choice) => player.setAttribute(BANK_ATTRIBUTE, choice === "stop" ? "stop"
    : choice?.key && tileOrNull(choice.at)
      ? { key: String(choice.key), name: String(choice.name ?? "Bank"), at: tileOrNull(choice.at), from: tileOrNull(choice.from) }
      : null);

  /** The supplies picked: item id -> how many a trip. */
  function picks(player) {
    const saved = player.getAttribute(SUPPLIES_ATTRIBUTE);
    const out = new Map();
    for (const [key, amount] of Object.entries(saved && typeof saved === "object" ? saved : {})) {
      const id = Number(key);
      if (Number.isInteger(id) && Number(amount) > 0) out.set(id, Math.min(INVENTORY_SLOTS, Math.floor(Number(amount))));
    }
    return out;
  }
  function setAmount(player, id, amount) {
    const saved = player.getAttribute(SUPPLIES_ATTRIBUTE);
    const next = { ...(saved && typeof saved === "object" ? saved : {}) };
    if (amount > 0) next[id] = Math.min(INVENTORY_SLOTS, Math.floor(amount));
    else delete next[id];
    player.setAttribute(SUPPLIES_ATTRIBUTE, next);
  }
  /** Refill the most plentiful food the player started with. Prefer an existing pick on a tie. */
  function selectCarriedFood(player, carried) {
    const chosen = picks(player);
    let food = null, count = 0;
    for (const [id, amount] of carried) {
      if (amount < MIN_CARRIED_FOOD || !isFood(id)) continue;
      if (amount > count || (amount === count && chosen.has(id) && !chosen.has(food))) {
        food = id;
        count = amount;
      }
    }
    if (food === null) return;

    const next = Object.fromEntries([...chosen].filter(([id]) => !isFood(id)));
    next[food] = chosen.get(food) ?? Math.min(INVENTORY_SLOTS, count);
    player.setAttribute(SUPPLIES_ATTRIBUTE, next);
  }
  /** A row ticked (at its starting amount) or unticked. */
  const toggle = (player, id) => setAmount(player, id, picks(player).has(id) ? 0 : isFood(id) ? FOOD_AMOUNT : POTION_AMOUNT);
  /** A ticked row's amount, one more or less (at least 1). */
  const bump = (player, id, by) => {
    const now = picks(player).get(id);
    if (now) setAmount(player, id, Math.max(1, now + by));
  };
  /** How many slots the supplies picked take. */
  const slots = (player) => [...picks(player)].reduce((sum, [id, amount]) => sum + (definition(id)?.isStackable?.() ? 1 : amount), 0);

  /**
   * The Food view's rows: the food and potions in the player's bank and inventory (and any picked), one row an
   * item: { key, id, label, detail, available }. Picked first, then food, then potions, each by name.
   */
  function rows(player) {
    const counts = new Map();
    for (const entry of core.Bank?.layout?.(player) ?? []) {
      const id = entry?.item?.getId?.();
      if (Number.isInteger(id) && entry.item.getAmount?.() > 0) counts.set(id, (counts.get(id) ?? 0) + entry.item.getAmount());
    }
    const carried = new Map();
    for (const item of player.getInventory().getItems()) {
      if (item && item.getId() >= 0 && item.getAmount() > 0) carried.set(item.getId(), (carried.get(item.getId()) ?? 0) + item.getAmount());
    }
    const chosen = picks(player);
    const ids = new Set([...counts.keys(), ...carried.keys(), ...chosen.keys()].filter((id) => isSupply(id) && !definition(id)?.isNoted?.()));
    const list = [...ids].map((id) => {
      const banked = counts.get(id) ?? 0;
      const held = carried.get(id) ?? 0;
      const parts = [banked > 0 ? `${banked.toLocaleString("en-GB")} in bank` : "none in bank", held > 0 ? `${held} carried` : null].filter(Boolean);
      return {
        key: `supply:${id}`, id, label: definition(id)?.getName?.() ?? `Item ${id}`, detail: parts.join(", "),
        available: true, food: isFood(id), picked: chosen.has(id),
      };
    });
    return list.sort((a, b) => Number(b.picked) - Number(a.picked) || Number(b.food) - Number(a.food) || a.label.localeCompare(b.label));
  }

  /**
   * The potion the player should drink now, from what they carry: { slot, id } or null. `fighting`: boosts are drunk
   * only in a fight run (a boost worn off: every skill it boosts at or below its level).
   */
  function nextDrink(player, { fighting = false } = {}) {
    if (!Potions) return null;
    const skills = player.getSkillManager();
    const Skill = core.Skill;
    const items = player.getInventory().getItems();
    const want = (use) => {
      if (use.use === "cure") return Boolean(player.isPoisoned?.() || player.isVenomed?.());
      if (use.use === "prayer") {
        const max = skills.getMaxLevel(Skill.PRAYER);
        return max > 0 && skills.getCurrentLevel(Skill.PRAYER) <= Math.floor(max * PRAYER_SHARE);
      }
      if (use.use === "energy") return (player.getRunEnergy?.() ?? 100) < RUN_ENERGY;
      if (use.use === "boost") {
        return fighting && use.skills.every((name) => Skill[name] != null && skills.getCurrentLevel(Skill[name]) <= skills.getMaxLevel(Skill[name]));
      }
      return false;
    };
    // The fewest doses first, so the vials empty one by one.
    let best = null;
    for (let slot = 0; slot < items.length; slot++) {
      const item = items[slot];
      if (!item || item.getAmount() <= 0) continue;
      const potion = potionOf(item.getId());
      if (!potion || !want(potion)) continue;
      if (!best || potion.doses < best.doses) best = { slot, id: item.getId(), doses: potion.doses };
    }
    return best;
  }

  return {
    autoBank, setAutoBank: (player, on) => player.setAttribute(AUTO_BANK_ATTRIBUTE, Boolean(on)),
    killClosest: (player) => player.getAttribute(KILL_CLOSEST_ATTRIBUTE) === true,
    setKillClosest: (player, on) => player.setAttribute(KILL_CLOSEST_ATTRIBUTE, Boolean(on)),
    dropWhenFull, setDropWhenFull: (player, on) => player.setAttribute(DROP_ATTRIBUTE, Boolean(on)),
    lootWorth, stepWorth, worthText: (player) => worthText(lootWorth(player)), worth,
    picks, setAmount, selectCarriedFood, toggle, bump, slots, rows, nextDrink, isFood, isPotion, isSupply, potionOf,
    eatAt, stepEatAt, trainAs, trainName, stepTrainAs, setTrainAs,
    bankChoice, setBankChoice,
  };
}

module.exports = { createSupplies, potionUse, worthText, WORTH_STEPS, EAT_STEPS, EAT_DEFAULT, TRAIN_STEPS, TRAIN_NAMES };
