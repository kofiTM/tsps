// Makes ui/hd-environments.js from the game client's own 117 HD plugin, so the Studio lights a model the way each
// area of the game does.   node test/hd/make-environments.js <game client folder> > ui/hd-environments.js
// The game client folder is the one that holds game/plugins/hd/HdEnvironment.ts (Server/client).
'use strict';
const fs = require('fs'), path = require('path');
function read(clientDir) {
  const file = path.join(clientDir, 'game', 'plugins', 'hd', 'HdEnvironment.ts');
  const text = fs.readFileSync(file, 'utf8'), out = [], seen = new Set();
  const byte = (list) => list.split(',').map((v) => Math.round(Number(v) * 255));
  const re = /\{"name":"([A-Za-z0-9_]+)","ambient":([-0-9.e]+),"ambientColor":\[([^\]]+)\],"lightStrength":([-0-9.e]+),"directionalColor":\[([^\]]+)\],"lightPitch":([-0-9.e]+),"lightYaw":([-0-9.e]+)/g;
  let m;
  while ((m = re.exec(text))) { if (seen.has(m[1])) continue; seen.add(m[1]); out.push([m[1], Number(m[2]), byte(m[3]), Number(m[4]), byte(m[5]), Number(m[6]), Number(m[7])]); }
  // the plugin's own default (areas it has no entry for), written as code rather than data
  const d = /DEFAULT_ENVIRONMENT[^=]*=\s*\{([\s\S]*?)\};/.exec(text);
  let def = null;
  if (d) {
    const num = (k) => { const q = new RegExp(k + ':\\s*([^,\\n]+)').exec(d[1]); return q ? Function('"use strict"; return (' + q[1] + ')')() : undefined; };
    const arr = (k) => { const q = new RegExp(k + ':\\s*\\[([^\\]]+)\\]').exec(d[1]); return q ? q[1].split(',').map((v) => Math.round(Function('"use strict"; return (' + v + ')')() * 255)) : undefined; };
    def = ['default', num('ambient'), arr('ambientColor'), num('lightStrength'), arr('directionalColor'), num('lightPitch'), num('lightYaw')];
  }
  return { file, def, list: out };
}
if (require.main === module) {
  const dir = process.argv[2];
  if (!dir) { console.error('use: node test/hd/make-environments.js <game client folder> > ui/hd-environments.js'); process.exit(2); }
  const r = read(dir);
  if (!r.def || r.list.length < 10) { console.error(`could not read the environments from ${r.file}`); process.exit(2); }
  const row = (e) => `    ${JSON.stringify(e)},`;
  process.stdout.write(`// The light of each area under the game's 117 HD plugin: [name, ambient strength, ambient colour (0-255), sun strength,
// sun colour (0-255), sun pitch, sun yaw (degrees)]. The first row is the plugin's default, used wherever an area has
// no entry of its own. Made by test/hd/make-environments.js from the game client's game/plugins/hd/HdEnvironment.ts.
// The values come from 117 HD (c) 2021 117, BSD 2-Clause licence: docs/LICENSE-117HD.txt.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HD_ENVIRONMENTS = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  return [
${[r.def].concat(r.list).map(row).join('\n')}
  ];
});
`);
}
module.exports = { read };
