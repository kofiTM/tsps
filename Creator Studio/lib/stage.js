'use strict';
// A set of planned files kept on disk between runs, for "together --stage <folder>": several recipes planned one
// command at a time (a big boss, its helpers and its arena can take minutes to plan, and some shells stop a command
// after two or three), then written into the game ONCE.
//
//   <folder>/stage.json     what is in the set: each recipe planned so far, and each file it would write
//   <folder>/files/...      the planned bytes of each file
//
// Nothing here touches the game. Before anything is added or written the set is checked, and refused when
//   * a file on the server is no longer what it was when the set began to be planned (someone else wrote to it),
//   * a recipe in the set, or a script file a recipe installs, was changed after it was planned,
//   * a staged file is not the bytes that were planned.
// A refused set is started again with --fresh. A set that has been written is never written twice.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
const asBytes = (d) => (Buffer.isBuffer(d) ? d : Buffer.from(String(d), 'utf8'));
const norm = (rel) => String(rel).replace(/\\/g, '/');

class Stage {
  constructor(dir, serverDir) {
    this.dir = path.resolve(dir); this.serverDir = path.resolve(serverDir);
    this.doc = { version: 1, server: this.serverDir, began: null, recipes: [], files: [], written: null };
  }
  /** Opens the set in `dir` (or begins an empty one: when there is none, when it was already written, or with fresh). */
  static open(dir, serverDir, opt) {
    const s = new Stage(dir, serverDir), f = path.join(s.dir, 'stage.json');
    if (!(opt && opt.fresh) && fs.existsSync(f)) {
      let doc = null; try { doc = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { doc = null; }
      if (doc && doc.version === 1 && !doc.written && doc.server === s.serverDir) s.doc = doc;
      else if (doc && doc.written) s.note = `the set in ${s.dir} was written already (${doc.written}): a new one begins`;
      else if (doc && doc.server !== s.serverDir) s.note = `the set in ${s.dir} was planned for another server folder (${doc.server}): a new one begins`;
    }
    return s;
  }
  get empty() { return this.doc.files.length === 0; }
  _server(rel) { const p = path.join(this.serverDir, ...norm(rel).split('/')); return fs.existsSync(p) ? md5(fs.readFileSync(p)) : null; }
  /** Everything that makes the set unsafe to build on or to write: [text]. Empty when it is sound. */
  check() {
    const bad = [];
    for (const f of this.doc.files) {
      const p = path.join(this.dir, f.file);
      if (!fs.existsSync(p) || md5(fs.readFileSync(p)) !== f.md5) bad.push(`the planned copy of ${f.rel} is missing or damaged`);
      if (this._server(f.rel) !== f.was) bad.push(`${f.rel} on the server changed after this set began to be planned`);
    }
    for (const r of this.doc.recipes) {
      if (!fs.existsSync(r.file)) { bad.push(`recipe ${r.file} is gone`); continue; }
      if (md5(fs.readFileSync(r.file)) !== r.md5) bad.push(`recipe ${r.file} was changed after it was planned`);
      for (const s of r.sources || []) if (!fs.existsSync(s.file) || md5(fs.readFileSync(s.file)) !== s.md5) bad.push(`${s.file}, which recipe ${path.basename(r.file)} installs, was changed after it was planned`);
    }
    return bad;
  }
  /** The staged files as Porter.writeSet takes them: [{ rel, data, why, from }]. */
  files() {
    return this.doc.files.map((f) => { const b = fs.readFileSync(path.join(this.dir, f.file)); return { rel: f.rel, data: f.text ? b.toString('utf8') : b, why: f.why, from: f.from }; });
  }
  /**
   * Adds one recipe's planned files; a file an earlier recipe planned too is replaced (the later plan was made on top
   * of the earlier one). sources: the script files beside the recipe that it installs, so a later edit is noticed.
   */
  add(recipeFile, name, planned, sources) {
    fs.mkdirSync(path.join(this.dir, 'files'), { recursive: true });
    if (!this.doc.began) this.doc.began = new Date().toISOString();
    const byRel = new Map(this.doc.files.map((f) => [f.rel, f])); let next = this.doc.files.reduce((n, f) => Math.max(n, parseInt(path.basename(f.file), 10) + 1 || 0), 0);
    for (const p of planned) {
      const rel = norm(p.rel), data = asBytes(p.data), had = byRel.get(rel);
      const file = had ? had.file : 'files/' + String(next++).padStart(4, '0') + '-' + rel.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-90);
      fs.writeFileSync(path.join(this.dir, ...file.split('/')), data);
      byRel.set(rel, { rel, file, text: typeof p.data === 'string', md5: md5(data), why: p.why || '', from: name, was: had ? had.was : this._server(rel) });
    }
    this.doc.files = [...byRel.values()];
    const abs = path.resolve(recipeFile);
    this.doc.recipes = this.doc.recipes.filter((r) => r.file !== abs);
    this.doc.recipes.push({ file: abs, name, md5: md5(fs.readFileSync(abs)), at: new Date().toISOString(), files: planned.length,
      sources: (sources || []).map((s) => ({ file: path.resolve(s), md5: md5(fs.readFileSync(s)) })) });
    this.save();
  }
  save() { fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(path.join(this.dir, 'stage.json'), JSON.stringify(this.doc, null, 1) + '\n'); }
  /** The set went into the game: it is closed, so the same files are never written a second time from it. */
  markWritten(key) { this.doc.written = key || new Date().toISOString(); this.save(); }
  summary() { return { folder: this.dir, began: this.doc.began, recipes: this.doc.recipes.map((r) => ({ recipe: path.basename(r.file), name: r.name, plannedAt: r.at, files: r.files })), files: this.doc.files.length }; }
}
module.exports = { Stage };
