import { createElement, Fragment, type ReactNode } from "react";
import { GameState } from "@runelite/api/GameState";
import type { GameStateChanged, PluginMessage } from "@runelite/api/events";
import { Plugin, type PluginDescriptor } from "@runelite/client/plugins/Plugin";
import { CLIENT_TOKEN, inject } from "@runelite/client/plugins/PluginInjector";
import { send } from "../../../network/serverConnection/connection/send";
import type { OsrsClient } from "../../OsrsClient";
import { BotLookupWindow } from "./BotLookupWindow";
import { FollowBar, WatchdogsWindow } from "./WatchdogsWindow";
import { addSpriteOverride } from "../../../widgets/gl/spriteOverrides";

/**
 * Server custom (kofi, 2026-11-24): the Auto-bossing orb's own pictures (the server's autoskill/bossOrb.js draws them
 * by these ids): its icon, crossed swords over a skull, and its red face. The PNGs are in public/tsps.
 */
const TSPS_SPRITES: Record<number, string> = { [-301]: "auto-bossing.png", [-302]: "auto-bossing-face.png" };
function addTspsSprites(): void {
    const base = (process.env.PUBLIC_URL ?? "").replace(/\/$/, "");
    for (const [id, file] of Object.entries(TSPS_SPRITES)) addSpriteOverride(Number(id), `${base}/tsps/${file}`);
}

export const LOOKUP_CHANNEL = "bot-lookup";
export const WATCHDOGS_CHANNEL = "bot-watchdogs";

/** ::watchdogs (server: plugins/bots/progressive/Watchdogs.PlayerBots.js). */
export type WatchdogsData = {
    type: "watchdogs";
    /** Window title ("Ironman watchdogs" for ::ironwd). */
    title?: string;
    /** ::gimwd: show the Teams tab. */
    teams?: boolean;
    online: number;
    members?: number;
    membersTotalLevel?: number;
    extra: string[];
    groups: [string, number][];
    activities: [string, number][];
    /** Newest first: [seconds ago, kind (plan | problem | quest | bank | info), bot, text]. */
    feed: [number, string, string, string][];
    hour: { total: number; reasons: [string, number][]; tasks: [string, number][] };
    /** [tile, problems, main reason] */
    worst: [string, number, string][];
    /** [bot, reason, x, y, time] */
    needs: [string, string, number, number, string][];
    allTime: { total: number; since: string };
    /** Server custom (kofi, 2026-11-25): the Living World tab (living/World.Living.js summary). */
    living?: LivingData | null;
};
/**
 * Server custom (kofi, 2026-11-25): Living World. rows: background bots [name, kind, doing, minutes left, XP waiting,
 * quests waiting, total level]; feed: [seconds ago, kind (job | quest | in | out | born), bot, text]; problems: [seconds ago, bot, text].
 */
/** Server custom (kofi, 2026-11-25): Living World bossing (Bossing.Living.js summary). */
export type LivingBossing = {
    hour: { kills: number; deaths: number; rares: number; capes: number; fails: number };
    bosses: [string, number, number][];
    slayers: number;
    solo: [string, string, number, number, number][];
    groups: [string, string, string[], number, number][];
    rares: [number, string, string, string][];
};
/**
 * Server custom (kofi, 2026-11-28: "add a wilderness section in ::wd"): the Living World's Wilderness (Pking.Living.js
 * summary). worlds: [world, bots in its Wilderness, fights going on]; pair: the standing high-risk pair [name, spot,
 * world (0: on the way), set, kills this trip, minutes left]; roamer: Oda [name, spot, world (0: at the bank), set,
 * kills this trip, kills in all, deaths, gp won]; rows: PKers out now [name, class and personality, spot, world, set,
 * kills this trip, gp of loot carried, minutes left]; top: [name, kills, deaths, gp won, best streak, skill]; kills:
 * [seconds ago, killer, victim, spot, world, gp of loot].
 */
export type LivingWilderness = {
    worlds: [number, number, number][]; max: number; perWorld: number; out: number; pkers: number; cast: number;
    /** Bots in the Wilderness that are not on a PK trip (their job is there), and where everyone is: [spot, PKers, others]. */
    others?: number; spots?: [string, number, number][];
    /** The fights going on: [world, attacker, defender, where, seconds left]. */
    fightsNow?: [number, string, string, string, number][];
    hour: { trips: number; fights: number; hunts?: number; kills: number; escapes: number; loot: number };
    pair: [string, string, number, string, number, number][];
    roamer?: [string, string, number, string, number, number, number, number] | null;
    rows: [string, string, string, number, string, number, number, number][];
    top: [string, number, number, number, number, number][];
    kills: [number, string, string, string, number, number][];
};
export type LivingData = {
    bossing?: LivingBossing | null;
    wilderness?: LivingWilderness | null;
    /** Server custom (kofi, 2026-11-26): Living World minigames (Minigames.Living.js summary). */
    minigames?: { totals: { void: number; eliteVoid: number; torso: number; pets: number; rares: number }; recent: [number, string, string, string][] } | null;
    caps: { normalLive: number; normalCap: number; geLive?: number; geCap?: number; alwaysLive: number; alwaysCap: number; teamsLive: number; teamsWanted: number; teamsTotal: number; accounts: number } | null;
    background: number; resting: number; waiting: number;
    engine: { avgMs: number; peakMs: number; methods: number };
    hour: { jobs: number; quests: number; swapsIn: number; swapsOut: number; born?: number; diaries?: number; ge?: number };
    rows: [string, string, string, number, number, number, number][];
    feed: [number, string, string, string][];
    problems: [number, string, string][];
};
export type WatchdogsTab = "live" | "problems" | "bots" | "all" | "economy" | "highscores" | "quests" | "teams" | "living";
/** Server custom (kofi, 2026-11-24): the Quests tab. quests: [name, not started, started, finished, bots can do it]. */
export type QuestsData = { type: "quests"; online: number; background?: number; doing: [string, number][]; quests: [string, number, number, number, boolean, boolean?][] };
/**
 * ::gimwd Teams tab (server custom, kofi, 2026-11-23): the Group Ironman bot teams.
 * rows: [id, name, size, online, total level (all members), average combat, bank item kinds, bank GE value, coins].
 */
export type TeamsData = { type: "teams"; rows: [number, string, number, number, number, number, number, number, number][] };
/** One team's lookup: members [name, combat, total level, doing, online 1/0], skills [skill, levels added up], bank [id, name, amount, value]. */
export type TeamData = {
    type: "team"; id: number; missing?: boolean; name: string; size: number; online: number; totalLevel: number; xp: number;
    members: [string, number, number, string, number][]; skills: [string, number][];
    bankKinds: number; bankValue: number; bankCoins: number; bank: [number, string, number, number][];
};
/**
 * ::wd Highscores (server custom, kofi, 2026-11-23). key: "Overall", a skill name or "money".
 * rows: [rank, name, level (money: coins earned), XP (money: GE sales), online 1/0].
 */
export type HighscoresData = { type: "highscores"; key: string; skills: string[]; ranked: number; rows: [number, string, number, number, number][];
    /** ::gimwd: each team size ranked on its own (5, 4, 3 and 2-man teams). */
    groups?: { size: number; ranked: number; rows: [number, string, number, number, number][] }[] | null };

/** Money and items over every progressive bot online (the "Money & items" tab). Totals can pass 2,147,483,647. */
export type EconomyData = {
    type: "economy"; bots: number; live?: number; background?: number; pending?: number; coins: number; platinum: number; platinumValue: number; itemsValue: number; total: number;
    distinctItems: number; itemCount: number;
    /** [kind, bots, coins, platinum tokens, items' GE value] */
    byKind: [string, number, number, number, number][];
    /** [item id, name, count, GE value of them all], most valuable first */
    items: [number, string, number, number][];
};

/** Server custom (kofi, 2026-11-26): the answer to Money & items' Remove (coins or items' GE value off the normal bots). */
export type RemovedData = { type: "removed"; kind: "coins" | "items"; asked: number; removed?: number; bots?: number; pool?: number; error?: string };

/** Every bot in the game (the "All bots" tab): [name, kind, combat level, what it is doing]. */
/** Bots tab (server custom, kofi, 2026-11-23): a task group or activity clicked, and the bots on it. */
export type BotDoing = { kind: "group" | "activity" | "lwgroup" | "lwactivity"; value: string };
export type BotListData = { type: "botlist"; total: number; shown: number; query: string; rows: [string, string, number, string][]; doing?: BotDoing };
/** Server custom (kofi, 2026-11-25): the Problems tab's click-through (a reason, task, spot or bot). */
export type ProblemPick = { by: "reason" | "task" | "spot" | "bot"; value: string };
export type ProblemRow = {
    ago: number; bot: string; reason: string; task: string; group: string | null; x: number; y: number; z: number;
    recovery: string | null; strike: number; to: string | null; why: string | null; quest: string | null; step: string | number | null;
    doingMinutes: number | null; stillMinutes: number | null; noXpMinutes: number | null; hp: number | null; slots: number | null;
    inCombat: boolean; interfaceOpen: number; error: string | null; frames: string[]; needsALook: boolean;
};
export type ProblemListData = { type: "problemlist"; by: ProblemPick["by"]; value: string; total: number; rows: ProblemRow[] };
const REFRESH_MS = 3000;

export type LookupTab = "equipment" | "inventory" | "skills" | "quests" | "bossKc" | "goals" | "log" | "loot" | "bossLoot" | "pkLoot" | "gamble" | "cash" | "bank";

/** [item id (-1 unknown), amount, source, seconds ago (-1 unknown), item name when the id is unknown] */
export type LootRow = [number, number, string, number, string?];

/** What the server sends (server: plugins/bots/progressive/Lookup.PlayerBots.js). */
export type LookupData = {
    type: "open";
    name: string;
    username?: string;
    bot: boolean;
    combat: number;
    /** [slot name, item id (-1 empty), amount] */
    equipment: [string, number, number][];
    /** The look for the Equipment tab's model (gender, 5 colours, 7 body kits, worn item id per slot). */
    appearance?: { gender: number; colors: number[]; kits: number[]; equip: number[] } | null;
    /** The bag, slot by slot: [item id (-1 empty), amount] */
    inventory?: [number, number][];
    /** [skill index (SkillId), level, xp] */
    skills: [number, number, number][];
    totalLevel: number;
    totalXp: number;
    quests: { points: number; inProgress: string[]; completed: string[] };
    /** [boss, kill count], most kills first (Boss Kill Log varps, boss bots' drop book, journal). */
    bossKc?: [string, number][];
    /** Server custom (kofi, 2026-11-26): the pets it has earned and how many rare drops it has had. */
    pets?: string[];
    rareDrops?: number;
    goals?: {
        build: string;
        personality: string;
        activity: string;
        current: string;
        longTerm: string;
        longTermProgress: string;
        recent: string[];
        details?: string[];
    };
    /** [seconds ago, text], newest first */
    log?: [number, string][];
    /** Newest first: monster drops, boss drops, and what it took from players it killed. */
    loot?: LootRow[];
    bossLoot?: LootRow[];
    pkLoot?: LootRow[];
    kills?: number;
    bossKills?: number;
    pkKills?: number;
    /** PvP record: kills, deaths to players, current and best streak, most-killed [name, kills]. */
    pvp?: { kills: number; deaths: number; streak: number; best: number; victims: [string, number][];
        /** gp made from PKing and gp lost to PKers, kept for good (server custom, kofi, 2026-11-28). */
        made?: number; lost?: number;
        /** The last 10 kills, newest first: [name, combat level, seconds ago]. */
        recent?: [string, number, number][] };
    /**
     * Dice/flower rounds (server custom, kofi, 2026-11-23): played, or hosted (`host`, the house's side). Money in
     * coins (platinum tokens at 1,000). recent, newest first: [game, stake, won 1/0, net, seconds ago, the other side].
     */
    gamble?: { host: boolean; rounds: number; wins: number; losses: number; staked: number; net: number;
        biggestWin: number; biggestLoss: number; games: Record<string, number>;
        recent: [string, number, number, number, number, string, string?][] } | null;
    cash?: { carried: number; banked: number; total: number; worn?: number; earned: number; sales: number };
    /** Bank contents in bank order: [item id, amount, GE value each]. */
    bank?: [number, number, number][];
    /** Items left out to fit the message. */
    bankHidden?: number;
    /** The viewer may swap bank items for coins (owner rights). */
    canSell?: boolean;
};

export type LookupState = {
    data?: LookupData; tab: LookupTab; gone: boolean; watch?: WatchdogsData; watchTab: WatchdogsTab; watchFilter: string;
    botList?: BotListData; botQuery: string; botDoing?: BotDoing; doingList?: BotListData; problemPick?: ProblemPick; problemList?: ProblemListData; highscoreKey?: string; highscores?: HighscoresData; economy?: EconomyData; itemQuery: string; removed?: RemovedData;
    /** ::gimwd: the teams, the team opened (its id) and its lookup. */
    teams?: TeamsData; teamId?: number; team?: TeamData; quests?: QuestsData;
    /** Server custom (kofi, 2026-11-25): the Living World tab's Bossing view (its button). */
    livingView?: "bossing" | "wilderness";
    /** The bot this player is following (Lookup's Follow), or undefined. */
    following?: string;
};

/**
 * Bot Lookup (server custom, kofi, 2026-11-22): right-click a player, Lookup (player slot 8), and
 * the server sends this window its equipment, skills and quests; progressive bots add their goals,
 * log, last 100 drops and cash. While open it asks for fresh data every few seconds.
 */
export class BotLookupPlugin extends Plugin {
    static descriptor: PluginDescriptor = {
        name: "Bot Lookup",
        description: "The Lookup window for players and progressive bots.",
        hidden: true,
        configKey: "botlookupplugin",
    };

    private readonly client = inject<OsrsClient>(CLIENT_TOKEN);
    private readonly listeners = new Set<() => void>();
    private state: LookupState = { tab: "equipment", gone: false, watchTab: "live", watchFilter: "all", botQuery: "", itemQuery: "" };
    private timer?: number;
    private listTimer?: number;

    getClient(): OsrsClient {
        return this.client;
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    getState(): LookupState {
        return this.state;
    }

    private update(next: Partial<LookupState>): void {
        this.state = { ...this.state, ...next };
        for (const listener of this.listeners) listener();
        // The "All bots" list refreshes while its tab is open.
        this.syncBotListTimer();
    }

    onPluginMessage(event: PluginMessage): void {
        if (event.channel === WATCHDOGS_CHANNEL) {
            const data = event.data as unknown as WatchdogsData | BotListData;
            if (data?.type === "watchdogs") this.update({ watch: data as WatchdogsData });
            else if (data?.type === "botlist") {
                const list = data as BotListData;
                // A Bots-tab list (one task's bots) or the All bots list.
                if (list.doing) {
                    const open = this.state.botDoing;
                    if (open && open.kind === list.doing.kind && open.value === list.doing.value) this.update({ doingList: list });
                } else this.update({ botList: list });
            }
            else if ((data as { type?: string })?.type === "problemlist") {
                const list = data as unknown as ProblemListData;
                const pick = this.state.problemPick;
                if (pick && pick.by === list.by && pick.value === list.value) this.update({ problemList: list });
            }
            else if ((data as { type?: string })?.type === "economy") this.update({ economy: data as unknown as EconomyData });
            else if ((data as { type?: string })?.type === "removed") this.update({ removed: data as unknown as RemovedData });
            else if ((data as { type?: string })?.type === "highscores") this.update({ highscores: data as unknown as HighscoresData });
            else if ((data as { type?: string })?.type === "teams") this.update({ teams: data as unknown as TeamsData });
            else if ((data as { type?: string })?.type === "quests") this.update({ quests: data as unknown as QuestsData });
            else if ((data as { type?: string })?.type === "team") {
                const team = data as unknown as TeamData;
                if (team.id === this.state.teamId) this.update({ team });
            }
            return;
        }
        if (event.channel !== LOOKUP_CHANNEL) return;
        const follow = event.data as unknown as { type?: string; following?: string | null };
        if (follow?.type === "follow") {
            this.update({ following: follow.following ?? undefined });
            return;
        }
        const data = event.data as unknown as LookupData | { type: "gone"; name?: string };
        if (data?.type === "open") {
            const sameTarget = this.state.data?.username === (data as LookupData).username;
            const tab = sameTarget ? this.state.tab : "equipment";
            this.update({ data: data as LookupData, tab, gone: false });
            this.startRefresh();
        } else if (data?.type === "gone" && this.state.data) {
            this.update({ gone: true });
        }
    }

    setTab(tab: LookupTab): void {
        this.update({ tab });
    }

    /** Follow this bot (owners): teleported to it, and back to it whenever more than 5 tiles away. */
    follow(name: string): void {
        send({ type: "plugin_message", payload: { channel: LOOKUP_CHANNEL, data: { type: "follow", name } } });
    }

    unfollow(): void {
        send({ type: "plugin_message", payload: { channel: LOOKUP_CHANNEL, data: { type: "unfollow" } } });
        this.update({ following: undefined });
    }

    /** The "All bots" tab: asks for the list (with the search) now and every few seconds while it is open. */
    setBotQuery(botQuery: string): void {
        this.update({ botQuery });
        this.requestBotList();
    }

    setItemQuery(itemQuery: string): void {
        this.update({ itemQuery });
    }

    /** Money & items: takes `amount` coins, or `amount` gp of items, off the normal bots (live and Living World). */
    removeWealth(kind: "coins" | "items", amount: number): void {
        this.update({ removed: undefined });
        send({ type: "plugin_message", payload: { channel: WATCHDOGS_CHANNEL, data: { type: "remove", kind, amount } } });
    }

    /** Highscores tab: which table ("Overall", a skill name or "money"). */
    setHighscoreKey(highscoreKey: string): void {
        this.update({ highscoreKey });
        this.requestBotList();
    }

    /** ::gimwd Teams tab: a team's lookup (undefined: back to the teams). */
    /** Living World tab: the Bossing view (undefined: back to the tab). Its data comes with every push. */
    showLivingView(livingView?: "bossing" | "wilderness"): void {
        this.update({ livingView });
    }

    showTeam(teamId?: number): void {
        this.update({ teamId, team: undefined });
        this.requestBotList();
    }

    /** Problems tab: every incident of the last hour for a reason, task, spot or bot (undefined: back to the counts). */
    showProblems(problemPick?: ProblemPick): void {
        this.update({ problemPick, problemList: undefined });
        if (problemPick) send({ type: "plugin_message", payload: { channel: WATCHDOGS_CHANNEL, data: { type: "problems", by: problemPick.by, value: problemPick.value } } });
    }

    /** Bots tab: the bots on a task group or activity (undefined: back to the counts). */
    showDoing(botDoing?: BotDoing): void {
        this.update({ botDoing, doingList: undefined });
        if (botDoing) this.requestBotList();
    }

    private requestBotList(): void {
        const tab = this.state.watchTab;
        const data = tab === "teams" ? (this.state.teamId !== undefined ? { type: "team", id: this.state.teamId } : { type: "teams" })
            : tab === "economy" ? { type: "economy" }
            : tab === "quests" ? { type: "quests" }
            : tab === "highscores" ? { type: "highscores", key: this.state.highscoreKey ?? "overall" }
            : tab === "bots" && this.state.botDoing ? { type: "list", query: "", doing: this.state.botDoing }
                : { type: "list", query: this.state.botQuery };
        send({ type: "plugin_message", payload: { channel: WATCHDOGS_CHANNEL, data } });
    }

    /** The "All bots" and "Money & items" tabs ask for their data while open. */
    private listTab?: WatchdogsTab;
    private syncBotListTimer(): void {
        const tab = this.state.watch !== undefined && (this.state.watchTab === "all" || this.state.watchTab === "economy" || this.state.watchTab === "highscores" || this.state.watchTab === "quests" || this.state.watchTab === "teams"
            || (this.state.watchTab === "bots" && this.state.botDoing !== undefined)) ? this.state.watchTab : undefined;
        if (tab !== this.listTab && this.listTimer !== undefined) {
            window.clearInterval(this.listTimer);
            this.listTimer = undefined;
        }
        this.listTab = tab;
        if (tab && this.listTimer === undefined) {
            this.requestBotList();
            this.listTimer = window.setInterval(() => this.requestBotList(), REFRESH_MS);
        }
    }

    setWatchTab(watchTab: WatchdogsTab): void {
        this.update({ watchTab });
    }

    setWatchFilter(watchFilter: string): void {
        this.update({ watchFilter });
    }

    /** Bank tab: the server deletes every `itemId` from the bot's bank and adds its GE value in coins. */
    sellBankItem(itemId: number): void {
        const data = this.state.data;
        if (!data?.canSell) return;
        // Gone at once; the server's fresh data follows.
        this.update({ data: { ...data, bank: data.bank?.filter(([id]) => id !== itemId) } });
        send({ type: "plugin_message", payload: { channel: LOOKUP_CHANNEL, data: { type: "bank-sell", name: data.username ?? data.name, id: itemId } } });
    }

    /** Opens a bot's Lookup (from the ::watchdogs window). */
    lookup(name: string): void {
        send({ type: "plugin_message", payload: { channel: LOOKUP_CHANNEL, data: { type: "open", name } } });
    }

    closeWatchdogs(): void {
        send({ type: "plugin_message", payload: { channel: WATCHDOGS_CHANNEL, data: { type: "close" } } });
        this.update({ watch: undefined });
    }

    close(): void {
        this.stopRefresh();
        this.update({ data: undefined, gone: false, tab: "equipment" });
    }

    private startRefresh(): void {
        if (this.timer !== undefined) return;
        this.timer = window.setInterval(() => {
            const data = this.state.data;
            if (!data) return this.stopRefresh();
            send({ type: "plugin_message", payload: { channel: LOOKUP_CHANNEL, data: { type: "refresh", name: data.username ?? data.name } } });
        }, REFRESH_MS);
    }

    private stopRefresh(): void {
        if (this.timer !== undefined) window.clearInterval(this.timer);
        this.timer = undefined;
    }

    onGameStateChanged(event: GameStateChanged): void {
        if (event.getGameState() !== GameState.LOGGED_IN) {
            this.close();
            this.update({ watch: undefined });
        }
    }

    protected async startUp(): Promise<void> {
        addTspsSprites();
    }

    protected async shutDown(): Promise<void> {
        this.close();
    }

    renderHud(): ReactNode {
        // The Lookup after the watchdogs window, so a bot opened from the feed sits on top.
        return createElement(Fragment, null,
            createElement(WatchdogsWindow, { plugin: this }),
            createElement(BotLookupWindow, { plugin: this }),
            createElement(FollowBar, { plugin: this }));
    }
}
