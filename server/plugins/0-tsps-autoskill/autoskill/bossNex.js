"use strict";
// Server custom (kofi, 2026-11-28): Auto-bossing's first run, Nex. Started in her lobby, it gets the player a bot
// team, takes them into a private fight, fights her for them as her bots fight, and takes them home when their
// Saradomin brews run out.
//
// Kofi, 00:28: "getting auto bossing working for just getting to nex and starting it, nex groups are formed in grouping
// system, you write /lft and then 1-4 bots join you. the auto skill is gonna have to do this to begin with, make sure
// there is a warning that the auto skill has to be started in the nex lobby. have the bots join and have the player
// enter a private instance, paying the 200k fee". 00:52: "dont worry about banking for now, just enter and kill the boss
// as the boss bots do and wait until out of brews and tele home and stop the auto boss".
//
// The way in, with the player's own clicks and their own line of chat (core.dispatchClientMessages, as Auto-skill's
// runs are made):
//   1. Refused anywhere but Nex's lobby (the Ancient Prison's safe room: the bank and the Ancient Barrier), and said
//      so. It does not travel there yet.
//   2. Into Nex's Grouping channel (Osrs Nex Cc) and "/lft <n>" said in it (bosses/nex/GroupFinder.Nex): that many
//      bots answer, log in at the lobby and walk to the barrier. The teams are the group finder's: 4, 2 or 1.
//   3. The team waited for at the barrier.
//   4. Pass (private) on the Ancient Barrier, "Start a private fight", past the warning, "Yes.": the barrier takes its
//      fee from the pack and the team goes in with the player (bosses/nex/Instance.Nex, Bots.Nex). No bank step: the
//      fee has to be carried. It is whatever the barrier charges (`instance.cost` in bosses/data/nex.json: 100,000
//      on 28 Nov, the Wiki's price).
// The fight: a seat (bossNexSeat.js), one of the Nex bots' own teammates driving the player's character with their own
// gear and supplies, ticked here kill after kill. With no Saradomin brew left the player is teleported home (::home's
// teleport to the world's spawn) and Auto-bossing stops. A click of theirs on the world stops it at any point, as it
// stops a walk of Auto-skill's: in the fight that leaves them fighting by hand.
//
// Players only. Nothing of Auto-skill's own is read or changed, and nothing of Nex's is changed: her data, her group
// finder's waiting teams, her instances and her bots' class are only read, and looked up when first needed (her plugin
// loads after this one).

const fs = require("node:fs");
const path = require("node:path");
const { createSeatClass, missing, BREW } = require("./bossNexSeat");

const PREFIX = "[tsps-autoskill]";
const BOSS_KEY = "nex";
// Nex's Grouping channel (plugins/interface/data/grouping-bosses.json), where "/lft" is said.
const CHANNEL = "osrs nex cc";
const CHANNEL_NAME = "Osrs Nex Cc";
// Ticks: the /lft to be heard; the team to answer and reach the barrier; the walk to the barrier and its first
// question; the way in after "Start a private fight".
const ASK_TICKS = 8;
const TEAM_TICKS = 120;
const BARRIER_TICKS = 40;
const ENTER_TICKS = 30;
// What's sent for a player runs on their next turn: this long before the same box is answered again.
const ANSWER_TICKS = 2;
// Inside: the bots' team is made as its owner enters; this long without one, the seat fights with a team of none.
const TEAM_WAIT_TICKS = 10;
// The teleport home: asked for every few ticks while the game refuses it (held in an ice prison, say), this many times
// before the altar's way out of the fight and as many again from outside it; one cast is given this long to land.
const TELEPORT_RETRY_TICKS = 3;
const TELEPORT_TRIES = 6;
const TELEPORT_TICKS = 10;
// Home is the world's spawn, give or take this many tiles.
const HOME_TILES = 8;
// The seat's faults in a row before the run gives the fight back.
const FAULTS = 3;
// The inventory's widget, as the client names it in a click on an item there (driver.js INVENTORY_WIDGET).
const INVENTORY_WIDGET = 3214;
// The Ancient Barrier's second option, Pass (private) (bosses/nex/Chamber.Nex).
const PASS_PRIVATE = 2;
const WARNING_COLOUR = "ff7a5c";
const NOT_HERE = "Auto-bossing has to be started in the Nex lobby: the bank room by the Ancient Barrier, in the Ancient Prison. It doesn't take you there yet.";

/** Nex's own parts, read only: { data, Finder, Instance, Bots }, or null while her plugin isn't there. */
let found = null;
function nexParts() {
  if (found) return found;
  const dir = path.join(__dirname, "..", "..", "bosses", "nex");
  const data = require(path.join(dir, "Common.Nex")).data;
  if (!data?.prison?.safeRoom || !data?.chamber?.barrierTile || !data?.objects) return null;
  const Finder = require(path.join(dir, "GroupFinder.Nex"));
  const Instance = require(path.join(dir, "Instance.Nex"));
  if (!(Finder?.finders instanceof Map) || typeof Instance?.instanceOf !== "function") return null;
  let Bots = null;
  try { Bots = require(path.join(dir, "Bots.Nex")); } catch { Bots = null; }
  found = { data, Finder, Instance, Bots };
  return found;
}

/**
 * `api`, `core`: the plugin's. `isReal(player)`: a person, not a bot. `skilling(player)`: Auto-skill has them on a run
 * or a walk; `stopSkilling(player)` ends it. `say(text)`: a line in the server log. `nex`: her parts (nexParts), given
 * by a test.
 */
function createBossNex({ api, core, isReal = (player) => player?.isPlayerBot?.() !== true, skilling = () => false, stopSkilling = () => {}, say = () => {}, nex: lookup = nexParts }) {
  const { World, MultiChatboxPrompt } = core;
  const COINS = core.ItemIdentifiers?.COINS ?? 995;
  /** Player -> their way in: { player, size, stopped, entered, startedAt }. */
  const jobs = new Map();
  /** Player -> their fight: { player, instance, seat, size, enteredAt, leaving, faults, died }. */
  const fights = new Map();
  /** The packets sent for a player here: every other click on the world is their own. */
  const mine = new WeakSet();
  const waiters = [];
  let ticking = false;
  let told = false;
  let Seat;

  const cycle = () => World.getProcessCycle();
  const said = (amount) => Number(amount).toLocaleString("en-US");
  const nameOf = (player) => player.getUsername?.() ?? "?";
  const message = (player, text) => player.getPacketSender().sendMessage(text);
  const tileOf = (location) => ({ x: location.getX(), y: location.getY(), z: location.getZ() });
  const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const plain = (text) => String(text ?? "").replace(/<br>/gi, " ").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
  const parts = () => {
    try {
      return lookup();
    } catch (error) {
      if (!told) console.warn(`${PREFIX} auto-bossing can't read Nex: ${error?.message ?? error}`);
      told = true;
      return null;
    }
  };
  /** A line in the Nex bots' own log (logs/nex-bots.log), where a fight can be followed from outside the game. */
  const botLog = (text) => {
    if (process.env.NEX_BOTS_LOG === "0") return;
    fs.appendFile(path.join(process.cwd(), "logs", "nex-bots.log"), `${new Date().toISOString().slice(11, 19)} ${text}\n`, () => {});
  };

  // ------------------------------------------------------------------ its own tick

  function tick() {
    const now = cycle();
    for (let index = waiters.length - 1; index >= 0; index--) {
      if (waiters[index].at > now) continue;
      const [waiter] = waiters.splice(index, 1);
      waiter.resolve();
    }
    for (const fight of [...fights.values()]) {
      try {
        fightTick(fight);
        fight.faults = 0;
      } catch (error) {
        console.warn(`${PREFIX} auto-bossing (Nex) fight tick failed for ${nameOf(fight.player)}: ${error?.stack ?? error}`);
        if (++fight.faults >= FAULTS) endFight(fight, "<col=ff0000>Auto-bossing has stopped on a fault. You're still in the fight with Nex!</col>");
      }
    }
  }
  /**
   * Its task, put on with the first run, so before any fight that run leads to opens its own: a seat takes its turn
   * ahead of her, as her bots do. A fault here can't reach Auto-skill's own tick.
   */
  function startTicking() {
    if (ticking) return;
    ticking = true;
    core.TaskManager.submit(new (class extends core.Task {
      constructor() {
        super(1, "tsps-autoboss-nex", false);
      }
      execute() {
        try {
          tick();
        } catch (error) {
          console.warn(`${PREFIX} auto-bossing (Nex) tick failed: ${error?.stack ?? error}`);
        }
      }
    })());
  }
  const sleep = (ticks) => new Promise((resolve) => waiters.push({ at: cycle() + Math.max(1, ticks), resolve }));

  // ------------------------------------------------------------------ what it reads

  const has = (boss) => (boss?.key ?? String(boss?.name ?? "").toLowerCase()) === BOSS_KEY;
  const feeOf = (nex) => Math.max(0, Math.trunc(Number(nex.data.instance?.cost) || 0));
  const carried = (player) => player.getInventory().getAmount(COINS);

  /** In Nex's lobby: the Ancient Prison's safe room, on the real map. */
  function inLobby(player) {
    const room = parts()?.data.prison.safeRoom;
    if (!room || player.getPrivateArea?.()) return false;
    const at = tileOf(player.getLocation());
    return at.x >= room.minX && at.x <= room.maxX && at.y >= room.minY && at.y <= room.maxY && at.z === (room.z ?? 0);
  }

  function hardTier(player) {
    const request = { player, tier: "Hard", unlocked: null };
    api.emitCustomEvent("combat-achievements:tier", request);
    return request.unlocked !== false;
  }

  /** A Saradomin brew in the pack: what the fight runs on, and runs out of. */
  function hasBrews(player) {
    return player.getInventory().getItems().some((item) => {
      const id = item?.getId?.();
      if (!(id > 0) || !(item.getAmount?.() > 0)) return false;
      const definition = core.ItemDefinition.forId(id);
      return definition?.isNoted?.() !== true && BREW.test(String(definition?.getName?.() ?? ""));
    });
  }

  /** The seat's class (bossNexSeat.js), made once from her bots' own; null when their code has changed under it. */
  function seatClass() {
    if (Seat !== undefined) return Seat;
    const nex = parts();
    const NexBot = nex?.Bots?.NexBot;
    const gone = NexBot ? missing(NexBot) : ["NexBot"];
    if (gone.length) {
      console.warn(`${PREFIX} auto-bossing can't fight Nex: Bots.Nex no longer has ${gone.join(", ")}`);
      Seat = null;
    } else {
      Seat = createSeatClass({ NexBot, core, data: nex.data, note: botLog });
    }
    return Seat;
  }

  function inChannel(player) {
    const request = { player };
    api.emitCustomEvent("friends-chat:channel", request);
    return request.channel?.key === core.DisplayNames.key(CHANNEL);
  }

  /** The team sizes Nex's group finder takes, biggest first: [4, 2, 1]. */
  function sizesOf() {
    const sizes = Object.keys(parts()?.Finder.SIZES ?? {}).map(Number).filter((size) => Number.isInteger(size) && size > 0);
    return (sizes.length ? sizes : [4, 2, 1]).sort((a, b) => b - a).slice(0, 4);
  }
  /** "4 bots (2 melee, 2 ranged)". */
  function labelOf(size) {
    const nex = parts();
    const roles = nex?.Bots?.TEAMS?.[nex.Finder.SIZES?.[size]] ?? [];
    const counts = new Map();
    for (const role of roles) counts.set(role, (counts.get(role) ?? 0) + 1);
    const about = [...counts].map(([role, count]) => (roles.length === 1 ? role : `${count} ${role}`)).join(", ");
    return `${size} ${size === 1 ? "bot" : "bots"}${about ? ` (${about})` : ""}`;
  }

  /** Why the run can't start for this player, or null. Where they are comes first: it is what they can put right. */
  function whyNot(player) {
    const nex = parts();
    if (!nex) return "Nex isn't running on this world.";
    if (!isReal(player)) return "Auto-bossing is for players.";
    if (jobs.has(player)) return "Auto-bossing is already taking you in to Nex.";
    if (fights.has(player)) return "Auto-bossing is already fighting Nex for you.";
    if (nex.Instance.instanceOf(player)) return "You're already in a fight with Nex.";
    if (!inLobby(player)) return NOT_HERE;
    if (!seatClass()) return "Auto-bossing can't fight Nex right now: her bots' code has changed.";
    if (!hardTier(player)) return nex.data.prisonTexts?.caShort ?? "You need to have completed the Hard Combat Achievements to start a private fight.";
    const cost = feeOf(nex);
    if (carried(player) < cost) return `You need ${said(cost)} coins in your pack to start a private fight with Nex. Auto-bossing doesn't use the bank yet.`;
    if (!hasBrews(player)) return "Bring Saradomin brews: Auto-bossing fights Nex until they run out, then teleports you home.";
    return null;
  }

  /** The window's foot for Nex: the warning of where it starts, and what the button there does. */
  function note(player, { canGo = false } = {}) {
    if (inLobby(player)) return "This is the Nex lobby, where it starts. Start gets your /lft bots, fights until your brews run out and teleports you home.";
    return `<col=${WARNING_COLOUR}>Auto-bossing must be started in the Nex lobby</col> (the bank room by the Ancient Barrier).${canGo ? " Go there walks you to the prison." : ""}`;
  }

  // ------------------------------------------------------------------ what it sends

  /** Whether the way in still stands. It ends when the player has gone or died, or has set Auto-skill going. */
  function standing(job) {
    if (job.stopped || jobs.get(job.player) !== job) return false;
    const { player } = job;
    if (player.isRegistered?.() === false) {
      end(job, null);
      return false;
    }
    if (player.getHitpoints?.() <= 0) {
      end(job, "Auto-bossing stops.");
      return false;
    }
    if (skilling(player)) {
      end(job, "Auto-bossing stops: you started something else.");
      return false;
    }
    return true;
  }
  /** A click or a line of chat of the player's own, sent for them. */
  function send(job, packet) {
    if (!standing(job)) return false;
    mine.add(packet);
    if (core.dispatchClientMessages(job.player, [packet])) return true;
    end(job, "Auto-bossing stops.");
    return false;
  }
  const chat = (job, text) => send(job, { type: "chat", messageType: "friends_chat", text });
  /** Waits until `test()` holds, `ticks` at most. Whether it held. */
  async function until(job, test, ticks) {
    for (let waited = 0; waited < ticks; waited++) {
      if (!standing(job)) return false;
      if (test()) return true;
      await sleep(1);
    }
    return standing(job) && test();
  }
  /** The chatbox's question with its options, or null. */
  const promptOf = (player) => MultiChatboxPrompt?.getPending?.(player) ?? null;
  /** The message box up in the chatbox as text, "" for a dialogue that isn't one, or null. */
  function statementOf(player) {
    const manager = player.getDialogueManager?.();
    if (!manager?.isActive?.()) return null;
    const current = manager.getCurrent?.();
    return typeof current?.getText === "function" ? String(current.getText() ?? "") : "";
  }
  /** Where `text` is among a question's options (failing that, the option `like`), or -1. */
  function optionAt(prompt, text, like) {
    const options = (prompt?.options ?? []).map((option) => String(option ?? ""));
    const exact = text ? options.indexOf(text) : -1;
    return exact >= 0 ? exact : options.findIndex((option) => like.test(option.trim()));
  }
  const answer = (job, at) => send(job, { type: "dialogue_continue", widgetId: MultiChatboxPrompt.OPTIONS_WIDGET_ID, childIndex: at + 1 });

  /** The team asked for: "here" at the barrier, "coming", or "gone". */
  function teamState(nex, player) {
    const finder = nex.Finder.finders.get(player);
    if (!finder) return "gone";
    if ((finder.answers?.length ?? 0) > 0) return "coming";
    const bots = (finder.bots ?? []).filter((bot) => bot.player?.isRegistered?.());
    if (!bots.length) return "coming";
    return bots.every((bot) => !Array.isArray(bot.spot)
      || chebyshev(tileOf(bot.player.getLocation()), { x: bot.spot[0], y: bot.spot[1] }) <= 1) ? "here" : "coming";
  }

  /** The Ancient Barrier as it stands: its busy form while a public fight is on. */
  function barrierOf(nex) {
    const [x, y, z] = nex.data.chamber.barrierTile;
    const { barrier, barrierBusy } = nex.data.objects;
    let id = barrier;
    try {
      const at = new core.Location(x, y, z ?? 0);
      if (!core.MapObjects.get(barrier, at, null) && core.MapObjects.get(barrierBusy, at, null)) id = barrierBusy;
    } catch {
      id = barrier;
    }
    return { id, x, y };
  }

  // ------------------------------------------------------------------ the way in

  async function run(job) {
    const { player, size } = job;
    const nex = parts();
    const { finders } = nex.Finder;
    const texts = nex.data.prisonTexts ?? {};

    // 1. Nex's Grouping channel.
    if (!inChannel(player)) {
      const request = { player, owner: CHANNEL, notify: true };
      api.emitCustomEvent("friends-chat:join", request);
      if (request.joined !== true) return end(job, `Auto-bossing stops: you couldn't join the Nex chat-channel (${CHANNEL_NAME}).`);
      await sleep(1);
      if (!standing(job)) return null;
    }

    // 2. The team: "/lft <n>" said there, unless that team already waits at the barrier (a run stopped and started again).
    if (finders.has(player) && finders.get(player).size !== nex.Finder.SIZES?.[size]) {
      chat(job, "/lft 0");
      await until(job, () => !finders.has(player), ASK_TICKS);
      if (!standing(job)) return null;
    }
    if (!finders.has(player)) {
      if (!chat(job, `/lft ${size}`)) return null;
      await until(job, () => finders.has(player), ASK_TICKS);
      if (!standing(job)) return null;
      if (!finders.has(player)) return end(job, "Auto-bossing stops: your /lft wasn't heard in the Nex chat-channel.");
    }

    // 3. The team at the barrier. One still on its way after that long goes in from where it stands (Bots.Nex adopt).
    await until(job, () => teamState(nex, player) !== "coming", TEAM_TICKS);
    if (!standing(job)) return null;
    if (teamState(nex, player) === "gone") return end(job, "Auto-bossing stops: nobody answered your /lft.");
    const refused = whyNot2(player, nex);
    if (refused) return end(job, `Auto-bossing stops: ${refused.charAt(0).toLowerCase()}${refused.slice(1)}`);

    // 4. The barrier: Pass (private), then its "Select an option".
    if (player.getInterfaceId?.() > 0) {
      send(job, { type: "interface_close" });
      await sleep(1);
      if (!standing(job)) return null;
    }
    const before = carried(player);
    const barrier = barrierOf(nex);
    message(player, "Auto-bossing: your team is at the Ancient Barrier. You start a private fight.");
    if (!send(job, { type: "object_option", id: barrier.id, x: barrier.x, y: barrier.y, clickType: PASS_PRIVATE })) return null;
    const startLike = /^start a private fight/i;
    await until(job, () => Boolean(promptOf(player)) || statementOf(player) != null, BARRIER_TICKS);
    if (!standing(job)) return null;
    let prompt = promptOf(player);
    if (!prompt) {
      const box = statementOf(player);
      return end(job, box ? `Auto-bossing stops. The barrier says: ${plain(box)}` : "Auto-bossing stops: you couldn't get to the Ancient Barrier.");
    }
    let at = optionAt(prompt, texts.privateMenu?.[0], startLike);
    if (at < 0) return end(job, "Auto-bossing stops: the Ancient Barrier asked something it doesn't know.");
    if (!answer(job, at)) return null;

    // The warning (unless the player has hidden it), "Are you sure you wish to begin?", the fee, and in.
    let quietUntil = cycle() + ANSWER_TICKS;
    const inside = () => job.entered || Boolean(nex.Instance.instanceOf(player));
    for (let waited = 0; waited < ENTER_TICKS && !inside(); waited++) {
      await sleep(1);
      if (!standing(job)) return null;
      if (inside() || cycle() < quietUntil) continue;
      prompt = promptOf(player);
      const box = prompt ? null : statementOf(player);
      if (prompt) {
        at = optionAt(prompt, texts.confirm?.[1], /^yes\.?$/i);
        if (at < 0) at = optionAt(prompt, texts.privateMenu?.[0], startLike);
        if (at < 0) return end(job, "Auto-bossing stops: the Ancient Barrier asked something it doesn't know.");
        if (!answer(job, at)) return null;
        quietUntil = cycle() + ANSWER_TICKS;
      } else if (box) {
        // Anything but her warning is a refusal (the Combat Achievements, the coins, a group's rule): left up to be read.
        if (box !== texts.warning) return end(job, `Auto-bossing stops. The barrier says: ${plain(box)}`);
        if (!send(job, { type: "dialogue_continue", widgetId: player.getPacketSender().getChatboxGroupId() << 16, childIndex: -1 })) return null;
        quietUntil = cycle() + ANSWER_TICKS;
      }
    }
    if (!inside()) return end(job, "Auto-bossing stops: the Ancient Barrier didn't let you in.");

    // In: the way in is over and the fight starts.
    job.stopped = true;
    if (jobs.get(player) === job) jobs.delete(player);
    const instance = nex.Instance.instanceOf(player);
    if (!instance) return end(job, "Auto-bossing stops: you're in, but the fight couldn't be found. It is yours.");
    const paid = Math.max(0, before - carried(player));
    fights.set(player, { player, instance, seat: null, size, enteredAt: cycle(), startedAt: job.startedAt, leaving: null, faults: 0, died: false });
    message(player, `Auto-bossing: you're in${paid ? `, and the ${said(paid)} coin fee is paid` : ""}. It fights Nex for you until your Saradomin brews run out, then teleports you home. Click anywhere to take over.`);
    say(`auto-bossing: ${nameOf(player)} is in Nex's private fight (asked for ${size}, ${cycle() - job.startedAt} ticks, paid ${paid})`);
    return null;
  }

  /** What may have changed while the team came: where they are, the fee, the brews. */
  function whyNot2(player, nex) {
    if (!inLobby(player)) return "You left the Nex lobby.";
    const cost = feeOf(nex);
    if (carried(player) < cost) return `You need ${said(cost)} coins in your pack to start a private fight.`;
    if (!hasBrews(player)) return "You have no Saradomin brews left.";
    return null;
  }

  /** The way in over before it got in: why is said, and that the team it asked for still waits. */
  function end(job, why) {
    if (job.stopped) return null;
    job.stopped = true;
    const { player } = job;
    if (jobs.get(player) === job) jobs.delete(player);
    say(`auto-bossing: ${nameOf(player)}'s Nex start ended: ${plain(why) || "gone"}`);
    if (!why || player.isRegistered?.() === false) return null;
    message(player, why);
    if (parts()?.Finder.finders.has(player)) {
      message(player, "Your team waits at the Ancient Barrier for 15 minutes: start again, or go in yourself. Say /lft 0 in the Nex chat-channel to send them home.");
    }
    return null;
  }

  // ------------------------------------------------------------------ the fight

  /** With nobody answering inside (every bot gone): a team of none for the seat to read. */
  const noTeam = (instance, player) => ({ instance, owner: player, size: "four", roles: [], solo: false, bots: [], shadows: null, tick: 0 });

  const hooks = {
    groundItems: () => api.getItemOnGroundManager?.() ?? null,
    tell: (player, text) => message(player, text),
    /** A Take, as the player's own click on the drop. */
    take: (player, groundItem) => {
      const at = groundItem.getPosition();
      const packet = { type: "ground_item_action", itemId: groundItem.getItem().getId(), x: at.getX(), y: at.getY(), option: "Take" };
      mine.add(packet);
      core.dispatchClientMessages(player, [packet]);
    },
    /** A Drop, as the player's own click on an empty vial in the way of a drop. */
    drop: (player, slot, itemId) => {
      const packet = { type: "inventory_action", slot, itemId, widgetId: INVENTORY_WIDGET, option: "Drop" };
      mine.add(packet);
      core.dispatchClientMessages(player, [packet]);
    },
  };

  /** One tick of a player's fight: out of it, on the way out, or the seat's turn. */
  function fightTick(fight) {
    const { player, instance } = fight;
    if (player.isRegistered?.() === false) return endFight(fight, null);
    // On the way home: seen all the way there, in the fight or out of it.
    if (fight.leaving) return leaveStep(fight);
    if (instance.ended || !instance.players.has(player)) {
      // Out some other way: dead, or by a teleport or the altar of their own.
      return endFight(fight, fight.died ? "Auto-bossing has stopped: you died." : "Auto-bossing has stopped: you've left the fight.");
    }
    if (player.getHitpoints() <= 0) {
      fight.died = true;
      return null;
    }
    if (skilling(player)) return endFight(fight, "Auto-bossing has stopped: you started something else.");
    // The seat's moves are the player's as far as the game's idle timers go (an escape crystal's, say), as Auto-skill's are.
    player.lastInputCycle = cycle();
    if (!fight.seat) {
      const nex = parts();
      // The team is made as its owner enters (Bots.Nex onEntered).
      const team = nex.Bots?._test?.teams?.get?.(instance) ?? (cycle() - fight.enteredAt >= TEAM_WAIT_TICKS ? noTeam(instance, player) : null);
      if (!team) return null;
      fight.seat = new (seatClass())(team, player, hooks);
      botLog(`${nameOf(player)} auto-bosses: a ${fight.seat.attackStyle} seat beside ${team.bots.length} bot${team.bots.length === 1 ? "" : "s"}`);
    }
    if (!fight.seat.hasBrews()) return leave(fight, "you're out of Saradomin brews");
    fight.seat.process();
    return null;
  }

  /** Home: ::home's own teleport to the world's spawn, out of combat first as her bots leave. */
  function leave(fight, why) {
    fight.leaving = { why, tries: 0, nextTryAt: 0, castAt: null, altar: false };
    message(fight.player, `Auto-bossing: ${why}, so you teleport home.`);
    botLog(`${nameOf(fight.player)} auto-bosses: ${why} - teleporting home`);
    return leaveStep(fight);
  }
  const atHome = (player) => {
    const home = core.WorldDefinition.WORLD_SPAWN;
    const at = player.getLocation();
    return at.getZ() === home.getZ() && chebyshev(tileOf(at), tileOf(home)) <= HOME_TILES;
  };
  /**
   * One tick of the way home. The teleport is asked for until the game lets it go (it won't while they can't move);
   * refused too long, they leave by the altar's way and it is asked for again from outside. It ends at home, or says
   * where it left them.
   */
  function leaveStep(fight) {
    const { player, instance, leaving } = fight;
    const inside = !instance.ended && instance.players.has(player);
    const kills = fight.seat?.kills ?? 0;
    const trip = `${kills} kill${kills === 1 ? "" : "s"} this trip.`;
    if (player.getHitpoints() <= 0) {
      fight.died = true;
      return inside ? null : endFight(fight, "Auto-bossing has stopped: you died.");
    }
    if (player.isTeleportingReturn?.() === true) return null;
    if (!inside) {
      core.PrayerHandler.deactivatePrayers(player);
      if (fight.died) return endFight(fight, "Auto-bossing has stopped: you died.");
      if (atHome(player)) return endFight(fight, `Auto-bossing has stopped: ${leaving.why}, and you're home. ${trip}`);
      if (leaving.tries >= TELEPORT_TRIES) return endFight(fight, `<col=ff0000>Auto-bossing has stopped: ${leaving.why}. You're out of the fight, but the teleport home wouldn't go: get yourself somewhere safe.</col> ${trip}`);
    } else if (leaving.tries >= TELEPORT_TRIES && !leaving.altar) {
      // The altar's way out, as its Teleport leaves a private fight (Instance.Nex leave): to the safe room's door.
      leaving.altar = true;
      leaving.tries = 0;
      leaving.castAt = null;
      leaving.nextTryAt = cycle() + 1;
      message(player, "Auto-bossing: the teleport home won't go from in here, so you leave by the altar's way first.");
      parts()?.Instance.leave?.(player);
      return null;
    } else if (leaving.tries >= TELEPORT_TRIES) {
      // Not even the altar's way: the fight is theirs again, and they are told so.
      return endFight(fight, `<col=ff0000>Auto-bossing has stopped: ${leaving.why}, and it couldn't get you out. You're still in the fight with Nex!</col>`);
    }
    // A cast on its way is given its time. Any other tick it is asked for again, a few ticks apart, and between two
    // askings in the fight the seat fights on (its prayers kept right while they are held there).
    if (leaving.castAt != null && cycle() - leaving.castAt < TELEPORT_TICKS) return null;
    if (cycle() < leaving.nextTryAt) {
      if (inside) fight.seat?.process();
      return null;
    }
    leaving.tries++;
    leaving.castAt = null;
    leaving.nextTryAt = cycle() + TELEPORT_RETRY_TICKS;
    player.getCombat().reset();
    player.getMovementQueue().reset();
    if (player.getInterfaceId?.() > 0) player.getPacketSender().sendInterfaceRemoval();
    const home = core.WorldDefinition.WORLD_SPAWN.clone();
    if (core.TeleportHandler.checkReqs(player, home)) {
      core.TeleportHandler.teleport(player, home, core.TeleportType.NORMAL, false);
      leaving.castAt = cycle();
    }
    return null;
  }

  function endFight(fight, why) {
    if (fights.get(fight.player) === fight) fights.delete(fight.player);
    const { player } = fight;
    const kills = fight.seat?.kills ?? 0;
    say(`auto-bossing: ${nameOf(player)}'s Nex fight ended after ${kills} kill${kills === 1 ? "" : "s"}: ${plain(why) || "gone"}`);
    botLog(`${nameOf(player)} auto-bosses: over after ${kills} kill${kills === 1 ? "" : "s"} (${plain(why) || "gone"})`);
    if (why && player.isRegistered?.() !== false) message(player, why);
    return null;
  }

  // ------------------------------------------------------------------ starting and stopping

  /** The run started with `size` bots. Why not, or null once it is off. */
  function begin(player, size) {
    const refused = whyNot(player);
    if (refused) return refused;
    if (!sizesOf().includes(size)) return `Nex teams come as ${sizesOf().join(", ")}: pick one of those.`;
    if (skilling(player)) stopSkilling(player);
    const job = { player, size, stopped: false, entered: false, startedAt: cycle() };
    jobs.set(player, job);
    startTicking();
    say(`auto-bossing: ${nameOf(player)} starts Nex with ${size} bot${size === 1 ? "" : "s"}`);
    message(player, `Auto-bossing: you ask for ${size === 1 ? "a bot" : `${size} bots`} with /lft, go in to Nex with ${size === 1 ? "it" : "them"} and fight until your Saradomin brews run out. Click anywhere to stop.`);
    run(job).catch((error) => {
      console.warn(`${PREFIX} auto-bossing (Nex) failed for ${nameOf(player)}: ${error?.stack ?? error}`);
      end(job, "Auto-bossing stops.");
    });
    return null;
  }

  /**
   * Start, the window's and ::autoboss's. With no `size` the player is asked how many bots in the chatbox, and the run
   * starts on their answer. Why not, or null once they are asked (or off).
   */
  function start(player, size = null) {
    const refused = whyNot(player);
    if (refused) return refused;
    if (size != null) return begin(player, size);
    const sizes = sizesOf();
    const pairs = [];
    for (const each of sizes) {
      pairs.push(labelOf(each), () => {
        const no = begin(player, each);
        if (no) message(player, no);
      });
    }
    pairs.push("Cancel.", () => {});
    if (api.sendMultiChatboxPrompt(player, "How many bots should join you at Nex?", ...pairs) === false) return begin(player, sizes[0]);
    return null;
  }

  /**
   * ::autoboss nex [4|2|1]. In her lobby it starts the run (true: taken). Anywhere else the warning is said, and "nex"
   * alone is left to the trip there (false), as it was.
   */
  function command(player, words) {
    const match = /^nex(?:\s+\+?(\d+))?$/.exec(String(words ?? "").trim().toLowerCase());
    if (!match || !isReal(player)) return false;
    const size = match[1] === undefined ? null : Number(match[1]);
    if (parts() && !jobs.has(player) && !fights.has(player) && !inLobby(player)) {
      message(player, NOT_HERE);
      return size != null;
    }
    const refused = start(player, size);
    if (refused) message(player, refused);
    return true;
  }

  /** Stops the player's run, on the way in or in the fight. */
  function stop(player, why = null) {
    const job = jobs.get(player);
    if (job) end(job, why);
    const fight = fights.get(player);
    if (fight) endFight(fight, why);
    return Boolean(job || fight);
  }

  // A click of the player's own on the world takes their character back, as it ends a walk of Auto-skill's.
  api.onCustomEvent("player:world-input", ({ player, packet }) => {
    if (mine.has(packet)) return;
    const job = jobs.get(player);
    if (job) end(job, "You take over: Auto-bossing stops.");
    const fight = fights.get(player);
    if (!fight) return;
    endFight(fight, fight.leaving ? "You take over: Auto-bossing stops." : "<col=ff0000>You take over: Auto-bossing has stopped. You're still in the fight with Nex!</col>");
  });
  // Through the barrier (Instance.Nex enter), into a private fight: the public chamber's is not this run's.
  api.onCustomEvent("nex:instance-entered", ({ player, instance }) => {
    const job = jobs.get(player);
    if (job && instance?.public !== true) job.entered = true;
  });
  // A kill's drops are down under her for the player (Loot.Nex): the seat picks them up. Never taken here.
  api.onCustomEvent("nex:loot", (share) => {
    const fight = share?.player ? fights.get(share.player) : null;
    if (fight?.seat && share.where) fight.seat.lootDown(share.where);
  });
  api.onPlayerLogout(({ player }) => {
    const job = jobs.get(player);
    if (job) end(job, null);
    const fight = fights.get(player);
    if (fight) endFight(fight, null);
  });

  return {
    has, here: inLobby, note, whyNot, start, begin, command, stop, sizes: sizesOf,
    active: (player) => jobs.has(player) || fights.has(player),
    fighting: (player) => fights.has(player),
    tick,
  };
}

module.exports = { createBossNex, nexParts, BOSS_KEY, CHANNEL, NOT_HERE };
