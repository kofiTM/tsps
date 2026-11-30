import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { ParticleData } from "../render/particles/ParticleData";
import { INSTANCE_FLOATS, MAX_PARTICLES, ParticleSystem } from "../render/particles/ParticleSystem";

// The real dataset, as RS3CapeParticles.plugin.js turns custom-particles.json into rows.
const file = [join(__dirname, ".."), process.cwd()]
    .map((client) => join(client, "..", "server", "data", "definitions", "custom-particles.json"))
    .find((path) => existsSync(path))!;
const data = JSON.parse(readFileSync(file, "utf8"));
const rows = [
    ...Object.entries(data.textures).map(([id, png]) => ({ kind: "texture", id: Number(id), png })),
    ...Object.entries(data.effectors).map(([id, e]: [string, any]) => ({ kind: "effector", id: Number(id), ...e })),
    ...Object.entries(data.configs).map(([id, c]: [string, any]) => ({ kind: "config", id: Number(id), ...c })),
    ...Object.entries(data.items).map(([id, item]: [string, any]) => ({ kind: "item", id: Number(id), ...item })),
];
ParticleData.clear();
ParticleData.register(rows);
ParticleData.setTestAtlas(Object.keys(data.textures).map(Number));

const MASTER_COMP = 50366, ATTACK_MASTER = 50341;
const identity = new Float32Array(256 * 12);
for (let l = 0; l < 256; l++) identity[l * 12] = identity[l * 12 + 5] = identity[l * 12 + 10] = 1;

function app(cape: number, extra: Record<string, unknown> = {}) {
    const equip = new Array(14).fill(-1);
    equip[1] = cape;
    return { equip, gender: 0, npcTransformationId: -1, ...extra };
}

/** A test clock: every system made by `make` reads `clock.now`. */
const clock = { now: 1000 };
function make(): ParticleSystem {
    return new ParticleSystem(() => clock.now);
}

/** Runs `seconds` of 60 fps frames with every player submitted each frame. */
function run(system: ParticleSystem, players: number, cape: number, seconds: number): void {
    for (let f = 0; f < seconds * 60; f++) {
        clock.now += 1000 / 60;
        for (let p = 0; p < players; p++) system.submit(p, app(cape), identity, 3200 + p * 2, 3200, 0, 0, (f * 7) & 2047);
        system.frame();
    }
}

test("only an appearance wearing a particle cape is wanted", () => {
    const system = make();
    assert.equal(system.wantsPlayer(app(MASTER_COMP)), true);
    assert.equal(system.wantsPlayer(app(ATTACK_MASTER)), true);
    assert.equal(system.wantsPlayer(app(9748)), false);                       // OSRS attack cape (t)
    assert.equal(system.wantsPlayer(app(MASTER_COMP, { npcTransformationId: 5 })), false);
    assert.equal(system.wantsPlayer(app(MASTER_COMP, { firstPersonArmsOnly: true })), false);
    assert.equal(system.wantsPlayer(undefined), false);
});

test("every ported cape has emitters on real configs, male and female", () => {
    for (const id of Object.keys(data.items).map(Number)) {
        for (const female of [false, true]) {
            const emitters = ParticleData.emittersFor(id, female)!;
            assert.ok(emitters.length >= 3, `item ${id}`);
            for (const e of emitters) assert.ok(ParticleData.config(e.config), `item ${id} config ${e.config}`);
        }
    }
});

test("emitters are posed like player.vert: label matrix, then yaw, then tile + floor", () => {
    const system = make() as any;
    const corner = ParticleData.emittersFor(ATTACK_MASTER, false)![0].corners[0];
    // a pose that lifts the corner's bone by 10 units
    const lifted = new Float32Array(identity);
    lifted[corner[3] * 12 + 7] = -10;
    system.submit(1, app(ATTACK_MASTER), lifted, 100, 200, -0.5, 4, 0);
    const a = system.anchors.get(1);
    assert.ok(Math.abs(a.corners[0] - (100 + corner[0] / 128)) < 1e-9);
    assert.ok(Math.abs(a.corners[1] - ((corner[1] - 10 + 4) / 128 - 0.5)) < 1e-9);
    assert.ok(Math.abs(a.corners[2] - (200 + corner[2] / 128)) < 1e-9);
    // a quarter turn (512): x' = z, z' = -x, as vec4(p, 1) * rotationY
    system.submit(1, app(ATTACK_MASTER), identity, 100, 200, 0, 0, 512);
    assert.ok(Math.abs(a.corners[0] - (100 + corner[2] / 128)) < 1e-6);
    assert.ok(Math.abs(a.corners[2] - (200 - corner[0] / 128)) < 1e-6);
});

test("particles leave the cape, stay near it, fade out, and every value is finite", () => {
    const system = make();
    run(system, 1, MASTER_COMP, 3);
    const count = system.instanceCount;
    assert.ok(count > 20 && count < 1000, `count ${count}`);
    const inst = system.instances;
    for (let i = 0; i < count; i++) {
        const o = i * INSTANCE_FLOATS;
        for (let k = 0; k < INSTANCE_FLOATS; k++) assert.ok(Number.isFinite(inst[o + k]));
        assert.ok(Math.hypot(inst[o] - 3200, inst[o + 2] - 3200) < 4, "within a few tiles");
        assert.ok(inst[o + 3] > 0 && inst[o + 3] < 0.5, "sprite smaller than half a tile");
        assert.ok(inst[o + 7] >= 0 && inst[o + 7] <= 1);
    }
});

test("a crowd never goes over the cap", () => {
    const system = make();
    run(system, 120, MASTER_COMP, 3);
    assert.ok(system.instanceCount <= MAX_PARTICLES);
    assert.ok(system.instanceCount > MAX_PARTICLES / 2);
});

test("a hidden tab resumes quietly, and players no longer drawn stop emitting", () => {
    const system = make();
    run(system, 2, MASTER_COMP, 1);
    assert.ok(system.instanceCount > 0);
    // a 5 second gap (tab in the background): no burst, start over
    clock.now += 5000;
    system.frame();
    assert.equal(system.instanceCount, 0);
    // nobody submitted: what is flying dies out within its life (1.2 s at most)
    const system2 = make();
    run(system2, 2, MASTER_COMP, 1);
    for (let f = 1; f <= 120; f++) { clock.now += 1000 / 60; system2.frame(); }
    assert.equal(system2.instanceCount, 0);
});

test("bad input is ignored, never thrown", () => {
    const system = make();
    assert.doesNotThrow(() => system.submit(1, { equip: null }, undefined, NaN, 0, 0, 0, 0));
    assert.doesNotThrow(() => system.submit(1, app(MASTER_COMP), new Float32Array(3), 0, 0, 0, 0, 0));
    assert.doesNotThrow(() => ParticleData.register([null, { kind: "config", id: 1 }, { kind: "item", id: 2, male: "x" }] as any));
    assert.equal(system.enabled, true);
    ParticleData.setTestAtlas(Object.keys(data.textures).map(Number));   // register drops the atlas until it is rebuilt
});

test("cost: 50 master completionist capes for 5 seconds", () => {
    const system = make();
    const start = performance.now();
    run(system, 50, MASTER_COMP, 5);
    const perFrame = (performance.now() - start) / (5 * 60);   // real time spent, per frame
    console.log(`  ${perFrame.toFixed(3)} ms a frame for 50 wearers, ${system.instanceCount} particles`);
    assert.ok(system.instanceCount > 1000, "the crowd is actually emitting");
    assert.ok(perFrame < 4, `${perFrame} ms a frame`);
});
