"use strict";

/**
 * Teleport travel for progressive bots (earned gear): on a long trip (TRIP_TILES or more) a bot may
 * teleport as close as it can, then walk the rest. The richer it is, the likelier (wealthChance:
 * never under 25k coins, always from about 2.5M). It uses what it has: standard teleport spells
 * (Magic level and runes, which are used up), teleport tablets, teleport jewellery (a charge a
 * use; games necklaces and rings of dueling crumble at their last), and unlimited items.
 * Only destinations on land the bot may use (its area limit).
 *
 * Installed as Navigation's travel hook (every bot walk asks it first).
 */

const { allowedAt } = require("../brain/AreaLimit.PlayerBots");
const EarnedGear = require("./EarnedGear.PlayerBots");

const TRIP_TILES = 50;
const SAVES_AT_LEAST = 0.4; // the teleport must cut the walk by this share
const DECISION_MS = 2 * 60 * 1000;
const TELEPORT_DELAY_MS = 1800;
const TELEPORT_COOLDOWN_MS = 15000;
const TELEPORT_ANIMATION = 714;
const TELEPORT_GRAPHIC = 111;

// Standard spellbook (Magic level, runes).
const SPELLS = [
  { name: "Varrock Teleport", level: 25, runes: [["LAW_RUNE", 1], ["AIR_RUNE", 3], ["FIRE_RUNE", 1]], to: { x: 3212, y: 3424 } },
  { name: "Lumbridge Teleport", level: 31, runes: [["LAW_RUNE", 1], ["AIR_RUNE", 3], ["EARTH_RUNE", 1]], to: { x: 3222, y: 3218 } },
  { name: "Falador Teleport", level: 37, runes: [["LAW_RUNE", 1], ["AIR_RUNE", 3], ["WATER_RUNE", 1]], to: { x: 2965, y: 3379 } },
  { name: "Camelot Teleport", level: 45, runes: [["LAW_RUNE", 1], ["AIR_RUNE", 5]], to: { x: 2757, y: 3477 } },
];
// Tablets (item name -> where).
const TABLETS = [
  { item: "Varrock teleport", to: { x: 3212, y: 3424 } },
  { item: "Lumbridge teleport", to: { x: 3222, y: 3218 } },
  { item: "Falador teleport", to: { x: 2965, y: 3379 } },
  { item: "Camelot teleport", to: { x: 2757, y: 3477 } },
];
// Jewellery by family (the charged pieces are found by name), and its destinations.
const GLORY = [{ x: 3087, y: 3496 }, { x: 2918, y: 3176 }, { x: 3105, y: 3251 }, { x: 3293, y: 3163 }];
const JEWELLERY = [
  { family: "Amulet of glory", charged: true, to: GLORY },
  { family: "Games necklace", charged: true, crumbles: true, to: [{ x: 2898, y: 3553 }, { x: 2520, y: 3571 }, { x: 1624, y: 3938 }] },
  { family: "Ring of dueling", charged: true, crumbles: true, to: [{ x: 3313, y: 3235 }, { x: 2440, y: 3090 }] },
  { family: "Combat bracelet", charged: true, to: [{ x: 2882, y: 3548 }, { x: 3191, y: 3368 }, { x: 3052, y: 3488 }, { x: 2654, y: 3441 }] },
  { family: "Skills necklace", charged: true, to: [{ x: 2611, y: 3390 }, { x: 2933, y: 3295 }, { x: 3143, y: 3442 }, { x: 1662, y: 3505 }, { x: 1249, y: 3718 }] },
  { family: "Ring of wealth", charged: true, spaced: true, to: [{ x: 2535, y: 3862 }, { x: 3164, y: 3478 }, { x: 2996, y: 3375 }] },
  { family: "Amulet of eternal glory", charged: false, to: GLORY },
  { family: "Ectophial", charged: false, to: [{ x: 3660, y: 3522 }] },
  { family: "Royal seed pod", charged: false, to: [{ x: 2465, y: 3495 }] },
];
// What a wealthy bot keeps (bought at the GE): [item name, keep at least, buy up to, from coins].
// Server custom (kofi, 2026-11-24): house tablets only for now ("just use home teleports"; they were buying loads of
// jewellery and tablets). The old list is kept in OLD_STOCK. Teleport to house goes through Kofi's house (Auto-skill's
// teleports.js and its portals, nexus and jewellery box).
// Server custom (kofi, 2026-11-25): no house for bots for now ("stop all bots from using poh"); every other teleport
// again, bought to stock up (banked) only with coins to spare: the tablets from 50k coins, jewellery from 200k, never
// urgent (EarnedGear's spare-coins buying). The house list was [["Teleport to house", 5, 25, 20000]].
const STOCK = [
  ["Varrock teleport", 5, 20, 50000], ["Falador teleport", 5, 20, 50000], ["Camelot teleport", 5, 20, 50000], ["Lumbridge teleport", 5, 20, 50000],
  ["Amulet of glory(6)", 1, 2, 200000], ["Games necklace(8)", 1, 2, 200000], ["Combat bracelet(6)", 1, 1, 200000],
  ["Skills necklace(6)", 1, 1, 200000], ["Ring of wealth (5)", 1, 1, 200000], ["Ring of dueling(8)", 1, 2, 200000],
];
const OLD_STOCK = [
  ["Varrock teleport", 5, 20, 50000], ["Falador teleport", 5, 20, 50000], ["Camelot teleport", 5, 20, 50000], ["Lumbridge teleport", 5, 20, 50000],
  ["Amulet of glory(6)", 1, 2, 200000], ["Games necklace(8)", 1, 2, 200000], ["Combat bracelet(6)", 1, 1, 200000],
  ["Skills necklace(6)", 1, 1, 200000], ["Ring of wealth (5)", 1, 1, 200000], ["Ring of dueling(8)", 1, 2, 200000],
];
// The bots' own spell, tablet and jewellery teleports (options below): on again 2026-11-25 (off 2026-11-24: house only).
const OWN_TELEPORTS = true;

function createTeleports({ core, log }) {
  // Item name -> id, built once from ItemIdentifiers (names from the definitions).
  let byName = null;
  function idByName(name) {
    if (!byName) {
      byName = new Map();
      for (const id of Object.values(core.ItemIdentifiers ?? {})) {
        if (!Number.isInteger(id) || id < 0) continue;
        const itemName = core.ItemDefinition?.forId?.(id)?.getName?.();
        if (itemName && !byName.has(itemName)) byName.set(itemName, id);
      }
    }
    return byName.get(name) ?? null;
  }
  const key = (name) => core.ItemIdentifiers?.[name];
  const cheb = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const coins = (player) => EarnedGear.total(player, key("COINS"));

  /** 0 under 25k coins, 1 from about 2.5M, rising with the log of its wealth in between. Zezima: 1. */
  function wealthChance(player) {
    if (player.getAttribute?.("bot:always-teleport") === true) return 1;
    const cash = coins(player);
    if (cash < 25000) return 0;
    return Math.max(0, Math.min(1, Math.log10(cash / 25000) / 2));
  }

  /** Every way it could teleport now: { label, to, use() }. */
  function options(player) {
    if (!OWN_TELEPORTS) return [];
    const list = [];
    const magic = player.getSkillManager().getMaxLevel(core.Skill.MAGIC);
    for (const spell of SPELLS) {
      if (magic < spell.level) continue;
      const runes = spell.runes.map(([name, amount]) => [key(name), amount]);
      if (runes.some(([id, amount]) => !Number.isInteger(id) || EarnedGear.total(player, id) < amount)) continue;
      list.push({ label: spell.name, to: spell.to, use: () => runes.forEach(([id, amount]) => EarnedGear.takeSome(player, id, amount)) });
    }
    for (const tablet of TABLETS) {
      const id = idByName(tablet.item);
      if (Number.isInteger(id) && EarnedGear.total(player, id) > 0) {
        list.push({ label: tablet.item, to: tablet.to, use: () => EarnedGear.takeSome(player, id, 1) });
      }
    }
    for (const piece of JEWELLERY) {
      const owned = ownedPiece(player, piece);
      if (!owned) continue;
      for (const to of piece.to) list.push({ label: owned.name, to, use: () => usePiece(player, piece, owned) });
    }
    return list.filter((option) => allowedAt(player, option.to.x, option.to.y, 0));
  }

  /** The most charged piece of a family it has: { id, name, charges }. */
  function ownedPiece(player, piece) {
    if (!piece.charged) {
      const id = idByName(piece.family);
      return Number.isInteger(id) && EarnedGear.total(player, id) > 0 ? { id, name: piece.family, charges: Infinity } : null;
    }
    for (let charges = 8; charges >= 1; charges--) {
      const name = `${piece.family}${piece.spaced ? " " : ""}(${charges})`;
      const id = idByName(name);
      if (Number.isInteger(id) && EarnedGear.total(player, id) > 0) return { id, name, charges };
    }
    return null;
  }

  /** A charge used: the piece becomes the next one down, or its uncharged self, or crumbles. */
  function usePiece(player, piece, owned) {
    if (!Number.isFinite(owned.charges)) return;
    if (EarnedGear.takeSome(player, owned.id, 1) < 1) return;
    const next = owned.charges > 1
      ? idByName(`${piece.family}${piece.spaced ? " " : ""}(${owned.charges - 1})`)
      : piece.crumbles ? null : idByName(piece.family);
    if (Number.isInteger(next)) EarnedGear.putAway(player, next, 1);
  }

  /**
   * Navigation's travel hook. true: it is teleporting (the walk waits); false: walk as usual.
   */
  function travel(player, x, y, z) {
    if (!EarnedGear.isEarned(player)) return false;
    const nowMs = Date.now();
    const pending = player.getAttribute?.("bot:teleport-pending");
    if (pending) {
      if (nowMs < pending.at) return true;
      player.setAttribute?.("bot:teleport-pending", null);
      player.getMovementQueue?.()?.reset?.();
      player.moveTo?.(new core.Location(pending.to.x, pending.to.y, 0));
      return false;
    }
    const loc = player.getLocation();
    const here = { x: loc.getX(), y: loc.getY() };
    const target = { x, y };
    // Surface trips only, long ones, out of combat, not in the Wilderness, not just after one.
    if (loc.getZ() !== 0 || (z ?? 0) !== 0 || here.y > 6400 || y > 6400) return false;
    const walk = cheb(here, target);
    if (walk < TRIP_TILES) return false;
    if (here.y >= 3520 && here.y < 4000 && here.x >= 2940 && here.x <= 3392) return false;
    const combat = player.getCombat?.();
    if (combat?.getAttacker?.() || combat?.getTarget?.()) return false;
    if (nowMs - Number(player.getAttribute?.("bot:teleport-last") ?? 0) < TELEPORT_COOLDOWN_MS) return false;
    // One decision per destination for a while (a walk asks every tick).
    const tripKey = `${x},${y}`;
    const decided = player.getAttribute?.("bot:travel-choice");
    let teleport;
    if (decided && decided.key === tripKey && nowMs - decided.at < DECISION_MS) {
      teleport = decided.teleport;
    } else {
      teleport = Math.random() < wealthChance(player);
      player.setAttribute?.("bot:travel-choice", { key: tripKey, teleport, at: nowMs });
    }
    if (!teleport) return false;
    let best = null;
    for (const option of options(player)) {
      const left = cheb(option.to, target);
      if (left <= walk * (1 - SAVES_AT_LEAST) && (!best || left < best.left)) best = { ...option, left };
    }
    if (!best) return false;
    best.use();
    player.performAnimation?.(new core.Animation(TELEPORT_ANIMATION));
    if (core.Graphic) player.performGraphic?.(new core.Graphic(TELEPORT_GRAPHIC, 100));
    player.setAttribute?.("bot:teleport-pending", { to: best.to, at: nowMs + TELEPORT_DELAY_MS });
    player.setAttribute?.("bot:teleport-last", nowMs);
    player.setAttribute?.("bot:travel-choice", null);
    log?.("bot_teleport", { bot: player.getUsername?.(), with: best.label, to: `${best.to.x},${best.to.y}`, saved: walk - best.left });
    return true;
  }

  /** Teleports a wealthy bot keeps stocked (its shopping list, EarnedGear.stock; not ironmen). */
  function stockUp(player) {
    if (EarnedGear.isIron(player)) return;
    const cash = coins(player);
    // What the old list put on its shopping list comes off it.
    const wanted = new Set(STOCK.map(([name]) => `teleport:${name}`));
    for (const needKey of [...EarnedGear.needs(player).keys()]) if (needKey.startsWith("teleport:") && !wanted.has(needKey)) EarnedGear.needs(player).delete(needKey);
    for (const [name, low, buy, from] of STOCK) {
      const id = idByName(name);
      if (!Number.isInteger(id)) continue;
      if (cash >= from) EarnedGear.stock(player, `teleport:${name}`, [id], { low, buy });
      else EarnedGear.needs(player).delete(`teleport:${name}`);
    }
    // Not urgent: they are bought with spare coins only.
    for (const [needKey, need] of EarnedGear.needs(player)) if (needKey.startsWith("teleport:")) need.urgent = false;
  }

  return { travel, stockUp, wealthChance, options, idByName };
}

module.exports = { createTeleports, OLD_STOCK };
