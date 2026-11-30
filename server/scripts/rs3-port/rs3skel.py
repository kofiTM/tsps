"""RS3 skeletal animation (build-950 cache) -> TSPS: skeleton, bone-weighted model, sampled animations.

RS3 bosses released from about 2021 (TzKal-Zuk, ...) have no classic vertex labels and no frame
animations: the model carries per-vertex bone weights (rs3model skin, up to 4 bones), the frame base
(index 1) ends with a bone tree, and each seq (index 20, opcode 0x19 = skeletal anim id, 0x1a = length
in 20 ms frames) points at a keyframe-curve file in index 56. OSRS uses the same system for its own
skeletal bosses, and the TSPS client already plays it (client/rs/model/skeletal), so the port keeps
real blended skinning: nothing stretches, unlike the one-label-per-vertex classic ports.

Formats (verified on TzKal-Zuk, base 5159):
  base    classic part as rs3anim (u16 count, types, flags, u16 masks, smart counts, smart labels), then
          u16 boneCount, u8 poseCount, per bone: s16 parent, per pose 16 x f32be local matrix
          (column-major, translation in 12..14, RS3 model units) + 3 x f32; then u16 n + n x u16, u8.
  anim    exactly the OSRS format (SkeletalSeq.ts): u8 version, u16 base, u32 end frame, u8 pose,
          u16 tracks; track: u8 transform type (1 = bone), signed smart bone, u8 curve (1-3 rotate
          x/y/z radians, 4-6 translate, 7-9 scale), u16 points, u8 type, u8 start/end interp, u8 bezier
          flag; point: s16 frame, f32 value, f32 x 4 in/out tangent (dx, dy).
  model   vertex skin bone ids index the bone list directly; the last weight is stored as 0 and
          means "the rest of 255".

Spaces: the client poses vertices as (x, -y, -z) of the OSRS model. convert.py's OSRS model is
(x/4, -y/4, z/4) of the RS3 one, so the client's bone space is RS3's scaled 1/4 and mirrored in z.
Rather than rewriting every matrix and curve, the port appends ONE root bone (ROOT) whose matrix is
diag(1/4, 1/4, -1/4) and re-parents RS3's root(s) under it; every animation gets constant curves for
it. All other bones, weights and curves stay exactly RS3's.

Animations are sent sampled ("TSK1", client/custom/seqs/CustomSkeletal.ts): every curve evaluated
offline with the client's own cubic, every STEP-th frame, quantised and delta-coded. That is 10-30x
smaller than the keyframe files (Zuk: 7 MB -> under 1 MB for 28 animations).
"""
import math, os, struct, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from js5 import Buf
import rs3model, osrsmodel

ROT_Q, TRANS_Q, SCALE_Q = 0.0005, 0.25, 0.001     # quantisation steps (radians, RS3 units, ratio)
FLOAT_MAX = 3.4028234663852886e38


# ---------------------------------------------------------------- skeleton
def load_base(cache, base_id):
    d = cache.group(1, base_id); b = Buf(d); n = b.u16()
    types = [b.u8() for _ in range(n)]; b.p += n; b.p += 2 * n
    counts = [b.smart() for _ in range(n)]
    labels = [[b.smart() for _ in range(k)] for k in counts]
    bones = []
    if b.left() > 2:
        bc = b.u16(); poses = b.u8()
        for _ in range(bc):
            parent = b.s16(); local = None
            for p in range(poses):
                m = np.array(struct.unpack_from('>16f', d, b.p), dtype=np.float64).reshape(4, 4).T
                b.p += 76
                if p == 0: local = m
            bones.append({'parent': parent, 'local': local})
    return {'id': base_id, 'types': types, 'labels': labels, 'bones': bones}


def with_root(bones):
    """RS3 bones + the appended conversion root (index len(bones)): see the module docstring."""
    root = len(bones)
    out = [{'parent': b['parent'] if b['parent'] >= 0 else root, 'local': b['local']} for b in bones]
    out.append({'parent': -1, 'local': np.diag([0.25, 0.25, -0.25, 1.0])})
    return out


def osrs_base(bones):
    """OSRS frame base bytes (Dat2SeqBase): no classic transforms, then the bone tree (1 pose)."""
    assert len(bones) <= 255, 'OSRS models index bones with one byte'
    out = bytearray([0]) + struct.pack('>HB', len(bones), 1)
    for b in bones:
        out += struct.pack('>h', b['parent']) + struct.pack('>16f', *b['local'].T.reshape(-1)) + bytes(12)
    return bytes(out)


def bind_matrices(bones):
    out = [None] * len(bones)
    def get(i):
        if out[i] is None:
            p = bones[i]['parent']
            out[i] = bones[i]['local'] if p < 0 else get(p) @ bones[i]['local']
        return out[i]
    return [get(i) for i in range(len(bones))]


# ---------------------------------------------------------------- animation
def load_anim(cache, anim_id):
    d = cache.group(56, anim_id); b = Buf(d)
    ver = b.u8(); base = b.u16(); end = b.u32(); pose = b.u8(); tracks = []
    for _ in range(b.u16()):
        tt = b.u8(); bone = b.usmart_s(); curve = b.u8(); n = b.u16()
        typ = b.u8(); si = b.u8(); ei = b.u8(); bez = b.u8()
        pts = np.array(struct.unpack_from('>' + 'h5f' * n, d, b.p), dtype=np.float64).reshape(n, 6); b.p += 22 * n
        tracks.append({'tt': tt, 'bone': bone, 'curve': curve, 'bezier': bez, 'start': si, 'end': ei, 'pts': pts})
    assert b.left() == 0
    return {'id': anim_id, 'version': ver, 'base': base, 'end': end, 'pose': pose, 'tracks': tracks}


def eval_curve(t, frames):
    """The client's Curve/interpolateCurve for non-bezier curves (CurveInterp.ts), at integer frames."""
    if t['bezier']: raise NotImplementedError('bezier (flag 1) curves: port evaluateCurveAtT first')
    p = t['pts']; xs = p[:, 0]; out = np.empty(len(frames))
    for k, f in enumerate(frames):
        if f <= xs[0]: out[k] = p[0, 1]; continue          # interp type 0 (hold) outside the range
        if f >= xs[-1]: out[k] = p[-1, 1]; continue
        i = int(np.searchsorted(xs, f, side='right') - 1)
        x0, y0, _, _, ox, oy = p[i]; x1, y1, ix, iy = p[i + 1][:4]
        if ox == 0 and oy == 0: out[k] = y0; continue       # step
        if ox >= FLOAT_MAX and oy >= FLOAT_MAX: out[k] = y0 if f == x0 else y1; continue
        dt = x1 - x0; dy = y1 - y0
        s0 = oy / ox if ox else 0.0
        s1 = iy / ix if ix else 0.0
        u = 1.0 / (dt * dt); a = s0 * dt; c = s1 * dt
        k3 = u * (a + c - dy - dy) / dt; k2 = u * (dy + dy + dy - a - a - c)
        v = f - x0
        out[k] = y0 + v * ((v * k3 + k2) * v + s0)
    return out


def sample_anim(anim, bones, step=2):
    """values[bone, curve 0..8, sample] for frames 0, step, 2*step, ... (the last frame included),
    for RS3's bones plus the conversion root. A bone/curve the animation does not drive keeps the
    bind pose (only correct for translate/scale; rotation falls back to 0 with a warning)."""
    n = len(bones); root = n - 1
    frames = list(range(0, anim['end'], step)) + [anim['end']]
    vals = np.zeros((n, 9, len(frames)))
    have = np.zeros((n, 9), bool)
    for t in anim['tracks']:
        if t['tt'] != 1: continue
        vals[t['bone'], t['curve'] - 1] = eval_curve(t, frames); have[t['bone'], t['curve'] - 1] = True
    for i, b in enumerate(bones):
        L = b['local']
        rest = [0, 0, 0, L[0, 3], L[1, 3], L[2, 3], *(np.linalg.norm(L[:3, j]) for j in range(3))]
        for c in range(9):
            if not have[i, c]:
                if c < 3 and i != root and not np.allclose(L[:3, :3], np.eye(3), atol=1e-4):
                    print('warning: bone %d has no rotation curve %d; bind rotation is lost' % (i, c))
                vals[i, c] = rest[c]
    vals[root, 6:9] = np.array([0.25, 0.25, -0.25])[:, None]
    return frames, vals


def _varint(v):
    v = (v << 1) ^ (v >> 63)                              # zigzag
    out = bytearray()
    while True:
        if v < 128: out.append(v); return out
        out.append((v & 127) | 128); v >>= 7


def encode_sampled(base_id, frames, vals, step):
    """TSK1: 'TSK1', u16 base, u16 last frame, u8 step, u16 samples, u16 curves; per curve u8 bone,
    u8 curve 0..8, u8 kind (0 constant: f32; 1 sampled: f32 quantum, zigzag varint first value then deltas)."""
    n = vals.shape[2]; curves = bytearray(); count = 0
    for bone in range(vals.shape[0]):
        for c in range(9):
            v = vals[bone, c]
            q = ROT_Q if c < 3 else TRANS_Q if c < 6 else SCALE_Q
            iv = np.round(v / q).astype(np.int64)
            count += 1
            if (iv == iv[0]).all():
                curves += bytes([bone, c, 0]) + struct.pack('>f', float(v[0]))
            else:
                curves += bytes([bone, c, 1]) + struct.pack('>f', q)
                last = 0
                for x in iv.tolist(): curves += _varint(x - last); last = x
    return b'TSK1' + struct.pack('>HHBHH', base_id, frames[-1], step, n, count) + bytes(curves)


# ---------------------------------------------------------------- posing (offline check)
def rot_matrix(rx, ry, rz):
    cx, sx, cy, sy, cz, sz = math.cos(rx), math.sin(rx), math.cos(ry), math.sin(ry), math.cos(rz), math.sin(rz)
    X = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]]); Y = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Z = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return Y @ X @ Z                                       # the client's quat order: Y * X * Z


def final_matrices(bones, vals, k):
    """Per-bone skinning matrices at sample k, as SkeletalSeq.updateAnimMatrix + SkeletalBone do."""
    n = len(bones); A = [None] * n; W = [None] * n
    for i in range(n):
        v = vals[i, :, k]; m = np.eye(4)
        m[:3, :3] = np.diag(v[6:9]) @ rot_matrix(v[0], v[1], v[2]); m[:3, 3] = v[3:6]; A[i] = m
    def world(i):
        if W[i] is None:
            p = bones[i]['parent']; W[i] = A[i] if p < 0 else world(p) @ A[i]
        return W[i]
    bind = bind_matrices(bones)
    return [world(i) @ np.linalg.inv(bind[i]) for i in range(n)]


def pose(verts, skins, bones, vals, k):
    """OSRS model vertices posed at sample k, exactly as Model.transformSkeletal does (weights / 255)."""
    F = final_matrices(bones, vals, k)
    v = np.column_stack([verts[:, 0], -verts[:, 1], -verts[:, 2], np.ones(len(verts))]).astype(np.float64)
    out = np.empty((len(verts), 3))
    for i, s in enumerate(skins):                           # skins: per vertex [(bone, weight), ...]
        M = sum((w / 255.0) * F[b] for b, w in s)
        p = M @ v[i]; out[i] = (round(p[0]), -round(p[1]), -round(p[2]))
    return out.astype(np.int64)


# ---------------------------------------------------------------- model
def full_weights(skin):
    """rs3model skin entry -> [(bone, weight 0..255)] (the trailing 0 weight is the remainder)."""
    ids, ws = skin
    ws = list(ws)
    if len(ws) < len(ids): ws += [0] * (len(ids) - len(ws))
    ws[-1] = max(0, 255 - sum(ws[:-1]))
    return [(int(b), int(w)) for b, w in zip(ids, ws) if w > 0]


def encode_model(verts, faces, colours, skins, alphas=None, priority=0):
    """OSRS model, newest (0xFF 0xFD footer) layout as ModelData.decodeV3 reads it, with per-vertex
    bone groups/weights (animMayaGroups/animMayaScales). No textures, no classic labels."""
    verts = np.asarray(verts, dtype=np.int64); faces = np.asarray(faces, dtype=np.int64)
    nv, nf = len(verts), len(faces)
    vflags, xs, ys, zs = bytearray(), bytearray(), bytearray(), bytearray()
    last = np.zeros(3, dtype=np.int64)
    for v in verts:
        d = v - last; f = 0
        if d[0]: f |= 1; xs += osrsmodel._smart2(int(d[0]))
        if d[1]: f |= 2; ys += osrsmodel._smart2(int(d[1]))
        if d[2]: f |= 4; zs += osrsmodel._smart2(int(d[2]))
        vflags.append(f); last = v
    idx = bytearray(); lasti = 0
    for a, b, c in faces:
        idx += osrsmodel._smart2(int(a - lasti)) + osrsmodel._smart2(int(b - a)) + osrsmodel._smart2(int(c - b)); lasti = c
    maya = bytearray()
    for s in skins:
        assert 1 <= len(s) <= 255
        maya.append(len(s))
        for b, w in s: maya += bytes([b, w])
    has_alpha = alphas is not None and np.any(np.asarray(alphas) != 0)
    out = bytearray()
    out += vflags                                    # vertex flags
    out += bytes([1]) * nf                           # face index types
    out += maya                                      # (var34) bone groups
    if has_alpha: out += bytes(int(a) & 0xff for a in alphas)
    out += idx
    out += b''.join(struct.pack('>H', int(c) & 0xffff) for c in colours)
    out += xs + ys + zs
    out += bytes([0])                                # trailing "has extra" byte
    for name, blob in (('x', xs), ('y', ys), ('z', zs), ('index', idx), ('bone', maya)):
        if len(blob) > 0xffff: raise ValueError('%s data is %d bytes (limit 65535): lower the triangle budget' % (name, len(blob)))
    out += struct.pack('>HHBBBBBBBBHHHHHH', nv, nf, 0, 0, priority, 1 if has_alpha else 0, 0, 0, 0, 1,
                       len(xs), len(ys), len(zs), len(idx), 0, len(maya))
    out += bytes([0xff, 0xfd])
    return bytes(out)


def decode_model(b):
    """Read back encode_model's output (checks the writer against the client's reader layout)."""
    assert b[-2:] == b'\xff\xfd'
    nv, nf, ntex, frt, prio, ha, hfs, htx, hvs, hmaya, lx, ly, lz, lidx, ltc, lskin = struct.unpack('>HHBBBBBBBBHHHHHH', b[-26:-2])
    o = nv
    o_ft = o; o += nf
    o_skin = o; o += lskin
    o_alpha = o; o += nf if ha else 0
    o_idx = o; o += lidx
    o_col = o; o += 2 * nf
    o_x = o; o += lx; o_y = o; o += ly; o_z = o
    verts = np.zeros((nv, 3), dtype=np.int64); px, py, pz = o_x, o_y, o_z; last = [0, 0, 0]
    for i in range(nv):
        f = b[i]; d = [0, 0, 0]
        if f & 1: d[0], px = osrsmodel._rsmart2(b, px)
        if f & 2: d[1], py = osrsmodel._rsmart2(b, py)
        if f & 4: d[2], pz = osrsmodel._rsmart2(b, pz)
        last = [last[k] + d[k] for k in range(3)]; verts[i] = last
    skins = []; p = o_skin
    for i in range(nv):
        k = b[p]; skins.append([(b[p + 1 + 2 * j], b[p + 2 + 2 * j]) for j in range(k)]); p += 1 + 2 * k
    faces = np.zeros((nf, 3), dtype=np.int64); p = o_idx; lasti = 0
    for i in range(nf):
        d, p = osrsmodel._rsmart2(b, p); a = d + lasti
        d, p = osrsmodel._rsmart2(b, p); bb = d + a
        d, p = osrsmodel._rsmart2(b, p); c = d + bb; lasti = c; faces[i] = (a, bb, c)
    cols = np.frombuffer(b, '>u2', nf, o_col).copy()
    return {'verts': verts, 'faces': faces, 'colours': cols, 'skins': skins, 'vskins': None, 'priority': prio}


def convert_model(cache, model_ids, max_tris=None, tint=False, recolor=(), lightness_step=0):
    """RS3 skinned model(s) -> (verts, faces, colours, alphas, skins) in OSRS space, merged, welded
    and decimated to max_tris. Decimation is vertex clustering keyed by (grid cell, strongest bone),
    so limbs never fuse; a cluster's weights are the mean of its members' (top 4, summing to 255)."""
    import convert
    V, F, C, A, S = [], [], [], [], []
    off = 0
    for mid in model_ids:
        raw = cache.group(47, mid); m = rs3model.decode(raw)
        if m.skin is None: raise ValueError('model %d has no bone weights' % mid)
        if recolor:
            table = dict(recolor); m.colour = np.array([table.get(int(c), int(c)) for c in m.colour])
        faces, cols, alphas = convert.face_colours(cache, m, raw, tint)
        v = m.pos.astype(np.float64) / 4.0; v[:, 1] = -v[:, 1]
        V.append(v); F.append(faces[:, [0, 2, 1]] + off); C.append(cols); A.append(alphas)
        S += [full_weights(s) for s in m.skin]; off += len(v)
    V = np.concatenate(V); F = np.concatenate(F); C = np.concatenate(C); A = np.concatenate(A)
    nb = max(b for s in S for b, _ in s) + 1
    Wt = np.zeros((len(V), nb))
    for i, s in enumerate(S):
        for b, w in s: Wt[i, b] = w
    dom = Wt.argmax(1)

    def cluster(cell):
        key = np.column_stack([np.round(V / cell).astype(np.int64), dom])
        uniq, inv = np.unique(key, axis=0, return_inverse=True); inv = inv.reshape(-1)
        f = inv[F]
        keep = (f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])
        idx = np.where(keep)[0]
        _, first = np.unique(np.sort(f[idx], axis=1), axis=0, return_index=True)
        return len(uniq), inv, idx[np.sort(first)]

    cell = 1.0
    n, inv, sel = cluster(cell)
    while max_tris and len(sel) > max_tris and cell < 64:
        cell *= 1.1; n, inv, sel = cluster(cell)
    cnt = np.bincount(inv, minlength=n).astype(np.float64)
    pos = np.zeros((n, 3)); np.add.at(pos, inv, V); pos /= cnt[:, None]
    w = np.zeros((n, nb)); np.add.at(w, inv, Wt); w /= cnt[:, None]
    faces = inv[F[sel]]; cols = C[sel].astype(np.int64); alphas = A[sel]
    used = np.unique(faces); remap = -np.ones(n, dtype=np.int64); remap[used] = np.arange(len(used))
    pos, w, faces = np.round(pos[used]).astype(np.int64), w[used], remap[faces]
    skins = []
    for row in w:
        top = np.argsort(row)[::-1][:4]; top = [int(b) for b in top if row[b] > 0]
        tot = sum(row[b] for b in top); q = [int(round(255 * row[b] / tot)) for b in top]
        q[0] += 255 - sum(q)
        skins.append([(b, x) for b, x in zip(top, q) if x > 0])
    if lightness_step:
        l = cols & 127; cols = (cols & ~127) | np.clip((np.round(l / lightness_step) * lightness_step).astype(np.int64), 0, 127)
    info = {'cell': round(cell, 2), 'rs3_vertices': len(V), 'rs3_tris': len(F), 'vertices': len(pos), 'tris': len(faces),
            'min': pos.min(0).tolist(), 'max': pos.max(0).tolist(), 'bones': nb}
    return pos, faces, cols, alphas, skins, info


def stretch(rest, posed, faces, floor=16.0):
    """Per-triangle worst edge-length change (posed vs bind) as a ratio of the bind length. Edges
    shorter than `floor` units are measured against `floor`: on a decimated model integer rounding
    alone moves a 3-unit edge by 50%, which says nothing about how the surface looks.
    Returns (ratio per triangle, bind area per triangle)."""
    r3 = rest.astype(np.float64); p3 = posed.astype(np.float64)
    def edges(v): return np.stack([np.linalg.norm(v[faces[:, a]] - v[faces[:, b]], axis=1) for a, b in ((0, 1), (1, 2), (2, 0))], 1)
    r = edges(r3); p = edges(p3)
    area = 0.5 * np.linalg.norm(np.cross(r3[faces[:, 1]] - r3[faces[:, 0]], r3[faces[:, 2]] - r3[faces[:, 0]]), axis=1)
    return (np.abs(p - r) / np.maximum(r, floor)).max(1), area
