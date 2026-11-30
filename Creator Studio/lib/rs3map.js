'use strict';
// RS3 map squares (build 950): what stands where, and the ground under it. The reading half of an area port.
//   index 5, group = regionX + regionY * 128. A region is 64 x 64 tiles: world x = regionX * 64 + local x.
//     file 0  object placements ("locs")
//     file 3  the ground: height, floor kinds (underlay / overlay), flags, for four planes
//   object definitions: index 16, group id >> 8, file id & 255
// The formats were first worked out in the server's scripts/rs3-port/rs3map.py and rs3loc.py; this is the same reading
// in the Studio, so an area can be looked at and ported with the model and colour code the creatures use.
const { Buf } = require('./buf');

/** A count that can pass 32767: runs of 32767 are added up. */
function bigCount(b) { let total = 0, v = b.smart(); while (v === 32767) { total += 32767; v = b.smart(); } return total + v; }

/**
 * Every placement in a region's loc file: { id, x, y, plane, type, rotation, extra }.
 * x, y are local (0..63). type is the OSRS-style placement kind (0-3 walls, 4-8 wall decoration, 9 diagonal wall,
 * 10-11 scenery, 12-21 roofs, 22 floor decoration). rotation is quarter turns clockwise.
 * extra (RS3 only): a free rotation (quat), an offset (ox, oy, oz in RS3 units, 512 a tile) and a scale (scale, or
 * sx, sy, sz; 128 = as modelled), when the placement carries them.
 */
function decodeLocs(data) {
  const b = new Buf(data), out = []; let id = -1;
  for (;;) {
    const d = bigCount(b); if (d === 0) break;
    id += d; let pos = 0;
    for (;;) {
      const dp = b.smart(); if (dp === 0) break;
      pos += dp - 1;
      const attrs = b.u8(); let extra = null;
      if (attrs & 0x80) {
        const flags = b.u8(); extra = { flags };
        if (flags & 0x01) extra.quat = [b.s16(), b.s16(), b.s16(), b.s16()];
        if (flags & 0x02) extra.ox = b.s16();
        if (flags & 0x04) extra.oy = b.s16();
        if (flags & 0x08) extra.oz = b.s16();
        if (flags & 0x10) extra.scale = b.u16();
        if (flags & 0x20) extra.sx = b.u16();
        if (flags & 0x40) extra.sy = b.u16();
        if (flags & 0x80) extra.sz = b.u16();
      }
      out.push({ id, x: (pos >> 6) & 63, y: pos & 63, plane: (pos >> 12) & 3, type: (attrs & 0x7f) >> 2, rotation: attrs & 3, extra });
    }
  }
  return out;
}
/**
 * A region's ground: tiles[plane][x][y] = { flags, shape?, overlay?, settings?, underlay?, height? }.
 * Build 950 files start with "jagx" and hold 16-bit heights; older ones hold 8-bit heights.
 * settings bit 1 = blocked, bit 2 = "bridge" (the tile above belongs to the plane below), as in OSRS.
 */
function decodeTerrain(data) {
  const jagx = data.length > 4 && data[0] === 0x6a && data[1] === 0x61 && data[2] === 0x67 && data[3] === 0x78;
  const b = new Buf(data, jagx ? 5 : 0), tiles = [];
  for (let z = 0; z < 4; z++) {
    const plane = [];
    for (let x = 0; x < 64; x++) {
      const col = [];
      for (let y = 0; y < 64; y++) {
        const f = b.u8(), t = { flags: f };
        // Floor kinds are stored plus one (0 = none), as in the game's own maps. Until 28 Nov 2026 this reader kept
        // the stored number, so every tile was drawn with its neighbour's floor kind: Vorago's Borehole came out with
        // a grey floor inside a pale blue ring, where RS3 has two invisible kinds (160, 194) over brown rock.
        if (f & 1) { t.shape = b.u8(); const v = b.smart(); if (v > 0) t.overlay = v - 1; }
        if (f & 2) t.settings = b.u8();
        if (f & 4) { const v = b.smart(); if (v > 0) t.underlay = v - 1; }
        if (f & 8) t.height = jagx ? b.u16() : b.u8();
        col.push(t);
      }
      plane.push(col);
    }
    tiles.push(plane);
  }
  return { jagx, version: jagx ? data[4] : 0, tiles, read: b.p, size: data.length };
}
/**
 * An RS3 object definition, as far as an area port needs it: { id, name, models: { <placement type>: [model ids] },
 * sizeX, sizeY, mirrored (code 62: the model is flipped front to back before it is turned), offsetX / offsetY /
 * offsetZ (codes 70-72: moved after it is turned), scaleX / scaleY / scaleZ (65-67, 128 = as modelled),
 * recolour: [[from, to]], retexture: [[from, to]], actions: [], unknown? }.
 * The offsets are in game units and, like the game's own, DOWN is positive for offsetY: the Angel of Death's pillars
 * carry -120, which stands them on top of their 119-unit tower blocks.
 * Arena floors lean on these: the Angel of Death's platform is eight pieces of which four are mirrored, and her four
 * rune circles are one model, mirrored, turned and offset four ways.
 * The code table is the one in rs3loc.py; a code it does not know stops the reading and is reported in `unknown`.
 */
function decodeLoc(id, data) {
  // Code 78 (a background sound) is three bytes in build 950 and four in some others. Read with the wrong length the
  // rest of the definition is nonsense: the Angel of Death's four pillars lost their models and their -120 offset,
  // and one of them gained an "offset" of 18431. So: three first, and four only if three does not read to the end.
  const three = decodeLocWith(id, data, 3);
  if (three.unknown === undefined && three.complete) return three;
  const four = decodeLocWith(id, data, 4);
  return four.unknown === undefined && four.complete ? four : three;
}
function decodeLocWith(id, data, soundBytes) {
  const b = new Buf(data), o = { id, name: null, models: {}, sizeX: 1, sizeY: 1, recolour: [], retexture: [], actions: [], codes: [] };
  while (b.left > 0) {
    const op = b.u8(); o.codes.push(op);
    if (op === 0) { o.complete = b.left === 0; return o; }
    if (op === 1) { const n = b.u8(); for (let i = 0; i < n; i++) { const t = b.s8(), c = b.u8(), ids = []; for (let k = 0; k < c; k++) ids.push(b.smart32()); o.models[t] = ids; } }
    else if (op === 2) o.name = b.str();
    else if ((op >= 30 && op <= 34) || (op >= 150 && op <= 154)) { const s = b.str(); if (op <= 34) o.actions[op - 30] = s; }
    else if (op === 14) o.sizeX = b.u8();
    else if (op === 15) o.sizeY = b.u8();
    else if ([17, 18, 21, 22, 23, 27, 62, 64, 73, 74, 82, 88, 89, 91, 97, 98, 103, 105, 136, 168, 169, 177, 188, 189].includes(op)) { if (op === 17) o.walkable = true; if (op === 18) o.noProjectileBlock = true; if (op === 21) o.hugsGround = true; if (op === 62) o.mirrored = true; }
    else if (op === 198) { /* a flag with nothing after it (read off Vorago's Borehole objects 72469, 66595, 84969, 78750: the model list follows it) */ }
    // 196: one byte (the invisible wall 84 starts with it)
    else if ([19, 28, 29, 39, 69, 75, 81, 101, 104, 178, 186, 196].includes(op)) { const v = b.u8(); if (op === 29) o.ambient = v > 127 ? v - 256 : v; if (op === 39) o.contrast = v > 127 ? v - 256 : v; }
    else if (op === 24) o.animation = b.smart32();
    else if (op === 40) { const n = b.u8(); for (let i = 0; i < n; i++) o.recolour.push([b.u16(), b.u16()]); }
    else if (op === 41) { const n = b.u8(); for (let i = 0; i < n; i++) o.retexture.push([b.u16(), b.u16()]); }
    else if (op === 42) b.skip(b.u8());
    else if ([44, 45, 65, 66, 67, 70, 71, 72, 80, 93, 95, 102, 107, 164, 165, 166, 167, 190, 191, 192, 193, 194, 195].includes(op)) { const v = b.u16(); if (op === 65) o.scaleX = v; if (op === 66) o.scaleY = v; if (op === 67) o.scaleZ = v; if (op === 70) o.offsetX = v > 32767 ? v - 65536 : v; if (op === 71) o.offsetY = v > 32767 ? v - 65536 : v; if (op === 72) o.offsetZ = v > 32767 ? v - 65536 : v; }
    else if (op === 77 || op === 92) { b.u16(); b.u16(); if (op === 92) b.smart32(); const n = b.u8(); o.variants = []; for (let i = 0; i <= n; i++) o.variants.push(b.smart32()); }
    else if (op === 78) { b.u16(); b.u8(); if (soundBytes === 4) b.u8(); }
    else if (op === 79) { b.u16(); b.u16(); b.u8(); b.skip(b.u8() * 2); }
    else if (op === 99 || op === 100) { b.u8(); b.u16(); }
    else if (op === 106) { const n = b.u8(); for (let i = 0; i < n; i++) { b.smart32(); b.u8(); } }
    else if (op === 160) b.skip(b.u8() * 2);
    else if (op === 162) b.i32();
    else if (op === 163) b.skip(4);
    else if (op === 170 || op === 171) b.smart();
    else if (op === 173) { b.u16(); b.u16(); }
    else if (op === 249) { const n = b.u8(); for (let i = 0; i < n; i++) { const isText = b.u8(); b.u24(); if (isText) b.str(); else b.i32(); } }
    else { o.unknown = op; return o; }
  }
  return o;
}
/** Reads map squares and object definitions from an Rs3 reader (lib/rs3.js). */
class Rs3Map {
  constructor(rs3) { this.rs3 = rs3; this._locs = new Map(); }
  static regionId(regionX, regionY) { return regionX + regionY * 128; }
  static regionOf(worldX, worldY) { return (worldX >> 6) + (worldY >> 6) * 128; }
  /** The files a region has (id -> bytes); empty when the region is not in the cache. */
  files(region) { return this.rs3.cache.files(5, region); }
  locs(region) { const f = this.files(region).get(0); return f ? decodeLocs(f) : []; }
  terrain(region) { const f = this.files(region).get(3); return f ? decodeTerrain(f) : null; }
  loc(id) {
    if (this._locs.has(id)) return this._locs.get(id);
    const d = this.rs3.cache.file(16, id >> 8, id & 255), def = d ? decodeLoc(id, d) : null;
    this._locs.set(id, def); return def;
  }
  /** The models an object uses for one placement type (its own, else the scenery ones, else "any"). */
  modelsFor(def, type) { if (!def) return []; return def.models[type] || ((type === 10 || type === 11) && def.models[10]) || def.models[-1] || []; }
}
module.exports = { Rs3Map, decodeLocs, decodeTerrain, decodeLoc };
