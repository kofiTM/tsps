"use strict";

/**
 * Server custom (not OSRS): a bot team in the Tombs of Amascut, carried over from the Theatre of Blood's
 * (tob/Bots.TheatreOfBlood.js, docs/tob-bots.md). Who they are, their names, memory and chat are the shared
 * boss bots' (bossbots/); their gear is ToA's own best in slot (BotKits.TombsOfAmascut.js): two melee, a
 * ranger and a mage at 4, each carrying all three styles.
 *
 * Stage 1 (kofi, 2026-11-06): getting the bots into the raid.
 * - The lobby's entrance with no party: "Join with bots" -> "How many bots?" -> "4 bots" -> "Do you want to
 *   be the tank?" -> in (Lobby.TombsOfAmascut.js chooseBots, the same prompt as the Theatre's).
 * - A party of your own is made, the raid begins, you enter the Nexus (MAIN_HALL) and four bots follow you
 *   in a tick or two apart, one per role (BotKits.TombsOfAmascut TEAMS[4]).
 * - They follow you room to room (a few ticks after you go). In a room (kofi: unlike the Theatre's, who run on to
 *   the next barrier) they gather round you - each its own spot 1-3 tiles off, never stacked - follow you as you
 *   walk, and shuffle about while you stand, chatting: the tombs' own talk and arguments (Chat.TombsOfAmascut)
 *   and the shared life chat, never a word of the Theatre or Nex. Quiet once a fight starts.
 * - Gone with their owner: a logout, leaving or abandoning the raid, or the raid's end.
 * - The bosses' hitpoints scale with them in the team (Raid.original), as the Theatre's raid size does.
 *
 * Boss-by-boss positioning and fighting come next, a boss at a time (kofi). Nothing here touches the
 * Nex or Theatre bots.
 */

const Shared = require("./Shared.TombsOfAmascut");
const Raid = require("./RaidState.TombsOfAmascut");
const Parties = require("./Parties.TombsOfAmascut");
const Invocations = require("./Invocations.TombsOfAmascut");
const Kits = require("./BotKits.TombsOfAmascut");
const Chat = require("./Chat.TombsOfAmascut");
// Each path's own play, room by room (kofi: boss by boss); a room without one leaves them gathering round their owner.
const CrondisBots = require("./CrondisBots.TombsOfAmascut");
const HetBots = require("./HetBots.TombsOfAmascut");
/** The Het puzzle play: off till its solver's finished (kofi 22:57 - it was too slow and found no plans yet). */
const HET_BOTS_ON = true;
/** Akkha, Het's boss (kofi 23:37). */
const AkkhaBots = require("./AkkhaBots.TombsOfAmascut");
/** The Path of Scabaras: its puzzles and Kephri (kofi 07:44). */
const ScabarasBots = require("./ScabarasBots.TombsOfAmascut");
/** The Path of Apmeken: its baboon puzzle and Ba-Ba (kofi 08:17). */
const ApmekenBots = require("./ApmekenBots.TombsOfAmascut");
/** The Wardens: all three phases (kofi 08:49). */
const WardensBots = require("./WardensBots.TombsOfAmascut");
const Gear = require("./Gear.TombsOfAmascut");
/** Each path's first room (Shared PATHS): walking into one tops their potions back up (kofi). */
const PATH_FIRST_ROOMS = new Set((Shared.PATHS ?? []).map((path) => path.first));
const PATH_KEYS = new Set((Shared.PATHS ?? []).map((path) => path.key));
const Roster = require("../../bosses/bossbots/Roster.BossBots");
const Kit = require("../../bosses/bossbots/Kit.BossBots");
const Memory = require("../../bosses/bossbots/Memory.BossBots");
/** The vault (kofi 09:10): each bot's chest after its owner's, the drop logged, a purple sold and split (as Nex and the Theatre). */
const Split = require("../tob/Split.TheatreOfBlood");
const Rewards = require("./Loot.TombsOfAmascut");
const Chatter = require("../../bosses/bossbots/Chatter.BossBots");
// The dry and lucky lines are every boss's, each personality's own (filtered of the Theatre and Nex here).
const { TALK } = require("../../bosses/nex/Talk.Nex");
const { createBotPlayer } = require("../../bots/behaviours/spawn/PlayerFactory.PlayerBots");
const { ATTR_SKIP_PERSISTENCE } = require("../../bots/runtime/PersistenceConstants.PlayerBots");

const BOT_ATTRIBUTE = "toa:bot";
const TEAM_BOT_FLAG = "__toaTeamBot";
const RIGOUR_UNLOCKED_ATTRIBUTE = "prayer:rigour-unlocked";
const AUGURY_UNLOCKED_ATTRIBUTE = "prayer:augury-unlocked";
const ZEAL_UNLOCKED_ATTRIBUTE = "prayer:zeal-unlocked";
const RUNE_POUCH_ATTRIBUTE = "rune-pouch:runes";
const QUIVER_ATTRIBUTE = "dizanas-quiver";
const LEVEL_99_EXPERIENCE = 13034431;

/** The rune pouch by spellbook (as the Theatre's bots carry). */
const POUCHES = {
  ARCEUUS: [["BLOOD_RUNE", 2000], ["FIRE_RUNE", 4000], ["COSMIC_RUNE", 400]],
  LUNAR: [["ASTRAL_RUNE", 1000], ["DEATH_RUNE", 1000], ["EARTH_RUNE", 4000]],
  ANCIENT: [["WATER_RUNE", 8000], ["BLOOD_RUNE", 4000], ["DEATH_RUNE", 4000]],
};
const STACKABLE = new Set(["BLACK_CHINCHOMPA", "DRAGON_ARROW"]);

/**
 * The Theatre's timings (kofi: "the same timings as tob"): into the raid, the whole team with its owner as they
 * arrive (the Theatre spawns them at the entrance on its owner's arrival, all at once) - here as soon as each has
 * logged in, ENTRY_DELAY after. Into the next room, each on its own a few ticks after its owner, as the
 * Theatre's PASSAGE_DELAY.
 */
const ENTRY_DELAY = [0, 0];
// ToA: all in with the owner on the same tick (kofi 00:09: "instantly follow in ... not one at a time like tob").
const PASSAGE_DELAY = [0, 0];
/** How far round its owner a bot keeps (Chebyshev tiles): its spot is 1-3 tiles from them, never on them. */
const RING = [1, 3];
/** Its spot further than this from the owner (they walked off): it picks a new one by them and follows. */
const DRIFT = 3;
/** While the owner stands still, each bot shuffles to another spot round them every so often (never on one tile). */
const SHUFFLE = [6, 14];
/** Tries at a free spot before settling for any walkable one. */
const SPOT_TRIES = 24;
/** A move this far is the owner's fade into a room (not a walk), for their landing tile. */
const LANDING_JUMP = 10;

/** The drop memory and chat memory shared with every boss's bots (dry and lucky count every boss together). */
const BOSS_KEY = "toa";
const DROPS = Memory.dropBook(BOSS_KEY);
/** Ticks between conversations, the first after FIRST_CHAT (as the Theatre's CHAT_GAP). */
const CHAT_GAP = [25, 45];
const FIRST_CHAT = [8, 14];
/** How often it's the tombs' own talk (Chat.TombsOfAmascut) rather than the shared life chat. */
const TOA_TALK_CHANCE = 0.6;
/** How often a dry or lucky one moans or brags instead. */
const DRY_TALK_CHANCE = 0.25;

/** Each raid's bot team, by raid. */
const teams = new Map();
/** Bots off to the Grand Exchange to sell a purple and split it (Split.GeTrip), after the raid's team is gone. */
const trips = new Set();

/**
 * The vault (kofi 09:10). Always a purple for now (kofi: "always have 1 purple for now and we will fix it later"): one
 * of the bots, picked at random, gets it (Loot rollRaidLoot's forcedLoot). Its owner opens their chest first; then the
 * bots, one by one, VAULT_GAP apart - the purple's finder opening Osmumten's sarcophagus (its reveal takes REVEAL_WAIT).
 * Every chest's loot goes in the drop book (DROPS, shared with every boss's bots). A purple is then sold at the Grand
 * Exchange and split with the owner and every bot (Split.GeTrip, as Nex and the Theatre).
 */
const ALWAYS_PURPLE = true;
const VAULT_START = [3, 6];
const VAULT_GAP = [2, 4];
const REVEAL_WAIT = 10;
/** Ticks after the owner's in the vault before the bots open theirs if the owner hasn't touched their chest. */
const OWNER_CHEST_WAIT = 25;
/**
 * Each party slot's chest in the vault (Rewards SLOT_CHESTS order, positions from the cache map: 2x2, the west row
 * facing east, the east row facing west), and the tile in front of it a bot stands on (kofi: "copy how tob is done" -
 * each runs to its own chest, waits there, and opens it with the reach). The sarcophagus' finder stands at its north side.
 */
const VAULT_CHESTS = [
  { x: 3686, y: 5145 }, { x: 3673, y: 5145 }, { x: 3686, y: 5142 }, { x: 3673, y: 5142 },
  { x: 3686, y: 5148 }, { x: 3673, y: 5148 }, { x: 3686, y: 5139 }, { x: 3673, y: 5139 },
].map((chest) => ({ ...chest, front: { x: chest.x < 3680 ? chest.x + 2 : chest.x - 1, y: chest.y } }));
const SARCOPHAGUS_FRONT = { x: 3680, y: 5142 };
const SARCOPHAGUS_FACE = { x: 3680, y: 5140 };
/** The reach a player opens a chest with (the Theatre's CHEST_ANIMATION); ticks a bot tries to reach its spot before it opens anyway. */
const CHEST_ANIMATION = 832;
const CHEST_GIVE_UP = 15;
const VAULT_LINES = {
  mine: ["it's mine!!", "MINE!!! the sarcophagus is glowing for me", "wait that's mine. IT'S MINE!!", "omg it's mine"],
  purple: ["PURPLE!!! {item}!", "NO WAY. {item}!", "omg {item} lets gooo", "purple!! {item}!!", "{item}! finally!!", "i'm shaking. {item}"],
  gz: ["gz {name}!! {item}", "huge gz {name}", "{name} with the purple! gz", "gz on the {item} {name}", "WOW {name} gz", "gz gz gz {name}"],
  plain: ["no purple for me", "commons again", "rng said no", "not purple but i'll take it", "nothing special, gg though", "some runes lol"],
};

let api = null;
let core = null;

const randomInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const chance = (p) => Math.random() < p;
const reach = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const tileKey = (tile) => `${tile.x},${tile.y},${tile.z}`;

/** A bot's personality's voice (Roster.BossBots), as the Theatre's bots have. */
function personaOf(player) {
  return Roster.voiceOf(Roster.BOT_PERSONAS[player.getUsername()] ?? "chill");
}

/** Says `text` aloud (Kit.BossBots: overhead and the chatbox), logged. */
function say(player, text) {
  note(`  CHAT ${player.getUsername()}: ${Kit.speak(player, text)}`);
}

function note(text) {
  if (process.env.TOA_BOTS_LOG === "0") return;
  require("fs").appendFile(require("path").join(process.cwd(), "logs", "toa-bots.log"), `${new Date().toISOString().slice(11, 19)} ${text}\n`, () => {});
}

function isBot(player) {
  return player?.getAttribute?.(BOT_ATTRIBUTE) === true;
}

function item(name) {
  const id = core.ItemIdentifiers[name];
  if (!Number.isInteger(id)) throw new Error(`[toa bots] no item ${name}`);
  return id;
}

function tileOf(player) {
  const at = player.getLocation();
  return { x: at.getX(), y: at.getY(), z: at.getZ() };
}

// ------------------------------------------------------------------ the team

class Team {
  constructor(raid, owner) {
    this.raid = raid;
    this.owner = owner;
    this.bots = [];
    /** Every bot this team ever spawned, so each is logged out with the team, whatever became of it. */
    this.spawned = [];
    this.tick = 0;
    /** Bots waiting to follow their owner into a room: bot -> { key, at }. */
    this.pending = new Map();
    /** Each bot's spot round its owner and when it next shuffles: bot -> { tile, shuffleAt }. */
    this.spots = new Map();
    /** Queued chat lines ({ bot, text }), one at a time (speak). */
    this.lines = [];
    this.nextChat = randomInt(...FIRST_CHAT);
    this.speakAt = 0;
  }

  /** `count` bots, one per role (BotKits TEAMS), each in a tick or two after the owner. */
  fill(count) {
    const roles = Kits.TEAMS[count] ?? Kits.TEAMS[4];
    for (const role of roles) {
      const player = spawnBot(role, tileOf(this.owner));
      if (!player) continue;
      player[TEAM_BOT_FLAG] = true;
      player.__toaRole = role;
      this.bots.push(player);
      this.spawned.push(player);
      this.raid.add(player);
      // In the party's list and overlay, and counted in the bosses' scaling (as the Theatre's raid size).
      this.raid.lobby.addPlayer?.(player);
      this.raid.original.add(player.getUsername());
      // In with the owner once it's logged in (process: a new bot is only in the world a tick on).
      this.pending.set(player, { key: "MAIN_HALL", at: null, entry: true });
    }
    this.raid.refreshHudNames?.();
    note(`${this.owner.getUsername()} entered the tombs: ${this.bots.map((bot) => `${bot.getUsername()} (${bot.__toaRole})`).join(", ")}; team ${this.raid.original.size}`);
  }

  ownerGone() {
    const raid = this.raid;
    return raid.over || !this.owner.isRegistered?.() || !raid.players.includes(this.owner);
  }

  process() {
    this.tick++;
    if (this.ownerGone()) {
      this.disband();
      return;
    }
    const raid = this.raid;
    // Read once a tick, so a shuffle never starts while the owner walks.
    this.ownerMoving();
    const ownerRoom = raid.member(this.owner).roomKey;
    const ownerRoomObj = raid.roomFor(this.owner);
    // Where the owner came out in a room: the room changes on the raid a moment before the fade moves them, so it's
    // the first tile they're on after the jump (more than LANDING_JUMP from where they were when it changed).
    if (ownerRoom !== this.ownerLandingRoom) {
      this.ownerLandingRoom = ownerRoom;
      this.ownerLanding = null;
      this.ownerLeftFrom = tileOf(this.owner);
    }
    if (ownerRoom && !this.ownerLanding && this.ownerLeftFrom) {
      const now = tileOf(this.owner);
      if (now.z !== this.ownerLeftFrom.z || reach(now, this.ownerLeftFrom) > LANDING_JUMP) this.ownerLanding = now;
    }
    // Always a purple for now (kofi 09:10): one bot's, picked once its team's all in the raid.
    if (ALWAYS_PURPLE && !raid.forcedLoot && !raid.lootRolled && this.bots.length && this.bots.every((bot) => raid.players.includes(bot))) {
      const lucky = pick(this.bots);
      raid.forcedLoot = { player: lucky, unique: true };
      note(`  the purple's ${lucky.getUsername()}'s this raid (forced, for now)`);
    }
    if (ownerRoom === "REWARD" && ownerRoomObj) this.vault(ownerRoomObj);
    if (ownerRoomObj) {
      CrondisBots.teamTick(this, ownerRoomObj);
      if (HET_BOTS_ON) try {
        HetBots.teamTick(this, ownerRoomObj);
      } catch (error) {
        console.error("[toa bots] het team tick failed", error);
      }
      try {
        AkkhaBots.teamTick(this, ownerRoomObj);
      } catch (error) {
        console.error("[toa bots] akkha team tick failed", error);
      }
      try {
        ScabarasBots.teamTick(this, ownerRoomObj);
      } catch (error) {
        console.error("[toa bots] scabaras team tick failed", error);
      }
      try {
        ApmekenBots.teamTick(this, ownerRoomObj);
      } catch (error) {
        console.error("[toa bots] apmeken team tick failed", error);
      }
      try {
        WardensBots.teamTick(this, ownerRoomObj);
      } catch (error) {
        console.error("[toa bots] wardens team tick failed", error);
      }
    }
    for (const bot of [...this.bots]) {
      // A new bot is only in the world a tick after it's made (the add queue): wait for it, never drop it then
      // (the bug that left the team standing in the lobby, kofi 21:30). Gone once it was in: off the team.
      const registered = bot.isRegistered?.() === true;
      if (registered) bot.__toaSeen = true;
      if ((!registered && bot.__toaSeen) || !raid.players.includes(bot)) {
        this.bots.splice(this.bots.indexOf(bot), 1);
        this.pending.delete(bot);
        this.spots.delete(bot);
        continue;
      }
      if (!registered) continue;
      // Running at all times (kofi), its extended stamina when low.
      if (bot.getHitpoints?.() > 0 && Gear.keepRunning(bot, this.tick)) note(`  ${bot.getUsername()}: a dose of extended stamina (run energy low)`);
      const botRoom = raid.member(bot).roomKey;
      const waiting = this.pending.get(bot);
      if (waiting) {
        // In now: its time to come in starts (with the owner, ENTRY_DELAY).
        if (waiting.at === null) waiting.at = this.tick + randomInt(...ENTRY_DELAY);
        // The owner went on again while it waited: follow them there instead.
        if (ownerRoom && waiting.key !== ownerRoom) waiting.key = ownerRoom;
        if (this.tick < waiting.at) continue;
        // Back to the Nexus with the owner still fading in: a tick more, so it lands on their tile (not the spawn).
        if (waiting.key === "MAIN_HALL" && !waiting.entry && !this.ownerLanding && (waiting.held = (waiting.held ?? 0) + 1) <= 6) {
          waiting.at = this.tick + 1;
          continue;
        }
        this.pending.delete(bot);
        if (botRoom !== waiting.key) this.enter(bot, waiting.key);
        continue;
      }
      if (!ownerRoom) continue;
      if (botRoom !== ownerRoom) {
        // After its owner into the next room, a few ticks apart (the Theatre's PASSAGE_DELAY).
        this.pending.set(bot, { key: ownerRoom, at: this.tick + randomInt(...PASSAGE_DELAY) });
        this.spots.delete(bot);
        continue;
      }
      // The vault: each to its own chest (the purple's finder to the sarcophagus first) and held there.
      if (ownerRoom === "REWARD" && ownerRoomObj && this.toChest(bot)) continue;
      // The path's own play when there is one (crossing, the puzzle, the boss); otherwise round its owner.
      let played = false;
      try {
        played = CrondisBots.tick(this, ownerRoomObj, bot);
      } catch (error) {
        console.error("[toa bots] crondis play failed", error);
      }
      if (!played && HET_BOTS_ON) {
        try {
          played = HetBots.tick(this, ownerRoomObj, bot);
        } catch (error) {
          console.error("[toa bots] het play failed", error);
        }
      }
      if (!played) {
        try {
          played = AkkhaBots.tick(this, ownerRoomObj, bot);
        } catch (error) {
          console.error("[toa bots] akkha play failed", error);
        }
      }
      if (!played) {
        try {
          played = ScabarasBots.tick(this, ownerRoomObj, bot);
        } catch (error) {
          console.error("[toa bots] scabaras play failed", error);
        }
      }
      if (!played) {
        try {
          played = ApmekenBots.tick(this, ownerRoomObj, bot);
        } catch (error) {
          console.error("[toa bots] apmeken play failed", error);
        }
      }
      if (!played) {
        try {
          played = WardensBots.tick(this, ownerRoomObj, bot);
        } catch (error) {
          console.error("[toa bots] wardens play failed", error);
        }
      }
      if (played) {
        this.spots.delete(bot);
        continue;
      }
      this.gather(bot);
    }
    this.chatter();
    this.speak();
  }

  // ---------------------------------------------------------------- round the owner

  /**
   * Pre-fight (kofi): each bot keeps a spot of its own 1-3 tiles round its owner, never on them or on another
   * bot's spot. The owner walks off (its spot more than DRIFT from them): a new spot by them, and it follows.
   * The owner stands still: now and then it shuffles to another spot round them, as players do waiting.
   */
  gather(bot) {
    if (bot.getHitpoints?.() <= 0) return;
    const owner = tileOf(this.owner);
    const at = tileOf(bot);
    if (at.z !== owner.z) return;
    const spot = this.spots.get(bot);
    const drifted = !spot || spot.tile.z !== owner.z || reach(spot.tile, owner) > DRIFT;
    const shuffle = spot && this.tick >= spot.shuffleAt && !this.ownerMoving();
    if (!drifted && !shuffle) {
      // On its way, or there: keep at it. Off its spot and standing (a blocked step): go again.
      if ((at.x !== spot.tile.x || at.y !== spot.tile.y) && !bot.getMovementQueue().isMovings?.()) this.walk(bot, spot.tile);
      return;
    }
    const tile = this.freeSpot(bot, owner);
    if (!tile) return;
    this.spots.set(bot, { tile, shuffleAt: this.tick + randomInt(...SHUFFLE) });
    this.walk(bot, tile);
  }

  /** The owner moved since last tick (bots don't shuffle while they walk: they follow). */
  ownerMoving() {
    const now = tileKey(tileOf(this.owner));
    const moving = this.lastOwnerTile !== undefined && this.lastOwnerTile !== now;
    if (this.lastOwnerTick !== this.tick) {
      this.lastOwnerTick = this.tick;
      this.lastOwnerMoving = moving || this.owner.getMovementQueue?.().isMovings?.() === true;
      this.lastOwnerTile = now;
    }
    return this.lastOwnerMoving;
  }

  /** A walkable tile 1-3 from the owner that nobody's on or heading for, nearest the bot's side of them first. */
  freeSpot(bot, owner) {
    const taken = new Set([tileKey(owner)]);
    for (const [other, spot] of this.spots) if (other !== bot) taken.add(tileKey(spot.tile));
    for (const other of this.bots) if (other !== bot) taken.add(tileKey(tileOf(other)));
    const area = this.raid.area;
    const walkable = (tile) => !Shared.floorFree || Shared.floorFree(area, tile);
    let fallback = null;
    for (let i = 0; i < SPOT_TRIES; i++) {
      const range = randomInt(...RING);
      const tile = { x: owner.x + randomInt(-range, range), y: owner.y + randomInt(-range, range), z: owner.z };
      if (reach(tile, owner) < RING[0]) continue;
      if (!walkable(tile)) continue;
      if (!taken.has(tileKey(tile))) return tile;
      fallback = fallback ?? tile;
    }
    return fallback;
  }

  walk(bot, tile) {
    const at = tileOf(bot);
    if (at.x === tile.x && at.y === tile.y) return;
    core.PathFinder.calculateWalkRoute(bot, tile.x, tile.y);
  }

  // ---------------------------------------------------------------- pre-chat

  /** In a fight (the owner's room started): no new talk, and what's queued is dropped. */
  fighting() {
    const room = this.raid.roomFor?.(this.owner) ?? this.raid.room;
    return room?.key !== "MAIN_HALL" && room?.isStarted?.() === true;
  }

  /**
   * Now and then out of a fight (kofi: pre-chat, walking about with their owner): the tombs' own talk and
   * arguments (Chat.TombsOfAmascut), the shared life chat (Chatter.BossBots), or a dry one moaning / a lucky one
   * bragging. Nothing of the Theatre or Nex is ever said (Chat.allowed).
   */
  chatter() {
    if (this.fighting()) {
      this.lines = [];
      return;
    }
    if (this.tick < this.nextChat || this.lines.length) return;
    const here = this.bots.filter((bot) => bot.isRegistered?.() && bot.getHitpoints?.() > 0 && !this.pending.has(bot));
    this.nextChat = this.tick + randomInt(...CHAT_GAP);
    if (here.length < 2) return;
    const starter = pick(here);
    const others = here.filter((bot) => bot !== starter).sort(() => Math.random() - 0.5);
    const owner = this.owner.getUsername();
    const queue = (bot, text) => {
      if (Chat.allowed(text)) this.lines.push({ bot, text });
    };
    if (chance(DRY_TALK_CHANCE) && this.dryOrLucky(here, others, queue, owner)) return;
    if (chance(TOA_TALK_CHANCE)) {
      const lines = Chat.conversation(others.length, owner);
      if (lines) {
        for (const { who, text } of lines) queue(who < 0 ? starter : others[who], text);
        return;
      }
    }
    // The shared life chat, worded for the tombs; a conversation that names the Theatre or Nex anywhere is
    // dropped whole (half a conversation makes no sense) and another tried.
    for (let tries = 0; tries < 4; tries++) {
      const lines = Chatter.conversation("pre", personaOf(starter), others.map(personaOf), BOSS_KEY, { noLoot: true });
      if (!lines?.length || !lines.every((line) => Chat.allowed(line.text))) continue;
      for (const { who, text } of lines) queue(who < 0 ? starter : others[who], text);
      return;
    }
  }

  /** A dry streak moaned about, or a lucky one bragged (every boss counts), a mate answering. */
  dryOrLucky(here, others, queue, owner) {
    const dry = here.filter((bot) => DROPS.dryFor(bot.getUsername()) > 0);
    const lucky = here.filter((bot) => DROPS.luckyFor(bot.getUsername()) > 0);
    if (!dry.length && !lucky.length) return false;
    const moaner = dry.length && (!lucky.length || chance(0.5)) ? pick(dry) : pick(lucky);
    const kind = dry.includes(moaner) ? "dry" : "lucky";
    const name = moaner.getUsername();
    const list = (TALK[personaOf(moaner)]?.[kind] ?? []).filter(Chat.allowed);
    if (!list.length) return false;
    const rare = Memory.lastRare(name);
    queue(moaner, pick(list).replace(/\{kc\}/g, String(DROPS.dryFor(name))).replace(/\{since\}/g, String(DROPS.luckyFor(name)))
      .replace(/\{rare\}/g, (rare.rare ?? "a unique").toLowerCase()).replace(/\{last\}/g, "nothing").replace(/\{owner\}/g, owner));
    DROPS.told(name, kind);
    const mate = here.find((bot) => bot !== moaner);
    const answers = (TALK[mate ? personaOf(mate) : ""]?.reply?.[kind] ?? []).filter(Chat.allowed);
    if (mate && answers.length) queue(mate, pick(answers));
    return true;
  }

  /** The queued lines, one at a time, each after as long as it takes to type (as the Theatre's). */
  speak() {
    const next = this.lines[0];
    if (!next || this.tick < this.speakAt) return;
    this.lines.shift();
    if (next.bot.isRegistered?.()) say(next.bot, next.text);
    this.speakAt = this.tick + Math.max(3, Math.min(10, Math.ceil(next.text.length / 6)));
  }

  /** The owner's in ::invis (the admin plugin answers, as for the Theatre's bots). */
  ownerInvisible() {
    const query = { player: this.owner, invisible: false };
    api.emitCustomEvent("admin:is-invisible", query);
    return query.invisible === true;
  }

  /**
   * Back in the Nexus (kofi 22:24: off a path they came in at its normal spawn): on their owner's own landing tile
   * - where the owner came out - then straight off it to their spots round them (gather: never on the owner).
   */
  besideOwner(bot, key) {
    if (key !== "MAIN_HALL" || this.raid.member(this.owner).roomKey !== key) return null;
    // Not seen landing yet (still fading): where they are now, if they're already in the Nexus's part of the map.
    const landing = this.ownerLanding ?? (reach(tileOf(this.owner), this.ownerLeftFrom ?? tileOf(this.owner)) > LANDING_JUMP ? tileOf(this.owner) : null);
    return landing ? Shared.loc(landing) : null;
  }

  enter(bot, key) {
    try {
      const destination = this.besideOwner(bot, key);
      if (this.raid.enterRoom(bot, key, { leaderOnly: false, destination })) {
        // On the owner's tile: no spot yet, so gather picks one 1-3 off them and walks it there at once.
        if (destination) this.spots.delete(bot);
        note(`  ${bot.getUsername()} -> ${key}`);
        // Into a new path: potions topped up to its kit's (kofi), as the owner comes in.
        // Once a path, on whichever of its rooms it comes into first (a boss skip lands it straight in the boss room).
        const path = PATH_KEYS.has(key.split("_")[0]) ? key.split("_")[0] : null;
        if (path && bot.__toaStockedPath !== path) {
          bot.__toaStockedPath = path;
          note(`  ${bot.getUsername()} restocked ${Gear.restockPotions(bot)} potions for the path`);
        }
      }
    } catch (error) {
      console.error("[toa bots] couldn't follow into", key, error);
    }
  }

  /** Where a bot stands in the vault: in front of the sarcophagus while it's still sealed for it, else its own chest. */
  vaultSpot(bot) {
    const raid = this.raid;
    if (raid.sarcophagusOwner === bot && Rewards.sealedUnique(bot) !== -1) return { stand: SARCOPHAGUS_FRONT, face: SARCOPHAGUS_FACE, what: "the sarcophagus" };
    const chest = VAULT_CHESTS[raid.chestSlots?.get(bot)];
    if (!chest) return null;
    return { stand: chest.front, face: chest, what: `my chest at ${chest.x},${chest.y}` };
  }

  /** Runs to its vault spot and stands there facing it (true: held for the vault, nothing else moves it). */
  toChest(bot) {
    const spot = this.vaultSpot(bot);
    if (!spot) return false;
    const here = tileOf(bot);
    const key = `${spot.stand.x},${spot.stand.y}`;
    if (bot.__toaVaultKey !== key) {
      bot.__toaVaultKey = key;
      bot.__toaVaultSince = this.tick;
      bot.__toaAtChest = false;
      note(`  ${bot.getUsername()}: to ${spot.what}`);
    }
    if (here.x === spot.stand.x && here.y === spot.stand.y) {
      if (!bot.__toaAtChest) {
        bot.__toaAtChest = true;
        bot.getCombat?.().reset?.();
        bot.setPositionToFace?.(Shared.loc({ x: spot.face.x, y: spot.face.y, z: here.z }));
        note(`  ${bot.getUsername()}: at ${spot.what} - waiting for ${this.owner.getUsername()} first`);
      }
      return true;
    }
    // Blocked a while (a teammate on it): it opens from where it stands.
    if (this.tick - bot.__toaVaultSince >= CHEST_GIVE_UP) {
      bot.__toaAtChest = true;
      return true;
    }
    if (!bot.getMovementQueue().isMovings?.() || bot.__toaVaultWalk !== key) {
      bot.__toaVaultWalk = key;
      bot.setRunning(true);
      core.PathFinder.calculateWalkRoute(bot, spot.stand.x, spot.stand.y);
    }
    return true;
  }

  /** The reach into its chest (or the sarcophagus), facing it. */
  reachInto(bot, face) {
    const here = tileOf(bot);
    bot.setPositionToFace?.(Shared.loc({ x: face.x, y: face.y, z: here.z }));
    bot.performAnimation(new core.Animation(CHEST_ANIMATION));
  }

  /** The vault, a tick at a time: the owner's chest first, then each bot's, then a purple off to the Grand Exchange. */
  vault(room) {
    const raid = this.raid;
    const state = (this.vaultState = this.vaultState ?? { arrivedAt: this.tick, queue: null, nextAt: 0, current: null, unique: null, done: false });
    if (state.done) return;
    if (!state.queue) {
      const allIn = this.bots.every((bot) => raid.member(bot)?.roomKey === "REWARD" && (bot.__toaAtChest || !this.vaultSpot(bot)));
      const ownerDone = !Rewards.hasRewards(this.owner) || this.tick - state.arrivedAt >= OWNER_CHEST_WAIT;
      if (!allIn || !ownerDone) return;
      state.queue = Shared.shuffle ? Shared.shuffle(this.bots.slice()) : this.bots.slice();
      state.nextAt = this.tick + randomInt(...VAULT_START);
      return;
    }
    if (state.current) {
      if (this.tick < state.current.revealAt) return;
      // From the sarcophagus to its own chest, then its chest opened there.
      const finder = state.current.bot;
      if (!finder.__toaAtChest && finder.isRegistered?.()) return;
      this.lootChest(room, finder, state);
      state.current = null;
      state.nextAt = this.tick + randomInt(...VAULT_GAP);
      return;
    }
    if (this.tick < state.nextAt || this.lines.length > 2) return;
    // The next one opens only once it's at its spot (to its chest after the sarcophagus).
    if (state.queue[0] && state.queue[0].isRegistered?.() && !state.queue[0].__toaAtChest) return;
    const bot = state.queue.shift();
    if (bot) {
      if (!bot.isRegistered?.()) return;
      // The purple's finder: Osmumten's sarcophagus first (its reveal), then its chest.
      if (raid.sarcophagusOwner === bot && Rewards.sealedUnique(bot) !== -1) {
        state.unique = { bot, id: Rewards.sealedUnique(bot) };
        this.lines.push({ bot, text: pick(VAULT_LINES.mine) });
        this.reachInto(bot, SARCOPHAGUS_FACE);
        room.openSarcophagus(bot);
        state.current = { bot, revealAt: this.tick + REVEAL_WAIT };
        note(`  ${bot.getUsername()} opens Osmumten's sarcophagus`);
        return;
      }
      this.lootChest(room, bot, state);
      state.nextAt = this.tick + randomInt(...VAULT_GAP);
      return;
    }
    // Every chest open: a purple off to the Grand Exchange, split with everyone (Split.GeTrip).
    state.done = true;
    if (state.unique) this.startTrip(state.unique);
  }

  /** A bot's chest: everything taken, the drop logged, a word on it. */
  lootChest(room, bot, state) {
    const chest = VAULT_CHESTS[this.raid.chestSlots?.get(bot)];
    if (chest && bot.isRegistered?.()) this.reachInto(bot, chest);
    if (Rewards.sealedUnique(bot) !== -1) Rewards.unsealUnique(bot);
    const loot = Rewards.lootOf(bot);
    const nameOf = (id) => (core.ItemDefinition.forId(id)?.getName?.() ?? `item ${id}`).replace(/ \(uncharged\)$/i, "");
    const describe = (entry) => `${entry.amount > 1 ? `${entry.amount} x ` : ""}${nameOf(entry.id)}`;
    const unique = state.unique?.bot === bot ? state.unique : null;
    const rare = unique ? nameOf(unique.id) : null;
    const name = bot.getUsername();
    DROPS.record(name, loot.map(describe), rare);
    Rewards.setLoot(bot, []);
    note(`  ${name} looted its chest: ${loot.map(describe).join(", ") || "nothing"}${rare ? ` - PURPLE ${rare}` : ""}`);
    if (rare) {
      const item = rare.toLowerCase();
      this.lines.push({ bot, text: pick(VAULT_LINES.purple).replace(/\{item\}/g, item) });
      for (const other of Shared.shuffle ? Shared.shuffle(this.bots.filter((b) => b !== bot)).slice(0, 3) : []) {
        this.lines.push({ bot: other, text: pick(VAULT_LINES.gz).replace(/\{name\}/g, name).replace(/\{item\}/g, item) });
      }
    } else if (chance(0.4)) {
      this.lines.push({ bot, text: pick(VAULT_LINES.plain) });
    }
  }

  /** The purple's finder sells it at the Grand Exchange and splits it with the owner and every bot (Split.GeTrip). */
  startTrip(unique) {
    const going = this.bots.filter((bot) => bot.isRegistered?.());
    if (!going.includes(unique.bot)) return;
    const trip = new TripTeam(this.owner, going);
    const seller = trip.bots[going.indexOf(unique.bot)];
    trip.trip = new Split.GeTrip(trip, seller, unique.id, { core, note, logout }, {
      shares: going.length + 1,
      firstStep: "out",
      ownerAway: (owner) => !Shared.inTombs(owner.getLocation()),
    });
    trips.add(trip);
    trip.trip.start();
    // Off the raid's team: its end won't log them out (the trip does, once it's split).
    this.bots = this.bots.filter((bot) => !going.includes(bot));
    this.spawned = this.spawned.filter((bot) => !going.includes(bot));
    note(`  ${unique.bot.getUsername()}'s purple: off to the grand exchange to split it ${going.length + 1} ways`);
  }

  disband() {
    // Every bot it ever spawned, not only those still on the team: none left standing in the lobby.
    for (const bot of new Set([...this.bots, ...this.spawned])) {
      try {
        if (this.raid.players.includes(bot)) this.raid.leave(bot, { teleport: false });
      } catch (error) {
        console.error("[toa bots] leaving the raid failed", error);
      }
      logout(bot);
    }
    note(`  team gone (${this.owner.getUsername()} left the raid)`);
    this.bots = [];
    this.spawned = [];
    this.pending.clear();
    this.spots.clear();
    this.lines = [];
    teams.delete(this.raid);
  }
}

// ------------------------------------------------------------------ in with bots

/**
 * The raid's invocations for a bot party (kofi 22:33: the board was bugged for him, so a choice after the bots):
 * "entry" none (raid level 0, Entry Mode); "all" every invocation, switched on in the board's own order (toggle) so
 * each one-at-a-time group ends on its hardest (Hardcore run, Sprint for it, No help needed, Pathmaster) and each
 * one needing another comes after it (Overclocked 2, Insanity, Arterial spray, Blood thinners). The raid's own copy:
 * the owner's saved board is left as it is.
 */
/**
 * "testing" (kofi 22:37, for building the bots boss by boss): every boss's own invocations on (their category from the
 * cache: Akkha, Kephri, Zebak, Ba-Ba, the Wardens), none of the raid-wide ones (attempts, time limits, helpful spirit,
 * prayer, restoration, path levels) - every mechanic to meet, without a raid that fails on one death or the clock.
 */
const BOSS_CATEGORIES = new Set(["AKKHA", "KEPHRI", "ZEBAK", "BA_BA", "THE_WARDENS"]);

function botRaidSettings(mode) {
  const settings = new Invocations.InvocationSettings();
  if (mode === "all") for (const key of Invocations.KEYS) settings.toggle(key);
  if (mode === "testing") {
    for (const definition of Invocations.definitions()) {
      if (BOSS_CATEGORIES.has(definition.category)) settings.toggle(definition.key);
    }
  }
  return settings;
}

const MODE_NAMES = { entry: "entry mode", all: "all invocations", testing: "testing (all boss invocations)" };

/**
 * The entrance's "Join with bots" (kofi): a party of your own, the raid begun, you into the Nexus, and
 * `count` bots in after you, at `mode`'s invocations (botRaidSettings).
 */
function enterWithBots(player, count = 4, mode = "entry") {
  if (Raid.raidOf(player)) {
    player.sendMessage("You're already in the Tombs of Amascut.");
    return false;
  }
  if (!Parties.currentParty(player)) Parties.createParty(player);
  // The party's invocations for this raid only (the raid copies them as it begins).
  const lobby = Parties.currentParty(player);
  if (lobby) {
    lobby.settings = botRaidSettings(mode);
    note(`${player.getUsername()} chose ${MODE_NAMES[mode] ?? mode}: raid level ${lobby.settings.raidLevel} (${lobby.settings.mode}) - ${lobby.settings.active().map((d) => d.key).join(", ") || "no invocations"}`);
  }
  const raid = Raid.begin(player);
  if (!raid) {
    player.sendMessage("Couldn't start a raid.");
    return false;
  }
  raid.add(player);
  raid.enterRoom(player, "MAIN_HALL", { leaderOnly: false });
  const team = new Team(raid, player);
  teams.set(raid, team);
  team.fill(count);
  return true;
}

// ------------------------------------------------------------------ spawning

/** `kitOverride`: another raid's kit to wear and carry instead of the role's (the Chambers' scyther, kofi 22:42 - the King of TOB's set). */
function spawnBot(role, tile, named = null, kitOverride = null) {
  const name = named ?? Kit.freeName("Toa Helper");
  // Male for now, as the Theatre's (the female elite void top doesn't draw in the client).
  const player = createBotPlayer(name, Shared.loc(tile), { api, loadPersistence: false, saveRandomizedAppearance: false, gender: 0 });
  if (!player) return null;
  player.setPlayerBot(true);
  player.setAttribute(ATTR_SKIP_PERSISTENCE, true);
  player.setAttribute(BOT_ATTRIBUTE, true);
  maxStats(player);
  const kit = kitOverride ?? Kits.KITS[role];
  player.setSpellbook(core.MagicSpellbook[kit.spellbook]);
  player.setAttribute("dizanas-quiver:ava-recovery", 80);
  equip(player, kit);
  stock(player, kit);
  player.setRunning(true);
  api.emitPlayerLogin({ player, username: player.getUsername() });
  player.setChatIcons?.(Roster.chatIconsOf(player.getUsername()));
  return player;
}

/** Crystal armour on full charges (kofi 23:13: the bowfa ranger's maxed, charged gear - CrystalArmour's 20,000 most). */
function chargeCrystal(name, entry) {
  if (!Kits.CRYSTAL_ARMOUR?.has(name) || !entry?.setMetaValue) return;
  const [key, charges] = Kits.CRYSTAL_CHARGES;
  entry.setMetaValue(key, { charges });
}

function maxStats(player) {
  const skills = player.getSkillManager();
  for (const skill of core.Skill.values()) {
    skills.setMaxLevels(skill, 99, false);
    skills.setExperiences(skill, LEVEL_99_EXPERIENCE, false);
    skills.setCurrentLevel(skill, 99, false);
  }
  player.setSpecialPercentage(100);
  player.setAttribute(RIGOUR_UNLOCKED_ATTRIBUTE, true);
  player.setAttribute(AUGURY_UNLOCKED_ATTRIBUTE, true);
  player.setAttribute(ZEAL_UNLOCKED_ATTRIBUTE, true);
}

function equip(player, kit) {
  const equipment = player.getEquipment();
  equipment.resetItems();
  for (const [slot, entry] of Object.entries(kit.equipment)) {
    const [name, amount] = Array.isArray(entry) ? entry : [entry, 1];
    const worn = new core.Item(item(name), amount);
    Kit.charge(name, worn);
    chargeCrystal(name, worn);
    equipment.getItems()[core.Equipment[slot]] = worn;
  }
  equipment.refreshItems();
  core.WeaponInterfaceManager.assign(player);
  core.BonusManager.update(player);
  player.getUpdateFlag().flag(core.Flag.APPEARANCE);
}

function stock(player, kit) {
  player.setAttribute(RUNE_POUCH_ATTRIBUTE, [...POUCHES[kit.spellbook].map(([name, amount]) => [item(name), amount]), null]);
  // The Zaryte crossbow's ruby dragon bolts (e) in Dizana's quiver, the worn ammo slot left to the Twisted bow's arrows.
  const crossbows = kit.inventory.some(([name]) => name === "ZARYTE_CROSSBOW");
  player.setAttribute(QUIVER_ATTRIBUTE, crossbows ? { id: item(Kits.QUIVER[0]), amount: Kits.QUIVER[1] } : null);
  const inventory = player.getInventory();
  inventory.resetItems();
  for (const [name, amount] of kit.inventory) {
    if (STACKABLE.has(name)) {
      inventory.add(new core.Item(item(name), amount), false);
      continue;
    }
    for (let i = 0; i < amount; i++) {
      const entry = new core.Item(item(name), 1);
      Kit.charge(name, entry);
      chargeCrystal(name, entry);
      inventory.add(entry, false);
    }
  }
  inventory.refreshItems();
}

function logout(player) {
  if (!player?.isRegistered?.()) return;
  player.setAttribute(ATTR_SKIP_PERSISTENCE, true);
  core.PrayerHandler.deactivatePrayers(player);
  player.getForcedLogoutTimer().start(0);
  player.requestLogout();
}

// ------------------------------------------------------------------ the Grand Exchange trip (as Nex's TripTeam)

/** A purple's sellers out of the raid (Split.GeTrip's team): its owner, its bots, its tick and its chat lines. */
class TripTeam {
  constructor(owner, bots) {
    this.owner = owner;
    this.bots = bots.map((bot) => ({
      player: bot,
      persona: Roster.BOT_PERSONAS[bot.getUsername()] ?? "chill",
      scammer: false,
      walkTo(tile) {
        const at = this.player.getLocation();
        if (at.getX() === tile.x && at.getY() === tile.y) return false;
        if (!this.player.getMovementQueue().isMovings?.() || this.walkingTo !== `${tile.x},${tile.y}`) {
          this.walkingTo = `${tile.x},${tile.y}`;
          this.player.setRunning(true);
          core.PathFinder.calculateWalkRoute(this.player, tile.x, tile.y);
        }
        return true;
      },
      think: (text) => note(`  ${bot.getUsername()}: ${text}`),
    }));
    this.tick = 0;
    this.lines = [];
  }

  process() {
    this.tick++;
    this.trip.tick();
    const next = this.lines[0];
    if (!next || this.tick < (this.speakAt ?? 0)) return;
    this.lines.shift();
    if (next.bot.player.isRegistered()) say(next.bot.player, next.text);
    this.speakAt = this.tick + Math.max(3, Math.min(10, Math.ceil(next.text.length / 6)));
  }

  disband() {
    trips.delete(this);
    for (const bot of this.bots) logout(bot.player);
    this.bots = [];
  }
}

/**
 * A purple sold at the Grand Exchange and split with the owner and `going` (Split.GeTrip, as the Tombs', the Theatre's
 * and Nex's): for other raids' bots too (the Chambers of Xeric, kofi 22:14). `ownerAway(owner)`: out of the raid, so
 * the trade can start. The trip logs them out once it's split.
 */
function geSplit(owner, going, seller, itemId, ownerAway, log = note) {
  const trip = new TripTeam(owner, going);
  const tripSeller = trip.bots[going.indexOf(seller)];
  if (!tripSeller) return null;
  trip.trip = new Split.GeTrip(trip, tripSeller, itemId, { core, note: log, logout }, {
    shares: going.length + 1,
    firstStep: "out",
    ownerAway,
  });
  trips.add(trip);
  trip.trip.start();
  return trip;
}

// ------------------------------------------------------------------ hooks

function processTeams() {
  for (const team of [...teams.values()]) {
    try {
      team.process();
    } catch (error) {
      console.error("[toa bots] team tick failed", error);
    }
  }
  for (const trip of [...trips]) {
    try {
      trip.process();
      if (trip.trip.done || !trip.bots.some((bot) => bot.player.isRegistered?.())) trips.delete(trip);
    } catch (error) {
      console.error("[toa bots] grand exchange trip failed", error);
    }
  }
}

const ENTER_COUNTS = new Set([2, 4, 7]);
const ENTER_MODES = new Set(["entry", "all", "testing"]);

/**
 * ::toaenter [7|4|2] [entry|all|testing] - into the Tombs with a bot team and that raid, from anywhere, as the
 * lobby's "Join with bots" does (kofi: for the rotten potato's Tombs of Amascut menu, as the Theatre's ::tobenter).
 */
function enterCommand({ player, parts }) {
  const count = Number.parseInt(parts?.[1] ?? "4", 10);
  const mode = String(parts?.[2] ?? "entry").toLowerCase();
  if (!ENTER_COUNTS.has(count) || !ENTER_MODES.has(mode)) {
    player.sendMessage("Use ::toaenter <7|4|2> <entry|all|testing>.");
    return true;
  }
  if (Parties.currentParty(player) && !Raid.raidOf(player)) {
    player.sendMessage("Leave your party first: the bots bring their own.");
    return true;
  }
  enterWithBots(player, count, mode);
  return true;
}

function register(pluginApi) {
  api = pluginApi;
  core = pluginApi.core;
  Kit.init(pluginApi);
  CrondisBots.init(core, note);
  HetBots.init(core, note);
  AkkhaBots.init(core, note);
  ScabarasBots.init(core, note);
  ApmekenBots.init(core, note);
  WardensBots.init(core, note);
  api.registerCommand("toaenter", enterCommand, core.PlayerRights.DEVELOPER, "Into the Tombs with a bot team: ::toaenter <7|4|2> <entry|all|testing>");
  const task = new core.Task(1);
  task.execute = processTeams;
  core.TaskManager.submit(task);
}

module.exports = register;
// spawnBot and logout shared with the Chambers of Xeric's bots (kofi 09:12: the boss bot system into CoX).
Object.assign(module.exports, { Team, isBot, teams, enterWithBots, botRaidSettings, spawnBot, logout, Kits, say, geSplit });
