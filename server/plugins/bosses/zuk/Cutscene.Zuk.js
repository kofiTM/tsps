/**
 * TzKal-Zuk Unchained - the story scenes: the intro (the Angel of Death's bargain with Zuk), the
 * short cuts at phase changes, and the two endings (cuts.outroWin: she flees; cuts.outroLoss: she
 * ascends him).
 *
 * Both are timelines in data/zuk.json (cutscene.events, cuts.<name>): each event runs on its tick,
 * counted from the start. Camera events go to every real player in the arena (bots render nothing);
 * a cut is an instant move, a pan eases over client cycles, an arc swings round a centre.
 *
 * The intro locks everyone in place as QuestScenes does for quest cutscenes (cutscene_status,
 * minimap off, npc ops hidden, untargetable), and hands back on its "end" event.
 */
const Common = require("./Common.Zuk");

const FADE_UID = (161 << 16) | 1;
const FADE_INTERFACE = 174;
const FADE_SCRIPT = 948;
const FADE_CYCLES = 50;
const CUTSCENE_STATUS_VARBIT = 542;
const GRAVESTONE_TLI_HIDE_VARBIT = 12139;
const MINIMAP_STATE_VARBIT = 6719;
const MINIMAP_OFF = 2;
const ROCKS_FALL_ANIM = 7559;
const ZUK_SPAWN_ANIM = 7563;

/**
 * Plays `events` for `fight`, then `onEnd()`. `lock`: the intro's controls lock (cuts at phase
 * changes leave everyone playing). Returns a handle whose `skip()` jumps to the end.
 */
function play(fight, events, onEnd, { lock = false } = {}) {
  const sorted = [...events].sort((a, b) => a.tick - b.tick);
  const last = sorted.reduce((max, e) => Math.max(max, e.tick), 0);
  const scene = { fight, lock, tick: 0, index: 0, done: false, onEnd };
  if (lock) for (const player of fight.everyone()) controls(player, true);
  scene.skip = () => finish(scene);
  Common.everyTick(() => {
    if (scene.done || fight.stopped) return true;
    while (scene.index < sorted.length && sorted[scene.index].tick <= scene.tick) {
      const event = sorted[scene.index++];
      try { run(scene, event); } catch (e) { console.error("[zuk] cutscene event", event, e); }
      if (scene.done) return true;
    }
    if (scene.tick > last) { finish(scene); return true; }
    scene.tick++;
    return false;
  });
  return scene;
}

function finish(scene) {
  if (scene.done) return;
  scene.done = true;
  const { fight } = scene;
  for (const player of fight.viewers()) {
    const sender = player.getPacketSender();
    sender.sendCameraReset();
    if (scene.lock) fade(player, false);
  }
  if (scene.lock) for (const player of fight.everyone()) controls(player, false);
  try { scene.onEnd?.(); } catch (e) { console.error("[zuk] cutscene end", e); }
}

function run(scene, event) {
  const { fight } = scene;
  const viewers = fight.viewers();
  switch (event.do) {
    case "fade": for (const player of viewers) fade(player, event.out === true); break;
    case "cut": for (const player of viewers) camera(player, event, false); break;
    case "pan": for (const player of viewers) camera(player, event, { cycles: event.cycles ?? 120, easing: event.easing ?? "ease_in_out_sine" }); break;
    case "arc": for (const player of viewers) {
      player.getPacketSender().sendCameraMoveArc(event.centre[0], event.centre[1], event.to[0], event.to[1], event.h, event.cycles ?? 120, event.easing ?? "linear");
    } break;
    case "shake": shake(viewers, event); break;
    case "shakeStop": stopShake(viewers, event.slots); break;
    case "focus": for (const player of viewers) focus(fight, player, event); break;
    case "camReset": for (const player of viewers) player.getPacketSender().sendCameraReset(); break;
    case "zukSpawn": fight.spawnZuk(); fight.zuk?.performAnimation(new Common.core.Animation(ZUK_SPAWN_ANIM)); break;
    case "zukAnim": fight.zuk?.performAnimation(new Common.core.Animation(event.id)); break;
    case "zukSay": say(fight, fight.zuk, "TzKal-Zuk", event.text); break;
    case "aodSpawn": fight.spawnAod(event.at ?? Common.data.aod.at, event.anim ?? Common.data.aod.landAnim); break;
    case "aodAnim": fight.aod?.performAnimation(new Common.core.Animation(event.id)); break;
    case "aodSay": say(fight, fight.aod, "Angel of Death", event.text); break;
    case "aodFace": fight.aod?.faceTile?.(Common.tile(event.to)); break;
    case "aodCast": aodCast(fight, event); break;
    case "aodLeave": fight.leaveAod(event.anim ?? Common.data.aod.riseAnim, event.after ?? 3); break;
    case "iceWave": iceWave(fight, event); break;
    case "graphicOn": graphicOn(fight, event); break;
    case "flash": for (const player of viewers) flash(player, event); break;
    case "place": fight.place(event.set ?? "starts"); break;
    case "imprison": fight.imprison(); break;
    case "release": fight.release(); break;
    case "rocks": dropRocks(fight); break;
    case "glyphRest": fight.glyphTo(Common.data.arena.glyph.rest); break;
    case "botsSay": fight.botsSay(Common.data.cutscene.botLines ?? []); break;
    case "message": for (const player of viewers) player.sendMessage(event.text); break;
    case "end": finish(scene); break;
    default: console.warn("[zuk] unknown cutscene event", event.do);
  }
}

/** A line over the speaker's head, and in the chatbox so it can be read. */
function say(fight, npc, name, text) {
  if (!text) return;
  npc?.forceChat(text);
  const colour = Common.data.cutscene.nameColours?.[name] ?? "ef1020";
  for (const player of fight.viewers()) player.sendMessage(`<col=${colour}>${name}:</col> ${text}`);
}

/** Her ice: a projectile from her to each tile in `to`, bursting into ice where it lands. */
function aodCast(fight, event) {
  const { Projectile } = Common.core;
  const aod = fight.aod;
  if (!aod) return;
  const spec = Common.data.aod;
  for (const [x, y] of event.to ?? []) {
    const spot = Common.tile([x, y]);
    new Projectile(Projectile.centreOf(aod), spot, null, event.projectile ?? spec.iceProjectile, 60, Projectile.arrivalCycles(aod, spot) + 20, 0, 0, fight.area)
      .sendProjectile();
    Common.later(Projectile.arrivalTicks(aod, spot) + 1, () => fight.graphic(event.gfx ?? spec.iceGfx, spot));
  }
}

/**
 * Ice spreading out from `centre`: ring by ring (`perTick` rings a tick) out to `radius`, a burst every
 * `step` tiles, inside the room.
 */
function iceWave(fight, { centre, radius = 10, step = 3, perTick = 2, gfx }) {
  const id = gfx ?? Common.data.aod.iceGfx;
  const { room } = Common.data.arena;
  const [cx, cy] = centre ?? Common.data.aod.at;
  for (let r = 1; r <= radius; r++) {
    const tiles = [];
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r || (dx + dy) % step !== 0) continue;
      const x = cx + dx, y = cy + dy;
      if (x < room.minX || x > room.maxX || y < room.minY || y > room.maxY + 4) continue;
      tiles.push(Common.tile([x, y]));
    }
    const at = Math.floor((r - 1) / perTick);
    const burst = () => { for (const spot of tiles) fight.graphic(id, spot); };
    if (at === 0) burst(); else Common.later(at, burst);
  }
}

function graphicOn(fight, { on, id, height = 0 }) {
  const npc = on === "aod" ? fight.aod : fight.zuk;
  npc?.performGraphic(new Common.core.Graphic(id, height));
}

/**
 * A coloured flash: the fade overlay (script 948: colour and transparency from, colour and
 * transparency to, cycles) to `colour` at `strength` (0 clear .. 255 solid) and back.
 */
function flash(player, { colour = 0x7fd4ff, strength = 170, inCycles = 10, outCycles = 25 }) {
  const sender = player.getPacketSender();
  const to = 255 - strength;
  sender.sendSubInterface(FADE_UID, FADE_INTERFACE, 1, { postScripts: [{ scriptId: FADE_SCRIPT, args: [colour, 255, colour, to, inCycles] }] });
  Common.later(Math.max(1, Math.ceil(inCycles / 30)), () => {
    if (!player.isRegistered?.()) return;
    sender.sendSubInterface(FADE_UID, FADE_INTERFACE, 1, { postScripts: [{ scriptId: FADE_SCRIPT, args: [colour, to, colour, 255, outCycles] }] });
    Common.later(Math.ceil(outCycles / 30) + 1, () => { if (player.isRegistered?.()) sender.closeSubInterface(FADE_UID); });
  });
}

/**
 * The camera on someone (cam_target, as Sailing and the Fractured Archive use it): `on` "aod", "zuk"
 * or "glyph" follows that npc, "tile" centres on `at` (eased over `cycles`). The player's own zoom and
 * angle stay theirs, so the one speaking is always in view. "camReset" (or the scene's end) hands it back.
 */
function focus(fight, player, { on, at, cycles = 0 }) {
  const sender = player.getPacketSender();
  const npc = on === "aod" ? fight.aod : on === "zuk" ? fight.zuk : on === "glyph" ? fight.glyph : null;
  if (npc?.isRegistered?.()) { sender.sendCameraTarget({ npc: npc.getIndex() }); return; }
  if (at) sender.sendCameraTarget({ x: at[0], y: at[1], level: 0, ...(cycles > 0 && { cycles }) });
}

/**
 * A shake for `ticks` ticks (default 2), then stopped: a shake only ends on its own when the camera
 * resets, and stacked shakes sent the camera wild (kofi, 2026-11-12).
 */
function shake(viewers, { slots = [], ticks = 2 }) {
  for (const player of viewers) for (const [slot, random, sine = 0, freq = 0] of slots) {
    player.getPacketSender().sendCameraShake(slot, random, sine, freq);
  }
  Common.later(ticks, () => stopShake(viewers, slots));
}

function stopShake(viewers, slots = [[0], [1], [2], [3], [4]]) {
  for (const player of viewers) {
    if (!player.isRegistered?.()) continue;
    for (const [slot] of slots) player.getPacketSender().sendCameraShake(slot, 0, 0, 0);
  }
}

/** A camera move and look (either may be missing), instant (`motion` false) or timed. */
function camera(player, { move, look }, motion) {
  const sender = player.getPacketSender();
  const options = motion === false ? false : { ...motion, ignoreTerrain: true };
  if (move) sender.sendCameraMoveTo(move[0], move[1], move[2], options);
  if (look) sender.sendCameraLookAt(look[0], look[1], look[2], options);
}

function fade(player, out) {
  const sender = player.getPacketSender();
  sender.sendSubInterface(FADE_UID, FADE_INTERFACE, 1, {
    postScripts: [{ scriptId: FADE_SCRIPT, args: out ? [0, 255, 0, 0, FADE_CYCLES] : [0, 0, 0, 255, FADE_CYCLES] }],
  });
  if (!out) Common.later(3, () => { if (player.isRegistered?.()) sender.closeSubInterface(FADE_UID); });
}

/** The cutscene lock (QuestScenes.controls): bots only stop moving. */
function controls(player, active) {
  player.getMovementQueue().reset().setBlockMovement(active);
  player.setUntargetable(active);
  if (active) player.getCombat().reset();
  if (player.isPlayerBot?.() || !player.getSession?.()) return;
  const sender = player.getPacketSender();
  sender.sendVarbit(MINIMAP_STATE_VARBIT, active ? MINIMAP_OFF : 0);
  sender.sendVarbit(CUTSCENE_STATUS_VARBIT, active ? 1 : 0);
  sender.sendVarbit(GRAVESTONE_TLI_HIDE_VARBIT, active ? 1 : 0);
  sender.sendHideNpcOps?.(active);
}

function dropRocks(fight) {
  const animation = new Common.core.Animation(ROCKS_FALL_ANIM);
  for (const rock of fight.rocks) for (const player of fight.viewers()) player.getPacketSender().sendObjectAnimation(rock, animation);
}

/** ::zukshot <n>: holds the camera on the intro's nth cut or pan, for tuning (::zukcam resets it). */
function showShot(player, n) {
  const shots = (Common.data.cutscene.events ?? []).filter((e) => e.do === "cut" || e.do === "pan");
  const shot = shots[n - 1];
  if (!shot) return shots.length;
  camera(player, shot, false);
  return -1;
}

module.exports = { play, controls, fade, showShot };
