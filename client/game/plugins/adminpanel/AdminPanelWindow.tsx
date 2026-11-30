import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type DragEvent, type MouseEvent } from "react";
import { IndexType } from "../../../rs/cache/IndexType";
import { skillIconSprite } from "../../../rs/skill/skillIcons";
import type { SkillId } from "../../../rs/skill/skills";
import { SpriteLoader } from "../../../rs/sprite/SpriteLoader";
import { spriteToCanvas } from "../../../ui/item/ItemIcon";
import { ItemIconRenderer } from "../../../ui/item/ItemIconRenderer";
import { NpcModelLoader } from "../../../rs/config/npctype/NpcModelLoader";
import { Model2DRenderer } from "../../../ui/model/Model2DRenderer";
import type { OsrsClient } from "../../OsrsClient";
import type { AdminPanelPlugin, AdminRow, AdminState, AdminView } from "./AdminPanelPlugin";
import { loadTeleports, type TeleportSection } from "./teleportCatalog";
import "./AdminPanelWindow.css";

/** The equipment tab's slot tile (sprite 170, RuneLite's EQUIPMENT_SLOT_TILE). */
const SLOT_TILE_SPRITE = 170;

// --- icons, decoded once per client (as the Lookup window does) ---
const spriteUrls = new Map<number, string>();
const itemUrls = new Map<number, string>();
const iconRenderers = new WeakMap<object, ItemIconRenderer>();

function useSpriteUrl(client: OsrsClient, id: number | undefined): string | undefined {
    const [url, setUrl] = useState(() => (id === undefined ? undefined : spriteUrls.get(id)));
    useEffect(() => {
        if (id === undefined || id < 0) return;
        const known = spriteUrls.get(id);
        if (known) {
            setUrl(known);
            return;
        }
        if (!client?.cacheSystem) return;
        try {
            const sprite = SpriteLoader.loadIntoIndexedSprite(client.cacheSystem.getIndex(IndexType.DAT2.sprites), id);
            if (!sprite) return;
            const data = spriteToCanvas(sprite).toDataURL();
            spriteUrls.set(id, data);
            setUrl(data);
        } catch {}
    }, [client, id]);
    return url;
}

function useItemUrl(client: OsrsClient, itemId: number | undefined): string | undefined {
    const [url, setUrl] = useState(() => (itemId === undefined ? undefined : itemUrls.get(itemId)));
    useEffect(() => {
        if (itemId === undefined || itemId < 0) {
            setUrl(undefined);
            return;
        }
        const known = itemUrls.get(itemId);
        if (known) {
            setUrl(known);
            return;
        }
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
    }, [client, itemId]);
    return url;
}

function ItemIcon({ client, itemId, size = 36 }: { client: OsrsClient; itemId?: number; size?: number }): JSX.Element {
    const url = useItemUrl(client, itemId);
    return url
        ? <img className="ap-item" src={url} width={size} height={(size * 32) / 36} alt="" draggable={false} />
        : <span className="ap-item" style={{ width: size, height: (size * 32) / 36 }} />;
}

function Sprite({ client, id, className }: { client: OsrsClient; id?: number; className?: string }): JSX.Element | null {
    const url = useSpriteUrl(client, id);
    return url ? <img className={className} src={url} alt="" draggable={false} /> : null;
}

/** OSRS stack text: 99,999 / 100K / 10M, and its colour. */
function stack(amount: number): [string, string] {
    if (amount >= 10_000_000) return [`${Math.floor(amount / 1_000_000)}M`, "ap-amount-m"];
    if (amount >= 100_000) return [`${Math.floor(amount / 1000)}K`, "ap-amount-k"];
    return [String(amount), ""];
}

const stop = (event: { stopPropagation(): void }) => event.stopPropagation();

function matches(row: AdminRow, query: string): boolean {
    const text = `${row.name} ${row.detail ?? ""} ${row.terms ?? ""}`.toLowerCase();
    return text.includes(query.trim().toLowerCase());
}

/** What a list shows: with a search, every matching entry (closed sections too); without, the open ones. */
function shownRows(rows: AdminRow[], query: string): AdminRow[] {
    if (query.trim()) return rows.filter((row) => !row.header && !row.toggle && matches(row, query));
    return rows.filter((row) => !row.searchOnly);
}

// --- an NPC's model, as the Lookup window draws a player's (server custom, kofi, 2026-11-23) ---
const NPC_MODEL_SIZE = { width: 120, height: 150 };
// Models stream in: redraw a few times after a new NPC is picked.
const NPC_MODEL_RETRY_MS = [200, 600, 1400, 3000];
const npcTools = new WeakMap<object, { loader: NpcModelLoader; renderer: Model2DRenderer }>();

function npcToolsFor(client: OsrsClient): { loader: NpcModelLoader; renderer: Model2DRenderer } | null {
    const c = client as any;
    if (!c.npcTypeLoader || !c.modelLoader || !c.textureLoader || !c.objTypeLoader) return null;
    let tools = npcTools.get(c.npcTypeLoader);
    if (!tools) {
        tools = {
            loader: new NpcModelLoader(c.npcTypeLoader, c.modelLoader, c.textureLoader, c.seqTypeLoader, c.seqFrameLoader, c.skeletalSeqLoader, c.varManager),
            renderer: new Model2DRenderer(c.objTypeLoader, c.modelLoader, c.textureLoader, c.seqTypeLoader, c.seqFrameLoader, c.skeletalSeqLoader),
        };
        npcTools.set(c.npcTypeLoader, tools);
    }
    return tools;
}

/** Draws the NPC standing (its idle pose once that has streamed in), fitted to the canvas. */
function drawNpc(client: OsrsClient, canvas: HTMLCanvasElement, npcId: number, yaw: number): boolean {
    const tools = npcToolsFor(client);
    const type = (client as any).npcTypeLoader?.load?.(npcId);
    if (!tools || !type) return false;
    const model = tools.loader.getModel(type, -1, -1);
    if (!model) return false;
    let sequenceId: number | undefined;
    try {
        const idle = type.idleSeqId;
        const sequence = idle >= 0 ? client.seqTypeLoader?.load(idle) : undefined;
        const frame = sequence?.frameIds?.[0];
        if (sequence && !sequence.isSkeletalSeq() && frame !== undefined && client.seqFrameLoader?.load(frame)) sequenceId = idle;
    } catch {}
    const rendered = tools.renderer.renderModelInstanceToCanvasExtents(model as any, {
        xan2d: 40, yan2d: yaw & 2047, zoom2d: 700, orthographic: true, sequenceId, sequenceFrame: sequenceId === undefined ? undefined : 0,
    } as any);
    if (!rendered || rendered.canvas.width < 2 || rendered.canvas.height < 2) return false;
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
    const scale = Math.min((NPC_MODEL_SIZE.width - 6) / width, (NPC_MODEL_SIZE.height - 6) / height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(source, left, top, width, height, (NPC_MODEL_SIZE.width - width * scale) / 2,
        NPC_MODEL_SIZE.height - 3 - height * scale, width * scale, height * scale);
    return true;
}

function NpcModel({ client, npcId }: { client: OsrsClient; npcId: number }): JSX.Element {
    const canvas = useRef<HTMLCanvasElement>(null);
    const [yaw, setYaw] = useState(0);
    const [redraw, setRedraw] = useState(0);
    const drag = useRef<{ x: number; yaw: number } | null>(null);
    useEffect(() => {
        setYaw(0);
        const timers = NPC_MODEL_RETRY_MS.map((ms) => setTimeout(() => setRedraw((n) => n + 1), ms));
        return () => timers.forEach(clearTimeout);
    }, [npcId]);
    useEffect(() => {
        if (!canvas.current) return;
        try {
            const ctx = canvas.current.getContext("2d");
            if (!drawNpc(client, canvas.current, npcId, yaw)) ctx?.clearRect(0, 0, canvas.current.width, canvas.current.height);
        } catch {}
    }, [client, npcId, yaw, redraw]);
    return (
        <canvas ref={canvas} className="ap-npc-model" width={NPC_MODEL_SIZE.width} height={NPC_MODEL_SIZE.height} title="Drag to turn"
            onPointerDown={(event) => {
                drag.current = { x: event.clientX, yaw };
                event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
                if (drag.current) setYaw(drag.current.yaw - Math.round((event.clientX - drag.current.x) * 8));
            }}
            onPointerUp={() => (drag.current = null)} />
    );
}

// --- the panel on the right ---
function Panel({ plugin, row, hint, buttons, subtitle, onButton }: {
    plugin: AdminPanelPlugin; row?: AdminRow; hint: string; buttons: string[]; subtitle?: string; onButton: (index: number) => void;
}): JSX.Element {
    const client = plugin.getClient();
    if (!row) return <div className="ap-panel"><div className="ap-panel-hint">{hint}</div></div>;
    const panel = row.panel ?? {};
    return (
        <div className="ap-panel">
            <div className="ap-panel-title">{panel.title ?? row.name}</div>
            {(panel.subtitle ?? subtitle) && <div className="ap-panel-subtitle">{panel.subtitle ?? subtitle}</div>}
            {panel.info && <div className="ap-panel-info">{panel.info}</div>}
            <div className="ap-panel-preview">
                {row.npc !== undefined && <NpcModel client={client} npcId={row.npc} />}
                {row.npc === undefined && row.icon !== undefined && row.icon >= 0 && <div className="ap-panel-icon"><ItemIcon client={client} itemId={row.icon} size={72} /></div>}
                {panel.description && <div className="ap-panel-description">{panel.description}</div>}
            </div>
            {buttons.length > 0 && (
                <div className="ap-panel-buttons">
                    {buttons.map((label, index) => (
                        <button key={label} type="button" className="ap-button" onClick={() => onButton(index)}>{label}</button>
                    ))}
                </div>
            )}
        </div>
    );
}

function SearchBox({ plugin, state, placeholder }: { plugin: AdminPanelPlugin; state: AdminState; placeholder: string }): JSX.Element {
    return (
        <input className="ap-search" type="text" placeholder={placeholder} value={state.query}
            onChange={(event) => plugin.setQuery(event.target.value)} onKeyDown={stop} onKeyUp={stop} />
    );
}

function Status({ text, view, plugin, at }: { text: string; view: AdminView; plugin: AdminPanelPlugin; at: "status" }): JSX.Element {
    return (
        <div className="ap-status">
            <span>{text}</span>
            {view.wide?.at === at && <button type="button" className="ap-button ap-wide" onClick={() => plugin.wide()}>{view.wide.label}</button>}
        </div>
    );
}

// --- layouts ---
function ListLayout({ plugin, state, view, tree }: { plugin: AdminPanelPlugin; state: AdminState; view: AdminView; tree: boolean }): JSX.Element {
    const client = plugin.getClient();
    const rows = shownRows(view.rows, state.query);
    const selected = view.rows.find((row) => row.id === state.selected);
    return (
        <>
            <SearchBox plugin={plugin} state={state} placeholder="Search names..." />
            <Status text={`${rows.length} listed`} view={view} plugin={plugin} at="status" />
            <div className="ap-split">
                <div className="ap-list">
                    {rows.map((row) => (
                        <div key={row.id} className={`ap-row${tree ? "" : " ap-row-tall"}${row.id === state.selected ? " ap-row-selected" : ""}${row.toggle ? " ap-row-section" : ""}`}
                            style={tree && !state.query ? { paddingLeft: 10 + (row.depth ?? 0) * 26 } : undefined}
                            onClick={() => plugin.select(row)}>
                            {row.toggle && <span className="ap-box">{row.open ? "-" : "+"}</span>}
                            {row.icon !== undefined && row.icon >= 0 && <ItemIcon client={client} itemId={row.icon} size={30} />}
                            <span>{row.name}</span>
                            {row.detail && <span className="ap-dim">{row.detail}</span>}
                        </div>
                    ))}
                </div>
                <Panel plugin={plugin} row={selected} hint={view.hint} buttons={selected?.actions ?? []}
                    onButton={(index) => selected && plugin.action(selected.id, index)} />
            </div>
        </>
    );
}

/** The client's own teleport sections as rows: ids below zero, opened and closed here. */
function clientTeleportRows(sections: TeleportSection[], open: Set<string>): { rows: AdminRow[]; targets: Map<number, { name: string; tile: [number, number, number] }> } {
    const rows: AdminRow[] = [];
    const targets = new Map<number, { name: string; tile: [number, number, number] }>();
    let id = -1;
    for (const { source, entries } of sections) {
        const sectionOpen = open.has(source);
        rows.push({ id: id--, name: source, detail: ` (${entries.length})`, toggle: true, open: sectionOpen, depth: 0 });
        const groups = new Map<string, typeof entries>();
        for (const entry of entries) {
            if (!groups.has(entry.group)) groups.set(entry.group, []);
            groups.get(entry.group)!.push(entry);
        }
        for (const [group, members] of groups) {
            const groupKey = `${source}|${group}`;
            const groupOpen = !group || open.has(groupKey);
            if (group) rows.push({ id: id--, name: group, terms: groupKey, toggle: true, open: groupOpen, depth: 1, searchOnly: sectionOpen ? undefined : true });
            for (const entry of members) {
                const rowId = id--;
                targets.set(rowId, { name: group ? `${group}: ${entry.name}` : entry.name, tile: entry.tile });
                rows.push({
                    id: rowId, name: entry.name, depth: group ? 2 : 1, terms: `${source} ${group}`,
                    searchOnly: sectionOpen && groupOpen ? undefined : true,
                });
            }
        }
    }
    return { rows, targets };
}

/** Teleports: the whole width, sections that open, a click teleports; Enter coordinates under it. */
function TreeLayout({ plugin, state, view }: { plugin: AdminPanelPlugin; state: AdminState; view: AdminView }): JSX.Element {
    const client = plugin.getClient();
    const [sections, setSections] = useState<TeleportSection[]>([]);
    const [open, setOpen] = useState<Set<string>>(() => new Set());
    useEffect(() => {
        let live = true;
        void loadTeleports().then((loaded) => live && setSections(loaded));
        return () => {
            live = false;
        };
    }, []);
    const local = clientTeleportRows(sections, open);
    const keyOf = (row: AdminRow) => (row.depth === 0 ? row.name : row.terms ?? row.name);
    const all = [...view.rows, ...local.rows];
    const rows = shownRows(all, state.query);
    const total = all.filter((row) => !row.toggle && !row.header).length;
    const click = (row: AdminRow) => {
        if (row.id >= 0) return plugin.select(row);
        if (row.toggle) {
            const next = new Set(open);
            const key = keyOf(row);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            setOpen(next);
            return;
        }
        const target = local.targets.get(row.id);
        if (target) plugin.teleportTo(target.name, target.tile);
    };
    return (
        <>
            <SearchBox plugin={plugin} state={state} placeholder="Search names..." />
            <Status text={`${total} listed`} view={view} plugin={plugin} at="status" />
            <div className="ap-list ap-list-full">
                {rows.map((row) => (
                    <div key={row.id} className={`ap-row${row.toggle ? " ap-row-section" : ""}`}
                        style={state.query ? undefined : { paddingLeft: 10 + (row.depth ?? 0) * 26 }}
                        onClick={() => click(row)}>
                        {row.toggle && <span className="ap-box">{row.open ? "-" : "+"}</span>}
                        {row.icon !== undefined && row.icon >= 0 && <ItemIcon client={client} itemId={row.icon} size={24} />}
                        <span>{row.name}</span>
                        {row.detail && <span className="ap-dim">{row.detail}</span>}
                    </div>
                ))}
            </div>
            {view.wide?.at === "bottom" && <button type="button" className="ap-button ap-bottom" onClick={() => plugin.wide()}>{view.wide.label}</button>}
        </>
    );
}

function SkillCell({ plugin, row, selected }: { plugin: AdminPanelPlugin; row: AdminRow; selected: boolean }): JSX.Element {
    const client = plugin.getClient();
    return (
        <button type="button" className={`ap-skill${selected ? " ap-skill-selected" : ""}`} onClick={() => plugin.select(row)}>
            <span className="ap-skill-icon">{row.stat !== undefined && <Sprite client={client} id={skillIconSprite(row.stat as SkillId)} />}</span>
            <span className="ap-skill-text">
                <span className="ap-skill-name">{row.name}</span>
                <span className="ap-skill-level"><span>{row.current}</span><span>/ {row.max}</span></span>
            </span>
        </button>
    );
}

function SkillsLayout({ plugin, state, view }: { plugin: AdminPanelPlugin; state: AdminState; view: AdminView }): JSX.Element {
    const selected = view.rows.find((row) => row.id === state.selected);
    return (
        <div className="ap-scroll">
            <div className="ap-skills">
                {view.rows.map((row) => <SkillCell key={row.id} plugin={plugin} row={row} selected={row.id === state.selected} />)}
            </div>
            <div className="ap-total">Total level: {view.extra.totalLevel ?? 0}</div>
            <div className="ap-presets">
                {(view.extra.presets ?? []).map((label, index) => (
                    <button key={label} type="button" className="ap-button" onClick={() => plugin.preset(index)}>{label}</button>
                ))}
            </div>
            {selected && (
                <div className="ap-presets ap-skill-actions">
                    <span className="ap-dim">{selected.name}:</span>
                    {(selected.actions ?? []).map((label, index) => (
                        <button key={label} type="button" className="ap-button" onClick={() => plugin.action(selected.id, index)}>{label}</button>
                    ))}
                </div>
            )}
        </div>
    );
}

const DRAG_TYPE = "application/x-admin-row";

function Slot({ plugin, row, selected, onClick, onDropRow }: {
    plugin: AdminPanelPlugin; row: AdminRow; selected: boolean; onClick: () => void; onDropRow: (from: number) => void;
}): JSX.Element {
    const client = plugin.getClient();
    const [text, colour] = stack(row.amount ?? 0);
    const [over, setOver] = useState(false);
    return (
        <div className={`ap-slot${selected ? " ap-slot-selected" : ""}${over ? " ap-slot-over" : ""}`}
            title={row.empty ? "" : `${row.name}${(row.amount ?? 0) > 1 ? ` x${(row.amount ?? 0).toLocaleString("en-GB")}` : ""}`}
            draggable={!row.empty}
            onDragStart={(event: DragEvent) => event.dataTransfer.setData(DRAG_TYPE, String(row.id))}
            onDragOver={(event: DragEvent) => { event.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(event: DragEvent) => {
                event.preventDefault();
                setOver(false);
                const from = Number(event.dataTransfer.getData(DRAG_TYPE));
                if (from && from !== row.id) onDropRow(from);
            }}
            onClick={onClick}
            onContextMenu={(event: MouseEvent) => {
                event.preventDefault();
                if (!row.empty && row.actions?.length) plugin.openMenu(row.id, event.clientX, event.clientY);
            }}>
            {!row.empty && <ItemIcon client={client} itemId={row.icon} />}
            {!row.empty && row.showAmount && <span className={`ap-amount ${colour}`}>{text}</span>}
        </div>
    );
}

function InventoryLayout({ plugin, state, view }: { plugin: AdminPanelPlugin; state: AdminState; view: AdminView }): JSX.Element {
    const selected = view.rows.find((row) => row.id === state.selected && !row.empty);
    return (
        <div className="ap-split ap-split-top">
            <div className="ap-well ap-centre">
                <div className="ap-inventory">
                    {view.rows.map((row) => (
                        <Slot key={row.id} plugin={plugin} row={row} selected={row.id === state.selected}
                            onClick={() => plugin.select(row)} onDropRow={(from) => plugin.move(from, row.id)} />
                    ))}
                </div>
            </div>
            <Panel plugin={plugin} row={selected} hint={view.hint} buttons={selected?.actions ?? []}
                onButton={(index) => selected && plugin.action(selected.id, index)} />
        </div>
    );
}

function WornSlot({ plugin, row, selected }: { plugin: AdminPanelPlugin; row: AdminRow; selected: boolean }): JSX.Element {
    const client = plugin.getClient();
    return (
        <div className={`ap-worn${selected ? " ap-slot-selected" : ""}`} title={row.name}
            style={{ gridColumn: (row.column ?? 0) + 1, gridRow: (row.line ?? 0) + 1 }}
            onClick={() => plugin.select(row)}
            onContextMenu={(event: MouseEvent) => {
                event.preventDefault();
                if (row.actions?.length) plugin.openMenu(row.id, event.clientX, event.clientY);
            }}>
            <Sprite client={client} id={SLOT_TILE_SPRITE} className="ap-worn-tile" />
            {row.empty ? <Sprite client={client} id={row.emptySprite} className="ap-worn-empty" /> : <ItemIcon client={client} itemId={row.icon} />}
            {!row.empty && row.showAmount && <span className={`ap-amount ${stack(row.amount ?? 0)[1]}`}>{stack(row.amount ?? 0)[0]}</span>}
        </div>
    );
}

function EquipmentLayout({ plugin, state, view }: { plugin: AdminPanelPlugin; state: AdminState; view: AdminView }): JSX.Element {
    const selected = view.rows.find((row) => row.id === state.selected);
    return (
        <div className="ap-split ap-split-top">
            <div className="ap-well ap-centre">
                <div className="ap-paperdoll">
                    {view.rows.map((row) => <WornSlot key={row.id} plugin={plugin} row={row} selected={row.id === state.selected} />)}
                </div>
            </div>
            <Panel plugin={plugin} row={selected} hint={view.hint} buttons={selected?.actions ?? []}
                onButton={(index) => selected && plugin.action(selected.id, index)} />
        </div>
    );
}

function BankLayout({ plugin, state, view }: { plugin: AdminPanelPlugin; state: AdminState; view: AdminView }): JSX.Element {
    return (
        <div className="ap-bank">
            <div className="ap-bank-tabs">
                {(view.extra.bankTabs ?? []).map(([label, tab, active]) => (
                    <button key={tab} type="button" className={`ap-subtab${active ? " ap-active" : ""}`}
                        onClick={() => plugin.bankTab(tab)}
                        onDragOver={(event) => event.preventDefault()}
                        onDrop={(event) => {
                            event.preventDefault();
                            const from = Number(event.dataTransfer.getData(DRAG_TYPE));
                            if (from) plugin.moveToTab(from, tab);
                        }}>{label}</button>
                ))}
            </div>
            <div className="ap-dim ap-bank-hint">Click an item to set quantity. Right-click to add or remove. Drag to move.</div>
            <div className="ap-scroll">
                <div className="ap-bank-grid">
                    {view.rows.map((row) => (
                        <Slot key={row.id} plugin={plugin} row={row} selected={false}
                            onClick={() => plugin.action(row.id, 0)} onDropRow={(from) => plugin.move(from, row.id)} />
                    ))}
                </div>
                {view.rows.length === 0 && <div className="ap-dim">This tab is empty.</div>}
            </div>
        </div>
    );
}

function SearchLayout({ plugin, state, view }: { plugin: AdminPanelPlugin; state: AdminState; view: AdminView }): JSX.Element {
    const client = plugin.getClient();
    const results = state.results;
    const rows = results?.rows ?? [];
    const selected = rows.find((row) => row.id === state.selected);
    const status = state.query.trim().length < 2 && !/^\d+$/.test(state.query.trim())
        ? "Search a name (2+ letters)"
        : results?.query === state.query ? `${results.total} listed` : "Searching...";
    return (
        <>
            <SearchBox plugin={plugin} state={state} placeholder="Search a name (2+ letters)" />
            <Status text={status} view={view} plugin={plugin} at="status" />
            <div className="ap-split">
                <div className="ap-list">
                    {rows.map((row) => (
                        <div key={row.id} className={`ap-row ap-row-tall${row.id === state.selected ? " ap-row-selected" : ""}`}
                            onClick={() => plugin.select(row)}
                            onDoubleClick={() => plugin.action(row.id, 0)}>
                            {row.icon !== undefined && <ItemIcon client={client} itemId={row.icon} />}
                            <span>{row.name}</span>
                            {row.detail && <span className="ap-dim">{row.detail}</span>}
                        </div>
                    ))}
                </div>
                <Panel plugin={plugin} row={selected} hint={view.hint} buttons={view.extra.buttons ?? []} subtitle={view.extra.subtitle}
                    onButton={(index) => selected && plugin.action(selected.id, index)} />
            </div>
        </>
    );
}

function Prompt({ plugin, state }: { plugin: AdminPanelPlugin; state: AdminState }): JSX.Element | null {
    const prompt = state.prompt;
    const [value, setValue] = useState("");
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => {
        setValue("");
        input.current?.focus();
    }, [prompt?.id]);
    if (!prompt) return null;
    const submit = () => plugin.answer(value);
    return (
        <div className="ap-prompt">
            <div className="ap-prompt-title">{prompt.title}</div>
            <input ref={input} className="ap-search ap-prompt-input" type="text" inputMode={prompt.kind === "number" ? "numeric" : "text"}
                value={value} onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === "Enter") submit();
                    if (event.key === "Escape") plugin.cancelPrompt();
                }}
                onKeyUp={stop} />
            <button type="button" className="ap-button" onClick={submit}>OK</button>
            <button type="button" className="ap-button" onClick={() => plugin.cancelPrompt()}>Cancel</button>
        </div>
    );
}

function Menu({ plugin, state }: { plugin: AdminPanelPlugin; state: AdminState }): JSX.Element | null {
    const menu = state.menu;
    const row = menu ? state.view?.rows.find((candidate) => candidate.id === menu.id) : undefined;
    if (!menu || !row) return null;
    return (
        <div className="ap-menu" style={{ left: menu.x, top: menu.y }} onMouseLeave={() => plugin.closeMenu()}>
            <div className="ap-menu-title">Choose Option</div>
            {(row.actions ?? []).map((label, index) => (
                <button key={label} type="button" className="ap-menu-item" onClick={() => plugin.action(row.id, index)}>
                    {label} <span className="ap-menu-target">{row.name}</span>
                </button>
            ))}
            <button type="button" className="ap-menu-item" onClick={() => plugin.closeMenu()}>Cancel</button>
        </div>
    );
}

export function AdminPanelWindow({ plugin }: { plugin: AdminPanelPlugin }): JSX.Element | null {
    const subscribe = useCallback((listener: () => void) => plugin.subscribe(listener), [plugin]);
    const snapshot = useCallback(() => plugin.getState(), [plugin]);
    const state = useSyncExternalStore(subscribe, snapshot, snapshot);
    const view = state.view;
    if (!view) return null;
    return (
        <div className="ap-backdrop">
            <div className="ap-window" role="dialog" aria-label="Admin tools" onMouseDown={stop} onClick={() => plugin.closeMenu()}>
                <div className="ap-titlebar">
                    Admin tools
                    <button type="button" className="ap-close" aria-label="Close" onClick={() => plugin.close()}>X</button>
                </div>
                <div className="ap-target">
                    <span className="ap-target-name">{view.title}</span>
                    <span className="ap-target-links">
                        <button type="button" className="ap-link" onClick={() => plugin.findPlayer()}>Find player</button>
                        <button type="button" className="ap-link" onClick={() => plugin.useSelf()}>Use self</button>
                    </span>
                </div>
                <div className="ap-tabs">
                    {view.tabs.map((label, index) => (
                        <button key={label} type="button" className={`ap-tab${index === view.tab ? " ap-active" : ""}`}
                            onClick={() => plugin.openView(["players", "teleports", "skills", "cheats", "spawn-npcs"][index])}>{label}</button>
                    ))}
                </div>
                <div className="ap-subtabs">
                    {view.subs.map(([label, key, active]) => (
                        <button key={key} type="button" className={`ap-subtab${active ? " ap-active" : ""}`} onClick={() => plugin.openView(key)}>{label}</button>
                    ))}
                    {view.topHint && <span className="ap-dim ap-top-hint">{view.topHint}</span>}
                    {view.wide?.at === "top" && <button type="button" className="ap-button ap-wide ap-wide-top" onClick={() => plugin.wide()}>{view.wide.label}</button>}
                </div>
                <div className="ap-body">
                    {view.layout === "list" && <ListLayout plugin={plugin} state={state} view={view} tree={false} />}
                    {view.layout === "tree-panel" && <ListLayout plugin={plugin} state={state} view={view} tree />}
                    {view.layout === "tree" && <TreeLayout plugin={plugin} state={state} view={view} />}
                    {view.layout === "skills" && <SkillsLayout plugin={plugin} state={state} view={view} />}
                    {view.layout === "inventory" && <InventoryLayout plugin={plugin} state={state} view={view} />}
                    {view.layout === "equipment" && <EquipmentLayout plugin={plugin} state={state} view={view} />}
                    {view.layout === "bank" && <BankLayout plugin={plugin} state={state} view={view} />}
                    {view.layout === "search" && <SearchLayout plugin={plugin} state={state} view={view} />}
                </div>
                <Prompt plugin={plugin} state={state} />
            </div>
            <Menu plugin={plugin} state={state} />
        </div>
    );
}
