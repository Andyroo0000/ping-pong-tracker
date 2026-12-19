// The table lock: finds the table again when the phone moves.
//
// The table's corners are set on one picture, the reference. Each new
// picture is matched against it, and the corners move the way the picture
// did. So the corners can be placed on a paused picture while the phone is
// held any old way, and a phone that slips or gets knocked keeps its table.
//
// The match is a homography of the table's plane, found by Lucas-Kanade
// (inverse compositional) on a small pyramid of the picture. It uses what
// is on the table top or right at its outline: the edges and the white
// lines, and the net for a little. Colour counts as well as brightness, so
// a table as dark as the floor still has an outline. Each channel has its
// local average taken off, so a change of exposure doesn't pull the match,
// and players or the ball in front of the table are left out as outliers.

import { tableHomographies } from './geometry.js';
import { cameraModel } from './spin.js';

const LEVELS = 4; // the processing size, then a half, a quarter and an eighth of it
const PER_CHANNEL = [600, 500, 300, 150]; // most samples per channel, at each level
const GRAD_MIN = 2.5; // the faintest edge used (units per level pixel)
const HP = [4, 3, 3, 3];
const SIGMA_MIN = 8; // the least spread of errors assumed (channel units)
// What a sample on the net counts for. The net stands up off the table, so
// when the phone moves sideways it shifts against the table top; but near
// the camera it's often the clearest thing across the table.
const NET_WEIGHT = 0.5; // the local average taken off: a box this many pixels each way

export const I3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
export const mul3 = (a, b) => [
  a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
  a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
  a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
];
export function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!det || !Number.isFinite(det)) return null;
  const k = 1 / det;
  return [A * k, (c * h - b * i) * k, (b * f - c * e) * k,
    B * k, (a * i - c * g) * k, (c * d - a * f) * k,
    C * k, (b * g - a * h) * k, (a * e - b * d) * k];
}
const unit = (m) => m.map((v) => v / m[8]);
const at = (H, x, y) => {
  const z = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / z, (H[3] * x + H[4] * y + H[5]) / z];
};

// How far two homographies put the picture's own corners apart (pixels):
// how much a change of one for the other moves what can be seen.
export function frameMove(A, B, w, h) {
  let most = 0;
  for (const [x, y] of [[0, 0], [w, 0], [w, h], [0, h]]) {
    const p = A ? at(A, x, y) : [x, y];
    const q = B ? at(B, x, y) : [x, y];
    most = Math.max(most, Math.hypot(p[0] - q[0], p[1] - q[1]));
  }
  return most;
}

export class TableLock {
  constructor() {
    this.ref = null;
    this.cur = null; // the picture being matched, at each level (reused)
  }

  clear() {
    this.ref = null;
  }

  // img: ImageData at the processing size. corners: { nl, nr, fr, fl } in
  // its pixels, which may be off the picture. False if there is too little
  // in and around the table to match on.
  setReference(img, corners) {
    const W = img.width, H = img.height;
    const pyr = pyramid(img, null);
    // The net counts for less than the table's own lines (see NET_WEIGHT),
    // unless the table's ends are out of the picture and it's all there is
    // to say where the table is along its length.
    const net = netOutline(corners, W, H);
    let levels = pyr.levels.map((L) => makeSamples(L, W, H, corners, net));
    if (net && levels[0].nAcross < 40) levels = pyr.levels.map((L) => makeSamples(L, W, H, corners, null));
    this.ref = levels[0].n >= 40 ? { W, H, levels } : null;
    return !!this.ref;
  }

  // Where the reference's table plane is in img: a homography from the
  // reference's pixels to img's (row-major, like geometry.js), with how
  // well it matches. guess: where to start (the last answer), or null for
  // the same place. search: after the phone has moved a long way, also
  // start from the likeliest places up to a fifth of the picture away.
  align(img, guess = null, { search = false, fine = false } = {}) {
    const ref = this.ref;
    if (!ref || img.width !== ref.W || img.height !== ref.H) return null;
    // From a close guess (the last frame's answer, moved on), the finer
    // levels alone: quicker, and the room around the table, blurred into
    // its edges at the coarse levels, can't pull the match.
    const top = fine && !search ? 1 : LEVELS - 1;
    const cur = (this.cur = pyramid(img, this.cur, top));
    const { W, H } = ref;
    const s = W / 2;
    const N = [1 / s, 0, -W / 2 / s, 0, 1 / s, -H / 2 / s, 0, 0, 1];
    const Ni = [s, 0, W / 2, 0, s, H / 2, 0, 0, 1];
    const G0 = guess ? mul3(N, mul3(guess, Ni)) : [...I3];
    let best = null;
    // Of two answers, the one that passes, then the one that found more of
    // the table's edges (not the larger share: an answer that pushes part
    // of the table off the picture has less left to get wrong).
    const tryFrom = (start) => {
      const G = refine(ref, cur, start, W, H, top);
      if (!G) return false;
      const q = quality(ref.levels[0], cur.levels[0], G, W, H);
      if (!best || q.ok > best.q.ok || (q.ok === best.q.ok && q.found > best.q.found)) best = { G, q };
      return q.ok && q.fit > 0.85; // good enough: no need to look further
    };
    if (!tryFrom(G0) && search) {
      for (const start of widen(ref.levels[LEVELS - 1], cur.levels[LEVELS - 1], G0, W, H)) if (tryFrom(start)) break;
    }
    if (!best) return null;
    return { H: unit(mul3(Ni, mul3(best.G, N))), ...best.q };
  }
}

// Coarse to fine from a start.
function refine(ref, cur, G, W, H, top = LEVELS - 1) {
  let any = false;
  for (let l = top; l >= 0; l--) {
    const S = ref.levels[l], L = cur.levels[l];
    if (S.n < 12) continue;
    for (let it = 0; it < 20; it++) {
      const step = iterate(S, L, G, W, H);
      if (!step) break;
      any = true;
      G = step.G;
      if (step.move < 0.02 * L.k) break;
    }
  }
  return any ? G : null;
}

// --------------------------------------------------------- the pictures ---

// The picture as three channels (brightness and two colour differences),
// at each level, with the local average taken off. `into` reuses the
// arrays from the last call.
function pyramid(img, into, top = LEVELS - 1) {
  const { width: W, height: H, data } = img;
  const out = into && into.W === W && into.H === H ? into : { W, H, levels: [] };
  const F = (out.full ||= [0, 1, 2].map(() => new Float32Array(W * H)));
  for (let p = 0, i = 0; p < W * H; p++, i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    F[0][p] = (r + g + b) / 3;
    F[1][p] = (r - g) / 2;
    F[2][p] = (r + g - 2 * b) / 4;
  }
  let src = F, sw = W, sh = H;
  for (let l = 0; l <= top; l++) {
    // The finest level is the picture itself, lightly smoothed: matching on
    // a smaller copy, thin lines (a pixel wide here) shift unevenly.
    const w = l ? sw >> 1 : sw, h = l ? sh >> 1 : sh;
    let L = out.levels[l];
    if (!L) {
      const n = w * h;
      L = out.levels[l] = {
        w, h, k: 2 ** l,
        raw: [0, 1, 2].map(() => new Float32Array(n)), // for the next level
        ch: [0, 1, 2].map(() => new Float32Array(n)), // with the local average off
        tmp: new Float32Array(w * sh),
        sum: new Float64Array((w + 1) * (h + 1)),
      };
    }
    for (let c = 0; c < 3; c++) {
      if (l) down(src[c], sw, sh, L.raw[c], w, h, L.tmp);
      else {
        L.raw[c].set(src[c]);
        smooth(L.raw[c], L.tmp, w, h);
      }
      highPass(L.raw[c], L.ch[c], L.sum, w, h, HP[l]);
    }
    src = L.raw;
    sw = w;
    sh = h;
  }
  return out;
}

// Half the size each way, [1 3 3 1] / 8 across each pair of pixels: blur
// enough that a thin line doesn't jump about between pixels as it moves.
function down(src, sw, sh, dst, w, h, tmp) {
  for (let y = 0; y < sh; y++) {
    const o = y * sw;
    for (let x = 0; x < w; x++) {
      const a = 2 * x;
      const l = a > 0 ? a - 1 : 0, r = a + 2 < sw ? a + 2 : sw - 1;
      tmp[y * w + x] = (src[o + l] + 3 * src[o + a] + 3 * src[o + a + 1] + src[o + r]) / 8;
    }
  }
  for (let y = 0; y < h; y++) {
    const b = 2 * y;
    const t = b > 0 ? b - 1 : 0, d = b + 2 < sh ? b + 2 : sh - 1;
    for (let x = 0; x < w; x++) {
      dst[y * w + x] = (tmp[t * w + x] + 3 * tmp[b * w + x] + 3 * tmp[(b + 1) * w + x] + tmp[d * w + x]) / 8;
    }
  }
}

// [1 2 1] / 4 each way, in place.
function smooth(a, t, w, h) {
  for (let y = 0; y < h; y++) {
    const o = y * w;
    t[o] = (3 * a[o] + a[o + 1]) / 4;
    for (let x = 1; x < w - 1; x++) t[o + x] = (a[o + x - 1] + 2 * a[o + x] + a[o + x + 1]) / 4;
    t[o + w - 1] = (a[o + w - 2] + 3 * a[o + w - 1]) / 4;
  }
  for (let x = 0; x < w; x++) a[x] = (3 * t[x] + t[x + w]) / 4;
  for (let y = 1; y < h - 1; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) a[o + x] = (t[o + x - w] + 2 * t[o + x] + t[o + x + w]) / 4;
  }
  const o = (h - 1) * w;
  for (let x = 0; x < w; x++) a[o + x] = (t[o + x - w] + 3 * t[o + x]) / 4;
}

// out = a minus its average over a box r pixels each way (an integral
// image; the box is cut off at the picture's edge).
function highPass(a, out, S, w, h, r) {
  const w1 = w + 1;
  for (let x = 0; x <= w; x++) S[x] = 0;
  for (let y = 0; y < h; y++) {
    let row = 0;
    S[(y + 1) * w1] = 0;
    for (let x = 0; x < w; x++) {
      row += a[y * w + x];
      S[(y + 1) * w1 + x + 1] = S[y * w1 + x + 1] + row;
    }
  }
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const sum = S[y1 * w1 + x1] - S[y0 * w1 + x1] - S[y1 * w1 + x0] + S[y0 * w1 + x0];
      out[y * w + x] = a[y * w + x] - sum / ((x1 - x0) * (y1 - y0));
    }
  }
}

// ---------------------------------------------------------- the samples ---

// The net, in the picture (four corners), from where the table's corners
// say the camera is. Null if they can't say.
function netOutline(corners, W, H) {
  const { toImage } = tableHomographies(corners);
  const cam = toImage && cameraModel(toImage, W, H);
  if (!cam) return null;
  const q = [[1.37, -0.18, 0], [1.37, 1.705, 0], [1.37, 1.705, 0.17], [1.37, -0.18, 0.17]].map((p) => cam.project(p));
  return q.every(Boolean) ? q : null;
}

// Whether (x, y) is inside the outline q, or within pad pixels of it.
function nearPoly(x, y, q, pad) {
  let sgn = 0, inside = true, near = Infinity;
  for (let i = 0; i < q.length; i++) {
    const a = q[i], b = q[(i + 1) % q.length];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const cr = ex * (y - a[1]) - ey * (x - a[0]);
    if (cr) {
      if (!sgn) sgn = Math.sign(cr);
      else if (Math.sign(cr) !== sgn) inside = false;
    }
    const t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (y - a[1]) * ey) / (ex * ex + ey * ey || 1e-9)));
    near = Math.min(near, Math.hypot(x - a[0] - t * ex, y - a[1] - t * ey));
  }
  return inside || near < pad;
}

// Inside the table's outline, or within pad pixels of it.
function nearTable(q, pad) {
  const pts = [q.nl, q.nr, q.fr, q.fl];
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i], b = pts[(i + 1) % 4];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const sgn = area > 0 ? 1 : -1;
  const lines = pts.map((a, i) => {
    const b = pts[(i + 1) % 4];
    const nx = -(b[1] - a[1]) * sgn, ny = (b[0] - a[0]) * sgn; // pointing in
    const len = Math.hypot(nx, ny) || 1;
    return [nx / len, ny / len, -(nx * a[0] + ny * a[1]) / len];
  });
  return (x, y) => lines.every(([a, b, c]) => a * x + b * y + c >= -pad);
}

// Whether the edge at p (slope gx, gy) is soft: still sloping the same way
// two pixels further on, either side, as the edge of a blur of light is.
// A painted line's edges, and the table's, are a pixel or so wide.
function soft(a, p, gx, gy, w, h) {
  const g = Math.hypot(gx, gy) || 1e-9, nx = gx / g, ny = gy / g;
  const x = p % w, y = (p - x) / w;
  for (const d of [2, -2]) {
    const xx = Math.round(x + nx * d), yy = Math.round(y + ny * d);
    if (xx < 1 || yy < 1 || xx > w - 2 || yy > h - 2) continue;
    const q = yy * w + xx;
    const sx = (a[q + 1] - a[q - 1]) / 2, sy = (a[q + w] - a[q - w]) / 2;
    if (sx * nx + sy * ny > 0.5 * g) return true;
  }
  return false;
}

// The reference's strongest edges at one level, spread out: in each small
// cell, the steepest spot of each channel. Each keeps its place (in units
// of half the picture's width, from its middle), its value, its slope, and
// how a small homography would change what is seen there.
//
// The table's long lines are most of its edges, but only the edges that
// cross them (its ends, the net) say where it is along its length. Those
// are marked, kept however few, and count for more.
function makeSamples(L, W, H, corners, net) {
  const { w, h, k, ch } = L;
  const s = W / 2;
  const g = s / k; // level pixels per unit
  // Just the table's outline from outside: its legs and apron, and the
  // room behind, are nearer or further than the table top, and shift
  // against it when the phone moves sideways.
  // Right at the outline at the finest levels: the room just past the far
  // edge (a skirting board, say) shifts against it when the phone moves,
  // and would pull the match along. Coarser levels need a little of the
  // outline's outside to see the edge at all.
  const inside = nearTable(corners, k <= 2 ? 0 : Math.max(4, 2 * k));
  // The net stands up off the table, so the edges around it (its mesh, its
  // shadow) shift against the table top when the phone moves: a wide band
  // round it counts as the net.
  const netPad = 8 + 1.5 * k;
  const ax0 = corners.fr[0] - corners.fl[0] + corners.nr[0] - corners.nl[0];
  const ay0 = corners.fr[1] - corners.fl[1] + corners.nr[1] - corners.nl[1];
  const al = Math.hypot(ax0, ay0) || 1;
  const ax = ax0 / al, ay = ay0 / al; // along the table, in the picture
  const cell = 3;
  const lists = [0, 1, 2].map(() => [[], [], []]); // per channel: along, across, on the net
  const grad2 = (a, p) => {
    const gx = (a[p + 1] - a[p - 1]) / 2, gy = (a[p + w] - a[p - w]) / 2;
    return gx * gx + gy * gy;
  };
  // The faintest edge used: GRAD_MIN, or at the finer levels, well clear of
  // the picture's grain (three times the typical slope on the table, per
  // channel). At the coarse levels the table is small and its lines are
  // most of it: they'd set the bar.
  const floor2 = [0, 1, 2].map((c) => {
    if (k > 2) return GRAD_MIN * GRAD_MIN;
    const a = ch[c], gs = [];
    for (let y = 2; y < h - 2; y += 2) for (let x = 2; x < w - 2; x += 2) if (inside((x + 0.5) * k, (y + 0.5) * k)) gs.push(grad2(a, y * w + x));
    if (!gs.length) return GRAD_MIN * GRAD_MIN;
    gs.sort((p, q) => p - q);
    return Math.max(GRAD_MIN * GRAD_MIN, 9 * gs[gs.length >> 1]);
  });
  for (let y0 = 2; y0 < h - 2; y0 += cell) {
    for (let x0 = 2; x0 < w - 2; x0 += cell) {
      const best = [0, 0, 0, 0, 0, 0], where = [-1, -1, -1, -1, -1, -1]; // the table's, then the net's
      for (let y = y0; y < Math.min(y0 + cell, h - 2); y++) {
        for (let x = x0; x < Math.min(x0 + cell, w - 2); x++) {
          if (!inside((x + 0.5) * k, (y + 0.5) * k)) continue;
          const onNet = net && nearPoly((x + 0.5) * k, (y + 0.5) * k, net, netPad);
          const o = onNet ? 3 : 0;
          const p = y * w + x;
          for (let c = 0; c < 3; c++) {
            const g2 = grad2(ch[c], p);
            if (g2 > best[o + c]) { best[o + c] = g2; where[o + c] = p; }
          }
        }
      }
      for (let c = 0; c < 6; c++) {
        if (best[c] <= floor2[c % 3]) continue;
        const ci = c % 3, p = where[c], a = ch[ci];
        const gx = (a[p + 1] - a[p - 1]) / 2, gy = (a[p + w] - a[p - w]) / 2;
        // Only sharp edges at the finer levels: the soft edge of a light's
        // shine on the top moves over it when the phone moves.
        if (k <= 2 && soft(a, p, gx, gy, w, h)) continue;
        const kind = c >= 3 ? 2 : Math.abs(gx * ax + gy * ay) > 0.5 * Math.sqrt(best[c]) ? 1 : 0;
        lists[ci][kind].push([best[c], p]);
      }
    }
  }
  const cap = PER_CHANNEL[Math.log2(k)];
  const picked = [];
  for (let c = 0; c < 3; c++) {
    const [along, across, onNet] = lists[c].map((l) => l.sort((x, y) => y[0] - x[0]));
    // Up to half for the crossing edges, a little for the net; what they
    // don't use goes to the rest.
    const nx = Math.min(across.length, cap >> 1);
    const nn = Math.min(onNet.length, cap >> 3);
    const na = Math.min(along.length, cap - nx - nn);
    for (const item of across.slice(0, nx)) picked.push([c, item[1], 1]);
    for (const item of onNet.slice(0, nn)) picked.push([c, item[1], 2]);
    for (const item of along.slice(0, na)) picked.push([c, item[1], 0]);
  }
  const n = picked.length;
  const S = {
    n, u: new Float32Array(n), v: new Float32Array(n), c: new Uint8Array(n), r: new Float32Array(n),
    gx: new Float32Array(n), gy: new Float32Array(n), // the slope, per level pixel
    kind: new Uint8Array(n), // 0 along the table, 1 across it, 2 on the net
    pw: new Float32Array(n), // what each counts for
    J: new Float64Array(n * 8),
    val: new Float32Array(n), x: new Float32Array(n), y: new Float32Array(n), // where it is now
    ok: new Uint8Array(n), wt: new Float32Array(n),
  };
  let nAcross = 0;
  picked.forEach(([c, p, kind], i) => {
    const x = p % w, y = (p - x) / w;
    const a = ch[c];
    const gx = (a[p + 1] - a[p - 1]) / 2, gy = (a[p + w] - a[p - w]) / 2;
    const gu = gx * g, gv = gy * g;
    const u = ((x + 0.5) * k - W / 2) / s, v = ((y + 0.5) * k - H / 2) / s;
    S.u[i] = u;
    S.v[i] = v;
    S.c[i] = c;
    S.r[i] = a[p];
    S.gx[i] = gx;
    S.gy[i] = gy;
    S.kind[i] = kind;
    if (kind === 1) nAcross++;
    const q = gu * u + gv * v;
    S.J.set([gu * u, gu * v, gu, gv * u, gv * v, gv, -u * q, -v * q], i * 8);
  });
  const boost = nAcross ? Math.min(4, Math.max(1, (n - nAcross) / nAcross)) : 1;
  for (let i = 0; i < n; i++) S.pw[i] = S.kind[i] === 1 ? boost : S.kind[i] === 2 ? NET_WEIGHT : 1;
  S.nAcross = nAcross;
  S.nTable = n - S.kind.reduce((m, kd) => m + (kd === 2), 0) || 1;
  return S;
}

// The current picture at each sample's spot, moved by G. How many land
// inside the picture.
function warp(S, L, G, W, H, every = 1) {
  const { w, h, k, ch } = L;
  const s = W / 2, cx = W / 2, cy = H / 2;
  let valid = 0;
  for (let i = 0; i < S.n; i += every) {
    const u = S.u[i], v = S.v[i];
    const z = G[6] * u + G[7] * v + G[8];
    const x = (((G[0] * u + G[1] * v + G[2]) / z) * s + cx) / k - 0.5;
    const y = (((G[3] * u + G[4] * v + G[5]) / z) * s + cy) / k - 0.5;
    if (!(z > 0 && x >= 1 && y >= 1 && x < w - 2 && y < h - 2)) { S.ok[i] = 0; continue; }
    S.x[i] = x;
    S.y[i] = y;
    S.val[i] = bilinear(ch[S.c[i]], w, x, y);
    S.ok[i] = 1;
    valid++;
  }
  return valid;
}

const bilinear = (a, w, x, y) => {
  const xi = x | 0, yi = y | 0, fx = x - xi, fy = y - yi, p = yi * w + xi;
  return (a[p] * (1 - fx) + a[p + 1] * fx) * (1 - fy) + (a[p + w] * (1 - fx) + a[p + w + 1] * fx) * fy;
};

const absErr = [];
// One Gauss-Newton step, with each sample weighted by how well it fits
// (Tukey's biweight on the median error, so the ball, a bat or a player
// in front of the table hardly counts).
function iterate(S, L, G, W, H) {
  if (warp(S, L, G, W, H) < 12) return null;
  absErr.length = 0;
  for (let i = 0; i < S.n; i++) if (S.ok[i]) absErr.push(Math.abs(S.val[i] - S.r[i]));
  absErr.sort((a, b) => a - b);
  // The spread of the errors, but never less than a picture lined up all
  // but a fraction of a pixel would show: else, once most of the table
  // fits, the edges still a little off would be thrown out with the
  // players, and the match would stop short.
  const sigma = Math.max(SIGMA_MIN, 1.4826 * absErr[absErr.length >> 1]);
  const cut = 4.685 * sigma;
  const A = new Float64Array(64), b = new Float64Array(8);
  for (let i = 0; i < S.n; i++) {
    if (!S.ok[i]) { S.wt[i] = 0; continue; }
    const e = S.val[i] - S.r[i];
    const t = e / cut;
    if (t * t >= 1) { S.wt[i] = 0; continue; }
    const wt = (1 - t * t) ** 2 * S.pw[i];
    S.wt[i] = wt;
    const j = i * 8;
    for (let r = 0; r < 8; r++) {
      const jr = S.J[j + r] * wt;
      b[r] += jr * e;
      for (let q = r; q < 8; q++) A[r * 8 + q] += jr * S.J[j + q];
    }
  }
  let trace = 0;
  for (let r = 0; r < 8; r++) {
    for (let q = 0; q < r; q++) A[r * 8 + q] = A[q * 8 + r];
    trace += A[r * 9];
  }
  if (!(trace > 0)) return null;
  // A little ridge, so a direction the edges say nothing about stays put.
  for (let r = 0; r < 8; r++) A[r * 9] += 1e-3 * (trace / 8);
  const p = solve(A, b, 8);
  if (!p) return null;
  const M = [1 + p[0], p[1], p[2], p[3], 1 + p[4], p[5], p[6], p[7], 1];
  const Mi = inv3(M);
  if (!Mi) return null;
  const next = mul3(G, Mi);
  // The step: how far it moves the picture's corners, in processing pixels.
  let move = 0;
  const r = H / W;
  for (const [u, v] of [[-1, -r], [1, -r], [1, r], [-1, r]]) {
    const a = at(G, u, v), c = at(next, u, v);
    move = Math.max(move, Math.hypot(a[0] - c[0], a[1] - c[1]) * (W / 2));
  }
  return { G: next, move };
}

// After a long move: try the coarsest level shifted up to a fifth of the
// picture each way. The best few places that stand out from their
// neighbours, to start from.
function widen(S, L, G, W, H) {
  const R = 12, side = 2 * R + 1;
  const k = L.k, s = W / 2;
  const every = Math.max(1, Math.floor(S.n / 300));
  const score = new Float32Array(side * side).fill(-Infinity);
  for (let ty = -R; ty <= R; ty++) {
    for (let tx = -R; tx <= R; tx++) {
      const Gt = mul3([1, 0, (tx * k) / s, 0, 1, (ty * k) / s, 0, 0, 1], G);
      const n = warp(S, L, Gt, W, H, every);
      if (n < (S.n / every) * 0.35) continue;
      let sv = 0, svv = 0, srr = 0;
      for (let i = 0; i < S.n; i += every) {
        if (!S.ok[i]) continue;
        const wgt = S.pw[i];
        sv += wgt * S.val[i] * S.r[i];
        svv += wgt * S.val[i] * S.val[i];
        srr += wgt * S.r[i] * S.r[i];
      }
      score[(ty + R) * side + tx + R] = sv / Math.sqrt(svv * srr + 1e-9);
    }
  }
  const peaks = [];
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      const v = score[j * side + i];
      if (!(v > 0.1)) continue;
      let top = true;
      for (let dj = -1; dj <= 1 && top; dj++) {
        for (let di = -1; di <= 1; di++) {
          const jj = j + dj, ii = i + di;
          if ((di || dj) && jj >= 0 && ii >= 0 && jj < side && ii < side && score[jj * side + ii] > v) { top = false; break; }
        }
      }
      if (top) peaks.push([v, i - R, j - R]);
    }
  }
  peaks.sort((a, b) => b[0] - a[0]);
  return peaks.slice(0, 4).map(([, tx, ty]) => mul3([1, 0, (tx * k) / s, 0, 1, (ty * k) / s, 0, 0, 1], G));
}

// How well the two pictures match once lined up, from the samples at the
// finest level: whether the current picture has the same edge, sloping
// the same way, where each sample landed. (Comparing values alone isn't
// enough: a sample from the middle of an edge has a value near nothing,
// and so does the plain table top it might land on.) The crossing edges
// must fit as well as the long lines, which alone match just as well with
// the table slid along its length.
function quality(S, L, G, W, H) {
  const valid = warp(S, L, G, W, H);
  const none = { score: 0, fit: 0, fitAlong: 0, fitAcross: 0, cover: 0, found: 0, ok: false };
  if (!valid) return none;
  const { w, ch } = L;
  let sv = 0, svv = 0, srr = 0;
  const fit = [0, 0], all = [0, 0];
  for (let i = 0; i < S.n; i++) {
    if (!S.ok[i]) continue;
    sv += S.val[i] * S.r[i];
    svv += S.val[i] * S.val[i];
    srr += S.r[i] * S.r[i];
    // The slope expected here: the reference's, carried through the
    // homography's local stretch (the inverse transpose of its Jacobian).
    const u = S.u[i], v = S.v[i];
    const z = G[6] * u + G[7] * v + G[8];
    const xu = (G[0] * u + G[1] * v + G[2]) / z, yu = (G[3] * u + G[4] * v + G[5]) / z;
    const a = (G[0] - xu * G[6]) / z, b = (G[1] - xu * G[7]) / z;
    const c = (G[3] - yu * G[6]) / z, d = (G[4] - yu * G[7]) / z;
    const det = a * d - b * c || 1e-9;
    const ex = (d * S.gx[i] - c * S.gy[i]) / det, ey = (-b * S.gx[i] + a * S.gy[i]) / det;
    const A = ch[S.c[i]], x = S.x[i], y = S.y[i];
    const gx = (bilinear(A, w, x + 1, y) - bilinear(A, w, x - 1, y)) / 2;
    const gy = (bilinear(A, w, x, y + 1) - bilinear(A, w, x, y - 1)) / 2;
    const ge = Math.hypot(ex, ey), gc = Math.hypot(gx, gy);
    const g = S.kind[i];
    if (g === 2) continue; // the net shifts against the table: not a test of the match
    all[g]++;
    if (gc > 0.35 * ge && gc < 3 * ge && gx * ex + gy * ey > 0.85 * gc * ge) fit[g]++;
  }
  const share = (g) => (all[g] ? fit[g] / all[g] : 0);
  // A phone moved, turned or tilted by hand changes the view only so much.
  // A match that needs more (the table seen hugely nearer one side, or
  // grown or shrunk several times) has usually pushed part of the table
  // off the picture, where nothing is checked.
  const det = G[0] * G[4] - G[1] * G[3];
  const likely = Math.abs(G[6]) < 0.35 && Math.abs(G[7]) < 0.35 && det > 0.35 && det < 3;
  const q = {
    score: sv / Math.sqrt(svv * srr + 1e-9),
    fit: (fit[0] + fit[1]) / (all[0] + all[1] || 1),
    fitAlong: share(0),
    fitAcross: share(1),
    across: all[1],
    cover: (all[0] + all[1]) / S.nTable,
    found: (fit[0] + fit[1]) / S.nTable,
  };
  q.likely = likely;
  q.ok = likely && q.cover > 0.35 && q.fit > 0.7 && q.fitAlong > 0.6 && (all[1] < 10 || q.fitAcross > 0.8);
  return q;
}

function solve(A, b, n) {
  const M = [];
  for (let r = 0; r < n; r++) M.push([...A.slice(r * n, r * n + n), b[r]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let q = c; q <= n; q++) M[r][q] -= f * M[c][q];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = M[r][n];
    for (let q = r + 1; q < n; q++) sum -= M[r][q] * x[q];
    x[r] = sum / M[r][r];
  }
  return x;
}
