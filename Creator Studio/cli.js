#!/usr/bin/env node
'use strict';
// Creator Studio from the command line. Same engine as the app. Nothing is written into the game unless a
// command is given --write. Run "node cli.js help" for the list; docs/AGENT-GUIDE.md explains each step.
const fs = require('fs');
const path = require('path');
const { Studio } = require('./lib/studio');
const Model = require('./lib/model');
const Anim = require('./lib/anim');
const Player = require('./lib/player');
const R = require('./lib/raster');
const S = require('./lib/stretch');
const png = require('./lib/png');

const argv = process.argv.slice(2), flags = {}, args = [];
for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (a.startsWith('--')) { const k = a.slice(2), n = argv[i + 1]; if (n === undefined || n.startsWith('--')) flags[k] = true; else { flags[k] = n; i++; } } else args.push(a); }
// --hd: every picture this run draws is drawn the way the game's 117 HD plugin draws a player or an NPC (ui/hd.js)
if (flags.hd) R.setHd({ light: typeof flags['hd-light'] === 'string' ? flags['hd-light'] : undefined, renderer: typeof flags['hd-renderer'] === 'string' ? flags['hd-renderer'] : undefined, shadows: flags['hd-no-shadows'] ? false : undefined });
const out = (o) => console.log(typeof o === 'string' ? o : JSON.stringify(o, null, 2));
const HELP = `Creator Studio command line

  status                                   which folders are in use, what this server can load, next free ids, packet sizes
  room                                     how much room is left for more custom content: animations and their packets,
                                           models, items, NPC rows, and what a new place (arena) takes of the two things
                                           that run out first (object ids under 65,536, and the one packet all places'
                                           object definitions share). Guide 3.2.
  setup                                    show the folders in use and every server and cache the Studio can find
  setup [--server <folder>] [--osrs-cache <folder>] [--rs3-cache <folder>] [--standalone] [--port <n>]
                                           choose folders (saved in config.json). Give "" to clear one.
                                           --standalone: no game server; ports are written to the Studio's export folder
  find [folder]                            look for RS3 caches, OSRS caches and game servers (Downloads, Desktop,
                                           Documents and the Studio's own folders; or under the folder you give)
  rs3check [folder]                        can the Studio read this RS3 cache? Tests items, models and textures.
                                           Run it on any cache that is not build 950 before porting from it.
  search item|npc|rs3|custom <words>       find things by name or id
  info item|npc|rs3 <id>                   definition of one thing
  new rs3 <rs3 item id> --base <osrs item id> [--name "..."] [--type weapon|armour|cape|other]
  new item <game item id> [--name "..."] [--replace]     custom version of an item already in the game
  new npc <game npc id> [--name "..."]                   custom NPC from a game NPC
  drafts | show <draft> | remove <draft>
  set <draft> <path> <json value>          e.g. set my-sword item.itemDef.value 250000
  build <draft>                            build it and print problems, sizes and the stretch test
  colours <draft> [ground|male|female]     every colour on the model: how many faces and where they are
  recolour <draft> <from> <to>             swap one colour for another everywhere (number or "#rrggbb")
  dye <draft> [slot|all] --hue 13-16 [--sat 5-7] (--to <hue>,<sat> | --grey) [--scale 0.6] [--add 0] [--light min,max] [--clear]
                                           every shade of one colour family to another colour, light and dark kept:
                                           for RS3 clothes that come in a placeholder colour (guide 5.15)
  paint <draft> <slot> --colour <c> (--box x0,y0,z0,x1,y1,z1 | --label <n> | --where <colour> | --faces 1,2,3)
  labels <draft> [slot|all] [--map 241=4,216=8] [--clear]
                                           worn RS3 armour: which body part each RS3 label is, where it goes on the game's
                                           skeleton and by which rule. --map forces one (saved in the draft). Read this
                                           when a limb tears or a part follows the wrong limb (guide 5.15)
  render <draft | item:<id> | npc:<id>> [--slot ground|male|female] [--poses 808:0,824:2] [--yaw 2.5] [--heat] --out file.png
         [--with other-draft,another] [--zoom 2] [--centre 0,-110,0] [--size 300] [--pitch -0.12]
                                           worn drafts: --with wears other drafts too (a top with its bottoms: check the
                                           waist), --zoom and --centre look closely at one part (height is negative: the
                                           waist is about y -115), --yaw takes several (5.7 front, 2.6 back, 4.1 side)
                                           npc:<id> is any NPC (custom ones too) in the light its own row gives it;
                                           --poses 60500,60506 picks the animations (default: its stand and walk)
  --hd [--hd-light <area>] [--hd-renderer webgpu|webgpu-plain|webgl] [--hd-no-shadows]
                                           on any command that draws a model (render, anim render, boss --out,
                                           rs3npc rebuild --out): draw it the way the game's 117 HD plugin draws a
                                           player or an NPC (unshaded colours, smooth light, the sun's shadow). The
                                           default is the game's default light and WebGPU. "hd lights" lists the areas.
  hd lights                                the areas of the game's 117 HD plugin and the light each one has
  diagnose item <id>                       stretch and pivot test of an item already in the game
  diagnose npc <id>                        the same for a game NPC with its own animations
  gamecheck npc <id>                       any NPC (bosses and custom ones too) exactly as the game builds it: joined
                                           vertices, dropped pivot helpers, and every face through all its animations
  gamefix npc <id> [more ids] [--write]    repair what the game's own model build breaks; dry run without --write.
                                           Several NPCs at once are written together (one server restart).
  rs3npc rebuild <npc id> --model <rs3 model id> [--tris 3500] [--limit 1.3] [--plates auto|off] [--out sheet.png] [--write]
                                           rebuild an RS3-ported NPC's model from its RS3 source, OSRS style, so it
                                           moves correctly with its own animations (pivot markers, pivot lock, real
                                           RS3 colours, rigid plates, client-safe). Dry run without --write.
  rs3 npc <rs3 npc id | words of its name>
                                           an RS3 NPC as its own definition has it: its models (a creature may name
                                           several, and one may be only the hidden points its joints turn about), size,
                                           scale, its own light, and its stand / walk / run animations with the skeleton
                                           they move and whether the Studio can convert them. Start a boss recipe here.
  rs3 look <rs3 model id | id+id> [--out file.png] [--tone ...]
                                           every part of an RS3 model: its material, whether the material says it is
                                           see-through, how many faces would be drawn or left out, its colour. LOOK AT
                                           THE PICTURE before porting: it is the real creature, front and back.
  rs3boss list [words of a name]           the app's "RS3 bosses" tab from here: the known RS3 bosses in their groups (works
                                           now / works in part / not yet, with the reason), or any RS3 NPC by name
  rs3boss index                            read once which skeleton every RS3 animation moves (kept in workspace/cache);
                                           the first "look" needs it. Run it again if it stops before it is ready
  rs3boss build                            build every listed boss once and keep the result, so the app opens each at
                                           once (it builds one the first time it is opened anyway). Run again if it
                                           stops before "left" is 0. A change to the Studio's code makes them stale;
                                           they are then built again by themselves, or by this command.
  rs3boss look <rs3 npc id | name> [--out sheet.png] [--rows 5] [--only a,b] [--attack seq] [--death seq] [--brief]
                                           an RS3 creature built exactly as a port would build it, and nothing written:
                                           its model, every animation RS3 made for its skeleton, what does not fit the
                                           game's format and why. --out draws it standing and in its animations.
  rs3boss port <rs3 npc id | name> [--name "Name in game"] [--only a,b] [--attack seq] [--death seq] [--write]
                                           the same creature into the game as one change: model, animations, an NPC row
                                           (and a combat line when --attack is given). Dry run without --write. Its
                                           recipe is kept in workspace/boss-recipes/, so porting it again keeps its ids.
                                           A fight is a script and is not part of this. Guide 5.19.
  rs3npc survey                            sort EVERY named RS3 NPC into what works and what does not (the app's
                                           "RS3 NPCs" and "RS3 pets" tabs). Read once for a cache: minutes. Kept in
                                           workspace/cache. Run again if it stops before it is ready
  rs3npc list [words | id] [--pets] [--group works|still|partly|nofit|bones|unsure] [--offset n] [--limit 40]
                                           that list from here, with how many NPCs each group holds. --pets: only
                                           the ones the cache marks as pets
  rs3npc look | port <rs3 npc id | name>   the same as "rs3boss look" and "rs3boss port": any RS3 NPC, not only a boss
  pets [words]                             the game's own pets: every NPC its cache marks as a follower (the app's
                                           "Game pets" tab)
  rs3anim info <rs3 sequence id> [more]    an RS3 animation: frames, length, which skeleton it moves, and whether the
                                           Studio can convert it (legacy frames: yes; skeletal: not yet)
  rs3anim skeleton <id> --groups 158,159   every RS3 sequence in those sequence groups (id >> 7) on that skeleton
  skeletal list                            the bone-animated (skeletal) bosses this server has: group, skeleton, sequences
  skeletal check <group> [--model f.dat] [--client folder]
                                           can the game client animate it? Runs the client's OWN code on the real data,
                                           on the page and as a render worker would. "page-only" means it will stand in
                                           a T-pose in game while its highlight outline moves (guide section 5.11).
  skeletal look <group> <sequence> [--count 16] [--frames 0,10,20] [--yaw 0.5] [--pitch -0.3] [--out sheet.png]
                                           a picture sheet of one skeletal animation, posed by the client's own code:
                                           what it SHOULD look like in game, to hold against a recording.
  together <recipe.json> <recipe.json> ... [--name solak] [--full] [--files] [--write [--no-restart]]
                                           several boss and area recipes as ONE change: a boss, its helpers and its arena
                                           arrive together (one backup, one restart, one undo). Planned in the order
                                           given; each sees what the ones before it would write. Dry run without --write.
                                           Look at each recipe's own pictures first (boss --out, area port --out).
  together <recipe.json> --stage <folder> [--fresh]
  together --stage <folder> [--name solak] [--files] [--write [--no-restart]]
                                           the same, one command at a time: each recipe is planned into a set kept in
                                           <folder> (start it with --fresh), then the whole set is looked at, and written
                                           once. For big sets, and for shells that stop a command after a few minutes.
                                           A set is refused if the server, a recipe or an installed script changed after
                                           it was planned, and is never written twice. Guide 5.18.
  boss <recipe.json> [--out sheet.png] [--poses 60500,60506] [--write [--no-restart]]
                                           a whole boss port or repair from one recipe file: animations converted from
                                           the RS3 cache, the model rebuilt and tested against them, projectile models,
                                           a new NPC with its combat line, and exact edits to its server script. Dry
                                           run without --write; with it, everything is backed up and written as one
                                           change (one restart, one undo). --out draws it in the NPC's own light:
                                           hold that sheet against the real creature first (guide 5.12).
  area look <RS3 region id | world x,y> [--planes 1,2,3] [--px 8] [--max 64 | --all] [--only ids] [--skip ids]
            [--tiles x0,y0,x1,y1] [--grid 8] [--gain 1] [--out file.png]
                                           what an RS3 map square holds (its ground on four planes, every object with its
                                           models, heights and materials), and with --out a picture of it from straight
                                           above, drawn from RS3's own models and textures. Look before porting an area:
                                           an arena's floor art is usually flat objects on the plane under the walkable one.
  area port <recipe.json> [--out top.png] [--max 400] [--view angle.png --pitch 0.85 --yaw 0 --zoom 1 --at x,y]
            [--extras extras.png] [--files] [--write [--no-restart]]
                                           a whole RS3 place into the game from one recipe file: its floor art, scenery,
                                           where you can walk, the objects a fight puts down, and the fight's script
                                           files. Dry run without --write; --out and --view draw what it would build
                                           (from above, and from where a player stands), --extras the objects the
                                           fight puts down, each on one tile of floor. With --write everything is
                                           backed up and written as one change (one restart, one undo). Files that are
                                           already as planned are left alone. Two writes, one restart: give the first
                                           --no-restart (it holds back only when just models and map packs changed). Guide 5.14;
                                           recipes/aod3-arena.json and recipes/vorago-arena.json are complete recipes.
  area check <game region id> [--out map.png] [--placements] [--seconds 6 | --no-search]
                                           a place that is already in the game, read back out of the game's own files the
                                           way the server and the client read them: is the map square whole, is every
                                           object on it defined, has every definition its model, can every walkable tile
                                           be clicked, does a plugin show it? Changes nothing. Run it after every area
                                           port, and first when someone says a place is broken or empty.
  anim list [words]                        custom animations already in the game
  anim joints <player | npc:<id>>          the joints you can pose on that skeleton: id, name, what each moves
  anim new <name> [--for player|npc:<id>] [--from <animation id>] [--template <id>] [--loop]
                                           new animation draft; --from starts from an existing animation's frames
  anim key <draft> <time> <joint>=<x,y,z> [more joints]
                                           set a pose at a time. time: ticks of 20 ms, or seconds like 0.5s.
                                           joint: id or part of its name ("right arm"). rotate: degrees; move: units
  anim nokey <draft> <time> [joint]        remove a key, or one joint from it
  anim keys <draft>                        list the keys
  anim render <draft> [--times 0,10,20] [--yaw 5.9] --out file.png     frames of the built animation on the model
  port <draft> [more drafts] [--write]     dry run; with --write it backs up, writes and reports.
                                           Several item drafts at once are written together (one server restart).
  ports | undo <port key> | restart-status [since ms]
  colour <number | "#rrggbb">              convert between game colour numbers and web colours
`;
const st = new Studio();
const colourArg = (v) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(v)); if (m && !/^\d+$/.test(String(v))) { const n = parseInt(m[1], 16); return Model.rgbToHsl(n >> 16 & 255, n >> 8 & 255, n & 255); } const n = +v; if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`"${v}" is not a colour (use 0-65535 or "#rrggbb")`); return n; };
const hex = (hsl) => '#' + (Model.hslToRgb(hsl) | 0x1000000).toString(16).slice(1);
function slotMesh(build, slot) { const b = build.slots[slot]; if (!b) throw new Error(`the draft has no ${slot} model (it has: ${Object.keys(build.slots).join(', ')})`); return b; }
function summarise(build) {
  const o = { problems: build.problems, warnings: build.warnings };
  if (build.kind === 'anim') return Object.assign(o, { madeFor: build.target.name, skeleton: build.target.baseId, frames: build.frames.length, seconds: +(build.ticks * 0.02).toFixed(2), ticks: build.ticks,
    rotationPrecision: `${build.fine}x finer than classic`, bytes: build.encoded.reduce((n, b) => n + b.length, 0) });
  if (build.kind === 'item') { o.icon = build.icon; o.models = {}; for (const [k, b] of Object.entries(build.slots)) { o.models[k] = { triangles: b.mesh.nf, points: b.mesh.nv, bytes: b.bytes ? b.bytes.length : 0, usesGameModel: b.cacheModel };
    if (b.report) { o.models[k].stretch = { steps: b.report.steps, pads: b.report.pads, pivots: b.report.pivotSource, plateLimit: b.report.limit, afterPivotsOnly: b.report.before, thisItem: b.report.after, reference: b.report.reference, pivotProblems: b.report.pivots.filter((p) => p.problem) };
      if (b.report.wholeBeyond) o.models[k].stretch.leftWholeOnPurpose = `${b.report.wholeBeyond} faces past the limit are bare skin, skin-tight cloth or the waist ring: they are meant to stretch and were not cut`;
      // labels the Studio had to work out for itself: the first place to look when a limb tears ("labels <draft>" has the detail)
      if (b.report.labelMap) { const guess = {}; for (const row of b.report.labelMap) for (const t of row.to) if (['bone', 'surface', 'nearest'].includes(t.how)) guess[row.rs3] = (guess[row.rs3] ? guess[row.rs3] + ', ' : '') + `${t.label} x${t.vertices} (${t.how})`; if (Object.keys(guess).length) o.models[k].stretch.labelsWorkedOut = guess; } } }
    if (build.particles) o.particles = build.particles.type === 'rs3' ? `${build.particles.sexes.male.length} RS3 emitters` : `copied from item ${build.particles.from}`; }
  else { o.row = build.row; o.combat = build.combat; }
  return o;
}
/** Player wearing a mesh, posed, rendered: returns tiles. view: { others: [{ mesh, wear }] worn as well, size, zoom, centre }. */
function wornTiles(mesh, wear, female, poses, yaws, heat, view) {
  view = view || {};
  const player = Player.build(st.osrs, { female, wear: [Object.assign({ tag: 'item', meshes: [mesh] }, wear)].concat((view.others || []).map((o, i) => Object.assign({ tag: 'with' + i, meshes: [o.mesh] }, o.wear))) });
  const size = view.size || 300, zoom = view.zoom || 1;
  const G = Anim.groups(player.mesh.vskin, player.mesh.nv), P0 = Anim.positions(player.mesh), tiles = [];
  const item = player.sources.indexOf('item'); let local = 0; const idx = new Int32Array(player.mesh.nf).fill(-1);
  for (let f = 0; f < player.mesh.nf; f++) if (player.mesh.src[f] === item) idx[f] = local++;
  for (const yaw of yaws) for (const [seq, fi] of poses) {
    const a = st.osrs.animation(seq), P = a && a.frames.length ? Anim.apply(P0.slice(), G, a.frames[Math.min(fi, a.frames.length - 1)]) : P0;
    tiles.push(R.render(player.mesh, { positions: P, yaw, pitch: view.pitch === undefined ? -0.12 : view.pitch, size, centre: view.centre || [0, -95, 0], scale: 1.45 * zoom * size / 300, hideFace: (f) => player.mesh.vy[player.mesh.fa[f]] > 2 && player.mesh.vy[player.mesh.fb[f]] > 2 && player.mesh.vy[player.mesh.fc[f]] > 2,
      faceRgb: heat ? (f) => { const r = idx[f] >= 0 ? heat[idx[f]] : 1; return r > 1.4 ? [235, 70, 50] : r > 1.15 ? [240, 210, 60] : null; } : null }));
  }
  return tiles;
}
const POSES = [[808, 0], [824, 2], [422, 2], [419, 5], [711, 6], [1979, 8]];
const gameReport = (id, repair) => st.gameReport(id, repair);
const parsePoses = (s) => s ? String(s).split(',').map((p) => p.split(':').map(Number)).map(([a, b]) => [a, b || 0]) : POSES;

const commands = {
  help() { out(HELP); },
  status() { out(st.status()); },
  room() { out(st.room()); },
  setup() {
    const change = {}, map = { server: 'serverDir', 'osrs-cache': 'osrsCache', 'rs3-cache': 'rs3Cache', port: 'port' };
    for (const [flag, key] of Object.entries(map)) if (flags[flag] !== undefined) change[key] = flags[flag] === true ? '' : flags[flag];
    if (flags.standalone) change.standalone = true;
    if (!Object.keys(change).length) return out({ configFile: st.configFile, inUse: st.status(), found: st.detect(), howTo: 'node cli.js setup --server "<game server folder>" --rs3-cache "<rs3 cache folder>"   (or put a cache in the rs3-cache / osrs-cache folder next to cli.js: it is found by itself)' });
    const r = st.setup(change);
    if (!r.ok) { out(r); process.exitCode = 2; return; }
    const now = new Studio(); out({ saved: st.configFile, config: r.config, nowUsing: now.status() });
  },
  find(dir) { out(st.findCaches(dir)); },
  rs3check(dir) { const r = st.rs3Check(dir); out(r); if (r.verdict === 'no') process.exitCode = 2; },
  search(kind, ...words) {
    const q = words.join(' ');
    if (kind === 'rs3') return out(st.rs3.searchItems(q, 40));
    if (kind === 'custom') return out(st.server.items().filter((r) => (r.objType.name || '').toLowerCase().includes(q.toLowerCase())).map((r) => ({ id: r.id, name: r.objType.name, base: r.baseItemId })));
    out(st.osrs.search(kind === 'npc' ? 'npc' : 'item', q, 40).map((d) => kind === 'npc' ? { id: d.id, name: d.name, level: d.combatLevel, size: d.size } : { id: d.id, name: d.name, slot: Player.SLOT_NAMES[d.wearPos] || null }));
  },
  info(kind, id) {
    if (kind === 'rs3') return out(st.rs3.item(+id));
    if (kind === 'npc') return out(st.osrs.npc(+id));
    out(st.server.item(+id) || st.osrs.item(+id));
  },
  new(kind, id) {
    const opt = { name: typeof flags.name === 'string' ? flags.name : undefined, base: flags.base !== undefined ? +flags.base : undefined, type: typeof flags.type === 'string' ? flags.type : undefined, replace: !!flags.replace };
    const d = kind === 'rs3' ? st.draftFromRs3Item(+id, opt) : kind === 'npc' ? st.draftFromNpc(+id, opt) : st.draftFromGameItem(+id, opt);
    st.saveDraft(d); out({ created: d.slug, name: d.name, kind: d.kind, next: `node cli.js build ${d.slug}` });
  },
  drafts() { out(st.listDrafts()); },
  show(slug) { out(st.loadDraft(slug)); },
  remove(slug) { out(st.removeDraft(slug)); },
  set(slug, p, ...rest) {
    const d = st.loadDraft(slug), raw = rest.join(' '); let v; try { v = JSON.parse(raw); } catch { v = raw; }
    const ks = p.split('.'); let a = d; for (let i = 0; i < ks.length - 1; i++) { if (a[ks[i]] === undefined || a[ks[i]] === null) a[ks[i]] = /^\d+$/.test(ks[i + 1]) ? [] : {}; a = a[ks[i]]; }
    if (raw === 'undefined' || raw === '') delete a[ks[ks.length - 1]]; else a[ks[ks.length - 1]] = v;
    st.saveDraft(d); out({ set: p, to: v });
  },
  build(slug) { out(summarise(st.build(st.loadDraft(slug)))); },
  colours(slug, slot) {
    const d = st.loadDraft(slug), b = st.build(d), rows = [];
    const meshes = d.kind === 'npc' ? (b.models.length ? b.models.map((m) => m.mesh) : b.base.models.map((id) => st.osrs.mesh(id))) : [slotMesh(b, slot || 'ground').mesh];
    meshes.forEach((m, mi) => {
      const by = new Map();
      for (let f = 0; f < m.nf; f++) { const c = m.col[f]; if (!by.has(c)) by.set(c, { faces: 0, min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9], labels: new Set() }); const e = by.get(c); e.faces++;
        for (const v of [m.fa[f], m.fb[f], m.fc[f]]) { const q = [m.vx[v], m.vy[v], m.vz[v]]; for (let k = 0; k < 3; k++) { e.min[k] = Math.min(e.min[k], q[k]); e.max[k] = Math.max(e.max[k], q[k]); } if (m.vskin) e.labels.add(m.vskin[v]); } }
      for (const [c, e] of [...by].sort((a, b2) => b2[1].faces - a[1].faces)) rows.push({ model: mi, colour: c, web: hex(c), faces: e.faces, from: e.min, to: e.max, boneLabels: [...e.labels].sort((x, y) => x - y) });
    });
    out({ note: 'x: left/right, y: up is NEGATIVE (head is about -200, feet 0), z: front/back. "from"/"to" is the box each colour sits in.', colours: rows });
  },
  dye(slug, slot) {   // every shade of one colour family (by hue) to another colour, in one or all of an item's models
    const d = st.loadDraft(slug); if (d.kind !== 'item') throw new Error('dye is for items');
    const range = (v, name) => { if (typeof v !== 'string' && typeof v !== 'number') throw new Error(`give --${name} as a-b (the colours command lists each colour; its hue is colour >> 10)`); const p = String(v).split('-').map(Number); return [p[0], p.length > 1 ? p[1] : p[0]]; };
    const hue = range(flags.hue, 'hue'), entry = { hue };
    if (flags.sat !== undefined) entry.sat = range(flags.sat, 'sat');
    if (flags.grey || flags.gray) entry.to = { hue: 0, sat: 0 };
    else { if (typeof flags.to !== 'string') throw new Error('say what to dye it: --to <hue>,<saturation> (0-63, 0-7) or --grey'); const [h, sa] = flags.to.split(',').map(Number); entry.to = { hue: h, sat: sa }; }
    if (flags.scale !== undefined) entry.lightScale = +flags.scale;
    if (flags.add !== undefined) entry.lightAdd = +flags.add;
    if (typeof flags.light === 'string') entry.light = flags.light.split(',').map(Number);
    const slots = !slot || slot === 'all' ? Object.keys(d.item.models).filter((k) => d.item.models[k]) : [slot], done = [];
    for (const k of slots) { const spec = d.item.models[k]; if (!spec) throw new Error('no such model slot: ' + k); spec.edits = spec.edits || {}; if (flags.clear) spec.edits.dye = []; spec.edits.dye = (spec.edits.dye || []).concat([entry]); done.push(k); }
    st.saveDraft(d); out({ dyed: done, entry, next: `node cli.js colours ${slug} ${done[done.length - 1]}` });
  },
  labels(slug, slot) {   // where each RS3 body label of a worn model goes on the game's skeleton, and why
    const d = st.loadDraft(slug); if (d.kind !== 'item') throw new Error('labels is for items');
    const slots = (!slot || slot === 'all' ? Object.keys(d.item.models) : [slot]).filter((k) => d.item.models[k] && d.item.models[k].mode === 'armour' && (d.item.models[k].source || {}).type === 'rs3');
    if (!slots.length) throw new Error('this draft has no worn RS3 armour model' + (slot && slot !== 'all' ? ' in slot ' + slot : ''));
    if (flags.clear || typeof flags.map === 'string') {
      for (const k of slots) {
        const spec = d.item.models[k]; if (flags.clear) delete spec.labelMap;
        if (typeof flags.map === 'string') { spec.labelMap = spec.labelMap || {}; for (const pair of flags.map.split(',')) { const [from, to] = pair.split('=').map(Number); if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || to > 255) throw new Error(`"${pair}" is not <rs3 label>=<game label>`); spec.labelMap[from] = to; } }
      }
      st.saveDraft(d);
    }
    const b = st.build(d), o = { rules: 'kept = the base item uses that label; moves like N = the skeleton moves it exactly like the base item\'s label N; body table = a known RS3 body part; draft = forced by --map; bone / surface / nearest = worked out from the model (check these first when something tears)' };
    for (const k of slots) {
      const r = b.slots[k] && b.slots[k].report; if (!r || !r.labelMap) continue;
      o[k] = { forced: d.item.models[k].labelMap || null,
        labels: r.labelMap.map((row) => `${row.rs3}: ${row.vertices} points, x ${row.box.min[0]}..${row.box.max[0]}, height ${-row.box.max[1]}..${-row.box.min[1]} -> ` + row.to.map((t) => `${t.label} x${t.vertices} [${t.how}${t.like !== undefined ? ' ' + t.like : ''}]`).join(', ')),
        stretch: { worst: r.after.worst, over: r.after.over, pastTheBaseItemsLimit: r.beyondLimit, ofThoseLeftWholeOnPurpose: r.wholeBeyond || 0, limit: r.limit } };
    }
    out(o);
  },
  recolour(slug, from, to) {
    const d = st.loadDraft(slug), f = colourArg(from), t = colourArg(to);
    const compose = (pairs) => { const o = pairs.map((p) => (p[1] === f ? [p[0], t] : p.slice())), at = o.findIndex((p) => p[0] === f); if (at >= 0) o[at][1] = t; else o.push([f, t]); return o.filter((p) => p[0] !== p[1]); };
    if (d.kind === 'item') d.item.recolor = compose(d.item.recolor || []);
    else { const base = st.osrs.npc(d.npc.baseNpcId) || { recolorFrom: [], recolorTo: [] }, cur = d.npc.fields.recolorFrom ? d.npc.fields.recolorFrom.map((x, i) => [x, d.npc.fields.recolorTo[i]]) : base.recolorFrom.map((x, i) => [x, base.recolorTo[i]]); const o = compose(cur); d.npc.fields.recolorFrom = o.map((p) => p[0]); d.npc.fields.recolorTo = o.map((p) => p[1]); }
    st.saveDraft(d); out({ swapped: f, for: t, web: hex(t) });
  },
  paint(slug, slot) {
    const d = st.loadDraft(slug), b = st.build(d), colour = colourArg(flags.colour);
    let spec, mesh;
    if (d.kind === 'npc') { if (!d.npc.models) d.npc.models = b.base.models.map((id) => ({ source: { type: 'osrs', model: id } })); const i = +(slot || 0); spec = d.npc.models[i]; mesh = (st.build(d).models[i] || {}).mesh; if (!mesh) throw new Error('no such NPC model index ' + slot); }
    else { spec = d.item.models[slot]; mesh = slotMesh(b, slot).mesh; }
    const pick = [];
    const box = typeof flags.box === 'string' ? flags.box.split(',').map(Number) : null, label = flags.label !== undefined ? +flags.label : null, where = flags.where !== undefined ? colourArg(flags.where) : null, faces = typeof flags.faces === 'string' ? new Set(flags.faces.split(',').map(Number)) : null;
    if (!box && label === null && where === null && !faces) throw new Error('say what to paint: --box, --label, --where or --faces');
    for (let f = 0; f < mesh.nf; f++) {
      const vs = [mesh.fa[f], mesh.fb[f], mesh.fc[f]];
      if (faces && !faces.has(f)) continue;
      if (where !== null && mesh.col[f] !== where) continue;
      if (label !== null && !(mesh.vskin && vs.every((v) => mesh.vskin[v] === label))) continue;
      if (box) { const c = [0, 1, 2].map((k) => vs.reduce((s, v) => s + [mesh.vx[v], mesh.vy[v], mesh.vz[v]][k], 0) / 3); if (c[0] < Math.min(box[0], box[3]) || c[0] > Math.max(box[0], box[3]) || c[1] < Math.min(box[1], box[4]) || c[1] > Math.max(box[1], box[4]) || c[2] < Math.min(box[2], box[5]) || c[2] > Math.max(box[2], box[5])) continue; }
      pick.push(f);
    }
    spec.edits = spec.edits || {}; if (!spec.edits.paint || spec.edits.paint.faces !== mesh.nf) spec.edits.paint = { faces: mesh.nf, list: [] };
    const map = new Map(spec.edits.paint.list); for (const f of pick) map.set(f, colour); spec.edits.paint.list = [...map];
    st.saveDraft(d); out({ painted: pick.length, colour, web: hex(colour), of: mesh.nf });
  },
  render(target) {
    if (typeof flags.out !== 'string') throw new Error('give --out <file.png>');
    const yaw = flags.yaw !== undefined ? +flags.yaw : null; let tiles = [], cols = 1, note = '';
    const ground = (mesh) => { const t = [2.5, 0.6, 4.2, 5.6].map((y) => R.render(mesh, { yaw: yaw === null ? y : yaw + y, pitch: 0.45, size: 300, hdKind: 'scenery' })); cols = 4; return t; };   // from above (a negative pitch looks up at its underside, as these pictures did until 28 Nov 2026)
    if (target.startsWith('npc:')) {
      // any NPC: the cache's, a boss bundle's or a custom one, drawn with the light its own row gives it
      const def = st.npcDef(+target.slice(4)); if (!def) throw new Error(`NPC ${target.slice(4)} is not in the game`);
      const light = st.npcLight(def), mesh = Model.merge(def.models.map((id) => { const m = Model.clone(st.meshFor(id)); (def.recolorFrom || []).forEach((f, i) => Model.recolor(m, f, def.recolorTo[i])); return id >= 1000000 ? m : st.builder.bake(m); }));
      const G = Anim.groups(mesh.vskin, mesh.nv), P0 = Anim.positions(mesh), b = Model.bounds(mesh), centre = [0, (b.min[1] + b.max[1]) / 2, 0];
      const want = typeof flags.poses === 'string' || typeof flags.poses === 'number' ? String(flags.poses).split(',').map((x) => +x.split(':')[0]) : [def.idleSeq, def.walkSeq];
      for (const seq of want) { const a = st.osrs.animation(seq); if (!a) continue; for (const k of [0, 0.34, 0.67]) { const fr = a.frames[Math.floor(k * a.frames.length)] || []; tiles.push(R.render(mesh, { positions: Anim.apply(P0.slice(), G, fr), yaw: yaw === null ? 2.5 : yaw, pitch: -0.15, size: 300, centre, ambient: light.ambient, contrast: light.contrast })); } }
      cols = 3; note = `one row per animation (${want.join(', ')}) at the start, a third and two thirds through; lit as the game lights this NPC (ambient ${light.ambient}, contrast ${light.contrast})`;
    } else {
      let mesh, wear, heat = null, slot = flags.slot || 'ground';
      if (target.startsWith('item:')) {
        const id = +target.slice(5), custom = st.server.item(id), def = custom ? null : st.osrs.item(id), base = custom ? st.osrs.item(custom.baseItemId) : def;
        const field = { ground: 'model', male: 'maleModel', female: 'femaleModel' }[slot], v = custom ? (custom.objType[field] !== undefined ? custom.objType[field] : base[field]) : def[field];
        mesh = v >= 1000000 ? Model.decode(fs.readFileSync(st.server.modelFile(custom.models[v]))) : st.osrs.mesh(v); wear = base;
        if (flags.heat && slot !== 'ground') heat = st.builder.testWorn(st.builder.bake(Model.clone(mesh)), base, slot === 'female').perFace;
      } else { const d = st.loadDraft(target), b = st.build(d), s = slotMesh(b, slot); mesh = s.mesh; wear = b.base; if (flags.heat && s.report) heat = s.report.perFace; (b.row.objType.recolorFrom || []).forEach((f, i) => Model.recolor(mesh, f, b.row.objType.recolorTo[i])); }
      st.builder.bake(mesh);
      if (slot === 'ground') tiles = ground(mesh);
      else {
        // --with other-draft[,more]: worn together (a top with its bottoms), so the joins between them can be checked
        const others = typeof flags.with === 'string' ? flags.with.split(',').map((slug) => { const ob = st.build(st.loadDraft(slug.trim())), os = slotMesh(ob, slot), om = os.mesh; (ob.row.objType.recolorFrom || []).forEach((f, i) => Model.recolor(om, f, ob.row.objType.recolorTo[i])); st.builder.bake(om); return { mesh: om, wear: { wearPos: ob.base.wearPos, wearPos2: ob.base.wearPos2, wearPos3: ob.base.wearPos3 } }; }) : [];
        const view = { others, size: flags.size ? +flags.size : 300, zoom: flags.zoom ? +flags.zoom : 1, pitch: flags.pitch !== undefined ? +flags.pitch : undefined, centre: typeof flags.centre === 'string' ? flags.centre.split(',').map(Number) : undefined };
        const poses = parsePoses(flags.poses); tiles = wornTiles(mesh, { wearPos: wear.wearPos, wearPos2: wear.wearPos2, wearPos3: wear.wearPos3 }, slot === 'female', poses, yaw === null ? [5.7, 2.6] : String(flags.yaw).split(',').map(Number), heat, view); cols = poses.length; note = `columns: ${poses.map((p) => p.join(':')).join(' ')} (animation:frame); rows: ${yaw === null ? 'front, back' : 'one per --yaw'}`; }
    }
    fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
    fs.writeFileSync(flags.out, R.sheet(tiles, cols)); out({ wrote: path.resolve(flags.out), tiles: tiles.length, note });
  },
  diagnose(kind, id) {
    if (kind === 'npc') {
      const def = st.osrs.npc(+id); if (!def) throw new Error('no such NPC');
      const mesh = Model.merge(def.models.map((m) => st.osrs.mesh(m)).filter(Boolean)), cd = st.server.readJson(st.server.files.combat, {}), extra = ((cd.npcs || {})[String(id)] || {}).anims || {};
      const seqs = [...new Set([def.idleSeq, def.walkSeq, def.runSeq, extra.attack, extra.block, extra.death].filter((v) => Number.isInteger(v) && v >= 0))], rig = new S.Rig(st.osrs, seqs, { anyBase: true });
      const r = S.measureModel(mesh, rig.frames); delete r.perFace; delete r.growth; return out(Object.assign({ npc: def.name, animations: rig.seqs }, r));
    }
    const custom = st.server.item(+id), ref = custom ? st.osrs.item(custom.baseItemId) : st.osrs.item(+id), res = { item: custom ? custom.objType.name : ref.name, reference: ref.name };
    for (const sex of ['male', 'female']) { const field = sex === 'male' ? 'maleModel' : 'femaleModel', v = custom ? (custom.objType[field] !== undefined ? custom.objType[field] : ref[field]) : ref[field]; if (!(v >= 0)) continue;
      const mesh = v >= 1000000 ? Model.decode(fs.readFileSync(st.server.modelFile(custom.models[v]))) : st.osrs.mesh(v); if (!mesh.vskin) continue; const t = st.builder.testWorn(st.builder.bake(mesh), ref, sex === 'female'); delete t.perFace; delete t.before; res[sex] = { thisItem: t.after, reference: t.reference, pivotProblems: t.pivots.filter((p) => p.problem), labels: Model.labelCounts(mesh) }; }
    out(res);
  },
  /** An NPC as the game client builds it (it joins vertices on one spot and drops unused ones), through its animations. */
  gamecheck(kind, id) { out(gameReport(+id, false)); },
  gamefix(kind, ...ids) {
    if (!ids.length) throw new Error('give at least one NPC id');
    const reports = ids.map((id) => gameReport(+id, true)), files = reports.flatMap((r) => r._files);
    for (const r of reports) delete r._files;
    if (!files.length) return out({ reports, note: 'Nothing to repair: the game builds these exactly as their files describe.' });
    // every file in one go, so the server restarts once
    const res = st.porter.writeModels(`gamefix ${reports.filter((r) => r.repairs.length).map((r) => r.npc).join(' and ')}`, files, { write: !!flags.write, id: +ids[0] });
    out({ reports, write: res });
    if (!res.ok) process.exitCode = 2;
  },
  anim(action, ...rest) {
    const kit = st.anim, ticks = (v) => { const m = /^([\d.]+)s$/.exec(String(v)); const t = m ? Math.round(+m[1] * 50) : +v; if (!Number.isFinite(t) || t < 0) throw new Error(`"${v}" is not a time (ticks of 20 ms, or seconds like 0.5s)`); return t; };
    const joint = (controls, token) => {
      if (/^\d+$/.test(token)) { const c = controls.find((x) => x.id === +token); if (!c) throw new Error(`joint ${token} moves nothing on this model (see: anim joints)`); return c; }
      const q = token.toLowerCase().replace(/[_-]/g, ' '), all = controls.filter((x) => x.name.toLowerCase().includes(q)), exact = all.filter((x) => x.name.toLowerCase() === q), first = all.filter((x) => !x.extra), hits = exact.length ? exact : first.length ? first : all, rot = hits.filter((x) => x.kind === 'rotate');
      const pick = rot.length === 1 ? rot : hits; if (pick.length !== 1) throw new Error(pick.length ? `"${token}" matches several joints: ${pick.map((x) => `${x.id} ${x.name}`).join('; ')}` : `no joint called "${token}" (see: anim joints)`);
      return pick[0];
    };
    if (action === 'list') { const q = rest.join(' ').toLowerCase(); return out(st.osrs.customSeqIds().map((id) => { const a = st.osrs.animation(id); return { id, name: a.name || '', frames: a.frames.length, seconds: +(a.delays.reduce((x, y) => x + y, 0) * 0.02).toFixed(2), skeleton: a.baseId, copiesSettingsOf: a.template, skeletal: a.skeletal !== -1 || undefined }; }).filter((r) => !q || String(r.id) === q || r.name.toLowerCase().includes(q))); }
    if (action === 'joints') { const tg = kit.target(rest[0] || 'player'); return out({ madeFor: tg.name, skeleton: tg.baseId, note: 'Rotate values are degrees: x swings forward/back, y twists around the upright axis, z tilts sideways. Model space: x left/right, y up is NEGATIVE, z front/back.',
      joints: kit.controls(tg).filter((c) => flags.all || (c.known && !c.extra) || tg.baseId !== 0).map((c) => ({ id: c.id, name: c.name, kind: c.kind, movesVertices: c.moves, shareOfModel: c.share + '%', turnsAround: c.pivotAt, middleOfWhatItMoves: c.centre, where: c.where })) }); }
    if (action === 'new') { const name = rest.join(' '); if (!name) throw new Error('give the animation a name'); const d = st.draftAnim(name, { for: typeof flags.for === 'string' ? flags.for : 'player', from: flags.from !== undefined ? +flags.from : undefined, template: flags.template !== undefined ? +flags.template : undefined, loop: !!flags.loop }); st.saveDraft(d); return out({ created: d.slug, madeFor: d.anim.for, keys: d.anim.keys.length, copiesSettingsOf: d.anim.template, next: `node cli.js anim key ${d.slug} 0.4s "right arm"=0,0,-80` }); }
    const d = st.loadDraft(rest[0]); if (d.kind !== 'anim') throw new Error(`"${rest[0]}" is not an animation draft`);
    if (action === 'keys') return out(d.anim.keys.slice().sort((a, b) => a.t - b.t).map((k) => ({ time: k.t, seconds: +(k.t * 0.02).toFixed(2), joints: Object.keys(k.pose).length, pose: k.pose })));
    if (action === 'key') {
      const t = ticks(rest[1]), controls = kit.controls(kit.target(d.anim.for)); let k = d.anim.keys.find((x) => x.t === t); if (!k) { k = { t, pose: {} }; d.anim.keys.push(k); }
      const set = [];
      for (const part of rest.slice(2)) { const at = part.lastIndexOf('='); if (at < 0) throw new Error(`"${part}" should look like joint=x,y,z`); const c = joint(controls, part.slice(0, at)), v = part.slice(at + 1).split(',').map(Number); if (v.length !== 3 || !v.every(Number.isFinite)) throw new Error(`"${part}": give three numbers x,y,z`); k.pose[c.id] = v; set.push(`${c.name} (${c.id}) = ${v.join(', ')}`); }
      d.anim.keys.sort((a, b) => a.t - b.t); st.saveDraft(d); return out({ key: t, seconds: +(t * 0.02).toFixed(2), set, keys: d.anim.keys.length });
    }
    if (action === 'nokey') { const t = ticks(rest[1]), k = d.anim.keys.find((x) => x.t === t); if (!k) throw new Error(`no key at ${t}`); if (rest[2]) { const c = joint(kit.controls(kit.target(d.anim.for)), rest[2]); delete k.pose[c.id]; } else d.anim.keys = d.anim.keys.filter((x) => x !== k); st.saveDraft(d); return out({ removed: rest[2] || 'key', at: t }); }
    if (action === 'render') {
      if (typeof flags.out !== 'string') throw new Error('give --out <file.png>');
      const b = st.build(d), tg = b.target, m = tg.mesh, G = Anim.groups(m.vskin, m.nv), P0 = Anim.positions(m), bb = Model.bounds(m), total = b.ticks;
      const times = typeof flags.times === 'string' ? flags.times.split(',').map(ticks) : [0, 1, 2, 3, 4, 5, 6, 7].map((i) => Math.round(i * (d.anim.keys.length ? d.anim.keys[d.anim.keys.length - 1].t : 0) / 7));
      const yaw = flags.yaw !== undefined ? +flags.yaw : 5.9, tiles = times.map((t) => R.render(m, { positions: Anim.apply(P0.slice(), G, kit.poseOps(tg, kit.poseAt(d.anim, t))), yaw, pitch: -0.1, size: 300, centre: [0, (bb.min[1] + bb.max[1]) / 2, 0], scale: 240 / Math.max(bb.max[1] - bb.min[1], bb.max[0] - bb.min[0]), hideFace: tg.baseId === 0 ? (f) => m.vy[m.fa[f]] > 2 && m.vy[m.fb[f]] > 2 && m.vy[m.fc[f]] > 2 : null }));
      fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true }); fs.writeFileSync(flags.out, R.sheet(tiles, Math.min(8, tiles.length)));
      return out({ wrote: path.resolve(flags.out), times, note: `one tile per time (ticks), left to right; the whole animation is ${total} ticks`, problems: b.problems, warnings: b.warnings });
    }
    throw new Error('anim: use list, joints, new, key, nokey, keys or render');
  },
  rs3npcRebuild(action, id) {   // "rs3npc rebuild": reached through rs3npc below
    if (action !== 'rebuild') throw new Error('use: rs3npc rebuild <npc id> --model <rs3 model id>');
    const def = st.npcDef(+id); if (!def) throw new Error(`NPC ${id} is not in the game`);
    if (flags.model === undefined) throw new Error('give --model <rs3 model id> (the RS3 model this NPC was ported from)');
    const custom = def.models.filter((m) => m >= 1000000), files = st.server.customModels();
    if (custom.length !== 1 || def.models.length !== 1) throw new Error('this command rebuilds NPCs that are one custom model (ported bosses)');
    const anims = st.npcAnimations(def), { buildNpcFromRs3 } = require('./lib/npcport');
    const before = gameReport(+id, false).inGameNow;
    const plates = flags.plates === 'auto' ? 'auto' : flags.plates === 'off' ? false : undefined;
    const r = buildNpcFromRs3(st, { model: +flags.model, seqs: anims.seqs, maxTris: flags.tris ? +flags.tris : 3500, plateLimit: flags.limit ? +flags.limit : 1.3, plates });
    if (typeof flags.out === 'string') {   // a picture of it in a spread of its own animation frames, front and back
      const m = Model.merge([Model.clone(r.mesh)]), G = Anim.groups(m.vskin, m.nv), P0 = Anim.positions(m), b = Model.bounds(m), tiles = [], poses = [];
      for (const sid of anims.seqs.slice(0, 6)) { const a = st.osrs.animation(sid); poses.push([sid, Math.floor(a.frames.length * 0.4)]); }
      for (const yaw of [5.9, 2.75]) for (const [sid, fi] of poses) tiles.push(R.render(m, { positions: Anim.apply(P0.slice(), G, st.osrs.animation(sid).frames[fi]), yaw, pitch: -0.1, size: 300, centre: [0, (b.min[1] + b.max[1]) / 2, 0], scale: 250 / Math.max(b.max[1] - b.min[1], b.max[0] - b.min[0]) }));
      fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true }); fs.writeFileSync(flags.out, R.sheet(tiles, poses.length));
    }
    const res = st.porter.writeModels(`rebuild ${def.name} from RS3 model ${flags.model}`, [{ rel: files[String(custom[0])], bytes: r.bytes, modelId: custom[0] }], { write: !!flags.write, id: +id });
    out({ npc: def.name, id: +id, rs3Model: +flags.model, inGameBefore: before && before.worstStretch ? { worstStretch: before.worstStretch, typical95: before.typical95, facesGrowingOver6Units: before.facesGrowingOver6Units, largestGrowthUnits: before.largestGrowthUnits, pivotsWithNoVertices: before.pivotsWithNoVertices } : before, rebuilt: r.report, picture: typeof flags.out === 'string' ? path.resolve(flags.out) : undefined, write: res });
    if (!res.ok) process.exitCode = 2;
  },
  rs3(action, id) {
    if (action === 'npc' && id !== undefined) {   // an RS3 NPC as its own definition has it: what a boss recipe starts from
      if (!/^\d+$/.test(String(id))) return out({ search: id, found: st.rs3.searchNpcs([id].concat(args.slice(2)).join(' ')), read: 'give one of these ids to "rs3 npc <id>"' });
      const def = st.rs3.npc(+id); if (!def) throw new Error(`RS3 NPC ${id} is not in the cache`);
      const { Rs3Anims } = require('./lib/rs3anim'), A = new Rs3Anims(st.rs3), set = st.rs3.bas(def.bas);
      const info = (seq) => { if (!(seq >= 0)) return null; try { const i = A.info(seq); return i ? { id: seq, kind: i.kind, frames: i.frames, seconds: i.seconds, skeleton: i.skeleton, canConvert: i.kind === 'legacy', note: i.note } : { id: seq, note: 'not in the cache' }; } catch (e) { return { id: seq, kind: 'unreadable', canConvert: false, note: e.message }; } };
      const models = def.models.map((m) => { try { const d = st.rs3.model(m), tris = d.meshes.reduce((n, x) => n + (x.material >= 0 && !x.hidden ? x.tris.length / 3 : 0), 0); return { model: m, points: d.vc, visibleTriangles: tris, read: tris ? 'drawn' : 'nothing to draw: hidden triangles only (joint markers or particle anchors). Port it WITH the others, as a list' }; } catch (e) { return { model: m, error: e.message }; } });
      const r = { npc: def.id, name: def.name, models, size: def.size, scale: def.scaleXZ === def.scaleY ? def.scaleXZ : [def.scaleXZ, def.scaleY], ambient: def.ambient, contrast: def.contrast, combatLevel: def.combat, options: def.options.filter(Boolean), recolour: def.recolor.length ? def.recolor : undefined,
        animationSet: def.bas, stand: set ? info(set.stand) : null, walk: set ? info(set.walk) : null, run: set ? info(set.run) : null, turn: set && set.turn.length ? set.turn.map(info) : undefined,
        standsOtherWays: set && set.standExtra.length ? set.standExtra : undefined, turnsInto: def.morph ? def.morph.ids.filter((v) => v >= 0) : undefined,
        complete: def.complete === true && def.stoppedAt === undefined, stoppedAt: def.stoppedAt,
        read: [`In a boss recipe: "model": { "rs3": ${models.length > 1 ? JSON.stringify(def.models) : def.models[0]} }; fields size ${def.size}, widthScale / heightScale ${def.scaleXZ} / ${def.scaleY} (128 is as modelled), ambient ${def.ambient}, contrast ${def.contrast}.`,
          'Its stand, walk and run are proven by this set. Every other animation on the same skeleton: "rs3anim skeleton <skeleton> --groups <sequence id divided by 128, and its neighbours>". What each of those is FOR is not in the cache: take it from the RS3 server\'s code or a recording, never by eye.',
          'Other forms of the same creature (rooted, freed, a phase) are usually the next ids: "rs3 npc <id - 3> ... <id + 3>".'] };
      return out(r);
    }
    if (action !== 'look' || id === undefined) throw new Error('use: rs3 look <rs3 model id | id+id> [--out file.png]\n     rs3 npc <rs3 npc id | words of its name>');
    const which = String(id).includes('+') ? String(id).split('+').map(Number) : +id;
    const { describeMeshes, shadeFaces } = require('./lib/rs3shade'), { convert } = require('./lib/convert'), m = st.rs3.model(which);
    const tone = typeof flags.tone === 'string' ? JSON.parse(flags.tone) : undefined;
    const r = { model: which, points: m.vc, parts: describeMeshes(st.rs3, m, { tone }), read: 'materialSays is what the cache says about see-through. treatedAs is what a port would do. A part with leftOut > 0 on an opaque material would be a bug.' };
    if (typeof flags.out === 'string') { const sh = shadeFaces(st.rs3, m, { tone }).filter((f) => f.cover >= 0.5), ref = convert(st.rs3, m, { faceData: { faces: sh.map((f) => f.v), cols: sh.map((f) => f.colour), alphas: sh.map(() => 0), meshOf: sh.map((f) => f.mesh) }, label: 0 }).mesh;
      const b = Model.bounds(ref), c = [0, (b.min[1] + b.max[1]) / 2, 0], sc = 430 / Math.max(b.max[1] - b.min[1], b.max[0] - b.min[0], b.max[2] - b.min[2]);
      fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true }); fs.writeFileSync(flags.out, R.sheet([0, 1.57, 3.14, 4.71].map((yaw) => R.render(ref, { yaw, pitch: -0.1, size: 480, centre: c, scale: sc })), 4)); r.picture = flags.out + ' (front, side, back, side)'; }
    out(r);
  },
  pets(...words) { out(st.pets(words.join(' '))); },
  rs3npc(action, id) {   // the app's "RS3 NPCs" and "RS3 pets" tabs from the command line (lib/rs3boss.js)
    const B = require('./lib/rs3boss'), words = [id].concat(args.slice(2)).filter((v) => v !== undefined).join(' ');
    const counts = (pets) => { const r = B.npcList(st, { limit: 1, pets }); return r.ready ? Object.assign({ all: r.named }, Object.fromEntries(r.sections.map((x) => [x.title, x.count]))) : null; };
    if (action === 'rebuild') return commands.rs3npcRebuild(action, id);   // an NPC already in the game, rebuilt from its RS3 model
    if (action === 'look' || action === 'port') return commands.rs3boss(action, id);
    if (action === 'survey') { const t = Date.now(); let r; do { r = B.buildSurvey(st, 5000); } while (!r.ready && Date.now() - t < (+flags.seconds || 150) * 1000);
      return out(Object.assign({}, r, r.ready ? { npcs: counts(false), pets: counts(true) } : {}, { read: r.ready ? 'ready: every named RS3 NPC is sorted (workspace/cache/rs3-npc-survey-<cache>.json)' : 'not finished: run the same command again, it carries on where it stopped' })); }
    if (action === 'list') return out(B.npcList(st, { q: words, pets: !!flags.pets, group: typeof flags.group === 'string' ? flags.group : '', offset: +flags.offset || 0, limit: +flags.limit || 40 }));
    throw new Error('use: rs3npc survey\n     rs3npc list [words | id] [--pets] [--group works] [--offset n] [--limit 40]\n     rs3npc look | port <rs3 npc id | name>\n     rs3npc rebuild <npc id> --model <rs3 model id>');
  },
  rs3boss(action, id) {   // the app's "RS3 bosses" tab from the command line (lib/rs3boss.js)
    const B = require('./lib/rs3boss'), words = [id].concat(args.slice(2)).filter((v) => v !== undefined).join(' ');
    if (action === 'index') { const t = Date.now(); let r; do { r = B.buildIndex(st, 5000); } while (!r.ready && Date.now() - t < (+flags.seconds || 150) * 1000);
      return out(Object.assign(r, { read: r.ready ? 'ready: every RS3 animation is filed under the skeleton it moves' : 'not finished: run the same command again, it carries on where it stopped' })); }
    if (action === 'list') return out(B.list(st, words));
    if (action === 'build') {   // every listed boss built once and kept, so the app opens each one at once
      const t = Date.now(), all = { built: [], failed: [] }; let r;
      do { r = B.buildViews(st, 20000); all.built.push(...r.built); all.failed.push(...r.failed); } while (r.left && !r.failed.length && Date.now() - t < (+flags.seconds || 140) * 1000);
      return out(Object.assign(all, { left: r.left, read: r.left ? 'not finished: run the same command again, it carries on where it stopped' : 'every listed boss that can be shown is built and kept (workspace/cache/rs3boss-<cache>/)' }));
    }
    if (!['look', 'port'].includes(action) || id === undefined) throw new Error('use: rs3boss list [words of a name]\n     rs3boss index\n     rs3boss build\n     rs3boss look <rs3 npc id | name> [--out sheet.png] [--only a,b] [--attack seq] [--death seq]\n     rs3boss port <rs3 npc id | name> [--name "Name in game"] [--only a,b] [--attack seq] [--death seq] [--write]');
    let npc = +id;
    if (!/^\d+$/.test(String(id))) { const found = B.list(st, words), exact = found.filter((f) => f.name.toLowerCase() === words.toLowerCase()); if (exact.length === 1 || found.length === 1) npc = (exact[0] || found[0]).id; else return out({ search: words, found, read: found.length ? 'more than one RS3 NPC has that name: give the id' : 'no RS3 NPC is called that' }); }
    const nums = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).split(',').map(Number).filter(Number.isInteger) : undefined);
    const opt = { only: nums(flags.only), attack: flags.attack !== undefined && flags.attack !== true ? +flags.attack : undefined, death: flags.death !== undefined && flags.death !== true ? +flags.death : undefined, name: typeof flags.name === 'string' ? flags.name : undefined };
    if (action === 'port') { const r = B.port(st, npc, Object.assign(opt, { write: !!flags.write, restart: flags['no-restart'] ? false : undefined, again: !!flags.again })); if (!flags.full) { r.notes = r.notes.slice(0, 12); } out(r); if (!r.ok) process.exitCode = 2; return; }
    const d = B.describe(st, npc);
    if (!d.convertible || flags.brief) return out(d);
    const pv = B.preview(st, npc, opt), sum = B.summary(pv);
    if (typeof flags.out === 'string' && pv.plan.model) {   // row 1: standing, four sides; then one row per animation at 20%, 45%, 70% and 95% of its length, in its own light
      const game = Model.merge([Model.clone(pv.plan.model.mesh)]), b = Model.bounds(game), c = [0, (b.min[1] + b.max[1]) / 2, 0], size = +flags.size || 340, sc = 0.8 * size / Math.max(b.max[1] - b.min[1], b.max[0] - b.min[0], b.max[2] - b.min[2]);
      const light = { ambient: sum.view.ambient, contrast: sum.view.contrast / 5 }, view = (yaw, pos) => R.render(game, { positions: pos, yaw, pitch: -0.1, size, centre: c, scale: sc, ambient: light.ambient, contrast: light.contrast });
      const G = Anim.groups(game.vskin, game.nv), P0 = Anim.positions(game), tiles = [5.9, 0.5, 2.75, 3.6].map((y) => view(y));
      const want = typeof flags.poses === 'string' ? flags.poses.split(',').map(Number) : sum.animations.slice(0, +flags.rows || 5).map((a) => a.rs3), shown = [];
      for (const seq of want) { const a = B.animation(pv, seq); if (!a) continue; shown.push(seq); for (const k of [0.2, 0.45, 0.7, 0.95]) tiles.push(view(5.9, Anim.apply(P0.slice(), G, a.frames[Math.min(a.frames.length - 1, Math.floor(a.frames.length * k))]))); }
      fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true }); fs.writeFileSync(flags.out, R.sheet(tiles, 4));
      sum.picture = `${flags.out}: row 1 standing from four sides, then RS3 animations ${shown.join(', ')} at 20%, 45%, 70% and 95% of their length`;
    }
    if (!flags.full) sum.notes = sum.notes.slice(0, 12);
    out(Object.assign({ rs3: { npc: d.npc, name: d.name, models: d.models, skeleton: d.skeleton, transforms: d.transforms, animationsOnSkeleton: d.onSkeleton, listed: d.listed, cannot: d.cannot, inGame: d.inGame, portedFromHere: d.saved } }, sum));
  },
  rs3anim(action, ...ids) {
    const { Rs3Anims } = require('./lib/rs3anim'), A = new Rs3Anims(st.rs3);
    if (action === 'info') return out(ids.map((id) => { try { return A.info(+id) || { id: +id, kind: null, note: 'not in the cache' }; } catch (e) { return { id: +id, kind: 'unreadable', note: e.message }; } }));
    if (action === 'skeleton') { if (typeof flags.groups !== 'string') throw new Error('give --groups a,b (sequence groups = sequence id divided by 128, rounded down)'); return out(A.onSkeleton(+ids[0], flags.groups.split(',').map(Number))); }
    throw new Error('use: rs3anim info <id> [more]   or   rs3anim skeleton <id> --groups a,b');
  },
  hd(action) {
    const HD = require('./ui/hd.js');
    if (action === 'lights') {
      const rgb = (c) => `(${c.join(', ')})`;
      return out({ areas: HD.ENVIRONMENTS.map((r) => `${r[0]}: ambient ${r[1]} ${rgb(r[2])}, sun ${r[3]} ${rgb(r[4])}, sun pitch ${r[5]} yaw ${r[6]}`),
        read: 'the first is the default: every area without a row of its own (most of the surface, and the custom arenas). Pitch -128 yaw 55 is the outdoor sun, 260 / 10 the light of caves and rooms, almost straight down. Give a name to --hd-light',
        renderers: HD.RENDERERS.map((r) => `${r[0]}: ${r[1]}`) });
    }
    throw new Error('use: hd lights      (and --hd on any command that draws a model)');
  },
  skeletal(action, group, seq) {
    const K = require('./lib/skeletalcheck');
    if (!action || action === 'list') return out(K.list(st));
    if (action === 'check') { const r = K.check(st, group, { model: flags.model, client: flags.client }); out(r); if (r.verdict !== 'works') process.exitCode = 2; return; }
    if (action === 'look') { const r = K.look(st, group, seq, { model: flags.model, client: flags.client, out: flags.out, frames: flags.frames, count: flags.count, cols: flags.cols, size: flags.size, yaw: flags.yaw, pitch: flags.pitch, room: flags.room }); out(r); if (!r.ok) process.exitCode = 2; return; }
    throw new Error('use: skeletal list   |   skeletal check <group>   |   skeletal look <group> <sequence> [--count 16] [--frames 0,10,20] [--out sheet.png]');
  },
  area(action, where) {
    if (action === 'port' && where) {   // a whole RS3 map square into the game, from a recipe: dry run unless --write
      const { plan } = require('./lib/areaport'), recipe = JSON.parse(fs.readFileSync(where, 'utf8')), p = plan(st, recipe, { dir: path.dirname(path.resolve(where)), pictureMax: flags.max !== undefined ? +flags.max : undefined });
      if (typeof flags.out === 'string' && !p.report.problems.length) { fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true }); fs.writeFileSync(flags.out, p.picture(flags.scale ? +flags.scale : 2)); p.report.picture = `${flags.out}: the floor as it will be painted and the scenery from above (parts higher than ${flags.max !== undefined ? flags.max : 400} units left out); tiles you cannot walk on are hatched red`; }
      if (typeof flags.view === 'string' && !p.report.problems.length) {   // as the game will draw it, from the south at an angle
        const num = (v, d) => (v === undefined || v === true ? d : +v);
        fs.mkdirSync(path.dirname(path.resolve(flags.view)), { recursive: true });
        fs.writeFileSync(flags.view, p.view({ yaw: num(flags.yaw, 0), pitch: num(flags.pitch, 0.85), size: num(flags.size, 1200), scale: flags.zoom ? num(flags.size, 1200) / (50 * 128) * +flags.zoom : undefined, at: typeof flags.at === 'string' ? flags.at.split(',').map(Number) : undefined }));
        p.report.view = `${flags.view}: the floor and the scenery as the game will draw them, from the south (--yaw turns, --pitch tilts: 0.85 is the usual game camera, 0.3 looks along the floor; --zoom, --at x,y)`;
      }
      if (typeof flags.extras === 'string' && !p.report.problems.length) {   // the objects the fight puts down itself: one row each, three sides, beside a one-tile square of floor
        const names = Object.keys(p.extras), tiles = [];
        for (const symbol of names) {
          const f = p.files.find((x) => x.rel === `data/models/${recipe.models}/x-${symbol}.dat`); if (!f) continue;
          const mesh = Model.decode(new Uint8Array(f.data));
          // a grey square, one tile (128 units) each way, under it: how big the thing is, and where the floor is
          const verts = []; for (let i = 0; i < mesh.nv; i++) verts.push([mesh.vx[i], mesh.vy[i], mesh.vz[i]]);
          const faces = [], cols = [], alphas = []; for (let i = 0; i < mesh.nf; i++) { faces.push([mesh.fa[i], mesh.fb[i], mesh.fc[i]]); cols.push(mesh.col[i]); alphas.push(mesh.alpha ? mesh.alpha[i] : 0); }
          const base = verts.length; verts.push([-64, 0, -64], [64, 0, -64], [64, 0, 64], [-64, 0, 64]);
          for (const t of [[0, 1, 2], [0, 2, 3], [0, 2, 1], [0, 3, 2]]) { faces.push(t.map((k) => base + k)); cols.push(Model.rgbToHsl(120, 120, 120)); alphas.push(0); }
          const shown = Model.fromArrays(verts, faces, cols, { alpha: alphas }), b = Model.bounds(shown), c = [0, (b.min[1] + b.max[1]) / 2, 0], sc = 250 / Math.max(160, b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
          for (const yaw of [0.6, 2.2, 3.8]) tiles.push(R.render(shown, { yaw, pitch: 0.5, size: 300, centre: c, scale: sc, ambient: 55, contrast: 60 }));   // from above, as a player sees it
        }
        if (tiles.length) { fs.mkdirSync(path.dirname(path.resolve(flags.extras)), { recursive: true }); fs.writeFileSync(flags.extras, R.sheet(tiles, 3)); p.report.extrasPicture = `${flags.extras}: one row for each extra, top to bottom ${names.join(', ')}; the grey square under each is one tile of floor`; }
      }
      const w = p.report.problems.length ? { ok: false, written: false, problems: p.report.problems } : st.porter.writeSet(recipe.name, p.files, { write: !!flags.write, restart: flags['no-restart'] ? false : undefined });
      if (w.files && !flags.files) { const n = w.files.length, same = w.files.filter((f) => f.unchanged).length; w.files = `${n} files (${same} unchanged, ${w.files.filter((f) => !f.replaces).length} new); --files lists them`; }
      out(Object.assign({}, p.report, { write: w })); if (!w.ok) process.exitCode = 2; return;
    }
    if (action === 'check' && where) {   // a place already in the game, read back the way the server and the client read it
      const K = require('./lib/areacheck'), r = K.check(st, +where, { plane: flags.plane, seconds: flags.seconds ? +flags.seconds : undefined, search: flags['no-search'] ? false : undefined });
      if (typeof flags.out === 'string' && r.walkMap) { fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true }); fs.writeFileSync(flags.out, K.picture(r, flags.scale ? +flags.scale : 8)); r.picture = `${flags.out}: the square from above, north up. Green: you can walk and click there. Red: you can walk there but there is no floor to click. Grey: floor you cannot walk on. Yellow dots: objects standing on the tile`; }
      delete r.walkMap; delete r.floorMap; if (!flags.placements) delete r.placements;
      out(r); if (r.problems.length) process.exitCode = 2; return;
    }
    if (action !== 'look' || !where) throw new Error('use: area look <RS3 region id | world x,y> [--planes 1,2,3] [--px 8] [--max 64 | --all] [--only ids] [--skip ids] [--tiles x0,y0,x1,y1] [--grid 8] [--gain 1] [--out file.png]\n     area port <recipe.json> [--out picture.png] [--max 400] [--view angle.png --pitch 0.85 --yaw 0 --zoom 1 --at x,y] [--write [--no-restart]]\n     area check <game region id> [--out map.png] [--placements]');
    const { Rs3Area } = require('./lib/rs3area'), { Rs3Map } = require('./lib/rs3map'), A = new Rs3Area(st);
    const region = where.includes(',') ? Rs3Map.regionOf(...where.split(',').map(Number)) : +where, r = A.anatomy(region);
    if (typeof flags.out === 'string') {
      const list = (v) => String(v).split(',').map(Number), box = typeof flags.tiles === 'string' ? list(flags.tiles) : null;
      const pic = A.renderTop(region, { planes: flags.planes !== undefined ? list(flags.planes) : undefined, px: flags.px ? +flags.px : 8, max: flags.all ? null : flags.max !== undefined ? +flags.max : 64,
        only: flags.only !== undefined ? list(flags.only) : undefined, skip: flags.skip !== undefined ? list(flags.skip) : undefined, grid: flags.grid ? +flags.grid : 0, gain: flags.gain ? +flags.gain : 1, tileColours: !!flags.tilecolours, diagonal: flags.diagonal === 'other' ? -1 : 1, offsetUnit: flags.offsetunit ? +flags.offsetunit : 1,
        x0: box ? box[0] : undefined, y0: box ? box[1] : undefined, x1: box ? box[2] : undefined, y1: box ? box[3] : undefined });
      fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true }); fs.writeFileSync(flags.out, pic.png);
      r.picture = { file: flags.out, pixels: [pic.width, pic.height], drawn: pic.drawn, unread: pic.unread, read: 'from straight above, north up, RS3\'s own textures and vertex colours with no lighting. Faces higher than --max above their plane are left out so walls do not hide the floor (--all draws everything).' };
    }
    out(r);
  },
  boss(file) {
    if (!file) throw new Error('use: boss <recipe.json> [--out sheet.png] [--write]');
    const { plan } = require('./lib/bossport'), recipe = JSON.parse(fs.readFileSync(file, 'utf8')), p = plan(st, recipe);
    if (typeof flags.out === 'string' && p.model) {
      // row 1: the RS3 creature itself (every triangle, same colour rules); row 2: the rebuilt model as the game builds it,
      // standing; rows 3+: the rebuilt model in its own animations. Front views then back views.
      const { shadeFaces } = require('./lib/rs3shade'), { convert } = require('./lib/convert'), src = st.rs3.model(recipe.model.rs3);
      if (recipe.model.recolour) { const swap = new Map(recipe.model.recolour); for (let i = 0; i < src.vc; i++) if (swap.has(src.colour[i])) src.colour[i] = swap.get(src.colour[i]); }
      const sh = shadeFaces(st.rs3, src, { tone: recipe.model.tone, alpha: recipe.model.alpha, lineShare: recipe.model.lineShare }).filter((f) => f.cover >= 0.5);
      const ref = convert(st.rs3, src, { faceData: { faces: sh.map((f) => f.v), cols: sh.map((f) => f.colour), alphas: sh.map(() => 0), meshOf: sh.map((f) => f.mesh) }, label: 0 }).mesh;
      const game = Model.merge([Model.clone(p.model.mesh)]), b = Model.bounds(game), c = [0, (b.min[1] + b.max[1]) / 2, 0], sc = 300 / Math.max(b.max[1] - b.min[1], b.max[0] - b.min[0]), size = +flags.size || 380;
      // drawn with the light the creature's NPC row gives it (a new one's "create" fields, else the game NPC named by "npc")
      const made = require('./lib/bossport').lightFields(recipe), known = recipe.npc !== undefined ? st.npcLight(st.npcDef(recipe.npc)) : { ambient: 0, contrast: 0 };
      const light = made ? { ambient: made.ambient === undefined ? known.ambient : made.ambient, contrast: made.contrast === undefined ? known.contrast : made.contrast } : known;
      const view = (mesh, yaw, pos) => R.render(mesh, { positions: pos, yaw, pitch: -0.1, size, centre: c, scale: sc * size / 380, ambient: light.ambient, contrast: light.contrast });
      const yaws = [5.9, 0.5, 2.75, 3.6], tiles = yaws.map((y) => view(ref, y)).concat(yaws.map((y) => view(game, y)));
      const G = Anim.groups(game.vskin, game.nv), P0 = Anim.positions(game), want = (typeof flags.poses === 'string' ? flags.poses.split(',').map(Number) : (recipe.show || p.model.rig.seqs.slice(0, 4)));
      for (const sid of want) { const a = st.osrs.animation(sid); if (!a) continue; for (const k of [0.2, 0.45, 0.7, 0.95]) tiles.push(view(game, 5.9, Anim.apply(P0.slice(), G, a.frames[Math.min(a.frames.length - 1, Math.floor(a.frames.length * k))]))); }
      fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true }); fs.writeFileSync(flags.out, R.sheet(tiles, 4));
      p.report.picture = `${flags.out}: row 1 the RS3 creature, row 2 the rebuilt model, then one row per animation (${want.join(', ')}) at 20%, 45%, 70% and 95% of its length. All drawn in the light the game gives this NPC (ambient ${light.ambient}, contrast ${light.contrast})`;
    }
    if (typeof flags.props === 'string' && p.props.length) { const tiles = []; for (const pr of p.props) { const b = Model.bounds(pr.mesh), c = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2], sc = 250 / Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]); for (const yaw of [0.6, 2.2, 3.8]) tiles.push(R.render(pr.mesh, { yaw, pitch: -0.3, size: 300, centre: c, scale: sc })); }
      fs.writeFileSync(flags.props, R.sheet(tiles, 3)); p.report.propsPicture = flags.props; }
    const w = p.report.problems.length ? { ok: false, written: false, problems: p.report.problems } : st.porter.writeSet(recipe.name, p.files, { write: !!flags.write, id: recipe.npc, restart: flags['no-restart'] ? false : undefined });
    out(Object.assign({}, p.report, { write: w })); if (!w.ok) process.exitCode = 2;
  },
  together(...files) {
    // Several recipes as ONE change: a boss, its helpers and its arena arrive together (one backup folder, one server
    // restart, one undo key). Each is planned in the order given and sees the files the ones before it would write.
    // --stage <folder>: the planned set is kept in that folder between commands (lib/stage.js), so the recipes can be
    // planned one command at a time and written once: `together a.json --stage s --fresh`, `together b.json --stage s`,
    // ... then `together --stage s --write`.
    const staged = typeof flags.stage === 'string';
    if (!files.length && !staged) throw new Error('use: together <recipe.json> <recipe.json> ... [--name solak] [--full] [--files] [--write [--no-restart]]\n     together <recipe.json> --stage <folder> [--fresh]     plan one more recipe into a set kept in that folder\n     together --stage <folder> [--name solak] [--write]    look at the whole set, or write it');
    const B = require('./lib/bossport'), AP = require('./lib/areaport'), server = st.server, all = new Map(), reports = [], problems = [];
    let stage = null;
    if (staged) {
      stage = require('./lib/stage').Stage.open(flags.stage, server.dir, { fresh: !!flags.fresh });
      const bad = stage.check();
      if (bad.length) { out({ ok: false, set: stage.summary(), problems: bad, read: 'This set can no longer be trusted. Start it again: plan the first recipe with --fresh, then the others in order.' }); process.exitCode = 2; return; }
      if (stage.empty && !files.length) { out({ ok: false, set: stage.summary(), note: stage.note, problems: ['there is nothing in this set yet: plan a recipe into it first (together <recipe.json> --stage <folder>)'] }); process.exitCode = 2; return; }
      for (const f of stage.files()) all.set(f.rel, f);
    }
    server.clearPending();
    try {
      if (all.size) server.setPending([...all.values()]);
      for (const file of files) {
        const recipe = JSON.parse(fs.readFileSync(file, 'utf8')), isArea = recipe.rs3Region !== undefined;
        if (stage && stage.doc.recipes.some((r) => r.file === path.resolve(file))) { problems.push(`${recipe.name}: this recipe is in the set already. To plan it again start the set again (--fresh on the first recipe)`); continue; }
        const p = isArea ? AP.plan(st, recipe, { dir: path.dirname(path.resolve(file)) }) : B.plan(st, recipe), rep = p.report;
        for (const x of rep.problems) problems.push(`${recipe.name}: ${x}`);
        for (const f of p.files) all.set(String(f.rel).replace(/\\/g, '/'), Object.assign({}, f, { from: recipe.name }));
        server.setPending(p.files);
        // kept for the next command only when this recipe planned cleanly: a set never holds half a plan
        if (stage && !rep.problems.length) stage.add(file, recipe.name, p.files, (recipe.install || []).map((x) => path.join(path.dirname(path.resolve(file)), ...String(x.from).split('/'))));
        if (flags.full) reports.push(Object.assign({ recipe: file, kind: isArea ? 'area' : 'boss' }, rep));
        else reports.push({ recipe: file, kind: isArea ? 'area' : 'boss', name: recipe.name, problems: rep.problems, warnings: rep.warnings,
          made: isArea ? { floorModels: rep.floor && rep.floor.models, sceneryModels: rep.scenery && rep.scenery.models, objects: rep.objects && rep.objects.definitions, mapSquarePacket: rep.packets && rep.packets.mapSquare, region: rep.inGame && rep.inGame.region, client: rep.client }
            : { animations: rep.animations ? rep.animations.notes.length : 0, animationPackets: rep.animations && rep.animations.packet ? rep.animations.packet.packets : undefined, model: rep.model ? { triangles: rep.model.triangles, bytes: rep.model.bytes, inGame: rep.model.inGame && { worstStretch: rep.model.inGame.worstStretch, facesOverLimit: rep.model.inGame.facesOverLimit, notAsInRs3: rep.model.inGame.overLimitNotInRs3, pivotsWithNoVertices: rep.model.inGame.pivotsWithNoVertices.length }, inItsLight: rep.model.inItsLight && `${rep.model.inItsLight.runsIntoBlack} black, ${rep.model.inItsLight.runsIntoWhite} white` } : null, props: rep.props.length, created: rep.created, edits: rep.edits.length ? rep.edits : undefined,
                repairs: rep.animations ? rep.animations.notes.filter((x) => /Repaired in place|four times too far|rotationDivisor/.test(x)) : undefined },
          files: p.files.length });
      }
    } finally { server.clearPending(); }
    const name = typeof flags.name === 'string' ? flags.name : stage && stage.doc.recipes.length ? stage.doc.recipes[0].name + '-set' : JSON.parse(fs.readFileSync(files[0], 'utf8')).name + '-set';
    const list = [...all.values()];
    const w = problems.length ? { ok: false, written: false, problems } : st.porter.writeSet(name, list, { write: !!flags.write, restart: flags['no-restart'] ? false : undefined });
    if (stage && w.written) stage.markWritten(w.manifest);
    if (w.files && !flags.files) { const n = w.files.length, same = w.files.filter((f) => f.unchanged).length; w.files = `${n} files (${same} unchanged, ${w.files.filter((f) => !f.replaces).length} new); --files lists them`; }
    out({ name, set: stage ? Object.assign(stage.summary(), { note: stage.note, read: w.written ? 'written: this set is closed' : 'kept in this folder. Plan the next recipe into it, or write the whole set with: together --stage <folder> --name <name> --write' }) : undefined, recipes: reports,
      read: 'each recipe was planned on top of the ones before it; a file two of them change is written once, as the last one left it. --full prints each recipe\'s whole report (the same as its own dry run).', write: w });
    if (!w.ok) process.exitCode = 2;
  },
  port(...slugs) {
    if (slugs.length > 1) {   // several items: one write of custom-items.json, so one server restart
      const list = slugs.map((s) => { const draft = st.loadDraft(s); return { draft, build: st.build(draft) }; }), r = st.porter.portBatch(list, { write: !!flags.write });
      if (r.written) r.items.forEach((it, i) => { const d = list[i].draft; d.id = it.id; d.ported = { id: it.id, when: 'batch', models: it.files.map((f) => f.modelId) }; st.saveDraft(d); });
      out(r); if (!r.ok) process.exitCode = 2; return;
    }
    const d = st.loadDraft(slugs[0]), r = st.port(d, { write: !!flags.write, restart: true }); delete r.row; out(r); if (!r.ok) process.exitCode = 2;
  },
  ports() { out(st.porter.ports().map((p) => ({ key: p.key, name: p.name, kind: p.kind, id: p.id, replaced: p.replaced, undone: p.undone || null, backupDir: p.backupDir }))); },
  undo(key) { out(st.porter.undo(key)); },
  'restart-status'(since) { out(st.server.restartStatus(+since || Date.now() - 10 * 60 * 1000)); },
  colour(v) { const c = colourArg(v); out({ game: c, web: hex(c), hue: c >> 10 & 63, richness: c >> 7 & 7, lightness: c & 127 }); },
};
try {
  const cmd = args.shift() || 'help';
  if (!commands[cmd]) { console.error(`Unknown command "${cmd}".\n`); out(HELP); process.exit(1); }
  commands[cmd](...args);
} catch (e) { console.error('Error: ' + e.message); process.exit(1); }
