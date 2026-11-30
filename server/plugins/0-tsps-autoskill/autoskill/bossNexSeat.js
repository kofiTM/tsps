"use strict";
// Server custom (kofi, 2026-11-28 00:52: "just enter and kill the boss as the boss bots do and wait until out of brews
// and tele home and stop the auto boss"): a player's seat in a Nex fight, for Auto-bossing (bossNex.js).
//
// The seat IS one of the Nex bots' teammates (bosses/nex/Bots.Nex NexBot), so the fight is theirs line for line: the
// protection prayer by phase and Protect from Melee when she swings at them, the called mage first, the reavers in a
// Blood Siphon, out of the dash's aisle, off a smash's shadow, out of Containment, away when marked for a sacrifice, out
// of Wrath, the 5-tick stall and the walk that takes her back to the middle. What is a bot's alone is changed here for
// a person:
//   - their own gear, as worn: no gear switches, no special attacks, no thralls (a bot's are its kit's, by item name);
//   - their own supplies, found by name: Saradomin brews when hurt (the lowest dose first), super restores (a prayer
//     potion for prayer alone), their combat potion again when the boost has gone, their antipoison when poisoned;
//   - the best offensive prayer they can use, and no prayer asked for that they can't;
//   - no chat, no cheering, no bank trips: between kills they pick up their drops and wait where she rises. With the
//     pack full an empty vial is dropped for the room; with none, and only for one of her uniques (or a drop worth a
//     million), the potion with the fewest doses left is, and the player is told;
//   - no slips: a bot reacts a tick or three late and misses one dodge in twenty on purpose, a seat never.
// It is never one of the team's bots (team.bots): the team would refill around it, speak through it and log it out.
// bossNex.js ticks it, and ends the run when the brews are gone.
//
// Nothing of Bots.Nex is changed. Its methods are replaced by name, so `missing` says which are gone after a change
// there, and Auto-bossing then refuses to fight rather than run a bot's kit code on a person.

// Bots.Nex's own numbers, which it doesn't export: a sacrifice is run from to this far, eaten at this share in the ice
// phase, two brews before a restore. A sip every third tick: the game's own wait between drinks (a bot asks every
// other tick and is turned down without a word).
const SACRIFICE_DISTANCE = 9;
const ICE_EAT_AT = 0.8;
const BREWS_BEFORE_RESTORE = 2;
const CONSUME_EVERY_TICKS = 3;
// A person's: a brew under this share of their hitpoints (a bot rolls 0.45 to 0.62), whatever else is going on under
// this; prayer restored under this many points.
const EAT_AT = 0.6;
const PANIC_AT = 0.3;
const PRAYER_AT = 25;
// A combat potion again once its boost has gone: straight after a restore, otherwise (brews taking the stats down with
// no restore to follow) no sooner than this long after the last (ticks).
const REPOT_TICKS = 100;
// Drops: looked for this long after a kill, a Take given this long, tried this often.
const LOOT_TICKS = 60;
const TAKE_TICKS = 5;
const TAKE_TRIES = 3;
const LOOT_TILES = 4;
// A drop worth leaving a potion on the floor for when the pack is full: one of her uniques, or anything worth this much.
const RARE_DROP = /torva|zaryte|nihil horn|ancient hilt|nexling/i;
const RARE_WORTH = 1000000;
const ROOM_MADE_A_KILL = 3;
// The bots fight her shadow phase from nine or ten tiles (Bots.Nex RANGED_BAND.shadow), a Twisted bow's reach.
const SHADOW_DISTANCE = 9;
// The bots' ruby bolt special (Bots.Nex ZCB_SPEC_*, SWAP_BACK_TICKS, SPEC_LAND_TICKS): with this much special energy,
// while she has this many hitpoints, the crossbow kept on this long for the shot, no sip this long after it.
const ZCB_SPEC_ENERGY = 75;
const ZCB_SPEC_MIN_HITPOINTS = 600;
const SWAP_BACK_TICKS = 6;
const SPEC_LAND_TICKS = 3;
const CROSSBOW = /^zaryte crossbow$/i;
const RUBY_BOLTS = /^ruby (dragon )?bolts \(e\)$/i;
const BUCKLER = /^twisted buckler$/i;
const QUIVER = /dizana/i;
const QUIVER_ATTRIBUTE = "dizanas-quiver";
const SIDES = { west: [-1, 1], east: [3, 1], south: [1, -1], north: [1, 3] };
// Its place among the team: the bots hold slots 0 and 1 of each role and indexes 0 to 3.
const SEAT_SLOT = 2;
const SEAT_INDEX = 4;

const BREW = /^saradomin brew\((\d)\)$/i;
const EMPTY_VIAL = /^(empty )?vial$/i;
const RESTORE = /^(super restore|sanfew serum)\((\d)\)$/i;
const PRAYER_POTION = /^prayer potion\((\d)\)$/i;
const ANTIPOISON = /^(anti-venom\+?|antidote\+{1,2}|superantipoison|antipoison|sanfew serum)\((\d)\)$/i;
const BOOSTS = {
  melee: /^(divine )?super combat potion\((\d)\)$/i,
  ranged: /^(divine )?(ranging|bastion) potion\((\d)\)$/i,
  magic: /^(divine )?(magic|battlemage) potion\((\d)\)$/i,
};
const OFFENSIVE = {
  melee: ["PIETY", "CHIVALRY", "ULTIMATE_STRENGTH"],
  ranged: ["RIGOUR", "EAGLE_EYE", "HAWK_EYE"],
  magic: ["AUGURY", "MYSTIC_MIGHT", "MYSTIC_LORE"],
};
/** Every NexBot method the seat replaces or leans on: one missing means Bots.Nex has changed under it. */
const NEEDED = [
  "process", "newFight", "idle", "station", "goToStation", "readCues", "react", "setPlan", "followPlan", "walk", "walkable",
  "nearestTile", "awayFrom", "keepAway", "sideOf", "ownSide", "target", "fight", "position", "takeTheHit", "antipoison",
  "iceCheck", "isRescuer", "canBreakIce", "breakIce", "protection", "setPrayers", "outOfFood", "consume", "picksStyle",
  "picksWeapon", "weaponChoice", "switchStyle", "thrall", "surge", "special", "defenderOn", "swapping", "pushToMiddle",
  "stall", "stallResult", "inPrison", "staysClose", "specInFlight", "crowded", "others", "rangedSpot",
];

/** The names in NEEDED that `NexBot` no longer has. */
function missing(NexBot) {
  return NEEDED.filter((name) => typeof NexBot?.prototype?.[name] !== "function");
}

/** "melee", "ranged" or "magic": what the player fights with, by their weapon and spell. */
function attackStyleOf(core, player) {
  try {
    const type = core.CombatFactory.getMethod(player)?.type?.();
    if (type === core.CombatType.RANGED) return "ranged";
    if (type === core.CombatType.MAGIC) return "magic";
  } catch {
    // Unknown: as a melee fighter.
  }
  return "melee";
}

/**
 * The seat's class. `NexBot`: Bots.Nex's. `core`: the plugin's. `data`: bosses/data/nex.json. `note(text)`: a line in
 * the Nex bots' log. `hooks` (given to each seat): `groundItems()` the ground item manager, `take(player, groundItem)`
 * a Take and `drop(player, slot, itemId)` a Drop, each sent as the player's own click, `tell(player, text)` a game message.
 */
function createSeatClass({ NexBot, core, data, note = () => {} }) {
  const chebyshev = (a, b) => Math.max(Math.abs(a.getX() - b.getX()), Math.abs(a.getY() - b.getY()));
  const nameOf = (id) => (id > 0 ? String(core.ItemDefinition.forId(id)?.getName?.() ?? "") : "");

  return class PlayerSeat extends NexBot {
    constructor(team, player, hooks = {}) {
      const attackStyle = attackStyleOf(core, player);
      // Where it stands is a bot's role: beside her with a melee weapon, at range with anything else.
      super(team, player, attackStyle === "melee" ? "melee" : "ranged", SEAT_SLOT, SEAT_INDEX);
      this.hooks = hooks;
      this.seat = true;
      this.attackStyle = attackStyle;
      // Never a duo's "melee seat played on range", which is a bot's kit.
      this.rangedOnly = false;
      this.style = this.role;
      this.scammer = false;
      this.entered = true;
      this.reaction = 0;
      this.eatAt = EAT_AT;
      this.prayerAt = PRAYER_AT;
      this.moveAfter = 0;
      this.kills = 0;
      this.loot = null;
      this.offensive = undefined;
    }

    think(text) {
      note(`  ${this.player.getUsername()} (auto-bossing, ${this.attackStyle}): ${text}`);
    }

    // -------------------------------------------------------------- each kill

    /** A bot greets a new fight in chat; a seat only starts its counts over. */
    newFight(fight) {
      super.newFight(null);
      this.lastFight = fight;
      this.offensive = undefined;
      const style = attackStyleOf(core, this.player);
      if (style !== this.attackStyle) {
        // A weapon changed between kills: fought, and stood, as that one is.
        this.attackStyle = style;
        this.role = style === "melee" ? "melee" : "ranged";
        this.style = this.role;
        this.stationTile = null;
        this.spot = null;
      }
    }

    /** Between kills: prayers off, poison seen to, the drops picked up, then to where she rises. No bank trip. */
    idle() {
      const { player } = this;
      const combat = player.getCombat();
      if (combat.getTarget?.()) combat.reset();
      core.PrayerHandler.deactivatePrayers(player);
      if (this.swap) this.swapBack();
      this.antipoison();
      if (this.lootStep()) return;
      this.goToStation();
    }

    /**
     * Where it waits for her, by her spawn tile: the bots take her west and east sides and the south and north at
     * range, so a melee seat takes her south side and a seat at range the west.
     */
    station() {
      if (this.stationTile) return this.stationTile;
      const [x, y, z] = data.chamber.nexTile;
      const [dx, dy] = this.role === "melee" ? [1, -1] : [-6, 1];
      const wanted = this.instance.tile([x + dx, y + dy, z]);
      this.stationTile = this.walkable(wanted) ? wanted : this.nearestTile(wanted, () => true, 3) ?? wanted;
      return this.stationTile;
    }

    // -------------------------------------------------------------- what it sees

    /** Every special seen and acted on at once: no late reactions, and no fumbles. */
    readCues(fight) {
      for (const cue of fight.cues) {
        if (cue.seq <= this.seenCues) continue;
        this.seenCues = cue.seq;
        if (fight.tick - cue.tick > 8) continue;
        this.react(fight, cue);
      }
    }

    react(fight, cue) {
      const { player } = this;
      // A bot's calls in chat and its bank trip after the kill: none of a seat's business.
      if (cue.name === "siphon" || cue.name === "prison") return;
      if (cue.name === "wrath") {
        this.kills++;
        return;
      }
      if (cue.name === "sacrifice" && cue.marked === player) {
        // Walking her home it takes the sacrifice, as a bot does (the walk matters more).
        if (this.pushing) return;
        const tile = this.awayFrom(fight, SACRIFICE_DISTANCE);
        if (tile) this.setPlan(tile, cue.tick + data.specials.sacrifice.resolveTicks + 2, { run: true });
        this.think("marked for a blood sacrifice - running clear");
        return;
      }
      super.react(fight, cue);
    }

    // -------------------------------------------------------------- a person's body, not a bot's kit

    /** The sides of her no bot of this team keeps to (NexBot.ownSide, asked of each bot for the middle of each side). */
    freeSides(fight) {
      const base = fight.boss.getLocation();
      const bots = this.team?.bots ?? [];
      return Object.keys(SIDES).filter((side) => {
        const tile = base.transform(SIDES[side][0], SIDES[side][1]);
        return !bots.some((bot) => {
          try {
            return bot !== this && bot.ownSide(fight, tile) === true;
          } catch {
            return false;
          }
        });
      });
    }

    /** A tile beside her with nobody on it or next to it. */
    clearOf(fight, tile) {
      return this.sideOf(fight, tile) != null && !this.crowded(tile, 1);
    }

    /**
     * The seat's own sides, as each bot has its two: an ice prison shuts in everyone on its tile, so no two may ever
     * pick the same one. Beside one bot the seat has the two sides that bot leaves. Beside two or four every side is
     * a bot's, so there it takes any side tile with nobody on it or next to it, and only with none like that a side
     * tile next to someone (never one with someone on it: NexBot.position sees to that).
     */
    ownSide(fight, tile) {
      const side = this.sideOf(fight, tile);
      if (side == null) return false;
      if (this.sidesAt !== this.tick) {
        this.sidesAt = this.tick;
        this.sidesFree = this.freeSides(fight);
        const base = fight.boss.getLocation();
        this.sidesClear = false;
        for (let x = -1; x <= 3 && !this.sidesClear; x++) {
          for (let y = -1; y <= 3 && !this.sidesClear; y++) {
            const each = base.transform(x, y);
            const eachSide = this.sideOf(fight, each);
            if (eachSide == null || !this.walkable(each)) continue;
            if (this.sidesFree.length && !this.sidesFree.includes(eachSide)) continue;
            if (!this.crowded(each, 1)) this.sidesClear = true;
          }
        }
      }
      if (this.sidesFree.length && !this.sidesFree.includes(side)) return false;
      return this.sidesClear ? !this.crowded(tile, 1) : true;
    }

    /** At range, the side of her no bot of the team has (theirs go by their place in the team; NexBot.rangedSpot). */
    rangedSpot(fight, band, nearGlacies, tooClose) {
      const used = new Set((this.team?.bots ?? []).map((bot) => bot.index % 4));
      const mine = [2, 3, 1, 0].find((index) => !used.has(index));
      if (mine != null) this.index = mine;
      return super.rangedSpot(fight, band, nearGlacies, tooClose);
    }

    /** How far what the player fights with reaches, in tiles. */
    reach() {
      try {
        return Number(core.CombatFactory.getMethod(this.player)?.attackDistance?.(this.player)) || 1;
      } catch {
        return 1;
      }
    }

    /**
     * A bot's place, but for the shadow phase with a weapon that can't reach from where the bots stand: it is fought
     * from the weapon's own reach. Sent out to nine tiles, each attack would only walk them back in.
     */
    position(fight) {
      if (this.role === "ranged" && fight.phase().key === "shadow" && !this.staysClose(fight) && this.reach() < SHADOW_DISTANCE) return false;
      return super.position(fight);
    }

    /** No waiting to be hit before walking her home. */
    takeTheHit() {
      return false;
    }

    // The ranged switch, the weapon picks, the specials, the thrall and the ice-breaking fang are a bot's kit.
    iceCheck() {
      this.icePending = null;
    }

    switchStyle() {
      return false;
    }

    picksStyle() {
      return false;
    }

    picksWeapon() {
      return false;
    }

    weaponChoice() {
      return false;
    }

    defenderOn() {}

    surge() {}

    thrall() {}

    // -------------------------------------------------------------- the ruby bolt special

    worn(slotName) {
      return this.player.getEquipment().getItems()[core.Equipment[slotName]]?.getId?.() ?? -1;
    }

    /** Puts on what the pack holds in `slot`, as the player's own click on it would. */
    wear(slot) {
      const item = this.player.getInventory().getItems()[slot];
      if (!(item?.getId?.() > 0)) return false;
      core.EquipPacketListener.equip(this.player, item.getId(), slot, core.Inventory.INTERFACE_ID);
      return true;
    }

    /** The pack's slot of an item by its id, or -1. */
    slotOfId(id) {
      return this.player.getInventory().getItems().findIndex((item) => item?.getId?.() === id && item.getAmount?.() > 0);
    }

    /** Whether a Zaryte crossbow is theirs to fire and it would fire ruby bolts (e): worn, in the pack, or from a worn quiver. */
    rubyReady() {
      const { player } = this;
      if (!CROSSBOW.test(nameOf(this.worn("WEAPON_SLOT"))) && this.slotNamed(CROSSBOW) < 0) return false;
      const ammo = nameOf(this.worn("AMMUNITION_SLOT"));
      if (RUBY_BOLTS.test(ammo) || this.slotNamed(RUBY_BOLTS) >= 0) return true;
      // The quiver's, fired when the worn ammunition isn't a crossbow's (DizanasQuiver: the ammo slot first).
      const quiver = player.getAttribute?.(QUIVER_ATTRIBUTE);
      return Number(quiver?.amount) > 0 && RUBY_BOLTS.test(nameOf(Number(quiver?.id))) && QUIVER.test(nameOf(this.worn("CAPE_SLOT"))) && !/bolts?/i.test(ammo);
    }

    /**
     * The bots' ruby bolt special (NexBot.special, the rangers' rule), with the player's own crossbow: on Nex, with
     * 75% special energy, while she has 600 hitpoints or more, not during a siphon, not while hurt. No dice thrown.
     */
    special(fight) {
      const { player } = this;
      if (this.swap || this.tick < (this.specLandsAt ?? 0)) return;
      const target = player.getCombat().getTarget?.();
      if (!target || target !== fight.boss || fight.stage !== "fighting" || player.isSpecialActivated()) return;
      if (player.getSpecialPercentage() < ZCB_SPEC_ENERGY || fight.boss.getHitpoints() < ZCB_SPEC_MIN_HITPOINTS || fight.tick < fight.siphonUntil) return;
      if (player.getHitpoints() < player.getSkillManager().getMaxLevel(core.Skill.HITPOINTS) * 0.55) return;
      if (this.pushing || this.plan || !this.rubyReady()) return;
      this.startSwap(fight);
    }

    /** The crossbow, its ruby bolts and a Twisted buckler on from the pack, the special armed, the shot at her (NexBot.startSwap). */
    startSwap(fight, target = fight.boss) {
      const { player } = this;
      // What they wore, for the way back.
      const back = ["WEAPON_SLOT", "SHIELD_SLOT", "AMMUNITION_SLOT"].map((slot) => this.worn(slot)).filter((id) => id > 0);
      if (!CROSSBOW.test(nameOf(this.worn("WEAPON_SLOT"))) && !this.wear(this.slotNamed(CROSSBOW))) return;
      if (!RUBY_BOLTS.test(nameOf(this.worn("AMMUNITION_SLOT"))) && this.slotNamed(RUBY_BOLTS) >= 0) this.wear(this.slotNamed(RUBY_BOLTS));
      if (!(this.worn("SHIELD_SLOT") > 0) && this.slotNamed(BUCKLER) >= 0) this.wear(this.slotNamed(BUCKLER));
      if (!CROSSBOW.test(nameOf(this.worn("WEAPON_SLOT")))) return;
      if (!player.isSpecialActivated()) core.CombatSpecial.activate(player);
      player.getCombat().attack(target);
      this.swap = { until: this.tick + SWAP_BACK_TICKS, back, target };
      this.think(`Nex at ${target.getHitpoints()} hp - the Zaryte crossbow for a ruby bolt special`);
    }

    /** Back to what they wore once the special is spent, or never went (NexBot.swapping). True while the shot is still to go. */
    swapping(fight) {
      const swap = this.swap;
      if (!swap) return false;
      const { player } = this;
      const live = swap.target?.isRegistered?.() !== false && swap.target?.getHitpoints?.() > 0;
      if (fight && player.isSpecialActivated() && this.tick < swap.until && fight.tick >= fight.siphonUntil && live) {
        const combat = player.getCombat();
        if (combat.getTarget?.() !== swap.target) combat.attack(swap.target);
        return true;
      }
      this.swapBack();
      return false;
    }

    swapBack() {
      const swap = this.swap;
      if (!swap) return;
      const { player } = this;
      if (player.isSpecialActivated()) core.CombatSpecial.activate(player);
      const wornNow = () => ["WEAPON_SLOT", "SHIELD_SLOT", "AMMUNITION_SLOT"].map((slot) => this.worn(slot));
      for (const id of swap.back) {
        if (wornNow().includes(id)) continue;
        const slot = this.slotOfId(id);
        if (slot >= 0) this.wear(slot);
      }
      this.swap = null;
      this.specLandsAt = this.tick + SPEC_LAND_TICKS;
      player.getCombat().clearInteraction?.();
    }

    isRescuer() {
      return false;
    }

    canBreakIce() {
      return false;
    }

    breakIce() {
      return false;
    }

    /** Out of brews is the end of the run (bossNex.js), not a prayer to switch to. */
    outOfFood() {
      return false;
    }

    // -------------------------------------------------------------- prayers

    /** Whether the player may turn this prayer on, asked without a word to them. */
    canPray(prayerId) {
      const prayer = core.PrayerData?.prayerData?.get?.(prayerId);
      if (!prayer || typeof core.PrayerHandler.canUse !== "function") return true;
      try {
        return core.PrayerHandler.canUse(this.player, prayer, false) === true;
      } catch {
        return false;
      }
    }

    /** The best offensive prayer they can use for what they fight with, or null. */
    offensivePrayer() {
      if (this.offensive !== undefined) return this.offensive;
      const { PrayerHandler } = core;
      const names = [...(OFFENSIVE[this.attackStyle] ?? [])];
      if (this.attackStyle === "melee" && PrayerHandler.zealReplacesPiety?.(this.player) === true) names.unshift("ZEAL");
      this.offensive = names.map((name) => PrayerHandler[name]).find((id) => Number.isInteger(id) && this.canPray(id)) ?? null;
      return this.offensive;
    }

    /** A bot's, with the player's own offensive prayer, no pause before a switch, and nothing they can't pray. */
    setPrayers(fight, style) {
      const { player } = this;
      const { PrayerHandler } = core;
      if (this.tick < this.nextPrayer) return;
      if (player.getSkillManager().getCurrentLevel(core.Skill.PRAYER) <= 0) return;
      const want = style === "melee" ? PrayerHandler.PROTECT_FROM_MELEE
        : style === "ranged" ? PrayerHandler.PROTECT_FROM_MISSILES
          : style === "magic" ? PrayerHandler.PROTECT_FROM_MAGIC : null;
      const offensive = this.offensivePrayer();
      if (style && offensive != null && !PrayerHandler.isActivated(player, offensive)) PrayerHandler.activatePrayerPrayerId(player, offensive);
      if (want == null) {
        for (const prayer of PrayerHandler.PROTECTION_PRAYERS) if (PrayerHandler.isActivated(player, prayer)) PrayerHandler.deactivatePrayer(player, prayer);
        return;
      }
      if (PrayerHandler.isActivated(player, want)) return;
      if (!player.getCombat().getPrayerBlockTimer().finished() || !this.canPray(want)) return;
      PrayerHandler.activatePrayerPrayerId(player, want);
      this.nextPrayer = this.tick + 1;
    }

    // -------------------------------------------------------------- supplies

    /** The inventory slot of a potion by name (`test`), the lowest dose first so vials empty and make room. -1 with none. */
    slotNamed(test) {
      const items = this.player.getInventory().getItems();
      let best = -1;
      let bestDose = Infinity;
      for (let slot = 0; slot < items.length; slot++) {
        const id = items[slot]?.getId?.();
        if (!(id > 0) || !(items[slot].getAmount?.() > 0)) continue;
        if (core.ItemDefinition.forId(id)?.isNoted?.() === true) continue;
        const match = test.exec(nameOf(id));
        if (!match) continue;
        const dose = Number(match[match.length - 1]) || 4;
        if (dose < bestDose) {
          best = slot;
          bestDose = dose;
        }
      }
      return best;
    }

    /** The game's own wait after a drink: a sip inside it is turned down without a word. */
    sipHeld() {
      const key = core.TimerKey?.POTION;
      return key != null && this.player.getTimers?.()?.has?.(key) === true;
    }

    /** A sip, as the player's own click on it would be. True only when it was drunk (the dose is gone from its slot). */
    useNamed(test) {
      const slot = this.slotNamed(test);
      if (slot < 0 || this.sipHeld()) return false;
      const id = this.player.getInventory().getItems()[slot].getId();
      core.ItemActionPacketListener.handleAction(this.player, core.Inventory.INTERFACE_ID, id, slot, 1);
      if (this.player.getInventory().getItems()[slot]?.getId?.() === id) return false;
      this.nextConsume = this.tick + CONSUME_EVERY_TICKS;
      return true;
    }

    /** Whether a Saradomin brew is left. */
    hasBrews() {
      return this.slotNamed(BREW) >= 0;
    }

    /** The skills what they fight with rides on. */
    offenceSkills() {
      const { Skill } = core;
      return this.attackStyle === "ranged" ? [Skill.RANGED] : this.attackStyle === "magic" ? [Skill.MAGIC] : [Skill.ATTACK, Skill.STRENGTH];
    }

    antipoison() {
      const { player } = this;
      if (!player.isPoisoned?.() && !player.isVenomed?.()) return false;
      if (this.tick < (this.nextConsume ?? 0) || this.specInFlight() || this.sipHeld()) return false;
      if (!this.useNamed(ANTIPOISON)) return false;
      this.think("poisoned - a sip of antipoison");
      return true;
    }

    /**
     * A bot's upkeep, with the player's own potions: a brew when hurt, a restore after two brews or when prayer or the
     * attack stats are down, the combat potion again once its boost has gone.
     */
    consume(fight) {
      const { player } = this;
      const { Skill } = core;
      const skills = player.getSkillManager();
      const offence = this.offenceSkills();
      // A boost still on is a fresh one: the pot-up as she spawns (NexBot.process) waits until it has gone.
      if (offence.some((skill) => skills.getCurrentLevel(skill) > skills.getMaxLevel(skill))) this.boostedAt = this.tick;
      const hp = player.getHitpoints();
      const maxHp = skills.getMaxLevel(Skill.HITPOINTS);
      const panic = hp < maxHp * PANIC_AT;
      if (this.tick < this.nextConsume && !panic) return;
      // Nothing can be drunk inside the game's wait, and nothing is with a special in the air but a brew in real
      // danger (a sip after the shot loses the ruby bolts' sure hit: Bots.Nex).
      if (this.sipHeld() || (!panic && this.specInFlight())) return;
      const eatAt = fight?.phase?.()?.key === "ice" ? Math.max(this.eatAt, ICE_EAT_AT) : this.eatAt;
      if (hp < maxHp * eatAt || panic) {
        if (this.useNamed(BREW)) {
          this.brewsSinceRestore++;
          this.think(`${panic ? "LOW " : ""}hp ${hp}/${maxHp} - a sip of brew`);
          return;
        }
      }
      const drained = offence.some((skill) => skills.getCurrentLevel(skill) < skills.getMaxLevel(skill) - 6);
      const prayerLow = skills.getCurrentLevel(Skill.PRAYER) < this.prayerAt;
      if (prayerLow || this.brewsSinceRestore >= BREWS_BEFORE_RESTORE || drained) {
        if (this.useNamed(RESTORE) || (prayerLow && this.useNamed(PRAYER_POTION))) {
          this.think(`prayer ${skills.getCurrentLevel(Skill.PRAYER)}${drained ? ", stats drained" : ""} - a sip of restore`);
          // A restore puts the stats back to their own level at most: the boost is the next sip, once they are there.
          this.repot = true;
          this.brewsSinceRestore = 0;
          return;
        }
      }
      const flat = offence.every((skill) => skills.getCurrentLevel(skill) <= skills.getMaxLevel(skill));
      const fighting = fight && !fight.stopped && fight.stage !== "ended";
      if (fighting && flat && (this.repot || this.tick - this.boostedAt > REPOT_TICKS)) {
        const boost = BOOSTS[this.attackStyle];
        if (boost && this.useNamed(boost)) {
          this.boostedAt = this.tick;
          this.repot = false;
          this.think("boost gone - potting up");
        } else if (!boost || this.slotNamed(boost) < 0) {
          // None to drink: not asked for again every tick.
          this.repot = false;
          this.boostedAt = this.tick;
        }
      }
    }

    // -------------------------------------------------------------- the drops

    /** A kill's drops are down for the player (bossNex.js, on "nex:loot"): picked up before the next kill. */
    lootDown(where) {
      this.loot = { where, at: this.tick, nextAt: 0, tries: new Map(), skipped: new Set(), left: new Set(), roomMade: 0 };
    }

    /** The potion to part with for a rare drop: the fewest doses left, a brew only when there is nothing else. -1 with none. */
    spareSlot() {
      for (const test of [ANTIPOISON, PRAYER_POTION, ...Object.values(BOOSTS), RESTORE, BREW]) {
        const slot = this.slotNamed(test);
        if (slot >= 0) return slot;
      }
      return -1;
    }

    /**
     * Their drops under where she fell, the most valuable first, each with a Take of the player's own. True while it
     * is at it. What the pack has no room for is left, and said.
     */
    lootStep() {
      const loot = this.loot;
      if (!loot) return false;
      const { player } = this;
      if (this.tick - loot.at > LOOT_TICKS) {
        this.loot = null;
        return false;
      }
      if (this.tick < loot.nextAt) return true;
      const manager = this.hooks.groundItems?.();
      // Theirs, by where she fell. Not what was dropped here to make room (it lies there as theirs too).
      const down = (manager?.ownedBy?.(player.getUsername()) ?? []).filter((each) => each && !each.isPendingRemoval?.()
        && each.getPosition().getZ() === player.getLocation().getZ() && chebyshev(each.getPosition(), loot.where) <= LOOT_TILES
        && manager.canInteract?.(player, each) !== false && !loot.skipped.has(each)
        && !loot.left.has(each.getItem().getId()) && !EMPTY_VIAL.test(nameOf(each.getItem().getId())));
      if (!down.length) {
        // The drops are down a tick or two after she falls.
        if (this.tick - loot.at < 4) return true;
        this.loot = null;
        return false;
      }
      const worth = (each) => {
        const item = each.getItem();
        return (Number(core.ItemDefinition.forId(item.getId())?.getGrandExchangeValue?.()) || 1) * Math.max(1, item.getAmount());
      };
      const fits = down.filter((each) => (manager.inventoryCapacity?.(player, each.getItem()) ?? 1) > 0);
      if (!fits.length) {
        const items = player.getInventory().getItems();
        // An empty vial is dropped to make the room, one a tick, as a player would.
        const vial = this.slotNamed(EMPTY_VIAL);
        if (vial >= 0 && this.hooks.drop) {
          this.hooks.drop(player, vial, items[vial].getId());
          loot.nextAt = this.tick + 1;
          return true;
        }
        // No vial: one of her uniques is not left lying there for want of a slot. A potion goes, and they are told.
        const rare = down.find((each) => RARE_DROP.test(nameOf(each.getItem().getId())) || worth(each) >= RARE_WORTH);
        const spare = rare && loot.roomMade < ROOM_MADE_A_KILL ? this.spareSlot() : -1;
        if (spare >= 0 && this.hooks.drop) {
          const id = items[spare].getId();
          loot.roomMade++;
          loot.left.add(id);
          this.hooks.tell?.(player, `Auto-bossing: your pack is full, so you drop your ${nameOf(id)} to make room for the ${nameOf(rare.getItem().getId())}.`);
          this.think(`pack full - dropping ${nameOf(id)} for ${nameOf(rare.getItem().getId())}`);
          this.hooks.drop(player, spare, id);
          loot.nextAt = this.tick + 1;
          return true;
        }
        this.hooks.tell?.(player, `Auto-bossing: your pack is full, so ${down.length === 1 ? "a drop is" : `${down.length} drops are`} left on the floor.`);
        this.loot = null;
        return false;
      }
      const pick = fits.sort((a, b) => worth(b) - worth(a))[0];
      const tries = (loot.tries.get(pick) ?? 0) + 1;
      loot.tries.set(pick, tries);
      if (tries > TAKE_TRIES) {
        loot.skipped.add(pick);
        return true;
      }
      if (tries === 1) this.think(`picking up ${nameOf(pick.getItem().getId())}`);
      this.hooks.take?.(player, pick);
      loot.nextAt = this.tick + Math.max(2, Math.min(TAKE_TICKS + chebyshev(player.getLocation(), pick.getPosition()), 14));
      return true;
    }
  };
}

module.exports = { createSeatClass, missing, attackStyleOf, NEEDED, BREW };
