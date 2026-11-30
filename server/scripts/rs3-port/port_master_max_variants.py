"""Merged Master max capes: the OSRS max cape's merges (Fire, Infernal, god, imbued god, Ava's,
Ardougne, Mythical, Dizana's...) for the RS3 Master max cape (50339) and its hood (50340).

    python3 port_master_max_variants.py            # dry run: sizes, checks, preview sheet
    python3 port_master_max_variants.py --write    # custom-items.json, custom-particles.json, plugin data

No new models: every variant is the Master max cape / hood with its four colour slots recoloured
(port_max_capes.py kept them: 65214 the centre panel down the back, 65200 the bands beside it,
65186 the outer edges, 62995 the lining; the gold trim is not a slot and stays gold, as on the OSRS
merged max capes). Each variant's stats come from the OSRS merged max cape / hood it matches
(baseItemId, aliasBase). Its particles are the Master max cape's six hem emitters with the three
gem colours (red, blue, green configs 4309-4311) replaced by the variant's centre, band and edge
colours, as new configs from FIRST_CONFIG.

Writes plugins/items/data/master-max-capes.json, which plugins/items/MasterMaxCape.plugin.js reads
to merge (item used on the cape with the hood carried) and take apart (knife), as the OSRS max cape.
"""
import colorsys, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from port_items import ROOT, ITEMS, transport_size

DEFS = os.path.join(ROOT, 'data', 'definitions')
PARTICLES = os.path.join(DEFS, 'custom-particles.json')
PLUGIN_DATA = os.path.join(ROOT, 'plugins', 'items', 'data', 'master-max-capes.json')
CAPE, HOOD = 50339, 50340
# The capes that merge: the Master max cape (with its hood, as the OSRS max cape) and the Master
# completionist cape and (t) (RS3 has no hood for them: they merge on their own). Ids are given out in
# this order, each base's capes then its (l) capes then its hoods; the Master max cape's block is
# 50368-50403 (first release, 21 Nov), the others follow.
BASES = [
    dict(key='mmc', cape=50339, hood=50340, name='master max cape', hood_name='master max hood'),
    dict(key='mcc', cape=50366, hood=None, name='master completionist cape'),
    dict(key='mcct', cape=50367, hood=None, name='master completionist cape (t)'),
]
# Animated lava (the OSRS fire / infernal max capes' own textures): variant -> (texture, slots textured)
LAVA = {'fire': (40, [65214, 65200]), 'infernal': (59, [65214, 65200, 65186])}
LAVA_BAND = 45                 # texture repeats every 45 units down the cape (OSRS fire max cape: 40-50)
LAVA_WIDTH = 30                # half width of one texture tile (OSRS: x -30..30)
FIRST_MODEL = 1100101
# Inventory / ground model: the worn cape laid flat, back up, as the OSRS max capes' inventory models
# are (29630 is 29616 turned onto its back), seen at the OSRS max cape's icon angles.
ICON_ANGLES = (687, 27, 0)     # xan2d, yan2d, zan2d of the OSRS max cape (13280)
ICON_FILES = {50339: 'rs3-master-max-cape/icon.dat', 50366: 'rs3-master-completionist-cape/icon.dat',
              50367: 'rs3-master-completionist-cape-t/icon.dat'}

# Extra worn models a variant carries on its back (objType maleModel1 / femaleModel1): Dizana's
# quiver, as on the OSRS Dizana's max cape. The OSRS quiver's worn models sit inside the bulkier RS3
# capes, so each base gets copies pushed out of the back by `push` units.
EXTRA = {'dizanas': {'male': 50822, 'female': 51022, 'push': {'mmc': 16, 'mcc': 13, 'mcct': 13}}}
SLOTS = [65214, 65200, 65186, 62995]          # centre panel, bands, edges, lining
FIRST_ID = 50368                              # after the RS3 master/completionist capes (50341-50367)
FIRST_CONFIG = 5000
GEM_CONFIGS = [4309, 4310, 4311]              # red, blue, green: become centre, bands, edges


def H(h, s, l): return (h << 10) | (s << 7) | l


# key: (name, OSRS merged cape / hood / (l) cape gamevals, item gamevals (+ trouver), [centre, bands, edges, lining])
VARIANTS = [
    ('fire', 'Fire', 'skillcape_max_firecape', 'skillcape_max_hood_firecape', 'skillcape_max_firecape_trouver',
     ['tzhaar_cape_fire'], ['tzhaar_cape_fire_trouver'], [H(8, 7, 52), H(5, 7, 40), H(1, 7, 30), H(0, 6, 13)]),
    ('infernal', 'Infernal', 'skillcape_max_infernalcape', 'skillcape_max_hood_infernalcape', 'skillcape_max_infernalcape_trouver',
     ['infernal_cape'], ['infernal_cape_trouver'], [H(5, 7, 46), H(0, 0, 14), H(2, 4, 18), H(0, 0, 7)]),
    ('saradomin', 'Saradomin', 'skillcape_max_saradomin', 'skillcape_max_hood_saradomin', None,
     ['saradomin_cape'], [], [H(0, 0, 112), H(42, 7, 30), H(42, 7, 22), H(42, 6, 12)]),
    ('zamorak', 'Zamorak', 'skillcape_max_zamorak', 'skillcape_max_hood_zamorak', None,
     ['zamorak_cape'], [], [H(0, 0, 12), H(0, 7, 30), H(0, 0, 8), H(0, 7, 14)]),
    ('guthix', 'Guthix', 'skillcape_max_guthix', 'skillcape_max_hood_guthix', None,
     ['guthix_cape'], [], [H(21, 7, 39), H(32, 7, 26), H(21, 7, 24), H(21, 5, 11)]),
    ('saradomin2', 'Imbued Saradomin', 'skillcape_max_saradomin2', 'skillcape_max_hood_saradomin2', 'skillcape_max_saradomin2_trouver',
     ['ma2_saradomin_cape'], ['ma2_saradomin_cape_trouver'], [H(42, 7, 32), H(0, 0, 112), H(0, 0, 100), H(42, 6, 12)]),
    ('zamorak2', 'Imbued Zamorak', 'skillcape_max_zamorak2', 'skillcape_max_hood_zamorak2', 'skillcape_max_zamorak2_trouver',
     ['ma2_zamorak_cape'], ['ma2_zamorak_cape_trouver'], [H(0, 7, 32), H(0, 0, 12), H(0, 7, 22), H(0, 0, 6)]),
    ('guthix2', 'Imbued Guthix', 'skillcape_max_guthix2', 'skillcape_max_hood_guthix2', 'skillcape_max_guthix2_trouver',
     ['ma2_guthix_cape'], ['ma2_guthix_cape_trouver'], [H(35, 7, 47), H(21, 7, 26), H(32, 7, 30), H(21, 5, 11)]),
    ('anma', 'Accumulator', 'skillcape_max_anma', 'skillcape_max_hood_anma', None,
     ['anma_50_reward'], [], [H(10, 1, 45), H(16, 1, 26), H(10, 0, 55), H(0, 0, 8)]),
    ('assembler', 'Assembler', 'skillcape_max_assembler', 'skillcape_max_hood_assembler', 'skillcape_max_assembler_trouver',
     ['avas_assembler'], ['avas_assembler_trouver'], [H(40, 1, 62), H(40, 2, 32), H(40, 1, 20), H(0, 0, 8)]),
    ('assembler_masori', 'Masori assembler', 'skillcape_max_assembler_masori', 'skillcape_max_hood_assembler_masori',
     'skillcape_max_assembler_masori_trouver', ['avas_assembler_masori'], ['avas_assembler_masori_trouver'],
     [H(8, 6, 50), H(30, 5, 34), H(7, 4, 32), H(7, 3, 12)]),
    ('ardy', 'Ardougne', 'skillcape_max_ardy', 'skillcape_max_hood_ardy', None,
     ['ardy_cape_elite'], [], [H(46, 4, 41), H(46, 5, 30), H(42, 2, 28), H(0, 0, 8)]),
    ('mythical', 'Mythical', 'skillcape_max_mythical', 'skillcape_max_hood_mythical', None,
     ['mythical_cape'], [], [H(5, 5, 40), H(0, 0, 18), H(4, 4, 26), H(0, 0, 7)]),
    ('dizanas', "Dizana's", 'skillcape_max_dizanas', 'skillcape_max_hood_dizanas', 'skillcape_max_dizanas_trouver',
     ['dizanas_quiver_infinite'], ['dizanas_quiver_infinite_trouver'], [H(6, 1, 107), H(6, 1, 92), H(6, 1, 80), H(6, 1, 72)]),
]

# OSRS obj ids of those gamevals (cache osrs-242 index 24 group 0); the plugin re-resolves the
# gamevals at runtime and logs any mismatch.
GAMEVALS = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'master_max_gamevals.json')))


def hsl_rgb(c, min_l=0):
    h = ((c >> 10) & 63) / 64.0 + 1 / 128.0; s = ((c >> 7) & 7) / 8.0 + 1 / 16.0
    l = max(c & 127, min_l) / 128.0
    r, g, b = colorsys.hls_to_rgb(h, l, s)
    return (int(r * 255) << 16) | (int(g * 255) << 8) | int(b * 255)


def particle_config(base, colour):
    """The gem config with its colours replaced: same alphas, the variant colour (lifted so black
    and very dark slots still show) fading to a darker shade, as RS3's gem particles do."""
    c = dict(base)
    rgb = hsl_rgb(colour, min_l=52)
    dark = hsl_rgb((colour & ~127) | max(8, min(127, (max(colour & 127, 52)) // 3)))
    c['colour'] = [(base['colour'][0] & 0xff000000) | rgb, (base['colour'][1] & 0xff000000) | rgb]
    c['colourEnd'] = (base.get('colourEnd', 0) & 0xff000000) | dark
    return c



def main():
    write = '--write' in sys.argv
    src = open(ITEMS, encoding='utf-8').read(); items = json.loads(src)
    by_id = {r['id']: r for r in items}
    psrc = open(PARTICLES, encoding='utf-8').read(); particles = json.loads(psrc)
    n = len(VARIANTS); locked = [v for v in VARIANTS if v[4]]
    # ---- ids
    ids, nxt = {}, FIRST_ID
    for b in BASES:
        for v in VARIANTS: ids[(b['key'], v[0], 'cape')] = nxt; nxt += 1
        if b['key'] == 'mmc':
            for v in VARIANTS: ids[(b['key'], v[0], 'hood')] = nxt; nxt += 1
        for v in locked: ids[(b['key'], v[0], 'lock')] = nxt; nxt += 1
        if b['key'] != 'mmc':
            pass
    mine = set(ids.values())
    clash = [i for i in mine if i in by_id and ' master ' not in ' ' + by_id[i]['objType']['name'].lower()]
    assert not clash, 'item ids taken: %s' % clash
    # ---- model ids for the lava models (owned by their variant rows)
    reserved = {int(k) for k in json.load(open(os.path.join(DEFS, 'custom-models.json')))}
    used = {int(k) for r in items if r['id'] not in mine for k in (r.get('models') or {})} | reserved
    mstate = [FIRST_MODEL]
    lava_done = {}                     # (base row, variant, base model) -> lava model id: a (l) cape shares its cape's
    def new_model_id():
        while mstate[0] in used: mstate[0] += 1
        used.add(mstate[0]); mstate[0] += 1; return mstate[0] - 1
    rows, pitems, pconfigs, plugin, files = [], {}, {}, [], {}
    import numpy as np, osrsmodel, icon
    worn_file = lambda row: os.path.join(ROOT, 'data', 'models', row['models'][str(row['objType']['maleModel'])])
    # ---- the base capes' inventory models (worn cape laid flat): kept ids on re-runs
    for b in BASES:
        row = by_id[b['cape']]; rel = ICON_FILES[b['cape']]
        have = [k for k, f in row['models'].items() if f == rel]
        mid = int(have[0]) if have else new_model_id()
        worn = osrsmodel.decode(open(worn_file(row), 'rb').read())
        flat = flattener(worn_file(row))(worn['verts'])
        data = osrsmodel.encode(flat, worn['faces'], worn['colours'], priority=worn.get('priority', 0) or 0)
        files[rel] = data; row['models'][str(mid)] = rel
        o = row['objType']; o['model'] = mid
        o['xan2d'], o['yan2d'], o['zan2d'] = ICON_ANGLES
        o['zoom2d'], o['offsetX2d'], o['offsetY2d'] = icon.fit(osrsmodel.decode(data), *ICON_ANGLES)
        b['icon_size'] = len(data)
    # gem configs per variant (shared by every base)
    gem_map = {}
    for vi, v in enumerate(VARIANTS):
        for k, gem in enumerate(GEM_CONFIGS):
            cid = FIRST_CONFIG + vi * 3 + k
            pconfigs[str(cid)] = particle_config(particles['configs'][str(gem)], v[7][k])
            gem_map[(v[0], gem)] = cid

    extra_done = {}
    def extra_models(base_key, key):
        """Pushed copies of the variant's extra worn models: (male id, female id), made once per base."""
        if key not in EXTRA: return None
        if (base_key, key) not in extra_done:
            import numpy as np, osrsanim
            from osrscache import OsrsCache
            o = OsrsCache(os.path.join(ROOT, 'caches', 'osrs-242_2026-11-03'))
            got, owned = [], {}
            for sex in ('male', 'female'):
                m = osrsanim.decode_v3(o.group(7, EXTRA[key][sex]))
                m['verts'] = np.asarray(m['verts'], np.int64) + np.array([0, 0, EXTRA[key]['push'][base_key]])
                data = osrsanim.encode_v3(m); nid = new_model_id()
                fname = 'rs3-master-variants/%s-%s-%s.dat' % (base_key, key, sex)
                files[fname] = data; owned[str(nid)] = fname; got.append(nid)
                if sex == 'male':       # the inventory model: the flattened cape with the flattened quiver on it
                    brow = by_id[[b for b in BASES if b['key'] == base_key][0]['cape']]
                    worn = osrsmodel.decode(open(worn_file(brow), 'rb').read()); fl = flattener(worn_file(brow))
                    nv = len(worn['verts'])
                    V = np.vstack([fl(worn['verts']), fl(m['verts'])]); F = np.vstack([worn['faces'], np.asarray(m['faces']) + nv])
                    C = np.concatenate([worn['colours'], np.asarray(m['colours'])])
                    idata = osrsmodel.encode(V, F, C, priority=worn.get('priority', 0) or 0); iid = new_model_id()
                    iname = 'rs3-master-variants/%s-%s-icon.dat' % (base_key, key)
                    files[iname] = idata; owned[str(iid)] = iname; icon_model = iid
            extra_done[(base_key, key)] = (tuple(got) + (icon_model,), owned)
            return extra_done[(base_key, key)]
        return (extra_done[(base_key, key)][0], {})

    def variant_row(base, iid, name, osrs_base, palette, examine, lava_key, base_key=None):
        r = json.loads(json.dumps(base)); r['id'] = iid; r['baseItemId'] = osrs_base; r['aliasBase'] = True
        r.pop('models', None)          # the base row registers its models; a variant recolours them
        o = r['objType']; o['name'] = name; o['examine'] = examine; o['recolorTo'] = list(palette)
        if lava_key in LAVA:           # its own textured copies of the base's models
            tex, slots = LAVA[lava_key]; r['models'] = {}
            done = {}
            for field in ('model', 'maleModel', 'femaleModel'):
                mid = o.get(field, -1)
                if mid is None or mid < 0: continue
                shared = lava_done.get((base['id'], lava_key, mid))
                if shared is not None and mid not in done:
                    done[mid] = shared
                if mid not in done:
                    rel = base['models'][str(mid)] if str(mid) in (base.get('models') or {}) else None
                    assert rel, 'no file for model %d of %d' % (mid, base['id'])
                    if field == 'model' and base['id'] in ICON_FILES:   # the inventory model: the flattened lava cape
                        data = lava_model(worn_file(base), palette, tex, slots, transform=flattener(worn_file(base)))
                    else:
                        data = lava_model(os.path.join(ROOT, 'data', 'models', rel), palette, tex, slots)
                    nid = new_model_id(); folder = 'rs3-master-variants'
                    fname = '%s/%d-%s.dat' % (folder, iid, field.lower())
                    files[fname] = data; r['models'][str(nid)] = fname; done[mid] = nid
                    lava_done[(base['id'], lava_key, mid)] = nid
                o[field] = done[mid]
        extra = extra_models(base_key, lava_key) if base_key else None
        if extra:
            (male1, female1, icon_id), owned = extra
            o['maleModel1'], o['femaleModel1'] = male1, female1
            if base['id'] in ICON_FILES: o['model'] = icon_id
            if owned: r.setdefault('models', {}).update(owned)
        return r

    for b in BASES:
        base = by_id[b['cape']]; hood = by_id[b['hood']] if b['hood'] else None
        pbase = particles['items'][str(b['cape'])]
        def remap(lst): return [{'config': gem_map.get((key, e['config']), e['config']), 'corners': e['corners']} for e in lst]
        variants = []
        for key, label, gcape, ghood, glock, its, locks, pal in VARIANTS:
            for g in (gcape, ghood, glock, *its, *locks):
                if g: assert GAMEVALS.get(g), 'unknown gameval %s' % g
            cname = '%s %s' % (label, b['name'])
            cid = ids[(b['key'], key, 'cape')]
            rows.append(variant_row(base, cid, cname, GAMEVALS[gcape], pal,
                                    'The %s, merged with %s.' % (b['name'].capitalize(), its_name(label)), key, b['key']))
            hid = None
            if hood is not None:
                hid = ids[(b['key'], key, 'hood')]
                rows.append(variant_row(hood, hid, '%s %s' % (label, b['hood_name']), GAMEVALS[ghood], pal,
                                        'The %s, coloured to match its cape.' % b['hood_name'].capitalize(), key))
            lid = None
            if glock:
                lid = ids[(b['key'], key, 'lock')]
                rows.append(variant_row(base, lid, cname + ' (l)', GAMEVALS[glock], pal,
                                        'The %s, merged with %s. It is locked with Trouver parchment.' % (b['name'].capitalize(), its_name(label)), key, b['key']))
            fem = pbase['female']
            entry = {'male': remap(pbase['male']), 'female': 'male' if fem == 'male' else remap(fem)}
            for iid in [cid] + ([lid] if lid else []): pitems[str(iid)] = entry
            variants.append({'key': key, 'label': its_name(label), 'cape': cid, 'hood': hid,
                             'items': [{'item': g, 'cape': cid} for g in its] + [{'item': g, 'cape': lid, 'locked': True} for g in locks]})
        plugin.append({'cape': b['cape'], 'hood': b['hood'], 'name': b['name'], 'variants': variants})

    items = [r for r in items if r['id'] not in mine] + rows   # base rows (by_id) carry their new inventory models
    items.sort(key=lambda r: r['id'])
    # every model id once across items and custom-models.json
    seen = {}
    for r in items:
        for k in (r.get('models') or {}):
            assert k not in seen, 'model %s twice (%s, %s)' % (k, seen[k], r['id']); seen[k] = r['id']
            assert int(k) not in reserved, 'model %s is in custom-models.json' % k
    for rel, data in files.items():
        assert len(data) < 60000, '%s is %d bytes' % (rel, len(data))
    size = transport_size(items)
    print('bases %d x variants %d: %d new items (%d-%d), %d lava models' % (len(BASES), n, len(rows), min(mine), max(mine), len(files)))
    print('customItems packet %d bytes (limit 65535)' % size)
    assert size < 0xffff
    for c in [c for c in particles['configs'] if FIRST_CONFIG <= int(c) < FIRST_CONFIG + 3 * n]: del particles['configs'][c]
    particles['configs'].update(pconfigs)
    for iid in [i for i in particles['items'] if int(i) in mine]: del particles['items'][iid]
    particles['items'].update(pitems)
    pj = json.dumps(particles, ensure_ascii=False)
    print('particles: %d configs, %d items, %d characters' % (len(particles['configs']), len(particles['items']), len(pj)))
    preview(rows, files)
    if not write:
        print('dry run - nothing written'); return
    for rel, data in files.items():
        os.makedirs(os.path.dirname(os.path.join(ROOT, 'data', 'models', rel)), exist_ok=True)
        open(os.path.join(ROOT, 'data', 'models', rel), 'wb').write(data)
    open(PARTICLES, 'w', encoding='utf-8').write(pj)
    json.dump({'bases': plugin}, open(PLUGIN_DATA, 'w', encoding='utf-8'), indent=1)
    open(ITEMS, 'w', encoding='utf-8').write(json.dumps(items, indent=2, ensure_ascii=False) + ('\n' if src.endswith('\n') else ''))
    print('written')


def flattener(worn_path):
    """Turns worn-cape vertices onto their back (a rotation: x mirrored with y and z swapped and
    negated, so faces keep their winding), centred on the worn cape, lying on the ground."""
    import numpy as np
    import osrsmodel
    V = np.asarray(osrsmodel.decode(open(worn_path, 'rb').read())['verts'], float)
    yc = (V[:, 1].min() + V[:, 1].max()) / 2; zc = (V[:, 2].min() + V[:, 2].max()) / 2
    lift = (V[:, 2].max() - zc)                 # the back of the cape becomes the top; its front rests on the floor
    def apply(P):
        P = np.asarray(P, float)
        return np.round(np.column_stack([-P[:, 0], -(P[:, 2] - zc) + lift - (V[:, 2].max() - V[:, 2].min()) + 2, -(P[:, 1] - yc)])).astype(np.int64)
    return apply


def lava_model(path, palette, texture, slots, transform=None):
    """The model with its `slots` faces textured with the OSRS animated `texture`, mapped like the
    OSRS fire max cape: one planar mapping per LAVA_BAND of height, LAVA_WIDTH either side of the
    centre, facing out of the back (z), with its three corners as extra (unused) vertices on the
    cape's bones so the lava moves with the cape. Other faces keep their (variant) colours."""
    import numpy as np
    import osrsmodel
    m = osrsmodel.decode(open(path, 'rb').read())
    V = np.asarray(m['verts'], np.int64); F = np.asarray(m['faces'], np.int64)
    C = np.asarray(m['colours']).astype(np.int64); L = np.asarray(m['vskins'] if m['vskins'] is not None else np.zeros(len(V)), np.int64)
    textured = np.isin(C, slots)
    y0, y1 = int(V[:, 1].min()), int(V[:, 1].max())
    bands = list(range(y0, y1 + 1, LAVA_BAND))
    extra, tris, labels = [], [], []
    for top in bands:
        mid = top + LAVA_BAND // 2
        near = np.argsort(np.abs(V[:, 1] - mid))[:40]
        z = int(np.round(V[near, 2].mean())); lab = int(np.bincount(L[near]).argmax())
        base = len(V) + len(extra)
        extra += [(-LAVA_WIDTH, top, z), (LAVA_WIDTH, top, z), (-LAVA_WIDTH, top + LAVA_BAND, z)]
        labels += [lab] * 3
        tris.append((base, base + 1, base + 2))
    face_tex = np.where(textured, texture, -1)
    cy = V[F].mean(1)[:, 1]
    face_coord = np.where(textured, np.clip(((cy - y0) // LAVA_BAND).astype(np.int64), 0, len(bands) - 1), -1)
    cols = np.array([127 if t else palette_of(c, palette) for c, t in zip(C, textured)])
    Vall = np.vstack([V, np.asarray(extra, np.int64)]); Lall = np.concatenate([L, np.asarray(labels, np.int64)])
    if transform is not None: Vall = transform(Vall)
    return encode_textured(Vall, F, cols, Lall, m.get('priority', 0) or 0, face_tex, face_coord, tris)


def palette_of(c, palette):
    return dict(zip(SLOTS, palette)).get(int(c), int(c))


def encode_textured(V, F, colours, vskins, priority, face_tex, face_coord, tris):
    """OSRS model (0xFF 0xFD footer, the layout ModelData.decodeV3 reads) with simple (planar)
    texture triangles and per-face textures. Every face is written as compression type 1."""
    import struct
    from osrsmodel import _smart2
    nv, nf, nt = len(V), len(F), len(tris)
    assert nv <= 65535 and nf <= 65535 and nt <= 255
    vflags, xs, ys, zs = bytearray(), bytearray(), bytearray(), bytearray(); last = [0, 0, 0]
    for v in V.tolist():
        f = 0
        for k, (bit, buf) in enumerate(((1, xs), (2, ys), (4, zs))):
            d = v[k] - last[k]
            if d: f |= bit; buf += _smart2(d)
        vflags.append(f); last = v
    idx = bytearray(); lst = 0
    for a, b, c in F.tolist():
        idx += _smart2(a - lst) + _smart2(b - a) + _smart2(c - b); lst = c
    vsk = bytes(int(s) & 0xff for s in vskins)
    ftex = b''.join(struct.pack('>H', int(t) + 1) for t in face_tex)
    tcoords = bytes(int(c) + 1 for t, c in zip(face_tex, face_coord) if t >= 0)
    cols = b''.join(struct.pack('>H', int(c) & 0xffff) for c in colours)
    ttri = b''.join(struct.pack('>HHH', *t) for t in tris)
    out = bytearray()
    out += bytes(nt)                    # texture triangle render types: 0 = simple (planar)
    out += vflags
    out += bytes([1]) * nf              # face compression types
    out += vsk
    out += idx
    out += ftex
    out += tcoords
    out += cols
    out += xs + ys + zs
    out += ttri
    out += b'\x00'                      # no ModelData0 trailer
    out += struct.pack('>HHB', nv, nf, nt)
    out += bytes([0, priority & 0xff, 0, 0, 1, 1, 0])   # render types, priority, alpha, face skins, textures, vertex skins, maya
    out += struct.pack('>HHHHHH', len(xs), len(ys), len(zs), len(idx), len(tcoords), len(vsk))
    out += b'\xff\xfd'
    return bytes(out)


def its_name(label):
    return {'Fire': 'a fire cape', 'Infernal': 'an infernal cape', 'Saradomin': 'a Saradomin cape', 'Zamorak': 'a Zamorak cape',
            'Guthix': 'a Guthix cape', 'Imbued Saradomin': 'an imbued Saradomin cape', 'Imbued Zamorak': 'an imbued Zamorak cape',
            'Imbued Guthix': 'an imbued Guthix cape', 'Accumulator': "Ava's accumulator", 'Assembler': "Ava's assembler",
            'Masori assembler': 'a Masori assembler', 'Ardougne': 'an Ardougne cloak', 'Mythical': 'a mythical cape',
            "Dizana's": "a blessed Dizana's quiver"}[label]


def preview(rows, files=None):
    try:
        import math
        import numpy as np
        from PIL import Image, ImageDraw
        import osrsmodel, render
    except ImportError:
        return
    models = {'master max cape': 'rs3-master-max-cape/equip.dat', 'master completionist cape': 'rs3-master-completionist-cape/male.dat'}
    capes = [r for r in rows if r['objType']['name'].endswith(('master max cape', 'master completionist cape'))]
    T = 220; cols = 5; sheet = Image.new('RGB', (T * cols, T * ((len(capes) + cols - 1) // cols)), (30, 30, 30))
    for i, r in enumerate(capes):
        m = osrsmodel.decode(open(os.path.join(ROOT, 'data', 'models', models[' '.join(r['objType']['name'].split()[-3:]) if 'max' in r['objType']['name'] else 'master completionist cape']), 'rb').read())
        table = dict(zip(SLOTS, r['objType']['recolorTo']))
        c = np.array([table.get(int(x), int(x)) for x in m['colours']])
        im = render.render([({'verts': m['verts'], 'faces': m['faces'], 'colours': c}, None)], math.pi, -0.1, size=T)
        ImageDraw.Draw(im).text((4, 4), r['objType']['name'].replace('master ', ''), fill=(255, 255, 255))
        sheet.paste(im, ((i % cols) * T, (i // cols) * T))
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '_preview', 'master-max-variants.png')
    os.makedirs(os.path.dirname(out), exist_ok=True); sheet.save(out); print('preview', out)


if __name__ == '__main__':
    main()
