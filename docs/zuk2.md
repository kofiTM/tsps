# RS3 TzKal-Zuk ("Zuk 2") — as built (16 Nov 2026)

A **separate boss** from the OSRS Inferno's TzKal-Zuk (npc 7706), which is untouched: own npc, model,
skeleton, animations, region and plugin. Method and reasons: `docs/rs3-skeletal-port-guide.md`.

## Use
* `::zuk2` (developer): a private copy of his arena, the TzekHaar Front. He sits on his throne at the
  north end, rises and leaps in (RS3's entrance animation, 10 ticks), then fights.
* `::zuk2anim <name or id>` (developer, inside the arena): plays any of his 28 animations. Names:
  idle, walk, leap, longLeap, flinch, smash, cleave, spin, slash, thrust, cast, quickSlash, plunge,
  pullFree, whirl, death, defeated, entrance, and the throne set (throneIdle, throneRaise,
  throneGesture, throneLean, throneShift, throneCommand, thronePoint, throneWave, throneForward,
  throneSettle). An RS3 seq id (34491-34518) or custom id (60400-60427) works too.

## The fight (basic, to show the port)
1,500 hitpoints, Graardor's combat stats, attacks every 5 ticks in melee reach: slash (max 32),
thrust (36), quick slash (24), cleave (30, and up to 18 to players beside the target). Every 5th
attack an overhead smash on the target's tile and the 8 around it (20-55, lands 2 ticks later: step
away). A target 6+ tiles from him is leapt at: he lands beside them and hits everyone within 2 tiles
(10-40). At 0 he plays RS3's death (collapses with the sword planted), holds, and is removed. No
drops, kill count or RS3 mechanics (waves, Igneous Rain, Harbinger, the pizza phases) yet.

## Ids
| Thing | Id | Where |
|---|---|---|
| Npc | 17016 | `data/definitions/zuk2.json` (clone of spare Graardor 12444) |
| Model | 1100100 | `data/models/zuk2/zuk.dat` (6,523 triangles, 3,286 vertices, bone weights) |
| Skeleton | custom base 65100 | `data/skeletal/zuk2/base.dat` (105 RS3 bones + conversion root) |
| Animations | seqs 60400-60427 = 60400 + (RS3 seq - 34491) | rows in `custom-seqs.json` |
| Skeletal data | 2000034491-2000034518 | `data/skeletal/zuk2/<rs3 seq>.tsk`, `custom-skeletal.json` group `zuk2` |
| Arena | OSRS region 8259 (32, 67), base (2048, 4288) | `data/regions/8259.pack` |
| Arena scenery | locs 63711-64030, models 1200031-1200131 | `zuk2-arena.json`, `data/models/zuk2-arena/` |

RS3 sources (950 cache): npc 28527, models 124246 (body) + 124248 (sword), render set 4587, frame base
5159, seqs 34491-34518 (skeletal animations 1243-1271 in index 56), map region 783 (15, 6).

## Rebuild
```
cd server/scripts/rs3-port
C="C:/Users/kofi9/Desktop/950 open source code/950OpenSource/cache"
python3 zuk2_osrs.py "$C"            # dry run; --write to write (add --fresh to re-sample the animations)
python3 zuk2_arena.py "$C"           # dry run; --write to write
```

## Files
* Scripts: `rs3skel.py` (new library), `zuk2_osrs.py`, `zuk2_arena.py`; `rs3model.py` (reads
  skeletal-only models, keeps the skin).
* Server: `plugins/bosses/Zuk2.plugin.js`, `plugins/bosses/CustomSkeletal.plugin.js`.
* Client: `custom/seqs/CustomSkeletal.ts` (new); `custom/seqs/CustomSeqLoaders.ts`,
  `custom/seqs/CustomSeqRegistry.ts`, `rs/cache/loader/Dat2CacheLoaderFactory.ts`,
  `common/gamemode/GamemodeContentStore.ts` (small additions). **The client must be restarted/rebuilt
  to pick these up.**
* Backups of every changed file: `server/backups/zuk2-2026-11-16/`.

## Tested / not tested
* Offline: the model round-trips; the low-poly model stays within 1.7 units of the full-detail RS3
  model in mid-attack poses; the client's own compiled skeletal classes, fed the written files, pose
  the model to within 1 unit of the reference; the sender packs everything into 6 packets under 64 KB;
  the arena is enclosed (901 walkable tiles); both plugins load.
* **Not yet seen in game** (the server was not running when this was built): check the server log on
  the first start, then `::zuk2`. Things to look at: his facing on the throne, the entrance landing
  spot, the height of the throne area, colours, and the fight numbers.
