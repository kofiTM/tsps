'use strict';
// How an RS3 face really looks, worked out the way RS3 draws it, for porting NPCs and scenery "OSRS style"
// (one flat colour per face, no textures).
//
// RS3 draws a face as  texture colour x vertex colour , cut out by the texture's alpha channel. The item converter
// (convert.js) takes the texture's average colour on its own, which is right for most items but wrong for models
// that are painted with vertex colours over a plain stone or cloth texture: Vorago's rock plates came out pale
// grey instead of dark brown. Three more things matter on big creatures:
//   * coverage  - a face is see-through only where its MATERIAL says so (rs3.materialInfo: 'blend' or 'cutout').
//                 On an opaque material the texture's alpha channel is a gloss map and means nothing for visibility:
//                 teeth, claws, crystals and Vorago's whole face are glossy opaque surfaces with a "transparent"
//                 texture. (An earlier version of this file judged by the texture alone and deleted all of them.)
//                 Where a material's alpha mode cannot be read, only a hard cut-out texture counts as see-through.
//   * lines     - bright lines painted into a dark texture (energy veins). An average would lose them and tint the
//                 whole surface, so the base and the line are measured apart: a face mostly under a line takes the
//                 line's colour, every other face takes the base colour.
//   * tone      - RS3 lights and glows; a flat game colour does neither. opts.tone lets each material be made
//                 lighter or darker and more or less colourful, to match how the creature really looks on screen
//                 (toneRgb below: gain, sat, gamma for dark textures, max as a ceiling under a bright NPC light).
//   * markers   - tiny hidden triangles that only mark where a joint turns (convert.js findMarkers). Never drawn,
//                 but their positions must be kept as joint pivots (see markerAnchors).
const { hsl16ToRgb, rgbToHsl16, findMarkers } = require('./convert');
const { rint } = require('./rs3');

// sample points inside a triangle as barycentric weights: corners pulled in, edge middles, centre and a ring
const SAMPLES = (() => { const s = [[1 / 3, 1 / 3, 1 / 3]]; for (const [a, b, c] of [[0.8, 0.1, 0.1], [0.1, 0.8, 0.1], [0.1, 0.1, 0.8], [0.45, 0.45, 0.1], [0.45, 0.1, 0.45], [0.1, 0.45, 0.45], [0.6, 0.2, 0.2], [0.2, 0.6, 0.2], [0.2, 0.2, 0.6], [0.6, 0.35, 0.05], [0.35, 0.05, 0.6], [0.05, 0.6, 0.35], [0.35, 0.6, 0.05], [0.05, 0.35, 0.6], [0.6, 0.05, 0.35]]) s.push([a, b, c]); return s; })();
const stats = new WeakMap();
function textureStats(img) {
  let st = stats.get(img);
  if (!st) {
    let lum = 0, a = 0, soft = 0, hard = 0, clear = 0; const n = img.width * img.height, d = img.data;
    for (let i = 0; i < n; i++) { const al = d[i * 4 + 3]; lum += (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 765; a += al / 255; if (al > 40 && al < 215) soft++; else if (al >= 215) hard++; else clear++; }
    // cutout: nearly every texel is either there or not, and a real share of each (leaves, vines, chains)
    st = { lum: lum / n, alpha: a / n, soft: soft / n > 0.35, cutout: soft / n < 0.2 && clear / n > 0.08 && hard / n > 0.08 }; stats.set(img, st);
  }
  return st;
}
/**
 * One material's tone, t = { gain, sat, lineGain, gamma, max, knee }, applied to a colour 0..1:
 *   tint   [r, g, b] multiplied in first: the colour of the light a place is seen in. RS3 lights the Angel of
 *          Death's arena purple, about [0.83, 0.56, 1.10]; flat game colours have to carry that themselves.
 *   gamma  below 1 lifts dark colours far more than light ones (0.6 turns a near-black wing into dark crimson and
 *          hardly moves bone). Worked on the brightest channel, so hue and richness are kept. First, before the rest.
 *   sat    pulls colours towards grey (below 1) or away from it (above 1);  gain multiplies everything.
 *   max    a soft ceiling for the brightest channel: colours above knee x max (knee 0.7) are eased in under it
 *          instead of running into white. For a creature whose NPC row carries a high "ambient" (guide 5.12).
 * With only gain and sat given this is exactly what the Studio always did.
 */
function toneRgb(rgb, t, gain) {
  let out = rgb;
  if (t.tint) out = [out[0] * t.tint[0], out[1] * t.tint[1], out[2] * t.tint[2]];   // the colour of the light the place is seen in (an arena lit purple)
  if (t.gamma !== undefined && t.gamma !== 1) { const v = Math.max(out[0], out[1], out[2]); if (v > 0) { const k = Math.pow(v, t.gamma) / v; out = out.map((c) => c * k); } }
  const sat = t.sat === undefined ? 1 : t.sat, g = (out[0] + out[1] + out[2]) / 3;
  out = out.map((c) => (g + (c - g) * sat) * gain);
  if (t.max !== undefined) { const v = Math.max(out[0], out[1], out[2]), knee = t.max * (t.knee === undefined ? 0.7 : t.knee); if (v > knee) { const v2 = knee + (t.max - knee) * (1 - Math.exp(-(v - knee) / (t.max - knee))); out = out.map((c) => c * v2 / v); } }
  return out.map((c) => Math.max(0, Math.min(1, c)));
}
/**
 * One record per visible RS3 face: { v:[a,b,c], mesh, rgb:[r,g,b] 0..1, colour (game number), cover 0..1, glow }.
 * opts: glow (default true), keepSoft (keep soft effect layers; they are left out by default).
 * Recolours / retextures are expected to be applied to the model already.
 */
function shadeFaces(rs3, m, opts) {
  opts = opts || {};
  const markers = findMarkers(m), out = [], tone = opts.tone || {};
  m.meshes.forEach((mesh, k) => {
    if (!mesh.tris.length || mesh.hidden) return;
    const img = rs3.diffuse(mesh.material), st = img ? textureStats(img) : null, info = rs3.materialInfo(mesh.material);
    const force = opts.alpha && opts.alpha[mesh.material];                      // caller's override: 'opaque' | 'blend'
    const mode = force || (info && info.alpha !== 'unknown' ? info.alpha : st && st.cutout ? 'cutout' : 'opaque');
    const seeThrough = mode === 'blend' || mode === 'cutout';
    const t = tone[mesh.material] || tone.all || null;
    for (let i = 0; i < mesh.tris.length; i += 3) {
      if (markers.faces.has(k + ':' + i)) continue;
      const v = [mesh.tris[i], mesh.tris[i + 1], mesh.tris[i + 2]], vc = v.map((j) => hsl16ToRgb(m.colour[j]));
      const tint = [0, 1, 2].map((ch) => (vc[0][ch] + vc[1][ch] + vc[2][ch]) / 3);
      const va = Math.min(m.alpha[v[0]], m.alpha[v[1]], m.alpha[v[2]]) / 255;
      let rgb = tint, cover = va, glow = false;
      if (img) {
        const all = [0, 0, 0], dark = [0, 0, 0], bright = [0, 0, 0]; let aSum = 0, nDark = 0, nBright = 0;
        for (const w of SAMPLES) {
          let u = m.uv[v[0] * 2] * w[0] + m.uv[v[1] * 2] * w[1] + m.uv[v[2] * 2] * w[2], q = m.uv[v[0] * 2 + 1] * w[0] + m.uv[v[1] * 2 + 1] * w[1] + m.uv[v[2] * 2 + 1] * w[2];
          u -= Math.floor(u); q -= Math.floor(q);
          const o = (Math.min(img.height - 1, Math.floor(q * img.height)) * img.width + Math.min(img.width - 1, Math.floor(u * img.width))) * 4;
          const r = img.data[o] / 255, g = img.data[o + 1] / 255, b = img.data[o + 2] / 255, a = img.data[o + 3] / 255, lum = (r + g + b) / 3;
          aSum += a; all[0] += r; all[1] += g; all[2] += b;
          if (lum > 0.3 && lum > st.lum * 2.4) { nBright++; bright[0] += r; bright[1] += g; bright[2] += b; } else { nDark++; dark[0] += r; dark[1] += g; dark[2] += b; }
        }
        if (seeThrough) cover = va * aSum / SAMPLES.length;
        const lined = opts.glow !== false && st.lum < 0.3;                      // a dark texture with bright lines painted in
        let tex = all.map((c) => c / SAMPLES.length);
        if (lined && nBright >= SAMPLES.length * (opts.lineShare || 0.3)) { glow = true; rgb = bright.map((c) => c / nBright); }
        else { if (lined && nDark) tex = dark.map((c) => c / nDark); rgb = [tex[0] * tint[0], tex[1] * tint[1], tex[2] * tint[2]]; }
      }
      if (t) rgb = toneRgb(rgb, t, glow ? (t.lineGain === undefined ? 1 : t.lineGain) : (t.gain === undefined ? 1 : t.gain));
      out.push({ v, mesh: k, material: mesh.material, rgb, colour: rgbToHsl16(rgb[0], rgb[1], rgb[2]), cover, glow, mode });
    }
  });
  return out;
}
/** One line per mesh of an RS3 model: what it is drawn with and how it would be treated. For looking before porting. */
function describeMeshes(rs3, m, opts) {
  const faces = shadeFaces(rs3, m, opts);
  return m.meshes.map((mesh, k) => {
    const mine = faces.filter((f) => f.mesh === k), info = rs3.materialInfo(mesh.material), img = rs3.diffuse(mesh.material), st = img ? textureStats(img) : null;
    const box = [[1e9, 1e9, 1e9], [-1e9, -1e9, -1e9]]; for (const i of mesh.tris) for (let c = 0; c < 3; c++) { const q = m.pos[i * 3 + c] / 4 * (c === 1 ? -1 : 1); box[0][c] = Math.min(box[0][c], q); box[1][c] = Math.max(box[1][c], q); }
    const mean = mine.length ? [0, 1, 2].map((c) => Math.round(mine.reduce((a, f) => a + f.rgb[c], 0) / mine.length * 255)) : null;
    return { mesh: k, material: mesh.material, texture: img ? img.id : null, triangles: mesh.tris.length / 3, hidden: mesh.hidden, materialSays: info ? info.alpha : 'no material', glossy: info ? info.glossy : false,
      textureAlpha: st ? +st.alpha.toFixed(2) : null, treatedAs: mine.length ? mine[0].mode : (mesh.hidden ? 'hidden' : 'markers only'), drawn: mine.filter((f) => f.cover >= 0.5).length, leftOut: mine.filter((f) => f.cover < 0.5).length,
      lineFaces: mine.filter((f) => f.glow).length, colour: mean ? '#' + mean.map((c) => c.toString(16).padStart(2, '0')).join('') : null, from: box[0].map(Math.round), to: box[1].map(Math.round) };
  });
}
/** Where the RS3 model's hidden marker triangles sit, in game space: joint pivots to keep. [{ pos:[x,y,z], label }] */
function markerAnchors(m) {
  const seen = new Set(), out = [];
  for (const i of findMarkers(m).verts) {
    const pos = [rint(m.pos[i * 3] / 4), rint(-m.pos[i * 3 + 1] / 4), rint(m.pos[i * 3 + 2] / 4)], k = pos.join(',') + '|' + m.label[i];
    if (!seen.has(k)) { seen.add(k); out.push({ pos, label: m.label[i] }); }
  }
  return out;
}
module.exports = { shadeFaces, markerAnchors, textureStats, describeMeshes, toneRgb };
