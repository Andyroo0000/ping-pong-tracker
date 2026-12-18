// Instant replay, part 1: the rolling buffer.
//
// Every camera frame is shrunk to 640 px wide and kept as a JPEG, along with
// where the tracker saw the ball and the bounces it found. Only the last ten
// seconds or so are kept. After a point, the rally is cut out of the buffer
// as a clip for the replay screen (replay-player.js).
//
// The JPEG encoding runs in a worker when the browser has OffscreenCanvas, so
// it doesn't take time away from ball tracking. Otherwise it runs on the page
// at up to 30 frames a second.

export const MAX_CLIP = 10; // longest replay, in seconds
export const KEEP_SECONDS = 12; // a little more, for the moment after the call
export const REPLAY_WIDTH = 640;
const MAX_BYTES = 60e6; // hard cap on stored JPEGs, whatever the frame rate
const QUALITY = 0.72;
const MAX_IN_FLIGHT = 3; // frames being encoded at once; more are skipped
const GAP = 0.13; // s without the ball that breaks the drawn path

export class ReplayBuffer {
  constructor({ keep = KEEP_SECONDS, width = REPLAY_WIDTH, maxBytes = MAX_BYTES } = {}) {
    this.keep = keep;
    this.width = width;
    this.maxBytes = maxBytes;
    this.mode = null; // 'worker', 'page' or 'off', picked on the first frame
    this.gen = 0;
    this.reset();
  }

  reset() {
    this.frames = []; // { t, blob, w, h }, oldest first
    this.track = []; // { t, x, y }: ball centre as fractions of the frame, x null when not seen
    this.events = []; // { t, type: 'bounce' | 'hit', x, y, inTable, side }
    this.bytes = 0;
    this.dropped = 0;
    this.inFlight = 0;
    this.lastCapture = -Infinity;
    this.gen++; // frames still being encoded from before a reset are thrown away
  }

  // ------------------------------------------------- capture (browser only) ---

  // Keep a frame from a <video> (or a canvas). Resolves to true once it is
  // stored. The app doesn't wait for it; the test harness does.
  capture(source, t) {
    if (!this.mode) this.mode = this.pickMode();
    if (this.mode === 'off') return Promise.resolve(false);
    const sw = source.videoWidth || source.width;
    const sh = source.videoHeight || source.height;
    if (!sw || !sh) return Promise.resolve(false);
    if (this.inFlight >= MAX_IN_FLIGHT) {
      this.dropped++;
      return Promise.resolve(false);
    }
    if (this.mode === 'page' && t - this.lastCapture < 1 / 31) return Promise.resolve(false);
    const w = Math.min(this.width, sw);
    const h = Math.round((w * sh) / sw);
    this.lastCapture = t;
    this.inFlight++;
    const gen = this.gen;
    const done = (blob) => {
      this.inFlight--;
      if (!blob || gen !== this.gen) return false;
      this.add({ t, blob, w, h });
      return true;
    };
    let resolve;
    const stored = new Promise((r) => (resolve = r));
    try {
      if (this.mode === 'worker') {
        if (!this.oc || this.oc.width !== w || this.oc.height !== h) {
          this.oc = new OffscreenCanvas(w, h);
          this.octx = this.oc.getContext('2d');
        }
        this.octx.drawImage(source, 0, 0, w, h);
        const bitmap = this.oc.transferToImageBitmap();
        const id = ++this.seq;
        this.waiting.set(id, (blob) => resolve(done(blob)));
        try {
          this.worker.postMessage({ id, bitmap, quality: QUALITY }, [bitmap]);
        } catch (err) {
          this.waiting.delete(id);
          throw err;
        }
        return stored;
      }
      if (!this.cv) {
        this.cv = document.createElement('canvas');
        this.cvx = this.cv.getContext('2d');
      }
      if (this.cv.width !== w || this.cv.height !== h) {
        this.cv.width = w;
        this.cv.height = h;
      }
      this.cvx.drawImage(source, 0, 0, w, h);
      this.cv.toBlob((blob) => resolve(done(blob)), 'image/jpeg', QUALITY);
      return stored;
    } catch (err) {
      console.warn('[replay] could not keep a frame:', err);
      this.inFlight--;
      if (this.mode === 'worker') this.toPage();
      else this.mode = 'off';
      return Promise.resolve(false);
    }
  }

  pickMode() {
    if (typeof document === 'undefined') return 'off';
    try {
      if (typeof OffscreenCanvas === 'function' && typeof Worker === 'function'
        && 'transferToImageBitmap' in OffscreenCanvas.prototype
        && new OffscreenCanvas(1, 1).getContext('2d')) {
        this.worker = new Worker(new URL('./replay-worker.js', import.meta.url));
        this.waiting = new Map();
        this.seq = 0;
        this.worker.onmessage = (e) => {
          const { id, blob, error } = e.data;
          const cb = this.waiting.get(id);
          this.waiting.delete(id);
          // A browser without JPEG support here would hand back big PNGs.
          if (error || (blob && blob.type !== 'image/jpeg')) {
            console.warn('[replay] worker encoding failed, encoding on the page instead:', error || blob.type);
            this.toPage();
          }
          cb?.(error ? null : blob);
        };
        this.worker.onerror = (e) => {
          console.warn('[replay] worker failed, encoding on the page instead:', e.message);
          this.toPage();
        };
        return 'worker';
      }
    } catch (err) {
      console.warn('[replay] no worker encoding:', err);
    }
    return 'page';
  }

  toPage() {
    if (this.mode !== 'worker') return;
    this.mode = 'page';
    this.worker?.terminate();
    this.worker = null;
    const waiting = [...this.waiting.values()];
    this.waiting.clear();
    for (const cb of waiting) cb(null);
  }

  // ------------------------------------------------------ storage (pure) ---

  add(frame) {
    const fr = this.frames;
    if (fr.length && fr[fr.length - 1].t > frame.t) {
      let i = fr.length - 1;
      while (i > 0 && fr[i - 1].t > frame.t) i--;
      fr.splice(i, 0, frame);
    } else fr.push(frame);
    this.bytes += frame.blob.size || 0;
    this.trim(fr[fr.length - 1].t);
  }

  trim(now) {
    const cut = now - this.keep;
    const fr = this.frames;
    let i = 0;
    while (i < fr.length - 1 && (fr[i].t < cut || this.bytes > this.maxBytes)) {
      this.bytes -= fr[i].blob.size || 0;
      i++;
    }
    if (i) fr.splice(0, i);
  }

  // Where the ball was in this frame (w, h: size of the tracker's picture).
  note(t, ball, events, w, h) {
    this.track.push({ t, x: ball ? ball.x / w : null, y: ball ? ball.y / h : null });
    for (const e of events || []) {
      if (e.type === 'bounce') {
        this.events.push({ t: e.t, type: 'bounce', x: e.x / w, y: e.y / h, inTable: !!e.inTable, side: e.side });
      } else if (e.type === 'hit') {
        this.events.push({ t: e.t, type: 'hit', x: e.x / w, y: e.y / h });
      }
    }
    const cut = t - this.keep - 0.5;
    while (this.track.length && this.track[0].t < cut) this.track.shift();
    while (this.events.length && this.events[0].t < cut) this.events.shift();
  }

  // First and last stored frame times, or null.
  span() {
    const fr = this.frames;
    return fr.length ? [fr[0].t, fr[fr.length - 1].t] : null;
  }

  // Last time the tracker saw the ball, up to `limit`.
  lastSeen(limit = Infinity) {
    for (let i = this.track.length - 1; i >= 0; i--) {
      const s = this.track[i];
      if (s.t <= limit && s.x != null) return s.t;
    }
    return null;
  }

  // Everything between t0 and t1, as a clip that outlives the buffer.
  clip(t0, t1) {
    const frames = this.frames.filter((f) => f.t >= t0 - 1e-6 && f.t <= t1 + 1e-6);
    const a = frames.length ? frames[0].t : t0;
    const b = frames.length ? frames[frames.length - 1].t : t1;
    const track = this.track.filter((s) => s.t >= a - 0.2 && s.t <= b + 0.05);
    const events = this.events.filter((e) => e.t >= a - 0.05 && e.t <= b + 0.05);
    const span = b - a;
    return {
      t0: a, t1: b, frames, track, events,
      fps: frames.length > 1 && span > 0 ? (frames.length - 1) / span : 0,
      bytes: frames.reduce((s, f) => s + (f.blob.size || 0), 0),
    };
  }
}

// Index of the frame on screen at time t: the last one taken at or before t.
export function frameIndexAt(frames, t) {
  let hi = frames.length - 1;
  if (hi < 0) return -1;
  if (t <= frames[0].t) return 0;
  if (t >= frames[hi].t) return hi;
  let lo = 0;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t) lo = mid;
    else hi = mid;
  }
  return lo;
}

// The ball's path up to time t, in pieces split where the tracker lost it.
export function pathUpTo(track, t, gap = GAP) {
  const pieces = [];
  let cur = null;
  let prev = -Infinity;
  for (const s of track) {
    if (s.t > t + 1e-6) break;
    if (s.x == null) { cur = null; continue; }
    if (!cur || s.t - prev > gap) { cur = []; pieces.push(cur); }
    cur.push(s);
    prev = s.t;
  }
  return pieces;
}

// Which part of the buffer to replay for a point.
//   auto: the referee gave the point. liveSince: the serve's first bounce.
//   lastGood: the last good bounce. timedOut: given because no good bounce
//   came in time, so the action ended a while before the call.
//   lastSeen: last time the ball was seen. have: [first, last] frame times.
// truncated: the rally was too long to replay from its serve.
export function replayWindow({
  awardT, auto, liveSince = null, lastGood = null, timedOut = false, lastSeen = null,
  have = null, maxLen = MAX_CLIP, pre = 1.2, post = 0.6, byHand = 5,
}) {
  let t0;
  let t1 = awardT + post;
  if (auto) {
    // A time-out is called a couple of seconds after the last shot.
    if (timedOut && lastSeen != null) t1 = Math.min(t1, Math.max(lastGood ?? lastSeen, lastSeen) + 1.0);
    t0 = (liveSince ?? t1 - 6) - pre; // from just before the serve
  } else {
    // A point added by hand: the last few seconds of play before the tap.
    t1 = lastSeen != null && awardT - lastSeen < 6 ? Math.min(awardT, lastSeen + 1.0) : awardT;
    t0 = t1 - byHand;
  }
  if (t1 - t0 > maxLen) t0 = t1 - maxLen;
  if (have) {
    t0 = Math.max(t0, have[0]);
    t1 = Math.min(t1, have[1]);
  }
  const truncated = !!auto && liveSince != null && t0 > liveSince + 1e-6;
  return { t0, t1, truncated };
}
