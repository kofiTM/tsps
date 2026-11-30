"""Port the RS3 Max cape / Master max cape and their hoods, keeping RS3's four customisable colours.

    python3 port_max_capes.py <rs3 950 cache dir>            # dry run + previews in _preview/max-capes/
    python3 port_max_capes.py <rs3 950 cache dir> --write    # writes models + custom-items.json rows

RS3 lets players pick the four cape colours (vertex colours 65214, 65200, 65186, 62995, identity
recolours in the item def). convert(..., keep=SLOTS) keeps those four exact HSL values on the faces
that use them, and each row gets recolorFrom = recolorTo = SLOTS, so the colours can be swapped
later (per item, or per player through the appearance colour overrides the client already renders).
Only these rows are replaced; re-runs reuse their model ids.
"""
import json, os, sys
from js5 import Cache
import convert, icon, osrsmodel
from port_items import ROOT, MODELS, ITEMS, rs3_def, slug, cape_labels, transport_size

SLOTS = [65214, 65200, 65186, 62995]
OSRS_MAX_CAPE, OSRS_MAX_HOOD = 13280, 13281
# The Master max cape needs 99 in every skill (RS3: 120); its particles come from port_capes.py.
NEEDS_99S = {50339}

# id, RS3 item, name, OSRS base (stats, slot, hidden body parts), worn triangle budget, examine
ITEMS_TO_PORT = [
    (50337, 20767, 'Max cape (RS3)', OSRS_MAX_CAPE, 1000, ['Wear', None, None, None, 'Drop'],
     'A cape worn by those who have achieved the highest level in every skill.'),
    (50338, 20768, 'Max hood (RS3)', OSRS_MAX_HOOD, 600, ['Wear', None, None, None, 'Drop'],
     'A hood worn by those who have achieved the highest level in every skill.'),
    (50339, 53863, 'Master max cape', OSRS_MAX_CAPE, 1000, ['Wear', None, None, None, 'Drop'],
     'A cape worn by those who have mastered every skill to level 120.'),
    (50340, 53864, 'Master max hood', OSRS_MAX_HOOD, 600, ['Wear', None, None, None, 'Drop'],
     'A hood worn by those who have mastered every skill to level 120.'),
]


def main():
    cache = Cache(sys.argv[1])
    write = '--write' in sys.argv
    src = open(ITEMS, encoding='utf-8').read()
    items = json.loads(src)
    by_id = {i['id']: i for i in items}
    reserved = {int(k) for k in json.load(open(os.path.join(ROOT, 'data', 'definitions', 'custom-models.json')))}
    mine = {iid for iid, *_ in ITEMS_TO_PORT}
    used_other = {int(k) for i in items if i['id'] not in mine for k in (i.get('models') or {})}
    nxt = [max([1100000] + [u for u in used_other | reserved if 1100000 <= u < 1200000]) + 1]
    files, previews = {}, []

    def ids_for(iid):
        ex = by_id.get(iid)
        if ex and len(ex.get('models') or {}) == 2:
            got = sorted(int(k) for k in ex['models'])
            if not (set(got) & (used_other | reserved)):
                return got
        out = []
        while len(out) < 2:
            if nxt[0] not in used_other | reserved: out.append(nxt[0])
            nxt[0] += 1
        return out

    for iid, rs3id, name, base, budget, actions, examine in ITEMS_TO_PORT:
        o = rs3_def(cache, rs3id)
        folder = 'rs3-' + slug(name.replace('(RS3)', ''))
        kw = dict(recolor=o['recolor'], retexture=o['retexture'], tint=True, keep=SLOTS)
        gdata, ginfo = convert.convert(cache, o['model'], False, 1000, **kw)
        worn = {}
        for sex in ('male', 'female'):
            if o[sex] in worn: continue
            d, info = convert.convert(cache, o[sex], True, budget, **kw)
            worn[o[sex]] = (cape_labels(d, base), info)
        wm = worn[o['male']][0]; wf = worn[o['female']][0]
        for label, d in (('drop', gdata), ('male', wm), ('female', wf)):
            m = osrsmodel.decode(d)
            n = sum(1 for c in m['colours'] if int(c) in SLOTS)
            print('%d %-18s %-6s tris %4d  slot faces %4d' % (iid, name, label, len(m['faces']), n))
        xan, yan, zan = o.get('xan2d', 0), o.get('yan2d', 0), o.get('zan2d', 0)
        zoom, ox, oy = icon.fit(osrsmodel.decode(gdata), xan, yan, zan)
        same = wm == wf
        n_models = 2 if same else 3
        ids = ids_for(iid) if same else None
        if ids is None:   # separate female model: three ids
            ids = []
            while len(ids) < 3:
                if nxt[0] not in used_other | reserved: ids.append(nxt[0])
                nxt[0] += 1
        gid, mid = ids[0], ids[1]; fid = mid if same else ids[2]
        used_other.update(ids)
        models = {str(gid): folder + '/drop.dat', str(mid): folder + '/equip.dat'}
        files[folder + '/drop.dat'] = gdata; files[folder + '/equip.dat'] = wm
        if not same:
            models[str(fid)] = folder + '/equip_f.dat'; files[folder + '/equip_f.dat'] = wf
        row = {
            'id': iid, 'baseItemId': base, 'aliasBase': True,
            'objType': {
                'name': name, 'examine': examine, 'inventoryActions': actions, 'isTradable': True,
                'model': gid, 'maleModel': mid, 'femaleModel': fid,
                'maleModel1': -1, 'femaleModel1': -1, 'maleModel2': -1, 'femaleModel2': -1,
                'recolorFrom': list(SLOTS), 'recolorTo': list(SLOTS), 'retextureFrom': [], 'retextureTo': [],
                'zoom2d': zoom, 'xan2d': xan, 'yan2d': yan, 'zan2d': zan, 'offsetX2d': ox, 'offsetY2d': oy,
            },
            'itemDef': {'tradeable': True, 'dropable': True,
                        **({'requirements': [99] * 23} if iid in NEEDS_99S else {})},
            'models': models,
        }
        if iid in by_id: by_id[iid].clear(); by_id[iid].update(row)
        else: items.append(row); by_id[iid] = row
        print('   models', models)

    # safety: no model id shared with another item or with custom-models.json
    seen = {}
    for r in items:
        for k in (r.get('models') or {}):
            if k in seen and seen[k] != r['id']:
                sys.exit('duplicate model id %s (items %s, %s) - not writing' % (k, seen[k], r['id']))
            seen[k] = r['id']
    clash = reserved & {int(k) for iid in mine for k in by_id[iid]['models']}
    if clash: sys.exit('model ids clash with custom-models.json: %s - not writing' % sorted(clash))
    for rel, d in files.items():
        if len(d) > 60000: sys.exit('%s is %d bytes - over the model packet budget' % (rel, len(d)))
    items.sort(key=lambda r: r['id'])
    size = transport_size(items)
    print('rows', len(items), 'customItems packet', size, 'bytes (limit 65535)')
    if size > 0xffff: sys.exit('definition packet too large - not writing')

    out = os.path.join(os.path.dirname(__file__), '_preview', 'max-capes')
    os.makedirs(out, exist_ok=True)
    for rel, d in files.items():
        p = os.path.join(out, rel.replace('/', '__'))
        open(p, 'wb').write(d)
    if not write:
        print('dry run - previews in', out); return
    for rel, d in files.items():
        os.makedirs(os.path.dirname(os.path.join(MODELS, rel)), exist_ok=True)
        open(os.path.join(MODELS, rel), 'wb').write(d)
    open(ITEMS, 'w', encoding='utf-8').write(
        json.dumps(items, indent=2, ensure_ascii=False) + ('\n' if src.endswith('\n') else ''))
    print('wrote', ITEMS)


if __name__ == '__main__':
    main()
