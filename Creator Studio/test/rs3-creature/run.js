// What a creature port reads from RS3 and how it writes moves, checked on made-up bytes (no cache needed):
//   1. an RS3 NPC definition with the codes build 950 needed worked out (185, 188, 189, 253) reads to its last byte
//   2. an animation set (stand, walk, turn, the other ways of standing of code 52) reads to its last byte
//   3. several models of one creature join into one, the second one's triangles pointing at its own points
//   4. a converted frame carries its moves and pivot offsets in game units (RS3's divided by 4), turns and resizes as stored
//   5. the repair of a frame written the old way gives exactly what a new conversion gives, and a skeleton row says
//      which kind it is ("moveUnits": 4), so a repair is never done twice
//   node test/rs3-creature/run.js
const assert = require('assert');
const { decodeNpc, decodeBas, joinModels } = require('../../lib/rs3');
const { Rs3Anims, rescaleMoves, MOVE_UNITS, ROTATION_DIVISOR } = require('../../lib/rs3anim');
const { Buf } = require('../../lib/buf');
let n = 0; const ok = (what) => { n++; console.log('ok  ' + what); };
const u16 = (v) => [(v >> 8) & 255, v & 255], u24 = (v) => [(v >> 16) & 255, (v >> 8) & 255, v & 255], str = (s) => [...Buffer.from(s, 'latin1'), 0];
const signedSmart = (v) => (v >= -64 && v < 64 ? [v + 64] : u16(v + 49152));
const big = (v) => (v < 32768 ? u16(v) : [0x80 | (v >>> 24), (v >> 16) & 255, (v >> 8) & 255, v & 255]);   // RS3's "big smart": two bytes, or four with the top bit set

// ---- 1. an NPC definition
{
  const bytes = Buffer.from([
    1, 2, ...big(37467), ...big(37442),                 // two models
    2, ...str('Solak, Guardian of the Grove'),
    12, 3,                                              // size
    30, ...str('Talk to'), 32, ...str('Quick start'),   // options 1 and 3
    40, 1, ...u16(34911), ...u16(35762),                // a recolour
    95, ...u16(7000), 97, ...u16(128), 98, ...u16(128), 100, 74, 101, 256 - 5,
    127, ...u16(4232),                                  // the animation set
    185,                                                // a flag: nothing after it
    188, ...u24(0xffffff), ...u16(0xffff), ...u16(25514), 1, ...u16(25513), ...u16(0xffff),   // a morph table: 3-byte varbit, a default, two entries
    189, ...u16(4), 1, 2, 3, 4,                         // a block with its length in front
    253, 9,                                             // one byte
    0,
  ]);
  const d = decodeNpc(25513, bytes);
  assert.strictEqual(d.complete, true, 'the definition did not read to its last byte'); assert.strictEqual(d.stoppedAt, undefined);
  assert.deepStrictEqual(d.models, [37467, 37442]); assert.strictEqual(d.name, 'Solak, Guardian of the Grove'); assert.strictEqual(d.size, 3);
  assert.strictEqual(d.options[0], 'Talk to'); assert.strictEqual(d.options[2], 'Quick start'); assert.deepStrictEqual(d.recolor, [[34911, 35762]]);
  assert.strictEqual(d.combat, 7000); assert.strictEqual(d.scaleXZ, 128); assert.strictEqual(d.ambient, 74); assert.strictEqual(d.contrast, -5); assert.strictEqual(d.bas, 4232);
  assert.ok(d.flags.includes(185)); assert.deepStrictEqual(d.morph, { varbit: -1, varp: -1, last: 25514, ids: [25513, -1] }); assert.strictEqual(d.block189, '01020304');
  const unknown = decodeNpc(1, Buffer.from([12, 3, 254, 1, 2, 0]));
  assert.strictEqual(unknown.stoppedAt, 254, 'a code the reader does not know must stop it and be named'); assert.notStrictEqual(unknown.complete, true);
  ok('an RS3 NPC definition reads to its last byte (codes 185, 188, 189, 253), and an unknown code is named');
}

// ---- 2. an animation set
{
  const bytes = Buffer.from([1, ...u16(31737), ...u16(31739), 38, ...u16(31738), 39, ...u16(32767), 52, 2, ...u16(31740), 80, 0, ...u16(31741), 20, 0, 53, 0]);
  const s = decodeBas(4232, bytes);
  assert.strictEqual(s.complete, true); assert.strictEqual(s.stand, 31737); assert.strictEqual(s.walk, 31739); assert.deepStrictEqual(s.turn, [31738]);
  assert.deepStrictEqual(s.standExtra, [{ seq: 31740, weight: 80 }, { seq: 31741, weight: 20 }]);
  ok('an animation set gives stand, walk, turn and the other ways of standing with their weights (32767 is "none")');
}

// ---- 3. several models joined
{
  const model = (vc, label, material, hidden) => ({ version: 2, counts: {}, vflags: 1, vc, pos: Int32Array.from({ length: vc * 3 }, (_, i) => i + label), uv: new Float32Array(vc * 2), label: new Int32Array(vc).fill(label),
    skin: null, colour: new Int32Array(vc).fill(label), alpha: new Uint8Array(vc), bone: new Int32Array(vc).fill(0xffff), meshes: [{ flags: 0, material, tris: Int32Array.from([0, 1, 2]), hidden }], tail: null });
  const body = model(4, 7, 100, false), pivots = model(3, 9, -1, true), j = joinModels([body, pivots]);
  assert.strictEqual(j.vc, 7); assert.deepStrictEqual(j.joined, [4, 3]); assert.strictEqual(j.meshes.length, 2);
  assert.deepStrictEqual([...j.meshes[1].tris], [4, 5, 6], 'the second model\'s triangles must point at its own points'); assert.strictEqual(j.meshes[1].hidden, true);
  assert.deepStrictEqual([...j.label], [7, 7, 7, 7, 9, 9, 9]); assert.deepStrictEqual([...j.pos.slice(12, 15)], [9, 10, 11]);
  assert.strictEqual(joinModels([body]), body);
  ok('two models of one creature join into one, hidden pivot triangles and their labels kept');
}

// ---- 4 and 5. moves
{
  // a skeleton of four transforms: a pivot, a move, a turn, a resize (the game's base format: count, kinds, label counts, labels)
  const types = [0, 1, 2, 3], labels = [[1], [1], [1], [1]];
  // RS3 values: pivot offset, move (the rootling's lift and Solak's sway), turn in 1/4096 of a circle, resize
  const values = [[40, -81, 120], [307, -1972, 2], [512, 1024, -2048], [128, 256, 64]], flags = [7, 7, 7, 7];
  const A = new Rs3Anims({});
  A.frame = () => ({ base: 4921, flags, values }); A.base = () => ({ types, labels });
  const row = A.baseRow(4921, 65400);
  assert.strictEqual(row.moveUnits, MOVE_UNITS); assert.strictEqual(MOVE_UNITS, 4); assert.strictEqual(row.rotationDivisor, ROTATION_DIVISOR);
  const read = (frame) => { const b = new Buf(frame), base = b.u16(), count = b.u8(), fl = [...b.bytes(count)], out = []; for (let i = 0; i < count; i++) { const v = []; for (const bit of [1, 2, 4]) if (fl[i] & bit) v.push(b.smart2()); out.push(v); } assert.strictEqual(b.left, 0); return { base, out }; };
  const now = A.osrsFrame(1, 65400), got = read(now);
  assert.strictEqual(got.base, 65400);
  assert.deepStrictEqual(got.out, [[10, -20, 30], [77, -493, 1], [512, 1024, -2048], [128, 256, 64]], 'moves and pivot offsets are RS3\'s divided by 4, rounded; turns and resizes as stored');
  ok('a converted frame moves in game units: RS3 model units divided by 4 (1,972 up becomes 493)');

  // the same frame as the Studio wrote it before 28 Nov 2026: every value as RS3 stores it
  const old = Buffer.from([65400 >> 8, 65400 & 255, 4, ...flags, ...values.flat().flatMap(signedSmart)]);
  assert.deepStrictEqual(read(old).out, values);
  const repaired = Buffer.from(rescaleMoves(old.toString('base64'), row.data, MOVE_UNITS), 'base64');
  assert.deepStrictEqual(repaired, now, 'a repaired old frame must be byte for byte what a new conversion writes');
  const twice = read(Buffer.from(rescaleMoves(repaired.toString('base64'), row.data, MOVE_UNITS), 'base64')).out;
  assert.deepStrictEqual(twice[1], [19, -123, 0], 'a second repair divides again: that is what the row\'s "moveUnits" mark is there to stop');
  assert.throws(() => rescaleMoves(old.subarray(0, old.length - 1).toString('base64'), row.data, MOVE_UNITS));
  assert.throws(() => rescaleMoves(Buffer.concat([old, Buffer.from([64])]).toString('base64'), row.data, MOVE_UNITS), /does not read to its end/);
  ok('an old frame repaired in place is byte for byte a new conversion; a frame that does not read whole is refused');
}
console.log(`\n${n} checks passed`);
