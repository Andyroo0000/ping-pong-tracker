import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BallTracker } from '../js/vision.js';
import { TABLE } from '../js/geometry.js';
import { camera, cornersOf, project } from './scene.js';

// A phone beside the table, the whole table in view.
const cam = camera({ at: [137, -260, 90], look: [137, 76, -10], f: 360 });
const corners = cornersOf(cam);

function tracker() {
  const t = new BallTracker();
  assert.ok(t.setup({ procW: 480, procH: 270, corners, ballRGB: [246, 246, 240] }));
  return t;
}

// Follow a path of table points [x, y, z] (cm), one a frame at 60 fps, as
// the tracker would: the events it reports.
function follow(t, path, t0 = 0) {
  const events = [];
  path.forEach(([x, y, z], i) => {
    const [u, v] = project(cam, [x, y, z]);
    t.push(t0 + i / 60, u, v, events);
  });
  return events;
}
// From a to b in n frames, in a straight line.
const flight = (a, b, n) => Array.from({ length: n }, (_, i) => a.map((v, k) => v + ((b[k] - v) * i) / (n - 1)));

test('tracker: a ball flying over the net crosses it once', () => {
  const ev = follow(tracker(), flight([60, 70, 20], [220, 80, 20], 24));
  assert.deepEqual(ev.filter((e) => e.type === 'cross').map((e) => e.to), ['R']);
});

test('tracker: a track hopping about over the net does not cross it', () => {
  // Specks that come and go along the far edge, picked one after another.
  const xs = [150, 110, 160, 128, 170, 100, 150, 120, 165];
  const ev = follow(tracker(), xs.map((x) => [x, TABLE.W - 1, 0]));
  assert.equal(ev.filter((e) => e.type === 'cross').length, 0);
});

test('tracker: something first seen past the net has not crossed it', () => {
  const t = tracker();
  follow(t, flight([60, 70, 20], [100, 70, 20], 8));
  // The tracker loses that and picks up something new, on the other side.
  t.track = [];
  const ev = follow(t, flight([180, 70, 20], [250, 70, 20], 10), 1);
  assert.equal(ev.filter((e) => e.type === 'cross').length, 0);
});

test('tracker: a bat hit counts once the ball is flying back', () => {
  const ev = follow(tracker(), [...flight([150, 70, 25], [255, 75, 30], 14), ...flight([250, 75, 30], [150, 70, 25], 14).slice(1)]);
  const hits = ev.filter((e) => e.type === 'hit');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].side, 'R');
});

test('tracker: a turn followed by jumps about is no hit', () => {
  const back = [[230, 75, 30], [180, 75, 30], [235, 75, 30], [190, 75, 30], [240, 75, 30], [175, 75, 30]];
  const ev = follow(tracker(), [...flight([150, 70, 25], [255, 75, 30], 14), ...back]);
  assert.equal(ev.filter((e) => e.type === 'hit').length, 0);
});

test('tracker: a thin speck lying along a white line is not the ball', () => {
  const t = tracker();
  const [x, y] = project(cam, [70, TABLE.W / 2, 0]);
  const D = t.D;
  // A speck 6 pixels long along the centre line, a pixel thick.
  const along = [project(cam, [71, TABLE.W / 2, 0])[0] - x, project(cam, [71, TABLE.W / 2, 0])[1] - y];
  const l = Math.hypot(...along);
  const [ax, ay] = [along[0] / l, along[1] / l];
  const s2 = 36 / 12; // spread along it: 6 pixels long
  const thin = [ax * ax * s2, ax * ay * s2, ay * ay * s2];
  assert.ok(t.onLine(x, y, thin));
  // The ball there is round and as wide as the ball.
  const r2 = (D / 4) ** 2;
  assert.ok(!t.onLine(x, y, [r2, 0, r2]));
  // And the same thin speck away from the lines is left alone.
  const [x2, y2] = project(cam, [70, 40, 0]);
  assert.ok(!t.onLine(x2, y2, thin));
});
