"use strict";

const { playerState } = require("../ActionState.PlayerBots");
const { nearestClusters, npcClustersFor } = require("../NpcClusterIndex.PlayerBots");
const { filterAllowed, allowedAt } = require("../AreaLimit.PlayerBots");
// Server custom (kofi, 2026-11-22): a bot may be told which style to train (progressive bots' planner).
const STYLE_ATTRIBUTE = "bot:combat-style";
const PAUSE_ATTRIBUTE = "bot:pause-training";
// Server custom (kofi, 2026-11-22): progressive bots wear only gear they own (EarnedGear).
const EarnedGear = require("../../lib/EarnedGear.PlayerBots");
const { canReachSpot } = require("../../behaviours/navigation/LongRoutes.PlayerBots");
const { requestMovement, clearMovementRequest, peekMovementRequest, randomInRange } =
  require("../../behaviours/navigation/Navigation.PlayerBots");

const TARGET_RETRY_MS = 1800;
const TARGET_SPREAD = 4;
const ATTACK_DISTANCE = 20;
const RESERVATION_MS = 10000;
const TARGET_STALL_MS = 45000;
const SITE_STALL_MS = 120000;
// Targets must be this close (Chebyshev) to the chosen cluster's centre.
const SITE_RADIUS = 24;
// Within this of the centre a trainer stops walking and waits for targets there.
const SITE_ARRIVE = 8;
// A cluster this bot could not reach or train at is skipped for this long.
const SITE_AVOID_MS = 10 * 60 * 1000;
// Settled at a cluster with nothing it can attack (caged jail NPCs, all claimed):
// move on after this long instead of idling out SITE_STALL_MS.
const EMPTY_SITE_MS = 45000;
// A pending movement request with no tile change this long is a dead dispatch
// (blocked route); drop the target/site and let the next tick re-route.
const MOVEMENT_STALL_MS = 8000;
// ...and at least this many brain ticks without moving: far-from-players bots tick
// every ~7-18 s (LOD + task budget), so time alone would call every fresh walk frozen
// before its dispatch had a chance to move the bot.
const MOVEMENT_STALL_TICKS = 3;
// A combat target that lands no hit this long is being blocked (fence/gate):
// fall back to a walked brain route so doors get opened.
const ATTACK_STUCK_MS = 6000;
const RANGED_AMMO_AMOUNT = 1000;
// Earned gear: metal order for ranking pieces with the same level requirement (bronze/iron).
const EARNED_METALS = ["bronze", "iron", "steel", "black", "mithril", "adamant", "rune", "dragon"];
// Melee weapon types, best first (server custom, kofi, 2026-11-23): "longsword" before "sword", "battleaxe" before "axe".
const EARNED_WEAPON_TYPES = ["scimitar", "longsword", "battleaxe", "warhammer", "mace", "shortsword", "axe", "dagger"];
// Earned supplies: the food it buys follows its Hitpoints level (best first when it picks what to eat;
// lower ones it already has, its own cooked catch included, are eaten until it can afford better).
const EARNED_FOOD = [
  [55, "SWORDFISH"], [40, "LOBSTER"], [30, "TUNA"], [25, "SALMON"], [20, "PIKE"], [10, "TROUT"],
  [5, "HERRING"], [5, "SARDINE"], [1, "ANCHOVIES"], [1, "SHRIMPS"], [1, "COOKED_CHICKEN"], [1, "COOKED_MEAT"], [1, "BREAD"],
];
const EARNED_FOOD_CARRY = 14;
const EARNED_FOOD_LOW = 28;
const EARNED_FOOD_BUY = 100;
// Runes: a stock for this many casts; restocked below the low mark.
const EARNED_RUNE_CASTS = { carry: 400, low: 150, buy: 600 };
const EARNED_AMMO = { low: 150, buy: 500 };
// Earned-supply bots (progressive) with no food: break off the fight below this much HP and don't
// start one below the second figure (a Hardcore Ironman is warier). They skill for a while instead.
const SAFETY = { normal: { flee: 0.3, start: 0.6 }, hardcore: { flee: 0.5, start: 0.9 } };
const REST_ATTRIBUTE = "bot:rest-until";
// Server custom (kofi, 2026-11-22): a set target (progressive Slayer): { key, matches(npcDefinition), done(player) }.
// Train on those monsters only, whatever their level, until done() says the task is over.
const TARGET_ATTRIBUTE = "bot:train-target";
// Set by Slayer travel after a teleport to the task: pick the training site again from where it landed.
const RESELECT_ATTRIBUTE = "bot:train-reselect";
// A set target hunts monsters of its task this close before any indexed cluster (selectSite).
const LIVE_TARGET_TILES = 20;
// Server custom (kofi, 2026-11-22): best-in-slot lists for a bot (Zezima): { melee|ranged|magic: { SLOT_KEY: [item keys] } },
// tried before the tiers' pieces, best first.
const BIS_ATTRIBUTE = "bot:bis";
// The latest trainCombat's dresser: wears a bot's best owned gear for a style outside combat too.
let dresser = null;
// On a Slayer task (a "slayer:" train target) a bot wears the best slayer helm it owns: imbued first.
// Server custom (kofi, 2026-11-23): what the current Slayer task needs worn (Slayer.PlayerBots.js sets it from the
// Slayer plugin's slayer-gear.json): [{ label, ids }] (earmuffs, a nose peg, a mirror shield, a leaf-bladed weapon...).
// Worn first in their slot while on that task; one it doesn't own goes on its wish list (bought at the GE).
const SLAYER_GEAR_ATTRIBUTE = "bot:slayer-gear";
// The Twisted bow on a Slayer task only against a Magic level of this or more (its damage grows with the target's Magic).
const TBOW_MAGIC = 150;
// Server custom (kofi, 2026-11-26, watchdog): every Slayer helmet colour (the bots now recolour theirs), best colour first.
const SLAYER_HELM_COLOURS = ["TZKAL_", "VAMPYRIC_", "TZTOK_", "ARAXYTE_", "TWISTED_", "HYDRA_", "TURQUOISE_", "PURPLE_", "RED_", "GREEN_", "BLACK_", ""];
const SLAYER_MASKS = ["BLACK_MASK", ...Array.from({ length: 10 }, (unused, index) => `BLACK_MASK_${10 - index}_`)];
const SLAYER_HEADS = [...SLAYER_HELM_COLOURS.map((colour) => `${colour}SLAYER_HELMET_I_`), "SLAYER_HELMET_I",
  ...SLAYER_HELM_COLOURS.map((colour) => `${colour}SLAYER_HELMET`),
  ...SLAYER_MASKS.map((key) => `${key}${key.endsWith("_") ? "" : "_"}I_`), "BLACK_MASK_I", ...SLAYER_MASKS];
const REST_MS = 4 * 60 * 1000;
let isFoodItem = () => false;
try {
  isFoodItem = require("../../../items/Food.plugin").isFoodItem ?? isFoodItem;
} catch {
  // no food plugin: every bag looks foodless
}
const MAGIC_RUNE_AMOUNT = 3000;
// Shared across action instances: two trainers must not claim the same idle NPC.
const CLAIMS = new WeakMap();
// Shared across action instances: cluster key -> trainers there, so trainers fill
// the nearest NPC clusters up to capacity and fan out from there.
const SITE_OCCUPANTS = new Map();

function occupants(siteId) {
  let players = SITE_OCCUPANTS.get(siteId);
  if (!players) SITE_OCCUPANTS.set(siteId, (players = new Set()));
  for (const player of players) if (player.isRegistered?.() === false) players.delete(player);
  return players;
}

/** Stable per-bot seed so each trainer keeps its random low-gear outfit. */
function hashSeed(value) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash;
}

function createTrainCombatAction(spec, world) {
  const core = world?.core;
  if (!core) throw new Error("[bot activities] trainCombat requires api.core");
  const { Skill, Equipment, Item, ItemIdentifiers, Flag, FightStyle,
    WeaponInterfaceManager, CombatFactory, CanAttackResponse,
    RsmodRouteFinding } = core;
  const skills = [Skill.ATTACK, Skill.STRENGTH, Skill.DEFENCE];
  const styles = [FightStyle.ACCURATE, FightStyle.AGGRESSIVE, FightStyle.DEFENSIVE];
  const skillByIndex = new Map(Skill.values().map((skill) => [skill.getIndex(), skill]));
  const stages = [...(spec.stages ?? [])].sort((a, b) => a.minLevel - b.minLevel);
  if (!stages.length || stages[0].minLevel !== 1 || stages.some((stage) => !stage.id ||
      !(stage.npcLevels?.min >= 1) || !(stage.npcLevels.max >= stage.npcLevels.min))) {
    throw new Error("[bot activities] trainCombat requires stages starting at level 1 with npcLevels { min, max }");
  }
  // Opponents are attackable NPCs in the stage's combat-level band; excludeNames drops
  // ones that cannot be fought where they stand (ducks on water).
  const excludedNames = new Set((spec.excludeNames ?? []).map((name) => String(name).toLowerCase()));
  const opponentLevel = (definition) => {
    const level = definition?.getCombatLevel?.() ?? 0;
    return definition?.isAttackable?.() === true && level > 0 &&
      !excludedNames.has(String(definition.getName?.() ?? "").toLowerCase()) ? level : null;
  };
  const levelKeys = (stage) => Array.from(
    { length: stage.npcLevels.max - stage.npcLevels.min + 1 }, (_, index) => stage.npcLevels.min + index);
  // Tiles of extra walking worth one more trainer per NPC at a cluster: lower keeps
  // trainers close and crowded, higher spreads them further out.
  const spreadDistance = Math.max(1, Number(spec.spreadDistance ?? 150));
  const routeExists = world.routes?.canReachSpot ?? canReachSpot;
  const resolveItem = (key) => {
    const id = ItemIdentifiers[key];
    if (!Number.isInteger(id)) throw new Error(`[bot activities] unknown training item '${key}'`);
    return id;
  };
  const buildTiers = (tiers) => (tiers ?? []).map((tier) => ({
    minLevel: tier.minLevel,
    weapons: (tier.weapons ?? []).map(resolveItem),
    ammo: (tier.ammo ?? []).map(resolveItem),
    spells: (tier.spells ?? []).map((key) => {
      const spell = core.CombatSpells?.[key];
      if (!spell) throw new Error(`[bot activities] unknown training spell '${key}'`);
      return spell;
    }),
    armour: Object.entries(tier.armour ?? {}).map(([slot, keys]) => {
      if (!Number.isInteger(Equipment[slot])) throw new Error(`[bot activities] unknown equipment slot '${slot}'`);
      return [Equipment[slot], (Array.isArray(keys) ? keys : [keys])
        .map((key) => (key === null ? null : resolveItem(key)))];
    }),
  })).sort((a, b) => a.minLevel - b.minLevel);
  const meleeTiers = buildTiers(spec.gearTiers);
  const rangedTiers = buildTiers(spec.rangedTiers);
  const magicTiers = buildTiers(spec.magicTiers);
  const combatStyles = (spec.styles ?? ["melee"]).filter((style) =>
    style === "ranged" ? rangedTiers.length > 0
      : style === "magic" ? magicTiers.length > 0
        : meleeTiers.length > 0);
  // This many targets (or frozen routes) in a row without landing damage fails the
  // site; crowded sites lose targets to other trainers, so keep it generous.
  const maxFailedTargets = Math.max(1, Math.floor(Number(spec.maxFailedTargets ?? 6)));
  const foodId = resolveItem(spec.food ?? "TROUT");
  const foodAmount = Math.max(1, Math.min(28, Number(spec.foodAmount ?? 16)));
  const minSeconds = Math.max(1, Number(spec.durationSeconds?.min ?? 300));
  const maxSeconds = Math.max(minSeconds, Number(spec.durationSeconds?.max ?? 720));
  const stateFor = (player) => playerState(action, player, () => ({
    target: null, site: null, stageId: null, previousSiteId: null,
    endsAt: 0, retryAt: 0, lastProgressAt: 0, position: null, targetHp: null,
    claimedAt: 0, failedTargets: 0, progressFlag: false, avoided: new WeakMap(), avoidedSites: new Map(),
  }));
  const styleFor = (player, state) => {
    const told = player.getAttribute?.(STYLE_ATTRIBUTE);
    if (told && combatStyles.includes(told)) return (state.combatStyle = told);
    if (!state.combatStyle) {
      const index = combatStyles.length
        ? hashSeed(`${player.getUsername?.() ?? "bot"}:style`) % combatStyles.length
        : 0;
      state.combatStyle = combatStyles[index] ?? "melee";
    }
    return state.combatStyle;
  };
  const tiersFor = (style) =>
    style === "ranged" ? rangedTiers : style === "magic" ? magicTiers : meleeTiers;
  const offenseSkillFor = (style) =>
    style === "ranged" ? Skill.RANGED : style === "magic" ? Skill.MAGIC : Skill.ATTACK;
  const levelFor = (player, state) => {
    const style = styleFor(player, state);
    if (style === "ranged") return player.getSkillManager().getMaxLevel(Skill.RANGED);
    if (style === "magic") return player.getSkillManager().getMaxLevel(Skill.MAGIC);
    return Math.min(...skills.map((skill) => player.getSkillManager().getMaxLevel(skill)));
  };
  const stageFor = (player, state) => stages.filter((stage) => levelFor(player, state) >= stage.minLevel).pop();
  const routeFinder = new RsmodRouteFinding();
  // Wall-aware reach (entity strategy, no moveNear): a tile touching the NPC across
  // a fence or closed gate does not count. Unreachable NPCs are walked towards
  // instead, which lets the brain open the gate.
  const reachable = (player, npc) => {
    const from = player.getLocation();
    const to = npc.getLocation();
    if (from.getZ() !== to.getZ()) return false;
    const size = Math.max(1, Math.floor(npc.getSize?.() ?? 1));
    const route = routeFinder.findRoute({
      level: from.getZ(), srcX: from.getX(), srcY: from.getY(),
      srcSize: Math.max(1, Math.floor(player.getSize?.() ?? 1)),
      destX: to.getX(), destY: to.getY(),
      destWidth: size, destLength: size, locAngle: 0, locShape: -2,
      moveNear: false, blockAccessFlags: 0, maxWaypoints: 25,
      privateArea: player.getPrivateArea?.() ?? null,
    });
    return route.success === true;
  };
  const live = (npc) => !!npc && npc.isNpc?.() === true && npc.isRegistered?.() === true &&
    npc.getHitpoints() > 0 && npc.isDyingFunction?.() !== true;

  function release(player, bot) {
    if (bot.target && CLAIMS.get(bot.target)?.player === player) CLAIMS.delete(bot.target);
    bot.target = null;
    bot.targetHp = null;
  }

  /**
   * Earned gear (progressive bots): per slot, the best piece it owns from the tiers its levels
   * allow (top tier first, in its own seeded order), and the top piece it lacks as a wish.
   * Nothing owned for a slot keeps what is on. Ammo is still provided (a consumable).
   */
  function wearEarned(player, style, tiers, manager, seedBase) {
    const equipment = player.getEquipment();
    const offenseLevel = manager.getCurrentLevel(offenseSkillFor(style));
    const armourLevel = style === "melee" ? manager.getCurrentLevel(Skill.DEFENCE) : offenseLevel;
    const allowed = (id) => {
      const requirements = new Item(id, 1).getDefinition().getRequirements() ?? [];
      return !requirements.some((required, i) => required > manager.getCurrentLevel(skillByIndex.get(i)));
    };
    const ordered = (pool, seed) => {
      if (!pool?.length) return [];
      const start = hashSeed(`${seedBase}:${seed}`) % pool.length;
      const out = [];
      for (let index = 0; index < pool.length; index += 1) {
        const id = pool[(start + index) % pool.length];
        if (Number.isInteger(id) && id >= 0 && allowed(id) && !out.includes(id)) out.push(id);
      }
      return out;
    };
    const isTwoHanded = (id) => Number.isInteger(id) && id >= 0 &&
      new Item(id, 1).getDefinition().isDoubleHanded?.() === true;
    // Strongest first: highest level requirement, then metal; the bot's own seed only breaks ties
    // between equal pieces (rune scimitar or rune mace), so bots still differ.
    const metalOf = (id) => {
      const name = String(new Item(id, 1).getDefinition().getName?.() ?? "").toLowerCase();
      return EARNED_METALS.findIndex((metal) => name.startsWith(`${metal} `));
    };
    const gradeOf = (id) => Math.max(0, ...(new Item(id, 1).getDefinition().getRequirements() ?? []).map((value) => Number(value) || 0));
    // Server custom (kofi, 2026-11-23): same level and metal, the better weapon type wins (scimitar first,
    // dagger last) instead of the seed, so bots upgrade their starter dagger to a scimitar. Armour is unaffected.
    const typeOf = (id) => {
      if (style !== "melee") return 0;
      const name = String(new Item(id, 1).getDefinition().getName?.() ?? "").toLowerCase();
      const index = EARNED_WEAPON_TYPES.findIndex((type) => name.endsWith(type));
      return index < 0 ? 0 : EARNED_WEAPON_TYPES.length - index;
    };
    const ranked = (pools, seed) => {
      const ids = [...new Set(pools.flatMap((pool) => ordered(pool, seed)))];
      // Server custom (kofi, 2026-11-26, watchdog): pieces with no level requirement (capes, gloves, bracelets) all graded 0,
      // so the seed alone chose between a red cape and an obsidian cape, or leather gloves and a combat bracelet (Tick
      // Perfect wore starter pieces with the kit sat in the team bank). The higher gear tier a piece is listed in wins first.
      const tierOf = (id) => { const at = pools.findIndex((pool) => pool?.includes(id)); return at < 0 ? pools.length : at; };
      const key = new Map(ids.map((id) => [id, [gradeOf(id), metalOf(id), typeOf(id), hashSeed(`${seedBase}:${seed}:${id}`), tierOf(id)]]));
      return ids.sort((a, b) => {
        const [ga, ma, ta, ha, pa] = key.get(a);
        const [gb, mb, tb, hb, pb] = key.get(b);
        return gb - ga || mb - ma || tb - ta || pa - pb || ha - hb;
      });
    };
    const offenseTiers = tiers.filter((entry) => offenseLevel >= entry.minLevel).reverse();
    const armourTiers = tiers.filter((entry) => armourLevel >= entry.minLevel).reverse();
    // Best in slot (a bot's own list) goes before the tiers' pieces.
    const bisFor = (slot) => {
      const lists = player.getAttribute?.(BIS_ATTRIBUTE)?.[style] ?? {};
      const key = Object.keys(lists).find((name) => Equipment[name] === slot);
      // BIG_WEAPON (the Scythe of Vitur) only against monsters 3x3 or bigger.
      const big = slot === Equipment.WEAPON_SLOT && Number(player.getAttribute?.("bot:target-size") ?? 1) >= 3 ? lists.BIG_WEAPON ?? [] : [];
      return [...big, ...(key ? lists[key] : [])].map((itemKey) => ItemIdentifiers[itemKey]).filter((id) => Number.isInteger(id) && allowed(id));
    };
    const onSlayerTask = String(player.getAttribute?.(TARGET_ATTRIBUTE)?.key ?? "").startsWith("slayer:");
    const slayerHeads = onSlayerTask
      ? SLAYER_HEADS.map((itemKey) => ItemIdentifiers[itemKey]).filter((id) => Number.isInteger(id) && allowed(id) && EarnedGear.owns(player, id))
      : [];
    // The task's own gear, by slot (owned pieces only; the rest are wished for below).
    const slayerGear = new Map();
    for (const need of onSlayerTask ? (player.getAttribute?.(SLAYER_GEAR_ATTRIBUTE) ?? []) : []) {
      // Server custom (kofi, 2026-11-24): a style's own piece (a melee weakness weapon) only for that style.
      if (need?.style && need.style !== style) continue;
      const ids = (need?.ids ?? []).filter((id) => Number.isInteger(id) && id >= 0 && allowed(id));
      if (!ids.length) continue;
      let slot = -1;
      try {
        slot = new Item(ids[0], 1).getDefinition().getEquipmentType().getSlot();
      } catch {
        slot = -1;
      }
      if (!Number.isInteger(slot) || slot < 0) continue;
      const owned = ids.filter((id) => EarnedGear.owns(player, id));
      if (!owned.length) {
        EarnedGear.wish(player, `slayer:${need.label}`, ids[0], { slot, style, kind: "slayer", candidates: ids });
        continue;
      }
      EarnedGear.wish(player, `slayer:${need.label}`, null);
      slayerGear.set(slot, [...(slayerGear.get(slot) ?? []), ...owned]);
    }
    const withBis = (slot, list) => [...new Set([...(slayerGear.get(slot) ?? []), ...(slot === Equipment.HEAD_SLOT ? slayerHeads : []), ...bisFor(slot), ...list])];
    const plan = [[Equipment.WEAPON_SLOT, withBis(Equipment.WEAPON_SLOT, ranked(offenseTiers.map((entry) => entry.weapons), "weapon")), "weapon"]];
    const bisSlots = Object.keys(player.getAttribute?.(BIS_ATTRIBUTE)?.[style] ?? {}).map((name) => Equipment[name]).filter(Number.isInteger);
    const armourSlots = new Set([...armourTiers.flatMap((entry) => entry.armour.map(([slot]) => slot)), ...bisSlots]);
    for (const slot of slayerGear.keys()) armourSlots.add(slot);
    armourSlots.delete(Equipment.WEAPON_SLOT);
    armourSlots.delete(Equipment.AMMUNITION_SLOT);
    for (const slot of armourSlots) {
      plan.push([slot, withBis(slot, ranked(armourTiers.map((entry) => entry.armour.find(([armourSlot]) => armourSlot === slot)?.[1] ?? []), `slot:${slot}`)), "armour"]);
    }
    // Server custom (kofi, 2026-11-24): on a Slayer task the Twisted bow only when the monster is weak to it (a Magic
    // level of TBOW_MAGIC or more, set by Slayer.PlayerBots.js as bot:target-magic); else the Ascension crossbows.
    if (style === "ranged" && onSlayerTask && Number(player.getAttribute?.("bot:target-magic") ?? 0) < TBOW_MAGIC) {
      plan[0][1] = plan[0][1].filter((id) => id !== ItemIdentifiers.TWISTED_BOW);
    }
    // Server custom (kofi, 2026-11-26): Barrows gloves, once owned, are the hands slot's best under the best-in-slot gloves.
    if (Number.isInteger(ItemIdentifiers.BARROWS_GLOVES) && EarnedGear.owns(player, ItemIdentifiers.BARROWS_GLOVES)) {
      const top = bisFor(Equipment.HANDS_SLOT);
      const hands = plan.find(([planSlot]) => planSlot === Equipment.HANDS_SLOT);
      const list = [...top, ItemIdentifiers.BARROWS_GLOVES,
        ...(hands?.[1] ?? []).filter((id) => !top.includes(id) && id !== ItemIdentifiers.BARROWS_GLOVES)];
      if (hands) hands[1] = list;
      else plan.push([Equipment.HANDS_SLOT, list, "armour"]);
    }
    // Server custom (kofi, 2026-11-26, watchdog): void from Pest Control (living/Minigames.Living.js). A full set (gloves,
    // top, robe and the style's helm; the elite pieces count) is worn together for its set bonus on ranged and magic,
    // unless it owns a better body (Armadyl, Masori, Ancestral, crystal). Pieces of an unfinished set stay in the bank.
    if (style === "ranged" || style === "magic") {
      const firstOwned = (ids) => ids.filter(Number.isInteger).find((id) => allowed(id) && EarnedGear.owns(player, id));
      const voidTop = firstOwned([ItemIdentifiers.ELITE_VOID_TOP, ItemIdentifiers.VOID_KNIGHT_TOP]);
      const voidRobe = firstOwned([ItemIdentifiers.ELITE_VOID_ROBE, ItemIdentifiers.VOID_KNIGHT_ROBE]);
      const voidGloves = firstOwned([ItemIdentifiers.VOID_KNIGHT_GLOVES]);
      const voidHelm = firstOwned([style === "ranged" ? ItemIdentifiers.VOID_RANGER_HELM : ItemIdentifiers.VOID_MAGE_HELM]);
      const better = [ItemIdentifiers.ARMADYL_CHESTPLATE, ItemIdentifiers.MASORI_BODY, ItemIdentifiers.MASORI_BODY_F_, ItemIdentifiers.ANCESTRAL_ROBE_TOP,
        ItemIdentifiers.CRYSTAL_BODY].filter(Number.isInteger).some((id) => EarnedGear.owns(player, id));
      if (voidTop !== undefined && voidRobe !== undefined && voidGloves !== undefined && voidHelm !== undefined && !better) {
        for (const [slot, id] of [[Equipment.HEAD_SLOT, voidHelm], [Equipment.BODY_SLOT, voidTop], [Equipment.LEG_SLOT, voidRobe], [Equipment.HANDS_SLOT, voidGloves]]) {
          const entry = plan.find(([planSlot]) => planSlot === slot);
          if (entry) entry[1] = [id, ...entry[1].filter((other) => other !== id)];
          else plan.push([slot, [id], "armour"]);
        }
      }
    }
    // Server custom (kofi, 2026-11-25 23:55): the Bow of Faerdhinen is no use without the full crystal armour. With the helm,
    // body and legs all owned it ranks just under the Twisted bow and the crystal pieces are worn with it (unless it has a
    // Twisted bow); without them it stays in the bank. (Making and upgrading crystal is done in the Living World.)
    if (style === "ranged") {
      const crystalSet = [[Equipment.HEAD_SLOT, ItemIdentifiers.CRYSTAL_HELM], [Equipment.BODY_SLOT, ItemIdentifiers.CRYSTAL_BODY],
        [Equipment.LEG_SLOT, ItemIdentifiers.CRYSTAL_LEGS]];
      const bows = [ItemIdentifiers.BOW_OF_FAERDHINEN_C_, ItemIdentifiers.BOW_OF_FAERDHINEN].filter(Number.isInteger);
      const others = plan[0][1].filter((id) => !bows.includes(id));
      const full = crystalSet.every(([, id]) => Number.isInteger(id) && allowed(id) && EarnedGear.owns(player, id));
      const usable = full ? bows.filter((id) => allowed(id) && EarnedGear.owns(player, id)) : [];
      if (usable.length) {
        const tbow = others.filter((id) => id === ItemIdentifiers.TWISTED_BOW);
        plan[0][1] = [...tbow, ...usable, ...others.filter((id) => id !== ItemIdentifiers.TWISTED_BOW)];
        if (!tbow.some((id) => EarnedGear.owns(player, id))) {
          for (const [slot, id] of crystalSet) {
            const entry = plan.find(([planSlot]) => planSlot === slot);
            if (entry) entry[1] = [id, ...entry[1].filter((other) => other !== id)];
            else plan.push([slot, [id], "armour"]);
          }
        }
      } else {
        plan[0][1] = others;
      }
    }
    const wantsTwoHander = isTwoHanded(plan[0][1][0]);
    let changed = false;
    for (const [slot, candidates, kind] of plan) {
      // What its levels allow here, best first (outgrown pieces get sold).
      EarnedGear.rank?.(player, `${style}:${slot}`, candidates);
      if (!(slot === Equipment.SHIELD_SLOT && wantsTwoHander)) {
        // The whole list goes with the wish: the hub buys the best piece it can afford that beats what it owns.
        EarnedGear.wish(player, `${style}:${slot}`, candidates[0] ?? null, { slot, style, kind, candidates });
      }
      const best = candidates.find((id) => EarnedGear.owns(player, id));
      if (best === undefined) continue;
      const current = equipment.getItems()[slot]?.getId?.() ?? -1;
      const currentRank = candidates.indexOf(current);
      if (currentRank >= 0 && currentRank <= candidates.indexOf(best)) continue;
      if (slot === Equipment.SHIELD_SLOT && isTwoHanded(equipment.getItems()[Equipment.WEAPON_SLOT]?.getId?.())) continue;
      if (EarnedGear.wear(player, slot, best)) changed = true;
    }
    // A two-handed weapon takes the shield off.
    if (isTwoHanded(equipment.getItems()[Equipment.WEAPON_SLOT]?.getId?.()) &&
        (equipment.getItems()[Equipment.SHIELD_SLOT]?.getId?.() ?? -1) >= 0) {
      if (EarnedGear.wear(player, Equipment.SHIELD_SLOT, -1)) changed = true;
    }
    if (style === "ranged") {
      // Arrows its bow can fire: those of the bow's tier and below (rune arrows don't go in a willow bow).
      const weaponId = equipment.getItems()[Equipment.WEAPON_SLOT]?.getId?.() ?? -1;
      const bowTier = [...tiers].reverse().find((entry) => entry.weapons.includes(weaponId));
      const ammoTiers = tiers.filter((entry) => offenseLevel >= entry.minLevel && (!bowTier || entry.minLevel <= bowTier.minLevel));
      const ammoIds = [...new Set(ammoTiers.flatMap((entry) => entry.ammo))].filter((id) => Number.isInteger(id) && allowed(id));
      ammoIds.sort((a, b) => metalOf(b) - metalOf(a));
      // Server custom (kofi, 2026-11-24): bolts for a crossbow (the Ascension crossbows), arrows for a bow.
      const nameOf = (id) => String(new Item(id, 1).getDefinition().getName?.() ?? "").toLowerCase();
      const wantsBolts = weaponId >= 0 && nameOf(weaponId).includes("crossbow");
      const fitting = ammoIds.filter((id) => (wantsBolts ? nameOf(id).includes("bolt") : nameOf(id).includes("arrow")));
      if (fitting.length) ammoIds.splice(0, ammoIds.length, ...fitting);
      // Its best-in-slot arrows first when it wields a bow off the tiers (a Twisted bow).
      if (!bowTier) ammoIds.unshift(...bisFor(Equipment.AMMUNITION_SLOT).filter((id) => !ammoIds.includes(id) && (wantsBolts ? nameOf(id).includes("bolt") : !nameOf(id).includes("bolt"))));
      EarnedGear.rank?.(player, "ranged:ammo", ammoIds);
      const use = EarnedGear.stock(player, "ammo", ammoIds, { low: EARNED_AMMO.low, buy: EARNED_AMMO.buy });
      const existing = equipment.getItems()[Equipment.AMMUNITION_SLOT];
      const existingId = existing?.getId?.() ?? -1;
      if (Number.isInteger(use)) {
        if (existingId >= 0 && existingId !== use) {
          EarnedGear.putAway(player, existingId, existing.getAmount());
          equipment.set(Equipment.AMMUNITION_SLOT, new Item(-1, 1));
        }
        // All it has of them goes in the quiver.
        const carried = player.getInventory().getAmount(use);
        if (carried > 0) player.getInventory().deleteNumber(use, carried);
        let banked = 0;
        for (const bank of EarnedGear.bankTabs(player)) {
          const held = bank.getAmount?.(use) ?? 0;
          if (held > 0) {
            bank.deleteNumber(use, held);
            banked += held;
          }
        }
        const worn = existingId === use ? existing.getAmount() : 0;
        if (carried + banked > 0) {
          equipment.set(Equipment.AMMUNITION_SLOT, new Item(use, worn + carried + banked));
          changed = true;
        }
      }
    }
    return changed;
  }

  /**
   * Earned supplies (progressive bots): runes for the best spell it has the runes for, and food
   * by its Hitpoints level, both out of its own bank. What it lacks goes on its shopping list.
   */
  function prepareEarnedSupplies(player, state, style, tiers, manager, seedBase) {
    const inventory = player.getInventory();
    const bot = stateFor(player);
    if (style === "magic") {
      const level = manager.getCurrentLevel(Skill.MAGIC);
      const spells = tiers.filter((entry) => level >= entry.minLevel).reverse().flatMap((entry) => {
        const available = entry.spells.filter((spell) => level >= (spell.levelRequired?.() ?? 1));
        if (!available.length) return [];
        const start = hashSeed(`${seedBase}:spell:${entry.minLevel}`) % available.length;
        return available.map((_, index) => available[(start + index) % available.length]);
      });
      const runesFor = (spell) => (spell.itemsRequired?.(player) ?? []).map((rune) => [rune.getId(), rune.getAmount?.() ?? 1]);
      // Stock up for the best spell; cast the best one it has the runes for.
      const top = spells[0];
      let castable = null;
      for (const spell of spells) {
        if (runesFor(spell).every(([id, perCast]) => EarnedGear.total(player, id) >= perCast)) {
          castable = spell;
          break;
        }
      }
      if (top) {
        for (const [id, perCast] of runesFor(top)) {
          EarnedGear.stock(player, `rune:${id}`, [id], { low: perCast * EARNED_RUNE_CASTS.low, buy: perCast * EARNED_RUNE_CASTS.buy });
          const need = EarnedGear.needs(player).get(`rune:${id}`);
          if (need) need.urgent = castable === null;
        }
      }
      if (castable) {
        core.Autocasting?.setAutocast(player, castable);
        for (const [id, perCast] of runesFor(castable)) {
          EarnedGear.withdraw(player, id, perCast * EARNED_RUNE_CASTS.carry);
          (bot.runeIds ??= new Set()).add(id);
        }
      } else {
        try {
          core.Autocasting?.setAutocast?.(player, null);
        } catch {
          // no autocast to clear
        }
      }
    }
    const hitpoints = manager.getMaxLevel(Skill.HITPOINTS);
    const foods = EARNED_FOOD.filter(([minLevel, key]) => hitpoints >= minLevel && Number.isInteger(ItemIdentifiers[key]))
      .map(([, key]) => ItemIdentifiers[key]);
    const food = EarnedGear.stock(player, "food", foods, { low: EARNED_FOOD_LOW, buy: EARNED_FOOD_BUY });
    // Any food it carries counts (it eats whatever it has); top up with the best it has banked.
    const carried = foods.reduce((sum, id) => sum + inventory.getAmount(id), 0);
    if (Number.isInteger(food) && carried < EARNED_FOOD_CARRY) {
      EarnedGear.withdraw(player, food, inventory.getAmount(food) + EARNED_FOOD_CARRY - carried);
      (bot.foodIds ??= new Set()).add(food);
    }
    state.virtualFoodChargesRemaining = foods.reduce((sum, id) => sum + inventory.getAmount(id), 0);
  }

  dresser = (player, style) => {
    if (!EarnedGear.isEarned(player) || !combatStyles.includes(style)) return false;
    const manager = player.getSkillManager();
    const changed = wearEarned(player, style, tiersFor(style), manager, player.getUsername?.() ?? "bot");
    if (changed) {
      player.getEquipment().refreshItems();
      WeaponInterfaceManager.assign(player);
      world.refreshEquipment(player);
      player.getUpdateFlag().flag(Flag.APPEARANCE);
    }
    return changed;
  };

  function prepare(player, state) {
    let changed = false;
    const equipment = player.getEquipment();
    const manager = player.getSkillManager();
    const inventory = player.getInventory();
    const style = styleFor(player, state);
    const tiers = tiersFor(style);
    const offenseTier = tiers.filter((entry) =>
      manager.getCurrentLevel(offenseSkillFor(style)) >= entry.minLevel).pop();
    // Melee armour follows Defence like the old loadout; ranged/magic armour follows its skill.
    const armourTier = style === "melee"
      ? tiers.filter((entry) => manager.getCurrentLevel(Skill.DEFENCE) >= entry.minLevel).pop()
      : offenseTier;
    const seedBase = player.getUsername?.() ?? "bot";
    const pick = (pool, seed) => {
      if (!pool?.length) return null;
      const start = hashSeed(`${seedBase}:${seed}`) % pool.length;
      for (let index = 0; index < pool.length; index += 1) {
        const id = pool[(start + index) % pool.length];
        if (id === null) return null;
        const requirements = new Item(id, 1).getDefinition().getRequirements() ?? [];
        if (requirements.some((required, i) => required > manager.getCurrentLevel(skillByIndex.get(i)))) continue;
        return id;
      }
      return null;
    };
    const items = [];
    const earned = EarnedGear.isEarned(player);
    if (earned) changed = wearEarned(player, style, tiers, manager, seedBase) || changed;
    const weapon = offenseTier && !earned ? pick(offenseTier.weapons, `weapon:${offenseTier.minLevel}`) : null;
    if (offenseTier && !earned) {
      items.push([Equipment.WEAPON_SLOT, weapon]);
      if (style === "ranged") {
        const ammo = pick(offenseTier.ammo, `ammo:${offenseTier.minLevel}`);
        if (Number.isInteger(ammo)) items.push([Equipment.AMMUNITION_SLOT, ammo, RANGED_AMMO_AMOUNT]);
      }
    }
    for (const [slot, keys] of earned ? [] : armourTier?.armour ?? []) {
      items.push([slot, pick(keys, `slot:${slot}:${armourTier.minLevel}`)]);
    }
    // Last write wins: a two-handed weapon vacates the shield the armour roll chose.
    if (!earned && Number.isInteger(weapon) && new Item(weapon, 1).getDefinition().isDoubleHanded?.() === true) {
      items.push([Equipment.SHIELD_SLOT, null]);
    }
    for (const [slot, id, amount] of items) {
      const existing = equipment.getItems()[slot];
      if (!Number.isInteger(id)) {
        // An empty roll vacates the slot instead of keeping stale gear.
        if (existing?.getId() > 0) {
          equipment.set(slot, new Item(-1, 1));
          changed = true;
        }
        continue;
      }
      if (existing?.getId() === id && (amount === undefined || existing.getAmount() >= amount)) continue;
      equipment.set(slot, new Item(id, amount ?? 1));
      changed = true;
    }
    if (changed) {
      equipment.refreshItems();
      WeaponInterfaceManager.assign(player);
      world.refreshEquipment(player);
      player.getUpdateFlag().flag(Flag.APPEARANCE);
    }
    if (earned) prepareEarnedSupplies(player, state, style, tiers, manager, seedBase);
    if (style === "magic" && offenseTier && !earned) {
      const level = manager.getCurrentLevel(Skill.MAGIC);
      const available = offenseTier.spells.filter((spell) => level >= (spell.levelRequired?.() ?? 1));
      const spell = available.length
        ? available[hashSeed(`${seedBase}:spell:${offenseTier.minLevel}`) % available.length]
        : null;
      if (spell) {
        core.Autocasting?.setAutocast(player, spell);
        for (const rune of spell.itemsRequired?.(player) ?? []) {
          const missing = MAGIC_RUNE_AMOUNT - inventory.getAmount(rune.getId());
          if (missing > 0) inventory.adds(rune.getId(), missing);
          (stateFor(player).runeIds ??= new Set()).add(rune.getId());
        }
      }
    }
    if (style === "melee") {
      // Server custom (kofi, 2026-11-25): a progressive bot's build caps (bot:build-caps, e.g. a pure's 1 Defence): a
      // capped skill's style is never picked while another can still be trained; all capped: Strength's (aggressive).
      const caps = player.getAttribute?.("bot:build-caps") ?? null;
      const names = ["attack", "strength", "defence"];
      const levels = skills.map((skill, index) => {
        const level = manager.getMaxLevel(skill);
        const cap = caps?.[names[index]];
        return cap != null && level >= cap ? Infinity : level;
      });
      const lowest = Math.min(...levels);
      const fightStyle = lowest === Infinity ? styles[1] : styles[levels.indexOf(lowest)];
      const fightType = Object.values(player.getWeapon()?.getFightType?.() ?? {})
        .find((type) => type?.getStyle?.() === fightStyle);
      if (fightType) WeaponInterfaceManager.changeCombatStyle(player, fightType.getChildId());
    }
    // Earned bots brought their own food (prepareEarnedSupplies).
    if (earned) return;
    // Match equipTool/ensureItem: simulated bots are provisioned, but earn XP
    // exclusively through the normal combat engine. Refill only between fights.
    const missing = foodAmount - inventory.getAmount(foodId);
    if (missing > 0) inventory.adds(foodId, missing);
    state.virtualFoodChargesRemaining = inventory.getAmount(foodId);
  }

  /**
   * Picks an NPC cluster from the index (no hand-drawn areas) by the lowest
   * trainers-per-NPC + distance / spreadDistance, so trainers fill near, roomy
   * clusters first and spill outward in proportion. Skips the last visit and
   * clusters this bot failed at.
   */
  function selectSite(player, bot, stage, nowMs) {
    const loc = player.getLocation();
    const target = targetOf(player);
    const from = { x: loc.getX(), y: loc.getY(), z: loc.getZ() };
    // Server custom (kofi, 2026-11-22): filterAllowed keeps progressive bots on F2P land.
    const clusters = filterAllowed(player, target
      ? nearestClusters(npcClustersFor(world, `target:${target.key}`,
        (definition) => (opponentLevel(definition) !== null && target.matches(definition) ? "target" : null)), ["target"], from)
      : nearestClusters(npcClustersFor(world, `trainCombat:${[...excludedNames]}`, opponentLevel),
        levelKeys(stage).filter((level) => level <= levelCap(player)), from))
      .filter((cluster) => (bot.avoidedSites.get(cluster.key) ?? 0) <= nowMs);
    const fresh = clusters.filter((cluster) => cluster.key !== bot.previousSiteId);
    const pool = fresh.length ? fresh : clusters;
    // Server custom (kofi, 2026-11-23): a set target (Slayer) whose monsters are right here (it teleported to
    // them) hunts these, before any indexed cluster: the index missed some (lesser demons, dwarves), so the
    // task was called unreachable straight after the task teleport, and a nearest-from-before cluster
    // could be far away.
    const here = target ? liveTargetCluster(player, target) : null;
    if (here) return useSite(player, bot, stage, target, here, nowMs);
    if (!pool.length) return false;
    const score = (cluster) => occupants(cluster.key).size / cluster.count + cluster.distance / spreadDistance;
    // Best-scoring cluster the route planner can reach (jail, desert pass, island are
    // skipped by this bot). null: still planning, try again next tick.
    let cluster = null;
    for (const entry of [...pool].sort((a, b) => score(a) - score(b))) {
      const reachable = routeExists(player, entry, nowMs);
      // Not planned yet (planning budget spent): pick next tick, never walk blind.
      if (reachable === undefined) return null;
      if (reachable === true) {
        cluster = entry;
        break;
      }
      bot.avoidedSites.set(entry.key, nowMs + SITE_AVOID_MS);
    }
    if (!cluster) return false;
    return useSite(player, bot, stage, target, cluster, nowMs);
  }

  /** The task's monsters within LIVE_TARGET_TILES on its floor, as a cluster, or null. */
  function liveTargetCluster(player, target) {
    const loc = player.getLocation();
    const near = (world.core.World.getNpcsNear?.(loc, LIVE_TARGET_TILES, player.getPrivateArea?.() ?? null) ?? [])
      .filter((npc) => live(npc) && npc.getLocation().getZ() === loc.getZ() &&
        target.matches(npc.getCurrentDefinition?.(player) ?? npc.getDefinition?.()));
    if (!near.length) return null;
    const first = near.sort((a, b) => loc.getDistance(a.getLocation()) - loc.getDistance(b.getLocation()))[0].getLocation();
    return { key: `live:${target.key}:${first.getX() >> 3},${first.getY() >> 3},${first.getZ()}`, x: first.getX(), y: first.getY(), z: first.getZ(), count: near.length, distance: 0 };
  }

  function useSite(player, bot, stage, target, cluster, nowMs) {
    occupants(cluster.key).add(player);
    bot.site = { id: cluster.key, npcLevels: target ? { min: 0, max: Infinity } : stage.npcLevels, anchor: { x: cluster.x, y: cluster.y, z: cluster.z } };
    bot.previousSiteId = cluster.key;
    bot.stageId = target ? `target:${target.key}` : stage.id;
    bot.endsAt = nowMs + randomInRange(minSeconds, maxSeconds) * 1000;
    bot.lastProgressAt = nowMs;
    bot.settled = false;
    world.regionManager.loadMapFiles?.(cluster.x, cluster.y);
    world.log?.("bot_combat_training_site", {
      username: player.getUsername(), stage: stage.id, site: cluster.key, x: cluster.x, y: cluster.y,
    });
    return true;
  }

  /** Leaves the current cluster; `avoidMs` keeps this bot from picking it again soon. */
  function leaveSite(player, bot, nowMs = 0, avoidMs = 0) {
    if (!bot.site) return;
    if (avoidMs) bot.avoidedSites.set(bot.site.id, nowMs + avoidMs);
    occupants(bot.site.id).delete(player);
    bot.previousSiteId = bot.site.id;
    bot.site = null;
    bot.approachNpc = null;
  }

  /** Stops fighting/claiming the current target; `avoidMs` bars re-picking it. */
  function dropTarget(player, bot, nowMs, avoidMs = 0) {
    if (bot.target) {
      if (avoidMs) bot.avoided.set(bot.target, nowMs + avoidMs);
      if (player.getCombat().getTarget() === bot.target) player.getCombat().reset();
    }
    player.setCombatFollowing?.(null);
    release(player, bot);
  }

  function available(player, npc, bot, nowMs) {
    if (!live(npc) || npc.getPrivateArea?.() !== player.getPrivateArea?.()) return false;
    const at = npc.getLocation();
    const anchor = bot.site.anchor;
    if (at.getZ() !== anchor.z ||
        Math.max(Math.abs(at.getX() - anchor.x), Math.abs(at.getY() - anchor.y)) > SITE_RADIUS) return false;
    // Server custom (kofi, 2026-11-22): never chase a monster off the bot's allowed land (an imp over the ditch).
    if (!allowedAt(player, at.getX(), at.getY(), at.getZ())) return false;
    const level = opponentLevel(npc.getCurrentDefinition(player));
    const target = targetOf(player);
    if (target) {
      if (level === null || !target.matches(npc.getCurrentDefinition(player))) return false;
    } else if (level === null || level < bot.site.npcLevels.min || level > bot.site.npcLevels.max || level > levelCap(player)) return false;
    if ((bot.avoided.get(npc) ?? 0) > nowMs) return false;
    const combat = npc.getCombat();
    if ((combat.getTarget() && combat.getTarget() !== player) ||
        (combat.getAttacker() && combat.getAttacker() !== player)) return false;
    const claim = CLAIMS.get(npc);
    return !claim || claim.player === player || claim.until <= nowMs || claim.player.isRegistered?.() === false;
  }

  const targetOf = (player) => {
    const target = player.getAttribute?.(TARGET_ATTRIBUTE);
    return target && typeof target.matches === "function" && typeof target.done === "function" ? target : null;
  };
  const hardcore = (player) => player.getAttribute?.("ironman:mode") === "hardcore";
  // A Hardcore Ironman only fights what is no stronger than itself.
  const levelCap = (player) => (hardcore(player) ? Math.max(1, player.getSkillManager().getCombatLevel()) : Infinity);
  function combatSafety(player, bot, nowMs) {
    const hasFood = player.getInventory().getItems().some((item) => item && isFoodItem(item.getId()));
    if (hasFood) return null;
    const max = Math.max(1, player.getSkillManager().getMaxLevel(Skill.HITPOINTS));
    const ratio = player.getHitpoints() / max;
    const limits = hardcore(player) ? SAFETY.hardcore : SAFETY.normal;
    const combat = player.getCombat();
    const fighting = !!combat.getAttacker?.() || !!combat.getTarget?.() || !!bot.target;
    if (fighting && ratio <= limits.flee) {
      // Out of the fight: stop hitting back, walk off the way it came, and rest.
      const from = (combat.getAttacker?.() ?? bot.target)?.getLocation?.() ?? player.getLocation();
      dropTarget(player, bot, nowMs);
      combat.reset?.();
      player.setAutoRetaliate?.(false);
      const here = player.getLocation();
      const dx = Math.sign(here.getX() - from.getX()) || (Math.random() < 0.5 ? -1 : 1);
      const dy = Math.sign(here.getY() - from.getY()) || (Math.random() < 0.5 ? -1 : 1);
      requestMovement(player, here.getX() + dx * 12, here.getY() + dy * 12, { nowMs, z: here.getZ(), reason: "brain_combat_flee", basicPather: true });
      player.setAttribute?.(REST_ATTRIBUTE, nowMs + REST_MS);
      world.log?.("bot_combat_fled", { username: player.getUsername?.(), hp: player.getHitpoints(), max, hardcore: hardcore(player) });
      return "failed";
    }
    if (!fighting && ratio < limits.start) {
      player.setAttribute?.(REST_ATTRIBUTE, nowMs + REST_MS);
      return "failed";
    }
    return null;
  }

  const action = {
    id: spec.id ?? "trainCombat",
    update(ctx) {
      const { player, state, nowMs } = ctx;
      if (!player || !state) return "failed";
      const bot = stateFor(player);
      if (player.getHitpoints() <= 0 || player.isDyingReturn?.()) {
        release(player, bot);
        leaveSite(player, bot);
        return "running";
      }
      if (player.isTeleportingReturn?.() || player.getForceMovement?.() || player.busy?.()) return "running";
      // Server custom (kofi, 2026-11-23): teleported to its Slayer task (Slayer.travelTo): the site it picked
      // before (nearest to where it was) is dropped and the nearest one to where it landed is picked.
      if (player.getAttribute?.(RESELECT_ATTRIBUTE) === true) {
        player.setAttribute?.(RESELECT_ATTRIBUTE, null);
        release(player, bot);
        leaveSite(player, bot);
      }
      // Server custom (kofi, 2026-11-22): a bot looting or banking (progressive Looter) pauses training;
      // its walk is its own, so drop this action's target and wait.
      if (Number(player.getAttribute?.(PAUSE_ATTRIBUTE) ?? 0) > nowMs) {
        // Not while something is hitting it: then the fight goes on (it can loot after).
        const attacker = player.getCombat().getAttacker();
        if (!attacker || !(attacker.getHitpoints?.() > 0)) dropTarget(player, bot, nowMs);
        bot.lastProgressAt = nowMs;
        bot.progressFlag = true;
        return "running";
      }
      // Server custom (kofi, 2026-11-23): its target's size picks the weapon (a scythe for 3x3 and bigger).
      if (EarnedGear.isEarned(player)) {
        const size = Math.max(1, Math.floor(bot.target?.getSize?.() ?? player.getAttribute?.("bot:target-size") ?? 1));
        if (bot.target && size !== bot.dressedForSize) {
          bot.dressedForSize = size;
          player.setAttribute?.("bot:target-size", size);
          dresser?.(player, styleFor(player, state));
        }
      }
      // Server custom (kofi, 2026-11-22): no food and low HP: walk away from the fight and skill for a while.
      if (EarnedGear.isEarned(player)) {
        const unsafe = combatSafety(player, bot, nowMs);
        if (unsafe) return unsafe;
      }
      const location = player.getLocation();
      const position = `${location.getX()},${location.getY()},${location.getZ()}`;
      bot.stillTicks = position === bot.position ? (bot.stillTicks ?? 0) + 1 : 0;
      if (position !== bot.position) {
        bot.position = position;
        bot.lastProgressAt = nowMs;
        bot.progressFlag = true;
      }
      const hp = bot.target?.getHitpoints();
      if (bot.target && Number.isFinite(bot.targetHp) && hp < bot.targetHp) {
        // Damage landed: this target is not a failure, keep it fresh.
        bot.lastProgressAt = nowMs;
        bot.progressFlag = true;
        bot.claimedAt = nowMs;
        bot.failedTargets = 0;
      }
      bot.targetHp = hp ?? null;
      const combat = player.getCombat();
      // Reactive player-combat overlays own PvP; this activity only attacks NPCs.
      if (combat.getTarget()?.isPlayer?.() || combat.getAttacker()?.isPlayer?.()) return "running";
      // A dispatch that cannot resolve (no route, no door that helps) leaves its
      // request pending forever; after a short frozen window drop the target and
      // site and count the failure, so repeated stalls fail the activity instead
      // of hopping sites forever.
      if (peekMovementRequest(player) && nowMs - bot.lastProgressAt >= MOVEMENT_STALL_MS &&
          bot.stillTicks >= MOVEMENT_STALL_TICKS) {
        clearMovementRequest(player);
        bot.retryAt = nowMs;
        bot.failedTargets += 1;
        const blockedNpc = bot.target ?? bot.approachNpc;
        const anchor = bot.site?.anchor;
        const fromAnchor = anchor
          ? Math.max(Math.abs(location.getX() - anchor.x), Math.abs(location.getY() - anchor.y)) : 0;
        if (blockedNpc) {
          // Could not get to this NPC (fence without a gate, water): skip it, keep the cluster.
          bot.avoided.set(blockedNpc, nowMs + SITE_STALL_MS);
          dropTarget(player, bot, nowMs);
          bot.approachNpc = null;
        } else if (anchor && fromAnchor <= SITE_RADIUS) {
          // As close to the centre as the map allows (centre on water/a fence): train from here.
          bot.settled = true;
        } else if (anchor) {
          // Never got near: this bot skips the cluster for a while. Not shared: a slow
          // or blocked walk says nothing about the cluster (the planner knows islands).
          leaveSite(player, bot, nowMs, SITE_AVOID_MS);
        }
      }
      if (bot.target && !live(bot.target)) {
        dropTarget(player, bot, nowMs);
        bot.failedTargets = 0;
        bot.retryAt = nowMs + randomInRange(600, TARGET_RETRY_MS);
      }
      if (bot.target) {
        const stalled = nowMs - bot.claimedAt >= TARGET_STALL_MS;
        if (stalled || !available(player, bot.target, bot, nowMs)) {
          if (stalled) bot.failedTargets += 1;
          dropTarget(player, bot, nowMs, SITE_STALL_MS);
          clearMovementRequest(player);
        } else {
          CLAIMS.set(bot.target, { player, until: nowMs + RESERVATION_MS });
          if (combat.getTarget() === bot.target) {
            // Combat pathing cannot open doors; when a held fight lands no hit
            // (fence between us), keep a walked route alive so the brain's
            // dispatch opens the blocking gate.
            if (nowMs - bot.claimedAt >= ATTACK_STUCK_MS) {
              const destination = bot.target.getLocation();
              requestMovement(player, destination.getX?.() ?? destination.x, destination.getY?.() ?? destination.y,
                { state, nowMs, z: destination.getZ?.() ?? destination.z ?? 0, reason: "brain_combat_training", basicPather: true });
            }
            return "running";
          }
        }
      }
      if (!bot.target) {
        const stage = stageFor(player, state);
        const target = targetOf(player);
        // A set target's task is over: done.
        if (target && target.done(player)) {
          leaveSite(player, bot, nowMs);
          return "success";
        }
        const stageKey = target ? `target:${target.key}` : stage.id;
        if (bot.site && (bot.stageId !== stageKey || nowMs >= bot.endsAt)) return "success";
        if (bot.failedTargets >= maxFailedTargets) {
          world.log?.("bot_combat_training_stalled", {
            username: player.getUsername?.() ?? null, site: bot.site?.id ?? null,
            failures: bot.failedTargets, x: location.getX(), y: location.getY(),
          });
          leaveSite(player, bot, nowMs, SITE_AVOID_MS);
          return "failed";
        }
        const home = state.home;
        if (!bot.site && home && Number.isFinite(home.z) && location.getZ() !== home.z) {
          // Left upstairs (a bank floor): NPC clusters are found per floor, go back down first.
          if (!peekMovementRequest(player)) {
            requestMovement(player, home.x, home.y, { state, nowMs, z: home.z, reason: "brain_combat_training", basicPather: true });
          }
          return "running";
        }
        if (!bot.site) {
          const selected = selectSite(player, bot, stage, nowMs);
          if (selected === null) return "running";
          if (!selected) {
            // A set target with nowhere to hunt it (progressive Slayer swaps the task).
            const target = targetOf(player);
            if (target) player.setAttribute?.("bot:target-unreachable", target.key);
            return "failed";
          }
        }
        if (nowMs - bot.lastProgressAt >= SITE_STALL_MS) {
          leaveSite(player, bot, nowMs, SITE_AVOID_MS);
          return "failed";
        }
        if (nowMs < bot.retryAt) return "running";
        bot.retryAt = nowMs + TARGET_RETRY_MS;
        prepare(player, state);
        // Every NPC near the cluster, not just those in regions active around real players.
        const candidates = world.core.World.getNpcsNear(location, SITE_RADIUS + ATTACK_DISTANCE, player.getPrivateArea?.() ?? null)
          .filter((npc) => available(player, npc, bot, nowMs))
          .sort((a, b) => location.getDistance(a.getLocation()) - location.getDistance(b.getLocation()))
          .slice(0, TARGET_SPREAD);
        const offset = randomInRange(0, Math.max(0, candidates.length - 1));
        bot.approachNpc = null;
        for (let index = 0; index < candidates.length; index += 1) {
          const npc = candidates[(index + offset) % candidates.length];
          if (CombatFactory.canAttackPermission(player, npc, false, CombatFactory.getMethod(player)) !==
              CanAttackResponse.CAN_ATTACK) continue;
          if (!reachable(player, npc)) {
            // Behind a fence/gate: walk at it so the dispatch opens the way in.
            bot.approachNpc ??= npc;
            continue;
          }
          bot.target = npc;
          bot.targetHp = npc.getHitpoints();
          bot.claimedAt = nowMs;
          CLAIMS.set(npc, { player, until: nowMs + RESERVATION_MS });
          break;
        }
        if (bot.target || bot.approachNpc || !bot.settled) {
          bot.emptySince = null;
        } else if (nowMs - (bot.emptySince ??= nowMs) >= EMPTY_SITE_MS) {
          bot.emptySince = null;
          leaveSite(player, bot, nowMs, SITE_AVOID_MS);
          return "running";
        }
      }
      if (bot.target && location.getDistance(bot.target.getLocation()) <= ATTACK_DISTANCE) {
        clearMovementRequest(player);
        if (styleFor(player, state) !== "magic") {
          combat.setAutocastSpell?.(null);
          combat.setCastSpell?.(null);
        }
        combat.attack(bot.target);
        return "running";
      }
      if (player.getMovementQueue().size() > 0 || peekMovementRequest(player)) return "running";
      const anchor = bot.site.anchor;
      if (!bot.target && !bot.approachNpc &&
          (bot.settled || Math.max(Math.abs(location.getX() - anchor.x), Math.abs(location.getY() - anchor.y)) <= SITE_ARRIVE)) {
        // At the cluster: wait for a target here instead of re-walking onto the centre
        // (a walk to where we stand never completes and would read as a stall).
        bot.settled = true;
        return "running";
      }
      const destination = bot.target?.getLocation() ?? bot.approachNpc?.getLocation() ?? anchor;
      requestMovement(player, destination.getX?.() ?? destination.x, destination.getY?.() ?? destination.y,
        { state, nowMs, z: destination.getZ?.() ?? destination.z ?? 0, reason: "brain_combat_training", basicPather: true });
      return "running";
    },
    stop(ctx) {
      const bot = stateFor(ctx.player);
      // Food and runes are provisioned for training only: take them back, so a bot
      // switching to skilling has a free inventory (the next fight re-provisions).
      const inventory = ctx.player.getInventory?.();
      if (EarnedGear.isEarned(ctx.player)) {
        // Its own: back to the bank, not thrown away.
        for (const itemId of [...(bot.foodIds ?? []), ...(bot.runeIds ?? [])]) EarnedGear.bankAll(ctx.player, itemId);
        bot.foodIds = null;
      } else {
        for (const itemId of [foodId, ...(bot.runeIds ?? [])]) {
          const amount = inventory?.getAmount(itemId) ?? 0;
          if (amount > 0) inventory.deleteNumber?.(itemId, amount);
        }
      }
      bot.runeIds = null;
      dropTarget(ctx.player, bot, ctx.nowMs);
      clearMovementRequest(ctx.player);
      leaveSite(ctx.player, bot);
      bot.position = null;
      bot.retryAt = 0;
      bot.failedTargets = 0;
      if (ctx.state) ctx.state.doorAttempt = null;
    },
    describe(ctx) {
      const bot = stateFor(ctx.player);
      const at = (loc) => (loc ? `${loc.getX?.() ?? loc.x},${loc.getY?.() ?? loc.y}` : "none");
      return `train site=${bot.site ? `${bot.site.id}@${at(bot.site.anchor)}` : "none"} ` +
        `target=${bot.target ? `${bot.target.getDefinition?.()?.getName?.()}@${at(bot.target.getLocation())}` : "none"} ` +
        `approach=${at(bot.approachNpc?.getLocation())} settled=${!!bot.settled} failed=${bot.failedTargets} idle=${bot.lastProgressAt ? `${Math.round((ctx.nowMs - bot.lastProgressAt) / 1000)}s` : "none"}`;
    },
    madeProgress(ctx) {
      const bot = stateFor(ctx.player);
      if (!bot.progressFlag) return false;
      bot.progressFlag = false;
      return true;
    },
  };
  return action;
}

/** Wears a bot's best owned gear for `style` (melee, ranged, magic) now, outside combat (earned gear). */
function dressBest(player, style) {
  return dresser ? dresser(player, style) : false;
}

module.exports = {
  dressBest, createTrainCombatAction };
