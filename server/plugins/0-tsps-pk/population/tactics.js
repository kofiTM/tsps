"use strict";
// How skilled PKers fight, on top of tsps's own PvP brain. Every build has its own way to KO, read
// from the bot's own kit (what it wields and carries), and a PKer has each habit as often as their
// skill (0-100) says; a bot without a skill is left to tsps's brain as it is.
// - XP drops. A player sees the damage of their own hit as an XP drop before the hitsplat, so they
//   know where the target's HP is going; the habits below read the target's HP that way. A hit
//   that kills on its own wastes no special.
// - KO planning. Of every special the bot carries (melee, ranged or magic; a granite maul's instant
//   swing; a stack of a special and an instant one, or two instant ones), one that can KO goes on
//   the tick it can: at once when it's instant, on the tick the attack goes out otherwise (a
//   "1-tick": tsps runs a bot's brain before its combat each tick, so the special's weapon comes out
//   as it swings, too late for the target to eat). tsps's own specials wait for that tick too. A
//   ranged or magic build runs in for a melee special. A melee special also needs a fair chance to land the KO
//   (`ko.chanceAbove`): its hits' accuracy against the target's defence, each hit 0 to its max, so a
//   bot holds a dragon dagger special it would likely splash on a tank. Builds without a special KO
//   with their biggest hit through tsps's own style switch, which gets the XP drops too.
// - Special energy: a healthy target (above `healthyAbove` of their Hitpoints) gets no special but
//   one that can KO, as PKers wait for spec range. Once they're hurt, what the biggest-hitting
//   special costs is kept for a KO and the rest is spent as the attack comes ready. Low on food, the
//   kept energy goes in too, at the first chance and by the last bite whatever the target's HP (dump).
// - Heavy hits: a melee build's weapon that hits harder than its main one (a godsword, an anchor, an
//   F2P rune 2h; never a granite maul, a dragon dagger or claws) comes out for a plain KO hit when no
//   special can KO, and now and then for a stretch of plain hits while it does about as much a tick
//   against that target as the main weapon does (heavy). A ranged build's slow melee spec weapon (an
//   AGS, a warhammer) is a rusher's finisher once its energy is spent (rush).
// - Spacing: a ranged or magic build steps back out of a melee opponent's reach after its attacks
//   instead of trading hits next to them.
// - Seeing it coming: tsps's bots eat when a lethal hit is on its way, its roll read before the
//   splat. A PKer here eats on what a player sees instead: the opponent's swing or special as it
//   starts, before its splat, when that weapon could take them down; as often and as fast as their
//   skill lets them, so a weaker one misses it or is too late.
// - Staying out of their burst: off PID, where a swing can't be answered, a skilled PKer eats to stay
//   above what the opponent could take off at once ("wary"): their best special while the specials
//   seen of them leave the energy for it, or their weapon's max hit.
// The habits come in through tsps's own events (its bots' PvP turn, eating turn, special and pressure
// calls; CUSTOM.md, "Events we added to tsps"); install() says which parts are on.
const path = require("node:path");
const { listen } = require("./events");

const REGISTRY = Symbol.for("tsps-population.pk-tactics");
const KIT_MS = 5000;
const MAX_HIT_MS = 1800;
// A skilled F2P PKer eats at this many Hitpoints, at once. tsps's own F2P bots cross 36 (computeEatThreshold) and
// then wait for one more hit, which leaves them about here for an average hit: the same point, without the wait.
const F2P_EAT_AT = 24;
// The burst a PKer stays out of is read again after this long (about a tick: a switch is seen as it's made).
const DANGER_MS = 500;
// A close-in (rush) is wanted again on every brain tick it still is; one not asked for this long is over.
const RUSH_MS = 700;
// A player sitting in reach of a KO who hasn't eaten for this many ticks (forgot, or is risking it) gets one
// tried at a lower bar: a high roll of OPPORTUNE of its max, where a plausible one is otherwise wanted.
const OPPORTUNE_TICKS = 4;
const OPPORTUNE = 0.9;
// A spare special this soon after the last is a row of them (a dragon dagger's next, 4 ticks on).
const CHAIN_MS = 6000;
// A spec weapon shown as bait stays in hand this long (2 to 3 ticks), and a bot baits a target once in BAIT_EVERY_MS at most.
const BAIT_MS = [1200, 1900];
const BAIT_EVERY_MS = 15000;
const SWITCHBACK_MS = [700, 1300];
// A heavy weapon's KO hit (heavyKo) is held out this long, through its swing on the attack tick.
const HEAVY_SWING_MS = 900;
// A rusher's melee finisher comes out within a step of the target's reach: a melee swing steps in (a tile a
// tick walking, two running) and lands on the same tick, so from 2 tiles walking or 3 running.
const rushReach = (player) => 1 + (player.getMovementQueue?.()?.isRunToggled?.() === true ? 2 : 1);
// A swing seen this many ticks ago is over (a magic one from afar lands 4 ticks on).
const SWING_TICKS = 5;
// tsps's finisher test: a KO needs a plausible high roll (this share of the max hit), not the max.
const PLAUSIBLE = 0.75;
const REACH_TILES = { melee: 1, ranged: 7, magic: 10 };
// tsps's escape teleports below this Wilderness level (PvpDefensiveActionNode's RETREAT_TELEPORT_LEVEL) and runs
// on foot above it.
const TELEPORT_BELOW = 20;
// tsps runs a bot's brain every tick near a real player and every few far from them all (its LOD); a longer
// gap than this is a bot that was out of combat, not its stride.
const MAX_BRAIN_GAP = 4;

const clamp01 = (value) => Math.max(0, Math.min(1, value));
const ramp = (skill, { from, to } = { from: 0, to: 100 }) => clamp01((skill - from) / Math.max(1, to - from));
const tiles = (a, b) => Math.max(Math.abs(a.getX() - b.getX()), Math.abs(a.getY() - b.getY()));

/** tsps's server code, by its path under src/main/typescript/elvarg (as tsps's own plugins load it). */
const core = (file) => require(path.join(__dirname, "..", "..", "..", "src", "main", "typescript", "elvarg", file));

/** `skillOf(state)`: a bot's skill, or null to leave it to tsps. `data`: pk.json's "tactics".
 *  `buildClassOf(state)`: the bot’s existing PvP build class, or null when unclassified.
 *  `onEvent(kind, state, detail)`: each time a habit acts (xpDrop, noWaste, ko, stack, runIn, saved,
 *  space, wary, run, dump, dumpRisky, heavy, heavyKo, heavyGamble), for tests. `escape(player, pvp, nowMs, food, request)`: how a bot running for it (runForIt, `request` its turn)
 *  leaves, the trip's own escape home; without it, tsps's escape at once. */
function createTactics({ bots, api = null, data, skillOf, buildClassOf = () => null, traitsOf = () => null, offFor = () => null, onEvent = () => {}, escape = null, random = Math.random }) {
  const SA = bots("behaviours/policies/PvpSpecialAttackPolicy.PlayerBots.js");
  const cache = bots("behaviours/policies/PvpCombatRuntimeCache.PlayerBots.js");
  let clearMovementRequest = null;
  try {
    ({ clearMovementRequest } = bots("behaviours/navigation/Navigation.PlayerBots.js"));
  } catch {
    // a bot running for it drops its queued route with its movement alone
  }
  let Wilderness = null;
  try {
    ({ Wilderness } = core("game/content/wilderness/Wilderness"));
  } catch {
    // no running for it
  }
  const { CombatSpecial } = core("game/content/combat/CombatSpecial");
  const { CombatType } = core("game/content/combat/CombatType");
  const { DamageFormulas } = core("game/content/combat/formula/DamageFormulas");
  let Accuracy = null;
  try {
    ({ AccuracyFormulasDpsCalc: Accuracy } = core("game/content/combat/formula/AccuracyFormulasDpsCalc"));
  } catch {
    // KOs go by the plausible high roll alone
  }
  const { PrayerHandler } = core("game/content/PrayerHandler");
  const { ItemDefinition } = core("game/definition/ItemDefinition");
  const { Equipment } = core("game/model/container/impl/Equipment");
  const { Inventory } = core("game/model/container/impl/Inventory");
  const { Location } = core("game/model/Location");
  const { Skill } = core("game/model/Skill");
  const { PrayerData, MagicSpellbook, EffectSpells, ItemIdentifiers } = api?.core ?? {};
  const plans = new Map(Object.entries(data.engagementPlans ?? {}).map(([build, plan]) => [build, {
    ...plan,
    poisonId: ItemIdentifiers?.[plan.poisonWeapon],
    finisherId: ItemIdentifiers?.[plan.finisher],
    pressureSpecs: new Set((plan.pressureSpecials ?? []).map((name) => ItemIdentifiers?.[name])),
  }]));
  const buildOf = (state) => state.pvp?.generatedArchetypeId;
  const planOf = (state) => plans.get(buildOf(state));
  const openers = new WeakMap();
  const { World } = core("game/World");
  const { HitQueue } = core("game/content/combat/hit/HitQueue");
  const { TimerKey } = core("util/timers/TimerKey");
  const { EquipPacketListener } = core("net/packet/impl/EquipPacketListener");
  const { ItemActionPacketListener } = core("net/packet/impl/ItemActionPacketListener");
  let isFood = null;
  let isCombo = () => false;
  try {
    ({ isFoodItem: isFood, isComboFoodItem: isCombo = () => false } = require(path.join(__dirname, "..", "..", "items", "Food.plugin")));
  } catch {
    // no F2P eating of our own
  }
  let prayerFactor = 0.6;
  try {
    prayerFactor = Number(core("game/content/combat/CombatConstants").CombatConstants.PRAYER_DAMAGE_REDUCTION_AGAINST_PLAYERS ?? 0.6);
  } catch {
    // tsps's default against players
  }
  const SPEC_IDS = new Set(cache.SUPPORTED_SPEC_WEAPONS ?? []);
  const VOLATILE = cache.COMBAT_ITEM_IDS?.magicFinisherWeapon;
  const healthyAbove = Number(data.save?.healthyAbove ?? 0.6);
  const koChanceAbove = Number(data.ko?.chanceAbove ?? 0);
  const eatUpTo = Number(data.wary?.eatUpTo ?? 0.75);
  const keepFood = Number(data.wary?.keepFood ?? 2);
  const spaceTiles = data.space?.tiles ?? [3, 4];

  const HABITS = ["notice", "ko", "save", "space", "wary", "finish", "potions", "pid", "venge", "bait", "react", "run", "dump", "heavy"];
  const habitsBySkill = new Map();
  /** How often a PKer of `skill` uses each habit (pk.json "tactics": a ramp of skill for each), less
   *  any `off` (for tests: offFor(state) names habits a bot goes without). */
  function habitsOf(skill, off = null) {
    const key = `${Math.round(skill)}|${off ?? ""}`;
    let habits = habitsBySkill.get(key);
    if (!habits) {
      const without = new Set(String(off ?? "").split(",").filter(Boolean));
      const rampOf = (name) => (name === "save" && without.has("saveold") ? { ...data.save, from: 25, to: 85 }
        : name === "ko" && without.has("koold") ? { ...data.ko, from: 10, to: 85 } : data[name]);
      habits = Object.freeze(Object.fromEntries(HABITS.map((name) => [name, !data[name] || data[name].off || without.has(name) ? 0 : ramp(Math.round(skill), rampOf(name))])));
      habitsBySkill.set(key, habits);
    }
    return habits;
  }
  const habitsFor = (state, skill) => habitsOf(skill, offFor(state));
  /** Whether a bot goes without one of the rules below (offFor(state), as habits; for tests). */
  const without = (state, name) => String(offFor(state) ?? "").split(",").includes(name);
  const riskSettings = data.riskTaking;
  const risksByBuild = new Map(Object.entries(riskSettings?.byBuild ?? {}).map(([build, settings]) =>
    [build, { ...riskSettings, ...settings }]));
  const riskOf = (state) => riskSettings && !without(state, "risk") ? risksByBuild.get(buildOf(state)) ?? riskSettings : null;
  // Risk-taking by personality and skill (Luka 11-23: "some bots eat slower ... some personalities and PK skilled
  // bots much better"). How bold a bot is comes from its personality's `risk` (riskTaking.lean): at `calm` it eats
  // where it would and never gambles, at `bold` it eats later by eatMargin and gambles on a KO as often as `chance`
  // says, past `bold` more of both; below `calm` (a tank, a rat) it eats sooner instead. A bot with no personality
  // is `bold`. How well it picks its gambles comes from its skill (riskTaking.picky): a picky one skips a bite for
  // a KO only when the KO is likely (goodRoll) and their best hit can't take it down first, and never sits in their
  // burst on a bold margin; one below it gambles on any KO chance, as often as its boldness says.
  const leanOf = (state) => {
    const risk = traitsOf(state)?.risk;
    const { calm = 0.2, bold = 0.5 } = riskSettings?.lean ?? {};
    return typeof risk === "number" ? (risk - calm) / Math.max(0.01, bold - calm) : 1;
  };
  const pickyOf = (skill) => (riskSettings?.picky && skill != null ? ramp(skill, riskSettings.picky) : 0);
  /** The share of its Hitpoints a bot eats later by (more than 0) or sooner by (less): eatMargin by its boldness.
   *  `inBurst`: the margin it keeps inside their burst, where a picky bot never eats late. */
  function eatMarginOf(state, skill, inBurst = false) {
    const risk = riskOf(state);
    if (!risk) return 0;
    const margin = Number(risk.eatMargin ?? 0) * leanOf(state);
    return inBurst && margin > 0 ? margin * (1 - pickyOf(skill)) : margin;
  }

  // Eating as players eat, by skill and personality (pk.json tactics.eating): tsps's bots eat on the tick a
  // lethal hit lands (it reads the hit before its splat, which no player can) and at the same HP every time.
  // Here that tick-eat is a veteran's or elite's now and then, as often as their skill and their personality's
  // `careful` say (at most tickEat.most); each bite picks where the next one goes (their eat point give or
  // take spread, wider for a weaker PKer, never above ceiling); and once hit, they take a tick or few to reach
  // for food (reactTicks, by skill). With `react` (pk.json tactics.react) a PKer reads no roll at all: it eats
  // on the swings it sees coming instead (react(), below), as a player does.
  const eating = data.eating ?? null;
  const tickEatChance = (state, skill) => {
    const careful = Number(traitsOf(state)?.careful ?? 1);
    return Math.min(Number(eating.tickEat?.most ?? 0.6), ramp(skill, eating.tickEat) * Number(eating.tickEat?.most ?? 0.6) * careful);
  };
  const between = ([atZero, atHundred], skill) => atZero + (atHundred - atZero) * clamp01(skill / 100);
  const eatOffset = (skill) => (random() * 2 - 1) * between(eating.spread ?? [0, 0], skill);
  const eatProfiles = new WeakMap();
  /** `profile` with its tick-eat chance at `chance` (two decimals), frozen and kept. */
  function withTickEat(profile, chance) {
    const key = Math.round(chance * 100);
    let byKey = eatProfiles.get(profile);
    if (!byKey) eatProfiles.set(profile, (byKey = new Map()));
    let own = byKey.get(key);
    if (!own) byKey.set(key, (own = Object.freeze({ ...profile, tickEatChance: key / 100 })));
    return own;
  }

  const maxHp = (player) => Math.max(1, Number(player?.getSkillManager?.()?.getMaxLevel?.(Skill.HITPOINTS) ?? 99));
  // Dharok's set (tsps's Wretched Strength, DharoksArmour.EquipmentEffects) scales a melee hit after its roll, by
  // 1 + missing HP x max HP / 10,000, which tsps's max-hit formula leaves out: a player reads it off the set and the
  // HP bar (an axe at 10 HP hits nearly twice as hard). `state`: the bot reading it, for its test switches.
  let fullDharoks = () => false;
  try {
    const { CombatFactory } = core("game/content/combat/CombatFactory");
    if (typeof CombatFactory?.fullDharoks === "function") fullDharoks = (who) => CombatFactory.fullDharoks(who) === true;
  } catch {
    // a Dharok's hit reads as any other
  }
  function meleeMax(who, state) {
    const max = DamageFormulas.calculateMaxMeleeHit(who, false);
    if (!fullDharoks(who) || (state && without(state, "dharok"))) return max;
    const most = maxHp(who);
    return max * (1 + (Math.max(0, most - Number(who.getHitpoints?.() ?? most)) * most) / 10000);
  }
  const styleOf = (type) => (type === CombatType.MELEE ? "melee" : type === CombatType.RANGED ? "ranged" : "magic");
  const prays = (player, type) => player?.getPrayerActive?.()?.[PrayerHandler.getProtectingPrayer(type)] === true;
  const frozen = (player) => player?.getTimers?.()?.has?.(TimerKey.FREEZE) === true;

  /** The target as the bot sees it, with `hp` hitpoints (what its XP drops say is left). */
  function withHitpoints(target, hp) {
    return new Proxy(target, {
      get(real, key) {
        if (key === "getHitpoints") return () => hp;
        const value = Reflect.get(real, key, real);
        return typeof value === "function" ? value.bind(real) : value;
      },
    });
  }

  // XP drops: the damage of the bot's own hits still on their way, the ones it noticed (one roll per
  // hit). tsps keeps its hit queue's lists to itself; renamed, the habit is off (nothing in flight).
  const noticed = new WeakMap();
  const sees = (key, notice) => {
    let seen = noticed.get(key);
    if (seen === undefined) {
      seen = random() < notice;
      noticed.set(key, seen);
    }
    return seen;
  };
  function inFlight(player, target, notice, throughCycle = Infinity) {
    const queue = target.getCombat?.()?.getHitQueue?.();
    const hits = queue?.pendingHits;
    const splats = queue?.pendingDamage;
    if (!Array.isArray(hits) || !Array.isArray(splats)) return 0;
    let damage = 0;
    for (const entry of hits) {
      const hit = entry?.hit;
      if (hit?.getAttacker?.() !== player || Number(entry.revealCycle ?? 0) > throughCycle || !sees(hit, notice)) continue;
      const type = hit.getProtectionType?.() ?? hit.getCombatType?.();
      const prayed = hit.hasAppliedImpactProtection?.() !== true && hit.bypassesProtectionPrayer?.() !== true &&
        type !== undefined && prays(target, type);
      const delays = hit.getHitDelays?.();
      const splats = hit.getHits?.();
      const landedByThen = Number.isFinite(throughCycle) && delays?.length && Array.isArray(splats)
        ? splats.reduce((sum, splat, index) => Number(entry.revealCycle ?? 0) + (delays[index] ?? 0) <= throughCycle
          ? sum + Number(splat.getDamage?.() ?? 0) : sum, 0)
        : Number(hit.getTotalDamage?.() ?? 0);
      damage += landedByThen * (prayed ? prayerFactor : 1);
    }
    for (const splat of splats) {
      if (splat?.getSource?.() === player && sees(splat, notice)) damage += Number(splat.getDamage?.() ?? 0);
    }
    return Math.floor(damage);
  }

  // Seeing it coming: a player sees an opponent's swing (a special's too) as it starts and its hitsplat as
  // it lands, and in between can still eat: a melee swing by an opponent processed after them (PID) lands
  // next tick, a ranged or magic one when it arrives. The latest swing at each player, with every part of
  // a stack (a special and an instant one on the same tick). `seeing`: tsps's combat events reach us.
  const swings = new WeakMap();
  let seeing = false;
  function usesZerkerTactics(state) {
    return state.pvp.preferredCombatStyle !== "hybrid" && buildClassOf(state) === "zerker";
  }

  /** Apply the ordinary melee boosts together when a committed melee swing uses the low-level prayer set. */
  function meleePrayers({ attacker, target, method } = {}) {
    if (method?.type?.() !== CombatType.MELEE || attacker?.isPlayerBot?.() !== true || target?.isPlayer?.() !== true) return;
    const state = getActiveBotRuntime?.()?.runtime?.botStatesByName?.get?.(attacker.getUsername?.());
    if (state?.mode !== "pvp" || !state.pvp || skillOf(state) == null || !usesZerkerTactics(state)) return;
    if ((attacker.getSkillManager?.()?.getCurrentLevel?.(Skill.PRAYER) ?? 0) <= 0) return;
    const { ULTIMATE_STRENGTH, INCREDIBLE_REFLEXES, PIETY, CHIVALRY, ZEAL } = PrayerHandler;
    const active = (id) => PrayerHandler.isActivated?.(attacker, id) === true;
    if ((active(ULTIMATE_STRENGTH) && active(INCREDIBLE_REFLEXES)) || active(PIETY) || active(CHIVALRY) || active(ZEAL)) return;
    const usable = (id) => {
      const prayer = PrayerData?.prayerData?.get(id);
      return prayer && PrayerHandler.canUse?.(attacker, prayer, false);
    };
    if (!usable(ULTIMATE_STRENGTH) || !usable(INCREDIBLE_REFLEXES) || usable(PIETY) || usable(CHIVALRY)) return;
    PrayerHandler.activatePrayerPrayerId(attacker, ULTIMATE_STRENGTH);
    PrayerHandler.activatePrayerPrayerId(attacker, INCREDIBLE_REFLEXES);
    // KO estimates can have cached a roll earlier in this cycle, before these prayers.
    Accuracy?.clearRollCache?.(attacker);
    if (active(ULTIMATE_STRENGTH) && active(INCREDIBLE_REFLEXES)) onEvent("meleePrayerPair", state);
  }

  function sawSwing(attacker, target, method) {
    if (attacker?.isPlayer?.() !== true || target?.isPlayer?.() !== true) return;
    const cycle = World.getProcessCycle();
    const nowMs = Date.now();
    const weaponId = cache.getWeaponId(attacker);
    const opener = openers.get(attacker);
    if (opener?.target === target && weaponId === opener.weaponId) {
      opener.attempts++;
      onEvent("poisonJab", opener.state, { weaponId });
    }
    const swing = method ?? attacker.getCombat?.()?.resolveMethodForCurrentCycle?.();
    const type = swing?.type?.();
    const armed = attacker.isSpecialActivated?.() === true ? CombatSpecial.getForWeaponId(weaponId) : null;
    const specialMethod = armed?.getCombatMethod?.();
    // A weapon resolver may supply its own explicit special method. An unrelated
    // attack, such as a manual spell cast while a spec is armed, is ordinary.
    const special = specialMethod && (swing === specialMethod ||
      (swing?.special === true && type === specialMethod.type?.())) ? armed : null;
    // The equipped special's native max already includes its damage traits.
    const nativeMax = special
      ? DamageFormulas.sourceHitBounds?.(attacker, type, target)?.maximum ?? DamageFormulas.sourceMaxHit?.(attacker, type)
      : undefined;
    const perHit = nativeMax ?? (type === CombatType.MELEE ? DamageFormulas.calculateMaxMeleeHit(attacker, Boolean(special))
      : type === CombatType.RANGED ? DamageFormulas.calculateMaxRangedHit(attacker, Boolean(special))
      : Number((special ? undefined : DamageFormulas.getMagicMaxhit?.(attacker, undefined, target)) ??
        DamageFormulas.calculateMaxMagicHit?.(attacker, undefined, Boolean(special))) || 30);
    const group = Number(special?.getMetadata?.()?.finisherDamageMultiplier ?? 1);
    const base = perHit * (Number.isFinite(group) && group > 0 ? group : 1);
    let max = !special && type === CombatType.MELEE ? meleeMax(attacker, null) : base;
    if (type === CombatType.RANGED) {
      const request = { attacker, target, maxHit: max };
      api?.emitCustomEvent?.("combat:enchanted-bolt-max-hit", request);
      if (Number.isFinite(request.maxHit) && request.maxHit > max) max = request.maxHit;
    }
    const traits = special?.getTraits?.();
    const part = { special: Boolean(special), type, max, base,
      protectedAtLaunch: traits?.ignoreProtectionPrayer !== true && prays(target, type),
      remaining: Math.max(1, Number(traits?.hitCount ?? 1)) };
    const observed = swings.get(target) ?? [];
    const previous = observed.at(-1);
    const recent = observed.filter((swing) => cycle - swing.cycle <= SWING_TICKS &&
      swing.parts.some((part) => part.remaining > 0));
    const last = recent.at(-1);
    if (last?.attacker === attacker && last.cycle === cycle) last.parts.push(part);
    else {
      const ranged = type === CombatType.RANGED;
      const repeated = ranged && previous?.attacker === attacker && previous.weaponId === weaponId &&
        previous.cycle < cycle && previous.parts.every((part) => part.type === CombatType.RANGED);
      recent.push({ attacker, cycle, weaponId, repeatFrom: repeated ? previous.cycle : undefined,
        rangedReach: ranged ? swing.attackDistance?.(attacker) ?? REACH_TILES.ranged : 0, reactAt: undefined, parts: [part] });
    }
    swings.set(target, recent);
    if (special) {
      const drain = specialCost(special, weaponId);
      specsSeen.set(target, { attacker, energy: energySeen(target, attacker, nowMs) - drain, at: nowMs });
    }
    if (type === CombatType.MELEE && weaponId > 0) {
      let seen = meleeSeen.get(target);
      if (!seen || seen.attacker !== attacker) meleeSeen.set(target, (seen = { attacker, weapons: new Map() }));
      seen.weapons.set(weaponId, nowMs);
    }
  }

  // The melee weapons a player has seen their opponent swing (the maul a rusher switches to): one swung in the
  // last few minutes is theirs to switch to again, as a player remembers it for the rest of the fight.
  const meleeSeen = new WeakMap();
  const MELEE_SEEN_MS = 180_000;
  function sawMelee(player, opponent, weaponId, nowMs) {
    const seen = meleeSeen.get(player);
    const at = seen?.attacker === opponent ? seen.weapons.get(weaponId) : undefined;
    return at !== undefined && nowMs - at < MELEE_SEEN_MS;
  }
  // A player can't see their opponent's special energy but counts their specials: what's left of it after the
  // ones seen, as it comes back (10% every 30 s); a full bar until one is seen.
  const specsSeen = new WeakMap();
  function energySeen(player, opponent, nowMs) {
    const seen = specsSeen.get(player);
    if (!seen || seen.attacker !== opponent) return 100;
    return Math.max(0, Math.min(100, seen.energy + (nowMs - seen.at) / 3000));
  }
  function sawSplat(target, hit) {
    if (hit?.isReflected?.()) return;
    const attacker = hit?.getSource?.();
    const cycle = World.getProcessCycle();
    for (const swing of swings.get(target) ?? []) {
      if (swing.attacker !== attacker || cycle - swing.cycle > SWING_TICKS) continue;
      const part = swing.parts.find((part) => part.remaining > 0);
      if (!part) continue;
      part.remaining--;
      break;
    }
  }

  /** Estimate the remaining threat from the weapon and stats observed when the attack started. */
  function swingMax(swing, player, state) {
    let total = 0;
    for (const part of swing.parts) {
      if (part.remaining <= 0) continue;
      let max = part.type === CombatType.MELEE && without(state, "dharok") ? part.base : part.max;
      if (prays(player, part.type)) max *= prayerFactor;
      total += Number(max) || 0;
    }
    return total;
  }

  // A kit: the specials a player wields or carries, each with its style, cost and whether it swings
  // at once (tsps's bypassAttackDelay trait, the granite maul's). Cached a few seconds: a switch only
  // moves them between hand and inventory.
  const kits = new WeakMap();
  const specialCost = (special, weaponId) => Number(special.getDrainAmountForWeaponId?.(weaponId) ?? special.getDrainAmount?.() ?? 100);

  function fightingSpecial(weaponId) {
    if (!(weaponId > 0)) return null;
    const special = CombatSpecial.getForWeaponId(weaponId);
    return special && (SPEC_IDS.has(weaponId) || special.getIdentifiers?.().some((id) => SPEC_IDS.has(id))) &&
      special.getTraits?.()?.skipAttack !== true ? special : null;
  }

  function kitOf(player, nowMs) {
    const cached = kits.get(player);
    if (cached && nowMs < cached.until) return cached.specials;
    const ids = new Set([cache.getWeaponId(player),
      ...(player.getInventory?.()?.getItems?.() ?? []).map((item) => item?.getId?.())]);
    const specials = [];
    for (const weaponId of ids) {
      const special = fightingSpecial(weaponId);
      const type = special?.getCombatMethod?.()?.type?.();
      if (!special || type === undefined) continue;
      specials.push({
        weaponId,
        special,
        type,
        style: styleOf(type),
        instant: special.getTraits?.()?.bypassAttackDelay === true,
        drain: specialCost(special, weaponId),
      });
    }
    kits.set(player, { until: nowMs + KIT_MS, specials });
    return specials;
  }

  // A special's max hit with its weapon in hand: tsps's own projection from its finisher test (the
  // current max hit, scaled by the switched weapon's strength bonus). Cached briefly per weapon.
  const maxHits = new WeakMap();
  function specMax(player, option, specAmmoId, nowMs) {
    const cycle = World.getProcessCycle();
    let byWeapon = maxHits.get(player);
    if (byWeapon?.cycle !== cycle) maxHits.set(player, (byWeapon = { cycle, values: new Map() }));
    const key = `${option.weaponId}:${specAmmoId}:${cache.getWeaponId(player)}:${cache.getAmmoId?.(player) ?? -1}`;
    const cached = byWeapon.values.get(key);
    if (cached !== undefined) return cached;
    const { special, weaponId, type } = option;
    const bonusIndex = type === CombatType.MELEE ? 0 : type === CombatType.RANGED ? 1 : 2;
    const bonusFor = (id) => (id > 0 ? Number(ItemDefinition.forId(id)?.getBonuses?.()?.[10 + bonusIndex] ?? 0) : 0);
    const current = cache.getWeaponId(player);
    const currentBonus = Number(player.getBonusManager?.()?.getOtherBonus?.()?.[bonusIndex] ?? 0);
    let projected = currentBonus;
    if (current !== weaponId) {
      projected += bonusFor(weaponId) - bonusFor(current);
      if (ItemDefinition.forId(weaponId)?.isDoubleHanded?.()) projected -= bonusFor(player.getEquipment?.()?.get?.(Equipment.SHIELD_SLOT)?.getId?.() ?? -1);
    }
    if (type === CombatType.RANGED && specAmmoId > 0) projected += bonusFor(specAmmoId) - bonusFor(cache.getAmmoId?.(player) ?? -1);
    let max = 0;
    if (type === CombatType.MAGIC) {
      if (weaponId === VOLATILE) max = DamageFormulas.getVolatileNightmareStaffBaseMaxHit(player) * (1 + projected / 100);
    } else {
      const base = type === CombatType.MELEE ? DamageFormulas.calculateMaxMeleeHit(player, false) : DamageFormulas.calculateMaxRangedHit(player, false);
      max = Math.max(0, (base - 0.5) * Math.max(0, projected + 64) / Math.max(1, currentBonus + 64) + 0.5) * Number(special.getStrengthMultiplier?.() ?? 1);
    }
    const multiplier = Number(special.getMetadata?.()?.finisherDamageMultiplier ?? 1);
    max *= Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1;
    byWeapon.values.set(key, max);
    return max;
  }

  /** A melee weapon's max hit with it in hand: specMax's projection, without a special. */
  function meleeMaxWith(player, weaponId) {
    const bonusFor = (id) => (id > 0 ? Number(ItemDefinition.forId(id)?.getBonuses?.()?.[10] ?? 0) : 0);
    const current = cache.getWeaponId(player);
    const currentBonus = Number(player.getBonusManager?.()?.getOtherBonus?.()?.[0] ?? 0);
    let projected = currentBonus;
    if (current !== weaponId) {
      projected += bonusFor(weaponId) - bonusFor(current);
      if (ItemDefinition.forId(weaponId)?.isDoubleHanded?.()) projected -= bonusFor(player.getEquipment?.()?.get?.(Equipment.SHIELD_SLOT)?.getId?.() ?? -1);
    }
    const base = DamageFormulas.calculateMaxMeleeHit(player, false);
    return Math.max(0, (base - 0.5) * Math.max(0, projected + 64) / Math.max(1, currentBonus + 64) + 0.5);
  }

  const weaponTypes = new Map();
  /** The combat style a weapon fights with (its weapon interface's). */
  function typeOfWeapon(id) {
    if (!weaponTypes.has(id)) weaponTypes.set(id, cache.classifyWeaponInterface?.(ItemDefinition.forId(id)?.getWeaponInterface?.()) ?? null);
    return weaponTypes.get(id);
  }

  // A ranged build's melee finisher: the hardest-hitting melee weapon without a special it wields or
  // carries (an obby rusher's maul), with its max hit. Cached a few seconds, as kits are.
  const finishers = new WeakMap();
  function finisherOf(player, nowMs) {
    const cached = finishers.get(player);
    if (cached && nowMs < cached.until) return cached.finisher;
    let finisher = null;
    const ids = [cache.getWeaponId(player), ...(player.getInventory?.()?.getItems?.() ?? []).map((item) => Number(item?.getId?.() ?? -1))];
    for (const id of new Set(ids)) {
      if (!(id > 0) || fightingSpecial(id) || typeOfWeapon(id) !== CombatType.MELEE) continue;
      const max = meleeMaxWith(player, id);
      if (!finisher || max > finisher.max) finisher = { weaponId: id, max };
    }
    finishers.set(player, { until: nowMs + KIT_MS, finisher });
    return finisher;
  }

  /** A ranged build's melee spec weapon that hits hard without its special too (a godsword, a warhammer, an anchor:
   *  heavy.slowTicks ticks a swing or slower, never one whose special swings at once), once the energy for its
   *  special is spent: its plain hit is a finisher too, as PKers hit with an AGS out of special. A dragon dagger's or
   *  claws' plain hits are weak (4 ticks). With its max hit; null while its special is there to use. */
  function plainFinisherOf(player, nowMs) {
    const energy = Number(player.getSpecialPercentage?.() ?? 0);
    let finisher = null;
    for (const option of kitOf(player, nowMs)) {
      if (option.type !== CombatType.MELEE || option.instant || energy >= option.drain) continue;
      if (Number(ItemDefinition.forId(option.weaponId)?.getAttackSpeed?.() ?? -1) < Number(data.heavy?.slowTicks ?? 5)) continue;
      const max = meleeMaxWith(player, option.weaponId);
      if (!finisher || max > finisher.max) finisher = { weaponId: option.weaponId, max, special: true };
    }
    return finisher;
  }

  function rangedFinisher(player, state, nowMs) {
    const planned = planOf(state);
    if (planned) {
      const weaponId = planned.finisherId;
      return ownsWeapon(player, weaponId) ? { weaponId, max: meleeMaxWith(player, weaponId) } : null;
    }
    const plain = finisherOf(player, nowMs);
    const special = without(state, "heavyko") ? null : plainFinisherOf(player, nowMs);
    return !plain || special?.max > plain.max ? special : plain;
  }

  const ownsWeapon = (player, id) => id > 0 &&
    (cache.getWeaponId(player) === id || Number(player.getInventory?.()?.getSlotForItemId?.(id) ?? -1) >= 0);

  /** Rushing, as rushers finish (an obby rusher, a knife pure with a maul). Once the build's melee finisher
   *  could KO the target (its max against their HP), the bot puts the pressure on: from however far, it
   *  closes to within a swing's reach (rushReach) with its ranged weapon still in hand and stays there
   *  (closeIn, on the controller's tick; no spacing meanwhile), throwing as it goes. On the tick its attack
   *  goes out with the KO likely (a plausible high roll of its max, or its max while they can't eat), the
   *  finisher comes out and swings: a melee swing steps in and lands that same tick, too late to eat against
   *  (a 1-tick); a target sitting low gets it at a lower bar, as often as the bot's personality gambles.
   *  Against a tick-eater it waits for PID, as a melee KO special does, unless they can't eat; none into
   *  vengeance. A spec weapon's plain hit out of special (plainFinisherOf) goes the same way. PvpSpecWeaponPolicy
   *  puts it away after the swing. The KO window's rolls are planKo's. True when the finisher came out. */
  function rush(ctx, hpLeft, habits) {
    const { player, state, target, nowMs } = ctx;
    const pvp = state.pvp;
    if (pvp.preferredCombatStyle === "hybrid" || without(state, "finisher") || !(hpLeft > 0) || frozen(player) ||
        pvp.retreat || player.isSpecialActivated?.() === true) return false;
    const main = Number(pvp.generatedPrimaryWeaponId ?? -1);
    if (main <= 0 || typeOfWeapon(main) === CombatType.MELEE) return false;
    const finisher = rangedFinisher(player, state, nowMs);
    if (!finisher) return false;
    const max = finisher.max * (prays(target, CombatType.MELEE) ? prayerFactor : 1);
    if (max < hpLeft) return false;
    const eatLocked = !without(state, "eatwindow") && target.getTimers?.()?.has?.(TimerKey.FOOD) === true;
    koWindow(pvp, state, target, hpLeft, habits);
    if ((!pvp.tacticsKoGo && !eatLocked) || (pvp.tacticsKoVenge && venged(target))) return false;
    const gamble = pvp.tacticsKoGamble === true && sitting(target);
    pvp.tacticsRush = { target, until: nowMs + RUSH_MS, reach: rushReach(player) };
    if (tiles(player.getLocation(), target.getLocation()) > rushReach(player)) {
      onEvent("rushWant", state);
      return false;
    }
    if (!attackDue(player, state) || (eatLocked ? max : (gamble ? OPPORTUNE : PLAUSIBLE) * max) < hpLeft) return false;
    if (!eatLocked && pvp.tacticsKoPid && tickEater(target) && !hasPid(player, target)) return false;
    if (!wield(player, state, { weaponId: finisher.weaponId, type: CombatType.MELEE })) return false;
    cache.equipStyleGear?.(player, CombatType.MELEE);
    if (!without(state, "style")) useMeleeStyle(player);
    player.getCombat?.()?.setCastSpell?.(null);
    player.getCombat?.()?.setAutocastSpell?.(null);
    if (finisher.special) {
      // Held through its swing: a spec weapon in hand without its special goes back at once otherwise (tsps's
      // switch-back after a special waits too).
      pvp.holdWeaponUntil = nowMs + HEAVY_SWING_MS;
      pvp.specSwitchbackAt = pvp.holdWeaponUntil;
      pvp.nextSwitchbackCheckAt = pvp.holdWeaponUntil;
    }
    const kind = !eatLocked && PLAUSIBLE * max < hpLeft ? "gamble" : "rush";
    onEvent(finisher.special ? (kind === "gamble" ? "heavyGamble" : "heavyRush") : kind, state, { weaponId: finisher.weaponId });
    return true;
  }

  /** Closing in (rush, planKo): a step toward the target, to within the reach asked for (a melee swing's, or
   *  a ranged or magic special's range), the main weapon still in hand. */
  function closeIn(controller, player, state, target, nowMs) {
    const kite = controller.freezeAndKiteNode;
    const regions = kite?.regionManager;
    if (typeof kite?.moveCombatStep !== "function" || !regions || frozen(player) || state.pvp.retreat) return;
    const at = player.getLocation();
    const there = target.getLocation?.();
    if (!there || at.getZ() !== there.getZ()) return;
    const now = tiles(at, there);
    if (now <= Number(state.pvp.tacticsRush?.reach ?? rushReach(player))) return;
    const choices = [];
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        const tile = new Location(at.getX() + dx, at.getY() + dy, at.getZ());
        const away = tiles(tile, there);
        if (away < 1 || away >= now || regions.blocked(tile, player.getPrivateArea?.()) || regions.isWater?.(tile)) continue;
        choices.push({ tile, away });
      }
    }
    choices.sort((a, b) => a.away - b.away);
    const cycle = World.getProcessCycle();
    for (const { tile } of choices.slice(0, 4)) {
      if (!kite.moveCombatStep(player, tile.getX(), tile.getY(), { state, nowMs, basicPather: false, maxRouteSegmentTiles: 2, reason: "tactics_rush" })) continue;
      state.pvp.lastCombatStep = {
        target, targetX: there.getX(), targetY: there.getY(), reason: "tactics_rush",
        fromX: at.getX(), fromY: at.getY(), x: tile.getX(), y: tile.getY(), holding: true, nextMoveCycle: cycle + 1,
      };
      onEvent("rushIn", state);
      return;
    }
  }

  /** Ranged on rapid, as PKers fight (an attack a tick sooner): tsps leaves its bots on a weapon's first style
   *  (accurate) and remembers the style chosen for each kind of weapon, so once picked it stays. */
  function rapid(player) {
    const weaponId = cache.getWeaponId(player);
    if (typeOfWeapon(weaponId) === CombatType.RANGED) cache.useRapidAttackStyle?.(player);
  }

  function useMeleeStyle(player) {
    if (typeOfWeapon(cache.getWeaponId(player)) === CombatType.MELEE) cache.useMeleeAttackStyle?.(player);
  }

  /** A ranged or magic build's melee finisher (a knife pure's obsidian maul) is the rush's (above): tsps's
   *  own style switch doesn't see it, so it doesn't come out at range for the target to see and eat
   *  against. Hybrids switch styles their own way. */
  function gateFinisher(player, state, hpLeft, nowMs) {
    if (state.pvp.preferredCombatStyle === "hybrid" || without(state, "finisher")) return;
    const styles = cache.getPvpCombatSnapshot?.(player, state, nowMs)?.styleCandidatesByType;
    const melee = styles instanceof Map ? styles.get(CombatType.MELEE) : null;
    const main = Number(state.pvp.generatedPrimaryWeaponId ?? -1);
    if (!melee || main <= 0 || melee.weaponId === main || SPEC_IDS.has(melee.weaponId) || typeOfWeapon(main) === CombatType.MELEE) return;
    styles.delete(CombatType.MELEE);
  }

  /** A melee weapon's plain hits against `target` with it in hand: its max (meleeMaxWith's projection), the chance
   *  one lands (the bot's attack roll for the weapon's best style, its bonus projected as koChance's, against the
   *  target's defence roll for that style), its attack speed in ticks and its damage a tick on average (a hit is 0
   *  to its max). Null without tsps's accuracy formulas or the weapon's speed. */
  function plainHits(player, target, weaponId) {
    if (typeof Accuracy?.hitChance !== "function" || typeof Accuracy.defenseMeleeRoll !== "function") return null;
    const definition = ItemDefinition.forId(weaponId);
    const speed = Number(definition?.getAttackSpeed?.() ?? -1);
    if (!(speed > 0)) return null;
    const bonusesOf = (id) => (id > 0 ? ItemDefinition.forId(id)?.getBonuses?.() ?? [] : []);
    const own = bonusesOf(weaponId);
    const style = [0, 1, 2].reduce((best, index) => (Number(own[index] ?? 0) > Number(own[best] ?? 0) ? index : best), 0);
    const current = cache.getWeaponId(player);
    let bonus = Number(player.getBonusManager?.()?.getAttackBonus?.()?.[style] ?? 0);
    if (current !== weaponId) {
      bonus += Number(own[style] ?? 0) - Number(bonusesOf(current)[style] ?? 0);
      if (definition?.isDoubleHanded?.()) bonus -= Number(bonusesOf(player.getEquipment?.()?.get?.(Equipment.SHIELD_SLOT)?.getId?.() ?? -1)[style] ?? 0);
    }
    const lands = Accuracy.hitChance(Math.floor(Accuracy.effectiveAttackLevel(player) * (bonus + 64)), Accuracy.defenseMeleeRoll(target, style));
    const max = meleeMaxWith(player, weaponId);
    return { weaponId, max, lands, speed, perTick: (lands * max) / 2 / speed };
  }

  // A melee build's heavy weapons (heavy): the melee weapons it carries besides its main one that hit harder, a plain
  // max at least heavy.max times the main's (a godsword, an anchor, an F2P rune 2h; not a dragon dagger or claws),
  // never one whose special swings at once (a granite maul's plain hits are a slow weapon's at a scimitar's strength).
  // Each with its plain hits against the target (plainHits), and the main weapon's. Judged with the main weapon in
  // hand, cached a few seconds as kits are; while a heavy weapon is out the last judgement stands.
  const heavies = new WeakMap();
  function heaviesOf(player, target, state, nowMs) {
    const main = Number(state.pvp.generatedPrimaryWeaponId ?? -1);
    if (main <= 0 || typeOfWeapon(main) !== CombatType.MELEE) return null;
    const wielded = cache.getWeaponId(player);
    const cached = heavies.get(player);
    if (cached && cached.target === target && nowMs < cached.until) return cached.value;
    if (wielded !== main && typeOfWeapon(wielded) !== CombatType.RANGED) return cached?.target === target ? cached.value : null;
    const base = plainHits(player, target, main);
    const options = [];
    const seen = new Set([main]);
    for (const item of base ? player.getInventory?.()?.getItems?.() ?? [] : []) {
      const id = Number(item?.getId?.() ?? -1);
      if (!(id > 0) || seen.has(id) || typeOfWeapon(id) !== CombatType.MELEE) continue;
      seen.add(id);
      if (CombatSpecial.getForWeaponId(id)?.getTraits?.()?.bypassAttackDelay === true) continue;
      const hits = plainHits(player, target, id);
      if (!hits || (fightingSpecial(id) && hits.speed < Number(data.heavy?.slowTicks ?? 5))) continue;
      if (hits.max >= Number(data.heavy?.max ?? 1.15) * base.max) options.push(hits);
    }
    const value = { base, options };
    heavies.set(player, { target, until: nowMs + MAX_HIT_MS, value });
    return value;
  }

  /** A heavy weapon in hand for its plain hit on this attack tick, with its style's gear and its hardest-hitting
   *  style, held out for `holdMs` (stowHeavy puts it away after; PvpSpecWeaponPolicy would at once). */
  function swingHeavy(ctx, option, holdMs) {
    const { player, state, nowMs } = ctx;
    if (!wield(player, state, { weaponId: option.weaponId, type: CombatType.MELEE })) return false;
    cache.equipStyleGear?.(player, CombatType.MELEE);
    player.getCombat?.()?.setCastSpell?.(null);
    player.getCombat?.()?.setAutocastSpell?.(null);
    if (!without(state, "style")) useMeleeStyle(player);
    const pvp = state.pvp;
    pvp.holdWeaponUntil = nowMs + holdMs;
    // tsps's switch-back from a spec weapon (as after its special) waits for it too, as for a bait.
    pvp.specSwitchbackAt = pvp.holdWeaponUntil;
    pvp.nextSwitchbackCheckAt = pvp.holdWeaponUntil;
    pvp.tacticsHeavy = { weaponId: option.weaponId };
    return true;
  }

  /** Check the engine's melee reach for a prospective equipped weapon. */
  function reachesWithMelee(player, target, weaponId) {
    const { CombatRange, WeaponProfiles } = api?.core ?? {};
    if (typeof CombatRange?.canReach !== "function" || typeof WeaponProfiles?.meleeAttackDistance !== "function") return false;
    const definition = ItemDefinition.forId(weaponId);
    const items = player.getEquipment().getItems().slice();
    items[Equipment.WEAPON_SLOT] = { getId: () => weaponId, getDefinition: () => definition };
    const loadout = { getEquipment: () => ({ getItems: () => items }), getWeapon: () => definition.getWeaponInterface() };
    const distance = WeaponProfiles.meleeAttackDistance(loadout, 1);
    return CombatRange.canReach(player, { type: () => CombatType.MELEE, attackDistance: () => distance }, target);
  }

  /** A plain KO swing is due only when its weapon can reach and improves the chance to finish. */
  function heavyKo(ctx, habits, found) {
    const { player, state, target, nowMs } = ctx;
    const pvp = state.pvp;
    // Count only our visible XP that can land by the melee swing's impact turn.
    const cycle = World.getProcessCycle();
    const queue = target.getCombat?.()?.getHitQueue?.();
    const offPid = queue?.hasProcessed?.(cycle) === true || !hasPid(player, target);
    const hpLeft = Number(target.getHitpoints?.() ?? 0) - inFlight(player, target, habits.notice, cycle + Number(offPid));
    if (!(hpLeft > 0)) return false;
    const protection = prays(target, CombatType.MELEE) ? prayerFactor : 1;
    const maxOf = (option) => Math.floor(option.max * protection);
    const reachable = found.options.filter((option) => maxOf(option) >= hpLeft && reachesWithMelee(player, target, option.weaponId));
    if (reachable.length === 0) return false;
    const eatLocked = !without(state, "eatwindow") && target.getTimers?.()?.has?.(TimerKey.FOOD) === true;
    koWindow(pvp, state, target, hpLeft, habits);
    if ((!pvp.tacticsKoGo && !eatLocked) || (pvp.tacticsKoVenge && venged(target))) return false;
    if (!eatLocked && pvp.tacticsKoPid && tickEater(target) && offPid) return false;
    const gamble = pvp.tacticsKoGamble === true && sitting(target);
    const acceptableRoll = eatLocked ? 1 : gamble ? OPPORTUNE : PLAUSIBLE;
    const chanceOf = (option) => {
      const max = maxOf(option);
      return max * acceptableRoll < hpLeft ? 0 : option.lands * (max - hpLeft + 1) / (max + 1);
    };
    let best = null;
    let bestChance = reachesWithMelee(player, target, found.base.weaponId) ? chanceOf(found.base) : 0;
    for (const option of reachable) {
      const chance = chanceOf(option);
      // A dedicated single-hit finisher has one accuracy roll. Keep the plausible damage
      // window, with a lower chance floor than a multi-hit spec that also spends energy.
      const dedicated = cache.PLAIN_KO_WEAPON_IDS?.has(option.weaponId);
      if (chance <= bestChance || chance < koChanceAbove / (dedicated || gamble ? 3 : 1)) continue;
      best = option;
      bestChance = chance;
    }
    if (!best) return false;
    // The existing special plan takes precedence over a plain swing.
    if (usable(player, target, nowMs, Number(pvp.generatedSpecAmmoId ?? -1)).some((option) => canKo(player, target, option, hpLeft, gamble))) return false;
    if (!swingHeavy(ctx, best, HEAVY_SWING_MS)) return false;
    onEvent(!eatLocked && PLAUSIBLE * maxOf(best) < hpLeft ? "heavyGamble" : "heavyKo", state, { weaponId: best.weaponId });
    return true;
  }

  /** Heavy hits: a stretch of plain hits (heavy.hits of them) with a weapon that hits harder than the main one and
   *  matches or improves damage per tick against this target. Keep the primary weapon for sustained pressure
   *  when a slower option just offers a larger hit. In a fight the bot's heavy habit
   *  took up (one roll per opponent), a stretch starts on heavy.chance of the attacks it could; not while the bot is
   *  in the opponent's burst (a two-hander costs the shield and commits it to a slow swing) or the target prays
   *  against melee. True when it swings one. */
  function heavyDrain(ctx, habits, found) {
    const { player, state, target, nowMs } = ctx;
    const pvp = state.pvp;
    if (!(habits.heavy > 0) || prays(target, CombatType.MELEE)) return false;
    const key = target.getUsername?.() ?? "";
    if (pvp.tacticsHeavyOf !== key) {
      pvp.tacticsHeavyOf = key;
      pvp.tacticsHeavyGo = random() < habits.heavy;
      pvp.tacticsHeavyLeft = 0;
    }
    if (!pvp.tacticsHeavyGo) return false;
    const { base, options } = found;
    // A two-hander costs the off-hand: a tank's shield (more than heavy.shieldDefence of defence bonuses, a
    // kiteshield) stays on; a defender or a book is a striker's.
    const shield = player.getEquipment?.()?.get?.(Equipment.SHIELD_SLOT)?.getId?.() ?? -1;
    const guarded = shield > 0 && (ItemDefinition.forId(shield)?.getBonuses?.() ?? []).slice(5, 10)
      .reduce((sum, value) => sum + Number(value ?? 0), 0) > Number(data.heavy?.shieldDefence ?? 80);
    const minPerTick = Math.max(1, Number(data.heavy?.dps ?? 1)) * base.perTick;
    const pick = options
      .filter((option) => !cache.isFinisherSwitch(option.weaponId, base.weaponId) && option.speed <= Number(data.heavy?.ticks ?? 6) &&
        option.perTick >= minPerTick &&
        !(guarded && ItemDefinition.forId(option.weaponId)?.isDoubleHanded?.()))
      .sort((a, b) => b.perTick - a.perTick)[0];
    const opponent = opponentOf(player, state);
    const burst = pick && opponent ? burstOf(opponent, player, nowMs, state) : null;
    if (!pick || (burst && Number(player.getHitpoints?.() ?? 0) <= burst.max)) {
      pvp.tacticsHeavyLeft = 0;
      return false;
    }
    if (!(pvp.tacticsHeavyLeft > 0)) {
      if (random() >= Number(data.heavy?.chance ?? 0.35)) return false;
      const [least, most] = data.heavy?.hits ?? [2, 3];
      pvp.tacticsHeavyLeft = least + Math.floor(random() * (most - least + 1));
    }
    // Out until just before its next attack, the stretch's next swing or the main weapon's.
    if (!swingHeavy(ctx, pick, pick.speed * 600 - 300)) return false;
    pvp.tacticsHeavyLeft--;
    onEvent("heavy", state, { weaponId: pick.weaponId });
    return true;
  }

  /** A melee build's heavy weapon out for a plain hit (style switch, below): a KO hit (heavyKo) or a stretch of them
   *  (heavyDrain), on the tick the attack goes out from within a swing's reach (a melee swing steps in and lands on
   *  its tick). Not for hybrids (they switch their own way), nor while a special is armed or the bot closes in for
   *  one. True when it swings one. */
  function heavy(ctx, hpLeft, habits) {
    const { player, state, target, nowMs } = ctx;
    const pvp = state.pvp;
    const combat = player.getCombat?.();
    if (pvp.preferredCombatStyle === "hybrid" || pvp.retreat || player.isSpecialActivated?.() === true ||
        combat?.isSpecialAttackQueued?.() === true || (pvp.tacticsRush && nowMs < pvp.tacticsRush.until)) return false;
    const readyToKo = !without(state, "heavyko") && habits.ko > 0 &&
      combat?.getTarget?.() === target && combat.willAttackBeReadyIn?.(0) === true;
    const readyToDrain = hpLeft > 0 && attackDue(player, state) && typeOfWeapon(cache.getWeaponId(player)) === CombatType.MELEE &&
      tiles(player.getLocation(), target.getLocation()) <= rushReach(player);
    if (!readyToKo && !readyToDrain) return false;
    const found = heaviesOf(player, target, state, nowMs);
    if (!found?.base || found.options.length === 0) return false;
    return (readyToKo && heavyKo(ctx, habits, found)) || (readyToDrain && heavyDrain(ctx, habits, found));
  }

  /** After a turn: a heavy weapon's swing or stretch over, the main weapon goes back in hand with its gear (a shield
   *  a two-hander took off goes back on). A special armed with it in hand is tsps's to switch back from. */
  function stowHeavy(player, state) {
    const pvp = state.pvp;
    if (!pvp.tacticsHeavy) return;
    const main = Number(pvp.generatedPrimaryWeaponId ?? -1);
    if (cache.getWeaponId(player) !== pvp.tacticsHeavy.weaponId || main <= 0) {
      pvp.tacticsHeavy = null;
      return;
    }
    if (Date.now() < Number(pvp.holdWeaponUntil ?? 0) || player.isSpecialActivated?.() === true || player.getCombat?.()?.isSpecialAttackQueued?.() === true) return;
    pvp.tacticsHeavy = null;
    if (wield(player, state, { weaponId: main, type: CombatType.MELEE })) cache.equipStyleGear?.(player, CombatType.MELEE);
  }

  function specialsForKit(player, nowMs) {
    return kitOf(player, nowMs).filter(({ weaponId, special }) =>
      cache.canUseKitSpecial?.(player, weaponId, special) !== false);
  }

  /** The specials `player` could use on `target` now: the energy for it, and no prayer against it. */
  function usable(player, target, nowMs, specAmmoId) {
    const energy = Number(player.getSpecialPercentage?.() ?? 0);
    const distance = tiles(player.getLocation(), target.getLocation());
    return specialsForKit(player, nowMs)
      .filter((option) => energy >= option.drain && !prays(target, option.type))
      .map((option) => ({ ...option, max: specMax(player, option, specAmmoId, nowMs), inReach: distance <= REACH_TILES[option.style] }));
  }

  /** The chance a melee special KOs a target with `hpLeft`: each of its hits (its burst over its max per hit)
   *  lands as tsps's accuracy rolls say (the bot's attack roll with the special's weapon in hand and its
   *  accuracy, against the target's defence roll of the weapon's best style), for 0 to its max. Null when it
   *  can't tell (a ranged or magic special, or a tsps without its accuracy formulas). */
  function koChance(player, target, option, hpLeft) {
    if (option.type !== CombatType.MELEE || typeof Accuracy?.hitChance !== "function" || typeof Accuracy.defenseMeleeRoll !== "function") return null;
    const bonusesOf = (id) => (id > 0 ? ItemDefinition.forId(id)?.getBonuses?.() ?? [] : []);
    const spec = bonusesOf(option.weaponId);
    const traits = option.special.getTraits?.();
    const style = traits?.meleeAttackBonusIndex ??
      [0, 1, 2].reduce((best, index) => (Number(spec[index] ?? 0) > Number(spec[best] ?? 0) ? index : best), 0);
    const current = cache.getWeaponId(player);
    let bonus = Number(player.getBonusManager?.()?.getAttackBonus?.()?.[style] ?? 0);
    if (current !== option.weaponId) {
      bonus += Number(spec[style] ?? 0) - Number(bonusesOf(current)[style] ?? 0);
      if (ItemDefinition.forId(option.weaponId)?.isDoubleHanded?.()) bonus -= Number(bonusesOf(player.getEquipment?.()?.get?.(Equipment.SHIELD_SLOT)?.getId?.() ?? -1)[style] ?? 0);
    }
    const attack = Math.floor(Accuracy.effectiveAttackLevel(player) * (bonus + 64) *
      Number(traits?.accuracyMultiplier ?? option.special.getAccuracyMultiplier?.() ?? 1));
    const defence = Accuracy.defenseMeleeRoll(target, traits?.meleeDefenceBonusIndex ?? style);
    const lands = Accuracy.hitChance(attack, Math.floor(defence * Number(traits?.defenceRollMultiplier ?? 1)));
    const hits = Math.max(1, Math.round(Number(option.special.getMetadata?.()?.finisherDamageMultiplier ?? 1)));
    const most = Math.max(0, Math.floor(option.max / hits));
    // The total of the hits: each a miss, or 0 to most.
    let total = [1];
    for (let n = 0; n < hits; n++) {
      const next = new Array(total.length + most).fill(0);
      total.forEach((chance, sum) => {
        next[sum] += chance * (1 - lands);
        for (let damage = 0; damage <= most; damage++) next[sum + damage] += (chance * lands) / (most + 1);
      });
      total = next;
    }
    return total.reduce((chance, value, sum) => (sum >= hpLeft ? chance + value : chance), 0);
  }
  /** Whether a special can KO a target with `hpLeft`: a plausible high roll of it can, and (melee) it has a
   *  fair chance to. */
  function canKo(player, target, option, hpLeft, gamble = false) {
    if ((gamble ? OPPORTUNE : PLAUSIBLE) * option.max < hpLeft) return false;
    if (koChanceAbove <= 0) return true;
    const chance = koChance(player, target, option, hpLeft);
    return chance == null || chance >= koChanceAbove / (gamble ? 3 : 1);
  }

  /** Puts a special's weapon in hand (and its ammo); false when it can't be. */
  function wield(player, state, option) {
    const inventory = player.getInventory?.();
    if (cache.getWeaponId(player) !== option.weaponId) {
      const slot = Number(inventory?.getSlotForItemId?.(option.weaponId) ?? -1);
      if (slot < 0) return false;
      EquipPacketListener.equip(player, option.weaponId, slot, Inventory.INTERFACE_ID);
      if (cache.getWeaponId(player) !== option.weaponId) return false;
      cache.invalidatePvpCombatSnapshot?.(state);
    }
    const ammo = Number(state.pvp.generatedSpecAmmoId ?? -1);
    const chosenSpec = Number(state.pvp.generatedSpecWeaponId ?? -1);
    if (option.type === CombatType.RANGED && (chosenSpec <= 0 || option.weaponId === chosenSpec) &&
        ammo > 0 && cache.getAmmoId?.(player) !== ammo) {
      const ammoSlot = Number(inventory?.getSlotForItemId?.(ammo) ?? -1);
      if (ammoSlot < 0) return false;
      EquipPacketListener.equip(player, ammo, ammoSlot, Inventory.INTERFACE_ID);
      if (cache.getAmmoId?.(player) !== ammo) return false;
      cache.invalidatePvpCombatSnapshot?.(state);
    }
    if (option.type === CombatType.RANGED && !without(state, "rapid")) rapid(player);
    return true;
  }

  /** Wields `option` and arms its special (an instant one swings now). tsps switches back to the main
   *  weapon after, as after its own specials. */
  function fire(ctx, option) {
    const { player, state, target, nowMs } = ctx;
    const pvp = state.pvp;
    if (player.getCombat?.()?.getTarget?.() !== target || (option.instant && !instantReach(player, target, option))) return false;
    if (!wield(player, state, option)) return false;
    if (player.isSpecialActivated?.() !== true) {
      cache.equipStyleGear?.(player, option.type);
      player.getCombat?.()?.setCastSpell?.(null);
      player.getCombat?.()?.setAutocastSpell?.(null);
      const energy = Number(player.getSpecialPercentage?.() ?? 0);
      CombatSpecial.activate(player);
      const armed = player.isSpecialActivated?.() === true || Number(player.getSpecialPercentage?.() ?? 0) < energy ||
        player.getCombat?.()?.isSpecialAttackQueued?.() === true;
      if (!armed) return false;
    }
    pvp.lastSpecAt = nowMs;
    pvp.specSwitchbackAt = nowMs + SWITCHBACK_MS[0] + random() * (SWITCHBACK_MS[1] - SWITCHBACK_MS[0]);
    pvp.nextSwitchbackCheckAt = pvp.specSwitchbackAt;
    pvp.nextSpecReviewAt = nowMs + 600;
    return true;
  }

  // What a player sees of their opponent's eating: the last tick each one ate (tsps's food:eaten).
  const eatsSeen = new WeakMap();
  let watchingEats = false;
  /** Whether `target` is sitting low: no bite seen for OPPORTUNE_TICKS (a player who forgot to eat, or is
   *  risking it for a KO of their own). */
  const sitting = (target) => watchingEats && target.getTimers?.()?.has?.(TimerKey.FOOD) !== true &&
    World.getProcessCycle() - Number(eatsSeen.get(target) ?? -Infinity) >= OPPORTUNE_TICKS;
  /** How often a PKer gambles on a target sitting low (one roll per KO window): by its personality's risk,
   *  a reckless rusher almost always, a rat now and then. */
  const gambleChance = (state) => clamp01(0.35 + Number(traitsOf(state)?.risk ?? 0));
  /** The KO window's rolls: whether the bot goes for one at all (ko), minds PID and vengeance, and gambles
   *  on a target sitting low. Rolled again when the target's HP moves. */
  function koWindow(pvp, state, target, hpLeft, habits) {
    const window = `${target.getUsername?.()}:${hpLeft}`;
    if (pvp.tacticsKoWindow === window) return;
    pvp.tacticsKoWindow = window;
    pvp.tacticsKoGo = random() < habits.ko;
    // PvP's own two: a melee KO special lands in the target's turn this tick only with PID over them (else
    // on the next, when a bot reads it and tick-eats, Wiki: Hit delay), and none goes into their vengeance
    // (75% of it back). A PKer minds each as often as its pid and venge habits say.
    pvp.tacticsKoPid = random() < habits.pid;
    pvp.tacticsKoVenge = random() < habits.venge;
    pvp.tacticsKoGamble = random() < gambleChance(state);
  }

  /** Notes a PvP bot's brain tick, for how many ticks apart its brain runs. */
  function brainTick(pvp) {
    const cycle = World.getProcessCycle();
    const last = Number(pvp.tacticsBrainAt ?? NaN);
    if (last === cycle) return;
    const gap = cycle - last;
    if (gap >= 1 && gap <= MAX_BRAIN_GAP) pvp.tacticsBrainGap = gap;
    pvp.tacticsBrainAt = cycle;
  }

  /** Whether the bot's attack goes out before its brain runs again: this tick for one whose brain runs every
   *  tick (near a real player), so a special armed now swings now; within the ticks to its next brain run
   *  for one whose brain runs every few. */
  const attackLead = (state) => without(state, "onetick") ? 1 : Math.max(1, Number(state.pvp.tacticsBrainGap ?? 1)) - 1;
  const attackDue = (player, state) => player.getCombat?.()?.willAttackBeReadyIn?.(attackLead(state)) === true;

  function instantReach(player, target, option) {
    const from = player.getLocation?.();
    const to = target.getLocation?.();
    const distance = option.attackDistance ?? REACH_TILES[option.style];
    if (!from || !to || from.getZ() !== to.getZ() || tiles(from, to) > distance) return false;
    const range = api?.core?.CombatRange;
    if (typeof range?.canReach !== "function") return true;
    return range.canReach(player, { type: () => option.type, attackDistance: () => distance }, target);
  }

  const followUps = new WeakMap();
  function watchFollowUp(ctx, option, starter = null) {
    followUps.set(ctx.player, {
      target: ctx.target, state: ctx.state, option, starter,
      energy: Number(ctx.player.getSpecialPercentage?.() ?? 0),
      expires: World.getProcessCycle() + attackLead(ctx.state),
    });
  }

  // The opening swing has queued its damage before this callback. Use only our own hits
  // arriving with the follow-up, as a player reading their XP drop would.
  function finishFollowUp({ attacker: player, target, method } = {}) {
    const plan = followUps.get(player);
    if (!plan) return;
    followUps.delete(player);
    const { state, option, starter } = plan;
    const cycle = World.getProcessCycle();
    const combat = player.getCombat?.();
    const energy = Number(player.getSpecialPercentage?.() ?? 0);
    if (cycle > plan.expires || target !== plan.target || combat?.getTarget?.() !== target ||
        energy < option.drain || prays(target, option.type) || !instantReach(player, target, option) || state.pvp.retreat) return;
    if (starter && (method !== starter.special.getCombatMethod() || plan.energy - energy < starter.drain)) return;
    if (!starter && player.isSpecialActivated?.() === true) return;
    if (state.pvp.tacticsKoVenge && venged(target)) return;

    const hp = Number(target.getHitpoints?.() ?? 0);
    const queue = target.getCombat?.()?.getHitQueue?.();
    const alreadyProcessed = queue?.hasProcessed?.(cycle) ?? !hasPid(player, target);
    const seen = inFlight(player, target, habitsFor(state, skillOf(state) ?? 0).notice, cycle + Number(alreadyProcessed));
    if (seen <= 0 || seen >= hp) return;
    const nowMs = Date.now();
    const view = withHitpoints(target, hp - seen);
    const pick = { ...option, max: specMax(player, option, -1, nowMs) };
    const gamble = sitting(target) && state.pvp.tacticsKoGamble === true;
    if (!canKo(player, view, pick, hp - seen, gamble)) return;

    // The engine clears the opening special after this event returns. Clear its old
    // arming flag here so the next press activates the instant special.
    if (starter && player.isSpecialActivated?.() === true) {
      player.setSpecialActivated(false);
      combat.setSpecialAttackQueued?.(false);
    }
    if (fire({ player, state, target, nowMs }, pick)) onEvent("stackFollowUp", state, { weaponId: pick.weaponId });
  }

  const { getActiveBotRuntime } = bots("runtime/RuntimeRegistry.PlayerBots.js");
  /** Whether `target` eats on the tick a lethal hit lands: a veteran or elite of tsps's bots (its eating has
   *  only those react to a hit on its way). A real player can't, and neither can a weaker bot. */
  function tickEater(target) {
    if (target?.isPlayerBot?.() !== true) return false;
    const profileId = getActiveBotRuntime?.()?.runtime?.botStatesByName?.get?.(target.getUsername?.())?.pvp?.profileId;
    return profileId === "veteran" || profileId === "elite";
  }
  /** Whether `target` has vengeance up (a player sees it cast). */
  const venged = (target) => target?.hasVengeanceReturn?.() === true;
  /** Whether `player` is processed before `target` this tick (PID): its hit then queues before the target's
   *  turn and lands in it, before they can eat. tsps reshuffles the order every 100 to 150 ticks. */
  function hasPid(player, target) {
    const order = World.playerProcessOrder;
    if (!Array.isArray(order)) return true;
    const mine = order.indexOf(player);
    const theirs = order.indexOf(target);
    return mine < 0 || theirs < 0 || mine < theirs;
  }

  /** Bait: right after its attack, a bot shows a real player its spec weapon while they're just above spec
   *  range, to draw a bite (players eat when they see a spec weapon come out); their food delay then opens
   *  the KO window above. As often as its bait habit and its personality's `bait` say. True when it baits. */
  function bait(ctx, hpLeft, habits) {
    const { player, state, target, nowMs } = ctx;
    const pvp = state.pvp;
    if (habits.bait <= 0 || target.isPlayerBot?.() === true || without(state, "bait")) return false;
    if (nowMs < Number(pvp.tacticsBaitNextAt ?? 0) || player.isSpecialActivated?.() === true || venged(target)) return false;
    if (player.getCombat?.()?.willAttackBeReadyIn?.(2) === true) return false;
    const ammo = Number(pvp.generatedSpecAmmoId ?? -1);
    const best = usable(player, target, nowMs, ammo).filter((option) => option.style === "melee" && option.inReach).sort((a, b) => b.max - a.max)[0];
    if (!best || hpLeft <= PLAUSIBLE * best.max || hpLeft > 1.6 * PLAUSIBLE * best.max) return false;
    pvp.tacticsBaitNextAt = nowMs + BAIT_EVERY_MS;
    if (random() >= habits.bait * clamp01(Number(traitsOf(state)?.bait ?? 0.5)) || !wield(player, state, best)) return false;
    // Shown on purpose: tsps's spec weapon switch-back (PvpSpecWeaponPolicy) leaves it in hand until then.
    pvp.holdWeaponUntil = nowMs + BAIT_MS[0] + random() * (BAIT_MS[1] - BAIT_MS[0]);
    pvp.specSwitchbackAt = pvp.holdWeaponUntil;
    pvp.nextSwitchbackCheckAt = pvp.specSwitchbackAt;
    onEvent("bait", state, { weaponId: best.weaponId });
    return true;
  }

  /** KO planning: the special (or stack) that can KO a target with `hpLeft` now, on the tick it can.
   *  One roll of the bot's ko habit per KO window (the target's HP as its XP drops say); a target sitting
   *  low gets one at a lower bar, as often as the bot's personality gambles. A melee one goes from within a
   *  swing's reach (a melee swing steps in and lands on its tick); one out of reach is closed in for with the
   *  main weapon still in hand (closeIn), its weapon out only as it swings. Returns true when it acted,
   *  "hold" while closing in. */
  function planKo(ctx, hpLeft, view, habits) {
    const { player, state, target, nowMs } = ctx;
    const pvp = state.pvp;
    const combat = player.getCombat?.();
    if (!combat || player.isSpecialActivated?.() === true) return false;
    const options = usable(player, view, nowMs, Number(pvp.generatedSpecAmmoId ?? -1));
    if (options.length === 0) return false;
    koWindow(pvp, state, target, hpLeft, habits);
    if (pvp.tacticsKoVenge && venged(target)) return false;
    // Right after the target ate (its food delay, as a player sees the bite go down) it can't eat through a
    // KO: one that can goes then, whatever this window's roll said.
    const eatLocked = !without(state, "eatwindow") && target.getTimers?.()?.has?.(TimerKey.FOOD) === true;
    if (!pvp.tacticsKoGo && !eatLocked) return false;
    const gamble = pvp.tacticsKoGamble === true && sitting(target);
    const ready = attackDue(player, state);
    const energy = Number(player.getSpecialPercentage?.() ?? 0);
    const reach = rushReach(player);
    const distance = tiles(player.getLocation(), target.getLocation());
    const swingable = (option) => option.instant ? instantReach(player, target, option)
      : option.inReach || (option.style === "melee" && distance <= reach && !frozen(player));
    // An instant hit must meet a projectile as it lands. A slower shot's XP can guide the
    // aim, but should not make the bot spend its maul a tick before the shot can arrive.
    const hp = Number(target.getHitpoints?.() ?? 0);
    const instantHp = hp - inFlight(player, target, habits.notice, World.getProcessCycle());
    const onPid = eatLocked || !pvp.tacticsKoPid || !tickEater(target) || hasPid(player, target);
    const kos = options.filter((option) => {
      const remaining = option.instant ? instantHp : hpLeft;
      const observed = option.instant && instantHp !== hpLeft ? withHitpoints(target, remaining) : view;
      return remaining > 0 && canKo(player, observed, option, remaining, gamble) && (onPid || option.style !== "melee");
    });
    const now = kos.filter((option) => swingable(option) && (option.instant || ready))
      .sort((a, b) => Number(b.instant) - Number(a.instant) || a.drain - b.drain || b.max - a.max);
    for (const option of now) {
      if (!fire(ctx, option)) continue;
      onEvent(gamble && PLAUSIBLE * option.max < (option.instant ? instantHp : hpLeft) ? "gamble" : "ko",
        state, { weaponId: option.weaponId });
      return true;
    }

    // A reachable melee special into an instant follow-up. Wait for the first XP drop
    // before spending the second dose, including when both attacks use the same maul.
    const instants = options.filter((option) => option.instant && swingable(option)).sort((a, b) => b.max - a.max);
    for (const second of instants) {
      const starters = options.filter((option) => option.style === "melee" && option.inReach && swingable(option) &&
        (option.instant || ready) && onPid && energy >= option.drain + second.drain &&
        PLAUSIBLE * (option.max + second.max) >= instantHp);
      for (const first of starters) {
        watchFollowUp(ctx, second, first);
        if (fire(ctx, first)) {
          onEvent("stack", state, { weaponId: first.weaponId, then: second.weaponId });
          return true;
        }
        followUps.delete(player);
      }
    }

    // A regular swing or a point-blank projectile can open the same window with one
    // affordable instant special, even in a kit that cannot pay for two specs.
    const method = combat.resolveMethodForCurrentCycle?.();
    const type = method?.type?.();
    const max = type === CombatType.MELEE ? meleeMax(player, state)
      : type === CombatType.RANGED ? DamageFormulas.calculateMaxRangedHit(player, false)
      : type === CombatType.MAGIC ? Number(DamageFormulas.calculateMaxMagicHit?.(player)) || 0 : 0;
    if (ready && instants[0] && instantHp > 0 && PLAUSIBLE * (max + instants[0].max) >= instantHp) {
      watchFollowUp(ctx, instants[0]);
      return "hold";
    }
    // 3. Out of reach: close in for it (not while frozen), its weapon still away.
    if (frozen(player)) return false;
    const far = kos.filter((option) => !swingable(option)).sort((a, b) => a.drain - b.drain)[0];
    if (!far) return false;
    pvp.tacticsRush = { target, until: nowMs + RUSH_MS, reach: far.style === "melee" ? reach : REACH_TILES[far.style] };
    onEvent("runIn", state, { weaponId: far.weaponId });
    return "hold";
  }

  const savedProfiles = new WeakMap();
  /** `profile` with its special used `save` less often on a healthy target. */
  function saved(profile, save) {
    const key = Math.round(save * 20);
    let byKey = savedProfiles.get(profile);
    if (!byKey) savedProfiles.set(profile, (byKey = new Map()));
    let own = byKey.get(key);
    if (!own) {
      own = Object.freeze({ ...profile, specUseChance: Number(profile.specUseChance ?? 0) * (1 - key / 20) });
      byKey.set(key, own);
    }
    return own;
  }

  /** A decision of tsps's made here: its event's `result`, with tsps's own policy skipped. */
  function decide(request, result) {
    request.handled = true;
    request.result = result;
  }

  /** tsps's special attack decision (player-bots:pvp-special-attack), with the bot's XP drops, KO plan and
   *  saved energy: made here, or left to tsps with a context of the bot's own. */
  function special(request) {
    const context = request.context;
    const { player, state, target, nowMs } = context ?? {};
    const skill = player && state?.pvp && target ? skillOf(state) : null;
    if (skill == null) return;
    if (state.pvp.riskAttackTick === World.getProcessCycle()) return decide(request, false);
    const hp = Number(target.getHitpoints?.() ?? 0);
    if (!(hp > 0) || !player.getLocation?.() || !target.getLocation?.()) return;
    const habits = habitsFor(state, skill);
    const flying = habits.notice > 0 ? inFlight(player, target, habits.notice) : 0;
    if (flying >= hp) {
      onEvent("noWaste", state);
      return decide(request, false);
    }
    const hpLeft = hp - flying;
    const view = flying > 0 ? withHitpoints(target, hpLeft) : target;
    const planned = habits.ko > 0 ? planKo(context, hpLeft, view, habits) : false;
    if (planned) return decide(request, planned === true);
    if (poisonOpening(context)) return decide(request, false);
    if (state.pvp.tacticsKoVenge && venged(target)) return decide(request, false);
    if (dump(context, hpLeft, view, habits)) return decide(request, true);
    if (bait(context, hpLeft, habits)) return decide(request, false);
    let own = context;
    const combat = player.getCombat?.();
    if (flying > 0) {
      own = { ...own, target: view };
      if (combat?.willAttackBeReadyIn?.(1) === true) {
        state.pvp.nextSpecReviewAt = 0;
        onEvent("xpDrop", state);
      }
    }
    if (habits.save > 0 && combat?.willAttackBeReadyIn?.(2) === true && player.isSpecialActivated?.() !== true) {
      const energy = spendOrSave(context, view, hpLeft, habits);
      if (energy === true) return decide(request, true);
      if (energy === "save" && own.profile) own = { ...own, profile: saved(own.profile, habits.save) };
    }
    // The policy has already tried a reachable instant KO. A carried maul cannot
    // make another weapon's special instant.
    if (!without(state, "onetick") && player.isSpecialActivated?.() !== true && !attackDue(player, state)) return decide(request, false);
    request.context = own;
  }

  /** No row of spare specials into a target eating them back up (a player sees one coming and eats, and a
   *  bite outheals a special): after one, the next waits until the target is lower than they were for it,
   *  or can't eat (their food delay). A careless PKer (the other side of its save habit) or a reckless one
   *  (its personality's risk) goes again anyway now and then. A KO plan isn't held: at low HP a double or
   *  triple is the kill. */
  function chaining({ state, target, nowMs }, hpLeft, habits) {
    const pvp = state.pvp;
    // Against a bot a row of them still wears its food down; a player just eats them back up.
    if (without(state, "chain") || target.isPlayerBot?.() === true || nowMs - Number(pvp.lastSpecAt ?? 0) > CHAIN_MS) return false;
    if (hpLeft < Number(pvp.tacticsSpendHp ?? Infinity) || target.getTimers?.()?.has?.(TimerKey.FOOD) === true) return false;
    return random() >= Math.max(1 - habits.save, 0.5 * clamp01(Number(traitsOf(state)?.risk ?? 0)));
  }

  function canSpendPressureSpec(player, target, state, option, hpLeft) {
    const primary = Number(state.pvp.generatedPrimaryWeaponId ?? -1);
    return planOf(state)?.pressureSpecs.has(option.weaponId) || !cache.isFinisherSwitch?.(option.weaponId, primary, player) ||
      canKo(player, target, option, hpLeft, true);
  }

  /** The bot's energy. A healthy target gets no special (the KO plan fires one that can KO): PKers
   *  wait for spec range. On a hurt target, what its biggest-hitting special costs stays for a KO and
   *  above that it's spent as the attack comes ready (one roll per attack), but not in a row into a target
   *  eating it back up. True when it spent, "save" when it keeps it. */
  function spendOrSave(ctx, view, hpLeft, habits) {
    const { player, state, target, nowMs } = ctx;
    const pvp = state.pvp;
    const kit = specialsForKit(player, nowMs);
    if (kit.length === 0) return null;
    const ammo = Number(pvp.generatedSpecAmmoId ?? -1);
    const reserve = kit.reduce((best, option) => (specMax(player, option, ammo, nowMs) > best.max ? { max: specMax(player, option, ammo, nowMs), drain: option.drain } : best), { max: -1, drain: 0 }).drain;
    const energy = Number(player.getSpecialPercentage?.() ?? 0);
    const cycle = World.getProcessCycle();
    const risk = riskOf(state);
    const hurt = hpLeft / maxHp(target) <= (risk?.pressureBelow ?? healthyAbove);
    if (hurt && attackDue(player, state) && pvp.tacticsSpendAt !== cycle) {
      pvp.tacticsSpendAt = cycle;
      if (chaining(ctx, hpLeft, habits)) return "save";
      const ready = usable(player, view, nowMs, ammo)
        .filter((option) => option.inReach && canSpendPressureSpec(player, view, state, option, hpLeft));
      const press = risk && (target.getTimers?.()?.has?.(TimerKey.FOOD) ||
        Number(player.getHitpoints?.() ?? 0) <= risk.tryBelow * maxHp(player) || planOf(state)?.pressureSpecs.size);
      const spare = ready.find((option) => press && option.max >= hpLeft * risk.pressureDamage && instantReach(player, target, option))
        ?? ready.filter((option) => energy - option.drain >= reserve).sort((a, b) => a.drain - b.drain)[0];
      if (spare && random() < habits.save && fire(ctx, spare)) {
        pvp.tacticsSpendHp = hpLeft;
        onEvent("spend", state, { weaponId: spare.weaponId });
        return true;
      }
    }
    if (hurt) return null;
    // Once per attack, for tests.
    if (pvp.tacticsSavedAt !== cycle && pvp.tacticsSavedAt !== cycle - 1) onEvent("saved", state);
    pvp.tacticsSavedAt = cycle;
    return "save";
  }

  // Builds without a special KO through tsps's style switch (its melee finisher below a share of the
  // target's HP): the share moves by what the bot's XP drops say is coming.
  const finisherProfiles = new WeakMap();

  function poisonOpening({ player, state, target }, readyOnly = true) {
    const plan = planOf(state);
    if (!plan?.poisonId || player.getCombat?.()?.getTarget?.() !== target ||
        state.pvp.retreat || target.isPoisoned?.() === true ||
        target.getCombat?.()?.getPoisonClock?.()?.finished?.() === false) return null;
    const cycle = World.getProcessCycle();
    let opener = openers.get(player);
    if (opener?.target !== target) {
      opener = { state, target, weaponId: plan.poisonId, until: cycle + plan.poisonWindowTicks, attempts: 0 };
      openers.set(player, opener);
    }
    if (cycle >= opener.until || opener.attempts >= plan.poisonAttempts || !ownsWeapon(player, plan.poisonId)) return null;
    if (readyOnly && (!attackDue(player, state) ||
        !instantReach(player, target, { type: CombatType.MELEE, style: "melee" }))) return null;
    return opener;
  }

  /** tsps's style switch (player-bots:pvp-pressure): a rusher's finisher made here, or tsps's own with the
   *  finisher's share moved. */
  function pressure(request) {
    const context = request.context;
    const { player, state, target } = context ?? {};
    const skill = player && state?.pvp && target && context.profile ? skillOf(state) : null;
    if (skill == null) return;
    if (state.pvp.riskAttackTick === World.getProcessCycle() || player.isSpecialActivated?.() === true) {
      return decide(request, { handled: true });
    }
    const nowMs = Number(context.nowMs ?? Date.now());
    const habits = habitsFor(state, skill);
    const notice = habits.notice;
    const flying = notice > 0 ? inFlight(player, target, notice) : 0;
    const hpLeft = Number(target.getHitpoints?.() ?? 0) - flying;
    // A rusher's finisher out on its attack tick: no switch back to the ranged weapon before it swings.
    if (rush({ player, state, target, nowMs }, hpLeft, habits)) return decide(request, { handled: true, forcedCombatType: CombatType.MELEE });
    // So is a melee build's heavy weapon for its plain hit.
    if (heavy({ player, state, target, nowMs }, hpLeft, habits)) return decide(request, { handled: true, forcedCombatType: CombatType.MELEE });
    const opener = poisonOpening({ player, state, target });
    if (opener && wield(player, state, { weaponId: opener.weaponId, type: CombatType.MELEE })) {
      return decide(request, { handled: true, forcedCombatType: CombatType.MELEE });
    }
    const plan = planOf(state);
    if (plan && cache.getWeaponId(player) === plan.poisonId) {
      wield(player, state, { weaponId: Number(state.pvp.generatedPrimaryWeaponId), type: CombatType.RANGED });
    }
    gateFinisher(player, state, hpLeft, nowMs);
    if (flying <= 0) return;
    const shift = Math.round((flying / maxHp(target)) * 50) / 50;
    let byShift = finisherProfiles.get(context.profile);
    if (!byShift) finisherProfiles.set(context.profile, (byShift = new Map()));
    let profile = byShift.get(shift);
    if (!profile) {
      profile = Object.freeze({ ...context.profile, nextHitMeleeFinisherHpRatio: Number(context.profile.nextHitMeleeFinisherHpRatio ?? 0.45) + shift });
      byShift.set(shift, profile);
    }
    request.context = { ...context, profile };
  }

  /** Spacing: a ranged or magic build steps out of a melee opponent's reach after its own attack. */
  function space(controller, player, state, target, habits, nowMs) {
    const combat = player.getCombat?.();
    const kite = controller.freezeAndKiteNode;
    const regions = kite?.regionManager;
    if (!combat || typeof kite?.moveCombatStep !== "function" || !regions) return;
    // Hybrids move by tsps's own freeze-and-farcast rules.
    if (state.pvp.preferredCombatStyle === "hybrid" || frozen(player) || frozen(target) ||
        player.isSpecialActivated?.() === true || state.pvp.retreat) return;
    if (combat.getTarget?.() !== target && combat.getAttacker?.() !== target) return;
    const method = combat.resolveMethodForCurrentCycle?.();
    const theirs = target.getCombat?.()?.resolveMethodForCurrentCycle?.();
    if (!method || method.type() === CombatType.MELEE || theirs?.type?.() !== CombatType.MELEE) return;
    const delay = Number(combat.getAttackDelay?.() ?? 0);
    const at = player.getLocation();
    const there = target.getLocation();
    if (delay < 2 || at.getZ() !== there.getZ() || tiles(at, there) > 2) return;
    // One roll per attack of the bot's.
    const cycle = World.getProcessCycle();
    if (state.pvp.tacticsSpaceAt === cycle + delay) return;
    state.pvp.tacticsSpaceAt = cycle + delay;
    if (random() >= habits.space) return;
    const range = Math.max(spaceTiles[0], Number(method.attackDistance?.(player) ?? 7));
    const far = Math.min(spaceTiles[1], range);
    const choices = [];
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        const tile = new Location(at.getX() + dx, at.getY() + dy, at.getZ());
        const away = tiles(tile, there);
        if (away < spaceTiles[0] || away > far) continue;
        if (regions.blocked(tile, player.getPrivateArea?.()) || regions.isWater?.(tile)) continue;
        if (regions.canProjectileAttack && !regions.canProjectileAttack(player, tile, there)) continue;
        choices.push(tile);
      }
    }
    while (choices.length > 0) {
      const [tile] = choices.splice(Math.floor(random() * choices.length), 1);
      if (!kite.moveCombatStep(player, tile.getX(), tile.getY(), { state, nowMs, basicPather: false, maxRouteSegmentTiles: 2, reason: "tactics_space" })) continue;
      // tsps holds a step like its own: no step of its own until the bot's next attack.
      state.pvp.lastCombatStep = {
        target, targetX: there.getX(), targetY: there.getY(), reason: "tactics_space",
        fromX: at.getX(), fromY: at.getY(), x: tile.getX(), y: tile.getY(), holding: true, nextMoveCycle: cycle + delay,
      };
      onEvent("space", state);
      return;
    }
  }

  // Eating out of KO range: the opponent's specials (in hand or carried, with the energy, and no
  // prayer of the bot's against them) and the weapon in their hand, by the same plausible-roll test.
  // One roll per opponent's threat decides whether the bot minds it, for as long as it lasts.
  function opponentOf(player, state) {
    const target = state.pvp?.targetPlayer;
    if (target?.isRegistered?.() === true && Number(target.getHitpoints?.() ?? 0) > 0) return target;
    const attacker = player.getCombat?.()?.getAttacker?.();
    return attacker?.isPlayer?.() === true && Number(attacker.getHitpoints?.() ?? 0) > 0 ? attacker : null;
  }
  /** What an opponent could take off `player` at once, as a player reads it: their weapon's max hit, and
   *  the KO weapon they've switched to (a special's, while the specials seen of them leave the energy for
   *  it) once they're within a step of its reach ("eat at the switch"). With PID (they're processed first,
   *  so their swing lands before a bite could) whatever they carry too, as they could switch and swing on
   *  one tick: their best special, their heaviest melee weapon (a 2h, a maul). Less a prayer. */
  function burstOf(opponent, player, nowMs, state) {
    const pid = hasPid(opponent, player);
    const inHand = cache.getWeaponId(opponent);
    const distance = tiles(opponent.getLocation(), player.getLocation());
    const energy = energySeen(player, opponent, nowMs);
    const type = opponent.getCombat?.()?.resolveMethodForCurrentCycle?.()?.type?.();
    let max = type === CombatType.MELEE ? meleeMax(opponent, state)
      : type === CombatType.RANGED ? DamageFormulas.calculateMaxRangedHit(opponent, false)
        : type === CombatType.MAGIC ? Number(DamageFormulas.calculateMaxMagicHit?.(opponent)) || 30 : 0;
    if (prays(player, type)) max *= prayerFactor;
    let weaponId = inHand;
    for (const option of kitOf(opponent, nowMs)) {
      if (option.drain > energy || (!pid && (option.weaponId !== inHand || distance > REACH_TILES[option.style] + 1))) continue;
      const special = specMax(opponent, option, -1, nowMs) * (prays(player, option.type) ? prayerFactor : 1);
      if (special > max) {
        max = special;
        weaponId = option.weaponId;
      }
    }
    // Within a step of a swing, with PID, whatever melee weapon they carry (a switch and a swing on one tick land
    // before a bite could); and one they've been seen swinging in this fight (sawMelee) within a run of it, PID or
    // not, as players keep above the maul a rusher has already pulled on them, not just above the knives in their
    // hand: a rusher runs two tiles, switches and swings on one tick.
    if (distance <= REACH_TILES.melee + 3) {
      for (const item of opponent.getInventory?.()?.getItems?.() ?? []) {
        const id = Number(item?.getId?.() ?? -1);
        if (!(id > 0) || typeOfWeapon(id) !== CombatType.MELEE) continue;
        if (!sawMelee(player, opponent, id, nowMs) && !(pid && distance <= REACH_TILES.melee + 1)) continue;
        const hit = meleeMaxWith(opponent, id) * (prays(player, CombatType.MELEE) ? prayerFactor : 1);
        if (hit > max) {
          max = hit;
          weaponId = id;
        }
      }
    }
    return max > 0 ? { max, weaponId } : null;
  }
  /** What a bot running from `opponent` reads of them (pk.js, a run home on foot), as a player does: `hit`, the
   *  most their next ordinary hit could do (the weapon in their hand, less a prayer), and `burst`, the most they
   *  could take off at once (burstOf). Null when they couldn't hurt it. */
  function threatOf(opponent, player, state) {
    if (!opponent?.getLocation?.() || !player?.getLocation?.() || !state?.pvp) return null;
    const burst = burstOf(opponent, player, Date.now(), state);
    if (!burst) return null;
    const type = opponent.getCombat?.()?.resolveMethodForCurrentCycle?.()?.type?.();
    let hit = type === CombatType.MELEE ? meleeMax(opponent, state)
      : type === CombatType.RANGED ? DamageFormulas.calculateMaxRangedHit(opponent, false)
        : type === CombatType.MAGIC ? Number(DamageFormulas.calculateMaxMagicHit?.(opponent)) || 30 : burst.max;
    if (prays(player, type)) hit *= prayerFactor;
    return { hit: Math.min(hit, burst.max), burst: burst.max };
  }
  /** Staying out of their burst, as skilled PKers do ("off PID, eat a tick sooner and stay higher"): with
   *  their burst (burstOf) able to take the bot down, a bite now, up to eatUpTo of its Hitpoints; a careful
   *  personality keeps a little higher, a reckless one gambles lower. One roll per weapon of theirs (`wary`,
   *  by skill and `careful`). The ratio tsps's eating then uses. */
  function dangerRatio(player, state, wary, nowMs) {
    const pvp = state.pvp;
    const cached = pvp.tacticsDanger;
    if (cached && nowMs < cached.until) return cached.ratio;
    let ratio = 0;
    const opponent = opponentOf(player, state);
    const hp = Number(player.getHitpoints?.() ?? 0);
    // The last few pieces of food are kept for when tsps's own eating needs them.
    const food = typeof isFood === "function" ? (player.getInventory?.()?.getItems?.() ?? []).filter((item) => isFood(item?.getId?.())).length : Infinity;
    const threat = opponent && food > keepFood && opponent.getLocation?.() && player.getLocation?.() ? burstOf(opponent, player, nowMs, state) : null;
    const careful = Math.max(0, Number(traitsOf(state)?.careful ?? 1));
    // A careful personality keeps a little above the max, a reckless one right at it (a reckless one stayed at 90%
    // of a maul's max and took its high rolls at 33-38 HP); a bold one that isn't picky a little inside it, the
    // margin it eats late by (eatMarginOf), and a careful one a little more above.
    const margin = eatMarginOf(state, skillOf(state), true) * maxHp(player);
    if (threat && hp > 0 && threat.max * Math.max(1, 0.8 + 0.2 * Math.min(careful, 1.5)) - margin >= hp) {
      const key = `${opponent.getUsername?.()}:${threat.weaponId}`;
      // A look at the weapon as it comes into play, and another at every hit taken while still in its reach
      // after a miss: a look that once missed stayed missed for the whole fight, and half a reckless PKer's
      // looks missed (the chance was times `careful`), so they sat inside a maul's max at 28-40 HP until it
      // came (Luka 11-09: eat out of its range "reliably"). `careful` now only says how far above it they go.
      if (pvp.tacticsWaryOf !== key || (!pvp.tacticsWary && hp < Number(pvp.tacticsWaryHp ?? hp))) {
        pvp.tacticsWaryOf = key;
        pvp.tacticsWary = random() < wary;
        if (pvp.tacticsWary) onEvent("wary", state, { weaponId: threat.weaponId });
      }
      pvp.tacticsWaryHp = hp;
      if (pvp.tacticsWary) ratio = Math.min(eatUpTo, (hp + 0.5) / maxHp(player));
    } else {
      pvp.tacticsWaryOf = null;
    }
    pvp.tacticsDanger = { until: nowMs + DANGER_MS, ratio, max: ratio > 0 ? threat.max : 0 };
    return ratio;
  }
  /** After a bite out of their burst's reach (dangerRatio), still in it: a brew and the karambwan with it,
   *  the triple eat a big special calls for (the karambwan last, as it holds the potion too). */
  function combo(player, state, nowMs) {
    const max = Number(state.pvp.tacticsDanger?.max ?? 0);
    if (!(max > 0) || Number(player.getHitpoints?.() ?? 0) > max) return;
    sip(player, state, "brew", nowMs);
    if (Number(player.getHitpoints?.() ?? 0) <= max && bite(player, true)) onEvent("combo", state);
  }

  // Potions. tsps's PvP bots carry brews, restores and boosts (most builds do) but never drink them
  // in a fight. A sip doesn't delay the attack the way food does (it only holds the next bite 3
  // ticks), so a skilled PKer brews with a bite when still low, brews down once the food is gone,
  // restores what the brews drained, and sips their boost again when it has worn off, those two only
  // while safe.
  const POTIONS = [
    ["brew", /^saradomin brew/i],
    ["restore", /^super restore|^sanfew serum/i],
    ["melee", /^(divine )?super combat potion/i, ["ATTACK", "STRENGTH"]],
    ["melee", /^super strength/i, ["STRENGTH"]],
    ["melee", /^super attack/i, ["ATTACK"]],
    ["ranged", /^(divine )?ranging potion|^(divine )?bastion potion/i, ["RANGED"]],
    ["magic", /^(divine )?magic potion|^(divine )?battlemage potion/i, ["MAGIC"]],
  ];
  const potionDefinitions = new Map();
  const potionOf = (id) => {
    if (!(id > 0)) return null;
    let potion = potionDefinitions.get(id);
    if (potion === undefined) {
      const name = String(ItemDefinition.forId(id)?.getName?.() ?? "");
      potion = POTIONS.find(([, pattern]) => pattern.test(name)) ?? null;
      potionDefinitions.set(id, potion);
    }
    return potion;
  };
  const potionKind = (id) => potionOf(id)?.[0] ?? null;
  /** Whether the bot carries a potion of `kind`. */
  const carries = (player, kind) => (player.getInventory?.()?.getItems?.() ?? []).some((item) => potionKind(item?.getId?.()) === kind);
  /** Sips the first potion of `kind`, optionally requiring it to boost a faded skill. */
  function sip(player, state, kind, nowMs, fadedSkills = null) {
    const inventory = player.getInventory?.();
    const items = inventory?.getItems?.() ?? [];
    const slot = items.findIndex((item) => {
      const potion = potionOf(item?.getId?.());
      return potion?.[0] === kind && (!fadedSkills || potion[2]?.some((name) => fadedSkills.includes(name)));
    });
    if (slot < 0) return false;
    const id = items[slot].getId();
    ItemActionPacketListener.handleAction(player, Inventory.INTERFACE_ID, id, slot, 1);
    if (inventory.getItems()[slot]?.getId?.() === id) return false;
    if (kind === "brew") {
      state.pvp.lastFoodAt = nowMs;
      state.pvp.tacticsBrews = Number(state.pvp.tacticsBrews ?? 0) + 1;
    }
    onEvent(kind === "brew" ? "brew" : kind === "restore" ? "restore" : "repot", state);
    return true;
  }
  const STYLE_SKILLS = { melee: ["ATTACK", "STRENGTH"], ranged: ["RANGED"], magic: ["MAGIC"] };
  function potions(player, state, ate, chance, nowMs) {
    const timers = player.getTimers?.();
    if (!timers || timers.has?.(TimerKey.POTION) || timers.has?.(TimerKey.STUN)) return false;
    const combat = player.getCombat?.();
    if (!combat?.getTarget?.() && !combat?.getAttacker?.()) return false;
    const skills = player.getSkillManager?.();
    const hp = Number(player.getHitpoints?.() ?? 0);
    const share = hp / maxHp(player);
    const settings = data.potions ?? {};
    const low = Number(settings.brewBelow ?? 0.5);
    // One roll per tick it would act.
    const act = () => random() < chance;
    // The brews drain attack, strength, ranged and magic.
    const drained = ["ATTACK", "STRENGTH", "RANGED", "MAGIC"].some((name) => {
      const skill = Skill[name];
      return skill !== undefined && Number(skills.getCurrentLevel(skill)) < Number(skills.getMaxLevel(skill)) - Number(settings.drainedBy ?? 4);
    });
    // A super restore after their brews, always: the next sip once a brew has drained a stat, before another
    // brew, whatever their HP and with a bite or not, as every player who brews knows to (Luka 11-06: "they
    // should ALWAYS [sip] super restore after sara brews ... common knowledge, for all builds that use it").
    // It used to wait for two brews and never came below 40% of their HP, so a fight going badly was fought
    // on brew-drained Attack and Strength: a zerker's lost fights had 3 brews to 1.3 restores.
    if (drained && Number(state.pvp.tacticsBrews ?? 0) > 0 && carries(player, "restore")) {
      if (!sip(player, state, "restore", nowMs)) return false;
      state.pvp.tacticsBrews = 0;
      return true;
    }
    // With a bite this tick and still low: a brew with it. With no food left and low: brew down.
    const foodLeft = typeof isFood !== "function" || (player.getInventory?.()?.getItems?.() ?? []).some((item) => isFood(item?.getId?.()));
    if (share <= low && (ate || !foodLeft)) {
      return act() && sip(player, state, "brew", nowMs);
    }
    if (ate) return false;
    // Drained some other way: a restore while they're safe (it holds the next bite 3 ticks too).
    if (drained && share >= Number(settings.safeAbove ?? 0.65)) {
      if (!act() || !sip(player, state, "restore", nowMs)) return false;
      state.pvp.tacticsBrews = 0;
      return true;
    }
    if (share < Number(settings.safeAbove ?? 0.65)) return false;
    // Safe: the boost of the style in hand, once it has faded.
    const type = combat.resolveMethodForCurrentCycle?.()?.type?.();
    const style = type === undefined ? null : styleOf(type);
    const faded = (STYLE_SKILLS[style] ?? []).filter((name) => {
      const skill = Skill[name];
      return skill !== undefined && Number(skills.getCurrentLevel(skill)) <= Number(skills.getMaxLevel(skill)) + Number(settings.fadedAt ?? 3);
    });
    // Separate attack and strength doses must help the stat that faded, regardless of slot order.
    return faded.length > 0 && act() && sip(player, state, style, nowMs, faded);
  }

  /** "player-bots:pvp-defensive-action": tsps sends a bot home when its food is gone, brews or not, and a
   *  PKer goes, as a player tele's out of a fight that has turned. It stays and brews down (potions) only
   *  when it's winning (the target in reach of a KO on its next attack) or, now and then, when it's
   *  reckless (its personality's risk: a rusher gambles, a rat never does): one roll each time its food
   *  runs out. A bot without "flee" (for tests) brews down whatever the fight, as before. */
  function keepFighting(request) {
    const { player, state } = request ?? {};
    const pvp = state?.pvp;
    if (!player || !pvp || pvp.retreat || request.result || typeof isFood !== "function") return;
    const skill = skillOf(state);
    if (skill == null || habitsFor(state, skill).potions <= 0) return;
    const items = player.getInventory?.()?.getItems?.() ?? [];
    if (items.some((item) => isFood(item?.getId?.()))) {
      pvp.tacticsStays = null;
      return;
    }
    if (!items.some((item) => potionKind(item?.getId?.()) === "brew")) return;
    if (!without(state, "flee")) {
      pvp.tacticsStays ??= random() < 0.5 * clamp01(Number(traitsOf(state)?.risk ?? 0));
      if (!pvp.tacticsStays && !koInReach(player, state, Date.now())) return;
    }
    request.result = { handled: false, status: "running" };
  }

  /** Low on food, the last of the special goes in, as PKers spend it rather than run or die with it: from dump.food
   *  pieces of food or fewer, the KO reserve (spendOrSave) isn't kept any more. It goes in at the first chance a
   *  player takes against a hurt target. Dedicated finishers still need a KO chance. The biggest-hitting special
   *  first, from within a swing's reach (as planKo's), as the attack comes ready
   *  (an instant one at once); a melee one waits for PID over a tick-eater while it isn't risky, as a KO special
   *  does. None into a protection prayer (usable) or a vengeance (special(), before this). One roll of the dump
   *  habit per opponent: a novice now and then forgets. With the energy spent, runForIt can take it home. True when
   *  it fired. */
  function dump(ctx, hpLeft, view, habits) {
    const { player, state, target, nowMs } = ctx;
    const pvp = state.pvp;
    if (!(habits.dump > 0) || hpLeft / maxHp(target) > healthyAbove || typeof isFood !== "function" ||
        pvp.retreat || player.isSpecialActivated?.() === true) return false;
    const food = foodOf(player);
    if (food > Number(data.dump?.food ?? 3)) return false;
    const key = target.getUsername?.() ?? "";
    if (pvp.tacticsDumpOf !== key) {
      pvp.tacticsDumpOf = key;
      pvp.tacticsDumpGo = random() < habits.dump;
    }
    if (!pvp.tacticsDumpGo) return false;
    const risky = food <= Number(data.dump?.riskyFood ?? 1);
    const eatLocked = target.getTimers?.()?.has?.(TimerKey.FOOD) === true;
    const ready = attackDue(player, state);
    const distance = tiles(player.getLocation(), target.getLocation());
    const reach = rushReach(player);
    const onPid = risky || eatLocked || !pvp.tacticsKoPid || !tickEater(target) || hasPid(player, target);
    const best = usable(player, view, nowMs, Number(pvp.generatedSpecAmmoId ?? -1))
      .filter((option) => (option.inReach || (option.style === "melee" && distance <= reach)) &&
        (option.instant || ready) && (onPid || option.style !== "melee") &&
        canSpendPressureSpec(player, view, state, option, hpLeft))
      .sort((a, b) => b.max - a.max)[0];
    if (!best || !fire(ctx, best)) return false;
    pvp.tacticsSpendHp = hpLeft;
    onEvent(risky ? "dumpRisky" : "dump", state, { weaponId: best.weaponId, food });
    return true;
  }

  /** The pieces of food a bot carries (tsps's food list; none without it). */
  function foodOf(player) {
    return typeof isFood === "function" ? (player.getInventory?.()?.getItems?.() ?? []).filter((item) => isFood(item?.getId?.())).length : 0;
  }

  /** "player-bots:pvp-defensive-action": a fight it can't win any more is left as a player leaves it, while there's
   *  still a bite or few left: no more than run.food pieces of food, no special it could use and no KO in reach of
   *  its next attack (outlook), and not ahead on the HP bars a player sees. tsps's escape then teleports at once,
   *  where tsps's own waits for the last bite and runs first, which the opponent's next hits often end (the
   *  population's `escape` decides: its runners go home on foot instead). Only where
   *  a teleport goes at once (below level 20 of the Wilderness, not teleblocked; an arena's fights have nowhere to
   *  go). As often as the ramp of skill says (`run`), one roll per opponent: a novice now and then fights on to the
   *  end. Out of food, keepFighting has it. */
  function runForIt(request) {
    const { player, state } = request ?? {};
    const pvp = state?.pvp;
    if (!player || !pvp || pvp.retreat || request.result || state.mode !== "pvp" || typeof isFood !== "function") return;
    // CUSTOM(tsps-pk): a bot that must fight to the end (the Deadman Tournament's) never runs for it.
    if (player.getAttribute?.("player-bots:no-retreat") === true) return;
    // Where a teleport goes at once: in the Wilderness below level 20 (tsps's own limit), not teleblocked. Deeper,
    // tsps's escape runs on foot with auto-retaliate off, free hits for the chaser: it fights on there.
    const at = player.getLocation?.();
    if (!at || Wilderness?.isIn?.(player) !== true || Number(Wilderness.levelAt(at.getX(), at.getY())) >= TELEPORT_BELOW) return;
    if (player.getCombat?.()?.getTeleblockTimer?.()?.finished?.() === false) return;
    const skill = skillOf(state);
    const chance = skill == null ? 0 : habitsFor(state, skill).run;
    const combat = player.getCombat?.();
    if (!(chance > 0) || (!combat?.getTarget?.() && !combat?.getAttacker?.())) return;
    const food = foodOf(player);
    if (food <= 0 || food > Number(data.run?.food ?? 3)) return;
    const nowMs = Number(request.nowMs ?? Date.now());
    const view = outlook(player, state, nowMs);
    const share = (who) => Number(who.getHitpoints?.() ?? 0) / maxHp(who);
    if (!view || view.ko || view.spec || share(player) > share(view.target)) return;
    const key = view.target.getUsername?.() ?? "";
    if (pvp.tacticsRunOf !== key) {
      pvp.tacticsRunOf = key;
      pvp.tacticsRunGo = random() < chance;
    }
    if (!pvp.tacticsRunGo) return;
    if (typeof escape === "function") {
      escape(player, pvp, nowMs, food, request);
    } else {
      pvp.retreat = { tryTeleport: true, autoRetaliate: player.autoRetaliateReturn?.() ?? true, teleportStarted: false, runUntilMs: nowMs };
      player.setAutoRetaliate?.(false);
      clearMovementRequest?.(player);
      player.getMovementQueue?.()?.reset?.();
    }
    onEvent("run", state, { food });
  }

  /** Whether the bot's next attack could KO its opponent: its weapon's plausible high roll, or a special
   *  it could use, against their HP as its XP drops say. */
  function koInReach(player, state, nowMs) {
    const target = opponentOf(player, state);
    const combat = player.getCombat?.();
    if (!target || !combat) return false;
    const hp = Number(target.getHitpoints?.() ?? 0);
    const flying = inFlight(player, target, habitsFor(state, skillOf(state) ?? 0).notice);
    const hpLeft = hp - flying;
    if (!(hpLeft > 0)) return true;
    const type = combat.resolveMethodForCurrentCycle?.()?.type?.();
    let max = type === CombatType.MELEE ? meleeMax(player, state)
      : type === CombatType.RANGED ? DamageFormulas.calculateMaxRangedHit(player, false) : 0;
    if (prays(target, type)) max *= prayerFactor;
    const view = flying > 0 ? withHitpoints(target, hpLeft) : target;
    for (const option of usable(player, view, nowMs, Number(state.pvp.generatedSpecAmmoId ?? -1))) if (option.inReach) max = Math.max(max, option.max);
    return PLAUSIBLE * max >= hpLeft;
  }

  /** Finishing: with the opponent in reach of a KO on the bot's next attack (its weapon's plausible
   *  high roll, or a special it could use, against their HP as its XP drops say), it attacks instead of
   *  eating (food delays the attack 3 ticks): as often as `finish` says when it's safe from their next
   *  hit, as often as `risk` (its personality's) says when it isn't. One roll per KO window. */
  function finishing(player, state, finish, risk, nowMs) {
    const target = opponentOf(player, state);
    const combat = player.getCombat?.();
    if (!target || combat?.getTarget?.() !== target || combat?.willAttackBeReadyIn?.(1) !== true) return false;
    const hp = Number(target.getHitpoints?.() ?? 0);
    const flying = inFlight(player, target, habitsFor(state, skillOf(state) ?? 0).notice);
    const hpLeft = hp - flying;
    if (!(hpLeft > 0)) return false;
    const type = combat.resolveMethodForCurrentCycle?.()?.type?.();
    // Only a swing that can go out now counts: the weapon in hand with them in its reach, else a special in reach.
    // A maul still walking up to them was "ready" too, and held every bite off for as long as it walked.
    const inReach = type !== undefined && tiles(player.getLocation(), target.getLocation()) <= REACH_TILES[styleOf(type)];
    let max = !inReach ? 0 : type === CombatType.MELEE ? meleeMax(player, state)
      : type === CombatType.RANGED ? DamageFormulas.calculateMaxRangedHit(player, false) : 0;
    if (prays(target, type)) max *= prayerFactor;
    const view = flying > 0 ? withHitpoints(target, hpLeft) : target;
    for (const option of usable(player, view, nowMs, Number(state.pvp.generatedSpecAmmoId ?? -1))) if (option.inReach) max = Math.max(max, option.max);
    if (PLAUSIBLE * max < hpLeft) return false;
    // Safe: their next hit (the weapon in their hand) can't take the bot down.
    const theirs = target.getCombat?.()?.resolveMethodForCurrentCycle?.()?.type?.();
    let threat = theirs === CombatType.MELEE ? meleeMax(target, state)
      : theirs === CombatType.RANGED ? DamageFormulas.calculateMaxRangedHit(target, false) : 30;
    if (prays(player, theirs)) threat *= prayerFactor;
    const after = Number(player.getHitpointsAfterPendingDamage?.() ?? player.getHitpoints?.() ?? 0);
    // Their next hit could take the bot down too: only a risk-taker (its personality's `risk`) goes for it.
    const safe = after > threat;
    // An opening can stay the same while the opponent's next hit becomes lethal.
    const window = `${target.getUsername?.()}:${hpLeft}:${safe}`;
    if (state.pvp.tacticsFinishWindow !== window) {
      state.pvp.tacticsFinishWindow = window;
      state.pvp.tacticsFinishGo = random() < (safe ? finish : risk);
      if (state.pvp.tacticsFinishGo) onEvent("finish", state, { safe });
    }
    return state.pvp.tacticsFinishGo === true;
  }

  /** Give up the food turn only when a real attack is available right now: for a picky bot (pickyOf, by skill) a
   *  good one, a likely KO (goodRoll of its max does it) while their best hit can't take the bot down first; for
   *  the rest any KO chance, as often as their boldness says (leanOf, by personality). */
  function riskAttack(player, state, skill, nowMs) {
    const risk = riskOf(state);
    const pvp = state.pvp;
    const hp = Number(player.getHitpoints?.() ?? 0);
    const ratio = hp / maxHp(player);
    if (!risk || ratio <= risk.criticalBelow || ratio > risk.tryBelow || pvp.retreat || player.isSpecialActivated?.() === true ||
        player.getTimers?.()?.has?.(TimerKey.STUN) ||
        Number(player.getHitpointsAfterPendingDamage?.() ?? hp) <= 0) return false;
    const picky = pickyOf(skill);
    const gamble = clamp01(Number(risk.chance ?? 0) * Math.max(0, leanOf(state)));
    if (picky <= 0 && gamble <= 0) return false;
    const combat = player.getCombat?.();
    const target = opponentOf(player, state);
    if (!target || combat?.getTarget?.() !== target || venged(target) ||
        !player.getLocation?.() || !target.getLocation?.()) return false;

    const cycle = World.getProcessCycle();
    if (pvp.riskAttackTick === cycle) return true;
    const ready = attackDue(player, state);
    const habits = habitsFor(state, skill);
    const targetHp = Number(target.getHitpoints?.() ?? 0);
    const hpLeft = targetHp - inFlight(player, target, habits.notice, cycle + Number(!hasPid(player, target)));
    if (hpLeft <= 0) return false;
    const view = hpLeft < targetHp ? withHitpoints(target, hpLeft) : target;
    const specs = usable(player, view, nowMs, Number(pvp.generatedSpecAmmoId ?? -1))
      .filter((option) => (option.instant || ready) && instantReach(player, target, option))
      .sort((a, b) => b.max - a.max);
    const method = combat.resolveMethodForCurrentCycle?.();
    const type = method?.type?.();
    const style = type == null ? null : styleOf(type);
    const normalMax = !ready || !style || !instantReach(player, target, { type, style, attackDistance: method.attackDistance?.(player) }) ? 0 :
      (type === CombatType.MELEE ? meleeMax(player, state) : type === CombatType.RANGED
        ? DamageFormulas.calculateMaxRangedHit(player, false) : Number(DamageFormulas.calculateMaxMagicHit?.(player) ?? 0)) *
        (prays(target, type) ? prayerFactor : 1);
    const main = Number(pvp.generatedPrimaryWeaponId ?? -1);
    const finisher = ready && main > 0 && typeOfWeapon(main) === CombatType.RANGED && pvp.preferredCombatStyle !== "hybrid"
      ? rangedFinisher(player, state, nowMs) : null;
    const finisherMax = finisher ? finisher.max * (prays(target, CombatType.MELEE) ? prayerFactor : 1) : 0;
    const goodRoll = Number(risk.goodRoll ?? PLAUSIBLE);
    // A KO this turn could give: a special, the melee finisher, or the hit in hand. Good: a likely one (goodRoll of
    // its max does it; a melee special's odds as strict as a planned KO's). Loose: a plausible high roll of it.
    const koBy = (good) => {
      const spec = specs.find((option) => canKo(player, view, option, hpLeft, !good) && (!good || option.max * goodRoll >= hpLeft)) ?? null;
      const melee = Boolean(finisher) && finisherMax * (good ? goodRoll : OPPORTUNE) >= hpLeft &&
        reachesWithMelee(player, target, finisher.weaponId);
      return spec || melee || normalMax * (good ? goodRoll : PLAUSIBLE) >= hpLeft ? { spec, melee } : null;
    };
    // Their best hit, a special they can afford and a switch with PID among it (burstOf), short of the bot's HP
    // after the hits already on their way: skipping the bite can't cost it the fight this turn.
    const theirs = picky > 0 ? burstOf(target, player, nowMs, state) : null;
    const hpAfter = Number(player.getHitpointsAfterPendingDamage?.() ?? hp);
    const good = picky > 0 && (!theirs || theirs.max < hpAfter) ? koBy(true) : null;
    const ko = good ?? (gamble > 0 ? koBy(false) : null);
    if (!ko) return false;
    const chance = good ? Math.max(picky, gamble) : gamble * (1 - picky);

    const last = pvp.riskRoll;
    if (last?.target !== target || last.hp !== hp || last.hpLeft !== hpLeft || last.good !== Boolean(good)) {
      pvp.riskRoll = { target, hp, hpLeft, good: Boolean(good), go: random() < chance };
    }
    if (!pvp.riskRoll.go) return false;
    const ctx = { player, state, target, nowMs };
    if (ko.spec) {
      if (!fire(ctx, ko.spec)) return false;
    } else if (ko.melee && !swingHeavy(ctx, finisher, HEAVY_SWING_MS)) return false;
    pvp.riskAttackTick = cycle;
    onEvent(good ? "riskAttackGood" : "riskAttack", state, { weaponId: cache.getWeaponId(player), special: !!ko.spec });
    return true;
  }

  /** A bite as a player clicks it: a food (a combo food, the karambwan, with `combo`) if its delay is up.
   *  True when it went down. */
  function bite(player, combo) {
    const timers = player.getTimers?.();
    if (typeof isFood !== "function" || !timers || timers.has?.(TimerKey.STUN) || timers.has?.(combo ? TimerKey.KARAMBWAN : TimerKey.FOOD)) return false;
    const inventory = player.getInventory?.();
    const items = inventory?.getItems?.() ?? [];
    const slot = items.findIndex((item) => isFood(item?.getId?.()) && isCombo(item.getId()) === combo);
    if (slot < 0) return false;
    const item = items[slot];
    const amount = item.getAmount?.() ?? 1;
    ItemActionPacketListener.handleAction(player, Inventory.INTERFACE_ID, item.getId(), slot, 1);
    const after = inventory.getItems()[slot];
    return after?.getId?.() !== item.getId() || (after.getAmount?.() ?? 1) < amount;
  }

  /** Try a regular bite, then brew and combo food if the bot is still in danger. */
  function eatThrough(player, state, hpLimit, nowMs) {
    let ate = bite(player, false);
    if (Number(player.getHitpoints?.() ?? 0) <= hpLimit && sip(player, state, "brew", nowMs)) ate = true;
    if (Number(player.getHitpoints?.() ?? 0) <= hpLimit && bite(player, true)) ate = true;
    if (!ate) return false;
    state.pvp.lastFoodAt = nowMs;
    state.pvp.tacticsDanger = null;
    return true;
  }

  /** Notice each swing once. Keep watching it while food is locked or HP is still safe. */
  function react(player, state, chance, skill, nowMs) {
    const cycle = World.getProcessCycle();
    const opponent = opponentOf(player, state);
    for (const swing of swings.get(player) ?? []) {
      if (swing.attacker !== opponent || cycle - swing.cycle > SWING_TICKS ||
          !swing.parts.some((part) => part.remaining > 0)) continue;
      if (swing.reactAt === undefined) {
        const careful = Math.max(0, Number(traitsOf(state)?.careful ?? 1));
        swing.reactAt = random() < chance * careful
          ? swing.cycle + 1 + Math.floor(random() * (between(data.react?.ticks ?? [0, 0], skill) + 1)) : Infinity;
      }
      if (cycle < swing.reactAt) continue;
      const hp = Number(player.getHitpoints?.() ?? 0);
      const max = swingMax(swing, player, state);
      if (!(hp > 0) || hp > max || !eatThrough(player, state, max, nowMs)) continue;
      swing.reactAt = Infinity;
      onEvent("react", state, { special: swing.parts.some((part) => part.special) });
      return true;
    }
    return false;
  }

  /** Eat immediately at critical HP or when an in-range melee swing could plausibly KO.
   *  Melee can land before the next food decision. Estimate the threat from the weapon and HP bar,
   *  then eat enough to get out of a plausible KO. At critical HP, heal past the full hit. */
  function panicEat(player, state, nowMs) {
    const pvp = state.pvp;
    const hp = Number(player.getHitpoints?.() ?? 0);
    const health = maxHp(player);
    if (!(hp > 0) || (!pvp.tacticsPanic && hp > health * Math.max(0.5, eatUpTo))) return false;
    const opponent = opponentOf(player, state);
    const combat = opponent?.getCombat?.();
    const method = combat?.resolveMethodForCurrentCycle?.();
    const from = opponent?.getLocation?.();
    const to = player.getLocation?.();
    const meleeDue = method?.type?.() === CombatType.MELEE &&
      combat.getTarget?.() === player && combat.willAttackBeReadyIn?.(1) &&
      from && to && from.getZ() === to.getZ() &&
      tiles(from, to) <= (method.attackDistance?.(opponent) ?? REACH_TILES.melee);
    if (!pvp.tacticsPanic && hp > health * 0.5 && !meleeDue) return false;

    const hit = Number((opponent ? threatOf(opponent, player, state) : null)?.hit ?? 0);
    if (!(hit > 0) || hp > hit) {
      pvp.tacticsPanic = false;
      return false;
    }
    const critical = pvp.tacticsPanic || hp <= Math.max(hit / 2, health * 0.15);
    const limit = critical ? hit : Math.floor(PLAUSIBLE * hit);
    if (!critical && (!meleeDue || hp > limit)) return false;
    if (!eatThrough(player, state, limit, nowMs)) return false;
    // Only critical HP carries panic into later ticks. An imminent swing uses one decision.
    pvp.tacticsPanic = Boolean(critical);
    onEvent("panic", state, { hit: Math.round(hit) });
    return true;
  }

  /** Cover an opponent committing to ranged pressure and heal through swings already rolled. */
  function defendHybrid(player, opponent, state, policy) {
    if (!policy || state?.pvp?.preferredCombatStyle !== "hybrid" || state.pvp.retreat) return;
    const hp = Number(player.getHitpoints?.() ?? 0);
    const health = maxHp(player);
    if (hp <= 0) return;

    const cycle = World.getProcessCycle();
    const seen = swings.get(player) ?? [];
    const recent = seen.at(-1);
    // TSPS checks a player's protection when the opponent attacks. Two visible attacks
    // with the same weapon give the hybrid a read to use before the next one.
    if (recent?.attacker === opponent && recent.repeatFrom !== undefined &&
        recent.cycle < cycle && cycle - recent.cycle <= policy.pressureReadTicks &&
        recent.cycle - recent.repeatFrom <= policy.pressureReadTicks &&
        recent.weaponId === cache.getWeaponId(opponent) && recent.parts.every((part) => part.type === CombatType.RANGED) &&
        !prays(player, CombatType.RANGED)) {
      const from = opponent.getLocation?.();
      const to = player.getLocation?.();
      const protection = PrayerHandler.getProtectingPrayer(CombatType.RANGED);
      const prayer = PrayerData?.prayerData?.get(protection);
      if (from && to && from.getZ() === to.getZ() && tiles(from, to) <= recent.rangedReach &&
          prayer && PrayerHandler.canUse(player, prayer, false)) {
        PrayerHandler.activatePrayerPrayerId(player, protection);
        if (prays(player, CombatType.RANGED)) onEvent("hybridRangedRead", state);
      }
    }
    // The poison orb and last splat tell the player what the next pulse can do.
    // Leave room for it when it can overlap the next few combat turns.
    let affliction = 0;
    if (player.isPoisoned?.() && policy.afflictionLeadTicks > 0) {
      const untilPulse = player.getCombat?.()?.getPoisonClock?.()?.snapshot?.()?.ticksUntilPulse;
      if (untilPulse <= policy.afflictionLeadTicks) {
        const severity = Number(player.getPoisonDamage?.() ?? 0);
        affliction = player.isVenomed?.() ? severity : api?.core?.CombatPoisonEffect?.damageFromSeverity?.(severity) ?? 0;
      }
    }
    if (hp > health * policy.reactionHealth + affliction) return;

    let danger = 0;
    for (const swing of seen) {
      if (swing.attacker !== opponent || swing.cycle >= cycle || cycle - swing.cycle > SWING_TICKS) continue;
      for (const part of swing.parts) {
        const { type, max, remaining } = part;
        if (remaining <= 0 || !Number.isFinite(max) ||
            (type !== CombatType.RANGED && type !== CombatType.MELEE && type !== CombatType.MAGIC)) continue;
        // Switching now cannot retroactively reduce the damage already rolled.
        danger += max * policy.threatFraction * (part.protectedAtLaunch ? prayerFactor : 1);
      }
    }
    const limit = Math.max(health * policy.criticalHealth, danger);
    if (hp <= limit + affliction && eatThrough(player, state, limit + affliction, Date.now())) {
      onEvent(hp > limit ? "hybridAffliction" : "hybridDefence", state, { ate: true });
    }
  }

  /** tsps eats for F2P bots at a fixed 24 HP whatever the threat (no combo food there), so out of
   *  a KO range (a 2h in their hand) a wary F2P bot eats by itself. True when it ate. */
  function f2pEat(player, state, nowMs) {
    if (typeof isFood !== "function" || player.getTimers?.()?.has?.(TimerKey.FOOD) || player.getTimers?.()?.has?.(TimerKey.STUN)) return false;
    const inventory = player.getInventory?.();
    const items = inventory?.getItems?.() ?? [];
    const slot = items.findIndex((item) => isFood(item?.getId?.()));
    if (slot < 0) return false;
    const item = items[slot];
    const amount = item.getAmount?.() ?? 1;
    ItemActionPacketListener.handleAction(player, Inventory.INTERFACE_ID, item.getId(), slot, 1);
    const after = inventory.getItems()[slot];
    if (after?.getId?.() === item.getId() && (after.getAmount?.() ?? 1) >= amount) return false;
    state.pvp.lastFoodAt = nowMs;
    state.pvp.tacticsDanger = null;
    onEvent("f2pEat", state);
    return true;
  }

  /** A spare ring can be worn when the first has shattered without changing the rest of the kit. */
  function replaceRecoil(player, state) {
    const id = ItemIdentifiers?.RING_OF_RECOIL;
    const ring = player.getEquipment?.()?.get?.(Equipment.RING_SLOT);
    const target = player.getCombat?.()?.getTarget?.();
    if (!Number.isInteger(id) || (ring?.getId?.() ?? -1) >= 0 || !(player.getHitpoints?.() > 0) ||
        target?.isPlayer?.() !== true || target.isRegistered?.() !== true || !(target.getHitpoints?.() > 0)) return;
    const slot = player.getInventory?.()?.getSlotForItemId?.(id) ?? -1;
    if (slot < 0) return;
    EquipPacketListener.equip(player, id, slot, Inventory.INTERFACE_ID);
    if (player.getEquipment().get(Equipment.RING_SLOT)?.getId?.() === id) onEvent("recoilReplaced", state);
  }

  /** A Vengeance click after a brew can fail the Magic requirement and reset combat. */
  function deferVengeance(player, state, nowMs) {
    if (!MagicSpellbook || player.getSpellbook?.() !== MagicSpellbook.LUNAR) return;
    const required = EffectSpells?.VENGEANCE?.levelRequired?.();
    const level = player.getSkillManager?.()?.getCurrentLevel?.(Skill.MAGIC);
    if (!(level < required) || nowMs < Number(state.pvp.nextVengeanceAttemptAt ?? 0)) return;
    state.pvp.nextVengeanceAttemptAt = nowMs + 1;
    onEvent("vengeanceDeferred", state);
  }

  /** The bot an eating turn is for (player-bots:eat-tick, eat-ticked), with its state. */
  function eaterOf({ node, context }) {
    const player = context?.player ?? null;
    const state = player ? context?.state ?? node?.botStatesByName?.get?.(player.getUsername?.()) : null;
    return { player, state };
  }

  /** Puts the habits to work, through tsps's events; which are on (a tsps that changed turns its part off). */
  function install() {
    const registry = (globalThis[REGISTRY] ??= {});
    Object.assign(registry, {
      special,
      pressure,
      eatRatio(ratio, player, state) {
        const skill = player && state?.mode === "pvp" && state.pvp ? skillOf(state) : null;
        if (skill == null) return ratio;
        if (eating && !without(state, "eating")) {
          state.pvp.tacticsEatOffset ??= eatOffset(skill);
          ratio = Math.max(0.1, Math.min(Number(eating.ceiling ?? 0.6), ratio + state.pvp.tacticsEatOffset));
        }
        ratio = Math.max(0.1, Math.min(0.9, ratio - eatMarginOf(state, skill)));
        const wary = habitsFor(state, skill).wary;
        return wary > 0 ? Math.max(ratio, dangerRatio(player, state, wary, Date.now())) : ratio;
      },
      eatProfile(profile, state) {
        const skill = profile && state?.mode === "pvp" && state.pvp ? skillOf(state) : null;
        if (skill == null) return profile;
        // A PKer who eats on the swings it sees (react) reads no hit's roll before its splat.
        if (seeing && !without(state, "react") && habitsFor(state, skill).react > 0) return withTickEat(profile, 0);
        return eating && !without(state, "eating") ? withTickEat(profile, tickEatChance(state, skill)) : profile;
      },
      react(player, state) {
        const skill = seeing && player && state?.mode === "pvp" && state.pvp && !without(state, "react") ? skillOf(state) : null;
        const chance = skill == null ? 0 : habitsFor(state, skill).react;
        return chance > 0 && Number(player.getHitpoints?.() ?? 0) > 0 && react(player, state, chance, skill, Date.now());
      },
      sawSwing,
      sawSplat,
      /** Whether a PvP bot is still reaching for food after a hit (true: no bite this tick). A lethal hit on
       *  its way is left to the tick-eat. */
      eatHold(player, state) {
        const skill = eating && player && state?.mode === "pvp" && state.pvp && !without(state, "eating") ? skillOf(state) : null;
        if (skill == null) return false;
        const pvp = state.pvp;
        const hp = Number(player.getHitpoints?.() ?? 0);
        const cycle = World.getProcessCycle();
        if (hp < Number(pvp.tacticsSeenHp ?? hp)) {
          // Already reaching for food, another hit doesn't start the reach over in a KO weapon's reach (below).
          if (cycle >= Number(pvp.tacticsEatAt ?? 0)) pvp.tacticsHitAt = cycle;
          pvp.tacticsEatAt = cycle + Math.floor(random() * (between(eating.reactTicks ?? [0, 0], skill) + 1));
        }
        pvp.tacticsSeenHp = hp;
        if (Number(player.getHitpointsAfterPendingDamage?.() ?? hp) <= 0) return false;
        // In reach of their KO weapon (wary's danger), a tick to react at most: the 2-3 a weaker PKer took after
        // a knife hit were the ticks a rusher's maul came out and landed in.
        const dangerous = Number(pvp.tacticsDanger?.ratio ?? 0) > 0;
        return cycle < (dangerous ? Math.min(Number(pvp.tacticsEatAt ?? 0), Number(pvp.tacticsHitAt ?? 0) + 1) : Number(pvp.tacticsEatAt ?? 0));
      },
      combo(player, state) {
        if (player && state?.mode === "pvp" && state.pvp && skillOf(state) != null) combo(player, state, Date.now());
      },
      panic(player, state) {
        const skill = player && state?.mode === "pvp" && state.pvp && !without(state, "panic") ? skillOf(state) : null;
        return skill != null && panicEat(player, state, Date.now());
      },
      /** After a bite: where the next one goes. */
      ate(player, state) {
        const skill = eating && player && state?.mode === "pvp" && state.pvp ? skillOf(state) : null;
        if (skill != null) state.pvp.tacticsEatOffset = eatOffset(skill);
      },
      finish(player, state) {
        const skill = player && state?.mode === "pvp" && state.pvp ? skillOf(state) : null;
        const finish = skill == null ? 0 : habitsFor(state, skill).finish;
        const risk = skill == null || without(state, "eating") ? 0 : clamp01(Number(traitsOf(state)?.risk ?? 0));
        return (finish > 0 || risk > 0) && Number(player.getHitpoints?.() ?? 0) > 0 && finishing(player, state, finish, risk, Date.now());
      },
      potions(player, state, ate) {
        const skill = player && state?.mode === "pvp" && state.pvp ? skillOf(state) : null;
        const chance = skill == null ? 0 : habitsFor(state, skill).potions;
        return chance > 0 && Number(player.getHitpoints?.() ?? 0) > 0 && potions(player, state, ate, chance, Date.now());
      },
      f2pEat(player, state) {
        const skill = player && state?.mode === "pvp" && String(state.pvp?.loadoutId ?? "").startsWith("f2p_") ? skillOf(state) : null;
        const hp = Number(player.getHitpoints?.() ?? 0);
        if (skill == null || hp <= 0) return false;
        const nowMs = Date.now();
        // Low (where tsps's F2P bots end up eating, after the extra hit they wait for), a player eats once
        // they've reached for food.
        const eatAt = Math.round(F2P_EAT_AT - maxHp(player) * eatMarginOf(state, skill));
        if (eating && !without(state, "eating") && hp <= Math.min(eatAt, maxHp(player) - 1)) return f2pEat(player, state, nowMs);
        // On a run home on foot (pk.js runHome, which reads the chaser: retreat.threat), out of the chaser's burst:
        // tsps's F2P eating is a fixed point, which the eat-at ratio the members' runners eat by doesn't move.
        const run = state.pvp.retreat;
        if (run?.onFoot === true && hp <= Number(run.threat?.burst ?? 0)) return f2pEat(player, state, nowMs);
        const wary = habitsFor(state, skill).wary;
        return wary > 0 && dangerRatio(player, state, wary, nowMs) > 0 && f2pEat(player, state, nowMs);
      },
      brain(controller, context) {
        const player = context?.player;
        const state = player ? controller.botStatesByName?.get?.(player.getUsername?.()) : null;
        if (!state?.pvp) return;
        brainTick(state.pvp);
        if (state.mode !== "pvp" || skillOf(state) == null) return;
        if (usesZerkerTactics(state)) {
          replaceRecoil(player, state);
          deferVengeance(player, state, Number(context.nowMs ?? Date.now()));
        }
        // Our bots fight in their build's attack styles, Rapid on a bow whatever their personality or skill. In our
        // worlds every bot does; in a bench's server, where tsps's keep their weapon's (keepUpstreamStyles), tsps's
        // code keeps a bot that opted in on them through its switches and attacks (usePvpStyles); either switch off,
        // neither.
        if (!without(state, "rapid") && !without(state, "style")) cache.usePvpStyles?.(player);
        if (!without(state, "rapid")) rapid(player);
        if (!without(state, "style")) useMeleeStyle(player);
      },
      space(controller, context) {
        const player = context?.player;
        const state = player ? controller.botStatesByName?.get?.(player.getUsername?.()) : null;
        if (state?.pvp?.tacticsHeavy) stowHeavy(player, state);
        const skill = state?.mode === "pvp" && state.pvp ? skillOf(state) : null;
        if (skill == null) return;
        const habits = habitsFor(state, skill);
        const nowMs = Date.now();
        const rushing = state.pvp.tacticsRush;
        if (rushing && nowMs < rushing.until && rushing.target?.getLocation?.() && player.getLocation?.()) {
          closeIn(controller, player, state, rushing.target, nowMs);
          return;
        }
        const plan = planOf(state);
        const spacing = Math.max(habits.space, Number(plan?.spacing ?? 0));
        const target = spacing > 0 || plan ? controller.resolveTargetPlayer?.(state) : null;
        if (!target || !target.getLocation?.() || !player.getLocation?.()) return;
        if (plan && tiles(player.getLocation(), target.getLocation()) <= plan.poisonApproachTiles &&
          !frozen(player) && !player.isSpecialActivated?.() && poisonOpening({ player, state, target }, false)) {
          closeIn(controller, player, state, target, nowMs);
          return;
        }
        space(controller, player, state, target, { space: spacing }, nowMs);
      },
    });
    const probe = (() => {
      try {
        return new HitQueue({});
      } catch {
        return null;
      }
    })();
    const specsOk = ["isSpecFinisher", "canSpecTarget", "resolveInventorySpecWeapon"].every((name) => typeof SA[name] === "function") &&
      typeof cache.getWeaponId === "function" && SPEC_IDS.size > 0 && typeof CombatSpecial?.getForWeaponId === "function" &&
      typeof DamageFormulas?.calculateMaxMeleeHit === "function";
    const on = { xpDrops: false, ko: false, saving: false, pressure: false, space: false, wary: false, potions: false, eating: !data.eating };
    registry.followUp = finishFollowUp;
    registry.meleePrayers = meleePrayers;
    if (specsOk) listen(api, registry, "combat:attack-finished", "followUp");
    if (PrayerData) listen(api, registry, "combat:attack-started", "meleePrayers");
    // tsps's spec and pressure policies, through its combat node's events.
    if (specsOk && listen(api, registry, "player-bots:pvp-special-attack", "special") &&
        listen(api, registry, "player-bots:pvp-pressure", "pressure")) {
      on.xpDrops = Array.isArray(probe?.pendingHits) && Array.isArray(probe?.pendingDamage);
      on.ko = typeof CombatSpecial.activate === "function" && typeof EquipPacketListener?.equip === "function";
      on.saving = true;
      on.pressure = true;
    }
    // A PvP turn: the brain's stride and rapid before it, spacing or a rusher's run in after it.
    registry.turn = (turn) => {
      try {
        registry.brain(turn.controller, turn.context);
      } catch {
        // its brain's stride stays as last seen
      }
    };
    registry.turnDone = (done) => {
      try {
        registry.space(done.controller, done.context);
      } catch (error) {
        registry.spaceErrors = (registry.spaceErrors ?? 0) + 1;
        if (registry.spaceErrors === 1) console.warn(`[tsps-population] PK spacing failed: ${error?.stack ?? error}`);
      }
    };
    // A rusher pressing in (rush) keeps its ground: no step of tsps's own between hits (a ranged bot kites
    // away from a melee opponent).
    registry.step = (step) => {
      const rushing = step.state?.pvp?.tacticsRush;
      if (rushing && Date.now() < rushing.until && rushing.target === step.target) step.allow = false;
    };
    if (specsOk && typeof World?.getProcessCycle === "function" && listen(api, registry, "player-bots:pvp-tick", "turn") &&
        listen(api, registry, "player-bots:pvp-ticked", "turnDone")) {
      on.space = true;
      on.rush = listen(api, registry, "player-bots:pvp-step-between-hits", "step");
    }
    // Check for a deliberate counter before food. Critical HP still goes through the normal emergency rules.
    registry.eatTurn = (turn) => {
      const { player, state } = eaterOf(turn);
      if (!state) return;
      const skill = state.mode === "pvp" && state.pvp ? skillOf(state) : null;
      if (skill != null && riskAttack(player, state, skill, Number(turn.context?.nowMs ?? Date.now()))) {
        return decide(turn, "failure");
      }
      if (registry.react?.(player, state) || registry.panic?.(player, state)) {
        registry.ate?.(player, state);
        return decide(turn, "success");
      }
      if (registry.finish?.(player, state) || registry.eatHold?.(player, state)) decide(turn, "failure");
    };
    // After tsps's own: where the next bite goes, the combo, a sip with the bite or instead of one, and an
    // F2P bite.
    registry.eatTurnDone = (done) => {
      const { player, state } = eaterOf(done);
      if (!state || done.handled) return;
      const ate = done.result !== "failure";
      if (ate) {
        registry.ate?.(player, state);
        registry.combo?.(player, state);
      }
      const sipped = registry.potions?.(player, state, ate) === true;
      if (!ate && (sipped || registry.f2pEat?.(player, state))) done.result = "success";
    };
    // The HP a bot eats at (wary, eating) and the tick-eat chance its tier's profile gives it.
    registry.eatAt = (eatAt) => {
      if (eatAt.state?.mode === "pvp") eatAt.ratio = registry.eatRatio(eatAt.ratio, eatAt.player, eatAt.state);
      if (data.eating && eatAt.profile) eatAt.profile = registry.eatProfile?.(eatAt.profile, eatAt.state) ?? eatAt.profile;
    };
    if (specsOk && listen(api, registry, "player-bots:eat-tick", "eatTurn") &&
        listen(api, registry, "player-bots:eat-ticked", "eatTurnDone") && listen(api, registry, "player-bots:eat-at", "eatAt")) {
      on.wary = true;
      on.potions = typeof ItemActionPacketListener?.handleAction === "function";
      on.eating = true;
    }
    // Once per install: a registry entry stands in for the listener on a reload. Running for it first, then
    // brewing down once the food is gone.
    on.run = typeof api?.onCustomEvent === "function" && typeof isFood === "function" && typeof Wilderness?.isIn === "function";
    if (on.run && !registry.keepFightingOn) {
      registry.keepFightingOn = true;
      api.onCustomEvent("player-bots:pvp-defensive-action", (request) => globalThis[REGISTRY].keepFighting?.(request));
    }
    const potionsOn = on.potions;
    registry.keepFighting = (request) => {
      runForIt(request);
      if (potionsOn) keepFighting(request);
    };
    // What PKers see of the swings at them (react); the registry's entries stand in on a reload.
    on.react = on.wary && Boolean(data.react) && !data.react.off && typeof api?.onCustomEvent === "function";
    if ((on.react || plans.size > 0) && typeof api?.onCustomEvent === "function" && !registry.sightOn) {
      registry.sightOn = true;
      const look = (see) => (event) => {
        try {
          see(event);
        } catch {
          // a swing unseen
        }
      };
      api.onCustomEvent("combat:attack-started", look((event) => globalThis[REGISTRY].sawSwing?.(event?.attacker, event?.target, event?.method)));
      api.onCustomEvent("combat:damage-apply", look((event) => globalThis[REGISTRY].sawSplat?.(event?.target, event?.hit)));
    }
    seeing = on.react;
    // Who ate when (a gamble on a target sitting low).
    if (typeof api?.onCustomEvent === "function" && !registry.eatsOn) {
      registry.eatsOn = true;
      api.onCustomEvent("food:eaten", (event) => {
        try {
          globalThis[REGISTRY].sawEat?.(event?.player);
        } catch {
          // a bite unseen
        }
      });
    }
    registry.sawEat = (player) => {
      if (player) eatsSeen.set(player, World.getProcessCycle());
    };
    watchingEats = typeof api?.onCustomEvent === "function";
    return on;
  }

  /** What a PKer's fight still holds, for its choice to fight on or run for it (runForIt): its opponent, whether its
   *  next attack could KO them (koInReach), and whether it has a special it could use on them at all (the energy
   *  for it, and not into their protection prayer). Null without an opponent. */
  function outlook(player, state, nowMs) {
    const target = state?.pvp ? opponentOf(player, state) : null;
    if (!target) return null;
    return { target, ko: koInReach(player, state, nowMs), spec: usable(player, target, nowMs, Number(state.pvp.generatedSpecAmmoId ?? -1)).length > 0 };
  }

  return { install, habitsOf, threatOf, defendHybrid };
}

module.exports = { createTactics };
