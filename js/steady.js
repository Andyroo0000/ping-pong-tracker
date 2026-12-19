// Steadying the picture for a phone held in the hand.
//
// The table's corners are set on one picture, the reference. Held in the
// hand, the phone sees the table a little differently in every picture, so
// each one is matched against the reference (lock.js): where the
// reference's table plane is now, as a homography. The part of the picture
// the ball tracker watches is then drawn back the way the reference saw it,
// so the tracker sees a still table whatever the hand does, and its
// background, its table lines and its net all stay put. Where the phone
// has turned so far that part of that view is out of the picture, what the
// tracker already knew of it fills in.

import { TableLock, I3, mul3, inv3 } from './lock.js';

// Good enough to steady on. The long lines must fit closely; the edges
// across the table (its ends, the net) only roughly, as a picture or two
// in a row can't slide the table along its length.
const steadyEnough = (r) => r && r.likely && r.fit > 0.85 && r.fitAlong > 0.85 && (r.across < 10 || r.fitAcross > 0.6);

export class Follow {
  constructor() {
    this.lock = new TableLock();
    this.clear();
  }

  clear() {
    this.lock.clear();
    this.reset();
  }

  reset() {
    this.H = null; // reference pixels to the last picture's
    this.prev = null; // and to the one before
    this.miss = 0; // pictures in a row it wasn't found in
  }

  get ready() {
    return !!this.lock.ref;
  }

  // img: the reference picture. corners: the table's, in it. at: where
  // that table is in the live picture now (a homography from img's pixels),
  // if it isn't where it was. False if there's too little in and around
  // the table to match on.
  setReference(img, corners, at = null) {
    this.reset();
    this.H = at;
    return this.lock.setReference(img, corners);
  }

  // Where the reference's table is in img: { H, ok, sure, fit }. ok: close
  // enough to steady the picture on; sure: the full check passed too (see
  // lock.js), so the table really is there. H is null (no move) until it
  // has moved.
  // search: the phone may be anywhere now (after a pause, say): look
  // further afield straight away if it isn't where it was.
  step(img, { search = false } = {}) {
    if (!this.lock.ref) return null;
    const { H, prev } = this;
    // The same move again as from the picture before to the last one.
    const back = prev ? inv3(prev) : null;
    const guess = H && back ? mul3(H, mul3(back, H)) : H;
    let res = this.lock.align(img, guess, { fine: true });
    if (!steadyEnough(res)) {
      // From where it was, all the way from the coarsest level; after a
      // few misses, further afield.
      const r2 = this.lock.align(img, H, { search: search || this.miss >= 2 });
      if (r2 && (!res || steadyEnough(r2) || r2.fit > res.fit)) res = r2;
    }
    if (!steadyEnough(res)) {
      this.miss++;
      return { H: this.H, ok: false, sure: false, fit: res?.fit ?? 0 };
    }
    this.miss = 0;
    this.prev = this.H || I3;
    this.H = res.H;
    return { H: res.H, ok: true, sure: res.ok, fit: res.fit };
  }
}

// The tracker's part of the reference view, roi { x, y, w, h } (reference
// pixels), drawn from img through H (reference pixels to img's) into out
// (ImageData of the roi's size). Where that falls off img: from fill, the
// tracker's background (three floats a pixel over the roi), or failing that
// the reference picture itself (ImageData the size of img).
export function steadyROI(img, H, roi, out, { fill = null, ref = null } = {}) {
  const { data: src, width: W, height: Hh } = img;
  const o = out.data;
  const [a, b, c, d, e, f, g, h, i] = H;
  const W4 = W * 4;
  for (let j = 0; j < roi.h; j++) {
    const Y = roi.y + j + 0.5, X0 = roi.x + 0.5;
    let nx = a * X0 + b * Y + c, ny = d * X0 + e * Y + f, nz = g * X0 + h * Y + i;
    for (let k = 0, q = j * roi.w * 4; k < roi.w; k++, q += 4, nx += a, ny += d, nz += g) {
      const x = nx / nz - 0.5, y = ny / nz - 0.5;
      if (nz > 0 && x >= 0 && y >= 0 && x < W - 1 && y < Hh - 1) {
        const xi = x | 0, yi = y | 0, fx = x - xi, fy = y - yi;
        const p = yi * W4 + xi * 4, p2 = p + W4;
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        o[q] = src[p] * w00 + src[p + 4] * w10 + src[p2] * w01 + src[p2 + 4] * w11;
        o[q + 1] = src[p + 1] * w00 + src[p + 5] * w10 + src[p2 + 1] * w01 + src[p2 + 5] * w11;
        o[q + 2] = src[p + 2] * w00 + src[p + 6] * w10 + src[p2 + 2] * w01 + src[p2 + 6] * w11;
      } else if (fill) {
        const m = (j * roi.w + k) * 3;
        o[q] = fill[m];
        o[q + 1] = fill[m + 1];
        o[q + 2] = fill[m + 2];
      } else if (ref) {
        const p = (roi.y + j) * W4 + (roi.x + k) * 4;
        o[q] = ref.data[p];
        o[q + 1] = ref.data[p + 1];
        o[q + 2] = ref.data[p + 2];
      }
      o[q + 3] = 255;
    }
  }
  return out;
}

// Whether the phone is lying still: each picture against one from a third
// of a second or so before, on a small grey copy with the brightness
// evened out (the camera keeps adjusting it). A phone that moves changes
// nearly every part of the picture with something in it; players moving
// about change only some of it.
const CELL = 4; // the grey copy's cells, in pixels each way
const EVERY = 0.3; // seconds between the pictures compared
export class Stillness {
  constructor() {
    this.reset();
  }

  reset() {
    this.old = null; // the grey copy compared against, and when it was taken
    this.oldT = 0;
    this.since = null; // when it last started lying still
  }

  // img: the picture (ImageData); t: when (seconds). Returns how long the
  // phone has lain still (seconds; 0 while it moves).
  push(img, t) {
    const { width: w, height: h, data } = img;
    const gw = Math.floor(w / CELL), gh = Math.floor(h / CELL);
    const g = new Float32Array(gw * gh);
    let sum = 0;
    for (let cy = 0; cy < gh; cy++) {
      for (let cx = 0; cx < gw; cx++) {
        let s = 0;
        for (let y = cy * CELL; y < cy * CELL + CELL; y++) {
          for (let i = (y * w + cx * CELL) * 4, k = 0; k < CELL; k++, i += 4) s += data[i] + data[i + 1] + data[i + 2];
        }
        g[cy * gw + cx] = s / (3 * CELL * CELL);
        sum += g[cy * gw + cx];
      }
    }
    const old = this.old;
    if (!old || old.g.length !== g.length || t < this.oldT) {
      this.old = { g, sum };
      this.oldT = t;
      this.since = null;
      return 0;
    }
    // Of the cells with something in them (an edge or a texture), the share
    // that changed by more than the grain of the picture would.
    const gain = old.sum / (sum || 1);
    const o = old.g;
    let busy = 0, changed = 0;
    for (let cy = 0; cy < gh - 1; cy++) {
      for (let cx = 0, p = cy * gw; cx < gw - 1; cx++, p++) {
        const tex = Math.abs(o[p] - o[p + 1]) + Math.abs(o[p] - o[p + gw]);
        if (tex < 6) continue;
        busy++;
        if (Math.abs(g[p] * gain - o[p]) > 2.5 + 0.3 * tex) changed++;
      }
    }
    // A picture only just after the one it's compared with can say the
    // phone moved, but not that it's still: a slow move hardly shows yet.
    if (busy >= 20 && changed >= 0.25 * busy) this.since = null;
    else if (this.since == null && t - this.oldT >= 0.8 * EVERY) this.since = this.oldT; // still since then
    if (t - this.oldT >= EVERY) {
      this.old = { g, sum };
      this.oldT = t;
    }
    return this.since == null ? 0 : t - this.since;
  }
}
