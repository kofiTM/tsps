"""Port RS3 master skill capes (120 capes) and completionist capes, with their particles.

    python3 port_capes.py <rs3 950 cache dir>           # dry run + previews in _preview/capes/
    python3 port_capes.py <rs3 950 cache dir> --write   # writes models, custom-items.json rows
                                                        # and data/definitions/custom-particles.json

Each cape plays as an OSRS cape (`base`: stats, slot, perks through aliasBase) and needs level 99
instead of RS3's 120: its own skill for a master cape, every skill for the completionist capes.
Worn models: every RS3 worn model with a visible mesh (master capes: cape + skill emblem) becomes
maleModel / maleModel1, its vertices taking the bones of the OSRS cape (port_items.cape_labels).

Particles (rs3particles.py): every emitter triangle on the item's worn models (master capes keep
theirs on a hidden third model, 95605) is moved into OSRS model space (RS3 / 4, Y flipped) and each
corner takes the bone of the nearest worn-cape vertex, so the client can pose it with the cape.
custom-particles.json carries those emitters per item and sex, plus the emitter configs, effectors
and sprite textures they use; the server sends it at login as the "customParticles" dataset.
The Master max cape (50339, port_max_capes.py) gets its particles from here too.
Only the rows in CAPES are replaced; re-runs reuse their model ids.
"""
import json, os, sys
import numpy as np
from js5 import Cache
import convert, icon, osrsmodel, rs3model, rs3obj, rs3particles
from port_items import ROOT, MODELS, ITEMS, slug, cape_labels, transport_size

PARTICLES = os.path.join(ROOT, 'data', 'definitions', 'custom-particles.json')
SLOTS = [65214, 65200, 65186, 62995]          # RS3's four customisable cape colours (port_max_capes.py)
OSRS_MAX_CAPE = 13280
ACTIONS = ['Wear', None, None, None, 'Drop']
WORN_TRIS = 1400

# OSRS skill order (Skill.ts / the 23 equipment requirement slots).
SKILL_INDEX = {'Attack': 0, 'Defence': 1, 'Strength': 2, 'Hitpoints': 3, 'Ranged': 4, 'Prayer': 5,
               'Magic': 6, 'Cooking': 7, 'Woodcutting': 8, 'Fletching': 9, 'Fishing': 10,
               'Firemaking': 11, 'Crafting': 12, 'Smithing': 13, 'Mining': 14, 'Herblore': 15,
               'Agility': 16, 'Thieving': 17, 'Slayer': 18, 'Farming': 19, 'Runecrafting': 20,
               'Hunter': 21, 'Construction': 22}

# RS3 master cape item, OSRS skill, OSRS skillcape (t) it plays as. Constitution is Hitpoints here;
# RS3-only skills (Summoning, Dungeoneering, Divination, Invention, Archaeology, Necromancy) have
# no OSRS skill to need 99 in and are left out.
MASTER = [
    (31268, 'Attack', 9748), (31269, 'Strength', 9751), (31270, 'Defence', 9754),
    (31271, 'Ranged', 9757), (31272, 'Prayer', 9760), (31273, 'Magic', 9763),
    (31274, 'Runecrafting', 9766), (31275, 'Construction', 9790), (31276, 'Hitpoints', 9769),
    (31277, 'Agility', 9772), (31278, 'Herblore', 9775), (31279, 'Thieving', 9778),
    (31280, 'Crafting', 9781), (31281, 'Fletching', 9784), (31282, 'Slayer', 9787),
    (31283, 'Hunter', 9949), (31285, 'Mining', 9793), (31286, 'Smithing', 9796),
    (31287, 'Fishing', 9799), (31288, 'Cooking', 9802), (31289, 'Firemaking', 9805),
    (31290, 'Woodcutting', 9808), (31291, 'Farming', 9811),
]
ALL_99 = [99] * 23


def one_99(skill):
    r = [0] * 23; r[SKILL_INDEX[skill]] = 99; return r


CAPES = []
for n, (rs3, skill, base) in enumerate(MASTER):
    CAPES.append(dict(id=50341 + n, rs3=rs3, name='%s master cape' % skill, base=base,
                      requirements=one_99(skill),
                      examine='The cape worn by true masters of %s.' % skill))
CAPES += [
    dict(id=50364, rs3=20769, name='Completionist cape', base=OSRS_MAX_CAPE, requirements=ALL_99, keep=SLOTS,
         examine='A cape worn by those who have done it all.'),
    dict(id=50365, rs3=20771, name='Completionist cape (t)', base=OSRS_MAX_CAPE, requirements=ALL_99, keep=SLOTS,
         examine='A trimmed cape worn by those who have done it all, and then some.'),
    dict(id=50366, rs3=53857, name='Master completionist cape', base=OSRS_MAX_CAPE, requirements=ALL_99, keep=SLOTS,
         examine='A cape worn by those who have mastered everything there is.'),
    dict(id=50367, rs3=53860, name='Master completionist cape (t)', base=OSRS_MAX_CAPE, requirements=ALL_99, keep=SLOTS,
         examine='A trimmed cape worn by those who have mastered everything there is, and then some.'),
]
# Particles only: an item ported by another script (worn models already in custom-items.json).
PARTICLES_ONLY = [dict(id=50339, rs3=53863, name='Master max cape', base=OSRS_MAX_CAPE)]


def has_visible(m):
    """A mesh that draws: not flagged hidden and not fully transparent (RS3 emitter carriers such as
    95605 are a 3-triangle mesh with alpha 0 on every vertex)."""
    return any(len(x['tris']) and not x['hidden'] and int(m.alpha[x['tris']].max()) > 0 for x in m.meshes)


def decal_texture(cache, mesh, retexture):
    """The mesh's texture if it is a transparent decal (the master capes' skill emblem), else None."""
    img = convert.material_diffuse(cache, dict(retexture).get(mesh['material'], mesh['material']))
    return img if img is not None and float(img[..., 3].min()) <= 0.5 else None


def decal_geometry(m, mesh, img, cell=2.0):
    """A textured RS3 decal as OSRS geometry: a grid over its UV square, about `cell` OSRS units a
    cell, each cell coloured from the texture under it and dropped where the texture is transparent,
    so the icon keeps its shape and detail. Returns (verts, faces, colours) or None."""
    tris = mesh['tris']
    pos = m.pos.astype(np.float64) / 4.0; pos[:, 1] = -pos[:, 1]
    uv = m.uv.astype(np.float64)
    lo = np.clip(uv[tris].reshape(-1, 2).min(0), 0, 1); hi = np.clip(uv[tris].reshape(-1, 2).max(0), 0, 1)
    ext = pos[tris].reshape(-1, 3).max(0) - pos[tris].reshape(-1, 3).min(0)
    n = int(np.clip(round(max(ext[0], ext[1], ext[2]) / cell), 8, 24))
    tu, tp = uv[tris], pos[tris]                                  # (T,3,2), (T,3,3)

    def place(q):
        """Position of UV point q: barycentric in the triangle it lies most inside (extrapolated)."""
        a, b, c = tu[:, 0], tu[:, 1], tu[:, 2]
        d = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (b[:, 1] - a[:, 1])
        d = np.where(np.abs(d) < 1e-12, 1e-12, d)
        w1 = ((q[0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (q[1] - a[:, 1])) / d
        w2 = ((b[:, 0] - a[:, 0]) * (q[1] - a[:, 1]) - (q[0] - a[:, 0]) * (b[:, 1] - a[:, 1])) / d
        w0 = 1 - w1 - w2
        k = int(np.minimum(np.minimum(w0, w1), w2).argmax())
        return w0[k] * tp[k, 0] + w1[k] * tp[k, 1] + w2[k] * tp[k, 2]

    us = np.linspace(lo[0], hi[0], n + 1); vs = np.linspace(lo[1], hi[1], n + 1)
    grid = np.array([[place((u, v)) for u in us] for v in vs])     # (n+1, n+1, 3)
    t0 = tp[0]; normal = np.cross(t0[2] - t0[0], t0[1] - t0[0])  # facing (convert swaps winding)
    verts, faces, cols, index = [], [], [], {}

    def vid(j, i):
        if (j, i) not in index:
            index[(j, i)] = len(verts); verts.append(np.round(grid[j, i]).astype(np.int64))
        return index[(j, i)]
    for j in range(n):
        for i in range(n):
            su = np.linspace(us[i], us[i + 1], 4)[1:3]; sv = np.linspace(vs[j], vs[j + 1], 4)[1:3]
            rgba = convert.sample(img, np.array([[u, v] for v in sv for u in su]))
            if float(rgba[:, 3].mean()) < 0.5:
                continue
            col = convert.rgb_to_hsl16(rgba[:, :3].mean(0))
            a, b, c, d = vid(j, i), vid(j, i + 1), vid(j + 1, i + 1), vid(j + 1, i)
            for f in ((a, b, c), (a, c, d)):
                q = [np.asarray(verts[x], float) for x in f]
                if float(np.cross(q[1] - q[0], q[2] - q[0]) @ normal) < 0: f = (f[0], f[2], f[1])
                faces.append(f); cols.append(col)
    return (np.array(verts), np.array(faces), np.array(cols)) if faces else None


def convert_with_decals(cache, model_id, equip, max_tris, retexture, **kw):
    """convert.convert, with any transparent decal mesh (skill emblem) rebuilt by decal_geometry and
    merged in. Labels are left to cape_labels, so worn models are returned unlabelled-safe."""
    m = rs3model.decode(cache.group(47, model_id))
    decals = []
    for k, mesh in enumerate(m.meshes):
        if not len(mesh['tris']) or mesh['hidden']: continue
        img = decal_texture(cache, mesh, retexture)
        if img is not None:
            g = decal_geometry(m, mesh, img)
            if g is not None: decals.append((k, g))
    visible = [k for k, x in enumerate(m.meshes) if len(x['tris']) and not x['hidden']]
    rest = [k for k in visible if k not in {k for k, _ in decals}]
    parts = []
    if rest:
        d, _ = convert.convert(cache, model_id, equip, max_tris, retexture=retexture,
                               skip_meshes=[k for k, _ in decals], **kw)
        dm = osrsmodel.decode(d); parts.append((dm['verts'], dm['faces'], dm['colours']))
    parts += [g for _, g in decals]
    if not parts:
        return None
    verts, faces, cols, off = [], [], [], 0
    for v, f, c in parts:
        verts.append(np.asarray(v)); faces.append(np.asarray(f) + off); cols.append(np.asarray(c)); off += len(v)
    return osrsmodel.encode(np.concatenate(verts), np.concatenate(faces), np.concatenate(cols))


def worn_parts(cache, o, sex):
    """RS3 worn model ids for one sex, in item order (model, model1, model2)."""
    keys = ('male', 'male1', 'male2') if sex == 'male' else ('female', 'female1', 'female2')
    return [o[k] for k in keys if o[k] != -1]


def emitters_for(cache, model_ids, cape_dat):
    """Every emitter on these RS3 models, in OSRS model space, each corner labelled from the cape."""
    cm = osrsmodel.decode(cape_dat)
    cv = np.asarray(cm['verts'], float); cl = np.asarray(cm['vskins'])
    out = []
    for mid in model_ids:
        m = rs3model.decode(cache.group(47, mid))
        for e in rs3particles.emitters(m):
            corners = []
            for x, y, z, _label, _bone in e['corners']:
                p = np.array([x / 4.0, -y / 4.0, z / 4.0])
                near = int(((cv - p) ** 2).sum(1).argmin())
                corners.append([round(float(p[0]), 2), round(float(p[1]), 2), round(float(p[2]), 2), int(cl[near])])
            out.append({'config': e['config'], 'corners': corners})
    return out


def main():
    cache = Cache(sys.argv[1]); write = '--write' in sys.argv
    src = open(ITEMS, encoding='utf-8').read(); items = json.loads(src)
    by_id = {i['id']: i for i in items}
    mine = {c['id'] for c in CAPES}
    reserved = {int(k) for k in json.load(open(os.path.join(ROOT, 'data', 'definitions', 'custom-models.json')))}
    used_other = {int(k) for i in items if i['id'] not in mine for k in (i.get('models') or {})}
    taken = used_other | reserved
    nxt = [max([1200000] + [u for u in taken if u >= 1200000]) + 1]

    def new_id():
        while nxt[0] in taken: nxt[0] += 1
        taken.add(nxt[0]); nxt[0] += 1; return nxt[0] - 1

    files, rows, particle_items, configs = {}, [], {}, set()
    for c in CAPES + PARTICLES_ONLY:
        o = rs3obj.decode(cache.files(19, c['rs3'] >> 8)[c['rs3'] & 255])
        assert o['name'].lower().endswith(c['name'].split(' ', 1)[-1].lower()) or c['rs3'] in (31276,), \
            'RS3 item %d is %r' % (c['rs3'], o['name'])
        kw = dict(recolor=o['recolor'], retexture=o['retexture'], tint=True, keep=c.get('keep', ()))
        kw2 = {k: v for k, v in kw.items() if k != 'retexture'}
        folder = 'rs3-' + slug(c['name'])
        sexes = {}
        for sex in ('male', 'female'):
            parts = worn_parts(cache, o, sex)
            visible = [p for p in parts if has_visible(rs3model.decode(cache.group(47, p)))]
            dats = []
            for p in visible:
                d = convert_with_decals(cache, p, True, WORN_TRIS, o['retexture'], **kw2)
                dats.append(cape_labels(d, c['base']))
            sexes[sex] = (parts, dats)
        mparts, mdats = sexes['male']; fparts, fdats = sexes['female']
        male_emit = emitters_for(cache, mparts, mdats[0])
        female_emit = male_emit if fparts == mparts else emitters_for(cache, fparts, fdats[0])
        configs.update(e['config'] for e in male_emit + female_emit)
        particle_items[str(c['id'])] = {'male': male_emit, 'female': female_emit if female_emit is not male_emit else 'male'}
        print('%d %-32s worn %s/%s emitters %d/%d configs %s' % (c['id'], c['name'], mparts, fparts,
              len(male_emit), len(female_emit), sorted({e['config'] for e in male_emit})))
        if c in PARTICLES_ONLY:
            ex = by_id.get(c['id'])
            if ex is None: sys.exit('item %d (%s) is not in custom-items.json' % (c['id'], c['name']))
            ex.setdefault('itemDef', {})['requirements'] = ALL_99   # as port_max_capes.py writes it
            continue
        gdata = convert_with_decals(cache, o['model'], False, 1000, o['retexture'], **kw2)
        ginfo = {'tris': len(osrsmodel.decode(gdata)['faces'])}
        xan, yan, zan = o.get('xan2d', 0), o.get('yan2d', 0), o.get('zan2d', 0)
        zoom, ox, oy = icon.fit(osrsmodel.decode(gdata), xan, yan, zan)
        models, obj = {}, {}
        gid = new_id(); models[str(gid)] = folder + '/drop.dat'; files[folder + '/drop.dat'] = gdata
        same = mdats == fdats
        for sex, dats in (('male', mdats), ('female', fdats)):
            ids = []
            for k, d in enumerate(dats[:3]):
                if sex == 'female' and same:
                    ids = obj_ids_male; break
                rel = '%s/%s%s.dat' % (folder, sex, k or '')
                mid = new_id(); models[str(mid)] = rel; files[rel] = d; ids.append(mid)
            if sex == 'male': obj_ids_male = ids
            for k in range(3):
                key = '%sModel%s' % (sex, k or '')
                obj[key] = ids[k] if k < len(ids) else -1
        print('   tris', ginfo['tris'], [len(osrsmodel.decode(d)['faces']) for d in mdats], 'models', models)
        rows.append({
            'id': c['id'], 'baseItemId': c['base'], 'aliasBase': True,
            'objType': {
                'name': c['name'], 'examine': c['examine'], 'inventoryActions': ACTIONS, 'isTradable': True,
                'model': gid, **obj,
                'recolorFrom': list(c.get('keep', [])), 'recolorTo': list(c.get('keep', [])),
                'retextureFrom': [], 'retextureTo': [],
                'zoom2d': zoom, 'xan2d': xan, 'yan2d': yan, 'zan2d': zan, 'offsetX2d': ox, 'offsetY2d': oy,
            },
            'itemDef': {'tradeable': True, 'dropable': True, 'requirements': c['requirements']},
            'models': models,
        })

    # particle definitions: configs, the effectors they use and their sprite textures
    pconfigs, peffectors, ptextures = {}, {}, {}
    ecfg = cache.files(27, 0); eff = cache.files(27, 1)
    for cid in sorted(configs):
        d = rs3particles.decode_emitter(ecfg[cid])
        tex, png = rs3particles.texture_png(cache, d['material'])
        if png is None: sys.exit('emitter config %d: material %d has no texture' % (cid, d['material']))
        d['texture'] = tex; ptextures[str(tex)] = png
        pconfigs[str(cid)] = d
        for ef in d.get('globalEffectors', []) + d.get('localEffectors', []) + d.get('effectors', []):
            peffectors[str(ef)] = rs3particles.decode_effector(eff[ef])
    particles = {'version': 1, 'configs': pconfigs, 'effectors': peffectors, 'textures': ptextures,
                 'items': particle_items}
    ptext = json.dumps(particles, separators=(',', ':'))
    print('particles: %d items, configs %s, effectors %s, textures %s, %d bytes' % (
        len(particle_items), sorted(map(int, pconfigs)), sorted(map(int, peffectors)), sorted(map(int, ptextures)), len(ptext)))

    others = [i for i in items if i['id'] not in mine]
    out = sorted(others + rows, key=lambda r: r['id'])
    seen = {}
    for r in out:
        for k in (r.get('models') or {}):
            if k in seen: sys.exit('duplicate model id %s (items %s, %s) - not writing' % (k, seen[k], r['id']))
            seen[k] = r['id']
            if int(k) in reserved: sys.exit('model id %s is in custom-models.json - not writing' % k)
    for rel, d in files.items():
        if len(d) > 60000: sys.exit('%s is %d bytes - over the model packet budget' % (rel, len(d)))
    size = transport_size(out)
    print('rows', len(out), 'customItems packet', size, 'bytes (limit 65535)')
    if size > 0xffff: sys.exit('definition packet too large - not writing')

    prev = os.path.join(os.path.dirname(os.path.abspath(__file__)), '_preview', 'capes')
    os.makedirs(prev, exist_ok=True)
    for rel, d in files.items():
        open(os.path.join(prev, rel.replace('/', '__')), 'wb').write(d)
    open(os.path.join(prev, 'custom-particles.json'), 'w').write(ptext)
    if not write:
        print('dry run - previews in', prev); return
    for rel, d in files.items():
        os.makedirs(os.path.dirname(os.path.join(MODELS, rel)), exist_ok=True)
        open(os.path.join(MODELS, rel), 'wb').write(d)
    open(PARTICLES, 'w').write(json.dumps(particles, indent=1) + '\n')
    open(ITEMS, 'w', encoding='utf-8').write(json.dumps(out, indent=2, ensure_ascii=False) + ('\n' if src.endswith('\n') else ''))
    print('wrote', ITEMS, 'and', PARTICLES)


if __name__ == '__main__':
    main()
