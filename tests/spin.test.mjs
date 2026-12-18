import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tableHomographies, applyH } from '../js/geometry.js';
import {
  G, BALL_R, accel, flight, bounce, cameraModel, fitBounce, combine,
  rallySpin, spinLabel, spinWords, rpmText, SPIN_FPS,
} from '../js/spin.js';

// A camera beside the table, as the demo has it: 2.3 m back from the near
// edge, 95 cm up, looking at the middle; 1280x720 picture tracked at 480x270.
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a); return a.map((x) => x / l); };
const C_TRUE = [1.37, -2.3, 0.95];
const F_TRUE = (950 * 480) / 1280;
function project(p) {
  const fw = unit(sub([1.37, 0.7, -0.05], C_TRUE));
  const rt = unit(cross(fw, [0, 0, 1]));
  const up = cross(rt, fw);
  const d = sub(p, C_TRUE);
  const zc = dot(d, fw);
  return [240 + (F_TRUE * dot(d, rt)) / zc, 135 - (F_TRUE * dot(d, up)) / zc];
}
const TL = 2.74, TW = 1.525;
const corners = () => ({ nl: project([0, 0, 0]), nr: project([TL, 0, 0]), fr: project([TL, TW, 0]), fl: project([0, TW, 0]) });
const H = tableHomographies(corners());
const cam = cameraModel(H.toImage, 480, 270);

// Repeatable noise.
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += rand(); return (u - 3) * Math.SQRT2; };

// Velocity at p0 that reaches target T seconds later with spin w.
function aim(p0, target, T, w) {
  let v = [(target[0] - p0[0]) / T, (target[1] - p0[1]) / T, (target[2] - p0[2] + (G / 2) * T * T) / T];
  for (let i = 0; i < 30; i++) {
    const miss = sub(target, flight(p0, v, w, 0, [T])[0]);
    if (Math.hypot(...miss) < 1e-5) break;
    v = v.map((x, k) => x + miss[k] / T);
  }
  return v;
}

// One shot as the camera would see it: pixel positions before and after the
// bounce, every 1/fps seconds, with a little tracking noise.
function shot({ from, to, T, w, fps = 60, noise = 0.4 }) {
  const target = [to[0], to[1], BALL_R];
  const v0 = aim(from, target, T, w);
  const dt = 1 / fps;
  const pre = [];
  for (let t = 0.04; t < T - 0.002; t += dt) pre.push(t);
  const before = flight(from, v0, w, 0, [...pre, T]);
  const vin = before[before.length - 1].slice(3);
  const h = Math.hypot(vin[0], vin[1]);
  const b = bounce(h, w, Math.abs(vin[2]) * 1.89, 0.25);
  const vout = [(vin[0] / h) * b.vh, (vin[1] / h) * b.vh, Math.abs(vin[2]) * 0.89];
  const post = [];
  for (let t = Math.ceil(T / dt) * dt; t < T + 0.25; t += dt) post.push(t);
  const after = flight(target, vout, b.w, T, post);
  const see = (list, ts) => list.map((p, i) => {
    const [u, v] = project(p);
    return { t: ts[i], u: u + gauss() * noise, v: v + gauss() * noise };
  });
  return { pre: see(before.slice(0, pre.length), pre), post: see(after, post), target, T };
}

test('camera: worked out from the table corners alone', () => {
  assert.ok(cam, 'a camera model');
  assert.ok(Math.abs(cam.f - F_TRUE) / F_TRUE < 0.03, `focal length ${cam.f} vs ${F_TRUE}`);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(cam.C[k] - C_TRUE[k]) < 0.06, `camera position ${cam.C} vs ${C_TRUE}`);
  // It projects table points where the homography puts them.
  const [u, v] = cam.project([1.0, 0.5, 0]);
  const [hu, hv] = applyH(H.toImage, 100, 50);
  assert.ok(Math.hypot(u - hu, v - hv) < 0.5);
  // And a point above the table higher up in the picture.
  assert.ok(cam.project([1.0, 0.5, 0.3])[1] < v - 10);
});

test('flight: topspin dips, backspin floats', () => {
  const flat = accel([5, 0, 0], 0);
  const top = accel([5, 0, 0], 60);
  const back = accel([5, 0, 0], -60);
  assert.ok(Math.abs(flat[2] + G) < 1e-9);
  assert.ok(top[2] < -G - 2, `topspin pulls down: ${top[2]}`);
  assert.ok(back[2] > -G + 2, `backspin holds up: ${back[2]}`);
  // Drag slows it either way.
  assert.ok(flat[0] < 0 && top[0] < 0 && back[0] < 0);
});

test('bounce: topspin kicks on, backspin checks up, rolling keeps its speed', () => {
  const jn = 3 * 1.89;
  const top = bounce(3, 80, jn);
  const back = bounce(3, -40, jn);
  const flat = bounce(3, 0, jn);
  assert.ok(top.vh > 3, `topspin ${top.vh}`);
  assert.ok(back.vh < flat.vh && flat.vh < 3, `backspin ${back.vh}, flat ${flat.vh}`);
  assert.ok(flat.w > 0, 'a flat ball picks up topspin from the table');
  const rolling = 3 / (2 * Math.PI * BALL_R);
  const r = bounce(3, rolling, jn);
  assert.ok(Math.abs(r.vh - 3) < 1e-9 && Math.abs(r.w - rolling) < 1e-9);
});

const cases = [
  ['loop', { from: [-0.25, 0.5, 0.35], to: [2.15, 1.05], T: 0.42, w: 80 }, 'top'],
  ['drive', { from: [-0.2, 0.7, 0.3], to: [2.2, 0.8], T: 0.5, w: 35 }, 'top'],
  ['push', { from: [0.1, 0.6, 0.15], to: [1.75, 0.9], T: 0.7, w: -30 }, 'back'],
  ['push going left', { from: [2.6, 0.9, 0.15], to: [0.9, 0.5], T: 0.7, w: -30 }, 'back'],
  ['loop going left', { from: [3.0, 0.5, 0.35], to: [0.5, 1.2], T: 0.45, w: 80 }, 'top'],
];

for (const [name, s, kind] of cases) {
  test(`fit: ${name} at 60 fps reads as ${kind}spin, near the true spin`, () => {
    const o = shot(s);
    const fit = fitBounce(cam, { pre: o.pre, post: o.post, anchor: { t: o.T, p: o.target }, vy: { mean: 0, sd: 2 } });
    assert.ok(fit.pre && fit.post, 'both sides fitted');
    const est = combine(fit.pre, fit.post);
    assert.ok(est, 'an estimate');
    assert.equal(spinLabel(est)?.kind, kind, `estimate ${est.rps} (${est.lo} to ${est.hi})`);
    assert.ok(Math.abs(est.rps - s.w) < Math.max(20, Math.abs(s.w) * 0.4), `estimate ${est.rps} vs ${s.w}`);
  });
}

test('fit: a flat block reads as little or light spin, never heavy', () => {
  const o = shot({ from: [-0.1, 0.7, 0.3], to: [2.0, 0.9], T: 0.5, w: 5 });
  const fit = fitBounce(cam, { pre: o.pre, post: o.post, anchor: { t: o.T, p: o.target }, vy: { mean: 0, sd: 2 } });
  const est = combine(fit.pre, fit.post);
  const label = spinLabel(est);
  assert.ok(label, 'labelled');
  assert.ok(!/Heavy/.test(label.text), label.text);
  assert.ok(Math.abs(est.rps - 5) < 20, `estimate ${est.rps}`);
});

test('rally: every landing the camera saw gets an estimate', () => {
  // Two shots of a rally: a loop from the left landing right, then a push
  // back landing left, as the replay buffer keeps them (fractions of the frame).
  const loop = shot({ from: [-0.25, 0.5, 0.35], to: [2.15, 1.05], T: 0.42, w: 80 });
  const push = shot({ from: [2.9, 0.9, 0.2], to: [0.8, 0.5], T: 0.7, w: -30 });
  const t0 = 10, t1 = 11;
  const track = [];
  const add = (o, at) => { for (const s of [...o.pre, ...o.post]) track.push({ t: at + s.t, x: s.u / 480, y: s.v / 270 }); };
  add(loop, t0);
  track.push({ t: t0 + 0.7, x: null, y: null });
  add(push, t1);
  const land = (o, at, side, n) => ({ t: at + o.T, tx: o.target[0] * 100, ty: o.target[1] * 100, side, by: side === 'R' ? 'L' : 'R', n });
  const rally = { serve: { t: 9, tx: 40, ty: 40, side: 'L' }, shots: [land(loop, t0, 'R', 2), land(push, t1, 'L', 3)] };
  const events = [
    { type: 'hit', t: t0 },
    { type: 'bounce', t: t0 + loop.T },
    { type: 'hit', t: t1 },
    { type: 'bounce', t: t1 + push.T },
  ];
  rallySpin(rally, { track, events, cam, w: 480, h: 270 });
  const [a, b] = rally.shots;
  assert.equal(spinLabel(a.spin)?.kind, 'top', JSON.stringify(a.spin));
  assert.equal(spinLabel(b.spin)?.kind, 'back', JSON.stringify(b.spin));
  assert.ok(Math.abs(a.spin.fps - 60) < 1);
});

test('labels: unsure estimates get no label; rpm is rounded', () => {
  assert.equal(spinLabel(null), null);
  assert.equal(spinLabel({ none: true, fps: 60 }), null);
  assert.equal(spinLabel({ rps: 40, lo: -60, hi: 90 }), null); // range too wide
  assert.equal(spinLabel({ rps: 2, lo: -5, hi: 6 }).text, 'Little spin');
  assert.equal(spinLabel({ rps: 10, lo: -3, hi: 25 }).kind, 'flat');
  assert.equal(spinLabel({ rps: 70, lo: 50, hi: 95 }).text, 'Heavy topspin');
  assert.equal(spinLabel({ rps: 35, lo: 20, hi: 50 }).text, 'Topspin');
  assert.equal(spinLabel({ rps: -50, lo: -70, hi: -30 }).text, 'Heavy backspin');
  assert.equal(spinLabel({ rps: -25, lo: -40, hi: -12 }).text, 'Backspin');
  assert.equal(rpmText(41.3), '2,500 rpm');
  assert.equal(rpmText(-12), '700 rpm');
});

test('words: below the frame rate spin needs, only the kind, flagged rough', () => {
  const est = { rps: 41, lo: 25, hi: 58 };
  assert.deepEqual(
    { text: spinWords({ ...est, fps: 60 }).text, amount: spinWords({ ...est, fps: 60 }).amount },
    { text: 'Topspin', amount: 'about 2,500 rpm' },
  );
  const slow = spinWords({ ...est, fps: 30 });
  assert.equal(slow.rough, true);
  assert.equal(slow.amount, 'rough at 30 fps');
  assert.ok(SPIN_FPS > 30 && SPIN_FPS <= 60);
  assert.equal(spinWords({ rps: 2, lo: -5, hi: 6, fps: 60 }).amount, '');
});
