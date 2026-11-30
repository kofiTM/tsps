"use strict";

const QUIET_TICKS = 3;
const WAIT_TICKS = 18;
const ESCAPE_ATTEMPTS = 3;
const ESCAPE_EXPANSIONS = 12000;
const REPEAT_TICKS = 40;
const REFUGE_DISTANCES = [4, 8, 12, 16, 24, 32];

const tileOf = (location) => ({ x: location.getX(), y: location.getY(), z: location.getZ() });
const areaOf = (entity) => entity.getPrivateArea?.() ?? null;

function aggressionZone(npc, definition) {
  const method = npc.getCombat?.()?.resolveMethodForCurrentCycle?.();
  const reach = method?.attackDistance?.(npc) ?? 1;
  const radius = definition.getAggressionRange?.(reach) ?? ((definition.getCombatFollowDistance?.() ?? 8) + reach);
  const at = tileOf(npc.getSpawnPosition?.() ?? npc.getLocation());
  return { ...at, area: areaOf(npc), extent: Math.max(0, (definition.getSize?.() ?? 1) - 1), radius: radius + 1 };
}

function within(zone, tile, padding = 0) {
  return zone.area === tile.area && zone.z === tile.z && Math.max(
    zone.x - tile.x, tile.x - (zone.x + zone.extent),
    zone.y - tile.y, tile.y - (zone.y + zone.extent),
  ) <= zone.radius + padding;
}

function sameZone(a, b) {
  return a.x === b.x && a.y === b.y && a.z === b.z && a.area === b.area;
}

function refugeTiles(here, zones, previous, home) {
  const safe = (tile) => !zones.some((zone) => within(zone, tile))
    && !previous.some((tileTried) => sameZone(tileTried, tile));
  const choices = [];
  if (home?.area === here.area && home.z === here.z && safe(home)) choices.push(home);
  for (const distance of REFUGE_DISTANCES) {
    const step = Math.max(1, Math.floor(distance / 4));
    for (let offset = -distance; offset <= distance; offset += step) {
      const sides = [[-distance, offset], [distance, offset]];
      if (Math.abs(offset) < distance) sides.push([offset, -distance], [offset, distance]);
      for (const [dx, dy] of sides) {
        const tile = { x: here.x + dx, y: here.y + dy, z: here.z, area: here.area };
        if (safe(tile)) choices.push(tile);
      }
    }
  }
  return choices;
}

function createSlayerEscape({ core, travel, isTaskTarget, cycle, show, stop, send, walkSleep }) {
  function threats(job) {
    if (!job.slayerRun || job.stoppedFlag) return [];
    const { player } = job;
    const level = player.getSkillManager?.()?.getCombatLevel?.();
    if (!Number.isFinite(level)) return [];
    const current = player.getCombat?.()?.getAttacker?.();
    const nearby = player.getLocalNpcs?.() ?? [];
    const privateNpcs = areaOf(player)?.getNpcs?.() ?? [];
    const found = [];
    for (const npc of new Set([current, ...nearby, ...privateNpcs])) {
      if (!npc || npc.isPlayer?.() || !(npc.getHitpoints?.() > 0) || npc.isRegistered?.() === false
        || areaOf(npc) !== areaOf(player) || (npc !== current && npc.getCombat?.()?.getTarget?.() !== player)) continue;
      const definition = npc.getCurrentDefinition?.(player) ?? core.NpcDefinition?.forId?.(npc.getId?.());
      if (definition?.getCombatLevel?.() > level && !isTaskTarget(job, npc)) found.push({ npc, definition });
    }
    return found;
  }

  function allowStep(job, from, to) {
    return !job.slayerAggressions?.some(({ zone, avoid }) => avoid && within(zone, to) && !within(zone, from));
  }

  function nearAvoidedAggro(job, at, distance) {
    return job.slayerAggressions?.some(({ zone, avoid }) => avoid && within(zone, at, distance)) ?? false;
  }

  function remember(job, active) {
    const history = job.slayerAggressions ??= [];
    for (const { npc, definition } of active) {
      const zone = aggressionZone(npc, definition);
      const existing = history.find((entry) => sameZone(entry.zone, zone));
      if (existing) {
        existing.avoid ||= cycle() - existing.at <= REPEAT_TICKS;
        existing.at = cycle();
        if (existing.avoid && !job.ctx.allowAggroStep) {
          job.ctx.allowAggroStep = (from, to) => allowStep(job, from, to);
          job.ctx.nearAvoidedAggro = (tile, distance) => nearAvoidedAggro(job, tile, distance);
        }
      } else {
        history.push({ zone, at: cycle(), avoid: false });
      }
    }
  }

  async function evade(job) {
    let active = threats(job);
    if (!active.length) return false;
    const { player } = job;
    const movement = player.getMovementQueue?.();
    if (movement?.isMovementBlocked?.() || player.getForceMovement?.()) return false;
    remember(job, active);
    const name = active[0].definition.getName?.() ?? "a stronger monster";
    const zones = [];
    const tried = [];
    // Retain the normal combat and Wilderness rules and feed the ordinary move packets a run override.
    const escape = {
      ...job.ctx,
      maxRouteExpansions: ESCAPE_EXPANSIONS,
      send: (packet) => send(job, packet.type === "move" ? { ...packet, run: true } : packet),
      sleep: walkSleep(job, false),
    };
    show(job, "Running to safety from " + name + ".");
    for (let attempt = 0; attempt < ESCAPE_ATTEMPTS && !job.stoppedFlag; attempt++) {
      for (const { npc, definition } of active) {
        const zone = aggressionZone(npc, definition);
        if (!zones.some((known) => sameZone(known, zone))) zones.push(zone);
      }
      const here = { ...tileOf(player.getLocation()), area: areaOf(player) };
      const route = await travel.planNearest(escape, refugeTiles(here, zones, tried, job.home), 0, job.taskAvoid);
      if (job.stoppedFlag || !route) break;
      const { arrive = route.destination, legs } = route;
      tried.push(arrive);
      const result = await travel.walk(escape, arrive, 0, { initialLegs: legs, avoid: job.taskAvoid });
      if (job.stoppedFlag || result === "stopped") return true;
      if (result !== "arrived") continue;
      let quiet = 0;
      show(job, "Waiting for the monsters to lose interest.");
      for (let ticks = 0; ticks < WAIT_TICKS && !job.stoppedFlag; ticks++) {
        await escape.sleep(1);
        active = threats(job);
        quiet = active.length ? 0 : quiet + 1;
        if (quiet >= QUIET_TICKS) {
          job.lastGathered = cycle();
          show(job, "Returning to your Slayer task.");
          return true;
        }
      }
    }
    if (!job.stoppedFlag) stop(player, "You stop auto-skilling: couldn't safely lose the stronger monster.");
    return true;
  }

  return { threats, evade };
}

module.exports = { createSlayerEscape };
