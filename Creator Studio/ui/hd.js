// 117 HD for one model: how the game's 117 HD plugin lights and colours a player or an NPC, so the Studio can
// show a model the way the game shows it with that plugin on. Runs in the browser (the viewer) and in Node (the
// command line's pictures and the tests).
//
// Every rule here is the game client's own, read from its 117 HD plugin (Server/client/game/plugins/hd):
//   HdShader.ts / webgpu/hdSceneShaders.ts   a player or NPC is drawn from its UNSHADED face colours with smooth
//                                            normals; the plugin "replaces baked shading with smooth lighting"
//   render/buffer/ActorNormals.ts            those normals: unit face normals summed over every vertex that sits on
//                                            the same spot in the rest pose, rebuilt for each pose, packed in 16 bits
//   hd-lighting.glsl / .wgsl.ts  hdShade     colour = base x (ambient + sun x facing x shadow), in linear light
//   HdPlugin.ts / webgpu/HdWebGPU.ts         the area's ambient x 0.74 and sun x 0.9, the sun's direction, the
//                                            2048 pixel shadow map with its 3 x 3 filter, strength 0.5
//   webgpu/hd-tonemap.ts                     WebGPU: exposure 0.6, ACES filmic curve, saturation 1.12, gamma 2.2
//   hd-lighting.glsl (end of hdShade)        WebGL: saturation 1.12, x 0.6, gamma 2.2, no filmic curve
// The plugin is a port of 117 HD (c) 2021 117, BSD 2-Clause licence: docs/LICENSE-117HD.txt.
//
// Not drawn here (say so to the user): ambient occlusion, bloom, depth of field, fog and mist, lamp and torch light,
// 117 HD's replacement textures and their normal maps (the Studio shows a textured face in its average colour).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./hd-environments.js'));
  else root.HD = factory(root.HD_ENVIRONMENTS);
})(typeof self !== 'undefined' ? self : this, function (ENV_ROWS) {
  'use strict';
  const GAMMA = 2.2, AMBIENT_SCALE = 0.74, SUN_SCALE = 0.9, EXPOSURE = 0.6, SATURATION = 1.12, CONTRAST = 1;
  const SHADOW_STRENGTH = 0.5, SHADOW_BIAS_TILES = 0.03, SHADOW_MAP = 2048, SHADOW_EXTENT_MAX = 48, DRAW_DISTANCE = 25, TILE = 128;
  const NEUTRAL = 90 / 127;       // a textured face: "neutral brightness" in place of the baked shading
  const BRIGHTNESS = 0.8;         // the Studio's palette (lib/model.js). The game's Screen brightness slider sets this: 1.0 at 0, 0.75 at 50, 0.5 at 100
  const ENV = ENV_ROWS && ENV_ROWS.length ? ENV_ROWS : [['default', 0.75, [151, 186, 255], 2.8, [255, 255, 255], -128, 55]];
  /** How the game can draw it. Its GPU plugin's "Renderer" setting; Automatic takes WebGPU when the browser has it. */
  const RENDERERS = [['webgpu', 'WebGPU (what the game picks)'], ['webgpu-plain', 'WebGPU, HDR off'], ['webgl', 'WebGL']];

  /** One area's light, ready to use: ambient and sun as linear RGB factors, dir pointing AT the sun (x east, y down, z north). */
  function environment(name) {
    const row = ENV.find((r) => r[0] === name) || ENV[0], p = row[5] * Math.PI / 180, y = row[6] * Math.PI / 180;
    return { name: row[0], ambient: row[2].map((c) => c / 255 * row[1] * AMBIENT_SCALE), sun: row[4].map((c) => c / 255 * row[3] * SUN_SCALE),
      dir: [Math.cos(p) * Math.sin(y), Math.sin(p), Math.cos(p) * Math.cos(y)], pitch: row[5], yaw: row[6] };
  }
  const pretty = (n) => n.toLowerCase().split('_').map((w) => (w.length > 2 || /^[a-z]$/.test(w) ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
  /** For a menu: the default first, then every area whose light differs from it, by name. [[name, label]] */
  function environmentList() {
    const key = (r) => JSON.stringify(r.slice(1)), base = key(ENV[0]);
    const rest = ENV.slice(1).filter((r) => key(r) !== base).map((r) => [r[0], pretty(r[0])]).sort((a, b) => a[1].localeCompare(b[1]));
    return [[ENV[0][0], 'Default (most of the surface; custom arenas)']].concat(rest);
  }

  /** ActorNormals.packActorNormal: a direction in 16 bits (octahedral, 8 bits each way). 0 means "no normal". */
  function packNormal(x, y, z) {
    const length = Math.abs(x) + Math.abs(y) + Math.abs(z);
    if (length < 1e-10) return 0;
    x /= length; y /= length;
    if (z < 0) { const oldX = x; x = (1 - Math.abs(y)) * (x < 0 ? -1 : 1); y = (1 - Math.abs(oldX)) * (y < 0 ? -1 : 1); }
    return Math.round(128 + x * 127) | (Math.round(128 + y * 127) << 8);
  }
  /** hdActorNormal in the plugin's shaders: the direction those 16 bits give back. */
  function unpackNormal(word) {
    const x = ((word & 255) - 128) / 127, y = ((word >> 8 & 255) - 128) / 127; let nx = x, ny = y; const nz = 1 - Math.abs(x) - Math.abs(y);
    if (nz < 0) { nx = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1); ny = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1); }
    const l = Math.hypot(nx, ny, nz) || 1;
    return [nx / l, ny / l, nz / l];
  }
  const weldCache = typeof WeakMap === 'function' ? new WeakMap() : null;
  /** Which vertices share a spot in the rest pose (the plugin welds once, in the rest pose). */
  function weld(mesh) {
    let g = weldCache && weldCache.get(mesh);
    if (g && g.groups.length === mesh.nv) return g;
    const seen = new Map(), groups = new Int32Array(mesh.nv);
    for (let i = 0; i < mesh.nv; i++) { const k = mesh.vx[i] + ':' + mesh.vy[i] + ':' + mesh.vz[i]; let id = seen.get(k); if (id === undefined) { id = seen.size; seen.set(k, id); } groups[i] = id; }
    g = { groups, count: seen.size };
    if (weldCache) weldCache.set(mesh, g);
    return g;
  }
  /**
   * ActorNormals.buildActorNormals. mesh: the model at rest (vx, vy, vz, fa, fb, fc). P: its vertices as posed now
   * [x0,y0,z0,...] (the rest pose when left out). hidden(f): faces the game never draws (they take no part).
   * Returns { normals: Float32Array(nv*3) the smooth normals as the shader unpacks them (0,0,0 where there is none),
   *           faces: Float32Array(nf*3) each face's own unit normal, pointing out of the side the game draws }.
   */
  function actorNormals(mesh, P, hidden) {
    const { groups, count } = weld(mesh), nv = mesh.nv, nf = mesh.nf, sums = new Float32Array(count * 3), faces = new Float32Array(nf * 3);
    const X = (i) => (P ? P[i * 3] : mesh.vx[i]), Y = (i) => (P ? P[i * 3 + 1] : mesh.vy[i]), Z = (i) => (P ? P[i * 3 + 2] : mesh.vz[i]);
    for (let f = 0; f < nf; f++) {
      const a = mesh.fa[f], b = mesh.fb[f], c = mesh.fc[f];
      const abX = X(b) - X(a), abY = Y(b) - Y(a), abZ = Z(b) - Z(a), acX = X(c) - X(a), acY = Y(c) - Y(a), acZ = Z(c) - Z(a);
      const nx = abY * acZ - abZ * acY, ny = abZ * acX - abX * acZ, nz = abX * acY - abY * acX, l2 = nx * nx + ny * ny + nz * nz;
      if (l2 < 1e-20) continue;
      const inv = 1 / Math.sqrt(l2), sx = nx * inv, sy = ny * inv, sz = nz * inv;
      faces[f * 3] = sx; faces[f * 3 + 1] = sy; faces[f * 3 + 2] = sz;
      if (hidden && hidden(f)) continue;
      for (const v of [a, b, c]) { const g = groups[v] * 3; sums[g] += sx; sums[g + 1] += sy; sums[g + 2] += sz; }
    }
    const normals = new Float32Array(nv * 3);
    for (let i = 0; i < nv; i++) {
      const g = groups[i] * 3, word = packNormal(sums[g], sums[g + 1], sums[g + 2]);
      if (!word) continue;
      const n = unpackNormal(word); normals[i * 3] = n[0]; normals[i * 3 + 1] = n[1]; normals[i * 3 + 2] = n[2];
    }
    return { normals, faces };
  }

  /** The client's hslToRgb(hsl, brightness): a 16-bit game colour as the screen colour it has before any light, 0..1. */
  function hslToRgb(hsl, brightness) {
    const hue = (hsl >> 10 & 63) / 64 + 0.0078125, sat = (hsl >> 7 & 7) / 8 + 0.0625, lum = (hsl & 127) / 128, b = brightness === undefined ? BRIGHTNESS : brightness;
    let xt;
    if (hue < 1 / 3) xt = [6 * (1 / 3 - hue), 6 * hue, 0]; else if (hue < 2 / 3) xt = [0, 6 * (2 / 3 - hue), 6 * (hue - 1 / 3)]; else xt = [6 * (hue - 2 / 3), 0, 6 * (1 - hue)];
    return xt.map((v) => { const ct = 2 * sat * Math.min(v, 1) + (1 - sat); return Math.pow(Math.max(0, lum < 0.5 ? lum * ct : (1 - lum) * ct + (2 * lum - 1)), b); });
  }
  /** What the HD shader starts from for an untextured face: its unshaded colour, rounded to 8 bits as the client does. */
  function surface(hsl, brightness) { return hslToRgb(hsl, brightness).map((v) => Math.round(v * 255) / 255); }
  /** The same for a textured face: neutral brightness times the texture (here its average colour, as a game colour). */
  function texturedSurface(textureHsl, brightness) { return hslToRgb(textureHsl, brightness).map((v) => Math.round(v * NEUTRAL * 255) / 255); }

  /** hdShade without lamps or gloss: linear light. facing = max(normal . sun direction, 0); shadow 1 = fully lit. */
  function shadeLinear(surf, facing, shadow, env) {
    return [0, 1, 2].map((k) => Math.pow(Math.max(surf[k], 0), GAMMA) * (env.ambient[k] + env.sun[k] * facing * shadow));
  }
  const aces = (x) => Math.min(1, Math.max(0, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)));
  /** Linear light to the colour on screen (0..1), the way each renderer finishes a frame. */
  function finish(c, renderer) {
    const sat = (v, w) => { const l = w[0] * v[0] + w[1] * v[1] + w[2] * v[2]; return v.map((q) => l + (q - l) * SATURATION); };
    const contrast = (v) => v.map((q) => (q - 0.5) * CONTRAST + 0.5), clamp = (q) => Math.min(1, Math.max(0, q));
    if (renderer === 'webgl') return contrast(sat(c, [0.299, 0.587, 0.114])).map((q) => clamp(Math.pow(Math.max(q * EXPOSURE, 0), 1 / GAMMA)));
    const hdr = renderer !== 'webgpu-plain', toned = c.map((q) => (hdr ? aces(q * EXPOSURE) : clamp(q)));
    return contrast(sat(toned, [0.2126, 0.7152, 0.0722])).map((q) => Math.pow(clamp(q), 1 / GAMMA));
  }
  /** One call for a pixel: surface colour (0..1), the normal to light with, how much sun reaches it, the area, the renderer. */
  function shade(surf, normal, shadow, env, renderer) {
    const facing = Math.max(normal[0] * env.dir[0] + normal[1] * env.dir[1] + normal[2] * env.dir[2], 0);
    return finish(shadeLinear(surf, facing, shadow === undefined ? 1 : shadow, env), renderer || 'webgpu');
  }

  // ---- the shadow map: the plugin's, at the size a model in a viewer needs
  /** A shadow map texel in game units: the map is 2048 across and covers min(48, draw distance) tiles each way. */
  function texel(drawDistance) { return Math.min(SHADOW_EXTENT_MAX, Math.max(1, drawDistance || DRAW_DISTANCE)) * 2 * TILE / SHADOW_MAP; }
  /**
   * Where the sun looks from. centre [x,y,z] and radius: a ball that holds everything that casts a shadow.
   * opt.depth: how far either side of the centre, along the sun's direction, a shadow may still be caught (a floor
   * under the model catches its shadow well outside the ball; the game's own map reaches 100 tiles each way).
   * Returns { size (pixels), texel (units), half (units, across), depth (units, along the sun), U, V (the map's axes),
   *           dir, centre, matrix (Float32Array 16, column-major: world -> [u 0..1, v 0..1, depth 0 nearest the sun .. 1]) }.
   */
  function shadowSetup(env, centre, radius, opt) {
    opt = opt || {};
    let t = texel(opt.drawDistance), size = 256;
    const max = opt.maxSize || 2048;
    while (size * t < radius * 2.2 && size < max) size *= 2;
    if (size * t < radius * 2.2) t = radius * 2.2 / size;          // a model bigger than the map covers: coarser, as far away in game
    const L = env.dir, half = size * t / 2;
    // the plugin's lookAt(eye, target, up (0,-1,0)): forward is from the sun to the target
    const up = Math.abs(L[1]) > 0.99 ? [0, 0, 1] : [0, -1, 0], f = [-L[0], -L[1], -L[2]];
    let U = [f[1] * up[2] - f[2] * up[1], f[2] * up[0] - f[0] * up[2], f[0] * up[1] - f[1] * up[0]]; const ul = Math.hypot(U[0], U[1], U[2]); U = U.map((v) => v / ul);
    const V = [U[1] * f[2] - U[2] * f[1], U[2] * f[0] - U[0] * f[2], U[0] * f[1] - U[1] * f[0]];
    const depth = Math.max(half, opt.depth || 0), k = 1 / (2 * half), kz = 1 / (2 * depth), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const matrix = new Float32Array([U[0] * k, V[0] * k, -L[0] * kz, 0, U[1] * k, V[1] * k, -L[1] * kz, 0, U[2] * k, V[2] * k, -L[2] * kz, 0,
      0.5 - dot(U, centre) * k, 0.5 - dot(V, centre) * k, 0.5 + dot(L, centre) * kz, 1]);
    return { size, texel: t, half, depth, U, V, dir: L, centre, matrix };
  }
  const project = (s, x, y, z) => { const m = s.matrix; return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]]; };
  /**
   * The depth the sun sees, in software (the command line's pictures). casts(f): faces that cast: opaque ones that
   * face the sun (the game culls the far side in its shadow pass too). Returns Float32Array(size*size), 1 = nothing.
   */
  function shadowMap(mesh, P, faces, casts, s) {
    const S = s.size, map = new Float32Array(S * S).fill(1), L = s.dir;
    const X = (i) => (P ? P[i * 3] : mesh.vx[i]), Y = (i) => (P ? P[i * 3 + 1] : mesh.vy[i]), Z = (i) => (P ? P[i * 3 + 2] : mesh.vz[i]);
    for (let f = 0; f < mesh.nf; f++) {
      if (faces[f * 3] * L[0] + faces[f * 3 + 1] * L[1] + faces[f * 3 + 2] * L[2] <= 0 || (casts && !casts(f))) continue;
      const q = [mesh.fa[f], mesh.fb[f], mesh.fc[f]].map((v) => project(s, X(v), Y(v), Z(v)));
      const xs = q.map((p) => p[0] * S), ys = q.map((p) => p[1] * S), d = (xs[1] - xs[0]) * (ys[2] - ys[0]) - (xs[2] - xs[0]) * (ys[1] - ys[0]);
      if (Math.abs(d) < 1e-12) continue;
      const x0 = Math.max(0, Math.floor(Math.min(...xs))), x1 = Math.min(S - 1, Math.ceil(Math.max(...xs))), y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(S - 1, Math.ceil(Math.max(...ys)));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const w1 = ((px - xs[0]) * (ys[2] - ys[0]) - (xs[2] - xs[0]) * (py - ys[0])) / d, w2 = ((xs[1] - xs[0]) * (py - ys[0]) - (px - xs[0]) * (ys[1] - ys[0])) / d, w0 = 1 - w1 - w2;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * q[0][2] + w1 * q[1][2] + w2 * q[2][2], i = y * S + x;
        if (z < map[i]) map[i] = z;
      }
    }
    return map;
  }
  /**
   * hdShadow: how much sun reaches a point (1 all of it, 0.5 none at the plugin's strength). fn: the face's own
   * normal, turned toward the viewer. The sample is moved off the surface and the depth compared with a slope-scaled
   * bias, then averaged over 3 x 3 texels: all as the plugin does, with its numbers.
   */
  function shadowAt(map, s, pos, fn, strength) {
    const L = s.dir, k = strength === undefined ? SHADOW_STRENGTH : strength;
    const ndl = Math.min(1, Math.max(0, fn[0] * L[0] + fn[1] * L[1] + fn[2] * L[2])), sin = Math.sqrt(1 - ndl * ndl), off = s.texel * 1.5 * sin;
    const p = project(s, pos[0] + fn[0] * off, pos[1] + fn[1] * off, pos[2] + fn[2] * off);
    if (k === 0 || p[0] < 0 || p[1] < 0 || p[2] < 0 || p[0] > 1 || p[1] > 1 || p[2] > 1) return 1;
    const slope = Math.min(sin / Math.max(ndl, 0.001), 4), bias = (SHADOW_BIAS_TILES * TILE + s.texel * 2 * slope) / (2 * s.depth), S = s.size;
    let n = 0;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const x = Math.min(S - 1, Math.max(0, Math.floor(p[0] * S + dx))), y = Math.min(S - 1, Math.max(0, Math.floor(p[1] * S + dy)));
      if (p[2] - bias > map[y * S + x]) n++;
    }
    const edge = Math.min(p[0], 1 - p[0], p[1], 1 - p[1]), e = Math.min(1, Math.max(0, edge / 0.05)), fade = e * e * (3 - 2 * e);
    return 1 - n / 9 * k * fade;
  }

  // ---- the same rules as shaders, for the viewer (WebGL 1; GLSL ES 1.00)
  const F = (v) => { const s = String(+v.toFixed(7)); return s.includes('.') || s.includes('e') ? s : s + '.0'; };
  const glsl = {
    // p position, c surface colour + opacity, n smooth normal, f the face's own normal, o an overlay (heat map) rgb + weight
    vertex: 'attribute vec3 p; attribute vec4 c; attribute vec3 n; attribute vec3 f; attribute vec4 o; uniform mat4 m;' +
      ' varying vec4 vC; varying vec3 vN; varying vec3 vF; varying vec3 vP; varying vec4 vO;' +
      ' void main(){ vC = c; vN = n; vF = f; vP = p; vO = o; gl_Position = m * vec4(p, 1.0); }',
    fragment: `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec4 vC; varying vec3 vN; varying vec3 vF; varying vec3 vP; varying vec4 vO;
uniform vec3 uCam; uniform vec3 uL; uniform vec3 uAmbient; uniform vec3 uSun;
uniform float uMode;            // 0 WebGL, 1 WebGPU, 2 WebGPU with HDR off
uniform sampler2D uShadow; uniform mat4 uShadowM;
uniform vec3 uShadowP;          // texel (game units), map size (pixels), depth range (game units)
uniform float uShadowStrength;
float unpackDepth(vec4 v) { return dot(v, vec4(1.0, 1.0 / 255.0, 1.0 / 65025.0, 1.0 / 16581375.0)); }
float hdShadow(vec3 position, vec3 normal) {
  float ndl = clamp(dot(normal, uL), 0.0, 1.0);
  float sinAngle = sqrt(1.0 - ndl * ndl);
  vec3 p = (uShadowM * vec4(position + normal * (uShadowP.x * 1.5 * sinAngle), 1.0)).xyz;
  if (uShadowStrength == 0.0 || any(lessThan(p, vec3(0.0))) || any(greaterThan(p, vec3(1.0)))) return 1.0;
  float slope = min(sinAngle / max(ndl, 0.001), 4.0);
  float bias = (${F(SHADOW_BIAS_TILES * TILE)} + uShadowP.x * 2.0 * slope) / uShadowP.z;
  float shadow = 0.0;
  for (int x = -1; x <= 1; x++) {
    for (int y = -1; y <= 1; y++) {
      vec2 uv = (floor(p.xy * uShadowP.y + vec2(float(x), float(y))) + 0.5) / uShadowP.y;
      shadow += p.z - bias > unpackDepth(texture2D(uShadow, clamp(uv, 0.0, 1.0))) ? 1.0 : 0.0;
    }
  }
  float edge = min(min(p.x, 1.0 - p.x), min(p.y, 1.0 - p.y));
  return 1.0 - shadow / 9.0 * uShadowStrength * smoothstep(0.0, 0.05, edge);
}
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  vec3 viewDir = normalize(uCam - vP);
  vec3 faceNormal = vF;
  float len = dot(faceNormal, faceNormal);
  bool front = true;
  if (len > 1e-8) { faceNormal *= inversesqrt(len); front = dot(faceNormal, viewDir) >= 0.0; if (!front) faceNormal = -faceNormal; }
  else faceNormal = viewDir;
  vec3 normal = faceNormal;
  if (dot(vN, vN) > 1e-8) { normal = normalize(vN); if (!front) normal = -normal; }
  float shadow = hdShadow(vP, faceNormal);
  vec3 base = pow(max(vC.rgb, vec3(0.0)), vec3(${F(GAMMA)}));
  float diffuse = max(dot(normal, uL), 0.0);
  vec3 color = base * (uAmbient + uSun * diffuse * shadow);
  if (uMode < 0.5) {
    color = mix(vec3(dot(color, vec3(0.299, 0.587, 0.114))), color, ${F(SATURATION)});
    color = (color - 0.5) * ${F(CONTRAST)} + 0.5;
    color = pow(max(color * ${F(EXPOSURE)}, vec3(0.0)), vec3(${F(1 / GAMMA)}));
  } else {
    color = uMode < 1.5 ? aces(color * ${F(EXPOSURE)}) : clamp(color, 0.0, 1.0);
    color = mix(vec3(dot(color, vec3(0.2126, 0.7152, 0.0722))), color, ${F(SATURATION)});
    color = (color - 0.5) * ${F(CONTRAST)} + 0.5;
    color = pow(clamp(color, 0.0, 1.0), vec3(${F(1 / GAMMA)}));
  }
  gl_FragColor = vec4(mix(clamp(color, 0.0, 1.0), vO.rgb, vO.a), vC.a);
}`,
    // the sun's view: only faces turned toward the sun and at least half opaque cast (the plugin's shadow pass)
    shadowVertex: 'attribute vec3 p; attribute vec4 c; attribute vec3 f; uniform mat4 uShadowM; uniform vec3 uL; varying float vD;' +
      ' void main(){ vec3 q = (uShadowM * vec4(p, 1.0)).xyz; vD = q.z;' +
      ' gl_Position = (dot(f, uL) > 0.0 && c.a >= 0.5) ? vec4(q.xy * 2.0 - 1.0, q.z * 2.0 - 1.0, 1.0) : vec4(2.0, 2.0, 2.0, 1.0); }',
    shadowFragment: `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying float vD;
void main() {
  vec4 e = fract(clamp(vD, 0.0, 0.999999) * vec4(1.0, 255.0, 65025.0, 16581375.0));
  gl_FragColor = e - e.yzww * vec4(1.0 / 255.0, 1.0 / 255.0, 1.0 / 255.0, 0.0);
}`,
  };

  return { GAMMA, AMBIENT_SCALE, SUN_SCALE, EXPOSURE, SATURATION, CONTRAST, SHADOW_STRENGTH, SHADOW_BIAS_TILES, SHADOW_MAP, SHADOW_EXTENT_MAX, DRAW_DISTANCE, TILE, NEUTRAL, BRIGHTNESS,
    RENDERERS, ENVIRONMENTS: ENV, environment, environmentList, packNormal, unpackNormal, actorNormals, hslToRgb, surface, texturedSurface,
    shadeLinear, aces, finish, shade, texel, shadowSetup, shadowMap, shadowAt, project, glsl };
});
