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

// The app's ball colour buttons (js/app.js), for runs where the player picks
// "white" or "orange" instead of tapping the ball.
const PRESETS = { white: [246, 246, 240], orange: [255, 132, 30] };

// drop: the share of frames the phone fails to deliver (0.2 = 1 in 5), and
// jitter: error in each frame's time (seconds), for an uneven camera.
// look: passed to the simulated table (shutter blur, players, glare,
// camera position: see DemoTable). camera: faults of a real camera applied
// to each frame (see cameraFx). ball: 'theme' (the exact colour), 'preset'
// (the app's white/orange button) or [r, g, b].
export async function runSim({
  seconds = 120, fps = 60, theme = 0, rallyTimeout = 2.2, log = false, drop = 0, jitter = 0,
  look = {}, camera = {}, ball = 'theme', tolerance = 0.5, sensitivity = 0.5, probe = null, detail = false,
  tracker: trackerOpts = {},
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
  const still = ctx.getImageData(0, 0, 480, 270);
  fx.apply(still, 0);
  const found = detectTable(still, sx * 480, sy * 270);
  const c = sim.corners();
  const truthPx = Object.fromEntries(Object.entries(c).map(([k, [x, y]]) => [k, [x * 480, y * 270]]));
  const corners = found ? found.corners : truthPx;
  const tracker = new BallTracker();
  const white = sim.theme.ball[2] > 200;
  const ballRGB = Array.isArray(ball) ? ball : ball === 'preset' ? PRESETS[white ? 'white' : 'orange'] : sim.theme.ball;
  tracker.setup({ procW: 480, procH: 270, corners, ballRGB, tolerance, sensitivity, ...trackerOpts });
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
    const r = tracker.roi;
    const img = ctx.getImageData(r.x, r.y, r.w, r.h);
    fx.apply(img, t);
    const tf = jitter ? t + (Math.random() - 0.5) * 2 * jitter : t;
    const res = tracker.process(img, tf);
    if (probe && probe({ t, img, res, tracker, sim, ref, real: realBounces, moved }) === false) break;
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
  let j = 0;
  for (const e of truth) {
    while (j < app.length && app[j].t < e.t - 2) { wrong.push({ extra: app[j] }); j++; }
    const a = app[j];
    if (a && a.t < e.t + rallyTimeout + 1.5) {
      if (a.winner === e.winner) agree++;
      else wrong.push({ sim: e, app: a });
      j++;
    } else wrong.push({ sim: e, app: null });
  }
  const tableErr = found
    ? Math.max(...['nl', 'nr', 'fr', 'fl'].map((k) => Math.hypot(found.corners[k][0] - truthPx[k][0], found.corners[k][1] - truthPx[k][1])))
    : null;
  return {
    theme: sim.theme.name, fps, simPoints: truth.length, appPoints: app.length, agree, wrong, counts, tableErr,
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
