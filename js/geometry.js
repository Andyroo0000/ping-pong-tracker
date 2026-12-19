// Table geometry: homography between camera pixels and the table surface.

export const TABLE = { L: 274, W: 152.5 }; // cm

// Solve the 3x3 homography H (row-major, H[8] = 1) that maps src[i] -> dst[i].
export function solveHomography(src, dst) {
  const A = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  const n = 8;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k];
    }
  }
  const h = [];
  for (let i = 0; i < n; i++) h.push(A[i][n] / A[i][i]);
  h.push(1);
  return h;
}

export function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

// Sort four corner points into near/far, left/right. The camera sits beside
// the table, so the far edge is higher up in the picture.
export function orderCorners(pts) {
  const s = [...pts].sort((a, b) => a[1] - b[1]);
  const far = s.slice(0, 2).sort((a, b) => a[0] - b[0]);
  const near = s.slice(2).sort((a, b) => a[0] - b[0]);
  return { nl: near[0], nr: near[1], fr: far[1], fl: far[0] };
}

// Image -> table (cm). Near-left corner is (0, 0); x runs along the length.
export function tableHomographies(q) {
  const img = [q.nl, q.nr, q.fr, q.fl];
  const tab = [[0, 0], [TABLE.L, 0], [TABLE.L, TABLE.W], [0, TABLE.W]];
  return { toTable: solveHomography(img, tab), toImage: solveHomography(tab, img) };
}

export function convexHull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const pt of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0) lower.pop();
    lower.push(pt);
  }
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const pt = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0) upper.pop();
    upper.push(pt);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

const triArea = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;

// Shrink a convex polygon to 4 vertices: drop the vertex whose removal loses
// the least area until a dozen are left, then keep the 4 that enclose the
// most. Dropping one at a time all the way down can keep a pixel-high bump
// on a long edge (where a table leg meets it) over the real corner beside it.
export function reduceToQuad(hull) {
  const p = [...hull];
  while (p.length > 12) {
    let best = 0;
    let bestA = Infinity;
    for (let i = 0; i < p.length; i++) {
      const a = triArea(p[(i - 1 + p.length) % p.length], p[i], p[(i + 1) % p.length]);
      if (a < bestA) {
        bestA = a;
        best = i;
      }
    }
    p.splice(best, 1);
  }
  if (p.length < 4) return null;
  // In hull order, so any 4 make a convex quad.
  let quad = null;
  let most = -1;
  for (let a = 0; a < p.length; a++) {
    for (let b = a + 1; b < p.length; b++) {
      for (let c = b + 1; c < p.length; c++) {
        for (let d = c + 1; d < p.length; d++) {
          const q = [p[a], p[b], p[c], p[d]];
          const area = polyArea(q);
          if (area > most) {
            most = area;
            quad = q;
          }
        }
      }
    }
  }
  return quad;
}

export function polyArea(p) {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const [x1, y1] = p[i];
    const [x2, y2] = p[(i + 1) % p.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Whether a polygon's corners all turn the same way (a proper table outline).
export function isConvex(p) {
  let sign = 0;
  for (let i = 0; i < p.length; i++) {
    const [a, b, c] = [p[i], p[(i + 1) % p.length], p[(i + 2) % p.length]];
    const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(z) < 1e-6) return false;
    if (sign && Math.sign(z) !== sign) return false;
    sign = Math.sign(z);
  }
  return true;
}

// ---------------------------------------------------------------- lines ---
// A straight line a·x + b·y + c = 0 is kept as [a, b, c].

export const lineThrough = (p, q) => [p[1] - q[1], q[0] - p[0], p[0] * q[1] - q[0] * p[1]];

// Where two lines cross, or null for parallel ones.
export function meet(l, m) {
  const w = l[0] * m[1] - l[1] * m[0];
  if (Math.abs(w) < 1e-12) return null;
  return [(l[1] * m[2] - l[2] * m[1]) / w, (l[2] * m[0] - l[0] * m[2]) / w];
}

// How far a point is from a line, + on one side and - on the other.
export const lineDist = (l, p) => (l[0] * p[0] + l[1] * p[1] + l[2]) / Math.hypot(l[0], l[1]);

// The straight line most of the points lie along. Lines through pairs of
// them are tried, the one most points sit close to is kept, and those points
// are then fitted exactly, so stray points (a hand, a ball, a corner's
// curve) are left out. Returns { line, rms, pts } (pts: the ones on it).
export function fitLine(pts, tol = 1.5) {
  const n = pts.length;
  if (n < 2) return null;
  let seed = 7;
  const pick = () => pts[(seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n];
  let best = null;
  let most = 0;
  for (let k = 0; k < 300; k++) {
    const a = pick(), b = pick();
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 4) continue;
    const l = lineThrough(a, b);
    const lim = tol * Math.hypot(l[0], l[1]);
    let on = 0;
    for (const p of pts) if (Math.abs(l[0] * p[0] + l[1] * p[1] + l[2]) <= lim) on++;
    if (on > most) { most = on; best = l; }
  }
  if (!best) return null;
  let use = pts;
  for (let round = 0; round < 3; round++) {
    use = pts.filter((p) => Math.abs(lineDist(best, p)) <= tol);
    const l = straightFit(use);
    if (!l) return null;
    best = l;
  }
  use = pts.filter((p) => Math.abs(lineDist(best, p)) <= tol);
  if (use.length < 2) return null;
  const rms = Math.sqrt(use.reduce((s, p) => s + lineDist(best, p) ** 2, 0) / use.length);
  return { line: best, rms, pts: use };
}

// Least squares across the line (the points' long direction).
function straightFit(pts) {
  if (pts.length < 2) return null;
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= pts.length;
  my /= pts.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of pts) {
    const dx = x - mx, dy = y - my;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const nx = -Math.sin(th), ny = Math.cos(th);
  return [nx, ny, -(nx * mx + ny * my)];
}

// ------------------------------------------------------------- camera ---
// A table whose ends are out of the picture still shows its long edges, the
// net, and maybe part of an end. With roughly how wide the lens is, that is
// enough to work out where the camera is, and so where the hidden corners
// are.
//
// The camera, in table centimetres (x along the table from the near-left
// corner, y across it away from the camera, z up): p = [x, y, z, yaw,
// pitch (down), roll, log of the focal length in pixels].

// Table lines (a·x + b·y + c = 0, in cm).
export const EDGE = {
  near: [0, 1, 0],
  far: [0, 1, -TABLE.W],
  left: [1, 0, 0],
  right: [1, 0, -TABLE.L],
  net: [1, 0, -TABLE.L / 2],
};

const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export function cameraAxes(p) {
  const [, , , yaw, pitch, roll] = p;
  const cp = Math.cos(pitch), sp = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw);
  const fw = [sy * cp, cy * cp, -sp];
  const rt0 = [cy, -sy, 0];
  const up0 = cross3(rt0, fw);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  return {
    fw,
    rt: rt0.map((v, i) => v * cr + up0[i] * sr),
    up: up0.map((v, i) => v * cr - rt0[i] * sr),
  };
}

// Table (cm) -> picture (px) for camera p, as a homography.
export function cameraH(p, w, h) {
  const f = Math.exp(p[6]);
  const { fw, rt, up } = cameraAxes(p);
  const row = (a) => [a[0], a[1], -(a[0] * p[0] + a[1] * p[1] + a[2] * p[2])];
  const F = row(fw), R = row(rt), U = row(up);
  return [
    (w / 2) * F[0] + f * R[0], (w / 2) * F[1] + f * R[1], (w / 2) * F[2] + f * R[2],
    (h / 2) * F[0] - f * U[0], (h / 2) * F[1] - f * U[1], (h / 2) * F[2] - f * U[2],
    F[0], F[1], F[2],
  ];
}

const hom = (H, x, y) => [H[0] * x + H[1] * y + H[2], H[3] * x + H[4] * y + H[5], H[6] * x + H[7] * y + H[8]];

// The picture of a table line.
function imageLine(H, t) {
  const [a, b, c] = t;
  const [p, q] = Math.abs(b) > Math.abs(a)
    ? [[0, -c / b], [TABLE.L, -c / b]]
    : [[-c / a, 0], [-c / a, TABLE.W]];
  return cross3(hom(H, ...p), hom(H, ...q));
}

// At most n of the points, evenly spread.
const thin = (pts, n) => (pts.length <= n ? pts : Array.from({ length: n }, (_, i) => pts[Math.floor(((i + 0.5) * pts.length) / n)]));

// obs: {
//   w, h: the picture's size; f0: the lens's likely focal length (px),
//   lines: [{ edge: EDGE.far, pts: [[x, y], ...] }] points seen along table lines,
//   inside: [{ edge: EDGE.left, pt: [x, y] }] points seen to be on the table,
//     so on its side of that line (where the table runs off the picture).
// }
// Returns { corners, H, f, rms } or null.
export function fitCamera(obs) {
  const { w, h, f0 } = obs;
  const lines = obs.lines.filter((l) => l.pts.length >= 2).map((l) => ({ ...l, pts: thin(l.pts, 40) }));
  const inside = obs.inside || [];
  const centre = [TABLE.L / 2, TABLE.W / 2, 0];
  const resid = (p) => {
    const H = cameraH(p, w, h);
    const r = [];
    // Everything that matters must be in front of the camera.
    const { fw } = cameraAxes(p);
    let behind = 0;
    for (const [x, y] of [[0, 0], [TABLE.L, 0], [TABLE.L, TABLE.W], [0, TABLE.W]]) {
      const z = fw[0] * (x - p[0]) + fw[1] * (y - p[1]) - fw[2] * p[2];
      if (z < 10) behind += 10 - z;
    }
    r.push(behind * 10, Math.max(0, 2 - p[2]) * 10);
    const c = hom(H, TABLE.L / 2, TABLE.W / 2);
    for (const { edge, pts } of lines) {
      const l = imageLine(H, edge);
      for (const pt of pts) r.push(lineDist(l, pt));
    }
    for (const { edge, pt } of inside) {
      const l = imageLine(H, edge);
      // The table's side of the line is the side its middle is on.
      const s = Math.sign((l[0] * c[0] + l[1] * c[1] + l[2] * c[2]) * c[2]) || 1;
      r.push(3 * Math.min(0, s * lineDist(l, pt) - 1));
    }
    // What is likely when the picture can't tell: the lens is about as wide
    // as most phones', the camera is roughly in line with the net (as the
    // app asks) and pointed at the table.
    r.push((p[6] - Math.log(f0)) / 0.12);
    r.push((p[0] - TABLE.L / 2) / 120);
    const d = [centre[0] - p[0], centre[1] - p[1], centre[2] - p[2]];
    const cosA = (d[0] * fw[0] + d[1] * fw[1] + d[2] * fw[2]) / Math.hypot(...d);
    r.push(Math.acos(Math.max(-1, Math.min(1, cosA))) / 0.35);
    return r;
  };
  const cost = (r) => r.reduce((s, v) => s + v * v, 0);
  // Start from a spread of likely places, aimed at the table.
  const far = lines.find((l) => l.edge === EDGE.far) || lines[0];
  const fl = far ? straightFit(far.pts) : null;
  const roll0 = fl ? Math.atan2(-fl[0], fl[1]) : 0;
  const starts = [];
  for (const back of [40, 70, 110, 170, 260, 400]) {
    for (const up of [5, 25, 50, 90, 150]) {
      for (const roll of [roll0, -roll0]) {
        const p = [TABLE.L / 2, -back, up, 0, Math.atan2(up, back + TABLE.W / 2), roll, Math.log(f0)];
        starts.push({ p, c: cost(resid(p)) });
      }
    }
  }
  starts.sort((a, b) => a.c - b.c);
  let best = null;
  for (const s of starts.slice(0, 4)) {
    const res = levenberg(s.p, resid);
    if (!best || res.cost < best.cost) best = res;
  }
  const p = best.p;
  const H = cameraH(p, w, h);
  const P = (x, y) => { const q = hom(H, x, y); return [q[0] / q[2], q[1] / q[2]]; };
  let n = 0, sq = 0;
  for (const { edge, pts } of lines) {
    const l = imageLine(H, edge);
    for (const pt of pts) { sq += lineDist(l, pt) ** 2; n++; }
  }
  return {
    corners: { nl: P(0, 0), nr: P(TABLE.L, 0), fr: P(TABLE.L, TABLE.W), fl: P(0, TABLE.W) },
    H, f: Math.exp(p[6]), camera: p, rms: n ? Math.sqrt(sq / n) : 0,
  };
}

// Least squares for a handful of unknowns (Levenberg-Marquardt).
function levenberg(p0, resid, iters = 80) {
  const steps = [0.5, 0.5, 0.5, 1e-4, 1e-4, 1e-4, 1e-4];
  let p = p0.slice();
  let r = resid(p);
  let cost = r.reduce((s, v) => s + v * v, 0);
  let lambda = 1e-3;
  const m = p.length;
  for (let it = 0; it < iters; it++) {
    const J = steps.map((st, j) => {
      const q = p.slice();
      q[j] += st;
      const rq = resid(q);
      return rq.map((v, i) => (v - r[i]) / st);
    });
    const A = J.map((a) => J.map((b) => a.reduce((s, v, i) => s + v * b[i], 0)));
    const g = J.map((a) => a.reduce((s, v, i) => s + v * r[i], 0));
    let better = false;
    for (let tries = 0; tries < 10 && !better; tries++) {
      const M = A.map((row, i) => row.map((v, j) => v + (i === j ? lambda * (v + 1e-9) : 0)));
      const d = solveSmall(M, g.map((v) => -v));
      if (!d) { lambda *= 10; continue; }
      const q = p.map((v, i) => v + d[i]);
      const rq = resid(q);
      const cq = rq.reduce((s, v) => s + v * v, 0);
      if (cq < cost) {
        const gain = cost - cq;
        p = q; r = rq; cost = cq;
        lambda = Math.max(1e-7, lambda / 3);
        better = true;
        if (gain < 1e-7 * (1 + cost)) return { p, cost };
      } else lambda *= 4;
    }
    if (!better) break;
  }
  return { p, cost };
}

function solveSmall(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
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

// Slide the net line along the table so it crosses where xNet (cm, on the
// table as it was) is, moving only the corners in \`moving\` ({ nl, nr, fr,
// fl }: the ones that can't be seen): each slides along its edge, so the
// corners that can be seen stay where they are. With one end out of the
// picture that end moves twice as far as the net; with all four corners out
// the whole table moves. Returns new corners, or null if the table would fold
// up or go past the horizon.
export function slideNet(corners, xNet, moving) {
  const { toImage } = tableHomographies(corners);
  if (!toImage) return null;
  const L = TABLE.L;
  const n = ['nl', 'nr', 'fr', 'fl'].filter((k) => moving[k]).length;
  if (!n) return null;
  // The net crosses the middle of the table, halfway between the edges'
  // midpoints, so it moves a quarter as far as the corners do, per corner.
  const d = (4 * (xNet - L / 2)) / n;
  if (Math.abs(d) > L) return null; // no corner goes more than a table length
  const X = { nl: moving.nl ? d : 0, nr: L + (moving.nr ? d : 0), fr: L + (moving.fr ? d : 0), fl: moving.fl ? d : 0 };
  for (const len of [X.nr - X.nl, X.fr - X.fl]) if (len < L * 0.3 || len > L * 3) return null;
  const side = Math.sign(hom(toImage, L / 2, TABLE.W / 2)[2]);
  const P = (x, y) => {
    const q = hom(toImage, x, y);
    return Math.sign(q[2]) === side ? [q[0] / q[2], q[1] / q[2]] : null;
  };
  const c = { nl: P(X.nl, 0), nr: P(X.nr, 0), fr: P(X.fr, TABLE.W), fl: P(X.fl, TABLE.W) };
  if (Object.values(c).some((v) => !v)) return null;
  if (!isConvex([c.nl, c.nr, c.fr, c.fl])) return null;
  return c;
}
