// Spin estimate.
//
// A phone camera can't see the ball turn: a loop spins 50 to 150 times a
// second, several turns between frames. So spin is worked out from what it
// does to the ball, the way a coach reads it:
//   - in the air, topspin pulls the ball down faster than gravity (it dips)
//     and backspin holds it up (it floats);
//   - on the bounce, heavy topspin kicks the ball on, while backspin and
//     flat balls lose speed.
// For each shot that lands, the path before and after the bounce is fitted
// with a model of a spinning ball in flight, in 3D, using where the camera
// must be for the table corners to look the way they do. Each part gives a
// range of likely spins, and together they give the estimate and how sure
// it is.
//
// It is an estimate. Sidespin isn't measured: from beside the table it
// moves the ball toward or away from the camera, which one camera can't see
// well. Real balls, tables and cameras differ from the model.
//
// Units: metres, seconds; spin in revolutions per second (rev/s), positive
// for topspin and negative for backspin. Table metres: x along the length
// from the left end as the camera sees it, y from the near edge, z up.

export const G = 9.81;
export const BALL_R = 0.02;
const MASS = 0.0027;
const RHO = 1.2;
export const K_AIR = (RHO * Math.PI * BALL_R * BALL_R) / (2 * MASS); // per metre
export const CD = 0.45; // drag coefficient
const TWO_PI = 2 * Math.PI;

// Lift from spin for a smooth ball, from the spin rate at its surface over
// its speed (S = R ω / v).
export const liftOf = (S) => S / (1 + 2 * S);

// ------------------------------------------------------------- flight ---

// Acceleration of a ball moving at v with topspin w (rev/s; negative is
// backspin): gravity, air drag, and lift at right angles to its path.
export function accel(v, w, out = [0, 0, 0]) {
  const vx = v[0], vy = v[1], vz = v[2];
  const sp = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1e-9;
  const kd = K_AIR * CD * sp;
  out[0] = -kd * vx;
  out[1] = -kd * vy;
  out[2] = -G - kd * vz;
  const h = Math.sqrt(vx * vx + vy * vy);
  if (w && h > 1e-6) {
    const S = (TWO_PI * Math.abs(w) * BALL_R) / sp;
    const kl = K_AIR * (w > 0 ? -liftOf(S) : liftOf(S)) * sp; // topspin pulls down
    out[0] += (kl * -vz * vx) / h;
    out[1] += (kl * -vz * vy) / h;
    out[2] += kl * h;
  }
  return out;
}

const STEP = 0.004; // s

// One Runge-Kutta step of length h (negative flies backwards in time).
function rk4(p, v, w, h, k) {
  const [a1, a2, a3, a4, u] = k;
  accel(v, w, a1);
  for (let i = 0; i < 3; i++) u[i] = v[i] + 0.5 * h * a1[i];
  accel(u, w, a2);
  const v2 = [u[0], u[1], u[2]];
  for (let i = 0; i < 3; i++) u[i] = v[i] + 0.5 * h * a2[i];
  accel(u, w, a3);
  const v3 = [u[0], u[1], u[2]];
  for (let i = 0; i < 3; i++) u[i] = v[i] + h * a3[i];
  accel(u, w, a4);
  for (let i = 0; i < 3; i++) {
    p[i] += (h / 6) * (v[i] + 2 * v2[i] + 2 * v3[i] + u[i]);
    v[i] += (h / 6) * (a1[i] + 2 * a2[i] + 2 * a3[i] + a4[i]);
  }
}

// Where the ball is at each of `times`, flying from p0 with velocity v0 at
// time t0. Times before t0 are found by flying backwards.
export function flight(p0, v0, w, t0, times) {
  const out = new Array(times.length);
  const k = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const dir of [1, -1]) {
    const idx = [];
    for (let i = 0; i < times.length; i++) if ((times[i] - t0) * dir >= 0 && !(dir < 0 && times[i] === t0)) idx.push(i);
    idx.sort((a, b) => (times[a] - times[b]) * dir);
    const p = [...p0], v = [...v0];
    let t = t0;
    for (const i of idx) {
      const d = times[i] - t;
      const n = Math.ceil(Math.abs(d) / STEP - 1e-9);
      for (let s = 0; s < n; s++) rk4(p, v, w, d / n, k);
      t = times[i];
      out[i] = [p[0], p[1], p[2], v[0], v[1], v[2]];
    }
  }
  return out;
}

// ------------------------------------------------------------- bounce ---

// A ball landing on the table: friction at the contact either stops it
// slipping (it rolls off) or acts for the whole contact (it slides). Speeds
// along the direction of travel. Returns the horizontal speed and topspin
// after the bounce. jn: the change in vertical speed, |vz in| + |vz out|.
export function bounce(vh, w, jn, mu = 0.25) {
  const slip = vh - TWO_PI * w * BALL_R; // speed of the ball's underside
  const roll = 0.4 * slip; // friction that would stop it slipping
  const jt = Math.abs(roll) <= mu * jn ? roll : mu * jn * Math.sign(slip);
  return { vh: vh - jt, w: w + (1.5 * jt) / (BALL_R * TWO_PI) };
}

// ------------------------------------------------------------- camera ---

const det3 = (m) =>
  m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
  - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
  + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);

function inv3(m) {
  const d = det3(m);
  if (Math.abs(d) < 1e-15) return null;
  const c = (r1, c1, r2, c2) => m[r1][c1] * m[r2][c2] - m[r1][c2] * m[r2][c1];
  return [
    [c(1, 1, 2, 2) / d, -c(0, 1, 2, 2) / d, c(0, 1, 1, 2) / d],
    [-c(1, 0, 2, 2) / d, c(0, 0, 2, 2) / d, -c(0, 0, 1, 2) / d],
    [c(1, 0, 2, 1) / d, -c(0, 0, 2, 1) / d, c(0, 0, 1, 1) / d],
  ];
}
const mul3 = (m, v) => [0, 1, 2].map((r) => m[r][0] * v[0] + m[r][1] * v[1] + m[r][2] * v[2]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);

// The camera, from the table homography (table cm -> picture pixels) of a
// w x h picture. The homography fixes everything on the table top; heights
// need the lens's focal length too. That comes from the table's shape in the
// picture (its corners are right angles), assuming the lens centre is the
// middle of the picture, or a typical phone lens if the shape can't say.
export function cameraModel(toImage, w, h) {
  if (!toImage) return null;
  const cx = w / 2, cy = h / 2;
  const col = (j, s) => [toImage[j] * s, toImage[3 + j] * s, toImage[6 + j] * s];
  const c1 = col(0, 100), c2 = col(1, 100), c3 = col(2, 1); // table metres
  const sh = (c) => [c[0] - cx * c[2], c[1] - cy * c[2], c[2]];
  const a1 = sh(c1), a2 = sh(c2);
  // 1/f² from: the table's long and short sides are at right angles, and
  // the same length per metre once the lens is taken out.
  // Both equations are scaled alike, so one that says nothing (camera
  // straight in line with the net) adds nothing.
  const s0 = 1 / (0.75 * w) ** 2;
  const eqs = [
    [a1[0] * a2[0] + a1[1] * a2[1], a1[2] * a2[2]],
    [a1[0] ** 2 + a1[1] ** 2 - a2[0] ** 2 - a2[1] ** 2, a1[2] ** 2 - a2[2] ** 2],
  ];
  const n2 = ((a1[0] ** 2 + a1[1] ** 2 + a2[0] ** 2 + a2[1] ** 2) * s0 + a1[2] ** 2 + a2[2] ** 2) ** 2 || 1;
  let num = 0, den = 0;
  for (const [al, be] of eqs) {
    num -= (al * be) / n2;
    den += (al * al) / n2;
  }
  let f = 0.75 * w;
  let lensFromTable = false;
  if (den > 0 && num > 0) {
    const ff = 1 / Math.sqrt(num / den);
    if (ff > 0.35 * w && ff < 3 * w) { f = ff; lensFromTable = true; }
  }
  const b1 = [a1[0] / f, a1[1] / f, a1[2]], b2 = [a2[0] / f, a2[1] / f, a2[2]];
  const r3 = cross(b1, b2).map((x) => x / Math.sqrt(len(b1) * len(b2)));
  let cz = [f * r3[0] + cx * r3[2], f * r3[1] + cy * r3[2], r3[2]];
  const P = () => [0, 1, 2].map((r) => [c1[r], c2[r], cz[r], c3[r]]);
  let M = P();
  const proj = (m, p) => {
    const q = [0, 1, 2].map((r) => m[r][0] * p[0] + m[r][1] * p[1] + m[r][2] * p[2] + m[r][3]);
    return q[2] > 1e-9 ? [q[0] / q[2], q[1] / q[2]] : null;
  };
  // Up has to be up in the picture.
  const mid = proj(M, [1.37, 0.76, 0]);
  const above = proj(M, [1.37, 0.76, 0.3]);
  if (!mid || !above) return null;
  if (above[1] > mid[1]) {
    cz = cz.map((x) => -x);
    M = P();
  }
  const A = M.map((r) => [r[0], r[1], r[2]]);
  const Ai = inv3(A);
  if (!Ai) return null;
  const C = mul3(Ai, M.map((r) => -r[3]));
  if (!(C[2] > 0.05)) return null; // the camera has to be above the table
  return {
    f, lensFromTable, C, w, h,
    project: (p) => proj(M, p),
    // The line of sight through a pixel: C + s * dir.
    ray: (u, v) => mul3(Ai, [u, v, 1]),
  };
}

// --------------------------------------------------------------- fit ---

const SIGMA_PX = 0.8; // how far off a tracked ball centre typically is

// Solve A x = b (small, dense) by Gaussian elimination.
function solve(A, b) {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-14) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

function invert(A) {
  const n = A.length;
  const out = [];
  for (let j = 0; j < n; j++) {
    const e = new Array(n).fill(0);
    e[j] = 1;
    const x = solve(A, e);
    if (!x) return null;
    out.push(x);
  }
  return out[0].map((_, i) => out.map((c) => c[i]));
}

// Levenberg-Marquardt: the parameters that make the residuals smallest,
// with derivatives taken numerically. Returns them with J'J at the end.
function leastSquares(residuals, theta, steps, clamp) {
  let th = [...theta];
  let r = residuals(th);
  const sumsq = (x) => x.reduce((s, v) => s + v * v, 0);
  let cost = sumsq(r);
  let lambda = 1e-3;
  let A = null;
  for (let iter = 0; iter < 40; iter++) {
    const J = steps.map((h, j) => {
      const t2 = [...th];
      t2[j] += h;
      return residuals(t2).map((x, i) => (x - r[i]) / h);
    });
    A = J.map((a) => J.map((b) => a.reduce((s, x, i) => s + x * b[i], 0)));
    const g = J.map((a) => a.reduce((s, x, i) => s + x * r[i], 0));
    let improved = false;
    for (let tries = 0; tries < 8; tries++) {
      const Al = A.map((row, i) => row.map((x, j) => (i === j ? x * (1 + lambda) + 1e-12 : x)));
      const d = solve(Al, g.map((x) => -x));
      if (!d) { lambda *= 10; continue; }
      const t2 = clamp(th.map((x, i) => x + d[i]));
      const r2 = residuals(t2);
      const c2 = sumsq(r2);
      if (c2 < cost) {
        improved = cost - c2 > 1e-7 * (1 + cost);
        th = t2; r = r2; cost = c2;
        lambda = Math.max(1e-7, lambda / 3);
        break;
      }
      lambda *= 4;
    }
    if (!improved) break;
  }
  return { th, r, cost, A };
}

// Starting guess for one side of a bounce: the ball flies in the upright
// plane through the bounce, along the table, under gravity alone.
function guess(cam, obs, anchor, back) {
  const ya = anchor.p[1];
  let sx = 0, sz = 0, sq = 0;
  for (const o of obs) {
    const d = cam.ray(o.u, o.v);
    if (Math.abs(d[1]) < 1e-9) continue;
    const s = (ya - cam.C[1]) / d[1];
    if (!(s > 0)) continue;
    const X = cam.C[0] + s * d[0], Z = cam.C[2] + s * d[2];
    const tau = o.t - anchor.t;
    sx += tau * (X - anchor.p[0]);
    sz += tau * (Z - anchor.p[2] + 0.5 * G * tau * tau);
    sq += tau * tau;
  }
  if (!sq) return null;
  let vz = sz / sq;
  if (back ? vz > -0.3 : vz < 0.3) vz = back ? -1.5 : 1.5;
  return [sx / sq, 0, vz];
}

// Fit the ball's flight into and out of one bounce, both at once.
// pre / post: [{t, u, v}] ball centres in pixels before and after it (either
// may be empty). anchor: {t, p} the ball centre at the bounce, as the tracker
// found it; the fit may move it by a few milliseconds and a centimetre or
// two. ends: fixed points on the path before it [{t, p}], like the serve's
// first bounce. vy: {mean, sd}, a guess for the speed across the table
// before the bounce.
// Returns {pre, post}: for each side, the velocity at the bounce, the spin
// (w), how sure the spin is (sw), or null when there's too little to go on.
export function fitBounce(cam, { pre = [], post = [], anchor, ends = [], vy = null }) {
  const sides = [];
  if (pre.length >= 5) sides.push({ obs: pre, back: true });
  if (post.length >= 5) sides.push({ obs: post, back: false });
  const none = { pre: null, post: null };
  for (const s of sides) {
    s.v0 = guess(cam, s.obs, anchor, s.back);
    s.use = s.obs.map(() => true);
    s.times = s.back ? [...s.obs.map((o) => o.t), ...ends.map((e) => e.t)] : s.obs.map((o) => o.t);
  }
  if (!sides.length || sides.some((s) => !s.v0)) return none;
  const K = sides.length * 4;
  const theta = [];
  for (const s of sides) theta.push(s.v0[0], s.back && vy ? vy.mean : 0, s.v0[2], 0);
  theta.push(0, 0, 0, 0); // bounce: time shift, then x, y, z shift
  const steps = [];
  for (let k = 0; k < sides.length; k++) steps.push(1e-3, 1e-3, 1e-3, 0.05);
  steps.push(2e-5, 1e-4, 1e-4, 1e-4);
  const iPre = sides.findIndex((s) => s.back);
  const iPost = sides.findIndex((s) => !s.back);

  const paths = (th) => {
    const ta = anchor.t + th[K];
    const p0 = [anchor.p[0] + th[K + 1], anchor.p[1] + th[K + 2], anchor.p[2] + th[K + 3]];
    return sides.map((s, k) => flight(p0, [th[4 * k], th[4 * k + 1], th[4 * k + 2]], th[4 * k + 3], ta, s.times));
  };
  const residuals = (th) => {
    const at = paths(th);
    const r = [];
    sides.forEach((s, k) => {
      for (let i = 0; i < s.obs.length; i++) {
        if (!s.use[i]) continue;
        const q = cam.project(at[k][i]);
        if (!q) { r.push(50, 50); continue; }
        r.push((q[0] - s.obs[i].u) / SIGMA_PX, (q[1] - s.obs[i].v) / SIGMA_PX);
      }
      if (s.back) {
        ends.forEach((e, j) => {
          const q = at[k][s.obs.length + j];
          r.push((q[0] - e.p[0]) / 0.025, (q[1] - e.p[1]) / 0.035, (q[2] - e.p[2]) / 0.01);
        });
      }
      r.push(th[4 * k + 3] / 250); // anything up to 250 rev/s is believable
      r.push(th[4 * k + 1] / 4); // across the table: rarely more than a few m/s
    });
    if (vy && iPre >= 0) r.push((th[4 * iPre + 1] - vy.mean) / vy.sd);
    // The bounce barely changes the speed across the table (sidespin aside).
    if (iPre >= 0 && iPost >= 0) r.push((th[4 * iPost + 1] - th[4 * iPre + 1]) / 0.5);
    r.push(th[K] / 0.006, th[K + 1] / 0.015, th[K + 2] / 0.02, th[K + 3] / 0.008);
    return r;
  };
  const clamp = (th) => {
    th[K] = Math.max(-0.03, Math.min(0.03, th[K]));
    for (let j = 1; j <= 3; j++) th[K + j] = Math.max(-0.08, Math.min(0.08, th[K + j]));
    return th;
  };

  let fit = leastSquares(residuals, theta, steps, clamp);
  // Throw out balls far off the fitted path (a wrong blob, the bat), then
  // fit again.
  const at = paths(fit.th);
  let dropped = false;
  sides.forEach((s, k) => {
    const err = s.obs.map((o, i) => { const q = cam.project(at[k][i]); return q ? Math.hypot(q[0] - o.u, q[1] - o.v) : 99; });
    const med = [...err].sort((a, b) => a - b)[Math.floor(err.length / 2)];
    const cut = Math.max(3 * SIGMA_PX, 3.5 * med);
    const keep = err.map((e) => e <= cut);
    if (keep.filter(Boolean).length >= 5 && keep.some((x) => !x)) { s.use = keep; dropped = true; }
  });
  if (dropped) fit = leastSquares(residuals, fit.th, steps, clamp);
  const cov = fit.A && invert(fit.A);
  if (!cov) return none;
  const out = { ...none };
  sides.forEach((s, k) => {
    const at2 = paths(fit.th)[k];
    const res = [];
    s.obs.forEach((o, i) => {
      if (!s.use[i]) return;
      const q = cam.project(at2[i]);
      if (q) res.push((q[0] - o.u) ** 2 + (q[1] - o.v) ** 2);
    });
    const n = res.length;
    if (n < 5) return;
    const chi = res.reduce((a, b) => a + b, 0) / (SIGMA_PX * SIGMA_PX) / Math.max(1, 2 * n - 4);
    const o = 4 * k;
    const v = [fit.th[o], fit.th[o + 1], fit.th[o + 2]];
    const ts = s.obs.filter((_, i) => s.use[i]).map((x) => x.t);
    out[s.back ? 'pre' : 'post'] = {
      v, w: fit.th[o + 3], sw: Math.sqrt(Math.max(0, cov[o + 3][o + 3] * Math.max(1, chi))),
      n, span: Math.max(...ts) - Math.min(...ts), rms: Math.sqrt(chi) * SIGMA_PX, speed: len(v),
    };
  });
  out.dt = fit.th[K];
  out.shift = [fit.th[K + 1], fit.th[K + 2], fit.th[K + 3]];
  return out;
}

// ----------------------------------------------------------- estimate ---

const GRID = [];
for (let w = -160; w <= 220; w += 1) GRID.push(w);

// Put the evidence together. pre / post: flight fits before and after the
// bounce (either may be missing). Returns the spin just before the bounce:
// best guess, a likely range (16% to 84%), and the chance it's topspin.
export function combine(pre, post) {
  if (!pre && !post) return null;
  const logp = GRID.map((w) => -0.5 * (w / 90) ** 2); // most shots are under 100 rev/s
  // The lift model is only roughly right for a real ball, so allow for that.
  const sdOf = (f) => Math.hypot(f.sw, 0.18 * Math.abs(f.w) + 4);
  const hIn = pre ? Math.hypot(pre.v[0], pre.v[1]) : null;
  const hOut = post ? Math.hypot(post.v[0], post.v[1]) : null;
  const jn = pre && post ? Math.abs(pre.v[2]) + Math.abs(post.v[2]) : post ? Math.abs(post.v[2]) * 2.1 : Math.abs(pre.v[2]) * 1.9;
  const mus = [0.18, 0.25, 0.34]; // tables differ
  if (pre) {
    const sd = sdOf(pre);
    GRID.forEach((w, i) => { logp[i] += -0.5 * ((w - pre.w) / sd) ** 2; });
  }
  if (post) {
    const sd = sdOf(post);
    const vh = hIn ?? hOut + 0.25 * jn;
    GRID.forEach((w, i) => {
      let l = 0;
      for (const mu of mus) l += Math.exp(-0.5 * ((bounce(vh, w, jn, mu).w - post.w) / sd) ** 2);
      logp[i] += Math.log(l / mus.length + 1e-300);
    });
  }
  if (pre && post) {
    // How the ball's speed along the table changed on the bounce.
    const sd = Math.hypot(0.12, 0.04 * hIn, 0.04 * hOut);
    GRID.forEach((w, i) => {
      let l = 0;
      for (const mu of mus) l += Math.exp(-0.5 * ((bounce(hIn, w, jn, mu).vh - hOut) / sd) ** 2);
      logp[i] += Math.log(l / mus.length + 1e-300);
    });
  }
  const top = Math.max(...logp);
  const p = logp.map((x) => Math.exp(x - top));
  const total = p.reduce((s, x) => s + x, 0);
  let acc = 0, lo = null, mid = null, hi = null, pTop = 0, mean = 0;
  GRID.forEach((w, i) => {
    const q = p[i] / total;
    mean += w * q;
    if (w > 0) pTop += q;
    acc += q;
    if (lo === null && acc >= 0.16) lo = w;
    if (mid === null && acc >= 0.5) mid = w;
    if (hi === null && acc >= 0.84) hi = w;
  });
  return { rps: mid, mean, lo, hi, pTop };
}

// ------------------------------------------------------------ rallies ---

// Ball positions on either side of a bounce at tb, up to the nearest bat hit,
// other bounce or gap in tracking. track: [{t, x, y}] in pixels, x null when
// the ball wasn't seen. cuts: times of bat hits and other bounces.
export function pathAround(track, tb, cuts, { gap = 0.1, pre = 0.7, post = 0.6 } = {}) {
  const before = cuts.filter((c) => c < tb - 0.02);
  const after = cuts.filter((c) => c > tb + 0.02);
  const from = Math.max(tb - pre, before.length ? Math.max(...before) + 0.025 : -Infinity);
  const to = Math.min(tb + post, after.length ? Math.min(...after) - 0.025 : Infinity);
  const seen = track.filter((s) => s.x != null);
  const take = (dir) => {
    const out = [];
    const list = dir < 0 ? seen.filter((s) => s.t < tb - 0.003 && s.t >= from).reverse() : seen.filter((s) => s.t > tb + 0.003 && s.t <= to);
    let last = tb;
    let ext = null;
    for (const s of list) {
      if (Math.abs(s.t - last) > gap) break;
      // The ball has to keep moving the same way along the table; if it comes
      // back, that's a bat.
      if (out.length >= 2) {
        const dirx = Math.sign(out[out.length - 1].x - out[0].x);
        if (ext === null) ext = out[out.length - 1].x;
        if (dirx && (s.x - ext) * dirx < -3) break;
        if ((s.x - ext) * dirx > 0) ext = s.x;
      }
      out.push(s);
      last = s.t;
    }
    return dir < 0 ? out.reverse() : out;
  };
  return { pre: take(-1), post: take(1) };
}

// Frames per second in a list of ball positions.
export function sampleRate(list) {
  if (list.length < 3) return 0;
  const d = [];
  for (let i = 1; i < list.length; i++) d.push(list[i].t - list[i - 1].t);
  d.sort((a, b) => a - b);
  const m = d[Math.floor(d.length / 2)];
  return m > 0 ? 1 / m : 0;
}

// The frame rate a spin estimate needs: fewer frames than this, and a fast
// shot is only seen a handful of times between the bat and the bounce.
export const SPIN_FPS = 50;

// Spin for every shot of a rally that landed: adds shot.spin. track and
// events as the replay buffer keeps them (fractions of the picture), w x h
// the tracker's picture.
export function rallySpin(rally, { track, events, cam, w, h }) {
  if (!rally || !cam || !track?.length) return;
  const px = track.map((s) => ({ t: s.t, x: s.x == null ? null : s.x * w, y: s.y == null ? null : s.y * h }));
  const bounceTs = (events || []).filter((e) => e.type === 'bounce').map((e) => e.t);
  const hitTs = (events || []).filter((e) => e.type === 'hit').map((e) => e.t);
  for (const shot of rally.shots) {
    const tb = shot.t;
    if (shot.unseen) continue; // a bounce the camera missed: no spot to fit to
    if (tb < px[0].t + 0.1) continue; // from before what was kept
    const cuts = [...hitTs, ...bounceTs.filter((t) => Math.abs(t - tb) > 0.03)];
    const first = shot.n === 1 ? rally.serve : null;
    if (first) cuts.push(first.t);
    const path = pathAround(px, tb, cuts);
    const toObs = (l) => l.map((s) => ({ t: s.t, u: s.x, v: s.y }));
    const anchor = { t: tb, p: [shot.tx / 100, shot.ty / 100, BALL_R] };
    const ends = first && path.pre.length && path.pre[0].t - first.t < 0.15
      ? [{ t: first.t, p: [first.tx / 100, first.ty / 100, BALL_R] }] : [];
    const fps = sampleRate([...path.pre, ...path.post]);
    const enough = (l, span) => l.length >= 6 && l[l.length - 1].t - l[0].t >= span;
    const fit = fitBounce(cam, {
      pre: enough(path.pre, 0.07) ? toObs(path.pre) : [],
      post: enough(path.post, 0.06) ? toObs(path.post) : [],
      anchor, ends, vy: ends.length ? null : { mean: 0, sd: 2 },
    });
    const pre = sane(fit.pre, true), post = sane(fit.post, false);
    const est = combine(pre, post);
    shot.spin = est ? { ...est, fps, pre: !!pre, post: !!post, speed: pre?.speed ?? post?.speed ?? null } : { fps, none: true };
  }
}

// A fit that came out physically impossible (or badly off the path) is no
// use as evidence.
function sane(f, back) {
  if (!f) return null;
  if (f.speed > 40 || f.speed < 0.5) return null;
  if (back ? f.v[2] > 0.2 : f.v[2] < -0.2) return null;
  if (f.rms > 4) return null;
  return f;
}

// ------------------------------------------------------------- labels ---

// What to call an estimate, or null when it's too unsure to say.
export function spinLabel(est) {
  if (!est || est.none) return null;
  const { rps, lo, hi } = est;
  if (hi - lo > 110) return null;
  const a = Math.abs(rps);
  if (lo > -8 && hi < 8) return { kind: 'flat', text: 'Little spin' };
  if (rps >= 0) {
    if (lo < 0 && a < 15) return { kind: 'flat', text: 'Little spin' };
    if (a >= 60) return { kind: 'top', text: 'Heavy topspin' };
    if (a >= 25) return { kind: 'top', text: 'Topspin' };
    return { kind: 'top', text: 'Light topspin' };
  }
  if (hi > 0 && a < 15) return { kind: 'flat', text: 'Little spin' };
  if (a >= 45) return { kind: 'back', text: 'Heavy backspin' };
  if (a >= 20) return { kind: 'back', text: 'Backspin' };
  return { kind: 'back', text: 'Light backspin' };
}

// Spin as revolutions per minute, rounded to what the estimate can support.
export function rpmText(rps) {
  const rpm = Math.abs(rps) * 60;
  const step = rpm < 1500 ? 100 : 250;
  return `${(Math.round(rpm / step) * step).toLocaleString('en-US')} rpm`;
}

// The words for a shot's estimate: the kind of spin, then how much when the
// camera was quick enough to say. Below SPIN_FPS only the kind is given, as
// rough. null when it's too unsure to call.
export function spinWords(est) {
  const l = spinLabel(est);
  if (!l) return null;
  const rough = !(est.fps >= SPIN_FPS);
  const amount = rough ? `rough at ${Math.round(est.fps)} fps` : l.kind === 'flat' ? '' : `about ${rpmText(est.rps)}`;
  return { ...l, rough, amount };
}
