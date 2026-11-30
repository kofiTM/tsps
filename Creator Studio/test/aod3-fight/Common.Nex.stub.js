// Stand-in for the game's plugins/bosses/nex/Common.Nex.js, for test/aod3-fight/harness.js: the same functions the
// ::aod3 scripts call, checking what they are given (a real location, a whole-number id, a real style).
let core = null; const H = () => global.__harness;
function init(api) { core = api.core; }
function later(ticks, action) { core.TaskManager.submit(new (class extends core.Task { constructor() { super(Math.max(1, ticks), null, false); } execute() { this.stop(); action(); } })()); }
const graphic = (id, o = {}) => { if (!Number.isInteger(id)) throw new Error('graphic id ' + id); return { id, ...o }; };
const animation = (id, delay = 0) => { if (!Number.isInteger(id)) throw new Error('animation id ' + id); return { id, delay }; };
function tileGraphic(players, location, id) { if (!location || typeof location.getX !== 'function') throw new Error('tileGraphic: not a location'); if (!Number.isInteger(id)) throw new Error('tileGraphic id ' + id); H().count('tileGraphic', players.length); }
function projectile(from, to, spec) { if (!Number.isInteger(spec.id)) throw new Error('projectile id ' + spec.id); const isLoc = (t) => t instanceof core.Location; if (!isLoc(from) && typeof from.getLocation !== 'function') throw new Error('projectile from'); if (!isLoc(to) && typeof to.getLocation !== 'function') throw new Error('projectile to'); if (isLoc(from) && isLoc(to) && !spec.area) throw new Error('tile to tile projectile needs spec.area'); H().count('projectile', 1); return spec.end ?? 60; }
const landsIn = (cycles) => Math.max(1, Math.ceil(cycles / 30));
function strike(npc, player, style, maxHit, delay, { prayed = null, landed = null } = {}) {
  if (!['melee', 'magic', 'ranged'].includes(style)) throw new Error('style ' + style); if (!(maxHit >= 0)) throw new Error('maxHit ' + maxHit);
  const land = () => { if (!player.isRegistered() || player.getHitpoints() <= 0) return; const dmg = Math.floor(Math.random() * (maxHit + 1) * (prayed ? prayed(H().praying) : 1)); H().hurtPlayer(player, dmg, 'strike'); landed?.(dmg, true); };
  if (delay <= 0) land(); else later(delay, land);
}
function damage(target, amount) { if (!target || target.getHitpoints() <= 0) return; const v = Math.max(0, Math.floor(amount)); if (Number.isNaN(v)) throw new Error('damage NaN'); if (target.isPlayer?.()) H().hurtPlayer(target, v, 'damage'); else H().hurtNpc(target, v, null); }
function healNpc(npc, amount, max) { if (!npc || amount <= 0) return 0; const healed = Math.min(Math.floor(amount), Math.max(0, max - npc.getHitpoints())); if (healed <= 0) return 0; npc.setHitpoints(npc.getHitpoints() + healed); H().count('healed', healed); return healed; }
function say(npc, players, text) { if (!npc) return; if (typeof text !== 'string' || !text) throw new Error('say: no text'); H().said.push(text); }
function distanceToBody(tile, base, size) { const gap = (v, from) => Math.max(0, from - v, v - (from + size - 1)); return Math.max(gap(tile.getX(), base.getX()), gap(tile.getY(), base.getY())); }
module.exports = { init, later, graphic, animation, tileGraphic, projectile, landsIn, strike, damage, healNpc, say, distanceToBody, get core() { return core; } };
