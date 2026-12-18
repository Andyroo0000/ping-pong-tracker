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
