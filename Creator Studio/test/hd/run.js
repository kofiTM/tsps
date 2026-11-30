// 117 HD in the Studio (ui/hd.js): the rules worked out in plain code, checked against themselves, against the
// Studio's palette, against the command line's renderer, and (with "game") against the game client's own plugin.
//   node test/hd/run.js            the maths
//   node test/hd/run.js game       also read Server/client/game/plugins/hd and compare every number the Studio copied
// The shaders the viewer uses are checked in a browser: open  http://localhost:4777/ui/hd-check.html
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const HD = require('../../ui/hd.js'), M = require('../../lib/model.js'), R = require('../../lib/raster.js');
let n = 0; const ok = (what) => { n++; console.log('ok  ' + what); };
const near = (a, b, eps) => Math.abs(a - b) <= (eps === undefined ? 1e-9 : eps);
const quad = (x0, z0, x1, z1, y) => ({ v: [[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], f: [[0, 1, 2], [0, 2, 3]] });
const mesh = (parts, col) => { const vs = [], fs2 = [], cs = []; for (const p of parts) { const o = vs.length; vs.push(...p.v); fs2.push(...p.f.map((t) => t.map((i) => i + o))); p.f.forEach(() => cs.push(col)); } return M.fromArrays(vs, fs2, cs); };

// 1. colour: the client's shader formula is the Studio's palette, entry for entry
{ let worst = 0; for (let h = 0; h < 65536; h++) { const a = HD.hslToRgb(h, 0.8).map((v) => Math.min(255, v * 256 | 0)), p = M.PALETTE[h]; worst = Math.max(worst, Math.abs(a[0] - (p >> 16 & 255)), Math.abs(a[1] - (p >> 8 & 255)), Math.abs(a[2] - (p & 255))); }
  assert.strictEqual(worst, 0); ok('the client\'s colour formula gives the Studio\'s palette for all 65,536 game colours'); }

// 2. the default light: the plugin's sun (pitch -128, yaw 55) points up, west and south; its strengths
{ const e = HD.environment('default');
  assert.ok(near(e.dir[0], -0.50434, 1e-4) && near(e.dir[1], -0.78801, 1e-4) && near(e.dir[2], -0.35314, 1e-4));
  assert.ok(near(e.sun[0], 2.8 * 0.9) && near(e.ambient[2], 0.75 * 0.74) && near(e.ambient[0], 151 / 255 * 0.75 * 0.74));
  assert.strictEqual(HD.environment('no such area').name, 'default');
  const g = HD.environment('GOD_WARS_DUNGEON'); assert.ok(g.dir[1] < -0.95, 'a cave is lit from almost straight above');
  assert.ok(HD.environmentList().length > 40 && HD.environmentList()[0][0] === 'default');
  ok('the default light and the areas'); }

// 3. normals in 16 bits, as the plugin packs and its shader unpacks them
{ assert.strictEqual(HD.packNormal(0, 0, 0), 0);
  assert.strictEqual(HD.packNormal(0, -1, 0), 128 | (1 << 8)); assert.strictEqual(HD.packNormal(1, 0, 0), 255 | (128 << 8)); assert.strictEqual(HD.packNormal(0, 0, 1), 128 | (128 << 8));
  let worst = 0, seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 * 2 - 1; };
  for (let i = 0; i < 20000; i++) { const v = [rnd(), rnd(), rnd()], l = Math.hypot(...v) || 1, q = v.map((c) => c / l), u = HD.unpackNormal(HD.packNormal(...q)); worst = Math.max(worst, Math.acos(Math.min(1, q[0] * u[0] + q[1] * u[1] + q[2] * u[2])) * 180 / Math.PI); }
  assert.ok(worst < 1.2, 'worst error ' + worst); ok(`a normal survives its 16 bits to within ${worst.toFixed(2)} degrees`); }

// 4. smooth normals: summed over every vertex on the same spot at rest, hidden faces left out, rebuilt for a pose
{ const up = quad(-10, -10, 10, 10, -20), side = { v: [[10, -20, -10], [10, 0, -10], [10, 0, 10], [10, -20, 10]], f: [[0, 1, 2], [0, 2, 3]] }, m = mesh([up, side], 100), N = HD.actorNormals(m);
  for (let f = 0; f < 2; f++) assert.ok(near(N.faces[f * 3 + 1], -1), 'the flat square faces up');
  for (let f = 2; f < 4; f++) assert.ok(near(N.faces[f * 3], 1), 'the wall faces east');
  // vertex 1 of the square and vertex 0 of the wall are the same spot: both get the blend of up and east
  const blend = [N.normals[3], N.normals[4], N.normals[5]], same = [N.normals[12], N.normals[13], N.normals[14]];
  assert.ok(near(blend[0], same[0], 1e-6) && near(blend[1], same[1], 1e-6) && blend[0] > 0.3 && blend[1] < -0.3, 'shared corners blend: ' + blend);
  assert.ok(near(N.normals[1], -1, 0.02), 'a corner only the square touches points up');
  const N2 = HD.actorNormals(m, null, (f) => f >= 2); assert.ok(near(N2.normals[4], -1, 0.02), 'a hidden face takes no part');
  const P = new Float64Array(m.nv * 3); for (let i = 0; i < m.nv; i++) { P[i * 3] = m.vx[i]; P[i * 3 + 1] = m.vz[i]; P[i * 3 + 2] = -m.vy[i]; }   // the model tipped a quarter turn
  const N3 = HD.actorNormals(m, P); assert.ok(near(N3.faces[2], 1), 'the pose turns the normals: ' + [N3.faces[0], N3.faces[1], N3.faces[2]]);
  ok('smooth normals: blended where vertices share a spot, hidden faces out, rebuilt for the pose'); }

// 5. the finishing of a frame, each renderer
{ const a = (x) => (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  assert.ok(near(HD.aces(0.18), a(0.18)) && HD.aces(50) === 1 && HD.aces(0) === 0);
  const e = HD.environment('default'), grey = [0.5, 0.5, 0.5];
  const lin = HD.shadeLinear(grey, 1, 1, e); assert.ok(near(lin[0], Math.pow(0.5, 2.2) * (e.ambient[0] + e.sun[0])));
  const gl = HD.finish(lin, 'webgl'), gpu = HD.finish(lin, 'webgpu'), plain = HD.finish(lin, 'webgpu-plain');
  const l = 0.299 * lin[0] + 0.587 * lin[1] + 0.114 * lin[2]; assert.ok(near(gl[0], Math.pow((l + (lin[0] - l) * 1.12) * 0.6, 1 / 2.2), 1e-9));
  const t = lin.map((q) => a(q * 0.6)), l2 = 0.2126 * t[0] + 0.7152 * t[1] + 0.0722 * t[2]; assert.ok(near(gpu[2], Math.pow(l2 + (t[2] - l2) * 1.12, 1 / 2.2), 1e-9));
  assert.ok(plain[0] > gpu[0] && gpu[0] > gl[0], 'HDR off is the brightest, WebGL the darkest, for a lit mid grey');
  const dark = HD.shade(grey, e.dir.map((v) => -v), 1, e, 'webgpu'); assert.ok(dark[2] > dark[0] * 1.2, 'the side away from the sun is lit by the blue of the sky');
  assert.deepStrictEqual(HD.shade(grey, e.dir, 0, e, 'webgpu'), HD.shade(grey, e.dir.map((v) => -v), 1, e, 'webgpu'));
  ok('linear light, then each renderer\'s exposure, curve, saturation and gamma'); }

// 6. the shadow: a square overhead, the plugin's texel size, bias and 3 x 3 filter
{ const e = HD.environment('default'), m = mesh([quad(-100, -100, 100, 100, -10), quad(-30, -30, 30, 30, -110)], 100), N = HD.actorNormals(m), s = HD.shadowSetup(e, [0, -60, 0], 160, { depth: 640 });
  assert.strictEqual(HD.texel(), 3.125); assert.strictEqual(HD.texel(160), 6); assert.strictEqual(s.texel, 3.125); assert.ok(s.size * s.texel >= 320);
  const map = HD.shadowMap(m, null, N.faces, null, s), t = 100 / -e.dir[1], under = [-e.dir[0] * t, -10, -e.dir[2] * t];
  assert.ok(near(HD.shadowAt(map, s, under, [0, -1, 0]), 0.5), 'right under it: half the sun');
  assert.strictEqual(HD.shadowAt(map, s, [under[0] - 80, -10, under[2]], [0, -1, 0]), 1);
  assert.strictEqual(HD.shadowAt(map, s, [0, -110, 0], [0, -1, 0]), 1, 'the square overhead does not shadow itself');
  const edge = HD.shadowAt(map, s, [under[0] + 30, -10, under[2]], [0, -1, 0]); assert.ok(edge > 0.5 && edge < 1, 'the edge is soft: ' + edge);
  // a face turned away from the sun casts nothing (the game culls it in its shadow pass)
  const flipped = mesh([quad(-100, -100, 100, 100, -10), { v: quad(-30, -30, 30, 30, -110).v, f: [[0, 2, 1], [0, 3, 2]] }], 100), Nf = HD.actorNormals(flipped);
  assert.strictEqual(HD.shadowAt(HD.shadowMap(flipped, null, Nf.faces, null, s), s, under, [0, -1, 0]), 1);
  ok('the shadow: half the sun under a square, soft at its edge, nothing from a face turned away'); }

// 7. the command line's renderer draws the same pixel the rules give
{ const e = HD.environment('default'), hsl = (2 << 10) | (6 << 7) | 50, m = mesh([quad(-100, -100, 100, 100, -10)], hsl), up = HD.unpackNormal(HD.packNormal(0, -1, 0));
  for (const [renderer] of HD.RENDERERS) {
    const pic = R.render(m, { yaw: 0.4, pitch: 0.9, size: 64, hd: { renderer } }), i = (32 * 64 + 32) * 4, want = HD.shade(HD.surface(hsl), up, 1, e, renderer).map((q) => Math.round(q * 255));
    assert.deepStrictEqual([pic.data[i], pic.data[i + 1], pic.data[i + 2]], want, renderer);
  }
  const std = R.render(m, { yaw: 0.4, pitch: 0.9, size: 64 }), off = R.render(m, { yaw: 0.4, pitch: 0.9, size: 64, hd: false }), i = (32 * 64 + 32) * 4;
  assert.deepStrictEqual([std.data[i], std.data[i + 1], std.data[i + 2]], [off.data[i], off.data[i + 1], off.data[i + 2]]);
  ok('pictures from the command line (--hd) match, and without it nothing changed'); }

// 8. with "game": every number the Studio copied is still what the game client's plugin says
if (process.argv[2] === 'game') {
  let dir = process.argv[3];
  if (!dir) { try { const { Studio } = require('../../lib/studio'); dir = path.join(new Studio(path.join(__dirname, '..', '..')).server.dir, '..', 'client'); } catch (e) { dir = null; } }
  const hd = dir && path.join(dir, 'game', 'plugins', 'hd');
  if (!hd || !fs.existsSync(path.join(hd, 'HdPlugin.ts'))) console.log(`--  no game client with a 117 HD plugin at ${dir || '(no game folder set)'}: the "game" checks were skipped`);
  else {
    const read = (...p) => fs.readFileSync(path.join(dir, ...p), 'utf8'), has = (text, bit, what) => assert.ok(text.includes(bit), `${what}: the game client no longer says "${bit}"`);
    const plugin = read('game', 'plugins', 'hd', 'HdPlugin.ts'), tone = read('game', 'plugins', 'hd', 'webgpu', 'hd-tonemap.ts'), glsl = read('game', 'plugins', 'hd', 'hd-lighting.glsl'), wgsl = read('game', 'plugins', 'hd', 'webgpu', 'hd-lighting.wgsl.ts');
    has(plugin, `environment.ambient * ${HD.AMBIENT_SCALE})`, 'ambient'); has(plugin, `environment.lightStrength * ${HD.SUN_SCALE})`, 'sun');
    has(plugin, `set("u_hdGrading", [${HD.SATURATION}, ${HD.CONTRAST}, ${HD.EXPOSURE}, 0])`, 'WebGL grading'); has(plugin, `set("u_hdShadowStrength", ${HD.SHADOW_STRENGTH})`, 'shadow strength');
    has(plugin, `const SHADOW_MAP_SIZE = ${HD.SHADOW_MAP};`, 'shadow map size'); has(plugin, `Math.min(${HD.SHADOW_EXTENT_MAX}, fogEnd)`, 'shadow reach');
    has(plugin, 'Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)', 'sun direction');
    has(tone, `const EXPOSURE = ${HD.EXPOSURE};`, 'exposure'); has(tone, `const SATURATION = ${HD.SATURATION};`, 'saturation'); has(tone, 'const CONTRAST = 1.0;', 'contrast'); has(tone, 'uniforms[0] = hdr ? EXPOSURE : 1;', 'HDR off');
    has(read('game', 'plugins', 'hd', 'webgpu', 'hd-tonemap.wgsl.ts'), 'return clamp((x * (a * x + b)) / (x * (c * x + d) + e)', 'the filmic curve');
    for (const [text, name] of [[glsl, 'WebGL'], [wgsl, 'WebGPU']]) { has(text, `(${HD.SHADOW_BIAS_TILES} + texelWorld * 2.0 * slope) * depthPerTile`, name + ' shadow bias'); has(text, 'texelWorld * 1.5 * sinAngle', name + ' shadow offset'); has(text, '2.2', name + ' gamma'); }
    has(glsl, 'vec3(0.299, 0.587, 0.114)', 'WebGL saturation weights'); has(glsl, 'if (!gl_FrontFacing) normal = -normal;', 'which way a smooth normal faces');
    has(read('render', 'buffer', 'ActorNormals.ts'), 'return Math.round(128 + x * 127) | (Math.round(128 + y * 127) << 8);', 'normal packing');
    has(read('render', 'buffer', 'ActorNormals.ts'), 'if (model.faceColors3[face] === -2) continue;', 'hidden faces and normals');
    has(read('game', 'plugins', 'hd', 'HdShader.ts'), 'hslToRgb(baseHsl, u_brightness) : vec3(90.0 / 127.0)', 'unshaded colours');
    has(read('game', 'plugins', 'gpu', 'GpuConfig.ts'), `export const MIN_DRAW_DISTANCE = ${HD.DRAW_DISTANCE};`, 'draw distance');
    const mine = HD.ENVIRONMENTS, theirs = require('./make-environments.js').read(dir), all = [theirs.def].concat(theirs.list);
    assert.strictEqual(JSON.stringify(mine), JSON.stringify(all), 'ui/hd-environments.js is not what the game client has now: node test/hd/make-environments.js <client> > ui/hd-environments.js');
    ok(`the game client's own plugin (${hd}) still says every number the Studio uses, and its ${all.length} areas match`);
    const bright = /DEFAULT_SCREEN_BRIGHTNESS = (\d+)/.exec(read('ui', 'ScreenBrightness.ts'));
    if (bright) console.log(`--  the game's Screen brightness starts at ${bright[1]} of 100, which is colour power ${(1 - bright[1] / 200).toFixed(3)}; the Studio draws with ${HD.BRIGHTNESS} (the slider at ${Math.round((1 - HD.BRIGHTNESS) * 200)})`);
  }
}
console.log(`\n${n} checks passed`);
