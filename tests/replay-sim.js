// Records simulated points into the replay buffer through the real tracker,
// referee and JPEG capture, faster than real time, and cuts each point's clip
// the way the app does. For checking the replay screen without a table.
//
// In the browser console on the app's page, with the demo running:
//   const { recordPoint } = await import('./tests/replay-sim.js');
//   const r = await recordPoint({ fps: 60 });
//   window.__ppc.showReplay(r.clip, r.meta);

import { DemoTable, THEMES } from '../js/demo.js';
import { BallTracker, detectTable } from '../js/vision.js';
import { Referee } from '../js/referee.js';
import { ReplayBuffer, replayWindow } from '../js/replay.js';
import { cameraModel, rallySpin } from '../js/spin.js';

// minShots: skip points until one has a rally at least this long.
export async function recordPoint({ theme = 0, fps = 60, skip = 0, maxSeconds = 60, minShots = 0 } = {}) {
  // (OffscreenCanvas where there is no page: in Node, see run-node.mjs.)
  const proc = typeof document === 'undefined' ? new OffscreenCanvas(480, 270) : Object.assign(document.createElement('canvas'), { width: 480, height: 270 });
  const ctx = proc.getContext('2d', { willReadFrequently: true });
  const buffer = new ReplayBuffer();
  let serverSide = 'L';
  let t = 0;
  let served = 0;
  let point = null;
  const ref = new Referee({
    onPoint: (side, reason, rally) => {
      served++;
      if (served % 2 === 0) serverSide = serverSide === 'L' ? 'R' : 'L';
      ref.setServer(serverSide);
      if (served <= skip || point || (rally?.length ?? 0) < minShots) return;
      point = {
        side, reason, awardT: t, liveSince: ref.liveSince, lastGood: ref.lastGood,
        timedOut: t - ref.lastGood >= ref.rallyTimeout - 0.05,
        rally: rally && Object.assign(rally, { ends: { L: 'A', R: 'B' } }),
      };
    },
  });
  ref.setServer(serverSide);
  const sim = new DemoTable({ theme: THEMES[theme], getServerSide: () => serverSide, isReady: () => ref.state === 'ready' });
  sim.draw();
  ctx.drawImage(sim.canvas, 0, 0, 480, 270);
  const [sx, sy] = sim.tableSeed();
  const found = detectTable(ctx.getImageData(0, 0, 480, 270), sx * 480, sy * 270);
  const c = sim.corners();
  const corners = found ? found.corners : Object.fromEntries(Object.entries(c).map(([k, [x, y]]) => [k, [x * 480, y * 270]]));
  const tracker = new BallTracker();
  tracker.setup({ procW: 480, procH: 270, corners, ballRGB: sim.theme.ball });
  ref.start(0);

  const step = 1 / 60;
  const per = Math.round(60 / fps);
  const cost = [];
  for (let i = 0; i < maxSeconds * 60; i++) {
    t += step;
    sim.step(step);
    if (i % per) continue;
    sim.draw();
    ctx.drawImage(sim.canvas, 0, 0, 480, 270);
    const r = tracker.roi;
    const res = tracker.process(ctx.getImageData(r.x, r.y, r.w, r.h), t);
    for (const ev of res.events) ref.onEvent(ev);
    ref.tick(t);
    const c0 = performance.now();
    const stored = buffer.capture(sim.canvas, t);
    cost.push(performance.now() - c0); // time the page spends per frame
    await stored; // the app doesn't wait, but here frames come faster than real time
    buffer.note(t, res.ball, res.events, 480, 270);
    if (point && t >= point.awardT + 0.6) break;
  }
  if (!point) return null;
  // Spin estimates for the rally's landings, as the app adds them.
  const cam = cameraModel(tracker.H.toImage, 480, 270);
  if (point.rally) rallySpin(point.rally, { track: buffer.track, events: buffer.events, cam, w: 480, h: 270 });
  const w = replayWindow({ ...point, auto: true, lastSeen: buffer.lastSeen(point.awardT + 0.6), have: buffer.span() });
  const clip = buffer.clip(w.t0, w.t1);
  cost.sort((a, b) => a - b);
  return {
    clip,
    window: w,
    meta: {
      team: point.side === 'L' ? 'A' : 'B',
      title: `Point to ${point.side === 'L' ? 'the left' : 'the right'}`,
      detail: `Simulated point: ${point.reason.toLowerCase()}.`,
      awardT: point.awardT,
      liveSince: point.liveSince,
      ballD: tracker.D / 480,
      rally: point.rally,
    },
    point,
    capture: {
      mode: buffer.mode,
      dropped: buffer.dropped,
      msPerFrame: { median: cost[cost.length >> 1], p95: cost[Math.floor(cost.length * 0.95)], max: cost[cost.length - 1] },
    },
    clipInfo: {
      frames: clip.frames.length, seconds: +(clip.t1 - clip.t0).toFixed(2), fps: +clip.fps.toFixed(1),
      kB: Math.round(clip.bytes / 1024), kBPerFrame: Math.round(clip.bytes / 1024 / Math.max(1, clip.frames.length)),
      bounces: clip.events.filter((e) => e.type === 'bounce').length,
      seen: clip.track.filter((s) => s.x != null).length,
    },
  };
}
