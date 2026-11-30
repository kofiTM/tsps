// Runs the ::aod3 fight scripts (recipes/aod3) against a pretend game: every stage, every ability, deaths, an end
// in the middle and a restart, the kill. It catches the mistakes that only show when code runs (a wrong name, a
// missing value, an effect that is lost, an object left on the floor), which a syntax check cannot. It cannot show
// how anything LOOKS, and the pretend game only knows the calls these scripts make: a call the real server does
// not have would still pass here.
//
//   node test/aod3-fight/harness.js all            sixty fights with different luck and damage; prints a summary
//   node test/aod3-fight/harness.js <seed> [damage a tick]     one fight, its numbers as JSON (exit code 1 on a problem)
//
// A seed that divides by 2 has two players; by 3 lets the player die (the safe death); by 5 leaves the
// amalgamations alone (so the mages come by their timer); by 7 ends the fight in the middle and starts again;
// by 11 uses ::aod3kill.
'use strict';
const path = require('path'), fs = require('fs');
if (process.argv[2] === 'all') {
  const { spawnSync } = require('child_process'); let fails = 0, whole = 0; const shown = [];
  for (let seed = 1; seed <= 60; seed++) {
    const r = spawnSync(process.execPath, [__filename, String(seed), String(25 + (seed * 37) % 240)], { encoding: 'utf8' });
    let j = null; try { j = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* not JSON: a crash */ }
    if (r.status !== 0 || !j) { fails++; if (shown.length < 5) shown.push({ seed, problems: j ? j.problems : null, errors: j ? j.errors : (r.stderr || r.stdout).slice(0, 600) }); }
    else if (j.crystalsDown.length === 4) whole++;
  }
  process.stdout.write(JSON.stringify({ fights: 60, failed: fails, wholeFight: whole, endedEarlyOnPurpose: 60 - fails - whole, firstFailures: shown }, null, 2) + '\n');
  process.exit(fails ? 1 : 0);
}
const STUDIO = path.join(__dirname, '..', '..');
// the scripts ask for Nex's shared helpers (plugins/bosses/nex/Common.Nex.js in the game): here they get the stand-in
{ const Module = require('module'), resolve = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) { return request === '../nex/Common.Nex' ? path.join(__dirname, 'Common.Nex.stub.js') : resolve.call(this, request, ...rest); }; }
const seed = +(process.argv[2] || 1); let s = seed >>> 0; Math.random = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
const counts = {}, problems = []; const errors = [];
const origError = console.error; console.error = (...a) => { errors.push(a.map((x) => (x && x.stack) || String(x)).join(' ')); };
console.warn = (...a) => { errors.push('WARN ' + a.join(' ')); }; console.info = () => {};
class Location { constructor(x, y, z = 0) { this.x = x; this.y = y; this.z = z; } getX() { return this.x; } getY() { return this.y; } getZ() { return this.z; } transform(dx, dy) { return new Location(this.x + dx, this.y + dy, this.z); } }
const tasks = [];
class Task { constructor(delay) { this.delay = delay; this.left = delay; this.running = true; } stop() { this.running = false; } }
const TaskManager = { submit(t) { tasks.push(t); } };
class TemplatedInstanceArea { constructor(w, h) { this.w = w; this.h = h; this.players = new Set(); this.npcs = new Set(); this.destroyed = false; this.chunks = 0; } setChunk() { this.chunks++; } tile(x, y, z) { return new Location(20000 + x, 20000 + y, z); } enter(p) { this.players.add(p); p.area = this; this.postEnter(p); } add(n) { this.npcs.add(n); n.area = this; } getPlayers() { return [...this.players]; } leave(p, logout) { if (this.players.delete(p)) { p.area = null; this.postLeave(p, logout); } } postEnter() {} postLeave() {} destroy() { this.destroyed = true; } isDestroyed() { return this.destroyed; } }
const registered = new Set(), clips = new Map();
class GameObject { constructor(id, location, type, face, area) { if (!Number.isInteger(id)) throw new Error('object id ' + id); this.id = id; this.location = location; this.area = area; } getLocation() { return this.location; } }
// One standing object to a tile, as the game has it: a second one registered there takes the first one's place on
// every screen, and taking either away then clears the tile. The first 60 fights of this harness did it ten times each.
const tileOf = (o) => o.location.getX() + ',' + o.location.getY() + ',' + o.location.getZ();
const ObjectManager = {
  register(o) { if (registered.has(o)) throw new Error('object registered twice'); const there = [...registered].find((x) => tileOf(x) === tileOf(o)); if (there) throw new Error(`two objects on one tile: ${there.id} was standing where ${o.id} was put`); registered.add(o); },
  deregister(o) { if (!registered.delete(o)) throw new Error('object deregistered but never registered'); } };
const ck = (x, y, z) => x + ',' + y + ',' + z;
const RegionManager = { addClipping(x, y, z) { clips.set(ck(x, y, z), (clips.get(ck(x, y, z)) || 0) + 1); }, removeClipping(x, y, z) { const n = (clips.get(ck(x, y, z)) || 0) - 1; if (n < 0) throw new Error('clipping removed twice'); if (n) clips.set(ck(x, y, z), n); else clips.delete(ck(x, y, z)); }, blocked() { return false; } };
class NpcDefinition { static forId(id) { return this.definitions.get(id) || (id === 11278 ? Object.assign(new NpcDefinition(), { stats: [1, 2, 3], actions: [null, 'Attack'], name: 'Nex', size: 3, attackAnim: 9180, deathAnim: 9184 }) : this.DEFAULT); } }
NpcDefinition.DEFAULT = new NpcDefinition(); NpcDefinition.definitions = new Map();
const hooks = { hit: [], beforeDeath: [], death: [], playerBeforeDeath: [], commands: {}, objects: {}, startup: [], providers: [] };
const mq = (m) => ({ reset() { return this; }, setBlockMovement() { return this; }, walkStep(dx, dy) { if (![-1, 0, 1].includes(dx) || ![-1, 0, 1].includes(dy)) throw new Error('walkStep ' + dx + ',' + dy); m.location = m.location.transform(dx, dy); } });
class Npc { constructor(def) { this.id = def.id; this.location = new Location(def.x, def.y, def.z); this.hp = 100; this.max = 100; this.reg = true; this.flags = new Set(); } isNpc() { return true; } getLocation() { return this.location; } getHitpoints() { return this.hp; } setHitpoints(v) { if (!Number.isFinite(v)) throw new Error('npc hp ' + v); this.hp = v; } setMaxHitpoints(v) { this.max = v; } isRegistered() { return this.reg; } setAggressive() {} setFlag(f) { this.flags.add(f); } getMovementQueue() { return mq(this); } setPositionToFace(l) { if (l && typeof l.getX !== 'function') throw new Error('face'); } faceTile(l) { if (typeof l.getX !== 'function') throw new Error('faceTile'); } performAnimation(a) { if (!a || !Number.isInteger(a.id)) throw new Error('animation'); } performGraphic(g) { if (!g || !Number.isInteger(g.id)) throw new Error('graphic'); } setMobileInteraction() {} forceChat() {} moveTo(l) { if (typeof l.getX !== 'function') throw new Error('moveTo'); this.location = l; } getPrivateArea() { return this.area; } showHitsplat() {} }
class Player { constructor(name) { this.name = name; this.location = new Location(3200, 3200, 0); this.hp = 99; this.reg = true; this.messages = []; this.attrs = new Map(); this.view = 15; this.left = 0; } isPlayer() { return true; } getAsPlayer() { return this; } isRegistered() { return this.reg; } getHitpoints() { return this.hp; } setHitpoints(v) { this.hp = v; } heal(v) { this.hp = Math.min(99, this.hp + v); } getLocation() { return this.location; } sendMessage(t) { if (typeof t !== 'string' || !t || t.includes('undefined') || t.includes('%s')) throw new Error('bad message: ' + t); this.messages.push(t); } getArea() { return this.area; } moveTo(l) { if (typeof l.getX !== 'function') throw new Error('moveTo'); this.location = l; if (this.area && (l.getX() < 20000 || l.getX() > 20063)) { this.left++; this.area.leave(this, false); } } getMovementQueue() { return mq(this); } setPositionToFace() {} getPacketSender() { return { sendTypedMessage() {}, sendGraphic() {}, sendInterfaceRemoval() {}, sendSoundEffect() {} }; } getUsername() { return this.name; } getNpcViewDistance() { return this.view; } setNpcViewDistance(v) { this.view = v; } setAttribute(k, v) { this.attrs.set(k, v); } getAttribute(k) { return this.attrs.get(k); } getSkillManager() { return { decreaseCurrentLevel(skill, amount, min) { if (skill == null || !(amount > 0)) throw new Error('decreaseCurrentLevel'); count('drained', amount); }, getMaxLevel() { return 99; } }; } performGraphic(g) { if (!g || !Number.isInteger(g.id)) throw new Error('graphic'); } getDialogueManager() { return { startDialogues: (built) => { count('dialogue', 1); built.dialogues[0].action.executeOption(1); } }; } getCombat() { return { reset() {} }; } setLocation(l) { this.location = l; } getPrivateArea() { return this.area; } }
function count(k, n) { counts[k] = (counts[k] || 0) + n; }
const core = { Location, Task, TaskManager, TemplatedInstanceArea, GameObject, ObjectManager, RegionManager, NpcDefinition,
  MapRegionReplacementManager: { ids: [], getRegionIds() { return this.ids; }, replaceMapRegion(id, file) { if (!fs.existsSync(file) && !file.startsWith('data/regions/')) throw new Error('pack'); this.ids.push(id); }, sendReplacementToPlayer() { count('regionSent', 1); } },
  CacheDefinitions: { getNpc(id) { return { name: 'Nex, Angel of Death', size: 3, actions: [null, 'Attack'] }; }, getDefinitionArchiveBundles() { return []; } },
  DialogueChainBuilder: class { constructor() { this.dialogues = []; } add(...d) { this.dialogues.push(...d); return this; } }, OptionDialogue: class { constructor(i, action, ...options) { this.action = action; this.options = options; } setTitle(t) { if (!t) throw new Error('title'); this.title = t; return this; } },
  CombatMethod: class {}, CombatType: { MAGIC: 'magic', MELEE: 'melee', RANGED: 'ranged' }, CombatFactory: { freeze(p, seconds) { if (!(seconds > 0)) throw new Error('freeze ' + seconds); count('frozen', 1); } },
  Skill: { HITPOINTS: 3, ATTACK: 0, STRENGTH: 2, MAGIC: 6, RANGED: 4, PRAYER: 5 }, PlayerRights: { DEVELOPER: 9 }, Graphic: class { constructor(id) { this.id = id; } }, Animation: class { constructor(id) { this.id = id; } } };
const npcs = new Set();
const api = { core,
  registerCommand(name, fn, rights, text) { if (typeof fn !== 'function' || rights == null || !text) throw new Error('command ' + name); hooks.commands[name] = fn; },
  onObjectInteraction(name, actions) { (hooks.objects[name] = hooks.objects[name] || []).push(actions); }, onServerStartup(fn) { hooks.startup.push(fn); },
  registerNpcCombatMethodProvider(id, cls) { hooks.providers.push(id); new cls(); }, onNpcHitModify(fn) { hooks.hit.push(fn); }, onNpcBeforeDeath(fn) { hooks.beforeDeath.push(fn); }, onNpcDeath(fn) { hooks.death.push(fn); }, onPlayerBeforeDeath(fn) { hooks.playerBeforeDeath.push(fn); },
  spawnNpc(def) { if (!Number.isInteger(def.id)) throw new Error('npc id ' + def.id); const n = new Npc(def); npcs.add(n); count('spawned', 1); return n; }, removeNpc(n) { if (!n.reg) throw new Error('npc removed twice'); n.reg = false; npcs.delete(n); },
  emitCustomEvent(name, payload) { count('event:' + name, 1); if (name === 'definition-archives:install') payload.handled = true; } };
const harness = global.__harness = { count, said: [], praying: null,
  hurtPlayer(p, dmg, why) { if (!Number.isFinite(dmg)) throw new Error('player damage ' + dmg); if (dmg > 0) count('playerDamage', dmg); count('hit:' + why, 1); p.hp -= dmg; if (p.hp <= 0) { const e = { player: p, preventDeath: false }; for (const h of hooks.playerBeforeDeath) h(e); if (!e.preventDeath) { p.dead = true; count('realDeath', 1); } else count('safeDeath', 1); } },
  hurtNpc(npc, amount, attacker) {
    const parts = [{ d: amount, getDamage() { return this.d; }, setDamage(v) { this.d = v; } }];
    const hit = { getHits: () => parts, updateTotalDamage() {}, getAttacker: () => attacker, getTotalDamage: () => parts[0].d };
    if (attacker) for (const h of hooks.hit) h({ npc, hit });
    const dmg = parts[0].d; if (dmg <= 0 || !npc.reg || npc.hp <= 0) return 0;
    npc.hp = Math.max(0, npc.hp - dmg);
    if (npc.hp <= 0) { const e = { npc, preventDeath: false }; for (const h of hooks.beforeDeath) h(e); if (!e.preventDeath) { tasks.push(Object.assign(new Task(3), { execute() { this.stop(); if (npc.reg) { npc.reg = false; npcs.delete(npc); } for (const h of hooks.death) h({ npc, killer: attacker || player }); } })); } }
    return dmg; } };
// ---- the game folders as the scripts expect them
process.chdir(__dirname);
const plugin = require(path.join(STUDIO, 'recipes', 'aod3', 'Aod3.plugin.js'));
plugin.register(api);
for (const fn of hooks.startup) fn();
const scripts = path.join(STUDIO, 'recipes', 'aod3', 'aod3'), Common = require(path.join(scripts, 'Common.Aod3')), Arena = require(path.join(scripts, 'Arena.Aod3')), Abilities = require(path.join(scripts, 'Abilities.Aod3'));
const player = new Player('Kofi'), mate = new Player('Bot');
const runTick = () => { for (const t of tasks.slice()) { if (!t.running) continue; if (--t.left <= 0) { t.left = t.delay; t.execute(); } } for (let i = tasks.length - 1; i >= 0; i--) if (!tasks[i].running) tasks.splice(i, 1); };
const cmd = (name, ...parts) => hooks.commands[name]({ player, parts: [name, ...parts] });
const click = (who, name, option, objectId) => { let handled = false; for (const actions of hooks.objects[name] || []) { const r = actions[option]?.({ player: who, objectId }); if (r !== false && r !== undefined) handled = true; } return handled; };
const expect = (ok, text) => { if (!ok) problems.push(text); };
// 1. the arena
cmd('aod3');
const area = Arena.arenaOf(player);
expect(!!area, 'no arena after ::aod3'); expect(area.chunks === 64, 'chunks ' + area.chunks);
expect(Object.keys(area.pillars).length === 4, 'pillars ' + Object.keys(area.pillars).length); expect(!!area.energy, 'no Flowing energy');
if (seed % 2 === 0) { area.enter(mate); mate.location = area.local([30, 20]); }
// commands that need a fight say so and do nothing
cmd('aod3phase', '2'); cmd('aod3kill'); cmd('aod3ability', 'elements');
expect(!click(player, 'Flowing energy', 'Investigate', 99999), 'a foreign object was handled');
expect(click(player, 'Flowing energy', 'Investigate', Common.objects.energy), 'Investigate did nothing');
let fight = area.fight; expect(!!fight, 'no fight after Yes');
const everyone = () => [player, mate].filter((p) => p.area === area);
const placeAt = (p, t) => { p.location = area.local(t); };
let tick = 0, forced = 0, lastPhase = 1, restarted = false; const phaseAt = []; const order = ['elements', 'orbs', 'smoke', 'pool', 'prison', 'freeze', 'traps', 'virus', 'dome'], seen = new Set();
const dps = +(process.argv[3] || 220);
for (; tick < 4000 && fight.stage !== 'ended'; tick++) {
  runTick();
  for (const p of everyone()) { if (p.hp > 0) p.hp = seed % 3 === 0 ? Math.min(99, p.hp + 6) : 100000; if (tick % 9 === 0) placeAt(p, tick % 27 === 0 ? [32, 32] : tick % 18 === 0 ? [Common.randomInt(16, 48), 32] : [Common.randomInt(16, 48), Common.randomInt(16, 48)]); }
  if (fight.phase !== lastPhase) { lastPhase = fight.phase; phaseAt.push(fight.phase + '@' + tick); }
  if (tick === 300 && seed % 3 === 0) { player.hp = 1; }                       // let something finish him: the safe death
  if (fight.stage !== 'fighting' || !fight.boss) continue;
  // the player fights: minions first, then crystals when they can be broken, then her
  const minion = [...fight.minions].find((n) => n.reg && n.hp > 0 && !(seed % 5 === 0 && n.__aod3.kind === 'amalgamation'));
  const crystal = fight.phase >= 4 ? area.pillars[fight.nextCrystal() ?? ''] : null;
  const anyCrystal = Object.values(area.pillars).find((n) => n?.reg);
  if (tick % 7 === 3 && anyCrystal) harness.hurtNpc(anyCrystal, 50, player);            // too early or out of turn: must do nothing
  if (minion && tick % 2 === 0) harness.hurtNpc(minion, 400, player);
  else if (crystal?.reg) harness.hurtNpc(crystal, 700, player);
  else harness.hurtNpc(fight.boss, dps, player);
  if (!fight.busy && tick % 23 === 0 && fight.stage === 'fighting') { const name = order[forced++ % order.length]; seen.add(name); cmd('aod3ability', name); }
  if (tick === 60) cmd('aod3hp', '25000');
  if (seed % 7 === 0 && tick === 150 && !restarted) {      // end it in the middle and start again
    restarted = true; cmd('aod3end'); for (let i = 0; i < 4; i++) runTick();
    const stray = [...registered].filter((o) => o !== area.energy?.object);
    expect(!!area.energy && registered.has(area.energy.object), 'no Flowing energy after ::aod3end'); expect(stray.length === 0, stray.length + ' objects left after ::aod3end'); expect([...npcs].filter((n) => n.__aod3 && n.__aod3.kind !== 'crystal').length === 0, 'fight NPCs left after ::aod3end'); expect(clips.size === 0, clips.size + ' blocked tiles left after ::aod3end');
    cmd('aod3start'); fight = area.fight; expect(!!fight && fight.stage !== 'ended', 'no new fight after ::aod3start'); lastPhase = 1;
  }
  if (seed % 11 === 0 && tick === 120 && fight.stage === 'fighting') cmd('aod3kill');
}
// 2. the end
expect(fight.stage === 'ended', 'the fight never ended (stage ' + fight.stage + ', phase ' + fight.phase + ', her life ' + (fight.boss && fight.boss.hp) + ', shielded ' + fight.shielded + ', crystals down ' + [...fight.crystalsDown] + ', mage order ' + fight.mageOrder + ')');
for (let i = 0; i < 30; i++) runTick();
const left = [...registered].filter((o) => o !== area.shard?.object && o !== area.energy?.object);   // (what place() returns is a handle; .object is what stands on the tile)
if (player.area === area) {
  expect(!!area.shard && registered.has(area.shard.object), 'no Teleport shard after the kill');
  expect(left.length === 0, left.length + ' objects left in the arena after the fight: ids ' + [...new Set(left.map((o) => o.id))].join(','));
  expect([...npcs].filter((n) => n.__aod3 && n.__aod3.kind !== 'crystal').length === 0, 'fight NPCs left: ' + [...npcs].filter((n) => n.__aod3 && n.__aod3.kind !== 'crystal').map((n) => n.__aod3.kind).join(','));
  expect(Object.values(area.pillars).filter((n) => n.reg).length === 4, 'pillars after the fight: ' + Object.values(area.pillars).filter((n) => n.reg).length);
  expect(click(player, 'Teleport shard', 'Search', Common.objects.shard), 'shard Search'); expect(click(player, 'Teleport shard', 'Leave', Common.objects.shard), 'shard Leave');
  expect(player.area !== area, 'still in the arena after Leave');
}
for (let i = 0; i < 10; i++) runTick();
if (everyone().length === 0) { expect(area.destroyed, 'the empty arena was not closed'); expect(registered.size === 0, registered.size + ' objects left after the arena closed'); expect([...npcs].length === 0, npcs.size + ' NPCs left after the arena closed'); expect(clips.size === 0, clips.size + ' blocked tiles left'); }
expect(errors.length === 0, errors.length + ' errors logged');
const report = { seed, ticks: tick, stage: fight.stage, phase: fight.phase, phaseAt, mageOrder: fight.mageOrder, crystalsDown: [...fight.crystalsDown], abilitiesForced: [...seen].length, said: [...new Set(harness.said)].length, counts, messages: [...new Set(player.messages)].length, problems, errors: errors.slice(0, 6) };
process.stdout.write(JSON.stringify(report) + '\n'); process.exit(problems.length || errors.length ? 1 : 0);
