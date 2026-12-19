import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findTable, findTableAgain, findRidges } from '../js/tablefind.js';
import { Follow, steadyROI, Stillness } from '../js/steady.js';
import { applyH, tableHomographies, TABLE } from '../js/geometry.js';
import { camera, cornersOf, draw, grain, project, W, H } from './scene.js';

const KEYS = ['nl', 'nr', 'fr', 'fl'];
const worst = (a, b) => Math.max(...KEYS.map((k) => Math.hypot(a[k][0] - b[k][0], a[k][1] - b[k][1])));

// Standing views, from where someone holding the phone would be.
const VIEWS = {
  'beside the table, both near corners off the picture': { at: [137, -140, 70], look: [137, 70, -10], f: 360, tol: 2 },
  'close with the 0.5x lens': { at: [150, -55, 60], look: [137, 70, -10], f: 184, tol: 2 },
  'off the corner, the phone tipped a little': { at: [-60, -90, 75], look: [120, 70, -5], f: 360, roll: 0.03, tol: 1 },
};

for (const [name, v] of Object.entries(VIEWS)) {
  test(`finder: ${name}`, () => {
    const cam = camera(v);
    const img = grain(draw(cam), 3, 7);
    const res = findTable(img, project(cam, [80, 45, 0]), { f0: v.f });
    assert.ok(!res.fail, `failed: ${res.fail}`);
    assert.ok(worst(res.corners, cornersOf(cam)) < v.tol, `corners off by ${worst(res.corners, cornersOf(cam)).toFixed(2)} px`);
  });
}

test('finder: says which corners it worked out from the rest', () => {
  const cam = camera(VIEWS['beside the table, both near corners off the picture']);
  const res = findTable(grain(draw(cam), 3, 7), project(cam, [80, 45, 0]), { f0: 360 });
  assert.deepEqual(res.seen, { nl: false, nr: false, fr: true, fl: true });
});

test('finder: a tap on the floor finds no table', () => {
  const cam = camera(VIEWS['beside the table, both near corners off the picture']);
  const res = findTable(grain(draw(cam), 3, 7), [240, 260], { f0: 360 });
  assert.ok(res.fail);
});

// Scanned with the phone in the hand, then stood beside the table, level
// with the net, 2 m back: found again there with no tap, from the colour
// the scan found, on a picture twice the size as the app takes it (from
// there the table's lines are too thin to see at the tracker's size). A
// grey table in front of a grey wall too.
const PLACED = { at: [137, -200, 60], look: [137, 76, -10], f: 720, w: 960, h: 540 };
for (const [name, table] of [['blue', [29, 79, 143]], ['grey, against a grey wall', [58, 62, 70]]]) {
  test(`finder: finds a ${name} table again with no tap, once the phone is put down`, () => {
    const scan = camera(VIEWS['off the corner, the phone tipped a little']);
    const first = findTable(grain(draw(scan, { table }), 3, 7), project(scan, [80, 45, 0]), { f0: 360 });
    assert.ok(!first.fail, `scan failed: ${first.fail}`);
    const placed = camera(PLACED);
    const res = findTableAgain(grain(draw(placed, { table }), 3, 8), first.rgb, { f0: first.f * 2 });
    assert.ok(!res.fail, `failed: ${res.fail}`);
    const off = worst(res.corners, cornersOf(placed)) / 2; // at the tracker's size
    assert.ok(off < 1, `corners off by ${off.toFixed(2)} px`);
  });
}

// Stood lower, 40 cm above the table top, the long edges of the table are
// white lines about a pixel thick even in the bigger picture, and the top,
// seen that flat, mirrors the room: it looks paler and greyer than it did
// from where it was scanned, the far side most.
const LOW = { at: [137, -220, 40], look: [137, 76, -10], f: 720, w: 960, h: 540 };
for (const [name, table] of [['blue', [29, 79, 143]], ['grey', [58, 62, 70]]]) {
  test(`finder: finds a ${name} table again from a phone stood low, its top looking paler from there`, () => {
    const scan = camera(VIEWS['off the corner, the phone tipped a little']);
    const first = findTable(grain(draw(scan, { table, sheen: 0.8 }), 3, 7), project(scan, [80, 45, 0]), { f0: 360 });
    assert.ok(!first.fail, `scan failed: ${first.fail}`);
    const placed = camera(LOW);
    const res = findTableAgain(grain(draw(placed, { table, sheen: 0.8 }), 3, 8), first.rgb, { f0: first.f * 2 });
    assert.ok(!res.fail, `failed: ${res.fail}`);
    const off = worst(res.corners, cornersOf(placed)) / 2;
    assert.ok(off < 1, `corners off by ${off.toFixed(2)} px`);
  });
}

test('finder: a white line a pixel thick is found where it is, between a lighter side and a darker one', () => {
  const w = 120, h = 60, data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = y < 30 ? 105 : y === 30 ? 228 : 80;
      data.set([v, v, v + (y < 30 ? 40 : 0), 255], (y * w + x) * 4);
    }
  }
  const R = findRidges({ width: w, height: h, data });
  const on = [...R.y].filter((y, j) => R.x[j] > 10 && R.x[j] < w - 10);
  assert.ok(on.length > 80, `found ${on.length} points along it`);
  assert.ok(on.every((y) => Math.abs(y - 30.5) < 0.6), `found at ${Math.min(...on).toFixed(2)} to ${Math.max(...on).toFixed(2)}`);
});

test('finder: with no tap, a table of another colour is no table', () => {
  const res = findTableAgain(grain(draw(camera(PLACED)), 3, 8), [31, 106, 60], { f0: 720 });
  assert.ok(res.fail);
});

// The phone in the hand: turned and tipped about 2 degrees and moved about
// a centimetre from where the corners were set. (The outline follows the
// table top; the net stands above it and shifts against it when the phone
// moves, and pulls the far corner a little: hence 1.5 pixels.)
const at0 = { at: [-60, -90, 75], look: [120, 70, -5], f: 360 };
const moved = { at: [-58.8, -89.2, 75.8], look: [126, 66, -3], f: 360, roll: 0.012 };

test('follow: finds the table again in a picture from a hand that moved', () => {
  const cam0 = camera(at0), cam1 = camera(moved);
  const follow = new Follow();
  follow.setReference(grain(draw(cam0), 3, 1), cornersOf(cam0));
  const res = follow.step(grain(draw(cam1), 3, 2), { search: true });
  assert.ok(res.ok);
  const now = cornersOf(cam1);
  const mapped = Object.fromEntries(KEYS.map((k) => [k, applyH(res.H, ...cornersOf(cam0)[k])]));
  assert.ok(worst(mapped, now) < 1.5, `off by ${worst(mapped, now).toFixed(2)} px`);
});

test('follow: keeps up from picture to picture', () => {
  const cam0 = camera(at0);
  const follow = new Follow();
  follow.setReference(grain(draw(cam0), 3, 1), cornersOf(cam0));
  let off = 0;
  for (let k = 1; k <= 6; k++) {
    const f = k / 6;
    const cam = camera({
      at: at0.at.map((v, i) => v + (moved.at[i] - v) * f),
      look: at0.look.map((v, i) => v + (moved.look[i] - v) * f),
      f: 360, roll: moved.roll * f,
    });
    const res = follow.step(grain(draw(cam), 3, 10 + k));
    assert.ok(res.ok, `lost at step ${k}`);
    const mapped = Object.fromEntries(KEYS.map((key) => [key, applyH(res.H, ...cornersOf(cam0)[key])]));
    off = Math.max(off, worst(mapped, cornersOf(cam)));
  }
  assert.ok(off < 1.5, `off by up to ${off.toFixed(2)} px`);
});

test('steadied picture: the table top looks as it did in the reference', () => {
  const cam0 = camera(at0), cam1 = camera(moved);
  const ref = draw(cam0), now = draw(cam1);
  const follow = new Follow();
  follow.setReference(ref, cornersOf(cam0));
  const { H: Hm } = follow.step(now, { search: true });
  const roi = { x: 0, y: 0, w: W, h: H };
  const out = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4) };
  steadyROI(now, Hm, roi, out, { ref });
  // Compare inside the table, away from its edges and the net.
  const { toTable } = tableHomographies(cornersOf(cam0));
  let sum = 0, n = 0;
  for (let y = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) {
      const [tx, ty] = applyH(toTable, x, y);
      if (tx < 10 || tx > TABLE.L - 10 || ty < 10 || ty > TABLE.W - 10 || Math.abs(tx - TABLE.L / 2) < 25) continue;
      const i = (y * W + x) * 4;
      sum += Math.abs(out.data[i] - ref.data[i]) + Math.abs(out.data[i + 1] - ref.data[i + 1]) + Math.abs(out.data[i + 2] - ref.data[i + 2]);
      n++;
    }
  }
  assert.ok(n > 1000);
  assert.ok(sum / n < 6, `differs by ${(sum / n).toFixed(1)} a pixel`);
});

// Whether the phone is lying still: the same view with fresh camera grain
// each time is still, a moving player doesn't change that, and a phone in
// the hand isn't still.
const copy = (img, seed) => grain({ width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) }, 3, seed);

test('stillness: a phone lying still', () => {
  const pic = draw(camera(at0));
  const st = new Stillness();
  let quiet = 0;
  for (let k = 0; k <= 15; k++) quiet = st.push(copy(pic, 20 + k), k / 15);
  assert.ok(quiet > 0.6, `still for ${quiet.toFixed(2)} s`);
});

test('stillness: someone walking past is not the phone moving', () => {
  const cam = camera(at0);
  const st = new Stillness();
  let quiet = 0;
  for (let k = 0; k <= 10; k++) quiet = st.push(grain(draw(cam, { balls: [[-40 + 25 * k, 60, 40, 35]], ballRGB: [40, 40, 120] }), 3, 30 + k), k / 10);
  assert.ok(quiet > 0.4, `still for ${quiet.toFixed(2)} s`);
});

test('stillness: a phone being carried is not still', () => {
  const st = new Stillness();
  let most = 0;
  for (let k = 0; k <= 10; k++) {
    // Walking round the table's end, about half a metre a second.
    const cam = camera({ at: [at0.at[0] - 5 * k, at0.at[1] + 4 * k, at0.at[2] + 2 * Math.sin(k)], look: at0.look, f: 360 });
    most = Math.max(most, st.push(grain(draw(cam), 3, 40 + k), k / 10));
  }
  assert.equal(most, 0);
});
