// The RS3 bosses tab (lib/rs3boss.js), checked on a made-up RS3 cache held in memory (no real cache needed):
//   1. a frame that sets a colour-change transform (type 7: two smarts a value in build 950) reads to its end, and the
//      colour change is not carried into the game frame
//   2. bone labels a skeleton always moves together take one number, and a skeleton row names each number once
//   3. the index files every sequence under the skeleton its first frame moves, a little at a time, and is kept
//   4. a creature is put in its group by its own stand: frame animation works, bone animation does not yet
//   5. a creature's list is its named animations first, then the rest of its skeleton; one with a frame that does not
//      read is left out and said; one with no plain stand stands with its first "other way of standing"
//   6. its recipe: free ids from 62000, no Attack option without an attack animation, a combat line with one, and a
//      creature ported before keeps every id it was given
//   7. the game's two limits: an animation that moves more than 255 transforms at once is left out and the creature
//      "works in part" (one whose extra transforms never change anything is kept); a model with more bones than 255
//      numbers can hold, even counting the ones that always move together as one, is "not yet"; the list remembers both
//   8. a creature's view (its model, what was found, its animations) is kept on disk and read back, and a view made
//      by other code than the code running is not used
//   9. a skeleton that begins ffff and a version byte reads like any other, with or without RS3's bone list after it
//      (the human skeleton is one: until it read, a third of all RS3 NPCs could not be shown)
//  10. a creature RS3 gives no animation is shown and ported as its model stands: no skeleton, no animations
//  11. every NPC of the cache is sorted once, in steps, and listed in groups with counts; a pet is an NPC the cache
//      marks as one, and a second NPC that looks the same is left out of the pets list
//   node test/rs3boss/run.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { decodeFrame, decodeBase, Rs3Anims } = require('../../lib/rs3anim');
const { labelGroups } = require('../../lib/bossport');
const B = require('../../lib/rs3boss');
let n = 0; const ok = (what) => { n++; console.log('ok  ' + what); };
const u16 = (v) => [(v >> 8) & 255, v & 255], smart = (v) => (v < 128 ? [v] : u16(v + 32768)), signed = (v) => (v >= -64 && v < 64 ? [v + 64] : u16(v + 49152));
const big = (v) => (v < 32768 ? u16(v) : [0x80 | (v >>> 24), (v >> 16) & 255, (v >> 8) & 255, v & 255]), str = (s) => [...Buffer.from(s, 'latin1'), 0];

// ---- made-up cache pieces, in RS3's own layouts (lib/rs3anim.js says where each was worked out)
const baseBytes = (types, labels) => Buffer.from([...u16(types.length), ...types, ...types.map(() => 0), ...types.flatMap(() => [0, 0]), ...labels.flatMap((l) => smart(l.length)), ...labels.flatMap((l) => l.flatMap(smart))]);
/** A build-950 frame: turns as sine and cosine (x 16383 here, so a whole one still fits a two-byte smart); type7Pairs says whether a colour change takes two smarts a value. */
function frameBytes(baseId, types, set, type7Pairs) {
  const flags = types.map((_, i) => (set[i] ? 7 : 0)), vals = [];
  types.forEach((t, i) => { if (!set[i]) return; for (const v of set[i]) { if (t === 2) { const a = v * 2 * Math.PI / 4096; vals.push(...signed(Math.round(Math.sin(a) * 16383)), ...signed(Math.round(Math.cos(a) * 16383))); } else if (t === 7 && type7Pairs) vals.push(...signed(v), ...signed(0)); else vals.push(...signed(v)); } });
  return Buffer.from([2, ...u16(baseId), ...u16(types.length), ...flags, ...vals]);
}
const seqBytes = (frames, len) => Buffer.from([1, ...u16(frames.length), ...frames.map(() => u16(len)).flat(), ...frames.map((f) => u16(f % 65536)).flat(), ...frames.map((f) => u16(Math.floor(f / 65536))).flat(), 0]);
const boneSeq = Buffer.from([25, 0, 1, 0]);   // code 25 before any frame list: RS3's newer bone animation
const npcBytes = (name, models, bas, extra) => Buffer.from([1, models.length, ...models.flatMap(big), 2, ...str(name), 12, 3, 31, ...str('Attack'), 95, ...u16(500), 100, 40, 127, ...u16(bas), ...(extra || []), 0]);
const basBytes = (stand, walk, extras) => Buffer.from([1, ...u16(stand), ...u16(walk), ...(extras && extras.length ? [52, extras.length, ...extras.flatMap((s) => [...u16(s), 50, 0])] : []), 0]);

// ---- 1. a frame with a colour change
{
  const types = [0, 2, 1, 7], set = [[10, 20, 30], [512, -256, 100], [8, -40, 4], [3, 0, 5]];
  const f = decodeFrame(frameBytes(900, types, set, true), types);
  assert.strictEqual(f.pairs, true); assert.deepStrictEqual(f.values[2], [8, -40, 4], 'the move before the colour change');
  assert.deepStrictEqual(f.values[1].map(Math.abs), [512, 256, 100], 'the turn, read back from its sine and cosine');
  const types2 = [0, 7, 2, 1], set2 = [[1, 2, 3], [9, 9, 9], [1024, 0, -700], [40, -80, 120]];   // the colour change in the MIDDLE: what follows must still line up
  const g = decodeFrame(frameBytes(900, types2, set2, true), types2);
  assert.deepStrictEqual(g.values[3], [40, -80, 120], 'the values after a colour change are read from the right place');
  const plain = decodeFrame(frameBytes(900, [0, 2, 1], [[1, 2, 3], [100, 200, 300], [4, 5, 6]], true), [0, 2, 1]);
  assert.deepStrictEqual(plain.values[2], [4, 5, 6]);
  // in the game frame the colour change is switched off and takes no bytes
  const A = new Rs3Anims({ cache: {} }); A.frame = () => g; A.base = () => ({ types: types2, labels: [[1], [1], [1], [1]] });
  const out = A.osrsFrame(1, 65440);
  assert.deepStrictEqual([...out.subarray(3, 7)], [7, 0, 7, 7], 'the colour change is flagged off in the game frame');
  ok('a frame with a colour change (type 7, two smarts a value) reads to its end, wherever it sits, and the game frame leaves it out');
}

// ---- 2. bone labels that always move together
{
  const base = { types: [0, 2, 0, 2, 7, 1], labels: [[1, 2, 3], [1, 2, 3], [4, 5], [4], [1, 4, 5], [1, 2, 3, 4, 5]] };
  const g = labelGroups(base, new Set([0, 1, 2, 3, 4, 5]), null);
  assert.strictEqual(g.map.get(1), g.map.get(2)); assert.strictEqual(g.map.get(2), g.map.get(3), 'labels 1, 2 and 3 are named by the same transforms: one bone');
  assert.notStrictEqual(g.map.get(4), g.map.get(5), 'label 4 is turned alone by one transform, so it stays apart from 5');
  assert.strictEqual(g.map.get(0), 0); assert.strictEqual(g.count, 3, 'the colour change (type 7) is no reason to keep labels apart');
  const used = labelGroups(base, new Set([0, 1, 2, 3, 4, 5]), new Set([0, 1, 2, 5]));
  assert.strictEqual(used.map.get(4), used.map.get(5), 'going only by the transforms an animation list uses, 4 and 5 are one bone'); assert.strictEqual(used.count, 2);
  const A = new Rs3Anims({ cache: {} }); A.base = () => base; A.setLabelMap(77, g.map);
  const row = A.osrsBase(77, 65440), counts = [...row.subarray(1 + 6, 1 + 12)];
  assert.deepStrictEqual(counts, [1, 1, 2, 1, 3, 3], 'a skeleton row names each number once, however many RS3 labels share it');
  const never = labelGroups({ types: [2], labels: [[1]] }, new Set([0, 1, 8, 9]), null);
  assert.strictEqual(never.map.get(8), 0); assert.strictEqual(never.map.get(9), 0, 'labels no transform ever names are "no bone"');
  ok('labels a skeleton always moves together take one number; labels nothing moves are "no bone"; a row names each number once');
}

// ---- a made-up cache: four skeletons, five creatures
const types = [0, 2, 1], labels = [[1], [1], [1, 2]];
const groups20 = new Map(), groups48 = new Map(), put = (m, g, f, d) => { if (!m.has(g)) m.set(g, new Map()); m.get(g).set(f, d); };
const bases = new Map([[500, { types, labels }], [501, { types, labels }]]);
const PLAIN = [[1, 2, 3], [100, 0, 0], [4, 8, 12]];
/** One sequence and its frames. opt: { set: what each frame sets (default: everything, the same in each), broken: its second frame does not read }. */
const seq = (id, frames, base, opt) => { opt = opt || {}; put(groups20, id >> 7, id & 127, seqBytes(frames, 5));
  frames.forEach((f, i) => put(groups48, Math.floor(f / 65536), f % 65536, opt.broken && i === 1 ? Buffer.from([2, ...u16(base), ...u16(3), 7, 7, 7, 64]) : frameBytes(base, bases.get(base).types, opt.set || PLAIN, true))); };
// skeleton 500: the "King" (stand 1000, walk 1001, three more: 1002, 1003 and 1010 with one frame that does not read)
seq(1000, [65536 * 10 + 0, 65536 * 10 + 1], 500); seq(1001, [65536 * 11 + 0], 500); seq(1002, [65536 * 12 + 0, 65536 * 12 + 1], 500); seq(1003, [65536 * 13 + 0], 500); seq(1010, [65536 * 14 + 0, 65536 * 14 + 1], 500, { broken: true });
// skeleton 501: the "Dragon" has no plain stand, only two other ways of standing (1100, 1101) and a walk (1102)
seq(1100, [65536 * 20 + 0], 501); seq(1101, [65536 * 21 + 0], 501); seq(1102, [65536 * 22 + 0], 501);
put(groups20, 1200 >> 7, 1200 & 127, boneSeq);   // the "Colossus" stands with a bone animation
// skeleton 502: the "Twins", 150 joints (a pivot and a turn each: 300 transforms, more than a skeleton row holds)
bases.set(502, { types: Array.from({ length: 300 }, (_, i) => (i % 2 ? 2 : 0)), labels: Array.from({ length: 300 }, (_, i) => [1 + (i >> 1)]) });
const turns = (n, still) => Array.from({ length: 300 }, (_, i) => (i % 2 && (i >> 1) < n ? ((i >> 1) < (still || 0) ? [0, 0, 0] : [200, 0, -100]) : undefined));
seq(1300, [65536 * 30 + 0], 502, { set: turns(50) });        // its stand: 50 joints
seq(1301, [65536 * 31 + 0], 502, { set: turns(150) });       // every joint turns: 300 transforms at once
seq(1302, [65536 * 32 + 0], 502, { set: turns(150, 60) });   // every joint is written, but 60 of them never turn
// skeleton 503: the "Serpent", 300 bones told apart by nine turns (bone k is in turn j when bit j of k is set)
bases.set(503, { types: [0, 2, 2, 2, 2, 2, 2, 2, 2, 2], labels: [[1]].concat(Array.from({ length: 9 }, (_, j) => Array.from({ length: 300 }, (_, k) => k + 1).filter((k) => k & (1 << j)))) });
seq(1400, [65536 * 40 + 0], 503, { set: [[0, 0, 0]].concat(Array.from({ length: 9 }, () => [50, 0, 0])) });
const npcs = new Map([[1, npcBytes('The King', [70], 1)], [2, npcBytes('The Dragon', [71], 2)], [3, npcBytes('The Colossus', [72], 3)], [4, npcBytes('The Twins', [73], 4)], [5, npcBytes('The Serpent', [74], 5)]]);
const NONE = 32767;   // "it has none of that kind" in an animation set
const sets = new Map([[1, basBytes(1000, 1001)], [2, basBytes(NONE, 1102, [1100, 1101])], [3, basBytes(1200, NONE)], [4, basBytes(1300, NONE)], [5, basBytes(1400, NONE)]]);
const cache = {
  groupIds: (i) => (i === 20 ? [...groups20.keys()] : i === 18 ? [0] : []),
  files: (i, g) => { const m = i === 20 ? groups20.get(g) : i === 48 ? groups48.get(g) : i === 18 && g === 0 ? npcs : null; if (!m) throw new Error('no group'); return m; },
  file: (i, g, f) => { const m = i === 20 ? groups20.get(g) : i === 48 ? groups48.get(g) : i === 18 ? (g === 0 ? npcs : null) : i === 2 ? (g === 32 ? sets : null) : null; return (m && m.get(f)) || null; },
  group: (i, g) => (i === 1 && bases.has(g) ? baseBytes(bases.get(g).types, bases.get(g).labels) : null),
};
const { decodeNpc, decodeBas } = require('../../lib/rs3');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-rs3boss-'));
const modelOf = (n) => ({ vc: n, label: Int32Array.from({ length: n }, (_, i) => i + 1), meshes: [{ material: 5, hidden: false, tris: new Int32Array(30) }] });
const models = new Map([[70, modelOf(2)], [71, modelOf(2)], [72, modelOf(2)], [73, modelOf(150)], [74, modelOf(300)]]);
const seqRows = [{ kind: 'base', id: 65440, data: 'AA==', rs3Skeleton: 999 }, { id: 62000, template: 7018, frames: [], frameLengths: [] }, { id: 62001, template: 7018, frames: [], frameLengths: [] }];
const studio = { workspace: tmp,
  rs3: { cache, indexDir: path.join(tmp, 'cache'), key: () => 'made-up', npc: (id) => (npcs.has(id) ? decodeNpc(id, npcs.get(id)) : null), bas: (id) => (sets.has(id) ? decodeBas(id, sets.get(id)) : null), model: (id) => models.get(Array.isArray(id) ? id[0] : id), searchNpcs: () => [] },
  server: { dir: tmp, files: { seqs: 'seqs' }, readJson: (f, d) => (f === 'seqs' ? seqRows : d), definitions: () => ({ rows: [] }) } };

// ---- 3. the index
{
  assert.throws(() => B.describe(studio, 1), /has not been read yet/, 'a creature cannot be listed before the index is there');
  let r = B.buildIndex(studio, 0), turns = 1;
  while (!r.ready) { r = B.buildIndex(studio, 0); if (++turns > 50) throw new Error('the index never finishes'); }
  assert.strictEqual(r.ready, true); assert.strictEqual(B.indexState(studio).ready, true);
  assert.deepStrictEqual(B.onSkeleton(studio, 500).sort(), [1000, 1001, 1002, 1003, 1010]); assert.deepStrictEqual(B.onSkeleton(studio, 501).sort(), [1100, 1101, 1102]);
  const kept = JSON.parse(fs.readFileSync(path.join(tmp, 'cache', 'rs3-seq-skeletons-made-up.json'), 'utf8'));
  assert.strictEqual(kept.ready, true); assert.strictEqual(kept.boneAnimated, 1, 'the bone-animated sequence is counted, not filed');
  assert.ok(turns > 5, 'a budget of nothing reads one frame group a call');
  ok(`the index files every frame-animated sequence under its skeleton, in steps (${turns} here), and is kept on disk`);
}

// ---- 4. groups
{
  assert.strictEqual(B.classify(studio, studio.rs3.npc(1)).group, 'works'); assert.strictEqual(B.classify(studio, studio.rs3.npc(3)).group, 'bones');
  assert.strictEqual(B.classify(studio, studio.rs3.npc(2)).group, 'works', 'no plain stand, but another way of standing that is frame animation');
  assert.strictEqual(B.classify(studio, null).group, 'unsure');
  const d3 = B.describe(studio, 3); assert.strictEqual(d3.convertible, false); assert.match(d3.why, /bone animation/);
  ok('a creature that stands with frame animation works; one that stands with bone animation is refused with the reason');
}

// ---- 5. a creature's list
let king;
{
  king = B.describe(studio, 1);
  assert.strictEqual(king.convertible, true); assert.strictEqual(king.skeleton, 500); assert.strictEqual(king.onSkeleton, 5);
  assert.deepStrictEqual(king.animations.map((a) => [a.rs3, a.role]), [[1000, 'stand'], [1001, 'walk'], [1002, null], [1003, null]]);
  assert.deepStrictEqual(king.cannot.map((c) => c.rs3), [1010], 'the animation with a frame that does not read is left out, and said');
  assert.strictEqual(king.idle, 1000); assert.strictEqual(king.shared, false); assert.strictEqual(king.inGame, null);
  const dragon = B.describe(studio, 2);
  assert.strictEqual(dragon.idle, 1100, 'with no plain stand it stands with its first other way of standing, never with its walk');
  assert.deepStrictEqual(dragon.animations.map((a) => a.role), ['walk', 'stand, another way 1', 'stand, another way 2']);
  ok('named animations first, then the rest of the skeleton; an unreadable one is left out and said; no plain stand: the first other way of standing');
}

// ---- 6. its recipe
{
  const r = B.recipeFor(studio, 1, {});
  assert.deepStrictEqual(r.animations.port.map((p) => [p.rs3, p.id]), [[1000, 62002], [1001, 62003], [1002, 62004], [1003, 62005]], 'free ids from 62000, past the ones taken');
  assert.ok(!r.animations.baseRows.includes(65440), 'a skeleton row another creature holds is not taken'); assert.strictEqual(r.animations.baseRows[0], 65441);
  const f = r.create.npc.fields;
  assert.strictEqual(f.idleSeqId, 62002); assert.strictEqual(f.walkSeqId, 62003); assert.strictEqual(f.size, 3); assert.strictEqual(f.ambient, 40); assert.strictEqual(f.combatLevel, 500);
  assert.deepStrictEqual(f.actions.filter(Boolean), [], 'no attack animation chosen: no Attack option'); assert.strictEqual(r.create.npc.combat, undefined);
  const fight = B.recipeFor(studio, 1, { only: [1001], attack: 1002, death: 1003 });
  assert.deepStrictEqual(fight.animations.port.map((p) => p.rs3), [1000, 1001, 1002, 1003], 'the stand, the attack and the death are ported whatever is ticked');
  assert.deepStrictEqual(fight.create.npc.combat.anims, { attack: 62004, block: -1, death: 62005 }); assert.ok(fight.create.npc.fields.actions.includes('Attack'));
  assert.throws(() => B.recipeFor(studio, 1, { attack: 4242 }), /not one of this creature's/);
  const few = B.recipeFor(studio, 1, { only: [1003] });
  assert.deepStrictEqual(few.animations.port.map((p) => p.rs3), [1000, 1003]);
  // ported before: the recipe kept in the workspace gives back every id
  fs.mkdirSync(path.join(tmp, 'boss-recipes'), { recursive: true });
  fs.writeFileSync(B.savedFile(studio, king.slug), JSON.stringify({ animations: { baseRows: [65470], port: [{ rs3: 1000, id: 63000 }, { rs3: 1002, id: 63007 }] }, create: { npc: { id: 60123, name: 'King of the made-up' } } }));
  const again = B.recipeFor(studio, 1, {});
  assert.deepStrictEqual(again.animations.port.map((p) => p.id), [63000, 62002, 63007, 62003], 'the ids it had stay; only the new animations take free ones');
  assert.strictEqual(again.animations.baseRows[0], 65470); assert.strictEqual(again.create.npc.id, 60123); assert.strictEqual(again.create.npc.name, 'King of the made-up');
  assert.strictEqual(B.describe(studio, 1).saved, true);
  ok('a recipe takes free ids, gives no Attack option without an attack animation, and a creature ported before keeps its ids');
}

// ---- 7. the game's two limits
{
  const twins = B.describe(studio, 4);
  assert.strictEqual(twins.convertible, true); assert.strictEqual(twins.group, 'partly'); assert.strictEqual(twins.transforms, 300);
  assert.deepStrictEqual(twins.animations.map((a) => a.rs3), [1300, 1302], 'the animation whose extra transforms never change anything is kept');
  assert.deepStrictEqual(twins.cannot.map((c) => [c.rs3, c.tooBig]), [[1301, 300]], 'the animation that turns every joint at once is left out, with the count');
  assert.strictEqual(twins.tooBig, 1);
  const A = new Rs3Anims(studio.rs3), lab = new Set(models.get(73).label);
  assert.strictEqual(A.needOf(502, 1302, lab).size, 300); assert.strictEqual(A.needOf(502, 1302, lab, true).size, 180, '90 joints really turn: 90 turns and their 90 pivots');
  const serpent = B.describe(studio, 5);
  assert.strictEqual(serpent.convertible, false); assert.strictEqual(serpent.group, 'nofit'); assert.match(serpent.why, /300 separate bones/);
  assert.throws(() => B.recipeFor(studio, 5, {}), /cannot be shown/);
  // the list remembers what opening a creature found (the made-up bosses are found by id here)
  const found = [4, 5, 1, 3].map((id) => B.list(studio, String(id))[0]);
  assert.deepStrictEqual(found.map((r) => r.group), ['partly', 'nofit', 'works', 'bones']); assert.strictEqual(found[0].note, '2 of 3 animations');
  const kept = JSON.parse(fs.readFileSync(path.join(tmp, 'cache', 'rs3-boss-verdicts-made-up.json'), 'utf8'));
  assert.strictEqual(kept[5].group, 'nofit'); assert.strictEqual(kept[4].group, 'partly');
  ok('an animation that moves over 255 transforms at once is left out (works in part); over 255 bones even when shared is "not yet"; the list remembers');
}

// ---- 8. a creature's view is kept, and only used by the code that made it
{
  const dir = path.join(tmp, 'cache', 'rs3boss-' + B.cacheId(studio)); fs.mkdirSync(dir, { recursive: true });
  const kingAsKept = Object.assign({}, king, { keptMark: true }); delete kingAsKept.inGame; delete kingAsKept.saved;
  fs.writeFileSync(path.join(dir, '1.json'), JSON.stringify({ v: 1, code: B.code(), npc: 1, described: kingAsKept, summary: { name: 'The King', animations: [] }, port: [[1000, 62002]], rows: [] }));
  fs.writeFileSync(path.join(dir, '2.json'), JSON.stringify({ v: 1, code: 'made-by-older-code', npc: 2, described: { name: 'The Dragon', keptMark: true }, summary: {}, port: [], rows: [] }));
  assert.strictEqual(B.hasView(studio, 1), true); assert.strictEqual(B.hasView(studio, 2), false, 'a view made by other code is not used');
  const d = B.describe(studio, 1);
  assert.strictEqual(d.keptMark, true, 'what the RS3 cache says of a kept creature is not worked out again'); assert.strictEqual(d.saved, true, 'the game\'s side is still read fresh'); assert.strictEqual(d.inGame, null);
  assert.strictEqual(B.describe(studio, 2).keptMark, undefined);
  assert.strictEqual(B.code().length, 12); assert.strictEqual(B.cacheId(studio), 'made-up');
  ok('a kept view is read back, and one made by other code is built again');
}

// ---- 9. a skeleton that begins ffff and a version byte
{
  const plain = baseBytes([0, 2, 1], [[1], [1], [1, 2]]), list = decodeBase(Buffer.concat([plain, Buffer.alloc(6)]));
  const marked = decodeBase(Buffer.concat([Buffer.from([255, 255, 5]), plain, Buffer.alloc(6)]));
  assert.deepStrictEqual(marked, list, 'the same list, three bytes later');
  const bones = Buffer.from([0, 2, 2, 255, 255, 63, 128, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);   // a count that is not zero, then RS3's bones
  assert.deepStrictEqual(decodeBase(Buffer.concat([Buffer.from([255, 255, 5]), plain, bones])), list, 'a bone list after it is read past');
  assert.throws(() => decodeBase(Buffer.concat([plain, bones])), /layout is not the one/, 'without the mark, anything but zeros after the list is still refused');
  assert.throws(() => decodeBase(Buffer.concat([Buffer.from([255, 255, 5]), plain]).subarray(0, 12)), /layout is not the one/, 'a list that runs past the end is refused');
  ok('a skeleton that begins ffff and a version byte reads like any other, with or without a bone list after it');
}

// ---- 10. a creature RS3 gives no animation
{
  npcs.set(6, npcBytes('The Statue', [75], 9)); models.set(75, modelOf(4));   // animation set 9 is not in the cache
  assert.strictEqual(B.classify(studio, studio.rs3.npc(6)).group, 'still');
  const d = B.describe(studio, 6);
  assert.strictEqual(d.convertible, true); assert.strictEqual(d.group, 'still'); assert.strictEqual(d.still, true); assert.strictEqual(d.skeleton, null); assert.deepStrictEqual(d.animations, []); assert.strictEqual(d.inGame, null);
  const r = B.recipeFor(studio, 6, {});
  assert.strictEqual(r.animations, undefined, 'no animations section'); assert.strictEqual(r.model.still, true); assert.strictEqual(r.model.plates, undefined);
  assert.strictEqual(r.create.npc.fields.idleSeqId, -1); assert.strictEqual(r.create.npc.fields.walkSeqId, -1); assert.ok(!r.create.npc.fields.actions.includes('Attack'), 'nothing to attack with, so no Attack option');
  assert.throws(() => B.recipeFor(studio, 6, { attack: 1000 }), /has no animations/);
  ok('a creature RS3 gives no animation is "works now: stands still": its model alone, an NPC row that plays nothing');
}

// ---- 11. every NPC sorted once, and the pets among them
{
  const pet = (name) => Buffer.from([1, 1, ...big(70), 2, ...str(name), 30, ...str('Interact'), 127, ...u16(1), 249, 1, 0, 0, 1, 221, 0, 0, 0, 1, 0]);   // parameter 477 = 1: RS3's pet list
  npcs.set(7, pet('Tiny')); npcs.set(8, pet('Tiny')); npcs.set(9, Buffer.from([1, 1, ...big(70), 2, ...str('null'), 0]));
  assert.strictEqual(B.npcList(studio, {}).ready, false, 'no list before the survey');
  const first = B.buildSurvey(studio, 0); assert.strictEqual(first.ready, true, 'one group of NPCs is always read, whatever the time allowed'); assert.strictEqual(first.npcs, 8);
  assert.ok(fs.existsSync(path.join(tmp, 'cache', `rs3-npc-survey-${B.cacheId(studio)}.json`)), 'the survey is kept');
  const all = B.npcList(studio, {}), count = Object.fromEntries(all.sections.map((x) => [x.group, x.count]));
  assert.deepStrictEqual(count, { works: 4, still: 1, partly: 1, nofit: 1, bones: 1 }); assert.strictEqual(all.named, 8); assert.strictEqual(all.unnamed, 1);
  assert.deepStrictEqual(all.sections[0].rows.map((x) => x.name), ['The Dragon', 'The King', 'Tiny', 'Tiny'], 'by name inside a group'); assert.strictEqual(all.sections[0].shown, true); assert.strictEqual(all.sections.find((x) => x.group === 'bones').shown, false);
  assert.strictEqual(all.sections.find((x) => x.group === 'partly').rows[0].note, '2 of 3 animations');
  const page = B.npcList(studio, { group: 'works', offset: 2, limit: 1 }); assert.deepStrictEqual(page.sections.map((x) => [x.group, x.offset, x.rows.length, x.count]), [['works', 2, 1, 4]]);
  assert.deepStrictEqual(B.npcList(studio, { q: 'drag' }).sections.map((x) => x.rows[0].name), ['The Dragon']);
  assert.strictEqual(B.npcList(studio, { q: '9' }).sections[0].rows[0].name, 'RS3 NPC 9', 'a definition with no name is found by its number');
  const pets = B.npcList(studio, { pets: true });
  assert.strictEqual(pets.named, 1); assert.strictEqual(pets.sameLook, 1, 'the second Tiny looks the same: left out, and counted'); assert.strictEqual(pets.sections[0].rows[0].id, 7);
  assert.strictEqual(B.isPet(studio, studio.rs3.npc(1), new Map()), false);
  ok('every NPC is sorted once and listed in groups with counts; a pet is one the cache marks, and its look-alikes are left out');
}
console.log(`\n${n} checks passed (made-up cache: ${tmp})`);
