// Instant replay, part 2: the replay screen.
//
// Plays a clip cut from the ReplayBuffer at full, half or quarter speed, with
// a scrubber, frame-by-frame stepping and the ball's path drawn over the
// picture. The path is drawn up to the frame on screen, so it always ends at
// the ball you can see. Slow motion shows the frames the camera took, each
// for longer: it can't make up frames in between.

import { frameIndexAt, pathUpTo } from './replay.js';
import { bounceRole, rallyText } from './rally.js';
import { mapFrame, drawTable, drawRally, prepCanvas } from './shotmap.js';
import { spinWords } from './spin.js';

const ORANGE = '#ff7a12';
const RED = '#d71e28';
const KEEP = 14; // decoded frames kept either side of the one on screen
const RECENT = 1.6; // s of path at full strength; older shots fade back
const SPEED_TAGS = { 1: '', 0.5: '½ speed', 0.25: '¼ speed' };

function decode(blob) {
  if (typeof createImageBitmap === 'function') return createImageBitmap(blob);
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}
const fmt = (s) => Math.max(0, s).toFixed(2);

export class ReplayPlayer {
  constructor(root, { onClose = () => {}, reduceMotion = { matches: false } } = {}) {
    this.root = root;
    this.onClose = onClose;
    this.reduceMotion = reduceMotion;
    this.view = root.querySelector('.replay-view');
    this.frameCv = root.querySelector('.replay-frame');
    this.inkCv = root.querySelector('.replay-ink');
    this.fctx = this.frameCv.getContext('2d');
    this.ictx = this.inkCv.getContext('2d');
    this.scrub = root.querySelector('.scrub');
    this.thumb = root.querySelector('.scrub-thumb');
    this.done = root.querySelector('.scrub-done');
    this.ticks = root.querySelector('.scrub-ticks');
    this.playBtn = root.querySelector('[data-act="play"]');
    this.timeNow = root.querySelector('.replay-time b');
    this.timeAll = root.querySelector('.replay-time span');
    this.fpsLabel = root.querySelector('.replay-time small');
    this.speedTag = root.querySelector('.replay-speed');
    this.point = root.querySelector('.replay-point');
    this.map = root.querySelector('.replay-map');
    this.mapCv = this.map.querySelector('canvas');
    this.mapLabel = this.map.querySelector('.replay-map-label');
    this.spinBox = root.querySelector('.replay-spin');
    this.spinTag = this.spinBox.querySelector('.replay-spin-tag');
    this.spinBall = this.spinBox.querySelector('.spin-ball');
    this.spinName = this.spinBox.querySelector('.replay-spin-text b');
    this.spinAmount = this.spinBox.querySelector('.replay-spin-text span');
    this.speed = 0.5; // replays open in slow motion; the choice sticks
    this.clip = null;
    this.cache = new Map(); // frame index -> { img, dead }
    this.shown = -1;
    this.playing = false;
    this.bind();
  }

  get isOpen() {
    return !!this.clip;
  }

  // ------------------------------------------------------------ controls ---

  bind() {
    const $ = (s) => this.root.querySelector(s);
    $('.replay-close').onclick = () => this.close();
    $('[data-act="back"]').onclick = () => this.step(-1);
    $('[data-act="fwd"]').onclick = () => this.step(1);
    this.playBtn.onclick = () => this.toggle();
    for (const b of this.root.querySelectorAll('[data-speed]')) b.onclick = () => this.setSpeed(Number(b.dataset.speed));

    const seekTo = (e) => {
      const r = this.scrub.getBoundingClientRect();
      const f = Math.min(1, Math.max(0, (e.clientX - r.left) / Math.max(1, r.width)));
      this.seek(this.clip.t0 + f * (this.clip.t1 - this.clip.t0));
    };
    this.scrub.addEventListener('pointerdown', (e) => {
      if (!this.clip) return;
      this.dragging = true;
      this.pause();
      this.scrub.setPointerCapture?.(e.pointerId);
      seekTo(e);
    });
    this.scrub.addEventListener('pointermove', (e) => { if (this.dragging) seekTo(e); });
    const end = () => { this.dragging = false; };
    this.scrub.addEventListener('pointerup', end);
    this.scrub.addEventListener('pointercancel', end);

    this.root.addEventListener('keydown', (e) => {
      if (!this.clip) return;
      const k = e.key;
      const act = (fn) => { e.preventDefault(); fn(); };
      if (k === 'Escape') return act(() => this.close());
      if (k === 'ArrowLeft' || (e.target === this.scrub && k === 'ArrowDown')) return act(() => this.step(-1));
      if (k === 'ArrowRight' || (e.target === this.scrub && k === 'ArrowUp')) return act(() => this.step(1));
      if (e.target === this.scrub) {
        if (k === 'PageDown') return act(() => { this.pause(); this.seek(this.t - 0.5); });
        if (k === 'PageUp') return act(() => { this.pause(); this.seek(this.t + 0.5); });
        if (k === 'Home') return act(() => { this.pause(); this.seek(this.clip.t0); });
        if (k === 'End') return act(() => { this.pause(); this.seek(this.clip.t1); });
      }
      if ((k === ' ' || k === 'k') && !(e.target instanceof HTMLButtonElement)) return act(() => this.toggle());
    });
  }

  open(clip, meta) {
    this.release();
    this.clip = clip;
    this.meta = meta;
    this.t = clip.t0;
    this.W = this.H = 0; // size the canvases on the first frame
    this.inkDirty = true;
    this.lastPct = this.lastNow = null;
    // With the referee's record of the rally, bounces are numbered by shot
    // (1 is where the serve landed) and the serve's first bounce and the one
    // that lost the point are marked. Without it (a point given by hand),
    // they're numbered from the serve. Bounces before the serve (bouncing
    // the ball to get ready) are drawn plain.
    this.rally = meta.rally || null;
    const from = meta.liveSince ?? -Infinity;
    let n = 0;
    this.bounces = clip.events
      .filter((e) => e.type === 'bounce')
      .map((e) => {
        if (this.rally) {
          const r = bounceRole(this.rally, e.t);
          return { ...e, role: r ? r.role : 'plain', n: r?.n ?? 0 };
        }
        return e.t >= from - 0.02 ? { ...e, role: 'shot', n: ++n } : { ...e, role: 'plain', n: 0 };
      });
    const mapped = !!this.rally && (this.rally.shots.length > 0 || !!this.rally.fault);
    this.map.hidden = !mapped;
    this.mapLabel.hidden = !(mapped && this.rally.length > 1);
    if (mapped) this.mapLabel.textContent = rallyText(this.rally.length);
    this.spinKey = null;
    this.spinBox.hidden = true;

    this.point.classList.toggle('team-b', meta.team === 'B');
    this.point.querySelector('b').textContent = meta.title;
    this.point.querySelector('span').textContent = meta.detail || '';
    const len = fmt(clip.t1 - clip.t0);
    this.timeAll.textContent = `/ ${len} s`;
    this.fpsLabel.textContent = clip.fps ? `${Math.round(clip.fps)} fps` : '';
    this.scrub.setAttribute('aria-valuemin', '0');
    this.scrub.setAttribute('aria-valuemax', len);
    this.buildTicks();
    this.setSpeed(this.speed);
    this.setPlaying(false);

    this.root.hidden = false;
    // The replay sweeps in behind a white line, with the ball riding it.
    this.root.classList.remove('opening');
    if (!this.reduceMotion.matches) {
      void this.root.offsetWidth;
      this.root.classList.add('opening');
      clearTimeout(this.stingTimer);
      this.stingTimer = setTimeout(() => this.root.classList.remove('opening'), 520);
    }
    this.playBtn.focus({ preventScroll: true });

    this.lastTs = performance.now();
    cancelAnimationFrame(this.raf);
    const loop = (ts) => {
      this.frame(ts);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
    clearTimeout(this.startTimer);
    this.startTimer = setTimeout(() => this.play(), this.reduceMotion.matches ? 150 : 420);
  }

  close() {
    if (!this.clip) return;
    cancelAnimationFrame(this.raf);
    clearTimeout(this.startTimer);
    clearTimeout(this.stingTimer);
    this.release();
    this.clip = null;
    this.playing = false;
    this.root.classList.remove('opening');
    this.root.hidden = true;
    this.onClose();
  }

  release() {
    for (const e of this.cache.values()) {
      e.dead = true;
      e.img?.close?.();
    }
    this.cache.clear();
    this.shown = -1;
  }

  play() {
    const c = this.clip;
    if (!c) return;
    clearTimeout(this.startTimer);
    if (this.t >= c.t1 - 1e-6) this.t = c.t0;
    this.lastTs = performance.now();
    this.setPlaying(true);
  }

  pause() {
    clearTimeout(this.startTimer);
    this.setPlaying(false);
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  setPlaying(on) {
    this.playing = on;
    const atEnd = !on && this.clip && this.t >= this.clip.t1 - 1e-6;
    this.playBtn.classList.toggle('playing', on);
    this.playBtn.setAttribute('aria-label', on ? 'Pause' : atEnd ? 'Play again' : 'Play');
  }

  // One camera frame back or forward.
  step(d) {
    const c = this.clip;
    if (!c) return;
    clearTimeout(this.startTimer);
    const i = Math.min(c.frames.length - 1, Math.max(0, frameIndexAt(c.frames, this.t) + d));
    this.t = c.frames[i].t;
    this.setPlaying(false);
  }

  seek(t) {
    const c = this.clip;
    if (!c) return;
    this.t = Math.min(c.t1, Math.max(c.t0, t));
    this.setPlaying(this.playing);
  }

  setSpeed(s) {
    this.speed = s;
    for (const b of this.root.querySelectorAll('[data-speed]')) {
      const on = Number(b.dataset.speed) === s;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    this.speedTag.textContent = SPEED_TAGS[s] || '';
    this.speedTag.hidden = s === 1;
  }

  buildTicks() {
    const c = this.clip;
    const span = Math.max(1e-6, c.t1 - c.t0);
    const pos = (t) => `${(Math.min(1, Math.max(0, (t - c.t0) / span)) * 100).toFixed(3)}%`;
    const list = [];
    const marks = [...this.bounces, ...c.events.filter((e) => e.type === 'hit')];
    for (const e of marks) {
      if (e.t < c.t0 - 0.01 || e.t > c.t1 + 0.01) continue;
      const i = document.createElement('i');
      i.className = e.type === 'hit' ? 'h' : `b ${e.role === 'plain' ? 'pre' : e.role === 'fault' || !e.inTable ? 'out' : 'in'}`;
      i.style.left = pos(e.t);
      list.push(i);
    }
    const at = this.meta.awardT;
    if (at != null && at >= c.t0 - 0.01 && at <= c.t1 + 0.01) {
      const i = document.createElement('i');
      i.className = 'p';
      i.style.left = pos(at);
      list.push(i);
    }
    this.ticks.replaceChildren(...list);
  }

  // ------------------------------------------------------------- drawing ---

  // One step of the screen: advance the time, then show the right frame.
  frame(ts = performance.now()) {
    const c = this.clip;
    if (!c) return;
    const dt = Math.min(0.1, Math.max(0, (ts - this.lastTs) / 1000));
    this.lastTs = ts;
    if (this.playing) {
      this.t += dt * this.speed;
      if (this.t >= c.t1) {
        this.t = c.t1;
        this.setPlaying(false);
      }
    }
    if (this.size() && this.shown >= 0) this.paintFrame(this.shown);
    const i = frameIndexAt(c.frames, this.t);
    this.prefetch(i);
    this.show(i);
    if (this.inkDirty) {
      this.drawInk();
      this.drawMap();
      this.drawSpin();
      this.inkDirty = false;
    }
    this.paintBar();
  }

  size() {
    const W = this.view.clientWidth;
    const H = this.view.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (W === this.W && H === this.H && dpr === this.dpr) return false;
    this.W = W;
    this.H = H;
    this.dpr = dpr;
    for (const cv of [this.frameCv, this.inkCv]) {
      cv.width = Math.max(1, Math.round(W * dpr));
      cv.height = Math.max(1, Math.round(H * dpr));
    }
    const f = this.clip.frames[0];
    const s = Math.min(W / f.w, H / f.h);
    this.rect = { x: (W - f.w * s) / 2, y: (H - f.h * s) / 2, w: f.w * s, h: f.h * s };
    this.inkDirty = true;
    return true;
  }

  want(j) {
    const c = this.clip;
    if (j < 0 || j >= c.frames.length || this.cache.has(j)) return;
    const e = { img: null, dead: false };
    this.cache.set(j, e);
    decode(c.frames[j].blob).then((img) => {
      if (e.dead || this.clip !== c) img.close?.();
      else e.img = img;
    }, () => {});
  }

  prefetch(i) {
    const ahead = this.playing ? 8 + Math.ceil(10 * this.speed) : 2;
    this.want(i);
    for (let k = 1; k <= ahead; k++) this.want(i + k);
    for (let k = 1; k <= 2; k++) this.want(i - k);
    if (this.cache.size > KEEP * 2 + 2) {
      for (const [j, e] of this.cache) {
        if (j === this.shown || Math.abs(j - i) <= KEEP) continue;
        e.dead = true;
        e.img?.close?.();
        this.cache.delete(j);
      }
    }
  }

  show(i) {
    if (i === this.shown) return;
    if (this.cache.get(i)?.img) {
      this.paintFrame(i);
      return;
    }
    // Still decoding. Going forward, show the closest frame we have on the
    // way; going back, keep the current one until it's ready.
    if (i < this.shown) return;
    for (let k = i - 1; k >= Math.max(0, i - KEEP) && k > this.shown; k--) {
      if (this.cache.get(k)?.img) {
        this.paintFrame(k);
        return;
      }
    }
  }

  paintFrame(j) {
    const img = this.cache.get(j)?.img;
    if (!img) return;
    const g = this.fctx;
    const d = this.dpr;
    const r = this.rect;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#000';
    g.fillRect(0, 0, this.frameCv.width, this.frameCv.height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, r.x * d, r.y * d, r.w * d, r.h * d);
    this.shown = j;
    this.inkDirty = true;
  }

  // The ball's path, bounce marks and hits, up to the frame on screen.
  drawInk() {
    const c = this.clip;
    const g = this.ictx;
    const r = this.rect;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.W, this.H);
    if (this.shown < 0) return;
    const tf = c.frames[this.shown].t;
    const P = (s) => [r.x + s.x * r.w, r.y + s.y * r.h];

    const pieces = pathUpTo(c.track, tf);
    const split = tf - RECENT;
    const old = [];
    const recent = [];
    for (const piece of pieces) {
      const k = piece.findIndex((s) => s.t > split);
      if (k === -1) old.push(piece);
      else if (k === 0) recent.push(piece);
      else {
        old.push(piece.slice(0, k));
        recent.push(piece.slice(k - 1));
      }
    }
    const stroke = (list, alpha) => {
      g.beginPath();
      for (const pc of list) {
        if (pc.length < 2) continue;
        pc.forEach((s, k) => {
          const [x, y] = P(s);
          if (k) g.lineTo(x, y);
          else g.moveTo(x, y);
        });
      }
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.strokeStyle = `rgba(0,0,0,${0.5 * alpha})`;
      g.lineWidth = 7;
      g.stroke();
      g.strokeStyle = `rgba(255,122,18,${alpha})`;
      g.lineWidth = 3.5;
      g.stroke();
    };
    stroke(old, 0.35);
    stroke(recent, 1);

    // Bat hits: a small white cross.
    g.lineWidth = 2;
    g.strokeStyle = 'rgba(255,255,255,.85)';
    for (const e of c.events) {
      if (e.type !== 'hit' || e.t > tf + 1e-6) continue;
      const [x, y] = P(e);
      g.beginPath();
      g.moveTo(x - 5, y - 5); g.lineTo(x + 5, y + 5);
      g.moveTo(x + 5, y - 5); g.lineTo(x - 5, y + 5);
      g.stroke();
    }

    // Bounces: where each shot landed, numbered; the serve's first bounce as
    // an open ring; the bounce that lost the point red with a cross. Older
    // ones fade back with the path; numbers go on top of every dot.
    const labels = [];
    for (const e of this.bounces) {
      if (e.t > tf + 1e-6) continue;
      const [x, y] = P(e);
      if (e.role === 'plain' || e.role === 'serve') {
        const serve = e.role === 'serve';
        g.strokeStyle = serve ? 'rgba(0,0,0,.5)' : 'rgba(255,255,255,.8)';
        g.lineWidth = serve ? 5 : 1.5;
        g.beginPath();
        g.arc(x, y, serve ? 6 : 4, 0, Math.PI * 2);
        g.stroke();
        if (serve) {
          g.strokeStyle = ORANGE;
          g.lineWidth = 2.5;
          g.stroke();
        }
        continue;
      }
      const fault = e.role === 'fault';
      const col = e.inTable && !fault ? ORANGE : RED;
      const age = tf - e.t;
      if (age < 0.4) {
        // A splash ring for the moments after it lands (held still when motion is reduced).
        const k = this.reduceMotion.matches ? 0.4 : age / 0.4;
        g.globalAlpha = 1 - k * 0.75;
        g.strokeStyle = col;
        g.lineWidth = 2.5;
        g.beginPath();
        g.arc(x, y, 8 + k * 18, 0, Math.PI * 2);
        g.stroke();
        g.globalAlpha = 1;
      }
      const alpha = age > RECENT ? 0.6 : 1;
      g.globalAlpha = alpha;
      g.fillStyle = col;
      g.strokeStyle = '#fff';
      g.lineWidth = 2;
      g.beginPath();
      g.arc(x, y, 6, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      if (fault) {
        g.beginPath();
        g.moveTo(x - 3, y - 3); g.lineTo(x + 3, y + 3);
        g.moveTo(x + 3, y - 3); g.lineTo(x - 3, y + 3);
        g.stroke();
      }
      g.globalAlpha = 1;
      if (e.n) labels.push([String(e.n), x, y, alpha]);
    }
    // A bounce is the lowest point of the path on screen, so the space under
    // the dot is clear of both the path and the ball. Flip above at the frame's foot.
    g.font = 'italic 800 13px Archivo, "Helvetica Neue", Arial, sans-serif';
    g.textBaseline = 'middle';
    for (const [label, x, y, alpha] of labels) {
      const w = g.measureText(label).width + 10;
      const lx = Math.min(Math.max(x - w / 2, r.x + 2), r.x + r.w - w - 2);
      const ly = y + 29 <= r.y + r.h ? y + 11 : y - 29;
      g.globalAlpha = alpha;
      g.fillStyle = '#fff';
      g.fillRect(lx, ly, w, 18);
      g.fillStyle = '#000';
      g.fillText(label, lx + 5, ly + 9.5);
    }
    g.globalAlpha = 1;

    // The ball itself, when the tracker had it in this frame.
    const lastPiece = pieces[pieces.length - 1];
    const last = lastPiece?.[lastPiece.length - 1];
    if (last && tf - last.t < 0.05) {
      const [x, y] = P(last);
      const rad = Math.max(9, (this.meta.ballD || 0) * r.w * 1.5);
      g.beginPath();
      g.arc(x, y, rad, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(0,0,0,.5)';
      g.lineWidth = 5;
      g.stroke();
      g.strokeStyle = ORANGE;
      g.lineWidth = 3;
      g.stroke();
    }
  }

  // The shot map in the corner fills in as the replay reaches each landing.
  drawMap() {
    if (this.map.hidden || this.shown < 0) return;
    const { g, box } = prepCanvas(this.mapCv);
    if (!box.w) return;
    const tf = this.clip.frames[this.shown].t;
    const f = mapFrame({ x: 4, y: 18, w: box.w - 8, h: box.h - 22 });
    drawTable(g, f, this.rally.ends);
    drawRally(g, f, this.rally, {
      upTo: tf, now: tf, numbers: true, splash: this.reduceMotion.matches ? 0 : 0.45,
    });
  }

  // The spin estimate for the last landing the replay has reached, with the
  // ball turning the way the estimate says, as the camera sees it.
  drawSpin() {
    if (this.shown < 0) return;
    const tf = this.clip.frames[this.shown].t;
    let shot = null;
    for (const s of this.rally?.shots || []) if (s.t <= tf + 1e-6) shot = s;
    const key = shot ? shot.n : 0;
    if (key === this.spinKey) return;
    this.spinKey = key;
    this.spinBox.hidden = !shot;
    if (!shot) return;
    const w = shot.spin ? spinWords(shot.spin) : null;
    this.spinTag.textContent = `Spin estimate, shot ${shot.n}`;
    this.spinBox.classList.toggle('unsure', !w);
    if (!w) {
      this.spinName.textContent = 'Too unsure to call';
      this.spinAmount.textContent = !shot.spin || shot.spin.none ? 'Too little of its flight was seen.' : '';
      return;
    }
    this.spinName.textContent = w.text;
    this.spinAmount.textContent = w.amount;
    // Topspin turns the ball the way it's going: clockwise on screen for a
    // shot going right, which is one that landed on the right end.
    const right = shot.side === 'R';
    const cw = w.kind === 'top' ? right : !right;
    this.spinBall.classList.toggle('ccw', !cw);
    this.spinBall.classList.toggle('flat', w.kind === 'flat');
    const a = Math.abs(shot.spin.rps);
    this.spinBall.style.setProperty('--turn', `${a >= 60 ? 0.45 : a >= 25 ? 0.8 : 1.5}s`);
  }

  paintBar() {
    const c = this.clip;
    const f = Math.min(1, Math.max(0, (this.t - c.t0) / Math.max(1e-6, c.t1 - c.t0)));
    const pct = `${(f * 100).toFixed(3)}%`;
    if (pct !== this.lastPct) {
      this.thumb.style.left = pct;
      this.done.style.width = pct;
      this.lastPct = pct;
    }
    const now = fmt(this.t - c.t0);
    if (now !== this.lastNow) {
      this.timeNow.textContent = now;
      this.scrub.setAttribute('aria-valuenow', now);
      this.scrub.setAttribute('aria-valuetext', `${now} of ${fmt(c.t1 - c.t0)} seconds`);
      this.lastNow = now;
    }
  }
}
