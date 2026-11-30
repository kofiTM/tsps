import { useCallback, useState, useSyncExternalStore } from "react";
import type { BotDoing, BotLookupPlugin, HighscoresData, LivingBossing, LivingData, LivingWilderness, ProblemPick, TeamData, WatchdogsData, WatchdogsTab } from "./BotLookupPlugin";
import { ItemIcon, stackText } from "./BotLookupWindow";
import "./BotLookupWindow.css";

const number = (value: number) => Math.floor(value || 0).toLocaleString("en-GB");
function since(seconds: number): string {
    if (seconds < 5) return "now";
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m`;
    return `${Math.floor(minutes / 60)}h`;
}

const KIND_LABEL: Record<string, string> = { plan: "task", problem: "problem", quest: "quest", bank: "bank", info: "event" };
const FILTERS: [string, string][] = [["all", "All"], ["problem", "Problems"], ["plan", "Tasks"], ["quest", "Quests"], ["bank", "Banking"], ["info", "Events"]];

/** Server custom (kofi, 2026-11-25): 1 live (green), 2 in the Living World background (blue), 0 offline (none). */
function StatusDot({ status, trailing }: { status: number | boolean; trailing?: boolean }): JSX.Element {
    const text = trailing ? "● " : "●";
    if (status === 1 || status === true) return <span className="wd-hs-online" title="Live in the game">{text}</span>;
    if (status === 2) return <span className="wd-hs-living" title="Playing in the Living World (background)">{text}</span>;
    return <span className="wd-hs-offline">{text}</span>;
}

function BotName({ plugin, name }: { plugin: BotLookupPlugin; name: string }): JSX.Element {
    return <button type="button" className="wd-bot" title={`Lookup ${name}`} onClick={() => plugin.lookup(name)}>{name}</button>;
}

function LiveTab({ plugin, data, filter }: { plugin: BotLookupPlugin; data: WatchdogsData; filter: string }): JSX.Element {
    const rows = filter === "all" ? data.feed : data.feed.filter(([, kind]) => kind === filter);
    return (
        <div>
            <div className="wd-filters">
                {FILTERS.map(([id, label]) => (
                    <button key={id} type="button" className={`wd-filter${id === filter ? " wd-filter-active" : ""}`} onClick={() => plugin.setWatchFilter(id)}>{label}</button>
                ))}
            </div>
            {rows.length ? rows.map(([seconds, kind, bot, text], index) => (
                <div key={index} className={`wd-row wd-${kind}`}>
                    <span className="bl-dim wd-time">{since(seconds)}</span>
                    <span className="wd-kind">{KIND_LABEL[kind] ?? kind}</span>
                    <BotName plugin={plugin} name={bot} />
                    <span className="wd-text">{text}</span>
                </div>
            )) : <div className="bl-dim">Nothing yet.</div>}
        </div>
    );
}

function Counts({ title, rows, onPick, pickTitle }: { title: string; rows: [string, number][]; onPick?: (label: string) => void; pickTitle?: string }): JSX.Element {
    return (
        <div className="wd-block">
            <p className="bl-heading">{title}</p>
            {rows.length ? rows.map(([label, count]) => (
                <div key={label} className="bl-row">
                    {onPick ? <button type="button" className="wd-bot" title={pickTitle ? `${pickTitle} ${label}` : `Bots on ${label}`} onClick={() => onPick(label)}>{label}</button> : <span>{label}</span>}
                    <span className="bl-kc-count">{number(count)}</span>
                </div>
            )) : <div className="bl-dim">None.</div>}
        </div>
    );
}

/** Server custom (kofi, 2026-11-23): the bots on one task group or activity; a name opens its Lookup. */
function DoingList({ plugin, doing }: { plugin: BotLookupPlugin; doing: BotDoing }): JSX.Element {
    const list = plugin.getState().doingList;
    return (
        <div className="bl-text">
            <div className="wd-search">
                <button type="button" className="wd-filter" onClick={() => plugin.showDoing(undefined)}>Back</button>
                <span className="bl-heading">{doing.kind.startsWith("lw") ? "Living World, " : ""}{doing.kind === "group" || doing.kind === "lwgroup" ? (doing.kind === "group" ? "Task group" : "task group") : (doing.kind === "activity" ? "Activity" : "activity")}: {doing.value}</span>
                <span className="bl-dim">{list ? `${number(list.shown)}${list.total > list.shown ? ` of ${number(list.total)}` : ""} bot${list.total === 1 ? "" : "s"}` : "Loading..."}</span>
            </div>
            {list?.rows.length ? list.rows.map(([name, kind, combat, what]) => (
                <div key={name} className="wd-allbots-row">
                    <BotName plugin={plugin} name={name} />
                    <span className="bl-dim">{kind}</span>
                    <span className="bl-dim">cb {combat}</span>
                    <span className="wd-text">{what}</span>
                </div>
            )) : <div className="bl-dim">{list ? "Nobody is on it right now." : ""}</div>}
        </div>
    );
}

/** Server custom (kofi, 2026-11-25): every incident behind a Problems tab count: who, what it was doing, where, why, the fix. */
function ProblemList({ plugin, pick }: { plugin: BotLookupPlugin; pick: ProblemPick }): JSX.Element {
    const list = plugin.getState().problemList;
    const label = pick.by === "reason" ? "Reason" : pick.by === "task" ? "Task" : pick.by === "spot" ? "Spot" : "Bot";
    const minutes = (value: number | null) => (value === null || value === undefined ? "?" : `${value} min`);
    return (
        <div className="bl-text">
            <div className="wd-search">
                <button type="button" className="wd-filter" onClick={() => plugin.showProblems(undefined)}>Back</button>
                <button type="button" className="wd-filter" onClick={() => plugin.showProblems(pick)}>Refresh</button>
                <span className="bl-heading">{label}: {pick.value}</span>
                <span className="bl-dim">{list ? `${number(list.total)} in the last hour${list.rows.length < list.total ? ` (newest ${list.rows.length} shown)` : ""}` : "Loading..."}</span>
            </div>
            {list?.rows.length ? list.rows.map((row, index) => (
                <div key={index} className="wd-problem">
                    <div className="bl-row">
                        <span className="bl-dim wd-time">{since(row.ago)}</span>
                        <BotName plugin={plugin} name={row.bot} />
                        <span className="wd-problem-reason">{row.reason}</span>
                        <span className="wd-text">doing {row.task}{row.group && row.group !== row.task ? ` (${row.group})` : ""} at {row.x},{row.y}{row.z ? `,${row.z}` : ""}</span>
                    </div>
                    {row.why ? <div className="wd-problem-line">Why: {row.why}{row.quest ? ` (quest ${row.quest}${row.step !== null && row.step !== undefined ? `, step ${row.step}` : ""})` : ""}</div> : null}
                    {row.frames.map((frame, frameIndex) => <div key={frameIndex} className="wd-problem-line bl-dim">{frame}</div>)}
                    <div className="wd-problem-line bl-dim">
                        On the task {minutes(row.doingMinutes)}, still {minutes(row.stillMinutes)}, no XP {minutes(row.noXpMinutes)}; HP {row.hp ?? "?"}, bag {row.slots ?? "?"}/28
                        {row.inCombat ? ", in combat" : ""}{row.interfaceOpen > 0 ? `, interface ${row.interfaceOpen} open` : ""}
                    </div>
                    <div className="wd-problem-line">Fix: {row.recovery ?? "none"}{row.to ? ` to ${row.to}` : ""}{row.strike ? ` (strike ${row.strike})` : ""}{row.needsALook ? ", needs a look" : ""}</div>
                    {row.error ? <div className="wd-problem-line wd-problem-reason">Error: {row.error}</div> : null}
                </div>
            )) : <div className="bl-dim">{list ? "None in the last hour." : ""}</div>}
        </div>
    );
}

function ProblemsTab({ plugin, data }: { plugin: BotLookupPlugin; data: WatchdogsData }): JSX.Element {
    const pick = plugin.getState().problemPick;
    if (pick) return <ProblemList plugin={plugin} pick={pick} />;
    return (
        <div className="bl-text">
            <p className="bl-heading">Last hour: {number(data.hour.total)} problems (all time {number(data.allTime.total)} since {data.allTime.since}). Click a reason, task or spot for every case.</p>
            <div className="wd-columns">
                <Counts title="By reason" rows={data.hour.reasons} pickTitle="Every problem:" onPick={(value) => plugin.showProblems({ by: "reason", value })} />
                <Counts title="By task" rows={data.hour.tasks} pickTitle="Every problem on" onPick={(value) => plugin.showProblems({ by: "task", value })} />
            </div>
            <p className="bl-heading">Worst spots (last hour, 8x8 tiles)</p>
            {data.worst.length ? data.worst.map(([tile, count, reason]) => (
                <div key={tile} className="bl-row">
                    <button type="button" className="wd-bot" title={`Every problem at ${tile}`} onClick={() => plugin.showProblems({ by: "spot", value: tile })}>{tile}</button>
                    <span className="bl-dim">{reason}</span><span className="bl-kc-count">{number(count)}</span>
                </div>
            )) : <div className="bl-dim">None.</div>}
            <p className="bl-heading">Needs a look (sent home after repeated trouble)</p>
            {data.needs.length ? data.needs.map(([bot, reason, x, y, time]) => (
                <div key={bot} className="bl-row"><BotName plugin={plugin} name={bot} /><span className="bl-dim">{reason} at {x},{y}</span><span className="bl-dim">{time}</span></div>
            )) : <div className="bl-dim">Nobody.</div>}
        </div>
    );
}

function BotsTab({ plugin, data }: { plugin: BotLookupPlugin; data: WatchdogsData }): JSX.Element {
    const doing = plugin.getState().botDoing;
    if (doing) return <DoingList plugin={plugin} doing={doing} />;
    const living = (data as unknown as { livingCounts?: { members: number; f2p: number; groups?: [string, number][]; activities?: [string, number][] } | null }).livingCounts ?? null;
    return (
        <div className="bl-text">
            <p className="bl-heading">{number(data.online)} progressive bots online{data.extra.length ? ` (+ ${data.extra.join(", ")})` : ""}</p>
            {data.members !== undefined ? (
                <p className="bl-heading">{number(data.members)} members ({data.membersTotalLevel ?? 200}+ total level), {number(Math.max(0, data.online - data.members))} F2P only
                    {(data as unknown as { livingCounts?: { members: number; f2p: number } }).livingCounts ? <span className="bl-dim"> (Living World: {number((data as unknown as { livingCounts: { members: number } }).livingCounts.members)} members, {number((data as unknown as { livingCounts: { f2p: number } }).livingCounts.f2p)} F2P)</span> : null}</p>
            ) : null}
            <p className="bl-heading">Live bots ({number(data.online)} in the game)</p>
            <div className="wd-columns">
                <Counts title="By task group" rows={data.groups} onPick={(value) => plugin.showDoing({ kind: "group", value })} />
                <Counts title="By activity" rows={data.activities} onPick={(value) => plugin.showDoing({ kind: "activity", value })} />
            </div>
            {/* Server custom (kofi, 2026-11-26 01:02): the Living World bots' tasks, apart from the live ones. */}
            {living?.groups ? (
                <>
                    <p className="bl-heading">Living World bots ({number(living.members + living.f2p)} playing in the background)</p>
                    <div className="wd-columns">
                        <Counts title="By task group" rows={living.groups} pickTitle="Living World bots on" onPick={(value) => plugin.showDoing({ kind: "lwgroup", value })} />
                        <Counts title="By activity (top 30)" rows={living.activities ?? []} pickTitle="Living World bots on" onPick={(value) => plugin.showDoing({ kind: "lwactivity", value })} />
                    </div>
                </>
            ) : null}
        </div>
    );
}

function AllBotsTab({ plugin, query }: { plugin: BotLookupPlugin; query: string }): JSX.Element {
    const list = plugin.getState().botList;
    return (
        <div className="bl-text">
            <div className="wd-search">
                <input className="wd-search-input" type="text" placeholder="Search name, kind or what it's doing"
                    value={query} onChange={(event) => plugin.setBotQuery(event.target.value)}
                    onKeyDown={(event) => event.stopPropagation()} onKeyUp={(event) => event.stopPropagation()} />
                <span className="bl-dim">{list ? `${number(list.shown)} of ${number(list.total)} bots${list.shown < list.total && !query ? " (search to see the rest)" : ""}` : "Loading..."}</span>
            </div>
            {list?.rows.length ? list.rows.map(([name, kind, combat, doing]) => (
                <div key={name} className="wd-allbots-row">
                    <BotName plugin={plugin} name={name} />
                    <span className="bl-dim">{kind}</span>
                    <span className="bl-dim">cb {combat}</span>
                    <span className="wd-text">{doing}</span>
                </div>
            )) : <div className="bl-dim">{list ? "No bots match." : ""}</div>}
        </div>
    );
}

/** "1b", "250m", "10k", "1,500,000" -> a number (0 when it isn't one). */
function parseGp(text: string): number {
    const match = /^\s*([\d,.]+)\s*([kmb]?)\s*$/i.exec(text);
    if (!match) return 0;
    const value = Number(match[1].replace(/,/g, ""));
    const times = { "": 1, k: 1e3, m: 1e6, b: 1e9 }[match[2].toLowerCase() as "" | "k" | "m" | "b"];
    return Number.isFinite(value) ? Math.floor(value * times) : 0;
}

/** Server custom (kofi, 2026-11-26): "remove x cash" and "remove x items" (GE value) off the normal bots, after a confirm. */
function RemoveWealth({ plugin }: { plugin: BotLookupPlugin }): JSX.Element {
    const [coinsText, setCoinsText] = useState("");
    const [itemsText, setItemsText] = useState("");
    const [confirm, setConfirm] = useState<"coins" | "items" | undefined>();
    const result = plugin.getState().removed;
    const amountOf = (kind: "coins" | "items") => parseGp(kind === "coins" ? coinsText : itemsText);
    const keys = { onKeyDown: (event: { stopPropagation(): void }) => event.stopPropagation(), onKeyUp: (event: { stopPropagation(): void }) => event.stopPropagation() };
    const row = (kind: "coins" | "items", label: string, text: string, setText: (value: string) => void) => (
        <div className="wd-remove-row">
            <input className="wd-search-input wd-remove-input" type="text" placeholder={kind === "coins" ? "e.g. 500m" : "e.g. 1b"} value={text}
                onChange={(event) => { setText(event.target.value); setConfirm(undefined); }} {...keys} />
            {confirm === kind ? (
                <>
                    <button type="button" className="wd-remove-button wd-remove-confirm" onClick={() => { plugin.removeWealth(kind, amountOf(kind)); setConfirm(undefined); setText(""); }}>
                        Confirm: remove {number(amountOf(kind))} {kind === "coins" ? "coins" : "gp of items"}
                    </button>
                    <button type="button" className="wd-remove-button" onClick={() => setConfirm(undefined)}>Cancel</button>
                </>
            ) : (
                <button type="button" className="wd-remove-button" disabled={amountOf(kind) <= 0} onClick={() => setConfirm(kind)}>{label}</button>
            )}
        </div>
    );
    return (
        <div className="wd-remove">
            <p className="bl-heading">Remove wealth from the normal bots (not irons, GIMs or Zezima; in the game and the Living World; everyone loses the same share; worn gear stays)</p>
            {row("coins", "Remove coins", coinsText, setCoinsText)}
            {row("items", "Remove items (GE value)", itemsText, setItemsText)}
            {result && (
                <p className={result.error ? "wd-remove-error" : "bl-dim"}>
                    {result.error ?? `Removed ${number(result.removed ?? 0)} ${result.kind === "coins" ? "coins" : "gp of items"} from ${number(result.bots ?? 0)} bots`
                        + ` (asked ${number(result.asked)} of ${number(result.pool ?? 0)}${(result.removed ?? 0) < result.asked * 0.98 ? "; some were spent or worn before it got there" : ""}).`}
                </p>
            )}
        </div>
    );
}

function EconomyTab({ plugin, query }: { plugin: BotLookupPlugin; query: string }): JSX.Element {
    const data = plugin.getState().economy;
    if (!data) return <div className="bl-text bl-dim">Counting...</div>;
    const wanted = query.trim().toLowerCase();
    const items = wanted ? data.items.filter(([, name]) => name.toLowerCase().includes(wanted)) : data.items;
    return (
        <div className="bl-text">
            <p className="bl-heading">{number(data.live ?? data.bots)} bots in the game{data.background ? ` + ${number(data.background)} in the Living World` : ""}{data.pending ? ` (${number(data.pending)} more still being counted)` : ""}: everything they carry, wear and bank (Zezima not counted in the totals)</p>
            <div className="wd-econ-totals">
                <div><span className="bl-dim">Coins</span><span className="bl-kc-count">{number(data.coins)}</span></div>
                <div><span className="bl-dim">Platinum tokens</span><span className="bl-kc-count">{number(data.platinum)} ({number(data.platinumValue)} gp)</span></div>
                <div><span className="bl-dim">Items (GE value)</span><span className="bl-kc-count">{number(data.itemsValue)}</span></div>
                <div><span className="bl-dim">Total wealth</span><span className="bl-kc-count">{number(data.total)}</span></div>
            </div>
            <p className="bl-heading">By bot type</p>
            {data.byKind.map(([kind, bots, coins, platinum, items]) => (
                <div key={kind} className="wd-econ-kind">
                    <span>{kind}</span><span className="bl-dim">{number(bots)} bots</span>
                    <span>{number(coins)} coins</span><span className="bl-dim">{number(platinum)} tokens</span><span>{number(items)} in items</span>
                </div>
            ))}
            <RemoveWealth plugin={plugin} />
            <div className="wd-search">
                <p className="bl-heading">Items: {number(data.itemCount)} of {number(data.distinctItems)} kinds</p>
                <input className="wd-search-input" type="text" placeholder="Search items" value={query}
                    onChange={(event) => plugin.setItemQuery(event.target.value)}
                    onKeyDown={(event) => event.stopPropagation()} onKeyUp={(event) => event.stopPropagation()} />
            </div>
            {items.length ? items.map(([id, name, count, value]) => (
                <div key={id} className="wd-econ-item">
                    <span>{name}</span><span className="bl-kc-count">{number(count)}</span><span className="bl-dim">{number(value)} gp</span>
                </div>
            )) : <div className="bl-dim">No items match{data.items.length < data.distinctItems ? " (only the most valuable are listed)" : ""}.</div>}
        </div>
    );
}

/** Server custom (kofi, 2026-11-23): ::gimwd Teams tab, the Group Ironman bot teams; a team opens its lookup. */
function TeamsTab({ plugin }: { plugin: BotLookupPlugin }): JSX.Element {
    const state = plugin.getState();
    if (state.teamId !== undefined) return <TeamView plugin={plugin} team={state.team} />;
    const data = state.teams;
    return (
        <div className="bl-text">
            <p className="bl-heading">Group Ironman teams: one shared bank each, no bank of their own. Click a team for its lookup.</p>
            <div className="wd-team-row wd-hs-head"><span>Team</span><span>Online</span><span>Total level</span><span>Avg combat</span><span>Bank</span><span>Bank value</span></div>
            {data?.rows.length ? data.rows.map(([id, name, size, online, total, combat, kinds, value, coins], rank) => (
                <div key={id} className="wd-team-row">
                    <button type="button" className="wd-bot" title={`${name}'s lookup`} onClick={() => plugin.showTeam(id)}>#{rank + 1} {name}</button>
                    <span>{number(online)} / {number(size)}</span>
                    <span>{number(total)}</span>
                    <span>{number(combat)}</span>
                    <span className="bl-dim">{number(kinds)} kinds</span>
                    <span>{number(value + coins)} gp</span>
                </div>
            )) : <div className="bl-dim">{data ? "No teams (bot-progressive.json gimTeams)." : "Loading..."}</div>}
        </div>
    );
}

function TeamView({ plugin, team }: { plugin: BotLookupPlugin; team?: TeamData }): JSX.Element {
    const client = plugin.getClient();
    const query = plugin.getState().itemQuery.trim().toLowerCase();
    if (!team) return <div className="bl-text bl-dim"><button type="button" className="wd-filter" onClick={() => plugin.showTeam(undefined)}>Back</button> Loading...</div>;
    if (team.missing) return <div className="bl-text bl-dim"><button type="button" className="wd-filter" onClick={() => plugin.showTeam(undefined)}>Back</button> That team is gone.</div>;
    const bank = query ? team.bank.filter(([, name]) => name.toLowerCase().includes(query)) : team.bank;
    return (
        <div className="bl-text">
            <div className="wd-search">
                <button type="button" className="wd-filter" onClick={() => plugin.showTeam(undefined)}>Back</button>
                <span className="bl-heading">{team.name}</span>
                <span className="bl-dim">{number(team.online)} of {number(team.size)} online</span>
            </div>
            <div className="wd-econ-totals">
                <div><span className="bl-dim">Total level (all)</span><span className="bl-kc-count">{number(team.totalLevel)}</span></div>
                <div><span className="bl-dim">XP (online)</span><span className="bl-kc-count">{number(team.xp)}</span></div>
                <div><span className="bl-dim">Bank value</span><span className="bl-kc-count">{number(team.bankValue)} gp</span></div>
                <div><span className="bl-dim">Coins</span><span className="bl-kc-count">{number(team.bankCoins)}</span></div>
            </div>
            <p className="bl-heading">Members</p>
            <div className="wd-hs-row wd-hs-head"><span>Online</span><span>Name</span><span>Combat / total</span><span>Doing</span></div>
            {team.members.map(([name, combat, total, doing, online]) => (
                <div key={name} className="wd-hs-row">
                    <span><StatusDot status={online} /></span>
                    <span><BotName plugin={plugin} name={name} /></span>
                    <span>{number(combat)} / {number(total)}</span>
                    <span className="wd-text">{doing}</span>
                </div>
            ))}
            {team.skills.length ? (
                <>
                    <p className="bl-heading">Skills (online members' levels added up)</p>
                    <div className="wd-team-skills">
                        {team.skills.map(([skill, level]) => <span key={skill}><span className="bl-dim">{skill}</span> {number(level)}</span>)}
                    </div>
                </>
            ) : null}
            <div className="wd-search">
                <p className="bl-heading">Team bank: {number(team.bankKinds)} kinds</p>
                <input className="wd-search-input" type="text" placeholder="Search the bank" value={plugin.getState().itemQuery}
                    onChange={(event) => plugin.setItemQuery(event.target.value)}
                    onKeyDown={(event) => event.stopPropagation()} onKeyUp={(event) => event.stopPropagation()} />
            </div>
            {bank.length ? (
                <div className="bl-bank-grid">
                    {bank.map(([itemId, name, amount, value]) => (
                        <div key={itemId} className="bl-bank-slot" title={`${name}${amount > 1 ? ` x${number(amount)}` : ""} (${number(value)} gp)`}>
                            <ItemIcon client={client} itemId={itemId} />
                            {amount > 1 && <span className={`bl-bank-amount${amount >= 10_000_000 ? " bl-bank-amount-m" : amount >= 100_000 ? " bl-bank-amount-k" : ""}`}>{stackText(amount)}</span>}
                        </div>
                    ))}
                </div>
            ) : <div className="bl-dim">{team.bank.length ? "Nothing matches." : "The team bank is empty."}</div>}
        </div>
    );
}

/** "Following X" with a way out, while Lookup's Follow is on. */
export function FollowBar({ plugin }: { plugin: BotLookupPlugin }): JSX.Element | null {
    const subscribe = useCallback((listener: () => void) => plugin.subscribe(listener), [plugin]);
    const snapshot = useCallback(() => plugin.getState(), [plugin]);
    const state = useSyncExternalStore(subscribe, snapshot, snapshot);
    if (!state.following) return null;
    return (
        <div className="wd-followbar" onMouseDown={(event) => event.stopPropagation()}>
            <span>Following <b>{state.following}</b></span>
            <button type="button" className="wd-filter" onClick={() => plugin.unfollow()}>Stop</button>
        </div>
    );
}

const TABS: [WatchdogsTab, string][] = [["live", "Live"], ["problems", "Problems"], ["bots", "Bots"], ["all", "All bots"], ["economy", "Money & items"], ["highscores", "Highscores"], ["quests", "Quests"], ["living", "Living World"]];

const LIVING_KIND: Record<string, string> = { job: "job", quest: "quest", in: "swap in", out: "swap out", born: "new", diary: "diary", ge: "GE" };
/**
 * Server custom (kofi, 2026-11-25): Living World. Who is live against the caps, who works in the background (and what
 * at), every swap in and out, background jobs and quests, and anything that went wrong.
 */
/**
 * Server custom (kofi, 2026-11-25 23:15): the Living World tab's Bossing view, opened by its button: totals, the bosses being
 * fought, who's on a trip, group runs and rare drops, each in its own table.
 */
function BossingView({ plugin, bossing }: { plugin: BotLookupPlugin; bossing?: LivingBossing | null }): JSX.Element {
    const back = <button type="button" className="wd-filter" onClick={() => plugin.showLivingView(undefined)}>Back</button>;
    if (!bossing) return <div className="bl-text bl-dim">{back} Bossing isn't running (or not loaded yet).</div>;
    const onTrips = bossing.solo.length + bossing.groups.reduce((sum, group) => sum + group[2].length, 0);
    return (
        <div className="bl-text">
            <div className="wd-search">{back}<span className="bl-heading">Living World bossing</span></div>
            <div className="wd-econ-totals">
                <div><span className="bl-dim">Kills this hour</span><span className="bl-kc-count">{number(bossing.hour.kills)}</span></div>
                <div><span className="bl-dim">Rare drops this hour</span><span className="bl-kc-count">{number(bossing.hour.rares)}</span></div>
                <div><span className="bl-dim">Deaths this hour</span><span className="bl-kc-count">{number(bossing.hour.deaths)}</span></div>
                <div><span className="bl-dim">Capes (failed attempts)</span><span className="bl-kc-count">{number(bossing.hour.capes)} ({number(bossing.hour.fails)})</span></div>
                <div><span className="bl-dim">Bossing now</span><span className="bl-kc-count">{number(onTrips)}</span></div>
                <div><span className="bl-dim">Group runs now</span><span className="bl-kc-count">{number(bossing.groups.length)}</span></div>
                <div><span className="bl-dim">On Slayer tasks</span><span className="bl-kc-count">{number(bossing.slayers)}</span></div>
            </div>
            <p className="bl-heading">Bosses being fought</p>
            <div className="wd-boss-row wd-hs-head"><span>Boss</span><span>Bots now</span><span>Kills this hour</span></div>
            {bossing.bosses.length ? bossing.bosses.map(([boss, bots, kills]) => (
                <div key={boss} className="wd-boss-row"><span>{boss}</span><span>{number(bots)}</span><span className="bl-kc-count">{number(kills)}</span></div>
            )) : <div className="bl-dim">Nobody bossing right now.</div>}
            <p className="bl-heading">On a trip</p>
            <div className="wd-boss-trip wd-hs-head"><span>Bot</span><span>Boss</span><span>Kills this trip</span><span>Time left</span></div>
            {bossing.solo.length ? bossing.solo.map(([bot, boss, kills, minutes, team]) => (
                <div key={`s${bot}`} className="wd-boss-trip">
                    <BotName plugin={plugin} name={bot} />
                    <span>{boss}{team > 1 ? <span className="bl-dim"> (group of {team})</span> : null}</span>
                    <span className="bl-kc-count">{number(kills)}</span>
                    <span className="bl-dim">{minutes > 0 ? `${minutes} min` : "finishing"}</span>
                </div>
            )) : <div className="bl-dim">Nobody on a solo trip right now.</div>}
            <p className="bl-heading">Group bossing</p>
            <div className="wd-boss-trip wd-hs-head"><span>Team</span><span>Boss</span><span>Kills</span><span>Time left</span></div>
            {bossing.groups.length ? bossing.groups.map(([team, boss, members, kills, minutes], index) => (
                <div key={`g${index}`} className="wd-boss-group">
                    <div className="wd-boss-trip">
                        <span>{team}</span><span>{boss}</span><span className="bl-kc-count">{number(kills)}</span>
                        <span className="bl-dim">{minutes > 0 ? `${minutes} min` : "finishing"}</span>
                    </div>
                    <div className="wd-boss-members">{members.map((name) => <BotName key={name} plugin={plugin} name={name} />)}</div>
                </div>
            )) : <div className="bl-dim">No group runs right now.</div>}
            <p className="bl-heading">Rare drops (last 6 hours)</p>
            <div className="wd-boss-trip wd-hs-head"><span>Bot</span><span>Drop</span><span>Boss</span><span>When</span></div>
            {bossing.rares.length ? bossing.rares.map(([seconds, bot, item, boss], index) => (
                <div key={`r${index}`} className="wd-boss-trip">
                    <BotName plugin={plugin} name={bot} />
                    <span className="wd-boss-rare">{item}</span>
                    <span>{boss}</span>
                    <span className="bl-dim">{since(seconds)} ago</span>
                </div>
            )) : <div className="bl-dim">None yet.</div>}
        </div>
    );
}

const gold = (value: number) => (value >= 1e9 ? `${(value / 1e9).toFixed(2)}b` : value >= 1e6 ? `${(value / 1e6).toFixed(1)}m`
    : value >= 1000 ? `${Math.round(value / 1000)}k` : `${Math.round(value || 0)}`);
/**
 * Server custom (kofi, 2026-11-28: "add a wilderness section in ::wd"): the Living World tab's Wilderness view, opened by
 * its button. The worlds (at most five, and only for bots in the Wilderness), Oda the roamer, the standing high-risk
 * pair, the PKers out now, the last kills and the top PKers.
 */
function WildernessView({ plugin, wilderness }: { plugin: BotLookupPlugin; wilderness?: LivingWilderness | null }): JSX.Element {
    const [openWorld, setOpenWorld] = useState<number | null>(null);
    const back = <button type="button" className="wd-filter" onClick={() => plugin.showLivingView(undefined)}>Back</button>;
    if (!wilderness) return <div className="bl-text bl-dim">{back} The Wilderness isn't running (or not loaded yet).</div>;
    const oda = wilderness.roamer ?? null;
    const fightsHere = (wilderness.fightsNow ?? []).filter((fight) => fight[0] === openWorld);
    return (
        <div className="bl-text">
            <div className="wd-search">{back}<span className="bl-heading">Living World Wilderness</span></div>
            <div className="wd-econ-totals">
                <div><span className="bl-dim">PKers out now</span><span className="bl-kc-count">{number(wilderness.out)}</span></div>
                <div><span className="bl-dim">Other bots in the Wilderness</span><span className="bl-kc-count">{number(wilderness.others ?? 0)}</span></div>
                <div><span className="bl-dim">Worlds open (of {number(wilderness.max)})</span><span className="bl-kc-count">{number(wilderness.worlds.length)}</span></div>
                <div><span className="bl-dim">PKers (born PKers)</span><span className="bl-kc-count">{number(wilderness.pkers)} ({number(wilderness.cast)})</span></div>
                <div><span className="bl-dim">Trips this hour</span><span className="bl-kc-count">{number(wilderness.hour.trips)}</span></div>
                <div><span className="bl-dim">Fights this hour</span><span className="bl-kc-count">{number(wilderness.hour.fights)}</span></div>
                <div><span className="bl-dim">Attacks on other bots this hour</span><span className="bl-kc-count">{number(wilderness.hour.hunts ?? 0)}</span></div>
                <div><span className="bl-dim">Kills (escapes) this hour</span><span className="bl-kc-count">{number(wilderness.hour.kills)} ({number(wilderness.hour.escapes)})</span></div>
                <div><span className="bl-dim">Loot this hour</span><span className="bl-kc-count">{gold(wilderness.hour.loot)}</span></div>
            </div>
            <p className="bl-heading">Worlds (each holds {number(wilderness.perWorld)}; world 1 is the game and fills first)</p>
            {wilderness.worlds.length ? wilderness.worlds.map(([world, bots, fights]) => (
                <div key={`w${world}`} className="bl-row"><button type="button" className="wd-filter" onClick={() => setOpenWorld(openWorld === world ? null : world)}>World {world}{openWorld === world ? " (hide)" : ""}</button><span className="bl-dim">{number(bots)} in its Wilderness</span><span className="bl-kc-count">{number(fights)} fight{fights === 1 ? "" : "s"} now</span></div>
            )) : <div className="bl-dim">Nobody is in the Wilderness, so no world is open.</div>}
            {openWorld !== null ? <p className="bl-heading">Fights going on in World {openWorld}</p> : null}
            {openWorld !== null && !fightsHere.length ? <div className="bl-dim">No fight in this world right now.</div> : null}
            {openWorld !== null ? fightsHere.map(([, attacker, defender, where, seconds], index) => (
                <div key={`f${index}`} className="wd-row wd-quest">
                    <BotName plugin={plugin} name={attacker} />
                    <span className="bl-dim">attacked</span>
                    <BotName plugin={plugin} name={defender} />
                    <span className="wd-text">at {where}{seconds > 0 ? `, ${seconds}s left` : ""}</span>
                </div>
            )) : null}
            {wilderness.spots?.length ? <p className="bl-heading">Where they are</p> : null}
            {(wilderness.spots ?? []).map(([spot, pkersThere, othersThere]) => (
                <div key={`s${spot}`} className="bl-row"><span>{spot}</span><span className="bl-dim">{number(pkersThere)} PKer{pkersThere === 1 ? "" : "s"}</span><span className="bl-kc-count">{number(othersThere)} other bot{othersThere === 1 ? "" : "s"}</span></div>
            ))}
            <p className="bl-heading">Oda, the roamer</p>
            {oda ? (
                <div>
                    <div className="wd-row wd-quest">
                        <BotName plugin={plugin} name={oda[0]} />
                        <span className="wd-text">{oda[1]}{oda[2] ? ` (World ${oda[2]})` : ""}{oda[3] ? `, in ${oda[3]}` : ""}</span>
                    </div>
                    <div className="bl-dim">{number(oda[4])} kill{oda[4] === 1 ? "" : "s"} this trip · {number(oda[5])} kills, {number(oda[6])} deaths, {gold(oda[7])} won in all</div>
                </div>
            ) : <div className="bl-dim">Not born yet (he is the first account born after the PKers went in).</div>}
            <p className="bl-heading">The standing high-risk pair</p>
            {wilderness.pair.length ? wilderness.pair.map(([bot, spot, world, set, kills, minutes]) => (
                <div key={`e${bot}`} className="wd-allbots-row">
                    <BotName plugin={plugin} name={bot} />
                    <span className="bl-dim">{spot}{world ? ` (World ${world})` : " (on the way)"}</span>
                    <span className="wd-text">{set} · {number(kills)} kill{kills === 1 ? "" : "s"}{minutes > 0 ? `, ${minutes} min left` : ""}</span>
                </div>
            )) : <div className="bl-dim">Nobody out right now.</div>}
            <p className="bl-heading">Out now (most kills first)</p>
            {wilderness.rows.length ? wilderness.rows.map(([bot, kind, spot, world, set, kills, loot, minutes]) => (
                <div key={`o${bot}`} className="wd-allbots-row">
                    <BotName plugin={plugin} name={bot} />
                    <span className="bl-dim">{kind}</span>
                    <span className="bl-dim">{spot} (World {world})</span>
                    <span className="wd-text">{set} · {number(kills)} kill{kills === 1 ? "" : "s"}{loot > 0 ? `, carrying ${gold(loot)}` : ""}{minutes > 0 ? `, ${minutes} min left` : ""}</span>
                </div>
            )) : <div className="bl-dim">Nobody out right now.</div>}
            <p className="bl-heading">Last kills</p>
            {wilderness.kills.length ? wilderness.kills.map(([seconds, killer, victim, spot, world, loot], index) => (
                <div key={`k${index}`} className="wd-row wd-quest">
                    <span className="bl-dim wd-time">{since(seconds)}</span>
                    <BotName plugin={plugin} name={killer} />
                    <span className="wd-text">killed {victim} at {spot} (World {world}){loot > 0 ? `, ${gold(loot)} of loot` : ""}</span>
                </div>
            )) : <div className="bl-dim">No kills yet.</div>}
            <p className="bl-heading">Top PKers</p>
            {wilderness.top.length ? wilderness.top.map(([bot, kills, deaths, won, best, skill]) => (
                <div key={`t${bot}`} className="wd-allbots-row">
                    <BotName plugin={plugin} name={bot} />
                    <span className="bl-dim">skill {number(skill)}</span>
                    <span className="wd-text">{number(kills)} kills, {number(deaths)} deaths, best streak {number(best)}, {gold(won)} won</span>
                </div>
            )) : <div className="bl-dim">Nobody has a kill yet.</div>}
        </div>
    );
}

/** Server custom (kofi, 2026-11-25): the Living World tab's Bossing and Group bossing sections. */
function BossingSections({ plugin, bossing }: { plugin: BotLookupPlugin; bossing: LivingBossing }): JSX.Element {
    return (
        <>
            <p className="bl-heading">Bossing</p>
            <p className="bl-dim">Last hour: {number(bossing.hour.kills)} kills, {number(bossing.hour.deaths)} deaths, {number(bossing.hour.rares)} rare drops, {number(bossing.hour.capes)} capes ({number(bossing.hour.fails)} failed attempts). {number(bossing.slayers)} on Slayer tasks now.</p>
            {bossing.bosses.length ? bossing.bosses.map(([boss, bots, kills]) => (
                <div key={boss} className="bl-row"><span>{boss}</span><span className="bl-dim">{number(bots)} bot{bots === 1 ? "" : "s"} now</span><span className="bl-kc-count">{number(kills)} kills this hour</span></div>
            )) : <div className="bl-dim">Nobody bossing right now.</div>}
            {bossing.solo.map(([bot, boss, kills, minutes, team]) => (
                <div key={`s${bot}`} className="wd-allbots-row">
                    <BotName plugin={plugin} name={bot} />
                    <span className="bl-dim">{boss}{team > 1 ? ` (group of ${team})` : ""}</span>
                    <span className="wd-text">{number(kills)} kill{kills === 1 ? "" : "s"} this trip{minutes > 0 ? `, ${minutes} min left` : ""}</span>
                </div>
            ))}
            {bossing.rares.length ? <p className="bl-heading">Rare drops</p> : null}
            {bossing.rares.map(([seconds, bot, item, boss], index) => (
                <div key={`r${index}`} className="wd-row wd-quest">
                    <span className="bl-dim wd-time">{since(seconds)}</span>
                    <BotName plugin={plugin} name={bot} />
                    <span className="wd-text">{item} from {boss}</span>
                </div>
            ))}
            <p className="bl-heading">Group bossing</p>
            {bossing.groups.length ? bossing.groups.map(([team, boss, members, kills, minutes], index) => (
                <div key={`g${index}`} className="wd-problem">
                    <div className="bl-row"><span>{team}: {boss}</span><span className="bl-dim">{number(kills)} kills{minutes > 0 ? `, ${minutes} min left` : ""}</span></div>
                    <div className="wd-problem-line">{members.map((name) => <BotName key={name} plugin={plugin} name={name} />)}</div>
                </div>
            )) : <div className="bl-dim">No group runs right now.</div>}
        </>
    );
}

function LivingTab({ plugin, living }: { plugin: BotLookupPlugin; living?: LivingData | null }): JSX.Element {
    if (!living) return <div className="bl-dim">Living World is off (or not loaded yet).</div>;
    if (plugin.getState().livingView === "bossing") return <BossingView plugin={plugin} bossing={living.bossing} />;
    if (plugin.getState().livingView === "wilderness") return <WildernessView plugin={plugin} wilderness={living.wilderness} />;
    const caps = living.caps;
    return (
        <div className="bl-text">
            {caps ? (
                <>
                    <p className="bl-heading">Live: {number(caps.normalLive)} / {number(caps.normalCap)} normal bots, {number(caps.geLive ?? 0)} / {number(caps.geCap ?? 0)} GE visitors, {number(caps.alwaysLive)} / {number(caps.alwaysCap)} irons, GIMs and Zezima ({caps.teamsLive} of {caps.teamsTotal} GIM teams, {caps.teamsWanted} always in)</p>
                    <p className="bl-heading">Background: {number(living.background)} working, {number(living.resting)} on a break, {number(living.waiting)} waiting for a live session first ({number(caps.accounts)} accounts)</p>
                    {living.minigames ? <p className="bl-heading">Minigames: {number(living.minigames.totals.void)} with void ({number(living.minigames.totals.eliteVoid)} elite), {number(living.minigames.totals.torso)} Fighter torsos, {number(living.minigames.totals.pets)} pets, {number(living.minigames.totals.rares)} rare drops</p> : null}
                </>
            ) : <p className="bl-heading">Background: {number(living.background)} working, {number(living.resting)} on a break, {number(living.waiting)} waiting</p>}
            <p className="bl-dim">Last hour: {number(living.hour.jobs)} background jobs, {number(living.hour.quests)} quests, {number(living.hour.swapsIn)} swapped in, {number(living.hour.swapsOut)} swapped out{living.hour.diaries ? `, ${number(living.hour.diaries)} diary tiers` : ""}{living.hour.ge ? `, ${number(living.hour.ge)} wanting the GE` : ""}{living.hour.born ? `, ${number(living.hour.born)} new accounts` : ""}. Engine {living.engine.avgMs} ms a tick (peak {living.engine.peakMs} ms), {living.engine.methods} methods.</p>
            {living.problems.length ? (
                <>
                    <p className="bl-heading">Problems</p>
                    {living.problems.map(([seconds, bot, text], index) => (
                        <div key={`p${index}`} className="wd-row wd-problem">
                            <span className="bl-dim wd-time">{since(seconds)}</span>
                            <span className="wd-kind">problem</span>
                            <BotName plugin={plugin} name={bot} />
                            <span className="wd-text">{text}</span>
                        </div>
                    ))}
                </>
            ) : null}
            {living.bossing ? (
                <div className="wd-search">
                    <button type="button" className="wd-filter wd-filter-active" onClick={() => plugin.showLivingView("bossing")}>Bossing</button>
                    <span className="bl-dim">{number(living.bossing.hour.kills)} kills, {number(living.bossing.hour.rares)} rare drops this hour; {number(living.bossing.groups.length)} group runs and {number(living.bossing.slayers)} Slayer tasks now</span>
                </div>
            ) : null}
            {living.wilderness ? (
                <div className="wd-search">
                    <button type="button" className="wd-filter wd-filter-active" onClick={() => plugin.showLivingView("wilderness")}>Wilderness</button>
                    <span className="bl-dim">{number(living.wilderness.out)} PKers and {number(living.wilderness.others ?? 0)} other bots in {number(living.wilderness.worlds.length)} world{living.wilderness.worlds.length === 1 ? "" : "s"}; {number(living.wilderness.hour.kills)} kills and {gold(living.wilderness.hour.loot)} of loot this hour</span>
                </div>
            ) : null}
            <p className="bl-heading">In the background now (most XP waiting first)</p>
            {living.rows.length ? living.rows.map(([name, kind, doing, minutes, xp, quests, total]) => (
                <div key={name} className="wd-allbots-row">
                    <BotName plugin={plugin} name={name} />
                    <span className="bl-dim">{kind}</span>
                    <span className="bl-dim">total {number(total)}</span>
                    <span className="wd-text">{doing}{minutes > 0 ? ` (${minutes} min left)` : ""} · +{number(xp)} XP{quests ? `, ${quests} quest${quests === 1 ? "" : "s"}` : ""} waiting</span>
                </div>
            )) : <div className="bl-dim">Nobody in the background yet.</div>}
            <p className="bl-heading">Recent</p>
            {living.feed.length ? living.feed.map(([seconds, kind, bot, text], index) => (
                <div key={`f${index}`} className={`wd-row wd-${kind === "quest" ? "quest" : kind === "in" || kind === "out" ? "bank" : "info"}`}>
                    <span className="bl-dim wd-time">{since(seconds)}</span>
                    <span className="wd-kind">{LIVING_KIND[kind] ?? kind}</span>
                    <BotName plugin={plugin} name={bot} />
                    <span className="wd-text">{text}</span>
                </div>
            )) : <div className="bl-dim">Nothing yet.</div>}
        </div>
    );
}

/** Server custom (kofi, 2026-11-24): what the bots are questing now, and every quest's not started / started / done. */
function QuestsTab({ plugin }: { plugin: BotLookupPlugin }): JSX.Element {
    const data = plugin.getState().quests;
    if (!data) return <div className="bl-text bl-dim">Loading...</div>;
    return (
        <div className="bl-text">
            <p className="bl-heading">Questing now ({number(data.online)} live{data.background ? `, ${number(data.background)} in the Living World` : ""})</p>
            {data.doing.length ? data.doing.map(([name, count]) => (
                <div key={name} className="wd-quest-now"><span>{name}</span><span className="bl-num">{number(count)}</span></div>
            )) : <div className="bl-dim">No bot is on a quest right now.</div>}
            {([["Free quests", true], ["Members quests", false]] as [string, boolean][]).map(([title, free]) => {
                const list = data.quests.filter((quest) => Boolean(quest[5]) === free);
                return (
                    <div key={title}>
                        <p className="bl-heading">{title} ({number(list.length)}, live{data.background ? " and Living World" : ""} bots{free && data.background ? "; free quests are done live only" : ""})</p>
                        <div className="wd-quest-row wd-hs-head"><span>Quest</span><span>Not started</span><span>Started</span><span>Finished</span></div>
                        {list.map(([name, notStarted, started, done, scripted]) => (
                            <div key={name} className="wd-quest-row">
                                <span title={scripted ? "Bots can do this quest" : "Bots can't do this quest yet"}>{name}{scripted ? "" : <span className="bl-dim"> (not for bots yet)</span>}</span>
                                <span>{number(notStarted)}</span>
                                <span>{number(started)}</span>
                                <span>{number(done)}</span>
                            </div>
                        ))}
                    </div>
                );
            })}
        </div>
    );
}

/** Server custom (kofi, 2026-11-23): RuneScape-style highscores over every progressive bot, and money earned. */
function HighscoresTab({ plugin }: { plugin: BotLookupPlugin }): JSX.Element {
    const state = plugin.getState();
    const data = state.highscores;
    const key = data?.key ?? "Overall";
    const money = key === "money";
    const choices = ["Overall", ...(data?.skills ?? []), "money"];
    // Server custom (kofi, 2026-11-25 23:42): one table, or one per team size (::gimwd).
    const table = (rows: HighscoresData["rows"]): JSX.Element => (
        <>
            <div className="wd-hs-row wd-hs-head">
                <span>Rank</span><span>Name</span><span>{money ? "Earned" : key === "Overall" ? "Total level" : "Level"}</span><span>{money ? "GE sales" : "XP"}</span>
            </div>
            {rows.length ? rows.map(([rank, name, level, xp, online]) => (
                <div key={`${rank}:${name}`} className="wd-hs-row">
                    <span className="bl-dim">{number(rank)}</span>
                    <span><StatusDot status={online} trailing /><BotName plugin={plugin} name={name} /></span>
                    <span>{number(level)}</span>
                    <span>{number(xp)}</span>
                </div>
            )) : <div className="bl-dim">Nobody yet.</div>}
        </>
    );
    return (
        <div className="wd-highscores">
            <div className="wd-hs-skills">
                {choices.map((choice) => (
                    <button key={choice} type="button" className={`wd-hs-skill${choice.toLowerCase() === key.toLowerCase() ? " wd-hs-active" : ""}`}
                        onClick={() => plugin.setHighscoreKey(choice)}>{choice === "money" ? "Money earned" : choice}</button>
                ))}
            </div>
            <div className="bl-text">
                <p className="bl-heading">{money ? "Money earned (Grand Exchange)" : `${key} highscores`}{data ? ` - ${number(data.ranked)} ranked` : ""}</p>
                {data?.groups?.length ? data.groups.map((group) => (
                    <div key={group.size} className="wd-hs-group">
                        <p className="bl-heading">{`${group.size}-man teams - ${number(group.ranked)} ranked`}</p>
                        {table(group.rows)}
                    </div>
                )) : data ? table(data.rows) : <div className="bl-dim">Loading...</div>}
                <div className="bl-dim"><span className="wd-hs-online">●</span> live in the game, <span className="wd-hs-living">●</span> playing in the Living World (background, levels update as it plays). No dot: offline or on a break, levels from its last session.</div>
            </div>
        </div>
    );
}

export function WatchdogsWindow({ plugin }: { plugin: BotLookupPlugin }): JSX.Element | null {
    const subscribe = useCallback((listener: () => void) => plugin.subscribe(listener), [plugin]);
    const snapshot = useCallback(() => plugin.getState(), [plugin]);
    const state = useSyncExternalStore(subscribe, snapshot, snapshot);
    const data = state.watch;
    if (!data) return null;
    return (
        <div className="bl-backdrop">
            <div className="bl-window wd-window" role="dialog" aria-label="Watchdog" onMouseDown={(event) => event.stopPropagation()}>
                <div className="bl-title">
                    {data.title ?? "Watchdog"}
                    <button type="button" className="bl-close" aria-label="Close" onClick={() => plugin.closeWatchdogs()}>X</button>
                </div>
                <div className="bl-tabs">
                    {[...TABS, ...(data.teams ? [["teams", "Teams"] as [WatchdogsTab, string]] : [])].map(([id, label]) => (
                        <button key={id} type="button" className={`bl-tab${id === state.watchTab ? " bl-tab-active" : ""}`} onClick={() => plugin.setWatchTab(id)}>{label}</button>
                    ))}
                    <span className="bl-combat">{number(data.online)} online, {number(data.hour.total)} problems this hour</span>
                </div>
                <div className="bl-content">
                    {state.watchTab === "live" && <LiveTab plugin={plugin} data={data} filter={state.watchFilter} />}
                    {state.watchTab === "problems" && <ProblemsTab plugin={plugin} data={data} />}
                    {state.watchTab === "bots" && <BotsTab plugin={plugin} data={data} />}
                    {state.watchTab === "all" && <AllBotsTab plugin={plugin} query={state.botQuery} />}
                    {state.watchTab === "economy" && <EconomyTab plugin={plugin} query={state.itemQuery} />}
                    {state.watchTab === "highscores" && <HighscoresTab plugin={plugin} />}
                    {state.watchTab === "quests" && <QuestsTab plugin={plugin} />}
                    {state.watchTab === "teams" && data.teams && <TeamsTab plugin={plugin} />}
                    {state.watchTab === "living" && <LivingTab plugin={plugin} living={data.living} />}
                </div>
            </div>
        </div>
    );
}
