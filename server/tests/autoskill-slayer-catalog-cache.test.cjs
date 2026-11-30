"use strict";
// Offline cache + authored spawn verification. No world/player/save or application is started.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Server } = require("../dist/Server");
Server.installProductionPathResolver();
const { CachePipeline } = require("../dist/game/cache/CachePipeline");
const { CacheDefinitions } = require("../dist/game/cache/CacheDefinitions");
CachePipeline.initialize();
const { NpcDefinitionLoader } = require("../dist/game/definition/loader/impl/NpcDefinitionLoader");
const { PluginManager } = require("../dist/plugins/PluginManager");
new NpcDefinitionLoader().load();
const Data = require("../plugins/skills/slayer/Data.Slayer");
Data.init({core:PluginManager.getCoreApi()});
const { slayerLocations } = require("../plugins/0-tsps-autoskill/autoskill/slayer-locations");
const spawns = require("../data/definitions/npc-spawns.json");
const catalog = require("../plugins/0-tsps-autoskill/data/slayer-task-locations.json");
const at = spawn => ({x:spawn.x,y:spawn.y,z:spawn.level});

test("every ordinary cache master assignment resolves to the exact Wiki task list", () => {
  const active = new Map([...Data.get().masterTasks.values()].flat().map(entry=>[entry.task.id,entry.task]));
  // The cache's boss subtable and TzHaar challenge choices use their own canonical task flow.
  const challengeNames = new Set(["boss","tz-tok jad","tzkal-zuk","tztok-jad","tzkal zuk","tz-tok-jad"]);
  const unsupported = [...active.values()].filter(task=>!challengeNames.has(task.name.toLowerCase()) && !slayerLocations.status(task).known);
  assert.deepEqual(unsupported.map(task=>({id:task.id,name:task.name})),[]);
});
test("real White wolf spawns in White Wolf Mountain all match and unlisted camps stay excluded", () => {
  const whites=spawns.filter(spawn=>spawn.id===107 || spawn.id===108);
  assert.ok(whites.length>0);
  const mountain=whites.filter(spawn=>spawn.level===0 && spawn.x>=2800 && spawn.x<=2900 && spawn.y>=3400 && spawn.y<=3550);
  assert.ok(mountain.some(spawn=>spawn.id===107));
  assert.ok(mountain.some(spawn=>spawn.id===108));
  for(const spawn of mountain)
    assert.equal(slayerLocations.spot({name:"wolves"},at(spawn))?.name,"White Wolf Mountain",JSON.stringify(spawn));
  const unlisted=whites.filter(spawn=>!mountain.includes(spawn));
  assert.ok(unlisted.length>0);
  for(const spawn of unlisted) assert.equal(slayerLocations.spot({name:"wolves"},at(spawn)),null,JSON.stringify(spawn));
});
test("all three listed wolf camps have authored strict-task NPC spawn candidates", () => {
  const wolves=Data.get().taskById.get(9);
  assert.equal(wolves.name,"wolves");
  const available=new Set();
  for(const spawn of spawns) {
    if(!Number.isInteger(spawn.id) || !Data.npcCountsFor(wolves.id,spawn.id))continue;
    const spot=slayerLocations.spot(wolves,at(spawn));
    if(spot)available.add(spot.name);
  }
  assert.deepEqual([...available].sort(),catalog.tasks.find(task=>task.name==="Wolves").locations.map(location=>location.name).sort());
});


test("Ankou Wilderness Slayer Cave keeps individually proven real spawn anchors on a mixed map layer", () => {
  const location=catalog.tasks.find(task=>task.name==="Ankou").locations.find(location=>location.name==="Wilderness Slayer Cave");
  assert.equal(location.exactAuthoredPoints,10);
  assert.equal(location.unalignedPoints,6,"other points have no independently established transform");
  assert.equal(location.points.length,10);
  for(const [x,y,z] of location.points) {
    assert.ok(spawns.some(spawn=>spawn.id===7864 && spawn.x===x && spawn.y===y && spawn.level===z));
    assert.equal(slayerLocations.spot({name:"ankou"},{x,y,z}).name,"Wilderness Slayer Cave");
  }
});


test("Karamja skeletons and directional camp aliases retain exact proven authored anchors", () => {
  const spot=(task,name)=>catalog.tasks.find(row=>row.name===task).locations.find(row=>row.name===name);
  assert.deepEqual(spot("Skeletons","Karamja Volcano").points,[[2848,9581,0],[2853,9573,0],[2859,9572,0],[2860,9577,0],[2864,9568,0]]);
  assert.deepEqual(spot("Hobgoblins","north of Outpost").points,[[2443,3359,0],[2445,3359,0],[2445,3362,0],[2446,3357,0],[2447,3361,0]]);
  for (const [task,name,ids,count] of [
    ["Skeletons","Karamja Volcano",[70,71,72,73],5],
    ["Ghosts","West Ardougne (graveyard)",[85,89],2],
    ["Hobgoblins","Near Karamja Hunter area",[3049],3],
    ["Bats","Morytania",[2827],13],
  ]) {
    const location=spot(task,name); assert.equal(location.points.length,count);
    for(const [x,y,z] of location.points) assert.ok(spawns.some(spawn=>ids.includes(spawn.id) && spawn.x===x && spawn.y===y && spawn.level===z),task+" "+[x,y,z]);
  }
});
