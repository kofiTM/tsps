"use strict";

/**
 * Server custom (kofi, 2026-11-23): one shared bank per Group Ironman bot team (progressive bots).
 *
 * Every member's bank IS the team bank: EarnedGear.bankTabs / putAway / owns / withdraw see only it, so loot,
 * purchases, gear and supplies are shared as soon as one member has them (a teammate's wished-for upgrade in
 * the bank counts as owned and is worn from there). Members never keep a bank of their own: anything that
 * reaches a personal bank (the game's own deposit at a bank booth) is swept into the team bank every few ticks
 * and at login.
 *
 * Saved to data/saves/gim-team-banks.json ({ teams: { <team key>: [[item id, amount], ...] } }), written
 * through a temporary file a few seconds after a change and at shutdown.
 */

const fs = require("fs");
const path = require("path");

let Item = null;
try {
  ({ Item } = require("../../../src/main/typescript/elvarg/game/model/Item"));
} catch {
  Item = null;
}

const TEAM_ATTRIBUTE = "bot:team-bank";
const SAVE_PATH = path.join(process.cwd(), "data", "saves", "gim-team-banks.json");
const SAVE_DELAY_MS = 5000;
// "One huge bank": item kinds it can hold.
const CAPACITY = 2000;
const SWEEP_TICKS = 5;

const banks = new Map(); // team key -> TeamBank
let saveTimer = null;
let loaded = null;

function load() {
  if (loaded) return loaded;
  try {
    loaded = JSON.parse(fs.readFileSync(SAVE_PATH, "utf8"))?.teams ?? {};
  } catch {
    loaded = {};
  }
  return loaded;
}

function saveNow() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  const teams = { ...load() };
  for (const [key, bank] of banks) teams[key] = [...bank.amounts];
  loaded = teams;
  try {
    fs.mkdirSync(path.dirname(SAVE_PATH), { recursive: true });
    const temp = `${SAVE_PATH}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ teams }));
    fs.renameSync(temp, SAVE_PATH);
  } catch (error) {
    console.error("[gim-team-banks] save failed", error);
  }
}
function saveSoon() {
  if (!saveTimer) saveTimer = setTimeout(saveNow, SAVE_DELAY_MS);
}

/** A bank-like container (the methods the bots' bank code uses), one stack per item id. */
class TeamBank {
  constructor(key, rows = []) {
    this.key = key;
    this.amounts = new Map();
    // The members logged in with it (worn and carried copies count for the team), and the team's size.
    this.members = new Set();
    this.size = 1;
    for (const [id, amount] of rows) if (Number.isInteger(id) && amount > 0) this.amounts.set(id, Math.min(2147483647, amount));
    this.cached = null;
  }
  changed() {
    this.cached = null;
    saveSoon();
  }
  getItems() {
    if (!this.cached) this.cached = [...this.amounts].map(([id, amount]) => (Item ? new Item(id, amount) : { getId: () => id, getAmount: () => amount }));
    return this.cached;
  }
  getAmount(id) {
    return this.amounts.get(id) ?? 0;
  }
  contains(id) {
    return this.getAmount(id) > 0;
  }
  getSlotForItemId(id) {
    return [...this.amounts.keys()].indexOf(id);
  }
  getFreeSlots() {
    return Math.max(0, CAPACITY - this.amounts.size);
  }
  capacity() {
    return CAPACITY;
  }
  adds(id, amount = 1) {
    if (!Number.isInteger(id) || id < 0 || !(amount > 0)) return this;
    if (!this.amounts.has(id) && this.amounts.size >= CAPACITY) return this;
    this.amounts.set(id, Math.min(2147483647, this.getAmount(id) + Math.floor(amount)));
    this.changed();
    return this;
  }
  deleteNumber(id, amount = 1) {
    const have = this.getAmount(id);
    if (have <= 0 || !(amount > 0)) return this;
    const left = have - Math.floor(amount);
    if (left > 0) this.amounts.set(id, left);
    else this.amounts.delete(id);
    this.changed();
    return this;
  }
  refreshItems() {
    return this;
  }
  /** [[id, amount]] most first. */
  rows() {
    return [...this.amounts].sort((a, b) => b[1] - a[1]);
  }
}

function bankFor(key) {
  let bank = banks.get(key);
  if (!bank) {
    bank = new TeamBank(key, load()[key] ?? []);
    banks.set(key, bank);
  }
  return bank;
}

function teamBankOf(player) {
  const bank = player?.getAttribute?.(TEAM_ATTRIBUTE);
  return bank instanceof TeamBank ? bank : null;
}

/** Moves everything in the player's own bank tabs into its team bank. */
function sweep(player) {
  const bank = teamBankOf(player);
  if (!bank) return 0;
  const tabs = player.getBanks?.() ?? [];
  let moved = 0;
  // The last tab is the bank's search tab (a view, not storage).
  for (let tab = 0; tab < tabs.length - 1; tab++) {
    const container = tabs[tab];
    for (const item of [...(container?.getItems?.() ?? [])]) {
      const id = item?.getId?.() ?? -1;
      const amount = item?.getAmount?.() ?? 0;
      if (id < 0 || amount <= 0) continue;
      container.deleteNumber(id, amount);
      bank.adds(id, amount);
      moved++;
    }
    if (moved) container?.refreshItems?.();
  }
  return moved;
}

/** Gives the player its team's bank, and moves its own bank into it. `size`: the team's member count. */
function attach(player, key, size = null) {
  const bank = bankFor(String(key));
  if (Number(size) > 0) bank.size = Math.floor(Number(size));
  for (const member of [...bank.members]) if (member?.isRegistered?.() === false) bank.members.delete(member);
  bank.members.add(player);
  player.setAttribute?.(TEAM_ATTRIBUTE, bank);
  sweep(player);
  return bank;
}

let sweeper = null;
/** Every SWEEP_TICKS, team members' personal banks (bank-booth deposits) go into their team bank. */
function startSweeper(core) {
  if (sweeper || !core?.Task || !core?.TaskManager) return;
  sweeper = new (class extends core.Task {
    constructor() {
      super(SWEEP_TICKS, "gim-team-bank-sweep", false);
    }
    execute() {
      try {
        core.World.getPlayers().forEach((player) => player && teamBankOf(player) && sweep(player));
      } catch (error) {
        console.error("[gim-team-banks] sweep failed", error);
      }
    }
  })();
  core.TaskManager.submit(sweeper);
}

/** Copies of `id` the team has: its bank, plus what every member logged in wears and carries. */
function teamCopies(bank, id) {
  let copies = bank.getAmount(id);
  for (const member of bank.members) {
    if (member?.isRegistered?.() === false) continue;
    copies += (member.getEquipment?.()?.getAmount?.(id) ?? 0) + (member.getInventory?.()?.getAmount?.(id) ?? 0);
  }
  return copies;
}

module.exports = {
  teamCopies, TEAM_ATTRIBUTE, CAPACITY, TeamBank, bankFor, teamBankOf, attach, sweep, startSweeper, saveNow };
