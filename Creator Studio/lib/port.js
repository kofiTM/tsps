'use strict';
// The only code that writes into the game server. A port:
//   1. checks everything the server's loaders check (ids, model ids, file names, packet sizes) BEFORE writing
//   2. backs up every file it will change to Server/server/backups/creator-studio-<name>-<time>/
//   3. writes the model files first (they do not restart the server), then each JSON file once
//   4. records a manifest so the port can be undone
// It never deletes anything in the project: undo moves files to the _to_delete folder next to the server.
const fs = require('fs');
const path = require('path');
const { ServerData, PACKET_LIMIT, ITEM_ID_START, NPC_ID_START, NPC_ID_END, EQUIPMENT_TYPES } = require('./serverdata');
const { SLOT_FIELDS, SLOT_FILES, slugify } = require('./build');

const MODEL_NAME = /^[a-zA-Z0-9._/-]+\.dat$/;
const stamp = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
function writeFileSafe(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.cs-${process.pid}.tmp`;
  try { fs.writeFileSync(tmp, data); fs.renameSync(tmp, file); }
  catch (e) { fs.writeFileSync(file, data); try { fs.unlinkSync(tmp); } catch { /* leftover temp is harmless */ } }
}
/** JSON the way the server's hand-kept files are written: ", " and ": " separators on one line. */
function pyJson(v) {
  if (Array.isArray(v)) return '[' + v.map(pyJson).join(', ') + ']';
  if (v && typeof v === 'object') return '{' + Object.entries(v).map(([k, x]) => JSON.stringify(k) + ': ' + pyJson(x)).join(', ') + '}';
  return JSON.stringify(v);
}
/** Adds or replaces one NPC line in npc-combat-defs.json without reformatting the rest of the file. */
function setCombatLine(text, id, entry) {
  const lines = text.split('\n'), line = `    "${id}": ${pyJson(entry)}`, isEntry = (l) => /^    "\d+": \{/.test(l);
  const at = lines.findIndex((l) => l.startsWith(`    "${id}": {`));
  if (at >= 0) lines[at] = line + (lines[at].trimEnd().endsWith(',') ? ',' : '');
  else {
    let last = -1; lines.forEach((l, i) => { if (isEntry(l)) last = i; });
    if (last < 0) {   // no NPC line yet (the Studio's own export folder starts like this): the first one goes straight after "npcs": {
      const open = lines.findIndex((l) => /^\s*"npcs":\s*\{\s*$/.test(l));
      if (open < 0) throw new Error('npc-combat-defs.json is not laid out as expected');
      lines.splice(open + 1, 0, line);
    } else {
      if (!lines[last].trimEnd().endsWith(',')) lines[last] = lines[last].trimEnd() + ',';
      lines.splice(last + 1, 0, line);
    }
  }
  const out = lines.join('\n'); JSON.parse(out); return out;
}
const jsonText = (value, like) => JSON.stringify(value, null, 2) + (like === undefined || like.endsWith('\n') ? '\n' : '');
const NPC_FIELDS = { name: 'string', desc: 'string', category: 'int', modelIds: 'int[]', chatheadModelIds: 'int[]', size: 'int', combatLevel: 'int', attackLevel: 'int', defenceLevel: 'int', strengthLevel: 'int',
  hitpoints: 'int', rangedLevel: 'int', magicLevel: 'int', attackSpeed: 'int', recolorFrom: 'int[]', recolorTo: 'int[]', actions: 'actions', idleSeqId: 'seq', walkSeqId: 'seq', walkBackSeqId: 'seq',
  walkLeftSeqId: 'seq', walkRightSeqId: 'seq', runSeqId: 'seq', runBackSeqId: 'seq', runLeftSeqId: 'seq', runRightSeqId: 'seq', crawlSeqId: 'seq', turnLeftSeqId: 'seq', turnRightSeqId: 'seq',
  widthScale: 'int', heightScale: 'int', footprintSize: 'int', heightOffset: 'int', rotationSpeed: 'int', ambient: 'int', contrast: 'int', isVisible: 'boolean', isFollower: 'boolean',
  drawMapDot: 'boolean', isInteractable: 'boolean', isClickable: 'boolean', isClipped: 'boolean' };
/**
 * What is wrong (problems) or risky (warnings) in an NPC's fields, by the server's own field names. The NPC screen's
 * port and a boss recipe's "create" both ask here, so they agree.
 * ctx: { osrs, customSeqIds: Set of the server's custom animation ids, caps: ServerData.capabilities() }.
 */
function checkNpcFields(fields, ctx) {
  const problems = [], warnings = [], osrs = ctx.osrs, custom = ctx.customSeqIds || new Set(), caps = ctx.caps || {};
  for (const [k, v] of Object.entries(fields || {})) {
    const t = NPC_FIELDS[k];
    if (!t) { problems.push(`"${k}" is not a field the server accepts on an NPC`); continue; }
    if (t === 'string' && typeof v !== 'string') problems.push(`${k} must be text`);
    if ((t === 'int' || t === 'seq') && !Number.isInteger(v)) problems.push(`${k} must be a whole number`);
    if (t === 'boolean' && typeof v !== 'boolean') problems.push(`${k} must be true or false`);
    if (t === 'int[]' && (!Array.isArray(v) || !v.every(Number.isInteger))) problems.push(`${k} must be a list of whole numbers`);
    if (t === 'actions' && (!Array.isArray(v) || v.length > 5 || !v.every((a) => a === null || typeof a === 'string'))) problems.push('actions must be up to five names (or null)');
    if (t === 'seq' && Number.isInteger(v) && v !== -1 && !osrs.seq(v)) {
      // one of the server's own animations (custom-seqs.json) is fine where the server's cache-editor knows about them
      if (!custom.has(v)) problems.push(`${k}: animation ${v} is not in the cache and is not one of the server's custom animations`);
      else if (caps.standalone) warnings.push(`${k}: ${v} is a custom animation. The server that loads this must let an NPC row point at one (guide section 3.1)`);
      else if (!caps.npcCustomSeqs) problems.push(`${k}: ${v} is one of the server's custom animations, and this server's cache-editor drops an NPC row that points at one ("skipped overlay row ... points at missing seq"). Guide section 3.1 has the fix`);
    }
    if (['size', 'widthScale', 'heightScale'].includes(k) && Number.isInteger(v) && v < 1) problems.push(`${k} must be at least 1`);
  }
  const amb = (fields || {}).ambient;   // a boss recipe measures the model in this light instead (ctx.lightMeasured), which says more
  if (Number.isInteger(amb) && amb >= 40 && !ctx.lightMeasured) warnings.push(`ambient ${amb}: the game lights an NPC with 64 + ambient, so this one is lit ${((64 + amb) / 64).toFixed(1)} times as strongly as a normal NPC. A dark RS3 texture needs that (RS3 gives the Angel of Death 74), but colours that are already light run into white. Build the model with a tone "max" and judge it in the Studio's picture, which is drawn with this light (guide 5.12)`);
  return { problems, warnings };
}
/**
 * The same for an NPC's line in npc-combat-defs.json:
 * { anims: { attack, block, death, spawn }, deathTicks, respawn, huntRange, maxHit, projectile, launchGraphic, attackType }.
 */
function checkCombat(combat, ctx) {
  const problems = [], warnings = [], osrs = ctx.osrs, custom = ctx.customSeqIds || new Set();
  const KEYS = ['anims', 'deathTicks', 'respawn', 'huntRange', 'maxHit', 'projectile', 'launchGraphic', 'projectileArc', 'attackType', 'sounds'];
  for (const k of Object.keys(combat || {})) if (!KEYS.includes(k)) problems.push(`combat: "${k}" is not something npc-combat-defs.json holds (${KEYS.join(', ')})`);
  const a = (combat || {}).anims || {};
  for (const role of Object.keys(a)) if (!['attack', 'block', 'death', 'spawn'].includes(role)) problems.push(`combat.anims: "${role}" is not a role (attack, block, death, spawn)`);
  for (const role of ['attack', 'block', 'death', 'spawn']) {
    const v = a[role]; if (v === undefined) continue;
    if (!Number.isInteger(v)) problems.push(`combat.anims.${role} must be a whole number (-1 for none)`);
    else if (v !== -1 && !osrs.seq(v) && !custom.has(v)) problems.push(`combat.anims.${role}: animation ${v} is not in the cache and is not one of the server's custom animations`);
  }
  if (combat && combat.deathTicks !== undefined && !(Number.isInteger(combat.deathTicks) && combat.deathTicks >= 1)) problems.push('combat.deathTicks must be a whole number of game ticks, 1 or more');
  for (const k of ['respawn', 'huntRange', 'maxHit', 'projectile', 'launchGraphic']) if (combat && combat[k] !== undefined && !Number.isInteger(combat[k])) problems.push(`combat.${k} must be a whole number`);
  if (Number.isInteger(a.block) && a.block !== -1 && Number.isInteger(a.attack) && custom.has(a.attack)) warnings.push(`combat.anims.block ${a.block}: every melee hit that lands plays the block animation IN PLACE of what the NPC was playing, so each hit cuts her attack animation short (this is what broke TzKal-Zuk's attacks). The game's own bosses use -1`);
  return { problems, warnings };
}

class Porter {
  constructor(ctx) { this.ctx = ctx; this.server = ctx.server; this.portsDir = path.join(ctx.workspace, 'ports'); }
  /** Works out ids, file names and the final rows for a build, and lists every problem. Writes nothing. */
  /**
   * Do these custom animation rows fit the way this server sends them? A server with the many-packet sender
   * ("customSeqsMore") cuts them into packets, so only a single packet can be too big; an older one sends them all in
   * one packet of 65,535 bytes. Returns the problem as text, or null.
   */
  seqPacketProblem(rows) {
    if (this.server.capabilities().seqPackets) {
      const largest = Math.max(...ServerData.seqPacketSizes(rows));
      return largest > PACKET_LIMIT ? `one custom animation alone makes a packet of ${largest} bytes, over the ${PACKET_LIMIT} byte limit` : null;
    }
    const pkt = ServerData.packetSize('customSeqs', rows);
    return pkt > PACKET_LIMIT ? `all custom animations together would be ${pkt} bytes, over the ${PACKET_LIMIT} byte packet limit (this server sends them in one packet)` : null;
  }
  /** Honest warnings about what the target can actually load (ServerData.capabilities). */
  capWarnings(kind, build) {
    const c = this.server.capabilities(), w = [];
    if (c.standalone) return ['Standalone mode: the files are written to the Studio\'s export folder, in the layout a supported server uses. Nothing is installed into a game.'];
    if (kind === 'item' && !c.items) w.push('This server has no plugin that loads custom-items.json. The files will be written, but the game will not show the item until such a loader exists.');
    if (kind === 'npc' && !c.npcs) w.push('This server has no cache-editor plugin to load custom-definitions.json. The row will be written, but the NPC will not exist in game until that loader exists.');
    if (kind === 'anim' && !c.animations) w.push('Nothing in this server sends custom animations to players (dataset "customSeqs"). The animation will be written to custom-seqs.json but will not play until a plugin sends it.');
    if (kind === 'item' && build && build.particles && !c.particles) w.push('This server has no particle plugin (dataset "customParticles"): the item will work, without its particles.');
    if (!c.autoRestart) w.push('This server does not restart itself when files change (no nodemon.json): restart it yourself to load the change.');
    return w;
  }
  /** Ask the server to restart, where that works (a nodemon-watched server). */
  askRestart(by) { const c = this.server.capabilities(); if (c.standalone || !c.autoRestart) return false; writeFileSafe(this.server.files.restart, jsonText({ restartedBy: by, at: new Date().toISOString() })); return true; }
  /** held: { items: Set, models: Set } ids already promised to earlier drafts of the same batch (portBatch). */
  plan(draft, build, rowsNow, held) {
    const server = this.server, problems = [...build.problems], warnings = [...build.warnings], files = [], notes = [];
    const prev = draft.ported || null, index = server.modelIndex();
    const p = { kind: draft.kind, problems, warnings, files, notes, json: [] };
    if (draft.kind === 'item') {
      const rows = rowsNow || server.items(), replaceId = draft.item.replaceId !== undefined && draft.item.replaceId !== null ? draft.item.replaceId : (prev ? prev.id : null);
      const old = replaceId !== null ? rows.find((r) => r.id === replaceId) : null;
      const heldItems = (held && held.items) || new Set(), heldModels = (held && held.models) || new Set();
      const id = old ? old.id : (Number.isInteger(draft.id) && !server.takenItemIds().has(draft.id) && !heldItems.has(draft.id) && draft.id >= ITEM_ID_START ? draft.id : server.nextItemId(heldItems));
      if (replaceId !== null && !old && !prev) problems.push(`item ${replaceId} is not in custom-items.json, so there is nothing to replace`);
      const folder = old && Object.values(old.models || {})[0] ? path.posix.dirname(Object.values(old.models)[0]) : (draft.item.folder || slugify(draft.name));
      const need = Object.values(build.slots).filter((b) => b.cacheModel === null);
      const reuse = {}; if (old) for (const [slot, field] of Object.entries(SLOT_FIELDS)) { const v = old.objType && old.objType[field]; if (Number.isInteger(v) && v >= 1000000 && old.models && old.models[v]) reuse[slot] = { id: v, file: old.models[v] }; }
      const fresh = server.nextModelIds(need.filter((b) => !reuse[b.slot]).length, heldModels); const models = {}, row = JSON.parse(JSON.stringify(build.row));
      row.id = id;
      for (const b of need) {
        const r = reuse[b.slot] || { id: fresh.shift(), file: `${folder}/${SLOT_FILES[b.slot]}` };
        models[r.id] = r.file; row.objType[SLOT_FIELDS[b.slot]] = r.id;
        files.push({ rel: r.file, abs: server.modelFile(r.file), bytes: b.bytes, modelId: r.id, exists: fs.existsSync(server.modelFile(r.file)) });
        const owner = index.get(r.id);
        if (owner && !(old && owner.owner === 'item ' + old.id)) problems.push(`model id ${r.id} is already used by ${owner.owner}`);
        if (!MODEL_NAME.test(r.file)) problems.push(`model file name "${r.file}" has characters the server refuses`);
        if (b.bytes.length < 18 || b.bytes.length > 1024 * 1024) problems.push(`${b.slot} model is ${b.bytes.length} bytes (must be 18 bytes to 1 MiB)`);
        const pkt = ServerData.packetSize('customModels', [{ id: r.id, data: b.bytes.toString('base64') }]);
        if (pkt > PACKET_LIMIT) problems.push(`${b.slot} model packet is ${pkt} bytes, over the ${PACKET_LIMIT} limit: lower its triangle budget`);
        else if (pkt > PACKET_LIMIT * 0.85) warnings.push(`${b.slot} model packet is ${pkt} bytes, close to the ${PACKET_LIMIT} limit`);
      }
      if (Object.keys(models).length) row.models = models;
      for (const [k, v] of Object.entries(row.objType)) if (typeof v === 'string' && v.startsWith('@')) problems.push(`model slot ${k} was not built`);
      // the checks ItemDefinitionLoader makes at start-up (a failure there stops ALL custom content from loading)
      const def = row.itemDef || {};
      for (const [k, v] of Object.entries(def)) {
        if (k === 'equipmentType') { if (!EQUIPMENT_TYPES.includes(v)) problems.push(`equipmentType "${v}" is not one the server knows`); }
        else if (k === 'weaponInterface') { if (typeof v !== 'string') problems.push('weaponInterface must be a name'); }
        else if (k === 'bonuses' || k === 'requirements') { if (!Array.isArray(v) || !v.every(Number.isFinite)) problems.push(`${k} must be a list of numbers`); }
        else if (['doubleHanded', 'stackable', 'tradeable', 'dropable', 'sellable'].includes(k)) { if (typeof v !== 'boolean') problems.push(`${k} must be true or false`); }
        else if (!Number.isFinite(v)) problems.push(`itemDef.${k} must be a number`);
      }
      if (row.specialAttack) { const s = row.specialAttack; if (!(s.from === undefined || (Number.isInteger(s.from) && s.from > 0 && s.from !== id)) || !(s.energy === undefined || (Number.isInteger(s.energy) && s.energy >= 1 && s.energy <= 100))) problems.push('specialAttack needs "from" (another item id) and/or "energy" 1-100'); }
      if (!old && (server.takenItemIds().has(id) || heldItems.has(id))) problems.push(`item id ${id} is already taken`);
      if (id < ITEM_ID_START || id > 65000) problems.push(`item id ${id} is outside the custom range ${ITEM_ID_START}-65000`);
      const next = rows.filter((r) => r.id !== id).concat([row]).sort((a, b) => a.id - b.id);
      const pkt = ServerData.packetSize('customItems', next);
      if (pkt > PACKET_LIMIT) problems.push(`the customItems packet would be ${pkt} bytes, over the ${PACKET_LIMIT} limit`);
      p.id = id; p.row = row; p.replaces = old || null; p.packet = { customItems: pkt, limit: PACKET_LIMIT };
      p.json.push({ file: server.files.items, value: next });
      if (build.particles) {
        try {
          const doc = server.readJson(server.files.particles, { version: 1, configs: {}, effectors: {}, textures: {}, items: {} });
          if (build.particles.type === 'copy') { const src = doc.items && doc.items[String(build.particles.from)]; if (src) doc.items[String(id)] = JSON.parse(JSON.stringify(src)); else warnings.push(`item ${build.particles.from} has no particles to copy`); }
          else require('./particles').addItem(doc, this.ctx.rs3(), id, build.particles.sexes);
          if (doc.items[String(id)]) { p.json.push({ file: server.files.particles, value: doc }); notes.push(`particles: ${doc.items[String(id)].male.length} emitters`); }
        } catch (e) { warnings.push('particles were left out: ' + e.message); }
      }
      notes.push(old ? `replaces existing item ${id} (${old.objType && old.objType.name})` : `new item id ${id}`);
    } else if (draft.kind === 'npc') {
      const doc = server.definitions(), taken = server.takenNpcIds();
      const old = prev ? doc.rows.find((r) => r.kind === 'npc' && r.id === prev.id) : null;
      const id = old ? old.id : (Number.isInteger(draft.id) && !taken.has(draft.id) && draft.id >= 50000 ? draft.id : server.nextNpcId());
      const folder = draft.npc.folder || 'npc-' + slugify(draft.name), need = build.models.filter((m) => m.cacheModel === null);
      const prevModels = (prev && prev.models) || [], fresh = server.nextModelIds(Math.max(0, need.length - prevModels.length));
      const extra = Object.assign({}, server.customModels()), row = JSON.parse(JSON.stringify(build.row)); row.id = id;
      need.forEach((m, i) => {
        const mid = prevModels[i] !== undefined ? prevModels[i] : fresh.shift(), rel = `${folder}/model-${i}.dat`;
        extra[mid] = rel; row.fields.modelIds = row.fields.modelIds.map((v) => v === '@model' + m.index ? mid : v);
        files.push({ rel, abs: server.modelFile(rel), bytes: m.bytes, modelId: mid, exists: fs.existsSync(server.modelFile(rel)) });
        const owner = index.get(mid); if (owner && !prevModels.includes(mid)) problems.push(`model id ${mid} is already used by ${owner.owner}`);
        const pkt = ServerData.packetSize('customModels', [{ id: mid, data: m.bytes.toString('base64') }]);
        if (pkt > PACKET_LIMIT) problems.push(`NPC model ${i} packet is ${pkt} bytes, over the ${PACKET_LIMIT} limit: lower its triangle budget or split it`);
      });
      const osrs = this.ctx.osrs(), checkCtx = { osrs, caps: server.capabilities(), customSeqIds: new Set(server.readJson(server.files.seqs, []).filter((r) => r && r.kind !== 'base' && Number.isInteger(r.id)).map((r) => r.id)) };
      { const c = checkNpcFields(row.fields, checkCtx); problems.push(...c.problems); warnings.push(...c.warnings); }
      for (const m of row.fields.modelIds || []) if (Number.isInteger(m) && m < 1000000 && !osrs.hasModel(m)) problems.push(`model ${m} is not in the cache`);
      const rf = row.fields.recolorFrom || [], rt = row.fields.recolorTo || [];
      if (rf.length !== rt.length) problems.push('recolorFrom and recolorTo must be the same length');
      if ([...rf, ...rt].some((v) => v < 0 || v > 65535)) problems.push('recolour values must be 0-65535');
      if (row.baseId !== null && !osrs.npc(row.baseId)) problems.push(`base NPC ${row.baseId} does not exist`);
      if (id < 50000 || id > NPC_ID_END) problems.push(`NPC id ${id} is outside 50000-${NPC_ID_END}`);
      if (!old && taken.has(id)) problems.push(`NPC id ${id} is already taken`);
      const rows = doc.rows.filter((r) => !(r.kind === 'npc' && r.id === id)).concat([row]).sort((a, b) => a.kind.localeCompare(b.kind) || a.id - b.id);
      const pkt = ServerData.packetSize('customDefinitions', rows);
      if (pkt > PACKET_LIMIT - 8) problems.push(`the custom definitions packet would be ${pkt} bytes, over the limit`);
      p.id = id; p.row = row; p.replaces = old || null; p.packet = { customDefinitions: pkt, limit: PACKET_LIMIT - 8 }; p.models = need.map((m, i) => files[i].modelId);
      p.json.push({ file: server.files.definitions, value: Object.assign({}, doc, { rows }) });
      if (need.length) p.json.push({ file: server.files.customModels, value: extra });
      const combat = build.combat;
      if (combat && Object.keys(combat).length) {
        const c = checkCombat(combat, checkCtx); problems.push(...c.problems); warnings.push(...c.warnings);
        p.json.push({ file: server.files.combat, text: setCombatLine(fs.readFileSync(server.files.combat, 'utf8'), id, Object.assign({ name: draft.name }, combat)) });
      }
      if (build.spawns && build.spawns.length) {
        const sp = server.readJson(server.files.spawns, []).filter((s) => s.id !== id);
        for (const s of build.spawns) sp.push({ level: s.level || 0, name: draft.name, x: s.x, y: s.y, id, wanderRadius: s.wanderRadius || 0 });
        p.json.push({ file: server.files.spawns, value: sp, lines: true });
      }
      notes.push(old ? `replaces NPC ${id}` : `new NPC id ${id} (spawn it in game with ::npc ${id})`);
    }
    p.ok = problems.length === 0;
    return p;
  }
  /** Dry run by default; with { write: true } it backs up and writes. */
  port(draft, build, opt) {
    opt = opt || {};
    const plan = this.plan(draft, build);
    const summary = { ok: plan.ok, id: plan.id, kind: plan.kind, standalone: this.server.standalone, target: this.server.dir, problems: plan.problems, warnings: plan.warnings.concat(this.capWarnings(plan.kind, build)), notes: plan.notes, packet: plan.packet, row: plan.row,
      files: plan.files.map((f) => ({ file: 'data/models/' + f.rel, bytes: f.bytes.length, modelId: f.modelId, replaces: f.exists })), written: false };
    if (!plan.ok || !opt.write) return summary;
    const server = this.server, when = stamp(), name = slugify(draft.name), backupDir = path.join(server.backupsDir, `creator-studio-${name}-${when}`);
    const manifest = { when, startedAt: Date.now(), draft: draft.slug, kind: draft.kind, id: plan.id, name: draft.name, backupDir, replaced: !!plan.replaces, oldRow: plan.replaces, files: [], json: [] };
    fs.mkdirSync(backupDir, { recursive: true });
    for (const j of plan.json) if (fs.existsSync(j.file)) fs.copyFileSync(j.file, path.join(backupDir, path.basename(j.file)));
    for (const f of plan.files) {
      if (f.exists) { const b = path.join(backupDir, 'models', f.rel); fs.mkdirSync(path.dirname(b), { recursive: true }); fs.copyFileSync(f.abs, b); }
      manifest.files.push({ rel: f.rel, existed: f.exists, modelId: f.modelId });
    }
    // model files first: they are not .json/.js, so the server does not restart for them
    for (const f of plan.files) writeFileSafe(f.abs, f.bytes);
    for (const j of plan.json) {
      const like = fs.existsSync(j.file) ? fs.readFileSync(j.file, 'utf8') : undefined;
      const text = j.text !== undefined ? j.text : j.lines ? '[\n' + j.value.map((r) => '  ' + JSON.stringify(r)).join(',\n') + '\n]\n' : jsonText(j.value, like);
      JSON.parse(text);
      writeFileSafe(j.file, text);
      manifest.json.push(path.basename(j.file));
    }
    // a change to model files only (same ids and rows) needs the restart asked for
    if (opt.restart === true) this.askRestart('creator-studio');
    fs.mkdirSync(this.portsDir, { recursive: true });
    fs.writeFileSync(path.join(this.portsDir, `${when}-${name}.json`), JSON.stringify(manifest, null, 2));
    fs.writeFileSync(path.join(backupDir, 'PORT-INFO.txt'), `Creator Studio port of "${draft.name}" (${draft.kind} ${plan.id}) at ${when}.\nThese are the files as they were BEFORE the port.\nUndo from the app (Ported tab -> Undo) or: node cli.js undo ${when}-${name}\n`);
    return Object.assign(summary, { written: true, backupDir, manifest: `${when}-${name}`, startedAt: manifest.startedAt });
  }
  /** Several item drafts in one go: every model file, then custom-items.json ONCE, so the server restarts once. */
  portBatch(list, opt) {
    opt = opt || {};
    const server = this.server; let rows = server.items(); const plans = [];
    // New items in one batch must not be handed the same free ids: each plan is told what the earlier ones took.
    // (Before 28 Nov 2026 two NEW items ported together both got the next free item id and the same model ids, and
    // the second row replaced the first. Re-porting items that already had ids was never affected.)
    const held = { items: new Set(), models: new Set() };
    for (const { draft, build } of list) {
      if (draft.kind !== 'item') throw new Error('only items can be ported together');
      const plan = this.plan(draft, build, rows, held); plans.push({ draft, plan });
      held.items.add(plan.id); for (const f of plan.files) held.models.add(f.modelId);
      const itemsJson = plan.json.find((j) => j.file === server.files.items); if (plan.ok && itemsJson) rows = itemsJson.value;
      if (plan.json.length > 1) plan.problems.push('items with particles must be ported one at a time'), plan.ok = false;
    }
    const summary = { ok: plans.every((x) => x.plan.ok), written: false, standalone: this.server.standalone, target: this.server.dir, warnings: this.capWarnings('item', null), items: plans.map(({ draft, plan }) => ({ name: draft.name, id: plan.id, ok: plan.ok, problems: plan.problems, warnings: plan.warnings, notes: plan.notes,
      files: plan.files.map((f) => ({ file: 'data/models/' + f.rel, bytes: f.bytes.length, modelId: f.modelId, replaces: f.exists })) })), packet: { customItems: ServerData.packetSize('customItems', rows), limit: PACKET_LIMIT } };
    if (!summary.ok || !opt.write) return summary;
    const when = stamp(), backupDir = path.join(server.backupsDir, `creator-studio-batch-${when}`), startedAt = Date.now();
    fs.mkdirSync(backupDir, { recursive: true }); fs.copyFileSync(server.files.items, path.join(backupDir, 'custom-items.json'));
    const like = fs.readFileSync(server.files.items, 'utf8');
    for (const { plan } of plans) for (const f of plan.files) { if (f.exists) { const b = path.join(backupDir, 'models', f.rel); fs.mkdirSync(path.dirname(b), { recursive: true }); fs.copyFileSync(f.abs, b); } }
    for (const { plan } of plans) for (const f of plan.files) writeFileSafe(f.abs, f.bytes);
    writeFileSafe(server.files.items, jsonText(rows, like));
    fs.mkdirSync(this.portsDir, { recursive: true });
    for (const { draft, plan } of plans) {
      const name = slugify(draft.name);
      fs.writeFileSync(path.join(this.portsDir, `${when}-${name}.json`), JSON.stringify({ when, startedAt, draft: draft.slug, kind: 'item', id: plan.id, name: draft.name, backupDir, replaced: !!plan.replaces, oldRow: plan.replaces,
        files: plan.files.map((f) => ({ rel: f.rel, existed: f.exists, modelId: f.modelId })), json: ['custom-items.json'] }, null, 2));
    }
    fs.writeFileSync(path.join(backupDir, 'PORT-INFO.txt'), `Creator Studio port of ${plans.map((x) => `"${x.draft.name}" (item ${x.plan.id})`).join(', ')} at ${when}.\nThese are the files as they were BEFORE the port. Undo each from the app's Ported tab.\n`);
    return Object.assign(summary, { written: true, backupDir, startedAt });
  }
  /**
   * A custom animation into data/definitions/custom-seqs.json (the "customSeqs" dataset the client plays).
   * Every custom animation in the game travels in ONE packet, so its size is checked before anything is written.
   */
  portAnim(draft, build, opt) {
    opt = opt || {};
    const server = this.server, rows = server.readJson(server.files.seqs, []), problems = [...build.problems], warnings = [...build.warnings], notes = [];
    const prev = draft.ported || null, taken = new Set(rows.filter((r) => r.kind !== 'base').map((r) => r.id));
    let id = prev && taken.has(prev.id) ? prev.id : (Number.isInteger(draft.id) && draft.id >= 61000 && !taken.has(draft.id) ? draft.id : 61000);
    if (!(prev && taken.has(prev.id))) while (taken.has(id)) id++;
    const old = rows.find((r) => r.kind !== 'base' && r.id === id) || null;
    let baseId = build.baseId, addBase = null;
    if (build.baseRow) {
      const same = rows.find((r) => r.kind === 'base' && r.data === build.baseRow.data && (r.rotationDivisor || 1) === build.baseRow.rotationDivisor);
      if (same) baseId = same.id;
      else {
        const used = new Set(rows.filter((r) => r.kind === 'base').map((r) => r.id));
        try { for (const g of Object.values(server.readJson(path.join(server.dir, 'data', 'definitions', 'custom-skeletal.json'), {}))) for (const b of g.bases || []) used.add(b.id); } catch { /* optional file */ }
        baseId = 65300; while (used.has(baseId)) baseId++;
        if (baseId > 65535) problems.push('no free skeleton id left below 65536');
        addBase = { kind: 'base', id: baseId, data: build.baseRow.data, rotationDivisor: build.baseRow.rotationDivisor, copyOf: build.target.baseId };
        notes.push(`adds skeleton ${baseId}: the game's own skeleton ${build.target.baseId} with ${build.baseRow.rotationDivisor}x finer rotations`);
      }
    }
    const frames = build.encoded.map((b) => { const c = Buffer.from(b); c.writeUInt16BE(baseId & 0xffff, 0); return c.toString('base64'); });
    const row = { id, template: draft.anim.template, name: draft.name, frameLengths: build.lengths, frames };
    const next = rows.filter((r) => !(r.kind !== 'base' && r.id === id)).concat(addBase ? [addBase] : [], [row]);
    const pkt = ServerData.packetSize('customSeqs', next), was = ServerData.packetSize('customSeqs', rows);
    const seqProblem = this.seqPacketProblem(next);
    if (seqProblem) problems.push(seqProblem + ': raise "step", shorten it, or remove an old custom animation');
    else if (pkt > 60000) warnings.push(`custom animations would use ${pkt} of ${PACKET_LIMIT} bytes: nearly full`);
    notes.push(old ? `replaces custom animation ${id}` : `new animation id ${id}`, `${build.frames.length} frames, ${(build.ticks * 0.02).toFixed(2)} seconds, adds ${pkt - was} bytes to the animation packet`);
    const summary = { ok: !problems.length, kind: 'anim', id, standalone: this.server.standalone, target: this.server.dir, problems, warnings: warnings.concat(this.capWarnings('anim', build)), notes, packet: { customSeqs: pkt, limit: PACKET_LIMIT }, files: [], written: false };
    if (!summary.ok || !opt.write) return summary;
    const when = stamp(), name = slugify(draft.name), backupDir = path.join(server.backupsDir, `creator-studio-anim-${name}-${when}`), startedAt = Date.now();
    fs.mkdirSync(backupDir, { recursive: true });
    const like = fs.existsSync(server.files.seqs) ? fs.readFileSync(server.files.seqs, 'utf8') : '[]\n';
    if (fs.existsSync(server.files.seqs)) fs.copyFileSync(server.files.seqs, path.join(backupDir, 'custom-seqs.json'));
    const text = JSON.stringify(next, null, 1) + (like.endsWith('\n') ? '\n' : ''); JSON.parse(text);
    writeFileSafe(server.files.seqs, text);
    fs.mkdirSync(this.portsDir, { recursive: true });
    fs.writeFileSync(path.join(this.portsDir, `${when}-${name}.json`), JSON.stringify({ when, startedAt, draft: draft.slug, kind: 'anim', id, name: draft.name, backupDir, replaced: !!old, oldRow: old, baseAdded: addBase ? addBase.id : null, files: [], json: ['custom-seqs.json'] }, null, 2));
    fs.writeFileSync(path.join(backupDir, 'PORT-INFO.txt'), `Creator Studio port of animation "${draft.name}" (${id}) at ${when}.\ncustom-seqs.json here is the file as it was BEFORE.\nUndo from the app (Ported tab -> Undo) or: node cli.js undo ${when}-${name}\n`);
    return Object.assign(summary, { written: true, backupDir, manifest: `${when}-${name}`, startedAt });
  }
  /**
   * Replaces model files that are already in the game (a repaired NPC model, say). Same care as a port: the old
   * files are copied to the backups folder first, a manifest is kept so it can be undone, and the server is asked to
   * restart once so it reads the new files.
   */
  writeModels(name, list, opt) {
    opt = opt || {};
    const server = this.server, when = stamp(), slug = slugify(name), backupDir = path.join(server.backupsDir, `creator-studio-${slug}-${when}`), startedAt = Date.now(), problems = [];
    for (const f of list) {
      if (!MODEL_NAME.test(f.rel) || f.rel.includes('..')) problems.push(`model file name "${f.rel}" has characters the server refuses`);
      if (f.bytes.length < 18 || f.bytes.length > 1024 * 1024) problems.push(`${f.rel} is ${f.bytes.length} bytes (must be 18 bytes to 1 MiB)`);
      const pkt = ServerData.packetSize('customModels', [{ id: f.modelId || 0, data: Buffer.from(f.bytes).toString('base64') }]);
      if (pkt > PACKET_LIMIT) problems.push(`${f.rel} would be a ${pkt} byte packet, over the ${PACKET_LIMIT} limit`);
    }
    const summary = { ok: !problems.length, problems, warnings: this.capWarnings('models', null), standalone: this.server.standalone, target: this.server.dir, written: false, files: list.map((f) => ({ file: 'data/models/' + f.rel, bytes: f.bytes.length, modelId: f.modelId, replaces: fs.existsSync(server.modelFile(f.rel)) })) };
    if (!summary.ok || !opt.write) return summary;
    fs.mkdirSync(backupDir, { recursive: true });
    const files = [];
    for (const f of list) { const abs = server.modelFile(f.rel), existed = fs.existsSync(abs); if (existed) { const b = path.join(backupDir, 'models', f.rel); fs.mkdirSync(path.dirname(b), { recursive: true }); fs.copyFileSync(abs, b); } files.push({ rel: f.rel, existed, modelId: f.modelId }); }
    for (const f of list) writeFileSafe(server.modelFile(f.rel), Buffer.from(f.bytes));
    if (opt.restart !== false) this.askRestart('creator-studio');
    fs.mkdirSync(this.portsDir, { recursive: true });
    fs.writeFileSync(path.join(this.portsDir, `${when}-${slug}.json`), JSON.stringify({ when, startedAt, kind: 'models', id: opt.id !== undefined ? opt.id : null, name, backupDir, replaced: true, files, json: [] }, null, 2));
    fs.writeFileSync(path.join(backupDir, 'PORT-INFO.txt'), `Creator Studio: ${name} at ${when}.\nThese are the model files as they were BEFORE the change.\nUndo from the app (Ported tab -> Undo) or: node cli.js undo ${when}-${slug}\n`);
    return Object.assign(summary, { written: true, backupDir, manifest: `${when}-${slug}`, startedAt });
  }
  /**
   * Several server files changed as ONE port: model files, definition JSON, even a plugin script (a boss fix touches
   * all three). Every file that already exists is copied to one backup folder first, under the same relative path.
   * Model files are written before JSON and scripts, so a restarting server never sees half a change. One manifest
   * undoes all of it. files: [{ rel: path inside the server folder with forward slashes, data: Buffer | string, why }]
   * A file that is already byte for byte what the plan wants is left alone: no backup copy and no save (saving the
   * same JSON again would restart the server for nothing). opt.restart === false: when nothing saved wakes the server
   * by itself (models, map packs), do not ask for a restart either; the change shows after the next one. That is how
   * two writes share one restart: the first with --no-restart, the second without.
   */
  writeSet(name, files, opt) {
    opt = opt || {};
    const server = this.server, problems = [], seen = new Set();
    for (const f of files) {
      const rel = String(f.rel).replace(/\\/g, '/');
      if (!rel || rel.startsWith('/') || rel.split('/').includes('..') || /^[a-zA-Z]:/.test(rel)) problems.push(`"${rel}" is not a path inside the server folder`);
      if (/^data\/saves(\/|$)/.test(rel)) problems.push(`"${rel}" is in the saves folder, which the Studio never touches`);
      if (seen.has(rel)) problems.push(`"${rel}" is listed twice`); seen.add(rel);
      if (/\.json$/.test(rel)) { try { JSON.parse(Buffer.isBuffer(f.data) ? f.data.toString('utf8') : f.data); } catch (e) { problems.push(`${rel} would not be valid JSON: ${e.message}`); } }
      if (rel.endsWith('custom-seqs.json')) { try { const seqProblem = this.seqPacketProblem(JSON.parse(String(f.data))); if (seqProblem) problems.push(seqProblem); } catch { /* reported above */ } }
      if (/\.dat$/.test(rel) && rel.startsWith('data/models/')) { const n = Buffer.byteLength(f.data); if (n < 18 || n > 65000) problems.push(`${rel} is ${n} bytes; a model must be 18 bytes to about 65,000 (one packet)`); }
    }
    const abs = (rel) => path.join(server.dir, ...rel.split('/')), rank = (rel) => (/\.(js|ts)$/.test(rel) ? 2 : /\.json$/.test(rel) ? 1 : 0);
    const list = files.map((f) => ({ rel: String(f.rel).replace(/\\/g, '/'), data: f.data, why: f.why || '' })).sort((a, b) => rank(a.rel) - rank(b.rel));
    const summary = { ok: !problems.length, problems, warnings: this.capWarnings('models', null), standalone: this.server.standalone, target: this.server.dir, written: false,
      files: list.map((f) => ({ file: f.rel, bytes: Buffer.byteLength(f.data), replaces: fs.existsSync(abs(f.rel)), unchanged: fs.existsSync(abs(f.rel)) && Buffer.compare(fs.readFileSync(abs(f.rel)), Buffer.from(f.data)) === 0, why: f.why })) };
    if (list.some((f, i) => /\.(js|ts)$/.test(f.rel) && !summary.files[i].unchanged)) summary.warnings.push('This changes a server script. The server restarts when it is saved, as it does for JSON.');
    if (!summary.ok || !opt.write) return summary;
    const todo = list.filter((f, i) => !summary.files[i].unchanged);
    if (!todo.length) return Object.assign(summary, { written: false, saved: 0, leftAlone: list.length, restart: 'none: every file is already exactly as planned, so nothing was saved' });
    const when = stamp(), slug = slugify(name), backupDir = path.join(server.backupsDir, `creator-studio-${slug}-${when}`), startedAt = Date.now(), done = [];
    fs.mkdirSync(backupDir, { recursive: true });
    for (const f of todo) if (fs.existsSync(abs(f.rel))) { const to = path.join(backupDir, ...f.rel.split('/')); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(abs(f.rel), to); }
    fs.writeFileSync(path.join(backupDir, 'PORT-INFO.txt'), `Creator Studio change "${name}" at ${when}.\nThe files here are the ones it replaced, as they were BEFORE, under the same paths.\nUndo: node cli.js undo ${when}-${slug}\n`);
    for (const f of todo) { const existed = fs.existsSync(abs(f.rel)); fs.mkdirSync(path.dirname(abs(f.rel)), { recursive: true }); writeFileSafe(abs(f.rel), f.data); done.push({ rel: f.rel, existed }); }
    fs.mkdirSync(this.portsDir, { recursive: true });
    fs.writeFileSync(path.join(this.portsDir, `${when}-${slug}.json`), JSON.stringify({ when, startedAt, kind: 'files', id: opt.id === undefined ? null : opt.id, name, backupDir, replaced: true, set: done, files: [], json: done.map((d) => path.basename(d.rel)) }, null, 2));
    // model files do not wake nodemon, and neither do the files its "ignore" list names (npc-combat-defs.json is one)
    let restart;
    if (todo.some((f) => server.wakesRestart(f.rel))) restart = 'by itself: a saved JSON or script file restarts the server';
    else if (opt.restart === false) restart = 'not asked for (--no-restart): the change shows after the next server restart';
    else restart = this.askRestart('creator-studio') ? 'asked for: none of the saved files restarts the server by itself' : 'not done by the Studio on this server: restart it to see the change';
    return Object.assign(summary, { written: true, saved: todo.length, leftAlone: list.length - todo.length, restart, backupDir, manifest: `${when}-${slug}`, startedAt });
  }
  ports() {
    try { return fs.readdirSync(this.portsDir).filter((f) => f.endsWith('.json')).sort().reverse().map((f) => Object.assign({ key: f.slice(0, -5) }, JSON.parse(fs.readFileSync(path.join(this.portsDir, f), 'utf8')))); } catch { return []; }
  }
  /** Take a port back out: the old row and model files return (or a new row is removed); nothing is deleted. */
  undo(key) {
    const m = this.ports().find((p) => p.key === key);
    if (m && m.kind === 'files') {       // a change set: put every file back from its backup; files it created go to _to_delete
      if (m.undone) throw new Error('That change was already undone at ' + m.undone);
      const server = this.server, when = stamp(), done = [], abs = (rel) => path.join(server.dir, ...rel.split('/'));
      const safety = path.join(server.backupsDir, `creator-studio-undo-${slugify(m.name)}-${when}`); fs.mkdirSync(safety, { recursive: true });
      for (const f of m.set) { if (fs.existsSync(abs(f.rel))) { const to = path.join(safety, ...f.rel.split('/')); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(abs(f.rel), to); } }
      const order = m.set.slice().sort((a, b) => (/\.(js|ts)$/.test(a.rel) ? 2 : /\.json$/.test(a.rel) ? 1 : 0) - (/\.(js|ts)$/.test(b.rel) ? 2 : /\.json$/.test(b.rel) ? 1 : 0));
      for (const f of order) {
        const back = path.join(m.backupDir, ...f.rel.split('/'));
        if (f.existed) { if (!fs.existsSync(back)) throw new Error(`the backup of ${f.rel} is missing from ${m.backupDir}; nothing more was changed`); writeFileSafe(abs(f.rel), fs.readFileSync(back)); done.push(`put back ${f.rel}`); }
        else if (fs.existsSync(abs(f.rel))) { const dest = path.join(server.toDeleteDir, `creator-studio-${slugify(m.name)}-${when}`, ...f.rel.split('/')); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.renameSync(abs(f.rel), dest); done.push(`moved ${f.rel} to the _to_delete folder (not deleted)`); }
      }
      if (!m.set.some((f) => server.wakesRestart(f.rel))) this.askRestart('creator-studio undo');
      const file = path.join(this.portsDir, key + '.json'), j = JSON.parse(fs.readFileSync(file, 'utf8')); j.undone = when; fs.writeFileSync(file, JSON.stringify(j, null, 2));
      return { ok: true, done, safetyCopy: safety };
    }
    if (!m) throw new Error('No such port: ' + key);
    if (m.undone) throw new Error('That port was already undone');
    const server = this.server, when = stamp(), done = [];
    const safety = path.join(server.backupsDir, `creator-studio-undo-${slugify(m.name)}-${when}`); fs.mkdirSync(safety, { recursive: true });
    if (m.kind === 'item') {
      fs.copyFileSync(server.files.items, path.join(safety, 'custom-items.json'));
      const like = fs.readFileSync(server.files.items, 'utf8');
      let rows = server.items().filter((r) => r.id !== m.id);
      if (m.oldRow) rows.push(m.oldRow);
      rows.sort((a, b) => a.id - b.id);
      writeFileSafe(server.files.items, jsonText(rows, like)); done.push(m.oldRow ? `put back the previous row for item ${m.id}` : `removed item ${m.id}`);
    } else if (m.kind === 'anim') {
      fs.copyFileSync(server.files.seqs, path.join(safety, 'custom-seqs.json'));
      const like = fs.readFileSync(server.files.seqs, 'utf8');
      let rows = server.readJson(server.files.seqs, []).filter((r) => !(r.kind !== 'base' && r.id === m.id));
      if (m.oldRow) rows.push(m.oldRow);
      if (m.baseAdded !== null && m.baseAdded !== undefined) {   // drop its skeleton row too if nothing else uses it
        const usedBy = rows.some((r) => r.kind !== 'base' && (r.frames || []).length && Buffer.from(r.frames[0], 'base64').readUInt16BE(0) === m.baseAdded);
        if (!usedBy) rows = rows.filter((r) => !(r.kind === 'base' && r.id === m.baseAdded));
      }
      writeFileSafe(server.files.seqs, JSON.stringify(rows, null, 1) + (like.endsWith('\n') ? '\n' : ''));
      done.push(m.oldRow ? `put back the previous animation ${m.id}` : `removed animation ${m.id}`);
    } else if (m.kind === 'models') {
      done.push('model files only: no definition rows to change');
    } else {
      fs.copyFileSync(server.files.definitions, path.join(safety, 'custom-definitions.json'));
      const doc = server.definitions(); doc.rows = doc.rows.filter((r) => !(r.kind === 'npc' && r.id === m.id)); if (m.oldRow) doc.rows.push(m.oldRow);
      writeFileSafe(server.files.definitions, jsonText(doc)); done.push(`removed NPC ${m.id} from custom-definitions.json`);
      const ids = new Set(m.files.filter((f) => !f.existed).map((f) => String(f.modelId)));
      if (ids.size && fs.existsSync(server.files.customModels)) {
        fs.copyFileSync(server.files.customModels, path.join(safety, 'custom-models.json'));
        const cm = server.customModels(); for (const id of ids) delete cm[id];
        writeFileSafe(server.files.customModels, jsonText(cm)); done.push('removed its model ids from custom-models.json');
      }
    }
    for (const f of m.files) {
      const abs = server.modelFile(f.rel), backup = path.join(m.backupDir, 'models', f.rel);
      if (!fs.existsSync(abs)) continue;
      if (f.existed && fs.existsSync(backup)) { fs.copyFileSync(abs, path.join(safety, path.basename(f.rel))); writeFileSafe(abs, fs.readFileSync(backup)); done.push(`restored ${f.rel}`); }
      else { const dest = path.join(server.toDeleteDir, `creator-studio-${slugify(m.name)}-${when}`, f.rel); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.renameSync(abs, dest); done.push(`moved ${f.rel} to the _to_delete folder (not deleted)`); }
    }
    if (m.kind === 'models') this.askRestart('creator-studio undo');
    m.undone = when; const { key: _k, ...rest } = m; void _k;
    fs.writeFileSync(path.join(this.portsDir, key + '.json'), JSON.stringify(rest, null, 2));
    return { ok: true, done, safetyCopy: safety };
  }
}
module.exports = { Porter, writeFileSafe, NPC_FIELDS, setCombatLine, pyJson, checkNpcFields, checkCombat };
