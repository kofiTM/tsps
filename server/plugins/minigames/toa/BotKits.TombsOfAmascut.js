"use strict";

/**
 * Server custom: the Tombs of Amascut bots' gear, by role (kofi, 2026-11-06: a ToA kit of its own, best in slot,
 * instead of the Theatre's void). Not used by the raid itself; Bots.TombsOfAmascut.js puts it on them and
 * Gear.TombsOfAmascut.js switches it.
 *
 * Wiki (Tombs of Amascut/Strategies; Guide:Tombs of Amascut Max efficiency setups):
 * - Melee (Ba-Ba, Kephri, Akkha, the Wardens' core; most bosses are weakest to stab): Torva, Amulet of rancour,
 *   Infernal cape, Osmumten's fang with an Avernic defender, Ferocious gloves, Avernic treads (max), Ultor ring.
 * - Ranged (Zebak, Akkha, the Wardens): Masori (f), Necklace of rupture, Dizana's quiver, Twisted bow with dragon
 *   arrows, Zaryte vambraces, Venator ring. Black chinchompas for Kephri's swarms, the Zaryte crossbow (ruby
 *   dragon bolts (e)) spec for high-HP targets.
 * - Magic (Zebak with Tumeken's shadow, Akkha, the Wardens' P1): Ancestral, Occult necklace, Zamorak max cape,
 *   Tumeken's shadow, Tormented bracelet, Magus ring.
 * - A full three-way switch on every bot (kofi: "they're gonna need it"): each style's whole set (SETS); the
 *   Lightbearer (more specials, kofi), the Avernic treads (max) and the dragon arrows stay on for all three. The Bandos godsword, Arceuus for
 *   thralls and Death Charge (Book of the dead, Divine rune pouch), Sanfew serums and Saradomin brews from the bank;
 *   the raid's own supplies (Nectar, Tears of Elidinis, Ambrosia, salts) come from its chests. Their potions are
 *   topped up as they walk into each path (POTIONS; Bots.TombsOfAmascut restock).
 *
 * Inventories hold at most 26, keeping a slot for the Crondis water container and one free for a two-handed
 * switch's off-hand (the defender coming off for the bow or the shadow).
 */

/** The ammunition in Dizana's quiver's second slot: ruby dragon bolts (e) for the Zaryte crossbow, the worn ammo slot keeping dragon arrows. */
const QUIVER = ["RUBY_DRAGON_BOLTS_E_", 500];

/** Who plays which role by team size. Two melee in four: most ToA bosses are melee bosses (Wiki). */
const TEAMS = {
  2: ["mdps", "rdps"],
  3: ["mdps", "rdps", "mage"],
  4: ["mdps", "mdps", "rdps", "mage"],
  5: ["mdps", "mdps", "rdps", "rdps", "mage"],
  // A full party of 8 with its owner (kofi: the 7-bot option).
  // One of the two rangers on a maxed, charged Bow of faerdhinen (kofi 23:13).
  7: ["mdps", "mdps", "mdps", "rdps", "bowfa", "mage", "mage"],
};

/**
 * Each style's whole set: worn by its role, carried by the others (Gear.wearStyle puts one on). No ring switch
 * (kofi): everyone wears the Lightbearer the whole raid, for more specials (special energy back twice as fast).
 */
const SETS = {
  melee: ["TORVA_FULL_HELM", "TORVA_PLATEBODY", "TORVA_PLATELEGS", "AMULET_OF_RANCOUR", "INFERNAL_MAX_CAPE_2",
    "OSMUMTENS_FANG", "AVERNIC_DEFENDER", "FEROCIOUS_GLOVES"],
  range: ["MASORI_MASK_F_", "MASORI_BODY_F_", "MASORI_CHAPS_F_", "NECKLACE_OF_RUPTURE", "DIZANAS_MAX_CAPE",
    "TWISTED_BOW", "ZARYTE_VAMBRACES"],
  mage: ["ANCESTRAL_HAT", "ANCESTRAL_ROBE_TOP", "ANCESTRAL_ROBE_BOTTOM", "OCCULT_NECKLACE", "ZAMORAK_MAX_CAPE",
    "TUMEKENS_SHADOW", "TORMENTED_BRACELET"],
};
/** The style each role fights in by default. */
const ROLE_STYLE = { mdps: "melee", rdps: "range", bowfa: "range", mage: "mage", scyther: "melee" };

/**
 * A role's own set for a style where it isn't SETS' (kofi 23:13): the bowfa ranger's maxed crystal set - Crystal helm,
 * body and legs (charged: +30% accuracy, +15% damage with the bow, Wiki) and the Bow of faerdhinen (c), the version
 * that never runs out of charges (CrystalBow: "infinite"); Necklace of anguish, the blessed Dizana's quiver, Zaryte vambraces.
 */
const ROLE_SETS = {
  bowfa: {
    // Dizana's quiver, not the max cape (kofi 23:18): the blessed one, its bonus for good with no charges to spend.
    range: ["CRYSTAL_HELM", "CRYSTAL_BODY", "CRYSTAL_LEGS", "NECKLACE_OF_ANGUISH", "BLESSED_DIZANAS_QUIVER",
      "BOW_OF_FAERDHINEN_C_", "ZARYTE_VAMBRACES"],
  },
  /**
   * The Chambers' scyther (kofi 22:42): the King of TOB's set (the Theatre's mdps kit) - the Scythe of Vitur in Torva,
   * his max mage (Ancestral, the shadow) and max range (Masori, the Twisted bow) switches.
   */
  scyther: {
    melee: ["TORVA_FULL_HELM", "TORVA_PLATEBODY", "TORVA_PLATELEGS", "AMULET_OF_BLOOD_FURY", "INFERNAL_MAX_CAPE_2",
      "SCYTHE_OF_VITUR", "FEROCIOUS_GLOVES"],
    mage: ["ANCESTRAL_HAT", "ANCESTRAL_ROBE_TOP", "ANCESTRAL_ROBE_BOTTOM", "TUMEKENS_SHADOW", "IMBUED_SARADOMIN_CAPE", "OCCULT_NECKLACE"],
    range: ["MASORI_MASK_F_", "MASORI_BODY_F_", "MASORI_CHAPS_F_", "TWISTED_BOW", "DIZANAS_MAX_CAPE", "NECKLACE_OF_ANGUISH"],
  },
};

/** The set `role` wears for `style`. */
function setFor(role, style) {
  return ROLE_SETS[role]?.[style] ?? SETS[style];
}

/** Crystal armour charges (CrystalArmour.plugin: META key and its most, 20,000) - put on full. */
const CRYSTAL_CHARGES = ["crystal-armour", 20000];
const CRYSTAL_ARMOUR = new Set(["CRYSTAL_HELM", "CRYSTAL_BODY", "CRYSTAL_LEGS"]);

const carried = (style) => SETS[style].map((name) => [name, 1]);

/**
 * The potions topped up at each path (kofi), and how many of each a role brings. The extended stamina (kofi 22:16: so
 * they never run out of run - the spear runs need running, Crondis puzzle) is the strongest stamina in OSRS.
 */
const POTIONS = ["SANFEW_SERUM", "SARADOMIN_BREW", "EXTENDED_STAMINA_POTION"];
const STAMINA = ["EXTENDED_STAMINA_POTION_4_", 1];

const KITS = {
  /** Melee: the fang and Torva (Ba-Ba, Kephri, Akkha, the core); the ranged and magic sets to switch to. */
  mdps: {
    spellbook: "ARCEUUS",
    prayer: "PIETY",
    equipment: {
      HEAD_SLOT: "TORVA_FULL_HELM", BODY_SLOT: "TORVA_PLATEBODY", LEG_SLOT: "TORVA_PLATELEGS", CAPE_SLOT: "INFERNAL_MAX_CAPE_2",
      AMULET_SLOT: "AMULET_OF_RANCOUR", WEAPON_SLOT: "OSMUMTENS_FANG", SHIELD_SLOT: "AVERNIC_DEFENDER",
      HANDS_SLOT: "FEROCIOUS_GLOVES", FEET_SLOT: "AVERNIC_TREADS_MAX_", RING_SLOT: "LIGHTBEARER",
      AMMUNITION_SLOT: ["DRAGON_ARROW", 500],
    },
    inventory: [...carried("range"), ...carried("mage"),
      ["BANDOS_GODSWORD", 1], ["ZARYTE_CROSSBOW", 1], ["TOXIC_BLOWPIPE", 1], ["BOOK_OF_THE_DEAD", 1], ["DIVINE_RUNE_POUCH", 1],
      ["SANFEW_SERUM_4_", 3], ["SARADOMIN_BREW_4_", 3], STAMINA],
  },
  /** Ranged: the Twisted bow and Masori (Zebak, Akkha, the Wardens); black chinchompas for Kephri's swarms. */
  rdps: {
    spellbook: "ARCEUUS",
    prayer: "RIGOUR",
    equipment: {
      HEAD_SLOT: "MASORI_MASK_F_", BODY_SLOT: "MASORI_BODY_F_", LEG_SLOT: "MASORI_CHAPS_F_", CAPE_SLOT: "DIZANAS_MAX_CAPE",
      AMULET_SLOT: "NECKLACE_OF_RUPTURE", WEAPON_SLOT: "TWISTED_BOW", AMMUNITION_SLOT: ["DRAGON_ARROW", 2000],
      HANDS_SLOT: "ZARYTE_VAMBRACES", FEET_SLOT: "AVERNIC_TREADS_MAX_", RING_SLOT: "LIGHTBEARER",
    },
    inventory: [...carried("melee"), ...carried("mage"),
      ["BANDOS_GODSWORD", 1], ["ZARYTE_CROSSBOW", 1], ["TOXIC_BLOWPIPE", 1], ["BOOK_OF_THE_DEAD", 1], ["DIVINE_RUNE_POUCH", 1],
      ["BLACK_CHINCHOMPA", 300], ["SANFEW_SERUM_4_", 2], ["SARADOMIN_BREW_4_", 2], STAMINA],
  },
  /** The bowfa ranger: maxed crystal and the Bow of faerdhinen (c), charged (ROLE_SETS); chins for Kephri's swarms. */
  bowfa: {
    spellbook: "ARCEUUS",
    prayer: "RIGOUR",
    equipment: {
      HEAD_SLOT: "CRYSTAL_HELM", BODY_SLOT: "CRYSTAL_BODY", LEG_SLOT: "CRYSTAL_LEGS", CAPE_SLOT: "BLESSED_DIZANAS_QUIVER",
      AMULET_SLOT: "NECKLACE_OF_ANGUISH", WEAPON_SLOT: "BOW_OF_FAERDHINEN_C_", AMMUNITION_SLOT: ["DRAGON_ARROW", 500],
      HANDS_SLOT: "ZARYTE_VAMBRACES", FEET_SLOT: "AVERNIC_TREADS_MAX_", RING_SLOT: "LIGHTBEARER",
    },
    inventory: [...carried("melee"), ...carried("mage"),
      ["BANDOS_GODSWORD", 1], ["ZARYTE_CROSSBOW", 1], ["TOXIC_BLOWPIPE", 1], ["BOOK_OF_THE_DEAD", 1], ["DIVINE_RUNE_POUCH", 1],
      ["BLACK_CHINCHOMPA", 300], ["SANFEW_SERUM_4_", 2], ["SARADOMIN_BREW_4_", 2], STAMINA],
  },
  /** Magic: Tumeken's shadow and Ancestral (Zebak, Akkha, the Wardens' P1). */
  mage: {
    spellbook: "ARCEUUS",
    prayer: "AUGURY",
    equipment: {
      HEAD_SLOT: "ANCESTRAL_HAT", BODY_SLOT: "ANCESTRAL_ROBE_TOP", LEG_SLOT: "ANCESTRAL_ROBE_BOTTOM", CAPE_SLOT: "ZAMORAK_MAX_CAPE",
      AMULET_SLOT: "OCCULT_NECKLACE", WEAPON_SLOT: "TUMEKENS_SHADOW",
      HANDS_SLOT: "TORMENTED_BRACELET", FEET_SLOT: "AVERNIC_TREADS_MAX_", RING_SLOT: "LIGHTBEARER",
      AMMUNITION_SLOT: ["DRAGON_ARROW", 500],
    },
    inventory: [...carried("melee"), ...carried("range"),
      ["BANDOS_GODSWORD", 1], ["ZARYTE_CROSSBOW", 1], ["TOXIC_BLOWPIPE", 1], ["BOOK_OF_THE_DEAD", 1], ["DIVINE_RUNE_POUCH", 1],
      ["IMBUED_HEART", 1], ["SANFEW_SERUM_4_", 2], ["SARADOMIN_BREW_4_", 2], STAMINA],
  },
};

/** Every item name a kit uses, for checking them against the item list. */
function itemNames() {
  const names = new Set();
  for (const kit of Object.values(KITS)) {
    for (const value of Object.values(kit.equipment)) names.add(Array.isArray(value) ? value[0] : value);
    for (const [name] of kit.inventory) names.add(name);
  }
  names.add(QUIVER[0]);
  return [...names];
}

/** Slots a kit's inventory fills (stackables take one), for checking it fits. */
function slotsUsed(kit) {
  const stackable = new Set(["BLACK_CHINCHOMPA", "DRAGON_ARROW"]);
  return kit.inventory.reduce((total, [name, amount]) => total + (stackable.has(name) ? 1 : amount), 0);
}

/** How many 4-dose potions of `prefix` a role brings (what a restock tops it back up to). */
function potionsOf(role, prefix) {
  return KITS[role]?.inventory.find(([name]) => name === `${prefix}_4_`)?.[1] ?? 0;
}

module.exports = { TEAMS, KITS, SETS, ROLE_SETS, ROLE_STYLE, POTIONS, QUIVER, CRYSTAL_CHARGES, CRYSTAL_ARMOUR, itemNames, slotsUsed, potionsOf, setFor };
