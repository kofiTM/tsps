"use strict";
// Making things, the bank-loop skills: Cooking (and its mixing: pies, pizzas, doughs, wine), Smelting, Smithing (and
// cannonballs), Fletching, Herblore (and grinding), gem cutting and spinning (Crafting, with its leather, glass, pottery,
// weaving, battlestaves and jewellery), Firemaking, burying bones and scattering ashes (Prayer), High and Low Level
// Alchemy, enchanting jewellery, Superheat Item and the Lunar Spin Flax, Tan Leather, Superglass Make, Plank Make, String
// Jewellery, Bake Pie and Humidify (Magic) and Runecraft (essence to an altar whose
// ruins are near, through the ruins and back). Every recipe comes from the
// skill's own tables in tsps, and is made the way a player makes it, with their clicks (driver.js sends them):
//
//   at a station, with its option (Smelt on a furnace, Smith on an anvil, Spin on a wheel, Cook on a range) or an
//   item used on it (raw food on a fire); an item used on another (a knife on logs, a herb on a vial of water);
//   an item's own option, one by one (Clean a herb, Bury a bone); a spell on an item (High Level Alchemy); or a
//   tinderbox on logs, one fire after another.
//
// Most then ask "how many?" in the chatbox (the skillmulti, group 270: answered with All), the anvil in its own
// window (312). A batch is a full inventory: what the recipe uses, in its proportions, around the tools it needs;
// the bank refills it until the bank runs out.

const path = require("node:path");
const { createWild } = require("./wild");
const { chebyshev, tileOf, offLimits } = require("./scan");

const pluginFile = (...parts) => require(path.join(__dirname, "..", "..", ...parts));
const INVENTORY_SLOTS = 28;
// A station this far from where the player stands, on any floor, is "here" (a floor up or down counts FLOOR_TILES more):
// the spinning wheel a floor below Lumbridge's bank.
const STATION_TILES = 30;
const FLOOR_TILES = 15;
const SKILLMULTI = { group: 270, firstItem: 15, all: 28 };
const ANVIL = { group: 312, all: 7 };
// The furnace's jewellery windows (crafting_gold 446, silver_crafting 6) and their All buttons (crafting.json's quantities).
const GOLD_JEWELLERY = { group: 446, all: 64 };
const SILVER_JEWELLERY = { group: 6, all: 36 };
const ITEMS_WIDGET = 149 << 16;
// Runecraft: ruins this far off are offered; the levels are the Wiki's (Runecraft), as tsps keeps its altar table to
// itself. From Cosmic on, an altar binds pure essence only.
const RUINS_TILES = 100;
const ALTAR_LEVELS = { Air: 1, Mind: 2, Water: 5, Earth: 9, Fire: 14, Body: 20, Cosmic: 27, Chaos: 35, Nature: 44, Law: 54, Death: 65, Blood: 77, Wrath: 95 };
const ANY_ESSENCE_ALTARS = new Set(["Air", "Mind", "Water", "Earth", "Fire", "Body"]);
// Combination runes (Wiki: Combination rune, as Runecrafting's own table has it): an elemental rune used on another
// element's altar, with pure essence and the used rune's talisman (spent), at these levels.
const COMBINATIONS = {
  Air: [["WATER", "MIST", 6], ["EARTH", "DUST", 10], ["FIRE", "SMOKE", 15]],
  Water: [["AIR", "MIST", 6], ["EARTH", "MUD", 13], ["FIRE", "STEAM", 19]],
  Earth: [["WATER", "MUD", 13], ["AIR", "DUST", 10], ["FIRE", "LAVA", 23]],
  Fire: [["WATER", "STEAM", 19], ["AIR", "SMOKE", 15], ["EARTH", "LAVA", 23]],
};
// Essence pouches (Runecrafting's own items): carried along, filled at the bank and emptied at the altar.
const POUCHES = ["rcu_pouch_small", "rcu_pouch_medium", "rcu_pouch_medium_degrade", "rcu_pouch_large", "rcu_pouch_large_degrade",
  "rcu_pouch_giant", "rcu_pouch_giant_degrade", "rcu_pouch_colossal", "rcu_pouch_colossal_degrade"];
// Enchanting: the gem names the spell (Wiki: Enchantment spells; tsps keeps its table inside its plugin), each spell its
// level; a cosmic rune a cast, the elemental runes (or a staff) with it.
const ENCHANT_GEMS = { sapphire: 1, opal: 1, emerald: 2, jade: 2, ruby: 3, "red topaz": 3, diamond: 4, dragonstone: 5, onyx: 6, zenyte: 7 };
const ENCHANT_LEVELS = [0, 7, 27, 49, 57, 68, 87, 93];
// Each enchantment's runes besides its cosmic (Wiki): the elemental ones may come from a staff; blood and soul can't.
const ENCHANT_RUNES = [[], ["WATER_RUNE"], ["AIR_RUNE"], ["FIRE_RUNE"], ["EARTH_RUNE"], ["WATER_RUNE", "EARTH_RUNE"], ["FIRE_RUNE", "EARTH_RUNE"], ["BLOOD_RUNE", "SOUL_RUNE"]];
const ENCHANTABLE = new RegExp(`^(${Object.keys(ENCHANT_GEMS).join("|")}) (ring|necklace|amulet|bracelet)$`, "i");
const SPELL_TICKS = { enchant: 3, superheat: 3 };
const SUPERHEAT_LEVEL = 43;
// Lunar spells cast on the inventory (five at a time): a cast this often; the elemental runes may come from a staff.
const LUNAR_TICKS = 5;
const ELEMENTAL_RUNES = new Set(["AIR_RUNE", "WATER_RUNE", "EARTH_RUNE", "FIRE_RUNE"]);
// More Lunar spells (Wiki): each one's runes, its level, and how often it goes on by itself once cast.
const LUNAR = {
  plank: { name: "Plank Make", level: 86, runes: ["ASTRAL_RUNE", "EARTH_RUNE", "NATURE_RUNE"], everyTicks: 6, dreamMentor: true },
  string: { name: "String Jewellery", level: 80, runes: ["ASTRAL_RUNE", "EARTH_RUNE", "WATER_RUNE"], everyTicks: 3 },
  pie: { name: "Bake Pie", level: 65, runes: ["ASTRAL_RUNE", "WATER_RUNE", "FIRE_RUNE"], everyTicks: 3 },
  humidify: { name: "Humidify", level: 68, runes: ["ASTRAL_RUNE", "WATER_RUNE", "FIRE_RUNE"], everyTicks: 3, dreamMentor: true },
};
// Plank Make: a log into its plank for 70% of the sawmill's price (Wiki: Plank Make), as Lunar's own table has it.
const PLANK_MAKE = [["LOGS", "PLANK", 70], ["OAK_LOGS", "OAK_PLANK", 175], ["TEAK_LOGS", "TEAK_PLANK", 350], ["MAHOGANY_LOGS", "MAHOGANY_PLANK", 1050],
  ["CAMPHOR_LOGS", "CAMPHOR_PLANK", 1750], ["IRONWOOD_LOGS", "IRONWOOD_PLANK", 3500], ["ROSEWOOD_LOGS", "ROSEWOOD_PLANK", 5250]];
// String Jewellery: what it strings, as Lunar's own table has it (the gem amulets to dragonstone, opal, jade and topaz,
// the salve shard, the symbol and the emblem; not onyx or zenyte).
const UNSTRUNG = [["GOLD_AMULET_U_", "GOLD_AMULET"], ["SAPPHIRE_AMULET_U_", "SAPPHIRE_AMULET"], ["EMERALD_AMULET_U_", "EMERALD_AMULET"],
  ["RUBY_AMULET_U_", "RUBY_AMULET"], ["DIAMOND_AMULET_U_", "DIAMOND_AMULET"], ["DRAGONSTONE_AMULET_U_", "DRAGONSTONE_AMULET"],
  ["OPAL_AMULET_U_", "OPAL_AMULET"], ["JADE_AMULET_U_", "JADE_AMULET"], ["TOPAZ_AMULET_U_", "TOPAZ_AMULET"],
  ["SALVE_SHARD", "SALVE_AMULET"], ["UNSTRUNG_SYMBOL", "UNBLESSED_SYMBOL"], ["UNSTRUNG_EMBLEM", "UNPOWERED_SYMBOL"]];
// Humidify: the empty vessels it fills (Wiki).
const HUMIDIFY = [["VIAL", "VIAL_OF_WATER"], ["JUG", "JUG_OF_WATER"], ["BUCKET", "BUCKET_OF_WATER"], ["BOWL", "BOWL_OF_WATER"]];
// Low Level Alchemy (Wiki): level 21, a cast every 3 ticks.
const LOW_ALCH = { name: "Low Level Alchemy", level: 21, everyTicks: 3 };
const HEAD_SLOT = 0;
const CAPE_SLOT = 1;
const inputIds = ({ id, alternatives }) => alternatives ? [id, ...alternatives] : [id];
const NAMES = {
  ranges: ["Range", "Cooking range", "Stove", "Oven", "Clay Oven", "Fire", "Forester's Campfire"],
  furnaces: ["Furnace", "Small furnace"],
  anvils: ["Anvil"],
  wheels: ["Spinning wheel", "Spinning Wheel"],
  looms: ["Loom"],
  potters: ["Potter's Wheel", "Potter's wheel"],
  ovens: ["Pottery Oven", "Pottery oven"],
};

function createMaker({ core, settings }) {
  const { ItemDefinition, Skill, MapObjects, ObjectDefinition, RegionManager, Bank, CacheDefinitions, WorldDefinition, TaskManager } = core;
  // The Wilderness, kept out unless settings.wildernessSkilling (wild.js): no station or altar in it.
  const wild = createWild({ core, settings });
  const members = () => WorldDefinition?.isMembersWorld?.() !== false;
  const warn = (text) => console.warn(`[tsps-autoskill] ${text}`);
  const load = (label, open) => { try { return open(); } catch (error) { warn(`no ${label}: ${error?.message ?? error}`); return null; } };
  const level = (player, skill) => player.getSkillManager().getMaxLevel(skill);
  const name = (id) => ItemDefinition.forId(id)?.getName?.() ?? `item ${id}`;
  /** The skills whose own code fires skills:produced for what it makes (driver.js credit()). */
const REPORTING_SKILLS = new Set(["Cooking", "Smithing", "Fletching", "Crafting", "Herblore"]);
const lower = (id) => name(id).toLowerCase();
  const a = (noun) => `${/^[aeiou]/.test(noun) ? "an" : "a"} ${noun}`;
  const stackable = (id) => Boolean(ItemDefinition.forId(id)?.isStackable?.());
  /** Whether a quest is done, by tsps's quests ("quest:is-complete"). */
  const questDone = (player, key) => {
    const request = { player, key, complete: false };
    core.PluginManager?.emitCustomEvent?.("quest:is-complete", request);
    return request.complete === true;
  };
  /** "song_of_the_elves" -> "Song of the Elves". */
  const questName = (key) => String(key ?? "").replace(/:\w+$/, "").split("_")
    .map((word, index) => (index > 0 && ["of", "the", "and", "a", "in", "to"].includes(word) ? word : word.charAt(0).toUpperCase() + word.slice(1))).join(" ");
  const I = () => core.ItemIdentifiers ?? {};
  /** Whether content lifts a spell's quest (a league relic: "magic:spell-unlocked"), as the spell's own check asks. */
  const spellUnlocked = (player, spellName) => {
    const request = { player, name: spellName.toLowerCase(), unlocked: false };
    core.PluginManager?.emitCustomEvent?.("magic:spell-unlocked", request);
    return request.unlocked === true;
  };

  // The skills' modules, once the server is up (several build their tables as they register).
  let skills = null;
  const modules = () => skills ?? (skills = {
    Cooking: load("cooking", () => pluginFile("skills", "Cooking.plugin")),
    Smithing: load("smelting", () => pluginFile("skills", "Smithing.plugin")),
    SmithingData: load("smithing data", () => pluginFile("skills", "smithing", "Data.Smithing")),
    Sessions: load("smithing sessions", () => pluginFile("skills", "smithing", "Sessions.Smithing")),
    Fletching: members() ? load("fletching", () => pluginFile("skills", "fletching", "Shared.Fletching")) : null,
    // A recipe's tool by tsps's name for it ("knife", "plainKnife", "chisel"): the items it takes, the first the one held.
    fletchingTools: members() ? load("fletching tools", () => pluginFile("skills", "data", "fletching.json").tools) : null,
    Herblore: members() ? load("herblore", () => pluginFile("skills", "herblore", "Common.Herblore")) : null,
    Crafting: load("crafting", () => pluginFile("skills", "crafting", "Shared.Crafting")),
    Firemaking: load("firemaking", () => pluginFile("skills", "Firemaking.plugin")),
    bones: load("bones", () => pluginFile("skills", "data", "bones.json").bones),
    ashes: load("ashes", () => pluginFile("skills", "data", "ashes.json").ashes),
    CookingCommon: load("cooking mixing", () => pluginFile("skills", "cooking", "Common.Cooking")),
    cookingData: load("cooking data", () => pluginFile("skills", "data", "cooking.json")),
    FarmingData: members() ? load("farming", () => pluginFile("skills", "farming", "Data.Farming")) : null,
    Ectofuntus: members() ? load("ectofuntus", () => pluginFile("skills", "ectofuntus", "Common.Ectofuntus")) : null,
    RalosRise: members() ? load("ralos' rise", () => pluginFile("skills", "ralosrise", "Common.RalosRise")) : null,
    RalosBowl: members() ? load("libation bowl", () => pluginFile("skills", "ralosrise", "LibationBowl.RalosRise")) : null,
    Pyres: members() ? load("pyre ships", () => pluginFile("skills", "firemaking", "BarbarianPyres.plugin")) : null,
    // Crossbow Bolt Enchantments: the spell's own table (gem, level, runes, and the bolts it turns into which).
    bolts: members() ? load("bolt enchanting", () => pluginFile("skills", "data", "bolt-enchanting.json")) : null,
  });

  /** Every recipe, built once: key -> recipe. */
  let catalogue = null;
  // Farming's crop table fills as the server starts: the catalogue is built again once it's there (the saplings').
  let withCrops = false;
  const cropsReady = () => Boolean(modules().FarmingData?.CROPS?.size);
  function recipes() {
    if (catalogue && (withCrops || !cropsReady())) return catalogue;
    withCrops = cropsReady();
    const m = modules();
    const list = [];
    // A product made from more than one thing (arrow shafts from every log) is keyed by what it's made from too.
    const keys = new Set();
    const add = (recipe) => {
      if (!recipe || !recipe.inputs.every((input) => Number.isInteger(input.id))) return;
      // Whether the game itself says what this recipe made: these skills fire skills:produced for every product
      // (their own Common.produced and its like), with how many. A run counts those rather than the inputs it
      // ate, which is the only count that is right where a recipe can fail -- iron ore too impure to refine
      // makes no bar (driver.js credit()). Spells, burials, alching and the rest report nothing, so those are
      // still counted from the inputs.
      if (recipe.reports === undefined) recipe.reports = REPORTING_SKILLS.has(recipe.skill) && Number.isInteger(recipe.output);
      if (keys.has(recipe.key)) recipe.key = `${recipe.key}:${recipe.inputs.map((input) => input.id).join("+")}`;
      if (keys.has(recipe.key)) return;
      keys.add(recipe.key);
      list.push(recipe);
    };
    // Cooking: raw food on a fire or range (a range's Cook takes the same menu).
    for (const [raw, food] of m.Cooking?.COOKABLE_BY_RAW ?? new Map()) {
      add({
        key: `make:cook:${raw}`, skill: "Cooking", skillEnum: Skill.COOKING, level: food.level,
        label: `Cook ${lower(raw).replace(/^raw /, "")}`, doing: `cooking ${lower(raw).replace(/^raw /, "")}`,
        inputs: [{ id: raw, per: 1 }], output: food.cooked, tools: [], station: { names: food.rangeOnly ? NAMES.ranges.filter((each) => !/fire/i.test(each)) : NAMES.ranges, use: "item" },
        menu: "skillmulti", busy: (player) => Boolean(m.Cooking?.isCookingActive?.(player)),
      });
    }
    // Cooking's mixing (cooking.json, as Recipes.Cooking makes it): one ingredient on another (a pie shell and its
    // fillings, the pizza steps; a mix of three or more, the chocolate bomb's, by two of them, as Recipes.Cooking finds a
    // recipe by any two of its ingredients), flour on each water into each dough (one menu, the dough picked in it), and
    // grapes on a jug of water (the wine ferments in the bank as in the inventory).
    const cook = m.CookingCommon;
    const cookObj = (entry) => (Number.isInteger(entry) ? entry : load(`cooking item ${entry}`, () => cook.gameval("obj", entry)));
    for (const row of m.cookingData?.recipes ?? []) {
      const productId = cookObj(row.product);
      const ingredients = (row.ingredients ?? []).map((entry) => (Array.isArray(entry) ? { id: cookObj(entry[0]), per: entry[1] } : { id: cookObj(entry), per: 1 }));
      if (!Number.isInteger(productId) || ingredients.length < 2 || !ingredients.every((each) => Number.isInteger(each.id))) continue;
      if ((row.members ?? CacheDefinitions.getItem(productId)?.isMembers === true) && !members()) continue;
      add({
        key: `make:mixfood:${productId}`, skill: "Cooking", skillEnum: Skill.COOKING, level: row.level ?? 1,
        label: `Make ${lower(productId)}`, doing: `making ${lower(productId)}`, inputs: ingredients, output: productId, tools: [],
        pair: [ingredients[0].id, ingredients[1].id], menu: "skillmulti", busy: () => false,
      });
    }
    const dough = load("doughs", () => cook?.doughData?.());
    for (const water of dough?.waters ?? []) {
      for (const product of dough.products ?? []) {
        if (!Number.isInteger(product.productId) || ((product.members ?? CacheDefinitions.getItem(product.productId)?.isMembers === true) && !members())) continue;
        add({
          key: `make:dough:${product.productId}:${water.id}`, skill: "Cooking", skillEnum: Skill.COOKING, level: product.level ?? 1,
          label: `Make ${lower(product.productId)}`, doing: `making ${lower(product.productId)}`,
          inputs: [{ id: dough.flourId, per: 1 }, { id: water.id, per: 1 }], output: product.productId, tools: [],
          // A dough gives back its pot and the empty bucket too: three slots each.
          extraPerSet: 1, pair: [dough.flourId, water.id], menu: "skillmulti", busy: () => false,
        });
      }
    }
    const jugOfWater = cookObj("jug_water");
    for (const wine of members() ? load("wines", () => cook?.wineData?.()) ?? [] : []) {
      if (!Number.isInteger(wine.grapesId) || !Number.isInteger(wine.unfermentedId) || !Number.isInteger(jugOfWater)) continue;
      add({
        key: `make:wine:${wine.grapesId}`, skill: "Cooking", skillEnum: Skill.COOKING, level: wine.level ?? 1,
        label: `Make ${lower(wine.wineId).replace(/^jug of /, "")}`, doing: `making ${lower(wine.wineId).replace(/^jug of /, "")}`,
        inputs: [{ id: wine.grapesId, per: 1 }, { id: jugOfWater, per: 1 }], output: wine.unfermentedId, tools: [],
        pair: [wine.grapesId, jugOfWater], menu: "skillmulti", busy: () => false,
      });
    }
    // Smelting at a furnace (molten glass included: its skill is Crafting).
    for (const bar of m.Smithing?.SMELTING_RECIPES ?? []) {
      if (bar.members && !members()) continue;
      const crafting = String(bar.skill ?? "").toUpperCase() === "CRAFTING";
      add({
        key: `make:smelt:${bar.barId}`, skill: crafting ? "Crafting" : "Smithing", skillEnum: crafting ? Skill.CRAFTING : Skill.SMITHING, level: bar.level,
        label: `Smelt ${lower(bar.barId).replace(/ bar$/, " bars")}`, doing: `smelting ${lower(bar.barId).replace(/ bar$/, " bars")}`,
        inputs: bar.ingredients.map(([id, amount]) => ({ id, per: amount })), output: bar.barId, tools: [],
        station: { names: bar.furnace ? [bar.furnace] : NAMES.furnaces, use: bar.notInMenu ? "item" : "option", option: "Smelt" },
        menu: "skillmulti", busy: (player) => Boolean(m.Smithing?.isSmeltingActive?.(player)),
        unavailableExtra: bar.quest ? (player) => questDone(player, bar.quest) ? null : `Needs ${m.SmithingData.questName(bar.quest)}` : null,
      });
    }
    // Superheat Item: the same bars, cast on the ore (nature and fire runes, or a fire staff).
    for (const bar of m.Smithing?.SMELTING_RECIPES ?? []) {
      if (bar.quest || bar.notInMenu || (bar.members && !members()) || String(bar.skill ?? "").toUpperCase() === "CRAFTING") continue;
      add({
        key: `make:superheat:${bar.barId}`, skill: "Magic", skillEnum: Skill.MAGIC, level: SUPERHEAT_LEVEL,
        label: `Superheat ${lower(bar.barId).replace(/ bar$/, " bars")}`, doing: `superheating ${lower(bar.barId).replace(/ bar$/, " bars")}`,
        inputs: bar.ingredients.map(([id, amount]) => ({ id, per: amount })), output: bar.barId,
        tools: [core.ItemIdentifiers?.NATURE_RUNE].filter(Number.isInteger), optionalTools: [core.ItemIdentifiers?.FIRE_RUNE].filter(Number.isInteger),
        keepAll: true, spell: "Superheat Item", everyTicks: SPELL_TICKS.superheat, busy: () => false,
        unavailableExtra: (player) => (level(player, Skill.SMITHING) < bar.level ? `Needs Smithing ${bar.level}` : null),
      });
    }
    // Lunar spells that make Crafting materials, as CraftingSpells reads them (data/crafting-spells.json): Spin Flax,
    // Tan Leather on each hide, and Superglass Make (below).
    const lunar = load("crafting spells", () => pluginFile("skills", "data", "crafting-spells.json"))?.lunar;
    const lunarCheck = (player) => (player.getSpellbook?.() !== core.MagicSpellbook?.LUNAR ? "Needs the Lunar spellbook"
      : level(player, Skill.DEFENCE) < (lunar.defenceLevel ?? 40) ? `Needs Defence ${lunar.defenceLevel ?? 40}` : null);
    for (const [spellName, spell] of Object.entries(lunar?.spells ?? {})) {
      const runes = (spell.runes ?? []).map(([rune]) => [rune, core.ItemIdentifiers?.[rune]]).filter(([, id]) => Number.isInteger(id));
      for (const [from, to] of spell.conversions ?? []) {
        const input = core.ItemIdentifiers?.[from];
        const output = core.ItemIdentifiers?.[to];
        if (!Number.isInteger(input) || !Number.isInteger(output)) continue;
        add({
          // The spell is Magic, but what it makes is Crafting's and the game says so (skills:produced), so the
          // run counts what came out rather than what went in.
          reports: true,
          key: `make:lunar:${input}`, skill: "Magic", skillEnum: Skill.MAGIC, level: spell.level,
          label: `Cast ${spellName} on ${lower(input)}`, doing: `casting ${spellName} on ${lower(input)}`, inputs: [{ id: input, per: 1 }], output,
          tools: runes.filter(([rune]) => !ELEMENTAL_RUNES.has(rune)).map(([, id]) => id),
          optionalTools: runes.filter(([rune]) => ELEMENTAL_RUNES.has(rune)).map(([, id]) => id),
          keepAll: true, castSelf: spellName, everyTicks: LUNAR_TICKS, busy: () => false, unavailableExtra: lunarCheck,
        });
      }
    }
    // Superglass Make: buckets of sand, each kind of ash the spell's table matches with them (soda ash, seaweed or swamp
    // weed a sand each, giant seaweed six) a row, so a trip is 12 sand and 12 seaweed, or 18 sand and 3 giant seaweed.
    // The glass that doesn't fit falls (the spell's own rule): picked up at the next bank trip.
    const superglass = lunar?.spells?.["Superglass Make"];
    const sand = core.ItemIdentifiers?.[superglass?.sand];
    const glass = core.ItemIdentifiers?.[superglass?.glass];
    if (superglass && Number.isInteger(sand) && Number.isInteger(glass)) {
      const runes = (superglass.runes ?? []).map(([rune]) => [rune, core.ItemIdentifiers?.[rune]]).filter(([, id]) => Number.isInteger(id));
      for (const ash of superglass.ash ?? []) {
        const ashId = core.ItemIdentifiers?.[ash.item];
        if (!Number.isInteger(ashId)) continue;
        add({
          // One or two glass a sand, so the sand used is never the count: what the game says it made is.
          reports: true,
          key: `make:superglass:${ashId}`, skill: "Magic", skillEnum: Skill.MAGIC, level: superglass.level,
          label: `Cast Superglass Make on sand and ${lower(ashId)}`, doing: `casting Superglass Make on sand and ${lower(ashId)}`,
          inputs: [{ id: sand, per: ash.sand ?? 1 }, { id: ashId, per: 1 }], output: glass,
          tools: runes.filter(([rune]) => !ELEMENTAL_RUNES.has(rune)).map(([, id]) => id),
          optionalTools: runes.filter(([rune]) => ELEMENTAL_RUNES.has(rune)).map(([, id]) => id),
          keepAll: true, castSelf: "Superglass Make", everyTicks: LUNAR_TICKS, busy: () => false, pickUp: glass, unavailableExtra: lunarCheck,
        });
      }
    }
    // Smithing at an anvil: each bar's products, with a hammer.
    const hammer = core.ItemIdentifiers?.HAMMER;
    for (const barId of m.SmithingData?.anvilBars?.() ?? []) {
      for (const product of m.SmithingData.productsFor(barId) ?? []) {
        if (product.members && !members()) continue;
        const what = lower(product.itemId);
        add({
          key: `make:smith:${product.itemId}`, skill: "Smithing", skillEnum: Skill.SMITHING, level: product.level,
          label: `Smith ${what}${product.amount > 1 ? ` (${product.amount})` : ""}`, doing: `smithing ${what}`,
          inputs: [{ id: barId, per: product.bars }], output: product.itemId, makes: product.amount ?? 1, tools: Number.isInteger(hammer) ? [hammer] : [],
          station: { names: NAMES.anvils, use: "option", option: "Smith" }, menu: "anvil", component: product.component,
          busy: (player) => m.Sessions?.typeOf?.(player) === "smith",
          unavailableExtra: product.quest ? (player) => questDone(player, product.quest) ? null : `Needs ${m.SmithingData.questName(product.quest)}` : null,
        });
      }
    }
    // Cannonballs (Dwarf Cannon): a bar used on a furnace with an ammo mould, poured four balls a bar.
    const mould = I().AMMO_MOULD;
    for (const ball of members() ? m.SmithingData?.cannonballs?.() ?? [] : []) {
      if (!Number.isInteger(ball.ballId) || !Number.isInteger(ball.barId) || !Number.isInteger(mould)) continue;
      add({
        key: `make:cannonball:${ball.ballId}`, skill: "Smithing", skillEnum: Skill.SMITHING, level: ball.level ?? 35,
        label: `Make ${lower(ball.ballId)}s`, doing: `making ${lower(ball.ballId)}s`, inputs: [{ id: ball.barId, per: 1 }], output: ball.ballId,
        makes: 4, tools: [mould], station: { names: NAMES.furnaces, use: "item" }, menu: "skillmulti",
        busy: (player) => Boolean(m.Sessions?.typeOf?.(player)),
        unavailableExtra: (player) => (questDone(player, "dwarf_cannon") ? null : "Needs Dwarf Cannon"),
      });
    }
    // Fletching: a tool on a material, or one material on another.
    for (const recipe of m.Fletching?.getRecipes?.() ?? []) {
      if (!recipe.materials?.length) continue;
      const toolItem = recipe.tool ? m.fletchingTools?.[recipe.tool]?.[0] ?? String(recipe.tool).toUpperCase() : null;
      const tool = toolItem ? I()[toolItem] : null;
      // A tool that names no item leaves the recipe out, not every row from the bank.
      if (recipe.tool && !Number.isInteger(tool)) { warn(`fletching: no item for the tool ${recipe.tool}`); continue; }
      const inputs = recipe.materials.map((material) => ({ id: material.ids?.[0], per: material.amount ?? 1 }));
      add({
        key: `make:fletch:${recipe.outputId}`, skill: "Fletching", skillEnum: Skill.FLETCHING, level: recipe.level,
        label: `Fletch ${lower(recipe.outputId)}`, doing: `fletching ${lower(recipe.outputId)}`,
        inputs, output: recipe.outputId, makes: recipe.amount ?? 1, tools: Number.isInteger(tool) ? [tool] : [], pair: Number.isInteger(tool) ? [tool, inputs[0].id] : [inputs[0].id, inputs[1]?.id],
        menu: "skillmulti", busy: (player) => Boolean(TaskManager?.hasActiveTask?.(player.getIndex(), "FletchingTask")),
        // A quest's or a Slayer unlock's (ogre and brutal arrows, broad bolts): Fletching's own check.
        unavailableExtra: recipe.quest || recipe.unlock
          ? (player) => (m.Fletching.unlocked?.(player, recipe) === false ? (recipe.quest ? `Needs ${questName(recipe.quest.key)}` : `Needs ${recipe.unlock}`) : null)
          : undefined,
      });
    }
    // Herblore: cleaning a herb; a herb in a vial of water; a secondary in an unfinished potion.
    if (m.Herblore) {
      const ritual = (player) => (m.Herblore.questDone?.(player, "druidic_ritual") === false ? "Needs Druidic Ritual" : null);
      const data = load("herblore data", () => pluginFile("skills", "data", "herblore.json")) ?? { herbs: [], recipes: [] };
      const obj = (gameval) => load(`herblore item ${gameval}`, () => m.Herblore.gameval("obj", gameval));
      for (const herb of data.herbs ?? []) {
        const grimy = obj(herb.grimy);
        const clean = obj(herb.clean);
        if (!Number.isInteger(grimy) || !Number.isInteger(clean)) continue;
        add({
          key: `make:clean:${grimy}`, skill: "Herblore", skillEnum: Skill.HERBLORE, level: herb.level,
          label: `Clean ${lower(grimy)}`, doing: `cleaning ${lower(clean)}`, inputs: [{ id: grimy, per: 1 }], output: clean, tools: [],
          itemOption: "Clean", perTick: 4, busy: () => false, unavailableExtra: ritual,
        });
      }
      // A quest's (divine potions, super antifires) or a Barbarian Training's (barbarian mixes) by Herblore's own checks;
      // a "manual" mix (Sanfew salve's steps) one at a time.
      const gate = (recipe) => (player) => ritual(player)
        ?? (recipe.quest && m.Herblore.questDone?.(player, recipe.quest) === false ? `Needs ${questName(recipe.quest)}` : null)
        ?? (recipe.unlock && m.Herblore.unlocked?.(player, recipe.unlock) === false ? "Needs Barbarian Training" : null)
        ?? (recipe.questStage != null && (m.Herblore.questStage?.(player, recipe.questKey) ?? 0) < recipe.questStage ? `Needs ${questName(recipe.questKey)}` : null);
      // A mix of more than two (a super combat potion's four) by two of them, as Herblore finds its recipe.
      for (const recipe of data.recipes ?? []) {
        if ((recipe.ingredients ?? []).length < 2) continue;
        const product = obj(recipe.product);
        const inputs = recipe.ingredients.map(([gameval, amount]) => ({ id: obj(gameval), per: amount }));
        if (!Number.isInteger(product) || !inputs.every((input) => Number.isInteger(input.id))) continue;
        add({
          key: `make:mix:${product}`, skill: "Herblore", skillEnum: Skill.HERBLORE, level: recipe.level,
          label: `Make ${lower(product).replace(/\(\d\)$/, "").trim()}`, doing: `making ${lower(product).replace(/\(\d\)$/, "").trim()}`,
          inputs, output: product, tools: [], pair: [inputs[0].id, inputs[1].id], menu: recipe.manual ? null : "skillmulti", busy: () => false,
          pairEach: recipe.manual === true, everyTicks: recipe.manual ? (recipe.ticks ?? 2) : undefined,
          unavailableExtra: gate(recipe),
        });
      }
      // Raising saplings (Farming's own crop table): a tree seed planted in a filled plant pot (a gardening trowel), and the
    // seedling watered (any watering can with water in it), one after another; watered, it grows into a sapling by
    // itself, in the bank too.
    const F = m.FarmingData;
    if (F?.CROPS?.size && typeof F.itemId === "function") {
      const farmId = (itemName) => { try { const id = F.itemId(itemName); return Number.isInteger(id) && id >= 0 ? id : -1; } catch { return -1; } };
      const pot = farmId("Filled plant pot");
      const trowel = farmId("Gardening trowel");
      // The fullest can first (Gricoller's holds a thousand).
      const cans = ["Gricoller's can", ...[8, 7, 6, 5, 4, 3, 2, 1].map((n) => `Watering can(${n})`)].map(farmId).filter((id) => id >= 0);
      for (const crop of F.CROPS.values()) {
        if (!crop.sapling || !Number.isInteger(crop.seed) || !Number.isInteger(crop.seedling) || crop.seedling < 0) continue;
        if (pot >= 0 && trowel >= 0) {
          add({
            key: `make:pot:${crop.seed}`, skill: "Farming", skillEnum: Skill.FARMING, level: crop.level ?? 1,
            label: `Plant ${lower(crop.seed)}s in plant pots`, doing: `planting ${lower(crop.seed)}s in plant pots`,
            inputs: [{ id: crop.seed, per: 1 }, { id: pot, per: 1 }], output: crop.seedling, tools: [trowel],
            pair: [crop.seed, pot], pairEach: true, everyTicks: 1, busy: () => false,
          });
        }
        if (cans.length && Number.isInteger(crop.wateredSeedling) && crop.wateredSeedling >= 0) {
          add({
            key: `make:water:${crop.seedling}`, skill: "Farming", skillEnum: Skill.FARMING, level: crop.level ?? 1,
            label: `Water ${lower(crop.seedling)}s`, doing: `watering ${lower(crop.seedling)}s`,
            inputs: [{ id: crop.seedling, per: 1 }], output: crop.wateredSeedling, tools: [], anyTool: cans, anyToolName: "a watering can with water",
            pair: [crop.seedling, cans[0]], pairEach: true, everyTicks: 1, busy: () => false,
          });
        }
      }
    }
    // Grinding: a pestle and mortar on a secondary, ground one after another until none are left; crystal shards ask
      // how many (Herblore's own prompt), and are crushed all at once, all of them.
      const pestle = obj("pestle_and_mortar");
      for (const grind of data.grinding ?? []) {
        if (grind.prompt) continue;
        const from = obj(grind.item);
        const product = obj(grind.product);
        if (!Number.isInteger(from) || !Number.isInteger(product) || !Number.isInteger(pestle)) continue;
        add({
          key: `make:grind:${from}`, skill: "Herblore", skillEnum: Skill.HERBLORE, level: 1,
          label: `Grind ${lower(from)}`, doing: `grinding ${lower(from)}`, inputs: [{ id: from, per: 1 }], output: product,
          tools: [pestle], pair: [pestle, from], busy: () => false, menu: grind.quantityPrompt ? "amount" : undefined,
          makes: grind.quantityPrompt ? (grind.amount?.[0] ?? 1) : undefined,
        });
      }
    }
    // Crafting: cutting gems with a chisel, spinning at a wheel.
    if (m.Crafting?.DATA) {
      const item = (key) => load(`crafting item ${key}`, () => m.Crafting.itemId(key));
      const chisel = core.ItemIdentifiers?.CHISEL;
      for (const gem of m.Crafting.DATA.gems?.recipes ?? []) {
        if (gem.members && !members()) continue;
        const uncut = item(gem.uncut);
        const cut = item(gem.cut);
        if (!Number.isInteger(uncut) || !Number.isInteger(cut) || !Number.isInteger(chisel)) continue;
        add({
          key: `make:gem:${uncut}`, skill: "Crafting", skillEnum: Skill.CRAFTING, level: gem.level,
          label: `Cut ${lower(uncut).replace(/^uncut /, "")}s`, doing: `cutting ${lower(uncut).replace(/^uncut /, "")}s`,
          inputs: [{ id: uncut, per: 1 }], output: cut, tools: [chisel], pair: [chisel, uncut], menu: "skillmulti",
          busy: (player) => Boolean(player.getAttribute?.(m.Crafting.CRAFTING_TASK_ATTRIBUTE ?? "crafting:task")),
        });
      }
      const D = m.Crafting.DATA;
      const craftingBusy = (player) => Boolean(player.getAttribute?.(m.Crafting.CRAFTING_TASK_ATTRIBUTE ?? "crafting:task"));
      const ids = (...keys) => keys.map((key) => (key ? item(key) : null));
      const [needle, thread, pipe, wool, molten, softClay, amethyst, battlestaff, goldBar, silverBar] =
        ids("NEEDLE", "THREAD", "GLASSBLOWING_PIPE", "BALL_OF_WOOL", "MOLTEN_GLASS", "SOFT_CLAY", "AMETHYST", "BATTLESTAFF", "GOLD_BAR", "SILVER_BAR");
      const crafted = (out, level, more) => {
        if (!Number.isInteger(out)) return;
        add({ key: `make:craft:${out}`, skill: "Crafting", skillEnum: Skill.CRAFTING, level, label: `Craft ${lower(out)}`, doing: `crafting ${lower(out)}`,
          output: out, tools: [], menu: "skillmulti", busy: craftingBusy, ...more });
      };
      // Leather: a needle on the leather, its thread used up as it goes.
      for (const [hide, products] of Object.entries(D.leather ?? {})) {
        if (hide.startsWith("$") || !Array.isArray(products)) continue;
        const [leather] = ids(hide);
        for (const product of products) {
          if (product.members && !members()) continue;
          crafted(item(product.item), product.level, { inputs: [{ id: leather, per: product.leather ?? 1 }], tools: [needle, thread].filter(Number.isInteger), pair: [needle, leather] });
        }
      }
      // A glassblowing pipe on molten glass; a chisel on amethyst or a shell; an orb on a battlestaff.
      for (const recipe of D.glassblowing?.recipes ?? []) {
        if (recipe.members && !members()) continue;
        crafted(item(recipe.item), recipe.level, { inputs: [{ id: molten, per: 1 }], tools: [pipe].filter(Number.isInteger), pair: [pipe, molten] });
      }
      for (const recipe of D.amethyst?.recipes ?? []) {
        if (recipe.members && !members()) continue;
        crafted(item(recipe.item), recipe.level, { inputs: [{ id: amethyst, per: 1 }], makes: recipe.amount ?? 1, tools: [chisel].filter(Number.isInteger), pair: [chisel, amethyst] });
      }
      for (const recipe of D.snelms?.recipes ?? []) {
        const [shell] = ids(recipe.shell);
        crafted(item(recipe.item), recipe.level ?? D.snelms.level ?? 1, { inputs: [{ id: shell, per: 1 }], tools: [chisel].filter(Number.isInteger), pair: [chisel, shell] });
      }
      for (const recipe of D.battlestaves?.recipes ?? []) {
        const [orb] = ids(recipe.orb);
        crafted(item(recipe.item), recipe.level, { inputs: [{ id: orb, per: 1 }, { id: battlestaff, per: 1 }], pair: [orb, battlestaff] });
      }
      // One finished piece on another (studs on a leather body), and a ball of wool on unstrung jewellery.
      for (const recipe of D.combine?.recipes ?? []) {
        if (recipe.members && !members()) continue;
        const [first, second] = ids(...(recipe.pair ?? []));
        crafted(item(recipe.item), recipe.level, { inputs: [{ id: first, per: 1 }, { id: second, per: 1 }], pair: [first, second] });
      }
      for (const [unstrung, strung] of D.strungAmulets?.pairs ?? []) {
        const [from] = ids(unstrung);
        crafted(item(strung), 1, { inputs: [{ id: from, per: 1 }, { id: wool, per: 1 }], pair: [wool, from] });
      }
      // At a loom; at a potter's wheel, then the oven.
      for (const recipe of D.weaving?.recipes ?? []) {
        if (recipe.members && !members()) continue;
        const [material] = ids(...(recipe.materials ?? []));
        crafted(item(recipe.item), recipe.level, { inputs: [{ id: material, per: recipe.amount ?? 1 }], station: { names: NAMES.looms, use: "option", option: "Weave" } });
      }
      for (const recipe of D.pottery?.recipes ?? []) {
        const [unfired, fired] = ids(recipe.unfired, recipe.fired);
        crafted(unfired, recipe.level, { inputs: [{ id: softClay, per: 1 }], station: { names: NAMES.potters, use: "item" } });
        crafted(fired, recipe.level, { inputs: [{ id: unfired, per: 1 }], station: { names: NAMES.ovens, use: "item" } });
      }
      // Jewellery: the bar used on a furnace, with the piece's mould (and gem), picked in the furnace's window.
      for (const type of D.gold?.types ?? []) {
        const [mould] = ids(type.mould);
        (type.products ?? []).forEach(([product, level], index) => {
          const gem = D.gold.gems?.[index] ? item(D.gold.gems[index]) : null;
          const component = type.components?.[index];
          if (!Number.isInteger(component) || (D.gold.gems?.[index] && !Number.isInteger(gem))) return;
          crafted(item(product), level, {
            inputs: [{ id: goldBar, per: 1 }, ...(gem ? [{ id: gem, per: 1 }] : [])], tools: [mould].filter(Number.isInteger),
            station: { names: NAMES.furnaces, use: "item" }, menu: "interface", menuGroup: GOLD_JEWELLERY.group, menuAll: GOLD_JEWELLERY.all, component,
          });
        });
      }
      for (const product of D.silver?.products ?? []) {
        if (product.members && !members()) continue;
        const [mould] = ids(product.mould);
        const extra = ids(...(product.extra ?? []));
        if (extra.some((id) => !Number.isInteger(id))) continue;
        crafted(item(product.item), product.level, {
          inputs: [{ id: silverBar, per: 1 }, ...extra.map((id) => ({ id, per: 1 }))], tools: [mould].filter(Number.isInteger),
          station: { names: NAMES.furnaces, use: "item" }, menu: "interface", menuGroup: SILVER_JEWELLERY.group, menuAll: SILVER_JEWELLERY.all, component: product.component,
        });
      }
      for (const spin of m.Crafting.DATA.spinning?.recipes ?? []) {
        const product = item(spin.item);
        const material = item(spin.materials?.[0]);
        if (!Number.isInteger(product) || !Number.isInteger(material)) continue;
        add({
          key: `make:spin:${product}`, skill: "Crafting", skillEnum: Skill.CRAFTING, level: spin.level,
          label: `Spin ${lower(product)}`, doing: `spinning ${lower(product)}`, inputs: [{ id: material, per: 1 }], output: product, tools: [],
          station: { names: NAMES.wheels, use: "option", option: "Spin" }, menu: "skillmulti",
          busy: (player) => Boolean(player.getAttribute?.(m.Crafting.CRAFTING_TASK_ATTRIBUTE ?? "crafting:task")),
        });
      }
    }
    // Firemaking: logs, lit one by one with a tinderbox; on members' worlds with a bow too (Barbarian Firemaking, the
    // log's level and 20 more, as Firemaking has it; the bows it lets light logs), and added to a fire or a Forester's
    // campfire near the bank (the log used on it: a fire becomes a campfire, tended while the logs last; one kind
    // carried, so no choice asked).
    const tinderbox = core.ItemIdentifiers?.TINDERBOX;
    const bows = members() ? ["SHORTBOW", "LONGBOW", "OAK_SHORTBOW", "OAK_LONGBOW", "WILLOW_SHORTBOW", "WILLOW_LONGBOW", "MAPLE_SHORTBOW",
      "MAPLE_LONGBOW", "YEW_SHORTBOW", "YEW_LONGBOW", "MAGIC_SHORTBOW", "MAGIC_LONGBOW", "MAGIC_SHORTBOW_I_"]
      .map((key) => core.ItemIdentifiers?.[key]).filter((id) => Number.isInteger(id) && m.Firemaking?.isFiremakingBow?.(id)) : [];
    const firemakingBusy = (player) => Boolean(m.Firemaking?.isFiremakingActive?.(player));
    for (const log of m.Firemaking?.LIGHTABLE_LOGS ?? []) {
      if (!Number.isInteger(tinderbox) || !Number.isInteger(log.itemId)) continue;
      add({
        key: `make:burn:${log.itemId}`, skill: "Firemaking", skillEnum: Skill.FIREMAKING, level: log.requiredLevel,
        label: `Burn ${lower(log.itemId)}`, doing: `burning ${lower(log.itemId)}`, inputs: [{ id: log.itemId, per: 1 }], output: null,
        tools: [tinderbox], firemaking: true, busy: firemakingBusy,
      });
      if (bows.length) {
        add({
          key: `make:bowburn:${log.itemId}`, skill: "Firemaking", skillEnum: Skill.FIREMAKING, level: Math.min(99, log.requiredLevel + 20),
          label: `Burn ${lower(log.itemId)} with a bow`, doing: `burning ${lower(log.itemId)} with a bow`, inputs: [{ id: log.itemId, per: 1 }], output: null,
          tools: [], anyTool: bows, anyToolName: "a bow", firemaking: true, busy: firemakingBusy,
        });
        add({
          key: `make:tend:${log.itemId}`, skill: "Firemaking", skillEnum: Skill.FIREMAKING, level: log.requiredLevel,
          label: `Tend a campfire with ${lower(log.itemId)}`, doing: `tending the campfire with ${lower(log.itemId)}`, inputs: [{ id: log.itemId, per: 1 }],
          output: null, tools: [], station: { names: ["Forester's Campfire", "Fire"], use: "item" }, busy: firemakingBusy,
        });
      }
    }
    // Prayer: bones buried one by one.
    for (const bone of m.bones ?? []) {
      if (bone.groundOnly) continue;
      const id = CacheDefinitions?.getObjId?.(bone.obj);
      if (!Number.isInteger(id)) continue;
      add({
        key: `make:bury:${id}`, skill: "Prayer", skillEnum: Skill.PRAYER, level: bone.level ?? 1,
        label: `Bury ${lower(id)}`, doing: `burying ${lower(id)}`, inputs: [{ id, per: 1 }], output: null, tools: [],
        itemOption: "Bury", everyTicks: 2, busy: () => false,
      });
    }
    // Prayer: demonic ashes scattered one by one (Prayer's own table, ashes.json).
    for (const ash of m.ashes ?? []) {
      const id = CacheDefinitions?.getObjId?.(ash.obj);
      if (!Number.isInteger(id) || (CacheDefinitions.getItem(id)?.isMembers === true && !members())) continue;
      add({
        key: `make:scatter:${id}`, skill: "Prayer", skillEnum: Skill.PRAYER, level: ash.level ?? 1,
        label: `Scatter ${lower(id)}`, doing: `scattering ${lower(id)}`, inputs: [{ id, per: 1 }], output: null, tools: [],
        itemOption: "Scatter", everyTicks: 2, busy: () => false,
      });
    }
    // More Lunar spells. Plank Make on a log (coins a plank, as the spell asks), going on by itself on logs of the kind;
    // String Jewellery, Bake Pie and Humidify cast on the inventory, the first two going on by themselves.
    const lunarRunes = (spell) => {
      const ids = spell.runes.map((rune) => [rune, I()[rune]]).filter(([, id]) => Number.isInteger(id));
      return { tools: ids.filter(([rune]) => !ELEMENTAL_RUNES.has(rune)).map(([, id]) => id), optionalTools: ids.filter(([rune]) => ELEMENTAL_RUNES.has(rune)).map(([, id]) => id) };
    };
    // Dream Mentor gives Plank Make and Humidify (Lunar's own list of its spells, from the Wiki).
    const lunarFor = (spell) => (player) => (player.getSpellbook?.() !== core.MagicSpellbook?.LUNAR ? "Needs the Lunar spellbook"
      : level(player, Skill.DEFENCE) < 40 ? "Needs Defence 40" : spell.dreamMentor && !questDone(player, "dream_mentor") && !spellUnlocked(player, spell.name) ? "Needs Dream Mentor" : null);
    if (members()) {
      for (const [logKey, plankKey, price] of PLANK_MAKE) {
        const [log, plank, coins] = [I()[logKey], I()[plankKey], I().COINS];
        if (![log, plank, coins].every(Number.isInteger)) continue;
        add({
          key: `make:plankmake:${log}`, skill: "Magic", skillEnum: Skill.MAGIC, level: LUNAR.plank.level,
          label: `Cast Plank Make on ${lower(log)}`, doing: `casting Plank Make on ${lower(log)}`,
          inputs: [{ id: log, per: 1 }, { id: coins, per: price, exact: true }], output: plank, ...lunarRunes(LUNAR.plank),
          keepAll: true, spell: LUNAR.plank.name, everyTicks: LUNAR.plank.everyTicks, repeats: true, busy: () => false, unavailableExtra: lunarFor(LUNAR.plank),
        });
      }
      for (const [unstrungKey, strungKey] of UNSTRUNG) {
        const [unstrung, strung] = [I()[unstrungKey], I()[strungKey]];
        if (!Number.isInteger(unstrung) || !Number.isInteger(strung)) continue;
        add({
          key: `make:stringspell:${unstrung}`, skill: "Magic", skillEnum: Skill.MAGIC, level: LUNAR.string.level,
          label: `Cast String Jewellery on ${lower(unstrung).replace(/ \(u\)$/, "s (u)").replace(/([^)])$/, "$1s")}`, doing: `stringing ${lower(strung)}s`, inputs: [{ id: unstrung, per: 1 }], output: strung,
          ...lunarRunes(LUNAR.string), keepAll: true, castSelf: LUNAR.string.name, everyTicks: LUNAR.string.everyTicks, repeats: true,
          busy: () => false, unavailableExtra: lunarFor(LUNAR.string),
        });
      }
      for (const [raw, food] of m.Cooking?.COOKABLE_BY_RAW ?? new Map()) {
        if (!/^uncooked .* pie$/i.test(name(raw))) continue;
        add({
          key: `make:bakepie:${raw}`, skill: "Magic", skillEnum: Skill.MAGIC, level: LUNAR.pie.level,
          label: `Cast Bake Pie on ${lower(raw).replace(/^uncooked /, "")}s`, doing: `baking ${lower(raw).replace(/^uncooked /, "")}s`,
          inputs: [{ id: raw, per: 1 }], output: food.cooked, ...lunarRunes(LUNAR.pie), keepAll: true, castSelf: LUNAR.pie.name,
          everyTicks: LUNAR.pie.everyTicks, repeats: true, busy: () => false,
          unavailableExtra: (player) => lunarFor(LUNAR.pie)(player) ?? (level(player, Skill.COOKING) < food.level ? `Needs Cooking ${food.level}` : null),
        });
      }
      for (const [emptyKey, fullKey] of HUMIDIFY) {
        const [empty, full] = [I()[emptyKey], I()[fullKey]];
        if (!Number.isInteger(empty) || !Number.isInteger(full)) continue;
        add({
          key: `make:humidify:${empty}`, skill: "Magic", skillEnum: Skill.MAGIC, level: LUNAR.humidify.level,
          label: `Cast Humidify on ${lower(empty)}s`, doing: `filling ${lower(empty)}s with Humidify`, inputs: [{ id: empty, per: 1 }], output: full,
          ...lunarRunes(LUNAR.humidify), keepAll: true, castSelf: LUNAR.humidify.name, everyTicks: LUNAR.humidify.everyTicks,
          busy: () => false, unavailableExtra: lunarFor(LUNAR.humidify),
        });
      }
    }
    catalogue = new Map(list.map((recipe) => [recipe.key, recipe]));
    return catalogue;
  }

  // ---- Runecraft: per ruins near the player, as the player's talisman, tiara and essence allow ----
  let ruinsData = null;
  const allRuins = () => ruinsData ?? (ruinsData = load("runecrafting ruins", () => pluginFile("skills", "data", "runecrafting-ruins.json")) ?? []);
  const footprint = (object, definition) => {
    const sizeX = definition?.getSizeX?.() ?? 1;
    const sizeY = definition?.getSizeY?.() ?? 1;
    return ((object.getFace?.() ?? 0) & 1) === 1 ? { sizeX: sizeY, sizeY: sizeX } : { sizeX, sizeY };
  };
  /** The ruins of the altars within RUINS_TILES of `around`, on its floor: { ruins, at: { id, x, y, z } }. */
  function ruinsNear(around, player = null) {
    const ids = new Map(allRuins().filter((ruins) => ALTAR_LEVELS[ruins.name]).map((ruins) => [ruins.ruinsId, ruins]));
    const found = new Map();
    RegionManager.getClipping(around.x, around.y, around.z, null);
    for (let x = around.x - RUINS_TILES; x <= around.x + RUINS_TILES; x++) {
      for (let y = around.y - RUINS_TILES; y <= around.y + RUINS_TILES; y++) {
        for (const object of MapObjects.mapObjects.get(MapObjects.getHash(x, y, around.z)) ?? []) {
          const ruins = ids.get(object.getId());
          if (!ruins || found.has(ruins.name) || wild.out({ x, y, z: around.z }, player)) continue;
          const at = object.getLocation();
          if (at.getX() === x && at.getY() === y) {
            const id = object.getId();
            found.set(ruins.name, { ruins, at: { id, x, y, z: around.z, ...footprint(object, ObjectDefinition.forId(id)) } });
          }
        }
      }
    }
    return [...found.values()];
  }
  const worn = (player, slot) => player.getEquipment?.()?.getItems?.()?.[slot]?.getId?.() ?? -1;
  // A Runecraft cape (or max cape) takes the player into any altar (Runecrafting.plugin.js's own rule).
  const wearsCape = (player) => /runecraft(ing)? cape|max cape/i.test(name(worn(player, CAPE_SLOT)));
  /** The essence pouches the player has (carried or banked), by item id. */
  const pouchIds = () => POUCHES.map((gameval) => CacheDefinitions?.getObjId?.(gameval)).filter(Number.isInteger);
  const pouchesOf = (player, owned = owner(player)) => pouchIds().filter((id) => owned(id) > 0);
  function essenceInput(owned, acceptsRuneEssence) {
    const { PURE_ESSENCE, DAEYALT_ESSENCE, RUNE_ESSENCE } = I();
    const ids = [PURE_ESSENCE, DAEYALT_ESSENCE, ...(acceptsRuneEssence ? [RUNE_ESSENCE] : [])];
    const [id, ...alternatives] = ids.filter(Number.isInteger).sort((a, b) => owned(b) - owned(a));
    return { id, alternatives, per: 1 };
  }
  function runecraftRecipe(player, near, owned = owner(player)) {
    const { ruins, at } = near;
    const I = core.ItemIdentifiers ?? {};
    const runeId = I[`${ruins.name.toUpperCase()}_RUNE`];
    if (!Number.isInteger(runeId)) return null;
    const enters = worn(player, HEAD_SLOT) === ruins.tiaraId || wearsCape(player);
    // The pouches the player has go along (a slot each), filled at the bank, emptied at the altar.
    const pouches = pouchesOf(player, owned);
    return {
      key: `make:rc:${ruins.name}`, skill: "Runecraft", skillEnum: Skill.RUNECRAFTING ?? Skill.RUNECRAFT, level: ALTAR_LEVELS[ruins.name],
      label: `Craft ${ruins.name.toLowerCase()} runes`, doing: `crafting ${ruins.name.toLowerCase()} runes`,
      inputs: [essenceInput(owned, ANY_ESSENCE_ALTARS.has(ruins.name))], output: runeId,
      tools: enters ? [] : [ruins.talismanId].filter(Number.isInteger), optionalTools: pouches,
      runecraft: { name: ruins.name, at, enters, talisman: ruins.talismanId, tiara: ruins.tiaraId, pouches },
      busy: () => false,
    };
  }
  /**
   * The Ourania (ZMI) altar, in its own cave west of Ardougne: essence bound into whatever runes the altar
   * feels like, no talisman and no tiara, at 1.7 times the XP (Runecrafting.plugin.js's OURANIA_*). The altar
   * stands in the open, so there are no ruins to enter and no portal to leave by -- the run walks to it, crafts,
   * and goes back to the bank.
   */
  const OURANIA_ALTAR_ID = 29631;
  function ouraniaNear(around) {
    RegionManager.getClipping(around.x, around.y, around.z, null);
    for (let x = around.x - RUINS_TILES; x <= around.x + RUINS_TILES; x++) {
      for (let y = around.y - RUINS_TILES; y <= around.y + RUINS_TILES; y++) {
        for (const object of MapObjects.mapObjects.get(MapObjects.getHash(x, y, around.z)) ?? []) {
          if (object.getId() !== OURANIA_ALTAR_ID) continue;
          const at = object.getLocation();
          if (at.getX() === x && at.getY() === y) {
            return { id: OURANIA_ALTAR_ID, x, y, z: around.z, ...footprint(object, ObjectDefinition.forId(OURANIA_ALTAR_ID)) };
          }
        }
      }
    }
    return null;
  }
  function ouraniaRecipe(player, at, owned = owner(player)) {
    if (!at) return null;
    return {
      key: "make:rcourania", skill: "Runecraft", skillEnum: Skill.RUNECRAFTING ?? Skill.RUNECRAFT, level: 1,
      label: "Ourania Altar: Craft runes", doing: "binding runes at the Ourania altar",
      // What it gives is never the same twice, so the run counts the essence it has bound rather than the runes.
      inputs: [essenceInput(owned, false)], output: null, tools: [],
      runecraft: { name: "Ourania", at, enters: true, direct: true, talisman: null, tiara: null, pouches: pouchesOf(player, owned) },
      busy: () => false,
    };
  }

  /**
   * Tiaras bound at an altar: a talisman used on the altar with a plain tiara carried makes that altar's tiara
   * (Runecrafting.plugin.js's handleBindTiara, the Wiki's Tiara). The fastest Runecraft there is up to level 50,
   * and the way a player stops needing talismans at all.
   */
  function tiaraRecipe(player, near) {
    const { ruins, at } = near;
    const plain = I().TIARA;
    if (![plain, ruins.tiaraId, ruins.talismanId].every(Number.isInteger)) return null;
    return {
      key: `make:rctiara:${ruins.name}`, skill: "Runecraft", skillEnum: Skill.RUNECRAFTING ?? Skill.RUNECRAFT,
      level: ALTAR_LEVELS[ruins.name],
      label: `Make ${ruins.name.toLowerCase()} tiaras`, doing: `binding ${ruins.name.toLowerCase()} tiaras`,
      inputs: [{ id: plain, per: 1 }, { id: ruins.talismanId, per: 1 }], output: ruins.tiaraId, tools: [],
      // The talisman is what takes the player in and what is bound, so a trip binds one tiara a talisman.
      runecraft: { name: ruins.name, at, enters: false, talisman: ruins.talismanId, tiara: ruins.tiaraId, pouches: [], bind: ruins.talismanId },
      busy: () => false,
    };
  }
  /** Combination runes at an elemental altar: the other element's rune on it, with pure essence and its talisman. */
  function combinationRecipes(player, near) {
    const { ruins, at } = near;
    const enters = worn(player, HEAD_SLOT) === ruins.tiaraId || wearsCape(player);
    return (members() ? COMBINATIONS[ruins.name] ?? [] : []).map(([used, made, level]) => {
      const usedRune = I()[`${used}_RUNE`];
      const usedTalisman = I()[`${used}_TALISMAN`];
      const madeRune = I()[`${made}_RUNE`];
      if (![usedRune, usedTalisman, madeRune, I().PURE_ESSENCE].every(Number.isInteger)) return null;
      return {
        key: `make:rccombo:${ruins.name}:${used}`, skill: "Runecraft", skillEnum: Skill.RUNECRAFTING ?? Skill.RUNECRAFT, level,
        label: `Craft ${made.toLowerCase()} runes`, doing: `crafting ${made.toLowerCase()} runes at the ${ruins.name.toLowerCase()} altar`,
        inputs: [{ id: I().PURE_ESSENCE, per: 1 }, { id: usedRune, per: 1, exact: true }], output: madeRune,
        tools: [usedTalisman, ...(enters ? [] : [ruins.talismanId])].filter(Number.isInteger),
        runecraft: { name: ruins.name, at, enters, talisman: ruins.talismanId, tiara: ruins.tiaraId, combine: usedRune, spends: usedTalisman },
        busy: () => false,
      };
    }).filter(Boolean);
  }
  // ---- The Ectofuntus (Prayer, members; tsps's own, in Port Phasmatys) ----
  // A trip from the bank, a bone, a pot and a bucket a worship: the bones ground into bonemeal at the grinder upstairs
  // (bones on its loader: the round goes on by itself), the buckets filled at the pool of slime at the bottom of the
  // basement (a bucket on it fills them all), and both put into the Ectofuntus, a Worship each (four times the bones'
  // burying XP). Its places, as tsps has them: the loader, the pool where the basement's last stairs come down, the
  // fountain; the travel planner knows the stairs, the trapdoor, the basement and the town's barrier.
  const ECTO = {
    loader: { x: 3660, y: 3525, z: 1 }, grinder: { x: 3660, y: 3524, z: 1 },
    // The pool: where the basement's last stairs land, on its edge (the slime tile west of it takes a bucket). The
    // Ectofuntus stands 4 by 4 from its corner (the fountain tile); it's worshipped from its west side, by the trapdoor.
    pool: { x: 3683, y: 9887, z: 0 }, fountain: { x: 3658, y: 3518, z: 0 }, worship: { x: 3657, y: 3519, z: 0 },
    // The basement's trapdoor, shut (16113: Open; open it's 16114, Climb-down).
    trapdoor: { x: 3653, y: 3519, z: 0 }, trapdoorShut: 16113,
  };
  // Offered within this many tiles of the Ectofuntus (Port Phasmatys' bank is about 55 off).
  const ECTO_TILES = 80;
  /** Whether the Ectofuntus is near (its object where tsps has it, on the map). */
  const ectofuntusNear = (around) => {
    if (!modules().Ectofuntus || around.z !== 0 || chebyshev(around, ECTO.fountain) > ECTO_TILES) return false;
    RegionManager.getClipping(ECTO.fountain.x, ECTO.fountain.y, 0, null);
    return (MapObjects.mapObjects.get(MapObjects.getHash(ECTO.fountain.x, ECTO.fountain.y, 0)) ?? [])
      .some((object) => object.getId() === core.ObjectIdentifiers?.ECTOFUNTUS);
  };
  /** The Ectofuntus recipe for a bone: its bonemeal and the worship's level (Ectofuntus' own tables), or null. */
  function ectoRecipe(boneId) {
    const Ecto = modules().Ectofuntus;
    const meal = Ecto?.bonemealFor?.(boneId);
    const row = meal ? Ecto.worshipFor?.(meal) : null;
    const I = core.ItemIdentifiers ?? {};
    if (!row || !Number.isInteger(I.POT) || !Number.isInteger(I.BUCKET)) return null;
    return {
      key: `make:ecto:${boneId}`, skill: "Prayer", skillEnum: Skill.PRAYER, level: row.level ?? 1,
      label: `Ectofuntus: ${lower(boneId)}`, doing: `worshipping the Ectofuntus with ${lower(boneId)}`,
      inputs: [{ id: boneId, per: 1 }, { id: I.POT, per: 1 }, { id: I.BUCKET, per: 1 }], output: null, tools: [],
      ectofuntus: { ...ECTO, bone: boneId, bonemeal: meal }, busy: () => false,
    };
  }

  // Ralos' Rise (members): a trip from the bank, bones and jugs of wine (a chisel carried): both blessed on the summit's
  // exposed altar (Bless: everything at once), the bones broken into blessed bone shards (Break-down, one every 4 ticks),
  // and the shards sacrificed at the Teomat's libation bowl, filled with the blessed wine (400 shards a jug; a jug carried
  // refills it when it runs dry). A set is the bones a jug's worth of shards takes (25 at most), and its jug.
  const RALOS = { altar: { x: 1433, y: 3142, z: 0 }, bowl: { x: 1457, y: 3187, z: 0 }, chargePerJug: 400 };
  // Offered within this many tiles of the libation bowl: its nearest banks are 150 off (the Hunter Guild's chest, the
  // one north of Ralos' Rise).
  const RALOS_TILES = 200;
  const RALOS_SET_BONES = 25;
  const ralosNear = (around) => Boolean(modules().RalosRise) && around.z === 0 && chebyshev(around, RALOS.bowl) <= RALOS_TILES;
  function ralosRecipe(boneId) {
    const ids = modules().RalosRise?.resolved?.();
    const blessed = ids?.blessable?.get(boneId);
    const shards = blessed && !blessed.wine ? ids.shards.get(blessed.blessed)?.shards : null;
    const wine = core.ItemIdentifiers?.JUG_OF_WINE;
    const blessedWine = ids?.blessable?.get(wine)?.blessed;
    if (!shards || !Number.isInteger(wine) || !Number.isInteger(blessedWine) || !Number.isInteger(ids.chisel)) return null;
    const perJug = Math.max(1, Math.min(RALOS_SET_BONES, Math.floor(RALOS.chargePerJug / shards)));
    return {
      key: `make:ralos:${boneId}`, skill: "Prayer", skillEnum: Skill.PRAYER, level: Math.max(30, blessed.level ?? 0),
      label: `Ralos' Rise: ${lower(boneId)}`, doing: `offering ${lower(boneId)} at the libation bowl`,
      inputs: [{ id: boneId, per: perJug }, { id: wine, per: 1 }], output: null, tools: [ids.chisel],
      ralos: { ...RALOS, bone: boneId, blessed: blessed.blessed, shards, shard: ids.shard, wine, blessedWine,
        // The bowl's charge, as Ralos' Rise keeps it a player.
        charge: modules().RalosBowl?.CHARGE_ATTRIBUTE ?? "libation-bowl:charge" }, busy: () => false,
    };
  }

  // Barbarian Firemaking's pyre ships (members; the lake by Otto's Grotto): a trip from the bank, a log and chewed bones a
  // ship (an axe and a tinderbox carried): the log used on a free pyre site (carved into a boat: Crafting XP), the bones
  // put on it, and lit (Firemaking XP); it floats off and the site is free again. Never mangled bones (a barbarian spirit
  // comes of them, to fight).
  const PYRES = { at: { x: 2510, y: 3510, z: 0 } };
  // Offered this close to the pyre sites: Barbarian Assault's bank chest is 65 off.
  const PYRE_TILES = 80;
  const pyresNear = (around) => Boolean(modules().Pyres?.PYRE_LOGS) && around.z === 0 && chebyshev(around, PYRES.at) <= PYRE_TILES;
  const AXE_KEYS = ["BRONZE_AXE", "IRON_AXE", "STEEL_AXE", "BLACK_AXE", "MITHRIL_AXE", "ADAMANT_AXE", "RUNE_AXE", "GILDED_AXE", "DRAGON_AXE",
    "_3RD_AGE_AXE", "INFERNAL_AXE", "CRYSTAL_AXE", "BRONZE_FELLING_AXE", "IRON_FELLING_AXE", "STEEL_FELLING_AXE", "BLACK_FELLING_AXE",
    "MITHRIL_FELLING_AXE", "ADAMANT_FELLING_AXE", "RUNE_FELLING_AXE", "DRAGON_FELLING_AXE", "CRYSTAL_FELLING_AXE"];
  function pyreRecipe(logId) {
    const P = modules().Pyres;
    const row = P?.PYRE_LOGS?.get?.(logId);
    if (!row || typeof P.isAxe !== "function") return null;
    const tinderbox = core.ItemIdentifiers?.TINDERBOX;
    const axes = AXE_KEYS.map((key) => core.ItemIdentifiers?.[key]).filter((id) => Number.isInteger(id) && P.isAxe(id));
    if (!Number.isInteger(tinderbox) || axes.length === 0) return null;
    return {
      key: `make:pyre:${logId}`, skill: "Firemaking", skillEnum: Skill.FIREMAKING, level: row.firemaking,
      label: `Pyre Ships: ${lower(logId)}`, doing: `lighting pyre ships of ${lower(logId)}`,
      inputs: [{ id: logId, per: 1 }, { id: P.CHEWED_BONES, per: 1 }], output: null, tools: [tinderbox], anyTool: axes, anyToolName: "an axe",
      pyre: { site: P.PYRE_SITE, boat: P.PYRE_BOAT, loaded: P.PYRE_BOAT_BONES, ships: [P.PYRE_BOAT, P.PYRE_BOAT_BONES, P.PYRE_LIT, P.PYRE_FLOATING].filter(Number.isInteger),
        at: PYRES.at, log: logId, bones: P.CHEWED_BONES, tinderbox },
      unavailableExtra: (player) => (player.getSkillManager().getCurrentLevel(Skill.CRAFTING) < row.craft ? `Needs Crafting ${row.craft}` : null),
      busy: () => false,
    };
  }

  /** The altar picked in the world catalogue, or the local ruins for the nearby window. */
  function runecraftOf(key, player, site) {
    if (!player) return null;
    if (key === "make:rcourania") {
      const at = site ? (site.id === OURANIA_ALTAR_ID ? site : null) : ouraniaNear(tileOf(player.getLocation()));
      return at ? ouraniaRecipe(player, at) : null;
    }
    const combo = /^make:rccombo:([^:]+):(.+)$/.exec(key);
    const tiara = /^make:rctiara:(.+)$/.exec(key)?.[1];
    const which = combo?.[1] ?? tiara ?? /^make:rc:(.+)$/.exec(key)?.[1];
    const ruins = which && allRuins().find((each) => each.name === which && ALTAR_LEVELS[which]);
    if (!ruins) return null;
    const near = site ? (site.id === ruins.ruinsId ? { ruins, at: site } : null)
      : ruinsNear(tileOf(player.getLocation()), player).find((each) => each.ruins.name === which);
    if (!near) return null;
    if (tiara) return tiaraRecipe(player, near);
    return combo ? combinationRecipes(player, near).find((recipe) => recipe.key === key) ?? null : runecraftRecipe(player, near);
  }

  // High Level Alchemy is made per item the player has, so it's listed from the bank, not the catalogue.
  const ALCH = { name: "High Level Alchemy", level: 55, everyTicks: 5 };
  const alchSpell = () => CacheDefinitions?.getSpellByName?.(ALCH.name) ?? null;
  const NATURE_RUNE = () => core.ItemIdentifiers?.NATURE_RUNE;
  const FIRE_RUNE = () => core.ItemIdentifiers?.FIRE_RUNE;
  function alchRecipe(itemId) {
    return {
      key: `make:alch:${itemId}`, skill: "Magic", skillEnum: Skill.MAGIC, level: ALCH.level,
      label: `High alch ${lower(itemId)}`, doing: `alching ${lower(itemId)}`, inputs: [{ id: itemId, per: 1 }], output: null,
      tools: [NATURE_RUNE()].filter(Number.isInteger), optionalTools: [FIRE_RUNE()].filter(Number.isInteger), keepAll: true, noted: true, spell: ALCH.name, everyTicks: ALCH.everyTicks,
      busy: () => false,
    };
  }

  function lowAlchRecipe(itemId) {
    return {
      key: `make:lowalch:${itemId}`, skill: "Magic", skillEnum: Skill.MAGIC, level: LOW_ALCH.level,
      label: `Low alch ${lower(itemId)}`, doing: `low alching ${lower(itemId)}`, inputs: [{ id: itemId, per: 1 }], output: null,
      tools: [NATURE_RUNE()].filter(Number.isInteger), optionalTools: [FIRE_RUNE()].filter(Number.isInteger), keepAll: true, noted: true, spell: LOW_ALCH.name, everyTicks: LOW_ALCH.everyTicks,
      busy: () => false,
    };
  }

  /**
   * Crossbow Bolt Enchantments: the spell cast on a stack of gem-tipped bolts, ten a cast
   * (skills/boltenchanting, data/bolt-enchanting.json). Magic 4 to 99, and the way bolts are made worth firing.
   */
  function boltRecipe(fromId) {
    const data = modules().bolts;
    const I = core.ItemIdentifiers ?? {};
    const found = (data?.gems ?? []).map((gem) => ({ gem, pair: (gem.bolts ?? []).find(([from]) => I[from] === fromId) }))
      .find((each) => each.pair);
    if (!found) return null;
    const { gem, pair } = found;
    const outputId = I[pair[1]];
    if (!Number.isInteger(outputId)) return null;
    const runes = (gem.runes ?? []).map(([rune, amount]) => ({ rune, id: I[rune], amount })).filter((each) => Number.isInteger(each.id));
    return {
      key: `make:bolts:${fromId}`, skill: "Magic", skillEnum: Skill.MAGIC, level: gem.level,
      label: `Enchant ${lower(fromId)}`, doing: `enchanting ${lower(fromId)}`,
      // Ten a cast, and the spell takes what is there when fewer are left. Ten come back enchanted, which is
      // what the run counts: a cast is not "one made" when the player is holding ten more bolts for it.
      inputs: [{ id: fromId, per: Math.max(1, Number(data.boltsPerCast) || 10) }], output: outputId,
      makes: Math.max(1, Number(data.boltsPerCast) || 10),
      tools: runes.filter((each) => !ELEMENTAL_RUNES.has(each.rune)).map((each) => each.id),
      optionalTools: runes.filter((each) => ELEMENTAL_RUNES.has(each.rune)).map((each) => each.id),
      // The cast opens the game's own "how many" menu over the bolts it could enchant, and the enchanting runs on
      // from there by itself.
      keepAll: true, spell: data.spell, menu: "skillmulti", everyTicks: SPELL_TICKS.enchant, busy: () => false,
    };
  }

  /** Enchanting an item, by the gem in its name. */
  function enchantRecipe(itemId) {
    const match = ENCHANTABLE.exec(name(itemId));
    if (!match) return null;
    const tier = ENCHANT_GEMS[match[1].toLowerCase()];
    const I = core.ItemIdentifiers ?? {};
    return {
      key: `make:enchant:${itemId}`, skill: "Magic", skillEnum: Skill.MAGIC, level: ENCHANT_LEVELS[tier],
      label: `Enchant ${lower(itemId)}`, doing: `enchanting ${lower(itemId)}s`, inputs: [{ id: itemId, per: 1 }], output: null,
      tools: [I.COSMIC_RUNE, ...ENCHANT_RUNES[tier].filter((rune) => !ELEMENTAL_RUNES.has(rune)).map((rune) => I[rune])].filter(Number.isInteger),
      optionalTools: ENCHANT_RUNES[tier].filter((rune) => ELEMENTAL_RUNES.has(rune)).map((rune) => I[rune]).filter(Number.isInteger),
      keepAll: true, spell: `Lvl-${tier} Enchant`, everyTicks: SPELL_TICKS.enchant, busy: () => false,
    };
  }

  // ---- What a player has ----
  /** The bank's items by id, read once. */
  const bankCounts = (player) => {
    const counts = new Map();
    for (const entry of Bank?.layout?.(player) ?? []) {
      const item = entry?.item;
      const id = item?.getId?.();
      if (Number.isInteger(id) && item.getAmount?.() > 0) counts.set(id, (counts.get(id) ?? 0) + item.getAmount());
    }
    return counts;
  };
  const bankCount = (player, id) => bankCounts(player).get(id) ?? 0;
  const carried = (player, id) => player.getInventory().getAmount(id) + (player.getEquipment?.()?.getAmount?.(id) ?? 0);
  const noted = (id) => ItemDefinition.forId(id)?.getNoteId?.() ?? -1;
  /** How many of an item the player has: in the bank (`counts`), carried, worn, and as notes. */
  const owner = (player, counts = bankCounts(player)) => (id) =>
    (counts.get(id) ?? 0) + carried(player, id) + (noted(id) >= 0 ? player.getInventory().getAmount(noted(id)) : 0);
  /** How many of the recipe's products the player's bank and inventory make. */
  const makeable = (player, recipe, owned = owner(player)) => Math.min(...recipe.inputs.map((input) =>
    Math.floor(inputIds(input).reduce((sum, id) => sum + owned(id), 0) / input.per)));

  /** Stations of the recipe within reach of `around`, on any floor, nearest first (`cache` keeps them for one look
   *  about). */
  function stations(player, recipe, around, radius = STATION_TILES, cache = null) {
    if (!recipe.station) return [];
    const cacheKey = `${recipe.station.names.join("|")}/${recipe.station.use}/${recipe.station.option ?? ""}/${radius}`;
    if (cache?.has(cacheKey)) return cache.get(cacheKey);
    const wanted = new Set(recipe.station.names);
    const found = [];
    const reach = (station) => chebyshev(station, around) + Math.abs(station.z - around.z) * FLOOR_TILES;
    for (let z = 0; z <= 3; z++) {
      RegionManager.getClipping(around.x, around.y, z, null);
      for (let x = around.x - radius; x <= around.x + radius; x++) {
        for (let y = around.y - radius; y <= around.y + radius; y++) {
          for (const object of MapObjects.mapObjects.get(MapObjects.getHash(x, y, z)) ?? []) {
            const at = object.getLocation();
            if (at.getX() !== x || at.getY() !== y) continue;
            const definition = ObjectDefinition.forPlayer(object.getId(), player);
            if (!wanted.has(definition?.getName?.() ?? "") || wild.out({ x, y, z }, player) || offLimits({ x, y, z })) continue;
            const options = (definition.getInteractions?.() ?? []).filter(Boolean);
            if (recipe.station.use === "option" && !options.includes(recipe.station.option)) continue;
            const station = { id: object.getId(), x, y, z, options, ...footprint(object, definition) };
            if (reach(station) <= radius + FLOOR_TILES) found.push(station);
          }
        }
      }
    }
    found.sort((a, b) => reach(a) - reach(b));
    cache?.set(cacheKey, found);
    return found;
  }

  /** Why the player can't make it here, or null. `context` ({ owned, stations }) shares one look about. */
  function unavailable(player, recipe, around, context = {}) {
    const owned = context.owned ?? owner(player);
    if (level(player, recipe.skillEnum) < recipe.level) return `Needs ${recipe.skill} ${recipe.level}`;
    const extra = recipe.unavailableExtra?.(player);
    if (extra) return extra;
    for (const tool of recipe.tools) if (owned(tool) < 1) return `Needs ${stackable(tool) ? `${lower(tool)}s` : `a ${lower(tool)}`}`;
    if (recipe.anyTool && !recipe.anyTool.some((tool) => owned(tool) > 0)) return `Needs ${recipe.anyToolName ?? lower(recipe.anyTool[0])}`;
    if (recipe.spell && !CacheDefinitions?.getSpellByName?.(recipe.spell)) return `No ${recipe.spell} here`;
    if (recipe.castSelf && !CacheDefinitions?.getSpellByName?.(recipe.castSelf)) return `No ${recipe.castSelf} here`;
    if (recipe.runecraft) {
      const { enters, talisman } = recipe.runecraft;
      if (!enters && owned(talisman) < 1) return `Needs ${a(lower(talisman))} or tiara`;
    }
    if (recipe.station && !context.world && !matchesStation(recipe.station, context.site?.id, player)
      && stations(player, recipe, around, STATION_TILES, context.stations).length === 0) {
      return `No ${recipe.station.names[0].toLowerCase()} near`;
    }
    return null;
  }

  const stationKey = ({ names, use, option }) => `station:${names.join("|")}:${use}:${option ?? ""}`;
  const altarKey = (name) => `altar:${name}`;
  const acceptsStation = (station, definition) => station.names.includes(definition?.getName?.())
    && (station.use !== "option" || definition.getInteractions?.()?.includes(station.option));
  const matchesStation = (station, id, player) => Number.isInteger(id) && acceptsStation(station, ObjectDefinition.forPlayer(id, player));
  let stationKinds = null;
  let ruinsById = null;
  function worldKeysForObject(id) {
    stationKinds ??= new Map([...recipes().values()].filter((recipe) => recipe.station)
      .map(({ station }) => [stationKey(station), station]));
    ruinsById ??= new Map(allRuins().filter((ruins) => ALTAR_LEVELS[ruins.name]).map((ruins) => [ruins.ruinsId, ruins.name]));
    const keys = [];
    if (modules().Ectofuntus && id === core.ObjectIdentifiers?.ECTOFUNTUS) keys.push("station:ectofuntus");
    if (members() && id === OURANIA_ALTAR_ID) keys.push(altarKey("Ourania"));
    if (ruinsById.has(id)) keys.push(altarKey(ruinsById.get(id)));
    const definition = ObjectDefinition.forId(id);
    for (const [key, station] of stationKinds) if (acceptsStation(station, definition)) keys.push(key);
    return keys;
  }

  /** The same recipes as the nearby window, independently of the player's location or current supplies. */
  function worldRecipes(player, placesOf) {
    const counts = bankCounts(player);
    const owned = owner(player, counts);
    const list = [];
    const add = (recipe, siteKey = null, at = null, locations = null) => {
      if (!recipe) return;
      const count = makeable(player, recipe, owned);
      const key = siteKey ?? (recipe.station ? stationKey(recipe.station) : null);
      let reason = unavailable(player, recipe, null, { owned, world: true });
      if (!reason && key && !at && !(locations ?? placesOf(key)).length) reason = "No usable location in this world";
      if (!reason && count < 1) {
        const missing = recipe.inputs.find((input) => inputIds(input).reduce((sum, id) => sum + owned(id), 0) < input.per);
        if (missing) reason = `Needs ${missing.per > 1 ? `${missing.per} × ` : ""}${inputIds(missing).map(lower).join(" or ")}`;
      }
      list.push({ key: recipe.key, skill: recipe.skill, label: recipe.label, level: recipe.level,
        icon: recipe.output ?? recipe.inputs[0]?.id ?? -1, siteKey: key, at, count, reason });
    };
    for (const recipe of recipes().values()) add(recipe);
    for (const ruins of allRuins()) {
      if (!ALTAR_LEVELS[ruins.name]) continue;
      const key = altarKey(ruins.name);
      const places = placesOf(key);
      const near = { ruins, at: places[0]?.target ?? null };
      add(runecraftRecipe(player, near, owned), key, null, places);
      add(tiaraRecipe(player, near), key, null, places);
      for (const combo of combinationRecipes(player, near)) add({ ...combo, label: `${combo.label} (${ruins.name} altar)` }, key, null, places);
    }
    const ourania = altarKey("Ourania");
    const ouraniaPlaces = placesOf(ourania);
    if (ouraniaPlaces.length) add(ouraniaRecipe(player, ouraniaPlaces[0].target, owned), ourania, null, ouraniaPlaces);
    for (const bone of modules().bones ?? []) {
      const id = bone.groundOnly ? null : CacheDefinitions?.getObjId?.(bone.obj);
      if (!Number.isInteger(id)) continue;
      add(ectoRecipe(id), "station:ectofuntus");
      add(ralosRecipe(id), null, { ...RALOS.altar, name: "Ralos' Rise" });
    }
    for (const id of modules().Pyres?.PYRE_LOGS?.keys() ?? []) add(pyreRecipe(id), null, { ...PYRES.at, name: "Otto's Grotto" });
    for (const gem of modules().bolts?.gems ?? []) {
      for (const [from] of gem.bolts ?? []) if (Number.isInteger(I()[from])) add(boltRecipe(I()[from]));
    }
    // Jewellery craftable in this world can be browsed before the player obtains it.
    const ownedItems = new Set([...counts.keys(), ...(player.getInventory().getItems?.() ?? []).filter(Boolean).map((item) => item.getId())]);
    const enchantableItems = new Set(ownedItems);
    for (const { skill, output } of recipes().values()) {
      if (skill === "Crafting" && Number.isInteger(output)) enchantableItems.add(output);
    }
    for (const id of enchantableItems) {
      if (ENCHANTABLE.test(name(id))) add(enchantRecipe(id));
    }
    // Alchemy accepts many items. List the spell even on a fresh account, and offer actual stock as targets.
    const alchRows = settings.alchRows ?? 3;
    if (alchSpell() && alchRows > 0) {
      const candidates = [...ownedItems].filter((id) => id !== I().COINS).map((id) => {
        const definition = ItemDefinition.forId(id);
        return [id, definition?.isTradeable?.() !== false ? definition?.getHighAlchValue?.() ?? 0 : 0];
      }).filter(([, value]) => value >= (settings.alchMinValue ?? 200)).sort((a, b) => b[1] - a[1]).slice(0, alchRows);
      for (const [id] of candidates) {
        add(lowAlchRecipe(id));
        add(alchRecipe(id));
      }
      if (!candidates.length) {
        for (const spell of [LOW_ALCH, ALCH]) {
          const reason = level(player, Skill.MAGIC) < spell.level ? `Needs Magic ${spell.level}` : "Needs an alchable item";
          list.push({ key: `make:spell:${spell.name}`, label: spell.name, skill: "Magic", level: spell.level,
            icon: I().COINS, count: 0, reason });
        }
      }
    }
    return list;
  }

  /**
   * The window's rows: what the player's bank and inventory make here, one row a material (or materials: copper
   * and tin), each with what it can be made into (`options`, lowest level first) and the one offered first
   * (`best`: the altar's own runes, when listed; otherwise the highest level the player has, with the most bars
   * a go first at an anvil). Rows the player can make come first.
   */
  function rows(player) {
    const around = tileOf(player.getLocation());
    const counts = bankCounts(player);
    const owned = owner(player, counts);
    const context = { owned, stations: new Map() };
    const groups = new Map();
    const option = (recipe, count) => {
      const reason = unavailable(player, recipe, around, context);
      return {
        key: recipe.key, label: recipe.label, detail: `${recipe.skill} ${recipe.level}`, count, available: !reason, reason,
        level: recipe.level, bars: recipe.menu === "anvil" ? recipe.inputs[0].per : 0,
      };
    };
    for (const recipe of recipes().values()) {
      const count = makeable(player, recipe, owned);
      if (count < 1) continue;
      const key = `${recipe.skill}:${recipe.inputs.map((input) => input.id).sort((a, b) => a - b).join("+")}`;
      if (!groups.has(key)) groups.set(key, { key, family: "make", skill: recipe.skill, options: [] });
      groups.get(key).options.push(option(recipe, count));
    }
    // Runecraft: an altar whose ruins are near, a row each; the ruins are looked for with essence to craft, or
    // with tiaras and talismans to bind.
    const pureEssence = owned(I().PURE_ESSENCE) + owned(I().DAEYALT_ESSENCE);
    const essence = pureEssence + owned(I().RUNE_ESSENCE);
    const plainTiaras = owned(core.ItemIdentifiers?.TIARA);
    for (const near of essence > 0 || plainTiaras > 0 ? ruinsNear(around, player) : []) {
      const recipe = runecraftRecipe(player, near);
      if (!recipe) continue;
      const count = makeable(player, recipe, owned);
      const tiara = tiaraRecipe(player, near);
      const tiaras = tiara ? makeable(player, tiara, owned) : 0;
      // The altar's own runes, its combination runes and its tiara, a choice of them (< and >).
      const options = [count >= 1 ? option(recipe, count) : null,
        ...combinationRecipes(player, near).map((combo) => {
          const made = makeable(player, combo, owned);
          return made >= 1 ? option(combo, made) : null;
        }),
        tiaras >= 1 ? option(tiara, tiaras) : null].filter(Boolean);
      if (options.length) groups.set(recipe.key, { key: recipe.key, family: "make", skill: recipe.skill, preferredKey: recipe.key, options });
    }
    // The Ourania altar, standing in its own cave: one row, essence into whatever it gives.
    if (members() && pureEssence > 0) {
      const at = ouraniaNear(around);
      const recipe = at ? ouraniaRecipe(player, at) : null;
      const count = recipe ? makeable(player, recipe, owned) : 0;
      if (count >= 1) groups.set(recipe.key, { key: recipe.key, family: "make", skill: recipe.skill, options: [option(recipe, count)] });
    }
    // The Ectofuntus, near it: a row a kind of bone the bank has (with pots and buckets).
    if (ectofuntusNear(around)) {
      for (const bone of modules().bones ?? []) {
        const id = bone.groundOnly ? null : CacheDefinitions?.getObjId?.(bone.obj);
        const recipe = Number.isInteger(id) ? ectoRecipe(id) : null;
        const count = recipe ? makeable(player, recipe, owned) : 0;
        if (count >= 1) groups.set(recipe.key, { key: recipe.key, family: "make", skill: recipe.skill, options: [option(recipe, count)] });
      }
    }
    // Pyre ships, by Otto's Grotto: a row a kind of log the bank has (with chewed bones).
    if (pyresNear(around)) {
      for (const logId of modules().Pyres.PYRE_LOGS.keys()) {
        const recipe = pyreRecipe(logId);
        const count = recipe ? makeable(player, recipe, owned) : 0;
        if (count >= 1) groups.set(recipe.key, { key: recipe.key, family: "make", skill: recipe.skill, options: [option(recipe, count)] });
      }
    }
    // Ralos' Rise, near the Teomat: a row a kind of bone the bank has that the altar blesses (with jugs of wine).
    if (ralosNear(around)) {
      for (const bone of modules().bones ?? []) {
        const id = bone.groundOnly ? null : CacheDefinitions?.getObjId?.(bone.obj);
        const recipe = Number.isInteger(id) ? ralosRecipe(id) : null;
        const count = recipe ? makeable(player, recipe, owned) : 0;
        if (count >= 1) groups.set(recipe.key, { key: recipe.key, family: "make", skill: recipe.skill, options: [option(recipe, count * recipe.inputs[0].per)] });
      }
    }
    // Enchanting: the player's enchantable jewellery, a row each, and their gem-tipped bolts beside it.
    for (const [id, amount] of counts) {
      const recipe = ENCHANTABLE.test(name(id)) ? enchantRecipe(id) : boltRecipe(id);
      if (recipe) groups.set(recipe.key, { key: recipe.key, family: "make", skill: recipe.skill, options: [option(recipe, amount + carried(player, id))] });
    }
    // High Level Alchemy: the player's most valuable alchables in the bank, a row each.
    if (alchSpell()) {
      const candidates = [];
      for (const [id, amount] of counts) {
        if (id === core.ItemIdentifiers?.COINS) continue;
        const definition = ItemDefinition.forId(id);
        const value = definition?.getHighAlchValue?.() ?? 0;
        if (value >= (settings.alchMinValue ?? 200) && definition?.isTradeable?.() !== false) candidates.push({ id, value, amount });
      }
      // Low Level Alchemy beside it (< and >), for a player below High's level.
      for (const { id, amount } of candidates.sort((a, b) => b.value - a.value).slice(0, settings.alchRows ?? 3)) {
        const recipe = alchRecipe(id);
        const low = CacheDefinitions?.getSpellByName?.(LOW_ALCH.name) ? [option(lowAlchRecipe(id), amount)] : [];
        groups.set(recipe.key, { key: recipe.key, family: "make", skill: recipe.skill, options: [...low, option(recipe, amount)] });
      }
    }
    const out = [...groups.values()];
    for (const group of out) {
      group.options.sort((a, b) => a.level - b.level || a.label.localeCompare(b.label));
      const ready = group.options.map((each, index) => ({ each, index })).filter(({ each }) => each.available);
      ready.sort((a, b) => b.each.bars - a.each.bars || b.each.level - a.each.level);
      const preferred = group.options.findIndex((option) => option.key === group.preferredKey);
      group.best = preferred >= 0 ? preferred : (ready[0]?.index ?? 0);
      group.available = ready.length > 0;
      group.level = group.options[group.best].level;
    }
    return out.sort((a, b) => Number(b.available) - Number(a.available) || a.skill.localeCompare(b.skill) || b.level - a.level);
  }

  /** Whether an item is a bone a player buries, or ashes they scatter (Prayer's tables). */
  let bones = null;
  let ashes = null;
  const itemsUsedBy = (option) => new Set([...recipes().values()].filter((recipe) => recipe.itemOption === option).map((recipe) => recipe.inputs[0].id));
  const isBone = (id) => (bones ?? (bones = itemsUsedBy("Bury"))).has(id);
  const isAsh = (id) => (ashes ?? (ashes = itemsUsedBy("Scatter"))).has(id);

  /** A recipe by its key (alchemy keys are made on the fly). */
  function recipeOf(key, player = null, site = null) {
    const alch = /^make:alch:(\d+)$/.exec(key);
    if (alch) return alchRecipe(Number(alch[1]));
    const lowAlch = /^make:lowalch:(\d+)$/.exec(key);
    if (lowAlch) return lowAlchRecipe(Number(lowAlch[1]));
    const enchant = /^make:enchant:(\d+)$/.exec(key);
    if (enchant) return enchantRecipe(Number(enchant[1]));
    const bolts = /^make:bolts:(\d+)$/.exec(key);
    if (bolts) return boltRecipe(Number(bolts[1]));
    if (key.startsWith("make:rc:") || key.startsWith("make:rccombo:") || key.startsWith("make:rctiara:") || key === "make:rcourania") return runecraftOf(key, player, site);
    const ecto = /^make:ecto:(\d+)$/.exec(key);
    if (ecto) return ectoRecipe(Number(ecto[1]));
    const ralos = /^make:ralos:(\d+)$/.exec(key);
    if (ralos) return ralosRecipe(Number(ralos[1]));
    const pyre = /^make:pyre:(\d+)$/.exec(key);
    if (pyre) return pyreRecipe(Number(pyre[1]));
    return recipes().get(key) ?? null;
  }

  /** What one inventory of it is: { tools: [id], inputs: [{ id, amount }] }, sized to the free slots. */
  /** The tools a batch takes: the recipe's, and of "any one of" tools the first there is (carried, else banked). */
  const toolsFor = (player, recipe) => {
    if (!recipe.anyTool) return recipe.tools;
    const there = recipe.anyTool.find((tool) => carried(player, tool) > 0) ?? recipe.anyTool.find((tool) => bankCount(player, tool) > 0);
    return there === undefined ? recipe.tools : [...recipe.tools, there];
  };
  function batch(player, recipe) {
    // A tool takes a slot (a stack of runes one), unless it's worn; an optional one too, when there's some to take.
    const worn = (tool) => Boolean(player.getEquipment?.()?.contains?.(tool));
    const tools = toolsFor(player, recipe);
    const slotsForTools = tools.filter((tool) => !worn(tool)).length
      + (recipe.optionalTools ?? []).filter((tool) => !worn(tool) && carried(player, tool) + bankCount(player, tool) > 0).length;
    const room = INVENTORY_SLOTS - slotsForTools;
    if (recipe.noted) return { tools, inputs: [{ id: recipe.inputs[0].id, amount: Infinity, noted: true }] };
    const solid = recipe.inputs.filter((input) => !stackable(input.id));
    // A set's slots: what it uses, and what it gives back besides (a dough's pot and bucket).
    const perSet = (solid.reduce((sum, input) => sum + input.per, 0) + (recipe.extraPerSet ?? 0)) || 1;
    const sets = Math.max(1, Math.floor(room / perSet));
    return { tools, inputs: recipe.inputs.map(({ id, alternatives, per, exact }) => ({
      id, alternatives, amount: stackable(id) && !exact ? Infinity : sets * per,
    })) };
  }

  /** Whether the inventory holds at least one product's worth (and the tools). */
  function hasSet(player, recipe) {
    const inventory = player.getInventory();
    if (!recipe.tools.every((tool) => carried(player, tool) > 0)) return false;
    if (recipe.anyTool && !recipe.anyTool.some((tool) => carried(player, tool) > 0)) return false;
    return recipe.inputs.every((input) => {
      const total = inputIds(input).reduce((sum, id) => {
        const noteId = recipe.noted ? noted(id) : -1;
        return sum + inventory.getAmount(id) + (noteId >= 0 ? inventory.getAmount(noteId) : 0);
      }, 0);
      return total >= input.per;
    });
  }

  return {
    rows, recipeOf, batch, hasSet, stations, bankCount, owned: owner, makeable, unavailable, noted, isBone, isAsh, worldRecipes, worldKeysForObject, matchesStation,
    skillmulti: SKILLMULTI, anvil: ANVIL, itemsWidget: ITEMS_WIDGET, alchSpell, spell: (spellName) => CacheDefinitions?.getSpellByName?.(spellName) ?? null, firemaking: () => modules().Firemaking,
    seams: () => ({ make: recipes().size > 0 }),
  };
}

module.exports = { createMaker, inputIds };
