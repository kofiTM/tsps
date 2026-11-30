"use strict";
// Server custom (kofi, 2026-11-25): what bots always loot and keep (crafting, the Chaos altar).
const BOT_GOOD_BONES = /^(dragon|superior dragon|lava dragon|wyvern|drake|hydra|dagannoth|wyrm|babydragon|baby dragon) bones$/i;
const BOT_KEEP_LOOT = /( dragonhide|^(dragon|superior dragon|lava dragon|wyvern|drake|hydra|dagannoth|wyrm|babydragon|baby dragon) bones)$/i;
// Auto-skilling a player: their own clicks, sent for them (core.dispatchClientMessages, as tsps's agent tools
// drive players), so everything runs through the game exactly as when they click: walking there, the skill's
// level, tool and speed, depletion, XP. A run is one loop a player, timed by the game's ticks:
//
//   a level-up message is clicked past; a full inventory goes to the bank chosen (and back), on the floor, or
//   ends the run; otherwise the kind furthest behind its share is gathered from its nearest standing target,
//   and the skill's own session is waited out (a rock that depletes, a felled tree, a spot that moves, a full
//   inventory) or cut short once that kind is ahead of its share, the next click taking over.
//
// Clicks sent for the player are known by their message; any other click on the world (a walk, an object, an
// NPC) is the player's own, and stops the run, as do logging out, Stop in the window, and getting hurt.
//
// An Agility course is run lap after lap: its next obstacle clicked (after the last done, from Agility's own lap
// record), back to the first after a fall, the player's marks of grace picked up when they're on the same floor, the
// laps counted.
//
// Slayer: by a master, Start asks for a task (Assignment) and stops there; with a task, Start walks the player to the
// nearest place its monsters spawn (tsps's NPC spawns, each asked "slayer:on-task"), never a boss's or the
// Wilderness', and fights them there until the task is done, banking at the bank nearest that place.
//
// Trapping (a bird snare, box trap, magic box, deadfall or net trap kind) is tended rather than clicked on a target: a
// trap with a catch is checked, a failed one reset, what a collapsed one left picked up, and another laid while the
// player has fewer than their level allows: on a free tile about where they started, or set on the nearest boulder or
// young tree about with none on it.
//
// Farming (farm.js) is tended too, one step at a time: what the nearest patch needs that the player can do (a dead crop
// cleared, a diseased one cured, a grown one checked and harvested, weeds raked, compost put on, a seed planted, a crop
// watered), clicked and waited out while the patch keeps changing. The weeds raked are dropped; the harvest is noted
// at a tool leprechaun near when room is short and at the end (else the inventory full goes as chosen); the run ends
// when nothing more can be done now, saying when the first crop is ready.
//
// Construction (build.js), in the player's own house in building mode: the chosen piece built on its space (Build, then
// the piece picked in the build menu), removed (Remove, Yes), and built again; out of its planks with their notes carried
// and a servant home, the servant is given the notes to un-note (Un-note, as many as fit) and the run waits for them.
//
// Sailing (sail.js), on the player's boat by a raised shipwreck they sailed to: the hook nearest a wreck deployed and
// waited out while salvage keeps coming, the salvage sorted at the boat's station once the inventory is full, and again,
// until no raised wreck is in a hook's reach (the next one is the player's to sail to).
//
// Fighting (a monster kind from scan.js) is gathering too: the nearest one free is attacked (the one attacking the
// player first), its death counted, then what it dropped for the player is picked up where it fell (stackables,
// anything worth settings.lootMinValue, bones when settings.buryBones, buried there and then). Food carried is
// eaten below half hitpoints and taken again from the bank at each trip; out of food and hurt, the player goes
// to the bank for more if it has some. On a Slayer task, the run ends with the task.
//
// The player runs throughout: the run orb is clicked on whenever there's energy. When it runs out the game turns
// run off, and it's clicked on again only once the energy is full.
//
// Making (make.js) is the bank loop: everything into the bank, the tools and an inventory of what the recipe
// uses out, made at its station (or in the inventory), and again until the bank has no more; then the next
// thing ticked.
//
// Auto-skilling spends the player's auto-skill time (timebank.js), earned by skilling by hand: a tick of it a tick,
// stopping when it's used up.
const { createTravel } = require("./travel");
const { createForestry } = require("./forestry");
const { chebyshev, tileOf, above, underground } = require("./scan");
const { createNotifier } = require("./notify");
const { createSlayerEscape } = require("./slayer-escape");
const { inputIds } = require("./make");

// A click on something may take this long to start the skill (walking there).
const START_TICKS = 25;
// A target that was clicked and nothing came of it is left alone this long.
const REST_TICKS = 100;
// Nothing standing to gather for this long ends the run.
const NOTHING_TICKS = 300;
// Keep a Slayer run beside its current pack; the wider scan is a fallback after its normal respawn wait.
const SLAYER_CAMP_TILES = 10;
const BANK_OPEN_TICKS = 30;
const BANK_UPDATE_TICKS = 4;
const DROPS_A_TICK = 6;
// Banking by itself (supplies.js): a kind a tick. Six at a time read their slots from one reading of the pack, and a
// Deposit-All shifts every slot after it, so a thing in a late slot (loot, or something picked up by hand) was sent
// by a slot it no longer had and stayed behind.
// A potion that didn't go down (an area that forbids it) isn't tried again for this long.
const DRINK_TICKS = 2;
const NO_DRINK_TICKS = 100;
// Always take (supplies.js): what lies this near the player worth the player's least is picked up, looked for every few
// ticks; a stack not reached in this long is let be.
const VALUABLE_TILES = 10;
const VALUABLE_LOOK_TICKS = 3;
const VALUABLE_TICKS = 20;
// Below this share of their hitpoints the player stops.
const HURT_SHARE = 0.4;
// A dialogue still open after this many clicks past it needs the player.
const DIALOGUE_CLICKS = 3;
// The level-up message (tsps's SkillLevelUp: levelup_display, 233, in the chatbox) and its own Click here to continue
// (233:3), which resumes the skill it paused (cooking, fletching ...). A skill's comes, then the combat level's, each
// clicked past, up to this many. With the player's "Show level & unlocks" on, each level's unlock box (a dialogue)
// comes after its Continue, and the skill resumes once the last is shut: as many clicks for those.
const LEVEL_UP = { group: 233, continue: 3, clicks: 10 };
// The client's chatbox prompts: meslayer_close (script 101) shuts one that is in the given mode, as tsps's rune pouch
// and our presets window do. 7 is "Enter amount:" (a bank's Withdraw-X), 9 the text one (a servant's "Enter amount:").
const PROMPT = { closeScript: 101, count: 7, text: 9 };
// How far from where they started the player may be before walking back. The run scans for its rocks, trees and
// spots `scanRadius` tiles around that spot, so anywhere inside that circle is still "here": a player waiting for
// a rock to come back waits where they are, beside it. Walking back to the very tile the run started on is what
// had a miner marching off to the dark wizards and back between every rock (Luka 11-14: "my character runs their
// mines but then runs towards the Dark Wizards, stands there and then runs back to the mine and runs back ...
// instead of just waiting in the area for the ores to respawn").
// A walk to a bank (the bank orb's) ends this close to its booth or banker, as a bank trip's does.
const BANK_REACH = 4;
// A walk back to where the player was at something (the window's recent runs) ends this near it.
const BACK_REACH = 3;
const SUCCESS_EVENTS = ["mining:success", "woodcutting:success", "fishing:success", "thieving:success", "hunter:success"];
// Below this share of their hitpoints the player eats, when they have food, unless they've set their own in the
// window's Food view (supplies.js eatAt). Either way a bite comes sooner when what's hitting them could hit harder
// than they have left: its max hit, and one more.
const EAT_SHARE = 0.5;
// A monster attacking the player that isn't one of the run's kinds is fought off, unless it's a boss, more than this
// many combat levels above the player, or able to take a third of their hitpoints in one hit (or one they can't get
// at). From those the player runs to the bank instead. Gunthor the brave (29) at Barbarian Village, a level above a
// player of 28, used to stop the run there and then, and killed them as they stood with food in their pack.
const STRONGER_LEVELS = 10;
const DEADLY_HIT_SHARE = 1 / 3;
// A run's whenFull for the bank nearest where it starts: a full inventory goes there.
const NEAREST_BANK = "bank:nearest";
// How long a Living World run waits for a free spot before it gives up the place.
const CROWDED_WAIT_TICKS = 10;
const NEAREST_TASK_BANK = "bank:nearest-task";
// Finding the bank a player picked again: how far apart one bank's booths stand, and how many banks to look through.
const BANK_SAME_TILES = 12;
const ALL_BANKS = 200;
const EAT_TICKS = 3;
// Drops are looked for this far from where the monster died, and each pick-up waited for this long.
const LOOT_RADIUS = 6;
const LOOT_TICKS = 8;
// A monster at 0 hitpoints dies (its kill and drops) within this many ticks: its death animation's.
const DEATH_TICKS = 10;
const BURY_TICKS = 2;
// A mark of grace this far off on the player's floor is gone for; one not reached is let be.
const MARK_REACH = 15;
const MARK_TICKS = 12;
// Traps are laid on these tiles about where the player started, in this order.
const TRAP_SPOTS = [[0, 0], [2, 0], [0, 2], [-2, 0], [0, -2], [2, 2], [-2, 2], [2, -2], [-2, -2], [4, 0], [0, 4], [-4, 0], [0, -4]];
// A trap tended is waited on this long at most.
const TRAP_TICKS = 10;
// An obstacle further than this, or on another floor, is walked to first.
const OBSTACLE_CLICK_TILES = 15;
// The run orb's click: the client transmits varp 173 (run mode), as tsps's dispatch expects.
const RUN_MODE_VARP = 173;
// Once run energy ran out, run is clicked back on at this much again (his 11-13 bug: it waited for a full 100, which
// a heavy inventory never reaches — a few seconds of running costs minutes of walking — so he walked everywhere).
const RUN_AGAIN_ENERGY = 30;
// Run going off with this little energy left is it running out; more than this and the player switched it off.
const RAN_OUT_AT_MOST = 1;
// Run energy is the player's, not a run's: kept on them, so a bank trip and the walk back don't each spend the
// little that has come back since (every job started afresh before).
const RUN_EMPTY_ATTRIBUTE = "autoskill:run-empty";
// A run orb click that didn't take (a place where running is off) isn't sent again sooner than this.
const RUN_RETRY_TICKS = 10;
const TICK_SECONDS = 0.6;
// The run panel's rates (panel.js): shown only once a run has gone on this long, so a first minute doesn't claim
// millions an hour.
const RATE_AFTER_SECONDS = 30;
// Resume: this near where the paused run was, it carries on where the player stands; further off (they banked, died
// or wandered), it walks back there first.
const RESUME_REACH = 8;
// Making: a batch that used none of its inputs this many times running means it can't be made here.
const FRUITLESS_BATCHES = 3;
// Making: no input used for this many ticks, with the skill's session over, ends the batch.
const MAKE_IDLE_TICKS = 6;
// Firemaking: a log goes on the ground the moment the tinderbox touches it and is struck there every 4 ticks until
// it catches (skills/firemaking/Logs.Firemaking.js), at 65/256 a strike at level 1 for the log -- so about one log
// in four needs more than five strikes, and a slow one can take a minute. A light is waited out for as long as the
// skill says it is still lighting, up to this long; one whose session never starts is given up on after this many
// ticks. Ground logs are Take (op3) and Light (op4) in the cache.
const BURN_TICKS = 300;
const BURN_START_TICKS = 8;
// How far from the tile a log went on it is still that log (a step either way while it's struck), and how far about
// the player one left unfired is looked for before another is taken from the pack.
const BURN_REACH = 2;
const BURN_LOOK = 6;
// A log that keeps not catching is struck this many times before it's picked back up and the burning gives up on it:
// bad luck is retried, as a player retries it, but a log that can't catch here isn't left lying.
const BURN_TRIES = 10;
const BURN_TAKE_TICKS = 8;
const GROUND_LOG_LIGHT = 4;
const INVENTORY_WIDGET = 3214;
// A making station further than this, or on another floor, is walked to before it's clicked.
const STATION_CLICK_TILES = 12;
// A floor up or down counts this many tiles when ranking Hunter rumour destinations.
const TASK_FLOOR_TILES = 15;
// Underground places lie this far north of the ground above them (a dungeon under a town, the Hunter Guild under its
// hall): how far a place is is reckoned from above.
const UNDERGROUND_Y = 6400;
const TASK_REACH = 4;
// Runecraft: a step through ruins or a portal moves the player this far at once; waited for this long; the altar and
// the portal are looked for this far about inside.
const TELEPORTED_TILES = 50;
const RUINS_TICKS = 20;
// A tiara is bound a click at a time (Runecrafting's handleBindTiara answers at once); this is how long one is
// waited for before giving up on the altar.
const BIND_TICKS = 4;
const ALTAR_TILES = 30;
// Farming: a step on a patch is waited on this long at most, and over once nothing has changed for this long (a rake
// swings every four ticks, a crop is dug up five ticks after the click); one that did nothing is let be this long.
const PATCH_TICKS = 120;
const PATCH_IDLE_TICKS = 7;
const PATCH_REST_TICKS = 200;
const LEPRECHAUN_TICKS = 15;
// Construction: a build or a removal is waited on this long; a servant's errand (Rick's the slowest, 100 ticks) this long.
const BUILD_TICKS = 20;
// The Motherlode Mine: a walk and a click (the hopper, the sack, a vein) waited this long; a vein mined this long at most;
// a strut hammered this long at most.
const MLM_WALK_TICKS = 40;
const MLM_MINE_TICKS = 300;
const MLM_FIX_TICKS = 60;
// A vein the player can't get to (behind a rockfall): no step taken this many ticks after the click, and left alone
// this long.
const MLM_STUCK_TICKS = 3;
const MLM_UNREACHABLE_TICKS = 3000;
// The Ectofuntus: the grinder's round (a bone every ~13 ticks) and the pool's buckets (one every 4) waited out this long
// at most, given up after this many ticks of nothing; a worship clicked every few ticks, given up after a few that took
// nothing; the unclaimed tokens a worship adds, and how many it holds.
const ECTO_TICKS = 400;
const ECTO_IDLE_TICKS = 20;
const ECTO_WORSHIP_TICKS = 3;
const ECTO_MISSES = 3;
const ECTO_TOKENS_EACH = 5;
const ECTO_TOKENS_HELD = 1000;
// The trapdoor's Open is waited on this long.
const ECTO_OPEN_TICKS = 10;
// Ralos' Rise: an altar or a bowl walked to this close; its Bless or Fill waited on this long; a breaking or sacrificing
// round waited out this long at most, given up after this many ticks of nothing.
const RALOS_REACH = 2;
const RALOS_START_TICKS = 12;
const RALOS_FILL_TICKS = 40;
const RALOS_TICKS = 900;
const RALOS_IDLE_TICKS = 16;
// An ent's trunk: it turns into one this many ticks after it dies, at most (Woodcutting's 4).
const ENT_TRUNK_TICKS = 8;
// Pyre ships: the sites this far about Otto's Grotto's lake; a step on a ship waited on this long; a free site this long.
const PYRE_RADIUS = 25;
const PYRE_TICKS = 10;
const PYRE_WAIT_TICKS = 30;
// A monster attacking a gatherer is fought this long at most; the fight back has this long to start.
const FIGHT_OFF_TICKS = 200;
// How close something attacking a gatherer has to be before the run turns on it. One that has walked up to the
// player is fought off, as auto-retaliate would. One attacking from across the clearing is left to it and the
// gathering goes on: clicking Attack on it WALKS THE PLAYER TO IT, which is what had a miner at Varrock's iron
// rocks leaving the mine for the dark wizards' circle and coming back, over and over (Luka 11-14: "my character
// runs their mines but then runs towards the Dark Wizards, stands there and then runs back to the mine and runs
// back ... instead of just waiting in the area"). Being hurt still takes the player to the bank (hurt, above),
// and a run whose own job is that monster still fights it wherever it is.
const FIGHT_OFF_TILES = 2;
/**
 * Whether a run turns on what is attacking it: a monster that has come to the player (FIGHT_OFF_TILES), or one
 * this run is here to fight wherever it stands. Anything else shooting from across the clearing is left to it --
 * clicking Attack on it walks the player over there, and the gathering is what they asked for.
 */
const worthTurningOn = ({ attacker, player, ours = false }) =>
  Boolean(attacker) && Boolean(player)
  && (ours === true || (attacker.z === player.z && chebyshev(attacker, player) <= FIGHT_OFF_TILES));
const FIGHT_START_TICKS = 12;
// A Forestry event is seen to for this many of its clicks before the run looks round again.
const FORESTRY_STEPS = 120;
// A herbiboar rumour: hunted from by one of Fossil Island's trail starts. A rumour's creature: the places it lives (its
// spawns this close are one), the nearest few tried in turn for a way there.
const RUMOUR_HERBIBOAR = { x: 3706, y: 3828, z: 0 };
const RUMOUR_PLACE_TILES = 30;
const RUMOUR_PLACES = 4;
// Drift nets: a net holds this many shoals; banking its catch costs this much numulite (else it's taken, needing room);
// a chase or a harvest waited on this long.
const DRIFT_FULL = 10;
const DRIFT_BANK_NUMULITE = 5;
const DRIFT_TAKE_SLOTS = 12;
const DRIFT_TICKS = 12;
// A house altar's offerings (one each 4 ticks) waited out this long at most, and given up after this many ticks of none.
const OFFER_TICKS = 400;
const OFFER_IDLE_TICKS = 10;
const SERVANT_TICKS = 160;
// Sailing: a hook deployed is waited on while salvage keeps coming (a roll every 4 ticks), until none has for this long;
// a sort (3 ticks a salvage) until none is left or nothing changes for this long.
const SALVAGE_TICKS = 400;
const SALVAGE_IDLE_TICKS = 24;
const SORT_IDLE_TICKS = 8;
// How many Living World bots one target takes. A fishing spot takes any number of players in OSRS and a tree several
// (they stand round it, standApart); a rock gives one ore at a time.
const MANAGED_TARGET_CAPACITY = { Fishing: 10, Woodcutting: 6, Mining: 2, Thieving: 3 };
// Making: what fell beside the player for want of room is picked up within this many tiles; an inventory's slots.
const DROPPED_TILES = 2;
const INVENTORY_SLOTS = 28;

function createDriver({ api, core, settings, scanner, say, onChange, timeBank, maker, lootRules = null, supplies = null, recent = null }) {
  const { World, Bank, Skill, TaskManager, MultiChatboxPrompt } = core;
  /** How far from where the run started still counts as being here: the circle it scans its own targets in. */
  const homeReach = () => Math.max(1, Math.floor(Number(settings.scanRadius) || 0) || 1);
  let Food = null;
  try { Food = require(require("node:path").join(__dirname, "..", "..", "items", "Food.plugin")); } catch { Food = null; }
  // Woodcutting's ent trunks (its trunks, each with its killer, and the players chopping one), loaded when first needed.
  let EntTrunks;
  const entTrunks = () => {
    if (EntTrunks === undefined) {
      try { EntTrunks = require(require("node:path").join(__dirname, "..", "..", "skills", "woodcutting", "EntTrunk.Woodcutting")); } catch { EntTrunks = null; }
      if (!(EntTrunks?.trunks instanceof Map && EntTrunks.sessions instanceof Map)) EntTrunks = null;
    }
    return EntTrunks;
  };
  const jobs = new Map();
  const managedOutcomes = new WeakMap();
  const managedTargets = new Map();

  function releaseTarget(job) {
    const key = job.reservedTarget;
    if (!key) return;
    const users = managedTargets.get(key);
    users.delete(job);
    if (!users.size) managedTargets.delete(key);
    job.reservedTarget = null;
  }
  // A run starts counting the moment it's put on: when it began, the XP each skill has handed it since, and what it
  // has picked up. The run panel (panel.js) reads these through summary(); the counts it shows are job.counts and
  // job.total, which the run already keeps for its shares and its messages.
  // A run the player paused, held until they resume it (or stop it, or log out): the plan it was running, where it
  // was running, and its tally. Only the plan it was paused with takes the tally on; anything else the player starts
  // meanwhile is a run of its own and drops the pause.
  const paused = new Map();
  // Consent belongs to one assignment in this session, including reassignment to an identical task.
  const taskRevisions = new WeakMap();
  const pendingSlayerConfirmations = new WeakMap();
  api.onCustomEvent("slayer:task-assigned", ({ player }) => {
    if (player) taskRevisions.set(player, (taskRevisions.get(player) ?? 0) + 1);
  });
  api.onCustomEvent("slayer:task-completed", ({ player, master }) => {
    if (!player) return;
    const revision = taskRevisions.get(player) ?? 0;
    const job = jobs.get(player);
    if (job?.task && (!job.managed || job.slayerRun) && job.task.master === master && job.taskRevision === revision)
      job.slayerCompleted = true;
    const held = paused.get(player);
    if (held?.task && held.task.master === master && held.taskRevision === revision)
      held.slayerCompleted = true;
  });
  const sameTask = (a, b) => Boolean(a && b) && ["name", "taskId", "master", "area", "bossId"]
    .every((key) => a[key] === b[key]);
  const taskOptions = (job) => ({ allowWilderness: job.ctx.allowWilderness === true });
  const taskHome = (player) => ({ ...tileOf(player.getLocation()), area: player.getPrivateArea?.() ?? null });
  /** Whether a plan is the one a pause is holding: the same kinds, whatever copy of the plan object it is. */
  const samePlan = (a, b) => a === b || (a?.slayerTask === true && b?.slayerTask === true
    && a.slayerRevision === b.slayerRevision && sameTask(a.slayerAssignment, b.slayerAssignment)) || (Array.isArray(a?.picks) && Array.isArray(b?.picks)
    && a.picks.length === b.picks.length
    && a.picks.map((pick) => pick.key).sort().join("|") === b.picks.map((pick) => pick.key).sort().join("|"));
  /**
   * What the player took into their own hands while a run waited: more of something in the pack than the pause left
   * there, and anything a pause before that already found. Theirs to bank, never the run's kit and never dropped.
   */
  const handPicked = (player, held) => {
    const theirs = new Set(held.tally?.byHand ?? []);
    const was = new Map(held.tally?.pack ?? []);
    for (const [id, amount] of amounts(player)) if (amount > (was.get(id) ?? 0)) theirs.add(id);
    return theirs;
  };
  const begin = (player, run) => {
    const held = run.walking ? null : paused.get(player);
    if (held) paused.delete(player);
    const carry = held && samePlan(held.plan, run.plan) ? held.tally : null;
    // A resumed run carries the paused one's tally on: its clock is back-dated by the time it had already run, so
    // the time the player was in charge never counts and the rates stay honest.
    run.startedAt = Date.now() - Math.max(0, Number(carry?.seconds) || 0) * 1000;
    run.xp = new Map(carry?.xp ?? []); // skill name -> XP gained this run
    run.loot = new Map(carry?.loot ?? []); // item id -> how many taken this run
    // Picked up by the player's own hand, not by the run: banked with the rest, and never dropped. kitUp works these
    // out as the run starts, before its kit; a walk back and other runs with no kit of their own take them here.
    run.byHand = new Set([...(run.byHand ?? []), ...(carry?.byHand ?? [])]);
    if (carry) {
      run.total = Number(carry.total) || 0;
      run.counts = new Map(carry.counts ?? []);
    }
    jobs.set(player, run);
  };
  /** What a pause keeps of a run, for the panel to go on showing and a resumed run to go on counting. */
  const tallyOf = (job) => ({
    seconds: Math.max(0, (Date.now() - (job.startedAt ?? Date.now())) / 1000),
    total: job.total, counts: [...job.counts], xp: [...(job.xp ?? [])], loot: [...(job.loot ?? [])],
    // The pack as the pause left it, and what the player had already picked up by hand: a resume works out what
    // they picked up while they had their character back by what is more of now (his 11-13 ask: "I can pause, pick
    // up something, and continue, then it should bank it").
    pack: [...amounts(job.player)], byHand: [...(job.byHand ?? [])],
  });
  /** An item this run gained (gathered, or picked up off the floor), for the panel's loot. */
  const gain = (job, itemId, amount = 1) => {
    if (!job?.loot || !Number.isInteger(itemId) || !(amount > 0)) return;
    job.loot.set(itemId, (job.loot.get(itemId) ?? 0) + amount);
  };
  const ours = new WeakSet();
  const waiters = [];
  const travel = createTravel({ core, emit: (name, payload) => api.emitCustomEvent(name, payload) });
  const forestry = createForestry({ core });
  const cycle = () => World.getProcessCycle();
  const message = (player, text) => player.getPacketSender().sendMessage(text);
  const verbose = (text) => { if (settings.verbose) say(text); };
  // Desktop notifications (notify.js): at the bank for the player, low on hitpoints, the last food eaten, the run over.
  const notifier = createNotifier({ core, log: verbose });
  /** What a run is called in a notification's title: "Auto-skill (Woodcutting)", "Auto-skill (Fishing)". */
  const runTitle = (job) => {
    const skills = [...new Set(job.family === "make"
      ? (job.recipes ?? []).map((recipe) => recipe.skill)
      : (job.plan?.picks ?? []).map((pick) => scanner.kindOf(job.player, pick.key)?.skill))].filter(Boolean);
    return skills.length ? `Auto-skill (${skills.slice(0, 2).join(", ")})` : "Auto-skill";
  };
  /** A run's message as a notification's text: "You stop auto-skilling: your Slayer task is done." -> "Your Slayer task is done." */
  const plainWords = (text) => {
    const rest = String(text).replace(/^(You stop auto-skilling|You stop walking)[:.]\s*/, "");
    return rest ? `${rest.charAt(0).toUpperCase()}${rest.slice(1)}` : "";
  };

  const sleep = (ticks) => new Promise((resolve) => waiters.push({ at: cycle() + Math.max(1, ticks), resolve }));
  const send = (job, packet) => {
    if (job.stoppedFlag || (job.slayerCompleted && completedSlayerInterrupted(job))) return;
    ours.add(packet);
    if (!core.dispatchClientMessages(job.player, [packet])) stop(job.player, "You stop auto-skilling.");
    // An amount or text typed into the client's prompt: the client shuts its prompt itself when the player presses
    // Enter, but this answer comes from the server, so the prompt is shut for it. Left up, it covers the chat. Shut a
    // tick on, once the answer's been taken: what's sent for the player waits for their next turn (after the tick's
    // tasks), and a Withdraw-X's prompt only opens then, so shut now it would open again after.
    const mode = packet.type === "dialogue_amount" ? PROMPT.count : packet.type === "dialogue_input" ? PROMPT.text : null;
    if (mode !== null) {
      sleep(1).then(() => {
        if (job.player.isRegistered?.() !== false) job.player.getPacketSender().sendClientScript(PROMPT.closeScript, mode);
      });
    }
  };
  const busy = (player) => Boolean(player.getMovementQueue?.()?.hasPendingWork?.()
    || TaskManager?.hasActiveTask?.(player.getIndex(), "MovementTask") || scanner.gathering(player));
  const dialogueOpen = (player) => Boolean(player.getDialogueManager?.()?.isActive?.() || MultiChatboxPrompt?.getPending?.(player));
  /** A level-up message up in the chatbox: not a dialogue, so dialogueOpen doesn't see it. */
  const levelUpOpen = (player) => player.getPacketSender().isChatboxInterface?.(LEVEL_UP.group) === true;
  const free = (player) => player.getInventory().getFreeSlots();
  const hurt = (player) => player.getHitpoints() < player.getSkillManager().getMaxLevel(Skill.HITPOINTS) * HURT_SHARE;
  const foodSlot = (player) => (Food ? player.getInventory().getItems().findIndex((item) => item && item.getAmount() > 0 && Food.isFoodItem(item.getId())) : -1);
  // Food occupies supply slots, not a finished haul. Combat can continue until eating frees room for loot.
  const hasCombatFood = (job) => job.fighting && foodSlot(job.player) >= 0;
  const needsBankSpace = (job) => free(job.player) === 0 && !hasCombatFood(job);
  const hurtWithoutFood = (player) => hurt(player) && foodSlot(player) < 0;
  const maxHitpoints = (player) => player.getSkillManager().getMaxLevel(Skill.HITPOINTS);
  /** A monster's hardest hit, from its definition (0 when it doesn't say). */
  const maxHitOf = (npc, player) => {
    const definition = npc?.getCurrentDefinition?.(player) ?? core.NpcDefinition?.forId?.(npc?.getId?.());
    return Number(definition?.getMaxHit?.()) || 0;
  };
  /** The hardest hit the monster attacking the player could land next (0 with none on them). */
  const danger = (player) => {
    const attacker = player.getCombat?.()?.getAttacker?.();
    return attacker && attacker.isPlayer?.() !== true ? maxHitOf(attacker, player) : 0;
  };
  /** Low on hitpoints with food to eat: below half, or below what's hitting them could take in one hit (and one more). */
  const hungry = (player) => {
    const max = maxHitpoints(player);
    const share = (supplies?.eatAt?.(player) ?? EAT_SHARE * 100) / 100;
    return player.getHitpoints() < Math.min(max, Math.max(max * share, danger(player) + 1)) && foodSlot(player) >= 0;
  };
  /** A bite of the first food carried. */
  async function eat(job) {
    const slot = foodSlot(job.player);
    if (slot < 0) return false;
    send(job, { type: "inventory_action", slot, itemId: job.player.getInventory().getItems()[slot].getId(), widgetId: 3214, option: "Eat" });
    await sleep(EAT_TICKS);
    // That was the last of it: the next bite is the bank's (a run to it once hurt).
    if (!job.stoppedFlag && foodSlot(job.player) < 0) {
      notifier.notify(job.player, "nofood", `${runTitle(job)}: no food left`,
        `You've eaten your last food (${job.player.getHitpoints()}/${maxHitpoints(job.player)} hitpoints).`);
    }
    return true;
  }
  /** A run's tick wait for its walks (travel.js), with a bite on the way when something's hitting the player and they're
   *  low (a monster chasing them to the bank). Eating doesn't stop a walk. Not a Make run's: its food is what it made. */
  const walkSleep = (job, evade = true) => async (ticks) => {
    await sleep(ticks);
    if (!job.stoppedFlag && job.player.getCombat?.()?.getAttacker?.() && hungry(job.player)) await eat(job);
    return evade && job.slayerRun ? slayerEscape.evade(job) : false;
  };

  // What was carried at the start, by item: anything more of it is what the run gathered.
  const amounts = (player) => {
    const counts = new Map();
    for (const item of player.getInventory().getItems()) {
      if (item && item.getId() >= 0 && item.getAmount() > 0) counts.set(item.getId(), (counts.get(item.getId()) ?? 0) + item.getAmount());
    }
    return counts;
  };
  const gainedIds = (job) => [...amounts(job.player).entries()]
    .filter(([id, amount]) => !scanner.toolIds.has(id) && !job.keep.has(id) && amount > (job.carried.get(id) ?? 0))
    .map(([id]) => id);

  // ---- The run's kit (supplies.js): what it keeps carrying through a bank trip that banks by itself ----

  /** What the monsters a fight run fights drop (their drop tables), so a drop carried from the start isn't kit. */
  function lootIdsOf(job) {
    const ids = new Set();
    if (!lootRules) return ids;
    for (const pick of job.plan.picks) {
      if (!pick.key.startsWith("fight:")) continue;
      const npcIds = [...new Set(scanner.targets(job.player, pick.key, job.home, settings.scanRadius).map((target) => target.npcId).filter(Number.isInteger))];
      for (const npcId of npcIds.slice(0, 3)) {
        for (const row of lootRules.rowsFor(job.player, { key: pick.key, npcIds: [npcId] }) ?? []) for (const id of row.ids) ids.add(id);
      }
    }
    return ids;
  }

  /**
   * The run's kit, item id -> how many: what the player came with (the pickaxe, the net, the feathers, the bait, the
   * jars, the runes, a finishing item), bar what the run gathers and what its monsters drop. In a fight, the Supplies
   * tab supplies set the withdrawal amounts. The food brought to the run stays its refill plan when only potions are set.
   */
  function kitOf(job) {
    const produced = new Set([...job.produces.values()].flat());
    const loot = job.fighting ? lootIdsOf(job) : new Set();
    const picked = job.fighting ? supplies?.picks(job.player) ?? new Map() : new Map();
    const pickedFood = [...picked.keys()].some((id) => supplies.isFood(id));
    const kit = new Map();
    for (const [id, amount] of job.carried) {
      if (produced.has(id)) continue;
      // Picked up by the player's own hand while the run waited: theirs to bank, never taken for the run's kit.
      if (job.byHand?.has(id) && !scanner.toolIds.has(id) && !supplies?.isSupply?.(id)) continue;
      if (picked.size && supplies.isSupply(id) && (pickedFood || !supplies.isFood(id))) continue;
      if (loot.has(id) && !supplies?.isSupply?.(id) && !scanner.toolIds.has(id)) continue;
      kit.set(id, amount);
    }
    for (const [id, amount] of job.plan.keepItems ?? []) kit.set(id, Math.max(kit.get(id) ?? 0, amount));
    addCombatKit(job, kit);
    for (const [id, amount] of picked) kit.set(id, Math.max(kit.get(id) ?? 0, amount));
    return kit;
  }

  /** A different Slayer camp can need different supplies, or a finisher can change item id as charges are used. */
  function addCombatKit(job, kit) {
    if (!job.fighting || !scanner.combatKit) return;
    const at = job.taskCamp ?? job.home;
    for (const { key } of job.plan.picks) {
      if (!key.startsWith("fight:")) continue;
      for (const [id] of scanner.combatKit(job.player, key, at).items) {
        const held = job.player.getInventory().getAmount(id);
        if (held > (kit.get(id) ?? 0)) kit.set(id, held);
      }
    }
  }

  /** A run's banking set up as it starts at its place: by itself or the player's, dropping when full, and its kit. */
  function kitUp(job, autoSelectFood = false) {
    const { player, plan } = job;
    // A run picked back up: what the player took into their own hands while it waited is theirs. Worked out before the
    // kit is, so the kit never claims it (his 11-13 ask: pause, pick a thing up, resume, and have it banked).
    const held = paused.get(player);
    job.byHand ??= held && samePlan(held.plan, plan) ? handPicked(player, held) : new Set();
    job.fighting = Boolean(job.slayerRun) || plan.picks.some((pick) => pick.key.startsWith("fight:") || pick.key.startsWith("gemcrab:") || Boolean(scanner.kindOf(player, pick.key)?.fight));
    job.autoBank = Boolean(plan.autoBank) && Boolean(supplies);
    job.drop = Boolean(plan.drop) || plan.whenFull === "drop";
    if (autoSelectFood && job.fighting) supplies?.selectCarriedFood?.(player, job.carried);
    job.kit = kitOf(job);
    // A fight with food can start here. The next bank trip tops supplies up to the chosen amounts.
    job.stockUp = shouldStockUp(job);
    job.restockAt = -Infinity;
  }

  /** The kit's items short in the inventory that the bank has some of. */
  const kitShort = (job) => [...(job.kit ?? [])]
    .filter(([id, want]) => job.player.getInventory().getAmount(id) + (job.player.getEquipment?.()?.contains?.(id) ? 1 : 0) < want
      && (maker?.bankCount?.(job.player, id) ?? 0) > 0)
    .map(([id]) => id);
  const shouldStockUp = (job) => job.autoBank && Boolean(job.bank) && !hasCombatFood(job) && kitShort(job).length > 0;
  /** A fight has used up the food its refill plan calls for. */
  const outOfFood = (job) => job.fighting && !hasCombatFood(job)
    && [...(job.kit?.keys() ?? [])].some((id) => supplies?.isFood(id));
  /** Another restocking trip is let go only once something's been gathered since the last (none came of it: blocked). */
  const mayRestock = (job) => Boolean(job.bank) && !job.restocking && job.lastGathered > job.restockAt;
  const shouldRestockFood = (job) => !job.restocking && outOfFood(job)
    && (job.slayerRun || (job.autoBank && Boolean(job.bank)));
  async function restockTrip(job, why) {
    job.stockUp = false;
    job.restocking = true;
    job.restockAt = cycle();
    if (why) message(job.player, `${why}, so you go to the bank for more.`);
    const trouble = await bankTrip(job, job.bank, null, { refillFood: true });
    job.restocking = false;
    return trouble;
  }

  /** A potion drunk when it's wanted (supplies.js): a boost worn off, poison, prayer or run energy low. */
  async function drink(job) {
    const { player } = job;
    if (!supplies) return false;
    job.noDrink ??= new Map();
    const next = supplies.nextDrink(player, { fighting: job.fighting });
    if (!next || (job.noDrink.get(next.id) ?? 0) > cycle()) return false;
    send(job, { type: "inventory_action", slot: next.slot, itemId: next.id, widgetId: INVENTORY_WIDGET, option: "Drink" });
    await sleep(DRINK_TICKS);
    if (player.getInventory().getItems()[next.slot]?.getId?.() === next.id) job.noDrink.set(next.id, cycle() + NO_DRINK_TICKS);
    return true;
  }

  /**
   * Always take (supplies.js): a stack on the floor near the player worth at least their least, theirs to take (their
   * own drop, or one gone public), picked up. False when there's none.
   */
  async function pickValuables(job) {
    const { player } = job;
    if (job.fighting && free(player) === 0) return false;
    const least = supplies?.lootWorth(player) ?? 0;
    const manager = api.getItemOnGroundManager?.();
    if (!least || !manager || cycle() < (job.valuablesAt ?? 0)) return false;
    job.valuablesAt = cycle() + VALUABLE_LOOK_TICKS;
    const here = tileOf(player.getLocation());
    job.passed ??= new WeakSet();
    const roomFor = (item) => free(player) > 0 || (core.ItemDefinition.forId(item.getId())?.isStackable?.() && player.getInventory().getAmount(item.getId()) > 0);
    const ground = (World.getItems?.() ?? []).filter((each) => {
      if (!each || each.isPendingRemoval?.() || job.passed.has(each)) return false;
      const at = tileOf(each.getPosition());
      if (at.z !== here.z || chebyshev(at, here) > VALUABLE_TILES) return false;
      const item = each.getItem();
      if (supplies.worth(item.getId(), item.getAmount()) < least || !roomFor(item)) return false;
      return manager.canInteract ? manager.canInteract(player, each) : manager.canSee?.(player, each);
    }).sort((a, b) => chebyshev(tileOf(a.getPosition()), here) - chebyshev(tileOf(b.getPosition()), here))[0];
    if (!ground) return false;
    const item = ground.getItem();
    show(job, `Picking up ${core.ItemDefinition.forId(item.getId())?.getName?.() ?? "something"}.`);
    const where = ground.getPosition();
    const stack = { id: item.getId(), amount: item.getAmount() };
    send(job, { type: "ground_item_action", itemId: item.getId(), x: where.getX(), y: where.getY(), option: "Take" });
    for (let ticks = 0; ticks < VALUABLE_TICKS && manager.exists?.(ground) !== false && !job.stoppedFlag; ticks++) await sleep(1);
    if (manager.exists?.(ground)) job.passed.add(ground);
    else gain(job, stack.id, stack.amount);
    show(job);
    return true;
  }

  // A click of the player's own takes their character back: the run pauses where it is, with everything it has done
  // kept, and Resume in the panel picks it up again (Luka 11-13: "when I click around on the screen, don't stop the
  // bot, just pause it"). A walk of the bank orb's isn't a run to pause, so that still ends.
  api.onCustomEvent("player:world-input", ({ player, packet }) => {
    if (!jobs.has(player) || ours.has(packet)) return;
    if (jobs.get(player).walking) stop(player, "You stop walking.", { byPlayer: true });
    else pause(player, "You take over: auto-skill is paused. Resume it in the panel.");
  });
  // A success counts for the pick that makes that item (a log that lands just after switching to fishing is
  // still a log), else for the pick being gathered.
  for (const name of SUCCESS_EVENTS) {
    api.onCustomEvent(name, ({ player, itemId, logId, logAmount }) => {
      const job = jobs.get(player);
      if (!job) return;
      const made = Number.isInteger(itemId) ? itemId : logId;
      const pick = job.plan.picks.find((each) => job.produces.get(each.key)?.includes(made))?.key ?? job.current;
      if (!pick) return;
      const amount = logAmount === 0 ? 0 : 1;
      job.counts.set(pick, (job.counts.get(pick) ?? 0) + amount);
      job.total += amount;
      gain(job, made, amount);
      job.lastGathered = cycle();
    });
  }
  // WHAT A MAKE RUN ACTUALLY MADE. tsps fires skills:produced for every product of a craft (smelting, smithing,
  // cooking, fletching, crafting, herblore -- Common.produced and its like) with how many came out. A make run
  // used to count the INPUTS a batch ate instead, which credits an iron ore that failed to refine as a bar: iron
  // fails half the time, so 30 ore is about 15 bars and the panel said "30 made" (Luka 11-14, who read that as
  // the bars going missing). What the game reports is kept here and spent by credit().
  api.onCustomEvent("skills:produced", ({ player, itemId, amount }) => {
    const job = jobs.get(player);
    if (!job || !Number.isInteger(itemId)) return;
    const made = Math.max(0, Math.floor(Number(amount) || 0));
    if (made > 0) job.produced.set(itemId, (job.produced.get(itemId) ?? 0) + made);
  });
  // A kill counts for the fight being fought, and says where its drops are.
  api.onNpcDeath(({ killer, npc, location }) => {
    const job = killer ? jobs.get(killer) : null;
    if (!job || !job.current?.startsWith("fight:")) return;
    job.counts.set(job.current, (job.counts.get(job.current) ?? 0) + 1);
    job.total += 1;
    job.lastGathered = cycle();
    job.kill = location ?? tileOf(npc.getLocation());
    job.killedAt = cycle();
    job.killed = npc;
    if (job.slayerRun && localSlayerTarget(job, { npc })) {
      const definition = npc.getCurrentDefinition?.(killer) ?? core.NpcDefinition?.forId?.(npc.getId());
      job.taskLocalUntil = cycle() + slayerRespawnGrace(definition?.getRespawn?.() ?? job.taskRespawnTicks);
    }
  });
  // A lap counts for the course run.
  api.onCustomEvent("agility:lap", ({ player, course }) => {
    const job = jobs.get(player);
    const key = `run:${course}`;
    if (!job || !job.plan?.picks?.some((pick) => pick.key === key)) return;
    job.counts.set(key, (job.counts.get(key) ?? 0) + 1);
    job.total += 1;
    job.lastGathered = cycle();
  });
  // A piece built counts.
  api.onCustomEvent("construction:furniture-built", ({ player }) => {
    const job = jobs.get(player);
    if (!job?.building || !job.current) return;
    job.counts.set(job.current, (job.counts.get(job.current) ?? 0) + 1);
    job.total += 1;
    job.lastGathered = cycle();
  });
  // A harvest counts what it picked.
  api.onCustomEvent("farming:harvested", ({ player, amount }) => {
    const job = jobs.get(player);
    if (!job?.farming) return;
    const picked = Number.isSafeInteger(amount) && amount > 0 ? amount : 1;
    job.counts.set(job.current, (job.counts.get(job.current) ?? 0) + picked);
    job.total += picked;
    job.lastGathered = cycle();
  });
  // The XP a run earns, by skill, for the run panel: the skills' own event, the one the time bank is paid from.
  const noteExperience = ({ player, skill, experience }) => {
    const job = jobs.get(player);
    if (!job?.xp || !(experience > 0)) return;
    const name = skill?.getName?.() ?? String(skill ?? "");
    if (!name) return;
    job.xp.set(name, (job.xp.get(name) ?? 0) + experience);
  };
  if (typeof api.onExperienceGained === "function") api.onExperienceGained(noteExperience);
  else api.onCustomEvent("skills:experience-gained", noteExperience);
  // A level-up message holds the skill until it's clicked past.
  api.onCustomEvent("level-up:popup-opened", ({ player }) => {
    const job = jobs.get(player);
    if (job) job.levelUp = true;
  });

  const closestCombat = (job) => job.plan.killClosest === true && !job.slayerRun
    && job.plan.picks.length > 0 && job.plan.picks.every((pick) => pick.key.startsWith("fight:"));
  /** One eligible candidate per selected monster kind, read once for this next-target decision. */
  function closestFightTargets(job) {
    const { player } = job;
    const here = tileOf(player.getLocation());
    const attacker = player.getCombat?.()?.getAttacker?.();
    const onMe = (target) => target.npc === attacker || target.npc?.getCombat?.()?.getTarget?.() === player;
    const distance = (target) => chebyshev(target.npc ? tileOf(target.npc.getLocation()) : target, here);
    return new Map(job.plan.picks.map((pick) => {
      const target = scanner.targets(player, pick.key, job.home, settings.scanRadius)
        .filter((each) => onMe(each) || ((job.resting.get(targetKey(each)) ?? 0) <= cycle() && !foughtByOther(each.npc, player)))
        .sort((a, b) => Number(onMe(b)) - Number(onMe(a)) || distance(a) - distance(b))[0];
      return [pick.key, { target, onMe: target ? onMe(target) : false, distance: target ? distance(target) : Infinity }];
    }));
  }
  /** Weighted shares by default; Combat's optional closest mode ranks all selected monster kinds together. */
  const needOrder = (job, nearest = null) => {
    if (nearest) return [...job.plan.picks].sort((a, b) => Number(nearest.get(b.key).onMe) - Number(nearest.get(a.key).onMe)
      || nearest.get(a.key).distance - nearest.get(b.key).distance);
    const weights = job.plan.picks.reduce((sum, pick) => sum + pick.weight, 0);
    const deficit = (pick) => (pick.weight / weights) * (job.total + 1) - (job.counts.get(pick.key) ?? 0);
    return [...job.plan.picks].sort((a, b) => deficit(b) - deficit(a) || b.weight - a.weight);
  };
  const aheadOfShare = (job, key) => {
    if (job.plan.picks.length < 2 || closestCombat(job)) return false;
    const weights = job.plan.picks.reduce((sum, pick) => sum + pick.weight, 0);
    const pick = job.plan.picks.find((each) => each.key === key);
    const share = (pick.weight / weights) * job.total;
    return (job.counts.get(key) ?? 0) - share >= 2 && job.plan.picks.some((each) => each.key !== key && !job.blocked.has(each.key));
  };

  const capitalise = (text) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
  // "a and b"; "a, b, and c", or "a, and b" when a part has its own "and".
  const list = (parts) => (parts.length <= 1 ? parts.join("")
    : parts.length > 2 || parts.some((part) => part.includes(" and ")) ? `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`
      : parts.join(" and "));
  /**
   * What a run is doing, in its own words, with neither where it banks nor how many it's done: "chopping yew trees",
   * "mining copper rocks and tin rocks". The run panel's first line, and the middle of describe()'s sentence.
   */
  const doingOf = (job) => {
    if (job.walking) return `walking ${job.back ? "back " : ""}to ${job.walking}`;
    if (job.slayerCompleted) return "banking your Slayer loot";
    if (job.family === "make") return (job.recipes?.find((each) => each.key === job.current) ?? job.recipes?.[0])?.doing ?? "making things";
    if (job.task && job.plan.picks.length === 0) return `walking to your task's ${job.task.name}`;
    if (job.plan.picks.length === 0) return "auto-skilling";
    return list(job.plan.picks.map((pick) => scanner.kindOf(job.player, pick.key)?.doing ?? pick.label.toLowerCase()));
  };
  /**
   * Where a run is at: the town or place nearest where it started (scan.js names the banks the same way). Out of
   * every town's reach (Varrock's south-east mine is 74 tiles from Varrock), the bank it works from names it
   * instead, as "near". A walk's own line already says where it's going, and a Make run stands at its bank.
   */
  const whereOf = (player, job) => {
    if (job.walking) return "";
    const town = scanner.townNear?.(job.home ?? tileOf(player.getLocation()))?.name ?? null;
    const bankName = (job.bank?.name ?? job.refuge?.name ?? "").replace(/\s+bank$/i, "") || null;
    if (job.family === "make") return job.bank?.label ? `at ${job.bank.label.replace(/ \(.*\)$/, "")}` : "";
    return town ? `at ${town}` : bankName ? `near ${bankName}` : "";
  };
  const describe = (job) => {
    if (job.managed && job.family === "make") return doingOf(job);
    if (job.family === "make") {
      const recipe = job.recipes.find((each) => each.key === job.current) ?? job.recipes[0];
      return `${recipe.doing.charAt(0).toUpperCase()}${recipe.doing.slice(1)}, banking at ${job.bank.label.replace(/ \(.*\)$/, "")}. ${job.total} so far.`;
    }
    if (job.plan.picks.length === 0) return job.text || "Walking to your Slayer task.";
    const doing = doingOf(job);
    const bankName = job.bank ? job.bank.label.replace(/ \(.*\)$/, "") : null;
    const full = job.building ? null : job.drop ? `dropping what you gather when full${bankName ? `, to ${bankName} for supplies` : ""}`
      : bankName ? `banking at ${bankName}${job.autoBank ? " by itself" : ""}` : "stopping when full";
    return `${doing.charAt(0).toUpperCase()}${doing.slice(1)}${full ? `, ${full}` : ""}. ${job.total} so far.`;
  };
  const show = (job, text) => { job.text = text ?? describe(job); };
  const slayerEscape = createSlayerEscape({
    core, travel, cycle, show, stop, send, walkSleep,
    isTaskTarget: (job, npc) => {
      const target = scanner.taskTarget(job.player, npc, taskOptions(job));
      return target?.option === "Attack" && !target.reason;
    },
  });
  const validCompletedSlayer = (job) => job.slayerCompleted === true
    && job.taskRevision === (taskRevisions.get(job.player) ?? 0) && !scanner.slayerTask?.(job.player);
  // A walk to a bank names itself the walk, not auto-skilling.
  const wordsFor = (job, text) => (job.walking ? text.replace(/^You stop auto-skilling\.$/, "You stop walking.") : text);

  /**
   * A bank by the key the player's choice carries, among every bank known rather than the few the window offers.
   * Keys from before a bank was keyed by its own lowest tile still find it: they name one of its booths, and a bank's
   * booths stand within BANK_SAME_TILES of each other.
   */
  function bankByKey(player, key) {
    const [, x, y, z] = /^bank:(-?\d+),(-?\d+),(-?\d+)$/.exec(String(key ?? "")) ?? [];
    const at = x === undefined ? null : { x: Number(x), y: Number(y), z: Number(z) };
    const all = scanner.banks(player, tileOf(player.getLocation()), { radius: Infinity, max: ALL_BANKS });
    return all.find((each) => each.key === key)
      ?? (at ? all.find((each) => each.at.z === at.z && chebyshev(each.at, at) <= BANK_SAME_TILES) : null)
      ?? null;
  }

  /**
   * The bank a plan asks for, from where the player stands now: NEAREST_BANK is whichever is nearest, and one the
   * player picked is that one — by its key, then by where it stands (bankByKey), never quietly swapped for a nearer
   * one. His 11-13 bug: a run that re-homed itself (a rumour's creature, a monster walked to) took the nearest bank
   * from under the pick, which is how a run ended up back at Edgeville.
   */
  function bankFor(player, plan, here) {
    const key = String(plan.whenFull ?? "");
    if (!key.startsWith("bank:")) return null;
    if (key === NEAREST_BANK) return scanner.banks(player, here).find((each) => !each.locked) ?? null;
    return atlasBank(plan) ?? scanner.banks(player, here).find((each) => each.key === key) ?? bankByKey(player, key);
  }
  /** The bank a plan carries from the window's atlas (its key, name and tile), for one outside the loaded regions. */
  function atlasBank(plan) {
    if (plan.bank?.key !== plan.whenFull || !Number.isInteger(plan.bank?.at?.x)) return null;
    const at = { x: plan.bank.at.x, y: plan.bank.at.y, z: plan.bank.at.z };
    return { ...plan.bank, name: String(plan.bank.name ?? "Bank"), label: String(plan.bank.name ?? "Bank"), at,
      booths: plan.bank.booths ?? [], bankers: plan.bank.bankers ?? [] };
  }

  function pickedTaskCamp(player, picks, here) {
    let nearest = null;
    let bestDistance = Infinity;
    for (const { key } of picks) {
      if (!key.startsWith("fight:")) continue;
      for (const target of scanner.targets(player, key, here, settings.scanRadius)) {
        if (!target.npc || !scanner.onTask(player, target.npc, true)) continue;
        const location = target.npc.getLocation?.();
        if (!location) continue;
        const at = { ...tileOf(location), area: target.npc.getPrivateArea?.() ?? here.area };
        const distance = chebyshev(here, at);
        if (distance < bestDistance) {
          nearest = at;
          bestDistance = distance;
        }
      }
    }
    return nearest;
  }

  async function findTaskBank(ctx, camp, avoid, unavailable) {
    const candidates = scanner.banks(ctx.player, camp, { radius: Infinity, max: ALL_BANKS })
      .filter((bank) => !unavailable?.has(bank.key))
      .map((bank) => ({ ...bank.at, area: null, bank }));
    const route = await travel.planNearest(ctx, candidates, BANK_REACH, avoid, camp);
    return route?.destination?.bank ?? null;
  }

  async function taskBankPreview(player, picks, stopped = () => false) {
    const here = taskHome(player);
    const ctx = { player, stopped };
    let camp;
    if (picks.some(({ key }) => key === "slayer:task")) {
      const places = taskPlaces(player, here).filter((place) => !place.reason);
      const route = await travel.planNearest(ctx, places, 1);
      camp = route?.arrive ?? route?.destination;
    } else {
      camp = pickedTaskCamp(player, picks, here);
    }
    return camp && !stopped() ? findTaskBank(ctx, camp) : null;
  }

  function taskCampPreview(player) {
    const places = taskPlaces(player, taskHome(player));
    return places.find((place) => !place.reason) ?? places[0] ?? null;
  }

  async function chooseTaskBank(job, camp) {
    job.taskBankCamp = camp;
    const bank = await findTaskBank(job.ctx, camp, job.taskAvoid, job.unavailableTaskBanks);
    if (job.stoppedFlag) return null;
    job.bank = bank;
    job.refuge = bank;
    return bank;
  }

  function start(player, plan, managed = false) {
    if (jobs.has(player)) return "You're already auto-skilling.";
    pendingSlayerConfirmations.delete(player);
    if (!managed && timeBank && timeBank.balance(player) < 1) return "You have no auto-skill time. Skill by hand to earn it: every XP you gain adds some.";
    if (plan.family === "make") return startMake(player, plan);
    const slayer = plan.slayerTask === true ? { key: "slayer:task" } : plan.picks.find((pick) => pick.key.startsWith("slayer:"));
    if (slayer) return startSlayer(player, plan, slayer, null, managed);
    const rumour = plan.picks.find((pick) => pick.key.startsWith("rumour:"));
    if (rumour) return startRumour(player, plan, rumour);
    if (plan.picks.some((pick) => pick.key === "farm:contract")) return startContract(player);
    const held = paused.get(player);
    const startTile = tileOf(player.getLocation());
    const reasons = plan.picks.map((pick) => {
      const kind = scanner.kindOf(player, pick.key);
      let why = kind ? kind.unavailable(player) : "it's not here any more";
      if (!why && kind?.fight) why = scanner.combatKit?.(player, pick.key, held?.plan === plan ? held.home : startTile)?.reason;
      return why ? `${pick.label}: ${why}.` : null;
    });
    if (reasons.every(Boolean)) return reasons.join(" ");

    let bank = null;
    const banks = scanner.banks(player, startTile);
    if (plan.whenFull.startsWith("bank:") && plan.whenFull !== NEAREST_TASK_BANK) {
      // The bank nearest where it starts, or none (the run then stops when full).
      bank = plan.whenFull === NEAREST_BANK ? banks.find((each) => !each.locked) ?? null
        : atlasBank(plan) ?? banks.find((each) => each.key === plan.whenFull);
      // The bank the player picked, further off than the window's reach or under a key from before banks were keyed
      // by the bank itself (his 11-13 bug): looked for among every bank known, by its key and by where it stands.
      if (!bank && plan.whenFull !== NEAREST_BANK) bank = bankByKey(player, plan.whenFull);
      if (!bank && plan.whenFull !== NEAREST_BANK) return "The selected bank is unavailable. Choose another bank.";
      if (!bank) plan = { ...plan, whenFull: "stop" };
    }
    const resumed = held?.plan === plan ? held.combat : null;
    const carried = resumed?.carried ?? amounts(player);
    if (plan.whenFull === NEAREST_TASK_BANK) bank ??= resumed?.bank ?? null;
    const job = {
      player, plan, bank, managed, home: resumed ? held.home : startTile, carried,
      occupied: typeof plan.occupied === "function" ? plan.occupied : null,
      combatArea: resumed ? resumed.area : player.getPrivateArea?.() ?? null,
      taskBankCamp: resumed?.bankCamp, keep: new Set(settings.keepTools ?? []),
      // Where the player runs to from danger (hurt with no food left, a monster too strong to fight): the run's bank,
      // else the nearest, whatever's chosen for a full inventory.
      refuge: bank ?? banks[0] ?? null,
      food: new Map([...carried].filter(([id]) => Food?.isFoodItem?.(id))),
      counts: new Map(), total: 0, current: null, blocked: new Map(), resting: new Map(), lastGathered: cycle(),
      // What tsps has said this run made since the last count (itemId -> amount), spent by credit().
      produced: new Map(),
      produces: new Map(plan.picks.map((pick) => [pick.key, scanner.kindOf(player, pick.key)?.produces ?? []])),
      levelUp: false, stoppedFlag: false, text: "", wasRunning: false, runClickedAt: -RUN_RETRY_TICKS,
    };
    job.ctx = { player, send: (packet) => send(job, packet), sleep: walkSleep(job), stopped: () => job.stoppedFlag, busy: () => busy(player) };
    // Farming's patches and Construction's house: the run fills and frees the inventory itself.
    job.farming = plan.picks.map((pick) => scanner.kindOf(player, pick.key)).find((kind) => kind?.farm) ?? null;
    job.building = plan.picks.some((pick) => pick.key.startsWith("build:"));
    // Chopping trees: a Forestry event by the tree (a forestry kit carried or worn) is seen to as it comes.
    job.chopping = plan.picks.some((pick) => scanner.kindOf(player, pick.key)?.skill === "Woodcutting");
    job.salvaging = plan.picks.some((pick) => pick.key.startsWith("salvage:"));
    // Drift nets: a full net's catch banked for numulite (no bank down there), or the run ends.
    job.drifting = plan.picks.some((pick) => pick.key.startsWith("drift:"));
    // The Motherlode Mine: a full inventory of pay-dirt goes in the hopper, not the bank (what the sack had no room for
    // stays carried).
    job.motherlode = plan.picks.some((pick) => pick.key.startsWith("mlm:"));
    // A house altar: an inventory full of bones is what's offered.
    job.offering = plan.picks.some((pick) => pick.key.startsWith("altar:"));
    if (job.motherlode) {
      for (const id of [core.ItemIdentifiers?.PAY_DIRT, core.ItemIdentifiers?.HAMMER]) {
        if (Number.isInteger(id)) job.keep.add(id);
      }
    }
    const task = scanner.slayerTask?.(player);
    if (task && plan.picks.some((pick) => pick.key.startsWith("fight:") && scanner.targets(player, pick.key, job.home, settings.scanRadius).some((each) => each.npc && scanner.onTask(player, each.npc)))) {
      job.task = task;
      job.taskRevision = taskRevisions.get(player) ?? 0;
    }
    kitUp(job, !managed && !resumed && !plan.foodConfigured);
    const here = taskHome(player);
    const autoCamp = plan.whenFull === NEAREST_TASK_BANK && !job.bank && task
      ? pickedTaskCamp(player, plan.picks, here) ?? here : null;
    show(job, autoCamp ? "Finding the closest bank to your Slayer targets." : null);
    begin(player, job);
    onChange(player, true);
    const time = timeBank?.enabled ? ` You have ${timeBank.describe(timeBank.balance(player))} of auto-skill time.` : "";
    const doing = autoCamp ? job.text : describe(job).replace(/ \d+ so far\.$/, "");
    message(player, `You start auto-skilling. ${doing}${time} Click anywhere to stop.`);
    verbose(`${player.getUsername()} starts: ${plan.picks.map((pick) => `${pick.key} x${pick.weight}`).join(", ")}; when full ${plan.whenFull}`);
    runGathering(job, autoCamp).catch((error) => {
      console.warn(`[tsps-autoskill] run failed for ${player.getUsername()}: ${error?.stack ?? error}`);
      if (!job.stoppedFlag) stop(player, "You stop auto-skilling.");
    });
    return null;
  }

  /** Runs a bot's selected normal interaction or one native recipe batch. Its planner owns banking and the next job. */
  function startManaged(player, request) {
    if (player?.isPlayerBot?.() !== true || jobs.has(player)) return "That bot is already working.";
    managedOutcomes.delete(player);
    if (request.key === "slayer:task") return start(player, { picks: [{ key: request.key, label: "Slayer task", weight: 100 }], whenFull: "stop" }, true);
    if (!request.recipe) {
      const rows = scanner.scan(player).rows;
      const matching = rows.filter((entry) => entry.key === request.key ||
        (request.prefix && entry.key.startsWith(request.prefix) && (!request.label || entry.label.toLowerCase().includes(request.label))));
      const row = matching.find((entry) => entry.available);
      if (!row) return matching.find((entry) => entry.reason)?.reason ?? "No eligible target within reach.";
      // A caller that knows where its bots stand (Living World) has them spread round targets, as players do.
      return start(player, { picks: [{ key: row.key, label: row.label, weight: 100 }], whenFull: "stop",
        ...(typeof request.occupied === "function" ? { occupied: request.occupied } : {}) }, true);
    }
    const recipe = maker?.recipeOf(request.recipe, player);
    if (!recipe || !maker.hasSet(player, recipe)) return "The bot is missing the recipe or supplies.";
    if (recipe.skillEnum && player.getSkillManager().getCurrentLevel(recipe.skillEnum) < recipe.level) return "The bot hasn't reached that level.";
    const plan = { picks: [{ key: recipe.key, label: recipe.label, weight: 100 }], family: "make", whenFull: "stop" };
    const job = { player, plan, family: "make", managed: true, recipes: [recipe], current: recipe.key, home: tileOf(player.getLocation()),
      total: 0, counts: new Map(), produced: new Map(), fruitless: 0, levelUp: false, stoppedFlag: false, text: "" };
    job.ctx = { player, send: (packet) => send(job, packet), sleep, stopped: () => job.stoppedFlag, busy: () => busy(player) };
    show(job);
    begin(player, job);
    (async () => {
      const first = await makeBatch(job, recipe);
      // Watchdog (2026-11-26): a batch that made nothing is tried once more away from a station too (item on item).
      if (first !== "ok" || job.stoppedFlag || job.fruitless === 0) return first;
      return makeBatch(job, recipe);
    })().then((result) => {
      if (result === "ok" && job.fruitless >= 2 && recipe.station) {
        // Watchdog (2026-11-26 16:55): which station, from where, and what the make menu did, to find the cause (44 in
        // two hours: bronze bars, shrimps, wool).
        const used = job.lastStation;
        const at = tileOf(player.getLocation());
        result = `The selected station produced nothing. (station ${used ? `${used.id} at ${used.x},${used.y},${used.z}` : "?"}; bot at ${at.x},${at.y},${at.z}; menu: ${job.lastAnswer ?? "not asked"})`;
      }
      // Watchdog (2026-11-26): a bot's batch that made nothing ended with no reason ("the job ended with no XP", 100 an
      // hour); it now says what the make menu did.
      else if (result === "ok" && job.fruitless >= 1 && job.total === 0) result = `Made nothing (menu: ${job.lastAnswer ?? "not asked"}).`;
      if (jobs.get(player) === job) stop(player, result === "ok" || result === "stopped" ? null : result);
    }).catch((error) => {
      if (jobs.get(player) === job) stop(player, error?.message ?? String(error));
    });
    return null;
  }

  async function runGathering(job, autoCamp) {
    const { player, plan } = job;
    if (autoCamp) {
      await chooseTaskBank(job, autoCamp);
      if (job.stoppedFlag) return;
      job.stockUp = shouldStockUp(job);
    }
    const bank = job.bank;
    recent?.record(player, {
      ...plan,
      whenFull: plan.whenFull === NEAREST_TASK_BANK ? plan.whenFull : bank?.key ?? plan.whenFull,
      bank: bank ? { key: bank.key, name: bank.name, at: bank.at } : null,
    }, job.home);
    show(job);
    // Server custom (kofi, 2026-11-24): a house tablet carried at Start, the run begins with a bank trip to the Grand
    // Exchange through the house, then back here (by teleport when that's quicker).
    const justBanked = (cycle() - (tripBanked.get(player) ?? -Infinity)) < 200;
    tripBanked.delete(player);
    if (!job.managed && bank && !justBanked && geBankFor(job, null)) {
      const trouble = await bankTrip(job, bank, null);
      if (job.stoppedFlag) return;
      if (trouble) return stop(player, trouble);
    }
    await run(job);
  }

  /** Ends the player's run, saying `why` (none: nothing said). `byPlayer`: their own doing (a click, Stop), so no
   *  desktop notification; any other end sends one, with the run's own reason. */
  function stop(player, why, { byPlayer = false } = {}) {
    pendingSlayerConfirmations.delete(player);
    const job = jobs.get(player);
    // Stopping a paused run is the panel's X: there's no run going on, only the pause to let go of.
    if (!job) {
      if (paused.delete(player) && why) message(player, why);
      return;
    }
    // A walk ending isn't a run ending: a pause waiting behind it (the walk back a Resume started) is kept, so the
    // player can resume again from where they are.
    if (!job.walking) paused.delete(player);
    job.stoppedFlag = true;
    if (job.reservedTarget) {
      releaseTarget(job);
      api.emitCustomEvent("player:interaction-cleared", { player });
    }
    jobs.delete(player);
    // Server custom (kofi, 2026-11-26): how it ended, for Full auto-skill (fullauto.js): the player's own stop ends its session.
    onChange(player, false, job, { why, byPlayer });
    if (why && job.managed) managedOutcomes.set(player, why);
    else if (why) message(player, wordsFor(job, why));
    if (why && !byPlayer && !job.managed) {
      const text = plainWords(wordsFor(job, why)) || "It stopped.";
      if (job.walking) notifier.notify(player, "stopped", /^You've reached /.test(why) ? `Arrived at ${job.walking}` : `Walk to ${job.walking} stopped`, text);
      else notifier.notify(player, "stopped", `${runTitle(job)} stopped`, `${text}${job.total > 0 && !/ made\.$/.test(text) ? ` ${job.total} done.` : ""}`);
    }
    verbose(`${player.getUsername()} stops (${job.total} gathered)${why ? `: ${why}` : ""}`);
  }

  /**
   * Pauses the player's run: it stops sending clicks at once, so they have their character back on the tick they
   * clicked, but what it has done is kept (`paused`) and the panel stays up saying so. The clock and the rates stop
   * with it, since the run isn't running. A pause is always the player's own doing, so it never notifies the desktop.
   * Answers whether there was a run to pause.
   */
  function pause(player, why) {
    const job = jobs.get(player);
    if (!job) return false;
    if (job.walking) {
      // The walk back a Resume started: stopping it hands the player their character back and leaves the run paused
      // where it was, so Resume still picks it up. A walk of the banks window's own isn't a run, and still ends.
      if (!paused.has(player)) return false;
      stop(player, why ?? null, { byPlayer: true });
      return true;
    }
    job.stoppedFlag = true;
    jobs.delete(player);
    paused.set(player, {
      plan: job.plan, home: job.home, tally: tallyOf(job), task: job.task, taskRevision: job.taskRevision,
      slayerCompleted: job.slayerCompleted === true,
      slayerBankNoting: job.slayerBankNoting,
      slayerAvoid: job.taskAvoid ? [...job.taskAvoid] : undefined,
      combat: job.fighting || job.slayerRun ? {
        carried: job.carried, kit: job.kit, area: job.home.area ?? job.combatArea ?? null,
        bank: job.bank, bankCamp: job.taskBankCamp,
      } : null,
      slayerCamp: job.taskCamp ? {
        at: job.taskCamp, localUntil: job.taskLocalUntil, respawnTicks: job.taskRespawnTicks,
        visited: [...job.taskVisited], resting: [...job.resting],
      } : null,
      // What to say it was doing, and what to call where it was, while it waits.
      doing: capitalise(doingOf(job)), where: whereOf(player, job),
    });
    onChange(player, false, job);
    if (why) message(player, why);
    verbose(`${player.getUsername()} pauses (${job.total} gathered)`);
    return true;
  }

  // ---- Server custom (kofi, 2026-11-26): the gathering tools' special attacks ----
  // Lumber Up (dragon, infernal, crystal and 3rd age axes), Rock Knocker (the pickaxes) and Fishstabber (the harpoons)
  // each add 3 to the skill for the whole bar. A run that chops, mines or fishes wields the one the player carries (the
  // weapon it replaces is kept, never banked or dropped) and uses the special whenever the bar is full. The game's own
  // wield and special checks decide (Attack to wield it, the bar, a duel): this only clicks. Players only.
  const SPECIAL_TOOLS = { dragon_axe: "Woodcutting", dragon_pickaxe: "Mining", dragon_harpoon: "Fishing" };
  const SPECIAL_WIELD_RETRY_TICKS = 500;
  const SPECIAL_AGAIN_TICKS = 10;
  const specialSkillOf = (id) => {
    if (!Number.isInteger(id) || id < 0) return null;
    const special = core.CombatSpecial?.getForWeaponId?.(id);
    return special?.getTraits?.()?.skipAttack === true ? SPECIAL_TOOLS[special.getId?.()] ?? null : null;
  };
  async function toolSpecial(job) {
    const { player } = job;
    if (job.managed || job.walking || job.fighting || job.slayerRun || job.family === "make" || player.isPlayerBot?.() === true) return false;
    if (!core.CombatSpecial?.activate || !Number.isInteger(core.Equipment?.WEAPON_SLOT)) return false;
    job.specialSkills ??= new Set(job.plan.picks.map((pick) => scanner.kindOf(player, pick.key)?.skill)
      .filter((skill) => Object.values(SPECIAL_TOOLS).includes(skill)));
    if (!job.specialSkills.size) return false;
    const wornId = () => player.getEquipment().get(core.Equipment.WEAPON_SLOT)?.getId?.() ?? -1;
    const worn = wornId();
    if (!job.specialSkills.has(specialSkillOf(worn))) {
      if (cycle() - (job.specialWieldAt ?? -Infinity) < SPECIAL_WIELD_RETRY_TICKS) return false;
      const items = player.getInventory().getItems();
      const slot = items.findIndex((item) => item && item.getAmount() > 0 && job.specialSkills.has(specialSkillOf(item.getId())));
      if (slot < 0) return false;
      job.specialWieldAt = cycle();
      const id = items[slot].getId();
      // What comes off for it stays the player's: never banked by the run, never dropped.
      if (worn >= 0) job.keep?.add(worn);
      const option = (core.CacheDefinitions?.getItem?.(id)?.inventoryActions ?? [])
        .find((action) => /^(wield|wear|equip)$/i.test(String(action ?? ""))) ?? "Wield";
      send(job, { type: "inventory_action", slot, itemId: id, widgetId: INVENTORY_WIDGET, option });
      await sleep(2);
      if (job.stoppedFlag) return true;
      if (wornId() === id) message(player, `Auto-skill wields your ${core.ItemDefinition.forId(id)?.getName?.()?.toLowerCase() ?? "tool"} to use its special attack.`);
      return true;
    }
    if ((player.getSpecialPercentage?.() ?? 0) < 100) return false;
    if (cycle() - (job.specialAt ?? -Infinity) < SPECIAL_AGAIN_TICKS) return false;
    if (player.getCombat?.()?.getAttacker?.()) return false;
    job.specialAt = cycle();
    try { core.CombatSpecial.activate(player); } catch (error) { verbose(`special failed: ${error?.message ?? error}`); return false; }
    await sleep(1);
    return true;
  }

  // ---- Server custom (kofi, 2026-11-26): buying what an activity needs at the Grand Exchange (fullauto.js) ----
  // The player walks to the Grand Exchange (teleporting closer as any long walk does), takes the coins out of the bank
  // there when the pack is short, and pays the guide price; what's bought lands in the bank, as the progressive bots'
  // shopping does, and `then` starts the trip that takes it out. Nothing is paid unless everything fits. Players only.
  const BUY_REACH = 8;
  const BUY_TICKS = 6;
  const BUY_LOG = require("node:path").join(__dirname, "..", "..", "..", "logs", "autoskill-ge-buys.log");
  function buyTrip(player, { items, cost, label, then = null }) {
    if (player?.isPlayerBot?.() === true) return "Bots shop with their own code.";
    if (!travel.available()) return "Walking there needs the route planner, and this server has none.";
    if (!Array.isArray(items) || !items.length || !Number.isSafeInteger(cost) || cost < 0) return "There's nothing to buy.";
    const coins = core.ItemIdentifiers?.COINS ?? 995;
    const owned = player.getInventory().getAmount(coins) + (maker?.bankCount?.(player, coins) ?? 0);
    const said = (amount) => Math.round(amount).toLocaleString("en-GB");
    if (owned < cost) return `You need ${said(cost)} coins to buy ${label}, and have ${said(owned)}.`;
    if (jobs.has(player)) stop(player, "You stop auto-skilling.", { byPlayer: true });
    const name = "the Grand Exchange";
    const job = {
      player, plan: { picks: [], whenFull: "stop" }, walking: name, back: true, stoppedFlag: false, managed: false,
      text: `Walking to ${name} to buy ${label}.`,
      counts: new Map(), total: 0, blocked: new Map(), resting: new Map(), lastGathered: cycle(), levelUp: false, produced: new Map(),
      wasRunning: false, runClickedAt: -RUN_RETRY_TICKS,
      kit: new Map(), keep: new Set([coins]), byHand: new Set(), carried: amounts(player),
    };
    job.ctx = { player, send: (packet) => send(job, packet), sleep: walkSleep(job), stopped: () => job.stoppedFlag, busy: () => busy(player) };
    begin(player, job);
    onChange(player, true, job);
    message(player, `You set off for ${name} to buy ${label} (${said(cost)} coins). Click anywhere to stop.`);
    (async () => {
      const went = await travel.walk(job.ctx, GE_TILE, BUY_REACH, { far: true });
      if (job.stoppedFlag) return;
      if (went !== "arrived") { stop(player, `You stop walking: ${went.charAt(0).toLowerCase()}${went.slice(1)}`); return; }
      const short = cost - player.getInventory().getAmount(coins);
      if (short > 0) {
        const bank = scanner.banks(player, GE_TILE, { radius: 20, max: 4 }).find((each) => !each.locked);
        if (!bank) { stop(player, "You stop: there's no bank to take your coins from at the Grand Exchange."); return; }
        const opened = await openBank(job, bank);
        if (job.stoppedFlag || opened === "stopped") return;
        if (opened) { stop(player, opened); return; }
        // A full pack with no coins in it has nowhere to put them: one kind goes in first.
        if (free(player) < 1 && player.getInventory().getAmount(coins) < 1) {
          const slot = player.getInventory().getItems().findIndex((item) => item && item.getAmount() > 0);
          if (slot >= 0) {
            send(job, {
              type: "widget_action", widgetId: (Bank.SIDE_INTERFACE_ID << 16) | Bank.SIDE_ITEMS_CHILD, groupId: Bank.SIDE_INTERFACE_ID,
              childId: Bank.SIDE_ITEMS_CHILD, slot, itemId: player.getInventory().getItems()[slot].getId(), buttonNum: 1, option: "Deposit-All",
            });
            await sleep(2);
            if (job.stoppedFlag) return;
          }
        }
        await withdrawBankItem(job, coins, short);
        if (job.stoppedFlag) return;
        send(job, { type: "interface_close" });
        await sleep(1);
        if (job.stoppedFlag) return;
      }
      show(job, `Buying ${label}.`);
      await sleep(BUY_TICKS);
      if (job.stoppedFlag) return;
      if (player.getInventory().getAmount(coins) < cost) { stop(player, `You stop: you couldn't take out the ${said(cost)} coins for ${label}.`); return; }
      // Onto copies first, so a bank with no room takes nothing and nothing is paid.
      const staged = new Map();
      for (const { id, amount } of items) {
        const destination = player.getBank(Bank.getTabForItem(player, id));
        let copy = staged.get(destination);
        if (!copy) {
          copy = new Bank(player);
          copy.setItems(destination.getCopiedItems());
          staged.set(destination, copy);
        }
        const had = copy.getAmount(id);
        copy.add(new core.Item(id, amount), false);
        if (copy.getAmount(id) !== had + amount) { stop(player, `You stop: your bank has no room for ${label}.`); return; }
      }
      player.getInventory().delete(coins, cost);
      for (const [destination, copy] of staged) destination.setItems(copy.getItems());
      try {
        require("node:fs").appendFileSync(BUY_LOG, `${new Date().toISOString()} ${player.getUsername?.()} paid ${cost} for ${JSON.stringify(items)}\n`);
      } catch { /* logging only */ }
      message(player, `You buy ${label} at the Grand Exchange for ${said(cost)} coins. It's in your bank.`);
      stop(player, null);
      try { then?.(); } catch (error) { console.warn(`[tsps-autoskill] after buying for ${player.getUsername()}: ${error?.stack ?? error}`); }
    })().catch((error) => {
      console.warn(`[tsps-autoskill] buy trip failed for ${player.getUsername()}: ${error?.stack ?? error}`);
      stop(player, "You stop.");
    });
    return null;
  }

  /** Whether the player has a run waiting to be resumed. */
  const isPaused = (player) => paused.has(player);

  /** The panel's close box: whatever is going on ends, and a pause waiting behind it is let go of too. */
  function cancel(player, why) {
    const had = jobs.has(player) || paused.has(player) || pendingSlayerConfirmations.has(player);
    paused.delete(player);
    stop(player, had ? why : null, { byPlayer: true });
    return had;
  }

  /**
   * Resume nearby combat from the current tile. A Slayer task restores its camp and route permissions in startSlayer.
   * Other runs walk back to their original work area if the player moved away.
   */
  function resume(player) {
    const held = paused.get(player);
    if (!held) return "There's nothing to resume.";
    if (jobs.has(player)) return "You're already auto-skilling.";
    if (held.slayerCompleted) return resumeSlayerBank(player, held);
    if (held.task && (held.taskRevision !== (taskRevisions.get(player) ?? 0) || !sameTask(held.task, scanner.slayerTask(player))))
      return "Your Slayer assignment changed. Start a new run for the current task.";
    if (held.plan.slayerTask) return start(player, held.plan);
    const here = taskHome(player);
    const reach = held.combat ? homeReach() : RESUME_REACH;
    const back = (held.combat && held.combat.area !== here.area)
      || (Object.hasOwn(held.home, "area") && held.home.area !== here.area)
      || here.z !== held.home.z || underground(here) !== underground(held.home)
      || chebyshev(above(here), above(held.home)) > reach;
    if (!back) return start(player, held.plan);
    // Away from it (banked, died, wandered off): walked back, and the run starts there with its tally still on it.
    const refused = walkTo(player, { name: `where you were ${held.doing.charAt(0).toLowerCase()}${held.doing.slice(1)}`, at: held.home }, { then: held.plan });
    if (!refused) message(player, "Auto-skill is on its way back to carry on.");
    return refused;
  }

  /**
   * Walks the player to `place` ({ name or label, at }: a bank, from the bank orb's Go to, banks.js): the travel
   * planner's route, with their own clicks, as a run of its own, so any click of theirs stops it. What they were doing
   * stops first. Free: no auto-skill time needed or spent. With `then` (a plan), it's a walk back to where they were
   * at something (the window's recent runs): there, that plan starts. Answers why not, or null once they're off.
   */
  function walkTo(player, place, { then = null, managed = false, reach = null } = {}) {
    if (!travel.available()) return "Walking there needs the route planner, and this server has none.";
    const name = place.name ?? place.label;
    if (jobs.has(player)) stop(player, "You stop auto-skilling.", { byPlayer: true });
    if (managed) managedOutcomes.delete(player);
    const job = {
      player, plan: { picks: [], whenFull: "stop" }, walking: name, back: Boolean(then), stoppedFlag: false, managed,
      text: then ? `Walking back to ${name}.` : `Walking to ${name}.`,
      counts: new Map(), total: 0, blocked: new Map(), resting: new Map(), lastGathered: cycle(), levelUp: false, produced: new Map(),
      wasRunning: false, runClickedAt: -RUN_RETRY_TICKS,
    };
    job.ctx = { player, send: (packet) => send(job, packet), sleep: walkSleep(job), stopped: () => job.stoppedFlag, busy: () => busy(player) };
    begin(player, job);
    onChange(player, true, job);
    message(player, `You walk ${then ? "back " : ""}to ${name}. Click anywhere to stop.`);
    verbose(`${player.getUsername()} walks ${then ? "back " : ""}to ${name} (${place.at.x},${place.at.y},${place.at.z})`);
    travel.walk(job.ctx, place.at, Number.isInteger(reach) ? reach : then ? BACK_REACH : BANK_REACH, { far: true }).then((went) => {
      if (job.stoppedFlag) return;
      if (went === "arrived" && then) {
        // Back where they were: the walk ends and the run starts, as the window's Start would.
        stop(player, null);
        const refused = start(player, then);
        if (refused) message(player, `You're back, but auto-skilling can't start: ${refused.charAt(0).toLowerCase()}${refused.slice(1)}`);
        return;
      }
      stop(player, went === "arrived" ? `You've reached ${name}.` : `You stop walking: ${went.charAt(0).toLowerCase()}${went.slice(1)}`);
    }).catch((error) => {
      console.warn(`[tsps-autoskill] walk failed for ${player.getUsername()}: ${error?.stack ?? error}`);
      stop(player, "You stop walking.");
    });
    return null;
  }

  /**
   * A trip planned in the window (atlas.js tripFor): first the bank on the way, when anything is to be banked or taken
   * out -- what isn't needed goes in (bankByItself, with the trip's tools and food as its kit), the tools and food come
   * out -- then the walk to the place, and there the run starts with its own bank, as Start would have started it.
   * A minigame not yet automated ("travel") stops at its door.
   */
  function startTrip(player, trip) {
    if (!travel.available()) return "Walking there needs the route planner, and this server has none.";
    if (jobs.has(player)) stop(player, "You stop auto-skilling.", { byPlayer: true });
    if (trip.managed === true) managedOutcomes.delete(player);
    // Server custom (kofi, 2026-11-24): the Gemstone Crab's trip goes to the nearest of its three mines; the run crawls
    // through that mine's cave to wherever the crab is (gemCrabStep).
    const crabPick = (trip.plan?.picks ?? []).find((pick) => String(pick.key).startsWith("gemcrab:"));
    const crabMines = crabPick ? scanner.kindOf(player, crabPick.key)?.gemcrab?.spots?.() ?? [] : [];
    if (crabMines.length) {
      const [x, y] = gemCrabMineFor(tileOf(player.getLocation()), crabMines).exit;
      trip.place = { ...trip.place, x, y, z: 0 };
    }
    const name = trip.place.name;
    const coins = core.ItemIdentifiers?.COINS;
    const job = {
      player, plan: { picks: [], whenFull: "stop", bank: trip.prepBank, fallbackBanks: trip.plan.fallbackBanks }, walking: name, back: true, stoppedFlag: false,
      // Server custom (kofi, 2026-11-23): a progressive bot's trip (main.js startBotTrip), queried and stopped by its brain.
      managed: trip.managed === true,
      // Server custom (kofi, 2026-11-26): a player's trip to another kind of job banks the last one's tools and bait too
      // (atlas.js tripFor: "changing from fishing to agility left my rod and worms in my inventory").
      clearTools: trip.clearTools === true,
      // Where the trip ends: the Grand Exchange through the house is weighed against the way on to there (geBankFor).
      tripPlace: trip.place,
      text: trip.prepBank ? `Getting ready for ${name}.` : `Walking to ${name}.`,
      counts: new Map(), total: 0, blocked: new Map(), resting: new Map(), lastGathered: cycle(), levelUp: false, produced: new Map(),
      wasRunning: false, runClickedAt: -RUN_RETRY_TICKS,
      kit: new Map((trip.withdraw ?? []).map(([id, amount]) => [id, amount])),
      keep: new Set([...(trip.keep ?? []), ...(Number.isInteger(coins) ? [coins] : [])]), byHand: new Set(), carried: amounts(player),
    };
    job.ctx = { player, send: (packet) => send(job, packet), sleep: walkSleep(job), stopped: () => job.stoppedFlag, busy: () => busy(player) };
    if (crabMines.length) job.ctx.quetzalSite = GEM_CRAB_QUETZAL_SITE;
    begin(player, job);
    onChange(player, true, job);
    message(player, `You set off for ${name}. Click anywhere to stop.`);
    verbose(`${player.getUsername()} sets off for ${name} (${trip.place.x},${trip.place.y},${trip.place.z})`);
    (async () => {
      // Server custom (kofi, 2026-11-24): a house tablet carried, the trip starts at the Grand Exchange bank (through
      // the house), even when there was nothing to bank: empty the pack, take what's needed, then off.
      // Server custom (kofi, 2026-11-24): no house tablet in the pack but some in the bank, and a long way to go: the
      // nearest bank first, for 5 of them, then off by the house. None in the bank: straight off on foot.
      const tabletBank = trip.prepBank || trip.managed === true ? null : houseTabletBankFor(job, trip.place);
      const prepBank = trip.prepBank ?? (trip.managed === true ? null : tabletBank ?? geBankFor(job, null));
      if (prepBank) {
        if (tabletBank) show(job, `Getting house tablets from ${tabletBank.name ?? tabletBank.label.replace(/ \(.*\)$/, "")}.`);
        const opened = await openBank(job, prepBank);
        if (job.stoppedFlag || opened === "stopped") return;
        if (opened) { stop(player, opened); return; }
        await takeHouseTablets(job);
        if (job.stoppedFlag) return;
        const trouble = await bankByItself(job);
        if (job.stoppedFlag) return;
        if (trouble) { stop(player, trouble); return; }
        const short = [...job.kit].filter(([id]) => player.getInventory().getAmount(id) < 1 && !player.getEquipment?.()?.contains?.(id));
        if (short.length) {
          stop(player, `You stop: your bank had no ${core.ItemDefinition.forId(short[0][0])?.getName?.()?.toLowerCase() ?? "tool"} after all.`);
          return;
        }
      }
      job.text = `Walking to ${name}.`;
      show(job);
      const went = await travel.walk(job.ctx, trip.place, BACK_REACH, { far: true });
      if (job.stoppedFlag) return;
      if (went !== "arrived") { stop(player, `You stop walking: ${went.charAt(0).toLowerCase()}${went.slice(1)}`); return; }
      stop(player, null);
      if (trip.plan.family === "travel") { message(player, `You've reached ${name}.`); return; }
      if (prepBank) tripBanked.set(player, cycle());
      const refused = start(player, trip.plan, trip.managed === true);
      if (refused && trip.managed === true) managedOutcomes.set(player, refused);
      if (refused) message(player, `You're at ${name}, but auto-skilling can't start: ${refused.charAt(0).toLowerCase()}${refused.slice(1)}`);
    })().catch((error) => {
      console.warn(`[tsps-autoskill] trip failed for ${player.getUsername()}: ${error?.stack ?? error}`);
      stop(player, "You stop.");
    });
    return null;
  }

  async function run(job) {
    const { player } = job;
    while (!job.stoppedFlag) {
      const underThreat = slayerEscape.threats(job).length > 0;
      if (underThreat && await slayerEscape.evade(job)) continue;
      if (hungry(player) && await eat(job)) continue;
      // A potion wanted (a boost worn off, poison, prayer low), from what's carried.
      if (!dialogueOpen(player) && !job.levelUp && await drink(job)) continue;
      // Messages clicked past (a level-up's) before anything else.
      if (dialogueOpen(player) || job.levelUp || levelUpOpen(player)) {
        job.levelUp = false;
        if (!(await clickPastDialogue(job))) return stop(player, "You stop auto-skilling: a message needs you.");
        continue;
      }
      if (underThreat) { await sleep(1); continue; } // Wait out movement locks before attempting the escape.
      if (job.task && taskDone(job)) return finishSlayer(job);
      // Hurt with no food left: seek the bank before taking on another monster.
      if (hurtWithoutFood(player)) {
        const trouble = await retreat(job, "You're hurt, with no food left");
        if (trouble) return stop(player, trouble);
        continue;
      }
      if (shouldRestockFood(job) && !(player.getInterfaceId?.() > 0)) {
        const trouble = await restockTrip(job, "You've eaten all your food");
        if (trouble) return stop(player, trouble);
        continue;
      }
      // A monster attacking the player fought off, as auto-retaliate would: before a walk to the bank when full (it
      // follows, hitting a back turned to it) and while a window's open (the click on it closes it, as any click on the
      // world does). Hunter's actions don't go on while anything is attacking you either (an Ammonite Crab on Fossil
      // Island's beach).
      // A kill's drop not yet picked up (one died while another was being fought): picked up, and its bones buried,
      // before the next one's fought, with it still hitting (Luka 11-21: "he doesn't pick up the previous killed
      // enemy's loot before re-attacking the new enemy, e.g. bury bones").
      if (job.kill && job.current?.startsWith("fight:") && !job.stoppedFlag) {
        await loot(job);
        continue;
      }
      const attacker = attackerOf(job);
      // Only what has come to the player, or what this run is here to fight anyway (worthTurningOn).
      if (attacker && worthTurningOn({
        attacker: tileOf(attacker.getLocation()), player: tileOf(player.getLocation()),
        ours: Boolean(fightPickOf(job, attacker)),
      })) {
        const trouble = await fightOff(job, attacker);
        if (trouble) return stop(player, trouble);
        continue;
      }
      if (job.rumour && (scanner.rumourOf(player)?.found ?? true)) {
        return stop(player, "You stop auto-skilling: you've found your rumour's rare part. Take it back to the Hunter Guild.");
      }
      // Waits while the player has a window open (this one, to see how it's going).
      if (player.getInterfaceId?.() > 0) { await sleep(1); continue; }
      // Recheck startup supplies after any eating, dialogue, or manual pickup.
      if (job.stockUp) {
        job.stockUp = false;
        if (shouldStockUp(job)) {
          const trouble = await restockTrip(job, null);
          if (trouble) return stop(player, trouble);
          continue;
        }
      }
      // Always take: anything worth the player's least lying near (a rare drop, someone's left behind).
      if (await pickValuables(job)) continue;
      // A Forestry event by the tree with something for the woodcutter (before the bank: a beehive takes the logs).
      const forestryEvent = forestryCalls(job);
      if (forestryEvent) {
        await forestryStep(job, forestryEvent);
        continue;
      }
      if (needsBankSpace(job) && !job.farming && !job.building && !job.salvaging && !job.drifting && !job.motherlode && !job.offering) {
        const trouble = await whenFull(job);
        if (trouble) return stop(player, trouble);
        continue;
      }
      // Server custom (kofi, 2026-11-26): a dragon, infernal, crystal or 3rd age axe, pickaxe or harpoon is wielded and its
      // special attack used whenever the bar is full (toolSpecial). Players only.
      if (!job.managed && await toolSpecial(job)) continue;
      if (await gatherNext(job)) job.crowdedSince = null;
      else {
        if (job.stoppedFlag) return;
        // A Living World run whose every spot is taken (crowdAround) doesn't stand about waiting: the bot moves on.
        if (job.occupied && !job.slayerRun && cycle() - (job.crowdedSince ??= cycle()) > CROWDED_WAIT_TICKS) {
          return stop(player, "You stop auto-skilling: every spot here is taken.");
        }
        if (job.slayerRun && taskDone(job)) return finishSlayer(job);
        const reasons = job.plan.picks.map((pick) => job.blocked.get(pick.key)).filter(Boolean);
        if (reasons.length === job.plan.picks.length) return stop(player, `You stop auto-skilling: ${reasons[0].charAt(0).toLowerCase()}${reasons[0].slice(1)}.`);
        if (cycle() - job.lastGathered > NOTHING_TICKS) {
          if (job.slayerRun) {
            const places = taskPlaces(player, tileOf(player.getLocation()), taskOptions(job)).filter((place) =>
              !job.taskVisited.has(taskPlaceKey(place)) && (place.area !== (player.getPrivateArea?.() ?? null)
                || place.z !== job.home.z || chebyshev(place, job.home) > homeReach()));
            const target = await locateSlayer(job, places);
            if (job.stoppedFlag) return;
            if (taskDone(job)) return finishSlayer(job);
            if (target) {
              selectSlayerTarget(job, target);
              await settleSlayerCamp(job, target);
              job.lastGathered = cycle();
              continue;
            }
          }
          return stop(player, job.slayerRun ? "You stop auto-skilling: no reachable task monsters are available now."
            : "You stop auto-skilling: there's nothing left to gather here.");
        }
        // Nothing standing now: waited out where the player is, which is beside the rock or tree they last took
        // and so where the next one comes back. Only a player who has left the area the run works in walks back.
        if (chebyshev(tileOf(player.getLocation()), job.home) > homeReach()) {
          const back = await travel.walk(job.ctx, job.home, 1);
          if (back !== "arrived" && back !== "stopped") return stop(player, `You stop auto-skilling: ${back.charAt(0).toLowerCase()}${back.slice(1)}`);
        } else {
          await sleep(2);
        }
      }
    }
  }

  // ---- Forestry's events (forestry.js): each event's clicks, one after another, while it has something for them ----
  const forestryMemory = (job, event) => {
    job.forestry ??= new WeakMap();
    if (!job.forestry.has(event)) job.forestry.set(event, {});
    return job.forestry.get(event);
  };
  /** The Forestry event by a woodcutter's tree with something for them to do now, or null. */
  function forestryCalls(job) {
    if (!job.chopping || !forestry.loaded()) return null;
    const event = forestry.eventFor(job.player);
    return event && forestry.next(job.player, event, forestryMemory(job, event)) ? event : null;
  }
  async function forestryStep(job, event) {
    const { player } = job;
    const memory = forestryMemory(job, event);
    let acted = false;
    for (let steps = 0; steps < FORESTRY_STEPS && !job.stoppedFlag; steps++) {
      if (hungry(player) || hurt(player) || job.levelUp || attackerOf(job)) break;
      // A message box (a bush not in flower, a full hive): read and closed, as the event goes on.
      if (dialogueOpen(player) && !player.getCreationMenu?.()) {
        if (!(await clickPastDialogue(job))) break;
        continue;
      }
      const act = forestry.next(player, event, memory);
      if (!act) break;
      acted = true;
      job.lastGathered = cycle();
      show(job, `Forestry: ${act.label}`);
      if (act.wait) {
        await sleep(act.wait);
        continue;
      }
      if (act.walk) {
        const went = await travel.walk(job.ctx, act.walk, 0);
        if (went === "stopped") break;
        if (act.worked && !act.worked(player)) forestry.miss(memory, act.key);
        continue;
      }
      send(job, act.click);
      // The beehive's "How many logs would you like to add?": All.
      if (act.menu && !(await answerAll(job))) {
        forestry.miss(memory, act.key);
        continue;
      }
      for (let ticks = 0; ticks < (act.ticks ?? 1) && !job.stoppedFlag; ticks++) {
        await sleep(1);
        if (act.until?.(player, { dialogue: dialogueOpen(player) })) break;
      }
      act.after?.(player, { dialogue: dialogueOpen(player) });
      if (act.worked && !act.worked(player)) forestry.miss(memory, act.key);
    }
    show(job);
    if (!acted) await sleep(1);
  }
  /** The chatbox's "how many?" (a creation menu of one thing) answered with All; false when it didn't come. */
  async function answerAll(job) {
    const { player } = job;
    for (let ticks = 0; ticks < START_TICKS && !job.stoppedFlag; ticks++) {
      await sleep(1);
      if (player.getCreationMenu?.()) {
        send(job, { type: "dialogue_continue", widgetId: (maker.skillmulti.group << 16) | maker.skillmulti.firstItem, childIndex: maker.skillmulti.all });
        await sleep(1);
        return true;
      }
      if (dialogueOpen(player)) return false;
    }
    return false;
  }

  /**
   * The monster attacking the player, fought off first (fightOff), or null: of the run's own kinds or not, it's
   * finished before anything else. Leaving it to the next pick wasn't enough: in single combat the next one can't be
   * attacked ("I'm already under attack") while it hits on, and one set aside was skipped. Players attacking aren't
   * fought.
   */
  function attackerOf(job) {
    const { player } = job;
    const attacker = player.getCombat?.()?.getAttacker?.();
    if (!attacker || attacker.isPlayer?.() || typeof attacker.getIndex !== "function" || !((attacker.getHitpoints?.() ?? 0) > 0)) return null;
    if (attacker.isRegistered?.() === false) return null;
    return attacker;
  }

  /** The run's fight pick `npc` is one of, or null. */
  function fightPickOf(job, npc) {
    if (job.slayerRun) {
      const target = scanner.taskTarget(job.player, npc, taskOptions(job));
      return target && !target.reason ? selectSlayerTarget(job, target) : null;
    }
    const definition = npc.getCurrentDefinition?.(job.player) ?? core.NpcDefinition?.forId?.(npc.getId());
    const key = definition ? scanner.fightKey(definition) : null;
    return key ? job.plan.picks.find((pick) => pick.key === key) ?? null : null;
  }

  /**
   * Fights `npc` off until it's dead or leaves the player be. A boss, or a monster above the player's combat level
   * (unless it's of a kind the run fights: the player chose those), isn't fought: the run stops for the player to
   * decide. Answers why the run stops, or null.
   */
  async function fightOff(job, npc) {
    const { player } = job;
    const definition = npc.getCurrentDefinition?.(player) ?? core.NpcDefinition?.forId?.(npc.getId());
    const name = String(definition?.getName?.() ?? "monster").toLowerCase();
    const named = `${/^[aeiou]/.test(name) ? "an" : "a"} ${name}`;
    let clickType = (definition?.getActions?.() ?? []).findIndex((action) => action === "Attack") + 1;
    const own = fightPickOf(job, npc);
    if (job.slayerRun && !own) return retreat(job, `${capitalise(named)} is not a safe eligible task target`);
    // Too strong to take on (not one the player chose to fight): far above them, or hitting a third of their hitpoints.
    const tooStrong = !own && ((definition?.getCombatLevel?.() ?? 0) > player.getSkillManager().getCombatLevel() + STRONGER_LEVELS
      || maxHitOf(npc, player) >= maxHitpoints(player) * DEADLY_HIT_SHARE);
    // Away from it, to the bank, rather than stand there: a run that stopped left the player to it.
    if ((scanner.isBoss(npc.getId()) && !(job.slayerRun && own)) || clickType <= 0 || tooStrong) return retreat(job, `${capitalise(named)} is attacking you`);
    // One of the run's own kinds is the run's fight: its kill counts for that row (the death hook).
    if (own) job.current = own.key;
    show(job, own ? null : `Fighting off ${named}.`);
    if (job.slayerRun) {
      const beside = await travel.walkToNpc(job.ctx, npc, { far: true, avoid: job.taskAvoid });
      if (job.stoppedFlag || beside === "stopped") return null;
      if (taskDone(job)) { await finishSlayer(job); return null; }
      const fresh = scanner.taskTarget(player, npc, taskOptions(job));
      if (beside !== "arrived" || !fresh || fresh.reason || fresh.option !== "Attack")
        return retreat(job, fresh?.reason ?? `${capitalise(named)} cannot be safely reached for your task`);
      job.current = selectSlayerTarget(job, fresh).key;
      clickType = fresh.clickType;
    }
    send(job, { type: "npc_option", index: npc.getIndex(), clickType });
    let fought = false;
    for (let ticks = 0; ticks < FIGHT_OFF_TICKS && !job.stoppedFlag; ticks++) {
      await sleep(1);
      // Food to eat, or hurt with none: back to the run, which eats (and comes back to it) or goes to the bank.
      if (hungry(player) || hurtWithoutFood(player) || shouldRestockFood(job) || slayerEscape.threats(job).length) break;
      if (npc.isRegistered?.() === false || !((npc.getHitpoints?.() ?? 0) > 0)) break;
      // Another one died meanwhile (two at once, the player hitting the other): its drop first, then back to this one.
      if (job.kill && job.killed !== npc) break;
      const combat = player.getCombat?.();
      fought ||= combat?.getTarget?.() === npc;
      // One the player can't get at (across water, out of reach): to the bank, away from it, rather than try for ever.
      if (!fought && ticks >= FIGHT_START_TICKS) {
        show(job);
        return retreat(job, `${capitalise(named)} is attacking you from where you can't get at it`);
      }
      if (combat?.getAttacker?.() !== npc && combat?.getTarget?.() !== npc) break;
    }
    // Killed in a fight run (whose kills the death hook marks): an ent's trunk chopped and its drops taken at once, by
    // its own picks or the rule, as the run's own monsters' are. Its death comes a few ticks after it falls.
    if (!((npc.getHitpoints?.() ?? 1) > 0) && job.current?.startsWith("fight:") && !job.stoppedFlag) {
      await until(job, () => job.killed === npc && Boolean(job.kill), DEATH_TICKS);
      if (job.killed === npc && job.kill && !job.stoppedFlag) await chopEntTrunk(job);
    }
    // Whichever died, this one or another hitting the player too: its drop's picked up before anything is fought on.
    if (job.kill && job.current?.startsWith("fight:") && !job.stoppedFlag) await loot(job);
    show(job);
    return null;
  }

  /** Clicks the kind most behind its share, on its nearest standing target, and waits the skill out. */
  async function gatherNext(job) {
    if (job.slayerRun) return gatherSlayer(job);
    const { player } = job;
    const nearest = closestCombat(job) ? closestFightTargets(job) : null;
    for (const pick of needOrder(job, nearest)) {
      const kind = scanner.kindOf(player, pick.key);
      if (kind?.farm) {
        job.current = pick.key;
        const why = await tendPatches(job, kind.farm);
        if (why) { job.blocked.set(pick.key, why); continue; }
        return true;
      }
      if (kind?.offering) {
        const why = kind.unavailable(player) ?? (job.current = pick.key, await altarStep(job, kind));
        if (why) { job.blocked.set(pick.key, why.charAt(0).toLowerCase() + why.slice(1)); continue; }
        return true;
      }
      if (kind?.gemcrab) {
        const why = kind.unavailable(player) ?? (job.current = pick.key, await gemCrabStep(job, kind));
        if (why) { job.blocked.set(pick.key, why.charAt(0).toLowerCase() + why.slice(1)); continue; }
        return true;
      }
      if (kind?.motherlode) {
        const why = kind.unavailable(player) ?? (job.current = pick.key, await motherlodeStep(job, kind));
        if (why) { job.blocked.set(pick.key, why.charAt(0).toLowerCase() + why.slice(1)); continue; }
        return true;
      }
      if (kind?.drift) {
        const why = kind.unavailable(player) ?? (job.current = pick.key, await driftStep(job, kind));
        if (why) { job.blocked.set(pick.key, why.charAt(0).toLowerCase() + why.slice(1)); continue; }
        return true;
      }
      if (kind?.salvage) {
        const why = kind.unavailable(player) ?? (job.current = pick.key, await salvageStep(job, kind));
        if (why) { job.blocked.set(pick.key, why.charAt(0).toLowerCase() + why.slice(1)); continue; }
        return true;
      }
      if (kind?.build) {
        const why = kind.unavailable(player) ?? (job.current = pick.key, await buildStep(job, kind));
        if (why) { job.blocked.set(pick.key, why.charAt(0).toLowerCase() + why.slice(1)); continue; }
        return true;
      }
      const why = kind ? kind.unavailable(player) : "It's gone";
      // Out of what it uses up (impling jars, feathers, bait, runes), with more in the bank: to the bank for it (in
      // drop mode too: its bank is for the kit).
      const usedUp = why && mayRestock(job) && ((kind?.supply && (maker?.bankCount?.(player, kind.supply) ?? 0) > 0
        && (job.carried.get(kind.supply) ?? 0) > player.getInventory().getAmount(kind.supply)) || kitShort(job).length > 0);
      if (usedUp) {
        const trouble = await restockTrip(job, null);
        if (trouble) { job.blocked.set(pick.key, trouble.replace(/^You stop auto-skilling: /, "")); continue; }
        return true;
      }
      if (why) { job.blocked.set(pick.key, why); continue; }
      job.blocked.delete(pick.key);
      const now = cycle();
      const attacker = kind.fight ? player.getCombat?.()?.getAttacker?.() : null;
      // The one fighting the player first: tsps's attacker, or one whose target the player is (single combat lets the
      // player attack no other: "I'm already under attack.").
      const onMe = (each) => Boolean(kind.fight && each.npc && (each.npc === attacker || each.npc.getCombat?.()?.getTarget?.() === player));
      // One on the player is never left out, whatever was set aside: fought first.
      // An obstacle (or another kind's own next target) that was clicked and went nowhere is left to rest, the
      // same as a rock someone else is on: a course whose floors go in any order (the Agility Pyramid) is how the
      // run gets past one it cannot reach from this side.
      const resting = (each) => (job.resting.get(targetKey(each)) ?? 0) > cycle();
      const capacity = job.managed && !player.getPrivateArea?.() && MANAGED_TARGET_CAPACITY[kind.skill];
      let crowded = false;
      const target = kind.trap ? null : kind.next ? kind.next(player, resting) : nearest ? nearest.get(pick.key)?.target : scanner.targets(player, pick.key, job.home, settings.scanRadius)
        .filter((each) => onMe(each) || ((job.resting.get(targetKey(each)) ?? 0) <= now && (!kind.fight || !foughtByOther(each.npc, player))))
        .filter((each) => {
          if (!capacity || (managedTargets.get(targetKey(each))?.size ?? 0) < capacity) return true;
          crowded = true;
          return false;
        })
        // Of the spots with room, the least crowded first (Living World's `occupied`): players spread round a field.
        .sort((a, b) => Number(onMe(b)) - Number(onMe(a)) ||
          (job.occupied ? Math.min(3, crowdAround(job, a)) - Math.min(3, crowdAround(job, b)) : 0))[0];
      if (kind.trap) {
        job.current = pick.key;
        show(job);
        // A pitfall: once its pits are set, a creature led over one.
        if (!(await tendTraps(job, kind)) && !(kind.trap.pitfall && (await leadToPit(job, kind, pick.key)))) await sleep(2);
        return true;
      }
      if (!target) {
        if (crowded) job.blocked.set(pick.key, "The nearby spots are busy");
        continue;
      }
      // A course's obstacle (or a kind's own next target, a falconry kebbit) on another floor or far off (back to the
      // start after a fall) is walked to first.
      const standing = tileOf(player.getLocation());
      const approach = target.approach ?? target;
      if (kind.next && (approach.z !== standing.z || chebyshev(approach, standing) > OBSTACLE_CLICK_TILES)) {
        const course = kind.skill === "Agility";
        show(job, course ? "Walking back to the course." : "Walking over.");
        const went = await travel.walk(job.ctx, approach, 1);
        if (went === "stopped") return true;
        if (went !== "arrived") { job.blocked.set(pick.key, course ? "There's no way back to the course from here" : "There's no way there from here"); continue; }
      }
      if (capacity) {
        const key = job.reservedTarget = targetKey(target);
        if (!managedTargets.has(key)) managedTargets.set(key, new Set());
        managedTargets.get(key).add(job);
      }
      try {
        await workTarget(job, pick, kind, target);
      } finally {
        releaseTarget(job);
      }
      return true;
    }
    return false;
  }
  /** A target's footprint: its tile, and its size for an object (a 2x2 oak) or an NPC. */
  function footprint(target) {
    if (target.kind === "object") {
      const definition = core.ObjectDefinition?.forId?.(target.id);
      return { width: Math.max(1, definition?.getSizeX?.() ?? 1), length: Math.max(1, definition?.getSizeY?.() ?? definition?.getSizeX?.() ?? 1) };
    }
    const size = Math.max(1, target.npc?.getSize?.() ?? 1);
    return { width: size, length: size };
  }

  /** Other players standing right round a target (not the player itself). */
  function crowdAround(job, target) {
    const { width, length } = footprint(target);
    const here = tileOf(job.player.getLocation());
    let crowd = 0;
    for (let x = target.x - 1; x <= target.x + width; x++) {
      for (let y = target.y - 1; y <= target.y + length; y++) {
        crowd += job.occupied(x, y, target.z) - Number(here.x === x && here.y === y && here.z === target.z);
      }
    }
    return crowd;
  }

  /** The tiles a target is worked from (its sides, not its corners), and which of them no one stands on. */
  function besideTiles(job, target) {
    const { width, length } = footprint(target);
    const beside = [];
    for (let x = target.x; x < target.x + width; x++) beside.push({ x, y: target.y - 1 }, { x, y: target.y + length });
    for (let y = target.y; y < target.y + length; y++) beside.push({ x: target.x - 1, y }, { x: target.x + width, y });
    const free = beside.filter(({ x, y }) => job.occupied(x, y, target.z) === 0 && core.RegionManager.hasWalkingSurface(x, y, target.z) &&
      !core.RegionManager.blocked(new core.Location(x, y, target.z), null));
    return { beside, free };
  }

  /** Before a click: a free tile of its own beside the target, rather than the one tile everyone's pathing picks. */
  async function standApart(job, target) {
    const { player } = job;
    const here = tileOf(player.getLocation());
    if (here.z !== target.z || chebyshev(here, target) > 12) return;
    const { beside, free: open } = besideTiles(job, target);
    const mine = beside.find(({ x, y }) => x === here.x && y === here.y);
    if (mine && job.occupied(here.x, here.y, here.z) <= 1) return;
    const free = open.sort((a, b) => chebyshev(a, here) - chebyshev(b, here));
    const spot = free[0];
    if (!spot) return;
    send(job, { type: "move", worldX: spot.x, worldY: spot.y, modifierFlags: 0 });
    await until(job, () => {
      const now = tileOf(player.getLocation());
      return now.x === spot.x && now.y === spot.y;
    }, Math.min(12, 2 + chebyshev(spot, here)));
  }

  /** Click/wait/finisher/loot sequence shared by ordinary combat and task variants. */
  async function workTarget(job, pick, kind, target) {
    const { player } = job;
    job.current = pick.key;
    show(job);
    if (job.occupied && !kind.fight && !kind.next && !kind.course && !job.stoppedFlag) await standApart(job, target);
    const chore = kind.upkeep?.(player);
    if (chore) { send(job, chore); await sleep(1); }
    job.lastTarget = target.npc ?? null;
    if (slayerEscape.threats(job).length) return;
    if (kind.fight) trainAs(job);
    send(job, target.kind === "npc"
      ? { type: "npc_option", index: target.index, clickType: target.clickType }
      : { type: "object_option", id: target.id, x: target.x, y: target.y, action: target.option });
    const outcome = await waitOut(job, pick.key);
    if (slayerEscape.threats(job).length) return;
    if (outcome === "never started") job.resting.set(targetKey(target), cycle() + (kind.restTicks ?? REST_TICKS));
    if (kind.course && outcome === "worked") job.lastGathered = cycle();
    if (kind.course && !job.stoppedFlag) await pickMarks(job);
    // A monster at 0 hitpoints falls over a few ticks before its death comes (the kill, its drops, an ent's trunk).
    const fallen = kind.fight && !job.kill && job.lastTarget && !((job.lastTarget.getHitpoints?.() ?? 1) > 0);
    if (fallen && !job.stoppedFlag) await until(job, () => Boolean(job.kill) || job.lastTarget?.isRegistered?.() === false, DEATH_TICKS);
    if (kind.fight && job.kill && !job.stoppedFlag) await chopEntTrunk(job);
    if (kind.fight && job.kill && !job.stoppedFlag) await loot(job);
  }

  /**
   * The attack style a fight trains, set before the run swings (supplies.js trainAs, the window's Food view).
   * "As set" leaves the player's own style alone. A weapon with no such style keeps the one it has, said once.
   */
  const FIGHT_STYLES = { attack: "ACCURATE", strength: "AGGRESSIVE", defence: "DEFENSIVE", shared: "CONTROLLED" };
  function trainAs(job) {
    const want = supplies?.trainAs?.(job.player);
    if (!want || want === "as-set") return;
    const types = job.player.getWeapon?.()?.getFightType?.() ?? [];
    if (!types.length) return;
    const style = core.FightStyle?.[FIGHT_STYLES[want]];
    const wanted = want === "rapid"
      ? types.find((type) => type.isRapid?.() === true)
      : style && types.find((type) => type.getStyle?.() === style);
    if (!wanted) {
      if (!job.saidStyle) {
        job.saidStyle = true;
        job.player.sendMessage(`<col=ffd27f>What you're holding can't train ${supplies.trainName(job.player).toLowerCase()}, so it fights as it was set.</col>`);
      }
      return;
    }
    if (job.player.getFightType?.() !== wanted) job.player.setFightType?.(wanted);
  }

  /** A monster someone else is fighting (in single combat it's theirs). */
  const foughtByOther = (npc, player) => {
    const attacker = npc?.getCombat?.()?.getAttacker?.();
    const target = npc?.getCombat?.()?.getTarget?.();
    return Boolean((attacker && attacker !== player) || (target && target !== player));
  };

  /**
   * A dead ent: its trunk, a few ticks after it falls, is only its killer's to chop (Woodcutting's own: a noted log a
   * success); chopped while it stands and the chopping goes on, with an axe the player has (else Woodcutting says so).
   */
  async function chopEntTrunk(job) {
    const { player } = job;
    const Trunks = entTrunks();
    const npc = job.killed;
    const ents = [core.NpcIdentifiers?.ENT, core.NpcIdentifiers?.ENT_2, core.NpcIdentifiers?.ENT_3, core.NpcIdentifiers?.ENT_4].filter(Number.isInteger);
    if (!Trunks || !npc || !(ents.includes(npc.getId()) || Trunks.trunks.has(npc))) return;
    if (!(await until(job, () => Trunks.trunks.get(npc)?.killer === player, ENT_TRUNK_TICKS))) return;
    show(job, "Chopping the ent's trunk.");
    send(job, { type: "npc_option", index: npc.getIndex(), clickType: 1 });
    if (!(await until(job, () => Trunks.sessions.get(player)?.npc === npc, START_TICKS))) { show(job); return; }
    while (!job.stoppedFlag && Trunks.sessions.get(player)?.npc === npc && Trunks.trunks.has(npc) && free(player) > 0) {
      // Another ent hitting meanwhile: a bite where the player stands (the chopping goes on), or back to the run, hurt.
      if (hungry(player)) { await eat(job); continue; }
      if (hurt(player)) break;
      await sleep(1);
    }
    job.lastGathered = cycle();
    show(job);
  }

  /** Worth picking up: stackables (coins, runes, arrows), bones to bury, anything worth lootMinValue. */
  // A drop taken: the player's picks for that monster (loot.js, a fight's own Loot view); without picks, stackables,
  // bones and ashes (to bury and scatter), and anything worth lootMinValue to alch.
  // Always take (supplies.js): anything worth the player's least, whatever's ticked.
  const worthTaking = (player, key, item) => {
    // Server custom (kofi, 2026-11-25): a bot always takes dragonhides and dragon-class bones (kept, not buried).
    if (player.isPlayerBot?.() === true && BOT_KEEP_LOOT.test(String(core.ItemDefinition.forId(item.getId())?.getName?.() ?? ""))) return true;
    const least = supplies?.lootWorth(player) ?? 0;
    if (least > 0 && supplies.worth(item.getId(), item.getAmount()) >= least) return true;
    if (lootRules) return lootRules.takes(player, key, item);
    const id = item.getId();
    const definition = core.ItemDefinition.forId(id);
    if (maker?.isBone?.(id)) return settings.buryBones !== false;
    if (definition?.isStackable?.() || definition?.isNoted?.()) return true;
    return (definition?.getHighAlchValue?.() ?? 0) * item.getAmount() >= (settings.lootMinValue ?? 100);
  };

  /** The kill's drops: the player's own items where it died, worth taking, picked up one by one; bones buried and
   *  ashes scattered, as the player chose. */
  async function loot(job) {
    const { player } = job;
    const at = job.kill;
    const killedAt = job.killedAt ?? cycle();
    job.kill = null;
    // Whose drops these are, for the player's picks: the monster killed, else the kind being fought.
    const killed = job.killed?.getCurrentDefinition?.(player) ?? (job.killed ? core.NpcDefinition?.forId?.(job.killed.getId()) : null);
    const key = killed ? scanner.fightKey(killed) : job.current;
    const manager = api.getItemOnGroundManager?.();
    if (!manager?.ownedBy) return;
    const buries = lootRules ? lootRules.buries(player) : settings.buryBones !== false;
    const scatters = Boolean(lootRules?.scatters(player));
    const keepBone = (item) => player.isPlayerBot?.() === true && BOT_GOOD_BONES.test(String(core.ItemDefinition.forId(item.getId())?.getName?.() ?? ""));
    const forPrayer = (item) => Boolean((buries && maker?.isBone?.(item.getId()) && !keepBone(item)) || (scatters && maker?.isAsh?.(item.getId())));
    const value = (item) => supplies?.worth?.(item.getId(), item.getAmount())
      ?? (core.ItemDefinition.forId(item.getId())?.getHighAlchValue?.() ?? 0) * item.getAmount();
    const distance = (drop, tile) => chebyshev(tileOf(drop.getPosition()), tile);
    const fromThisKill = (drop) => distance(drop, at) === 0 && (drop.getTick?.() ?? 0) <= cycle() - killedAt + 1;
    // The drop lands as the monster dies; a tick for it to show.
    await sleep(1);
    for (let picks = 0; picks < 12 && !job.stoppedFlag; picks++) {
      // Something hitting meanwhile (an aggressive one by the drop): a bite when low, and the loot's still picked up
      // before it's fought, as a player does (Luka 11-21: "if my character is aggroed, he doesn't pick up the previous
      // kill's loot before re-attacking"). Only hurt with no food left is the loot left for the run to see to that first.
      if (hungry(player)) await eat(job);
      if (hurtWithoutFood(player) || free(player) === 0) break;
      // A drop that would not come is set aside for the rest of the run (`job.unreachable`, as a mark of grace
      // that cannot be reached is). It used to be tried again at the next kill in the same place, and since a
      // drop that does not come BREAKS the pick-up loop, one stubborn hide behind a fence stopped the run
      // looting anything else, kill after kill, for as long as it stood there: "the longer a bot runs, the more
      // often it messes up ... I saw lots of hides on the ground" (Luka 11-14).
      job.unreachable ??= new WeakSet();
      const ground = manager.ownedBy(player.getUsername()).filter((each) => {
        if (job.unreachable.has(each)) return false;
        const where = each.getPosition();
        if (where.getZ() !== at.z || Math.max(Math.abs(where.getX() - at.x), Math.abs(where.getY() - at.y)) > LOOT_RADIUS) return false;
        const item = each.getItem();
        return worthTaking(player, key, item);
      }).sort((a, b) => {
        // Useful drops before prayer cleanup; the current kill before older piles, then value and walking distance.
        // Ground items are stored oldest-first, which otherwise sends the player back to old bones every kill.
        return Number(forPrayer(a.getItem())) - Number(forPrayer(b.getItem()))
          || Number(fromThisKill(b)) - Number(fromThisKill(a))
          || value(b.getItem()) - value(a.getItem())
          || distance(a, tileOf(player.getLocation())) - distance(b, tileOf(player.getLocation()))
          || (a.getTick?.() ?? 0) - (b.getTick?.() ?? 0);
      })[0];
      if (!ground) break;
      show(job, "Picking up the loot.");
      const where = ground.getPosition();
      const drop = { id: ground.getItem().getId(), amount: ground.getItem().getAmount() };
      send(job, { type: "ground_item_action", itemId: drop.id, x: where.getX(), y: where.getY(), option: "Take" });
      for (let ticks = 0; ticks < LOOT_TICKS && manager.exists?.(ground) !== false && !job.stoppedFlag; ticks++) await sleep(1);
      // Still lying there: set it aside and go on to the next drop, rather than giving up on the whole pile. Unless
      // something hit the player meanwhile, which can stop the walk to it (fighting back): then it's tried again.
      if (manager.exists?.(ground)) {
        if (!attackerOf(job)) job.unreachable.add(ground);
        continue;
      }
      gain(job, drop.id, drop.amount);
    }
    // Bones buried and ashes scattered where they were picked up (as the player chose; else kept). As many as the
    // player came with are left be, and only those: one bone carried from the start used to keep any from being buried.
    const leave = new Map(); // item id -> how many more of it to leave be
    for (let slot = 0; slot < player.getInventory().getItems().length && !job.stoppedFlag; slot++) {
      // Buried with something hitting too (the bones were the point of the kill); only hurt with no food stops it.
      if (hurtWithoutFood(player)) break;
      if (hungry(player)) await eat(job);
      const item = player.getInventory().getItems()[slot];
      if (!item) continue;
      const option = buries && maker?.isBone?.(item.getId()) ? "Bury" : scatters && maker?.isAsh?.(item.getId()) ? "Scatter" : null;
      if (!option) continue;
      if (!leave.has(item.getId())) leave.set(item.getId(), job.carried.get(item.getId()) ?? 0);
      if (leave.get(item.getId()) > 0) {
        leave.set(item.getId(), leave.get(item.getId()) - item.getAmount());
        continue;
      }
      send(job, { type: "inventory_action", slot, itemId: item.getId(), widgetId: 3214, option });
      await sleep(BURY_TICKS);
    }
    show(job);
  }

  /** The player's own marks of grace about, on their floor, picked up; one that can't be reached is let be. */
  async function pickMarks(job) {
    const { player } = job;
    const manager = api.getItemOnGroundManager?.();
    const mark = core.ItemIds?.MARK_OF_GRACE;
    if (!manager?.ownedBy || !Number.isInteger(mark)) return;
    const here = tileOf(player.getLocation());
    job.unreachable ??= new WeakSet();
    const ground = manager.ownedBy(player.getUsername()).find((each) => each.getItem().getId() === mark && !job.unreachable.has(each)
      && each.getPosition().getZ() === here.z && chebyshev(tileOf(each.getPosition()), here) <= MARK_REACH);
    if (!ground) return;
    show(job, "Picking up a mark of grace.");
    const where = ground.getPosition();
    send(job, { type: "ground_item_action", itemId: mark, x: where.getX(), y: where.getY(), option: "Take" });
    for (let ticks = 0; ticks < MARK_TICKS && manager.exists?.(ground) !== false && !job.stoppedFlag; ticks++) await sleep(1);
    if (manager.exists?.(ground)) job.unreachable.add(ground);
    else gain(job, mark, 1);
    show(job);
  }

  /** Waits while the player is at something (Hunter's own action, walking), up to TRAP_TICKS. */
  async function settle(job, kind) {
    for (let ticks = 0; ticks < TRAP_TICKS && !job.stoppedFlag; ticks++) {
      await sleep(1);
      if (ticks >= 1 && !kind.busy(job.player) && !busy(job.player)) return;
    }
  }

  /** One thing done for the player's traps of the kind; false when there's nothing to do but wait. */
  async function tendTraps(job, kind) {
    const { player } = job;
    const mine = kind.mine(player);
    // The trap's object with one of `actions` (a net trap is the bent tree and the net beside it, the net's the one checked).
    const click = (trap, actions) => {
      for (const action of actions) {
        const object = (trap.objects ?? []).find((each) => (core.ObjectDefinition.forPlayer(each.getId(), player)?.getInteractions?.() ?? []).includes(action));
        if (!object) continue;
        send(job, { type: "object_option", id: object.getId(), x: object.getLocation().getX(), y: object.getLocation().getY(), action });
        return true;
      }
      return false;
    };
    const caught = mine.find((trap) => trap.state === "caught");
    if (caught && click(caught, kind.trap.collect ?? ["Check", "Retrieve"])) { show(job, "Checking a trap."); await settle(job, kind); show(job); return true; }
    const failed = mine.find((trap) => trap.state === "failed");
    if (failed && click(failed, ["Reset", "Dismantle", "Deactivate"])) { show(job, "Resetting a trap."); await settle(job, kind); show(job); return true; }
    // What a collapsed trap left on the floor (the trap, a rope and net): picked up again.
    const manager = api.getItemOnGroundManager?.();
    const returns = new Set(kind.trap.returns ?? [kind.trap.item]);
    const fallen = manager?.ownedBy?.(player.getUsername()).find((ground) => returns.has(ground.getItem().getId())
      && chebyshev(tileOf(ground.getPosition()), job.home) <= 8 && !job.unreachable?.has(ground));
    if (fallen) {
      const where = fallen.getPosition();
      send(job, { type: "ground_item_action", itemId: fallen.getItem().getId(), x: where.getX(), y: where.getY(), option: "Take" });
      await settle(job, kind);
      if (manager.exists?.(fallen)) (job.unreachable ??= new WeakSet()).add(fallen);
      return true;
    }
    if (mine.length >= kind.limit(player)) return false;
    // A set trap: on the nearest boulder or young tree about with none on it.
    if (kind.trap.set) {
      if (!kind.ready(player)) return false;
      const base = kind.freeBase(player, job.home, (x, y) => job.badSpots?.has(`${x},${y}`));
      if (!base) return false;
      show(job, "Setting a trap.");
      send(job, { type: "object_option", id: base.id, x: base.x, y: base.y, action: base.option });
      await settle(job, kind);
      if (!kind.mine(player).some((trap) => trap.base?.getLocation?.().getX() === base.x && trap.base.getLocation().getY() === base.y)) (job.badSpots ??= new Set()).add(`${base.x},${base.y}`);
      show(job);
      return true;
    }
    // Another trap laid, on a free tile about where the player started.
    if (!player.getInventory().contains(kind.trap.item)) return false;
    const spot = trapSpot(job, kind);
    if (!spot) return false;
    const here = tileOf(player.getLocation());
    if (here.x !== spot.x || here.y !== spot.y) {
      show(job, "Walking to lay a trap.");
      send(job, { type: "move", worldX: spot.x, worldY: spot.y, modifierFlags: 0 });
      for (let ticks = 0; ticks < TRAP_TICKS && !job.stoppedFlag; ticks++) {
        await sleep(1);
        const now = tileOf(player.getLocation());
        if (now.x === spot.x && now.y === spot.y) break;
      }
      const now = tileOf(player.getLocation());
      if (now.x !== spot.x || now.y !== spot.y) { (job.badSpots ??= new Set()).add(`${spot.x},${spot.y}`); return true; }
    }
    const slot = slotOf(player, kind.trap.item);
    if (slot < 0) return false;
    show(job, "Laying a trap.");
    send(job, { type: "inventory_action", slot, itemId: kind.trap.item, widgetId: INVENTORY_WIDGET, option: kind.trap.option ?? "Lay" });
    await settle(job, kind);
    // Laid where nothing could be: that tile is let be.
    if (!kind.mine(player).some((trap) => trap.location.getX() === spot.x && trap.location.getY() === spot.y)) (job.badSpots ??= new Set()).add(`${spot.x},${spot.y}`);
    show(job);
    return true;
  }

  /**
   * A pitfall: a creature of the kind teased (it follows the player), led to the nearest set pit it hasn't just leapt,
   * and the pit jumped from the side that has room to land (Hunter's own Jump: the creature falls in, or leaps it).
   * False when there's nothing to do but wait.
   */
  async function leadToPit(job, kind, key) {
    const { player } = job;
    const pits = kind.mine(player).filter((trap) => trap.state === "idle");
    if (pits.length === 0) return false;
    let npc = kind.teased(player);
    if (!npc) {
      const now = cycle();
      const target = scanner.targets(player, key, job.home, settings.scanRadius)
        .filter((each) => each.npc && kind.free(each.npc) && (job.resting.get(targetKey(each)) ?? 0) <= now)[0];
      if (!target) return false;
      const actions = (target.npc.getCurrentDefinition?.(player) ?? core.NpcDefinition.forId(target.npc.getId()))?.getActions?.() ?? [];
      const clickType = actions.findIndex((action) => action === "Tease") + 1;
      if (clickType <= 0) return false;
      show(job, "Teasing a creature.");
      send(job, { type: "npc_option", index: target.index, clickType });
      if (!(await until(job, () => kind.teased(player) === target.npc, START_TICKS))) {
        job.resting.set(targetKey(target), cycle() + REST_TICKS);
        show(job);
        return true;
      }
      npc = target.npc;
    }
    // Hunter won't have it led over the pit it last leapt.
    job.leapt ??= new WeakMap();
    const here = tileOf(player.getLocation());
    const choice = pits.filter((pit) => pit !== job.leapt.get(npc) && !job.badPits?.has(pit))
      .map((pit) => ({ pit, from: kind.jumpFrom(player, pit) })).filter((each) => each.from)
      .sort((a, b) => chebyshev(a.from, here) - chebyshev(b.from, here))[0];
    if (!choice) return false;
    show(job, "Leading the creature to a pit.");
    const went = await travel.walk(job.ctx, choice.from, 0);
    if (went === "stopped") return true;
    const pit = (choice.pit.objects ?? []).find((each) => (core.ObjectDefinition.forPlayer(each.getId(), player)?.getInteractions?.() ?? []).includes("Jump"));
    // A side that can't be got to: that pit's let be (the others, or the next one set, are tried).
    if (went !== "arrived") (job.badPits ??= new WeakSet()).add(choice.pit);
    if (went !== "arrived" || !pit || kind.teased(player) !== npc) {
      show(job);
      await sleep(1);
      return true;
    }
    show(job, "Jumping the pit.");
    send(job, { type: "object_option", id: pit.getId(), x: pit.getLocation().getX(), y: pit.getLocation().getY(), action: "Jump" });
    await settle(job, kind);
    job.leapt.set(npc, choice.pit);
    show(job);
    return true;
  }

  /**
   * Drift nets, one step: a full net harvested (its catch banked for 5 numulite when the player has them, else taken),
   * an anchor without a net given one (carried, or stored with Annette), else the nearest shoal chased towards the nets
   * (Hunter's own Chase: it swims to the nearest net with room). Answers null, or why the run ends.
   */
  async function driftStep(job, kind) {
    const { player } = job;
    const I = core.ItemIdentifiers;
    const anchors = kind.anchors(player);
    const click = (object, action) => send(job, { type: "object_option", id: object.getId(), x: object.getLocation().getX(), y: object.getLocation().getY(), action });
    const full = anchors.find((anchor) => (kind.nets(player)[anchor.getId()]?.count ?? 0) >= DRIFT_FULL);
    if (full) {
      const bank = player.getInventory().getAmount(I.NUMULITE) >= DRIFT_BANK_NUMULITE;
      if (!bank && free(player) < DRIFT_TAKE_SLOTS) return "your inventory is too full to take a drift net's catch, and you've no numulite to bank it";
      show(job, bank ? "Banking a drift net's catch." : "Taking a drift net's catch.");
      click(full, "Harvest");
      // Its choice: Take catch, Bank catch (5 numulite), Discard catch.
      if (await until(job, () => dialogueOpen(player), START_TICKS)) {
        send(job, { type: "dialogue_continue", widgetId: scanner.builder.optionsWidget, childIndex: bank ? 2 : 1 });
        await until(job, () => !kind.nets(player)[full.getId()], DRIFT_TICKS);
      }
      if (kind.nets(player)[full.getId()]) return "a full drift net wouldn't empty";
      job.lastGathered = cycle();
      show(job);
      return null;
    }
    const bare = anchors.find((anchor) => !kind.nets(player)[anchor.getId()]);
    if (bare && (kind.stored(player) > 0 || player.getInventory().contains(I.DRIFT_NET))) {
      show(job, "Setting up a drift net.");
      click(bare, "Set up");
      if (!(await until(job, () => Boolean(kind.nets(player)[bare.getId()]), START_TICKS))) return "a drift net wouldn't go up";
      show(job);
      return null;
    }
    if (!anchors.some((anchor) => kind.nets(player)[anchor.getId()])) return "you've no drift nets left to set";
    const here = tileOf(player.getLocation());
    const shoal = kind.shoals(player).sort((a, b) => chebyshev(tileOf(a.getLocation()), here) - chebyshev(tileOf(b.getLocation()), here))[0];
    if (!shoal) {
      await sleep(2);
      return null;
    }
    const actions = (shoal.getCurrentDefinition?.(player) ?? core.NpcDefinition.forId(shoal.getId()))?.getActions?.() ?? [];
    const clickType = actions.findIndex((action) => action === "Chase") + 1;
    if (clickType <= 0) return "the fish shoals can't be chased";
    show(job, "Chasing a fish shoal.");
    send(job, { type: "npc_option", index: shoal.getIndex(), clickType });
    await until(job, () => kind.active(player), DRIFT_TICKS);
    await until(job, () => !kind.active(player), DRIFT_TICKS);
    show(job);
    return null;
  }

  /** A tile about where the player started with no trap and nothing standing on it, not found wanting before. */
  function trapSpot(job, kind) {
    const home = job.home;
    const taken = new Set([...(kind.allTraps?.() ?? []), ...kind.mine(job.player)].map((trap) => `${trap.location.getX()},${trap.location.getY()}`));
    for (const [dx, dy] of TRAP_SPOTS) {
      const x = home.x + dx;
      const y = home.y + dy;
      const key = `${x},${y}`;
      if (taken.has(key) || job.badSpots?.has(key)) continue;
      if ((core.MapObjects?.mapObjects?.get?.(core.MapObjects.getHash(x, y, home.z)) ?? []).some((object) => object.getLocation().getX() === x && object.getLocation().getY() === y)) continue;
      return { x, y, z: home.z };
    }
    return null;
  }

  /** The Slayer task the run started on is over (done, or another). */
  const taskDone = (job) => {
    const task = scanner.slayerTask?.(job.player);
    return !task || task.name !== job.task.name || task.count <= 0
      || job.taskRevision !== (taskRevisions.get(job.player) ?? 0)
      || ["taskId", "master", "area", "bossId"].some((key) => job.task[key] !== undefined && task[key] !== job.task[key]);
  };

  function completedSlayerInterrupted(job) {
    if (job.stoppedFlag) return true;
    if (validCompletedSlayer(job)) return false;
    stop(job.player, "Your Slayer assignment changed. The completion trip was cancelled.");
    return true;
  }

  const shortSlayerFood = (job) => [...(job.kit ?? [])].some(([id, amount]) =>
    Food?.isFoodItem?.(id) && job.player.getInventory().getAmount(id) < amount);

  /** The last trip uses the selected bank even when the run was set to stop or drop with a full pack. */
  function completionBankKey(plan) {
    const key = String(plan.whenFull ?? "");
    return key.startsWith("bank:") ? key : plan.bank?.key ?? NEAREST_TASK_BANK;
  }

  /** Deposit the haul and top up the combat supplies at the end of an assignment. */
  async function bankSlayerLoot(job) {
    const { player, plan } = job;
    const here = taskHome(player);
    const key = completionBankKey(plan);
    const automatic = key === NEAREST_BANK || key === NEAREST_TASK_BANK;
    let bank = automatic ? job.bank : job.bank?.key === key ? job.bank : bankFor(player, { ...plan, whenFull: key }, here);
    if (!bank && automatic) {
      show(job, "Slayer task complete. Finding a bank.");
      job.unavailableTaskBanks = new Set();
      bank = await chooseTaskBank(job, here);
    }
    if (completedSlayerInterrupted(job)) return null;
    if (!bank) return automatic
      ? "Your Slayer task is complete, but no reachable bank was found."
      : "Your Slayer task is complete, but the selected bank is unavailable.";
    job.bank = bank;
    if (Bank.isOpen(player)) {
      if (here.z === bank.at.z && chebyshev(here, bank.at) <= BANK_SAME_TILES) return bankByItself(job);
      send(job, { type: "interface_close" });
      await until(job, () => !Bank.isOpen(player), BANK_UPDATE_TICKS);
      if (completedSlayerInterrupted(job)) return null;
      if (Bank.isOpen(player)) return "Close the current bank and resume the Slayer bank trip.";
    }
    job.taskBankCamp ??= here;
    job.unavailableTaskBanks = new Set();
    const opened = automatic ? (await openTaskBank(job, bank)).opened : await openBank(job, bank);
    if (completedSlayerInterrupted(job)) return null;
    if (opened === "stopped") return "The Slayer bank trip was interrupted. Resume to finish banking.";
    if (opened) return opened;
    return bankByItself(job);
  }

  async function finishSlayer(job) {
    if (job.stoppedFlag) return;
    if (!job.slayerCompleted)
      return stop(job.player, "You stop auto-skilling: your Slayer task has ended or changed.");
    if (completedSlayerInterrupted(job)) return;
    job.ctx = { ...job.ctx, slayer: true, stopped: () => completedSlayerInterrupted(job) };
    // workTarget normally collects the final kill first; completion during another wait
    // can still leave its marked drops pending. The usual space/safety/loot rules apply.
    if (job.kill) await loot(job);
    if (completedSlayerInterrupted(job)) return;
    if (!job.slayerBanked) {
      if (!job.kit) kitUp(job);
      const trouble = await bankSlayerLoot(job);
      if (completedSlayerInterrupted(job)) return;
      if (trouble) return pause(job.player, trouble);
    }
    if (shortSlayerFood(job)) message(job.player, "Your bank couldn't replenish all your food.");
    stop(job.player, `Your Slayer task is done. Auto-skill stopped at ${job.bank.name ?? job.bank.label}.`);
  }

  /** Continue a completed assignment's trip to the bank. */
  function resumeSlayerBank(player, held) {
    if (!held.task || held.taskRevision !== (taskRevisions.get(player) ?? 0) || scanner.slayerTask?.(player))
      return "Your Slayer assignment changed; start Auto-skill again for the current task.";
    if (!travel.available()) return "Returning to the bank needs the route planner.";
    const plan = held.plan, approval = plan.wildernessApproval;
    const job = { player, plan, home: held.home, task: held.task, taskRevision: held.taskRevision,
      slayerRun: plan.slayerTask === true, slayerCompleted: true, slayerBankNoting: held.slayerBankNoting,
      bank: held.combat?.bank, kit: held.combat?.kit, carried: held.combat?.carried ?? new Map(),
      taskAvoid: new Set(held.slayerAvoid), byHand: handPicked(player, held), keep: new Set(settings.keepTools ?? []),
      fighting: true, counts: new Map(), total: 0, blocked: new Map(), resting: new Map(), produced: new Map(), produces: new Map(),
      stoppedFlag: false, levelUp: false, text: "Banking your Slayer loot.",
      lastGathered: cycle(), wasRunning: false, runClickedAt: -RUN_RETRY_TICKS };
    job.ctx = { player, slayer: true, allowWilderness: approval?.player === player
      && approval.revision === job.taskRevision && sameTask(approval.task, job.task),
      send: packet => send(job, packet), sleep: walkSleep(job), stopped: () => job.stoppedFlag, busy: () => busy(player) };
    begin(player, job);
    onChange(player, true);
    finishSlayer(job).catch(error => {
      console.warn(`[tsps-autoskill] Slayer banking failed: ${error?.stack ?? error}`);
      if (!job.stoppedFlag) stop(player, "Your Slayer task is complete, but the bank trip could not finish.");
    });
    return null;
  }

  const targetKey = (target) => (target.kind === "npc" ? `npc:${target.index}` : `${target.id}@${target.x},${target.y},${target.z}`);

  /** Waits for the skill to start (walking there first), then until it stops, the inventory fills or this
   *  kind is ahead of its share. */
  async function waitOut(job, key) {
    const { player } = job;
    const before = job.counts.get(key) ?? 0;
    // This kind's own skill: the last kind's session runs on until the walk to this one stops it.
    const kind = scanner.kindOf(player, key);
    const active = () => Boolean(kind?.active?.(player));
    let started = false;
    for (let ticks = 0; ticks < START_TICKS && !started; ticks++) {
      await sleep(1);
      if (job.stoppedFlag) return "stopped";
      // Hit on the way there and low: back to the run to eat (or to the bank), the target not set aside.
      if (hungry(player) || hurtWithoutFood(player) || shouldRestockFood(job) || slayerEscape.threats(job).length) return "interrupted";
      if (active()) started = true;
      else if (dialogueOpen(player) || (ticks > 2 && !busy(player))) break;
    }
    if (!started) return (job.counts.get(key) ?? 0) > before ? "gathered" : "never started";
    // An Agility obstacle crossed without finishing the lap still went somewhere. Anything else started and broken off
    // (a level-up, a bite to eat, the monster not dead yet) was within reach: it's never set aside as one that wasn't
    // (that left a monster mid-fight hitting a player whose clicks went to the next one).
    const worked = kind?.course ? "worked" : "interrupted";
    let idle = 0;
    let choreAt = -Infinity;
    while (!job.stoppedFlag) {
      await sleep(1);
      if (job.stoppedFlag) return "stopped";
      // Space and share checks wait for the kill. A supply or safety problem can interrupt it.
      const fighting = Boolean(kind?.fight) && active();
      if (job.levelUp || dialogueOpen(player) || hurtWithoutFood(player) || hungry(player)
        || shouldRestockFood(job) || slayerEscape.threats(job).length) break;
      if (!fighting && (free(player) === 0 || aheadOfShare(job, key))) break;
      // A Forestry event come up by the tree with something to do (a rainbow to stand in, logs for the beehive).
      if (job.chopping && forestryCalls(job)) break;
      // Something the kind does along the way (a finishing item used on a weak gargoyle), a click every 2 ticks at most.
      // The monster attacked is kept in mind: one left alive at 0 hitpoints is no longer the player's target.
      const chore = kind?.during?.(player, job.lastTarget);
      if (chore) {
        idle = 0;
        if (cycle() - choreAt >= 2) { send(job, chore); choreAt = cycle(); }
        continue;
      }
      idle = active() ? 0 : idle + 1;
      if (idle >= 2) break;
    }
    return (job.counts.get(key) ?? 0) > before ? "gathered" : worked;
  }

  /** Messages clicked past: a level-up's with its own Click here to continue (one after another: a skill's, then the
   *  combat level's), which lets the skill it paused carry on; any other dialogue with the chatbox's. False when one
   *  is still up after the clicks: it needs the player. */
  /**
   * The options an open options dialogue is offering, or null where it is not one of those: tsps shows them
   * either as a DialogueManager OptionDialogue or as a plugin's multi-chatbox prompt.
   */
  function dialogueOptions(player) {
    const prompt = MultiChatboxPrompt?.getPending?.(player);
    if (prompt) return { options: prompt.options ?? [], viaPrompt: true };
    const current = player.getDialogueManager?.()?.getCurrent?.();
    const options = core.OptionDialogue && current instanceof core.OptionDialogue ? current.getOptions?.() : null;
    return Array.isArray(options) ? { options, viaPrompt: false } : null;
  }
  /**
   * A yes-or-no box that asks whether to go on with the very thing the run was told to do is answered yes. The
   * game asks before alching something it thinks is valuable ("That item is considered valuable. Really cast
   * High Level Alchemy on it?" -- MagicOnItemPacketListener.confirmAlchemy), and a run that only knows how to
   * click Continue sat there until it gave up: "You stop auto-skilling: a message needs you.", with every rune
   * platebody still in the pack. The player ticked that row and pressed Start; this is them saying yes.
   * Anything else with options is still left to the player, as it was.
   */
  const GO_AHEAD = /^(proceed|yes\b|ok\b)/i;
  function answerGoAhead(job) {
    const { player } = job;
    const open = dialogueOptions(player);
    if (!open) return false;
    const at = open.options.findIndex((option) => GO_AHEAD.test(String(option ?? "").trim()));
    if (at < 0) return false;
    // Which packet picks an option depends on which widget the chatbox is showing, as the agent MCP's own
    // dialogue_choose has it: the options widget takes a continue carrying the option's number, anything else
    // takes a button on the chatbox group. The wrong one of the two closes the box WITHOUT choosing, which
    // looked exactly like the run answering and the alchemy still never happening.
    const groupId = player.getPacketSender().getChatboxGroupId();
    const onOptionsWidget = open.viaPrompt || groupId === (core.OptionDialogue?.OPTIONS_WIDGET_ID >>> 16);
    send(job, onOptionsWidget
      ? { type: "dialogue_continue", widgetId: MultiChatboxPrompt.OPTIONS_WIDGET_ID, childIndex: at + 1 }
      : { type: "widget_action", widgetId: groupId << 16, groupId, childId: 0, buttonNum: at + 1 });
    verbose(`${player.getUsername()} answers "${open.options[at]}"`);
    return true;
  }

  async function clickPastDialogue(job) {
    const { player } = job;
    let clicks = 0;
    let levelUps = 0;
    let answered = 0;
    while (!job.stoppedFlag) {
      if (answered < DIALOGUE_CLICKS && answerGoAhead(job)) {
        answered++;
      } else if (levelUpOpen(player) && levelUps < LEVEL_UP.clicks) {
        levelUps++;
        send(job, { type: "dialogue_continue", widgetId: (LEVEL_UP.group << 16) | LEVEL_UP.continue, childIndex: -1 });
      } else if (dialogueOpen(player) && !levelUpOpen(player) && clicks < (levelUps > 0 ? LEVEL_UP.clicks : DIALOGUE_CLICKS)) {
        clicks++;
        send(job, { type: "dialogue_continue", widgetId: player.getPacketSender().getChatboxGroupId() << 16, childIndex: -1 });
      } else break;
      await sleep(1);
    }
    return job.stoppedFlag || !(levelUpOpen(player) || dialogueOpen(player));
  }

  /** A full inventory: dropped (Drop when full), to the bank and back, or the end. Answers why not, or null. */
  async function whenFull(job, options) {
    const { player } = job;
    // Farming: the weeds dropped and the harvest noted first, where there's a leprechaun.
    if (job.farming && ((await dropWeeds(job)) || (await noteProduce(job))) && free(player) > 0) return null;
    if (job.drop) {
      const dropped = await dropGathered(job);
      if (job.stoppedFlag || dropped) return null;
      // Nothing to drop (full of gems, nests, the kit): to the bank, when there's one, else the end.
      if (!job.bank) return "Your inventory is full of things that aren't dropped (what you came with, and anything worth keeping), so you stop auto-skilling.";
    }
    // Leaving the falconry grounds returns a borrowed falcon, so a bank trip cannot resume the run.
    if (job.plan.picks.every(({ key }) => key.startsWith("falcon:"))) {
      return "You stop auto-skilling: your inventory is full. For Falconry, use Drop when full or bank the catch yourself.";
    }
    if (!job.bank || job.plan.whenFull === "stop") return "Your inventory is full, so you stop auto-skilling.";
    return bankTrip(job, job.bank, null, options);
  }

  /**
   * Drop when full: what the run gathered (the ores, the logs, the trout) dropped, never the kit, a stackable, anything
   * worth Always take's least, or a fight's loot -- and never anything the player picked up by their own hand while
   * the run was paused. Dropping destroys where banking doesn't, so a thing of theirs is kept (for the bank, or until
   * they take it) rather than thrown away for not being on the register. Answers whether anything was dropped.
   */
  async function dropGathered(job) {
    const { player } = job;
    if (job.fighting) return false;
    const produced = new Set([...job.produces.values()].flat());
    const gained = new Set(gainedIds(job));
    const least = supplies?.lootWorth(player) ?? 0;
    const drops = player.getInventory().getItems().map((item, slot) => {
      if (!item || item.getAmount() <= 0) return null;
      const id = item.getId();
      const definition = core.ItemDefinition.forId(id);
      if (id === core.ItemIdentifiers?.COINS || job.kit?.has(id) || job.keep.has(id) || scanner.toolIds.has(id)) return null;
      // Theirs, picked up by hand: kept, whatever else it looks like.
      if (job.byHand?.has(id)) return null;
      if (definition?.isStackable?.() || definition?.isNoted?.()) return null;
      if (least > 0 && (supplies?.worth(id, item.getAmount()) ?? 0) >= least) return null;
      return produced.has(id) || gained.has(id) ? { slot, id } : null;
    }).filter(Boolean);
    // Something of theirs is in the pack: said once, so a drop trip that keeps things says why it kept them.
    const theirs = [...(job.byHand ?? [])].filter((id) => player.getInventory().getAmount(id) > 0);
    if (theirs.length > 0 && !job.saidKept) {
      job.saidKept = true;
      const names = theirs.slice(0, 3).map((id) => core.ItemDefinition.forId(id)?.getName?.() ?? `item ${id}`);
      message(player, `You picked ${list(names)} up yourself, so ${theirs.length > 1 ? "they're" : "it's"} kept for the bank rather than dropped.`);
    }
    if (drops.length === 0) return false;
    show(job, "Dropping what was gathered.");
    for (let index = 0; index < drops.length; index++) {
      send(job, { type: "inventory_action", slot: drops[index].slot, itemId: drops[index].id, widgetId: INVENTORY_WIDGET, option: "Drop" });
      if ((index + 1) % DROPS_A_TICK === 0) await sleep(1);
      if (job.stoppedFlag) return true;
    }
    await sleep(1);
    show(job);
    return true;
  }

  /** Walks to the job's bank and opens it. Answers null when it's open, "stopped", or why not. */
  async function openBank(job, bank = job.bank) {
    const { player, plan } = job;
    const automatic = plan.whenFull === NEAREST_BANK;
    const seen = new Set([bank.key]);
    const candidates = [bank, ...(plan.fallbackBanks ?? [])];
    const failed = job.failedBanks ??= new Set();
    let firstError;
    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index];
      if (index > 0) {
        if (seen.has(candidate.key) || failed.has(candidate.key)) continue;
        seen.add(candidate.key);
      }
      const error = await tryOpenBank(job, candidate);
      if (error === "stopped" || job.stoppedFlag) return "stopped";
      if (!error) {
        if (index > 0) {
          if (job.bank === bank) job.bank = candidate;
          if (job.refuge === bank) job.refuge = candidate;
          message(player, `Auto-skill will bank at ${candidate.name ?? candidate.label}.`);
        }
        return null;
      }
      if (dialogueOpen(player) || (player.getInterfaceId?.() > 0)) return error;
      failed.add(candidate.key);
      firstError ??= error;
      if (index === 0 && automatic && !plan.fallbackBanks?.length) {
        candidates.push(...scanner.banks(player, tileOf(player.getLocation())).filter((each) => !each.locked && each.key !== bank.key).slice(0, 3));
      }
    }
    return firstError;
  }

  // Server custom (kofi, 2026-11-24): with a Teleport to house tablet carried, the Grand Exchange is the bank, reached
  // through the house (its jewellery box, nexus or portal), whenever that's quicker than walking to the chosen bank.
  const GE_TILE = { x: 3164, y: 3487, z: 0 };
  // A trip that has just banked at the GE: the run it starts doesn't go back there first (player -> cycle).
  const tripBanked = new WeakMap();
  const GE_LANDING = 25;
  function geBankFor(job, bank) {
    const { player } = job;
    if (job.managed || !travel.teleports?.hasHouseRoute?.(player)) return null;
    if (bank?.at && bank.at.z === 0 && chebyshev(bank.at, GE_TILE) <= 20) return null;
    const route = travel.teleports.houseRoute(player, GE_TILE);
    if (!route || chebyshev(route.teleport.tile, GE_TILE) > GE_LANDING) return null;
    const here = tileOf(player.getLocation());
    const ge = scanner.banks(player, GE_TILE, { radius: 20, max: 4 })
      .find((each) => !each.locked && !scanner.bankInfo?.(each, player, here)?.reason);
    if (!ge) return null;
    const walk = bank?.at ? chebyshev(here, bank.at) + (bank.at.z === here.z ? 0 : 10) : Infinity;
    // Server custom (kofi, 2026-11-25): counted as a round trip. A full bag at the anglerfish spots went to the GE
    // through the house every time (the house beat the short walk to Piscarilius' bank, but not the trip back): the
    // GE only when house there + back to the spot beats walking to the chosen bank and back.
    const spot = job.taskCamp ?? job.home ?? job.tripPlace ?? here;
    const back = chebyshev(GE_TILE, spot) + (spot.z === 0 ? 0 : 10);
    const backByBank = bank?.at ? chebyshev(bank.at, spot) + (bank.at.z === spot.z ? 0 : 10) : 0;
    return route.cost + back < walk + backByBank ? ge : null;
  }

  async function tryOpenBank(job, bank) {
    const { player } = job;
    const ge = geBankFor(job, bank);
    if (ge) bank = ge;
    const name = bank.name ?? bank.label.replace(/ \(.*\)$/, "");
    const from = tileOf(player.getLocation());
    const reason = scanner.bankInfo?.(bank, player, from)?.reason;
    if (reason) return `You stop auto-skilling: ${name} is unavailable. ${reason}.`;
    show(job, `Walking to ${name}.`);
    const automaticTaskBank = job.plan.whenFull === NEAREST_TASK_BANK;
    const ctx = automaticTaskBank ? { ...job.ctx, slayer: true } : job.ctx;
    const at = automaticTaskBank ? { ...bank.at, area: null } : bank.at;
    const there = await travel.walk(ctx, at, BANK_REACH, { far: Boolean(job.plan.bank), avoid: job.taskAvoid });
    if (there === "stopped" || ctx.stopped()) return "stopped";
    if (there !== "arrived") {
      const detail = /no way|no route/i.test(there) ? "" : ` ${there}`;
      return `You stop auto-skilling: couldn't reach ${name}.${detail} Choose another bank.`;
    }
    // The nearest booth that's standing, or a banker about. A bank listed by its bankers alone (no bots' map index) has
    // its booths looked for on the map here: a banker behind a counter can be out of reach from where the walk ends
    // (Edgeville's: "the bank wouldn't open").
    const here = tileOf(player.getLocation());
    let click = null;
    const listed = bank.booths.length ? bank.booths : (scanner.boothsNear?.(player, bank.at) ?? []);
    const booths = [...listed].sort((a, b) => chebyshev(a, here) - chebyshev(b, here));
    if (booths.length) {
      const booth = booths[0];
      const definition = core.ObjectDefinition.forPlayer(booth.id, player);
      const option = (definition?.getInteractions?.() ?? []).find((each) => each === "Bank" || each === "Use");
      if (option) click = { type: "object_option", id: booth.id, x: booth.x, y: booth.y, action: option };
    }
    if (!click) {
      for (const banker of bank.bankers) {
        const npc = (World.getNpcsNear(new core.Location(banker.x, banker.y, banker.z), 8) ?? []).find((each) => each.getId() === banker.npcId);
        const actions = npc?.getCurrentDefinition?.(player)?.getActions?.() ?? [];
        const clickType = actions.findIndex((action) => action?.toLowerCase() === "bank") + 1;
        if (npc && clickType) { click = { type: "npc_option", index: npc.getIndex(), clickType }; break; }
      }
    }
    if (!click) return "You stop auto-skilling: there's no one to bank with there.";
    show(job, `Banking at ${name}.`);
    send(job, click);
    let continued = false;
    for (let ticks = 0; ticks < BANK_OPEN_TICKS && !Bank.isOpen(player); ticks++) {
      await sleep(1);
      if (job.stoppedFlag) return "stopped";
      // Port Phasmatys presents a statement before quick-banking without ghostspeak. Continue the statement once.
      if (!continued && !Bank.isOpen(player) && dialogueOpen(player) && !dialogueOptions(player)) {
        send(job, { type: "dialogue_continue", widgetId: player.getPacketSender().getChatboxGroupId() << 16, childIndex: -1 });
        continued = true;
      }
    }
    if (!Bank.isOpen(player)) return "You stop auto-skilling: the bank wouldn't open.";
    return null;
  }

  async function openTaskBank(job, bank) {
    const unavailable = job.unavailableTaskBanks ??= new Set();
    let opened = null;
    for (let attempts = 0; bank && attempts < 4 && !job.stoppedFlag; attempts++) {
      opened = await openBank(job, bank);
      // A PIN screen or dialogue needs the player at this bank.
      if (!opened || opened === "stopped" || job.player.getInterfaceId?.() > 0 || dialogueOpen(job.player)) {
        return { bank, opened };
      }
      unavailable.add(bank.key);
      if (attempts < 3) bank = await chooseTaskBank(job, job.taskBankCamp);
    }
    return { bank, opened: job.stoppedFlag ? "stopped" : opened };
  }

  /**
   * A gathering run's bank trip (a full inventory, food, more jars, feathers or bait): the bank walked to and opened.
   * With Bank by itself (his ask 11-13, supplies.js), it banks: all but the kit in, the kit topped up. Without, the
   * banking's left to the player (his ask 11-10: "when it opens the bank, let me bank etc and when I close the bank it
   * returns and continues"), till they close it. Then back to where the run started, and on. Make runs bank by
   * themselves (their own trips). `why`: a trip away from danger (retreat), said first. Answers null, or why the run
   * stops.
   */
  async function bankTrip(job, bank = job.bank, why = null, { refillFood = false, returnHome = true } = {}) {
    const { player } = job;
    if (why) message(player, `${why}, so you run to the bank.`);
    // A Slayer food trip is independent of what the player chose for a full inventory.
    const slayerRefill = refillFood && job.slayerRun;
    const bankChoice = String(job.plan.whenFull ?? "");
    const automatic = bankChoice === NEAREST_TASK_BANK ||
      (slayerRefill && (!bankChoice.startsWith("bank:") || bankChoice === NEAREST_BANK));
    if (automatic && !bank) bank = await chooseTaskBank(job, taskHome(player));
    if (job.stoppedFlag) return null;
    if (!bank) return "You stop auto-skilling: no reachable bank was found.";
    let opened;
    if (automatic && job.taskBankCamp) {
      ({ bank, opened } = await openTaskBank(job, bank));
    } else {
      opened = await openBank(job, bank);
    }
    if (opened === "stopped") return null;
    if (opened) return opened;
    await takeHouseTablets(job);
    if (job.stoppedFlag) return null;
    if (job.autoBank || slayerRefill) {
      const trouble = await bankByItself(job);
      if (job.stoppedFlag) return null;
      if (job.slayerCompleted) {
        // A delayed last kill can finish the task while the player is already banking.
        const key = completionBankKey(job.plan);
        job.slayerBanked = !trouble && !job.kill && (key === NEAREST_BANK || key === NEAREST_TASK_BANK || job.bank?.key === key);
        return null;
      }
      if (needsBankSpace(job)) return "You stop auto-skilling: your inventory is still full after banking (is your bank full?).";
    } else {
      const handed = await handTheBankOver(job, bank, why);
      if (handed) return handed;
      if (job.stoppedFlag) return null;
    }
    // Food taken: eaten up to where it's safe before going back. None, and still hurt: the run ends here, at the bank.
    while (!job.stoppedFlag && hungry(player)) await eat(job);
    if (job.stoppedFlag) return null;
    if (job.slayerCompleted) return null;
    if ((job.autoBank || slayerRefill) && outOfFood(job)) return "You stop auto-skilling: the bank couldn't replenish your food.";
    if (hurtWithoutFood(player)) return "You stop auto-skilling: you're still hurt, with no food. Take some from the bank to carry on.";
    if (!returnHome) { show(job); return null; }
    if (job.fighting && scanner.combatKit) {
      for (const { key } of job.plan.picks) {
        if (!key.startsWith("fight:")) continue;
        const { reason } = scanner.combatKit(player, key, job.taskCamp ?? job.home);
        if (reason) return `You stop auto-skilling: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}.`;
      }
    }
    show(job, "Walking back.");
    const back = await travel.walk(job.ctx, job.home, 1);
    if (back === "stopped") return null;
    if (back !== "arrived") return `You stop auto-skilling: ${back.charAt(0).toLowerCase()}${back.slice(1)}`;
    show(job);
    return null;
  }

  /**
   * Server custom (kofi, 2026-11-24): a trip set off with no Teleport to house tablet in the pack: the nearest bank, when
   * the bank holds some and the walk to `place` is a long one (teleports.js's MIN_SAVING, 50 tiles), else null.
   */
  const TABLET_TRIP_MIN = 50;
  function houseTabletBankFor(job, place) {
    const { player } = job;
    const id = travel.teleports?.HOUSE_TABLET_ID;
    if (job.managed || !Number.isInteger(id) || !travel.teleports.enabled?.(player)) return null;
    if (player.getInventory().getAmount(id) > 0) return null;
    const here = tileOf(player.getLocation());
    if (place && place.z === here.z && chebyshev(here, place) < TABLET_TRIP_MIN) return null;
    let banked = false;
    try { banked = Bank.layout(player).some((entry) => entry?.item?.getId?.() === id && entry.item.getAmount() > 0); } catch { banked = false; }
    if (!banked) return null;
    const bank = scanner.banks(player, here).find((each) => !each.locked && !scanner.bankInfo?.(each, player, here)?.reason) ?? null;
    if (!bank || (place && place.z === bank.at.z && chebyshev(here, bank.at) >= chebyshev(here, place))) return null;
    return bank;
  }

  /**
   * Server custom (kofi, 2026-11-24): with teleports on (teleports.js), a bank trip with no Teleport to house tablet in
   * the pack takes up to 5 from the bank, so the walk back can start at the house.
   */
  async function takeHouseTablets(job) {
    const { player } = job;
    const id = travel.teleports?.HOUSE_TABLET_ID;
    if (!Number.isInteger(id) || !travel.teleports.enabled(player) || player.getInventory().getAmount(id) > 0) return;
    // Server custom (kofi, 2026-11-25): bots don't use houses for now (teleports.js BOTS_USE_HOUSE).
    if (player.isPlayerBot?.() === true) return;
    if (free(player) <= 0) return;
    const clicks = withdrawClicks(player, id, 5);
    if (!clicks) return;
    await noteMode(job, false);
    for (const click of clicks) send(job, click);
    await sleep(2);
  }

  /** The bank, open, left to the player till they close it. Answers null, or why the run stops. */
  async function handTheBankOver(job, bank, why) {
    const { player } = job;
    message(player, "Bank what you like. Close the bank to carry on auto-skilling.");
    show(job, "Bank what you like, then close the bank to carry on.");
    // Where the run hands over to the player: the bank's open, and it waits for them to close it.
    notifier.notify(player, "bank", `${runTitle(job)}: at the bank`, why
      ? `${why}, so you ran to ${bank.label.replace(/ \(.*\)$/, "")}. Take food, then close the bank to carry on.`
      : `Your inventory's full at ${bank.label.replace(/ \(.*\)$/, "")}. Bank, then close the bank to carry on.`);
    while (!job.stoppedFlag && Bank.isOpen(player)) await sleep(1);
    if (job.stoppedFlag) return null;
    if (needsBankSpace(job)) return "You stop auto-skilling: your inventory is still full after banking. Leave a space for what you gather.";
    return null;
  }

  /** The bank's withdraw-as-note switch set (`on`). */
  async function noteMode(job, on) {
    const { player } = job;
    if (typeof player.withdrawAsNote !== "function" || player.withdrawAsNote() === on) return;
    send(job, { type: "widget_action", widgetId: (Bank.MAIN_INTERFACE_ID << 16) | Bank.NOTE_CHILD, groupId: Bank.MAIN_INTERFACE_ID, childId: Bank.NOTE_CHILD, buttonNum: 1 });
    await until(job, () => player.withdrawAsNote() === on || !Bank.isOpen(player), BANK_UPDATE_TICKS);
  }

  /**
   * Bank by itself (supplies.js), with the bank open: everything but the kit in (a Deposit-All a kind: the ores, the
   * logs, the loot), the kit topped up from the bank (the feathers, the bait, the food and potions picked), and the
   * bank shut. What the bank is out of is said.
   */
  async function bankByItself(job) {
    const { player } = job;
    const kit = job.kit ?? new Map();
    addCombatKit(job, kit);
    show(job, "Banking.");
    // The kinds to put in, by id: a Deposit-All takes a whole kind, which shifts every slot after it, so each one's
    // slot is looked up again as it goes in rather than taken from one reading of the pack (a thing in a late slot --
    // loot, or something the player picked up by hand -- was deposited by its old slot and stayed behind).
    const deposits = [];
    const seen = new Set();
    player.getInventory().getItems().forEach((item) => {
      if (!item || item.getAmount() <= 0 || seen.has(item.getId())) return;
      const id = item.getId();
      seen.add(id);
      // Theirs, picked up by hand while the run was paused: banked with the rest, which is the whole point of it
      // (his 11-13 ask). The kit's own amounts still win, so food they took stays food they carry.
      if (job.byHand?.has(id) && !kit.has(id) && !job.keep.has(id)) {
        deposits.push(id);
        return;
      }
      if (!job.clearTools && scanner.toolIds.has(id) && !kit.has(id) && job.carried.has(id)) return;
      if (job.keep.has(id)) return;
      // Server custom (kofi, 2026-11-24): the house tablets and teleport tablets stay in the pack (teleports.js).
      if (!kit.has(id) && travel.teleports?.keeps?.(player, id, job.carried)) return;
      if (kit.has(id) && player.getInventory().getAmount(id) <= kit.get(id)) return;
      deposits.push(id);
    });
    for (let index = 0; index < deposits.length; index++) {
      const id = deposits[index];
      const slot = slotOf(player, id);
      if (slot < 0) continue;
      send(job, {
        type: "widget_action", widgetId: (Bank.SIDE_INTERFACE_ID << 16) | Bank.SIDE_ITEMS_CHILD, groupId: Bank.SIDE_INTERFACE_ID,
        childId: Bank.SIDE_ITEMS_CHILD, slot, itemId: id, buttonNum: 1, option: "Deposit-All",
      });
      // A tick between each, so the pack has really given the kind up before the next one's slot is read.
      await sleep(1);
      if (job.stoppedFlag) return;
    }
    await sleep(1);
    if (job.stoppedFlag) return;
    if (job.slayerCompleted && deposits.some((id) => slotOf(player, id) >= 0))
      return "Your Slayer task is complete, but some loot couldn't be deposited. Check your bank space and resume.";
    const noting = job.slayerCompleted ? (job.slayerBankNoting ??= player.withdrawAsNote?.() === true)
      : player.withdrawAsNote?.() === true;
    await noteMode(job, false);
    const out = [];
    for (const [id, want] of kit) {
      // A tool the run wielded for its special attack (toolSpecial) is held, not missing.
      const held = player.getInventory().getAmount(id) + (player.getEquipment?.()?.contains?.(id) ? 1 : 0);
      const stackable = core.ItemDefinition.forId(id)?.isStackable?.();
      const room = free(player);
      const short = Math.min(want - held, stackable && (held > 0 || room > 0) ? Infinity : room);
      if (short <= 0) continue;
      // Fishing's bait and feathers (stackable): all the bank has, so a few carried at the start last.
      const bait = scanner.toolIds.has(id) && stackable;
      const clicks = withdrawClicks(player, id, bait ? Infinity : short);
      if (!clicks) {
        out.push(core.ItemDefinition.forId(id)?.getName?.() ?? "something");
        continue;
      }
      for (const click of clicks) send(job, click);
      await sleep(1);
      if (job.stoppedFlag) return;
    }
    await noteMode(job, noting);
    if (job.stoppedFlag) return;
    if (job.slayerCompleted && !Bank.isOpen(player))
      return "The bank closed before your Slayer supplies were ready. Resume to finish banking.";
    if (out.length) message(player, `Your bank has no more ${list(out.slice(0, 4).map((name) => name.toLowerCase()))}.`);
    send(job, { type: "interface_close" });
    await sleep(1);
  }

  /**
   * Away from danger: hurt with no food left, or a monster the run won't fight (a boss, one much stronger, one the
   * player can't get at). To the run's bank, else the one nearest where it started, for the player to bank (take food)
   * and close it to carry on; with no bank about, the run stops. The run used to stop where it stood, leaving the player
   * to whatever was hitting them (Gunthor the brave killed one with food in their pack). Answers null, or why it stops.
   */
  async function retreat(job, why) {
    const bank = job.bank ?? job.refuge ?? null;
    if (job.slayerRun && !hasCombatFood(job)) return bankTrip(job, bank, why, { refillFood: true });
    if (!bank) return `You stop auto-skilling: ${why.charAt(0).toLowerCase()}${why.slice(1)}.`;
    return bankTrip(job, bank, why);
  }

  // ---- The Ectofuntus (make.js's ectofuntus recipes): bones ground, buckets filled, both worshipped ----

  /** One trip from the bank: the bones ground at the grinder upstairs, the buckets filled at the pool at the bottom of the
   *  basement, a worship at the Ectofuntus each. Answers "ok", or why it stops. */
  async function ectoTrip(job, recipe) {
    const { player } = job;
    const E = recipe.ectofuntus;
    const I = core.ItemIdentifiers;
    const count = (id) => player.getInventory().getAmount(id);
    const POOLS = [I.BUCKET_OF_SLIME && core.ObjectIdentifiers?.POOL_OF_SLIME, core.ObjectIdentifiers?.POOL_OF_SLIME_2,
      core.ObjectIdentifiers?.POOL_OF_SLIME_3, core.ObjectIdentifiers?.POOL_OF_SLIME_4].filter(Number.isInteger);
    const walkTo = async (tile, label, reach = 1) => {
      show(job, label);
      const went = await travel.walk(job.ctx, tile, reach);
      show(job);
      if (went === "stopped") return "stopped";
      return went === "arrived" ? null : `${went.charAt(0).toLowerCase()}${went.slice(1)}`;
    };
    /** The nearest object of `ids` within `radius` of `tile`, or null. */
    const objectNear = (ids, tile, radius = 8) => {
      let best = null;
      core.RegionManager.getClipping(tile.x, tile.y, tile.z, null);
      for (let x = tile.x - radius; x <= tile.x + radius; x++) {
        for (let y = tile.y - radius; y <= tile.y + radius; y++) {
          for (const object of core.MapObjects.mapObjects.get(core.MapObjects.getHash(x, y, tile.z)) ?? []) {
            const at = object.getLocation();
            if (at.getX() !== x || at.getY() !== y || !ids.includes(object.getId())) continue;
            const distance = chebyshev({ x, y }, tile);
            if (!best || distance < best.distance) best = { id: object.getId(), x, y, z: tile.z, distance };
          }
        }
      }
      return best;
    };
    /** Waits while `value` keeps changing (a bone ground, a bucket filled), until it's 0 or nothing has for a while. */
    const waitOn = async (value) => {
      let last = value();
      let idle = 0;
      for (let ticks = 0; ticks < ECTO_TICKS && !job.stoppedFlag && last > 0; ticks++) {
        await sleep(1);
        if (job.levelUp || dialogueOpen(player)) { job.levelUp = false; if (!(await clickPastDialogue(job))) break; }
        const now = value();
        if (now !== last) { last = now; idle = 0; } else if (++idle >= ECTO_IDLE_TICKS) break;
      }
    };
    // The grinder upstairs: the bones on its loader, the round going on by itself while bones and pots last.
    if (count(E.bone) > 0 && count(I.POT) > 0) {
      const trouble = await walkTo(E.grinder, "Walking to the bone grinder.");
      if (trouble) return trouble;
      const loader = objectNear([core.ObjectIdentifiers?.LOADER].filter(Number.isInteger), E.loader, 3);
      if (!loader) return "the grinder's loader isn't there.";
      show(job, "Grinding the bones.");
      send(job, { type: "item_on_object", objectId: loader.id, x: loader.x, y: loader.y, itemId: E.bone, slot: slotOf(player, E.bone), widgetId: maker.itemsWidget });
      // Waited on by the pots (a bone's in the hopper before its pot is filled): until they're gone, or nothing comes.
      await waitOn(() => count(I.POT));
      show(job);
    }
    if (job.stoppedFlag) return "stopped";
    // The pool of slime at the bottom of the basement: a bucket on it fills them all.
    if (count(I.BUCKET) > 0 && count(E.bonemeal) > count(I.BUCKET_OF_SLIME)) {
      // The trapdoor down opened first when it's shut (the route knows it open: Climb-down).
      const shut = core.ObjectIdentifiers?.TRAPDOOR_67 ?? E.trapdoorShut;
      const trapdoor = Number.isInteger(shut) ? objectNear([shut], E.trapdoor, 2) : null;
      if (trapdoor) {
        const near = await walkTo(E.trapdoor, "Walking to the trapdoor.");
        if (near) return near;
        send(job, { type: "object_option", id: trapdoor.id, x: trapdoor.x, y: trapdoor.y, action: "Open" });
        // It swaps to the open trapdoor a few ticks after the click (the walk to it, then the animation).
        for (let ticks = 0; ticks < ECTO_OPEN_TICKS && !job.stoppedFlag && objectNear([shut], E.trapdoor, 0); ticks++) await sleep(1);
        if (objectNear([shut], E.trapdoor, 0)) return "the trapdoor down to the pool of slime won't open.";
      }
      const trouble = await walkTo(E.pool, "Walking down to the pool of slime.", 0);
      if (trouble) return trouble;
      // The pool is a whole floor of slime tiles, and only one beside the player takes a bucket ("You can't reach that!"
      // past it): a step along the edge, not across a corner.
      const here = tileOf(player.getLocation());
      const pool = [[-1, 0], [1, 0], [0, -1], [0, 1]].map(([dx, dy]) => objectNear(POOLS, { x: here.x + dx, y: here.y + dy, z: here.z }, 0))
        .find(Boolean);
      if (!pool) return "the pool of slime isn't there.";
      show(job, "Filling the buckets with slime.");
      const slime = count(I.BUCKET_OF_SLIME);
      send(job, { type: "item_on_object", objectId: pool.id, x: pool.x, y: pool.y, itemId: I.BUCKET, slot: slotOf(player, I.BUCKET), widgetId: maker.itemsWidget });
      await waitOn(() => count(I.BUCKET));
      show(job);
      if (count(I.BUCKET_OF_SLIME) === slime && !job.stoppedFlag) return "no bucket would fill at the pool of slime.";
    }
    if (job.stoppedFlag) return "stopped";
    // The Ectofuntus: a worship a click, while there's slime and bonemeal (its unclaimed tokens claimed first when it's
    // about full: a ghost disciple, with a ghostspeak amulet).
    if (count(I.BUCKET_OF_SLIME) === 0 || count(E.bonemeal) === 0) { job.fruitless++; return "ok"; }
    const trouble = await walkTo(E.worship, "Walking to the Ectofuntus.");
    if (trouble) return trouble;
    const fountain = objectNear([core.ObjectIdentifiers?.ECTOFUNTUS].filter(Number.isInteger), E.fountain, 3);
    if (!fountain) return "the Ectofuntus isn't there.";
    const tokens = () => Number(player.getAttribute?.("ectofuntus:tokens")) || 0;
    let worshipped = 0;
    let misses = 0;
    while (!job.stoppedFlag && count(I.BUCKET_OF_SLIME) > 0 && count(E.bonemeal) > 0 && misses < ECTO_MISSES) {
      if (tokens() + ECTO_TOKENS_EACH > ECTO_TOKENS_HELD && !(await claimEctoTokens(job))) {
        return "the Ectofuntus holds all the ecto-tokens it can: claim them from a ghost disciple (with a ghostspeak amulet).";
      }
      const before = count(E.bonemeal);
      send(job, { type: "object_option", id: fountain.id, x: fountain.x, y: fountain.y, action: "Worship" });
      await sleep(ECTO_WORSHIP_TICKS);
      if (job.levelUp || dialogueOpen(player)) { job.levelUp = false; await clickPastDialogue(job); }
      if (count(E.bonemeal) < before) { worshipped += before - count(E.bonemeal); misses = 0; } else misses++;
    }
    if (worshipped > 0) credit(job, recipe, worshipped);
    else job.fruitless++;
    return job.stoppedFlag ? "stopped" : "ok";
  }

  // ---- Pyre ships (make.js's pyre recipes): a ship a log and chewed bones, on the free pyre sites by Otto's Grotto ----

  /** The ships carried for, one after another on the nearest free site: built, loaded, lit. Answers "ok", or why it stops. */
  async function pyreTrip(job, recipe) {
    const { player } = job;
    const P = recipe.pyre;
    const count = (id) => player.getInventory().getAmount(id);
    const at = (object) => ({ x: object.getLocation().getX(), y: object.getLocation().getY(), z: object.getLocation().getZ() });
    /** The objects of `id` within `radius` of `tile`, nearest first. */
    const near = (id, tile, radius) => {
      core.RegionManager.getClipping(tile.x, tile.y, tile.z, null);
      const found = [];
      for (let x = tile.x - radius; x <= tile.x + radius; x++) {
        for (let y = tile.y - radius; y <= tile.y + radius; y++) {
          for (const each of core.MapObjects.mapObjects.get(core.MapObjects.getHash(x, y, tile.z)) ?? []) {
            const where = each.getLocation();
            if (where.getX() === x && where.getY() === y && each.getId() === id) found.push(each);
          }
        }
      }
      const here = tileOf(player.getLocation());
      return found.sort((a, b) => chebyshev(at(a), here) - chebyshev(at(b), here));
    };
    const on = (tile, id) => near(id, tile, 0)[0] ?? null;
    const use = (object, itemId) => send(job, { type: "item_on_object", objectId: object.getId(), x: object.getLocation().getX(),
      y: object.getLocation().getY(), itemId, slot: slotOf(player, itemId), widgetId: maker.itemsWidget });
    let lit = 0;
    // A site that refused (someone's ship beside it, or still on it): let be a while.
    job.badPyres ??= new Map();
    const shipBy = (tile) => P.ships.some((id) => near(id, tile, 1).length > 0);
    const freeSites = () => near(P.site, P.at, PYRE_RADIUS).filter((each) => !shipBy(at(each)) && (job.badPyres.get(`${at(each).x},${at(each).y}`) ?? 0) <= cycle());
    while (!job.stoppedFlag && count(P.log) > 0 && count(P.bones) > 0) {
      const site = freeSites()[0];
      if (!site) {
        // Every site has a ship on it or by it: they float off in a few ticks.
        show(job, "Waiting for a free pyre site.");
        if (!(await until(job, () => freeSites().length > 0, PYRE_WAIT_TICKS))) break;
        continue;
      }
      const tile = at(site);
      show(job, "Building a pyre ship.");
      use(site, P.log);
      if (!(await until(job, () => Boolean(on(tile, P.boat)), PYRE_TICKS))) { job.badPyres.set(`${tile.x},${tile.y}`, cycle() + PYRE_WAIT_TICKS); continue; }
      show(job, "Putting the bones on the ship.");
      use(on(tile, P.boat), P.bones);
      if (!(await until(job, () => Boolean(on(tile, P.loaded)), PYRE_TICKS))) return "the bones wouldn't go on the pyre ship.";
      show(job, "Lighting the pyre ship.");
      use(on(tile, P.loaded), P.tinderbox);
      if (!(await until(job, () => !on(tile, P.loaded), PYRE_TICKS))) return "the pyre ship wouldn't light.";
      if (dialogueOpen(player) || job.levelUp) { job.levelUp = false; await clickPastDialogue(job); }
      lit++;
    }
    show(job);
    if (lit > 0) credit(job, recipe, lit);
    else job.fruitless++;
    return job.stoppedFlag ? "stopped" : "ok";
  }

  // ---- Ralos' Rise (make.js's ralos recipes): bones and wine blessed, the bones broken into shards, the shards offered ----

  /** One trip from the bank: everything blessed on Ralos' Rise, the bones broken into shards, the shards sacrificed at the
   *  Teomat's libation bowl. Answers "ok", or why it stops. */
  async function ralosTrip(job, recipe) {
    const { player } = job;
    const R = recipe.ralos;
    const count = (id) => player.getInventory().getAmount(id);
    const object = (id, tile, radius) => {
      core.RegionManager.getClipping(tile.x, tile.y, tile.z, null);
      let best = null;
      for (let x = tile.x - radius; x <= tile.x + radius; x++) {
        for (let y = tile.y - radius; y <= tile.y + radius; y++) {
          for (const each of core.MapObjects.mapObjects.get(core.MapObjects.getHash(x, y, tile.z)) ?? []) {
            const at = each.getLocation();
            if (at.getX() === x && at.getY() === y && each.getId() === id) best ??= each;
          }
        }
      }
      return best;
    };
    const walkTo = async (tile, label) => {
      show(job, label);
      const went = await travel.walk(job.ctx, tile, RALOS_REACH);
      show(job);
      if (went === "stopped") return "stopped";
      return went === "arrived" ? null : `${went.charAt(0).toLowerCase()}${went.slice(1)}`;
    };
    const click = (found, action) => send(job, { type: "object_option", id: found.getId(), x: found.getLocation().getX(), y: found.getLocation().getY(), action });
    /** Waits while `value` keeps changing, until it's 0 or nothing has for a while. */
    const waitOn = async (value) => {
      let last = value();
      let idle = 0;
      for (let ticks = 0; ticks < RALOS_TICKS && !job.stoppedFlag && last > 0; ticks++) {
        await sleep(1);
        if (job.levelUp || dialogueOpen(player)) { job.levelUp = false; if (!(await clickPastDialogue(job))) break; }
        const now = value();
        if (now !== last) { last = now; idle = 0; } else if (++idle >= RALOS_IDLE_TICKS) break;
      }
    };
    const offered = count(R.bone);
    // The exposed altar on the summit: Bless, everything blessable carried at once.
    if (count(R.bone) > 0 || count(R.wine) > 0) {
      const trouble = await walkTo(R.altar, "Walking up Ralos' Rise to the exposed altar.");
      if (trouble) return trouble;
      const altar = [core.ObjectIdentifiers?.EXPOSED_ALTAR, core.ObjectIdentifiers?.EXPOSED_ALTAR_2, core.ObjectIdentifiers?.EXPOSED_ALTAR_3]
        .filter(Number.isInteger).map((id) => object(id, R.altar, 3)).find(Boolean);
      if (!altar) return "the exposed altar isn't there.";
      show(job, "Blessing the bones and the wine.");
      click(altar, "Bless");
      await until(job, () => count(R.bone) === 0 && count(R.wine) === 0, RALOS_START_TICKS);
      show(job);
      if (count(R.bone) > 0) return "the exposed altar wouldn't bless the bones.";
    }
    if (job.stoppedFlag) return "stopped";
    // The blessed bones broken down with the chisel, one every 4 ticks till they're gone.
    if (count(R.blessed) > 0) {
      const slot = slotOf(player, R.blessed);
      show(job, "Breaking the blessed bones into shards.");
      send(job, { type: "inventory_action", slot, itemId: R.blessed, widgetId: INVENTORY_WIDGET, option: "Break-down" });
      await waitOn(() => count(R.blessed));
      show(job);
      if (count(R.blessed) > 0) return "the blessed bones wouldn't break down.";
    }
    if (job.stoppedFlag) return "stopped";
    // The libation bowl: filled when it's dry, then the shards sacrificed (it goes on by itself while there are shards,
    // a blessed jug carried refilling it).
    if (count(R.shard) > 0) {
      const trouble = await walkTo(R.bowl, "Walking to the Teomat's libation bowl.");
      if (trouble) return trouble;
      // 53018: the bowl the map places, a nameless parent its four "Libation bowl" variants name.
      const bowl = [53018, core.ObjectIdentifiers?.LIBATION_BOWL, core.ObjectIdentifiers?.LIBATION_BOWL_2, core.ObjectIdentifiers?.LIBATION_BOWL_3, core.ObjectIdentifiers?.LIBATION_BOWL_4]
        .filter(Number.isInteger).map((id) => object(id, R.bowl, 3)).find(Boolean);
      if (!bowl) return "the libation bowl isn't there.";
      const charge = () => Number(player.getAttribute?.(R.charge)) || 0;
      if (charge() === 0 && count(R.blessedWine) > 0) {
        show(job, "Filling the libation bowl with blessed wine.");
        click(bowl, "Fill");
        // The walk round to the bowl's near side first, then the fill.
        await until(job, () => charge() > 0, RALOS_FILL_TICKS);
      }
      if (charge() === 0) return "the libation bowl is dry, with no blessed wine to fill it.";
      // Filled, it sacrifices by itself every 4 ticks (a blessed jug carried refilling it): a click starts it at once.
      show(job, "Sacrificing the shards.");
      click(bowl, "Sacrifice");
      await waitOn(() => count(R.shard));
      show(job);
    }
    if (job.stoppedFlag) return "stopped";
    const done = offered - count(R.bone) - count(R.blessed);
    // Counted by the bone (a set is a jug's worth of them).
    if (done > 0 && count(R.shard) === 0) credit(job, { ...recipe, inputs: [{ id: R.bone, per: 1 }], makes: 1 }, done);
    else job.fruitless++;
    return "ok";
  }

  /** The Ectofuntus' unclaimed ecto-tokens claimed from the nearest ghost disciple (Talk-to, the lines clicked past).
   *  True when it held fewer after. */
  async function claimEctoTokens(job) {
    const { player } = job;
    const before = Number(player.getAttribute?.("ectofuntus:tokens")) || 0;
    const disciple = (World.getNpcsNear(player.getLocation(), 15) ?? [])
      .find((npc) => (npc.getCurrentDefinition?.(player)?.getName?.() ?? npc.getDefinition?.()?.getName?.()) === "Ghost disciple");
    if (!disciple) return false;
    show(job, "Claiming the ecto-tokens.");
    const actions = disciple.getCurrentDefinition?.(player)?.getActions?.() ?? [];
    send(job, { type: "npc_option", index: disciple.getIndex(), clickType: Math.max(1, actions.indexOf("Talk-to") + 1) });
    for (let ticks = 0; ticks < START_TICKS && !job.stoppedFlag; ticks++) {
      await sleep(1);
      if (dialogueOpen(player)) await clickPastDialogue(job);
      if ((Number(player.getAttribute?.("ectofuntus:tokens")) || 0) < before) break;
    }
    show(job);
    return (Number(player.getAttribute?.("ectofuntus:tokens")) || 0) < before;
  }

  // ---- The house's altar (build.js): bones offered on it, the servant un-noting more ----

  /** One step at the altar: the bones carried offered (the game repeats it), or more fetched. Answers null, or why the
   *  run ends. */
  async function altarStep(job, kind) {
    const { player } = job;
    const altar = kind.altarOf(player);
    if (!altar) return "the altar isn't here";
    if (kind.carried(player) === 0) {
      const fetched = await servantRun(job, kind);
      if (typeof fetched === "string") return fetched;
      if (fetched) return null;
      // Server custom (kofi, 2026-11-24): no servant: out by the portal, the noted bones un-noted at Phials (5 coins
      // each), and back in to the altar, as players do.
      const unnoted = await phialsRun(job, kind);
      if (typeof unnoted === "string") return unnoted;
      return unnoted ? null : `you're out of ${kind.name}`;
    }
    const slot = slotOf(player, kind.bone);
    const before = kind.carried(player);
    show(job);
    send(job, { type: "item_on_object", objectId: altar.id, x: altar.x, y: altar.y, itemId: kind.bone, slot, widgetId: INVENTORY_WIDGET });
    let last = before;
    let idle = 0;
    for (let ticks = 0; ticks < OFFER_TICKS && !job.stoppedFlag; ticks++) {
      await sleep(1);
      if (job.levelUp || dialogueOpen(player)) {
        job.levelUp = false;
        if (!(await clickPastDialogue(job))) break;
        idle = 0;
        continue;
      }
      const now = kind.carried(player);
      if (now < last) {
        job.total += last - now;
        job.counts.set(job.current, (job.counts.get(job.current) ?? 0) + last - now);
        job.lastGathered = cycle();
        last = now;
        idle = 0;
        continue;
      }
      if (now === 0 || ++idle >= OFFER_IDLE_TICKS) break;
    }
    return last < before ? null : "the altar took no bones";
  }

  // ---- The Motherlode Mine (motherlode.js): pay-dirt mined, put in the hopper, the sack collected and banked ----

  async function mineApproach(job, target) {
    if (target.approach) return travel.walk(job.ctx, target.approach, 0);
    return travel.walkToObject(job.ctx, target);
  }

  async function useMineStation(job, stations, done, ticks = MLM_WALK_TICKS) {
    for (const station of stations) {
      if (job.stoppedFlag || done()) break;
      if (await mineApproach(job, station) !== "arrived") continue;
      if (job.stoppedFlag || done()) break;
      const { id, x, y, action } = station;
      send(job, { type: "object_option", id, x, y, action });
      await until(job, done, ticks);
      if (dialogueOpen(job.player)) await clickPastDialogue(job);
    }
    return done();
  }

  /** One step in the mine. Answers null, or why the run ends. */
  // ---- Server custom (kofi, 2026-11-24): the Gemstone Crab (gemcrab.js) ----
  // Getting there: by quetzal to Tal Teklan every time (site 12, Renu at 1225,3088), then the mine nearest it, whose
  // cave goes on to wherever the crab is. A player already by a mine just uses that mine's cave.
  const GEM_CRAB_QUETZAL_SITE = 12;
  const TAL_TEKLAN = { x: 1225, y: 3088 };
  const GEM_CRAB_NEAR_MINE = 60;
  function gemCrabMineFor(here, mines) {
    const by = (tile) => [...mines].sort((a, b) => chebyshev(tile, { x: a.exit[0], y: a.exit[1] }) - chebyshev(tile, { x: b.exit[0], y: b.exit[1] }))[0];
    const close = by(here);
    if (here.z === 0 && chebyshev(here, { x: close.exit[0], y: close.exit[1] }) <= GEM_CRAB_NEAR_MINE) return close;
    return by(TAL_TEKLAN);
  }
  /**
   * One step at the Gemstone Crab: attacked (in the run's training style) and fought while it's up; its shell mined when
   * the player may (a pickaxe and a free slot); once it's gone, through the nearest cave to where it rises next; from
   * further off, the walk to its mine. Answers null, or why not.
   */
  async function gemCrabStep(job, kind) {
    const { player } = job;
    const G = kind.gemcrab;
    const s = G.state();
    if (!s) return "the Gemstone Crab isn't on this world";
    const here = tileOf(player.getLocation());
    const near = (npc, radius) => Boolean(npc) && npc.getLocation().getZ() === here.z && chebyshev(tileOf(npc.getLocation()), here) <= radius;
    const crab = G.crab();
    if (near(crab, 20)) {
      trainAs(job);
      if (player.getCombat?.()?.getTarget?.() !== crab) {
        show(job, "Attacking the Gemstone Crab.");
        send(job, { type: "npc_option", index: crab.getIndex(), clickType: G.attackClick() });
        if (!(await until(job, () => player.getCombat?.()?.getTarget?.() === crab || G.crab() !== crab, START_TICKS))) {
          job.gemCrabMisses = (job.gemCrabMisses ?? 0) + 1;
          if (job.gemCrabMisses >= 5) return "couldn't attack the Gemstone Crab";
          return null;
        }
      }
      job.gemCrabMisses = 0;
      show(job, "Training on the Gemstone Crab.");
      job.lastGathered = cycle();
      await sleep(5);
      return null;
    }
    // Its shell: three uncut gems for each of its top damage dealers, once.
    const shell = s.shell;
    const name = player.getUsername?.();
    if (shell?.npc && near(shell.npc, 20) && shell.eligible?.has?.(name) && !shell.claimed?.has?.(name) && free(player) > 0
      && require(require("node:path").join(__dirname, "..", "..", "skills", "Mining.plugin")).findBestPickaxe?.(player)) {
      show(job, "Mining the Gemstone Crab's shell.");
      send(job, { type: "npc_option", index: shell.npc.getIndex(), clickType: G.mineClick() });
      await until(job, () => shell.claimed?.has?.(name) || s.shell !== shell, START_TICKS);
      return null;
    }
    // Gone: through the cave by this mine, to the one it's at now or rises at next.
    const target = G.targetSpot();
    const cave = G.caveNear(here, 25);
    if (cave >= 0 && target >= 0 && cave !== target) {
      const [x, y] = G.spots()[cave].cave;
      show(job, "Crawling through the cave after the Gemstone Crab.");
      send(job, { type: "object_option", id: G.CAVE, x, y, action: "Crawl-through" });
      const [ex, ey] = G.spots()[target].exit;
      await until(job, () => chebyshev(tileOf(player.getLocation()), { x: ex, y: ey }) <= 3, START_TICKS);
      return null;
    }
    // Waiting for it to rise here, or walking: to the nearest mine (its cave goes on to the crab's), not across the
    // forest to the crab's own (kofi 16:27: it ran the whole way instead of using the tunnel).
    const spot = here.z === 0 && G.spotAt(here) >= 0 && target >= 0 ? G.spots()[target] : gemCrabMineFor(here, G.spots());
    const goal = { x: spot.exit[0], y: spot.exit[1], z: 0 };
    if (chebyshev(here, goal) > 12 || here.z !== 0) {
      show(job, "Walking to the Gemstone Crab.");
      job.ctx.quetzalSite = GEM_CRAB_QUETZAL_SITE;
      let went;
      try { went = await travel.walk(job.ctx, goal, 3, { far: true }); } finally { job.ctx.quetzalSite = undefined; }
      if (went !== "arrived" && went !== "stopped") return `couldn't get to the Gemstone Crab: ${String(went).replace(/\.$/, "").toLowerCase()}`;
      return null;
    }
    show(job, "Waiting for the Gemstone Crab to surface.");
    job.lastGathered = cycle();
    await sleep(3);
    return null;
  }

  async function motherlodeStep(job, kind) {
    const { player } = job;
    const mlm = kind.motherlode;
    const st = mlm.status(player);
    const veins = mlm.veinsNear(player, job.home, settings.scanRadius);
    const available = free(player);
    const deposit = st.held > 0 && st.space > 0 && (available === 0 || st.held >= st.space || veins.length === 0);
    if (st.space < available + st.held && st.sack + st.machine > 0) job.collecting = true;
    const readyToCollect = st.sack > 0 && (st.sack >= available || st.machine === 0);
    const unload = async () => {
      const trouble = await whenFull(job, { returnHome: false });
      job.lastGathered = cycle();
      return trouble ? trouble.replace(/^You stop auto-skilling: /, "").replace(/, so you stop auto-skilling\.$/, "").replace(/\.$/, "") : null;
    };
    if (st.machine > 0 && !mlm.flowing()) {
      const hammer = () => player.getInventory().contains(core.ItemIdentifiers.HAMMER);
      if (!hammer()) {
        if (available === 0) {
          return gainedIds(job).length ? unload() : "make room for a hammer to repair the washing machine";
        }
        show(job, "Getting a hammer from a crate.");
        if (!await useMineStation(job, mlm.hammerCrates(player), hammer) && !mlm.flowing()) return "couldn't get a hammer from the mine's crates";
      }
      show(job, "Hammering a strut.");
      if (!await useMineStation(job, mlm.struts(player), mlm.flowing, MLM_FIX_TICKS)) return "couldn't repair a washing machine strut";
      job.lastGathered = cycle();
      return null;
    }
    if (st.machine > 0 && (deposit || job.collecting && !readyToCollect)) {
      // The hopper refuses a second batch while the first is still in the channel.
      show(job, "Waiting for the pay-dirt to be washed.");
      if (!await until(job, () => !mlm.status(player).machine || !mlm.flowing(), MLM_FIX_TICKS)) return "the pay-dirt isn't moving through the washing machine";
      job.lastGathered = cycle();
      return null;
    }
    if (deposit) {
      const hopper = mlm.hopper(player);
      if (!hopper) return "the hopper isn't here";
      show(job, "Putting the pay-dirt in the hopper.");
      if (!await useMineStation(job, [hopper], () => mlm.status(player).held < st.held)) return "couldn't put the pay-dirt in the hopper";
      job.lastGathered = cycle();
      return null;
    }
    if (job.collecting) {
      const ore = gainedIds(job).length > 0;
      if (available === 0) return ore ? unload() : "make room for ore before emptying the sack";
      // Searched once it holds an inventory's worth, or all there is (the washing done).
      if (readyToCollect) {
        const sack = mlm.sack(player);
        if (!sack) return "the sack isn't here";
        // Washing can add ore to the sack on the walk there or during Search.
        const oreCount = () => kind.produces.reduce((total, id) => total + player.getInventory().getAmount(id), 0);
        const before = oreCount();
        show(job, "Collecting the ore from the sack.");
        if (!await useMineStation(job, [sack], () => oreCount() > before)) return "couldn't collect the washed ore from the sack";
        job.lastGathered = cycle();
        return null;
      }
      // All of it collected: the last of the ore banked (kept carried when it would only be dropped or end the run).
      if (ore && job.bank) return unload();
      job.collecting = false;
    }
    if (st.space <= 0) return "the sack is full";
    // Mining: the nearest vein with ore, until it's mined out or the inventory's full.
    const now = cycle();
    const vein = veins.find((each) => (job.resting.get(targetKey(each)) ?? 0) <= now);
    if (!vein) {
      if (cycle() - job.lastGathered > NOTHING_TICKS) return "there's no ore vein left to mine here";
      await sleep(2);
      return null;
    }
    if (await mineApproach(job, vein) !== "arrived") {
      job.resting.set(targetKey(vein), cycle() + REST_TICKS);
      await sleep(1);
      return null;
    }
    show(job);
    const before = st.held;
    send(job, { type: "object_option", id: vein.id, x: vein.x, y: vein.y, action: vein.option });
    let started = false;
    let moved = false;
    for (let ticks = 0; ticks < MLM_MINE_TICKS && !job.stoppedFlag; ticks++) {
      await sleep(1);
      if (job.levelUp || dialogueOpen(player)) {
        job.levelUp = false;
        if (!(await clickPastDialogue(job))) break;
        continue;
      }
      if ((player.getMovementQueue?.()?.size?.() ?? 0) > 0) moved = true;
      if (mlm.mining(player)) started = true;
      else if (started || ticks >= MLM_WALK_TICKS || (!moved && ticks >= MLM_STUCK_TICKS)) break;
      if (free(player) === 0) break;
    }
    const got = mlm.status(player).held - before;
    if (got > 0) {
      job.total += got;
      job.counts.set(job.current, (job.counts.get(job.current) ?? 0) + got);
      job.lastGathered = cycle();
    } else job.resting.set(targetKey(vein), cycle() + (started || moved ? REST_TICKS : MLM_UNREACHABLE_TICKS));
    return null;
  }

  // ---- Sailing (sail.js): salvaging from the boat ----

  /** One step at the wreck: the salvage sorted when the inventory's full, else a hook deployed and waited out. Answers
   *  null, or why the run ends. */
  async function salvageStep(job, kind) {
    const { player } = job;
    const reach = kind.hooks(player);
    // Full, or no wreck left in reach: the salvage sorted first.
    if (free(player) === 0 || reach.length === 0) {
      const station = kind.station(player);
      if (kind.salvageCarried(player) > 0 && station) {
        show(job, "Sorting the salvage.");
        send(job, { type: "object_option", id: station.id, x: station.x, y: station.y, action: "Sort-salvage" });
        let last = kind.salvageCarried(player);
        let idle = 0;
        for (let ticks = 0; ticks < SALVAGE_TICKS && last > 0 && !job.stoppedFlag; ticks++) {
          await sleep(1);
          if (job.levelUp || dialogueOpen(player)) { job.levelUp = false; if (!(await clickPastDialogue(job))) break; continue; }
          const now = kind.salvageCarried(player);
          if (now !== last) { last = now; idle = 0; } else if (++idle >= SORT_IDLE_TICKS) break;
        }
        show(job);
        return null;
      }
      if (reach.length === 0) return "no shipwreck is in your hooks' reach now; sail on to the next";
      // Full of what the salvage held: dropped when chosen, else the end (there's no bank at sea).
      if (!job.drop) return "your inventory is full of what the salvage held";
      const trouble = await whenFull(job);
      return trouble ? trouble.replace(/^You stop auto-skilling: /, "").replace(/, so you stop auto-skilling\.$/, "").replace(/\.$/, "") : null;
    }
    const { hook } = reach[0];
    show(job, "Salvaging the shipwreck.");
    send(job, { type: "object_option", id: hook.id, x: hook.x, y: hook.y, action: "Deploy" });
    let last = kind.salvageCarried(player);
    let idle = 0;
    for (let ticks = 0; ticks < SALVAGE_TICKS && !job.stoppedFlag; ticks++) {
      await sleep(1);
      if (job.levelUp || dialogueOpen(player)) { job.levelUp = false; if (!(await clickPastDialogue(job))) break; continue; }
      const now = kind.salvageCarried(player);
      if (now > last) {
        job.counts.set(job.current, (job.counts.get(job.current) ?? 0) + (now - last));
        job.total += now - last;
        job.lastGathered = cycle();
        idle = 0;
      } else if (++idle >= SALVAGE_IDLE_TICKS) break;
      last = now;
      if (free(player) === 0) break;
    }
    show(job);
    return null;
  }

  // ---- Construction (build.js): a piece built, removed and built again ----

  /** Waits until `test` holds, up to `ticks`; whether it did. */
  async function until(job, test, ticks) {
    for (let tick = 0; tick < ticks && !job.stoppedFlag; tick++) {
      await sleep(1);
      if (test()) return true;
    }
    return test();
  }

  /** Answers the chatbox's options (Really remove it?, the servant's) with option `number`, once they show. */
  async function answerOption(job, number) {
    const { player } = job;
    if (!(await until(job, () => Boolean(MultiChatboxPrompt?.getPending?.(player)), BUILD_TICKS))) return false;
    send(job, { type: "dialogue_continue", widgetId: scanner.builder.optionsWidget, childIndex: number });
    await sleep(1);
    return true;
  }

  /** One step on the space: what stands there removed, or the piece built. Answers null, or why the run ends. */
  async function buildStep(job, kind) {
    const { player } = job;
    const spot = kind.spot(player);
    if (!spot) return "that space isn't here any more";
    const name = scanner.builder.pieceName(kind.piece);
    if (spot.built) {
      show(job, `Removing the ${name}.`);
      send(job, { type: "object_option", id: spot.id, x: spot.x, y: spot.y, action: "Remove" });
      if (!(await answerOption(job, 1))) { job.misses = (job.misses ?? 0) + 1; return job.misses >= FRUITLESS_BATCHES ? "it couldn't be removed" : null; }
      await until(job, () => kind.spot(player)?.built === false, BUILD_TICKS);
      job.misses = 0;
      show(job);
      return null;
    }
    if (!kind.ready(player)) {
      const fetched = await servantRun(job, kind);
      if (fetched === true) return null;
      return fetched || kind.outOf(player);
    }
    show(job, `Building the ${name}.`);
    send(job, { type: "object_option", id: spot.id, x: spot.x, y: spot.y, action: "Build" });
    if (!(await until(job, () => player.getInterfaceId?.() === kind.menu.group, BUILD_TICKS))) {
      job.misses = (job.misses ?? 0) + 1;
      return job.misses >= FRUITLESS_BATCHES ? "the build menu didn't open" : null;
    }
    send(job, { type: "dialogue_continue", widgetId: (kind.menu.group << 16) | kind.menu.child, childIndex: kind.menu.index });
    const built = await until(job, () => kind.spot(player)?.built === true, BUILD_TICKS);
    // A menu left open (the piece refused) is closed, or the run would wait on it.
    if (player.getInterfaceId?.() === kind.menu.group) send(job, { type: "interface_close" });
    job.misses = built ? 0 : (job.misses ?? 0) + 1;
    show(job);
    return job.misses >= FRUITLESS_BATCHES ? "the piece wouldn't build" : null;
  }

  /** The servant sent for what the piece is short of: its notes given to them to un-note, as many as fit, and waited
   *  for. True once they're back with it; null when there's no servant or notes; else why not. */
  /**
   * Server custom (kofi, 2026-11-24): bones un-noted at Phials by the house portal (Rimmington's), then back into the
   * house (a guest names the owner at the portal's Friend's house, as the bots do in Kofi's). True once back by the
   * altar with bones, null when there's nothing to un-note, else why not.
   */
  async function phialsRun(job, kind) {
    const { player } = job;
    const note = core.CacheDefinitions?.getItem?.(kind.bone)?.note;
    if (!Number.isInteger(note) || note < 0 || player.getInventory().getAmount(note) <= 0) return null;
    if ((player.getInventory().getAmount(core.ItemIdentifiers?.COINS) ?? 0) < 5) return "you need coins for Phials (5 each)";
    const house = player.getPrivateArea?.();
    const owner = house?.owner ?? null;
    const guestOf = owner && owner !== player ? owner.getUsername?.() : null;
    let Estate = null;
    try { Estate = require(require("node:path").join(__dirname, "..", "..", "skills", "construction", "Estate.Construction")); } catch { Estate = null; }
    const place = house?.save && Estate ? Estate.houseLocation(house.save) : null;
    if (!place) return "the house's portal isn't known";
    const phials = (core.World.getNpcs?.() ?? []).find((npc) => npc?.getDefinition?.()?.getName?.() === "Phials"
      && Math.max(Math.abs(npc.getLocation().getX() - place.x), Math.abs(npc.getLocation().getY() - place.y)) <= 30);
    if (!phials) return "there's no Phials by this house's portal (only Rimmington's has one)";
    show(job, "Out to Phials to un-note your bones.");
    const at = phials.getLocation();
    const went = await travel.walk(job.ctx, { x: at.getX(), y: at.getY(), z: at.getZ() }, 2, { far: true });
    if (went === "stopped") return "stopped";
    if (went !== "arrived") return `couldn't reach Phials (${went.charAt(0).toLowerCase()}${went.slice(1)})`;
    const slot = slotOf(player, note);
    if (slot < 0) return null;
    send(job, { type: "item_on_npc", targetIndex: phials.getIndex(), itemId: note, slot, widgetId: INVENTORY_WIDGET });
    if (!(await until(job, () => Boolean(player.getDialogueManager?.()?.getCurrent?.()), BUILD_TICKS))) return "Phials didn't answer";
    // "Exchange all": as many as the pack holds.
    send(job, { type: "dialogue_continue", widgetId: core.OptionDialogue?.OPTIONS_WIDGET_ID, childIndex: 3 });
    if (!(await until(job, () => kind.carried(player) > 0, BUILD_TICKS))) return "Phials un-noted nothing (coins?)";
    if (dialogueOpen(player)) await clickPastDialogue(job);
    // Back in by the portal.
    show(job, "Back into the house.");
    const portal = (World.getObjectsNear?.(new core.Location(place.x, place.y, 0), 6) ?? []).find((object) => object.getId?.() === place.portal)
      ?? nearObject(place.portal, place.x, place.y, 6);
    if (!portal) return "the house portal isn't there";
    const options = core.ObjectDefinition.forPlayer(portal.getId(), player)?.getInteractions?.() ?? [];
    const option = options.find((each) => (guestOf ? /friend/i : /^home$/i).test(String(each ?? "")));
    if (!option) return "the portal has no way in";
    const loc = portal.getLocation();
    send(job, { type: "object_option", id: portal.getId(), x: loc.getX(), y: loc.getY(), action: option });
    if (guestOf) {
      if (!(await until(job, () => Boolean(player.getEnteredSyntaxAction?.()), BUILD_TICKS * 2))) return "the portal didn't ask whose house";
      send(job, { type: "dialogue_input", value: guestOf });
    }
    if (!(await until(job, () => Boolean(kind.altarOf(player)) || (player.getPrivateArea?.() != null && altarInHouse(player)), BUILD_TICKS * 3))) return "couldn't get back into the house";
    // In: to the altar.
    const altar = kind.altarOf(player) ?? altarInHouse(player);
    if (altar && !kind.altarOf(player)) {
      send(job, { type: "move", worldX: altar.x, worldY: altar.y - 1, modifierFlags: 0 });
      await until(job, () => Boolean(kind.altarOf(player)), BUILD_TICKS * 2);
    }
    show(job);
    return true;
  }
  /** A map object with `id` within `radius` of x, y on the ground floor. */
  function nearObject(id, x, y, radius) {
    for (let dx = -radius; dx <= radius; dx++) for (let dy = -radius; dy <= radius; dy++) {
      for (const object of core.MapObjects?.getObjectsAt?.(new core.Location(x + dx, y + dy, 0), null) ?? []) if (object.getId() === id) return object;
    }
    return null;
  }
  /** The house's altar anywhere in it (the player has just arrived at its portal). */
  function altarInHouse(player) {
    const house = player.getPrivateArea?.();
    const object = house?.getObjects?.().find((each) => /altar/i.test(String(core.ObjectDefinition.forId(each.getId())?.getName?.() ?? "")));
    if (!object) return null;
    const at = object.getLocation();
    return { id: object.getId(), x: at.getX(), y: at.getY() };
  }

  async function servantRun(job, kind) {
    const { player } = job;
    const servant = kind.servant(player);
    const short = kind.short(player);
    if (!servant || short.length === 0 || short.some((entry) => kind.noted(player, entry.itemId) < 0)) return null;
    for (const { itemId } of short) {
      const note = kind.noted(player, itemId);
      const slot = slotOf(player, note);
      if (slot < 0) return null;
      show(job, "Sending your servant to the bank.");
      send(job, { type: "item_on_npc", targetIndex: servant.getIndex(), itemId: note, slot, widgetId: INVENTORY_WIDGET });
      if (!(await answerOption(job, 1))) return "your servant didn't answer";
      if (!(await until(job, () => Boolean(player.getEnteredSyntaxAction?.()), BUILD_TICKS))) return "your servant didn't ask how many";
      const amount = Math.max(1, Math.min(free(player), kind.capacity(player) || free(player)));
      send(job, { type: "dialogue_input", value: String(amount) });
      show(job, "Waiting for your servant.");
      if (!(await until(job, () => kind.short(player).every((entry) => entry.itemId !== itemId), SERVANT_TICKS))) return "your servant didn't come back";
    }
    show(job);
    return true;
  }

  // ---- Farming (farm.js): the patches about where the player started, a step at a time ----

  /** One step on the patches: the nearest one the player can do now, waited out. Answers null, or why the run ends. */
  async function tendPatches(job, farm) {
    const { player } = job;
    if (await dropWeeds(job, farm)) return null;
    job.farmSkips ??= new Set();
    const now = cycle();
    // What the player brought, for a compost bin: it takes nothing they gathered on the way.
    const entries = farm.survey(player, job.home, settings.scanRadius, (key, step) => job.farmSkips.has(`${key}:${step}`), job.carried);
    const ready = entries.filter((entry) => entry.step && (job.resting.get(`${entry.key}:${entry.step}`) ?? 0) <= now);
    const roomy = free(player) > 0;
    const next = ready.find((entry) => roomy || !entry.needsSlot);
    if (!next) {
      // Only what needs room left: room made (the harvest noted, else as chosen for a full inventory).
      if (ready.length) {
        if (await noteProduce(job, farm)) return null;
        const trouble = await whenFull(job);
        return trouble ? trouble.replace(/^You stop auto-skilling: /, "").replace(/, so you stop auto-skilling\.$/, "").replace(/\.$/, "") : null;
      }
      // A trap filling in seconds (a crab trap): waited for here, not the end of the run.
      if (entries.some((entry) => entry.wait && entry.soon)) {
        show(job, farm.waiting ?? "Waiting.");
        await sleep(2);
        show(job);
        return null;
      }
      // Nothing more now: the harvest noted, and the run ends.
      if (await noteProduce(job, farm)) return null;
      const resting = entries.some((entry) => entry.step);
      return resting ? farm.nothingMore ?? "there's nothing more you can do on the patches here now" : farm.idleReason(entries);
    }
    show(job, next.doing);
    const before = farm.signature(player, next.patch);
    send(job, next.click);
    const changed = await waitPatch(job, farm, next.patch, before);
    if (changed) job.lastGathered = cycle();
    else if (next.optional) job.farmSkips.add(`${next.key}:${next.step}`);
    else job.resting.set(`${next.key}:${next.step}`, cycle() + PATCH_REST_TICKS);
    show(job);
    return null;
  }

  /** Waits out a step on a patch: while the player walks there or is at it, and while the patch or the inventory keeps
   *  changing (a rake's swings, a harvest's picks). True when something changed. */
  async function waitPatch(job, farm, patch, before) {
    const { player } = job;
    let last = before;
    let changed = false;
    let idle = 0;
    for (let ticks = 0; ticks < PATCH_TICKS && !job.stoppedFlag; ticks++) {
      await sleep(1);
      if (job.levelUp || dialogueOpen(player)) {
        job.levelUp = false;
        if (!(await clickPastDialogue(job))) break;
        idle = 0;
        continue;
      }
      const now = farm.signature(player, patch);
      if (now !== last) { last = now; changed = true; idle = 0; continue; }
      if (busy(player)) { idle = 0; continue; }
      if (++idle >= PATCH_IDLE_TICKS) break;
    }
    return changed;
  }

  /** The weeds raked, dropped (they're worth nothing). True when there were some. */
  async function dropWeeds(job, farm = job.farming?.farm) {
    const weeds = farm?.weeds?.() ?? -1;
    if (weeds < 0 || (job.carried.get(weeds) ?? 0) > 0) return false;
    const slots = job.player.getInventory().getItems().map((item, slot) => (item && item.getId() === weeds ? slot : -1)).filter((slot) => slot >= 0);
    if (slots.length === 0) return false;
    show(job, "Dropping the weeds.");
    for (let index = 0; index < slots.length && !job.stoppedFlag; index++) {
      send(job, { type: "inventory_action", slot: slots[index], itemId: weeds, widgetId: INVENTORY_WIDGET, option: "Drop" });
      if ((index + 1) % DROPS_A_TICK === 0) await sleep(1);
    }
    await sleep(1);
    show(job);
    return true;
  }

  /** The harvest noted at a tool leprechaun near, a kind of produce a use. True when some was. */
  async function noteProduce(job, farm = job.farming?.farm) {
    const { player } = job;
    const npc = farm?.leprechaun(player, job.home, settings.scanRadius);
    const items = npc ? [...new Set(player.getInventory().getItems().filter((item) => item && item.getAmount() > 0 && farm.notable(item.getId())).map((item) => item.getId()))] : [];
    verbose(`${player.getUsername()} notes at the leprechaun: ${npc ? `${items.length} kinds` : "none about"}`);
    if (!npc) return false;
    let noted = false;
    for (const itemId of items) {
      const slot = slotOf(player, itemId);
      if (slot < 0 || job.stoppedFlag) continue;
      show(job, "Noting the harvest at the tool leprechaun.");
      send(job, { type: "item_on_npc", targetIndex: npc.getIndex(), itemId, slot, widgetId: INVENTORY_WIDGET });
      for (let ticks = 0; ticks < LEPRECHAUN_TICKS && !job.stoppedFlag; ticks++) {
        await sleep(1);
        if (slotOf(player, itemId) < 0) { noted = true; break; }
      }
    }
    show(job);
    return noted;
  }

  // ---- Slayer: a task from a master, and the task's monsters ----

  function startSlayer(player, plan, pick, approval = null, managed = false) {
    const here = tileOf(player.getLocation());
    if (pick.key.startsWith("slayer:master:")) {
      if (scanner.slayerTask(player)) return "You have a Slayer task already.";
      const master = scanner.targets(player, pick.key, here, settings.scanRadius)[0];
      if (!master) return "That Slayer master isn't near any more; Look again.";
      // Not a run: one click and the master's lines clicked past.
      const job = { player, stoppedFlag: false, levelUp: false };
      send(job, { type: "npc_option", index: master.index, clickType: master.clickType });
      (async () => {
        for (let ticks = 0; ticks < START_TICKS && !scanner.slayerTask(player); ticks++) {
          await sleep(1);
          if (dialogueOpen(player)) await clickPastDialogue(job);
        }
        const task = scanner.slayerTask(player);
        message(player, task ? `Your Slayer task: ${task.count} ${task.name}. Tick "Slayer task" in Auto-skill to go and do it.` : "The Slayer master gave you no task.");
      })().catch((error) => console.warn(`[tsps-autoskill] slayer master failed: ${error?.stack ?? error}`));
      return null;
    }
    const task = scanner.slayerTask(player);
    if (!task) return "You have no Slayer task. Get one from a Slayer master.";
    const wikiLocations = scanner.slayerLocationStatus?.(player);
    if (wikiLocations?.known && !wikiLocations.resolved)
      return "The Wiki-listed locations for your " + task.name + " task have no supported spawn coordinates yet.";
    const revision = taskRevisions.get(player) ?? 0;
    const held = paused.get(player);
    const resumed = held?.plan === plan ? held : null;
    const savedCamp = resumed?.slayerCamp;
    const consent = approval ?? (resumed ? plan.wildernessApproval : null);
    const allowWilderness = consent?.player === player && consent.revision === revision && sameTask(consent.task, task);
    let places = savedCamp ? [] : taskPlaces(player, here);
    if (!savedCamp && !places.length) {
      if (managed) return "No eligible Slayer camp outside the Wilderness.";
      places = taskPlaces(player, here, { allowWilderness: true });
      if (!places.length) return wikiLocations?.known
        ? `No eligible ${task.name} are available at their Wiki-listed locations for this assignment.`
        : `There's nowhere to find your task's ${task.name}.`;
      const ready = places.filter((place) => !place.reason);
      if (!ready.length) return `Cannot start Slayer: ${[...new Set(places.map((place) => place.reason))].join("; ")}.`;
      if (!allowWilderness) return confirmSlayerWilderness(player, plan, pick, task, revision);
    }
    const missing = [];
    const ready = places.filter((place) => {
      const why = place.reason;
      if (why) missing.push(why);
      return !why;
    });
    if (!savedCamp && !ready.length) return `Cannot start Slayer: ${[...new Set(missing)].join("; ")}.`;
    const job = {
      player, managed, plan: { ...plan, slayerTask: true, slayerAssignment: task, slayerRevision: revision,
        wildernessApproval: allowWilderness ? consent : null, picks: savedCamp ? [...plan.picks] : [] },
      bank: resumed?.combat?.bank ?? null, taskBankCamp: resumed?.combat?.bankCamp, home: savedCamp ? resumed.home : taskHome(player),
      carried: resumed?.combat?.carried ?? amounts(player), byHand: resumed ? handPicked(player, resumed) : new Set(),
      keep: new Set(settings.keepTools ?? []), counts: new Map(), total: 0, current: null,
      blocked: new Map(), resting: new Map(savedCamp?.resting), lastGathered: cycle(), produces: new Map(), produced: new Map(), levelUp: false, stoppedFlag: false, text: "",
      wasRunning: false, runClickedAt: -RUN_RETRY_TICKS, task, taskRevision: revision, slayerRun: true,
      taskCamp: savedCamp?.at, taskLocalUntil: savedCamp?.localUntil, taskRespawnTicks: savedCamp?.respawnTicks,
      taskVisited: new Set(savedCamp?.visited), taskAvoid: new Set(resumed?.slayerAvoid),
    };
    job.ctx = {
      player, slayer: true, allowWilderness, send: (packet) => send(job, packet), sleep: walkSleep(job),
      stopped: () => job.stoppedFlag, busy: () => busy(player),
    };
    if (!managed && !resumed && !plan.foodConfigured) supplies?.selectCarriedFood?.(player, job.carried);
    show(job, savedCamp ? null : `Walking to your task's ${task.name}.`);
    begin(player, job);
    onChange(player, true);
    const time = timeBank?.enabled ? ` You have ${timeBank.describe(timeBank.balance(player))} of auto-skill time.` : "";
    message(player, `You start auto-skilling: your Slayer task, ${task.count} ${task.name}.${time} Click anywhere to stop.`);
    runSlayer(job, ready).catch((error) => {
      console.warn(`[tsps-autoskill] slayer run failed for ${player.getUsername()}: ${error?.stack ?? error}`);
      if (!job.stoppedFlag) stop(player, "You stop auto-skilling.");
    });
    return null;
  }

  /** No movement or run exists until the player explicitly accepts the current assignment's Wilderness trip. */
  function confirmSlayerWilderness(player, plan, pick, task, revision) {
    if (!core.OptionDialogue || !core.DialogueChainBuilder || !player.getDialogueManager?.())
      return "This task needs Wilderness access. Confirm it in the game before starting.";
    message(player, `Your task's ${task.name} are only available in the Wilderness. Other players can attack you there.`);
    const pending = {};
    pendingSlayerConfirmations.set(player, pending);
    const menu = new core.OptionDialogue(0, { executeOption: (option) => {
      if (pendingSlayerConfirmations.get(player) !== pending) return;
      pendingSlayerConfirmations.delete(player);
      player.getPacketSender().sendInterfaceRemoval?.();
      if (Number(option) !== 1) { message(player, "Slayer was not started; you stay out of the Wilderness."); return; }
      const current = scanner.slayerTask(player);
      if (jobs.has(player) || revision !== (taskRevisions.get(player) ?? 0) || !sameTask(task, current)) {
        message(player, "Your task or run changed. Start Slayer again to confirm the current assignment.");
        return;
      }
      const reason = startSlayer(player, plan, pick, { player, task, revision });
      if (reason) message(player, reason);
    } }, "Enter the Wilderness for this assignment.", "Stay out of the Wilderness.");
    menu.setTitle?.("Enter the Wilderness for this assignment?");
    // The Auto-skill window closes itself after Start returns; show the chatbox once that close has finished.
    sleep(1).then(() => {
      if (pendingSlayerConfirmations.get(player) === pending && !jobs.has(player)
        && revision === (taskRevisions.get(player) ?? 0) && sameTask(task, scanner.slayerTask(player)))
        player.getDialogueManager().startDialogues(new core.DialogueChainBuilder().add(menu));
    });
    return null;
  }

  // ---- Hunters' rumours: one asked for (or handed in) from a guild hunter, and the rumour's creature hunted ----

  function startRumour(player, plan, pick) {
    const here = tileOf(player.getLocation());
    if (pick.key.startsWith("rumour:master:")) {
      const hunter = scanner.targets(player, pick.key, here, settings.scanRadius)[0];
      if (!hunter) return "That guild hunter isn't near any more; Look again.";
      const index = Number(pick.key.split(":")[2]);
      const before = scanner.rumourOf(player);
      // Not a run: the click, Huntmaster Gilman's question answered (Request or complete a rumour), what came of it said.
      const job = { player, stoppedFlag: false, levelUp: false };
      send(job, { type: "npc_option", index: hunter.index, clickType: hunter.clickType });
      (async () => {
        if (index === 0 && (await until(job, () => dialogueOpen(player), START_TICKS))) {
          send(job, { type: "dialogue_continue", widgetId: scanner.builder.optionsWidget, childIndex: 1 });
        }
        await until(job, () => {
          const now = scanner.rumourOf(player);
          return Boolean(now && (!before || now.task !== before.task || now.index !== before.index));
        }, START_TICKS);
        for (let ticks = 0; ticks < 3 && dialogueOpen(player); ticks++) await clickPastDialogue(job);
        const now = scanner.rumourOf(player);
        if (now && (!before || now.task !== before.task || now.index !== before.index)) {
          message(player, `Your Hunter rumour: ${now.name.toLowerCase()}. Tick "Hunters' Rumours: ${now.name}" in Auto-skill to go and hunt it.`);
        }
      })().catch((error) => console.warn(`[tsps-autoskill] rumour failed: ${error?.stack ?? error}`));
      return null;
    }
    const rumour = scanner.rumourOf(player);
    if (!rumour) return "You have no Hunter rumour. Get one from a guild hunter.";
    if (rumour.found) return "You've found your rumour's rare part already: take it back to the Hunter Guild.";
    const places = rumourPlaces(player, here, rumour);
    if (!places.length) return `There's nowhere known to find your rumour's ${rumour.name.toLowerCase()}.`;
    const job = {
      player, plan: { ...plan, picks: [] }, bank: null, home: here, carried: amounts(player), keep: new Set(settings.keepTools ?? []),
      food: new Map([...amounts(player)].filter(([id]) => Food?.isFoodItem?.(id))), counts: new Map(), total: 0, current: null,
      blocked: new Map(), resting: new Map(), lastGathered: cycle(), produces: new Map(), levelUp: false, stoppedFlag: false, text: "",
      wasRunning: false, runClickedAt: -RUN_RETRY_TICKS, rumour,
    };
    job.ctx = { player, send: (packet) => send(job, packet), sleep: walkSleep(job), stopped: () => job.stoppedFlag, busy: () => busy(player) };
    show(job, `Walking to your rumour's ${rumour.name.toLowerCase()}.`);
    begin(player, job);
    onChange(player, true);
    const time = timeBank?.enabled ? ` You have ${timeBank.describe(timeBank.balance(player))} of auto-skill time.` : "";
    message(player, `You start auto-skilling: your Hunter rumour, ${rumour.name.toLowerCase()}.${time} Click anywhere to stop.`);
    runRumour(job, places).catch((error) => {
      console.warn(`[tsps-autoskill] rumour run failed for ${player.getUsername()}: ${error?.stack ?? error}`);
      stop(player, "You stop auto-skilling.");
    });
    return null;
  }

  /**
   * Where the rumour's creature is, nearest first: its spawns (not in the Wilderness), one a place (spawns within 30
   * tiles of one another are one); the herbiboar, Fossil Island's trails.
   */
  function rumourPlaces(player, here, rumour) {
    if (rumour.npcId === core.NpcIdentifiers?.HERBIBOAR) return [{ ...RUMOUR_HERBIBOAR, distance: 0 }];
    const tracking = scanner.trackingPlaces(rumour.task.npc.toLowerCase());
    if (tracking.length) return tracking.sort((a, b) => placeDistance(a, here) - placeDistance(b, here));
    const places = [];
    for (const spawn of core.NpcSpawnDefinition?.all?.() ?? []) {
      if (spawn.getId() !== rumour.npcId) continue;
      const at = spawn.getPosition?.() ?? spawn.getLocation?.();
      if (!at || core.Wilderness?.isInLocation?.(at)) continue;
      const tile = tileOf(at);
      if (places.some((place) => place.z === tile.z && chebyshev(place, tile) <= RUMOUR_PLACE_TILES)) continue;
      places.push({ ...tile, distance: placeDistance(tile, here) });
    }
    return places.sort((a, b) => a.distance - b.distance).slice(0, RUMOUR_PLACES);
  }

  /** Walked to the rumour's creature (the nearest place there's a way to), then hunted with the Hunter row there that
   *  takes it, till its part is found. */
  async function runRumour(job, places) {
    const { player } = job;
    let went = "There's no way there from here.";
    for (const place of places) {
      went = await travel.walk(job.ctx, place, TASK_REACH, { far: true });
      if (went === "stopped") return;
      if (went === "arrived" || went !== "There's no way there from here.") break;
    }
    if (went !== "arrived") return stop(player, `You stop auto-skilling: ${went.charAt(0).toLowerCase()}${went.slice(1)}`);
    const here = tileOf(player.getLocation());
    const { rumour } = job;
    // The row here for it: the herbiboar's trails, else a Hunter row whose creatures are it (its traps, net or falcon).
    const rows = scanner.scan(player).rows.filter((row) => row.available && row.skill === "Hunter" && !row.key.startsWith("rumour:"));
    const row = rumour.npcId === core.NpcIdentifiers?.HERBIBOAR ? rows.find((each) => each.key === "herbiboar:trails")
      : rows.find((each) => each.key === `track:${rumour.task.npc.toLowerCase()}` || each.key.split(":").includes(String(rumour.npcId))
        || scanner.targets(player, each.key, here, settings.scanRadius).some((target) => target.npcId === rumour.npcId));
    if (!row) return stop(player, `You stop auto-skilling: you've nothing to hunt ${rumour.name.toLowerCase()} with here (the traps, net or bird it takes).`);
    job.plan = { ...job.plan, picks: [{ key: row.key, label: row.label, weight: 1 }] };
    job.produces = new Map([[row.key, scanner.kindOf(player, row.key)?.produces ?? []]]);
    job.home = here;
    if (String(job.plan.whenFull ?? "").startsWith("bank:")) job.bank = bankFor(player, job.plan, here);
    if (!job.bank && job.plan.whenFull?.startsWith?.("bank:")) job.plan = { ...job.plan, whenFull: "stop" };
    kitUp(job);
    show(job);
    await run(job);
  }

  /** Guildmaster Jane clicked: a finished contract's seed pack collected, or a contract asked for (the hardest the
   *  player's Farming allows: easy 45, medium 65, hard 85). Not a run: a click, her choice answered, and what came of it
   *  said. */
  function startContract(player) {
    const here = tileOf(player.getLocation());
    const desk = scanner.contractDesk(player, here);
    if (!desk) return "Guildmaster Jane isn't near; Look again.";
    const farming = player.getSkillManager().getCurrentLevel(core.Skill.FARMING);
    const difficulty = farming >= 85 ? 3 : farming >= 65 ? 2 : 1;
    const had = desk.contract;
    const job = { player, stoppedFlag: false, levelUp: false };
    const actions = desk.npc.getCurrentDefinition?.(player)?.getActions?.() ?? [];
    send(job, { type: "npc_option", index: desk.npc.getIndex(), clickType: Math.max(1, actions.findIndex((action) => action === "Talk-to") + 1) });
    (async () => {
      // Her choice of contracts (Easy, Medium, Hard), answered.
      if (!had && (await until(job, () => dialogueOpen(player), START_TICKS))) {
        send(job, { type: "dialogue_continue", widgetId: scanner.builder.optionsWidget, childIndex: difficulty });
        await sleep(2);
      }
      for (let ticks = 0; ticks < 3 && dialogueOpen(player); ticks++) await clickPastDialogue(job);
      const now = scanner.contractDesk(player, here);
      if (had?.complete) message(player, now?.contract ? "Guildmaster Jane kept your seed pack: make room for it." : "You collect your contract's seed pack.");
      else if (now?.contract) message(player, `Your Farming contract: grow ${now.crop.toLowerCase()} in the Guild. Tick "Tend the farming patches" with its seed carried.`);
      else message(player, "Guildmaster Jane gave you no contract.");
    })().catch((error) => console.warn(`[tsps-autoskill] farming contract failed: ${error?.stack ?? error}`));
    return null;
  }

  /** How far `tile` is from `here` for a walk: as the crow flies above ground (underground tiles from above), floors added. */
  const above = (tile) => (tile.y >= UNDERGROUND_Y ? { ...tile, y: tile.y - UNDERGROUND_Y } : tile);
  const placeDistance = (tile, here) => chebyshev(above(tile), above(here)) + Math.abs(tile.z - here.z) * TASK_FLOOR_TILES;

  const taskPlaceKey = (place) => `${place.x},${place.y},${place.z},${place.id}`;

  /** Known public spawns plus the actual eligible NPCs in the player's current world/instance. */
  function taskPlaces(player, here, options = {}) {
    const places = new Map();
    for (const spawn of core.NpcSpawnDefinition?.all?.() ?? []) {
      const id = spawn.getId();
      const at = spawn.getPosition?.() ?? spawn.getLocation?.();
      const profile = at ? scanner.taskSpawn(player, id, at, null, options) : null;
      if (!profile) continue;
      const tile = tileOf(at);
      const place = { ...profile, ...tile, distance: placeDistance(tile, here), id, area: null, spawn: true };
      places.set(taskPlaceKey(place), place);
    }
    for (const npc of World.getNpcs?.() ?? []) {
      const target = scanner.taskTarget(player, npc, options);
      if (!target) continue;
      const place = { ...target, id: target.npcId, distance: placeDistance(target, here) };
      place.spawn = places.get(taskPlaceKey(place))?.spawn === true;
      places.set(taskPlaceKey(place), place);
    }
    return [...places.values()].sort((a, b) => a.distance + (a.routePenalty ?? 0) - b.distance - (b.routePenalty ?? 0)
      || a.distance - b.distance);
  }

  function taskLoot(player) {
    const monsters = new Map();
    for (const target of taskPlaces(player, taskHome(player), { allowWilderness: true })) {
      if (target.reason || monsters.has(target.key)) continue;
      monsters.set(target.key, { key: target.key, label: target.label, npcIds: [target.combatNpcId] });
    }
    return [...monsters.values()];
  }

  /** Keep each encountered variant's loot/finisher row without fixing the task to that one row. */
  function selectSlayerTarget(job, target) {
    let pick = job.plan.picks.find((each) => each.key === target.key);
    if (!pick) {
      pick = { key: target.key, label: target.label, weight: 1 };
      job.plan.picks.push(pick);
      job.produces.set(pick.key, []);
    }
    return pick;
  }

  const slayerCampReach = () => Math.min(SLAYER_CAMP_TILES, homeReach());
  const slayerRespawnGrace = (ticks) => Math.min(NOTHING_TICKS, Math.max(10, Number(ticks) || 25) + DEATH_TICKS);
  const slayerTile = (target) => target.npc ? tileOf(target.npc.getLocation()) : target;
  const slayerTargetCost = (target, here) => chebyshev(slayerTile(target), here) + (target.routePenalty ?? 0);
  function localSlayerTarget(job, target, camp = job.taskCamp ?? job.home) {
    const at = slayerTile(target);
    const area = target.npc ? target.npc.getPrivateArea?.() ?? null : target.area ?? null;
    return area === (camp.area ?? null) && at.z === camp.z && chebyshev(at, camp) <= slayerCampReach();
  }
  /** The camp only moves on an explicit relocation, never a kill, loot step or a defensive fight. */
  async function settleSlayerCamp(job, target) {
    job.home = taskHome(job.player);
    job.taskCamp = { ...slayerTile(target), area: target.npc?.getPrivateArea?.() ?? target.area ?? null };
    job.taskRespawnTicks = target.respawnTicks;
    job.taskLocalUntil = cycle() + slayerRespawnGrace(target.respawnTicks);
    if (job.plan.whenFull === NEAREST_TASK_BANK) await chooseTaskBank(job, job.home);
  }

  async function gatherSlayer(job) {
    const { player } = job;
    const attacker = player.getCombat?.()?.getAttacker?.();
    const onMe = (target) => target.npc === attacker || target.npc.getCombat?.()?.getTarget?.() === player;
    const here = tileOf(player.getLocation());
    const targets = scanner.taskTargets(player, job.home, settings.scanRadius, taskOptions(job))
      .sort((a, b) => Number(onMe(b)) - Number(onMe(a))
        || Number(localSlayerTarget(job, b)) - Number(localSlayerTarget(job, a))
        || slayerTargetCost(a, here) - slayerTargetCost(b, here)
        || chebyshev(slayerTile(a), here) - chebyshev(slayerTile(b), here));
    if (targets.length && targets.every((target) => target.reason)) {
      stop(player, `You stop auto-skilling: ${targets[0].reason}.`);
      return true;
    }
    for (const target of targets) {
      if (target.reason || (!onMe(target) && ((job.resting.get(targetKey(target)) ?? 0) > cycle() || foughtByOther(target.npc, player)))) continue;
      // A far-away live monster does not make a freshly killed nearby pack an empty hunting spot.
      const relocating = !onMe(target) && !localSlayerTarget(job, target);
      if (relocating && cycle() < (job.taskLocalUntil ?? 0)) continue;
      const beside = await travel.walkToNpc(job.ctx, target.npc, { far: true, avoid: job.taskAvoid, reach: target.reach });
      if (job.stoppedFlag || beside === "stopped") return true;
      if (taskDone(job)) { await finishSlayer(job); return true; }
      if (beside !== "arrived") { job.resting.set(targetKey(target), cycle() + REST_TICKS); continue; }
      const fresh = scanner.taskTarget(player, target.npc, taskOptions(job));
      if (!fresh || fresh.reason || (!onMe(fresh) && foughtByOther(fresh.npc, player))) continue;
      // A local NPC that wandered away during the approach does not become a new camp.
      if (!relocating && !onMe(fresh) && !localSlayerTarget(job, fresh)) continue;
      if (relocating) {
        await settleSlayerCamp(job, fresh);
        if (job.stoppedFlag) return true;
      }
      job.taskRespawnTicks = fresh.respawnTicks;
      const pick = selectSlayerTarget(job, fresh);
      if (fresh.option !== "Attack") {
        job.current = pick.key;
        show(job);
        send(job, { type: "npc_option", index: fresh.index, clickType: fresh.clickType });
        const changed = await until(job, () => {
          const now = scanner.taskTarget(player, fresh.npc, taskOptions(job));
          return !now || now.npcId !== fresh.npcId || now.option !== fresh.option;
        }, START_TICKS);
        if (!changed && !job.stoppedFlag) job.resting.set(targetKey(fresh), cycle() + REST_TICKS);
        return true;
      }
      await workTarget(job, pick, scanner.kindOf(player, pick.key), fresh);
      return true;
    }
    return false;
  }

  /** Find a living usable target; a temporarily empty known spawn gets its normal respawn grace. */
  async function locateSlayer(job, places) {
    const { player } = job;
    const avoid = job.taskAvoid;
    while (places.length && !job.stoppedFlag) {
      if (taskDone(job)) { await finishSlayer(job); return null; }
      show(job, `Finding a route to your task's ${job.task.name}.`);
      if (slayerEscape.threats(job).length) await slayerEscape.evade(job);
      if (job.stoppedFlag) return null;
      const route = await travel.planNearest(job.ctx, places, 1, avoid);
      if (job.stoppedFlag || !route) return null;
      const { destination, legs, arrive } = route;
      places = places.filter((place) => place !== destination);
      job.taskVisited.add(taskPlaceKey(destination));
      const waitingForSpawn = destination.spawn && destination.npc
        && (destination.npc.isRegistered?.() === false || !(destination.npc.getHitpoints?.() > 0));
      const profile = destination.npc && !waitingForSpawn ? scanner.taskTarget(player, destination.npc, taskOptions(job))
        : scanner.taskSpawn(player, destination.id, new core.Location(destination.x, destination.y, destination.z), null, taskOptions(job));
      if (!profile || profile.reason) continue;
      show(job, `Walking to your task's ${job.task.name}.`);
      const went = await travel.walk(job.ctx, arrive ?? destination, arrive ? 0 : destination.reach ?? 1, { far: true, initialLegs: legs, avoid });
      if (went === "stopped" || job.stoppedFlag) return null;
      if (went !== "arrived") continue;
      const here = tileOf(player.getLocation());
      const deadline = cycle() + slayerRespawnGrace(profile.respawnTicks);
      const camp = { ...destination, area: destination.area ?? player.getPrivateArea?.() ?? null };
      let targets;
      do {
        if (taskDone(job)) { await finishSlayer(job); return null; }
        targets = scanner.taskTargets(player, here, settings.scanRadius, taskOptions(job));
        const onMe = (target) => target.npc === player.getCombat?.()?.getAttacker?.()
          || target.npc.getCombat?.()?.getTarget?.() === player;
        targets.sort((a, b) => Number(onMe(b)) - Number(onMe(a))
          || Number(localSlayerTarget(job, b, camp)) - Number(localSlayerTarget(job, a, camp))
          || slayerTargetCost(a, here) - slayerTargetCost(b, here)
          || chebyshev(slayerTile(a), here) - chebyshev(slayerTile(b), here));
        const local = targets.filter((target) => localSlayerTarget(job, target, camp));
        if (local.length) { targets = local; break; }
        if (cycle() >= deadline) break;
        show(job, `Waiting for your task's ${job.task.name} to respawn.`);
        await job.ctx.sleep(2);
      } while (!job.stoppedFlag);
      if (job.stoppedFlag) return null;
      for (const target of targets) {
        if (target.reason || foughtByOther(target.npc, player)) continue;
        const beside = await travel.walkToNpc(job.ctx, target.npc, { far: true, avoid, reach: target.reach });
        if (beside === "stopped" || job.stoppedFlag) return null;
        if (beside !== "arrived") continue;
        const fresh = scanner.taskTarget(player, target.npc, taskOptions(job));
        if (fresh && !fresh.reason && !taskDone(job)) return fresh;
      }
    }
    return null;
  }

  async function runSlayer(job, places) {
    const { player } = job;
    const resumingCamp = Boolean(job.taskCamp);
    if (!resumingCamp) {
      const target = await locateSlayer(job, places);
      if (job.stoppedFlag) return;
      if (taskDone(job)) return finishSlayer(job);
      if (!target) return stop(player, `You stop auto-skilling: no reachable ${job.task.name} are available. Check your travel access and try again.`);
      selectSlayerTarget(job, target);
      await settleSlayerCamp(job, target);
    } else if (!job.bank && job.plan.whenFull === NEAREST_TASK_BANK) {
      await chooseTaskBank(job, job.home);
    }
    if (job.stoppedFlag) return;
    if (taskDone(job)) return finishSlayer(job);
    job.lastGathered = cycle();
    if (!job.bank && job.plan.whenFull !== NEAREST_TASK_BANK && String(job.plan.whenFull ?? "").startsWith("bank:")) {
      job.bank = bankFor(player, job.plan, job.home);
    }
    kitUp(job);
    if (resumingCamp && !localSlayerTarget(job, taskHome(player))) {
      if (shouldRestockFood(job)) {
        const trouble = await restockTrip(job, "You've eaten all your food");
        if (trouble) return stop(player, trouble);
      } else {
        show(job, `Returning to your ${job.task.name} camp.`);
        const back = await travel.walk(job.ctx, job.home, 1, { far: true, avoid: job.taskAvoid });
        if (job.stoppedFlag || back === "stopped") return;
        if (back !== "arrived") return stop(player, `You can't get back to your Slayer camp. ${back}`);
      }
    }
    show(job);
    await run(job);
  }

  // ---- Making (make.js): a batch from the bank, made at its station or in the inventory, and again ----

  function startMake(player, plan) {
    if (!maker) return "Making isn't available.";
    const here = tileOf(player.getLocation());
    const bank = bankFor(player, plan, here);
    if (!bank) return "The selected bank is unavailable. Choose another bank.";
    const site = plan.site ?? null;
    const home = site ?? here;
    const recipes = plan.picks.map((pick) => maker.recipeOf(pick.key, player, site)).filter(Boolean);
    if (recipes.length === 0) return "There's nothing to make.";
    const reasons = recipes.map((recipe) => {
      const why = maker.unavailable(player, recipe, home, { site });
      return why ? `${recipe.label}: ${why}.` : null;
    });
    if (reasons.every(Boolean)) return reasons.join(" ");
    const job = {
      player, plan, bank, family: "make", recipes: recipes.filter((recipe, index) => !reasons[index]), home,
      carried: amounts(player), keep: new Set(), counts: new Map(), total: 0, current: null, blocked: new Map(),
      resting: new Map(), lastGathered: cycle(), produces: new Map(), levelUp: false, stoppedFlag: false, text: "",
      // What tsps has said this run made since the last count (itemId -> amount), spent by credit().
      produced: new Map(),
      wasRunning: false, runClickedAt: -RUN_RETRY_TICKS, fruitless: 0,
    };
    job.current = job.recipes[0].key;
    job.ctx = { player, send: (packet) => send(job, packet), sleep, stopped: () => job.stoppedFlag, busy: () => busy(player) };
    show(job);
    begin(player, job);
    onChange(player, true);
    const time = timeBank?.enabled ? ` You have ${timeBank.describe(timeBank.balance(player))} of auto-skill time.` : "";
    message(player, `You start auto-skilling. ${describe(job).replace(/ \d+ so far\.$/, "")}${time} Click anywhere to stop.`);
    verbose(`${player.getUsername()} starts making: ${job.recipes.map((recipe) => recipe.key).join(", ")}; bank ${bank.key}`);
    runMake(job).catch((error) => {
      console.warn(`[tsps-autoskill] making failed for ${player.getUsername()}: ${error?.stack ?? error}`);
      stop(player, "You stop auto-skilling.");
    });
    return null;
  }

  async function runMake(job) {
    const { player } = job;
    for (const recipe of job.recipes) {
      job.current = recipe.key;
      job.fruitless = 0;
      show(job);
      while (!job.stoppedFlag) {
        if (hurt(player)) return stop(player, "You stop auto-skilling: you're hurt.");
        // A window of the player's own (this one, to see how it's going) is waited out; the bank or an anvil
        // left open by a batch is closed.
        const open = player.getInterfaceId?.() ?? -1;
        if (open > 0) {
          if (Bank.isOpen(player) || open === maker.anvil.group || job.recipes.some((each) => each.menuGroup === open)) send(job, { type: "interface_close" });
          await sleep(1);
          continue;
        }
        if (dialogueOpen(player) || job.levelUp || levelUpOpen(player)) {
          job.levelUp = false;
          if (!(await clickPastDialogue(job))) return stop(player, "You stop auto-skilling: a message needs you.");
          continue;
        }
        if (!maker.hasSet(player, recipe)) {
          const restocked = await restock(job, recipe);
          if (restocked === "stopped") return;
          if (restocked === "out") break;
          if (restocked) return stop(player, restocked);
          continue;
        }
        const made = await makeBatch(job, recipe);
        if (made === "stopped") return;
        if (made !== "ok") return stop(player, `You stop auto-skilling: ${made}`);
        if (job.fruitless >= FRUITLESS_BATCHES) break;
      }
      if (job.stoppedFlag) return;
    }
    stop(player, `You stop auto-skilling: that's all your bank makes. ${job.total} made.`);
  }

  const slotOf = (player, id) => player.getInventory().getItems().findIndex((item) => item && item.getId() === id && item.getAmount() > 0);
  /** How many of the recipe's first input the inventory holds, notes included where it uses them. */
  const inputsCarried = (player, recipe) => {
    const inventory = player.getInventory();
    return inputIds(recipe.inputs[0]).reduce((sum, id) => {
      const note = recipe.noted ? maker.noted(id) : -1;
      return sum + inventory.getAmount(id) + (note >= 0 ? inventory.getAmount(note) : 0);
    }, 0);
  };
  const credit = (job, recipe, used) => {
    // WHAT IT MADE. For a recipe the game reports (`reports`: smelting, smithing, cooking, fletching, crafting
    // and herblore all fire skills:produced), what the game said came out is the count, and nothing came out of
    // an ore too impure to refine. Counting the INPUTS a batch ate instead credited a bar that never existed:
    // iron fails half the time, so 30 ore read as "30 made" with 15 bars in the pack (Luka 11-14). For the rest
    // (bones buried, an item alched, a fire lit), which the game reports nothing for, it is still a go's worth
    // of products a go, worked out from the inputs: 15 arrow shafts from a log, 10 dart tips from a bar.
    const reported = job.produced?.get(recipe.output) ?? 0;
    job.produced?.delete(recipe.output);
    const went = Math.floor(used / (recipe.inputs[0].per || 1)) * (recipe.makes ?? 1);
    const made = recipe.reports ? reported : went;
    // The work happened either way. A failed smelt is not a sign that there is nothing to make here, so the run
    // only gives up on a batch that used nothing at all.
    if (went > 0) {
      job.fruitless = 0;
      job.lastGathered = cycle();
    }
    if (made <= 0) {
      if (went > 0) show(job);
      return;
    }
    job.total += made;
    job.counts.set(recipe.key, (job.counts.get(recipe.key) ?? 0) + made);
    gain(job, recipe.output, made);
    show(job);
  };

  /** The bank clicks that withdraw `amount` of `id` (Infinity: all of it), or null when the bank has none. */
  function withdrawClicks(player, id, amount) {
    const layout = Bank.layout(player);
    const slot = layout.findIndex((entry) => entry?.item?.getId?.() === id && entry.item.getAmount() > 0);
    if (slot < 0) return null;
    const click = {
      type: "widget_action", widgetId: (Bank.MAIN_INTERFACE_ID << 16) | Bank.ITEMS_CHILD, groupId: Bank.MAIN_INTERFACE_ID,
      childId: Bank.ITEMS_CHILD, slot, itemId: Bank.displayItemId(layout[slot].item),
    };
    if (amount === 1) return [{ ...click, buttonNum: 2, option: "Withdraw-1" }];
    if (!Number.isFinite(amount) || amount >= layout[slot].item.getAmount()) return [{ ...click, buttonNum: 7, option: "Withdraw-All" }];
    return [{ ...click, buttonNum: 6, option: "Withdraw-X" }, { type: "dialogue_amount", amount }];
  }

  /** Read the new bank layout only after the client's withdrawal has reached the player's turn. */
  async function withdrawBankItem(job, id, amount, noted = false) {
    const { player } = job;
    const clicks = withdrawClicks(player, id, amount);
    if (!clicks) return;
    const noteId = noted ? maker.noted(id) : -1;
    const received = noteId >= 0 ? noteId : id;
    const before = player.getInventory().getAmount(received);
    for (const click of clicks) send(job, click);
    await until(job, () => player.getInventory().getAmount(received) > before || !Bank.isOpen(player), BANK_UPDATE_TICKS);
  }

  /** An essence load can use any of the altar's accepted types to fill the remaining slots. */
  async function withdrawInput(job, input) {
    const { player } = job;
    for (const id of inputIds(input)) {
      const amount = input.alternatives ? Math.min(input.amount, free(player)) : input.amount;
      if (amount <= 0 || job.stoppedFlag) return;
      await withdrawBankItem(job, id, amount, input.noted);
    }
  }

  async function depositMakeInventory(job) {
    const { player } = job;
    const slots = free(player);
    if (slots === INVENTORY_SLOTS) return;
    send(job, { type: "bank_deposit_inventory" });
    await until(job, () => free(player) > slots || !Bank.isOpen(player), BANK_UPDATE_TICKS);
  }

  /** To the bank: everything in, the tools and a batch out. Answers null, "out" when the bank has no more,
   *  "stopped", or why not. */
  async function restock(job, recipe) {
    const { player } = job;
    const opened = await openBank(job);
    if (opened) return opened;
    await depositMakeInventory(job);
    // What fell for want of room last time (Superglass Make's glass): picked up, and in the bank with the rest.
    if (recipe.pickUp && (await pickUpDropped(job, recipe.pickUp))) {
      const again = await openBank(job);
      if (again) return again;
      await depositMakeInventory(job);
    }
    const noting = player.withdrawAsNote?.() === true;
    const wanted = maker.batch(player, recipe);
    await noteMode(job, false);
    for (const tool of [...wanted.tools, ...(recipe.optionalTools ?? [])]) {
      if (player.getInventory().getAmount(tool) > 0 || player.getEquipment?.()?.contains?.(tool)) continue;
      await withdrawBankItem(job, tool, recipe.keepAll || core.ItemDefinition.forId(tool)?.isStackable?.() ? Infinity : 1);
      if (job.stoppedFlag) return "stopped";
    }
    for (const input of wanted.inputs) {
      await noteMode(job, Boolean(input.noted));
      await withdrawInput(job, input);
      if (job.stoppedFlag) return "stopped";
    }
    await noteMode(job, noting);
    send(job, { type: "interface_close" });
    await until(job, () => !Bank.isOpen(player), BANK_UPDATE_TICKS);
    if (job.stoppedFlag) return "stopped";
    // Runecraft: the essence pouches carried filled, and the inventory topped up with essence again.
    if (recipe.runecraft?.pouches?.length) {
      const trouble = await fillPouches(job, recipe);
      if (trouble) return trouble;
    }
    if (!maker.hasSet(player, recipe)) {
      if (recipe.runecraft && maker.makeable(player, recipe) > 0) {
        return "You stop auto-skilling: couldn't withdraw the supplies for the altar.";
      }
      return "out";
    }
    show(job);
    return null;
  }

  /** One batch: started at its station or in the inventory, its menu answered, and waited out. Answers "ok",
   *  "stopped", or why not. */
  async function makeBatch(job, recipe) {
    const { player } = job;
    if (recipe.itemOption) return oneByOne(job, recipe);
    if (recipe.spell) return recipe.menu ? castForMenu(job, recipe) : castOnAll(job, recipe);
    if (recipe.castSelf) return castSelf(job, recipe);
    if (recipe.firemaking) return burnAll(job, recipe);
    if (recipe.pairEach) return pairOneByOne(job, recipe);
    if (recipe.runecraft) return craftRunes(job, recipe);
    if (recipe.ectofuntus) return ectoTrip(job, recipe);
    if (recipe.ralos) return ralosTrip(job, recipe);
    if (recipe.pyre) return pyreTrip(job, recipe);
    const before = inputsCarried(player, recipe);
    // Watchdog (2026-11-27): a bot's make window left open by its last job is shut before the station is clicked.
    // The logs of 26-27 Nov show the pattern behind "The selected station produced nothing": one job at the anvil runs
    // to its end ("13 step(s) ok of 13"), the bot banks, comes back with new bars, and the next job answers at once
    // ("menu: answered") with no session ever started: it answered the old window, still counted as open, before its
    // click on the anvil had opened a new one.
    if (job.managed) {
      try {
        if ((player.getInterfaceId?.() ?? -1) > 0) player.getPacketSender?.()?.sendInterfaceRemoval?.();
        if (player.getCreationMenu?.()) player.getPacketSender?.()?.closeCreationMenu?.();
      } catch {
        // answered as before
      }
    }
    if (recipe.station) {
      // Looked up once a run and kept (a station doesn't move); looked up again only after a batch it made nothing at
      // (a fire that went out).
      job.stations ??= new Map();
      const picked = job.plan.site;
      const station = (picked && maker.matchesStation(recipe.station, picked.id, player) ? picked : null)
        ?? job.stations.get(recipe.key)
        ?? maker.stations(player, recipe, job.home)[0] ?? maker.stations(player, recipe, tileOf(player.getLocation()))[0];
      if (!station) return `there's no ${recipe.station.names[0].toLowerCase()} near.`;
      job.stations.set(recipe.key, station);
      job.lastStation = { id: station.id, x: station.x, y: station.y, z: station.z };
      // On another floor (stairs between), far off, or after a batch that made nothing there (a closed door between):
      // walked to first, as to the bank, the route planner opening doors on the way.
      const standing = tileOf(player.getLocation());
      if (station.z !== standing.z || chebyshev(station, standing) > STATION_CLICK_TILES || job.walkToStation?.has(recipe.key)) {
        show(job, `Walking to the ${recipe.station.names[0].toLowerCase()}.`);
        const went = await travel.walkToObject(job.ctx, station, { far: Boolean(picked) });
        if (went === "stopped") return "stopped";
        if (went !== "arrived") return `${went.charAt(0).toLowerCase()}${went.slice(1)}`;
        show(job);
      }
      if (recipe.station.use === "option") {
        send(job, { type: "object_option", id: station.id, x: station.x, y: station.y, action: recipe.station.option });
      } else {
        const slot = slotOf(player, recipe.inputs[0].id);
        if (slot < 0) return "ok";
        send(job, { type: "item_on_object", objectId: station.id, x: station.x, y: station.y, itemId: recipe.inputs[0].id, slot, widgetId: maker.itemsWidget });
      }
    } else if (recipe.pair) {
      const [first, second] = recipe.pair;
      const a = slotOf(player, first);
      const b = slotOf(player, second);
      if (a < 0 || b < 0) return "ok";
      send(job, { type: "inventory_use_on", slot: a, itemId: first, target: { kind: "inventory", slot: b, itemId: second } });
    }
    let answered = await answerMenu(job, recipe, before);
    if (answered === "stopped") return "stopped";
    // Watchdog (2026-11-26): a bot whose item-on-item opened nothing uses them on each other once more.
    if (answered === "nothing" && job.managed && !recipe.station && recipe.pair) {
      const [first, second] = recipe.pair;
      const a = slotOf(player, first);
      const b = slotOf(player, second);
      if (a >= 0 && b >= 0) {
        send(job, { type: "inventory_use_on", slot: b, itemId: second, target: { kind: "inventory", slot: a, itemId: first } });
        answered = await answerMenu(job, recipe, before);
        if (answered === "stopped") return "stopped";
        answered = `retried: ${answered}`;
      }
    }
    // Watchdog (2026-11-26): kept for a managed job's "made nothing" reason (see startManaged).
    job.lastAnswer = `${answered}, ${before} input(s) carried, ${player.getInventory().getFreeSlots()} free slot(s)`;
    const fruitless = job.fruitless;
    const outcome = await waitBatch(job, recipe, before);
    job.walkToStation ??= new Set();
    if (job.fruitless > fruitless) { job.stations?.delete(recipe.key); job.walkToStation.add(recipe.key); }
    else job.walkToStation.delete(recipe.key);
    return outcome;
  }

  /** "How many?" answered with All (the chatbox's skillmulti, or the anvil's own window). */
  async function answerMenu(job, recipe, start) {
    const { player } = job;
    let lastTile = null;
    let stable = 0;
    for (let ticks = 0; ticks < START_TICKS; ticks++) {
      await sleep(1);
      if (job.stoppedFlag) return "stopped";
      // "How many shards would you like to crush?" (an amount typed in: crystal shards): all of them.
      if (recipe.menu === "amount" && player.getEnteredAmountAction?.()) {
        send(job, { type: "dialogue_amount", amount: inputsCarried(player, recipe) });
        return "answered";
      }
      const menu = player.getCreationMenu?.();
      // Server custom (kofi, 2026-11-24): answered only once the walk to the station has fully ended. The cooking and
      // smelting stop at once when the player is still moving ("[cooking] bot ... stopped: moving", every bot batch at
      // a range or furnace: "The selected station produced nothing"); a player's own click comes after the last step.
      const stillMoving = busy(player) || player.getMovementQueue?.()?.isMovings?.() === true || player.getForceMovement?.() != null;
      // A bot's walk up to the station can still take one more step after the menu is up (its route ends a tile on),
      // and that step stops the cooking or smelting: a bot answers once it has stood on one tile for 2 ticks.
      const tile = `${player.getLocation().getX()},${player.getLocation().getY()},${player.getLocation().getZ()}`;
      stable = tile === lastTile && !stillMoving ? stable + 1 : 0;
      lastTile = tile;
      if (menu && (stillMoving || (job.managed && stable < 2)) && ticks < START_TICKS - 2) continue;
      if (menu && recipe.menu === "skillmulti") {
        const items = menu.getItems?.() ?? [];
        let index = items.indexOf(recipe.output);
        if (index < 0) index = items.indexOf(recipe.inputs[0].id);
        if (index < 0) index = 0;
        send(job, { type: "dialogue_continue", widgetId: (maker.skillmulti.group << 16) | (maker.skillmulti.firstItem + index), childIndex: maker.skillmulti.all });
        return "answered";
      }
      // A window of the station's own (the anvil's, the furnace's jewellery): All, then the piece.
      const group = recipe.menu === "anvil" ? maker.anvil.group : recipe.menu === "interface" ? recipe.menuGroup : null;
      if (group !== null && player.getInterfaceId?.() === group) {
        // Watchdog (2026-11-26 20:05): a bot answers the anvil's window only once it stands still too, as it does the
        // chatbox menu above ("[smithing] bot ... stopped (smith): moved (queue 2 ...) 1 tick in": its walk up to the
        // anvil was still going, the session stopped at once, "The selected station produced nothing").
        if (job.managed && (stillMoving || stable < 2) && ticks < START_TICKS - 2) continue;
        const click = (child) => send(job, { type: "widget_action", widgetId: (group << 16) | child, groupId: group, childId: child, buttonNum: 1 });
        click(recipe.menu === "anvil" ? maker.anvil.all : recipe.menuAll);
        click(recipe.component);
        return "answered";
      }
      if (recipe.busy(player) || inputsCarried(player, recipe) < start) return "started";
      if (dialogueOpen(player) && !menu) return "message";
      // Watchdog (2026-11-26): a bot waits 8 ticks for the menu, not 2 (its use-on did nothing 100 times an hour).
      if (ticks > (job.managed ? 8 : 2) && !busy(player)) return "nothing";
    }
    return "nothing";
  }

  /** Waits while the batch goes on, crediting what it uses; answers "ok" once it's used up or has stopped. */
  async function waitBatch(job, recipe, start) {
    const { player } = job;
    let last = inputsCarried(player, recipe);
    if (last < start) { credit(job, recipe, start - last); }
    let idle = 0;
    while (!job.stoppedFlag) {
      await sleep(1);
      if (job.levelUp || (dialogueOpen(player) && !player.getCreationMenu?.())) {
        job.levelUp = false;
        if (!(await clickPastDialogue(job))) return "a message needs you.";
      }
      const now = inputsCarried(player, recipe);
      if (now < last) { credit(job, recipe, last - now); last = now; idle = 0; }
      else idle = recipe.busy(player) ? 0 : idle + 1;
      // Watchdog (2026-11-26 19:35): a bot's batch that has made nothing yet waits 16 ticks, not 6. The smelting session
      // of a job that had just failed "The selected station produced nothing" was found still running 7 seconds later
      // (a slow tick starts it late), at furnaces, anvils and the spinning wheel alike.
      if (!maker.hasSet(player, recipe) || idle >= (job.managed && now >= start ? 16 : MAKE_IDLE_TICKS)) break;
    }
    if (job.stoppedFlag) return "stopped";
    if (inputsCarried(player, recipe) >= start) job.fruitless++;
    return "ok";
  }

  /** The item's own option on each of them (Clean a herb, Bury a bone). */
  async function oneByOne(job, recipe) {
    const { player } = job;
    const id = recipe.inputs[0].id;
    const start = inputsCarried(player, recipe);
    let sent = 0;
    for (let slot = 0; slot < player.getInventory().getItems().length; slot++) {
      const item = player.getInventory().getItems()[slot];
      if (!item || item.getId() !== id) continue;
      send(job, { type: "inventory_action", slot, itemId: id, widgetId: INVENTORY_WIDGET, option: recipe.itemOption });
      sent++;
      if (recipe.everyTicks) await sleep(recipe.everyTicks);
      else if (sent % (recipe.perTick ?? 1) === 0) await sleep(1);
      if (job.stoppedFlag) return "stopped";
      if (job.levelUp || dialogueOpen(player)) {
        job.levelUp = false;
        if (!(await clickPastDialogue(job))) return "a message needs you.";
      }
    }
    await sleep(2);
    const used = start - inputsCarried(player, recipe);
    if (used > 0) credit(job, recipe, used);
    else job.fruitless++;
    return "ok";
  }

  /**
   * A spell cast from the spellbook that then asks what to make (Crossbow Bolt Enchantments: the cast opens the
   * game's own "how many" menu over the bolts it could enchant, and the enchanting goes on by itself from there,
   * ten bolts a cast). The cast, the menu answered with All, and then waited out.
   */
  async function castForMenu(job, recipe) {
    const { player } = job;
    const spell = maker.spell(recipe.spell);
    if (!spell) return "the spell isn't there.";
    let misses = 0;
    while (!job.stoppedFlag && maker.hasSet(player, recipe) && misses < FRUITLESS_BATCHES) {
      const start = inputsCarried(player, recipe);
      const group = spell.widgetId >>> 16;
      const child = spell.widgetId & 0xffff;
      send(job, { type: "widget_action", widgetId: spell.widgetId, groupId: group, childId: child, buttonNum: 1 });
      const answered = await answerMenu(job, recipe, start);
      if (answered === "stopped") return "stopped";
      if (answered === "message" && !(await clickPastDialogue(job))) return "a message needs you.";
      await waitRepeats(job, recipe);
      if (job.levelUp || dialogueOpen(player)) {
        job.levelUp = false;
        if (!(await clickPastDialogue(job))) return "a message needs you.";
      }
      const used = start - inputsCarried(player, recipe);
      if (used > 0) { credit(job, recipe, used); misses = 0; } else misses++;
    }
    if (job.stoppedFlag) return "stopped";
    if (misses >= FRUITLESS_BATCHES) job.fruitless = FRUITLESS_BATCHES;
    return "ok";
  }

  /** The spell on each of them, at the spell's pace (High Level Alchemy, an enchantment, Superheat Item). */
  async function castOnAll(job, recipe) {
    const { player } = job;
    const spell = maker.spell(recipe.spell);
    const target = core.CacheDefinitions?.getComponentId?.("inventory:items");
    if (!spell || !Number.isInteger(target)) return "the spell isn't there.";
    // Noted only for alching; the rest work on the item itself.
    const ids = [recipe.inputs[0].id, recipe.noted ? maker.noted(recipe.inputs[0].id) : -1].filter((id) => id >= 0);
    let misses = 0;
    while (!job.stoppedFlag && maker.hasSet(player, recipe) && misses < FRUITLESS_BATCHES) {
      const id = ids.find((each) => slotOf(player, each) >= 0);
      if (id === undefined) break;
      const start = inputsCarried(player, recipe);
      send(job, { type: "widget_target", sourceWidgetId: spell.widgetId, sourceItemId: spell.itemId, sourceSlot: -1, targetWidgetId: target, targetSlot: slotOf(player, id), targetItemId: id });
      // A spell that goes on by itself (Plank Make) is waited out; the rest are cast again at their pace.
      if (recipe.repeats) await waitRepeats(job, recipe);
      else await sleep(recipe.everyTicks ?? 5);
      if (job.levelUp || dialogueOpen(player)) {
        job.levelUp = false;
        if (!(await clickPastDialogue(job))) return "a message needs you.";
      }
      const used = start - inputsCarried(player, recipe);
      if (used > 0) { credit(job, recipe, used); misses = 0; } else misses++;
    }
    if (job.stoppedFlag) return "stopped";
    if (misses >= FRUITLESS_BATCHES) job.fruitless = FRUITLESS_BATCHES;
    return "ok";
  }

  /** Waits while a spell that goes on by itself keeps using what it works on, a cast at a time (String Jewellery every
   *  3 ticks, Plank Make every 6): over once none has gone for longer than its pace, or none is left. */
  async function waitRepeats(job, recipe) {
    const { player } = job;
    let last = inputsCarried(player, recipe);
    let idle = 0;
    while (!job.stoppedFlag && last > 0) {
      await sleep(1);
      if (job.levelUp || dialogueOpen(player)) {
        job.levelUp = false;
        if (!(await clickPastDialogue(job))) return;
        continue;
      }
      const now = inputsCarried(player, recipe);
      if (now < last) { last = now; idle = 0; } else if (++idle > (recipe.everyTicks ?? 5) + 2) return;
    }
  }

  /** One item on another, a product a use (a "manual" mix: Sanfew salve's steps), at its pace. */
  async function pairOneByOne(job, recipe) {
    const { player } = job;
    const start = inputsCarried(player, recipe);
    const [first] = recipe.pair;
    let misses = 0;
    while (!job.stoppedFlag && maker.hasSet(player, recipe) && misses < FRUITLESS_BATCHES) {
      // The second the recipe's, or of "any one of" tools whichever is carried (a watering can, its water going down).
      const second = recipe.anyTool ? recipe.anyTool.find((tool) => slotOf(player, tool) >= 0) ?? recipe.pair[1] : recipe.pair[1];
      const a = slotOf(player, first);
      const b = slotOf(player, second);
      if (a < 0 || b < 0) break;
      const before = inputsCarried(player, recipe);
      send(job, { type: "inventory_use_on", slot: a, itemId: first, target: { kind: "inventory", slot: b, itemId: second } });
      await sleep(recipe.everyTicks ?? 2);
      if (job.levelUp || dialogueOpen(player)) {
        job.levelUp = false;
        if (!(await clickPastDialogue(job))) return "a message needs you.";
      }
      misses = inputsCarried(player, recipe) < before ? 0 : misses + 1;
    }
    if (job.stoppedFlag) return "stopped";
    const used = start - inputsCarried(player, recipe);
    if (used > 0) credit(job, recipe, used);
    else job.fruitless++;
    return "ok";
  }

  /** A spell cast on the inventory, again while there's what it works on (Spin Flax, Tan Leather). */
  async function castSelf(job, recipe) {
    const { player } = job;
    const spell = maker.spell(recipe.castSelf);
    if (!spell) return "the spell isn't there.";
    let misses = 0;
    while (!job.stoppedFlag && maker.hasSet(player, recipe) && misses < FRUITLESS_BATCHES) {
      const start = inputsCarried(player, recipe);
      send(job, { type: "widget_action", widgetId: spell.widgetId, groupId: spell.widgetId >>> 16, childId: spell.widgetId & 0xffff, buttonNum: 1, option: "Cast", itemId: spell.itemId });
      if (recipe.repeats) await waitRepeats(job, recipe);
      else await sleep(recipe.everyTicks ?? 5);
      if (job.levelUp || dialogueOpen(player)) {
        job.levelUp = false;
        if (!(await clickPastDialogue(job))) return "a message needs you.";
      }
      const used = start - inputsCarried(player, recipe);
      if (used > 0) { credit(job, recipe, used); misses = 0; } else misses++;
    }
    if (job.stoppedFlag) return "stopped";
    if (misses >= FRUITLESS_BATCHES) job.fruitless = FRUITLESS_BATCHES;
    return "ok";
  }

  /** The player's own `itemId` on the floor about (it fell for want of room), picked up with the bank closed. */
  async function pickUpDropped(job, itemId) {
    const { player } = job;
    const manager = api.getItemOnGroundManager?.();
    const here = tileOf(player.getLocation());
    const lying = () => (manager?.ownedBy?.(player.getUsername()) ?? []).filter((ground) => ground.getItem().getId() === itemId
      && ground.getPosition().getZ() === here.z && chebyshev(tileOf(ground.getPosition()), here) <= DROPPED_TILES);
    if (lying().length === 0) return false;
    send(job, { type: "interface_close" });
    await sleep(1);
    show(job, "Picking up what fell.");
    for (let picks = 0; picks < INVENTORY_SLOTS && free(player) > 0 && !job.stoppedFlag; picks++) {
      const ground = lying()[0];
      if (!ground) break;
      const where = ground.getPosition();
      send(job, { type: "ground_item_action", itemId, x: where.getX(), y: where.getY(), option: "Take" });
      for (let ticks = 0; ticks < LOOT_TICKS && manager.exists?.(ground) !== false && !job.stoppedFlag; ticks++) await sleep(1);
      if (manager.exists?.(ground)) break;
    }
    show(job);
    return true;
  }

  /** The pouches carried filled with essence (Fill), then the bank opened again for as much more as fits. */
  async function fillPouches(job, recipe) {
    const { player } = job;
    const carriedPouches = recipe.runecraft.pouches.map((id) => ({ id, slot: slotOf(player, id) })).filter((each) => each.slot >= 0);
    // Only with the inventory full of essence: the bank has more than fits, and the pouches carry the rest.
    if (carriedPouches.length === 0 || free(player) > 0) return null;
    const before = inputsCarried(player, recipe);
    for (const { id, slot } of carriedPouches) send(job, { type: "inventory_action", slot, itemId: id, widgetId: INVENTORY_WIDGET, option: "Fill" });
    await sleep(2);
    if (job.stoppedFlag) return "stopped";
    if (inputsCarried(player, recipe) >= before || free(player) === 0) return null;
    const opened = await openBank(job);
    if (opened) return opened;
    const noting = player.withdrawAsNote?.() === true;
    await noteMode(job, false);
    await withdrawInput(job, { ...recipe.inputs[0], amount: free(player) });
    await noteMode(job, noting);
    send(job, { type: "interface_close" });
    await until(job, () => !Bank.isOpen(player), BANK_UPDATE_TICKS);
    return null;
  }
  /** The pouches carried emptied (Empty), when they hold essence: true when the inventory took some. */
  async function emptyPouches(job, recipe) {
    const { player } = job;
    const carriedPouches = (recipe.runecraft.pouches ?? []).map((id) => ({ id, slot: slotOf(player, id) })).filter((each) => each.slot >= 0);
    if (carriedPouches.length === 0 || free(player) === 0) return false;
    const before = inputsCarried(player, recipe);
    for (const { id, slot } of carriedPouches) send(job, { type: "inventory_action", slot, itemId: id, widgetId: INVENTORY_WIDGET, option: "Empty" });
    await sleep(2);
    return inputsCarried(player, recipe) > before;
  }

  /** A trip to the altar: walked to its ruins, in (Enter with a tiara or cape, else the talisman used on them), the
   *  essence crafted at the altar, and out through the portal. */
  async function craftRunes(job, recipe) {
    const { player } = job;
    const { at, enters, talisman, name, direct, bind, combine } = recipe.runecraft;
    const altarName = `${name.toLowerCase()} altar`;
    const teleported = (from) => until(job, () =>
      chebyshev(tileOf(player.getLocation()), from) > TELEPORTED_TILES && !player.busy?.(), RUINS_TICKS);
    if (!direct) {
      show(job, `Walking to the ${altarName} ruins.`);
      const reached = await travel.walkToObject(job.ctx, at, { far: Boolean(job.plan.site) });
      if (job.stoppedFlag) return "stopped";
      if (reached !== "arrived") return `you couldn't reach the ${altarName} ruins.`;
      const outside = tileOf(player.getLocation());
      show(job, `Entering the ${altarName}.`);
      if (enters) {
        send(job, { type: "object_option", id: at.id, x: at.x, y: at.y, action: "Enter" });
      } else {
        const slot = slotOf(player, talisman);
        if (slot < 0) return "you have no talisman for those ruins.";
        send(job, { type: "item_on_object", objectId: at.id, x: at.x, y: at.y, itemId: talisman, slot, widgetId: maker.itemsWidget });
      }
      if (!(await teleported(outside))) return job.stoppedFlag ? "stopped" : `the ${altarName} ruins wouldn't let you in.`;
    }
    if (job.stoppedFlag) return "stopped";
    const landing = tileOf(player.getLocation());
    const runeId = core.ItemIdentifiers?.[`${name.toUpperCase()}_RUNE`];
    const altar = direct ? at : maker.stations(player, { station: { names: ["Altar"], use: "option", option: "Craft-rune" } },
      landing, ALTAR_TILES).find((station) => {
      const request = { player, objectId: station.id, rune: null };
      api.emitCustomEvent("runecrafting:altar-rune", request);
      return request.rune !== null && request.rune.runeId === runeId;
    });
    if (!altar) return `the ${altarName} couldn't be found after entering.`;
    // Use the portal beside the entry landing. Some temples have another portal across the altar.
    const portal = direct ? null : maker.stations(player, { station: { names: ["Portal"], use: "option", option: "Use" } },
      landing, ALTAR_TILES)[0];
    show(job, `Walking to the ${altarName}.`);
    const reached = await travel.walkToObject(job.ctx, altar, { far: direct && Boolean(job.plan.site) });
    if (job.stoppedFlag) return "stopped";
    if (reached !== "arrived") return `you couldn't reach the ${altarName}.`;

    show(job);
    const used = bind ?? combine;
    const inventory = player.getInventory();
    const productCount = () => Number.isInteger(recipe.output) ? inventory.getAmount(recipe.output) : -inputsCarried(player, recipe);
    for (let round = 0; round < 6 && !job.stoppedFlag; round++) {
      // The altar may need multiple clicks: Daeyalt essence is bound separately, and each tiara is bound on its own.
      while (!job.stoppedFlag && maker.hasSet(player, recipe)) {
        const inputs = inputsCarried(player, recipe);
        const before = productCount();
        if (used) {
          const slot = slotOf(player, used);
          if (slot < 0) return `the item to use on the ${altarName} is missing.`;
          send(job, { type: "item_on_object", objectId: altar.id, x: altar.x, y: altar.y, itemId: used, slot, widgetId: maker.itemsWidget });
        } else {
          send(job, { type: "object_option", id: altar.id, x: altar.x, y: altar.y, action: "Craft-rune" });
        }
        const crafted = await until(job, () => inputsCarried(player, recipe) < inputs, bind ? BIND_TICKS : RUINS_TICKS);
        if (job.stoppedFlag) return "stopped";
        if (!crafted) return `the ${altarName} didn't use the ${bind ? "tiaras" : "essence"}.`;
        const made = productCount() - before;
        job.total += made;
        job.counts.set(recipe.key, (job.counts.get(recipe.key) ?? 0) + made);
        job.lastGathered = cycle();
        gain(job, recipe.output, made);
        show(job);
        if (job.levelUp || levelUpOpen(player)) {
          job.levelUp = false;
          if (!(await clickPastDialogue(job))) return "a level-up message needs you.";
        }
      }
      if (job.stoppedFlag || !(await emptyPouches(job, recipe))) break;
    }
    if (job.stoppedFlag) return "stopped";
    if (!direct) {
      if (!portal) return `the ${altarName} exit portal couldn't be found.`;
      show(job, `Leaving the ${altarName}.`);
      const here = tileOf(player.getLocation());
      const reached = await travel.walkToObject(job.ctx, portal);
      if (job.stoppedFlag) return "stopped";
      if (reached !== "arrived") return `you couldn't reach the ${altarName} exit portal.`;
      send(job, { type: "object_option", id: portal.id, x: portal.x, y: portal.y, action: "Use" });
      if (!(await teleported(here))) return job.stoppedFlag ? "stopped" : `the ${altarName} exit portal didn't take you outside.`;
    }
    show(job);
    return job.stoppedFlag ? "stopped" : "ok";
  }

  /**
   * Logs lit one after another with the tinderbox (or a bow), each from where the last fire left the player.
   *
   * A log is lit on the ground, not in the pack: the tinderbox puts it underfoot at once and the player strikes it
   * every few ticks until it catches. Waiting a flat 20 ticks for that gave up on logs that were still being lit,
   * left them lying there and sent the tinderbox at the next one (his 11-13 report: "during firemaking, he tries
   * lighting a log, gives up on it and leaves it unfired, then does another fire, sometimes, wasting so many logs ...
   * often happens when fires take too long to light"). So the wait follows the skill's own session -- while it is
   * lighting, it is left to light -- and a log of ours already lying there unlit is lit from the ground, by its own
   * Light option, rather than spending another from the pack.
   */
  async function burnAll(job, recipe) {
    const { player } = job;
    const tinderbox = recipe.anyTool ? recipe.anyTool.find((tool) => slotOf(player, tool) >= 0) ?? recipe.anyTool[0] : recipe.tools[0];
    const log = recipe.inputs[0].id;
    const Firemaking = maker.firemaking();
    const blocked = (tile) => Boolean(Firemaking?.isFireTileBlocked?.(new core.Location(tile.x, tile.y, tile.z), player.getPrivateArea?.() ?? null));
    /**
     * A log of the kind being burnt, the player's own, lying by `at` (where they stand by default): one a light left
     * unfired. It's looked for by the tile the log was put on rather than by where the player is now, because a
     * player who has stepped away since would otherwise look to have burnt it.
     */
    const lying = (at = tileOf(player.getLocation()), reach = BURN_REACH) => {
      const manager = api.getItemOnGroundManager?.();
      if (!manager?.ownedBy) return null;
      return manager.ownedBy(player.getUsername()).find((each) => {
        const where = each.getPosition();
        return each.getItem().getId() === log && where.getZ() === at.z && chebyshev(tileOf(where), at) <= reach;
      }) ?? null;
    };
    /** A log of ours left lying unfired is taken back, so a give-up never costs the log. */
    const reclaim = async (at) => {
      for (let go = 0; go < 2; go++) {
        const left = lying(at, BURN_LOOK);
        if (!left) return;
        const where = left.getPosition();
        send(job, { type: "ground_item_action", itemId: log, x: where.getX(), y: where.getY(), option: "Take" });
        for (let ticks = 0; ticks < BURN_TAKE_TICKS && !job.stoppedFlag && lying(at, BURN_LOOK); ticks++) await sleep(1);
        if (job.stoppedFlag) return;
      }
    };
    // Lights that never started at all, and strikes on a log that hasn't caught yet.
    let misses = 0;
    let tries = 0;
    // Lit from where the player started (by the bank, out of doors), each batch.
    if (chebyshev(tileOf(player.getLocation()), job.home) > 0) {
      const there = await travel.walk(job.ctx, job.home, 0);
      if (there === "stopped") return "stopped";
    }
    while (!job.stoppedFlag && maker.hasSet(player, recipe) && misses < FRUITLESS_BATCHES) {
      // A fire can't go where one is (or an object): the nearest tile about where one can.
      const here = tileOf(player.getLocation());
      if (blocked(here)) {
        let spot = null;
        for (let reach = 1; reach <= 6 && !spot; reach++) {
          for (let dx = -reach; dx <= reach && !spot; dx++) {
            for (let dy = -reach; dy <= reach && !spot; dy++) {
              const tile = { x: here.x + dx, y: here.y + dy, z: here.z };
              if (Math.max(Math.abs(dx), Math.abs(dy)) === reach && !blocked(tile)) spot = tile;
            }
          }
        }
        if (!spot) return "there's nowhere to light a fire here.";
        const moved = await travel.walk(job.ctx, spot, 0);
        if (moved === "stopped") return "stopped";
        if (moved !== "arrived") misses++;
        continue;
      }
      const start = inputsCarried(player, recipe);
      const a = slotOf(player, tinderbox);
      if (a < 0) break;
      // One of ours lying about unfired is struck again where it lies (the ground action walks the player to it);
      // only with none is another taken from the pack.
      const unfired = lying(undefined, BURN_LOOK);
      const b = unfired ? -1 : slotOf(player, log);
      if (!unfired && b < 0) break;
      // Where the log is being lit: the tile it's already on, else the one the player is standing on, which is where
      // the tinderbox puts it.
      const at = unfired ? tileOf(unfired.getPosition()) : tileOf(player.getLocation());
      if (unfired) {
        send(job, { type: "ground_item_action", itemId: log, x: at.x, y: at.y, option: "Light", optionIndex: GROUND_LOG_LIGHT });
      } else {
        send(job, { type: "inventory_use_on", slot: a, itemId: tinderbox, target: { kind: "inventory", slot: b, itemId: log } });
      }
      // Waited out while the skill is lighting; a session that never starts is given up on, and one that ends with
      // the log still lying there didn't catch, so it isn't counted and the next go strikes that same log.
      let lit = false;
      let lighting = false;
      for (let ticks = 0; ticks < BURN_TICKS && !job.stoppedFlag; ticks++) {
        await sleep(1);
        if (job.levelUp || dialogueOpen(player)) {
          job.levelUp = false;
          if (!(await clickPastDialogue(job))) return "a message needs you.";
        }
        if (recipe.busy(player)) { lighting = true; continue; }
        if (!lighting && ticks < BURN_START_TICKS) continue;
        lit = !lying(at);
        break;
      }
      if (lit) {
        credit(job, recipe, unfired ? 1 : Math.max(1, start - inputsCarried(player, recipe)));
        misses = 0;
        tries = 0;
      } else if (lighting) {
        // It was being struck and didn't catch: struck again, as a player would, and only after many goes given up
        // on -- with the log taken back rather than left lying.
        tries++;
        if (tries >= BURN_TRIES) {
          await reclaim(at);
          tries = 0;
          misses++;
        }
      } else misses++;
      await sleep(1);
    }
    // Nothing of ours is left on the ground when the burning ends, however it ends.
    if (!job.stoppedFlag) await reclaim(tileOf(player.getLocation()));
    if (job.stoppedFlag) return "stopped";
    if (misses >= FRUITLESS_BATCHES) job.fruitless = FRUITLESS_BATCHES;
    return "ok";
  }

  /**
   * Run on whenever there's energy; once it ran out, not again until RUN_AGAIN_ENERGY has come back, so the player
   * isn't clicked into a run they lose in a tick. Run switched off by the player themselves (or by something in the
   * game) with energy to spare is left alone until it's worth clicking on again.
   */
  function keepRunning(job) {
    const { player } = job;
    if (job.stoppedFlag || typeof player.isRunningReturn !== "function") return;
    const empty = () => player.getAttribute(RUN_EMPTY_ATTRIBUTE) === true;
    const setEmpty = (on) => player.setAttribute(RUN_EMPTY_ATTRIBUTE, Boolean(on));
    if (player.isRunningReturn()) { job.wasRunning = true; setEmpty(false); return; }
    const energy = player.getRunEnergy?.() ?? 0;
    // The energy regenerates within the tick it ran out in, so running out shows as run going off with none left.
    if (job.wasRunning) { job.wasRunning = false; setEmpty(energy <= RAN_OUT_AT_MOST); }
    if (energy <= 0) { setEmpty(true); return; }
    if (empty() && energy < RUN_AGAIN_ENERGY) return;
    if (cycle() - job.runClickedAt < RUN_RETRY_TICKS) return;
    setEmpty(false);
    job.runClickedAt = cycle();
    send(job, { type: "varp_transmit", varpId: RUN_MODE_VARP, value: 1 });
  }

  function tick() {
    const now = cycle();
    for (let index = waiters.length - 1; index >= 0; index--) {
      if (waiters[index].at > now) continue;
      const [waiter] = waiters.splice(index, 1);
      waiter.resolve();
    }
    for (const job of [...jobs.values()]) {
      const seconds = job.plan.limit?.seconds;
      if (!job.walking && seconds > 0 && Date.now() - job.startedAt >= seconds * 1000) {
        stop(job.player, "You stop auto-skilling: time limit reached.");
        continue;
      }
      keepRunning(job);
      // Low on hitpoints while something's hitting them: said once a minute at most (notify.js).
      const attacker = job.player.getCombat?.()?.getAttacker?.();
      if (attacker && hurt(job.player)) {
        const name = attacker.isPlayer?.() ? attacker.getUsername?.() : attacker.getCurrentDefinition?.(job.player)?.getName?.();
        notifier.notify(job.player, "lowhp", `${runTitle(job)}: low hitpoints`,
          `${job.player.getHitpoints()}/${maxHitpoints(job.player)} hitpoints${name ? `, fighting ${name}` : ""}.`);
      }
      if (!job.managed && !job.walking && !job.slayerCompleted && timeBank?.enabled && timeBank.spend(job.player, TICK_SECONDS) <= 0) {
        stop(job.player, "You've used up your auto-skill time. Skill by hand to earn more.");
      }
    }
  }

  /** The recorded assignment's live remainder, including while its run is paused or returning. */
  function slayerRemaining(player, assignment, revision, completed = false) {
    if (!assignment) return undefined;
    if (completed) return 0;
    const current = scanner.slayerTask?.(player);
    if (!sameTask(assignment, current) || (revision !== undefined && revision !== (taskRevisions.get(player) ?? 0))) return 0;
    // Slayer owns this count: bracelets and manual kills need not match the run's action tally.
    const count = Number(current.count);
    return Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  }

  /**
   * The run panel's tally (panel.js), or null while the player isn't auto-skilling: what the run is doing and where,
   * how long it has gone on, how many it has done (its own counts), the XP each skill has handed it, and what it has
   * picked up and what that's worth (supplies.js's Grand Exchange prices).
   */
  function summary(player) {
    const job = jobs.get(player);
    if (!job) return null;
    const seconds = Math.max(0, (Date.now() - (job.startedAt ?? Date.now())) / 1000);
    const perHour = (count) => (seconds >= RATE_AFTER_SECONDS && count > 0 ? Math.round((count * 3600) / seconds) : null);
    const xp = [...(job.xp ?? new Map())]
      .map(([skill, gained]) => ({ skill, gained: Math.round(gained), perHour: perHour(gained) }))
      .sort((a, b) => b.gained - a.gained);
    let items = 0;
    let worth = 0;
    for (const [id, amount] of job.loot ?? new Map()) {
      items += amount;
      worth += supplies?.worth?.(id, amount) ?? 0;
    }
    return {
      title: "Auto-skill",
      doing: capitalise(doingOf(job)),
      where: whereOf(player, job),
      seconds,
      actions: job.total,
      actionsPerHour: perHour(job.total),
      slayerRemaining: slayerRemaining(player, job.task, job.taskRevision, job.slayerCompleted),
      xp,
      loot: { items, worth },
      paused: false,
    };
  }

  /**
   * The run panel's tally for a run the player paused: what it had done when they took over, frozen. The clock and
   * the rates stand still, so a pause never claims hours it didn't work; the assignment remainder stays live.
   */
  function pausedSummary(player) {
    const held = paused.get(player);
    if (!held) return null;
    const { tally } = held;
    const perHour = (count) => (tally.seconds >= RATE_AFTER_SECONDS && count > 0 ? Math.round((count * 3600) / tally.seconds) : null);
    let items = 0;
    let worth = 0;
    for (const [id, amount] of tally.loot) {
      items += amount;
      worth += supplies?.worth?.(id, amount) ?? 0;
    }
    // While the walk a Resume started is still going, the panel keeps the run's own tally and says it's on its way.
    const returning = Boolean(jobs.get(player)?.walking);
    return {
      title: returning ? "Auto-skill: resuming" : "Auto-skill: paused",
      doing: held.doing,
      where: returning ? "on its way back" : held.where,
      seconds: tally.seconds,
      actions: tally.total,
      actionsPerHour: perHour(tally.total),
      slayerRemaining: slayerRemaining(player, held.task, held.taskRevision, held.slayerCompleted),
      xp: tally.xp.map(([skill, gained]) => ({ skill, gained: Math.round(gained), perHour: perHour(gained) }))
        .sort((a, b) => b.gained - a.gained),
      loot: { items, worth },
      paused: !returning,
    };
  }

  return {
    start, stop, tick, pause, resume, isPaused, cancel, taskBankPreview, taskCampPreview, taskLoot,
    startManaged,
    // Server custom (kofi, 2026-11-26): the Grand Exchange trip, and whether a run or walk is going (fullauto.js).
    buyTrip,
    active: (player) => jobs.has(player),
    managed: (player) => jobs.get(player)?.managed === true,
    managedOutcome: (player) => managedOutcomes.get(player),
    // The panel's tally: the run the player paused (frozen, and kept through the walk a Resume starts), else the run
    // going on, else null.
    summary: (player) => pausedSummary(player) ?? summary(player),
    status: (player) => jobs.get(player)?.text ?? null,
    walkTo,
    startTrip,
    // The route planner (travel.js): the Auto-skill window's atlas checks each place's way there with its preflight.
    travel,
    // Where the player is walking to (a bank's name, or where they were at something), or null.
    walking: (player) => jobs.get(player)?.walking ?? null,
    // Whether that walk is the one back to where they were (its run starts there).
    walkingBack: (player) => Boolean(jobs.get(player)?.back),
    // Everyone auto-skilling right now (the run panel draws for each of them every tick).
    running: () => [...jobs.keys()],
    seams: { travel: travel.available(), notifications: notifier.available },
  };
}

module.exports = { createDriver, NEAREST_BANK, worthTurningOn, FIGHT_OFF_TILES };
