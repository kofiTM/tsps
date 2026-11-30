"use strict";

/**
 * Server custom: the Theatre of Blood bots' gear, by role (docs/boss-bots.md: each boss keeps its own
 * gear; the bots, their memory and chat are shared from bossbots/). Not used by the raid itself.
 *
 * Wiki (Theatre of Blood/Strategies, "Equipment" and "Team roles"), best in slot by role:
 * - Roles: melee DPS (mdps), melee freezer / north freezer (mfrz), ranger (rdps), mage / south
 *   freezer (mage). 5-scale: 2 mages, 2 melee, 1 ranger. 4-scale: mage, melee freezer, ranger, melee.
 *   Trio: mage, ranger, melee (one freezer). Duo: mage and ranger.
 * - Orb order (who the Maiden targets at equal distance): duo Mage, Ranger; trio Mage, Ranger, Melee;
 *   4-scale Mage, Melee freeze, Ranger, Melee DPS; 5-scale Mage x2, Ranger, Melee x2 (TEAMS below).
 * - Spellbooks: melee Arceuus (thralls), ranger Lunar (Vengeance, Boost Potion Share), freezers
 *   Ancient Magicks (Ice Barrage; Blood Barrage).
 * - Everyone brings defence-draining specials for the Maiden and Bloat (Dragon warhammer, Bandos
 *   godsword), a Dragon dagger (p++) for Verzik's Nylocas Athanatos (it must be poisoned) and a salve
 *   amulet (ei) to drop after the Bloat. A freezer needs +140 effective magic attack for a sure freeze
 *   on the Maiden's Matomenos (void counts).
 *
 * The void bots (both freezers and the ranger) carry all three styles for the whole raid (kofi):
 * Tumeken's shadow for magic that isn't a freeze, and an elite void melee helm, the abyssal tentacle
 * and the avernic defender for melee - void counts the style of the helm worn. The melee DPS is the
 * team's tank from now on (kofi): it takes whatever the raid needs tanked.
 *
 * Inventories fill at most 27 of 28 slots, one kept free for a two-handed switch's off-hand. To fit
 * the three styles: the shadow replaces the freezers' Sanguinesti staff, the freezers (who spec the
 * Bandos godsword) leave the Dragon warhammer, the ranger (who specs the warhammer) leaves the
 * godsword, and the freezers' dragon arrows sit in the ammo slot (mage gear doesn't use it).
 */

/**
 * The ammunition in Dizana's quiver's second slot: diamond ascension bolts (e) for the crossbows, so the
 * worn ammo slot keeps dragon arrows for the Twisted bow. The quiver feeds them while its cape is worn.
 */
const QUIVER = ["DIAMOND_ASCENSION_BOLTS_E_", 2000];

/** Who plays which role, in orb order, by team size (Wiki). */
const TEAMS = {
  2: ["mage", "rdps"],
  3: ["mage", "rdps", "mdps"],
  4: ["mage", "mfrz", "rdps", "mdps"],
  5: ["mage", "mage", "rdps", "mdps", "mdps"],
};

/**
 * The off-style gear every void bot carries (kofi): magic (the shadow) and melee (helm, whip, defender, and
 * the Fire max cape - the King keeps his Infernal one).
 */
const THREE_STYLES = [["TUMEKENS_SHADOW", 1], ["VOID_MELEE_HELM", 1], ["ABYSSAL_TENTACLE", 1], ["AVERNIC_DEFENDER", 1], ["FIRE_MAX_CAPE", 1]];

/** One brew fewer, for the Fire max cape's slot (a freezer needs a slot free to swap its Kodai and ward for a bow). */
const lessBrew = (items) => items.map(([name, amount]) => [name, name === "SARADOMIN_BREW_4_" ? amount - 1 : amount]);

/** The tank's max mage switch (kofi): Ancestral, Tumeken's shadow, imbued god cape, occult. */
const TANK_MAGE = [["ANCESTRAL_HAT", 1], ["ANCESTRAL_ROBE_TOP", 1], ["ANCESTRAL_ROBE_BOTTOM", 1], ["TUMEKENS_SHADOW", 1],
  ["IMBUED_SARADOMIN_CAPE", 1], ["OCCULT_NECKLACE", 1]];

/** The tank's max range switch (kofi): Masori (f), Twisted bow, Dizana's max cape, Necklace of anguish. */
const TANK_RANGE = [["MASORI_MASK_F_", 1], ["MASORI_BODY_F_", 1], ["MASORI_CHAPS_F_", 1], ["TWISTED_BOW", 1],
  ["DIZANAS_MAX_CAPE", 1], ["NECKLACE_OF_ANGUISH", 1]];

/** The shared inventory without one item: each spec-er leaves the special it doesn't use. */
const without = (name) => SHARED_INVENTORY.filter(([other]) => other !== name);

/** What every role carries besides its own: specials, Verzik's poison dagger, the salve, supplies. */
const SHARED_INVENTORY = [
  ["DRAGON_WARHAMMER", 1], ["BANDOS_GODSWORD", 1], ["DRAGON_DAGGER_P_PLUS_PLUS_", 1], ["SALVE_AMULET_EI_", 1],
  ["RUNE_POUCH", 1], ["SARADOMIN_BREW_4_", 7], ["SUPER_RESTORE_4_", 6], ["EXTENDED_STAMINA_POTION_4_", 1],
];

const KITS = {
  /**
   * Melee DPS and the team's tank (kofi): the Scythe at the Maiden (her Defence is 200, brought down by
   * the specials), with a max mage and a max range set for the rest of the raid. Kept on for every
   * style (kofi): the Lightbearer (special energy back twice as fast), the Ferocious gloves, the Avernic
   * treads (max) and the Twisted bow's arrows in the ammo slot. No Dragon warhammer: it specs the Bandos
   * godsword and Dragon claws. The Amulet of blood fury (kofi): 1 melee hit in 5 heals 30% of its
   * damage. The Obligator (kofi) on Smash, 3 ticks, for the Nylocas' small crabs. It helps the north freezer stack its side (Ancients, the Kodai; no thralls, no Book of the dead).
   */
  mdps: {
    spellbook: "ANCIENT",
    prayer: "PIETY",
    boost: "DIVINE_SUPER_COMBAT_POTION",
    equipment: {
      HEAD_SLOT: "TORVA_FULL_HELM", BODY_SLOT: "TORVA_PLATEBODY", LEG_SLOT: "TORVA_PLATELEGS", CAPE_SLOT: "INFERNAL_MAX_CAPE_2",
      AMULET_SLOT: "AMULET_OF_BLOOD_FURY", WEAPON_SLOT: "SCYTHE_OF_VITUR", AMMUNITION_SLOT: ["DRAGON_ARROW", 500],
      HANDS_SLOT: "FEROCIOUS_GLOVES", FEET_SLOT: "AVERNIC_TREADS_MAX_", RING_SLOT: "LIGHTBEARER",
    },
    inventory: [
      ["BANDOS_GODSWORD", 1], ["DRAGON_CLAWS", 1], ["DRAGON_DAGGER_P_PLUS_PLUS_", 1], ["SALVE_AMULET_EI_", 1], ["KODAI_WAND", 1], ["RUNE_POUCH", 1],
      ...TANK_MAGE, ...TANK_RANGE,
      // The Obligator for the Nylocas' small crabs (kofi): its 3-tick Smash. One brew fewer for its slot
      // (every room's end restores the team).
      ["OBLIGATOR", 1],
      ["SARADOMIN_BREW_4_", 4], ["SUPER_RESTORE_4_", 4], ["DIVINE_SUPER_COMBAT_POTION_4_", 1],
    ],
  },
  /**
   * The north freezer (the Wiki's 4-scale "melee freezer" seat), in the mage's gear: Torva's negative
   * magic attack kept it under the +140 a sure freeze on the Matomenos needs, so crabs got through and
   * healed her (kofi). It ranges her between freezes, as both freezers do.
   */
  mfrz: {
    spellbook: "ANCIENT",
    prayer: "AUGURY",
    boost: "IMBUED_HEART",
    equipment: {
      HEAD_SLOT: "VOID_MAGE_HELM", BODY_SLOT: "ELITE_VOID_TOP", LEG_SLOT: "ELITE_VOID_ROBE", CAPE_SLOT: "IMBUED_SARADOMIN_CAPE",
      AMULET_SLOT: "OCCULT_NECKLACE", WEAPON_SLOT: "KODAI_WAND", SHIELD_SLOT: "ELIDINIS_WARD_F_",
      HANDS_SLOT: "VOID_KNIGHT_GLOVES", FEET_SLOT: "AVERNIC_TREADS_MAX_", RING_SLOT: "MAGUS_RING",
      AMMUNITION_SLOT: ["DRAGON_ARROW", 500],
    },
    // Their elite void ranged switch (helm and cape) and the crossbows, for crabs that aren't stacked;
    // the shadow and the melee switch for the rest of the raid.
    inventory: [...lessBrew(without("DRAGON_WARHAMMER")), ["IMBUED_HEART", 1], ["TWISTED_BOW", 1],
      ["VOID_RANGER_HELM", 1], ["DIZANAS_MAX_CAPE", 1], ["ASCENSION_CROSSBOWS", 1], ...THREE_STYLES],
  },
  /** Ranger: elite void with the Twisted bow (Wiki: best at the Maiden and Xarpus), chinchompas for clumps. */
  rdps: {
    spellbook: "ANCIENT",
    prayer: "RIGOUR",
    boost: "DIVINE_RANGING_POTION",
    equipment: {
      HEAD_SLOT: "VOID_RANGER_HELM", BODY_SLOT: "ELITE_VOID_TOP", LEG_SLOT: "ELITE_VOID_ROBE", CAPE_SLOT: "DIZANAS_MAX_CAPE",
      AMULET_SLOT: "NECKLACE_OF_RUPTURE", WEAPON_SLOT: "TWISTED_BOW", AMMUNITION_SLOT: ["DRAGON_ARROW", 2000],
      HANDS_SLOT: "VOID_KNIGHT_GLOVES", FEET_SLOT: "AVERNIC_TREADS_MAX_", RING_SLOT: "VENATOR_RING",
    },
    // Ascension crossbows for single targets (Wiki: 2-tick rapid), their bolts in Dizana's quiver (QUIVER).
    // The shadow needs the void mage helm to count as void magic; the Kodai barrages, helping the freezers
    // (kofi), with the imbued god cape and occult for a sure freeze (+140 magic attack with Augury and void,
    // Wiki: frozen even on a splash). One restore and two brews fewer for them, keeping a slot free for the
    // buckler off a two-handed bow.
    inventory: [...without("BANDOS_GODSWORD").map(([name, amount]) => [name, name === "SUPER_RESTORE_4_" ? amount - 1 : name === "SARADOMIN_BREW_4_" ? amount - 3 : amount]),
      ["KODAI_WAND", 1], ["IMBUED_SARADOMIN_CAPE", 1], ["OCCULT_NECKLACE", 1], ["ASCENSION_CROSSBOWS", 1], ["BLACK_CHINCHOMPA", 300], ["TWISTED_BUCKLER", 1],
      ["DIVINE_RANGING_POTION_4_", 1], ["VOID_MAGE_HELM", 1], ...THREE_STYLES],
  },
  /** Mage / south freezer: void mage with the Kodai and ward; the shadow for magic that isn't a freeze. */
  mage: {
    spellbook: "ANCIENT",
    prayer: "AUGURY",
    boost: "IMBUED_HEART",
    equipment: {
      HEAD_SLOT: "VOID_MAGE_HELM", BODY_SLOT: "ELITE_VOID_TOP", LEG_SLOT: "ELITE_VOID_ROBE", CAPE_SLOT: "IMBUED_SARADOMIN_CAPE",
      AMULET_SLOT: "OCCULT_NECKLACE", WEAPON_SLOT: "KODAI_WAND", SHIELD_SLOT: "ELIDINIS_WARD_F_",
      HANDS_SLOT: "VOID_KNIGHT_GLOVES", FEET_SLOT: "AVERNIC_TREADS_MAX_", RING_SLOT: "MAGUS_RING",
      AMMUNITION_SLOT: ["DRAGON_ARROW", 500],
    },
    // Their elite void ranged switch (helm and cape) and the crossbows, for crabs that aren't stacked;
    // the shadow and the melee switch for the rest of the raid.
    inventory: [...lessBrew(without("DRAGON_WARHAMMER")), ["IMBUED_HEART", 1], ["TWISTED_BOW", 1],
      ["VOID_RANGER_HELM", 1], ["DIZANAS_MAX_CAPE", 1], ["ASCENSION_CROSSBOWS", 1], ...THREE_STYLES],
  },
};

/** Every item name a kit uses, for checking them against the item list. */
function itemNames() {
  const names = new Set();
  for (const kit of Object.values(KITS)) {
    for (const value of Object.values(kit.equipment)) names.add(Array.isArray(value) ? value[0] : value);
    for (const [name] of kit.inventory) names.add(name);
    for (const name of kit.switch ?? []) names.add(name);
    names.add(QUIVER[0]);
    if (kit.boost && kit.boost !== "IMBUED_HEART") names.add(`${kit.boost}_4_`);
  }
  return [...names];
}

module.exports = { TEAMS, KITS, SHARED_INVENTORY, QUIVER, itemNames };
