import { createElement, type ReactNode } from "react";
import { GameState } from "@runelite/api/GameState";
import type { GameStateChanged, PluginMessage } from "@runelite/api/events";
import { Plugin, type PluginDescriptor } from "@runelite/client/plugins/Plugin";
import { CLIENT_TOKEN, inject } from "@runelite/client/plugins/PluginInjector";
import { send } from "../../../network/serverConnection/connection/send";
import type { OsrsClient } from "../../OsrsClient";
import { AdminPanelWindow } from "./AdminPanelWindow";

export const ADMIN_CHANNEL = "admin-panel";

/** A row of a view (server: plugins/interface/AdminPanel.plugin.js and adminpanel/). */
export type AdminRow = {
    id: number;
    name: string;
    detail?: string;
    terms?: string;
    icon?: number;
    header?: boolean;
    /** Opens and closes its section. */
    toggle?: boolean;
    open?: boolean;
    depth?: number;
    /** Only shown while a search is typed (inside a closed section). */
    searchOnly?: boolean;
    empty?: boolean;
    amount?: number;
    showAmount?: boolean;
    /** Skills: the client's stat id and the levels. */
    stat?: number;
    current?: number;
    max?: number;
    /** Equipment: where on the 3 x 5 paperdoll, and the empty slot's icon. */
    column?: number;
    line?: number;
    emptySprite?: number;
    npc?: number;
    panel?: { title?: string; subtitle?: string; info?: string; description?: string };
    /** The panel's buttons, in order. */
    actions?: string[];
};

export type AdminLayout = "list" | "tree" | "tree-panel" | "skills" | "inventory" | "equipment" | "bank" | "search";

export type AdminView = {
    type: "view";
    view: string;
    layout: AdminLayout;
    tab: number;
    tabs: string[];
    /** [label, view, active] */
    subs: [string, string, boolean][];
    title: string;
    topHint: string;
    hint: string;
    wide: { label: string; at: "top" | "status" | "bottom" } | null;
    rows: AdminRow[];
    extra: {
        totalLevel?: number;
        presets?: string[];
        /** [label, tab (-1 = New), active] */
        bankTabs?: [string, number, boolean][];
        buttons?: string[];
        subtitle?: string;
    };
};

export type AdminResults = { type: "results"; query: string; total: number; rows: AdminRow[] };
export type AdminPrompt = { type: "prompt"; id: number; kind: "number" | "text"; title: string };

export type AdminState = {
    view?: AdminView;
    selected?: number;
    query: string;
    results?: AdminResults;
    prompt?: AdminPrompt;
    /** A right-click menu: the row and where. */
    menu?: { id: number; x: number; y: number };
};

const SEARCH_DEBOUNCE_MS = 250;

/**
 * ::admin (server custom, kofi, 2026-11-23): the admin tools window, drawn like ::watchdogs.
 * The server sends each view; clicks, searches and answers go back on the same channel.
 */
export class AdminPanelPlugin extends Plugin {
    static descriptor: PluginDescriptor = {
        name: "Admin Tools",
        description: "The ::admin window.",
        hidden: true,
        configKey: "adminpanelplugin",
    };

    private readonly client = inject<OsrsClient>(CLIENT_TOKEN);
    private readonly listeners = new Set<() => void>();
    private state: AdminState = { query: "" };
    private searchTimer?: number;

    getClient(): OsrsClient {
        return this.client;
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    getState(): AdminState {
        return this.state;
    }

    private update(next: Partial<AdminState>): void {
        this.state = { ...this.state, ...next };
        for (const listener of this.listeners) listener();
    }

    private sendToServer(data: Record<string, unknown>): void {
        send({ type: "plugin_message", payload: { channel: ADMIN_CHANNEL, data: data as any } });
    }

    /** Big messages come in chunks of their JSON (a plugin message holds 16 KB): id -> the parts so far. */
    private readonly chunks = new Map<number, string[]>();

    onPluginMessage(event: PluginMessage): void {
        if (event.channel !== ADMIN_CHANNEL) return;
        const chunk = event.data as unknown as { type?: string; id: number; index: number; count: number; text: string };
        if (chunk?.type === "chunk") {
            const parts = this.chunks.get(chunk.id) ?? new Array<string>(chunk.count);
            parts[chunk.index] = chunk.text;
            this.chunks.set(chunk.id, parts);
            if (parts.filter((part) => part !== undefined).length < chunk.count) return;
            this.chunks.delete(chunk.id);
            // Older unfinished messages are superseded by this one.
            for (const id of this.chunks.keys()) if (id < chunk.id) this.chunks.delete(id);
            try {
                this.read(JSON.parse(parts.join("")));
            } catch {}
            return;
        }
        this.read(event.data);
    }

    private read(message: unknown): void {
        const data = message as AdminView | AdminResults | AdminPrompt | { type: "closed" };
        if (data?.type === "view") {
            const view = data as AdminView;
            const same = this.state.view?.view === view.view;
            this.update(same
                ? { view }
                : { view, selected: undefined, query: "", results: undefined, menu: undefined, prompt: undefined });
        } else if (data?.type === "results") {
            if ((data as AdminResults).query === this.state.query) this.update({ results: data as AdminResults });
        } else if (data?.type === "prompt") {
            this.update({ prompt: data as AdminPrompt, menu: undefined });
        } else if (data?.type === "closed") {
            this.reset();
        }
    }

    openView(view: string): void {
        this.sendToServer({ type: "tab", view });
    }

    select(row: AdminRow): void {
        this.update({ selected: row.toggle ? this.state.selected : row.id, menu: undefined });
        if (this.state.view?.layout === "search") return;
        this.sendToServer({ type: "select", id: row.id });
    }

    action(id: number, index: number): void {
        this.update({ menu: undefined });
        if (this.state.view?.layout === "search") this.sendToServer({ type: "pick", id, index });
        else this.sendToServer({ type: "action", id, index });
    }

    move(from: number, to: number): void {
        this.sendToServer({ type: "move", from, to });
    }

    moveToTab(from: number, tab: number): void {
        this.sendToServer({ type: "move-tab", from, tab });
    }

    bankTab(tab: number): void {
        this.sendToServer({ type: "bank-tab", tab });
    }

    preset(index: number): void {
        this.sendToServer({ type: "preset", index });
    }

    /** A destination from the client's own list (teleportCatalog): the server moves the target there. */
    teleportTo(name: string, [x, y, z]: [number, number, number]): void {
        this.sendToServer({ type: "teleport-to", name, x, y, z });
    }

    wide(): void {
        this.sendToServer({ type: "wide" });
    }

    findPlayer(): void {
        this.sendToServer({ type: "find" });
    }

    useSelf(): void {
        this.sendToServer({ type: "self" });
    }

    setQuery(query: string): void {
        this.update({ query });
        if (this.state.view?.layout !== "search") return;
        if (this.searchTimer !== undefined) window.clearTimeout(this.searchTimer);
        this.searchTimer = window.setTimeout(() => this.sendToServer({ type: "search", query }), SEARCH_DEBOUNCE_MS);
    }

    openMenu(id: number, x: number, y: number): void {
        this.update({ menu: { id, x, y } });
    }

    closeMenu(): void {
        if (this.state.menu) this.update({ menu: undefined });
    }

    answer(value: string): void {
        const prompt = this.state.prompt;
        if (!prompt) return;
        this.update({ prompt: undefined });
        this.sendToServer({ type: "answer", prompt: prompt.id, value });
    }

    cancelPrompt(): void {
        this.update({ prompt: undefined });
    }

    close(): void {
        this.sendToServer({ type: "close" });
        this.reset();
    }

    private reset(): void {
        this.update({ view: undefined, selected: undefined, query: "", results: undefined, prompt: undefined, menu: undefined });
    }

    onGameStateChanged(event: GameStateChanged): void {
        if (event.getGameState() !== GameState.LOGGED_IN) this.reset();
    }

    protected async shutDown(): Promise<void> {
        this.reset();
    }

    renderHud(): ReactNode {
        return createElement(AdminPanelWindow, { plugin: this });
    }
}
