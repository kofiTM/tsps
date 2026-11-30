'use strict';
// Builds a worn (equipped) model from an RS3 model so that it animates correctly on the OSRS player.
//   labels : RS3's own classic labels where the OSRS skeleton moves them the right way, otherwise the body table, the
//            vertex's strongest RS3 bone, or the nearest placed vertex along the mesh (stretch.js mapLabels)
//   pivots : RS3 models carry tiny hidden "marker" triangles for their joint pivots; they are kept (the old converter
//            dropped them, which left the shoulder and waist pivots empty in game)
//   check  : the result is played on the real in-game player and anything still stretching becomes rigid plates
const Model = require('./model');
const { convert } = require('./convert');
const S = require('./stretch');
const Player = require('./player');

function fitMesh(mesh, fit) {
  if (!fit) return mesh;
  const s = fit.scale === undefined ? 1 : fit.scale, t = fit.offset || [0, 0, 0];
  if (s !== 1 || t[0] || t[1] || t[2]) Model.transform(mesh, { scale: s, translate: t });
  return mesh;
}
const fitPoint = (p, fit) => { if (!fit) return p; const s = fit.scale === undefined ? 1 : fit.scale, t = fit.offset || [0, 0, 0]; return [Math.round(p[0] * s + t[0]), Math.round(p[1] * s + t[1]), Math.round(p[2] * s + t[2])]; };

/**
 * opt: { model (RS3 model id), female, refDef (OSRS item it plays as), maxTris, tint, recolor, retexture, materialColours, fit:{scale,offset},
 *        threshold, pivots: 'auto' | 'source' | 'reference', plates: true|false, wear: other worn items,
 *        labelMap: { rs3 label: game label } (forces where a label goes), wholeColours: [colour] (never cut into plates),
 *        waist: 'auto' | true | false | units (see waistRing), arms: 'game' | 'rs3' (see gameArms), stretchOnPurpose (skin-tight clothing: nothing is a fault for stretching) }
 */
// The human skeleton's arm joints: shoulder pivot label, elbow pivot label, and the chest "pauldron" label on that side.
const ARMS = [{ shoulder: 21, elbow: 17, upper: [18, 20, 21, 17], pad: 60 }, { shoulder: 25, elbow: 23, upper: [24, 26, 25, 23], pad: 59 }];
const TORSO = 8;
/**
 * Shoulder pads. RS3 hangs a whole pauldron on the upper-arm bone; under OSRS attack animations (arms go right up)
 * that flips the pauldron over the head. 'chest' moves everything above the middle of the upper arm onto the chest
 * pauldron labels (59 / 60) so it stays put, as OSRS platebodies do; 'arm' leaves RS3's choice; 'auto' picks 'chest'
 * when the piece really has big pauldrons.
 */
function shoulderPads(src, labels, valid, mode) {
  const info = { mode, applied: false, moved: 0, big: 0 };
  if (mode === 'arm') return info;
  const y = (i) => -src.pos[i * 3 + 1] / 4, x = (i) => src.pos[i * 3] / 4;
  const plan = [];
  for (const arm of ARMS) {
    const mean = (label) => { let s = 0, sx = 0, n = 0; for (let i = 0; i < src.vc; i++) if (labels[i] === label) { s += y(i); sx += x(i); n++; } return n ? { y: s / n, x: sx / n } : null; };
    const sh = mean(arm.shoulder), el = mean(arm.elbow);
    if (!sh || !el) continue;
    const cut = (sh.y + el.y) / 2, upper = new Set(arm.upper), verts = [];
    for (let i = 0; i < src.vc; i++) if (upper.has(labels[i]) && labels[i] !== arm.shoulder && labels[i] !== arm.elbow && y(i) < cut) { verts.push(i); if (y(i) < sh.y - 10 || Math.abs(x(i)) > Math.abs(sh.x) + 18) info.big++; }
    plan.push({ arm, verts });
  }
  if (mode === 'auto' && info.big < 30) return info;
  for (const { arm, verts } of plan) { const to = valid.has(arm.pad) ? arm.pad : TORSO; for (const i of verts) { labels[i] = to; info.moved++; } }
  info.applied = info.moved > 0;
  return info;
}
const WAIST = 30, WAIST_PIVOT = 29;
/**
 * The top edge of trousers follows the torso. The game's own leg models end in a waist ring (labels 30 and 29) that
 * turns with the torso, so when the body bows or twists, the cloth stretches between the waist and the hips. An RS3
 * leg model is one rigid pelvis (41) right up to its top edge: the torso then lifts off it at the back and leaves a
 * hole you can see through (worst with a bare midriff). 'auto' (the default): when the reference has a waist ring and
 * nothing on the RS3 model moves with it, the top of the model, as deep as the reference's own ring, gets label 30.
 * mode: 'auto' | true | false, or a number = how many units deep.
 */
function waistRing(osrs, src, labels, valid, refDef, female, mode) {
  const info = { mode: mode === undefined ? 'auto' : mode, applied: false, moved: 0 };
  if (mode === false || mode === 'off' || !valid.has(WAIST)) return info;
  const groups = S.skeletonGroups(osrs), cls = groups.classOf.get(WAIST);
  const shown = new Set(); for (const mesh of src.meshes) if (!mesh.hidden && mesh.material >= 0) for (const i of mesh.tris) shown.add(i);
  for (const i of shown) if (groups.classOf.get(labels[i]) === cls) { info.reason = 'the model already has points that move with the waist'; if (mode !== true && typeof mode !== 'number') return info; break; }
  // how deep the reference's ring is: from its top row to its pivot row
  let top = Infinity, bottom = -Infinity;
  const meshes = Player.wornMeshes(osrs, refDef, female), kits = osrs.defaultKits(female);
  for (const part of Player.hiddenParts([refDef])) if (kits[part]) for (const id of kits[part].models) meshes.push(osrs.mesh(id));
  for (const m of meshes) if (m && m.vskin) for (let v = 0; v < m.nv; v++) if (m.vskin[v] === WAIST || m.vskin[v] === WAIST_PIVOT) { if (m.vy[v] < top) top = m.vy[v]; if (m.vy[v] > bottom) bottom = m.vy[v]; }
  const depth = typeof mode === 'number' ? mode : Math.max(2, Math.min(8, isFinite(top) ? bottom - top : 4));
  let modelTop = -Infinity; for (const i of shown) { const h = src.pos[i * 3 + 1] / 4; if (h > modelTop) modelTop = h; }
  for (const i of shown) if (src.pos[i * 3 + 1] / 4 >= modelTop - depth - 0.01 && labels[i] !== WAIST) { labels[i] = WAIST; if (labels.how) labels.how[i] = 8; info.moved++; }
  info.applied = info.moved > 0; info.depth = depth; info.from = Math.round(modelTop - depth); info.to = Math.round(modelTop);
  return info;
}
/**
 * Cuffs. An RS3 body's forearm ends wider than the game's hand begins, and a little to one side of it (the game's
 * female wrist is 5 units across at x 21 to 26; RS3's bare forearm ends 16 across, centred on 28), and its shin ends
 * level with the top of the foot, three units to the side. So the hand hangs off the edge of a flat-ended arm and
 * the boot sits beside the leg: they look unattached (Kofi's black bikini in the game, 29 Nov 2026). The game's own arms and legs say where a limb must end. For each side, the end of the limb
 * (its lowest ring) is moved onto the end of the game's own limb and widened or narrowed to its size, and the rest of
 * the forearm or shin follows by how far down it is (the target is the top of the game's own hands and feet, two
 * units in; the game's arms and legs only say which bone labels a forearm and a shin carry), so the elbow and the knee stay where they were.
 * mode: 'auto' (the default) | false. Only limbs the item replaces are touched (a top: arms; bottoms: legs).
 */
function cuffs(osrs, mesh, refDef, female, mode) {
  const info = { mode: mode === undefined ? 'auto' : mode, applied: false, limbs: [] };
  if (mode === false || mode === 'off' || !mesh.vskin || !refDef) return info;
  const kits = osrs.defaultKits(female), hidden = Player.hiddenParts([refDef]);
  // only points a triangle uses: an RS3 model also carries loose marker points, which sit past the end of a limb
  const drawn = (m) => { const u = new Uint8Array(m.nv); for (let f = 0; f < m.nf; f++) { u[m.fa[f]] = 1; u[m.fb[f]] = 1; u[m.fc[f]] = 1; } return u; }, used = drawn(mesh);
  for (const part of [3, 5]) {   // arms, legs
    if (!hidden.has(part) || !kits[part]) continue;
    const ref = Model.merge(kits[part].models.map((id) => osrs.mesh(id)).filter(Boolean));
    if (!ref || !ref.vskin) continue;
    // where the limb must end: the top of the game's own hands or feet, which the item does not replace
    const next = kits[part + 1] && !hidden.has(part + 1) ? Model.merge(kits[part + 1].models.map((id) => osrs.mesh(id)).filter(Boolean)) : null;
    if (!next) continue;
    for (const side of [-1, 1]) {
      const rv = []; for (let v = 0; v < ref.nv; v++) if (Math.sign(ref.vx[v]) === side) rv.push(v);
      if (rv.length < 6) continue;
      let rTop = Infinity, rEnd = -Infinity; for (const v of rv) { if (ref.vy[v] < rTop) rTop = ref.vy[v]; if (ref.vy[v] > rEnd) rEnd = ref.vy[v]; }
      const half = (rTop + rEnd) / 2, lower = new Set(); for (const v of rv) if (ref.vy[v] > half) lower.add(ref.vskin[v]);   // the labels of the game's forearm or shin
      const ring = (m, list, end, up, deep) => { const r = list.filter((v) => (up ? m.vy[v] <= end + 3 : m.vy[v] >= end - (deep || 5))); let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (const v of r) { x0 = Math.min(x0, m.vx[v]); x1 = Math.max(x1, m.vx[v]); z0 = Math.min(z0, m.vz[v]); z1 = Math.max(z1, m.vz[v]); }
        return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, hx: (x1 - x0) / 2, hz: (z1 - z0) / 2, n: r.length }; };   // the middle of the ring and half its size each way
      const mine = []; for (let v = 0; v < mesh.nv; v++) if (used[v] && Math.sign(mesh.vx[v]) === side && lower.has(mesh.vskin[v])) mine.push(v);
      if (mine.length < 6) continue;
      let top = Infinity, end = -Infinity; for (const v of mine) { if (mesh.vy[v] < top) top = mesh.vy[v]; if (mesh.vy[v] > end) end = mesh.vy[v]; }
      const nu = drawn(next), nv = []; for (let v = 0; v < next.nv; v++) if (nu[v] && Math.sign(next.vx[v]) === side) nv.push(v);
      if (nv.length < 3) continue;
      let nTop = Infinity; for (const v of nv) if (next.vy[v] < nTop) nTop = next.vy[v];
      // Where the limb meets the hand or foot: at the top of it when the limb reaches past that (an RS3 forearm runs 7
      // units down inside the game's wrist cuff), else at the limb's own end. THERE it must be the cuff's size and on
      // its middle; what lies below that is inside the cuff and is kept there. Fitted at its end instead, the forearm
      // was still its full width where it passed the cuff's top and stood out beside it (Kofi's screenshots, 15:36).
      const a = ring(next, nv, nTop, true), meet = Math.min(end, nTop + 1), dy = Math.max(0, nTop + 3 - end), len = meet - top;
      let at = mine.filter((v) => mesh.vy[v] >= meet - 4 && mesh.vy[v] <= meet + 2); if (at.length < 3) at = mine.filter((v) => mesh.vy[v] >= end - 5);
      const b = (() => { let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (const v of at) { x0 = Math.min(x0, mesh.vx[v]); x1 = Math.max(x1, mesh.vx[v]); z0 = Math.min(z0, mesh.vz[v]); z1 = Math.max(z1, mesh.vz[v]); } return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, hx: (x1 - x0) / 2, hz: (z1 - z0) / 2 }; })();
      const dx = a.x - b.x, dz = a.z - b.z;
      // side to side and front to back are fitted each on its own, a touch inside the cuff
      const fitTo = (want, have) => (have > 0.5 ? Math.max(0.3, Math.min(1.5, 0.88 * want / have)) : 1), kx = fitTo(a.hx, b.hx), kz = fitTo(a.hz, b.hz);
      const gap = Math.hypot(dx, dy, dz), widen = (kx + kz) / 2;
      if (len < 4 || gap > 40 || (gap < 1.5 && Math.abs(kx - 1) < 0.08 && Math.abs(kz - 1) < 0.08)) continue;   // nothing to close, or not a limb this can be sure of
      for (const v of mine) { const w = Math.max(0, Math.min(1, (mesh.vy[v] - top) / len)), n = Math.pow(w, 2), t = Math.pow(w, 1.5), inside = mesh.vy[v] > meet;
        // it narrows late, as a wrist does (narrowed evenly from the elbow it came to a spike), and moves over a little sooner
        let x = b.x + (mesh.vx[v] - b.x) * (1 + (kx - 1) * n) + dx * t, z = b.z + (mesh.vz[v] - b.z) * (1 + (kz - 1) * n) + dz * t;
        if (inside) { x = a.x + (x - a.x) * 0.5; z = a.z + (z - a.z) * 0.5; }   // the part inside the cuff runs straight down its middle
        mesh.vx[v] = Math.round(x); mesh.vz[v] = Math.round(z); mesh.vy[v] = Math.round(mesh.vy[v] + dy * Math.max(0, Math.min(1, (mesh.vy[v] - top) / Math.max(1, end - top)))); }
      info.limbs.push({ limb: part === 3 ? 'arm' : 'leg', side: side < 0 ? 'x-' : 'x+', points: mine.length, lengthened: Math.round(dy), moved: [Math.round(dx), Math.round(dz)], widened: +widen.toFixed(2), fit: [+kx.toFixed(2), +kz.toFixed(2)] });
    }
  }
  info.applied = info.limbs.length > 0;
  return info;
}
/**
 * The game's own arms. An RS3 body's arms are modelled bent at the elbow and wrist, and the game's animations are made
 * for the game's straighter arm, so a bare RS3 arm looks crooked on the player and its wrist kinks (Kofi's bikini in
 * the game, 29 Nov 2026). arms: 'game' takes the RS3 arms off the piece and puts the game's own arm model for that sex
 * in their place, all in the wearer's skin colour: the same points and bone labels as an unclothed player's arm, so it
 * moves and meets the hand exactly as the game's does. The arm used is the game's barest arm style (Bare arms). Faces are emptied, not removed, so painted face lists still fit.
 * mode: 'game' | 'rs3' (the default: RS3's arms are kept).
 */
const SKIN = 4550;
function gameArms(osrs, mesh, refDef, female, mode) {
  const info = { mode: mode || 'rs3', applied: false, emptied: 0, added: 0 };
  if (mode !== 'game' || !mesh.vskin || !refDef) return { info, mesh };
  const kits = osrs.defaultKits(female), hidden = Player.hiddenParts([refDef]);
  if (!hidden.has(3) || !kits[3]) { info.reason = 'the piece does not replace the arms'; return { info, mesh }; }
  // which of the game's arm styles: the barest one (the one with most skin showing: "Bare arms"), since a sleeve
  // painted skin colour still has a sleeve's shape
  let arm = null, best = -1;
  for (const [id, k] of [...osrs.idks().entries()].sort((x, y) => x[0] - y[0])) {
    if (k.error || !k.selectable || k.bodyPart !== (female ? 10 : 3)) continue;
    const m = Model.merge(k.models.map((x) => osrs.mesh(x)).filter(Boolean)); if (!m || !m.vskin || !m.nf) continue;
    let skin = 0; for (let f = 0; f < m.nf; f++) if (m.col[f] === SKIN) skin++;
    if (skin / m.nf > best) { best = skin / m.nf; arm = m; info.kit = id; }
  }
  if (!arm) { info.reason = 'the game has no arm model with bone labels'; return { info, mesh }; }
  const armLabels = new Set(arm.vskin), isArm = (v) => armLabels.has(mesh.vskin[v]);
  let home = -1; for (let f = 0; f < mesh.nf && home < 0; f++) for (const v of [mesh.fa[f], mesh.fb[f], mesh.fc[f]]) if (!isArm(v)) { home = v; break; }
  if (home < 0) { info.reason = 'the piece is only arms'; return { info, mesh }; }
  // The game's arm starts lower than the RS3 body's shoulder (the RS3 arm it replaces reaches higher), so left where
  // it is the arm hangs below the shoulder (Kofi, 16:34: "lift the arms up a little as a whole"). Each side is raised
  // by the difference at its top; the lift fades to nothing at the wrist, so the hand stays joined.
  { const drawnNow = new Uint8Array(mesh.nv); for (let f = 0; f < mesh.nf; f++) { drawnNow[mesh.fa[f]] = drawnNow[mesh.fb[f]] = drawnNow[mesh.fc[f]] = 1; }
    info.lift = [];
    for (const side of [-1, 1]) {
      let rsTop = Infinity; for (let v = 0; v < mesh.nv; v++) if (drawnNow[v] && isArm(v) && Math.sign(mesh.vx[v]) === side && mesh.vy[v] < rsTop) rsTop = mesh.vy[v];
      let top = Infinity, end = -Infinity; for (let v = 0; v < arm.nv; v++) if (Math.sign(arm.vx[v]) === side) { if (arm.vy[v] < top) top = arm.vy[v]; if (arm.vy[v] > end) end = arm.vy[v]; }
      const lift = isFinite(rsTop) && isFinite(top) ? Math.max(0, Math.min(14, top - rsTop)) : 0; info.lift.push(lift);
      if (lift > 0 && end > top) for (let v = 0; v < arm.nv; v++) if (Math.sign(arm.vx[v]) === side) arm.vy[v] = Math.round(arm.vy[v] - lift * (1 - (arm.vy[v] - top) / (end - top)));
    } }
  const used = new Uint8Array(mesh.nv);
  for (let f = 0; f < mesh.nf; f++) {
    if (isArm(mesh.fa[f]) && isArm(mesh.fb[f]) && isArm(mesh.fc[f])) { mesh.fa[f] = mesh.fb[f] = mesh.fc[f] = home; info.emptied++; }
    used[mesh.fa[f]] = used[mesh.fb[f]] = used[mesh.fc[f]] = 1;
  }
  // points of the RS3 arm that nothing draws any more go too: left in, they would pull the arm's joints off the game's
  const keep = []; for (let v = 0; v < mesh.nv; v++) if (used[v] || !isArm(v)) keep.push(v);
  const to = new Int32Array(mesh.nv).fill(-1); keep.forEach((v, i) => { to[v] = i; });
  const nv = keep.length + arm.nv, nf = mesh.nf + arm.nf, out = Object.assign({}, mesh, { nv, nf });
  for (const k of ['vx', 'vy', 'vz', 'vskin']) { out[k] = new Int32Array(nv); keep.forEach((v, i) => { out[k][i] = mesh[k][v]; }); for (let v = 0; v < arm.nv; v++) out[k][keep.length + v] = arm[k][v]; }
  // The shoulder. Faces that join the chest to the RS3 arm are still there, and their arm points sit where the RS3
  // shoulder was: lower and further in than the top of the game's arm, which left a gap you could see through above
  // the arm (Kofi's screenshot, 16:15). Each of those points goes onto the nearest point of the game's arm and takes
  // its label, so the chest is sewn to the arm and stays sewn when the arm moves.
  info.sewn = 0;
  keep.forEach((v, i) => { if (!isArm(v)) return; let near = -1, d = Infinity;
    for (let a = 0; a < arm.nv; a++) { const e = (arm.vx[a] - mesh.vx[v]) ** 2 + (arm.vy[a] - mesh.vy[v]) ** 2 + (arm.vz[a] - mesh.vz[v]) ** 2; if (e < d) { d = e; near = a; } }
    if (near >= 0 && d < 30 * 30) { for (const k of ['vx', 'vy', 'vz', 'vskin']) out[k][i] = arm[k][near]; info.sewn++; } });
  if (mesh.bones) { out.bones = keep.map((v) => mesh.bones[v]).concat(Array.from({ length: arm.nv }, () => [])); out.weights = keep.map((v) => mesh.weights[v]).concat(Array.from({ length: arm.nv }, () => [])); }
  for (const k of ['fa', 'fb', 'fc']) { out[k] = new Int32Array(nf); for (let f = 0; f < mesh.nf; f++) out[k][f] = to[mesh[k][f]]; for (let f = 0; f < arm.nf; f++) out[k][mesh.nf + f] = keep.length + arm[k][f]; }
  out.col = new Uint16Array(nf); out.col.set(mesh.col); out.col.fill(SKIN, mesh.nf);
  const fill = { prio: mesh.priority || 0, rtype: 0, alpha: 0, ftex: -1, fskin: 0 };
  for (const k of ['prio', 'rtype', 'alpha', 'ftex', 'fskin']) if (mesh[k]) { out[k] = new mesh[k].constructor(nf); out[k].set(mesh[k]); out[k].fill(k === 'prio' && arm.prio ? 0 : fill[k], mesh.nf); if (k === 'prio' && arm.prio) for (let f = 0; f < arm.nf; f++) out[k][mesh.nf + f] = arm.prio[f]; }
  delete out.src;
  info.applied = true; info.added = arm.nf; info.pointsRemoved = mesh.nv - keep.length;
  return { info, mesh: out };
}
function buildWorn(osrs, rs3, rig, opt) {
  const src = rs3.model(opt.model);
  const valid = S.validLabels(osrs, opt.refDef, opt.female);
  const same = S.sameMotion(osrs, valid);
  const labels = S.mapLabels(src, valid, rig.info.pivotLabels, { same, map: opt.labelMap });
  const waist = waistRing(osrs, src, labels, valid, opt.refDef, opt.female, opt.waist);
  const labelMap = S.labelReport(src, labels, same);
  const pads = shoulderPads(src, labels, valid, opt.pads || 'auto');
  const c = convert(rs3, src, { labels, clusterByLabel: true, markers: true, maxTris: opt.maxTris, tint: opt.tint, recolor: opt.recolor, retexture: opt.retexture, keep: opt.keep, materialColours: opt.materialColours });
  const mesh = fitMesh(c.mesh, opt.fit);
  const cuff = cuffs(osrs, mesh, opt.refDef, opt.female, opt.cuffs);
  const markers = c.extra.helpers.filter((h) => rig.info.pivotLabels.has(h.rs3Label) && valid.has(h.rs3Label)).map((h) => ({ pos: fitPoint(h.pos, opt.fit), label: h.rs3Label }));
  const run = (useMarkers) => S.fix(osrs, rig, Model.clone(mesh), { female: opt.female, refDef: opt.refDef, threshold: opt.threshold, wear: opt.wear, plates: opt.plates, wholeColours: opt.wholeColours, wholeLabels: waist.applied ? [WAIST] : undefined, stretchOnPurpose: opt.stretchOnPurpose, extraAnchors: useMarkers ? markers : [] });
  const mode = opt.pivots || 'auto';
  let result, used;
  if (mode === 'source' || (mode === 'auto' && !markers.length)) { result = run(markers.length > 0); used = markers.length ? 'source' : 'reference'; }
  else if (mode === 'reference') { result = run(false); used = 'reference'; }
  else {
    const a = run(true), b = run(false);
    // fewer stretched faces wins; ties go to the smaller worst case
    const score = (r) => r.beyondLimit * 100000 + r.after.over * 10 + r.after.worst;
    if (score(a) <= score(b)) { result = a; used = 'source'; } else { result = b; used = 'reference'; }
    result.alternatives = { source: S.summary(a.after), reference: S.summary(b.after) };
  }
  const arms = gameArms(osrs, result.mesh, opt.refDef, opt.female, opt.arms);
  if (arms.info.applied) { const keepAnchors = result.mesh.anchors; result.mesh = arms.mesh; result.mesh.anchors = keepAnchors; }
  result.arms = arms.info;
  result.pivotSource = used; result.pads = pads; result.labelMap = labelMap; result.waist = waist; result.cuffs = cuff;
  for (const l of cuff.limbs) result.steps.unshift(`cuff: the ${l.limb} on side ${l.side} did not meet the game's own ${l.limb === 'arm' ? 'hand' : 'foot'}: its lower part (${l.points} points) was brought onto it (${l.lengthened} units longer, moved ${l.moved[0]} sideways and ${l.moved[1]} front to back, width x${l.fit[0]} side to side and x${l.fit[1]} front to back)`);
  if (arms.info.applied) result.steps.unshift(`arms: the RS3 arms (${arms.info.emptied} faces) were taken off and the game's own arms put in their place, in the wearer's skin colour`);
  if (waist.applied) result.steps.unshift(`waist: the top ${waist.depth} units of the model (${waist.moved} points, height ${waist.from} to ${waist.to}) now turn with the torso, as the game's own trousers do`);
  result.info = Object.assign({}, c.info, { vertices: result.mesh.nv, tris: result.mesh.nf, anchors: result.mesh.anchors || 0, sourceMarkers: markers.length,
    labels: Model.labelCounts(result.mesh).map((l) => l.label) });
  result.emitters = c.extra.emitterCount;
  return result;
}
module.exports = { buildWorn, fitMesh, fitPoint, waistRing, cuffs, gameArms };
