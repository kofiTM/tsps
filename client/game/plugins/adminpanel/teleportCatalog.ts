/**
 * The admin panel's Teleports tab: every destination the bundled Shortest Path lists know
 * (client/public/shortestpath/transports), grouped by where it comes from, plus the server's own
 * ::teleports destinations (sent by the server). Read once per session.
 *
 * Each file has a header row naming its columns. A row lands on its Destination, or (a network:
 * spirit trees, obelisks...) on its Origin, the place on the network. Its name is its "Display
 * info" (a fairy ring's code), else the short comment above it.
 */
import { RESOURCE_DIR } from "../shortestpath/resources";

export type TeleportEntry = { name: string; group: string; tile: [number, number, number]; key?: string; icon?: number };
export type TeleportSection = { source: string; entries: TeleportEntry[] };

type FileSpec = { file: string; source: string | ((name: string, group: string) => string); network?: boolean };

const FILES: FileSpec[] = [
    { file: "teleportation_spells_home.tsv", source: "Spellbooks" },
    { file: "teleportation_spells.tsv", source: "Spellbooks" },
    { file: "teleportation_items.tsv", source: (name, group) => itemSource(`${group} ${name}`) },
    { file: "teleportation_minigames.tsv", source: "Minigames" },
    { file: "fairy_rings.tsv", source: "Fairy rings", network: true },
    { file: "spirit_trees.tsv", source: "Spirit trees", network: true },
    { file: "wilderness_obelisks.tsv", source: "Obelisks", network: true },
    { file: "gnome_gliders.tsv", source: "Gnome gliders", network: true },
    { file: "magic_mushtrees.tsv", source: "Magic mushtrees", network: true },
    { file: "quetzal_whistle.tsv", source: "Quetzals" },
    { file: "hot_air_balloons.tsv", source: "Balloons", network: true },
    { file: "teleportation_portals.tsv", source: "Portals and levers" },
    { file: "teleportation_levers.tsv", source: "Portals and levers" },
];

/** The order the sections are listed in (anything else after them, by name). */
const SOURCE_ORDER = ["Server destinations", "Spellbooks", "Jewellery", "Items", "Diaries", "Minigames", "Fairy rings", "Spirit trees",
    "Obelisks", "Gnome gliders", "Magic mushtrees", "Quetzals", "Balloons", "Portals and levers"];

const DIARY_ITEMS = /ardougne cloak|karamja gloves|morytania legs|fremennik sea boots|kandarin headgear|desert amulet|falador shield|explorer's ring|varrock armour|western banner|wilderness sword|rada's blessing/i;
const JEWELLERY = /ring|amulet|necklace|bracelet|glory|games|dueling|duelling|pendant|burning|digsite|slayer ring|skills|combat|wealth|camulet|xeric|giant soul|quetzal whistle/i;

function itemSource(text: string): string {
    if (DIARY_ITEMS.test(text)) return "Diaries";
    if (JEWELLERY.test(text)) return "Jewellery";
    return "Items";
}

function tileOf(text: string | undefined): [number, number, number] | null {
    const parts = String(text ?? "").trim().split(/\s+/).map(Number);
    if (parts.length !== 3 || parts.some((value) => !Number.isInteger(value))) return null;
    return parts as [number, number, number];
}

/** "Ardougne cloak: Kandarin Monastery" -> group "Ardougne cloak", name "Kandarin Monastery". */
function splitName(display: string, comment: string): { name: string; group: string } {
    const text = display || comment;
    const colon = text.indexOf(":");
    if (colon > 0) return { group: text.slice(0, colon).trim(), name: text.slice(colon + 1).trim() };
    return { group: "", name: text.trim() };
}

type Parsed = TeleportEntry & { source: string };

export function parseFile(text: string, spec: FileSpec): Parsed[] {
    const lines = text.split(/\r?\n/);
    const header = lines.find((line) => /^#\s*(Origin|Destination)\t/.test(line));
    if (!header) return [];
    const columns = header.replace(/^#\s*/, "").split("\t").map((name) => name.trim());
    const at = (name: string) => columns.findIndex((column) => column.toLowerCase() === name.toLowerCase());
    const destination = at("Destination");
    const origin = at("Origin");
    const display = at("Display info");
    const entries: Parsed[] = [];
    const seen = new Set<string>();
    let comment = "";
    let spellbook = "";
    for (const line of lines) {
        if (line === header || !line.trim()) continue;
        if (line.startsWith("#")) {
            const text = line.replace(/^#\s*/, "").split("\t")[0].trim();
            // Spellbook headings carry their varbit ("Standard Spellbook - Varbit 4070=0").
            if (/spellbook/i.test(text)) spellbook = text.replace(/\s*-\s*Varbit.*$/i, "").replace(/\s*\(.*$/, "");
            // Only a short heading names a place ("Tree Gnome Village"); longer comments are notes.
            else if (text && text.length <= 48 && !/^varbit|^varp|^note|is diary_|\.$/i.test(text)) comment = text.replace(/\s*\(.*$/, "");
            else if (text) comment = "";
            continue;
        }
        const cells = line.split("\t");
        const tile = tileOf(cells[destination]) ?? tileOf(cells[origin]);
        if (!tile) continue;
        let { name, group } = splitName(display >= 0 ? (cells[display] ?? "").trim() : "", comment);
        if (!name) continue;
        if (spec.file.includes("spells")) group = spellbook || group;
        if (spec.network) group = "";
        const source = typeof spec.source === "function" ? spec.source(name, group) : spec.source;
        // A network lists each place once (its several tiles are one destination).
        const key = spec.network ? `${source}|${name}` : `${source}|${group}|${name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({ name, group, tile, source });
    }
    return entries;
}

const publicUrl = (path: string) => `${(process.env.PUBLIC_URL ?? "").replace(/\/$/, "")}/${path}`;

let loading: Promise<TeleportSection[]> | null = null;

/** Every section; the server's own destinations (if sent) come first as "Server destinations". */
export function loadTeleports(): Promise<TeleportSection[]> {
    loading ??= Promise.all(FILES.map(async (spec) => {
        try {
            const response = await fetch(publicUrl(`${RESOURCE_DIR}/transports/${spec.file}`));
            return response.ok ? parseFile(await response.text(), spec) : [];
        } catch {
            return [];
        }
    })).then((files) => {
        const bySource = new Map<string, TeleportEntry[]>();
        for (const { source, ...entry } of files.flat()) {
            if (!bySource.has(source)) bySource.set(source, []);
            bySource.get(source)!.push(entry);
        }
        return sortSections([...bySource].map(([source, entries]) => ({ source, entries })));
    });
    return loading;
}

export function sortSections(sections: TeleportSection[]): TeleportSection[] {
    const rank = (source: string) => {
        const index = SOURCE_ORDER.indexOf(source);
        return index < 0 ? SOURCE_ORDER.length : index;
    };
    return [...sections].sort((a, b) => rank(a.source) - rank(b.source) || a.source.localeCompare(b.source));
}
