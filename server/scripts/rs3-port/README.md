# RS3 -> OSRS item model port

Converts RS3 (build 950, OpenRS2 flat-file cache) models into the OSRS model
format that `CacheDefinitions.ts` serves for `custom-items.json`.

    C="C:/Users/kofi9/Desktop/950 open source code/950OpenSource/cache"
    python3 find_items.py "$C" "item name"            # RS3 item id by name
    python3 convert.py "$C" <rs3 model> out/drop.dat --max-tris 1000
    python3 convert.py "$C" <rs3 model> out/equip.dat --equip --max-tris 1000
    python3 icon.py out/drop.dat <xan> <yan> <zan> icon.png   # suggests zoom2d/offsets
    python3 render.py preview.png "label=out/drop.dat"         # quick preview

Get the RS3 model ids from the RS3 item definition: opcode 1 is the
ground/inventory model, and opcodes 23 and 25 are the male and female worn models.
Item xan/yan/zan carry over from RS3 as they are. Use icon.py for zoom and offsets.

Notes:
- RS3 units are 4x OSRS with +Y up; converted with /4, Y flipped, winding swapped.
- Mesh material ids are stored +1 in RS3 models (0 = none).
- Face colour = average of the material's diffuse texture under that face.
  Emissive, normal and glow maps are ignored.
- Worn models get OSRS label 50 (weapon hand) on every vertex. This suits weapons;
  armour would need per-body-part labels.

Ported so far:
| TSPS id | RS3 item | models |
|---|---|---|
| 50005 | Fractured Staff of Armadyl (51772) | 122924 ground, 122923 worn -> 1000012/1000013 |
| 50007 | Ek-ZekKil (52511) | 124261 ground, 124258 worn -> 1000010/1000011 |

Batch ports (weapons, dyes and capes) live in `port_items.py` (`WEAPONS`); `--write` regenerates
`custom-items.json` and `plugins/items/data/rs3-dyes.json` (`::rs3` spawns every plain item).

Capes (`cape=True`): worn vertices take the bone label of the nearest vertex on the OSRS cape they
play as, so they bend with the body. The item's RS3 recolours/retextures are applied (Igneous
Kal-Ket/Xil/Mej/Mor share one model). Capes get no dyed versions and take no dyed ids.

| TSPS id | RS3 item | plays as |
|---|---|---|
| 50325 | Igneous Kal-Zuk (52504) | Infernal cape |
| 50326 | TokHaar-Kal-Ket (23659, tint) | Infernal cape |
| 50327-50330 | Igneous Kal-Ket/Xil/Mej (52501-52503), Kal-Mor (55189) | Infernal cape |

RS3 skin weights (vertex flag 0x20) are `u16 n, n x u16 bone, u16 m, m x u8 weight`; worn models
with multi-bone vertices (capes) failed to decode before this was fixed (11 Nov).

Max capes (13 Nov): `port_max_capes.py <cache> [--write]`. RS3 marks the four player-customisable
colours as vertex colours 65214/65200/65186/62995 (identity recolours in the item def);
`convert.convert(..., keep=SLOTS)` keeps those exact values on the faces that use them (other faces
are nudged off them), and the rows carry `recolorFrom = recolorTo = SLOTS`, ready for per-player
colours via the client's `PlayerAppearance.colorTextureOverrides` (rendered already, not yet sent
by the server). Worn models take bones from the OSRS Max cape/hood (`cape_labels`). RS3's second worn
models are skipped (master cape 132184 is a hidden 6-tri stub; hoods' 141088 is RS3's under-hood head).

| TSPS id | RS3 item | plays as | models |
|---|---|---|---|
| 50337 | Max cape (20767) | Max cape 13280 | 1100064-66 |
| 50338 | Max hood (20768) | Max hood 13281 | 1100067-69 |
| 50339 | Master max cape (53863) | Max cape 13280 | 1100070-71 |
| 50340 | Master max hood (53864) | Max hood 13281 | 1100072-74 |

Skeletal bosses (16 Nov): `rs3skel.py` + `zuk2_osrs.py` / `zuk2_arena.py` port a boss with its RS3 bone
weights, skeleton and skeletal animations (950 cache index 56) so it does not stretch; guide in
`docs/rs3-skeletal-port-guide.md`, worked example RS3 TzKal-Zuk (`docs/zuk2.md`, npc 17016, `::zuk2`).
`rs3model.py` now opens skeletal-only models (vertex flag 0x08 without 0x04) and returns the skin.

RS3 capes with particles (17 Nov): `port_capes.py <cache> [--write]` ports the 23 skill master capes
(OSRS skills; 99 in the skill), the Completionist cape and (t) and the Master completionist cape
and (t) (99 in every skill), rebuilds the skill emblems as textured grids, and writes their particle
emitters, configs, effectors and sprites (`rs3particles.py`) to `data/definitions/custom-particles.json`;
the Master max cape (50339) gets its particles there too. Guide: `docs/rs3-cape-particles.md`.

| TSPS id | RS3 item | plays as |
|---|---|---|
| 50341-50363 | Attack ... Farming master capes (31268-31291) | the skill's cape (t) |
| 50364 / 50365 | Completionist cape (20769) / (t) (20771) | Max cape 13280 |
| 50366 / 50367 | Master completionist cape (53857) / (t) (53860) | Max cape 13280 |
