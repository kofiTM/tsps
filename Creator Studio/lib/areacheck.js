'use strict';
// A place that is ALREADY in the game, read back out of the game's own files the way the server reads them
// (MapRegionReplacementManager.readPackSource) and the way the client reads a map square. Is the square whole, is
// every object on it defined, does every definition have its model, can every tile you can walk on be clicked?
// It changes nothing.     node cli.js area check <game region id> [--out top.png]
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const Model = require('./model');
const { serverBundles, clientLimits, crc32, MODEL_CAP, REGION_CAP, DEFS_CAP } = require('./areaport');

const unzip = (b) => (b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b ? zlib.gunzipSync(b) : b);
const few = (list, n) => (list.length > n ? list.slice(0, n).concat([`and ${list.length - n} more`]) : list);

/**
 * One object definition row. Code 6 is this server's own (models with 4-byte ids, for custom models past 65,535);
 * the rest are the game's usual codes. `unread` is the first code it does not know (the fields before it are right).
 */
function readLocDef(d) {
  const o = { models: [], name: null, sizeX: 1, sizeY: 1, solid: true, actions: [], unread: null }; let p = 0;
  const str = () => { let s = ''; while (p < d.length && d[p] !== 0) s += String.fromCharCode(d[p++]); p++; return s; };
  const u16 = () => { const v = (d[p] << 8) | d[p + 1]; p += 2; return v; };
  while (p < d.length) {
    const op = d[p++]; if (op === 0) break;
    if (op === 6) { const n = d[p++]; for (let i = 0; i < n; i++) { o.models.push([d.readUInt32BE(p), d[p + 4]]); p += 5; } }
    else if (op === 1) { const n = d[p++]; for (let i = 0; i < n; i++) { const m = u16(); o.models.push([m, d[p++]]); } }
    else if (op === 5) { const n = d[p++]; for (let i = 0; i < n; i++) o.models.push([u16(), 10]); }
    else if (op === 2) o.name = str();
    else if (op === 14) o.sizeX = d[p++];
    else if (op === 15) o.sizeY = d[p++];
    else if (op === 17 || op === 18 || op === 27) { if (op !== 27) o.solid = false; }
    else if ([21, 22, 23, 62, 64, 73, 74, 89].includes(op)) { /* flags */ }
    else if ([19, 28, 29, 39, 69, 75, 81].includes(op)) p++;
    else if ([24, 61, 65, 66, 67, 68, 70, 71, 72, 82].includes(op)) p += 2;
    else if (op >= 30 && op < 35) o.actions[op - 30] = str();
    else if (op === 40 || op === 41) { const n = d[p++]; p += n * 4; }
    else { o.unread = op; break; }
  }
  return o;
}

/** The two halves of a region pack, checked the way the server checks them. */
function readPack(d, region) {
  const out = { problems: [] };
  if (d.length < 28) { out.problems.push('the pack is shorter than its own header'); return out; }
  out.header = { version: d.readInt32BE(0), objectArchive: d.readInt32BE(4), terrainArchive: d.readInt32BE(8), squareX: d.readInt32BE(12), squareY: d.readInt32BE(16) };
  if (out.header.version !== 1 || out.header.squareX !== (region >> 8) || out.header.squareY !== (region & 255)) out.problems.push(`the pack is for square ${out.header.squareX},${out.header.squareY} (version ${out.header.version}); region ${region} is square ${region >> 8},${region & 255}: the server refuses it`);
  if (out.header.objectArchive !== region || out.header.terrainArchive !== region) out.problems.push(`the pack names archives ${out.header.objectArchive} and ${out.header.terrainArchive}; this server's cache keeps a square's two files under the region id (${region}), so the server refuses it`);
  const objLen = d.readInt32BE(20);
  if (objLen <= 0 || 24 + objLen + 4 > d.length) { out.problems.push('the object part of the pack is cut short'); return out; }
  const terrLen = d.readInt32BE(24 + objLen);
  if (terrLen < 0 || 28 + objLen + terrLen > d.length) { out.problems.push('the ground part of the pack is cut short'); return out; }
  out.trailing = d.length - (28 + objLen + terrLen);
  try { out.objects = unzip(d.subarray(24, 24 + objLen)); out.terrain = unzip(d.subarray(28 + objLen, 28 + objLen + terrLen)); } catch (e) { out.problems.push('a zipped part of the pack does not unzip: ' + e.message); }
  return out;
}

/** Every placement in a map square's object file: { id, x, y, plane, type, turn }. left: bytes after the end mark. */
function readPlacements(obj) {
  let o = 0; const places = [];
  const smart = () => { if (obj[o] < 128) return obj[o++]; const w = ((obj[o] << 8) | obj[o + 1]) - 32768; o += 2; return w; };
  const big = () => { let total = 0, v = smart(); while (v === 32767) { total += 32767; v = smart(); } return total + v; };
  let id = -1, cut = false;
  for (;;) {
    if (o >= obj.length) { cut = true; break; }
    const inc = big(); if (inc === 0) break; id += inc; let pos = 0;
    for (;;) {
      if (o >= obj.length) { cut = true; break; }
      const p = smart(); if (p === 0) break; pos += p - 1;
      const attr = obj[o++]; places.push({ id, x: (pos >> 6) & 63, y: pos & 63, plane: pos >> 12, type: attr >> 2, turn: attr & 3 });
    }
    if (cut) break;
  }
  return { places, left: obj.length - o, cut };
}

/** The ground of a map square (16-bit codes, the game's current form): per plane, per tile. */
function readGround(terr) {
  let t = 0, cut = null; const planes = [];
  outer: for (let z = 0; z < 4; z++) {
    const P = { floor: new Uint8Array(4096), blocked: new Uint8Array(4096), height: new Int16Array(4096).fill(-1), settings: new Uint8Array(4096), overlay: new Uint16Array(4096), underlay: new Uint16Array(4096) }; planes.push(P);
    for (let x = 0; x < 64; x++) for (let y = 0; y < 64; y++) for (;;) {
      if (t + 2 > terr.length) { cut = `the ground runs out at plane ${z}, tile ${x},${y}`; break outer; }
      const code = (terr[t] << 8) | terr[t + 1], i = x * 64 + y; t += 2;
      if (code === 0) break;
      if (code === 1) { P.height[i] = terr[t++]; break; }
      if (code <= 49) { P.overlay[i] = (terr[t] << 8) | terr[t + 1]; t += 2; if (P.overlay[i]) P.floor[i] = 1; }
      else if (code <= 81) { P.settings[i] = code - 49; if (P.settings[i] & 1) P.blocked[i] = 1; }
      else { P.underlay[i] = code - 81; P.floor[i] = 1; }
    }
  }
  return { planes, left: terr.length - t, cut };
}

/**
 * Plugin scripts that show this square: one that names its pack file ("8515.pack"), or one that calls replaceMapRegion
 * in a folder where a script has the region number as a constant (the Angel of Death's arena builds the file name from
 * REGION_ID in the script beside it). The plugin folder is large and can be slow to read, so this looks for a few
 * seconds only (opt.seconds, 6), likeliest folders first, and says whether it finished.
 */
function shownBy(server, region, opt) {
  const want = `${region}.pack`, number = new RegExp(`(^|[^0-9.])${region}([^0-9]|$)`), hits = [], root = path.join(server.dir, 'plugins'), until = Date.now() + ((opt && opt.seconds) || 6) * 1000;
  // folders that usually hold a place's script are read first, with everything under them
  const LIKELY = /boss|area|arena|world|minigame|instance|raid|dungeon|event/i;
  let read = 0, complete = true, front = 0; const queue = [[root, 0, false]];   // the first `front` entries are the likely ones
  while (queue.length) {
    if (Date.now() > until) { complete = false; break; }
    const [dir, depth, hot] = queue.shift(); let names = []; if (front > 0) front--;
    if (opt && opt.trace) opt.trace.push(path.relative(root, dir).replace(/\\/g, '/'));
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    const callers = [], namers = []; let scripts = 0;
    for (const e of names) {
      if (e.isDirectory()) {
        if (depth >= 3 || e.name === 'node_modules' || e.name === 'data' || e.name.startsWith('.')) continue;
        const isHot = hot || LIKELY.test(e.name), q = [path.join(dir, e.name), depth + 1, isHot];
        if (isHot) queue.splice(front++, 0, q); else queue.push(q);
        continue;
      }
      if (!/\.js$/.test(e.name)) continue;
      scripts++;
      if (Date.now() > until) { complete = false; break; }
      const q = path.join(dir, e.name);
      try {
        if (fs.statSync(q).size >= 400000) continue;
        read++; const text = fs.readFileSync(q, 'latin1'), rel = path.relative(server.dir, q).replace(/\\/g, '/');
        if (text.includes(want)) { hits.push(rel); continue; }
        const calls = text.includes('replaceMapRegion'), names_ = number.test(text);
        if (calls && names_) hits.push(rel); else if (calls) callers.push(rel); else if (names_) namers.push(rel);
      } catch { /* unreadable: skip */ }
    }
    // only in a place's own small folder: in a folder of forty bosses, one script's call and another's number are not a pair
    if (callers.length && namers.length && scripts <= 12) for (const c of callers) hits.push(`${c} (the region number is in ${path.basename(namers[0])} beside it)`);
  }
  return { scripts: hits, read, complete };
}

/**
 * The whole check. Returns a report with `problems` (the place is not whole: something will not load or not show),
 * `warnings` (it loads, but look at this) and `verdict`. opt.plane: the plane players walk on (0).
 */
function check(studio, region, opt) {
  opt = opt || {};
  const server = studio.server, report = { region, square: [region >> 8, region & 255], base: [(region >> 8) * 64, (region & 255) * 64], pack: `data/regions/${region}.pack`, problems: [], warnings: [] };
  const done = () => { report.verdict = report.problems.length ? 'NOT whole: see problems' : report.warnings.length ? 'whole, with warnings' : 'whole'; return report; };
  if (!Number.isInteger(region) || region < 0 || region > 65535) { report.problems.push('give a game region id (0 to 65535): square x * 256 + square y'); return done(); }
  const file = path.join(server.dir, 'data', 'regions', `${region}.pack`);
  if (!fs.existsSync(file)) { report.problems.push(`${report.pack} is not there`); return done(); }
  const d = fs.readFileSync(file); report.bytes = d.length;
  // the server only replaces a square its own cache has
  let inCache = false; try { inCache = studio.osrs.cache.table(5).has(region); } catch { /* no map index */ }
  if (!inCache) report.problems.push(`the game's cache has no map square ${region}: the server refuses to replace a square its cache does not have ("pack archive IDs do not match the active cache")`);
  const pk = readPack(d, region); report.header = pk.header; report.problems.push(...pk.problems);
  if (!pk.objects || !pk.terrain) return done();
  if (pk.trailing) report.warnings.push(`${pk.trailing} bytes after the end of the pack are never read`);
  // ---- objects
  const pl = readPlacements(pk.objects);
  if (pl.cut) report.problems.push('the object list stops before its end mark'); else if (pl.left) report.warnings.push(`${pl.left} bytes after the object list's end mark`);
  const bundles = serverBundles(server), owner = new Map();
  for (const b of bundles.values()) for (const r of b.definitions) if (r.kind === 'loc') { if (owner.has(r.id)) report.problems.push(`object ${r.id} is defined in two bundles (${owner.get(r.id).bundle} and ${b.id}): the later one wins`); owner.set(r.id, { bundle: b.id, row: r }); }
  const placedIds = [...new Set(pl.places.map((p) => p.id))].sort((a, b) => a - b), byType = {}, fromBundle = {}, undefinedIds = [], ownCache = [];
  for (const p of pl.places) byType[p.type] = (byType[p.type] || 0) + 1;
  const custom = server.customModels(), modelsSeen = new Map(), badRows = [], unreadCodes = new Set(), defOf = new Map();
  for (const id of placedIds) {
    const own = owner.get(id);
    if (!own) { let inGame = false; try { inGame = !!studio.osrs.cache.file(2, 6, id); } catch { /* no config */ } (inGame ? ownCache : undefinedIds).push(id); continue; }
    fromBundle[own.bundle] = (fromBundle[own.bundle] || 0) + 1;
    let data; try { data = Buffer.from(own.row.dataBase64, 'base64'); } catch { badRows.push(id); continue; }
    if (own.row.crc !== undefined && (crc32(data) >>> 0) !== (own.row.crc >>> 0)) { badRows.push(id); continue; }
    const def = readLocDef(data); if (def.unread !== null) unreadCodes.add(def.unread);
    defOf.set(id, Object.assign(def, { symbol: own.row.symbol }));
    if (!def.models.length) report.warnings.push(`object ${id} (${own.row.symbol}) has no model: nothing is drawn for it`);
    for (const [m] of def.models) { if (!modelsSeen.has(m)) modelsSeen.set(m, []); modelsSeen.get(m).push(id); }
  }
  if (undefinedIds.length) report.problems.push(`${undefinedIds.length} placed object ids are defined nowhere (no bundle, not in the game's cache), so nothing is drawn there: ${few(undefinedIds, 12).join(', ')}`);
  if (badRows.length) report.problems.push(`${badRows.length} object definitions do not match their crc, and the server refuses a whole bundle for one bad row: ${few(badRows, 12).join(', ')}`);
  if (unreadCodes.size) report.warnings.push(`object definitions use codes this check does not read (${[...unreadCodes].join(', ')}): their models were read, the fields after that code were not`);
  // ---- models
  let bytes = 0, biggest = 0, triangles = 0; const notListed = [], noFile = [], unreadable = [], tooBig = [];
  for (const [m, users] of modelsSeen) {
    if (m < 1000000) { let has = false; try { has = studio.osrs.hasModel(m); } catch { /* no model index */ } if (!has) notListed.push(`${m} (object ${users[0]})`); continue; }
    const rel = custom[String(m)]; if (!rel) { notListed.push(`${m} (object ${users[0]})`); continue; }
    const f = server.modelFile(rel); if (!fs.existsSync(f)) { noFile.push(rel); continue; }
    const b = fs.readFileSync(f); bytes += b.length; biggest = Math.max(biggest, b.length);
    if (b.length > MODEL_CAP) tooBig.push(`${rel} ${b.length} bytes`);
    try { triangles += Model.decode(b).nf; } catch (e) { unreadable.push(`${rel}: ${e.message}`); }
  }
  if (notListed.length) report.problems.push(`${notListed.length} models are in no list (custom-models.json or the game's cache), so their objects are invisible: ${few(notListed, 8).join(', ')}`);
  if (noFile.length) report.problems.push(`${noFile.length} model files are listed in custom-models.json but missing from data/models: ${few(noFile, 8).join(', ')}`);
  if (unreadable.length) report.problems.push(`${unreadable.length} model files do not read as models: ${few(unreadable, 4).join('; ')}`);
  if (tooBig.length) report.problems.push(`${tooBig.length} models are over ${MODEL_CAP} bytes and will not fit one packet: ${few(tooBig, 6).join(', ')}`);
  report.objects = { placements: pl.places.length, ids: placedIds.length, idRange: placedIds.length ? [placedIds[0], placedIds[placedIds.length - 1]] : null, byPlacementType: byType, planes: [...new Set(pl.places.map((p) => p.plane))].sort(), fromBundle, fromTheGameCache: ownCache.length,
    read: 'type 22 is a floor decoration (the painted floor), 10 and 11 stand on the tile, 0 to 3 are walls, 4 to 8 wall decorations' };
  report.models = { count: modelsSeen.size, bytes, biggest, cap: MODEL_CAP, triangles };
  // ---- the client's own rules for standing an object on a tile (at most five; dropped whole when a tile is full or off its scene)
  const lim = clientLimits(pl.places.map((p) => { const d = defOf.get(p.id) || {}, turned = p.turn & 1; return { x: p.x, y: p.y, type: p.type, sizeX: turned ? d.sizeY : d.sizeX, sizeY: turned ? d.sizeX : d.sizeY, name: d.symbol || `object ${p.id}` }; }));
  report.client = { standingObjects: lim.standing, mostOnOneTile: lim.mostOnOneTile, limitOnOneTile: 5, reachPastTheSquare: lim.past.list };
  if (lim.dropped.length) report.problems.push(`the game client keeps at most 5 standing objects on a tile and drops a whole object when a tile under it is full: ${lim.dropped.length} are not drawn (${few(lim.dropped, 6).join('; ')})`);
  if (lim.past.list.length) report.warnings.push(`${lim.past.list.length} objects reach past the map square (up to ${lim.past.east} tiles east, ${lim.past.north} north). The client drops an object that leaves its 104-tile scene: in a private copy of the square they are drawn only if the player stands at local x ${lim.showsFrom.x} or more and y ${lim.showsFrom.y} or more when the scene is built (where the fight puts the player)`);
  // ---- ground
  const g = readGround(pk.terrain);
  if (g.cut) report.problems.push(g.cut); else if (g.left) report.warnings.push(`${g.left} bytes after the ground's last tile`);
  const wp = opt.plane === undefined ? 0 : +opt.plane, P = g.planes[wp];
  if (P) {
    let floor = 0, open = 0, noFloor = [], x0 = 64, y0 = 64, x1 = -1, y1 = -1, uneven = 0; const overlays = new Set();
    for (let x = 0; x < 64; x++) for (let y = 0; y < 64; y++) { const i = x * 64 + y; if (P.floor[i]) floor++; if (P.overlay[i]) overlays.add(P.overlay[i]); if (P.height[i] > 1) uneven++; if (!P.blocked[i]) { open++; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); if (!P.floor[i]) noFloor.push(`${x},${y}`); } }
    report.ground = { plane: wp, tilesWithAFloor: floor, floorKinds: overlays.size, walkable: open, walkableBox: open ? [x0, y0, x1, y1] : null, walkableWithoutAFloor: noFloor.length, tilesWithAHeight: uneven,
      read: 'tiles are local (0 to 63): add the base to get world tiles. A tile you can walk on needs a floor, or the client will not let you click it' };
    if (noFloor.length && noFloor.length < open) report.warnings.push(`${noFloor.length} of the ${open} walkable tiles have no floor, so they cannot be clicked: ${few(noFloor, 10).join('  ')}`);
    if (!open) report.warnings.push('no tile of this plane can be walked on');
    report.walkMap = P.blocked; report.floorMap = P.floor;
  }
  const others = g.planes.map((q, z) => (z === wp ? 0 : q.floor.reduce((n, v) => n + v, 0))).reduce((n, v) => n + v, 0);
  if (others) report.ground.otherPlanes = `${others} tiles on other planes have a floor`;
  // ---- sizes: one packet each
  const mapSquare = 7 + pk.terrain.length + pk.objects.length;
  const strip = (b) => { const o = Object.assign({}, b); delete o.file; return o; };
  const defsPacket = 5 + zlib.deflateSync(Buffer.from(JSON.stringify({ gamemodeId: 'server', datasets: [{ key: 'definitionArchives', rows: [...bundles.values()].map(strip) }] }))).length;
  report.packets = { mapSquare, mapSquareLimit: REGION_CAP, objectBundles: defsPacket, objectBundlesLimit: DEFS_CAP, bundles: [...bundles.keys()] };
  if (mapSquare > REGION_CAP) report.problems.push(`the map square is ${mapSquare} bytes and one packet holds ${REGION_CAP}`);
  if (defsPacket > DEFS_CAP) report.problems.push(`all object bundles together are ${defsPacket} bytes zipped and one packet holds ${DEFS_CAP}`);
  // ---- does anything show it?
  if (opt.search !== false) {
    const by = shownBy(server, region, { seconds: opt.seconds });
    report.shownBy = by.scripts.length ? by.scripts : by.complete ? [] : `not found in the ${by.read} plugin scripts read in the time allowed (--seconds 30 looks longer)`;
    if (!by.scripts.length && by.complete) report.warnings.push(`no plugin script names ${region}.pack, so nothing shows this square (a script calls core.MapRegionReplacementManager.replaceMapRegion(${region}, "${report.pack}"))`);
  }
  report.placements = pl.places;
  return done();
}

/** The square from straight above as the check read it: floor grey, walkable green, object tiles marked. A PNG. */
function picture(report, scale) {
  const png = require('./png'), s = Math.max(2, scale || 8), W = 64 * s, px = Buffer.alloc(W * W * 4);
  const put = (x, y, c) => { const o = (y * W + x) * 4; px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = 255; };
  for (let x = 0; x < 64; x++) for (let y = 0; y < 64; y++) {
    const i = x * 64 + y, walk = report.walkMap && !report.walkMap[i], floor = report.floorMap && report.floorMap[i];
    const c = walk ? (floor ? [70, 150, 80] : [200, 60, 60]) : floor ? [90, 90, 96] : [24, 24, 28];
    for (let dx = 0; dx < s; dx++) for (let dy = 0; dy < s; dy++) put(x * s + dx, (63 - y) * s + dy, (dx === 0 || dy === 0) ? c.map((v) => v * 0.85) : c);
  }
  for (const p of report.placements || []) { if (p.type === 22) continue; const cx = p.x * s + (s >> 1), cy = (63 - p.y) * s + (s >> 1); for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) if (cx + k >= 0 && cx + k < W && cy + j >= 0 && cy + j < W) put(cx + k, cy + j, [240, 200, 60]); }
  return png.encode(W, W, px);
}

module.exports = { check, picture, readPack, readPlacements, readGround, readLocDef, shownBy };
