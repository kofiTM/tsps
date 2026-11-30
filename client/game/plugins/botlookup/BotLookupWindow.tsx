import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { PlayerAppearance } from "../../../rs/config/player/PlayerAppearance";
import { PlayerModelLoader } from "../../../rs/config/player/PlayerModelLoader";
import { Model2DRenderer } from "../../../ui/model/Model2DRenderer";
import { IndexType } from "../../../rs/cache/IndexType";
import { skillIconSprite } from "../../../rs/skill/skillIcons";
import { SKILL_NAME, SkillId } from "../../../rs/skill/skills";
import { SpriteLoader } from "../../../rs/sprite/SpriteLoader";
import { spriteToCanvas } from "../../../ui/item/ItemIcon";
import { ItemIconRenderer } from "../../../ui/item/ItemIconRenderer";
import type { OsrsClient } from "../../OsrsClient";
import type { BotLookupPlugin, LookupData, LookupTab, LootRow } from "./BotLookupPlugin";
import "./BotLookupWindow.css";

const COINS = 995;

/** The stats tab's layout: three columns, top to bottom. */
const SKILL_COLUMNS: SkillId[][] = [
    [SkillId.Attack, SkillId.Strength, SkillId.Defence, SkillId.Ranged, SkillId.Prayer, SkillId.Magic, SkillId.Runecraft, SkillId.Construction],
    [SkillId.Hitpoints, SkillId.Agility, SkillId.Herblore, SkillId.Thieving, SkillId.Crafting, SkillId.Fletching, SkillId.Slayer, SkillId.Hunter],
    [SkillId.Mining, SkillId.Smithing, SkillId.Fishing, SkillId.Cooking, SkillId.Firemaking, SkillId.Woodcutting, SkillId.Farming, SkillId.Sailing],
];

const SLOT_LABEL: Record<string, string> = {
    head: "Head", cape: "Cape", neck: "Neck", weapon: "Weapon", shield: "Shield", ammo: "Ammo",
    body: "Body", legs: "Legs", hands: "Hands", feet: "Feet", ring: "Ring",
};
const LEFT_SLOTS = ["head", "cape", "neck", "weapon", "shield", "ammo"];
const RIGHT_SLOTS = ["body", "legs", "hands", "feet", "ring"];

const number = (value: number) => Math.floor(value || 0).toLocaleString("en-GB");
function since(seconds: number): string {
    if (seconds < 0) return "";
    if (seconds < 60) return "just now";
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
}

// --- icons, decoded once per client ---
const spriteUrls = new Map<number, string>();
const itemUrls = new Map<number, string>();
const iconRenderers = new WeakMap<object, ItemIconRenderer>();

export function useSpriteUrl(client: OsrsClient, id: number): string | undefined {
    const [url, setUrl] = useState(() => spriteUrls.get(id));
    useEffect(() => {
        if (url || !client?.cacheSystem) return;
        try {
            const sprite = SpriteLoader.loadIntoIndexedSprite(client.cacheSystem.getIndex(IndexType.DAT2.sprites), id);
            if (!sprite) return;
            const data = spriteToCanvas(sprite).toDataURL();
            spriteUrls.set(id, data);
            setUrl(data);
        } catch {}
    }, [client, id, url]);
    return url;
}

export function useItemUrl(client: OsrsClient, itemId: number): string | undefined {
    const [url, setUrl] = useState(() => itemUrls.get(itemId));
    useEffect(() => {
        if (url || itemId < 0) return;
        const { objTypeLoader, modelLoader, textureLoader } = client;
        if (!objTypeLoader || !modelLoader || !textureLoader) return;
        try {
            let renderer = iconRenderers.get(objTypeLoader);
            if (!renderer) {
                renderer = new ItemIconRenderer(objTypeLoader, modelLoader, textureLoader, client.cacheSystem);
                iconRenderers.set(objTypeLoader, renderer);
            }
            const data = renderer.renderToCanvas(itemId, 1, { outline: 1, quantityMode: 0 })?.toDataURL();
            if (!data) return;
            itemUrls.set(itemId, data);
            setUrl(data);
        } catch {}
    }, [client, itemId, url]);
    return url;
}

export function itemName(client: OsrsClient, itemId: number): string {
    try {
        return client.objTypeLoader?.load?.(itemId)?.name || `Item ${itemId}`;
    } catch {
        return `Item ${itemId}`;
    }
}

export function ItemIcon({ client, itemId, size = 36 }: { client: OsrsClient; itemId: number; size?: number }): JSX.Element {
    const url = useItemUrl(client, itemId);
    return url ? <img className="bl-item-icon" src={url} width={size} height={(size * 32) / 36} alt="" /> : <span className="bl-item-icon" style={{ width: size }} />;
}

// --- tabs ---
function EquipmentSlot({ client, slot, itemId, amount }: { client: OsrsClient; slot: string; itemId: number; amount: number }): JSX.Element {
    return (
        <div className="bl-slot">
            <div className="bl-slot-box">{itemId >= 0 ? <ItemIcon client={client} itemId={itemId} /> : null}</div>
            <div className="bl-slot-text">
                <div className="bl-heading">{SLOT_LABEL[slot] ?? slot}</div>
                <div>{itemId >= 0 ? `${itemName(client, itemId)}${amount > 1 ? ` x${number(amount)}` : ""}` : "Empty"}</div>
            </div>
        </div>
    );
}

// --- the bot's model (server custom, kofi, 2026-11-23) ---
// Built like the equipment screen's player model (PlayerModelLoader + Model2DRenderer), standing.
const STAND_ANIMATION = 808;
const MODEL_WIDTH = 200;
const MODEL_HEIGHT = 300;
// Models stream in: redraw a few times after opening.
const MODEL_RETRY_MS = [250, 700, 1500, 3000, 6000];
const modelTools = new WeakMap<object, { loader: PlayerModelLoader; renderer: Model2DRenderer }>();
function modelToolsFor(client: OsrsClient): { loader: PlayerModelLoader; renderer: Model2DRenderer } | null {
    const { idkTypeLoader, objTypeLoader, modelLoader, textureLoader } = client as any;
    if (!idkTypeLoader || !objTypeLoader || !modelLoader || !textureLoader) return null;
    let tools = modelTools.get(objTypeLoader);
    if (!tools) {
        tools = {
            loader: new PlayerModelLoader(idkTypeLoader, objTypeLoader, modelLoader, textureLoader),
            renderer: new Model2DRenderer(objTypeLoader, modelLoader, textureLoader, client.seqTypeLoader, client.seqFrameLoader, client.skeletalSeqLoader),
        };
        modelTools.set(objTypeLoader, tools);
    }
    return tools;
}

function drawBotModel(client: OsrsClient, canvas: HTMLCanvasElement, look: NonNullable<LookupData["appearance"]>, yaw: number): boolean {
    const tools = modelToolsFor(client);
    if (!tools) return false;
    const appearance = new PlayerAppearance(look.gender as any, [...look.colors], [...look.kits], [...look.equip]);
    const model = tools.loader.buildStaticModelFromEquipment(appearance, appearance.equip);
    if (!model) return false;
    // Standing pose once its frame has streamed in; until then the model as built.
    let sequenceId: number | undefined;
    try {
        const sequence = client.seqTypeLoader?.load(STAND_ANIMATION);
        const frame = sequence?.frameIds?.[0];
        if (sequence && !sequence.isSkeletalSeq() && frame !== undefined && client.seqFrameLoader?.load(frame)) sequenceId = STAND_ANIMATION;
    } catch {}
    const rendered = tools.renderer.renderModelInstanceToCanvasExtents(model as any, {
        xan2d: 40, yan2d: yaw & 2047, zoom2d: 700, orthographic: true, sequenceId, sequenceFrame: sequenceId === undefined ? undefined : 0,
    });
    if (!rendered || rendered.canvas.width < 2 || rendered.canvas.height < 2) return false;
    // Fit the visible pixels (not the model's bounds) into the box, feet at the bottom.
    const source = rendered.canvas;
    const pixels = source.getContext("2d")?.getImageData(0, 0, source.width, source.height).data;
    if (!pixels) return false;
    let left = source.width, top = source.height, right = -1, bottom = -1;
    for (let y = 0; y < source.height; y++) {
        for (let x = 0; x < source.width; x++) {
            if (!pixels[(y * source.width + x) * 4 + 3]) continue;
            if (x < left) left = x;
            if (x > right) right = x;
            if (y < top) top = y;
            if (y > bottom) bottom = y;
        }
    }
    if (right < left || bottom < top) return false;
    const width = right - left + 1, height = bottom - top + 1;
    const scale = Math.min((MODEL_WIDTH - 8) / width, (MODEL_HEIGHT - 8) / height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(source, left, top, width, height, (MODEL_WIDTH - width * scale) / 2, MODEL_HEIGHT - 4 - height * scale, width * scale, height * scale);
    return true;
}

export function BotModel({ client, look }: { client: OsrsClient; look: NonNullable<LookupData["appearance"]> }): JSX.Element {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [yaw, setYaw] = useState(0);
    const [redraw, setRedraw] = useState(0);
    const drag = useRef<{ x: number; yaw: number } | null>(null);
    const key = JSON.stringify(look);
    useEffect(() => {
        const timers = MODEL_RETRY_MS.map((ms) => setTimeout(() => setRedraw((n) => n + 1), ms));
        return () => timers.forEach(clearTimeout);
    }, [key]);
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        try {
            drawBotModel(client, canvas, look, yaw);
        } catch {}
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [client, key, yaw, redraw]);
    return (
        <canvas
            ref={canvasRef}
            className="bl-model"
            width={MODEL_WIDTH}
            height={MODEL_HEIGHT}
            title="Drag to turn"
            onPointerDown={(event) => {
                drag.current = { x: event.clientX, yaw };
                event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
                if (drag.current) setYaw(drag.current.yaw - Math.round((event.clientX - drag.current.x) * 8));
            }}
            onPointerUp={() => (drag.current = null)}
        />
    );
}

function EquipmentTab({ client, data }: { client: OsrsClient; data: LookupData }): JSX.Element {
    const bySlot = new Map(data.equipment.map(([slot, id, amount]) => [slot, { id, amount }]));
    const column = (slots: string[]) => slots.map((slot) => {
        const entry = bySlot.get(slot) ?? { id: -1, amount: 0 };
        return <EquipmentSlot key={slot} client={client} slot={slot} itemId={entry.id} amount={entry.amount} />;
    });
    return (
        <div className="bl-equipment">
            <div className="bl-equipment-column">{column(LEFT_SLOTS)}</div>
            <div className="bl-equipment-summary">
                <div className="bl-model-area">{data.appearance ? <BotModel client={client} look={data.appearance} /> : null}</div>
                <div className="bl-summary-stats">
                    <div className="bl-heading">Combat level {data.combat}</div>
                    <div>Total level {number(data.totalLevel)}</div>
                    {data.cash && <div className="bl-summary-cash"><ItemIcon client={client} itemId={COINS} /> {number(data.cash.total)} coins</div>}
                    {data.goals && <div className="bl-summary-doing">{data.goals.activity}</div>}
                </div>
            </div>
            <div className="bl-equipment-column">{column(RIGHT_SLOTS)}</div>
        </div>
    );
}

function SkillCell({ client, skill, level, xp }: { client: OsrsClient; skill: SkillId; level: number; xp: number }): JSX.Element {
    const icon = useSpriteUrl(client, skillIconSprite(skill));
    return (
        <div className="bl-skill">
            <span className="bl-skill-icon">{icon && <img src={icon} alt="" />}</span>
            <span className="bl-skill-text">
                <span>{SKILL_NAME[skill]}</span>
                <span className="bl-dim">{number(xp)} XP</span>
            </span>
            <span className="bl-skill-level">{level}</span>
        </div>
    );
}

function SkillsTab({ client, data }: { client: OsrsClient; data: LookupData }): JSX.Element {
    const bySkill = new Map(data.skills.map(([id, level, xp]) => [id, { level, xp }]));
    return (
        <div>
            <div className="bl-totals">
                <span>Total level: {number(data.totalLevel)}</span>
                <span>Total XP: {number(data.totalXp)}</span>
            </div>
            <div className="bl-skills">
                {SKILL_COLUMNS.map((column, index) => (
                    <div key={index} className="bl-skill-column">
                        {column.map((skill) => {
                            const entry = bySkill.get(skill) ?? { level: skill === SkillId.Hitpoints ? 10 : 1, xp: 0 };
                            return <SkillCell key={skill} client={client} skill={skill} level={entry.level} xp={entry.xp} />;
                        })}
                    </div>
                ))}
            </div>
        </div>
    );
}

function QuestsTab({ data }: { data: LookupData }): JSX.Element {
    const { points, inProgress, completed } = data.quests;
    return (
        <div className="bl-text">
            <p className="bl-heading">Quest points: {points}</p>
            <p className="bl-heading">In progress ({inProgress.length})</p>
            {inProgress.length ? inProgress.map((name) => <div key={name}>{name}</div>) : <div className="bl-dim">None.</div>}
            <p className="bl-heading">Completed ({completed.length})</p>
            {completed.length ? completed.map((name) => <div key={name}>{name}</div>) : <div className="bl-dim">No completed quests.</div>}
        </div>
    );
}

function BossKcTab({ data }: { data: LookupData }): JSX.Element {
    const rows = data.bossKc ?? [];
    const total = rows.reduce((sum, [, count]) => sum + count, 0);
    return (
        <div className="bl-text">
            <p className="bl-heading">Boss kill counts: {number(total)} kills, {rows.length} bosses</p>
            <p className="bl-heading">Rare drops: {number(data.rareDrops ?? 0)}</p>
            <p className="bl-heading">Pets: {number((data.pets ?? []).length)}{(data.pets ?? []).length ? ` (${(data.pets ?? []).join(", ")})` : ""}</p>
            {rows.length ? (
                <div className="bl-kc">
                    {rows.map(([name, count]) => (
                        <div key={name} className="bl-kc-row"><span>{name}</span><span className="bl-kc-count">{number(count)}</span></div>
                    ))}
                </div>
            ) : <div className="bl-dim">No boss kills yet.</div>}
        </div>
    );
}

function GoalsTab({ data }: { data: LookupData }): JSX.Element {
    const goals = data.goals;
    if (!goals) return <NotABot />;
    return (
        <div className="bl-text">
            {goals.build && <div className="bl-heading">Build {goals.build}</div>}
            {goals.personality && <div className="bl-heading">{goals.longTerm ? "Personality " : ""}{goals.personality}</div>}
            <p className="bl-heading">Current activity</p>
            <div>{goals.activity}</div>
            {goals.current && <>
                <p className="bl-heading">Current goal</p>
                <div>{goals.current}</div>
            </>}
            {goals.longTerm && <>
                <p className="bl-heading">Long-term goal</p>
                <div>{goals.longTerm}{goals.longTermProgress ? ` (${goals.longTermProgress})` : ""}</div>
            </>}
            {(goals.details?.length ?? 0) > 0 && <>
                <p className="bl-heading">Details</p>
                {goals.details!.map((line) => <div key={line}>{line}</div>)}
            </>}
            {goals.recent.length > 0 && <>
                <p className="bl-heading">Recently</p>
                <div>{goals.recent.join(" > ")}</div>
            </>}
        </div>
    );
}

function LogTab({ data }: { data: LookupData }): JSX.Element {
    if (!data.log) return <NotABot />;
    return (
        <div className="bl-text">
            <p className="bl-heading">Recent activity</p>
            {data.log.length ? data.log.map(([seconds, text], index) => (
                <div key={index} className="bl-row"><span>{text}</span><span className="bl-dim">{since(seconds)}</span></div>
            )) : <div className="bl-dim">Nothing yet.</div>}
        </div>
    );
}

function LootTab({ client, rows, title, kills, empty }: { client: OsrsClient; rows?: LootRow[]; title: string; kills: string; empty: string }): JSX.Element {
    if (!rows) return <NotABot />;
    return (
        <div className="bl-text">
            <p className="bl-heading">{title}: last {rows.length} ({kills})</p>
            {rows.length ? rows.map(([itemId, amount, source, seconds, name], index) => (
                <div key={index} className="bl-loot-row">
                    {itemId >= 0 ? <ItemIcon client={client} itemId={itemId} size={27} /> : <span />}
                    <span className="bl-loot-name">{itemId >= 0 ? itemName(client, itemId) : name ?? "?"}{amount > 1 ? ` x${number(amount)}` : ""}</span>
                    <span className="bl-dim">{source}</span>
                    <span className="bl-dim">{since(seconds)}</span>
                </div>
            )) : <div className="bl-dim">{empty}</div>}
        </div>
    );
}

function PvpTab({ client, data }: { client: OsrsClient; data: LookupData }): JSX.Element {
    const pvp = data.pvp;
    if (!pvp) return <NotABot />;
    const ratio = pvp.deaths > 0 ? (pvp.kills / pvp.deaths).toFixed(2) : pvp.kills > 0 ? "Perfect" : "-";
    return (
        <div>
            <div className="bl-pvp-stats">
                <div><span className="bl-dim">Kills</span><span className="bl-kc-count">{number(pvp.kills)}</span></div>
                <div><span className="bl-dim">Deaths</span><span className="bl-kc-count">{number(pvp.deaths)}</span></div>
                <div><span className="bl-dim">K/D</span><span className="bl-kc-count">{ratio}</span></div>
                <div><span className="bl-dim">Streak</span><span className="bl-kc-count">{number(pvp.streak)}</span></div>
                <div><span className="bl-dim">Best streak</span><span className="bl-kc-count">{number(pvp.best)}</span></div>
                <div><span className="bl-dim">Made from PKing</span><span className="bl-kc-count">{number(pvp.made ?? 0)} gp</span></div>
                <div><span className="bl-dim">Lost to PKers</span><span className="bl-kc-count">{number(pvp.lost ?? 0)} gp</span></div>
            </div>
            {pvp.victims.length > 0 && (
                <div className="bl-text bl-pvp-victims">
                    <span className="bl-heading">Most killed: </span>
                    {pvp.victims.map(([name, count]) => `${name} (${number(count)})`).join(", ")}
                </div>
            )}
            <div className="bl-text bl-pvp-victims">
                <p className="bl-heading">Last {Math.min(10, pvp.recent?.length ?? 0)} kills</p>
                {(pvp.recent?.length ?? 0) > 0 ? pvp.recent!.map(([name, combat, seconds], index) => (
                    <div key={index} className="bl-row">
                        <span>{name}{combat > 0 ? <span className="bl-dim"> (level-{combat})</span> : null}</span>
                        <span className="bl-dim">{since(seconds)}</span>
                    </div>
                )) : <div className="bl-dim">No player kills yet.</div>}
            </div>
            <LootTab client={client} rows={data.pkLoot} title="PK loot" kills={`${number(pvp.kills)} players killed`} empty="Nothing taken from players yet." />
        </div>
    );
}

const GAME_NAMES: Record<string, string> = { dice: "55x2 dice", flowers: "Hot/cold flowers" };
/** "+12,000,000" / "-500,000", in green or red. */
function Money({ value }: { value: number }): JSX.Element {
    const sign = value > 0 ? "+" : value < 0 ? "-" : "";
    return <span className={value > 0 ? "bl-gain" : value < 0 ? "bl-loss" : undefined}>{sign}{number(Math.abs(value))}</span>;
}

/** Server custom (kofi, 2026-11-23): gambling bots' wins, losses and money made or lost (dice and flower hosts). */
function GambleTab({ data }: { data: LookupData }): JSX.Element {
    const gamble = data.gamble;
    if (!gamble) return <div className="bl-text bl-dim">No gambling yet.</div>;
    const rate = gamble.rounds > 0 ? `${Math.round((gamble.wins / gamble.rounds) * 100)}%` : "-";
    return (
        <div>
            <div className="bl-pvp-stats">
                <div><span className="bl-dim">{gamble.host ? "Games hosted" : "Rounds"}</span><span className="bl-kc-count">{number(gamble.rounds)}</span></div>
                <div><span className="bl-dim">Wins</span><span className="bl-kc-count">{number(gamble.wins)}</span></div>
                <div><span className="bl-dim">Losses</span><span className="bl-kc-count">{number(gamble.losses)}</span></div>
                <div><span className="bl-dim">Win rate</span><span className="bl-kc-count">{rate}</span></div>
                <div><span className="bl-dim">{gamble.net >= 0 ? "Money made" : "Money lost"}</span><span className="bl-kc-count"><Money value={gamble.net} /></span></div>
            </div>
            <div className="bl-text">
                {gamble.host && <div className="bl-dim">Host: wins and money are the house's side of each game.</div>}
                <div className="bl-row"><span>Total staked</span><span>{number(gamble.staked)}</span></div>
                <div className="bl-row"><span>Biggest win</span><span><Money value={gamble.biggestWin} /></span></div>
                <div className="bl-row"><span>Biggest loss</span><span><Money value={-gamble.biggestLoss} /></span></div>
                <div className="bl-row"><span>Games</span><span>{Object.entries(gamble.games).map(([game, count]) => `${GAME_NAMES[game] ?? game} ${number(count)}`).join(", ")}</span></div>
                <p className="bl-heading">Last {gamble.recent.length} rounds</p>
                {gamble.recent.map(([game, stake, won, net, seconds, other, detail], index) => (
                    <div key={index} className="bl-row">
                        <span>{won ? "Won" : "Lost"} <Money value={net} /> {detail ? <span className="bl-gamble-detail">{detail} </span> : null}<span className="bl-dim">({GAME_NAMES[game] ?? game}, staked {number(stake)}{other ? `, ${gamble.host ? "vs" : "at"} ${other}` : ""})</span></span>
                        <span className="bl-dim">{since(seconds)}</span>
                    </div>
                ))}
                <div className="bl-dim">Coins, with platinum tokens counted at 1,000 each.</div>
            </div>
        </div>
    );
}

function CashTab({ client, data }: { client: OsrsClient; data: LookupData }): JSX.Element {
    const cash = data.cash;
    if (!cash) return <NotABot />;
    return (
        <div className="bl-text">
            <div className="bl-cash-total"><ItemIcon client={client} itemId={COINS} /> {number(cash.total)} coins</div>
            <div className="bl-row"><span>Carried</span><span>{number(cash.carried)}</span></div>
            <div className="bl-row"><span>In the bank</span><span>{number(cash.banked)}</span></div>
            {cash.worn !== undefined && <div className="bl-row"><span>Worn and carried items (GE value)</span><span>{number(cash.worn)}</span></div>}
            <div className="bl-row"><span>Earned at the Grand Exchange</span><span>{number(cash.earned)}</span></div>
            <div className="bl-row"><span>Grand Exchange sales</span><span>{number(cash.sales)}</span></div>
        </div>
    );
}

/** OSRS stack text: 99,999 / 100K / 10M. */
export function stackText(amount: number): string {
    if (amount >= 10_000_000) return `${Math.floor(amount / 1_000_000)}M`;
    if (amount >= 100_000) return `${Math.floor(amount / 1000)}K`;
    return String(amount);
}

function InventoryTab({ client, data }: { client: OsrsClient; data: LookupData }): JSX.Element {
    const slots = data.inventory ?? [];
    const used = slots.filter(([id]) => id >= 0).length;
    return (
        <div className="bl-text">
            <p className="bl-heading">Inventory: {used} / 28</p>
            <div className="bl-inventory-grid">
                {Array.from({ length: 28 }, (_, index) => {
                    const [itemId, amount] = slots[index] ?? [-1, 0];
                    return (
                        <div key={index} className="bl-bank-slot" title={itemId >= 0 ? `${itemName(client, itemId)}${amount > 1 ? ` x${number(amount)}` : ""}` : ""}>
                            {itemId >= 0 && <ItemIcon client={client} itemId={itemId} />}
                            {itemId >= 0 && amount > 1 && <span className={`bl-bank-amount${amount >= 10_000_000 ? " bl-bank-amount-m" : amount >= 100_000 ? " bl-bank-amount-k" : ""}`}>{stackText(amount)}</span>}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

function BankTab({ client, data, plugin }: { client: OsrsClient; data: LookupData; plugin: BotLookupPlugin }): JSX.Element {
    const bank = data.bank;
    if (!bank) return <NotABot />;
    const worth = bank.reduce((sum, [id, amount, each]) => sum + (id === COINS ? amount : amount * each), 0);
    return (
        <div className="bl-text">
            <p className="bl-heading">Bank: {number(bank.length)} items, worth {number(worth)} coins (GE value)</p>
            <div className="bl-dim">{data.canSell ? "Click an item to delete it and add its GE value to their coins." : "Only owners can swap bank items for coins."}</div>
            {bank.length ? (
                <div className="bl-bank-grid">
                    {bank.map(([itemId, amount, each]) => {
                        const sellable = data.canSell === true && itemId !== COINS;
                        const title = `${itemName(client, itemId)}${amount > 1 ? ` x${number(amount)}` : ""}${itemId !== COINS ? `: ${number(amount * each)} coins` : ""}`;
                        return (
                            <button key={itemId} type="button" title={title} disabled={!sellable}
                                className={`bl-bank-slot${sellable ? " bl-bank-sellable" : ""}`}
                                onClick={() => sellable && plugin.sellBankItem(itemId)}>
                                <ItemIcon client={client} itemId={itemId} />
                                {amount > 1 && <span className={`bl-bank-amount${amount >= 10_000_000 ? " bl-bank-amount-m" : amount >= 100_000 ? " bl-bank-amount-k" : ""}`}>{stackText(amount)}</span>}
                            </button>
                        );
                    })}
                </div>
            ) : <div className="bl-dim">Their bank is empty.</div>}
            {(data.bankHidden ?? 0) > 0 && <div className="bl-dim">+{number(data.bankHidden!)} more items not shown.</div>}
        </div>
    );
}

function NotABot(): JSX.Element {
    return <div className="bl-text bl-dim">Only progressive bots keep this.</div>;
}

const TABS: [LookupTab, string, boolean][] = [
    ["equipment", "Equipment", false],
    ["inventory", "Inventory", false],
    ["skills", "Skills", false],
    ["quests", "Quests", false],
    ["bossKc", "Boss KC", false],
    ["goals", "Goals", true],
    ["log", "Log", true],
    ["loot", "Loot", true],
    ["bossLoot", "Boss loot", true],
    ["pkLoot", "PvP", true],
    ["gamble", "Gambling", true],
    ["cash", "Cash", true],
    ["bank", "Bank", true],
];

export function BotLookupWindow({ plugin }: { plugin: BotLookupPlugin }): JSX.Element | null {
    const subscribe = useCallback((listener: () => void) => plugin.subscribe(listener), [plugin]);
    const snapshot = useCallback(() => plugin.getState(), [plugin]);
    const state = useSyncExternalStore(subscribe, snapshot, snapshot);
    const data = state.data;
    if (!data) return null;
    const client = plugin.getClient();
    // Server custom (kofi, 2026-11-23): a gambling bot gets the Gambling tab in place of an empty PvP tab.
    const pvpEmpty = !((data.pvp?.kills ?? 0) || (data.pvp?.deaths ?? 0));
    const tabs = TABS.filter(([id, , botOnly]) => (!botOnly || data.bot)
        && (id !== "gamble" || !!data.gamble) && (id !== "pkLoot" || !data.gamble || !pvpEmpty));
    const tab = tabs.some(([id]) => id === state.tab) ? state.tab : "equipment";
    return (
        <div className="bl-backdrop">
            <div className="bl-window" role="dialog" aria-label={`Lookup - ${data.name}`} onMouseDown={(event) => event.stopPropagation()}>
                <div className="bl-title">
                    Lookup - {data.name}{state.gone ? " (logged out)" : ""}
                    {data.bot && data.canSell && (
                        <button type="button" className="wd-filter bl-follow"
                            onClick={() => (state.following === data.name ? plugin.unfollow() : plugin.follow(data.username ?? data.name))}>
                            {state.following === data.name ? "Stop following" : "Follow"}
                        </button>
                    )}
                    <button type="button" className="bl-close" aria-label="Close" onClick={() => plugin.close()}>X</button>
                </div>
                <div className="bl-tabs">
                    {tabs.map(([id, label]) => (
                        <button key={id} type="button" className={`bl-tab${id === tab ? " bl-tab-active" : ""}`} onClick={() => plugin.setTab(id)}>{label}</button>
                    ))}
                    <span className="bl-combat">Combat level {data.combat}</span>
                </div>
                <div className="bl-content">
                    {tab === "equipment" && <EquipmentTab client={client} data={data} />}
                    {tab === "inventory" && <InventoryTab client={client} data={data} />}
                    {tab === "skills" && <SkillsTab client={client} data={data} />}
                    {tab === "quests" && <QuestsTab data={data} />}
                    {tab === "bossKc" && <BossKcTab data={data} />}
                    {tab === "goals" && <GoalsTab data={data} />}
                    {tab === "log" && <LogTab data={data} />}
                    {tab === "loot" && <LootTab client={client} rows={data.loot} title="Monster drops" kills={`${number(data.kills ?? 0)} kills`} empty="No drops yet." />}
                    {tab === "bossLoot" && <LootTab client={client} rows={data.bossLoot} title="Boss drops" kills={`${number(data.bossKills ?? 0)} boss kills`} empty="No boss drops yet." />}
                    {tab === "pkLoot" && <PvpTab client={client} data={data} />}
                    {tab === "gamble" && <GambleTab data={data} />}
                    {tab === "cash" && <CashTab client={client} data={data} />}
                    {tab === "bank" && <BankTab client={client} data={data} plugin={plugin} />}
                </div>
            </div>
        </div>
    );
}
