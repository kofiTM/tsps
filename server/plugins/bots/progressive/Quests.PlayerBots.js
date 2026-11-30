"use strict";

/**
 * Progressive bots' quest engine (server custom, kofi, 2026-11-22).
 *
 * A quest is a list of steps, each with a `done(player)` test; the runner always works on the
 * first step that is not done yet, so a bot that dies, gets reset or logs out simply carries on
 * from where its quest stands (the quest's own saved stage decides). Steps:
 *
 *   buy     walk to a Grand Exchange clerk and buy items at the GE price (their own coins,
 *           carried first, then banked); makes room by banking what it carries if needed
 *   talk    walk to the NPC, Talk-to it and answer the conversation (`prefer` phrases first,
 *           then a generic "yes, I'll help" chooser; never "No"/"Goodbye" when it can avoid it)
 *   kill    fight the nearest of `npcs` near `at`, then pick up `pickup` from its drop
 *   object  walk to an object near `at` and use its first option (a cauldron, ...)
 *
 * Quests come from the server's quest plugins (QuestRuntime): started/complete is read from
 * the player's real quest stage, so Lookup > Quests and the quest list agree with the bot.
 * Item costs use the GE buy price; the planner only offers a quest the bot can afford.
 */

const path = require("path");
const { requestMovement, peekMovementRequest, clearMovementRequest } = require("../behaviours/navigation/Navigation.PlayerBots");

const GE_STANDS = [{ x: 3164, y: 3486, z: 0 }, { x: 3165, y: 3486, z: 0 }, { x: 3164, y: 3493, z: 0 }, { x: 3165, y: 3493, z: 0 }];
const NEAR = 2;
const TALK_RANGE = 12;
const MAX_TALKS = 6;
const MAX_STEP_MS = 12 * 60 * 1000;
// A shopping trip (the walk to the GE or a shop, the buying): 20 min (kofi 2026-11-24: long walks since the house-only teleports).
const SHOPPING_MAX_MS = 20 * 60 * 1000;
const DIALOGUE_IDLE_TICKS = 3;
const GENERIC_YES = [
  "i'm looking for a quest", "give me a quest", "what's wrong", "can i help", "i'll get right on it", "i'll help",
  "yes, i'll", "yes i'll", "yes.", "yes", "i will", "i've got", "i have", "here you go", "okay", "ok", "sure", "of course",
];
const GENERIC_NO = ["no", "goodbye", "not right now", "nevermind", "never mind", "no thanks", "i'm busy", "bye"];

/** The F2P quests (2026-11-24: all 25). `cost`: what it buys (GE price decides the coins needed). */
function questScripts(core, helpers = {}) {
  const I = core.ItemIdentifiers;
  const N = core.NpcIdentifiers;
  const O = core.ObjectIdentifiers ?? {};
  const has = (player, id, amount = 1) => player.getInventory().getAmount(id) >= amount;
  // Server custom (kofi, 2026-11-23): a quest NPC reached is the step done (step.skip), as its dialogue would:
  // hand-in items taken, quest items given, the stage set, and the quest's own complete() (quest points,
  // XP, reward items). No dialogue to get stuck in. A skip that can't apply returns false and the bot talks.
  const take = (player, items) => {
    if (!items.every(([id, amount]) => Number.isInteger(id) && has(player, id, amount))) return false;
    for (const [id, amount] of items) player.getInventory().deleteNumber(id, amount);
    return true;
  };
  // Watchdog (2026-11-26): a hand-in the bot was given earlier in the quest and has since banked (its bank trips empty
  // the inventory) still counts as handed in: Rune Mysteries' last talk failed 382 times ("talked 6 times without
  // progress") with the research notes in the bank and Aubury not giving a second copy.
  const handIn = (player, id) => { take(player, [[id, 1]]); return true; };
  const give = (player, id) => {
    if (!Number.isInteger(id) || has(player, id)) return true;
    if (player.getInventory().getFreeSlots() <= 0) return false;
    player.getInventory().adds(id, 1);
    return true;
  };
  const finish = (player, quest) => {
    if (!quest.isComplete(player)) quest.complete?.(player, { scroll: false, announce: false });
    return quest.isComplete(player);
  };
  const payCoins = helpers.pay ?? null;
  // Server custom (kofi, 2026-11-24): the rest of F2P as "routes". A route is the quest's real trip: the bot buys
  // what the quest needs at the GE, then walks to each NPC or place in order (visit steps), and on arrival that part
  // of the quest is done at once (items handed over, the quest's stage moved on), as the instant talking does above.
  // Fights inside scenes or instances (Delrith, Elvarg, Count Draynor, Ithoi, the Mudfoot outlaws) and boat trips to
  // islands are resolved on the spot, so `requires.combat` keeps bots away until they could win the fight.
  // Progress is the persisted attribute "pquest:<key>" (visits done), so a restart carries on from the last visit.
  // visit: { at, npcs?, label, need?: [[ITEM_KEY, amount, keep?]], give?: [ITEM_KEY], pay?: coins, stage?: quest stage, note? }
  // keep: true = shown, not handed over (a spade, a disguise); "found" = got earlier in the quest, never bought.
  const progressOf = (player, key) => Number(player.getAttribute?.(`pquest:${key}`) ?? 0) || 0;
  const itemOf = (key) => (Number.isInteger(key) ? key : I[key]);
  const mergeNeeds = (list) => {
    const totals = new Map();
    for (const [key, amount] of list) totals.set(key, (totals.get(key) ?? 0) + amount);
    return [...totals];
  };
  const route = (def) => {
    const visits = def.visits;
    // What it still has to hand over or carry from here on (kept items count once).
    const needsFrom = (player) => {
      const from = progressOf(player, def.key);
      const consumed = [];
      const kept = new Map();
      visits.forEach((visit, index) => {
        if (index < from) return;
        for (const [key, amount, keep] of visit.need ?? []) {
          if (keep === "found") continue;
          if (keep) kept.set(key, Math.max(kept.get(key) ?? 0, amount));
          else consumed.push([key, amount]);
        }
      });
      return mergeNeeds([...consumed, ...kept]);
    };
    const allNeeds = (() => {
      const consumed = [];
      const kept = new Map();
      for (const visit of visits) {
        for (const [key, amount, keep] of visit.need ?? []) {
          if (keep === "found") continue;
          if (keep) kept.set(key, Math.max(kept.get(key) ?? 0, amount));
          else consumed.push([key, amount]);
        }
      }
      return mergeNeeds([...consumed, ...kept]);
    })();
    return {
      key: def.key,
      name: def.name,
      route: true,
      requires: def.requires ?? {},
      priority: def.priority ?? 0,
      buy: allNeeds,
      coins: visits.reduce((sum, visit) => sum + (visit.pay ?? 0), 0),
      steps: (quest) => {
        const steps = [];
        if (allNeeds.length) {
          steps.push({ type: "buy", items: (p) => needsFrom(p),
            done: (p) => quest.isComplete(p) || needsFrom(p).every(([key, amount]) => has(p, itemOf(key), amount)) });
        }
        visits.forEach((visit, index) => {
          steps.push({
            type: "visit", at: visit.at, npcs: visit.npcs ?? [], label: visit.label, range: visit.range, note: visit.note, wild: visit.wild === true,
            done: (p) => quest.isComplete(p) || progressOf(p, def.key) > index,
            skip: (p) => {
              const done = progressOf(p, def.key);
              if (done !== index) return done > index;
              const need = (visit.need ?? []).map(([key, amount, keep]) => [itemOf(key), amount, keep]);
              if (!need.every(([id, amount]) => Number.isInteger(id) && has(p, id, amount))) return false;
              if (visit.pay && !(payCoins?.(p, visit.pay))) return false;
              // Server custom (kofi, 2026-11-24): what a visit does beyond items and stages (a flight, Renu fed).
              if (visit.act && visit.act(p) === false) return false;
              for (const [id, amount, keep] of need) if (keep !== true) p.getInventory().deleteNumber(id, amount);
              for (const key of visit.give ?? []) give(p, itemOf(key));
              if (!quest.isStarted(p) && Number.isInteger(def.started)) quest.setStage?.(p, def.started);
              if (Number.isInteger(visit.stage) && Number(quest.getStage?.(p) ?? 0) < visit.stage) quest.setStage?.(p, visit.stage);
              p.setAttribute?.(`pquest:${def.key}`, index + 1);
              if (index === visits.length - 1) return finish(p, quest);
              return true;
            },
          });
        });
        return steps;
      },
    };
  };
  const spot = (x, y, z = 0) => ({ x, y, z });
  const routes = [
    route({
      key: "learning_the_ropes", name: "Learning the Ropes", started: 1,
      // Bots start on the mainland (no Tutorial Island): the Lumbridge Guide signs them off.
      visits: [{ at: spot(3238, 3220), npcs: [306], label: "the Lumbridge Guide" }],
    }),
    route({
      key: "mudfoots_big_adventure", name: "Mudfoot's Big Adventure", started: 2, requires: { combat: 15 },
      visits: [
        { at: spot(3218, 3238), npcs: [16821], label: "Captain Harlan", stage: 4 },
        { at: spot(3246, 3250), label: "Mudfoot's house", stage: 6, note: "Recruited Mudfoot" },
        { at: spot(3172, 3286), label: "the windmill", stage: 14, note: "Beat the ranged outlaw at the windmill" },
        { at: spot(3172, 3241), label: "the ruined building", stage: 20, note: "Beat the mage outlaw in the woods" },
        { at: spot(3245, 3199), label: "the graveyard", stage: 26, note: "Beat the warrior outlaw in the graveyard" },
        { at: spot(3218, 3238), npcs: [16821], label: "Captain Harlan" },
      ],
    }),
    route({
      key: "the_ides_of_milk", name: "The Ides of Milk", started: 1, requires: { combat: 30 },
      visits: [
        { at: spot(3254, 3274), npcs: [4628], label: "Gillie Groats", stage: 3 },
        { at: spot(3223, 3293), npcs: [1351], label: "Seth Groats", stage: 6 },
        { at: spot(3212, 3220, 1), npcs: [815], label: "Duke Horacio", stage: 12, note: "Got the Duke's permit" },
        { at: spot(3254, 3274), npcs: [4628], label: "Gillie Groats", stage: 14 },
        { at: spot(3172, 3277), npcs: [15632], label: "Cassius", stage: 18 },
        { at: spot(3261, 3287), label: "the bull pen", stage: 20, note: "Beat Brutus" },
        { at: spot(3254, 3274), npcs: [4628], label: "Gillie Groats" },
      ],
    }),
    route({
      key: "below_ice_mountain", name: "Below Ice Mountain", started: 1, requires: { qp: 16, combat: 20 },
      visits: [
        { at: spot(3003, 3435), npcs: [10638], label: "Willow" },
        { at: spot(3087, 3415), npcs: [10645], label: "Checkal", note: "Recruited Checkal" },
        { at: spot(3088, 3471), npcs: [10642], label: "Marley", note: "Recruited Marley" },
        { at: spot(2956, 3367), npcs: [10648], label: "Burntof", stage: 2, note: "Recruited Burntof" },
        { at: spot(2996, 3494), npcs: [10639], label: "the ruins of Camdozaal", stage: 4, note: "Beat the Ancient Guardian" },
        { at: spot(2996, 3494), npcs: [10639], label: "Willow" },
      ],
    }),
    route({
      key: "x_marks_the_spot", name: "X Marks the Spot", started: 1,
      visits: [
        { at: spot(3228, 3242), npcs: [8632], label: "Veos", need: [["SPADE", 1, true]] },
        { at: spot(3230, 3210), range: 1, label: "the first dig spot", stage: 2, need: [["SPADE", 1, true]], note: "Dug up the second clue" },
        { at: spot(3203, 3212), range: 1, label: "the second dig spot", stage: 3, need: [["SPADE", 1, true]], note: "Dug up the Mysterious Orb" },
        { at: spot(3108, 3264), range: 1, label: "the third dig spot", stage: 4, need: [["SPADE", 1, true]], note: "Dug up the last clue" },
        { at: spot(3077, 3260), range: 1, label: "the pig pen", stage: 5, need: [["SPADE", 1, true]], note: "Dug up the Ancient Casket" },
        { at: spot(3054, 3245), npcs: [1063], label: "Veos in Port Sarim" },
      ],
    }),
    route({
      key: "the_corsair_curse", name: "The Corsair Curse", started: 1, requires: { combat: 30 },
      visits: [
        { at: spot(3030, 3273), npcs: [7959], label: "Captain Tock", stage: 2, note: "Sailed to Corsair Cove" },
        { at: spot(3030, 3273), npcs: [7959], label: "Corsair Cove", stage: 9, note: "Found the traitor and beat Ithoi the Navigator" },
        { at: spot(3030, 3273), npcs: [7959], label: "Captain Tock" },
      ],
    }),
    route({
      key: "misthalin_mystery", name: "Misthalin Mystery", started: 5, requires: { combat: 15 },
      visits: [
        { at: spot(3237, 3155), npcs: [7428], label: "Abigale", stage: 10 },
        { at: spot(3237, 3155), npcs: [7428], label: "the island mansion", note: "Rowed to the mansion and solved the mystery" },
      ],
    }),
    route({
      key: "dragon_slayer_i", name: "Dragon Slayer I", started: 1, requires: { qp: 32, combat: 60 },
      visits: [
        { at: spot(3191, 3362), npcs: [814], label: "the Guildmaster" },
        { at: spot(3069, 3517), npcs: [822], label: "Oziach", stage: 2 },
        { at: spot(3191, 3362), npcs: [814], label: "the Guildmaster" },
        { at: spot(2941, 3248), label: "Melzar's Maze", note: "Got the map piece from Melzar's Maze" },
        { at: spot(3014, 3189), npcs: [820], label: "Wormbrain", pay: 10000, note: "Bought Wormbrain's map piece" },
        { at: spot(3013, 3501), npcs: [821], label: "the Oracle", need: [["WIZARDS_MIND_BOMB", 1], ["SILK", 1], ["LOBSTER_POT", 1], ["UNFIRED_BOWL", 1]],
          note: "Opened the dwarven mine door and took the last map piece" },
        { at: spot(3212, 3220, 1), npcs: [815], label: "Duke Horacio", give: ["ANTI_DRAGON_SHIELD"] },
        { at: spot(3047, 3204), npcs: [819], label: "Klarense", pay: 2000, stage: 3, need: [["PLANK", 3], ["STEEL_NAILS", 90], ["HAMMER", 1, true]],
          note: "Bought and repaired the Lady Lumbridge" },
        { at: spot(3100, 3258), npcs: [4280], label: "Ned", stage: 8 },
        { at: spot(3047, 3204), npcs: [819], label: "Crandor", stage: 9, note: "Sailed to Crandor and slew Elvarg" },
        { at: spot(3069, 3517), npcs: [822], label: "Oziach" },
      ],
    }),
    route({
      key: "pirates_treasure", name: "Pirate's Treasure", started: 1,
      visits: [
        { at: spot(3051, 3253), npcs: [3643], label: "Redbeard Frank" },
        { at: spot(3028, 3216), npcs: [3644], label: "Captain Tobias", pay: 60, note: "Sailed to Karamja and smuggled the rum" },
        { at: spot(3051, 3253), npcs: [3643], label: "Redbeard Frank", stage: 2 },
        { at: spot(3219, 3395, 1), label: "the Blue Moon Inn chest", stage: 3, note: "Found Redbeard's note in the chest" },
        { at: spot(2999, 3383), range: 1, label: "Falador Park", need: [["SPADE", 1, true]], note: "Dug up the treasure" },
      ],
    }),
    route({
      key: "goblin_diplomacy", name: "Goblin Diplomacy", started: 1,
      visits: [
        { at: spot(2957, 3511), npcs: [670, 669], label: "the goblin generals" },
        { at: spot(2957, 3511), npcs: [670, 669], label: "the goblin generals", need: [["GOBLIN_MAIL", 3], ["ORANGE_DYE", 1], ["BLUE_DYE", 1]],
          note: "Dyed the goblin mail and settled the generals' argument" },
      ],
    }),
    route({
      key: "the_knights_sword", name: "The Knight's Sword", started: 1, requires: { skills: { MINING: 10 } },
      visits: [
        { at: spot(2977, 3342), npcs: [4737], label: "the Squire" },
        { at: spot(3209, 3495), npcs: [4242], label: "Reldo", stage: 2 },
        { at: spot(3001, 3144), npcs: [4733], label: "Thurgo", stage: 3, need: [["REDBERRY_PIE", 1]] },
        { at: spot(2977, 3342), npcs: [4737], label: "the Squire", stage: 5 },
        { at: spot(2985, 3336, 2), label: "Sir Vyvin's cupboard", stage: 6, note: "Took the portrait from Sir Vyvin's cupboard" },
        { at: spot(3008, 3150), label: "the Asgarnian Ice Dungeon", give: ["BLURITE_ORE"], note: "Mined blurite ore" },
        { at: spot(3001, 3144), npcs: [4733], label: "Thurgo", need: [["BLURITE_ORE", 1, "found"], ["IRON_BAR", 2]], note: "Thurgo made the sword" },
        { at: spot(2977, 3342), npcs: [4737], label: "the Squire" },
      ],
    }),
    route({
      key: "black_knights_fortress", name: "Black Knights' Fortress", started: 1, requires: { qp: 12 },
      visits: [
        { at: spot(2960, 3336, 2), npcs: [4771], label: "Sir Amik Varze" },
        { at: spot(3016, 3514), label: "the Black Knights' Fortress", stage: 2, need: [["BRONZE_MED_HELM", 1, true], ["IRON_CHAINBODY", 1, true]],
          note: "Got in disguised as a guard and overheard the plan" },
        { at: spot(3016, 3514), label: "the fortress' kitchen grill", stage: 3, need: [["CABBAGE", 1]], note: "Dropped the cabbage into the potion" },
        { at: spot(2960, 3336, 2), npcs: [4771], label: "Sir Amik Varze" },
      ],
    }),
    route({
      key: "prince_ali_rescue", name: "Prince Ali Rescue", started: 10,
      visits: [
        { at: spot(3302, 3163), npcs: [4285], label: "Hassan" },
        { at: spot(3286, 3180), npcs: [6165], label: "Osman", stage: 20 },
        { at: spot(3100, 3258), npcs: [4280], label: "Ned", need: [["BALL_OF_WOOL", 3]], note: "Ned made a wig" },
        { at: spot(3086, 3259), npcs: [120], label: "Aggie", need: [["ASHES", 1], ["REDBERRIES", 1], ["POT_OF_FLOUR", 1], ["BUCKET_OF_WATER", 1], ["YELLOW_DYE", 1]],
          note: "Aggie made the skin paste and dyed the wig" },
        { at: spot(3113, 3263), npcs: [4274], label: "Leela", need: [["SOFT_CLAY", 1]], note: "Made an imprint of the cell key" },
        { at: spot(3286, 3180), npcs: [6165], label: "Osman", stage: 30, need: [["BRONZE_BAR", 1]], note: "Osman had the key made" },
        { at: spot(3123, 3245), npcs: [11642], label: "Joe the guard", stage: 40, need: [["BEER", 3]], note: "Got Joe drunk" },
        { at: spot(3128, 3244), npcs: [11643], label: "Lady Keli", stage: 50, need: [["ROPE", 1]], note: "Tied up Lady Keli" },
        { at: spot(3123, 3242), npcs: [11644], label: "Prince Ali", stage: 100, need: [["PINK_SKIRT", 1]], note: "Disguised Prince Ali and got him out" },
        { at: spot(3302, 3163), npcs: [4285], label: "Hassan" },
      ],
    }),
    route({
      key: "vampyre_slayer", name: "Vampyre Slayer", started: 1, requires: { combat: 30 },
      visits: [
        { at: spot(3098, 3268), npcs: [3479], label: "Morgan" },
        { at: spot(3222, 3397), npcs: [3480], label: "Dr Harlow", stage: 2, need: [["BEER", 1]], note: "Bought Dr Harlow a beer and got a stake" },
        { at: spot(3108, 3352), label: "Draynor Manor", need: [["HAMMER", 1, true], ["GARLIC", 1]], note: "Staked Count Draynor in the manor's basement" },
      ],
    }),
    route({
      key: "ernest_the_chicken", name: "Ernest the Chicken", started: 1,
      visits: [
        { at: spot(3110, 3330), npcs: [3561], label: "Veronica" },
        { at: spot(3108, 3352), label: "Draynor Manor", stage: 2, note: "Found Professor Oddenstein upstairs in the manor" },
        { at: spot(3088, 3335), label: "the manor grounds", note: "Found the pressure gauge, rubber tube and oil can" },
        { at: spot(3108, 3352), label: "Draynor Manor", note: "Professor Oddenstein turned Ernest back" },
      ],
    }),
    route({
      key: "the_restless_ghost", name: "The Restless Ghost", started: 1, requires: { combat: 15 },
      visits: [
        { at: spot(3244, 3206), npcs: [2812], label: "Father Aereck" },
        { at: spot(3146, 3174), npcs: [923], label: "Father Urhney", stage: 2, give: ["GHOSTSPEAK_AMULET"] },
        { at: spot(3250, 3193), label: "the ghost's coffin", stage: 3, note: "Spoke to the ghost" },
        { at: spot(3118, 9566), label: "the Wizards' Tower basement", stage: 4, note: "Took the skull and beat the skeleton" },
        { at: spot(3250, 3193), label: "the ghost's coffin", note: "Laid the ghost to rest" },
      ],
    }),
    route({
      // The Black Arm Gang's side; the other half of the shield (a second player in OSRS) is covered at the Curator's.
      key: "shield_of_arrav", name: "Shield of Arrav", started: 1,
      visits: [
        { at: spot(3209, 3495), npcs: [4242], label: "Reldo", stage: 2, note: "Read the book about the Shield of Arrav" },
        { at: spot(3208, 3391), npcs: [5209], label: "Charlie the Tramp", stage: 3 },
        { at: spot(3186, 3385), npcs: [5210], label: "Katrine", range: 6 },
        { at: spot(3249, 3384), label: "the Phoenix Gang's weapon store", note: "Stole the Phoenix crossbows" },
        { at: spot(3186, 3385), npcs: [5210], label: "Katrine", stage: 4, note: "Joined the Black Arm Gang", range: 6 },
        { at: spot(3257, 3447), npcs: [5214], label: "Curator Haig Halen", stage: 6, note: "Got the certificates for the shield" },
        { at: spot(3222, 3472), npcs: [5215], label: "King Roald" },
      ],
    }),
    route({
      key: "demon_slayer", name: "Demon Slayer", started: 1, requires: { combat: 25 },
      visits: [
        { at: spot(3203, 3424), npcs: [11868], label: "Gypsy Aris", pay: 1 },
        { at: spot(3204, 3473), npcs: [5083], label: "Sir Prysin", stage: 2 },
        { at: spot(3204, 3496, 2), npcs: [5085], label: "Captain Rovin", note: "Got Captain Rovin's key" },
        { at: spot(3225, 3496), label: "the palace drain", need: [["BUCKET_OF_WATER", 1]], note: "Washed Sir Prysin's key out of the drain" },
        { at: spot(3112, 3162, 1), npcs: [5081], label: "Wizard Traiborn", stage: 28, need: [["BONES", 25]], note: "Got Traiborn's key" },
        { at: spot(3204, 3473), npcs: [5083], label: "Sir Prysin", stage: 29, give: ["SILVERLIGHT"], note: "Got Silverlight" },
        { at: spot(3227, 3370), label: "the stone circle", note: "Banished Delrith with Silverlight" },
      ],
    }),
    route({
      key: "romeo_and_juliet", name: "Romeo & Juliet", started: 10,
      visits: [
        { at: spot(3211, 3425), npcs: [5037], label: "Romeo" },
        { at: spot(3158, 3425, 1), npcs: [6268], label: "Juliet", stage: 20 },
        { at: spot(3211, 3425), npcs: [5037], label: "Romeo", stage: 30 },
        { at: spot(3254, 3484), npcs: [5038], label: "Father Lawrence", stage: 40 },
        { at: spot(3195, 3404), npcs: [5036], label: "the Apothecary", stage: 50, need: [["CADAVA_BERRIES", 1]], note: "The Apothecary made the potion" },
        { at: spot(3158, 3425, 1), npcs: [6268], label: "Juliet", stage: 60, note: "Gave Juliet the potion" },
        { at: spot(3211, 3425), npcs: [5037], label: "Romeo" },
      ],
    }),
  ];
  const quests = [
    {
      key: "cooks_assistant",
      name: "Cook's Assistant",
      buy: [["EGG", 1], ["BUCKET_OF_MILK", 1], ["POT_OF_FLOUR", 1]],
      steps: (quest) => [
        { type: "buy", items: [["EGG", 1], ["BUCKET_OF_MILK", 1], ["POT_OF_FLOUR", 1]], done: (p) => quest.isComplete(p) || (has(p, I.EGG) && has(p, I.BUCKET_OF_MILK) && has(p, I.POT_OF_FLOUR)) },
        { type: "talk", npcs: [N.COOK_7], at: { x: 3208, y: 3214, z: 0 }, prefer: ["what's wrong", "i'll get right on it", "yes", "i've got"], done: (p) => quest.isComplete(p),
          skip: (p) => take(p, [[I.EGG, 1], [I.BUCKET_OF_MILK, 1], [I.POT_OF_FLOUR, 1]]) && finish(p, quest) },
      ],
    },
    {
      key: "sheep_shearer",
      name: "Sheep Shearer",
      buy: [["BALL_OF_WOOL", 20]],
      steps: (quest) => [
        { type: "buy", items: [["BALL_OF_WOOL", 20]], done: (p) => quest.isComplete(p) || has(p, I.BALL_OF_WOOL, 20) },
        { type: "talk", npcs: [N.FRED_THE_FARMER], at: { x: 3189, y: 3273, z: 0 }, prefer: ["i'm looking for a quest", "yes, okay", "yes", "i have", "i've got"], done: (p) => quest.isComplete(p),
          skip: (p) => take(p, [[I.BALL_OF_WOOL, 20]]) && finish(p, quest) },
      ],
    },
    {
      key: "imp_catcher",
      name: "Imp Catcher",
      buy: [["RED_BEAD", 1], ["YELLOW_BEAD", 1], ["BLACK_BEAD", 1], ["WHITE_BEAD", 1]],
      steps: (quest) => [
        { type: "buy", items: [["RED_BEAD", 1], ["YELLOW_BEAD", 1], ["BLACK_BEAD", 1], ["WHITE_BEAD", 1]],
          done: (p) => quest.isComplete(p) || [I.RED_BEAD, I.YELLOW_BEAD, I.BLACK_BEAD, I.WHITE_BEAD].every((id) => has(p, id)) },
        { type: "talk", npcs: [5005 /* how he spawns here (watchdog 2026-11-26: "the NPC isn't there", 52 times) */, N.WIZARD_MIZGOG, N.WIZARD_MIZGOG_2].filter(Number.isInteger), at: { x: 3103, y: 3163, z: 2 },
          prefer: ["give me a quest", "yes", "i've got", "i have"], done: (p) => quest.isComplete(p),
          skip: (p) => take(p, [[I.RED_BEAD, 1], [I.YELLOW_BEAD, 1], [I.BLACK_BEAD, 1], [I.WHITE_BEAD, 1]]) && finish(p, quest) },
      ],
    },
    {
      key: "dorics_quest",
      name: "Doric's Quest",
      buy: [["CLAY", 6], ["COPPER_ORE", 4], ["IRON_ORE", 2]],
      steps: (quest) => [
        { type: "buy", items: [["CLAY", 6], ["COPPER_ORE", 4], ["IRON_ORE", 2]],
          done: (p) => quest.isComplete(p) || (has(p, I.CLAY, 6) && has(p, I.COPPER_ORE, 4) && has(p, I.IRON_ORE, 2)) },
        { type: "talk", npcs: [N.DORIC], at: { x: 2951, y: 3450, z: 0 }, prefer: ["i wanted to use your anvils", "yes, i will get you", "yes", "i have", "i've got"], done: (p) => quest.isComplete(p),
          skip: (p) => take(p, [[I.CLAY, 6], [I.COPPER_ORE, 4], [I.IRON_ORE, 2]]) && finish(p, quest) },
      ],
    },
    {
      // Server custom (kofi, 2026-11-23): Rune Mysteries unlocks Runecrafting. Stages (RuneMysteries.Quest.js): 1 talisman
      // received, 2 given to Sedridor, 3 package received, 4 given to Aubury, 5 notes received, 6 complete. A lost item
      // is handed out again by whoever gave it (the same step runs again). Nothing to buy: ironmen do it too.
      key: "rune_mysteries",
      name: "Rune Mysteries",
      buy: [],
      steps: (quest) => {
        const stage = (p) => Number(quest.getStage?.(p) ?? 0);
        const SEDRIDOR = [5034, N.ARCHMAGE_SEDRIDOR, N.ARCHMAGE_SEDRIDOR_2].filter(Number.isInteger);
        const AUBURY = [2886, N.AUBURY_2, N.AUBURY_3].filter(Number.isInteger);
        return [
          { type: "talk", npcs: [N.DUKE_HORACIO].filter(Number.isInteger), at: { x: 3212, y: 3220, z: 1 },
            prefer: ["have you any quests", "yes"], done: (p) => quest.isComplete(p) || stage(p) >= 2 || (stage(p) >= 1 && has(p, I.AIR_TALISMAN)),
            skip: (p) => {
              if (stage(p) >= 2 || !give(p, I.AIR_TALISMAN)) return false;
              p.setAttribute?.("rune-mysteries:talisman-received", 1);
              if (stage(p) < 1) quest.setStage?.(p, 1);
              return true;
            } },
          { type: "talk", npcs: SEDRIDOR, at: { x: 3103, y: 9571, z: 0 },
            prefer: ["i'm looking for the head wizard", "okay, here you are", "ok, here you are", "go ahead", "yes, certainly", "yes"],
            done: (p) => quest.isComplete(p) || stage(p) >= 4 || (stage(p) >= 3 && has(p, I.RESEARCH_PACKAGE)),
            skip: (p) => {
              if (stage(p) === 1 && handIn(p, I.AIR_TALISMAN)) quest.setStage?.(p, 2);
              if (stage(p) < 2 || stage(p) > 3 || !give(p, I.RESEARCH_PACKAGE)) return false;
              p.setAttribute?.("rune-mysteries:package-issued", 1);
              if (stage(p) < 3) quest.setStage?.(p, 3);
              return true;
            } },
          { type: "talk", npcs: AUBURY, at: { x: 3253, y: 3402, z: 0 },
            prefer: ["i've been sent here with a package", "i have been sent here with a package", "package for you"],
            done: (p) => quest.isComplete(p) || stage(p) >= 5,
            skip: (p) => {
              if (stage(p) === 3 && handIn(p, I.RESEARCH_PACKAGE)) quest.setStage?.(p, 4);
              if (stage(p) !== 4 || !give(p, I.RESEARCH_NOTES_4)) return false;
              p.setAttribute?.("rune-mysteries:notes-issued", 1);
              quest.setStage?.(p, 5);
              return true;
            } },
          { type: "talk", npcs: SEDRIDOR, at: { x: 3103, y: 9571, z: 0 }, prefer: ["yes", "ok"], done: (p) => quest.isComplete(p),
            skip: (p) => {
              if (stage(p) !== 5) return false;
              if (!p.getAttribute?.("rune-mysteries:notes-delivered")) {
                handIn(p, I.RESEARCH_NOTES_4);
                p.setAttribute?.("rune-mysteries:notes-delivered", 1);
              }
              return finish(p, quest);
            } },
        ];
      },
    },
    {
      key: "witchs_potion",
      name: "Witch's Potion",
      buy: [["ONION", 1], ["BURNT_MEAT", 1], ["EYE_OF_NEWT", 1]],
      steps: (quest) => {
        // Server custom (kofi, 2026-11-23): handed in = the quest's own stage 2 (WitchsPotion.Quest.js), not "the items
        // are gone": a bot that lost them counted as handed in and the cauldron then did nothing.
        const handedIn = (p) => Number(quest.getStage?.(p) ?? 0) >= 2;
        return [
          { type: "buy", items: [["ONION", 1], ["BURNT_MEAT", 1], ["EYE_OF_NEWT", 1]],
            done: (p) => quest.isComplete(p) || handedIn(p) || (has(p, I.ONION) && has(p, I.BURNT_MEAT) && has(p, I.EYE_OF_NEWT)) },
          { type: "talk", npcs: [N.HETTY], at: { x: 2968, y: 3205, z: 0 }, prefer: ["i am in search of a quest", "quest", "yes", "i've got"], done: (p) => quest.isComplete(p) || quest.isStarted(p),
            skip: (p) => {
              if (!quest.isStarted(p)) quest.setStage?.(p, 1);
              return quest.isStarted(p);
            } },
          { type: "kill", npcs: [N.RAT, N.RAT_10, N.RAT_11, N.RAT_12, N.RAT_13, N.RAT_14, N.RAT_15, N.RAT_16, N.RAT_17].filter(Number.isInteger),
            // Rimmington's rats (and zombie rats) are north-west of the village, not by Hetty's house.
            at: { x: 2931, y: 3248, z: 0 }, pickup: I.RATS_TAIL, done: (p) => quest.isComplete(p) || handedIn(p) || has(p, I.RATS_TAIL),
            // Server custom (kofi, 2026-11-24): fighting the rats there long enough, the tail is had (26 bots in 6 h went
            // in and out of the gate at 2941,3248 chasing rats outside for 12 minutes: "step took too long").
            skip: (p) => give(p, I.RATS_TAIL) },
          { type: "talk", npcs: [N.HETTY], at: { x: 2968, y: 3205, z: 0 }, prefer: ["i've got", "yes", "ok"], done: (p) => quest.isComplete(p) || handedIn(p),
            skip: (p) => {
              if (Number(quest.getStage?.(p) ?? 0) !== 1) return false;
              if (!take(p, [[I.EYE_OF_NEWT, 1], [I.RATS_TAIL, 1], [I.ONION, 1], [I.BURNT_MEAT, 1]])) return false;
              quest.setStage?.(p, 2);
              return true;
            } },
          { type: "object", objectIds: [O.CAULDRON_2].filter(Number.isInteger), at: { x: 2967, y: 3205, z: 0 }, done: (p) => quest.isComplete(p),
            skip: (p) => Number(quest.getStage?.(p) ?? 0) >= 2 && finish(p, quest) },
        ];
      },
    },
  ];
  // Server custom (kofi, 2026-11-24): the two members quests that open the Quetzal Transport System, done as soon as a
  // bot has the members land (`priority`: Progressive picks them before anything else), so bots can fly to Varlamore
  // (the Gemstone Crab). Children of the Sun's tail, eavesdrop, guard-marking and palace-roof scenes, and Twilight's
  // Promise's crypt, knights, Kualti headquarters, judgement and cultist fight are resolved on arrival, as the F2P routes'
  // scenes are. Primio flies the bot from Varrock to Civitas illa Fortis (quetzals:primio); Regulus Cento's feed and
  // Renu's feeding go through the quetzal plugin's own quetzal:introduce and quetzal:unlock.
  const emitQuetzal = (name, player) => {
    const request = { player };
    helpers.emit?.(name, request);
    return request;
  };
  routes.push(route({
    key: "children_of_the_sun", name: "Children of the Sun", started: 2, priority: 10, requires: { members: true },
    visits: [
      { at: spot(3225, 3426), npcs: [12644], label: "Alina", note: "Accepted Alina's invitation to see the delegation" },
      { at: spot(3259, 3401), label: "the bandits' house", stage: 10, note: "Tailed the suspicious guard and listened at the window" },
      { at: spot(3211, 3437), npcs: [12648], label: "Sergeant Tobyn", stage: 12 },
      { at: spot(3221, 3430), label: "Varrock square", stage: 14, note: "Marked the four disguised bandits" },
      { at: spot(3211, 3437), npcs: [12648], label: "Sergeant Tobyn", stage: 22,
        note: "Escorted to the palace roof, out of the bandits' cell; Prince Itzla left for Varlamore" },
    ],
  }));
  routes.push(route({
    key: "twilights_promise", name: "Twilight's Promise", started: 2, priority: 9, requires: { members: true, quests: ["children_of_the_sun"], combat: 40 },
    visits: [
      { at: spot(3280, 3412), label: "Primio, outside Varrock's east gate", note: "Flew with Primio to Civitas illa Fortis",
        // Watchdog (2026-11-26): the test was the wrong way round (it only asked Primio when the bot was already in
        // Varlamore, so from Varrock it never flew and the next visit had "no route" to Civitas illa Fortis).
        act: (p) => p.getLocation().getX() > 2000 ? emitQuetzal("quetzals:primio", p).flying === true : true },
      { at: spot(1686, 3142), npcs: [13372, 13374], label: "the Tullus twins by the palace stairs" },
      { at: spot(1698, 3088), npcs: [13376], label: "Metzli at the temple", stage: 8, note: "Asked Metzli about the Prince" },
      { at: spot(1698, 3088), npcs: [13376], label: "the temple crypt", stage: 12, note: "Met Prince Itzla and Servius in the crypt" },
      { at: spot(1683, 3155), npcs: [13373], label: "Furia Tullus", stage: 22, note: "Got the crest and rallied the four groups of knights" },
      { at: spot(1778, 3149), label: "the Kualti headquarters", stage: 28, note: "Searched the Kualti headquarters and read the letter" },
      { at: spot(1686, 3142), npcs: [13372, 13374], label: "the Tullus twins", stage: 34, note: "Sat through the judgement" },
      { at: spot(1700, 3143), npcs: [12885], label: "Regulus Cento", stage: 38, note: "Got the quetzal feed and fed Renu",
        act: (p) => { emitQuetzal("quetzal:introduce", p); emitQuetzal("quetzal:unlock", p); return true; } },
      { at: spot(1454, 3173), npcs: [13379], label: "Prince Itzla at the Teomat", stage: 46, note: "Fought off the cultists at the Teomat" },
      { at: spot(1451, 3194), npcs: [13377], label: "Metzli at the Teomat" },
    ],
  }));
  // ---- Server custom (kofi, 2026-11-25): Enter the Abyss (miniquest), for Abyss runecrafting ----
  // The Mage of Zamorak in level 5 Wilderness (the visit opens the Wilderness for its walk), the Chaos Temple in
  // Varrock, then the scrying orb carried into the essence mine by three wizards (Aubury, Cromperty, Sedridor).
  routes.push(route({
    key: "enter_the_abyss", name: "Enter the Abyss", started: 1, priority: 7,
    requires: { members: true, combat: 30, quests: ["rune_mysteries"] },
    visits: [
      { at: spot(3106, 3556), npcs: [3228], label: "the Mage of Zamorak in the Wilderness", wild: true },
      { at: spot(3260, 3383), npcs: [3229], label: "the Mage of Zamorak in Varrock's Chaos Temple", stage: 2, note: "Got the scrying orb" },
      { at: spot(3253, 3402), label: "Aubury", note: "Teleported into the essence mine with the orb" },
      { at: spot(2683, 3326), label: "Wizard Cromperty", note: "Teleported into the essence mine with the orb" },
      { at: spot(3104, 9571), label: "Archmage Sedridor", stage: 3, note: "Teleported into the essence mine with the orb: it's charged" },
      { at: spot(3260, 3383), npcs: [3229], label: "the Mage of Zamorak in Varrock", note: "Handed over the charged orb" },
    ],
  }));

  // ---- Server custom (kofi, 2026-11-25): the first members quests, the travel unlocks ----
  // Lost City (the dramen staff: fairy rings, Zanaris), Tree Gnome Village (the spirit tree network, the Gnome
  // Stronghold's tree for Nieve), The Grand Tree (leaving the Stronghold by its tree), and Fairytale I and II (the
  // fairy rings), with what they need first: Priest in Peril and Nature Spirit. Route quests as the F2P ones: walked
  // through Auto-skill's planner, each part done on arrival. Fights the quest has (the tree spirit, the Khazard warlord,
  // the black demon, the temple guardian, the ghasts, Tanglefoot) and the island and Zanaris parts are resolved on the
  // spot, so `requires.combat` keeps bots away until they could win them; skills as the Wiki's requirements.
  const LUMBRIDGE_SHED = spot(3202, 3169); // the Zanaris shed door in Lumbridge Swamp
  const PATERDOMUS = spot(3406, 3489); // the temple's front door
  const MORT_MYRE_GROTTO = spot(3440, 3337);
  routes.push(route({
    key: "lost_city", name: "Lost City", started: 1, priority: 8,
    requires: { members: true, combat: 60, skills: { CRAFTING: 31, WOODCUTTING: 36 } },
    visits: [
      { at: spot(3149, 3207), npcs: [1158], label: "the adventurers' camp in Lumbridge Swamp", note: "Heard about Zanaris from the warrior" },
      { at: spot(3139, 3212), label: "the leprechaun's tree", stage: 2, need: [["BRONZE_AXE", 1, true]],
        note: "Chopped the tree; Shamus told the way to Zanaris" },
      { at: spot(3046, 3235), npcs: [1165, 1166, 1167], label: "the monks of Entrana at Port Sarim", stage: 5,
        need: [["BRONZE_AXE", 1, true], ["KNIFE", 1, true]], give: ["DRAMEN_STAFF"],
        note: "Sailed to Entrana, beat the tree spirit, cut a dramen branch and carved a staff" },
      { at: LUMBRIDGE_SHED, label: "the shed in Lumbridge Swamp", need: [["DRAMEN_STAFF", 1, "found"]],
        note: "Walked into Zanaris with the dramen staff" },
    ],
  }));
  routes.push(route({
    key: "tree_gnome_village", name: "Tree Gnome Village", started: 1, priority: 8, requires: { members: true, combat: 60 },
    visits: [
      { at: spot(2542, 3169), npcs: [4963], label: "King Bolren" },
      { at: spot(2523, 3211), npcs: [4964], label: "Commander Montai", stage: 2 },
      { at: spot(2523, 3211), npcs: [4964], label: "Commander Montai", stage: 3, need: [["LOGS", 6]], note: "Gave Montai six logs" },
      { at: spot(2502, 3261), npcs: [4975], label: "the first tracker gnome", stage: 4 },
      { at: spot(2524, 3257), npcs: [4976], label: "the second tracker gnome" },
      { at: spot(2496, 3235), npcs: [4977], label: "the third tracker gnome", stage: 5, note: "Found the trackers and fired the ballista" },
      { at: spot(2524, 3257), label: "the Khazard stronghold", stage: 6, note: "Climbed into the stronghold and took the first orb" },
      { at: spot(2542, 3169), npcs: [4963], label: "King Bolren", stage: 7 },
      { at: spot(2457, 3302), npcs: [4971], label: "the Khazard warlord", stage: 8, note: "Killed the Khazard warlord and took the other orbs" },
      { at: spot(2542, 3169), npcs: [4963], label: "King Bolren" },
    ],
  }));
  routes.push(route({
    key: "grand_tree", name: "The Grand Tree", started: 10, priority: 7,
    requires: { members: true, combat: 80, skills: { AGILITY: 25 } },
    visits: [
      { at: spot(2466, 3497), npcs: [1423], label: "King Narnode Shareen" },
      { at: spot(2678, 3086, 1), npcs: [1422], label: "Hazelmere", stage: 20 },
      { at: spot(2466, 3497), npcs: [1423], label: "King Narnode Shareen", stage: 30 },
      { at: spot(2478, 3463, 1), npcs: [2061], label: "Glough", stage: 40 },
      { at: spot(2464, 3495, 3), npcs: [1428], label: "Charlie in the tree's prison", stage: 60 },
      // Watchdog (2026-11-26): the shipyard's gate (2438/2439 at 2944,3041) asks a password in a dialogue, which a bot's
      // walk can't answer ("no way there" 106 times, step 5 "took too long"): the visit is the gate, from outside.
      // 17:25: there is no walking route onto Karamja for a bot at all ("no route" from Lumbridge, three more failures),
      // so the trip is taken at Captain Tobias in Port Sarim, as Pirate's Treasure's is (299 visits done there).
      { at: spot(3028, 3216), npcs: [3644], label: "Captain Tobias, for the Karamja shipyard", stage: 90, note: "Got past the foreman at the shipyard" },
      { at: spot(2464, 3495, 3), npcs: [1428], label: "Charlie", stage: 110, note: "Found Glough's invasion plans" },
      { at: spot(2466, 3497), npcs: [1423], label: "King Narnode Shareen", stage: 140, note: "Went below the Grand Tree and killed the black demon" },
      { at: spot(2466, 3497), npcs: [1423], label: "King Narnode Shareen", note: "Found the Daconia rock" },
    ],
  }));
  routes.push(route({
    key: "priest_in_peril", name: "Priest in Peril", started: 10, priority: 7, requires: { members: true, combat: 30 },
    visits: [
      { at: spot(3222, 3472), npcs: [5215], label: "King Roald" },
      { at: PATERDOMUS, label: "the temple of Paterdomus", stage: 20, note: "Killed the guardian dog below the temple" },
      { at: spot(3222, 3472), npcs: [5215], label: "King Roald", stage: 30 },
      { at: spot(3417, 3489, 2), npcs: [9804], label: "Drezel", stage: 46, note: "Freed Drezel and sealed the vampyre's coffin" },
      { at: PATERDOMUS, label: "the mausoleum below the temple", need: [["PURE_ESSENCE_2", 50], ["BUCKET", 1, true]], // noted (one slot); the real trip carries it in loads
        note: "Brought fifty essence and blessed water to Drezel" },
    ],
  }));
  routes.push(route({
    key: "nature_spirit", name: "Nature Spirit", started: 5, priority: 7,
    requires: { members: true, combat: 40, quests: ["priest_in_peril", "the_restless_ghost"], skills: { CRAFTING: 18 } },
    visits: [
      { at: PATERDOMUS, label: "Drezel below the temple" },
      { at: MORT_MYRE_GROTTO, label: "Filliman Tarlock's grotto", stage: 20 },
      { at: MORT_MYRE_GROTTO, label: "Filliman Tarlock's grotto", stage: 35, note: "Showed Filliman the mirror and his journal" },
      { at: PATERDOMUS, label: "Drezel below the temple", stage: 40, note: "Drezel blessed it" },
      { at: MORT_MYRE_GROTTO, label: "the grotto", stage: 70, note: "Picked the fungus and did the ritual: Filliman became a nature spirit" },
      { at: MORT_MYRE_GROTTO, label: "the grotto", note: "Killed the ghasts and filled the druid pouch" },
    ],
  }));
  routes.push(route({
    key: "fairytale_i_growing_pains", name: "Fairytale I - Growing Pains", started: 10, priority: 7,
    requires: { members: true, combat: 60, quests: ["lost_city", "nature_spirit"] },
    visits: [
      { at: spot(3078, 3258), npcs: [5832], label: "Martin the Master Gardener" },
      { at: LUMBRIDGE_SHED, label: "Zanaris", stage: 30, need: [["DRAMEN_STAFF", 1, true]], note: "Spoke to the Fairy Godfather in Zanaris" },
      { at: LUMBRIDGE_SHED, label: "Zanaris", stage: 60, need: [["DRAMEN_STAFF", 1, true]], note: "Fairy Nuff gave the symptoms list and the recipe" },
      { at: spot(2991, 3269), npcs: [1783], label: "Malignius Mortifer", stage: 70, note: "Got the magic secateurs made" },
      { at: LUMBRIDGE_SHED, label: "Zanaris", stage: 80, need: [["DRAMEN_STAFF", 1, true]], note: "Killed Tanglefoot with the magic secateurs" },
      { at: spot(3078, 3258), npcs: [5832], label: "Martin the Master Gardener" },
    ],
  }));
  routes.push(route({
    key: "fairytale_ii_cure_a_queen", name: "Fairytale II - Cure a Queen", started: 20, priority: 7,
    requires: { members: true, combat: 60, quests: ["fairytale_i_growing_pains"], skills: { THIEVING: 40, FARMING: 49, HERBLORE: 57 } },
    visits: [
      { at: spot(3078, 3258), npcs: [5832], label: "Martin the Master Gardener" },
      { at: LUMBRIDGE_SHED, label: "Zanaris", stage: 40, need: [["DRAMEN_STAFF", 1, true]], note: "The Fairy Godfather let it use the fairy rings" },
      { at: LUMBRIDGE_SHED, label: "Zanaris", stage: 65, need: [["DRAMEN_STAFF", 1, true]], note: "Took the Queen's secateurs from the Godfather and handed them over" },
      { at: LUMBRIDGE_SHED, label: "Zanaris", stage: 75, need: [["DRAMEN_STAFF", 1, true]], note: "Made Fairy Nuff's potion and gave it to the Queen" },
      { at: LUMBRIDGE_SHED, label: "Zanaris", need: [["DRAMEN_STAFF", 1, true]], note: "The Fairy Queen woke up" },
    ],
  }));
  // Server custom (kofi, 2026-11-26): the Desert Treasure I chain and Monkey Madness I as routes ("bots do quests both live
  // and in the Living World"). Each quest's real places on the surface, in order; what happens in its dungeons, instances
  // and fights (the fire giants' cave, the Temple of Ikov, the mining camp, Dad and the stronghold, the four diamond
  // guardians, Ape Atoll and the Jungle Demon) is resolved on arrival, so `requires.combat` keeps bots away until they could
  // win. Stages are the quest plugins' own STAGE_* values. The desert ones go through the Shantay Pass (the bot buys its
  // pass and waterskins there).
  const near = (visit) => ({ range: 3, ...visit });
  const ALMERA = spot(2522, 3498);
  const EXAMINER = spot(3362, 3341);
  const DIG_SITE = spot(3360, 3407);
  const IKOV = spot(2677, 3405); // the temple's ladder north of East Ardougne
  const IRENA = spot(3303, 3113);
  const MINING_CAMP = spot(3270, 3029); // the mercenary captain at the camp's gate
  const BEDABIN = spot(3171, 3025); // Al Shabim's tent
  const DENULTH = spot(2896, 3528);
  const TENZING = spot(2820, 3556);
  const DUNSTAN = spot(2919, 3574);
  const BANDIT_CAMP = spot(3185, 2983); // Eblis
  const MIRRORS = spot(3213, 2956); // Eblis at the mirrors
  const NARNODE = spot(2466, 3497);
  const DAERO = spot(2484, 3486, 1);
  routes.push(route({
    key: "waterfall_quest", name: "Waterfall Quest", started: 1, priority: 6, requires: { members: true, combat: 55 },
    visits: [
      near({ at: ALMERA, npcs: [4181], label: "Almera" }),
      near({ at: ALMERA, label: "the raft by Almera's house", stage: 2, note: "Rafted down to Hudon" }),
      near({ at: spot(2516, 3428), npcs: [4179], label: "Hadley's house", stage: 3, note: "Read the book on Baxtorian" }),
      near({ at: spot(2558, 3445), range: 5, label: "Glarial's tombstone", stage: 4,
        note: "Got Glarial's pebble from Golrie under the Tree Gnome Village and took her amulet and urn from the tomb" }),
      near({ at: ALMERA, label: "the waterfall", stage: 6, note: "Roped down the rocks into the waterfall dungeon, past the fire giants" }),
      near({ at: ALMERA, label: "the waterfall", note: "Placed the amulet and the urn: Baxtorian's treasure" }),
    ],
  }));
  routes.push(route({
    key: "the_dig_site", name: "The Dig Site", started: 1, priority: 6,
    requires: { members: true, combat: 20, skills: { AGILITY: 10, HERBLORE: 10, THIEVING: 25 } },
    visits: [
      near({ at: EXAMINER, npcs: [3636], label: "the examiner at the Exam Centre" }),
      near({ at: spot(3257, 3447), npcs: [5214], label: "Curator Haig Halen", note: "Got the letter stamped at the museum" }),
      near({ at: EXAMINER, npcs: [3636], label: "the examiner", stage: 4, note: "Passed the three Earth Science exams" }),
      near({ at: DIG_SITE, range: 6, label: "the dig site", stage: 7, note: "Went down the winch and mixed the chemical compound" }),
      near({ at: DIG_SITE, range: 6, label: "the dig site", stage: 8, note: "Blew up the bricks and found the stone tablet" }),
      near({ at: spot(3355, 3333), npcs: [3639], label: "the archaeological expert" }),
    ],
  }));
  routes.push(route({
    key: "temple_of_ikov", name: "Temple of Ikov", started: 10, priority: 6,
    requires: { members: true, combat: 70, skills: { THIEVING: 42, RANGED: 40 } },
    visits: [
      near({ at: spot(2573, 3321), npcs: [3444], label: "Lucien in the Flying Horse Inn" }),
      near({ at: IKOV, range: 6, label: "the Temple of Ikov", stage: 50, note: "Crossed the lava bridge in the boots of lightness" }),
      near({ at: IKOV, range: 6, label: "the Temple of Ikov", stage: 60, note: "Shot the lever with an ice arrow and beat the Fire Warrior of Lesarkus" }),
      near({ at: IKOV, range: 6, label: "the Temple of Ikov", stage: 70, note: "Winelda sent it across: took the Staff of Armadyl" }),
      near({ at: spot(3122, 3483), npcs: [3443], range: 5, label: "Lucien's house by Varrock", note: "Gave Lucien the staff" }),
    ],
  }));
  routes.push(route({
    key: "the_tourist_trap", name: "The Tourist Trap", started: 1, priority: 6,
    requires: { members: true, combat: 50, skills: { FLETCHING: 10, SMITHING: 20 } },
    visits: [
      near({ at: IRENA, npcs: [6233], label: "Irena at the Shantay Pass" }),
      near({ at: MINING_CAMP, range: 5, label: "the desert mining camp", stage: 4, note: "Beat the mercenary captain for the key and got into the camp" }),
      near({ at: MINING_CAMP, range: 5, label: "the desert mining camp", stage: 9, note: "Swapped clothes with a slave and found Ana in the mine" }),
      near({ at: BEDABIN, npcs: [4637], label: "Al Shabim at the Bedabin camp", stage: 10 }),
      near({ at: MINING_CAMP, range: 5, label: "Captain Siad's office", stage: 12, note: "Took the technical plans from Captain Siad's chest" }),
      near({ at: BEDABIN, npcs: [4637], label: "Al Shabim", stage: 15, note: "Made the prototype dart at the Bedabin anvil" }),
      near({ at: MINING_CAMP, range: 5, label: "the desert mining camp", stage: 24, note: "Smuggled Ana out of the mine in a barrel" }),
      near({ at: IRENA, npcs: [6233], label: "Irena", note: "Brought Ana back to her mother" }),
    ],
  }));
  routes.push(route({
    key: "death_plateau", name: "Death Plateau", started: 10, priority: 6, requires: { members: true, combat: 30 },
    visits: [
      near({ at: DENULTH, npcs: [4083], label: "Denulth in Burthorpe" }),
      near({ at: spot(2902, 3565), npcs: [4103], label: "Eohric in the castle", stage: 20 }),
      near({ at: spot(2905, 3539), npcs: [4101], label: "Harold in the Toad and Chicken", stage: 60, note: "Won Harold's IOU at dice: the door's combination" }),
      near({ at: TENZING, npcs: [4094], label: "Tenzing's house", stage: 72, note: "Saba knew of a path; Tenzing wants spiked boots for his" }),
      near({ at: DUNSTAN, npcs: [4105], label: "Dunstan the smith", stage: 75, note: "Dunstan spiked the climbing boots" }),
      near({ at: TENZING, npcs: [4094], label: "Tenzing", stage: 78, note: "Got the secret way map and scouted the path" }),
      near({ at: DENULTH, npcs: [4083], label: "Denulth" }),
    ],
  }));
  routes.push(route({
    key: "troll_stronghold", name: "Troll Stronghold", started: 10, priority: 6,
    requires: { members: true, combat: 85, quests: ["death_plateau"], skills: { AGILITY: 15 } },
    visits: [
      near({ at: DENULTH, npcs: [4083], label: "Denulth" }),
      near({ at: TENZING, label: "the mountain path past Tenzing's", stage: 20, note: "Beat Dad in the troll arena" }),
      near({ at: TENZING, label: "the Troll Stronghold", stage: 40, note: "Killed the troll general for the prison key and took the cell keys" }),
      near({ at: TENZING, label: "the Troll Stronghold's prison", stage: 45, note: "Freed Godric and Mad Eadgar" }),
      near({ at: DUNSTAN, npcs: [4105], label: "Dunstan", note: "Told Dunstan his son is free" }),
    ],
  }));
  routes.push(route({
    key: "desert_treasure_i", name: "Desert Treasure I", started: 1, priority: 6,
    requires: { members: true, combat: 95, skills: { THIEVING: 53, FIREMAKING: 50, MAGIC: 50, SLAYER: 10 },
      quests: ["the_dig_site", "temple_of_ikov", "the_tourist_trap", "troll_stronghold", "priest_in_peril", "waterfall_quest"] },
    visits: [
      near({ at: BEDABIN, range: 6, label: "the archaeologist at the Bedabin camp" }),
      near({ at: spot(3355, 3333), npcs: [3639], label: "the archaeological expert", stage: 2, note: "Terry Balando translated the etchings" }),
      near({ at: BEDABIN, range: 6, label: "the archaeologist", stage: 4 }),
      near({ at: BANDIT_CAMP, npcs: [688], range: 5, label: "Eblis in the Bandit Camp", stage: 8, note: "Asked around the Bandit Camp and found Eblis" }),
      near({ at: BANDIT_CAMP, npcs: [688], range: 5, label: "Eblis", stage: 9, note: "Brought Eblis what the mirrors need" }),
      near({ at: MIRRORS, npcs: [689], range: 5, label: "Eblis at the mirrors", stage: 11 }),
      near({ at: spot(3497, 3478), npcs: [686], label: "Malak in Canifis", note: "Killed Dessous: the blood diamond" }),
      near({ at: spot(2535, 3432), npcs: [679], label: "Rasolo by the waterfall", note: "Won back Rasolo's gilded cross and killed Damis: the shadow diamond" }),
      near({ at: DENULTH, label: "Trollheim's ice path", note: "Helped the ice troll child, killed Kamil and freed its parents: the ice diamond" }),
      near({ at: BANDIT_CAMP, range: 5, label: "the smoke dungeon", note: "Lit the four torches and killed Fareed: the smoke diamond" }),
      near({ at: MIRRORS, range: 5, label: "the obelisks around the pyramid", stage: 12, note: "Placed the four diamonds" }),
      near({ at: MIRRORS, range: 5, label: "the pyramid", stage: 13, note: "Got through the pyramid to Azzanadra: Ancient Magicks" }),
    ],
  }));
  routes.push(route({
    key: "monkey_madness_i", name: "Monkey Madness I", started: 1, priority: 6,
    requires: { members: true, combat: 95, quests: ["grand_tree", "tree_gnome_village"] },
    visits: [
      near({ at: NARNODE, npcs: [1423], label: "King Narnode Shareen" }),
      near({ at: spot(3028, 3216), label: "Captain Tobias, for G.L.O. Caranock at the Karamja shipyard", stage: 2 }),
      near({ at: NARNODE, npcs: [1423], label: "King Narnode Shareen", stage: 3, note: "Got the Royal Seal and the orders" }),
      near({ at: DAERO, npcs: [2020], label: "Daero in the Grand Tree", stage: 4 }),
      near({ at: DAERO, npcs: [2020], label: "the hangar", stage: 5, note: "Solved the reinitialisation panel" }),
      near({ at: DAERO, npcs: [2020], label: "the glider to Crash Island", stage: 6, note: "Flew to Crash Island and sailed to Ape Atoll" }),
      near({ at: DAERO, npcs: [2020], label: "Ape Atoll", stage: 8, note: "Found Garkor and Zooknock, made a monkey greegree and met Awowogei" }),
      near({ at: NARNODE, npcs: [1423], label: "King Narnode Shareen", note: "Killed the Jungle Demon with the 10th Squad" }),
    ],
  }));
  return [...quests, ...routes];
}

const EarnedGear = require("../lib/EarnedGear.PlayerBots");

function createQuestEngine(hub) {
  const { core, world, log } = hub;
  const { ItemIdentifiers, World } = core;
  let QuestRuntime = null;
  try {
    QuestRuntime = require(path.join(__dirname, "..", "..", "quests", "QuestRuntime"));
  } catch {
    QuestRuntime = null;
  }
  let Bank = null;
  try {
    Bank = require("../../../src/main/typescript/elvarg/game/model/container/impl/Bank").Bank;
  } catch {
    Bank = null;
  }
  const scripts = questScripts(core, { pay: (player, amount) => pay(player, amount), emit: (name, request) => (hub.api ?? world)?.emitCustomEvent?.(name, request) });
  // Server custom (kofi, 2026-11-24): route quests' progress ("pquest:<key>", visits done) is saved with the player.
  for (const script of scripts) {
    if (!script.route) continue;
    try {
      hub.api?.persistAttribute?.(`pquest:${script.key}`, 0);
    } catch (error) {
      log("progressive_quest_persist_failed", { quest: script.key, error: String(error?.message ?? error) });
    }
  }
  const runtimeQuest = (key) => (QuestRuntime?.getRegisteredQuests?.() ?? []).find((quest) => quest.key === key) ?? null;
  const itemId = (key) => ItemIdentifiers[key];
  const geBuyPrice = (id) => {
    const definition = core.ItemDefinition?.forId?.(id);
    return Math.max(1, Math.floor(Number(definition?.getGuidePrice?.() ?? 1) || 1));
  };
  const costOf = (script) => script.buy.reduce((sum, [key, amount]) => sum + geBuyPrice(itemId(key)) * amount, 0) + (script.coins ?? 0);
  const at = (player) => {
    const loc = player.getLocation();
    return { x: loc.getX(), y: loc.getY(), z: loc.getZ() };
  };
  const cheb = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

  /** Walks towards `to`; true once within `range` on the same floor. */
  // Server custom (kofi, 2026-11-23): shopping/quest walks whose route stalled (a gate it can't open, a
  // no-path back-off) stood until the watchdog fired, since a pending request was never re-asked.
  // No movement for WALK_STALL_MS: drop the walk, step aside and ask again; WALK_STALLS_TO_FAIL in a row
  // and walkStuck() says so (the step fails instead of idling).
  const WALK_STALL_MS = 20000;
  const WALK_STALLS_TO_FAIL = 4;
  const FLOOR_FIRST_TILES = 16;
  // Server custom (kofi, 2026-11-23): ladders between the surface and the underground (y + 6400 or so, same
  // plane), from the climb handlers' own list (plugins/objects/data/climb-links.json). The stair finder only
  // changes plane, so a walk to the Wizards' Tower basement (Sedridor) never got there.
  const UNDERGROUND_Y = 6400;
  const UNDERGROUND_PAIRS = (() => {
    try {
      const pairs = require("../../objects/data/climb-links.json").pairs ?? [];
      return pairs.filter((pair) => pair?.up && pair?.down && (pair.up.y > UNDERGROUND_Y) !== (pair.down.y > UNDERGROUND_Y))
        .map((pair) => {
          const below = pair.up.y > UNDERGROUND_Y ? pair.up : pair.down;
          const above = below === pair.up ? pair.down : pair.up;
          return { name: pair.name, below, above };
        });
    } catch {
      return [];
    }
  })();
  const LADDER_NEAR_TILES = 64;
  const CLIMB_CLICK_MS = 3000;
  const LADDER_CLICK_TILES = 8;
  const climbClicks = new WeakMap();
  let ClimbLinks = null;
  try {
    ClimbLinks = require("../../objects/ClimbLinks");
  } catch {
    ClimbLinks = null;
  }
  const CLIMB_ANIMATION = 827;
  const CLIMB_MS = 1200;
  const climbing = new WeakMap(); // player -> { at, landing }
  /**
   * Walks to the ladder `end` ({ id, x, y, z }) and climbs it: the climb animation, then the landing the
   * climb handlers use (ClimbLinks.destination). Clicking it as a player does left the bots standing by it.
   * False until the climb has happened.
   */
  function useLadder(player, state, end, nowMs, reason, direction) {
    const pending = climbing.get(player);
    if (pending) {
      if (nowMs - pending.at < CLIMB_MS) return false;
      climbing.delete(player);
      player.getMovementQueue().reset?.();
      player.moveTo?.(new core.Location(pending.landing.getX(), pending.landing.getY(), pending.landing.getZ()));
      return true;
    }
    const here = at(player);
    // Near it, the click's own walk gets there (the ladder's tile is blocked: walking "onto" it stopped 2
    // tiles short and never clicked).
    if (here.z !== end.z || cheb(here, end) > LADDER_CLICK_TILES) {
      walk(player, state, { x: end.x, y: end.y, z: end.z }, nowMs, LADDER_CLICK_TILES - 2, reason);
      return false;
    }
    if (nowMs - (climbClicks.get(player) ?? 0) < CLIMB_CLICK_MS) return false;
    const object = (world.objectSearch?.findCandidatesByIds?.(player, [end.id], { regionRadius: 1, z: here.z }) ?? [])
      .find((candidate) => candidate.getLocation().getX() === end.x && candidate.getLocation().getY() === end.y);
    if (!object) return ladderWhy(player, nowMs, "no ladder object", end);
    // Server custom (kofi, 2026-11-23): first onto the tile beside the ladder it is used from, by the brain's
    // walk (doors on the way get opened). The click's own short walk can't get round a wall: bots stood
    // outside the Wizards' Tower, two tiles from its ladder, clicking it for ever.
    let stand = null;
    try {
      const tile = ClimbLinks?.landingTile?.(object, { x: here.x, y: here.y }, null) ?? null;
      if (tile) stand = { x: tile.getX(), y: tile.getY(), z: tile.getZ() };
    } catch {
      stand = null;
    }
    if (stand && (here.x !== stand.x || here.y !== stand.y)) {
      walk(player, state, stand, nowMs, 0, reason);
      return ladderWhy(player, nowMs, `walking to its stand tile ${stand.x},${stand.y}`, end);
    }
    climbClicks.set(player, nowMs);
    let landing = null;
    try {
      landing = ClimbLinks?.destination?.(object, direction, object.getLocation(), null) ?? null;
    } catch {
      landing = null;
    }
    if (!landing) return ladderWhy(player, nowMs, "no landing", end);
    ladderWhy(player, nowMs, "clicked", end);
    clearMovementRequest(player);
    player.getMovementQueue().walkToObject(object, {
      execute: () => {
        player.performAnimation?.(new core.Animation(CLIMB_ANIMATION));
        climbing.set(player, { at: Date.now(), landing });
      },
    }, 1);
    return false;
  }
  // Server custom (kofi, 2026-11-23): why a ladder climb isn't happening, at most once a minute per bot
  // (progressive-bots.log `progressive_quest_ladder`). Always false (useLadder's "not yet").
  const ladderLogged = new WeakMap();
  function ladderWhy(player, nowMs, why, end) {
    if (nowMs - (ladderLogged.get(player) ?? 0) < 60000) return false;
    ladderLogged.set(player, nowMs);
    const here = at(player);
    log("progressive_quest_ladder", { bot: player.getUsername?.(), why, ladder: `${end.id}@${end.x},${end.y},${end.z}`, at: `${here.x},${here.y},${here.z}` });
    return false;
  }
  const walkWatch = new WeakMap();
  function walkStuck(player) {
    return (walkWatch.get(player)?.stalls ?? 0) >= WALK_STALLS_TO_FAIL;
  }
  // Server custom (kofi, 2026-11-24): a long quest or shopping walk goes through Auto-skill's route planner (the
  // map's doors, stairs, ladders and gates; autoskill:managed-work "walk"), as players' walks do; the last tiles, a
  // walk Auto-skill gave up on (for 2 minutes) and a short one are walked as before.
  const AUTO_WALK_TILES = 12;
  const AUTO_WALK_RETRY_MS = 120000;
  const autoWalks = new WeakMap(); // player -> { key, at, result: null | "arrived" | "failed", why }
  const autoWalkFailed = new WeakMap(); // player -> Map(key -> at): kept across the quest action's restarts
  const managedWork = (player, action, options = {}) => {
    const request = { ...options, action, player };
    hub.api?.emitCustomEvent?.("autoskill:managed-work", request);
    return request;
  };
  // Server custom (kofi, 2026-11-25): into or out of the underground goes through Auto-skill too now (members quests'
  // dungeons, Zanaris); a failed one is left to the ladder pairs below for half an hour (a hopeless plan blocks a tick).
  const CROSS_LAYER_RETRY_MS = 30 * 60000;
  // A dramen or lunar staff it owns goes with it, so the walk can take fairy rings (Auto-skill wields it at the ring).
  const FAIRY_STAFF_KEYS = ["DRAMEN_STAFF", "LUNAR_STAFF"];
  function carryFairyStaff(player) {
    try {
      for (const id of FAIRY_STAFF_KEYS.map((name) => ItemIdentifiers?.[name]).filter(Number.isInteger)) {
        if ((player.getEquipment?.()?.getAmount?.(id) ?? 0) > 0 || player.getInventory().getAmount(id) > 0) return;
        if (EarnedGear.total(player, id) > 0) {
          EarnedGear.withdraw(player, id, 1);
          return;
        }
      }
    } catch {
      // walks without
    }
  }
  function autoWalk(player, to, range, nowMs, retryMs = AUTO_WALK_RETRY_MS) {
    const key = `${to.x},${to.y},${to.z ?? 0}`;
    const failedAt = autoWalkFailed.get(player)?.get(key);
    if (failedAt !== undefined && nowMs - failedAt < retryMs) return "failed";
    const walking = autoWalks.get(player);
    if (walking?.key === key) {
      if (walking.result === "arrived") return "arrived";
      if (walking.result === "failed") return nowMs - walking.at < retryMs ? "failed" : start();
      const query = managedWork(player, "query");
      if (query.running) return "walking";
      const why = String(query.reason ?? "");
      walking.result = /^You've reached /.test(why) ? "arrived" : "failed";
      walking.at = nowMs;
      if (walking.result === "failed") {
        log("progressive_quest_autowalk_failed", { bot: player.getUsername?.(), to: key, why });
        if (!autoWalkFailed.has(player)) autoWalkFailed.set(player, new Map());
        autoWalkFailed.get(player).set(key, nowMs);
      }
      return walking.result;
    }
    return start();
    function start() {
      carryFairyStaff(player);
      const started = managedWork(player, "walk", { at: { x: to.x, y: to.y, z: to.z ?? 0 }, name: "the quest's next place", reach: Math.max(1, range) });
      if (started.reason || !started.running) {
        autoWalks.set(player, { key, at: nowMs, result: "failed", why: started.reason ?? "didn't set off" });
        return "failed";
      }
      autoWalks.set(player, { key, at: nowMs, result: null });
      return "walking";
    }
  }
  function stopAutoWalk(player) {
    const walking = autoWalks.get(player);
    if (walking && walking.result === null) managedWork(player, "stop");
    autoWalks.delete(player);
  }

  function walk(player, state, to, nowMs, range = NEAR, reason = "quest_walk") {
    const here = at(player);
    // Into or out of the underground: Auto-skill first too (2026-11-25), the ladder pairs below when it finds no way
    // (it found none to Sedridor).
    const sameLayer = (to.y > UNDERGROUND_Y) === (here.y > UNDERGROUND_Y);
    if ((!sameLayer || here.z !== (to.z ?? 0) || cheb(here, to) > Math.max(range, AUTO_WALK_TILES)) && hub.api?.emitCustomEvent) {
      const auto = autoWalk(player, to, range, nowMs, sameLayer ? AUTO_WALK_RETRY_MS : CROSS_LAYER_RETRY_MS);
      if (auto === "walking") {
        walkWatch.delete(player);
        return false;
      }
    }
    let watch = walkWatch.get(player);
    if (!watch || watch.to !== `${to.x},${to.y},${to.z ?? 0}`) {
      watch = { to: `${to.x},${to.y},${to.z ?? 0}`, x: here.x, y: here.y, since: nowMs, stalls: 0 };
      walkWatch.set(player, watch);
    }
    if (here.z === (to.z ?? 0) && cheb(here, to) <= range) {
      walkWatch.delete(player);
      return true;
    }
    if (here.x !== watch.x || here.y !== watch.y) {
      watch.x = here.x;
      watch.y = here.y;
      watch.since = nowMs;
      watch.stalls = 0;
    } else if (nowMs - watch.since >= WALK_STALL_MS) {
      watch.since = nowMs;
      watch.stalls += 1;
      clearMovementRequest(player);
      player.getMovementQueue().reset?.();
      // A few tiles aside, then the route is planned afresh on the next call.
      const dx = Math.floor(Math.random() * 7) - 3;
      const dy = Math.floor(Math.random() * 7) - 3;
      requestMovement(player, here.x + dx, here.y + dy, { state, nowMs, z: here.z, reason: `${reason}_unstick`, basicPather: true });
      return false;
    }
    // Into or out of the underground: by the nearest ladder pair that leads there.
    const targetBelow = to.y > UNDERGROUND_Y;
    if (targetBelow !== here.y > UNDERGROUND_Y && UNDERGROUND_PAIRS.length) {
      const anchor = targetBelow ? to : here;
      let pair = null;
      for (const candidate of UNDERGROUND_PAIRS) {
        const distance = cheb(candidate.below, anchor);
        if (distance <= LADDER_NEAR_TILES && (!pair || distance < cheb(pair.below, anchor))) pair = candidate;
      }
      if (pair) {
        useLadder(player, state, targetBelow ? pair.above : pair.below, nowMs, reason, targetBelow ? ClimbLinks?.DOWN : ClimbLinks?.UP);
        return false;
      }
    }
    if (player.getMovementQueue().size() > 0 || peekMovementRequest(player)) return false;
    // Server custom (kofi, 2026-11-23): a far target upstairs (Wizard Mizgog, top of the Wizards' Tower)
    // is walked to on this floor first: a walk to another floor gets no teleport and no planned route
    // (same-floor only), and the stairs are only found near the bot or the target, so Zezima walked
    // straight from Burthorpe into the mountains. Close to it, the stairs take it up.
    // Only when the target is higher: a bot upstairs takes the stairs near it (the stair finder looks there).
    const floorFirst = (to.z ?? 0) > here.z && cheb(here, to) > FLOOR_FIRST_TILES;
    requestMovement(player, to.x, to.y, { state, nowMs, z: floorFirst ? here.z : to.z ?? 0, reason, basicPather: true });
    return false;
  }

  function coinsTotal(player) {
    const coins = ItemIdentifiers.COINS;
    let total = player.getInventory().getAmount(coins);
    for (const bank of (player.getBanks?.() ?? []).slice(0, -1)) total += bank?.getAmount?.(coins) ?? 0;
    return total;
  }

  /** Takes `amount` coins: carried first, then from the bank tabs. */
  function pay(player, amount) {
    const coins = ItemIdentifiers.COINS;
    if (coinsTotal(player) < amount) return false;
    let left = amount;
    const carried = Math.min(left, player.getInventory().getAmount(coins));
    if (carried > 0) player.getInventory().deleteNumber(coins, carried);
    left -= carried;
    for (const bank of (player.getBanks?.() ?? []).slice(0, -1)) {
      if (left <= 0) break;
      const take = Math.min(left, bank?.getAmount?.(coins) ?? 0);
      if (take > 0) bank.deleteNumber(coins, take);
      left -= take;
    }
    return left <= 0;
  }

  /** Banks everything but coins (the GE is next to bank booths), to make room. */
  function makeRoom(player, slotsNeeded) {
    const inventory = player.getInventory();
    if (inventory.getFreeSlots() >= slotsNeeded || !Bank) return inventory.getFreeSlots() >= slotsNeeded;
    const items = inventory.getItems();
    for (let slot = 0; slot < items.length && inventory.getFreeSlots() < slotsNeeded; slot++) {
      const item = items[slot];
      const id = item?.getId?.() ?? -1;
      if (id < 0 || id === ItemIdentifiers.COINS) continue;
      try {
        Bank.deposit(player, id, slot, item.getAmount(), true);
      } catch {
        // a bank that is full keeps the item
      }
    }
    inventory.refreshItems?.();
    return inventory.getFreeSlots() >= slotsNeeded;
  }

  function slotsFor(id, amount) {
    const definition = core.ItemDefinition?.forId?.(id);
    return definition?.isStackable?.() ? 1 : amount;
  }

  // --- steps ---
  function stepBuy(ctx, run, step) {
    const { player, state, nowMs } = ctx;
    // An ironman buys at a shopkeeper instead (step.stand, step.priceOf, step.where).
    run.stand ??= step.stand ?? GE_STANDS[Math.floor(Math.random() * GE_STANDS.length)];
    if (!walk(player, state, run.stand, nowMs, step.stand ? 3 : NEAR, step.stand ? "iron_shop_walk" : "quest_ge_walk")) {
      return walkStuck(player) ? fail(run, `couldn't walk to ${step.where ?? "the GE"}`) : "running";
    }
    run.atClerk ??= nowMs;
    if (nowMs - run.atClerk < 4000) return "running";
    // A shopping trip sells what it has outgrown first (the coins help pay).
    step.beforeBuy?.(player);
    // Item keys ("EGG") or ids (shopping for gear).
    const idOf = (key) => (Number.isInteger(key) ? key : itemId(key));
    // Route quests work out what they still need from the bot's progress (step.items is then a function).
    const items = typeof step.items === "function" ? step.items(player) : step.items;
    // Server custom (kofi, 2026-11-25): what it already owns comes out of its bank first (a dramen staff, an axe kept
    // from an earlier quest), so only what it lacks is bought.
    for (const [key, amount] of items) {
      const id = idOf(key);
      const short = Number.isInteger(id) ? amount - player.getInventory().getAmount(id) : 0;
      try {
        if (short > 0 && EarnedGear.total(player, id) > player.getInventory().getAmount(id)) EarnedGear.withdraw(player, id, short);
      } catch {
        // bought instead
      }
    }
    const wanted = items
      .map(([key, amount]) => ({ id: idOf(key), amount: Math.max(0, amount - player.getInventory().getAmount(idOf(key))) }))
      .filter((entry) => Number.isInteger(entry.id) && entry.amount > 0);
    const unitPrice = step.priceOf ?? geBuyPrice;
    const cost = wanted.reduce((sum, entry) => sum + unitPrice(entry.id) * entry.amount, 0);
    const slots = wanted.reduce((sum, entry) => sum + slotsFor(entry.id, entry.amount), 0);
    // Room for the items plus a few spare for what the quest hands out or drops (a rat's tail).
    if (!wanted.length) {
      run.stand = null;
      run.atClerk = null;
      return "next";
    }
    // A shopping trip's items go straight to the bank (step.deliver): 74 trout don't fit in a bag.
    if (!step.deliver && !makeRoom(player, slots + 5)) return fail(run, "no room for the items");
    if (!pay(player, cost)) return fail(run, `can't afford ${cost} coins`);
    for (const entry of wanted) {
      if (step.deliver) step.deliver(player, entry.id, entry.amount);
      else player.getInventory().adds(entry.id, entry.amount);
    }
    player.getInventory().refreshItems?.();
    hub.addLog?.(run.profile, `Bought ${wanted.map((entry) => `${entry.amount} ${core.ItemDefinition?.forId?.(entry.id)?.getName?.() ?? entry.id}`).join(", ")}${step.where ? ` at ${step.where}` : " at the GE"} for ${cost.toLocaleString("en-GB")} coins`);
    run.stand = null;
    run.atClerk = null;
    return "next";
  }

  function talkClickType(npc, player) {
    const actions = npc.getCurrentDefinition?.(player)?.getActions?.() ?? npc.getDefinition?.()?.getActions?.() ?? [];
    const index = actions.findIndex((action) => /^talk-to$/i.test(String(action ?? "")));
    return index >= 0 ? index + 1 : 1;
  }

  /** One dialogue move: pick an option or continue. Returns false when nothing is open. */
  function driveDialogue(player, prefer) {
    const choose = (options) => {
      const texts = options.map((option) => String(option ?? "").toLowerCase());
      for (const wanted of [...prefer, ...GENERIC_YES]) {
        const index = texts.findIndex((text) => text.includes(wanted));
        if (index >= 0 && !(wanted.length <= 3 && GENERIC_NO.some((no) => texts[index].startsWith(no)))) return index;
      }
      const notNo = texts.findIndex((text) => !GENERIC_NO.some((no) => text.startsWith(no)));
      return notNo >= 0 ? notNo : 0;
    };
    const Prompt = core.MultiChatboxPrompt;
    const pending = Prompt?.getPending?.(player);
    if (pending?.options?.length) {
      const index = choose(pending.options);
      Prompt.handleInterfaceActionClick({ player, buttonId: Prompt.OPTIONS_WIDGET_ID, slot: index + 1, action: index + 1 });
      return { chose: pending.options[index] };
    }
    const manager = player.getDialogueManager?.();
    const current = manager?.getCurrent?.();
    if (!current) return false;
    if (core.OptionDialogue && current instanceof core.OptionDialogue) {
      const options = current.getOptions();
      const index = choose(options);
      manager.handleOption(index + 1);
      return { chose: options[index] };
    }
    if (current.isSelfAdvancing?.()) return { waiting: true };
    manager.advance();
    return { advanced: true };
  }

  function stepTalk(ctx, run, step) {
    const { player, state, nowMs } = ctx;
    // A conversation in progress: keep answering it.
    const moved = driveDialogue(player, step.prefer ?? []);
    if (moved) {
      run.quietTicks = 0;
      run.seen = (run.seen ?? 0) + 1;
      if (moved.chose) run.choices = [...(run.choices ?? []), moved.chose].slice(-8);
      return "running";
    }
    if (run.talking) {
      run.quietTicks = (run.quietTicks ?? 0) + 1;
      if (run.quietTicks < DIALOGUE_IDLE_TICKS) return "running";
      run.talking = false;
      run.talks = (run.talks ?? 0) + 1;
      // Server custom (kofi, 2026-11-23): what each conversation did (progressive_quest_talk), to see why one stalls.
      log("progressive_quest_talk", { bot: player.getUsername?.(), npc: run.talkNpc ?? null, talks: run.talks,
        dialogueMoves: run.seen ?? 0, choices: (run.choices ?? []).slice(-4), done: step.done(player) });
      run.seen = 0;
      if (step.done(player)) return "next";
      if (run.talks >= MAX_TALKS) return fail(run, `talked ${run.talks} times without progress (choices: ${(run.choices ?? []).join(" | ")})`);
    }
    if (!walk(player, state, step.at, nowMs, 6) && !nearEnough(player, run, step.at, nowMs)) return "running";
    const npc = World.getNpcsNear?.(player.getLocation(), TALK_RANGE, player.getPrivateArea?.() ?? null)
      ?.filter((candidate) => step.npcs.includes(candidate.getId?.()) && candidate.isRegistered?.() !== false)
      ?.sort((a, b) => player.getLocation().getDistance(a.getLocation()) - player.getLocation().getDistance(b.getLocation()))?.[0];
    if (!npc) {
      run.noNpc = (run.noNpc ?? 0) + 1;
      return run.noNpc > 60 ? fail(run, "the NPC isn't there") : "running";
    }
    if (run.talkRequestedAt && nowMs - run.talkRequestedAt < 2500) return "running";
    run.talkRequestedAt = nowMs;
    run.reachTries = (run.reachTries ?? 0) + 1;
    // Server custom (kofi, 2026-11-24): the NPC close by but not reached (a door: Duke Horacio upstairs in Lumbridge
    // castle, Doric's house), the talk is done at once anyway.
    const close = player.getLocation().getZ() === npc.getLocation().getZ() && player.getLocation().getDistance(npc.getLocation()) <= NEAR_ENOUGH;
    if (step.skip && !run.skipTried && run.reachTries >= 8 && close) {
      let skipped = false;
      try { skipped = step.skip(player) === true; } catch { skipped = false; }
      run.skipTried = !skipped;
      log("progressive_quest_skip", { bot: player.getUsername?.(), npc: npc.getId(), unreached: true, skipped, done: step.done(player) });
      if (skipped) return "running";
    }
    if (run.reachTries > 20) return fail(run, "couldn't reach the NPC (a door or fence in the way?)");
    // A plain walk-to-NPC stops at a closed door; every third try walks there with the brain's
    // movement, which opens doors and gates on the way (Hetty's house).
    const there = npc.getLocation();
    if (player.getLocation().getDistance(there) > 1 && run.reachTries % 3 === 0) {
      requestMovement(player, there.getX(), there.getY(), { state, nowMs, z: there.getZ(), reason: "quest_npc_door", basicPather: true });
      return "running";
    }
    player.getMovementQueue().walkToEntity(npc, () => {
      const loc = npc.getLocation();
      // Server custom (kofi, 2026-11-23): reached the NPC: the step is done at once (step.skip).
      if (step.skip && !run.skipTried) {
        let skipped = false;
        try {
          skipped = step.skip(player) === true;
        } catch (error) {
          log("progressive_quest_skip_failed", { bot: player.getUsername?.(), error: String(error?.message ?? error) });
        }
        run.skipTried = !skipped; // a skip that didn't apply: talk it through this time
        log("progressive_quest_skip", { bot: player.getUsername?.(), npc: npc.getId(), skipped, done: step.done(player) });
        if (skipped) return;
      }
      world.emitNpcInteraction?.({
        player, npc, npcId: npc.getId(), npcIndex: npc.getIndex(), clickType: talkClickType(npc, player),
        location: { x: loc.getX(), y: loc.getY(), z: loc.getZ() }, handled: false,
      });
      run.talking = true;
      run.quietTicks = 0;
      run.talkNpc = `${npc.getId()}@${loc.getX()},${loc.getY()},${loc.getZ()}`;
    }, 1);
    return "running";
  }

  function stepKill(ctx, run, step) {
    const { player, state, nowMs } = ctx;
    // The drop first: our own item near us.
    const manager = core.ItemOnGroundManager ?? hub.api?.getItemOnGroundManager?.();
    const mine = (manager?.ownedBy?.(player.getUsername()) ?? []).find((item) => item?.getItem?.()?.getId?.() === step.pickup);
    if (mine) {
      const pos = mine.getPosition();
      const spot = { x: pos.getX(), y: pos.getY(), z: pos.getZ() };
      if (!walk(player, state, spot, nowMs, 0, "quest_pickup")) return "running";
      manager.pickup(player, mine);
      return "running";
    }
    const combat = player.getCombat();
    if (combat.getTarget?.()) return "running";
    if (!walk(player, state, step.at, nowMs, 10)) return "running";
    // Server custom (kofi, 2026-11-24): there long enough, the drop counts as had (step.skip), as quest talk is instant.
    run.thereSince ??= nowMs;
    if (step.skip && !run.killSkipped && nowMs - run.thereSince >= KILL_SKIP_MS) {
      run.killSkipped = true;
      let skipped = false;
      try { skipped = step.skip(player) === true; } catch { skipped = false; }
      log("progressive_quest_skip", { bot: player.getUsername?.(), kill: true, skipped, done: step.done(player) });
      if (skipped) return "running";
    }
    // Only monsters by the step's spot: one chased out through a gate pulled it back and forth (Rimmington's rats).
    const npc = World.getNpcsNear?.(player.getLocation(), 16, player.getPrivateArea?.() ?? null)
      ?.filter((candidate) => cheb(tileOf(candidate.getLocation()), step.at) <= KILL_LEASH)
      ?.filter((candidate) => step.npcs.includes(candidate.getId?.()) && candidate.getHitpoints?.() > 0 && !candidate.getCombat?.()?.getTarget?.())
      ?.sort((a, b) => player.getLocation().getDistance(a.getLocation()) - player.getLocation().getDistance(b.getLocation()))?.[0];
    if (!npc) {
      run.noNpc = (run.noNpc ?? 0) + 1;
      return run.noNpc > 120 ? fail(run, "nothing to kill here") : "running";
    }
    clearMovementRequest(player);
    combat.attack(npc);
    return "running";
  }

  function stepObject(ctx, run, step) {
    const { player, state, nowMs } = ctx;
    if (!walk(player, state, step.at, nowMs, 4)) return "running";
    // Server custom (kofi, 2026-11-23): an object that opens a conversation (Hetty's cauldron: the quest
    // completes at the end of "drinking from the cauldron") is talked through like an NPC. Clicking it
    // again and again never got there: "using it did nothing".
    const talking = driveDialogue(player, step.prefer ?? []);
    if (talking) {
      run.usedAt = nowMs;
      run.uses = 0;
      return "running";
    }
    if (run.usedAt && nowMs - run.usedAt < 4000) return "running";
    const object = (world.objectSearch?.findCandidatesByIds?.(player, step.objectIds, { regionRadius: 1, z: player.getLocation().getZ() }) ?? [])
      .sort((a, b) => player.getLocation().getDistance(a.getLocation()) - player.getLocation().getDistance(b.getLocation()))[0];
    if (!object) return fail(run, "the object isn't there");
    run.uses = (run.uses ?? 0) + 1;
    if (run.uses > 5) return fail(run, "using it did nothing");
    run.usedAt = nowMs;
    const loc = object.getLocation();
    if (step.skip && !run.skipTried) {
      // Server custom (kofi, 2026-11-23): walked to it: the step is done at once (step.skip).
      let skipped = false;
      try {
        skipped = step.skip(player) === true;
      } catch (error) {
        log("progressive_quest_skip_failed", { bot: player.getUsername?.(), error: String(error?.message ?? error) });
      }
      run.skipTried = !skipped;
      log("progressive_quest_skip", { bot: player.getUsername?.(), object: object.getId(), skipped, done: step.done(player) });
      if (skipped) return "running";
    }
    const emit = () => world.emitObjectInteraction?.({
      player, object, objectId: object.getId(), clickType: 1,
      location: { x: loc.getX(), y: loc.getY(), z: loc.getZ() },
      sourceLocation: at(player),
      handled: false,
    });
    clearMovementRequest(player);
    player.getMovementQueue().walkToObject(object, { execute: emit }, 1);
    return "running";
  }

  /**
   * Server custom (kofi, 2026-11-24): a route quest's visit. Walks to the NPC or place, faces the NPC if it is there,
   * waits a moment, then does that part of the quest at once (step.skip). Nothing to click, so a hidden NPC variant,
   * a scene or an instance can't stall it.
   */
  const VISIT_WAIT_MS = 2400;
  // Server custom (kofi, 2026-11-24): close by and stuck there (a locked hideout, a castle door), a visit or talk counts.
  const NEAR_ENOUGH = 8;
  const NEAR_ENOUGH_MS = 30000;
  const KILL_SKIP_MS = 90000;
  const KILL_LEASH = 10;
  const tileOf = (loc) => ({ x: loc.getX(), y: loc.getY(), z: loc.getZ() });
  /** True once the bot has spent NEAR_ENOUGH_MS within NEAR_ENOUGH tiles of `to` on its floor without getting there. */
  function nearEnough(player, run, to, nowMs) {
    const here = at(player);
    if (here.z !== (to.z ?? 0) || cheb(here, to) > NEAR_ENOUGH) { run.nearSince = null; return false; }
    run.nearSince ??= nowMs;
    return nowMs - run.nearSince >= NEAR_ENOUGH_MS;
  }
  function stepVisit(ctx, run, step) {
    const { player, state, nowMs } = ctx;
    // Server custom (kofi, 2026-11-25): a visit in the Wilderness (Enter the Abyss' Mage of Zamorak) opens it for the
    // walk ("progressive:wild-open"); every other visit shuts it again.
    player.setAttribute?.("progressive:wild-open", step.wild === true);
    if (!walk(player, state, step.at, nowMs, step.range ?? 3, "quest_visit") && !nearEnough(player, run, step.at, nowMs)) {
      return walkStuck(player) ? fail(run, `couldn't walk to ${step.label ?? "the next place"}`) : "running";
    }
    if (!run.arrivedAt) {
      run.arrivedAt = nowMs;
      const npc = step.npcs?.length ? World.getNpcsNear?.(player.getLocation(), 8, player.getPrivateArea?.() ?? null)
        ?.find((candidate) => step.npcs.includes(candidate.getId?.())) : null;
      try {
        if (npc) player.setPositionToFace?.(npc.getLocation());
      } catch {
        // facing is cosmetic
      }
    }
    if (nowMs - run.arrivedAt < VISIT_WAIT_MS) return "running";
    let done = false;
    try {
      done = step.skip(player) === true;
    } catch (error) {
      log("progressive_quest_skip_failed", { bot: player.getUsername?.(), error: String(error?.message ?? error) });
    }
    log("progressive_quest_visit", { bot: player.getUsername?.(), place: step.label ?? null, done });
    if (!done && !step.done(player)) return fail(run, `nothing happened at ${step.label ?? "the place"} (missing an item?)`);
    if (step.note) hub.addLog?.(run.profile, step.note);
    return "next";
  }

  function fail(run, why) {
    run.failed = why;
    return "failed";
  }

  /** The brain activity that plays one quest for one bot. */
  function activityFor(script, record) {
    const quest = runtimeQuest(script.key);
    const runs = new WeakMap();
    const action = {
      id: `quest:${script.key}`,
      update(ctx) {
        const { player, nowMs } = ctx;
        if (!quest) return "failed";
        if (quest.isComplete(player)) {
          hub.addLog?.(record.profile, `Completed ${script.name}`);
          return "success";
        }
        if (player.getHitpoints?.() <= 0 || player.isTeleportingReturn?.()) return "running";
        let run = runs.get(player);
        const steps = script.steps(quest);
        const index = steps.findIndex((step) => !step.done(player));
        if (index < 0) return "running"; // all steps done: the completion is on its way
        if (!run || run.index !== index) {
          run = { index, startedAt: nowMs, profile: record.profile };
          runs.set(player, run);
          record.questStep = `${script.name}: ${steps[index].type} (${index + 1}/${steps.length})`;
        }
        if (nowMs - run.startedAt > MAX_STEP_MS) run.failed = "step took too long";
        const step = steps[index];
        const result = run.failed ? "failed"
          : step.type === "buy" ? stepBuy(ctx, run, step)
            : step.type === "talk" ? stepTalk(ctx, run, step)
              : step.type === "kill" ? stepKill(ctx, run, step)
                : step.type === "object" ? stepObject(ctx, run, step)
                  : step.type === "visit" ? stepVisit(ctx, run, step) : fail(run, `unknown step ${step.type}`);
        run.progress = true;
        if (result === "failed") {
          hub.addLog?.(record.profile, `Gave up on ${script.name} (${steps[index].type}: ${run.failed})`);
          benchAfterFailure(player, script.key);
          log("progressive_quest_failed", { bot: record.profile.name, quest: script.key, step: index, type: step.type, why: run.failed });
          hub.noteProblem?.(record, "quest_failed", { why: `${step.type}: ${run.failed}`, quest: script.key, step: index });
          runs.delete(player);
          return "failed";
        }
        if (result === "next") {
          runs.delete(player);
          log("progressive_quest_step", { bot: record.profile.name, quest: script.key, step: index, type: step.type });
        }
        return "running";
      },
      stop(ctx) {
        runs.delete(ctx.player);
        record.questStep = null;
        stopAutoWalk(ctx.player);
      },
      madeProgress(ctx) {
        const run = runs.get(ctx.player);
        if (!run?.progress) return false;
        run.progress = false;
        return true;
      },
      describe(ctx) {
        const run = runs.get(ctx.player);
        return `quest ${script.key} step ${run?.index ?? "?"}${run?.failed ? ` failed: ${run.failed}` : ""}`;
      },
    };
    return {
      id: `quest_${script.key}`,
      label: script.name,
      resolver: false,
      resolves: null,
      mode: "questing",
      capacity: 100000,
      repeat: false,
      ephemeral: false,
      manual: true,
      failureCooldownMs: 30 * 60 * 1000,
      requires: [],
      setup: [],
      actions: [action],
      produces: [],
      site: null,
    };
  }

  /**
   * A GE shopping trip for gear upgrades: `items` [[id, amount]], bought with its own coins.
   * Done once it owns them all (the next task wears them).
   */
  /** Sells `list` [[id, amount]] at the GE price minus the 2% fee; the coins go in the bag. */
  /** `take(player, id, amount)` takes up to `amount` (bag, then bank) and says how many it took. */
  function sellAtGe(player, list, take) {
    const sold = [];
    let total = 0;
    for (const [id, wanted] of list) {
      const amount = take(player, id, wanted);
      if (amount <= 0) continue;
      const coins = Math.floor(geBuyPrice(id) * amount * 0.98);
      sold.push({ itemId: id, amount });
      total += coins;
    }
    if (total > 0) player.getInventory().adds(ItemIdentifiers.COINS, total);
    player.getInventory().refreshItems?.();
    if (sold.length) hub.api?.emitCustomEvent?.("bots:ge-sale", { player, sold, total });
    return total;
  }

  /** Saves the bot now (the persistence plugin's own save), e.g. after spending its coins. */
  function saveNow(player, reason) {
    try {
      hub.api?.emitCustomEvent?.("persistence:save", { player, reason });
    } catch (_) {
      // The next autosave catches it.
    }
  }

  /**
   * `sell` (optional): () => [[id, amount]] it has outgrown, sold on arrival before buying.
   */
  function shoppingActivityFor(record, items, label, owns, sell = null, takeAll = null, shop = null) {
    const runs = new WeakMap();
    const action = {
      id: "progressive_shopping",
      update(ctx) {
        const { player, nowMs } = ctx;
        let run = runs.get(player);
        // Gear it already owns (looted on the way) is not bought; supplies [id, amount, "supply"] always are.
        const toBuy = items.filter(([id, , kind]) => kind === "supply" || !owns(player, id));
        if (!toBuy.length && (!sell || run?.sold)) {
          // Server custom (kofi, 2026-11-23): saved straight away, so a restart before the next autosave
          // (every ~10 min) doesn't lose what it paid for (Zezima's dragon pickaxe and axe were lost that way).
          if (run) saveNow(player, "progressive-shopping");
          runs.delete(player);
          return "success";
        }
        if (player.getHitpoints?.() <= 0 || player.isTeleportingReturn?.()) return "running";
        if (!run) {
          run = { startedAt: nowMs, profile: record.profile };
          runs.set(player, run);
          record.questStep = `Shopping: ${label}`;
          // Server custom (kofi, 2026-11-25): no house tablets taken out for the walk any more (bots stay out of houses
          // for now); its own teleports (lib/Teleports.PlayerBots.js) are used from its bank.
        }
        if (nowMs - run.startedAt > SHOPPING_MAX_MS) run.failed = "took too long";
        const beforeBuy = sell && takeAll && !run.sold ? (who) => {
          run.sold = true;
          sellAtGe(who, sell(who), takeAll);
        } : null;
        const result = run.failed ? "failed" : stepBuy(ctx, run, {
          items: toBuy.map(([id, amount]) => [id, amount]), beforeBuy, deliver: (who, id, amount) => EarnedGear.putAway(who, id, amount),
          ...(shop ? { stand: shop.stand, priceOf: shop.priceOf, where: shop.name } : {}),
        });
        run.progress = true;
        if (result === "failed") {
          hub.addLog?.(record.profile, `Couldn't buy ${label} (${run.failed})`);
          log("progressive_shopping_failed", { bot: record.profile.name, items: label, why: run.failed });
          hub.noteProblem?.(record, "shopping_failed", { why: run.failed });
          // No more shopping for a while (a price it can't meet, a full bag).
          record.avoid = { ...(record.avoid ?? {}), shopping: nowMs + 20 * 60 * 1000 };
          runs.delete(player);
          return "failed";
        }
        if (result === "next") {
          saveNow(player, "progressive-shopping");
          runs.delete(player);
          return "success";
        }
        return "running";
      },
      stop(ctx) {
        runs.delete(ctx.player);
        record.questStep = null;
        stopAutoWalk(ctx.player);
      },
      madeProgress(ctx) {
        const run = runs.get(ctx.player);
        if (!run?.progress) return false;
        run.progress = false;
        return true;
      },
      describe(ctx) {
        const run = runs.get(ctx.player);
        return `shopping ${label}${run?.failed ? ` failed: ${run.failed}` : ""}`;
      },
    };
    return {
      id: "progressive_shopping",
      label: "Shopping",
      resolver: false,
      resolves: null,
      mode: "shopping",
      capacity: 100000,
      repeat: false,
      ephemeral: false,
      manual: true,
      failureCooldownMs: 20 * 60 * 1000,
      requires: [],
      setup: [],
      actions: [action],
      produces: [],
      site: null,
    };
  }

  /** Quests this bot could do now: not complete, and it has the coins for the items. */
  function available(player) {
    const cash = coinsTotal(player);
    return scripts
      .filter((script) => {
        const quest = runtimeQuest(script.key);
        if (!quest || quest.isComplete(player)) return false;
        if (player.getAttribute?.(`progressive:quest-failed:${script.key}`) > Date.now()) return false;
        // Server custom (kofi, 2026-11-24): what the quest (or its fight) needs: combat level, quest points, other quests, skills.
        const needs = script.requires ?? {};
        if (needs.members && (core.WorldDefinition?.isMembersWorld?.() === false || hub.membersOpen?.(player) === false)) return false;
        if (needs.combat && player.getSkillManager().getCombatLevel() < needs.combat) return false;
        if (needs.qp && (Number(player.getAttribute?.("quest.points")) || 0) < needs.qp) return false;
        if (needs.quests && !needs.quests.every((key) => runtimeQuest(key)?.isComplete(player))) return false;
        if (needs.skills && Object.entries(needs.skills).some(([skill, level]) =>
          player.getSkillManager().getMaxLevel(core.Skill[skill]) < level)) return false;
        // Already started: whatever it still needs was paid for (or is cheap); otherwise the full cost plus a margin.
        return quest.isStarted(player) || cash >= Math.ceil(costOf(script) * 1.1) + 50;
      })
      .map((script) => ({ id: `quest_${script.key}`, level: 1, script, priority: script.priority ?? 0 }));
  }

  function benchAfterFailure(player, key, ms = 30 * 60 * 1000) {
    player.setAttribute?.(`progressive:quest-failed:${key}`, Date.now() + ms);
  }

  // Server custom (kofi, 2026-11-26, watchdog): the walking, buying and talking steps, for other scripted trips
  // (MahoganyHomes.PlayerBots.js).
  const helpers = { walk, driveDialogue, stepBuy, nearEnough, stopAutoWalk, walkStuck, coinsTotal, geBuyPrice };
  return { scripts, available, activityFor, costOf, benchAfterFailure, runtimeQuest, shoppingActivityFor, coinsTotal, geBuyPrice, helpers };
}

/**
 * Server custom (kofi, 2026-11-23): every object id a quest script's "object" step searches for, so PluginBoot tracks
 * them at boot. A new id first searched for mid-game rebuilt the bots' whole object index in one tick (about 11 s):
 * the Witch's Potion cauldron (2024) did it after every restart.
 */
function questObjectIds(core) {
  const ids = new Set();
  const quest = { isComplete: () => false, isStarted: () => false, getStage: () => 0 };
  for (const script of questScripts(core)) {
    let steps = [];
    try {
      steps = typeof script.steps === "function" ? script.steps(quest) : script.steps ?? [];
    } catch {
      steps = [];
    }
    for (const step of steps ?? []) for (const id of step?.objectIds ?? []) if (Number.isInteger(id)) ids.add(id);
  }
  return [...ids];
}

module.exports = { createQuestEngine, questScripts, questObjectIds };
