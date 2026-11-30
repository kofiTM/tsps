'use strict';
// Animation smoothing: the Studio's blend (lib/anim.js) against the game client's own test cases
// (client tests/animation-smoothing.test.ts), plus the Studio's own rules for the last frame and the cycle count.
//   node test/anim-smoothing/run.js            the fixed cases (no cache needed)
//   node test/anim-smoothing/run.js cache      also every frame pair of real animations from the game's cache
const path = require('path');
const A = require(path.join(__dirname, '..', '..', 'lib', 'anim.js'));
const T = A.T;
let failed = 0;
const eq = (x, y, msg) => { const ok = JSON.stringify(x) === JSON.stringify(y); console.log(ok ? 'ok  ' : 'FAIL', msg); if (!ok) { failed++; console.log('   got ', JSON.stringify(x)); console.log('   want', JSON.stringify(y)); } };
const model = () => ({ P: new Float64Array([100, 0, 10, 50, 200, 30, -50, 200, -30]), G: A.groups(new Int32Array([0, 1, 1]), 3) });
const run = (ops) => { const m = model(); A.apply(m.P, m.G, ops); return Array.from(m.P).map((v) => +v.toFixed(6)); };
// skeleton: 0 turning point [1], 1 move [0], 2 turn [1], 3 scale [0]
const types = [T.ORIGIN, T.TRANSLATE, T.ROTATE, T.SCALE], labels = [[1], [0], [1], [0]];
const frame = (...t) => t.map(([g, x, y, z]) => [types[g], labels[g], x, y, z, g]);
const bare = (ops) => ops.map((o) => o.slice(0, 5));

const a = frame([0, 0, 0, 0], [1, 10, 0, 0], [2, 0, 250, 0]), b = frame([0, 0, 0, 0], [1, 20, 0, 0], [2, 0, 6, 0], [3, 192, 128, 128]);
eq(run(A.blend(a, b, 0.5)), run(frame([0, 0, 0, 0], [1, 15, 0, 0], [2, 0, 0, 0], [3, 160, 128, 128])), 'halfway: move 15, the turn goes the short way across 0, the scale only B has starts from 128');
eq(JSON.stringify(run(A.blend(a, b, 0.5))) !== JSON.stringify(run(frame([0, 0, 0, 0], [1, 15, 0, 0], [2, 0, 128, 0], [3, 160, 128, 128]))), true, 'not the long way round');
eq(run(A.blend(a, b, 0)), run(a), 'blend 0 is frame A');
eq(run(A.blend(a, b, 1)), run(b), 'blend 1 is frame B');
eq(run(A.blend(a, undefined, 0.5)), run(a), 'no next frame: the frame as it is');
eq(run(A.blend(a, b, 0.25)), run(frame([0, 0, 0, 0], [1, 12.5, 0, 0], [2, 0, 253, 0], [3, 144, 128, 128])), 'a quarter of the way, fractions kept');
const fa = frame([0, 0, 0, 0], [2, 63, 0, 0]), fb = frame([0, 0, 0, 0], [2, 63, 128, 128]);
eq(run(A.blend(fa, fb, 0.5)), run(fa), 'a half turn snaps (A held)');
eq(run(A.blend(fb, fa, 0.5)), run(fb), 'a half turn snaps (B held)');
// turning-point resets. skeleton: 0 turning point [1], 1 move [1], 2 turn [1]
const t2 = [T.ORIGIN, T.TRANSLATE, T.ROTATE], l2 = [[1], [1], [1]];
const pf = (...t) => { const o = []; for (const [g, x, y, z, reset] of t) { if (reset !== -1) o.push([T.ORIGIN, l2[reset], 0, 0, 0, reset]); o.push([t2[g], l2[g], x, y, z, g]); } return o; };
const c = pf([2, 0, 64, 0, 0]), d = pf([1, 100, 0, 0, 0], [2, 0, 64, 0, -1]), half = pf([1, 50, 0, 0, 0], [2, 0, 64, 0, -1]);
eq(run(A.blend(c, d, 0.5)), run(half), 'the turning point is reset once, before the move');
eq(run(A.blend(frame([1, 0, 0, 0]), frame([1, 1, 0, 0]), 0.25))[0], 100.25, 'a one-unit move keeps its in-between positions');
// frames without skeleton numbers line up by what each transform is
eq(run(A.blend(bare(a), bare(b), 0.5)), run(A.blend(a, b, 0.5)), 'no skeleton numbers: same answer for frames of different make-up');
eq(run(A.blend(bare(c), bare(d), 0.5)), run(half), 'no skeleton numbers: the turning-point case');
eq(run(A.blend(bare(d), bare(c), 0.5)), run(A.blend(d, c, 0.5)), 'no skeleton numbers: the other way round');
// which frame comes next, and how far into a frame the game is
const an = (loopTo) => ({ frames: [1, 2, 3], loopTo });
eq([A.nextFrame(an(-1), 0, false), A.nextFrame(an(-1), 2, false), A.nextFrame(an(-1), 2, true), A.nextFrame(an(0), 2, false), A.nextFrame(an(1), 2, true), A.nextFrame(an(undefined), 2, true)], [1, -1, 0, 0, -1, 0], 'last frame: an attack holds it, a stand / walk pose and a loop to the start blend into frame 0');
eq([A.smoothAlpha(0, 4), A.smoothAlpha(19, 4), A.smoothAlpha(20, 4), A.smoothAlpha(60, 4), A.smoothAlpha(79, 4), A.smoothAlpha(0, 1), A.smoothAlpha(5, 0)], [0.25, 0.25, 0.5, 1, 1, 1, 1], 'the blend amount counts 20 ms game cycles 1..length');
eq([A.SMOOTH_EXCLUDED.has(8977), A.SMOOTH_EXCLUDED.has(808), A.SMOOTH_EXCLUDED_NPC_IDLES.has(8610), A.SMOOTH_EXCLUDED.size], [true, false, true, 23], "the game's own list of animations it never smooths");

if (process.argv[2] === 'cache') {
  // real animations: blending by skeleton number and blending by make-up must agree, the ends must be exact, and
  // nothing may fly off (a blended pose stays inside the two poses' reach)
  const { Studio } = require(path.join(__dirname, '..', '..', 'lib', 'studio.js'));
  const st = new Studio(), Player = require(path.join(__dirname, '..', '..', 'lib', 'player.js'));
  const mesh = Player.build(st.osrs, { female: false, wear: [] }).mesh, P0 = A.positions(mesh), G = A.groups(mesh.vskin, mesh.nv);
  const ids = process.argv[3] ? process.argv[3].split(',').map(Number) : [808, 819, 824, 422, 423, 395, 401, 711, 1979, 858, 863, 829];
  let pairs = 0, differ = 0, ends = 0, far = 0, worst = 0;
  for (const id of ids) {
    const an2 = st.osrs.animation(id); if (!an2 || !an2.frames.length) { console.log('   animation', id, 'is not in this cache'); continue; }
    for (let i = 0; i < an2.frames.length; i++) {
      const cur = an2.frames[i], nx = an2.frames[(i + 1) % an2.frames.length];
      const pa = A.apply(P0.slice(), G, cur), pb = A.apply(P0.slice(), G, nx);
      if (JSON.stringify(Array.from(A.apply(P0.slice(), G, A.blend(cur, nx, 0)))) !== JSON.stringify(Array.from(pa)) || JSON.stringify(Array.from(A.apply(P0.slice(), G, A.blend(cur, nx, 1)))) !== JSON.stringify(Array.from(pb))) ends++;
      for (const al of [0.25, 0.5, 0.75]) {
        const byNumber = A.apply(P0.slice(), G, A.blend(cur, nx, al)), byMake = A.apply(P0.slice(), G, A.blend(bare(cur), bare(nx), al));
        pairs++;
        for (let v = 0; v < mesh.nv; v++) {
          const dd = Math.hypot(byNumber[v * 3] - byMake[v * 3], byNumber[v * 3 + 1] - byMake[v * 3 + 1], byNumber[v * 3 + 2] - byMake[v * 3 + 2]); if (dd > 1e-6) { differ++; break; }
        }
        for (let v = 0; v < mesh.nv; v++) {
          const span = Math.hypot(pa[v * 3] - pb[v * 3], pa[v * 3 + 1] - pb[v * 3 + 1], pa[v * 3 + 2] - pb[v * 3 + 2]);
          const off = Math.max(Math.hypot(byNumber[v * 3] - pa[v * 3], byNumber[v * 3 + 1] - pa[v * 3 + 1], byNumber[v * 3 + 2] - pa[v * 3 + 2]), Math.hypot(byNumber[v * 3] - pb[v * 3], byNumber[v * 3 + 1] - pb[v * 3 + 1], byNumber[v * 3 + 2] - pb[v * 3 + 2]));
          if (off > span + 40) { far++; break; } if (off - span > worst) worst = off - span;
        }
      }
    }
  }
  console.log(`   ${ids.length} animations, ${pairs} blended poses on the player`);
  eq(ends, 0, 'real frames: blend 0 and blend 1 are exactly the two frames');
  eq(differ, 0, 'real frames: lining up by skeleton number and by make-up give the same pose');
  eq(far, 0, `real frames: no blended pose flies outside the two poses it is between (furthest past: ${worst.toFixed(1)} units)`);
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exitCode = failed ? 1 : 0;
