/**
 * Cheats tab, in sections that open and close: spellbooks, resources and combat (restores,
 * cures, combat resets), prayer unlocks, temporary modes and the bank. All of it applies to the
 * target. The temporary modes (invisible, infinite hitpoints / prayer / run / special attack / runes,
 * noclip) belong to AdminCommands: read through "admin:modes", switched through "admin:set-mode".
 */
const SPELLBOOKS = [["Standard spellbook", "NORMAL"], ["Ancient spellbook", "ANCIENT"], ["Lunar spellbook", "LUNAR"], ["Arceuus spellbook", "ARCEUUS"]];
const PRAYERS = [["Preserve", "PRESERVE"], ["Rigour", "RIGOUR"], ["Augury", "AUGURY"]];
const MODES = [
  ["invisible", "Invisible", "No one sees the target and nothing attacks them."],
  ["infinite-health", "Infinite hitpoints", "The target takes no damage."],
  ["infinite-prayer", "Infinite prayer", "Prayer points stay full."],
  ["infinite-run", "Infinite run energy", "Run energy stays full."],
  ["infinite-special", "Infinite special attack", "Special attack energy stays full."],
  ["infinite-runes", "Infinite runes", "Spells cost no runes (and need none)."],
  ["noclip", "Noclip", "Walk through walls and objects."],
];

function refuseOthers(context) {
  if (context.canEdit(context.target)) return false;
  context.say(`You can't edit ${context.targetName}: their rank is not below yours.`);
  return true;
}

/** A cheat: refused on someone the admin can't edit; otherwise applied, refreshed and reported. */
function cheat(label, apply) {
  return (context) => {
    if (refuseOthers(context)) return;
    apply(context);
    context.refresh();
    context.say(`${label} applied to ${context.targetName}.`);
  };
}

function restoreSkill(target, skill) {
  const skills = target.getSkillManager();
  skills.setCurrentLevel(skill, skills.getMaxLevel(skill), true);
}

function fullRun(context) {
  context.target.setRunEnergy(100);
  context.target.getPacketSender().sendRunEnergy();
}

function fullSpecial(context) {
  context.target.setSpecialPercentage(100);
  context.core.CombatSpecial.updateBar(context.target);
}

function cure(context) {
  context.target.setPoisonDamage(0);
  context.target.setVenomed?.(false);
}

function fullRestore(context) {
  for (const skill of context.core.Skill.values()) restoreSkill(context.target, skill);
  fullRun(context);
  fullSpecial(context);
  cure(context);
}

function modes(context) {
  const request = { player: context.target, modes: null };
  context.api.emitCustomEvent("admin:modes", request);
  return request.modes ?? {};
}

function setMode(context, mode, label, on) {
  if (refuseOthers(context)) return;
  const request = { player: context.target, mode, on, applied: false };
  context.api.emitCustomEvent("admin:set-mode", request);
  context.refresh();
  context.say(request.applied
    ? `${label}: ${on ? "Enable" : "Disable"} applied to ${context.targetName}.`
    : `${label} isn't available: the AdminCommands plugin is off.`);
}

/** A section: its row (with the [+] box), then its entries, search-only while it's closed. */
function section(context, key, title, entries) {
  const open = context.state.expanded.has(`cheats:${key}`);
  return [
    { name: title, depth: 0, open, toggle: `cheats:${key}` },
    ...entries.map((entry) => ({ ...entry, depth: 1, terms: title, searchOnly: open ? undefined : true })),
  ];
}

function rows(context) {
  const { core, target } = context;
  const { Skill } = core;
  const skills = target.getSkillManager();
  const current = target.getSpellbook?.();
  const active = modes(context);
  const forTarget = `For ${context.targetName}`;
  const level = (skill) => `${skills.getCurrentLevel(skill)}/${skills.getMaxLevel(skill)}`;
  const result = [
    ...section(context, "spellbooks", "Spellbooks", SPELLBOOKS.map(([name, key]) => {
      const book = core.MagicSpellbook[key];
      return {
        name, detail: book === current ? " (current)" : "",
        panel: { title: name, subtitle: forTarget, description: "Switch instantly, bypassing unlock requirements. Clears autocast when changing books." },
        actions: book === current ? [] : [{ label: "Switch", run: cheat(`${name}: Switch`, (ctx) => {
          core.Autocasting?.setAutocast?.(ctx.target, null);
          core.MagicSpellbook.changeSpellbook(ctx.target, book, true);
        }) }],
      };
    })),
    ...section(context, "resources", "Resources and combat", [
      ["Full restore", "Full restore", "Stats, run energy and special attack to full; poison and venom cured.", fullRestore],
      [`Hitpoints ${level(Skill.HITPOINTS)}`, "Hitpoints", "Hitpoints back to full.", (ctx) => restoreSkill(ctx.target, Skill.HITPOINTS)],
      [`Prayer points ${level(Skill.PRAYER)}`, "Prayer points", "Prayer points back to full.", (ctx) => restoreSkill(ctx.target, Skill.PRAYER)],
      [`Run energy ${target.getRunEnergy()}%`, "Run energy", "Run energy to 100%.", fullRun],
      [`Special attack ${target.getSpecialPercentage?.() ?? 100}%`, "Special attack", "Special attack energy to 100%.", fullSpecial],
      ["Cure ailments", "Cure ailments", "Cures poison and venom.", cure],
      ["Stop combat", "Stop combat", "Ends whatever fight the target is in.", (ctx) => ctx.target.getCombat().reset()],
      ["Deactivate prayers", "Deactivate prayers", "Turns every active prayer off.", (ctx) => core.PrayerHandler.deactivatePrayers(ctx.target)],
    ].map(([name, title, description, apply]) => ({
      name, panel: { title, subtitle: forTarget, description }, actions: [{ label: "Apply", run: cheat(title, apply) }],
    }))),
    ...section(context, "prayers", "Prayer unlocks", PRAYERS.map(([name, key]) => ({
      name, panel: { title: name, subtitle: forTarget, description: "Unlocks the prayer as reading its scroll does." },
      actions: [{ label: "Unlock", run: cheat(`${name}: Unlock`, (ctx) => ctx.api.emitCustomEvent("prayer:unlock", { player: ctx.target, prayer: core.PrayerData[key] })) }],
    }))),
    ...section(context, "modes", "Temporary modes", MODES.map(([mode, name, description]) => {
      const on = active[mode] === true;
      return {
        name, detail: on ? " (on)" : " (off)",
        panel: { title: name, subtitle: `${forTarget}: ${on ? "on" : "off"}`, description: `${description} Lasts until logout.` },
        actions: [{ label: on ? "Disable" : "Enable", run: (ctx) => setMode(ctx, mode, name, !on) }],
      };
    })),
    ...section(context, "bank", "Bank", [{
      name: "Open bank", panel: { title: "Open bank", subtitle: forTarget, description: "Opens the target's bank for them, wherever they are." },
      actions: [{ label: "Open", run: cheat("Open bank: Open", (ctx) => ctx.target.getBank(ctx.target.getCurrentBankTab()).open()) }],
    }]),
  ];
  return result.map((row, index) => ({ ...row, id: index + 1 }));
}

const VIEW = { key: "cheats", layout: "tree-panel", tab: 3, rows };

module.exports = { VIEW, MODES };
