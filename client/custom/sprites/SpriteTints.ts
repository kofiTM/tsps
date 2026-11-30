import type { HitSplatType } from "../../rs/config/hitsplat/HitSplatType";
import { IndexedSprite } from "../../rs/sprite/IndexedSprite";
import { SpriteLoader } from "../../rs/sprite/SpriteLoader";

/**
 * Server custom looks built by recolouring cache sprites (kofi, 12 Nov 2026), for the Eldritch crossbow's Split Soul:
 *  - head icon 100: Nex's Soul Split overhead (headicons_prayer frame 11) with its white turned purple;
 *  - hitsplat 1000: the heal hitsplat (6) in dark purple.
 * Tinted sprites get virtual sprite ids (TINTED_SPRITE_BASE + cache id) that SpriteLoader resolves.
 */
export const SPLIT_SOUL_HEAD_ICON = 100;
const SOUL_SPLIT_HEAD_ICON_FRAME = 11;
export const SPLIT_SOUL_HITSPLAT = 1000;
const HEAL_HITSPLAT = 6;
const TINTED_SPRITE_BASE = 0x7f0000;

type Tint = (rgb: number) => number;

function rgb(r: number, g: number, b: number): number {
    const c = (v: number) => Math.max(1, Math.min(255, Math.round(v)));
    return (c(r) << 16) | (c(g) << 8) | c(b);
}

/** Whites and greys become purple of the same brightness; coloured pixels stay. */
export const whiteToPurple: Tint = (colour) => {
    const r = (colour >> 16) & 255, g = (colour >> 8) & 255, b = colour & 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    if (max - min > 48 || max < 90) return colour;
    const k = max / 255;
    return rgb(176 * k, 64 * k, 255 * k);
};

/** Everything becomes dark purple, keeping its lightness (so the splat's outline stays dark). */
export const toDarkPurple: Tint = (colour) => {
    const r = (colour >> 16) & 255, g = (colour >> 8) & 255, b = colour & 255;
    const k = Math.min(1.25, ((0.299 * r + 0.587 * g + 0.114 * b) / 255) * 1.6);
    return rgb(96 * k, 24 * k, 150 * k);
};

/** A copy of `sprite` with its palette tinted (palette entry 0 is transparent and stays). */
export function tintedCopy(sprite: IndexedSprite, tint: Tint): IndexedSprite {
    const copy = Object.assign(new IndexedSprite(), sprite);
    const palette = new Int32Array(sprite.palette.length);
    for (let i = 0; i < palette.length; i++) palette[i] = sprite.palette[i] === 0 ? 0 : tint(sprite.palette[i]);
    copy.palette = palette;
    return copy;
}

/** A virtual sprite id for cache sprite `base` tinted with `tint`. */
function tintedSpriteId(base: number, tint: Tint): number {
    const id = TINTED_SPRITE_BASE + base;
    if (!SpriteLoader.tints.has(id)) SpriteLoader.tints.set(id, { base, apply: (sprite) => tintedCopy(sprite, tint) });
    return id;
}

/** A frame of a head icon sheet, with the custom icons resolved. */
export function headIconFrame(
    kind: "pk" | "prayer" | "hint",
    index: number,
    sprites: readonly (IndexedSprite | undefined)[],
): IndexedSprite | undefined {
    if (kind === "prayer" && index === SPLIT_SOUL_HEAD_ICON) {
        const soulSplit = sprites[SOUL_SPLIT_HEAD_ICON_FRAME];
        return soulSplit ? tintedCopy(soulSplit, whiteToPurple) : undefined;
    }
    return index < sprites.length ? sprites[index] : undefined;
}

let splitSoulDef: { from: HitSplatType; def: HitSplatType } | undefined;

/** Custom hitsplat definitions, or undefined for cache ones. */
export function customHitsplat(id: number, defs: ReadonlyMap<number, HitSplatType>): HitSplatType | undefined {
    if (id !== SPLIT_SOUL_HITSPLAT) return undefined;
    const heal = defs.get(HEAL_HITSPLAT);
    if (!heal) return undefined;
    if (splitSoulDef?.from === heal) return splitSoulDef.def;
    const def = Object.assign(Object.create(Object.getPrototypeOf(heal)), heal) as HitSplatType;
    for (const key of ["leftSpriteId", "leftSpriteId2", "middleSpriteId", "rightSpriteId", "iconSpriteId"] as const) {
        if (def[key] >= 0) def[key] = tintedSpriteId(def[key], toDarkPurple);
    }
    splitSoulDef = { from: heal, def };
    return def;
}
