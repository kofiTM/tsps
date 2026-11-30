/**
 * Custom skeletal animation data, sent by the server's "customSkeletal" dataset
 * (server/plugins/bosses/CustomSkeletal.plugin.js, built by server/scripts/rs3-port/rs3skel.py).
 *
 * The cache's own skeletal system (rs/model/skeletal) does the playing: a model with per-vertex bone
 * weights (ModelData.animMayaGroups), a frame base that ends with a bone tree, and one SkeletalSeq
 * per animation. This file only supplies those from the server instead of the cache:
 *
 *   { kind: "base", id, data }                frame base in the cache's own format (Dat2SeqBase),
 *                                             ids 65100+ (past the cache's and the classic custom ones)
 *   { kind: "anim", id, part, parts, data }   one animation, base64, split over `parts` rows so
 *                                             every packet stays under the 64 KB limit
 *   no rows                                   clears everything
 *
 * An animation is either the cache's keyframe format (SkeletalSeq.load) or the sampled "TSK1" format:
 *   'TSK1', u16 base, u16 last frame, u8 step, u16 samples, u16 curves, then per curve
 *   u8 bone, u8 curve (0-2 rotate x/y/z, 3-5 translate, 6-8 scale), u8 kind:
 *     0  constant: f32 value
 *     1  sampled:  f32 quantum, then `samples` zigzag varints (first value, then deltas) x quantum,
 *        one every `step` frames (the last sample is the last frame); frames between are linear.
 * A custom sequence plays one with `skeletal: { id, end }` on its customSeqs row (CustomSeqRegistry).
 */
import { ByteBuffer } from "../../rs/io/ByteBuffer";
import type { SeqBaseLoader } from "../../rs/model/seq/SeqBaseLoader";
import { Curve } from "../../rs/model/skeletal/Curve";
import { SkeletalSeq } from "../../rs/model/skeletal/SkeletalSeq";
import type { SkeletalSeqLoader } from "../../rs/model/skeletal/SkeletalSeqLoader";

export interface CustomSkeletalRow {
    kind: "base" | "anim";
    id: number;
    part?: number;
    parts?: number;
    data: string;
}

function decodeBase64(text: string): Int8Array {
    const binary = typeof atob === "function" ? atob(text) : Buffer.from(text, "base64").toString("binary");
    const out = new Int8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = (binary.charCodeAt(i) << 24) >> 24;
    return out;
}

export class CustomSkeletalRegistry {
    static revision = 0;
    private static readonly bases = new Map<number, Int8Array>();
    private static readonly anims = new Map<number, Int8Array>();
    private static readonly pending = new Map<number, string[]>();
    /** The rows as the server sent them: the page hands them on to its render workers (getAll). */
    private static readonly source = new Map<string, CustomSkeletalRow>();

    static clear(): void {
        this.bases.clear();
        this.anims.clear();
        this.pending.clear();
        this.source.clear();
        this.revision++;
    }

    static register(row: CustomSkeletalRow): void {
        if (!row || !Number.isInteger(row.id) || typeof row.data !== "string") return;
        if (row.kind === "base") {
            this.bases.set(row.id, decodeBase64(row.data));
            this.source.set("base:" + row.id, row);
            this.revision++;
            return;
        }
        if (row.kind !== "anim") return;
        const parts = Math.max(1, row.parts ?? 1) | 0;
        const part = Math.max(0, row.part ?? 0) | 0;
        if (part >= parts) return;
        this.source.set("anim:" + row.id + ":" + part, row);
        let chunks = this.pending.get(row.id);
        if (!chunks || chunks.length !== parts) this.pending.set(row.id, (chunks = new Array<string>(parts)));
        chunks[part] = row.data;
        for (let i = 0; i < parts; i++) if (typeof chunks[i] !== "string") return;
        this.pending.delete(row.id);
        // Each part is base64 of its own bytes, so parts decode on their own.
        const decoded = chunks.map(decodeBase64);
        const out = new Int8Array(decoded.reduce((n, c) => n + c.length, 0));
        let offset = 0;
        for (const chunk of decoded) {
            out.set(chunk, offset);
            offset += chunk.length;
        }
        this.anims.set(row.id, out);
        this.revision++;
    }

    /**
     * Every row received, as sent, for the render workers (RenderDataWorkerPool). A worker poses every
     * skeletal NPC, so it needs these rows as much as the page does.
     */
    static getAll(): CustomSkeletalRow[] {
        return Array.from(this.source.values());
    }

    static base(id: number): Int8Array | undefined {
        return this.bases.get(id);
    }

    static anim(id: number): Int8Array | undefined {
        return this.anims.get(id);
    }
}

function isSampled(data: Int8Array): boolean {
    return data.length > 13 && data[0] === 0x54 && data[1] === 0x53 && data[2] === 0x4b && data[3] === 0x31;
}

/** A SkeletalSeq from the sampled format: its curves hold the per-frame values directly. */
export function decodeSampledSkeletalSeq(baseLoader: SeqBaseLoader, id: number, data: Int8Array): SkeletalSeq {
    const buffer = new ByteBuffer(data);
    buffer.offset = 4;
    const baseId = buffer.readUnsignedShort();
    const lastFrame = buffer.readUnsignedShort();
    const step = Math.max(1, buffer.readUnsignedByte());
    const samples = buffer.readUnsignedShort();
    const curveCount = buffer.readUnsignedShort();
    const base = baseLoader.load(baseId);
    const skeletalBase = base?.skeletalBase;
    if (!base || !skeletalBase) throw new Error("Custom skeletal animation " + id + ": missing base " + baseId);

    const boneCurves: Curve[][] = new Array(skeletalBase.bones.length);
    const sampleValues = new Float32Array(samples);
    for (let c = 0; c < curveCount; c++) {
        const bone = buffer.readUnsignedByte();
        const index = buffer.readUnsignedByte();
        const kind = buffer.readUnsignedByte();
        const curve = new Curve(c);
        curve.startTick = 0;
        curve.endTick = lastFrame;
        curve.values = new Float32Array(lastFrame + 1);
        if (kind === 0) {
            curve.values.fill(buffer.readFloat());
        } else {
            const quantum = buffer.readFloat();
            let value = 0;
            for (let s = 0; s < samples; s++) {
                let raw = 0;
                let shift = 0;
                for (;;) {
                    const byte = buffer.readUnsignedByte();
                    raw += (byte & 127) * Math.pow(2, shift);
                    if (byte < 128) break;
                    shift += 7;
                }
                value += raw % 2 === 0 ? raw / 2 : -(raw + 1) / 2;   // zigzag
                sampleValues[s] = value * quantum;
            }
            for (let frame = 0; frame <= lastFrame; frame++) {
                if (samples < 2) {
                    curve.values[frame] = sampleValues[0];
                    continue;
                }
                // Sample s sits at frame s * step, except the last one, which is the last frame.
                const s0 = Math.min(Math.floor(frame / step), samples - 2);
                const f0 = s0 * step;
                const f1 = s0 + 1 === samples - 1 ? lastFrame : (s0 + 1) * step;
                const t = f1 > f0 ? Math.min(1, Math.max(0, (frame - f0) / (f1 - f0))) : 1;
                curve.values[frame] = sampleValues[s0] + (sampleValues[s0 + 1] - sampleValues[s0]) * t;
            }
        }
        curve.minValue = curve.values[0];
        curve.maxValue = curve.values[lastFrame];
        if (bone >= boneCurves.length || index > 8) continue;
        (boneCurves[bone] ??= new Array(9))[index] = curve;
    }

    const seq = Object.create(SkeletalSeq.prototype) as SkeletalSeq;
    Object.assign(seq, {
        id,
        version: 1,
        base,
        skeletalBase,
        poseId: 0,
        curveCount,
        boneCurves,
        curves: new Array(base.count),
        hasAlphaTransform: false,
    });
    return seq;
}

/** Resolves custom skeletal animation ids from the registry: the cache's own otherwise. */
export class CustomSkeletalSeqLoader implements SkeletalSeqLoader {
    private readonly customCache = new Map<number, SkeletalSeq>();
    private revision = -1;

    constructor(
        private readonly base: SkeletalSeqLoader | undefined,
        private readonly baseLoader: SeqBaseLoader,
    ) {}

    load(id: number): SkeletalSeq | undefined {
        const data = CustomSkeletalRegistry.anim(id);
        if (!data) return this.base?.load(id);
        if (this.revision !== CustomSkeletalRegistry.revision) {
            this.customCache.clear();
            this.revision = CustomSkeletalRegistry.revision;
        }
        const cached = this.customCache.get(id);
        if (cached) return cached;
        try {
            const seq = isSampled(data)
                ? decodeSampledSkeletalSeq(this.baseLoader, id, data)
                : SkeletalSeq.load(this.baseLoader, id, data);
            this.customCache.set(id, seq);
            return seq;
        } catch (error) {
            // Usually the frame base has not arrived yet: a static pose until it does.
            return undefined;
        }
    }

    clearCache(): void {
        this.customCache.clear();
        this.base?.clearCache();
    }
}
