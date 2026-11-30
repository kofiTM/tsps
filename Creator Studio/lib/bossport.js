'use strict';
// A whole RS3 boss port (or repair) as one recipe: its model, its animations straight from the RS3 cache, the models
// of its projectiles, and the small edits its server script needs. Everything is planned first and written together
// by Porter.writeSet: one backup folder, one server restart, one undo key.
//
// A recipe is a JSON file (see recipes/vorago.json for a full, commented one):
// {
//   "name": "vorago",
//   "npc": 17015,                                   game NPC id (only used to find its animations and report on it)
//   "animations": {
//     "skeleton": 3855,                             RS3 frame base
//     "baseRow": 65000,                             the custom skeleton row in custom-seqs.json (made if missing)
//     "template": 7018, "step": 2,                  defaults for "port"
//     "port":   [ { "rs3": 20371, "id": 60255, "name": "...", "template": 7018, "step": 2 } ],
//     "rename": { "60203": "new name" }
//   },
//   "model": { "rs3": 86771, "file": "vorago/osrs.dat", "tris": 4600, "limit": 1.3, "pin": [844], "tone": { "3544": { "gain": 3 } }, "alpha": {} },
//   "props": [ { "rs3": 86780, "file": "vorago/blue-bomb.dat", "tris": 400, "tone": {...}, "recolour": [[from, to]], "scale": 1,
//                "orb": { "radius": 60, "shell": [225, 40, 30], "shellSeeThrough": 120, "core": [255, 210, 200], "coreRadius": 30 } } ],
//              "orb" wraps the model in a see-through glowing ball. RS3 draws a bomb's glow with particles, which the game
//              cannot put on a projectile; the ball stands in for it and the real RS3 geometry sits inside.
//   "edits": [ { "file": "plugins/bosses/Vorago.plugin.js", "replace": [ ["exact old text", "new text"] ] } ],
//   "create": { "npc": { ... } }  or  { "npcs": [ { ... }, ... ] }     new NPCs (see "creatures that are not in the game yet" below)
// }
// "model": { ..., "still": true } is a creature RS3 gives no animation at all (no "animations" section): its model as
// it stands, with no bone labels. The RS3 NPCs tab writes these (lib/rs3boss.js).
// "model.rs3" may be a list: RS3 builds a creature from every model its NPC definition names, and one of them may be
// nothing but the hidden triangles its joints turn about (Solak: [37467, 37442]). Read the definition first:
// `node cli.js rs3 npc <id>`.
// The rotation unit of converted animations is 1/4096 turn with rotationDivisor 16 (lib/rs3anim.js explains why).
const fs = require('fs');
const path = require('path');
const Model = require('./model');
const { convert } = require('./convert');
const { shadeFaces, describeMeshes } = require('./rs3shade');
const { Rs3Anims, ROTATION_DIVISOR, MOVE_UNITS, rescaleMoves } = require('./rs3anim');
const { buildNpcFromRs3, buildStillFromRs3 } = require('./npcport');
const { ServerData, PACKET_LIMIT } = require('./serverdata');
const { setCombatLine, checkNpcFields, checkCombat } = require('./port');

/** A ball of triangles: 20 faces at level 0, 80 at level 1. Returns { verts, faces } with faces wound outward. */
function ball(radius, level) {
  const t = (1 + Math.sqrt(5)) / 2; let verts = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  let faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let l = 0; l < level; l++) { const mid = new Map(), next = []; const m = (a, b) => { const k = a < b ? a + ':' + b : b + ':' + a; if (!mid.has(k)) { mid.set(k, verts.length); verts.push([0, 1, 2].map((i) => (verts[a][i] + verts[b][i]) / 2)); } return mid.get(k); };
    for (const [a, b, c] of faces) { const ab = m(a, b), bc = m(b, c), ca = m(c, a); next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); } faces = next; }
  verts = verts.map((v) => { const n = Math.hypot(v[0], v[1], v[2]); return v.map((c) => Math.round(c / n * radius)); });
  return { verts, faces };
}
/** +1 or -1: which way round this mesh's faces go when seen from outside (taken from its own faces, part by part). */
function windingOf(mesh) {
  const parent = Array.from({ length: mesh.nv }, (_, i) => i), find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let f = 0; f < mesh.nf; f++) { parent[find(mesh.fa[f])] = find(mesh.fb[f]); parent[find(mesh.fb[f])] = find(mesh.fc[f]); }
  const sum = new Map(); for (let i = 0; i < mesh.nv; i++) { const r = find(i); if (!sum.has(r)) sum.set(r, [0, 0, 0, 0]); const e = sum.get(r); e[0] += mesh.vx[i]; e[1] += mesh.vy[i]; e[2] += mesh.vz[i]; e[3]++; }
  let vote = 0;
  for (let f = 0; f < mesh.nf; f++) { const a = mesh.fa[f], b = mesh.fb[f], c = mesh.fc[f], e = sum.get(find(a)), P = (i) => [mesh.vx[i], mesh.vy[i], mesh.vz[i]], A = P(a), B = P(b), C = P(c);
    const n = [(B[1] - A[1]) * (C[2] - A[2]) - (B[2] - A[2]) * (C[1] - A[1]), (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]), (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0])];
    const out = [(A[0] + B[0] + C[0]) / 3 - e[0] / e[3], (A[1] + B[1] + C[1]) / 3 - e[1] / e[3], (A[2] + B[2] + C[2]) / 3 - e[2] / e[3]];
    vote += Math.sign(n[0] * out[0] + n[1] * out[1] + n[2] * out[2]); }
  return vote >= 0 ? 1 : -1;
}
/** A small static RS3 model (a projectile, a prop) in game form: real colours, no bone labels, so nothing animates it by accident. */
function buildProp(studio, p) {
  const rs3 = studio.rs3, bare = p.rs3 === undefined;   // bare: no RS3 model at all, only the glowing ball ("orb")
  if (bare && !p.orb) throw new Error(`prop ${p.file}: give "rs3" (an RS3 model) or an "orb"`);
  const src = bare ? null : rs3.model(p.rs3);
  let mesh;
  if (bare) mesh = Model.fromArrays([], [], [], { alpha: [], vskin: null });
  else {
    const shaded = shadeFaces(rs3, src, { tone: p.tone, alpha: p.alpha, glow: p.glow }).filter((f) => f.cover >= 0.5 && !(p.skip && p.skip.includes(f.material)));   // skip: materials to leave out
    let cols = shaded.map((f) => f.colour);
    if (p.recolour) { const t = new Map(p.recolour); cols = cols.map((c) => (t.has(c) ? t.get(c) : c)); }
    if (p.paint) for (const rule of p.paint) shaded.forEach((f, i) => { if (rule.material === undefined || rule.material === f.material) cols[i] = Model.rgbToHsl(...rule.rgb.map((v, k) => Math.round(Math.max(0, Math.min(255, v * (rule.keepShade ? (f.rgb[0] + f.rgb[1] + f.rgb[2]) / 3 / (rule.mid || 0.3) : 1)))))); });
    const faceData = { faces: shaded.map((f) => f.v), cols, alphas: shaded.map(() => 0), meshOf: shaded.map((f) => f.mesh) };
    const c = convert(rs3, src, { faceData, label: 0, maxTris: p.tris || 600, markers: true });
    mesh = c.mesh; mesh.vskin = null;
    if (p.centre !== false) { const b0 = Model.bounds(mesh), mid = [0, 1, 2].map((k) => Math.round((b0.min[k] + b0.max[k]) / 2)); for (let i = 0; i < mesh.nv; i++) { mesh.vx[i] -= mid[0]; mesh.vy[i] -= mid[1]; mesh.vz[i] -= mid[2]; } }   // a projectile turns about its own middle
    if (p.scale && p.scale !== 1) for (let i = 0; i < mesh.nv; i++) { mesh.vx[i] = Math.round(mesh.vx[i] * p.scale); mesh.vy[i] = Math.round(mesh.vy[i] * p.scale); mesh.vz[i] = Math.round(mesh.vz[i] * p.scale); }
  }
  if (p.orb) {
    const o = p.orb, wind = windingOf(mesh), verts = [], faces = [], cols = [], alphas = [];
    for (let i = 0; i < mesh.nv; i++) verts.push([mesh.vx[i], mesh.vy[i], mesh.vz[i]]);
    for (let f = 0; f < mesh.nf; f++) { faces.push([mesh.fa[f], mesh.fb[f], mesh.fc[f]]); cols.push(mesh.col[f]); alphas.push(0); }
    const add = (radius, rgb, seeThrough, level) => { const b = ball(radius, level), base = verts.length; verts.push(...b.verts);
      // wind the ball the same way round as the RS3 geometry it wraps (measured on both, not assumed)
      const [p0, p1, p2] = b.faces[0].map((v) => b.verts[v]), nrm = [(p1[1] - p0[1]) * (p2[2] - p0[2]) - (p1[2] - p0[2]) * (p2[1] - p0[1]), (p1[2] - p0[2]) * (p2[0] - p0[0]) - (p1[0] - p0[0]) * (p2[2] - p0[2]), (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0])];
      const mine = Math.sign(nrm[0] * (p0[0] + p1[0] + p2[0]) + nrm[1] * (p0[1] + p1[1] + p2[1]) + nrm[2] * (p0[2] + p1[2] + p2[2])) || 1, flip = mine !== wind;
      b.faces.forEach(([x, y, z], i) => { faces.push(flip ? [base + x, base + z, base + y] : [base + x, base + y, base + z]); const k = 0.86 + 0.14 * ((i * 7) % 5) / 4; cols.push(Model.rgbToHsl(...rgb.map((v) => Math.round(Math.min(255, v * k))))); alphas.push(seeThrough); }); };
    if (o.core) add(o.coreRadius || Math.round(o.radius * 0.5), o.core, o.coreSeeThrough || 0, 1);
    add(o.radius, o.shell, o.shellSeeThrough === undefined ? 120 : o.shellSeeThrough, 1);
    mesh = Model.fromArrays(verts, faces, cols, { alpha: alphas, vskin: null });
  }
  // "lift": game units up from the ground. A prop that stands as an NPC or an object is drawn with its middle on the
  // floor unless it is lifted (a ball of radius 40 needs lift 45 to sit on the ground).
  if (p.lift) for (let i = 0; i < mesh.nv; i++) mesh.vy[i] -= p.lift;
  const bytes = Buffer.from(Model.encode(mesh)), b = Model.bounds(mesh);
  return { mesh, bytes, report: { rs3Model: bare ? null : p.rs3, file: p.file, triangles: mesh.nf, points: mesh.nv, bytes: bytes.length, size: [0, 1, 2].map((k) => b.max[k] - b.min[k]),
    parts: bare ? ['a glowing ball only (no RS3 model): a stand-in for something RS3 draws with particles'] : describeMeshes(rs3, src, { tone: p.tone, alpha: p.alpha }).filter((d) => d.drawn).map((d) => `material ${d.material}: ${d.drawn} faces ${d.colour}`) } };
}

/**
 * Bone labels that a skeleton always moves together, as one number each. base: an RS3 skeleton ({ types, labels }),
 * modelLabels: the labels a model carries, use: a Set of transform indexes to go by (null: every transform the game
 * has a kind for). Two labels are one bone when exactly the same transforms name them: no animation can then move one
 * without the other, and a pivot made of one is made of both. Label 0 ("no bone") keeps 0, and so does anything that
 * always moves with it. Returns { map: Map label -> number (0 to count), count: numbers used besides 0 }.
 */
function labelGroups(base, modelLabels, use) {
  const real = (t) => t === 0 || t === 1 || t === 2 || t === 3 || t === 5, sig = new Map();
  for (const l of modelLabels) sig.set(l, []);
  base.labels.forEach((list, i) => { if (!real(base.types[i]) || (use && !use.has(i))) return; for (const l of list) if (sig.has(l)) sig.get(l).push(i); });
  const numberOf = new Map(), map = new Map(); let next = 1;
  if (sig.has(0)) numberOf.set(sig.get(0).join(','), 0);
  for (const l of [...modelLabels].sort((x, y) => x - y)) { const k = sig.get(l).join(','); if (!numberOf.has(k)) numberOf.set(k, next++); map.set(l, numberOf.get(k)); }
  if (!map.has(0)) map.set(0, 0);
  return { map, count: next - 1 };
}
/** The NPC fields that light the recipe's creature: its "create.npc", or the first of "create.npcs" that is the creature itself (no "model" of its own). */
function lightFields(recipe) {
  const c = recipe.create; if (!c) return null;
  const first = [].concat(c.npc ? [c.npc] : [], c.npcs || []).find((e) => e.model === undefined);
  return first ? first.fields || {} : null;
}
/** Works out everything a recipe would change. Writes nothing. Returns { files, report, model, props, rows }. */
function plan(studio, recipe) {
  const server = studio.server, files = [], report = { name: recipe.name, problems: [], warnings: [], animations: null, model: null, props: [], edits: [] };
  let labelMap = null;   // RS3 bone label -> game label, when the skeleton's labels go above 255
  // ---- animations: read from the RS3 cache, merged into custom-seqs.json
  let rows = server.readJson(server.files.seqs, []);
  const an = recipe.animations;
  if (an) {
    const A = new Rs3Anims(studio.rs3), notes = [], before = JSON.stringify(rows);
    const rowBase = (r) => (r.kind !== 'base' && r.frames && r.frames.length ? ((Buffer.from(r.frames[0], 'base64')[0] << 8) | Buffer.from(r.frames[0], 'base64')[1]) : -1);
    const rowIds = an.baseRows || [an.baseRow], rs3Base = A.base(an.skeleton), rowOf = new Map();   // RS3 sequence -> skeleton row
    // ---- a skeleton bigger than the game's format (255 transforms, bone labels 0 to 255): see lib/rs3anim.js
    const maxLabel = Math.max(0, ...rs3Base.labels.flat());
    let modelLabels = null;
    if (recipe.model && (maxLabel > 255 || rs3Base.types.length > 255)) { const src = studio.rs3.model(recipe.model.rs3); modelLabels = new Set(); for (let i = 0; i < src.vc; i++) modelLabels.add(src.label[i] === 0xffff ? 0 : src.label[i]); }
    if (maxLabel > 255) {
      if (!modelLabels) report.problems.push(`RS3 skeleton ${an.skeleton} uses bone labels up to ${maxLabel} (a game model holds 0 to 255): the recipe needs its "model" so the labels can be renumbered together`);
      else if ([...modelLabels].filter((l) => l !== 0).length > 255) {
        // More labels than a game model holds (Araxxi carries 352, Vindicta with Gorvek 347). Labels that the skeleton
        // always moves together are one bone as far as any animation can tell, so they take one number: see labelGroups.
        let groups = labelGroups(rs3Base, modelLabels, null), how = 'the skeleton';
        if (groups.count > 255) { const used = new Set(); for (const p of an.port || []) for (const i of A.needOf(an.skeleton, p.rs3, modelLabels)) used.add(i); groups = labelGroups(rs3Base, modelLabels, used); how = 'these animations'; }
        if (groups.count > 255) report.problems.push(`the model carries ${modelLabels.size} different bone labels, and even with the ones ${how} always move together counted as one there are ${groups.count}; a game model holds 255 besides "no bone"`);
        else {
          labelMap = groups.map; A.setLabelMap(an.skeleton, labelMap);
          notes.push(`the model carries ${modelLabels.size} bone labels and a game model holds 255 besides "no bone". Labels that ${how} always move${how === 'the skeleton' ? 's' : ''} together are one bone to every animation, so each such set takes one number: ${groups.count} numbers in all, the same in the model and in its skeleton rows. Nothing moves differently`);
        }
      }
      else {
        labelMap = new Map(); let next = 1;   // 0 stays "no bone"
        for (const l of [...modelLabels].sort((x, y) => x - y)) labelMap.set(l, l === 0 ? 0 : next++);
        A.setLabelMap(an.skeleton, labelMap);
        notes.push(`RS3 skeleton ${an.skeleton} uses bone labels up to ${maxLabel} and a game model holds 0 to 255: the ${modelLabels.size} labels this model carries are renumbered, the same way in the model and in its skeleton rows`);
      }
    }
    const stuck = maxLabel > 255 && !labelMap;   // said above: without the label numbers no skeleton row or animation can be written
    if (rs3Base.types.length > 255) {
      // each animation needs fewer than the whole skeleton: share them out over the rows, each row within 255
      const groups = [];
      for (const p of an.port || []) {
        let need = A.needOf(an.skeleton, p.rs3, modelLabels);
        if (need.size > 255) {   // too many for one row: leave out the ones that never change anything in this animation
          const live = A.needOf(an.skeleton, p.rs3, modelLabels, true);
          if (live.size <= 255) { notes.push(`RS3 sequence ${p.rs3} sets ${need.size} transforms and a skeleton row holds 255: the ${need.size - live.size} that never change anything in it are left out, so it plays the same`); need = live; }
          else { report.problems.push(`RS3 sequence ${p.rs3} alone moves ${live.size} transforms; the game's format holds 255`); continue; }
        }
        let g = groups.find((x) => new Set([...x.set, ...need]).size <= 255);
        if (!g) { g = { set: new Set(), seqs: [] }; groups.push(g); }
        for (const i of need) g.set.add(i); g.seqs.push(p.rs3);
      }
      if (groups.length > rowIds.length) report.problems.push(`these animations need ${groups.length} skeleton rows (RS3 skeleton ${an.skeleton} has ${rs3Base.types.length} transforms, a row holds 255): give "baseRows": [${groups.length} free ids] instead of "baseRow"`);
      groups.slice(0, rowIds.length).forEach((g, k) => { A.setKept(rowIds[k], g.set); for (const sid of g.seqs) rowOf.set(sid, rowIds[k]); });
      notes.push(`RS3 skeleton ${an.skeleton} has ${rs3Base.types.length} transforms and the game's format holds 255. No animation needs them all (the most is ${Math.max(0, ...groups.map((g) => g.set.size))}), so they are shared over ${groups.length} skeleton row(s): ${groups.map((g, k) => `row ${rowIds[k] === undefined ? '?' : rowIds[k]} holds ${g.set.size} transforms for ${g.seqs.length} animations`).join('; ')}. Nothing she uses is left out`);
    }
    const cut = rs3Base.types.length > 255 || !!labelMap;   // such rows belong to this recipe: rebuilt when its list changes
    for (const rowId of (stuck ? [] : rs3Base.types.length > 255 ? rowIds.filter((id) => [...rowOf.values()].includes(id)) : rowIds.slice(0, 1))) {
      let baseRow = rows.find((r) => r.kind === 'base' && r.id === rowId);
      const wantBase = A.baseRow(an.skeleton, rowId);
      if (!baseRow) { rows = rows.concat([wantBase]); notes.push(`adds skeleton row ${rowId} (RS3 skeleton ${an.skeleton}, ${A.kept(an.skeleton, rowId).length} transforms)`); continue; }
      if (baseRow.data !== wantBase.data && cut && baseRow.rs3Skeleton === an.skeleton) {
        const listed = new Set((an.port || []).map((p) => p.id)), strays = rows.filter((r) => rowBase(r) === rowId && !listed.has(r.id));
        if (strays.length) report.problems.push(`animations ${strays.map((r) => r.id).join(', ')} are on skeleton row ${rowId} but not in this recipe. A cut-down skeleton row is rebuilt from the recipe's own list, so list them here too`);
        rows = rows.map((r) => (r === baseRow ? wantBase : r)); baseRow = wantBase;
        notes.push(`skeleton row ${rowId} rebuilt for this list of animations`);
      } else if (baseRow.data !== wantBase.data) report.problems.push(`skeleton row ${rowId} in custom-seqs.json is not RS3 skeleton ${an.skeleton}: pick another baseRow`);
      if ((baseRow.rotationDivisor || 1) !== ROTATION_DIVISOR) {
        notes.push(`skeleton row ${rowId}: rotationDivisor ${baseRow.rotationDivisor || 1} -> ${ROTATION_DIVISOR}. Its frames store turns in 1/4096 of a circle, so with ${baseRow.rotationDivisor} every turn was played at ${ROTATION_DIVISOR}/${baseRow.rotationDivisor} of its real size`);
        rows = rows.map((r) => (r === baseRow ? Object.assign({}, r, { rotationDivisor: ROTATION_DIVISOR }) : r));
      }
      // Moves. A skeleton row without "moveUnits" was written before 28 Nov 2026, when every move of an RS3 animation was
      // written in RS3 model units (four to a game unit): its animations move four times too far. The ones this recipe
      // ports are converted afresh below; the others on the row are repaired where they stand (frames, lengths and
      // names untouched, only the moves divided), and the row is marked so it is never done twice.
      baseRow = rows.find((r) => r.kind === 'base' && r.id === rowId);
      if (baseRow.moveUnits !== MOVE_UNITS) {
        const listed = new Set((an.port || []).map((p) => p.id)), strays = rows.filter((r) => rowBase(r) === rowId && !listed.has(r.id)), fixed = new Map();
        for (const r of strays) { try { fixed.set(r, Object.assign({}, r, { frames: r.frames.map((f) => rescaleMoves(f, baseRow.data, MOVE_UNITS)) })); } catch (e) { report.problems.push(`animation ${r.id} on skeleton row ${rowId}: ${e.message}`); } }
        rows = rows.map((r) => (r === baseRow ? Object.assign({}, r, { moveUnits: MOVE_UNITS }) : fixed.get(r) || r));
        notes.push(`skeleton row ${rowId} was written before moves were put into game units: every move on it was four times too far.${strays.length ? ` Repaired in place: ${strays.map((r) => `${r.id}${r.name ? ' "' + r.name + '"' : ''}`).join(', ')} (only their moves, divided by ${MOVE_UNITS}).` : ''} The animations this recipe ports are converted afresh`);
      }
    }
    for (const p of (stuck ? [] : an.port || [])) {
      const info = A.info(p.rs3);
      if (!info) { report.problems.push(`RS3 sequence ${p.rs3} is not in the cache`); continue; }
      if (info.kind !== 'legacy') { report.problems.push(`RS3 sequence ${p.rs3}: ${info.note}`); continue; }
      if (info.skeleton !== an.skeleton) { report.problems.push(`RS3 sequence ${p.rs3} moves skeleton ${info.skeleton}, not ${an.skeleton}`); continue; }
      if (rs3Base.types.length > 255 && !rowOf.has(p.rs3)) continue;   // reported above
      const row = A.toRow(p.rs3, { id: p.id, base: rowOf.get(p.rs3) || rowIds[0], template: p.template || an.template, name: p.name, step: p.step || an.step || 1 });
      const old = rows.find((r) => r.kind !== 'base' && r.id === p.id);
      const same = old && JSON.stringify(old.frames) === JSON.stringify(row.frames) && JSON.stringify(old.frameLengths) === JSON.stringify(row.frameLengths);
      rows = rows.filter((r) => !(r.kind !== 'base' && r.id === p.id)).concat([row]);
      notes.push(`${old ? (same ? 'keeps' : 'replaces') : 'adds'} animation ${p.id} "${p.name || ''}" = RS3 ${p.rs3}: ${info.frames} frames -> ${row.frames.length}, ${info.seconds} s`);
    }
    for (const [id, name] of Object.entries(an.rename || {})) { const r = rows.find((x) => x.kind !== 'base' && x.id === +id); if (!r) report.warnings.push(`rename: animation ${id} is not in custom-seqs.json`); else if (r.name !== name) { notes.push(`renames ${id} "${r.name || ''}" -> "${name}"`); rows = rows.map((x) => (x === r ? Object.assign({}, x, { name }) : x)); } }
    rows.sort((a, b) => (a.kind === 'base') - (b.kind === 'base') || a.id - b.id);
    const pkt = ServerData.packetSize('customSeqs', rows);
    const packet = { customSeqs: pkt, limit: PACKET_LIMIT, was: ServerData.packetSize('customSeqs', JSON.parse(before)) };
    if (server.capabilities().seqPackets) {   // this server cuts its custom animations into as many packets as they need
      const sizes = ServerData.seqPacketSizes(rows);
      packet.packets = sizes.length; packet.largestPacket = Math.max(...sizes);
      if (packet.largestPacket > PACKET_LIMIT) report.problems.push(`one animation alone makes a packet of ${packet.largestPacket} bytes, over the ${PACKET_LIMIT} byte limit: raise its "step"`);
    } else if (pkt > PACKET_LIMIT) report.problems.push(`all custom animations together would be ${pkt} bytes, over the ${PACKET_LIMIT} byte packet limit, and this server sends them in one packet: raise "step", port fewer, or give the server and client the many-packet sender ("customSeqsMore", guide section 3)`);
    report.animations = { notes, packet };
    if (JSON.stringify(rows) !== before) files.push({ rel: 'data/definitions/custom-seqs.json', data: JSON.stringify(rows, null, 1) + '\n', why: 'animations' });
  }
  // the model is measured against the animations as they will be, not as they were
  studio.osrs.setCustomSeqs(rows);
  // ---- the creature's model
  let model = null;
  if (recipe.model) {
    const m = recipe.model, def = recipe.npc !== undefined ? studio.npcDef(recipe.npc) : null;
    let seqs = m.seqs || null;
    if (!m.still && !seqs && an) { const mine = new Set(an.baseRows || [an.baseRow]); seqs = rows.filter((r) => r.kind !== 'base' && r.frames && r.frames.length && mine.has((Buffer.from(r.frames[0], 'base64')[0] << 8) | Buffer.from(r.frames[0], 'base64')[1])).map((r) => r.id); }
    if (!m.still && !seqs && def) seqs = studio.npcAnimations(def).seqs;
    // "still": true is a creature RS3 gives no animation: its model as it stands, with nothing to measure it against
    if (m.still && an) report.problems.push('"still": true is for a creature with no animations: leave out the "animations" section, or leave out "still"');
    else if (!m.still && (!seqs || !seqs.length)) report.problems.push('no animations found to test the model against: give model.seqs, or an "animations" section (or "still": true for a creature RS3 gives no animation)');
    else {
      if (m.still) { model = buildStillFromRs3(studio, { model: m.rs3, maxTris: m.tris || 3500, tone: m.tone, alpha: m.alpha, lineShare: m.lineShare, glow: m.glow, recolour: m.recolour });
        report.model = Object.assign({ rs3Model: m.rs3, file: m.file, testedAgainst: 'nothing: RS3 gives it no animation' }, model.report); }
      else { model = buildNpcFromRs3(studio, { model: m.rs3, seqs, maxTris: m.tris || 3500, plateLimit: m.limit || 1.3, plates: m.plates, tone: m.tone, alpha: m.alpha, pin: m.pin, lineShare: m.lineShare, glow: m.glow, recolour: m.recolour, labelMap });
        report.model = Object.assign({ rs3Model: m.rs3, file: m.file, testedAgainst: seqs.length + ' animations' }, model.report); }
      for (const w of model.report.warnings || []) report.warnings.push('model: ' + w);
      // How it comes out in the light its NPC row gives it. The game lights an NPC once, with 64 + ambient and
      // 850 + 5 x contrast, and the lit lightness of a colour stops at white (126 of 127) and at black (2).
      const lf = lightFields(recipe) || {}, known = recipe.npc !== undefined ? studio.npcLight(studio.npcDef(recipe.npc)) : { ambient: 0, contrast: 0 };
      const light = { ambient: lf.ambient === undefined ? known.ambient : lf.ambient, contrast: lf.contrast === undefined ? known.contrast : lf.contrast };
      const lit = Model.light(Model.merge([Model.clone(model.mesh)]), 64 + light.ambient, 850 + light.contrast * 5, -30, -50, -30); let white = 0, black = 0, n = 0;
      for (let i = 0; i < lit.length; i++) { if (lit[i] === -2) continue; n++; const l = lit[i] & 127; if (l >= 124) white++; else if (l <= 4) black++; }
      const pct = (v) => (n ? +(v / n * 100).toFixed(1) : 0) + '%';
      report.model.inItsLight = { ambient: light.ambient, contrast: light.contrast, runsIntoWhite: pct(white), runsIntoBlack: pct(black), read: 'the share of the model whose colour, once lit as the game lights this NPC, is pure white or pure black' };
      if (n && white / n > 0.01) report.warnings.push(`model: ${pct(white)} of the model runs into white in this NPC's light (ambient ${light.ambient}): the light colours lose their shape. Give the model a tone "max" (0.65 keeps bone under white at ambient 74), or lower the NPC's ambient (guide 5.12)`);
      if (n && black / n > 0.4) report.warnings.push(`model: ${pct(black)} of the model is black in this NPC's light (ambient ${light.ambient}): its texture is dark. See whether RS3's own NPC definition carries an ambient for it (opcode 100; the Angel of Death's is 74), and lift the dark colours with a tone "gamma" below 1 (guide 5.12)`);
      if (model.bytes.length > 65000) report.problems.push(`the model is ${model.bytes.length} bytes; one model must fit one 65,535 byte packet: lower "tris"`);
      files.push({ rel: 'data/models/' + m.file, data: model.bytes, why: 'creature model' });
    }
  }
  // ---- projectiles and other static models (before "create": an NPC may stand as one of them)
  const props = [];
  for (const p of recipe.props || []) { const b = buildProp(studio, p); props.push(b); report.props.push(b.report); files.push({ rel: 'data/models/' + p.file, data: b.bytes, why: 'static model' }); }
  // ---- creatures that are not in the game yet: an id for the model, an NPC row and a combat line each
  // "create": { "npc": { "name", "base": <game NPC whose other settings it borrows, or null>, "id": <optional>, "fields": { ... },
  //                      "combat": { "anims": { "attack", "block", "death" }, "deathTicks", "maxHit", "attackType", ... } } }
  // fields are the server's own NPC field names (size, combatLevel, idleSeqId, walkSeqId, widthScale, heightScale ...).
  // combat is its line in npc-combat-defs.json. WITHOUT one the server gives a custom NPC the human punch (422) and
  // the human death (836), and a human animation on another creature's bones tears the model apart.
  // "create": { "npcs": [ { ... }, { ... } ] } makes several at once, each shaped like "npc" above:
  //   * other forms of the same creature (RS3 gives Solak five NPCs on one model: fighting, rooted, freed ...). Each
  //     needs its own "id", because they share the model and cannot be told apart by it.
  //   * helpers that stand as one of this recipe's static models: "model": "<the file of one of its props>"
  //     (RS3's rooted limbs, anima storm and eruptions are drawn with particles alone, which the game cannot show;
  //     a prop with an "orb" stands in for each).
  const wanted = recipe.create ? [].concat(recipe.create.npcs || [], recipe.create.npc ? [recipe.create.npc] : []) : [];
  if (wanted.length) {
    const rel = (f) => path.relative(server.dir, f).split(path.sep).join('/'), propFiles = new Set((recipe.props || []).map((p) => p.file));
    const models = Object.assign({}, server.customModels()), doc = server.definitions(), created = [];
    let modelsChanged = false, defsChanged = false, rowsNow = doc.rows.slice();
    const combatBefore = server.has(server.files.combat) ? server.text(server.files.combat) : null; let combatText = combatBefore;
    const idOfFile = (file) => { let id = Object.keys(models).map(Number).find((k) => models[k] === file); if (id === undefined) { id = server.nextModelIds(1, Object.keys(models).map(Number))[0]; models[id] = file; modelsChanged = true; } return id; };
    const ctxBase = { osrs: studio.osrs, caps: server.capabilities(), customSeqIds: new Set(rows.filter((r) => r && r.kind !== 'base' && Number.isInteger(r.id)).map((r) => r.id)) };
    for (const c of wanted) {
      // "model": null is a stand-in: the base NPC's own model and animations under a new name (an elf of the game for an
      // RS3 creature whose skeleton cannot be converted yet). It needs "base" and its own "id".
      const standIn = c.model === null, own = c.model !== undefined && !standIn, file = standIn ? null : own ? c.model : recipe.model && recipe.model.file, tag = `create${c.name ? ' "' + c.name + '"' : ''}: `;
      if (!c.name) { report.problems.push('"create" needs a name for each NPC'); continue; }
      if (standIn && !(Number.isInteger(c.base) && Number.isInteger(c.id))) { report.problems.push(tag + '"model": null borrows the base NPC\'s own model: it needs "base" (a game NPC) and its own "id"'); continue; }
      if (!standIn && !file) { report.problems.push(tag + 'needs the recipe\'s "model" (the new NPC is that model), or its own "model": the file of one of this recipe\'s props, or null for the base NPC\'s own'); continue; }
      if (own && !(recipe.model && recipe.model.file === file) && !propFiles.has(file)) { report.problems.push(tag + `"${file}" is not this recipe's creature model or one of its props`); continue; }
      if (c.base !== undefined && c.base !== null && !studio.osrs.npc(c.base)) { report.problems.push(tag + `base NPC ${c.base} is not in the game`); if (standIn) continue; }
      const modelId = standIn ? null : idOfFile(file), isNpc = (r) => r.kind === 'npc';
      let old;
      if (Number.isInteger(c.id)) {
        old = rowsNow.find((r) => isNpc(r) && r.id === c.id);
        if (old && !(old.fields && (old.fields.name === c.name || (modelId !== null && Array.isArray(old.fields.modelIds) && old.fields.modelIds.includes(modelId))))) { report.problems.push(tag + `NPC id ${c.id} is already "${old.fields && old.fields.name}": give it another id`); continue; }
      } else {
        const same = rowsNow.filter((r) => isNpc(r) && r.fields && Array.isArray(r.fields.modelIds) && r.fields.modelIds.includes(modelId));
        if (same.length > 1 || created.some((x) => x.model === modelId)) { report.problems.push(tag + `more than one NPC uses model ${modelId} (${file}): give each of them its own "id"`); continue; }
        old = same[0];
      }
      const npcId = old ? old.id : Number.isInteger(c.id) ? c.id : server.nextNpcId(new Set(rowsNow.filter(isNpc).map((r) => r.id)));
      const row = { kind: 'npc', id: npcId, baseId: c.base === undefined ? null : c.base, fields: Object.assign({ name: c.name }, standIn ? {} : { modelIds: [modelId] }, c.fields || {}) };
      // the same checks the NPC screen makes; the recipe's own animations count as they will be once it is written
      const ctx = Object.assign({ lightMeasured: !own && !!(report.model && report.model.inItsLight) }, ctxBase);
      { const f = Object.assign({}, row.fields); delete f.modelIds; const k = checkNpcFields(f, ctx); for (const x of k.problems) report.problems.push(tag + x); for (const x of k.warnings) report.warnings.push(tag + x); }
      const baseDef = c.base !== undefined && c.base !== null ? studio.osrs.npc(c.base) : null;
      const attackable = ((c.fields && c.fields.actions) || (baseDef && baseDef.actions) || []).some((a) => a === 'Attack');
      let combat = null;
      if (c.combat && Object.keys(c.combat).length) {
        const k = checkCombat(c.combat, ctx); for (const x of k.problems) report.problems.push(tag + x); for (const x of k.warnings) report.warnings.push(tag + x);
        if (combatText === null) report.problems.push(tag + 'this server has no data/definitions/npc-combat-defs.json to hold its combat line');
        else if (!k.problems.length) { combatText = setCombatLine(combatText, npcId, Object.assign({ name: c.name }, c.combat)); combat = Object.assign({ npc: npcId }, c.combat); }
      } else if (attackable && !(combatText && combatText.includes(`\n    "${npcId}": {`))) {
        report.warnings.push(tag + `NPC ${npcId} can be attacked but has no combat line. The server then gives it the human punch (422) and the human death (836), and a human animation on its bones tears the model apart. Give "combat": { "anims": { "attack": <id>, "block": -1, "death": <id> }, "deathTicks": <ticks> }`);
      }
      if (!old || JSON.stringify(old) !== JSON.stringify(row)) defsChanged = true;
      rowsNow = rowsNow.filter((r) => !(isNpc(r) && r.id === npcId)).concat([row]);
      created.push({ npc: npcId, name: c.name, model: standIn ? `game NPC ${c.base}'s own` : modelId, file, isNew: !old, combat, seeItInGame: `::npc ${npcId}` });
    }
    rowsNow.sort((x, y) => x.kind.localeCompare(y.kind) || x.id - y.id);
    if (modelsChanged) files.push({ rel: rel(server.files.customModels), data: JSON.stringify(models, null, 2) + '\n', why: created.length > 1 ? 'the models\' ids' : 'the model\'s id' });
    if (combatText !== null && combatText !== combatBefore) files.push({ rel: rel(server.files.combat), data: combatText, why: 'combat line (attack, block and death animations)' });
    const pkt = ServerData.packetSize('customDefinitions', rowsNow);
    if (pkt > PACKET_LIMIT - 8) report.problems.push(`the custom definitions packet would be ${pkt} bytes, over the limit`);
    if (defsChanged) files.push({ rel: rel(server.files.definitions), data: JSON.stringify(Object.assign({}, doc, { rows: rowsNow }), null, 2) + '\n', why: created.some((x) => x.isNew) ? (created.length > 1 ? 'new NPCs' : 'new NPC') : 'NPC row changed' });
    if (created.length === 1 && !recipe.create.npcs) { const one = created[0]; report.created = { npc: one.npc, name: one.name, model: one.model, isNew: one.isNew, seeItInGame: one.seeItInGame }; if (one.combat) report.combat = one.combat; }
    else report.created = created.map((x) => ({ npc: x.npc, name: x.name, model: x.model, file: x.file, isNew: x.isNew, combat: x.combat ? x.combat.anims || {} : null }));
    if (created.length && !server.capabilities().npcs) report.warnings.push('This server has no loader for custom-definitions.json (the cache-editor plugin): the NPC rows are written, but they will not exist in game until it has one.');
  }
  // ---- exact text edits in server files
  for (const e of recipe.edits || []) {
    const file = path.join(server.dir, ...e.file.split('/'));
    if (!server.has(file)) { report.problems.push(`edit: ${e.file} is not in the server`); continue; }
    let text = server.text(file); const eol = text.includes('\r\n') ? '\r\n' : '\n', done = [];
    for (const [from, to] of e.replace) {
      const a = from.replace(/\r?\n/g, eol), b = to.replace(/\r?\n/g, eol), n = text.split(a).length - 1;
      if (n === 1) { text = text.replace(a, () => b); done.push('changed'); }
      else if (n === 0 && text.includes(b)) done.push('already done');
      else { report.problems.push(`edit ${e.file}: expected exactly one "${from.slice(0, 70)}", found ${n}`); done.push('failed'); }
    }
    report.edits.push({ file: e.file, replacements: done });
    if (done.includes('changed')) files.push({ rel: e.file, data: text, why: 'script edit' });
  }
  return { files, report, model, props, rows };
}
module.exports = { plan, buildProp, ball, windingOf, lightFields, labelGroups };
