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
