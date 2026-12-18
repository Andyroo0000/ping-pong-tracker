// How accurate are the shot map's landing spots and rally lengths? Runs the
// simulated table through the real tracker and referee, faster than real
// time, and compares with what really happened in the simulation.
//
// In the browser console on the app's page:
//   const { runPlacement } = await import('./tests/placement-sim.js');
//   await runPlacement({ seconds: 180, fps: 60, theme: 0 });
//
// The simulation draws a clean picture (no noise, glare or heavy motion
// blur), so real cameras will do worse than this.

import { DemoTable, THEMES } from '../js/demo.js';
import { BallTracker, detectTable } from '../js/vision.js';
import { Referee } from '../js/referee.js';

// corners: 'detect' (one tap on the table), 'truth' (exact), or 'tapped':
// exact plus up to tapErr video pixels off, like four careful taps.
export async function runPlacement({ seconds = 180, fps = 60, theme = 0, corners: cornerMode = 'detect', tapErr = 2 } = {}) {
  // (OffscreenCanvas where there is no page: in Node, see run-node.mjs.)
  const proc = typeof document === 'undefined' ? new OffscreenCanvas(480, 270) : Object.assign(document.createElement('canvas'), { width: 480, height: 270 });
  const ctx = proc.getContext('2d', { willReadFrequently: true });
  let t = 0;
  let serverSide = 'L';
  let served = 0;
  const appRallies = [];
  const ref = new Referee({
    onPoint: (side, reason, rally) => {
      appRallies.push({ t, winner: side, reason, rally });
      served++;
      if (served % 2 === 0) serverSide = serverSide === 'L' ? 'R' : 'L';
      ref.setServer(serverSide);
    },
  });
  ref.setServer(serverSide);
  const truthPoints = [];
  const sim = new DemoTable({
    theme: THEMES[theme],
    getServerSide: () => serverSide,
    isReady: () => ref.state === 'ready',
    onPoint: (e) => truthPoints.push({ ...e, t, strokes: strokes }),
  });
  // Listen in on the simulation: every real bounce, and every shot played.
  const truthBounces = [];
  let strokes = 0;
  const onBounce = sim.onTableBounce.bind(sim);
  sim.onTableBounce = (side) => {
    truthBounces.push({ t, tx: sim.ball.p[0] * 100, ty: sim.ball.p[1] * 100, play: sim.phase === 'play' });
    onBounce(side);
  };
  const serve = sim.serve.bind(sim);
  sim.serve = () => { strokes = 1; serve(); };
  const hitBall = sim.hit.bind(sim);
  const truthHits = [];
  sim.hit = (by) => { strokes++; truthHits.push({ t, by, x: +(sim.ball.p[0] * 100).toFixed(0), z: +(sim.ball.p[2] * 100).toFixed(0) }); hitBall(by); };

  sim.draw();
  ctx.drawImage(sim.canvas, 0, 0, 480, 270);
  const truthPx = Object.fromEntries(Object.entries(sim.corners()).map(([k, [x, y]]) => [k, [x * 480, y * 270]]));
  let corners = truthPx;
  if (cornerMode === 'tapped') {
    const k = 480 / 1280; // video pixels to processing pixels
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
  ref.start(0);

  const appBounces = [];
  const step = 1 / 60;
  const per = Math.round(60 / fps);
  for (let i = 0; i < seconds * 60; i++) {
    t += step;
    sim.step(step);
    if (i % per) continue;
    sim.draw();
    ctx.drawImage(sim.canvas, 0, 0, 480, 270);
    const r = tracker.roi;
    const res = tracker.process(ctx.getImageData(r.x, r.y, r.w, r.h), t);
    for (const ev of res.events) {
      if (ev.type === 'bounce' && ev.inTable) appBounces.push(ev);
      ref.onEvent(ev);
    }
    ref.tick(t);
    if (i % 600 === 0) await new Promise((r) => setTimeout(r)); // let the page breathe
  }

  // Landing spots: pair each bounce the app found with the real one.
  const along = [];
  const across = [];
  const dAcross = [];
  let unmatched = 0;
  for (const a of appBounces) {
    let best = null;
    for (const b of truthBounces) if (!best || Math.abs(b.t - a.t) < Math.abs(best.t - a.t)) best = b;
    if (!best || Math.abs(best.t - a.t) > 0.06) { unmatched++; continue; }
    along.push(Math.abs(a.tx - best.tx));
    across.push(Math.abs(a.ty - best.ty));
    dAcross.push(a.ty - best.ty);
  }
  const q = (arr, p) => { const s = [...arr].sort((x, y) => x - y); return s.length ? +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1) : null; };

  // Rally lengths: pair each simulated point with the app's call.
  const lengths = { same: 0, off: [], unpaired: 0 };
  let j = 0;
  for (const e of truthPoints) {
    while (j < appRallies.length && appRallies[j].t < e.t - 2) j++;
    const a = appRallies[j];
    if (!a || a.t > e.t + 4 || !a.rally) { lengths.unpaired++; continue; }
    j++;
    if (a.rally.length === e.strokes) lengths.same++;
    else lengths.off.push({
      sim: e.strokes, app: a.rally.length, why: e.reason,
      shots: a.rally.shots.map((s) => [+s.t.toFixed(2), s.side]),
      hits: a.rally.hits.map((h) => [+h.t.toFixed(2), h.side]),
      real: truthHits.filter((h) => h.t > a.rally.since - 1 && h.t <= e.t).map((h) => [+h.t.toFixed(2), h.by, h.x, h.z]),
    });
  }
  return {
    theme: sim.theme.name, fps, cornerMode,
    bounces: { real: truthBounces.length, found: appBounces.length, unmatched },
    landingErrorCm: {
      along: { median: q(along, 0.5), p90: q(along, 0.9), max: q(along, 1) },
      across: { median: q(across, 0.5), p90: q(across, 0.9), max: q(across, 1), signedMedian: q(dAcross, 0.5) },
    },
    rallyLength: { points: truthPoints.length, same: lengths.same, off: lengths.off, unpaired: lengths.unpaired },
  };
}
