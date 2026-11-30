// "together --stage <folder>": a set of planned files kept between commands (lib/stage.js). Checked on a made-up
// server folder under the system temp folder; touches nothing else.
//   node test/stage/run.js
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { Stage } = require('../../lib/stage');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-stage-')), server = path.join(root, 'server'), dir = path.join(root, 'set'), recipes = path.join(root, 'recipes');
const put = (base, rel, data) => { const f = path.join(base, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };
let n = 0; const ok = (what) => { n++; console.log('ok  ' + what); };

put(server, 'data/definitions/custom-seqs.json', '{"rows":[1]}\n');
const bossRecipe = put(recipes, 'boss.json', '{"name":"boss"}'), areaRecipe = put(recipes, 'arena.json', '{"name":"arena","install":[{"from":"arena/Fight.js","to":"plugins/Fight.js"}]}'), script = put(recipes, 'arena/Fight.js', 'module.exports = 1;\n');
const model = Buffer.from([1, 2, 3, 250, 251, 0, 255]);

// 1. a new set: sound, empty, and it keeps bytes as bytes and text as text
let s = Stage.open(dir, server);
assert.deepStrictEqual(s.check(), []); assert.strictEqual(s.empty, true);
s.add(bossRecipe, 'boss', [{ rel: 'data/models/boss/osrs.dat', data: model, why: 'model' }, { rel: 'data\\definitions\\custom-seqs.json', data: '{"rows":[1,2]}\n', why: 'animations' }]);
s = Stage.open(dir, server);                                   // as the next command would find it
assert.strictEqual(s.empty, false); assert.deepStrictEqual(s.check(), []);
let files = s.files();
assert.strictEqual(files.length, 2); assert.ok(Buffer.isBuffer(files[0].data)); assert.deepStrictEqual(files[0].data, model);
assert.strictEqual(files[1].rel, 'data/definitions/custom-seqs.json'); assert.strictEqual(files[1].data, '{"rows":[1,2]}\n'); assert.strictEqual(files[1].from, 'boss');
ok('a set kept in a folder gives back exactly what was planned (bytes as bytes, text as text, paths with forward slashes)');

// 2. a second recipe planned on top replaces the shared file and keeps what the server had when the set began
s.add(areaRecipe, 'arena', [{ rel: 'data/definitions/custom-seqs.json', data: '{"rows":[1,2,3]}\n' }, { rel: 'plugins/Fight.js', data: fs.readFileSync(script, 'utf8') }], [script]);
s = Stage.open(dir, server); files = s.files();
assert.strictEqual(files.length, 3); assert.strictEqual(files.find((f) => f.rel.endsWith('custom-seqs.json')).data, '{"rows":[1,2,3]}\n'); assert.strictEqual(files.find((f) => f.rel.endsWith('custom-seqs.json')).from, 'arena');
assert.deepStrictEqual(s.check(), []); assert.strictEqual(s.summary().recipes.length, 2);
ok('a later recipe replaces a file an earlier one planned; the set stays sound');

// 3. what makes a set unsafe
const seqs = path.join(server, 'data', 'definitions', 'custom-seqs.json'), before = fs.readFileSync(seqs);
fs.writeFileSync(seqs, '{"rows":[9]}\n'); assert.ok(s.check().some((t) => /custom-seqs\.json on the server changed/.test(t))); fs.writeFileSync(seqs, before); assert.deepStrictEqual(s.check(), []);
put(server, 'data/models/boss/osrs.dat', model); assert.ok(s.check().some((t) => /osrs\.dat on the server changed/.test(t)), 'a file that did not exist when the set began and exists now is a change'); fs.unlinkSync(path.join(server, 'data', 'models', 'boss', 'osrs.dat')); assert.deepStrictEqual(s.check(), []);
fs.writeFileSync(bossRecipe, '{"name":"boss","x":1}'); assert.ok(s.check().some((t) => /boss\.json was changed after it was planned/.test(t))); fs.writeFileSync(bossRecipe, '{"name":"boss"}'); assert.deepStrictEqual(s.check(), []);
fs.writeFileSync(script, 'module.exports = 2;\n'); assert.ok(s.check().some((t) => /Fight\.js, which recipe arena\.json installs, was changed/.test(t))); fs.writeFileSync(script, 'module.exports = 1;\n'); assert.deepStrictEqual(s.check(), []);
const staged = path.join(dir, ...s.doc.files[0].file.split('/')), kept = fs.readFileSync(staged);
fs.writeFileSync(staged, Buffer.from([0])); assert.ok(s.check().some((t) => /planned copy of .* is missing or damaged/.test(t))); fs.writeFileSync(staged, kept); assert.deepStrictEqual(s.check(), []);
ok('a set is refused when the server, a recipe, an installed script or a planned copy changed after planning');

// 4. a written set is closed; --fresh and another server folder begin a new one
s.markWritten('2026-11-28-160000-test');
let t = Stage.open(dir, server); assert.strictEqual(t.empty, true); assert.match(t.note, /written already/);
s = Stage.open(dir, server); s.add(bossRecipe, 'boss', [{ rel: 'data/models/boss/osrs.dat', data: model }]);
assert.strictEqual(Stage.open(dir, server).empty, false); assert.strictEqual(Stage.open(dir, server, { fresh: true }).empty, true);
t = Stage.open(dir, path.join(root, 'another-server')); assert.strictEqual(t.empty, true); assert.match(t.note, /another server folder/);
ok('a set that was written is never offered again; --fresh and another server folder begin an empty one');
console.log(`\n${n} checks passed`);
