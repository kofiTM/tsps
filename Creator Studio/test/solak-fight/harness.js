// Runs the ::solak fight scripts (recipes/solak) against a pretend game: all four phases, every special, the rooted
// limbs won and lost, the rootlings killed and left to turn, the storm, the mind, a wipe, an end in the middle and a
// restart, the kill. It catches the mistakes that only show when code runs (a wrong name, a missing value, an NPC or
// an object left behind), which a syntax check cannot. It cannot show how anything LOOKS, and the pretend game only
// knows the calls these scripts make: a call the real server does not have would still pass here.
//
//   node test/solak-fight/harness.js all                    sixty fights with different luck and damage; a summary
//   node test/solak-fight/harness.js <seed> [damage a tick]  one fight, its numbers as JSON (exit code 1 on a problem)
//
// What a seed does: divides by 2 -> two players; by 3 -> the player is allowed to die (the safe death); by 5 -> the
// rooted limbs are left alone the first time (they fail, lashers come) and the rootlings are left to turn; by 7 ->
// the fight is ended in the middle and started again; by 11 -> ::solakkill; by 13 -> his conscience is left to die
// (the wipe); odd -> Erethdor is killed in the mind, even -> all eight sigils are charged.
'use strict';
const path = require('path'), fs = require('fs');
if (process.argv[2] === 'all') {
  const { spawnSync } = require('child_process'); let fails = 0; const ends = {}, shown = [];
  for (let seed = 1; seed <= 60; seed++) {
    const r = spawnSync(process.execPath, [__filename, String(seed), String(60 + (seed * 37) % 240)], { encoding: 'utf8' });
    let j = null; try { j = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* not JSON: a crash */ }
    if (r.status !== 0 || !j) { fails++; if (shown.length < 6) shown.push({ seed, problems: j ? j.problems : null, errors: j ? j.errors : (r.stderr || r.stdout).slice(0, 700) }); }
    else ends[j.how] = (ends[j.how] || 0) + 1;
  }
  process.stdout.write(JSON.stringify({ fights: 60, failed: fails, endings: ends, firstFailures: shown }, null, 2) + '\n');
  process.exit(fails ? 1 : 0);
}
const STUDIO = path.join(__dirname, '..', '..');
// the scripts ask for Nex's shared helpers (plugins/bosses/nex/Common.Nex.js in the game): here they get the stand-in
{ const Module = require('module'), resolve = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) { return request === '../nex/Common.Nex' ? path.join(__dirname, 'Common.Nex.stub.js') : resolve.call(this, request, ...rest); }; }
const seed = +(process.argv[2] || 1); let s = seed >>> 0; Math.random = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
const counts = {}, problems = [], errors = [];
console.error = (...a) => { errors.push(a.map((x) => (x && x.stack) || String(x)).join(' ')); };
console.warn = (...a) => { errors.push('WARN ' + a.join(' ')); }; console.info = () => {};
function count(k, n) { counts[k] = (counts[k] || 0) + n; }
const expect = (ok, text) => { if (!ok) problems.push(text); };

// ------------------------------------------------------------------ the pretend game
const ORIGIN = 20000, SPAN = 24 * 8;
class Location { constructor(x, y, z = 0) { if (!Number.isInteger(x) || !Number.isInteger(y)) throw new Error('location ' + x + ',' + y); this.x = x; this.y = y; this.z = z; } getX() { return this.x; } getY() { return this.y; } getZ() { return this.z; } transform(dx, dy) { return new Location(this.x + dx, this.y + dy, this.z); } }
const tasks = [];
class Task { constructor(delay) { this.delay = delay; this.left = delay; this.running = true; } stop() { this.running = false; } }
const TaskManager = { submit(t) { tasks.push(t); } };
class TemplatedInstanceArea {
  constructor(w, h) { this.w = w; this.h = h; this.players = new Set(); this.npcs = new Set(); this.destroyed = false; this.chunks = new Set(); }
  setChunk(plane, x, y, source) { if (plane !== 0 || x < 0 || y < 0 || x >= this.w || y >= this.h || !Number.isInteger(source.sourceChunkX)) throw new Error('setChunk ' + plane + ',' + x + ',' + y); this.chunks.add(x + ',' + y); }
  tile(x, y, z) { return new Location(ORIGIN + x, ORIGIN + y, z); }
  enter(p) { this.players.add(p); p.area = this; this.postEnter(p); } add(n) { this.npcs.add(n); n.area = this; }
  getPlayers() { return [...this.players]; }
  leave(p, logout) { if (this.players.delete(p)) { p.area = null; this.postLeave(p, logout); } }
  postEnter() {} postLeave() {} destroy() { this.destroyed = true; } isDestroyed() { return this.destroyed; }
}
const registered = new Set(), clips = new Map();
const ck = (x, y, z) => x + ',' + y + ',' + z;
class GameObject { constructor(id, location, type, face, area) { if (!Number.isInteger(id)) throw new Error('object id ' + id); this.id = id; this.location = location; this.area = area; } getLocation() { return this.location; } }
// One standing object to a tile, as the game has it: a second one registered there takes the first one's place on
// every screen (and, on servers of this family, in the server's own list), and taking either away then clears the tile.
const tileOf = (o) => ck(o.location.getX(), o.location.getY(), o.location.getZ());
const ObjectManager = {
  register(o) { if (registered.has(o)) throw new Error('object registered twice'); const there = [...registered].find((x) => tileOf(x) === tileOf(o)); if (there) throw new Error(`two objects on one tile: ${there.id} was standing where ${o.id} was put`);
    if (global.__anchored && global.__anchored(o.location)) throw new Error(`object ${o.id} was put on a tile a piece of the grove is anchored on: the game would hide that piece for good`);
    count('objectsPut', 1); registered.add(o); },
  deregister(o) { if (!registered.delete(o)) throw new Error('object deregistered but never registered'); } };
// the grove is round: about 21 tiles from the middle [31, 25] can be walked on, in each of the three copies
const openGround = (location) => { const x = (location.getX() - ORIGIN) % 128, y = (location.getY() - ORIGIN) % 128; return Math.hypot(x - 31, y - 25) <= 21.5; };
const RegionManager = {
  addClipping(x, y, z) { clips.set(ck(x, y, z), (clips.get(ck(x, y, z)) || 0) + 1); },
  removeClipping(x, y, z) { const n = (clips.get(ck(x, y, z)) || 0) - 1; if (n < 0) throw new Error('clipping removed twice'); if (n) clips.set(ck(x, y, z), n); else clips.delete(ck(x, y, z)); },
  blocked(location, area) { if (!location || typeof location.getX !== 'function' || !area) throw new Error('blocked() needs a location and the area'); return !openGround(location) || clips.has(ck(location.getX(), location.getY(), location.getZ())); },
};
class NpcDefinition {
  static forId(id) { return this.definitions.get(id) || ([11278, 5295, 5296, 5304].includes(id) ? Object.assign(new NpcDefinition(), { id, stats: [10, 10, 80, 90, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], actions: [null, 'Attack'], name: 'game npc ' + id, size: 1, attackAnim: 426, deathAnim: 836 }) : this.DEFAULT); }
  getName() { return this.name; } getActions() { return this.actions; }
}
NpcDefinition.DEFAULT = new NpcDefinition(); NpcDefinition.definitions = new Map();
const hooks = { hit: [], beforeDeath: [], death: [], playerBeforeDeath: [], commands: {}, objects: {}, npcActions: [], startup: [], providers: [] };
const mq = (m) => ({ reset() { return this; }, setBlockMovement(v) { m.blocked = !!v; return this; }, walkStep(dx, dy) { if (![-1, 0, 1].includes(dx) || ![-1, 0, 1].includes(dy)) throw new Error('walkStep ' + dx + ',' + dy); if (m.blocked) throw new Error('walkStep on an NPC that stands still'); m.location = m.location.transform(dx, dy); if (!openGround(m.location)) throw new Error('walked off the grove to ' + m.location.x + ',' + m.location.y); count('steps', 1); } });
class Npc {
  constructor(def) { this.id = def.id; this.location = new Location(def.x, def.y, def.z); this.hp = 100; this.max = 100; this.reg = true; this.flags = new Set(); this.form = -1; this.said = []; }
  isNpc() { return true; } getId() { return this.id; } getLocation() { return this.location; } getHitpoints() { return this.hp; }
  setHitpoints(v) { if (!Number.isFinite(v) || !Number.isInteger(v) || v < 0) throw new Error('npc hp ' + v); this.hp = v; } setMaxHitpoints(v) { if (!Number.isInteger(v) || v < 1) throw new Error('npc max hp ' + v); this.max = v; }
  isRegistered() { return this.reg; } setAggressive() {} setFlag(f) { this.flags.add(f); } getMovementQueue() { return mq(this); }
  setPositionToFace(l) { if (l && typeof l.getX !== 'function') throw new Error('face'); } faceTile(l) { if (typeof l.getX !== 'function') throw new Error('faceTile'); }
  performAnimation(a) { if (!a || !Number.isInteger(a.id) || a.id < 0) throw new Error('animation ' + JSON.stringify(a)); count('anim:' + a.id, 1); }
  setMobileInteraction() {} forceChat(t) { if (typeof t !== 'string' || !t || t.includes('undefined') || t.includes('%s')) throw new Error('forceChat: ' + t); this.said.push(t); harness.said.push(t); }
  moveTo(l) { if (typeof l.getX !== 'function') throw new Error('moveTo'); this.location = l; } getPrivateArea() { return this.area; } showHitsplat() {}
  setNpcTransformationId(id) { if (!Number.isInteger(id)) throw new Error('transform ' + id); this.form = id; count('form:' + id, 1); } getNpcTransformationId() { return this.form; }
}
class Player {
  constructor(name) { this.name = name; this.location = new Location(3200, 3200, 0); this.hp = 99; this.reg = true; this.messages = []; this.attrs = new Map(); this.view = 15; this.left = 0; this.dialogue = null; }
  isPlayer() { return true; } getAsPlayer() { return this; } isRegistered() { return this.reg; } getHitpoints() { return this.hp; } setHitpoints(v) { this.hp = v; }
  getLocation() { return this.location; }
  sendMessage(t) { if (typeof t !== 'string' || !t || t.includes('undefined') || t.includes('%s') || t.includes('NaN')) throw new Error('bad message: ' + t); this.messages.push(t); }
  getArea() { return this.area; }
  moveTo(l) { if (typeof l.getX !== 'function') throw new Error('moveTo'); this.location = l; if (this.area && (l.getX() < ORIGIN || l.getX() >= ORIGIN + SPAN || l.getY() < ORIGIN || l.getY() >= ORIGIN + SPAN)) { this.left++; this.area.leave(this, false); } else if (this.area && !openGround(l)) throw new Error('a player was put off the grove at ' + (l.getX() - ORIGIN) + ',' + (l.getY() - ORIGIN)); }
  getMovementQueue() { return { reset() { return this; } }; } setPositionToFace() {}
  getPacketSender() { return { sendTypedMessage() {}, sendGraphic() {}, sendInterfaceRemoval() {}, sendSoundEffect() {} }; }
  getUsername() { return this.name; } getNpcViewDistance() { return this.view; } setNpcViewDistance(v) { this.view = v; }
  setAttribute(k, v) { this.attrs.set(k, v); } getAttribute(k) { return this.attrs.get(k); }
  getSkillManager() { return { getMaxLevel() { return 99; } }; } getCombat() { return { reset() {} }; }
  getDialogueManager() { const p = this; return { startDialogues(built) { if (!built.dialogues.length) throw new Error('empty dialogue'); p.dialogue = built.dialogues[0]; count('dialogue', 1); } }; }
  setLocation(l) { this.location = l; }
}
const core = { Location, Task, TaskManager, TemplatedInstanceArea, GameObject, ObjectManager, RegionManager, NpcDefinition,
  MapRegionReplacementManager: { ids: [], getRegionIds() { return this.ids; }, replaceMapRegion(id, file) { if (id !== 8517 || file !== 'data/regions/8517.pack') throw new Error('pack ' + id + ' ' + file); this.ids.push(id); }, sendReplacementToPlayer(p, id) { if (id !== 8517) throw new Error('region ' + id); count('regionSent', 1); } },
  CacheDefinitions: { getNpc() { return null; }, getDefinitionArchiveBundles() { return []; } },
  DialogueChainBuilder: class { constructor() { this.dialogues = []; } add(...d) { this.dialogues.push(...d); return this; } },
  OptionDialogue: class { constructor(i, action, ...options) { if (options.length < 2 || options.length > 5 || options.some((o) => typeof o !== 'string' || !o)) throw new Error('options ' + JSON.stringify(options)); this.action = action; this.options = options; } setTitle(t) { if (!t) throw new Error('title'); this.title = t; return this; } },
  CombatMethod: class {}, CombatType: { MAGIC: 'magic', MELEE: 'melee', RANGED: 'ranged' },
  CombatFactory: { freeze(p, seconds) { if (!(seconds > 0) || !p.isPlayer?.()) throw new Error('freeze ' + seconds); count('held', 1); } },
  Skill: { HITPOINTS: 3 }, PlayerRights: { DEVELOPER: 9 }, Graphic: class { constructor(id) { this.id = id; } }, Animation: class { constructor(id) { this.id = id; } } };
const npcs = new Set();
const api = { core,
  registerCommand(name, fn, rights, text) { if (typeof fn !== 'function' || rights == null || !text) throw new Error('command ' + name); hooks.commands[name] = fn; },
  onObjectInteraction(name, actions) { for (const [k, fn] of Object.entries(actions)) if (typeof fn !== 'function') throw new Error(`object "${name}" option "${k}" has no handler`); (hooks.objects[name] = hooks.objects[name] || []).push(actions); },
  onNpcInteraction(name, actions) { if (typeof name !== 'string') throw new Error('onNpcInteraction by name only'); for (const [k, fn] of Object.entries(actions)) if (typeof fn !== 'function') throw new Error(`npc "${name}" option "${k}" has no handler`); hooks.npcActions.push({ name, actions }); },
  onServerStartup(fn) { hooks.startup.push(fn); },
  registerNpcCombatMethodProvider(id, cls) { if (!Number.isInteger(id)) throw new Error('combat provider for ' + id); hooks.providers.push(id); new cls(); },
  onNpcHitModify(fn) { hooks.hit.push(fn); }, onNpcBeforeDeath(fn) { hooks.beforeDeath.push(fn); }, onNpcDeath(fn) { hooks.death.push(fn); }, onPlayerBeforeDeath(fn) { hooks.playerBeforeDeath.push(fn); },
  spawnNpc(def) { if (!Number.isInteger(def.id)) throw new Error('npc id ' + def.id); const n = new Npc(def); if (!openGround(n.location)) throw new Error(`npc ${def.id} spawned off the grove at ${def.x - ORIGIN},${def.y - ORIGIN}`); npcs.add(n); count('spawned', 1); return n; },
  removeNpc(n) { if (!n.reg) throw new Error('npc removed twice'); n.reg = false; npcs.delete(n); },
  emitCustomEvent(name, payload) { count('event:' + name, 1); if (name === 'definition-archives:install') payload.handled = true; if (name.startsWith('boss-hud:') && name !== 'boss-hud:hide' && (!Number.isFinite(payload.current) || !Number.isFinite(payload.maximum) || payload.maximum < 1)) throw new Error(name + ' ' + JSON.stringify({ current: payload.current, maximum: payload.maximum })); } };
const harness = global.__harness = { count, said: [], praying: null,
  hurtPlayer(p, dmg, why) { if (!Number.isFinite(dmg) || dmg < 0) throw new Error('player damage ' + dmg); if (dmg > 0) count('playerDamage', dmg); count('hit:' + why, 1); p.hp -= dmg;
    if (p.hp <= 0) { const e = { player: p, preventDeath: false }; for (const h of hooks.playerBeforeDeath) h(e); if (!e.preventDeath) { p.dead = true; count('realDeaths', 1); } else count('safeDeaths', 1); } },
  hurtNpc(npc, amount, attacker) {
    const parts = [{ d: amount, getDamage() { return this.d; }, setDamage(v) { if (!Number.isInteger(v) || v < 0) throw new Error('hit damage ' + v); this.d = v; } }];
    const hit = { getHits: () => parts, updateTotalDamage() {}, getAttacker: () => attacker };
    if (!npc.reg || npc.hp <= 0) return 0;
    for (const h of hooks.hit) h({ npc, hit });
    const dmg = parts[0].d; if (dmg <= 0 || !npc.reg || npc.hp <= 0) return 0;
    npc.hp = Math.max(0, npc.hp - dmg);
    if (npc.hp <= 0) { const e = { npc, preventDeath: false }; for (const h of hooks.beforeDeath) h(e);
      if (!e.preventDeath) tasks.push(Object.assign(new Task(3), { execute() { this.stop(); if (npc.reg) { npc.reg = false; npcs.delete(npc); } for (const h of hooks.death) h({ npc, killer: attacker }); } })); }
    return dmg; } };

// ------------------------------------------------------------------ the scripts, as the game loads them
process.chdir(__dirname);
const plugin = require(path.join(STUDIO, 'recipes', 'solak', 'Solak.plugin.js'));
plugin.register(api);
for (const fn of hooks.startup) fn();
const scripts = path.join(STUDIO, 'recipes', 'solak', 'solak'), Common = require(path.join(scripts, 'Common.Solak')), Arena = require(path.join(scripts, 'Arena.Solak')), Specials = require(path.join(scripts, 'Specials.Solak'));
const D = Common.data, T = D.tiles;
expect(hooks.providers.length === 14, 'combat providers ' + hooks.providers.length);
// The area port writes the list of scenery anchors beside the fight's data in the game. It is not in the Studio's own
// tree, so the scripts must have said so at startup (once), and the test gives them a list: the grove's real fourteen
// tiles, and two the fight is certain to use (an eruption's tile, where its updraft stands, and a tile the pretend
// player waits on), so that every pretend fight has to keep something off an anchor.
{ const missing = errors.findIndex((e) => e.includes('no list of scenery anchors')); expect(missing >= 0, 'a missing list of scenery anchors was not reported'); if (missing >= 0) errors.splice(missing, 1); }
Common.setAnchors([[16, 34], [32, 34], [48, 18], [48, 34], [34, 43], [51, 23], [20, 10], [55, 5], [51, 9], [6, 9], [6, 26], [33, 42], [49, 26], [55, 4], T.eruptions[0], [31, 36]]);
global.__anchored = (location) => Common.anchored([(location.getX() - ORIGIN) % 128, (location.getY() - ORIGIN) % 128]);
{ const place = Arena.place; Arena.place = (...a) => { const entry = place(...a); if (entry && entry.key.split(':')[1] !== entry.tile.join(',')) count('putBesideAnAnchor', 1); return entry; }; }
const player = new Player('Kofi'), mate = new Player('Bot');
const runTick = () => { for (const t of tasks.slice()) { if (!t.running) continue; if (--t.left <= 0) { t.left = t.delay; t.execute(); } } for (let i = tasks.length - 1; i >= 0; i--) if (!tasks[i].running) tasks.splice(i, 1); };
const cmd = (name, ...parts) => hooks.commands[name]({ player, parts: [name, ...parts] });
const clickObject = (who, name, option, objectId) => { let handled = false; for (const actions of hooks.objects[name] || []) { const r = actions[option]?.({ player: who, objectId }); if (r !== false && r !== undefined) handled = true; } return handled; };
/** A click on an NPC's option, the way the game finds its handler: by the NPC's definition name and that option's text. */
const clickNpc = (who, npc, option) => { const def = NpcDefinition.forId(npc.form >= 0 ? npc.form : npc.id); if (def === NpcDefinition.DEFAULT) throw new Error('NPC ' + npc.id + ' has no definition'); if (!def.getActions().includes(option)) throw new Error(`NPC ${npc.id} "${def.getName()}" has no option "${option}" (it has ${def.getActions().filter(Boolean).join(', ')})`);
  let handled = false; for (const h of hooks.npcActions) if (h.name === def.getName() && h.actions[option]) { const r = h.actions[option]({ player: who, npc, npcId: npc.id, clickType: def.getActions().indexOf(option) + 1 }); if (r !== false) handled = true; } return handled; };
const answer = (who, n) => { const d = who.dialogue; if (!d) throw new Error('no dialogue to answer'); who.dialogue = null; d.action.executeOption(n); };

// 1. the arena
cmd('solakphase', '2');                                         // before ::solak: says so, does nothing
cmd('solak');
const area = Arena.arenaOf(player);
expect(!!area, 'no arena after ::solak');
expect(area.chunks.size === 3 * 64, 'chunks ' + area.chunks.size + ' (three copies of the square are 192)');
expect(area.before?.reg && area.merethiel?.reg, 'Solak and Merethiel do not stand in the arena');
expect(NpcDefinition.definitions.size === 19, 'NPC definitions ' + NpcDefinition.definitions.size);
if (seed % 2 === 0) { area.enter(mate); mate.location = area.local([30, 17]); }
cmd('solakphase', '2'); cmd('solakkill'); cmd('solakspecial', 'rain'); cmd('solakmind'); cmd('solakanim'); cmd('solakanim', '31763'); cmd('solakanim', '99');   // no fight yet: each says so, or shows the animation on the Solak who waits
expect(clickNpc(player, area.merethiel, 'Talk to'), 'Merethiel before the fight says nothing');
expect(clickNpc(player, area.before, 'Talk to'), 'Talk to Solak did nothing'); answer(player, 2);
expect(!area.fight, 'Cancel started the fight');
if (seed % 4 === 1) { clickNpc(player, area.before, 'Talk to'); answer(player, 1); } else expect(clickNpc(player, area.before, 'Quick start'), 'Quick start did nothing');
let fight = area.fight; expect(!!fight && fight.stage === 'fighting', 'no fight after the start');
expect(fight.maxHitpoints === 10000 * (fight.group + 1), 'his life ' + fight.maxHitpoints + ' for ' + fight.group);

// 2. the fight, played by a pretend player who knows what to do
const everyone = () => [player, mate].filter((p) => p.area === area);
const realm = (p) => area.realmOf(p.location), local = (m) => area.localOf(m.location);
const put = (p, tile, r = realm(p)) => { p.location = area.local(tile, r); };
const dps = +(process.argv[3] || 120);
const lazy = seed % 5 === 0, wantWipe = seed % 13 === 0, byErethdor = seed % 2 === 1;
let fullTried = false, crushedUntil = 0, crushForced = false;
let tick = 0, lastPhase = 1, restarted = false, limbsSeen = 0, forced = 0, mindVisits = 0, climbed = 0, communed = 0, siphoned = 0, killUsed = false, leftAlone = lazy;
const phaseAt = [], order = Object.keys(Specials.BY_NAME), seen = new Set();
for (; tick < 9000 && fight.stage !== 'ended'; tick++) {
  runTick();
  for (const p of everyone()) if (p.hp > 0) p.hp = seed % 3 === 0 ? Math.min(99, p.hp + 9) : 100000;
  if (fight.phase !== lastPhase) { lastPhase = fight.phase; phaseAt.push(fight.phase + '@' + tick); }
  if (tick === 200 && seed % 3 === 0) player.hp = 1;                       // let something finish him: the safe death
  if (fight.stage !== 'fighting' || !fight.boss) continue;
  expect(fight.boss.hp >= 1 || fight.phase === 4, 'he reached nothing in phase ' + fight.phase);
  harness.praying = tick % 40 < 20 ? 'melee' : tick % 40 < 30 ? 'ranged' : null;
  const me = player.area === area ? player : everyone()[0]; if (!me) break;
  const adds = [...fight.adds].filter((n) => n.reg && n.hp > 0), kinds = (k) => adds.filter((n) => n.__solak.kind === k);
  // ---- where the player stands
  if (tick < crushedUntil) { for (const p of everyone()) if (realm(p) === 'ground' && Common.distance(local(p), T.crush) <= 3) put(p, T.crush); }   // held under his hand: stay, and be crushed
  else if (realm(me) === 'ground') {
    const seedMark = [...registered].find((o) => o.id === Common.objects.seed), updraft = [...registered].find((o) => o.id === Common.objects.updraft);
    const sigil = fight.phase === 3 ? T.sigils.findIndex((_, i) => !fight.sigilCharged[i]) : -1;
    if (seedMark && seed % 4 !== 0) put(me, area.localOf(seedMark.location));                          // catch the seed (not every seed does)
    else if (updraft && fight.storm?.reg) put(me, area.localOf(updraft.location));                     // into the updraft
    else if (fight.blessing && !(fight.charges.get(me) > 0) && fight.domeCharges > 0) { put(me, [31, 36]); if (clickObject(me, 'Blessing of Nature', 'Commune', Common.objects.blessing)) communed++; }
    else if (fight.hand) { put(me, [31, 22]); if (clickObject(me, 'Rooted hand', 'Run up', Common.objects.hand)) climbed++; }
    else if (sigil >= 0 && !(byErethdor && fight.erethdorNpc?.reg && fight.tick <= fight.connectionUntil)) { const [sx, sy] = T.sigils[sigil]; for (const p of everyone()) if (realm(p) === 'ground') put(p, [sx + Math.sign(31 - sx) * 2, sy + Math.sign(25 - sy) * 2]); }   // lead him to the next sigil (whoever he is following)
    else if (tick % 11 === 0) put(me, [31 + Common.randomInt(-9, 9), 25 + Common.randomInt(-9, 9)]);  // keep moving, as a player does
  }
  // dragged under his hand: step away once the roots let go (a seed that ends in 9 stays, and is crushed)
  for (const p of everyone()) if (tick >= crushedUntil && realm(p) === 'ground' && Common.distance(local(p), T.crush) <= 1 && tick % 3 === 0) put(p, [31, 27]);
  // ---- the air, the mind
  if (realm(me) === 'air' && fight.storm?.reg) { if (clickNpc(me, fight.storm, 'Siphon Blight')) siphoned++; }
  if (fight.phase >= 2 && fight.phase <= 3 && tick % 37 === 0 && realm(me) === 'ground') { put(me, [38, 36]); clickNpc(me, area.merethiel, 'Cleanse'); }
  if (fight.phase === 3 && byErethdor && fight.erethdorNpc?.reg && realm(me) === 'ground' && fight.tick <= fight.connectionUntil && !fight.mind.has(me)) { clickNpc(me, area.merethiel, 'Talk to'); answer(me, 2); if (realm(me) === 'mind') mindVisits++; }
  if (fight.phase === 4 && everyone().length > 1 && realm(mate) === 'ground' && tick % 5 === 0 && !wantWipe) { clickNpc(mate, area.merethiel, 'Talk to'); answer(mate, 2); if (realm(mate) === 'mind') mindVisits++; }
  if (realm(mate) === 'mind' && mate.area === area && fight.conscience?.reg) { if (tick % 3 === 0) clickNpc(mate, fight.conscience, 'Heal'); const m = kinds('manifestation').find((n) => n.__solak.realm === 'mind'); if (m) harness.hurtNpc(m, 90, mate); }
  // ---- asking for what cannot be had yet: each must be refused in Merethiel's own words, and change nothing
  if (fight.phase === 2 && tick % 31 === 7 && realm(me) === 'ground') { clickNpc(me, area.merethiel, 'Talk to'); answer(me, 2); expect(realm(me) === 'ground', 'into his mind in phase 2'); clickNpc(me, area.merethiel, 'Cleanse'); clickNpc(me, area.merethiel, 'Cleanse'); }
  if (fight.phase === 3 && realm(me) === 'mind' && fight.mindGuide?.reg && tick % 9 === 4) { clickNpc(me, fight.mindGuide, 'Talk to'); answer(me, 2); expect(realm(me) === 'mind', 'Merethiel let a player out of the mind in phase 3'); }
  if (fight.phase === 3 && fight.erethdorNpc?.reg && realm(me) === 'ground' && tick % 9 === 2) { const before = fight.erethdorNpc.hp; harness.hurtNpc(fight.erethdorNpc, 300, me); expect(fight.erethdorNpc.hp === before, 'Erethdor was hurt from the grove'); }
  if (fight.phase === 4 && realm(mate) === 'mind' && mate.area === area && fight.mindGuide?.reg && fight.tick - (fight.mind.get(mate) ?? 0) < 6) { clickNpc(mate, fight.mindGuide, 'Talk to'); answer(mate, 2); expect(realm(mate) === 'mind', 'out of the mind within eight ticks of going in'); }
  if (fight.phase === 4 && seed % 4 === 0 && !fullTried && realm(mate) === 'ground' && mate.area === area && !fight.untargetable) { fullTried = true; const was = D.phase4.mindPlayers; D.phase4.mindPlayers = 0; clickNpc(mate, area.merethiel, 'Talk to'); answer(mate, 2); expect(realm(mate) === 'ground', 'into a mind that is full'); D.phase4.mindPlayers = was; }
  // ---- what the player hits
  const mine = adds.filter((n) => n.__solak.realm === realm(me) && !['storm', 'conscience', 'standing'].includes(n.__solak.kind));
  const limbsUp = kinds('limb').length + kinds('core').length > 0;
  if (limbsUp && limbsSeen === 0) limbsSeen = 1;
  if (!limbsUp && limbsSeen === 1) { limbsSeen = 2; leftAlone = false; }                               // the first rooting is over: fight properly from now on
  const target = mine.find((n) => !(leftAlone && ['limb', 'rootling'].includes(n.__solak.kind)));
  if (tick % 13 === 5 && fight.conscience?.reg) harness.hurtNpc(fight.conscience, 500, me);            // a player cannot hurt his conscience
  if (tick % 17 === 5 && fight.storm?.reg) harness.hurtNpc(fight.storm, 500, me);                      // nor the storm
  if (tick % 19 === 5 && realm(me) !== 'ground') harness.hurtNpc(fight.boss, 500, me);                 // nor Solak from another realm
  if (target) harness.hurtNpc(target, target.__solak.kind === 'core' ? Math.min(dps, 60) : Math.max(40, dps), me);
  else if (realm(me) === 'ground') harness.hurtNpc(fight.boss, wantWipe && fight.phase === 4 ? 0 : dps, me);
  // ---- the developer's commands
  if (tick % 29 === 0 && tick > 0 && fight.busyUntil <= fight.tick) { const name = order[forced++ % order.length]; if (name !== 'limbs' || fight.phase === 1) { seen.add(name); cmd('solakspecial', name); if (name === 'crush' && seed % 10 === 9) crushedUntil = tick + 12; } }
  if (seed % 10 === 9 && fight.phase === 2 && !crushForced && fight.busyUntil <= fight.tick) { crushForced = true; cmd('solakspecial', 'crush'); crushedUntil = tick + 12; }
  if (tick === 40) { cmd('solakblight', '7'); expect(fight.blightOf(player) === 7 || player.area !== area, 'blight not set'); cmd('solakblight'); cmd('solakanim', '31797'); cmd('solakhp', '19000'); }
  if (seed % 7 === 0 && tick === 260 && !restarted) {       // end it in the middle and start again
    restarted = true; cmd('solakend'); for (let i = 0; i < 4; i++) runTick();
    expect(registered.size === 0, registered.size + ' objects left after ::solakend');
    expect([...npcs].every((n) => area.standing.has(n)), 'fight NPCs left after ::solakend: ' + [...npcs].filter((n) => !area.standing.has(n)).map((n) => n.__solak?.kind ?? n.id).join(','));
    expect(area.before?.reg && area.merethiel?.reg && area.standing.size === 2, 'Solak and Merethiel do not wait again after ::solakend');
    expect(clips.size === 0, clips.size + ' blocked tiles left after ::solakend');
    for (const p of everyone()) expect(realm(p) === 'ground', p.name + ' was left in ' + realm(p));
    cmd('solakstart'); fight = area.fight; expect(!!fight && fight.stage === 'fighting', 'no new fight after ::solakstart'); lastPhase = 1; limbsSeen = 0;
  }
  if (seed % 6 === 5 && tick === 150 && fight.phase === 1) {
    cmd('solakphase', '3');
    const passing = ['mark', 'seed', 'roots', 'updraft', 'hand'].map((k) => Common.objects[k]), left = [...registered].filter((o) => passing.includes(o.id));
    expect(left.length === 0, left.length + ' passing marks left on the floor after ::solakphase 3 (nothing would ever take them away)');
  }
  if (seed % 11 === 0 && tick === 320 && fight.stage === 'fighting' && !killUsed) { killUsed = true; cmd('solakkill'); }
  if (seed % 13 === 4 && tick === 100 && fight.stage === 'fighting' && fight.phase < 4 && fight.boss?.reg) {
    // a game that takes him away whatever the script says (a death the hooks never saw): the fight must end, not stand empty
    const boss = fight.boss; boss.hp = 0; boss.reg = false; npcs.delete(boss);
    for (const h of hooks.death) h({ npc: boss, killer: me });
    expect(fight.stage === 'ended' && player.messages.concat(mate.messages).includes(D.lines.fellEarly), 'Solak was gone before phase 4 and the fight went on without him');
    expect(!!area.before?.reg, 'Solak does not wait again after falling early');
    const logged = errors.findIndex((e) => e.includes('Solak died in phase'));        // it must say so in the server's log, once
    expect(logged >= 0, 'nothing in the log about Solak falling early'); if (logged >= 0) errors.splice(logged, 1);
    break;
  }
}
// 3. the end
for (let i = 0; i < 6; i++) runTick();                          // an arena everyone has left closes two ticks later, and its fight with it
const how = fight.stage !== 'ended' ? 'never ended' : area.won ? 'won' : harness.said.includes(D.lines.wipe) ? 'wiped (his conscience died)' : 'everyone died or left';
if (wantWipe && fight.phase === 4) expect(how.startsWith('wiped'), 'his conscience was left alone and the fight ended as: ' + how);
expect(fight.stage === 'ended', `the fight never ended (stage ${fight.stage}, phase ${fight.phase}, his life ${fight.boss && fight.boss.hp}, corruption ${fight.corruption}, eruptions ${fight.eruptions}, sigils ${fight.sigils}, limb stage ${fight.limbStage}, untargetable ${fight.untargetable}, busy until ${fight.busyUntil} at ${fight.tick})`);
for (let i = 0; i < 30; i++) runTick();
if (area.won && player.area === area) {
  const kindsLeft = [...npcs].map((n) => n.__solak?.kind);
  expect(fight.freed?.reg, 'no freed Solak after the win');
  expect(NpcDefinition.forId(area.merethiel.id).getActions().includes('Exit arena'), 'Merethiel after the win has no Exit arena');
  expect(kindsLeft.every((k) => k === 'freed' || k === 'standing'), 'fight NPCs left after the win: ' + kindsLeft.join(','));
  expect(registered.size === 1 && [...registered][0].id === Common.objects.connection, 'after the win the arena holds ' + [...registered].map((o) => o.id).join(',') + ' (only Merethiel\'s connection should stand)');
  if (seed % 4 === 1) { harness.hurtPlayer(player, player.hp, 'a death after the win'); expect(player.area === area && player.hp === 99, 'a death after the win was not caught by the grove'); }
  expect(clickNpc(player, fight.freed, 'Talk to'), 'the freed Solak says nothing');
  expect(clickNpc(player, area.merethiel, 'Talk to'), 'Merethiel after the win says nothing');
  if (seed % 2) expect(clickObject(player, "Merethiel's connection", 'Teleport', Common.objects.connection), 'the connection did nothing');
  else expect(clickNpc(player, area.merethiel, 'Exit arena'), 'Exit arena did nothing');
  expect(player.area !== area, 'still in the arena after leaving');
} else if (player.area === area) {
  expect(!!area.before?.reg, `after a fight that was not won, Solak does not wait again (won ${area.won}, phase ${fight.phase}, standing ${area.standing.size}, last said: ${harness.said.slice(-2).join(' | ')})`);
  if (area.before?.reg) { clickNpc(player, area.before, 'Exit arena'); expect(player.area !== area, 'Exit arena on the waiting Solak did nothing'); } else cmd('solakleave');
}
if (mate.area === area) { cmd('solakleave'); mate.moveTo(new Location(3222, 3218, 0)); }
for (let i = 0; i < 10; i++) runTick();
expect(everyone().length === 0, 'someone is still in the arena');
expect(area.destroyed, 'the empty arena was not closed'); expect(registered.size === 0, registered.size + ' objects left after the arena closed'); expect(npcs.size === 0, npcs.size + ' NPCs left after the arena closed: ' + [...npcs].map((n) => n.__solak?.kind ?? n.id).join(',')); expect(clips.size === 0, clips.size + ' blocked tiles left');
expect(errors.length === 0, errors.length + ' errors logged');
const all = process.env.SOLAK_SAID ? { saidAll: [...new Set(harness.said)], messagesAll: [...new Set(player.messages.concat(mate.messages))] } : {};
const report = { ...all, seed, ticks: tick, how, stage: fight.stage, phase: fight.phase, phaseAt, sigils: fight.sigils, erethdorKilled: fight.erethdorKilled, specialsForced: seen.size, mindVisits, climbed, communed, siphoned, said: [...new Set(harness.said)].length, counts, messages: [...new Set(player.messages)].length, problems, errors: errors.slice(0, 6) };
process.stdout.write(JSON.stringify(report) + '\n'); process.exit(problems.length || errors.length ? 1 : 0);
