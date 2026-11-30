/**
 * TzKal-Zuk Unchained - the helper bots (docs/boss-bots.md for the shared layer).
 *
 * Built on Nex's pattern, cut down for one fixed room: each bot runs a priority list every tick
 *   consume (brews / restores) -> prayers (against whatever targets it) -> dodge (a bomb or flame
 *   wall landing on it, after its reaction time, with a small fumble chance) -> position (its slot
 *   behind the glyph, or the seam when a flame wall is on the glyph's half) -> its job.
 * Jobs are handed out once a tick for the whole team, as the Theatre's bots do: a healer still on Zuk
 * goes to the nearest free bot (a mage first), each Jad to a ranger, the Jal-Xil and Jal-Zek to
 * whoever is left, then everyone back on Zuk.
 *
 * Roles alternate ranger (twisted bow) and mager (sanguinesti staff). They arrive with the owner,
 * stand through the cutscene, and log out when the arena closes or they die.
 */
const Common = require("./Common.Zuk");
const Kit = require("../bossbots/Kit.BossBots");
const Roster = require("../bossbots/Roster.BossBots");
const { createBotPlayer } = require("../../bots/behaviours/spawn/PlayerFactory.PlayerBots");
const { ATTR_SKIP_PERSISTENCE } = require("../../bots/runtime/PersistenceConstants.PlayerBots");

const BOT_ATTRIBUTE = "zuk:helper-bot";
const RIGOUR_UNLOCKED_ATTRIBUTE = "prayer:rigour-unlocked";
const AUGURY_UNLOCKED_ATTRIBUTE = "prayer:augury-unlocked";
const LEVEL_99_EXPERIENCE = 13034431;
const REACTION_TICKS = [1, 2];
const FUMBLE_CHANCE = 0.05;
const JAD_MISS_CHANCE = 0.04;
const EAT_AT = [0.5, 0.62];
const PANIC_AT = 0.3;
const LATE_EAT_AT = 0.7;          // phase 4: everyone takes his blast, so they stay high
const PRAYER_AT = [20, 32];
const BREWS_BEFORE_RESTORE = 3;
const CONSUME_EVERY_TICKS = 2;
const SLOT_OFFSETS = [0, -1, 1, -2, 2];
const JAD_ANIMS = { 7590: "melee", 7593: "ranged", 7592: "magic" };

const KITS = {
  ranged: {
    equipment: {
      HEAD_SLOT: "MASORI_MASK_F_", BODY_SLOT: "MASORI_BODY_F_", LEG_SLOT: "MASORI_CHAPS_F_", CAPE_SLOT: "DIZANAS_MAX_CAPE",
      AMULET_SLOT: "NECKLACE_OF_ANGUISH", WEAPON_SLOT: "TWISTED_BOW", AMMUNITION_SLOT: ["DRAGON_ARROW", 2000],
      HANDS_SLOT: "ZARYTE_VAMBRACES", FEET_SLOT: "PEGASIAN_BOOTS", RING_SLOT: "VENATOR_RING",
    },
    inventory: [["RANGING_POTION_4_", 2], ["SARADOMIN_BREW_4_", 14], ["SUPER_RESTORE_4_", 10]],
    prayer: "RIGOUR",
  },
  magic: {
    equipment: {
      HEAD_SLOT: "ANCESTRAL_HAT", BODY_SLOT: "ANCESTRAL_ROBE_TOP", LEG_SLOT: "ANCESTRAL_ROBE_BOTTOM", CAPE_SLOT: "IMBUED_ZAMORAK_CAPE",
      AMULET_SLOT: "OCCULT_NECKLACE", WEAPON_SLOT: "SANGUINESTI_STAFF", SHIELD_SLOT: "ELIDINIS_WARD_F_",
      HANDS_SLOT: "TORMENTED_BRACELET", FEET_SLOT: "ETERNAL_BOOTS", RING_SLOT: "MAGUS_RING",
    },
    inventory: [["SARADOMIN_BREW_4_", 15], ["SUPER_RESTORE_4_", 11]],
    prayer: "AUGURY",
  },
};

const randomBetween = ([a, b]) => a + Math.random() * (b - a);
const doses = (prefix) => [4, 3, 2, 1].map((d) => Common.core.ItemIdentifiers[`${prefix}_${d}_`]).filter(Number.isInteger);
const chebyshev = (a, b) => Math.max(Math.abs(a.getX() - b.getX()), Math.abs(a.getY() - b.getY()));

// ------------------------------------------------------------------ spawning

function spawn(fight, count) {
  const bots = [];
  for (let i = 0; i < count; i++) {
    const role = i % 2 === 0 ? "ranged" : "magic";
    const player = makeBot(role);
    if (!player) continue;
    const start = Common.data.arena.starts[(i + 1) % Common.data.arena.starts.length];
    fight.area.enter(player);
    player.moveTo(Common.tile(start));
    bots.push(new ZukBot(fight, player, role, i));
  }
  // Again once they have their world index: the area keys players by it (as Fans.AngelOfDeath).
  Common.later(2, () => {
    for (const bot of bots) if (bot.player.isRegistered?.() && bot.player.getArea?.() === fight.area) fight.area.enter(bot.player);
  });
  return bots;
}

function makeBot(role) {
  const { core, api } = Common;
  // Made outside the room: the Inferno's login hook puts anyone it finds inside without a run outside.
  const outside = Common.tile(Common.data.arena.exit);
  const player = createBotPlayer(Kit.freeName("Zuk Helper"), outside, { api, loadPersistence: false, saveRandomizedAppearance: false, gender: 0 });
  if (!player) return null;
  player.setPlayerBot(true);
  player.setAttribute(ATTR_SKIP_PERSISTENCE, true);
  player.setAttribute(BOT_ATTRIBUTE, true);
  player.setAttribute(RIGOUR_UNLOCKED_ATTRIBUTE, true);
  player.setAttribute(AUGURY_UNLOCKED_ATTRIBUTE, true);
  maxStats(player);
  equip(player, role);
  stock(player, role);
  player.setRunning(true);
  api.emitPlayerLogin({ player, username: player.getUsername() });
  player.setChatIcons?.(Roster.chatIconsOf(player.getUsername()));
  core.PrayerHandler.deactivatePrayers(player);
  return player;
}

function maxStats(player) {
  const skills = player.getSkillManager();
  for (const skill of Common.core.Skill.values()) {
    skills.setMaxLevels(skill, 99, false);
    skills.setExperiences(skill, LEVEL_99_EXPERIENCE, false);
    skills.setCurrentLevel(skill, 99, false);
  }
}

function equip(player, role) {
  const { core } = Common;
  const equipment = player.getEquipment();
  equipment.resetItems();
  for (const [slot, entry] of Object.entries(KITS[role].equipment)) {
    const [name, amount] = Array.isArray(entry) ? entry : [entry, 1];
    const id = Common.item(name);
    if (id == null) continue;
    equipment.getItems()[core.Equipment[slot]] = Kit.charge(name, new core.Item(id, amount));
  }
  equipment.refreshItems();
  core.WeaponInterfaceManager.assign(player);
  core.BonusManager.update(player);
  player.getUpdateFlag().flag(core.Flag.APPEARANCE);
}

function stock(player, role) {
  const inventory = player.getInventory();
  inventory.resetItems();
  for (const [name, amount] of KITS[role].inventory) {
    const id = Common.item(name);
    if (id == null) continue;
    for (let i = 0; i < amount; i++) inventory.add(new Common.core.Item(id, 1), false);
  }
  inventory.refreshItems();
}

function logout(player) {
  if (!player?.isRegistered?.()) return;
  player.setAttribute(ATTR_SKIP_PERSISTENCE, true);
  Common.core.PrayerHandler.deactivatePrayers(player);
  player.getForcedLogoutTimer().start(0);
  player.requestLogout();
}

const isBot = (player) => player?.getAttribute?.(BOT_ATTRIBUTE) === true;

// ------------------------------------------------------------------ a bot

class ZukBot {
  constructor(fight, player, role, index) {
    this.fight = fight;
    this.player = player;
    this.role = role;
    this.index = index;
    this.reaction = Common.randomInt(REACTION_TICKS[0], REACTION_TICKS[1]);
    this.eatAt = randomBetween(EAT_AT);
    this.prayerAt = Common.randomInt(PRAYER_AT[0], PRAYER_AT[1]);
    this.nextConsume = 0;
    this.brewsSinceRestore = 0;
    this.seen = new Map();        // hazard -> the tick it was first seen
    this.plan = null;             // { tile, until }: walking out of something, no attacking
    this.walkingTo = null;
    this.job = null;
    this.jadStyle = null;
    this.prayerChangeAt = 0;
    this.wantPrayer = null;
    this.dead = false;
  }

  alive() { return !this.dead && Common.alive(this.player); }

  process(now) {
    const { fight, player } = this;
    if (!this.alive()) return;
    if (fight.stage === "over") {
      if (player.getCombat().getTarget?.()) player.getCombat().reset();
      return;
    }
    if (fight.stage !== "fighting") return;
    this.consume(now);
    this.prayers(now);
    if (this.plan && now < this.plan.until) return;
    this.plan = null;
    if (this.dodge(now)) return;
    if (this.position()) return;
    this.attack();
  }

  // -- supplies

  use(ids) {
    const items = this.player.getInventory().getItems();
    const slot = items.findIndex((it) => it && ids.includes(it.getId()));
    if (slot < 0) return false;
    Common.core.ItemActionPacketListener.handleAction(this.player, Common.core.Inventory.INTERFACE_ID, items[slot].getId(), slot, 1);
    return true;
  }

  consume(now) {
    if (now < this.nextConsume) return;
    const { player } = this;
    const { Skill } = Common.core;
    const skills = player.getSkillManager();
    const max = skills.getMaxLevel(Skill.HITPOINTS);
    const hp = player.getHitpoints();
    const eatAt = this.fight.phase >= 4 ? LATE_EAT_AT : this.eatAt;
    if (hp < max * eatAt || hp < max * PANIC_AT) {
      if (this.use(doses("SARADOMIN_BREW"))) { this.brewsSinceRestore++; this.nextConsume = now + CONSUME_EVERY_TICKS; return; }
    }
    if (skills.getCurrentLevel(Skill.PRAYER) < this.prayerAt || this.brewsSinceRestore >= BREWS_BEFORE_RESTORE) {
      if (this.use(doses("SUPER_RESTORE"))) { this.brewsSinceRestore = 0; this.nextConsume = now + CONSUME_EVERY_TICKS; return; }
    }
    if (this.role === "ranged" && skills.getCurrentLevel(Skill.RANGED) <= skills.getMaxLevel(Skill.RANGED) + 4) {
      if (this.use(doses("RANGING_POTION"))) this.nextConsume = now + CONSUME_EVERY_TICKS;
    }
  }

  // -- prayer

  threat() {
    const { fight, player } = this;
    for (const jad of fight.jads) {
      if (!Common.alive(jad) || jad.getCombat().getTarget?.() !== player) continue;
      const style = JAD_ANIMS[jad.getAnimation?.()?.getId?.()];
      if (style) this.jadStyle = Math.random() < JAD_MISS_CHANCE ? (style === "magic" ? "ranged" : "magic") : style;
      return this.jadStyle ?? "magic";
    }
    const Npcs = Common.core.NpcIdentifiers;
    const on = (id) => fight.set.some((npc) => Common.alive(npc) && npc.getId() === id && npc.getCombat().getTarget?.() === player);
    if (on(Npcs.JAL_ZEK_2)) return "magic";
    if (on(Npcs.JAL_XIL_2)) return "ranged";
    return "magic";
  }

  prayers(now) {
    const { PrayerHandler } = Common.core;
    const { player } = this;
    const want = { melee: PrayerHandler.PROTECT_FROM_MELEE, ranged: PrayerHandler.PROTECT_FROM_MISSILES, magic: PrayerHandler.PROTECT_FROM_MAGIC }[this.threat()];
    if (want !== this.wantPrayer) {
      this.wantPrayer = want;
      this.prayerChangeAt = now + Common.randomInt(0, 1);
    }
    if (now >= this.prayerChangeAt && !PrayerHandler.isActivated(player, want)) PrayerHandler.activatePrayerPrayerId(player, want);
    const offensive = PrayerHandler[KITS[this.role].prayer];
    if (Number.isInteger(offensive) && !PrayerHandler.isActivated(player, offensive)) PrayerHandler.activatePrayerPrayerId(player, offensive);
  }

  // -- moving

  inHazard(hazard, at = this.player.getLocation()) {
    if (hazard.kind === "bomb") return chebyshev(at, hazard.tile) <= hazard.radius;
    const seam = Common.data.arena.seamX;
    return hazard.side === "west" ? at.getX() < seam : at.getX() > seam;
  }

  dodge(now) {
    for (const hazard of this.fight.hazards) {
      if (!this.inHazard(hazard)) continue;
      if (!this.seen.has(hazard)) {
        this.seen.set(hazard, now);
        // Some never see it coming.
        if (Math.random() < FUMBLE_CHANCE) hazard.fumbled = (hazard.fumbled ?? new Set()).add(this);
      }
      if (hazard.fumbled?.has(this) || now < this.seen.get(hazard) + this.reaction) continue;
      const to = this.safeTile(hazard);
      if (!to) continue;
      this.walk(to);
      this.plan = { tile: to, until: hazard.landAt + 1 };
      return true;
    }
    return false;
  }

  /** Out of `hazard`: two tiles along the shield row for a bomb, the seam for a flame wall. */
  safeTile(hazard) {
    const at = this.player.getLocation();
    const { room, seamX } = Common.data.arena;
    if (hazard.kind === "wall") return Common.tile([seamX, clampY(at.getY() + (this.index % 3) - 1, room)]);
    for (const dx of [2, -2, 3, -3]) {
      const x = Math.min(room.maxX, Math.max(room.minX, at.getX() + dx));
      const spot = Common.tile([x, at.getY()]);
      if (!this.fight.hazards.some((h) => this.inHazard(h, spot))) return spot;
    }
    return null;
  }

  /** Its place: behind the glyph, in its own slot; the seam while a flame wall is on that half. */
  slot() {
    const { fight } = this;
    const { arena } = Common.data;
    const { room, seamX, shieldRows } = arena;
    const middle = fight.glyphMiddle();
    const row = Math.floor((shieldRows.minY + shieldRows.maxY) / 2) + (this.index >= 3 ? 1 : 0);
    if (middle == null) {
      const start = arena.starts[(this.index + 1) % arena.starts.length];
      return Common.tile([start[0] + SLOT_OFFSETS[this.index % SLOT_OFFSETS.length] * 2, start[1]]);
    }
    const x = Math.min(room.maxX, Math.max(room.minX, middle + SLOT_OFFSETS[this.index % SLOT_OFFSETS.length]));
    const spot = Common.tile([x, row]);
    const wall = fight.hazards.find((h) => h.kind === "wall" && this.inHazard(h, spot));
    if (wall) return Common.tile([seamX, row + (this.index % 2)]);
    return spot;
  }

  /** True while it is walking to its slot (no attacking on the way). */
  position() {
    const to = this.slot();
    const at = this.player.getLocation();
    if (chebyshev(at, to) === 0) { this.walkingTo = null; return false; }
    // A tile out is fine while it fights; it catches up when the glyph has moved on further.
    if (chebyshev(at, to) <= 1 && this.player.getCombat().getTarget?.()) return false;
    this.walk(to);
    return true;
  }

  walk(to) {
    const key = `${to.getX()},${to.getY()}`;
    if (this.walkingTo === key && this.player.getMovementQueue().size() > 0) return;
    this.walkingTo = key;
    this.player.getCombat().reset();
    try { Common.core.PathFinder.calculateWalkRoute(this.player, to.getX(), to.getY()); } catch (_e) { /* next tick */ }
  }

  // -- fighting

  attack() {
    const target = Common.alive(this.job) ? this.job : this.fight.zuk;
    if (!Common.alive(target)) return;
    const combat = this.player.getCombat();
    if (combat.getTarget?.() !== target) combat.attack(target);
  }
}

/** Jobs for the tick, handed out across the team (the Theatre's per-tick team plan). */
function plan(fight, bots) {
  const free = bots.filter((b) => b.alive());
  for (const bot of free) bot.job = null;
  const take = (npc, prefer) => {
    if (!Common.alive(npc)) return;
    const order = [...free].sort((a, b) => (a.role === prefer ? 0 : 1) - (b.role === prefer ? 0 : 1)
      || chebyshev(a.player.getLocation(), npc.getLocation()) - chebyshev(b.player.getLocation(), npc.getLocation()));
    const bot = order[0];
    if (!bot) return;
    bot.job = npc;
    free.splice(free.indexOf(bot), 1);
  };
  for (const healer of fight.healers) if (!healer.__zukAngryAt) take(healer, "magic");
  for (const jad of fight.jads) take(jad, "ranged");
  const Npcs = Common.core.NpcIdentifiers;
  for (const id of [Npcs.JAL_ZEK_2, Npcs.JAL_XIL_2]) for (const npc of fight.set) if (npc.getId() === id) take(npc, "ranged");
}

// ------------------------------------------------------------------ the team

function process(fight) {
  const bots = fight.bots;
  if (!bots.length) return;
  const now = Common.cycle();
  if (fight.stage === "fighting") plan(fight, bots);
  for (const bot of bots) {
    try { bot.process(now); } catch (e) { console.error("[zuk] bot", bot.player?.getUsername?.(), e); }
  }
}

/** One or two of the bots say something from `lines`. */
function say(fight, lines, chance = 0.6) {
  if (!lines?.length) return;
  const live = fight.bots.filter((b) => b.alive()).sort(() => Math.random() - 0.5);
  live.slice(0, 2).forEach((bot, i) => {
    if (Math.random() > (i === 0 ? chance : chance / 2)) return;
    Common.later(1 + Common.randomInt(0, 2) + i * 2, () => { if (bot.player.isRegistered?.()) Kit.speak(bot.player, Common.pick(lines)); });
  });
}

function phaseTalk(fight, n) {
  say(fight, Common.data.botTalk?.phase?.[String(n)] ?? []);
}

function died(fight, player, cause) {
  const bot = fight.bots.find((b) => b.player === player);
  if (bot) bot.dead = true;
  const lines = Common.data.botTalk?.died ?? [];
  if (lines.length) Kit.speak(player, `${Common.pick(lines)} (${cause})`);
  Common.later(3, () => logout(player));
}

function leave(fight) {
  for (const bot of fight.bots) logout(bot.player);
}

function clampY(y, room) { return Math.min(room.maxY, Math.max(room.minY, y)); }

module.exports = { spawn, process, say, phaseTalk, died, leave, logout, isBot, BOT_ATTRIBUTE };
