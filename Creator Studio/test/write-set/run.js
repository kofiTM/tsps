// writeSet: files already as planned are left alone (no backup copy, no save), the restart is reported, and
// --no-restart holds the restart back only when nothing saved wakes the server by itself.
//   node test/write-set/run.js        (uses a made-up server folder under the system temp folder; touches nothing else)
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { Porter } = require('../../lib/port'), { ServerData } = require('../../lib/serverdata');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-writeset-')), dir = path.join(root, 'server'), ws = path.join(root, 'workspace');
const put = (rel, data) => { const f = path.join(dir, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
const get = (rel) => fs.readFileSync(path.join(dir, ...rel.split('/')));
const model = (n) => Buffer.alloc(40, n);
put('nodemon.json', JSON.stringify({ ignore: ['backups/**', 'data/regions/**', 'logs/**', 'data/restart-trigger.json.ignore'] }));
put('data/definitions/custom-models.json', '{"1":"data/models/a/1.dat"}\n');
put('data/definitions/place.json', '{"id":"place","definitions":[]}\n');
put('data/models/a/1.dat', model(1)); put('data/models/a/2.dat', model(2)); put('data/regions/1.pack', Buffer.alloc(64, 7));
const server = new ServerData(dir), porter = new Porter({ server, workspace: ws });
server._caps = { standalone: false, autoRestart: true };          // a server that restarts when its trigger file is saved
const mtime = (rel) => fs.statSync(path.join(dir, ...rel.split('/'))).mtimeMs, trigger = () => fs.existsSync(server.files.restart);
const files = (o) => Object.entries(o).map(([rel, data]) => ({ rel, data }));
let n = 0; const ok = (what) => { n++; console.log('ok  ' + what); };

// 1. nothing differs: nothing saved, no backup folder, no restart
let before = mtime('data/definitions/custom-models.json');
let r = porter.writeSet('same', files({ 'data/models/a/1.dat': model(1), 'data/definitions/custom-models.json': '{"1":"data/models/a/1.dat"}\n' }), { write: true });
assert.strictEqual(r.ok, true); assert.strictEqual(r.written, false); assert.strictEqual(r.saved, 0); assert.strictEqual(r.leftAlone, 2); assert.match(r.restart, /^none/);
assert.strictEqual(mtime('data/definitions/custom-models.json'), before); assert.strictEqual(trigger(), false);
assert.strictEqual(fs.existsSync(server.backupsDir) ? fs.readdirSync(server.backupsDir).length : 0, 0);
ok('a set that changes nothing saves nothing and leaves the server alone');

// 2. only models and a map pack differ, --no-restart: saved, backed up, JSON untouched, no restart asked for
before = mtime('data/definitions/custom-models.json');
r = porter.writeSet('models only', files({ 'data/models/a/1.dat': model(9), 'data/models/a/2.dat': model(2), 'data/models/a/3.dat': model(3), 'data/regions/1.pack': Buffer.alloc(64, 8), 'data/definitions/custom-models.json': '{"1":"data/models/a/1.dat"}\n' }), { write: true, restart: false });
assert.strictEqual(r.written, true); assert.strictEqual(r.saved, 3); assert.strictEqual(r.leftAlone, 2); assert.match(r.restart, /^not asked for/);
assert.strictEqual(mtime('data/definitions/custom-models.json'), before, 'the unchanged JSON was saved again'); assert.strictEqual(trigger(), false);
assert.deepStrictEqual(get('data/models/a/1.dat'), model(9)); assert.deepStrictEqual(get('data/models/a/3.dat'), model(3));
assert.deepStrictEqual(fs.readFileSync(path.join(r.backupDir, 'data', 'models', 'a', '1.dat')), model(1));
assert.strictEqual(fs.existsSync(path.join(r.backupDir, 'data', 'models', 'a', '2.dat')), false, 'an unchanged file was copied to the backup');
assert.strictEqual(fs.existsSync(path.join(r.backupDir, 'data', 'definitions', 'custom-models.json')), false, 'an unchanged JSON was copied to the backup');
const first = r.manifest;
ok('with --no-restart a models-only change is saved and backed up, and no restart is asked for');

// 3. the same kind of change without the flag asks for the restart
r = porter.writeSet('models again', files({ 'data/models/a/2.dat': model(5) }), { write: true });
assert.strictEqual(r.saved, 1); assert.match(r.restart, /^asked for/); assert.strictEqual(trigger(), true);
fs.unlinkSync(server.files.restart);
ok('without the flag a models-only change asks for the restart');

// 4. a JSON file changes: the server restarts by itself, the flag does not matter, nothing is asked for
r = porter.writeSet('with json', files({ 'data/models/a/4.dat': model(4), 'data/definitions/custom-models.json': '{"1":"data/models/a/1.dat","4":"data/models/a/4.dat"}\n' }), { write: true, restart: false });
assert.strictEqual(r.saved, 2); assert.match(r.restart, /^by itself/); assert.strictEqual(trigger(), false);
ok('a changed JSON file restarts the server by itself, flag or no flag');

// 5. undo of the first change: the replaced files come back, the new one goes to _to_delete, untouched files stay
const u = porter.undo(first);
assert.strictEqual(u.ok, true); assert.deepStrictEqual(get('data/models/a/1.dat'), model(1)); assert.deepStrictEqual(get('data/regions/1.pack'), Buffer.alloc(64, 7));
assert.strictEqual(fs.existsSync(path.join(dir, 'data', 'models', 'a', '3.dat')), false); assert.deepStrictEqual(get('data/models/a/2.dat'), model(5), 'undo touched a file its change had left alone');
assert.ok(fs.readdirSync(server.toDeleteDir).length === 1);
ok('undo puts back what was replaced, moves what was new to _to_delete and leaves the rest');

// 6. a script in the set only brings its warning when it would really change
put('plugins/x/Fight.js', 'module.exports = 1;\n');
r = porter.writeSet('script same', files({ 'plugins/x/Fight.js': 'module.exports = 1;\n', 'data/models/a/2.dat': model(7) }), {});
assert.strictEqual(r.warnings.some((w) => /server script/.test(w)), false, 'an unchanged script was reported as a change');
r = porter.writeSet('script differs', files({ 'plugins/x/Fight.js': 'module.exports = 2;\n' }), {});
assert.strictEqual(r.warnings.some((w) => /server script/.test(w)), true);
ok('a script that is already as planned brings no "this changes a server script" warning');

// 7. a dry run still lists every file with whether it differs
r = porter.writeSet('dry', files({ 'data/models/a/1.dat': model(1), 'data/models/a/2.dat': model(6) }), {});
assert.strictEqual(r.written, false); assert.deepStrictEqual(r.files.map((f) => f.unchanged), [true, false]);
ok('a dry run lists each file and says which are unchanged');
console.log(`\n${n} checks passed (made-up server: ${root})`);
