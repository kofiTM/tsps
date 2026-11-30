"""RS3 (build 950) particles: model emitters, emitter configs (index 27 group 0), effectors
(index 27 group 1) and their textures.

Model emitters (rs3model.decode: m.counts[2] records in m.tail, 50 bytes each, after any
m.counts[1] 39-byte records of extra section 1):
    u16le config, then 3 corners of the emitter triangle: 3 x f32le position (RS3 units, +Y up),
    u16le legacy label, u16le NXT bone.

Emitter configs (opcode stream, 0 ends it; checked against all 4,519 configs). Names follow the
2011-era client's ParticleEmitterConfig; fields marked ? are read but their effect is a guess:
    1  angles   4 x u16  minH, maxH, minV, maxV (2048 = a full turn)
    2  ?        u8
    3  speed    2 x i32  min, max (16.16 fixed point, RS3 units per client cycle)
    4  ?        u8, s8
    5  size     u16      (min = max)
    6  colour   2 x i32  min, max ARGB at birth
    7  life     2 x u16  min, max (client cycles, 20 ms)
    8  rate     2 x u16  min, max (particles a second)
    9  local effectors   u8 n, n x u16
    10 global effectors  u8 n, n x u16
    12, 13 ? s8   14 ? u16   15 material u16 (its diffuse texture is the sprite)
    16 ? u8, u16, u16, u8    17 ? u16
    18 colourEnd i32 ARGB at death   19 ? u8   20 colourChangePct u8   21 alphaChangePct u8
    22 speedEnd i32   23 speedChangePct u8   24 ? flag   25 effectors u8 n, n x u16   26 ? flag
    27 sizeEnd u16    28 sizeChangePct u8
    29 ? range: u8 isRange, then s16 (or s16 min, s16 max)
    30 ? flag   31 size 2 x u16 min, max   32, 33, 34, 36 ? flags
    35 ? range: u8 isRange, then s16 (or s16 min, s16 max, u8)
Effectors (all 57 checked): 1 u16 ?, 3 vector 3 x i32, 4 u8 mode + i32 strength, 2/6/8/9/10 flags.
"""
import base64, io, struct
from PIL import Image
import convert

# Extra section 1 (header byte 5; female completionist capes): 39-byte records before the emitters.
SECTION1_SIZE = 39

FIXED = {2: 1, 4: 2, 5: 2, 12: 1, 13: 1, 14: 2, 15: 2, 16: 6, 17: 2, 19: 1, 20: 1, 21: 1,
         23: 1, 27: 2, 28: 1}


def emitters(m):
    """The model's emitter triangles: [{'config', 'corners': [(x, y, z, label, bone) x 3]}]."""
    if m.counts[0]:
        raise ValueError('model has %d records in extra section 0 (unknown size)' % m.counts[0])
    base = m.counts[1] * SECTION1_SIZE            # section 1 (39-byte records) comes first
    out = []
    for k in range(m.counts[2]):
        b = m.tail[base + k * 50:base + (k + 1) * 50]
        if len(b) < 50:
            raise ValueError('emitter %d truncated' % k)
        corners = []
        for c in range(3):
            x, y, z, label, bone = struct.unpack_from('<fffHH', b, 2 + c * 16)
            corners.append((x, y, z, label, bone))
        out.append({'config': struct.unpack_from('<H', b, 0)[0], 'corners': corners})
    if len(m.tail) < base + m.counts[2] * 50:
        raise ValueError('emitter data truncated')
    return out


def decode_emitter(d):
    o = {'unknown': {}}
    p = 0
    def u16():
        nonlocal p; v = struct.unpack_from('>H', d, p)[0]; p += 2; return v
    def s16():
        nonlocal p; v = struct.unpack_from('>h', d, p)[0]; p += 2; return v
    def i32():
        nonlocal p; v = struct.unpack_from('>i', d, p)[0]; p += 4; return v
    def u8():
        nonlocal p; v = d[p]; p += 1; return v
    def ids():
        return [u16() for _ in range(u8())]
    while True:
        op = u8()
        if op == 0: break
        if op == 1: o['angles'] = [u16(), u16(), u16(), u16()]
        elif op == 3: o['speed'] = [i32(), i32()]
        elif op == 5: s = u16(); o['size'] = [s, s]
        elif op == 6: o['colour'] = [i32() & 0xffffffff, i32() & 0xffffffff]
        elif op == 7: o['life'] = [u16(), u16()]
        elif op == 8: o['rate'] = [u16(), u16()]
        elif op == 9: o['localEffectors'] = ids()
        elif op == 10: o['globalEffectors'] = ids()
        elif op == 15: o['material'] = u16()
        elif op == 18: o['colourEnd'] = i32() & 0xffffffff
        elif op == 20: o['colourChangePct'] = u8()
        elif op == 21: o['alphaChangePct'] = u8()
        elif op == 22: o['speedEnd'] = i32()
        elif op == 23: o['speedChangePct'] = u8()
        elif op == 25: o['effectors'] = ids()
        elif op == 27: o['sizeEnd'] = u16()
        elif op == 28: o['sizeChangePct'] = u8()
        elif op == 31: o['size'] = [u16(), u16()]
        elif op in (29, 35):
            rng = u8()
            v = [s16(), s16()] + ([u8()] if op == 35 else []) if rng == 1 else [s16()]
            o['unknown'][str(op)] = v
        elif op in (24, 26, 30, 32, 33, 34, 36):
            o['unknown'][str(op)] = True
        elif op in FIXED:
            v = d[p:p + FIXED[op]]; p += FIXED[op]
            o['unknown'][str(op)] = v.hex()
        else:
            raise ValueError('unknown emitter opcode %d at %d' % (op, p - 1))
    if p != len(d):
        raise ValueError('emitter config has %d trailing bytes' % (len(d) - p))
    return o


def decode_effector(d):
    o = {'flags': []}
    p = 0
    while True:
        op = d[p]; p += 1
        if op == 0: break
        if op == 1: o['unk1'] = struct.unpack_from('>H', d, p)[0]; p += 2
        elif op == 3: o['vector'] = list(struct.unpack_from('>iii', d, p)); p += 12
        elif op == 4: o['mode'] = d[p]; o['strength'] = struct.unpack_from('>i', d, p + 1)[0]; p += 5
        elif op in (2, 5, 6, 7, 8, 9, 10, 11, 12): o['flags'].append(op)
        else: raise ValueError('unknown effector opcode %d' % op)
    if p != len(d):
        raise ValueError('effector has %d trailing bytes' % (len(d) - p))
    return o


def texture_png(cache, material, max_size=64):
    """The material's diffuse texture as a base64 RGBA PNG (at most max_size square), or None."""
    img = convert.material_diffuse(cache, material)
    if img is None:
        return None, None
    im = Image.fromarray((img * 255 + 0.5).astype('uint8'), 'RGBA')
    if im.width > max_size or im.height > max_size:
        im = im.resize((max_size, max_size), Image.LANCZOS)
    buf = io.BytesIO(); im.save(buf, 'PNG', optimize=True)
    mats = cache._mats
    raw = mats[material]; off = 8 if raw[0] == 1 else 9
    return (raw[off] << 8) | raw[off + 1], base64.b64encode(buf.getvalue()).decode()


def check_all(cache):
    """Decodes every emitter config and effector; raises on the first that doesn't parse."""
    for i, d in cache.files(27, 0).items():
        try: decode_emitter(d)
        except Exception as e: raise ValueError('emitter config %d: %s' % (i, e))
    for i, d in cache.files(27, 1).items():
        try: decode_effector(d)
        except Exception as e: raise ValueError('effector %d: %s' % (i, e))
