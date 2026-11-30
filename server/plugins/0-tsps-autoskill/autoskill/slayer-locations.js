"use strict";

const CATALOG = require("../data/slayer-task-locations.json");
// Same four-tile source/authored-spawn tolerance as sync-npc-spawns. Live monsters are
// checked at their spawn anchor, so wandering within a camp never changes its identity.
const SPAWN_TOLERANCE = 4;
const normalize = value => String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
// Cache slayer_task names versus the main Wiki table, including older saved subtype tasks.
// This maps task labels only: canonical slayer:on-task still decides whether any NPC counts.
const TASK_ALIASES = Object.freeze({
  cockatrice: "cockatrices", bloodveld: "bloodvelds", mutatedzygomites: "zygomites",
  aviansies: "aviansie", bronzedragons: "metaldragons", irondragons: "metaldragons",
  steeldragons: "metaldragons", mithrildragons: "metaldragons", adamantdragons: "metaldragons",
  runedragons: "metaldragons", templespiders: "spiders", undeaddruids: "zombies",
  sulphurlizards: "lizards", brutalblackdragons: "blackdragons", sandcrabs: "crabs",
});

function createSlayerLocations(catalog = CATALOG) {
  const tasks = new Map(catalog.tasks.map(task => [normalize(task.name), task]));
  const indexes = new Map();
  function taskFor(task) {
    if (!task || task.bossId != null) return null; // Individually assigned bosses are a separate cache subtable.
    const name = normalize(task.name);
    return tasks.get(TASK_ALIASES[name] ?? name) ?? null;
  }
  function status(task) {
    const row = taskFor(task);
    return row ? { known: true, name: row.name, listed: row.locations.length,
      resolved: row.locations.filter(location => location.points.length > 0).length } : { known: false };
  }
  function indexFor(task) {
    if (indexes.has(task)) return indexes.get(task);
    const index = new Map();
    for (const location of task.locations) for (const [x,y,z] of location.points) {
      const key = z + ":" + (x >> 4) + ":" + (y >> 4);
      if (!index.has(key)) index.set(key, []);
      index.get(key).push({x,y,z,name:location.name});
    }
    indexes.set(task,index); return index;
  }
  // undefined: not represented by this table; null: known task, unlisted/unresolved spot.
  function spot(task, tile) {
    const row = taskFor(task);
    if (!row) return undefined;
    if (!tile || !Number.isInteger(tile.x) || !Number.isInteger(tile.y) || !Number.isInteger(tile.z)) return null;
    const index=indexFor(row); let nearest=null, distance=Infinity;
    for (let bx=(tile.x-SPAWN_TOLERANCE)>>4;bx<=((tile.x+SPAWN_TOLERANCE)>>4);bx++)
      for(let by=(tile.y-SPAWN_TOLERANCE)>>4;by<=((tile.y+SPAWN_TOLERANCE)>>4);by++)
        for(const point of index.get(tile.z+":"+bx+":"+by)??[]) {
          const d=Math.max(Math.abs(tile.x-point.x),Math.abs(tile.y-point.y));
          if(d<=SPAWN_TOLERANCE && d<distance){nearest=point;distance=d;}
        }
    return nearest;
  }
  return { status, spot };
}
const slayerLocations = createSlayerLocations();
module.exports = { createSlayerLocations, slayerLocations, SPAWN_TOLERANCE, TASK_ALIASES };
