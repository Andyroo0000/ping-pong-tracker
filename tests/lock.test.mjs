import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TableLock, mul3, inv3 } from '../js/lock.js';
import { tableHomographies, applyH, TABLE } from '../js/geometry.js';

// A table and the floor around it, drawn from where the camera is: each
// pixel of a W x H picture is looked up on the table's plane (cm) through
// the inverse of toImage, 2 x 2 times for smooth edges. The floor has a
// faint pattern of its own so that it moves with the view like the table.
const W = 480, H = 270;
function draw(toImage, { table = [29, 79, 143], floor = [96, 80, 64], blank = false } = {}) {
  const inv = inv3(toImage);
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0;
      for (const [dx, dy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        const [u, v] = applyH(inv, x + dx, y + dy);
        let c = floor.map((f, i) => f + 10 * Math.sin(u * 0.05 + i) * Math.cos(v * 0.07));
        const onTable = !blank && u >= 0 && u <= TABLE.L && v >= 0 && v <= TABLE.W;
        if (onTable) {
          const edge = u < 2 || u > TABLE.L - 2 || v < 2 || v > TABLE.W - 2 || Math.abs(v - TABLE.W / 2) < 0.3;
          c = edge ? [240, 240, 236] : table;
        }
        r += c[0] / 4; g += c[1] / 4; b += c[2] / 4;
      }
      const p = (y * W + x) * 4;
      data[p] = r; data[p + 1] = g; data[p + 2] = b; data[p + 3] = 255;
    }
  }
  return { width: W, height: H, data };
}

// The table from beside it, a little above: corners in the picture.
const corners = { nl: [40, 200], nr: [440, 200], fr: [362, 112], fl: [118, 112] };
const toImage0 = tableHomographies(corners).toImage;

// A change of view, as what it does to the picture: turn by deg about the
// middle, shift by (tx, ty), and tip by (px, py) (perspective).
function view({ deg = 0, tx = 0, ty = 0, px = 0, py = 0, scale = 1 }) {
  const a = (deg * Math.PI) / 180, c = Math.cos(a) * scale, s = Math.sin(a) * scale;
  const toMid = [1, 0, -W / 2, 0, 1, -H / 2, 0, 0, 1], back = [1, 0, W / 2 + tx, 0, 1, H / 2 + ty, 0, 0, 1];
  return mul3(back, mul3([c, -s, 0, s, c, 0, px, py, 1], toMid));
}
const err = (Hfound, M) => Math.max(...Object.values(corners).map((p) => {
  const q = applyH(Hfound, ...p), t = applyH(M, ...p);
  return Math.hypot(q[0] - t[0], q[1] - t[1]);
}));

const lock = new TableLock();
test('the lock takes a picture of the table as its reference', () => {
  assert.ok(lock.setReference(draw(toImage0), corners));
});

test('the same picture matches where it was', () => {
  const res = lock.align(draw(toImage0));
  assert.ok(res.ok);
  assert.ok(err(res.H, [1, 0, 0, 0, 1, 0, 0, 0, 1]) < 0.2);
});

for (const [name, move] of Object.entries({
  'a slight turn': { deg: 1 },
  'a shift': { tx: 9, ty: -6 },
  'a tip back': { py: 0.0004, ty: 8 },
  'a turn, shift and tip together': { deg: -2.5, tx: -14, ty: 10, px: 0.0002, py: -0.0003 },
  'stepping back a little': { scale: 0.93, tx: 5 },
})) {
  test(`the table is found again after ${name}`, () => {
    const M = view(move);
    const res = lock.align(draw(mul3(M, toImage0)));
    assert.ok(res?.ok, `not matched: ${JSON.stringify(res && { fit: res.fit, cover: res.cover })}`);
    const e = err(res.H, M);
    assert.ok(e < 1, `corners ${e.toFixed(2)} px off`);
  });
}

test('a long move is found by searching', () => {
  const M = view({ deg: 3, tx: 60, ty: -25 });
  const img = draw(mul3(M, toImage0));
  const res = lock.align(img, null, { search: true });
  assert.ok(res?.ok);
  assert.ok(err(res.H, M) < 1.5);
});

test('starting from the last answer, a further move is followed', () => {
  const M1 = view({ deg: 2, tx: 20 });
  const r1 = lock.align(draw(mul3(M1, toImage0)));
  const M2 = view({ deg: 3.5, tx: 34, ty: 6 });
  const r2 = lock.align(draw(mul3(M2, toImage0)), r1.H);
  assert.ok(r2.ok);
  assert.ok(err(r2.H, M2) < 1);
});

test('no table in the picture is no match', () => {
  const res = lock.align(draw(toImage0, { blank: true }), null, { search: true });
  assert.ok(!res?.ok);
});

test('a brighter picture still matches', () => {
  const img = draw(mul3(view({ tx: 4 }), toImage0));
  for (let i = 0; i < img.data.length; i += 4) for (let k = 0; k < 3; k++) img.data[i + k] = Math.min(255, img.data[i + k] * 1.25 + 8);
  const res = lock.align(img);
  assert.ok(res.ok);
  assert.ok(err(res.H, view({ tx: 4 })) < 1);
});
