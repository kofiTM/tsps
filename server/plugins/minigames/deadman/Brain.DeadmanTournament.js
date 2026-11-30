/**
 * Deadman Tournament: Luka's PvP brain for the tournament bots (kofi, 2026-11-25). The fighting is Luka's PKers'
 * (plugins/0-tsps-pk, lent through globalThis[Symbol.for("tsps-population.pvp")]), and the habits around the
 * fights are his Last Man Standing bots' (tsps-bot-framework population/lms.js), fitted to this tournament:
 * - each bot has a personality and a skill for the whole tournament (persona.js, seeded by its name), which
 *   picks its PvP tier (novice..elite) and how well it plays;
 * - in a fight with a player it fights with Naton1's trained NH model (`luka.fighter` "naton": switches,
 *   prayers, food, karambwans, brews and restores, specials, freezes, stepping under) or with Luka's tactics
 *   on the PvP brain ("tactics": XP drops, KO planning, saving the special, eating as players eat, brewing
 *   down, restores after brews). Bosses, loot, chests, clans and the fog stay this tournament's own (Bots);
 * - between fights (the LMS habits): it eats back up to `luka.topUp` of its hitpoints, keeps a margin inside
 *   the fog's edge (more the better it is), picks fights as players do - not one another bot is already
 *   going for, a hurt one worth a few tiles more, nobody in the fog, a weak bot misjudging - and thinks
 *   sooner the better it is.
 * Without the lent brain (plugin off, or this server's bot code changed) everything here answers "not mine"
 * and the tournament runs on its own brain as before.
 * Settings: data/deadman-tournament.json "luka".
 */
const Common = require("./Common.DeadmanTournament");
const State = require("./State.DeadmanTournament");

const { state } = State;
const LENT = Symbol.for("tsps-population.pvp");
const NO_RETREAT = "player-bots:no-retreat";

const SYNC_TICKS = 50;
const minds = new Map(); // bot -> { persona, skill, tier, fighter, margin, reach, opponent }
const claims = new Map(); // target -> the bot going for them
let fightAreaAdded = false;
let driving = 0; // bots on Naton's model now (kept as they go on and off: counting them each tick was O(n²))
let brainMs = 0; // time spent here since the last summary
let isFood = () => false;

const lent = () => {
  const brain = globalThis[LENT];
  return brain && typeof brain.persona === "function" ? brain : null;
};
const settings = () => Common.data.luka ?? {};
// Which phases the bots use it in (kofi, 2026-11-25: the 1v1 bracket only; the battle with hundreds of bots fighting
// at once lagged the server on it). Outside them every function here answers "not mine": the old brain as it was.
const phases = () => (Array.isArray(settings().phases) ? settings().phases : ["bracket"]);
const enabled = () => settings().enabled !== false && lent() != null && phases().includes(state.phase);
const clamp01 = (value) => Math.max(0, Math.min(1, value));
const between = ([low, high], share) => low + (high - low) * clamp01(share);
const alive = (mobile) => Common.alive(mobile);

function stateOf(bot) {
  return require("./Bots.DeadmanTournament").stateOf(bot);
}

/** A seeded random (the same name rolls the same personality). */
function seeded(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

function hpShare(player) {
  return Number(player.getHitpoints?.() ?? 0) / Math.max(1, Number(player.getSkillManager?.()?.getMaxLevel?.(Common.core.Skill.HITPOINTS) ?? 99));
}

/**
 * The bot's mind: rolled once (its personality and skill), and its PvP state given Luka's fighting each time
 * it's asked for (the runtime can rebuild a bot's PvP state). Null when Luka's brain isn't here.
 */
function mindOf(bot) {
  if (!enabled() || !State.isBot(bot)) return null;
  const brain = lent();
  let mind = minds.get(bot);
  if (!mind) {
    const set = settings();
    const combat = Number(bot.getSkillManager?.()?.getCombatLevel?.() ?? 126);
    const persona = brain.persona(set.buildClass ?? "hybrid", combat, seeded(`dmt:${bot.getUsername()}`));
    if (persona && Number.isFinite(set.skillShift)) persona.skill = Math.max(1, Math.min(99, persona.skill + set.skillShift));
    const skill = persona ? Number(brain.skillOf(persona) ?? 50) : 50;
    const traits = persona ? brain.traitsOf(persona) ?? {} : {};
    const wanted = set.fighter ?? "naton";
    const fighter = wanted === "naton" && brain.naton() ? "naton" : brain.tactics() ? "tactics" : "tsps";
    mind = {
      persona, skill, traits, fighter,
      tier: persona ? brain.tierFor(persona) : null,
      margin: Math.round(between(set.fogMargin ?? [0, 8], skill / 100)),
      reach: Math.round(between(set.reach ?? [16, 32], Number(traits.aggro ?? 0.3) / 0.65)),
      opponent: null,
      state: null,
    };
    minds.set(bot, mind);
    bot.setAttribute?.(NO_RETREAT, true);
    Common.log(`brain: ${bot.getUsername()} ${persona?.type ?? "?"} skill ${Math.round(skill)} (${mind.tier ?? "?"}), fights with ${fighter}`);
  }
  const botState = stateOf(bot);
  if (botState?.pvp && mind.state !== botState) {
    mind.state = botState;
    // The tactics at its skill whenever Naton's model isn't driving it (only the personality while it is).
    brain.fightWith(botState, mind.enrolled ? null : mind.skill, mind.persona);
  }
  if (botState?.pvp && mind.tier) botState.pvp.profileId = mind.tier;
  // The main weapon at most every SYNC_TICKS per bot (it looks through all its gear).
  if (!mind.enrolled && (mind.syncedAt == null || state.clock - mind.syncedAt >= SYNC_TICKS || mind.syncedState !== botState)) {
    mind.syncedAt = state.clock;
    mind.syncedState = botState;
    try {
      syncMainWeapon(bot, botState);
    } catch (error) {
      Common.log(`brain: ${bot.getUsername()} main weapon not set: ${error?.message ?? error}`);
    }
  }
  return mind;
}

/**
 * The bot's main weapon for the PvP brain (state.pvp.generatedPrimaryWeaponId): Luka's code keeps it from fight
 * to fight, switches back to it after a special or a KO weapon, and plans KOs around it. A tournament bot's kit is
 * the tournament's (not the PvP brain's own) and grows with what it loots, so it's the best weapon it has of its
 * kit's style (worn or carried, never a special-attack weapon), set again whenever it's pointed at a fight.
 */
function syncMainWeapon(bot, botState) {
  const pvp = botState?.pvp;
  if (!pvp) return;
  const Gear = require("./Gear.DeadmanTournament");
  const { Equipment } = Common.core;
  let cache = null;
  try {
    cache = require("../../bots/behaviours/policies/PvpCombatRuntimeCache.PlayerBots");
  } catch (_error) {
    return;
  }
  const style = Gear.styleOf(bot);
  let best = -1;
  let bestScore = -Infinity;
  const items = [...bot.getEquipment().getItems(), ...bot.getInventory().getItems()];
  for (const item of items) {
    const id = item?.getId?.() ?? -1;
    if (id <= 0) continue;
    if (Common.core.ItemDefinition.forId(id)?.getEquipmentType?.()?.getSlot?.() !== Equipment.WEAPON_SLOT) continue;
    if (Gear.weaponStyle(id) !== style || cache.resolveConfiguredSpecWeaponId?.(id) > 0) continue;
    const value = Gear.score(id, style);
    if (value > bestScore) {
      best = id;
      bestScore = value;
    }
  }
  if (best > 0 && pvp.generatedPrimaryWeaponId !== best) {
    pvp.generatedPrimaryWeaponId = best;
    const ammo = bot.getEquipment().getItems()[Equipment.AMMUNITION_SLOT]?.getId?.() ?? -1;
    pvp.generatedPrimaryAmmoId = style === "ranged" && ammo > 0 ? ammo : null;
    cache.invalidatePvpCombatSnapshot?.(botState);
  }
}

/** The tier name for the tournament's own skill attribute (prayer reaction, the log), or null. */
function tierOf(bot) {
  return mindOf(bot)?.tier ?? null;
}

/** Whether Naton's model has this bot now (its prayers, switches and steps are the model's). */
function driven(bot) {
  const mind = minds.get(bot);
  return Boolean(mind && mind.enrolled);
}

/** How many bots Naton's model drives now. */
function drivingCount() {
  return driving;
}

/** Whether this bot fights with Luka's brain (Naton or the tactics) at all. */
function lukas(bot) {
  const mind = minds.get(bot);
  return Boolean(mind && mind.fighter !== "tsps");
}

/** The player it's fighting now (target or attacker, alive, in the tournament), or null. */
function playerOpponent(bot) {
  const duel = state.duelOf?.(bot);
  if (duel) {
    const foe = duel.a === bot ? duel.b : duel.a;
    if (alive(foe)) return foe;
  }
  const combat = bot.getCombat?.();
  for (const mobile of [combat?.getAttacker?.(), combat?.getTarget?.()]) {
    if (mobile && mobile !== bot && mobile.isPlayer?.() && alive(mobile) && state.alive.has(mobile)) return mobile;
  }
  return null;
}

/**
 * Naton's model on the bot while it fights a player (and the bot isn't busy with a boss or off grabbing an
 * upgrade), off otherwise: its steps would take it off a boss, a chest or out of the fog's way.
 */
function natonTurn(bot, options = {}) {
  const started = performance.now();
  try {
    natonTurnInner(bot, options);
  } finally {
    brainMs += performance.now() - started;
  }
}

function natonTurnInner(bot, { busy = false } = {}) {
  const mind = minds.get(bot) ?? mindOf(bot);
  if (!mind || mind.fighter !== "naton") return;
  const opponent = busy || !alive(bot) ? null : playerOpponent(bot);
  // The model costs a few ms a tick a bot (kofi, 2026-11-25): every bot gets it once the top `luka.natonFrom`
  // (0: off) are left; before that at most `luka.natonMax` at once, and a fight with a real player always. The rest
  // fight with the tactics, which brew, restore and plan KOs too.
  const topN = state.alive.size <= Number(settings().natonFrom ?? 0);
  const cap = Number(settings().natonMax ?? 40);
  const room = !opponent ? false : mind.enrolled || topN || !State.isBot(opponent) || drivingCount() < cap;
  const brain = lent();
  if (opponent && room) {
    if (mind.opponent !== opponent || !mind.enrolled) {
      const attention = brain.attention ?? { from: 0.6, to: 1 };
      const share = between([attention.from ?? 0.6, attention.to ?? 1], mind.skill / 100);
      if (!mind.enrolled && mind.state) brain.fightWith(mind.state, null, mind.persona); // the tactics stand aside
      brain.enroll(bot, { target: opponent, state: mind.state ?? stateOf(bot), attention: share });
      if (!mind.enrolled) driving++;
      mind.enrolled = true;
    }
  } else if (mind.enrolled) {
    brain.forget(bot, null);
    mind.enrolled = false;
    driving = Math.max(0, driving - 1);
    if (mind.state) brain.fightWith(mind.state, mind.skill, mind.persona); // back to the tactics
  } else if (opponent && !mind.capped) {
    mind.capped = true;
    require("./Bots.DeadmanTournament").count("fights on the tactics (Naton's model full)");
  }
  if (!opponent) mind.capped = false;
  mind.opponent = opponent;
}

/** Out of a fight and hurt: one bite a turn up to `luka.topUp` of its hitpoints, as players eat once it's over. */
function topUp(bot) {
  const mind = minds.get(bot);
  if (!mind || hpShare(bot) >= Number(settings().topUp ?? 0.8)) return false;
  if (bot.getTimers?.()?.has?.(Common.core.TimerKey.FOOD)) return false;
  const items = bot.getInventory().getItems();
  const slot = items.findIndex((item) => item && item.getId() > 0 && isFood(item.getId()));
  if (slot < 0) return false;
  try {
    // As the PvP brain's own bite (EatFoodActionNode): the item's first option, as a player's click.
    const { ItemActionPacketListener, Inventory } = Common.core;
    ItemActionPacketListener.handleAction(bot, Inventory.INTERFACE_ID, items[slot].getId(), slot, 1);
    require("./Bots.DeadmanTournament").count("top-up bites");
    return true;
  } catch (_error) {
    return false;
  }
}

/** Outside its margin inside the fog's edge: the point to walk to (a little further in), else null. */
function fogStep(bot) {
  const mind = minds.get(bot);
  if (!mind || !state.fog || state.phase !== "battle") return null;
  const here = bot.getLocation();
  const away = Math.max(Math.abs(here.getX() - state.fog.cx), Math.abs(here.getY() - state.fog.cy));
  const limit = Math.max(1, Math.round(state.fog.radius) - mind.margin);
  if (away <= limit) return null;
  const keep = Math.max(1, limit - Number(settings().edgeTiles ?? 4));
  const share = keep / Math.max(1, away);
  return {
    x: Math.round(state.fog.cx + (here.getX() - state.fog.cx) * share),
    y: Math.round(state.fog.cy + (here.getY() - state.fog.cy) * share),
  };
}

/**
 * The player this bot would fight (LMS's choice): the nearest it may attack within its reach, a claimed one
 * (another bot going for them, near them) worth `claimedTiles` less, one in the fog `fogTiles` less, a hurt
 * one up to `hurtTiles` more, and a weak bot misjudging by a few tiles. `allowed(other)` says who's fair game.
 */
function quarryOf(bot, allowed) {
  const mind = minds.get(bot);
  if (!mind) return undefined;
  const fights = settings().fights ?? {};
  const Fog = require("./Fog.DeadmanTournament");
  const here = bot.getLocation();
  let best = null;
  let bestScore = Infinity;
  for (const other of state.alive) {
    if (other === bot || !alive(other) || !allowed(other)) continue;
    if (other.getLocation().getZ() !== here.getZ()) continue;
    const distance = Common.distance(here, other.getLocation());
    if (distance > mind.reach) continue;
    let score = distance;
    const claimer = claims.get(other);
    if (claimer && claimer !== bot && alive(claimer) && state.alive.has(claimer) && minds.get(claimer)?.quarry === other) score += Number(fights.claimedTiles ?? 14);
    if (state.fog && Fog.depthOf(other) > 0) score += Number(fights.fogTiles ?? 8);
    score -= (1 - hpShare(other)) * Number(fights.hurtTiles ?? 6);
    score += (Math.random() - 0.5) * 6 * (1 - mind.skill / 100);
    if (score < bestScore) {
      best = other;
      bestScore = score;
    }
  }
  return best;
}

/** The bot's going for `quarry` (a claim, so others weigh it). */
function claim(bot, quarry) {
  const mind = minds.get(bot);
  if (!mind) return;
  mind.quarry = quarry;
  if (quarry) claims.set(quarry, bot);
}

/** How many ticks between a bot's decisions: sooner the better it is (LMS decideMs 2400 -> 900 ms). */
function decideTicks(bot, fallback) {
  const mind = minds.get(bot);
  if (!mind) return fallback;
  return Math.max(fallback, Math.round(between(settings().decideTicks ?? [4, 3], mind.skill / 100)));
}

/** Out of the tournament: back to the PvP brain's own fighting, claims let go. */
function forget(bot) {
  const mind = minds.get(bot);
  if (!mind) return;
  minds.delete(bot);
  if (mind.enrolled) driving = Math.max(0, driving - 1);
  for (const [target, claimer] of claims) if (claimer === bot || target === bot) claims.delete(target);
  bot.setAttribute?.(NO_RETREAT, null);
  try {
    lent()?.forget?.(bot, mind.state);
  } catch (_error) {
    // gone with the bot
  }
}

function forgetAll() {
  for (const bot of [...minds.keys()]) forget(bot);
  claims.clear();
  driving = 0;
}

/** A summary for the log once a minute. */
function summary() {
  const counts = {};
  for (const mind of minds.values()) {
    const key = `${mind.fighter}/${mind.tier ?? "?"}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  const ms = Math.round(brainMs);
  brainMs = 0;
  return `${Object.entries(counts).map(([key, n]) => `${n} ${key}`).join(", ") || "none"}; ${driving} on Naton's model now; brain turns ${ms}ms this minute`;
}

function attachBrain(api) {
  try {
    ({ isFoodItem: isFood } = require("../../items/Food.plugin"));
  } catch (_error) {
    isFood = () => false;
  }
  // Naton's model fights in the Wilderness by default; the bracket's arena copies too.
  const brain = lent();
  if (brain && !fightAreaAdded) {
    brain.fightArea(() => state.phase === "bracket" || state.phase === "battle");
    fightAreaAdded = true;
  }
  Common.log(brain ? `Luka's brain: tactics ${brain.tactics() ? "on" : "off"}, Naton's model ${brain.naton() ? "on" : "off"}${settings().enabled === false ? " (luka.enabled false: not used)" : ""}`
    : "Luka's brain not loaded (plugins/0-tsps-pk): bots fight with the PvP brain alone");
  // The bots in a fight are thought for every tick, as if a real player stood by (the runtime thinks for a bot
  // far from players every few ticks, so it ate late); out of a fight they keep the runtime's own pace.
  api.onCustomEvent("player-bots:full-attention", (request) => {
    if (!settings().fullAttention) return; // off by default: every-tick thinking for hundreds of fighters lagged the server
    const player = request.entry?.player;
    if (!player || !State.isBot(player) || !state.alive.has(player)) return;
    const full = settings().fullAttention ?? false;
    if (full === "always" || (full === true && playerOpponent(player))) request.full = true;
  });
  State.onEliminated((victim) => forget(victim));
  State.onEnd?.(() => forgetAll());
}

module.exports = {
  attachBrain, mindOf, tierOf, driven, lukas, natonTurn, topUp, fogStep, quarryOf, claim, decideTicks, forget, forgetAll, summary, enabled,
};
