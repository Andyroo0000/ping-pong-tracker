// How good is the spin estimate? Runs the simulated table through the real
// tracker, referee and spin estimate, faster than real time, and compares
// each estimate with the spin the simulation really gave the ball.
//
// In the browser console on the app's page:
//   const { runSpin } = await import('./tests/spin-sim.js');
//   await runSpin({ seconds: 180, fps: 60, theme: 0, corners: 'tapped' });
//
// noise: extra wobble (pixels) added to each tracked ball position, and
// jitter: extra error (seconds) in each frame's time, to stand in for a real
// camera's blur and uneven frame timing. The simulation itself draws a clean
// picture, so real cameras will do worse than noise 0.

import { DemoTable, THEMES } from '../js/demo.js';
import { BallTracker, detectTable } from '../js/vision.js';
import { Referee } from '../js/referee.js';
import { ReplayBuffer } from '../js/replay.js';
import { cameraModel, rallySpin, spinLabel } from '../js/spin.js';

const gauss = () => {
  let u = 0;
  for (let i = 0; i < 6; i++) u += Math.random();
  return (u - 3) * Math.SQRT2;
};

export async function runSpin({ seconds = 180, fps = 60, theme = 0, corners: cornerMode = 'tapped', tapErr = 2, noise = 0, jitter = 0 } = {}) {
  // (OffscreenCanvas where there is no page: in Node, see run-node.mjs.)
  const proc = typeof document === 'undefined' ? new OffscreenCanvas(480, 270) : Object.assign(document.createElement('canvas'), { width: 480, height: 270 });
  const ctx = proc.getContext('2d', { willReadFrequently: true });
  const buffer = new ReplayBuffer();
  let t = 0;
  let serverSide = 'L';
  let served = 0;
  const rallies = [];
  let cam = null;
  const ref = new Referee({
    onPoint: (side, reason, rally) => {
      served++;
      if (served % 2 === 0) serverSide = serverSide === 'L' ? 'R' : 'L';
      ref.setServer(serverSide);
      if (!rally) return;
      const t0 = performance.now();
      rallySpin(rally, { track: buffer.track, events: buffer.events, cam, w: 480, h: 270 });
      rally.ms = performance.now() - t0;
      rallies.push(rally);
    },
  });
  ref.setServer(serverSide);
  const sim = new DemoTable({ theme: THEMES[theme], getServerSide: () => serverSide, isReady: () => ref.state === 'ready' });
  // Every real bounce during play, with the spin the ball had coming in.
  const truth = [];
  const onBounce = sim.onTableBounce.bind(sim);
  sim.onTableBounce = (side) => {
    if (sim.phase === 'play') truth.push({ t, ...DemoTable.spinOfBounce(sim.lastBounce) });
    onBounce(side);
  };

  sim.draw();
  ctx.drawImage(sim.canvas, 0, 0, 480, 270);
  const truthPx = Object.fromEntries(Object.entries(sim.corners()).map(([k, [x, y]]) => [k, [x * 480, y * 270]]));
  let corners = truthPx;
  if (cornerMode === 'tapped') {
    const k = 480 / 1280;
    const off = () => (Math.random() * 2 - 1) * tapErr * k;
    corners = Object.fromEntries(Object.entries(truthPx).map(([n, [x, y]]) => [n, [x + off(), y + off()]]));
  }
  if (cornerMode === 'detect') {
    const [sx, sy] = sim.tableSeed();
    const found = detectTable(ctx.getImageData(0, 0, 480, 270), sx * 480, sy * 270);
    if (found) corners = found.corners;
  }
  const tracker = new BallTracker();
  tracker.setup({ procW: 480, procH: 270, corners, ballRGB: sim.theme.ball });
  cam = cameraModel(tracker.H.toImage, 480, 270);
  ref.start(0);

  const step = 1 / 60;
  const per = Math.round(60 / fps);
  for (let i = 0; i < seconds * 60; i++) {
    t += step;
    sim.step(step);
    if (i % per) continue;
    sim.draw();
    ctx.drawImage(sim.canvas, 0, 0, 480, 270);
    const r = tracker.roi;
    const tf = t + (jitter ? gauss() * jitter : 0);
    const res = tracker.process(ctx.getImageData(r.x, r.y, r.w, r.h), tf);
    const ball = res.ball && noise ? { ...res.ball, x: res.ball.x + gauss() * noise, y: res.ball.y + gauss() * noise } : res.ball;
    buffer.note(tf, ball, res.events, 480, 270);
    for (const ev of res.events) ref.onEvent(ev);
    ref.tick(t);
    if (i % 600 === 0) await new Promise((r2) => setTimeout(r2)); // let the page breathe
  }

  // Pair each landed shot with the real bounce.
  const rows = [];
  for (const rally of rallies) {
    for (const shot of rally.shots) {
      let best = null;
      for (const b of truth) if (!best || Math.abs(b.t - shot.t) < Math.abs(best.t - shot.t)) best = b;
      if (!best || Math.abs(best.t - shot.t) > 0.06) continue;
      rows.push({ n: shot.n, truth: best, est: shot.spin, label: spinLabel(shot.spin) });
    }
  }
  const est = rows.filter((r) => r.est && !r.est.none);
  const labelled = rows.filter((r) => r.label);
  const kindOf = (rps) => (rps >= 10 ? 'top' : rps <= -10 ? 'back' : 'flat');
  const err = labelled.map((r) => Math.abs(r.est.rps - r.truth.top)).sort((a, b) => a - b);
  const q = (arr, p) => (arr.length ? +arr[Math.min(arr.length - 1, Math.floor(p * arr.length))].toFixed(1) : null);
  const clear = labelled.filter((r) => Math.abs(r.truth.top) >= 10);
  const byKind = {};
  for (const r of labelled) {
    const k = r.truth.kind || '?';
    const o = (byKind[k] ??= { n: 0, signRight: 0, errs: [], truth: [], est: [] });
    o.n++;
    if (Math.sign(r.est.rps) === Math.sign(r.truth.top) || Math.abs(r.truth.top) < 10) o.signRight++;
    o.errs.push(Math.abs(r.est.rps - r.truth.top));
    o.truth.push(r.truth.top);
    o.est.push(r.est.rps);
  }
  for (const k of Object.keys(byKind)) {
    const o = byKind[k];
    const med = (a) => q([...a].sort((x, y) => x - y), 0.5);
    byKind[k] = { n: o.n, signRight: o.signRight, medErr: med(o.errs), medTruth: med(o.truth), medEst: med(o.est) };
  }
  return {
    theme: sim.theme.name, fps, cornerMode, noise, jitter,
    lens: { f: cam && +cam.f.toFixed(1), fromTable: cam?.lensFromTable, truthF: +(950 * 480 / 1280).toFixed(1) },
    shots: rows.length,
    estimated: est.length,
    labelled: labelled.length,
    // Of shots with clear spin (10 rev/s or more), how often the label had
    // the right kind (topspin or backspin).
    rightKind: clear.length ? `${clear.filter((r) => r.label.kind === kindOf(r.truth.top)).length}/${clear.length}` : null,
    wrongWay: clear.filter((r) => (r.label.kind === 'top' && r.truth.top < 0) || (r.label.kind === 'back' && r.truth.top > 0)).length,
    errorRps: { median: q(err, 0.5), p90: q(err, 0.9) },
    inRange: labelled.length ? +(labelled.filter((r) => r.est.lo <= r.truth.top && r.truth.top <= r.est.hi).length / labelled.length).toFixed(2) : null,
    msPerRally: rallies.length ? +(rallies.reduce((s, r) => s + r.ms, 0) / rallies.length).toFixed(1) : null,
    byKind,
    rows,
  };
}
