Vorago on his REAL RS3 skeleton + animations (11 Nov 2026, 22:30) - parked, not installed.

Taken out at kofi's request after it broke the AoD on first load. Two blockers to fix before re-trying:
 1. Model id clash: 1000305 is already used by an RS3 item model -> ItemDefinitionLoader throws
    "[custom-models] invalid model" and NO custom content loads (AoD arena, items...). Pick an id that
    is in neither custom-models.json nor any custom-items.json "models" map.
 2. Packet size: his 26 animations make custom-seqs.json ~560 KB, but one content packet is limited to
    64 KB (encodeContentData > 0xffff). Send seqs in chunks (several sendContentData calls, client must
    not clear between chunks) or trim frames.

What works (verified offline with osrsanim.py, mirrors the client):
 - 2016 cache (Desktop/2016 cache) has his 26 classic RS3 anims on frame base 3855 (seqs 20316-20383,
   stand 20316, walk 20317, rise-from-ground 20323, death/sink 20352, swipe 20328, overhead throw 20355).
 - scripts/rs3-port/rs3anim.py decodes RS3 seqs/frames/bases; vorago_anims.py builds model, base, seqs, npc.
 - convert.py raw_labels=True keeps his RS3 vertex labels (0-152) which match base 3855 exactly.
 - RS3 rotations are 16384/turn: keep raw, client divides by 64 (fractional path). Translations /4.
   Joint stretch (p90 log edge ratio): Graardor rig 2.0, real RS3 anims 0.1-0.4.
 - client/ here: the four client files with custom frame base support (CustomSeqBaseLoader,
   rotationDivisor, fractional rotations, fraction-safe angleDelta). Reverted in the live client.
 - Vorago.plugin.js / vorago.json here: npc 16787 version of the plugin (::rago, ::ragoanim).
