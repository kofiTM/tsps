"use strict";
// Forestry's events (tsps's minigames/forestry, read through each event's own exports): what a woodcutter on auto-skill
// does when one comes up by their tree. Events come only to woodcutters carrying (or wearing) a forestry kit, and an
// event is only for those chopping near its tree as it came (its participants). Each next click is one the player
// could make from what the game shows them:
//
//   Rising Roots       the anima-infused root chopped first, else the nearest root, till the roots sink;
//   the beehive        the logs carried put in the unfinished bee box (Build, All), chopping on for more;
//   entlings           each entling pruned as it calls for (Prune-top, -back or -sides) till it's trimmed;
//   flowering bushes   a bush in flower found by tending them in turn (the others say they aren't), its pollen
//                      taken to the other flowering one and back, till the pair closes;
//   the leprechaun     each End of Rainbow stood in for his luck, chopping on in between;
//   pheasants          an egg taken from a nest no pheasant is on or flying to, and given to the Freaky Forester;
//   poachers           the oldest fox trap disarmed, then the next;
//   the ritual         the odd circle (its colour and its shape both unlike the others') stood on till the step closes;
//   the sapling        mulch of three ingredients made and fed to it, its recipe worked out from how it takes each
//                      feed (the hitsplat, and the hints it gives), as a player works it out.
//
// Which bushes flower and the sapling's recipe tsps shows no one: those are found by trying, as a player does.
const path = require("node:path");

const pluginFile = (...parts) => require(path.join(__dirname, "..", "..", ...parts));

// An event this close to the player is theirs to see to.
const EVENT_TILES = 16;
// A click on one thing that came to nothing this often: it's let be for the rest of the event.
const MISSES = 3;
// What a sapling feed can score: 10, and 30 a right slot, 10 a right ingredient in the wrong one.
const PERCENTS = [10, 20, 30, 40, 50, 60, 70, 100];
// The beehive: logs put in once there are this many (a box takes five a player).
const HIVE_LOGS = 5;

function createForestry({ core }) {
  let modules;
  const load = () => {
    if (modules === undefined) {
      try {
        const unit = (name) => pluginFile("minigames", "forestry", `${name}.Forestry`);
        modules = {
          Common: unit("Common"), Spawns: unit("Spawns"), Roots: unit("Roots"), Sapling: unit("Sapling"), Beehive: unit("Beehive"),
          Entlings: unit("Entlings"), Flowering: unit("Flowering"), Leprechaun: unit("Leprechaun"), Pheasant: unit("Pheasant"),
          Poachers: unit("Poachers"), Ritual: unit("Ritual"),
        };
      } catch (error) {
        console.warn(`[tsps-autoskill] no forestry: ${error?.message ?? error}`);
        modules = null;
      }
    }
    return modules;
  };
  const data = () => load()?.Common?.data ?? null;

  const tile = (location) => ({ x: location.getX(), y: location.getY(), z: location.getZ() });
  const far = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const here = (player) => tile(player.getLocation());
  const nearest = (player, list, at) => [...list].sort((a, b) => far(at(a), here(player)) - far(at(b), here(player)))[0] ?? null;
  const stunned = (player) => Boolean(player.getTimers?.()?.has?.(core.TimerKey?.STUN));
  const free = (player) => player.getInventory().getFreeSlots();
  const holds = (player, id) => player.getInventory().getAmount(id);

  /** A click on an NPC's option, by the option's name, or null when it hasn't one. */
  const npcClick = (player, npc, option) => {
    const actions = (npc.getCurrentDefinition?.(player) ?? core.NpcDefinition?.forId?.(npc.getId()))?.getActions?.() ?? [];
    const clickType = actions.findIndex((action) => action === option) + 1;
    return clickType > 0 ? { type: "npc_option", index: npc.getIndex(), clickType } : null;
  };
  const objectClick = (object, option) => {
    const at = object.getLocation();
    return { type: "object_option", id: object.getId(), x: at.getX(), y: at.getY(), action: option };
  };
  const missed = (memory, key) => (memory.misses?.get(key) ?? 0) >= MISSES;

  /** The event by the player with them among its participants (one this plugin knows), or null. */
  function eventFor(player) {
    const units = load();
    if (!units) return null;
    const at = here(player);
    for (const event of units.Spawns.active) {
      if (!event?.kind || event.over || !HANDLERS[event.kind] || !event.participants?.has?.(player)) continue;
      const where = event.location;
      if (where && where.getZ() === at.z && far(tile(where), at) <= EVENT_TILES) return event;
    }
    return null;
  }

  /** Whether `event` is still on (its own unit's set still has it, or the spawns' table). */
  const live = (event) => !event.over && load()?.Spawns.active.has(event);

  // ---- Each event's next click: { label, click | walk | wait, ticks, until, after, key, worked }, or null (chop on) ----

  // Rising Roots: the anima root first (more bark), else the nearest; one sinking only when nothing else stands.
  function roots(player, event, memory) {
    const { Roots } = load();
    const all = [...event.roots].filter((root) => !missed(memory, root));
    const standing = all.filter((root) => !root.sinking);
    const choice = standing.length ? standing : all;
    if (!choice.length) return null;
    const best = choice.find((root) => root.kind === "anima") ?? nearest(player, choice, (root) => tile(root.object.getLocation()));
    const session = Roots.sessions.get(player);
    if (session && event.roots.has(session.root) && (session.root === best || (session.root.kind === best.kind && !session.root.sinking))) {
      return { label: "Chopping the rising roots.", wait: 2 };
    }
    return {
      label: "Chopping the rising roots.", click: objectClick(best.object, "Chop down"), ticks: 8,
      until: () => Roots.sessions.get(player)?.root === best, key: best, worked: () => Roots.sessions.get(player)?.root === best,
    };
  }

  // The beehive: the logs carried into the unfinished box, once there are enough of them.
  function beehive(player, event, memory) {
    const { Beehive } = load();
    const box = event.box;
    if (!box || box.done || missed(memory, box)) return null;
    if (Beehive.sessions.get(player)?.box === box) return { label: "Building the beehive.", wait: 2 };
    const tiers = data().beehive.tiers;
    const logs = ["normal", "oak", "better"].flatMap((tier) => tiers[tier].logs).reduce((sum, id) => sum + holds(player, id), 0);
    const wanted = Math.max(1, Math.min(HIVE_LOGS, (event.needed ?? HIVE_LOGS) - (box.logs ?? 0)));
    if (logs < wanted) return null;
    const click = npcClick(player, box.npc, "Build");
    if (!click) return null;
    return {
      label: "Building the beehive.", click, menu: true, ticks: 10,
      until: () => Beehive.sessions.get(player)?.box === box, key: box, worked: () => Beehive.sessions.get(player)?.box === box,
    };
  }

  // Entlings: the nearest still calling, pruned where it asks (its call says where; a cut there that's done stuns).
  function entlings(player, event, memory) {
    if (stunned(player)) return { label: "Pruning the entlings.", wait: 1 };
    const wanting = event.entlings.filter((entling) => !entling.pruned && !missed(memory, entling)
      && Object.values(entling.needs).some((left) => left > 0));
    const entling = nearest(player, wanting, (each) => tile(each.npc.getLocation()));
    if (!entling) return null;
    const area = Object.entries(entling.needs).filter(([, left]) => left > 0).sort((a, b) => b[1] - a[1])[0][0];
    const click = npcClick(player, entling.npc, `Prune-${area}`);
    if (!click) return null;
    const before = entling.needs[area];
    return {
      label: "Pruning the entlings.", click, ticks: 6, until: () => entling.needs[area] < before,
      key: entling, worked: () => entling.needs[area] < before || entling.pruned,
    };
  }

  // Flowering bushes: tsps keeps which two flower to itself. Tended in turn: one not in flower says so (a message box),
  // one in flower gives pollen, and pollen goes on the other one flowering (and comes back from it).
  function flowering(player, event, memory) {
    const { Flowering } = load();
    const pollenId = data().flowering.pollen;
    if (memory.pair !== event.pair) {
      // A pair closed (its bushes' sound) and the next opened: tried afresh.
      memory.pair = event.pair;
      memory.notOpen = new Set();
      memory.open = new Set();
    }
    if (!event.pair) return null;
    const held = holds(player, pollenId) > 0 ? Flowering.pollen.get(player) : null;
    const from = held?.event === event ? held.from : null;
    if (!held && free(player) <= 0) return null;
    const bushes = event.bushes.filter((bush) => !bush.fruited && bush !== from && !memory.notOpen.has(bush));
    const known = bushes.filter((bush) => memory.open.has(bush));
    const bush = nearest(player, known.length ? known : bushes, (each) => tile(each.npc.getLocation()));
    if (!bush) return null;
    const click = npcClick(player, bush.npc, "Tend-to");
    if (!click) return null;
    const had = { held, from };
    const changed = () => {
      const now = holds(player, pollenId) > 0 ? Flowering.pollen.get(player) : null;
      return Boolean(now) !== Boolean(had.held) || (now && now.from !== had.from);
    };
    return {
      label: "Tending the flowering bushes.", click, ticks: 12,
      until: (_, { dialogue }) => dialogue || changed(),
      after: (_, { dialogue }) => {
        if (changed()) memory.open.add(bush);
        else if (dialogue) memory.notOpen.add(bush);
      },
    };
  }

  // The leprechaun: each rainbow stood in, once, while it's there.
  function leprechaun(player, event, memory) {
    const fade = data().leprechaun.rainbowFade;
    const bow = event.rainbows.find((each) => !each.stood.has(player) && event.elapsed - each.bornAt < fade && !missed(memory, each));
    if (!bow) return null;
    return {
      label: "Standing in the rainbow.", walk: tile(bow.at), key: bow, worked: () => bow.stood.has(player) || player.getLocation().equals(bow.at),
    };
  }

  // Pheasants: an egg from a nest that's empty with no pheasant on its way, then to the Freaky Forester.
  function pheasant(player, event, memory) {
    if (stunned(player)) return { label: "Taking pheasant eggs.", wait: 1 };
    const egg = data().pheasant.items.egg;
    if (holds(player, egg) > 0) {
      if (!event.eggTakers?.has?.(player) || missed(memory, event.forester)) return null;
      const click = npcClick(player, event.forester, "Talk-to");
      if (!click) return null;
      return {
        label: "Giving the forester a pheasant egg.", click, ticks: 10, until: () => holds(player, egg) === 0,
        key: event.forester, worked: () => holds(player, egg) === 0,
      };
    }
    if (free(player) <= 0) return null;
    const nest = nearest(player, event.nests.filter((each) => !each.occupied && !each.incoming && !missed(memory, each)), (each) => tile(each.at));
    if (!nest) return { label: "Taking pheasant eggs.", wait: 1 };
    return {
      label: "Taking pheasant eggs.", click: objectClick(nest.object, "Retrieve-egg"), ticks: 8, until: () => holds(player, egg) > 0,
      key: nest, worked: () => holds(player, egg) > 0 || stunned(player),
    };
  }

  // Poachers: the oldest trap (the fox goes for it) disarmed, then the next.
  function poachers(player, event, memory) {
    const { Poachers } = load();
    const session = Poachers.sessions.get(player);
    if (session && event.traps.has(session.trap)) return { label: "Disarming the poachers' traps.", wait: 1 };
    const trap = [...event.traps].find((each) => !each.disarming && !missed(memory, each));
    if (!trap) return null;
    const click = npcClick(player, trap.npc, "Disarm");
    if (!click) return null;
    return {
      label: "Disarming the poachers' traps.", click, ticks: 8, until: () => Poachers.sessions.get(player)?.trap === trap,
      key: trap, worked: () => Poachers.sessions.get(player)?.trap === trap || !event.traps.has(trap),
    };
  }

  // The ritual: the circle odd in both colour and shape, stood on till the step closes.
  function ritual(player, event, memory) {
    const circles = event.circles ?? [];
    const unique = (field) => (circle) => circles.filter((other) => other[field] === circle[field]).length === 1;
    const odd = circles.find((circle) => unique("colour")(circle) && unique("shape")(circle));
    if (!odd) return { label: "Waiting for the ritual's circles.", wait: 1 };
    if (player.getLocation().equals(odd.at)) return { label: "Standing in the ritual's circle.", wait: 1 };
    if (missed(memory, odd)) return { label: "Waiting for the ritual's circles.", wait: 1 };
    return { label: "Standing in the ritual's circle.", walk: tile(odd.at), key: odd, worked: () => player.getLocation().equals(odd.at) };
  }

  // The sapling: its recipe (three ingredients, in order) worked out from each feed's score and hints.
  function sapling(player, event, memory) {
    const { Sapling } = load();
    const ingredients = data().sapling.ingredients.length;
    if (!memory.candidates) {
      memory.candidates = [];
      for (let a = 0; a < ingredients; a++) for (let b = 0; b < ingredients; b++) for (let c = 0; c < ingredients; c++) memory.candidates.push([a, b, c]);
    }
    const stage = mulchStage(player);
    // The mulch made so far, as the player made it (unknown when it isn't what the pack holds: then it's fed, unlearnt).
    const made = player.getAttribute(Sapling.MULCH_ATTRIBUTE);
    const mulch = stage === 0 ? [] : Array.isArray(made) && made.length === stage ? made : null;
    if (stage === 3) {
      if (missed(memory, event.loc)) return null;
      const progress = event.progress;
      const hinted = new Set(event.feedback?.get(player)?.hinted ?? []);
      return {
        label: "Feeding the struggling sapling.", click: objectClick(event.loc, "Add-mulch"), ticks: 8, until: () => mulchStage(player) === 0,
        key: event.loc, worked: () => mulchStage(player) === 0,
        after: () => {
          if (mulchStage(player) !== 0) return;
          const heal = event.progress - progress;
          const percent = PERCENTS.find((each) => Math.round(0.6 * each) === heal);
          const right = [...(event.feedback?.get(player)?.hinted ?? [])].filter((slot) => !hinted.has(slot));
          // The heal is capped where the sapling's saved; any other heal is this feed's score.
          if (percent === undefined || !mulch) return;
          memory.candidates = memory.candidates.filter((recipe) => Sapling.nutrition(recipe, mulch) === percent
            && right.every((slot) => recipe[slot] === mulch[slot]));
        },
      };
    }
    if (stage === 0 && free(player) <= 0) return null;
    // The next ingredient: the first recipe still possible that the mulch so far fits (else any).
    const fits = (mulch && memory.candidates.find((recipe) => mulch.every((index, slot) => recipe[slot] === index))) ?? memory.candidates[0] ?? [0, 0, 0];
    const pile = event.piles.find((each) => each.index === fits[stage]);
    if (!pile || missed(memory, pile)) return null;
    return {
      label: "Making mulch for the struggling sapling.", click: objectClick(pile.object, "Collect"), ticks: 8, until: () => mulchStage(player) > stage,
      key: pile, worked: () => mulchStage(player) > stage,
    };
  }
  function mulchStage(player) {
    const [one, two, three] = data().items.mulch;
    if (holds(player, three) > 0) return 3;
    if (holds(player, two) > 0) return 2;
    return holds(player, one) > 0 ? 1 : 0;
  }

  const HANDLERS = { roots, beehive, entlings, flowering, leprechaun, pheasant, poachers, ritual, sapling };

  /** The event's next click for the player, or null when it has nothing for them now (they chop on). */
  function next(player, event, memory) {
    if (!live(event)) return null;
    try {
      return HANDLERS[event.kind]?.(player, event, memory) ?? null;
    } catch (error) {
      console.warn(`[tsps-autoskill] forestry ${event.kind}: ${error?.stack ?? error}`);
      return null;
    }
  }

  /** A click that came to nothing, counted against what it was on. */
  function miss(memory, key) {
    memory.misses ??= new Map();
    memory.misses.set(key, (memory.misses.get(key) ?? 0) + 1);
  }

  return {
    loaded: () => Boolean(load()?.Spawns?.active),
    eventFor,
    next,
    miss,
    live,
  };
}

module.exports = { createForestry };
