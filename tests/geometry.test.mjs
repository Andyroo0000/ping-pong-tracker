import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convexHull, reduceToQuad } from '../js/geometry.js';

const near = (p, q, tol = 2) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= tol;
const hasCorners = (quad, corners) => {
  assert.equal(quad.length, 4);
  for (const c of corners) assert.ok(quad.some((p) => near(p, c)), `no corner near ${c} in ${JSON.stringify(quad)}`);
};

test('the table top outline reduces to its 4 corners', () => {
  // A table seen from beside the net: points along each edge of the top.
  const corners = [[44, 162], [115, 108], [364, 108], [435, 162]];
  const pts = [];
  for (let i = 0; i < 4; i++) {
    const [a, b] = [corners[i], corners[(i + 1) % 4]];
    for (let k = 0; k < 40; k++) pts.push([Math.round(a[0] + ((b[0] - a[0]) * k) / 40), Math.round(a[1] + ((b[1] - a[1]) * k) / 40)]);
  }
  hasCorners(reduceToQuad(convexHull(pts)), corners);
});

test('a pixel-high bump on the near edge does not replace a corner', () => {
  // The outline found in the demo's video: where each near leg meets the
  // table, the filled area reaches one pixel lower than the edge.
  const hull = [[44, 161], [47, 158], [55, 152], [78, 135], [115, 108], [363, 108], [365, 109], [368, 111],
    [401, 135], [416, 146], [432, 158], [435, 161], [435, 162], [407, 163], [71, 163], [44, 162]];
  hasCorners(reduceToQuad(hull), [[44, 162], [115, 108], [363, 108], [435, 162]]);
});

test('fewer than 4 points is no table', () => {
  assert.equal(reduceToQuad([[0, 0], [10, 0], [5, 5]]), null);
});

// ------------------------------------------------ tables off the picture ---
import { cameraH, fitCamera, fitLine, slideNet, tableHomographies, applyH, EDGE, TABLE } from '../js/geometry.js';

const W = 480, H = 270;
const project = (Hm, x, y) => { const w = Hm[6] * x + Hm[7] * y + Hm[8]; return [(Hm[0] * x + Hm[1] * y + Hm[2]) / w, (Hm[3] * x + Hm[4] * y + Hm[5]) / w]; };
// A phone beside the table at the net, `back` cm from it and `up` cm above,
// aimed at the middle of the table.
const camera = (back, up, f = 0.742 * W, side = 0) => {
  const d = [-side, 70 + back, -5 - up];
  return [TABLE.L / 2 + side, -back, up, Math.atan2(d[0], d[1]), Math.atan2(-d[2], Math.hypot(d[0], d[1])), 0, Math.log(f)];
};
// What the picture shows of the table: points along each edge (and the net)
// that are in it, and points on its border where the table carries on.
function seen(p) {
  const Hm = cameraH(p, W, H);
  const inside = ([x, y]) => x > 0 && x < W && y > 0 && y < H;
  const lines = [];
  const along = (edge, a, b) => {
    const pts = [];
    for (let k = 0; k <= 300; k++) {
      const q = project(Hm, a[0] + ((b[0] - a[0]) * k) / 300, a[1] + ((b[1] - a[1]) * k) / 300);
      if (inside(q)) pts.push(q);
    }
    if (pts.length > 5) lines.push({ edge, pts });
  };
  along(EDGE.near, [0, 0], [TABLE.L, 0]);
  along(EDGE.far, [0, TABLE.W], [TABLE.L, TABLE.W]);
  along(EDGE.left, [0, 0], [0, TABLE.W]);
  along(EDGE.right, [TABLE.L, 0], [TABLE.L, TABLE.W]);
  along(EDGE.net, [TABLE.L / 2, 0], [TABLE.L / 2, TABLE.W]);
  const toT = tableHomographies(truthOf(p)).toTable;
  const onTable = (pt) => { const [x, y] = applyH(toT, ...pt); return x > 0 && x < TABLE.L && y > 0 && y < TABLE.W; };
  const border = [];
  for (let y = 2; y < H; y += 8) {
    if (onTable([0, y])) border.push({ edge: EDGE.left, pt: [0, y] });
    if (onTable([W, y])) border.push({ edge: EDGE.right, pt: [W, y] });
  }
  return { lines, inside: border };
}
function truthOf(p) {
  const Hm = cameraH(p, W, H);
  return { nl: project(Hm, 0, 0), nr: project(Hm, TABLE.L, 0), fr: project(Hm, TABLE.L, TABLE.W), fl: project(Hm, 0, TABLE.W) };
}
const worst = (a, b) => Math.max(...['nl', 'nr', 'fr', 'fl'].map((k) => Math.hypot(a[k][0] - b[k][0], a[k][1] - b[k][1])));

test('a straight line is found through stray points', () => {
  const pts = [];
  for (let x = 0; x < 200; x += 2) pts.push([x, 50 + x * 0.1 + (x % 4 ? 0.3 : -0.3)]);
  for (let k = 0; k < 30; k++) pts.push([k * 6, 20 + (k * 37) % 50]); // a hand, a ball
  const { line, pts: on } = fitLine(pts);
  const y = (x) => -(line[0] * x + line[2]) / line[1];
  assert.ok(Math.abs(y(0) - 50) < 0.6 && Math.abs(y(200) - 70) < 0.6, `line at ${y(0)}, ${y(200)}`);
  assert.ok(on.length >= 95 && on.length <= 105);
});

test('the hidden corners of a table that runs off both sides are worked out', () => {
  // 1.2 m away: the near corners are well off the picture, the far ones in it.
  const p = camera(120, 95);
  const truth = truthOf(p);
  assert.ok(truth.nl[0] < -50 && truth.nr[0] > W + 50, 'the near corners are off the picture');
  const fit = fitCamera({ w: W, h: H, f0: 0.75 * W, ...seen(p) });
  assert.ok(worst(fit.corners, truth) < 2, `corners ${worst(fit.corners, truth).toFixed(1)} px out`);
});

test('a wider lens than expected is still worked out when the ends show', () => {
  const p = camera(50, 60, 0.37 * W);
  const fit = fitCamera({ w: W, h: H, f0: 0.37 * W, ...seen(p) });
  assert.ok(worst(fit.corners, truthOf(p)) < 2);
  assert.ok(Math.abs(fit.f / W - 0.37) < 0.01);
});

test('a camera off to one side, with one end out of the picture', () => {
  const p = camera(100, 80, 0.742 * W, -60);
  const fit = fitCamera({ w: W, h: H, f0: 0.75 * W, ...seen(p) });
  assert.ok(worst(fit.corners, truthOf(p)) < 3, `corners ${worst(fit.corners, truthOf(p)).toFixed(1)} px out`);
});

test('sliding the net moves only the corners that are off the picture', () => {
  const c = truthOf(camera(120, 95));
  const moving = { nl: true, nr: true, fr: false, fl: false };
  const moved = slideNet(c, TABLE.L / 2 + 10, moving);
  assert.deepEqual(moved.fl, c.fl);
  assert.deepEqual(moved.fr, c.fr);
  // The new net line passes 10 cm along the table, halfway across it.
  const before = tableHomographies(c).toTable;
  const [x] = applyH(before, ...applyH(tableHomographies(moved).toImage, TABLE.L / 2, TABLE.W / 2));
  assert.ok(Math.abs(x - (TABLE.L / 2 + 10)) < 0.01, `net at ${x}`);
  // Too far and the table would fold over: no move.
  assert.equal(slideNet(c, -200, moving), null);
});

test('with one end off the picture, the net slide stretches the table from the end that shows', () => {
  const c = truthOf(camera(230, 95)); // the whole table in view
  const moved = slideNet(c, TABLE.L / 2 + 20, { nl: false, fl: false, nr: true, fr: true });
  const toT = tableHomographies(c).toTable;
  const [x] = applyH(toT, ...moved.nr);
  assert.ok(Math.abs(x - (TABLE.L + 40)) < 0.01);
  assert.deepEqual(moved.nl, c.nl);
});
