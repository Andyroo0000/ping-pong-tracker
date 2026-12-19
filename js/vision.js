// Camera vision: find the table, learn the ball's colour, track the ball and
// report where it bounces.
//
// Everything works on a small "processing" copy of each frame (about 480 px
// wide). The ball is a pixel cluster that is (a) the ball's colour and
// (b) different from a slowly-updated picture of the empty scene, so the white
// table lines, a white wall or a ball lying still are ignored.

import {
  tableHomographies, applyH, convexHull, reduceToQuad, orderCorners, polyArea, dist, TABLE,
  fitLine, fitCamera, isConvex, EDGE,
} from './geometry.js';

export function rgbToHsv(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max ? d / max : 0, max / 255];
}

// ---------------------------------------------------------------- table ---

// Box dilation/erosion of a 0/1 mask (separable running sums).
function morph(mask, w, h, r, dilate) {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  const need = dilate ? 1 : 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let s = 0;
    const row = y * w;
    for (let x = -r; x < w + r; x++) {
      const add = x + r;
      if (add < w) s += mask[row + add];
      const rem = x - r - 1;
      if (rem >= 0 && rem < w) s -= mask[row + rem];
      // pixels outside the image count as set when eroding (no border bite)
      if (x >= 0 && x < w) {
        const outside = Math.max(0, r - x) + Math.max(0, x + r - (w - 1));
        tmp[row + x] = s + (dilate ? 0 : outside) >= need ? 1 : 0;
      }
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y < h + r; y++) {
      const add = y + r;
      if (add < h) s += tmp[add * w + x];
      const rem = y - r - 1;
      if (rem >= 0 && rem < h) s -= tmp[rem * w + x];
      if (y >= 0 && y < h) {
        const outside = Math.max(0, r - y) + Math.max(0, y + r - (h - 1));
        out[y * w + x] = s + (dilate ? 0 : outside) >= need ? 1 : 0;
      }
    }
  }
  return out;
}

// 3x3 binomial blur of a single-channel image (edges left as they are).
function blur3(src, out, w, h) {
  out.set(src);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      out[p] = (src[p - w - 1] + 2 * src[p - w] + src[p - w + 1] + 2 * src[p - 1] + 4 * src[p] + 2 * src[p + 1]
        + src[p + w - 1] + 2 * src[p + w] + src[p + w + 1]) / 16;
    }
  }
}

// The colour around a point, ignoring a thin line through it (a tap on the
// centre line still gives the table's colour).
function medianColor(img, cx, cy, r) {
  const { data, width: w, height: h } = img;
  const ch = [[], [], []];
  for (let y = Math.max(0, cy - r); y <= Math.min(h - 1, cy + r); y++) {
    for (let x = Math.max(0, cx - r); x <= Math.min(w - 1, cx + r); x++) {
      const i = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) ch[k].push(data[i + k]);
    }
  }
  if (!ch[0].length) return [0, 0, 0];
  return ch.map((v) => v.sort((a, b) => a - b)[v.length >> 1]);
}

// Find the table top from one tap on it. Returns ordered corners (processing
// pixels) and the table's average colour, or null. A table that seems to run
// off the picture has either spilled into a wall or floor of much the same
// colour (a grey table against a grey wall: try again, stricter about
// colour), or really does run off it (a camera too close to see the ends).
// Then where the hidden corners are is worked out from what can be seen:
// those corners are outside the picture, and `cut` says which sides it runs
// off. f0: the lens's likely focal length in processing pixels.
export function detectTable(img, sx, sy, { f0 = 0.75 * img.width } = {}) {
  missedBecause = null;
  const loose = tableRegion(img, sx, sy, false);
  const whole = wholeTable(loose);
  if (whole) return whole;
  const strict = tableRegion(img, sx, sy, true);
  return wholeTable(strict) || cutTable(loose, f0) || cutTable(strict, f0) || null;
}

// Why the last detectTable found nothing, when it can say: 'near' (the
// table's near edge is out of the picture) or 'far' (so is its far edge, or
// the table has run into a wall of its colour).
export let missedBecause = null;

// The table-coloured area joined to the tap.
function tableRegion(img, sx, sy, strict) {
  const { data, width: w, height: h } = img;
  sx = Math.round(sx);
  sy = Math.round(sy);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return null;
  const seed = medianColor(img, sx, sy, 3);
  const sSum = seed[0] + seed[1] + seed[2] + 1;
  const sn = seed.map((c) => c / sSum);
  const sLum = sSum / 3;
  const grey = Math.max(...seed) - Math.min(...seed) < 25;
  const [lo, hi] = strict ? [0.72, 1.16] : [0.45, 1.9];
  const cdMax = strict ? (grey ? 0.035 : 0.08) : grey ? 0.06 : 0.13;
  const mask = new Uint8Array(w * h);
  for (let i = 0, p = 0; p < w * h; p++, i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const sum = r + g + b + 1;
    const lum = sum / 3;
    const ratio = lum / (sLum + 1);
    if (ratio < lo || ratio > hi) continue;
    const cd = Math.abs(r / sum - sn[0]) + Math.abs(g / sum - sn[1]) + Math.abs(b / sum - sn[2]);
    if (cd < cdMax && (strict || !grey || ratio < 1.5)) mask[p] = 1;
  }
  // Close small gaps (white lines, the net seen edge-on, glare). When strict,
  // first clear specks (camera noise in a wall that is nearly the colour),
  // which closing would otherwise join up into a solid patch.
  const r = Math.max(2, Math.round(w / 160));
  const clean = strict ? morph(morph(mask, w, h, 1, false), w, h, 1, true) : mask;
  const closed = morph(morph(clean, w, h, r, true), w, h, r, false);
  if (!closed[sy * w + sx]) return null;
  // Flood fill from the tap.
  const seen = new Uint8Array(w * h);
  const stack = [sy * w + sx];
  seen[sy * w + sx] = 1;
  const edge = [];
  let count = 0;
  while (stack.length) {
    const p = stack.pop();
    count++;
    const x = p % w;
    const y = (p - x) / w;
    let border = false;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) { border = true; continue; }
      const q = ny * w + nx;
      if (!closed[q]) { border = true; continue; }
      if (!seen[q]) { seen[q] = 1; stack.push(q); }
    }
    if (border) edge.push([x, y]);
  }
  if (count < w * h * 0.015 || edge.length < 4) return null;
  // Table colour: average of filled pixels that matched before closing.
  let R = 0, G = 0, B = 0, n = 0;
  for (let p = 0; p < w * h; p += 3) {
    if (seen[p] && mask[p]) { R += data[p * 4]; G += data[p * 4 + 1]; B += data[p * 4 + 2]; n++; }
  }
  return { w, h, data, mask, seen, edge, count, color: n ? [R / n, G / n, B / n] : seed };
}

// The whole table in the picture: its outline's 4 corners.
function wholeTable(reg) {
  if (!reg) return null;
  const { w, h, edge, count } = reg;
  const quad = reduceToQuad(convexHull(edge));
  if (!quad || polyArea(quad) < w * h * 0.015) return null;
  if (quad.some(([x, y]) => x < 2 || y < 2 || x > w - 3 || y > h - 3)) return null;
  return { corners: orderCorners(quad), color: reg.color, fill: count / polyArea(quad), cut: null };
}

// A table that runs off the side (or bottom) of the picture. Its outline
// gives straight lines along the far and near edges, the ends where they can
// be seen, and where it meets the picture's edge (the table carries on past
// there). The net is a thin line across it. fitCamera works out the rest.
function cutTable(reg, f0) {
  if (!reg) return null;
  const { w, h, seen } = reg;
  const top = new Int16Array(w).fill(-1), bot = new Int16Array(w).fill(-1);
  const left = new Int16Array(h).fill(-1), right = new Int16Array(h).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0, p = y * w; x < w; x++, p++) {
      if (!seen[p]) continue;
      if (top[x] < 0) top[x] = y;
      bot[x] = y;
      if (left[y] < 0) left[y] = x;
      right[y] = x;
    }
  }
  const cols = [];
  for (let x = 0; x < w; x++) if (top[x] >= 0) cols.push(x);
  // Reaching the top of the picture: run into a wall, or too close to see
  // the far edge. Either way there's no far edge to go by.
  const atTop = cols.filter((x) => top[x] <= 1).length;
  if (atTop > cols.length * 0.03) { missedBecause = 'far'; return null; }
  // The white lines along the table's edges aren't its colour, so the
  // outline found runs just inside them: the edge is their outer side. A
  // short white run is such a line; a long one is a white wall behind.
  const { data, mask } = reg;
  const tableLum = (reg.color[0] + reg.color[1] + reg.color[2]) / 3;
  const white = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return false;
    const i = (y * w + x) * 4;
    const mx = Math.max(data[i], data[i + 1], data[i + 2]);
    const mn = Math.min(data[i], data[i + 1], data[i + 2]);
    return mx > 120 && (data[i] + data[i + 1] + data[i + 2]) / 3 > tableLum * 1.3 && mx - mn < mx * 0.3;
  };
  const most = Math.max(3, Math.round(w / 60));
  const run = (x, y, dx, dy) => {
    let n = 0;
    while (n <= most && white(x + n * dx, y + n * dy)) n++;
    return n <= most ? n : 0;
  };
  // Points on the outline are where pixels meet: pixel (x, y) spans x..x+1.
  const farPts = cols.filter((x) => top[x] > 1).map((x) => [x + 0.5, top[x] - run(x, top[x] - 1, 0, -1)]);
  // Below the near edge the table's front face can be its colour too, only
  // darker: then the edge is the white line just above where the colour ends.
  const nearAt = (x) => {
    const y0 = bot[x];
    const reach = Math.max(3, Math.round((y0 - top[x]) * 0.1));
    for (let d = 1; d <= reach && y0 - d > top[x]; d++) if (!mask[(y0 - d) * w + x]) return y0 - d + 1;
    return y0 + 1 + run(x, y0 + 1, 0, 1);
  };
  const nearPts = cols.filter((x) => bot[x] < h - 2).map((x) => [x + 0.5, nearAt(x)]);
  const atBottom = cols.filter((x) => bot[x] >= h - 2);
  const far = fitLine(farPts);
  const near = fitLine(nearPts);
  // Each edge must be seen along a good part of the table.
  const enough = Math.max(24, cols.length * 0.3);
  if (!far || far.pts.length < enough) { missedBecause = 'far'; return null; }
  if (!near || near.pts.length < enough) { missedBecause = 'near'; return null; }
  const flat = (l) => Math.abs(l[0]) < Math.abs(l[1]) * 0.6;
  if (!flat(far.line) || !flat(near.line)) return null;
  const yAt = (l, x) => -(l[0] * x + l[2]) / l[1];
  const mid = cols[cols.length >> 1];
  if (yAt(near.line, mid) - yAt(far.line, mid) < 6) return null;
  // The ends: the outline's side, between the two edges.
  const between = (x, y) => y > yAt(far.line, x) + 2 && y < yAt(near.line, x) - 2;
  const endPts = (side, out) => {
    const pts = [];
    let cut = 0;
    for (let y = 0; y < h; y++) {
      const x = side[y];
      if (x < 0 || !between(x, y)) continue;
      if (x <= 1 || x >= w - 2) cut++;
      else pts.push([out ? x + 1 + run(x + 1, y, 1, 0) : x - run(x - 1, y, -1, 0), y + 0.5]);
    }
    return { pts, cut };
  };
  const L = endPts(left, 0), R = endPts(right, 1);
  const endLine = (e) => {
    if (e.pts.length < 6) return null;
    const ys = e.pts.map((p) => p[1]);
    if (Math.max(...ys) - Math.min(...ys) < 5) return null;
    const fit = fitLine(e.pts);
    // An end crosses the edges; it doesn't run along them.
    return fit && fit.pts.length >= 6 && Math.abs(fit.line[0]) > Math.abs(fit.line[1]) * 0.3 ? fit : null;
  };
  const lines = [{ edge: EDGE.far, pts: far.pts }, { edge: EDGE.near, pts: near.pts }];
  const lEnd = endLine(L), rEnd = endLine(R);
  if (lEnd) lines.push({ edge: EDGE.left, pts: lEnd.pts });
  if (rEnd) lines.push({ edge: EDGE.right, pts: rEnd.pts });
  const inside = [];
  const every = (arr, n) => arr.filter((_, i) => i % Math.max(1, Math.round(arr.length / n)) === 0);
  const rowsAt = (side, at) => {
    const out = [];
    for (let y = 0; y < h; y++) if (side[y] >= 0 && between(side[y], y) && Math.abs(side[y] - at) <= 1) out.push(y);
    return out;
  };
  for (const y of every(rowsAt(left, 0), 12)) inside.push({ edge: EDGE.left, pt: [0, y + 0.5] });
  for (const y of every(rowsAt(right, w - 1), 12)) inside.push({ edge: EDGE.right, pt: [w, y + 0.5] });
  for (const x of every(atBottom, 12)) inside.push({ edge: EDGE.near, pt: [x + 0.5, h] });
  const net = findNet(reg, far.line, near.line, cols[0], cols[cols.length - 1]);
  if (net) lines.push({ edge: EDGE.net, pts: net.pts });
  const fit = fitCamera({ w, h, f0, lines, inside });
  if (!fit || fit.rms > 1.6) return null;
  const c = fit.corners;
  const quad = [c.nl, c.nr, c.fr, c.fl];
  if (!isConvex(quad) || quad.some(([x, y]) => !Number.isFinite(x) || Math.abs(x - w / 2) > 4 * w || Math.abs(y - h / 2) > 4 * h)) return null;
  missedBecause = null;
  return {
    corners: c,
    color: reg.color,
    cut: { L: L.cut > 1, R: R.cut > 1, B: atBottom.length > 1 },
    net: net ? net.ends : null,
    f: fit.f,
  };
}

// The net seen across the table: the straight line from the far edge to the
// near one with most not-table-coloured pixels along it.
function findNet({ w, mask, seen }, far, near, x0, x1) {
  const yAt = (l, x) => -(l[0] * x + l[2]) / l[1];
  const span = (x) => yAt(near, x) - yAt(far, x);
  const off = (p) => {
    const x = Math.round(p[0]), y = Math.round(p[1]);
    const q = y * w + x;
    if (x < 1 || x >= w - 1 || !seen[q]) return -1;
    return !mask[q] || !mask[q - 1] || !mask[q + 1] ? 1 : 0;
  };
  const K = 24;
  let best = null;
  const m = Math.round((x1 - x0) * 0.04);
  for (let xf = x0 + m; xf <= x1 - m; xf++) {
    const yf = yAt(far, xf);
    const reach = Math.round(span(xf) * 0.5);
    for (let o = -reach; o <= reach; o++) {
      const xn = xf + o;
      if (xn < x0 || xn > x1) continue;
      const yn = yAt(near, xn);
      let hit = 0, n = 0;
      for (let k = 0; k < K; k++) {
        const t = 0.12 + (0.76 * k) / (K - 1);
        const v = off([xf + o * t, yf + (yn - yf) * t]);
        if (v < 0) { n = -1; break; }
        hit += v;
        n++;
      }
      if (n > 0 && (!best || hit > best.hit)) best = { hit, n, a: [xf, yf], b: [xn, yn] };
    }
  }
  if (!best || best.hit < best.n * 0.8) return null;
  const pts = [];
  for (let k = 0; k <= 20; k++) {
    const t = 0.1 + (0.8 * k) / 20;
    pts.push([best.a[0] + (best.b[0] - best.a[0]) * t + 0.5, best.a[1] + (best.b[1] - best.a[1]) * t]);
  }
  return { pts, ends: [[best.a[0] + 0.5, best.a[1]], [best.b[0] + 0.5, best.b[1]]] };
}

// Learn the ball colour from a tap on the ball: the pixels near the tap that
// differ most from what surrounds them.
export function pickBallColor(img, sx, sy, r = 10) {
  const { data, width: w, height: h } = img;
  sx = Math.round(sx);
  sy = Math.round(sy);
  const ring = [];
  const inner = [];
  for (let y = sy - r - 5; y <= sy + r + 5; y++) {
    for (let x = sx - r - 5; x <= sx + r + 5; x++) {
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const d = Math.hypot(x - sx, y - sy);
      const i = (y * w + x) * 4;
      const c = [data[i], data[i + 1], data[i + 2]];
      if (d <= r) inner.push(c);
      else if (d <= r + 5) ring.push(c);
    }
  }
  if (!inner.length || !ring.length) return null;
  const bg = [0, 1, 2].map((k) => ring.reduce((s, c) => s + c[k], 0) / ring.length);
  const scored = inner
    .map((c) => [Math.abs(c[0] - bg[0]) + Math.abs(c[1] - bg[1]) + Math.abs(c[2] - bg[2]), c])
    .sort((a, b) => b[0] - a[0]);
  if (scored[0][0] < 60) return null; // nothing stands out
  const top = scored.slice(0, Math.max(4, Math.round(scored.length * 0.12)));
  return [0, 1, 2].map((k) => Math.round(top.reduce((s, t) => s + t[1][k], 0) / top.length));
}

export function colorContrast(a, b) {
  const [h1, s1, v1] = rgbToHsv(...a);
  const [h2, s2, v2] = rgbToHsv(...b);
  let dh = Math.abs(h1 - h2);
  if (dh > 180) dh = 360 - dh;
  const hueW = Math.min(s1, s2);
  return Math.min(1, (dh / 90) * hueW + Math.abs(s1 - s2) * 0.8 + Math.abs(v1 - v2));
}

// ---------------------------------------------------------------- ball ----

// Least share of a pixel the ball must cover (the rest being background)
// for it to count: a fast ball smeared by the shutter covers each pixel of
// its streak only part of the time.
const MIX_MIN = 0.2;
const NEIGHBOURS = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]];

// Whether the last n points of a path lie on a steady course: each within
// tol of where the points either side of it put it.
function steadyPath(P, n, tol) {
  if (!P || P.length < n) return false;
  for (let i = P.length - n + 1; i < P.length - 1; i++) {
    const p = P[i - 1], q = P[i], r = P[i + 1];
    const f = (q.t - p.t) / (r.t - p.t || 1e-3);
    if (Math.hypot(q.x - (p.x + (r.x - p.x) * f), q.y - (p.y + (r.y - p.y) * f)) > tol) return false;
  }
  return true;
}

export class BallTracker {
  constructor() {
    this.ready = false;
  }

  // corners: ordered table corners in processing pixels.
  // alt: keep a second track of the best moving blob (see followAlt).
  // replay: when the second track takes over, go over its path for events
  // (false keeps the path only as history; for comparing in the simulator).
  setup({ procW, procH, corners, ballRGB, tolerance = 0.5, sensitivity = 0.5, alt = true, replay = true }) {
    this.useAlt = alt;
    this.altReplay = replay;
    this.alt = null;
    this.procW = procW;
    this.procH = procH;
    this.corners = corners;
    const H = tableHomographies(corners);
    if (!H.toTable || !H.toImage) { this.ready = false; return false; }
    this.H = H;
    const len = (dist(corners.nl, corners.nr) + dist(corners.fl, corners.fr)) / 2;
    this.lenPx = len;
    this.D = Math.max(2.5, (len * 4) / TABLE.L); // ball diameter in px
    this.fastPx = (12 * len) / (TABLE.L / 100); // a fast shot, 12 m/s, in px/s
    const xs = [corners.nl[0], corners.nr[0], corners.fl[0], corners.fr[0]];
    const ys = [corners.nl[1], corners.nr[1], corners.fl[1], corners.fr[1]];
    const x0 = Math.max(0, Math.floor(Math.min(...xs) - 0.25 * len));
    const x1 = Math.min(procW, Math.ceil(Math.max(...xs) + 0.25 * len));
    const y0 = Math.max(0, Math.floor(Math.min(...ys) - 0.7 * len));
    const y1 = Math.min(procH, Math.ceil(Math.max(...ys) + 0.08 * len));
    this.roi = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    this.net = [applyH(H.toImage, TABLE.L / 2, 0), applyH(H.toImage, TABLE.L / 2, TABLE.W)];
    // The table's white lines, in cm: [x, y] of the line's middle (only the
    // one across it counts), its width, and whether it runs along x.
    this.lines = [
      [0, 1, 2, true], [0, TABLE.W - 1, 2, true], [0, TABLE.W / 2, 0.3, true],
      [1, 0, 2, false], [TABLE.L - 1, 0, 2, false],
    ];
    this.netLen = dist(this.net[0], this.net[1]) || 1;
    this.leftSign = Math.sign(this.netSide(corners.nl[0], corners.nl[1])) || -1;
    // The table's long axis in the picture, for spotting bat hits.
    const ax = corners.nr[0] - corners.nl[0] + corners.fr[0] - corners.fl[0];
    const ay = corners.nr[1] - corners.nl[1] + corners.fr[1] - corners.fl[1];
    const al = Math.hypot(ax, ay) || 1;
    this.axis = [ax / al, ay / al];
    this.stroke = null;
    this.parked = null;
    this.setColor(ballRGB, tolerance, sensitivity);
    const n = this.roi.w * this.roi.h;
    this.bg = new Float32Array(n * 3);
    this.dev = new Float32Array(n); // how much each pixel usually changes
    this.prev = new Uint8ClampedArray(n * 4); // the last frame
    this.mask = new Uint8Array(n);
    this.qual = new Float32Array(n);
    this.labels = new Int32Array(n);
    this.stack = new Int32Array(n);
    this.frames = 0;
    this.shift = [0, 0]; // how far the picture has moved since calibration (px)
    this.wobble = 0; // how much it moves from frame to frame (px, smoothed)
    this.edges = null;
    this.track = [];
    this.lastBounceT = -1;
    this.lastSide = 0;
    this.nowSide = 0;
    this.ball = null;
    this.ready = true;
    return true;
  }

  setColor(ballRGB, tolerance = 0.5, sensitivity = 0.5) {
    this.ballRGB = ballRGB;
    this.tolerance = tolerance;
    this.sensitivity = sensitivity;
    const [h, s, v] = rgbToHsv(...ballRGB);
    this.bh = h;
    this.bs = s;
    this.bv = v;
    this.white = s < 0.22;
    if (this.white) {
      this.sMax = 0.16 + 0.24 * tolerance;
      this.vMin = Math.min(0.95, Math.max(0.3, v - 0.12 - 0.35 * tolerance));
    } else {
      this.hTol = 10 + 25 * tolerance;
      // Skin and wooden handles are a dull orange: the ball is far more
      // saturated than either.
      this.sMin = s * (0.8 - 0.4 * tolerance);
      this.vMin = v * (0.6 - 0.32 * tolerance);
    }
    this.fgThr = 95 - 65 * sensitivity;
  }

  netSide(x, y) {
    const [a, b] = this.net;
    return (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
  }

  // Which end of the table a point in the picture is on. The camera is in
  // line with the net, so this holds for the ball in the air too.
  sideAt(x, y) {
    return Math.sign(this.netSide(x, y)) === this.leftSign ? 'L' : 'R';
  }

  // img: ImageData of the ROI. t: seconds. Returns { ball, blobs, events }.
  process(img, t) {
    const events = [];
    if (!this.ready) return { ball: null, blobs: [], events };
    const { data } = img;
    const { w, h } = this.roi;
    const n = w * h;
    const bg = this.bg;
    const mask = this.mask;
    const prev = this.prev;
    if (this.frames++ === 0) {
      for (let p = 0, i = 0; p < n; p++, i += 4) {
        bg[p * 3] = data[i]; bg[p * 3 + 1] = data[i + 1]; bg[p * 3 + 2] = data[i + 2];
      }
      prev.set(data);
      return { ball: null, blobs: [], events };
    }
    const { white, sMax, vMin, hTol, sMin, bh, bs, fgThr } = this;
    const qual = this.qual;
    const [kr, kg, kb] = this.ballRGB;
    // Phones change their exposure as people move about: compare with the
    // background as bright as the scene is now.
    const gain = this.sceneGain(data, n);
    // A camera that isn't perfectly still moves the picture by a fraction
    // of a pixel, which would light up every table line. Measure the move
    // and, at the background's edges, compare with the background moved
    // the same way.
    const [dx, dy] = this.estimateShift(data, gain);
    const moving = Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05;
    const near = this.near;
    const bx = Math.floor(-dx), by = Math.floor(-dy);
    const ox = -dx - bx, oy = -dy - by;
    const bo = (by * w + bx) * 3, w3 = w * 3;
    const b00 = (1 - ox) * (1 - oy), b10 = ox * (1 - oy), b01 = (1 - ox) * oy, b11 = ox * oy;
    const dev = this.dev;
    let hits = 0;
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const k = p * 3;
      const at = moving && near[p];
      let r0, g0, b0;
      if (at) {
        const q = k + bo;
        r0 = (bg[q] * b00 + bg[q + 3] * b10 + bg[q + w3] * b01 + bg[q + w3 + 3] * b11) * gain;
        g0 = (bg[q + 1] * b00 + bg[q + 4] * b10 + bg[q + w3 + 1] * b01 + bg[q + w3 + 4] * b11) * gain;
        b0 = (bg[q + 2] * b00 + bg[q + 5] * b10 + bg[q + w3 + 2] * b01 + bg[q + w3 + 5] * b11) * gain;
      } else {
        r0 = bg[k] * gain; g0 = bg[k + 1] * gain; b0 = bg[k + 2] * gain;
      }
      const diff = Math.abs(r - r0) + Math.abs(g - g0) + Math.abs(b - b0);
      // Pixels that keep changing (a line's edge on a camera that shakes a
      // little, a flickering light) need a bigger change to count.
      const unsteady = 2.5 * dev[p];
      const thr = Math.max(fgThr, unsteady);
      // A faint streak can count with a smaller change, but only where the
      // picture is otherwise steady.
      const lo = Math.max(fgThr * 0.5, unsteady);
      dev[p] += ((diff < 300 ? diff : 300) - dev[p]) * 0.02;
      let m = 0;
      let moved = false;
      if (diff > lo) {
        // A fast ball is smeared by the shutter into a faint streak: each
        // pixel is part ball, part whatever is behind it. How much ball?
        let mix = 0;
        const dr = kr - r0, dg = kg - g0, db = kb - b0;
        const l2 = dr * dr + dg * dg + db * db;
        if (l2 > 3600) {
          const cr = r - r0, cg = g - g0, cb = b - b0;
          const al = (cr * dr + cg * dg + cb * db) / l2;
          if (al >= MIX_MIN) {
            const er = cr - al * dr, eg = cg - al * dg, eb = cb - al * db;
            const lim = 12 + 0.22 * Math.min(al, 1) * Math.sqrt(l2);
            if (er * er + eg * eg + eb * eb < lim * lim) mix = Math.min(1, al);
          }
        }
        // Something new is here, unless the camera only wobbled and this is
        // the edge of a table line or the net a pixel along.
        if ((diff > thr || mix) && !this.shifted(p, r, g, b, gain)) {
          moved = true;
          if (diff > thr) {
            const max = r > g ? (r > b ? r : b) : g > b ? g : b;
            const min = r < g ? (r < b ? r : b) : g < b ? g : b;
            const v = max / 255;
            const s = max ? (max - min) / max : 0;
            if (white) {
              if (s <= sMax && v >= vMin) {
                m = 1;
                qual[p] = (1 - s / (sMax + 0.01)) * 0.5 + ((v - vMin) / (1.001 - vMin)) * 0.5;
              }
            } else if (s >= sMin && v >= vMin) {
              const d = max - min;
              let hh;
              if (max === r) hh = ((g - b) / d) % 6;
              else if (max === g) hh = (b - r) / d + 2;
              else hh = (r - g) / d + 4;
              hh *= 60;
              if (hh < 0) hh += 360;
              let dh = Math.abs(hh - bh);
              if (dh > 180) dh = 360 - dh;
              if (dh <= hTol) {
                m = 1;
                qual[p] = (1 - dh / hTol) * 0.5 + Math.min(1, s / bs) * 0.5;
              }
            }
          }
          // A streak is a ball moving fast, so it is somewhere else in the
          // last frame. Something dull orange or greyish that hardly moves
          // (a hand, a handle, a sleeve) isn't one.
          if (!m && mix && Math.abs(r - prev[i]) + Math.abs(g - prev[i + 1]) + Math.abs(b - prev[i + 2]) > fgThr * 0.5) {
            m = 1;
            qual[p] = 0.3 + 0.5 * Math.min(1, mix / 0.6);
          }
        }
      }
      mask[p] = m;
      hits += m;
      // Background learns fast where nothing moves, slowly elsewhere (so a
      // player standing still fades into it after a few seconds).
      // (The background keeps learning where it is: under a steady wobble
      // it becomes the average picture, and the shift is measured from that.)
      const a = moved ? 0.012 : 0.06;
      bg[k] += (r - bg[k]) * a;
      bg[k + 1] += (g - bg[k + 1]) * a;
      bg[k + 2] += (b - bg[k + 2]) * a;
    }
    prev.set(data);
    if (this.frames < 8) return { ball: null, blobs: [], events };

    const blobs = hits ? this.findBlobs() : [];
    const ball = this.choose(blobs, t);
    if (ball) {
      if (ball.fresh) this.track = [];
      if (ball.path) {
        // Taking over the second track: go over its path as if it had been
        // followed all along, so a crossing, hit or bounce in it counts.
        this.track = [];
        this.stroke = null;
        this.parked = null;
        this.lastSide = 0;
        for (const p of ball.path) this.push(p.t, p.x, p.y, events);
      }
      this.push(t, ball.x, ball.y, events);
    } else if (this.track.length && t - this.track[this.track.length - 1].t > 0.12) {
      this.track = [];
    }
    this.ball = ball;
    return { ball, blobs, events };
  }

  // How bright the scene is now compared with the background picture: the
  // middle of the ratios at a spread of pixels, so a player walking past
  // doesn't count.
  sceneGain(data, n) {
    const bg = this.bg;
    const hist = (this.gainHist ||= new Uint16Array(256));
    hist.fill(0);
    let count = 0;
    for (let p = (this.frames * 7) % 37; p < n; p += 37) {
      const k = p * 3, i = p * 4;
      const bl = bg[k] + bg[k + 1] + bg[k + 2];
      if (bl < 90 || bl > 660) continue; // too dark to tell, or nearly blown out
      const bin = Math.round(((data[i] + data[i + 1] + data[i + 2]) / bl - 0.5) * 255);
      if (bin < 0 || bin > 255) continue;
      hist[bin]++;
      count++;
    }
    if (count < 40) return 1;
    for (let j = 0, sum = 0; j < 256; j++) {
      sum += hist[j];
      if (sum * 2 >= count) return 0.5 + j / 255;
    }
    return 1;
  }

  // The background's strongest edges (table lines, the net, the table's
  // outline): a sample of them for measuring camera wobble, and a mask of
  // the pixels on and around them, where wobble shows. Measured on a
  // slightly blurred copy, so a shift of part of a pixel changes the
  // brightness smoothly (a sharp line one pixel wide doesn't).
  findEdges() {
    const { w, h } = this.roi;
    const n = w * h;
    const bg = this.bg;
    const near = (this.near ||= new Uint8Array(n));
    near.fill(0);
    const Y = (this.lumY ||= new Float32Array(n));
    for (let p = 0; p < n; p++) Y[p] = bg[p * 3] + bg[p * 3 + 1] + bg[p * 3 + 2];
    const L = (this.lumB ||= new Float32Array(n));
    blur3(Y, L, w, h);
    const P = [], GX = [], GY = [];
    for (let y = 7; y < h - 7; y++) {
      for (let x = 7; x < w - 7; x++) {
        const p = y * w + x;
        const gx = (L[p + 1] - L[p - 1]) / 2, gy = (L[p + w] - L[p - w]) / 2;
        if (gx * gx + gy * gy < 900) continue;
        for (let v = -2; v <= 2; v++) for (let u = -2; u <= 2; u++) near[p + v * w + u] = 1;
        P.push(p); GX.push(gx); GY.push(gy);
      }
    }
    const step = Math.max(1, Math.ceil(P.length / 3000));
    const m = Math.ceil(P.length / step);
    const e = { p: new Int32Array(m), gx: new Float32Array(m), gy: new Float32Array(m), f: new Float32Array(m), count: m };
    for (let j = 0, k = 0; k < P.length; j++, k += step) { e.p[j] = P[k]; e.gx[j] = GX[k]; e.gy[j] = GY[k]; }
    this.edges = e;
  }

  // How far the picture has moved against the background, to a fraction of
  // a pixel: from the brightness at the edges (Lucas-Kanade, a shift only),
  // starting from the last frame's answer.
  estimateShift(data, gain) {
    if (!this.edges || this.frames % 90 === 2) this.findEdges();
    const E = this.edges;
    let [dx, dy] = this.shift;
    if (E.count >= 40) {
      const { w } = this.roi;
      const L = this.lumB;
      // This frame's brightness at the edges, blurred the same way.
      const w4 = w * 4;
      for (let j = 0; j < E.count; j++) {
        const i = E.p[j] * 4;
        const s = (k) => data[k] + data[k + 1] + data[k + 2];
        E.f[j] = (s(i - w4 - 4) + 2 * s(i - w4) + s(i - w4 + 4) + 2 * s(i - 4) + 4 * s(i) + 2 * s(i + 4)
          + s(i + w4 - 4) + 2 * s(i + w4) + s(i + w4 + 4)) / 16;
      }
      for (let it = 0; it < 4; it++) {
        const ix = Math.floor(-dx), iy = Math.floor(-dy);
        const fx = -dx - ix, fy = -dy - iy;
        const o = iy * w + ix;
        const c00 = (1 - fx) * (1 - fy), c10 = fx * (1 - fy), c01 = (1 - fx) * fy, c11 = fx * fy;
        let a = 0, b = 0, c = 0, ex = 0, ey = 0;
        for (let j = 0; j < E.count; j++) {
          const q = E.p[j] + o;
          const lb = L[q] * c00 + L[q + 1] * c10 + L[q + w] * c01 + L[q + w + 1] * c11;
          const err = E.f[j] - gain * lb;
          const gx = E.gx[j] * gain, gy = E.gy[j] * gain;
          // A player or the ball in front of this edge: leave it out.
          if (Math.abs(err) > 1.5 * Math.hypot(gx, gy) + 30) continue;
          a += gx * gx; b += gx * gy; c += gy * gy; ex += gx * err; ey += gy * err;
        }
        const det = a * c - b * b;
        if (!(det > 1e-3 * (a + c) * (a + c))) break; // edges all one way: can't tell
        const ux = -(c * ex - b * ey) / det, uy = -(a * ey - b * ex) / det;
        dx = Math.max(-2.5, Math.min(2.5, dx + ux));
        dy = Math.max(-2.5, Math.min(2.5, dy + uy));
        if (Math.abs(ux) + Math.abs(uy) < 0.01) break;
      }
    }
    this.wobble += (Math.hypot(dx - this.shift[0], dy - this.shift[1]) - this.wobble) * 0.05;
    this.shift = [dx, dy];
    return this.shift;
  }

  // True when the pixel's colour lies between the background at its own
  // spot and at a neighbour's: the picture moved by up to a pixel (a camera
  // that isn't perfectly still), nothing new arrived.
  shifted(p, r, g, b, gain) {
    const { w, h } = this.roi;
    const bg = this.bg;
    const x = p % w;
    const y = (p - x) / w;
    const k0 = p * 3;
    const r0 = bg[k0] * gain, g0 = bg[k0 + 1] * gain, b0 = bg[k0 + 2] * gain;
    const cr = r - r0, cg = g - g0, cb = b - b0;
    const lim = this.fgThr * 0.6;
    for (const [dx, dy] of NEIGHBOURS) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const k1 = (ny * w + nx) * 3;
      const dr = bg[k1] * gain - r0, dg = bg[k1 + 1] * gain - g0, db = bg[k1 + 2] * gain - b0;
      const l2 = dr * dr + dg * dg + db * db;
      let f = l2 > 1 ? (cr * dr + cg * dg + cb * db) / l2 : 0;
      f = f < 0 ? 0 : f > 1 ? 1 : f;
      if (Math.abs(cr - f * dr) + Math.abs(cg - f * dg) + Math.abs(cb - f * db) <= lim) return true;
    }
    return false;
  }

  findBlobs() {
    const { w, h } = this.roi;
    const mask = this.mask;
    const labels = this.labels;
    const stack = this.stack;
    labels.fill(0);
    const D = this.D;
    const minA = Math.max(2, D * D * 0.12);
    const maxA = D * D * 14;
    const maxSpan = D * 16;
    const blobs = [];
    let label = 0;
    for (let p = 0; p < w * h; p++) {
      if (!mask[p] || labels[p]) continue;
      label++;
      if (label > 400) break;
      let sp = 0;
      stack[sp++] = p;
      labels[p] = label;
      let area = 0, sx = 0, sy = 0, sq = 0, sxx = 0, syy = 0, sxy = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
      while (sp) {
        const q = stack[--sp];
        const x = q % w;
        const y = (q - x) / w;
        area++; sx += x; sy += y; sq += this.qual[q];
        sxx += x * x; syy += y * y; sxy += x * y;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= w) continue;
            const r = ny * w + nx;
            if (mask[r] && !labels[r]) { labels[r] = label; stack[sp++] = r; }
          }
        }
      }
      if (area < minA || area > maxA) continue;
      if (x1 - x0 > maxSpan || y1 - y0 > maxSpan) continue;
      // In the picture as it was at calibration, so the table still lines up.
      const ox = this.roi.x - this.shift[0], oy = this.roi.y - this.shift[1];
      // The camera sees the net edge-on, as a thin line: when the picture
      // shakes or the light flickers, bits of it light up. Nothing that thin
      // lying along it is the ball.
      if (this.alongNet(x0 + ox, y0 + oy, x1 + 1 + ox, y1 + 1 + oy)) continue;
      const mx = sx / area, my = sy / area;
      const spread = [sxx / area - mx * mx, sxy / area - mx * my, syy / area - my * my];
      if (this.onLine(mx + ox, my + oy, spread)) continue;
      blobs.push({ x: mx + ox, y: my + oy, area, q: sq / area, bw: x1 - x0 + 1, bh: y1 - y0 + 1 });
    }
    return blobs;
  }

  // Whether a speck at (x, y), its pixels spread as given (variance across
  // x, covariance, variance across y), lies along one of the table's white
  // lines and is no thicker than the line. A picture steadied from a phone
  // in the hand is a fraction of a pixel off now and then, and bits of the
  // lines light up; the ball is round and twice as wide as the edge lines.
  onLine(x, y, [vxx, vxy, vyy]) {
    const { toTable, toImage } = this.H;
    const [tx, ty] = applyH(toTable, x, y);
    if (!(tx > -4 && tx < TABLE.L + 4 && ty > -4 && ty < TABLE.W + 4)) return false;
    const [px, py] = applyH(toImage, tx, ty);
    // Pixels per cm here, along the table's length and across it.
    const sx = dist([px, py], applyH(toImage, tx + 1, ty));
    const sy = dist([px, py], applyH(toImage, tx, ty + 1));
    const ball = 4 * Math.max(sx, sy); // its width in the picture here
    for (const [cx, cy, width, alongX] of this.lines) {
      // How far from the line's middle, in cm, and the line across the picture.
      const off = alongX ? Math.abs(ty - cy) : Math.abs(tx - cx);
      if (alongX ? tx < -2 || tx > TABLE.L + 2 : ty < -2 || ty > TABLE.W + 2) continue;
      const s = alongX ? sy : sx;
      if (off * s > (width * s) / 2 + 1.5) continue;
      const [nx, ny] = (() => {
        const [ax, ay] = alongX ? applyH(toImage, tx + 1, ty) : applyH(toImage, tx, ty + 1);
        const l = Math.hypot(ax - px, ay - py) || 1;
        return [-(ay - py) / l, (ax - px) / l];
      })();
      const thick = Math.sqrt(Math.max(0, nx * nx * vxx + 2 * nx * ny * vxy + ny * ny * vyy) * 12);
      if (thick <= Math.min(width * s + 2, 0.75 * ball)) return true;
    }
    return false;
  }

  // Whether a box in the picture lies within a ball's width of the net line.
  alongNet(x0, y0, x1, y1) {
    const band = 0.3 * this.D + 0.5;
    for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
      if (Math.abs(this.netSide(x, y)) / this.netLen > band) return false;
    }
    return true;
  }

  choose(blobs, t) {
    const before = this.lastBlobs || [];
    this.lastBlobs = blobs;
    if (!blobs.length) return null;
    const D = this.D;
    const tr = this.track;
    const last = tr[tr.length - 1];
    let tracked = null;
    let fits = null;
    if (last && t - last.t < 0.12) {
      const ahead = t - last.t;
      let px = last.x, py = last.y, gate;
      if (tr.length >= 2) {
        const prev = tr[tr.length - 2];
        const dt = last.t - prev.t || 1 / 30;
        const vx = (last.x - prev.x) / dt;
        const vy = (last.y - prev.y) / dt;
        px += vx * ahead;
        py += vy * ahead;
        // Speed from the last two steps: just after a bounce the last step
        // straddles it, and the ball looks slower than it is.
        let v = Math.hypot(vx, vy);
        if (tr.length >= 3) {
          const p2 = tr[tr.length - 3];
          v = Math.max(v, Math.hypot(prev.x - p2.x, prev.y - p2.y) / (prev.t - p2.t || 1 / 30));
        }
        // A bounce flips the vertical motion between frames, so the ball can
        // be up to twice its per-frame travel away from the straight-line guess.
        gate = Math.max(5 * D, v * ahead * 2.2 + 3 * D);
      } else {
        // Seen once, so no speed yet: allow for a fast shot (at 30 fps a
        // drive covers several ball widths a frame).
        gate = Math.max(5 * D, this.fastPx * ahead + 2 * D);
      }
      fits = (b) => Math.hypot(b.x - px, b.y - py) < gate;
      let best = null, bd = Infinity;
      for (const b of blobs) {
        const d = Math.hypot(b.x - px, b.y - py);
        if (d >= gate || b.q < 0.3) continue;
        const cost = d / gate + (1 - b.q);
        if (cost < bd) { bd = cost; best = b; }
      }
      tracked = best;
    }
    // Best new candidate: the blob that looks most like a ball, other than
    // the one being followed. And the best that wasn't there a frame ago:
    // something moving fast, as a ball in play does (a shirt or a hand
    // stays put from one frame to the next).
    let fresh = null, mover = null;
    if (blobs.length <= 16) {
      const want = D * D * 1.2;
      let bs = Infinity, bm = Infinity;
      for (const b of blobs) {
        if (b === tracked || b.q < 0.45 || b.area > want * 6) continue;
        const s = Math.abs(Math.log(b.area / want)) * 0.5 + 2 * (1 - b.q);
        if (s < bs) { bs = s; fresh = b; }
        if (s < bm && !before.some((o) => Math.hypot(o.x - b.x, o.y - b.y) < 0.6 * D)) { bm = s; mover = b; }
      }
    }
    const take = (b) => (fits?.(b) ? b : { ...b, fresh: true });
    const alt = this.useAlt ? this.followAlt(blobs, t, tracked, mover) : null;
    if (tracked) {
      // Keep following it while it moves like a ball in play. Something
      // that has all but stopped (a white shirt, a hand at rest) gives way
      // to a blob that is moving, or to any ball-like one; something slow
      // to a clearly purer ball colour (a wooden handle, for an orange
      // ball). A ball, even a slow push or one smeared by the shutter,
      // keeps its track though a shirt is closer to the ball's colour.
      const v = this.trackSpeed();
      // Something flying straight and fast, well away from what is being
      // followed: the ball leaving the server's hand or a shirt it was
      // lost against.
      const va = this.altSpeed();
      if (alt && va > 2.5 && va > 2 * v && Math.hypot(alt.x - tracked.x, alt.y - tracked.y) > 3 * D) return this.adoptAlt(alt);
      if (v < 1 && mover) return take(mover);
      if (!fresh || !(v < 0.6 || (v < 2.5 && fresh.q > tracked.q + 0.2))) return tracked;
    }
    const pick = mover || fresh;
    // Lost it, and the second track has been following this one: carry on
    // from its path (so a bounce right away can still be seen).
    if (pick && pick === alt && this.alt.length >= 3 && this.altSteady(3)) return this.adoptAlt(alt);
    return pick ? take(pick) : null;
  }

  // A second track, kept alongside the main one: of the best moving blob
  // that isn't the one being followed. Returns its blob this frame.
  followAlt(blobs, t, tracked, mover) {
    const D = this.D;
    let A = this.alt;
    if (A) {
      const a = A[A.length - 1];
      const dt = t - a.t;
      let px = a.x, py = a.y, gate;
      if (A.length >= 2) {
        const b = A[A.length - 2];
        const k = 1 / (a.t - b.t || 1e-3);
        const vx = (a.x - b.x) * k, vy = (a.y - b.y) * k;
        px += vx * dt;
        py += vy * dt;
        gate = 2 * D + 0.3 * Math.hypot(vx, vy) * dt;
      } else gate = Math.max(3 * D, this.fastPx * dt);
      let best = null, bd = gate;
      if (dt < 0.07) {
        for (const b of blobs) {
          if (b === tracked || b.q < 0.3) continue;
          const d = Math.hypot(b.x - px, b.y - py);
          if (d < bd) { bd = d; best = b; }
        }
      }
      if (best) A.push({ t, x: best.x, y: best.y, b: best });
      else A = null;
    }
    if (!A && mover && mover !== tracked) A = [{ t, x: mover.x, y: mover.y, b: mover }];
    if (A && A.length > 12) A.shift();
    this.alt = A;
    return A ? A[A.length - 1].b : null;
  }

  // Whether the last n points of the second track lie on a steady path:
  // each where the ones either side of it put it.
  altSteady(n) {
    return steadyPath(this.alt, n, 0.8 * this.D);
  }

  // Whether the followed track is flying: its last n points on a steady
  // course, going along the table at 0.8 m/s or more (dir: +1 toward the
  // right end, -1 toward the left, 0 either way). A ball in play does; the
  // specks a hand-held picture leaves along the table's lines come and go,
  // so a track hopping between them jumps about, and something standing
  // still isn't flying.
  trackFlying(n, dir = 0) {
    const tr = this.track;
    if (!steadyPath(tr, n, this.D)) return false;
    const a = tr[tr.length - n], z = tr[tr.length - 1];
    const along = (z.x - a.x) * this.axis[0] + (z.y - a.y) * this.axis[1];
    const v = (along / (z.t - a.t || 1e-3)) * (TABLE.L / 100 / this.lenPx);
    return dir ? v * dir >= 0.8 : Math.abs(v) >= 0.8;
  }

  // The second track's speed in m/s, if it has been moving steadily for a
  // few frames (else 0).
  altSpeed() {
    const A = this.alt;
    if (!A || A.length < 4 || !this.altSteady(4)) return 0;
    const a = A[A.length - 4], z = A[A.length - 1];
    const span = z.t - a.t;
    if (span < 0.04) return 0;
    return (Math.hypot(z.x - a.x, z.y - a.y) / span) * (TABLE.L / 100 / this.lenPx);
  }

  // Make the second track the main one: its blob this frame, with the path
  // that led to it (process goes over it).
  adoptAlt(b) {
    const path = this.alt.slice(0, -1).map(({ t, x, y }) => ({ t, x, y }));
    this.alt = null;
    if (this.altReplay) return { ...b, path };
    this.track = path;
    this.stroke = null;
    this.parked = null;
    this.lastSide = 0;
    return b;
  }

  // How fast the followed thing has moved over about the last tenth of a
  // second, in m/s, along its path (a ball bouncing comes down and goes back
  // up, so where it ends up says little). Infinity while the track is too
  // new to say.
  trackSpeed() {
    const tr = this.track;
    const last = tr[tr.length - 1];
    let path = 0, i = tr.length - 1;
    while (i > 0 && last.t - tr[i].t < 0.1) {
      path += Math.hypot(tr[i].x - tr[i - 1].x, tr[i].y - tr[i - 1].y);
      i--;
    }
    const span = last.t - tr[i].t;
    if (span < 0.08) return Infinity;
    return (path / span) * (TABLE.L / 100 / this.lenPx);
  }

  push(t, x, y, events) {
    const tr = this.track;
    const fromNet = this.netSide(x, y);
    // Which side of the net, once clear of it (0 while on it): a ball (or
    // anything) skimming along the net isn't crossing back and forth.
    const side = Math.abs(fromNet) / this.netLen > 0.5 * this.D ? (Math.sign(fromNet) === this.leftSign ? -1 : 1) : 0;
    tr.push({ t, x, y, side });
    while (tr.length > 40 || (tr.length && t - tr[0].t > 1.2)) tr.shift();
    if (side) {
      if (side !== this.nowSide) { this.nowSide = side; this.sideT = t; }
      if (side !== this.lastSide) {
        // Something first seen over here hasn't crossed. What came from the
        // other side has, once it is flying steadily over here (counted from
        // when it got here).
        if (!tr.some((p) => p.side && p.side !== side)) this.lastSide = side;
        else if (this.trackFlying(3, side)) {
          events.push({ type: 'cross', t: this.sideT, to: side < 0 ? 'L' : 'R' });
          this.lastSide = side;
        }
      }
    }
    this.checkStroke(t, x, y, events);
    if (tr.length >= 5) this.checkBounce(events);
  }

  // Bat hit = the ball's motion along the table turns round. A bounce never
  // does that, so this works even when the bat hides the ball for a moment:
  // the turn shows when the ball comes back into view going the other way.
  // The hit is placed at the furthest point the ball reached.
  checkStroke(t, x, y, events) {
    const s = x * this.axis[0] + y * this.axis[1];
    const pxPerCm = this.lenPx / TABLE.L;
    const turn = 14 * pxPerCm; // the ball has to come back 14 cm
    // A long gap, or a jump faster than any shot (30 m/s), starts afresh.
    const fits = (k, gap = 0.5) => k && t - k.lastT <= gap && Math.abs(s - k.lastS) <= (t - k.lastT) * 3000 * pxPerCm + 3 * this.D;
    let k = this.stroke;
    if (!fits(k)) {
      // Often the tracker has only gone to something else for a moment (a
      // bat or a hand right by the ball, while the bat hides it): keep the
      // stroke aside, and carry on with it when the ball is back.
      const back = fits(this.parked, 0.3);
      const keep = k && t - k.lastT <= 0.5 ? k : null;
      if (back) {
        k = this.stroke = this.parked;
        this.parked = keep;
      } else {
        if (keep) this.parked = keep;
        this.stroke = { dir: 0, start: s, ext: s, at: { t, x, y }, lastT: t, lastS: s };
        return;
      }
    }
    k.lastT = t;
    k.lastS = s;
    if (!k.dir) {
      if (Math.abs(s - k.start) > turn) Object.assign(k, { dir: Math.sign(s - k.start), ext: s, at: { t, x, y } });
      return;
    }
    if ((s - k.ext) * k.dir >= 0) {
      k.ext = s;
      k.at = { t, x, y };
    } else if ((k.ext - s) * k.dir > turn) {
      const a = k.at;
      // net: roughly how far from the net it turned, in cm (a ball off the
      // net cord turns right at it; players hit it well away).
      const net = (Math.abs(this.netSide(a.x, a.y)) / this.netLen / this.lenPx) * TABLE.L;
      k.hit = { type: 'hit', t: a.t, x: a.x, y: a.y, side: this.sideAt(a.x, a.y), net };
      Object.assign(k, { dir: -k.dir, ext: s, at: { t, x, y } });
    }
    // The hit counts once the ball is seen flying steadily away from it.
    if (k.hit && t - k.hit.t > 0.5) k.hit = null;
    if (k.hit && this.trackFlying(3, k.dir)) {
      events.push(k.hit);
      k.hit = null;
    }
  }

  // Bounce = the ball's lowest point in the picture, with the ball still
  // travelling the same way afterwards (a bat hit sends it back).
  checkBounce(events) {
    const p = this.track;
    const i = p.length - 3;
    const a = p[i - 2], b = p[i - 1], c = p[i], d = p[i + 1], e = p[i + 2];
    const minDy = Math.max(1.2, this.D * 0.3);
    if (!(c.y >= b.y && c.y >= d.y && b.y >= a.y && d.y >= e.y)) return;
    if (c.y - a.y < minDy || c.y - e.y < minDy) return;
    if (c.t - this.lastBounceT < 0.15) return;
    const s1 = (b.y - a.y) / (b.t - a.t || 1e-3);
    const s2 = (e.y - d.y) / (e.t - d.t || 1e-3);
    const toMs = 2.74 / this.lenPx;
    // A ball comes down onto the table and goes back up with some speed; a
    // shirt or a hand drifting down and up again doesn't.
    if (s1 * toMs < 0.25 || -s2 * toMs < 0.2) return;
    let tc = c.t;
    if (s1 - s2 > 1e-6) tc = (d.y - b.y + s1 * b.t - s2 * d.t) / (s1 - s2);
    tc = Math.min(d.t, Math.max(b.t, tc));
    const yc = Math.min(c.y + this.D, Math.max(c.y, b.y + s1 * (tc - b.t)));
    const f = (tc - b.t) / (d.t - b.t || 1e-3);
    const xc = b.x + (d.x - b.x) * f;
    const vb = (b.x - a.x) / (b.t - a.t || 1e-3);
    const va = (e.x - d.x) / (e.t - d.t || 1e-3);
    const slow = 0.35 / toMs; // px/s that counts as "not moving sideways"
    const absB = Math.abs(vb), absA = Math.abs(va);
    const ratio = absA / Math.max(absB, 1e-3);
    // Coming down steeply (a lob), the ball hardly moves sideways before the
    // bounce, too little to tell which way it's going: ask the stroke
    // tracker, which has followed it since the bat.
    const steep = absB < Math.max(slow, 0.2 * Math.abs(s1));
    let isBounce;
    // Spin changes the speed along the table a lot: backspin can nearly stop
    // the ball (a push "checks up"), topspin can make it kick off 3-4 times
    // faster than it came in. Only a turn-round means a bat hit.
    if (absA < slow) isBounce = true;
    else if (steep) {
      const k = this.stroke;
      const way = k?.dir ? k.dir * Math.sign(this.axis[0]) : 0;
      isBounce = !(way && Math.sign(va) !== way && absA * toMs > 1.2);
    } else if (Math.sign(vb) !== Math.sign(va)) isBounce = false;
    else isBounce = ratio > 0.12 && ratio < 5;
    this.lastBounceT = c.t;
    if (!isBounce) return; // a bat hit at the low point: checkStroke reports it
    const yb = yc + this.D * 0.5; // bottom of the ball touches the table
    const [tx, ty] = applyH(this.H.toTable, xc, yb);
    const tol = 3;
    const inTable = tx >= -tol && tx <= TABLE.L + tol && ty >= -tol && ty <= TABLE.W + tol;
    events.push({
      type: 'bounce',
      t: tc,
      x: xc,
      y: yb,
      tx,
      ty,
      inTable,
      side: tx < TABLE.L / 2 ? 'L' : 'R',
      vx: ((vb + va) / 2) * toMs,
    });
  }
}
