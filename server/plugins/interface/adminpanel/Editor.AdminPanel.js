/**
 * Player editor: Skills, Quests and Staff (Inventory, Equipment and Bank are Containers.AdminPanel.js).
 *
 *   Skills  the stats-tab grid: select a skill, then Set level, -1 level or +1 level; Max all,
 *           Max combat, Reset all and Restore under the grid.
 *   Quests  every quest's stage, completed (with its rewards) or reset ("quest:admin-*" events).
 *   Staff   the target's rank, within the admin's own.
 */
const { SKILL_GRID } = require("./Layout.AdminPanel");
const { RANK_NAMES, rankName } = require("./Players.AdminPanel");

const COMBAT_SKILLS = ["ATTACK", "STRENGTH", "DEFENCE", "RANGED", "MAGIC", "PRAYER", "HITPOINTS"];
const PRESETS = ["Max all", "Max combat", "Reset all", "Restore"];

function refuseOthers(context) {
  if (context.canEdit(context.target)) return false;
  context.say(`You can't edit ${context.targetName}: their rank is not below yours.`);
  return true;
}

/** What ::setlevel does: level, experience and boosts set together. */
function setLevel(context, skill, level) {
  const { SkillManager, Skill } = context.core;
  const minimum = skill === Skill.HITPOINTS ? 10 : 1;
  const clamped = Math.max(minimum, Math.min(SkillManager.getMaxAchievingLevel(skill), level));
  context.target.getSkillManager()
    .setCurrentLevels(skill, clamped)
    .setMaxLevel(skill, clamped)
    .setExperience(skill, SkillManager.getExperienceForLevel(clamped));
  return clamped;
}

function afterLevels(context) {
  const { core, target } = context;
  core.WeaponInterfaceManager.assign(target);
  target.getUpdateFlag().flag(core.Flag.APPEARANCE);
  context.save(target, "skills");
  context.refresh();
}

function changeLevel(context, skill, level) {
  if (refuseOthers(context)) return;
  const set = setLevel(context, skill, level);
  afterLevels(context);
  context.say(`Set ${context.targetName}'s ${skill.getName()} to level ${set}.`);
}

function restoreStats(context) {
  const skills = context.target.getSkillManager();
  for (const skill of context.core.Skill.values()) skills.setCurrentLevel(skill, skills.getMaxLevel(skill), true);
}

function preset(context, index) {
  if (refuseOthers(context)) return;
  const { Skill, SkillManager } = context.core;
  if (index === 3) {
    restoreStats(context);
    context.refresh();
    context.say(`Restored ${context.targetName}'s stats.`);
    return;
  }
  if (index < 0 || index > 2) return;
  for (const [key] of SKILL_GRID) {
    const skill = Skill[key];
    if (!skill) continue;
    if (index === 0) setLevel(context, skill, SkillManager.getMaxAchievingLevel(skill));
    else if (index === 1 && COMBAT_SKILLS.includes(key)) setLevel(context, skill, 99);
    else if (index === 2) setLevel(context, skill, 1);
  }
  afterLevels(context);
  context.say(`${PRESETS[index]} applied to ${context.targetName}.`);
}

function skillRows(context) {
  const { core, target } = context;
  const skills = target.getSkillManager();
  return SKILL_GRID.map(([key, stat], index) => {
    const skill = core.Skill[key];
    if (!skill) return null;
    const current = skills.getCurrentLevel(skill);
    const max = skills.getMaxLevel(skill);
    return {
      id: index + 1, name: skill.getName(), stat, current, max,
      panel: { title: skill.getName(), subtitle: `For ${context.targetName}`, info: `Level ${current} / ${max}`,
        description: `Experience: ${Math.floor(skills.getExperience(skill)).toLocaleString("en-US")}` },
      actions: [
        { label: "Set level", run: (ctx) => ctx.askAmount(`Set ${ctx.targetName}'s ${skill.getName()} level to:`, (level) => changeLevel(ctx, skill, level)) },
        { label: "-1 level", run: (ctx) => changeLevel(ctx, skill, ctx.target.getSkillManager().getMaxLevel(skill) - 1) },
        { label: "+1 level", run: (ctx) => changeLevel(ctx, skill, ctx.target.getSkillManager().getMaxLevel(skill) + 1) },
      ],
    };
  }).filter(Boolean);
}

function skillExtra(context) {
  const skills = context.target.getSkillManager();
  const total = SKILL_GRID.reduce((sum, [key]) => sum + (context.core.Skill[key] ? skills.getMaxLevel(context.core.Skill[key]) : 0), 0);
  return { totalLevel: total, presets: PRESETS };
}

function questList(context) {
  const request = { player: context.target, quests: null };
  context.api.emitCustomEvent("quest:admin-list", request);
  return request.quests ?? [];
}

function setQuest(context, quest, action) {
  if (refuseOthers(context)) return;
  const request = { player: context.target, key: quest.key, action, result: null };
  context.api.emitCustomEvent("quest:admin-set", request);
  context.save(context.target, "quest");
  context.refresh();
  context.say(request.result ?? `${quest.name}: nothing changed.`);
}

function questRows(context) {
  return questList(context).map((quest, index) => ({
    id: index + 1, name: quest.name, detail: ` (${quest.state === "complete" ? "complete" : `stage ${quest.stage}`})`, terms: quest.key,
    panel: {
      title: quest.name, subtitle: `Stage ${quest.stage}`, info: `Completes at stage ${quest.completion}.`,
      description: "Reset keeps item/XP rewards. Completing again grants rewards again.",
    },
    actions: [
      { label: "Complete", run: (ctx) => setQuest(ctx, quest, "complete") },
      { label: "Reset", run: (ctx) => setQuest(ctx, quest, "reset") },
      { label: "Set stage", run: (ctx) => ctx.askAmount(`Set ${quest.name}'s stage to:`, (stage) => setQuest(ctx, quest, Math.max(0, stage))) },
    ],
  }));
}

const RANKS = ["NONE", "MODERATOR", "ADMINISTRATOR", "OWNER", "DEVELOPER"];

function setRank(context, rights) {
  const { admin, target, core } = context;
  const own = admin.getRights().getId();
  const developer = own === core.PlayerRights.DEVELOPER.getId();
  if (target === admin && !developer) {
    context.say("You can't change your own rank.");
    return;
  }
  if (refuseOthers(context)) return;
  if (!developer && rights.getId() >= own) {
    context.say("You can only give ranks below your own.");
    return;
  }
  target.setRights(rights);
  target.getUpdateFlag().flag(core.Flag.APPEARANCE);
  context.save(target, "rank");
  if (target !== admin) target.sendMessage(`${admin.getDisplayName()} set your rank to ${RANK_NAMES[rights.getId()]}.`);
  context.refresh();
  context.say(`Set ${context.targetName}'s rank to ${RANK_NAMES[rights.getId()]}.`);
}

function staffRows(context) {
  const { core, admin, target } = context;
  const own = admin.getRights().getId();
  const developer = own === core.PlayerRights.DEVELOPER.getId();
  return RANKS.map((key) => core.PlayerRights[key])
    .filter((rights) => developer || rights.getId() < own)
    .map((rights) => {
      const current = target.getRights().getId() === rights.getId();
      return {
        id: rights.getId() + 1, name: RANK_NAMES[rights.getId()], detail: current ? " (current)" : "",
        panel: {
          title: RANK_NAMES[rights.getId()], subtitle: `For ${context.targetName}`, info: `Current rank: ${rankName(target)}`,
          description: developer ? "Developers can give any rank." : "You can give ranks below your own.",
        },
        actions: current ? [] : [{ label: "Set rank", run: (ctx) => setRank(ctx, rights) }],
      };
    });
}

const VIEWS = [
  { key: "skills", layout: "skills", tab: 2, rows: skillRows, extra: skillExtra, preset },
  { key: "quests", layout: "list", tab: 2, rows: questRows },
  { key: "staff", layout: "list", tab: 2, rows: staffRows },
];

module.exports = { VIEWS, setLevel, restoreStats };
