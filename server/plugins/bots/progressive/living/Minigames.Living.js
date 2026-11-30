"use strict";

/**
 * Living World minigames (server custom, kofi, 2026-11-26, Fable watchdog). Kofi: "implement minigames for the bots in the
 * living world, so they can earn void and eventually elite void when they get the diary done from pest control ... barb
 * assault to get fighters torso ... let ironman groups decide to do this as a team, especially barbarian assault. add
 * wintertodt, tempoross and zalcano too with all of their rewards claimed after a session ... if a bot gets a pet, then it
 * will bring it with them to the live world whenever they join, and if they have multiple then just choose one at random".
 *
 * Background only, like Bossing.Living.js: World.Living.js asks pick() for a job (kind "minigame"), plays it with work()
 * and closes it with finish(), where the session's rewards are claimed (points spent, crates and permits opened).
 * What a bot has earned is kept on its roster profile (profile.mg, profile.pets, profile.rares): profile.lw is rebuilt at
 * every logout, so nothing here lives in it. Data: plugins/bots/data/living/minigames.json.
 *
 * Diaries: blockersMet() answers whether the minigame, activity or boss a diary tier waits for (the "blockers" in
 * diary-requirements.json) is done, so those tiers open once the bot has really done it in the background.
 */
const fs = require("fs");
const path = require("path");

const DATA_PATH = path.join(__dirname, "..", "..", "data", "living", "minigames.json");
const MINUTE_MS = 60000;
const BROADCASTS_PER_MINUTE = 4;
const XP_99 = 13034431;
const RARE_FROM = 200;
// Mahogany Homes never takes a bot's last coins: this much is left alone, and one session spends half the rest at most.
const COIN_RESERVE = 250000;
let DropNews = null;
try {
  DropNews = require("../../../npcs/DropNews.NpcDrops");
} catch {
  DropNews = null;
}
let EarnedGear = null;
try {
  EarnedGear = require("../../lib/EarnedGear.PlayerBots");
} catch {
  EarnedGear = null;
}
const rand = (low, high) => low + Math.random() * (high - low);
const randInt = (low, high) => Math.floor(rand(low, high + 1));
const squash = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const roll = (count) => Math.floor(count) + (Math.random() < count - Math.floor(count) ? 1 : 0);
const num = (value) => Math.floor(value).toLocaleString("en-GB");
const MAIN = ["pest_control", "barbarian_assault", "wintertodt", "tempoross", "zalcano", "mahogany_homes"];
const TEAM_GAMES = new Set(["pest_control", "barbarian_assault", "wintertodt", "tempoross", "zalcano"]);

function createMinigames(options) {
  const { core, hub, api, log, allProfiles, levelOf, combatOf, addXp, addItem, isGim, isIron, inBackground, nameOf, push, builds,
    membersTotal, questKnown, questTotal, priceOf } = options;
  const emit = (name, request) => {
    try { api?.emitCustomEvent?.(name, request); } catch { /* a listener failed */ }
    return request;
  };
  let data = {};
  try {
    data = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
  } catch (error) {
    log("living_minigames_load_failed", { error: String(error?.message ?? error) });
  }
  const activities = data.activities ?? {};
  // Skilling minigames a bot keeps coming back to (Guardians of the Rift, Giants' Foundry, Tithe Farm ...): see `grinds`.
  const grinds = data.grinds ?? {};
  const COINS = core.ItemIdentifiers?.COINS ?? 995;

  // --- item names to ids (ItemIdentifiers first, else the cache once), as Bossing.Living.js does ---
  let nameIndex = null;
  const unknownNames = new Set();
  const idCache = new Map();
  function itemIdOf(name) {
    if (!name) return null;
    if (idCache.has(name)) return idCache.get(name);
    let found = null;
    const guess = String(name).toUpperCase().replace(/'/g, "").replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
    for (const key of [guess, `${guess}_`]) {
      const id = core.ItemIdentifiers?.[key];
      if (Number.isInteger(id)) { found = id; break; }
    }
    if (found === null) {
      if (!nameIndex) {
        nameIndex = new Map();
        try {
          const count = Number(core.CacheDefinitions?.getCounts?.()?.items ?? 0);
          for (let id = 0; id < count; id++) {
            const item = core.CacheDefinitions.getItem(id);
            const key = String(item?.name ?? "").toLowerCase();
            if (!key || key === "null" || nameIndex.has(key)) continue;
            if (Number(item?.notedTemplate ?? item?.noteTemplate ?? -1) >= 0) continue;
            nameIndex.set(key, id);
          }
        } catch (error) {
          log("living_minigames_items_failed", { error: String(error?.message ?? error) });
        }
      }
      const id = nameIndex.get(String(name).toLowerCase());
      if (Number.isInteger(id)) found = id;
    }
    if (found === null && !unknownNames.has(name)) {
      unknownNames.add(name);
      log("living_minigames_unknown_item", { name });
    }
    idCache.set(name, found);
    return found;
  }

  const lv = (profile, skill) => Number(levelOf(profile, skill)) || 1;
  const combat = (profile) => Number(combatOf(profile)) || 3;
  /** What it has earned in minigames: kept on the roster profile (profile.lw is rebuilt at every logout). */
  function state(profile) {
    const mg = (profile.mg ??= {});
    mg.pc ??= { points: 0, games: {}, got: [] };
    mg.pc.games ??= {};
    mg.pc.got ??= [];
    mg.ba ??= { pts: {}, lvl: {}, queen: 0, torso: false };
    mg.ba.pts ??= {};
    mg.ba.lvl ??= {};
    mg.kc ??= {};
    mg.act ??= {};
    mg.got ??= [];
    mg.grind ??= {};
    return mg;
  }
  const doneQuest = (profile, name) => {
    if (questKnown && !questKnown(name)) return true; // a quest this server doesn't have locks nothing
    const quests = profile.lw?.quests;
    if (!Array.isArray(quests)) return false;
    const want = squash(name);
    return quests.some((done) => squash(done) === want || squash(done).startsWith(want) || (want.startsWith(squash(done)) && squash(done).length > 8));
  };
  const peaceful = (profile) => builds?.peaceful?.(profile) === true;
  function meets(profile, def) {
    if (!def) return false;
    if ((Number(profile.total) || 0) < membersTotal()) return false;
    if (def.combat && (peaceful(profile) || combat(profile) < def.combat)) return false;
    for (const [skill, need] of Object.entries(def.levels ?? {})) {
      if (lv(profile, skill) < need) return false;
      if (builds?.capOf && builds.capOf(profile, skill) < need) return false;
    }
    for (const name of def.quests ?? []) if (!doneQuest(profile, name)) return false;
    if (def.qp && (Number(profile.lw?.qp) || 0) < def.qp) return false;
    if (def.sum && def.sum.skills.reduce((total, skill) => total + lv(profile, skill), 0) < def.sum.min) return false;
    if (def.after && (Number(state(profile).act[def.after.act]) || 0) < (def.after.min ?? 1)) return false;
    if (def.notIron && isIron(profile)) return false;
    if (def.capital && (Number(profile.lw?.items?.[COINS]) || 0) < def.capital) return false;
    if (def.coinsPerHour && !isIron(profile) && (Number(profile.lw?.items?.[COINS]) || 0) < COIN_RESERVE + def.coinsPerHour) return false;
    for (const [skill, cap] of Object.entries(def.maxLevel ?? {})) if (lv(profile, skill) >= cap) return false;
    return true;
  }

  // --- news ---
  const broadcasts = [];
  const recent = []; // [at, bot, item, source] for the ::wd summary
  function rare(profile, source, name, amount = 1, pet = false) {
    profile.rares = (Number(profile.rares) || 0) + 1;
    const now = Date.now();
    recent.push([now, nameOf(profile), name, source]);
    if (recent.length > 40) recent.splice(0, recent.length - 40);
    hub.addLog?.(profile, `${pet ? "Pet" : "Rare drop"}: ${amount > 1 ? `${amount} x ` : ""}${name} from ${source} (Living World)`);
    while (broadcasts.length && now - broadcasts[0] > MINUTE_MS) broadcasts.shift();
    if (broadcasts.length >= BROADCASTS_PER_MINUTE) return;
    broadcasts.push(now);
    try {
      DropNews?.announce?.(core, { name: nameOf(profile), item: name, amount, source });
    } catch (error) {
      log("living_minigames_news_failed", { error: String(error?.message ?? error) });
    }
  }
  function givePet(profile, source, name) {
    const id = itemIdOf(name);
    if (id === null) return false;
    profile.pets = [...new Set([...(profile.pets ?? []), id])];
    rare(profile, source, name, 1, true);
    log("living_minigames_pet", { bot: profile.name, pet: name, source });
    return true;
  }

  // --- what a bot would do ---
  function voidOwned(profile) {
    const got = state(profile).pc.got;
    const has = (name) => got.includes(name);
    const cfg = data.pest_control ?? {};
    return has("Void knight gloves") && (has("Void knight top") || has("Elite void top")) && (has("Void knight robe") || has("Elite void robe"))
      && Object.values(cfg.helms ?? {}).some(has);
  }
  /** A skill its next quest or diary tier still needs (World.Living.js sets lw.questGoal / lw.diaryGoal): trained sooner. */
  const goalNeeds = (profile, skill) => {
    const level = lv(profile, skill);
    return (Number(profile.lw?.questGoal?.[skill]) || 0) > level || (Number(profile.lw?.diaryGoal?.[skill]) || 0) > level;
  };
  const tierDone = (profile, pair) => Array.isArray(pair) && (profile.lw?.diaries?.[pair[0]] ?? []).includes(pair[1]);
  function weightOf(profile, key) {
    const mg = state(profile);
    if (key === "pest_control") {
      const cfg = data.pest_control;
      if (!cfg || !meets(profile, { combat: cfg.combat })) return 0;
      if (!voidOwned(profile)) return 5;
      const elite = mg.pc.got.includes("Elite void top") && mg.pc.got.includes("Elite void robe");
      return !elite && tierDone(profile, cfg.eliteDiary) ? 5 : 0.4;
    }
    if (key === "barbarian_assault") {
      const cfg = data.barbarian_assault;
      if (!cfg || !meets(profile, { combat: cfg.combat })) return 0;
      return (mg.ba.torso ? 0.3 : 5) * (isGim(profile) ? 1.5 : 1);
    }
    if (key === "wintertodt" || key === "tempoross" || key === "zalcano") {
      const cfg = data[key];
      if (!cfg || !meets(profile, cfg)) return 0;
      const skill = Object.keys(cfg.levels ?? {})[0];
      return skill && lv(profile, skill) >= 99 ? 0.5 : 1.2;
    }
    if (key === "mahogany_homes") {
      const cfg = data.mahogany_homes;
      if (!cfg || (Number(profile.total) || 0) < membersTotal()) return 0;
      if (lv(profile, "construction") >= (cfg.target ?? 78)) return 0;
      if (builds?.capOf && builds.capOf(profile, "construction") <= lv(profile, "construction")) return 0;
      if (!isIron(profile) && (Number(profile.lw?.items?.[COINS]) || 0) < COIN_RESERVE + 50000) return 0;
      // To 99 (Kofi, 2026-11-26 03:16): eagerly while it is low or a quest or diary needs it, steadily after.
      return (lv(profile, "construction") < 50 ? 2 : 1) * (goalNeeds(profile, "construction") ? 3 : 1);
    }
    const grind = grinds[key];
    if (grind) {
      if (!meets(profile, grind)) return 0;
      if (grind.sailing && !sailReady(profile, grind)) return 0;
      if (grind.chins) return chinFor(profile) ? (lv(profile, "ranged") < 99 ? 2 : 0.3) : 0;
      // The Nightmare Zone: sooner while it owns something to imbue (a black mask, a Slayer helmet, a ring).
      if (grind.imbue) return imbuable(profile, grind).length ? 3 : 0.8;
      if (grind.spell) return spellFor(profile, grind) ? (lv(profile, "magic") < 99 ? 1 : 0.2) : 0;
      // Less often once its reward shop is bought out.
      const got = mg.grind[key]?.got ?? [];
      const wanted = Object.keys(grind.xpPerHour ?? {}).some((skill) => goalNeeds(profile, skill));
      // A Sailing activity it can do weighs SAILING_WEIGHT flat (09:50: at 0.3 x 4 a bot on a raft still sailed once in
      // 46 minutes across all 428 bots who could).
      if (key.startsWith("sailing_")) return lv(profile, "sailing") < 99 ? SAILING_WEIGHT : 1;
      return ((grind.shop ?? []).some(([name]) => !got.includes(name)) ? 0.7 : 0.3) * (wanted ? 3 : 1);
    }
    const def = activities[key];
    if (!def || !meets(profile, def)) return 0;
    // Kofi (2026-11-26): defenders are a priority. A bot goes as soon as it qualifies and until it has the dragon
    // defender; not while its Defence is too low for the next one.
    if (def.chain) {
      const have = Number(mg.act[key]) || 0;
      if (have >= def.need) return 0;
      return lv(profile, "defence") >= (def.chainLevels?.[have] ?? 1) ? 5 : 0;
    }
    return (Number(mg.act[key]) || 0) >= def.need ? 0 : 0.6;
  }

  const teammates = (profile) => allProfiles().filter((mate) => mate !== profile && isGim(mate) && mate.team === profile.team);

  // --- Sailing: the boat, its upgrades, facilities and crew (data `sailing`) ---
  // Kofi, 2026-11-26 03:18: "the bots need to be fully doing sailing ... let the upgrades be used properly ... crews and
  // everything". A bot's boat is kept on its profile (profile.mg.sail): the raft from Pandemonium, the skiff at 15 and the
  // sloop at 50 bought from a shipwright; hull / helm / sail upgrades as its level allows (each sails faster: more XP an
  // hour); the facilities its activities need (a salvaging hook to salvage, a cannon for bounties, a trawling net to
  // trawl); crew hired into the boat's crew slots (each works a facility: more XP). Bought after a sailing session with
  // the coins it can spare, the thing it needs for its next activity first. Ironmen pay the same (shipwrights are shops).
  const sailCfg = data.sailing ?? {};
  const boatRank = (key) => Math.max(0, (sailCfg.boats ?? []).findIndex((boat) => boat.key === key));
  function sailOf(profile) {
    const mg = state(profile);
    mg.sail ??= { boat: "raft", upgrades: 0, facilities: [], crew: 0 };
    mg.sail.facilities ??= [];
    return mg.sail;
  }
  const sailBonus = (profile) => {
    const sail = sailOf(profile);
    const upgrade = (sailCfg.upgrades ?? [])[sail.upgrades - 1];
    return (1 + (upgrade?.bonus ?? 0)) * (1 + (sailCfg.crewBonus ?? 0.06) * (Number(sail.crew) || 0));
  };
  const sailReady = (profile, def) => {
    const sail = sailOf(profile);
    return (!def.boat || boatRank(sail.boat) >= boatRank(def.boat)) && (!def.facility || sail.facilities.includes(def.facility));
  };
  /** Spends what it can spare on the boat: what its sailing activities are waiting for first, then upgrades, then crew. */
  function sailShopping(profile) {
    const sail = sailOf(profile);
    const level = lv(profile, "sailing");
    const lw = profile.lw;
    const bought = [];
    const afford = (cost) => (Number(lw.items?.[COINS]) || 0) - (sailCfg.reserve ?? 150000) >= cost;
    const pay = (cost, text) => {
      addItem(lw, COINS, -cost);
      bought.push(text);
    };
    for (const boat of sailCfg.boats ?? []) {
      if (boatRank(boat.key) !== boatRank(sail.boat) + 1 || level < boat.level || !afford(boat.cost)) continue;
      sail.boat = boat.key;
      pay(boat.cost, `a ${boat.key} (${num(boat.cost)} coins)`);
    }
    for (const facility of sailCfg.facilities ?? []) {
      if (sail.facilities.includes(facility.key) || level < facility.level || !afford(facility.cost)) continue;
      // A raft has one facility hotspot, a skiff four, a sloop eight.
      if (sail.facilities.length >= [1, 4, 8][boatRank(sail.boat)]) break;
      sail.facilities.push(facility.key);
      pay(facility.cost, `a ${facility.key}`);
    }
    const next = (sailCfg.upgrades ?? [])[sail.upgrades];
    if (next && level >= next.level && afford(next.cost)) {
      sail.upgrades++;
      pay(next.cost, `${next.name} (${num(next.cost)} coins)`);
    }
    const slots = (sailCfg.boats ?? [])[boatRank(sail.boat)]?.crew ?? 0;
    if ((Number(sail.crew) || 0) < slots && afford(sailCfg.crewWage ?? 12000)) {
      sail.crew = (Number(sail.crew) || 0) + 1;
      pay(sailCfg.crewWage ?? 12000, "a crewmate");
    }
    if (bought.length) {
      hub.addLog?.(profile, `At the shipwright's: ${bought.join(", ")} (Living World)`);
      log("living_minigames_sailing_bought", { bot: profile.name, boat: sail.boat, upgrades: sail.upgrades, crew: sail.crew, facilities: sail.facilities.length });
    }
    return bought;
  }

  // --- Chinchompas and the monkey tunnels (data `monkeys`) ---
  const monkeyCfg = data.monkeys ?? {};
  const chinTypes = (monkeyCfg.chins ?? []).map((chin) => ({ ...chin, id: (chin.alt && Number.isInteger(core.ItemIdentifiers?.[chin.alt])) ? core.ItemIdentifiers[chin.alt] : itemIdOf(chin.name) }))
    .filter((chin) => chin.id !== null);
  /** The best chinchompa it can throw and has (or, not an ironman and rich enough, can buy): { chin, index, own }. */
  // --- Nightmare Zone imbues (server custom, kofi, 2026-11-26: "introduce the slayer helm and upgrades, and nightmare
  // zone to the bots"). A grind's `imbue` rows are [item key, imbued item key, points]; a key starting with * is every
  // Slayer helmet colour. What the bot owns comes from lw.items (World.Living.js watches these ids).
  const HELM_COLOURS = ["", "BLACK_", "GREEN_", "RED_", "PURPLE_", "TURQUOISE_", "HYDRA_", "TWISTED_", "ARAXYTE_", "TZTOK_", "VAMPYRIC_", "TZKAL_"];
  function imbuable(profile, def) {
    const rows = [];
    const keyId = (key) => {
      const id = core.ItemIdentifiers?.[key];
      return Number.isInteger(id) ? id : null;
    };
    for (const [from, to, cost] of def.imbue ?? []) {
      const pairs = from.startsWith("*") ? HELM_COLOURS.map((colour) => [colour + from.slice(1), colour + to.slice(1)]) : [[from, to]];
      for (const [a, b] of pairs) {
        const fromId = keyId(a);
        const toId = keyId(b);
        if (fromId !== null && toId !== null && (Number(profile.lw?.items?.[fromId]) || 0) > 0) rows.push({ fromId, toId, cost, name: nameOfItem(toId) });
      }
    }
    return rows;
  }
  const nameOfItem = (id) => String(core.ItemDefinition?.forId?.(id)?.getName?.() ?? `item ${id}`);

  /** Buys the plainest ranged armour of its level for the slots it owns no ranged piece for; the names bought. */
  let rangedTiers = null;
  function rangedKit(profile) {
    if (!rangedTiers) {
      try {
        rangedTiers = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "definitions", "bot-combat-gear.json"), "utf8")).combat_training?.rangedTiers ?? [];
      } catch {
        rangedTiers = [];
      }
    }
    const lw = profile.lw;
    const ranged = lv(profile, "ranged");
    const defence = lv(profile, "defence");
    // Dragonhide bodies need 40 Defence, studded 20: the tier it can wear, 60 at most (the tiers above are not shop kit).
    const open = rangedTiers.filter((tier) => {
      const need = Number(tier.minLevel) || 1;
      return need <= ranged && need <= 60 && (need < 60 || defence >= 40) && (need < 20 || defence >= 20);
    });
    const tier = open[open.length - 1];
    if (!tier) return [];
    const idOfKey = (name) => (Number.isInteger(core.ItemIdentifiers?.[name]) ? core.ItemIdentifiers[name] : null);
    const ownsAny = (slot) => rangedTiers.some((entry) => (entry.armour?.[slot] ?? []).some((name) => name && (Number(lw.items?.[idOfKey(name)]) || 0) > 0));
    const bought = [];
    for (const slot of ["BODY_SLOT", "LEG_SLOT", "HANDS_SLOT", "HEAD_SLOT"]) {
      if (ownsAny(slot)) continue;
      const name = [...(tier.armour?.[slot] ?? [])].reverse().find((entry) => entry && idOfKey(entry) !== null);
      if (!name) continue;
      const price = Math.max(1, priceOf(idOfKey(name)));
      if ((Number(lw.items?.[COINS]) || 0) - price < 100000) continue;
      addItem(lw, COINS, -price);
      addItem(lw, idOfKey(name), 1);
      bought.push(name);
    }
    return bought;
  }

  function chinFor(profile) {
    const ranged = lv(profile, "ranged");
    const need = monkeyCfg.minChins ?? 300;
    for (let index = 0; index < chinTypes.length; index++) {
      const chin = chinTypes[index];
      if (ranged >= chin.ranged && (Number(profile.lw?.items?.[chin.id]) || 0) >= need) return { chin, index, own: true };
    }
    if (isIron(profile) || !priceOf) return null;
    const index = chinTypes.findIndex((chin) => chin.name === "Red chinchompa" && ranged >= chin.ranged);
    if (index < 0) return null;
    const cost = Math.max(1, priceOf(chinTypes[index].id)) * need;
    return (Number(profile.lw?.items?.[COINS]) || 0) >= (monkeyCfg.buyReserve ?? 1000000) + cost ? { chin: chinTypes[index], index, own: false } : null;
  }
  const SPELLS = { burst: [["Death rune", 2], ["Chaos rune", 4], ["Water rune", 4]], barrage: [["Death rune", 4], ["Blood rune", 2], ["Water rune", 6]] };
  const spellRunes = (kind) => SPELLS[kind].map(([name, per]) => [itemIdOf(name), per]).filter(([id]) => id !== null);
  /** "barrage" | "burst" | null: the spell it would cast at the monkeys (its own runes for an ironman, coins for the rest). */
  function spellFor(profile, def) {
    const magic = lv(profile, "magic");
    const kinds = magic >= 94 ? ["barrage", "burst"] : magic >= 70 ? ["burst"] : [];
    for (const kind of kinds) {
      if (isIron(profile)) {
        const half = def.spell.castsPerHour / 2;
        if (spellRunes(kind).every(([id, per]) => (Number(profile.lw?.items?.[id]) || 0) >= per * half)) return kind;
      } else if ((Number(profile.lw?.items?.[COINS]) || 0) >= COIN_RESERVE + def.spell[`${kind}CostPerHour`]) {
        return kind;
      }
    }
    if (isIron(profile) && kinds.length) profile.runeWant = Date.now();
    return null;
  }

  // --- Rune runs for ironmen and Group Ironmen (Kofi, 2026-11-26 03:04-03:05: "model a rune supply for them, group ironmen
  // too, they should be doing rune shop runs and runecrafting when needed ... make sure they run all runes") ---
  // An ironman keeps a stock of every rune it has a use for (data `runes`). When a rune runs low (under lowShare of its
  // target), or its Slayer task had to be done by hand for want of runes (profile.runeWant, Bossing.Living.js), its next
  // job is a rune run: a shop run when it has the coins (every rune a shop it can reach sells), runecrafting for the rest
  // (every rune its Runecraft and quests allow, the one it is shortest of first, with the XP). Other bots buy at the GE.
  const runeCfg = data.runes ?? {};
  const runeList = (runeCfg.list ?? []).map((rune) => ({ ...rune, id: itemIdOf(rune.name) })).filter((rune) => rune.id !== null);
  const runeStock = (profile, rune) => Number(profile.lw?.items?.[rune.id]) || 0;
  const runeUseful = (profile, rune) => lv(profile, "magic") >= (rune.magic ?? 1) && (!rune.needsQuest || doneQuest(profile, rune.needsQuest));
  const runeShopOpen = (profile, rune) => !rune.shop || ((!rune.shop.magic || lv(profile, "magic") >= rune.shop.magic)
    && (!rune.shop.quest || doneQuest(profile, rune.shop.quest)));
  const runeCraftable = (profile, rune) => lv(profile, "runecrafting") >= (rune.rc ?? 999) && (!rune.rcQuest || doneQuest(profile, rune.rcQuest));
  /** The runes it is short of: [rune, missing], the shortest (by share of its target) first. */
  function runeNeeds(profile, share = 1) {
    return runeList.filter((rune) => runeUseful(profile, rune) && runeStock(profile, rune) < rune.target * share)
      .map((rune) => [rune, rune.target - runeStock(profile, rune)])
      // The shortest first; equally short: the dearer (combat) runes before the elemental ones.
      .sort((a, b) => (runeStock(profile, a[0]) / a[0].target - runeStock(profile, b[0]) / b[0].target) || b[0].price - a[0].price);
  }
  function runeRunDue(profile, nowMs) {
    if (!isIron(profile) || !runeList.length || (Number(profile.total) || 0) < membersTotal()) return false;
    const asked = Number(profile.runeWant) || 0;
    const last = Number(profile.runeRunAt) || 0;
    if (asked > last) return true;
    if (nowMs - last < (runeCfg.cooldownMinutes ?? 120) * MINUTE_MS) return false;
    return runeNeeds(profile, runeCfg.lowShare ?? 0.25).length > 0;
  }
  function startRuneRun(profile, nowMs) {
    profile.runeRunAt = nowMs;
    const needs = runeNeeds(profile);
    if (!needs.length) return null;
    const coins = Number(profile.lw?.items?.[COINS]) || 0;
    const reserve = runeCfg.reserve ?? 100000;
    const shopCost = needs.filter(([rune]) => runeShopOpen(profile, rune)).reduce((sum, [rune, missing]) => sum + rune.price * missing, 0);
    // A shop run when it can pay for a fair part of what the shops have; else to the altars.
    const mode = shopCost > 0 && coins - reserve >= Math.min(shopCost, 60000) ? "shop"
      : needs.some(([rune]) => runeCraftable(profile, rune)) ? "craft" : null;
    if (!mode) return null;
    const span = data.minutes ?? [25, 50];
    return { kind: "minigame", key: "rune_supply", mode, label: mode === "shop" ? "Rune shop run" : "Runecrafting for its rune stock",
      left: rand(span[0], span[1]), startedAt: nowMs, xp: 0, units: 0, team: 1, leader: true, got: {}, spent: 0 };
  }
  function workRuneRun(profile, doing, used) {
    const lw = profile.lw;
    const hours = used / 60;
    let gained = 0;
    const note = (rune, amount) => { doing.got[rune.name] = (doing.got[rune.name] ?? 0) + amount; doing.units += amount; };
    if (doing.mode === "shop") {
      let capacity = Math.floor((runeCfg.shopPerHour ?? 6000) * hours);
      let budget = (Number(lw.items?.[COINS]) || 0) - (runeCfg.reserve ?? 100000);
      for (const [rune, missing] of runeNeeds(profile)) {
        if (capacity <= 0 || budget < rune.price) break;
        if (!runeShopOpen(profile, rune)) continue;
        const amount = Math.min(missing, capacity, Math.floor(budget / rune.price));
        if (amount <= 0) continue;
        addItem(lw, rune.id, amount);
        addItem(lw, COINS, -amount * rune.price);
        budget -= amount * rune.price;
        capacity -= amount;
        doing.spent += amount * rune.price;
        note(rune, amount);
      }
      // Nothing left the shops can sell it (or no coins left): the rest of the trip at the altars.
      if (capacity > 0) doing.mode = runeNeeds(profile).some(([rune]) => runeCraftable(profile, rune)) ? "craft" : (doing.left = 0, "shop");
    } else {
      const target = runeNeeds(profile).find(([rune]) => runeCraftable(profile, rune));
      if (!target) {
        doing.left = 0;
        return 0;
      }
      // Kofi (2026-11-27, a bot runecrafting with an empty bag): the load of essence it has mined for the altar is held
      // while it crafts (it was made from nothing before), and is used up when the run ends (finishRuneRun).
      if (!doing.essenceId) {
        const essence = core.ItemIdentifiers?.[lv(profile, "mining") >= 30 ? "PURE_ESSENCE" : "RUNE_ESSENCE"] ?? core.ItemIdentifiers?.RUNE_ESSENCE;
        if (Number.isInteger(essence)) {
          doing.essenceId = essence;
          doing.essenceHeld = Math.max(0, 28 - (Number(lw.items?.[essence]) || 0));
          if (doing.essenceHeld > 0) addItem(lw, essence, doing.essenceHeld);
        }
      }
      const [rune, missing] = target;
      const level = lv(profile, "runecrafting");
      const essence = Math.floor((runeCfg.craftPerHour ?? 1500) * hours + Math.random());
      const made = Math.min(missing, essence * (1 + Math.floor(level / (rune.multiple ?? 999))));
      if (made > 0) {
        addItem(lw, rune.id, made);
        gained += addXp(profile, "runecrafting", essence * rune.xp);
        note(rune, made);
      }
    }
    return gained;
  }
  function finishRuneRun(profile, doing) {
    if (Number.isInteger(doing.essenceId) && doing.essenceHeld > 0 && profile.lw) {
      addItem(profile.lw, doing.essenceId, -Math.min(doing.essenceHeld, Number(profile.lw.items?.[doing.essenceId]) || 0));
      doing.essenceHeld = 0;
    }
    const parts = Object.entries(doing.got ?? {}).sort((a, b) => b[1] - a[1]).map(([name, amount]) => `${num(amount)} ${name.replace(/ rune$/i, "")}`);
    if (!parts.length) return null;
    log("living_minigames_rune_run", { bot: profile.name, mode: doing.spent > 0 ? "shop" : "craft", runes: doing.units, coins: doing.spent });
    return `${doing.spent > 0 ? "Rune shop run" : "Runecrafting"}: ${parts.join(", ")} runes${doing.spent > 0 ? ` for ${num(doing.spent)} coins` : ""}${doing.xp > 0 ? `, +${num(doing.xp)} Runecraft XP` : ""}`;
  }

  // Watchdog (2026-11-26 09:05, kofi: "just dig in and fix now"): two things that hardly ever came up.
  // Sailing: 428 bots have done Pandemonium, but in 5.7 hours only 5 had a background Sailing session (shooting stars
  // 276, forestry 242): a bot on a raft has two Sailing activities at weight 1 among twenty others, and the boat, hook
  // and crew are only bought after a session. Sailing activities now weigh SAILING_WEIGHT times a plain one.
  // Defenders: 70 bots qualify for the Warriors' Guild and 2 had gone in three hours, because a minigame is only
  // looked at on 18% of job picks. A bot that can get its next defender now goes on half of its job picks.
  const SAILING_WEIGHT = 4;
  const FIRST = ["warriors_guild"];
  function pick(profile, nowMs, { force = false } = {}) {
    if (!profile.lw) return null;
    for (const key of FIRST) {
      let wants = false;
      try { wants = weightOf(profile, key) >= 5; } catch { wants = false; }
      if (wants && Math.random() < 0.5) return start(profile, key, nowMs);
    }
    // An ironman whose runes are low does a rune run first.
    if (runeRunDue(profile, nowMs)) {
      const run = startRuneRun(profile, nowMs);
      if (run) return run;
    }
    if (!force && Math.random() >= (Number(data.chance) || 0.12) * (isGim(profile) ? 1.4 : 1)) return null;
    const options = [];
    let total = 0;
    for (const key of [...MAIN, ...Object.keys(grinds), ...Object.keys(activities)]) {
      const weight = weightOf(profile, key);
      if (weight > 0) {
        options.push([key, weight]);
        total += weight;
      }
    }
    if (!options.length) return null;
    let left = Math.random() * total;
    const key = (options.find(([, weight]) => (left -= weight) < 0) ?? options[0])[0];
    return start(profile, key, nowMs);
  }

  function start(profile, key, nowMs) {
    const name = data[key]?.name ?? grinds[key]?.name ?? activities[key]?.name ?? key;
    const span = data.minutes ?? [25, 50];
    const doing = { kind: "minigame", key, label: name, left: rand(span[0], span[1]), startedAt: nowMs, xp: 0, units: 0, team: 1, leader: true };
    // A Group Ironman team decides together (Kofi: "let ironman groups decide to do this as a team, especially barbarian
    // assault"): Barbarian Assault takes every background teammate who can come, the others one or two of them.
    if (isGim(profile) && TEAM_GAMES.has(key) && (key === "barbarian_assault" || key === "pest_control" || Math.random() < 0.5)) {
      const able = teammates(profile).filter((mate) => mate.lw && inBackground(mate, nowMs) && !["boss", "minigame"].includes(mate.lw.doing?.kind)
        && weightOf(mate, key) > 0);
      const want = key === "barbarian_assault" ? able.length : Math.min(able.length, randInt(1, 2));
      const joiners = able.map((mate) => [Math.random(), mate]).sort((a, b) => a[0] - b[0]).slice(0, want).map(([, mate]) => mate);
      if (joiners.length) {
        doing.team = joiners.length + 1;
        doing.label = `${name} with the team (${doing.team})`;
        for (const mate of joiners) mate.lw.doing = { ...doing, leader: false };
        log("living_minigames_team", { team: profile.team, game: key, members: doing.team });
      }
    }
    return doing;
  }

  // --- playing ---
  function pcTier(profile) {
    const tiers = data.pest_control?.tiers ?? [];
    const level = combat(profile);
    return [...tiers].reverse().find((tier) => level >= tier.combat) ?? tiers[0];
  }
  function work(profile, doing, used) {
    const mg = state(profile);
    const hours = used / 60;
    const key = doing.key;
    let gained = 0;
    if (key === "rune_supply") return workRuneRun(profile, doing, used);
    if (key === "pest_control") {
      const tier = pcTier(profile);
      const games = roll(hours * (data.pest_control.gamesPerHour ?? 11));
      if (games > 0 && tier) {
        mg.pc.points += games * tier.points;
        mg.pc.games[tier.id] = (Number(mg.pc.games[tier.id]) || 0) + games;
        doing.units += games;
        doing.points = (doing.points ?? 0) + games * tier.points;
        doing.tier = tier.id;
      }
    } else if (key === "barbarian_assault") {
      const cfg = data.barbarian_assault;
      const premade = doing.team >= 4;
      const runs = roll(hours * (cfg.runsPerHour ?? 2) * (premade ? 1.15 : 1));
      for (let run = 0; run < runs; run++) {
        // The role it has the fewest points in (a torso needs all four).
        const role = [...cfg.roles].sort((a, b) => (Number(mg.ba.pts[a]) || 0) - (Number(mg.ba.pts[b]) || 0))[0];
        const points = Math.round(rand(cfg.pointsPerRun[0], cfg.pointsPerRun[1]) * (premade ? cfg.teamBonus ?? 1 : 1));
        mg.ba.pts[role] = (Number(mg.ba.pts[role]) || 0) + points;
        mg.ba.queen = (Number(mg.ba.queen) || 0) + 1;
        doing.points = (doing.points ?? 0) + points;
        if (cfg.pet && Math.random() < 1 / cfg.pet[1]) (doing.pets ??= []).push(cfg.pet[0]);
      }
      doing.units += runs;
    } else if (key === "wintertodt" || key === "tempoross" || key === "zalcano") {
      const cfg = data[key];
      const games = roll(hours * (cfg.gamesPerHour ?? cfg.killsPerHour ?? 6));
      if (games > 0) {
        for (const [skill, per] of Object.entries(cfg.xpPerGamePerLevel ?? {})) gained += addXp(profile, skill, games * per * lv(profile, skill));
        for (const [skill, [base, perLevel]] of Object.entries(cfg.xpPerGame ?? {})) gained += addXp(profile, skill, games * (base + perLevel * lv(profile, skill)));
        for (const [skill, per] of Object.entries(cfg.xpPerKill ?? {})) gained += addXp(profile, skill, games * per);
        mg.kc[key] = (Number(mg.kc[key]) || 0) + games;
        doing.units += games;
      }
    } else if (key === "mahogany_homes") {
      const cfg = data.mahogany_homes;
      const level = lv(profile, "construction");
      const tier = [...cfg.tiers].reverse().find((entry) => level >= entry.level) ?? cfg.tiers[0];
      const iron = isIron(profile);
      let xp = hours * tier.xpPerHour * (iron ? cfg.ironSpeed ?? 0.5 : 1);
      // Everyone but ironmen buys the planks (coins per XP); ironmen cut and saw their own, at half the pace.
      if (!iron) {
        const lw = profile.lw;
        const coins = Number(lw.items?.[COINS]) || 0;
        doing.budget ??= Math.max(0, Math.floor((coins - COIN_RESERVE) / 2));
        xp = Math.min(xp, Math.floor((doing.budget - (doing.spent ?? 0)) / tier.coinsPerXp));
        if (xp < 50) {
          doing.left = 0;
          return 0;
        }
        addItem(lw, COINS, -Math.ceil(xp * tier.coinsPerXp));
        doing.spent = (doing.spent ?? 0) + Math.ceil(xp * tier.coinsPerXp);
      }
      gained += addXp(profile, "construction", xp);
      doing.tierName = tier.name;
      if (gained <= 0) doing.left = 0;
    } else if (grinds[key]) {
      const def = grinds[key];
      if (def.coinsPerHour && !isIron(profile)) {
        // Its own materials (bars, herbs): paid for as it goes, never from its last coins.
        const cost = Math.ceil(def.coinsPerHour * hours);
        if ((Number(profile.lw.items?.[COINS]) || 0) - cost < COIN_RESERVE) {
          doing.left = 0;
          return 0;
        }
        addItem(profile.lw, COINS, -cost);
      }
      const boost = def.sailing ? sailBonus(profile) : 1;
      for (const [skill, [base, perLevel]] of Object.entries(def.xpPerHour ?? {})) {
        gained += addXp(profile, skill, hours * Math.max(1500, base + perLevel * lv(profile, skill)) * (skill === "sailing" ? boost : 1));
      }
      // XP that steps up with the level (salvaging's wreck tiers, the three Barracuda Trials).
      for (const [skill, tiers] of Object.entries(def.xpTiers ?? {})) {
        const level = lv(profile, skill);
        const tier = [...tiers].reverse().find(([from]) => level >= from) ?? tiers[0];
        gained += addXp(profile, skill, hours * Math.max(1500, tier[1][0] + tier[1][1] * level) * boost);
      }
      if (def.chins) {
        // Chinchompas thrown at the stacked monkeys: its own first; not an ironman and rich: bought.
        const pick = chinFor(profile);
        if (!pick) {
          doing.left = 0;
          return gained;
        }
        const lw = profile.lw;
        // Watchdog (2026-11-26, kofi: "hes chinning mm2 with no chins and no range gear"): the chinchompas for the whole
        // session are bought at its start and held (they were bought as they were thrown, so it never owned any), and a
        // bot that owns no ranged body or chaps buys the plain ranged kit of its level (data/definitions/
        // bot-combat-gear.json). Real purchases with its own coins; an ironman uses only what it has.
        if (!doing.kitted) {
          doing.kitted = true;
          doing.chinId = pick.chin.id;
          try {
            if (!isIron(profile) && priceOf) {
              const price = Math.max(1, priceOf(pick.chin.id));
              const session = Math.round(def.chins.perHour * Math.max(0, Number(doing.left) || 0) / 60);
              const short = session - (Number(lw.items?.[pick.chin.id]) || 0);
              const stock = Math.min(short, Math.max(0, Math.floor(((Number(lw.items?.[COINS]) || 0) - (monkeyCfg.buyReserve ?? 1000000)) / price)));
              if (stock > 0) {
                addItem(lw, COINS, -stock * price);
                addItem(lw, pick.chin.id, stock);
              }
              const bought = rangedKit(profile);
              log("living_minigames_chin_kit", { bot: profile.name, chin: pick.chin.name, stock: Math.max(0, stock), kit: bought });
            }
          } catch (error) {
            log("living_minigames_chin_kit_failed", { bot: profile.name, error: String(error?.message ?? error) });
          }
        }
        const wanted = Math.round(def.chins.perHour * hours);
        const own = Math.min(wanted, Number(lw.items?.[pick.chin.id]) || 0);
        let boughtChins = 0;
        if (own < wanted && !isIron(profile) && priceOf) {
          const price = Math.max(1, priceOf(pick.chin.id));
          boughtChins = Math.min(wanted - own, Math.max(0, Math.floor(((Number(lw.items?.[COINS]) || 0) - (monkeyCfg.buyReserve ?? 1000000)) / price)));
          if (boughtChins > 0) addItem(lw, COINS, -boughtChins * price);
        }
        if (own > 0) addItem(lw, pick.chin.id, -own);
        const thrown = own + boughtChins;
        doing.thrown = (doing.thrown ?? 0) + thrown;
        doing.chin = pick.chin.name;
        const [base, perLevel] = def.chins.xp[pick.index] ?? def.chins.xp[def.chins.xp.length - 1];
        const xp = hours * Math.max(20000, base + perLevel * lv(profile, "ranged")) * (wanted > 0 ? thrown / wanted : 0);
        gained += addXp(profile, "ranged", xp);
        gained += addXp(profile, "hitpoints", xp / 3);
        if (thrown < wanted) doing.left = 0; // out of chinchompas
      }
      if (def.spell) {
        const kind = doing.spell ?? spellFor(profile, def);
        if (!kind) {
          doing.left = 0;
          return gained;
        }
        doing.spell = kind;
        const lw = profile.lw;
        let cover = 1;
        if (isIron(profile)) {
          const casts = def.spell.castsPerHour * hours;
          const runes = spellRunes(kind);
          cover = Math.min(1, ...runes.map(([id, per]) => (Number(lw.items?.[id]) || 0) / Math.max(1, per * casts)));
          for (const [id, per] of runes) addItem(lw, id, -Math.min(Number(lw.items?.[id]) || 0, Math.ceil(per * casts * cover)));
          if (cover < 1) {
            doing.left = 0;
            profile.runeWant = Date.now();
          }
        } else {
          const cost = Math.ceil(def.spell[`${kind}CostPerHour`] * hours);
          if ((Number(lw.items?.[COINS]) || 0) - cost < COIN_RESERVE) {
            doing.left = 0;
            return gained;
          }
          addItem(lw, COINS, -cost);
          doing.runes = (doing.runes ?? 0) + cost;
        }
        const [base, perLevel] = def.spell[kind];
        const xp = hours * (base + perLevel * lv(profile, "magic")) * cover;
        gained += addXp(profile, "magic", xp);
        gained += addXp(profile, "hitpoints", xp / 3);
      }
      if (def.xpToLowestCombat) {
        const skills = ["attack", "strength", "defence", "hitpoints", "ranged", "magic"].filter((skill) => lv(profile, skill) < 99
          && (!builds?.capOf || builds.capOf(profile, skill) > lv(profile, skill)));
        const skill = skills.sort((a, b) => lv(profile, a) - lv(profile, b))[0];
        if (skill) gained += addXp(profile, skill, hours * (def.xpToLowestCombat[0] + def.xpToLowestCombat[1] * lv(profile, skill)));
      }
      if (def.pointsPerHour) doing.points = (doing.points ?? 0) + rand(def.pointsPerHour[0], def.pointsPerHour[1]) * hours;
      if (def.petHours && Math.random() < hours / def.petHours[1]) (doing.pets ??= []).push(def.petHours[0]);
      doing.hours = (doing.hours ?? 0) + hours;
    } else {
      const def = activities[key];
      if (!def) {
        doing.left = 0;
        return 0;
      }
      for (const [skill, perHour] of Object.entries(def.xpPerHour ?? {})) gained += addXp(profile, skill, hours * perHour);
    }
    return gained;
  }

  // --- rewards, claimed when the session ends ---
  function buyVoid(profile) {
    const cfg = data.pest_control;
    const pc = state(profile).pc;
    const bought = [];
    if (Object.entries(cfg.voidLevels ?? {}).some(([skill, need]) => lv(profile, skill) < need)) return bought; // points wait for the levels
    const buy = (name, cost) => {
      if (pc.got.includes(name) || pc.points < cost) return false;
      const id = itemIdOf(name);
      if (id === null) return false;
      pc.points -= cost;
      pc.got.push(name);
      addItem(profile.lw, id, 1);
      bought.push(name);
      return true;
    };
    for (const [name, cost] of cfg.shop ?? []) {
      // The elite piece replaces the normal one: not bought again.
      const elite = (cfg.elite ?? []).find(([from]) => from === name)?.[1];
      if (elite && pc.got.includes(elite)) continue;
      if (!pc.got.includes(name) && !buy(name, cost)) return bought;
    }
    const style = ["melee", "ranged", "magic"].includes(profile.lastStyle) ? profile.lastStyle : "ranged";
    const helms = [cfg.helms?.[style], ...Object.values(cfg.helms ?? {})].filter(Boolean);
    if (!pc.got.includes(helms[0]) && !buy(helms[0], cfg.helmCost)) return bought;
    // Elite void: the top and robe upgraded once the Western Provinces hard diary is done.
    if (tierDone(profile, cfg.eliteDiary)) {
      for (const [from, to, cost] of cfg.elite ?? []) {
        if (pc.got.includes(to)) continue;
        if (pc.points < cost) return bought;
        const toId = itemIdOf(to);
        const fromId = itemIdOf(from);
        if (toId === null) continue;
        pc.points -= cost;
        pc.got = pc.got.filter((name) => name !== from);
        pc.got.push(to);
        if (fromId !== null) addItem(profile.lw, fromId, -1);
        addItem(profile.lw, toId, 1);
        bought.push(to);
      }
    } else if (pc.points < 400) {
      return bought; // kept for the elite upgrade
    }
    for (const helm of helms.slice(1)) if (!pc.got.includes(helm) && !buy(helm, cfg.helmCost)) return bought;
    // Everything owned: spare points go on its lowest combat skill (the Void Knights' XP reward).
    const keep = tierDone(profile, cfg.eliteDiary) ? 0 : 400;
    const spare = pc.points - keep;
    if (spare >= 100) {
      const skills = Object.keys(cfg.xpPerPoint ?? {}).filter((skill) => lv(profile, skill) >= 25 && lv(profile, skill) < 99);
      skills.sort((a, b) => lv(profile, a) - lv(profile, b));
      const skill = skills[0];
      if (skill) {
        const level = lv(profile, skill);
        const added = addXp(profile, skill, spare * Math.floor(level * level / 600) * cfg.xpPerPoint[skill]);
        if (added > 0) {
          pc.points -= spare;
          bought.push(`${num(added)} ${skill} XP`);
        }
      }
    }
    return bought;
  }

  function claimBa(profile) {
    const cfg = data.barbarian_assault;
    const ba = state(profile).ba;
    const bought = [];
    if (!ba.torso && cfg.roles.every((role) => (Number(ba.pts[role]) || 0) >= cfg.torsoCost)
      && Object.entries(cfg.torsoLevels ?? {}).every(([skill, need]) => lv(profile, skill) >= need)) {
      const id = itemIdOf(cfg.torso);
      if (id !== null) {
        for (const role of cfg.roles) ba.pts[role] -= cfg.torsoCost;
        ba.torso = true;
        addItem(profile.lw, id, 1);
        bought.push(cfg.torso);
        hub.addLog?.(profile, `Bought a ${cfg.torso} with Barbarian Assault honour points (Living World)`);
      }
    }
    if (ba.torso) {
      for (const role of cfg.roles) {
        let level = Number(ba.lvl[role]) || 1;
        while (level < 5 && (Number(ba.pts[role]) || 0) >= cfg.levelCosts[level - 1]) {
          ba.pts[role] -= cfg.levelCosts[level - 1];
          level++;
          bought.push(`${role} level ${level}`);
        }
        ba.lvl[role] = level;
      }
    }
    return bought;
  }

  function openRewards(profile, key, units) {
    const cfg = data[key];
    const loot = new Map();
    const add = (name, amount) => {
      const id = itemIdOf(name);
      if (id === null || !(amount > 0)) return;
      loot.set(id, (loot.get(id) ?? 0) + amount);
    };
    const table = cfg.loot ?? [];
    const totalWeight = table.reduce((sum, entry) => sum + entry[3], 0);
    const perUnit = cfg.rollsPerGame ?? cfg.rollsPerKill ?? [1, 1];
    let rolls = 0;
    const uniques = [];
    for (let unit = 0; unit < units; unit++) {
      for (const [name, low, high] of cfg.always ?? []) add(name, randInt(low, high));
      const count = randInt(perUnit[0], perUnit[1]);
      rolls += count;
      for (let index = 0; index < count; index++) {
        if (cfg.pet && Math.random() < 1 / cfg.pet[1]) {
          givePet(profile, cfg.name, cfg.pet[0]);
          continue;
        }
        const unique = (cfg.uniques ?? []).find(([, rate]) => Math.random() < 1 / rate);
        if (unique) {
          add(unique[0], 1);
          uniques.push(unique);
          continue;
        }
        if (!totalWeight) continue;
        let left = Math.random() * totalWeight;
        const entry = table.find((row) => (left -= row[3]) < 0) ?? table[0];
        add(entry[0], randInt(entry[1], entry[2]));
      }
    }
    for (const [id, amount] of loot) addItem(profile.lw, id, amount);
    // A unique rarer than 1 in RARE_FROM counts as a rare drop (and makes the news); the common ones are just logged.
    for (const [name, rate] of uniques) {
      if (rate >= RARE_FROM) rare(profile, cfg.name, name);
      else hub.addLog?.(profile, `Got ${name} from ${cfg.name} (Living World)`);
    }
    return { rolls, drops: [...loot], uniques: uniques.map(([name]) => name) };
  }

  function finish(profile, doing) {
    const mg = state(profile);
    const key = doing.key;
    const journal = (boss, kills, drops = []) => {
      if (kills > 0) emit("bots:journal-boss-kills", { name: profile.name, boss, kills, drops });
    };
    const xp = doing.xp > 0 ? `, +${num(doing.xp)} XP` : "";
    if (key === "rune_supply") return finishRuneRun(profile, doing);
    if (key === "pest_control") {
      if (!(doing.units > 0)) return null;
      const bought = buyVoid(profile);
      journal("Pest Control (games)", doing.units);
      for (const name of bought) if (/void/i.test(name)) hub.addLog?.(profile, `Bought ${name} with Pest Control points (Living World)`);
      return `${doing.label}: ${doing.units} ${doing.tier ?? ""} game${doing.units === 1 ? "" : "s"}, +${doing.points ?? 0} points${bought.length ? `, got ${bought.join(", ")}` : ` (${mg.pc.points} saved)`}`;
    }
    if (key === "barbarian_assault") {
      if (!(doing.units > 0)) return null;
      for (const pet of doing.pets ?? []) givePet(profile, "Barbarian Assault", pet);
      const bought = claimBa(profile);
      journal("Penance Queen", doing.units);
      return `${doing.label}: ${doing.units} run${doing.units === 1 ? "" : "s"} to the Penance Queen, +${doing.points ?? 0} honour points${bought.length ? `, got ${bought.join(", ")}` : ""}`;
    }
    if (key === "wintertodt" || key === "tempoross" || key === "zalcano") {
      if (!(doing.units > 0)) return null;
      const cfg = data[key];
      const result = openRewards(profile, key, doing.units);
      journal(cfg.name, doing.units, result.drops);
      const what = key === "wintertodt" ? "supply crate rolls" : key === "tempoross" ? "reward permits" : "drops";
      return `${doing.label}: ${doing.units} ${key === "zalcano" ? "kill" : "game"}${doing.units === 1 ? "" : "s"}, ${result.rolls} ${what} claimed${result.uniques.length ? ` (${result.uniques.join(", ")})` : ""}${xp}`;
    }
    if (key === "mahogany_homes") {
      if (!(doing.xp > 0)) return null;
      return `Mahogany Homes, ${doing.tierName ?? "contracts"}: +${num(doing.xp)} Construction XP${doing.spent ? `, ${num(doing.spent)} coins of planks` : ""}`;
    }
    if (grinds[key]) {
      const def = grinds[key];
      if (!((doing.hours ?? 0) > 0)) return null;
      const mine = (mg.grind[key] ??= { points: 0, got: [], hours: 0 });
      mine.hours += doing.hours;
      const earned = Math.floor(doing.points ?? 0);
      mine.points += earned;
      const bought = [];
      for (const [name, cost] of def.shop ?? []) {
        if (mine.got.includes(name)) continue;
        const id = itemIdOf(name);
        if (id === null) {
          mine.got.push(name); // an item this server doesn't have: skipped for good
          continue;
        }
        if (mine.points < cost) break;
        mine.points -= cost;
        mine.got.push(name);
        addItem(profile.lw, id, 1);
        bought.push(name);
      }
      for (const [name, low, high] of def.lootPerHour ?? []) {
        const id = itemIdOf(name);
        if (id !== null) addItem(profile.lw, id, Math.floor(rand(low, high) * doing.hours));
      }
      // The Nightmare Zone's rewards: imbues first (dearest first), then herb boxes sold for coins with what is over.
      if (def.imbue) {
        for (const row of imbuable(profile, def).sort((a, b) => b.cost - a.cost)) {
          if (mine.points < row.cost) continue;
          mine.points -= row.cost;
          addItem(profile.lw, row.fromId, -1);
          addItem(profile.lw, row.toId, 1);
          bought.push(row.name);
        }
        const boxes = def.herbBoxes;
        if (boxes && !isIron(profile) && !imbuable(profile, def).length) {
          const count = Math.min(boxes.perSession ?? 15, Math.floor(mine.points / boxes.cost));
          if (count > 0) {
            mine.points -= count * boxes.cost;
            addItem(profile.lw, COINS, count * boxes.coins);
            doing.herbBoxes = count;
          }
        }
      }
      for (const pet of doing.pets ?? []) givePet(profile, def.name, pet);
      for (const name of bought) hub.addLog?.(profile, `Got ${name} from ${def.name} (Living World)`);
      if (def.sailing) {
        try {
          sailShopping(profile);
        } catch (error) {
          log("living_minigames_sailing_failed", { error: String(error?.message ?? error) });
        }
      }
      if (def.chins) return `${doing.label}: ${num(doing.thrown ?? 0)} ${String(doing.chin ?? "chinchompa").toLowerCase()}s thrown${xp}`;
      if (def.spell) return `${doing.label}${doing.spell === "barrage" ? " (Ice Barrage)" : " (Ice Burst)"}: ${Math.round(doing.hours * 60)} min${doing.runes ? `, ${num(doing.runes)} coins of runes` : ", its own runes"}${xp}`;
      const points = def.pointsPerHour ? `, +${num(earned)} ${def.currency ?? "points"}` : "";
      const boxes = doing.herbBoxes ? `, ${doing.herbBoxes} herb boxes sold` : "";
      return `${doing.label}: ${Math.round(doing.hours * 60)} min${points}${bought.length ? `, got ${bought.join(", ")}` : ""}${boxes}${xp}`;
    }
    const def = activities[key];
    if (!def) return null;
    const before = Number(mg.act[key]) || 0;
    const after = Math.min(def.need, before + randInt(def.gain[0], def.gain[1]));
    mg.act[key] = after;
    const got = [];
    for (const [at, name] of def.rewards ?? []) {
      if (after >= at && !mg.got.includes(name)) {
        const id = itemIdOf(name);
        if (id !== null) {
          addItem(profile.lw, id, 1);
          mg.got.push(name);
          got.push(name);
        }
      }
    }
    if (def.rewardSets && after >= def.need && before < def.need) {
      // One of the sets, the same one for a bot every time (its name decides): a god's cape and staff from the Mage Arena.
      let hash = 0;
      for (const char of String(profile.name)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
      for (const name of def.rewardSets[hash % def.rewardSets.length]) {
        const id = itemIdOf(name);
        if (id === null || mg.got.includes(name)) continue;
        addItem(profile.lw, id, 1);
        mg.got.push(name);
        got.push(name);
      }
    }
    if (def.chain) {
      // The Warriors' Guild defenders: one tier better each visit, as far as its Defence allows.
      for (let index = before; index < after; index++) {
        if (lv(profile, "defence") < (def.chainLevels?.[index] ?? 1)) {
          mg.act[key] = index;
          break;
        }
        const id = itemIdOf(def.chain[index]);
        const oldId = index > 0 ? itemIdOf(def.chain[index - 1]) : null;
        if (id === null) continue;
        if (oldId !== null && mg.got.includes(def.chain[index - 1])) addItem(profile.lw, oldId, -1);
        addItem(profile.lw, id, 1);
        mg.got.push(def.chain[index]);
        got.push(def.chain[index]);
        // A Theatre of Blood hilt it already has goes on the new dragon defender.
        const hilt = core.ItemIdentifiers?.AVERNIC_DEFENDER_HILT;
        const avernic = core.ItemIdentifiers?.AVERNIC_DEFENDER;
        if (def.chain[index] === "Dragon defender" && Number.isInteger(hilt) && Number.isInteger(avernic) && (Number(profile.lw.items?.[hilt]) || 0) > 0) {
          addItem(profile.lw, hilt, -1);
          addItem(profile.lw, id, -1);
          addItem(profile.lw, avernic, 1);
          got.push("Avernic defender");
          hub.addLog?.(profile, "Made an Avernic defender: the hilt on its dragon defender (Living World)");
        }
      }
    }
    return `${def.name}: ${mg.act[key] >= def.need ? "done" : `${num(mg.act[key])} of ${num(def.need)}`}${got.length ? `, got ${got.join(", ")}` : ""}${xp}`;
  }

  // --- diaries ---
  function conditionMet(profile, condition) {
    if (!condition) return false;
    const mg = state(profile);
    if (condition.combat && combat(profile) < condition.combat) return false;
    for (const [skill, need] of Object.entries(condition.levels ?? {})) if (lv(profile, skill) < need) return false;
    if (condition.pc) {
      const games = mg.pc.games;
      const order = ["novice", "intermediate", "veteran"];
      const from = order.indexOf(condition.pc);
      if (!order.slice(Math.max(0, from)).some((tier) => (Number(games[tier]) || 0) > 0)) return false;
    }
    if (condition.void && !voidOwned(profile)) return false;
    if (condition.act && (Number(mg.act[condition.act]) || 0) < (condition.min ?? 1)) return false;
    if (condition.ba === "queen" && !((Number(mg.ba.queen) || 0) > 0)) return false;
    if (condition.ba === "levels" && !(data.barbarian_assault?.roles ?? []).every((role) => (Number(mg.ba.lvl[role]) || 1) >= 5)) return false;
    if (condition.kc && (Number(mg.kc[condition.kc]) || 0) < (condition.min ?? 1)) return false;
    if (condition.any99 && !(profile.xp ?? []).some((xp) => Number(xp) >= XP_99)) return false;
    if (condition.allQuests) {
      const total = Number(questTotal?.()) || 0;
      if (!total || (profile.lw?.quests?.length ?? 0) < total) return false;
    }
    if (condition.boss) {
      const kc = emit("bots:journal-boss-kc", { name: profile.name, kc: null }).kc ?? {};
      const counts = new Map(Object.entries(kc).map(([name, count]) => [String(name).toLowerCase(), Number(count) || 0]));
      const has = (name) => [...counts].some(([boss, count]) => boss.includes(name) && count >= (condition.min ?? 1));
      if (condition.all ? !condition.boss.every(has) : !condition.boss.some(has)) return false;
    }
    return true;
  }
  /** Whether everything a diary tier was waiting for (its blockers) is done. An unknown blocker keeps the tier shut. */
  function blockersMet(profile, blockers, area, tier) {
    const table = data.blockers ?? {};
    return (blockers ?? []).every((text) => conditionMet(profile, table[`${area}:${tier}|${text}`] ?? table[text]));
  }

  // --- pets, at login (Kofi: "it will bring it with them to the live world whenever they join, and if they have multiple
  // then just choose one at random everytime they spawn in") ---
  let petIds = null;
  function petItemIds() {
    if (petIds) return petIds;
    const request = emit("pets:definitions", { pets: null });
    const ids = (request.pets ?? []).map((pet) => pet?.itemId).filter(Number.isInteger);
    if (ids.length) {
      petIds = new Set(ids);
      for (const pet of request.pets ?? []) if (Number.isInteger(pet?.petId) && Number.isInteger(pet?.itemId)) petItemOfNpc.set(pet.petId, pet.itemId);
    }
    return petIds ?? new Set();
  }
  // Kofi, 2026-11-27 22:22 ("literally everyone has a cat lol"): the kitten from Gertrude's Cat is a pet nearly every bot
  // owns, so nearly every bot walked about with one. An earned pet (a boss's, a skill's, a minigame's) still comes out at
  // every login. A bot whose only pets are cats and kittens takes one out only if it is a cat person: about 1 bot in 12,
  // always the same bots (by name). Any other bot's cat is called in (the follower goes; the item stays in its bank).
  const CAT_SHARE = 1 / 12;
  const CAT_NAME = /kitten|\bcat\b|hellcat/i;
  const petItemOfNpc = new Map(); // follower npc id -> its item id (from the Pets plugin's list)
  const isCatItem = (id) => CAT_NAME.test(nameOfItem(id));
  const catPerson = (name) => {
    let hash = 2166136261;
    for (const char of String(name ?? "").toLowerCase()) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
    return hash / 4294967296 < CAT_SHARE;
  };
  function petOut(record) {
    const player = record?.player;
    const profile = record?.profile;
    if (!player?.isRegistered?.() || !profile) return;
    const known = petItemIds();
    const owned = new Set((profile.pets ?? []).filter((id) => Number.isInteger(id) && (!known.size || known.has(id))));
    // Pets that arrived as items (a boss's pet drop from the background, or one earned live) count too.
    // (One pass over its bag and bank: asking for each pet's count in turn made every login cost about 50 ms.)
    const scan = (items) => {
      for (const item of items ?? []) {
        const id = item?.getId?.();
        if (Number.isInteger(id) && id >= 0 && known.has(id) && (item.getAmount?.() ?? 0) > 0) owned.add(id);
      }
    };
    try {
      scan(player.getInventory?.()?.getItems?.());
      for (const bank of player.getBanks?.() ?? []) scan(bank?.getItems?.());
    } catch {
      // the pets on its profile still count
    }
    const current = emit("pets:current", { player, pet: null }).pet;
    if (owned.size) profile.pets = [...owned];
    let currentIsCat = false;
    if (current) {
      const item = petItemOfNpc.get(current.getId?.());
      currentIsCat = Number.isInteger(item) ? isCatItem(item)
        : CAT_NAME.test(String(current.getDefinition?.()?.getName?.() ?? current.getName?.() ?? ""));
    }
    const earned = [...owned].filter((id) => !isCatItem(id));
    if (!earned.length) {
      // Only cats, or nothing: an earned pet that is already out stays; a cat is out for a cat person only.
      if (current && !currentIsCat) return;
      if (!catPerson(profile.name)) {
        if (current) emit("pets:release", { player, npc: current });
        return;
      }
      if (current || !owned.size) return;
      const cats = [...owned];
      const cat = cats[Math.floor(Math.random() * cats.length)];
      if (!emit("pets:summon", { player, itemId: cat, summoned: false }).summoned) log("living_minigames_pet_not_out", { bot: profile.name, pet: cat });
      return;
    }
    const choice = earned[Math.floor(Math.random() * earned.length)];
    if (current) {
      // An earned pet that is out stays unless there is another to change to; a cat makes way for an earned pet.
      if (!currentIsCat && earned.length < 2) return;
      emit("pets:release", { player, npc: current });
    }
    const summon = emit("pets:summon", { player, itemId: choice, summoned: false });
    if (!summon.summoned) log("living_minigames_pet_not_out", { bot: profile.name, pet: choice });
  }

  /** For ::wd's Living World tab. */
  function summary(fits = () => true) {
    const totals = { void: 0, eliteVoid: 0, torso: 0, pets: 0, rares: 0 };
    for (const profile of allProfiles()) {
      if (!fits(profile)) continue;
      totals.pets += profile.pets?.length ?? 0;
      totals.rares += Number(profile.rares) || 0;
      const mg = profile.mg;
      if (!mg) continue;
      if (voidOwned(profile)) totals.void++;
      if (mg.pc?.got?.includes("Elite void top") && mg.pc.got.includes("Elite void robe")) totals.eliteVoid++;
      if (mg.ba?.torso) totals.torso++;
    }
    return { totals, recent: recent.slice(-10).reverse().map(([at, bot, item, source]) => [Math.round((Date.now() - at) / 1000), bot, item, source]) };
  }

  return { pick, work, finish, blockersMet, petOut, summary, voidOwned, count: () => MAIN.length + Object.keys(grinds).length + Object.keys(activities).length };
}

module.exports = { createMinigames };
