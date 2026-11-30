/**
 * Her defeat (kofi 2026-11-12; docs/aod-fight.md "Her death", data/aod.json death). She never dies:
 *   0          at 0 hp in the last phase (or ::aodkill) she is held on 1 hp and can't be hurt; her
 *              attacks, minions and specials stop. She faces south and siphons (seq 60105: kneeling,
 *              no stand-up) while each pillar throws its element at her on its own random timer.
 *   siphonTicks  just before she would stand: the cutscene. Everyone is locked, the screen fades, the
 *              camera looks at her, "YOU WILL PAY FOR THIS!!", she leaps out of sight (seq 60101) and
 *              the camera follows her up; fade, she is gone.
 *   then       back to the game: the encounter is over. Kill count, time and personal best, and the
 *              Teleport shard (Leave, Search, Quick exit) where she knelt. Loot comes later.
 * Cues: defeated, cutscene, ended (docs/aod-cues.md).
 */
const Common = require("./Common.AngelOfDeath");
const NexCommon = require("../nex/Common.Nex");

const KILLS_ATTRIBUTE = "aod:kills";
const BEST_ATTRIBUTE = "aod:best-ticks";
const TELEPORT_SHARD = 63710;                  // aod-locs.json (scripts/rs3-port/aod_locs.py TELEPORT_SHARD)
// the cutscene lock and fade, as Cutscene.Zuk's (QuestScenes): fade overlay, minimap off, cutscene status
const FADE_UID = (161 << 16) | 1;
const FADE_INTERFACE = 174;
const FADE_SCRIPT = 948;
const CUTSCENE_STATUS_VARBIT = 542;
const MINIMAP_STATE_VARBIT = 6719;
const MINIMAP_OFF = 2;

const spec = () => Common.data.death;
const random = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));

/** Her killing blow (or ::aodkill): the defeat begins. Returns false if it already has. */
function start(fight) {
  const boss = fight.boss;
  if (!boss?.isRegistered?.() || fight.defeat) return false;
  const s = spec();
  fight.defeat = { startedAt: fight.tick, pillarsDue: new Map(), viewers: new Set() };
  fight.stage = "defeated";
  fight.cutscene = true;
  fight.rush = null;
  fight.nextAttackTick = Infinity;
  boss.setHitpoints(1);
  boss.setFlag?.("combat:no-retaliate");
  boss.setAttackable?.(false);
  boss.getCombat?.().reset?.();
  boss.setMobileInteraction?.(null);
  boss.getMovementQueue().reset().setBlockMovement(true);
  for (const unit of ["Lockdown", "Specials", "Minions"]) {
    try { require(`./${unit}.AngelOfDeath`).clear(fight); } catch (e) { console.error(`[aod] ${unit} clear`, e); }
  }
  for (const player of fight.players()) player.getCombat?.().reset?.();   // nobody keeps attacking her
  boss.setPositionToFace?.(fight.area.local(s.face));
  boss.performAnimation(NexCommon.animation(s.siphonAnim));
  fight.cue("defeated", { cutsceneAt: fight.tick + s.siphonTicks });
  // each pillar on its own random timer until the cutscene
  for (const pillar of fight.area.pillars ?? []) {
    if (pillar?.isRegistered?.()) fight.defeat.pillarsDue.set(pillar, fight.tick + random(s.pillarEvery[0], s.pillarEvery[1]));
  }
  fight.at(s.siphonTicks, () => cutscene(fight));
  return true;
}

/** Each tick of the defeat, before the cutscene: the pillars that are due throw their element at her. */
function process(fight) {
  const d = fight.defeat;
  if (!d || d.cutscene) return;
  const [lo, hi] = spec().pillarEvery;
  for (const [pillar, due] of d.pillarsDue) {
    if (fight.tick < due) continue;
    d.pillarsDue.set(pillar, fight.tick + random(lo, hi));
    if (pillar.isRegistered?.()) throwAt(fight, pillar);
  }
}

/** A pillar's spell at her (as Minions' pillarShot at players): it lands with its element's impact, and does nothing. */
function throwAt(fight, pillar) {
  const boss = fight.boss;
  const element = pillar.__aodPillar;
  const out = Common.data.minions?.outside ?? {};
  const style = NexCommon.data.fight.attacks[element];
  const projectile = Common.data.combat?.elements?.[element]?.projectile;
  if (!boss?.isRegistered?.() || projectile == null) return;
  if (style?.sound) fight.areaSound(style.sound, pillar.getLocation());
  const cycles = NexCommon.projectile(pillar, boss, {
    id: projectile, start: out.start, startHeight: out.startHeight, endHeight: out.endHeight ?? 90, angle: out.angle, progress: out.progress,
  });
  Common.later(NexCommon.landsIn(cycles), () => {
    if (!boss.isRegistered?.() || fight.stopped) return;
    if (style?.impact > 0) boss.performGraphic(NexCommon.graphic(style.impact, { height: style.impactHeight }));
    if (style?.impactSound) fight.areaSound(style.impactSound, boss.getLocation());
  });
}

/** Just before she would stand: the cutscene, then the end of the encounter. */
function cutscene(fight) {
  const d = fight.defeat;
  const boss = fight.boss;
  if (!d || fight.stopped || !boss?.isRegistered?.()) return;
  const c = spec().cutscene;
  d.cutscene = true;
  const viewers = fight.players().filter((p) => !p.isPlayerBot?.() && p.getSession?.());
  for (const player of fight.players()) lock(player, true);
  for (const player of viewers) { d.viewers.add(player); fade(player, true, c.fadeCycles); }
  fight.cue("cutscene", { endsAt: fight.tick + c.endTick });
  const world = ([x, y, h]) => { const t = fight.area.local([x, y]); return [t.getX(), t.getY(), h]; };
  const live = () => !fight.stopped && boss.isRegistered?.();
  fight.at(1, () => {                       // behind the black: the camera on her, then the fade lifts
    if (!live()) return;
    for (const player of viewers) {
      if (!player.isRegistered?.()) continue;
      const sender = player.getPacketSender();
      if (c.camera.focus === "aod") {      // on her, as Cutscene.Zuk's focus (cam_target): she stays centred
        sender.sendCameraTarget({ npc: boss.getIndex() });
      } else {
        const [mx, my, mh] = world(c.camera.move); const [lx, ly, lh] = world(c.camera.look);
        sender.sendCameraMoveTo(mx, my, mh, false);
        sender.sendCameraLookAt(lx, ly, lh, false);
      }
      fade(player, false, c.fadeCycles);
    }
  });
  fight.at(c.sayTick, () => {
    if (!live()) return;
    boss.forceChat?.(c.say);
    for (const player of fight.players()) player.sendMessage?.(`<col=ef1020>Nex: Angel of Death:</col> ${c.say}`);
  });
  if (c.castTick != null) fight.at(c.castTick, () => live() && cast(fight, c));
  if (c.jumpTick != null) fight.at(c.jumpTick, () => {
    if (!live()) return;
    boss.performAnimation(NexCommon.animation(c.jumpAnim));
    for (const sound of c.jumpSounds ?? []) fight.areaSound(sound);
    if (!c.follow) return;                  // the camera holds still (kofi)
    const [lx, ly, lh] = world(c.follow.look);
    for (const player of viewers) {
      if (player.isRegistered?.()) player.getPacketSender().sendCameraLookAt(lx, ly, lh, { cycles: c.follow.cycles, easing: "ease_in_out_sine", ignoreTerrain: true });
    }
  });
  fight.at(c.fadeOutTick, () => { for (const player of viewers) if (player.isRegistered?.()) fade(player, true, c.fadeCycles); });
  fight.at(c.endTick, () => finish(fight));
}

/** Her magic at everyone; where it lands, each is teleported by her (the recorded Tele Other). */
function cast(fight, c) {
  const boss = fight.boss;
  const zaros = NexCommon.data.fight.attacks.zaros;
  const a = NexCommon.data.fight.attacks;
  const t = c.teleOther;
  boss.performAnimation(NexCommon.animation(c.castAnim ?? zaros.anim));
  fight.areaSound(zaros.sound);
  for (const player of fight.players()) {
    if (!player.isRegistered?.()) continue;
    const cycles = NexCommon.projectile(boss, player, { ...zaros.projectile, start: a.projectileStart, angle: a.projectileAngle, progress: a.projectileProgress });
    if (t.castSound) player.getPacketSender?.()?.sendSound?.(t.castSound, 100, 0);
    Common.later(NexCommon.landsIn(cycles), () => {
      if (!player.isRegistered?.() || fight.stopped) return;
      player.performAnimation(new Common.core.Animation(t.anim));
      player.performGraphic(new Common.core.Graphic(t.graphic, 0, t.height ?? 0));
      if (t.landSound) player.getPacketSender?.()?.sendSound?.(t.landSound, 100, 0);
    });
  }
}

/** She is gone: camera and controls back, the kill counted, the shard (or Zuk's cutscene), and the fight's end. */
function finish(fight) {
  const d = fight.defeat;
  if (!d || d.finished) return;
  d.finished = true;
  const boss = fight.boss;
  const ticks = Math.max(1, d.startedAt - (Common.data.intro?.activeTick ?? 0));
  const shardAt = fight.area.local(spec().shardAt);
  if (boss?.isRegistered?.()) Common.api.removeNpc(boss);
  const c = spec().cutscene;
  const players = fight.players();
  for (const player of players) lock(player, false);
  for (const player of players) if (!player.isPlayerBot?.()) count(player, ticks);
  if (c.zukScene) {        // straight into TzKal-Zuk Unchained's cutscene (kofi): the screen is black already
    const area = fight.area;
    fight.end(true);
    for (const player of players) {
      if (player.isPlayerBot?.() || !player.getSession?.() || !player.isRegistered?.()) continue;
      try {
        player.getPacketSender().sendCameraReset();
        area.leave?.(player, false);
        require("../zuk/Commands.Zuk").zukscene({ player, parts: ["zukscene"] });
      } catch (e) {
        console.error("[aod] zuk scene", e);
        fade(player, false, c.fadeCycles);
      }
    }
    return;
  }
  // the camera goes back while the screen is still black, so the pan back to the player is never seen (kofi)
  for (const player of d.viewers) {
    if (!player.isRegistered?.()) continue;
    player.getPacketSender().sendCameraReset();
    Common.later(c.fadeInAfter ?? 2, () => { if (player.isRegistered?.()) fade(player, false, c.fadeCycles); });
  }
  spawnShard(fight.area, shardAt);
  fight.end(true);
}

function count(player, ticks) {
  const k = spec().kill;
  const own = (Number(player.getAttribute(KILLS_ATTRIBUTE)) || 0) + 1;
  player.setAttribute(KILLS_ATTRIBUTE, own);
  player.sendMessage(k.count.replace("[n]", own));
  const best = Number(player.getAttribute(BEST_ATTRIBUTE)) || 0;
  const duration = k.duration.replace("[time]", formatTicks(ticks));
  if (!best || ticks < best) {
    player.setAttribute(BEST_ATTRIBUTE, ticks);
    Common.api.emitCustomEvent?.("boss:personal-best", { player, boss: "Nex: Angel of Death", ticks });
    player.sendMessage(duration + k.best);
  } else {
    player.sendMessage(duration + k.personalBest.replace("[time]", formatTicks(best)));
  }
}

/** m:ss, as Nex's kill message. */
function formatTicks(ticks) {
  const seconds = Math.round(ticks * 0.6);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The Teleport shard where she knelt (one per arena; a new spawn takes it away). */
function spawnShard(area, tile) {
  const { GameObject, ObjectManager } = Common.core;
  clearShard(area);
  area.shard = new GameObject(TELEPORT_SHARD, tile, 10, 0, area);
  ObjectManager.register(area.shard, true);
}

function clearShard(area) {
  if (!area?.shard) return;
  try { Common.core.ObjectManager.deregister(area.shard, true); } catch (e) { console.error("[aod] shard", e); }
  area.shard = null;
}

/** Leave / Quick exit: out of the arena. Search: her loot, later (kofi). */
function shardOption(event, option) {
  const { player, objectId } = event;
  if (objectId !== TELEPORT_SHARD) return false;
  const area = require("./Arena.AngelOfDeath").arenaOf(player);
  if (!area) return false;
  if (option === "search") { player.sendMessage(spec().search); return true; }
  const [x, y, z] = spec().leaveTo;
  player.getMovementQueue?.().reset?.();
  player.moveTo(new Common.core.Location(x, y, z));
  return true;
}

function lock(player, active) {
  player.getMovementQueue?.().reset?.().setBlockMovement?.(active);
  player.setUntargetable?.(active);
  if (active) player.getCombat?.().reset?.();
  if (player.isPlayerBot?.() || !player.getSession?.()) return;
  const sender = player.getPacketSender();
  sender.sendVarbit?.(MINIMAP_STATE_VARBIT, active ? MINIMAP_OFF : 0);
  sender.sendVarbit?.(CUTSCENE_STATUS_VARBIT, active ? 1 : 0);
}

/** The black fade (script 948 on interface 174, as Cutscene.Zuk): `out` to black, else back. */
function fade(player, out, cycles) {
  const sender = player.getPacketSender();
  sender.sendSubInterface(FADE_UID, FADE_INTERFACE, 1, {
    postScripts: [{ scriptId: FADE_SCRIPT, args: out ? [0, 255, 0, 0, cycles] : [0, 0, 0, 255, cycles] }],
  });
  if (!out) Common.later(Math.ceil(cycles / 30) + 1, () => { if (player.isRegistered?.()) sender.closeSubInterface(FADE_UID); });
}

/** A fight ended any other way mid-defeat (::aodend, the arena closing): give everyone back their camera and controls. */
function abort(fight) {
  const d = fight.defeat;
  if (!d || d.finished) return;
  d.finished = true;
  for (const player of fight.players()) lock(player, false);
  for (const player of d.viewers) if (player.isRegistered?.()) { player.getPacketSender().sendCameraReset(); fade(player, false, 1); }
}

module.exports = { start, process, abort, clearShard, shardOption, TELEPORT_SHARD };
