// Fast-forward check of the whole camera pipeline on the simulated table:
// render frames, run the real tracker and referee, and compare each point the
// app gives with what really happened in the simulation.
//
// In the browser console on the app's page:
//   const { runSim } = await import('./tests/simulate.js');
//   await runSim({ seconds: 120, fps: 60 });
// Many at once, in parallel: see tests/sim-batch.js.

import { DemoTable, THEMES } from '../js/demo.js';
import { BallTracker, detectTable } from '../js/vision.js';
import { Referee } from '../js/referee.js';
import { findTable, findTableAgain } from '../js/tablefind.js';
import { Follow, steadyROI, Stillness } from '../js/steady.js';
import { frameMove } from '../js/lock.js';
import { applyH, tableHomographies } from '../js/geometry.js';

// The app's ball colour buttons (js/app.js), for runs where the player picks
// "white" or "orange" instead of tapping the ball.
const PRESETS = { white: [246, 246, 240], orange: [255, 132, 30] };

// drop: the share of frames the phone fails to deliver (0.2 = 1 in 5), and
// jitter: error in each frame's time (seconds), for an uneven camera.
// look: passed to the simulated table (shutter blur, players, glare,
// camera position: see DemoTable). camera: faults of a real camera applied
// to each frame (see cameraFx). ball: 'theme' (the exact colour), 'preset'
// (the app's white/orange button) or [r, g, b].
// finder: find the table the way a tap does now (tablefind.js, then the
// older colour fill), else with the colour fill alone. steady: follow the
// table in every frame and steady the picture for the tracker, as the app
// does for a phone held in the hand (on by default when look.hand or
// look.place is set). With look.place (the phone put down somewhere new
// after the table was found), the table is lost on the way, looked for
// again once the phone lies still and taken up there, as the app does
// (runLock, settle and lookAgain in js/app.js): `place` in the result says
// what happened when, and how the points went from then on.
export async function runSim({
  seconds = 120, fps = 60, theme = 0, rallyTimeout = 2.2, log = false, drop = 0, jitter = 0,
  look = {}, camera = {}, ball = 'theme', tolerance = 0.5, sensitivity = 0.5, probe = null, detail = false,
  tracker: trackerOpts = {}, finder = false, steady = !!(look.hand || look.place),
} = {}) {
  const proc = makeCanvas(480, 270);
  const ctx = proc.getContext('2d', { willReadFrequently: true });
  let serverSide = 'L';
  let served = 0;
  const truth = [];
  const app = [];
  const ref = new Referee({
    rallyTimeout,
    onPoint: (side, reason, rally) => {
      app.push({
        winner: side, reason, t,
        ...(detail && rally && {
          serveSeen: !!rally.serve,
          shots: rally.shots.map((s) => `${s.side}${s.unseen ? '~' : ''}@${s.t.toFixed(2)}`).join(' '),
        }),
      });
      served++;
      if (served % 2 === 0) serverSide = serverSide === 'L' ? 'R' : 'L';
      ref.setServer(serverSide);
    },
    onChange: (state) => states.push({ t, state }),
  });
  const states = []; // the referee's states over time (for detail)
  const marks = []; // the tracker's bat hits and net crossings (for detail)
  const phases = []; // the simulation's: wait, play, dribble, passback
  ref.setServer(serverSide);
  let t = 0;
  const sim = new DemoTable({
    theme: THEMES[theme],
    getServerSide: () => serverSide,
    isReady: () => ref.state === 'ready',
    onPoint: (e) => truth.push({ ...e, t }),
    look,
  });
  // Every real bounce on the table, to mark the tracker's bounces against.
  const realBounces = [];
  const realHits = []; // and every real bat hit
  const onHit = sim.hit.bind(sim);
  sim.hit = (by) => {
    realHits.push({ t: sim.t, by });
    onHit(by);
  };
  const onBounce = sim.onTableBounce.bind(sim);
  sim.onTableBounce = (side) => {
    realBounces.push({ t: sim.t, side, phase: sim.phase, decided: !!sim.expect });
    onBounce(side);
  };
  const fx = cameraFx(camera);
  let moved = [0, 0]; // how far the camera has moved the picture (for probes)
  const frame = (at) => {
    const [dx, dy] = (moved = fx.offset(at));
    ctx.fillStyle = '#555';
    ctx.fillRect(0, 0, 480, 270);
    ctx.setTransform(1, 0, 0, 1, dx, dy);
    ctx.drawImage(sim.canvas, 0, 0, 480, 270);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  };
  const step = 1 / 60;
  const per = Math.round(60 / fps);
  // Calibrate from one rendered frame, as a tap on the table would.
  sim.draw();
  frame(0);
  const [sx, sy] = sim.tableSeed();
  let still = ctx.getImageData(0, 0, 480, 270);
  fx.apply(still, 0);
  let found = null;
  if (finder) {
    const nf = findTable(still, [sx * 480, sy * 270], { f0: (sim.f / 1280) * 480 }); // the app knows the lens
    if (nf && !nf.fail) found = nf;
  }
  found ||= detectTable(still, sx * 480, sy * 270);
  const truthNow = () => Object.fromEntries(Object.entries(sim.corners()).map(([k, [x, y]]) => [k, [x * 480, y * 270]]));
  let truthPx = truthNow();
  const truth0 = truthPx; // where the table was when it was found
  let corners = found ? found.corners : truthPx;
  const follow = steady ? new Follow() : null;
  if (follow) follow.setReference(still, corners);
  const lockErr = []; // how far off the followed table is, each frame (px)
  let lockMissed = 0;
  let roiImg = null;
  const tracker = new BallTracker();
  const white = sim.theme.ball[2] > 200;
  const ballRGB = Array.isArray(ball) ? ball : ball === 'preset' ? PRESETS[white ? 'white' : 'orange'] : sim.theme.ball;
  tracker.setup({ procW: 480, procH: 270, corners, ballRGB, tolerance, sensitivity, ...trackerOpts });
  // The phone put down somewhere new (look.place): as the app, see above.
  const place = look.place ? {
    lost: false, lostAt: 0, lookAt: -Infinity, wait: 0, fails: 0, refAt: 0, movedAt: -Infinity, stillness: new Stillness(), events: [], from: null,
    rgb: found?.rgb ?? hexRGB(sim.theme.table), f: found?.f ?? (sim.f / 1280) * 480,
  } : null;
  const big = place ? makeCanvas(960, 540) : null;
  // A new reference: the picture img, with the table at c in it.
  const reRef = (img, c) => {
    corners = c;
    still = img;
    truthPx = truthNow();
    follow.setReference(img, c);
    tracker.setup({ procW: 480, procH: 270, corners: c, ballRGB, tolerance, sensitivity, ...trackerOpts });
    roiImg = null;
    if (place) place.refAt = t;
    return { ok: true, sure: true, H: null }; // the table is where c says, in img
  };
  // How far the table at c is from the real one, at its worst over the
  // part of the table in the picture (px).
  const errOf = (c) => {
    const A = tableHomographies(truthPx).toImage, B = tableHomographies(c).toImage;
    if (!B) return Infinity;
    let worst = 0;
    for (let x = 0; x <= 274; x += 13.7) {
      for (let y = 0; y <= 152.5; y += 15.25) {
        const p = applyH(A, x, y);
        if (p[0] < 0 || p[1] < 0 || p[0] > 480 || p[1] > 270) continue;
        const q = applyH(B, x, y);
        worst = Math.max(worst, Math.hypot(p[0] - q[0], p[1] - q[1]));
      }
    }
    return worst;
  };
  ref.start(0);
  const counts = { bounces: 0, inTable: 0, hits: 0, frames: 0, seen: 0 };
  const seenBounces = [];
  const total = Math.round(seconds * 60);
  for (let i = 0; i < total; i++) {
    t += step;
    sim.step(step);
    if (!phases.length || phases[phases.length - 1].phase !== sim.phase) phases.push({ t, phase: sim.phase });
    if (i % per) continue;
    if (drop && Math.random() < drop) { ref.tick(t); continue; }
    sim.draw();
    frame(t);
    let img;
    if (follow) {
      const full = ctx.getImageData(0, 0, 480, 270);
      fx.apply(full, t);
      let st = follow.step(full);
      if (!st?.ok) lockMissed++;
      if (place) {
        const quiet = place.stillness.push(full, t);
        if (!quiet) { place.wait = 0; place.fails = 0; place.movedAt = t; }
        const mark = (what, extra) => place.events.push({ t: +t.toFixed(2), what, ...extra });
        if (st?.ok) {
          place.lostAt = 0;
          if (place.lost && st.sure) { place.lost = false; ref.start(t); mark('followed'); }
          // Followed all the way, and now lying still: take up the new view.
          if (!place.lost && quiet >= 1 && place.movedAt > place.refAt && st.sure && st.H && ref.state !== 'live'
            && frameMove(st.H, null, 480, 270) >= 40 && follow.prev && frameMove(st.H, follow.prev, 480, 270) <= 2) {
            st = reRef(full, Object.fromEntries(Object.entries(corners).map(([k, q]) => [k, applyH(st.H, ...q)])));
            place.from ??= t;
            mark('settled', { err: +errOf(corners).toFixed(1) });
          }
        } else {
          place.lostAt ||= t;
          if (!place.lost && t - place.lostAt >= (ref.state === 'live' ? 2.5 : 1.2)) { place.lost = true; ref.pause(); mark('lost'); }
        }
        if (place.lost && quiet >= 1 && t - place.lookAt >= place.wait) {
          place.lookAt = t;
          const g = big.getContext('2d', { willReadFrequently: true });
          g.drawImage(sim.canvas, 0, 0, 960, 540);
          const pic = g.getImageData(0, 0, 960, 540);
          fx.apply(pic, t);
          const t0 = performance.now();
          const res = findTableAgain(pic, place.rgb, { f0: place.f * 2 });
          const ms = Math.round(performance.now() - t0);
          if (res.fail) {
            place.fails++;
            place.wait = Math.min(30, 3 * 2 ** (place.fails - 1));
            mark('not found', { why: res.fail, ms });
          } else {
            st = reRef(full, Object.fromEntries(Object.entries(res.corners).map(([k, [x, y]]) => [k, [x / 2, y / 2]])));
            place.lost = false;
            place.from ??= t;
            ref.start(t);
            mark('found', { err: +errOf(corners).toFixed(1), ms });
          }
        }
        if (place.lost) { ref.tick(t); continue; }
      }
      if (st?.ok) {
        // The followed table against the real one, at the corners in view.
        const now = truthNow();
        let e = 0;
        for (const k of ['nl', 'nr', 'fr', 'fl']) {
          const q = now[k];
          if (q[0] < -20 || q[1] < -20 || q[0] > 500 || q[1] > 290) continue;
          const p = st.H ? applyH(st.H, ...truthPx[k]) : truthPx[k];
          e = Math.max(e, Math.hypot(p[0] - q[0], p[1] - q[1]));
        }
        lockErr.push(e);
      }
      if (!st?.ok && follow.miss > 3) { ref.tick(t); continue; } // lost: nothing to track on
      const r = tracker.roi;
      img = steadyROI(full, follow.H || [1, 0, 0, 0, 1, 0, 0, 0, 1], r, (roiImg ||= new ImageData(r.w, r.h)), { fill: tracker.frames ? tracker.bg : null, ref: still });
    } else {
      const r = tracker.roi;
      img = ctx.getImageData(r.x, r.y, r.w, r.h);
      fx.apply(img, t);
    }
    const tf = jitter ? t + (Math.random() - 0.5) * 2 * jitter : t;
    const res = tracker.process(img, tf);
    if (probe && probe({ t, img, res, tracker, sim, ref, real: realBounces, moved, follow }) === false) break;
    counts.frames++;
    if (res.ball) counts.seen++;
    for (const ev of res.events) {
      if (ev.type === 'bounce') {
        counts.bounces++;
        if (ev.inTable) counts.inTable++;
        seenBounces.push({ t: ev.t, side: ev.side, inTable: ev.inTable, vx: ev.vx, state: ref.state });
        if (log) console.log(t.toFixed(2), 'bounce', ev.side, ev.inTable, ev.tx.toFixed(0), ev.ty.toFixed(0), ev.vx.toFixed(2), ref.state);
        ref.onEvent(ev);
      } else {
        if (ev.type === 'hit') counts.hits++;
        if (detail) marks.push(ev.type === 'hit' ? { t: ev.t, hit: ev.side } : { t: ev.t, cross: ev.to });
        ref.onEvent(ev); // as the app does: bat hits and net crossings
      }
    }
    ref.tick(t);
  }
  // Pair each simulated point with the app's call.
  let agree = 0;
  const wrong = [];
  const after = { points: 0, agree: 0 }; // from when the phone was put down and the table taken up
  let j = 0;
  for (const e of truth) {
    while (j < app.length && app[j].t < e.t - 2) { wrong.push({ extra: app[j] }); j++; }
    const a = app[j];
    const late = place?.from != null && e.t > place.from;
    if (late) after.points++;
    if (a && a.t < e.t + rallyTimeout + 1.5) {
      if (a.winner === e.winner) { agree++; if (late) after.agree++; }
      else wrong.push({ sim: e, app: a });
      j++;
    } else wrong.push({ sim: e, app: null });
  }
  const tableErr = found
    ? Math.max(...['nl', 'nr', 'fr', 'fl'].map((k) => Math.hypot(found.corners[k][0] - truth0[k][0], found.corners[k][1] - truth0[k][1])))
    : null;
  const q = (a, f) => { const v = [...a].sort((x, y) => x - y); return v.length ? +v[Math.min(v.length - 1, Math.floor(f * v.length))].toFixed(2) : null; };
  return {
    theme: sim.theme.name, fps, simPoints: truth.length, appPoints: app.length, agree, wrong, counts, tableErr,
    ...(follow && { lock: { missed: lockMissed, errMedian: q(lockErr, 0.5), errP90: q(lockErr, 0.9), errMax: q(lockErr, 1) } }),
    ...(place && { place: { events: place.events, from: place.from, ...after } }),
    bounces: markBounces(realBounces, seenBounces),
    ...(detail && { truth, app, realBounces, seenBounces, states, phases, marks, realHits }),
  };
}

// How many real table bounces the tracker reported (within 60 ms, same
// side), and how many bounces it reported on the table that never happened.
function markBounces(real, seen) {
  const used = new Set();
  let found = 0, play = 0, playFound = 0;
  for (const b of real) {
    let best = -1, bd = 0.06;
    seen.forEach((s, k) => {
      const d = Math.abs(s.t - b.t);
      if (!used.has(k) && s.side === b.side && d < bd) { bd = d; best = k; }
    });
    if (best >= 0) { used.add(best); found++; b.found = true; seen[best].real = true; }
    // Bounces in a rally up to the one that decides the point: the ones
    // the score depends on (not dribbles, the ball being sent back to the
    // server, or the ball bouncing on after the point is over).
    if (b.phase === 'play' && !b.decided) {
      play++;
      if (best >= 0) playFound++;
    }
  }
  const falseIn = seen.filter((s, k) => s.inTable && !used.has(k)).length;
  return { real: real.length, found, play, playFound, falseIn };
}

const hexRGB = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function makeCanvas(w, h) {
  if (typeof document === 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

// Faults of a real phone camera, applied to each frame the tracker gets.
//   noise: sensor noise (standard deviation, 0-255 levels);
//   flicker: brightness wobble from mains lighting (0.04 = ±4%), beating
//     at 20 Hz against the frame rate;
//   ae: auto-exposure steps: every few seconds the brightness moves to a new
//     level, up to this share brighter or darker, over a fraction of a second;
//   shake: wobble of a camera that isn't on a firm stand (pixels, in the
//     480-wide frame); bumps: knocks per minute (a 3 px jolt that rings out).
export function cameraFx({ noise = 0, flicker = 0, ae = 0, shake = 0, bumps = 0 } = {}) {
  const gauss = new Float32Array(1 << 16);
  for (let i = 0; i < gauss.length; i += 2) {
    const u = Math.random() || 1e-9, v = Math.random();
    const m = Math.sqrt(-2 * Math.log(u));
    gauss[i] = m * Math.cos(2 * Math.PI * v);
    gauss[i + 1] = m * Math.sin(2 * Math.PI * v);
  }
  const ph = [0, 1, 2].map(() => Math.random() * 2 * Math.PI);
  let gain = 1, target = 1, nextAe = 2 + Math.random() * 4, lastT = 0;
  let bump = null, nextBump = bumps ? (60 / bumps) * Math.random() : Infinity;
  const TAU = 2 * Math.PI;
  return {
    offset(t) {
      let dx = 0, dy = 0;
      if (shake) {
        dx = shake * (0.6 * Math.sin(TAU * 7.3 * t + ph[0]) + 0.4 * Math.sin(TAU * 12.1 * t + ph[1]));
        dy = shake * (0.6 * Math.sin(TAU * 9.1 * t + ph[2]) + 0.4 * Math.sin(TAU * 15.7 * t + ph[0]));
      }
      if (t >= nextBump) {
        bump = { t, dx: (Math.random() * 2 - 1) * 3, dy: (Math.random() * 2 - 1) * 3 };
        nextBump = t + (60 / bumps) * (0.5 + Math.random());
      }
      if (bump) {
        const k = Math.exp(-(t - bump.t) / 0.15) * Math.cos(TAU * 4 * (t - bump.t));
        dx += bump.dx * k;
        dy += bump.dy * k;
      }
      return [dx, dy];
    },
    apply(img, t) {
      if (ae && t >= nextAe) {
        target = 1 + (Math.random() * 2 - 1) * ae;
        nextAe = t + 2 + Math.random() * 5;
      }
      gain += (target - gain) * (1 - Math.exp(-Math.max(0, t - lastT) / 0.15));
      lastT = t;
      const m = gain * (1 + flicker * Math.sin(TAU * 20 * t));
      if (m === 1 && !noise) return;
      const d = img.data;
      const s = noise * 0.7; // shared by the three channels, and each its own
      let g = (Math.random() * 65536) | 0;
      for (let i = 0; i < d.length; i += 4) {
        const l = s ? gauss[g++ & 0xffff] * s : 0;
        d[i] = d[i] * m + l + (s ? gauss[g++ & 0xffff] * s : 0);
        d[i + 1] = d[i + 1] * m + l + (s ? gauss[g++ & 0xffff] * s : 0);
        d[i + 2] = d[i + 2] * m + l + (s ? gauss[g++ & 0xffff] * s : 0);
      }
    },
  };
}
