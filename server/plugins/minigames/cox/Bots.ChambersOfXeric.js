"use strict";

/**
 * Server custom (kofi, 2026-11-07): the boss bot system brought to the Chambers of Xeric. At the entrance, after the
 * warning, a player is asked whether to raid with bots: 5, 3 or 2 (only 5 for now - "with us starting on 5 bots working
 * only"). With bots, the player gets a party of their own (no chat-channel needed) and its raid; they enter as anyone
 * does, then their bots are made (the Tombs of Amascut's bot factory and kits: full gear, three-way switches, supplies)
 * and enter after them, one tick on (a new bot is only in the world a tick after it's made).
 *
 * The bots stay with their owner: in whichever room they're in on the same tick (through passages, holes and ropes,
 * as the Tombs' bots follow - kofi), near them while they walk about. In a combat room they fight it as the pros do
 * (RoomBots.ChambersOfXeric); they log out when their owner leaves the raid.
 */

const Shared = require("./Shared.ChambersOfXeric");
const Parties = require("./Parties.ChambersOfXeric");
const { Raid } = require("./RaidState.ChambersOfXeric");
const ToaBots = require("../toa/Bots.TombsOfAmascut");
const Gear = require("../toa/Gear.TombsOfAmascut");
const RoomBots = require("./RoomBots.ChambersOfXeric");
const PuzzleBots = require("./PuzzleBots.ChambersOfXeric");
const OlmBots = require("./OlmBots.ChambersOfXeric");
const TektonBots = require("./TektonBots.ChambersOfXeric");
const TobKits = require("../tob/BotKits.TheatreOfBlood");
/**
 * One scyther in every team (kofi 22:42): the first melee bot wears and carries the King of TOB's set (the Theatre's
 * mdps kit - Torva, the Scythe of Vitur, blood fury, the max mage and range switches), topped up in every room.
 */
const SCYTHER_KIT = TobKits.KITS.mdps;
const SCYTHER_POTIONS = SCYTHER_KIT.inventory.filter(([name]) => /_4_$/.test(name));
/** Brews each bot is topped up to in every new room (kofi 22:36: they ran dry by Tekton - the Tombs' kits carry 2-3). */
const BREWS_PER_ROOM = 5;
const Rewards = require("./Rewards.ChambersOfXeric");
const RaidState = require("./RaidState.ChambersOfXeric");
const Memory = require("../../bosses/bossbots/Memory.BossBots");

/**
 * The loot (kofi 22:14, as the Tombs' and the Theatre's): always a purple for now, to one of the bots at random
 * (Rewards' raid.forcedLoot). The Olm down, each bot runs to the ancient chest, waits for its owner to take theirs (or
 * OWNER_CHEST_WAIT), then they open it one by one with the reach - every drop into the drop book (DROPS, shared with
 * every boss's bots); a purple is then sold at the Grand Exchange and split with the owner and every bot (Split.GeTrip).
 */
const ALWAYS_PURPLE = true;
const OWNER_CHEST_WAIT = 25;
const CHEST_GIVE_UP = 30;
const LOOT_GAP = [2, 4];
const TRIP_AFTER_LEAVING = 6;
const OLM_CHEST = [3233, 5751];
const CHEST_ANIMATION = 832;
const DROPS = Memory.dropBook("cox");
const VAULT_LINES = {
  purple: ["PURPLE!!! {item}!", "NO WAY. {item}!", "omg {item} lets gooo", "purple!! {item}!!", "{item}! finally!!", "i'm shaking. {item}"],
  gz: ["gz {name}!! {item}", "huge gz {name}", "{name} with the purple! gz", "gz on the {item} {name}", "WOW {name} gz", "gz gz gz {name}"],
  plain: ["no purple for me", "commons again", "rng said no", "not purple but i'll take it", "nothing special, gg though", "some runes lol"],
};
const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** The bots' roles for each team size (the Tombs' kits: melee, ranged, mage). */
const TEAMS = { 5: ["mdps", "mdps", "rdps", "rdps", "mage"], 3: ["mdps", "rdps", "mage"], 2: ["mdps", "rdps"] };
/** Only five works for now (kofi). */
const READY = new Set([5]);
/** How near they keep to their owner, and how far before they're brought straight to them. */
const NEAR = 3;
const LEFT_BEHIND = 15;
const SHUFFLE = [8, 16];

const teams = new Set();
let api = null;
let core = null;

const randomInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

/** A caught error: the console, and the bots' log too (kofi 01:21: the console's never seen). */
function fail(what, error) {
  console.error(`[cox bots] ${what}`, error);
  note(`  ERROR ${what}: ${String(error?.stack ?? error).split("\n").slice(0, 3).join(" | ")}`);
}

function note(text) {
  require("fs").appendFile(require("path").join(process.cwd(), "logs", "cox-bots.log"), `${new Date().toISOString().slice(11, 19)} ${text}\n`, () => {});
}

function tileOf(entity) {
  const at = entity.getLocation();
  return { x: at.getX(), y: at.getY(), z: at.getZ() };
}

class Team {
  constructor(owner, party, count) {
    this.owner = owner;
    this.party = party;
    this.raid = party.raid;
    this.count = count;
    this.bots = [];
    this.waiting = [];
    this.tick = 0;
  }

  fill() {
    let scyther = false;
    for (const role of TEAMS[this.count]) {
      const isScyther = !scyther && role === "mdps";
      const bot = ToaBots.spawnBot(role, tileOf(this.owner), null, isScyther ? SCYTHER_KIT : null);
      if (!bot) continue;
      if (isScyther) {
        scyther = true;
        bot.__coxScyther = true;
      }
      bot.__coxRole = role;
      // The scyther's switches are the King's own sets (BotKits.TombsOfAmascut ROLE_SETS.scyther).
      bot.__toaRole = isScyther ? "scyther" : role;
      coxKit(bot);
      this.bots.push(bot);
      this.waiting.push(bot);
    }
    note(`${this.owner.getUsername()} entered the chambers with ${this.bots.map((bot) => `${bot.getUsername()} (${bot.__coxScyther ? "scyther" : bot.__coxRole})`).join(", ")}`);
  }

  ownerGone() {
    return this.raid.destroyed || !this.owner.isRegistered?.() || !this.raid.players.has(this.owner);
  }

  process() {
    this.tick++;
    // In after their owner, once each is in the world (and the raid's built).
    if (this.waiting.length && !this.raid.building && this.raid.map && this.raid.players.has(this.owner)) {
      for (const bot of [...this.waiting]) {
        if (!bot.isRegistered?.()) continue;
        this.waiting.splice(this.waiting.indexOf(bot), 1);
        this.raid.enter(bot);
        note(`  ${bot.getUsername()} -> the chambers`);
      }
    }
    if (this.waiting.length) return;
    this.talk();
    // Always a purple for now (kofi 22:14): one bot's, picked once the team's all in.
    const raid = this.raid;
    if (ALWAYS_PURPLE && !raid.forcedLoot && !raid.completed && this.bots.length && this.bots.every((bot) => raid.players.has(bot))) {
      const lucky = pick(this.bots);
      raid.forcedLoot = { player: lucky, unique: true };
      note(`  the purple's ${lucky.getUsername()}'s this raid (forced, for now)`);
    }
    // The Olm's down: the chest, then a purple off to the Grand Exchange.
    if (raid.completed) {
      try {
        this.vault();
      } catch (error) {
        fail("the vault failed", error);
      }
      if (this.ownerGone() && (this.vaultState?.done || this.tick - (this.vaultState?.at ?? this.tick) > 200)) this.disband();
      return;
    }
    if (this.ownerGone() && this.tick > 20) {
      this.disband();
      return;
    }
    const ownerRoom = this.raid.roomAt(this.owner.getLocation());
    for (const bot of this.bots) {
      if (!bot.isRegistered?.() || !this.raid.players.has(bot)) continue;
      if (bot.getHitpoints?.() > 0) Gear.keepRunning(bot, this.tick);
      // Eating and prayer, every tick wherever it is (kofi 22:36: "not eating" - it only ran in the combat rooms).
      if (bot.getHitpoints?.() > 0) {
        try {
          RoomBots.consume(this, bot);
        } catch (error) {
          fail("eating failed", error);
        }
      }
      // Topped up in each new room it's in.
      const roomNow = this.raid.roomAt(bot.getLocation());
      if (roomNow && bot.__coxStockedRoom !== roomNow) {
        bot.__coxStockedRoom = roomNow;
        this.restock(bot);
      }
      // Never pulled off a tightrope or out of the tendrils mid-crossing (kofi 00:28: a bot died crossing the rope).
      if (bot.__coxBalancing || (bot.__coxCrossUntil ?? 0) > this.tick) continue;
      // Into its owner's room the tick they are (kofi: all at once, not one at a time).
      if (ownerRoom && this.raid.roomAt(bot.getLocation()) !== ownerRoom) {
        this.bringTo(bot);
        continue;
      }
      // Tekton (kofi 22:35): lured to the middle, hit from the sides his swings can't reach, the target on a corner.
      if (ownerRoom?.key === "TEKTON") {
        let tekton = false;
        try {
          tekton = TektonBots.tick(this, ownerRoom, bot);
        } catch (error) {
          fail("tekton play failed", error);
        }
        if (tekton) continue;
      }
      // The Great Olm (its own play: the hands, the head, the dodging).
      if (ownerRoom?.key === "OLM") {
        let olm = false;
        try {
          olm = OlmBots.tick(this, ownerRoom, bot);
        } catch (error) {
          fail("olm play failed", error);
        }
        if (olm) continue;
      }
      // The puzzles first (the Ice Demon's braziers, thieving, the tightrope, the crabs), then the room's fight.
      let solving = false;
      try {
        solving = PuzzleBots.tick(this, ownerRoom, bot);
      } catch (error) {
        fail("puzzle play failed", error);
      }
      if (solving) continue;
      let fighting = false;
      try {
        fighting = RoomBots.tick(this, ownerRoom, bot);
      } catch (error) {
        fail("room play failed", error);
      }
      if (!fighting) this.follow(bot);
    }
  }

  /** Its potions back to its kit's, and its brews up to BREWS_PER_ROOM (as far as its free space goes). */
  restock(bot) {
    let added = 0;
    try {
      if (bot.__coxScyther) {
        // The King's potions back to his kit's: every dose taken out, the full ones put back (as far as space goes).
        const inventory = bot.getInventory();
        for (const [name, want] of SCYTHER_POTIONS) {
          const prefix = name.replace(/_4_$/, "");
          for (const dose of [1, 2, 3, 4]) {
            const id = core.ItemIdentifiers[`${prefix}_${dose}_`];
            if (Number.isInteger(id)) inventory.delete(id, 28);
          }
          for (let i = 0; i < want && inventory.getFreeSlots() > 0; i++) {
            inventory.add(new core.Item(core.ItemIdentifiers[name], 1), false);
            added++;
          }
        }
        inventory.refreshItems?.();
        if (added) note(`  ${bot.getUsername()} (scyther): restocked ${added} potions`);
        return;
      }
      added += Gear.restockPotions(bot);
      const inventory = bot.getInventory();
      const ids = [1, 2, 3, 4].map((dose) => core.ItemIdentifiers[`SARADOMIN_BREW_${dose}_`]).filter(Number.isInteger);
      let have = ids.reduce((sum, id) => sum + inventory.getAmount(id), 0);
      while (have < BREWS_PER_ROOM && inventory.getFreeSlots() > 1) {
        inventory.add(new core.Item(core.ItemIdentifiers.SARADOMIN_BREW_4_, 1), false);
        have++;
        added++;
      }
      inventory.refreshItems?.();
    } catch (error) {
      fail("restocking failed", error);
    }
    if (added) note(`  ${bot.getUsername()}: restocked ${added} potions`);
  }

  /** One chat line every few ticks (ToaBots.say: overhead and the chatbox). */
  talk() {
    this.lines ??= [];
    if (!this.lines.length || this.tick < (this.speakAt ?? 0)) return;
    const { bot, text } = this.lines.shift();
    if (bot.isRegistered?.()) ToaBots.say(bot, text);
    this.speakAt = this.tick + Math.max(3, Math.min(8, Math.ceil(text.length / 6)));
  }

  /** The ancient chest (the Olm's chamber, north of where the Olm fell) and the tiles in front of it. */
  chestSpots() {
    const olm = this.raid.rooms.find((room) => room.key === "OLM");
    if (!olm) return null;
    const chest = olm.t(...OLM_CHEST);
    let sizeX = 1;
    let sizeY = 1;
    try {
      const def = core.CacheDefinitions.getObject(30028);
      sizeX = def?.sizeX ?? 1;
      sizeY = def?.sizeY ?? 1;
    } catch (error) {
      // a 1x1 then
    }
    const stands = [];
    for (let i = -1; i <= sizeX; i++) stands.push({ x: chest.getX() + i, y: chest.getY() - 1 });
    for (let i = 0; i < sizeY; i++) stands.push({ x: chest.getX() - 1, y: chest.getY() + i }, { x: chest.getX() + sizeX, y: chest.getY() + i });
    const z = chest.getZ();
    const open = stands.filter((spot) => (core.RegionManager.getClipping(spot.x, spot.y, z, this.raid.map) & 0x1280100) === 0);
    return { chest, stands: open.length ? open : stands };
  }

  /** Runs to its own tile by the chest and waits there, facing it. */
  toChest(bot, spots, index) {
    const stand = spots.stands[index % spots.stands.length];
    const here = bot.getLocation();
    if (here.getX() === stand.x && here.getY() === stand.y) {
      if (!bot.__coxAtChest) {
        bot.__coxAtChest = true;
        if (bot.getCombat().getTarget?.()) bot.getCombat().reset();
        core.PrayerHandler.deactivatePrayers(bot);
        bot.setPositionToFace?.(spots.chest);
        note(`  ${bot.getUsername()}: at the ancient chest - waiting for ${this.owner.getUsername()} first`);
      }
      return;
    }
    if (bot.__coxChestWalk !== `${stand.x},${stand.y}` || !bot.getMovementQueue().isMovings?.()) {
      bot.__coxChestWalk = `${stand.x},${stand.y}`;
      bot.setRunning(true);
      core.PathFinder.calculateWalkRoute(bot, stand.x, stand.y);
    }
  }

  /** The vault, a tick at a time: to the chest, the owner's loot first, each bot's, then a purple to the Grand Exchange. */
  vault() {
    const raid = this.raid;
    const state = (this.vaultState ??= { at: this.tick, queue: null, nextAt: 0, purple: null, done: false, tripAt: null, going: null });
    if (state.done) return;
    if (state.tripAt != null) {
      if (this.tick < state.tripAt) return;
      state.done = true;
      const going = state.going.filter((bot) => bot.isRegistered?.());
      if (!going.includes(state.purple.bot)) return;
      ToaBots.geSplit(this.owner, going, state.purple.bot, state.purple.id, (owner) => !RaidState.raidOf(owner), note);
      note(`  ${state.purple.bot.getUsername()}'s purple: off to the grand exchange to split it ${going.length + 1} ways`);
      return;
    }
    const spots = this.chestSpots();
    if (!spots) return;
    const here = this.bots.filter((bot) => bot.isRegistered?.() && raid.players.has(bot));
    here.forEach((bot, index) => this.toChest(bot, spots, index));
    if (!state.queue) {
      const ownerLoot = Rewards.rewardsOf(raid).get(this.owner.getUsername()) ?? [];
      const ownerDone = ownerLoot.length === 0 || this.tick - state.at >= OWNER_CHEST_WAIT || this.ownerGone();
      const allThere = here.every((bot) => bot.__coxAtChest) || this.tick - state.at >= CHEST_GIVE_UP;
      if (!ownerDone || !allThere) return;
      state.queue = here.slice().sort(() => Math.random() - 0.5);
      state.nextAt = this.tick + randomInt(...LOOT_GAP);
      return;
    }
    if (this.tick < state.nextAt || this.lines.length > 2) return;
    const bot = state.queue.shift();
    if (bot) {
      if (bot.isRegistered?.()) this.lootChest(bot, spots.chest, state);
      state.nextAt = this.tick + randomInt(...LOOT_GAP);
      return;
    }
    // Every bot's looted: with a purple, out of the chambers, then to the Grand Exchange to split it.
    if (!state.purple) {
      state.done = true;
      note("  no purple among the bots - they stay with their owner");
      return;
    }
    const going = here.slice();
    for (const leaver of going) {
      try {
        raid.leave(leaver);
      } catch (error) {
        fail("leaving for the grand exchange failed", error);
      }
    }
    // Off the team: the raid's end won't log them out (the trip does, once it's split).
    this.bots = this.bots.filter((other) => !going.includes(other));
    state.going = going;
    state.tripAt = this.tick + TRIP_AFTER_LEAVING;
  }

  /** A bot's chest: the reach, everything taken, the drop logged, a word on it. */
  lootChest(bot, chest, state) {
    const raid = this.raid;
    bot.setPositionToFace?.(chest);
    bot.performAnimation(new core.Animation(CHEST_ANIMATION));
    const rewards = Rewards.rewardsOf(raid);
    const name = bot.getUsername();
    const loot = (rewards.get(name) ?? []).slice();
    rewards.set(name, []);
    const nameOf = (id) => core.ItemDefinition.forId(id)?.getName?.() ?? `item ${id}`;
    const describe = (entry) => `${entry.amount > 1 ? `${entry.amount} x ` : ""}${nameOf(entry.id)}`;
    const uniqueIds = new Set(Rewards.UNIQUES.map((entry) => entry.id));
    const unique = loot.find((entry) => uniqueIds.has(entry.id));
    const rare = unique ? nameOf(unique.id) : null;
    DROPS.record(name, loot.map(describe), rare);
    note(`  ${name} looted the chest: ${loot.map(describe).join(", ") || "nothing"}${rare ? ` - PURPLE ${rare}` : ""}`);
    if (rare) {
      state.purple = { bot, id: unique.id };
      const item = rare.toLowerCase();
      this.lines.push({ bot, text: pick(VAULT_LINES.purple).replace(/\{item\}/g, item) });
      for (const other of this.bots.filter((b) => b !== bot).sort(() => Math.random() - 0.5).slice(0, 3)) {
        this.lines.push({ bot: other, text: pick(VAULT_LINES.gz).replace(/\{name\}/g, name).replace(/\{item\}/g, item) });
      }
    } else if (Math.random() < 0.4) {
      this.lines.push({ bot, text: pick(VAULT_LINES.plain) });
    }
  }

  /** Straight to a free tile beside its owner (or their own tile). */
  bringTo(bot) {
    const owner = tileOf(this.owner);
    // Open floor on the raid's map (CoxMap.landing's test).
    const free = (x, y) => (core.RegionManager.getClipping(x, y, owner.z, this.raid.map) & 0x1280100) === 0;
    const spots = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]].filter(([dx, dy]) => free(owner.x + dx, owner.y + dy));
    const [dx, dy] = spots.length ? spots[randomInt(0, spots.length - 1)] : [0, 0];
    const to = this.owner.getLocation().clone();
    bot.getCombat?.().reset?.();
    bot.moveTo(this.owner.getLocation().clone().add(dx, dy));
    bot.__coxSpot = null;
    note(`  ${bot.getUsername()} -> ${this.raid.roomAt(to)?.key ?? "the owner"} with ${this.owner.getUsername()}`);
  }

  /** Near its owner: a spot 1-NEAR off them, now and then a new one; straight to them if it's been left behind. */
  follow(bot) {
    const owner = tileOf(this.owner);
    const here = tileOf(bot);
    if (here.z !== owner.z || Math.max(Math.abs(here.x - owner.x), Math.abs(here.y - owner.y)) > LEFT_BEHIND) {
      bot.moveTo(this.owner.getLocation().clone());
      bot.__coxSpot = null;
      return;
    }
    const spot = bot.__coxSpot;
    const stale = !spot || this.tick >= spot.until || Math.max(Math.abs(spot.x - owner.x), Math.abs(spot.y - owner.y)) > NEAR;
    if (stale) {
      for (let tries = 0; tries < 12; tries++) {
        const x = owner.x + randomInt(-NEAR, NEAR);
        const y = owner.y + randomInt(-NEAR, NEAR);
        if (x === owner.x && y === owner.y) continue;
        bot.__coxSpot = { x, y, until: this.tick + randomInt(...SHUFFLE) };
        break;
      }
    }
    const target = bot.__coxSpot;
    if (target && (here.x !== target.x || here.y !== target.y) && !bot.getMovementQueue().isMovings?.()) {
      bot.setRunning(true);
      core.PathFinder.calculateWalkRoute(bot, target.x, target.y);
    }
  }

  disband() {
    teams.delete(this);
    for (const bot of [...this.bots, ...this.waiting]) {
      try {
        if (this.raid.players.has(bot)) this.raid.leave(bot, { logout: true });
      } catch (error) {
        fail("leaving the raid failed", error);
      }
      ToaBots.logout(bot);
    }
    note(`  team gone (${this.owner.getUsername()} left the chambers)`);
    this.bots = [];
    this.waiting = [];
  }
}

/**
 * The raid's kit on top of the Tombs' (claude/cox-bots-plan.md): a dragon pickaxe (the Guardians), a dragon axe and a
 * tinderbox (the Ice Demon's kindling and braziers), a hammer (smashing crabs) - in place of what the chambers never
 * use (the Book of the Dead, the blowpipe, the Zaryte crossbow), with room kept for kindling and grubs.
 */
const COX_TOOLS = ["DRAGON_PICKAXE", "DRAGON_AXE", "TINDERBOX", "HAMMER"];
// The scyther's full King kit: the Theatre-only pieces go first (the Obligator, the salve, Verzik's dagger, the Kodai).
const SET_ASIDE = ["BOOK_OF_THE_DEAD", "TOXIC_BLOWPIPE", "ZARYTE_CROSSBOW", "OBLIGATOR", "SALVE_AMULET_EI_",
  "DRAGON_DAGGER_P_PLUS_PLUS_", "KODAI_WAND", "BANDOS_GODSWORD", "DRAGON_CLAWS"];
const KEEP_FREE = 2;
function coxKit(bot) {
  const inventory = bot.getInventory();
  const ids = core.ItemIdentifiers;
  for (const name of SET_ASIDE) {
    if (inventory.getFreeSlots() >= COX_TOOLS.length + KEEP_FREE) break;
    if (Number.isInteger(ids[name]) && inventory.contains(ids[name])) inventory.delete(ids[name], 1);
  }
  const added = [];
  for (const name of COX_TOOLS) {
    if (!Number.isInteger(ids[name]) || inventory.getFreeSlots() <= 0) continue;
    inventory.add(new core.Item(ids[name], 1), false);
    added.push(name.toLowerCase());
  }
  inventory.refreshItems?.();
  note(`  ${bot.getUsername()} kit: ${added.join(", ")} (${inventory.getFreeSlots()} slots free)`);
}

/** Into the chambers with `count` bots: a party of their own, its raid, the owner in, then the bots. */
function enterWithBots(player, count) {
  if (!READY.has(count)) {
    Shared.statement(player, `The ${count} bot raid is under construction - only 5 bots for now.`);
    return;
  }
  for (const team of teams) {
    if (team.owner === player) {
      Shared.statement(player, "You already have a bot team in the chambers.");
      return;
    }
  }
  // A party of their own (no chat-channel): keyed to them, its raid fresh.
  const party = Parties.create(player, { key: `bots:${player.getUsername().toLowerCase()}` });
  party.preferredSize = count + 1;
  party.raid = new Raid(party);
  party.raid.enter(player);
  const team = new Team(player, party, count);
  team.fill();
  teams.add(team);
}

/** At the entrance (after the warning): with bots, how many, or in as normal (Lobby.enterChambers). */
function askBots(player, normal) {
  Shared.options(player, "Raid with bots?",
    "Join with bots", () => Shared.options(player, "How many bots?",
      "5 bots", () => enterWithBots(player, 5),
      "3 bots (under construction)", () => enterWithBots(player, 3),
      "2 bots (under construction)", () => enterWithBots(player, 2)),
    "Enter normally", normal,
    "Cancel.", () => {});
}

function processTeams() {
  for (const team of [...teams]) {
    try {
      team.process();
    } catch (error) {
      fail("team tick failed", error);
    }
  }
}

function register(pluginApi) {
  api = pluginApi;
  core = pluginApi.core;
  RoomBots.init(core, note);
  PuzzleBots.init(core, note);
  OlmBots.init(core, note);
  TektonBots.init(core, note);
  // An ::invis developer is never attacked in the chambers, retaliation included (kofi 22:01).
  require("./RaidState.ChambersOfXeric").onRaidArea("canAttack", (event) => {
    if (event.attacker?.isNpc?.() && event.target?.isPlayer?.() && event.target.getAsPlayer().getAttribute?.("admin:invisible") === true) {
      event.allow = false;
      try {
        event.attacker.getCombat().reset();
      } catch (error) {
        // nothing to reset
      }
    }
  });
  const task = new core.Task(1);
  task.execute = processTeams;
  core.TaskManager.submit(task);
}

module.exports = register;
Object.assign(module.exports, { askBots, enterWithBots, teams, Team });
