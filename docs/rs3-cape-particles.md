# RS3 capes with particles (master capes, completionist capes)

Ported 17 Nov 2026 from the build-950 cache, with RS3's particle effects. Spawn them all with
`::rs3capes` (developer): inventory first, then the bank.

| TSPS id | Item | Needs | Plays as (stats, perks) | Particles (RS3 config) |
|---|---|---|---|---|
| 50341-50363 | 23 skill master capes (Attack ... Farming; Constitution is Hitpoints) | 99 in the skill | that skill's OSRS cape (t) | smoke from the hem, one colour a skill (1775-1785) |
| 50364 | Completionist cape | 99 in every skill | Max cape | white trail (403) |
| 50365 | Completionist cape (t) | 99 in every skill | Max cape | gold trail (404) |
| 50366 | Master completionist cape | 99 in every skill | Max cape | red/blue/green smoke + white (4309-4312) |
| 50367 | Master completionist cape (t) | 99 in every skill | Max cape | red/blue/green smoke + gold (404, 4309-4311) |
| 50339 | Master max cape (port_max_capes.py) | 99 in every skill | Max cape | red/blue/green smoke (4309-4311) |

RS3-only skills (Summoning, Dungeoneering, Divination, Invention, Archaeology, Necromancy) have no
OSRS level to need 99 in and were left out. The completionist capes keep RS3's four customisable
colour slots (as the max capes do, `port_max_capes.py`).

## Pipeline

`server/scripts/rs3-port/port_capes.py <950 cache> [--write]` (dry run renders previews into
`_preview/capes/`). It writes the models, the `custom-items.json` rows and
`server/data/definitions/custom-particles.json`. Re-runs replace only its own rows.

- **Worn models:** every RS3 worn model with a visible mesh (master capes: the cape plus the skill
  emblem); bones from the OSRS cape it plays as (`cape_labels`). RS3's third worn model (opcodes
  78/79, e.g. 95605) is a transparent 3-triangle mesh that only carries the emitters: not drawn.
- **Emblems:** a transparent textured decal (the skill icon) is rebuilt as a grid of small faces
  coloured from the texture (`decal_geometry`), so the icon keeps its shape on the cape and in the
  inventory icon instead of averaging to one colour.
- **Particles (`rs3particles.py`):** model emitters are 50-byte records after the meshes (header
  byte 6 counts them; byte 5 counts 39-byte records that come first, on the female completionist
  models): a u16 config and three corners (3 x f32 position, legacy label, NXT bone). Emitter
  configs (index 27 group 0) and effectors (group 1) are opcode streams; the decoder reads all 4,519
  configs and 57 effectors exactly. Corners go to OSRS space (/4, Y flipped) and take the bone of
  the nearest cape vertex. Sprites: the config's material's diffuse texture, as a 64x64 PNG.

## Server

`server/plugins/items/RS3CapeParticles.plugin.js` validates `custom-particles.json` at start, sends
it at login as the `customParticles` dataset (an empty packet clears, then rows, each packet under
48,000 characters; bots get nothing) and registers `::rs3capes`. A file that fails validation is
logged and not sent: the capes still work, without particles.

## Client (`client/render/particles/`)

- `ParticleData.ts`: the dataset registry; decodes the sprites into one RGBA atlas.
- `ParticleSystem.ts`: the simulation both renderers share. The player renderers submit each drawn
  wearer (WebGL `PlayerRenderer.submitCapeParticles`, WebGPU `WebGPUActors.submitCapeParticles`)
  with this frame's bone pose matrices; emitter corners are posed exactly as the player shader
  poses vertices (label matrix, yaw, tile, floor height), so particles leave the hem as it swings.
  Particles live in world space and trail behind a moving player.
- `ParticleRendererGL.ts` (after the transparent players in `render/frame/render.ts`) and
  `ParticleRendererGPU.ts` (after the alpha actors in `WebGPURenderer`; follows the HDR format and
  MSAA): one instanced draw of camera-facing sprites, alpha blended, depth tested, no depth writes.

Stability: all buffers are allocated once; at most 4,096 live particles (160 an emitter, 256
emitting players); frame time is clamped and a hidden tab restarts quietly; a player not drawn for
1.5 s stops emitting; any exception disables particles for the session (logged once) instead of
reaching the renderer. `localStorage["tsps.particles"] = "off"` turns them off. Measured: 0.14 ms a
frame for 50 master completionist wearers at the 4,096 cap (`client/tests/cape-particles.test.ts`).

## Reconstructed, to compare against RS3 in game

No RS3 client source exists for the particle physics, so these readings of the config are mine:
- Angles: V = elevation above the emitter's surface (512 = along its normal), H = heading from its
  first edge. This sends the completionist sparkles straight off the cape's back (the wiki's trail).
- Scales in `ParticleSystem.ts` `TUNING`: speed 16.16 RS3 units a client cycle; sprite size 8 RS3
  units a step; effectors (constant forces, RS3 +y up) divided by 16384. Tune these first.
- The master completionist and master max capes' emitters face down (horizontal triangles), so
  their smoke pours down from the hem.
- Unread config fields (ops 2, 4, 12-14, 16, 17, 19, 24, 26, 29, 30, 32-36) are kept in the data.
