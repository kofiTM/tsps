'use strict';
// RS3 creatures for the app's "RS3 bosses" tab and the "rs3boss" command: look at one with its own RS3 animations
// playing, and port it when ready. Nothing here invents a new way of porting: it writes the same kind of recipe a
// person writes by hand (recipes/solak.json) and gives it to lib/bossport.js, so what is shown is what would go in.
//
// What it works out by itself, all from the RS3 cache:
//   * the creature's models, size, scale, light and menu options: its RS3 NPC definition (Rs3.npc)
//   * its stand, walk, run and turn: its RS3 animation set (Rs3.bas)
//   * every other animation made for the same skeleton: the sequence index below
// What it cannot know: what each of those other animations is FOR (which is the attack, which the death). The cache
// does not say. They are listed by RS3 id; a person picks the attack and the death, from the RS3 server's code or a
// recording, never by eye alone.
//
// Only frame-animated creatures can be shown: a creature whose stand uses RS3's newer bone animation is refused with
// the reason, not guessed at.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Rs3Anims, decodeSeq } = require('./rs3anim');
const { decodeNpc } = require('./rs3');
const { plan, labelGroups } = require('./bossport');
const { slugify } = require('./build');

/**
 * The RS3 bosses whose stand is frame-animated in build 950 (surveyed 28 Nov 2026): [RS3 NPC id, name].
 * A boss can have several NPCs, and the first one a name search finds is not always the one to show: NPC 22458
 * "Vindicta" carries Gorvek's model too, frozen, because her on-foot animations never move him. The fight's own NPCs
 * are 22459 (Vindicta on foot), 22463 (Gorvek) and 22460 (the two together), so those are listed.
 */
const BOSSES = [[19457, 'Araxxor'], [19464, 'Araxxi'], [22891, 'Telos, the Warden'], [22459, 'Vindicta'], [22463, 'Gorvek'], [22460, 'Gorvek and Vindicta'], [22438, 'Helwyr'], [22442, 'Gregorovic'], [22521, 'The Twin Furies'], [22454, 'Nymora, the Vengeful'], [22453, 'Avaryss, the Unceasing'],
  [16697, 'Kalphite King'], [15454, 'Queen Black Dragon'], [13447, 'Nex'], [14416, 'Vorago'], [25513, 'Solak'], [17149, 'Legio Primus'], [21335, 'Beastmaster Durzag'], [21348, 'Yakamaru'], [25593, 'Seiryu the Azure Serpent'],
  [25653, 'Astellarn'], [25656, 'Verak Lith'], [25662, 'Black stone dragon'], [26053, 'Taraket the Necromancer'], [25587, 'The Sanctum Guardian'], [8133, 'Corporeal Beast'], [6222, 'Kree\'arra'], [6260, 'General Graardor'],
  [6247, 'Commander Zilyana'], [6203, 'K\'ril Tsutsaroth'], [18932, 'Giant mole'], [29609, 'King Black Dragon'], [3200, 'Chaos Elemental'], [15211, 'Har-Aken'], [2745, 'TzTok-Jad'], [21940, 'Amascut, the Devourer'],
  [2883, 'Dagannoth Rex'], [1158, 'Kalphite Queen'], [8576, 'Phoenix'], [7134, 'Bork'], [9176, 'Skeletal horror'], [8349, 'Tormented demon'], [24235, 'False bladed araxyte'], [30692, 'Zemouregal']];
/**
 * RS3 bosses that could NOT be shown when surveyed: their stand uses RS3's newer bone animation, or it could not be
 * read. They are listed so the tab says plainly what does not work yet. Which group a boss lands in is worked out
 * from the cache each time (classify), never taken from these two lists.
 */
const OTHERS = [[27352, 'Raksha, the Shadow Colossus'], [28069, 'Kerapac, the bound'], [27795, 'Arch-Glacor'], [23762, 'Zamorak, Lord of Chaos'], [30690, 'Vorkath'], [26025, 'The Ambassador'], [25589, 'Masuta the Ascended'],
  [27793, 'Orikalka'], [27792, 'Pthentraken'], [27794, 'Rathis'], [22524, 'Rise of the Six'], [18538, 'Ahrim the Blighted'], [30163, 'Hermod, the Spirit of War'], [30165, 'Rasial, the First Necromancer'], [30629, 'Osseous'],
  [31100, 'Kezalam, the Wanderer'], [17431, 'Gate of Elidinis'], [24765, 'The Magister'], [31103, 'Nakatra, Devourer Eternal'], [28526, 'TzKal-Zuk'], [26050, 'Crassian Leviathan'], [31098, 'Vermyx, Brood Mother'], [28392, 'Croesus']];
const GROUPS = { works: 'Works now: old frame animation', still: 'Works now: stands still, RS3 gives it no animation', partly: 'Works in part: some animations are too big',
  nofit: 'Not yet: too big for the game\'s format', bones: 'Not yet: new bone animation', unsure: 'Not yet: could not be read' };
const GROUP_KEYS = Object.keys(GROUPS), SHOWN = new Set(['works', 'still', 'partly']);   // SHOWN: the groups whose creatures can be looked at
/**
 * What building every boss of BOSSES found on build 950 (28 Nov 2026), for the ones that are not simply "works":
 * id -> [group, note, the RS3 name it was found under]. Only a starting point for the list: opening a creature works
 * it out again from the cache in use and keeps that instead.
 */
const SURVEY = { 22521: ['partly', '40 of 44 animations', 'The Twin Furies'], 22454: ['partly', '40 of 44 animations', 'Nymora, the Vengeful'], 22453: ['partly', '40 of 44 animations', 'Avaryss, the Unceasing'],
  25593: ['partly', '3 of 10 animations', 'Seiryu the Azure Serpent'], 25653: ['nofit', '', 'Astellarn'], 25662: ['nofit', '', 'Black stone dragon'], 22460: ['nofit', '', 'Gorvek and Vindicta'] };
const LIST_LIMIT = 80;           // the most animations listed for one creature (the nearest to its stand by RS3 id)
const TRIS = 5800;               // about what one game model file (one 65,535 byte packet) holds
const SEQ_START = 62000, SEQ_END = 64999, BASE_START = 65440, BASE_END = 65535, BASE_ROWS = 8;
const TEMPLATE = 7018;           // the game animation whose other settings every ported boss animation borrows (Vorago, Solak)

// ---------------------------------------------------------------- the sequence index: skeleton -> its RS3 sequences
// A sequence does not say which skeleton it moves; its frames do. The index reads the first frame of every RS3
// sequence once (about 29,000 small files) and is kept in the Studio's workspace, one file per RS3 cache.
const cacheDir = (studio) => studio.rs3.indexDir || path.join(studio.workspace, 'cache');
/**
 * A short name for the RS3 cache in use that does not depend on where its folder is: made from the sizes of its index
 * tables. Rs3.key() includes the folder's path, and the same cache is seen under two paths on the owner's computer
 * (his own, and the one an agent's shell is given), so what one of them worked out the other could not find.
 */
function cacheId(studio) {
  const rs3 = studio.rs3; if (rs3._cacheId) return rs3._cacheId;
  if (!rs3.dir) return (rs3._cacheId = rs3.key());   // a made-up cache in a test
  const sizes = [1, 2, 18, 19, 20, 47, 48].map((i) => { try { return fs.statSync(path.join(rs3.dir, '255', i + '.dat')).size; } catch { return 0; } });
  return (rs3._cacheId = crypto.createHash('sha1').update(sizes.join(':')).digest('hex').slice(0, 10));
}
const indexFile = (studio) => path.join(cacheDir(studio), `rs3-seq-skeletons-${cacheId(studio)}.json`);
const mem = new WeakMap();
function loadIndex(studio) {
  let ix = mem.get(studio.rs3);
  if (!ix) {
    // the index made before it had a path-free name is still good: read it, and keep it under the new name
    for (const f of [indexFile(studio), path.join(cacheDir(studio), `rs3-seq-skeletons-${studio.rs3.key()}.json`)]) {
      try { ix = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { ix = null; }
      if (ix && ix.v === 1) { if (ix.ready && f !== indexFile(studio)) { try { saveIndex(studio, ix); } catch { /* read-only folder: used from memory */ } } break; }
      ix = null;
    }
    if (!ix) ix = { v: 1, ready: false, first: null, base: {} };
    mem.set(studio.rs3, ix);
  }
  return ix;
}
function saveIndex(studio, ix) { const f = indexFile(studio); fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = f + '.part'; fs.writeFileSync(tmp, JSON.stringify(ix)); fs.renameSync(tmp, f); }
/**
 * Builds the index, for at most budgetMs at a time; call again until ready. Returns { ready, done, total }.
 * What is done so far is saved, so a stop loses nothing.
 */
function buildIndex(studio, budgetMs) {
  const ix = loadIndex(studio), c = studio.rs3.cache, until = Date.now() + (budgetMs === undefined ? 1500 : budgetMs);
  if (ix.ready) return { ready: true, done: ix.total, total: ix.total };
  if (!ix.first) {   // every sequence and its first frame: read from the sequence definitions alone
    ix.first = []; ix.skeletal = 0;
    for (const g of c.groupIds(20).sort((a, b) => a - b)) {
      let files; try { files = c.files(20, g); } catch { continue; }
      for (const [f, d] of files) { try { const s = decodeSeq(g * 128 + f, d); if (s.frames.length) ix.first.push([s.id, s.frames[0]]); else ix.skeletal++; } catch { ix.skeletal++; } }
    }
  }
  const firstOf = new Map(); for (const [, fr] of ix.first) { const g = Math.floor(fr / 65536); if (!firstOf.has(g)) firstOf.set(g, fr % 65536); }
  const groups = [...firstOf.keys()];
  let done = 0, read = 0;
  for (const g of groups) {
    if (ix.base[g] !== undefined) { done++; continue; }
    if (read && Date.now() >= until) break;   // every call reads at least one, so a budget of nothing still gets there
    read++;
    let b = -1;
    try { const files = c.files(48, g); const d = files.get(firstOf.get(g)) || files.values().next().value; if (d && d.length > 2) b = (d[1] << 8) | d[2]; } catch { b = -1; }
    ix.base[g] = b; done++;
  }
  if (done >= groups.length) {
    const by = {};
    for (const [seq, fr] of ix.first) { const b = ix.base[Math.floor(fr / 65536)]; if (b >= 0) (by[b] || (by[b] = [])).push(seq); }
    const ready = { v: 1, ready: true, total: groups.length, sequences: ix.first.length, boneAnimated: ix.skeletal, bySkeleton: by };
    mem.set(studio.rs3, ready); saveIndex(studio, ready);
    return { ready: true, done: groups.length, total: groups.length };
  }
  ix.total = groups.length; saveIndex(studio, ix);
  return { ready: false, done, total: groups.length };
}
function indexState(studio) { const ix = loadIndex(studio); if (ix.ready) return { ready: true, done: ix.total, total: ix.total }; const total = ix.first ? new Set(ix.first.map(([, fr]) => Math.floor(fr / 65536))).size : 0; return { ready: false, done: Object.keys(ix.base).length, total }; }
function onSkeleton(studio, baseId) {
  const ix = loadIndex(studio);
  if (!ix.ready) throw Object.assign(new Error('The list of RS3 animations has not been read yet (it is read once, then kept): run "node cli.js rs3boss index", or open the RS3 bosses tab and wait for it'), { needsIndex: true, status: 409 });
  return ix.bySkeleton[baseId] || [];
}

// ---------------------------------------------------------------- one creature
const savedDir = (studio) => path.join(studio.workspace, 'boss-recipes');
const savedFile = (studio, slug) => path.join(savedDir(studio), slug + '.json');
function loadSaved(studio, slug) { try { return JSON.parse(fs.readFileSync(savedFile(studio, slug), 'utf8')); } catch { return null; } }

/**
 * Which kind of animation a creature stands with: { group: 'works' | 'still' | 'bones' | 'unsure', why, skeleton }.
 * 'works' is RS3's old frame animation (the game's own kind), which the Studio converts. 'still' is a creature RS3
 * gives no animation at all: it is shown as its model stands. 'bones' is RS3's newer bone animation, which the Studio
 * cannot convert yet. This is the quick look; describe() goes further and also finds a frame-animated creature that
 * is too big for the game's format.
 */
function classify(studio, def) {
  if (!def) return { group: 'unsure', why: 'not in this cache' };
  if (!def.models.length) return { group: 'unsure', why: 'RS3 gives it no model of its own' };
  const set = studio.rs3.bas(def.bas);
  if (!set) return { group: 'still', why: 'RS3 gives it no stand or walk set' };
  return standKind(set, infoWith(new Rs3Anims(studio.rs3)));
}
/** A sequence's kind, with what went wrong in place of an error: kind 'legacy' | 'skeletal' | 'empty' | 'unreadable' | null (not in the cache). */
const infoWith = (A) => (seq) => { try { return A.info(seq) || { id: seq, kind: null, note: 'not in the cache' }; } catch (e) { return { id: seq, kind: /code (25|27) comes before/.test(e.message) ? 'skeletal' : 'unreadable', note: e.message }; } };
/** The first of an animation set's stand, other ways of standing, walk and run that is frame-animated; else why none is. */
function standKind(set, info) {
  let bones = 0, unread = null;
  // its plain stand first; some creatures have none and only "other ways of standing" (the King Black Dragon)
  for (const seq of [set.stand].concat(set.standExtra.map((e) => e.seq), [set.walk, set.run])) { if (!(seq >= 0)) continue;
    const i = info(seq);
    if (i.kind === 'legacy') return { group: 'works', skeleton: i.skeleton, stand: i };
    if (i.kind === 'skeletal') bones++; else if (i.kind === 'unreadable') unread = i.note; }
  if (bones) return { group: 'bones', why: 'its stand uses RS3\'s newer bone animation, which the Studio cannot convert yet' };
  if (unread) return { group: 'unsure', why: 'its stand could not be read: ' + unread };
  return { group: 'still', why: 'its animation set names no stand, walk or run that is in this cache' };
}
// ---- what describe() found, kept per cache so the list can show it without building every creature again
const verdictFile = (studio) => path.join(cacheDir(studio), `rs3-boss-verdicts-${cacheId(studio)}.json`);
const verdictMem = new WeakMap();
let verdictTick = 0;   // goes up whenever a verdict changes, so lists made from them are made again
function verdicts(studio) { let v = verdictMem.get(studio.rs3); if (!v) { try { v = JSON.parse(fs.readFileSync(verdictFile(studio), 'utf8')); } catch { v = {}; } verdictMem.set(studio.rs3, v); } return v; }
function keepVerdict(studio, id, group, note) {
  const v = verdicts(studio), old = v[id];
  if (old && old.group === group && old.note === note) return;
  v[id] = { group, note }; listMemo.key = null; verdictTick++;
  try { const f = verdictFile(studio); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); } catch { /* kept in memory only */ }
}
/**
 * The tab's list. Without words: the known RS3 bosses in their groups, each row { id, name, note, group }. With words
 * of a name (or an id): any RS3 NPC, grouped the same way. A creature's group is its own stand's kind (classify),
 * then what describe() found the last time it was opened, then, for the known bosses, what the survey of build 950
 * found (SURVEY): a frame-animated creature can still be too big for the game's format.
 */
function list(studio, q) {
  const rs3 = studio.rs3, text = String(q || '').trim(), seen = verdicts(studio), order = Object.keys(GROUPS), game = gameUse(studio), A = new Rs3Anims(rs3);
  const row = (id, fallback) => { let d = null; try { d = rs3.npc(id); } catch { d = null; }
    const c = classify(studio, d), level = d && d.combat > 0 ? 'level ' + d.combat : '';
    let group = c.group, note = group === 'bones' ? 'bone animation' : group === 'still' ? 'no animation' : /could not be read/.test(c.why || '') ? 'stand not readable' : c.why;
    if (group === 'works') {
      const known = seen[id] || (SURVEY[id] && d && d.name === SURVEY[id][2] ? { group: SURVEY[id][0], note: SURVEY[id][1] } : null);
      note = level;
      if (known) { group = known.group; if (known.note) note = known.note; }
      if (group === 'works' || group === 'partly') { const g = inGameFor(game, A, c.skeleton, d.name); if (g && g.same) note = 'in the game'; }
    }
    return { id, name: (d && d.name) || fallback || 'RS3 NPC ' + id, group, note: note || '' }; };
  const sorted = (rows) => rows.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  if (text) return sorted((/^\d+$/.test(text) ? (rs3.npc(+text) ? [{ id: +text }] : []) : rs3.searchNpcs(text, 40)).map((r) => row(r.id)));
  const memoKey = rs3.key() + '|' + game.stamp;
  if (listMemo.key === memoKey) return listMemo.rows;
  const rows = sorted(BOSSES.concat(OTHERS).map(([id, name]) => row(id, name)));
  listMemo.key = memoKey; listMemo.rows = rows;
  return rows;
}
const listMemo = { key: null, rows: null };
/**
 * What the game already holds that came from RS3 skeletons: for every skeleton row, which RS3 skeleton it says it is
 * (rs3Skeleton; older rows do not say), how many animations are on it, and the NPCs that stand with one of them.
 */
function gameUse(studio) {
  const rows = new Map(); let seqs = [];
  try { seqs = studio.server.readJson(studio.server.files.seqs, []) || []; } catch { seqs = []; }
  for (const r of seqs) if (r && r.kind === 'base') rows.set(r.id, { id: r.id, rs3Skeleton: Number.isInteger(r.rs3Skeleton) ? r.rs3Skeleton : undefined, data: r.data, animations: 0, npcs: [] });
  const rowOfSeq = new Map();
  for (const r of seqs) if (r && r.kind !== 'base' && r.frames && r.frames.length) { const b = Buffer.from(r.frames[0], 'base64'), row = rows.get((b[0] << 8) | b[1]); if (row) { row.animations++; rowOfSeq.set(r.id, row); } }
  let npcs = [];
  try { npcs = studio.extraNpcs ? [...studio.extraNpcs().values()].map((d) => ({ id: d.id, name: d.name, idle: d.idleSeq })) : (studio.server.definitions().rows || []).filter((r) => r.kind === 'npc' && r.fields).map((r) => ({ id: r.id, name: r.fields.name, idle: r.fields.idleSeqId })); } catch { npcs = []; }
  for (const n of npcs) { const row = rowOfSeq.get(n.idle); if (row) row.npcs.push({ id: n.id, name: n.name }); }
  return { rows, stamp: [...rows.values()].map((r) => `${r.id}:${r.animations}:${r.npcs.length}`).join(',') };
}
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
/**
 * The game's skeleton rows that ARE this RS3 skeleton: rows that say so, and older rows that do not say but hold
 * exactly the same skeleton (Vorago's was written before rows were tagged). null when there are none.
 * same: an NPC of this very name stands on one of them, so this creature itself is in the game. A different name on
 * the same skeleton is another creature that shares it (the Angel of Death and Nex).
 */
function inGameFor(game, A, skeleton, name) {
  if (!game.rows.size) return null;
  let want; const rows = [];
  for (const r of game.rows.values()) {
    if (r.rs3Skeleton === skeleton) { rows.push(r); continue; }
    if (r.rs3Skeleton !== undefined) continue;
    if (want === undefined) { try { want = A.osrsBase(skeleton, 0).toString('base64'); } catch { want = null; } }   // too big for one row: only rows that say so can match
    if (want !== null && r.data === want) rows.push(r);
  }
  if (!rows.length) return null;
  const npcs = [].concat(...rows.map((r) => r.npcs));
  return { rows: rows.map((r) => r.id), animations: rows.reduce((n, r) => n + r.animations, 0), npcs, same: npcs.some((n) => sameName(n.name, name)) };
}
/**
 * Everything the cache says about one RS3 creature, and whether it can be shown.
 * { npc, name, slug, group, convertible, why, models[], size, scale, ambient, contrast, combatLevel, options, recolour,
 *   skeleton, transforms, onSkeleton, listed, idle, shared, animations: [{ rs3, role, frames, seconds }],
 *   cannot: [{ rs3, role, why, tooBig }], bones: { labels, numbers } when its bone labels had to share numbers,
 *   inGame: { rows, animations, npcs: [{ id, name }], same } | null, saved: true when it was ported from here before }
 * The game's format sets two limits a frame-animated RS3 creature can still break, and both are checked here the way
 * a port checks them (lib/bossport.js): an animation may move 255 transforms at once, and a model numbers 255 bones.
 */
function describe(studio, npcId) {
  const rs3 = studio.rs3, def = rs3.npc(npcId);
  if (!def) throw new Error(`RS3 NPC ${npcId} is not in this cache`);
  if (!def.name || def.name === 'null') def.name = 'RS3 NPC ' + npcId;   // a definition RS3 gives no name: it can still be looked at, by its number
  const A = new Rs3Anims(rs3), slug = `${slugify(def.name)}-${npcId}`, inGame = (skeleton) => (skeleton === null || skeleton === undefined ? null : inGameFor(gameUse(studio), A, skeleton, def.name));
  // a creature whose view is kept: what the RS3 cache says of it was worked out then; only the game's side is read now
  const seen = readView(studio, npcId);
  if (seen && seen.described && seen.described.name === def.name) return Object.assign({}, seen.described, { inGame: inGame(seen.described.skeleton), saved: !!loadSaved(studio, slug) });
  const out = examine(studio, def, newCtx(studio));
  out.saved = !!loadSaved(studio, slug);
  if (out.convertible) out.inGame = inGame(out.skeleton);
  keepVerdict(studio, npcId, out.group, noteOf(out));
  return out;
}
/** What one look at the cache keeps while it reads. Nothing in it depends on the creature, only on the cache, so a survey of every NPC shares one. */
function newCtx(studio) { return { A: new Rs3Anims(studio.rs3), info: new Map(), whole: new Map(), model: new Map(), lists: new Map(), sets: new Map() }; }
/** The few words the lists show beside a creature that is not simply "works". */
function noteOf(o) { return o.group === 'partly' ? `${o.listed} of ${o.listed + o.tooBig} animations` : o.note || ''; }
const BONES_WHY = 'Its stand uses RS3\'s newer bone animation, which the Studio cannot convert yet. Only creatures on the old frame animation can be shown.';
/**
 * The animations listed for one RS3 animation set: what it stands with, each animation's role, and the nearest other
 * animations of the same skeleton. The same for every creature that has the set.
 */
function listFor(studio, set, info, whole, A, namedOnly) {
  if (!set) return { kind: { group: 'still', why: 'RS3 gives it no stand or walk set' } };
  const kind = standKind(set, info);
  if (kind.group !== 'works') return { kind };
  const stand = kind.stand, roles = new Map(), role = (seq, name) => { if (seq >= 0 && !roles.has(seq)) roles.set(seq, name); };
  role(set.stand, 'stand'); role(set.walk, 'walk'); role(set.run, 'run'); set.turn.forEach((s, i) => role(s, set.turn.length > 1 ? `turn ${i + 1}` : 'turn'));
  for (const k of ['crawl', 'walkBack', 'runBack']) if (set[k] >= 0) role(set[k], k === 'crawl' ? 'crawl' : k === 'walkBack' ? 'walk back' : 'run back');
  set.standExtra.forEach((e, i) => role(e.seq, `stand, another way ${i + 1}`));
  const base = A.base(stand.skeleton), all = onSkeleton(studio, stand.skeleton);
  // namedOnly (the survey of every NPC): only the animations RS3 names for the set are read, not their neighbours
  const anchor = stand.id, near = namedOnly ? [] : all.filter((s) => !roles.has(s)).sort((a, b) => Math.abs(a - anchor) - Math.abs(b - anchor)).slice(0, Math.max(0, LIST_LIMIT - roles.size)).sort((a, b) => a - b);
  const animations = [], cannot = [];
  // an animation is listed only when every one of its frames reads: one frame in a layout the reader does not know
  // would otherwise stop the whole creature
  for (const [seq, name] of roles) { const i = info(seq), broken = i.kind === 'legacy' && i.skeleton === stand.skeleton ? whole(seq) : null;
    if (i.kind === 'legacy' && i.skeleton === stand.skeleton && !broken) animations.push({ rs3: seq, role: name, frames: i.frames, seconds: i.seconds });
    else cannot.push({ rs3: seq, role: name, why: broken ? 'a frame of it is stored in a way the Studio does not read' : i.kind === 'skeletal' ? 'bone animation: not convertible yet' : i.kind === 'legacy' ? `moves another skeleton (${i.skeleton})` : i.note || 'not readable' }); }
  for (const seq of near) { const i = info(seq); if (i.kind !== 'legacy') continue; if (whole(seq)) cannot.push({ rs3: seq, role: null, why: 'a frame of it is stored in a way the Studio does not read' }); else animations.push({ rs3: seq, role: null, frames: i.frames, seconds: i.seconds }); }
  let maxLabel = 0; for (const l of base.labels) for (const v of l) if (v > maxLabel) maxLabel = v;
  return { kind, roles, skeleton: stand.skeleton, transforms: base.types.length, onSkeleton: all.length, animations, cannot, maxLabel };
}
/**
 * What the RS3 cache says about one creature (def: its RS3 NPC definition): everything describe() returns except the
 * game's side (inGame, saved). Writes nothing and keeps nothing but what ctx holds.
 */
function examine(studio, def, ctx) {
  const rs3 = studio.rs3, A = ctx.A, slug = `${slugify(def.name)}-${def.id}`, plain = infoWith(A);
  const info = (seq) => { if (!ctx.info.has(seq)) ctx.info.set(seq, plain(seq)); return ctx.info.get(seq); };
  const whole = (seq) => { if (!ctx.whole.has(seq)) { let w = null; try { for (const fid of A.seq(seq).frames) A.frame(fid); } catch (e) { w = e.message; } ctx.whole.set(seq, w); } return ctx.whole.get(seq); };
  const part = (m) => { if (!ctx.model.has(m)) { let r; try { const d = rs3.model(m), labels = new Set(); for (let i = 0; i < d.vc; i++) labels.add(d.label[i] === 0xffff ? 0 : d.label[i]);
    r = { model: m, points: d.vc, triangles: d.meshes.reduce((n, x) => n + (x.material >= 0 && !x.hidden ? x.tris.length / 3 : 0), 0), labels }; } catch (e) { r = { model: m, error: e.message }; } ctx.model.set(m, r); } return ctx.model.get(m); };
  if (!ctx.sets.has(def.bas)) ctx.sets.set(def.bas, rs3.bas(def.bas));
  const set = ctx.sets.get(def.bas);
  let L = ctx.lists.get(def.bas);
  if (!L && def.models.length) { L = listFor(studio, set, info, whole, A, !!ctx.lean); ctx.lists.set(def.bas, L); }
  // The survey of every NPC (ctx.lean) reads a creature's models only when its skeleton is big enough for the game's
  // two limits to matter: reading every model of the cache is most of the time a survey takes. A model that does not
  // read, or holds nothing to draw, is then found when the creature is opened, and the list shows it from then on.
  const lean = !!ctx.lean && L && L.kind.group === 'works' && L.transforms <= 255 && L.maxLabel <= 255;
  const parts = lean ? def.models.map((m) => ({ model: m, points: 0, triangles: 1, labels: new Set() })) : def.models.map(part);
  const models = parts.map((p) => (p.error ? { model: p.model, error: p.error } : { model: p.model, points: p.points, triangles: p.triangles }));
  const out = { npc: def.id, name: def.name, slug, convertible: false, why: null, note: '', models, size: def.size, scale: [def.scaleXZ, def.scaleY], ambient: def.ambient, contrast: def.contrast, combatLevel: def.combat,
    group: 'unsure', options: def.options.map((o) => o || null), recolour: def.recolor, animationSet: def.bas, skeleton: null, animations: [], cannot: [], inGame: null, saved: false };
  const stop = (note, why, group) => { out.note = note; out.why = why; if (group) out.group = group; return out; };
  if (!def.models.length) return stop('no model', 'RS3 gives this NPC no model of its own (it is drawn another way, or it is only a marker).');
  if (parts.some((p) => p.error)) return stop('model not readable', 'One of its models could not be read: ' + parts.find((p) => p.error).error);
  if (!parts.some((p) => p.triangles > 0)) return stop('nothing to draw', 'Its models hold nothing to draw (hidden triangles only): RS3 draws it with particles, which the game cannot show.');
  // RS3 gives it no animation at all: it is shown, and ported, as its model stands
  if (L.kind.group === 'still') return Object.assign(out, { convertible: true, group: 'still', still: true, stillWhy: L.kind.why, transforms: 0, onSkeleton: 0, listed: 0, tooBig: 0, idle: null, shared: false });
  if (L.kind.group === 'bones') return stop('', BONES_WHY, 'bones');
  if (L.kind.group !== 'works') return stop('stand not readable', 'It cannot be shown: ' + L.kind.why + '.', L.kind.group);
  const base = A.base(L.skeleton), roles = L.roles;
  out.skeleton = L.skeleton; out.transforms = L.transforms; out.onSkeleton = L.onSkeleton; out.animations = L.animations.slice(); out.cannot = L.cannot.slice();
  // ---- the game's two limits, checked as a port checks them
  const labels = new Set(); for (const p of parts) for (const l of p.labels) labels.add(l);
  const needs = new Map(), needOf = (seq) => { if (!needs.has(seq)) needs.set(seq, A.needOf(L.skeleton, seq, labels)); return needs.get(seq); };
  let tooBig = 0;
  if (base.types.length > 255) {   // a skeleton row holds 255 transforms, so every animation must manage with 255 of them
    for (const a of out.animations.slice()) {
      let n = needOf(a.rs3).size; if (n > 255) n = A.needOf(L.skeleton, a.rs3, labels, true).size;   // without the ones that never change anything in it
      if (n > 255) { tooBig++; out.animations.splice(out.animations.indexOf(a), 1); out.cannot.push({ rs3: a.rs3, role: a.role, tooBig: n, why: `it moves ${n} parts of the skeleton at once, and a game animation can move 255` }); }
    }
  }
  const idle = out.animations.find((a) => a.role === 'stand') || out.animations.find((a) => /^stand/.test(a.role || '')) || null;
  const nofit = (why) => stop('', why, 'nofit');
  if (!out.animations.length || !idle) {
    if (tooBig) return nofit(`${out.animations.length ? 'Its stand moves' : `Every one of its ${tooBig} animations moves`} more parts of its skeleton at once than a game animation can (255; its skeleton has ${base.types.length}). It is frame-animated, so it would convert, but it does not fit the game's animation format as that stands.`);
    // what it stands with is on the newer bone animation, though something else of its set is not
    if ([...roles].some(([seq, name]) => /^stand/.test(name) && info(seq).kind === 'skeletal')) return stop('', BONES_WHY + ' (Its walk or run is on the old frame animation, but there is nothing it could stand with.)', 'bones');
    return stop(out.animations.length ? 'no stand it can read' : 'animations not readable', out.animations.length ? 'RS3 gives it nothing to stand with that the Studio can read.' : 'None of its animations reads whole.');
  }
  if (L.maxLabel > 255 && [...labels].filter((l) => l !== 0).length > 255) {   // more bone labels than a game model numbers: the ones that always move together share one
    let g = labelGroups(base, labels, null);
    if (g.count > 255) { const used = new Set(); for (const a of out.animations) for (const i of needOf(a.rs3)) used.add(i); g = labelGroups(base, labels, used); }
    out.bones = { labels: labels.size, numbers: g.count };
    if (g.count > 255) return nofit(`Its model has ${labels.size} separate bones. Counting the ones its animations always move together as one still leaves ${g.count}, and a game model can number 255. It is frame-animated, so it would convert, but it does not fit the game's model format as that stands.`);
  }
  out.convertible = true; out.group = tooBig ? 'partly' : 'works';
  out.listed = out.animations.length; out.tooBig = tooBig;
  // what it stands with: its plain stand, or the first of its other ways of standing when RS3 gives it no plain one
  out.idle = idle.rs3;
  // more RS3 animations move this skeleton than are listed: it is a skeleton many creatures share, so most are not this creature's
  out.shared = out.onSkeleton > out.listed + out.cannot.filter((c) => !roles.has(c.rs3)).length;
  return out;
}

/** n ids from `from` upward that are not in `taken`. */
function freeIds(n, taken, from, to, what) { const out = []; for (let id = from; out.length < n; id++) { if (id > to) throw new Error(`no free ${what} id left between ${from} and ${to}`); if (!taken.has(id)) { out.push(id); taken.add(id); } } return out; }

/**
 * The boss recipe for one RS3 creature (the same shape as recipes/solak.json). opt:
 *   only: [RS3 sequence ids] port these (its stand is always ported; without "only", every listed one)
 *   attack, death: RS3 sequence ids for its combat line. Without an attack it is ported with no Attack option
 *   name: its name in the game;  step: keep every step-th frame (2);  tris: triangle budget;  tone: model tone
 * A creature ported from here before keeps every id it was given.
 */
function recipeFor(studio, npcId, opt) {
  opt = opt || {};
  const d = opt.described || describe(studio, npcId);
  if (!d.convertible) throw new Error(`${d.name} cannot be shown: ${d.why}`);
  const server = studio.server, saved = loadSaved(studio, d.slug), rows = server.readJson(server.files.seqs, []);
  const tris = Math.round(d.models.reduce((n, m) => n + (m.triangles || 0), 0));
  const model = { rs3: d.models.length > 1 ? d.models.map((m) => m.model) : d.models[0].model, file: `${d.slug}/osrs.dat`, tris: opt.tris || Math.min(TRIS, Math.max(600, tris)) };
  if (d.recolour && d.recolour.length) model.recolour = d.recolour;
  if (opt.tone) model.tone = opt.tone;
  const nameNow = opt.name || (saved && saved.create && saved.create.npc && saved.create.npc.name) || d.name, idNow = saved && saved.create && saved.create.npc && Number.isInteger(saved.create.npc.id) ? saved.create.npc.id : null;
  if (d.still) {   // RS3 gives it no animation: its model as it stands, and an NPC row that plays nothing
    for (const k of ['attack', 'death']) if (opt[k] >= 0) throw new Error(`${k}: ${d.name} has no animations, so it cannot be given one`);
    const fields = { size: d.size, combatLevel: Math.max(0, d.combatLevel), ambient: d.ambient, contrast: d.contrast, actions: d.options.slice(0, 5).map((o) => (o === 'Attack' ? null : o)),
      idleSeqId: -1, walkSeqId: -1, walkBackSeqId: -1, walkLeftSeqId: -1, walkRightSeqId: -1, runSeqId: -1, runBackSeqId: -1, runLeftSeqId: -1, runRightSeqId: -1 };
    if (d.scale[0] !== 128) fields.widthScale = d.scale[0];
    if (d.scale[1] !== 128) fields.heightScale = d.scale[1];
    const npc = { name: nameNow, base: null, fields }; if (idNow !== null) npc.id = idNow;
    return { name: d.slug, about: `${d.name} (RS3 NPC ${d.npc}), written by the Studio's RS3 tabs. RS3 gives it no animation, so it stands as its model is.`, rs3Npc: d.npc, model: Object.assign(model, { still: true }), create: { npc } };
  }
  const stand = d.animations.find((a) => a.rs3 === d.idle) || d.animations[0];
  const only = opt.only && opt.only.length ? new Set(opt.only.map(Number)) : null;
  for (const k of ['attack', 'death']) if (opt[k] !== undefined && opt[k] !== null && opt[k] !== -1) { if (!d.animations.some((a) => a.rs3 === +opt[k])) throw new Error(`${k}: RS3 animation ${opt[k]} is not one of this creature's listed animations`); if (only) only.add(+opt[k]); }
  const want = d.animations.filter((a) => !only || only.has(a.rs3) || a === stand);
  // ids: what it had before stays; new animations take free ids from 62000 up
  const before = new Map(((saved && saved.animations && saved.animations.port) || []).map((p) => [p.rs3, p.id]));
  const taken = new Set(rows.filter((r) => r && r.kind !== 'base').map((r) => r.id)); for (const id of before.values()) taken.add(id);
  const fresh = freeIds(want.filter((a) => !before.has(a.rs3)).length, taken, SEQ_START, SEQ_END, 'animation'); let k = 0;
  const short = d.name.toLowerCase().replace(/,.*$/, '');
  const port = want.map((a) => ({ rs3: a.rs3, id: before.has(a.rs3) ? before.get(a.rs3) : fresh[k++], name: `${short} ${a.role || 'rs3 ' + a.rs3}` }));
  const idOf = new Map(port.map((p) => [p.rs3, p.id])), byRole = (r) => { const a = want.find((x) => x.role === r); return a ? idOf.get(a.rs3) : undefined; };
  // skeleton rows: the ones it had, then free ones
  const usedBases = new Set(rows.filter((r) => r && r.kind === 'base').map((r) => r.id));
  try { for (const g of Object.values(server.readJson(path.join(server.dir, 'data', 'definitions', 'custom-skeletal.json'), {}))) for (const b of g.bases || []) usedBases.add(b.id); } catch { /* optional file */ }
  // a creature ported from here keeps its rows; it never takes the rows of a port made by recipe (those belong to that recipe's list)
  const baseRows = [...new Set((saved && saved.animations && saved.animations.baseRows) || [])];
  for (const id of baseRows) usedBases.add(id);
  if (baseRows.length < BASE_ROWS) baseRows.push(...freeIds(BASE_ROWS - baseRows.length, usedBases, BASE_START, BASE_END, 'skeleton row'));
  const standId = idOf.get(stand.rs3), walkId = byRole('walk') === undefined ? standId : byRole('walk'), runId = byRole('run'), turnId = byRole('turn') === undefined ? byRole('turn 1') : byRole('turn');
  const attack = opt.attack >= 0 ? idOf.get(+opt.attack) : undefined, death = opt.death >= 0 ? idOf.get(+opt.death) : undefined;
  const actions = d.options.slice(0, 5).map((o) => (o === 'Attack' && attack === undefined ? null : o));
  const fields = { size: d.size, combatLevel: Math.max(0, d.combatLevel), ambient: d.ambient, contrast: d.contrast, actions, idleSeqId: standId, walkSeqId: walkId, walkBackSeqId: walkId, walkLeftSeqId: walkId, walkRightSeqId: walkId,
    runSeqId: runId === undefined ? -1 : runId, runBackSeqId: -1, runLeftSeqId: -1, runRightSeqId: -1 };
  if (turnId !== undefined) { fields.turnLeftSeqId = turnId; fields.turnRightSeqId = turnId; }
  if (d.scale[0] !== 128) fields.widthScale = d.scale[0];
  if (d.scale[1] !== 128) fields.heightScale = d.scale[1];
  const npc = { name: nameNow, base: null, fields };
  if (idNow !== null) npc.id = idNow;
  if (attack !== undefined) { const dl = death === undefined ? null : d.animations.find((a) => a.rs3 === +opt.death);
    npc.combat = { anims: { attack, block: -1, death: death === undefined ? -1 : death }, deathTicks: dl ? Math.max(1, Math.ceil(dl.seconds / 0.6)) : 3 }; }
  Object.assign(model, { limit: 1.3, plates: 'auto' });
  return { name: d.slug, about: `${d.name} (RS3 NPC ${d.npc}), written by the Studio's RS3 tabs. Its stand, walk, run and turn are RS3's own animation set; what the other animations are for is not in the cache.`,
    rs3Npc: d.npc, animations: { skeleton: d.skeleton, baseRows, template: TEMPLATE, step: opt.step || 2, port }, model, create: { npc } };
}

/**
 * Plans a creature exactly as a port would (nothing is written) and keeps the result so its animations can be played.
 * One automatic repair each: a model too big for its packet is rebuilt with fewer triangles, and a model that runs
 * into white or goes black in its own light takes the tone the planner's own warning names. Both are said in "notes".
 */
function planFor(studio, npcId, opt) {
  opt = Object.assign({}, opt); const notes = [];
  const described = opt.described || describe(studio, npcId); opt.described = described;
  let recipe, p;
  const restore = () => { try { studio.osrs.setCustomSeqs(studio.server.readJson(studio.server.files.seqs, [])); } catch { /* standalone with no file */ } };
  try {
    for (let pass = 0; pass < 4; pass++) {
      recipe = recipeFor(studio, npcId, opt); p = plan(studio, recipe);
      const big = p.report.problems.find((x) => /lower "tris"/.test(x));
      if (big && recipe.model.tris > 1500) { const next = Math.round(recipe.model.tris * 0.85); notes.push(`the model was too big for one packet at ${recipe.model.tris} triangles: rebuilt with ${next}`); opt.tris = next; continue; }
      if (!opt.tone && !opt.keepTone) {
        const white = p.report.warnings.some((x) => /runs into white/.test(x)), black = p.report.warnings.some((x) => /is black in this NPC's light/.test(x));
        if (white || black) { opt.tone = { all: Object.assign({}, white ? { max: 0.65 } : {}, black ? { gamma: 0.7 } : {}) }; notes.push(`in its own light (ambient ${described.ambient}) the model ${white ? 'ran into white' : ''}${white && black ? ' and ' : ''}${black ? 'went black' : ''}: rebuilt with tone ${JSON.stringify(opt.tone.all)}. A tone is a judgement: look at it, and change "tone" in its recipe if it is wrong`); continue; }
      }
      break;
    }
  } finally { restore(); }
  // a private reader for the planned animations: the Studio's own keeps showing the game as it is
  const view = Object.create(studio.osrs); view.setCustomSeqs(p.rows);
  const created = p.report.created && !Array.isArray(p.report.created) ? p.report.created : null;
  return { recipe, plan: p, notes, described, view, npcId: created ? created.npc : null };
}
// ---------------------------------------------------------------- the view the tab shows, kept on disk
// Building a creature takes seconds (its model is measured in every frame of every animation), and it comes out the
// same every time for the same cache and the same code. So the tab's view of it is kept: its model, what was found,
// and its animations as game rows. workspace/cache/rs3boss-<cache>/<rs3 npc id>.json; a file made by other code
// than this (CODE, below) is built again. "rs3boss build" makes them all ahead of time.
let codeHash = null;
/** A hash of every file in lib/: a kept view is only used by the code that made it. */
function code() {
  if (codeHash) return codeHash;
  const h = crypto.createHash('sha1');
  for (const f of fs.readdirSync(__dirname).filter((x) => x.endsWith('.js')).sort()) h.update(f).update(fs.readFileSync(path.join(__dirname, f)));
  return (codeHash = h.digest('hex').slice(0, 12));
}
const viewFile = (studio, npcId) => path.join(cacheDir(studio), `rs3boss-${cacheId(studio)}`, npcId + '.json');
const views = new Map();   // the last few, in memory
function readView(studio, npcId) {
  const k = cacheId(studio) + ':' + npcId; if (views.has(k)) return views.get(k);
  let v = null; try { v = JSON.parse(fs.readFileSync(viewFile(studio, npcId), 'utf8')); } catch { v = null; }
  if (!v || v.v !== 1 || v.code !== code()) return null;
  views.set(k, v); while (views.size > 6) views.delete(views.keys().next().value);
  return v;
}
/**
 * The tab's view of one creature: { summary (with modelData, the game model as base64), animation(rs3Seq) }.
 * Read from disk when it was built before by this code, else built now (planFor) and kept.
 */
function viewOf(studio, npcId) {
  let v = readView(studio, npcId);
  if (!v) {
    const pv = planFor(studio, npcId, {}), sum = summary(pv), an = pv.recipe.animations || { port: [], baseRows: [] }, mine = new Set(an.port.map((p) => p.id)), rows = new Set(an.baseRows);
    const d = Object.assign({}, pv.described); delete d.inGame; delete d.saved;
    v = { v: 1, code: code(), npc: npcId, built: new Date().toISOString(), described: d,
      summary: Object.assign(sum, { modelData: pv.plan.model ? Buffer.from(pv.plan.model.bytes).toString('base64') : null, files: undefined, created: undefined }),
      port: an.port.map((p) => [p.rs3, p.id]),
      rows: pv.plan.rows.filter((r) => r && (r.kind === 'base' ? rows.has(r.id) : mine.has(r.id))) };
    try { const f = viewFile(studio, npcId); fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = f + '.part'; fs.writeFileSync(tmp, JSON.stringify(v)); fs.renameSync(tmp, f); } catch { /* not kept: built again next time */ }
    views.set(cacheId(studio) + ':' + npcId, v); while (views.size > 6) views.delete(views.keys().next().value);
  }
  if (!v._osrs) { const o = Object.create(studio.osrs); o.setCustomSeqs(v.rows); Object.defineProperty(v, '_osrs', { value: o, enumerable: false }); Object.defineProperty(v, '_ids', { value: new Map(v.port), enumerable: false }); }
  return { summary: v.summary, built: v.built, animation: (rs3Seq) => (v._ids.has(+rs3Seq) ? v._osrs.animation(v._ids.get(+rs3Seq)) : null) };
}
/** Is this creature's view already kept (so opening it is immediate)? */
function hasView(studio, npcId) { return !!readView(studio, npcId); }
/**
 * Builds and keeps the view of every listed boss that can be shown and has none yet, for at most budgetMs.
 * Returns { built: [names], left, failed: [{ id, name, error }] }. Run it again until left is 0.
 */
function buildViews(studio, budgetMs) {
  const until = Date.now() + (budgetMs === undefined ? 100000 : budgetMs), built = [], failed = []; let left = 0;
  for (const [id, name] of BOSSES) {
    if (hasView(studio, id)) continue;
    if (built.length + failed.length && Date.now() >= until) { left++; continue; }
    try { const d = describe(studio, id); if (!d.convertible) continue; viewOf(studio, id); built.push(d.name); } catch (e) { failed.push({ id, name, error: e.message.slice(0, 200) }); }
  }
  return { built, left, failed };
}
// ---------------------------------------------------------------- every RS3 NPC, sorted once (the "RS3 NPCs" tab)
// The tab lists every named NPC of the cache under the same headings as the bosses. Which heading is worked out by
// examine() for each one: its models read, its animation set followed to a skeleton, the game's two limits checked.
// (Its models are read only when its skeleton is big enough for those limits to matter, and only the animations RS3
// names for it are read, not the others of its skeleton: see examine and listFor. Opening a creature reads all of it.)
// That is minutes of reading for a whole cache, so it is done once, in steps, and kept in
// workspace/cache/rs3-npc-survey-<cache>.json. It is NOT every creature built and looked at: opening one builds it,
// and what that finds is kept (verdicts) and shown in the list from then on.
const SURVEY_V = 1;   // put up when examine() changes what it decides, so kept surveys are made again
/**
 * Is this RS3 NPC a pet? The cache ties a follower to what it comes from in its NPC definition's parameters:
 * 477 marks the pets of RS3's pet list, 5051 the ones bought as a token, and 75 is the item a follower is carried as
 * (a kitten's is "Pet kitten"). Summoning familiars carry 75 too, but theirs is a pouch, and they or a slayer's bound
 * creature can be attacked. Checked on build 950, 29 Nov 2026: of 400 NPCs with a 75, all named a real item and 395
 * had that item's name. A few quest followers that are carried as an item (Zanik) count as pets by this rule.
 */
function isPet(studio, def, names) {
  const P = def.params || {};
  if (def.options.includes('Attack')) return false;
  if (P[477] !== undefined || P[5051] !== undefined) return true;
  if (P[75] === undefined) return false;
  if (!names.has(P[75])) { let n = null; try { const it = studio.rs3.item(P[75]); n = it && it.name ? it.name : null; } catch { n = null; } names.set(P[75], n); }
  const item = names.get(P[75]);
  return !!item && !/pouch|scroll|contract/i.test(item);
}
const surveyFile = (studio) => path.join(cacheDir(studio), `rs3-npc-survey-${cacheId(studio)}.json`);
const surveyMem = new WeakMap();
function loadSurvey(studio) {
  let m = surveyMem.get(studio.rs3);
  if (!m) { let doc = null; try { doc = JSON.parse(fs.readFileSync(surveyFile(studio), 'utf8')); } catch { doc = null; }
    if (!doc || doc.v !== SURVEY_V || !Array.isArray(doc.rows)) doc = { v: SURVEY_V, ready: false, next: 0, definitions: 0, unnamed: 0, unread: 0, rows: [] };
    m = { doc, ctx: null, rows: null, stamp: null }; surveyMem.set(studio.rs3, m); }
  return m;
}
function saveSurvey(studio, doc) { const f = surveyFile(studio); fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = f + '.part'; fs.writeFileSync(tmp, JSON.stringify(doc)); fs.renameSync(tmp, f); }
/** How far the survey is: { ready, phase: 'animations' | 'npcs', done, total, npcs }. */
function surveyState(studio) {
  const doc = loadSurvey(studio).doc, ix = indexState(studio);
  if (!ix.ready) return { ready: false, phase: 'animations', done: ix.done, total: ix.total, npcs: 0 };
  let total = 0; try { total = studio.rs3.cache.groupIds(18).length; } catch { total = 0; }
  return { ready: !!doc.ready, phase: 'npcs', done: doc.ready ? total : doc.next, total, npcs: doc.rows.length };
}
/**
 * Sorts every RS3 NPC, for at most budgetMs at a time; call again until ready. What is done so far is saved, so a
 * stop loses nothing. The animation index is made first if it is not there. Each call reads at least 128 NPCs.
 * A row is [id, name, combat level, group (its place in GROUPS), note, skeleton or -1, pet]. pet: 0 no, 1 a pet,
 * 2 a pet that looks exactly like one with a lower number (RS3 keeps several NPCs for one pet): left out of the pets list.
 */
function buildSurvey(studio, budgetMs) {
  const m = loadSurvey(studio), doc = m.doc, until = Date.now() + (budgetMs === undefined ? 1500 : budgetMs);
  if (doc.ready) return surveyState(studio);
  const ix = buildIndex(studio, Math.max(50, until - Date.now()));
  if (!ix.ready) return { ready: false, phase: 'animations', done: ix.done, total: ix.total, npcs: 0 };
  const c = studio.rs3.cache, groups = c.groupIds(18).sort((a, b) => a - b), ctx = m.ctx || (m.ctx = Object.assign(newCtx(studio), { verdict: new Map(), items: new Map(), lean: true }));
  const looks = new Set(doc.looks || []);
  let read = 0;
  while (doc.next < groups.length) {
    if (read && Date.now() >= until) break;
    read++;
    const g = groups[doc.next]; let files; try { files = c.files(18, g); } catch { files = new Map(); }
    for (const [fid, d] of files) {
      doc.definitions++;
      let def; try { def = decodeNpc(g * 128 + fid, d); } catch { doc.unread++; continue; }
      if (!def.name || def.name === 'null') { doc.unnamed++; continue; }
      // the verdict depends on its models and its animation set alone, and thousands of NPCs share both
      const key = def.models.join(',') + '|' + def.bas; let v = ctx.verdict.get(key);
      if (!v) { try { const o = examine(studio, def, ctx); v = [GROUP_KEYS.indexOf(o.group), noteOf(o), Number.isInteger(o.skeleton) ? o.skeleton : -1]; } catch (e) { if (e.needsIndex) throw e; v = [GROUP_KEYS.indexOf('unsure'), 'not readable', -1]; } ctx.verdict.set(key, v); }
      let pet = 0;
      if (isPet(studio, def, ctx.items)) { const look = def.name.toLowerCase() + '|' + key + '|' + JSON.stringify(def.recolor); pet = looks.has(look) ? 2 : 1; looks.add(look); }
      doc.rows.push([def.id, def.name, def.combat, v[0], v[1], v[2], pet]);
    }
    doc.next++;
  }
  doc.looks = doc.next >= groups.length ? undefined : [...looks];
  if (doc.next >= groups.length) { doc.ready = true; m.ctx = null; }
  saveSurvey(studio, doc); m.rows = null;
  return surveyState(studio);
}
/** The survey's rows as the list shows them, each with what opening it found since (verdicts) and whether it is in the game. null until the survey is ready. */
function surveyRows(studio) {
  const m = loadSurvey(studio); if (!m.doc.ready) return null;
  const game = gameUse(studio), stamp = verdictTick + '|' + game.stamp;
  if (m.rows && m.stamp === stamp) return m.rows;
  const seen = verdicts(studio), order = new Map(GROUP_KEYS.map((k, i) => [k, i]));
  const rows = m.doc.rows.map(([id, name, combat, g, note, skeleton, pet]) => { const k = seen[id]; return { id, name, lower: name.toLowerCase(), combat, group: k ? k.group : GROUP_KEYS[g] || 'unsure', note: k ? k.note || '' : note || '', skeleton, pet: pet || 0 }; });
  // by name inside a group, going by its first letter or digit; a name with neither (RS3 has NPCs called "") goes last
  for (const r of rows) r.sort = r.lower.replace(/^[^a-z0-9]+/, '') || '\uffff';
  rows.sort((a, b) => order.get(a.group) - order.get(b.group) || (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : a.id - b.id));
  // the ones that stand in the game already: the same name on the same RS3 skeleton (few, so only they are looked up)
  const names = new Set(); for (const r of game.rows.values()) for (const n of r.npcs) names.add(String(n.name || '').trim().toLowerCase());
  if (names.size) { const A = new Rs3Anims(studio.rs3); for (const r of rows) if ((r.group === 'works' || r.group === 'partly') && r.skeleton >= 0 && names.has(r.lower.trim())) { const g = inGameFor(game, A, r.skeleton, r.name); if (g && g.same) r.inGame = true; } }
  m.rows = rows; m.stamp = stamp;
  return rows;
}
/**
 * The RS3 NPCs tab's list. opt: { q: words of a name, or an RS3 NPC id; group: one group only; offset, limit }.
 * Until the survey is ready: { ready: false, state }. Then { ready, total, named, unnamed, groups, sections }, where
 * a section is { group, title, shown: can it be looked at, count, offset, rows: [{ id, name, note }] }. Without
 * "group" every group that has a match comes back with its first `limit` rows; with it, that group from `offset`.
 */
function npcList(studio, opt) {
  opt = opt || {};
  const rows = surveyRows(studio);
  if (!rows) return { ready: false, state: surveyState(studio) };
  const text = String(opt.q || '').trim().toLowerCase(), limit = Math.max(1, Math.min(500, +opt.limit || 60)), offset = Math.max(0, +opt.offset || 0), doc = loadSurvey(studio).doc;
  let hit = opt.pets ? rows.filter((r) => r.pet === 1) : rows;
  const pool = hit.length;
  if (/^\d+$/.test(text) && opt.pets) hit = hit.filter((r) => r.id === +text);
  else if (/^\d+$/.test(text)) {
    hit = rows.filter((r) => r.id === +text);
    if (!hit.length) {   // a definition the survey left out because it has no name: looked at now
      let def = null; try { def = studio.rs3.npc(+text); } catch { def = null; }
      if (def) { const name = def.name && def.name !== 'null' ? def.name : 'RS3 NPC ' + def.id; let group = 'unsure', note = 'not readable';
        try { const o = examine(studio, Object.assign({}, def, { name }), newCtx(studio)); group = o.group; note = noteOf(o); } catch (e) { if (e.needsIndex) throw e; }
        hit = [{ id: def.id, name, lower: name.toLowerCase(), combat: def.combat, group, note: note || 'RS3 gives it no name' }]; }
    }
  } else if (text) { const words = text.split(/\s+/); hit = hit.filter((r) => words.every((w) => r.lower.includes(w))); }
  const toRow = (r) => ({ id: r.id, name: r.name, note: r.inGame ? 'in the game' : r.note || (r.combat > 0 ? 'level ' + r.combat : '') }), sections = [];
  for (const g of GROUP_KEYS) {
    if (opt.group && opt.group !== g) continue;
    const of = hit.filter((r) => r.group === g), from = opt.group ? offset : 0;
    if (of.length || opt.group) sections.push({ group: g, title: GROUPS[g], shown: SHOWN.has(g), count: of.length, offset: from, rows: of.slice(from, from + limit).map(toRow) });
  }
  return { ready: true, total: hit.length, named: pool, unnamed: doc.unnamed, sameLook: opt.pets ? rows.filter((r) => r.pet === 2).length : 0, groups: GROUPS, sections };
}
const kept = new Map();   // the last few plans made with choices (ticks, attack, death), so a dry run is not planned twice
function preview(studio, npcId, opt) {
  const key = JSON.stringify([studio.rs3.key(), npcId, opt && opt.only ? opt.only.slice().sort() : null, (opt && opt.attack) || null, (opt && opt.death) || null, (opt && opt.name) || null]);
  let hit = kept.get(key);
  if (!hit) { hit = planFor(studio, npcId, opt); hit.key = key; kept.set(key, hit); while (kept.size > 3) kept.delete(kept.keys().next().value); }
  return hit;
}
function forget() { kept.clear(); }
/** One planned animation in the shape the viewer plays (the same as Osrs.animation), by its RS3 sequence id. */
function animation(pv, rs3Seq) { const p = pv.recipe.animations ? pv.recipe.animations.port.find((x) => x.rs3 === +rs3Seq) : null; return p ? pv.view.animation(p.id) : null; }
/** What the app and the command line say about a plan. */
function summary(pv) {
  const r = pv.plan.report, rec = pv.recipe, f = rec.create.npc.fields, d = pv.described;
  return { npc: d.npc, name: rec.create.npc.name, gameNpc: pv.npcId, problems: r.problems, warnings: r.warnings, notes: pv.notes.concat((r.animations && r.animations.notes) || []).slice(0, 400),
    packet: r.animations ? r.animations.packet : null, loginBytesAdded: r.animations && r.animations.packet ? r.animations.packet.customSeqs - r.animations.packet.was : 0,
    idle: d.idle, shared: d.shared, still: !!d.still, rs3Triangles: Math.round(d.models.reduce((n, m) => n + (m.triangles || 0), 0)), model: r.model ? { file: r.model.file, triangles: r.model.triangles, points: r.model.points, bytes: r.model.bytes, inItsLight: r.model.inItsLight, inGame: r.model.inGame, rs3Own: r.model.rs3Own, steps: r.model.steps } : null,
    created: r.created || null, combat: rec.create.npc.combat || null, attackable: (f.actions || []).includes('Attack'),
    animations: (rec.animations ? rec.animations.port : []).map((p) => { const a = d.animations.find((x) => x.rs3 === p.rs3) || {}; return { rs3: p.rs3, id: p.id, name: p.name, role: a.role || null, frames: a.frames, seconds: a.seconds }; }),
    view: { widthScale: f.widthScale || 128, heightScale: f.heightScale || 128, ambient: f.ambient || 0, contrast: (f.contrast || 0) * 5, size: f.size },
    files: pv.plan.files.map((x) => ({ file: x.rel, bytes: Buffer.byteLength(x.data), why: x.why })) };
}
/**
 * Ports a creature: the plan above, written as one change (one backup folder, one restart, one undo key). With
 * write false it only says what would happen. After a write its recipe is kept in workspace/boss-recipes/, so the
 * same creature ported again keeps its ids, and "node cli.js boss <that file>" can rebuild it by hand.
 */
function port(studio, npcId, opt) {
  opt = opt || {};
  const pv = opt.write ? planFor(studio, npcId, opt) : preview(studio, npcId, opt), s = summary(pv), d = pv.described;
  // a creature somebody ported by recipe (Vorago, Solak) is already there with its own ids: a second copy helps nobody
  if (d.inGame && d.inGame.same && !d.saved && !opt.again) s.problems.push(`${d.name} is already in the game (${d.inGame.npcs.filter((n) => sameName(n.name, d.name)).map((n) => 'NPC ' + n.id).slice(0, 4).join(', ')}), with ${d.inGame.animations} animations on its skeleton. It was ported by recipe, not from this tab, so porting it from here would add a second copy under new ids. Open it under Game NPCs, or change it with the recipe it was made with`);
  if (s.problems.length) return Object.assign(s, { ok: false, written: false });
  const w = studio.porter.writeSet(pv.recipe.name, pv.plan.files, { write: !!opt.write, id: pv.npcId === null ? undefined : pv.npcId, restart: opt.restart });
  const out = Object.assign(s, { ok: w.ok, written: !!w.written, write: w });
  if (!w.ok) { out.problems = s.problems.concat(w.problems || []); return out; }
  if (opt.write) {
    const rec = JSON.parse(JSON.stringify(pv.recipe)); if (pv.npcId !== null) rec.create.npc.id = pv.npcId;
    fs.mkdirSync(savedDir(studio), { recursive: true }); fs.writeFileSync(savedFile(studio, rec.name), JSON.stringify(rec, null, 1) + '\n');
    out.recipeFile = savedFile(studio, rec.name); forget();
  }
  return out;
}
module.exports = { BOSSES, OTHERS, GROUPS, GROUP_KEYS, SHOWN, SURVEY, SURVEY_V, LIST_LIMIT, classify, examine, newCtx, noteOf, gameUse, inGameFor, cacheId, code, viewOf, hasView, buildViews, buildIndex, indexState, onSkeleton, list, describe, recipeFor, planFor, preview, animation, summary, port, forget, savedFile,
  buildSurvey, surveyState, npcList, isPet };
