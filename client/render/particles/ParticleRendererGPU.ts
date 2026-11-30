/**
 * Draws capeParticles' sprites in the WebGPU world pass (WebGPURenderer, after the alpha actors):
 * one instanced draw of camera-facing quads, alpha blended, depth tested, no depth writes. The
 * pipeline follows the pass: canvas or the HD extension's HDR format (colours linearised there),
 * and its MSAA twin through withSampleCount. Any failure disables the renderer for the session.
 */
import { GPU_BUFFER_USAGE, GPU_SHADER_STAGE, GPU_TEXTURE_USAGE, SCENE_DEPTH_FORMAT } from "../webgpu/bindings";
import { createScenePipeline, withSampleCount } from "../webgpu/multisample";
import type { WorldResources } from "../webgpu/WorldResources";
import { ParticleData } from "./ParticleData";
import { INSTANCE_FLOATS, MAX_PARTICLES, capeParticles } from "./ParticleSystem";

const WGSL = `
struct SceneMatrices {
    u_viewProjMatrix: mat4x4<f32>,
    u_viewMatrix: mat4x4<f32>,
    u_projectionMatrix: mat4x4<f32>,
};
struct ParticleUniforms {
    columns: f32,
    hdr: f32,
    _pad0: f32,
    _pad1: f32,
};
@group(0) @binding(0) var<uniform> scene: SceneMatrices;
@group(1) @binding(0) var u_atlas: texture_2d<f32>;
@group(1) @binding(1) var u_sampler: sampler;
@group(1) @binding(2) var<uniform> particle: ParticleUniforms;

struct Out {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) color: vec4<f32>,
};

@vertex
fn vs_particle(
    @builtin(vertex_index) vertexIndex: u32,
    @location(0) posSize: vec4<f32>,
    @location(1) color: vec4<f32>,
    @location(2) column: f32,
) -> Out {
    var corners = array<vec2<f32>, 4>(vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(-1.0, 1.0), vec2(1.0, 1.0));
    let corner = corners[vertexIndex];
    var viewPos = scene.u_viewMatrix * vec4<f32>(posSize.xyz, 1.0);
    viewPos = vec4<f32>(viewPos.xy + corner * (posSize.w * 0.5), viewPos.z, viewPos.w);
    let clip = scene.u_projectionMatrix * viewPos;
    var out: Out;
    // gl-matrix clip coords are GL-style (z in [-w, w]); WebGPU wants [0, w].
    out.position = vec4<f32>(clip.x, clip.y, (clip.z + clip.w) * 0.5, clip.w);
    out.uv = vec2<f32>((column + corner.x * 0.5 + 0.5) / particle.columns, 0.5 - corner.y * 0.5);
    out.color = color;
    return out;
}

@fragment
fn fs_particle(in: Out) -> @location(0) vec4<f32> {
    let texel = textureSample(u_atlas, u_sampler, in.uv);
    let alpha = texel.a * in.color.a;
    if (alpha < 0.004) { discard; }
    var rgb = texel.rgb * in.color.rgb;
    if (particle.hdr > 0.5) { rgb = pow(rgb, vec3<f32>(2.2)); }
    return vec4<f32>(rgb, alpha);
}
`;

export class ParticleRendererGPU {
    private failed = false;
    private module?: GPUShaderModule;
    private layout?: GPUBindGroupLayout;
    private pipelineLayout?: GPUPipelineLayout;
    private readonly pipelines = new Map<string, GPURenderPipeline>();
    private instanceBuffer?: GPUBuffer;
    private uniformBuffer?: GPUBuffer;
    private sampler?: GPUSampler;
    private atlasTexture?: GPUTexture;
    private bindGroup?: GPUBindGroup;
    private atlasRevision = -1;
    private lastLinear = -1;
    private readonly uniforms = new Float32Array(4);

    constructor(private readonly device: GPUDevice) {}

    private fail(error: unknown): void {
        if (!this.failed) console.error("[particles] WebGPU renderer disabled", error);
        this.failed = true;
    }

    private world?: WorldResources;

    private pipeline(world: WorldResources, format: GPUTextureFormat): GPURenderPipeline {
        if (world !== this.world) {           // rebuilt world resources: new scene layout
            this.world = world;
            this.pipelines.clear();
            this.pipelineLayout = undefined;
        }
        let pipeline = this.pipelines.get(format);
        if (!pipeline) {
            const device = this.device;
            this.module ??= device.createShaderModule({ code: WGSL, label: "cape-particles" });
            this.layout ??= device.createBindGroupLayout({
                label: "cape-particles layout",
                entries: [
                    { binding: 0, visibility: GPU_SHADER_STAGE.FRAGMENT, texture: { sampleType: "float" } },
                    { binding: 1, visibility: GPU_SHADER_STAGE.FRAGMENT, sampler: { type: "filtering" } },
                    { binding: 2, visibility: GPU_SHADER_STAGE.VERTEX | GPU_SHADER_STAGE.FRAGMENT, buffer: { type: "uniform" } },
                ],
            });
            // The scene's own group(0) layout: a bound bind group must match its pipeline layout.
            this.pipelineLayout ??= device.createPipelineLayout({ bindGroupLayouts: [world.sceneUniformsLayout, this.layout] });
            const blend = {
                color: { srcFactor: "src-alpha" as const, dstFactor: "one-minus-src-alpha" as const, operation: "add" as const },
                alpha: { srcFactor: "one" as const, dstFactor: "one-minus-src-alpha" as const, operation: "add" as const },
            };
            pipeline = createScenePipeline(device, {
                label: `cape-particles ${format}`,
                layout: this.pipelineLayout,
                vertex: {
                    module: this.module,
                    entryPoint: "vs_particle",
                    buffers: [{
                        arrayStride: INSTANCE_FLOATS * 4,
                        stepMode: "instance",
                        attributes: [
                            { shaderLocation: 0, offset: 0, format: "float32x4" },
                            { shaderLocation: 1, offset: 16, format: "float32x4" },
                            { shaderLocation: 2, offset: 32, format: "float32" },
                        ],
                    }],
                },
                fragment: { module: this.module, entryPoint: "fs_particle", targets: [{ format, blend }] },
                primitive: { topology: "triangle-strip", cullMode: "none" },
                depthStencil: { format: SCENE_DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: "less-equal" },
            });
            this.pipelines.set(format, pipeline);
        }
        return withSampleCount(pipeline, world.sampleCount ?? 1);
    }

    private ensureResources(linear: boolean): boolean {
        const atlas = ParticleData.atlas();
        if (!atlas || !this.layout) return false;
        const device = this.device;
        if (!this.instanceBuffer) {
            this.instanceBuffer = device.createBuffer({
                label: "cape-particles instances",
                size: MAX_PARTICLES * INSTANCE_FLOATS * 4,
                usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST,
            });
            this.uniformBuffer = device.createBuffer({
                label: "cape-particles uniforms",
                size: 16,
                usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
            });
            this.sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
        }
        if (!this.atlasTexture || this.atlasRevision !== atlas.revision) {
            this.atlasTexture?.destroy();
            this.atlasTexture = device.createTexture({
                label: "cape-particles atlas",
                size: { width: atlas.width, height: atlas.height },
                format: "rgba8unorm",
                usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST,
            });
            device.queue.writeTexture({ texture: this.atlasTexture }, atlas.pixels, { bytesPerRow: atlas.width * 4 }, { width: atlas.width, height: atlas.height });
            this.bindGroup = device.createBindGroup({
                layout: this.layout,
                entries: [
                    { binding: 0, resource: this.atlasTexture.createView() },
                    { binding: 1, resource: this.sampler! },
                    { binding: 2, resource: { buffer: this.uniformBuffer! } },
                ],
            });
            this.atlasRevision = atlas.revision;
            this.lastLinear = -1;
        }
        const lin = linear ? 1 : 0;
        if (lin !== this.lastLinear) {
            this.uniforms[0] = atlas.width / atlas.height;
            this.uniforms[1] = lin;
            device.queue.writeBuffer(this.uniformBuffer!, 0, this.uniforms);
            this.lastLinear = lin;
        }
        return true;
    }

    /** Steps the simulation and draws it into the world pass. */
    draw(pass: GPURenderPassEncoder, world: WorldResources | undefined, canvasFormat: GPUTextureFormat): void {
        if (this.failed || !world || !capeParticles.enabled) return;
        try {
            const count = capeParticles.frame();
            if (count === 0) return;
            const hdr = !!world.extensionActive && !!world.extension?.sceneColorFormat;
            const format = hdr ? world.extension!.sceneColorFormat! : canvasFormat;
            const pipeline = this.pipeline(world, format);
            if (!this.ensureResources(hdr)) return;
            this.device.queue.writeBuffer(this.instanceBuffer!, 0, capeParticles.instances.buffer,
                capeParticles.instances.byteOffset, count * INSTANCE_FLOATS * 4);
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, world.sceneBindGroup);
            pass.setBindGroup(1, this.bindGroup!);
            pass.setVertexBuffer(0, this.instanceBuffer!);
            pass.draw(4, count, 0, 0);
        } catch (error) {
            this.fail(error);
        }
    }
}

const renderers = new WeakMap<GPUDevice, ParticleRendererGPU>();

/** The world pass's particle draw for this device (one renderer per device). */
export function drawCapeParticlesGPU(device: GPUDevice | undefined, pass: GPURenderPassEncoder,
    world: WorldResources | undefined, canvasFormat: GPUTextureFormat | undefined): void {
    if (!device || !canvasFormat) return;
    let renderer = renderers.get(device);
    if (!renderer) {
        renderer = new ParticleRendererGPU(device);
        renderers.set(device, renderer);
    }
    renderer.draw(pass, world, canvasFormat);
}
