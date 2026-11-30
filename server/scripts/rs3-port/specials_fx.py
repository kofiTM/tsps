"""RS3 ground visuals for the custom specials, static for now (kofi 12 Nov: "standing still is fine").

    python3 specials_fx.py "<950 cache>" --write

Black hole (Zaros godsword): RS3 spotanim 6285 (Xenthium's ZarosGodswordSpecialAttack: open 6285, close 6286),
  model 113076, a flat disc 3 tiles wide, scaled to the 5x5 zone (kofi 04:44).
Sunshine (Wand of the praesul): a gold ring on the floor (kofi 04:43) - the black hole disc repainted. RS3s own Sunshine is ability
  param 2920 cast spotanim 3564; its sun is spotanim 3566, model 78972 (a golden orb with rays), set on the floor.
Both use base spotanim 2049 (5.4-tick animation). Every vertex gets label 200, which no OSRS frame base moves, so the base spotanim's animation only
sets how long it shows. Animating them with RS3's own frames (seqs 29017/29018, 18443) is a later job.
"""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from js5 import Cache
import convert
import numpy as np
import osrsmodel

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
DEFS = os.path.join(ROOT, 'data', 'definitions')
OUT = 'rs3-specials'
STILL = 200
FX = [
    # spotanim id, base spotanim (placeholder it replaces), model id, rs3 model, centre (x, y), scales, file, name
    dict(id=60020, base=2049, model=1000460, rs3=113076, centre=None, scale=(213, 128),
         # untextured it is all black: dark purple centre, bright Zaros-purple rim (RS3 swirl texture 7272/7273)
         recolor=((19459, (50 << 10) | (7 << 7) | 14), (53501, (50 << 10) | (7 << 7) | 58)),
         file='blackhole.dat', name='Zaros godsword black hole (RS3 6285)'),
    # Sunshine (kofi 04:43: "just a yellow circle around me"): the same RS3 disc as the black hole, painted gold with a
    # see-through pale-yellow centre (faces nearer the middle than RING of the radius). Base 2049 as above.
    dict(id=60021, base=2049, model=1000461, rs3=113076, centre=None, scale=(213, 128),
         paint=dict(ring=0.42, inner=(10, 6, 96), inner_alpha=150, outer=(9, 7, 66)),
         file='sunshine-ring.dat', name='Sunshine ring (RS3 6285 disc, gold)'),
]


def paint(data, ring, inner, inner_alpha, outer):
    """Recolour a flat disc by distance from its centre: inner faces (hue, sat, lum) see-through, outer solid."""
    m = osrsmodel.decode(data)
    v, f = np.asarray(m['verts'], dtype=np.float64), np.asarray(m['faces'])
    radius = np.hypot(v[:, 0], v[:, 2]).max()
    c = v[f].mean(1)
    is_inner = np.hypot(c[:, 0], c[:, 2]) < ring * radius
    hsl = lambda h, s_, l: (h << 10) | (s_ << 7) | l
    cols = np.where(is_inner, hsl(*inner), hsl(*outer))
    alphas = np.where(is_inner, inner_alpha, 0)
    return osrsmodel.encode(m['verts'], m['faces'], cols, alphas=alphas, vskins=m['vskins'])


def main():
    cache, write = Cache(sys.argv[1]), '--write' in sys.argv
    models = json.load(open(os.path.join(DEFS, 'custom-models.json')))
    spots = json.load(open(os.path.join(DEFS, 'custom-spotanims.json')))
    items = open(os.path.join(DEFS, 'custom-items.json')).read()
    os.makedirs(os.path.join(ROOT, 'data', 'models', OUT), exist_ok=True)
    for fx in FX:
        if str(fx['model']) in models and not models[str(fx['model'])].startswith(OUT + '/'):
            raise SystemExit('model id %d already used' % fx['model'])
        if '"model": %d' % fx['model'] in items or ': %d,' % fx['model'] in items:
            raise SystemExit('model id %d used by custom-items.json' % fx['model'])
        data, info = convert.convert(cache, fx['rs3'], equip=True, label=STILL, centre_xy=fx['centre'],
                                     recolor=fx.get('recolor', ()), tint=True)
        if fx.get('paint'):
            data = paint(data, **fx['paint'])
        print(fx['name'], len(data), 'bytes', info['tris'], 'tris', info['min'], info['max'])
        if not write:
            continue
        open(os.path.join(ROOT, 'data', 'models', OUT, fx['file']), 'wb').write(data)
        models[str(fx['model'])] = '%s/%s' % (OUT, fx['file'])
        row = {'id': fx['id'], 'baseId': fx['base'], 'modelId': fx['model'], 'name': fx['name']}
        if fx['scale']:
            row['widthScale'], row['heightScale'] = fx['scale']
        spots = [s for s in spots if s['id'] != fx['id']] + [row]
    if write:
        json.dump(models, open(os.path.join(DEFS, 'custom-models.json'), 'w'), indent=2)
        json.dump(sorted(spots, key=lambda s: s['id']), open(os.path.join(DEFS, 'custom-spotanims.json'), 'w'), indent=4)
        print('written')


if __name__ == '__main__':
    main()
