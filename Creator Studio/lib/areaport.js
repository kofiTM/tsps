'use strict';
// An RS3 map square into the game as a place players can stand in: its ground, its floor art, its scenery and where
// you can walk. Everything is planned first and written together by Porter.writeSet (one backup folder, one server
// restart, one undo key), like a boss recipe. Look at the square first: `node cli.js area look <region> --out x.png`.
//
// How an RS3 arena is built, and what this makes of each part (guide section 5.14 has the full story):
//   * the floor you SEE is flat objects and textured tiles on the plane under the one you walk on. The game has no
//     textures on custom scenery, so the floor is drawn from straight above (lib/rs3area.js) in the place's own
//     light, cut down to a small palette, and laid as flat coloured rectangles: one floor-decoration model for each
//     block of tiles. Painted lines and glows keep their own colour; everything else takes the place's light.
//   * the scenery (walls, pillars, railings) becomes one static game model for each RS3 object, placement type and
//     turn. Everything the RS3 client does to an object when it places it is done to the model here instead (the
//     mirror flag, quarter turns, the definition's resize and offset, the extra 45 degrees of a type 11 placement,
//     the height of the ground it stands on), so the game only has to put the finished model on a flat tile.
//   * where you can walk is RS3's own blocked flags on the walking plane, written into the ground. Scenery is made
//     non-solid so it cannot disagree with the flags.
//   * objects the fight puts down while it runs (a dome, stalagmites, a teleport pillar) are converted too but not
//     placed: the fight script finds them in the bundle by their symbol.
//
// Heights. RS3 tile heights are in steps of 8 game units and each plane's are measured from the plane below, as in
// the game. An object stands on the ground of its own plane, so an object on the plane above the walking one starts
// 240 units up. The ground written here is flat: every height is put into the models.
// Object offsets (definition codes 70 to 72) are in game units with "down" positive, like the game's own.
//
// A recipe (recipes/aod3-arena.json is a full one):
// {
//   "name": "aod3-arena",
//   "rs3Region": 3628,             RS3 map square (regionX + regionY * 128)
//   "region": 8515,                the game map square it is written to (must be empty in the game's cache)
//   "walkPlane": 2,                the RS3 plane players walk on
//   "firstLoc": 64100,             first game object id to use (above every id the server already has)
//   "models": "aod3-arena",        folder under data/models
//   "bundle": "aod3-arena",        data/definitions/<bundle>.json
//   "tint": [0.83, 0.56, 1.10],    the colour of the place's light (measure it from a recording: seen colour / own colour)
//   "floor": { "planes": [1], "px": 8, "colours": 14, "lineColours": 8, "box": [x0, y0, x1, y1], "ambient": 52,
//              "swapKinds": { "350": 349 },                       draw one floor kind as another (underlay ids)
//              "tintFor": { "8319": [1.08, 1.04, 2.44] },        a material that shows differently from the rest (seen / own)
//              "glowLike": [ { "rgb": [190, 60, 180], "within": 90 } ],   a colour that is a line of light inside a solid texture
//              "lineColour": [235, 110, 225],                   the colour painted lines shine in (when RS3 makes them glow)
//              "baseCell": 2, "smooth": 1, "lineAt": 0.28,      how coarse the plain floor is, and how much of a pixel a line must cover
//              "only": [84872, 84874], "skip": [...],            which objects are painted into the floor (default: all on its planes)
//              "max": 64,                                        faces higher than this above the ground are not floor
//              "groundCovers": true,                             a drawn ground tile hides what lies under it (false: draw it anyway)
//              "cracks": { "below": 0.75, "radius": 10, "box": [19, 19, 45, 45] },    dark detail in a solid texture kept as fine lines
//              "mergeWithin": 14 },                              plain-floor colours this close (0..255) become one colour
//   "walk": { "box": [15, 15, 49, 49] },      tiles outside it are blocked whatever RS3 says (inclusive)
//   "scenery": { "planes": [2, 3], "tris": 1500, "trisFor": { "106415": 1200 }, "ambient": 55, "contrast": 60,
//                "tone": { "gain": 1.5 }, "haze": { "rgb": [42, 33, 62], "amount": 0.55 },      the place's haze, mixed into the scenery's colours
//                "skip": [84872], "only": [...],                  objects that are scenery or not (a floor can name its own: floor.only / floor.skip)
//                "toneFor": { "3555": { "tint": [0.75, 0.62, 0.35] } },   a material lit differently from the rest (water)
//                "alpha": { "2037": "blend" },                    a material's see-through setting, when RS3's own is not what you see
//                "names": false },                                no names or menu options on the scenery
//   "skip": [59565, 78750],        RS3 object ids left out everywhere
//   "extras": [ { "symbol": "dome", "loc": 100805, "seeThrough": 150 }, { "symbol": "energy", "model": 116886, "name": "Flowing energy", "actions": ["Investigate", null, "Leave"] } ],
//   an extra that is only a glow: { "symbol": "seed", "name": "Seed", "orb": { "radius": 40, "shell": [90, 235, 190], "flat": 0.12 } }
//   "install": [ { "from": "aod3/Aod3.plugin.js", "to": "plugins/bosses/Aod3.plugin.js" } ]      files beside the recipe, written with it
//   "anchorsFile": "plugins/bosses/solak/data/scenery-anchors.json"     a list for the fight's script: the walkable tiles a
//                                                                         standing piece of scenery is anchored on
// }
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const Model = require('./model');
const png = require('./png');
const { Buf } = require('./buf');
const { convert } = require('./convert');
const { shadeFaces, toneRgb } = require('./rs3shade');
const { Rs3Area } = require('./rs3area');

const MODEL_CAP = 48000;                 // bytes: a model travels as base64 inside one 65,535 byte packet
const REGION_CAP = 0xfffd, DEFS_CAP = 0xffff;
const CACHE_INFO = { name: 'osrs-242_2026-11-03', game: 'oldschool', revision: 242 };
const PLANE_STEP = 30;                   // a tile with no height of its own is this many steps above the plane below

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
/** The game's "smart" number: one byte below 128, else two; runs of 32767 for bigger ones. */
function smart(v) { const out = []; while (v >= 32767) { out.push(0xff, 0xff); v -= 32767; } if (v < 128) out.push(v); else { const w = v + 0x8000; out.push((w >> 8) & 255, w & 255); } return out; }
const latin = (s) => [...Buffer.from(String(s), 'latin1')];
/** A definition's symbol: the server takes letters, digits and underscores only (a "-" makes it refuse the whole bundle). */
const symbolOf = (s) => String(s).replace(/[^a-zA-Z0-9_]/g, '_');

/** The game's plain floor colours (overlays with a colour and no texture): [{ id, rgb }]. Used for the ground under the painted floor and for the minimap. */
function plainOverlays(osrs) {
  const out = [];
  for (const [id, d] of osrs.cache.files(2, 4)) {
    const b = new Buf(d); let rgb = null, tex = false, ok = true;
    try {
      while (b.left > 0) {
        const op = b.u8(); if (op === 0) break;
        if (op === 1) rgb = b.u24(); else if (op === 2) { b.u8(); tex = true; } else if (op === 7 || op === 13) b.u24();
        else if ([5, 8, 10, 12].includes(op)) { /* flags */ } else if (op === 9 || op === 15) b.u16(); else if ([11, 14, 16].includes(op)) b.u8(); else break;
      }
    } catch { ok = false; }
    if (ok && rgb !== null && rgb !== 0xff00ff && !tex) out.push({ id, rgb: [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255] });
  }
  return out;
}
/** Every tile corner's height in game units (up is positive) on every plane, measured from `zero`. */
function heights(T) {
  const H = [];
  for (let z = 0; z < 4; z++) {
    const plane = [];
    for (let x = 0; x < 64; x++) { const col = new Float64Array(64); for (let y = 0; y < 64; y++) { const t = T.tiles[z][x][y], h = (t.height === undefined ? PLANE_STEP : t.height) * 8; col[y] = z === 0 ? h : H[z - 1][x][y] + h; } plane.push(col); }
    H.push(plane);
  }
  return H;
}
/** The height an object is drawn at: the mean of the four tile corners round its middle (the same rule in RS3 and in the game). */
function groundUnder(H, plane, x, y, sx, sy) {
  const c = (v) => Math.max(0, Math.min(63, v)), x0 = c(x + (sx >> 1)), x1 = c(x + ((sx + 1) >> 1)), y0 = c(y + (sy >> 1)), y1 = c(y + ((sy + 1) >> 1));
  return (H[plane][x0][y0] + H[plane][x1][y0] + H[plane][x0][y1] + H[plane][x1][y1]) / 4;
}
/** A game object definition's bytes. o: { models: [[modelId, placementType]], name, sizeX, sizeY, actions, solid, ambient, contrast } */
function locDef(o) {
  const out = [6, o.models.length];
  for (const [m, t] of o.models) out.push((m >>> 24) & 255, (m >>> 16) & 255, (m >>> 8) & 255, m & 255, t);
  if (o.name) out.push(2, ...latin(o.name), 0);
  if (o.sizeX && o.sizeX !== 1) out.push(14, o.sizeX);
  if (o.sizeY && o.sizeY !== 1) out.push(15, o.sizeY);
  if (!o.solid) out.push(17, 18);                       // walked through, shot through: the ground's own flags say where you can go
  if (o.ambient) out.push(29, o.ambient & 255);
  if (o.contrast) out.push(39, o.contrast & 255);
  (o.actions || []).forEach((a, i) => { if (a && i < 5) out.push(30 + i, ...latin(a), 0); });
  out.push(0);
  return Buffer.from(out);
}
/** One RS3 model as plain game geometry (x east, y DOWN, z north), with the colours the place's light gives it. */
function gameGeometry(studio, modelId, opt) {
  const src = studio.rs3.model(modelId);
  if (opt.recolour && opt.recolour.length) { const t = new Map(opt.recolour); for (let i = 0; i < src.vc; i++) if (t.has(src.colour[i])) src.colour[i] = t.get(src.colour[i]); }
  if (opt.retexture && opt.retexture.length) { const t = new Map(opt.retexture); for (const mesh of src.meshes) if (t.has(mesh.material)) mesh.material = t.get(mesh.material); }
  // toneFor: { <material>: tone } for materials that are lit differently from the rest (water in an orange cave);
  // alpha: { <material>: 'opaque' | 'blend' } when a material's own see-through setting is not what RS3 shows
  const all = shadeFaces(studio.rs3, src, { tone: Object.assign({ all: opt.tone }, opt.toneFor || {}), glow: opt.glow, alpha: opt.alpha });
  // see-through surfaces (glows, domes, smoke) are left out of solid scenery; an "extra" can keep them as see-through faces
  const keep = opt.seeThrough ? all.filter((f) => f.mode !== 'opaque' || f.cover >= 0.5) : all.filter((f) => f.cover >= 0.5);
  if (!keep.length) return null;
  const alphaOf = (f) => (opt.seeThrough && f.mode !== 'opaque' ? opt.seeThrough : 0);
  // the colours were worked out as they should LOOK (the place's light is measured from a screen), so they are written as screen colours
  // RS3 draws far things through a haze of the place's own colour (the Angel of Death's void is not black but a dark
  // purple, about 42, 33, 62); the game has none, and walls ported without it come out nearly black against black
  const haze = opt.haze && opt.haze.amount ? opt.haze : null, hazed = (rgb) => (haze ? rgb.map((v, c) => v * (1 - haze.amount) + haze.rgb[c] / 255 * haze.amount) : rgb);
  const cols = keep.map((f) => screenColour(opt.seeThrough && opt.glowGain && f.mode !== 'opaque' ? toneRgb(f.rgb, { gain: 1 }, opt.glowGain) : hazed(f.rgb)));
  const c = convert(studio.rs3, src, { faceData: { faces: keep.map((f) => f.v), cols, alphas: keep.map(alphaOf), meshOf: keep.map((f) => f.mesh) }, label: 0, maxTris: opt.maxTris });
  const m = c.mesh, verts = [], faces = [], colours = [], alphas = [];
  for (let i = 0; i < m.nv; i++) verts.push([m.vx[i], m.vy[i], m.vz[i]]);
  for (let f = 0; f < m.nf; f++) { faces.push([m.fa[f], m.fb[f], m.fc[f]]); colours.push(m.col[f]); alphas.push(m.alpha ? m.alpha[f] : 0); }
  return { verts, faces, cols: colours, alphas, rs3Tris: c.info.rs3Tris };
}
/** Several pieces of geometry as one. */
function joined(parts) {
  const verts = [], faces = [], cols = [], alphas = []; let rs3Tris = 0;
  for (const p of parts) { const o = verts.length; for (const v of p.verts) verts.push(v); for (const f of p.faces) faces.push([f[0] + o, f[1] + o, f[2] + o]); for (const c of p.cols) cols.push(c); for (const a of p.alphas) alphas.push(a); rs3Tris += p.rs3Tris || 0; }
  return { verts, faces, cols, alphas, rs3Tris };
}
/**
 * Everything the RS3 client does to an object's model when it places it, done here, in the client's own order:
 * flip (mirrored), quarter turns clockwise, resize, the definition's offset (down is positive), the extra 45 degrees
 * of a type 11 placement, the placement's own resize and offset (RS3 model units, up is positive), and last the
 * height of the ground it stands on (lift, up).
 */
function placed(g, t) {
  const verts = g.verts.map(([x, y, z]) => {
    if (t.mirrored) z = -z;
    for (let r = 0; r < (t.rot || 0); r++) { const q = x; x = z; z = -q; }
    if (t.scale) { x = x * t.scale[0] / 128; y = y * t.scale[1] / 128; z = z * t.scale[2] / 128; }
    if (t.off) { x += t.off[0]; y += t.off[1]; z += t.off[2]; }
    if (t.diagonal) { const q = x; x = (q + z) * Math.SQRT1_2; z = (z - q) * Math.SQRT1_2; }
    if (t.ex) { const e = t.ex, s = (e.scale || 128) / 128; x = x * s * (e.sx || 128) / 128 + (e.ox || 0) / 4; y = y * s * (e.sy || 128) / 128 - (e.oy || 0) / 4; z = z * s * (e.sz || 128) / 128 + (e.oz || 0) / 4; }
    return [Math.round(x), Math.round(y - (t.lift || 0)), Math.round(z)];
  });
  return { verts, faces: t.mirrored ? g.faces.map(([a, b, c]) => [a, c, b]) : g.faces, cols: g.cols, alphas: g.alphas };
}
/** [r, g, b] 0..1 as it should look on screen -> the game colour that shows as it. */
const screenColour = (rgb) => Model.screenHsl(...rgb.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255)));
const encodeGeometry = (g) => Buffer.from(Model.encode(Model.fromArrays(g.verts, g.faces, g.cols, { alpha: g.alphas })));

// ---------------------------------------------------------------- the painted floor
/** k-means on [r, g, b] rows with a fixed start (evenly spaced along brightness), so the same picture always gives the same palette. */
function palette(pixels, k) {
  if (!pixels.length || k <= 0) return [];
  const sorted = pixels.slice().sort((a, b) => (a[0] + a[1] + a[2]) - (b[0] + b[1] + b[2]));
  let cents = []; for (let i = 0; i < k; i++) cents.push(sorted[Math.min(sorted.length - 1, Math.floor((i + 0.5) / k * sorted.length))].slice());
  const step = Math.max(1, Math.floor(pixels.length / 40000));   // a sample is enough to place the colours
  for (let it = 0; it < 14; it++) {
    const sum = cents.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < pixels.length; i += step) { const p = pixels[i]; let best = 0, bd = Infinity; for (let c = 0; c < cents.length; c++) { const q = cents[c], d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2; if (d < bd) { bd = d; best = c; } } const s = sum[best]; s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++; }
    cents = cents.map((c, i) => (sum[i][3] ? [sum[i][0] / sum[i][3], sum[i][1] / sum[i][3], sum[i][2] / sum[i][3]] : c));
  }
  // colours the game cannot tell apart are one colour
  const seen = new Map(), out = [];
  for (const c of cents) { const key = screenColour(c); if (!seen.has(key)) { seen.set(key, out.length); out.push(c); } }
  return out;
}
const nearest = (list, p) => { let best = 0, bd = Infinity; for (let c = 0; c < list.length; c++) { const q = list[c], d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2; if (d < bd) { bd = d; best = c; } } return best; };
/**
 * The floor as a grid of palette numbers. Returns { px, x0, y0, w, h (pixels), label: Int16Array (-1 = nothing),
 * colours: [[r,g,b] 0..1], line: Uint8Array (1 = painted line) } with pixel (0, 0) at the south-west.
 */
function paintFloor(area, recipe) {
  const f = recipe.floor || {}, px = f.px || 8, ss = f.supersample || 2, box = f.box || [0, 0, 64, 64], swap = f.swapKinds || {};
  const planes = f.planes || [Math.max(0, recipe.walkPlane - 1)];
  const pic = area.renderTop(recipe.rs3Region, { planes, px: px * ss, max: f.max === undefined ? 64 : f.max, skip: (recipe.skip || []).concat(f.skip || []), only: f.only, groundCovers: f.groundCovers, ground: f.ground, tint: recipe.tint, tintFor: f.tintFor, glowLike: f.glowLike, glowGain: f.lineGain === undefined ? 1 : f.lineGain, gain: f.gain || 1, noPng: true, bg: [0, 0, 0],
    x0: box[0], y0: box[1], x1: box[2], y1: box[3],
    kindOf: (plane, x, y, t) => (t.underlay !== undefined && swap[t.underlay] !== undefined ? { underlay: swap[t.underlay] } : undefined) });
  const w = (box[2] - box[0]) * px, h = (box[3] - box[1]) * px, W = pic.width, rgb = new Float32Array(w * h * 3), line = new Uint8Array(w * h), has = new Uint8Array(w * h);
  const lights = f.lights || [], lineAt = f.lineAt === undefined ? 0.28 : f.lineAt;
  for (let X = 0; X < w; X++) for (let Y = 0; Y < h; Y++) {
    let r = 0, g = 0, b = 0, ar = 0, ag = 0, ab = 0, a = 0, n = 0;
    for (let dx = 0; dx < ss; dx++) for (let dy = 0; dy < ss; dy++) { const sx = X * ss + dx, sy = pic.height - 1 - (Y * ss + dy), i = sy * W + sx; if (!pic.solid[i]) continue; r += pic.rgb[i * 3]; g += pic.rgb[i * 3 + 1]; b += pic.rgb[i * 3 + 2]; ar += pic.artRgb[i * 3]; ag += pic.artRgb[i * 3 + 1]; ab += pic.artRgb[i * 3 + 2]; a += pic.art[i]; n++; }
    const o = Y * w + X; if (n * 2 < ss * ss) continue;
    has[o] = 1;
    if (a / n >= lineAt) {   // a painted line: its own colour, not the mix with the floor under it; or the one colour the recipe says lines shine in
      line[o] = 1; const lc = f.lineColour ? f.lineColour.map((v) => v / 255) : [ar / a, ag / a, ab / a];
      rgb[o * 3] = lc[0]; rgb[o * 3 + 1] = lc[1]; rgb[o * 3 + 2] = lc[2]; continue;
    }
    // plain floor: the floor's own colour, with any faint line taken back out, in the light that falls on this spot
    const rest = Math.max(1e-6, n - a); let c = [Math.max(0, r - ar) / rest, Math.max(0, g - ag) / rest, Math.max(0, b - ab) / rest];
    for (const L of lights) { const d = Math.hypot(box[0] + (X + 0.5) / px - L.at[0], box[1] + (Y + 0.5) / px - L.at[1]), soft = L.soft === undefined ? 1 : L.soft, k = d <= L.radius - soft ? 1 : d >= L.radius ? 0 : (L.radius - d) / soft; if (k > 0) c = c.map((v, ch) => v * (1 + (L.mul[ch] - 1) * k)); }
    rgb[o * 3] = c[0]; rgb[o * 3 + 1] = c[1]; rgb[o * 3 + 2] = c[2];
  }
  // Dark detail inside a solid texture (the cracks in Vorago's rock floor): thin, so the coarse plain floor would
  // swallow it. A pixel much darker than the floor round it is kept as a line, at full sharpness, in its own colour.
  // cracks: { below: 0.75 (darker than this share of the floor round it), radius: 10 (pixels looked at), box: [x0, y0, x1, y1] tiles }
  if (f.cracks) {
    const ck = f.cracks, below = ck.below === undefined ? 0.75 : ck.below, R = ck.radius || 10, cb = ck.box || box;
    const lum = new Float64Array(w * h), sumL = new Float64Array((w + 1) * (h + 1)), sumN = new Float64Array((w + 1) * (h + 1));
    for (let Y = 0; Y < h; Y++) for (let X = 0; X < w; X++) { const o = Y * w + X, ok = has[o] && !line[o]; lum[o] = ok ? (rgb[o * 3] + rgb[o * 3 + 1] + rgb[o * 3 + 2]) / 3 : 0;
      const i = (Y + 1) * (w + 1) + X + 1; sumL[i] = lum[o] + sumL[i - 1] + sumL[i - (w + 1)] - sumL[i - (w + 1) - 1]; sumN[i] = (ok ? 1 : 0) + sumN[i - 1] + sumN[i - (w + 1)] - sumN[i - (w + 1) - 1]; }
    const X0c = Math.max(0, (cb[0] - box[0]) * px), X1c = Math.min(w, (cb[2] - box[0]) * px), Y0c = Math.max(0, (cb[1] - box[1]) * px), Y1c = Math.min(h, (cb[3] - box[1]) * px);
    for (let Y = Y0c; Y < Y1c; Y++) for (let X = X0c; X < X1c; X++) {
      const o = Y * w + X; if (!has[o] || line[o]) continue;
      const xa = Math.max(0, X - R), xb = Math.min(w, X + R + 1), ya = Math.max(0, Y - R), yb = Math.min(h, Y + R + 1), q = (yy, xx) => yy * (w + 1) + xx;
      const n = sumN[q(yb, xb)] - sumN[q(ya, xb)] - sumN[q(yb, xa)] + sumN[q(ya, xa)]; if (n < 8) continue;
      const mean = (sumL[q(yb, xb)] - sumL[q(ya, xb)] - sumL[q(yb, xa)] + sumL[q(ya, xa)]) / n;
      if (lum[o] < below * mean) line[o] = 2;      // 2: a dark line (1 is painted light)
    }
  }
  const basePx = [], linePx = [];
  for (let o = 0; o < w * h; o++) if (has[o]) (line[o] ? linePx : basePx).push([rgb[o * 3], rgb[o * 3 + 1], rgb[o * 3 + 2]]);
  let base = palette(basePx, f.colours || 14);
  // mergeWithin: plain-floor colours closer than this (0..255, straight distance in red, green and blue) become one,
  // weighted by how much floor each covers. A rock texture's two near-browns otherwise checker the floor.
  if (f.mergeWithin && base.length > 1) {
    const count = new Float64Array(base.length); for (const q of basePx) count[nearest(base, q)]++;
    let list = base.map((c, i) => ({ c, n: count[i] }));
    for (;;) {
      let bi = -1, bj = -1, bd = (f.mergeWithin / 255) ** 2;
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { const d = (list[i].c[0] - list[j].c[0]) ** 2 + (list[i].c[1] - list[j].c[1]) ** 2 + (list[i].c[2] - list[j].c[2]) ** 2; if (d < bd) { bd = d; bi = i; bj = j; } }
      if (bi < 0) break;
      const A = list[bi], B = list[bj], n = Math.max(1, A.n + B.n);
      list[bi] = { c: [0, 1, 2].map((k) => (A.c[k] * A.n + B.c[k] * B.n) / n), n: A.n + B.n }; list.splice(bj, 1);
    }
    base = list.map((e) => e.c);
  }
  const lines = palette(linePx, f.lineColours || 8), colours = base.concat(lines);
  let label = new Int16Array(w * h).fill(-1);
  for (let o = 0; o < w * h; o++) if (has[o]) { const p = [rgb[o * 3], rgb[o * 3 + 1], rgb[o * 3 + 2]]; label[o] = line[o] && lines.length ? base.length + nearest(lines, p) : nearest(base.length ? base : lines, p); }
  // the plain floor is kept coarser than the lines painted on it: one colour for each cell of pixels (the commonest in it)
  const cell = f.baseCell === undefined ? 2 : f.baseCell;
  if (cell > 1) { const count = new Int32Array(colours.length);
    for (let CX = 0; CX < w; CX += cell) for (let CY = 0; CY < h; CY += cell) {
      count.fill(0); let best = -1, bn = 0;
      for (let dx = 0; dx < cell && CX + dx < w; dx++) for (let dy = 0; dy < cell && CY + dy < h; dy++) { const o = (CY + dy) * w + CX + dx; if (label[o] < 0 || line[o]) continue; const n = ++count[label[o]]; if (n > bn) { bn = n; best = label[o]; } }
      if (best < 0) continue;
      for (let dx = 0; dx < cell && CX + dx < w; dx++) for (let dy = 0; dy < cell && CY + dy < h; dy++) { const o = (CY + dy) * w + CX + dx; if (label[o] >= 0 && !line[o]) label[o] = best; }
    } }
  // lone pixels of brick texture would each be their own rectangle: the plain floor takes the commonest colour round it
  for (let pass = 0; pass < (f.smooth === undefined ? 1 : f.smooth); pass++) {
    const next = label.slice(), count = new Int32Array(colours.length);
    for (let X = 0; X < w; X++) for (let Y = 0; Y < h; Y++) {
      const o = Y * w + X; if (label[o] < 0 || line[o]) continue;
      count.fill(0); let best = label[o], bn = 0;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const x2 = X + dx, y2 = Y + dy; if (x2 < 0 || y2 < 0 || x2 >= w || y2 >= h) continue; const q = y2 * w + x2; if (label[q] < 0 || line[q]) continue; const n = ++count[label[q]]; if (n > bn || (n === bn && label[q] === label[o])) { bn = n; best = label[q]; } }
      next[o] = best;
    }
    label = next;
  }
  return { px, x0: box[0], y0: box[1], w, h, label, colours, line, drawn: pic.drawn, unread: pic.unread };
}
/** Rectangles of one colour covering a part of the grid (greedy: as wide as it goes, then as tall). [[X0, Y0, X1, Y1, colour]] in pixels. */
function rectangles(floor, X0, Y0, X1, Y1) {
  const { w, label } = floor, done = new Uint8Array((X1 - X0) * (Y1 - Y0)), out = [], at = (X, Y) => (Y - Y0) * (X1 - X0) + (X - X0);
  for (let Y = Y0; Y < Y1; Y++) for (let X = X0; X < X1; X++) {
    const c = label[Y * w + X]; if (c < 0 || done[at(X, Y)]) continue;
    let xe = X + 1; while (xe < X1 && !done[at(xe, Y)] && label[Y * w + xe] === c) xe++;
    let ye = Y + 1;
    for (; ye < Y1; ye++) { let ok = true; for (let x = X; x < xe; x++) if (done[at(x, ye)] || label[ye * w + x] !== c) { ok = false; break; } if (!ok) break; }
    for (let y = Y; y < ye; y++) for (let x = X; x < xe; x++) done[at(x, y)] = 1;
    out.push([X, Y, xe, ye, c]);
  }
  return out;
}
/** A block of floor as a flat model. Its origin is the middle of the block's south-west tile, where a floor decoration is drawn. */
function floorModel(floor, tx, ty, tiles, lift) {
  const px = floor.px, unit = 128 / px, X0 = (tx - floor.x0) * px, Y0 = (ty - floor.y0) * px, rects = rectangles(floor, X0, Y0, Math.min(floor.w, X0 + tiles * px), Math.min(floor.h, Y0 + tiles * px));
  if (!rects.length) return null;
  const verts = [], faces = [], cols = [], index = new Map();
  const v = (X, Y) => { const k = X + ',' + Y; if (!index.has(k)) { index.set(k, verts.length); verts.push([Math.round((X - X0) * unit - 64), -lift, Math.round((Y - Y0) * unit - 64)]); } return index.get(k); };
  for (const [a, b, c, d, colour] of rects) {
    const p0 = v(a, b), p1 = v(c, b), p2 = v(c, d), p3 = v(a, d), col = screenColour(floor.colours[colour]);
    faces.push([p0, p1, p3], [p1, p2, p3]); cols.push(col, col);
  }
  return { verts, faces, cols, alphas: cols.map(() => 0), rects: rects.length };
}

// ---------------------------------------------------------------- the plan
/** Bundles the server already installs (data/definitions/*.json with "definitions" and "targetCache"), by id. */
/**
 * What the game client does when it stands objects on the map (its Scene.newLoc0), worked out before anyone logs in.
 * A tile keeps at most FIVE standing objects, and an object is dropped whole when any tile under it is already full
 * or lies outside the client's scene (104 x 104 tiles around the player). Floor decorations (type 22) and walls do
 * not count. places: [{ x, y, type, sizeX, sizeY, name }] in the order of the object file (ids rising, then tiles).
 * Returns { standing, mostOnOneTile, dropped: [text], past: { east, north, list: [text] }, showsFrom }.
 */
function clientLimits(places) {
  const W = 192, count = new Uint8Array(W * W), dropped = [], list = []; let most = 0, east = 0, north = 0, standing = 0;
  for (const p of places) {
    if (p.type < 9 || p.type === 22) continue;
    standing++;
    const big = p.type === 10 || p.type === 11, sx = big ? (p.sizeX || 1) : 1, sy = big ? (p.sizeY || 1) : 1, x1 = p.x + sx - 1, y1 = p.y + sy - 1;
    if (x1 > 63 || y1 > 63) { east = Math.max(east, x1 - 63); north = Math.max(north, y1 - 63); list.push(`${p.name} at ${p.x},${p.y} (${sx} x ${sy} tiles) reaches ${x1},${y1}`); }
    let full = false;
    for (let x = p.x; x <= x1 && !full; x++) for (let y = p.y; y <= y1; y++) if (count[x * W + y] >= 5) { full = true; break; }
    if (full) { dropped.push(`${p.name} at ${p.x},${p.y} (${sx} x ${sy} tiles)`); continue; }
    for (let x = p.x; x <= x1; x++) for (let y = p.y; y <= y1; y++) { const v = ++count[x * W + y]; if (v > most) most = v; }
  }
  // in a private copy (an instance) the square starts 8 x (6 - the chunk the player stands in) tiles into the scene,
  // so an object reaching r tiles past the edge still fits while 8 * (6 - chunk) + 63 + r <= 103
  const from = (r) => (r ? Math.max(0, 6 - Math.floor((40 - r) / 8)) * 8 : 0);
  const showsFrom = east || north ? { x: from(east), y: from(north) } : null;
  return { standing, mostOnOneTile: most, dropped, past: { east, north, list }, showsFrom };
}
function serverBundles(server) {
  const dir = path.join(server.dir, 'data', 'definitions'), out = new Map();
  let names = []; try { names = fs.readdirSync(dir); } catch { return out; }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(dir, name); let st; try { st = fs.statSync(file); } catch { continue; }
    if (st.size > 600000) continue;
    let text; try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    if (!text.includes('"definitions"') || !text.includes('"dataBase64"')) continue;
    try { const j = JSON.parse(text); if (j && Array.isArray(j.definitions) && j.id) out.set(j.id, Object.assign({ file: name }, j)); } catch { /* not a bundle */ }
  }
  return out;
}
/** Works out everything an area recipe would change. Writes nothing. Returns { files, report, picture() }. */
function plan(studio, recipe, opt) {
  opt = opt || {};
  const server = studio.server, area = new Rs3Area(studio), report = { name: recipe.name, problems: [], warnings: [], steps: [] }, files = [];
  const need = (k) => { if (recipe[k] === undefined) report.problems.push(`the recipe needs "${k}"`); };
  ['name', 'rs3Region', 'region', 'walkPlane', 'firstLoc', 'models', 'bundle'].forEach(need);
  if (report.problems.length) return { files, report, picture: () => null };
  const T = area.map.terrain(recipe.rs3Region), L = area.map.locs(recipe.rs3Region);
  if (!T) { report.problems.push(`RS3 map square ${recipe.rs3Region} is not in this cache`); return { files, report, picture: () => null }; }
  // the game square must be empty in the game's own cache, or the two would be drawn on top of each other
  // and it must BE in the game's cache: the server only replaces a square its cache has (readPackSource: "pack archive IDs do not match the active cache")
  let inCache = true; try { inCache = studio.osrs.cache.table(5).has(recipe.region); } catch { /* no map index to ask: the server will say */ }
  if (!inCache) report.problems.push(`game map square ${recipe.region} is not in the game's cache, and the server only replaces a square its cache has: pick one that is there and empty (8515 and 8772 are)`);
  try { const own = inCache && studio.osrs.cache.files(5, recipe.region), objs = own && own.get(1); if (objs && objs.length > 1) report.problems.push(`game map square ${recipe.region} is not empty in the game's cache (its object file is ${objs.length} bytes): pick an empty one`); } catch { /* unreadable: the server will say */ }
  const skip = new Set(recipe.skip || []), tint = recipe.tint || [1, 1, 1], H = heights(T), wp = recipe.walkPlane;
  // zero height: the commonest ground height of the walking plane
  const hist = new Map(); for (let x = 0; x < 64; x++) for (let y = 0; y < 64; y++) { const t = T.tiles[wp][x][y]; if (t.settings & 1) continue; const v = H[wp][x][y]; hist.set(v, (hist.get(v) || 0) + 1); }
  const zero = [...hist].sort((a, b) => b[1] - a[1])[0][0];
  // ---- where you can walk
  const wb = (recipe.walk && recipe.walk.box) || [0, 0, 63, 63], walk = [];
  for (let x = 0; x < 64; x++) { walk.push(new Uint8Array(64)); for (let y = 0; y < 64; y++) { const t = T.tiles[wp][x][y]; walk[x][y] = x >= wb[0] && y >= wb[1] && x <= wb[2] && y <= wb[3] && !(t.settings & 1) ? 1 : 0; } }
  for (const [x, y] of (recipe.walk && recipe.walk.block) || []) walk[x][y] = 0;
  for (const [x, y] of (recipe.walk && recipe.walk.open) || []) walk[x][y] = 1;
  // ---- model ids: a file keeps the id it already has
  const models = Object.assign({}, server.customModels()), idOf = new Map(Object.entries(models).map(([id, file]) => [file, +id])), fresh = [], used = new Set();
  const dir = String(recipe.models).replace(/\/+$/, '');
  const modelId = (file) => { const rel = dir + '/' + file; used.add(rel); if (!idOf.has(rel)) fresh.push(rel); return rel; };
  const modelFiles = new Map();   // rel -> bytes
  // ---- the painted floor
  const fl = recipe.floor || {}, floor = paintFloor(area, recipe), block = fl.block || 8, lift = fl.lift === undefined ? 3 : fl.lift;
  const defs = [], placements = [];   // defs: { key, symbol, file, type, sizeX, sizeY, name, actions, solid, ambient, contrast }
  let floorRects = 0, floorModels = 0;
  const addFloor = (tx, ty, tiles) => {
    const g = floorModel(floor, tx, ty, tiles, lift); if (!g) return;
    const bytes = encodeGeometry(g);
    if (bytes.length > MODEL_CAP && tiles > 1) { const half = Math.ceil(tiles / 2); for (const [dx, dy] of [[0, 0], [half, 0], [0, half], [half, half]]) if (tx + dx < floor.x0 + floor.w / floor.px && ty + dy < floor.y0 + floor.h / floor.px) addFloor(tx + dx, ty + dy, half); return; }
    if (bytes.length > MODEL_CAP) { report.problems.push(`the floor at tile ${tx},${ty} alone is ${bytes.length} bytes: lower floor.px or floor.colours`); return; }
    const file = `floor-${tx}-${ty}-${tiles}.dat`, rel = modelId(file); modelFiles.set(rel, bytes); floorRects += g.rects; floorModels++;
    defs.push({ key: 'floor:' + tx + ':' + ty + ':' + tiles, symbol: symbolOf(`${recipe.name}_floor_${tx}_${ty}_${tiles}`), rel, type: 22, ambient: fl.ambient === undefined ? 52 : fl.ambient, geometry: g });
    placements.push({ key: 'floor:' + tx + ':' + ty + ':' + tiles, x: tx, y: ty, type: 22 });
  };
  for (let tx = floor.x0; tx < floor.x0 + floor.w / floor.px; tx += block) for (let ty = floor.y0; ty < floor.y0 + floor.h / floor.px; ty += block) addFloor(tx, ty, block);
  report.floor = { planes: fl.planes || [Math.max(0, wp - 1)], pixelsToATile: floor.px, colours: floor.colours.length, rectangles: floorRects, triangles: floorRects * 2, models: floorModels, rs3Drawn: floor.drawn, unread: floor.unread,
    read: 'RS3\'s floor art from straight above, in the place\'s light, as flat coloured rectangles: one floor-decoration model for each block of tiles' };
  if (!floorModels) report.warnings.push('no floor art was found on the floor planes: look at the square first (area look) and set floor.planes');
  // ---- the ground: flat, a plain colour under the paint (the game only lets you click tiles that have a floor)
  const overlays = plainOverlays(studio.osrs), tileColour = [];
  if (!overlays.length) report.problems.push('the game cache has no plain floor colours to put under the floor');
  for (let x = 0; x < 64; x++) { tileColour.push(new Array(64).fill(null)); for (let y = 0; y < 64; y++) {
    if (x < floor.x0 || y < floor.y0 || x >= floor.x0 + floor.w / floor.px || y >= floor.y0 + floor.h / floor.px) continue;
    let r = 0, g = 0, b = 0, n = 0; const X0 = (x - floor.x0) * floor.px, Y0 = (y - floor.y0) * floor.px;
    for (let dx = 0; dx < floor.px; dx++) for (let dy = 0; dy < floor.px; dy++) { const c = floor.label[(Y0 + dy) * floor.w + X0 + dx]; if (c < 0) continue; const q = floor.colours[c]; r += q[0]; g += q[1]; b += q[2]; n++; }
    if (n * 2 >= floor.px * floor.px) tileColour[x][y] = [r / n * 255, g / n * 255, b / n * 255];
  } }
  const fill = (recipe.ground && recipe.ground.fill) || [40, 36, 60];
  const terr = []; let floored = 0, walkable = 0;
  const u16 = (v) => terr.push((v >> 8) & 255, v & 255);
  for (let z = 0; z < 4; z++) for (let x = 0; x < 64; x++) for (let y = 0; y < 64; y++) {
    if (z !== 0) { u16(0); continue; }
    const c = tileColour[x][y] || (walk[x][y] ? fill : null);
    if (c && overlays.length) { let best = 0, bd = Infinity; for (let i = 0; i < overlays.length; i++) { const q = overlays[i].rgb, d = (q[0] - c[0]) ** 2 + (q[1] - c[1]) ** 2 + (q[2] - c[2]) ** 2; if (d < bd) { bd = d; best = i; } } u16(2); u16(overlays[best].id + 1); floored++; }
    if (!walk[x][y]) u16(49 + 1); else walkable++;
    u16(1); terr.push(1);                                 // height byte 1 = flat
  }
  // ---- the scenery
  const sc = recipe.scenery || {}, planes = sc.planes || [wp], tone = Object.assign({ tint }, sc.tone || {}), cacheG = new Map(), variants = new Map(), left = [];
  // a material with its own light: everything the scenery's tone says, with that material's own values over it
  const toneFor = {}; for (const [m, t] of Object.entries(sc.toneFor || {})) toneFor[m] = Object.assign({}, tone, t);
  const scSkip = new Set(sc.skip || []), scOnly = sc.only ? new Set(sc.only) : null;
  const budget = (id) => (sc.trisFor && sc.trisFor[id]) || sc.tris || 1500, turned = new Set();
  const geometryOf = (def, type, o) => {
    const k = def.id + ':' + type + ':' + (o.maxTris || '') + ':' + (o.seeThrough || '') + ':' + (o.haze ? 'h' : '');
    if (!cacheG.has(k)) {
      const mids = area.map.modelsFor(def, type), parts = [];
      for (const mid of mids) { let g = null; try { g = gameGeometry(studio, mid, Object.assign({ recolour: def.recolour, retexture: def.retexture, tone, toneFor, alpha: sc.alpha }, o, { maxTris: Math.max(60, Math.round((o.maxTris || 1500) / mids.length)) })); } catch (e) { report.warnings.push(`RS3 model ${mid} (object ${def.id}) could not be converted: ${e.message}`); } if (g) parts.push(g); }
      cacheG.set(k, parts.length ? joined(parts) : null);
    }
    return cacheG.get(k);
  };
  const fits = (def, type, t, o) => {   // the finished model, made smaller until it fits a packet
    let max = o.maxTris;
    for (let i = 0; i < 6; i++) { const g = geometryOf(def, type, Object.assign({}, o, { maxTris: max })); if (!g) return null; const out = placed(g, t), bytes = encodeGeometry(out); if (bytes.length <= MODEL_CAP) return { bytes, tris: out.faces.length, rs3Tris: g.rs3Tris, geometry: out }; max = Math.round(max * 0.7); }
    return null;
  };
  const stood = new Set(); let twice = 0;
  for (const l of L) {
    if (!planes.includes(l.plane) || skip.has(l.id) || scSkip.has(l.id) || (scOnly && !scOnly.has(l.id))) continue;
    const def = area.map.loc(l.id);
    if (!def) { left.push(`${l.id}: no definition`); continue; }
    if (!area.map.modelsFor(def, l.type).length) { if (def.unknown !== undefined) left.push(`${l.id}: its definition stops at a code this reader does not know (${def.unknown})`); continue; }
    let sx = def.sizeX, sy = def.sizeY; if (l.rotation & 1) { const q = sx; sx = sy; sy = q; }
    const ground = groundUnder(H, l.plane, l.x, l.y, sx, sy) - zero, ex = l.extra && (l.extra.flags & 0xfe) ? l.extra : null;
    if (l.extra && (l.extra.flags & 1) && !turned.has(l.id)) { turned.add(l.id); report.warnings.push(`RS3 object ${l.id} is placed with a free turn of its own (not a quarter turn), which this port does not apply: check it in the picture`); }
    const key = [l.id, l.type, l.rotation, Math.round(ground), ex ? JSON.stringify(ex) : ''].join(':');
    if (!variants.has(key)) {
      const t = { mirrored: !!def.mirrored, rot: l.rotation, scale: def.scaleX || def.scaleY || def.scaleZ ? [def.scaleX || 128, def.scaleY || 128, def.scaleZ || 128] : null, off: [def.offsetX || 0, def.offsetY || 0, def.offsetZ || 0], diagonal: l.type === 11, ex, lift: ground };
      const made = fits(def, l.type, t, { maxTris: budget(l.id), haze: sc.haze });
      if (!made) { variants.set(key, null); left.push(`${l.id}: nothing solid to draw (a glow or marker)`); continue; }
      const file = `s-${l.id}-${l.type}-r${l.rotation}-h${Math.round(ground)}${ex ? '-x' + crc32(Buffer.from(JSON.stringify(ex))).toString(16) : ''}.dat`, rel = modelId(file); modelFiles.set(rel, made.bytes);
      const named = sc.names !== false && def.name && def.name !== 'null' ? def.name : null;   // "names": false: plain scenery, no name and no menu options (RS3's "Gap" would offer a click that does nothing)
      const v = { key, rel, type: l.type === 22 ? 22 : 10, sizeX: sx, sizeY: sy, name: named, actions: named ? def.actions : null, ambient: sc.ambient === undefined ? 55 : sc.ambient, contrast: sc.contrast === undefined ? 60 : sc.contrast,
        symbol: symbolOf(`${recipe.name}_${l.id}_${l.type}_r${l.rotation}_h${Math.round(ground)}${ex ? '_x' + crc32(Buffer.from(JSON.stringify(ex))).toString(16) : ''}`), rs3: l.id, tris: made.tris, rs3Tris: made.rs3Tris, bytes: made.bytes.length, count: 0, geometry: made.geometry };
      variants.set(key, v); defs.push(v);
    }
    const v = variants.get(key); if (!v) continue;
    // Planes joined on one floor: RS3 may keep the same piece on each of them (Solak's grove serves three places of
    // one fight, one to a plane, at the same heights). The same object, turn and height on the same tile is built once.
    const spot = key + '@' + l.x + ',' + l.y;
    if (stood.has(spot)) { twice++; continue; }
    stood.add(spot);
    v.count++; placements.push({ key, x: l.x, y: l.y, type: v.type });
  }
  const scenery = [...variants.values()].filter(Boolean);
  report.scenery = { planes, placements: scenery.reduce((n, v) => n + v.count, 0), models: scenery.length, triangles: scenery.reduce((n, v) => n + v.tris * v.count, 0), rs3Triangles: scenery.reduce((n, v) => n + v.rs3Tris * v.count, 0),
    biggest: scenery.slice().sort((a, b) => b.bytes - a.bytes).slice(0, 5).map((v) => `${v.rs3} ${v.bytes} bytes, ${v.tris} triangles x ${v.count}`), leftOut: [...new Set(left)],
    sameOnSeveralPlanes: twice || undefined,
    read: 'one model for each RS3 object, placement type, turn and ground height, with the mirror, turn, resize, offset and height already in it' + (twice ? `. ${twice} placements were the same piece on the same tile from another of the planes joined here, and are built once` : '') };
  // ---- extras: objects the fight puts down itself (converted, not placed)
  const extras = {};
  for (const e of recipe.extras || []) {
    if (!e.symbol) { report.problems.push('every extra needs a "symbol"'); continue; }
    let def = null, parts = [];
    const o = { maxTris: e.tris || 800, seeThrough: e.seeThrough, glowGain: e.glowGain, tone: Object.assign({}, tone, e.tone || {}) };
    if (e.loc !== undefined) {
      def = area.map.loc(e.loc);
      if (!def) { report.problems.push(`extra ${e.symbol}: RS3 object ${e.loc} is not in the cache`); continue; }
      const g = geometryOf(def, e.type || 10, o); if (g) parts.push(g);
    } else if (e.model !== undefined) {
      try { const g = gameGeometry(studio, e.model, o); if (g) parts.push(g); } catch (err) { report.problems.push(`extra ${e.symbol}: RS3 model ${e.model}: ${err.message}`); continue; }
    }
    // An extra may be ONLY an "orb" (no "loc", no "model"): a glowing ball, or with "flat" a glowing disc on the ground,
    // standing in for something RS3 draws with particles alone (Solak's seed, his bomb marks, the sigils).
    if (!parts.length && !(e.orb && e.loc === undefined && e.model === undefined)) { report.problems.push(`extra ${e.symbol}: nothing to draw (if it is a glow or a dome, give "seeThrough": 120; if RS3 draws it with particles only, give it an "orb" instead of a "loc" or "model")`); continue; }
    if (e.orb && !(e.orb.radius > 0 && Array.isArray(e.orb.shell) && e.orb.shell.length === 3)) { report.problems.push(`extra ${e.symbol}: an "orb" needs a "radius" (game units, 128 to a tile) and a "shell" colour [r, g, b]`); continue; }
    const t = { mirrored: !!(def && def.mirrored), rot: e.rot || 0, scale: e.scale ? [e.scale, e.scale, e.scale] : def && (def.scaleX || def.scaleY || def.scaleZ) ? [def.scaleX || 128, def.scaleY || 128, def.scaleZ || 128] : null,
      off: e.ignoreOffset ? [0, 0, 0] : [(def && def.offsetX) || 0, (def && def.offsetY) || 0, (def && def.offsetZ) || 0], lift: e.lift || 0 };
    let g = parts.length ? placed(joined(parts), t) : { verts: [], faces: [], cols: [], alphas: [] };
    if (e.orb) {   // a see-through glowing ball round it: RS3 draws such glows with particles, which a game object cannot carry
      // "flat": 0.12 squashes the ball into a disc. On its own (no RS3 geometry) it sits on the ground: its middle is
      // "lift" game units up, or just clear of the floor when no lift is given (down is positive, as in every game model).
      const { ball } = require('./bossport'), flat = e.orb.flat > 0 ? e.orb.flat : 1;
      let mid;
      if (g.verts.length) { const b = Model.bounds(Model.fromArrays(g.verts, g.faces, g.cols)); mid = [0, 1, 2].map((k) => Math.round((b.min[k] + b.max[k]) / 2)); }
      else mid = [0, -Math.round(e.lift !== undefined ? e.lift : e.orb.radius * flat + 4), 0];
      const add = (radius, rgb, seeThrough) => { const s = ball(radius, 1), base = g.verts.length; for (const p of s.verts) g.verts.push([p[0] + mid[0], Math.round(p[1] * flat) + mid[1], p[2] + mid[2]]); s.faces.forEach(([a, c, d], i) => { g.faces.push([base + a, base + d, base + c]); const k = 0.86 + 0.14 * ((i * 7) % 5) / 4; g.cols.push(Model.rgbToHsl(...rgb.map((q) => Math.round(Math.min(255, q * k))))); g.alphas.push(seeThrough); }); };
      g = { verts: g.verts.slice(), faces: g.faces.slice(), cols: g.cols.slice(), alphas: g.alphas.slice() };
      if (e.orb.core) add(e.orb.coreRadius || Math.round(e.orb.radius * 0.5), e.orb.core, e.orb.coreSeeThrough || 0);
      add(e.orb.radius, e.orb.shell, e.orb.shellSeeThrough === undefined ? 120 : e.orb.shellSeeThrough);
    }
    const bytes = encodeGeometry(g);
    if (bytes.length > MODEL_CAP) { report.problems.push(`extra ${e.symbol} is ${bytes.length} bytes: give it a lower "tris"`); continue; }
    const rel = modelId(`x-${e.symbol}.dat`); modelFiles.set(rel, bytes);
    const name = e.name !== undefined ? e.name : def && def.name && def.name !== 'null' ? def.name : null;
    defs.push({ key: 'extra:' + e.symbol, symbol: symbolOf(`${recipe.name}_${e.symbol}`), rel, type: 10, sizeX: e.size ? e.size[0] : def ? def.sizeX : 1, sizeY: e.size ? e.size[1] : def ? def.sizeY : 1, name, actions: e.actions || (def && name ? def.actions : null), solid: !!e.solid,
      ambient: e.ambient === undefined ? (sc.ambient === undefined ? 55 : sc.ambient) : e.ambient, contrast: e.contrast === undefined ? (sc.contrast === undefined ? 60 : sc.contrast) : e.contrast, extra: e.symbol, bytes: bytes.length, tris: g.faces.length });
  }
  // ---- ids: models first (kept by file name), then object ids in a fixed order
  const freshIds = fresh.length ? server.nextModelIds(fresh.length) : []; fresh.forEach((rel, i) => { idOf.set(rel, freshIds[i]); models[freshIds[i]] = rel; });
  for (const [id, rel] of Object.entries(models)) if (rel.startsWith(dir + '/') && !used.has(rel)) delete models[id];   // a model this recipe no longer makes (the file itself is left alone)
  const bundles = serverBundles(server), mine = bundles.get(recipe.bundle), others = [...bundles.values()].filter((b) => b.id !== recipe.bundle);
  const takenLoc = new Set(); for (const b of others) for (const r of b.definitions) if (r.kind === 'loc') takenLoc.add(r.id);
  let nextLoc = recipe.firstLoc; const rows = [];
  for (const d of defs) {
    while (takenLoc.has(nextLoc)) nextLoc++;
    d.id = nextLoc++;
    const data = locDef({ models: [[idOf.get(d.rel), d.type]], name: d.name, sizeX: d.sizeX, sizeY: d.sizeY, actions: d.actions, solid: d.solid, ambient: d.ambient, contrast: d.contrast });
    rows.push({ kind: 'loc', symbol: d.symbol, sourceId: d.id, id: d.id, dataBase64: data.toString('base64'), crc: crc32(data) });
    if (d.extra) extras[d.extra] = d.id;
  }
  if (nextLoc - 1 > 65535) report.problems.push('object ids ran past 65535: lower "firstLoc"');
  // the server's own rules for a bundle (ArchivedDefinitionRegistry): it refuses the WHOLE bundle for one bad row
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(String(recipe.bundle))) report.problems.push(`"bundle" must be lower-case letters, digits, "-" and "_": ${recipe.bundle}`);
  { const seenSym = new Set();
    for (const r of rows) {
      if (!/^[a-zA-Z0-9_]+$/.test(r.symbol)) report.problems.push(`symbol "${r.symbol}" has a character the server refuses`);
      if (seenSym.has(r.symbol)) report.problems.push(`symbol "${r.symbol}" is used twice`); seenSym.add(r.symbol);
      if (r.dataBase64.length > 87384) report.problems.push(`definition ${r.id} is too long for the server`);
    } }
  const like = others[0] || {};
  const target = like.targetCache || CACHE_INFO, bundle = { id: recipe.bundle, targetCache: target, sourceCache: (mine && mine.sourceCache && mine.sourceCache.revision === target.revision && mine.sourceCache) || Object.assign({}, target, { environment: 'live', timestamp: '2026-10-20T09:00:05.929Z', size: 0 }), definitions: rows };
  // ---- the object file: ids ascending, positions ascending within each id
  const byId = new Map(), idOfKey = new Map(defs.map((d) => [d.key, d.id]));
  for (const p of placements) { const id = idOfKey.get(p.key); if (!byId.has(id)) byId.set(id, []); byId.get(id).push([(p.x << 6) | p.y, (p.type << 2)]); }
  const obj = []; let last = -1;
  for (const id of [...byId.keys()].sort((a, b) => a - b)) { obj.push(...smart(id - last)); last = id; let pos = 0; for (const [p, attr] of byId.get(id).sort((a, b) => a[0] - b[0])) { obj.push(...smart(p - pos + 1)); pos = p; obj.push(attr); } obj.push(0); }
  obj.push(0);
  // the client's own rules for standing an object on a tile, in the order it will read them
  { const defOfId = new Map(defs.map((d) => [d.id, d])), ordered = [];
    for (const id of [...byId.keys()].sort((a, b) => a - b)) { const d = defOfId.get(id); for (const [pos, attr] of byId.get(id)) ordered.push({ x: pos >> 6, y: pos & 63, type: attr >> 2, sizeX: d.sizeX || 1, sizeY: d.sizeY || 1, name: d.symbol }); }
    const lim = clientLimits(ordered); report.client = { standingObjects: lim.standing, mostOnOneTile: lim.mostOnOneTile, limitOnOneTile: 5, reachPastTheSquare: lim.past.list.length };
    // Walkable tiles on which a standing piece of scenery is ANCHORED (its south-west tile: the one its placement
    // names). The game keeps one object of a shape in a tile's slot: when a fight adds its own object there, the
    // client (in a private copy of the square) hides the scenery piece anchored on that tile and never puts it back,
    // and the server drops any earlier object of the fight's from the same tile. A piece that only reaches over a
    // tile from a neighbour is not touched.
    { const anchored = new Set(); for (const q of ordered) if ((q.type === 10 || q.type === 11) && q.x < 64 && q.y < 64 && walk[q.x][q.y]) anchored.add(q.x + ',' + q.y);
      report.client.sceneryAnchoredOnWalkable = { tiles: anchored.size, list: [...anchored].map((t) => t.split(',').map(Number)), read: 'walkable tiles that are the anchor (south-west tile) of a standing piece of scenery. A fight\'s own object put on one of these hides that piece for good: keep fixed objects off them, and let the fight\'s script skip passing marks there' }; }
    if (lim.dropped.length) report.problems.push(`the game client keeps at most 5 standing objects on a tile and drops a whole object when a tile under it is full: ${lim.dropped.length} would not be drawn (${lim.dropped.slice(0, 6).join('; ')}). Leave some out with scenery.skip or join them`);
    if (lim.past.list.length) report.warnings.push(`${lim.past.list.length} objects reach past the map square (up to ${lim.past.east} tiles east, ${lim.past.north} north). The client drops an object that leaves its 104-tile scene: in a private copy of the square they are drawn only if the player stands at local x ${lim.showsFrom.x} or more and y ${lim.showsFrom.y} or more when the scene is built (where the fight puts the player). ${lim.past.list.slice(0, 4).join('; ')}`);
  }
  const head = Buffer.alloc(24); head.writeInt32BE(1, 0); head.writeInt32BE(recipe.region, 4); head.writeInt32BE(recipe.region, 8); head.writeInt32BE(recipe.region >> 8, 12); head.writeInt32BE(recipe.region & 255, 16); head.writeInt32BE(obj.length, 20);
  const tl = Buffer.alloc(4); tl.writeInt32BE(terr.length, 0);
  const pack = Buffer.concat([head, Buffer.from(obj), tl, Buffer.from(terr)]);
  // ---- limits: one packet each
  const regionPayload = 7 + terr.length + obj.length;
  const strip = (b) => { const o = Object.assign({}, b); delete o.file; return o; };
  const defsPacket = 5 + zlib.deflateSync(Buffer.from(JSON.stringify({ gamemodeId: 'server', datasets: [{ key: 'definitionArchives', rows: others.map(strip).concat([bundle]) }] }))).length;
  if (regionPayload > REGION_CAP) report.problems.push(`the map square is ${regionPayload} bytes and one packet holds ${REGION_CAP}: fewer placements or a smaller floor box`);
  if (defsPacket > DEFS_CAP) report.problems.push(`all object bundles together would be ${defsPacket} bytes and one packet holds ${DEFS_CAP}: fewer models (a bigger floor block, fewer turns)`);
  report.ground = { tilesWithAFloor: floored, walkable, heightZero: zero, read: 'flat ground with a plain colour under the paint; blocked wherever RS3 blocks the walking plane, and everywhere outside walk.box' };
  report.objects = { definitions: rows.length, ids: rows.length ? [rows[0].id, rows[rows.length - 1].id] : null, placements: placements.length, extras, symbols: `a fight script finds an extra by its symbol in the bundle: "${symbolOf(recipe.name)}_<symbol>"` };
  report.models = { count: modelFiles.size, new: fresh.length, bytes: [...modelFiles.values()].reduce((n, b) => n + b.length, 0), biggest: Math.max(0, ...[...modelFiles.values()].map((b) => b.length)), cap: MODEL_CAP };
  report.packets = { mapSquare: regionPayload, mapSquareLimit: REGION_CAP, objectBundles: defsPacket, objectBundlesLimit: DEFS_CAP, otherBundles: others.map((b) => b.id) };
  report.inGame = { region: recipe.region, regionX: recipe.region >> 8, regionY: recipe.region & 255, baseX: (recipe.region >> 8) * 64, baseY: (recipe.region & 255) * 64, chunkX: (recipe.region >> 8) * 8, chunkY: (recipe.region & 255) * 8,
    pack: `data/regions/${recipe.region}.pack`, bundle: `data/definitions/${recipe.bundle}.json`,
    read: 'a plugin shows the square with core.MapRegionReplacementManager.replaceMapRegion(region, pack) and installs the bundle at startup with the "definition-archives:install" event (recipes/aod3/Arena.Aod3.js is a working one)' };
  // ---- files
  for (const [rel, bytes] of modelFiles) files.push({ rel: 'data/models/' + rel, data: bytes, why: rel.includes('/floor-') ? 'floor' : rel.includes('/x-') ? 'extra object' : 'scenery' });
  files.push({ rel: `data/regions/${recipe.region}.pack`, data: pack, why: 'the map square: ground, walk flags, placements' });
  files.push({ rel: 'data/definitions/custom-models.json', data: JSON.stringify(models, null, 2) + '\n', why: 'model ids' });
  files.push({ rel: `data/definitions/${recipe.bundle}.json`, data: JSON.stringify(bundle, null, 1) + '\n', why: 'object definitions' });
  // "anchorsFile": a file for the fight's script, written with the place: the walkable tiles a standing piece of scenery
  // is anchored on (report.client.sceneryAnchoredOnWalkable). The script keeps its own objects off them.
  if (recipe.anchorsFile) files.push({ rel: String(recipe.anchorsFile), data: JSON.stringify({ about: `Written by Creator Studio's area port (recipes/${recipe.name}.json). Arena tiles [x, y] on which a standing piece of this place's scenery is anchored. A fight's own object put on one of these hides that piece for good (the game keeps one object of a shape in a tile's slot), so the fight's script puts it on the tile beside instead.`, region: recipe.region, tiles: report.client ? report.client.sceneryAnchoredOnWalkable.list : [] }, null, 1) + '\n', why: 'tiles the fight keeps its own objects off' });
  for (const f of recipe.install || []) {
    const from = path.resolve(opt.dir || '.', f.from);
    if (!fs.existsSync(from)) { report.problems.push(`install: ${f.from} is not beside the recipe`); continue; }
    files.push({ rel: f.to, data: fs.readFileSync(from, 'utf8'), why: 'script' });
  }
  const defByKey = new Map(defs.map((d) => [d.key, d]));
  /** Everything that was placed, as one mesh in map units (128 to a tile, y down), with each face's object light. */
  const scene = () => {
    const verts = [], faces = [], cols = [], amb = [], con = [];
    for (const p of placements) {
      const d = defByKey.get(p.key); if (!d || !d.geometry) continue;
      const g = d.geometry, ox = (p.x + (d.sizeX || 1) / 2) * 128, oz = (p.y + (d.sizeY || 1) / 2) * 128, base = verts.length;
      for (const v of g.verts) verts.push([v[0] + ox, v[1], v[2] + oz]);
      for (let f = 0; f < g.faces.length; f++) { if (g.alphas[f] >= 250) continue; faces.push([g.faces[f][0] + base, g.faces[f][1] + base, g.faces[f][2] + base]); cols.push(g.cols[f]); amb.push(d.ambient || 0); con.push(d.contrast || 0); }
    }
    return { mesh: Model.fromArrays(verts, faces, cols), ambient: amb, contrast: con };
  };
  /**
   * The place as the game will draw it, seen from the south at an angle: the floor, the scenery at its heights, each
   * face in the light the game gives an object (64 + ambient, 768 + 25 x contrast, from the south-west; flat for each
   * face here, where the game smooths it). o: { yaw, pitch (0.85), size (1200), scale (pixels to a unit), at: [tileX, tileY] }
   */
  const view = (o) => {
    o = o || {};
    const R = require('./raster'), s = scene(), m = s.mesh;
    const rgbOf = (f) => {
      const a = m.fa[f], b = m.fb[f], c = m.fc[f], ux = m.vx[b] - m.vx[a], uy = m.vy[b] - m.vy[a], uz = m.vz[b] - m.vz[a], vx = m.vx[c] - m.vx[a], vy = m.vy[c] - m.vy[a], vz = m.vz[c] - m.vz[a];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, len = Math.hypot(nx, ny, nz) || 1, k = ((768 + s.contrast[f] * 25) * 71) >> 8;
      const v = Model.hslToRgb(Model.adjust(m.col[f], 64 + s.ambient[f] + Math.trunc((-50 * nx - 10 * ny - 50 * nz) * 256 / len / k)));
      return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
    };
    const at = o.at || [32, 32], size = o.size || 1200;
    const pic = R.render(m, { yaw: o.yaw || 0, pitch: o.pitch === undefined ? 0.85 : o.pitch, size, centre: [at[0] * 128, 0, at[1] * 128], scale: o.scale || size / (50 * 128), bg: [6, 6, 10], faceRgb: rgbOf });
    return png.encode(pic.width, pic.height, pic.data);
  };
  // a picture of what was planned: the painted floor, the scenery from above, blocked tiles dimmed
  const picture = (scale) => {
    const s = scale || 2, px = floor.px * s, W = 64 * px, Hh = 64 * px, data = new Uint8Array(W * Hh * 4), top = new Float32Array(W * Hh).fill(-1e9);
    const set = (X, Y, rgb) => { if (X < 0 || Y < 0 || X >= W || Y >= Hh) return; const i = ((Hh - 1 - Y) * W + X) * 4; data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2]; data[i + 3] = 255; };
    for (let i = 0; i < W * Hh; i++) { data[i * 4] = 8; data[i * 4 + 1] = 8; data[i * 4 + 2] = 12; data[i * 4 + 3] = 255; }
    for (let X = 0; X < floor.w; X++) for (let Y = 0; Y < floor.h; Y++) { const c = floor.label[Y * floor.w + X]; if (c < 0) continue; const rgb = floor.colours[c].map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255)); for (let dx = 0; dx < s; dx++) for (let dy = 0; dy < s; dy++) set((floor.x0 * floor.px + X) * s + dx, (floor.y0 * floor.px + Y) * s + dy, rgb); }
    const maxUp = opt.pictureMax === undefined ? 400 : opt.pictureMax;
    for (const p of placements) {
      const d = defByKey.get(p.key); if (!d || !d.geometry || d.type === 22) continue;
      const g = d.geometry, cx = (p.x + (d.sizeX || 1) / 2) * 128, cz = (p.y + (d.sizeY || 1) / 2) * 128;
      for (let f = 0; f < g.faces.length; f++) {
        const [a, b, c] = g.faces[f], P = [g.verts[a], g.verts[b], g.verts[c]], up = Math.max(-P[0][1], -P[1][1], -P[2][1]); if (up > maxUp || up < -40) continue;
        const xs = P.map((q) => (q[0] + cx) / 128 * px), ys = P.map((q) => (q[2] + cz) / 128 * px), det = (xs[1] - xs[0]) * (ys[2] - ys[0]) - (xs[2] - xs[0]) * (ys[1] - ys[0]); if (Math.abs(det) < 1e-9) continue;
        const v24 = Model.hslToRgb(g.cols[f]), rgb = [(v24 >> 16) & 255, (v24 >> 8) & 255, v24 & 255], hm = (-P[0][1] - P[1][1] - P[2][1]) / 3;
        for (let X = Math.max(0, Math.floor(Math.min(...xs))); X <= Math.min(W - 1, Math.ceil(Math.max(...xs))); X++) for (let Y = Math.max(0, Math.floor(Math.min(...ys))); Y <= Math.min(Hh - 1, Math.ceil(Math.max(...ys))); Y++) {
          const qx = X + 0.5, qy = Y + 0.5, w1 = ((qx - xs[0]) * (ys[2] - ys[0]) - (xs[2] - xs[0]) * (qy - ys[0])) / det, w2 = ((xs[1] - xs[0]) * (qy - ys[0]) - (qx - xs[0]) * (ys[1] - ys[0])) / det;
          if (w1 < -1e-6 || w2 < -1e-6 || w1 + w2 > 1 + 1e-6) continue;
          const o = Y * W + X; if (hm < top[o]) continue; top[o] = hm; set(X, Y, rgb);
        }
      }
    }
    for (let x = 0; x < 64; x++) for (let y = 0; y < 64; y++) if (!walk[x][y]) for (let dx = 0; dx < px; dx++) for (let dy = 0; dy < px; dy++) { const i = ((Hh - 1 - (y * px + dy)) * W + x * px + dx) * 4; if ((dx + dy) % 4 === 0) { data[i] = (data[i] + 90) >> 1; data[i + 1] >>= 1; data[i + 2] >>= 1; } }
    return png.encode(W, Hh, data);
  };
  return { files, report, picture, view, scene, floor, defs, placements, walk, extras };
}
module.exports = { plan, symbolOf, screenColour, plainOverlays, heights, groundUnder, locDef, placed, gameGeometry, paintFloor, rectangles, floorModel, smart, crc32, serverBundles, clientLimits, MODEL_CAP, REGION_CAP, DEFS_CAP };
