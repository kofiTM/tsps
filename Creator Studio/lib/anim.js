// The game client's classic (vertex label) animation player, as used for players and most NPCs.
// Runs in Node and in the browser. Positions are Float64Array [x0,y0,z0,x1,...].
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Anim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const T = { ORIGIN: 0, TRANSLATE: 1, ROTATE: 2, SCALE: 3, ALPHA: 5 };
  /** label -> vertex indices */
  function groups(vskin, nv) {
    const g = [];
    if (!vskin) return g;
    const n = new Int32Array(256);
    for (let i = 0; i < nv; i++) if (vskin[i] >= 0 && vskin[i] < 256) n[vskin[i]]++;
    for (let l = 0; l < 256; l++) g.push(new Int32Array(n[l]));
    n.fill(0);
    for (let i = 0; i < nv; i++) { const l = vskin[i]; if (l >= 0 && l < 256) g[l][n[l]++] = i; }
    return g;
  }
  const RAD = Math.PI * 2 / 256;
  /** Apply one frame (list of [type, labels, x, y, z]) to positions in place. */
  function apply(P, G, ops) {
    let ox = 0, oy = 0, oz = 0;
    for (let k = 0; k < ops.length; k++) {
      const op = ops[k], t = op[0], labels = op[1], tx = op[2], ty = op[3], tz = op[4];
      if (t === T.ORIGIN) {
        let sx = 0, sy = 0, sz = 0, n = 0;
        for (let j = 0; j < labels.length; j++) { const g = G[labels[j]]; if (!g) continue; for (let i = 0; i < g.length; i++) { const v = g[i] * 3; sx += P[v]; sy += P[v + 1]; sz += P[v + 2]; n++; } }
        ox = tx + (n ? sx / n : 0); oy = ty + (n ? sy / n : 0); oz = tz + (n ? sz / n : 0);
        continue;
      }
      if (t === T.TRANSLATE) {
        for (let j = 0; j < labels.length; j++) { const g = G[labels[j]]; if (!g) continue; for (let i = 0; i < g.length; i++) { const v = g[i] * 3; P[v] += tx; P[v + 1] += ty; P[v + 2] += tz; } }
      } else if (t === T.ROTATE) {
        const sx = Math.sin(tx * RAD), cx = Math.cos(tx * RAD), sy = Math.sin(ty * RAD), cy = Math.cos(ty * RAD), sz = Math.sin(tz * RAD), cz = Math.cos(tz * RAD);
        for (let j = 0; j < labels.length; j++) { const g = G[labels[j]]; if (!g) continue; for (let i = 0; i < g.length; i++) {
          const v = g[i] * 3; let x = P[v] - ox, y = P[v + 1] - oy, z = P[v + 2] - oz, q;
          q = sz * y + cz * x; y = cz * y - sz * x; x = q;
          q = cx * y - sx * z; z = sx * y + cx * z; y = q;
          q = sy * z + cy * x; z = cy * z - sy * x; x = q;
          P[v] = x + ox; P[v + 1] = y + oy; P[v + 2] = z + oz;
        } }
      } else if (t === T.SCALE) {
        for (let j = 0; j < labels.length; j++) { const g = G[labels[j]]; if (!g) continue; for (let i = 0; i < g.length; i++) {
          const v = g[i] * 3; P[v] = (P[v] - ox) * tx / 128 + ox; P[v + 1] = (P[v + 1] - oy) * ty / 128 + oy; P[v + 2] = (P[v + 2] - oz) * tz / 128 + oz;
        } }
      }
    }
    return P;
  }
  // ---- animation smoothing ----
  // The game client's Animation Smoothing plugin (as in RuneLite) does not jump from keyframe to keyframe: it shows
  // each frame moved part of the way toward the next one, by how far into the frame the game is. blend() below is the
  // client's own rule (client rs/model/Model.ts transformInterpolated), so the Studio shows what the game shows.
  //
  // These break when blended, whatever plays them, so the game never smooths them (RuneLite's own list):
  const SMOOTH_EXCLUDED = new Set([6566, 8266, 8267, 8270, 8271, 4652, 5530, 5531, 5583, 6818, 244, 1051, 5857, 6495, 7898, 9450, 8977, 367, 3558, 4519, 9493, 8499, 11291]);
  // NPCs whose stand and walk poses break when blended (the wyrm and the tree spirits); their attacks are still smoothed
  const SMOOTH_EXCLUDED_NPC_IDLES = new Set([8610, 1163, 6380, 6319]);
  const ENTRIES = new WeakMap(), SHAPES = new WeakMap();
  /** A frame's transforms in skeleton order. Frames read from the cache carry each transform's place in the skeleton
   *  as a sixth value (osrs.js decodeFrame, animedit.js poseOps); null when a frame has none. */
  function entries(ops) {
    let e = ENTRIES.get(ops); if (e !== undefined) return e;
    e = [];
    for (let k = 0; k < ops.length; k++) { if (typeof ops[k][5] !== 'number') { e = null; break; } e.push(ops[k]); }
    // stable: a turning point that is reset rather than moved sits just before the first transform that needs it,
    // which can be after a transform with a higher number that does not care where the turning point is
    if (e) e = e.map((op, k) => [op, k]).sort((x, y) => x[0][5] - y[0][5] || x[1] - y[1]).map((x) => x[0]);
    ENTRIES.set(ops, e); return e;
  }
  function keys(ops) { let k = SHAPES.get(ops); if (k === undefined) { k = ops.map((o) => o[0] + ':' + o[1].join(',')); SHAPES.set(ops, k); } return k; }
  /** The signed shortest step from one 0-255 angle to another (angles can be fractional on fine-rotation skeletons). */
  function angleDelta(from, to) { const d = (((to - from) % 256) + 256) % 256; return d >= 128 ? d - 256 : d; }
  function blendOne(type, labels, c, n, alpha, group) {
    const neutral = type === T.SCALE || type === 10 ? 128 : 0;
    const x0 = c ? c[2] : neutral, y0 = c ? c[3] : neutral, z0 = c ? c[4] : neutral, x1 = n ? n[2] : neutral, y1 = n ? n[3] : neutral, z1 = n ? n[4] : neutral;
    let x, y, z;
    if (type === T.ROTATE) {
      const dx = angleDelta(x0, x1), dy = angleDelta(y0, y1), dz = angleDelta(z0, z1);
      // a half turn has no short way round: blended, a part that flips back and forth every frame would spin. It snaps.
      const flip = dx === -128 || dy === -128 || dz === -128;
      x = flip ? x0 : ((x0 + dx * alpha) % 256 + 256) % 256; y = flip ? y0 : ((y0 + dy * alpha) % 256 + 256) % 256; z = flip ? z0 : ((z0 + dz * alpha) % 256 + 256) % 256;
    } else if (type === T.ALPHA) { x = x0; y = 0; z = 0; }
    else { x = x0 + (x1 - x0) * alpha; y = y0 + (y1 - y0) * alpha; z = z0 + (z1 - z0) * alpha; }
    return group === undefined ? [type, labels, x, y, z] : [type, labels, x, y, z, group];
  }
  /**
   * Frame `a` moved `alpha` (0..1) of the way to frame `b`, as a new list of operations for apply().
   * Every transform either frame has is blended from its value in `a` to its value in `b`; one a frame leaves out
   * counts as neutral there (0, or 128 for a scale). Rotations take the short way round and a half turn snaps;
   * see-through (alpha) transforms are not blended. alpha 0 is exactly `a`, alpha 1 exactly `b`.
   */
  function blend(a, b, alpha) {
    if (!b || !(alpha > 0) || a === b) return a;
    if (alpha >= 1) return b;
    const ea = entries(a), eb = entries(b), out = [];
    if (ea && eb) {
      let i = 0, n = 0;
      while (i < ea.length || n < eb.length) {
        const g = Math.min(i < ea.length ? ea[i][5] : Infinity, n < eb.length ? eb[n][5] : Infinity);
        const c = i < ea.length && ea[i][5] === g ? ea[i++] : null, nx = n < eb.length && eb[n][5] === g ? eb[n++] : null, ref = c || nx;
        out.push(blendOne(ref[0], ref[1], c, nx, alpha, g));
      }
      return out;
    }
    // No skeleton numbers (frames from an older Studio server, or built by hand): both lists are still in skeleton
    // order, so line them up by what each transform is (its type and labels) and keep each list's own order.
    const ka = keys(a), kb = keys(b);
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && ka[i] === kb[j]) { out.push(blendOne(a[i][0], a[i][1], a[i], b[j], alpha)); i++; j++; }
      else if (j < b.length && (i >= a.length || kb.indexOf(ka[i], j) > j)) { out.push(blendOne(b[j][0], b[j][1], null, b[j], alpha)); j++; }
      else { out.push(blendOne(a[i][0], a[i][1], a[i], null, alpha)); i++; }
    }
    return out;
  }
  /**
   * Which frame the game blends frame `i` toward, or -1 when it holds frame i as it is.
   * anim: { frames, loopTo } where loopTo is the frame the game goes back to after the last one (-1: it ends there).
   * movement: the animation is a stand / walk / run / turn pose, which the game restarts from its first frame.
   * The Studio's viewer always replays from the first frame, so the last frame is only blended when the first frame
   * really is what the game shows next; an attack or emote holds its last frame, as in game.
   */
  function nextFrame(anim, i, movement) {
    const n = anim.frames.length;
    if (i + 1 < n) return i + 1;
    const to = typeof anim.loopTo === 'number' ? anim.loopTo : -1;
    return to === 0 || (to < 0 && movement) ? 0 : -1;
  }
  /** How far into a frame the game is, as its blend amount: the game counts 20 ms cycles 1..length inside a frame. */
  function smoothAlpha(msIntoFrame, lengthCycles) { const len = Math.max(1, lengthCycles | 0); return Math.min(len, Math.floor(msIntoFrame / 20) + 1) / len; }
  function positions(m) { const P = new Float64Array(m.nv * 3); for (let i = 0; i < m.nv; i++) { P[i * 3] = m.vx[i]; P[i * 3 + 1] = m.vy[i]; P[i * 3 + 2] = m.vz[i]; } return P; }
  /** Which labels act as joint pivots in a set of frames, and how each label moves (its "motion class"). */
  function rig(frames) {
    const pivots = new Map(), motion = new Map(); let n = 0;
    const lists = new Map();
    for (const ops of frames) for (const op of ops) {
      const key = op[0] + ':' + op[1].join(',');
      if (!lists.has(key)) lists.set(key, { type: op[0], labels: op[1], id: n++ });
    }
    for (const e of lists.values()) {
      if (e.type === T.ORIGIN) { if (e.labels.length && e.labels.length <= 4) pivots.set(e.labels.join(','), e.labels); }
      else if (e.type !== T.ALPHA) for (const l of e.labels) { if (!motion.has(l)) motion.set(l, []); motion.get(l).push(e.id); }
    }
    const cls = new Map();
    for (const [l, ids] of motion) cls.set(l, ids.sort((a, b) => a - b).join(','));
    const pivotLabels = new Set(); for (const ls of pivots.values()) for (const l of ls) pivotLabels.add(l);
    return { pivotGroups: [...pivots.values()], pivotLabels, motionClass: (l) => cls.get(l) || '' };
  }
  return { T, groups, apply, positions, rig, blend, nextFrame, smoothAlpha, angleDelta, SMOOTH_EXCLUDED, SMOOTH_EXCLUDED_NPC_IDLES };
});
