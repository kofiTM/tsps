"use strict";

const { Equipment } = require("../../../../src/main/typescript/elvarg/game/model/container/impl/Equipment");
const { Item } = require("../../../../src/main/typescript/elvarg/game/model/Item");
const { Flag } = require("../../../../src/main/typescript/elvarg/game/model/Flag");
const { Skill } = require("../../../../src/main/typescript/elvarg/game/model/Skill");
const WorldDefinition = require("../../../../src/main/typescript/elvarg/game/definition/WorldDefinition");
const { CacheDefinitions } = require("../../../../src/main/typescript/elvarg/game/cache/CacheDefinitions");
const Woodcutting = require("../../../skills/Woodcutting.plugin");
const Mining = require("../../../skills/Mining.plugin");
// Server custom (kofi, 2026-11-22): progressive bots use the best tool they own (EarnedGear).
const EarnedGear = require("../../lib/EarnedGear.PlayerBots");

/** Free worlds: a members tool is no tool there (as Woodcutting and Mining refuse it), so bots don't wield one. */
function usableOnWorld(tool) {
  return WorldDefinition.isMembersWorld() || CacheDefinitions.getItem(tool.id)?.isMembers !== true;
}

// `owned` (optional): only tools that pass it (earned gear: what the bot owns).
const TOOL_RESOLVERS = {
  axe(player, owned = () => true) {
    const level = player.getSkillManager().getCurrentLevel(Skill.WOODCUTTING);
    return Woodcutting.findBestUsableAxeByLevel(level, (tool) => usableOnWorld(tool) && owned(tool))?.id ?? null;
  },
  pickaxe(player, owned = () => true) {
    const level = player.getSkillManager().getCurrentLevel(Skill.MINING);
    const pickaxe = (Mining.PICKAXES_DESC ?? []).find(
      // Only the standard pickaxes, as for axes: not the league's Echo pickaxe or a crystal one that needs Agility.
      (entry) => entry.standard && level >= entry.requiredLevel && usableOnWorld(entry) && owned(entry)
    );
    return pickaxe?.id ?? null;
  },
};

function createEquipToolAction(spec) {
  const resolveTool = TOOL_RESOLVERS[spec.tool];
  if (!resolveTool) {
    throw new Error(`[bot activities] unknown tool '${spec.tool}'`);
  }
  return {
    id: "equipTool",
    update(ctx) {
      const player = ctx.player;
      const equipment = player.getEquipment();
      if (EarnedGear.isEarned(player)) {
        // Best for its level goes on the wish list; it wields the best it owns.
        EarnedGear.wish(player, spec.tool, resolveTool(player), { slot: Equipment.WEAPON_SLOT, kind: "tool", tool: spec.tool });
        // Every tool its level allows, best first (the resolver offers them in that order).
        const ranked = [];
        resolveTool(player, (tool) => {
          ranked.push(tool.id);
          return false;
        });
        EarnedGear.rank?.(player, spec.tool, ranked);
        const ownedId = resolveTool(player, (tool) => EarnedGear.owns(player, tool.id));
        if (!ownedId) {
          return "failed";
        }
        if (EarnedGear.wear(player, Equipment.WEAPON_SLOT, ownedId)) {
          equipment.refreshItems();
          player.getUpdateFlag().flag(Flag.APPEARANCE);
        }
        return equipment.getItems()[Equipment.WEAPON_SLOT]?.getId?.() === ownedId ? "success" : "failed";
      }
      const toolId = resolveTool(player);
      if (!toolId) {
        return "failed";
      }
      const equipped = equipment.getItems()[Equipment.WEAPON_SLOT];
      if (equipped && equipped.getId() === toolId) {
        return "success";
      }
      equipment.set(Equipment.WEAPON_SLOT, new Item(toolId, 1));
      equipment.refreshItems();
      player.getUpdateFlag().flag(Flag.APPEARANCE);
      return "success";
    },
  };
}

module.exports = {
  createEquipToolAction,
};
