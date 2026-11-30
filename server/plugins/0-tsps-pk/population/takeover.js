"use strict";
// Hands a PvP bot's fighting to something else (naton.js's trained model) while tsps's brain keeps
// the rest: finding a fight, keeping it valid, the loot and pile-jump after a kill, and the retreat
// when the food is gone. For a driven bot (`driven(player, state)`), tsps's own fight decisions stop:
// the attack it sets up, freezes, vengeance, prayers, specials and style switches (its combat
// node), steps between hits, its retaliation's attack, its eating and its boosts; tsps's retreat goes
// on as it is, eating included. Its retaliation's targeting goes on too: the brain goes after whoever
// attacks the bot, and the model fights them (retarget). It takes those turns through tsps's events
// (the PvP turn, the support turn, retaliation; CUSTOM.md, "Events we added to tsps"); install says
// what's on.
const { listen } = require("./events");

const REGISTRY = Symbol.for("tsps-population.pk-takeover");

function createTakeover({ bots, api, driven }) {
  const { resolveBotNodeContext } = bots("behaviours/nodes/context/NodeContext.PlayerBots.js");

  const isDriven = (player, state) => {
    try {
      return Boolean(player && state && globalThis[REGISTRY]?.driven?.(player, state));
    } catch {
      return false;
    }
  };

  /** The controller's tick for a driven bot: tsps's own up to keeping the fight valid, then nothing
   *  of its fight decisions (it returns what tsps would on a fight it carries on). */
  function controllerTick(controller, context) {
    const resolved = resolveBotNodeContext(context, controller.botStatesByName, {
      requiredMode: controller.behaviorMode?.PVP, requireNotInCombat: false, requireNotBusy: false,
    });
    if (!resolved) return "failure";
    const { player, state, nowMs } = resolved;
    const replenish = controller.replenishAfterKillNode?.tick?.({ player, state, nowMs });
    if (replenish?.handled) return replenish.status ?? "failure";
    const jump = controller.jumpKilledTargetNode?.tick?.({ player, state, nowMs });
    if (jump?.handled) return jump.status ?? "failure";
    const validation = controller.validateEngagementNode?.tick?.({ player, state, nowMs });
    if (validation?.handled) return validation.status ?? "failure";
    controller.setPhase?.(state, "combat");
    return "running";
  }

  /** tsps's retaliation for a driven bot, its targeting only (PvpValidateEngagementNode.retaliate less the
   *  attack, which is the model's): the brain goes after whoever attacks the bot, as it does for tsps's own
   *  bots, and the model then fights them. Without it a driven bot hit by a newcomer kept the brain on nobody
   *  (or its old target), so the model never turned to the attacker: the bot stood under their hits,
   *  switching gear against someone else. */
  function retarget(node, { player, state, nowMs } = {}) {
    const pvp = state?.pvp;
    if (!node || !player || !pvp || pvp.retreat) return false;
    const attacker = player.getCombat?.()?.getAttacker?.();
    if (attacker?.isPlayer?.() !== true || attacker === player || attacker === pvp.targetPlayer) return false;
    if (node.isValidTarget?.(player, attacker) !== true) return false;
    const CombatFactory = node.CombatFactory;
    const permission = CombatFactory?.canAttackPermission?.(player, attacker, false, CombatFactory.getMethod?.(player));
    if (permission !== api?.core?.CanAttackResponse?.CAN_ATTACK) return false;
    pvp.targetPlayer = attacker;
    pvp.targetUsername = attacker.getUsername?.() ?? null;
    pvp.endsAt = Math.max(pvp.endsAt ?? 0, (nowMs ?? Date.now()) + 30_000);
    return true;
  }

  /** Support for a driven bot: tsps's retreat (with its eating) only. */
  function support(controller, context) {
    const base = { player: context.player, state: context.state, nowMs: context.nowMs };
    const resolved = resolveBotNodeContext(base, controller.botStatesByName, { requireNotInCombat: false, requireNotBusy: false });
    if (!resolved || resolved.state?.mode !== controller.behaviorMode?.PVP) return { skip: false };
    const defensive = controller.defensiveActionNode?.tick?.({ ...resolved, target: controller.resolveTargetPlayer?.(resolved.state) });
    if (defensive?.handled) {
      if (resolved.state?.pvp?.retreat && !resolved.player.isTeleportingReturn?.()) controller.eatFoodActionNode?.tick?.(base);
      return { skip: true };
    }
    return { skip: false };
  }

  /** Puts the takeover in place; which parts are on. */
  function install() {
    const registry = (globalThis[REGISTRY] ??= {});
    registry.driven = driven;
    const stateOf = (controller, player) => controller?.botStatesByName?.get?.(player?.getUsername?.()) ?? null;
    const on = { fight: false, support: false, retaliate: false };
    if (typeof resolveBotNodeContext !== "function") return on;
    registry.turn = (turn) => {
      const player = turn.context?.player;
      if (!isDriven(player, stateOf(turn.controller, player))) return;
      turn.handled = true;
      turn.result = controllerTick(turn.controller, turn.context);
    };
    registry.supportTurn = (turn) => {
      const context = turn.context ?? {};
      if (!isDriven(context.player, context.state)) return;
      turn.handled = true;
      turn.result = support(turn.controller, context);
    };
    registry.retaliate = (request) => {
      const context = request.context ?? {};
      if (!isDriven(context.player, context.state)) return;
      request.handled = true;
      retarget(request.node, context);
    };
    on.fight = listen(api, registry, "player-bots:pvp-tick", "turn");
    on.support = listen(api, registry, "player-bots:pvp-support-tick", "supportTurn");
    on.retaliate = listen(api, registry, "player-bots:pvp-retaliate", "retaliate");
    return on;
  }

  return { install };
}

module.exports = { createTakeover };
