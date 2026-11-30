/**
 * Draws capeParticles' sprites in the WebGL world pass, after the transparent players: one instanced
 * draw of camera-facing quads, alpha blended, depth tested against the scene, no depth writes.
 * Any failure (program, upload, draw) disables the renderer for the session.
 */
import PicoGL, { App, DrawCall, Program, Texture, UniformBuffer, VertexArray, VertexBuffer } from "picogl";

import { ParticleData } from "./ParticleData";
import { INSTANCE_FLOATS, MAX_PARTICLES, capeParticles } from "./ParticleSystem";

const VERT = `#version 300 es
precision highp float;
layout(std140, column_major) uniform;
uniform SceneUniforms {
    mat4 u_viewProjMatrix;
    mat4 u_viewMatrix;
    mat4 u_projectionMatrix;
    vec4 u_skyColor;
    vec4 u_sceneHslOverride;
    vec2 u_cameraPos;
    vec2 u_playerPos;
    float u_renderDistance;
    float u_fogDepth;
    float u_currentTime;
    float u_brightness;
    float u_colorBanding;
    float u_isNewTextureAnim;
};
uniform float u_columns;
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_posSize;
layout(location = 2) in vec4 a_color;
layout(location = 3) in float a_column;
out vec2 v_uv;
out vec4 v_color;
void main() {
    vec4 viewPos = u_viewMatrix * vec4(a_posSize.xyz, 1.0);
    viewPos.xy += a_corner * (a_posSize.w * 0.5);
    gl_Position = u_projectionMatrix * viewPos;
    v_uv = vec2((a_column + a_corner.x * 0.5 + 0.5) / u_columns, 0.5 - a_corner.y * 0.5);
    v_color = a_color;
}
`;

const FRAG = `#version 300 es
precision mediump float;
uniform sampler2D u_atlas;
in vec2 v_uv;
in vec4 v_color;
layout(location = 0) out vec4 fragColor;
void main() {
    vec4 texel = texture(u_atlas, v_uv);
    float alpha = texel.a * v_color.a;
    if (alpha < 0.004) discard;
    fragColor = vec4(texel.rgb * v_color.rgb, alpha);
}
`;

export class ParticleRendererGL {
    private program?: Program;
    private compiling = false;
    private failed = false;
    private vao?: VertexArray;
    private instanceBuffer?: VertexBuffer;
    private drawCall?: DrawCall;
    private atlasTexture?: Texture;
    private atlasRevision = -1;

    constructor(private readonly app: App) {}

    private fail(error: unknown): void {
        if (!this.failed) console.error("[particles] WebGL renderer disabled", error);
        this.failed = true;
    }

    private ensureProgram(): boolean {
        if (this.program) return true;
        if (this.compiling || this.failed) return false;
        this.compiling = true;
        (this.app as any).createPrograms([VERT, FRAG])
            .then(([program]: Program[]) => { this.program = program; })
            .catch((error: unknown) => this.fail(error))
            .finally(() => { this.compiling = false; });
        return false;
    }

    private ensureGeometry(sceneUniforms: UniformBuffer): boolean {
        if (this.drawCall) return true;
        const app = this.app;
        const corners = app.createVertexBuffer(PicoGL.FLOAT, 2, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
        this.instanceBuffer = app.createVertexBuffer(PicoGL.FLOAT, 4, new Float32Array(MAX_PARTICLES * INSTANCE_FLOATS), PicoGL.DYNAMIC_DRAW);
        const stride = INSTANCE_FLOATS * 4;
        this.vao = app.createVertexArray()
            .vertexAttributeBuffer(0, corners)
            .instanceAttributeBuffer(1, this.instanceBuffer, { size: 4, stride, offset: 0 } as any)
            .instanceAttributeBuffer(2, this.instanceBuffer, { size: 4, stride, offset: 16 } as any)
            .instanceAttributeBuffer(3, this.instanceBuffer, { size: 1, stride, offset: 32 } as any);
        this.drawCall = app.createDrawCall(this.program!, this.vao)
            .uniformBlock("SceneUniforms", sceneUniforms)
            .primitive(PicoGL.TRIANGLE_STRIP);
        return true;
    }

    private ensureAtlas(): boolean {
        const atlas = ParticleData.atlas();
        if (!atlas) return false;
        if (this.atlasTexture && this.atlasRevision === atlas.revision) return true;
        this.atlasTexture?.delete();
        this.atlasTexture = this.app.createTexture2D(atlas.pixels, atlas.width, atlas.height, {
            internalFormat: PicoGL.RGBA8,
            minFilter: PicoGL.LINEAR,
            magFilter: PicoGL.LINEAR,
            wrapS: PicoGL.CLAMP_TO_EDGE,
            wrapT: PicoGL.CLAMP_TO_EDGE,
        } as any);
        this.atlasRevision = atlas.revision;
        this.drawCall?.texture("u_atlas", this.atlasTexture).uniform("u_columns", atlas.width / atlas.height);
        return true;
    }

    /** Steps the simulation and draws it. Call once a frame inside the world pass. */
    draw(sceneUniforms: UniformBuffer | undefined): void {
        if (this.failed || !sceneUniforms || !capeParticles.enabled) return;
        try {
            const count = capeParticles.frame();
            if (count === 0 || !this.ensureProgram() || !this.ensureGeometry(sceneUniforms) || !this.ensureAtlas()) return;
            this.instanceBuffer!.data(capeParticles.instances.subarray(0, count * INSTANCE_FLOATS));
            this.drawCall!.texture("u_atlas", this.atlasTexture!);
            this.app.depthMask(false);
            this.app.enable(PicoGL.BLEND);
            this.drawCall!.drawRanges([0, 4, count]).draw();
            this.app.depthMask(true);
        } catch (error) {
            this.app.depthMask(true);
            this.fail(error);
        }
    }

    dispose(): void {
        try {
            this.atlasTexture?.delete();
            this.instanceBuffer?.delete();
            this.vao?.delete();
        } catch {}
    }
}

const renderers = new WeakMap<App, ParticleRendererGL>();

/** The world pass's particle draw for this GL app (one renderer per context). */
export function drawCapeParticlesGL(app: App | undefined, sceneUniforms: UniformBuffer | undefined): void {
    if (!app) return;
    let renderer = renderers.get(app);
    if (!renderer) {
        renderer = new ParticleRendererGL(app);
        renderers.set(app, renderer);
    }
    renderer.draw(sceneUniforms);
}
