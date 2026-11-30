# Porting an RS3 boss with skeletal animation (no stretching) — guide for agents

Worked example: **RS3 TzKal-Zuk** (16 Nov 2026) — npc 17016, `::zuk2`, `docs/zuk2.md`.
Tools: `server/scripts/rs3-port/rs3skel.py` (library), `zuk2_osrs.py` (the example to copy),
`zuk2_arena.py`. Client: `client/custom/seqs/CustomSkeletal.ts`. Server:
`server/plugins/bosses/CustomSkeletal.plugin.js`.

Use this method for every boss it applies to. It is the best quality an RS3 port can have: the model
keeps RS3's own bone weights and plays RS3's own animation curves, so it moves exactly as in RS3.
The older method (`docs/rs3-boss-port-guide.md`, Vorago) is only for bosses that have no skeletal
data; its stretching is a limit of that method, not something to tune away.

## 1. Why the old ports stretched and this one cannot

| | Classic port (Vorago) | Skeletal port (Zuk) |
|---|---|---|
| What moves a vertex | one "label" (one bone), all or nothing | up to 4 bones, blended by weight |
| At a joint | the triangle between two labels stretches; fixed with rigid overlapping plates | the skin bends smoothly, as RS3 drew it |
| Animation data | per-frame transforms, RS3 units converted and rounded | RS3's curves, sampled, played by the client's skeletal system |
| Source | 2016 cache (deleted) | the build-950 cache alone |

RS3's renderer always blended bones. A classic port throws the weights away, which is where the
stretch came from. OSRS has had the same skeletal system since 2022 (Vardorvis, Duke, the Leviathan,
the Whisperer use it) and the TSPS client implements it (`client/rs/model/skeletal`), so nothing new
had to be invented: the port only supplies RS3's data to it.

## 2. Is the boss skeletal? (check first)

The 950 cache (`Desktop/950 open source code/950OpenSource/cache`) has **no index 0**. That does not
mean "no animations" (an earlier note in the Vorago guide said so and was wrong):

| Index | Holds |
|---|---|
| 18 | npc definitions (id = group * 128 + file) |
| 2, group 32 | render sets (BAS): opcode 1 = idle, walk; 0x26.. = turns/walk variants (big-smart seq ids) |
| 20 | seq definitions (id = group * 128 + file) |
| 48 | classic frames (the RT7 home of the old index 0) |
| 1 | frame bases; skeletal ones end with a bone tree |
| 56 | **skeletal animations** (keyframe curves), one group per animation |
| 47 | models |

1. Find the npc: scan index 18 for the name (several variants share a name; take the one with an
   `Attack` option, the right size and a render set — opcode 127).
2. Read the render set (index 2, group 32, file = render set id) for the idle and walk seqs. A boss's
   seqs sit together: scan the seq ids around them.
3. Look at a seq's bytes. **Opcode `0x19` + u16 = skeletal animation id (index 56), `0x1a` + u32 =
   length in frames: skeletal.** Opcode `0x01` + frame lists: classic (index 48 frames).
4. Decode the model (`rs3model.decode`): `m.skin` is set (vertex flag 0x20) and the labels are all
   0xffff on a skeletal-only model.

If it is skeletal, continue here. If it is classic, see section 9.

## 3. The formats (all verified on Zuk)

* **Skeletal animation (index 56)** is byte-for-byte the OSRS format the client's `SkeletalSeq.ts`
  reads: `u8 version, u16 base, u32 last frame, u8 pose, u16 tracks`; track = `u8 transform type
  (1 = bone), signed smart bone, u8 curve (1-3 rotate x/y/z in radians, 4-6 translate, 7-9 scale),
  u16 points, u8 type, u8 start interp, u8 end interp, u8 bezier`; point = `s16 frame, f32 value,
  4 x f32 tangents`. One frame is 20 ms (50 a second), like OSRS: 30 frames = one game tick.
* **Frame base (index 1)**: the classic part (`u16 count`, types, flags, u16 masks, smart counts,
  smart labels), then `u16 bones, u8 poses`, per bone `s16 parent` + per pose `16 x f32` local matrix
  (column-major, translation in elements 12-14, RS3 model units) `+ 3 x f32`.
* **Model skin**: per vertex `u16 n, n x u16 bone, u16 m, m x u8 weight`. Bone ids index the bone
  list directly. The **last weight is stored as 0 and means "the rest of 255"**.
* **`rs3model.py` fix**: the u16 array before the skin is present when vertex flag 0x04 **or** 0x08 is
  set (skeletal-only models have 0x08 alone); the old reader could not open them.

## 4. The one trick: the conversion root bone

The client poses a vertex as `(x, -y, -z)` of the OSRS model. `convert.py`'s OSRS model is
`(x/4, -y/4, z/4)` of the RS3 one. So the client's bone space is RS3's, scaled by 1/4 and mirrored in
z. Do **not** rewrite every bone matrix and curve for that. `rs3skel.with_root()` appends **one extra
bone** whose matrix is `diag(1/4, 1/4, -1/4)`, re-parents RS3's root under it, and every animation
gets constant curves for it (the client rebuilds a bone's matrix from its curves, and a mirror cannot
be recovered from a rotation, so the root must have all nine curves). Everything else — bones, weights,
curves — is RS3's, untouched. The skinning matrices come out as `S * (RS3 matrix) * S^-1`, which is
exactly the RS3 deformation in OSRS coordinates.

OSRS models store a bone index in one byte: **at most 255 bones including the root.**

## 5. Steps (copy `zuk2_osrs.py`, change the constants at the top)

1. **Model**: `rs3skel.convert_model(cache, [body, weapon, ...], max_tris)`. Several RS3 models are
   merged into one. Decimation is vertex clustering keyed by (grid cell, strongest bone), so limbs
   never fuse; a cluster's weights are the mean of its members' (top 4, summing to 255).
   `rs3skel.encode_model` writes the OSRS model format with bone groups (`ModelData.decodeV3`,
   0xFF 0xFD footer). Budget: the model packet must stay under 64 KB — about 6,500 triangles. A giant
   needs that many; a human-sized boss 1,500-3,000. A bigger boss can be split over several model
   files (the npc definition lists them all) if it ever needs more.
2. **Skeleton**: `rs3skel.osrs_base(with_root(bones))` → `data/skeletal/<group>/base.dat`, a custom
   base id from **65100 up** (65000 is Vorago's classic base; Zuk is 65100).
3. **Animations**: `sample_anim` evaluates every curve with the client's own cubic (non-bezier
   curves; a boss with bezier-flag curves needs `evaluateCurveAtT` ported first — the function raises
   if it meets one) every 2nd frame, and `encode_sampled` writes the compact **TSK1** format
   (quantised, delta-coded). Zuk: 7 MB of keyframes → 515 KB for 28 animations, no visible difference.
4. **Seq rows** in `custom-seqs.json`: `{ id, template, frameLengths: [], frames: [],
   skeletal: { id, end, loop } }`. `template` is an OSRS seq whose priority/movement settings fit
   (Graardor's 7017 idle, 7016 walk, 7018 attack, 7020 death work for a big boss). `loop: true` for
   idle, walk and held poses. Ids: pick a free block of 100 (60100 AoD, 60200 Vorago, 60400 Zuk).
5. **Skeletal index** `data/definitions/custom-skeletal.json`: one group per boss, listing its base
   and animation files. Skeletal animation ids are any integers that are not cache ids: use
   `2000000000 + RS3 seq`.
6. **Npc definition**: as section 4 of the Vorago guide (clone a spare cache npc, override the name,
   size, model and every animation opcode 13-17), next free npc id after every bundle.
7. **Name the animations** by rendering them: `rs3skel.pose()` + `render.py` at 5 points of each
   animation is enough to tell idle, walk, attacks, death and cutscene poses apart. Measure the hip
   bone's travel: an animation that ends away from the origin (Zuk's entrance ends 2.8 tiles forward)
   needs the plugin to move the npc when it ends.
8. **Plugin**: before the boss is on screen, send its data once per session:
   `api.emitCustomEvent("custom-skeletal:send", { player, group })`. Play animations with the custom
   seq ids as usual. Give the npc its own `NpcDefinition` (attack/defence/death animations) and take
   over its death (the engine's default death timing is a human's).
9. **Arena**: `zuk2_arena.py` is `vorago_arena.py` with other constants plus two improvements worth
   keeping: one model per RS3 loc and placement type, with RS3's per-placement scale/offset written
   into the loc *definition* (opcodes 65-67 resize, 70-72 offset) instead of a model copy (Zuk: 101
   models instead of 480), and a bounding box to leave out scenery nobody can see. When the RS3 server
   source has no coordinates, find the arena by scanning every region's locs for the boss-era loc ids
   (names near the boss in index 16), then flood-fill from the centre to prove it is enclosed.

## 6. Checks before anything is written (the dry run prints them)

* **Round trip**: `decode_model(encode_model(...))` gives back the same vertices, faces and weights.
* **Fidelity, not "stretch"**: pose the low-poly model and the full-detail RS3 model with the same
  animation frame (`rs3skel.pose`) and measure each low-poly vertex's distance to the nearest
  full-detail vertex. It must stay what it is in the bind pose (Zuk: 1.6 units at rest, 1.7 mid-attack).
  That is the test that matters: the port moves like RS3. Edge-length change against the bind pose is
  not zero even for RS3's own model (skin slides at joints; Zuk's full-detail model has 6-7% of its
  surface in triangles that change by more than half), so do not chase that number.
* **Look at it**: the dry run writes `_preview/<group>/check.png` (one mid-animation pose each).
* **Budgets** (every packet ≤ 64 KB): the model packet, `customSeqs` (ONE packet for every custom
  animation's row; skeletal rows are tiny), `definitionArchives` (all bundles), the region pack
  (≤ 65533 bytes). The skeletal data itself has no budget problem: `CustomSkeletal.plugin.js` packs it
  into as many packets as it needs (Zuk: 6) and splits an animation that is too big for one.
* **Ids**: model ids unique across `custom-items.json` and `custom-models.json`; npc, loc, seq and
  base ids unused by every other bundle/row. The scripts assert all of these.
* **The client itself**: compile the client's skeletal classes with `tsc` and run them in node on the
  written files (the test used for Zuk is described in `docs/zuk2.md`); posed vertices must match
  `rs3skel.pose` to within 1 unit.

## 7. How the data reaches the client

| Piece | File | Dataset | When |
|---|---|---|---|
| Model with bone weights | `data/models/<group>/*.dat`, `custom-models.json` | `customModels` | login |
| Seq rows (`skeletal`) | `custom-seqs.json` | `customSeqs` (NexAod.plugin.js) | login |
| Npc / arena definitions | `<group>.json`, `<group>-arena.json` | `definitionArchives` | login |
| Skeleton + animations | `data/skeletal/<group>/`, `custom-skeletal.json` | `customSkeletal` | on demand, per group |

Client side: `CustomSkeletalRegistry` (rows add up over packets), `CustomSkeletalSeqLoader` (wraps
the cache's loader; decodes TSK1 or the cache's own keyframe format), `CustomSeqBaseLoader` (also
serves skeletal bases), `CustomSeqTypeLoader` (a row with `skeletal` becomes a skeletal `SeqType`).
An animation whose data has not arrived shows a static pose until it does.

## 8. Rules that keep the server up

The rules of `docs/rs3-boss-port-guide.md` section 0 all apply: unique ids, 64 KB packets, back up
every file first (`server/backups/<name>-<date>/`), dry run before `--write`, read
`server/logs/server.log` after the restart (`[custom-skeletal] <group>: ...`, `[zuk2] installed`,
`[vorago] installed`, `[nexaod] installed`, no new `[ERROR]`), one stage at a time, test in game.
Never touch the OSRS original of a boss: a port is a new npc, new ids, a new region.

## 9. A boss that is not skeletal

Bosses from before about 2021 use classic frames (index 48 in the 950 cache — the 2016 cache is not
needed for them either: `rs3anim.py` reads the same formats, point it at index 48 with `js5.Cache`).
Their models have labels and usually also bone weights for RS3's renderer, but the classic frames
move labels, not bones, so the skeletal route does not apply: follow the Vorago guide (own skeleton,
plates at joints, measure stretch). Check for a skeletal version first — RS3 has re-animated some
older bosses.

## 10. Not done yet (ideas)

* Bezier-flag curves (`evaluateCurveAtT`) in `rs3skel.eval_curve`.
* RS3 seq sound cues (opcode 0x0d) and particle emitters are not ported.
* Player-worn RS3 animations (skeletal player seqs) would need the player rig mapped to RS3's.
