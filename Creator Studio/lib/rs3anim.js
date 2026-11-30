'use strict';
// RS3 "legacy" (frame-based) animations, read straight from an RS3 flat-file cache and turned into the game's
// custom animation rows (data/definitions/custom-seqs.json). Many RS3 creatures still use this system next to the
// newer skeletal one: every Vorago sequence in build 950 does.
//
// Where things are in the cache (checked on build 950):
//   sequence   index 20, group = id >> 7, file = id & 127
//   frame      index 48, group = frame >>> 16, file = frame & 0xffff      (a 2016-era cache keeps them in index 0)
//   frame base index 1,  group = base id   (the skeleton: a list of transforms, each moving a set of vertex labels)
// Formats are the OSRS ones with wider counts:
//   sequence   opcodes; opcode 1 = u16 n, n x u16 frame length (20 ms cycles), n x u16 frame file, n x u16 frame group
//   frame      u8 version (2), u16 base id, u16 n (OSRS: u8), n x u8 flags, then the values for each set flag bit:
//              one signed smart each, EXCEPT that build 950 stores every turn (type 2) as two smarts, sine and cosine
//              x 16384, with the x axis turning the other way. A 2016-era cache stores a turn as one smart.
//              Build 950 also stores every value of a type-7 transform (a colour change, which the game does not
//              have) as two smarts. Measured on the Kalphite King's skeleton 3727, 28 Nov 2026: with one smart each,
//              20 of his 48 animations had frames that did not read to their end; every one of those frames set a
//              type-7 transform, and what was left over was exactly one more smart per type-7 value. The values are
//              read past and not used.
//   base       u16 n (OSRS: u8), n x u8 type, n x u8 actor flag, n x u16 mask, n x smart label count, labels as smarts
// Units: a turn is written out in steps of 1/4096 of a circle (OSRS: 1/256). The custom base row carries
// rotationDivisor 16 and the game client divides, so nothing is lost. This was measured, not assumed: the sine/cosine
// pairs of build 950 give the real angle, and it is exactly the old one-smart value x 2 pi / 4096. (Vorago was first
// ported with divisor 64, which played every turn at a quarter of its size.)
// Moves (type 1) and pivot offsets (type 0) are in RS3 MODEL units, with down positive: the same numbers as an RS3
// model's own points, which are four to a game unit. A converted model is RS3 position / 4, so every move is divided
// by 4 too (MOVE_UNITS). Until 28 Nov 2026 they were written as they stand, on the belief that frames kept the old
// units: every whole-body move was played four times too far. What proved it: the Volatile rootling's model hangs
// 1,973 RS3 units below its own origin and every one of its animations lifts it by exactly 1,972 (its base lands on
// the ground); Solak's walk sways him 307 each way, which is 0.6 of a tile in RS3 units and 2.4 tiles in game units;
// Vorago's model sits 181 RS3 units behind its centre and all his animations move him 136 forward.
// Only types 0 (pivot), 1 (move), 2 (turn), 3 (scale) and 5 (see-through) exist in the game client. RS3's other types
// (7, 8, 9, 10: colour and particle-emitter transforms) are written as an unused type-5 slot and frames never set them.
const { Buf } = require('./buf');

const ROTATION_DIVISOR = 16, STEPS = 4096, MOVE_UNITS = 4;
const FLAG_OPS = new Set([14, 15, 16, 18]), U8_OPS = new Set([5, 8, 9, 10, 11, 22]), U16_OPS = new Set([2, 6, 7, 23, 24]);

function decodeSeq(id, d) {
  const b = new Buf(d), out = { id, lengths: [], frames: [], priority: null, ops: [] };
  while (b.left > 0) {
    const op = b.u8();
    if (op === 0) break;
    out.ops.push(op);
    if (op === 1) {
      const n = b.u16(), lo = [], hi = [];
      for (let i = 0; i < n; i++) out.lengths.push(b.u16());
      for (let i = 0; i < n; i++) lo.push(b.u16());
      for (let i = 0; i < n; i++) hi.push(b.u16());
      out.frames = hi.map((h, i) => h * 65536 + lo[i]);
      break;                                       // everything after the frame list (sounds, parameters) is not needed
    }
    if (FLAG_OPS.has(op)) continue;
    if (U8_OPS.has(op)) { const v = b.u8(); if (op === 5) out.priority = v; continue; }
    if (U16_OPS.has(op)) { b.u16(); continue; }
    if (op === 3) { b.skip(b.u8()); continue; }
    if (op === 19) { b.skip(2); continue; }
    if (op === 20) { b.skip(5); continue; }
    throw new Error(`RS3 sequence ${id}: code ${op} comes before the frame list and this reader does not know its size`);
  }
  out.ticks = out.lengths.reduce((a, v) => a + v, 0);
  return out;
}
function decodeBase(d) {
  // A few bases of build 950 begin with ffff and a version byte (5), and the same list follows. The skeleton every
  // human-shaped RS3 creature shares is one of them (base 0: 11,690 animations, a third of all NPCs), and after its
  // list it also carries the bones of RS3's newer bone animation, which frame animation does not use. Found
  // 29 Nov 2026: read without the three bytes, the count came out as 65,535 and all four such bases were refused.
  const marked = d.length > 5 && d[0] === 0xff && d[1] === 0xff, body = marked ? d.subarray(3) : d;
  const b = new Buf(body), n = b.u16(), types = [], labels = [];
  for (let i = 0; i < n; i++) types.push(b.u8());
  b.skip(n);                                         // actor flags
  b.skip(n * 2);                                     // masks
  const counts = []; for (let i = 0; i < n; i++) counts.push(b.smart());
  for (let i = 0; i < n; i++) { const l = []; for (let k = 0; k < counts[i]; k++) l.push(b.smart()); labels.push(l); }
  // After the labels build 950 adds a few zero bytes. A marked base may have a bone list there instead: a count that
  // is not zero, then the bones. Anything else left over means a layout this reader does not know.
  const over = body.length - b.p, rest = over > 0 ? body.subarray(b.p) : null;
  const zeros = over >= 0 && over <= 16 && !(rest && rest.some((v) => v !== 0)), bones = marked && over > 2 && ((rest[0] << 8) | rest[1]) > 0;
  if (!zeros && !bones) throw new Error(`RS3 frame base: ${over} bytes left over, the layout is not the one this reader knows`);
  return { types, labels };
}
/**
 * One frame as { version, base, flags[], values[], pairs } where values[i] is [x|null, y|null, z|null], turns already
 * in 1/4096 steps in the game's own direction. types: the base's transform types (needed to know which values are turns).
 */
function decodeFrame(d, types) {
  const version = d[0], base = (d[1] << 8) | d[2], n = (d[3] << 8) | d[4], flags = Array.from(d.subarray(5, 5 + n));
  const read = (pairs, colourPairs) => {
    const v = new Buf(d.subarray(5 + n)), values = [];
    for (let i = 0; i < n; i++) values.push([1, 2, 4].map((bit, axis) => {
      if (!(flags[i] & bit)) return null;
      if (colourPairs && types[i] === 7) { v.smart2(); v.smart2(); return 0; }   // a colour change: two smarts, not used
      if (pairs && types[i] === 2) { const sin = v.smart2(), cos = v.smart2(), steps = Math.round(Math.atan2(sin, cos) * STEPS / (2 * Math.PI)); return axis === 0 ? -steps : steps; }
      return v.smart2();
    }));
    return v.left === 0 ? values : null;
  };
  const attempt = (a, b) => { try { return read(a, b); } catch { return null; } };   // a wrong layout may also run past the end
  const paired = attempt(true, false) || (types.includes(7) ? attempt(true, true) : null), values = paired || attempt(false, false);
  if (!values) throw new Error('RS3 frame: the values do not fill the frame exactly in any known layout (one smart per value; sine and cosine for turns; the same with two smarts for a colour change)');
  return { version, base, flags, values, pairs: !!paired };
}
const INERT = (t) => !(t === 0 || t === 1 || t === 2 || t === 3 || t === 5);
const smart2 = (v) => (v >= -64 && v < 64 ? [v + 64] : [((v + 49152) >> 8) & 255, (v + 49152) & 255]);

class Rs3Anims {
  /** rs3: an Rs3 (lib/rs3.js). */
  constructor(rs3) { this.rs3 = rs3; this.c = rs3.cache; this._bases = new Map(); }
  seq(id) { const d = this.c.file(20, id >>> 7, id & 127); return d ? decodeSeq(id, d) : null; }
  frameBytes(fid) { const d = this.c.file(48, Math.floor(fid / 65536), fid % 65536); if (!d) throw new Error(`RS3 frame ${fid} is not in the cache (index 48, group ${Math.floor(fid / 65536)})`); return d; }
  frame(fid) { const d = this.frameBytes(fid); return decodeFrame(d, this.base((d[1] << 8) | d[2]).types); }
  base(id) {
    if (!this._bases.has(id)) { const d = this.c.group(1, id); if (!d) throw new Error(`RS3 frame base ${id} is not in the cache (index 1)`); this._bases.set(id, decodeBase(d)); }
    return this._bases.get(id);
  }
  /** What a sequence is: frames, length, the skeleton it moves. kind: 'legacy' | 'skeletal' | 'empty' | null (not there). */
  info(id) {
    const s = this.seq(id); if (!s) return null;
    if (!s.frames.length) return { id, kind: s.ops.includes(1) ? 'empty' : 'skeletal', frames: 0, ticks: 0, note: 'no legacy frames: this sequence uses the newer skeletal system, which the Studio cannot convert yet' };
    const f = this.frameBytes(s.frames[0]), baseId = (f[1] << 8) | f[2], base = this.base(baseId);
    return { id, kind: 'legacy', frames: s.frames.length, ticks: s.ticks, seconds: +(s.ticks * 0.02).toFixed(2), skeleton: baseId, transforms: base.types.length, turnsStoredAs: decodeFrame(f, base.types).pairs ? 'sine and cosine (build 950 style)' : 'one number (2016 style)', priority: s.priority };
  }
  /** Every sequence in the same cache groups that moves this skeleton. groups: sequence groups to look in (id >> 7). */
  onSkeleton(baseId, groups) {
    const out = [];
    for (const g of groups) { let files; try { files = this.c.files(20, g); } catch { continue; }
      for (const [f] of files) { const id = g * 128 + f; try { const i = this.info(id); if (i && i.skeleton === baseId) out.push(i); } catch { /* frames missing */ } } }
    return out.sort((a, b) => a.id - b.id);
  }
  /**
   * Skeletons bigger than the game's format. The game holds 255 transforms in a skeleton and bone labels 0 to 255 on a
   * model; the Angel of Death's RS3 skeleton has 273 transforms and labels up to 258. Nothing is thrown away that she
   * uses: (1) her labels are renumbered (setLabelMap), (2) each animation only needs the transforms it moves, so the
   * animations are shared out over several skeleton rows, each with at most 255 (needOf, setKept).
   *
   * needOf: the transforms one sequence needs, by RS3 index: every turn, move and scale it sets on a bone label the
   * model carries (modelLabels, a Set; without it, all of them), plus the pivot each of those turns about. A frame
   * that names a turn without its pivot makes the game look back for the nearest pivot (type 0) before it, so that
   * one is kept; order is never changed, so it stays the nearest.
   * live: count only the transforms that change something in at least one frame. A turn or a move of nothing, or a
   * resize to the same size, does nothing whether it is written or not, so it can be left out. Used only when an
   * animation does not fit a skeleton row otherwise (Kree'arra's 19905 sets 256 transforms and 12 never do anything).
   */
  needOf(baseId, seqId, modelLabels, live) {
    const b = this.base(baseId), need = new Set(), set = this.setBy(baseId, seqId);
    if (!set) return need;
    for (const i of (live ? set.live : set.all)) if (!modelLabels || b.labels[i].some((l) => modelLabels.has(l))) need.add(i);
    for (const i of [...need]) for (let j = i - 1; j >= 0; j--) if (b.types[j] === 0) { need.add(j); break; }
    return need;
  }
  /**
   * The transforms a sequence sets in any of its frames, whatever the model: { all, live } (RS3 indexes; turns, moves,
   * scales and see-through only, no pivots). Read once for a sequence and kept, because every creature on a shared
   * skeleton asks about the same animations (thousands of human NPCs stand with the same few).
   */
  setBy(baseId, seqId) {
    const k = baseId + ':' + seqId, memo = this._setBy || (this._setBy = new Map());
    if (memo.has(k)) return memo.get(k);
    const b = this.base(baseId), s = this.seq(seqId);
    if (!s) { memo.set(k, null); return null; }
    const all = new Set(), lively = new Set();
    for (const fid of s.frames) { const f = this.frame(fid); if (f.base !== baseId) continue;
      f.flags.forEach((flag, i) => { if (!flag || INERT(b.types[i]) || b.types[i] === 0) return; all.add(i);
        if (f.values[i].some((v) => v !== null && v !== (b.types[i] === 3 ? 128 : 0))) lively.add(i); }); }
    const out = { all: [...all], live: [...lively] }; memo.set(k, out);
    return out;
  }
  /** The transforms (RS3 indexes) that skeleton row `rowId` is written with. Without this a row holds all of them. */
  setKept(rowId, indices) { (this._keep || (this._keep = new Map())).set(rowId, [...indices].sort((x, y) => x - y)); }
  kept(baseId, rowId) { return (this._keep && this._keep.get(rowId)) || this.base(baseId).types.map((_, i) => i); }
  /** Renumbers bone labels for a skeleton whose labels go above 255: a Map from RS3 label to game label (0 to 255). */
  setLabelMap(baseId, map) { (this._labels || (this._labels = new Map())).set(baseId, map); }
  /** The RS3 base in the game's own base format (a custom "base" row's data). Needs at most 255 transforms and labels under 256. */
  osrsBase(baseId, rowId) {
    const b = this.base(baseId), keep = this.kept(baseId, rowId), n = keep.length, map = this._labels && this._labels.get(baseId);
    if (n > 255) throw new Error(`RS3 skeleton ${baseId} has ${b.types.length} transforms${n !== b.types.length ? ` (${n} of them needed here)` : ''}; the game's format holds 255`);
    // a map may give several RS3 labels one number (labels the skeleton always moves together): each number is written once
    const labels = keep.map((i) => (map ? [...new Set(b.labels[i].filter((l) => map.has(l)).map((l) => map.get(l)))] : b.labels[i]));
    for (const l of labels) if (l.length > 255 || l.some((v) => v > 255)) throw new Error(`RS3 skeleton ${baseId} uses a vertex label above 255, which a game model cannot carry`);
    const out = [n, ...keep.map((i) => (INERT(b.types[i]) ? 5 : b.types[i])), ...labels.map((l) => l.length)];
    for (const l of labels) out.push(...l);
    return Buffer.from(out);
  }
  /** One RS3 frame in the game's frame format, on custom base `customBaseId`. */
  osrsFrame(fid, customBaseId) {
    const f = this.frame(fid), base = this.base(f.base), keep = this.kept(f.base, customBaseId).filter((i) => i < f.flags.length);
    const head = [customBaseId >> 8, customBaseId & 255, keep.length], vals = [];
    for (const i of keep) {
      const flag = INERT(base.types[i]) ? 0 : f.flags[i];
      head.push(flag);
      const move = base.types[i] === 0 || base.types[i] === 1;   // a move or a pivot offset: RS3 model units -> game units
      [1, 2, 4].forEach((bit, a) => { if (flag & bit) vals.push(...smart2(move ? Math.round(f.values[i][a] / MOVE_UNITS) : f.values[i][a])); });
    }
    return Buffer.from(head.concat(vals));
  }
  /**
   * A sequence as a custom-seqs.json row. opt: { id (the game animation id), base (custom base row id), template (a game
   * animation whose settings it borrows), name, step (keep every step-th frame; the skipped frames' time is added to
   * the kept one, and the game client blends between frames) }.
   */
  toRow(seqId, opt) {
    const s = this.seq(seqId); if (!s || !s.frames.length) throw new Error(`RS3 sequence ${seqId} has no legacy frames`);
    const step = Math.max(1, opt.step || 1), idx = [];
    for (let i = 0; i < s.frames.length; i += step) idx.push(i);
    if (idx[idx.length - 1] !== s.frames.length - 1) idx.push(s.frames.length - 1);        // always end on the real last pose
    const frames = idx.map((i) => this.osrsFrame(s.frames[i], opt.base).toString('base64'));
    const lengths = idx.map((i, k) => s.lengths.slice(i, k + 1 < idx.length ? idx[k + 1] : s.frames.length).reduce((a, v) => a + v, 0));
    const row = { id: opt.id, template: opt.template };
    if (opt.name) row.name = opt.name;
    row.frameLengths = lengths; row.frames = frames;
    return row;
  }
  /** A custom base row for an RS3 skeleton. */
  /**
   * A custom base row for an RS3 skeleton. moveUnits says its animations' moves are already in game units (RS3's
   * divided by MOVE_UNITS): a row without it was written before 28 Nov 2026 and moves four times too far.
   */
  baseRow(baseId, rowId) { return { kind: 'base', id: rowId, data: this.osrsBase(baseId, rowId).toString('base64'), rotationDivisor: ROTATION_DIVISOR, rs3Skeleton: baseId, moveUnits: MOVE_UNITS }; }
}
/**
 * One game frame (base64, as custom-seqs.json holds it) with every move and pivot offset divided by `by`: the repair
 * for animations converted before moves were put into game units. baseData: the custom base row's data (base64),
 * which says which transforms are moves.
 */
function rescaleMoves(frame64, baseData, by) {
  const base = Buffer.from(baseData, 'base64'), types = Array.from(base.subarray(1, 1 + base[0]));
  const d = Buffer.from(frame64, 'base64'), n = d[2], flags = Array.from(d.subarray(3, 3 + n)), v = new Buf(d.subarray(3 + n)), vals = [];
  for (let i = 0; i < n; i++) { const move = types[i] === 0 || types[i] === 1; for (const bit of [1, 2, 4]) if (flags[i] & bit) { const x = v.smart2(); vals.push(...smart2(move ? Math.round(x / by) : x)); } }
  if (v.left !== 0) throw new Error('a frame of this animation does not read to its end: not repaired');
  return Buffer.concat([d.subarray(0, 3 + n), Buffer.from(vals)]).toString('base64');
}
module.exports = { Rs3Anims, decodeSeq, decodeBase, decodeFrame, rescaleMoves, ROTATION_DIVISOR, MOVE_UNITS };
