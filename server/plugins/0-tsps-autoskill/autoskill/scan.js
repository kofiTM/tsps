"use strict";
// What can be gathered around a player, and the banks near them. Kinds come from tsps's own skill tables
// (Mining's rocks, Woodcutting's trees, Fishing's spots and tools, Thieving's stalls and pickpocket targets),
// matched against what's actually standing there: rocks, trees and stalls by their name and option on the tiles
// around, fishing spots and the people to pickpocket by the NPCs about and the options they offer. And monsters to
// fight: what's near with an Attack option, never a boss (the cache's boss param, 1361, or npc-drop-overrides.json's
// bossNpcs), an instance's, someone's own, a boss's always-multi helper, or one in the Wilderness. And Agility courses:
// a course whose obstacles stand near (Agility's own course table), run lap after lap. And Hunter: the butterflies,
// moths and implings about with a Catch option, and the creatures the traps the player carries catch (Hunter's own
// tables): bird snares, box traps and magic boxes laid from the inventory, deadfalls set on boulders, net traps on young
// trees. And Farming: the patches about, tended (farm.js). And Construction: in the player's own house in building mode, a
// piece to build on each space of the room they stand in (build.js). And Sailing: on the player's boat by a raised
// shipwreck, salvaging (sail.js). Each kind says whether the player can gather it (level, tool, bait) and, if not, why;
// the checks are quiet, unlike the skills' own, which tell the player off in the chat.
//
// Banks are the usable bank booths and bank chests (the bots' index of the whole map) and bankers (from NPC spawns), grouped
// into one bank where they stand together, and named after the town they're in where there's one near.
const path = require("node:path");
const { createFarm } = require("./farm");
const { createBuilder } = require("./build");
const { createSailor } = require("./sail");
const { createBirds } = require("./birds");
const { createCrabs } = require("./crabs");
const { createGemCrab } = require("./gemcrab");
const { createMotherlode } = require("./motherlode");
const { createWild } = require("./wild");
const { slayerLocations: defaultSlayerLocations } = require("./slayer-locations");

const pluginFile = (...parts) => require(path.join(__dirname, "..", "..", ...parts));
const FISHING_SPOT_NAMES = ["Fishing spot", "Rod Fishing spot"];
// Booths and bankers this close together are one bank.
const BANK_GROUP_TILES = 12;
// A floor up or down counts as this many tiles of walking (stairs and the way to them).
const FLOOR_TILES = 15;
// A town names a bank within this many tiles of its centre.
const TOWN_TILES = 60;
// The route data's destinations that aren't places to name a bank by; and where the underground starts (y + 6400).
const NOT_PLACES = /arrest|dive|portal|cellar|^mines$|watermill|iceberg/i;
const UNDERGROUND_Y = 6400;
const underground = (tile) => tile.y >= UNDERGROUND_Y;
/** A tile as reckoned from above: underground ones (y + 6400) at the land over them. */
const above = (tile) => (underground(tile) ? { ...tile, y: tile.y - UNDERGROUND_Y } : tile);
const REGION_RADIUS = 2;
// How long an any-order course's obstacle that went nowhere is left alone for (cycles).
const ANY_ORDER_REST_TICKS = 25;
// An Agility course's next obstacle is looked for this far about on the player's floor; off the course, its first this far.
const COURSE_NEAR_TILES = 20;
const COURSE_FAR_TILES = 40;
// The window's order of skills: gathering, then Thieving, then fighting.
const SKILL_ORDER = { Agility: 1, Hunter: 1, Thieving: 1, Combat: 2, Slayer: 3 };

const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const tileOf = (location) => ({ x: location.getX(), y: location.getY(), z: location.getZ() });

function direction(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const ns = dy > 4 ? "north" : dy < -4 ? "south" : "";
  const ew = dx > 4 ? "east" : dx < -4 ? "west" : "";
  return ns && ew ? `${ns}-${ew}` : ns || ew || "here";
}

function createScanner({ api, core, settings, slayerLocations = defaultSlayerLocations }) {
  const { World, MapObjects, ObjectDefinition, ItemDefinition, Skill, RegionManager, NpcSpawnDefinition, NpcDefinition, Location } = core;
  let Mining = null;
  let Woodcutting = null;
  let Fishing = null;
  // A crashed shooting star (ShootingStars): mined layer by layer for stardust, as its own plugin has it.
  let Stars = null;
  let StarMining = null;
  try { Mining = pluginFile("skills", "Mining.plugin"); } catch (error) { console.warn(`[tsps-autoskill] no mining: ${error?.message ?? error}`); }
  try { Woodcutting = pluginFile("skills", "Woodcutting.plugin"); } catch (error) { console.warn(`[tsps-autoskill] no woodcutting: ${error?.message ?? error}`); }
  try { Fishing = pluginFile("skills", "Fishing.plugin"); } catch (error) { console.warn(`[tsps-autoskill] no fishing: ${error?.message ?? error}`); }
  try {
    Stars = pluginFile("skills", "shootingstars", "Common.ShootingStars");
    StarMining = pluginFile("skills", "shootingstars", "Mining.ShootingStars");
  } catch (error) { console.warn(`[tsps-autoskill] no shooting stars: ${error?.message ?? error}`); Stars = null; StarMining = null; }
  // Thieving is members' content: off a members world its stalls and pockets aren't there to click.
  let Pickpocket = null;
  let Stalls = null;
  if (core.WorldDefinition?.isMembersWorld?.() !== false) {
    try { Pickpocket = pluginFile("skills", "thieving", "Pickpocket.Thieving"); } catch (error) { console.warn(`[tsps-autoskill] no pickpocketing: ${error?.message ?? error}`); }
    try { Stalls = pluginFile("skills", "thieving", "Stalls.Thieving")._test; } catch (error) { console.warn(`[tsps-autoskill] no stalls: ${error?.message ?? error}`); }
  }
  // Bosses the cache doesn't mark (NpcDrops' list).
  const NPC_BOSS_PARAM = 1361;
  let bossIds = new Set();
  try {
    const overrides = JSON.parse(require("node:fs").readFileSync(path.join(__dirname, "..", "..", "..", "data", "definitions", "npc-drop-overrides.json"), "utf8"));
    bossIds = new Set(Object.keys(overrides.bossNpcs ?? {}).map(Number).filter(Number.isInteger));
  } catch { bossIds = new Set(); }
  const isBoss = (npcId) => bossIds.has(npcId) || Number.isInteger(core.CacheDefinitions?.getNpc?.(npcId)?.params?.get?.(NPC_BOSS_PARAM));
  /** A monster a player may set about: alive, out of the Wilderness, nobody's own, no instance's, never a boss. */
  // (A bot the Wilderness is open to may fight there: wild.js `bot`; a person never, as before.)
  const fightable = (npc, definition, player = null) => (definition?.getCombatLevel?.() ?? 0) > 0 && (npc.getHitpoints?.() ?? 0) > 0
    && !isBoss(npc.getId()) && !npc.getPrivateArea?.() && !npc.getOwner?.() && !npc.isPet?.() && !npc.isMultiCombat?.()
    && (wild.bot(player) || !core.Wilderness?.isInLocation?.(npc.getLocation()));
  // Agility's courses (members), by the objects their obstacles are. A course whose floors go in any order (the
  // Agility Pyramid) is run by whatever obstacle is in front of the player rather than by the lap's order
  // (nextObstacle).
  let Courses = [];
  let ObstacleRunner = null;
  try {
    Courses = pluginFile("skills", "agility", "courses", "Courses.Agility").COURSES ?? [];
    ObstacleRunner = pluginFile("skills", "agility", "ObstacleRunner.Agility");
  } catch (error) { console.warn(`[tsps-autoskill] no agility courses: ${error?.message ?? error}`); Courses = []; }
  const coursesByKey = new Map(Courses.map((course) => [course.key, course]));
  const entryCourse = (course) => coursesByKey.get(course.sharesWith?.course) ?? course;
  // The runner handles ordered object interactions. The Pyramid needs floor-specific decisions and
  // the Werewolf course needs its stick collected and passed to an NPC.
  const manualCourse = (course) => course.anyOrder || course.obstacles.some((obstacle) => obstacle.npc != null);
  // Hunter's netting (members): its tables, built as Hunter registers (H.data).
  let Hunting = null;
  let HunterContext = null;
  // Fossil Island's herbiboar (Hunter's Herbiboar: its trail data, and each player's hunt).
  let Herbiboar = null;
  // Fossil Island's underwater drift nets (Hunter's DriftNets: its anchors, `bases`, and the player's nets, `state`).
  let DriftNets = null;
  // The Hunter Guild's rumours (Hunter's Rumours: its guild hunters, `masters`, its rumours, `tasks`, the player's, `state`).
  let Rumours = null;
  let Tracking = null;
  if (core.WorldDefinition?.isMembersWorld?.() !== false) {
    try {
      HunterContext = pluginFile("skills", "hunter", "Context.Hunter");
      Hunting = HunterContext.H;
      Herbiboar = pluginFile("skills", "hunter", "Herbiboar.Hunter");
      DriftNets = pluginFile("skills", "hunter", "DriftNets.Hunter");
      Rumours = pluginFile("skills", "hunter", "Rumours.Hunter");
      Tracking = pluginFile("skills", "hunter", "Tracking.Hunter");
    } catch (error) { console.warn(`[tsps-autoskill] no hunter: ${error?.message ?? error}`); }
  }
  // Traps laid from the inventory, by their item's option (Hunter's bird snares, box traps and magic boxes), and traps set on
  // an object about: a deadfall on a boulder (a knife and logs), a net trap on a young tree (a rope and a small fishing net),
  // a monkey trap on a large boulder (a banana), a pitfall in a pit (a knife and logs; the creature teased and led over it).
  const LAID_TRAPS = { bird: "Lay", box: "Lay", magic: "Activate" };
  const SET_TRAPS = ["deadfall", "swamp", "orange", "red", "black", "tecu", "monkey", "pit"];
  const trapped = (npcId) => Hunting?.data?.creatures?.find((each) => each.npc === npcId && (LAID_TRAPS[each.trap] || SET_TRAPS.includes(each.trap))) ?? null;
  // A pit spot is an object whose first form is the empty pit (PIT_4) and whose forms hold its creature's catch: a pit
  // is for one kind of creature (Hunter's own build reads it so). Found once, from the cache.
  let pitSpots = null;
  const pitBasesFor = (prey) => {
    if (!pitSpots) {
      pitSpots = [];
      const pit = core.ObjectIdentifiers?.PIT_4;
      const count = core.CacheDefinitions?.getCounts?.()?.objects ?? 0;
      for (let id = 0; Number.isInteger(pit) && id < count; id++) {
        const transforms = core.CacheDefinitions.getObject(id)?.transforms;
        if (transforms?.[0] === pit) pitSpots.push({ id, transforms });
      }
    }
    return pitSpots.filter((spot) => spot.transforms.includes(prey.caught)).map((spot) => spot.id);
  };
  const TEASERS = () => [core.ItemIdentifiers?.TEASING_STICK, core.ItemIdentifiers?.HUNTERS_SPEAR].filter(Number.isInteger);
  const netted = (npcId) => Hunting?.data?.butterflies?.find((each) => each.npc === npcId)
    ?? Hunting?.data?.implings?.find((each) => each.npcs?.includes(npcId)) ?? null;
  const obstacleIds = (obstacle) => (Array.isArray(obstacle.object) ? obstacle.object : [obstacle.object]).filter(Number.isInteger);
  const obstacleAt = (obstacle, { x, y, z }) => !obstacle.at
    || (obstacle.at[0] === x && obstacle.at[1] === y && (obstacle.at[2] ?? z) === z);
  const obstaclesById = new Map();
  const courseStartsById = new Map();
  for (const course of Courses) {
    const entry = entryCourse(course);
    // Both the basic and advanced branches begin at the basic course's first obstacle.
    for (const obstacle of entry.obstacles) {
      if (obstacle.back || !(obstacle.startsLap ?? (obstacle.index === 1))) continue;
      for (const id of obstacleIds(obstacle)) {
        if (!courseStartsById.has(id)) courseStartsById.set(id, []);
        courseStartsById.get(id).push({ course, obstacle });
      }
    }
    if (course.anyOrder || core.WorldDefinition?.isMembersWorld?.() === false) continue;
    const shared = course.sharesWith ? entry.obstacles.filter((obstacle) => obstacle.index <= course.sharesWith.through) : [];
    for (const obstacle of [...shared, ...course.obstacles]) {
      for (const id of obstacleIds(obstacle)) {
        if (!obstaclesById.has(id)) obstaclesById.set(id, []);
        obstaclesById.get(id).push({ course, obstacle });
      }
    }
  }
  const stalls = new Map([...(Stalls?.STALLS ?? []), ...(Stalls?.PORT_ROBERTS_STALLS ?? []), ...(Stalls?.MOR_UL_REK_STALLS ?? [])]);
  let BankBooths = null;
  try { BankBooths = pluginFile("bots", "lib", "BankBooths.PlayerBots.js"); } catch { BankBooths = null; }
  // The bots' world (its map index of objects), handed out at boot (player-bots:brain-configured).
  let botWorld = null;
  api.onCustomEvent("player-bots:brain-configured", ({ world = null } = {}) => { botWorld = world; });
  let towns = [];
  try { towns = pluginFile("bots", "data", "ai-places.json").places ?? []; } catch { towns = []; }
  // A bank is named by the town or place nearest it: the bots' towns, then where the route data's boats, ships, carts,
  // canoes, charters and teleport boxes go ("Al Kharid", "Port Phasmatys", "Woodcutting Guild"; the Shortest Path
  // plugin's names, with a jewellery box's "A: " left off). Not its spots that aren't places (a cellar, a dive).
  try {
    const routes = pluginFile("agent", "data", "transports.json");
    const named = new Set(towns.map((each) => each.name));
    for (const rows of Object.values(routes.transports ?? {})) {
      for (const raw of rows) {
        const row = Array.isArray(raw) ? Object.fromEntries(routes.columns.map((column, index) => [column, raw[index]])) : raw;
        const name = String(row.info ?? "").replace(/^[A-Z]: /, "").trim();
        const [x, y, z] = Array.isArray(row.to) ? row.to : [];
        if (!name || /\d/.test(name) || NOT_PLACES.test(name) || named.has(name) || !Number.isInteger(x) || y >= UNDERGROUND_Y) continue;
        named.add(name);
        towns.push({ name, x, y, z });
      }
    }
  } catch { /* the bots' towns alone */ }

  /** The town or place nearest a tile ({ name, x, y, z }), within TOWN_TILES of it, or undefined. */
  const townNear = (tile) => towns.map((each) => ({ each, tiles: chebyshev(each, tile) })).filter((entry) => entry.tiles <= TOWN_TILES)
    .sort((a, b) => a.tiles - b.tiles)[0]?.each;
  /** The nearest town however far, and how far: { town, tiles } (the atlas names a place out of town by it). */
  const townNearest = (tile) => towns.map((each) => ({ town: each, tiles: chebyshev(each, tile) })).sort((a, b) => a.tiles - b.tiles)[0] ?? null;
  let namedBanks = [];
  try { namedBanks = (pluginFile("tsps-desktop", "data", "places.json").places ?? []).filter(({ name }) => name.endsWith(" bank")); } catch { /* optional desktop addon */ }

  /** Bank names and access rules are supplied by the places catalogue and the plugins that own each bank. */
  function bankInfo(bank, player = null, from = null) {
    const named = namedBanks.find((place) => (place.z ?? 0) === bank.at.z && chebyshev(place, bank.at) <= 8);
    const request = { bank, player, from, name: named?.name ?? null, reason: null };
    api.emitCustomEvent("bank:describe-site", request);
    return request;
  }

  // Farming's patches (farm.js), its modules loaded when first looked at.
  const farm = createFarm({ core, hasAxe: (player) => Boolean(Woodcutting?.findBestUsableAxe?.(player)) });
  // Construction's house (build.js), its modules loaded when first looked at; pieces named as the rows are ("dock leaves").
  const builder = createBuilder({ core, plural: (name) => plural(name) });
  // Sailing's salvaging (sail.js), its modules loaded when first looked at.
  const sailor = createSailor({ core });
  // Hunter's bird houses (birds.js), tended as the patches are.
  const birds = createBirds({ core });
  const crabs = createCrabs({ core });
  // Server custom (kofi, 2026-11-24): the Gemstone Crab, AFK combat training (gemcrab.js).
  const gemCrab = createGemCrab({ core });
  // The Motherlode Mine's pay-dirt (motherlode.js).
  const motherlode = createMotherlode({ core });
  api.onCustomEvent("travel:route-edges", motherlode.addRoutes);
  // The Wilderness, kept out unless settings.wildernessSkilling (wild.js).
  const wild = createWild({ core, settings });

  const rocks = new Map((Mining ? [...Mining.ROCKS, ...(Mining.ESSENCE_ROCKS ?? [])] : []).map((rock) => [rock.objectName, rock]));
  const trees = new Map((Woodcutting?.TREES ?? []).flatMap((tree) => (tree.objectNames ?? []).map((name) => [name, tree])));
  const level = (player, skill) => player.getSkillManager().getCurrentLevel(skill);
  const has = (player, id) => player.getInventory().contains(id) || player.getEquipment?.()?.contains?.(id);
  const itemName = (id) => ItemDefinition.forId(id)?.getName?.() ?? `item ${id}`;
  const fishNames = (tool) => (tool.fish ?? []).map((fish) => itemName(fish.id).replace(/^Raw /, "").toLowerCase());

  /** A fishing tool a player has, at their level (the skill's own rule, without its messages). */
  const fishingToolHeld = (player, tool) => {
    const fishing = level(player, Skill.FISHING);
    return (tool.variants ?? []).some((variant) => variant.level <= fishing && (variant.ids.length === 0 || variant.ids.some((id) => has(player, id))));
  };
  const baitHeld = (player, tool) => !tool.bait?.length || tool.bait.some((id) => has(player, id));

  /** Every gatherable thing within `radius` of `around`: kind key -> { kind, targets: [...] }. */
  function survey(player, around, radius) {
    const found = new Map();
    const note = (key, make, target) => {
      let entry = found.get(key);
      if (!entry) found.set(key, (entry = { kind: make(), targets: [] }));
      entry.targets.push(target);
    };
    // Loads the squares about, if they aren't.
    RegionManager.getClipping(around.x, around.y, around.z, null);
    // Nothing in the Wilderness while it's kept out (wild.js): its tiles left out, when the box reaches it.
    const wildHere = wild.near(around, radius, player);
    for (let x = around.x - radius; x <= around.x + radius; x++) {
      for (let y = around.y - radius; y <= around.y + radius; y++) {
        if (wildHere && wild.out({ x, y, z: around.z }, player)) continue;
        for (const object of MapObjects.mapObjects.get(MapObjects.getHash(x, y, around.z)) ?? []) {
          const at = object.getLocation();
          if (at.getX() !== x || at.getY() !== y) continue;
          const definition = ObjectDefinition.forPlayer(object.getId(), player);
          const name = definition?.getName?.() ?? "";
          const options = (definition?.getInteractions?.() ?? []).filter(Boolean);
          const runs = obstaclesById.get(object.getId());
          if (runs && options[0]) {
            for (const { course, obstacle } of runs) {
              if (!obstacleAt(obstacle, { x, y, z: around.z })) continue;
              note(`run:${course.key}`, () => courseKind(course), { kind: "object", id: object.getId(), x, y, z: around.z, option: options[0], index: obstacle.index });
            }
            continue;
          }
          if (name === STAR_NAME && options.includes("Mine") && StarMining) {
            note("star:crashed", () => starKind(), { kind: "object", id: object.getId(), x, y, z: around.z, option: "Mine" });
            continue;
          }
          const rock = rocks.get(name);
          if (rock && options.includes("Mine")) {
            note(`mine:${name}`, () => mineKind(player, rock), { kind: "object", id: object.getId(), x, y, z: around.z, option: "Mine" });
            continue;
          }
          const tree = trees.get(name);
          const chop = tree && options.find((option) => (tree.action ?? ["Chop down"]).includes(option));
          if (chop) { note(`chop:${tree.name}`, () => chopKind(tree), { kind: "object", id: object.getId(), x, y, z: around.z, option: chop }); continue; }
          // A stall just stolen from stands empty until it fills again (Thieving's own record of it).
          const stall = stalls.get(name);
          const steal = stall && !Stalls?.depleted?.has?.(object) && options.find((option) => /^steal[- ]from$/i.test(option));
          if (steal) note(`steal:${name}`, () => stallKind(name, stall), { kind: "object", id: object.getId(), x, y, z: around.z, option: steal });
        }
      }
    }
    for (const npc of World.getNpcsNear(new Location(around.x, around.y, around.z), radius) ?? []) {
      if (wildHere && wild.out(npc.getLocation(), player)) continue;
      const definition = npc.getCurrentDefinition?.(player) ?? NpcDefinition.forId(npc.getId());
      const name = definition?.getName?.();
      const actions = definition?.getActions?.() ?? [];
      // People to pickpocket: Thieving's own targets, by the option they offer ("Pickpocket", the workman's
      // "Steal-from").
      const target = Pickpocket?.targetFor?.(name, npc.getId());
      if (target) {
        const option = target.option ?? "Pickpocket";
        const clickType = actions.findIndex((action) => action === option) + 1;
        if (clickType > 0) note(`pick:${target.key}`, () => pickKind(target), { kind: "npc", index: npc.getIndex(), npcId: npc.getId(), clickType, option, ...tileOf(npc.getLocation()) });
      }
      // The Hunter Guild's hunters: a rumour asked for or handed in (their Rumour option, else Talk-to).
      const master = Rumours ? Rumours.masters().findIndex(([id]) => id === npc.getId()) : -1;
      if (master >= 0 && name) {
        const option = actions.includes("Rumour") ? "Rumour" : "Talk-to";
        const clickType = actions.findIndex((action) => action === option) + 1;
        if (clickType > 0) note(`rumour:master:${master}:${name}`, () => rumourMasterKind(player, master, name), { kind: "npc", index: npc.getIndex(), npcId: npc.getId(), clickType, option, ...tileOf(npc.getLocation()) });
      }
      // Creatures for a trap the player carries (or has out).
      const prey = name ? trapped(npc.getId()) : null;
      if (prey && (trapNeeds(player, prey.trap) === null || ownTraps(player, prey.trap).length > 0)) {
        note(`trap:${prey.trap}:${prey.npc}:${name}`, () => trapKind(name, prey), { kind: "npc", index: npc.getIndex(), npcId: npc.getId(), npc, ...tileOf(npc.getLocation()) });
      }
      // Butterflies, moths and implings to catch.
      const catchType = actions.findIndex((action) => action === "Catch") + 1;
      const creature = catchType > 0 ? netted(npc.getId()) : null;
      if (creature && name) note(`net:${creature.key ?? creature.npc}:${name}`, () => netKind(name, creature), { kind: "npc", index: npc.getIndex(), npcId: npc.getId(), clickType: catchType, option: "Catch", ...tileOf(npc.getLocation()) });
      // Lake Molch's spots, fished with a cormorant; Piscatoris' kebbits, caught with a falcon.
      if (catchType > 0 && Hunting && npc.getId() === core.NpcIdentifiers?.FISHING_SPOT_12) {
        note("aerial:molch", () => aerialKind(), { kind: "npc", index: npc.getIndex(), npcId: npc.getId(), clickType: catchType, option: "Catch", ...tileOf(npc.getLocation()) });
      }
      const quarry = catchType > 0 && name ? falconryOf(npc.getId()) : null;
      if (quarry) note(`falcon:${quarry.npc}:${name}`, () => falconKind(name, quarry), { kind: "npc", index: npc.getIndex(), npcId: npc.getId(), clickType: catchType, option: "Catch", ...tileOf(npc.getLocation()) });
      // A Slayer master: Assignment is the third option (Masters.Slayer.js catches it by slot).
      if (name && actions[2] === "Assignment") note(`slayer:master:${name}`, () => masterKind(name), { kind: "npc", index: npc.getIndex(), npcId: npc.getId(), clickType: 3, option: "Assignment", ...tileOf(npc.getLocation()) });
      const attack = actions.findIndex((action) => action === "Attack") + 1;
      if (attack > 0 && name && fightable(npc, definition, player)) {
        const combat = definition.getCombatLevel();
        const slayer = definition.getSlayerLevel?.() ?? 0;
        note(`fight:${combat}:${slayer}:${name}`, () => fightKind(name, combat, slayer), { kind: "npc", index: npc.getIndex(), npcId: npc.getId(), clickType: attack, option: "Attack", npc, ...tileOf(npc.getLocation()) });
      }
      if (Fishing && FISHING_SPOT_NAMES.includes(name)) {
        for (const { clickType, tool } of Fishing.spotTools(npc.getId(), definition)) {
          const option = actions[clickType - 1];
          if (!option || !Fishing.TOOLS[tool]) continue;
          const at = tileOf(npc.getLocation());
          note(`fish:${option}:${tool}`, () => fishKind(option, tool), { kind: "npc", index: npc.getIndex(), npcId: npc.getId(), clickType, option, ...at });
        }
      }
    }
    return found;
  }

  // ---- A crashed shooting star: its layer's level (size x 10), a pickaxe, stardust ----
  const STAR_NAME = "Crashed Star";
  const starLevel = () => {
    const star = Stars?.world?.star;
    return star && !star.gone ? StarMining.levelRequired(star) : 10;
  };
  const starKind = () => ({
    skill: "Mining", label: "Shooting Stars: Mine stardust", doing: "mining the crashed star", level: starLevel(), produces: [core.ItemIdentifiers?.STARDUST].filter(Number.isInteger),
    detail: `Mining ${starLevel()}`, restTicks: 4,
    active: (player) => Boolean(StarMining?.sessions?.has?.(player)),
    unavailable: (player) => {
      if (level(player, Skill.MINING) < starLevel()) return `Needs Mining ${starLevel()}`;
      if (!Mining?.findBestPickaxe?.(player)) return "Needs a pickaxe";
      return null;
    },
  });
  const mineKind = (player, rock) => {
    const mined = Mining.forMiner?.(player, rock) ?? rock;
    const label = rock.runeEssence ? itemName(mined.oreId) : rock.objectName;
    return {
      skill: "Mining", label, doing: `mining ${label.toLowerCase()}`, level: rock.level,
      // Both remain gathered output if a member reaches 30 Mining during the run.
      produces: (rock.runeEssence ? [core.ItemIdentifiers.RUNE_ESSENCE, core.ItemIdentifiers.PURE_ESSENCE] : [rock.oreId]).filter(Number.isInteger),
      active: (player) => Boolean(Mining?.isMiningActive?.(player)),
      unavailable: (player) => {
        if (level(player, Skill.MINING) < rock.level) return `Needs Mining ${rock.level}`;
        if (!Mining.findBestPickaxe(player)) return "Needs a pickaxe";
        return null;
      },
    };
  };
  // "willow" -> "Willow trees", "normal tree" -> "Normal trees".
  const treesLabel = (tree) => {
    const kind = tree.name.replace(/ tree$/, "");
    return `${kind.charAt(0).toUpperCase()}${kind.slice(1)} trees`;
  };
  const chopKind = (tree) => ({
    skill: "Woodcutting", label: treesLabel(tree), doing: `chopping ${treesLabel(tree).toLowerCase()}`,
    level: tree.requiredLevel, produces: [tree.logId].filter(Number.isInteger),
    active: (player) => Boolean(Woodcutting?.isWoodcuttingActive?.(player)),
    unavailable: (player) => {
      if (level(player, Skill.WOODCUTTING) < tree.requiredLevel) return `Needs Woodcutting ${tree.requiredLevel}`;
      if (!Woodcutting.findBestUsableAxe(player)) return "Needs an axe";
      return null;
    },
  });
  const fishKind = (option, toolName) => {
    const tool = Fishing.TOOLS[toolName];
    const fish = fishNames(tool);
    return {
      skill: "Fishing", label: `${option} spot${fish.length ? ` (${fish.join(", ")})` : ""}`, level: tool.level,
      doing: `${option.toLowerCase()} fishing${fish.length ? ` for ${fish.join(" and ")}` : ""}`,
      produces: (tool.fish ?? []).map((each) => each.id),
      active: (player) => Boolean(Fishing?.isFishingActive?.(player)),
      unavailable: (player) => {
        if (level(player, Skill.FISHING) < tool.level) return `Needs Fishing ${tool.level}`;
        if (!fishingToolHeld(player, tool)) return `Needs a ${itemName(tool.id).toLowerCase()}`;
        if (!baitHeld(player, tool)) return `Needs ${itemName(tool.bait[0]).toLowerCase()}`;
        return null;
      },
    };
  };

  // A row's name for many: "Man" -> "Men", "Cow calf" -> "Cow calves", "Hero" -> "Heroes", "Witch" -> "Witches",
  // "Knight of Ardougne" -> "Knights of Ardougne" (the word before "of"), "H.A.M. member" -> "H.A.M. members".
  const IRREGULAR = { child: "children", mouse: "mice", goose: "geese", ox: "oxen", sheep: "sheep", deer: "deer", person: "people" };
  const pluralWord = (word) => {
    const lower = word.toLowerCase();
    const cased = (out) => (word[0] !== word[0].toLowerCase() ? out.charAt(0).toUpperCase() + out.slice(1) : out);
    if (IRREGULAR[lower]) return cased(IRREGULAR[lower]);
    if (/man$/.test(lower) && !/(hu|sha|talis|cai|ger)man$/.test(lower)) return `${word.slice(0, -2)}en`;
    if (/(calf|elf|half|wolf|thief|leaf|loaf|dwarf)$/.test(lower)) return `${word.slice(0, -1)}ves`;
    if (/(knife|wife|life)$/.test(lower)) return `${word.slice(0, -2)}ves`;
    if (/(hero|potato|tomato|volcano|mosquito|(s|x|z|ch|sh))$/.test(lower)) return `${word}es`;
    if (/[^aeiou]y$/.test(lower)) return `${word.slice(0, -1)}ies`;
    return `${word}s`;
  };
  const plural = (name) => {
    const at = name.indexOf(" of ");
    const head = at >= 0 ? name.slice(0, at) : name;
    const words = head.split(" ");
    words[words.length - 1] = pluralWord(words[words.length - 1]);
    return `${words.join(" ")}${at >= 0 ? name.slice(at) : ""}`;
  };
  const stunned = (player) => (player.getTimers?.()?.getTicks?.(core.TimerKey.STUN) ?? 0) > 0;
  // Coin pouches are opened before they reach the most a player can hold (28).
  const POUCHES_OPENED_AT = 24;
  const pickKind = (target) => {
    const who = plural(target.name);
    const pouch = target.coinPouch?.id;
    return {
      skill: "Thieving", label: `Pickpocket ${who}`, doing: `pickpocketing ${who}`, level: target.level,
      produces: [pouch, ...(target.always ?? []).map((each) => each.id)].filter(Number.isInteger),
      // The game repeats a pickpocket by itself until it fails; the stun after is waited out too.
      active: (player) => stunned(player) || Boolean(player.getInteractingMobile?.()),
      unavailable: (player) => (level(player, Skill.THIEVING) < target.level ? `Needs Thieving ${target.level}` : null),
      // The pouches, opened all at once ("Open-all") before they block the next pickpocket.
      upkeep: (player) => {
        if (!Number.isInteger(pouch)) return null;
        const pouches = player.getInventory().getAmount(pouch);
        if (pouches < POUCHES_OPENED_AT && !(pouches > 0 && player.getInventory().getFreeSlots() === 0)) return null;
        const slot = player.getInventory().getItems().findIndex((item) => item && item.getId() === pouch);
        return slot < 0 ? null : { type: "inventory_action", slot, itemId: pouch, widgetId: 3214, option: "Open-all" };
      },
    };
  };
  /** The player's Slayer task ({ name, count }), or null. */
  const slayerTask = (player) => {
    const request = { player, task: null, points: 0 };
    api.emitCustomEvent("slayer:current-task", request);
    return request.task ?? null;
  };
  /** Whether a monster is on the player's Slayer task. */
  const onTask = (player, npc, requireCurrentTask = false) => {
    const request = { player, npc, requireCurrentTask, onTask: false };
    api.emitCustomEvent("slayer:on-task", request);
    return request.onTask === true;
  };
  /** Whether an NPC by id (where it stands) is on the player's task, by Slayer's own rule. */
  const onTaskId = (player, npcId, location, requireCurrentTask = false, npc = null) => {
    const request = { player, npcId, location, npc, requireCurrentTask, onTask: false };
    api.emitCustomEvent("slayer:on-task", request);
    return request.onTask === true;
  };
  const masterKind = (name) => ({
    skill: "Slayer", label: `Get a task from ${name}`, detail: "Slayer master", countless: true, level: 1, produces: [], master: name,
    active: () => false,
    unavailable: (player) => (slayerTask(player) ? "You have a task already" : null),
  });
  const taskKind = () => ({
    skill: "Slayer", label: "Slayer task", detail: "", countless: true, level: 1, produces: [], task: true,
    active: () => false,
    unavailable: (player) => (slayerTask(player) ? null : "You have no task"),
  });
  // Monsters finished with an item at low hitpoints, Slayer's own table (slayer-finishers.json): a rock hammer on a
  // gargoyle, a bag of salt on a rockslug, an ice cooler on a desert lizard, fungicide on a zygomite. Without one they
  // stay alive at 0, so the run uses it on them (a brine sabre wielded does rockslugs itself).
  const finishers = new Map();
  let FINISHED = "slayer:finished";
  try {
    for (const finisher of pluginFile("skills", "data", "slayer-finishers.json").finishers ?? []) {
      for (const each of finisher.names ?? []) finishers.set(each, finisher);
    }
    FINISHED = pluginFile("skills", "slayer", "Finishers.Slayer").FINISHED_ATTRIBUTE ?? FINISHED;
  } catch { /* none */ }
  const finisherItems = (finisher) => [...(finisher.items ?? []), ...(finisher.consumed ?? []), ...(finisher.sprays ?? [])];
  const finishingItem = (player, finisher) => finisherItems(finisher).find((id) => player.getInventory().contains(id)) ?? null;
  const wieldsFinisher = (player, finisher) => (finisher.weapons ?? []).includes(player.getEquipment?.()?.get?.(core.Equipment?.WEAPON_SLOT)?.getId?.());
  function combatKit(player, key, at) {
    const request = { player, items: new Map(), reason: null };
    if (!key?.startsWith("fight:")) return request;
    const finisher = finishers.get(key.split(":").slice(3).join(":"));
    if (finisher && !wieldsFinisher(player, finisher)) {
      const item = finishingItem(player, finisher);
      if (item != null) request.items.set(item, "Auto · finisher");
    }
    if (at) {
      request.at = new Location(at.x, at.y, at.z);
      api.emitCustomEvent("autoskill:combat-kit", request);
    }
    return request;
  }
  const fightKind = (name, combat, slayerLevel) => ({
    skill: "Combat", label: plural(name), detail: `level ${combat}`, doing: `fighting ${plural(name.toLowerCase())}`, level: combat, produces: [],
    fight: { name, combat },
    // Attacking it: from the click until it's dead (the player's target).
    active: (player) => Boolean(player.getCombat?.()?.getTarget?.()),
    unavailable: (player) => {
      if (slayerLevel > 1 && level(player, Skill.SLAYER) < slayerLevel) return `Needs Slayer ${slayerLevel}`;
      const requirements = { player, npcName: name, reason: null };
      api.emitCustomEvent("slayer:requirements", requirements);
      if (requirements.reason) return requirements.reason;
      const finisher = finishers.get(name);
      if (finisher && !finishingItem(player, finisher) && !wieldsFinisher(player, finisher)) return `Needs ${itemName(finisherItems(finisher)[0] ?? -1).toLowerCase()}`;
      return null;
    },
    // While fighting: the finishing item used on the monster once it's weak enough (at or below its threshold).
    during: (player, attacked) => {
      const finisher = finishers.get(name);
      const npc = finisher ? player.getCombat?.()?.getTarget?.() ?? attacked : null;
      if (!npc || !npc.isRegistered?.() || !npc.getHitpoints || npc.getHitpoints() > finisher.threshold || wieldsFinisher(player, finisher)) return null;
      if (npc.getAttribute?.(FINISHED) === true) return null;
      const itemId = finishingItem(player, finisher);
      const slot = itemId === null ? -1 : player.getInventory().getItems().findIndex((item) => item && item.getId() === itemId);
      return slot < 0 ? null : { type: "item_on_npc", targetIndex: npc.getIndex(), itemId, slot, widgetId: 3214 };
    },
  });
  /** A task destination's combat identity and requirements, including owner-provided dormant forms. */
  function taskSpawn(player, npcId, location, npc = null, { allowWilderness = false } = {}) {
    if (!location || (!allowWilderness && !wild.bot(player) && core.Wilderness?.isInLocation?.(location))) return null;
    const request = { player, npc, npcId, location, profile: null };
    api.emitCustomEvent("slayer:target-profile", request);
    const profile = request.profile;
    const resolvedId = npc?.getContentId?.(player)
      ?? core.CacheDefinitions?.resolveNpc?.(npcId, player.getPacketSender?.())?.id ?? npcId;
    const combatNpcId = profile?.npcId ?? resolvedId;
    const task = slayerTask(player);
    const assignedBoss = task?.bossId != null;
    if (((isBoss(npcId) || isBoss(combatNpcId)) && !assignedBoss) || !onTaskId(player, combatNpcId, location, true, npc)) return null;
    // The same whitelist applies to route destinations and live combat targets. Check the
    // spawn anchor so normal roaming does not turn a listed camp into an unlisted one.
    const wikiSpot = slayerLocations.spot(task, tileOf(npc?.getSpawnPosition?.() ?? location));
    if (wikiSpot === null) return null;
    const definition = npc && !profile
      ? npc.getCurrentDefinition?.(player) ?? NpcDefinition.forId(combatNpcId) : NpcDefinition.forId(combatNpcId);
    if (!definition?.getName?.() || !(definition.getCombatLevel?.() > 0)) return null;
    const rawDefinition = npc?.getCurrentDefinition?.(player) ?? NpcDefinition.forId(resolvedId);
    if (!(rawDefinition?.getActions?.() ?? []).includes(profile?.option ?? "Attack")) return null;
    const combatLevel = definition.getCombatLevel();
    const playerCombat = Number(player.getSkillManager?.()?.getCombatLevel?.());
    // Four walking tiles per excess combat level is a soft preference, never an eligibility gate.
    // Unknown levels stay neutral; activation forms use the actual surfaced monster's level.
    const routePenalty = Number.isFinite(playerCombat) && playerCombat > 0
      ? Math.max(0, Math.ceil(4 * (combatLevel - playerCombat))) : 0;
    const kind = fightKind(definition.getName(), combatLevel, definition.getSlayerLevel?.() ?? 0);
    const key = `fight:${combatLevel}:${definition.getSlayerLevel?.() ?? 0}:${definition.getName()}`;
    return { combatNpcId, combatLevel, routePenalty, wikiLocation: wikiSpot?.name, key,
      label: definition.getName(), option: profile?.option ?? "Attack", reach: profile?.reach,
      size: Math.max(1, rawDefinition?.getSize?.() ?? definition.getSize?.() ?? 1),
      reason: profile?.reason ?? kind.unavailable(player) ?? combatKit(player, key, tileOf(location)).reason,
      respawnTicks: definition.getRespawn?.() ?? 25 };
  }

  /** Re-read a real task NPC before both routing and clicking; never reuse a stale index or eligibility result. */
  function taskTarget(player, npc, options = {}) {
    if (!npc || npc.isRegistered?.() === false || npc.isVisible?.() === false || !(npc.getHitpoints?.() > 0)
      || (npc.getPrivateArea?.() ?? null) !== (player.getPrivateArea?.() ?? null)
      || (npc.getOwner?.() && npc.getOwner() !== player) || npc.isPet?.()
      || (npc.isMultiCombat?.() && slayerTask(player)?.bossId == null)) return null;
    const profile = taskSpawn(player, npc.getId(), npc.getLocation(), npc, options);
    if (!profile) return null;
    const definition = npc.getCurrentDefinition?.(player) ?? NpcDefinition.forId(npc.getId());
    const clickType = (definition?.getActions?.() ?? []).indexOf(profile.option) + 1;
    if (clickType <= 0) return null;
    return { ...profile, kind: "npc", npc, index: npc.getIndex(), npcId: npc.getId(), clickType,
      area: npc.getPrivateArea?.() ?? null, ...tileOf(npc.getLocation()) };
  }

  /** Every interchangeable live variant of the actual assignment, not merely one name/level combat row. */
  function taskTargets(player, around, radius, options = {}) {
    const area = player.getPrivateArea?.() ?? null;
    const here = tileOf(player.getLocation());
    return (World.getNpcsNear(new Location(around.x, around.y, around.z), radius, area) ?? [])
      .map((npc) => taskTarget(player, npc, options)).filter(Boolean)
      .sort((a, b) => chebyshev(a, here) + a.routePenalty - chebyshev(b, here) - b.routePenalty
        || chebyshev(a, here) - chebyshev(b, here));
  }

  // Ardougne's baker's stall fills in 16 ticks, longer than its table says; the most any takes.
  const STALL_REFILL_TICKS = 16;
  // ---- Hunter's netting ----
  // ---- The herbiboar (Fossil Island, Hunter 80, Herblore 31, Bone Voyage): its trail followed, a step at a time, from
  // Hunter's own hunt (where the trail leads next, its end): a start inspected, each next object inspected, the tunnel at
  // the end attacked, the stunned herbiboar harvested, and again ----
  const HERBIBOAR_AREA = { minX: 3650, maxX: 3770, minY: 3780, maxY: 3905 };
  const inHerbiboarArea = (tile) => tile.z === 0 && tile.x >= HERBIBOAR_AREA.minX && tile.x <= HERBIBOAR_AREA.maxX && tile.y >= HERBIBOAR_AREA.minY && tile.y <= HERBIBOAR_AREA.maxY;
  /** The object at a tile and its first option (or `wanted`), as a target; or null. */
  const objectTarget = (player, x, y, wanted = null, z = 0, names = null) => {
    RegionManager.getClipping(x, y, z, null);
    for (const object of MapObjects.mapObjects.get(MapObjects.getHash(x, y, z)) ?? []) {
      const at = object.getLocation();
      if (at.getX() !== x || at.getY() !== y) continue;
      const definition = ObjectDefinition.forPlayer(object.getId(), player);
      if (names && !names.includes(definition?.getName?.())) continue;
      const options = (definition?.getInteractions?.() ?? []).filter(Boolean);
      const option = wanted ? options.find((each) => each === wanted) : options.find((each) => /^(inspect|search)$/i.test(each));
      if (option) return { kind: "object", id: object.getId(), x, y, z, option };
    }
    return null;
  };
  function nextHerbiboarStep(player) {
    const hunt = Herbiboar?.hunts?.get?.(player);
    if (hunt?.npc) {
      const actions = (hunt.npc.getCurrentDefinition?.(player) ?? NpcDefinition.forId(hunt.npc.getId()))?.getActions?.() ?? [];
      const clickType = actions.findIndex((action) => action === "Harvest") + 1;
      return clickType > 0 ? { kind: "npc", index: hunt.npc.getIndex(), npcId: hunt.npc.getId(), clickType, option: "Harvest", ...tileOf(hunt.npc.getLocation()) } : null;
    }
    if (hunt?.end) return objectTarget(player, hunt.end[0], hunt.end[1], "Attack");
    if (hunt?.next) return objectTarget(player, hunt.next[1], hunt.next[2]);
    // No hunt: the nearest of the trail's starts.
    const here = tileOf(player.getLocation());
    return (Herbiboar?.data?.starts ?? []).map(([x, y]) => objectTarget(player, x, y)).filter(Boolean)
      .sort((a, b) => chebyshev(a, here) - chebyshev(b, here))[0] ?? null;
  }
  const herbiboarKind = () => ({
    skill: "Hunter", label: "Herbiboar: Follow trails", detail: "Hunter 80, Herblore 31", countless: true, level: 80, produces: [], restTicks: 0,
    doing: "tracking herbiboars", active: (player) => Boolean(Hunting?.actions?.has?.(player)),
    unavailable: (player) => {
      if (level(player, Skill.HUNTER) < 80 || level(player, Skill.HERBLORE) < 31) return "Needs Hunter 80 and Herblore 31";
      if (HunterContext?.questComplete && !HunterContext.questComplete(player, "bone_voyage")) return "Needs Bone Voyage";
      return null;
    },
    next: (player) => nextHerbiboarStep(player),
  });

  // Tracker assignments use burrows and scenery. Their targets do not have NPC spawns.
  const trackingStarts = new Map();
  for (const { burrow, kebbit, start } of Tracking?.data?.segments ?? []) {
    if (!burrow) continue;
    const [x, y, z] = start;
    if (!trackingStarts.has(kebbit)) trackingStarts.set(kebbit, new Map());
    trackingStarts.get(kebbit).set(start.join(","), { x, y, z });
  }
  const trackingPlaces = (prey) => [...(trackingStarts.get(prey)?.values() ?? [])];
  function burrowAt(player, { x, y, z }) {
    for (let radius = 0; radius <= Tracking.START_REACH; radius++) {
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dy = -radius; dy <= radius; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
          const entrance = objectTarget(player, x + dx, y + dy, null, z, Tracking.START_NAMES);
          if (entrance) return entrance;
        }
      }
    }
    return null;
  }
  const burrowsNear = (player, prey, here, radius) => trackingPlaces(prey)
    .filter((start) => start.z === here.z && chebyshev(start, here) <= radius)
    .map((start) => burrowAt(player, start)).filter(Boolean)
    .sort((a, b) => chebyshev(a, here) - chebyshev(b, here));
  function trackingKind(prey) {
    const definition = Tracking?.data?.creatures?.[prey];
    if (!definition) return null;
    const quarry = Rumours?.tasks?.find((task) => task.npc.toLowerCase() === prey)?.name.toLowerCase() ?? prey.replaceAll("_", " ");
    return {
      skill: "Hunter", label: `Hunter Tracking: ${quarry}`, doing: `tracking ${quarry}`, level: definition.level,
      detail: `Hunter ${definition.level}`, countless: true, produces: definition.loot.map((key) => core.ItemIdentifiers?.[key]).filter(Number.isInteger),
      active: (player) => Boolean(Hunting?.actions?.has?.(player)), restTicks: 0,
      unavailable: (player) => {
        if (level(player, Skill.HUNTER) < definition.level) return `Needs Hunter ${definition.level}`;
        const wand = core.ItemIdentifiers?.NOOSE_WAND;
        return player.getInventory().contains(wand) || player.getEquipment().contains(wand) ? null : "Needs a noose wand";
      },
      next: (player) => {
        const step = Tracking.trailStep(player);
        if (step?.kebbit === prey) {
          const [x, y, z] = step.end;
          if (step.final) return objectTarget(player, x, y, "Attack", z);
          const [tx, ty, tz] = step.trigger ?? step.end;
          return objectTarget(player, tx, ty, null, tz) ?? objectTarget(player, x, y, null, z);
        }
        return burrowsNear(player, prey, tileOf(player.getLocation()), settings.scanRadius)[0] ?? null;
      },
    };
  }

  // ---- Drift nets (Fossil Island's underwater cavern, once the player's in it: Ceto's toll paid, their own copy of it):
  // nets set on its two anchors, shoals chased into them, full nets harvested ----
  const driftAnchors = (player) => {
    const area = player.getPrivateArea?.();
    if (!area || !(DriftNets?.bases instanceof Map)) return [];
    return (area.getObjects?.() ?? []).filter((object) => DriftNets.bases.has(object.getId()));
  };
  const driftKind = () => ({
    skill: "Hunter", label: "Drift Net Fishing: Chase shoals", detail: "Hunter 44, Fishing 47", countless: true, level: 44, produces: [], drift: true,
    doing: "fishing with drift nets", active: (player) => Boolean(Hunting?.actions?.has?.(player)),
    unavailable: (player) => {
      if (!DriftNets.permitted?.(player)) return "Needs Hunter 44, Fishing 47 and Bone Voyage";
      if (driftAnchors(player).length === 0) return "Go down to the drift net cavern first";
      // Its breath held as the sea floor asks (the medallion of the deep, or a fishbowl helmet and diving apparatus).
      const I = core.ItemIdentifiers ?? {};
      const worn = (id) => Number.isInteger(id) && player.getEquipment().contains(id);
      if (!worn(I.MEDALLION_OF_THE_DEEP) && !(worn(I.FISHBOWL_HELMET) && worn(I.DIVING_APPARATUS))) return "Needs a fishbowl helmet and diving apparatus worn";
      const state = DriftNets.state(player);
      if (Object.keys(state.nets ?? {}).length === 0 && !(state.stored > 0) && !player.getInventory().contains(core.ItemIdentifiers?.DRIFT_NET)) return "Needs drift nets";
      return null;
    },
    anchors: driftAnchors,
    nets: (player) => DriftNets.state(player).nets ?? {},
    stored: (player) => Number(DriftNets.state(player).stored) || 0,
    // The shoals in the player's cavern no one is chasing.
    shoals: (player) => (World.getNpcsNear(player.getLocation(), 20, player.getPrivateArea?.() ?? null) ?? []).filter((npc) => npc.getId() === core.NpcIdentifiers?.FISH_SHOAL
      && npc.getPrivateArea?.() === player.getPrivateArea?.() && !Hunting?.reserved?.has?.(npc) && npc.isVisible?.() !== false),
  });

  // ---- Hunters' rumours (the Hunter Guild): a guild hunter's rumour asked for, or handed in with its rare part, and the
  // rumour's creature hunted wherever it lives (driver.js walks there and hunts it with the row for it) ----
  /** The player's active rumour as Hunter keeps it: { index (its hunter), task, name, npcId, found }, or null. */
  const rumourOf = (player) => {
    const state = Rumours?.state?.(player);
    const index = state?.active;
    const assignment = Number.isInteger(index) ? state.assignments?.[index] : null;
    const task = assignment ? Rumours.tasks?.[assignment.task] : null;
    if (!task) return null;
    return { index, task, name: task.name, npcId: core.NpcIdentifiers?.[task.npc] ?? null, part: core.ItemIdentifiers?.[task.part] ?? null, found: Boolean(assignment.found) };
  };
  const rumourMasterKind = (player, index, name) => {
    const master = Rumours.masters()[index] ?? [];
    const assigned = Rumours.state(player).assignments?.[index];
    const part = assigned ? core.ItemIdentifiers?.[Rumours.tasks?.[assigned.task]?.part] : null;
    const handIn = Boolean(assigned?.found && Number.isInteger(part) && player.getInventory().contains(part));
    const hunterName = name.replace(/^(Huntmaster|Guild Hunter) /, "").replace(/ \([^)]*\)$/, "");
    return {
      skill: "Hunter", label: `Hunters' Rumours: ${handIn ? "Hand in to" : "Ask"} ${hunterName}`, detail: "Hunter Guild", countless: true,
      level: master[1] ?? 1, produces: [], rumourMaster: index, rank: 2, active: () => false,
      unavailable: (player) => {
        const state = Rumours.state(player);
        if (!state.unlocked) return "Speak to Guild Scribe Verity first";
        if (level(player, Skill.HUNTER) < (master[1] ?? 1)) return `Needs Hunter ${master[1]}`;
        const now = state.assignments?.[index];
        const piece = now ? core.ItemIdentifiers?.[Rumours.tasks?.[now.task]?.part] : null;
        if (now && !(now.found && Number.isInteger(piece) && player.getInventory().contains(piece))) return `Your rumour from them: ${Rumours.tasks?.[now.task]?.name ?? "one"}`;
        return null;
      },
    };
  };
  const rumourKind = (rumour) => ({
    skill: "Hunter", label: rumour ? `Hunters' Rumours: ${rumour.name}` : "Hunt a rumour",
    detail: rumour?.found ? "part found" : "hunt it", countless: true, level: 1, produces: [],
    rumour: true, rank: 1, active: () => false,
    unavailable: (player) => {
      const now = rumourOf(player);
      if (!now) return "Get a rumour at the Hunter Guild";
      return now.found ? "Take its part back to the Hunter Guild" : null;
    },
  });

  // ---- Aerial fishing (Hunter's Aerial: Lake Molch's spots, Catch, with a cormorant borrowed from Alry) ----
  const I = () => core.ItemIdentifiers ?? {};
  const weaponOf = (player) => player.getEquipment?.()?.get?.(core.Equipment?.WEAPON_SLOT)?.getId?.();
  const aerialBait = () => [I().FISH_OFFCUTS, I().FINE_FISH_OFFCUTS, I().KING_WORM].filter(Number.isInteger);
  const aerialFish = () => (Hunting?.data?.aerialFish ?? []).map((fish) => fish.item).filter(Number.isInteger);
  const slotWhere = (player, test) => player.getInventory().getItems().findIndex((item) => item && item.getAmount() > 0 && test(item.getId()));
  const aerialKind = () => ({
    skill: "Hunter", label: "Aerial Fishing: Use cormorant", detail: "Hunter 35, Fishing 43", level: 35,
    produces: [...aerialFish(), I().FISH_OFFCUTS, I().MOLCH_PEARL].filter(Number.isInteger),
    doing: "fishing with a cormorant", active: (player) => Boolean(Hunting?.actions?.has?.(player)),
    unavailable: (player) => {
      if (level(player, Skill.HUNTER) < 35 || level(player, Skill.FISHING) < 43) return "Needs Hunter 35 and Fishing 43";
      if (![I().CORMORANTS_GLOVE, I().CORMORANTS_GLOVE_2].includes(weaponOf(player))) return "Get a cormorant from Alry";
      const bait = slotWhere(player, (id) => aerialBait().includes(id)) >= 0;
      const cuttable = slotWhere(player, (id) => aerialFish().includes(id)) >= 0 && player.getInventory().contains(I().KNIFE);
      return bait || cuttable ? null : "Needs king worms or fish offcuts";
    },
    // A fish cut into offcuts with a knife (bait, and room; Cooking XP): out of bait, or the inventory nearly full.
    upkeep: (player) => {
      if (slotWhere(player, (id) => aerialBait().includes(id)) >= 0 && player.getInventory().getFreeSlots() > 2) return null;
      const knife = slotWhere(player, (id) => id === I().KNIFE);
      const fish = slotWhere(player, (id) => aerialFish().includes(id));
      if (knife < 0 || fish < 0) return null;
      const items = player.getInventory().getItems();
      return { type: "inventory_use_on", slot: knife, itemId: items[knife].getId(), target: { kind: "inventory", slot: fish, itemId: items[fish].getId() } };
    },
  });

  // ---- Falconry (Hunter's Catching: Piscatoris' kebbits, Catch, with a falcon borrowed from Matthias) ----
  const falconryOf = (npcId) => Hunting?.data?.falconry?.find((each) => each.npc === npcId) ?? null;
  /** The player's falcon out with a catch, to Retrieve, as a target; or null. */
  const falconOut = (player) => {
    const falcons = new Set((Hunting?.data?.falconry ?? []).map((each) => each.falcon));
    const falcon = (World.getNpcsNear(player.getLocation(), 20) ?? []).find((npc) => npc.getOwner?.() === player && falcons.has(npc.getId()));
    const actions = falcon ? (falcon.getCurrentDefinition?.(player) ?? NpcDefinition.forId(falcon.getId()))?.getActions?.() ?? [] : [];
    const clickType = actions.findIndex((action) => action === "Retrieve") + 1;
    return falcon && clickType > 0 ? { kind: "npc", index: falcon.getIndex(), npcId: falcon.getId(), clickType, option: "Retrieve", ...tileOf(falcon.getLocation()) } : null;
  };
  const falconKind = (name, quarry) => {
    const what = plural(name.charAt(0).toLowerCase() + name.slice(1));
    return {
      skill: "Hunter", label: `Falconry: Catch ${what}`, doing: `catching ${what} with a falcon`, level: quarry.level,
      produces: [I().BONES, quarry.fur].filter(Number.isInteger), restTicks: 10,
      active: (player) => Boolean(Hunting?.actions?.has?.(player)),
      unavailable: (player) => {
        if (level(player, Skill.HUNTER) < quarry.level) return `Needs Hunter ${quarry.level}`;
        if (![I().FALCONERS_GLOVE, I().FALCONERS_GLOVE_2].includes(weaponOf(player))) return "Get a falcon from Matthias";
        return null;
      },
      // The falcon with a catch retrieved first; else the nearest of these kebbits sent for.
      next: (player) => {
        const falcon = falconOut(player);
        if (falcon) return falcon;
        if (weaponOf(player) !== I().FALCONERS_GLOVE_2) return null;
        const here = tileOf(player.getLocation());
        return (World.getNpcsNear(player.getLocation(), settings.scanRadius) ?? []).filter((npc) => npc.getId() === quarry.npc)
          .map((npc) => {
            const actions = (npc.getCurrentDefinition?.(player) ?? NpcDefinition.forId(npc.getId()))?.getActions?.() ?? [];
            const clickType = actions.findIndex((action) => action === "Catch") + 1;
            return clickType > 0 ? { kind: "npc", index: npc.getIndex(), npcId: npc.getId(), clickType, option: "Catch", ...tileOf(npc.getLocation()) } : null;
          }).filter(Boolean).sort((a, b) => chebyshev(a, here) - chebyshev(b, here))[0] ?? null;
      },
    };
  };

  const NETS = () => [core.ItemIdentifiers?.BUTTERFLY_NET, core.ItemIdentifiers?.MAGIC_BUTTERFLY_NET].filter(Number.isInteger);
  const wieldsNet = (player) => NETS().includes(player.getEquipment?.()?.get?.(core.Equipment?.WEAPON_SLOT)?.getId?.());
  const netKind = (name, creature) => {
    const impling = Array.isArray(creature.npcs);
    const jar = impling ? core.ItemIdentifiers?.IMPLING_JAR : core.ItemIdentifiers?.BUTTERFLY_JAR;
    const what = plural(name.charAt(0).toLowerCase() + name.slice(1));
    return {
      skill: "Hunter", label: `Catch ${what}`, doing: `catching ${what}`, level: creature.level, produces: [creature.jar].filter(Number.isInteger),
      // One that slipped away is let be a little while.
      restTicks: 10,
      // An impling netted needs an empty jar: more come from the bank.
      supply: impling ? jar : null,
      active: (player) => Boolean(Hunting?.actions?.has?.(player)),
      unavailable: (player) => {
        // With a net wielded, the creature's level; barehanded, its higher one.
        const needed = wieldsNet(player) ? creature.level : creature.hands;
        if (level(player, Skill.HUNTER) < needed) return wieldsNet(player) ? `Needs Hunter ${needed}` : `Needs a butterfly net wielded`;
        if (impling && wieldsNet(player) && !player.getInventory().contains(jar)) return "Needs impling jars";
        return null;
      },
    };
  };

  // ---- Hunter's traps ----
  const LOG_IDS = () => ["LOGS", "OAK_LOGS", "WILLOW_LOGS", "TEAK_LOGS", "MAPLE_LOGS", "MAHOGANY_LOGS", "YEW_LOGS", "MAGIC_LOGS"]
    .map((key) => core.ItemIdentifiers?.[key]).filter(Number.isInteger);
  // A set trap is looked for this far about where the player started.
  const TRAP_BASE_TILES = 10;
  const ownTraps = (player, kind) => [...(Hunting?.traps ?? [])].filter((each) => each.player === player && each.kind === kind);
  /** What laying the trap takes that the player hasn't (Hunter's own materials, quietly), or null. */
  const trapNeeds = (player, kind) => {
    const trap = Hunting?.data?.traps?.[kind];
    const I = core.ItemIdentifiers ?? {};
    if (!trap) return "Not a trap";
    if (trap.item) return player.getInventory().contains(trap.item) ? null : `Needs ${plural(itemName(trap.item).toLowerCase())}`;
    if (trap.tree) return player.getInventory().contains(I.ROPE) && player.getInventory().contains(I.SMALL_FISHING_NET) ? null : "Needs a rope and a small fishing net";
    if (trap.logs && !(has(player, I.KNIFE) && LOG_IDS().some((id) => player.getInventory().contains(id)))) return "Needs a knife and logs";
    // A pitfall's creature is teased to follow the player to the pit (Hunter's own Tease).
    if (kind === "pit" && !TEASERS().some((id) => has(player, id))) return "Needs a teasing stick";
    // A monkey trap: Hunter's own ask (Monkey Madness II, a Kruk monkey greegree), and its bait.
    if (kind === "monkey") {
      if (!has(player, I.KRUK_MONKEY_GREEGREE) || (HunterContext?.questComplete && !HunterContext.questComplete(player, "monkey_madness_ii"))) return "Needs Monkey Madness II and a Kruk greegree";
      const missing = (trap.inputs ?? []).find(([id, amount]) => player.getInventory().getAmount(id) < amount);
      if (missing) return `Needs ${plural(itemName(missing[0]).toLowerCase())}`;
    }
    return null;
  };
  /** The objects a set trap goes on (a young tree of its colour, a deadfall's boulders), as Hunter's own build reads them. */
  const trapBases = (kind, prey = null) => {
    const trap = Hunting?.data?.traps?.[kind];
    if (trap?.tree) return [trap.tree];
    if (kind === "deadfall") return [core.ObjectIdentifiers?.BOULDER_14, core.ObjectIdentifiers?.BOULDER_15].filter(Number.isInteger);
    if (kind === "monkey") return [core.ObjectIdentifiers?.LARGE_BOULDER].filter(Number.isInteger);
    if (kind === "pit" && prey) return pitBasesFor(prey);
    return [];
  };
  /** What a trap leaves on the floor when it collapses (Hunter's returned items): its own item, or the rope and net. */
  const trapReturns = (kind) => {
    const trap = Hunting?.data?.traps?.[kind];
    if (trap?.item) return [trap.item];
    if (trap?.tree) return [core.ItemIdentifiers?.ROPE, core.ItemIdentifiers?.SMALL_FISHING_NET].filter(Number.isInteger);
    return [];
  };
  /** What a collapsed trap of the kind left on the floor about the player, theirs to pick up. */
  const trapLeftovers = (player, kind) => {
    const returns = new Set(trapReturns(kind));
    const here = tileOf(player.getLocation());
    return (api.getItemOnGroundManager?.()?.ownedBy?.(player.getUsername()) ?? []).some((ground) => returns.has(ground.getItem().getId())
      && ground.getPosition().getZ() === here.z && chebyshev(tileOf(ground.getPosition()), here) <= TRAP_BASE_TILES);
  };
  /** The nearest base about `around` with nothing set on it yet (a set trap takes its place on the map). */
  const freeBase = (player, kind, around, skip, prey = null) => {
    const ids = new Set(trapBases(kind, prey));
    let best = null;
    for (let x = around.x - TRAP_BASE_TILES; x <= around.x + TRAP_BASE_TILES; x++) {
      for (let y = around.y - TRAP_BASE_TILES; y <= around.y + TRAP_BASE_TILES; y++) {
        for (const object of MapObjects.mapObjects.get(MapObjects.getHash(x, y, around.z)) ?? []) {
          const at = object.getLocation();
          if (at.getX() !== x || at.getY() !== y || !ids.has(object.getId()) || skip?.(x, y)) continue;
          const option = (ObjectDefinition.forPlayer(object.getId(), player)?.getInteractions?.() ?? []).find((each) => /^(set-trap|trap)$/i.test(each ?? ""));
          const distance = chebyshev({ x, y }, tileOf(player.getLocation()));
          if (option && (!best || distance < best.distance)) best = { id: object.getId(), x, y, z: around.z, option, distance };
        }
      }
    }
    return best;
  };
  const trapKind = (name, prey) => {
    const trap = Hunting.data.traps[prey.trap];
    const what = plural(name.charAt(0).toLowerCase() + name.slice(1));
    const needed = Math.max(trap.level ?? 1, prey.level ?? 1);
    const set = SET_TRAPS.includes(prey.trap);
    return {
      skill: "Hunter", label: `Trap ${what}`, doing: `trapping ${what}`, level: needed, produces: [],
      trap: { kind: prey.trap, item: trap.item, option: LAID_TRAPS[prey.trap] ?? null, set, returns: trapReturns(prey.trap), pitfall: prey.trap === "pit",
        // What a catch is taken with: a pit's collapsed catch is dismantled.
        collect: prey.trap === "pit" ? ["Dismantle", "Check"] : ["Check", "Retrieve"] },
      // The player's own traps of the kind, as Hunter keeps them.
      mine: (player) => ownTraps(player, prey.trap),
      // A level's worth of traps: one, and one more each 20 levels, five at most; a deadfall's own most (Hunter's own rule).
      limit: (player) => trap.max ?? Math.min(5, 1 + Math.floor(level(player, Skill.HUNTER) / 20)),
      ready: (player) => trapNeeds(player, prey.trap) === null,
      freeBase: (player, around, skip) => freeBase(player, prey.trap, around, skip, prey),
      // A pitfall's creature teased by the player (following them), as Hunter keeps it; one free to tease; the tiles a
      // pit is jumped from (2 off it, opposite where they land, 3 past its corner along that line: Hunter's own jump).
      teased: (player) => {
        for (const [npc, state] of Hunting?.reserved ?? []) if (state?.player === player && state.creature === prey) return npc;
        return null;
      },
      free: (npc) => !Hunting?.reserved?.has?.(npc) && npc.isVisible?.() !== false && (npc.getHitpoints?.() ?? 1) > 0,
      jumpFrom: (player, pit) => {
        const at = pit.location;
        const [x, y, z] = [at.getX(), at.getY(), at.getZ()];
        const size = Math.max(1, core.CacheDefinitions?.getObject?.(pit.base?.getId?.() ?? -1)?.sizeX ?? 1);
        const open = (tx, ty) => !RegionManager.blocked(new Location(tx, ty, z), pit.area ?? null);
        const sides = [[[x - 2, y], [x + 3, y]], [[x + size + 1, y], [x - 3, y]], [[x, y - 2], [x, y + 3]], [[x, y + size + 1], [x, y - 3]]];
        const here = tileOf(player.getLocation());
        return sides.filter(([from, land]) => open(...from) && open(...land))
          .map(([from]) => ({ x: from[0], y: from[1], z }))
          .sort((a, b) => chebyshev(a, here) - chebyshev(b, here))[0] ?? null;
      },
      busy: (player) => Boolean(Hunting?.actions?.has?.(player)),
      active: (player) => Boolean(Hunting?.actions?.has?.(player)),
      unavailable: (player) => {
        if (level(player, Skill.HUNTER) < needed) return `Needs Hunter ${needed}`;
        const why = trapNeeds(player, prey.trap);
        return why && ownTraps(player, prey.trap).length === 0 && !trapLeftovers(player, prey.trap) ? why : null;
      },
    };
  };

  // A house space's name in the cache ("Small Plant space 1"), else its key in words.
  const spaceName = (hotspot) => {
    const id = hotspot.objectIds?.[0];
    const name = Number.isInteger(id) ? core.CacheDefinitions?.getObject?.(id)?.name : null;
    return name && name !== "null" ? name : hotspot.key.toLowerCase().replace(/_/g, " ");
  };

  // ---- Farming: the patches about, each tended as it needs (farm.js) ----
  const farmKind = () => ({
    skill: "Farming", label: "Tend the farming patches", detail: "", countless: true, level: 1, produces: farm.produceIds(), farm,
    doing: "tending the farming patches", active: () => false,
    // Something on a patch here the player can do now, else why not (a tool missing, everything growing, no seeds).
    unavailable: (player) => {
      const entries = farm.survey(player, tileOf(player.getLocation()), settings.scanRadius);
      return entries.some((entry) => entry.step) ? null : farm.idleReason(entries, true);
    },
  });

  // ---- Server custom (kofi, 2026-11-24): the Gemstone Crab, AFK combat training in any style (gemcrab.js) ----
  const gemCrabKind = () => ({
    skill: "Combat", label: "Gemstone Crab: AFK combat training", detail: "Tlati Rainforest, any style", countless: true, level: 1, produces: [],
    gemcrab: gemCrab, doing: "training on the Gemstone Crab",
    active: (player) => { const npc = gemCrab.crab(); return Boolean(npc) && player.getCombat?.()?.getTarget?.() === npc; },
    unavailable: (player) => {
      if (!gemCrab.available()) return "The Gemstone Crab isn't on this world";
      const quest = { player, key: "children_of_the_sun", complete: false };
      api.emitCustomEvent("quest:is-complete", quest);
      return quest.complete ? null : "Needs Children of the Sun";
    },
  });

  // ---- The Motherlode Mine: pay-dirt mined, washed and collected (motherlode.js) ----
  const mlmKind = () => ({
    skill: "Mining", label: "Motherlode Mine: Mine pay-dirt", level: 30, produces: motherlode.produceIds(), motherlode,
    doing: "mining pay-dirt", active: (player) => motherlode.mining(player),
    unavailable: (player) => {
      if (motherlode.level(player) < 30) return "Needs Mining 30";
      if (!Mining?.findBestPickaxe?.(player)) return "Needs a pickaxe";
      return null;
    },
  });

  // ---- Hunter's bird houses about, each tended as it needs (birds.js) ----
  const birdKind = () => ({
    skill: "Hunter", label: "Bird House Trapping: Tend houses", detail: "", countless: true, level: 5, produces: birds.produceIds(), farm: birds,
    doing: "tending the bird houses", active: () => false,
    unavailable: (player) => {
      const entries = birds.survey(player, tileOf(player.getLocation()), settings.scanRadius);
      return entries.some((entry) => entry.step) ? null : birds.idleReason(entries, true);
    },
  });

  // ---- Varlamore's crab holes about, each trap tended as it needs (crabs.js) ----
  const crabKind = () => ({
    skill: "Hunter", label: "Crab Trapping: Tend traps", detail: "", countless: true, level: 21, produces: crabs.produceIds(), farm: crabs,
    doing: "tending the crab traps", active: () => false,
    unavailable: (player) => {
      const entries = crabs.survey(player, tileOf(player.getLocation()), settings.scanRadius);
      return entries.some((entry) => entry.step || entry.wait) ? null : crabs.idleReason(entries, true);
    },
  });

  // Guildmaster Jane in the Farming Guild (farm.js's contractDesk): a contract asked for, or its seed pack collected.
  const contractKind = (desk) => ({
    skill: "Farming", label: `Farming Guild: ${desk?.contract?.complete ? "Collect seed pack" : desk?.contract ? "Active contract" : "Get a contract"}`,
    detail: desk?.contract && !desk.contract.complete ? `grow ${desk.crop.toLowerCase()}` : "Guildmaster Jane", countless: true, level: 45, produces: [],
    contract: true, rank: 2, active: () => false,
    unavailable: (player) => {
      const now = farm.contractDesk(player, tileOf(player.getLocation()), settings.scanRadius);
      if (!now) return "Guildmaster Jane isn't near";
      if (level(player, Skill.FARMING) < 45) return "Needs Farming 45";
      if (now.contract && !now.contract.complete) return `Grow ${now.crop.toLowerCase()} first`;
      return null;
    },
  });

  // Compost bins about (farm.js's bins): filled with what the player brought, rotted, emptied into buckets.
  const compostKind = () => ({
    // After the patches' row (the window ticks the first row): produce carried to be noted isn't a reason to compost it.
    skill: "Farming", label: "Make compost", detail: "", countless: true, level: 1, produces: farm.bins.produceIds(), farm: farm.bins, rank: 1,
    doing: "making compost", active: () => false,
    unavailable: (player) => {
      const entries = farm.bins.survey(player, tileOf(player.getLocation()), settings.scanRadius);
      return entries.some((entry) => entry.step) ? null : farm.bins.idleReason(entries, true);
    },
  });

  // ---- Agility ----
  // Agility's record of the lap in progress ({ course, index }: the last obstacle done), as Agility.plugin.js keeps it.
  const LAP_ATTRIBUTE = "agility.progress";
  const courseLevel = (course) => Math.max(1, ...course.obstacles.map((obstacle) => obstacle.level ?? 1));
  /**
   * The nearest object of the course's obstacle `index` within `radius` of `here`, on any of `planes`. With
   * `index` null, any of the course's obstacles bar the ones marked `back` (the Agility Pyramid's stairs down):
   * that is how a course whose floors go in any order is run.
   */
  function findObstacle(player, course, index, here, radius, planes, resting = () => false) {
    const wanted = course.obstacles.filter((obstacle) => (index === null ? obstacle.back !== true : obstacle.index === index));
    let best = null;
    for (const z of planes) {
      RegionManager.getClipping(here.x, here.y, z, null);
      for (let x = here.x - radius; x <= here.x + radius; x++) {
        for (let y = here.y - radius; y <= here.y + radius; y++) {
          for (const object of MapObjects.mapObjects.get(MapObjects.getHash(x, y, z)) ?? []) {
            const at = object.getLocation();
            if (at.getX() !== x || at.getY() !== y) continue;
            const obstacle = wanted.find((each) => obstacleIds(each).includes(object.getId()) && obstacleAt(each, { x, y, z }));
            if (!obstacle) continue;
            const option = (ObjectDefinition.forPlayer(object.getId(), player)?.getInteractions?.() ?? []).filter(Boolean)[0];
            const distance = chebyshev({ x, y }, here) + Math.abs(z - here.z) * FLOOR_TILES;
            if (!option) continue;
            if (index === null) {
              // The obstacle the player is standing on is the one they have just done: the next is another.
              if (distance === 0) continue;
              // One that was clicked and went nowhere (it can't be reached from this side) is left to rest.
              if (resting({ kind: "object", id: object.getId(), x, y, z })) continue;
            }
            // On a course with no lap order, the floor's own obstacles come before the stairs off it (the only
            // ones the table gives no number): a floor is crossed and then climbed, as it is by hand.
            const rank = index === null && obstacle.index === undefined ? 1 : 0;
            if (best && (rank > best.rank || (rank === best.rank && distance >= best.distance))) continue;
            const approach = Array.isArray(obstacle.route) ? { x: obstacle.route[0], y: obstacle.route[1], z: obstacle.route[2] ?? z } : null;
            best = { kind: "object", id: object.getId(), x, y, z, option, approach, index: obstacle.index ?? index, distance, rank };
          }
        }
      }
    }
    return best;
  }
  /** The obstacle to click next: the one after the last done, on the player's floor; off the course (a fall, a
   *  finished lap), the first. */
  function nextObstacle(player, course, resting = () => false) {
    const here = tileOf(player.getLocation());
    // A course whose floors go in any order (the Agility Pyramid): whatever is in front of the player on this
    // floor, never the way back down, and the stairs up from wherever they are when there is nothing else.
    if (course.anyOrder) {
      return findObstacle(player, course, null, here, COURSE_NEAR_TILES, [here.z], resting)
        ?? findObstacle(player, course, null, here, COURSE_FAR_TILES, [0, 1, 2, 3], resting);
    }
    const progress = player.getAttribute?.(LAP_ATTRIBUTE);
    const last = Math.max(...course.obstacles.map((obstacle) => obstacle.index));
    const entry = entryCourse(course);
    const continuing = progress?.course === course.key
      || (course.sharesWith && progress?.course === course.sharesWith.course && progress.index <= course.sharesWith.through);
    let index = continuing ? progress.index + 1 : 1;
    if (index > last) index = 1;
    const section = index <= (course.sharesWith?.through ?? 0) ? entry : course;
    return findObstacle(player, section, index, here, COURSE_NEAR_TILES, [here.z])
      ?? findObstacle(player, entry, 1, here, COURSE_FAR_TILES, [0, 1, 2, 3]);
  }
  const courseKind = (course) => ({
    skill: "Agility", label: course.name, detail: `Agility ${courseLevel(course)}`, countless: true,
    doing: `running laps of the ${course.name}`, level: courseLevel(course), produces: [core.ItemIds?.MARK_OF_GRACE].filter(Number.isInteger),
    course, travelOnly: Boolean(manualCourse(course)),
    // A lap's obstacles come in order, so one that doesn't start is tried again at once; on a course whose floors
    // go in any order the run moves on to another and comes back to this one later.
    restTicks: course.anyOrder ? ANY_ORDER_REST_TICKS : 0,
    active: (player) => Boolean(ObstacleRunner?.isBusy?.(player)),
    unavailable: (player) => {
      if (core.WorldDefinition?.isMembersWorld?.() === false) return "Members only";
      const required = courseLevel(course);
      if (level(player, Skill.AGILITY) < required) return `Needs Agility ${required}`;
      const request = { player, course: course.key, reason: null };
      api.emitCustomEvent("agility:course-requirements", request);
      return request.reason;
    },
    next: (player, resting) => nextObstacle(player, course, resting),
  });

  const stallKind = (name, stall) => ({
    skill: "Thieving", label: plural(name.charAt(0).toUpperCase() + name.slice(1).toLowerCase()), doing: `stealing from ${plural(name.toLowerCase())}`,
    level: stall.level ?? 1, produces: [],
    // An empty stall is left only until it fills again.
    restTicks: Math.max(stall.respawnTicks ?? 0, STALL_REFILL_TICKS) + 2,
    active: (player) => stunned(player),
    unavailable: (player) => (level(player, Skill.THIEVING) < (stall.level ?? 1) ? `Needs Thieving ${stall.level}` : null),
  });

  /** The banks within the settings' reach of `around`, nearest first: { key, label, at, distance, booths, bankers }. */
  // Bank chests (the Motherlode Mine's, Castle Wars'...) open the bank as a booth does, with Use or Bank; the bots' booth
  // list is the booths only. Read once the cache is up.
  let chestIds = null;
  const bankChestIds = () => {
    if (chestIds?.length) return chestIds;
    chestIds = Object.entries(core.ObjectIdentifiers ?? {}).filter(([name, id]) => /^BANK_CHEST/.test(name) && Number.isInteger(id))
      .map(([, id]) => id).filter((id) => (ObjectDefinition.forId(id)?.getInteractions?.() ?? []).some((action) => action === "Use" || action === "Bank"));
    return chestIds;
  };
  /**
   * The usable booths and bank chests on the map within `radius` tiles of `at`, as banks() lists them. For a bank found
   * by its bankers alone: banks() takes booths from the bots' map index, and with the player bots off (DISABLE_PLAYER_BOTS)
   * there is none, so a bank's booths are looked for on the map where the run gets there (Edgeville's, 11-12).
   */
  /** The usable bank booths' and bank chests' object ids (the world atlas indexes them out of the cache too). */
  const bankObjectIds = () => new Set([...(BankBooths ? [...BankBooths.BANK_BOOTH_IDS].filter((id) => BankBooths.isUsableBankBooth(id)) : []), ...bankChestIds()]);
  /** Whether an NPC is a banker (its options have Bank). */
  const isBanker = (npcId) => (NpcDefinition.forId(npcId)?.getActions?.() ?? []).some((action) => action?.toLowerCase() === "bank");
  function boothsNear(player, at, radius = BANK_GROUP_TILES) {
    const ids = bankObjectIds();
    const area = player.getPrivateArea?.() ?? null;
    const found = [];
    for (let x = at.x - radius; x <= at.x + radius; x++) {
      for (let y = at.y - radius; y <= at.y + radius; y++) {
        for (const object of MapObjects.getObjectsAt(new Location(x, y, at.z), area) ?? []) {
          if (!ids.has(object.getId()) || wild.out(object.getLocation(), player)) continue;
          found.push({ kind: "booth", id: object.getId(), ...tileOf(object.getLocation()) });
        }
      }
    }
    return found;
  }

  // Some remote resource areas return through a portal to a different part of the map.
  function bankOrigin(player, at) {
    const surface = { player, at, surface: null, via: null };
    api.emitCustomEvent("travel:surface", surface);
    return surface;
  }

  // `radius` and `max` are the settings' unless given (the bank orb's list: every bank known, however far).
  function banks(player, around, { radius = settings.bankRadius, max = settings.maxBanks } = {}) {
    const surface = bankOrigin(player, around);
    around = surface.surface ?? around;
    const places = [];
    const seen = new Set();
    const mineChest = motherlode.bankChest(around);
    if (mineChest) {
      places.push(mineChest);
      seen.add([mineChest.x, mineChest.y, mineChest.z].join(","));
    }
    if (botWorld?.objectSearch && BankBooths) {
      const chests = bankChestIds();
      const ids = [...[...BankBooths.BANK_BOOTH_IDS].filter((id) => BankBooths.isUsableBankBooth(id)), ...chests];
      // About the player, and underground about the land above too (a ladder out of Draynor's sewers is by Draynor
      // Village's bank: only a chest down there, 100 tiles off, was offered). The bots' search goes by the location it's
      // given.
      const space = surface.surface ? null : Object.hasOwn(around, "area") ? around.area : player.getPrivateArea?.() ?? null;
      const centres = [{ getLocation: () => new Location(around.x, around.y, around.z), getPrivateArea: () => space }];
      if (around.y >= UNDERGROUND_Y) {
        const top = new Location(around.x, around.y - UNDERGROUND_Y, 0);
        centres.push({ getLocation: () => top, getPrivateArea: () => null });
      }
      for (const centre of centres) {
        for (let z = 0; z <= 3; z++) {
          for (const object of botWorld.objectSearch.findCandidatesByIds(centre, ids, { regionRadius: REGION_RADIUS, z }) ?? []) {
            // None in the Wilderness while it's kept out (the Mage Arena's chest).
            if (wild.out(object.getLocation(), player)) continue;
            const tile = tileOf(object.getLocation());
            const key = `${tile.x},${tile.y},${tile.z}`;
            if (seen.has(key)) continue;
            seen.add(key);
            places.push({ kind: "booth", id: object.getId(), ...tile });
          }
        }
      }
    }
    for (const spawn of NpcSpawnDefinition?.all?.() ?? []) {
      const definition = NpcDefinition.forId(spawn.getId());
      if (!(definition?.getActions?.() ?? []).some((action) => action?.toLowerCase() === "bank")) continue;
      const at = spawn.getPosition?.() ?? spawn.getLocation?.();
      if (!at || wild.out(at, player)) continue;
      places.push({ kind: "banker", npcId: spawn.getId(), ...tileOf(at) });
    }
    // How far: as the crow flies with the underground (y + 6400) reckoned from above, a floor up or down, and the way
    // in or out of the ground, counted.
    const reach = (place) => chebyshev(above(place), above(around)) + Math.abs(place.z - around.z) * FLOOR_TILES
      + (underground(place) !== underground(around) ? FLOOR_TILES : 0);
    // Grouped from a fixed order, never from where the player stands (his 11-13 bug: a bank's booths sit a few tiles
    // apart, so the nearest of them changed as he walked and with it the bank's key, and the window, finding its key
    // gone, fell back to the nearest bank). A group's key is its lowest tile's, the same from anywhere; it's still
    // walked to by the booth nearest the player, and the list is still nearest first.
    const order = (a, b) => a.z - b.z || a.x - b.x || a.y - b.y;
    const clusters = [];
    for (const place of [...places].sort(order)) {
      const cluster = clusters.find((each) => each.seed.z === place.z && chebyshev(each.seed, place) <= BANK_GROUP_TILES);
      if (cluster) cluster.places.push(place);
      else clusters.push({ seed: place, places: [place] });
    }
    const groups = clusters.map((cluster) => {
      const booths = cluster.places.filter((place) => place.kind === "booth");
      const bankers = cluster.places.filter((place) => place.kind === "banker");
      // A bank is walked to by a booth where it has one: bankers stand behind their counters.
      const anchor = [...(booths.length > 0 ? booths : bankers)].sort((a, b) => reach(a) - reach(b))[0];
      return {
        z: cluster.seed.z, at: { x: anchor.x, y: anchor.y, z: anchor.z }, seed: cluster.seed,
        distance: Math.min(...cluster.places.map(reach)), booths, bankers,
      };
    }).filter((group) => group.distance <= radius && !offLimits(group.at)).sort((a, b) => a.distance - b.distance);
    return groups.slice(0, max).map((group) => {
      const town = townNear(group.at);
      const floor = underground(group.at) !== underground(around) ? (underground(around) ? ", above ground" : ", underground")
        : group.z > around.z ? ", upstairs" : group.z < around.z ? ", downstairs" : "";
      const tiles = chebyshev(above(group.at), above(around));
      const way = direction(above(around), above(group.at));
      const where = `${way === "here" ? "here" : `${tiles} ${tiles === 1 ? "tile" : "tiles"} ${way}`}${floor}${surface.via ? `, via ${surface.via}` : ""}`;
      // Out of town, a bank chest says so (the Motherlode Mine's).
      const info = bankInfo(group, player, around);
      const name = info.name ?? (town ? `${town.name} bank` : group.booths.some((booth) => bankChestIds().includes(booth.id)) ? "Bank chest" : "Bank");
      return {
        key: `bank:${group.seed.x},${group.seed.y},${group.seed.z}`, label: `${name} (${where})`, name, where,
        at: group.at, distance: group.distance, booths: group.booths, bankers: group.bankers, via: surface.via, locked: info.reason,
      };
    });
  }

  /** The window's lists for where the player stands. */
  function scan(player) {
    const around = tileOf(player.getLocation());
    const kinds = survey(player, around, settings.scanRadius);
    const task = slayerTask(player);
    // In the player's own house, building: a row a space of the room they stand in.
    for (const row of builder.rows(player)) {
      const kind = builder.kind(row.hotspot.key, row.piece.key);
      if (kind) kinds.set(row.key, { kind: { ...kind, detail: `${spaceName(row.hotspot)}, Construction ${row.piece.level ?? 1}` }, targets: [] });
    }
    // By an altar in the player's house: a row a kind of bone carried, offered on it.
    for (const row of builder.altarRows(player)) {
      const kind = builder.altarKind(row.boneId);
      if (kind) kinds.set(row.key, { kind: { ...kind, detail: `${player.getInventory().getAmount(row.boneId)} carried, Prayer ${kind.level}` }, targets: [] });
    }
    // In Fossil Island's underwater drift net cavern (the player's own copy of it).
    if (DriftNets && driftAnchors(player).length) kinds.set("drift:nets", { kind: driftKind(), targets: [] });
    // On Fossil Island's herbiboar trails.
    if (Herbiboar?.hunts && inHerbiboarArea(around)) kinds.set("herbiboar:trails", { kind: herbiboarKind(), targets: [] });
    for (const prey of trackingStarts.keys()) {
      const targets = burrowsNear(player, prey, around, settings.scanRadius);
      if (targets.length) kinds.set(`track:${prey}`, { kind: trackingKind(prey), targets });
    }
    // On the player's boat with a raised wreck in a hook's reach: salvaging.
    const salvage = sailor.row(player);
    if (salvage) kinds.set("salvage:boat", { kind: { ...sailor.kind(), detail: salvage.detail }, targets: [] });
    const patches = farm.survey(player, around, settings.scanRadius);
    if (patches.length) {
      kinds.set("farm:patches", { kind: { ...farmKind(), detail: `${patches.length} ${patches.length === 1 ? "patch" : "patches"} here` }, targets: [] });
    }
    const veins = motherlode.veinsNear(player, around, settings.scanRadius);
    if (veins.length) kinds.set("mlm:veins", { kind: mlmKind(), targets: veins });
    const desk = farm.contractDesk(player, around, settings.scanRadius);
    if (desk) kinds.set("farm:contract", { kind: contractKind(desk), targets: [] });
    const bins = farm.bins.survey(player, around, settings.scanRadius);
    if (bins.length) kinds.set("farm:compost", { kind: { ...compostKind(), detail: `${bins.length} ${bins.length === 1 ? "bin" : "bins"} here` }, targets: [] });
    const spaces = birds.survey(player, around, settings.scanRadius);
    if (spaces.length) {
      kinds.set("birds:houses", { kind: { ...birdKind(), detail: `${spaces.length} ${spaces.length === 1 ? "space" : "spaces"} here` }, targets: [] });
    }
    const holes = crabs.survey(player, around, settings.scanRadius);
    if (holes.length) kinds.set("crabs:traps", { kind: { ...crabKind(), detail: `${holes.length} ${holes.length === 1 ? "hole" : "holes"} here` }, targets: [] });
    // A Hunter rumour, wherever its creature is: walked to and hunted (driver.js).
    const rumour = rumourOf(player);
    if (rumour) kinds.set("rumour:hunt", { kind: rumourKind(rumour), targets: [] });
    // The task, wherever its monsters are: walked to and fought (driver.js).
    if (task) kinds.set("slayer:task", { kind: { ...taskKind(), label: `Slayer task: ${task.name}`, detail: `${task.count} left` }, targets: [] });
    const rows = [...kinds.entries()].map(([key, { kind, targets }]) => {
      const reason = kind.unavailable(player);
      const many = targets.length === 1 ? "1 here" : `${targets.length} here`;
      const tasked = Boolean(kind.fight && task && targets.some((target) => target.npc && onTask(player, target.npc, true)));
      const detail = tasked ? `task, ${task.count} left` : kind.countless ? kind.detail : `${many}, ${kind.detail ?? `${kind.skill} ${kind.level}`}`;
      // A monster's NPC ids, for its drop table (loot.js).
      const npcIds = kind.fight ? [...new Set(targets.map((target) => target.npcId).filter(Number.isInteger))] : undefined;
      return { key, label: kind.label, detail, available: !reason, reason, skill: kind.skill, task: tasked, rank: kind.rank ?? 0, npcIds };
    // Skilling first, then Thieving, fighting last: the window ticks the first row it can, and a monster by a mine
    // isn't what the player came for.
    }).sort((a, b) => Number(b.available) - Number(a.available) || (SKILL_ORDER[a.skill] ?? 0) - (SKILL_ORDER[b.skill] ?? 0)
      || a.skill.localeCompare(b.skill) || a.rank - b.rank || a.label.localeCompare(b.label));
    // Standing in the Wilderness while it's kept out: the window says why there's nothing.
    return { rows, banks: banks(player, around), wilderness: wild.out(player.getLocation(), player) };
  }

  /** The targets of kind `key` within `radius` of `around`, nearest to the player first. */
  function targets(player, key, around, radius) {
    const entry = survey(player, around, radius).get(key);
    if (!entry) return [];
    const here = tileOf(player.getLocation());
    return entry.targets.sort((a, b) => chebyshev(a, here) - chebyshev(b, here));
  }

  /** A kind's details for the driver (what it produces, its skill, why it can't go on), or null. */
  function kindOf(player, key) {
    const [type, ...rest] = key.split(":");
    if (type === "mine") { const rock = rocks.get(rest.join(":")); return rock ? mineKind(player, rock) : null; }
    if (type === "star") return StarMining ? starKind() : null;
    if (type === "chop") { const tree = [...trees.values()].find((each) => each.name === rest.join(":")); return tree ? chopKind(tree) : null; }
    if (type === "fish" && Fishing) { const [option, tool] = rest; return Fishing.TOOLS[tool] ? fishKind(option, tool) : null; }
    if (type === "pick" && Pickpocket) { const target = Pickpocket.TARGETS.find((each) => each.key === rest.join(":")); return target ? pickKind(target) : null; }
    if (type === "steal") { const stall = stalls.get(rest.join(":")); return stall ? stallKind(rest.join(":"), stall) : null; }
    if (type === "slayer") return rest[0] === "task" ? taskKind() : masterKind(rest.slice(1).join(":"));
    if (type === "farm") {
      if (!farm.available()) return null;
      if (rest[0] === "contract") return contractKind(farm.contractDesk(player, tileOf(player.getLocation()), settings.scanRadius));
      return rest[0] === "compost" ? compostKind() : farmKind();
    }
    if (type === "birds") return birds.available() ? birdKind() : null;
    if (type === "crabs") return crabs.available() ? crabKind() : null;
    if (type === "mlm") return motherlode.available() ? mlmKind() : null;
    if (type === "gemcrab") return gemCrab.available() ? gemCrabKind() : null;
    if (type === "build") { const [hotspotKey, buildableKey] = rest; return builder.kind(hotspotKey, buildableKey); }
    if (type === "salvage") return sailor.available() ? sailor.kind() : null;
    if (type === "altar") return builder.altarKind(Number(rest[0]));
    if (type === "trap") {
      const [, npcId, ...name] = rest;
      const prey = trapped(Number(npcId));
      return prey ? trapKind(name.join(":"), prey) : null;
    }
    if (type === "aerial") return Hunting ? aerialKind() : null;
    if (type === "herbiboar") return Herbiboar?.hunts ? herbiboarKind() : null;
    if (type === "track") return trackingKind(rest[0]);
    if (type === "drift") return DriftNets ? driftKind() : null;
    if (type === "rumour" && Rumours) {
      if (rest[0] === "master") return rumourMasterKind(player, Number(rest[1]), rest.slice(2).join(":"));
      return rumourKind(rumourOf(player));
    }
    if (type === "falcon") { const [npcId, ...name] = rest; const quarry = falconryOf(Number(npcId)); return quarry ? falconKind(name.join(":"), quarry) : null; }
    if (type === "net") {
      // A butterfly or moth by its NPC id, an impling by its kind ("BABY"): the creature, wherever it has flown.
      const [which, ...name] = rest;
      const creature = /^\d+$/.test(which) ? netted(Number(which)) : Hunting?.data?.implings?.find((each) => each.key === which);
      return creature ? netKind(name.join(":"), creature) : null;
    }
    if (type === "run") { const course = coursesByKey.get(rest.join(":")); return course ? courseKind(course) : null; }
    if (type === "fight") { const [combat, slayer, ...name] = rest; return fightKind(name.join(":"), Number(combat), Number(slayer)); }
    return null;
  }

  /**
   * What a click is on (an object_option or npc_option message): the kind of the tree, rock, fishing spot, stall or
   * monster clicked, as { key, label, doing, at } (at: the tile it's on), or null. Read as the click comes in, while the
   * tree still stands. An object's click is the option it was clicked with (a rock's Mine, not its Prospect); an NPC's,
   * the kind its option is for (a fishing spot's Net or Bait).
   */
  function kindAt(player, packet) {
    const z = player.getLocation().getZ();
    let tile = null;
    let matches = null;
    if (packet?.type === "object_option" && Number.isInteger(packet.x) && Number.isInteger(packet.y)) {
      tile = { x: packet.x, y: packet.y, z };
      const options = ObjectDefinition.forPlayer(packet.id, player)?.getInteractions?.() ?? [];
      const option = packet.action ?? options[(packet.clickType ?? 1) - 1] ?? null;
      matches = (target) => target.kind === "object" && target.id === packet.id && target.x === packet.x && target.y === packet.y
        && (!option || !target.option || target.option.toLowerCase() === option.toLowerCase());
      // The Motherlode Mine's veins are its own (motherlode.js), not the survey's.
      if (motherlode.veinsNear(player, tile, 0).some(matches)) {
        const kind = mlmKind();
        return { key: "mlm:veins", label: kind.label, doing: kind.doing, at: tile };
      }
    } else if (packet?.type === "npc_option" && Number.isInteger(packet.index)) {
      const npc = World.getNpcs().get(packet.index);
      if (!npc) return null;
      tile = tileOf(npc.getLocation());
      matches = (target) => target.kind === "npc" && target.index === packet.index && target.clickType === packet.clickType;
    }
    if (!tile) return null;
    for (const [key, { kind, targets }] of survey(player, tile, 0)) {
      if (targets.some(matches)) return { key, label: kind.label, doing: kind.doing, at: tile };
    }
    return null;
  }

  /** Whether the player is still at it (their skill's session, or walking to the target). */
  const gathering = (player) => Boolean(Mining?.isMiningActive?.(player) || Woodcutting?.isWoodcuttingActive?.(player) || Fishing?.isFishingActive?.(player)
    || StarMining?.sessions?.has?.(player));

  /** Items a player's tools are (never banked or dropped): pickaxes, axes, fishing tools and bait. */
  const toolIds = new Set([
    ...(Mining?.PICKAXES ?? []).map((pickaxe) => pickaxe.id),
    ...(Woodcutting?.AXES ?? []).map((axe) => axe.id ?? axe.itemId).filter(Number.isInteger),
    ...Object.values(Fishing?.TOOLS ?? {}).flatMap((tool) => [...(tool.variants ?? []).flatMap((variant) => variant.ids), ...(tool.bait ?? [])]),
  ].filter(Number.isInteger));

  // ---- The world index's questions (atlas.js): what a thing anywhere in the world is, by the survey's own rules ----

  /** The methods declared by skill plugins, even if a matching location could not be resolved. */
  function worldKeys() {
    return [...new Set([
      ...[...rocks.keys()].map((name) => `mine:${name}`),
      ...[...trees.values()].map((tree) => `chop:${tree.name}`),
      ...[...stalls.keys()].map((name) => `steal:${name}`),
      ...(Pickpocket?.TARGETS ?? []).map((target) => `pick:${target.key}`),
      ...Courses.map((course) => `run:${course.key}`),
    ])];
  }

  function courseSites(id, at) {
    const options = ObjectDefinition.forId?.(id)?.getInteractions?.() ?? [];
    if (!options.some(Boolean)) return [];
    const sites = [];
    for (const { course, obstacle } of courseStartsById.get(id) ?? []) {
      if (!obstacleAt(obstacle, at)) continue;
      if (typeof obstacle.startsLap === "function" && !obstacle.startsLap({ pos: at, obj: { id, ...at } })) continue;
      const [x, y, z = at.z] = Array.isArray(obstacle.route) ? obstacle.route : [at.x, at.y, at.z];
      sites.push({ key: `run:${course.key}`, x, y, z, name: course.name });
    }
    return sites;
  }

  /** The kinds an object of the map is, wherever it stands (no player: its default form). */
  function worldKeysForObject(objectId) {
    const definition = ObjectDefinition.forId?.(objectId);
    const name = definition?.getName?.() ?? "";
    const options = (definition?.getInteractions?.() ?? []).filter(Boolean);
    const keys = [];
    if (birds.isSpace(objectId)) keys.push("birds:houses");
    if (crabs.isHole(objectId)) keys.push("crabs:traps");
    if (rocks.has(name) && options.includes("Mine")) keys.push(`mine:${name}`);
    const tree = trees.get(name);
    if (tree && options.some((option) => (tree.action ?? ["Chop down"]).includes(option))) keys.push(`chop:${tree.name}`);
    if (stalls.has(name) && options.some((option) => /^steal[- ]from$/i.test(option))) keys.push(`steal:${name}`);
    return keys;
  }

  /** The kinds an NPC spawn is: someone to pickpocket, a fishing spot's catches, a monster, a Slayer master, a creature
   *  to trap or net. */
  function worldKeysForSpawn(npcId) {
    const definition = NpcDefinition.forId(npcId);
    const name = definition?.getName?.();
    if (!name) return [];
    const actions = definition.getActions?.() ?? [];
    const keys = [];
    const target = Pickpocket?.targetFor?.(name, npcId);
    if (target && actions.includes(target.option ?? "Pickpocket")) keys.push(`pick:${target.key}`);
    if (Fishing && FISHING_SPOT_NAMES.includes(name)) {
      for (const { clickType, tool } of Fishing.spotTools(npcId, definition)) {
        const option = actions[clickType - 1];
        if (option && Fishing.TOOLS[tool]) keys.push(`fish:${option}:${tool}`);
      }
    }
    if (actions[2] === "Assignment") keys.push(`slayer:master:${name}`);
    const prey = trapped(npcId);
    if (prey) keys.push(`trap:${prey.trap}:${prey.npc}:${name}`);
    const creature = actions.includes("Catch") ? netted(npcId) : null;
    if (creature) keys.push(`net:${creature.key ?? creature.npc}:${name}`);
    if (Hunting && actions.includes("Catch") && npcId === core.NpcIdentifiers?.FISHING_SPOT_12) keys.push("aerial:molch");
    const quarry = actions.includes("Catch") ? falconryOf(npcId) : null;
    if (quarry) keys.push(`falcon:${quarry.npc}:${name}`);
    const master = Rumours?.masters?.().findIndex(([id]) => id === npcId) ?? -1;
    if (master >= 0) keys.push(`rumour:master:${master}:${name}`);
    if (name === "Guildmaster Jane" && farm.available()) keys.push("farm:contract");
    if (actions.includes("Attack") && (definition.getCombatLevel?.() ?? 0) > 0 && !isBoss(npcId)) {
      keys.push(`fight:${definition.getCombatLevel()}:${definition.getSlayerLevel?.() ?? 0}:${name}`);
    }
    return keys;
  }

  function worldSites() {
    return [
      ...motherlode.worldSites(), ...farm.worldSites(),
      ...gemCrab.worldSites(),
      ...(Herbiboar?.data?.starts ?? []).map(([x, y]) => ({ key: "herbiboar:trails", x, y, z: 0, name: "Fossil Island" })),
      ...[...trackingStarts.keys()].flatMap((prey) => trackingPlaces(prey).map((tile) => ({ ...tile, key: `track:${prey}` }))),
    ];
  }

  function contextMethods(player) {
    const methods = builder.worldKeys().map((key) => ({ key, where: "Player-owned house" }));
    if (DriftNets) methods.push({ key: "drift:nets", where: "Fossil Island drift net cavern" });
    if (sailor.available()) methods.push({ key: "salvage:boat", where: "Your ship", reason: sailor.row(player) ? null : "Raise a wreck within reach of your ship's hook" });
    if (Rumours) methods.push({ key: "rumour:hunt", where: "Your rumour's hunting grounds" });
    if (StarMining) {
      const star = Stars?.world?.star;
      const active = star && !star.gone && Number.isInteger(star.x) && Number.isInteger(star.y);
      methods.push(active ? { key: "star:crashed", at: { x: star.x, y: star.y, z: star.z ?? 0 }, where: star.site?.name }
        : { key: "star:crashed", where: "Current star landing site", reason: "No active shooting star" });
    }
    return methods;
  }

  /** The tools a kind needs, best first, each a choice of items with the level it asks: a pickaxe, an axe, a fishing
   *  tool and its bait. Empty for kinds that need none of their own. */
  function toolNeeds(key) {
    const [type, ...rest] = key.split(":");
    const named = (ids) => itemName(ids[0] ?? -1).toLowerCase();
    const tool = (label, ids, consumed = false) => ({ label, items: ids.filter(Number.isInteger).map((id) => ({ id, level: 1 })), consumed });
    if (["mine", "mlm", "star"].includes(type) && Mining) {
      const items = [...(Mining.PICKAXES_DESC ?? Mining.PICKAXES)].map((each) => ({ id: each.id, level: each.requiredLevel ?? 1, skill: "Mining" }));
      return [{ label: "a pickaxe", items }];
    }
    if (type === "chop" && Woodcutting) {
      const items = [...(Woodcutting.AXES_BEST_FIRST ?? Woodcutting.AXES)].map((each) => ({ id: each.id ?? each.itemId, level: each.requiredLevel ?? 1, skill: "Woodcutting" }))
        .filter((each) => Number.isInteger(each.id));
      return [{ label: "an axe", items }];
    }
    if (type === "fish" && Fishing) {
      const tool = Fishing.TOOLS[rest[1]];
      if (!tool) return [];
      const items = (tool.variants ?? [{ ids: [tool.id], level: 1 }]).flatMap((variant) => variant.ids.map((id) => ({ id, level: variant.level ?? 1, skill: "Fishing" })));
      const needs = [{ label: `a ${named([tool.id])}`, items: items.length ? items : [{ id: tool.id, level: 1, skill: "Fishing" }] }];
      if (tool.bait?.length) needs.push({ label: named(tool.bait), items: tool.bait.map((id) => ({ id, level: 1 })), consumed: true });
      return needs;
    }
    if (type === "track") return [tool("a noose wand", [I().NOOSE_WAND])];
    if (type === "trap") {
      const trap = Hunting?.data?.traps?.[rest[0]];
      if (!trap) return [];
      if (trap.item) return [tool(named([trap.item]), [trap.item], true)];
      if (trap.tree) return [tool("a rope", [I().ROPE], true), tool("a small fishing net", [I().SMALL_FISHING_NET], true)];
      if (trap.logs) return [tool("a knife", [I().KNIFE]), tool("logs", LOG_IDS(), true),
        ...(rest[0] === "pit" ? [tool("a teasing stick", TEASERS())] : [])];
    }
    return [];
  }

  // Local patch state is checked by the runner after arrival. Its supplies need to stay in the pack.
  const localSurvey = (key) => /^(farm:(patches|compost|contract)|birds:houses|crabs:traps)$/.test(key);
  const keepSupplies = (key) => localSurvey(key) || /^(trap|track|net|aerial|falcon|rumour|herbiboar):/.test(key);

  return {
    worldKeys, worldKeysForObject, worldKeysForSpawn, worldSites, courseSites, combatKit, isCourseStart: (id) => courseStartsById.has(id),
    contextMethods, localSurvey, keepSupplies, toolNeeds, bankObjectIds, bankOrigin, bankInfo, isBanker, BANK_GROUP_TILES,
    rumourOf, trackingPlaces,
    slayerLocationStatus: (player) => slayerLocations.status(slayerTask(player)),
    scan, targets, kindOf, kindAt, gathering, toolIds, banks, boothsNear, townNear, townNearest, slayerTask, onTask, onTaskId, taskSpawn, taskTarget, taskTargets, isBoss, fightKey: (definition) =>
      `fight:${definition.getCombatLevel()}:${definition.getSlayerLevel?.() ?? 0}:${definition.getName()}`,
    kinds: () => [Mining && "rocks", StarMining && "shooting stars", motherlode.loaded() && "pay-dirt veins", Woodcutting && "trees", Fishing && "fishing spots", Stalls && "stalls", Pickpocket && "people to pickpocket", "monsters to fight", Courses.length && "agility courses", Hunting && "creatures to net", farm.loaded() && "farming patches", farm.loaded() && "compost bins", birds.loaded() && "bird houses", crabs.loaded() && "crab traps", gemCrab.available() && "the Gemstone Crab", builder.available() && "furniture to build", sailor.available() && "shipwrecks to salvage"].filter(Boolean),
    seams: { mining: Boolean(Mining), stars: Boolean(StarMining?.sessions instanceof Map && typeof StarMining.levelRequired === "function"), woodcutting: Boolean(Woodcutting), fishing: Boolean(Fishing), thieving: Boolean(Pickpocket && Stalls), agility: Courses.length > 0 && Boolean(ObstacleRunner), hunter: Boolean(Hunting), banks: Boolean(BankBooths) },
    hasBankIndex: () => Boolean(botWorld?.objectSearch),
    // Seams known only once the server is up (Farming's tables).
    contractDesk: (player, around) => farm.contractDesk(player, around, settings.scanRadius),
    lateSeams: () => ({ ...farm.seams(), ...birds.seams(), ...crabs.seams(), ...motherlode.seams(), ...builder.seams(), ...sailor.seams() }),
    builder,
  };
}

/**
 * Server custom (kofi, 2026-11-24): places auto-skill never uses. The Cooking Guild (its door wants a chef's hat and
 * 32 Cooking, and the walk couldn't get through it): its ranges and its bank are left out (make.js stations, atlas
 * places, banks).
 */
const OFF_LIMITS = [{ name: "Cooking Guild", minX: 3137, maxX: 3148, minY: 3440, maxY: 3453 }];
function offLimits(tile) {
  const x = tile?.x, y = tile?.y;
  return Number.isFinite(x) && Number.isFinite(y) && OFF_LIMITS.some((box) => x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY);
}

module.exports = { createScanner, chebyshev, tileOf, direction, above, underground, offLimits };
