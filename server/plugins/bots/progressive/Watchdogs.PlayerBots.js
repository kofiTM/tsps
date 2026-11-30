"use strict";

/**
 * ::watchdogs (server custom, kofi, 2026-11-22): a live window over every progressive bot.
 *
 *   Live      every decision and event as it happens (tasks started, bank trips, quest steps, GE
 *             sales, level-ups, deaths) and every watchdog problem (reason, place, the fix), newest first
 *   Problems  the last hour by reason and by task, the worst map spots, the "needs a look" list
 *   Bots      how many are online and what they are doing, by task
 *
 * The client window (game/plugins/botlookup, channel "bot-watchdogs") is pushed fresh data at most
 * once a second while it is open; clicking a bot's name opens its Lookup.
 */

const CHANNEL = "bot-watchdogs";
const FEED_KEPT = 200;
const FEED_SENT = 120;
const PUSH_MS = 1000;
const HOUR_MS = 60 * 60 * 1000;
const MAX_BYTES = 15000;
const SQUARE = 8;

const pretty = (text) => String(text ?? "").replace(/_/g, " ");

function registerWatchdogs(hub) {
  const { api, core, records, watchdog, log } = hub;
  const { PlayerRights } = core;
  const encode = core.encodePluginMessage;
  const feed = [];
  const problems = []; // [at, reason, activity, x, y, z, bot]
  // Server custom (kofi, 2026-11-25): the last hour's problems in full, for the Problems tab's click-through (a reason,
  // a task or a spot clicked: every incident with the bot, what it was doing, where, why and what was done).
  const incidents = [];
  const INCIDENTS_KEPT = 2000;
  // Viewer -> what it watches: "all" (::watchdogs / ::wd) or "iron" (::ironwd, ironman bots only).
  const viewers = new Map();
  const isIronRecord = (record) => ["ironman", "hardcore"].includes(record?.profile?.mode);
  // Server custom (kofi, 2026-11-23): Group Ironman team bots (::gimwd, filter "gim").
  const isGimRecord = (record) => String(record?.profile?.mode ?? "").startsWith("group");
  const matcherFor = (filter) => (filter === "gim" ? isGimRecord : isIronRecord);
  let dirty = true;
  let lastPush = 0;

  function push(entry) {
    feed.push(entry);
    if (feed.length > FEED_KEPT) feed.splice(0, feed.length - FEED_KEPT);
    dirty = true;
  }

  // Everything a bot does lands in its log (Progressive's addLog): that is the feed.
  hub.logListeners.push((profile, text) => {
    if (/^Got stuck/.test(text)) return; // the problem listener below has the full story
    const kind = /^Started /.test(text) ? "plan"
      : /^(Completed|Gave up on|Bought .* at the GE)/.test(text) ? "quest"
        : /^Banking first|^Banked /.test(text) ? "bank" : "info";
    push([Date.now(), kind, profile.displayName ?? profile.name, text]);
  });
  hub.problemListeners.push((record, incident) => {
    const at = Date.now();
    problems.push([at, incident.reason, incident.activity ?? "?", incident.x, incident.y, incident.z, incident.bot]);
    if (problems.length > 2000) problems.splice(0, problems.length - 2000);
    try {
      const frames = (incident.frames ?? []).filter(Boolean).map((frame) =>
        `${pretty(frame.activity ?? "?")}: ${frame.describe ?? frame.action ?? "?"} (${frame.state ?? "?"}${frame.failReason ? `, ${frame.failReason}` : ""})`);
      incidents.push({
        at, bot: incident.bot, reason: pretty(incident.reason), task: pretty(incident.activity ?? "?"), group: incident.group ?? null,
        x: incident.x, y: incident.y, z: incident.z, recovery: incident.recovery ?? null, strike: incident.strike ?? 0,
        to: incident.to ? pretty(incident.to.id ?? `${incident.to.x},${incident.to.y}`) : null, why: incident.why ?? null,
        quest: incident.quest ?? null, step: incident.step ?? null, doingMinutes: incident.doingMinutes ?? null,
        stillMinutes: incident.stillMinutes ?? null, noXpMinutes: incident.noXpMinutes ?? null, hp: incident.hp ?? null,
        slots: incident.inventorySlotsUsed ?? null, inCombat: !!incident.inCombat, interfaceOpen: incident.interfaceOpen ?? -1,
        error: incident.lastError ?? null, frames: frames.slice(-4), needsALook: !!incident.needsALook,
      });
      if (incidents.length > INCIDENTS_KEPT) incidents.splice(0, incidents.length - INCIDENTS_KEPT);
    } catch {
      // details are a help, the counts still work
    }
    const where = `${incident.x},${incident.y}${incident.z ? `,${incident.z}` : ""}`;
    const fix = incident.recovery + (incident.to ? ` to ${pretty(incident.to.id ?? `${incident.to.x},${incident.to.y}`)}` : "");
    push([at, "problem", incident.bot,
      incident.why
        ? `${pretty(incident.reason)} doing ${pretty(incident.activity ?? "?")} at ${where}: ${incident.why}`
        : `${pretty(incident.reason)} doing ${pretty(incident.activity ?? "?")} at ${where} (${incident.noXpMinutes} min no XP) -> ${fix}`]);
  });

  function count(list, key) {
    const counts = new Map();
    for (const item of list) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }

  function payload(filter = "all") {
    const nowMs = Date.now();
    const irons = filter === "iron" || filter === "gim";
    const isIron = matcherFor(filter);
    const ironNames = irons ? new Set([...records.values()].filter(isIron).flatMap((record) => [record.profile.name, record.profile.displayName].filter(Boolean))) : null;
    const online = [...records.values()].filter((record) => record.player?.isRegistered?.() && (!irons || isIron(record)));
    const hour = problems.filter((problem) => nowMs - problem[0] < HOUR_MS && (!irons || ironNames.has(problem[6])));
    const feedRows = irons ? feed.filter(([, , bot]) => ironNames.has(bot)) : feed;
    const worst = count(hour, (p) => `${Math.floor(p[3] / SQUARE) * SQUARE},${Math.floor(p[4] / SQUARE) * SQUARE},${p[5]}`).slice(0, 8)
      .map(([tile, n]) => {
        const reasons = count(hour.filter((p) => `${Math.floor(p[3] / SQUARE) * SQUARE},${Math.floor(p[4] / SQUARE) * SQUARE},${p[5]}` === tile), (p) => p[1]);
        return [tile, n, pretty(reasons[0]?.[0] ?? "")];
      });
    const needs = Object.entries(watchdog.summary?.needsALook ?? {}).filter(([bot]) => !irons || ironNames.has(bot))
      .sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, 10)
      .map(([bot, entry]) => [bot, pretty(entry.reason), entry.x, entry.y, String(entry.at ?? "").slice(11, 16)]);
    const data = {
      type: "watchdogs",
      title: filter === "gim" ? "Group Ironman watchdog" : irons ? "Ironman watchdog" : "Watchdog",
      // ::gimwd shows a Teams tab (the teams, and a team's lookup with its shared bank).
      teams: filter === "gim",
      online: online.filter((record) => !record.test && !record.self).length,
      // Server custom (kofi, 2026-11-23): bots past area.membersTotalLevel (members land unlocked).
      members: online.filter((record) => !record.test && !record.self && (hub.totalLevel?.(record.player) ?? 0) >= Number(hub.config?.area?.membersTotalLevel ?? 200)).length,
      membersTotalLevel: Number(hub.config?.area?.membersTotalLevel ?? 200),
      // Server custom (kofi, 2026-11-25): the Living World background's members / F2P counts too.
      livingCounts: (() => {
        try {
          const lw = hub.livingWorld;
          if (!lw?.inBackground) return null;
          const needed = Number(hub.config?.area?.membersTotalLevel ?? 200);
          const nowMs2 = Date.now();
          let members = 0;
          let f2p = 0;
          // Server custom (kofi, 2026-11-26 01:02): what the Living World bots are doing, by task group and activity.
          const lwGroups = new Map();
          const lwActivities = new Map();
          const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
          const profiles = [...(hub.roster?.bots ?? []), ...(hub.roster?.irons ?? []), ...(hub.roster?.gims ?? [])];
          for (const profile of profiles) {
            if (!profile || !lw.inBackground(profile, nowMs2)) continue;
            if (irons && !(filter === "gim" ? String(profile.mode ?? "").startsWith("group") : ["ironman", "hardcore"].includes(profile.mode))) continue;
            if ((Number(profile.total) || 0) >= needed) members++;
            else f2p++;
            const doing = profile.lw?.doing ?? null;
            const kind = doing?.kind ?? "none";
            const label = String(doing?.label ?? "");
            bump(lwGroups, lwGroupOf(doing));
            bump(lwActivities, lwActivityOf(doing));
          }
          const sorted = (map, top) => [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, top);
          return { members, f2p, groups: sorted(lwGroups, 40), activities: sorted(lwActivities, 30) };
        } catch {
          return null;
        }
      })(),
      extra: online.filter((record) => record.test || record.self).map((record) => record.profile.name),
      groups: count(online, (record) => record.doing?.group ?? "starting"),
      activities: count(online, (record) => pretty(record.doing?.activityId ?? "starting")).slice(0, 12),
      feed: [...feedRows].reverse().slice(0, FEED_SENT).map(([at, kind, bot, text]) => [Math.round((nowMs - at) / 1000), kind, bot, text]),
      hour: { total: hour.length, reasons: count(hour, (p) => pretty(p[1])), tasks: count(hour, (p) => pretty(p[2])).slice(0, 8) },
      worst,
      needs,
      allTime: { total: watchdog.summary?.total ?? 0, since: String(watchdog.summary?.since ?? "").slice(0, 16).replace("T", " ") },
    };
    // Server custom (kofi, 2026-11-25): the Living World tab (live and background bots, swaps, background jobs).
    try {
      data.living = hub.livingWorld?.summary?.(filter) ?? null;
    } catch (error) {
      data.living = null;
      log("watchdogs_living_failed", { error: String(error?.message ?? error) });
    }
    while (JSON.stringify(data).length > MAX_BYTES && data.feed.length > 20) data.feed.length = Math.floor(data.feed.length * 0.8);
    while (data.living && JSON.stringify(data).length > MAX_BYTES && data.living.rows.length > 5) data.living.rows.length = Math.floor(data.living.rows.length * 0.7);
    return data;
  }

  /** Every bot in the game for the "All bots" tab: [name, kind, combat, doing], searched, A-Z. */
  const LIST_MAX = 300;
  function kindOf(player, record) {
    if (record) {
      if (record.profile.special === "zezima") return "Zezima (rank #1)";
      if (record.profile.mode === "hardcore") return "Hardcore Ironman";
      if (record.profile.mode === "ironman") return "Ironman";
      if (String(record.profile.mode ?? "").startsWith("group")) return `Group Ironman (${teamName(record.profile.team)})`;
      return record.test ? "Test bot" : "Progressive";
    }
    const marked = ["nex:bot", "tob:bot", "toa:bot", "zuk:helper-bot", "aod:prefight-bot"].find((key) => player.getAttribute?.(key));
    if (marked) return "Boss bot";
    if (player.getAttribute?.("bot:doing") || player.getAttribute?.("bot:goal")) return "GE / life bot";
    return "Bot";
  }
  function doingOf(player, record) {
    if (record) {
      const doing = record.doing;
      if (!doing) return "starting";
      // Server custom (kofi, 2026-11-24): exactly what it's doing when that's known (killing goblins, fishing sharks).
      const exact = hub.exactDoing?.(record);
      if (exact) return exact;
      return `${doing.group}${doing.activityId && doing.activityId !== doing.group ? `: ${pretty(doing.activityId)}` : ""}`;
    }
    return String(player.getAttribute?.("bot:doing") ?? "") || "";
  }
  // Server custom (kofi, 2026-11-23): `doing` { kind: "group" | "activity", value } narrows the list to the progressive
  // bots on that task (Bots tab: a task group or activity clicked), with the label the Bots tab shows.
  function doingMatches(record, doing) {
    if (!doing || !record) return !doing;
    if (doing.kind === "group") return (record.doing?.group ?? "starting") === doing.value;
    if (doing.kind === "activity") return pretty(record.doing?.activityId ?? "starting") === doing.value;
    return true;
  }
  // Server custom (kofi, 2026-11-26 01:06): a Living World bot's task group and activity (the Bots tab's counts), and the
  // bots behind a count: [name, kind, combat, what it's doing and for how long more].
  function lwGroupOf(doing) {
    const kind = doing?.kind ?? "none";
    return kind === "work" ? String(doing.trains ?? "skilling") : kind === "quest" ? "quests" : kind === "diary" ? "diaries"
      : kind === "chore" ? "team chores" : kind === "boss" ? (Number(doing.team) > 1 ? "group bossing" : "bossing") : kind === "slayer" ? "slayer"
        : kind === "pk" ? "pking" : kind === "wild" ? "wilderness" : kind === "gamble" ? "gambling" : kind === "idle" ? "idle" : "between jobs";
  }
  function lwActivityOf(doing) {
    const kind = doing?.kind ?? "none";
    const label = String(doing?.label ?? "");
    return kind === "none" ? "between jobs" : kind === "quest" ? "questing" : kind === "diary" ? "achievement diary"
      : (label.replace(/ \((team of \d+|Slayer task)\)/g, "").replace(/^Team chore: /, "chore: ").replace(/ from .+$/, "").split(":").slice(0, 2).join(":").trim().toLowerCase() || kind);
  }
  function livingList(doing, filter = "all") {
    const lw = hub.livingWorld;
    const nowMs = Date.now();
    const all = [];
    const profiles = [...(hub.roster?.bots ?? []), ...(hub.roster?.irons ?? []), ...(hub.roster?.gims ?? [])];
    for (const profile of profiles) {
      if (!profile || !lw?.inBackground?.(profile, nowMs)) continue;
      if (filter === "gim" ? !String(profile.mode ?? "").startsWith("group") : filter === "iron" ? !["ironman", "hardcore"].includes(profile.mode) : false) continue;
      const job = profile.lw?.doing ?? null;
      if ((doing.kind === "lwgroup" ? lwGroupOf(job) : lwActivityOf(job)) !== doing.value) continue;
      const left = Math.ceil(Number(job?.left) || 0);
      all.push([String(profile.displayName ?? profile.name), kindName(profile), Number(profile.combat) || 3,
        job ? `${job.label}${left > 0 ? ` (${left} min left)` : ""}` : "Between jobs"]);
    }
    all.sort((a, b) => a[0].localeCompare(b[0]));
    const rows = all.slice(0, LIST_MAX);
    const data = { type: "botlist", total: all.length, shown: rows.length, query: "", rows, doing };
    while (JSON.stringify(data).length > MAX_BYTES && data.rows.length > 20) data.rows.length = Math.floor(data.rows.length * 0.8);
    return data;
  }
  function botList(query, doing = null) {
    const wanted = query.trim().toLowerCase();
    const byPlayer = new Map([...records.values()].filter((record) => record.player).map((record) => [record.player, record]));
    const all = [];
    for (const player of core.World.getPlayers?.() ?? []) {
      if (!player || player.isPlayerBot?.() !== true || !player.isRegistered?.()) continue;
      const record = byPlayer.get(player);
      if (doing && (!record || record.test || record.self || !doingMatches(record, doing))) continue;
      let combat = 0;
      try {
        combat = player.getSkillManager().getCombatLevel();
      } catch {
        combat = 0;
      }
      all.push([String(player.getDisplayName?.() ?? player.getUsername?.() ?? "?"), kindOf(player, record), combat, doingOf(player, record)]);
    }
    const matches = wanted ? all.filter((row) => `${row[0]} ${row[1]} ${row[3]}`.toLowerCase().includes(wanted)) : all;
    matches.sort((a, b) => a[0].localeCompare(b[0]));
    const rows = matches.slice(0, LIST_MAX);
    const data = { type: "botlist", total: all.length, shown: rows.length, query, rows, ...(doing ? { doing } : {}) };
    while (JSON.stringify(data).length > MAX_BYTES && data.rows.length > 20) {
      data.rows.length = Math.floor(data.rows.length * 0.8);
      data.shown = data.rows.length;
    }
    return data;
  }

  /**
   * Money and items over every progressive bot online (bag, worn, bank), for the "Money & items"
   * tab. Plain JS numbers: totals go far past a coin stack's 2,147,483,647. Platinum tokens are
   * counted apart, each worth 1,000 coins.
   */
  const ECONOMY_ITEMS = 250;
  // Server custom (kofi, 2026-11-23): one cache per window; ::ironwd ("iron") counts only the ironman bots.
  const economyCache = new Map();
  // --- Highscores (server custom, kofi, 2026-11-23): RuneScape-style, over every progressive bot in the roster ---
  // Online bots use their live levels and XP; offline ones the XP saved at their last snapshot (profile.xp;
  // bots not seen since then are left out of a skill's table) and their saved total level for Overall.
  // "money": GE earnings (profile.cash.earned). ::ironwd ranks the ironmen only.
  const HIGHSCORE_ROWS = 100;
  const levelXp = (() => {
    const table = [0, 0];
    let points = 0;
    for (let level = 1; level < 99; level++) {
      points += Math.floor(level + 300 * Math.pow(2, level / 7));
      table[level + 1] = Math.floor(points / 4);
    }
    return table;
  })();
  const levelOf = (xp) => {
    let level = 1;
    while (level < 99 && xp >= levelXp[level + 1]) level++;
    return level;
  };
  const skillList = () => core.Skill.values().map((skill) => ({ index: skill.getIndex(), name: String(skill.getName?.() ?? "") }))
    .filter((skill) => skill.name && skill.name !== "Skill");
  const highscoreCache = new Map();
  // Server custom (kofi, 2026-11-25): 1 live in the game (green), 2 working in the Living World background (blue), 0 offline.
  const statusOf = (profile, player) => (player ? 1 : hub.livingWorld?.inBackground?.(profile, Date.now()) ? 2 : 0);
  function highscores(key, filter = "all") {
    const nowMs = Date.now();
    const cacheKey = `${filter}:${key}`;
    const cached = highscoreCache.get(cacheKey);
    // Live: the window asks every few seconds; one table is worked out at most every 1.5 s however many watch.
    if (cached && nowMs - cached.at < 1500) return cached.data;
    const roster = hub.roster ?? {};
    const profiles = [...(roster.bots ?? []), ...(roster.irons ?? []), ...(roster.gims ?? []), ...(roster.zezima ? [roster.zezima] : [])].filter(Boolean)
      .filter((profile) => (filter === "iron" ? ["ironman", "hardcore"].includes(profile.mode)
        : filter === "gim" ? String(profile.mode ?? "").startsWith("group") : true));
    const live = new Map();
    for (const record of records.values()) if (record.player?.isRegistered?.()) live.set(record.profile, record.player);
    const skills = skillList();
    const skill = skills.find((entry) => entry.name.toLowerCase() === String(key).toLowerCase()) ?? null;
    const rows = [];
    for (const profile of profiles) {
      const name = profile.displayName ?? profile.name;
      const player = live.get(profile) ?? null;
      if (key === "money") {
        const earned = Math.floor(Number(profile.cash?.earned) || 0);
        if (earned > 0) rows.push([name, earned, Math.floor(Number(profile.cash?.sales) || 0), statusOf(profile, player)]);
        continue;
      }
      let xpList = profile.xp ?? null;
      if (player) {
        try {
          const manager = player.getSkillManager();
          xpList = [];
          for (const entry of core.Skill.values()) xpList[entry.getIndex()] = Math.floor(Number(manager.getExperience(entry)) || 0);
        } catch {
          // the saved one
        }
      }
      if (skill) {
        if (!xpList) continue;
        const xp = Math.floor(Number(xpList[skill.index]) || 0);
        rows.push([name, levelOf(xp), xp, statusOf(profile, player)]);
      } else {
        // Overall: total level, then total XP.
        const total = player ? (hub.totalLevel?.(player) ?? profile.total ?? 0) : Number(profile.total) || 0;
        const xp = xpList ? skills.reduce((sum, entry) => sum + (Math.floor(Number(xpList[entry.index]) || 0)), 0) : 0;
        if (total > 0) rows.push([name, total, xp, statusOf(profile, player)]);
      }
    }
    if (key === "money") rows.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    else rows.sort((a, b) => b[1] - a[1] || b[2] - a[2] || a[0].localeCompare(b[0]));
    // Server custom (kofi, 2026-11-25 23:42): ::gimwd ranks each team size on its own (5, 4, 3 and 2-man teams).
    let groups = null;
    if (filter === "gim") {
      const sizeOf = new Map(profiles.map((profile) => [profile.displayName ?? profile.name,
        Number(hub.gimTeams?.find?.((team) => team.id === profile.team)?.size) || 0]));
      const sizes = [...new Set(sizeOf.values())].filter((size) => size > 0).sort((a, b) => b - a);
      groups = sizes.map((size) => {
        const list = rows.filter((row) => sizeOf.get(row[0]) === size);
        return { size, ranked: list.length, rows: list.slice(0, HIGHSCORE_ROWS).map(([name, a, b, online], index) => [index + 1, name, a, b, online]) };
      });
    }
    const data = {
      type: "highscores",
      groups,
      key: key === "money" ? "money" : skill ? skill.name : "Overall",
      skills: skills.map((entry) => entry.name),
      ranked: rows.length,
      // [rank, name, level (money: coins earned), XP (money: GE sales), online 1/0]
      rows: rows.slice(0, HIGHSCORE_ROWS).map(([name, a, b, online], index) => [index + 1, name, a, b, online]),
    };
    highscoreCache.set(cacheKey, { at: nowMs, data });
    return data;
  }

  const kindName = (profile) => (profile.special === "zezima" ? "Zezima"
    : profile.mode === "hardcore" ? "Hardcore Ironmen" : profile.mode === "ironman" ? "Ironmen"
      : String(profile.mode ?? "").startsWith("group") ? "Group Ironmen" : "Progressive");
  function economy(filter = "all") {
    const nowMs = Date.now();
    const cached = economyCache.get(filter);
    if (cached && nowMs - cached.at < 3000) return cached.data;
    const irons = filter === "iron" || filter === "gim";
    const isIron = matcherFor(filter);
    const { ItemIdentifiers, ItemDefinition } = core;
    const COINS = ItemIdentifiers.COINS;
    const TOKEN = ItemIdentifiers.PLATINUM_TOKEN;
    const price = new Map();
    const valueOf = (id) => {
      if (!price.has(id)) {
        const definition = ItemDefinition?.forId?.(id);
        const base = ItemDefinition?.forId?.(definition?.unNote?.() ?? id) ?? definition;
        price.set(id, Math.max(0, Number(base?.getGuidePrice?.() ?? 0) || 0));
      }
      return price.get(id);
    };
    const items = new Map(); // id -> count
    const kinds = new Map(); // kind -> { bots, coins, platinum, items }
    let bots = 0;
    let coins = 0;
    let platinum = 0;
    let itemsValue = 0;
    for (const record of records.values()) {
      const player = record.player;
      if (!player?.isRegistered?.() || record.test || record.self) continue;
      if (irons && !isIron(record)) continue;
      const kind = kindName(record.profile);
      // Server custom (kofi, 2026-11-23): Zezima (2.1B coins, every best-in-slot) is left out of the totals
      // and the item list, which he swamped; his own "By bot type" row still shows what he has.
      const inTotals = kind !== "Zezima";
      if (inTotals) bots++;
      const tally = kinds.get(kind) ?? { bots: 0, coins: 0, platinum: 0, items: 0 };
      tally.bots++;
      const containers = [player.getInventory?.(), player.getEquipment?.(), ...(player.getBanks?.() ?? []).slice(0, -1)];
      for (const container of containers) {
        for (const item of container?.getItems?.() ?? []) {
          const id = item?.getId?.() ?? -1;
          const amount = item?.getAmount?.() ?? 0;
          if (id < 0 || amount <= 0) continue;
          if (id === COINS) {
            if (inTotals) coins += amount;
            tally.coins += amount;
          } else if (id === TOKEN) {
            if (inTotals) platinum += amount;
            tally.platinum += amount;
          } else {
            if (inTotals) items.set(id, (items.get(id) ?? 0) + amount);
            const value = valueOf(id) * amount;
            if (inTotals) itemsValue += value;
            tally.items += value;
          }
        }
      }
      kinds.set(kind, tally);
    }
    // Server custom (kofi, 2026-11-25: "i dont think this is reflecting to the living world either"): the bots not in the
    // game too (the Living World background, breaks), from what the Living World knows they have (their logout or their
    // save, read a few a second in the background, plus what they got there).
    const add = (tally, inTotals, id, amount) => {
      if (id === COINS) {
        if (inTotals) coins += amount;
        tally.coins += amount;
      } else if (id === TOKEN) {
        if (inTotals) platinum += amount;
        tally.platinum += amount;
      } else {
        if (inTotals) items.set(id, (items.get(id) ?? 0) + amount);
        const value = valueOf(id) * amount;
        if (inTotals) itemsValue += value;
        tally.items += value;
      }
    };
    // Each window its own bots (Kofi: irons and GIMs are counted in ::ironwd and ::gimwd): ::wd the normal bots.
    const fitsProfile = (profile) => (filter === "iron" ? ["ironman", "hardcore"].includes(profile.mode)
      : filter === "gim" ? String(profile.mode ?? "").startsWith("group") : !profile.mode && profile.special !== "zezima");
    const roster = hub.roster ?? {};
    let background = 0;
    let pending = 0;
    for (const profile of [...(roster.bots ?? []), ...(roster.irons ?? []), ...(roster.gims ?? [])]) {
      if (!profile || !fitsProfile(profile) || records.get(String(profile.name).toLowerCase())?.player?.isRegistered?.()) continue;
      const have = hub.livingWorld?.wealthOf?.(profile) ?? null;
      if (!have) {
        pending++;
        continue;
      }
      background++;
      bots++;
      const kind = kindName(profile);
      const tally = kinds.get(kind) ?? { bots: 0, coins: 0, platinum: 0, items: 0 };
      tally.bots++;
      for (const [id, amount] of have) add(tally, true, id, amount);
      kinds.set(kind, tally);
    }
    // Group Ironman team banks (every member's bank is its team's): once a team, in ::gimwd.
    if (filter === "gim") {
      const tally = { bots: 0, coins: 0, platinum: 0, items: 0 };
      for (const team of hub.gimTeams ?? []) {
        for (const [id, amount] of hub.teamBank?.bankFor?.(`team${team.id}`)?.rows?.() ?? []) add(tally, true, id, amount);
      }
      if (tally.coins || tally.items) kinds.set("GIM team banks", tally);
    }
    const rows = [...items].map(([id, count]) => [id, String(ItemDefinition?.forId?.(id)?.getName?.() ?? `Item ${id}`), count, valueOf(id) * count])
      .sort((a, b) => b[3] - a[3] || b[2] - a[2]);
    const data = {
      type: "economy",
      bots,
      live: bots - background,
      background,
      pending,
      coins,
      platinum,
      platinumValue: platinum * 1000,
      itemsValue,
      total: coins + platinum * 1000 + itemsValue,
      distinctItems: rows.length,
      itemCount: rows.reduce((sum, row) => sum + row[2], 0),
      byKind: [...kinds].map(([kind, tally]) => [kind, tally.bots, tally.coins, tally.platinum, tally.items])
        .sort((a, b) => b[1] - a[1]),
      items: rows.slice(0, ECONOMY_ITEMS),
    };
    while (JSON.stringify(data).length > MAX_BYTES && data.items.length > 30) data.items.length = Math.floor(data.items.length * 0.8);
    economyCache.set(filter, { at: nowMs, data });
    return data;
  }

  // --- Group Ironman teams (::gimwd Teams tab): the teams, and one team's lookup with its shared bank ---
  const teamName = (id) => hub.gimTeams?.find((team) => team.id === Number(id))?.name ?? `Group ${id}`;
  const guidePrice = (id) => {
    const definition = core.ItemDefinition?.forId?.(id);
    const base = core.ItemDefinition?.forId?.(definition?.unNote?.() ?? id) ?? definition;
    return Math.max(0, Number(base?.getGuidePrice?.() ?? 0) || 0);
  };
  const itemName = (id) => String(core.ItemDefinition?.forId?.(id)?.getName?.() ?? `Item ${id}`);
  function teamMembers(team) {
    return (hub.roster?.gims ?? []).filter((profile) => profile && Number(profile.team) === team.id).map((profile) => {
      const record = records.get(String(profile.name).toLowerCase());
      const player = record?.player?.isRegistered?.() ? record.player : null;
      return {
        profile, player, record,
        name: profile.displayName ?? profile.name,
        combat: player ? hub.combatLevel?.(player) ?? 0 : Number(profile.combat ?? 0),
        total: player ? hub.totalLevel?.(player) ?? 0 : Number(profile.total ?? 0),
        doing: player ? doingOf(player, record)
          : hub.livingWorld?.inBackground?.(profile, Date.now()) ? `Living World: ${profile.lw?.doing?.label ?? "between jobs"}`
            : (profile.restUntil ?? 0) > Date.now() ? "on a break" : "offline",
        status: statusOf(profile, player),
      };
    });
  }
  function bankSummary(team) {
    const bank = hub.teamBank?.bankFor?.(`team${team.id}`);
    const rows = bank ? bank.rows() : [];
    let value = 0;
    let coins = 0;
    for (const [id, amount] of rows) {
      if (id === core.ItemIdentifiers.COINS) coins += amount;
      else value += guidePrice(id) * amount;
    }
    return { bank, rows, value, coins };
  }
  /**
   * Server custom (kofi, 2026-11-24): the Quests tab: what the bots online are questing now (by quest, how many), and
   * every quest the server has with how many of those bots haven't started it, have started it, and have finished it.
   * Only online bots: a quest's stage is read off the player. ::ironwd / ::gimwd count their own bots only.
   */
  let QuestRuntime = null;
  function questsOverview(filter = "all") {
    try {
      QuestRuntime ??= require("../../quests/QuestRuntime");
    } catch {
      QuestRuntime = null;
    }
    const matches = filter === "all" ? () => true : matcherFor(filter);
    const online = [...records.values()].filter((record) => record.player?.isRegistered?.() && !record.test && matches(record));
    const doing = new Map();
    for (const record of online) {
      if (record.doing?.group !== "quests") continue;
      const name = String(record.questStep ?? pretty(record.doing.activityId ?? "")).replace(/: .*$/, "").replace(/^quest /, "");
      doing.set(name, (doing.get(name) ?? 0) + 1);
    }
    // Server custom (kofi, 2026-11-25): the bots in the Living World background too (their quests from their capture and
    // what they've done there; what they're questing now).
    const nowMs = Date.now();
    const fitsProfile = (profile) => (filter === "iron" ? ["ironman", "hardcore"].includes(profile.mode)
      : filter === "gim" ? String(profile.mode ?? "").startsWith("group") : true);
    const roster = hub.roster ?? {};
    const background = [...(roster.bots ?? []), ...(roster.irons ?? []), ...(roster.gims ?? [])]
      .filter((profile) => profile && fitsProfile(profile) && Array.isArray(profile.lw?.quests) && hub.livingWorld?.inBackground?.(profile, nowMs));
    const backgroundDone = background.map((profile) => new Set(profile.lw.quests));
    for (const profile of background) {
      if (profile.lw.doing?.kind !== "quest") continue;
      const name = `${String(profile.lw.doing.label ?? "").replace(/^Questing: /, "")} (Living World)`;
      doing.set(name, (doing.get(name) ?? 0) + 1);
    }
    // The quests the bots' quest engine has a script for (Quests.PlayerBots.js), the rest marked "not for bots yet".
    const scripted = new Set((hub.questEngine?.scripts ?? []).map((script) => script.key));
    // Free-to-play quests come from Quests.plugin.js's F2P_QUESTS (folder names like "CooksAssistant"),
    // matched to a quest's key or name with case, spaces, punctuation, a leading "the" and a trailing "I" ignored.
    const squash = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^the/, "").replace(/i$/, ""); // "Dragon Slayer I" = DragonSlayer
    let free = new Set();
    try {
      free = new Set([...(require("../../quests/Quests.plugin.js").F2P_QUESTS ?? [])].map(squash));
    } catch {
      // no quest list: everything shows as members
    }
    const quests = (QuestRuntime?.getRegisteredQuests?.() ?? []).map((quest) => {
      let started = 0;
      let done = 0;
      for (const record of online) {
        try {
          if (quest.isComplete(record.player)) done++;
          else if (quest.isStarted(record.player)) started++;
        } catch {
          // a quest that can't read this player
        }
      }
      for (const set of backgroundDone) if (set.has(quest.key)) done++;
      // Scripted for live bots, or (members) done by bots in the Living World background.
      const members = !(free.has(squash(quest.key)) || free.has(squash(quest.name)));
      return [String(quest.name), online.length + background.length - started - done, started, done, scripted.has(quest.key) || (members && !!hub.livingWorld),
        !members];
    }).sort((a, b) => b[3] - a[3] || b[2] - a[2] || a[0].localeCompare(b[0]));
    return { type: "quests", online: online.length, background: background.length, doing: [...doing].sort((a, b) => b[1] - a[1]), quests };
  }
  function teamsList() {
    return {
      type: "teams",
      rows: (hub.gimTeams ?? []).map((team) => {
        const members = teamMembers(team);
        const { rows, value, coins } = bankSummary(team);
        // [id, name, size, online, total level (all members), average combat, bank kinds, bank value, coins]
        return [team.id, team.name, team.size, members.filter((member) => member.player).length,
          members.reduce((sum, member) => sum + member.total, 0),
          members.length ? Math.round(members.reduce((sum, member) => sum + member.combat, 0) / members.length) : 0,
          rows.length, value, coins];
      // Server custom (kofi, 2026-11-25): ranked by total level (the Teams tab shows #1, #2...).
      }).sort((a, b) => b[4] - a[4]),
    };
  }
  function teamLookup(id) {
    const team = (hub.gimTeams ?? []).find((entry) => entry.id === Number(id));
    if (!team) return { type: "team", id: Number(id), missing: true };
    const members = teamMembers(team);
    const { rows, value, coins } = bankSummary(team);
    const skillTotals = new Map();
    let xp = 0;
    for (const member of members) {
      const skills = member.player ? member.player.getSkillManager?.() : null;
      if (skills) for (const skill of core.Skill.values()) {
        const name = String(skill.getName?.() ?? "");
        if (!name || name === "Skill") continue;
        skillTotals.set(name, (skillTotals.get(name) ?? 0) + Number(skills.getMaxLevel?.(skill) ?? 0));
        xp += Math.floor(Number(skills.getExperience?.(skill) ?? 0) || 0);
      }
    }
    const bankRows = rows.map(([itemId, amount]) => [itemId, itemName(itemId), amount, guidePrice(itemId) * amount])
      .sort((a, b) => b[3] - a[3] || b[2] - a[2]);
    const data = {
      type: "team", id: team.id, name: team.name, size: team.size,
      online: members.filter((member) => member.player).length,
      totalLevel: members.reduce((sum, member) => sum + member.total, 0),
      xp,
      // [name, combat, total level, doing, online 1/0]
      // online: 1 live, 2 in the Living World background, 0 offline
      members: members.map((member) => [member.name, member.combat, member.total, member.doing, member.status]),
      // [skill, levels of the online members added up]
      skills: [...skillTotals],
      bankKinds: rows.length, bankValue: value, bankCoins: coins,
      // [item id, name, amount, GE value of them all], most valuable first
      bank: bankRows.slice(0, 400),
    };
    while (JSON.stringify(data).length > MAX_BYTES && data.bank.length > 50) data.bank.length = Math.floor(data.bank.length * 0.8);
    return data;
  }

  /** The last hour's incidents for one reason, task or 8x8 spot (Problems tab click-through), newest first. */
  function problemList(request, filter = "all") {
    const nowMs = Date.now();
    const by = ["reason", "task", "spot", "bot"].includes(request?.by) ? request.by : "reason";
    const value = String(request?.value ?? "");
    const irons = filter === "iron" || filter === "gim";
    const isIron = matcherFor(filter);
    const names = irons ? new Set([...records.values()].filter(isIron).flatMap((record) => [record.profile.name, record.profile.displayName].filter(Boolean))) : null;
    const spotOf = (entry) => `${Math.floor(entry.x / SQUARE) * SQUARE},${Math.floor(entry.y / SQUARE) * SQUARE},${entry.z}`;
    const matches = incidents.filter((entry) => nowMs - entry.at < HOUR_MS && (!names || names.has(entry.bot))
      && (by === "reason" ? entry.reason === value : by === "task" ? entry.task === value : by === "spot" ? spotOf(entry) === value : entry.bot === value));
    const rows = matches.slice().reverse().slice(0, 80).map((entry) => ({ ...entry, ago: Math.round((nowMs - entry.at) / 1000), at: undefined }));
    const data = { type: "problemlist", by, value, total: matches.length, rows };
    while (JSON.stringify(data).length > MAX_BYTES && data.rows.length > 5) data.rows.length = Math.floor(data.rows.length * 0.8);
    return data;
  }

  function send(player, data) {
    try {
      player.getSession?.()?.sendClientPacket?.(encode(CHANNEL, data));
    } catch (error) {
      log("watchdogs_send_failed", { error: String(error?.message ?? error) });
    }
  }

  function open(player, filter = viewers.get(player) ?? "all") {
    viewers.set(player, filter);
    send(player, payload(filter));
  }

  // Pushes to open windows: on change, at most once a second (and every 5 s anyway, for the clocks).
  const TaskBase = core.Task;
  let pushCostMs = 0;
  class WatchdogsPush extends TaskBase {
    constructor() {
      super(2, "progressive-watchdogs", false);
    }
    execute() {
      try {
        const nowMs = Date.now();
        for (const viewer of [...viewers.keys()]) if (!viewer?.isRegistered?.()) viewers.delete(viewer);
        if (!viewers.size) return;
        // Server custom (kofi, 2026-11-26, watchdog): a build that takes long waits longer before the next one (15x its
        // cost), so an open ::wd never costs more than ~7% of the server (it cost up to 368 ms a second with 3,500 bots).
        const gap = Math.max(PUSH_MS, Math.min(15000, pushCostMs * 15));
        if (nowMs - lastPush < gap || (!dirty && nowMs - lastPush < Math.max(5000, gap))) return;
        lastPush = nowMs;
        dirty = false;
        const built = new Map();
        for (const [viewer, filter] of viewers) {
          if (!built.has(filter)) built.set(filter, payload(filter));
          send(viewer, built.get(filter));
        }
        pushCostMs = Date.now() - nowMs;
      } catch (error) {
        log("watchdogs_push_failed", { error: String(error?.stack ?? error) });
      }
    }
  }
  (api.getTaskManager?.() ?? core.TaskManager).submit(new WatchdogsPush());

  /**
   * Server custom (kofi, 2026-11-26: "remove x cash button and a remove x items button, if i choose 1b worth of items have
   * it remove it from the non iron bots"): takes `amount` coins, or `amount` gp of items (GE value), off the normal bots
   * (not irons, GIMs or Zezima), in the game and in the Living World. Everyone loses the same share of what they have (so
   * the richest lose the most); a single item goes with that chance. Live bots lose it from bag and bank (never worn gear),
   * background bots at their next swap-in.
   */
  function removeWealth(player, request) {
    const kind = request?.kind === "items" ? "items" : "coins";
    const target = Math.floor(Number(request?.amount) || 0);
    const answer = (extra) => ({ type: "removed", kind, asked: target, ...extra });
    if (!viewers.has(player)) return answer({ error: "Open ::wd first." });
    if (!(target > 0)) return answer({ error: "Enter an amount above 0." });
    const EarnedGear = require("../lib/EarnedGear.PlayerBots");
    const { ItemIdentifiers, ItemDefinition } = core;
    const COINS = ItemIdentifiers.COINS;
    const TOKEN = ItemIdentifiers.PLATINUM_TOKEN;
    const price = new Map();
    const valueOf = (id) => {
      if (!price.has(id)) {
        const definition = ItemDefinition?.forId?.(id);
        const base = ItemDefinition?.forId?.(definition?.unNote?.() ?? id) ?? definition;
        price.set(id, Math.max(0, Number(base?.getGuidePrice?.() ?? 0) || 0));
      }
      return price.get(id);
    };
    const counts = (id) => (kind === "coins" ? id === COINS : id !== COINS && id !== TOKEN && valueOf(id) > 0);
    const worth = (id, amount) => (kind === "coins" ? amount : valueOf(id) * amount);
    const holders = [];
    const liveNames = new Set();
    for (const record of records.values()) {
      const bot = record.player;
      const profile = record.profile;
      if (!bot?.isRegistered?.() || record.test || record.self || !profile || profile.mode || profile.special === "zezima") continue;
      liveNames.add(String(profile.name).toLowerCase());
      const items = new Map();
      for (const container of [bot.getInventory?.(), ...(bot.getBanks?.() ?? []).slice(0, -1)]) {
        for (const item of container?.getItems?.() ?? []) {
          const id = item?.getId?.() ?? -1;
          const amount = item?.getAmount?.() ?? 0;
          if (id >= 0 && amount > 0) items.set(id, (items.get(id) ?? 0) + amount);
        }
      }
      holders.push({ items, take: (id, n) => EarnedGear.takeSome(bot, id, n) });
    }
    for (const profile of hub.roster?.bots ?? []) {
      if (!profile || profile.mode || profile.special === "zezima" || !profile.lw || liveNames.has(String(profile.name).toLowerCase())) continue;
      if (records.get(String(profile.name).toLowerCase())?.player?.isRegistered?.()) continue;
      const items = hub.livingWorld?.wealthOf?.(profile);
      if (!items || !hub.livingWorld?.takeAway) continue;
      holders.push({ items, take: (id, n) => hub.livingWorld.takeAway(profile, id, n) });
    }
    let pool = 0;
    for (const holder of holders) for (const [id, amount] of holder.items) if (counts(id)) pool += worth(id, amount);
    if (!(pool > 0)) return answer({ error: kind === "coins" ? "The normal bots have no coins." : "The normal bots have no items with a GE value." });
    const share = Math.min(1, target / pool);
    let removed = 0;
    let bots = 0;
    for (const holder of holders) {
      let hit = false;
      for (const [id, amount] of holder.items) {
        if (!counts(id)) continue;
        const exact = amount * share;
        const n = Math.min(amount, Math.floor(exact) + (Math.random() < exact - Math.floor(exact) ? 1 : 0));
        if (n <= 0) continue;
        let taken = 0;
        try { taken = Number(holder.take(id, n)) || 0; } catch { taken = 0; }
        if (taken > 0) {
          removed += worth(id, taken);
          hit = true;
        }
      }
      if (hit) bots++;
    }
    economyCache.clear();
    log("watchdogs_wealth_removed", { by: player.getUsername?.(), kind, asked: target, removed, bots, pool });
    return answer({ removed, bots, pool });
  }

  api.onCustomEvent?.("network:plugin-message", (event) => {
    if (event.channel !== CHANNEL) return;
    event.handled = true;
    const type = event.data?.type;
    if (type === "remove") {
      send(event.player, removeWealth(event.player, event.data));
      send(event.player, economy(viewers.get(event.player) ?? "all"));
      return;
    }
    if (type === "list") {
      const doing = event.data?.doing && typeof event.data.doing.value === "string"
        ? { kind: ["activity", "lwgroup", "lwactivity"].includes(event.data.doing.kind) ? event.data.doing.kind : "group", value: event.data.doing.value } : null;
      if (doing && doing.kind.startsWith("lw")) {
        send(event.player, livingList(doing, viewers.get(event.player) ?? "all"));
        return;
      }
      send(event.player, botList(String(event.data?.query ?? ""), doing));
      return;
    }
    if (type === "highscores") {
      send(event.player, highscores(String(event.data?.key ?? "overall"), viewers.get(event.player) ?? "all"));
      return;
    }
    if (type === "teams") {
      send(event.player, teamsList());
      return;
    }
    if (type === "problems") {
      send(event.player, problemList(event.data, viewers.get(event.player) ?? "all"));
      return;
    }
    if (type === "quests") {
      send(event.player, questsOverview(viewers.get(event.player) ?? "all"));
      return;
    }
    if (type === "team") {
      send(event.player, teamLookup(event.data?.id));
      return;
    }
    if (type === "economy") {
      send(event.player, economy(viewers.get(event.player) ?? "all"));
      return;
    }
    if (type === "close") viewers.delete(event.player);
    else if (type === "open" || type === "refresh") open(event.player);
  });
  api.onPlayerLogout?.(({ player }) => viewers.delete(player));

  api.registerCommand?.("watchdogs", ({ player }) => {
    open(player, "all");
  }, PlayerRights?.OWNER, "Live window of every progressive bot's decisions and watchdog problems");
  api.registerCommand?.("wd", ({ player }) => {
    open(player, "all");
  }, PlayerRights?.OWNER, "Watchdogs window (same as ::watchdogs)");
  api.registerCommand?.("ironwd", ({ player }) => {
    open(player, "iron");
  }, PlayerRights?.OWNER, "Watchdogs window for the ironman and hardcore ironman progressive bots only");
  // Server custom (kofi, 2026-11-23): the Group Ironman teams only, with a Teams tab (team lookup and shared bank).
  api.registerCommand?.("gimwd", ({ player }) => {
    open(player, "gim");
  }, PlayerRights?.OWNER, "Watchdogs window for the Group Ironman bot teams, with each team's lookup and shared bank");

  return { open };
}

module.exports = { registerWatchdogs };
