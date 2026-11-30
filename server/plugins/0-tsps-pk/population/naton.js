"use strict";
// Naton1's NH environment (naton1/osrs-pvp-reinforcement-learning, GPL-3.0), ported from Java
// (simulation-rsps/.../rl/env/nh/NhEnvironment.java and rl/AgentAdapter.java) so tsps's PvP bots
// can fight with his trained model: pvp-ml's model server answers a tick's 176 observations with
// one action for each of 12 heads.
// - NhEnv, one bot against one target: getObs() gives contracts/environments/NhEnv.json's 176
//   observations in order, scaled as the Java scales them; getActionMasks() the 12 heads' masks;
//   processAction(action) does the heads through tsps's own code, in the Java's order (prayer,
//   food, potion, karambwan, gear, vengeance, attack, movement). The contract's "partial" and
//   "constant" flags only matter to training (the critic sees the target's partial ones, the
//   novelty bonus skips the constant ones), so all 176 go to the server as they are.
// - Gear sets: Naton's loadouts have a mage, ranged, melee, special and tank set; here each is
//   derived from what the bot wears and carries (gearOf), as DynamicNhLoadout builds its tank set.
// - A client for the model server: one socket, requests pipelined and answered in order; while the
//   server is down it stays off and tries again now and then.
// - The controller, with AgentAdapter's timing: a tick's obs go out at its end (tickEnd), the answer
//   is done at the start of the next tick (tickStart); one not back by then is dropped and that
//   tick does nothing.
// The model trained with pvp-ml/config/nh/core.yml's settings, the defaults here: gear and prayers
// switch on any tick, no step on a tick the bot can attack, no Smite or Redemption, normal fights
// (not LMS, not PvP Arena).
//
// Where tsps works differently, this approximates:
// 1. Timers. tickStart acts at the start of the tick, before the bot's turn (as tsps's brain and a
//    real player's clicks do); tsps ticks a player's timers after their clicks, Naton's sim before
//    them, and subtracted one. So the food, potion, karambwan and freeze timers count as they
//    stand, and the attack timer is tsps's next-attack cycle less the next tick.
// 2. Vengeance's cooldown is a 30-second clock in tsps, read as ticks.
// 3. Hitsplats. Elvarg showed two a tick and queued the rest; tsps lands them all at once, so a
//    tick's damage is all of it (read off tsps's combat:damage-apply, or the tick's hitsplats).
//    The target's HP is known from the start (his training reused its bots, which knew it too).
// 4. TSPS applies protection when a PvP attack is queued. For the roll observed just before
//    queueing, estimate the reduction; attacks already in flight have it applied.
// 5. PID is tsps's process order (reshuffled every 100-150 ticks).
// 6. Food: the primary food is the first of Naton's food list carried (sharks before anglerfish),
//    else any other non-combo food; food_count counts anglerfish only, as the Java does, so a
//    shark build reads 0 as his shark loadouts did. Karambwan: cooked karambwan, else combo food.
// 7. Potions: divine and bastion ones count too. A combat potion is a super combat, else a super
//    attack and super strength (doses: the fewer of the two; it drinks the one whose skill is
//    furthest below its boost).
// 8. Spells are castable as tsps says: its bots cast without runes (PlayerBots' rune bypass), as
//    Naton's sim did, but a player without the bypass needs them.
// 9. Specials outside Naton's seven take the nearest one's flag: the other godswords AGS, abyssal
//    and bone daggers DDS, dragon warhammer and barrelchest anchor Statius; the (bh) VLS and
//    Statius their own. A ranged spec weapon carried beside the main ranged weapon (a dark bow,
//    MSB or ballista next to a crossbow) is the ranged special, with its own ammo.
// 10. Granite maul: tsps swings its special on activation in reach; out of reach it stays armed
//     and goes at the first tickStart in reach.
// 11. Gear sets are picked slot by slot with tsps's equipStyleGear score (accuracy, twice the
//     strength, a hundredth of the defences); ammo stays across sets; a staffless ancients build
//     keeps its weapon for magic (Naton's always had a staff); a style the bot can't use (no
//     melee or ranged weapon, no ancients) is unavailable; a set item no longer carried leaves its
//     slot as it is (the Java emptied it).
// 12. Prayers per style: Piety, Rigour, Augury where tsps allows them, else Naton's zerker/pure
//     sets (Incredible Reflexes and Ultimate Strength, Eagle Eye, Mystic Might, each with Steel
//     Skin), or the tier below.
// 13. Steps go through tsps's bot navigation (as PvpFreezeAndKiteNode's moveCombatStep), after
//     walkToReset as the Java does, which drops the combat target until the next attack.
// 14. Attack speed is the item's own (less one for rapid); attack range comes from Naton's table;
//     a blowpipe or chinchompas wield as ranged (Elvarg's CombatStyles left the blowpipe melee).
// 15. A fight also ends when tsps's brain sends the bot on retreat; the bot's combat is left as it
//     is (tsps's brain owns that).
// 16. Not the Java's: a special on a healthy target (above specialGate.healthyAbove of its HP) is
//     masked unless it can plausibly KO (specialGate.plausible of its max hit with its set on reaches
//     the target's HP), as the PKers' tactics hold theirs. The observations still show it as there.
const path = require("node:path");
const net = require("node:net");
const { listen } = require("./events");

const REGISTRY = Symbol.for("tsps-population.naton");

const OBS_COUNT = 176;
// The contract's heads and their actions, in order.
const HEADS = [
  ["attack", ["no_op_attack", "mage_attack", "ranged_attack", "melee_attack"]],
  ["melee_attack_type", ["no_melee_attack", "basic_melee_attack", "melee_special_attack"]],
  ["ranged_attack_type", ["no_ranged_attack", "basic_ranged_attack", "ranged_special_attack"]],
  ["mage_attack_type", ["no_mage_attack", "use_ice_spell", "use_blood_spell", "use_magic_spec"]],
  ["potion", ["no_potion", "use_brew", "use_restore_potion", "use_combat_potion", "use_ranged_potion"]],
  ["food", ["dont_eat_food", "eat_primary_food"]],
  ["karambwan", ["dont_karambwan", "eat_karambwan"]],
  ["veng", ["dont_use_veng", "use_veng"]],
  ["gear", ["no_gear", "use_tank_gear"]],
  ["movement", ["dont_move", "move_next_to_target", "move_under_target", "move_to_farcast_tile", "move_diagonal_to_target"]],
  ["farcast_distance", ["no_op_farcast", "farcast_2_tiles", "farcast_3_tiles", "farcast_4_tiles", "farcast_5_tiles", "farcast_6_tiles", "farcast_7_tiles"]],
  ["prayer", ["no_op_prayer", "mage_prayer", "ranged_prayer", "melee_prayer", "smite_prayer", "redemption_prayer"]],
];
const HEAD_SIZES = HEADS.map(([, actions]) => actions.length);
const RECENT = 5;
// pvp-ml/config/nh/core.yml's reset-params, what the model trained with.
const TRAINED = Object.freeze({
  onlySwitchPrayerWhenAboutToAttack: false,
  onlySwitchGearWhenAttackSoon: false,
  allowMovingIfCanAttack: false,
  allowSmite: false,
  allowRedemption: false,
  fightType: "NORMAL",
});
const TICK_MS = 600;
// A request the server hasn't answered in this long means it stalled: the socket is closed.
const STALL_MS = 5000;
// Reconnect waits, doubling from the first to the cap.
const RETRY_MS = [2000, 30000];
// Naton's food list (Food.Edible), in its order: the first one carried is the primary food.
const FOOD_ORDER = [/^lobster$/i, /^bass$/i, /^swordfish$/i, /^monkfish$/i, /^shark$/i, /^sea turtle$/i, /^dark crab$/i, /^manta ray$/i, /^anglerfish$/i, /^tuna potato$/i];
const POTIONS = [
  ["brew", /^saradomin brew\((\d)\)$/i],
  ["restore", /^(super restore|sanfew serum)\((\d)\)$/i],
  ["combat", /^(divine )?super combat potion\((\d)\)$/i],
  ["attack", /^(divine )?super attack\((\d)\)$/i],
  ["strength", /^(divine )?super strength\((\d)\)$/i],
  ["ranged", /^(divine )?(ranging|bastion) potion\((\d)\)$/i],
];
// Items Naton's observations name, by their cache names (every variant of each).
const NAMED = {
  anglerfish: /^anglerfish$/i,
  karambwan: /^cooked karambwan$/i,
  opalBolts: /^opal (dragon )?bolts \(e\)$/i,
  dragonBolts: /^dragonstone (dragon )?bolts \(e\)$/i,
  diamondBolts: /^diamond (dragon )?bolts \(e\)$/i,
  zaryte: /^zaryte crossbow/i,
  ballista: /^(light|heavy) ballista/i,
  morrigans: /^morrigan's javelin/i,
  knife: /^dragon knife/i,
  darkBow: /^dark bow/i,
  zuriel: /^zuriel's staff/i,
  bloodFury: /^amulet of blood fury/i,
  dharok: /^dharok's greataxe/i,
};
// Naton's seven melee specials (by tsps's special ids), and the nearest one for tsps's others.
const MELEE_SPECIALS = [
  [/^dragon_dagger|^abyssal_dagger|^bone_dagger/, "dds"],
  [/^(armadyl|bandos|saradomin|zamorak)_godsword/, "ags"],
  [/^ancient_godsword/, "ancientGodsword"],
  [/^dragon_claws/, "claws"],
  [/^granite_maul/, "gmaul"],
  [/^vestas_longsword/, "vls"],
  [/^statius_warhammer|^dragon_warhammer|^barrelchest_anchor/, "statius"],
];
// Naton's ranged attack ranges (RangedData.RangedWeaponType), by weapon interface.
const RANGE_BY_INTERFACE = {
  CROSSBOW: 7, KARILS_CROSSBOW: 7, BALLISTA: 7, SHORTBOW: 7, LONGBOW: 9, DARK_BOW: 9, KNIFE: 4,
  DART: 3, JAVELIN: 5, THROWNAXE: 4, OBBY_RINGS: 5, BLOWPIPE: 5, CHINCHOMPA: 9,
};
const RANGED_INTERFACES = ["CROSSBOW", "BALLISTA", "JAVELIN", "KNIFE", "DARK_BOW", "THROWNAXE", "KARILS_CROSSBOW", "SHORTBOW", "LONGBOW", "OBBY_RINGS", "DART", "BLOWPIPE", "CHINCHOMPA"];
const STAFF_INTERFACES = ["STAFF", "ANCIENT_STAFF"];
// Which ammo a ranged weapon takes, by its interface.
const AMMO_BY_INTERFACE = { CROSSBOW: /bolt/i, KARILS_CROSSBOW: /bolt/i, SHORTBOW: /arrow/i, LONGBOW: /arrow/i, DARK_BOW: /arrow/i, BALLISTA: /javelin/i };

/** tsps's server code, by its path under src/main/typescript/elvarg (as tsps's own plugins load it). */
const core = (file) => require(path.join(__dirname, "..", "..", "..", "src", "main", "typescript", "elvarg", file));

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
const push = (list, value) => {
  list.push(value);
  if (list.length > RECENT) list.shift();
};
const share = (count, total) => (total === 0 ? 0 : count / total);
const countOf = (list, value) => list.filter((each) => each === value).length / RECENT;

/** `bots(file)`: tsps's bot plugin modules. `api`: tsps's plugin api (hit events, install).
 *  `onEvent(kind, detail)`: serverUp, serverDown, fightStart, fightEnd, action, missed, failed.
 *  `params`: the env's settings over the trained ones (TRAINED). `inFightArea(tile)`: where else a fight
 *  can be, and the model can step to, besides the Wilderness (the Java's): the arena's floors (the arena
 *  add-on). `specialGate` ({ healthyAbove, plausible }, null for none): no special on a target
 *  above healthyAbove of its HP unless plausible x its max hit can KO (approximation 16). */
function createNaton({ bots, api = null, host = "127.0.0.1", port = 9999, model = "FineTunedNh", brain = null, onEvent = () => {}, params = {}, deterministic = false, random = Math.random, inFightArea = null, specialGate = { healthyAbove: 0.6, plausible: 0.75 }, riskTaking = null, defend = null, rangedBoosts = null } = {}) {
  // tsps's pieces; one that's gone turns the module off (ok false, why says which).
  const missing = [];
  const need = (label, load) => {
    try {
      const value = load();
      if (value == null) throw new Error("missing");
      return value;
    } catch {
      missing.push(label);
      return null;
    }
  };
  const may = (load) => {
    try {
      return load() ?? null;
    } catch {
      return null;
    }
  };
  const World = need("World", () => core("game/World").World);
  const Skill = need("Skill", () => core("game/model/Skill").Skill);
  const TimerKey = need("TimerKey", () => core("util/timers/TimerKey").TimerKey);
  const PrayerHandler = need("PrayerHandler", () => core("game/content/PrayerHandler").PrayerHandler);
  const PrayerData = may(() => core("game/content/PrayerHandler").PrayerData);
  const CombatType = need("CombatType", () => core("game/content/combat/CombatType").CombatType);
  const CombatSpecial = need("CombatSpecial", () => core("game/content/combat/CombatSpecial").CombatSpecial);
  const CombatSpells = need("CombatSpells", () => core("game/content/combat/magic/CombatSpells").CombatSpells);
  const EffectSpells = need("EffectSpells", () => core("game/content/combat/magic/EffectSpells").EffectSpells);
  const MagicSpellbook = need("MagicSpellbook", () => core("game/model/MagicSpellbook").MagicSpellbook);
  const WeaponInterfaces = need("WeaponInterfaces", () => core("game/content/combat/WeaponInterfaces").WeaponInterfaces);
  const ItemDefinition = need("ItemDefinition", () => core("game/definition/ItemDefinition").ItemDefinition);
  const Equipment = need("Equipment", () => core("game/model/container/impl/Equipment").Equipment);
  const Inventory = need("Inventory", () => core("game/model/container/impl/Inventory").Inventory);
  const EquipPacketListener = need("EquipPacketListener", () => core("net/packet/impl/EquipPacketListener").EquipPacketListener);
  const ItemActionPacketListener = need("ItemActionPacketListener", () => core("net/packet/impl/ItemActionPacketListener").ItemActionPacketListener);
  const RegionManager = need("RegionManager", () => core("game/collision/RegionManager").RegionManager);
  const PathFinder = need("PathFinder", () => core("game/model/movement/path/PathFinder").PathFinder);
  const Wilderness = need("Wilderness", () => core("game/content/wilderness/Wilderness").Wilderness);
  const EquipmentRequirements = may(() => core("game/model/equipment/EquipmentRequirements").EquipmentRequirements);
  const DamageFormulas = may(() => core("game/content/combat/formula/DamageFormulas").DamageFormulas);
  const PRAYER_FACTOR = num(may(() => core("game/content/combat/CombatConstants").CombatConstants.PRAYER_DAMAGE_REDUCTION_AGAINST_PLAYERS) ?? 0.6) || 0.6;
  // tsps's bot pieces: its PvP gear cache (weapon classes, spec switches) and its navigation.
  const cache = may(() => bots?.("behaviours/policies/PvpCombatRuntimeCache.PlayerBots.js"));
  const nav = may(() => bots?.("behaviours/navigation/Navigation.PlayerBots.js"));
  let isFood = null;
  let isCombo = null;
  try {
    ({ isFoodItem: isFood, isComboFoodItem: isCombo } = require(path.join(__dirname, "..", "..", "items", "Food.plugin")));
  } catch {
    // only Naton's named foods are eaten
  }
  const ok = missing.length === 0;

  // Constants from tsps's classes, once they're there.
  const MELEE = CombatType?.MELEE;
  const RANGED = CombatType?.RANGED;
  const MAGIC = CombatType?.MAGIC;
  const SLOT = ok ? {
    HEAD: Equipment.HEAD_SLOT, CAPE: Equipment.CAPE_SLOT, AMULET: Equipment.AMULET_SLOT, WEAPON: Equipment.WEAPON_SLOT,
    BODY: Equipment.BODY_SLOT, SHIELD: Equipment.SHIELD_SLOT, LEGS: Equipment.LEG_SLOT, HANDS: Equipment.HANDS_SLOT,
    FEET: Equipment.FEET_SLOT, RING: Equipment.RING_SLOT, AMMO: Equipment.AMMUNITION_SLOT,
  } : {};
  const ARMOUR_SLOTS = ok ? [SLOT.HEAD, SLOT.CAPE, SLOT.AMULET, SLOT.BODY, SLOT.LEGS, SLOT.HANDS, SLOT.FEET, SLOT.RING, SLOT.SHIELD] : [];
  const interfaces = (names) => new Set(names.map((name) => WeaponInterfaces?.[name]).filter(Boolean));
  const STAFFS = ok ? interfaces(STAFF_INTERFACES) : new Set();
  const RANGED_WEAPONS = ok ? interfaces(RANGED_INTERFACES) : new Set();
  const ICE_SPELLS = ok ? ["ICE_BARRAGE", "ICE_BLITZ", "ICE_BURST", "ICE_RUSH"].map((name) => CombatSpells[name]).filter(Boolean) : [];
  const BLOOD_SPELLS = ok ? ["BLOOD_BARRAGE", "BLOOD_BLITZ", "BLOOD_BURST", "BLOOD_RUSH"].map((name) => CombatSpells[name]).filter(Boolean) : [];
  const OVERHEADS = ok ? [null, PrayerHandler.PROTECT_FROM_MAGIC, PrayerHandler.PROTECT_FROM_MISSILES, PrayerHandler.PROTECT_FROM_MELEE, PrayerHandler.SMITE, PrayerHandler.REDEMPTION] : [];
  // Offensive prayers per style, best first: a tier goes when the bot can use all of it.
  const PRAYER_TIERS = ok ? {
    melee: [["PIETY"], ["CHIVALRY"], ["INCREDIBLE_REFLEXES", "ULTIMATE_STRENGTH", "STEEL_SKIN"], ["IMPROVED_REFLEXES", "SUPERHUMAN_STRENGTH", "ROCK_SKIN"], ["CLARITY_OF_THOUGHT", "BURST_OF_STRENGTH", "THICK_SKIN"]],
    ranged: [["RIGOUR"], ["EAGLE_EYE", "STEEL_SKIN"], ["HAWK_EYE", "ROCK_SKIN"], ["SHARP_EYE", "THICK_SKIN"]],
    magic: [["AUGURY"], ["MYSTIC_MIGHT", "STEEL_SKIN"], ["MYSTIC_LORE", "ROCK_SKIN"], ["MYSTIC_WILL", "THICK_SKIN"]],
  } : {};

  // Levels, timers and the player's other numbers.
  const level = (player, skill) => num(player.getSkillManager().getCurrentLevel(skill));
  const base = (player, skill) => num(player.getSkillManager().getMaxLevel(skill));
  const hitpoints = (player) => num(player.getHitpoints?.() ?? level(player, Skill.HITPOINTS));
  const maxHitpoints = (player) => Math.max(1, base(player, Skill.HITPOINTS));
  const energy = (player) => num(player.getSpecialPercentage?.());
  const prays = (player, prayer) => prayer != null && player?.getPrayerActive?.()?.[prayer] === true;
  const protecting = (type) => (type === MELEE ? PrayerHandler.PROTECT_FROM_MELEE : type === RANGED ? PrayerHandler.PROTECT_FROM_MISSILES : type === MAGIC ? PrayerHandler.PROTECT_FROM_MAGIC : null);
  const dying = (player) => player?.isDyingReturn?.() === true || hitpoints(player) <= 0;
  const cycleNow = () => num(World.getProcessCycle());
  // Ticks until a timer's action can go: as it stands (approximation 1).
  const timerTicks = (player, key) => Math.max(0, num(player?.getTimers?.()?.getTicks?.(key)));
  // The attack goes in the turn's combat, after its movement: the next tick's.
  const attackTicks = (player) => Math.max(0, num(player?.getCombat?.()?.getAttackDelay?.()) - 1);
  const attackTicksUncapped = (player) => {
    const next = player?.getCombat?.()?.nextAttackCycle;
    return typeof next === "number" ? next - cycleNow() - 1 : attackTicks(player);
  };
  // Vengeance's 30-second clock as ticks, less the one before the next turn (approximation 2).
  function vengeanceTicks(player) {
    const timer = player?.getVengeanceTimer?.();
    if (!timer) return 0;
    let ms;
    if (typeof timer.startTime === "number" && typeof timer.seconds === "number") {
      if (!timer.running || timer.seconds <= 0) return 0;
      ms = timer.seconds * 1000 - ((timer.pausedAt ?? performance.now()) - timer.startTime);
    } else {
      ms = num(timer.secondsRemaining?.()) * 1000;
    }
    return ms <= 0 ? 0 : Math.max(0, Math.ceil(ms / TICK_MS) - 1);
  }
  const tiles = (a, b) => (a && b ? num(a.getDistance(b)) : Number.MAX_SAFE_INTEGER);
  const sameTile = (a, b) => !!a && !!b && a.getX() === b.getX() && a.getY() === b.getY() && a.getZ() === b.getZ();
  const lunar = (player) => player?.getSpellbook?.() === MagicSpellbook.LUNAR;

  // Items: names (cached), potions, foods and gear bonuses.
  const names = new Map();
  const nameOf = (id) => {
    if (!(id > 0)) return "";
    let name = names.get(id);
    if (name === undefined) {
      name = String(may(() => ItemDefinition.forId(id)?.getName?.()) ?? "");
      names.set(id, name);
    }
    return name;
  };
  const named = (what, id) => NAMED[what].test(nameOf(id));
  const bonusesOf = (id) => (id > 0 ? may(() => ItemDefinition.forId(id)?.getBonuses?.()) ?? [] : []);
  const inventoryOf = (player) => player.getInventory().getItems();
  const wornId = (player, slot) => num(player.getEquipment().get(slot)?.getId?.() ?? -1);
  const potions = new Map();
  /** The potion an item is ({ kind, dose }), or null. */
  function potionOf(id) {
    if (!(id > 0)) return null;
    let potion = potions.get(id);
    if (potion === undefined) {
      potion = null;
      const name = nameOf(id);
      for (const [kind, pattern] of POTIONS) {
        const match = pattern.exec(name);
        if (match) {
          potion = { kind, dose: Number(match[match.length - 1]) };
          break;
        }
      }
      potions.set(id, potion);
    }
    return potion;
  }
  function doses(player, kind) {
    let total = 0;
    for (const item of inventoryOf(player)) {
      const potion = potionOf(item?.getId?.());
      if (potion?.kind === kind) total += potion.dose * Math.max(1, num(item.getAmount?.() ?? 1));
    }
    return total;
  }
  const carries = (player, kind) => inventoryOf(player).some((item) => potionOf(item?.getId?.())?.kind === kind);
  /** The slot of the lowest dose of `kind` (Naton drinks the 1-dose first), or -1. */
  function potionSlot(player, kind) {
    const items = inventoryOf(player);
    let best = -1;
    for (let slot = 0; slot < items.length; slot++) {
      const potion = potionOf(items[slot]?.getId?.());
      if (potion?.kind === kind && (best < 0 || potion.dose < potionOf(items[best].getId()).dose)) best = slot;
    }
    return best;
  }
  const isKarambwan = (id) => id > 0 && (named("karambwan", id) || (typeof isCombo === "function" && isCombo(id) === true));
  /** The primary food's slot (approximation 6), or -1. */
  function primaryFood(player) {
    const items = inventoryOf(player);
    for (const pattern of FOOD_ORDER) {
      const slot = items.findIndex((item) => item?.getId?.() > 0 && pattern.test(nameOf(item.getId())));
      if (slot >= 0) return slot;
    }
    if (typeof isFood !== "function") return -1;
    return items.findIndex((item) => {
      const id = item?.getId?.();
      return id > 0 && isFood(id) && !isKarambwan(id);
    });
  }
  function karambwanSlot(player) {
    const items = inventoryOf(player);
    const slot = items.findIndex((item) => named("karambwan", item?.getId?.()));
    return slot >= 0 ? slot : items.findIndex((item) => isKarambwan(item?.getId?.()));
  }
  const countWhere = (player, test) => inventoryOf(player).reduce((total, item) => total + (test(item?.getId?.()) ? Math.max(1, num(item.getAmount?.() ?? 1)) : 0), 0);
  /** Eats or drinks what's in `slot` through tsps's item action (option 1: Eat, Drink). */
  function consume(player, slot) {
    const id = inventoryOf(player)[slot]?.getId?.();
    if (slot < 0 || !(id > 0)) return false;
    ItemActionPacketListener.handleAction(player, Inventory.INTERFACE_ID, id, slot, 1);
    return true;
  }

  // Specials, by weapon id: Naton's melee kind, ranged and magic ones (cached).
  const specials = new Map();
  function specialOf(id) {
    if (!(id > 0)) return null;
    let entry = specials.get(id);
    if (entry === undefined) {
      entry = null;
      const special = may(() => CombatSpecial.getForWeaponId(id));
      const type = may(() => special?.getCombatMethod?.()?.type?.());
      if (special && type != null) {
        const specialId = String(may(() => special.getId()) ?? "");
        const kind = type === MELEE ? MELEE_SPECIALS.find(([pattern]) => pattern.test(specialId))?.[1] ?? null : null;
        entry = { special, type, kind, drain: num(may(() => special.getDrainAmountForWeaponId(id)) ?? special.getDrainAmount?.()) || 100 };
      }
      specials.set(id, entry);
    }
    return entry;
  }
  const meleeKindOf = (id) => specialOf(id)?.kind ?? null;
  /** A special's max hit with its set on: the bot's max hit now, scaled by the set's strength bonus
   *  (as tactics.js projects tsps's finisher test), times its strength and hits multipliers; Infinity
   *  when tsps can't say. */
  function specialMax(player, entry, set) {
    const type = entry.type;
    const index = type === MELEE ? 0 : type === RANGED ? 1 : 2;
    const current = num(may(() => player.getBonusManager().getOtherBonus()[index]));
    const projected = set ? num(set.bonus[10 + index]) : current;
    let max;
    if (type === MAGIC) {
      const base = may(() => DamageFormulas.getVolatileNightmareStaffBaseMaxHit(player));
      if (base == null) return Infinity;
      max = num(base) * (1 + projected / 100);
    } else {
      const base = may(() => (type === MELEE ? DamageFormulas.calculateMaxMeleeHit(player, false) : DamageFormulas.calculateMaxRangedHit(player, false)));
      if (base == null) return Infinity;
      max = Math.max(0, ((num(base) - 0.5) * Math.max(0, projected + 64)) / Math.max(1, current + 64) + 0.5) * (num(may(() => entry.special.getStrengthMultiplier())) || 1);
    }
    return max * (num(may(() => entry.special.getMetadata?.()?.finisherDamageMultiplier)) || 1);
  }
  const affordable = (player, entry, weaponId) => {
    if (!entry) return false;
    const answer = may(() => CombatSpecial.affordable?.(player, entry.special, entry.drain));
    return typeof answer === "boolean" ? answer : energy(player) >= entry.drain;
  };
  const isSpecialOn = (player) => player.isSpecialActivated?.() === true;
  function specialOff(player) {
    if (!isSpecialOn(player)) return;
    player.setSpecialActivated(false);
    may(() => CombatSpecial.updateBar?.(player));
  }
  function specialOn(player) {
    if (!isSpecialOn(player)) CombatSpecial.activate(player);
  }

  // The style a weapon fights with: tsps's PvP gear cache, else the weapon interfaces Naton's
  // CombatStyles uses.
  const weaponType = (def) => {
    const weapon = def?.getWeaponInterface?.();
    if (!weapon) return null;
    if (typeof cache?.classifyWeaponInterface === "function") return cache.classifyWeaponInterface(weapon);
    return STAFFS.has(weapon) ? MAGIC : RANGED_WEAPONS.has(weapon) ? RANGED : weapon === WeaponInterfaces.UNARMED ? null : MELEE;
  };
  const wieldingType = (player) => {
    const weapon = player.getWeapon?.();
    return STAFFS.has(weapon) ? MAGIC : RANGED_WEAPONS.has(weapon) ? RANGED : MELEE;
  };
  // tsps's own style score for gear (PvpCombatRuntimeCache.equipStyleGear).
  function styleScore(def, type) {
    const b = def?.getBonuses?.() ?? [];
    const at = (index) => num(b[index]);
    const attack = type === MAGIC ? at(3) : type === RANGED ? at(4) : Math.max(at(0), at(1), at(2), 0);
    const strength = at(type === MAGIC ? 12 : type === RANGED ? 11 : 10);
    return attack + strength * 2 + (at(5) + at(6) + at(7) + at(8) + at(9)) * 0.01;
  }
  const bestOf = (entries, type) => entries.reduce((best, entry) => {
    if (!best) return entry;
    const score = styleScore(entry.def, type);
    const bestScore = styleScore(best.def, type);
    return score > bestScore || (score === bestScore && entry.worn && !best.worn) ? entry : best;
  }, null);

  /** Every equipable item the bot wears or carries (one entry per id). */
  function kitOf(player) {
    const kit = new Map();
    const worn = player.getEquipment().getItems();
    for (let slot = 0; slot < worn.length; slot++) {
      const id = num(worn[slot]?.getId?.() ?? -1);
      if (id > 0 && !kit.has(id)) kit.set(id, { id, def: ItemDefinition.forId(id), slot, worn: true });
    }
    for (const item of inventoryOf(player)) {
      const id = num(item?.getId?.() ?? -1);
      if (!(id > 0) || kit.has(id)) continue;
      const def = ItemDefinition.forId(id);
      const slot = num(def?.getEquipmentType?.()?.getSlot?.() ?? -1);
      if (slot >= 0) kit.set(id, { id, def, slot, worn: false });
    }
    for (const entry of kit.values()) entry.type = entry.slot === SLOT.WEAPON ? weaponType(entry.def) : null;
    return [...kit.values()];
  }
  const canWear = (player, def) => {
    const unmet = may(() => EquipmentRequirements?.getUnmet?.(player, def));
    return unmet == null;
  };
  /** A set: slot -> item id (null: empty it); slots it leaves out stay as they are. */
  function describe(items, weapon) {
    const ids = [...items.values()].filter((id) => id > 0);
    const bonus = new Array(14).fill(0);
    for (const id of ids) {
      const b = bonusesOf(id);
      for (let index = 0; index < 14; index++) bonus[index] += num(b[index]);
    }
    return { items, ids, weapon, weaponId: weapon?.id ?? -1, twoHanded: weapon?.def?.isDoubleHanded?.() === true, bonus };
  }
  const usable = (player, name) => {
    const id = PrayerHandler[name];
    const data = may(() => PrayerData?.prayerData?.get?.(id));
    if (id == null || !data) return false;
    return may(() => PrayerHandler.canUse(player, data, false)) === true;
  };
  const stylePrayers = (player, style) => {
    for (const tier of PRAYER_TIERS[style]) if (tier.every((name) => usable(player, name))) return tier.map((name) => PrayerHandler[name]);
    return [];
  };

  /** Naton's loadout from the bot's kit: the mage, ranged, melee, special and tank sets, the
   *  specials, the prayers per style and the numbers the observations want (approximation 11). */
  function deriveGear(player, kit, state) {
    const pvp = state?.pvp ?? null;
    const primaryId = num(pvp?.generatedPrimaryWeaponId ?? -1);
    const specId = num(pvp?.generatedSpecWeaponId ?? -1);
    const bySlot = new Map();
    for (const entry of kit) {
      if (!entry.worn && !canWear(player, entry.def)) continue;
      if (!bySlot.has(entry.slot)) bySlot.set(entry.slot, []);
      bySlot.get(entry.slot).push(entry);
    }
    const weapons = bySlot.get(SLOT.WEAPON) ?? [];
    const isFinisher = (id) => cache?.isFinisherSwitch?.(id, primaryId, player) ?? (id === specId && id !== primaryId);
    const primary = weapons.find((entry) => entry.id === primaryId);
    const pickWeapon = (type) => primary?.type === type ? primary :
      bestOf(weapons.filter((entry) => entry.type === type && !isFinisher(entry.id)), type);
    const ammoFor = (weapon) => {
      const wants = AMMO_BY_INTERFACE[weapon?.def?.getWeaponInterface?.()?.getName?.() ?? ""];
      if (!wants) return -1;
      const options = (bySlot.get(SLOT.AMMO) ?? []).filter((entry) => wants.test(nameOf(entry.id)));
      return bestOf(options, RANGED)?.id ?? -1;
    };
    const setFor = (type, weapon, withAmmo = false) => {
      const items = new Map();
      if (weapon) items.set(SLOT.WEAPON, weapon.id);
      const twoHanded = weapon?.def?.isDoubleHanded?.() === true;
      for (const slot of ARMOUR_SLOTS) {
        if (slot === SLOT.SHIELD && twoHanded) {
          items.set(slot, null);
          continue;
        }
        const options = bySlot.get(slot);
        if (options?.length) items.set(slot, bestOf(options, type).id);
      }
      if (withAmmo) {
        const ammo = ammoFor(weapon);
        if (ammo > 0) items.set(SLOT.AMMO, ammo);
      }
      return describe(items, weapon);
    };
    const meleeWeapon = pickWeapon(MELEE);
    const rangedWeapon = pickWeapon(RANGED);
    const ancients = player.getSpellbook?.() === MagicSpellbook.ANCIENT;
    const magicWeapon = ancients ? pickWeapon(MAGIC) : null;
    const melee = meleeWeapon ? setFor(MELEE, meleeWeapon) : null;
    const ranged = rangedWeapon ? setFor(RANGED, rangedWeapon, true) : null;
    const magic = ancients ? setFor(MAGIC, magicWeapon) : null;
    // The melee special Naton knows (approximation 9): the build's spec weapon first.
    const meleeSpecs = weapons.filter((entry) => entry.type === MELEE && meleeKindOf(entry.id));
    const meleeSpecWeapon = meleeSpecs.find((entry) => entry.id === specId) ?? meleeSpecs.find((entry) => isFinisher(entry.id)) ?? meleeSpecs[0] ?? null;
    // Dedicated ranged specials have their own attack set, even on a kit without ranged pressure.
    const specialsFor = (type) => weapons.filter(({ id, type: style }) => {
      const entry = specialOf(id);
      return style === type && entry?.type === type &&
        cache?.canUseKitSpecial?.(player, id, entry.special) !== false;
    });
    const rangedSpecs = specialsFor(RANGED);
    const rangedSpecWeapon = rangedSpecs.find((entry) => entry.id === specId) ??
      rangedSpecs.find((entry) => isFinisher(entry.id)) ?? rangedSpecs.find((entry) => entry === rangedWeapon) ?? null;
    const mageSpecs = ancients ? specialsFor(MAGIC).filter((entry) =>
      cache?.resolveConfiguredSpecWeaponId?.(entry.id) > 0 || entry.id === specId) : [];
    const magicSpecWeapon = mageSpecs.find((entry) => entry.id === specId) ?? mageSpecs[0] ?? null;
    const meleeSpec = meleeSpecWeapon ? setFor(MELEE, meleeSpecWeapon) : null;
    const rangedSpec = rangedSpecWeapon ? (rangedSpecWeapon === rangedWeapon ? ranged : setFor(RANGED, rangedSpecWeapon, true)) : null;
    const mageSpec = magicSpecWeapon ? setFor(MAGIC, magicSpecWeapon) : null;
    // DynamicNhLoadout's tank set: the ranged set, with the staff if its defences are better.
    let tank = ranged ?? melee ?? magic;
    if (ranged && magicWeapon && STAFFS.has(magicWeapon.def?.getWeaponInterface?.()) && !magicWeapon.def?.isDoubleHanded?.()) {
      const defence = (entry) => {
        const b = entry.def?.getBonuses?.() ?? [];
        return (num(b[6]) + num(b[8]) + num(b[9])) / 3;
      };
      if (defence(magicWeapon) > defence(rangedWeapon)) tank = describe(new Map([...ranged.items, [SLOT.WEAPON, magicWeapon.id]]), magicWeapon);
    }
    const speedOf = (weapon) => {
      const own = num(weapon?.def?.getAttackSpeed?.());
      return own > 0 ? own : num(weapon?.def?.getWeaponInterface?.()?.getSpeed?.()) || 4;
    };
    const rangeOf = (weapon) => {
      const byInterface = RANGE_BY_INTERFACE[weapon?.def?.getWeaponInterface?.()?.getName?.() ?? ""];
      return byInterface ?? (num(weapon?.def?.getAttackRange?.()) || 7);
    };
    const inSet = (set, what) => !!set && set.ids.some((id) => named(what, id));
    const rangedFlagWeapon = rangedSpecWeapon?.id ?? rangedWeapon?.id ?? -1;
    const rangedProfileWeapon = rangedWeapon ?? rangedSpecWeapon;
    return {
      magic, ranged, melee, meleeSpec, rangedSpec, mageSpec, tank,
      meleeSpecial: meleeSpecWeapon ? { ...specialOf(meleeSpecWeapon.id), weaponId: meleeSpecWeapon.id } : null,
      rangedSpecial: rangedSpecWeapon ? { ...specialOf(rangedSpecWeapon.id), weaponId: rangedSpecWeapon.id } : null,
      mageSpecial: magicSpecWeapon ? { ...specialOf(magicSpecWeapon.id), weaponId: magicSpecWeapon.id } : null,
      prayers: { magic: stylePrayers(player, "magic"), ranged: stylePrayers(player, "ranged"), melee: stylePrayers(player, "melee") },
      rangedSpeed: rangedProfileWeapon ? speedOf(rangedProfileWeapon) - 1 : 0,
      rangedRange: rangedProfileWeapon ? rangeOf(rangedProfileWeapon) : 0,
      rangedSpecRange: rangedSpecWeapon ? rangeOf(rangedSpecWeapon) : 0,
      meleeSpeed: meleeWeapon ? speedOf(meleeWeapon) : num(WeaponInterfaces.UNARMED?.getSpeed?.()) || 4,
      flags: {
        dragonBolts: inSet(ranged, "dragonBolts"),
        opalBolts: inSet(ranged, "opalBolts"),
        diamondBolts: inSet(ranged, "diamondBolts"),
        zaryte: named("zaryte", rangedFlagWeapon),
        ballista: named("ballista", rangedFlagWeapon),
        morrigans: named("morrigans", rangedFlagWeapon),
        knife: named("knife", rangedFlagWeapon),
        darkBow: named("darkBow", rangedFlagWeapon),
        bloodFury: inSet(melee, "bloodFury"),
        dharok: inSet(melee, "dharok"),
        zuriel: inSet(magic, "zuriel"),
      },
    };
  }
  // The loadout is worked out again when the kit changes (switches only move items between hand
  // and bag, so it holds for the fight).
  const gears = new WeakMap();
  function gearOf(player, state = null) {
    const kit = kitOf(player);
    const pvp = state?.pvp ?? null;
    const book = player.getSpellbook?.();
    const bookKey = book === MagicSpellbook.ANCIENT ? "ancient" : book === MagicSpellbook.LUNAR ? "lunar" : "other";
    const key = `${kit.map((entry) => entry.id).sort((a, b) => a - b).join(",")}|${bookKey}|` +
      `${base(player, Skill.PRAYER)}|${base(player, Skill.DEFENCE)}|${pvp?.generatedPrimaryWeaponId ?? ""}|${pvp?.generatedSpecWeaponId ?? ""}`;
    const cached = gears.get(player);
    if (cached?.key === key) return cached.gear;
    const gear = deriveGear(player, kit, state);
    gears.set(player, { key, gear });
    return gear;
  }
  /** Puts a set on: its items from the bag (weapon first, shield last), then empties the slots it
   *  wants empty (a 2h weapon's shield). */
  function equipSet(player, set, state) {
    if (!set) return false;
    const equipment = player.getEquipment();
    const inventory = player.getInventory();
    const order = [SLOT.WEAPON, ...[...set.items.keys()].filter((slot) => slot !== SLOT.WEAPON && slot !== SLOT.SHIELD), SLOT.SHIELD];
    let changed = false;
    for (const slot of order) {
      const id = set.items.get(slot);
      if (!(id > 0) || num(equipment.get(slot)?.getId?.() ?? -1) === id) continue;
      const from = num(inventory.getSlotForItemId(id) ?? -1);
      if (from < 0) continue;
      EquipPacketListener.equip(player, id, from, Inventory.INTERFACE_ID);
      changed = true;
    }
    for (const [slot, id] of set.items) {
      if (id !== null || num(equipment.get(slot)?.getId?.() ?? -1) <= 0) continue;
      EquipPacketListener.unequip?.(player, slot);
      changed = true;
    }
    if (changed) cache?.invalidatePvpCombatSnapshot?.(state);
    return changed;
  }
  function equipAttackSet(player, set, state) {
    if (!set) return false;
    equipSet(player, set, state);
    const equipment = player.getEquipment();
    return [SLOT.WEAPON, SLOT.AMMO].every((slot) =>
      !set.items.has(slot) || equipment.get(slot)?.getId?.() === set.items.get(slot));
  }
  const pray = (player, prayers) => {
    for (const prayer of prayers) PrayerHandler.activatePrayerPrayerId(player, prayer);
  };
  // The target's worn bonuses, less the ring and ammo (Naton: you can't see them in game).
  function wornBonus(player, index) {
    const items = player.getEquipment().getItems();
    let total = 0;
    for (let slot = 0; slot < items.length; slot++) {
      if (slot === SLOT.RING || slot === SLOT.AMMO) continue;
      const id = num(items[slot]?.getId?.() ?? -1);
      if (id > 0) total += num(bonusesOf(id)[index]);
    }
    return total;
  }

  // Tiles: Naton's rings of tiles at a distance, his walkable test (a straight step from the bot)
  // and the Wilderness test.
  function ring(center, distance) {
    const found = [];
    for (let dx = -distance; dx <= distance; dx++) {
      for (let dy = -distance; dy <= distance; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) === distance) found.push(center.transform(dx, dy));
      }
    }
    return found;
  }
  const wild = new Map();
  let wildCycle = -1;
  function inWilderness(tile) {
    if (!tile) return false;
    if (inFightArea && may(() => inFightArea(tile)) === true) return true;
    const cycle = cycleNow();
    if (cycle !== wildCycle) {
      wildCycle = cycle;
      wild.clear();
    }
    const key = `${tile.getX()},${tile.getY()},${tile.getZ()}`;
    let inside = wild.get(key);
    if (inside === undefined) {
      inside = may(() => (typeof Wilderness.isInLocation === "function" ? Wilderness.isInLocation(tile) : Wilderness.levelAt(tile.getX(), tile.getY()) > 0)) === true;
      wild.set(key, inside);
    }
    return inside;
  }
  const walkable = (player, from, tile) => may(() => RegionManager.canMovestart(from, tile, player.size?.() ?? 1, player.size?.() ?? 1, player.getPrivateArea?.())) === true;
  /** The closest walkable Wilderness tile of `candidates` to the bot, then to the target, ties at random. */
  function closest(player, targetLocation, candidates) {
    const from = player.getLocation();
    let best = null;
    let bestKey = null;
    for (const tile of candidates) {
      if (!walkable(player, from, tile) || !inWilderness(tile)) continue;
      const key = [tiles(tile, from), tiles(tile, targetLocation), Math.random()];
      if (!best || key[0] < bestKey[0] || (key[0] === bestKey[0] && (key[1] < bestKey[1] || (key[1] === bestKey[1] && key[2] < bestKey[2])))) {
        best = tile;
        bestKey = key;
      }
    }
    return best;
  }
  /** Walks to `tile` through tsps's bot navigation (approximation 13); true with a route. */
  function walkTo(player, tile, state) {
    const movement = player.getMovementQueue();
    movement.reset();
    movement.walkToReset();
    if (typeof nav?.requestMovement === "function" && typeof nav?.dispatchMovementRequest === "function") {
      if (nav.requestMovement(player, tile.getX(), tile.getY(), { state, nowMs: Date.now(), basicPather: true, maxRouteSegmentTiles: 16, reason: "naton" })) {
        const request = nav.peekMovementRequest?.(player);
        const result = request ? nav.dispatchMovementRequest(player, request, state) : null;
        if (nav.peekMovementRequest?.(player) === request) nav.clearMovementRequest?.(player);
        if (result?.hasRoute) return true;
      }
    }
    return num(PathFinder.calculateWalkRoute(player, tile.getX(), tile.getY())) > 0;
  }
  // PID: who of the two takes their turn first in tsps's process order (approximation 5).
  let pidCycle = -1;
  let pidOrder = null;
  function hasPidOver(player, target) {
    const cycle = cycleNow();
    if (cycle !== pidCycle) {
      pidCycle = cycle;
      pidOrder = new Map();
      const order = World.playerProcessOrder;
      if (Array.isArray(order)) order.forEach((each, index) => pidOrder.set(each, index));
    }
    const mine = pidOrder.get(player);
    const theirs = pidOrder.get(target);
    if (mine === undefined || theirs === undefined) return num(player.getIndex?.()) < num(target.getIndex?.());
    return mine < theirs;
  }
  // A newly rolled hit's damage after protection, or the already reduced damage from the queue.
  function prayedDamage(hit, victim) {
    const total = num(hit?.getTotalDamage?.());
    if (hit?.bypassesProtectionPrayer?.() === true || hit?.hasAppliedImpactProtection?.() === true) return total;
    const type = hit?.getProtectionType?.() ?? hit?.getCombatType?.();
    if (!prays(victim, protecting(type))) return total;
    const hits = hit?.getHits?.();
    if (!Array.isArray(hits) || hits.length === 0) return Math.floor(total * PRAYER_FACTOR);
    return hits.reduce((sum, each) => sum + Math.floor(num(each?.getDamage?.()) * PRAYER_FACTOR), 0);
  }

  /** NhEnvironment: `agent` (a tsps bot) against `target`. */
  class NhEnv {
    constructor(agent, target, { state = null, params: own = null } = {}) {
      this.agent = agent;
      this.target = target;
      this.state = state;
      this.params = { ...TRAINED, ...params, ...(own ?? {}) };
      this.specialGate = specialGate;
      this.isTargetLunarSpellbook = false;
      this.totalDamageDealt = 0;
      this.totalDamageReceived = 0;
      this.targetAttackedAgent = false;
      this.agentAttackedTarget = false;
      this.tickDamageScale = 0;
      // Approximation 3: the target's HP from the start.
      this.lastTargetHealthPercent = hitpoints(target) / maxHitpoints(target);
      this.lastObsTargetLocation = null;
      this.totalTargetPrayCount = 0;
      this.targetPrayMeleeCount = 0;
      this.targetPrayRangeCount = 0;
      this.targetPrayMagicCount = 0;
      this.targetPrayCorrectCount = 0;
      this.playerPrayMeleeCount = 0;
      this.playerPrayRangeCount = 0;
      this.playerPrayMagicCount = 0;
      this.totalTargetHitCount = 0;
      this.targetHitMeleeCount = 0;
      this.targetHitRangeCount = 0;
      this.targetHitMagicCount = 0;
      this.targetHitCorrectCount = 0;
      this.playerHitMeleeCount = 0;
      this.playerHitRangeCount = 0;
      this.playerHitMagicCount = 0;
      this.recentPlayerAttackStyles = [];
      this.recentPlayerPrayerStyles = [];
      this.recentTargetAttackStyles = [];
      this.recentTargetPrayerStyles = [];
      this.recentTargetPrayerCorrect = [];
      this.recentTargetHitCorrect = [];
      this.targetPrayedCorrect = false;
      this.playerPrayedCorrect = false;
      this.updatedHitsplats = false;
      this.damageDealtScale = 0;
      this.damageReceivedScale = 0;
      // The target's gear stats as last seen attacking with each style (-1: not yet).
      this.targetMagicAccuracy = -1;
      this.targetMagicStrength = -1;
      this.targetRangedAccuracy = -1;
      this.targetRangedStrength = -1;
      this.targetMeleeAccuracy = -1;
      this.targetMeleeStrength = -1;
      this.targetMeleeGearMagicDefence = -1;
      this.targetMeleeGearRangedDefence = -1;
      this.targetMeleeGearMeleeDefence = -1;
      this.targetMagicGearMagicDefence = -1;
      this.targetMagicGearRangedDefence = -1;
      this.targetMagicGearMeleeDefence = -1;
      this.targetRangedGearMagicDefence = -1;
      this.targetRangedGearRangedDefence = -1;
      this.targetRangedGearMeleeDefence = -1;
      // Hits landed since the hitsplats were last read (tsps's combat:damage-apply), or false to
      // read them off the players' tick hitsplats.
      this.splats = { agent: [], target: [] };
      this.splatEvents = false;
      this.seenSplats = new WeakSet();
      this.armedMaul = 0;
      this.memo = { cycle: -1 };
    }

    getAgent() {
      return this.agent;
    }

    getTarget() {
      return this.target;
    }

    gear() {
      return gearOf(this.agent, this.state);
    }

    /** Values worked out once a tick (spells, farcast tiles). */
    tickMemo() {
      const cycle = cycleNow();
      if (this.memo.cycle !== cycle) this.memo = { cycle, spells: new Map(), farcast: new Map() };
      return this.memo;
    }

    onHitCalculated(hit) {
      const attacker = hit.getAttacker?.();
      const victim = hit.getTarget?.();
      const type = hit.getCombatType?.();
      if (attacker === this.target && victim === this.agent) {
        const target = this.target;
        this.targetAttackedAgent = true;
        this.totalTargetHitCount += 1;
        push(this.recentTargetAttackStyles, type);
        if (type === MAGIC) {
          this.targetHitMagicCount += 1;
          this.targetMagicAccuracy = wornBonus(target, 3);
          this.targetMagicStrength = wornBonus(target, 12);
          this.targetMagicGearMagicDefence = wornBonus(target, 8);
          this.targetMagicGearMeleeDefence = wornBonus(target, 6);
          this.targetMagicGearRangedDefence = wornBonus(target, 9);
        } else if (type === RANGED) {
          this.targetHitRangeCount += 1;
          this.targetRangedAccuracy = wornBonus(target, 4);
          this.targetRangedStrength = wornBonus(target, 11);
          this.targetRangedGearMagicDefence = wornBonus(target, 8);
          this.targetRangedGearMeleeDefence = wornBonus(target, 6);
          this.targetRangedGearRangedDefence = wornBonus(target, 9);
        } else if (type === MELEE) {
          this.targetHitMeleeCount += 1;
          // Not for a melee spec weapon, which has lower stats.
          if (wornBonus(target, 10) >= this.targetMeleeStrength) {
            this.targetMeleeAccuracy = wornBonus(target, 1);
            this.targetMeleeStrength = wornBonus(target, 10);
            this.targetMeleeGearMagicDefence = wornBonus(target, 8);
            this.targetMeleeGearMeleeDefence = wornBonus(target, 6);
            this.targetMeleeGearRangedDefence = wornBonus(target, 9);
          }
        }
        if (prays(victim, PrayerHandler.PROTECT_FROM_MAGIC)) {
          this.playerPrayMagicCount += 1;
          push(this.recentPlayerPrayerStyles, MAGIC);
        } else if (prays(victim, PrayerHandler.PROTECT_FROM_MISSILES)) {
          this.playerPrayRangeCount += 1;
          push(this.recentPlayerPrayerStyles, RANGED);
        } else if (prays(victim, PrayerHandler.PROTECT_FROM_MELEE)) {
          this.playerPrayMeleeCount += 1;
          push(this.recentPlayerPrayerStyles, MELEE);
        }
        if (!prays(victim, protecting(type))) {
          this.targetHitCorrectCount += 1;
          push(this.recentTargetHitCorrect, true);
        } else {
          this.playerPrayedCorrect = true;
          push(this.recentTargetHitCorrect, false);
        }
      } else if (attacker === this.agent && victim === this.target) {
        push(this.recentPlayerAttackStyles, type);
        if (type === MAGIC) this.playerHitMagicCount += 1;
        else if (type === RANGED) this.playerHitRangeCount += 1;
        else if (type === MELEE) this.playerHitMeleeCount += 1;
        this.agentAttackedTarget = true;
        this.tickDamageScale = prayedDamage(hit, victim) / maxHitpoints(this.target);
        this.totalTargetPrayCount += 1;
        if (prays(victim, PrayerHandler.PROTECT_FROM_MAGIC)) {
          this.targetPrayMagicCount += 1;
          push(this.recentTargetPrayerStyles, MAGIC);
        } else if (prays(victim, PrayerHandler.PROTECT_FROM_MISSILES)) {
          this.targetPrayRangeCount += 1;
          push(this.recentTargetPrayerStyles, RANGED);
        } else if (prays(victim, PrayerHandler.PROTECT_FROM_MELEE)) {
          this.targetPrayMeleeCount += 1;
          push(this.recentTargetPrayerStyles, MELEE);
        }
        if (prays(victim, protecting(type))) {
          this.targetPrayCorrectCount += 1;
          this.targetPrayedCorrect = true;
          push(this.recentTargetPrayerCorrect, true);
        } else {
          push(this.recentTargetPrayerCorrect, false);
        }
      }
    }

    /** A hit landed on the agent or the target (tsps's combat:damage-apply). */
    noteSplat(player, hit) {
      if (!hit) return;
      this.splatEvents = true;
      if (player === this.agent) this.splats.agent.push(hit);
      if (player === this.target) this.splats.target.push(hit);
    }

    processAction(action, onError = (_part, error) => { throw error; }) {
      if (!Array.isArray(action) || action.length !== HEADS.length) throw new Error(`bad action ${JSON.stringify(action)}`);
      const run = (part, step) => {
        try {
          return step();
        } catch (error) {
          onError(part, error);
        }
      };
      const combat = this.agent.getCombat();
      // Finish a queued spec through native combat. An armed melee switch can be
      // reconsidered if the opponent can no longer be reached.
      const committed = combat.isSpecialAttackQueued?.() === true ||
        (isSpecialOn(this.agent) && combat.getTarget?.() === this.target && (!this.isMeleeEquipped() || this.canMelee()));
      const counter = run("counter", () => this.counterInsteadOfEating(action));
      run("prayer", () => this.handleOverheadPrayer(action[11]));
      run("food", () => this.handlePrimaryFood(counter ? 0 : action[5]));
      run("potion", () => this.handlePotion(action[4], committed ? 0 : action[0]));
      run("karambwan", () => this.handleKarambwan(counter ? 0 : action[6]));
      if (!committed) run("gear", () => this.handleGear(action[8]));
      run("veng", () => this.handleVeng(action[7]));
      if (!committed) {
        run("attack", () => this.handleAttack(action[0], action[1], action[2], action[3]));
        run("movement", () => this.handleMovement(action[9], action[10]));
      }
    }

    getObs() {
      const agent = this.agent;
      const target = this.target;
      const gear = this.gear();
      const b = (value) => (value ? 1 : 0);
      this.lastObsTargetLocation = target.getLocation().clone();
      const obs = [
        b(this.isMeleeEquipped()),
        b(this.isRangedEquipped()),
        b(this.isMageEquipped()),
        b(meleeKindOf(wornId(agent, SLOT.WEAPON)) != null),
        energy(agent),
        b(prays(agent, PrayerHandler.PROTECT_FROM_MELEE)),
        b(prays(agent, PrayerHandler.PROTECT_FROM_MISSILES)),
        b(prays(agent, PrayerHandler.PROTECT_FROM_MAGIC)),
        b(prays(agent, PrayerHandler.SMITE)),
        b(prays(agent, PrayerHandler.REDEMPTION)),
        // 10
        hitpoints(agent) / maxHitpoints(agent),
        this.lastTargetHealthPercent,
        b(wieldingType(target) === MELEE),
        b(wieldingType(target) === RANGED),
        b(wieldingType(target) === MAGIC),
        b(meleeKindOf(wornId(target, SLOT.WEAPON)) != null),
        b(prays(target, PrayerHandler.PROTECT_FROM_MELEE)),
        b(prays(target, PrayerHandler.PROTECT_FROM_MISSILES)),
        b(prays(target, PrayerHandler.PROTECT_FROM_MAGIC)),
        b(prays(target, PrayerHandler.SMITE)),
        // 20
        b(prays(target, PrayerHandler.REDEMPTION)),
        energy(target),
        doses(agent, "ranged"),
        this.combatDoses(),
        doses(agent, "restore"),
        doses(agent, "brew"),
        countWhere(agent, (id) => named("anglerfish", id)),
        countWhere(agent, isKarambwan),
        level(agent, Skill.PRAYER) / Math.max(1, base(agent, Skill.PRAYER)),
        timerTicks(agent, TimerKey.FREEZE),
        // 30
        timerTicks(target, TimerKey.FREEZE),
        timerTicks(agent, TimerKey.FREEZE_IMMUNITY),
        timerTicks(target, TimerKey.FREEZE_IMMUNITY),
        b(this.isInMeleeRange()),
        this.relativeLevel(Skill.STRENGTH),
        this.relativeLevel(Skill.ATTACK),
        this.relativeLevel(Skill.DEFENCE),
        this.relativeLevel(Skill.RANGED),
        this.relativeLevel(Skill.MAGIC),
        attackTicks(agent),
        // 40
        timerTicks(agent, TimerKey.FOOD),
        timerTicks(agent, TimerKey.POTION),
        timerTicks(agent, TimerKey.KARAMBWAN),
        clamp(attackTicksUncapped(agent), -3, 0) + 3,
        attackTicks(target),
        timerTicks(target, TimerKey.FOOD),
        this.pendingDamageOnTargetScale(),
        this.ticksUntilHit(target),
        this.ticksUntilHit(agent),
        b(this.agentAttackedTarget),
        // 50
        b(this.targetAttackedAgent),
        this.tickDamageScale,
        this.hitsplatsOnAgentScale(),
        this.hitsplatsOnTargetScale(),
        b(agent.getCombat().getTarget?.() === target),
        b(agent.getMovementQueue().isMovings?.() === true),
        b(target.getMovementQueue().isMovings?.() === true),
        b(hasPidOver(agent, target)),
        b(this.canCastSpell(CombatSpells.ICE_BARRAGE)),
        b(this.canCastSpell(CombatSpells.BLOOD_BARRAGE)),
        // 60
        Math.min(this.destinationDistanceToTarget(), 7),
        Math.min(this.distanceToDestination(), 7),
        Math.min(tiles(agent.getLocation(), target.getLocation()), 7),
        b(this.playerPrayedCorrect),
        b(this.targetPrayedCorrect),
        Math.min(Math.max((this.totalDamageDealt + 1) / (this.totalDamageReceived + 1), 0.5), 2),
        Math.min(this.totalTargetHitCount / 20, 1),
        share(this.targetHitMeleeCount, this.totalTargetHitCount),
        share(this.targetHitMagicCount, this.totalTargetHitCount),
        share(this.targetHitRangeCount, this.totalTargetHitCount),
        // 70
        share(this.playerHitMeleeCount, this.totalTargetPrayCount),
        share(this.playerHitMagicCount, this.totalTargetPrayCount),
        share(this.playerHitRangeCount, this.totalTargetPrayCount),
        share(this.targetHitCorrectCount, this.totalTargetHitCount),
        Math.min(this.totalTargetPrayCount / 20, 1),
        share(this.targetPrayMagicCount, this.totalTargetPrayCount),
        share(this.targetPrayRangeCount, this.totalTargetPrayCount),
        share(this.targetPrayMeleeCount, this.totalTargetPrayCount),
        share(this.playerPrayMagicCount, this.totalTargetHitCount),
        share(this.playerPrayRangeCount, this.totalTargetHitCount),
        // 80
        share(this.playerPrayMeleeCount, this.totalTargetHitCount),
        share(this.targetPrayCorrectCount, this.totalTargetPrayCount),
        countOf(this.recentTargetAttackStyles, MELEE),
        countOf(this.recentTargetAttackStyles, MAGIC),
        countOf(this.recentTargetAttackStyles, RANGED),
        countOf(this.recentPlayerAttackStyles, MELEE),
        countOf(this.recentPlayerAttackStyles, MAGIC),
        countOf(this.recentPlayerAttackStyles, RANGED),
        countOf(this.recentTargetHitCorrect, true),
        countOf(this.recentTargetPrayerStyles, MAGIC),
        // 90
        countOf(this.recentTargetPrayerStyles, RANGED),
        countOf(this.recentTargetPrayerStyles, MELEE),
        countOf(this.recentPlayerPrayerStyles, MAGIC),
        countOf(this.recentPlayerPrayerStyles, RANGED),
        countOf(this.recentPlayerPrayerStyles, MELEE),
        countOf(this.recentTargetPrayerCorrect, true),
        base(agent, Skill.ATTACK),
        base(agent, Skill.STRENGTH),
        base(agent, Skill.DEFENCE),
        base(agent, Skill.RANGED),
        // 100
        base(agent, Skill.MAGIC),
        base(agent, Skill.PRAYER),
        base(agent, Skill.HITPOINTS),
        b(gear.flags.dragonBolts),
        b(gear.flags.opalBolts),
        b(gear.flags.diamondBolts),
        b(gear.mageSpecial),
        b(gear.rangedSpecial),
        b(gear.mageSpecial),
        b(gear.flags.zaryte),
        // 110
        b(gear.flags.ballista),
        b(gear.flags.morrigans),
        b(gear.flags.knife),
        b(gear.flags.darkBow),
        b(gear.meleeSpecial?.kind === "claws"),
        b(gear.meleeSpecial?.kind === "dds"),
        b(gear.meleeSpecial?.kind === "ags"),
        b(gear.meleeSpecial?.kind === "vls"),
        b(gear.meleeSpecial?.kind === "statius"),
        b(gear.meleeSpecial?.kind === "ancientGodsword"),
        // 120
        b(gear.meleeSpecial?.kind === "gmaul"),
        b(gear.flags.bloodFury),
        b(gear.flags.dharok),
        b(gear.flags.zuriel),
        this.gearBonus("magic", 3),
        this.gearBonus("magic", 12),
        this.gearBonus("ranged", 4),
        this.gearBonus("ranged", 11),
        gear.rangedSpeed,
        gear.rangedRange,
        // 130
        this.gearBonus("melee", 1),
        this.gearBonus("melee", 10),
        gear.meleeSpeed,
        this.gearBonus("magic", 9),
        this.gearBonus("magic", 8),
        this.gearBonus("magic", 6),
        this.gearBonus("ranged", 9),
        this.gearBonus("ranged", 8),
        this.gearBonus("ranged", 6),
        this.gearBonus("melee", 9),
        // 140
        this.gearBonus("melee", 8),
        this.gearBonus("melee", 6),
        wornBonus(target, 9),
        wornBonus(target, 8),
        wornBonus(target, 6),
        this.lastSeen(this.targetMagicAccuracy, "magic", 3),
        this.lastSeen(this.targetMagicStrength, "magic", 12),
        this.lastSeen(this.targetRangedAccuracy, "ranged", 4),
        this.lastSeen(this.targetRangedStrength, "ranged", 11),
        this.lastSeen(this.targetMeleeAccuracy, "melee", 1),
        // 150
        this.lastSeen(this.targetMeleeStrength, "melee", 10),
        this.lastSeen(this.targetMagicGearRangedDefence, "magic", 9),
        this.lastSeen(this.targetMagicGearMagicDefence, "magic", 8),
        this.lastSeen(this.targetMagicGearMeleeDefence, "magic", 6),
        this.lastSeen(this.targetRangedGearRangedDefence, "ranged", 9),
        this.lastSeen(this.targetRangedGearMagicDefence, "ranged", 8),
        this.lastSeen(this.targetRangedGearMeleeDefence, "ranged", 6),
        this.lastSeen(this.targetMeleeGearRangedDefence, "melee", 9),
        this.lastSeen(this.targetMeleeGearMagicDefence, "melee", 8),
        this.lastSeen(this.targetMeleeGearMeleeDefence, "melee", 6),
        // 160
        b(this.isLms()),
        b(this.isPvpArena()),
        b(agent.hasVengeanceReturn?.() === true),
        b(target.hasVengeanceReturn?.() === true),
        b(lunar(agent)),
        b(this.isTargetLunarSpellbook),
        vengeanceTicks(agent),
        vengeanceTicks(target),
        b(this.isBloodAttackAvailable()),
        b(this.isIceAttackAvailable()),
        // 170
        b(this.isMageSpecAttackAvailable()),
        b(this.isRangedAttackAvailable()),
        b(this.isRangedSpecAttackAvailable()),
        b(this.isMeleeAttackAvailable()),
        b(this.isMeleeSpecAttackAvailable()),
        b(this.isAnglerfish()),
      ];
      return obs.map((value) => (Number.isFinite(value) ? value : 0));
    }

    getActionMasks() {
      const canMoveAction = this.canMoveAction();
      const prayerAvailable = this.isProtectedPrayerActionAvailable();
      // The specials, held on a healthy target (approximation 16).
      const gear = this.gear();
      const meleeSpec = this.isMeleeSpecAttackAvailable() && this.specialAllowed(gear.meleeSpecial, gear.meleeSpec);
      const rangedSpec = this.isRangedSpecAttackAvailable() && this.specialAllowed(gear.rangedSpecial, gear.rangedSpec);
      const mageSpec = this.isMageSpecAttackAvailable() && this.specialAllowed(gear.mageSpecial, gear.mageSpec);
      return [
        [
          !this.canAttack(),
          this.isBloodAttackAvailable() || this.isIceAttackAvailable() || mageSpec,
          this.isRangedAttackAvailable() || rangedSpec,
          this.isMeleeAttackAvailable() || meleeSpec,
        ],
        [true, this.isMeleeAttackAvailable(), meleeSpec],
        [true, this.isRangedAttackAvailable(), rangedSpec],
        [true, this.isIceAttackAvailable(), this.isBloodAttackAvailable(), mageSpec],
        [
          true,
          this.canUsePotion("brew") && this.canUseBrewBoost(),
          this.canUsePotion("restore") && this.canRestoreStats(),
          this.canUsePotion("combat") && this.canBoostCombatSkills(),
          this.canUsePotion("ranged") && this.canBoostRanged(),
        ],
        [true, this.canEatFood()],
        [true, this.canEatKarambwan()],
        [true, vengeanceTicks(this.agent) === 0 && lunar(this.agent)],
        [true, attackTicks(this.target) <= 0],
        [
          true,
          canMoveAction && this.canMoveAdjacentToTarget(),
          canMoveAction && this.canMoveUnderTarget(),
          canMoveAction && [2, 3, 4, 5, 6].some((distance) => this.canMoveToFarcastTile(distance)),
          canMoveAction && this.canMoveDiagonalToTarget(),
        ],
        [true, ...[2, 3, 4, 5, 6, 7].map((distance) => this.canMoveToFarcastTile(distance))],
        [
          false,
          prayerAvailable && !this.isTargetLunarSpellbook,
          prayerAvailable,
          prayerAvailable && this.isMeleeRangePossible(),
          this.isSmiteAvailable(),
          this.isRedemptionAvailable(),
        ],
      ];
    }

    onTickStart() {
      // tsps swaps PID itself (approximation 5).
    }

    onTickProcessed() {
      if (this.target.hasVengeanceReturn?.() === true) this.isTargetLunarSpellbook = true;
      // Prayer doesn't drain in LMS.
      if (this.isLms()) may(() => this.agent.getSkillManager().setCurrentLevel(Skill.PRAYER, base(this.agent, Skill.PRAYER), true));
    }

    onTickEnd() {
      this.tryUpdateHitsplats();
      this.updatedHitsplats = false;
      this.damageReceivedScale = 0;
      this.damageDealtScale = 0;
      this.agentAttackedTarget = false;
      this.targetAttackedAgent = false;
      this.tickDamageScale = 0;
      this.playerPrayedCorrect = false;
      this.targetPrayedCorrect = false;
    }

    // Observations.
    isMeleeEquipped() {
      return !this.isRangedEquipped() && !this.isMageEquipped();
    }

    isRangedEquipped() {
      return wieldingType(this.agent) === RANGED;
    }

    isMageEquipped() {
      return wieldingType(this.agent) === MAGIC;
    }

    combatDoses() {
      return doses(this.agent, "combat") + Math.min(doses(this.agent, "attack"), doses(this.agent, "strength"));
    }

    isInMeleeRange() {
      const at = this.agent.getLocation();
      const there = this.target.getLocation();
      return tiles(at, there) === 1 && !(Math.abs(at.getX() - there.getX()) === 1 && Math.abs(at.getY() - there.getY()) === 1);
    }

    relativeLevel(skill) {
      const max = base(this.agent, skill);
      let cap = max;
      if (skill === Skill.ATTACK || skill === Skill.STRENGTH || skill === Skill.DEFENCE) cap = max + Math.floor(max * 0.15) + 5;
      else if (skill === Skill.RANGED) cap = max + Math.floor(max * 0.1) + 4;
      return level(this.agent, skill) / Math.max(1, cap);
    }

    pendingDamageOnTargetScale() {
      const queue = this.target.getCombat().getHitQueue();
      let damage = 0;
      for (const entry of Array.isArray(queue.pendingHits) ? queue.pendingHits : []) damage += prayedDamage(entry?.hit, this.target);
      for (const splat of Array.isArray(queue.pendingDamage) ? queue.pendingDamage : []) damage += num(splat?.getDamage?.());
      return damage / maxHitpoints(this.target);
    }

    // -1 with nothing on its way, 0 when it lands on the next tick, and so on.
    ticksUntilHit(player) {
      const queue = player.getCombat().getHitQueue();
      if (!Array.isArray(queue.pendingHits) || !Array.isArray(queue.pendingDamage)) return queue.hasPendingWork?.() ? 0 : -1;
      if (queue.pendingDamage.length > 0) return 0;
      const first = queue.pendingHits[0];
      if (!first) return -1;
      return Math.max(num(first.revealCycle) - cycleNow() - 1, 0);
    }

    hitsplatsOnAgentScale() {
      this.tryUpdateHitsplats();
      return this.damageReceivedScale;
    }

    hitsplatsOnTargetScale() {
      this.tryUpdateHitsplats();
      return this.damageDealtScale;
    }

    /** The damage landed on each side since the last read: tsps's hit events, else this tick's
     *  hitsplats (each counted once). A hitsplat on the target tells its HP. */
    tryUpdateHitsplats() {
      if (this.updatedHitsplats) return;
      const read = (player, list) => {
        if (!this.splatEvents) {
          list.length = 0;
          for (const hit of player.getTickHits?.() ?? []) {
            if (this.seenSplats.has(hit)) continue;
            this.seenSplats.add(hit);
            list.push(hit);
          }
        }
        const landed = list.length;
        const damage = list.reduce((sum, hit) => sum + num(hit?.getDamage?.()), 0);
        list.length = 0;
        return { landed, damage };
      };
      const onAgent = read(this.agent, this.splats.agent);
      const scale = onAgent.damage / maxHitpoints(this.agent);
      this.totalDamageReceived += scale;
      this.damageReceivedScale = scale;
      const onTarget = read(this.target, this.splats.target);
      if (onTarget.landed > 0) this.lastTargetHealthPercent = hitpoints(this.target) / maxHitpoints(this.target);
      const targetScale = onTarget.damage / maxHitpoints(this.target);
      this.totalDamageDealt += targetScale;
      this.damageDealtScale = targetScale;
      this.updatedHitsplats = true;
    }

    destinationDistanceToTarget() {
      const destination = this.agent.getMovementQueue().getDestination?.() ?? null;
      return tiles(this.target.getLocation(), destination ?? this.agent.getLocation());
    }

    distanceToDestination() {
      const destination = this.agent.getMovementQueue().getDestination?.() ?? null;
      return destination ? tiles(this.agent.getLocation(), destination) : 0;
    }

    gearBonus(style, index) {
      return this.gear()[style]?.bonus[index] ?? 0;
    }

    lastSeen(value, style, index) {
      return value !== -1 ? value : this.gearBonus(style, index);
    }

    isLms() {
      return this.params.fightType === "LMS";
    }

    isPvpArena() {
      return this.params.fightType === "PVP_ARENA";
    }

    isAnglerfish() {
      const slot = primaryFood(this.agent);
      return slot >= 0 && named("anglerfish", inventoryOf(this.agent)[slot]?.getId?.());
    }

    // Spells: the bot's spellbook, Magic level and runes (approximation 8).
    canCastSpell(spell) {
      if (!spell) return false;
      const memo = this.tickMemo().spells;
      let can = memo.get(spell);
      if (can === undefined) {
        const agent = this.agent;
        can = agent.getSpellbook?.() === spell.getSpellbook?.() && level(agent, Skill.MAGIC) >= num(spell.levelRequired?.()) &&
          may(() => agent.getInventory().containsAllItem(spell.itemsToConsume(agent)) && agent.getEquipment().containsAllItem(spell.equipmentRequired(agent) ?? [])) !== false;
        memo.set(spell, can);
      }
      return can;
    }

    // Masks.
    canAttack() {
      return attackTicks(this.agent) === 0;
    }

    isAttackAvailable() {
      return !(this.params.onlySwitchGearWhenAttackSoon && !this.canAttack());
    }

    canEquipTwoHandedWeapon() {
      return !this.agent.getInventory().isFull() || wornId(this.agent, SLOT.SHIELD) <= 0;
    }

    canMove() {
      return timerTicks(this.agent, TimerKey.FREEZE) === 0;
    }

    canMelee() {
      return this.isInMeleeRange() || this.canMove();
    }

    isIceAttackAvailable() {
      if (lunar(this.agent) || !this.gear().magic) return false;
      return this.isAttackAvailable() && ICE_SPELLS.some((spell) => this.canCastSpell(spell));
    }

    isBloodAttackAvailable() {
      if (lunar(this.agent) || !this.gear().magic) return false;
      return hitpoints(this.agent) < maxHitpoints(this.agent) && this.isAttackAvailable() && BLOOD_SPELLS.some((spell) => this.canCastSpell(spell));
    }

    isMageSpecAttackAvailable() {
      const special = this.gear().mageSpecial;
      return this.isAttackAvailable() && !!special && affordable(this.agent, special);
    }

    isRangedAttackAvailable() {
      const ranged = this.gear().ranged;
      return this.isAttackAvailable() && !!ranged && (!ranged.twoHanded || this.canEquipTwoHandedWeapon());
    }

    isRangedSpecAttackAvailable() {
      const gear = this.gear();
      if (!this.isAttackAvailable() || !gear.rangedSpec || !gear.rangedSpecial) return false;
      if (gear.rangedSpec?.twoHanded && !this.canEquipTwoHandedWeapon()) return false;
      return affordable(this.agent, gear.rangedSpecial);
    }

    isMeleeAttackAvailable() {
      const melee = this.gear().melee;
      return this.isAttackAvailable() && !!melee && this.canMelee() && (!melee.twoHanded || this.canEquipTwoHandedWeapon());
    }

    isGraniteMaulAttackAvailable() {
      const special = this.gear().meleeSpecial;
      return special?.kind === "gmaul" && affordable(this.agent, special);
    }

    isMeleeSpecAttackAvailable() {
      const gear = this.gear();
      if (!this.isGraniteMaulAttackAvailable() && !this.isAttackAvailable()) return false;
      if (!gear.meleeSpec || !gear.meleeSpecial) return false;
      return this.canMelee() && (!gear.meleeSpec.twoHanded || this.canEquipTwoHandedWeapon()) && affordable(this.agent, gear.meleeSpecial);
    }

    /** A special goes on a target above specialGate.healthyAbove of its HP only when it can KO:
     *  specialGate.plausible x its max hit with its set on reaches the target's HP. */
    specialAllowed(entry, set) {
      const gate = this.specialGate;
      if (!gate || !entry) return true;
      const hp = hitpoints(this.target);
      if (hp / maxHitpoints(this.target) <= num(gate.healthyAbove ?? 0.6)) return true;
      return num(gate.plausible ?? 0.75) * specialMax(this.agent, entry, set) >= hp;
    }

    counterInsteadOfEating(action) {
      if (!riskTaking || (!action[5] && !action[6]) || !this.canAttack() ||
          timerTicks(this.agent, TimerKey.STUN) > 0) return false;
      const hp = hitpoints(this.agent);
      const ratio = hp / maxHitpoints(this.agent);
      if (ratio <= riskTaking.criticalBelow || ratio > riskTaking.tryBelow ||
          (this.agent.getHitpointsAfterPendingDamage?.() ?? hp) <= 0 || this.target.hasVengeanceReturn?.()) return false;
      const gear = this.gear();
      let entry;
      let set;
      let prayer;
      let range;
      if (action[0] === 1 && action[3] === 3 && this.isMageSpecAttackAvailable()) {
        entry = gear.mageSpecial;
        set = gear.mageSpec;
        prayer = PrayerHandler.PROTECT_FROM_MAGIC;
        range = 10;
      } else if (action[0] === 2 && action[2] === 2 && this.isRangedSpecAttackAvailable()) {
        entry = gear.rangedSpecial;
        set = gear.rangedSpec;
        prayer = PrayerHandler.PROTECT_FROM_MISSILES;
        range = gear.rangedSpecRange;
      } else if (action[0] === 3 && action[1] === 2 && this.isInMeleeRange() && this.isMeleeSpecAttackAvailable()) {
        entry = gear.meleeSpecial;
        set = gear.meleeSpec;
        prayer = PrayerHandler.PROTECT_FROM_MELEE;
        range = 1;
      }
      if (!entry || !set || prays(this.target, prayer) ||
          tiles(this.agent.getLocation(), this.target.getLocation()) > range ||
          api.core?.CombatRange?.canReach(this.agent, { type: () => entry.type, attackDistance: () => range }, this.target) === false) return false;
      const max = specialMax(this.agent, entry, set);
      return Number.isFinite(max) && 0.75 * max >= hitpoints(this.target) && random() < riskTaking.chance;
    }

    isProtectedPrayerActionAvailable() {
      if (this.params.onlySwitchPrayerWhenAboutToAttack && attackTicks(this.target) > 0) return false;
      return level(this.agent, Skill.PRAYER) > 0;
    }

    isMeleeRangePossible() {
      return this.canMove() || timerTicks(this.target, TimerKey.FREEZE) === 0 || this.isInMeleeRange();
    }

    isSmiteAvailable() {
      if (!this.params.allowSmite || this.isLms() || attackTicks(this.agent) > 0) return false;
      return level(this.agent, Skill.PRAYER) > 0;
    }

    isRedemptionAvailable() {
      if (!this.params.allowRedemption || this.isLms()) return false;
      // Not while there's food (the Java counts anglerfish, karambwans and brews).
      if (countWhere(this.agent, (id) => named("anglerfish", id)) > 0 || countWhere(this.agent, isKarambwan) > 0 || doses(this.agent, "brew") > 0) return false;
      // Only with a hit on its way or the target able to attack.
      if (this.ticksUntilHit(this.agent) < 0 && attackTicks(this.target) > 0) return false;
      return level(this.agent, Skill.PRAYER) > 0;
    }

    canUsePotion(kind) {
      if (timerTicks(this.agent, TimerKey.POTION) > 0) return false;
      if (kind === "combat") return carries(this.agent, "combat") || carries(this.agent, "attack") || carries(this.agent, "strength");
      return carries(this.agent, kind);
    }

    canRestoreStats() {
      return [Skill.ATTACK, Skill.DEFENCE, Skill.STRENGTH, Skill.RANGED, Skill.MAGIC, Skill.PRAYER].some((skill) => level(this.agent, skill) < base(this.agent, skill));
    }

    maxCombatBoost(skill) {
      return Math.floor(base(this.agent, skill) * 0.15) + 5 + base(this.agent, skill);
    }

    // The skills the carried combat potions boost (approximation 7).
    combatPotionSkills() {
      if (carries(this.agent, "combat")) return [Skill.ATTACK, Skill.DEFENCE, Skill.STRENGTH];
      // ATTACK is skill 0: only absent potions should be removed.
      return [carries(this.agent, "attack") ? Skill.ATTACK : null, carries(this.agent, "strength") ? Skill.STRENGTH : null].filter((skill) => skill != null);
    }

    canBoostCombatSkills() {
      // +1, so it doesn't re-pot at a single level of boost.
      return this.combatPotionSkills().some((skill) => this.maxCombatBoost(skill) > level(this.agent, skill) + 1);
    }

    canUseBrewBoost() {
      const defence = level(this.agent, Skill.DEFENCE);
      const maxDefence = base(this.agent, Skill.DEFENCE);
      if (defence < maxDefence + Math.floor(2 + 0.2 * maxDefence) - 1) return true;
      // No need to brew at 100+ HP.
      return hitpoints(this.agent) <= maxHitpoints(this.agent);
    }

    canBoostRanged() {
      const max = Math.floor(base(this.agent, Skill.RANGED) * 0.1) + 4 + base(this.agent, Skill.RANGED);
      return max > level(this.agent, Skill.RANGED) + 1;
    }

    canEatFood() {
      if (timerTicks(this.agent, TimerKey.FOOD) > 0) return false;
      const slot = primaryFood(this.agent);
      if (slot < 0) return false;
      // Anglerfish heal over the max (not at 100+ though).
      if (named("anglerfish", inventoryOf(this.agent)[slot]?.getId?.())) return hitpoints(this.agent) <= maxHitpoints(this.agent);
      return hitpoints(this.agent) < maxHitpoints(this.agent);
    }

    canEatKarambwan() {
      if (timerTicks(this.agent, TimerKey.KARAMBWAN) > 0) return false;
      return karambwanSlot(this.agent) >= 0 && hitpoints(this.agent) < maxHitpoints(this.agent);
    }

    canMoveAction() {
      // No step on a tick the bot can attack.
      if (!this.params.allowMovingIfCanAttack && attackTicks(this.agent) === 0) return false;
      return this.canMove();
    }

    canMoveAdjacentToTarget() {
      const tile = this.closestAdjacentTile(this.lastObsTargetLocation);
      return !!tile && !sameTile(this.agent.getLocation(), tile);
    }

    canMoveUnderTarget() {
      return timerTicks(this.target, TimerKey.FREEZE) > 0 && !sameTile(this.agent.getLocation(), this.lastObsTargetLocation);
    }

    canMoveToFarcastTile(distance) {
      const tile = this.nearbyFarcastTile(this.lastObsTargetLocation, distance);
      return !!tile && !sameTile(tile, this.agent.getLocation());
    }

    canMoveDiagonalToTarget() {
      const tile = this.closestDiagonalTile(this.lastObsTargetLocation);
      return !!tile && !sameTile(this.agent.getLocation(), tile);
    }

    nearbyFarcastTile(targetLocation, distance) {
      if (!targetLocation) return null;
      // The masks ask for each distance more than once a tick: worked out once.
      const memo = this.tickMemo().farcast;
      const key = `${targetLocation.getX()},${targetLocation.getY()},${distance}`;
      if (!memo.has(key)) memo.set(key, closest(this.agent, targetLocation, ring(targetLocation, Math.min(distance, 10))));
      return memo.get(key);
    }

    closestAdjacentTile(targetLocation) {
      if (!targetLocation) return null;
      return closest(this.agent, targetLocation, [[0, 1], [1, 0], [0, -1], [-1, 0]].map(([dx, dy]) => targetLocation.transform(dx, dy)));
    }

    closestDiagonalTile(targetLocation) {
      if (!targetLocation) return null;
      return closest(this.agent, targetLocation, [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([dx, dy]) => targetLocation.transform(dx, dy)));
    }

    // Actions.
    handleOverheadPrayer(action) {
      const prayer = OVERHEADS[action];
      if (prayer != null) PrayerHandler.activatePrayerPrayerId(this.agent, prayer);
    }

    handlePrimaryFood(action) {
      if (action === 1) consume(this.agent, primaryFood(this.agent));
    }

    handleKarambwan(action) {
      if (action === 1) consume(this.agent, karambwanSlot(this.agent));
    }

    handlePotion(action, attackType) {
      const kind = [null, "brew", "restore", "combat", "ranged"][action] ?? null;
      if (kind) {
        consume(this.agent, potionSlot(this.agent, kind === "combat" ? this.combatPotionKind() : kind));
        return;
      }
      const agent = this.agent;
      if (!rangedBoosts || rangedBoosts.off || attackType !== 2 || this.state?.pvp?.preferredCombatStyle !== "hybrid" ||
          !this.canAttack() || hitpoints(agent) < maxHitpoints(agent) * rangedBoosts.safeAbove ||
          timerTicks(agent, TimerKey.FOOD) > 0 || timerTicks(agent, TimerKey.STUN) > 0) return;
      const ranged = level(agent, Skill.RANGED);
      const unboosted = base(agent, Skill.RANGED);
      // Use a restore first if brews drained Ranged. A small fade is worth keeping the dose.
      if (ranged < unboosted - rangedBoosts.drainedBy && this.canUsePotion("restore")) {
        consume(agent, potionSlot(agent, "restore"));
      } else if (ranged <= unboosted + rangedBoosts.fadedAt && this.canUsePotion("ranged")) {
        consume(agent, potionSlot(agent, "ranged"));
      }
    }

    // A super combat, else the super attack or strength whose skill is furthest below its boost.
    combatPotionKind() {
      if (carries(this.agent, "combat")) return "combat";
      const gap = (skill) => this.maxCombatBoost(skill) - level(this.agent, skill);
      const options = [["attack", Skill.ATTACK], ["strength", Skill.STRENGTH]].filter(([kind]) => carries(this.agent, kind));
      options.sort((a, b) => gap(b[1]) - gap(a[1]));
      return options[0]?.[0] ?? "combat";
    }

    handleGear(action) {
      if (action !== 1) return;
      const gear = this.gear();
      equipSet(this.agent, gear.tank, this.state);
      // The Java prays its mage prayers with the tank set.
      if (level(this.agent, Skill.PRAYER) > 0) pray(this.agent, gear.prayers.magic);
    }

    handleVeng(action) {
      if (action === 1) EffectSpells.handleSpell(this.agent, EffectSpells.VENGEANCE.spellId());
    }

    handleAttack(attackType, meleeType, rangedType, mageType) {
      const agent = this.agent;
      const combat = agent.getCombat();
      const gear = this.gear();
      const prayerUp = level(agent, Skill.PRAYER) > 0;
      if (attackType === 1) {
        if (mageType < 1 || mageType > 3) return;
        if (!equipAttackSet(agent, mageType === 3 ? gear.mageSpec : gear.magic, this.state)) return;
        if (prayerUp) pray(agent, gear.prayers.magic);
        if (mageType === 3) {
          combat.setCastSpell(null);
          combat.setAutocastSpell?.(null);
          specialOn(agent);
        } else {
          const spells = mageType === 1 ? ICE_SPELLS : BLOOD_SPELLS;
          // Food/potion/gear heads run first and can change spell eligibility within this tick.
          // Recheck our own current stats and supplies, rather than using the observation cache.
          this.tickMemo().spells.clear();
          const spell = spells.find((candidate) => this.canCastSpell(candidate));
          if (!spell) return;
          combat.setCastSpell(spell);
          specialOff(agent);
        }
      } else if (attackType === 2) {
        if (rangedType < 1 || rangedType > 2) return;
        if (!equipAttackSet(agent, rangedType === 2 ? gear.rangedSpec : gear.ranged, this.state)) return;
        combat.setCastSpell(null);
        combat.setAutocastSpell?.(null);
        cache?.useRapidAttackStyle?.(agent);
        if (prayerUp) pray(agent, gear.prayers.ranged);
        if (rangedType === 1) specialOff(agent);
        else specialOn(agent);
      } else if (attackType === 3) {
        if (meleeType < 1 || meleeType > 2 ||
            !equipAttackSet(agent, meleeType === 2 ? gear.meleeSpec : gear.melee, this.state)) return;
        if (prayerUp) pray(agent, gear.prayers.melee);
        combat.setCastSpell(null);
        combat.setAutocastSpell?.(null);
        if (meleeType === 1) specialOff(agent);
        else if (gear.meleeSpecial?.kind === "gmaul") this.maulSpecials();
        else specialOn(agent);
      } else {
        return;
      }
      combat.attack(this.target);
    }

    /** Naton spends all the maul's specials at once; tsps swings each on activation in reach
     *  (approximation 10), so the combat target goes first. */
    maulSpecials() {
      const agent = this.agent;
      const special = this.gear().meleeSpecial;
      agent.getCombat().attack(this.target);
      const drain = Math.max(1, special.drain);
      let swung = 0;
      for (let left = Math.floor(energy(agent) / drain); left > 0; left--) {
        if (isSpecialOn(agent)) break;
        const before = energy(agent);
        CombatSpecial.activate(agent);
        if (energy(agent) >= before) break;
        swung++;
      }
      if (swung === 0 && !isSpecialOn(agent) && affordable(agent, special)) {
        agent.setSpecialActivated(true);
        may(() => CombatSpecial.updateBar?.(agent));
        this.armedMaul = 3;
      }
    }

    /** An armed maul out of reach goes once the bot stands next to the target. */
    fireArmedMaul() {
      if (this.armedMaul <= 0) return;
      this.armedMaul -= 1;
      const agent = this.agent;
      const special = this.gear().meleeSpecial;
      if (!isSpecialOn(agent) || special?.kind !== "gmaul" || wornId(agent, SLOT.WEAPON) !== special.weaponId) {
        this.armedMaul = 0;
        return;
      }
      if (!this.isInMeleeRange()) return;
      agent.setSpecialActivated(false);
      const before = energy(agent);
      CombatSpecial.activate(agent);
      if (energy(agent) < before) this.armedMaul = 0;
      else if (!isSpecialOn(agent)) agent.setSpecialActivated(true);
    }

    handleMovement(action, farcastAction) {
      // A no-op where the bot already stands.
      if (!this.lastObsTargetLocation || action === 0) return;
      let destination;
      let skipIfAtDestination = true;
      if (action === 1) destination = this.closestAdjacentTile(this.lastObsTargetLocation);
      else if (action === 2) {
        destination = this.lastObsTargetLocation;
        skipIfAtDestination = false;
      } else if (action === 3) destination = this.nearbyFarcastTile(this.lastObsTargetLocation, farcastAction + 1);
      else if (action === 4) destination = this.closestDiagonalTile(this.lastObsTargetLocation);
      if (!destination || (skipIfAtDestination && sameTile(this.agent.getLocation(), destination))) return;
      walkTo(this.agent, destination, this.state);
    }
  }

  // The model server's client: one socket, requests answered in the order sent.
  function createClient() {
    let socket = null;
    let connected = false;
    let buffer = "";
    let retryAt = 0;
    let failures = 0;
    let wasUp = null;
    const waiting = [];
    const stats = { sent: 0, answered: 0, lost: 0, late: 0, connects: 0 };
    const settle = (entry, response) => {
      entry.done = true;
      entry.response = response;
      if (entry.cancelled && response) stats.late++;
      may(() => entry.onDone?.(response));
    };
    function down(reason) {
      const old = socket;
      socket = null;
      connected = false;
      buffer = "";
      may(() => old?.destroy());
      while (waiting.length > 0) {
        stats.lost++;
        settle(waiting.shift(), null);
      }
      failures++;
      retryAt = Date.now() + Math.min(RETRY_MS[1], RETRY_MS[0] * 2 ** Math.min(failures - 1, 4));
      // Quietly: one line when it goes, none for each retry.
      if (wasUp !== false) {
        wasUp = false;
        console.info(`[tsps-population] Naton's model server ${host}:${port} is down (${reason}); its bots wait, retrying now and then`);
        onEvent("serverDown", { reason });
      }
    }
    function connect() {
      const own = net.createConnection({ host, port });
      socket = own;
      own.setEncoding("utf8");
      own.setNoDelay(true);
      own.setTimeout(3000);
      own.unref?.();
      own.on("connect", () => {
        if (socket !== own) return;
        connected = true;
        failures = 0;
        stats.connects++;
        own.setTimeout(0);
        if (wasUp !== true) {
          wasUp = true;
          console.info(`[tsps-population] Naton's model server ${host}:${port} is up`);
          onEvent("serverUp", {});
        }
      });
      own.on("timeout", () => {
        if (socket === own && !connected) down("timeout");
      });
      own.on("data", (chunk) => {
        if (socket !== own) return;
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          const entry = waiting.shift();
          if (!entry) continue;
          let response = null;
          try {
            response = JSON.parse(line);
          } catch {
            // an answer that isn't JSON fails its request
          }
          stats.answered++;
          settle(entry, response);
        }
      });
      own.on("error", (error) => {
        if (socket === own) down(error?.code ?? error?.message ?? "error");
      });
      own.on("close", () => {
        if (socket === own) down("closed");
      });
    }
    /** Sends a request; its entry ({ done, response, cancelled }) fills in when answered, or null
     *  while the server is down. */
    function send(payload, onDone = null) {
      const now = Date.now();
      if (socket && waiting.length > 0 && now - waiting[0].sentAt > STALL_MS) down("stalled");
      if (!socket) {
        if (now < retryAt) return null;
        connect();
      }
      const entry = { done: false, response: null, cancelled: false, sentAt: now, onDone };
      try {
        socket.write(`${JSON.stringify(payload)}\n`);
      } catch (error) {
        down(error?.message ?? "write failed");
        return null;
      }
      waiting.push(entry);
      stats.sent++;
      return entry;
    }
    /** One request as a promise of its answer (null: none), for checks. */
    const ask = (payload, timeoutMs = 3000) => new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), timeoutMs);
      const entry = send(payload, (response) => {
        clearTimeout(timer);
        resolve(response);
      });
      if (!entry) {
        clearTimeout(timer);
        resolve(null);
      }
    });
    function close() {
      const old = socket;
      socket = null;
      connected = false;
      may(() => old?.destroy());
      while (waiting.length > 0) settle(waiting.shift(), null);
    }
    return { send, ask, close, isUp: () => connected, stats };
  }
  // With `brain` (natonModel.js: the policy run in JavaScript) the answers come from it at once, in
  // place of the model server; the rest is the same.
  function createLocalClient() {
    const stats = { sent: 0, answered: 0, lost: 0, late: 0, connects: 0 };
    function send(payload, onDone = null) {
      stats.sent++;
      let response = null;
      try {
        response = brain.predict(payload.obs[0], payload.actionMasks, { deterministic: payload.deterministic, random });
        stats.answered++;
      } catch (error) {
        stats.lost++;
        console.warn(`[tsps-population] Naton's model failed: ${error?.message ?? error}`);
      }
      const entry = { done: true, response, cancelled: false, sentAt: Date.now(), onDone };
      may(() => onDone?.(response));
      return entry;
    }
    return { send, ask: (payload) => Promise.resolve(send(payload).response), close() {}, isUp: () => true, stats };
  }
  const client = brain ? createLocalClient() : createClient();

  // The controller: each enrolled bot's fight with AgentAdapter's timing.
  const agents = new Map();
  // Every player an env watches (its bot and target), for the hit events.
  const watchers = new Map();
  const totals = { fights: 0, requests: 0, answered: 0, applied: 0, missed: 0, failed: 0, offline: 0, errors: 0 };
  const headCounts = HEAD_SIZES.map((size) => new Array(size).fill(0));
  const errorsByPart = {};
  const timing = { startMs: 0, starts: 0, endMs: 0, ends: 0 };
  let splatEvents = false;

  function fail(part, error) {
    totals.errors++;
    errorsByPart[part] = (errorsByPart[part] ?? 0) + 1;
    if (errorsByPart[part] === 1) console.warn(`[tsps-population] Naton ${part} failed: ${error?.stack ?? error}`);
  }
  function watch(env, on) {
    for (const player of [env.agent, env.target]) {
      let envs = watchers.get(player);
      if (on) {
        if (!envs) watchers.set(player, (envs = new Set()));
        envs.add(env);
      } else if (envs) {
        envs.delete(env);
        if (envs.size === 0) watchers.delete(player);
      }
    }
  }
  const nameOfPlayer = (player) => player?.getUsername?.() ?? "?";

  /** Puts a bot under the model: `target` (else whoever it fights), `state` (tsps's brain state). */
  /** `attention` (0-1): how often the bot acts on the model's answer at all (a lapse skips a tick, as
   *  a player looking away would), so a weaker player isn't a perfect one. */
  function enroll(player, options = {}) {
    const { target = null, state = null, deterministic: own = deterministic, attention = 1 } = options ?? {};
    if (!ok || !player) return false;
    let agent = agents.get(player);
    if (!agent) {
      agent = { player, target: null, state: null, env: null, pending: null, due: false, deterministic: own, attention: 1,
        apart: 0, counts: { fights: 0, applied: 0, missed: 0, failed: 0, lapsed: 0 }, autoRetaliate: player.autoRetaliateReturn?.() };
      agents.set(player, agent);
      // Naton's agents never retaliate by themselves (AgentPlayerBot): every attack is the model's.
      may(() => player.setAutoRetaliate?.(false));
      // Its bots fight in their build's attack styles, as the tactics' do, in a bench's server too (keepUpstreamStyles).
      may(() => cache?.usePvpStyles?.(player));
    }
    // A target given replaces the last one, a null one too: a target kept after the brain had let it go held
    // the model to it (checkAttacker never got to a new attacker), and the bot stood under that one's hits.
    if (options && "target" in options) agent.target = target ?? null;
    if (state) agent.state = state;
    agent.deterministic = own;
    agent.attention = Math.max(0, Math.min(1, Number(attention)));
    return true;
  }
  function endFight(agent, reason) {
    const env = agent.env;
    if (!env) return;
    watch(env, false);
    if (agent.pending) agent.pending.cancelled = true;
    agent.pending = null;
    agent.due = false;
    agent.env = null;
    agent.apart = 0;
    onEvent("fightEnd", { bot: nameOfPlayer(agent.player), target: nameOfPlayer(env.target), reason });
  }
  function unenroll(player) {
    const agent = agents.get(player);
    if (!agent) return false;
    endFight(agent, "unenrolled");
    agents.delete(player);
    if (typeof agent.autoRetaliate === "boolean") may(() => player.setAutoRetaliate?.(agent.autoRetaliate));
    return true;
  }
  /** enroll, for a bot and the target it should fight now. */
  const drive = (player, target, state = null) => enroll(player, { target, state });

  // A fight AgentAdapter would end at once (so one isn't started and ended every tick).
  const over = (player, target, state) => target.isRegistered?.() === false || dying(target) || dying(player) ||
    !inWilderness(target.getLocation()) || !inWilderness(player.getLocation()) || !!state?.pvp?.retreat;
  // AgentAdapter.checkAttacker: a fight starts with the given target, else the attacker, else the
  // bot's own target.
  function checkAttacker(agent) {
    if (agent.env) return;
    const combat = agent.player.getCombat();
    const target = [agent.target, combat.getAttacker?.(), combat.getTarget?.()]
      .find((each) => each?.isPlayer?.() === true && each !== agent.player && !over(agent.player, each, agent.state));
    if (!target) return;
    agent.env = new NhEnv(agent.player, target, { state: agent.state });
    agent.env.splatEvents = splatEvents;
    agent.apart = 0;
    watch(agent.env, true);
    totals.fights++;
    agent.counts.fights++;
    onEvent("fightStart", { bot: nameOfPlayer(agent.player), target: nameOfPlayer(target) });
  }
  // Whether two players fight each other now, either way: one's target or attacker is the other (tsps
  // forgets an attacker 6 s after its last hit).
  function engaged(player, other) {
    const mine = player.getCombat?.();
    const theirs = other?.getCombat?.();
    return mine?.getTarget?.() === other || mine?.getAttacker?.() === other ||
      theirs?.getTarget?.() === player || theirs?.getAttacker?.() === player;
  }
  // Ticks a fight with no target given (the brain after nobody) goes on with the two not fighting each
  // other at all before it's over (8 ticks after the 6 s tsps keeps an attacker: ~11 s without a hit).
  const APART_TICKS = 8;
  // AgentAdapter.isFightComplete, and tsps's retreat (approximation 15), or a new target given; or, with no
  // target given, the two apart for APART_TICKS: a fight kept on with someone who'd gone off to fight
  // another held the bot beside them, switching gear at them and fighting no one.
  const isFightComplete = (agent) => over(agent.player, agent.env.target, agent.state) ||
    (agent.target != null && agent.target !== agent.env.target) || agent.apart >= APART_TICKS;
  // AgentAdapter.handleAction: the answer to last tick's obs, if it's back.
  function handleAction(agent) {
    const pending = agent.pending;
    agent.pending = null;
    if (!pending) return "none";
    const bot = nameOfPlayer(agent.player);
    if (!pending.done) {
      pending.cancelled = true;
      totals.missed++;
      agent.counts.missed++;
      onEvent("missed", { bot });
      return "missed";
    }
    if (agent.attention < 1 && random() >= agent.attention) {
      totals.lapsed = (totals.lapsed ?? 0) + 1;
      agent.counts.lapsed++;
      return "lapsed";
    }
    const action = pending.response?.action;
    if (!Array.isArray(action) || action.length !== HEADS.length || action.some((value, head) => !Number.isInteger(value) || value < 0 || value >= HEAD_SIZES[head])) {
      totals.failed++;
      agent.counts.failed++;
      onEvent("failed", { bot, response: pending.response });
      return "failed";
    }
    totals.answered++;
    agent.env.processAction(action, fail);
    action.forEach((value, head) => headCounts[head][value]++);
    totals.applied++;
    agent.counts.applied++;
    onEvent("action", { bot, action });
    return "applied";
  }
  // AgentAdapter.requestNewAction: this tick's obs and masks to the server.
  function request(agent) {
    const env = agent.env;
    const obs = env.getObs();
    const actionMasks = env.getActionMasks();
    if (obs.length !== OBS_COUNT) throw new Error(`${obs.length} observations, not ${OBS_COUNT}`);
    totals.requests++;
    agent.pending = client.send({ model, obs: [obs], actionMasks, deterministic: agent.deterministic });
    if (!agent.pending) totals.offline++;
  }

  /** The start of a tick for an enrolled bot, before its turn (a Task, as tsps's brain): the answer
   *  to last tick's obs is done now. Returns what happened ("applied", "missed", "idle", ...). */
  function tickStart(player, state = null, target = null) {
    const agent = agents.get(player);
    if (!agent) return "off";
    const started = performance.now();
    try {
      if (state) agent.state = state;
      if (target) agent.target = target;
      if (player.isRegistered?.() === false) {
        unenroll(player);
        return "off";
      }
      agent.env?.onTickStart();
      checkAttacker(agent);
      if (agent.env) agent.apart = agent.target == null && !engaged(agent.player, agent.env.target) ? (agent.apart ?? 0) + 1 : 0;
      if (agent.env && isFightComplete(agent)) endFight(agent, "complete");
      if (!agent.env) return "idle";
      agent.env.state = agent.state;
      try {
        agent.env.fireArmedMaul();
      } catch (error) {
        fail("maul", error);
      }
      const status = handleAction(agent);
      agent.due = true;
      // The model can leave a hybrid at critical HP or miss a visible incoming hit.
      // Keep this reaction available even on ticks when it had no answer or lapsed.
      defend?.(player, agent.env.target, agent.state);
      return status;
    } catch (error) {
      fail("tickStart", error);
      return "error";
    } finally {
      timing.startMs += performance.now() - started;
      timing.starts++;
    }
  }
  /** The end of a tick for an enrolled bot, after every player's turn: its obs go out. */
  function tickEnd(player, state = null) {
    const agent = agents.get(player);
    if (!agent?.env) return false;
    const started = performance.now();
    try {
      if (state) agent.state = state;
      const env = agent.env;
      env.onTickProcessed();
      if (agent.due) {
        agent.due = false;
        request(agent);
      }
      env.onTickEnd();
      return true;
    } catch (error) {
      fail("tickEnd", error);
      return false;
    } finally {
      timing.endMs += performance.now() - started;
      timing.ends++;
    }
  }
  const tickStartAll = () => {
    for (const agent of [...agents.values()]) tickStart(agent.player);
  };
  const tickEndAll = () => {
    for (const agent of [...agents.values()]) tickEnd(agent.player);
  };

  /** A hit calculated (tsps's onPlayerDealtDamage { player, target, hit }, or the PendingHit). */
  function onHitCalculated(event) {
    const hit = event?.hit ?? event;
    const attacker = hit?.getAttacker?.();
    const victim = hit?.getTarget?.();
    if (!attacker || !victim || !victim.isPlayer?.()) return;
    const first = watchers.get(attacker);
    for (const env of first ?? []) {
      try {
        env.onHitCalculated(hit);
      } catch (error) {
        fail("hit", error);
      }
    }
    for (const env of watchers.get(victim) ?? []) {
      if (first?.has(env)) continue;
      try {
        env.onHitCalculated(hit);
      } catch (error) {
        fail("hit", error);
      }
    }
  }
  /** A hit landed (tsps's combat:damage-apply { target, hit }): the hitsplat observations. */
  function onHitApplied(event) {
    const envs = watchers.get(event?.target);
    if (!splatEvents) {
      splatEvents = true;
      for (const agent of agents.values()) if (agent.env) agent.env.splatEvents = true;
    }
    if (!envs) return;
    for (const env of envs) env.noteSplat(event.target, event.hit);
  }

  /** Attaches the hit hooks through tsps's api; with `ticks`, the tick hooks too: tickStart for
   *  every enrolled bot from a per-tick Task (it runs before the players' turns), tickEnd on tsps's
   *  world:tick-end. Says which are on. */
  function install({ ticks = false } = {}) {
    const on = { hitsCalculated: false, hitsLanded: false, tickStart: false, tickEnd: false };
    if (!ok) return on;
    const registry = (globalThis[REGISTRY] ??= {});
    // A reload hands the hooks to the newest module.
    registry.current = controller;
    if (typeof api?.onPlayerDealtDamage === "function") {
      if (!registry.dealtOn) {
        registry.dealtOn = true;
        api.onPlayerDealtDamage((event) => globalThis[REGISTRY].current?.onHitCalculated(event));
      }
      on.hitsCalculated = true;
    }
    if (typeof api?.onCustomEvent === "function") {
      if (!registry.landedOn) {
        registry.landedOn = true;
        api.onCustomEvent("combat:damage-apply", (event) => globalThis[REGISTRY].current?.onHitApplied(event));
      }
      on.hitsLanded = true;
    }
    if (ticks) {
      if (!registry.taskOn) {
        try {
          const { Task } = core("game/task/Task");
          const { TaskManager } = core("game/task/TaskManager");
          class NatonTick extends Task {
            constructor() {
              super(1, "tsps-population-naton", false);
            }
            execute() {
              globalThis[REGISTRY].current?.tickStartAll();
            }
          }
          TaskManager.submit(new NatonTick());
          registry.taskOn = true;
        } catch (error) {
          fail("install", error);
        }
      }
      on.tickStart = registry.taskOn === true;
      registry.tickEnd = () => {
        try {
          registry.current?.tickEndAll();
        } catch (error) {
          console.warn(`[tsps-population] Naton tick end failed: ${error?.stack ?? error}`);
        }
      };
      on.tickEnd = listen(api, registry, "world:tick-end", "tickEnd");
    }
    return on;
  }

  /** What it did: requests, answers, misses, the actions per head, time per bot tick. */
  function summary({ reset = false, byBot = false } = {}) {
    const out = {
      server: client.isUp() ? "up" : "down",
      enrolled: agents.size,
      fighting: [...agents.values()].filter((agent) => agent.env).length,
      ...totals,
      errorsByPart: { ...errorsByPart },
      client: { ...client.stats },
      msPerBotTick: {
        start: timing.starts ? timing.startMs / timing.starts : 0,
        end: timing.ends ? timing.endMs / timing.ends : 0,
      },
      heads: Object.fromEntries(HEADS.map(([head, actions], h) => [head, Object.fromEntries(actions.map((name, i) => [name, headCounts[h][i]]))])),
    };
    if (byBot) out.bots = Object.fromEntries([...agents.values()].map((agent) => [nameOfPlayer(agent.player), { ...agent.counts, fighting: !!agent.env }]));
    if (reset) {
      for (const key of Object.keys(totals)) totals[key] = 0;
      for (const counts of headCounts) counts.fill(0);
      for (const key of Object.keys(errorsByPart)) delete errorsByPart[key];
      timing.startMs = timing.endMs = timing.starts = timing.ends = 0;
      for (const agent of agents.values()) for (const key of Object.keys(agent.counts)) agent.counts[key] = 0;
    }
    return out;
  }

  const off = () => false;
  const controller = ok ? {
    ok, why: [], NhEnv, gearOf, client, install, enroll, unenroll, drive, tickStart, tickEnd, tickStartAll, tickEndAll,
    onHitCalculated, onHitApplied, summary,
    isEnrolled: (player) => agents.has(player),
    envOf: (player) => agents.get(player)?.env ?? null,
    enrolled: () => [...agents.keys()],
    close: () => {
      for (const player of [...agents.keys()]) unenroll(player);
      client.close();
    },
    OBS_COUNT, HEAD_SIZES, HEADS, TRAINED,
  } : {
    ok, why: missing, NhEnv: null, gearOf: () => null, client, install: () => ({ hitsCalculated: false, hitsLanded: false, tickStart: false, tickEnd: false }),
    enroll: off, unenroll: off, drive: off, tickStart: () => "off", tickEnd: off, tickStartAll: off, tickEndAll: off,
    onHitCalculated: off, onHitApplied: off, summary, isEnrolled: off, envOf: () => null, enrolled: () => [], close: () => client.close(),
    OBS_COUNT, HEAD_SIZES, HEADS, TRAINED,
  };
  if (!ok) console.warn(`[tsps-population] Naton's env is off: tsps lacks ${missing.join(", ")}`);
  return controller;
}

module.exports = { createNaton, OBS_COUNT, HEAD_SIZES, HEADS, TRAINED };
