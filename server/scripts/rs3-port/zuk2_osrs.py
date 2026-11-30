"""RS3 TzKal-Zuk (build-950 cache) -> TSPS npc 17016, a SEPARATE boss from the OSRS Inferno's Zuk.

    python3 zuk2_osrs.py "<950 cache>"            # dry run: sizes, checks, previews in _preview/zuk2/
    python3 zuk2_osrs.py "<950 cache>" --write    # model, skeleton, animations, seq rows, npc bundle

The first SKELETAL port (see rs3skel.py and docs/rs3-skeletal-port-guide.md): his RS3 model keeps its
bone weights, his RS3 skeleton (frame base 5159, 105 bones) becomes custom base 65100, and all 28 of
his RS3 animations (seqs 34491-34518, index 56 keyframes) are sampled into
data/skeletal/zuk2/<rs3 seq>.tsk. Nothing is re-rigged, so nothing stretches.

  RS3 npc 28527: models 124246 (body) + 124248 (sword), render set 4587 (idle 34491, walk 34492), size 5
  custom seq   = 60400 + (RS3 seq - 34491)           rows in custom-seqs.json (`skeletal`, no frames)
  skeletal id  = 2000000000 + RS3 seq                files listed in custom-skeletal.json, group "zuk2"
  model        = 1100100 (data/models/zuk2/zuk.dat, custom-models.json)
  npc          = 17016 (data/definitions/zuk2.json), cloned from the spare General Graardor 12444
"""
import base64, json, os, struct, sys, zlib
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from js5 import Cache
from osrscache import OsrsCache
import rs3skel as K

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
DEFS = os.path.join(ROOT, 'data', 'definitions')
SKEL_DIR = os.path.join(ROOT, 'data', 'skeletal')
GROUP = 'zuk2'
MODELS = [124246, 124248]      # body, sword (950 cache, index 47)
RS3_BASE, BASE_ID = 5159, 65100
NPC_ID, SOURCE_NPC, SIZE = 17016, 12444, 5
MODEL_ID = 1100100
TARGET_TRIS = 7000             # a 7.7-tile giant: ~6500 triangles keeps the plates readable (packet 55 KB)
STEP = 2                       # sample every 2nd 20 ms frame (25 per second); the client blends between
SEQ_OFFSET, FIRST_RS3 = 60400, 34491
SKELETAL_OFFSET = 2000000000
SEQ_BUDGET = 62000             # compressed customSeqs packet (limit 65535)
MODEL_LIMIT = 0xffff
CACHE_INFO = {"name": "osrs-242_2026-11-03", "game": "oldschool", "revision": 242}
# rs3 seq: (role, RS3 skeletal anim (index 56), loops, Graardor template seq: 7017 idle, 7016 walk, 7018 attack, 7020 death)
ANIMS = {
    34491: ('idle', 1257, True, 7017), 34492: ('walk', 1271, True, 7016),
    34493: ('leap slam', 1258, False, 7018), 34494: ('long leap slam', 1259, False, 7018),
    34495: ('flinch', 1243, False, 7018), 34496: ('overhead smash', 1244, False, 7018),
    34497: ('cleave', 1254, False, 7018), 34498: ('spin slash', 1253, False, 7018),
    34499: ('slash', 1251, False, 7018), 34500: ('thrust', 1252, False, 7018),
    34501: ('raise sword (cast)', 1250, False, 7018), 34502: ('quick slash', 1248, False, 7018),
    34503: ('throne: raise arm', 1267, False, 7018), 34504: ('throne: gesture', 1266, False, 7018),
    34505: ('plunge sword, kneel', 1247, False, 7018), 34506: ('pull sword free', 1245, False, 7018),
    34507: ('whirl and recover', 1246, False, 7018), 34508: ('death', 1255, False, 7020),
    34509: ('defeated (hold)', 1256, True, 7017), 34510: ('throne: idle', 1263, True, 7017),
    34511: ('throne: lean', 1264, False, 7018), 34512: ('throne: shift', 1265, False, 7018),
    34513: ('throne: command', 1261, False, 7018), 34514: ('throne: point', 1262, False, 7018),
    34515: ('throne: wave', 1260, False, 7018), 34516: ('throne: lean forward', 1270, False, 7018),
    34517: ('throne: settle', 1269, False, 7018), 34518: ('entrance (rise from throne, leap in)', 1268, False, 7018),
}
CHECK = (34491, 34492, 34499, 34496, 34493, 34508, 34518)     # posed and measured in the dry run


def seq_id(rs3): return SEQ_OFFSET + rs3 - FIRST_RS3
def skeletal_id(rs3): return SKELETAL_OFFSET + rs3


def packet(key, rows):
    js = json.dumps({'gamemodeId': 'server', 'datasets': [{'key': key, 'rows': rows}]}, separators=(',', ':'))
    return 5 + len(zlib.compress(js.encode()))


def main():
    cache = Cache(sys.argv[1]); write = '--write' in sys.argv
    out_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), '_preview', GROUP); os.makedirs(out_dir, exist_ok=True)
    # ---- ids
    items = json.load(open(os.path.join(DEFS, 'custom-items.json')))
    npc_models = json.load(open(os.path.join(DEFS, 'custom-models.json')))
    rel = GROUP + '/zuk.dat'
    taken = {int(k) for i in items for k in (i.get('models') or {})} | {int(k) for k, f in npc_models.items() if f != rel}
    assert MODEL_ID not in taken, 'model id %d is taken' % MODEL_ID
    # ---- skeleton
    base = K.load_base(cache, RS3_BASE); bones = K.with_root(base['bones'])
    base_bytes = K.osrs_base(bones)
    print('skeleton: %d RS3 bones + conversion root, base %d, %d bytes' % (len(bones) - 1, BASE_ID, len(base_bytes)))
    # ---- model
    pos, faces, cols, alphas, skins, info = K.convert_model(cache, MODELS, max_tris=TARGET_TRIS)
    assert max(b for s in skins for b, _ in s) < len(bones) - 1
    model = K.encode_model(pos, faces, cols, skins, alphas)
    back = K.decode_model(model); assert (back['verts'] == pos).all() and (back['faces'] == faces).all()
    mpkt = packet('customModels', [{'id': MODEL_ID, 'data': base64.b64encode(model).decode()}])
    print('model: %d -> %d triangles, %d vertices, %d units tall, %d bytes, packet %d (limit %d)'
          % (info['rs3_tris'], info['tris'], info['vertices'], -info['min'][1], len(model), mpkt, MODEL_LIMIT))
    assert mpkt < MODEL_LIMIT, 'model packet too large: lower TARGET_TRIS'
    # ---- animations (cached per RS3 anim id in _preview/zuk2: sampling is the slow part)
    blobs, total = {}, 0
    for rs3, (role, anim_id, loop, template) in ANIMS.items():
        cpath = os.path.join(out_dir, '%d.tsk' % rs3); vpath = os.path.join(out_dir, '%d.npy' % rs3)
        if os.path.exists(cpath) and os.path.exists(vpath) and '--fresh' not in sys.argv:
            blob = open(cpath, 'rb').read(); vals = np.load(vpath); end = struct.unpack_from('>H', blob, 6)[0]
        else:
            a = K.load_anim(cache, anim_id); assert a['base'] == RS3_BASE
            frames, vals = K.sample_anim(a, bones, STEP); end = a['end']
            blob = K.encode_sampled(BASE_ID, frames, vals, STEP)
            open(cpath, 'wb').write(blob); np.save(vpath, vals.astype(np.float32))
        blobs[rs3] = (blob, end, vals); total += len(blob)
    print('animations: %d, %d frames (%.1f s), %d bytes sampled' % (len(blobs), sum(e for _, e, _ in blobs.values()),
                                                                 sum(e for _, e, _ in blobs.values()) / 50.0, total))
    # ---- stretch check: the low-poly model posed with the client's maths, worst edge change per animation
    try:
        import render
        from PIL import Image, ImageDraw
        tiles = []
        for rs3 in CHECK:
            vals = blobs[rs3][2].astype(np.float64); n = vals.shape[2]; worst = 0.0; share = 0.0
            for k in sorted({0, n // 4, n // 2, (3 * n) // 4, n - 1}):
                p = K.pose(pos, skins, bones, vals, k); st, area = K.stretch(pos, p, faces)
                worst = max(worst, float(np.percentile(st, 99))); share = max(share, float(area[st > 0.5].sum() / area.sum()))
                if k == n // 2:
                    im = render.render([({'verts': p, 'faces': faces, 'colours': cols}, None)], 0.6, -0.2, size=300,
                                       centre=np.array([0, -480, -150]), scale=300 / 1500.0)
                    ImageDraw.Draw(im).text((4, 4), '%d %s' % (rs3, ANIMS[rs3][0]), fill=(255, 255, 255)); tiles.append(im)
            print('  %-22s p99 edge change %.2f, surface in triangles changing over 50%%: %.1f%%' % (ANIMS[rs3][0], worst, 100 * share))
        sheet = Image.new('RGB', (300 * len(tiles), 300))
        for i, t in enumerate(tiles): sheet.paste(t, (i * 300, 0))
        sheet.save(os.path.join(out_dir, 'check.png'))
    except ImportError:
        print('  (Pillow missing: no preview)')
    # ---- seq rows (customSeqs is ONE packet for every custom animation)
    seqs_path = os.path.join(DEFS, 'custom-seqs.json')
    existing = [r for r in json.load(open(seqs_path)) if not SEQ_OFFSET <= r.get('id', 0) < SEQ_OFFSET + 100 or r.get('kind') == 'base']
    rows = [{"id": seq_id(rs3), "template": template, "name": "zuk2 " + role, "frameLengths": [], "frames": [],
             "skeletal": {"id": skeletal_id(rs3), "end": blobs[rs3][1], "loop": loop}}
            for rs3, (role, _, loop, template) in ANIMS.items()]
    clash = {r['id'] for r in existing} & {r['id'] for r in rows}
    assert not clash, 'seq id clash %s' % clash
    size = packet('customSeqs', existing + rows)
    print('customSeqs packet %d bytes with every other custom animation (budget %d, limit 65535)' % (size, SEQ_BUDGET))
    assert size <= SEQ_BUDGET
    # ---- skeletal index (sent in chunks by plugins/bosses/CustomSkeletal.plugin.js)
    idx_path = os.path.join(DEFS, 'custom-skeletal.json')
    index = json.load(open(idx_path)) if os.path.exists(idx_path) else {}
    for g, v in index.items():
        if g != GROUP: assert BASE_ID not in [b['id'] for b in v.get('bases', [])], 'base id %d used by %s' % (BASE_ID, g)
    index[GROUP] = {"bases": [{"id": BASE_ID, "file": GROUP + "/base.dat"}],
                    "anims": [{"id": skeletal_id(rs3), "file": "%s/%d.tsk" % (GROUP, rs3), "name": ANIMS[rs3][0]} for rs3 in ANIMS]}
    # ---- npc
    o = OsrsCache(os.path.join(ROOT, 'caches', 'osrs-242_2026-11-03'))
    d = o.files(2, 9)[SOURCE_NPC]; assert d[-1] == 0
    idle, walk = seq_id(34491), seq_id(34492)
    d = d[:-1] + b'\x02TzKal-Zuk\x00' + bytes([12, SIZE])
    d += struct.pack('>BH', 13, idle) + struct.pack('>BH', 14, walk)
    d += struct.pack('>BH', 15, idle) + struct.pack('>BH', 16, idle) + struct.pack('>BHHHH', 17, walk, walk, walk, walk)
    d += struct.pack('>BBi', 61, 1, MODEL_ID) + b'\x00'
    bundle = {"id": GROUP, "targetCache": CACHE_INFO,
              "sourceCache": dict(CACHE_INFO, environment="live", timestamp="2026-11-03T09:00:00.000Z", size=0),
              "definitions": [{"kind": "npc", "symbol": GROUP, "sourceId": NPC_ID, "id": NPC_ID,
                               "dataBase64": base64.b64encode(d).decode(), "crc": zlib.crc32(d) & 0xffffffff}]}
    import glob
    for f in glob.glob(os.path.join(DEFS, '*.json')):
        try: b = json.load(open(f))
        except Exception: continue
        if isinstance(b, dict) and 'definitions' in b and b.get('id') != GROUP:
            assert NPC_ID not in [x['id'] for x in b['definitions'] if x['kind'] == 'npc'], 'npc id %d used by %s' % (NPC_ID, b['id'])
    print('npc', NPC_ID, 'model', MODEL_ID, '| seqs %d-%d | skeletal ids %d-%d' % (seq_id(min(ANIMS)), seq_id(max(ANIMS)), skeletal_id(min(ANIMS)), skeletal_id(max(ANIMS))))
    if not write:
        print('dry run - nothing written (previews in %s)' % out_dir); return
    os.makedirs(os.path.join(ROOT, 'data', 'models', GROUP), exist_ok=True)
    open(os.path.join(ROOT, 'data', 'models', GROUP, 'zuk.dat'), 'wb').write(model)
    os.makedirs(os.path.join(SKEL_DIR, GROUP), exist_ok=True)
    open(os.path.join(SKEL_DIR, GROUP, 'base.dat'), 'wb').write(base_bytes)
    for rs3, (blob, _, _) in blobs.items(): open(os.path.join(SKEL_DIR, GROUP, '%d.tsk' % rs3), 'wb').write(blob)
    json.dump(index, open(idx_path, 'w'), indent=1)
    json.dump(bundle, open(os.path.join(DEFS, GROUP + '.json'), 'w'), indent=1)
    # custom-seqs.json and custom-models.json last: the running server watches them
    json.dump(existing + rows, open(seqs_path, 'w'), indent=1)
    npc_models[str(MODEL_ID)] = rel
    json.dump(npc_models, open(os.path.join(DEFS, 'custom-models.json'), 'w'), indent=2)
    print('written')


if __name__ == '__main__':
    main()
