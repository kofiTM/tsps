"""Contact sheet of Nex: Angel of Death's poses (temporary, for picking the Lockdown hold frame)."""
import os, sys, math
import numpy as np
from PIL import Image, ImageDraw
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import osrsanim as A, aod_armour, render as R

root, c = aod_armour.cache()
anims = aod_armour.Anims(c)
built = A.decode_v3(open(os.path.join(root, 'data', 'models', 'aod', '%d.dat' % aod_armour.MODEL_ID), 'rb').read())
G = A.label_groups(built['vskins'])
out = sys.argv[1]
for sid in map(int, sys.argv[2:]):
    s = anims.seq(sid); n = len(s['frames'])
    cols = 7; rows = math.ceil(n / cols); size = 200
    sheet = Image.new('RGB', (cols * size, rows * size), (40, 40, 40)); d = ImageDraw.Draw(sheet)
    rest = built['verts'].astype(float); centre = (rest.min(0) + rest.max(0)) / 2
    for i, fid in enumerate(s['frames']):
        V = A.animate_fractional(built['verts'], G, anims.frame(fid))
        m = dict(built); m['verts'] = V
        img = R.render([(m, None)], math.radians(200), math.radians(-10), size=size, scale=size * 0.45 / 260, centre=centre)
        if not isinstance(img, Image.Image): img = Image.fromarray((np.clip(img, 0, 1) * 255).astype('uint8'))
        sheet.paste(img, ((i % cols) * size, (i // cols) * size))
        d.text(((i % cols) * size + 4, (i // cols) * size + 4), '%d f%d' % (sid, i), fill=(255, 255, 0))
    sheet.save(os.path.join(out, 'pose-%d.png' % sid)); print('saved', sid, n)
