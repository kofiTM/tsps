"""Port RS3 rings (build-950 cache) into custom-items.json.

    python3 port_rings.py <rs3 cache dir>           # dry run
    python3 port_rings.py <rs3 cache dir> --write   # writes models + custom-items.json

Rings have no worn model (neither game draws them on the player), so only the inventory/ground
model is ported. Only the rows in RINGS are replaced; every other custom item is left alone.
Same safety checks as port_armour.py: new model ids never collide with custom-items.json or
custom-models.json, and every packet stays under 64 KB.

Effects live in plugins (Ring of vigour: plugins/items/RingOfVigour.plugin.js).
"""
import json, os, sys, base64
from js5 import Cache
import convert, icon, osrsmodel, rs3obj
from port_items import ROOT, MODELS, ITEMS, slug, transport_size

MODEL_PACKET_LIMIT = 0xffff
GOLD_RING = 1635   # plain OSRS ring: ring slot, no effect of its own

def reqs(**levels):
    """23 skill requirements in Skill order (attack 0, defence 1, strength 2, ...)."""
    order = ['attack', 'defence', 'strength', 'hitpoints', 'ranged', 'prayer', 'magic']
    r = [0] * 23
    for k, v in levels.items(): r[order.index(k)] = v
    return r

# bonuses: stab, slash, crush, magic, ranged attack; 5 defences; melee str, ranged str, magic dmg %, prayer
RINGS = [
    dict(id=50336, rs3=19669, name='Ring of vigour', base=GOLD_RING,
         examine='A Daemonheim ring that makes special attacks cost less energy.',
         # RS3: no armour, 16.8 damage bonus to every style (berserker-ring level, but all styles).
         bonuses=[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 4, 2, 0],
         # RS3: 62 Attack and 62 Dungeoneering (no Dungeoneering here).
         requirements=reqs(attack=62)),
]


def main():
    cache = Cache(sys.argv[1]); write = '--write' in sys.argv
    src = open(ITEMS, encoding='utf-8').read(); items = json.loads(src)
    mine = {r['id'] for r in RINGS}
    others = [i for i in items if i['id'] not in mine]
    taken = {int(k) for i in others for k in (i.get('models') or {})}
    taken |= {int(k) for k in json.load(open(os.path.join(ROOT, 'data', 'definitions', 'custom-models.json')))}
    nxt = max([1100000] + [t for t in taken if t >= 1100000]) + 1
    rows, files = [], {}
    for r in RINGS:
        o = rs3obj.decode(cache.files(19, r['rs3'] >> 8)[r['rs3'] & 255])
        assert o['name'] == r['name'], 'RS3 item %d is %r' % (r['rs3'], o['name'])
        data, info = convert.convert(cache, o['model'], False, 600, recolor=o['recolor'], retexture=o['retexture'], tint=True)
        xan, yan, zan = o.get('xan2d', 0), o.get('yan2d', 0), o.get('zan2d', 0)
        zoom, ox, oy = icon.fit(osrsmodel.decode(data), xan, yan, zan)
        while nxt in taken: nxt += 1
        gid = nxt; taken.add(gid); nxt += 1
        folder = slug(r['name'])
        files[os.path.join(folder, 'drop.dat')] = data
        pkt = len(json.dumps({'key': 'customModels', 'rows': [{'id': gid, 'data': base64.b64encode(data).decode()}]}))
        assert pkt < MODEL_PACKET_LIMIT, '%s model packet %d bytes' % (r['name'], pkt)
        print(r['id'], r['name'].ljust(24), 'rs3 model', o['model'], 'tris', info['tris'], 'model', gid, 'zoom', zoom)
        rows.append({
            'id': r['id'], 'baseItemId': r['base'],
            'objType': {
                'name': r['name'], 'examine': r['examine'],
                'inventoryActions': ['Wear', None, None, None, 'Drop'], 'isTradable': True,
                'model': gid, 'maleModel': -1, 'femaleModel': -1,
                'maleModel1': -1, 'femaleModel1': -1, 'maleModel2': -1, 'femaleModel2': -1,
                'recolorFrom': [], 'recolorTo': [], 'retextureFrom': [], 'retextureTo': [],
                'zoom2d': zoom, 'xan2d': xan, 'yan2d': yan, 'zan2d': zan, 'offsetX2d': ox, 'offsetY2d': oy,
            },
            'itemDef': {'tradeable': True, 'dropable': True, 'equipmentType': 'RING',
                        'bonuses': r['bonuses'], 'requirements': r['requirements']},
            'models': {str(gid): folder + '/drop.dat'},
        })
    out = sorted(others + rows, key=lambda x: x['id'])
    size = transport_size(out)
    print('rows', len(out), 'customItems packet', size, 'bytes (limit 65535)')
    if size > 0xffff: sys.exit('definition packet too large - not writing')
    if not write: return
    for rel, d in files.items():
        os.makedirs(os.path.dirname(os.path.join(MODELS, rel)), exist_ok=True)
        open(os.path.join(MODELS, rel), 'wb').write(d)
    open(ITEMS, 'w', encoding='utf-8').write(json.dumps(out, indent=2, ensure_ascii=False) + ('\n' if src.endswith('\n') else ''))
    print('wrote', ITEMS)


if __name__ == '__main__':
    main()
