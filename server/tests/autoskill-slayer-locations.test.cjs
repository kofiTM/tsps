"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { parseTasks, monsterGroups, locationMatches, generate } = require("../scripts/import-slayer-locations.cjs");
const { createSlayerLocations, slayerLocations, SPAWN_TOLERANCE } = require("../plugins/0-tsps-autoskill/autoskill/slayer-locations");
const catalog = require("../plugins/0-tsps-autoskill/data/slayer-task-locations.json");
const page = (title,text,revid=7) => ({title,revisions:[{revid,timestamp:"2026-11-06T00:00:00Z",slots:{main:{"*":text}}}]});
const table = (name,locations) => "==List of assignments==\n{| class=\"wikitable\"\n!head\n|-\n|1\n|[[Slayer task/"+name+"|"+name+"]]\n|{{NA}}\n|\n"+locations.map(x=>"* "+x).join("\n")+"\n|{{NA}}\n|{{NA}}\n|{{chatlp|Turael}}\n|}";
const locline = (location,coordinates,map=0) => "{{LocLine\n|name=Wolf\n|location="+location+"\n|mapID="+map+"\n|plane=0\n|"+coordinates+"\n}}";

test("main table parser preserves the exact listed spots and qualified wording", () => {
  const rows=parseTasks(table("Wolves",["[[Stronghold of Security]]","[[White Wolf Mountain]]","[[Feldip Hills]]"]));
  assert.deepEqual(rows[0].locations.map(x=>x.name),["Stronghold of Security","White Wolf Mountain","Feldip Hills"]);
  assert.equal(rows[0].page,"Slayer task/Wolves");
  const bear=parseTasks(table("Bears",["south-east of [[Rellekka]] house portal"]))[0].locations[0];
  assert.equal(bear.name,"south-east of Rellekka house portal");
  assert.deepEqual(bear.links,["Rellekka"]);
  assert.throws(()=>parseTasks("unrelated table"),/missing/);
  assert.throws(()=>parseTasks(table("Wolves",["[[Feldip Hills]]"]).replace("|{{NA}}\n|{{chatlp", "|{{chatlp")),/columns/);
});
test("monster templates support both coordinate syntaxes, multi-task categories and nested templates", () => {
  const groups=monsterGroups(page("Wolf","{{HasTask|Wolves}}\n|name = Wolf\n|cat = Wolves, Dogs\n"+
    locline("[[White Wolf Mountain|the mountain]] ({{FloorNumber|uk=1}})","x:2836,y:3495,levels:25,icon:bluePin|2837,3499")));
  assert.equal(groups.length,1);
  assert.deepEqual(groups[0].categories,["wolves","dogs"]);
  assert.deepEqual(groups[0].points,[{x:2836,y:3495},{x:2837,y:3499}]);
  assert.equal(groups[0].location,"[[White Wolf Mountain|the mountain]] ({{FloorNumber|uk=1}})");
});
test("name redirects resolve areas without erasing directional constraints", () => {
  assert.ok(locationMatches({name:"Karamja Dungeon",links:["Karamja Dungeon"]},
    {location:"[[Crandor and Karamja Dungeon]]",links:["Crandor and Karamja Dungeon"]},
    {"karamja dungeon":"Crandor and Karamja Dungeon"}));
  assert.equal(locationMatches({name:"south of Varrock",links:["Varrock"]},
    {location:"[[Varrock]]",links:["Varrock"]}),false);
  assert.ok(locationMatches({name:"Various locations throughout Gielinor",links:[]},
    {location:"[[Lumbridge]]",links:["Lumbridge"]}));
});
test("generation preserves unsupported locations and aligns dungeon map coordinates from spawn evidence", () => {
  const main={query:{pages:{1:page("Slayer task",table("Wolves",["[[Test dungeon]]","[[Unsupported place]]"]),123)}}};
  const pages={Wolf:page("Wolf","{{HasTask|Wolves}}\n|name=Wolf\n"+locline("[[Test dungeon]]","10,20|12,24",7))};
  const spawns=[{name:"Wolf",x:1010,y:2020,level:0},{name:"Wolf",x:1012,y:2024,level:0}];
  const original=JSON.stringify({main,pages,spawns}), first=generate(main,pages,spawns), second=generate(main,pages,spawns);
  assert.deepEqual(first,second,"same source revisions produce the same catalog");
  assert.equal(JSON.stringify({main,pages,spawns}),original,"no imported or source data is changed");
  assert.equal(first.source.revision,123);
  assert.deepEqual(first.tasks[0].locations[0].points,[[1010,2020,0],[1012,2024,0]]);
  assert.deepEqual(first.tasks[0].locations[1].points,[]);
  assert.match(first.tasks[0].locations[1].unresolved,/No matching/);
});
test("unproven dungeon transforms fail closed rather than routing to map display coordinates", () => {
  const main={query:{pages:{1:page("Slayer task",table("Wolves",["[[Test dungeon]]"]))}}};
  const pages={Wolf:page("Wolf","{{HasTask|Wolves}}\n|name=Wolf\n"+locline("[[Test dungeon]]","10,20",77))};
  const output=generate(main,pages,[]);
  assert.deepEqual(output.tasks[0].locations[0].points,[]);
  assert.match(output.tasks[0].locations[0].unresolved,/could not be aligned/);
});
test("runtime distinguishes unlisted spots, unsupported listed tasks and tasks absent from the table", () => {
  const locations=createSlayerLocations({tasks:[
    {name:"Wolves",locations:[{name:"Camp",points:[[100,200,1]]}]},
    {name:"Unresolved task",locations:[{name:"No coordinates",points:[]}]},
  ]});
  assert.equal(locations.spot({name:"wolves"},{x:100,y:200,z:1}).name,"Camp");
  assert.equal(locations.spot({name:"wolves"},{x:100+SPAWN_TOLERANCE,y:200,z:1}).name,"Camp");
  assert.equal(locations.spot({name:"wolves"},{x:105,y:200,z:1}),null);
  assert.equal(locations.spot({name:"wolves"},{x:100,y:200,z:0}),null,"plane is never projected away");
  assert.deepEqual(locations.status({name:"Unresolved task"}),{known:true,name:"Unresolved task",listed:1,resolved:0});
  assert.equal(locations.spot({name:"Unresolved task"},{x:100,y:200,z:1}),null);
  assert.deepEqual(locations.status({name:"Future task"}),{known:false});
  assert.equal(locations.spot({name:"Future task"},{x:100,y:200,z:1}),undefined);
  assert.equal(locations.spot({name:"wolves",bossId:9},{x:100,y:200,z:1}),undefined,"boss subtable remains canonical");
});
test("cache task-label aliases resolve the same catalog without adding NPC eligibility", () => {
  for(const [name,expected] of [["cockatrice","Cockatrices"],["bloodveld","Bloodvelds"],["mutated zygomites","Zygomites"],["aviansies","Aviansie"],["iron dragons","Metal dragons"]])
    assert.equal(slayerLocations.status({name}).name,expected);
});
test("committed Wolves catalog uses exactly the requested three places and accepts real White wolves", () => {
  const wolves=catalog.tasks.find(task=>task.name==="Wolves");
  assert.deepEqual(wolves.locations.map(location=>location.name),["Stronghold of Security","White Wolf Mountain","Feldip Hills"]);
  assert.ok(wolves.locations.every(location=>location.points.length));
  assert.ok(wolves.locations[1].sources.includes("White wolf"));
  assert.equal(slayerLocations.spot({name:"wolves"},{x:2842,y:3450,z:0}).name,"White Wolf Mountain");
  assert.equal(slayerLocations.spot({name:"wolves"},{x:1870,y:5226,z:0}).name,"Stronghold of Security");
  assert.equal(slayerLocations.spot({name:"wolves"},{x:2602,y:2955,z:0}).name,"Feldip Hills");
  assert.equal(slayerLocations.spot({name:"wolves"},{x:2647,y:3584,z:0}),null,"Seers/Rellekka road wolves are not a listed location");
});
test("every catalog row retains provenance and explicit resolution state", () => {
  assert.equal(catalog.schema,1);
  assert.equal(catalog.source.url,"https://oldschool.runescape.wiki/w/Slayer_task");
  assert.ok(Number.isInteger(catalog.source.revision));
  assert.equal(new Set(catalog.tasks.map(task=>task.name.toLowerCase())).size,catalog.tasks.length);
  for(const task of catalog.tasks) for(const location of task.locations) {
    assert.ok(location.name && location.wiki && Array.isArray(location.links));
    assert.ok(location.points.length || location.unresolved,task.name+": "+location.name);
    for(const point of location.points) assert.ok(point.length===3 && point.every(Number.isInteger) && point[2]>=0 && point[2]<=3);
    for(const source of location.sources) assert.ok(catalog.source.monsterRevisions[source]>0,source);
  }
});


test("explicit source human-form relations contribute coordinates without inventing task categories", () => {
  const main={query:{pages:{1:page("Slayer task",table("Werewolves",["[[Canifis]]"]))}}};
  const pages={
    Werewolf:page("Werewolf","|cat = Werewolves\n"+locline("[[God Wars Dungeon]]","100,200")+"\n==Human forms==\n{{chatl|Alexis}}\n==Strategy==\nUnrelated {{chatl|Someone else}}",20),
    Alexis:page("Alexis","|name=Alexis\n"+locline("[[Canifis]]","3500,3470"),21),
    Other:page("Someone else","|name=Someone else\n"+locline("[[Canifis]]","3590,3470"),22),
  };
  const result=generate(main,pages,[]);
  assert.deepEqual(result.tasks[0].locations[0].points,[[3500,3470,0]]);
  assert.deepEqual(result.tasks[0].locations[0].sources,["Alexis","Werewolf"]);
  assert.equal(result.source.monsterRevisions.Werewolf,20);
  assert.equal(result.source.monsterRevisions.Alexis,21);
});


test("unresolved layers accept only exact authored points, never an inferred identity transform", () => {
  const main={query:{pages:{1:page("Slayer task",table("Wolves",["[[Test dungeon]]"]))}}};
  const pages={Wolf:page("Wolf","{{HasTask|Wolves}}\n|name=Wolf\n"+locline("[[Test dungeon]]","10,20|12,24|13,25",77))};
  const spawns=[{name:"Wolf",x:10,y:20,level:0},{name:"Other monster",x:12,y:24,level:0},{name:"Wolf",x:13,y:25,level:1}];
  const result=generate(main,pages,spawns), location=result.tasks[0].locations[0];
  assert.deepEqual(location.points,[[10,20,0]]);
  assert.equal(location.exactAuthoredPoints,1);
  assert.equal(location.unalignedPoints,2,"wrong identity or plane cannot prove another source point");
  assert.deepEqual(generate(main,pages,spawns),result);
});


test("the generator applies a constrained alias after mapping without importing northern Crandor", () => {
  const main={query:{pages:{1:page("Slayer task",table("Skeletons",["[[Karamja Volcano]]"]))}}};
  const pages={Skeleton:page("Skeleton","|cat=Skeletons\n|name=Skeleton\n"+locline("[[Crandor and Karamja Dungeon]]","2848,9581|2853,9573|2830,9657|2845,9636",46),15391775)};
  const spawns=[{name:"Skeleton",x:2848,y:9581,level:0},{name:"Skeleton",x:2853,y:9573,level:0},{name:"Skeleton",x:2830,y:9657,level:0},{name:"Skeleton",x:2845,y:9636,level:0}];
  const output=generate(main,pages,spawns);
  assert.deepEqual(output.tasks[0].locations[0].points,[[2848,9581,0],[2853,9573,0]]);
  assert.equal(output.source.geographyRevisions.Wall,15264414);
});
