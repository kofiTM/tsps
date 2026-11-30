'use strict';
// Looking at an RS3 area before porting it: what a map square holds, and a picture of it from straight above, drawn
// from RS3's own models, textures and vertex colours. This is the "see it properly first" half of an area port:
// the floor of an RS3 arena is usually built from objects on a lower plane (flat models carrying the floor art),
// not from tile colours, so a port that reads only the tiles gets a blank floor.
const { Rs3Map } = require('./rs3map');
const { Buf } = require('./buf');
const { hsl16ToRgb } = require('./convert');
const { textureStats } = require('./rs3shade');
const png = require('./png');

const TILE = 128;   // game units to a tile (an RS3 model is in units of 512 to a tile: divide by 4)

/**
 * An RS3 floor kind (config index 2: group 1 underlays, group 4 overlays): { rgb: [r,g,b] 0..255 | null, material,
 * repeat, invisible?, minimap? }. invisible: its colour is the "no colour" magenta (255, 0, 255) and it has no material:
 * RS3 draws nothing for it. Such kinds are the walkable layer laid over floor that is really objects on the plane
 * below; minimap (overlay code 7) is then the colour the map shows for it.
 */
function decodeFloor(d, overlay) {
  const b = new Buf(d), o = { rgb: null, material: -1 };
  const done = () => { if (o.rgb && o.rgb[0] === 255 && o.rgb[1] === 0 && o.rgb[2] === 255 && o.material < 0) o.invisible = true; return o; };
  try {
    while (b.left > 0) {
      const op = b.u8();
      if (op === 0) break;
      if (op === 1) { const v = b.u24(); o.rgb = [v >> 16 & 255, v >> 8 & 255, v & 255]; }
      else if (!overlay && op === 2) { o.material = b.u16(); if (o.material === 65535) o.material = -1; }
      else if (!overlay && op === 3) o.repeat = b.u16();     // how far the texture runs before it repeats (256 = two tiles)
      else if (!overlay && (op === 4 || op === 5)) { /* flags */ }
      else if (overlay && op === 2) o.material = b.u8();
      else if (overlay && op === 3) { o.material = b.u16(); if (o.material === 65535) o.material = -1; }
      else if (overlay && [5, 8, 10, 12].includes(op)) { /* flags */ }
      else if (overlay && (op === 7 || op === 13)) { const v = b.u24(); if (op === 7) o.minimap = [v >> 16 & 255, v >> 8 & 255, v & 255]; }
      else if (overlay && (op === 9 || op === 20 || op === 22)) b.u16();
      else if (overlay && [11, 14, 16, 21].includes(op)) b.u8();
      else { o.stoppedAt = op; break; }
    }
  } catch { o.stoppedAt = 'end'; }
  return done();
}
class Rs3Area {
  constructor(studio) { this.rs3 = studio.rs3; this.map = new Rs3Map(studio.rs3); this._models = new Map(); this._avg = new Map(); this._floors = new Map(); }
  model(id) { if (!this._models.has(id)) { let m = null; try { m = this.rs3.model(id); } catch { m = null; } this._models.set(id, m); } return this._models.get(id); }
  floor(id, overlay) {
    const k = (overlay ? 'o' : 'u') + id;
    if (!this._floors.has(k)) { const d = this.rs3.cache.file(2, overlay ? 4 : 1, id); this._floors.set(k, d ? decodeFloor(d, overlay) : null); }
    return this._floors.get(k);
  }
  /** A material's plain average colour [r,g,b] 0..1 (its texture, or null without one). */
  materialAverage(id) {
    if (this._avg.has(id)) return this._avg.get(id);
    const img = id >= 0 ? this.rs3.diffuse(id) : null; let out = null;
    if (img) { let r = 0, g = 0, b = 0; const n = img.width * img.height, d = img.data, step = Math.max(1, Math.floor(n / 4096)); let c = 0; for (let i = 0; i < n; i += step) { r += d[i * 4]; g += d[i * 4 + 1]; b += d[i * 4 + 2]; c++; } out = [r / c / 255, g / c / 255, b / c / 255]; }
    this._avg.set(id, out); return out;
  }
  /**
   * What a map square holds. region: its id (regionX + regionY * 128).
   * Returns { region, worldX, worldY, files, planes: [{ plane, tiles, blocked, overlays, underlays, heights }],
   *           objects: [{ plane, id, type, count, name, size, models, low, high, reach, materials, at, note }] }.
   * low / high are the model's own height range in game units; reach is how far it spreads sideways from its middle.
   */
  anatomy(region) {
    const files = [...this.map.files(region)].map(([id, d]) => ({ file: id, bytes: d.length, starts: d.subarray(0, 6).toString('hex') }));
    if (!files.length) throw new Error(`RS3 map square ${region} is not in this cache`);
    const T = this.map.terrain(region), planes = [];
    if (T) for (let z = 0; z < 4; z++) {
      const ov = new Map(), un = new Map(), hs = new Map(); let blocked = 0, n = 0;
      for (let x = 0; x < 64; x++) for (let y = 0; y < 64; y++) { const t = T.tiles[z][x][y]; if (t.flags) n++; if (t.overlay !== undefined) ov.set(t.overlay, (ov.get(t.overlay) || 0) + 1); if (t.underlay !== undefined) un.set(t.underlay, (un.get(t.underlay) || 0) + 1); if (t.height !== undefined) hs.set(t.height, (hs.get(t.height) || 0) + 1); if (t.settings & 1) blocked++; }
      const kinds = (m, overlay) => [...m].sort((a, b) => b[1] - a[1]).map(([id, tiles]) => { const f = this.floor(id, overlay); const o = { id, tiles, rgb: f && f.rgb, material: f ? f.material : null }; if (f && f.invisible) { o.invisible = true; if (f.minimap) o.minimap = f.minimap; } return o; });
      planes.push({ plane: z, tiles: n, blocked, overlays: kinds(ov, true), underlays: kinds(un, false), heights: [...hs].sort((a, b) => a[0] - b[0]).map(([height, tiles]) => ({ height, tiles })) });
    }
    const L = this.map.locs(region), by = new Map();
    for (const l of L) { const k = l.plane + ':' + l.id + ':' + l.type; if (!by.has(k)) by.set(k, []); by.get(k).push(l); }
    const objects = [];
    for (const [k, list] of by) {
      const [plane, id, type] = k.split(':').map(Number), def = this.map.loc(id), mids = this.map.modelsFor(def, type);
      let low = null, high = null, reach = 0, triangles = 0; const mats = new Map(), notes = [];
      for (const mid of mids) { const m = this.model(mid); if (!m) { notes.push(`model ${mid} unreadable`); continue; }
        for (let i = 0; i < m.vc; i++) { const y = m.pos[i * 3 + 1] / 4; low = low === null ? y : Math.min(low, y); high = high === null ? y : Math.max(high, y); reach = Math.max(reach, Math.abs(m.pos[i * 3] / 4), Math.abs(m.pos[i * 3 + 2] / 4)); }
        for (const mesh of m.meshes) { if (mesh.hidden) continue; mats.set(mesh.material, (mats.get(mesh.material) || 0) + mesh.tris.length / 3); triangles += mesh.tris.length / 3; } }
      if (!def) notes.push('no definition'); else if (def.unknown !== undefined) notes.push(`definition stops at a code this reader does not know (${def.unknown}): models or size may be missing`);
      if (def && !mids.length && def.unknown === undefined) notes.push('no model for this placement type (an invisible marker or blocker)');
      if (list.some((l) => l.extra && l.extra.flags)) notes.push('placed with its own offset, turn or scale');
      objects.push({ plane, id, type, count: list.length, name: def && def.name && def.name !== 'null' ? def.name : null, size: def ? [def.sizeX, def.sizeY] : null, models: mids, triangles,
        low: low === null ? null : Math.round(low), high: high === null ? null : Math.round(high), reach: Math.round(reach), materials: [...mats].map(([m, n]) => ({ material: m, triangles: n })),
        animated: def && def.animation !== undefined ? def.animation : null, at: list.slice(0, 4).map((l) => [l.x, l.y, l.rotation]), note: notes.join('; ') || undefined });
    }
    objects.sort((a, b) => a.plane - b.plane || b.count - a.count || a.id - b.id);
    return { region, worldX: (region % 128) * 64, worldY: Math.floor(region / 128) * 64, files, terrainFormat: T ? (T.jagx ? 'jagx v' + T.version : 'classic') : null,
      placements: L.length, perPlane: [0, 1, 2, 3].map((z) => L.filter((l) => l.plane === z).length), planes, objects,
      read: 'An arena\'s floor art is usually flat objects (low = high, a large reach) on the plane UNDER the one players walk on. heights are the terrain file\'s own numbers.' };
  }
  /**
   * The area from straight above, north up, drawn from RS3's own data.
   * opt: { planes: [1, 2, 3] (drawn in this order, lower first), px: pixels to a tile (8), max: leave out faces higher
   *        than this above their plane's floor, in game units (so walls and pillars do not hide the floor; null = all),
   *        ground: draw the tile kinds under the objects (true), tileColours: also draw kinds that have a colour but
   *        no material (RS3 does not), skip: [object ids], only: [object ids], gain: 1,
   *        groundCovers: false to draw object faces that lie under a drawn ground tile (they are hidden by default),
   *        x0, y0, x1, y1: the tiles to draw (default the whole square), grid: tiles between grid lines (0 = none),
   *        tint: [r, g, b] the colour of the place's light, multiplied into tiles and solid faces; tintFor: { <material id>:
   *        [r, g, b] } for a material that shows differently (seen colour / own colour); glowLike: [{ rgb: [r, g, b] 0..255,
   *        within: 90 }] colours that are lines of light painted into a solid texture; glowGain: for
   *        see-through faces (painted lines and glows), which keep their own colour; kindOf(plane, x, y, tile):
   *        a caller's own floor kind for a tile }
   * returns { width, height, data RGBA, rgb (floats, row 0 at the north), art (0..1: painted-line art on each pixel),
   *           artRgb (the art's own colour times its share: divide by art for the line's colour),
   *           solid (1 where anything was drawn), png: Buffer, drawn: { objects, triangles }, unread: [...] }
   */
  renderTop(region, opt) {
    opt = opt || {};
    const px = opt.px || 8, planes = opt.planes || [0, 1, 2, 3], max = opt.max === undefined ? 64 : opt.max, gain = opt.gain || 1;
    const x0 = opt.x0 || 0, y0 = opt.y0 || 0, x1 = opt.x1 === undefined ? 64 : opt.x1, y1 = opt.y1 === undefined ? 64 : opt.y1;
    const W = (x1 - x0) * px, H = (y1 - y0) * px, img = new Float32Array(W * H * 3), unread = new Set();
    const tint = opt.tint || [1, 1, 1], glowGain = opt.glowGain === undefined ? 1 : opt.glowGain, art = new Float32Array(W * H), solid = new Uint8Array(W * H), artRgb = new Float32Array(W * H * 3);   // art: how much see-through (painted-line) art lies on a pixel; artRgb: that art's own colour x its share; solid: something was drawn
    const bg = opt.bg || [0.07, 0.07, 0.09]; for (let i = 0; i < W * H; i++) { img[i * 3] = bg[0]; img[i * 3 + 1] = bg[1]; img[i * 3 + 2] = bg[2]; }
    // How high the solid thing drawn at each pixel is, above its plane's ground. A drawn ground tile is at 0 and hides
    // whatever part of an object lies under it, as it does in RS3 (Vorago's rock slabs dip 13 units under the ground,
    // and his cave's rock is one big mesh that goes 700 units down). Where the ground is an invisible kind, you see down.
    const depth = new Float32Array(W * H).fill(-Infinity);
    const T = this.map.terrain(region), L = this.map.locs(region);
    const put = (X, Y, rgb, a, glow) => {
      if (X < 0 || Y < 0 || X >= W || Y >= H) return; const o = Y * W + X, i = o * 3;
      img[i] += (rgb[0] - img[i]) * a; img[i + 1] += (rgb[1] - img[i + 1]) * a; img[i + 2] += (rgb[2] - img[i + 2]) * a; solid[o] = 1;
      // the painted lines apart from what they are painted on: a thin line shares its pixel with the floor, and a port that keeps the mix gets dull lines
      if (glow) { artRgb[i] = artRgb[i] * (1 - a) + rgb[0] * a; artRgb[i + 1] = artRgb[i + 1] * (1 - a) + rgb[1] * a; artRgb[i + 2] = artRgb[i + 2] * (1 - a) + rgb[2] * a; art[o] += (1 - art[o]) * a; }
      else { artRgb[i] *= 1 - a; artRgb[i + 1] *= 1 - a; artRgb[i + 2] *= 1 - a; art[o] *= 1 - a; }
    };
    let nObjects = 0, nTris = 0;
    for (const plane of planes) {
      depth.fill(-Infinity);   // heights are measured from each plane's own ground, and a higher plane is drawn over the ones below
      if (opt.ground !== false && T) for (let x = x0; x < x1; x++) for (let y = y0; y < y1; y++) {
        const t = T.tiles[plane][x][y], swap = opt.kindOf ? opt.kindOf(plane, x, y, t) : undefined;   // kindOf: a caller's own floor kind for a tile ({ underlay } or { overlay }), or null for none
        const k = swap === undefined ? t : swap || {}, kind = k.overlay !== undefined ? this.floor(k.overlay, true) : k.underlay !== undefined ? this.floor(k.underlay, false) : null;
        if (!kind) continue;
        // RS3 draws a tile with its floor kind's MATERIAL. A kind with only a colour is not drawn (the colour is for
        // the minimap): such tiles are the walkable layer laid over floor art that sits on the plane below.
        const c = (kind.material >= 0 && this.materialAverage(kind.material)) || (opt.tileColours && kind.rgb ? kind.rgb.map((v) => v / 255) : null);
        if (!c) continue;
        const tex = kind.material >= 0 && px >= 12 ? this.rs3.diffuse(kind.material) : null, rep = (kind.repeat || 256) / TILE;   // enough pixels to show the floor's own texture
        const tk = (opt.tintFor && opt.tintFor[kind.material]) || tint;
        for (let dx = 0; dx < px; dx++) for (let dy = 0; dy < px; dy++) {
          let rgb = c;
          if (tex) { let u = (x + (dx + 0.5) / px) / rep, v = (y + (dy + 0.5) / px) / rep; u -= Math.floor(u); v -= Math.floor(v); const o = (Math.min(tex.height - 1, Math.floor((1 - v) * tex.height)) * tex.width + Math.min(tex.width - 1, Math.floor(u * tex.width))) * 4; rgb = [tex.data[o] / 255, tex.data[o + 1] / 255, tex.data[o + 2] / 255]; }
          const PX = (x - x0) * px + dx, PY = H - 1 - ((y - y0) * px + dy);
          put(PX, PY, rgb.map((v, c) => Math.min(1, v * gain * tk[c])), 1, false);
          if (PX >= 0 && PY >= 0 && PX < W && PY < H) depth[PY * W + PX] = 0;
        }
      }
      const faces = [];   // { h, xs, ys, uv, img, mode, cols, alphas }
      for (const l of L) {
        if (l.plane !== plane) continue;
        if (opt.skip && opt.skip.includes(l.id)) continue;
        if (opt.only && !opt.only.includes(l.id)) continue;
        const def = this.map.loc(l.id), mids = this.map.modelsFor(def, l.type);
        if (!def || !mids.length) continue;
        let sx = def.sizeX, sy = def.sizeY; if (l.rotation & 1) { const t = sx; sx = sy; sy = t; }
        const cx = (l.x + sx / 2) * TILE, cz = (l.y + sy / 2) * TILE, ex = l.extra || {};
        const retex = new Map(def.retexture), recol = new Map(def.recolour);
        nObjects++;
        for (const mid of mids) {
          const m = this.model(mid); if (!m) { unread.add('model ' + mid); continue; }
          const n = m.vc, X = new Float64Array(n), Y = new Float64Array(n), Z = new Float64Array(n);
          // The order the game client uses for an object: flip (mirrored), quarter turns, resize, the definition's own
          // offset, and last, for placement type 11, the extra 45 degrees the scene gives it.
          const ou = opt.offsetUnit || 1;
          for (let i = 0; i < n; i++) {
            let vx = m.pos[i * 3] / 4, vy = m.pos[i * 3 + 1] / 4, vz = m.pos[i * 3 + 2] / 4;
            if (def.mirrored) vz = -vz;
            for (let r = 0; r < l.rotation; r++) { const t = vx; vx = vz; vz = -t; }   // quarter turns clockwise
            if (def.scaleX) vx = vx * def.scaleX / 128; if (def.scaleY) vy = vy * def.scaleY / 128; if (def.scaleZ) vz = vz * def.scaleZ / 128;
            if (ex.scale) { vx = vx * ex.scale / 128; vy = vy * ex.scale / 128; vz = vz * ex.scale / 128; }
            vx += (def.offsetX || 0) * ou; vy += (def.offsetY || 0) * ou; vz += (def.offsetZ || 0) * ou;
            if (l.type === 11) { const s = opt.diagonal === -1 ? -1 : 1, t = vx; vx = (t + s * vz) * Math.SQRT1_2; vz = (vz - s * t) * Math.SQRT1_2; }
            X[i] = (vx + cx + (ex.ox || 0) / 4) / TILE; Z[i] = (vz + cz + (ex.oz || 0) / 4) / TILE; Y[i] = vy + (ex.oy || 0) / 4;
          }
          for (const mesh of m.meshes) {
            if (mesh.hidden || !mesh.tris.length) continue;
            const mat = retex.has(mesh.material) ? retex.get(mesh.material) : mesh.material, tex = mat >= 0 ? this.rs3.diffuse(mat) : null, info = mat >= 0 ? this.rs3.materialInfo(mat) : null;
            // where the material's own alpha mode cannot be read: a hard cut-out texture is cut out, a mostly clear one is an effect layer, anything else is solid
            const st = tex ? textureStats(tex) : null, mode = info && info.alpha !== 'unknown' ? info.alpha : st && st.cutout ? 'cutout' : st && st.alpha < 0.5 && info && info.version !== 0 ? 'blend' : 'opaque';
            for (let i = 0; i < mesh.tris.length; i += 3) {
              const a = mesh.tris[i], b = mesh.tris[i + 1], c = mesh.tris[i + 2], top = Math.max(Y[a], Y[b], Y[c]);
              if (max !== null && top > max) continue;
              faces.push({ h: (Y[a] + Y[b] + Y[c]) / 3, v: [a, b, c], X, Z, Y, m, tex, mode, recol, tint: (opt.tintFor && opt.tintFor[mat]) || tint });
            }
          }
        }
      }
      faces.sort((p, q) => p.h - q.h);
      for (const f of faces) {
        const [a, b, c] = f.v, m = f.m, xs = [(f.X[a] - x0) * px, (f.X[b] - x0) * px, (f.X[c] - x0) * px], ys = [(f.Z[a] - y0) * px, (f.Z[b] - y0) * px, (f.Z[c] - y0) * px];
        const d = (xs[1] - xs[0]) * (ys[2] - ys[0]) - (xs[2] - xs[0]) * (ys[1] - ys[0]); if (Math.abs(d) < 1e-9) continue;
        const col = [a, b, c].map((i) => { const k = m.colour[i]; return hsl16ToRgb(f.recol.has(k) ? f.recol.get(k) : k); }), al = [m.alpha[a] / 255, m.alpha[b] / 255, m.alpha[c] / 255];
        const minX = Math.max(0, Math.floor(Math.min(...xs))), maxX = Math.min(W - 1, Math.ceil(Math.max(...xs))), minY = Math.max(0, Math.floor(Math.min(...ys))), maxY = Math.min(H - 1, Math.ceil(Math.max(...ys)));
        let any = false;
        for (let X = minX; X <= maxX; X++) for (let Y = minY; Y <= maxY; Y++) {
          const qx = X + 0.5, qy = Y + 0.5;
          const w1 = ((qx - xs[0]) * (ys[2] - ys[0]) - (xs[2] - xs[0]) * (qy - ys[0])) / d, w2 = ((xs[1] - xs[0]) * (qy - ys[0]) - (qx - xs[0]) * (ys[1] - ys[0])) / d, w0 = 1 - w1 - w2;
          if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
          let rgb = [0, 1, 2].map((k) => w0 * col[0][k] + w1 * col[1][k] + w2 * col[2][k]), alpha = w0 * al[0] + w1 * al[1] + w2 * al[2], painted = false;
          if (f.tex) {
            let u = w0 * m.uv[a * 2] + w1 * m.uv[b * 2] + w2 * m.uv[c * 2], v = w0 * m.uv[a * 2 + 1] + w1 * m.uv[b * 2 + 1] + w2 * m.uv[c * 2 + 1];
            u -= Math.floor(u); v -= Math.floor(v);
            const o = (Math.min(f.tex.height - 1, Math.floor(v * f.tex.height)) * f.tex.width + Math.min(f.tex.width - 1, Math.floor(u * f.tex.width))) * 4, t = f.tex.data;
            // a line of light painted INTO a solid texture (the pink ring in the Angel of Death's platform): RS3 makes it
            // shine through the material's glow map, which is not read here, so the recipe names the colour (glowLike)
            if (f.mode === 'opaque' && opt.glowLike) for (const g of opt.glowLike) if (Math.abs(t[o] - g.rgb[0]) + Math.abs(t[o + 1] - g.rgb[1]) + Math.abs(t[o + 2] - g.rgb[2]) <= (g.within || 90)) { painted = true; break; }
            rgb = painted ? [t[o] / 255, t[o + 1] / 255, t[o + 2] / 255] : [rgb[0] * t[o] / 255, rgb[1] * t[o + 1] / 255, rgb[2] * t[o + 2] / 255];
            if (f.mode !== 'opaque') alpha *= t[o + 3] / 255;     // on an opaque material the texture's alpha is gloss, not see-through
          }
          if (alpha <= 0.004) continue;
          // under something solid that is already drawn higher up (the ground, or a face from a plane below): hidden
          const high = w0 * f.Y[a] + w1 * f.Y[b] + w2 * f.Y[c], at = (H - 1 - Y) * W + X;
          if (opt.groundCovers !== false && high < depth[at] - 0.5) continue;
          if (f.mode === 'opaque' && alpha > 0.5 && high > depth[at]) depth[at] = high;
          // a see-through face is painted light (rune lines, glows): RS3 makes it shine, so it keeps its own colour; solid faces take the place's light
          const glow = f.mode !== 'opaque' || painted;
          put(X, H - 1 - Y, rgb.map((v, c) => Math.min(1, v * gain * (glow ? glowGain : f.tint[c]))), Math.min(1, alpha), glow); any = true;
        }
        if (any) nTris++;
      }
    }
    const data = new Uint8Array(W * H * 4);
    for (let i = 0; i < W * H; i++) { data[i * 4] = Math.round(img[i * 3] * 255); data[i * 4 + 1] = Math.round(img[i * 3 + 1] * 255); data[i * 4 + 2] = Math.round(img[i * 3 + 2] * 255); data[i * 4 + 3] = 255; }
    if (opt.grid) for (let t = 0; t <= Math.max(x1 - x0, y1 - y0); t += opt.grid) { for (let k = 0; k < Math.max(W, H); k++) { for (const [X, Y] of [[t * px, k], [k, H - 1 - t * px]]) { if (X < 0 || Y < 0 || X >= W || Y >= H) continue; const i = (Y * W + X) * 4; data[i] = (data[i] + 255) >> 1; data[i + 1] = (data[i + 1] + 255) >> 1; data[i + 2] = (data[i + 2] + 255) >> 1; } } }
    return { width: W, height: H, data, rgb: img, art, artRgb, solid, png: opt.noPng ? null : png.encode(W, H, data), drawn: { objects: nObjects, triangles: nTris }, unread: [...unread] };
  }
}
module.exports = { Rs3Area, decodeFloor };
