/**
 * RS3 particle definitions for worn items (the RS3 master and completionist capes), sent by the
 * server at login as the "customParticles" dataset (server/plugins/items/RS3CapeParticles.plugin.js,
 * built by server/scripts/rs3-port/port_capes.py from the build-950 cache).
 *
 * Rows: { kind: "texture", id, png } (base64 RGBA PNG, the sprite), { kind: "effector", id, vector },
 * { kind: "config", id, ...emitter config } and { kind: "item", id, male, female } where each sex
 * is a list of emitter triangles in OSRS model space, every corner [x, y, z, label] on the cape's
 * bone `label`, or "male" for the male list. An empty packet clears everything.
 */

export interface ParticleConfig {
    id: number;
    angles: [number, number, number, number];
    speed: [number, number];
    speedEnd?: number;
    speedChangePct?: number;
    size: [number, number];
    sizeEnd?: number;
    sizeChangePct?: number;
    colour: [number, number];
    colourEnd?: number;
    colourChangePct?: number;
    alphaChangePct?: number;
    life: [number, number];
    rate: [number, number];
    globalEffectors?: number[];
    localEffectors?: number[];
    effectors?: number[];
    texture: number;
}

export interface ParticleEffector {
    id: number;
    vector?: [number, number, number];
}

export interface ItemEmitter {
    config: number;
    /** Three corners: x, y, z (OSRS model units, y down) and the bone label they move with. */
    corners: [number, number, number, number][];
}

/** The 64x64 sprites, side by side in one RGBA atlas. */
export interface ParticleAtlas {
    width: number;
    height: number;
    pixels: Uint8Array;
    /** Atlas column of each texture id. */
    columns: Map<number, number>;
    revision: number;
}

export const SPRITE_SIZE = 64;

const configs = new Map<number, ParticleConfig>();
const effectors = new Map<number, ParticleEffector>();
const items = new Map<number, { male: ItemEmitter[]; female: ItemEmitter[] }>();
const pendingPngs = new Map<number, string>();
let atlas: ParticleAtlas | undefined;
let atlasBuilding = false;
let revision = 0;

function isNumberArray(value: unknown, length: number): boolean {
    return Array.isArray(value) && value.length === length && value.every((v) => typeof v === "number" && Number.isFinite(v));
}

function validEmitters(list: unknown): list is ItemEmitter[] {
    return Array.isArray(list) && list.every((e: any) =>
        typeof e?.config === "number" && Array.isArray(e.corners) && e.corners.length === 3 &&
        e.corners.every((c: unknown) => isNumberArray(c, 4)));
}

function decodePng(base64: string): Promise<Uint8ClampedArray> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => {
            try {
                const canvas = document.createElement("canvas");
                canvas.width = SPRITE_SIZE;
                canvas.height = SPRITE_SIZE;
                const ctx = canvas.getContext("2d");
                if (!ctx) throw new Error("no 2d context");
                ctx.drawImage(image, 0, 0, SPRITE_SIZE, SPRITE_SIZE);
                resolve(ctx.getImageData(0, 0, SPRITE_SIZE, SPRITE_SIZE).data);
            } catch (error) {
                reject(error);
            }
        };
        image.onerror = () => reject(new Error("particle sprite failed to decode"));
        image.src = `data:image/png;base64,${base64}`;
    });
}

/** Decodes the sprites once they have all arrived; the atlas appears when it is ready. */
function buildAtlas(): void {
    if (atlasBuilding || pendingPngs.size === 0 || typeof document === "undefined") return;
    atlasBuilding = true;
    const entries = [...pendingPngs.entries()].sort((a, b) => a[0] - b[0]);
    const built = revision;
    Promise.all(entries.map(([, png]) => decodePng(png)))
        .then((images) => {
            if (built !== revision) return;   // cleared or replaced meanwhile
            const width = SPRITE_SIZE * images.length;
            const pixels = new Uint8Array(width * SPRITE_SIZE * 4);
            const columns = new Map<number, number>();
            images.forEach((rgba, column) => {
                columns.set(entries[column][0], column);
                for (let y = 0; y < SPRITE_SIZE; y++) {
                    pixels.set(rgba.subarray(y * SPRITE_SIZE * 4, (y + 1) * SPRITE_SIZE * 4),
                        (y * width + column * SPRITE_SIZE) * 4);
                }
            });
            atlas = { width, height: SPRITE_SIZE, pixels, columns, revision: built };
        })
        .catch((error) => console.warn("[particles] sprite atlas failed", error))
        .finally(() => {
            atlasBuilding = false;
            if (!atlas && pendingPngs.size > 0) buildAtlas();   // rows arrived while decoding
        });
}

export const ParticleData = {
    get revision(): number { return revision; },

    clear(): void {
        configs.clear();
        effectors.clear();
        items.clear();
        pendingPngs.clear();
        atlas = undefined;
        revision++;
    },

    /** Adds one packet's rows; bad rows are skipped, never thrown. */
    register(rows: unknown[]): void {
        for (const row of rows as any[]) {
            try {
                switch (row?.kind) {
                    case "texture":
                        if (typeof row.png === "string" && Number.isInteger(row.id)) pendingPngs.set(row.id, row.png);
                        break;
                    case "effector":
                        if (Number.isInteger(row.id)) effectors.set(row.id, { id: row.id, vector: isNumberArray(row.vector, 3) ? row.vector : undefined });
                        break;
                    case "config":
                        if (Number.isInteger(row.id) && isNumberArray(row.speed, 2) && isNumberArray(row.size, 2) &&
                            isNumberArray(row.colour, 2) && isNumberArray(row.life, 2) && isNumberArray(row.rate, 2) &&
                            isNumberArray(row.angles, 4) && Number.isInteger(row.texture)) {
                            configs.set(row.id, row as ParticleConfig);
                        }
                        break;
                    case "item": {
                        const male = row.male;
                        const female = row.female === "male" ? male : row.female;
                        if (Number.isInteger(row.id) && validEmitters(male) && validEmitters(female)) {
                            items.set(row.id, { male, female });
                        }
                        break;
                    }
                }
            } catch {}
        }
        revision++;
        atlas = undefined;
        buildAtlas();
    },

    emittersFor(itemId: number, female: boolean): ItemEmitter[] | undefined {
        const item = items.get(itemId);
        return item ? (female ? item.female : item.male) : undefined;
    },

    hasItems(): boolean { return items.size > 0; },
    config(id: number): ParticleConfig | undefined { return configs.get(id); },
    effector(id: number): ParticleEffector | undefined { return effectors.get(id); },
    atlas(): ParticleAtlas | undefined { return atlas; },

    /** Tests only (no DOM to decode PNGs): a blank atlas with these texture ids. */
    setTestAtlas(textureIds: number[]): void {
        const columns = new Map<number, number>();
        textureIds.forEach((id, column) => columns.set(id, column));
        atlas = { width: SPRITE_SIZE * textureIds.length, height: SPRITE_SIZE,
            pixels: new Uint8Array(SPRITE_SIZE * SPRITE_SIZE * 4 * textureIds.length), columns, revision };
    },
};
