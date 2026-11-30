'use strict';
// RS3 creature -> OSRS-style NPC model that moves correctly with the creature's own (converted) animations.
//
// What "correctly" needs, and what earlier ports got wrong (docs/AGENT-GUIDE.md has the full story):
//   1. the model keeps RS3's own bone labels, so RS3's animations drive it
//   2. RS3's hidden pivot markers are kept as invisible anchor vertices, or joints turn around the feet
//   3. each joint's pivot (the average position of the vertices carrying its labels) is held where RS3 has it,
//      even though the low-poly model has far fewer vertices ("pivot lock")
//   4. colours are RS3's real look: texture x vertex colour; a surface is see-through only where its material says so;
//      bright lines in a dark texture keep their own colour; each material can be toned to match a reference picture
//   5. faces that would stretch between two bones become rigid plates
//   6. the result is made safe for the game client's own model build (clientsafe.js) and measured AS THE GAME BUILDS IT
const Model = require('./model');
const { convert } = require('./convert');
const { shadeFaces, markerAnchors } = require('./rs3shade');
const S = require('./stretch');
const CS = require('./clientsafe');
const { rint } = require('./rs3');

/** Adds hidden vertices so every joint label's average position is exactly the RS3 model's. */
function pivotLock(mesh, src, pivotLabels, taken) {
  const want = new Map();   // label -> RS3 centre (game space) and count
  for (let i = 0; i < src.vc; i++) { const l = src.label[i] === 0xffff ? 0 : src.label[i]; if (!pivotLabels.has(l)) continue; if (!want.has(l)) want.set(l, { x: 0, y: 0, z: 0, n: 0 }); const e = want.get(l); e.x += src.pos[i * 3] / 4; e.y += -src.pos[i * 3 + 1] / 4; e.z += src.pos[i * 3 + 2] / 4; e.n++; }
  const have = new Map(); for (let i = 0; i < mesh.nv; i++) { const l = mesh.vskin[i]; if (!want.has(l)) continue; if (!have.has(l)) have.set(l, { x: 0, y: 0, z: 0, n: 0 }); const e = have.get(l); e.x += mesh.vx[i]; e.y += mesh.vy[i]; e.z += mesh.vz[i]; e.n++; }
  const occupied = taken || new Set(); for (let i = 0; i < mesh.nv; i++) occupied.add(mesh.vx[i] + ',' + mesh.vy[i] + ',' + mesh.vz[i]);
  const anchors = []; let worst = 0;
  for (const [l, w] of want) {
    const h = have.get(l);
    if (!h) {   // nothing visible carries this label any more (its faces were effect layers), but joints still turn around it
      let p = [rint(w.x / w.n), rint(w.y / w.n), rint(w.z / w.n)], r = 1; while (occupied.has(p.join(',')) && r < 40) { p = [p[0], p[1] + 1, p[2]]; r++; }
      occupied.add(p.join(',')); anchors.push({ pos: p, label: l }); continue;
    }
    const c = [w.x / w.n, w.y / w.n, w.z / w.n], now = [h.x / h.n, h.y / h.n, h.z / h.n], off = Math.hypot(c[0] - now[0], c[1] - now[1], c[2] - now[2]);
    worst = Math.max(worst, off);
    if (off < 0.05) continue;
    // k helpers whose sum makes the total average the RS3 centre: place them symmetrically about the needed mean
    const k = Math.max(2, Math.min(8, Math.ceil(h.n / 6))), total = h.n + k, mean = [0, 1, 2].map((a) => (c[a] * total - [h.x, h.y, h.z][a]) / k);
    const spots = []; let sum = [0, 0, 0];
    for (let i = 0; i < k - 1; i++) { let p = mean.map(rint), r = 1; while (occupied.has(p.join(',')) && r < 40) { p = [rint(mean[0]) + ((i + r) % 3 === 0 ? r : 0), rint(mean[1]) + ((i + r) % 3 === 1 ? r : 0), rint(mean[2]) + ((i + r) % 3 === 2 ? r : 0)]; r++; } occupied.add(p.join(',')); spots.push(p); sum = sum.map((v, a) => v + p[a]); }
    let last = [0, 1, 2].map((a) => rint(mean[a] * k - sum[a])), r = 1; while (occupied.has(last.join(',')) && r < 40) { last = [last[0], last[1] + 1, last[2]]; r++; }
    occupied.add(last.join(',')); spots.push(last);
    for (const p of spots) anchors.push({ pos: p, label: l });
  }
  return { anchors, worstBefore: +worst.toFixed(2) };
}
/** The bones a face hangs from, as one key ("12+40"): the labels of its three corners, each once, in order. */
const bonesOf = (m, f) => [...new Set([m.fa[f], m.fb[f], m.fc[f]].map((v) => m.vskin[v]))].sort((a, b) => a - b).join('+');
/**
 * What RS3's OWN model does in these animations, every triangle of it, before anything is simplified: how many faces
 * stretch past the limit, and the most any face between each set of bones stretches. A wing membrane, a cloak or a
 * tail is MEANT to stretch between its bones, and RS3's model shows it: the Angel of Death's stretches 826 of its
 * 4,052 faces past 1.3x (up to 11x) as her wings fold. Turning those into rigid plates cuts a wing into strips.
 */
function rs3OwnStretch(src, faces, rig, limit) {
  const verts = [], vskin = [];
  for (let i = 0; i < src.vc; i++) { verts.push([rint(src.pos[i * 3] / 4), rint(-src.pos[i * 3 + 1] / 4), rint(src.pos[i * 3 + 2] / 4)]); vskin.push(src.label[i] === 0xffff ? 0 : src.label[i]); }
  const full = Model.fromArrays(verts, faces.map((f) => f.v), faces.map((f) => f.colour), { vskin });
  const t = S.measureModel(full, rig.frames, limit), byBones = new Map();
  for (let f = 0; f < full.nf; f++) { const k = bonesOf(full, f); if (t.perFace[f] > (byBones.get(k) || 1)) byBones.set(k, t.perFace[f]); }
  return { faces: full.nf, over: t.over, worst: t.worst, p95: t.p95, byBones };
}
/**
 * studio: the Studio. opt: { model: RS3 model id, seqs: [animation ids made for this creature], maxTris (3500),
 *   plateLimit (1.5), glow, lineShare, tone: { <material id> | all: { gain, sat, lineGain, gamma, max } },
 *   alpha: { <material id>: 'opaque' | 'blend' } to overrule a material, pin: [material ids kept triangle for triangle],
 *   recolour: [[from, to]] RS3's own recolour pairs for this NPC ("rs3 npc <id>" prints them),
 *   labelMap: Map of RS3 bone label -> game label, when the RS3 labels go above 255,
 *   plates: true (default: every face that stretches past plateLimit becomes a rigid plate; right for rock and armour),
 *           'auto' (only faces that RS3's own model keeps rigid between the same bones: wings, cloaks and tails are
 *           left to stretch as RS3 has them), or false (none) }
 * returns { mesh, bytes, rig, report }
 */
function buildNpcFromRs3(studio, opt) {
  const rs3 = studio.rs3, osrs = studio.osrs, src = rs3.model(opt.model), steps = [];
  // bone labels above 255 cannot be carried by a game model: the recipe renumbers them, the same way in its skeleton rows
  // RS3's own recolour for this NPC (its definition's code 40: the same model in other colours, as the Blightbound
  // lasher is the Vinecrawler's shape). It swaps the model's own point colours, before texture and tone.
  if (opt.recolour && opt.recolour.length) { const swap = new Map(opt.recolour); let n = 0; for (let i = 0; i < src.vc; i++) if (swap.has(src.colour[i])) { src.colour[i] = swap.get(src.colour[i]); n++; } steps.push(n ? `RS3's recolour for this NPC: ${n} points took their other colour (${opt.recolour.map(([a, b]) => a + ' -> ' + b).join(', ')})` : `RS3's recolour ${opt.recolour.map(([a, b]) => a + ' -> ' + b).join(', ')} matched no point of this model: nothing changed`); }
  if (opt.labelMap) { for (let i = 0; i < src.vc; i++) { const l = src.label[i] === 0xffff ? 0 : src.label[i]; src.label[i] = opt.labelMap.has(l) ? opt.labelMap.get(l) : 0; } steps.push(`bone labels renumbered into 0 to 255 (${opt.labelMap.size} labels; the skeleton rows use the same numbers)`); }
  const shaded = shadeFaces(rs3, src, { glow: opt.glow, lineShare: opt.lineShare, tone: opt.tone, alpha: opt.alpha });
  const solid = shaded.filter((f) => f.cover >= 0.5);
  const left = shaded.length - solid.length;
  if (left) { const by = new Map(); for (const f of shaded) if (f.cover < 0.5) by.set(f.material, (by.get(f.material) || 0) + 1);
    steps.push(`left out ${left} see-through faces, only on materials that say they are see-through (${[...by].map(([m, n]) => `material ${m}: ${n}`).join(', ')})`); }
  const glow = solid.filter((f) => f.glow).length; if (glow) steps.push(`${glow} faces took the colour of a bright line painted into a dark texture`);
  const pinMeshes = new Set(); if (opt.pin && opt.pin.length) src.meshes.forEach((mesh, k) => { if (opt.pin.includes(mesh.material)) pinMeshes.add(k); });
  if (pinMeshes.size) steps.push(`kept materials ${opt.pin.join(', ')} triangle for triangle (${solid.filter((f) => pinMeshes.has(f.mesh)).length} faces); only the rest was simplified`);
  const faceData = { faces: solid.map((f) => f.v), cols: solid.map((f) => f.colour), alphas: solid.map(() => 0), meshOf: solid.map((f) => f.mesh) };
  const c = convert(rs3, src, { faceData, rawLabels: true, clusterByLabel: true, markers: true, maxTris: opt.maxTris || 3500, pinMeshes });
  let mesh = c.mesh;
  steps.push(`${c.info.rs3Tris} RS3 triangles -> ${mesh.nf} (${mesh.nv} points), every RS3 bone label kept`);
  const rig = new S.Rig(osrs, opt.seqs, { anyBase: true });
  // pivots: RS3's markers, then the pivot lock
  const anchors = markerAnchors(src).filter((a) => rig.info.pivotLabels.has(a.label));
  if (anchors.length) { mesh = S.addAnchors(mesh, anchors); steps.push(`kept ${anchors.length} hidden pivot-marker points for ${new Set(anchors.map((a) => a.label)).size} joints`); }
  const lock = pivotLock(mesh, src, rig.info.pivotLabels);
  if (lock.anchors.length) { mesh = S.addAnchors(mesh, lock.anchors); steps.push(`pivot lock: ${lock.anchors.length} hidden points hold ${new Set(lock.anchors.map((a) => a.label)).size} joint pivots exactly where RS3 has them (they were up to ${lock.worstBefore} units off after simplifying)`); }
  // stretch: measured as the game builds the model
  const limit = opt.plateLimit || 1.5, test = (m) => S.measureModel(Model.merge([Model.clone(m)]), rig.frames, limit);
  // (plates need per-face numbers for the file's own faces: the game keeps face order, so the numbers line up)
  let safe = CS.fix(mesh, {}).mesh, t = test(safe); const before = { worst: t.worst, over: t.over, grows6: t.growth.filter((g) => g > 6).length };
  // RS3's own model in the same animations: a face RS3 itself stretches between the same bones is meant to stretch
  const own = rs3OwnStretch(src, solid, rig, limit), mode = opt.plates === undefined ? true : opt.plates, warnings = [];
  const asRs3 = (m, per) => { let n = 0; for (let f = 0; f < Math.min(m.nf, per.length); f++) if (per[f] > limit && (own.byBones.get(bonesOf(m, f)) || 1) >= limit) n++; return n; };
  const meant = asRs3(mesh, t.perFace);
  // said only while the recipe has not chosen: with "plates" written down, someone has looked at both and decided
  if (opt.plates === undefined && meant >= 20 && meant >= before.over * 0.5) warnings.push(`${meant} of the ${before.over} faces that stretch past ${limit}x stretch in RS3's own model too, between the same bones (RS3's model stretches ${own.over} of its ${own.faces} faces, up to ${own.worst}x). On a wing, a cloak or a tail that stretch IS the animation, and rigid plates cut the surface into strips that come apart (the Angel of Death); between plates of rock or armour, rigid plates are right (Vorago). Draw it both ways, "plates": "auto" and "plates": true, keep the one that looks like the creature, and write the choice into the recipe`);
  if (mode === 'auto' && meant) steps.push(`${meant} faces stretch past ${limit}x, as they do in RS3's own model between the same bones (${own.over} of its ${own.faces} faces, up to ${own.worst}x: a wing, cloak or tail). Left to stretch as RS3 has them`);
  for (let pass = 0; pass < 3 && t.over > 0 && mode !== false; pass++) {
    let per = Array.from(t.perFace).slice(0, mesh.nf);
    if (mode === 'auto') per = per.map((r, f) => (r > limit && (own.byBones.get(bonesOf(mesh, f)) || 1) >= limit ? 1 : r));
    if (!per.some((r) => r > limit)) break;
    const next = S.plates(mesh, per, limit, rig);
    if (!next.platesMade) break;
    steps.push(`turned ${next.platesMade} triangles that stretched past ${limit}x between two bones into rigid plates${mode === 'auto' ? ' (RS3\'s own model keeps these rigid)' : ''}`);
    mesh = next; safe = CS.fix(mesh, {}).mesh; t = test(safe);
  }
  const fixed = CS.fix(mesh, { pivotGroups: rig.info.pivotGroups });
  for (const s of fixed.steps) steps.push(s);
  const final = test(fixed.mesh), bytes = Buffer.from(Model.encode(fixed.mesh)), finalMeant = asRs3(fixed.mesh, final.perFace);
  return { mesh: fixed.mesh, bytes, rig, report: { steps, warnings, triangles: fixed.mesh.nf, points: fixed.mesh.nv, bytes: bytes.length, animations: rig.seqs, frames: rig.frames.length,
    rs3Own: { faces: own.faces, facesOverLimit: own.over, worstStretch: own.worst, typical95: own.p95, read: 'RS3\'s own model, every triangle, in the same animations. Stretch here is the creature as its makers animated it' },
    beforePlates: before, inGame: { worstStretch: final.worst, typical95: final.p95, facesOverLimit: final.over, overLimitAsInRs3: finalMeant, overLimitNotInRs3: final.over - finalMeant, facesGrowingOver6Units: final.growth.filter((g) => g > 6).length, largestGrowthUnits: final.maxGrowth, pivotsWithNoVertices: final.originFallbacks },
    gameJoins: CS.check(fixed.mesh).clashes.length, unused: CS.check(fixed.mesh).unused.length } };
}
/**
 * A creature RS3 gives no animation at all: its model as it stands, in RS3's real colours, with no bone labels, so
 * nothing in the game can move a part of it by accident. Built the way a static prop is (lib/bossport.js buildProp),
 * but it keeps its place on the ground and takes RS3's own recolour for the NPC.
 * opt: { model: RS3 model id or a list of them, maxTris, tone, alpha, glow, lineShare, recolour: [[from, to]] }
 * returns { mesh, bytes, report }
 */
function buildStillFromRs3(studio, opt) {
  const rs3 = studio.rs3, src = rs3.model(opt.model), steps = [];
  if (opt.recolour && opt.recolour.length) { const swap = new Map(opt.recolour); let n = 0; for (let i = 0; i < src.vc; i++) if (swap.has(src.colour[i])) { src.colour[i] = swap.get(src.colour[i]); n++; } steps.push(n ? `RS3's recolour for this NPC: ${n} points took their other colour (${opt.recolour.map(([a, b]) => a + ' -> ' + b).join(', ')})` : `RS3's recolour ${opt.recolour.map(([a, b]) => a + ' -> ' + b).join(', ')} matched no point of this model: nothing changed`); }
  const shaded = shadeFaces(rs3, src, { glow: opt.glow, lineShare: opt.lineShare, tone: opt.tone, alpha: opt.alpha });
  const solid = shaded.filter((f) => f.cover >= 0.5), left = shaded.length - solid.length;
  if (left) { const by = new Map(); for (const f of shaded) if (f.cover < 0.5) by.set(f.material, (by.get(f.material) || 0) + 1);
    steps.push(`left out ${left} see-through faces, only on materials that say they are see-through (${[...by].map(([m, n]) => `material ${m}: ${n}`).join(', ')})`); }
  if (!solid.length) throw new Error('nothing of this model is drawn: every face of it is see-through or hidden');
  const faceData = { faces: solid.map((f) => f.v), cols: solid.map((f) => f.colour), alphas: solid.map(() => 0), meshOf: solid.map((f) => f.mesh) };
  const c = convert(rs3, src, { faceData, label: 0, maxTris: opt.maxTris || 3500, markers: true }), mesh = c.mesh;
  mesh.vskin = null;
  steps.push(`${c.info.rs3Tris} RS3 triangles -> ${mesh.nf} (${mesh.nv} points). It carries no bone labels: RS3 gives it no animation, so nothing may move a part of it`);
  const bytes = Buffer.from(Model.encode(mesh));
  return { mesh, bytes, report: { steps, warnings: [], triangles: mesh.nf, points: mesh.nv, bytes: bytes.length, animations: [], frames: 0, still: true } };
}
module.exports = { buildNpcFromRs3, buildStillFromRs3, pivotLock, rs3OwnStretch, bonesOf };
