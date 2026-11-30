/**
 * RS3 worn-item particles (the RS3 master and completionist capes), simulated on the CPU and drawn
 * as camera-facing sprites by ParticleRendererGL / ParticleRendererGPU.
 *
 * Each frame the player renderers `submit` every drawn player: their appearance, this frame's
 * label (bone) pose matrices when the pose is GPU-animated, and where the model is drawn (tile
 * position, floor height, model y offset, rotation). The emitter triangles (ParticleData, in OSRS
 * model space with one bone per corner) are posed exactly as the player shader poses vertices, so
 * particles leave from the cape's hem wherever it swings. Particles live in world space: they stay
 * where they were emitted and trail behind a moving player, as in RS3.
 *
 * Physics (from the decoded RS3 emitter config): direction from the emitter triangle's normal
 * in the cape's REST pose turned with the player (not the animated cape: see Anchor.restCorners), tilted by the config's V (elevation) and H (heading) angles, speed eased from `speed` to `speedEnd` over
 * `speedChangePct` of the life, global effectors as a constant acceleration, size and colour eased
 * to their end values over their change percentages. Unit scales for speed, size and effectors are
 * reconstructed (no RS3 client source exists for them) and kept in TUNING.
 *
 * Stability: fixed-size typed arrays allocated once (no per-frame garbage), a hard cap on live
 * particles (MAX_PARTICLES) and per emitter, frame time clamped so a hidden tab never bursts,
 * emitters dropped once their player is no longer drawn, and any exception disables the system
 * for the session instead of reaching the renderer. localStorage "tsps.particles" = "off" turns it off.
 */
import { ParticleData, type ItemEmitter, type ParticleConfig } from "./ParticleData";

/** RS3 units and client cycles to render-world tiles and seconds. */
export const TUNING = {
    rs3UnitsPerTile: 512,
    cyclesPerSecond: 50,
    /** config speed is 16.16 fixed point RS3 units per cycle */
    speedFixed: 65536,
    /** effector vectors: RS3 units per cycle squared, scaled by this (reconstructed) */
    effectorFixed: 16384,
    /** RS3 units per config size step (reconstructed) */
    sizeUnits: 8,
    angleUnits: 2048,
};

export const MAX_PARTICLES = 4096;
const MAX_PER_EMITTER = 160;
const MAX_STEP_S = 0.1;
const RESET_GAP_S = 1.0;
const ANCHOR_TTL_MS = 1500;
const MAX_ANCHORS = 256;

/** Instance layout: x, y, z, size (tiles), r, g, b, a, atlas column. */
export const INSTANCE_FLOATS = 9;
/** Particle state stride (see the field offsets below). */
const S = 32;
const X = 0, DX = 3, V0 = 6, V1 = 7, VT = 8, AGE = 9, LIFE = 10, S0 = 11, S1 = 12, ST = 13,
    C0 = 14, C1 = 18, CT = 22, AT = 23, AX = 24, COL = 27, EV = 28;

interface Anchor {
    itemId: number;
    female: boolean;
    emitters: ItemEmitter[];
    /** Posed world corners, 9 numbers an emitter. */
    corners: Float64Array;
    /**
     * The same corners in the cape's rest pose (turned with the player, not animated): particles
     * launch along these, so a cape lifting behind a walking or running player doesn't fire its
     * particles out sideways (the Master max cape's hem emitters face straight down at rest but tilt
     * up to 64 degrees back while running). Where they start still follows the posed cape.
     */
    restCorners: Float64Array;
    debt: Float64Array;
    live: Int32Array;
    seenMs: number;
    revision: number;
}

function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

function rand(a: number, b: number): number {
    return a + (b - a) * Math.random();
}

function channel(argb: number, shift: number): number {
    return ((argb >>> shift) & 0xff) / 255;
}

export class ParticleSystem {
    private readonly state = new Float32Array(MAX_PARTICLES * S);
    /** Owner emitter of each particle: anchor slot * 64 + emitter index. */
    private readonly owner = new Int32Array(MAX_PARTICLES);
    readonly instances = new Float32Array(MAX_PARTICLES * INSTANCE_FLOATS);
    private readonly anchors = new Map<number, Anchor>();
    private readonly anchorSlots = new Map<number, number>();
    private readonly slotAnchors: (Anchor | undefined)[] = [];
    private count = 0;
    private lastMs = -1;
    private disabled = false;
    private reported = false;
    /** Instances written by the last frame(). */
    instanceCount = 0;

    /** `now`: the clock submits and frames are stamped with (tests pass their own). */
    constructor(private readonly now: () => number = () => performance.now()) {
        try {
            if (typeof localStorage !== "undefined" && localStorage.getItem("tsps.particles") === "off") this.disabled = true;
        } catch {}
    }

    get enabled(): boolean {
        return !this.disabled;
    }

    setEnabled(on: boolean): void {
        this.disabled = !on;
        if (!on) this.reset();
    }

    reset(): void {
        this.count = 0;
        this.instanceCount = 0;
        this.anchors.clear();
        this.anchorSlots.clear();
        this.slotAnchors.length = 0;
    }

    private fail(error: unknown): void {
        this.disabled = true;
        this.reset();
        if (!this.reported) {
            this.reported = true;
            console.error("[particles] disabled after an error", error);
        }
    }

    /** True when the appearance wears an item with particles (cheap: no allocation). */
    wantsPlayer(app: any): boolean {
        if (this.disabled || !app || !ParticleData.hasItems()) return false;
        if ((app.npcTransformationId ?? -1) >= 0 || app.firstPersonArmsOnly) return false;
        const equip: number[] | undefined = app.equip;
        if (!equip) return false;
        for (let i = 0; i < equip.length && i < 14; i++) {
            const id = equip[i];
            if (id >= 0 && ParticleData.emittersFor(id, false)) return true;
        }
        return false;
    }

    /**
     * One drawn player this frame. `matrices`: the pose's 3x4 label matrices (LabelPose), or
     * undefined for a CPU-posed frame (the emitters then use the cape's rest pose).
     * `tileX`/`tileZ`: render-world tiles (playerEcs x / 128); `groundY`: sampleHeightAtExactPlane;
     * `yOffset`: the player shader's model y offset; `rotation`: 0-2047 as the shader rotates.
     */
    submit(pid: number, app: any, matrices: Float32Array | undefined, tileX: number, tileZ: number,
        groundY: number, yOffset: number, rotation: number): void {
        if (this.disabled) return;
        try {
            if (!this.wantsPlayer(app)) return;
            const female = (app.gender | 0) === 1;
            let itemId = -1;
            let emitters: ItemEmitter[] | undefined;
            for (let i = 0; i < app.equip.length && i < 14 && !emitters; i++) {
                const id = app.equip[i];
                if (id >= 0) { emitters = ParticleData.emittersFor(id, female); itemId = id; }
            }
            if (!emitters || emitters.length === 0) return;
            const revision = ParticleData.revision;
            let anchor = this.anchors.get(pid);
            if (!anchor || anchor.itemId !== itemId || anchor.female !== female || anchor.revision !== revision) {
                if (!anchor && this.anchors.size >= MAX_ANCHORS) return;
                anchor = {
                    itemId, female, emitters, revision,
                    corners: new Float64Array(emitters.length * 9),
                    restCorners: new Float64Array(emitters.length * 9),
                    debt: new Float64Array(emitters.length),
                    live: new Int32Array(emitters.length),
                    seenMs: 0,
                };
                this.anchors.set(pid, anchor);
                this.assignSlot(pid, anchor);
            }
            anchor.seenMs = this.now();
            const angle = (rotation & 2047) * (Math.PI * 2 / 2048);
            const cos = Math.cos(angle), sin = Math.sin(angle);
            const out = anchor.corners;
            const rest = anchor.restCorners;
            for (let e = 0; e < emitters.length; e++) {
                const corners = emitters[e].corners;
                for (let k = 0; k < 3; k++) {
                    const c = corners[k];
                    let x = c[0], y = c[1], z = c[2];
                    const r = e * 9 + k * 3;
                    rest[r] = (x * cos + z * sin) / 128;
                    rest[r + 1] = y / 128;
                    rest[r + 2] = (-x * sin + z * cos) / 128;
                    const o = (c[3] | 0) * 12;
                    if (matrices && o >= 0 && o + 11 < matrices.length) {
                        const px = x, py = y, pz = z;
                        x = matrices[o] * px + matrices[o + 1] * py + matrices[o + 2] * pz + matrices[o + 3];
                        y = matrices[o + 4] * px + matrices[o + 5] * py + matrices[o + 6] * pz + matrices[o + 7];
                        z = matrices[o + 8] * px + matrices[o + 9] * py + matrices[o + 10] * pz + matrices[o + 11];
                    }
                    // vec4(pos, 1) * rotationY(angle), as player.vert / actor.wgsl
                    const rx = x * cos + z * sin;
                    const rz = -x * sin + z * cos;
                    const i = e * 9 + k * 3;
                    out[i] = tileX + rx / 128;
                    out[i + 1] = (y + yOffset) / 128 + groundY;
                    out[i + 2] = tileZ + rz / 128;
                }
            }
        } catch (error) {
            this.fail(error);
        }
    }

    private assignSlot(pid: number, anchor: Anchor): void {
        let slot = this.anchorSlots.get(pid);
        if (slot === undefined) {
            slot = this.slotAnchors.indexOf(undefined);
            if (slot < 0) slot = this.slotAnchors.length;
            this.anchorSlots.set(pid, slot);
        }
        this.slotAnchors[slot] = anchor;
        // particles of the anchor's previous item keep flying; they are no longer counted
    }

    /** Steps the simulation to now and fills `instances`; returns the instance count. */
    frame(nowMs: number = this.now()): number {
        if (this.disabled) return (this.instanceCount = 0);
        try {
            return (this.instanceCount = this.step(nowMs));
        } catch (error) {
            this.fail(error);
            return 0;
        }
    }

    private step(nowMs: number): number {
        let dt = this.lastMs < 0 ? 0 : (nowMs - this.lastMs) / 1000;
        this.lastMs = nowMs;
        if (!(dt >= 0) || dt > RESET_GAP_S) {     // hidden tab or clock jump: start over quietly
            this.count = 0;
            for (const a of this.anchors.values()) { a.debt.fill(0); a.live.fill(0); }
            dt = 0;
        }
        dt = Math.min(dt, MAX_STEP_S);

        for (const [pid, anchor] of this.anchors) {
            if (nowMs - anchor.seenMs > ANCHOR_TTL_MS) {
                this.anchors.delete(pid);
                const slot = this.anchorSlots.get(pid);
                if (slot !== undefined) { this.slotAnchors[slot] = undefined; this.anchorSlots.delete(pid); }
            }
        }

        this.update(dt);
        if (dt > 0) {
            for (const [pid, anchor] of this.anchors) {
                // Only players drawn this frame emit (not culled, not out of range).
                if (nowMs - anchor.seenMs > 100) continue;
                this.emit(this.anchorSlots.get(pid) ?? 0, anchor, dt);
            }
        }
        return this.write();
    }

    private emit(slot: number, anchor: Anchor, dt: number): void {
        for (let e = 0; e < anchor.emitters.length; e++) {
            const config = ParticleData.config(anchor.emitters[e].config);
            if (!config) continue;
            anchor.debt[e] += dt * rand(config.rate[0], config.rate[1]);
            let spawns = Math.floor(anchor.debt[e]);
            anchor.debt[e] -= spawns;
            while (spawns-- > 0 && this.count < MAX_PARTICLES && anchor.live[e] < MAX_PER_EMITTER) {
                if (!this.spawn(slot, e, anchor, config)) break;
                anchor.live[e]++;
            }
        }
    }

    /** Starts one particle; false while its sprite isn't decoded yet. */
    private spawn(slot: number, e: number, anchor: Anchor, c: ParticleConfig): boolean {
        const atlas = ParticleData.atlas();
        const column = atlas?.columns.get(c.texture);
        if (column === undefined) return false;
        const p = this.count++ * S;
        const st = this.state;
        this.owner[this.count - 1] = slot * 64 + e;
        const q = anchor.corners, o = e * 9;
        // a random point in the emitter triangle
        let r1 = Math.random(), r2 = Math.random();
        if (r1 + r2 > 1) { r1 = 1 - r1; r2 = 1 - r2; }
        const ax = q[o], ay = q[o + 1], az = q[o + 2];
        st[p + X] = ax + r1 * (q[o + 3] - ax) + r2 * (q[o + 6] - ax);
        st[p + X + 1] = ay + r1 * (q[o + 4] - ay) + r2 * (q[o + 7] - ay);
        st[p + X + 2] = az + r1 * (q[o + 5] - az) + r2 * (q[o + 8] - az);
        // launch frame from the rest-pose triangle (see Anchor.restCorners)
        const w = anchor.restCorners;
        const bx = w[o + 3] - w[o], by = w[o + 4] - w[o + 1], bz = w[o + 5] - w[o + 2];
        const cx = w[o + 6] - w[o], cy = w[o + 7] - w[o + 1], cz = w[o + 8] - w[o + 2];
        // frame: normal (RS3's winding: y was flipped), edge, and their cross
        let nx = cy * bz - cz * by, ny = cz * bx - cx * bz, nz = cx * by - cy * bx;
        let nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
        let tl = Math.hypot(bx, by, bz) || 1;
        const tx = bx / tl, ty = by / tl, tz = bz / tl;
        const ux = ny * tz - nz * ty, uy = nz * tx - nx * tz, uz = nx * ty - ny * tx;
        const turn = (Math.PI * 2) / TUNING.angleUnits;
        const h = rand(c.angles[0], c.angles[1]) * turn;
        const v = rand(c.angles[2], c.angles[3]) * turn;
        const sv = Math.sin(v), cv = Math.cos(v), ch = Math.cos(h), sh = Math.sin(h);
        // V is the elevation above the emitter's surface (512 = straight out along the normal),
        // H the heading around it from the first edge: the completionist capes' V of ~90 degrees
        // sends their sparkles straight off the cape's back, a trail behind the wearer.
        st[p + DX] = sv * nx + cv * (ch * tx + sh * ux);
        st[p + DX + 1] = sv * ny + cv * (ch * ty + sh * uy);
        st[p + DX + 2] = sv * nz + cv * (ch * tz + sh * uz);
        const perSecond = TUNING.cyclesPerSecond / TUNING.speedFixed / TUNING.rs3UnitsPerTile;
        const life = Math.max(0.05, rand(c.life[0], c.life[1]) / TUNING.cyclesPerSecond);
        st[p + V0] = rand(c.speed[0], c.speed[1]) * perSecond;
        st[p + V1] = (c.speedEnd ?? rand(c.speed[0], c.speed[1])) * perSecond;
        st[p + VT] = Math.max(0.01, life * (c.speedChangePct ?? 100) / 100);
        st[p + AGE] = 0;
        st[p + LIFE] = life;
        const sizeTiles = TUNING.sizeUnits / TUNING.rs3UnitsPerTile;
        st[p + S0] = rand(c.size[0], c.size[1]) * sizeTiles;
        st[p + S1] = (c.sizeEnd ?? c.size[1]) * sizeTiles;
        st[p + ST] = Math.max(0.01, life * (c.sizeChangePct ?? 100) / 100);
        const t = Math.random();
        const end = c.colourEnd ?? c.colour[1];
        for (let k = 0; k < 4; k++) {
            const shift = k === 3 ? 24 : 16 - k * 8;   // r, g, b, a
            st[p + C0 + k] = lerp(channel(c.colour[0], shift), channel(c.colour[1], shift), t);
            st[p + C1 + k] = channel(end, shift);
        }
        st[p + CT] = Math.max(0.01, life * (c.colourChangePct ?? 100) / 100);
        st[p + AT] = Math.max(0.01, life * (c.alphaChangePct ?? 100) / 100);
        // global effectors: constant acceleration (RS3 +y up is -y here)
        let gx = 0, gy = 0, gz = 0;
        for (const id of c.globalEffectors ?? []) {
            const vec = ParticleData.effector(id)?.vector;
            if (!vec) continue;
            gx += vec[0]; gy -= vec[1]; gz += vec[2];
        }
        const accel = (TUNING.cyclesPerSecond * TUNING.cyclesPerSecond) / TUNING.effectorFixed / TUNING.rs3UnitsPerTile;
        st[p + AX] = gx * accel; st[p + AX + 1] = gy * accel; st[p + AX + 2] = gz * accel;
        st[p + COL] = column;
        st[p + EV] = 0; st[p + EV + 1] = 0; st[p + EV + 2] = 0;
        return true;
    }

    private update(dt: number): void {
        const st = this.state;
        let i = 0;
        while (i < this.count) {
            const p = i * S;
            const age = st[p + AGE] + dt;
            if (age >= st[p + LIFE]) {
                this.release(i);
                continue;
            }
            st[p + AGE] = age;
            const speed = lerp(st[p + V0], st[p + V1], Math.min(1, age / st[p + VT]));
            for (let k = 0; k < 3; k++) {
                st[p + EV + k] += st[p + AX + k] * dt;
                st[p + X + k] += (st[p + DX + k] * speed + st[p + EV + k]) * dt;
            }
            i++;
        }
    }

    /** Removes particle i (swaps the last one into its place). */
    private release(i: number): void {
        const owner = this.owner[i];
        const anchor = this.slotAnchors[owner >> 6];
        const e = owner & 63;
        if (anchor && e < anchor.live.length && anchor.live[e] > 0) anchor.live[e]--;
        const last = --this.count;
        if (i !== last) {
            this.state.copyWithin(i * S, last * S, last * S + S);
            this.owner[i] = this.owner[last];
        }
    }

    private write(): number {
        const st = this.state, out = this.instances;
        for (let i = 0; i < this.count; i++) {
            const p = i * S, o = i * INSTANCE_FLOATS;
            const age = st[p + AGE];
            out[o] = st[p + X]; out[o + 1] = st[p + X + 1]; out[o + 2] = st[p + X + 2];
            out[o + 3] = lerp(st[p + S0], st[p + S1], Math.min(1, age / st[p + ST]));
            const tc = Math.min(1, age / st[p + CT]);
            out[o + 4] = lerp(st[p + C0], st[p + C1], tc);
            out[o + 5] = lerp(st[p + C0 + 1], st[p + C1 + 1], tc);
            out[o + 6] = lerp(st[p + C0 + 2], st[p + C1 + 2], tc);
            out[o + 7] = lerp(st[p + C0 + 3], st[p + C1 + 3], Math.min(1, age / st[p + AT]));
            out[o + 8] = st[p + COL];
        }
        return this.count;
    }

    /** Live particles and emitting players, for the profiler / ::particles. */
    stats(): { particles: number; players: number; enabled: boolean } {
        return { particles: this.count, players: this.anchors.size, enabled: !this.disabled };
    }
}

/** The one simulation both renderers share. */
export const capeParticles = new ParticleSystem();
