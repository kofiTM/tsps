/**
 * Server custom (kofi, 2026-11-26, watchdog): what a Living World bot wears and carries in its Lookup, by what it is
 * doing in the background ("hes chinning mm2 with no chins and no range gear ... make sure the bots are wearing the
 * right gear and inventory on lookup for the relevant task ... make sure they are using their own gear in the lookup,
 * not something made up").
 *
 * A background bot has no player in the game: its Lookup showed the gear and bag it logged out with, whatever its
 * job. This dresses it for the job from WHAT IT OWNS ONLY (its saved gear, bag and bank, and what it has got in the
 * background): for fighting (bossing, Slayer, combat training, the combat minigames, chinning and bursting) the best
 * pieces it owns for its style, looked for from its level's tier in data/definitions/bot-combat-gear.json downwards;
 * for skilling the best tool it owns and the materials it has. A slot it owns nothing better for keeps what it logged
 * out in; nothing is invented, added or taken. Quests, diaries and the other minigames keep the saved outfit.
 */
const fs = require("fs");
const path = require("path");

const GEAR_PATH = path.join(process.cwd(), "data", "definitions", "bot-combat-gear.json");
let gearFile = null;
function gear() {
  if (gearFile) return gearFile;
  try {
    gearFile = JSON.parse(fs.readFileSync(GEAR_PATH, "utf8")).combat_training ?? {};
  } catch {
    gearFile = {};
  }
  return gearFile;
}

const AXES = ["BRONZE_AXE", "IRON_AXE", "STEEL_AXE", "BLACK_AXE", "MITHRIL_AXE", "ADAMANT_AXE", "RUNE_AXE", "DRAGON_AXE"];
const PICKS = ["BRONZE_PICKAXE", "IRON_PICKAXE", "STEEL_PICKAXE", "BLACK_PICKAXE", "MITHRIL_PICKAXE", "ADAMANT_PICKAXE", "RUNE_PICKAXE", "DRAGON_PICKAXE"];
const TOOL_LEVEL = [1, 1, 6, 11, 21, 31, 41, 61];
const FOOD = ["SHARK", "MONKFISH", "SWORDFISH", "LOBSTER", "TUNA", "SALMON", "TROUT"];
const COMBAT_SKILLS = new Set(["attack", "strength", "defence", "hitpoints", "ranged", "magic", "slayer"]);
const COMBAT_MINIGAMES = /^(warriors_guild|pest_control|barbarian_assault|soul_wars|castle_wars|nightmare_zone|fight_|tzhaar|last_man)/;

/** What the job uses: { tool: [keys, best last], items: [[key, most shown]] } by the job's skill and key. */
function skillingKit(trains, key, level) {
  const has = (word) => key.includes(word);
  const logs = has("redwood") ? "REDWOOD_LOGS" : has("magic") ? "MAGIC_LOGS" : has("yew") ? "YEW_LOGS" : has("maple") ? "MAPLE_LOGS"
    : has("mahogany") ? "MAHOGANY_LOGS" : has("teak") ? "TEAK_LOGS" : has("willow") ? "WILLOW_LOGS" : has("oak") ? "OAK_LOGS" : "LOGS";
  switch (trains) {
    case "woodcutting": return { tool: AXES, items: [[logs, 27]] };
    case "mining": return { tool: PICKS, items: [[has("coal") ? "COAL" : has("iron") ? "IRON_ORE" : has("tin") ? "TIN_ORE" : has("copper") ? "COPPER_ORE"
      : has("limestone") ? "LIMESTONE" : has("gold") ? "GOLD_ORE" : has("mith") ? "MITHRIL_ORE" : has("adamant") ? "ADAMANTITE_ORE" : has("clay") ? "CLAY" : "IRON_ORE", 27]] };
    case "fishing":
      if (has("net") || has("shrimp")) return { items: [["SMALL_FISHING_NET", 1], ["RAW_SHRIMPS", 27]] };
      if (has("fly") || has("trout") || has("salmon")) return { items: [["FLY_FISHING_ROD", 1], ["FEATHER", 100000], ["RAW_TROUT", 26]] };
      if (has("lobster")) return { items: [["LOBSTER_POT", 1], ["RAW_LOBSTER", 27]] };
      if (has("harpoon") || has("tuna") || has("sword") || has("shark")) return { items: [["HARPOON", 1], [has("shark") ? "RAW_SHARK" : "RAW_TUNA", 27]] };
      return { items: [["FISHING_ROD", 1], ["FISHING_BAIT", 100000], [has("pike") ? "RAW_PIKE" : "RAW_SARDINE", 26]] };
    case "cooking": {
      const raw = ["SHRIMPS", "ANCHOVIES", "SARDINE", "HERRING", "MACKEREL", "TROUT", "COD", "PIKE", "SALMON", "TUNA", "LOBSTER", "BASS", "SWORDFISH", "MONKFISH",
        "SHARK", "ANGLERFISH", "KARAMBWAN", "CHICKEN", "BEEF"].find((name) => has(name.toLowerCase().replace(/s$/, "")));
      return { items: [[`RAW_${raw ?? "SHRIMPS"}`, 28]] };
    }
    case "firemaking": return { items: [["TINDERBOX", 1], [logs, 27]] };
    case "smithing":
      if (has("smelt")) return { items: has("bronze") ? [["COPPER_ORE", 14], ["TIN_ORE", 14]] : has("steel") ? [["IRON_ORE", 9], ["COAL", 18]] : [["IRON_ORE", 28]] };
      return { items: [["HAMMER", 1], [has("rune") ? "RUNITE_BAR" : has("adamant") ? "ADAMANTITE_BAR" : has("mith") ? "MITHRIL_BAR" : has("steel") ? "STEEL_BAR"
        : has("iron") ? "IRON_BAR" : "BRONZE_BAR", 27]] };
    case "fletching":
      if (has("headless") || has("arrow")) return { items: [["ARROW_SHAFT", 100000], ["FEATHER", 100000]] };
      return { items: [["KNIFE", 1], [logs, 27]] };
    case "crafting": return { items: [["NEEDLE", 1], ["THREAD", 100000], ["LEATHER", 26]] };
    case "runecrafting": return { items: [["PURE_ESSENCE", 28], ["RUNE_ESSENCE", 28], ...["AIR", "MIND", "WATER", "EARTH", "FIRE", "BODY", "COSMIC", "CHAOS", "NATURE", "LAW", "DEATH"]
      .flatMap((altar) => [[`${altar}_TALISMAN`, 1], [`${altar}_TIARA`, 1]])].slice(0, 26) };
    // Nothing carried for these: hands free.
    case "agility": case "thieving": case "herblore": return { items: [] };
    case "prayer": return { items: [[has("dragon") ? "DRAGON_BONES" : has("big") ? "BIG_BONES" : "BONES", 28]] };
    case "farming": return { items: [["RAKE", 1], ["SEED_DIBBER", 1], ["SPADE", 1], ["SECATEURS", 1]] };
    case "hunter": return { items: [[has("chin") || has("box") ? "BOX_TRAP" : "BIRD_SNARE", 5]] };
    case "construction": return { items: [["HAMMER", 1], ["SAW", 1], [has("mahogany") ? "MAHOGANY_PLANK" : has("teak") ? "TEAK_PLANK" : has("oak") ? "OAK_PLANK" : "PLANK", 24]] };
    default: return null;
  }
}

/**
 * The outfit for the job from what it owns, or null to keep the saved one.
 * ctx: { core, lw, profile, level(name), owned: Map(item id -> amount), jobGear: [item id], jobKit: the work method's kit }
 * -> { equip: [[slotKey, id, amount]], clear: [slotKey], inventory: [[id, amount]] | null }
 */
function outfitFor(ctx) {
  const { core, lw, profile, level, owned } = ctx;
  const doing = lw?.doing;
  if (!doing?.kind) return null;
  const ids = core.ItemIdentifiers ?? {};
  const idOf = (key) => (Number.isInteger(ids[key]) ? ids[key] : null);
  const have = (id) => (id === null ? 0 : Number(owned.get(id)) || 0);
  const key = String(doing.key ?? "").toLowerCase();
  const trains = String(doing.trains ?? "").toLowerCase();
  const equip = [];
  const clear = [];
  const inventory = [];
  const carry = (name, most) => {
    const id = idOf(name);
    const amount = Math.min(most, have(id));
    if (amount > 0) inventory.push([id, amount]);
  };
  const done = () => (equip.length || inventory.length ? { equip, clear, inventory: inventory.length ? inventory : null } : null);

  // A PKer on a trip (living/Pking.Living.js pick: doing.worn, doing.bag): the set it took, as it set off in it. Every
  // piece is its own (the set's gear is checked against its bank as it leaves; its food and potions were bought then).
  if (doing.kind === "pk" && Array.isArray(doing.worn)) {
    const slots = ["HEAD_SLOT", "CAPE_SLOT", "AMULET_SLOT", "WEAPON_SLOT", "BODY_SLOT", "SHIELD_SLOT", "LEG_SLOT", "HANDS_SLOT", "FEET_SLOT", "RING_SLOT", "AMMUNITION_SLOT"];
    const worn = new Set();
    for (const [slot, id, amount] of doing.worn) {
      if (!Number.isInteger(id) || !slots.includes(slot) || worn.has(slot)) continue;
      equip.push([slot, id, Math.max(1, Math.floor(Number(amount) || 1))]);
      worn.add(slot);
    }
    for (const slot of slots) if (!worn.has(slot)) clear.push(slot);
    for (const [id, amount] of Array.isArray(doing.bag) ? doing.bag : []) if (Number.isInteger(id) && amount > 0) inventory.push([id, Math.floor(amount)]);
    return done();
  }

  const chinning = /^chinning/.test(key);
  const bursting = /^bursting|^barraging/.test(key);
  const fighting = doing.kind === "boss" || doing.kind === "slayer" || chinning || bursting
    || (doing.kind === "work" && (COMBAT_SKILLS.has(trains) || /^fight-|slayer-task/.test(key)) && !/^(bury|cast)/.test(key))
    || (doing.kind === "minigame" && COMBAT_MINIGAMES.test(key));
  if (fighting) {
    const style = chinning || trains === "ranged" ? "ranged" : bursting || trains === "magic" || /burst|barrage/.test(String(doing.tactic ?? "")) ? "magic"
      : ["melee", "ranged", "magic"].includes(lw.style ?? profile.lastStyle) ? lw.style ?? profile.lastStyle : "melee";
    const tiers = [...(gear()[style === "ranged" ? "rangedTiers" : style === "magic" ? "magicTiers" : "gearTiers"] ?? [])]
      .filter((tier) => (Number(tier.minLevel) || 1) <= level(style === "melee" ? "attack" : style)).reverse();
    // The best piece it owns, from its own tier down. None owned: the slot keeps what it logged out in.
    const pick = (listOf) => {
      for (const tier of tiers) {
        const found = (listOf(tier) ?? []).map((name) => (name ? idOf(name) : null)).find((id) => id !== null && have(id) > 0);
        if (found !== undefined) return found;
      }
      return null;
    };
    for (const slot of new Set(tiers.flatMap((tier) => Object.keys(tier.armour ?? {})))) {
      const id = pick((tier) => tier.armour?.[slot]);
      if (id !== null) equip.push([slot, id, 1]);
    }
    if (chinning) {
      const chin = [doing.chinId, idOf("BLACK_CHINCHOMPA"), idOf("RED_CHINCHOMPA_2"), idOf("RED_CHINCHOMPA"), idOf("CHINCHOMPA_2"), idOf("CHINCHOMPA")]
        .find((id) => Number.isInteger(id) && have(id) > 0);
      if (chin !== undefined) {
        equip.push(["WEAPON_SLOT", chin, have(chin)]);
        clear.push("AMMUNITION_SLOT");
      }
    } else {
      const weapon = pick((tier) => tier.weapons);
      if (weapon !== null) {
        equip.push(["WEAPON_SLOT", weapon, 1]);
        if (style === "ranged") {
          clear.push("SHIELD_SLOT");
          const ammo = pick((tier) => tier.ammo);
          if (ammo !== null) equip.push(["AMMUNITION_SLOT", ammo, have(ammo)]);
        } else clear.push("AMMUNITION_SLOT");
      }
    }
    // Kofi (2026-11-27): the job's own gear (the boss's Wiki sets, the Slayer set and the monster's Slayer equipment:
    // "living:job-gear", budget first and best in slot last) goes on over the general picks, each piece only if owned.
    const slotOf = (slot) => (Number.isInteger(slot) ? slot : core.Equipment?.[slot]);
    for (const id of ctx.jobGear ?? []) {
      if (have(id) <= 0) continue;
      const slot = core.ItemDefinition?.forId?.(id)?.getEquipmentType?.()?.getSlot?.();
      if (!Number.isInteger(slot) || slot < 0) {
        if (!inventory.some(([held]) => held === id)) inventory.push([id, Math.min(have(id), core.ItemDefinition?.forId?.(id)?.isStackable?.() === true ? 100000 : 1)]);
        continue;
      }
      if (chinning && slot === slotOf("WEAPON_SLOT")) continue;
      for (let index = equip.length - 1; index >= 0; index--) if (slotOf(equip[index][0]) === slot) equip.splice(index, 1);
      equip.push([slot, id, slot === slotOf("AMMUNITION_SLOT") ? have(id) : 1]);
    }
    if (style === "magic") for (const rune of ["DEATH_RUNE", "BLOOD_RUNE", "CHAOS_RUNE", "WATER_RUNE", "FIRE_RUNE", "AIR_RUNE", "MIND_RUNE"]) carry(rune, 100000);
    if (doing.tactic === "cannon") {
      for (const part of ["CANNON_BASE", "CANNON_STAND", "CANNON_BARRELS", "CANNON_FURNACE"]) carry(part, 1);
      carry("CANNONBALL", 100000);
    }
    if (doing.kind === "boss") carry("PRAYER_POTION4", 4);
    const food = FOOD.find((name) => have(idOf(name)) > 0);
    if (food) carry(food, doing.kind === "boss" ? 14 : 8);
    return done();
  }

  // Skilling: the best tool it owns, and the materials it has.
  const skill = doing.kind === "work" ? trains
    : doing.kind === "minigame" ? (/shooting_stars|motherlode|volcanic_mine/.test(key) ? "mining" : /forestry/.test(key) ? "woodcutting"
      : /^rune_supply/.test(key) ? (doing.mode === "shop" ? "" : "runecrafting") : /mahogany_homes/.test(key) ? "construction" : /tithe_farm/.test(key) ? "farming"
        : /agility|sepulchre/.test(key) ? "agility" : /pyramid_plunder|stealing_artefacts/.test(key) ? "thieving" : /trawler|tempoross|aerial_fishing/.test(key) ? "fishing" : "") : "";
  if (!skill) return null;
  if (/^cast/.test(key)) {
    const staff = ["STAFF_OF_FIRE", "STAFF_OF_AIR", "STAFF_OF_WATER", "STAFF_OF_EARTH", "STAFF"].map(idOf).find((id) => have(id) > 0);
    if (staff !== undefined) {
      equip.push(["WEAPON_SLOT", staff, 1]);
      clear.push("AMMUNITION_SLOT");
    }
    for (const rune of ["MIND_RUNE", "CHAOS_RUNE", "AIR_RUNE", "WATER_RUNE", "EARTH_RUNE", "FIRE_RUNE"]) carry(rune, 100000);
    return done();
  }
  // The job's own method (data/living/world-methods.json, "living:job-kit"): its tools, what it uses up and what it
  // makes, each as far as the bot owns it. Jobs with no method (the minigames) use the list above.
  const method = ctx.jobKit;
  if (method) {
    const wield = method.tools.filter((id) => AXES.concat(PICKS).some((name) => idOf(name) === id));
    const toolList = wield.length ? (AXES.some((name) => idOf(name) === wield[0]) ? AXES : PICKS) : null;
    if (toolList) {
      const at = level(skill);
      const best = toolList.map((name, index) => [idOf(name), TOOL_LEVEL[index]]).filter(([id, need]) => at >= need && have(id) > 0).pop();
      if (best) {
        if (level("attack") >= best[1]) equip.push(["WEAPON_SLOT", best[0], 1]);
        else inventory.push([best[0], 1]);
      }
    }
    for (const id of method.tools) if (!wield.includes(id) && have(id) > 0) inventory.push([id, core.ItemDefinition?.forId?.(id)?.isStackable?.() === true ? have(id) : 1]);
    const stackable = (id) => core.ItemDefinition?.forId?.(id)?.isStackable?.() === true;
    let free = 28 - inventory.length;
    const inputs = method.inputs.filter(([id]) => have(id) > 0);
    // What it uses up: a bag's worth in the recipe's proportions (14 copper and 14 tin; a stack whole).
    const perSet = inputs.reduce((sum, [id, amount]) => sum + (stackable(id) ? 0 : amount), 0);
    const sets = perSet > 0 ? Math.max(1, Math.floor((free - inputs.filter(([id]) => stackable(id)).length) / perSet)) : 0;
    for (const [id, amount] of inputs) {
      const carried = stackable(id) ? have(id) : Math.min(have(id), amount * sets);
      if (carried > 0) {
        inventory.push([id, carried]);
        free -= stackable(id) ? 1 : carried;
      }
    }
    // What it has made or gathered, in the room left (a gatherer's bag fills with it).
    for (const id of [method.output, ...method.loot]) {
      if (!Number.isInteger(id) || have(id) <= 0 || free <= 0) continue;
      const carried = stackable(id) ? have(id) : Math.min(have(id), inputs.length ? Math.min(free, 4) : free - 1);
      if (carried > 0) {
        inventory.push([id, carried]);
        free -= stackable(id) ? 1 : carried;
      }
    }
    if (!equip.some(([slot]) => slot === "WEAPON_SLOT")) clear.push("WEAPON_SLOT");
    clear.push("SHIELD_SLOT", "AMMUNITION_SLOT");
    return { equip, clear, inventory };
  }
  const kit = skillingKit(skill, key, level(skill));
  if (!kit) return null;
  if (kit.tool) {
    const at = level(skill);
    const tool = kit.tool.map((name, index) => [idOf(name), TOOL_LEVEL[index]]).filter(([id, need]) => at >= need && have(id) > 0).pop()?.[0];
    // Wielded when it could wield it (an axe or pickaxe needs the same Attack level); otherwise carried.
    if (tool !== undefined) {
      if (level("attack") >= TOOL_LEVEL[kit.tool.findIndex((name) => idOf(name) === tool)]) {
        equip.push(["WEAPON_SLOT", tool, 1]);
        clear.push("AMMUNITION_SLOT");
      } else inventory.push([tool, 1]);
    }
  }
  for (const [name, most] of kit.items ?? []) carry(name, most);
  // Kofi (2026-11-27, a bot runecrafting "has melee gear and combat inventory"): a skilling job is done with its weapon
  // and shield put away (unless the weapon is the job's tool) and only the job's things in its bag. What it doesn't own
  // isn't shown, so the bag can be empty.
  if (!equip.some(([slot]) => slot === "WEAPON_SLOT")) clear.push("WEAPON_SLOT");
  clear.push("SHIELD_SLOT", "AMMUNITION_SLOT");
  return { equip, clear, inventory: inventory.slice(0, 28) };
}

module.exports = { outfitFor };
