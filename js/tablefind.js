// Finding the table from one tap on it, wherever the phone is.
//
// A table tennis table is mostly straight white lines: 2 cm lines along its
// four edges, a 3 mm line down the middle, and the white band along the top
// of the net. Those are found in the picture as thin bright lines, and the
// camera is worked out that lays a model of the table's lines onto them:
// where the phone is, which way it points and how wide its lens is. So the
// table is found from beside it or from an end, close up or far back, held
// high or low, with its ends or its near edge out of the picture; and how
// the hidden part lies follows from the part that can be seen.
//
// Thousands of first guesses are scored at once, the best few are refined,
// and the one that lays the most of its lines on white lines in the picture
// wins, as long as the tap is on its top, its top has the table's colour
// right up to its lines, and something across the table (an end, or the
// net) says where it is along its length. A table whose edge lines run on
// past its corners is likely the wrong one (the net's band taken for an
// end, say), and ranks lower.
//
// Units: table centimetres (x along the table from its left end, y across
// it away from the camera, z up), the camera as in geometry.js: p = [x, y,
// z, yaw, pitch, roll, log of the focal length in pixels].

import { TABLE, cameraAxes } from './geometry.js';

const L = TABLE.L, W = TABLE.W;
const NET_TOP = 14.5; // the middle of the net's white band (cm up)
const NEAR = 0, FAR = 1, MID = 2, LEFT = 3, RIGHT = 4, NET = 5;
const NAMES = ['near', 'far', 'middle', 'left end', 'right end', 'net'];
// How much each line counts: the centre line is thin and the first to fade.
const WEIGHT = [1, 1, 0.7, 1, 1, 1];
const RADII = [1, 2, 3, 5]; // box blurs for the ridge sizes: about 2 to 12 px wide

// The model: points along each white line, with the line's direction.
const MODEL = (() => {
  const m = { x: [], y: [], z: [], dx: [], dy: [], f: [] };
  const add = (x, y, z, dx, dy, f) => { m.x.push(x); m.y.push(y); m.z.push(z); m.dx.push(dx); m.dy.push(dy); m.f.push(f); };
  const step = 6;
  for (let x = 3; x <= L - 3; x += step) {
    add(x, 1, 0, 1, 0, NEAR);
    add(x, W - 1, 0, 1, 0, FAR);
    add(x, W / 2, 0, 1, 0, MID);
  }
  for (let y = 3; y <= W - 3; y += step) {
    add(1, y, 0, 0, 1, LEFT);
    add(L - 1, y, 0, 0, 1, RIGHT);
  }
  for (let y = -12; y <= W + 12; y += step) add(L / 2, y, NET_TOP, 0, 1, NET);
  const n = m.x.length;
  return { n, x: Float64Array.from(m.x), y: Float64Array.from(m.y), z: Float64Array.from(m.z), dx: Float64Array.from(m.dx), dy: Float64Array.from(m.dy), f: Uint8Array.from(m.f) };
})();

// --------------------------------------------------------- white lines ---

// Box blur, three times over: close to a Gaussian, and as quick for any size.
function boxH(src, dst, w, h, r) {
  const k = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let s = 0;
    for (let i = -r - 1; i < r; i++) s += src[o + Math.min(w - 1, Math.max(0, i))];
    for (let x = 0; x < w; x++) {
      s += src[o + Math.min(w - 1, x + r)] - src[o + Math.max(0, x - r - 1)];
      dst[o + x] = s * k;
    }
  }
}
function boxV(src, dst, w, h, r) {
  const k = 1 / (2 * r + 1);
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r - 1; i < r; i++) s += src[Math.min(h - 1, Math.max(0, i)) * w + x];
    for (let y = 0; y < h; y++) {
      s += src[Math.min(h - 1, y + r) * w + x] - src[Math.max(0, y - r - 1) * w + x];
      dst[y * w + x] = s * k;
    }
  }
}
function blur(src, out, tmp, w, h, r) {
  boxH(src, tmp, w, h, r);
  boxV(tmp, out, w, h, r);
  for (let k = 0; k < 2; k++) {
    boxH(out, tmp, w, h, r);
    boxV(tmp, out, w, h, r);
  }
}

const bil = (a, w, x, y) => {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, p = yi * w + xi;
  return (a[p] * (1 - fx) + a[p + 1] * fx) * (1 - fy) + (a[p + w] * (1 - fx) + a[p + w + 1] * fx) * fy;
};

// Thin bright lines (ridges) in the picture, at several widths: where each
// one's middle is, to part of a pixel, and which way it runs. Only lines
// that are white or grey, and brighter than both sides, count.
export function findRidges(img) {
  const { width: w, height: h, data } = img;
  const n = w * h;
  const Y = new Float32Array(n), sat = new Float32Array(n);
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    Y[p] = (r + g + b) / 3;
    const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
    const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
    sat[p] = mx ? (mx - mn) / mx : 0;
  }
  const best = new Float32Array(n), nxA = new Float32Array(n), nyA = new Float32Array(n), sc = new Uint8Array(n);
  const B = new Float32Array(n), T = new Float32Array(n), Y1 = new Float32Array(n);
  RADII.forEach((r, si) => {
    blur(Y, B, T, w, h, r);
    if (si === 0) Y1.set(B);
    const norm = ((3 * ((2 * r + 1) ** 2 - 1)) / 12) ** 0.75; // σ^1.5
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1, p = y * w + 1; x < w - 1; x++, p++) {
        const ixx = B[p - 1] - 2 * B[p] + B[p + 1];
        const iyy = B[p - w] - 2 * B[p] + B[p + w];
        const ixy = (B[p - w - 1] + B[p + w + 1] - B[p - w + 1] - B[p + w - 1]) / 4;
        const m = (ixx + iyy) / 2, d = Math.sqrt(((ixx - iyy) / 2) ** 2 + ixy * ixy);
        const lam = m - d; // the curvature across a bright line: strongly negative
        const s = -lam * norm;
        if (s <= best[p]) continue;
        best[p] = s;
        let vx = ixy, vy = lam - ixx;
        if (Math.abs(vx) + Math.abs(vy) < 1e-9) { vx = lam - iyy; vy = ixy; }
        const l = Math.hypot(vx, vy) || 1;
        nxA[p] = vx / l;
        nyA[p] = vy / l;
        sc[p] = si;
      }
    }
  });
  const px = [], py = [], tx = [], ty = [], ht = [];
  const on = new Int32Array(n).fill(-1);
  for (let y = 3; y < h - 3; y++) {
    for (let x = 3, p = y * w + 3; x < w - 3; x++, p++) {
      const s0 = best[p];
      if (s0 < 2) continue;
      const nx = nxA[p], ny = nyA[p];
      const sa = bil(best, w, x + nx, y + ny), sb = bil(best, w, x - nx, y - ny);
      if (s0 < sa || s0 <= sb) continue;
      // Where the line's middle is. The blur puts the peak of a line only a
      // pixel wide up to a pixel off it, toward whichever side is brighter
      // (from a phone stood low beside the table, its long edges are that
      // thin): for the thinnest, the brightest of this pixel and the two
      // either side across it.
      let cx = x, cy = y, o = null;
      if (sc[p] === 0) {
        const yA = bil(Y, w, x + nx, y + ny), yB = bil(Y, w, x - nx, y - ny);
        if (yA > Y[p] && yA >= yB) { cx = x + nx; cy = y + ny; }
        else if (yB > Y[p]) { cx = x - nx; cy = y - ny; }
        if (cx !== x) {
          const c0 = bil(Y, w, cx, cy), c1 = bil(Y, w, cx + nx, cy + ny), c2 = bil(Y, w, cx - nx, cy - ny);
          const dn = c1 - 2 * c0 + c2;
          o = dn < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (c2 - c1)) / dn)) : 0;
        }
      }
      const q = Math.round(cy) * w + Math.round(cx);
      // How much brighter than either side, at the right distance for its width.
      const off = RADII[sc[p]] * 1.6 + 1.5;
      const ax = cx + nx * off, ay = cy + ny * off, bx = cx - nx * off, by = cy - ny * off;
      if (ax < 0 || ay < 0 || bx < 0 || by < 0 || ax > w - 2 || bx > w - 2 || ay > h - 2 || by > h - 2) continue;
      const yc = Y[q], y1 = bil(Y, w, ax, ay), y2 = bil(Y, w, bx, by);
      const lo = Math.min(yc - y1, yc - y2), mean = yc - (y1 + y2) / 2;
      if (lo < 6 || mean < 16 || yc < 60 || sat[q] > 0.4) continue;
      // A painted line has sharp sides; the shine of a light is a soft blob.
      // Wide ones are judged on a lightly blurred copy, where camera grain
      // alone makes no steep steps; thin ones on the picture itself, as the
      // blur would flatten them.
      const S = sc[p] ? Y1 : Y;
      let s1 = 0, s2 = 0;
      for (let k = 0; k < off; k += 0.5) {
        const a0 = bil(S, w, cx + nx * k, cy + ny * k), a1 = bil(S, w, cx + nx * (k + 1), cy + ny * (k + 1));
        const b0 = bil(S, w, cx - nx * k, cy - ny * k), b1 = bil(S, w, cx - nx * (k + 1), cy - ny * (k + 1));
        if (a0 - a1 > s1) s1 = a0 - a1;
        if (b0 - b1 > s2) s2 = b0 - b1;
      }
      if (Math.min(s1, s2) < 0.2 * mean) continue;
      if (o === null) {
        const den = sa - 2 * s0 + sb;
        o = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (sb - sa)) / den)) : 0;
      }
      if (on[q] >= 0) continue; // that pixel's line is in already
      on[q] = px.length;
      px.push(cx + 0.5 + o * nx);
      py.push(cy + 0.5 + o * ny);
      tx.push(-ny);
      ty.push(nx);
      ht.push(mean);
    }
  }
  return { w, h, n: px.length, x: Float32Array.from(px), y: Float32Array.from(py), tx: Float32Array.from(tx), ty: Float32Array.from(ty), height: Float32Array.from(ht), on, near: nearestMap(on, w, h) };
}

// For every pixel, the nearest ridge pixel (its index, or -1): an exact
// distance transform (Felzenszwalb and Huttenlocher) that keeps where the
// nearest one is.
function nearestMap(on, w, h) {
  const BIG = 1e7;
  const colD = new Float64Array(w * h), colY = new Int32Array(w * h);
  for (let x = 0; x < w; x++) {
    let last = -BIG;
    for (let y = 0; y < h; y++) {
      const p = y * w + x;
      if (on[p] >= 0) last = y;
      colD[p] = y - last;
      colY[p] = last;
    }
    last = BIG;
    for (let y = h - 1; y >= 0; y--) {
      const p = y * w + x;
      if (on[p] >= 0) last = y;
      if (last - y < colD[p]) { colD[p] = last - y; colY[p] = last; }
    }
  }
  const near = new Int32Array(w * h).fill(-1);
  const v = new Int32Array(w), z = new Float64Array(w + 1);
  const fq = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let q = 0; q < w; q++) { const d = colD[o + q]; fq[q] = d >= BIG / 2 ? 1e14 : d * d; }
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < w; q++) {
      let s = (fq[q] + q * q - (fq[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (fq[q] + q * q - (fq[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < w; q++) {
      while (z[k + 1] < q) k++;
      const c = v[k];
      if (fq[c] < 1e13) near[o + q] = colY[o + c] * w + c;
    }
  }
  return near;
}

// ------------------------------------------------------------- the camera ---

function camera(p, w, h) {
  const f = Math.exp(p[6]);
  const { fw, rt, up } = cameraAxes(p);
  return { f, fw, rt, up, C: [p[0], p[1], p[2]], cx: w / 2, cy: h / 2 };
}

// Where a table point (cm) is in the picture, or null behind the camera.
function proj(c, X, Y, Z) {
  const dx = X - c.C[0], dy = Y - c.C[1], dz = Z - c.C[2];
  const z = c.fw[0] * dx + c.fw[1] * dy + c.fw[2] * dz;
  if (z < 10) return null;
  return [c.cx + (c.f * (c.rt[0] * dx + c.rt[1] * dy + c.rt[2] * dz)) / z, c.cy - (c.f * (c.up[0] * dx + c.up[1] * dy + c.up[2] * dz)) / z];
}

// Where the ray through a pixel meets the table's plane, or null.
function onPlane(c, u, v) {
  const a = (u - c.cx) / c.f, b = (v - c.cy) / c.f;
  const d = [c.fw[0] + a * c.rt[0] - b * c.up[0], c.fw[1] + a * c.rt[1] - b * c.up[1], c.fw[2] + a * c.rt[2] - b * c.up[2]];
  if (d[2] >= -1e-6) return null;
  const s = -c.C[2] / d[2];
  return [c.C[0] + s * d[0], c.C[1] + s * d[1]];
}

// ------------------------------------------------------------ the match ---

// Lay the model on the ridges with camera p. For each model point in the
// picture: the nearest ridge pixel, if it runs the same way (within about
// 30°) and lies within `reach` pixels. Fills `m` (reused) and returns it.
function lay(p, R, reach, m) {
  const { w, h } = R;
  const c = camera(p, w, h);
  m.vis = 0;
  m.score = 0;
  m.weight = 0;
  for (let k = 0; k < 6; k++) { m.seen[k] = 0; m.hit[k] = 0; }
  const cos30 = 0.866;
  for (let i = 0; i < MODEL.n; i++) {
    m.ok[i] = 0;
    const X = MODEL.x[i], Y = MODEL.y[i], Z = MODEL.z[i];
    const q = proj(c, X, Y, Z);
    if (!q || q[0] < 3 || q[1] < 3 || q[0] > w - 4 || q[1] > h - 4) continue;
    const q2 = proj(c, X + MODEL.dx[i], Y + MODEL.dy[i], Z);
    if (!q2) continue;
    let ex = q2[0] - q[0], ey = q2[1] - q[1];
    const el = Math.hypot(ex, ey);
    if (el < 1e-6) continue;
    ex /= el;
    ey /= el;
    const fi = MODEL.f[i], wt = WEIGHT[fi];
    m.vis++;
    m.seen[fi]++;
    m.weight += wt;
    m.u[i] = q[0];
    m.v[i] = q[1];
    const np = R.near[Math.floor(q[1]) * w + Math.floor(q[0])];
    if (np < 0) continue;
    const j = R.on[np];
    const gx = q[0] - R.x[j], gy = q[1] - R.y[j];
    if (gx * gx + gy * gy > reach * reach) continue;
    if (Math.abs(ex * R.tx[j] + ey * R.ty[j]) < cos30) continue;
    // Across the ridge: how far off the line the model point is.
    const nx = -R.ty[j], ny = R.tx[j];
    const d = gx * nx + gy * ny;
    m.ok[i] = 1;
    m.j[i] = j;
    m.d[i] = d;
    const t = d / reach;
    const s = Math.max(0, 1 - t * t) * wt;
    m.score += s;
    if (Math.abs(d) < 2.5) m.hit[fi]++;
  }
  return m;
}

const newMatch = () => ({
  ok: new Uint8Array(MODEL.n), j: new Int32Array(MODEL.n), d: new Float64Array(MODEL.n),
  u: new Float64Array(MODEL.n), v: new Float64Array(MODEL.n),
  seen: new Int32Array(6), hit: new Int32Array(6), vis: 0, score: 0, weight: 0,
});

// Where the tap lands on the table (cm), for camera p.
function tapAt(p, R, tap) {
  return onPlane(camera(p, R.w, R.h), tap[0], tap[1]);
}
const onTop = (t, m = 2) => t && t[0] > -m && t[0] < L + m && t[1] > -m && t[1] < W + m;

// Refine camera p (Levenberg-Marquardt), matching again each round, with
// the reach narrowing as it closes in. Priors: the lens is about as wide as
// f0 says, the phone is held about level, and the tap stays on the table.
function refine(p, R, tap, f0, rounds = [18, 12, 8, 5, 3.5, 2.5], iters = 4) {
  p = p.slice();
  const m = newMatch();
  const steps = [0.4, 0.4, 0.4, 5e-4, 5e-4, 5e-4, 5e-4];
  const lf0 = Math.log(f0);
  let lambda = 1e-2;
  for (const reach of rounds) {
    for (let it = 0; it < iters; it++) {
      lay(p, R, reach, m);
      const idx = [];
      for (let i = 0; i < MODEL.n; i++) if (m.ok[i]) idx.push(i);
      if (idx.length < 8) return null;
      // Residuals: across each matched ridge (Tukey-weighted), then the priors.
      const resid = (q) => {
        const c = camera(q, R.w, R.h);
        const r = new Float64Array(idx.length + 3);
        for (let k = 0; k < idx.length; k++) {
          const i = idx[k], j = m.j[i];
          const a = proj(c, MODEL.x[i], MODEL.y[i], MODEL.z[i]);
          if (!a) { r[k] = reach; continue; }
          r[k] = (a[0] - R.x[j]) * -R.ty[j] + (a[1] - R.y[j]) * R.tx[j];
        }
        r[idx.length] = ((q[6] - lf0) / 0.12) * 1.5;
        r[idx.length + 1] = (q[5] / 0.25) * 1.0;
        const t = onPlane(c, tap[0], tap[1]);
        const out = t ? Math.max(0, -t[0], t[0] - L, -t[1], t[1] - W) : 50;
        r[idx.length + 2] = out * 0.5;
        return r;
      };
      const r0 = resid(p);
      const wts = new Float64Array(r0.length).fill(1);
      for (let k = 0; k < idx.length; k++) {
        const t = r0[k] / reach;
        wts[k] = t * t < 1 ? (1 - t * t) ** 2 * WEIGHT[MODEL.f[idx[k]]] : 0;
      }
      const J = steps.map((st, a) => {
        const q = p.slice();
        q[a] += st;
        const r1 = resid(q);
        return r1.map((v, k) => (v - r0[k]) / st);
      });
      const A = new Float64Array(49), g = new Float64Array(7);
      for (let a = 0; a < 7; a++) {
        for (let k = 0; k < r0.length; k++) g[a] += J[a][k] * wts[k] * r0[k];
        for (let b = a; b < 7; b++) {
          let s = 0;
          for (let k = 0; k < r0.length; k++) s += J[a][k] * wts[k] * J[b][k];
          A[a * 7 + b] = A[b * 7 + a] = s;
        }
      }
      const cost = (r) => { let s = 0; for (let k = 0; k < r.length; k++) s += wts[k] * Math.min(r[k] * r[k], reach * reach); return s; };
      const c0 = cost(r0);
      let moved = false;
      for (let tries = 0; tries < 6; tries++) {
        const M = Array.from(A);
        for (let a = 0; a < 7; a++) M[a * 8] += lambda * (A[a * 8] + 1e-6);
        const d = solve7(M, g);
        if (!d) { lambda *= 10; continue; }
        const q = p.map((v, a) => v - d[a]);
        if (q[2] < 5) { lambda *= 10; continue; }
        if (cost(resid(q)) < c0) {
          p = q;
          lambda = Math.max(1e-5, lambda / 3);
          moved = true;
          break;
        }
        lambda *= 5;
      }
      if (!moved) break;
    }
  }
  return p;
}

function solve7(A, b) {
  const n = 7;
  const M = [];
  for (let r = 0; r < n; r++) M.push([...A.slice(r * n, r * n + n), b[r]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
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

// ------------------------------------------------------ first guesses ---

// Phones beside the table (on the near side: the far side is the same table
// turned round), at an end and at a corner, at many distances and heights.
// Each is pointed so the tap lands on one of a spread of spots on the table
// top, held level. f: the focal length to start from.
const PLACES = (() => {
  const out = [];
  for (const back of [20, 35, 55, 80, 115, 160, 220, 300]) {
    for (const up of [20, 40, 60, 85, 115]) for (const x of [L * 0.15, L * 0.35, L / 2, L * 0.65, L * 0.85]) out.push([x, -back, up]);
  }
  for (const back of [20, 50, 90, 150, 220]) for (const up of [30, 60, 100]) for (const y of [W * 0.2, W / 2, W * 0.8]) out.push([-back, y, up]);
  for (const [x, y] of [[-60, -60], [-30, -120], [-120, -30]]) for (const up of [50, 100]) out.push([x, y, up]);
  return out;
})();
const SPOTS = [];
for (let i = 0; i < 10; i++) for (let j = 0; j < 5; j++) SPOTS.push([((i + 0.5) / 10) * L, ((j + 0.5) / 5) * W]);

function firstGuesses(tap, f, w, h) {
  const out = [];
  const a = (tap[0] - w / 2) / f, b = (tap[1] - h / 2) / f;
  const n1 = Math.sqrt(1 + a * a + b * b), nb = Math.sqrt(1 + b * b), beta = Math.atan(b);
  const lf = Math.log(f);
  for (const C of PLACES) {
    for (const [tx, ty] of SPOTS) {
      // Turn the camera, level, so the tap's ray goes through this spot.
      const D = [tx - C[0], ty - C[1], -C[2]];
      const dl = Math.hypot(D[0], D[1], D[2]);
      const k = (D[2] / dl) * n1;
      const sn = -k / nb;
      if (sn < -1 || sn > 1) continue;
      const th = Math.asin(sn) - beta;
      const yaw = Math.atan2(D[0], D[1]) - Math.atan2(a, Math.cos(th) - b * Math.sin(th));
      out.push([C[0], C[1], C[2], yaw, th, 0, lf]);
    }
  }
  return out;
}

// --------------------------------------------------------------- colour ---

function colourAt(img, x, y, r = 2) {
  const { data, width: w, height: h } = img;
  let R = 0, G = 0, B = 0, n = 0;
  for (let v = Math.max(0, Math.round(y) - r); v <= Math.min(h - 1, Math.round(y) + r); v++) {
    for (let u = Math.max(0, Math.round(x) - r); u <= Math.min(w - 1, Math.round(x) + r); u++) {
      const i = (v * w + u) * 4;
      R += data[i]; G += data[i + 1]; B += data[i + 2]; n++;
    }
  }
  return n ? [R / n, G / n, B / n] : [0, 0, 0];
}

// A test of whether a pixel's colour could be the table top's, whose colour
// is ref ([r, g, b]): about the same colour (tol: how far its share of red,
// green and blue may be off), lo to hi times as bright. Or that colour gone
// paler: seen at a shallow angle, a top mirrors the room a little, and more
// the flatter it's seen. From a phone stood low beside the table the top
// looks lighter and greyer than from above, its far side most. So the same
// hue with from a quarter of its colour (if about as bright or brighter) to
// `more` times it (if not much brighter) passes too. A grey table has no hue
// to go by.
function colourTest(ref, { tol, lo, hi, more = 1 }) {
  const s0 = ref[0] + ref[1] + ref[2] + 1;
  const d = ref.map((v) => v / s0 - 1 / 3);
  const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const hue = Math.max(...ref) - Math.min(...ref) >= 25;
  return (r, g, b) => {
    const s = r + g + b + 1, ratio = s / s0;
    if (ratio < lo || ratio > hi) return false;
    const c0 = r / s - 1 / 3, c1 = g / s - 1 / 3, c2 = b / s - 1 / 3;
    if (Math.abs(c0 - d[0]) + Math.abs(c1 - d[1]) + Math.abs(c2 - d[2]) < tol) return true;
    if (!hue) return false;
    // How much of the colour is left (1: all of it), and how far off its hue.
    const a = (c0 * d[0] + c1 * d[1] + c2 * d[2]) / dd;
    if (a < 0.25 || a > more || (a <= 1 ? ratio < 0.7 : ratio > 1.3)) return false;
    return Math.abs(c0 - a * d[0]) + Math.abs(c1 - a * d[1]) + Math.abs(c2 - a * d[2]) < tol;
  };
}

// The table's colour around the tap (the middle of the colours near it, so
// a tap on the centre line still gives the table's colour), which pixels
// have it, and the patch of them joined to the tap: the part of the top the
// tap was on, bounded by the white lines (and the net). known: the table's
// colour as found before, if it was (from another view): pixels with that
// colour count too.
function tableColour(img, tap, known = null) {
  const { data, width: w, height: h } = img;
  const ch = [[], [], []];
  const tx = Math.round(tap[0]), ty = Math.round(tap[1]);
  for (let y = Math.max(0, ty - 4); y <= Math.min(h - 1, ty + 4); y++) {
    for (let x = Math.max(0, tx - 4); x <= Math.min(w - 1, tx + 4); x++) {
      const i = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) ch[k].push(data[i + k]);
    }
  }
  const col = ch.map((v) => v.sort((p, q) => p - q)[v.length >> 1]);
  const grey = Math.max(...col) - Math.min(...col) < 25;
  // The tapped spot can be paler than the rest (the far side, from low
  // down): the same hue with more colour passes too.
  const here = colourTest(col, { tol: grey ? 0.05 : 0.085, lo: 0.45, hi: 2.2, more: 1.6 });
  const before = known && knownTest(known);
  const n = w * h;
  const like = new Uint8Array(n);
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (here(r, g, b) || (before && before(r, g, b))) like[p] = 1;
  }
  // The patch joined to the tap (from the nearest pixel of the colour).
  let seed = -1;
  for (let rad = 0; rad <= 4 && seed < 0; rad++) {
    for (let y = ty - rad; y <= ty + rad && seed < 0; y++) {
      for (let x = tx - rad; x <= tx + rad; x++) {
        if (x >= 0 && y >= 0 && x < w && y < h && like[y * w + x]) { seed = y * w + x; break; }
      }
    }
  }
  const pts = [];
  let size = 0, edges = 0;
  if (seed >= 0) {
    const seen = new Uint8Array(n);
    const stack = [seed];
    seen[seed] = 1;
    const all = [];
    let touch = 0;
    while (stack.length) {
      const p = stack.pop();
      all.push(p);
      const x = p % w, y = (p - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touch |= (x === 0 ? 1 : 0) | (y === 0 ? 2 : 0) | (x === w - 1 ? 4 : 0) | (y === h - 1 ? 8 : 0);
      if (x > 0 && like[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack.push(p - 1); }
      if (x < w - 1 && like[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack.push(p + 1); }
      if (y > 0 && like[p - w] && !seen[p - w]) { seen[p - w] = 1; stack.push(p - w); }
      if (y < h - 1 && like[p + w] && !seen[p + w]) { seen[p + w] = 1; stack.push(p + w); }
    }
    size = all.length;
    edges = [1, 2, 4, 8].filter((b) => touch & b).length;
    const step = Math.max(1, Math.floor(all.length / 400));
    for (let k = 0; k < all.length; k += step) pts.push([(all[k] % w) + 0.5, Math.floor(all[k] / w) + 0.5]);
  }
  // A patch that spreads over most of the picture has run into a floor or
  // wall of the same colour: it says little about where the table ends.
  const trusty = size > 30 && size < n * 0.6 && edges < 3;
  return { col, like, pts, size, trusty };
}

// The table top's spots (between its lines, clear of the net).
const TOP = [];
for (const fx of [0.07, 0.2, 0.33, 0.43, 0.57, 0.67, 0.8, 0.93]) for (const fy of [0.12, 0.3, 0.42, 0.58, 0.7, 0.88]) TOP.push([fx * L, fy * W]);

// For camera p: of the top's spots in the picture, the share with the
// table's colour (is the top where the table is?); and of the patch around
// the tap, the share that lands on the top (is the table where the top is?).
function colourFit(p, w, h, tc, margin) {
  const c = camera(p, w, h);
  let seen = 0, same = 0;
  for (const [x, y] of TOP) {
    const q = proj(c, x, y, 0);
    if (!q || q[0] < 2 || q[1] < 2 || q[0] > w - 3 || q[1] > h - 3) continue;
    seen++;
    if (tc.like[Math.floor(q[1]) * w + Math.floor(q[0])]) same++;
  }
  let inside = 0;
  for (const [u, v] of tc.pts) {
    const t = onPlane(c, u, v);
    if (t && t[0] > -margin && t[0] < L + margin && t[1] > -margin && t[1] < W + margin) inside++;
  }
  return { seen, top: seen ? same / seen : 0, patch: tc.pts.length ? inside / tc.pts.length : 1 };
}

// The colour either side of the table's lines, for camera p: an edge of
// the table has the table's colour inside it, and the middle line has it
// on both sides. A camera that lays an edge on the net's band, or on the
// far side of a line, gets this wrong. Each model point of a line takes
// one sample each side; `every` thins them out. Returns the share right
// inside (what counts), and outside, where the floor or wall should be
// another colour (only to look at: often they're the table's colour too).
const SIDES = (() => {
  const out = [];
  for (let i = 0; i < MODEL.n; i++) {
    const f = MODEL.f[i];
    if (f === NET) continue;
    // Inward, across the line on the table (cm).
    const ix = f === LEFT ? 1 : f === RIGHT ? -1 : 0, iy = f === NEAR ? 1 : f === FAR ? -1 : f === MID ? 1 : 0;
    out.push([i, ix, iy]);
  }
  return out;
})();
function sideColours(p, w, h, tc, every = 1) {
  const c = camera(p, w, h);
  let inN = 0, inOk = 0, outN = 0, outOk = 0;
  const look = (q) => {
    if (!q || q[0] < 1 || q[1] < 1 || q[0] > w - 2 || q[1] > h - 2) return -1;
    return tc.like[Math.floor(q[1]) * w + Math.floor(q[0])];
  };
  for (let k = 0; k < SIDES.length; k += every) {
    const [i, ix, iy] = SIDES[k];
    const X = MODEL.x[i], Y = MODEL.y[i];
    const q = proj(c, X, Y, 0);
    if (!q || q[0] < 3 || q[1] < 3 || q[0] > w - 4 || q[1] > h - 4) continue;
    // Far enough from the line to clear it, at least 2 px in the picture.
    const q1 = proj(c, X + ix, Y + iy, 0);
    if (!q1) continue;
    const step = Math.max(4, 2.5 / (Math.hypot(q1[0] - q[0], q1[1] - q[1]) || 1)); // cm
    const a = look(proj(c, X + ix * step, Y + iy * step, 0));
    const b = look(proj(c, X - ix * step, Y - iy * step, 0));
    if (MODEL.f[i] === MID) {
      for (const v of [a, b]) if (v >= 0) { inN++; inOk += v; }
    } else {
      if (a >= 0) { inN++; inOk += a; }
      if (b >= 0) { outN++; outOk += 1 - b; }
    }
  }
  return { inside: inN ? inOk / inN : 1, outside: outN ? outOk / outN : 1, n: inN };
}

// A table's edge lines stop at its corners. Where a camera puts a corner
// and the white line runs on straight past it, the "corner" is the middle
// of a longer line: most often the net's band taken for an end of the
// table, or one end of the table taken for the other. For each edge line
// and each end of it, sample the line carried on past the corner and say
// how many of those carry on with a white line there: corners overrun.
const RUNS = (() => {
  const out = [];
  for (const [x0, y0, dx, dy] of [
    [0, 1, -1, 0], [L, 1, 1, 0], [0, W - 1, -1, 0], [L, W - 1, 1, 0], // near and far edges, past each end
    [1, 0, 0, -1], [1, W, 0, 1], [L - 1, 0, 0, -1], [L - 1, W, 0, 1], // the ends, past each side
  ]) {
    const pts = [];
    for (let k = 5; k <= 33; k += 4) pts.push([x0 + dx * k, y0 + dy * k]);
    out.push({ pts, dx, dy });
  }
  return out;
})();
function overruns(p, R) {
  const { w, h } = R;
  const c = camera(p, w, h);
  let over = 0;
  for (const run of RUNS) {
    let vis = 0, hit = 0;
    for (const [X, Y] of run.pts) {
      const q = proj(c, X, Y, 0), q2 = proj(c, X + run.dx, Y + run.dy, 0);
      if (!q || !q2 || q[0] < 3 || q[1] < 3 || q[0] > w - 4 || q[1] > h - 4) continue;
      let ex = q2[0] - q[0], ey = q2[1] - q[1];
      const el = Math.hypot(ex, ey);
      if (el < 1e-6) continue;
      ex /= el;
      ey /= el;
      vis++;
      const np = R.near[Math.floor(q[1]) * w + Math.floor(q[0])];
      if (np < 0) continue;
      const j = R.on[np];
      const gx = q[0] - R.x[j], gy = q[1] - R.y[j];
      if (gx * gx + gy * gy > 9 || Math.abs(ex * R.tx[j] + ey * R.ty[j]) < 0.866) continue;
      hit++;
    }
    if (vis >= 4 && hit >= 3 && hit >= 0.6 * vis) over++;
  }
  return over;
}

// ---------------------------------------------------------------- find ---

// img: ImageData (or anything with its width, height and data). tap:
// [x, y] in its pixels, on the table top. f0: the lens's likely focal
// length in its pixels. Returns { fail, ... } or { corners, camera, f,
// fit, parts, colour, ... }.
export function findTable(img, tap, { f0 = 0.75 * img.width, ridges = null, rgb = null } = {}) {
  const R = ridges || findRidges(img);
  const { w, h } = R;
  const why = (reason, extra) => ({ fail: reason, ridges: R.n, ...extra });
  if (R.n < 30) return why('lines');
  const tc = tableColour(img, tap, rgb);
  // Score every first guess with a wide reach, keep the best few that differ.
  const m = newMatch();
  const scored = [];
  for (const g of firstGuesses(tap, f0, w, h)) {
    const cf = colourFit(g, w, h, tc, 25);
    if (cf.seen >= 4 && cf.top < 0.35) continue;
    lay(g, R, 16, m);
    if (m.vis < 12) continue;
    const sc = sideColours(g, w, h, tc, 3);
    const s = m.score * (tc.trusty ? cf.patch ** 2 : 1) * (0.3 + 0.7 * cf.top) * (0.2 + 0.8 * sc.inside);
    scored.push({ p: g, s });
  }
  scored.sort((a, b) => b.s - a.s);
  // Refine the best 30 that differ and judge each. When none of them passes,
  // go on down the list, 30 at a time: some views the first guesses only
  // come near (from a couple of metres back with the near corners cut off,
  // say), and refining one is quick next to scoring them all.
  let best = null;
  const kept = [];
  let i = 0;
  for (let round = 0; round < 6 && !best?.ok && i < scored.length; round++) {
    for (let n = 0; n < 30 && i < scored.length; ) {
      const g = scored[i++];
      const at = marks(g.p, w, h);
      if (kept.some((k) => samePlace(k, at))) continue;
      kept.push(at);
      n++;
      const p = refine(g.p, R, tap, f0);
      if (!p) continue;
      const res = judge(p, R, img, tap, tc, f0);
      if (res && (!best || res.rank > best.rank)) best = res;
    }
  }
  if (!best) return why('fit');
  if (!best.ok) return why(best.fail, { best, tried: kept.length });
  return { ...best, rgb: tc.col, tried: kept.length };
}

// ------------------------------------------------------ finding it again ---

// The phone has been put down somewhere else since the table was found
// (scanned with the phone in the hand, then stood beside the table): find
// the table again with no tap, from its colour as found before (rgb). The
// biggest patches of that colour are tried in turn as if they had been
// tapped, each at the spot furthest inside it, and the best table wins.
// Best given a bigger picture than the tracker's (960 wide, say): a phone
// stood beside the table is often further back and lower than one held
// over it, and its lines are thinner. Returns as findTable does, with
// `seed`: the spot that found it, and `seeds`: the spots tried.
export function findTableAgain(img, rgb, { f0 = 0.75 * img.width, ridges = null, most = 3 } = {}) {
  const R = ridges || findRidges(img);
  if (R.n < 30) return { fail: 'lines', ridges: R.n, seeds: [] };
  const seeds = colourSeeds(img, rgb, most, R);
  if (!seeds.length) return { fail: 'colour', ridges: R.n, seeds };
  let best = null, why = null;
  for (const seed of seeds) {
    const res = findTable(img, seed, { f0, ridges: R, rgb });
    if (res.fail) { why ||= res.fail; continue; }
    if (!best || res.rank > best.rank) best = { ...res, seed };
  }
  return best ? { ...best, seeds } : { fail: why || 'fit', ridges: R.n, seeds };
}

// The table's colour as found before, from another view (rgb): a little
// more lenient than for a tap (see tableColour), as the light on the table
// changes with where it's seen from. A grey table's colour says little, so
// how light it is must say more.
function knownTest(rgb) {
  const grey = Math.max(...rgb) - Math.min(...rgb) < 25;
  return grey ? colourTest(rgb, { tol: 0.06, lo: 0.6, hi: 1.6 }) : colourTest(rgb, { tol: 0.1, lo: 0.4, hi: 2.5, more: 1.15 });
}

// Spots to try as taps on a table of colour rgb: in each of the biggest
// patches of that colour, the spot furthest from its edges (so clear of
// the white lines, and of the table's own edges). A patch must be a few
// pixels thick throughout to count as one: a thin join (a table leg, a
// line too faint to part them) doesn't make the floor and the top one.
function colourSeeds(img, rgb, most, R) {
  const { data, width: w, height: h } = img;
  const n = w * h;
  const like = knownTest(rgb);
  // The white lines part the patches, even a line faint enough to pass
  // for the colour (a grey table's far edge against a grey wall).
  const line = new Uint8Array(n);
  for (let j = 0; j < R.n; j++) {
    const p = Math.floor(R.y[j]) * w + Math.floor(R.x[j]);
    line[p] = line[p - 1] = line[p + 1] = line[p - w] = line[p + w] = 1;
  }
  const d = new Uint16Array(n); // how far inside the colour (city-block)
  for (let y = 0, p = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++, i += 4) {
      if (line[p]) continue;
      if (!like(data[i], data[i + 1], data[i + 2])) continue;
      d[p] = Math.min(y ? d[p - w] : 0, x ? d[p - 1] : 0) + 1;
    }
  }
  for (let y = h - 1, p = n - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--, p--) {
      if (!d[p]) continue;
      d[p] = Math.min(d[p], Math.min(y < h - 1 ? d[p + w] : 0, x < w - 1 ? d[p + 1] : 0) + 1);
    }
  }
  const THICK = 2;
  const seen = new Uint8Array(n);
  const patches = [];
  const stack = [];
  for (let p0 = 0; p0 < n; p0++) {
    if (d[p0] < THICK || seen[p0]) continue;
    let size = 0, best = p0;
    seen[p0] = 1;
    stack.push(p0);
    while (stack.length) {
      const p = stack.pop();
      size++;
      if (d[p] > d[best]) best = p;
      const x = p % w;
      if (x > 0 && d[p - 1] >= THICK && !seen[p - 1]) { seen[p - 1] = 1; stack.push(p - 1); }
      if (x < w - 1 && d[p + 1] >= THICK && !seen[p + 1]) { seen[p + 1] = 1; stack.push(p + 1); }
      if (p >= w && d[p - w] >= THICK && !seen[p - w]) { seen[p - w] = 1; stack.push(p - w); }
      if (p < n - w && d[p + w] >= THICK && !seen[p + w]) { seen[p + w] = 1; stack.push(p + w); }
    }
    if (size >= n * 0.002 && d[best] >= 3) patches.push({ size, best });
  }
  patches.sort((a, b) => b.size - a.size);
  return patches.slice(0, most).map(({ best }) => [(best % w) + 0.5, Math.floor(best / w) + 0.5]);
}

// Where a guess puts the table's corners and middle in the picture. Two
// guesses that put them all within a few pixels of each other are the same.
function marks(p, w, h) {
  const c = camera(p, w, h);
  return [[0, 0], [L, 0], [L, W], [0, W], [L / 2, W / 2]].map(([x, y]) => proj(c, x, y, 0));
}
function samePlace(a, b) {
  for (let k = 0; k < a.length; k++) {
    const qa = a[k], qb = b[k];
    if (!qa || !qb) return false;
    if (Math.hypot(qa[0] - qb[0], qa[1] - qb[1]) > 10) return false;
  }
  return true;
}

// How good camera p is: which lines it lays on white lines in the picture,
// whether the tap is on the table's top, whether the top has the colour
// that was tapped and the tapped patch lies on the top, and whether the lens
// is about as wide as expected. ok, or why not.
function judge(p, R, img, tap, tc, f0) {
  const { w, h } = R;
  const m = lay(p, R, 3, newMatch());
  if (m.vis < 10) return null;
  const t = tapAt(p, R, tap);
  const cf = colourFit(p, w, h, tc, 4);
  const sc = sideColours(p, w, h, tc);
  const over = overruns(p, R);
  const parts = {};
  let hitW = 0, seenW = 0;
  for (let k = 0; k < 6; k++) {
    parts[NAMES[k]] = { seen: m.seen[k], hit: m.hit[k] };
    hitW += m.hit[k] * WEIGHT[k];
    // The middle line is thin, and often too faint to find at all: it
    // counts when it is found, but isn't held against a match when not.
    if (k !== MID || m.hit[k] >= 0.3 * m.seen[k]) seenW += m.seen[k] * WEIGHT[k];
  }
  const fit = hitW / (seenW || 1);
  const good = (k, need) => m.hit[k] >= need && m.hit[k] >= 0.45 * m.seen[k];
  // Something across the table must be seen to say where it is along it,
  // and two lines along it (its edges and middle), or one and an end.
  const across = good(LEFT, 5) || good(RIGHT, 5) || good(NET, 5);
  const lines = [NEAR, FAR, MID].filter((k) => good(k, 6)).length + [LEFT, RIGHT].filter((k) => good(k, 5)).length;
  const lens = Math.log(Math.exp(p[6]) / f0);
  const c = camera(p, w, h);
  const corner = (x, y) => proj(c, x, y, 0) || [NaN, NaN];
  let corners = { nl: corner(0, 0), nr: corner(L, 0), fr: corner(L, W), fl: corner(0, W) };
  // A camera on the far side sees the same table turned round: name the
  // corners from where it is.
  if (p[1] > W / 2) corners = { nl: corners.fr, nr: corners.fl, fr: corners.nl, fl: corners.nr };
  const inPic = (q) => q[0] >= 0 && q[1] >= 0 && q[0] <= w && q[1] <= h;
  let fail = null;
  if (!onTop(t)) fail = 'tap';
  else if (cf.seen >= 4 && cf.top < 0.6) fail = 'colour';
  else if (tc.trusty && cf.patch < 0.8) fail = 'colour';
  else if (sc.n >= 10 && sc.inside < 0.6) fail = 'colour';
  else if (!across) fail = 'along';
  else if (lines < 2) fail = 'lines';
  else if (Math.abs(lens) > 0.35) fail = 'lens';
  else if (fit < 0.5) fail = 'fit';
  if (Object.values(corners).some((q) => !Number.isFinite(q[0]))) fail ||= 'fit';
  // Each corner a white line runs on past halves the rank (a table seen
  // against a white skirting board can have one or two that do).
  const rank = hitW * fit * (tc.trusty ? cf.patch ** 2 : 1) * (0.3 + 0.7 * cf.top) * sc.inside ** 2
    * Math.exp(-((lens / 0.15) ** 2) / 2) * (fail ? 0.5 : 1) * 0.5 ** over;
  return {
    ok: !fail, fail, rank,
    corners, camera: p, f: Math.exp(p[6]), fit, colour: cf.top, patch: cf.patch, sides: sc, over, parts,
    seen: Object.fromEntries(Object.entries(corners).map(([k, q]) => [k, inPic(q)])),
    lensRatio: Math.exp(p[6]) / f0,
  };
}

// For the tests.
export const _inside = { lay, refine, newMatch, judge, firstGuesses, camera, proj, tapAt, MODEL, tableColour, colourFit, sideColours, overruns, colourSeeds, colourTest };
