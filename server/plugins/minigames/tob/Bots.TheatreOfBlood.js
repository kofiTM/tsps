"use strict";

/**
 * Server custom (not OSRS): a four-bot team in the Theatre of Blood (docs/tob-bots.md). For now, while
 * it's tested, a team comes in with whoever enters the theatre, every time (kofi's call; a choice of
 * team size comes later, as at Nex).
 *
 * - Pre-fight: they spawn with their owner at the Maiden's entrance and set off one by one, down to
 *   the bottom of the red stairs before her barrier on their own (STAIRS), walking about there, never
 *   on one tile, chatting (Chatter.BossBots).
 * - The owner crosses the barrier: a moment later each walks to where they crossed and follows them
 *   through, then fights (an owner who is ::invis watches; the Maiden takes no notice - Room.fighters).
 * - The Maiden, by role (BotKits.TEAMS[4]: mage, melee freezer, ranger, melee): hammers then Bandos
 *   godswords at the start, Protect from Magic and their offensive prayer, off the blood, the freezers
 *   Ice Barrage the Matomenos on their half of the room, everyone kills the frozen ones before going
 *   back to her, brews and restores as they need.
 * - Post-fight: they chat about the kill. Their drop memory is the boss bots' (Memory.BossBots,
 *   section "tob"), so dry and lucky count every boss together.
 *
 * Who they are, their memory and chat are shared from bossbots/; their gear and tactics are here.
 */

const Shared = require("./Shared.TheatreOfBlood");
const Raid = require("./RaidState.TheatreOfBlood");
const Kits = require("./BotKits.TheatreOfBlood");
const King = require("./King.TheatreOfBlood");
const Maiden = require("./Maiden.TheatreOfBlood");
const Bloat = require("./Bloat.TheatreOfBlood");
const Nylocas = require("./Nylocas.TheatreOfBlood");
const Sotetseg = require("./Sotetseg.TheatreOfBlood");
const Xarpus = require("./Xarpus.TheatreOfBlood");
const Verzik = require("./Verzik.TheatreOfBlood");
const Rewards = require("./Rewards.TheatreOfBlood");
const Split = require("./Split.TheatreOfBlood");
const Scam = require("../../bosses/bossbots/Scam.BossBots");
const VaultTalk = require("./VaultTalk.TheatreOfBlood");
const Roster = require("../../bosses/bossbots/Roster.BossBots");
const Memory = require("../../bosses/bossbots/Memory.BossBots");
const Chatter = require("../../bosses/bossbots/Chatter.BossBots");
const Kit = require("../../bosses/bossbots/Kit.BossBots");
// The dry and lucky lines are every boss's (they never name Nex): each personality's own.
const { TALK } = require("../../bosses/nex/Talk.Nex");
const { createBotPlayer } = require("../../bots/behaviours/spawn/PlayerFactory.PlayerBots");
const { ATTR_SKIP_PERSISTENCE } = require("../../bots/runtime/PersistenceConstants.PlayerBots");

const BOT_ATTRIBUTE = "tob:bot";
/** The tank's role (kofi: the melee bot is always the tank), King of TOB's when he's free. */
const TANK_ROLE = "mdps";
const RIGOUR_UNLOCKED_ATTRIBUTE = "prayer:rigour-unlocked";
const AUGURY_UNLOCKED_ATTRIBUTE = "prayer:augury-unlocked";
const ZEAL_UNLOCKED_ATTRIBUTE = "prayer:zeal-unlocked";
const RUNE_POUCH_ATTRIBUTE = "rune-pouch:runes";
const QUIVER_ATTRIBUTE = "dizanas-quiver";
const LEVEL_99_EXPERIENCE = 13034431;
const BOSS_KEY = "tob";
/** Each room's boss as the shared chat names it (Bosses.BossBots). */
const CHAT_BOSS = { MAIDEN: "maiden", BLOAT: "bloat", NYLOCAS: "nylocas", SOTETSEG: "sotetseg", XARPUS: "xarpus", VERZIK: "verzik" };
const DROPS = Memory.dropBook(BOSS_KEY);
const CHATS = Memory.chatMemory(BOSS_KEY);

/** The rune pouch by spellbook: thralls, Lunar's Vengeance, Ancients' Ice and Blood Barrage. */
const POUCHES = {
  ARCEUUS: [["BLOOD_RUNE", 2000], ["FIRE_RUNE", 4000], ["COSMIC_RUNE", 400]],
  LUNAR: [["ASTRAL_RUNE", 1000], ["DEATH_RUNE", 1000], ["EARTH_RUNE", 4000]],
  ANCIENT: [["WATER_RUNE", 8000], ["BLOOD_RUNE", 4000], ["DEATH_RUNE", 4000]],
};
/** The weapons each offensive prayer goes with (TobBot.offensive); anything else is melee, Zeal. */
const MAGIC_WEAPONS = ["KODAI_WAND", "SANGUINESTI_STAFF", "TUMEKENS_SHADOW"];
const RANGED_WEAPONS = ["TWISTED_BOW", "ASCENSION_CROSSBOWS", "BLACK_CHINCHOMPA"];
/** The weapon each role fights the Maiden with, put back on after its specials or a freeze. */
/**
 * The weapon each role fights the Maiden with. Wiki: the freezers range her from a distance between
 * freezes - in their elite void ranged (the ranger helm and Dizana's cape on; void counts one style at a
 * time, by its helm).
 */
const MAIN = {
  // The tank's whole melee set: it comes back from its mage switch (HELP_FREEZE).
  mdps: ["TORVA_FULL_HELM", "TORVA_PLATEBODY", "TORVA_PLATELEGS", "INFERNAL_MAX_CAPE_2", "AMULET_OF_BLOOD_FURY", "SCYTHE_OF_VITUR"],
  mfrz: ["VOID_RANGER_HELM", "DIZANAS_MAX_CAPE", "TWISTED_BOW", "DRAGON_ARROW"],
  rdps: ["VOID_RANGER_HELM", "DIZANAS_MAX_CAPE", "NECKLACE_OF_RUPTURE", "TWISTED_BOW"],
  mage: ["VOID_RANGER_HELM", "DIZANAS_MAX_CAPE", "TWISTED_BOW", "DRAGON_ARROW"],
};
/** What a freezer wears to freeze: its elite void mage (the mage helm and god cape), wand and ward. */
const FREEZE_GEAR = {
  mage: ["VOID_MAGE_HELM", "IMBUED_SARADOMIN_CAPE", "KODAI_WAND", "ELIDINIS_WARD_F_"],
  mfrz: ["VOID_MAGE_HELM", "IMBUED_SARADOMIN_CAPE", "KODAI_WAND", "ELIDINIS_WARD_F_"],
};
/**
 * The freezers' helpers (kofi): the melee tank with the north freezer, the ranger with the south one
 * (KILL_SIDE), barraging their side's Matomenos into one stack, then back to the scythe and the chins
 * to kill it. The tank in its Ancestral (about +135 magic attack: a sure freeze with Augury), the
 * ranger in its elite void mage (the void mage helm: +45% accuracy). Ice Barrage needs the Kodai -
 * Tumeken's shadow casts nothing but its own spell.
 */
// The tank stays on her and scythes the north stack (kofi); it switches only for a crab whose freeze ran
// out and is walking at her (THAW_ONLY).
const HELP_FREEZE = {
  mdps: ["ANCESTRAL_HAT", "ANCESTRAL_ROBE_TOP", "ANCESTRAL_ROBE_BOTTOM", "IMBUED_SARADOMIN_CAPE", "OCCULT_NECKLACE", "KODAI_WAND"],
  rdps: ["VOID_MAGE_HELM", "IMBUED_SARADOMIN_CAPE", "OCCULT_NECKLACE", "KODAI_WAND"],
};
/** Roles that kill the stacks on both sides (kofi: the ranger). */
const BOTH_SIDES = new Set(["rdps"]);
/** Roles that freeze only a thawed crab walking at her (none now: the tank freezes its side again, kofi). */
const THAW_ONLY = new Set();
/** Roles that freeze but never kill the crabs: the tank, straight back to her once its freeze is out (kofi). */
const FREEZE_THEN_BACK = new Set(["mdps"]);
/** What a bot wears to barrage: a freezer's mage gear, or a helper's switch. */
const freezeGear = (role) => FREEZE_GEAR[role] ?? HELP_FREEZE[role] ?? null;
/**
 * The crossbows for a lone crab or a blood spawn (kofi), on rapid: 2 ticks a shot (Wiki), diamond
 * ascension bolts (e) from Dizana's quiver. The freezers in their elite void ranged for it.
 */
const CROSSBOW_GEAR = {
  rdps: ["VOID_RANGER_HELM", "DIZANAS_MAX_CAPE", "NECKLACE_OF_RUPTURE", "ASCENSION_CROSSBOWS"],
  mage: ["VOID_RANGER_HELM", "DIZANAS_MAX_CAPE", "ASCENSION_CROSSBOWS"],
  mfrz: ["VOID_RANGER_HELM", "DIZANAS_MAX_CAPE", "ASCENSION_CROSSBOWS"],
};
/**
 * Wiki (4-scale): the melee and ranger hammer at once, the freezers' Bandos godswords a tick after
 * the hammers. Each spends its energy on them before plain attacks.
 */
// The tank carries no warhammer (kofi): its godsword goes in a tick after the ranger's hammer.
const SPECIALS = { mdps: "BANDOS_GODSWORD", rdps: "DRAGON_WARHAMMER", mfrz: "BANDOS_GODSWORD", mage: "BANDOS_GODSWORD" };
const SPECIAL_DELAY = { mdps: 1, rdps: 0, mfrz: 1, mage: 1 };
/**
 * Where each role stands at the Maiden (her body is 3162-3167, 4444-4449; the Matomenos walk to her
 * east side). The Wiki gives roles, not tiles: the melee against her east side (nearest, so it takes
 * Blackstorm with Protect from Magic), the ranger 7 east, the freezers well back to the north-east
 * and south-east, out of her reach for the drain and over their own half's spawns.
 */
/**
 * The melee's sides of her, each beside her body (3162-3167, 4444-4449). Wiki: melee must step off her
 * blood before her next attack (it lands on the tile they stand on), and her Matomenos walk to and clump
 * on her east side - so players move round her: off the side the crabs are on, and to a fresh side
 * after dodging.
 */
const MELEE_SIDES = {
  east: { x: 3168, y: 4447 },
  north: { x: 3165, y: 4450 },
  south: { x: 3165, y: 4443 },
};
/** How often (0-1) the melee takes a fresh side after stepping off her blood. */
const SIDE_AFTER_DODGE = 0.35;
const STANDING = {
  mdps: { x: 3168, y: 4447 },
  rdps: { x: 3174, y: 4446 },
  mfrz: { x: 3175, y: 4451 },
  mage: { x: 3175, y: 4442 },
};
/**
 * The Wiki's freeze timing: N1 and S1 (MATOMENOS_TILES 0 and 5) come round her far corners and can't
 * clump - frozen on the earliest tick; every other crab is frozen on top of the clump in front of her.
 * Watched tick by tick (a tile a tick, along the wall then diagonally in), every other north crab's
 * last steps are the same diagonal through STACK_TILES.north and every south one's through
 * STACK_TILES.south, two tiles before she's reached. So each is frozen as it steps onto that tile (or
 * the one after, still touching it): the caster's cooldown plus the barrage's flight timed to land
 * then - kofi saw one walk over the frozen pile and heal her. One stack a side: the scythe's (north)
 * and the chins' (south).
 */
const LONE_SPAWNS = [0, 5];
const MULTI_FREEZE = 2;
/** Each side's stack tile, from her south-west tile (the Maiden's 3162,4444). */
// Where the two stacks freeze, as offsets from her south-west tile: on the diagonal every north (south)
// crab ends its walk along (watched: straight, then diagonally into her front).
const STACK_TILES = { north: { dx: 8, dy: 4 }, south: { dx: 8, dy: 0 } };
/** A caster keeps its next barrage for a crab due on the stack within this many ticks (its 5-tick cast). */
const HOLD_TICKS = 5;
/** The landing ticks round a crab stepping onto its stack tile that still touch it (the tile before, on, after). */
const STACK_WINDOW = [-1, 1];
/** A hit on an NPC lands a tick after the spell's flight (CombatFactory.hitProcessingDelay: NPCs go first). */
const NPC_HIT_TICK = 1;
/** How long a bot waits in its mage gear for a queued barrage to go out before it moves on. */
const CAST_WAIT_TICKS = 3;
/** Ice Barrage's reach (tiles, MagicCombatMethod.attackDistance). */
const BARRAGE_REACH = 10;
/** Who freezes surest: the freezers (full void mage), the tank (Ancestral), the ranger (a void mage helm). */
const CASTER_RANK = (bot) => (FREEZE_GEAR[bot.role] ? 0 : FREEZE_THEN_BACK.has(bot.role) ? 1 : 2);
/**
 * A frozen crab with this few ticks of its freeze left is killed first, by everyone on its side: once it
 * thaws it can't be frozen again for 5 ticks (FREEZE_IMMUNITY) and it's two steps from her (kofi saw one
 * thaw and heal her).
 */
const THAW_SOON = 12;
/** How close to her (tiles) a loose Matomenos is before the melee and ranger kill it. */
const LEAK_TILES = 2;
/** Her waves come at these shares of her hitpoints (Maiden.TheatreOfBlood THRESHOLDS); the freezers get
 * ready within READY_SHARE above each. */
const MAIDEN_WAVES = [0.7, 0.5, 0.3];
const READY_SHARE = 0.04;
/** After stepping off blood: how long it remembers its target, and holds there before its spot. */
const AFTER_DODGE_TICKS = 4;
const HOLD_AFTER_DODGE_TICKS = 12;
/** Ticks before a freezer casts at the same Matomenos again (Ice Barrage's 5-tick cast). */
const CAST_AGAIN_TICKS = 5;
/**
 * Who kills which half's Matomenos once they're frozen: two a side (kofi), each freezer with the damage
 * dealer nearest its half - the north freezer and the melee, the south freezer and the ranger.
 */
const KILL_SIDE = { mfrz: "north", mdps: "north", mage: "south", rdps: "south" };
/** The Maiden's north and south halves: who freezes which (Wiki: north freezer, south freezer). */
const MAIDEN_MIDDLE_Y = 4447;
const MAIDEN_BARRIER_X = 3185;
/** A row through the barrier's opening (kofi crossed on it: 3186, 4446 in the bot log). */
const MAIDEN_GAP_Y = 4446;
const EAT_AT = 0.55;
const PANIC_AT = 0.35;
const CONSUME_TICKS = 3;
/** Ticks of chat before... nothing: they wait for the owner, chatting now and then. */
const CHAT_GAP = [25, 45];
const STAIRS_MOVE = [6, 14];
/**
 * The bottom of the red stairs before the Maiden's barrier, where they wait: east of the barrier
 * (x 3185) round the row kofi crossed on (3186, 4446, from the bot log).
 */
const STAIRS = { minX: 3186, maxX: 3190, minY: 4444, maxY: 4448 };
/** The corridor up to the Formidable passage on to the Bloat (3176-3177, 4422; walls mapped): where they wait after the kill (kofi). */
const PASSAGE = { minX: 3175, maxX: 3178, minY: 4423, maxY: 4428 };
/** The tiles in front of the passage itself (it's in the wall at y 4422): one goes through from there. */
const PASSAGE_GATE = { minX: 3176, maxX: 3177, y: 4423 };
/**
 * How each room is left once its boss is dead (kofi: as at the Maiden, every room): the barrier walked
 * back through, if any (its tiles, and the side the room is on), where they wait while their owner gets
 * ready, and the tiles in front of the passage on that they step through from. Mapped on the test
 * server: the Bloat's west barrier, its corridor, and the passage at 3269,4447-4448 (its supply chest
 * beside it at 3269,4449).
 */
const EXITS = {
  MAIDEN: { wait: PASSAGE, gate: { minX: PASSAGE_GATE.minX, maxX: PASSAGE_GATE.maxX, minY: PASSAGE_GATE.y, maxY: PASSAGE_GATE.y } },
  BLOAT: {
    barrier: { x: 3287, minY: 4446, maxY: 4449, inside: "east" },
    wait: { minX: 3271, maxX: 3276, minY: 4446, maxY: 4449 },
    gate: { minX: 3270, maxX: 3270, minY: 4447, maxY: 4448 },
    // Its supply chest (3269,4449): each runs to it on the way out (kofi), as players restock there.
    chest: { x: 3269, y: 4449, stand: [{ x: 3270, y: 4449 }, { x: 3270, y: 4450 }, { x: 3270, y: 4448 }, { x: 3269, y: 4450 }] },
  },
  // kofi: back out through its barrier (3295-3296, 4255, from the south), up the hallway, and the passage is
  // beside the room's entrance (3295, 4283) - the Formidable passage at 3303, 4275-4276 (cache, scanned on
  // the test server).
  NYLOCAS: {
    barrier: { y: 4255, minX: 3295, maxX: 3296, inside: "south", face: 0 },
    wait: { minX: 3296, maxX: 3301, minY: 4273, maxY: 4279 },
    gate: { minX: 3302, maxX: 3302, minY: 4275, maxY: 4276 },
  },
  // Out south through his barrier (3278-3281, 4307), to his supply chest (3281, 4293, Shared.ROOMS), and the
  // passage beside the room's entrance (3279-3280, 4293; cache, scanned on the test server).
  SOTETSEG: {
    barrier: { y: 4307, minX: 3278, maxX: 3281, inside: "north", face: 2 },
    wait: { minX: 3277, maxX: 3283, minY: 4295, maxY: 4300 },
    gate: { minX: 3279, maxX: 3280, minY: 4294, maxY: 4294 },
    chest: { x: 3281, y: 4293, stand: [{ x: 3282, y: 4293 }, { x: 3282, y: 4294 }, { x: 3281, y: 4294 }, { x: 3280, y: 4294 }] },
  },
  // Out north through his far barrier (3169-3171, 4395, floor 1; cache, scanned on the test server) to his door
  // (3169, 4400) on to Verzik.
  XARPUS: {
    barrier: { y: 4395, minX: 3169, maxX: 3171, inside: "south", face: 0 },
    wait: { minX: 3168, maxX: 3172, minY: 4396, maxY: 4398, z: 1 },
    gate: { minX: 3169, maxX: 3170, minY: 4399, maxY: 4399 },
  },
  // Her exit (kofi): the treasure room door behind her throne (3167, 4324, 3 wide), used from two tiles south of it
  // (3167-3169, 4322, captured) - a moment's talk about the loot first, then each runs to it and goes through.
  VERZIK: {
    vault: true,
    wait: { minX: 3165, maxX: 3171, minY: 4318, maxY: 4321 },
    gate: { minX: 3167, maxX: 3169, minY: 4322, maxY: 4322 },
  },
};
/**
 * In the vault (kofi): once everyone's in, the owner too, ticks before the first goes to its chest, then
 * between each and the next (in a random order); the chests' size (3x3, cache), and how often a plain
 * chest gets a line.
 */
// kofi: they stood too long before the first moved - the first goes at once once everyone's in, the rest one by one.
const CHEST_LOOT_WAIT = [0, 1];
const CHEST_LOOT_GAP = [1, 3];
/** Ticks between a bot's word over its glowing chest and opening it. */
const PRE_PURPLE_PAUSE = [4, 7];
/** Ticks after the owner opens their chest before the first bot opens its own, and between waiting lines. */
const CHEST_OPEN_WAIT = [3, 6];
/** The owner's purple (kofi): the bots' chests held while its gz is said; King of TOB's reminders to drop it. */
const OWNER_GZ_HOLD = 8;
// Reminded till it's dropped (kofi), every 10 seconds.
const OWNER_DROP_REMIND = 17;
/** Ticks between the quick gz lines on the owner's purple. */
const OWNER_GZ_GAP = 2;
/** The tank's words for it when King of TOB isn't in the raid (his own are King.VAULT.drop*). */
const OWNER_DROP = {
  ask: ["{owner} drop the {item} and i'll sell it at the ge, split 5 ways", "{owner} take it out the chest and drop it, i'll do the ge run",
    "drop the {item} on the floor {owner}, i'll sell and split it", "{owner} drop it here, ge split for everyone"],
  remind: ["{owner} drop the {item} when you can, i'll take it to the ge", "still need the {item} on the floor {owner}", "{owner}? the {item}, drop it"],
  got: ["got it, ge time", "got the {item}, lets go", "picked it up, to the ge", "got it, splitting at the ge"],
};
const VAULT_WAIT_GAP = [10, 20];
const CHEST_SIZE = 3;
/**
 * How happy the gz is (kofi: happier the more it's worth), by the purple: a Justiciar piece "low", the hilt
 * "mid", the rapier and the sanguinesti staff "high", the scythe "scythe" (huge huge gratz). By name, as the
 * cache's prices put the staff below the hilt.
 */
/** How often King of TOB adds a jealous line to his gz on someone else's purple. */
const KING_JEALOUS = 0.35;
const GZ_TIERS = { low: { lines: "gzLow" }, mid: { lines: "gz" }, high: { lines: "gzHigh" }, scythe: { lines: "gzScythe" } };

/** A purple's name as the bots say it: lower case, without "(uncharged)". */
function itemWord(rare) {
  return (rare ?? "").replace(/ \(uncharged\)$/i, "").toLowerCase();
}

/** A chest's best item to talk about (VaultTalk.featured): the pet, the clue, else the stack worth most. */
function bestLoot(loot) {
  const nameOf = (id) => core.ItemDefinition.forId(id)?.getName?.() ?? "";
  const valueOf = (id) => Number(core.ItemDefinition.forId(id)?.getGrandExchangeValue?.()) || 0;
  return VaultTalk.featured(loot, nameOf, valueOf);
}

/** A line list without the ones about not getting a cabbage (said to someone who might have). */
function noCabbage(list) {
  const kept = list.filter((line) => !/cabbage/i.test(line));
  return kept.length ? kept : list;
}

/** Which of King of TOB's quips (VAULT_LOOT.kingFacts) a purple gets, from what it's called. */
function factKey(name) {
  const named = name ?? "";
  return /scythe/i.test(named) ? "scythe" : /rapier/i.test(named) ? "rapier" : /sanguinesti/i.test(named) ? "sanguinesti"
    : /hilt/i.test(named) ? "hilt" : /justiciar/i.test(named) ? "justiciar" : null;
}

/** A purple's gz tier (GZ_TIERS) from what it's called. */
function gzTier(item, name) {
  const named = name ?? "";
  return /scythe/i.test(named) ? "scythe" : /rapier|sanguinesti/i.test(named) ? "high" : /justiciar/i.test(named) ? "low" : "mid";
}
/** Ticks between checks that King of TOB's Lil' Zik is still out (Team.kingPet). */
const KING_PET_CHECK = 10;
/** Said at a bot's own chest: a purple, a plain one, and a teammate's congratulations ({name} the lucky one). */
const VAULT_LOOT = {
  purple: ["PURPLE!!! {item}!", "NO WAY. {item}!", "omg {item} lets gooo", "purple!! {item}!!", "{item}! finally!!", "i'm shaking. {item}"],
  plain: ["runes again lol", "no purple for me", "vials of blood, my favourite", "grimy herbs, the usual", "commons. next raid",
    "not purple but i'll take it", "rng said no", "at least it's not a cabbage", "some ores. great", "nothing special, gg though"],
  gz: ["gz {name}!!", "huge gz {name}", "{name} you lucky thing, gz", "GZ {name}!", "no way, gz {name}", "spooned. gz {name}",
    "a {item}?! gz {name}", "{name} that's insane, gz", "gz gz gz {name}", "i'm so jealous. gz {name}", "{name} carried the rng, gz",
    "WOW {name}! gz on the {item}", "gz {name}, you deserve it", "{name} with the purple! gz"],
  // A purple's gz by what it's worth (kofi): kind of happy for a Justiciar piece, happier the more it's worth,
  // huge for a scythe (GZ_TIERS). {name} the one who got it, {item} what it is.
  gzLow: ["gz {name}", "nice gz {name}", "gz on the {item}", "purple is purple, gz {name}", "gz {name}, still a purple",
    "ayy gz {name}", "{name} with the {item}, gz", "decent gz {name}"],
  gzHigh: ["HUGE GZ {name}!!!", "NO WAY {name}! a {item}!! gz!!", "{name} THAT'S MASSIVE, GZ", "gz gz gz {name}!!! {item}!!",
    "WOW {name}, {item}, insane gz", "{name} you're rich!! huge gz", "omg {name} a {item}!!! gz!!!", "massive gz {name}, what a drop"],
  gzScythe: ["HUGE HUGE GRATZ {name}!!!!! A SCYTHE!!!", "NO WAY NO WAY NO WAY {name} SCYTHE!!! HUGE GZ", "{name} SCYTHE?!?! HUGE HUGE GZ",
    "SCYTHE!!!!! {name} HUGE HUGE GRATZ", "omg omg omg {name} the SCYTHE!!! insane gz", "{name} JUST GOT A SCYTHE!!! HUGE HUGE GZ!!!",
    "I'M SHAKING FOR YOU {name}, SCYTHE!!! GZZZZ", "the scythe {name}!!! life changing, huge huge gz"],
  // Shortly after walking in (kofi: the glowing chest is seen from the door): the one it belongs to claims it,
  // and the others notice; {owner} when it's the owner's.
  mine: ["it's mine!!", "IT'S MINE!!! the glowing one's mine", "that's my chest glowing!! it's mine!!", "mine!! mine's purple!!",
    "wait that's mine. IT'S MINE!!", "it's mine!! i can see it from here", "MINE!!! the purple's mine"],
  seen: ["no way, it's yours {name}", "{name} has the purple!!", "i see it, gz in advance {name}", "the glowing one's {name}'s",
    "{name}'s chest is purple!!", "oh {name} it's yours, open it!"],
  ownerPurple: ["{owner} yours is glowing!!", "{owner} it's yours!! the purple's yours", "look {owner}, your chest is purple!!",
    "{owner} you've got the purple!!", "omg {owner} it's your chest glowing"],
  // King of TOB's quip after his gz on someone else's purple (kofi: a funny line or a fun fact about it), by item.
  // A "~" line tells them how to use it: on a bot's purple (to be sold) the King then takes it back (kingSellBack).
  kingFacts: {
    scythe: ["fun fact: it hits big monsters three times. like my tax collectors", "verzik's own weapon. she'll want that back",
      "~it eats vials of blood and blood runes to charge. very on brand", "the court's finest blade. treat it better than verzik did",
      "three hits a swing. i've counted. royally", "now you'll never wait for a hit again. three at once"],
    rapier: ["fun fact: it attacks every 2.4 seconds. faster than my decisions", "the best stab in the land. sharper than my wit",
      "~pair it with an avernic defender and you're basically nobility", "a duellist's blade. challenge me at your peril",
      "four ticks of pure elegance"],
    sanguinesti: ["fun fact: it can heal you as it hits. a staff with healthcare", "a staff that drinks blood runes. vampyres love a theme",
      "now you heal while you hit. the king approves of free healthcare", "~it has its own built-in spell, no runes for a spellbook",
      "the vyres call it a staff. i call it a blood bank"],
    hilt: ["~fun fact: add a dragon defender and it's the best defender going", "the most common purple, but a purple is a purple",
      "every great defender starts with a hilt", "~glue it to a dragon defender and parade it around",
      "half a defender, all of the glory"],
    justiciar: ["fun fact: justiciar shrugs off damage the higher your defence bonus. tankiest armour going",
      "the tank's armour. take it from the tank", "~collect all three for the full set effect",
      "justiciar: for when you'd rather not take damage. i relate", "the court's guards wear this. you're promoted"],
  },
  // A cabbage (no damage, so no loot) - kofi: a bot said "at least it's not a cabbage" to someone who got one.
  cabbageOwn: ["a cabbage. great", "i got a cabbage lol", "cabbage... i'll make soup", "a cabbage?! i did damage i swear",
    "cabbage. the theatre's sense of humour", "well, cabbages are healthy"],
  cabbage: ["{name} got the cabbage lol", "a cabbage?! rip {name}", "{name} the cabbage king", "{name} at least cabbages are healthy",
    "cabbage for {name}, did you even hit her", "{name} enjoy the soup", "lmao {name} got a cabbage", "f for {name}'s cabbage"],
  // After a how-to-use-it quip on a bot's purple (kofi: it's being sold, so never mind).
  kingSellBack: ["but you're selling it and splitting the cash, so forget everything i just said",
    "not that it matters, it'll be on the ge in about a minute", "actually ignore me, that's my cut of the split now",
    "but we're splitting it, so it's basically a fifth mine. you're welcome", "forget the lesson. sell it. the court needs gold",
    "though knowing you it'll be sold before i finish this sentence", "on second thought, the ge will appreciate it more than you",
    "scratch that, the only thing you're equipping is coins"],
  // Now and then on someone else's purple (kofi: jealous he didn't get it).
  kingJealous: ["the crown is... not jealous. at all.", "5000 kc and the chest still teases me. well done",
    "i'll pretend i'm happy for you. i am. mostly", "why does verzik favour peasants over royalty",
    "my chest glows less than my crown today. unacceptable", "noted. the king will remember this, rng",
    "that should have been mine. by royal decree. but fine", "the king is gracious. the king is fine. the king is not crying"],
  // Someone else's plain chest ({name} the one who opened it).
  unlucky: ["unlucky {name}", "rip {name}, next one", "{name} the rng hates us", "f in the chat for {name}", "{name} same here honestly",
    "next raid {name}", "{name} at least it's not a cabbage", "commons gang, welcome {name}", "unlucky, gg though {name}", "{name} the vials pay the bills"],
  // Over its own glowing chest, before opening it ({kc} the kill count it'll be).
  prePurple: [
    "my chest is glowing... please be a scythe, i need the cash", "PURPLE ON MINE. scythe scythe scythe", "omg it's purple, i'm scared to open it",
    "it's glowing! if it's a scythe i'm selling it and buying a bond for life", "purple chest. please not a hilt, please not a hilt",
    "no way, mine's purple. rapier or scythe, come on", "it's purple!! i can't look", "glowing chest at kc {kc}, here we go",
    "scythe for the bank please. opening...", "this could pay off my whole bank. opening it",
  ],
  // At their chests, waiting for the owner to open theirs first (kofi): {owner} the owner.
  wait: [
    "go on {owner}, you first", "{owner} first, it's tradition", "after you {owner}", "{owner} open yours, i'm too scared",
    "you first {owner}, i need a second", "come on {owner}, open it!", "{owner}, the suspense is killing me",
    "ladies and gentlemen, {owner} opens first", "{owner} go, i'll open mine after", "is yours glowing {owner}? open it!",
    "{owner} you open first, for luck", "waiting on you {owner}", "{owner} hurry up i wanna see mine",
    "nobody opens before {owner}, house rules", "drumroll for {owner}...", "{owner}, open it, i've got a good feeling",
    "{owner} first, then us", "go {owner}! i can't look", "my hand's on my chest, waiting for you {owner}",
    "{owner} the floor is yours", "open it {owner}, open it!", "{owner} you did the most work, you go first",
    "if {owner} gets purple i'm screaming", "{owner}, we're all waiting", "{owner} you first, i'm saving my luck",
  ],
};
/** A loot entry as the drop book and the chat say it: "57 x Potato cactus", "Justiciar faceguard". */
function describeLoot({ id, amount }) {
  const what = core.ItemDefinition.forId(id)?.getName?.() ?? "an item";
  return amount > 1 ? `${amount} x ${what}` : what;
}
/** After Verzik: ticks of loot talk where they stand before each runs for her exit (kofi: 5-10 seconds). */
const VAULT_EXIT_DELAY = [8, 17];
/**
 * The talk after Verzik's kill (kofi: finally time to loot): one bot opens, one or two answer. {owner} is the
 * team's owner.
 */
const VAULT_TALK = {
  open: [
    "finally, loot time", "the chest is open, lets gooo", "time to see what verzik was hiding",
    "that's the raid. now for the good part", "loot room, come on", "purple. i can feel it",
    "verzik's vault is all ours now", "ok but who's opening first", "please be a scythe, please be a scythe",
    "a whole raid for this moment", "the best room in the theatre: the one with the chests",
    "i've been waiting six rooms for this", "time to cash in", "if this isn't purple i'm going to cry",
    "chest o'clock", "vault time, everyone", "no more bosses, just loot", "let's see if the rng loves us today",
    "my bank is ready", "let's go look at our chests", "she's dead, the loot is ours",
    "{owner}, ready to loot?", "group prayer for a purple", "that was the hard part. now the fun part",
    "the vault awaits",
  ],
  reply: [
    "right behind you", "let's go!", "purple or riot", "i call dibs on the scythe", "please rng",
    "finally", "i'm running", "don't jinx it", "i've got a good feeling", "just give me a vial of blood, i'm used to it",
    "watch it be runes again", "here we go", "come on purple", "last one there gets the cabbage",
    "i'm not even tired, i'm excited", "time to get paid", "deserved after that", "my chest better glow",
    "loot loot loot", "on my way", "the throne can wait, the chest can't", "say a prayer to the rng gods",
    "i'll take a hilt, i'm not picky", "best part of the raid", "gogogo",
  ],
};
/**
 * Ticks after their owner goes through the passage before each follows (kofi: a few apart, as people
 * go), and how long one may take getting to it before it goes through from where it is.
 */
const PASSAGE_DELAY = [2, 14];
const VAULT_PASSAGE_DELAY = [1, 3];
/**
 * The Bloat (Wiki, Theatre of Blood/Strategies): weak to melee, slash above all, and undead - everyone
 * melees it with the Salve amulet (ei). The tank its Torva and scythe; the void bots their melee void
 * (helm, tentacle, avernic defender; kofi gave them melee for this).
 */
const BLOAT_GEAR = {
  mdps: ["TORVA_FULL_HELM", "TORVA_PLATEBODY", "TORVA_PLATELEGS", "INFERNAL_MAX_CAPE_2", "SALVE_AMULET_EI_", "SCYTHE_OF_VITUR"],
  mfrz: ["VOID_MELEE_HELM", "FIRE_MAX_CAPE", "SALVE_AMULET_EI_", "ABYSSAL_TENTACLE", "AVERNIC_DEFENDER"],
  mage: ["VOID_MELEE_HELM", "FIRE_MAX_CAPE", "SALVE_AMULET_EI_", "ABYSSAL_TENTACLE", "AVERNIC_DEFENDER"],
  rdps: ["VOID_MELEE_HELM", "FIRE_MAX_CAPE", "SALVE_AMULET_EI_", "ABYSSAL_TENTACLE", "AVERNIC_DEFENDER"],
};
/**
 * While it's down (32 ticks, the stomp on the 30th): in on it, then away out of its sight from this tick
 * of the down on - the stomp hits all it can see (Wiki: run after the last hit, unless it's below 3%).
 */
const BLOAT_LEAVE_AT = 22;
/** Ticks the Bloat lies down for before it walks again (Bloat.SLEEP.ticks; Wiki). */
const BLOAT_DOWN_TICKS = 32;
/** At the Bloat they keep above this (its stomp hits up to 80 of 99), and sip a stamina below RUN_LOW run energy (Wiki: a stamina from the chest). */
const BLOAT_EAT_AT = 0.7;
const RUN_LOW = 30;
const BLOAT_STAY_BELOW = 0.03;
/** How far ahead (ticks) a hiding tile must stay out of its sight as it walks, and how far a bot looks for one. */
const BLOAT_LOOKAHEAD = 5;
const BLOAT_HIDE_RANGE = 9;
/**
 * Each its own moment, as people react (kofi: not like bots): in on a down 0-2 ticks after it shuts
 * down, out 0-2 ticks before BLOAT_LEAVE_AT.
 */
const BLOAT_REACT = [0, 2];
const PASSAGE_GIVE_UP = 20;
/** Ticks each stands at the next room's entrance after arriving before heading on to its barrier. */
const ARRIVE_LINGER = [1, 5];
/**
 * Where they wait before each room's barrier, as on the Maiden's stairs. The Bloat: the corridor in from
 * its entrance (3322, 4448) runs west along y 4446-4449 to its barrier just west of x 3305 (walls mapped).
 */
// The Nylocas: the floor just north of its barrier (3295-3296, 4255; mapped on the test server), kofi: stand
// round it as at the other two.
const BARRIER_WAIT = {
  BLOAT: { minX: 3305, maxX: 3306, minY: 4446, maxY: 4449 },
  NYLOCAS: { minX: 3292, maxX: 3299, minY: 4256, maxY: 4259 },
  // Sotetseg: in from his room's entrance (3279, 4293), the floor just south of his barrier (3278-3281, 4307;
  // cache, scanned on the test server); they follow their owner through it (BARRIER). His fight isn't built yet.
  SOTETSEG: { minX: 3277, maxX: 3282, minY: 4302, maxY: 4305 },
  // Xarpus: up from his room's entrance (3170, 4375, floor 1) to just south of his barrier (y 4379). His fight
  // isn't built yet: they follow their owner in and stand.
  XARPUS: { minX: 3168, maxX: 3172, minY: 4376, maxY: 4378 },
  // Verzik: no barrier - her room is walked into (Verzik.onArrive) and everyone in it joins when the leader
  // talks to her (Verzik.onStart). kofi: they wait near her, walking about in pre-fight talk as at every boss -
  // the floor a few tiles south of her throne (3166, 4323). Her fight isn't built yet.
  VERZIK: { minX: 3162, maxX: 3174, minY: 4313, maxY: 4317 },
};
/**
 * Each room's barrier (west of the waiting tiles, face 1: entered from the east) and how many ticks after
 * their owner passes it each bot follows - the Bloat 1-2 (kofi: straight after him; the Maiden keeps
 * FOLLOW_DELAY).
 */
const BARRIER = {
  BLOAT: { x: 3304, minY: 4446, maxY: 4449, face: 1, follow: [1, 2] },
  // Across the north doorway (y 4255, entered from the north: face 0 crosses north-south).
  NYLOCAS: { y: 4255, minX: 3295, maxX: 3296, face: 0, from: "north", follow: [1, 3] },
  // Sotetseg (kofi: the same bots in with him): across y 4307 (3278-3281, cache), entered from the south.
  SOTETSEG: { y: 4307, minX: 3278, maxX: 3281, face: 2, from: "south", follow: [1, 3] },
  // Xarpus (as at Sotetseg, kofi): across y 4379 (3169-3171, cache), entered from the south.
  XARPUS: { y: 4379, minX: 3169, maxX: 3171, face: 2, from: "south", follow: [1, 3] },
};
/**
 * The Nylocas (docs/tob-bots.md "Nylocas plan for the bots"; Wiki 4-man: 1 mage, 2 melee, 1 ranger): the
 * style each bot kills, and its WHOLE set for each style (kofi: the King switches his whole max set
 * before hitting anything in it). Void counts the style of the helm worn, so a void bot's set is its helm,
 * weapon and what goes with it. Wrong-style hits do nothing, so a bot only hits crabs of the set it has on.
 */
const NYLO_STYLE = { mdps: "melee", mfrz: "melee", rdps: "ranged", mage: "magic" };
/** Who swaps to any style for a crab nobody else is free for: the two melee (the Wiki's 4-man has two). */
const NYLO_FLEX = new Set(["mdps", "mfrz"]);
const VOID_SETS = {
  melee: ["VOID_MELEE_HELM", "FIRE_MAX_CAPE", "ABYSSAL_TENTACLE", "AVERNIC_DEFENDER"],
  ranged: ["VOID_RANGER_HELM", "DIZANAS_MAX_CAPE", "ASCENSION_CROSSBOWS"],
  magic: ["VOID_MAGE_HELM", "IMBUED_SARADOMIN_CAPE", "OCCULT_NECKLACE", "TUMEKENS_SHADOW"],
};
const NYLO_GEAR = {
  mdps: {
    melee: ["TORVA_FULL_HELM", "TORVA_PLATEBODY", "TORVA_PLATELEGS", "INFERNAL_MAX_CAPE_2", "AMULET_OF_BLOOD_FURY", "SCYTHE_OF_VITUR"],
    ranged: ["MASORI_MASK_F_", "MASORI_BODY_F_", "MASORI_CHAPS_F_", "DIZANAS_MAX_CAPE", "NECKLACE_OF_ANGUISH", "TWISTED_BOW"],
    magic: ["ANCESTRAL_HAT", "ANCESTRAL_ROBE_TOP", "ANCESTRAL_ROBE_BOTTOM", "IMBUED_SARADOMIN_CAPE", "OCCULT_NECKLACE", "TUMEKENS_SHADOW"],
  },
  mfrz: VOID_SETS,
  mage: VOID_SETS,
  rdps: { ...VOID_SETS, ranged: [...VOID_SETS.ranged, "NECKLACE_OF_RUPTURE"] },
};
/** On a clump (2+ of the style in one 3x3, kofi): the ranger's chins, the mage's Ice Barrage from the Kodai and ward. */
const NYLO_CLUMP = { rdps: ["VOID_RANGER_HELM", "DIZANAS_MAX_CAPE", "NECKLACE_OF_RUPTURE", "BLACK_CHINCHOMPA"], mage: ["VOID_MAGE_HELM", "IMBUED_SARADOMIN_CAPE", "KODAI_WAND", "ELIDINIS_WARD_F_"] };
/**
 * The King on a group (kofi), his whole set for it: Ice Barrage from the Kodai on magic crabs (never the shadow on
 * 2+), the chins he's given at the Nylocas on ranged ones, the scythe on melee ones.
 */
const KING_CLUMP = {
  magic: ["ANCESTRAL_HAT", "ANCESTRAL_ROBE_TOP", "ANCESTRAL_ROBE_BOTTOM", "IMBUED_SARADOMIN_CAPE", "OCCULT_NECKLACE", "KODAI_WAND"],
  ranged: ["MASORI_MASK_F_", "MASORI_BODY_F_", "MASORI_CHAPS_F_", "DIZANAS_MAX_CAPE", "NECKLACE_OF_ANGUISH", "BLACK_CHINCHOMPA"],
  melee: ["TORVA_FULL_HELM", "TORVA_PLATEBODY", "TORVA_PLATELEGS", "INFERNAL_MAX_CAPE_2", "AMULET_OF_BLOOD_FURY", "SCYTHE_OF_VITUR"],
};
/** Below this a pillar is in danger: the King on the crabs hitting pillars before the biggest groups. */
// kofi (2026-11-06): 350 - at 200 the team reacted once a pile of crabs had already built on it and the pillars fell.
const PILLAR_DANGER = 350;
/** The chins the King is given for the Nylocas only (kofi): his next room's restock takes them back. */
const KING_NYLO_CHINS = 300;
/** A bot's clump set for `style`, or null. */
// Any bot on a magic crab barrages it from the Kodai (kofi, 2026-11-06: no more Tumeken's shadow at the Nylocas).
const clumpSet = (role, style) => (role === TANK_ROLE ? KING_CLUMP[style] : style === "magic" ? NYLO_CLUMP.mage
  : style === NYLO_STYLE[role] ? NYLO_CLUMP[role] : null) ?? null;
/**
 * Where each stands between kills (the arena is 3289-3301, 4242-4254). Wiki (Roles): the meleer on the
 * western side, the melee freezer on the eastern side; the ranger and mage round the middle.
 */
const NYLO_SPOTS = { mdps: { x: 3292, y: 4247 }, mfrz: { x: 3298, y: 4247 }, rdps: { x: 3295, y: 4250 }, mage: { x: 3294, y: 4245 } };
/**
 * Sotetseg (docs/tob-bots.md "Sotetseg"): Wiki defences stab/slash/crush +30, ranged +120, magic +10 (magic
 * level 150) - so the void bots in their void mage with Tumeken's shadow, the King beside him with the scythe
 * (Wiki: the scythe first of the melee weapons). Each a set it puts all on before it hits.
 */
const SOTE_GEAR = {
  mdps: ["TORVA_FULL_HELM", "TORVA_PLATEBODY", "TORVA_PLATELEGS", "INFERNAL_MAX_CAPE_2", "AMULET_OF_BLOOD_FURY", "SCYTHE_OF_VITUR"],
  mfrz: VOID_SETS.magic,
  mage: VOID_SETS.magic,
  rdps: VOID_SETS.magic,
};
/**
 * Where each stands (he is 5x5 at 3277-3281, 4326-4330, the arena 3273-3286, 4310-4324 below him). Wiki:
 * spread out, the orbs give more time to react from further; the King beside him (the scythe).
 */
const SOTE_SPOTS = { mfrz: { x: 3285, y: 4320 }, mage: { x: 3274, y: 4320 }, rdps: { x: 3279, y: 4319 } };
/**
 * Wiki (Strategies, Sotetseg): defence specials at the start (1), after the first maze (2) and the second (3),
 * each player its two - here the King's godsword every time, the ranger's hammer 1-2, the 2nd melee 2-3, the
 * mage 1-3. His Defence comes back after each maze.
 */
const SOTE_SPECS = { mdps: [0, 1, 2], rdps: [0, 1], mfrz: [1, 2], mage: [0, 2] };
/** The maze runner waits on the third row a moment (Wiki: "a few seconds to let their teammates position themselves"). */
const MAZE_WAIT_TICKS = [4, 6];
/**
 * Xarpus (docs/tob-bots.md "Xarpus"; Wiki: Defence 250, melee +0, ranged +160, magic level 220): the King beside
 * him with the scythe (Strategies: the scythe first), the void bots in elite void ranged with the Twisted bow
 * (Strategies: "Twisted bow (elite void ranged)"; it grows with his 220 magic), on the back rows (Strategies:
 * ranged "stand on the back two rows to give the melee users space"), spread so one spit's 3x3 finds one.
 */
const XAR_GEAR = {
  mdps: ["TORVA_FULL_HELM", "TORVA_PLATEBODY", "TORVA_PLATELEGS", "INFERNAL_MAX_CAPE_2", "AMULET_OF_BLOOD_FURY", "SCYTHE_OF_VITUR"],
  mfrz: ["VOID_RANGER_HELM", "DIZANAS_MAX_CAPE", "TWISTED_BOW"],
  mage: ["VOID_RANGER_HELM", "DIZANAS_MAX_CAPE", "TWISTED_BOW"],
  rdps: ["VOID_RANGER_HELM", "DIZANAS_MAX_CAPE", "NECKLACE_OF_RUPTURE", "TWISTED_BOW"],
};
/** Their back-row spots (the arena 3163-3177, 4380-4394; he is 3168-3172, 4385-4389 once up). */
// On the arena's outer edge (kofi: the bows lay their acid round the outside first, then work inwards).
const XAR_SPOTS = { rdps: { x: 3170, y: 4380 }, mage: { x: 3163, y: 4387 }, mfrz: { x: 3177, y: 4387 } };
/** Where they wait for the exhumed: round the middle (Strategies: "stand in the centre to intercept exhumed quickly"). */
const XAR_WAIT = { mdps: { x: 3170, y: 4384 }, rdps: { x: 3167, y: 4387 }, mage: { x: 3173, y: 4387 }, mfrz: { x: 3170, y: 4390 } };
/** The King at Xarpus walks through acid when the clean way round is this many steps longer than straight there (kofi). */
const KING_DETOUR = 3;
/** Ticks after an exhumed comes up before the team reacts to it (kofi). */
const EXHUMED_REACT = [1, 3];
/** Strategies: "at least two successful hammer/maul specials before draining the remaining Defence with godsword specials". */
const XAR_HAMMERS = 2;
/**
 * Verzik (docs/tob-bots.md "Verzik"; Wiki Strategies):
 * - Phase 1: melee, weapons that hit several times (the King's scythe, the void bots' tentacle in void melee);
 *   behind a pillar for her blast (the south-west one, then east once it falls); the Dawnbringer passed down
 *   the orb order, each spending its specials and dropping it for the next.
 * - Phase 2: split either side of her (two east, two west), Protect from Missiles, off the urns' and purple
 *   ball's tiles, each its own homing nylocas in its style, the Athanatos poisoned with the dagger, and at 35%
 *   the Matomenos first with Protect from Magic. Their bows (the King his whole ranged set).
 * - Phase 3: the King beside her, the others' bows from two tiles out; prayer for what she has in the air;
 *   a yellow each, the green ball taken unless it would kill (then bounced to a teammate), away from their
 *   tornado once she's enraged.
 */
const VERZIK_GEAR = {
  melee: { mdps: NYLO_GEAR.mdps.melee, mfrz: VOID_SETS.melee, mage: VOID_SETS.melee, rdps: VOID_SETS.melee },
  ranged: { mdps: NYLO_GEAR.mdps.ranged, mfrz: XAR_GEAR.mfrz, mage: XAR_GEAR.mage, rdps: XAR_GEAR.rdps },
};
/**
 * Phase 2's spots either side of her (she sits at 3167, 4313): the King and mage west, the freezer and ranger east -
 * four tiles clear of the pillars (3161/3173 x 4306/4312/4318), which all come down as phase 2 begins (two bots
 * died to them standing beside one, tested).
 */
const VERZIK_P2_SPOTS = { mdps: { x: 3157, y: 4315 }, mage: { x: 3157, y: 4309 }, mfrz: { x: 3179, y: 4315 }, rdps: { x: 3179, y: 4309 } };
/** Her phase 1 shield this low: they head for the middle (she's down in a hit or two). */
const P1_END_HITPOINTS = 150;
/**
 * kofi's spots behind each of Verzik's pillars (marked in game with ::ts 1-12, 2026-11-03): the two tiles under each,
 * on the side nearest the middle - the first for whoever holds the Dawnbringer (dropped there), the second beside it.
 * Keyed by the pillar's tile. All checked shielded by her blast (::pillarcheck).
 */
const PILLAR_SPOTS = {
  "3161,4318": [{ x: 3163, y: 4317 }, { x: 3162, y: 4317 }],
  "3173,4318": [{ x: 3173, y: 4317 }, { x: 3174, y: 4317 }],
  "3161,4312": [{ x: 3163, y: 4311 }, { x: 3162, y: 4311 }],
  "3173,4312": [{ x: 3173, y: 4311 }, { x: 3174, y: 4311 }],
  "3161,4306": [{ x: 3163, y: 4305 }, { x: 3162, y: 4305 }],
  "3173,4306": [{ x: 3173, y: 4305 }, { x: 3174, y: 4305 }],
};
/** Her phase 2 form's size (3x3 from PHASE2_TILE; tested: her sides at x 3166 and 3170). */
const P2_SIZE = 3;
/** Ticks the dropped Dawnbringer lies on the floor before the next bot takes it, a human's reaction (kofi). */
const DAWN_PICKUP_REACT = [1, 3];
/** human_pickuptable: reaching for an item on the next tile (cache seq 832). */
const REACH_PICKUP_ANIMATION = 832;
/**
 * Between phases 1 and 2 (kofi): by where she comes down (the middle, 3167, 4313), two tiles south of it, each its own
 * tile - three or more from the pillar columns either side (3161-3163, 3173-3175), which all fall then.
 */
const VERZIK_P2_WAIT = { mdps: { x: 3168, y: 4310 }, mage: { x: 3166, y: 4311 }, mfrz: { x: 3170, y: 4311 }, rdps: { x: 3167, y: 4309 } };
/** Her homing nylocas: shot from this far or more; closer, run. */
const NYLO_KEEP_AWAY = 3;
/**
 * Verzik phase 2 below 35% (kofi: two on the crabs, two on her): the mage takes the west red crab, the ranger the
 * east one - each only its own side, so nobody crosses past her (they were slammed switching crabs). The King and the
 * freezer stay on her.
 */
const CRAB_SIDE = { mage: "west", rdps: "east" };
/** The poisoned dagger (Wiki: one poisoned hit and the Athanatos bursts on her). */
const POISON_DAGGER = "DRAGON_DAGGER_P_PLUS_PLUS_";
/** A teammate's homing nylocas: noticed this many ticks after it appears (a person's reaction). */
const CHASER_REACT = [1, 3];
/** Which side of her a tile is on: -1 west of her, 1 east, 0 level with her (kofi: they crossed past her and were slammed). */
function sideOfBoss(boss, tile) {
  if (!boss) return 0;
  const x = boss.getLocation().getX();
  const size = Math.max(1, boss.getSize?.() ?? 1);
  return tile.x < x ? -1 : tile.x > x + size - 1 ? 1 : 0;
}
/** Ticks after the last pillar comes down (its rubble hits a tick later) before they leave the middle. */
const PILLAR_SETTLE = 3;
/** Ticks after a surge sip before the next Dawnbringer cast, so the drink is seen (the drink animation, 829). */
const SURGE_HOLD = 2;
/**
 * The last Dawnbringer, left for its owner behind a pillar with two more average hits in it (kofi: it was taken past a
 * pillar with two hits left to the next one - the old rule wanted two of her hardest, 120).
 */
const LAST_DAWN_KEEP = 50;
/** Hidden from her blast this many ticks before it and till its hit has landed (2 ticks after). */
const BLAST_HIDE = { before: 3, after: 2 };
/** Below this share of hitpoints a green ball at it is bounced (Wiki: up to 74% of its hitpoints). */
// Always passed on (kofi: the King took it from 87 and died) - each pass is 0-15, a take 74; 1.01 = always.
const GREEN_BOUNCE_BELOW = 1.01;
/** With the green ball on it, kept up from here (its own level: the pass-on rule above isn't an eating one). */
const GREEN_EAT_AT = 0.85;
/** Its tornado this close (tiles): away from it. */
const TORNADO_RUN = 3;
/** The shadow's reach (MagicCombatMethod.attackDistance): from the big ball's stack, no closer. */
const SHADOW_REACH = 10;
/** At Sotetseg they keep above the big ball's share (188 over five) and his 45 melee. */
const SOTE_EAT_AT = 0.6;
/** The Obligator's Smash, its 3-tick style (Obligator.plugin SMASH_FIGHT_TYPE_INDEX). */
const OBLIGATOR_SMASH = 2;
/** Ticks after a crab spawns before the team reacts to it (kofi): then it's hit down its lane as it walks in. */
const NYLO_REACT = [1, 3];
/** A crab this close to blowing up (52 ticks alive) isn't worth starting on. */
const NYLO_EXPLODE_SKIP = 49;
/** Kill order: on the team, on a pillar, big, walking in. */
const NYLO_PRIORITY = { players: 0, pillar: 1, big: 2, lane: 3 };
/** Vasilias: each form's set swapped and its first hit this many ticks after a change (as people react). */
const VASILIAS_REACT = [0, 2];
/** Round the middle where he lands (kofi): the melee beside him, the ranger and mage a few tiles out. */
const VASILIAS_SPOTS = { mdps: { x: 3298, y: 4248 }, mfrz: { x: 3293, y: 4248 }, rdps: { x: 3295, y: 4253 }, mage: { x: 3291, y: 4250 } };
/** Ticks after the kill before each heads out, chatting till then: a few apart, as people go (kofi). */
const EXIT_DELAY = [5, 12];
/** At a supply chest on the way out: ticks it stands there, the most it tries to get to it, and the reach it plays. */
const CHEST_TICKS = [2, 4];
const CHEST_GIVE_UP = 20;
const CHEST_ANIMATION = 832;
/** Ticks before each sets off from the entrance, and before it gives up a waiting tile it can't reach. */
const START_DELAY = [1, 6];
const STUCK_TICKS = 10;
/** At the Bloat, the longest a bot waits at the barrier for it to walk round the far side (a lap is ~40 ticks). */
const ENTRY_WAIT_MAX = 40;
/** Once it's round the far side, ticks each waits before going in, so they don't all go at once. */
const ENTRY_STAGGER = [0, 3];
/** Ticks of its walk ahead the barrier must stay out of its sight for a bot to go in (its hide is a few steps). */
const ENTRY_LOOKAHEAD = 6;
/** Ticks after their owner crosses before each heads through the barrier after them. */
const FOLLOW_DELAY = [1, 6];
const FOLLOW_GIVE_UP = 20;
/** Ticks after their owner crosses that a conversation still going may run on into the fight. */
const FIGHT_TALK_TICKS = 25;
/** King of TOB's calls (Team.call): ticks at least between two, his small talk every AMBIENT_GAP. */
const CALL_GAP = 4;
/** At most this long after his last call before an urgent one, and ticks ahead of the bots' leaving he calls it. */
const URGENT_GAP = 1;
const LEAVE_CALL_LEAD = 2;
const AMBIENT_GAP = [18, 32];
/** A late freeze called out at most this often (Team.noteMistake). */
const LATE_CALL_GAP = 10;
/** Her Defence at or under which the specs have done their work (from 200). */
const SPECS_DONE_DEFENCE = 50;
/** The Bloat's stomp, on the 30th tick of its down (Bloat.SLEEP.stomp; Wiki). */
const BLOAT_STOMP_TICK = 30;
/** A bot in the Bloat's sight (its flies) called out at most this often. */
const FLIES_CALL_GAP = 12;
/** Her share of hitpoints his "finish her" call comes at. */
const LOW_SHARE = 0.2;
/** His closing word on a conversation now and then (King.ENDERS), and how often he joins one as a listener. */
const ENDER_CHANCE = 0.3;
const KING_JOINS = 0.4;

const teams = new Map();
let api = null;
let core = null;

const randomInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const chance = (p) => Math.random() < p;

function item(name) {
  const id = core.ItemIdentifiers[name];
  if (!Number.isInteger(id)) throw new Error(`[tob bots] no item ${name}`);
  return id;
}

/** Every dose of a potion, highest first. */
function doses(prefix) {
  return [4, 3, 2, 1].map((dose) => core.ItemIdentifiers[`${prefix}_${dose}_`]).filter(Number.isInteger);
}

function note(text) {
  if (process.env.TOB_BOTS_LOG === "0") return;
  require("fs").appendFile(require("path").join(process.cwd(), "logs", "tob-bots.log"), `${new Date().toISOString().slice(11, 19)} ${text}\n`, () => {});
}

function isBot(player) {
  return player?.getAttribute?.(BOT_ATTRIBUTE) === true;
}

function invisible(player) {
  const query = { player, invisible: false };
  api.emitCustomEvent("admin:is-invisible", query);
  return query.invisible === true;
}

function say(player, text) {
  note(`  CHAT ${player.getUsername()}: ${Kit.speak(player, text)}`);
}

// ------------------------------------------------------------------ a bot

class TobBot {
  constructor(team, player, role) {
    this.team = team;
    this.player = player;
    this.role = role;
    // A scammer talks in the pker's voice (Roster.voiceOf) and scams with a rare (`scammer`, Split).
    this.persona = player.getUsername() === King.NAME ? King.PERSONA : Roster.voiceOf(Roster.BOT_PERSONAS[player.getUsername()] ?? "chill");
    this.scammer = Roster.BOT_PERSONAS[player.getUsername()] === "scammer";
    this.nextConsume = 0;
    this.specialsDone = false;
    this.freezing = false;
    this.claim = null;
    // Each sets off from the entrance at its own moment (kofi: not all running as one).
    this.startAt = team.tick + randomInt(...START_DELAY);
  }

  think(text) {
    note(`  ${this.player.getUsername()} (${this.role}): ${text}`);
  }

  slotOf(ids) {
    const items = this.player.getInventory().getItems();
    for (let slot = 0; slot < items.length; slot++) if (ids.includes(items[slot]?.getId?.())) return slot;
    return -1;
  }

  use(ids) {
    const slot = this.slotOf(ids);
    if (slot < 0) return false;
    const id = this.player.getInventory().getItems()[slot].getId();
    core.ItemActionPacketListener.handleAction(this.player, core.Inventory.INTERFACE_ID, id, slot, 1);
    this.nextConsume = this.team.tick + CONSUME_TICKS;
    return true;
  }

  wearing(name) {
    const worn = this.player.getEquipment().getItems();
    return worn.some((entry) => entry?.getId?.() === item(name));
  }

  /** Puts on whatever of `names` it carries (a two-handed weapon first takes the off-hand off). */
  wear(names) {
    let changed = false;
    for (const name of names) {
      if (this.wearing(name)) continue;
      const slot = this.slotOf([item(name)]);
      if (slot < 0) continue;
      core.EquipPacketListener.equip(this.player, item(name), slot, core.Inventory.INTERFACE_ID);
      changed = true;
    }
    // Out of its magic weapon: a barrage still loaded (queued, not cast) is dropped - left loaded it went
    // out later from the scythe or the crossbows (kofi saw the tank barrage her in Torva, a ranger in
    // ranged void).
    const weapon = this.player.getEquipment().getItems()[core.Equipment.WEAPON_SLOT]?.getId?.();
    if (!MAGIC_WEAPONS.some((magic) => item(magic) === weapon) && this.player.getCombat().getCastSpell?.()) this.player.getCombat().setCastSpell(null);
    return changed;
  }

  // ---------------------------------------------------------------- pre-fight

  /**
   * Waiting on the red stairs before her barrier (kofi: on their own, not following their owner):
   * its own free tile there, a new one now and then, never a teammate's. Each sets off from the
   * entrance at its own moment (startAt), running; once there it walks about. A tile it can't get to
   * (STUCK_TICKS without arriving) is given up for another.
   */
  waitOnStairs(room) {
    if (this.team.tick < this.startAt) return;
    this.waitIn(room, STAIRS);
  }

  /** On its own free tile in `box`, a new one now and then, never a teammate's (the stairs, the passage). */
  waitIn(room, box) {
    const team = this.team;
    if (this.waitBox !== box) {
      this.waitBox = box;
      this.spot = null;
    }
    const at = Shared.tileOf(this.player);
    const moving = this.player.getMovementQueue().isMovings?.();
    const stuck = this.spot && !moving && (at.x !== this.spot.x || at.y !== this.spot.y) && team.tick - this.pickedAt > STUCK_TICKS;
    if (!this.spot || stuck || team.tick >= (this.moveAt ?? 0)) {
      const taken = new Set(team.bots.filter((bot) => bot !== this && bot.spot).map((bot) => key(bot.spot)));
      if (stuck) taken.add(key(this.spot));
      const free = [];
      for (let x = box.minX; x <= box.maxX; x++) {
        for (let y = box.minY; y <= box.maxY; y++) {
          // A box on another floor than the room says so (Xarpus' exit, floor 1, waited in while the next room is built).
          const tile = { x, y, z: box.z ?? room.def.entrance.z };
          if (!taken.has(key(tile)) && Shared.floorFree(room.area, tile)) free.push(tile);
        }
      }
      if (free.length) this.spot = pick(free);
      this.pickedAt = team.tick;
      this.moveAt = team.tick + randomInt(...STAIRS_MOVE);
    }
    if (this.spot && (at.x !== this.spot.x || at.y !== this.spot.y) && !moving) {
      const inBox = at.x >= box.minX && at.x <= box.maxX && at.y >= box.minY && at.y <= box.maxY;
      this.player.setRunning(!inBox);
      core.PathFinder.calculateWalkRoute(this.player, this.spot.x, this.spot.y);
    }
  }

  // ---------------------------------------------------------------- the Maiden

  fight(room) {
    const { player } = this;
    if (player.getHitpoints() <= 0 || room.raid.member(player).jailed) return;
    // Running the whole fight: it walked about on the stairs, and walked in for its godsword (kofi).
    if (!player.isRunningReturn?.()) player.setRunning(true);
    this.prayers();
    // A freeze due this very tick goes out before stepping off blood (kofi: crabs walked in while the
    // freezer dodged): the barrage is cast, and the step off comes the next tick.
    // A barrage queued and not yet gone out: it stays in its mage gear, doing nothing else, till it's cast -
    // straight back to the scythe the next tick dropped it (the tank's north freezes never went out).
    const combat = this.player.getCombat();
    if (combat.getCastSpell?.() && this.lastCast && this.team.tick - this.lastCast.at <= CAST_WAIT_TICKS && this.lastCast.target?.getHitpoints?.() > 0) return;
    if (combat.getCastSpell?.() && this.lastCast && !this.lastCast.noted && this.team.tick - this.lastCast.at > CAST_WAIT_TICKS) {
      this.lastCast.noted = true;
      this.think(`my barrage at crab ${this.lastCast.target?.__spawnIndex} never went out (magic ${this.player.getSkillManager().getCurrentLevel(core.Skill.MAGIC)})`);
    }
    const due = freezeGear(this.role) && room.maiden ? this.team.freezePlan(room).get(this) : null;
    if (due?.now && this.freeze(room)) return;
    if (this.dodge(room)) return;
    if (this.resume(room)) return;
    if (this.consume()) return;
    if (this.spread(room)) return;
    // A Matomenos that reaches her heals her twice its hitpoints (kofi: huge heals): freezing comes
    // first for the freezers, before their specials, and the melee and ranger kill one about to get there.
    if (this.freeze(room)) return;
    if (this.readyToFreeze(room)) return;
    if (this.stopLeak(room)) return;
    if (!this.specialsDone && this.specials(room)) return;
    if (this.killNylos(room)) return;
    if (this.bloodSpawns(room)) return;
    if (this.toSpot(room)) return;
    this.attack(room);
  }

  /**
   * Never stacked on a teammate unless there's nowhere else (kofi): on a shared tile it steps to its
   * own - a melee bot to another tile beside her body, the others to a free tile near, still in range.
   */
  spread(room) {
    if (this.team.tick < (this.nextSpread ?? 0) || this.player.getMovementQueue().isMovings?.()) return false;
    const here = Shared.tileOf(this.player);
    const others = this.team.bots.filter((bot) => bot !== this && bot.player.isRegistered() && room.raid.member(bot.player).inFight);
    const taken = new Set(others.map((bot) => key(Shared.tileOf(bot.player))));
    if (!taken.has(key(here))) {
      this.spreadTo = null;
      return false;
    }
    // Teammates heading for a tile have it too.
    for (const bot of others) if (bot.spreadTo) taken.add(key(bot.spreadTo));
    const melee = this.role === "mdps" || (this.role === "mfrz" && !this.freezing);
    const maiden = room.maiden;
    let best = null;
    for (let r = 1; r <= 4 && !best; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const tile = { x: here.x + dx, y: here.y + dy, z: here.z };
          if (taken.has(key(tile)) || !Shared.floorFree(room.area, tile)) continue;
          if (room.splats?.has(key(tile)) || room.trails?.has(key(tile))) continue;
          const gap = maiden ? Shared.distanceTo(maiden, tile) : 1;
          if (gap === 0 || (melee ? gap !== 1 : gap > 9)) continue;
          if (!best || Math.random() < 0.5) best = tile;
        }
      }
    }
    this.nextSpread = this.team.tick + 3;
    if (!best) return false;
    this.spreadTo = best;
    this.think(`sharing a tile - stepping to my own at ${key(best)}`);
    this.player.getCombat().clearInteraction();
    core.PathFinder.calculateWalkRoute(this.player, best.x, best.y);
    return true;
  }

  /**
   * Protect from Magic, and the offensive prayer for the weapon in hand (kofi): Zeal for melee,
   * Rigour for a bow, the crossbows or chins, Augury for a wand or staff - so a freezer prays Augury
   * to barrage and Rigour on its crossbows, and back.
   */
  prayers() {
    const { PrayerHandler, Skill } = core;
    if (this.player.getSkillManager().getCurrentLevel(Skill.PRAYER) <= 0) return;
    // The room's protection: Protect from Magic at the Maiden, Protect from Missiles at the Bloat (its flies).
    for (const prayer of [PrayerHandler[this.overhead ?? "PROTECT_FROM_MAGIC"], PrayerHandler[this.offensive()]]) {
      if (prayer != null && !PrayerHandler.isActivated(this.player, prayer)) PrayerHandler.activatePrayerPrayerId(this.player, prayer);
    }
  }

  /** The offensive prayer for the weapon in hand. */
  offensive() {
    const weapon = this.player.getEquipment().getItems()[core.Equipment.WEAPON_SLOT]?.getId?.();
    if (MAGIC_WEAPONS.some((name) => item(name) === weapon)) return "AUGURY";
    if (RANGED_WEAPONS.some((name) => item(name) === weapon)) return "RIGOUR";
    return "ZEAL";
  }

  /** Off a blood splat or trail, to the nearest clean tile beside it (Wiki: splats hurt every tick). */
  dodge(room) {
    const here = Shared.tileOf(this.player);
    // Blood flying at a tile counts as on it: off it as it's thrown, as players do, not a tick after it lands.
    const dirty = (tile) => room.splats?.has(key(tile)) || room.trails?.has(key(tile)) || room.aimed?.has(key(tile));
    if (!dirty(here)) return false;
    const taken = new Set(this.team.bots.filter((bot) => bot !== this).map((bot) => key(Shared.tileOf(bot.player))));
    let best = null;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        const tile = { x: here.x + dx, y: here.y + dy, z: here.z };
        if ((dx === 0 && dy === 0) || dirty(tile) || taken.has(key(tile)) || !Shared.floorFree(room.area, tile)) continue;
        if (room.maiden && Shared.distanceTo(room.maiden, tile) === 0) continue;
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        if (!best || distance < best.distance) best = { tile, distance };
      }
    }
    if (!best) return false;
    if (this.dodging !== key(best.tile)) this.think("on the blood - stepping off it");
    this.dodging = key(best.tile);
    // Back on what it was hitting as soon as it's off (kofi: keep attacking while dodging), from there.
    const hitting = this.player.getCombat().getTarget?.();
    // A barrage queued and not yet cast is dropped by the step: its crab is free for the plan again
    // (left marked as frozen-to-be, nobody froze it and it walked in).
    if (hitting?.isNpc?.() && this.player.getCombat().getCastSpell?.() && (hitting.__barrageAt ?? -1) >= this.team.tick) hitting.__barrageAt = null;
    // Not back onto a crab for a bot that only freezes them (the tank): its job decides, in its own set.
    if (hitting && !(FREEZE_THEN_BACK.has(this.role) && room.matomenos?.has?.(hitting))) this.afterDodge = { target: hitting, until: this.team.tick + AFTER_DODGE_TICKS };
    // The melee now and then takes a fresh side after dodging, as players do.
    if (this.role === "mdps" && Math.random() < SIDE_AFTER_DODGE) this.changeSide(room, "after the blood");
    this.player.getCombat().clearInteraction();
    core.PathFinder.calculateWalkRoute(this.player, best.tile.x, best.tile.y);
    return true;
  }

  /** Brews when low, restores for prayer or a drained stat, its boost when it wears off. */
  consume() {
    if (this.team.tick < this.nextConsume) return false;
    const { Skill } = core;
    const skills = this.player.getSkillManager();
    const hp = this.player.getHitpoints() / Math.max(1, skills.getMaxLevel(Skill.HITPOINTS));
    if (hp < (this.eatAt ?? EAT_AT) && this.use(doses("SARADOMIN_BREW"))) {
      this.think(`hp ${this.player.getHitpoints()} - sipping a brew${hp < PANIC_AT ? " (panic)" : ""}`);
      return hp < PANIC_AT;
    }
    if (hp < (this.eatAt ?? EAT_AT) && this.slotOf(doses("SARADOMIN_BREW")) < 0 && !this.outOfBrews) {
      this.outOfBrews = true;
      this.think(`OUT OF BREWS (hp ${this.player.getHitpoints()})`);
    }
    if (hp < PANIC_AT && this.use([item("ANGLERFISH")])) return true;
    const main = this.role === "mdps" ? Skill.STRENGTH : Skill.RANGED;
    const drained = skills.getCurrentLevel(main) < skills.getMaxLevel(main) - 5;
    if ((skills.getCurrentLevel(Skill.PRAYER) < 30 || drained) && this.use(doses("SUPER_RESTORE"))) {
      this.think(drained ? `stats drained${this.team.raid.room?.key === "MAIDEN" ? " by Blackstorm" : ""} - drinking a restore` : "low prayer - drinking a restore");
      return false;
    }
    const kit = Kits.KITS[this.role];
    if (kit.boost !== "IMBUED_HEART" && skills.getCurrentLevel(main) <= skills.getMaxLevel(main) + 3 && this.use(doses(kit.boost))) {
      this.think("boost wearing off - re-potting");
    }
    return false;
  }

  /**
   * Its special weapon's specials on her as the fight opens (Wiki, 4-scale: the melee and ranger hammer
   * at once, the freezers' Bandos godswords a tick after), then straight to its spot (STANDING).
   */
  specials(room) {
    const maiden = room.maiden;
    const { player } = this;
    if (!maiden || room.ticks < SPECIAL_DELAY[this.role]) return true;
    const weapon = SPECIALS[this.role];
    if (player.getSpecialPercentage() < 50 || (this.slotOf([item(weapon)]) < 0 && !this.wearing(weapon))) {
      this.specialsDone = true;
      this.wear(MAIN[this.role]);
      player.getCombat().clearInteraction();
      this.think("specials spent - to my spot");
      return false;
    }
    if (this.wear([weapon])) this.think(`${weapon === "DRAGON_WARHAMMER" ? "hammer" : "godsword"} out for her defence`);
    if (!player.isSpecialActivated()) core.CombatSpecial.activate(player);
    if (player.getCombat().getTarget?.() !== maiden) player.getCombat().attack(maiden);
    return true;
  }

/**
   * The melee and ranger, any time: a Matomenos still loose within LEAK_TILES of her is killed before
   * it gets to her (a freeze that missed, a third freezer's worth). The nearest to her first.
   */
  stopLeak(room) {
    if (FREEZE_GEAR[this.role]) return false;
    const loose = this.nylos(room).filter((nylo) => !Shared.frozen(nylo) && Shared.distanceTo(room.maiden, Shared.tileOf(nylo)) <= LEAK_TILES)
      .sort((a, b) => Shared.distanceTo(room.maiden, Shared.tileOf(a)) - Shared.distanceTo(room.maiden, Shared.tileOf(b)));
    const target = loose[0];
    if (!target) return false;
    if (this.leak !== target) this.think("a matomenos is about to reach her - killing it");
    this.leak = target;
    if (CROSSBOW_GEAR[this.role]) {
      this.wear(CROSSBOW_GEAR[this.role]);
      this.rapid();
    } else this.wear(MAIN[this.role]);
    if (this.player.getCombat().getTarget?.() !== target) this.player.getCombat().attack(target);
    return true;
  }

  /**
   * Blood spawns (kofi): the ranger kills them with its blowpipe once the Matomenos are dealt with -
   * their trails hurt and heal her - then goes back to its bow.
   */
  /** Blood spawns: every ranger (kofi: anyone with the crossbows - the ranger, the freezers ranging), each on the spawn nearest it. */
  bloodSpawns(room) {
    if (!CROSSBOW_GEAR[this.role]) return false;
    // Only those in her room - one out past the barrier had the ranger going in and out after it (kofi).
    const spawns = [...(room.bloodSpawns ?? [])].filter((spawn) => spawn.getHitpoints() > 0 && spawn.isRegistered() && Shared.tileOf(spawn).x < MAIDEN_BARRIER_X);
    if (!spawns.length) {
      if (this.onSpawns) {
        this.onSpawns = false;
        this.wear(MAIN[this.role]);
        this.player.getCombat().clearInteraction();
        this.think("blood spawns dead - back to the bow");
      }
      return false;
    }
    // One ranger a spawn, the nearest to it (kofi): the rest carry on with their own jobs.
    const target = this.team.bloodPlan(room, spawns).get(this);
    if (!target) {
      if (this.onSpawns) {
        this.onSpawns = false;
        this.wear(MAIN[this.role]);
        this.player.getCombat().clearInteraction();
      }
      return false;
    }
    if (!this.onSpawns) this.think("blood spawn near me - crossbows on it");
    this.onSpawns = true;
    this.wear(CROSSBOW_GEAR[this.role]);
    this.rapid();
    if (this.player.getCombat().getTarget?.() !== target) this.player.getCombat().attack(target);
    return true;
  }

  /**
   * The tick after stepping off her blood: on the same target again from where it stands (still in
   * reach), rather than walking back to its spot first - that cost an attack every time she threw.
   */
  resume(room) {
    const back = this.afterDodge;
    if (!back) return false;
    const alive = back.target?.getHitpoints?.() > 0 && back.target?.isRegistered?.();
    if (!alive || this.team.tick > back.until || this.player.getMovementQueue().isMovings?.()) {
      if (!alive || this.team.tick > back.until) this.afterDodge = null;
      return false;
    }
    this.afterDodge = null;
    if (this.player.getCombat().getTarget?.() !== back.target) this.player.getCombat().attack(back.target);
    // Staying here a while: its spot can wait (toSpot).
    this.holdUntil = this.team.tick + HOLD_AFTER_DODGE_TICKS;
    return true;
  }

  /** A live Matomenos it's already hitting: kept till it's dead, so its attacks aren't restarted. */
  stillOn(nylos) {
    const on = this.player.getCombat().getTarget?.();
    return nylos.includes(on) ? on : null;
  }

  /**
   * The weapon in hand on its rapid style (kofi: the blowpipe on rapid), as the combat tab picks it:
   * its own styles, the one marked rapid.
   */
  rapid() {
    const current = this.player.getFightType?.();
    if (current?.isRapid?.()) return;
    const rapid = Object.values(this.player.getWeapon?.()?.getFightType?.() ?? {}).find((type) => type?.isRapid?.());
    if (rapid) core.WeaponInterfaceManager.changeCombatStyle(this.player, rapid.getChildId());
  }

  /** The King's Nylocas crossbows on him or in his bag (given on arrival there). */
  kingBolts() {
    return this.wearing("ASCENSION_CROSSBOWS") || this.slotOf([item("ASCENSION_CROSSBOWS")]) >= 0;
  }

  /** Her Matomenos still up. */
  nylos(room) {
    return [...(room.matomenos ?? [])].filter((nylo) => nylo.getHitpoints() > 0 && nylo.isRegistered());
  }

  /**
   * A freezer's Matomenos, timed as the Wiki's strategy has it (STACK_TILES):
   * - N1 and S1 can't clump with the rest: frozen the moment they can be;
   * - the others are frozen as they step onto their side's stack tile: each barrage timed to land
   *   then, the one that catches the most loose ones round it first (Ice Barrage is a 3x3), the
   *   caster holding its barrage for one due within HOLD_TICKS. Never sooner: frozen sooner they
   *   were frozen apart; one past the stack is frozen at once.
   * The north freezer takes the north, the south freezer the south; once its own are done, it helps
   * with the other side's (Wiki: the south freezer "can freeze a 3 or 4"). Claimed so two don't cast
   * at the same one. It waits on its spot with its wand in hand while they walk in.
   *
   * The melee tank and the ranger help (HELP_FREEZE, kofi): the same choices on their own side only,
   * so two cast there and every crab reaching the stack is frozen onto it. With nothing to freeze
   * they get on with their own work - the scythe and chins on the stack, or her.
   */
  freeze(room) {
    if (!freezeGear(this.role)) return false;
    const helper = !FREEZE_GEAR[this.role];
    const north = KILL_SIDE[this.role] === "north";
    const nylos = this.nylos(room);
    const claimed = new Set(this.team.bots.filter((bot) => bot !== this && bot.claim && this.team.tick - bot.claim.at < 4).map((bot) => bot.claim.nylo));
    for (const bot of this.team.bots) if (bot !== this && bot.reserve && this.team.tick - bot.reserve.at < 2) claimed.add(bot.reserve.nylo);
    // Remembered once frozen, so one that thaws before it's dead is known for it.
    for (const nylo of nylos) if (Shared.frozen(nylo)) nylo.__frozenOnce = true;
    const loose = nylos.filter((nylo) => !Shared.frozen(nylo));
    const open = loose.filter((nylo) => !claimed.has(nylo));
    const mineOf = (list) => list.filter((nylo) => (north ? nylo.getLocation().getY() >= MAIDEN_MIDDLE_Y : nylo.getLocation().getY() < MAIDEN_MIDDLE_Y));
    // Every stack crab is anyone's (kofi: two arriving a tick or two apart beat one caster's 5-tick
    // cast): whoever's barrage lands in time takes it, its own side's first. N1/S1 stay the freezers'.
    // The tank only a thawed one.
    const thawOnly = THAW_ONLY.has(this.role);
    const pool = thawOnly ? open.filter((nylo) => nylo.__frozenOnce) : open;
    if (!pool.length) {
      if (this.freezing && !loose.length) this.freezing = false;
      return false;
    }
    const gap = (nylo) => Shared.distanceTo(room.maiden, Shared.tileOf(nylo));
    const own = (nylo) => mineOf([nylo]).length > 0;
    const byGap = (a, b) => Number(own(b)) - Number(own(a)) || gap(a) - gap(b);
    // How many loose ones one barrage at `nylo` catches (itself and those touching it).
    const caught = (nylo) => loose.filter((other) => other === nylo || splashes(nylo, other)).length;
    // On one till it's frozen (or a cast's worth of ticks has gone): switching every tick wasted casts.
    const kept = this.focus && loose.includes(this.focus.nylo) && this.team.tick - this.focus.since <= CAST_AGAIN_TICKS ? this.focus.nylo : null;
    // Ticks till each steps onto its side's stack tile (a tile a tick, diagonals as one), and till
    // this bot's barrage would land (its cooldown, then the spell's flight).
    const base = room.maiden.getLocation();
    const stackOf = (nylo) => STACK_TILES[nylo.getLocation().getY() >= MAIDEN_MIDDLE_Y ? "north" : "south"];
    const eta = (nylo) => {
      const tile = stackOf(nylo);
      const at = nylo.getLocation();
      return Math.max(Math.abs(at.getX() - (base.getX() + tile.dx)), Math.abs(at.getY() - (base.getY() + tile.dy)));
    };
    const lead = (nylo) => Math.max(0, this.player.getCombat().getAttackDelay() + core.MagicCombatMethod.hitDelay(this.player, nylo, core.CombatSpells.ICE_BARRAGE) + NPC_HIT_TICK);
    // How many ticks after it steps onto the stack the barrage would land: -1 the tile before, 0 on it, 1 the
    // tile after - each touching the stack tile, so one barrage there covers them all (STACK_WINDOW).
    const offset = (nylo) => lead(nylo) - eta(nylo);
    // A thawed one can't be frozen again till its immunity ends (FREEZE_IMMUNITY, 5 ticks): its barrage
    // timed to land after.
    const freezable = (nylo) => nylo.getTimers().left(core.TimerKey.FREEZE_IMMUNITY) <= lead(nylo);
    // A freezer keeps to its own side's stack (both south casters went north and a south crab walked in);
    // the ranger takes whichever side's is left (claims). One past its stack is anyone's.
    const anyLane = pool.filter((nylo) => !LONE_SPAWNS.includes(nylo.__spawnIndex) && freezable(nylo));
    const lane = helper ? anyLane : anyLane.filter(own);
    // Nearer her than its stack tile: already past it.
    const past = (nylo) => {
      const tile = stackOf(nylo);
      return gap(nylo) < Shared.distanceTo(room.maiden, { x: base.getX() + tile.dx, y: base.getY() + tile.dy, z: base.getZ() });
    };
    let target = null;
    let why = "";
    if (thawOnly) {
      target = kept ?? pool.filter((nylo) => freezable(nylo)).sort(byGap)[0];
      why = "its freeze ran out and it's walking at her";
      if (!target) return false;
    } else {
      // The team's plan (Team.freezePlan): each stack crab to the caster whose barrage lands as it steps
      // onto the stack, decided for all at once - each bot deciding alone, one on cooldown claimed a crab
      // it couldn't freeze in time and its barrage landed on her healing tile (kofi saw half of them late).
      const job = this.team.freezePlan(room).get(this);
      if (job && !job.now) {
        if (this.reserve?.nylo !== job.nylo) this.think(`holding my barrage - crab ${job.nylo.__spawnIndex} reaches the stack in ${job.eta}`);
        this.reserve = { nylo: job.nylo, at: this.team.tick };
        if (!helper) this.wear(FREEZE_GEAR[this.role]);
        if (this.player.getCombat().getTarget?.()) this.player.getCombat().clearInteraction();
        return true;
      }
      if (job) {
        target = job.nylo;
        why = job.thawed ? "its freeze ran out - refreezing it, then back to her" : job.lone ? "N1/S1 - they never clump, frozen at once"
          : job.urgent ? "nobody in time - frozen now"
          : caught(target) >= MULTI_FREEZE ? `${caught(target)} onto the stack - one barrage for them all` : "stepping onto the stack - frozen onto it";
        if (job.urgent && this.claim?.nylo !== target) this.team.noteMistake(this);
      }
    }
    if (helper) {
      if (!target) return false;
      if (!this.freezing) this.think(`helping freeze the ${north ? "north" : "south"} into a stack`);
      this.freezing = true;
    } else {
      if (!this.freezing) this.think(`matomenos up - freezing the ${north ? "north" : "south"}`);
      this.freezing = true;
      this.wear(FREEZE_GEAR[this.role]);
    }
    if (!target) {
      // Waiting for the next to reach the stack: barraging the frozen ones meanwhile (killNylos), or
      // with none frozen yet, on its spot with its wand in hand.
      if (nylos.some((nylo) => Shared.frozen(nylo))) return false;
      if (this.player.getCombat().getTarget?.()) this.player.getCombat().clearInteraction();
      this.toSpot(room);
      return true;
    }
    if (this.claim?.nylo !== target) this.think(`barrage: ${why} (crab ${target.__spawnIndex} at ${key(Shared.tileOf(target))}, stack in ${eta(target)}, lands in ${lead(target)}, cooldown ${this.player.getCombat().getAttackDelay()})`);
    if (this.focus?.nylo !== target) this.focus = { nylo: target, since: this.team.tick };
    this.cast(target);
    this.claim = { nylo: target, at: this.team.tick };
    this.reserve = null;
    return true;
  }

  /** Ticks till this bot's barrage on `nylo` would land: its cooldown, the spell's flight, a tick for an NPC. */
  barrageLead(nylo) {
    // Ticks till its freeze takes hold: the cast, the flight - and on an NPC the freeze holds the tick before the
    // hit shows (CombatSpell.onHitCalc), so no NPC_HIT_TICK.
    return Math.max(0, this.player.getCombat().getAttackDelay() + core.MagicCombatMethod.hitDelay(this.player, nylo, core.CombatSpells.ICE_BARRAGE));
  }

  /** Ice Barrage at `target`, again if the last cast at it is a few ticks old (a splash freezes nothing). */
  cast(target) {
    // Never a barrage in its ranged void (kofi saw one): its whole mage set on first - the void mage
    // helm counts for the +45% accuracy a sure freeze needs - or it switches this tick and casts the next.
    const gear = freezeGear(this.role) ?? [];
    this.wear(gear);
    if (!gear.every((name) => this.wearing(name))) {
      if (this.player.getCombat().getTarget?.()) this.player.getCombat().clearInteraction();
      this.think("still in my range gear - switching to mage before I cast");
      return;
    }
    if (this.player.getSpellbook?.() !== core.MagicSpellbook.ANCIENT) this.player.setSpellbook(core.MagicSpellbook.ANCIENT);
    // Augury on with the wand, before the barrage goes out (still on Rigour from the bow, the ranger's
    // freezes came out at a 32% chance).
    this.prayers();
    // Its freeze chance in this gear, for the roll as the barrage lands (Maiden.freezeMatomenos): by then
    // it's back in its ranged or melee set.
    this.player.__barrageChance = { chance: Maiden.freezeChance(this.player, target), land: core.AccuracyFormulasDpsCalc.hitChance(core.AccuracyFormulasDpsCalc.attackMagicRoll(this.player, target), core.AccuracyFormulasDpsCalc.defenseMagicRoll(target)), at: core.World.getProcessCycle() };
    if (this.player.__barrageChance.chance < 1) this.think(`not a sure freeze: ${Math.round(this.player.__barrageChance.chance * 100)}%`);
    if (this.player.getCombat().getTarget?.() === target) return;
    this.player.getCombat().castSpellOn(target, core.CombatSpells.ICE_BARRAGE);
    this.lastCast = { target, at: this.team.tick };
    // Landing then (Team.freezePlan leaves it alone till; a splash or a miss and it's planned again).
    target.__barrageAt = this.team.tick + this.barrageLead(target);
    // Those its 3x3 will catch too: the plan leaves them till it lands (a miss on one and it plans them again).
    for (const other of target.__maidenRoom?.matomenos ?? []) if (other !== target && splashes(target, other)) other.__barrageAt = target.__barrageAt;
  }

  /**
   * Just before a crab wave (her within READY_SHARE of 70%, 50% or 30%), a freezer stops shooting,
   * puts its mage gear on and waits on its spot: its first barrage then goes out the tick they appear,
   * not after a bow's cooldown and a gear swap - the early crabs got through in those ticks.
   */
  readyToFreeze(room) {
    if (!FREEZE_GEAR[this.role] || !room.maiden || this.nylos(room).length) return false;
    const next = MAIDEN_WAVES[room.form ?? 0];
    if (next == null) return false;
    const share = room.maiden.getHitpoints() / Math.max(1, room.maiden.getMaxHitpoints());
    if (share > next + READY_SHARE) {
      this.readying = false;
      return false;
    }
    if (!this.readying) this.think(`her at ${Math.round(share * 100)}% - wand ready for the crabs`);
    this.readying = true;
    this.wear(FREEZE_GEAR[this.role]);
    if (this.player.getCombat().getTarget?.()) this.player.getCombat().clearInteraction();
    this.toSpot(room);
    return true;
  }

  /** How many live Matomenos one splash at `nylo` reaches (itself and those touching it). */
  stackSize(nylos, nylo) {
    if (!nylo) return 0;
    return nylos.filter((other) => other === nylo || splashes(nylo, other)).length;
  }

  /** The frozen Matomenos with the most others round it: the clump (Wiki: barrage or chin the clump). */
  clump(nylos) {
    let best = null;
    for (const nylo of nylos.filter((each) => Shared.frozen(each))) {
      const near = nylos.filter((other) => other !== nylo && splashes(nylo, other)).length;
      if (!best || near > best.near) best = { nylo, near };
    }
    return best?.nylo ?? null;
  }

  /**
   * Her Matomenos all frozen (Wiki): the freezers barrage the clump, the ranger chins it and the melee
   * scythes it, then the strays, before they all go back to her.
   */
  killNylos(room) {
    // The tank freezes and goes straight back to her (kofi): the freezers' barrages and the ranger's chins kill the stacks.
    if (FREEZE_THEN_BACK.has(this.role)) return false;
    const nylos = this.nylos(room);
    if (!nylos.length) {
      if (this.onNylos) {
        this.onNylos = false;
        this.freezing = false;
        this.claim = null;
        this.wear(MAIN[this.role]);
        this.player.getCombat().clearInteraction();
        this.think("matomenos dead - back to my spot");
      }
      return false;
    }
    const combat = this.player.getCombat();
    // Its own side's first (KILL_SIDE: two bots a side), the other side's once its own are dead.
    const north = KILL_SIDE[this.role] === "north";
    // Frozen ones only: those still walking in are the freezers' (freeze) - the tank stays on her (kofi).
    const frozen = nylos.filter((nylo) => Shared.frozen(nylo));
    if (!frozen.length) return false;
    // The ranger works both sides (kofi): the stack thawing soonest, else the biggest.
    const ownSide = BOTH_SIDES.has(this.role) ? frozen : frozen.filter((nylo) => (north ? nylo.getLocation().getY() >= MAIDEN_MIDDLE_Y : nylo.getLocation().getY() < MAIDEN_MIDDLE_Y));
    const side = ownSide.length ? ownSide : frozen;
    // Jobs as the Wiki's teams split them: the melee and ranger on their side's stack (scythe, chins),
    // the freezers on their lone N1/S1 first (crossbows) - N1 and S1, frozen first, thaw first, and
    // chasing them left the stacks to thaw (kofi saw one heal her). Each to the rest once its own die.
    const lone = (nylo) => LONE_SPAWNS.includes(nylo.__spawnIndex) && this.stackSize(side, nylo) < MULTI_FREEZE;
    const lones = side.filter(lone);
    const stacks = side.filter((nylo) => !lone(nylo));
    // Stacks first for everyone (kofi: the mages too - a barrage there hits them all), lone N1/S1 after.
    const pool = stacks.length ? stacks : lones;
    const nearest = [...pool].sort((a, b) => Shared.distanceTo(room.maiden, Shared.tileOf(a)) - Shared.distanceTo(room.maiden, Shared.tileOf(b)))[0];
    // The one thawing soonest first (THAW_SOON), else the clump.
    // Any crab of its side about to thaw, lone or stacked, comes before the stacks (a lone N1 left till last
    // thawed and walked in).
    // The ranger chins: while there's a stack it only looks at the stacks' crabs (kofi: it crossbowed lone thawing
    // ones and left the stacks till last) - lone ones are the freezers', and the tank refreezes any that thaw.
    const watched = this.role === "rdps" && stacks.length ? stacks : side;
    const thawing = watched.filter((nylo) => Shared.frozen(nylo) && nylo.getTimers().left(core.TimerKey.FREEZE) <= THAW_SOON)
      .sort((a, b) => a.getTimers().left(core.TimerKey.FREEZE) - b.getTimers().left(core.TimerKey.FREEZE))[0];
    const clump = thawing ?? this.clump(pool) ?? nearest;
    if (thawing && this.thawing !== thawing) this.think("one's freeze is nearly out - killing it first");
    this.thawing = thawing;
    // Freezing before killing (as teams do): a caster with crabs still walking in on its side (the ranger:
    // either side) keeps its barrage ready rather than starting a 5-tick cooldown on a stack - barraging the
    // stacks, nobody was free for the next crab and it walked in. One about to thaw is still killed first.
    if (freezeGear(this.role) && !thawing) {
      const walking = nylos.some((nylo) => !Shared.frozen(nylo) && (BOTH_SIDES.has(this.role) || (nylo.getLocation().getY() >= MAIDEN_MIDDLE_Y) === north));
      if (walking) {
        if (combat.getTarget?.() && !combat.getCastSpell?.()) combat.clearInteraction();
        if (!this.waitingFreeze) this.think("crabs still walking in - barrage kept ready");
        this.waitingFreeze = true;
        return true;
      }
      this.waitingFreeze = false;
    }
    if (!this.onNylos) this.think("onto the matomenos");
    this.onNylos = true;
    // A stack (kofi): two or more under one splash - the freezers barrage it, the ranger chins it.
    // Apart: the crossbows on rapid, one at a time, so no splash is wasted on a lone crab.
    const stacked = this.stackSize(pool, clump) >= MULTI_FREEZE;
    if (FREEZE_GEAR[this.role] || this.role === "rdps") {
      const on = this.stillOn(pool);
      // The crab whose splash catches the most (kofi: the middle of the stack, as many as one hit can take);
      // one about to thaw is still in it - the best spot that also catches it. Kept on its target only
      // while that catches as many.
      const catches = (nylo) => this.stackSize(pool, nylo);
      const candidates = thawing ? pool.filter((nylo) => nylo === thawing || splashes(nylo, thawing)) : pool;
      const best = [...candidates].filter((nylo) => Shared.frozen(nylo)).sort((a, b) => catches(b) - catches(a))[0] ?? thawing ?? clump;
      const middle = on && catches(on) >= catches(best) && (!thawing || on === thawing || splashes(on, thawing)) ? on : best;
      const target = stacked || catches(best) >= MULTI_FREEZE ? middle : (thawing ?? on ?? nearest);
      if (this.aimedAt !== target) this.think(`on crab ${target.__spawnIndex} - one hit catches ${catches(target)} (the most any catches: ${catches(best)})`);
      this.aimedAt = target;
      if (this.style !== (stacked ? "splash" : "single")) this.think(stacked ? `a stack of ${this.stackSize(pool, clump)} - ${this.role === "rdps" ? "chinning" : "barraging"} it` : "they're apart - crossbow on rapid");
      this.style = stacked ? "splash" : "single";
      if (stacked && FREEZE_GEAR[this.role]) {
        this.wear(FREEZE_GEAR[this.role]);
        this.cast(target);
        return true;
      }
      if (stacked) this.wear(["VOID_RANGER_HELM", "DIZANAS_MAX_CAPE", "NECKLACE_OF_RUPTURE", "BLACK_CHINCHOMPA", "TWISTED_BUCKLER"]);
      else {
        this.wear(CROSSBOW_GEAR[this.role]);
        this.rapid();
      }
      if (combat.getTarget?.() !== target) combat.attack(target);
      return true;
    }
    // The melee scythes the frozen stack (kofi; Wiki: melee "Scythe N1/N2 stacks"): a swing hits more
    // than one of them, so with the barrages and chins on it too it dies before its freeze wears off.
    this.wear(MAIN[this.role]);
    const mine = thawing ?? this.stillOn(pool) ?? clump;
    if (combat.getTarget?.() !== mine) combat.attack(mine);
    return true;
  }

  /**
   * After the kill (kofi): talking where it stands till its exitAt (the post-fight chat goes on), then
   * back through the barrier where it came in - a walk through, as players go - and on to wait in
   * front of the passage to the next room, as on the stairs before.
   */
  afterFight(room) {
    if (this.team.tick < (this.exitAt ?? 0)) return;
    const at = Shared.tileOf(this.player);
    // Out once it's been east of the barrier (the passage corridor is west of it again).
    if (at.x > MAIDEN_BARRIER_X) this.outOfRoom = true;
    if (!this.outOfRoom) {
      const y = this.crossTile?.y ?? this.team.crossAt?.y ?? MAIDEN_GAP_Y;
      const gate = { x: MAIDEN_BARRIER_X - 1, y, z: at.z };
      if (at.x === gate.x && at.y === gate.y) {
        if (!this.leaving) this.think("out through the barrier");
        this.leaving = true;
        room.passBarrier(this.player, barrierAt(MAIDEN_BARRIER_X, y, at.z));
        return;
      }
      if (!this.player.getMovementQueue().isMovings?.()) {
        // Running out to it, as they run everywhere (kofi saw them walk).
        this.player.setRunning(true);
        core.PathFinder.calculateWalkRoute(this.player, gate.x, gate.y);
      }
      return;
    }
    if (!this.atPassage) this.think("to the passage - waiting for the next room");
    this.atPassage = true;
    this.waitIn(room, PASSAGE);
  }

  /**
   * After its owner through the passage to the next room (Team.nextRoom): waiting in the corridor till
   * its passAt, then running to the passage and through it (Raid.follow, as a player who uses it), a
   * moment at the entrance, then on to wait before the room's barrier (BARRIER_WAIT) as on the stairs.
   * Not out of her room yet, or not at the passage PASSAGE_GIVE_UP ticks on, it goes through from where it is.
   */
  toNextRoom(room) {
    const team = this.team;
    const raid = team.raid;
    if (raid.member(this.player).roomKey === room.key) {
      if (!this.arrived) {
        this.arrived = true;
        this.startAt = team.tick + randomInt(...ARRIVE_LINGER);
        this.spot = null;
        this.think(`in ${room.def.name}'s room - on to the barrier`);
        // Prayers off till the fight (kofi: they came into the Nylocas with them still on).
        core.PrayerHandler.deactivatePrayers(this.player);
        this.overhead = null;
        const kit = Kits.KITS[this.role];
        // The Dawnbringer kept through the restock (kofi: the King arrives at Verzik still holding it).
        const dawn = core.ItemIdentifiers.DAWNBRINGER;
        const hadDawn = this.player.getInventory().contains(dawn) || this.player.getEquipment().contains(dawn);
        equip(this.player, kit);
        stock(this.player, kit);
        // His bag is full (28): one brew fewer for it.
        // The King's chins for the Nylocas only (kofi): a brew out for their slot; the next room's restock clears them.
        if (room.key === "NYLOCAS" && this.role === TANK_ROLE) {
          if (this.player.getInventory().getFreeSlots() <= 0) this.player.getInventory().delete(item("SARADOMIN_BREW_4_"), 1);
          this.player.getInventory().adds(item("BLACK_CHINCHOMPA"), KING_NYLO_CHINS);
          // And the crossbows for lone ranged crabs, the Ascension bolts in his Dizana quiver (kofi), Nylocas only.
          if (this.player.getInventory().getFreeSlots() <= 0) this.player.getInventory().delete(item("SARADOMIN_BREW_4_"), 1);
          this.player.getInventory().adds(item("ASCENSION_CROSSBOWS"), 1);
          this.player.setAttribute(QUIVER_ATTRIBUTE, { id: item(Kits.QUIVER[0]), amount: Kits.QUIVER[1] });
        }
        // A surge potion each at Verzik (kofi): a third Dawnbringer special before it's passed on. A brew out if full.
        // Verzik is the longest fight and the last (kofi: the whole team died out of brews in phase 3): what's no use there
        // makes way for brews and restores, about two brews to a restore.
        if (room.key === "VERZIK") {
          let swapped = 0;
          for (const name of ["SALVE_AMULET_EI_", "DRAGON_WARHAMMER", "BANDOS_GODSWORD", "DRAGON_CLAWS", "BLACK_CHINCHOMPA"]) {
            const slot = this.slotOf([item(name)]);
            if (slot < 0) continue;
            const held = this.player.getInventory().getItems()[slot];
            this.player.getInventory().delete(item(name), held?.getAmount?.() ?? 1);
            this.player.getInventory().adds(item(swapped % 3 === 2 ? "SUPER_RESTORE_4_" : "SARADOMIN_BREW_4_"), 1);
            swapped++;
          }
          if (swapped) this.think(`at verzik - ${swapped} switch items out for brews and restores`);
        }
        // In place of a brew, never in the free slot (kofi: Free Loot Lenny wouldn't switch to the crossbows - the
        // surge filled the slot a two-handed switch needs for the defender, so no red was ever hit).
        if (room.key === "VERZIK") {
          if (this.slotOf([item("SARADOMIN_BREW_4_")]) >= 0) this.player.getInventory().delete(item("SARADOMIN_BREW_4_"), 1);
          if (this.player.getInventory().getFreeSlots() > 1) this.player.getInventory().adds(item("SURGE_POTION_4_"), 1);
        }
        // Into Verzik's room with nobody holding one (kofi went straight there, skipping Xarpus and his skeleton - no
        // Dawnbringer, so no specials and her shield barely dented): the King has it, as if he'd looted it.
        const anyoneHas = raid.players.some((pl) => pl.getInventory().contains(dawn) || pl.getEquipment().contains(dawn));
        const giveDawn = room.key === "VERZIK" && this.role === TANK_ROLE && !anyoneHas;
        if (giveDawn) this.think("no dawnbringer in the party - mine, as if from xarpus' skeleton");
        if ((hadDawn || giveDawn) && !this.player.getInventory().contains(dawn) && !this.player.getEquipment().contains(dawn)) {
          if (this.player.getInventory().getFreeSlots() <= 0) this.player.getInventory().delete(item("SARADOMIN_BREW_4_"), 1);
          this.player.getInventory().adds(dawn, 1);
        }
        this.player.getInventory().refreshItems?.();
        this.player.getEquipment().refreshItems?.();
      }
      // The vault: no standing at the entrance (kofi: off to the chests the moment everyone's in).
      if (room.key === "REWARDS") {
        this.lootChest(room);
        return;
      }
      if (team.tick < this.startAt) return;
      if (raid.member(this.player).inFight) {
        if (room.key === "BLOAT" && room.bloat && !room.isCompleted()) this.fightBloat(room);
        if (room.key === "NYLOCAS" && room.isStarted() && !room.isCompleted()) this.fightNylos(room);
        if (room.key === "SOTETSEG" && room.isStarted() && !room.isCompleted()) this.fightSotetseg(room);
        if (room.key === "XARPUS" && room.isStarted() && !room.isCompleted()) this.fightXarpus(room);
        if (room.key === "VERZIK" && room.isStarted() && !room.isCompleted()) this.fightVerzik(room);
        return;
      }
      // Their owner's through the barrier: each after them a tick or two later (BARRIER[room].follow).
      const barrier = BARRIER[room.key];
      const owner = raid.member(team.owner);
      if (barrier && owner.inFight && owner.roomKey === room.key && !raid.member(this.player).jailed && this.player.getHitpoints() > 0) {
        this.fightAt ??= team.tick + randomInt(...barrier.follow);
        if (team.tick < this.fightAt) return;
        const at = Shared.tileOf(this.player);
        // Across y (the Nylocas' north doorway, Sotetseg's from the south): its own x along it, from its side.
        if (barrier.y != null) {
          const x = this.barrierX ??= randomInt(barrier.minX, barrier.maxX);
          const near = { x, y: barrier.y + (barrier.from === "south" ? -1 : 1) };
          if (at.y !== near.y || at.x !== x) {
            if (!this.player.getMovementQueue().isMovings?.() || this.walkingTo !== key(near)) {
              this.walkingTo = key(near);
              this.player.setRunning(true);
              core.PathFinder.calculateWalkRoute(this.player, near.x, near.y);
            }
            if (team.tick - this.fightAt < FOLLOW_GIVE_UP) return;
            this.player.moveTo(Shared.loc({ ...near, z: at.z }));
          }
          room.enterFight(this.player, { x, y: barrier.y, face: barrier.face });
          this.player.setRunning(true);
          this.think("through the barrier after them - fight mode");
          return;
        }
        const y = Math.min(barrier.maxY, Math.max(barrier.minY, at.y));
        // Wiki (Bloat): in when it's on the far side of the tank - walking in its sight, its flies caught
        // the whole team at the barrier (kofi). Down (no flies), or after ENTRY_WAIT_MAX, straight in.
        const state = room.key === "BLOAT" ? room.state : null;
        // Once it has seen it clear it goes after its stagger without looking again (kofi: two of them, a tick
        // or two behind, saw it turn back towards the barrier and waited a whole lap) - the check already
        // looks ENTRY_LOOKAHEAD ticks ahead, past the stagger.
        if (state && room.bloat && !state.asleep && !this.entryCommitted && this.bloatWillSee(room, { x: barrier.x - 1, y, z: at.z }, ENTRY_LOOKAHEAD)) {
          this.entryWaitSince ??= team.tick;
          if (team.tick - this.entryWaitSince < ENTRY_WAIT_MAX) {
            if (!this.entryWaitNoted) this.think("it can see the barrier - waiting till it's round the far side");
            this.entryWaitNoted = true;
            return;
          }
        }
        // Clear after waiting: each goes a tick or two apart again, not all on the tick it's clear (kofi).
        if (this.entryWaitNoted) {
          this.entryWaitNoted = false;
          this.entryWaitSince = null;
          this.entryCommitted = true;
          this.fightAt = team.tick + randomInt(...ENTRY_STAGGER);
          return;
        }
        this.entryWaitSince = null;
        if (at.x > barrier.x + 2 || at.y !== y) this.player.moveTo(Shared.loc({ x: barrier.x + 1, y, z: at.z }));
        room.enterFight(this.player, { x: barrier.x, y, face: barrier.face });
        this.player.setRunning(true);
        this.think("through the barrier after them - fight mode");
        return;
      }
      // At Verzik the Dawnbringer in hand, ready (kofi).
      if (room.key === "VERZIK" && this.slotOf([core.ItemIdentifiers.DAWNBRINGER]) >= 0) this.wear(["DAWNBRINGER"]);
      const box = BARRIER_WAIT[room.key];
      if (box) this.waitIn(room, box);
      return;
    }
    if (this.passing) return;
    // The room it's leaving (still its raid room till it steps through): its passage and waiting spot.
    const exit = EXITS[raid.member(this.player).roomKey] ?? EXITS.MAIDEN;
    if (team.tick < this.passAt) {
      if (this.outOfRoom) this.waitIn(room, exit.wait);
      return;
    }
    const at = Shared.tileOf(this.player);
    if (!this.gate) this.gate = { x: randomInt(exit.gate.minX, exit.gate.maxX), y: randomInt(exit.gate.minY, exit.gate.maxY), z: at.z };
    const there = at.x >= exit.gate.minX && at.x <= exit.gate.maxX && at.y >= exit.gate.minY && at.y <= exit.gate.maxY;
    // Verzik's room has no barrier to be out of: they run to her door rather than go through from where they stand.
    if (there || (!this.outOfRoom && !exit.vault) || team.tick - this.passAt > PASSAGE_GIVE_UP) {
      this.passing = true;
      this.gate = null;
      this.player.getMovementQueue().reset();
      this.player.getCombat().reset();
      this.think("through the passage after them");
      raid.follow(this.player);
      return;
    }
    if (!this.player.getMovementQueue().isMovings?.() || this.walkingTo !== key(this.gate)) {
      if (exit.vault && this.walkingTo !== key(this.gate)) this.think("running for her exit - loot time");
      this.walkingTo = key(this.gate);
      this.player.setRunning(true);
      core.PathFinder.calculateWalkRoute(this.player, this.gate.x, this.gate.y);
    }
  }

  /**
   * At the Bloat (Wiki strategy): in its melee set with the Salve, Protect from Missiles up for the flies.
   * While it walks, out of its sight on the far side of the tank; when it shuts down, in on it - a special
   * first each down while it has the energy - and back out of sight before its stomp (BLOAT_LEAVE_AT).
   */
  fightBloat(room) {
    const state = room.state;
    const bloat = room.bloat;
    if (!state || bloat.getHitpoints() <= 0) return;
    if (this.player.getHitpoints() <= 0 || room.raid.member(this.player).jailed) return;
    const combat = this.player.getCombat();
    this.overhead = "PROTECT_FROM_MISSILES";
    if (!this.bloatGeared) {
      this.bloatGeared = true;
      this.think("bloat - melee gear, salve on, protect from missiles");
    }
    this.prayers();
    // Brews and restores as at the Maiden, the fight going on round them; kept higher here for the stomp.
    this.eatAt = BLOAT_EAT_AT;
    this.consume();
    // Running to hide needs run energy (two of them walked out of a down and the stomp caught them):
    // a dose of its extended stamina (kofi).
    if ((this.player.getRunEnergy?.() ?? 100) < RUN_LOW && this.team.tick >= (this.nextConsume ?? 0) && this.use(doses("EXTENDED_STAMINA_POTION"))) {
      this.think(`run energy ${this.player.getRunEnergy?.()} - a sip of extended stamina`);
    }
    const low = bloat.getHitpoints() / Math.max(1, bloat.getMaxHitpoints()) < BLOAT_STAY_BELOW;
    if (state.asleep && this.downSeen !== state.downs) {
      this.downSeen = state.downs;
      this.goAt = state.sleepTicks + randomInt(...BLOAT_REACT);
      this.leaveAt = BLOAT_LEAVE_AT - randomInt(...BLOAT_REACT);
      this.attackTile = null;
    }
    if (state.asleep && state.sleepTicks < (this.goAt ?? 0)) {
      this.hideFromBloat(room);
      return;
    }
    if (state.asleep && (state.sleepTicks < (this.leaveAt ?? BLOAT_LEAVE_AT) || low)) {
      // One special a down while there's energy for it (the tank's and freezers' godsword, the ranger's hammer).
      const special = SPECIALS[this.role];
      if (this.specDown !== state.downs && this.player.getSpecialPercentage() >= 50 && (this.wearing(special) || this.slotOf([item(special)]) >= 0)) {
        if (this.wear([special])) this.think(`it's down - ${special === "DRAGON_WARHAMMER" ? "hammer" : "godsword"} spec`);
        if (!this.player.isSpecialActivated()) core.CombatSpecial.activate(this.player);
        this.specArmed = true;
        this.specDown = state.downs;
      } else if (this.specArmed && !this.player.isSpecialActivated()) {
        this.specArmed = false;
      }
      if (!this.specArmed) this.wear(BLOAT_GEAR[this.role]);
      if (this.dodgeHands(room)) return;
      if (!this.attackingBloat) this.think("it's down - in on it");
      this.attackingBloat = true;
      // Running in on it (kofi).
      this.player.setRunning(true);
      this.hideTile = null;
      // Its own tile against it, not a teammate's (four on one tile looked like bots): there, then hit.
      const tile = this.bloatAttackTile(room);
      const here = Shared.tileOf(this.player);
      if (tile && (here.x !== tile.x || here.y !== tile.y)) {
        if (!this.player.getMovementQueue().isMovings?.() || this.walkingTo !== key(tile)) {
          this.walkingTo = key(tile);
          combat.clearInteraction();
          core.PathFinder.calculateWalkRoute(this.player, tile.x, tile.y);
        }
        return;
      }
      if (combat.getTarget?.() !== bloat) combat.attack(bloat);
      return;
    }
    if (this.attackingBloat) {
      this.attackingBloat = false;
      this.think(state.asleep ? "stomp coming - out of its sight" : "it's up - hiding from the flies");
      // Running away to safety, till it's out of its sight (kofi).
      this.escaping = true;
    }
    this.specArmed = false;
    this.wear(BLOAT_GEAR[this.role]);
    if (combat.getTarget?.()) combat.clearInteraction();
    this.hideFromBloat(room);
  }

  /**
   * Puts on its whole `names` set (kofi: the King switches every piece before he hits): true once every
   * piece it carries is on.
   */
  wearSet(names) {
    if (this.wear(names)) this.gearChangedAt = this.team.tick;
    return names.every((name) => this.wearing(name) || this.slotOf([item(name)]) < 0);
  }

  /**
   * At the Nylocas (docs/tob-bots.md): the waves by Team.nyloPlan - each bot its own style's crabs, kill
   * order on the team, on a pillar, big, walking in; then the 20 ticks before Vasilias; then Vasilias.
   */
  fightNylos(room) {
    const { player } = this;
    if (player.getHitpoints() <= 0 || room.raid.member(player).jailed) return;
    if (!player.isRunningReturn?.()) player.setRunning(true);
    // Its own jobs only: hitting back whatever hits it threw wrong-style hits (Vasilias healed off them).
    if (player.autoRetaliateReturn?.()) player.setAutoRetaliate(false);
    const combat = player.getCombat();
    if (room.vasilias) {
      this.fightVasilias(room);
      return;
    }
    // Protect from the style of whatever is attacking it (an aggressive crab, or one whose pillar fell).
    const on = [...room.nylos].filter((nylo) => nylo.getCombat?.().getTarget?.() === player);
    this.overhead = "PROTECT_FROM_" + (on.length ? { melee: "MELEE", ranged: "MISSILES", magic: "MAGIC" }[on[0].__nylo?.style] ?? "MAGIC" : "MAGIC");
    this.prayers();
    if (this.consume()) return;
    const waves = Nylocas.WAVES.length;
    if (room.wave >= waves && room.nylos.size === 0) {
      // The waves done: up to full, round the middle, the melee set on and Protect from Melee for his melee form.
      this.eatAt = 0.85;
      this.overhead = "PROTECT_FROM_MELEE";
      if (combat.getTarget?.()) combat.clearInteraction();
      if (!this.interlude) this.think("waves done - melee set on, protect from melee, round the middle");
      this.interlude = true;
      this.wearSet(NYLO_GEAR[this.role].melee);
      this.walkTo(VASILIAS_SPOTS[this.role]);
      return;
    }
    const job = this.team.nyloPlan(room).get(this);
    if (!job) {
      if (combat.getTarget?.()) combat.clearInteraction();
      this.wearSet(NYLO_GEAR[this.role][NYLO_STYLE[this.role]]);
      this.walkTo(NYLO_SPOTS[this.role]);
      return;
    }
    const { nylo, style, clump } = job;
    // The scythe's swing from the tile that catches the group (kofi): there first.
    // Already beside the crab it's on, it swings from there (kofi: one swing killed the crab beside it, the best tile
    // moved to the far side, he ran round and back) - the tile is only for getting in.
    if (clump && job.from && Shared.distanceTo(nylo, Shared.tileOf(player)) > 1) {
      const at = Shared.tileOf(player);
      // The tile picked is kept while it's within 2 of the best now (kofi: he walked to a new swing tile every tick as
      // the crabs moved, and hardly swung).
      const kept = this.swingTile && this.swingNylo === nylo && nylo.isRegistered()
        && Math.max(Math.abs(this.swingTile.x - job.from.x), Math.abs(this.swingTile.y - job.from.y)) <= 2 ? this.swingTile : null;
      if (!kept) {
        this.swingTile = job.from;
        this.swingNylo = nylo;
      }
      job.from = this.swingTile;
      if (at.x !== job.from.x || at.y !== job.from.y) {
        if (combat.getTarget?.()) combat.clearInteraction();
        this.wearSet(KING_CLUMP.melee);
        if (this.swingFor !== key(job.from)) this.think(`to ${key(job.from)} - one scythe swing catches ${job.why}`);
        this.swingFor = key(job.from);
        this.walkTo(job.from);
        return;
      }
    }
    let set = (clump && clumpSet(this.role, style)) || NYLO_GEAR[this.role][style];
    // Wiki: the scythe on bigs (all three of its hits land on a 2x2), a faster weapon on the small ones -
    // the King's Obligator on Smash, 3 ticks to the scythe's 5 (kofi; Obligator.plugin: Smash is 3 ticks).
    const smash = !clump && this.role === TANK_ROLE && style === "melee" && nylo.__nylo?.size !== "big";
    if (smash) set = set.map((name) => (name === "SCYTHE_OF_VITUR" ? "OBLIGATOR" : name));
    // Any lone ranged crab, small or big: the King's crossbows on rapid, never the bow (kofi: faster onto the next
    // one; he has them here only).
    const bolts = !clump && this.role === TANK_ROLE && style === "ranged" && this.kingBolts();
    if (bolts) set = set.map((name) => (name === "TWISTED_BOW" ? "ASCENSION_CROSSBOWS" : name));
    if (this.nyloStyle !== style && style !== NYLO_STYLE[this.role]) this.think(`switching my whole ${style} set for crab (${job.why})`);
    this.nyloStyle = style;
    // A swap waits while its last attack is still going (kofi: the mage went to the shadow mid-barrage) - it can't
    // attack again till the timer's down anyway: the last tick of it, then the swap.
    const wearingAll = set.every((name) => this.wearing(name) || this.slotOf([item(name)]) < 0);
    if (!wearingAll && combat.getAttackDelay() > 1) return;
    // The whole set on before the attack (kofi), and nothing thrown in the wrong style meanwhile.
    if (!this.wearSet(set)) {
      if (combat.getTarget?.()) combat.clearInteraction();
      const missing = set.filter((name) => !this.wearing(name));
      const note = `${style}: ${missing.join(", ")} (free slots ${player.getInventory().getFreeSlots()}, attack delay ${combat.getAttackDelay()})`;
      if (this.wearStuck !== note) this.think(`can't get my ${note}`);
      this.wearStuck = note;
      return;
    }
    this.wearStuck = null;
    if (bolts) this.rapid();
    // Always its 3-tick Smash (kofi): wielding it puts the weapon's first style back.
    if (smash) {
      const chainmace = core.WeaponInterfaces.EXTENDING_CHAINMACE.getFightType()[OBLIGATOR_SMASH];
      if (player.getFightType() !== chainmace) player.setFightType(chainmace);
    }
    if (clump && style === "magic") {
      // Never a barrage without the Kodai actually in hand (kofi: the mage "barraged" holding its Ascension crossbows
      // and hit nothing - a set counts an item it doesn't carry as on). Missing altogether: the shadow instead.
      const kodai = item("KODAI_WAND");
      const held = player.getEquipment().getItems()[core.Equipment.WEAPON_SLOT]?.getId?.();
      if (held !== kodai) {
        if (this.slotOf([kodai]) >= 0) {
          this.wear(["KODAI_WAND", "ELIDINIS_WARD_F_"]);
          this.gearChangedAt = this.team.tick;
          return;
        }
        if (this.noKodaiSaid !== nylo) this.think("no kodai - shadow instead");
        this.noKodaiSaid = nylo;
        if (this.wearSet(NYLO_GEAR[this.role].magic) && combat.getTarget?.() !== nylo) combat.attack(nylo);
        return;
      }
      // The wand and ward on first, the barrage the tick after (kofi saw the barrage go out, then the switch).
      if (this.team.tick <= (this.gearChangedAt ?? -1)) return;
      if (!this.lastCast || this.lastCast.target !== nylo || this.team.tick - this.lastCast.at >= CAST_AGAIN_TICKS) {
        combat.castSpellOn(nylo, core.CombatSpells.ICE_BARRAGE);
        this.think(`barrage at ${key(Shared.tileOf(nylo))} (${nylo.getHitpoints()} hp, ${nylo.__nylo?.style ?? "?"})`);
        this.lastCast = { target: nylo, at: this.team.tick };
      }
      return;
    }
    if (combat.getTarget?.() !== nylo) combat.attack(nylo);
  }

  /** Walking to `tile` unless there or already on the way. */
  walkTo(tile) {
    const at = Shared.tileOf(this.player);
    if (!tile || (at.x === tile.x && at.y === tile.y)) return false;
    if (this.player.getMovementQueue().isMovings?.() && this.walkingTo === key(tile)) return true;
    // Verzik's phase 3: round her webs, never over one (kofi: they walked into webs).
    if (this.webRoom?.webs?.size && this.webRoute(this.webRoom, tile)) return true;
    this.walkingTo = key(tile);
    core.PathFinder.calculateWalkRoute(this.player, tile.x, tile.y);
    return true;
  }

  /** Ticks till a hit it starts now lands: its cooldown, then the style's flight (Wiki: magic 1+(1+d)/3, ranged 1+(3+d)/6, melee 0) and the NPC's tick. */
  hitLead(target) {
    const combat = this.player.getCombat();
    const d = Shared.distanceTo(target, Shared.tileOf(this.player));
    const style = this.vasiliasSet;
    // A tick more for a projectile than the Wiki formula: tested, the shadow's hits thrown on time still
    // landed on the tick he changed (and healed him).
    const flight = style === "magic" ? 2 + Math.floor((1 + d) / 3) : style === "ranged" ? 2 + Math.floor((3 + d) / 6) : 0;
    return Math.max(0, combat.getAttackDelay()) + flight + NPC_HIT_TICK;
  }

  /**
   * Vasilias (Wiki/Blert): the protection prayer for his form (kofi). Each form, every bot swaps its WHOLE set to his
   * style (kofi) and hits only once it's all on, a moment after the change; no hit that would land after
   * his next change (it's turned back on the attacker and heals him). The King's Bandos godsword in his
   * first melee form (50 Defence), then the claws. Fought round the middle where he lands (kofi).
   */
  /**
   * Sotetseg (docs/tob-bots.md): the right protection for the next ball coming at it (Protect from Magic for a
   * red one, Missiles for a grey); everyone onto the big ball's target to share it; its defence special when
   * its turn comes; the maze run or followed tile by tile; otherwise its whole set on and at him from its spot.
   */
  fightSotetseg(room) {
    const { player } = this;
    if (player.getHitpoints() <= 0 || room.raid.member(player).jailed) return;
    if (!player.isRunningReturn?.()) player.setRunning(true);
    if (player.autoRetaliateReturn?.()) player.setAutoRetaliate(false);
    const combat = player.getCombat();
    const boss = room.sotetseg;
    if (!boss || boss.getHitpoints() <= 0) return;
    if (room.maze) {
      if (combat.getTarget?.()) combat.clearInteraction();
      this.overhead = "PROTECT_FROM_MAGIC";
      this.prayers();
      if (room.maze.runner === player) this.runMaze(room);
      else this.followMaze(room);
      return;
    }
    // A maze just ended (or the fight began): this phase's special, and the maze walk forgotten.
    if (this.sotePhase !== room.mazesDone) {
      this.sotePhase = room.mazesDone;
      this.mazeWaitUntil = null;
      this.mazeAt = -1;
      this.specDue = (SOTE_SPECS[this.role] ?? []).includes(room.mazesDone);
    }
    // The next ball to land on it decides the prayer (as a player reads the colour coming at them).
    const now = Shared.cycle();
    const next = (room.incoming ?? []).filter((ball) => ball.player === player && ball.at >= now).sort((a, b) => a.at - b.at)[0];
    this.overhead = next?.style === "ranged" ? "PROTECT_FROM_MISSILES" : "PROTECT_FROM_MAGIC";
    this.prayers();
    this.eatAt = SOTE_EAT_AT;
    if (this.consume()) return;
    // The big ball: everyone within a tile of its target, to share it (Wiki).
    const ball = room.bigBallOn;
    if (ball && ball.target !== player && room.fighters().includes(ball.target)) {
      const to = Shared.tileOf(ball.target);
      const at = Shared.tileOf(player);
      if (Math.max(Math.abs(at.x - to.x), Math.abs(at.y - to.y)) > 1) {
        if (this.ballFor !== ball.at) this.think(`big ball on ${ball.target.getUsername()} - in to share it`);
        this.ballFor = ball.at;
        if (combat.getTarget?.()) combat.clearInteraction();
        this.walkTo(to);
        return;
      }
      // Stacked: it stays till the ball lands, hitting him from where it stands - the King, out of his scythe's
      // reach, in his whole mage set with the shadow (kofi: he ran back and forth between the stack and him and
      // wasn't in it when it landed), back to the scythe once it has.
      if (this.player.getMovementQueue().isMovings?.()) this.player.getMovementQueue().reset();
      const reach = Shared.distanceTo(boss, at);
      const set = this.role === TANK_ROLE && reach > 1 ? NYLO_GEAR.mdps.magic : SOTE_GEAR[this.role];
      if (set !== SOTE_GEAR[this.role] && this.ballSet !== ball.at) this.think("out of scythe reach in the stack - mage set and shadow till the ball lands");
      this.ballSet = ball.at;
      if (!this.wearSet(set) || reach > (set === SOTE_GEAR.mdps ? 1 : SHADOW_REACH)) {
        if (combat.getTarget?.()) combat.clearInteraction();
        return;
      }
      if (combat.getTarget?.() !== boss) combat.attack(boss);
      return;
    }
    // Its defence special this phase (Wiki roles), then back to its set.
    if (this.specDue) {
      const special = SPECIALS[this.role];
      if (player.getSpecialPercentage() < 50 || (!this.wearing(special) && this.slotOf([item(special)]) < 0)) {
        this.specDue = false;
      } else {
        if (this.wearSet([special]) && !player.isSpecialActivated()) {
          core.CombatSpecial.activate(player);
          this.think(`${special === "DRAGON_WARHAMMER" ? "hammer" : "godsword"} spec - his defence`);
        }
        this.specArmed = true;
        if (combat.getTarget?.() !== boss) combat.attack(boss);
        return;
      }
    }
    if (this.specArmed && !player.isSpecialActivated()) {
      this.specArmed = false;
      this.specDue = false;
    }
    if (!this.wearSet(SOTE_GEAR[this.role])) {
      if (combat.getTarget?.()) combat.clearInteraction();
      return;
    }
    // Back to its spot (not while the big ball is on the way: it stays stacked).
    if (!ball && SOTE_SPOTS[this.role] && this.walkTo(SOTE_SPOTS[this.role])) {
      if (combat.getTarget?.()) combat.clearInteraction();
      return;
    }
    if (combat.getTarget?.() !== boss) combat.attack(boss);
  }

  /**
   * Xarpus (docs/tob-bots.md): the exhumed stood on while he feeds (Team.exhumedPlan), then off his acid and
   * from under him, the hammers then godswords on his Defence, the King's scythe beside him and the bows from
   * the back rows; once he screeches, never from the quadrant he stares at - to where he last looked - and no
   * hit landing as he turns.
   */
  fightXarpus(room) {
    const { player } = this;
    if (player.getHitpoints() <= 0 || room.raid.member(player).jailed) return;
    if (!player.isRunningReturn?.()) player.setRunning(true);
    if (player.autoRetaliateReturn?.()) player.setAutoRetaliate(false);
    const combat = player.getCombat();
    const boss = room.xarpus;
    if (!boss || boss.getHitpoints() <= 0) return;
    this.prayers();
    this.eatAt = SOTE_EAT_AT;
    if (this.consume()) return;
    const at = Shared.tileOf(player);
    if (room.phase === "recovery" || room.phase === "waiting") {
      if (combat.getTarget?.()) combat.clearInteraction();
      this.wearSet(XAR_GEAR[this.role]);
      const job = this.team.exhumedPlan(room).get(this);
      if (job) {
        if (this.exhumedFor !== key(job)) this.think(`an exhumed at ${key(job)} - standing on it`);
        this.exhumedFor = key(job);
        this.walkTo(job);
        return;
      }
      this.walkTo(XAR_WAIT[this.role]);
      return;
    }
    // Off his acid and out from under him (Wiki: 4-8 a tick on a pool, up to 9 under him).
    const unsafe = (tile) => room.pools?.has(key(tile)) || Shared.covers(boss, { ...tile, z: at.z });
    // The bows keep to the back two rows (Strategies), so their spit lands out of the melee's way; off acid two
    // tiles along them (a guide: two tiles from each impact - more spreads more acid).
    // How far in from the arena's edge (0: the outer ring).
    const ring = (tile) => Math.min(tile.x - Xarpus.ARENA.minX, Xarpus.ARENA.maxX - tile.x, tile.y - Xarpus.ARENA.minY, Xarpus.ARENA.maxY - tile.y);
    const backRows = (tile) => !XAR_SPOTS[this.role] || ring(tile) <= 1;
    if (unsafe(at)) {
      // The nearest clean tile it can get to without crossing acid (kofi: the King stepped off onto a tile walled in
      // by pools, walked over them to it and was on acid again, a few times over); none, the nearest clean tile.
      // The bows lay their acid round the outside first and work inwards (kofi): the outermost clean ring they can
      // reach, the next tile along it - one ring in only once theirs is full.
      const bow = !!XAR_SPOTS[this.role];
      const safe = (bow ? this.nearestClean(room, (tile) => !unsafe(tile) && Shared.distanceTo(boss, { ...tile, z: at.z }) <= 9, ring) : null)
        ?? this.nearestClean(room, (tile) => !unsafe(tile) && backRows(tile) && (!bow || Shared.distanceTo(boss, { ...tile, z: at.z }) <= 9))
        ?? this.nearestClean(room, (tile) => !unsafe(tile))
        ?? this.safeTileNear(room, at, (tile) => !unsafe(tile));
      if (safe) {
        if (combat.getTarget?.()) combat.clearInteraction();
        if (this.dodging !== key(safe)) this.think("on the acid - stepping off it");
        this.dodging = key(safe);
        if (!this.walkClean(room, safe)) this.walkTo(safe);
        this.xarSpot = key(safe);
        return;
      }
    }
    // The melee's step back (Strategies): a tile out from beside him the tick before his spit at it, so the acid
    // lands off his side - back in after it's gone out.
    if (this.role === TANK_ROLE && room.phase === "poison") {
      const ticks = room.ticks ?? 0;
      const every = Xarpus.POISON.every;
      // His next spit: the first tick past this one, after his opening pause, on his 4-tick beat (Xarpus.tickPoison).
      let nextSpit = Math.max(ticks + 1, Xarpus.PAUSE);
      while (nextSpit % every !== 0) nextSpit++;
      const order = room.raid.players.filter((pl) => room.fighters().includes(pl));
      // His spit, or one that splatters on to him (Wiki: the next player in orb order after the first, the next two
      // after anyone else - aimed at where he stands as it spits; kofi kept seeing acid beside Xarpus from those).
      const index = ((room.spits ?? -1) + 1) % Math.max(1, order.length);
      const next = order.slice(index + 1).concat(order.slice(0, index)).slice(0, index === 0 ? 1 : 2);
      const mine = order[index] === player || next.includes(player);
      // Somewhere beside him with a clean tile to step back onto (tested: once his step-back tiles were all acid he
      // stood still and the splatters landed beside Xarpus): along his side to one that has, ready for the next.
      const outFrom = (tile) => this.safeTileNear(room, tile, (each) => !unsafe(each) && Shared.distanceTo(boss, { ...each, z: at.z }) === 2, 1);
      if (Shared.distanceTo(boss, at) <= 1 && this.stepBackSpit == null && !outFrom(at)) {
        const ready = this.nearestClean(room, (tile) => !unsafe(tile) && meleeTile(boss, { ...tile, z: at.z }) && !!outFrom(tile));
        if (ready) {
          if (combat.getTarget?.()) combat.clearInteraction();
          if (this.readyAt !== key(ready)) this.think("no clean tile behind me - along his side to one with room to step back");
          this.readyAt = key(ready);
          this.walkClean(room, ready);
          return;
        }
      }
      // Two ticks out (kofi: he'd stopped dodging - tested, his step went the very tick the spit was thrown, so it
      // was aimed at the tile beside Xarpus and landed there as he stepped back in).
      if (mine && nextSpit - ticks <= 2 && Shared.distanceTo(boss, at) <= 1) {
        const out = this.safeTileNear(room, at, (tile) => !unsafe(tile) && Shared.distanceTo(boss, { ...tile, z: at.z }) === 2, 2);
        if (out) {
          if (combat.getTarget?.()) combat.clearInteraction();
          if (this.stepBackFor !== nextSpit) this.think("a spit's coming my way - a step back so it lands off his side");
          this.stepBackFor = nextSpit;
          this.stepBackSpit = (room.spits ?? -1) + 1;
          this.stepFrom = at;
          this.walkClean(room, out);
          return;
        }
      }
      // Out there till that spit has gone out at it, then straight back to the tile it left (kofi: waiting on the
      // step-back tile, the spit landed on him there - he stood in his own acid every time).
      if (this.stepBackSpit != null && (room.spits ?? -1) < this.stepBackSpit) {
        if (combat.getTarget?.()) combat.clearInteraction();
        return;
      }
      this.stepBackSpit = null;
      if (this.stepFrom) {
        // Back in onto a clean tile he can hit from (kofi: he ran back onto acid, at the corners most): the one he
        // left if it's clean, else a clean side tile one step from here; neither, his side search below.
        const left = this.stepFrom;
        const clean = (tile) => !unsafe(tile) && meleeTile(boss, { ...tile, z: at.z });
        const back = clean(left) ? left : this.safeTileNear(room, at, clean, 1);
        this.stepFrom = null;
        if (back && (back.x !== at.x || back.y !== at.y)) {
          if (combat.getTarget?.()) combat.clearInteraction();
          // One tile back: that single step (it crosses nothing); further, round any acid.
          if (Math.max(Math.abs(back.x - at.x), Math.abs(back.y - at.y)) === 1) {
            this.player.getMovementQueue().reset();
            this.player.getMovementQueue().addSteps(Shared.loc(back));
            return;
          }
          if (this.walkClean(room, back)) return;
        }
      }
    }
    // The screech: never from the quadrant he stares at - to the one he last looked at (Strategies).
    if (room.phase === "counter") {
      const staring = Xarpus.QUADRANTS[room.staring];
      if (staring?.inside(at)) {
        if (combat.getTarget?.()) combat.clearInteraction();
        const to = room.lastStared && room.lastStared !== room.staring ? room.lastStared : Object.keys(Xarpus.QUADRANTS).find((name) => name !== room.staring);
        const melee = this.role === TANK_ROLE;
        const tile = this.safeTileNear(room, at, (tile) => Xarpus.QUADRANTS[to].inside(tile) && !unsafe(tile)
          && (melee ? Shared.distanceTo(boss, { ...tile, z: at.z }) === 1 : Shared.distanceTo(boss, { ...tile, z: at.z }) <= 9), 12);
        if (this.quadrantMove !== room.staring) this.think(`he's staring at my quadrant - over to ${to}`);
        this.quadrantMove = room.staring;
        if (tile && !this.walkClean(room, tile)) this.walkTo(tile);
        return;
      }
      // No hit landing as he turns (he may turn to this quadrant next): only the swing about to go out is held,
      // the tick before he turns (kofi) - counting the weapon's cooldown as well held every swing, and dropping
      // the target each tick reset it, so they never hit him at all.
      const toTurn = Xarpus.COUNTER.turnTicks - ((room.ticks ?? 0) % Xarpus.COUNTER.turnTicks);
      this.vasiliasSet = this.role === TANK_ROLE && !this.xarBow ? "melee" : "ranged";
      const delay = Math.max(0, combat.getAttackDelay());
      if (delay <= 1 && this.hitLead(boss) >= toTurn) {
        if (combat.getTarget?.()) combat.clearInteraction();
        return;
      }
    }
    // His Defence (Strategies): two hammers first, then the godswords.
    const special = SPECIALS[this.role];
    const hammersDone = (this.team.xarHammers ?? 0) >= XAR_HAMMERS || !this.team.bots.some((bot) => bot.role === "rdps" && bot.player.getSpecialPercentage() >= 50 && bot.player.isRegistered());
    const myTurn = room.phase === "poison" && (special === "DRAGON_WARHAMMER" || hammersDone) && !this.xarSpecDone;
    if (myTurn && player.getSpecialPercentage() >= 50 && (this.wearing(special) || this.slotOf([item(special)]) >= 0)) {
      if (this.wearSet([special]) && !player.isSpecialActivated()) {
        core.CombatSpecial.activate(player);
        this.think(`${special === "DRAGON_WARHAMMER" ? "hammer" : "godsword"} spec - his defence`);
        if (special === "DRAGON_WARHAMMER") this.team.xarHammers = (this.team.xarHammers ?? 0) + 1;
        else this.xarSpecDone = true;
      }
      if (combat.getTarget?.() !== boss) combat.attack(boss);
      return;
    }
    if (this.role === TANK_ROLE && (room.phase === "poison" || room.phase === "counter") && this.kingSide(room, boss, unsafe)) return;
    if (!this.wearSet(this.xarBow ? NYLO_GEAR.mdps.ranged : XAR_GEAR[this.role])) {
      if (combat.getTarget?.()) combat.clearInteraction();
      return;
    }
    // The bows to their back-row spot (a safe tile beside it), the King straight in.
    if (XAR_SPOTS[this.role] && room.phase === "poison") {
      const spot = XAR_SPOTS[this.role];
      const here = key(at) === key(spot) || (this.xarSpot && key(at) === this.xarSpot);
      if (!here) {
        const tile = unsafe({ ...spot, z: at.z }) ? this.safeTileNear(room, { ...spot, z: at.z }, (tile) => !unsafe(tile)) : spot;
        if (tile && key(tile) !== key(at)) {
          this.xarSpot = key(tile);
          if (combat.getTarget?.()) combat.clearInteraction();
          if (!this.walkClean(room, tile)) this.walkTo(tile);
          return;
        }
      }
    }
    // Never swinging from a corner: the game would walk him round onto whatever's there (kofi: onto acid).
    if (this.role === TANK_ROLE && !this.xarBow && !meleeTile(boss, at)) {
      if (combat.getTarget?.()) combat.clearInteraction();
      return;
    }
    if (combat.getTarget?.() !== boss) combat.attack(boss);
  }

  /**
   * The King's place at Xarpus: a tile beside him he can reach over clean floor, the shortest way (kofi: he ran
   * through the acid on three sides to the side he was on, and back out hurt, with a clean side free), and not in
   * the quadrant he stares at. None left: his whole ranged set and the bow from a clean tile (xarBow). True while
   * it's walking there.
   */
  kingSide(room, boss, unsafe) {
    const at = Shared.tileOf(this.player);
    const staring = room.phase === "counter" ? Xarpus.QUADRANTS[room.staring] : null;
    const reach = this.cleanReach(room);
    const besideOk = (tile) => meleeTile(boss, tile) && !unsafe(tile) && !staring?.inside(tile);
    if (besideOk(at)) {
      this.xarBow = false;
      return false;
    }
    let best = null;
    for (const [tileKey] of reach) {
      const [x, y] = tileKey.split(",").map(Number);
      const tile = { x, y, z: at.z };
      if (!besideOk(tile)) continue;
      const steps = this.routeLength(reach, tile);
      if (!best || steps < best.steps) best = { tile, steps };
    }
    if (best) {
      if (this.xarBow) this.think("a clean side beside him again - back to the scythe");
      this.xarBow = false;
      if (this.player.getCombat().getTarget?.()) this.player.getCombat().clearInteraction();
      // A clean way round much longer than straight there: straight through (kofi: he ran round a whole square of
      // acid to reach him).
      const straight = Math.max(Math.abs(best.tile.x - at.x), Math.abs(best.tile.y - at.y));
      if (best.steps > straight + KING_DETOUR) {
        if (this.detourFor !== key(best.tile)) this.think("the clean way round is long - straight through to him");
        this.detourFor = key(best.tile);
        this.walkTo(best.tile);
        return true;
      }
      this.walkClean(room, best.tile);
      return true;
    }
    if (!this.xarBow) this.think("acid all round him - my whole ranged set and the bow from clean floor");
    this.xarBow = true;
    if (Shared.distanceTo(boss, at) <= 9 && !unsafe(at)) return false;
    for (const [tileKey] of reach) {
      const [x, y] = tileKey.split(",").map(Number);
      const tile = { x, y, z: at.z };
      if (Shared.distanceTo(boss, tile) > 9 || unsafe(tile) || staring?.inside(tile)) continue;
      this.walkClean(room, tile);
      return true;
    }
    return false;
  }

  /**
   * To `to` round Xarpus' acid and from under him: the shortest walk over clean floor in his arena (a run skips
   * no tile - Wiki: skipping over a poisoned tile still hits), stepped tile by tile. False if there is none.
   */
  walkClean(room, to) {
    const at = Shared.tileOf(this.player);
    if (at.x === to.x && at.y === to.y) return false;
    if (this.player.getMovementQueue().isMovings?.() && this.walkingTo === key(to)) return true;
    const from = this.cleanReach(room);
    if (!from.has(key(to))) return false;
    const route = [];
    for (let tile = { ...to, z: at.z }; tile && key(tile) !== key(at); tile = from.get(key(tile))) route.unshift(tile);
    this.walkingTo = key(to);
    this.stepAlong(route, 0, route.length - 1);
    return true;
  }

  /** Every tile it can walk to over clean floor from where it stands: Map tile key -> the tile before it (null here). */
  cleanReach(room) {
    const at = Shared.tileOf(this.player);
    const box = Xarpus.ARENA;
    const boss = room.xarpus;
    const clean = (tile) => tile.x >= box.minX && tile.x <= box.maxX && tile.y >= box.minY && tile.y <= box.maxY
      && !room.pools?.has(key(tile)) && !(boss && Shared.covers(boss, tile)) && Shared.floorFree(room.area, tile);
    const from = new Map([[key(at), null]]);
    const queue = [at];
    while (queue.length) {
      const here = queue.shift();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const next = { x: here.x + dx, y: here.y + dy, z: at.z };
        if (from.has(key(next)) || !clean(next)) continue;
        // A diagonal step only past clean floor either side (it's walked between them).
        if (dx && dy && (!clean({ x: here.x + dx, y: here.y, z: at.z }) || !clean({ x: here.x, y: here.y + dy, z: at.z }))) continue;
        from.set(key(next), here);
        queue.push(next);
      }
    }
    return from;
  }

  /** The clean tile `ok` takes that it can reach over clean floor in the fewest steps (not where it stands), or null. */
  nearestClean(room, ok, rank = () => 0) {
    const at = Shared.tileOf(this.player);
    const reach = this.cleanReach(room);
    const taken = new Set(this.team.bots.filter((bot) => bot !== this).map((bot) => key(Shared.tileOf(bot.player))));
    let best = null;
    for (const [tileKey] of reach) {
      if (tileKey === key(at) || taken.has(tileKey)) continue;
      const [x, y] = tileKey.split(",").map(Number);
      const tile = { x, y, z: at.z };
      if (!ok(tile)) continue;
      const order = rank(tile);
      const steps = this.routeLength(reach, tile);
      if (!best || order < best.order || (order === best.order && steps < best.steps)) best = { tile, order, steps };
    }
    return best?.tile ?? null;
  }

  /** Steps on a clean route from `reach` (cleanReach) from here to it. */
  routeLength(reach, tile) {
    let steps = 0;
    for (let at = reach.get(key(tile)); at; at = reach.get(key(at))) steps++;
    return steps;
  }

  /** The nearest floor tile to `from` that `ok` takes, out to `range` tiles, never a teammate's. */
  safeTileNear(room, from, ok, range = 4) {
    const taken = new Set(this.team.bots.filter((bot) => bot !== this).map((bot) => key(Shared.tileOf(bot.player))));
    for (let r = 1; r <= range; r++) {
      const ring = [];
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const tile = { x: from.x + dx, y: from.y + dy, z: from.z };
          if (taken.has(key(tile)) || !Shared.floorFree(room.area, tile) || !ok(tile)) continue;
          ring.push(tile);
        }
      }
      if (ring.length) return pick(ring);
    }
    return null;
  }

  /**
   * Out of Xarpus' room: the King takes the Dawnbringer from the skeleton (kofi: he specs first; then it goes
   * down the orb order, Wiki), unless someone already has it. True while he's on his way.
   */
  takeDawnbringer(room) {
    const team = this.team;
    const id = Verzik.DAWNBRINGER;
    const has = (player) => player.getInventory().contains(id) || player.getEquipment().contains(id);
    if (team.raid.players.some(has) || team.dawnTaken) return false;
    // The King takes it (kofi: he shoots first), else the first of the team in orb order.
    const king = team.bots.find((bot) => bot.role === TANK_ROLE && bot.player.isRegistered() && bot.player.getHitpoints() > 0);
    const first = king ?? team.raid.players.map((player) => team.bots.find((bot) => bot.player === player)).find(Boolean);
    if (first !== this) return false;
    team.skeleton ??= findObject(room, Verzik.OBJECT.SKELETON, Shared.tileOf(this.player), 25);
    const skeleton = team.skeleton;
    if (!skeleton) {
      team.dawnTaken = true;
      return false;
    }
    const at = Shared.tileOf(this.player);
    const spot = skeleton.getLocation();
    if (Math.max(Math.abs(at.x - spot.getX()), Math.abs(at.y - spot.getY())) > 1) {
      if (!this.player.getMovementQueue().isMovings?.()) core.PathFinder.calculateWalkRoute(this.player, spot.getX(), spot.getY());
      if ((this.dawnTries = (this.dawnTries ?? 0) + 1) > 30) team.dawnTaken = true;
      return true;
    }
    // Its bag is full (28): a brew dropped for the room (kofi). It stays in Xarpus' room - the restock at Verzik
    // tops the bag up anyway.
    if (this.player.getInventory().getFreeSlots() <= 0) {
      this.dropForRoom();
      this.roomDrop = null;
    }
    Verzik.searchSkeleton({ player: this.player, object: skeleton });
    this.player.getDialogueManager?.()?.reset?.();
    team.dawnTaken = true;
    this.think(has(this.player) ? "took the dawnbringer from the skeleton" : "couldn't take the dawnbringer from the skeleton");
    return true;
  }

  /** Verzik (docs/tob-bots.md "Verzik"), by phase. */
  fightVerzik(room) {
    const { player } = this;
    if (player.getHitpoints() <= 0 || room.raid.member(player).jailed) return;
    if (!player.isRunningReturn?.()) player.setRunning(true);
    if (player.autoRetaliateReturn?.()) player.setAutoRetaliate(false);
    const boss = room.verzik;
    if (!boss) return;
    // Her first phase over: the pillars all fall in a few ticks - straight to its phase 2 spot, clear of them.
    if (room.transition) {
      if (room.phase === 2 && VERZIK_P2_SPOTS[this.role]) {
        if (player.getCombat().getTarget?.()) player.getCombat().clearInteraction();
        this.overhead = "PROTECT_FROM_MISSILES";
        this.prayers();
        // kofi: players wait right by where she comes down for phase 2 - one tile out of her slam (kofi: they were
        // smashed as she landed), straight out from the side tile each will hit her from, one step in once she's down.
        if (this.p2Run !== room) {
          this.p2Run = room;
          this.think("her shield's down - waiting a tile out of her reach where she lands");
        }
        // The pillars fall as she rises (kofi: they were hurt walking to their phase 2 spots beside them): the middle
        // first (VERZIK_P2_WAIT), each its own tile, till the last one's rubble has hit, then out to the spot.
        if ((room.pillars?.length ?? 0) > 0) this.pillarsFellAt = null;
        else this.pillarsFellAt ??= this.team.tick;
        if (this.pillarsFellAt == null || this.team.tick - this.pillarsFellAt < PILLAR_SETTLE) {
          this.walkTo(VERZIK_P2_WAIT[this.role]);
          return;
        }
        const side = this.p2Side(room, boss, { ...Verzik.PHASE2_TILE, size: P2_SIZE });
        this.walkTo(side ? { x: side.x + side.dx, y: side.y, z: 0 } : VERZIK_P2_WAIT[this.role]);
      }
      // Into phase 3 she locks onto whoever's nearest (Wiki): the King right beside her, the rest three tiles off
      // (tested: a bow bot was nearest and she chased it all phase).
      if (room.phase === 3) {
        // She reappears on her phase 3 tile (Verzik.PHASE3_TILE, her corner; 3x3): the King beside its south side, the
        // rest four tiles or more from it.
        if (player.getCombat().getTarget?.()) player.getCombat().clearInteraction();
        const at = Shared.tileOf(player);
        const spot = Verzik.PHASE3_TILE;
        const from = (tile) => Math.max(Math.max(spot.x - tile.x, tile.x - (spot.x + 2), 0), Math.max(spot.y - tile.y, tile.y - (spot.y + 2), 0));
        if (this.role === TANK_ROLE) this.walkTo({ x: spot.x + 1, y: spot.y - 1, z: 0 });
        else if (from(at) < 4) {
          const off = this.safeTileNear(room, at, (tile) => from(tile) >= 4, 5);
          if (off) this.walkTo(off);
        }
      }
      return;
    }
    this.webRoom = null;
    if (room.phase === 1) this.verzikPhase1(room, boss);
    else if (room.phase === 2) this.verzikPhase2(room, boss);
    else if (room.phase === 3) {
      this.webRoom = room;
      this.verzikPhase3(room, boss);
      return;
    }
  }

  /** Phase 1: at her with melee, behind a pillar for each blast, the Dawnbringer when it's ours. */
  verzikPhase1(room, boss) {
    const { player } = this;
    const combat = player.getCombat();
    this.overhead = "PROTECT_FROM_MAGIC";
    this.prayers();
    this.eatAt = EAT_AT;
    // Her shield nearly gone: still hiding and hitting till it breaks (kofi: waiting in the middle they stood in the
    // open while her last 150 took its time, and died), but three or more tiles back from the pillar, clear of its
    // rubble when they all come down as it breaks (the collapse hits anyone within a tile of it).
    const ending = boss.getHitpoints() <= P1_END_HITPOINTS;
    if (ending && !this.p1Ending) this.think("her shield's nearly down - hiding further back, clear of the pillars");
    this.p1Ending = ending;
    const toBlast = room.ticksToBlast();
    // Running to the pillars and back each blast needs run energy (tested: by the far pillars they walked and were
    // caught): its extended stamina, as at the Bloat.
    if ((player.getRunEnergy?.() ?? 100) < RUN_LOW && this.team.tick >= (this.nextConsume ?? 0) && this.use(doses("EXTENDED_STAMINA_POTION"))) {
      this.think(`run energy ${player.getRunEnergy?.()} - a sip of extended stamina`);
    }
    // Off in time to be there (kofi: bots beside her ran for the next pillar 3 ticks out, 12+ tiles away, and were
    // caught in the open every blast): 2 tiles a tick running, 1 walking, and two ticks to spare.
    const hide = this.pillarHide(room, boss);
    const here = Shared.tileOf(player);
    const speed = (player.getRunEnergy?.() ?? 100) > 1 ? 2 : 1;
    // Two ticks spare: the way round a pillar is longer than the straight count (tested: a tile short, three caught).
    const travel = hide ? Math.ceil(Math.max(Math.abs(hide.x - here.x), Math.abs(hide.y - here.y)) / speed) + 2 : 0;
    // From behind the pillar, out to her only with time to get there, swing and get back (kofi: an attack less if
    // that's what it takes); once out, it swings till it must go back. (Counting the trip both ways from beside her
    // as well kept them behind the pillar for good - kofi saw them stop attacking her.)
    const atHide = !!hide && hide.x === here.x && hide.y === here.y;
    const out = hide ? Math.ceil(Shared.distanceTo(boss, Shared.loc(hide)) / speed) : 0;
    // A pillar too far from her to get there, swing and back between blasts (kofi: at the far ones they stopped
    // attacking): its bow from a tile beside the pillar that sees her instead.
    const farPillar = !!hide && out * 2 + 2 >= Verzik.P1.every - BLAST_HIDE.after - 1;
    this.p1Shoot = farPillar;
    // Held behind the pillar just after a blast only once she has blasted (kofi: they hid from the start - her first
    // blast is 19 ticks in, longer than the 14 between blasts, so the start read as "just after one").
    const afterBlast = (room.ticks ?? 0) >= Verzik.P1.first && toBlast >= Verzik.P1.every - BLAST_HIDE.after;
    const hiding = afterBlast
      || toBlast <= Math.max(BLAST_HIDE.before, travel)
      || (!farPillar && atHide && toBlast <= out * 2 + 2);
    // A sip only when it isn't due behind its pillar or already there (kofi: after the first pillar they lost the
    // rhythm - a brew or restore on the tick they set off made them late).
    if ((!hiding || atHide) && this.consume()) return;
    // Its specials spent and back at its pillar: down with the Dawnbringer at once, hiding or not (kofi: it was
    // dropped late, the blast's hiding came first).
    const dawnHeld = player.getInventory().contains(Verzik.DAWNBRINGER) || player.getEquipment().contains(Verzik.DAWNBRINGER);
    // Two specials spent: its surge potion (25% back) for a third before it's passed on (kofi), once.
    if (dawnHeld && player.getSpecialPercentage() < 35 && !player.isSpecialActivated() && this.dawnSurged !== room
      && this.slotOf(doses("SURGE_POTION")) >= 0) {
      this.dawnSurged = room;
      if (this.use(doses("SURGE_POTION"))) {
        this.think(`special at ${player.getSpecialPercentage()}% - a surge potion for a third dawnbringer special`);
        // The sip seen before the next cast (kofi: the special's animation replaced the drink on the next tick).
        this.surgeHold = this.team.tick + SURGE_HOLD;
        if (this.role === TANK_ROLE && this.team.king?.() === this) this.team.call("surgeSelf");
        else this.team.call("surge", { name: Shared.displayName(player) });
        return;
      }
    }
    if (dawnHeld && player.getSpecialPercentage() < 35 && !player.isSpecialActivated()) {
      // The last of the bots leaves it for its owner behind a pillar that will stand two more blasts (kofi: not one
      // about to fall as he goes for it) - the next one if its own is going.
      const last = !this.team.dawnNext();
      const drop = last ? this.pillarHide(room, boss, LAST_DAWN_KEEP) ?? hide : hide;
      if (last) this.hideTile = hide;
      if (drop && key(here) === key(drop)) {
        this.dropDawnbringer(room);
        return;
      }
      if (last && drop && toBlast > Math.ceil(Math.max(Math.abs(drop.x - here.x), Math.abs(drop.y - here.y)) / speed) + 1) {
        if (combat.getTarget?.()) combat.clearInteraction();
        this.walkTo(drop);
        return;
      }
      if (!last && atHide) {
        this.dropDawnbringer(room);
        return;
      }
    }
    // Its turn to pick it up: straight away, hiding or not - it lies behind a pillar, and so does the tile beside it.
    if (this.takeDawnDrop(room)) return;
    // Its brew, dropped to make room for the Dawnbringer: picked back up as soon as the Dawnbringer's gone, while it's
    // close (kofi: they were late, and went back for it as its pillar fell).
    if (this.reclaim && !dawnHeld) {
      const near = Math.max(Math.abs(this.reclaim.tile.x - here.x), Math.abs(this.reclaim.tile.y - here.y)) <= 3;
      if (near && this.reclaimDrop(room)) return;
    }
    if (hiding) {
      if (hide) {
        if (combat.getTarget?.()) combat.clearInteraction();
        if (this.hidFor !== room.ticks - (room.ticks % Verzik.P1.every)) this.think("her blast - behind the pillar");
        this.hidFor = room.ticks - (room.ticks % Verzik.P1.every);
        // A far pillar: its ranged set on while it hides, ready to shoot when it steps out (kofi: the switch came
        // late, as it set off). Not with the Dawnbringer in hand.
        if (farPillar && !dawnHeld) this.wearSet(VERZIK_GEAR.ranged[this.role]);
        this.walkTo(hide);
        return;
      }
    }
    // The Dawnbringer: its specials while it has the energy, then dropped for the next (Wiki).
    const dawn = Verzik.DAWNBRINGER;
    const holding = player.getInventory().contains(dawn) || player.getEquipment().contains(dawn);
    if (holding) {
      // The tank (King of TOB or whoever tanks) is on its first pillar before its first special, ready for the blast
      // (kofi) - every Theatre tank.
      if (this.role === TANK_ROLE && this.dawnReady !== room && hide) {
        if (here.x !== hide.x || here.y !== hide.y) {
          if (combat.getTarget?.()) combat.clearInteraction();
          if (this.dawnToPillar !== room) {
            this.dawnToPillar = room;
            this.think("to my first pillar before the dawnbringer specials");
          }
          this.walkTo(hide);
          return;
        }
        this.dawnReady = room;
      }
      if (player.getSpecialPercentage() >= 35 && this.team.tick >= (this.surgeHold ?? 0)) {
        if (this.wearSet(["DAWNBRINGER"]) && !player.isSpecialActivated()) {
          core.CombatSpecial.activate(player);
          if (this.dawnSpecAt !== room.ticks) this.think("dawnbringer special on her shield");
          this.dawnSpecAt = room.ticks;
        }
        // Only ever with the special on - cast from range. A plain Dawnbringer attack walks up to her (kofi: the
        // holder ran to her between its specials), so with it off it waits where it is.
        if (player.isSpecialActivated()) {
          if (combat.getTarget?.() !== boss) combat.attack(boss);
        } else if (combat.getTarget?.()) {
          combat.clearInteraction();
          player.getMovementQueue().reset();
        }
        return;
      }
      // Still drinking its surge: it stands, then casts its third special.
      if (this.team.tick < (this.surgeHold ?? 0)) return;
      if (!player.isSpecialActivated()) {
        // Passed on behind the pillar (kofi), where the next one hides too - the last one's drop for its owner is
        // chosen above (a pillar that stands two more blasts): there, not here.
        const here = Shared.tileOf(player);
        const to = this.team.dawnNext() ? hide : this.pillarHide(room, boss, LAST_DAWN_KEEP) ?? hide;
        if (!this.team.dawnNext()) this.hideTile = hide;
        if (to && (here.x !== to.x || here.y !== to.y)) {
          if (combat.getTarget?.()) combat.clearInteraction();
          this.walkTo(to);
          return;
        }
        this.dropDawnbringer(room);
        return;
      }
    }
    if (this.reclaimDrop(room)) return;
    if (this.takeDawnDrop(room)) return;
    // At a far pillar: out to the nearest tile by it that sees her, within the bow's reach, and shoot (the walk back
    // is counted in the hiding above). Her shield caps these hits at 3, but they all add up.
    // Its current pillar (kofi: they stood with the whip at the far pillars - only a Dawnbringer holder had a pillar
    // saved, so everyone else skipped the bows).
    const base = hide ?? this.hideTile;
    if (this.p1Shoot && base) {
      const ghost = (tile) => ({ getLocation: () => Shared.loc(tile), getSize: () => 1, isNpc: () => false });
      // As far out as it takes to see her within the bow's reach (kofi: from the bottom pillars nothing within 4 tiles
      // was in range, and they went in to melee) - the walk back is timed by the hiding above.
      let shoot = null;
      for (let dx = -9; dx <= 9; dx++) {
        for (let dy = -9; dy <= 9; dy++) {
          const tile = { x: base.x + dx, y: base.y + dy, z: 0 };
          if (!Shared.floorFree(room.area, tile) || Shared.distanceTo(boss, tile) > 9 || Shared.distanceTo(boss, tile) < 1) continue;
          if (room.pillars?.some((pillar) => Shared.covers(pillar.npc, tile))) continue;
          if (!Shared.lineOfSight(boss, ghost(tile), room.area)) continue;
          const d = Math.max(Math.abs(dx), Math.abs(dy));
          if (!shoot || d < shoot.d) shoot = { tile, d };
        }
      }
      if (shoot) {
        const at = Shared.tileOf(player);
        if (at.x !== shoot.tile.x || at.y !== shoot.tile.y) {
          if (combat.getTarget?.()) combat.clearInteraction();
          this.walkTo(shoot.tile);
          return;
        }
        if (!this.wearSet(VERZIK_GEAR.ranged[this.role])) {
          if (combat.getTarget?.()) combat.clearInteraction();
          return;
        }
        this.rapid();
        if (combat.getTarget?.() !== boss) combat.attack(boss);
        return;
      }
      // No spot that sees her: stay behind the pillar - never in to melee from a far pillar (kofi).
      if (combat.getTarget?.()) combat.clearInteraction();
      if (key(Shared.tileOf(player)) !== key(base)) this.walkTo(base);
      return;
    }
    if (!this.wearSet(VERZIK_GEAR.melee[this.role])) {
      if (combat.getTarget?.()) combat.clearInteraction();
      return;
    }
    if (combat.getTarget?.() !== boss) combat.attack(boss);
  }

  /**
   * Someone dropped the Dawnbringer: the next in orb order with the energy for it picks it up - from the tile beside
   * it behind the pillar (reaching, as OSRS from the next tile), a human 1-3 ticks after it's down (kofi: it waited
   * far too long, the blast's hiding first). True while it's at it.
   */
  takeDawnDrop(room) {
    const { player } = this;
    const combat = player.getCombat();
    const dawn = Verzik.DAWNBRINGER;
    const drop = this.team.dawnDrop;
    if (!drop || this.dawnDone || player.getSpecialPercentage() < 35 || this.team.dawnNext() !== this) return false;
    {
      const at = Shared.tileOf(player);
      const reach = Math.max(Math.abs(at.x - drop.x), Math.abs(at.y - drop.y));
      if (reach > 1) {
        if (combat.getTarget?.()) combat.clearInteraction();
        // One tile beside it that the pillar shields too (kept - the helper picks at random each call); none, its tile.
        const beside = (tile) => Math.max(Math.abs(tile.x - drop.x), Math.abs(tile.y - drop.y)) === 1 && !!room.pillarOnLine?.(tile);
        const kept = this.dawnBeside && beside(this.dawnBeside) ? this.dawnBeside : null;
        this.dawnBeside = kept ?? this.safeTileNear(room, { ...drop, z: 0 }, beside, 1) ?? drop;
        this.walkTo(this.dawnBeside);
        return true;
      }
      if (this.team.tick < (this.team.dawnDropAt ?? 0) + (this.team.dawnReact ?? 1)) {
        if (combat.getTarget?.()) combat.clearInteraction();
        return true;
      }
      player.setPositionToFace?.(Shared.loc(drop));
      player.performAnimation(new core.Animation(REACH_PICKUP_ANIMATION));
      const item = core.ItemOnGroundManager.getGroundItem(null, dawn, Shared.loc(drop), player.getPrivateArea?.() ?? null);
      // A full bag (28): a brew dropped on its tile for the room (kofi), picked up again once it's passed it on.
      if (player.getInventory().getFreeSlots() <= 0) this.dropForRoom();
      if (item) core.ItemOnGroundManager.pickup(player, item);
      // The engine's pickup turned a bot on the tile down (tested): off the floor and into its bag, as a pickup.
      if (item && !player.getInventory().contains(dawn) && player.getInventory().getFreeSlots() > 0) {
        core.ItemOnGroundManager.deregister(item);
        player.getInventory().adds(dawn, 1);
        player.getInventory().refreshItems?.();
      }
      const got = player.getInventory().contains(dawn);
      if (got || !item) this.team.dawnDrop = null;
      this.think(got ? "picked up the dawnbringer" : item ? "couldn't pick up the dawnbringer yet" : "the dawnbringer's gone from the floor");
      return true;
    }
  }

  /** Its specials spent: the Dawnbringer down on its tile for the next in orb order (Wiki). */
  dropDawnbringer(room) {
    const { player } = this;
    const dawn = Verzik.DAWNBRINGER;
    this.wearSet(VERZIK_GEAR.melee[this.role]);
    const slot = this.slotOf([dawn]);
    if (slot < 0) return;
    player.getInventory().delete(dawn, 1);
    player.getInventory().refreshItems?.();
    // Seen by the whole party, as the Theatre's Dawnbringer is passed round (kofi never saw it dropped): the engine
    // shows an untradeable drop to its owner only, but a static spawn to everyone (no respawn timer, so it doesn't
    // come back once taken).
    core.ItemOnGroundManager.register(new core.ItemOnGround(core.ItemOnGroundState.SEEN_BY_EVERYONE, player.getUsername(), player.getLocation().clone(), new core.Item(dawn, 1), false, -1, player.getPrivateArea(), true));
    this.dawnDone = true;
    this.team.dawnDrop = Shared.tileOf(player);
    this.team.dawnDropAt = this.team.tick;
    // The next one reacts like a person, 1-3 ticks after it's down (kofi: quicker, but not instant).
    this.team.dawnReact = randomInt(...DAWN_PICKUP_REACT);
    // The last of the bots leaves it for their owner's specials (kofi): no bot takes it after. It says so, and the
    // raid's host is always told, invisible or not (kofi: he never saw it dropped for him).
    const last = !this.team.dawnNext();
    this.think(last ? "specials spent - dropping the dawnbringer for you" : "specials spent - dropping the dawnbringer for the next");
    if (last) {
      say(player, "dawnbringer's down behind my pillar - grab it for your specs!");
      const at = Shared.tileOf(player);
      this.team.owner.sendMessage?.(`${player.getUsername()} dropped the Dawnbringer for you behind the pillar (${at.x}, ${at.y}) - pick it up for your specials.`);
    }
    if (this.roomDrop) this.reclaim = this.roomDrop;
    this.roomDrop = null;
  }

  /** Its brew down on its tile to make room (kofi), remembered to pick up again. */
  dropForRoom() {
    const { player } = this;
    const brews = doses("SARADOMIN_BREW");
    const slot = this.slotOf(brews);
    if (slot < 0) return;
    const id = player.getInventory().getItems()[slot].getId();
    player.getInventory().delete(id, 1);
    player.getInventory().refreshItems?.();
    core.ItemOnGroundManager.registerGlobal(player, new core.Item(id, 1));
    this.roomDrop = { id, tile: Shared.tileOf(player) };
    this.think("dropped a brew to make room for the dawnbringer");
  }

  /** The brew it dropped for room, picked up again (kofi). True while it's on its way. */
  reclaimDrop(room) {
    const drop = this.reclaim;
    if (!drop) return false;
    const { player } = this;
    const at = Shared.tileOf(player);
    // Never back to a pillar about to fall (kofi: they went back for the brew late and the collapse hit them): one
    // blast or less from falling, or a blast on its way at it - the brew's left.
    const falling = (room.pillars ?? []).some((pillar) => Shared.distanceTo(pillar.npc, Shared.loc(drop.tile)) <= 2
      && (pillar.npc.getHitpoints() <= Verzik.P1.pillar[1] || (pillar.incoming ?? 0) > 0));
    if (falling) {
      this.reclaim = null;
      this.think("left my brew - its pillar is about to come down");
      return false;
    }
    if (at.x !== drop.tile.x || at.y !== drop.tile.y) {
      if (player.getCombat().getTarget?.()) player.getCombat().clearInteraction();
      this.walkTo(drop.tile);
      return true;
    }
    const item = core.ItemOnGroundManager.getGroundItem(null, drop.id, Shared.loc(drop.tile), player.getPrivateArea?.() ?? null);
    if (item && player.getInventory().getFreeSlots() > 0) {
      core.ItemOnGroundManager.deregister(item);
      player.getInventory().adds(drop.id, 1);
      player.getInventory().refreshItems?.();
      this.think("picked my brew back up");
    }
    this.reclaim = null;
    return true;
  }

  /**
   * The team's pillar and the tile right behind it (Wiki, Strategies: "hide behind the pillar directly south-west of
   * Verzik, then move east once the right one collapses", together - several behind one pillar damage it once; the
   * safespots are the tiles behind it, kofi: "the tile right next to the back of the pillar"). The pillars nearest
   * her first, the south-west before the south-east. Only a pillar the next blast can't bring down (over the blast's
   * 60): so the bots are gone before it falls, and its collapse (up to 70 beside it) never catches them.
   */
  pillarHide(room, boss, keepAbove = 0) {
    const pillars = room.pillars ?? [];
    if (!pillars.length) return null;
    // Its hitpoints once any blast already flying at it lands (Verzik room: pillar.incoming).
    const after = (pillar) => pillar.npc.getHitpoints() - (pillar.incoming ?? 0) * Verzik.P1.pillar[1];
    // Kept till the blast that finishes it has gone out at it (kofi: one last hit each), then left at once - it falls
    // some ten ticks later, when they're behind the next one, clear of its rubble. (`keepAbove`: only pillars with
    // more left than that - the last Dawnbringer's drop.)
    const sturdy = pillars.filter((pillar) => after(pillar) > keepAbove);
    if (keepAbove > 0 && !sturdy.length) return null;
    // Her shield nearly down: 3-5 tiles back, out of reach of the rubble when every pillar falls as it breaks.
    const [nearest, furthest] = this.p1Ending ? [3, 5] : [1, 2];
    const toHer = (pillar) => Shared.distanceTo(boss, Shared.loc(pillar.tile));
    const order = [...(sturdy.length ? sturdy : pillars)].sort((a, b) => toHer(a) - toHer(b) || a.tile.x - b.tile.x);
    const at = Shared.tileOf(this.player);
    // kofi's two spots under the pillar (PILLAR_SPOTS): the Dawnbringer's holder (and the King when nobody holds it) on
    // the first, where it's dropped; the rest split between the two, the next holder a step from the drop.
    if (!this.p1Ending) {
      const dawn = Verzik.DAWNBRINGER;
      const holding = this.player.getInventory().contains(dawn) || this.player.getEquipment().contains(dawn);
      const index = this.team.bots.indexOf(this);
      for (const pillar of order) {
        const spots = PILLAR_SPOTS[`${pillar.tile.x},${pillar.tile.y}`];
        if (!spots) continue;
        const pick = holding || index % 2 === 0 ? spots[0] : spots[1];
        const tile = { ...pick, z: 0 };
        if (room.pillarOnLine?.(tile) !== pillar || !Shared.floorFree(room.area, tile)) continue;
        this.hideTile = tile;
        return tile;
      }
    }
    for (const pillar of order) {
      let best = null;
      // Every side of it (her shadow side depends on where she is), the tile right behind it first.
      for (let dx = -7; dx <= 7; dx++) {
        for (let dy = -7; dy <= 7; dy++) {
          const tile = { x: pillar.tile.x + dx, y: pillar.tile.y + dy, z: 0 };
          if (!Shared.floorFree(room.area, tile) || Shared.covers(pillar.npc, tile)) continue;
          const off = Shared.distanceTo(pillar.npc, tile);
          if (off < nearest || off > furthest) continue;
          // Truly behind this pillar: it's on the line from the middle of her (kofi: the gap between two pillars counted).
          if (room.pillarOnLine?.(tile) !== pillar) continue;
          const d = Math.max(Math.abs(tile.x - at.x), Math.abs(tile.y - at.y));
          // Right at its back, the side away from her (kofi: behind the middle-left pillar they stood at its side, in
          // the gap towards the next one): the closest to it, then the furthest from her, then the nearest to walk.
          // Its back face - the side facing away from her (kofi: behind the middle-left pillar they stood at its side,
          // in the gap towards the next one) - and on it, the end nearest her (kofi: the far end was a longer walk).
          const herSize = Math.max(1, boss.getSize?.() ?? 1);
          const herX = boss.getLocation().getX() + (herSize - 1) / 2;
          const herY = boss.getLocation().getY() + (herSize - 1) / 2;
          const pillarSize = Math.max(1, pillar.npc.getSize?.() ?? 1);
          const cx = pillar.tile.x + (pillarSize - 1) / 2;
          const cy = pillar.tile.y + (pillarSize - 1) / 2;
          const nx = tile.x < pillar.tile.x ? -1 : tile.x >= pillar.tile.x + pillarSize ? 1 : 0;
          const ny = tile.y < pillar.tile.y ? -1 : tile.y >= pillar.tile.y + pillarSize ? 1 : 0;
          const back = nx * (cx - herX) + ny * (cy - herY);
          // Flat against it, not off a corner (tested: the middle-left one's corner tile was picked).
          const corner = nx !== 0 && ny !== 0 ? 1 : 0;
          const near = Shared.distanceTo(boss, Shared.loc(tile));
          // A tie between two faces: the one below it (the Wiki's safespots are below the pillars).
          const below = ny === -1 ? 0 : 1;
          const rank = [off, corner, -back, below, near, d];
          const better = !best || rank.findIndex((value, i) => value !== best.rank[i]) >= 0 && (() => {
            const i = rank.findIndex((value, j) => value !== best.rank[j]);
            return rank[i] < best.rank[i];
          })();
          if (better) best = { tile, rank };
        }
      }
      if (best) {
        this.hideTile = best.tile;
        return best.tile;
      }
    }
    this.hideTile = null;
    return null;
  }

  /**
   * Phase 2: its side of her with its bow, Protect from Missiles (Magic once she heals), off a landing urn or
   * purple ball, its own nylocas in that style, the Athanatos poisoned, the Matomenos first.
   */
  verzikPhase2(room, boss) {
    const { player } = this;
    const combat = player.getCombat();
    this.overhead = room.healing ? "PROTECT_FROM_MAGIC" : "PROTECT_FROM_MISSILES";
    this.prayers();
    this.eatAt = 0.7;
    // Safety first (kofi: Edge Pker and the King were slammed together, then a nylocas blew up on them while stunned):
    // beside her two ticks before her beat, a step straight away from her - whatever else it was doing.
    {
      const ticks = room.ticks ?? 0;
      let beat = ticks + 1;
      while (beat % Verzik.P2.every !== 0) beat++;
      const here = Shared.tileOf(player);
      if (beat - ticks === 2 && Shared.distanceTo(boss, here) <= 1) {
        const bx = boss.getLocation().getX();
        const by = boss.getLocation().getY();
        const size = Math.max(1, boss.getSize?.() ?? 1);
        const dx = here.x < bx ? -1 : here.x > bx + size - 1 ? 1 : 0;
        const dy = here.y < by ? -1 : here.y > by + size - 1 ? 1 : 0;
        const out = { x: here.x + dx, y: here.y + dy, z: 0 };
        if ((dx || dy) && Shared.floorFree(room.area, out)) {
          if (player.getCombat().getTarget?.()) player.getCombat().clearInteraction();
          player.getMovementQueue().reset();
          player.getMovementQueue().addSteps(Shared.loc(out));
          return;
        }
      }
    }
    // Never a sip on the ticks it has to step away from her (tested: drinking a restore on its step-out tick, a bot
    // stayed beside her and was slammed, then hit by an urn while stunned) - the tick after.
    {
      const ticks = room.ticks ?? 0;
      let next = ticks + 1;
      while (next % Verzik.P2.every !== 0) next++;
      const beside = Shared.distanceTo(boss, Shared.tileOf(player)) <= 1;
      if (!(beside && next - ticks === 2) && this.consume()) return;
    }
    const at = Shared.tileOf(player);
    const now = Shared.cycle();
    const landing = room.landing ?? new Map();
    // An urn, the purple ball or lightning landing on it, or under her. (Beside her is fine but on her attack tick -
    // stepped back from below.) Off it one step if it can (kofi: they ran far too much).
    const danger = (tile) => (landing.get(key(tile)) ?? -1) >= now || Shared.covers(boss, { ...tile, z: 0 });
    if (danger(at)) {
      const off = this.safeTileNear(room, at, (tile) => !danger(tile), 2);
      if (off) {
        if (combat.getTarget?.()) combat.clearInteraction();
        this.walkTo(off);
        return;
      }
    }
    const minions = [...(room.minions ?? [])].filter((npc) => npc.isRegistered() && npc.getHitpoints() > 0);
    // Its homing nylocas, in its style (whole set).
    if (this.dealWithChaser(room, at, danger)) return;
    // The Athanatos: the nearest of the team poisons it with the dagger, then back.
    // One bot, kept till it's done, and only one carrying the dagger (a bot without one swung its scythe, did
    // nothing, and tried again for good - kofi: they didn't know what to do with it). The crab bots first.
    const athanatos = minions.find((npc) => npc.__athanatos && !npc.__athanatos.poisoned);
    if (athanatos && this.team.athanatosBot(room, athanatos) === this) {
      if (this.purpleSeen !== athanatos) {
        this.purpleSeen = athanatos;
        this.think("the purple crab - poisoning it with my dagger");
      }
      // Never past her (kofi: they ran through her twice to get to it and were stunned): beside her, a step straight
      // out first; on the other side of her, round below her, 3 tiles clear.
      if (Shared.distanceTo(boss, at) <= 1) {
        if (combat.getTarget?.()) combat.clearInteraction();
        const step = sideOfBoss(boss, at) || -1;
        const out = { x: at.x + step, y: at.y, z: 0 };
        this.player.getMovementQueue().reset();
        if (Shared.floorFree(room.area, out)) this.player.getMovementQueue().addSteps(Shared.loc(out));
        return;
      }
      const crabSide = sideOfBoss(boss, Shared.tileOf(athanatos));
      const mySide = sideOfBoss(boss, at);
      if (crabSide && crabSide !== mySide) {
        if (combat.getTarget?.()) combat.clearInteraction();
        const lane = boss.getLocation().getY() - 3;
        const bx = boss.getLocation().getX();
        const size = Math.max(1, boss.getSize?.() ?? 1);
        const across = crabSide < 0 ? bx - 2 : bx + size + 1;
        this.walkTo(at.y > lane ? { x: at.x, y: lane, z: 0 } : { x: across, y: lane, z: 0 });
        return;
      }
      if (!this.wearSet([POISON_DAGGER])) {
        if (combat.getTarget?.()) combat.clearInteraction();
        return;
      }
      if (combat.getTarget?.() !== athanatos) combat.attack(athanatos);
      return;
    }
    // Its last red's death, logged as it happens (how long it took).
    const last = this.redSeen;
    if (last && this.redLogged !== last && (last.getHitpoints() <= 0 || !last.isRegistered())) {
      this.redLogged = last;
      this.think(last.getHitpoints() <= 0 ? `red crab killed in ${this.team.tick - this.redSince} ticks`
        : `red crab not killed - she absorbed it (${last.getHitpoints()} hp left)`);
    }
    // The red crabs: the crab bots, each its own side's (CRAB_SIDE); the King and freezer stay on her.
    const red = this.myRed(room, boss);
    if (red) {
      // Off her side only as it steps out before her beat (kofi: they ran past her to a crab and were slammed).
      let beat = (room.ticks ?? 0) + 1;
      while (beat % Verzik.P2.every !== 0) beat++;
      // Beside her: a step out to 2 tiles first, then it shoots from there (kofi: they shot the crab from beside her,
      // never moved, and she slammed them).
      if (Shared.distanceTo(boss, at) <= 1) {
        if (combat.getTarget?.()) combat.clearInteraction();
        const side = this.p2Side(room, boss);
        const straight = side ? { x: side.x + side.dx, y: side.y, z: 0 } : null;
        const clear = (tile) => Shared.distanceTo(boss, { ...tile, z: 0 }) >= 2 && !danger(tile) && Shared.floorFree(room.area, tile);
        const out = straight && clear(straight) && Math.max(Math.abs(straight.x - at.x), Math.abs(straight.y - at.y)) <= 1
          ? straight : this.safeTileNear(room, at, clear, 2);
        if (out) {
          this.player.getMovementQueue().reset();
          this.player.getMovementQueue().addSteps(Shared.loc(out));
        }
        if (this.redStep !== red) {
          this.redStep = red;
          this.think("red crab up - stepping off verzik before I shoot it");
        }
        return;
      }
      {
        if (this.redSeen !== red) {
          this.redSeen = red;
          this.redSince = this.team.tick;
          this.think(`red crab on my side (${CRAB_SIDE[this.role]}) - killing it (${red.getHitpoints()} hp)`);
        }
        // The Ascension crossbows (kofi), from 2+ tiles off her (with the tentacle no red ever died - 200 each, absorbed
        // every time, and she healed far too much).
        if (!this.wearSet(VOID_SETS.ranged)) {
          if (combat.getTarget?.()) combat.clearInteraction();
          if (this.player.getInventory().getFreeSlots() <= 0 && this.fullBagSaid !== red) {
            this.fullBagSaid = red;
            this.think("can't switch to my crossbows - bag full, nowhere for the defender");
          }
          return;
        }
        if (combat.getTarget?.() !== red) combat.attack(red);
        return;
      }
    }
    // Melee, all of them (kofi): the King's scythe, the void bots' tentacle - 4 ticks, her own beat (Wiki,
    // Strategies: "Scythe walking"; guides: the 4-tick weapon's 1-tick step back loses no attacks).
    const set = VERZIK_GEAR.melee[this.role];
    if (!this.wearSet(set)) {
      if (combat.getTarget?.()) combat.clearInteraction();
      return;
    }
    // The Matomenos first (Wiki), and nothing on her while her shield turns hits into heals.
    // Her beat: she acts every 4 ticks, slamming anyone beside her (Wiki: "a very high chance" of a body slam, up to
    // 45, knocked back and stunned) or throwing an urn at their tile. One step straight back just before it, then
    // straight back in once it's thrown - its urn lands on the tile left (Wiki: "click back, then click back on
    // Verzik"). Each tick the bots think first (a task), then she acts (NPCs before players, her room ticking with
    // her), then everyone moves - so she sees where they stood at the end of the tick before. Out on the tick two
    // before her beat (room.ticks still the last tick's), back in on her beat itself (the step lands after she's
    // looked): three ticks beside her each cycle, the Wiki's "3 safe ticks" (kofi: they ran in and out without
    // swinging).
    const every = Verzik.P2.every;
    const ticks = room.ticks ?? 0;
    let next = ticks + 1;
    while (next % every !== 0) next++;
    const side = this.p2Side(room, boss);
    if (!side) {
      if (combat.getTarget?.() !== boss) combat.attack(boss);
      return;
    }
    const stepOut = next - ticks === 2;
    if (stepOut) {
      if (combat.getTarget?.()) combat.clearInteraction();
      this.p2Out = next;
      // Straight back - or, with the last urn still landing there (tested: they stayed beside her and were slammed),
      // any other tile a step from here that's out of her reach and clear.
      const clear = (tile) => Shared.distanceTo(boss, { ...tile, z: 0 }) >= 2 && !danger(tile) && Shared.floorFree(room.area, tile);
      const straight = { x: side.x + side.dx, y: side.y, z: 0 };
      if (clear(at)) {
        // Just out of her reach: stand still till she's acted (tested: still walking to its side, it arrived beside her
        // on her beat and was slammed). Further off: on to the tile a step out from its side (kofi: one walked back
        // from a nylocas a step a beat).
        if (Shared.distanceTo(boss, at) <= 2) this.player.getMovementQueue().reset();
        else this.walkTo(clear(straight) ? straight : side);
        return;
      }
      // Beside her: one step out - straight back, or the clear tile a step away nearest its side, so the step back in
      // is one step too (tested: a step out to the side cost the next beat walking back).
      let out = clear(straight) && Math.max(Math.abs(straight.x - at.x), Math.abs(straight.y - at.y)) <= 1 ? straight : null;
      if (!out) {
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            const tile = { x: at.x + dx, y: at.y + dy, z: 0 };
            if (!(dx || dy) || !clear(tile)) continue;
            const gap = Math.max(Math.abs(tile.x - side.x), Math.abs(tile.y - side.y));
            if (!out || gap < out.gap) out = { ...tile, gap };
          }
        }
      }
      if (out) {
        this.player.getMovementQueue().reset();
        this.player.getMovementQueue().addSteps(Shared.loc({ x: out.x, y: out.y, z: 0 }));
      }
      return;
    }
    // Back in on its side once she's acted (one step) and at her the same tick - its swing goes out as it arrives
    // (tested: attacking only once there, the swing came as it stepped back out again, and was lost).
    const shielded = room.shieldUntil && now < room.shieldUntil;
    if (key(at) !== key(side)) {
      if (Math.max(Math.abs(side.x - at.x), Math.abs(side.y - at.y)) === 1) {
        if (combat.getTarget?.() && combat.getTarget?.() !== boss) combat.clearInteraction();
        this.player.getMovementQueue().reset();
        this.player.getMovementQueue().addSteps(Shared.loc(side));
        if (!shielded && combat.getTarget?.() !== boss) combat.attack(boss);
      } else {
        // Further off: to the tile a step out from its side first, never straight in - the last step in is taken on a
        // safe tick from there (kofi: one ran back in and arrived beside her as she slammed).
        if (combat.getTarget?.()) combat.clearInteraction();
        const outside = { x: side.x + side.dx, y: side.y, z: 0 };
        this.walkTo(Shared.floorFree(room.area, outside) && !danger(outside) ? outside : side);
      }
      return;
    }
    if (room.shieldUntil && now < room.shieldUntil) {
      if (combat.getTarget?.() === boss) combat.clearInteraction();
      return;
    }
    if (combat.getTarget?.() !== boss) combat.attack(boss);
  }

  /**
   * Its melee tile beside her in phase 2 (Wiki: split, two east and two west): the King and mage on her west side, the
   * freezer and ranger on her east, each its own tile along it. With `dx` the step straight away from her.
   */
  p2Side(room, boss, landing = null) {
    // Where she is - or, before she's down, where she'll land (`landing`: her corner tile and size).
    const at = landing ? Shared.loc(landing) : boss.getLocation();
    const size = landing ? landing.size : Math.max(1, boss.getSize?.() ?? 1);
    const west = this.role === TANK_ROLE || this.role === "mage";
    const x = west ? at.getX() - 1 : at.getX() + size;
    const dx = west ? -1 : 1;
    const mates = this.team.bots.filter((bot) => (bot.role === TANK_ROLE || bot.role === "mage") === west);
    const index = Math.max(0, mates.indexOf(this));
    // Along that side, one at each end of it (never off her corner - melee can't reach diagonally; tested, a bot
    // given the tile past her corner never hit her).
    const y = at.getY() + (index === 0 ? size - 1 : 0);
    const tile = { x, y, z: 0 };
    if (!Shared.floorFree(room.area, tile)) return null;
    return { ...tile, dx };
  }

  /**
   * Phase 2: on the way to a tile on the other side of her, round below her, 3 tiles clear - never past her (kofi:
   * they ran through her and were slammed). True while it's going round.
   */
  goRound(room, boss, at, to) {
    if (!boss) return false;
    const toSide = sideOfBoss(boss, to);
    const mySide = sideOfBoss(boss, at);
    if (!toSide || toSide === mySide) return false;
    const lane = boss.getLocation().getY() - 3;
    const bx = boss.getLocation().getX();
    const size = Math.max(1, boss.getSize?.() ?? 1);
    const across = toSide < 0 ? bx - 2 : bx + size + 1;
    this.walkTo(at.y > lane ? { x: at.x, y: lane, z: 0 } : { x: across, y: lane, z: 0 });
    return true;
  }

  /**
   * Phase 3, its tornado 2 tiles off: the tile a run step away (2 tiles) round Verzik - the King on her side tiles
   * (1 off, or 2 the tick two before her attack), the bows 3-7 off - furthest from the tornado, the way round it was
   * already going first (no back and forth), never on a web or a yellow's tile.
   */
  orbitStep(room, boss, at, from, tank) {
    const size = Math.max(1, boss.getSize?.() ?? 1);
    const cx = boss.getLocation().getX() + (size - 1) / 2;
    const cy = boss.getLocation().getY() + (size - 1) / 2;
    const every = room.enraged ? Verzik.P3.enraged : Verzik.P3.every;
    const ticks = room.ticks ?? 0;
    let next = ticks + 1;
    while (next % every !== 0) next++;
    const [near, far] = tank ? (next - ticks <= 2 ? [2, 2] : [1, 2]) : [3, 7];
    const box = Verzik.ARENA;
    const angle = (tile) => Math.atan2(tile.y - cy, tile.x - cx);
    const here = angle(at);
    const nowGap = Math.max(Math.abs(at.x - from.x), Math.abs(at.y - from.y));
    let best = null;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        if (!dx && !dy) continue;
        const tile = { x: at.x + dx, y: at.y + dy, z: at.z ?? 0 };
        if (tile.x < box.minX || tile.x > box.maxX || tile.y < box.minY || tile.y > box.maxY) continue;
        const d = Shared.distanceTo(boss, { ...tile, z: 0 });
        if (!Shared.floorFree(room.area, tile) || room.webs?.has?.(key(tile))) continue;
        const gap = Math.max(Math.abs(tile.x - from.x), Math.abs(tile.y - from.y));
        // Never closer to it than now. The King only ever on her side tiles (kofi: he ran out to the wall); the bows
        // keep to her ring if they can, and well off the walls (two cornered by a wall died to their tornadoes).
        const inBand = d >= near && d <= far;
        if (gap < nowGap) continue;
        if (tank && !inBand) continue;
        const edge = Math.min(tile.x - box.minX, box.maxX - tile.x, tile.y - box.minY, box.maxY - tile.y);
        const wall = edge < 3 ? (3 - edge) * 25 : 0;
        let turn = angle(tile) - here;
        while (turn > Math.PI) turn -= 2 * Math.PI;
        while (turn < -Math.PI) turn += 2 * Math.PI;
        const way = Math.sign(turn) || 0;
        const score = gap * 6 + (inBand ? 40 : -Math.abs(d < near ? near - d : d - far) * 10) + (this.orbitWay && way === this.orbitWay ? 8 : 0) - wall;
        if (!best || score > best.score) best = { tile, score, way };
      }
    }
    if (!best) return null;
    if (best.way) this.orbitWay = best.way;
    return best.tile;
  }

  /** Verzik's phase 3: the tiles it can walk to without touching a web (landed or on its way down). Map key -> tile before. */
  webReach(room) {
    const at = Shared.tileOf(this.player);
    const box = Verzik.ARENA;
    const boss = room.verzik;
    const webs = room.webs ?? new Map();
    const ok = (tile) => tile.x >= box.minX && tile.x <= box.maxX && tile.y >= box.minY && tile.y <= box.maxY
      && !webs.has(key(tile)) && !(boss && Shared.covers(boss, tile)) && Shared.floorFree(room.area, tile);
    const from = new Map([[key(at), null]]);
    const queue = [at];
    while (queue.length) {
      const here = queue.shift();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const next = { x: here.x + dx, y: here.y + dy, z: at.z };
        if (from.has(key(next)) || !ok(next)) continue;
        if (dx && dy && (!ok({ x: here.x + dx, y: here.y, z: at.z }) || !ok({ x: here.x, y: here.y + dy, z: at.z }))) continue;
        from.set(key(next), here);
        queue.push(next);
      }
    }
    return from;
  }

  /** Walks to `to` (or the nearest web-free tile by it) round every web, tile by tile. False if there's no way. */
  webRoute(room, to) {
    const at = Shared.tileOf(this.player);
    const reach = this.webReach(room);
    let goal = reach.has(key(to)) ? to : null;
    for (let r = 1; r <= 2 && !goal; r++) {
      for (let dx = -r; dx <= r && !goal; dx++) {
        for (let dy = -r; dy <= r && !goal; dy++) {
          const tile = { x: to.x + dx, y: to.y + dy, z: at.z };
          if (reach.has(key(tile)) && key(tile) !== key(at)) goal = tile;
        }
      }
    }
    if (!goal) return false;
    const route = [];
    for (let tile = { ...goal, z: at.z }; tile && key(tile) !== key(at); tile = reach.get(key(tile))) route.unshift(tile);
    if (!route.length) return false;
    this.walkingTo = key(to);
    this.stepAlong(route, 0, route.length - 1);
    return true;
  }

  /** Its side's red crab below 35% (CRAB_SIDE), or both if the other crab bot is gone; null for the King and freezer. */
  myRed(room, boss) {
    const side = CRAB_SIDE[this.role];
    if (!side || !room.healing || !boss) return null;
    const alive = (room.matomenos ?? []).filter((npc) => npc.isRegistered() && npc.getHitpoints() > 0);
    if (!alive.length) return null;
    const centre = boss.getLocation().getX() + Math.floor(Math.max(1, boss.getSize?.() ?? 1) / 2);
    const mine = alive.filter((npc) => (Shared.tileOf(npc).x < centre) === (side === "west"));
    const partner = this.team.bots.some((bot) => bot !== this && CRAB_SIDE[bot.role] && bot.player.isRegistered()
      && bot.player.getHitpoints() > 0 && !room.raid.member(bot.player).jailed);
    const list = mine.length ? mine : partner ? [] : alive;
    const at = Shared.tileOf(this.player);
    return list.sort((a, b) => Shared.distanceTo(a, at) - Shared.distanceTo(b, at))[0] ?? null;
  }

  /**
   * Homing nylocas (phases 2 and 3; User:Mc/Mechanics/ToB: each chases one player, takes hits only in its own style,
   * and goes off when that player is in the 3x3 round it, someone else stands on its tile, or its time runs out - its
   * blast the 5x5 round it). A teammate's, given to this bot by Team.chaserPlan: killed in its style. Its own: a
   * ranged or magic one shot from 3+ tiles; a melee one, or any that's close, led away from the team to one spot
   * picked once (kofi: it stepped between two tiles or ran into the wall - a random tile was picked every tick).
   * True while it's busy with one.
   */
  dealWithChaser(room, at, danger) {
    const { player } = this;
    const combat = player.getCombat();
    const minions = [...(room.minions ?? [])].filter((npc) => npc.isRegistered() && npc.getHitpoints() > 0);
    const chaser = minions.find((npc) => npc.__verzikNylo?.target === player);
    // A teammate's crab given to it while its own is 3+ tiles off: that first (kofi: the closest that can melee it).
    const helpJob = this.team.chaserPlan(room, minions).get(this);
    if (!chaser || (helpJob && Shared.distanceTo(chaser, at) > 3)) {
      this.escape = null;
      const job = helpJob;
      if (!job) {
        this.helping = null;
        return false;
      }
      const style = job.__verzikNylo.style;
      if (this.helping !== job) {
        this.helping = job;
        this.think(`${Shared.displayName(job.__verzikNylo.target)}'s ${style} nylocas - killing it for them`);
      }
      // Round her only in phase 2 - she slams and stomps there, not in phase 3 (kofi: they ran round her for a crab).
      if (room.verzik && room.phase === 2 && this.goRound(room, room.verzik, at, Shared.tileOf(job))) {
        if (combat.getTarget?.()) combat.clearInteraction();
        return true;
      }
      if (!this.wearSet(NYLO_GEAR[this.role][style])) {
        if (combat.getTarget?.()) combat.clearInteraction();
        return true;
      }
      if (combat.getTarget?.() !== job) combat.attack(job);
      return true;
    }
    const style = chaser.__verzikNylo.style;
    const gap = Shared.distanceTo(chaser, at);
    if (style !== "melee" && gap >= NYLO_KEEP_AWAY) {
      this.escape = null;
      if (this.wearSet(NYLO_GEAR[this.role][style]) && combat.getTarget?.() !== chaser) combat.attack(chaser);
      return true;
    }
    if (combat.getTarget?.()) combat.clearInteraction();
    // Her slam and stomp are phase 2's: the ways round and past her only matter there (kofi: not in phase 3).
    const boss = room.phase === 2 ? room.verzik : null;
    // Beside her as it comes: one step straight out first (kofi: they ran past her for a spot and were slammed).
    if (boss && Shared.distanceTo(boss, at) <= 1) {
      const side = sideOfBoss(boss, at) || (at.x < boss.getLocation().getX() + 1 ? -1 : 1);
      const out = { x: at.x + side, y: at.y, z: at.z ?? 0 };
      if (Shared.floorFree(room.area, out) && Shared.distanceTo(boss, { ...out, z: 0 }) >= 2) {
        this.player.getMovementQueue().reset();
        this.player.getMovementQueue().addSteps(Shared.loc(out));
        return true;
      }
    }
    const others = this.team.bots.filter((bot) => bot !== this).map((bot) => Shared.tileOf(bot.player));
    const good = (tile) => !danger(tile) && Shared.floorFree(room.area, tile)
      && others.every((o) => Math.max(Math.abs(o.x - tile.x), Math.abs(o.y - tile.y)) >= 3)
      && (!boss || Shared.distanceTo(boss, { ...tile, z: 0 }) >= 3);
    // Kept once picked unless something lands on it or it's beside her (kofi: they still tripped - a teammate walking
    // near the spot made them pick another, two or three times a crab).
    const stillOk = (tile) => !danger(tile) && (!boss || Shared.distanceTo(boss, { ...tile, z: 0 }) >= 3);
    const escape = this.escape;
    const there = escape?.tile && key(escape.tile) === key(at);
    if (!escape || escape.chaser !== chaser || !escape.tile || !stillOk(escape.tile) || (there && gap <= 3)) {
      // On its own side of her, so the way there never passes beside her.
      const mySide = sideOfBoss(boss, at);
      // And the straight way there 2+ tiles clear of her (kofi: the King ran under her while chased).
      const clearWay = (tile) => {
        if (!boss) return true;
        const steps = Math.max(Math.abs(tile.x - at.x), Math.abs(tile.y - at.y));
        for (let i = 1; i <= steps; i++) {
          const x = Math.round(at.x + ((tile.x - at.x) * i) / steps);
          const y = Math.round(at.y + ((tile.y - at.y) * i) / steps);
          if (Shared.distanceTo(boss, { x, y, z: 0 }) < 2) return false;
        }
        return true;
      };
      const onSide = (tile) => good(tile) && clearWay(tile) && (!mySide || sideOfBoss(boss, tile) === mySide);
      // A teammate coming for it: a short way only, so the helper reaches it (kofi: one ran back and forth after it).
      const helped = [...(this.team.chaserJobs?.values?.() ?? [])].includes(chaser);
      const most = helped ? 4 : 16;
      this.escape = { chaser, tile: this.escapeTile(at, Shared.tileOf(chaser), onSide, most)
        ?? this.escapeTile(at, Shared.tileOf(chaser), (tile) => good(tile) && clearWay(tile), most) ?? this.escapeTile(at, Shared.tileOf(chaser), good, most) };
      this.think(`its ${style} nylocas is on me - leading it away to ${this.escape.tile ? key(this.escape.tile) : "nowhere"}`);
    }
    if (this.escape.tile && key(this.escape.tile) !== key(at)) this.walkTo(this.escape.tile);
    return true;
  }

  /**
   * Where to lead a homing nylocas: in her arena, well away from it (up to 10 tiles counts) and not far for this
   * bot - the best by that score, the same tile every time for the same picture.
   */
  escapeTile(at, from, good, most = 16) {
    const box = Verzik.ARENA;
    let best = null;
    for (let x = box.minX + 1; x < box.maxX; x++) {
      for (let y = box.minY + 1; y < box.maxY; y++) {
        const tile = { x, y, z: at.z ?? 0 };
        const away = Math.max(Math.abs(x - from.x), Math.abs(y - from.y));
        const walk = Math.max(Math.abs(x - at.x), Math.abs(y - at.y));
        // Well away from it, not just a few tiles along a wall (kofi saw one cornered, re-picking 2 tiles on each second).
        if (away < (most < 16 ? 3 : 6) || walk > most || !good(tile)) continue;
        const score = Math.min(away, 14) * 3 - walk;
        if (!best || score > best.score) best = { ...tile, score };
      }
    }
    return best ? { x: best.x, y: best.y, z: best.z } : null;
  }

  /**
   * Phase 3: the King beside her with the scythe, the rest bowing her from two tiles out; the prayer for what she
   * has in the air; a yellow each; the green ball taken or bounced; away from its tornado.
   */
  verzikPhase3(room, boss) {
    const { player } = this;
    const combat = player.getCombat();
    const now = Shared.cycle();
    const at = Shared.tileOf(player);
    const tank = this.role === TANK_ROLE;
    const incoming = room.p3Incoming && room.p3Incoming.at >= now ? room.p3Incoming.style : null;
    this.overhead = incoming === "magic" ? "PROTECT_FROM_MAGIC" : incoming === "ranged" ? "PROTECT_FROM_MISSILES"
      : Shared.distanceTo(boss, at) <= 1 ? "PROTECT_FROM_MELEE" : "PROTECT_FROM_MISSILES";
    this.prayers();
    // Eating and potions first, every tick, whatever else it's doing - it can eat on the move (kofi: the King died not
    // eating up - dodging webs and circling his tornado came first, every tick).
    {
      const greenOn = room.greenOn?.target === player;
      // The King kept up at 90% while webs are down (kofi: stuck in one beside her, her attack killed him from 31).
      const webbing = (room.webs?.size ?? 0) > 0;
      this.eatAt = greenOn ? GREEN_EAT_AT : tank ? (webbing ? 0.9 : 0.8) : room.enraged ? 0.75 : 0.6;
      this.consume();
    }
    // A web on its way down onto its tile (or lying there, not stuck yet): to the nearest web-free tile it can reach
    // without touching one, 2+ from her (kofi: they didn't avoid the webs) - keep moving through her web spin.
    {
      const webs = room.webs ?? new Map();
      if (webs.has(key(at)) && !Shared.frozen(player)) {
        const reach = this.webReach(room);
        const taken = new Set(this.team.bots.filter((bot) => bot !== this).map((bot) => key(Shared.tileOf(bot.player))));
        // Never off a web into its own tornado: 2+ tiles from it, the further the better when as near.
        const twister = [...(room.minions ?? [])].find((npc) => npc.__tornado?.target === player && npc.isRegistered());
        const tw = twister ? Shared.tileOf(twister) : null;
        let best = null;
        for (const [k] of reach) {
          if (k === key(at) || taken.has(k)) continue;
          const [x, y] = k.split(",").map(Number);
          const tile = { x, y, z: at.z };
          if (Shared.distanceTo(boss, tile) < 2) continue;
          const gap = tw ? Math.max(Math.abs(x - tw.x), Math.abs(y - tw.y)) : 99;
          if (gap < 2) continue;
          // Webs still flying that land beside it count against it (kofi: the King dodged one and was caught by the next).
          let flying = 0;
          for (const [w, value] of webs) {
            if (value) continue;
            const [wx, wy] = w.split(",").map(Number);
            if (Math.max(Math.abs(wx - x), Math.abs(wy - y)) <= 1) flying++;
          }
          const steps = Math.max(Math.abs(x - at.x), Math.abs(y - at.y)) + flying * 2;
          if (!best || steps < best.steps || (steps === best.steps && gap > best.gap)) best = { tile, steps, gap };
        }
        if (best) {
          if (combat.getTarget?.()) combat.clearInteraction();
          if (this.webDodge !== key(at)) this.think("a web's coming down on me - moving");
          this.webDodge = key(at);
          this.walkTo(best.tile);
          return;
        }
      }
    }
    const green = room.greenOn?.target === player;
    // Up for the green ball (up to 74% of its hitpoints) and the tank above 80 (Wiki: her melee hits 63).
    // Her tornadoes take half its hitpoints a catch (Wiki: keep 50-60 or more): higher once she's enraged.
    this.eatAt = green ? GREEN_EAT_AT : tank ? 0.8 : room.enraged ? 0.75 : 0.6;
    // A bow she's chasing: first of all, straight away from her and kept 4+ tiles off - she walks a tile a tick, a bot
    // runs two - so after 10 seconds out of her reach she turns to the nearest, the King beside her (tested: a void
    // bot she locked onto stepped back a tile at a time or stopped to drink, and was meleed all phase).
    if (!tank && room.target === player && Shared.distanceTo(boss, at) < 4) {
      const size = Math.max(1, boss.getSize?.() ?? 1);
      const cx = boss.getLocation().getX() + (size - 1) / 2;
      const cy = boss.getLocation().getY() + (size - 1) / 2;
      const box = Verzik.ARENA;
      const away = { x: Math.max(box.minX, Math.min(box.maxX, Math.round(at.x + Math.sign(at.x - cx || 1) * 5))), y: Math.max(box.minY, Math.min(box.maxY, Math.round(at.y + Math.sign(at.y - cy || 1) * 5))), z: 0 };
      // Floor it can stand on (tested: the straight-away tile was past the arena's wall and it never moved).
      const clear = (tile) => Shared.distanceTo(boss, { ...tile, z: 0 }) >= 4 && !room.webs?.has?.(key(tile)) && Shared.floorFree(room.area, tile);
      const to = clear(away) ? away : this.safeTileNear(room, away, clear, 4) ?? this.safeTileNear(room, at, clear, 8);
      if (to) {
        if (combat.getTarget?.()) combat.clearInteraction();
        if (this.kitingHer !== room) this.think("she's on me - keeping clear till she turns to the King");
        this.kitingHer = room;
        this.walkTo(to);
        return;
      }
    }
    if (this.consume()) return;
    // Her nylocas special (the first of her four): as in phase 2 (they blew up on a bot that ignored them, tested).
    if (this.dealWithChaser(room, at, (tile) => room.webs?.has?.(key(tile)))) return;
    // A yellow each: the nearest free one (Wiki: each pool holds one player).
    const dots = room.dots && room.dots.at >= now ? room.dots.tiles : null;
    if (dots) {
      const mine = this.team.dotPlan(room, dots).get(this);
      if (mine && this.dotFor !== room.dots) {
        this.dotFor = room.dots;
        this.think(`yellows - mine at ${key(mine)}, ${Math.max(Math.abs(mine.x - at.x), Math.abs(mine.y - at.y))} tiles away, ${room.dots.at - now} ticks`);
      }
      if (mine) {
        if (combat.getTarget?.()) combat.clearInteraction();
        this.walkTo(mine);
        return;
      }
    }
    // The green ball: taken, unless it would kill - then bounced to the nearest teammate (Wiki).
    if (green && player.getHitpoints() / Math.max(1, player.getSkillManager().getMaxLevel(core.Skill.HITPOINTS)) < GREEN_BOUNCE_BELOW) {
      // To the nearest teammate it hasn't been to yet (a pass to one it has been to lands the full hit).
      const seen = room.greenOn?.visited ?? new Set();
      const mate = this.team.bots.filter((bot) => bot !== this && bot.player.isRegistered() && bot.player.getHitpoints() > 0 && !seen.has(bot.player))
        .sort((a, b) => Shared.distanceTo(a.player, at) - Shared.distanceTo(b.player, at))[0];
      if (mate && Shared.distanceTo(mate.player, at) > 1) {
        if (this.greenFor !== room.greenOn) this.think(`green ball on me - passing it to ${Shared.displayName(mate.player)}`);
        this.greenFor = room.greenOn;
        if (player.getCombat().getTarget?.()) player.getCombat().clearInteraction();
        this.walkTo(Shared.tileOf(mate.player));
        return;
      }
      // There (or nobody left to pass to): it stands till the ball's landed - never back to her with it on (kofi: the
      // King ran back to attack her with it). Its own tornado 2 tiles off still moves it (below).
      const twister = [...(room.minions ?? [])].find((npc) => npc.__tornado?.target === player && npc.isRegistered());
      if (!twister || Shared.distanceTo(twister, at) > 2) {
        if (player.getCombat().getTarget?.()) player.getCombat().clearInteraction();
        player.getMovementQueue().reset();
        return;
      }
    }
    // Off a web; stuck in one, it hits the web (10 hitpoints) to break free (Wiki) before it bursts.
    const web = room.webs?.get?.(key(at));
    if (web) {
      if (Shared.frozen(player) && web.npc?.isRegistered?.()) {
        if (combat.getTarget?.() !== web.npc) combat.attack(web.npc);
        if (this.webFor !== web) this.think("stuck in a web - breaking out");
        this.webFor = web;
        return;
      }
      const off = this.safeTileNear(room, at, (tile) => !room.webs.has(key(tile)), 2);
      if (off) {
        this.walkTo(off);
        return;
      }
    }
    // (After the web: one stuck in a web breaks out first - it can't step from its tornado while held.)
    // Its tornado (kofi: keep attacking while it chases; the King circles her, never runs off): a run step round her -
    // the King along her side, the bows 3-7 out - only once it's 2 tiles off, keeping the way round it's going;
    // its target kept, so it swings or shoots again as it lands.
    // Steps while its weapon is between attacks, swings or shoots when it's ready and the tornado's 3+ off; the King
    // from 4 tiles off (he was caught reacting at 2), the bows from 2. Its target dropped while it steps (kept, the
    // combat walked it straight back towards the tornado).
    const tornado = [...(room.minions ?? [])].find((npc) => npc.__tornado?.target === player && npc.isRegistered());
    if (tornado) {
      const gap = Shared.distanceTo(tornado, at);
      const ready = combat.getAttackDelay() <= 0;
      const canHit = ready && gap >= 3 && (!tank || Shared.distanceTo(boss, at) <= 1);
      // A step already on its way is walked to the end, unless the tornado's right on it (kofi: the King zig-zagged -
      // a fresh step every tick, flipping between two as good).
      const going = this.orbitTo && key(this.orbitTo) !== key(at) && player.getMovementQueue().isMovings?.() && gap >= 2;
      if (going) return;
      this.orbitTo = null;
      if (gap <= (tank ? 4 : 3) && !canHit) {
        const step = this.orbitStep(room, boss, at, Shared.tileOf(tornado), tank);
        this.orbitTo = step;
        if (step) {
          if (this.orbitFor !== tornado) this.think(tank ? "tornado on me - circling her, swinging between steps" : "tornado on me - a step round her, shooting between steps");
          this.orbitFor = tornado;
          if (combat.getTarget?.()) combat.clearInteraction();
          this.player.getMovementQueue().reset();
          this.walkTo(step);
          return;
        }
      }
    }
    const set = tank ? VERZIK_GEAR.melee.mdps : VERZIK_GEAR.ranged[this.role];
    if (!this.wearSet(set)) {
      if (combat.getTarget?.()) combat.clearInteraction();
      return;
    }
    // The King tanks (kofi): she locks onto him (the nearest as she starts); beside her with the scythe, and one step
    // away the tick two before each of her attacks so she can't melee him (Wiki: "one tick before her attack, the tank
    // walks under or away" - away, as it displaces her and gives time to react); she follows a step and he's beside
    // her again. Her beat is 7 ticks, 5 once enraged; as in phase 2 she sees where he stood the tick before.
    if (tank && !room.transition) {
      const every = room.enraged ? Verzik.P3.enraged : Verzik.P3.every;
      const ticks = room.ticks ?? 0;
      let next = ticks + 1;
      while (next % every !== 0) next++;
      const beside = Shared.distanceTo(boss, at) <= 1;
      if (beside && next - ticks === 2) {
        const size = Math.max(1, boss.getSize?.() ?? 1);
        const cx = boss.getLocation().getX() + (size - 1) / 2;
        const cy = boss.getLocation().getY() + (size - 1) / 2;
        const dx = Math.sign(at.x - cx);
        const dy = Math.sign(at.y - cy);
        const clear = (tile) => Shared.distanceTo(boss, { ...tile, z: 0 }) >= 2 && Shared.floorFree(room.area, tile)
          && !room.webs?.has?.(key(tile)) && Verzik.ARENA.minX <= tile.x && tile.x <= Verzik.ARENA.maxX && Verzik.ARENA.minY <= tile.y && tile.y <= Verzik.ARENA.maxY;
        const straight = { x: at.x + dx, y: at.y + dy, z: 0 };
        const away = clear(straight) ? straight : this.safeTileNear(room, at, clear, 1);
        if (away) {
          if (combat.getTarget?.()) combat.clearInteraction();
          if (this.tankStep !== next) this.think("her attack's next - a step away so she can't melee me");
          this.tankStep = next;
          this.player.getMovementQueue().reset();
          this.player.getMovementQueue().addSteps(Shared.loc(away));
          return;
        }
      }
    }
    // The bows three tiles or more out from her (her melee hits whoever is beside her target) - further than the King
    // beside her, so when she picks the nearest it's him (tested: at two tiles a bow bot was as near, and she took it).
    if (!tank && Shared.distanceTo(boss, at) <= 2) {
      const out = this.safeTileNear(room, at, (tile) => Shared.distanceTo(boss, { ...tile, z: 0 }) >= 3 && Shared.distanceTo(boss, { ...tile, z: 0 }) <= 7 && !room.webs?.has?.(key(tile)), 3);
      if (out) {
        if (combat.getTarget?.()) combat.clearInteraction();
        this.walkTo(out);
        return;
      }
    }
    // With webs down, into reach by its own way round them, not combat's walk straight over them (kofi: the King kept
    // getting stuck in webs): beside her for the King, within its bow's reach for the rest; then the attack.
    if (room.webs?.size) {
      const reach = tank ? 1 : 7;
      if (Shared.distanceTo(boss, at) > reach) {
        const ways = this.webReach(room);
        let best = null;
        for (const [k] of ways) {
          const [x, y] = k.split(",").map(Number);
          const tile = { x, y, z: at.z };
          const d = Shared.distanceTo(boss, tile);
          if (d < (tank ? 1 : 3) || d > reach) continue;
          const steps = Math.max(Math.abs(x - at.x), Math.abs(y - at.y));
          if (!best || steps < best.steps) best = { tile, steps };
        }
        if (best) {
          if (combat.getTarget?.()) combat.clearInteraction();
          if (!this.webApproaching) this.think("webs down - round them to her");
          this.webApproaching = true;
          this.walkTo(best.tile);
          return;
        }
      }
    }
    this.webApproaching = false;
    if (combat.getTarget?.() !== boss) combat.attack(boss);
  }

  /** Steps along `tiles` from index `from` to `to` (each beside the last: a path walked tile by tile, never across). */
  stepAlong(tiles, from, to) {
    const queue = this.player.getMovementQueue();
    queue.reset();
    for (let i = from; i <= to; i++) queue.addSteps(Shared.loc(tiles[i]));
  }

  /**
   * Chosen for the Shadow Realm: the red path tile by tile from the realm's start, a wait on the third row
   * for the team (Wiki), then on to the end and the portal.
   */
  runMaze(room) {
    const maze = room.maze;
    const path = maze.path;
    const at = Shared.tileOf(this.player);
    if (at.z !== Sotetseg.REALM.z) return;
    if (this.mazeRun !== maze) {
      this.mazeRun = maze;
      this.mazeWaitUntil = null;
      this.runFurthest = -1;
      this.think("chosen for the maze - following the red path");
    }
    const mine = path.findIndex((tile) => tile.x === at.x && tile.y === at.y);
    // How far along it has got: off the end (to the portal) is still the end, never back to the start.
    if (mine > this.runFurthest) this.runFurthest = mine;
    const third = path.findIndex((tile) => tile.y >= Sotetseg.REALM.minY + 2);
    const moving = this.player.getMovementQueue().isMovings?.();
    if (moving) return;
    if (this.runFurthest >= path.length - 1) {
      this.toPortal(room, path, at);
      return;
    }
    if (mine < 0 && this.runFurthest < 0) {
      // Below the maze still: straight under its first tile, then onto it.
      const first = path[0];
      this.stepAlong([{ x: first.x, y: first.y - 1, z: first.z }, ...path], 0, Math.max(1, third));
      return;
    }
    if (mine < third) {
      this.stepAlong(path, mine + 1, third);
      return;
    }
    if (mine === third && this.mazeWaitUntil == null) {
      this.mazeWaitUntil = this.team.tick + randomInt(...MAZE_WAIT_TICKS);
      this.think("third row - waiting for the team to line up");
    }
    if (this.team.tick < (this.mazeWaitUntil ?? 0)) return;
    if (mine >= 0 && mine < path.length - 1) this.stepAlong(path, mine + 1, path.length - 1);
  }

  /** Off the end of the path: */
  toPortal(room, path, at) {
    // Off the end: up off the top and along it to the portal (a route back through the maze walked its glow
    // back down the path, the team after it and the vortex onto them - tested), then through it.
    const portal = Sotetseg.REALM.portal;
    if (Math.max(Math.abs(at.x - portal.x), Math.abs(at.y - portal.y)) <= 1) {
      this.think("through the portal");
      room.leaveRealm(this.player);
      return;
    }
    const end = path[path.length - 1];
    this.stepAlong([{ x: end.x, y: portal.y - 1, z: end.z }, { x: portal.x, y: portal.y - 1, z: end.z }], 0, 1);
  }

  /**
   * In the arena while someone runs the maze: the runner's glowing tile followed along the path, tile by tile
   * and never past it (Wiki: the others see only the runner's tile).
   */
  followMaze(room) {
    const maze = room.maze;
    const glow = maze.glow;
    if (!glow) return;
    const path = maze.path.map(Sotetseg.toReal);
    const lead = path.findIndex((tile) => tile.x === glow.x && tile.y === glow.y);
    if (lead < 0) return;
    const at = Shared.tileOf(this.player);
    const mine = path.findIndex((tile) => tile.x === at.x && tile.y === at.y);
    if (mine >= lead || this.player.getMovementQueue().isMovings?.()) return;
    if (this.mazeAt !== maze) {
      this.mazeAt = maze;
      this.think(`following ${maze.runner.getUsername()}'s glow on the path`);
    }
    if (mine < 0) {
      const first = path[0];
      // From where they were pulled to: under the first tile, then onto the path.
      if (at.y < first.y - 1 || at.x !== first.x) {
        this.walkTo({ x: first.x, y: first.y - 1, z: first.z });
        return;
      }
      this.stepAlong(path, 0, lead);
      return;
    }
    this.stepAlong(path, mine + 1, lead);
  }

  fightVasilias(room) {
    const boss = room.vasilias;
    const combat = this.player.getCombat();
    // The protection for his form (kofi: they kept Protect from Melee through his ranged and magic forms; Wiki:
    // the right prayer leaves 17 of his 70 from range or magic and blocks his melee).
    this.overhead = { ranged: "PROTECT_FROM_MISSILES", magic: "PROTECT_FROM_MAGIC" }[boss?.__vasiliasStyle] ?? "PROTECT_FROM_MELEE";
    this.eatAt = EAT_AT;
    this.prayers();
    if (!boss || boss.getHitpoints() <= 0) return;
    if (this.consume()) return;
    const style = boss.__vasiliasStyle;
    if (!style || room.arriving > 0) {
      this.wearSet(NYLO_GEAR[this.role].melee);
      this.walkTo(VASILIAS_SPOTS[this.role]);
      return;
    }
    if (this.formSeen !== room.formChanges) {
      this.formSeen = room.formChanges;
      this.formGoAt = this.team.tick + randomInt(...VASILIAS_REACT);
      if (combat.getTarget?.()) combat.clearInteraction();
      this.think(`vasilias is ${style} - my whole ${style} set`);
    }
    this.vasiliasSet = style;
    // The King's specials: the godsword's defence drain in his first melee form, the claws after.
    let set = NYLO_GEAR[this.role][style];
    // His ranged form: the King's crossbows, not the bow, as in the waves (kofi).
    const bolts = this.role === TANK_ROLE && style === "ranged" && this.kingBolts();
    if (bolts) set = set.map((name) => (name === "TWISTED_BOW" ? "ASCENSION_CROSSBOWS" : name));
    if (this.role === TANK_ROLE && style === "melee" && this.player.getSpecialPercentage() >= 50) {
      const special = this.vasiliasBgs ? "DRAGON_CLAWS" : "BANDOS_GODSWORD";
      if (this.wearing(special) || this.slotOf([item(special)]) >= 0) {
        set = [...set.filter((name) => name !== "SCYTHE_OF_VITUR"), special];
        if (this.wearSet(set) && !this.player.isSpecialActivated()) {
          core.CombatSpecial.activate(this.player);
          if (!this.vasiliasBgs) this.think("bandos godsword spec on him - 50 defence");
          this.vasiliasBgs = true;
        }
      }
    }
    if (!this.wearSet(set) || this.team.tick < (this.formGoAt ?? 0)) {
      if (combat.getTarget?.()) combat.clearInteraction();
      return;
    }
    if (bolts) this.rapid();
    // A hit landing after his change would heal him: hold it - a tick to spare, as the room may count its
    // tick after the bots (tested: hits a tick late healed him 190).
    const left = Nylocas.VASILIAS.formTicks - (room.formTicks ?? 0);
    // Only the swing about to go out is held (its cooldown counted too, every swing was held and reset).
    if (Math.max(0, combat.getAttackDelay()) <= 1 && this.hitLead(boss) >= left - 1) {
      if (combat.getTarget?.()) combat.clearInteraction();
      return;
    }
    if (combat.getTarget?.() !== boss) combat.attack(boss);
  }

  /**
   * Out of its sight on the far side of the tank: a floor tile it won't see from where it is or the next
   * BLOAT_LOOKAHEAD ticks of its walk, off its path, the nearest first, a teammate's tile last.
   */
  /**
   * Whether the walking Bloat sees `tile` now or in its next `ticks` of walking (corner to corner round
   * its loop, as hideFromBloat follows it): a bot that stepped in the moment the barrier was clear was
   * seen a few steps later.
   */
  bloatWillSee(room, tile, ticks) {
    const bloat = room.bloat;
    const state = room.state;
    const size = bloat.getSize?.() ?? 5;
    const speed = state.ran ? 2 : 1;
    let { x, y } = Shared.tileOf(bloat);
    let corner = state.corner;
    for (let tick = 0; tick <= ticks; tick++) {
      const ghost = { getLocation: () => Shared.loc({ x, y, z: tile.z }), getSize: () => size };
      if (Bloat.bloatSees(ghost, tile, room.area)) return true;
      for (let step = 0; step < speed; step++) {
        let goal = Bloat.CORNERS[corner];
        if (x === goal.x && y === goal.y) {
          corner = (corner + (state.reverse ? 3 : 1)) % 4;
          goal = Bloat.CORNERS[corner];
        }
        x += Math.sign(goal.x - x);
        y += Math.sign(goal.y - y);
      }
    }
    return false;
  }

  hideFromBloat(room) {
    const bloat = room.bloat;
    const state = room.state;
    const here = Shared.tileOf(this.player);
    const size = bloat.getSize?.() ?? 5;
    // Where it will be: on round its loop, corner after corner as it walks them (Bloat.walk), a tile a tick
    // (two running). Asleep, where it is till it wakes, then its first BLOAT_LOOKAHEAD ticks of walking
    // too: hidden only from where it lay, they were seen - and flied - a few steps after it got up (kofi).
    // Stopping the look-ahead at its corner, a bot hid in the next corner along and it turned and saw it.
    const at = Shared.tileOf(bloat);
    const speed = state.ran ? 2 : 1;
    const wakeIn = state.asleep ? Math.max(0, BLOAT_DOWN_TICKS - state.sleepTicks) : 0;
    const futures = [];
    let x = at.x;
    let y = at.y;
    let corner = state.corner;
    for (let tick = 0; tick <= wakeIn + BLOAT_LOOKAHEAD; tick++) {
      futures.push({ x, y });
      const steps = tick < wakeIn ? 0 : speed;
      for (let step = 0; step < steps; step++) {
        let goal = Bloat.CORNERS[corner] ?? at;
        if (x === goal.x && y === goal.y) {
          corner = (corner + (state.reverse ? 3 : 1)) % 4;
          goal = Bloat.CORNERS[corner];
        }
        x += Math.sign(goal.x - x);
        y += Math.sign(goal.y - y);
      }
    }
    // Each place it'll stand once (asleep it stays put for many ticks).
    const places = [...new Map(futures.map((tile) => [key(tile), tile])).values()];
    const ghosts = places.map((tile) => ({ getLocation: () => Shared.loc({ ...tile, z: here.z }), getSize: () => size }));
    const under = (tile) => futures.some((f) => tile.x >= f.x - 1 && tile.x <= f.x + size && tile.y >= f.y - 1 && tile.y <= f.y + size);
    const seenBy = (tile) => ghosts.filter((ghost) => Bloat.bloatSees(ghost, tile, room.area)).length;
    const falling = room.fallingHands ?? new Map();
    // A shadow under it, wherever it stands, moves it on (the King stood on one by his hiding tile, was
    // stunned there and the Bloat ran round to him).
    const onShadow = falling.has(key(here));
    if (onShadow && !this.shadowNoted) this.think("a hand's shadow under me - moving off it");
    this.shadowNoted = onShadow;
    const keep = !onShadow && this.hideTile && !under(this.hideTile) && !falling.has(key(this.hideTile)) && seenBy(this.hideTile) === 0;
    // Its own mind (kofi): a move it only sees coming waits a tick or two, each bot its own; in its
    // sight now, on a shadow or under it, it goes at once.
    const urgent = onShadow || under(here) || seenBy(here) > 0 || !this.hideTile;
    if (!keep && !urgent && this.moveAfter == null) this.moveAfter = this.team.tick + randomInt(...BLOAT_REACT);
    if (!keep && (urgent || this.team.tick >= (this.moveAfter ?? 0))) {
      this.moveAfter = null;
      const taken = new Set(this.team.bots.filter((bot) => bot !== this && bot.hideTile).map((bot) => key(bot.hideTile)));
      let best = null;
      for (let dx = -BLOAT_HIDE_RANGE; dx <= BLOAT_HIDE_RANGE; dx++) {
        for (let dy = -BLOAT_HIDE_RANGE; dy <= BLOAT_HIDE_RANGE; dy++) {
          const tile = { x: here.x + dx, y: here.y + dy, z: here.z };
          if (!Bloat.inFloor(tile) || under(tile) || falling.has(key(tile)) || !Shared.floorFree(room.area, tile)) continue;
          const crowded = [...taken].some((spot) => { const [tx, ty] = spot.split(",").map(Number); return Math.max(Math.abs(tx - tile.x), Math.abs(ty - tile.y)) <= 1; });
          const score = seenBy(tile) * 100 + (this.bloatSteps(room).get(key(tile)) ?? 999) + (taken.has(key(tile)) ? 8 : crowded ? 3 : 0);
          if (!best || score < best.score) best = { tile, score };
        }
      }
      this.hideTile = best?.tile ?? null;
    }
    const to = this.hideTile;
    // kofi: walking while it walks; running while it runs (40-60%, and below 40% when it does), and when
    // running in on it or away to safety after a down.
    // Getting to safety counts as in its sight now or within the look-ahead (walking, it followed them down a side).
    const exposed = seenBy(here) > 0 || under(here);
    if (this.escaping && !exposed) this.escaping = false;
    const run = state.ran || this.escaping || exposed || onShadow;
    if (this.player.isRunningReturn?.() !== run) this.player.setRunning(run);
    if (!to || (here.x === to.x && here.y === to.y)) return;
    if (!this.player.getMovementQueue().isMovings?.() || this.walkingTo !== key(to)) {
      this.walkingTo = key(to);
      core.PathFinder.calculateWalkRoute(this.player, to.x, to.y);
    }
  }

  /**
   * Its own tile beside the Bloat to hit it from (melee: one touching its 5x5), the nearest to it, not
   * one a teammate holds, off any falling hand's shadow.
   */
  /**
   * Steps to every floor tile round the tank from where it stands, walking as players do (diagonals too),
   * not through the tank or the Bloat's body - once a tick.
   */
  bloatSteps(room) {
    if (this.stepsTick === this.team.tick) return this.steps;
    const here = Shared.tileOf(this.player);
    const at = Shared.tileOf(room.bloat);
    const size = room.bloat.getSize?.() ?? 5;
    const body = (x, y) => x >= at.x && x < at.x + size && y >= at.y && y < at.y + size;
    const open = (x, y) => (Bloat.inFloor({ x, y }) || (x === here.x && y === here.y)) && !body(x, y) && Shared.floorFree(room.area, { x, y, z: here.z });
    const steps = new Map([[key(here), 0]]);
    const queue = [here];
    while (queue.length) {
      const tile = queue.shift();
      const next = steps.get(key(tile)) + 1;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          if (!dx && !dy) continue;
          const x = tile.x + dx;
          const y = tile.y + dy;
          if (steps.has(`${x},${y}`) || !open(x, y)) continue;
          // A diagonal only past two open sides, as the pathfinder walks.
          if (dx && dy && (!open(tile.x + dx, tile.y) || !open(tile.x, tile.y + dy))) continue;
          steps.set(`${x},${y}`, next);
          queue.push({ x, y });
        }
      }
    }
    this.stepsTick = this.team.tick;
    this.steps = steps;
    return steps;
  }

  bloatAttackTile(room) {
    const bloat = room.bloat;
    const falling = room.fallingHands ?? new Map();
    const here = Shared.tileOf(this.player);
    // Sometimes beside a teammate on its tile, sometimes its own (kofi: not always the same).
    if (this.shareDown !== room.state.downs) {
      this.shareDown = room.state.downs;
      this.shares = Math.random() < 0.3;
    }
    const held = (tile) => !this.shares && this.team.bots.some((bot) => bot !== this && bot.attackTile && key(bot.attackTile) === key(tile));
    if (this.attackTile && Shared.distanceTo(bloat, this.attackTile) === 1 && !falling.has(key(this.attackTile)) && !held(this.attackTile)) return this.attackTile;
    const at = Shared.tileOf(bloat);
    const size = bloat.getSize?.() ?? 5;
    let best = null;
    for (let x = at.x - 1; x <= at.x + size; x++) {
      for (let y = at.y - 1; y <= at.y + size; y++) {
        const tile = { x, y, z: here.z };
        // Its sides only - melee doesn't reach from a corner.
        const corner = (x === at.x - 1 || x === at.x + size) && (y === at.y - 1 || y === at.y + size);
        if (corner || Shared.distanceTo(bloat, tile) !== 1 || held(tile) || falling.has(key(tile)) || !Shared.floorFree(room.area, tile)) continue;
        // How far it really is to walk (round the tank, not through the Bloat), not as the crow flies -
        // that sent them all the way round to its far side (kofi).
        const far = this.bloatSteps(room).get(key(tile)) ?? 999;
        if (!best || far < best.far) best = { tile, far };
      }
    }
    this.attackTile = best?.tile ?? null;
    if (best) this.think(`my tile against it: ${key(best.tile)}, ${best.far} steps away`);
    return this.attackTile;
  }

  /** Off a falling hand's shadow (Bloat: room.fallingHands) to the nearest clear tile beside it. */
  dodgeHands(room) {
    const falling = room.fallingHands;
    const here = Shared.tileOf(this.player);
    if (!falling?.has(key(here))) return false;
    let best = null;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const tile = { x: here.x + dx, y: here.y + dy, z: here.z };
        if ((dx === 0 && dy === 0) || falling.has(key(tile)) || !Shared.floorFree(room.area, tile)) continue;
        if (room.bloat && Shared.distanceTo(room.bloat, tile) === 0) continue;
        best = tile;
        break;
      }
    }
    if (!best) return false;
    this.player.setRunning(true);
    core.PathFinder.calculateWalkRoute(this.player, best.x, best.y);
    this.think("a hand's shadow under me - stepping off it");
    return true;
  }

  /**
   * A later room's boss dead (kofi: as at the Maiden): talking where it stands till its exitAt, then out
   * through the room's barrier (EXITS) where it is nearest, and on to wait before the next passage.
   */
  leaveRoom(room) {
    const exit = EXITS[room.key];
    if (!exit || this.team.tick < (this.exitAt ?? 0)) return;
    const at = Shared.tileOf(this.player);
    const barrier = exit.barrier;
    if (barrier && !this.outOfRoom && barrier.y != null) {
      // Across y (the Nylocas'): out to the far side at its own x along it.
      const inside = barrier.inside === "south" ? at.y < barrier.y : at.y > barrier.y;
      if (inside) {
        const x = this.barrierX ??= randomInt(barrier.minX, barrier.maxX);
        const gate = { x, y: barrier.y + (barrier.inside === "south" ? -1 : 1), z: at.z };
        if (at.x === gate.x && at.y === gate.y) {
          if (!this.leaving) this.think("out through the barrier");
          this.leaving = true;
          room.passBarrier(this.player, barrierAt(x, barrier.y, at.z, barrier.face));
          return;
        }
        if (!this.player.getMovementQueue().isMovings?.() || this.walkingTo !== key(gate)) {
          this.walkingTo = key(gate);
          this.player.setRunning(true);
          core.PathFinder.calculateWalkRoute(this.player, gate.x, gate.y);
        }
        return;
      }
    } else if (barrier && !this.outOfRoom) {
      const inside = barrier.inside === "east" ? at.x > barrier.x : at.x < barrier.x;
      if (inside) {
        const y = Math.min(barrier.maxY, Math.max(barrier.minY, at.y));
        const gate = { x: barrier.x + (barrier.inside === "east" ? 1 : -1), y, z: at.z };
        if (at.x === gate.x && at.y === gate.y) {
          if (!this.leaving) this.think("out through the barrier");
          this.leaving = true;
          room.passBarrier(this.player, barrierAt(barrier.x, y, at.z));
          return;
        }
        if (!this.player.getMovementQueue().isMovings?.() || this.walkingTo !== key(gate)) {
          this.walkingTo = key(gate);
          // Running out (kofi: they walked to it), the ones brought back from the dead too - back where they
          // stood before the fight, they cross the whole room to get out.
          this.player.setRunning(true);
          core.PathFinder.calculateWalkRoute(this.player, gate.x, gate.y);
        }
        return;
      }
    }
    if (!this.outOfRoom) this.think("out of the room");
    this.outOfRoom = true;
    this.leaving = false;
    // Xarpus' skeleton (3171, 4397) is past his far barrier, by his door: looted once out (kofi: the King).
    if (room.key === "XARPUS" && this.takeDawnbringer(room)) return;
    // The supply chest first (kofi: run to it before milling about), a moment there, then the wait.
    if (exit.chest && !this.restocked) {
      // A walkable tile by the chest - sharing one with a teammate is fine there (kofi).
      if (!this.chestStand) {
        const open = exit.chest.stand.filter((tile) => Shared.floorFree(room.area, { ...tile, z: at.z }));
        this.chestStand = pick(open.length ? open : exit.chest.stand);
      }
      const there = at.x === this.chestStand.x && at.y === this.chestStand.y;
      if (!there) {
        if (!this.player.getMovementQueue().isMovings?.() || this.walkingTo !== key(this.chestStand)) {
          this.walkingTo = key(this.chestStand);
          this.player.setRunning(true);
          core.PathFinder.calculateWalkRoute(this.player, this.chestStand.x, this.chestStand.y);
        }
        // Blocked (a teammate on it, a wall): it gives up after a while rather than stand stuck.
        this.chestSince ??= this.team.tick;
        if (this.team.tick - this.chestSince < CHEST_GIVE_UP) return;
      } else if (this.chestUntil == null) {
        this.chestUntil = this.team.tick + randomInt(...CHEST_TICKS);
        this.player.setPositionToFace?.(Shared.loc({ x: exit.chest.x, y: exit.chest.y, z: at.z }));
        this.player.performAnimation(new core.Animation(CHEST_ANIMATION));
        this.think("at the supply chest - restocking");
        return;
      }
      if (this.chestUntil != null && this.team.tick < this.chestUntil) return;
      this.restocked = true;
      this.think("restocked - to the passage, waiting for the next room");
    }
    if (exit.vault) {
      this.intoVault(room, exit);
      return;
    }
    this.waitIn(room, exit.wait);
  }

  /**
   * In the vault (kofi): a moment, then to its own chest (Rewards: a random one each) and open it, as a player
   * does - the chest swings open, purple with a unique. Its loot goes into the drop book (the raid's BOSS_KEY,
   * a unique as its rare), so the King's kill count there goes up one a raid; its chest is left empty.
   */
  lootChest(room) {
    if (this.lootedIn === room) return;
    const chest = Rewards.CHESTS[room.slots?.get(this.player)];
    if (!chest) return;
    if (this.team.lootPlanned !== room) this.team.planLoot(room);
    // Off to its chest as soon as it's in (kofi: they stood waiting for the whole team first).
    this.lootAt ??= this.team.tick + randomInt(...CHEST_LOOT_WAIT);
    if (this.team.tick < this.lootAt) return;
    const at = Shared.tileOf(this.player);
    const inside = (tile) => tile.x >= chest.x && tile.x < chest.x + CHEST_SIZE && tile.y >= chest.y && tile.y < chest.y + CHEST_SIZE;
    const beside = (tile) => !inside(tile) && tile.x >= chest.x - 1 && tile.x <= chest.x + CHEST_SIZE && tile.y >= chest.y - 1 && tile.y <= chest.y + CHEST_SIZE;
    // In front of it (kofi: not at its side): the middle tile of the side facing into the vault - the north
    // chest's south side, the east chests' west side, the west chests' east side (Rewards CHESTS face 0/1/3).
    const front = { x: chest.x + [1, -1, 1, CHEST_SIZE][chest.face], y: chest.y + [-1, 1, CHEST_SIZE, 1][chest.face], z: at.z };
    if (!this.chestTile) {
      // Its front, or (blocked) the free tile along its sides nearest it.
      const sides = [];
      for (let i = 0; i < CHEST_SIZE; i++) {
        sides.push({ x: chest.x + i, y: chest.y - 1 }, { x: chest.x + i, y: chest.y + CHEST_SIZE }, { x: chest.x - 1, y: chest.y + i }, { x: chest.x + CHEST_SIZE, y: chest.y + i });
      }
      const free = sides.map((tile) => ({ ...tile, z: at.z })).filter((tile) => Shared.floorFree(room.area, tile));
      this.chestTile = Shared.floorFree(room.area, front) ? front
        : (free.length ? free : sides).sort((a, b) => Shared.distanceTo(this.player, a) - Shared.distanceTo(this.player, b))[0];
      this.chestSince = this.team.tick;
      this.think(`to my chest at ${key(chest)}`);
    }
    if (!(at.x === this.chestTile.x && at.y === this.chestTile.y) && !(beside(at) && this.team.tick - this.chestSince >= CHEST_GIVE_UP)) {
      if (this.team.tick - this.chestSince < CHEST_GIVE_UP) {
        if (!this.player.getMovementQueue().isMovings?.() || this.walkingTo !== key(this.chestTile)) {
          this.walkingTo = key(this.chestTile);
          // Run, not walked (kofi): straight to its chest.
          this.player.setRunning(true);
          core.PathFinder.calculateWalkRoute(this.player, this.chestTile.x, this.chestTile.y);
        }
        return;
      }
    }
    // At its chest it waits for the owner to open theirs first (kofi), talking (Team.vaultWait), then opens
    // its own when its turn comes - one by one, in a random order (Team.planOpen).
    if (!this.atChest) {
      this.atChest = true;
      this.player.setPositionToFace?.(Shared.loc({ x: chest.x + 1, y: chest.y + 1, z: at.z }));
      this.think(`at my chest (${key(at)}) - waiting for ${this.team.owner.getUsername()} to open theirs first`);
    }
    const ownerSlot = room.slots.get(this.team.owner);
    // Not waiting on an owner who's already left the vault.
    if (ownerSlot != null && !room.opened.has(ownerSlot) && this.team.raid.players.includes(this.team.owner)) return;
    if (this.openAt == null) this.team.planOpen(room);
    if (this.team.tick < this.openAt) return;
    const name = this.player.getUsername();
    const team = this.team;
    const king = this.persona === King.PERSONA;
    // A glowing chest (kofi): a word before it's opened - a scythe for the cash, or the King on his kill count.
    if (room.uniqueSlot === room.slots.get(this.player) && !this.purpleTeased) {
      this.purpleTeased = true;
      const kc = (DROPS.peek(name)?.kills ?? 0) + 1;
      const list = king ? King.VAULT.prePurple : VAULT_LOOT.prePurple;
      team.lines.push({ bot: this, text: (CHATS.fresh(list, king ? "vault:king-pre" : "vault:pre") ?? pick(list)).replace(/\{kc\}/g, String(kc)) });
      this.openAt = team.tick + randomInt(...PRE_PURPLE_PAUSE);
      return;
    }
    this.lootedIn = room;
    this.chestTile = null;
    this.player.setPositionToFace?.(Shared.loc({ x: chest.x + 1, y: chest.y + 1, z: at.z }));
    const loot = Rewards.lootOf(this.player);
    room.openChest(this.player, { x: chest.x, y: chest.y });
    // Its loot to the drop book, the chest emptied (nobody else can take it).
    const unique = loot.find((entry) => Rewards.isUnique(entry.id));
    const rare = unique ? describeLoot(unique) : null;
    DROPS.record(name, loot.map(describeLoot), rare);
    Rewards.setLoot(this.player, []);
    const kc = DROPS.peek(name)?.kills ?? 0;
    note(`  ${name} looted its chest (kc ${kc}): ${loot.map(describeLoot).join(", ") || "nothing"}`);
    this.think(rare ? `PURPLE - ${rare}` : "chest looted");
    const fill = (text) => text.replace(/\{item\}/g, itemWord(rare)).replace(/\{kc\}/g, String(kc));
    // Its own reaction (kofi), then everyone else's (Team.reactToLoot).
    const cabbage = !rare && loot.some((entry) => /cabbage/i.test(describeLoot(entry)));
    // What it got, talked about by its best item (kofi: a reaction to whatever loot it gets, VaultTalk).
    const best = !rare && !cabbage ? bestLoot(loot) : null;
    const own = rare ? (king ? King.VAULT.purple : VAULT_LOOT.purple)
      : cabbage ? (king ? King.VAULT.cabbage : VAULT_LOOT.cabbageOwn)
      : best ? (king ? best.talk.king ?? King.VAULT.plain : best.talk.own) : noCabbage(king ? King.VAULT.plain : VAULT_LOOT.plain);
    if (rare) team.purpleFirst();
    const said = CHATS.fresh(own, `vault:own:${king}:${rare ? "purple" : cabbage ? "cabbage" : best ? best.name : "plain"}`) ?? pick(own);
    // Not while it's waiting on the owner's purple (kofi): then it only asks for that.
    const waitingOnOwner = team.ownerPurple && !team.ownerPurple.done && team.ownerPurple.bot === this;
    if (!waitingOnOwner) team.lines.push({ bot: this, text: best ? VaultTalk.line(said, best) : fill(said), own: !rare });
    // Everyone's gz on the purple straight after its own line (kofi: whoever's it is, not only the King's).
    team.reactToLoot(name, rare, this, unique?.id, cabbage, best);
    // King of TOB's kill count for the raid, said once every chest's open and the gz is over (Team.process).
    // His tally of that purple first (kofi: before his kc), then his kill count - both once the gz is over.
    const tally = rare ? DROPS.totals(name)?.[rare] : null;
    if (king) team.kingKc = [...(tally ? [fill(pick(King.VAULT.tally)).replace(/\{count\}/g, String(tally))] : []), fill(pick(King.VAULT.kc))];
    // Its purple sold and split at the Grand Exchange once the vault's done (kofi, Split).
    if (unique && !team.trip) team.trip = new Split.GeTrip(team, this, unique.id, { core, note, logout });
  }

  /**
   * Verzik's exit (EXITS.VERZIK): running to its own tile before her treasure room door, then through it -
   * the first one there opens the vault (Raid.advance, as a player who uses it), the rest follow it in.
   */
  intoVault(room, exit) {
    const raid = this.team.raid;
    const at = Shared.tileOf(this.player);
    this.gate ??= { x: randomInt(exit.gate.minX, exit.gate.maxX), y: exit.gate.minY, z: at.z };
    const there = at.x >= exit.gate.minX && at.x <= exit.gate.maxX && at.y === exit.gate.minY;
    this.vaultSince ??= this.team.tick;
    if (!there && this.team.tick - this.vaultSince < PASSAGE_GIVE_UP) {
      if (!this.player.getMovementQueue().isMovings?.() || this.walkingTo !== key(this.gate)) {
        if (this.walkingTo !== key(this.gate)) this.think("running for her exit - loot time");
        this.walkingTo = key(this.gate);
        this.player.setRunning(true);
        core.PathFinder.calculateWalkRoute(this.player, this.gate.x, this.gate.y);
      }
      return;
    }
    this.gate = null;
    this.vaultSince = null;
    this.passing = true;
    // Its arrival comes after the team sees the vault built (Team.nextRoom): kept passing through that.
    this.enteringVault = true;
    this.player.getMovementQueue().reset();
    this.think("through the treasure room door");
    if (raid.room === room) raid.advance(this.player);
    else raid.follow(this.player);
  }

  /** Its own spot round her (STANDING): there before it attacks her, so each holds its place. */
  toSpot(room) {
    if (this.team.tick < (this.holdUntil ?? 0) && this.player.getCombat().getTarget?.()) return false;
    const spot = this.standing(room);
    if (!spot) return false;
    const at = Shared.tileOf(this.player);
    if (at.x === spot.x && at.y === spot.y) return false;
    // A ranged role already shooting from beside its spot stays put.
    if (this.role !== "mdps" && Math.max(Math.abs(at.x - spot.x), Math.abs(at.y - spot.y)) <= 1 && this.player.getCombat().getTarget?.() === room.maiden) return false;
    if (!this.player.getMovementQueue().isMovings?.() || this.walkingTo !== key(spot)) {
      if (this.walkingTo !== key(spot)) this.think(`to my spot at ${key(spot)}`);
      this.player.getCombat().clearInteraction();
      this.player.setRunning(true);
      core.PathFinder.calculateWalkRoute(this.player, spot.x, spot.y);
      this.walkingTo = key(spot);
    }
    return true;
  }

  /** The melee's side with the fewest of her Matomenos near it, when its own has some. */
  sideAwayFromCrabs(room) {
    const nylos = this.nylos(room);
    const near = (side) => nylos.filter((nylo) => Shared.distanceTo(nylo, MELEE_SIDES[side]) <= 2).length;
    const side = this.side ?? "east";
    if (!near(side)) return;
    const best = Object.keys(MELEE_SIDES).sort((a, b) => near(a) - near(b))[0];
    if (near(best) < near(side)) this.changeSide(room, "the crabs are on my side", best);
  }

  /** To another side of her (or `to`), for a reason (the log). */
  changeSide(room, why, to = null) {
    const side = this.side ?? "east";
    const next = to ?? Shared.randomOf(Object.keys(MELEE_SIDES).filter((each) => each !== side));
    if (next === side) return;
    this.side = next;
    this.think(`to her ${next} side - ${why}`);
  }

  /** Its role's spot, or the nearest free tile to it (blood on it, a teammate there). */
  standing(room) {
    if (this.role === "mdps") this.sideAwayFromCrabs(room);
    const base = this.role === "mdps" ? MELEE_SIDES[this.side ?? "east"] : STANDING[this.role];
    if (!base || !room.maiden) return null;
    const z = room.def.entrance.z;
    const taken = new Set(this.team.bots.filter((bot) => bot !== this).map((bot) => key(Shared.tileOf(bot.player))));
    const ok = (tile) => Shared.floorFree(room.area, tile) && !taken.has(key(tile)) && !room.splats?.has(key(tile)) && !room.trails?.has(key(tile)) && !room.aimed?.has(key(tile))
      && Shared.distanceTo(room.maiden, tile) > 0 && (this.role !== "mdps" || Shared.distanceTo(room.maiden, tile) === 1);
    for (let r = 0; r <= 3; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const tile = { x: base.x + dx, y: base.y + dy, z };
          if (ok(tile)) return tile;
        }
      }
    }
    return null;
  }

  /** From its spot, at her: the melee its Scythe, the others their bow. */
  attack(room) {
    const combat = this.player.getCombat();
    if (!room.maiden) return;
    this.wear(MAIN[this.role]);
    if (combat.getTarget?.() !== room.maiden) combat.attack(room.maiden);
  }
}

const key = (tile) => `${tile.x},${tile.y}`;

/**
 * The scythe's swing at `target` (ScytheOfVitur.cleaveTargets): from the tile it's swung from, the tile it faces
 * and that tile's two neighbours round the swinger. Of the free tiles beside `target`, the one whose swing catches
 * most of `others`: { tile, count } (count with `target`; tile null when nothing more is caught).
 */
/**
 * A tile a melee can hit `npc` from: beside one of its sides, never diagonal to a corner (OSRS melee isn't diagonal -
 * kofi saw the King on a corner walked onto acid to reach Xarpus).
 */
function meleeTile(npc, tile) {
  const at = npc.getLocation();
  const size = Math.max(1, npc.getSize?.() ?? 1);
  const alongX = tile.x >= at.getX() && tile.x < at.getX() + size;
  const alongY = tile.y >= at.getY() && tile.y < at.getY() + size;
  return Shared.distanceTo(npc, tile) === 1 && (alongX || alongY);
}

function scytheSwing(room, target, others) {
  const at = target.getLocation();
  const size = Math.max(1, target.getSize?.() ?? 1);
  const directions = [[0, 1], [1, 1], [1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0], [-1, 1]];
  const covers = (npc, x, y) => {
    const l = npc.getLocation();
    const n = Math.max(1, npc.getSize?.() ?? 1);
    return x >= l.getX() && x < l.getX() + n && y >= l.getY() && y < l.getY() + n;
  };
  let best = { tile: null, count: 1 };
  for (let x = at.getX() - 1; x <= at.getX() + size; x++) {
    for (let y = at.getY() - 1; y <= at.getY() + size; y++) {
      if (covers(target, x, y)) continue;
      const tile = { x, y, z: at.getZ() };
      if (!Shared.floorFree(room.area, tile)) continue;
      const near = { x: Math.max(at.getX(), Math.min(at.getX() + size - 1, x)), y: Math.max(at.getY(), Math.min(at.getY() + size - 1, y)) };
      const facing = directions.findIndex(([dx, dy]) => dx === Math.sign(near.x - x) && dy === Math.sign(near.y - y));
      if (facing < 0) continue;
      const arc = [-1, 0, 1].map((offset) => directions[(facing + offset + 8) % 8]).map(([dx, dy]) => ({ x: x + dx, y: y + dy }));
      const count = 1 + others.filter((npc) => arc.some((t) => covers(npc, t.x, t.y))).length;
      if (count > best.count) best = { tile, count };
    }
  }
  return best;
}

/** The map object `id` within `range` of `from` in the room's area, or null. */
function findObject(room, id, from, range) {
  for (let dx = -range; dx <= range; dx++) {
    for (let dy = -range; dy <= range; dy++) {
      const loc = new core.Location(from.x + dx, from.y + dy, from.z);
      const object = core.MapObjects.get(id, loc, room.area) ?? core.MapObjects.get(id, loc, null);
      if (object) return object;
    }
  }
  return null;
}
/**
 * Whether a barrage or chin on `target` reaches `other` (Wiki, as CombatFactory.canAttackSecondaryTarget
 * rules it): the 3x3 round the target's true (south-west) tile, and any tile of `other` inside it - so the
 * north-east crab of a pile catches those west and south of it, not those north or east.
 */
const splashes = (target, other) => {
  const a = target.getLocation();
  const b = other.getLocation();
  const size = Math.max(1, other.getSize?.() ?? 1);
  return b.getX() <= a.getX() + 1 && b.getX() + size - 1 >= a.getX() - 1 && b.getY() <= a.getY() + 1 && b.getY() + size - 1 >= a.getY() - 1;
};

// ------------------------------------------------------------------ the team

class Team {
  constructor(raid, owner) {
    this.raid = raid;
    this.owner = owner;
    this.bots = [];
    this.tick = 0;
    this.stage = "pre";
    this.lines = [];
    this.nextChat = 10;
    // King of TOB's callouts in the fights (King.CALLS): their own queue, never cleared by the fight.
    this.calls = [];
    this.callAt = 0;
    this.fightSeen = null;
  }

  /** Four bots at the owner's side, one per role (Wiki 4-scale, in orb order). */
  fill(room) {
    // The bots that answered their player's /lft in the Grouping channel come in with them (kofi,
    // GroupFinder.TheatreOfBlood); without any, four are made here as before.
    const answered = require("./GroupFinder.TheatreOfBlood").handOver(this.owner, this.raid);
    const team = answered.length > 0 ? answered : Kits.TEAMS[4].map((role) => ({ role, player: null }));
    for (const { role, player: ready } of team) {
      const player = ready ?? spawnBot(role, room.def.entrance);
      if (!player) continue;
      const bot = new TobBot(this, player, role);
      // Moves room by room after its owner on its own (Team.nextRoom), ::tobroom too.
      player.__tobTeamBot = true;
      this.bots.push(bot);
      this.raid.add(player);
      this.raid.arrive(player, room);
      bot.think(`in with ${this.owner.getUsername()} as the ${role}`);
    }
    // Wiki: the hitpoints scale by who fights - the four bots and the owner unless they only watch.
    this.raid.size = this.bots.length + (invisible(this.owner) ? 0 : 1);
    note(`${this.owner.getUsername()} entered the theatre: ${this.bots.map((bot) => `${bot.player.getUsername()} (${bot.role}, ${bot.persona})`).join(", ")}; raid size ${this.raid.size}`);
  }

  /**
   * A real king (kofi): once in the game, his kill count, rares and Lil' Zik are put in his drop book (once
   * ever, Memory seed), and his Lil' Zik follows him the whole raid - summoned again if it's gone.
   */
  kingPet() {
    const king = this.king();
    if (!king || king.player.getHitpoints() <= 0) return;
    if (!this.kingSeeded) {
      this.kingSeeded = true;
      DROPS.seed(king.player.getUsername(), King.START_KC, [{ kill: King.PET_KC, items: ["Lil' Zik"], rare: "Lil' Zik" }], null, King.START_RARES);
    }
    const current = { player: king.player };
    Shared.api().emitCustomEvent("pets:current", current);
    if (current.pet) return;
    Shared.api().emitCustomEvent("pets:summon", { player: king.player, itemId: core.ItemIdentifiers.LIL_ZIK });
  }

  process() {
    this.tick++;
    const raid = this.raid;
    // Every bot's death logged with where and how low it was the tick before (kofi: deaths at Xarpus left nothing in
    // the log to go on).
    for (const bot of this.bots) {
      const hp = bot.player.isRegistered?.() ? bot.player.getHitpoints() : null;
      if (hp === null) continue;
      if (hp <= 0 && !bot.deadLogged) {
        bot.deadLogged = true;
        bot.think(`DIED in ${raid.room?.key ?? "?"} (hp ${bot.lastHp ?? "?"} the tick before, at ${key(Shared.tileOf(bot.player))})`);
      } else if (hp > 0) bot.deadLogged = false;
      bot.lastHp = hp;
    }
    // Gone with their owner, however they go: a logout, an escape crystal, resigning, a wipe or the
    // raid's end (all take them off the raid), or a developer's teleport out that the raid never
    // hears of (out of the theatre's area, or logged off).
    // A bot's purple on its way to the Grand Exchange (Split): the trip runs on its own from the vault.
    if (this.trip?.started) {
      this.trip.tick();
      this.speak();
      return;
    }
    // The owner logged out once the vault's reached (kofi): everything's skipped and every bot goes now; a
    // purple's seller logs back in to pay their share when they do (Split.Payback).
    if (!this.owner.isRegistered?.() && (this.trip || raid.room?.key === "REWARDS")) {
      this.ownerLoggedOut(raid.room);
      return;
    }
    const away = !this.owner.isRegistered?.() || this.owner.getArea?.() !== raid.area;
    // Out of the vault before every bot's opened its chest: they finish theirs first (a purple goes to the GE).
    const looting = !raid.over && raid.room?.key === "REWARDS" && !this.allLooted(raid.room);
    if ((raid.over || !raid.players.includes(this.owner) || away) && !looting) {
      if (this.trip && this.owner.isRegistered?.()) {
        // The owner gone first: King of TOB's kc still comes after the gz, before the seller's off (kofi).
        const king = this.king();
        if (this.kingKc && king && !this.trip.started) for (const text of this.kingKc) this.lines.push({ bot: king, text });
        this.kingKc = null;
        this.trip.start();
      } else this.disband();
      return;
    }
    const room = raid.room;
    if (!room) return;
    // King of TOB's quote on a purple, once every chest's open (kofi: so it's seen, not lost in the looting chat).
    if (room.key === "REWARDS" && this.kingQuote && this.allLooted(room)) {
      for (const text of this.kingQuote.lines) this.lines.push({ bot: this.kingQuote.bot, text, quote: true });
      this.kingQuote = null;
    }
    // The owner's purple in its fetcher's hands (King of TOB, or the tank) and every chest open (kofi): straight off to the Grand Exchange -
    // no kc, no more vault talk; his "got it" is the call to go.
    if (room.key === "REWARDS" && this.ownerPurple?.done && this.trip && !this.trip.started && this.allLooted(room)) {
      this.lines = this.lines.filter((line) => line.pickup || line.quote);
      this.kingKc = null;
      this.trip.start({ quiet: true });
    }
    // Once the vault's talk is all said (kofi: a bot spoke over its glowing chest after it had left).
    // Every chest open and the gz said: King of TOB's kc (kofi), then the seller's off to the Grand Exchange.
    if (room.key === "REWARDS" && this.allLooted(room) && !this.lines.length && this.kingKc) {
      const king = this.king();
      if (king) for (const text of this.kingKc) this.lines.push({ bot: king, text });
      this.kingKc = null;
    }
    if (this.trip && room.key === "REWARDS" && this.allLooted(room) && !this.lines.length) this.trip.start();
    this.speak();
    this.speakCalls();
    if (this.tick % KING_PET_CHECK === 0) this.kingPet();
    if (room.key !== "MAIDEN") {
      this.nextRoom(room);
      return;
    }
    // Her room built again (kofi watching, the team fell): back to waiting at her stairs.
    if (this.roomRef && this.roomRef !== room) {
      this.stage = "pre";
      this.fightSeen = null;
      this.roomDone = null;
    }
    this.roomRef = room;
    if (this.stage === "pre") {
      // The owner crossed into the fight: each follows them through a moment later (followThrough).
      if (raid.member(this.owner).inFight || room.isStarted()) {
        this.stage = "crossing";
        // A conversation going is finished on the way in (kofi), not cut off; none starts after this,
        // and what's left unsaid FIGHT_TALK_TICKS into the fight is let go.
        this.fightTalkUntil = this.tick + FIGHT_TALK_TICKS;
        this.crossAt = raid.member(this.owner).beforeBarrier ?? null;
        for (const bot of this.bots) bot.followAt = this.tick + randomInt(...FOLLOW_DELAY);
        note(`  ${this.owner.getUsername()} crossed the barrier${this.crossAt ? ` at ${key(this.crossAt)}` : ""} - the team follows`);
        return;
      }
      for (const bot of this.bots) bot.waitOnStairs(room);
      this.chatter("pre");
      return;
    }
    this.watcherHud(room);
    if (this.stage === "crossing") {
      for (const bot of this.bots) {
        if (raid.member(bot.player).inFight) bot.fight(room);
        else this.followThrough(room, bot);
      }
      if (this.bots.every((bot) => raid.member(bot.player).inFight || !bot.player.isRegistered())) this.stage = "fight";
      return;
    }
    if (this.stage === "fight") {
      this.logFight(room);
      if (room.isCompleted()) {
        this.stage = "post";
        this.nextChat = this.tick + randomInt(4, 8);
        CHATS.kill();
        Chatter.kill();
        note(`  the Maiden is dead in ${room.ticks ?? "?"} ticks`);
        this.call("kill", {}, true);
        for (const bot of this.bots) {
          bot.player.getCombat().reset();
          // Prayers off once she's dead, as players do (kofi saw them left on).
          core.PrayerHandler.deactivatePrayers(bot.player);
          bot.exitAt = this.tick + randomInt(...EXIT_DELAY);
        }
        return;
      }
      for (const bot of this.bots) {
        try {
          bot.fight(room);
        } catch (error) {
          console.error("[tob bots] bot tick failed", error);
        }
      }
      // Each room watched for its own calls (King.CALLS[room]); the Maiden's here, the next rooms' beside it.
      if (room.key === "MAIDEN") this.maidenCallouts(room);
      return;
    }
    if (this.stage === "post") {
      for (const bot of this.bots) if (bot.player.isRegistered()) bot.afterFight(room);
      // All out through the barrier: back to pre-fight talk for what's next (kofi), in the raid's words
      // (her room is done). The conversation going finishes first - a new one starts only once it has.
      const out = this.bots.every((bot) => !bot.player.isRegistered() || bot.outOfRoom);
      this.chatter(out ? "pre" : "post", out ? BOSS_KEY : null);
    }
  }

  /**
   * After its owner, through the barrier: it walks to where they stood to pass it, and passes it
   * there as they did (Room.enterFight). Stuck on the way for FOLLOW_GIVE_UP ticks, it goes through
   * from where it is.
   */
  /**
   * Who shoots which blood spawn, once a tick: each spawn to the nearest void ranger (anyone with the
   * crossbows) not already on one, nearest pairs first, and none busy with a freeze due (kofi: one on
   * each, not all three on the same one).
   */
  bloodPlan(room, spawns) {
    if (this.bloodTick === this.tick) return this.bloodJobs;
    const plan = this.freezePlan(room);
    const rangers = this.bots.filter((bot) => CROSSBOW_GEAR[bot.role] && bot.player.isRegistered() && this.raid.member(bot.player).inFight && !plan.has(bot));
    const pairs = [];
    for (const spawn of spawns) for (const bot of rangers) pairs.push({ spawn, bot, far: Shared.distanceTo(spawn, Shared.tileOf(bot.player)) });
    pairs.sort((a, b) => a.far - b.far);
    const jobs = new Map();
    const shot = new Set();
    for (const { spawn, bot } of pairs) {
      if (jobs.has(bot) || shot.has(spawn)) continue;
      jobs.set(bot, spawn);
      shot.add(spawn);
    }
    this.bloodTick = this.tick;
    this.bloodJobs = jobs;
    return jobs;
  }

  /** Ticks till `nylo` steps onto its side's stack tile (STACK_TILES: a tile a tick, diagonals as one). */
  /**
   * Where on its own walk a crab comes nearest its side's stack tile (kofi: stacked every time). They walk
   * from their spawn to her front (Maiden.tickMatomenos: SPAWN + 6, + 2) straight first, then diagonally
   * (watched: crab 3 froze at 3172,4450), so every one of a side ends on the same diagonal through its stack
   * tile. Its side by where it spawned (0-4 north), not the row it's on.
   */
  stackPoint(room, nylo) {
    if (nylo.__stackPoint && nylo.__stackRoom === room) return nylo.__stackPoint;
    const base = room.maiden.getLocation();
    const spawn = Maiden.MATOMENOS_TILES[nylo.__spawnIndex] ?? Shared.tileOf(nylo);
    const goal = { x: base.getX() + 6, y: base.getY() + 2 };
    const side = STACK_TILES[nylo.__spawnIndex != null ? (nylo.__spawnIndex < 5 ? "north" : "south") : (nylo.getLocation().getY() >= MAIDEN_MIDDLE_Y ? "north" : "south")];
    const stack = { x: base.getX() + side.dx, y: base.getY() + side.dy };
    let x = spawn.x;
    let y = spawn.y;
    let best = { index: 0, tile: { x, y }, far: Infinity };
    for (let index = 0; index < 64; index++) {
      const far = Math.max(Math.abs(x - stack.x), Math.abs(y - stack.y));
      if (far < best.far) best = { index, tile: { x, y, z: base.getZ() }, far };
      if (x === goal.x && y === goal.y) break;
      // Straight along the longer way till the rest is diagonal, then diagonally.
      const dx = goal.x - x;
      const dy = goal.y - y;
      if (Math.abs(dx) >= Math.abs(dy)) x += Math.sign(dx);
      if (Math.abs(dy) >= Math.abs(dx)) y += Math.sign(dy);
    }
    nylo.__stackPoint = { ...best, spawn };
    nylo.__stackRoom = room;
    return nylo.__stackPoint;
  }

  /** Ticks (steps) till it reaches its stack point; below 0 once it's past it. */
  stackEta(room, nylo) {
    const point = this.stackPoint(room, nylo);
    const at = nylo.getLocation();
    // Steps walked so far: its walk is straight-then-diagonal, so that's its distance from its spawn.
    const walked = Math.max(Math.abs(at.getX() - point.spawn.x), Math.abs(at.getY() - point.spawn.y));
    return Math.max(0, point.index - walked);
  }

  stackTile(room, nylo) {
    return this.stackPoint(room, nylo).tile;
  }

  /** Past its stack point already. */
  pastStack(room, nylo) {
    const point = this.stackPoint(room, nylo);
    const at = nylo.getLocation();
    return Math.max(Math.abs(at.getX() - point.spawn.x), Math.abs(at.getY() - point.spawn.y)) > point.index;
  }

  /**
   * Who freezes which crab, decided once a tick for the whole team (kofi: every crab stacked, on
   * time): Map bot -> { nylo, now, eta, lone?, urgent? }.
   * - Each freezer's own N1/S1 first, at once (Wiki: the earliest tick).
   * - Then every other crab, past-its-stack first, then the nearest the stack, to the caster whose
   *   barrage lands as it steps onto its stack tile (STACK_WINDOW) - a caster of its own side first
   *   (north freezer and tank, south freezer), the ranger either side; none in time yet, the caster due
   *   soonest keeps its barrage for it (hold, within HOLD_TICKS); past its stack or nobody able to land
   *   in time, whoever lands soonest freezes it now (urgent).
   * - One crab a caster, so two arriving close together get two. A crab with a barrage in flight
   *   (__barrageAt) is left alone, as is one still immune from its last freeze for a caster whose
   *   barrage would land inside the immunity.
   */
  freezePlan(room) {
    if (this.plan?.tick === this.tick) return this.plan.byBot;
    const byBot = new Map();
    const casters = this.bots.filter((bot) => freezeGear(bot.role) && !THAW_ONLY.has(bot.role)
      && bot.player.isRegistered() && this.raid.member(bot.player).inFight);
    const free = new Set(casters);
    const north = (nylo) => nylo.getLocation().getY() >= MAIDEN_MIDDLE_Y;
    const loose = [...(room.matomenos ?? [])].filter((nylo) => nylo.getHitpoints() > 0 && nylo.isRegistered()
      && !Shared.frozen(nylo) && !((nylo.__barrageAt ?? -1) >= this.tick) && nylo.__consumeAt == null && !nylo.__steppingIn);
    const immune = (bot, nylo) => nylo.getTimers().left(core.TimerKey.FREEZE_IMMUNITY) > bot.barrageLead(nylo);
    const canBarrage = (bot, nylo) => Shared.distanceTo(nylo, Shared.tileOf(bot.player)) <= BARRAGE_REACH && core.RegionManager.canProjectileAttackTarget(bot.player, nylo);
    // N1/S1: the freezer of that side, at once.
    for (const bot of casters.filter((each) => FREEZE_GEAR[each.role])) {
      const lone = loose.find((nylo) => LONE_SPAWNS.includes(nylo.__spawnIndex) && north(nylo) === (KILL_SIDE[bot.role] === "north") && !immune(bot, nylo));
      if (!lone) continue;
      byBot.set(bot, { nylo: lone, now: bot.player.getCombat().getAttackDelay() === 0, lone: true, eta: this.stackEta(room, lone) });
      free.delete(bot);
    }
    // A crab whose freeze ran out: the tank refreezes it (kofi), timed to land as its 5-tick immunity
    // ends (held till then), then it's straight back on her in melee.
    const tank = casters.find((bot) => FREEZE_THEN_BACK.has(bot.role) && free.has(bot));
    const thawed = loose.filter((nylo) => nylo.__frozenOnce).sort((a, b) => Shared.distanceTo(room.maiden, Shared.tileOf(a)) - Shared.distanceTo(room.maiden, Shared.tileOf(b)))[0];
    if (tank && thawed) {
      byBot.set(tank, { nylo: thawed, now: !immune(tank, thawed) && tank.player.getCombat().getAttackDelay() === 0, thawed: true, eta: this.stackEta(room, thawed) });
      free.delete(tank);
    }
    const taken = new Set([...byBot.values()].map((job) => job.nylo));
    const lane = loose.filter((nylo) => !taken.has(nylo) && !LONE_SPAWNS.includes(nylo.__spawnIndex))
      .sort((a, b) => Number(this.pastStack(room, b)) - Number(this.pastStack(room, a)) || this.stackEta(room, a) - this.stackEta(room, b));
    // Crabs a planned barrage will catch (its 3x3, as the server rules it): no other caster sent at them
    // (kofi: two casters barraged a pair walking in together, the first froze both, a crab behind went free).
    const covered = new Set();
    for (const nylo of lane) {
      if (covered.has(nylo)) continue;
      const eta = this.stackEta(room, nylo);
      const past = this.pastStack(room, nylo);
      // Only a caster that can see it, in a barrage's reach (10): from beside her the tank's view of the far
      // crabs went through her body and its casts never went out.
      const options = [...free].filter((bot) => !immune(bot, nylo) && canBarrage(bot, nylo));
      if (!options.length) continue;
      const off = (bot) => bot.barrageLead(nylo) - eta;
      const sideOk = (bot) => BOTH_SIDES.has(bot.role) || north(nylo) === (KILL_SIDE[bot.role] === "north");
      // Its own side's casters, and the ranger (either side); the other side's only for one past its stack.
      const mine = options.filter(sideOk);
      let pick = null;
      let now = false;
      let urgent = false;
      if (!past) {
        // The surest freezer first (kofi: a ranger's 89% barrage splashed on a pile of two and both walked
        // in): the freezers' full void mage, then the tank's Ancestral, then the ranger; then the closest timing.
        const inWindow = (list) => list.filter((bot) => off(bot) >= STACK_WINDOW[0] && off(bot) <= STACK_WINDOW[1])
          .sort((a, b) => CASTER_RANK(a) - CASTER_RANK(b) || Math.abs(off(a)) - Math.abs(off(b)))[0];
        pick = inWindow(mine);
        now = pick != null;
        if (!pick) {
          // Too early for everyone: the one that'll be due soonest holds (its own side's first).
          const soonest = (list) => list.filter((bot) => off(bot) < STACK_WINDOW[0] && -off(bot) <= HOLD_TICKS).sort((a, b) => off(b) - off(a))[0];
          pick = soonest(mine);
        }
      }
      if (!pick && (past || options.every((bot) => off(bot) > STACK_WINDOW[1]))) {
        pick = [...options].sort((a, b) => a.barrageLead(nylo) - b.barrageLead(nylo))[0];
        now = true;
        urgent = true;
      }
      if (!pick) continue;
      // Cast only off cooldown, so the barrage goes out this tick: a cast queued on cooldown was dropped
      // when the next tick's plan moved the caster on, and its crab, marked as frozen-to-be, walked in.
      // On cooldown it holds, the crab kept for it (the landing tick is the same either way).
      if (now && pick.player.getCombat().getAttackDelay() > 0) now = false;
      free.delete(pick);
      // Aimed at the crab beside it whose 3x3 takes in the most still walking in (the north-east one of a
      // pair catches the other) - the one due counted among them.
      const catches = (target) => loose.filter((other) => other === target || splashes(target, other)).length;
      const aim = loose.filter((other) => (other === nylo || splashes(other, nylo)) && !covered.has(other) && !LONE_SPAWNS.includes(other.__spawnIndex))
        .sort((a, b) => catches(b) - catches(a))[0] ?? nylo;
      for (const other of loose) if (other === aim || splashes(aim, other)) covered.add(other);
      byBot.set(pick, { nylo: aim, now, urgent, eta });
    }
    this.plan = { tick: this.tick, byBot };
    return byBot;
  }

  /**
   * The raid's moved on (their owner went through the passage, Raid.advance): the same bots, as they
   * were, follow them through it a few ticks apart and wait before the new room's barrier in pre-fight
   * mode (kofi), talking as before.
   */
  nextRoom(room) {
    const raid = this.raid;
    // A new room, or the same one built again (kofi watching invisibly: the team fell and it begins again).
    if (this.roomKey !== room.key || this.roomRef !== room) {
      this.roomKey = room.key;
      this.roomRef = room;
      this.roomDone = null;
      this.bloatSeen = this.nyloSeen = this.soteSeen = this.xarSeen = this.verzikSeen = null;
      this.stage = "next";
      for (const bot of this.bots) {
        // Into the vault close behind the owner (kofi: they took too long to get going there).
        bot.passAt = this.tick + randomInt(...(room.key === "REWARDS" ? VAULT_PASSAGE_DELAY : PASSAGE_DELAY));
        // Already on its way through Verzik's door (intoVault): not sent through a second time.
        bot.passing = !!bot.enteringVault;
        bot.enteringVault = false;
        bot.arrived = false;
        bot.fightAt = null;
        bot.outOfRoom = false;
        bot.restocked = false;
        bot.chestStand = null;
        bot.chestSince = null;
        bot.chestUntil = null;
        bot.leaving = false;
        bot.overhead = null;
        bot.bloatGeared = false;
        bot.eatAt = null;
        bot.barrierX = null;
        bot.entryCommitted = false;
        bot.sotePhase = null;
        bot.specDue = false;
        bot.xarSpecDone = false;
        bot.xarBow = false;
        bot.dawnDone = false;
        bot.player.setAutoRetaliate?.(true);
        bot.nyloStyle = null;
        bot.formSeen = null;
        bot.vasiliasBgs = false;
      }
      note(`  ${this.owner.getUsername()} went on to ${room.def.name} - the team follows`);
    }
    if (this.stage !== "next") return;
    this.watcherHud(room);
    // The room's own calls (King.CALLS[room]): the Bloat's here, the Maiden's in her fight stage.
    if (room.key === "BLOAT" && room.isStarted() && !room.isCompleted()) this.bloatCallouts(room);
    if (room.key === "NYLOCAS" && room.isStarted() && !room.isCompleted()) this.nylocasCallouts(room);
    if (room.key === "SOTETSEG" && room.isStarted() && !room.isCompleted()) this.sotetsegCallouts(room);
    if (room.key === "XARPUS" && room.isStarted() && !room.isCompleted()) this.xarpusCallouts(room);
    if (room.key === "VERZIK" && room.isStarted() && !room.isCompleted()) this.verzikCallouts(room);
    // The room's boss dead: prayers off, its post-fight talk (as at the Maiden), then on when the owner goes.
    if (room.isCompleted() && this.roomDone !== room.key) {
      this.roomDone = room.key;
      this.nextChat = this.tick + randomInt(4, 8);
      CHATS.kill();
      Chatter.kill();
      note(`  ${room.def.name} is dead`);
      this.call("kill", {}, true);
      const vault = EXITS[room.key]?.vault;
      if (vault) this.vaultTalk();
      for (const bot of this.bots) {
        bot.exitAt = this.tick + randomInt(...(vault ? VAULT_EXIT_DELAY : EXIT_DELAY));
        bot.player.getCombat().reset();
        core.PrayerHandler.deactivatePrayers(bot.player);
        bot.overhead = null;
      }
    }
    // The owner's chest first (kofi: their purple's gz came only after every bot had looted).
    if (room.key === "REWARDS") this.vaultWait(room);
    for (const bot of this.bots) {
      if (!bot.player.isRegistered()) continue;
      try {
        if (room.isCompleted() && raid.member(bot.player).roomKey === room.key) bot.leaveRoom(room);
        else bot.toNextRoom(room);
      } catch (error) {
        console.error("[tob bots] bot tick failed", error);
      }
    }
    // Talk before the fight and after it; in it, only the King's calls (kofi).
    const allOut = this.bots.every((bot) => !bot.player.isRegistered() || bot.outOfRoom);
    if (room.isCompleted()) this.chatter(allOut ? "pre" : "post", allOut ? BOSS_KEY : null);
    else if (!room.isStarted()) this.chatter("pre");
    // The fight's begun but some still wait outside (kofi: at the Bloat, waiting for it to look away, they went
    // quiet at once): those keep talking among themselves till they go in.
    else this.chatter("pre", null, this.bots.filter((bot) => !raid.member(bot.player).inFight));
  }

  /**
   * Who kills which crab, once a tick (docs/tob-bots.md): crabs in kill order (on the team, on a pillar -
   * the lowest pillar first -, big, walking in; nearest the pillars first), each to a free bot whose own
   * style it is, its current target kept; a crab on the team or a pillar with nobody of its style free
   * gets a melee bot (the King first), in its whole set of that style. Flickers wait for their last style; a crab about to
   * blow up is left. Then free bots double up on a big one of their style. Map bot -> { nylo, style, clump, why }.
   */
  nyloPlan(room) {
    if (this.nyloPlanTick === this.tick) return this.nyloJobs;
    const jobs = new Map();
    const bots = this.bots.filter((bot) => bot.player.isRegistered() && bot.player.getHitpoints() > 0 && this.raid.member(bot.player).inFight);
    const supports = room.supports ?? new Map();
    const pillarOf = (nylo) => {
      const support = supports.get(nylo.__nylo?.support);
      return support && Shared.distanceTo(support, Shared.tileOf(nylo)) <= 1 ? support : null;
    };
    const crabs = [...room.nylos].filter((nylo) => {
      const state = nylo.__nylo;
      if (!state || !nylo.isRegistered() || nylo.getHitpoints() <= 0) return false;
      // Hit down the lane as it walks in (kofi), once the team has reacted to it spawning (NYLO_REACT).
      state.reactAt ??= randomInt(...NYLO_REACT);
      return state.age >= state.reactAt && state.flickers.length === 0 && state.age < NYLO_EXPLODE_SKIP;
    }).map((nylo) => {
      const state = nylo.__nylo;
      const pillar = pillarOf(nylo);
      // A big one's splits as urgent as a big (kofi: once a big split they ran off and left the small ones).
      const rank = state.def.aggressive || state.onPlayers ? NYLO_PRIORITY.players : pillar ? NYLO_PRIORITY.pillar
        : state.size === "big" || state.split ? NYLO_PRIORITY.big : NYLO_PRIORITY.lane;
      const near = Math.min(...[...supports.values()].map((support) => Shared.distanceTo(support, Shared.tileOf(nylo))), 99);
      return { nylo, style: state.style, rank, order: rank * 1000 + (pillar ? pillar.getHitpoints() / 10 : near) };
    }).sort((a, b) => a.order - b.order);
    const why = (crab) => crab.nylo.__nylo?.split ? "a big one's split" : ["on the team", "on a pillar", "big one", "walking in"][crab.rank];
    const free = new Set(bots);
    // How many crabs of its style a barrage or chin on `crab` catches (its 3x3, as CombatFactory splashes).
    const caught = (crab) => crabs.filter((other) => other.style === crab.style && (other === crab || splashes(crab.nylo, other.nylo))).length;
    // The King's scythe on a melee crab (kofi: its real swing): the tile beside it whose swing catches most melee crabs.
    const swing = (crab) => scytheSwing(room, crab.nylo, crabs.filter((other) => other !== crab && other.style === "melee").map((other) => other.nylo));
    const assign = (bot, crab) => {
      // kofi: the mage's Ice Barrage (Kodai and ward) and the ranger's chins only on 2+ of their style in one 3x3;
      // a lone one gets the shadow or the crossbows. The King's scythe only where its swing catches 2+.
      const scythe = bot.role === TANK_ROLE && crab.style === "melee" ? swing(crab) : null;
      const count = scythe ? scythe.count : caught(crab);
      // Magic crabs: Ice Barrage even on a single one (kofi: barrage only, never the shadow).
      // A group of 2+ is barraged; a single magic crab gets Tumeken's shadow - the King's and the void bots' alike (kofi:
      // on singles the barrages kept splashing, and the mage looked like it had stopped attacking).
      const clump = !!clumpSet(bot.role, crab.style) && count >= MULTI_FREEZE;
      jobs.set(bot, { nylo: crab.nylo, style: crab.style, clump, from: clump ? scythe?.tile ?? null : null, why: clump ? `${count} in one ${scythe ? "swing" : "splash"}` : why(crab) });
      free.delete(bot);
    };
    // A group already being hit stays that bot's while it's still a group (kofi: the mage and King kept jumping to
    // whichever group was best that tick - each jump reset the attack, the King walked to 23 swing tiles in 2
    // minutes). The King lets it go for a pillar in danger.
    const danger = [...(room.supports?.values?.() ?? [])].some((support) => support.getHitpoints() < PILLAR_DANGER);
    for (const bot of bots) {
      const last = this.nyloLast?.get(bot);
      const crab = last?.clump && crabs.find((each) => each.nylo === last.nylo && each.style === last.style);
      if (!crab || [...jobs.values()].some((job) => job.nylo === crab.nylo)) continue;
      if (bot.role === TANK_ROLE && danger && crab.rank > NYLO_PRIORITY.pillar) continue;
      const count = bot.role === TANK_ROLE && crab.style === "melee" ? swing(crab).count : caught(crab);
      if (count >= MULTI_FREEZE) assign(bot, crab);
    }
    // Kept on what it's hitting till it's dead (kofi: they hit something once, didn't kill it, and ran off) - only a
    // pillar in danger, with a crab of its style on it, takes it away.
    for (const bot of bots) {
      if (jobs.has(bot)) continue;
      const target = bot.player.getCombat().getTarget?.() ?? bot.lastCast?.target;
      const crab = crabs.find((each) => each.nylo === target);
      if (!crab || crab.style !== (bot.nyloStyle ?? NYLO_STYLE[bot.role])) continue;
      // Crabs on a pillar (or on the team) of its style always come first (kofi: two magic crabs sat on a pillar while
      // the mage finished a crab walking in).
      const urgent = crab.rank > NYLO_PRIORITY.pillar && crabs.find((each) => each.style === crab.style
        && each.rank <= NYLO_PRIORITY.pillar && ![...jobs.values()].some((job) => job.nylo === each.nylo));
      if (!urgent) assign(bot, crab);
    }
    // The mage and ranger first take the crab whose splash catches most of their style (kofi: freezing more
    // than one comes first), the kill order breaking ties.
    for (const bot of bots) {
      if (!NYLO_CLUMP[bot.role] || jobs.has(bot)) continue;
      const best = crabs.filter((crab) => crab.style === NYLO_STYLE[bot.role] && ![...jobs.values()].some((job) => job.nylo === crab.nylo))
        .map((crab) => ({ crab, count: caught(crab) })).sort((a, b) => b.count - a.count || a.crab.order - b.crab.order)[0];
      if (best && best.count >= MULTI_FREEZE) assign(bot, best.crab);
    }
    const king = bots.find((bot) => bot.role === TANK_ROLE && !jobs.has(bot));
    if (king) {
      let open = crabs.filter((crab) => ![...jobs.values()].some((job) => job.nylo === crab.nylo));
      // A pillar in danger: the crabs on it (or on the team) first, still a group before a single (tested: on
      // the biggest groups alone he left the pillars, two fell by wave 22).
      const urgent = open.filter((crab) => crab.rank <= NYLO_PRIORITY.pillar);
      if (danger && urgent.length) open = urgent;
      const most = (style) => open.filter((crab) => crab.style === style).length;
      // His current style counts 2 more (kofi: he swapped his whole set every few seconds as the counts see-sawed).
      const weight = (style) => most(style) + (style === king.nyloStyle ? 2 : 0);
      const groups = open.map((crab) => ({ crab, count: crab.style === "melee" ? swing(crab).count : caught(crab) })).filter((each) => each.count >= MULTI_FREEZE)
        .sort((a, b) => weight(b.crab.style) - weight(a.crab.style) || b.count - a.count || a.crab.order - b.crab.order);
      if (groups.length) assign(king, groups[0].crab);
      else {
        const single = open.filter((crab) => crab.rank <= NYLO_PRIORITY.pillar)[0]
          ?? open.sort((a, b) => most(b.style) - most(a.style) || a.order - b.order)[0];
        if (single) assign(king, single);
      }
    }
    const taken = () => new Set([...jobs.values()].map((job) => job.nylo));
    for (const crab of crabs) {
      if (taken().has(crab.nylo)) continue;
      const own = [...free].filter((bot) => NYLO_STYLE[bot.role] === crab.style)
        .sort((a, b) => Shared.distanceTo(crab.nylo, Shared.tileOf(a.player)) - Shared.distanceTo(crab.nylo, Shared.tileOf(b.player)))[0];
      if (own) {
        assign(own, crab);
        continue;
      }
    }
    // Crabs nobody of their style is free for: the two melee in their whole set of that style (kofi: the
    // King's max sets; the 2nd melee its void helm and weapon) - the King first, the nearest after.
    for (const crab of crabs) {
      if (taken().has(crab.nylo)) continue;
      const flex = [...free].filter((bot) => NYLO_FLEX.has(bot.role))
        .sort((a, b) => Number(b.role === TANK_ROLE) - Number(a.role === TANK_ROLE) || Shared.distanceTo(crab.nylo, Shared.tileOf(a.player)) - Shared.distanceTo(crab.nylo, Shared.tileOf(b.player)))[0];
      // The 2nd melee only for one hurting the team or a pillar: swapping for every crab cost it more than it killed.
      if (flex && (flex.role === TANK_ROLE || crab.rank <= NYLO_PRIORITY.pillar)) assign(flex, crab);
    }
    // Still free: in on a big one of its own style (a small one dies to one hit - two on it is a wasted hit).
    for (const bot of [...free]) {
      const crab = crabs.find((each) => each.style === NYLO_STYLE[bot.role] && each.nylo.__nylo.size === "big");
      if (crab) assign(bot, crab);
    }
    this.nyloPlanTick = this.tick;
    this.nyloJobs = jobs;
    this.nyloLast = jobs;
    return jobs;
  }

  /**
   * Who stands on which exhumed while Xarpus feeds, once a tick (Strategies: stand on them until they return to
   * the ground): each risen one to the nearest free bot. Map bot -> tile.
   */
  exhumedPlan(room) {
    if (this.exhumedTick === this.tick) return this.exhumedJobs;
    const jobs = new Map();
    const free = new Set(this.bots.filter((bot) => bot.player.isRegistered() && bot.player.getHitpoints() > 0 && this.raid.member(bot.player).inFight));
    // Each seen a moment after it comes up (kofi: they reacted too quick - 1-3 ticks, as people do).
    const exhumed = [...(room.exhumed ?? [])].filter((each) => each.age >= (each.reactAt ??= randomInt(...EXHUMED_REACT))).sort((a, b) => b.age - a.age);
    // Their owner fighting (not watching with ::invis) takes the one he's nearest, and they leave it to him (kofi).
    const owner = this.raid.member(this.owner).inFight && !invisible(this.owner) && this.owner.getHitpoints() > 0 ? this.owner : null;
    let ownerTaken = false;
    const same = (a, b) => a.x === b.x && a.y === b.y;
    // Each keeps the one it was given while it's up (kofi: two bots close together swapped circles as they walked
    // past each other) - unless their owner is standing on it.
    const kept = new Set();
    for (const [bot, tile] of this.exhumedJobs ?? []) {
      const each = exhumed.find((other) => same(other.tile, tile));
      if (!each || !free.has(bot) || (owner && Shared.distanceTo(owner, tile) === 0)) continue;
      jobs.set(bot, tile);
      free.delete(bot);
      kept.add(each);
    }
    for (const each of exhumed) {
      if (kept.has(each)) continue;
      const tile = { ...each.tile, z: room.def.entrance.z };
      const bot = [...free].sort((a, b) => Shared.distanceTo(a.player, tile) - Shared.distanceTo(b.player, tile))[0];
      if (owner && !ownerTaken && (!bot || Shared.distanceTo(owner, tile) <= Shared.distanceTo(bot.player, tile))) {
        ownerTaken = true;
        continue;
      }
      if (!bot) break;
      jobs.set(bot, tile);
      free.delete(bot);
    }
    this.exhumedTick = this.tick;
    this.exhumedJobs = jobs;
    return jobs;
  }

  /** The next bot in orb order with its Dawnbringer specials to spend (Wiki: passed down the orb order). */
  dawnNext() {
    const order = this.raid.players.map((player) => this.bots.find((bot) => bot.player === player)).filter(Boolean);
    return order.find((bot) => !bot.dawnDone && bot.player.isRegistered() && bot.player.getHitpoints() > 0 && bot.player.getSpecialPercentage() >= 35) ?? null;
  }

  /** The bot nearest `npc`. */
  nearestBot(npc) {
    return this.bots.filter((bot) => bot.player.isRegistered() && bot.player.getHitpoints() > 0)
      .sort((a, b) => Shared.distanceTo(npc, Shared.tileOf(a.player)) - Shared.distanceTo(npc, Shared.tileOf(b.player)))[0] ?? null;
  }

  /**
   * Verzik's homing nylocas: each teammate's one goes to a bot that isn't being chased itself (or on a red crab or the
   * purple crab), the nearest, kept till it's dead, noticed 1-3 ticks after it comes (CHASER_REACT). Map bot -> nylocas.
   */
  chaserPlan(room, minions) {
    if (this.chaserTick === this.tick) return this.chaserJobs;
    this.chaserTick = this.tick;
    const chasers = minions.filter((npc) => npc.__verzikNylo);
    const alive = this.bots.filter((bot) => bot.player.isRegistered() && bot.player.getHitpoints() > 0 && !room.raid.member(bot.player).jailed);
    const chased = new Set(chasers.map((npc) => npc.__verzikNylo.target));
    // Busy: its own crab within 3 tiles (one further off doesn't stop it helping - kofi: the closest that can melee a
    // white crab melees it), the purple crab, or a red one.
    const ownClose = (bot) => chasers.some((npc) => npc.__verzikNylo.target === bot.player && Shared.distanceTo(npc, Shared.tileOf(bot.player)) <= 3);
    const busy = (bot) => ownClose(bot) || this.athJob?.bot === bot || !!bot.myRed(room, room.verzik);
    const jobs = new Map();
    const taken = new Set();
    for (const [bot, npc] of this.chaserJobs ?? []) {
      if (chasers.includes(npc) && alive.includes(bot) && !ownClose(bot)) {
        jobs.set(bot, npc);
        taken.add(npc);
      }
    }
    for (const npc of chasers) {
      if (taken.has(npc)) continue;
      npc.__helpAt ??= this.tick + Shared.random(...CHASER_REACT);
      if (this.tick < npc.__helpAt) continue;
      // Its side of her first; one from the other side goes round below her (goRound) - kofi: the King's was left to
      // chase him when only its side counted.
      const side = room.phase === 2 ? sideOfBoss(room.verzik, Shared.tileOf(npc)) : 0;
      const away = (bot) => (side && room.verzik && sideOfBoss(room.verzik, Shared.tileOf(bot.player)) !== side ? 1 : 0);
      const free = alive.filter((bot) => !jobs.has(bot) && !busy(bot) && bot.player !== npc.__verzikNylo.target)
        .sort((a, b) => away(a) - away(b) || Shared.distanceTo(npc, Shared.tileOf(a.player)) - Shared.distanceTo(npc, Shared.tileOf(b.player)));
      if (!free.length) continue;
      jobs.set(free[0], npc);
      taken.add(npc);
    }
    this.chaserJobs = jobs;
    return jobs;
  }

  /** Verzik's Athanatos: one bot that carries the poisoned dagger, kept till it's poisoned; the crab bots first. */
  athanatosBot(room, npc) {
    const has = (bot) => bot.wearing(POISON_DAGGER) || bot.slotOf([item(POISON_DAGGER)]) >= 0;
    // Free for it: not being chased by a homing nylocas and not on a red crab (kofi: everybody ignored it - the one
    // given it was busy running from its nylocas and nobody else would take it).
    const chased = new Set([...(room.minions ?? [])].filter((m) => m.__verzikNylo && m.isRegistered() && m.getHitpoints() > 0)
      .map((m) => m.__verzikNylo.target));
    const ok = (bot) => bot.player.isRegistered() && bot.player.getHitpoints() > 0 && !room.raid.member(bot.player).jailed && has(bot)
      && !chased.has(bot.player) && !bot.myRed(room, room.verzik);
    if (this.athJob?.npc === npc && ok(this.athJob.bot)) return this.athJob.bot;
    // A bot on its side of her first (kofi: they crossed past her to it), then the crab bots, then the nearest.
    const side = sideOfBoss(room.verzik, Shared.tileOf(npc));
    const away = (bot) => (side && sideOfBoss(room.verzik, Shared.tileOf(bot.player)) !== side ? 1 : 0);
    const pick = this.bots.filter(ok).sort((a, b) => away(a) - away(b) || (CRAB_SIDE[a.role] ? 0 : 1) - (CRAB_SIDE[b.role] ? 0 : 1)
      || Shared.distanceTo(npc, Shared.tileOf(a.player)) - Shared.distanceTo(npc, Shared.tileOf(b.player)))[0] ?? null;
    this.athJob = pick ? { npc, bot: pick } : null;
    return pick;
  }

  /** Verzik's yellows, one each (Wiki: each holds one player), the nearest pairs first. Map bot -> tile. */
  dotPlan(room, tiles) {
    // Worked out once a special and kept (kofi: re-worked each tick, two bots ended up on the same one and both died).
    if (this.dotTiles === tiles) return this.dotJobs;
    const jobs = new Map();
    const free = new Set(tiles.map(key));
    const owner = Shared.tileOf(this.owner);
    // The owner's nearest one left for him.
    const his = [...tiles].sort((a, b) => Math.max(Math.abs(a.x - owner.x), Math.abs(a.y - owner.y)) - Math.max(Math.abs(b.x - owner.x), Math.abs(b.y - owner.y)))[0];
    if (his && this.raid.member(this.owner).inFight && !invisible(this.owner)) free.delete(key(his));
    const pairs = [];
    for (const bot of this.bots) {
      if (!bot.player.isRegistered() || bot.player.getHitpoints() <= 0) continue;
      const at = Shared.tileOf(bot.player);
      for (const tile of tiles) pairs.push({ bot, tile, d: Math.max(Math.abs(tile.x - at.x), Math.abs(tile.y - at.y)) });
    }
    for (const { bot, tile } of pairs.sort((a, b) => a.d - b.d)) {
      if (jobs.has(bot) || !free.has(key(tile))) continue;
      jobs.set(bot, tile);
      free.delete(key(tile));
    }
    this.dotTick = this.tick;
    this.dotTiles = tiles;
    this.dotJobs = jobs;
    return jobs;
  }

  /** King of TOB at Verzik (King.VERZIK_CALLS): the start, each phase, her enrage. */
  verzikCallouts(room) {
    if (!this.king()) return;
    const seen = (this.verzikSeen = this.verzikSeen ?? { ambientAt: this.tick + randomInt(...AMBIENT_GAP) });
    if (!seen.started) {
      seen.started = true;
      this.call("start", {}, true);
    }
    if (seen.phase !== room.phase) {
      seen.phase = room.phase;
      if (room.phase > 1) this.call(`p${room.phase}`, {}, true);
    }
    if (room.dots && seen.dots !== room.dots) {
      seen.dots = room.dots;
      this.call("yellows", {}, true);
    }
    const webs = room.webs?.size ?? 0;
    if (webs > 0 && !seen.webs) this.call("webs", {}, true);
    seen.webs = webs > 0;
    if (room.enraged && !seen.enraged) {
      seen.enraged = true;
      this.call("tornado", {}, true);
    }
    // Small talk about the phase she's in (kofi: pillars in phase 2); none while she changes.
    if (this.tick >= seen.ambientAt && !room.transition) {
      seen.ambientAt = this.tick + randomInt(...AMBIENT_GAP);
      this.call(`ambient${room.phase}`);
    }
  }

  /** King of TOB at Xarpus (King.XARPUS_CALLS): the start, the exhumed, the screech, and talk between. */
  xarpusCallouts(room) {
    if (!this.king()) return;
    const seen = (this.xarSeen = this.xarSeen ?? { ambientAt: this.tick + randomInt(...AMBIENT_GAP) });
    if (!seen.started) {
      seen.started = true;
      this.call("start", {}, true);
    }
    if (room.phase === "recovery" && (room.exhumed?.length ?? 0) > 0 && !seen.exhumed) {
      seen.exhumed = true;
      this.call("exhumed", {}, true);
    }
    if (room.phase === "counter" && !seen.screech) {
      seen.screech = true;
      this.call("screech", {}, true);
    }
    if (room.phase === "poison" && this.tick >= seen.ambientAt) {
      seen.ambientAt = this.tick + randomInt(...AMBIENT_GAP);
      this.call("ambient");
    }
  }

  /** King of TOB at Sotetseg (King.SOTETSEG_CALLS): the start, each maze, each big ball, and talk between. */
  sotetsegCallouts(room) {
    if (!this.king()) return;
    const seen = (this.soteSeen = this.soteSeen ?? { ambientAt: this.tick + randomInt(...AMBIENT_GAP) });
    if (!seen.started) {
      seen.started = true;
      this.call("start", {}, true);
    }
    if (room.maze && seen.maze !== room.maze) {
      seen.maze = room.maze;
      this.call("maze", {}, true);
    }
    const ball = room.bigBallOn;
    if (ball && seen.ball !== ball.at) {
      seen.ball = ball.at;
      this.call("ball", {}, true);
    }
    if (!room.maze && this.tick >= seen.ambientAt) {
      seen.ambientAt = this.tick + randomInt(...AMBIENT_GAP);
      this.call("ambient");
    }
  }

  /** King of TOB at the Nylocas (King.NYLOCAS_CALLS): the start, each wave, a pillar under half, Vasilias and his changes. */
  nylocasCallouts(room) {
    if (!this.king()) return;
    const seen = (this.nyloSeen = this.nyloSeen ?? { wave: 0, pillars: new Set(), ambientAt: this.tick + randomInt(...AMBIENT_GAP) });
    if (!seen.started) {
      seen.started = true;
      this.call("start", {}, true);
      // Urgent goes to the front: the king of switching first, then the start (kofi).
      this.call("switching", {}, true);
    }
    if (room.vasilias) {
      if (!seen.boss) this.call("boss", {}, true);
      else if (seen.form !== room.formChanges && room.formChanges) this.call("boss");
      seen.boss = true;
      seen.form = room.formChanges;
      return;
    }
    if (room.wave > seen.wave) {
      seen.wave = room.wave;
      if (room.wave % 5 === 1) this.call("wave");
    }
    for (const [name, support] of room.supports ?? []) {
      if (!seen.pillars.has(name) && support.getHitpoints() < support.getMaxHitpoints() / 2) {
        seen.pillars.add(name);
        this.call("pillar", {}, true);
      }
    }
    if (this.tick >= seen.ambientAt) {
      seen.ambientAt = this.tick + randomInt(...AMBIENT_GAP);
      this.call("ambient");
    }
  }

  followThrough(room, bot) {
    if (this.tick < bot.followAt) return;
    const at = Shared.tileOf(bot.player);
    // A random place along the barrier, the middle likeliest (kofi: not always its north end), floor on both
    // sides of it; teammates may pick the same one.
    if (!bot.crossTile) {
      const free = [];
      for (let y = STAIRS.minY; y <= STAIRS.maxY; y++) {
        const near = { x: MAIDEN_BARRIER_X + 1, y, z: at.z };
        const far = { x: MAIDEN_BARRIER_X - 1, y, z: at.z };
        if (Shared.floorFree(room.area, near) && Shared.floorFree(room.area, far)) free.push(near);
      }
      const weights = free.map((tile) => 1 / (1 + Math.abs(tile.y - MAIDEN_GAP_Y)));
      let roll = Math.random() * weights.reduce((sum, weight) => sum + weight, 0);
      bot.crossTile = free.find((tile, index) => (roll -= weights[index]) <= 0) ?? { x: MAIDEN_BARRIER_X + 1, y: MAIDEN_GAP_Y, z: at.z };
    }
    const to = bot.crossTile;
    const beside = at.x === to.x && at.y === to.y;
    if (beside || this.tick - bot.followAt > FOLLOW_GIVE_UP) {
      room.enterFight(bot.player, { x: MAIDEN_BARRIER_X, y: beside ? at.y : to.y, face: 1 });
      bot.player.setRunning(true);
      if (!beside) bot.player.moveTo(Shared.loc({ x: MAIDEN_BARRIER_X - 1, y: to.y, z: to.z }));
      bot.think("through the barrier - fight mode");
      return;
    }
    if (!bot.player.getMovementQueue().isMovings?.()) {
      bot.player.setRunning(true);
      core.PathFinder.calculateWalkRoute(bot.player, to.x, to.y);
    }
  }

  // ---------------------------------------------------------------- chat

  /**
   * In the vault (kofi: they stood waiting for the whole team): each bot's chest walk starts afresh as the first
   * one comes in, and each sets off to its own a moment after it's in (lootChest, CHEST_LOOT_WAIT). The glowing
   * chest is claimed once the whole party's in (claimPurple, from vaultWait), so it isn't said to an empty room.
   */
  planLoot(room) {
    // Once a vault (kofi: it said "it's mine" twice), every bot's chest walk and opening started afresh -
    // a second vault in the same raid (::tobloot) too.
    this.lootPlanned = room;
    this.purpleClaimed = null;
    for (const bot of this.bots) {
      bot.chestTile = bot.chestSince = bot.openAt = bot.lootAt = null;
      bot.atChest = false;
    }
    note(`  in the vault - each to its chest as it comes in`);
  }

  /**
   * In the vault (kofi): the glowing chest is seen from the door, so its owner says "it's mine!!" shortly after
   * walking in and one of the others notices - or, when it's the owner's, a bot tells them.
   */
  claimPurple(room) {
    if (room.uniqueSlot == null || room.uniqueSlot < 0) return;
    const here = this.bots.filter((bot) => bot.player.isRegistered());
    const lucky = here.find((bot) => room.slots?.get(bot.player) === room.uniqueSlot);
    const owner = this.owner.getUsername();
    if (lucky) {
      // King of TOB in his own words (kofi), the others in theirs.
      const ofKing = (bot) => bot.persona === King.PERSONA;
      const mine = ofKing(lucky) ? King.VAULT.mine : VAULT_LOOT.mine;
      this.lines.push({ bot: lucky, text: CHATS.fresh(mine, `vault:mine:${ofKing(lucky)}`) ?? pick(mine) });
      const mate = pick(here.filter((bot) => bot !== lucky));
      const seen = mate && ofKing(mate) ? King.VAULT.seen : VAULT_LOOT.seen;
      if (mate) this.lines.push({ bot: mate, text: (CHATS.fresh(seen, `vault:seen:${ofKing(mate)}`) ?? pick(seen)).replace(/\{name\}/g, lucky.player.getUsername()) });
    } else if (room.slots?.get(this.owner) === room.uniqueSlot && here.length) {
      this.lines.push({ bot: pick(here), text: (CHATS.fresh(VAULT_LOOT.ownerPurple, "vault:owner-purple") ?? pick(VAULT_LOOT.ownerPurple)).replace(/\{owner\}/g, owner) });
    }
  }

  /**
   * A chest opened (kofi): everyone else reacts - every bot to a purple (gz), one or two to a plain one.
   * `who` is the chest's owner by name, `except` the bot that opened it (its own line is said already).
   */
  reactToLoot(who, rare, except = null, item = null, cabbage = false, best = null) {
    // The bot with the glowing chest never commiserates (kofi: it said "the rng hates us" with a purple of its own).
    const vault = this.raid.room;
    const purple = (bot) => vault?.slots?.get(bot.player) === vault?.uniqueSlot;
    // The one waiting on the owner's purple only asks for it (kofi), no talk of the others' loot meanwhile.
    const waiting = this.ownerPurple && !this.ownerPurple.done ? this.ownerPurple.bot : null;
    const others = Shared.shuffle(this.bots.filter((bot) => bot !== except && bot !== waiting && bot.player.isRegistered() && (rare || !purple(bot))));
    // A purple or the pet: everyone reacts; anything else one or two.
    const reacting = rare || best?.talk.pet ? others : others.slice(0, randomInt(1, 2));
    const tier = rare ? gzTier(item, rare) : null;
    // No two of them say the same line in one round (kofi saw "enjoy the soup" twice).
    const said = new Set();
    for (const bot of reacting) {
      const king = bot.persona === King.PERSONA;
      // The King's own royal gz for the middle of the range; everyone's tier above and below it (GZ_TIERS).
      // A cabbage gets cabbage lines; otherwise no "at least it's not a cabbage" (kofi: said to someone who got one).
      const list = !rare ? (cabbage ? VAULT_LOOT.cabbage : best ? best.talk.seen : noCabbage(king ? King.VAULT.unlucky : VAULT_LOOT.unlucky))
        : tier === "mid" ? (king ? King.VAULT.gz : VAULT_LOOT.gz) : VAULT_LOOT[GZ_TIERS[tier].lines];
      const unsaid = list.filter((each) => !said.has(each));
      let text = CHATS.fresh(unsaid, `vault:react:${king}:${tier ?? (cabbage ? "cabbage" : best ? best.name : "plain")}`) ?? pick(unsaid.length ? unsaid : list);
      said.add(text);
      if (best && !rare && !cabbage) text = VaultTalk.line(text, best, who);
      // King of TOB's gz on someone else's purple comes with a quip about it (kofi); never on his own (he's `except`).
      // The gz now; the quip once every chest's open (kofi: lost in the looting chat), with his second line.
      const facts = king && rare ? VAULT_LOOT.kingFacts[factKey(rare)] : null;
      let usage = false;
      let quote = null;
      if (facts) {
        const fact = CHATS.fresh(facts, `vault:fact:${factKey(rare)}`) ?? pick(facts);
        usage = fact.startsWith("~");
        quote = fact.replace(/^~/, "");
      }
      // A plain chest's are marked: a purple coming after drops any still unsaid (purpleFirst).
      this.lines.push({ bot, text: text.replace(/\{name\}/g, who).replace(/\{item\}/g, itemWord(rare)), plain: !rare });
      // His second line (kofi): a how-to-use on a bot's purple is taken back (it's being sold), else now and then jealous.
      if (king && rare) {
        const followUp = usage && except ? VAULT_LOOT.kingSellBack : chance(KING_JEALOUS) ? VAULT_LOOT.kingJealous : null;
        const follow = followUp ? CHATS.fresh(followUp, `vault:king-follow:${usage && except}`) ?? pick(followUp) : null;
        if (quote || follow) this.kingQuote = { bot, lines: [quote, follow].filter(Boolean) };
      }
    }
  }

  /**
   * A purple's opened (kofi: the gz came half a minute late, after every "unlucky"): everything still unsaid
   * is dropped (the plain chests' lines, a conversation, its own "it's glowing"), so its line and the gz come next.
   */
  purpleFirst() {
    // Each bot's own word on its loot stays (kofi: they react to whatever they got); the rest is dropped.
    this.lines = this.lines.filter((line) => line.own);
  }

  /** Every bot here has opened its chest in the vault. */
  allLooted(room) {
    return this.bots.every((bot) => !bot.player.isRegistered() || bot.lootedIn === room);
  }

  /**
   * The owner's purple on the floor (kofi): King of TOB (or the tank, kofi, with him not here) runs over, picks it up and takes it to the Grand
   * Exchange to sell and split five ways (Split.GeTrip, him the seller), reminding them now and then till
   * it's dropped. Only the owner's purple - never a bot's, nor his own.
   */
  fetchOwnerPurple(room) {
    const wanted = this.ownerPurple;
    const king = wanted?.bot;
    if (!wanted || wanted.done || !king?.player.isRegistered() || this.trip) return;
    const manager = api.getItemOnGroundManager();
    const dropped = manager.ownedBy(this.owner.getUsername())
      .find((ground) => ground.getItem().getId() === wanted.id && ground.getPosition().getZ() === king.player.getLocation().getZ()
        && Shared.distanceTo(king.player, { x: ground.getPosition().getX(), y: ground.getPosition().getY() }) <= 20);
    if (!dropped) {
      // Ahead of anything else queued (kofi: the vault's chat kept it from ever being said again) - once its
      // first ask has been said.
      if (this.lines.some((line) => line.ask)) wanted.remindAt = this.tick + OWNER_DROP_REMIND;
      else if (this.tick >= wanted.remindAt) {
        wanted.remindAt = this.tick + OWNER_DROP_REMIND;
        // Never the same words twice running.
        let text = this.dropLine(king, "remind", wanted.item);
        for (let tries = 0; text === wanted.lastRemind && tries < 5; tries++) text = this.dropLine(king, "remind", wanted.item);
        wanted.lastRemind = text;
        this.lines.unshift({ bot: king, text });
      }
      return;
    }
    // Its own chest first (kofi), then over to the owner's drop.
    if (king.lootedIn !== room) return;
    const tile = { x: dropped.getPosition().getX(), y: dropped.getPosition().getY() };
    const at = Shared.tileOf(king.player);
    if (at.x !== tile.x || at.y !== tile.y) {
      if (!wanted.seen) {
        wanted.seen = true;
        king.think(`${this.owner.getUsername()} dropped the ${wanted.item} - running to pick it up`);
      }
      king.player.setRunning(true);
      king.walkTo(tile);
      return;
    }
    // Picked up: off the floor and into his bag (a brew out if it's full), then the trip as for a bot's purple.
    manager.deregister(dropped);
    const inventory = king.player.getInventory();
    if (inventory.getFreeSlots() === 0) inventory.delete(core.ItemIdentifiers.SARADOMIN_BREW_4_, 1);
    inventory.adds(wanted.id, 1);
    inventory.refreshItems?.();
    wanted.done = true;
    king.think(`picked up the ${wanted.item} - selling it at the grand exchange`);
    this.lines.push({ bot: king, text: this.dropLine(king, "got", wanted.item), pickup: true });
    this.trip = new Split.GeTrip(this, king, wanted.id, { core, note, logout });
  }

  /** Who takes the owner's purple to the Grand Exchange (kofi): King of TOB, or with him not here the tank. */
  purpleFetcher() {
    return this.king() ?? this.bots.find((bot) => bot.role === TANK_ROLE && bot.player.isRegistered()) ?? null;
  }

  /** The fetcher's line (`kind` ask, remind or got): the King's royal ones, anyone else's own (OWNER_DROP). */
  dropLine(bot, kind, item) {
    const list = bot.persona === King.PERSONA ? King.VAULT[{ ask: "dropAsk", remind: "dropRemind", got: "dropGot" }[kind]] : OWNER_DROP[kind];
    return pick(list).replace(/\{owner\}/g, this.owner.getUsername()).replace(/\{item\}/g, item);
  }

  /** The owner's chest open: each bot opens its own in turn, a random order, a few ticks apart (kofi). */
  planOpen(room) {
    let at = Math.max(this.tick, this.ownerGzUntil ?? 0) + randomInt(...CHEST_OPEN_WAIT);
    // The bot with the glowing chest always opens last (kofi), for the suspense.
    const purple = (bot) => room.slots?.get(bot.player) === room.uniqueSlot;
    const order = Shared.shuffle(this.bots).sort((a, b) => purple(a) - purple(b));
    for (const bot of order) {
      bot.openAt = at;
      at += randomInt(...CHEST_LOOT_GAP);
    }
    note(`  ${this.owner.getUsername()} opened their chest - the bots open theirs`);
  }

  /**
   * At their chests before the owner has opened theirs (kofi): now and then one of them tells the owner to go
   * first (VAULT_LOOT.wait, King.VAULT.wait), the rest of the talk held meanwhile.
   */
  vaultWait(room) {
    const ownerSlot = room.slots?.get(this.owner);
    if (ownerSlot == null) return;
    if (this.lootPlanned === room && this.purpleClaimed !== room && this.raid.players.every((player) => this.raid.member(player).roomKey === room.key)) {
      this.purpleClaimed = room;
      this.claimPurple(room);
    }
    // The owner's opened theirs: everyone reacts to what was in it (Rewards keeps each chest's loot as opened).
    if (room.opened?.has(ownerSlot)) {
      if (this.ownerLootSeen === room) {
        this.fetchOwnerPurple(room);
        return;
      }
      this.ownerLootSeen = room;
      const opened = room.openedLoot?.get(ownerSlot) ?? [];
      const unique = opened.find((entry) => Rewards.isUnique(entry.id));
      if (unique) this.purpleFirst();
      const cabbage = !unique && opened.some((entry) => /cabbage/i.test(describeLoot(entry)));
      const before = this.lines.length;
      this.reactToLoot(this.owner.getUsername(), unique ? describeLoot(unique) : null, null, unique?.id, cabbage, !unique && !cabbage ? bestLoot(opened) : null);
      if (unique) {
        // Their gz at once, ahead of the bots' own lines, and the bots' chests held till it's said (kofi: it
        // came only after they'd all looted). The quick ones first, back to back; the fetcher's last, then its ask -
        // King of TOB asks for it on the floor (kofi), else the tank, to sell at the Grand Exchange for all five
        // (only the owner's purple), and any jealous word of his after that.
        const old = this.lines.slice(0, before);
        const gz = this.lines.slice(before);
        const fetcher = this.purpleFetcher();
        const quick = gz.filter((line) => line.bot !== fetcher).map((line) => ({ ...line, quick: true }));
        const fetcherGz = gz.filter((line) => line.bot === fetcher);
        const ask = [];
        if (fetcher) {
          const item = itemWord(describeLoot(unique));
          ask.push({ bot: fetcher, text: this.dropLine(fetcher, "ask", item), ask: true });
          this.ownerPurple = { id: unique.id, item, bot: fetcher, remindAt: this.tick + OWNER_DROP_REMIND };
          note(`  ${this.owner.getUsername()} has a ${item} - ${fetcher.player.getUsername()} asks them to drop it`);
        }
        this.lines = [...quick, ...fetcherGz.slice(0, 1), ...ask, ...fetcherGz.slice(1), ...old];
        this.ownerGzUntil = this.tick + OWNER_GZ_HOLD;
      }
      return;
    }
    const waiting = this.bots.filter((bot) => bot.atChest && bot.player.isRegistered());
    if (!waiting.length || this.tick < (this.waitChatAt ?? 0) || this.lines.length) return;
    this.waitChatAt = this.tick + randomInt(...VAULT_WAIT_GAP);
    this.nextChat = Math.max(this.nextChat, this.waitChatAt + 10);
    const bot = pick(waiting);
    const king = bot.persona === King.PERSONA;
    const list = king ? King.VAULT.wait : VAULT_LOOT.wait;
    const text = CHATS.fresh(list, king ? "vault:king-wait" : "vault:wait") ?? pick(list);
    this.lines.push({ bot, text: text.replace(/\{owner\}/g, this.owner.getUsername()) });
  }

  /** Verzik dead: one bot says it's finally loot time, one or two others answer (VAULT_TALK), before the usual talk. */
  vaultTalk() {
    const here = this.bots.filter((bot) => bot.player.isRegistered()).sort(() => Math.random() - 0.5);
    if (!here.length) return;
    const owner = this.owner.getUsername();
    this.lines.push({ bot: here[0], text: (CHATS.fresh(VAULT_TALK.open, "vault:open") ?? pick(VAULT_TALK.open)).replace(/\{owner\}/g, owner) });
    for (const bot of here.slice(1, 1 + randomInt(1, 2))) this.lines.push({ bot, text: CHATS.fresh(VAULT_TALK.reply, "vault:reply") ?? pick(VAULT_TALK.reply) });
    this.nextChat = this.tick + randomInt(...CHAT_GAP);
  }

  /** Pre- or post-fight, now and then: a conversation from the boss bots' shared chat. */
  chatter(mode, boss = null, among = this.bots) {
    // The King's calls first (his kill line before the after-kill chat), then the talk.
    if (this.tick < this.nextChat || this.lines.length || this.calls.length) return;
    // Every chest opened with a purple to sell (kofi: they kept talking for nearly a minute before leaving):
    // the kc and the gz are said, then no new conversation - they're off to the Grand Exchange.
    const vault = this.raid.room;
    if (this.trip && vault?.key === "REWARDS" && this.allLooted(vault)) return;
    // The one waiting on the owner's purple stays out of the chat (kofi), its reminders said on their own.
    const waiting = this.ownerPurple && !this.ownerPurple.done ? this.ownerPurple.bot : null;
    const here = among.filter((bot) => bot.player.isRegistered() && bot !== waiting);
    if (here.length < 2) return;
    const starter = pick(here);
    // King of TOB answers only some of the others' conversations (kofi), so the rest flow without him.
    const king = here.find((bot) => bot.persona === King.PERSONA);
    const listening = (bot) => bot !== king || here.length < 3 || chance(KING_JOINS);
    const others = here.filter((bot) => bot !== starter && listening(bot)).sort(() => Math.random() - 0.5);
    const queue = (bot, text) => this.lines.push({ bot, text });
    // A scammer here (kofi): often it's his talk of not splitting, the others each answering in their own voice.
    const scammer = here.find((bot) => bot.scammer);
    if (scammer && here.length > 1 && chance(Scam.TALK_CHANCE)) {
      for (const line of Scam.talk(scammer, here.filter((bot) => bot !== scammer), this.owner.getUsername())) queue(line.bot, line.text);
      this.nextChat = this.tick + randomInt(...CHAT_GAP);
      return;
    }
    // Now and then before the fight: a dry one moans or a lucky one brags (every boss counts).
    const dry = here.filter((bot) => DROPS.dryFor(bot.player.getUsername()) > 0);
    const lucky = here.filter((bot) => DROPS.luckyFor(bot.player.getUsername()) > 0);
    if (mode === "pre" && (dry.length || lucky.length) && chance(0.35)) {
      const moaner = dry.length && (!lucky.length || chance(0.5)) ? pick(dry) : pick(lucky);
      const kind = dry.includes(moaner) ? "dry" : "lucky";
      const name = moaner.player.getUsername();
      const line = CHATS.fresh(talkOf(moaner.persona)?.[kind] ?? [], `${moaner.persona}:${kind}`);
      if (line) {
        const rare = Memory.lastRare(name);
        queue(moaner, line.replace(/\{kc\}/g, String(DROPS.dryFor(name))).replace(/\{since\}/g, String(DROPS.luckyFor(name)))
          .replace(/\{rare\}/g, (rare.rare ?? "a unique").toLowerCase()).replace(/\{last\}/g, "nothing").replace(/\{owner\}/g, this.owner.getUsername()));
        // Said once, then forgotten (Memory.BossBots told).
        DROPS.told(name, kind);
        const mate = others.find((bot) => bot !== moaner);
        const answers = talkOf(mate?.persona)?.reply?.[kind];
        if (mate && answers?.length) queue(mate, pick(answers));
        this.nextChat = this.tick + randomInt(...CHAT_GAP);
        return;
      }
    }
    // Worded for the room's boss ("maiden got sat"); the memory stays the raid's (BOSS_KEY).
    // No drop talk till the raid's chest (kofi: the loot only comes once Verzik's dead and the chest is open).
    const noLoot = this.raid.room?.key !== "REWARDS";
    const lines = Chatter.conversation(mode, starter.persona, others.map((bot) => bot.persona), boss ?? CHAT_BOSS[this.raid.room?.key] ?? BOSS_KEY, { noLoot });
    for (const { who, text } of lines ?? []) queue(who < 0 ? starter : others[who], text);
    // Now and then the King has the last word: a theatre joke to end on (kofi).
    if (king && lines?.length && this.lines.at(-1)?.bot !== king && chance(ENDER_CHANCE)) {
      const ender = CHATS.fresh(King.ENDERS, "king:ender");
      if (ender) queue(king, ender);
    }
    this.nextChat = this.tick + randomInt(...CHAT_GAP);
  }

  /** The queued lines, one at a time, each after as long as it takes to type. */
  /** King of TOB on this team, when he is. */
  king() {
    return this.bots.find((bot) => bot.player.isRegistered() && bot.player.getUsername() === King.NAME) ?? null;
  }

  /**
   * King of TOB calls out `event` in this room (King.CALLS), its {name}/{side}/{pct} filled from
   * `fill` - fresh lines first (CHATS), queued behind any he hasn't said yet. `urgent` ones (a leak, a
   * late freeze, a wave) go ahead of the rest; small talk is dropped while he has something to say.
   */
  call(event, fill = {}, urgent = false) {
    const king = this.king();
    const lines = King.CALLS[this.raid.room?.key]?.[event];
    if (!king || !lines?.length) return;
    if (event.startsWith("ambient") && this.calls.length) return;
    const text = (CHATS.fresh(lines, `king:${this.raid.room.key}:${event}`) ?? pick(lines))
      .replace(/\{name\}/g, fill.name ?? "team").replace(/\{side\}/g, fill.side ?? "").replace(/\{pct\}/g, String(fill.pct ?? ""))
      .replace(/\{count\}/g, String(fill.count ?? ""));
    // Urgent ones go out next and soon: a call just said doesn't hold them back past URGENT_GAP.
    if (urgent) {
      this.calls = [text, ...this.calls.slice(0, 1)];
      this.callAt = Math.min(this.callAt, this.tick + URGENT_GAP);
    }
    else if (this.calls.length < 2) this.calls.push(text);
  }

  /**
   * His calls said, one at a time (CALL_GAP between, longer for a long one), once any chat line still
   * going is done - in the fight he's the only one talking (kofi).
   */
  speakCalls() {
    const king = this.king();
    if (!king) {
      this.calls = [];
      return;
    }
    if (!this.calls.length || this.lines.length || this.tick < this.callAt) return;
    const text = this.calls.shift();
    say(king.player, text);
    this.callAt = this.tick + Math.max(CALL_GAP, Math.ceil(text.length / 6));
  }

  /**
   * What he sees at the Maiden each fight tick and calls (kofi) - her room's own, King.MAIDEN_CALLS: the fight starting, her defence gone
   * to the specs, each crab wave, every crab frozen, a wave cleared, a crab reaching her (the side's
   * freezer named - the side from the last loose crab near her), blood spawns, her last 20%, and
   * between those, talk to himself.
   */
  maidenCallouts(room) {
    if (!this.king() || !room.maiden) return;
    const maiden = room.maiden;
    const seen = (this.fightSeen = this.fightSeen ?? { form: room.form ?? 0, absorbed: room.nylosAbsorbed ?? 0, specs: false, low: false, spawns: 0, wave: false, stacked: false, ambientAt: this.tick + randomInt(...AMBIENT_GAP) });
    if (!seen.started) {
      seen.started = true;
      this.call("start", {}, true);
    }
    if (!seen.specs && (maiden.getDefenceLevel?.() ?? 200) <= SPECS_DONE_DEFENCE) {
      seen.specs = true;
      this.call("specs");
    }
    const nylos = [...(room.matomenos ?? [])].filter((nylo) => nylo.getHitpoints() > 0 && nylo.isRegistered());
    if ((room.form ?? 0) > seen.form) {
      seen.form = room.form;
      seen.wave = true;
      seen.stacked = false;
      this.call("wave", { pct: Math.round(MAIDEN_WAVES[room.form - 1] * 100) }, true);
    }
    if (seen.wave && nylos.length && !seen.stacked && nylos.every((nylo) => Shared.frozen(nylo))) {
      seen.stacked = true;
      this.call("stacked");
    }
    // The side of the loose crab nearest her: whose side leaked if one reaches her.
    const near = nylos.filter((nylo) => !Shared.frozen(nylo)).sort((a, b) => Shared.distanceTo(maiden, Shared.tileOf(a)) - Shared.distanceTo(maiden, Shared.tileOf(b)))[0];
    if (near && Shared.distanceTo(maiden, Shared.tileOf(near)) <= 3) seen.nearSide = near.getLocation().getY() >= MAIDEN_MIDDLE_Y ? "north" : "south";
    // Crabs reaching her: tallied over the wave (kofi), which side each came from.
    if ((room.nylosAbsorbed ?? 0) > seen.absorbed) {
      seen.leak = seen.leak ?? { count: 0, sides: new Set() };
      seen.leak.count += room.nylosAbsorbed - seen.absorbed;
      seen.absorbed = room.nylosAbsorbed;
      if (seen.nearSide) seen.leak.sides.add(seen.nearSide);
    }
    if (nylos.length) seen.crabsUp = true;
    // The wave's crabs all dead: one call - how many reached her, which side, whose (kofi: once, the total),
    // or a clean-wave call if none did.
    if (seen.wave && seen.crabsUp && !nylos.length) {
      seen.wave = false;
      seen.crabsUp = false;
      const leak = seen.leak;
      seen.leak = null;
      // Always said (urgent): queued behind others it was dropped when his queue was full.
      if (!leak) this.call("cleared", {}, true);
      else {
        const freezers = [...leak.sides].map((side) => this.bots.find((bot) => FREEZE_GEAR[bot.role] && KILL_SIDE[bot.role] === side)).filter(Boolean);
        const fill = { name: freezers.map((bot) => bot.player.getUsername()).join(" and ") || "team", side: [...leak.sides].join(" and ") || "front", count: leak.count };
        if (leak.count > 1) this.call("absorbedMany", fill, true);
        else this.call(freezers.length ? "absorbed" : "absorbedAny", fill, true);
      }
    }
    const spawns = room.bloodSpawns?.size ?? 0;
    if (spawns > seen.spawns) this.call("blood");
    seen.spawns = spawns;
    if (!seen.low && maiden.getHitpoints() <= maiden.getMaxHitpoints() * LOW_SHARE) {
      seen.low = true;
      this.call("low", {}, true);
    }
    if (this.tick >= seen.ambientAt) {
      seen.ambientAt = this.tick + randomInt(...AMBIENT_GAP);
      this.call("ambient");
    }
  }

  /**
   * What he sees at the Bloat each fight tick and calls (kofi) - its room's own, separate from the
   * Maiden's: the fight starting, each down (counted), the time to leave before the stomp (or to stay in
   * when it's nearly dead), the stomp itself - who it caught, by name - it waking and turning round, a
   * bot standing in its sight (the flies) or stunned by a hand, the hands starting below 90%, its running
   * from 60% and switching below 40%, its last 20%, and his own small talk while it walks.
   */
  bloatCallouts(room) {
    const bloat = room.bloat;
    const state = room.state;
    if (!this.king() || !bloat || !state || bloat.getHitpoints() <= 0) return;
    const seen = (this.bloatSeen = this.bloatSeen ?? { asleep: false, reverse: state.reverse, inSight: new Map(), stunned: new Set(), ambientAt: this.tick + randomInt(...AMBIENT_GAP) });
    const share = bloat.getHitpoints() / Math.max(1, bloat.getMaxHitpoints());
    const named = (bot, event, self = `${event}Self`) => (bot.player.getUsername() === King.NAME ? this.call(self, {}, true) : this.call(event, { name: bot.player.getUsername() }, true));
    if (!seen.started) {
      seen.started = true;
      this.call("start", {}, true);
    }
    if (state.asleep && !seen.asleep) this.call((state.downs ?? 1) > 1 ? "downAgain" : "down", { count: state.downs ?? 1 }, true);
    if (!state.asleep && seen.asleep) this.call("wake");
    seen.asleep = state.asleep;
    if (state.asleep) {
      // Said before any bot runs (kofi: he said it once they were already safe) - the first leaves at
      // BLOAT_LEAVE_AT less BLOAT_REACT's most - or stay in when it's nearly dead.
      if (state.sleepTicks >= BLOAT_LEAVE_AT - BLOAT_REACT[1] - LEAVE_CALL_LEAD && seen.leaveFor !== state.downs) {
        seen.leaveFor = state.downs;
        this.call(share < BLOAT_STAY_BELOW ? "stayIn" : "leave", {}, true);
      }
      if (state.sleepTicks >= BLOAT_STOMP_TICK && seen.stompFor !== state.downs) {
        seen.stompFor = state.downs;
        const caught = this.bots.filter((bot) => bot.player.isRegistered() && Bloat.bloatSees(bloat, bot.player, room.area));
        if (caught.length) named(caught[0], "stompHit");
        else if (chance(0.5)) this.call("stompClean");
        if (chance(0.3)) this.call("defence");
      }
    } else {
      if (state.reverse !== seen.reverse) this.call("turn", {}, true);
      // In its sight two ticks running: the flies are on them (one called at a time, now and then).
      for (const bot of this.bots) {
        if (!bot.player.isRegistered()) continue;
        const ticks = Bloat.bloatSees(bloat, bot.player, room.area) ? (seen.inSight.get(bot) ?? 0) + 1 : 0;
        seen.inSight.set(bot, ticks);
        if (ticks === 2 && this.tick >= (seen.fliesAt ?? 0)) {
          seen.fliesAt = this.tick + FLIES_CALL_GAP;
          named(bot, "flies");
        }
      }
      if (this.tick >= seen.ambientAt) {
        seen.ambientAt = this.tick + randomInt(...AMBIENT_GAP);
        this.call("ambient");
      }
    }
    seen.reverse = state.reverse;
    // A hand on one of them (its stun).
    for (const bot of this.bots) {
      const stunned = !!bot.player.getTimers?.().has?.(core.TimerKey.STUN);
      if (stunned && !seen.stunned.has(bot)) named(bot, "stunned");
      if (stunned) seen.stunned.add(bot);
      else seen.stunned.delete(bot);
    }
    if (share < 0.9 && !seen.hands) {
      seen.hands = true;
      this.call("hands", {}, true);
    }
    if (share < 0.6 && share >= 0.4 && !seen.run) {
      seen.run = true;
      this.call("run", {}, true);
    }
    if (share < 0.4 && !seen.alternate) {
      seen.alternate = true;
      this.call("alternate", {}, true);
    }
    if (share < LOW_SHARE && !seen.low) {
      seen.low = true;
      this.call("low", {}, true);
    }
  }

  /**
   * A bot froze a crab late, past the stack (TobBot.freeze): the King calls it out by name - or, his
   * own, to himself - now and then (LATE_CALL_GAP), not at every one.
   */
  noteMistake(bot) {
    if (!this.king() || this.tick < (this.lateCallAt ?? 0)) return;
    this.lateCallAt = this.tick + LATE_CALL_GAP;
    if (bot.player.getUsername() === King.NAME) this.call("lateSelf", {}, true);
    else this.call("late", { name: bot.player.getUsername(), side: KILL_SIDE[bot.role] ?? "" }, true);
  }

  speak() {
    if ((this.stage === "crossing" || this.stage === "fight") && this.tick > (this.fightTalkUntil ?? 0)) this.lines = [];
    // Past the Maiden: a bot that's gone into the fight says no more of its talk (only the King's calls in a fight).
    const room = this.raid.room;
    if (room && room.key !== "MAIDEN" && room.isStarted() && !room.isCompleted()) {
      this.lines = this.lines.filter((line) => !this.raid.member(line.bot.player).inFight);
    }
    const next = this.lines[0];
    if (!next || this.tick < (this.speakAt ?? 0)) return;
    this.lines.shift();
    if (next.bot.player.isRegistered()) say(next.bot.player, next.text);
    // A gz on the owner's purple goes round quickly (kofi), one after another.
    this.speakAt = this.tick + (next.quick ? OWNER_GZ_GAP : Math.max(3, Math.min(10, Math.ceil(next.text.length / 6))));
  }

  /** Every five ticks of a fight, a line in the bot log: her, her Matomenos and each bot. */
  logFight(room) {
    if (this.tick % 5 !== 0 || !room.maiden) return;
    const maiden = room.maiden;
    const nylos = [...(room.matomenos ?? [])].filter((nylo) => nylo.getHitpoints() > 0 && nylo.isRegistered());
    const name = (mob) => (!mob ? "-" : mob === maiden ? "maiden" : mob.isNpc?.() ? "nylo" : mob.getUsername?.());
    const bots = this.bots.map((bot) => {
      const p = bot.player;
      const member = this.raid.member(p);
      const state = member.jailed ? "JAILED" : `hp${p.getHitpoints()} pr${p.getSkillManager().getCurrentLevel(core.Skill.PRAYER)} sp${p.getSpecialPercentage()} w${p.getEquipment().getItems()[core.Equipment.WEAPON_SLOT]?.getId?.() ?? "-"} ${["ZEAL", "PIETY", "RIGOUR", "AUGURY"].find((name) => core.PrayerHandler.isActivated(p, core.PrayerHandler[name])) ?? "noPray"} @${key(Shared.tileOf(p))} -> ${name(p.getCombat().getTarget?.())}`;
      return `${p.getUsername()}(${bot.role}) ${state}`;
    }).join(" | ");
    // Each half's biggest frozen stack (touching), to see the freezes landing together.
    const stack = (north) => {
      const half = nylos.filter((n) => Shared.frozen(n) && (n.getLocation().getY() >= MAIDEN_MIDDLE_Y) === north);
      return Math.max(0, ...half.map((n) => half.filter((o) => o === n || Shared.distanceTo(n, Shared.tileOf(o)) <= 1).length));
    };
    note(`FIGHT t${room.ticks} maiden ${maiden.getHitpoints()}/${maiden.getMaxHitpoints()} def${maiden.getDefenceLevel?.() ?? "?"} form${room.form} absorbed${room.nylosAbsorbed} nylos ${nylos.length} (${nylos.filter((n) => Shared.frozen(n)).length} frozen, stacks N${stack(true)} S${stack(false)}) spawns ${room.bloodSpawns?.size ?? 0} || ${bots}`);
  }

  /**
   * An owner watching invisibly (::invis) isn't fighting her, so the game never shows them her
   * health: they get the boss HUD (BossHud's events) for as long as she's up (kofi).
   */
  watcherHud(room) {
    // Every player's boss bar is the raid's now (RaidState.bossBars), the invisible watcher's included.
    return;
    // Whichever room it is (kofi: none at the Bloat): its boss, and the room's own bar (Room.healthBar - the
    // Nylocas' is its waves).
    const boss = room.maiden ?? room.bloat ?? room.sotetseg ?? room.xarpus ?? room.verzik ?? room.vasilias ?? [...(room.supports?.values?.() ?? [])][0] ?? null;
    const health = room.healthBar?.();
    const up = room.isStarted() && !room.isCompleted?.() && health && health.current > 0 && invisible(this.owner);
    if (up) {
      // A bar with its own title has no npc: the client (script 2103) writes the npc's name over any title it's given
      // (the pillars' is "null", kofi), but with varp 1683 at -1 it keeps the text sent.
      const bar = { player: this.owner, npcId: health.name ? -1 : boss?.getId?.() ?? -1, current: health.current, maximum: health.maximum, name: health.name };
      if (!this.hudShown) {
        api.emitCustomEvent("boss-hud:show", bar);
        note(`  health bar shown to ${this.owner.getUsername()} (watching) for ${room.def.name}: ${bar.current}/${bar.maximum}`);
      }
      else if (bar.current !== this.hudShown.current || bar.npcId !== this.hudShown.npcId || bar.name !== this.hudShown.name) api.emitCustomEvent("boss-hud:update", bar);
      this.hudShown = bar;
    } else if (this.hudShown) {
      api.emitCustomEvent("boss-hud:hide", { player: this.owner });
      this.hudShown = null;
    }
  }

  /**
   * The owner logged out in the vault or after it (kofi): a bot's unopened chest goes to its drop book as it
   * stands (its purple owed as a split), the trip stops, and they all go at once.
   */
  ownerLoggedOut(room) {
    if (room?.key === "REWARDS") {
      for (const bot of this.bots) {
        if (bot.lootedIn === room || !bot.player.isRegistered()) continue;
        const loot = Rewards.lootOf(bot.player);
        if (!loot.length) continue;
        const unique = loot.find((entry) => Rewards.isUnique(entry.id));
        DROPS.record(bot.player.getUsername(), loot.map(describeLoot), unique ? describeLoot(unique) : null);
        Rewards.setLoot(bot.player, []);
        bot.lootedIn = room;
        if (unique && !this.trip) this.trip = new Split.GeTrip(this, bot, unique.id, { core, note, logout });
      }
    }
    if (this.trip) this.trip.abandon();
    else this.disband();
  }

  disband() {
    if (this.hudShown) api.emitCustomEvent("boss-hud:hide", { player: this.owner });
    teams.delete(this.raid);
    for (const bot of this.bots) logout(bot.player);
    note(`  team gone (${this.owner.getUsername()} left the raid)`);
    this.bots = [];
  }
}

// ------------------------------------------------------------------ spawning

/** A personality's drop talk: the shared table's (Talk.Nex), King of TOB's his own. */
function talkOf(persona) {
  return persona === King.PERSONA ? King.TALK : TALK[persona];
}

/**
 * A bot for `role`. The melee tank is King of TOB (kofi) whenever he isn't already in another party's
 * raid - then a roster bot takes his place.
 */
function spawnBot(role, tile, named = null) {
  const name = named ?? Kit.freeName("Tob Helper", role === TANK_ROLE ? King.NAME : null);
  // Male for now (kofi, 2026-11-06): the female elite void top doesn't draw in the client - to fix later.
  const player = createBotPlayer(name, Shared.loc(tile), { api, loadPersistence: false, saveRandomizedAppearance: false, gender: 0 });
  if (!player) return null;
  player.setPlayerBot(true);
  player.setAttribute(ATTR_SKIP_PERSISTENCE, true);
  player.setAttribute(BOT_ATTRIBUTE, true);
  maxStats(player);
  const kit = Kits.KITS[role];
  player.setSpellbook(core.MagicSpellbook[kit.spellbook]);
  player.setAttribute("dizanas-quiver:ava-recovery", 80);
  equip(player, kit);
  stock(player, kit);
  player.setRunning(true);
  api.emitPlayerLogin({ player, username: player.getUsername() });
  // King of TOB: the silver player moderator crown, with no moderator rights.
  player.setChatIcons?.(name === King.NAME ? [King.PLAYER_MODERATOR_CROWN] : Roster.chatIconsOf(player.getUsername()));
  return player;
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
    equipment.getItems()[core.Equipment[slot]] = worn;
  }
  equipment.refreshItems();
  core.WeaponInterfaceManager.assign(player);
  core.BonusManager.update(player);
  player.getUpdateFlag().flag(core.Flag.APPEARANCE);
}

const STACKABLE = new Set(["BLACK_CHINCHOMPA", "DRAGON_ARROW"]);

function stock(player, kit) {
  player.setAttribute(RUNE_POUCH_ATTRIBUTE, [...POUCHES[kit.spellbook].map(([name, amount]) => [item(name), amount]), null]);
  // The crossbows' bolts in Dizana's quiver, the worn ammo slot left to the Twisted bow's arrows.
  const crossbows = kit.inventory.some(([name]) => name === "ASCENSION_CROSSBOWS");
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
      inventory.add(entry, false);
    }
  }
  inventory.refreshItems();
}

/** The Maiden's barrier at x,y as Room.passBarrier reads one (its tile and facing: east-west). */
function barrierAt(x, y, z, face = 1) {
  return { getLocation: () => Shared.loc({ x, y, z }), getFace: () => face };
}

function logout(player) {
  if (!player?.isRegistered?.()) return;
  player.setAttribute(ATTR_SKIP_PERSISTENCE, true);
  core.PrayerHandler.deactivatePrayers(player);
  player.getForcedLogoutTimer().start(0);
  player.requestLogout();
}

// ------------------------------------------------------------------ hooks

/** A real player reaching the Maiden's room first brings the team in with them. */
function onArrived({ player, raid, room }) {
  if (!player || isBot(player) || player.isPlayerBot?.() === true) return;
  if (room?.key !== "MAIDEN" || teams.has(raid) || room.isStarted()) return;
  const team = new Team(raid, player);
  teams.set(raid, team);
  team.fill(room);
}

/** A bot's death in the theatre, remembered with the boss bots (any boss). */
/** What a bot that died in each room died to (Memory.recordDeath). */
const DEATH_CAUSE = { MAIDEN: "the maiden", BLOAT: "the bloat", SOTETSEG: "sotetseg", XARPUS: "xarpus", VERZIK: "verzik" };

function onDefeated({ player }) {
  if (!isBot(player)) return;
  const raid = Raid.raidOf(player);
  if (!raid) return;
  // What killed it, by the room it fell in (kofi: all six bosses, not only the Maiden).
  const room = raid.room;
  const cause = room?.key === "NYLOCAS" ? (room.vasilias ? "nylocas vasilias" : "the nylocas") : DEATH_CAUSE[room?.key] ?? "the theatre";
  Memory.recordDeath(player.getUsername(), BOSS_KEY, cause);
  note(`  DEATH ${player.getUsername()} to ${cause}`);
}

/** Sellers back to pay an owner who logged out of their split (Split.Payback), and the logins they wait on. */
const paybacks = new Set();
const paybackLogins = [];
let worldTick = 0;

/** An owner owed a split logs in (kofi): a moment later, each seller logs back in at the Grand Exchange to pay. */
function onLogin({ player }) {
  if (!player || isBot(player) || player.isPlayerBot?.() === true) return;
  const debts = Split.owedTo(player.getUsername());
  if (!debts.length) return;
  for (const debt of debts) {
    if ([...paybacks].some((payback) => payback.debt === debt && !payback.done)) continue;
    paybackLogins.push({ owner: player, debt, at: worldTick + randomInt(...Split.PAYBACK_LOGIN) });
  }
}

function processPaybacks() {
  for (const waiting of [...paybackLogins]) {
    if (worldTick < waiting.at) continue;
    paybackLogins.splice(paybackLogins.indexOf(waiting), 1);
    const { owner, debt } = waiting;
    if (!owner.isRegistered?.()) continue;
    // Its name in use (a raid of its own just now): next time they log in.
    if (core.World.getPlayerByName(debt.seller)) continue;
    const player = spawnBot(Kits.KITS[debt.role] ? debt.role : "rdps", Split.paybackTile(), debt.seller);
    if (!player) continue;
    note(`  ${debt.seller} logged back in to pay ${owner.getUsername()} the ${debt.share} owed`);
    paybacks.add(new Split.Payback(owner, debt, player, { core, note, logout }));
  }
  for (const payback of [...paybacks]) {
    try {
      payback.process();
    } catch (error) {
      console.error("[tob bots] payback failed", error);
      payback.done = true;
      logout(payback.player);
    }
    if (payback.done) paybacks.delete(payback);
  }
}

function processTeams() {
  worldTick++;
  for (const team of [...teams.values()]) team.process();
  processPaybacks();
}

function register(pluginApi) {
  api = pluginApi;
  core = pluginApi.core;
  Kit.init(pluginApi);
  api.onCustomEvent("tob:arrived", onArrived);
  api.onPlayerDefeated(onDefeated);
  api.onPlayerLogin(onLogin);
  const task = new core.Task(1);
  task.execute = processTeams;
  core.TaskManager.submit(task);
}

module.exports = register;
Object.assign(module.exports, { TobBot, Team, isBot, teams, spawnBot, logout });
