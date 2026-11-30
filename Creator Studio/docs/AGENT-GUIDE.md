# Creator Studio: guide for AI agents

Creator Studio makes and repairs custom content for a TSPS-style RuneScape private server: items, armour, weapons,
capes, NPCs, boss models and animations, ported from an RS3 cache or made from what the game already has. It is its
own program in its own folder. It reads caches and data files freely and writes into a game server only when a
command is given `--write` (or the user presses **Port to game** in the app).

It was built and checked on one server (OSRS cache 242, RS3 cache build 950). Section 0 tells you how to find out
what works on the computer you are on. Where something is not built yet, section 12 says so.

## 0. First: which folders, which mode, which cache

Run these before anything else. They change nothing.

```
node cli.js status      # mode, folders in use, what this server can load, next free ids, packet sizes, problems
node cli.js setup       # the same, plus every server and cache the Studio can see near itself
node cli.js find        # search Downloads, Desktop, Documents and the Studio's folders for caches and servers
```

**Two modes.**

- `mode: "server"`: a game server was found (a folder holding `data/definitions`). A port writes into it.
- `mode: "standalone"`: no server. Everything else works from an OSRS cache, and a port writes the same files into
  the Studio's own `export/` folder (`export/data/definitions`, `export/data/models`). Nothing is installed anywhere.
  Tell the user that plainly: an export is files to hand over, not something in their game.

`needsSetup: true` means there is no OSRS cache at all, so nothing can be shown. Fix it with `setup`.

**What this server can load.** `status.capabilities` is read from the server's own plugin code:

| Key | True when | If false |
|---|---|---|
| `items` | a plugin loads `custom-items.json` | items are written but do not appear in game |
| `npcs` | the cache-editor plugin loads `custom-definitions.json` | custom NPC rows are written but ignored |
| `animations` | something sends the `customSeqs` dataset | `custom-seqs.json` is written but nothing plays |
| `particles` | something sends `customParticles` | capes port without their effects |
| `autoRestart` | the server has `nodemon.json` | restart the server yourself after a port |
| `log` | `logs/server.log` exists | `restart-status` cannot tell you anything |

Every dry run repeats the relevant warning. Never tell the user something is "in the game" when its capability is
false: say it was written and what the server is missing. Section 3 lists what a server needs for each file.

**Choosing folders.** Settings live in `config.json` next to `cli.js`. A missing file is fine: the Studio looks
around itself (`../Server/server`, `../server`, the folder it sits in, its `rs3-cache` and `osrs-cache` folders).

```
node cli.js setup --server "D:\my server\server"          # game server (a folder with data/definitions)
node cli.js setup --osrs-cache "C:\caches\osrs-242"        # use this OSRS cache (needed when there is no server)
node cli.js setup --rs3-cache "C:\Users\me\Downloads\rs3"  # the RS3 cache to port from
node cli.js setup --standalone                             # no game server: ports go to export/
node cli.js setup --server ""                              # clear a setting
```

A folder one or two levels above the real one is accepted (`...\rs3\cache` is found from `...\rs3`). Paths are
checked before anything is saved; a wrong one changes nothing and says why. In the app the same thing is the
**Game folder** and **RS3 cache** buttons at the top: "Search this computer", or click through folders to it.

### 0.1 RS3 caches: how to check one and load it

The Studio reads RS3 caches in **flat-file layout**: one numbered folder per index, one `.dat` file per group
(`47/86771.dat`, `255/19.dat`). A cache in any other form (`.jcache` SQLite files from a game install,
`main_file_cache.dat2`) has to be converted to flat files first; the Studio does not do that.

To load one: put it anywhere and run `setup --rs3-cache <folder>`, or put it in the Studio's `rs3-cache` folder and
it is found by itself. Several caches can sit side by side (`rs3-cache/950/...`, `rs3-cache/910/...`); the first one
found is used unless `config.json` names another. Each cache keeps its own item name list in `workspace/cache`.

Which folders are read: **255** index tables, **19** items, **47** models, **26** materials, **53** textures,
**27** particles. Keep **16** (objects) and **18** (NPCs) too. The rest can be left out to save space (build 950 is
about 23 GB whole, about 3.3 GB with only these).

**Diagnose a cache before trusting it:**

```
node cli.js rs3check                 # the cache in use
node cli.js rs3check "D:\some cache" # any folder, without loading it
```

It reads a spread of item definitions, then the models and textures of those items, and answers with a `verdict`:

| Verdict | Meaning | What to do |
|---|---|---|
| `works` | items, models and textures all read | port from it |
| `partly` | something reads and something does not | read `problems`; port only what is not affected, and render it before writing |
| `no` | not a flat-file RS3 cache, or the item list or models cannot be read | do not port from it |

How to read the rest of the answer:

- `indexes`: which folders exist and how many groups each holds. A missing 19, 47 or 255 is fatal.
- `items.notUnderstood` / `unknownCodes`: item definitions that use a code the reader does not know. A handful is
  harmless (those items are skipped in search; build 950 shows about 10 in 8,000, codes 3 and 182). Many means this build stores items differently: the reader is
  `decodeItem` in `lib/rs3.js`, one line per code, and the fix is to add the code with the right number of bytes.
  Work the byte count out from several items that stop at it; do not guess from one.
- `models.failed`: `unsupported RS3 model format N` means an older or newer model format than the one this reader
  knows (format 2). `is not in the cache` means folder 47 is incomplete. `layout mismatch` means the format changed
  inside format 2; compare `formatVersions` with a cache that works (build 950 reports versions 6 to 23).
- `textures`: few textures found means folder 53 or 26 is missing or stored differently; ports still work but take
  colour from vertex colours alone and look flat.
- `particles: null` means cape effects cannot be read from this cache.

**Which builds have been tried (28 Nov 2026).** Say this to the user as it stands; do not round it up to "any cache".

| RS3 cache | Items, models, textures | NPCs, animations, areas |
|---|---|---|
| Build 950 | works | works: every boss, animation and arena ported so far came from it |
| Build 951.1 (OpenRS2 `runescape/live` b951.1) | `rs3check` says `works`: 60 of 60 test models, 102 of 102 textures, 10 of 8,092 item definitions not understood (codes 3 and 182) | NOT tried. `rs3check` does not read them. Before porting a creature from it: `rs3 npc <id>` must read `complete: true`, and `rs3anim info` on its stand must answer |
| 2016-era | not tried | `lib/rs3anim.js` knows its frame layout (one number per turn, frames in index 0); nothing else was tried |

An OpenRS2 download unpacks to an outer folder with `cache/` inside. `rs3check` on the outer folder answers
"not a cache itself, but there is one inside it" and lists it under `inside`; give that folder.

The OSRS side is narrower than it sounds too: the game cache must be `main_file_cache.dat2` with its `.idx` files
(`Dat2Cache` in `lib/cache.js`). It has only ever been run on this server's cache. A flat-file OSRS dump does not open.

A cache that checks as `works` can still hold a model the converter handles badly. The check tells you the cache is
readable, not that every port will look right: always `render` a port and look at it before `--write`.

## 1. Rules that are not optional

- **If the project has its own rules file** (`CLAUDE.md` or `AGENTS.md` in a folder above this one), read it first.
  Its rules win over this guide.
- **Never write into the game server by hand** when a Studio command can do it. Every write through the Studio
  copies the old files to the server's `backups/creator-studio-<what>-<time>/` first, writes model files before
  JSON, and keeps a manifest so the change can be undone.
- **Never delete anything in a game server or a cache.** The Studio never does: an undo moves the files a port
  created into a `_to_delete` folder next to the server and leaves them for the owner.
- **Never link into a server or cache.** No junctions, symlinks or hard links (`mklink`, `ln -s`, `cp -l`,
  `New-Item -ItemType Junction`), and nothing in a temp or scratch folder that points at them. A cleaned-up scratch
  folder with a junction in it has emptied a live server before. A test copy is a real copy.
- **Never open or change the server's saves.** The Studio has no reason to touch them and neither do you.
- **A write can restart a live server.** If the server runs under nodemon (`capabilities.autoRestart`), saving a
  `.json` restarts it and players are disconnected. So: do every dry run first, then write once. Several items go in
  one command (`port a b c --write`); several NPC repairs too (`gamefix npc 17000 17015 --write`). Follow the
  owner's rule about asking first; if they have not said, tell them before the first write.
- **After a write, check.** `node cli.js restart-status`. A restart usually shows within 20 seconds but can take 90.
  `restarted: true`, `errors: []`, `listening: true` is a clean start, and `loaded` lists the content loaders that
  came up. If custom content is missing or errors appear, `node cli.js undo <key>` and tell the user.
  `restarted: null` means this server's log cannot answer: say so, and ask the user to check.
- **Caches are the game owner's data.** Read them where they are. Do not copy a cache into the Studio folder to
  pass it on, and do not upload one anywhere.
- **You cannot see the game.** Renders (`render`, `anim render`, `rs3npc rebuild --out`) are how you look at a
  result. A good measurement is not proof it looks right: say plainly what was measured and what still needs the
  user's eyes in game. (The Vorago case in section 9 is what happens when this is skipped.)
- If you change the Studio's own code through a file-sync tool, check the copy that arrived (compare md5): a stale
  copy has been written before.

## 2. Where to run it

```
cd "<the Creator Studio folder>"
node cli.js help          # every command
node cli.js status        # section 0
```

Node 18 or newer, no packages to install. The user opens the app with `Start Creator Studio.cmd` on Windows or
`start-creator-studio.sh` elsewhere (`node server.js --open`, http://localhost:4777, this computer only). The app
and the command line share one engine (`lib/studio.js`), so a draft made in one shows up in the other.

## 3. How custom content reaches the game

| What | File the server reads | Ids | Sent to players as |
|---|---|---|---|
| Items | `data/definitions/custom-items.json` (+ `data/models/<folder>/*.dat`) | items 50000+, models 1100000+ | `customItems`, one packet |
| NPC and object models | `data/definitions/custom-models.json` (id -> file) | 1000000+ | `customModels`, one packet per model |
| Custom NPCs (Studio) | `data/definitions/custom-definitions.json` rows `{kind:"npc", id, baseId, fields}` | 60000-65534 | `customDefinitions` |
| Bosses and added NPCs/objects | `data/definitions/<name>.json` "definition bundles" (`angel-of-death.json`, `vorago.json`...) | 17000+ | `definitionArchives` |
| Animations | `data/definitions/custom-seqs.json` | 60100+ (Studio uses 61000+) | `customSeqs`, **all in one packet** |
| Cape particles | `data/definitions/custom-particles.json` | by item id | `customParticles` |
| NPC combat numbers | `data/definitions/npc-combat-defs.json` (one line per NPC) | | server only |

**What a server needs for each file** (for a server that is not the one this was built on):

- `custom-items.json`: an item loader that reads the rows (`{id, baseItemId, objType, itemDef, models}`), registers
  each model file under its id, and sends the rows to clients as dataset `customItems`. The client must accept item
  ids above its cache's and model ids of 1,000,000 and up.
- `custom-definitions.json`: the cache-editor plugin, which overlays `{kind:"npc", id, baseId, fields}` on a cache NPC.
- `custom-seqs.json`: server code that sends every row as dataset `customSeqs`, and a client that registers them
  (rows are `{id, template, frameLengths, frames:[base64 frame]}` plus optional skeleton rows `{kind:"base", id, data,
  rotationDivisor}`). Without both, a custom animation cannot play.
- `custom-particles.json`: a plugin that sends `customParticles`, and a client that draws them.
- Model files are standard OSRS model files (`.dat`), readable by any OSRS model tool, so an export is useful even
  to a server with a different content system: the models and the numbers in the JSON are all there.

Hard limits the Studio checks before every write:

- **Every packet is at most 65,535 bytes** after compression. One bad row in `custom-items.json` makes the loader
  throw and **no custom item loads at all**, so the Studio runs the loader's own checks first.
- Model file names match `^[a-zA-Z0-9._/-]+\.dat$`, 18 bytes to 1 MiB, and one model must fit one packet.
- A custom NPC row may only name animations that exist in the cache (the cache-editor refuses custom animation ids
  there). Bosses in bundles can use custom animations.
- All custom animations share one packet. `node cli.js port <anim draft>` prints the size it would reach.

### 3.1 Custom animations in more than one packet, and NPC rows that use them

One packet holds 65,535 bytes after compression, and every boss ported from RS3 adds animations. A server with the
**many-packet sender** cuts `custom-seqs.json` into as many packets as it needs: the first goes as dataset
`customSeqs` (the client starts its list again), the rest as `customSeqsMore` (added to it). `status` shows it as
`capabilities.seqPackets`, and `boss` then reports `packets` and `largestPacket` instead of refusing at 65,535.
If `seqPackets` is false and a port says "over the packet limit ... sends them in one packet", the server and client
need two small changes (both are in the server this Studio was built for, 28 Nov 2026):

- server, the plugin that sends `customSeqs` (`plugins/bosses/NexAod.plugin.js`): `packSeqs(rows)` (rows in order, a
  new packet when the next row would pass 60,000 bytes) and `sendSeqs` sending packet 0 as `customSeqs`, the others
  as `customSeqsMore`. `lib/serverdata.js` `seqPacketSizes` plans with the same rule: keep them alike.
- client, `common/gamemode/GamemodeContentStore.ts`: `case "customSeqsMore"` registers the rows without clearing.

An NPC row in `custom-definitions.json` may name a custom sequence as its stand or walk animation. The server's
cache editor audits every row and drops one that "points at missing seq": custom sequences are not in the cache. Its
inspector has to be told they exist before rows are audited (`Inspect.CacheEditor.js` `setCustomSeqIds`, called from
`Catalog.CacheEditor.plugin.js` before `Document.apply`). Symptom in `logs/server.log`:
`[cache-editor] skipped overlay row: npc <id>: idleSeqId points at missing seq <id>`.
`status` shows whether a server has this as `capabilities.npcCustomSeqs`. Where it has, the NPC screen and a boss
recipe's `create` both accept a custom animation id in an NPC's stand, walk and turn fields; where it has not, they
refuse it and say why. `restart-status` lists a "skipped overlay row" line among its `errors`.

**Files that do not restart the server.** A nodemon-watched server restarts when a script or JSON file is saved,
except the ones its `nodemon.json` lists under `ignore`. On the server this was built for that list holds
`data/definitions/npc-combat-defs.json`, the spawn lists, `data/regions`, `logs` and `backups`. A change that
touches only such files (or only model files) is not loaded until something else restarts the server, so the Studio
asks for the restart itself: `lib/serverdata.js` `wakesRestart(file)` reads the list, and `writeSet` writes
`data/restart-trigger.json` when none of its files would wake the server. If you edit one of those files by hand,
nothing happens in game until the next restart.

### 3.2 How much room is left (`room`)

`node cli.js room` answers "will it fit?" for everything a port adds, from the server's own files, packed the way
the server packs them. On 28 Nov 2026, with the Angel of Death, Vorago and Solak in the game:

| What | The limit | Used then |
|---|---|---|
| Custom animations | none on the total (3.1: as many packets as needed); one animation alone must fit one 65,535-byte packet | 81 animations and their 8 skeleton rows in 6 packets (320 KB), about 4 KB an animation: one or two more packets for each boss. Every player is sent all of them at login |
| Models | none on how many; each at most about 48,000 bytes | the Studio cuts a model down to fit |
| Custom items | all in one packet, 65,535 bytes | 15,389 (308 items) |
| Custom NPC rows | all in one packet, 65,527 bytes; ids 60000 to 65534 | 806 bytes (20 rows) |
| **A place's objects: their ids** | object ids stay under 65,536, and the game cache's own go up to 63,333 | custom ones from 63,600 to 64,503: about 1,000 left |
| **A place's objects: their definitions** | every bundle shares ONE packet, 65,535 bytes | 9,320 |
| A map square | one packet each, 65,533 bytes; the square must be in the game cache and empty there | Solak's is 51,289 |

A place (an arena) takes one object id for each model it is built from: the two full RS3 arenas took 119 and 104
ids and about 2,700 bytes of that packet each. So **object ids run out first, after roughly ten more arenas** as
they are built now, and the definitions packet after roughly twenty. `roomForPlaces` in the output is that sum from
the live files. Both can be pushed back in a recipe (a bigger `floor.block`, fewer scenery pieces), and the packet
could be split the way the animations' was. What does NOT fit at any size is an RS3 creature whose animations are
the bone kind (section 12): on 28 Nov a look at 68 RS3 bosses by their stand animation found 42 on frames and about
20 on bone curves (Raksha, Kerapac, Arch-Glacor, Zamorak, Vorkath, the Rex Matriarchs and the bosses after them).

## 4. How a model animates, and the three ways it goes wrong

This is the part every fault so far came back to.

**The classic system.** Each vertex of a model carries one *label* (a bone number). A skeleton ("frame base") is a
fixed list of groups; each group is a kind of move (set pivot, move, rotate, scale) and a list of labels. A frame
says "group 30: rotate by x,y,z; group 9: ...", always starting from the rest pose. A rotation turns its labels
around the **pivot**: the average position of every vertex carrying the pivot group's labels. If no vertex carries
them, the pivot is the model's origin, which is the floor under the feet.

Human skeleton (base 0) pivots: shoulders are labels **21** (right, the weapon arm) and **25** (left), elbows 17 / 23,
waist 29, neck 3+2, hips 122+42+103 (right) / 40+101+102 (left), knees 34+31 / 35+37.

**What the game client does to every model before drawing it** (`ModelData.merge` in the client; players *and* NPCs,
even an NPC made of one model). It rebuilds the model face by face, and in doing so:

1. **A vertex no face uses is dropped.**
2. **Vertices at exactly the same position become one**, and the first one met keeps its label.

Neither shows up if you test the file. Both change the animation. So the three root causes are:

| Cause | What you see in game | Found in |
|---|---|---|
| **Missing pivot.** Nothing carries a joint's pivot label, usually because a converter threw away RS3's hidden "marker" triangles, or the game hid the body part that carried it. | A whole limb swings around the floor: long sheets from the shoulder to the ground. | Elite tectonic top (labels 21/25: 92.9x stretch). Vorago (21 joints). |
| **Fused vertices.** Two parts that follow different bones touch at one point. The client joins them. | A face of one part has a corner stuck to the other part: a sheet stretching between two limbs. | Angel of Death greaves (1 vertex, 5 faces, 190 units). Vorago (644 vertices). |
| **Dropped helpers.** Hidden vertices put there to hold a pivot in place have no faces, so the client drops them and the pivot moves. | Joints a few units off; seams open or overlap. | Angel of Death (3 pivots, up to 4.5 units). |

**Stretch is measured, not guessed.** For every face and every frame the Studio compares each edge with its
rest length. `1x` never changes; cloth in OSRS stretches on purpose (a real Virtus robe bottom reaches 7.6x), so worn
items are judged against the OSRS item they play as, not against 1x.

**A fourth cause, in animations converted from RS3 only: moves in the wrong unit.** A legacy RS3 frame stores its
whole-body moves in RS3 model units, four to a game unit. Written unscaled, everything that moves a whole creature
carries it four times too far: it walks beside its tile, or leaves the picture. 5.18 has the proof and the repair.

## 5. Recipes

Dry runs print JSON. Read `problems` (blocks a port) and `warnings` (your call) every time.

### 5.1 Port an RS3 weapon

```
node cli.js search rs3 zaros godsword            # find the RS3 item id
node cli.js search item armadyl godsword         # find the OSRS item it should play as
node cli.js new rs3 37640 --base 11802 --name "Zaros godsword"
node cli.js build zaros-godsword                 # sizes, icon, problems
node cli.js render zaros-godsword --slot male --out workspace/tmp/zgs.png   # look at it on the player
node cli.js port zaros-godsword                  # dry run: id, files, packet size
node cli.js port zaros-godsword --write
node cli.js restart-status
```

The base item gives the stats, slot, attack animations and special attack (`aliasBase`). Override anything with
`set`, e.g. `node cli.js set zaros-godsword item.itemDef.bonuses "[0,132,80,0,0,0,0,0,0,0,132,0,0,8]"` or
`set <draft> item.specialAttack "{\"from\":11802,\"energy\":50}"`. Which hand: `set <draft> item.models.male.label 50`
(50 right hand, 27 bow hand, 161 shield).

### 5.2 Port RS3 armour (stretch-tested and fixed automatically)

```
node cli.js new rs3 28611 --base 26243 --name "Tectonic robe top"     # base decides slot and hidden body parts
node cli.js build tectonic-robe-top
```

In `models.male.stretch` compare `thisItem` with `reference` (the base item measured the same way). Good means
`pivotProblems: []` and numbers near the reference. Then render the worst pose it names:
`node cli.js render <draft> --slot male --poses 419:5,808:0 --heat --out x.png` (red faces stretch past the limit).

Knobs, all under `item.models.<male|female>`: `pads` (`auto` | `chest` | `arm`: big RS3 pauldrons flip over the
head on OSRS attack animations unless they sit on the chest), `pivots` (`auto` | `source` RS3's own markers |
`reference` copied from the base item), `threshold` (default 1.4), `plates` (false = never cut faces), `maxTris`,
`fit.offset` `[x,y,z]` and `fit.scale` to seat it on the body, `tint` (grey detail textures take the vertex colour),
`labelMap`, `waist` and `skipMaterials` (5.15). `labels <draft> <slot>` shows which limb every RS3 body label was
given to: read it whenever a limb tears or a part follows the wrong limb. Clothing that shows skin is 5.15.

### 5.3 Capes and particles

`new rs3 <id> --base <an OSRS cape> --type cape`. Cape vertices take the bones of the nearest vertex of the base
cape, and `item.particles: "rs3"` carries the RS3 emitters over. On the real cache this reproduces the Attack master
cape's emitters exactly, and the result passes the server plugin's own validator.
A custom copy of a cape that already has particles copies them (`item.particles: {"copyFrom": <id>}`).
Items with particles are ported one at a time. Limits: see section 12.

### 5.4 Custom version of something already in the game

```
node cli.js new item 4151 --name "Frost whip"        # a new item with its own id; 4151 stays as it is
node cli.js new item 50334 --replace                 # edit custom item 50334 in place, same id
```

### 5.5 Colour and paint

```
node cli.js colours <draft> male                     # every colour: faces, the box it sits in, bone labels
node cli.js colour "#3a6ea5"                         # web colour <-> game colour number
node cli.js recolour <draft> 5560 43300              # swap one colour everywhere (free: no new model file)
node cli.js paint <draft> male --colour "#c0392b" --label 8                # a whole body part
node cli.js paint <draft> male --colour 960 --box -40,-170,-30,40,-120,30  # everything inside a box
node cli.js paint <draft> ground --colour 960 --where 5560 --faces 12,13,14
```

Model space: x left/right, **y up is negative** (head about -200, feet 0), z front/back. Game colours are 16 bits:
hue 0-63, richness 0-7, lightness 0-127. Paint is stored per face and is dropped (with a warning) if the model's
shape changes afterwards, so paint last.

### 5.6 A custom NPC

```
node cli.js new npc 2215 --name "Frost general"
node cli.js set frost-general npc.fields.combatLevel 500
node cli.js set frost-general npc.fields.heightScale 160
node cli.js set frost-general npc.combat "{\"maxHit\":45,\"attackType\":\"melee\",\"anims\":{\"attack\":7018,\"block\":7019,\"death\":7020}}"
node cli.js recolour frost-general 274 38328
node cli.js port frost-general --write             # then in game: ::npc <id>
```

Allowed fields are listed in `lib/port.js` (`NPC_FIELDS`). Take stand, walk and combat animations from the same
creature the model comes from.

### 5.7 Is a worn item stretching? (items already in the game)

```
node cli.js diagnose item 50334
```

`pivotProblems` not empty means a joint has no pivot: that is the swinging-limb fault. Fix it by rebuilding from the
RS3 source (5.2 with `--replace`: `new item 50334 --replace`, then point `item.models.male.source` at
`{"type":"rs3","model":<id>}` with `mode: "armour"`), or for a model with no RS3 source set
`item.models.male.fix true`, which copies the missing pivots from the base item and plates what still stretches.

### 5.8 Is an NPC or boss broken by the client's rebuild?

```
node cli.js gamecheck npc 17000        # any NPC: cache, boss bundles, custom
node cli.js gamefix npc 17000          # dry run of the repair
node cli.js gamefix npc 17000 17015 --write
```

Read `models[].verticesTheGameJoinsAcrossParts` and `unusedVerticesTheGameDrops`, then `inGameNow`. The repair
moves fused vertices 1 unit apart and gives hidden helpers a zero-size face so the client keeps them. It changes no
visible face. `inGameAfterRepair` must be no worse than the creature's own skin (for the Angel of Death: stock Nex).

### 5.9 Port or repair a whole RS3 boss (model, animations, projectiles, script)

A boss is several things that must agree: its model, the animations that move it, the models of what it throws, and
the server script that says which animation plays when. Change them together, from one **recipe**, as one write.

```
node cli.js rs3 look 86771 --out workspace/tmp/look.png     # 1. LOOK at the real creature and read its parts
node cli.js rs3anim info 20355 20356 20371                  # 2. check each RS3 animation: frames, skeleton, convertible?
node cli.js rs3anim skeleton 3855 --groups 158,159          #    every sequence on that skeleton
node cli.js boss recipes/vorago.json --out workspace/tmp/sheet.png --props workspace/tmp/props.png   # 3. dry run + pictures
node cli.js boss recipes/vorago.json --write                # 4. one backup, one write, one restart, one undo key
```

`recipes/vorago.json` is a complete worked recipe; `lib/bossport.js` documents every field. What a recipe does:

- **animations**: converts RS3 sequences straight from the cache (`lib/rs3anim.js`) into `custom-seqs.json` rows on
  a custom skeleton row, renames rows, and checks the packet size. Only *legacy* (frame-based) sequences convert;
  `rs3anim info` says `skeletal` for the newer kind, which is not built yet.
- **model**: `lib/npcport.js`. Real colours, RS3 bone labels kept, simplify to `tris`, RS3's pivot markers kept, pivot
  lock, rigid plates past `limit`, client-safe repair, then a measurement as the game builds it, **against the
  animations as the recipe leaves them**. `pin` keeps chosen materials triangle for triangle (a face, teeth).
  `tone` lightens or darkens a material and changes how colourful it is. `alpha` overrules a material's see-through
  setting if the cache is wrong.
- **props**: small static models (projectiles). `orb` wraps one in a see-through ball: RS3 draws a bomb's glow with
  particles, which the game cannot put on a projectile, so the ball stands in for it. A prop can be the ball alone
  (no `rs3`), for a helper NPC that RS3 draws with particles and nothing else (5.18).
- **edits**: exact text replacements in a server file. Each "old" text must be there exactly once, or the whole
  recipe is refused. Re-running a recipe that is already applied changes nothing.

**The picture is not optional.** `--out` draws the real RS3 creature (row 1), the rebuilt model as the game builds it
(row 2), then the rebuilt model at four moments of each animation. Rows 1 and 2 should look the same. If a face,
teeth, a weapon or a colour is in row 1 and not in row 2, stop. Then compare row 1 with a real screenshot or
recording of the creature, and set `tone` until they agree.

**Four rules, each learned by getting it wrong:**

1. **Take ids from data, never from how an animation looks.** RS3's own tables say what each sequence is: the boss
   guide structs in the cache, or an open-source server's table for that build (for build 950:
   `Ataraxia950/resources/native950/bosses/<boss>/fx.properties`). Vorago's first port named five of twelve wrongly
   by eye, so he threw bombs with the Target Link animation.
2. **A material decides what is see-through, not its texture.** `rs3 look` prints `materialSays`. On an opaque
   material the texture's alpha is a gloss map. Dropping "transparent-looking" parts deleted Vorago's face.
3. **Rotation units are measured, not assumed.** Build 950 stores every turn as sine and cosine, so the angle is
   certain: old one-number values are 1/4096 of a circle, `rotationDivisor` 16. The first port used 64 and every
   turn played at a quarter size. If a ported boss "barely moves", check this first.
4. **The real projectile may not be a model.** Play its flight sequence on its model before porting it
   (`rs3anim info` on the spot animation's sequence). Vorago's bomb model shrinks to a few rock chips in flight; what
   the player sees is particles.

The older single-purpose command still works for a model on its own:
`node cli.js rs3npc rebuild <npc id> --model <rs3 model id> [--limit 1.2] [--out png] [--write]`.

### 5.10 A custom animation

```
node cli.js anim joints player                     # or npc:17015 - the joints you can pose
node cli.js anim new "Victory roar" --for player   # or --from 863 to start from an existing animation
node cli.js anim key victory-roar 0     "right arm"=0,0,0
node cli.js anim key victory-roar 0.4s  "right arm"=0,0,150 "left arm"=0,0,-150 head=-20,0,0
node cli.js anim key victory-roar 1.0s  "right arm"=0,0,0
node cli.js anim render victory-roar --out workspace/tmp/roar.png      # 8 tiles across the animation
node cli.js port victory-roar                      # dry run: id, frames, packet size
node cli.js port victory-roar --write              # then in game: ::anim <id>
```

- A **key** is a pose at a time. Time is ticks of 20 ms or seconds (`0.4s`). A joint not mentioned in a key is at
  rest in that key, so repeat a joint in the next key to hold it.
- Rotate values are degrees: **x swings forward/back, y twists around the upright axis, z tilts sideways** (raising
  an arm out to the side is z). Move values are model units; scale is 128 = unchanged.
- Joints are named on the human skeleton (`right arm`, `left forearm`, `head`, `upper body`, `whole body`,
  `right leg`, `left lower leg`, `weapon`...). Other skeletons list `Joint <n>` with where it is and how much of the
  model it moves; render one key per joint to learn them.
- Between keys the Studio makes a frame every `anim.step` ticks (default 2 = 25 a second), easing in and out
  (`anim.ease`: `smooth` | `linear`). `anim.endHold` is how long the last pose is held.
- `anim.template` is a cache animation whose other settings are copied (what it can interrupt, whether it repeats):
  863 for a one-off emote, 808 for something that loops, or the creature's own attack.
- Smoothness: classic rotations step 1.4 degrees. The Studio writes a copy of the skeleton with
  `rotationDivisor: 16` (the client supports this; Vorago uses 64), so steps are 16 times finer.
- Undo removes the animation and its skeleton row if nothing else uses it.

### 5.11 A boss that is not in the game yet, big RS3 skeletons, and bone-animated (skeletal) bosses

**A new boss from one recipe.** Add `"create"` to the recipe and leave `"npc"` out:

```json
"create": { "npc": { "name": "Nex, Angel of Death", "base": 11278,
  "fields": { "size": 3, "combatLevel": 7000, "widthScale": 200, "heightScale": 200, "ambient": 74,
              "idleSeqId": 60500, "walkSeqId": 60501, "attackSpeed": 4 },
  "combat": { "anims": { "attack": 60506, "block": -1, "death": 60512 }, "deathTicks": 15 } } }
```

`boss` then also gives the model a free id in `custom-models.json`, writes the NPC row in
`custom-definitions.json` (ids from 60000) and her line in `npc-combat-defs.json`. `base` is a game NPC whose other
settings it borrows (its Attack option, for one); `fields` are the server's own NPC field names, checked the same
way the NPC screen checks them. Set every walk and run field, or the base NPC's own walk-back and turn animations
play on a skeleton they were not made for. The report's `created.seeItInGame` is the command to spawn it.
`"create": { "npcs": [ ... ] }` makes several rows from one recipe: the other forms of a creature, its helpers,
stand-ins (5.18).

**Always give `combat`.** The server keeps attack, block and death animations in `npc-combat-defs.json`, by NPC id,
and a custom NPC does NOT inherit its base NPC's line. With no line of her own she gets the server's defaults: the
human punch (422) and the human death (836). A human animation played on another creature's bones tears the model
apart: the Angel of Death swelled to twice her size and threw bars across the screen every time she attacked.
`boss` warns when an attackable NPC has no line. `combat` takes `anims` (`attack`, `block`, `death`, `spawn`),
`deathTicks` (how long the death animation plays before she is removed: its length in seconds divided by 0.6),
`respawn`, `huntRange`, `maxHit`, `projectile`, `attackType`. Use `"block": -1` for a boss: this game plays the block
animation on every melee hit that lands, in place of whatever she was playing. Take the roles from the RS3 server's
own tables and code (which sequence its fight script plays for which attack), never from how an animation looks. The RS3 facts come from the RS3 NPC definition (cache index 18, group `id >> 7`, file
`id & 127`): models (code 1), size (12), scale (97, 98), combat level (95), and the render-animation set (127), whose
own definition (index 2, group 32) has the stand and walk sequences (code 1). Run the recipe again after any change:
it finds its own model and NPC and keeps their ids.

**RS3 skeletons bigger than the game's format.** The game holds 255 transforms in a skeleton and bone labels 0 to 255
on a model. The Angel of Death's skeleton has 273 transforms and labels up to 258. `boss` handles both and says so in
`animations.notes`; nothing the creature uses is left out:

- labels: the labels her model carries are renumbered into 0 to 255, the same way in the model and in the skeleton rows;
- transforms: no single animation needs them all (her largest needs 253), so the animations are shared over several
  skeleton rows, each within 255. Give `"baseRows": [65200, 65201, 65202]` instead of `"baseRow"`; a row that is not
  needed is not written. Such rows belong to their recipe: they are rebuilt whenever its list of animations changes,
  so every sequence on them must be in that recipe.

**Bone-animated (skeletal) bosses.** RS3's newer animations are bone curves, not frames (`rs3anim info` stops on
them). The Studio does not convert them yet, but a server may already hold some (`data/definitions/custom-skeletal.json`,
`data/skeletal/<group>/`, and `custom-seqs.json` rows with `"skeletal"`). For those:

```
node cli.js skeletal list
node cli.js skeletal check <group>              # verdict: works | page-only | broken
node cli.js skeletal look <group> <sequence> --count 16 --out sheet.png
```

`check` runs the game client's own code (it needs the client's source beside the server, with its `node_modules`) on
the real data, twice: as the page does, and as a render worker would, starting empty and given only what the page
hands over. `look` draws one animation as the client poses it: hold that sheet against a recording.

- **`page-only`** = in game the boss stands in its base pose (a T-pose) while its highlight outline moves. The
  WebGPU renderer poses every skeletal NPC in a render worker, and the workers were sent the custom models but not
  the custom sequences or skeletal rows. Fix in the client: `CustomSeqRegistry` and `CustomSkeletalRegistry` keep
  their rows (`getAll()`), and `game/worker/RenderDataWorkerPool.ts` sends both datasets to every worker whenever
  either changes.
- **The body is some frames behind its outline, shows an old pose, or vanishes for half a second after the boss is
  moved** = the worker path hands poses back late; it was built for poses that change a few times a second, and a
  skeletal sequence changes every 20 ms. Fix in the client: `render/webgpu/actors/WebGPUActors.ts` `packNpc` poses a
  custom skeletal NPC on the page (`isCustomSkeletalSequence`), as the outline is built.
- **An attack starts and is replaced at once** = the NPC has a block animation. The combat code plays it on every
  melee hit taken. Give a boss `defenceAnim: -1`.

### 5.12 Making an RS3 creature look like RS3: light, tone, and surfaces that are meant to stretch

Three things decide whether a ported creature looks like the real one, and none of them shows in a stretch number.
All three were wrong on the Angel of Death's first port. Hold the Studio's picture against a recording or a
screenshot of the real creature BEFORE writing; `boss <recipe> --out sheet.png` draws it.

**1. The light the NPC is drawn in.** The game lights an NPC once, as its model stands in the file, with
`64 + ambient` and `850 + 5 x contrast` (the NPC row's `ambient` and `contrast`), and the colours then travel with
the faces through every animation. Lit lightness stops at white and at black. So:

- every Studio picture of an NPC is drawn with that NPC's own light (`render npc:<id>`, the `boss` sheet, which
  takes it from `create.npc.fields`). Before 28 Nov 2026 pictures used the plain light, and the Studio showed a dark
  creature while the game showed a white one;
- RS3's own NPC definition may carry an ambient (opcode 100; the Angel of Death's is 74, more than twice the usual
  light) because the creature's texture is dark. Keep it: without it she is nearly black. But with it every colour
  that is already light runs into white, and a white body has lost its shape;
- `boss` measures this and reports `model.inItsLight` (`runsIntoWhite`, `runsIntoBlack`); it warns above 1% white
  or 40% black.

**2. Tone: `model.tone`.** Per material id, or `"all"`:

| key | what it does |
|---|---|
| `gain` | multiplies the colour |
| `sat` | below 1 greyer, above 1 richer |
| `gamma` | below 1 lifts dark colours far more than light ones. 0.65 turns near-black wing skin into plum and crimson and hardly moves bone. Hue is kept |
| `max` | a soft ceiling for the brightest channel (0 to 1). Colours near it are eased under it, so a bright NPC light does not push them into white. About 0.65 for ambient 74 |
| `lineGain` | the same as `gain`, for faces that took a bright painted line's colour |

`"glow": false` on the model turns off the bright-line rule (a face under a bright line in a dark texture takes the
line's colour, every other face the dark colour). That rule is for thin glowing veins (Vorago). A texture with whole
light and dark areas (the Angel of Death's bone and armour) wants each face's plain average: `"glow": false`.

**3. Rigid plates or stretch: `model.plates`.** RS3 moves every point with one bone, so a face whose corners hang
from different bones stretches. `boss` measures RS3's OWN model, every triangle, in the same animations
(`model.rs3Own`):

- between plates of rock or armour, a stretching face is a flaw the low-detail model makes visible, and turning it
  into a rigid plate is right (`"plates": true`, the default; Vorago);
- a wing, a cloak or a tail is MEANT to stretch between its bones. RS3's Angel of Death stretches 828 of her 4,052
  faces, up to 11 times, as her wings fold. Made into rigid plates, her wings were strips that came apart, with
  pieces hanging in the air beside her. `"plates": "auto"` makes a plate only of a face that RS3's own model keeps
  rigid between the same bones; `"plates": false` makes none.

While a recipe has not chosen, `boss` warns when most of the stretching faces stretch in RS3's own model too. Draw it
both ways, keep the one that looks like the creature, and write the choice into the recipe. A stretch number of
"1.0x typical" after plates proves only that the plates are rigid.

`"tris"` above the model's own count keeps every RS3 triangle. The report's `4884 RS3 triangles -> 4044` is then
only the see-through faces and hidden markers being left out; nothing is simplified. A whole creature usually fits
one packet (the Angel of Death: 41,056 bytes of 65,535).

### 5.13 Looking at an RS3 area (the first half of an area port)

```
node cli.js area look <RS3 region id | world x,y>                      # what the map square holds
node cli.js area look 2848,1822 --planes 1,2,3 --px 20 --out floor.png   # and a picture from straight above
```

A region is 64 x 64 tiles; its id is `regionX + regionY * 128` (world 2848,1822 is region 3628, the Angel of Death's
arena). The report lists the ground on each of the four planes (floor kinds with their materials, heights, blocked
tiles) and every object: plane, placement type, how many, its models, how high they reach (`low`, `high`), how far
they spread (`reach`) and their materials. The picture is drawn from RS3's own models, textures and vertex colours,
north up, with no lighting. `--max 64` (the default) leaves out faces higher than that above their plane, so walls
and pillars do not hide the floor; `--all` draws everything. `--only` / `--skip` take object ids, `--tiles x0,y0,x1,y1`
a part of the square, `--gain` brightens a dark area.

What the Angel of Death's arena taught, all of it now in `lib/rs3map.js` and `lib/rs3area.js`:

- **The floor art is objects, on the plane UNDER the one players walk on.** Her rune circles, the script along the
  paths and the whole centre platform are flat models on plane 1; players walk on plane 2, whose tiles have a floor
  kind with a colour and no material. RS3 draws a tile with its floor kind's material; a kind with only a colour is
  not drawn (the colour is for the minimap). An earlier port read only tiles and plane-2 objects, got a blank floor
  and drew one by hand.
- **Object code 62 is "mirrored"**: the model is flipped front to back before it is turned. Her platform is eight
  pieces and four are mirrored; without the flip they join into two S shapes instead of an octagon.
- **Codes 70 to 72 move the model after it is turned** (game units), and **placement type 11 stands turned a further
  45 degrees**, the same way round as the quarter turns. Her four rune circles are one model, mirrored, offset and
  turned four ways.
- **Materials with texture flag 2** (floors, walls) are read since 28 Nov 2026 (`lib/rs3.js` `materialInfo`): one
  companion texture, and one extra float after the flags word. Before that they were "unknown".
- **A tile's floor kinds are stored plus one** (0 means "none"), overlay and underlay both. Until 28 Nov 2026 the
  Studio read every kind one too high: the Angel of Death's brick floor (kinds 347 to 350) came out as 348 to 351,
  and "351" drew as grass, which was put down to data the Studio could not read. It was the Studio's own reading.
  When a whole floor draws as the wrong material, suspect the reader before the cache.
- **A floor kind coloured (255, 0, 255) with no material is invisible** (the report marks it `invisible`); its
  overlay code 7 is the colour it has on the minimap (`minimap`). A tile with setting 8 is drawn with the plane below.
- **Object definition code 198 is a flag with nothing after it, and code 196 is one byte.** Read as anything else
  they swallow the fields that follow.
- **The ground covers what is under it.** The picture from above hides object faces that lie under a drawn ground
  tile of the same plane (a rock slab sunk in sand shows only where it comes through). `floor.groundCovers: false`
  in a recipe turns that off.
- **"The floor is objects on the plane under the walking one" is the Angel of Death's layout, not a rule.**
  Vorago's Borehole (RS3 square 12208) has everything on plane 0: sand and rock tiles with materials, nine 10 x 10
  slabs set into them, four 21 x 21 ground meshes and the cave walls. Players walk on plane 0; the plane-1 tiles
  only colour the minimap. Find the walking plane before anything else (5.14).
- Not read yet: the region's files 5, 6 and 7 (file 5 is 90 KB and starts "jagx"; most likely the newer terrain
  layer and the area's lighting). Check a picture against a recording of the real place.

Writing what you looked at into the game is the next section.

### 5.14 Port an RS3 area into the game (`area port`)

```
node cli.js area look 3628 --planes 1,2,3 --out look.png                  # 5.13: look at the RS3 square first
node cli.js area port recipes/aod3-arena.json --out top.png                # dry run: the report, and what it would build seen from above
node cli.js area port recipes/aod3-arena.json --view angle.png --pitch 0.85 --yaw 0 --zoom 1 --at 32,32    # the same from where a player stands
node cli.js area port recipes/aod3-arena.json --extras extras.png          # the objects the fight puts down, each on one tile of floor
node cli.js area port recipes/aod3-arena.json --files                      # every file it would write
node cli.js area port recipes/aod3-arena.json --write                      # back up, write, one restart, one undo key
node cli.js area port recipes/aod3-arena.json --write --no-restart         # the first of two writes ("Writing", below)
node cli.js area check 8515 --out map.png                                  # afterwards: the place read back out of the game's own files
```

One recipe file is a whole place: its ground, floor art, scenery, where you can walk, the objects a fight puts down
while it runs, and the script files that go with it. `recipes/aod3-arena.json` (the Angel of Death's arena, `::aod3`)
is a complete one, and the top of `lib/areaport.js` lists every field. `recipes/vorago-arena.json` (Vorago's
Borehole, `::rago`) is a second, of the other kind: its floor is the ground itself. Nothing is written without
`--write`.

**What it makes of each part of an RS3 area**

- **The floor you see** in RS3 is flat objects and textured tiles on the plane *under* the one players walk on. The
  game has no textures on custom scenery, so the floor is drawn from straight above in the place's own light, cut
  down to a small palette (`floor.colours`), and laid as flat coloured rectangles: one floor-decoration model per
  block of tiles (`floor.block`). Painted lines and glows keep their own colour (`lineColours`, `lineColour`,
  `glowLike`); everything else takes the place's light.
- **Scenery** (walls, pillars, railings): one static game model for each RS3 object, placement type, turn and ground
  height. Everything the RS3 client does to an object when it places it is done to the model instead, in the
  client's order: mirror, quarter turns, the definition's resize, the definition's offset, then the extra 45 degrees
  of a type 11 placement. The game only has to put the finished model on a flat tile.
- **Where you can walk** is RS3's own blocked flags on the walking plane, written into the ground, and `walk.box`
  (tiles outside it are blocked whatever RS3 says). Scenery is made non-solid so it cannot disagree with the flags.
  **Every walkable tile needs a floor under it, or the client will not let you click it.**
- **Extras** (`extras`): objects the fight puts down while it runs (a dome, stalagmites, a pool). They are converted
  and given a symbol but not placed; the fight script finds them in the bundle by `<bundle>_<symbol>`. An extra can
  be a glow alone (an `orb` with no `loc` or `model`: a ball, or with `flat` a disc on the floor), for what RS3
  draws with particles (5.18). `--extras` draws them all.
- **Script files** (`install`): files beside the recipe, written with it, so the place and its fight arrive together.
  `anchorsFile` writes one more for the script: the tiles its own objects must keep off (below, "Keep a fight's
  objects off the tiles the scenery is anchored on").

**Find the walking plane first.** Set `walkPlane` to the plane whose tiles carry RS3's blocked flags in the shape of
the arena, then read `ground.heightZero` in the dry run: it is the height the port calls zero. A floor far above or
below zero means the wrong plane (Vorago's first recipe said plane 1 and got `heightZero: 600`; players walk on
plane 0). The fight's script says where players and the boss start, and `walk.box` must hold those tiles.

**When the floor is the ground itself (Vorago's Borehole)**

- `floor.planes` is then the walking plane. The floor picture is made from the ground tiles (their materials) and
  whatever lies flat in them. `floor.only: [ids]` draws only those objects into the floor picture and `floor.skip`
  leaves some out; put the same ids in `scenery.skip` so they are not built twice. `floor.ground: false` leaves
  the tiles themselves out.
- **Cracks and thin lines are lost at 8 pixels to a tile.** Use `floor.px: 16` and `floor.cracks: { "below": 0.78,
  "radius": 20, "box": [x0, y0, x1, y1] }`: a pixel darker than `below` times the average around it (within
  `radius` pixels) is kept as a line in its own colour, inside `box` only.
- **Two colours that are nearly the same make a checker pattern.** `floor.mergeWithin: 16` joins palette colours
  closer than that before the rectangles are cut.
- **Scenery**: `scenery.only` / `scenery.skip` choose objects; `trisFor: { "<object id>": 2600 }` gives one big mesh
  more triangles than the rest; `toneFor: { "<material>": { "tint": [r, g, b] } }` lights one material differently
  (water in an orange cave); `alpha: { "<material>": "opaque" | "blend" }` when a material's own see-through
  setting is not what RS3 shows; `names: false` makes every piece plain scenery with no name and no right-click.
- Measure the place's light from a recording of the real fight: the floor, rock in light, rock in shadow, water.
  Vorago's floor is (85, 40, 0) on screen and the Studio's own colour for it is (110, 64, 23), so `tint` is
  [0.77, 0.62, 0.12]. A surface the recording never shows (the bare sand there) is a guess: say so to the owner.

**Facts about RS3 maps (two of these were wrong in the Studio until 28 Nov 2026)**

- Tile heights are steps of **8 game units, and each plane is measured from the plane below** (a tile with no
  height of its own is 30 steps = 240 units above the plane under it). Not "times 1.5". The ground written into the
  game is flat; every height goes into the models.
- An object's definition offset (codes 70 to 72) is in game units with **down positive**: the four pillars of the
  Angel of Death's arena carry -120, which stands them on their 119-unit blocks.
- Object definition **code 78 is 3 bytes in build 950** (the reader tries 3, then 4). Read as 4 it swallowed the
  models and offsets of those pillars.
- Placement extras (per-placement offset and scale) are in RS3 model units, y up; offsets are divided by 4.
- A tile's floor kinds are stored plus one, and object codes 196 and 198 are short: both in 5.13.

**Colour: the place's light**

A place is not lit like an item. Measure from a recording: the colour you see divided by the model's own colour.
`tint` is that for the whole place; `floor.tintFor` for one material that shows differently (a platform lit by a
ring painted into it); `scenery.haze` mixes the place's haze into far scenery (without it the Angel of Death's walls
came out near black). `Model.screenHsl(r, g, b)` turns a colour measured from a screen into a game colour (the
client's palette is not a plain HSL to RGB: it raises it to the power 0.8, so `rgbToHsl` gives colours too bright).
The game lights an object with its `ambient` + 64 and `contrast` + 768: a flat floor needs `floor.ambient: 52` to
show its own colours; scenery here uses ambient 55, contrast 60.

**What the server refuses, checked before anything is written**

A definition bundle's id must be `a-z 0-9 _ -`, each **symbol only letters, digits and `_` (no hyphen)**, each row's
data at most 87,384 base64 characters with a matching crc; **one bad row refuses the whole bundle** (the first
`::aod3` write lost its 119 objects to a hyphen in the recipe's name; `symbolOf()` now makes symbols safe). A map
square's packet is 7 + ground + objects bytes, at most 65,533; all bundles together, zipped, at most 65,535; a model
at most about 48,000 bytes. nodemon does not watch `data/regions/**`, so the restart comes from the `.js` / `.json`
files in the same write. The game map square must be **in the game's cache, and empty there**: the server refuses to
replace a square its cache does not have ("pack archive IDs do not match the active cache"). 8515 and 8772 are two
such squares, both taken now; the dry run says when a square is not there.

**What the client refuses, and says nothing about**

The game client keeps at most **five standing objects on one tile** and drops a whole object when any tile under it
is already full (its `Scene.newLoc0`; floor decorations and walls do not count). It also drops an object whose
footprint leaves its scene, which is 104 x 104 tiles around the player. In a private copy of a square (an instance)
the square starts 8 x (6 - the chunk the player stands in) tiles into that scene, so an object that reaches past
the square's east or north edge is only drawn when the player is put down far enough from the west and south
edges. Neither shows in any log. Both are worked out in the dry run and by `area check` (`client` in the report):
the first is a problem, the second a warning that names the local tile the player must be at or beyond. The Angel
of Death's arena has four such objects (15 tiles long, reaching 13 past the east edge and 8 past the north); they
need x 24 and y 16 or more, and her fight puts the player at 32,22.

**Writing: what is saved, and the restart**

A write saves only the files that differ from what is already there (`saved` and `leftAlone` in the result). The
rest get no backup copy and no save, so writing a recipe again after a small change does not restart the server for
nothing. The result's `restart` says what happens: "by itself" (a JSON or script file was saved), "asked for" (only
models and map packs changed, so the Studio asked), or "not asked for" (`--no-restart`). **Two recipes at once:**
write the first with `--no-restart` and the second without, and the server restarts once. `--no-restart` only holds
back when nothing saved wakes the server; a changed JSON file restarts it whatever the flag says.

Writing a recipe again keeps the ids of the models it already has (by file name) and drops from
`custom-models.json` the ones it no longer makes. Their files stay on disk, because the undo of that write needs
them. **After a fix to the Studio's reading of RS3, run every area recipe's dry run again**: "N unchanged" out of
the file count tells you whether a place already in the game is now out of date (the Angel of Death's 36 floor
models were, after the floor-kind fix of 28 Nov 2026).

**After it is written: read it back (`area check <game region id>`)**

`area check` reads the place out of the game's own files the way the server and the client do, and changes nothing:
the pack's header as the server checks it, every placement, whether each placed object is defined and in which
bundle, whether each definition's model is listed, on disk, readable and under the size cap, which tiles can be
walked on and whether each has a floor to click, the two packet sizes, and which plugin script shows the square.
`verdict: "whole"` means nothing is missing. It does not mean the place looks right: only a person in the game can
say that. `--out map.png` draws the walk map (green: walk and click; red: walkable with no floor; grey: floor you
cannot walk on; yellow dots: objects). Run it after every area write, and first when someone says a place is empty
or broken. The plugin search looks for a few seconds only (`--seconds 30` looks longer, `--no-search` skips it).

**The fight that goes with a place**

The script is ordinary server plugin code installed by the recipe (`recipes/aod3/` is the Angel of Death's: arena,
fight, abilities, commands, and its numbers in one `data/aod3.json`). Test it before it is in the game:
`node test/aod3-fight/harness.js all` plays pretend fights against a stand-in for the server (60 of them, every
ability and phase), which is how a lost-effect fault was found before the owner ever walked in. Build the same
kind of harness for the next boss: swap what the script requires for stubs and drive its tick.
`node test/solak-fight/harness.js all` is the second one (60 fights: four phases, every special, his mind, the
storm, wins, wipes and everyone leaving); `node test/solak-fight/harness.js <seed> [damage a tick]` plays one, and
`SOLAK_SAID=1` in front adds every line that was said. Its first run found a field that hid a method of the same
name, which no amount of reading had.

**One standing object to a tile.** A tile keeps one object of a shape (a `GameObject` of type 10 is the standing
kind). Read in the game's own code, not assumed:

- the server's `ObjectManager.register` takes out of its world any object of the same type already on that tile in
  the same private area, and `deregister` sends "remove the object on this tile" whether or not the object it was
  given is still the one there (`src/.../entity/impl/object/ObjectManager.ts`);
- the client keeps one added object for each tile, plane and shape (`render/render/locs.ts`, `addedLocs`).

So a second object put on a tile deletes the first, and taking either away then clears the tile: a trap that is
still armed vanishes, a stalagmite goes on blocking a tile that looks empty. A fight puts things under players, so
this happens constantly: ten times or more in every pretend fight of the Angel of Death, once her harness was made
to count (she had been in the game with it for half a day). `place()` in both fights' `Arena` scripts therefore
keeps a list for each tile and registers only the one that matters most (`RANK`: what can be clicked, then what
blocks, then what lasts, then a passing mark; the newest among equals), and shows the next when that one goes. What
it returns is a handle for `remove()`, not the object. **Make the harness's stand-in for `ObjectManager` refuse a
second object on a tile**, as both harnesses now do, so the test fails when a script forgets.

**Keep a fight's objects off the tiles the scenery is anchored on.** In a private copy of a square the client
hides the map's own object of that shape on a tile as soon as the server adds one there, and does not put it back
when the added one goes (`render/loc/LocSlots.ts`, `suppressShapeSlotAt`). What counts is the tile a piece is
ANCHORED on (its south-west tile, the one its placement names), not every tile it reaches over. A big root or
stone can be anchored in the middle of the floor: Solak's grove has fourteen such tiles a player can stand on, and
one bomb mark on one of them would have removed a piece of the grove for the rest of the visit. The dry run lists
them (`client.sceneryAnchoredOnWalkable`), and `"anchorsFile": "plugins/bosses/<boss>/data/scenery-anchors.json"`
in the area recipe writes the list for the fight's script, which puts its object on the tile beside instead
(`clearOf()` in `Arena.Solak.js`; random tiles skip them at the source). The harness's `ObjectManager` refuses an
object on an anchor too. The Angel of Death's arena has none.

**A command that skips ahead must take the passing things with it.** A fight that queues "remove this mark in three
ticks" and a developer command that empties the queue (`::solakphase`) leave the mark on the floor for good.
`fight.sweep()` clears marks, seeds, roots, updrafts and the hand when a phase is skipped.

**Undo**: `node cli.js ports`, then `node cli.js undo <key>` (newest first when one place took two writes). The
originals are in `Server/server/backups/creator-studio-<name>-<stamp>/`.

**Limits**: the ground is flat (heights are in the models); scenery is non-solid; no textures and no sounds; one
map square per recipe; RS3 objects that are attackable in the fight are left out with `skip` and stood in by NPCs.
Scenery keeps RS3's full size: Vorago's cave walls stand 2,800 units tall, as they do in RS3.

### 5.15 Clothing that shows bare skin, placeholder colours, and where RS3 body labels go

```
node cli.js rs3 look 113899 --out look.png              # which part is cloth and which is skin (each part's material)
node cli.js new rs3 37993 --base 10400 --name "Beach Summer Fun top"       # base: an OSRS shirt that hides the arms
node cli.js set <draft> item.skinMaterials "[24232]"                       # those faces take the wearer's own skin colour
node cli.js set <draft> item.models.ground.skipMaterials "[24232]"         # inventory picture: the cloth alone
node cli.js colours <draft> female                                         # find the placeholder colours
node cli.js dye <draft> all --hue 13-16 --sat 4-7 --grey --scale 0.62 --light 22,72
node cli.js labels <draft> female                                          # where each RS3 body label went, and why
node cli.js render <top draft> --slot female --with <bottoms draft> --poses 808:0,858:6,423:4,395:4 --out set.png
node cli.js render <bottoms draft> --slot female --with <top draft> --poses 858:6,423:4 --yaw 2.6,4.1 --zoom 2.3 --centre 0,-105,0 --out waist.png
node cli.js port <top draft> <bottoms draft> --write                       # both in one write: one restart
```

RS3 swimwear, togas and most cosmetic outfits are a body with a little cloth on it: the model carries the wearer's
torso, arms or legs as well as the garment. Five things have to be right, and the Studio now does four of them by
itself. The worked example is the Beach Summer Fun outfit (game items 50449 and 50450, 28 Nov 2026).

**1. Skin takes the wearer's skin colour.** The client recolours the finished player, so any face coloured **4550**
(the body parts' own base skin colour) becomes the wearer's skin. `item.skinMaterials` lists the RS3 materials that
are skin (`rs3 look` names each part's material); those faces are written as 4550 whatever their texture. Without
it everyone wears one fixed skin tone. `item.rs3MaterialColours { "<material>": <game colour> }` forces any other
material to one colour. A slot's `skipMaterials` leaves parts out: use it on the ground model so the inventory
picture is the garment and not a torso.

**2. Placeholder colours.** RS3 clothes you can recolour come out of the cache in a placeholder (a bright green,
hues 13 to 16, with the trim in its real colour) in dozens of shades. `dye` turns every shade of one colour family
into another colour and keeps which faces are lighter and darker: `--hue` (and `--sat`) pick the family
(`colours` lists them; hue is colour >> 10), `--to <hue>,<sat>` or `--grey` is the new colour, `--scale` / `--add`
/ `--light min,max` set how light it ends up. It is saved in the slot as `edits.dye`. Take the real colours from
the owner's picture or the wiki. A lining can use the placeholder at another saturation: check `colours` again
after the first dye.

**3. Labels: which limb each point follows.** Every point of a worn model carries one label, and the game's
skeleton moves labels. `labels <draft> <slot>` prints, for each RS3 label on the model, where it is on the body,
which game label it was given and by which rule. The rules, in order (`lib/stretch.js mapLabels`):

| rule | meaning |
|---|---|
| `draft` | forced by the slot's `labelMap` (`labels <draft> <slot> --map 241=4`). Always wins. |
| `kept` | the base item (or the body parts it hides) uses the same label |
| `moves like N` | the base item does not use it, but the game's skeleton moves it exactly like the base item's label N and no joint turns around it. RS3 thighs are **43 / 44**: the skeleton turns them with the hip rings, and no OSRS trousers carry them (an OSRS thigh is only its two rings, which are pivots). |
| `body table` | an RS3 body part the skeleton does not have (`RS3_BODY`): **241** belly down to the hips becomes 4, the torso's bottom rim; **216**, the ring under the chest, becomes 8 |
| `bone` | the label most points of the same RS3 bone were given |
| `surface` | the nearest placed point **along the mesh** |
| `nearest` | the nearest placed point through the air (parts joined to nothing: RS3's marker triangles) |
| `waist ring` | see 4 |

Read `bone`, `surface` and `nearest` rows first when a limb tears: those are the ones the Studio worked out for
itself (`build` lists them as `labelsWorkedOut`). What went wrong before these rules: the thighs (43 / 44) were
handed to whichever valid label was nearest, so the top of each thigh followed the pelvis and the bottom followed
the shin, and the leg came apart at hip and knee; the belly (241) was handed to the nearest point in space, which
for a hanging arm is the forearm, so strips of belly swung up with the arms. **Nearest through the air is wrong
for a body: limbs hang beside it.** If a new RS3 body label turns up that the skeleton does not know, add it to
`RS3_BODY` once it is understood; until then `--map` it in the draft.

**4. The waist.** The game's own trousers end in a waist ring (labels 30 and 29) that turns with the torso, so a
bow or a twist stretches the cloth between waist and hips. An RS3 leg model is one rigid pelvis (41) right up to
its top edge, and the torso then lifts off it at the back: in a bow you see through the body. The slot's `waist`
(`auto` by default; `false` off; a number = how many units deep) gives the top of an RS3 leg model, as deep as the
base item's own ring, label 30, and those faces are never cut into plates. The build's steps say when it did. It
applies to every RS3 leg model without points that move with the waist, so re-porting older RS3 legs adds it too.

**5. Skin-tight things stretch; they are not cut.** The stretch fixer turns faces that stretch past the base
item's own limit into rigid plates. That is right for armour and wrong for a body: a rigid plate of skin looks like
a shard floating off it, and where two plates part you see through. An item with `skinMaterials` is never cut
(unless a slot says `plates: true`); the faces past the limit are reported as `leftWholeOnPurpose`, not as a
warning. Expect the hips of tight bottoms to reach about 4x in a lunge (395:4) and a kick (423:4): that is the
cloth being pulled, as the game's own trousers are.

**Check the set, not the piece.** `render --with <other draft>` wears several drafts together: a top can look
perfect over the default trousers and gape over its own bottoms. `--zoom`, `--centre` and several `--yaw` values
look closely at one join (height is negative: the waist is about y -115, the neck about -165). Poses that find
faults: 858:6 (bow: the waist), 423:4 (kick: hips and knees), 395:4 (slash: shoulders and hips), 824:3 (run).

**Which sex.** `new rs3` fills `male` from RS3's male model and `female` from its female one. When the owner
wants one look on everybody (he asked for the female Beach Summer Fun outfit), point both slots at that model:
`set <draft> item.models.male.source.model <female model id>`. The body then comes with the garment on either
sex, and the wearer's own head, hands and feet join it cleanly. RS3's male Beach Summer Fun models (113901,
113900: an open shirt and shorts) are not ported. A first build of them showed black faces on the shorts (most
likely RS3 marker faces in a part that has no material, which the converter draws), the shirt lining still in the
placeholder colour (it is the placeholder at saturation 3, so it needs a second dye) and heavy stretching in the
seat of the shorts. They need that work before they are worth wearing.

**Two new items in one write.** `port <a> <b> --write` writes both and restarts once. Until 28 Nov 2026 two *new*
items ported together were handed the same free item id and model ids (the second row replaced the first); the
batch now tells each item what the earlier ones took. Always read the dry run's ids before `--write`.

### 5.16 Animation smoothing in the viewer

The game client has an **Animation Smoothing** plugin (as RuneLite had; off until the player turns it on;
`client/game/plugins/animationsmoothing`). With it on, a keyframe animation is not shown frame by frame: each
frame is drawn part of the way toward the next one. The Studio's viewer has the same switch, **Smooth animation**,
next to Stretch colours. It is remembered in the browser. Judge every ported or made animation both ways: players
will see either.

- **The rule is the client's own** (`client/rs/model/Model.ts transformInterpolated`), copied in `lib/anim.js
  blend(a, b, amount)`: the two frames are lined up by each transform's place in the skeleton; a transform one frame
  leaves out counts as at rest there (0, or 128 for a scale); moves and scales go in a straight line, turns go the
  short way round, and a turn of exactly half a circle snaps instead (a part that flips every frame would otherwise
  spin). See-through (alpha) changes are not blended. Amount 0 is exactly the first frame, 1 exactly the second.
- **How far**: the game counts 20 ms cycles 1..length inside a frame and blends by `cycle / length`
  (`Anim.smoothAlpha`). So on the last cycle of a frame the pose already is the next frame, and the picture changes
  50 times a second instead of once a frame.
- **Which frame is next** (`Anim.nextFrame`): the following one. After the last frame the game goes back
  `frameStep` frames if the animation has one (`osrs.animation(id).loopTo`; a custom animation takes it from its
  `template`), restarts a stand / walk / run pose from frame 0, and otherwise the animation is over. The viewer
  always replays from frame 0, so it blends the last frame into the first only when frame 0 really is what the game
  shows next: an NPC's own stand and walk, the player's stand / walk / run / turns, an animation whose `loopTo` is
  0, and an animation draft with `loop` on. An attack or emote holds its last frame, as in game.
- **Never smoothed**: the game leaves 23 animations alone because they break when blended (`Anim.SMOOTH_EXCLUDED`,
  RuneLite's list: the demonbane cast 8977, the wyrm's, mill sails...), and the stand / walk of four NPCs
  (`SMOOTH_EXCLUDED_NPC_IDLES`). The viewer does the same and strikes the switch through while one is playing.
  Bone-animated (skeletal) animations are never blended: they already have a pose per cycle.
- Frames carry each transform's place in the skeleton as a sixth value (`[type, labels, x, y, z, place]`, from
  `osrs.js decodeFrame` and `animedit.js poseOps`). Frames without it are lined up by what each transform is, which
  gives the same pose (the test checks this on real animations).
- `node test/anim-smoothing/run.js` runs the client's own smoothing cases against the Studio's code;
  `node test/anim-smoothing/run.js cache 808,819,60501` adds every frame pair of those animations from the game.
- What to look for with it on: a limb that swings the long way round or dips toward its rest pose between two
  frames means one of the frames leaves that joint out (it counts as at rest there); give the joint a value in
  both frames. A part that pops instead of gliding is a half-turn between frames, or frames of 1 cycle (there is
  nothing between them to show).

### 5.17 117 HD: the viewer and the pictures drawn the way the game's 117 HD plugin draws

The game client has a **117 HD** plugin (xRSPS -> 117 HD; off until the player turns it on;
`client/game/plugins/hd`, a port of RuneLite's 117 HD). With it on, a model does not look like its file: the light,
the colours and the shadows are the plugin's. The viewer has the same switch, **117 HD**, next to Smooth animation,
with two choices that appear when it is on: **Light** (which area's light) and **Drawn by** (which of the game's
renderers). All three are remembered in the browser. On the command line `--hd` does the same to every picture:

```
node cli.js render npc:2215 --yaw 5.7 --out std.png                       # the standard light
node cli.js render npc:2215 --yaw 5.7 --out hd.png --hd                   # the same, as 117 HD draws it
node cli.js render npc:2215 --out gwd.png --hd-light GOD_WARS_DUNGEON --hd
node cli.js render <draft> --slot male --out worn.png --hd-renderer webgl --hd
node cli.js hd lights                                                      # every area and its light
node test/hd/run.js game                                                   # the rules, and that they still match the game client
```

Put `--hd` last or before another `--flag` (a word after it would be read as its value). Open
`http://localhost:4777/ui/hd-check.html` to test the viewer's shaders in the browser and on the graphics card in use.

**What 117 HD does to a model** (`ui/hd.js` has each rule with the client file it comes from)

- **A player or an NPC is lit from its unshaded colours.** The plugin "replaces baked shading with smooth
  lighting": the game's own lighting of the model is thrown away, so **an NPC's `ambient` and `contrast` do nothing
  with 117 HD on**. A creature toned to look right with RS3's ambient 74 in the standard light is lit like any
  other in HD. Check both.
- **Its normals are smooth.** Every face's unit normal is added to all vertices that sit on the same spot in the
  rest pose, whichever part they belong to, and the sum is rebuilt for each pose (`render/buffer/ActorNormals.ts`).
  A hard edge whose two sides share their vertices is rounded off; parts that meet at shared points (a top and the
  arms under it) shade as one surface. Hidden faces take no part.
- **Anything else keeps the game's shading and is lit again face by face**: an item lying on the floor, scenery.
  The viewer's "Item model" view and `render --slot ground` do this (`hdKind: 'scenery'`).
- **A textured face** starts from neutral brightness (90 / 127) times the texture. The Studio shows a texture as its
  average colour, so 117 HD's own replacement textures and their normal maps are not shown.
- **Light**: colour = surface x (ambient + sun x how far the surface faces the sun x shadow), in linear light. The
  default area has a white sun of strength 2.8 x 0.9 from the south-west, 52 degrees up, and a blue ambient of
  0.75 x 0.74; sides turned away from the sun go dark and blue. Caves and rooms (pitch 260) are lit from almost
  straight above, each with its own colours: `hd lights`. Areas with no row of their own, the custom arenas among
  them, use the default.
- **Shadow**: what the sun cannot see gets half the sun (strength 0.5). Only faces turned toward the sun and at
  least half opaque cast. The map has one texel per 3.1 game units at the default draw distance of 25 tiles (6.0
  from 48 tiles up) and is read with a 3 x 3 filter, so shadows on a model are soft and a little blocky close up,
  as in game.
- **The end of the frame depends on the renderer** (the game's GPU plugin, "Renderer"; Automatic takes WebGPU when
  the browser has it). WebGPU: exposure 0.6, the ACES filmic curve, saturation 1.12, gamma 2.2. WebGPU with its HDR
  switch off: no exposure and no curve, so it is the brightest. WebGL: saturation 1.12, x 0.6, gamma 2.2, no curve.
  The same model differs visibly between the three; ask the owner which one his game uses.

**Not drawn** (say so): ambient occlusion (the dark in creases; WebGPU only), bloom, depth of field, fog and mist,
lamp and torch light, HD textures and normal maps. The floor under the model is the Studio's own, there for the
shadow to fall on; it is not the game's ground.

**Keeping it true.** `node test/hd/run.js` checks the rules against themselves, the palette and the command line's
renderer; with `game` it reads the game client's plugin and fails if a number the Studio copied has changed there
(0.74, 0.9, 0.6, 1.12, 0.5, 2048, 48, the shadow bias, the normal packing, all 121 areas). After a client update,
run it; if the areas changed: `node test/hd/make-environments.js <game client folder> > ui/hd-environments.js`.
The light data is 117 HD's (BSD 2-Clause): `docs/LICENSE-117HD.txt` travels with the Studio.

**Brightness.** The Studio's palette raises colours to the power 0.8. The game's Screen brightness slider sets that
power (1.0 at 0, 0.75 at 50, 0.5 at 100) and starts at 50, so a game at its default shows mid-tones about 6%
brighter than the Studio does, with or without HD. Not adjustable in the Studio yet (section 12).

### 5.18 A creature of several NPCs, helpers and stand-ins, written as one change (`rs3 npc`, `create.npcs`, `together`)

Solak (`::solak`) is five RS3 NPCs on one model, three more creatures with models of their own, several things RS3
draws with particles alone, three people on RS3's human skeleton, an arena and a fight. All of it went in as one
write (28 Nov 2026, undo key `2026-11-28-161350-solak`).

```
node cli.js rs3 npc solak                          # every RS3 NPC with those words in its name
node cli.js rs3 npc 25513                          # one: its models, size, light, options, animation set, stand / walk / turn
node cli.js rs3 look 37467+37442 --out look.png    # several models joined, as RS3 draws the creature
node cli.js boss recipes/solak.json --out sheet.png --props props.png
node cli.js area port recipes/solak-arena.json --out top.png --view view.png --extras extras.png
node test/solak-fight/harness.js all               # 60 pretend fights (5.14, "The fight that goes with a place")
node cli.js together recipes/solak.json recipes/solak-lasher.json recipes/solak-rootling.json recipes/solak-core.json recipes/solak-arena.json --name solak
node cli.js together <the same list> --name solak --write      # one backup, one restart, one undo key
```

**Read the RS3 NPC first (`rs3 npc`).** It prints the definition as the cache has it: every model (and which of them
has nothing to draw), size, scale, ambient and contrast, combat level, options, recolours, the animation set and its
stand, walk, run and turn sequences with their skeleton and whether each can be converted. `complete: true` means the
definition was read to its last byte; `stoppedAt` names a code the reader does not know, and then nothing after it
can be trusted. In build 950 all 32,905 definitions read complete (codes 185, 187, 188, 189 and 253 were worked out
for that: a flag, two morph tables with a 3-byte varbit, a block with its length in front, and one byte) and all
4,930 animation sets (code 52 is a count, then a sequence, a weight and one more byte for each). The other forms of
a creature (rooted, freed, a later phase) are usually the ids beside it. What an animation is FOR is not in the
cache: the set proves stand, walk, run and turn and nothing else.

**A creature can be drawn from several models, and one of them may be nothing you can see.** Solak's definition
lists 37467 and 37442. The second has no visible face: it is 75 hidden points, three for each of 25 labels, and
those are the points his joints turn about. Ported from 37467 alone, 25 joints had no pivot, turned about the floor
under his feet, and his hands, shoulders and feet flew off in every animation (the dry run said
`pivotsWithNoVertices: 25`). Give every model the definition names: `"model": { "rs3": [37467, 37442] }`.
`rs3 npc` says "Port it WITH the others" beside such a model, and `rs3 look a+b` draws them joined.

**Whole-body moves are a quarter of the stored number.** A legacy RS3 frame's moves (and the offsets of its pivots)
are in RS3 model units, four to a game unit: the same four a model's points are divided by. Until 28 Nov 2026 the
Studio wrote them as they were, so everything that moved a whole creature moved it four times too far. Rotations
were never affected, which is why two bosses went into the game with it and nobody saw: a body that turns the
right way and travels too far still looks like the same move. The proof is the Volatile rootling: its model hangs
1,973 raw units under its own origin and every one of its animations lifts it 1,972. In RS3's units that stands it
on the floor; written unscaled it flew eleven tiles into the air, and its rows on the sheet were empty. Solak's walk
sways 307 either way: a little over half a tile in RS3's units, two and a half tiles unscaled. `lib/rs3anim.js` now
divides by `MOVE_UNITS` (4) and marks each skeleton row it writes with `"moveUnits": 4`.
**A row without that mark was written the old way, and the next run of its recipe repairs it**:
the animations the recipe ports are converted again, and every other animation on the row is corrected where it is
(`rescaleMoves`, which reads the stored frame and writes it back with the moves and pivot offsets divided). The dry
run lists both. A model that was cut into plates against the old animations is measured again, so its file can
change too (Vorago's did: fewer faces stretch when he is not thrown about). **After this fix, dry-run every boss
recipe**: a note that a skeleton row "was written before moves were put into game units" (`repairs` in a `together`
report) means that boss is still playing the old moves in the game.

**Several NPC rows from one recipe (`create.npcs`).** `"create": { "npcs": [ ... ] }` takes a list, each entry
shaped like `create.npc` (5.11):

- *Other forms of the same creature.* RS3 gives Solak five NPCs on one model (waiting, fighting, rooted, his
  conscience, freed): different names, options, sizes and stand animations. Each entry needs its own `"id"`, since
  they share the model and cannot be told apart by it. The script changes form with
  `npc.setNpcTransformationId(id)` (-1 puts the first one back), which keeps the NPC, its health and who is
  fighting it.
- *Helpers that stand as a static model.* `"model": "<file of one of the recipe's props>"`. A prop may be nothing but
  a glowing ball: leave `rs3` out and give `orb` (and `lift`, in game units, so it sits on the floor: a ball of
  radius 40 needs 45). Solak's rooted arms and legs, the anima storm and the eruptions are these.
- *Stand-ins that borrow a game NPC's body.* `"model": null` with `"base": <game NPC id>` and an `"id"`: the row
  keeps the base NPC's models and animations and takes the new name and options. Merethiel, Erethdor and his
  manifestations are game elves: their RS3 bodies are on RS3's human skeleton, whose animations are the bone kind
  the Studio cannot convert yet (section 12).

Creatures with a model and skeleton of their own (the lasher, the rootling, the core) each get a recipe of their
own, because a recipe is one model and one skeleton.

**The server needs its own definition for each new NPC, and the recipe does not write it.** The client's row
(`custom-definitions.json`) is what the player sees: the name, the options in the menu. The server keeps a second
one (`NpcDefinition.definitions`) with what it acts on: the name and options a click is matched against, whether it
can be attacked, its defence levels and bonuses, its attack and death animations. A custom NPC with no entry gets
the shared default: no name, so `api.onNpcInteraction("Solak, Guardian of the Grove", { "Talk to": ... })` never
fires for it, and a human's punch. The fight's own plugin makes the entries at server start
(`defineNpcs()` in `recipes/solak/solak/Arena.Solak.js`): a copy of a like NPC's definition with the name, size,
options, `attackable`, defence and animations set, put into the map under the new id.

**Things RS3 draws with particles alone.** The game cannot put particles on an NPC or on scenery. Say so to the
owner, and put something plain where the thing is, so that there is something to click or to step away from:

- on an NPC: a bare prop with an `orb` (above);
- on the floor: an `extras` entry in the area recipe that is only an `orb` (no `loc`, no `model`):
  `{ "symbol": "mark", "orb": { "radius": 58, "shell": [240, 90, 40], "flat": 0.1 } }`. `flat` squashes the ball
  (0.1 is a disc lying on the floor, 2.6 a tall column); `name` and `actions` make it something to click (RS3's
  "Rooted hand" is an object with no visible model, and here a ball with its option "Run up").
  `area port --extras extras.png` draws every extra on one tile of floor, from above.

Their sizes and colours are the port's own choice. Write that in the recipe (`why`) and tell the owner.

**A recolour that matches nothing is for particles.** RS3's NPC definitions carry recolours (Solak's core:
34911 to 35762). Put in a recipe (`"recolour": [[from, to]]`) the dry run says when no point of the model has the
colour. Leave it out then and note it: it recolours an emitter, not the model.

**Several recipes as one change (`together`).** Each recipe alone would plan against the server as it is: five
writes, five restarts, and four of them changing `custom-seqs.json`, `custom-models.json`, `custom-definitions.json`
and `npc-combat-defs.json` one after another. `together` plans them in the order given, each on top of what the
ones before it would write (the Studio's server reader answers with the pending file instead of the one on disk),
and writes the lot once: one backup folder, one restart, one undo key (`--name`). A file two recipes change is
written once, as the last one left it. The report is short for each recipe (`--full` prints each whole report,
`--files` every file). Put a boss before its helpers and the arena, with its scripts, last. Look at each recipe's
own pictures first; `together` draws none.

**Plan now, write later (`--stage`).** A plain `together --write` plans and writes in one go: what goes into the
game is a fresh plan, not the one you read. With `--stage` the planned set is kept in a folder, so the write is
exactly the bytes that were looked at, and the recipes can be planned one command at a time (planning is quick when
nothing is drawn: Solak's eight recipes took 21 seconds; but a cloud agent's link to the owner's computer stops any
command after three minutes, and a set can outgrow that):

```
node cli.js together recipes/solak.json --stage ../stage-solak --fresh     # begin a set (several recipes may be given at once)
node cli.js together recipes/solak-lasher.json --stage ../stage-solak      # each next one is planned on top of the set
node cli.js together recipes/solak-arena.json --stage ../stage-solak
node cli.js together --stage ../stage-solak --name solak --files           # the whole set: every file, and what the write would do
node cli.js together --stage ../stage-solak --name solak --write           # one backup, one restart, one undo key
```

The folder holds the planned bytes of every file and nothing of the game's (`lib/stage.js`); put it anywhere outside
the server. Before a recipe is added and before the write, the set is checked and refused if a server file it would
replace has changed since planning began, if a recipe or a script it installs was edited afterwards, or if a planned
copy is damaged: begin again with `--fresh` then. A recipe that reports a problem is not added. A set that has been
written is closed and cannot be written twice.

**Three places in one map square.** RS3 runs Solak's fight on three planes of one square at the same heights: the
grove, the air round the anima storm, and the inside of his mind. The game's client draws every plane above the
player's over the one he stands on, so three planes here would be three groves drawn through one another. The
script shows the square three times side by side instead, 128 tiles apart in one 24 x 24-chunk instance
(`TemplatedInstanceArea`, `setChunk` three times over), which is further than anything is ever sent to a player.
An arena tile is the same pair of numbers in each (`area.local(tile, "mind")`).

**Numbers that are not RS3's.** RS3's fight is written for players with RS3's health, gear and abilities. Where one
of its numbers cannot be met in this game at all (a stun that needs an ability the game does not have), the fight's
data file keeps the softened value under `softened` with RS3's own beside it, and nowhere else. Everything outside
that block is RS3's. Tell the owner which few they are.

### 5.19 The RS3 bosses tab: look at any frame-animated RS3 creature, port it when ready (`rs3boss`)

The app's **RS3 bosses** tab and the `rs3boss` command are one thing (`lib/rs3boss.js`). It does not port in a new
way: it writes the same recipe a person writes by hand (5.9, 5.11, 5.18) and gives it to `lib/bossport.js`, so what
is shown is exactly what would go into the game.

```
node cli.js rs3boss index                       # once per RS3 cache: which skeleton every RS3 animation moves
node cli.js rs3boss list                        # the known bosses in their groups
node cli.js rs3boss build                       # build every listed boss once and keep it: the app then opens each at once
node cli.js rs3boss list gorvek                 # any RS3 NPC by name, grouped the same way
node cli.js rs3boss look "kalphite king" --out workspace/tmp/kk.png      # built as a port would; nothing written
node cli.js rs3boss port 16697 --attack 19435 --death 19447              # dry run
node cli.js rs3boss port 16697 --attack 19435 --death 19447 --write      # one change: model, animations, NPC row
```

**What it works out by itself, all from the cache.** The creature's models, size, scale, light and options (its NPC
definition); its stand, walk, run and turn (its animation set; a creature with no plain stand stands with its first
"other way of standing", as the King Black Dragon does); and every other animation made for the same skeleton. For
that last part it needs to know which skeleton each RS3 sequence moves, which a sequence does not say: its frames
do. `rs3boss index` reads the first frame of every sequence once (28,775 frame groups on build 950) and keeps the
answer in `workspace/cache/rs3-seq-skeletons-<cache>.json`. It works for a few seconds at a time and saves as it
goes, so a stopped run loses nothing; the app does the same in the background the first time a creature is opened.

**What it cannot know: what each animation is for.** Only stand, walk, run and turn are named by RS3's data. The
others go by their RS3 number. The attack and the death are for a person to pick, from the RS3 server's fight code
or a recording, never by how they look. Without an attack the NPC is ported with no Attack option (a custom NPC
that can be attacked with no combat line gets the human punch, which tears its model). With `--attack` it gets a
combat line with `block: -1`.

**The groups.** A creature is listed under what was found for it, not under what is hoped:

| Group | Meaning |
|---|---|
| Works now | frame-animated, and its model and every listed animation fit the game's format |
| Works in part | it is shown and ports, but some animations are left out: each moves more than 255 transforms at once |
| Not yet: too big for the game's format | frame-animated, but its stand does not fit, or its model has more bones than 255 numbers can hold |
| Not yet: new bone animation | its stand is RS3's newer skeletal animation, which the Studio cannot convert |
| Not yet: could not be read | its stand could not be read at all (The Magister, Nakatra) |

The list starts from each creature's own stand (`classify`), then what `describe` found the last time it was opened
(kept in `workspace/cache/rs3-boss-verdicts-<cache>.json`), then, for the known bosses, what building all of them
found on build 950 (`SURVEY` in the code). On 28 Nov 2026 that was: 37 work, 4 work in part (the Twin Furies, Nymora
and Avaryss: 40 of 44 animations; Seiryu: 3 of 10), 3 do not fit (Gorvek and Vindicta together, Astellarn, the Black
stone dragon), 21 are bone-animated, 2 could not be read. The owner's rule (28 Nov): leave the ones over the limit
alone until the limit itself can be lifted.

**The game's two limits**, checked in `describe` the same way `bossport.plan` checks them:

- *An animation moves at most 255 transforms.* A skeleton row holds 255. A skeleton with more is shared over several
  rows (5.11), which works as long as each animation alone needs 255 or fewer. One that needs more is first counted
  again without the transforms that never change anything in it (a turn of nothing, a resize to the same size:
  `needOf(..., live)`; Kree'arra's 19905 goes from 256 to 244 this way and plays the same). If it is still over, it is
  left out and said.
- *A model numbers at most 255 bones.* RS3 labels go higher. When a model carries more than 255 different labels,
  the ones the skeleton always moves together take one number (`labelGroups`: two labels are one bone when exactly
  the same transforms name them). Araxxi's 352 labels are 195 numbers; nothing moves differently. If even that
  leaves more than 255, the creature does not fit.

Lifting either limit means changing the game client's own formats (a model's bone label is one byte; a frame's and a
skeleton's transform count is one byte). That has not been done.

**Found while building all of them** (so they are not found again):

- *A colour change takes two numbers.* Build 950 stores each value of a type-7 transform as two smarts, like a turn's
  sine and cosine. Read as one, 20 of the Kalphite King's 48 animations had frames that did not end where they
  should. `decodeFrame` now tries that layout when a skeleton has a type-7 transform. The game has no such transform,
  so the value is read past.
- *The first NPC a name finds is not always the one to show.* NPC 22458 "Vindicta" carries Gorvek's model too, and
  her on-foot animations never move him: he stands frozen with his wings out. The fight's own NPCs are 22459
  (Vindicta), 22463 (Gorvek) and 22460 (both). Read the ids around a boss (`rs3 npc <id - 3> ... <id + 3>`) and look
  at the picture before listing one.
- *A pivot that no point carries is not a fault by itself.* Telos has 22: twenty-one belong to parts this model does
  not have, and one is the whole-body pivot, which RS3 places with the frame's own offset. The game reads it the same
  way. It is a fault only when the turn after it moves real points and RS3's model has points for the pivot that
  the port dropped (Solak, 5.18).

**What a port from here writes.** `data/models/<name>-<rs3 id>/osrs.dat`, its animations in `custom-seqs.json`
(ids from 62000; skeleton rows from 65440), its NPC row and, with an attack, its combat line. The recipe is saved in
`workspace/boss-recipes/<name>-<rs3 id>.json`: porting the same creature again keeps every id, and
`node cli.js boss <that file>` rebuilds it by hand (give it a `tone`, a different `tris`, props). A creature whose
very name already stands on the same RS3 skeleton in the game (Vorago, Solak: ported by recipe) is refused, because
a second copy helps nobody; a different creature on a shared skeleton (Nex, beside the Angel of Death) ports with
skeleton rows of its own.

**What it decides for you, and says.** Triangles: as many as one model file holds (it starts at 5,800 and steps down
if the file is over 65,000 bytes). Tone: none, unless the planner's own warning fires in the creature's own light
(runs into white: `max 0.65`; goes black: `gamma 0.7`); the note says so, and a tone is a judgement, so look. Plates:
`auto` (5.12). A creature on a skeleton many creatures share (Amascut: 473 sequences) lists the 80 nearest its stand
and ticks only the named ones.

**The view is kept, so the app opens a boss at once.** Building one takes seconds (its model is measured in every
frame of every animation: Nex about 7 s, the Corporeal Beast 2 s), and it comes out the same every time for the same
cache and the same code. `viewOf` therefore keeps the tab's view of each creature in
`workspace/cache/rs3boss-<cache>/<rs3 npc id>.json`: its model, what was found about it, and its animations as game
rows (about 19 MB for the 41). `node cli.js rs3boss build` makes all of them ahead of time (three minutes; run it
again until `left` is 0). Each file carries a hash of every file in `lib/`, and a file made by other code is built
again when the creature is next opened, so **after any change under `lib/`, run `rs3boss build` again** or the owner
waits for each boss once more. `<cache>` is made from the sizes of the RS3 cache's index tables, not from its path:
the owner's app and an agent's shell see the same cache under different paths and must find each other's files (the
animation index uses the same name). A dry run or a port with choices (ticks, an attack) is always planned fresh;
the kept view is only what the tab shows.

**In the app** the animations are chosen the way the Game NPCs tab does it (the owner asked for exactly that, 28
Nov): a list called **Play one of its animations** on the right, and the same list in **Animation** above the model,
which now holds the shown creature's own animations for an NPC or a boss and the player's for a worn item
(`animChoices` in `ui/app.js`). The tick boxes, the attack and the death are inside **Port it into the game**, which
starts closed.

**Not part of it:** the fight (a script), helpers and projectiles (props), the arena (5.14). Those are still recipes
written by hand and joined with `together`.

Checks: `node test/rs3boss/run.js` (8, on a made-up cache: the colour-change frame, label groups, the index, the
groups, a creature's list, its recipe and ids, the two limits, the kept view).

### 5.20 The RS3 NPCs, RS3 pets and Game pets tabs (`rs3npc`, `pets`), added 29 Nov 2026

Kofi asked for every RS3 NPC the Studio can show, with its animations, in a tab like the bosses, the ones it cannot
show listed too, and a tab each for RS3's pets and the game's own pets. All of it is `lib/rs3boss.js`: an NPC opens
through the same `describe` / `viewOf` / `port` as a boss.

- **The human skeleton reads now.** Four skeletons of build 950 begin `ffff`, a version byte (5), then the usual
  list: 0, 1231, 3660, 3665. Skeleton 0 is the one every human-shaped creature shares (11,690 animations; 9,517
  NPCs stood with it and all were "could not be read"). After its list it also carries the bones of RS3's newer
  system, which frame animation does not use. `lib/rs3anim.js decodeBase` reads both. A human needs both of the
  game's limits handled (350 transforms, labels to 316); the existing code does it (Man: 91 labels renumbered, 154
  transforms in one row). Looked at: Man, Hans, Woman, Thief, standing, walking, running.
- **A creature with no animation** (`group: 'still'`): RS3 gives it no animation set, or a set that names no stand,
  walk or run. It is shown and ported as its model stands: recipe `"model": { ..., "still": true }` with no
  `animations` section (`lib/npcport.js buildStillFromRs3`, no bone labels), NPC fields with every animation -1.
- **The survey** (`buildSurvey`, `node cli.js rs3npc survey`): every named NPC put through `examine()` once and kept
  in `workspace/cache/rs3-npc-survey-<cache>.json` (rows `[id, name, level, group, note, skeleton, pet]`). To keep it
  to minutes it reads a creature's models only when its skeleton is over one of the limits, and only the animations
  its set names, not their 80 neighbours. So **the survey is a sorting, not a test**: opening an NPC runs the full
  `describe`, and its verdict is kept (`rs3-boss-verdicts-<cache>.json`) and overrides the survey's row. Put
  `SURVEY_V` up when `examine` changes what it decides. Through the work shell a survey takes about five minutes.
- **Build 950, 29 Nov:** 28,400 named (4,505 definitions have no name): works 23,642, stands still 1,614, works in
  part 7, too big 29, bone animation 2,463, could not be read 645 (367 a model that does not read, 228 nothing to
  draw, 50 no stand). Built and looked at, of all those: seven (Hans, Woman, Thief, Runebound behemoth, Fly trap,
  Mallory, Kitten), plus the Man. Say that when asked how many work.
- **Pets** (`isPet`): NPC parameter 477 (RS3's pet list), 5051 (bought as a token), or 75 (the item it is carried
  as) when that item is not a pouch, scroll or contract; never one with an Attack option. 1,035 distinct pets; 830
  more NPCs look exactly like one of them and are left out of the tab. A few quest followers carried as an item
  (Zanik) count as pets by this rule.
- **Game pets** (`Studio.pets`, `node cli.js pets`, `/api/search?kind=pet`): game NPCs with the cache's follower
  mark (OSRS NPC code 122), the server's bundle NPCs included (Lil' Angel 17005). 311 in Kofi's game. The server's
  own pet table (`plugins/npcs/Pets.plugin.js`) is not read.
- **Not built:** making a ported RS3 pet a real pet (item, follower mark, a line in the server's pet table); adding
  an animation outside the listed 80 by its number (needed to give a human an attack or death animation).
- `rs3npc rebuild` is the older command of that name and still works.

## 6. Draft files (`workspace/drafts/<slug>.json`)

Edit with `set <draft> <dotted.path> <json>`; `show <draft>` prints it.

**Item**: `name`, `item.baseItemId` (-1 none), `item.aliasBase`, `item.examine`, `item.inventoryActions` (5 slots),
`item.isTradable`, `item.itemDef` (`equipmentType`, `weaponInterface`, `bonuses[14]`, `requirements[23]`, `value`,
`standAnim` `walkAnim` `runAnim` `attackAnim` `blockAnim`), `item.specialAttack {from, energy}`, `item.recolor
[[from,to]]`, `item.icon {auto, zoom2d, xan2d, yan2d, zan2d, offsetX2d, offsetY2d}`, `item.replaceId`,
`item.particles`, and `item.models.<ground|male|female|male1|female1|male2|female2>`:

```
{ "source": { "type": "rs3" | "osrs" | "custom" | "file" | "none", "model": <id> | "file": "<folder/x.dat>" | "path": "<abs>" },
  "mode": "ground" | "weapon" | "armour" | "cape" | "asis",
  "maxTris": 1400, "tint": true, "label": 50, "fit": { "scale": 1, "offset": [0,0,0] },
  "pads": "auto", "pivots": "auto", "plates": true, "threshold": 1.4, "fix": false, "relabel": false,
  "labelMap": { "<rs3 label>": <game label> }, "waist": "auto", "skipMaterials": [<rs3 material>],
  "edits": { "scale": 1, "rotate": [0,0,0], "translate": [0,0,0], "recolor": [[from,to]],
             "dye": [{ "hue": [13,16], "sat": [4,7], "to": { "hue": 0, "sat": 0 }, "lightScale": 0.62, "light": [22,72] }],
             "paint": { "faces": n, "list": [[face, colour]] } } }
```

Clothing that shows skin (5.15) also uses `item.skinMaterials [<rs3 material>]` (those faces take the wearer's skin
colour, and the item is never cut into plates) and `item.rs3MaterialColours { "<rs3 material>": <game colour> }`.

**NPC**: `name`, `npc.baseNpcId`, `npc.fields {...}`, `npc.models` (null = the base's; else a list of model specs),
`npc.combat {anims{attack,block,death}, maxHit, attackType, respawn, deathTicks, huntRange}`, `npc.spawns [{x,y,level}]`.

**Animation**: `name`, `anim.for` (`player` | `npc:<id>`), `anim.template`, `anim.fine` (16), `anim.step` (2),
`anim.ease`, `anim.endHold`, `anim.keys [{ "t": <ticks>, "pose": { "<group id>": [x,y,z] } }]`.

## 7. Port, undo, check

```
node cli.js port <draft> [more drafts]     # dry run
node cli.js port <draft> [more] --write
node cli.js ports                          # every port and repair, newest first, with its undo key
node cli.js undo <key>
node cli.js restart-status [since ms]
```

Porting a draft again updates what it made before (same ids). Undo puts the previous rows and files back; files a
port created are moved to a `_to_delete` folder next to the server, never deleted. In standalone mode the same
happens inside `export/`.

`boss` and `area port` write through one piece of code (`Porter.writeSet`): one backup folder, one undo key, files
that are already as planned left alone, and a `restart` line in the result that says whether the server restarts by
itself, was asked to, or was left running (`--no-restart`, 5.14). `node test/write-set/run.js` checks all of that
on a made-up server folder.

## 8. Symptom to cause to command

| The user says | Likely cause | First command |
|---|---|---|
| "the arm/leg stretches to the floor", sheets from a limb down | missing pivot on a worn item | `diagnose item <id>` |
| "a grey bit stretches from leg to leg / between two parts" | fused vertices | `gamecheck npc <id>` |
| "the boss is a mess of spikes / sheets when it attacks" | fused vertices and missing pivot markers | `gamecheck npc <id>`, then 5.9 |
| "the colours are washed out / white / wrong" on an RS3 port | texture used without the vertex colour | 5.9 (bosses); `tint` for items |
| "big flat shards, glows are solid" | see-through RS3 effect layers baked solid | 5.9 |
| "shoulder pads flip over the head" | RS3 pauldrons on the arm bone | `set <draft> item.models.male.pads chest` |
| "it floats / sits too low / too big" | fit | `item.models.<slot>.fit.offset` / `.scale` |
| "the icon is tiny / off-centre" | icon | `set <draft> item.icon.auto true`, or zoom/offsets |
| "the boss barely moves" / "the animation is tiny" | skeleton row's `rotationDivisor` too big (16 for RS3 legacy frames) | 5.9 rule 3; `boss <recipe>` reports it |
| "it plays the wrong animation for that attack" | animation roles guessed by eye in the script | 5.9 rule 1 |
| "part of it is missing" (face, teeth, weapon) after an RS3 port | an opaque glossy material treated as see-through | `rs3 look <model>`, read `materialSays` and `leftOut` |
| "nothing custom shows up after a port" | a loader threw, or the server cannot load that kind | `restart-status`, read `errors`; `status`, read `capabilities`; `undo` |
| "the RS3 item I want is not in the search" | no cache loaded, a cache the reader half understands, or a name list from before | `rs3check`; section 0.1 |
| "the RS3 tab is empty" | no RS3 cache set | `setup`, then `setup --rs3-cache <folder>` |
| "the boss stands in a T-pose but its outline moves" | bone-animated boss; the render workers have no custom animations | `skeletal check <group>`; 5.11 |
| "the body does not follow its outline" / "it disappears when it jumps" | poses built in a worker, some frames late | 5.11 |
| "its attack starts and stops straight away" | a block animation plays on every hit it takes | 5.11 (`defenceAnim: -1`) |
| "over the packet limit" on a boss port | the server sends all custom animations in one packet | `status`, read `capabilities.seqPackets`; 3.1 |
| the new NPC is not in the game; the log says "skipped overlay row ... points at missing seq" | the cache editor does not know the custom sequences | 3.1 |
| "when it attacks it swells up / throws bars across the screen", "its death is a mess" (a new custom NPC) | no line of its own in `npc-combat-defs.json`: it plays the human punch and death | 5.11, `create.npc.combat` |
| "it is far too white", "the body has no detail" | a high NPC `ambient` pushing light colours into white | `boss <recipe>`, read `model.inItsLight`; 5.12 tone `max` |
| "it is nearly black" | a dark RS3 texture without RS3's own NPC ambient | 5.12 (ambient, tone `gamma`) |
| "the wings are strips", "bits of it float beside it", "the cloak is cut up" | rigid plates made of a surface that is meant to stretch | 5.12 (`"plates": "auto"`) |
| "the Studio's picture and the game do not match" | a picture drawn without the NPC's light, or of a posed model lit again | 5.12; `render npc:<id>` |
| "I changed its combat line and nothing changed" | `npc-combat-defs.json` is on nodemon's ignore list: no restart | 3.1 |
| "the animation is jerky" | too few frames | `set <draft> anim.step 1` |
| "the animation is choppy in the Studio but smooth in game" (or the other way round) | the viewer's Smooth animation switch and the game's plugin are not set the same | tick or untick **Smooth animation**; 5.16 |
| "a leg / arm comes apart when it moves", "part of the belly swings with the arm" (RS3 clothing) | RS3 body labels given to the wrong limb | `labels <draft> <slot>`; 5.15 |
| "you can see through the waist when it bows" | RS3 trousers with a rigid top edge under a torso that turns | 5.15 (`waist`) |
| "bits of skin float off the body" | bare skin or tight cloth cut into rigid plates | `item.skinMaterials`; 5.15 |
| "the skin is the wrong colour on my character" | skin baked as one fixed colour | `item.skinMaterials`; 5.15 |
| "the outfit is bright green" | RS3's placeholder colour for clothes you can recolour | `dye`; 5.15 |
| "I ported two new items together and only one exists" | a batch from before 28 Nov 2026 gave both the same id | port again; 5.15 |
| "it looks different in game" and the player has 117 HD on | the plugin throws the model's baked shading away and lights it itself | tick **117 HD** in the viewer; `--hd` on the command line; 5.17 |
| "with 117 HD on the boss is too dark / too bright, but fine without" | its colours were toned for an NPC `ambient` that 117 HD ignores | 5.17; tone for both |
| "everything in the Studio is the wrong way round", "the weapon is in the left hand" | a Studio from before 28 Nov 2026 13:50: its viewer drew a mirror image | update `ui/viewer.js`; section 9 |
| "the arena's objects are missing", log: "Invalid archived definition symbol" | a hyphen in a bundle symbol refused the whole bundle | 5.14 |
| "the arena is empty / black", "I can't click the floor", "half the objects are gone" | a placed object with no definition, a model that is in no list, a walkable tile with no floor | `area check <game region id>`; 5.14 |
| "one wall / pillar / bridge of the arena is missing, the rest is there" | more than five standing objects on one tile, or an object that leaves the client's scene: the client drops it whole and logs nothing | `area check <game region id>`, read `client`; 5.14 |
| "the floor is the wrong stuff everywhere: grass for brick, grey for sand" (an area port) | RS3 floor kinds read one too high by a Studio from before 28 Nov 2026 | dry-run the recipe again, read "N unchanged"; 5.13 |
| "the floor is one flat colour, the cracks are gone" / "the floor is a checkerboard" | thin lines lost at 8 pixels a tile / two palette colours that are nearly the same | `floor.px: 16` and `floor.cracks` / `floor.mergeWithin`; 5.14 |
| "I'm standing in mid-air / under the floor in the new arena" | the recipe's `walkPlane` is the wrong plane | read `ground.heightZero` in the dry run; 5.14 |
| "the server restarted twice for one change" | two writes, each restarting it | `--no-restart` on the first; 5.14 |
| "its hands / shoulders / feet fly off in every animation" (a new RS3 creature) | its RS3 definition names a second model that holds only the points its joints turn about, and the recipe left it out | `rs3 npc <id>`, read `models`; 5.18 |
| "it walks beside its tile", "it stands where it is not", "it jumps far too far", a row of the sheet is empty | whole-body moves written four times too far by a Studio from before 28 Nov 2026 15:00 | dry-run its `boss` recipe, read the note "written before moves were put into game units"; 5.18 |
| "I click Talk to / Attack on the new NPC and nothing happens" | the server has no definition of its own for a custom NPC: no name to match the click on | 5.18 (`defineNpcs`) |
| "the server restarted five times for one boss" | each of its recipes written by itself | `together`; 5.18 |
| "half of this boss's animations will not read" (frames that do not end where they should) | its skeleton has a colour-change transform (type 7), which build 950 stores as two numbers a value | fixed in `decodeFrame`; 5.19 |
| "RS3 skeleton ... uses a vertex label above 255" / "the model carries N different bone labels" | more bone labels than a game model numbers | labels that always move together share a number (`labelGroups`); 5.19. Over 255 even so: it does not fit yet |
| "RS3 sequence N alone moves more than 255 transforms" | one animation needs more than a skeleton row holds | it is left out and the creature "works in part"; 5.19 |
| an RS3 boss stands with a second creature frozen beside or through it (Gorvek's wings behind Vindicta) | the wrong NPC of several: this one carries a model its animations never move | read the ids around it and list the fight's own NPC; 5.19 |
| "the arena's floors are drawn through one another" | RS3's planes kept as planes | 5.18 (the square shown three times, side by side) |
| "there is nothing where the bomb / seed / storm should be" | RS3 draws it with particles alone | 5.18 (an `orb` prop or extra); say so to the owner |
| "a trap / orb / dome vanishes before its time", "something I cannot see blocks a tile", "the thing I should click is gone" | two of the fight's objects were put on one tile: the game shows one, and removing either clears the tile | 5.14 ("One standing object to a tile") |
| "marks are left on the floor after I skipped a phase" | the command emptied the fight's queue, and with it the removals | 5.14 (`fight.sweep()`) |
| "a root / stone / wall of the arena vanishes during the fight and stays gone" | the fight put one of its own objects on the tile that piece is anchored on | `area port <recipe>`, read `client.sceneryAnchoredOnWalkable`; 5.14 (`anchorsFile`) |

## 9. Case studies (what went wrong, so it is not repeated)

**Elite tectonic robe top.** Ported from RS3 by a Python script. The top hides the player's arms (its base, Virtus,
has `wearPos2 = 6`), and the arms were the only thing carrying shoulder labels 21 and 25. The converter had dropped
RS3's own pivot-marker triangles, so in game the arms turned around the feet: 92.9x. The old check passed because it
left the arms in. Fix: rebuilt from RS3 with the markers kept as hidden points; now 4.9x against Virtus's 4.6x.

**Angel of Death armour.** `aod_armour.py` layered plates over Nex and proved, on the file, that nothing stretched.
The left and right greave each had a corner at (0,-43,14). The client fused them; five silver faces of the left
greave followed the right leg. It also dropped 252 hidden helper vertices. Fix: `gamefix` moved one vertex 1 unit
and made the helpers survive; she now measures the same as stock Nex (11.35x, her own wing skin).

**Vorago.** Ported three times before it was right, and each failure had a different cause.
*First port (another agent, by script):* cut him into rigid plates that share corner positions, which the client
fuses (644 vertices, sheets up to 1,726 units); dropped RS3's 24 pivot markers, so 21 joints turned around the
floor; took colour from the texture alone, so the rock went pale grey; named the animations by eye and got five of
twelve wrong; and wrote the skeleton row with `rotationDivisor` 64 where the data needs 16, so he moved at a quarter
size. *Second port (the Studio's first rebuild):* fixed the stretch (111x to 1.2x) and the pivots, measured well,
and was written on that measurement. In game his face was gone: a rule that left out "see-through effect layers"
judged by texture alpha, and his face, teeth, claws and crystals are opaque glossy materials whose alpha is a gloss
map. 1,176 solid faces were deleted. Nobody had looked at a picture next to the real creature. The quarter-size
movement and the wrong animations were still there, because a stretch test cannot see either. *Third port
(`recipes/vorago.json`):* materials read properly, colours toned against a real RS3 recording, animations converted
from the build-950 cache and checked value for value against the old ones (30,000 values, all equal), roles taken
from the 950 server's own table, three missing sequences added, the script corrected, all in one write.

**TzKal-Zuk (RS3), parked.** Ported by another agent as a bone-animated boss, the first in that game. He stood in a
T-pose for three reasons stacked on each other, and each only showed once the one before it was fixed: the render
workers had never been sent custom animations; then the workers drew him late and out of order; then every attack
was cut off by a block animation the port had given him. What found each one: a test that ran the client's own code
outside the game (`skeletal check`), the user noticing that the highlight outline was right while the body was
wrong, and going through his recording 24 frames a second with a sheet of what each animation should look like
(`skeletal look`). His script still moved him by hand where RS3 slides him, his attack animations were named by eye
(there is no table for him in the RS3 server), and his arena was wrong, so the owner had him taken out again:
everything is in `Server/_to_delete/zuk2-parked-2026-11-28/` with a read-me.

**Angel of Death (RS3), in progress.** `recipes/aod3.json`. The first boss made wholly by a recipe: her RS3
definition gave model, size, scale and the stand and walk animations; her skeleton was too big for the game's format
in two ways and is now carried whole (5.11); her fourteen animations took the custom animations past one packet
(3.1); and her NPC row was dropped until the server's cache editor learned that custom sequences exist (3.1).
Two parts of her model (734 faces, material 8351) are invisible at rest and faded in by one animation: they are not
carried yet (section 12).

Her first port passed every number and was wrong three ways in the owner's first recording of her. She swelled and
threw bars across the screen when she attacked: a custom NPC has no combat line unless it is given one, and plays
the human punch (5.11). Her body was white: RS3's ambient 74 on colours that were already light (5.12). Her wings
were strips with a piece hanging in the air beside her: 847 faces had been made rigid plates because they
"stretched", and the report praised the result ("worst stretch 1.36x"), when RS3's own model stretches the same 828
faces, because wings fold (5.12). The Studio's own picture had hidden two of the three: it was drawn in plain light
and lit the posed model again. What fixed the method: pictures in the NPC's own light, RS3's own model measured
beside the port, and the recording of the real fight held next to the picture before writing. Her animation roles
come from the RS3 950 server's fight code (`content/com/rs/game/activities/aod`), listed in the recipe's `about`.

**Vorago's Borehole (RS3 square 12208, game square 8772), 28 Nov 2026.** `recipes/vorago-arena.json`. The old
port (a Python script) had a pale two-tone tile floor cutting through RS3's rock slabs, and the wrong colours. The
first recipe for it came out grey inside a pale blue ring, on the wrong plane. Three faults were in the Studio's
reading of RS3 maps and none in the cache: floor kinds are stored plus one (every kind had been read one too high,
which also explained the "grass" in the Angel of Death's brick floor that had been blamed on unread data); object
code 198 has nothing after it and 196 one byte; and the ground hides what lies under it. Then the place itself:
everything is on plane 0 and players walk there (`heightZero: 600` gave the wrong plane away); the floor is tiles
with slabs set in them, so it is painted from the ground at 16 pixels a tile with the cracks kept as lines; and the
colours come from the owner's recording of the real fight (floor (85, 40, 0), rock in light (80, 38, 2), the falls
(37, 51, 39)), with the bare sand a guess because the recording never shows it. Lessons: when a whole surface is
the wrong material, suspect the reader; a workaround for one value (`swapKinds 351 -> 350`) is a sign that the rule
behind it is wrong; after a reader fix, dry-run every recipe again (the Angel of Death's floor was written again
the same day); and read a place back with `area check` once it is in, because "written" is not "whole".

**Solak (RS3), 28 Nov 2026.** `recipes/solak.json`, `solak-lasher.json`, `solak-rootling.json`, `solak-core.json`,
`solak-arena.json` and the fight in `recipes/solak/`, written together (5.18). The first creature the Studio read
from its own RS3 NPC definition, and three faults came out on the way, two of them the Studio's. *His hands flew
off in every animation:* his definition names two models, and the one with nothing to draw holds the 25 points his
joints turn about; the recipe had taken the first model alone. *His walk swayed two and a half tiles and the freed
Solak's stand was an empty row of the sheet:* every whole-body move had been written four times too far since the
first boss port, and both bosses already in the game carried it; the write that put Solak in (28 Nov, 16:13)
corrected their 29 animations with him. *A field hid a method:* the fight
kept Erethdor's NPC in a field named like the method that speaks his lines; the first pretend fight stopped on it.
What is RS3's: his model and all 32 animations, his five forms, the lasher, the rootling and the core, the arena,
and the fight's order, timings, lines and life points (from the 950 server's `Native950Solak*` classes, not from
its older `SolakCombat`, a placeholder that fights nothing like him: a server's table is evidence only where its
own fight uses it). What is not: 23 of his 32 animations have no proven use, because that server never plays them,
so the fight plays the three it does (his auto, the Blight Leak, the change to phase 4) and `::solakanim` shows any
of the others for a recording to name; everything RS3 draws with particles alone is a plain glowing ball or disc;
Merethiel, Erethdor and the manifestations are game elves; a few numbers are softened, each kept beside RS3's own;
the grove's light is not measured, for want of a recording; there is no loot. Lessons: read the NPC's definition
before its model; when a creature's numbers look wrong, test the unit on the plainest creature there is (the
rootling settled the moves in one line); a fault in a converter is in everything it ever converted, so run every
old recipe again after a fix; and what a script needs most is to be run, even against a stand-in.

**The viewer was a mirror, and floor items were drawn from underneath (found 28 Nov 2026, while adding 117 HD).**
A game model has y pointing down and z pointing north. To put it on a screen both have to be turned over, which is
a half turn; the app's viewer turned over y alone, which is a mirror image. Every model in the app had been shown
left to right since the first day, weapons in the left hand, and nobody saw it because people and monsters are
nearly symmetrical. It showed the moment a light with a direction was added: the sun came from the wrong side.
The command line's renderer was right all along (a whip beside each other in both settled it), but its pictures of
items on the floor used a camera pitch of -0.45, which looks up at the underside. Lessons: check a new view with
something that is NOT symmetrical (a weapon, writing, one pauldron), and check a camera with something that has a
top.

The lesson in all of these: **test what the game builds, not what the file says**, never throw away RS3's marker
triangles, compare a picture with the real thing before writing, and remember that a number only answers the
question it was asked. "Does it stretch?" says nothing about "is it all there?" or "does it move enough?".

## 10. Looking at things

In the app, **Smooth animation** (next to Stretch colours) plays animations the way the game's Animation Smoothing
plugin shows them (5.16); off shows the frames as they are stored. Check both. **117 HD** beside it draws the model
the way that plugin does (5.17), and `--hd` does it for any picture from the command line. Players use either, so
look at a new model in the standard light and in HD.

The app shows an NPC in the light its own row gives it (ambient and contrast), as the command line does.

`render <draft> --slot female --with <other draft>` wears several drafts together (a top with its bottoms);
`--zoom 2.3 --centre 0,-105,0 --yaw 2.6,4.1` looks closely at one join from several sides (5.15).
`area port <recipe> --out top.png` and `--view angle.png` draw a place before it is written (5.14); `--extras
extras.png` draws the objects its fight puts down. `rs3 npc <id | words>` reads an RS3 creature's own definition and
`rs3 look a+b` draws several of its models joined (5.18).

`render <draft|item:<id>|npc:<id>> --slot male --poses 808:0,419:5 --heat --out file.png`, `anim render`, and
`rs3npc rebuild --out` write PNG sheets. In a cloud session, stage the PNG to read it. Rows are front then back.
`render npc:<id> --poses 60500,60506 --out file.png` draws any NPC, custom ones too, in its own animations and in
the light its row gives it (5.12): that is what the game shows. `boss <recipe> --out sheet.png --poses <ids>` does the
same for a recipe before anything is written.

## 11. Code map

`lib/studio.js` core (drafts, build, port, bosses, game-build report) · `lib/build.js` draft to models and rows ·
`lib/port.js` the only code that writes into the server · `lib/serverdata.js` server files, ids, packet sizes, and the files a `together` run has planned but not written ·
`lib/osrs.js` cache, definitions, animations (cache and custom) · `lib/rs3.js` RS3 cache reader (models, items, NPC definitions, animation sets) and `check()` · `lib/convert.js` RS3
model to OSRS mesh · `lib/rs3shade.js` real RS3 colours, coverage, glow, pivot markers · `lib/npcport.js` RS3 creature
pipeline · `lib/rs3anim.js` RS3 legacy animations to game rows · `lib/bossport.js` whole-boss recipes (`recipes/`) · `lib/rs3boss.js` the RS3 bosses tab and `rs3boss` (5.19): which skeleton each RS3 animation moves, a creature's list, its recipe, its group · `lib/stage.js` a set of recipes planned one command at a time (`together --stage`) · `lib/rs3map.js` RS3 map squares and object definitions · `lib/rs3area.js` an RS3 area's report and its picture from above · `lib/areaport.js` an RS3 area into the game from a recipe (5.14) · `lib/areacheck.js` a place already in the game, read back out of its files (`area check`, 5.14) · `lib/stretch.js` measuring, anchors, plates, worn-item fixer, RS3 body labels (`mapLabels`) · `lib/wear.js` armour
labels, shoulder pads, the waist ring · `lib/clientsafe.js` what the client's rebuild changes, and the repair · `lib/animedit.js` animation keys to
frames · `lib/anim.js` (playing frames, and the game's animation smoothing) + `lib/model.js` shared with the browser · `lib/player.js` the player as the client builds it ·
`lib/particles.js`, `lib/icon.js`, `lib/raster.js`, `lib/png.js`, `lib/cache.js`, `lib/lzma.js` · `ui/hd.js` the game's
117 HD plugin for one model (light, normals, shadow, each renderer's finish; browser and Node), `ui/hd-environments.js`
its areas, `ui/hd-check.html` its browser self-check (5.17) · `server.js` the
app's local server · `ui/` the app · `cli.js` this command line. Tests: `test/anim-smoothing/run.js` (5.16),
`test/hd/run.js` (5.17), `test/write-set/run.js` (section 7), `test/aod3-fight/harness.js` (5.14),
`test/solak-fight/harness.js` (5.18), `test/stage/run.js` (5.18: a set planned in steps), `test/rs3-creature/run.js` (5.18: the RS3 NPC and animation-set readers, models joined, the move unit and the repair of old rows), `test/rs3boss/run.js` (5.19).

## 12. Not built yet, and known limits (be honest with the user about these)

- **RS3 caches in other forms.** Only flat-file layout is read (section 0.1), and only build 950 has been ported
  from. Other builds may read or not: `rs3check` says. Old caches with classic models (before format 2) do not.
- **Area porting from RS3** is built (5.14) with these limits: flat ground (heights go into the models), no
  textures, no sounds, non-solid scenery, one map square per recipe. The Angel of Death's arena (`::aod3`) and
  Vorago's Borehole (`::rago`, game map square 8772, RS3 12208) were made with it. On 28 Nov 2026 at 13:00 neither
  had been looked at in the game by a person: `area check` says both are whole, which is not the same as looking
  right. The old script (`scripts/rs3-port/vorago_arena.py`) remains useful only as a record of the game's file
  formats; its 30 model files are still in `data/models/vorago-arena/` because undoing the new arena needs them.
- **117 HD** (5.17) is the plugin's light, smooth normals, shadow and colour finish for one model. Its ambient
  occlusion, bloom, depth of field, fog, lamp light, HD textures and normal maps are not drawn.
- **Screen brightness.** The Studio draws with colour power 0.8 everywhere (viewer, pictures, and `screenHsl` when a
  colour measured from a recording is turned into a game colour). The game's slider starts at 0.75. If the owner
  plays at the default, ported colours show about 6% brighter in his game than the Studio expects. Ask what his
  slider is set to before matching colours closely; the Studio has no setting for it yet.
- **Object (scenery) creator and map placement.** Not built. Objects are definition-bundle rows of kind `loc`;
  placement is `data/regions/<region>.pack` or `data/definitions/object-spawns.json`; in game `::object`.
- **Flow textures** (fire cape, infernal cape style). Not built. The Studio's model writer has no textured faces
  yet (textures are baked to their average colour), so a flowing texture cannot be assigned to a face.
- **Creatures over the game's two limits** (5.19). A frame-animated RS3 creature still does not fit when an
  animation moves more than 255 transforms at once, or its model needs more than 255 bone numbers. On build 950:
  Gorvek and Vindicta together, Astellarn and the Black stone dragon do not fit at all; the Twin Furies, Nymora,
  Avaryss and Seiryu lose some animations. Both limits are one byte in the game client's own formats. The owner's
  decision (28 Nov 2026): leave these until the limit can be lifted.
- **Arenas cannot be looked at in the app.** The RS3 bosses tab shows creatures only. A place is drawn as still
  pictures from the command line (`area look`, `area port --out --view`). The owner asked about this on 28 Nov 2026;
  an arena viewer is not started.
- **The RS3 bosses tab ports the creature only**: model, animations, NPC row, and a combat line when an attack is
  chosen. Its fight, helpers, projectiles and arena are still hand-written recipes (5.18).
- **RS3 skeletal animations.** Legacy (frame-based) RS3 sequences convert (`rs3anim`, 5.9). The newer skeletal kind
  does not: `rs3anim info` stops on it ("code 25 comes before the frame list"). What the Studio can do for a
  bone-animated boss already on a server is check it and draw it (5.11).
- **Faces a model hides at rest.** RS3 gives some faces a vertex alpha of 0 and fades them in with an alpha transform
  during one animation (the Angel of Death has 734). The creature pipeline leaves them out, so that effect never
  appears. To do: keep them as fully see-through faces with their labels.
- **Travel inside an attack.** RS3 slides a boss across the floor while a leap plays; an animation only carries the
  model a few tiles from its tile. A script that moves the NPC at one tick shows a jump on the spot and a pop.
- **Custom spot animations cannot carry their own sequence.** A `custom-spotanims.json` row swaps the model of a
  cache spot animation and keeps that one's animation. A projectile model is therefore ported without bone labels,
  so nothing moves it. Giving a row its own sequence needs a small server and client change.
- **Particles on projectiles and NPCs.** Only worn items have particles. RS3 glows are approximated with see-through
  faces (`orb`). Something RS3 draws with particles alone (Solak's rooted limbs, the anima storm, a seed, a bomb's
  mark) is a plain glowing ball or disc whose size and colour are the port's own (5.18).
- **RS3 people.** A creature on RS3's human skeleton (Merethiel, Erethdor) has a model that converts and animations
  that do not: they are the bone kind. Such NPCs are stood in by game NPCs (5.18) until skeletal conversion exists.
- **What an RS3 animation is for.** Only stand, walk, run and turn are in the cache. The rest comes from the RS3
  server's fight code, and that code may never play some of them: 23 of Solak's 32 have no proven use, so his fight
  leaves them out (`::solakanim <RS3 id>` plays any of them, for a recording of the real fight to name).
- **Skeletal animations** can be checked and drawn on a server that has them (5.11), not converted, measured for
  stretch or edited.
- **One packet per custom animation.** A server with the many-packet sender (3.1) has no limit on the total; a
  single animation must still fit one packet (65,535 bytes). A server without it holds all of them in one packet.
- **RS3 capes**: only the first worn model is converted. Master capes also have a skill-emblem model that needs the
  decal rebuild in `port_capes.py` (`decal_geometry`), not ported to the Studio.
- **A custom NPC can use custom animations only where the server's cache editor knows them** (3.1,
  `capabilities.npcCustomSeqs`).
- **Block animations on bosses.** The combat code plays an NPC's block animation on every melee hit that lands, and
  on TzKal-Zuk it replaced the attack he was in. Bosses therefore use `"block": -1` and do not flinch. Whether a
  block row made from a lower-priority template would leave an attack alone has not been tried.
- **Colour is one flat value per face.** A ported creature has RS3's hue only to the nearest of 64 hues and 8
  saturations, and no gloss, glow or coloured arena light. Tone (5.12) gets the overall look; it cannot make crimson
  out of brick red.
- Player animations with fine rotations need the client's fractional-rotation path. If one looks wrong in game,
  set `anim.fine` to 1 on the draft and port again.
- `workspace/tmp` holds test pictures. They are the Studio's own files and safe for the user to remove.
