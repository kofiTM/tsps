'use strict';
// Can this game client animate a custom SKELETAL NPC (a boss ported with bone animations, like TzKal-Zuk)?
//
// It runs the GAME CLIENT'S OWN code on the server's real data, outside the browser, in two halves:
//   page    the skeleton row, every animation, the sequences that point at them, the model's bone weights, merge,
//           light and animateSkeletal
//   worker  an EMPTY copy of the client's registries is given only what the page hands a render worker, and then has
//           to load the sequence and move the model
// The worker half is the one that failed for Zuk on 27 Nov 2026. The client's WebGPU renderer poses every skeletal
// NPC in a render worker; the workers were sent the custom models but not the custom animations, so he stood in his
// base pose (a T-pose) while his highlight outline, which is built on the page, was animated.
// docs/AGENT-GUIDE.md section 9 tells the whole story, and section 5.11 how to use this.
//
// The client's modules are loaded in a child process (this file runs itself), so nothing of the client stays in the
// Studio's own process. It needs the client's source folder beside the server, with its node_modules (TypeScript).
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const MARK = '@@skeletal-check@@', PART = 30000;

/** The game client's source folder: beside the server folder on the servers this Studio knows. */
function clientDir(serverDir) {
  for (const rel of ['../client', 'client', '../../client']) {
    const d = path.resolve(serverDir, rel);
    if (fs.existsSync(path.join(d, 'custom', 'seqs', 'CustomSkeletal.ts'))) return d;
  }
  return null;
}

/** Read from the client's source, without running it: does it hand custom animations to its render workers? */
function handOver(client) {
  const read = (...q) => { try { return fs.readFileSync(path.join(client, ...q), 'utf8'); } catch { return null; } };
  const pool = read('game', 'worker', 'RenderDataWorkerPool.ts'), sk = read('custom', 'seqs', 'CustomSkeletal.ts'), sq = read('custom', 'seqs', 'CustomSeqRegistry.ts');
  const r = { workerPoolFound: pool !== null,
    sendsSequences: !!pool && /key:\s*["']customSeqs["']/.test(pool), sendsSkeletal: !!pool && /key:\s*["']customSkeletal["']/.test(pool),
    registriesKeepRows: !!sk && /static getAll\s*\(/.test(sk) && !!sq && /static getAll\s*\(/.test(sq) };
  // no worker pool file: a client built another way, which this cannot judge
  r.ok = r.workerPoolFound ? r.sendsSequences && r.sendsSkeletal && r.registriesKeepRows : null;
  return r;
}

const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const groupsOf = (serverDir) => readJson(path.join(serverDir, 'data', 'definitions', 'custom-skeletal.json'), {});
const seqRowsOf = (serverDir) => { const j = readJson(path.join(serverDir, 'data', 'definitions', 'custom-seqs.json'), []); return Array.isArray(j) ? j : []; };

/** The skeletal groups this server has, and the sequence ids its scripts can play for each. */
function list(studio) {
  if (studio.standalone) return [];
  const all = groupsOf(studio.server.dir), rows = seqRowsOf(studio.server.dir);
  return Object.keys(all).map((name) => {
    const ids = new Set((all[name].anims || []).map((a) => a.id)), mine = rows.filter((r) => r.skeletal && ids.has(r.skeletal.id));
    return { group: name, skeletons: (all[name].bases || []).map((b) => b.id), animations: ids.size,
      sequences: mine.map((r) => ({ id: r.id, name: r.name, frames: r.skeletal.end, loops: !!r.skeletal.loop })) };
  });
}

/** What both commands need before the client's code can run: a server, the group, the client's source and its TypeScript. */
function prepare(studio, group, opts) {
  if (studio.standalone) return { error: 'No game server is set, so there is no game client to run. Set one with the Game folder button, or "node cli.js setup --server <folder>".' };
  const server = studio.server.dir, all = groupsOf(server);
  if (!group || !all[group]) return { error: group ? `There is no skeletal group called "${group}" in data/definitions/custom-skeletal.json.` : 'Say which group: node cli.js skeletal list shows them.', groups: Object.keys(all) };
  const client = opts.client ? path.resolve(String(opts.client)) : clientDir(server);
  if (!client) return { error: `The game client's source folder was not found beside ${server} (looked for client/custom/seqs/CustomSkeletal.ts). Give it with --client <folder>.` };
  if (!fs.existsSync(path.join(client, 'node_modules', 'typescript', 'lib', 'typescript.js'))) return { error: `The client at ${client} has no node_modules/typescript, which is used to run the client's own code. Run the client's install (yarn or npm install) first.` };
  let cacheName = ''; try { cacheName = path.basename(studio.server.cacheDir()); } catch { /* the default revision is used */ }
  return { job: { client, server, group, model: opts.model ? path.resolve(String(opts.model)) : null, cacheName } };
}

/** Runs this file as a child process with the job, and returns what it printed after the mark. */
function runChild(job, timeout) {
  const run = spawnSync(process.execPath, [__filename, JSON.stringify(job)], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: timeout || 300000 });
  const line = (run.stdout || '').split(/\r?\n/).find((l) => l.startsWith(MARK));
  if (!line) return { error: 'It did not finish' + (run.error ? ': ' + run.error.message : run.signal ? ' (stopped: ' + run.signal + ')' : '') + '.', lastOutput: ((run.stderr || '') + '\n' + (run.stdout || '')).split(/\r?\n/).filter(Boolean).slice(-12) };
  return JSON.parse(line.slice(MARK.length));
}

function check(studio, group, opts = {}) {
  const ready = prepare(studio, group, opts);
  if (ready.error) return { verdict: 'no', summary: ready.error, groups: ready.groups };
  const result = runChild({ mode: 'check', ...ready.job }, opts.timeout);
  if (result.error) return { verdict: 'no', summary: result.error, lastOutput: result.lastOutput };
  result.handOver = handOver(ready.job.client);
  const failed = (half) => result.steps.some((s) => s.half === half && !s.ok);
  if (failed('page')) {
    result.verdict = 'broken';
    result.summary = 'The data or the client cannot play this, on the page itself: ' + result.problems[0];
  } else if (failed('worker') || result.handOver.ok === false) {
    result.verdict = 'page-only';
    result.summary = 'It animates on the page, but a render worker cannot pose it. On the WebGPU renderer this NPC will stand in its base pose (a T-pose) in game while its highlight outline moves. The client has to send its workers the customSeqs and customSkeletal rows: docs/AGENT-GUIDE.md section 5.11.';
    if (result.handOver.ok === false && !failed('worker')) result.problems.push('The client\'s RenderDataWorkerPool.ts does not send customSeqs and customSkeletal to its workers.');
  } else {
    result.verdict = 'works';
    result.summary = `Every step passed: ${result.animations} animation(s) decode, ${result.sequences.length} sequence(s) point at them, and the model moves both on the page and as a render worker would build it.` + (result.handOver.ok === null ? ' (This client has no RenderDataWorkerPool.ts, so how it reaches its workers was not judged.)' : '');
  }
  return result;
}

/** The child's one line of output. A pipe is written in the background, so the process leaves only once it is through. */
function print(o) { process.stdout.write(MARK + JSON.stringify(o) + '\n', () => process.exit(0)); }

// ---- the child process: the client's own code ------------------------------------------------------------------
function child(job) {
  const steps = [], problems = [], { client: CL, server: SV } = job;
  const step = (half, name, fn) => {
    try { const r = fn(); steps.push({ half, step: name, ok: true, ...(typeof r === 'string' ? { found: r } : {}) }); return r === undefined ? true : r; }
    catch (e) { const why = String((e && e.message) || e); steps.push({ half, step: name, ok: false, error: why }); problems.push(`${name}: ${why}`); return null; }
  };
  const finish = (extra) => print({ group: job.group, client: CL, model: null, animations: 0, sequences: [], ...extra, steps, problems });
  try {
    const ts = require(path.join(CL, 'node_modules', 'typescript', 'lib', 'typescript.js'));
    require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }, fileName: filename }).outputText, filename);
    const load = (rel) => step('page', `the client's ${rel} loads`, () => require(path.join(CL, rel)));
    const SK = load('custom/seqs/CustomSkeletal.ts'), LD = load('custom/seqs/CustomSeqLoaders.ts'), RG = load('custom/seqs/CustomSeqRegistry.ts'), MD = load('rs/model/ModelData.ts'), ST = load('rs/config/seqtype/SeqType.ts');
    if (!SK || !LD || !RG || !MD || !ST) return finish({});
    const revision = +((/(\d{3})/.exec(job.cacheName || '') || [0, 242])[1]);
    const cacheInfo = { name: job.cacheName || 'osrs-' + revision, game: 'oldschool', revision };
    const index = JSON.parse(fs.readFileSync(path.join(SV, 'data', 'definitions', 'custom-skeletal.json'), 'utf8'))[job.group];
    const seqRows = seqRowsOf(SV), anims = index.anims || [], bases = index.bases || [];
    const animIds = new Set(anims.map((a) => a.id)), mine = seqRows.filter((r) => r.skeletal && animIds.has(r.skeletal.id));
    // the rows exactly as the server plugin sends them: one per skeleton, each animation in parts
    const rows = [];
    for (const b of bases) rows.push({ kind: 'base', id: b.id, data: fs.readFileSync(path.join(SV, 'data', 'skeletal', b.file)).toString('base64') });
    for (const a of anims) {
      const d = fs.readFileSync(path.join(SV, 'data', 'skeletal', a.file)), parts = Math.max(1, Math.ceil(d.length / PART));
      for (let p = 0; p < parts; p++) rows.push({ kind: 'anim', id: a.id, part: p, parts, data: d.subarray(p * PART, (p + 1) * PART).toString('base64') });
    }
    const loaders = () => {
      const template = new ST.SeqType(0, cacheInfo), seqBases = new LD.CustomSeqBaseLoader({ load: () => undefined, clearCache() {} }, cacheInfo);
      return { template, bases: seqBases, types: new LD.CustomSeqTypeLoader({ load: () => template, getCount: () => 0, clearCache() {} }), skeletal: new SK.CustomSkeletalSeqLoader(undefined, seqBases) };
    };
    // what GamemodeContentStore.loadFromPayload does with the two datasets: customSeqs replaces, customSkeletal adds up
    const receive = (seqs, skeletal) => { RG.CustomSeqRegistry.clear(); for (const r of seqs) RG.CustomSeqRegistry.register(r); for (const r of skeletal) SK.CustomSkeletalRegistry.register(r); };

    // ---- the page ------------------------------------------------------------------------------------------------
    SK.CustomSkeletalRegistry.clear(); receive(seqRows, rows);
    const page = loaders();
    for (const b of bases) step('page', `skeleton row ${b.id} decodes`, () => { const base = page.bases.load(b.id); if (!base || !base.skeletalBase) throw new Error('it is not a skeletal base'); return base.skeletalBase.bones.length + ' bones'; });
    step('page', `${anims.length} skeletal animation(s) decode`, () => {
      const bad = []; let good = 0;
      for (const a of anims) { let q = null; try { q = page.skeletal.load(a.id); } catch (e) { bad.push(`${a.id} (${e.message})`); continue; } if (q) good++; else bad.push(a.id + ' (not loaded)'); }
      if (bad.length) throw new Error(`${bad.length} failed: ${bad.slice(0, 6).join(', ')}`);
      return good + ' decoded';
    });
    step('page', 'sequences in custom-seqs.json point at them', () => {
      if (!mine.length) throw new Error('no row in custom-seqs.json has skeletal.id set to one of this group\'s animations, so the server has no sequence id to play');
      const wrong = mine.filter((r) => { const t = page.types.load(r.id); return t === page.template || !t.isSkeletalSeq() || t.getSkeletalDuration() <= 0; });
      if (wrong.length) throw new Error('not loaded as skeletal: ' + wrong.map((r) => r.id).slice(0, 8).join(', '));
      return `${mine.length}: ${mine.slice(0, 4).map((r) => r.id).join(', ')}${mine.length > 4 ? ' ...' : ''}`;
    });
    const decodeFile = (f) => { const raw = fs.readFileSync(f); return MD.ModelData.decode(new Int8Array(raw.buffer, raw.byteOffset, raw.length)); };
    const weights = (m) => (m.animMayaGroups ? m.animMayaGroups.filter(Boolean).length : 0);
    let modelPath = job.model;
    if (!modelPath) {   // the group's own model folder: take the model with the most bone weights
      const dir = path.join(SV, 'data', 'models', job.group); let best = 0;
      if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.dat'))) { try { const w = weights(decodeFile(path.join(dir, name))); if (w > best) { best = w; modelPath = path.join(dir, name); } } catch { /* not a model this client reads */ } }
    }
    const build = () => MD.ModelData.merge([decodeFile(modelPath)], 1).light(64, 850, -30, -50, -30);
    const movedBy = (m, seq, frame) => { const x = Int32Array.from(m.verticesX), y = Int32Array.from(m.verticesY), z = Int32Array.from(m.verticesZ); m.animateSkeletal(seq, frame); let n = 0; for (let i = 0; i < m.verticesCount; i++) if (m.verticesX[i] !== x[i] || m.verticesY[i] !== y[i] || m.verticesZ[i] !== z[i]) n++; return n; };
    const first = mine[0];
    const modelOk = modelPath
      ? step('page', `model ${path.relative(SV, modelPath)} keeps its bone weights`, () => { const d = decodeFile(modelPath); if (!weights(d)) throw new Error('it has no bone weights, so a skeletal animation cannot move it'); const m = build(); if (!weights(m)) throw new Error('the bone weights are lost when the client merges and lights it'); return `${d.verticesCount} vertices, bone weights on ${weights(d)}`; })
      : step('page', 'a model with bone weights', () => { throw new Error(`none found in data/models/${job.group}: give one with --model <file.dat>`); });
    if (modelOk && first) step('page', `sequence ${first.id} moves the model`, () => {
      const seq = page.skeletal.load(first.skeletal.id), end = first.skeletal.end | 0, counts = [];
      for (const f of [0, end >> 1, Math.max(0, end - 1)]) counts.push([f, movedBy(build(), seq, f)]);
      if (counts.every(([, n]) => n === 0)) throw new Error('no vertex moved at any frame');
      return counts.map(([f, n]) => `frame ${f}: ${n}`).join(', ') + ' vertices moved';
    });

    // ---- a render worker: empty registries, given only what the page hands over ------------------------------------
    const canHandOver = typeof RG.CustomSeqRegistry.getAll === 'function' && typeof SK.CustomSkeletalRegistry.getAll === 'function';
    if (!canHandOver) step('worker', 'the page can hand its animation rows to a worker', () => { throw new Error('CustomSeqRegistry / CustomSkeletalRegistry have no getAll(): this client keeps custom animations on the page only'); });
    else {
      const sent = JSON.parse(JSON.stringify({ seqs: RG.CustomSeqRegistry.getAll(), skeletal: SK.CustomSkeletalRegistry.getAll() }));
      step('worker', 'the page hands over every row', () => { if (sent.seqs.length !== seqRows.length || sent.skeletal.length !== rows.length) throw new Error(`${sent.seqs.length} of ${seqRows.length} sequence rows and ${sent.skeletal.length} of ${rows.length} skeletal rows`); return `${sent.seqs.length} sequence rows, ${sent.skeletal.length} skeletal rows`; });
      RG.CustomSeqRegistry.clear(); SK.CustomSkeletalRegistry.clear();
      const worker = loaders();
      if (first) {
        const emptyKnows = worker.types.load(first.id) !== worker.template;
        receive(sent.seqs, sent.skeletal);
        step('worker', `sequence ${first.id} loads from the rows`, () => { if (emptyKnows) throw new Error('the empty worker already knew it, so this half tested nothing'); const t = worker.types.load(first.id); if (t === worker.template || !t.isSkeletalSeq()) throw new Error('not a skeletal sequence'); return `skeletal animation ${t.skeletalId}, ${t.getSkeletalDuration()} frames`; });
        const seq = step('worker', `skeletal animation ${first.skeletal.id} decodes`, () => { const q = worker.skeletal.load(first.skeletal.id); if (!q) throw new Error('not loaded'); return q; });
        if (seq && modelOk) step('worker', 'it moves the model', () => { const f = (first.skeletal.end | 0) >> 1, n = movedBy(build(), seq, f); if (!n) throw new Error('no vertex moved at frame ' + f); return `frame ${f}: ${n} vertices moved`; });
      }
    }
    finish({ model: modelPath ? path.relative(SV, modelPath) : null, animations: anims.length, sequences: mine.map((r) => r.id) });
  } catch (e) {
    problems.push('the check itself stopped: ' + String((e && e.stack) || e).split('\n').slice(0, 3).join(' | '));
    steps.push({ half: 'page', step: 'run the check', ok: false, error: String((e && e.message) || e) });
    finish({});
  }
}

// ---- pictures: a skeletal animation posed by the client's own code, drawn by the Studio --------------------------
/**
 * A sheet of one skeletal sequence: `count` frames evenly spaced (or the frames given), left to right, top to bottom.
 * `seq` is the game's sequence id (custom-seqs.json), the skeletal animation id, or the RS3 sequence id.
 * The camera is fixed on the rest pose, so travel inside the animation (a leap, a lunge) shows as travel.
 */
function look(studio, group, seq, opts = {}) {
  const ready = prepare(studio, group, opts);
  if (ready.error) return { ok: false, summary: ready.error, groups: ready.groups };
  const frames = opts.frames ? String(opts.frames).split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0) : null;
  const r = runChild({ mode: 'pose', ...ready.job, seq: +seq, frames, count: Math.max(1, Math.min(96, +opts.count || 16)) }, opts.timeout);
  if (r.error) return { ok: false, summary: r.error, lastOutput: r.lastOutput, sequences: r.sequences };
  const R = require('./raster'), Model = require('./model');
  const m = { fmt: 'new', nv: r.mesh.nv, nf: r.mesh.nf, vx: Int32Array.from(r.mesh.vx), vy: Int32Array.from(r.mesh.vy), vz: Int32Array.from(r.mesh.vz),
    fa: Int32Array.from(r.mesh.fa), fb: Int32Array.from(r.mesh.fb), fc: Int32Array.from(r.mesh.fc), col: Uint16Array.from(r.mesh.col),
    rtype: r.mesh.rtype ? Int8Array.from(r.mesh.rtype) : null, alpha: r.mesh.alpha ? Uint8Array.from(r.mesh.alpha) : null,
    prio: null, priority: 0, fskin: null, vskin: null, ftex: null, bones: null, weights: null };
  const b = Model.bounds(m), size = Math.max(120, Math.min(480, +opts.size || 240));
  const centre = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  const reach = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) * (+opts.room || 1.5);   // room around the rest pose for swings and travel
  const yaw = opts.yaw === undefined ? 0.5 : +opts.yaw, pitch = opts.pitch === undefined ? -0.3 : +opts.pitch;
  const tiles = r.poses.map((p) => R.render(m, { positions: Float64Array.from(p), yaw, pitch, size, centre, scale: size / reach }));
  const cols = Math.min(+opts.cols || 8, tiles.length), out = path.resolve(String(opts.out || path.join(studio.workspace, 'renders', `skeletal-${group}-${r.sequence}.png`)));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, R.sheet(tiles, cols));
  return { ok: true, wrote: out, sequence: r.sequence, name: r.name, skeletalAnimation: r.animation, lengthFrames: r.end, seconds: +(r.end / 50).toFixed(2), loops: r.loops,
    frames: r.frames, layout: `${cols} across, left to right then down`, model: r.model, tile: size };
}

function poseChild(job) {
  const { client: CL, server: SV } = job, done = print;
  try {
    const ts = require(path.join(CL, 'node_modules', 'typescript', 'lib', 'typescript.js'));
    require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }, fileName: filename }).outputText, filename);
    const SK = require(path.join(CL, 'custom/seqs/CustomSkeletal.ts')), LD = require(path.join(CL, 'custom/seqs/CustomSeqLoaders.ts')), MD = require(path.join(CL, 'rs/model/ModelData.ts'));
    const revision = +((/(\d{3})/.exec(job.cacheName || '') || [0, 242])[1]), cacheInfo = { name: job.cacheName || 'osrs-' + revision, game: 'oldschool', revision };
    const index = JSON.parse(fs.readFileSync(path.join(SV, 'data', 'definitions', 'custom-skeletal.json'), 'utf8'))[job.group];
    const ids = new Set((index.anims || []).map((a) => a.id)), mine = seqRowsOf(SV).filter((r) => r.skeletal && ids.has(r.skeletal.id));
    const row = mine.find((r) => r.id === job.seq || r.skeletal.id === job.seq || r.skeletal.id === 2000000000 + job.seq);
    if (!row) return done({ error: `No skeletal sequence ${job.seq} in group "${job.group}".`, sequences: mine.map((r) => ({ id: r.id, name: r.name })) });
    const anim = index.anims.find((a) => a.id === row.skeletal.id);
    SK.CustomSkeletalRegistry.clear();
    for (const b of index.bases || []) SK.CustomSkeletalRegistry.register({ kind: 'base', id: b.id, data: fs.readFileSync(path.join(SV, 'data', 'skeletal', b.file)).toString('base64') });
    SK.CustomSkeletalRegistry.register({ kind: 'anim', id: anim.id, part: 0, parts: 1, data: fs.readFileSync(path.join(SV, 'data', 'skeletal', anim.file)).toString('base64') });
    const seq = new SK.CustomSkeletalSeqLoader(undefined, new LD.CustomSeqBaseLoader({ load: () => undefined, clearCache() {} }, cacheInfo)).load(anim.id);
    if (!seq) return done({ error: `Skeletal animation ${anim.id} did not decode with this client.` });
    const decodeFile = (f) => { const raw = fs.readFileSync(f); return MD.ModelData.decode(new Int8Array(raw.buffer, raw.byteOffset, raw.length)); };
    const weights = (m) => (m.animMayaGroups ? m.animMayaGroups.filter(Boolean).length : 0);
    let modelPath = job.model;
    if (!modelPath) { const dir = path.join(SV, 'data', 'models', job.group); let best = 0; if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.dat'))) { try { const w = weights(decodeFile(path.join(dir, name))); if (w > best) { best = w; modelPath = path.join(dir, name); } } catch { /* not a model */ } } }
    if (!modelPath) return done({ error: `No model with bone weights in data/models/${job.group}: give one with --model <file.dat>.` });
    const merged = MD.ModelData.merge([decodeFile(modelPath)], 1), nv = merged.verticesCount, nf = merged.faceCount;
    const list = (t, n, mask) => { if (!t) return null; const o = new Array(n); for (let i = 0; i < n; i++) o[i] = mask ? t[i] & mask : t[i]; return o; };
    const mesh = { nv, nf, vx: list(merged.verticesX, nv), vy: list(merged.verticesY, nv), vz: list(merged.verticesZ, nv),
      fa: list(merged.indices1, nf), fb: list(merged.indices2, nf), fc: list(merged.indices3, nf),
      col: list(merged.faceColors, nf, 0xffff), alpha: list(merged.faceAlphas, nf, 0xff), rtype: list(merged.faceRenderTypes, nf, 3) };
    if (!mesh.fa || !mesh.col) return done({ error: 'This client\'s ModelData has no indices1 / faceColors fields under those names; found: ' + Object.keys(merged).slice(0, 40).join(', ') });
    const end = Math.max(1, row.skeletal.end | 0);
    const frames = job.frames && job.frames.length ? job.frames.map((f) => Math.min(f, end)) : Array.from({ length: job.count }, (_, i) => Math.round(i * (end - 1) / Math.max(1, job.count - 1)));
    const poses = frames.map((f) => {
      const m = MD.ModelData.merge([decodeFile(modelPath)], 1).light(64, 850, -30, -50, -30);
      m.animateSkeletal(seq, f);
      if (m.verticesCount !== nv) throw new Error('the lit model has ' + m.verticesCount + ' vertices, the merged one ' + nv);
      const p = new Array(nv * 3); for (let i = 0; i < nv; i++) { p[i * 3] = m.verticesX[i]; p[i * 3 + 1] = m.verticesY[i]; p[i * 3 + 2] = m.verticesZ[i]; }
      return p;
    });
    done({ mesh, frames, poses, sequence: row.id, name: row.name, animation: anim.id, end, loops: !!row.skeletal.loop, model: path.relative(SV, modelPath) });
  } catch (e) { done({ error: 'Posing stopped: ' + String((e && e.stack) || e).split('\n').slice(0, 3).join(' | ') }); }
}

if (require.main === module) { const job = JSON.parse(process.argv[2]); (job.mode === 'pose' ? poseChild : child)(job); }
module.exports = { check, look, list, clientDir, handOver };
