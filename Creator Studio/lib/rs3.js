'use strict';
// Read-only view of an RS3 cache in OpenRS2 "flat file" layout (<index>/<group>.dat): models (index 47), items (19),
// NPCs (18) and their stand / walk sets (2, group 32), materials (26), textures (53), particles (27). Written against
// build 950; check() says whether another build reads.
const fs = require('fs');
const path = require('path');
const { Buf } = require('./buf');
const { FlatCache } = require('./cache');
const png = require('./png');
const crypto = require('crypto');

/** IEEE half float (big endian) -> number. */
function half(hi, lo) {
  const h = (hi << 8) | lo, s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
  if (e === 0) return s * f * Math.pow(2, -24);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * Math.pow(2, e - 15);
}
/** Round half to even, as numpy does (the existing port pipeline rounds this way; keeps output identical). */
function rint(x) { const r = Math.round(x); return (Math.abs(x % 1) === 0.5 && r % 2 !== 0) ? r - 1 : r; }

/** NXT model (format 2). See docs/FORMATS.md for the layout. */
function decodeModel(d) {
  if (d[0] !== 2) throw new Error('unsupported RS3 model format ' + d[0]);
  const m = { version: d[2], counts: [d[4], d[5], d[6], d[7]] };
  const meshCount = d[3], extra = d[4] + d[5] + d[6] + d[7], f = m.vflags = d[9];
  const dv = new DataView(d.buffer, d.byteOffset, d.length);
  const vc = m.vc = dv.getUint32(13, true);
  let p = 17;
  m.pos = new Int32Array(vc * 3);
  if (m.version >= 0x17) { for (let i = 0; i < vc * 3; i++, p += 4) m.pos[i] = rint(dv.getFloat32(p, false)); }
  else { for (let i = 0; i < vc * 3; i++, p += 2) m.pos[i] = dv.getInt16(p, true); }
  p += vc * 3;                  // normals (s8 x 3)
  p += vc * 4;                  // tangents
  m.uv = new Float32Array(vc * 2);
  for (let i = 0; i < vc * 2; i++, p += 2) m.uv[i] = half(d[p], d[p + 1]);
  m.label = new Int32Array(vc).fill(0xffff);
  if (f & 0x0c) for (let i = 0; i < vc; i++, p += 2) m.label[i] = dv.getUint16(p, true);
  m.skin = null;
  if (f & 0x20) {
    m.skin = new Array(vc);
    for (let i = 0; i < vc; i++) {
      let n = dv.getUint16(p, true); p += 2;
      const bones = new Uint16Array(n); for (let k = 0; k < n; k++, p += 2) bones[k] = dv.getUint16(p, true);
      n = dv.getUint16(p, true); p += 2;
      const weights = Uint8Array.from(d.subarray(p, p + n)); p += n;
      m.skin[i] = { bones, weights };
    }
  }
  m.colour = new Int32Array(vc); for (let i = 0; i < vc; i++, p += 2) m.colour[i] = dv.getUint16(p, true);
  m.alpha = Uint8Array.from(d.subarray(p, p + vc)); p += vc;
  m.bone = new Int32Array(vc).fill(0xffff);
  if ((f & 0x0c) === 0x0c) for (let i = 0; i < vc; i++, p += 2) m.bone[i] = dv.getUint16(p, true);
  m.meshes = [];
  for (let k = 0; k < meshCount; k++) {
    const flags = d[p], material = dv.getUint16(p + 5, true) - 1, n = dv.getUint16(p + 8, true);
    p += 10;
    const tris = new Int32Array(n);
    for (let i = 0; i < n; i++, p += 2) { tris[i] = dv.getUint16(p, true); if (tris[i] >= vc) throw new Error('RS3 model: index out of range'); }
    m.meshes.push({ flags, material, tris, hidden: !!(flags & 0x10) });
  }
  if (p > d.length || (p !== d.length && extra === 0)) throw new Error('RS3 model layout mismatch (' + (d.length - p) + ' bytes left)');
  m.tail = d.subarray(p);
  return m;
}
const NONE = new Set([9, 11, 15, 16, 65, 156, 157, 165, 167, 168, 178]);
const U16 = new Set([18, 94, 97, 98, 110, 111, 112, 121, 122, 139, 140, 142, 143, 144, 145, 146, 150, 151, 152, 153, 154, 161, 162, 163, 44, 45]);
/** RS3 item definition, up to and including the name (models, slot, icon angles, recolours). */
function decodeItem(id, d) {
  const o = { id, name: null, model: -1, male: -1, female: -1, male1: -1, female1: -1, male2: -1, female2: -1, recolor: [], retexture: [],
    zoom2d: 2000, xan2d: 0, yan2d: 0, zan2d: 0, offsetX2d: 0, offsetY2d: 0, slot: -1, cost: 0, actions: [] };
  const b = new Buf(d);
  while (b.left > 0) {
    const op = b.u8();
    if (op === 0) break;
    if (NONE.has(op)) continue;
    if (op === 1) o.model = b.smart32();
    else if (op === 2) { o.name = b.str(); break; }
    else if (op === 4) o.zoom2d = b.u16();
    else if (op === 5) o.xan2d = b.u16();
    else if (op === 6) o.yan2d = b.u16();
    else if (op === 7) o.offsetX2d = b.s16();
    else if (op === 8) o.offsetY2d = b.s16();
    else if (op === 12) o.cost = b.i32();
    else if (op === 13) o.slot = b.u8();
    else if (op === 14) o.type = b.u8();
    else if (U16.has(op)) b.u16();
    else if (op === 23) o.male = b.smart32();
    else if (op === 24) o.male1 = b.smart32();
    else if (op === 25) o.female = b.smart32();
    else if (op === 26) o.female1 = b.smart32();
    else if (op === 27 || op === 96 || op === 115 || op === 134) b.u8();
    else if (op >= 30 && op <= 39) { const s = b.str(); if (op >= 35) o.actions[op - 35] = s; }
    else if (op === 40) { for (let n = b.u8(); n > 0; n--) o.recolor.push([b.u16(), b.u16()]); }
    else if (op === 41) { for (let n = b.u8(); n > 0; n--) o.retexture.push([b.u16(), b.u16()]); }
    else if (op === 42) b.skip(b.u8());
    else if (op === 43 || op === 69) b.i32();
    else if (op === 78) o.male2 = b.smart32();
    else if (op === 79) o.female2 = b.smart32();
    else if (op >= 90 && op <= 93) b.smart32();
    else if (op === 95) o.zan2d = b.u16();
    else if (op >= 100 && op <= 109) b.skip(4);
    else if (op === 113 || op === 114) b.s8();
    else if (op >= 125 && op <= 128) b.skip(3);
    else if (op === 129 || op === 130) b.skip(2);
    else if (op === 132) b.skip(2 * b.u8());
    else if (op === 164) b.str();
    else if (op === 181) b.skip(8);
    else if (op >= 190 && op <= 199) b.skip(5);                       // stack-size variants with 3-byte item ids (coins, arrows): u24 item, u16 count
    else if (op >= 201 && op <= 208) b.skip(3);                       // note / lend / bind / shard link and template, as 3-byte item ids
    else if (op === 249) { for (let n = b.u8(); n > 0; n--) { const text = b.u8(); b.skip(3); if (text) b.str(); else b.skip(4); } }   // extra settings ("params")
    else { o.stoppedAt = op; break; }
  }
  return o;
}
/**
 * Several RS3 models as one, the way RS3 itself builds a creature that lists more than one: points, labels, colours
 * and parts in order. A creature's second model is often nothing but hidden triangles that mark where its joints
 * turn (Solak: model 37442 is 25 hidden triangles, one for each joint the visible model 37467 has no point on).
 * Leave it out and those joints turn about the creature's feet: its hands and shoulders fly off as it moves.
 */
function joinModels(list) {
  if (list.length === 1) return list[0];
  const vc = list.reduce((n, m) => n + m.vc, 0), out = { version: list[0].version, counts: list[0].counts, vflags: list.reduce((f, m) => f | m.vflags, 0), vc, joined: list.map((m) => m.vc),
    pos: new Int32Array(vc * 3), uv: new Float32Array(vc * 2), label: new Int32Array(vc).fill(0xffff), skin: list.some((m) => m.skin) ? new Array(vc).fill(null) : null,
    colour: new Int32Array(vc), alpha: new Uint8Array(vc), bone: new Int32Array(vc).fill(0xffff), meshes: [], tail: list[0].tail };
  let at = 0;
  for (const m of list) {
    out.pos.set(m.pos, at * 3); out.uv.set(m.uv, at * 2); out.label.set(m.label, at); out.colour.set(m.colour, at); out.alpha.set(m.alpha, at); out.bone.set(m.bone, at);
    if (out.skin) for (let i = 0; i < m.vc; i++) out.skin[at + i] = m.skin ? m.skin[i] : { bones: new Uint16Array(0), weights: new Uint8Array(0) };
    for (const mesh of m.meshes) out.meshes.push({ flags: mesh.flags, material: mesh.material, tris: Int32Array.from(mesh.tris, (v) => v + at), hidden: mesh.hidden });
    at += m.vc;
  }
  return out;
}
const NPC_FLAGS = new Set([93, 99, 107, 109, 111, 141, 143, 158, 159, 162, 169, 178, 182, 185]);
/**
 * RS3 NPC definition (index 18, group id >> 7, file id & 127). Worked out on build 950, where all 32,905 definitions
 * read to their last byte. What a port needs: models (a creature may list several: see joinModels), size, scaleXZ and
 * scaleY (128 = as modelled), ambient and contrast (its own light), bas (its stand / walk set: Rs3.bas), combat level,
 * options, recolours, morph (the other NPCs it turns into). Codes read but not understood are kept by number under
 * "flags"; code 189 is a block of bytes with its own length in front (kept as hex in "block189").
 */
function decodeNpc(id, d) {
  const o = { id, name: null, models: [], heads: [], size: 1, options: [], recolor: [], retexture: [], scaleXZ: 128, scaleY: 128, ambient: 0, contrast: 0, combat: -1, bas: -1, speed: null, flags: [], params: {} };
  const b = new Buf(d);
  const morph = (wide, last) => { const m = { varbit: wide ? b.u24() : b.u16(), varp: b.u16() }; if (m.varbit === (wide ? 0xffffff : 0xffff)) m.varbit = -1; if (m.varp === 0xffff) m.varp = -1; if (last) m.last = b.u16(); const n = b.smart(); m.ids = []; for (let i = 0; i <= n; i++) { const v = b.u16(); m.ids.push(v === 0xffff ? -1 : v); } return m; };
  while (b.left > 0) {
    const op = b.u8();
    if (op === 0) { o.complete = b.left === 0; break; }
    if (op === 1) { for (let n = b.u8(); n > 0; n--) o.models.push(b.smart32()); }
    else if (op === 2) o.name = b.str();
    else if (op === 12) o.size = b.u8();
    else if (op >= 30 && op <= 34) o.options[op - 30] = b.str();
    else if (op === 40) { for (let n = b.u8(); n > 0; n--) o.recolor.push([b.u16(), b.u16()]); }
    else if (op === 41) { for (let n = b.u8(); n > 0; n--) o.retexture.push([b.u16(), b.u16()]); }
    else if (op === 42) b.skip(b.u8());
    else if (op === 44 || op === 45 || op === 137 || (op >= 170 && op <= 175)) b.u16();
    else if (op === 60) { for (let n = b.u8(); n > 0; n--) o.heads.push(b.smart32()); }
    else if (NPC_FLAGS.has(op)) o.flags.push(op);
    else if (op === 95) o.combat = b.u16();
    else if (op === 97) o.scaleXZ = b.u16();
    else if (op === 98) o.scaleY = b.u16();
    else if (op === 100) o.ambient = b.s8();
    else if (op === 101) o.contrast = b.s8();
    else if (op === 102) { let n = 0; for (let bits = b.u8(); bits; bits >>= 1) n += bits & 1; for (; n > 0; n--) { b.smart32(); b.smart(); } }
    else if (op === 103) o.turn = b.u16();
    else if (op === 106 || op === 118) o.morph = morph(false, op === 118);
    else if (op === 187 || op === 188) o.morph = morph(true, op === 188);
    else if (op === 113) b.skip(4);
    else if (op === 114) b.skip(2);
    else if (op === 119) o.walkMask = b.s8();
    else if (op === 121) { o.translate = []; for (let n = b.u8(); n > 0; n--) o.translate.push([b.u8(), b.s8(), b.s8(), b.s8()]); }
    else if (op === 123) o.height = b.u16();
    else if (op === 125) o.respawnDirection = b.s8();
    else if (op === 127) o.bas = b.u16();
    else if (op === 128) o.speed = b.u8();
    else if (op === 134) o.sounds = { idle: b.u16(), crawl: b.u16(), walk: b.u16(), run: b.u16(), radius: b.u8() };
    else if (op === 135 || op === 136) b.skip(3);
    else if (op === 138 || op === 139) b.smart32();
    else if (op === 140 || op === 163 || op === 165 || op === 168 || op === 180 || op === 253) b.u8();
    else if (op === 142) o.mapIcon = b.u16();
    else if (op >= 150 && op <= 154) o.options[op - 150] = b.str();
    else if (op === 155 || op === 164) b.skip(4);
    else if (op === 160) b.skip(2 * b.u8());
    else if (op === 179) { for (let i = 0; i < 6; i++) b.smart(); }
    else if (op === 181) b.skip(3);
    else if (op === 184) b.smart();
    else if (op === 189) o.block189 = Buffer.from(b.bytes(b.u16())).toString('hex');
    else if (op === 249) { for (let n = b.u8(); n > 0; n--) { const text = b.u8(), key = b.u24(); o.params[key] = text ? b.str() : b.i32(); } }
    else { o.stoppedAt = op; break; }
  }
  if (b.p > d.length) o.stoppedAt = 'past the end';
  return o;
}
/**
 * RS3 "base animation set" (index 2, group 32, file = the NPC's bas number): the animations a creature stands, walks,
 * turns and runs with. All 4,930 sets of build 950 read to their last byte. -1 means it has none of that kind.
 */
function decodeBas(id, d) {
  const o = { id, stand: -1, walk: -1, run: -1, turn: [], standExtra: [] }, b = new Buf(d), one = () => b.bigsmartNull();
  const NAMED = { 2: 'crawl', 3: 'crawlBack', 4: 'crawlLeft', 5: 'crawlRight', 6: 'run', 7: 'runBack', 8: 'runLeft', 9: 'runRight' };
  while (b.left > 0) {
    const op = b.u8();
    if (op === 0) { o.complete = b.left === 0; break; }
    if (op === 1) { o.stand = one(); o.walk = one(); }
    else if (NAMED[op]) o[NAMED[op]] = one();
    else if (op === 26 || op === 54) b.skip(2);
    else if (op === 27) b.skip(13);
    else if (op === 28) b.skip(b.u8());
    else if (op === 29 || op === 31 || op === 34 || op === 37) b.u8();
    else if (op === 30 || op === 32 || op === 33 || op === 35 || op === 36 || (op >= 43 && op <= 45)) b.u16();
    else if (op >= 38 && op <= 42) { const v = one(); if (v >= 0 && !o.turn.includes(v)) o.turn.push(v); }
    else if (op >= 46 && op <= 51) { const v = one(); (o.other = o.other || {})[op] = v; }
    else if (op === 52) { for (let n = b.u8(); n > 0; n--) { const seq = one(), weight = b.u8(); b.u8(); o.standExtra.push({ seq, weight }); } }   // other ways of standing, and how often each is picked
    else if (op === 53) { /* a flag */ }
    else if (op === 55) b.skip(3);
    else if (op === 56) b.skip(7);
    else { o.stoppedAt = op; break; }
  }
  if (b.p > d.length) o.stoppedAt = 'past the end';
  return o;
}
const SLOT_NAMES = { 0: 'head', 1: 'cape', 2: 'neck', 3: 'weapon', 4: 'body', 5: 'shield', 7: 'legs', 9: 'hands', 10: 'feet', 12: 'ring', 13: 'ammo', 14: 'aura', 17: 'pocket' };

class Rs3 {
  constructor(dir, indexDir) { this.dir = dir; this.cache = new FlatCache(dir); this.indexDir = indexDir; this._tex = new Map(); }
  /** Short id of this cache (its folder and its item table), used to keep saved name lists apart. */
  key() {
    if (this._key) return this._key;
    let tag = ''; try { const st = fs.statSync(path.join(this.dir, '255', '19.dat')); tag = st.size + ':' + Math.round(st.mtimeMs); } catch { /* no item table */ }
    return (this._key = crypto.createHash('sha1').update(path.resolve(this.dir) + '|' + tag).digest('hex').slice(0, 10));
  }
  /**
   * Can the Studio read this cache? Reads a spread of items, then their models and textures, and says plainly what
   * works. Use it on any cache that is not build 950 before trusting a port from it.
   * Returns { folder, verdict: 'works' | 'partly' | 'no', summary, problems[], indexes, items, models, textures, particles }.
   */
  check() {
    const NEED = [[255, 'index tables'], [19, 'items'], [47, 'models'], [26, 'materials (which texture a surface uses)'], [53, 'textures'], [27, 'particles (cape effects)']], LATER = [[16, 'objects'], [18, 'NPCs']];
    const rep = { folder: this.dir, verdict: 'works', summary: '', problems: [], notes: [], indexes: {} }, has = (i) => fs.existsSync(path.join(this.dir, String(i)));
    for (const [i, what] of NEED.concat(LATER)) { let groups = null; if (i !== 255 && has(i)) { try { groups = this.cache.groupIds(i).length; } catch { groups = null; } } rep.indexes[i] = { holds: what, present: has(i), groups }; }
    for (const [i, what] of NEED) if (!rep.indexes[i].present) rep.problems.push(`Folder ${i} (${what}) is missing from the cache.`);
    for (const [i, what] of LATER) if (!rep.indexes[i].present) rep.notes.push(`Folder ${i} (${what}) is not there. Items port without it; the object and NPC tools will want it.`);
    let ids = []; try { ids = this.cache.groupIds(19).sort((a, b) => a - b); } catch (e) { rep.problems.push('The item list could not be read: ' + e.message); }
    const step = Math.max(1, Math.floor(ids.length / 30)), unknown = new Map(), pool = []; let read = 0, named = 0, stopped = 0;
    for (let k = 0; k < ids.length; k += step) {
      let files; try { files = this.cache.files(19, ids[k]); } catch (e) { stopped++; continue; }
      for (const [fid, d] of files) { read++; try { const o = decodeItem(ids[k] * 256 + fid, d); if (o.name) { named++; if (o.model >= 0) pool.push(o); } else if (o.stoppedAt !== undefined) { stopped++; unknown.set(o.stoppedAt, (unknown.get(o.stoppedAt) || 0) + 1); } } catch { stopped++; } }
    }
    rep.items = { groups: ids.length, read, named, notUnderstood: stopped, unknownCodes: [...unknown].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([code, times]) => ({ code, times })) };
    const want = [], every = Math.max(1, Math.floor(pool.length / 40));
    for (let k = 0; k < pool.length && want.length < 60; k += every) { want.push(pool[k].model); if (pool[k].male >= 0) want.push(pool[k].male); }
    const why = new Map(), versions = new Map(); let ok = 0, mats = 0, tex = 0;
    for (const id of want) {
      try { const m = this.model(id); ok++; versions.set(m.version, (versions.get(m.version) || 0) + 1);
        for (const mesh of m.meshes) if (mesh.material >= 0) { mats++; try { if (this.diffuse(mesh.material)) tex++; } catch { /* counted as not found */ } } }
      catch (e) { const r = e.message.replace(/\b\d+\b/g, 'N'); why.set(r, (why.get(r) || 0) + 1); }
    }
    rep.models = { tried: want.length, read: ok, failed: [...why].map(([reason, times]) => ({ reason, times })), formatVersions: Object.fromEntries(versions) };
    rep.textures = { surfacesTried: mats, texturesFound: tex };
    try { rep.particles = { emitters: this.cache.files(27, 0).size, effectors: this.cache.files(27, 1).size }; } catch { rep.particles = null; rep.notes.push('Particle definitions could not be read: capes port without their effects.'); }
    if (read && stopped / read > 0.1) rep.problems.push(`${stopped} of ${read} item definitions tested use codes this Studio does not know (${rep.items.unknownCodes.map((u) => u.code).join(', ')}): this build stores items differently.`);
    if (want.length && ok / want.length < 0.9) rep.problems.push(`${want.length - ok} of ${want.length} test models could not be read (${rep.models.failed.map((f) => `${f.reason}: ${f.times}`).join('; ')}).`);
    if (mats && tex / mats < 0.6) rep.notes.push(`Only ${tex} of ${mats} textured surfaces had a readable texture: colours will come from vertex colours alone and may look flat.`);
    const fatal = !named || !ok || rep.problems.some((p) => /Folder (255|19|47) /.test(p));
    rep.verdict = fatal ? 'no' : rep.problems.length ? 'partly' : 'works';
    rep.summary = fatal ? 'The Studio cannot port from this cache.' : rep.verdict === 'partly' ? 'The Studio reads part of this cache. Read the problems before trusting a port.'
      : `This cache works: ${named} named items in the sample, ${ok} of ${want.length} test models read, ${tex} of ${mats} textures found.`;
    return rep;
  }
  modelBytes(id) { return this.cache.group(47, id); }
  /** One RS3 model, or several joined as RS3 joins a creature's models (give a list: [37467, 37442]). */
  model(id) {
    if (Array.isArray(id)) return joinModels(id.map((one) => this.model(one)));
    const d = this.modelBytes(id); if (!d) throw new Error('RS3 model ' + id + ' is not in the cache'); return decodeModel(d);
  }
  /** An RS3 NPC's definition (see decodeNpc), or null. */
  npc(id) { const d = this.cache.file(18, id >>> 7, id & 127); return d ? decodeNpc(id, d) : null; }
  /** An RS3 stand / walk / run animation set (see decodeBas), or null. */
  bas(id) { const d = id >= 0 ? this.cache.file(2, 32, id) : null; return d ? decodeBas(id, d) : null; }
  /** Name index of every RS3 NPC ([id, name, combat level, size]); built once, then cached on disk. */
  npcIndex() {
    if (this._npcs) return this._npcs;
    const file = this.indexDir ? path.join(this.indexDir, `rs3-npcs-${this.key()}.json`) : null;
    if (file && fs.existsSync(file)) { try { return (this._npcs = JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { /* rebuild */ } }
    const out = [];
    for (const g of this.cache.groupIds(18).sort((a, b) => a - b)) {
      for (const [fid, d] of this.cache.files(18, g)) { try { const o = decodeNpc(g * 128 + fid, d); if (o.name && o.name !== 'null') out.push([o.id, o.name, o.combat, o.size]); } catch { /* skip unreadable */ } }
    }
    if (file) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(out)); }
    return (this._npcs = out);
  }
  searchNpcs(text, limit = 60) {
    const words = String(text || '').trim().toLowerCase().split(/\s+/).filter(Boolean), out = [];
    for (const [id, name, combat, size] of this.npcIndex()) { if (out.length >= limit) break; const n = name.toLowerCase(); if (words.length && words.every((w) => n.includes(w))) out.push({ id, name, combat, size }); }
    return out;
  }
  item(id) { const d = this.cache.file(19, id >> 8, id & 255); return d ? decodeItem(id, d) : null; }
  materials() { return this._mats || (this._mats = this.cache.files(26, 0)); }
  /**
   * What a material says about itself: { version, diffuse, normal, alpha: 'opaque' | 'blend' | 'cutout' | 'unknown',
   * glossy, colour (its own average colour, game number) }.
   * alpha matters a great deal: on an OPAQUE material the texture's alpha channel is a gloss map, not see-through.
   * Reading it as see-through once removed a boss's face, teeth and claws (Vorago, model 86771).
   * Layout of a version-0 material, worked out on build 950: [0] version, [6] texture flags (1 diffuse, 8 normal),
   * one u32 per texture, 1 byte, u16, u16 flags (0x10: two floats follow, the gloss settings), then four bytes
   * of which the THIRD is the alpha mode (0 opaque, 1 cut-out, 2 blended). The last two bytes are the average colour.
   */
  materialInfo(id) {
    const d = id >= 0 ? this.materials().get(id) : null;
    if (!d) return null;
    const out = { id, version: d[0], diffuse: -1, normal: -1, alpha: 'unknown', glossy: false, colour: d.length >= 2 ? (d[d.length - 2] << 8) | d[d.length - 1] : 0 };
    if (d[0] !== 0) { const off = 8; out.diffuse = (d[off] << 8) | d[off + 1]; return out; }
    const tf = d[6]; let p = 7; const u32 = () => { const v = ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0; p += 4; return v; };
    if (tf & 1) out.diffuse = u32();
    // Texture flag 2 (floors, walls and other scenery materials: flags 3 and 11) was worked out on the Angel of
    // Death's arena, 28 Nov 2026: such a material still carries ONE companion texture after the diffuse one, and one
    // extra float (a texture scale: 1.0, 1.25) after the flags word. Fifteen materials of that arena read cleanly
    // this way and their alpha modes agree with how RS3 draws them (floors and walls opaque, the rune circles cut out).
    if (tf & 0x0a) out.normal = u32();
    if (tf & ~0x0b) return out;                                // a texture slot this reader has not seen: say unknown, do not guess
    p += 3; const f2 = (d[p] << 8) | d[p + 1]; p += 2;
    if (f2 & ~0x1d) return out;
    if (tf & 2) { out.scale = new DataView(d.buffer, d.byteOffset + p, 4).getFloat32(0, false); p += 4; }
    if (f2 & 0x10) { out.glossy = true; p += 8; }
    const mode = d[p + 2];
    out.alpha = mode === 0 ? 'opaque' : mode === 1 ? 'cutout' : mode === 2 ? 'blend' : 'unknown';
    return out;
  }
  /** Diffuse texture of a material as { width, height, data RGBA }, or null. */
  diffuse(materialId) {
    const d = materialId >= 0 ? this.materials().get(materialId) : null;
    if (!d) return null;
    const off = d[0] === 1 ? 8 : 9, tid = (d[off] << 8) | d[off + 1];
    if (this._tex.has(tid)) return this._tex.get(tid);
    let img = null;
    try { const raw = this.cache.group(53, tid); if (raw && raw[5] === 0x89 && raw[6] === 0x50) { img = png.decode(raw.subarray(5)); img.id = tid; } } catch { img = null; }
    this._tex.set(tid, img);
    return img;
  }
  /** Name index of every RS3 item ([id, name, slot, hasWornModel]); built once, then cached on disk. */
  itemIndex() {
    if (this._items) return this._items;
    const file = this.indexDir ? path.join(this.indexDir, `rs3-items-${this.key()}.json`) : null;   // one name list per cache, so swapping caches never shows stale names
    if (file && fs.existsSync(file)) { try { return (this._items = JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { /* rebuild */ } }
    const out = [];
    for (const g of this.cache.groupIds(19).sort((a, b) => a - b)) {
      for (const [fid, d] of this.cache.files(19, g)) {
        try { const o = decodeItem(g * 256 + fid, d); if (o.name) out.push([o.id, o.name, o.slot, (o.male >= 0 || o.female >= 0) ? 1 : 0, o.model >= 0 ? 1 : 0]); } catch { /* skip unreadable */ }
      }
    }
    if (file) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(out)); }
    return (this._items = out);
  }
  searchItems(text, limit = 80) {
    const q = String(text || '').trim().toLowerCase(), words = q.split(/\s+/).filter(Boolean), out = [];
    if (/^\d+$/.test(q)) { const it = this.item(+q); if (it && it.name) out.push({ id: it.id, name: it.name, slot: SLOT_NAMES[it.slot] || null, worn: it.male >= 0 || it.female >= 0 }); }
    for (const [id, name, slot, worn, ground] of this.itemIndex()) {
      if (out.length >= limit) break;
      const n = name.toLowerCase();
      if (words.length && words.every((w) => n.includes(w)) && ground) out.push({ id, name, slot: SLOT_NAMES[slot] || null, worn: !!worn });
    }
    return out.sort((a, b) => (b.worn - a.worn) || (a.name.length - b.name.length));
  }
}
module.exports = { Rs3, decodeModel, decodeItem, decodeNpc, decodeBas, joinModels, rint, SLOT_NAMES };
