/**
 * The timeline player for the God Wars story scenes. A scene (data/<name>.json) is a list of acts;
 * each act has its own events, `tick` counted from the act's start, and lasts `length` ticks (or
 * its last event + 3). At an act's start, while the screen is still black from the act before, the
 * act's actors are cleared (unless `keep`), the watcher is moved to `act.watch` and its music starts.
 *
 * The watcher is locked as quest cutscenes are (QuestScenes.controls: cutscene_status, minimap off,
 * npc ops hidden, untargetable) and drawn as nothing (::invis: npc 11858, no models), with the npc
 * view distance widened so far-off armies show. Everything comes back at the end, on ::gwdskip, or
 * (on the real map) at a logout.
 *
 * Actors are named (`as`); `who` takes a name, "@group" for every live actor of a group, "*" for
 * all, or a list of these. Tiles are the real map's [x, y] (the act's plane) or [x, y, z].
 *
 * Events (`do`):
 *   fade {out}                       black fade in / out
 *   narrate {text}                   the narrator's line in the chatbox
 *   say {who, text}                  over the speaker's head and in the chatbox, with their name
 *   voice {name, text}               a line in the chatbox only (no speaker on screen)
 *   spawn {as, id, at, face, group, anim, gfx}
 *   army {group, ids, tiles, face}   one actor per tile, ids taken in turn; named group1, group2..
 *   remove {who}    anim {who, id}    gfx {who | at, id, height}    transform {who, id}
 *   face {who, to}                   to: a who or a tile
 *   walk {who, to | by}              to a tile, or each by [dx, dy]
 *   attack {from, to, style?, anim?, kill?}  melee: attack animation, the target's block (or death)
 *   shoot {from, to, style, kill?}   a styled cast: projectile and/or impact (scene `styles`)
 *   die {who, anim?, after?}         death animation, removed `after` ticks later (3)
 *   icePrison {who} / thaw {who}     Nex's ice prison stalagmites round an actor / shattered
 *   iceWave {centre, radius}         ice bursts spreading out from a tile
 *   freeze {who, gfx?}               everyone stops where they stand, ice on each
 *   focus {on | at, cycles}          the camera follows an actor, or centres on a tile
 *   cam {move, look, cycles}         a fixed shot ([x, y, height] each); camReset
 *   shake {power, ticks}   flash {colour, strength, inCycles, outCycles}   sound {id, delay}
 *   music {id}   end
 */
const Common = require("./Common.GwdScene");
const Stage = require("./Stage.GwdScene");

const FADE_UID = (161 << 16) | 1;
const FADE_INTERFACE = 174;
const FADE_SCRIPT = 948;
const FADE_CYCLES = 50;
const CUTSCENE_STATUS_VARBIT = 542;
const GRAVESTONE_TLI_HIDE_VARBIT = 12139;
const MINIMAP_STATE_VARBIT = 6719;
const MINIMAP_OFF = 2;
const INVISIBLE_NPC = 11858;                 // AdminCommands ::invis
const INVISIBLE_ATTRIBUTE = "admin:invisible";
const ICE_PRISON = 42944;                    // nex.json objects.icePrison
const VIEW_DISTANCE = 40;

const playing = new Map();                   // owner -> scene

class GwdScene {
  constructor(owner, name, data, firstAct = 1) {
    this.owner = owner;
    this.name = name;
    this.data = data;
    this.acts = data.acts.slice(Math.max(0, firstAct - 1));
    this.actors = new Map();
    this.groups = new Map();
    this.locs = new Map();                   // actor -> ice prison objects
    this.music = null;
    this.done = false;
    this.stage = null;
    const at = owner.getLocation();
    this.back = new Common.core.Location(at.getX(), at.getY(), at.getZ());
    this.wasInvisible = owner.getAttribute(INVISIBLE_ATTRIBUTE) === true;
    this.viewDistance = owner.getNpcViewDistance?.() ?? null;
  }

  // ---------------------------------------------------------------- start and end

  start() {
    playing.set(this.owner, this);
    controls(this.owner, true, this.data.hideInterface === true);
    this.invisible(true);
    this.owner.setNpcViewDistance?.(VIEW_DISTANCE);
    fade(this.owner, true);
    // The screen goes black where you stand, then you're moved into the stage.
    Common.later(2, () => {
      if (this.done || !this.owner.isRegistered?.()) return;
      this.stage = Stage.open(this.owner, this.data.copy);
      this.stage.scene = this;
      // Into the copy and onto its tiles in the same tick (as ::zukscene / Nex's instance do): a
      // tick in it while still standing in Lumbridge counts as walking out, which ended the scene.
      const first = this.acts[0];
      this.act = first;
      this.stage.enter(this.owner);
      this.owner.getMovementQueue().reset();
      this.owner.moveTo(this.tile(first.watch));
      console.info(`[gwdscene] ${this.owner.getUsername?.() ?? "?"} watching ${this.name} from "${first.title}"`);
      this.run();
    });
  }

  /** Back where you were: camera, controls and visibility as before. */
  finish() {
    if (this.done) return;
    this.done = true;
    playing.delete(this.owner);
    const player = this.owner;
    this.clear();
    if (player.isRegistered?.()) {
      fade(player, true, 1);
      player.getPacketSender().sendCameraReset();
      player.getMovementQueue().reset();
      player.moveTo(this.back);
      if (this.stage && player.getArea?.() === this.stage) this.stage.leave(player, false);
      this.restore();
      Common.later(2, () => { if (player.isRegistered?.()) fade(player, false); });
      player.sendMessage(this.data.endMessage ?? "The story ends.");
    }
    const stage = this.stage;
    Common.later(3, () => { if (stage && !stage.isDestroyed()) stage.destroy(); });
  }

  /** The stage left under us (a logout, or anything else): back where the scene began, screen clear. */
  ownerLeft(logout) {
    if (this.done) return;
    this.done = true;
    playing.delete(this.owner);
    this.clear();
    console.info(`[gwdscene] ${this.owner.getUsername?.() ?? "?"} left the stage (logout ${logout})`);
    if (logout) this.owner.setLocation?.(this.back);
    this.restore();
    if (!logout && this.owner.isRegistered?.()) {
      fade(this.owner, false);
      this.owner.sendMessage("The story was interrupted. ::gwdscene1 to watch again.");
    }
    const stage = this.stage;
    Common.later(1, () => { if (stage && !stage.isDestroyed()) stage.destroy(); });
  }

  restore() {
    const player = this.owner;
    controls(player, false);
    this.invisible(false);
    player.setNpcViewDistance?.(this.viewDistance);
    try { player.getPacketSender?.().sendCameraReset(); } catch (_) { /* logged out */ }
  }

  invisible(on) {
    if (this.wasInvisible) return;           // already ::invis: left as it was
    this.owner.setAttribute(INVISIBLE_ATTRIBUTE, on ? true : null);
    this.owner.setNpcTransformationId(on ? INVISIBLE_NPC : -1);
  }

  // ---------------------------------------------------------------- the timeline

  run() {
    const timeline = [];
    let offset = 0;
    this.acts.forEach((act, index) => {
      const last = (act.events ?? []).reduce((max, e) => Math.max(max, e.tick), 0);
      timeline.push({ tick: offset, do: "_act", act, index });
      for (const event of act.events ?? []) timeline.push({ ...event, tick: offset + event.tick, _act: act });
      offset += act.length ?? last + 3;
    });
    timeline.push({ tick: offset, do: "end" });
    timeline.sort((a, b) => a.tick - b.tick || (a.do === "_act" ? -1 : b.do === "_act" ? 1 : 0));
    let tick = 0;
    let index = 0;
    Common.everyTick(() => {
      if (this.done) return true;
      if (!this.owner.isRegistered?.()) { this.ownerLeft(true); return true; }
      while (index < timeline.length && timeline[index].tick <= tick) {
        const event = timeline[index++];
        try { this.event(event); } catch (e) { console.error("[gwdscene] event", event.do, event.tick, e); }
        if (this.done) return true;
      }
      tick++;
      return false;
    });
  }

  beginAct(act) {
    this.act = act;
    if (!act.keep) this.clear();
    if (act.watch) {
      this.owner.getMovementQueue().reset();
      this.owner.moveTo(this.tile(act.watch));
    }
    if (act.music != null) this.playMusic(act.music);
    if (act.title) this.owner.sendMessage(`<col=${this.colour("title")}>${act.title}</col>`);
  }

  event(e) {
    const sender = this.owner.getPacketSender();
    switch (e.do) {
      case "_act": this.beginAct(e.act); break;
      case "fade": fade(this.owner, e.out === true); break;
      case "narrate": this.owner.sendMessage(`<col=${this.colour("narrator")}>${e.text}</col>`); break;
      case "say": this.say(e); break;
      case "voice": this.owner.sendMessage(`<col=${this.colour(e.name)}>${e.name}:</col> ${e.text}`); break;
      case "spawn": this.spawn(e); break;
      case "army": this.army(e); break;
      case "remove": for (const npc of this.who(e.who)) this.removeActor(npc); break;
      case "anim": for (const npc of this.who(e.who)) npc.performAnimation(new Common.core.Animation(e.id)); break;
      case "gfx": this.gfx(e); break;
      case "transform": for (const npc of this.who(e.who)) {
        npc.setNpcTransformationId(e.id);
        if (e.name) npc.__gwdName = e.name;
      } break;
      case "face": for (const npc of this.who(e.who)) this.faceTo(npc, e.to); break;
      case "walk": this.walk(e); break;
      case "attack": this.attack(e); break;
      case "shoot": this.shoot(e); break;
      case "die": for (const npc of this.who(e.who)) this.die(npc, e.anim, e.after); break;
      case "icePrison": for (const npc of this.who(e.who)) this.icePrison(npc); break;
      case "thaw": for (const npc of this.who(e.who)) this.thaw(npc, e.gfx ?? 369); break;
      case "iceWave": this.iceWave(e); break;
      case "freeze": this.freeze(e); break;
      case "focus": this.focus(e); break;
      case "cam": this.cam(e); break;
      case "camReset": sender.sendCameraReset(); break;
      case "shake": this.shake(e); break;
      case "flash": flash(this.owner, e); break;
      case "sound": sender.sendSound?.(e.id, e.volume ?? 100, e.delay ?? 0); break;
      case "music": this.playMusic(e.id); break;
      case "end": this.finish(); break;
      default: console.warn("[gwdscene] unknown event", e.do);
    }
  }

  // ---------------------------------------------------------------- actors

  tile(t) {
    const z = t.length > 2 ? t[2] : (this.act?.plane ?? 0);
    return this.stage.real([t[0], t[1], z]);
  }

  /** Actors for a `who`: a name, "@group", "*", or a list of them; only live ones. */
  who(spec) {
    if (spec == null) return [];
    if (Array.isArray(spec)) return [...new Set(spec.flatMap((s) => this.who(s)))];
    let list;
    if (spec === "*") list = [...this.actors.values()];
    else if (spec.startsWith("@")) list = [...(this.groups.get(spec.slice(1)) ?? [])];
    else list = this.actors.has(spec) ? [this.actors.get(spec)] : [];
    return list.filter((npc) => npc?.isRegistered?.() && !npc.__gwdDying);
  }

  spawn({ as, id, at, face, group, anim, gfx, name }) {
    if (this.actors.get(as)?.isRegistered?.()) this.removeActor(this.actors.get(as));
    const where = this.tile(at);
    const npc = Common.api.spawnNpc({ id, x: where.getX(), y: where.getY(), z: where.getZ(), owner: this.owner, wanderRadius: 0 });
    if (!npc) { console.warn(`[gwdscene] npc ${id} (${as}) didn't spawn`); return null; }
    npc.__skipDefaultRespawn = true;
    npc.__gwdActor = as;
    npc.__gwdName = name ?? null;
    npc.setFlag?.("combat:no-retaliate");
    npc.getCombat?.().reset?.();
    this.stage.add(npc);
    this.actors.set(as, npc);
    if (group) {
      if (!this.groups.has(group)) this.groups.set(group, new Set());
      this.groups.get(group).add(npc);
    }
    if (face) this.faceTo(npc, face);
    if (anim != null) npc.performAnimation(new Common.core.Animation(anim));
    if (gfx != null) npc.performGraphic(graphic(gfx));
    return npc;
  }

  army({ group, ids, id, tiles, face, names }) {
    const list = ids ?? [id];
    tiles.forEach((at, i) => this.spawn({ as: `${group}${i + 1}`, id: list[i % list.length], at, face, group, name: names }));
  }

  removeActor(npc) {
    this.thaw(npc, null);
    for (const set of this.groups.values()) set.delete(npc);
    if (this.actors.get(npc.__gwdActor) === npc) this.actors.delete(npc.__gwdActor);
    if (npc.isRegistered?.()) Common.api.removeNpc(npc);
  }

  clear() {
    for (const npc of [...this.actors.values()]) this.removeActor(npc);
    for (const set of this.groups.values()) for (const npc of set) if (npc.isRegistered?.()) Common.api.removeNpc(npc);
    this.actors.clear();
    this.groups.clear();
  }

  /** `to`: a tile, or a who (the first live actor). */
  target(to) {
    if (Array.isArray(to) && typeof to[0] === "number") return this.tile(to);
    return this.who(to)[0] ?? null;
  }

  faceTo(npc, to) {
    const at = this.target(to);
    if (!at) return;
    npc.setPositionToFace(at.getLocation ? centre(at) : at);
  }

  walk({ who, to, by }) {
    for (const npc of this.who(who)) {
      const movement = npc.getMovementQueue();
      movement.setBlockMovement?.(false);
      movement.reset();
      const dest = to ? this.tile(to) : npc.getLocation().transform(by[0], by[1], 0);
      movement.addSteps(dest);
    }
  }

  say({ who, text }) {
    const npc = this.who(who)[0];
    if (!npc || !text) return;
    npc.forceChat(text);
    const name = npc.__gwdName ?? this.data.names?.[npc.__gwdActor] ?? this.data.names?.[String(npc.getId?.())] ?? "???";
    this.owner.sendMessage(`<col=${this.colour(name)}>${name}:</col> ${text}`);
  }

  colour(name) {
    return this.data.colours?.[name] ?? this.data.colours?.default ?? "ffffff";
  }

  gfx({ who, at, id, height = 0, delay = 0 }) {
    if (at) { this.owner.getPacketSender().sendGraphic(graphic([id, height, delay]), this.tile(at)); return; }
    for (const npc of this.who(who)) npc.performGraphic(graphic([id, height, delay]));
  }

  /** Melee: the attacker turns and swings; a tick later the target blocks, or dies (`kill`). */
  attack({ from, to, anim, block, kill, sound, style }) {
    const s = style ? this.data.styles?.[style] ?? {} : {};
    const targets = this.who(to);
    for (const attacker of this.who(from)) {
      const target = targets[0];
      if (target) attacker.setPositionToFace(centre(target));
      const id = anim ?? s.anim ?? Common.anim(this.data, attacker.getId(), "attack");
      if (id != null) attacker.performAnimation(new Common.core.Animation(id));
      if (sound ?? s.sound) this.owner.getPacketSender().sendSound?.(sound ?? s.sound, 100, 0);
      Common.later(1, () => { for (const t of targets) this.hit(t, kill, block); });
    }
  }

  /**
   * A cast in a scene style: the caster's animation (and graphic), a projectile to each target (or
   * none), and on landing the impact graphic and sound, then the target's block or death.
   */
  shoot({ from, to, style, kill, block }) {
    const s = this.data.styles?.[style];
    if (!s) { console.warn("[gwdscene] no style", style); return; }
    const { Projectile } = Common.core;
    const casters = this.who(from);
    const targets = Array.isArray(to) && typeof to[0] === "number" ? [this.tile(to)] : this.who(to);
    for (const caster of casters) {
      if (targets[0]) caster.setPositionToFace(targets[0].getLocation ? centre(targets[0]) : targets[0]);
      if (s.anim != null) caster.performAnimation(new Common.core.Animation(s.anim));
      if (s.casterGfx) caster.performGraphic(graphic(s.casterGfx));
      if (s.sound) this.owner.getPacketSender().sendSound?.(s.sound, 100, 0);
      for (const target of targets) {
        let ticks = s.hitDelay ?? 1;
        if (s.projectile) {
          const p = s.projectile;
          const fromTile = Projectile.centreOf(caster);
          const toTile = target.getLocation ? Projectile.centreOf(target) : target;
          const start = p.start ?? 30;
          const end = Projectile.arrivalCycles(fromTile, toTile, start + (p.base ?? 16), p.perTile ?? 8);
          new Projectile(fromTile, toTile, target.getLocation ? target : null, p.id, start, end, p.startHeight ?? 40, p.endHeight ?? 30, this.stage)
            .withAngle(p.angle ?? 16).withProgress(p.progress ?? 64).withSource(caster).sendProjectile();
          ticks = Math.max(1, Math.ceil(end / 30));
        }
        Common.later(ticks, () => {
          if (this.done) return;
          if (s.impact != null) {
            const g = graphic([s.impact, s.impactHeight ?? 0]);
            if (target.getLocation) { if (target.isRegistered?.()) target.performGraphic(g); }
            else this.owner.getPacketSender().sendGraphic(g, target);
          }
          if (s.impactSound) this.owner.getPacketSender().sendSound?.(s.impactSound, 100, 0);
          if (target.getLocation) this.hit(target, kill, block);
        });
      }
    }
  }

  /** A target struck: it blocks (block !== false), or dies if `kill`. */
  hit(npc, kill, block) {
    if (!npc?.isRegistered?.() || npc.__gwdDying || npc.__gwdFrozen) return;
    if (kill) { this.die(npc); return; }
    if (block === false) return;
    const id = Common.anim(this.data, npc.getId(), "block");
    if (id != null && id >= 0) npc.performAnimation(new Common.core.Animation(id));
  }

  die(npc, anim, after = 3) {
    if (!npc?.isRegistered?.() || npc.__gwdDying) return;
    npc.__gwdDying = true;
    npc.getMovementQueue().reset();
    const id = anim ?? Common.anim(this.data, npc.getId(), "death") ?? 836;
    npc.performAnimation(new Common.core.Animation(id));
    Common.later(after, () => this.removeActor(npc));
  }

  // ---------------------------------------------------------------- ice

  /** Nex's ice prison stalagmites on the ring of tiles round an actor (any size). */
  icePrison(npc) {
    const { GameObject, ObjectManager, Location } = Common.core;
    this.thaw(npc, null);
    const at = npc.getLocation();
    const size = npc.getSize?.() ?? npc.getDefinition?.()?.getSize?.() ?? 1;
    const objects = [];
    for (let dx = -1; dx <= size; dx++) for (let dy = -1; dy <= size; dy++) {
      if (dx >= 0 && dx < size && dy >= 0 && dy < size) continue;
      const object = new GameObject(ICE_PRISON, new Location(at.getX() + dx, at.getY() + dy, at.getZ()), 10, 0, this.stage);
      ObjectManager.register(object, true);
      objects.push(object);
    }
    this.locs.set(npc, objects);
    npc.performGraphic(graphic([369, 0]));
    npc.getMovementQueue().reset();
  }

  thaw(npc, gfx) {
    const objects = this.locs.get(npc);
    if (objects) {
      for (const object of objects) {
        try { Common.core.ObjectManager.deregister(object, true); } catch (e) { console.error("[gwdscene] thaw", e); }
        if (gfx != null) this.owner.getPacketSender().sendGraphic(graphic([gfx, 0]), object.getLocation());
      }
      this.locs.delete(npc);
    }
    npc.__gwdFrozen = false;
  }

  /** Ice bursts ring by ring out from `centre`, `perTick` rings a tick, one every `step` tiles. */
  iceWave({ centre: c, radius = 10, step = 3, perTick = 2, gfx = 369 }) {
    const sender = this.owner.getPacketSender();
    const [cx, cy] = c;
    for (let r = 1; r <= radius; r++) {
      const tiles = [];
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r || (dx + dy) % step !== 0) continue;
        tiles.push(this.tile([cx + dx, cy + dy]));
      }
      const burst = () => { if (!this.done) for (const t of tiles) sender.sendGraphic(graphic([gfx, 0]), t); };
      const at = Math.floor((r - 1) / perTick);
      if (at === 0) burst(); else Common.later(at, burst);
    }
  }

  /** Everyone stops where they stand, ice on each (they stay until the act ends). */
  freeze({ who = "*", gfx = 369 }) {
    for (const npc of this.who(who)) {
      npc.getMovementQueue().reset();
      npc.performAnimation(new Common.core.Animation(-1));
      npc.performGraphic(graphic([gfx, 0]));
      npc.__gwdFrozen = true;
    }
  }

  // ---------------------------------------------------------------- camera and sound

  focus({ on, at, cycles = 0 }) {
    const sender = this.owner.getPacketSender();
    const npc = on ? this.who(on)[0] : null;
    if (npc) { sender.sendCameraTarget({ npc: npc.getIndex() }); return; }
    if (at) {
      const t = this.tile(at);
      sender.sendCameraTarget({ x: t.getX(), y: t.getY(), level: t.getZ(), ...(cycles > 0 && { cycles }) });
    }
  }

  cam({ move, look, cycles }) {
    const sender = this.owner.getPacketSender();
    const motion = cycles ? { cycles, easing: "ease_in_out_sine", ignoreTerrain: true } : false;
    if (move) { const t = this.tile(move); sender.sendCameraMoveTo(t.getX(), t.getY(), move[2] ?? 600, motion); }
    if (look) { const t = this.tile(look); sender.sendCameraLookAt(t.getX(), t.getY(), look[2] ?? 200, motion); }
  }

  shake({ power = 2, ticks = 2 }) {
    const sender = this.owner.getPacketSender();
    for (const slot of [0, 1, 2]) sender.sendCameraShake(slot, power, 0, 0);
    Common.later(ticks, () => {
      if (!this.owner.isRegistered?.()) return;
      for (const slot of [0, 1, 2]) this.owner.getPacketSender().sendCameraShake(slot, 0, 0, 0);
    });
  }

  playMusic(id) {
    this.music = id;
    if (id != null && id >= 0) this.owner.getPacketSender().sendSong?.(id);
  }
}

// ---------------------------------------------------------------- shared bits

/** [id, height, delay] (or an id) as a Graphic. */
function graphic(spec) {
  const [id, height = 0, delay = 0] = Array.isArray(spec) ? spec : [spec];
  return new Common.core.Graphic(id, delay, height);
}

/** The middle tile of an actor (a 5x5 general faces from its centre, not its corner). */
function centre(npc) {
  const at = npc.getLocation();
  const size = npc.getSize?.() ?? 1;
  const half = Math.floor(size / 2);
  return at.transform(half, half, 0);
}

function fade(player, out, cycles = FADE_CYCLES) {
  const sender = player.getPacketSender();
  sender.sendSubInterface(FADE_UID, FADE_INTERFACE, 1, {
    postScripts: [{ scriptId: FADE_SCRIPT, args: out ? [0, 255, 0, 0, cycles] : [0, 0, 0, 255, cycles] }],
  });
  if (!out) Common.later(Math.ceil(cycles / 30) + 1, () => { if (player.isRegistered?.()) sender.closeSubInterface(FADE_UID); });
}

/** A coloured flash (script 948) to `colour` at `strength` (0 clear .. 255 solid) and back. */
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

/** The cutscene lock (QuestScenes.controls). */
function controls(player, active, hideInterface = false) {
  player.getMovementQueue?.().reset?.().setBlockMovement?.(active);
  player.setUntargetable?.(active);
  if (active) player.getCombat?.().reset?.();
  if (!player.getSession?.()) return;
  const sender = player.getPacketSender();
  sender.sendVarbit(MINIMAP_STATE_VARBIT, active ? MINIMAP_OFF : 0);
  // cutscene_status hides the whole interface in this client, chatbox included, and the story is
  // told in the chatbox (kofi 2026-11-13): only set it when a scene asks (`hideInterface: true`).
  const hide = active && hideInterface;
  sender.sendVarbit(CUTSCENE_STATUS_VARBIT, hide ? 1 : 0);
  sender.sendVarbit(GRAVESTONE_TLI_HIDE_VARBIT, hide ? 1 : 0);
  sender.sendHideNpcOps?.(active);
  sender.sendHideObjOps?.(active);
}

const sceneOf = (player) => playing.get(player) ?? null;

module.exports = { GwdScene, sceneOf };
