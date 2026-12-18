import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Referee } from '../js/referee.js';
import { BallTracker } from '../js/vision.js';
import { rallyLength, rallyStats, turned, bounceRole } from '../js/rally.js';

const mk = (opts = {}) => {
  const points = [];
  const ref = new Referee({ onPoint: (w, why, rally) => points.push({ w, why, rally }), rallyTimeout: 2, ...opts });
  ref.setServer('L');
  ref.start(0);
  ref.tick(1);
  return { ref, points };
};
const b = (side, t, vx, tx = side === 'L' ? 60 : 210, ty = 70) => ({ type: 'bounce', side, t, vx, tx, ty, inTable: true });
const hit = (side, t, net) => ({ type: 'hit', side, t, net });

test('rally record: where each shot landed, and who hit it', () => {
  const { ref, points } = mk();
  ref.onEvent(b('L', 2, 0.1)); // dribble before the serve
  ref.onEvent(b('L', 4, 3, 50, 40)); // serve, own side
  assert.equal(ref.shotsIn, 0);
  ref.onEvent(b('R', 4.4, 3, 220, 100)); // serve lands
  assert.equal(ref.shotsIn, 1);
  ref.onEvent(hit('R', 4.7));
  ref.onEvent(b('L', 5.0, -4, 40, 120));
  ref.onEvent(hit('L', 5.3));
  ref.onEvent(b('R', 5.6, 4, 250, 20));
  ref.tick(7.7); // nobody gets the last one back
  const { w, why, rally } = points[0];
  assert.equal(w, 'L');
  assert.equal(why, 'No return');
  assert.deepEqual(rally.serve, { t: 4, tx: 50, ty: 40, side: 'L' });
  assert.deepEqual(rally.shots.map((s) => [s.n, s.by, s.side, s.tx, s.ty]), [
    [1, 'L', 'R', 220, 100],
    [2, 'R', 'L', 40, 120],
    [3, 'L', 'R', 250, 20],
  ]);
  assert.equal(rally.fault, null);
  assert.equal(rally.loser, 'R');
  assert.equal(rally.length, 3); // no hit after the last landing: they missed it
});

test('rally length counts a last shot that was hit but did not land', () => {
  const { ref, points } = mk();
  ref.onEvent(b('L', 4, 3));
  ref.onEvent(b('R', 4.4, 3));
  ref.onEvent(hit('R', 4.7)); // returned...
  ref.onEvent(hit('R', 4.75)); // (a second report of the same hit doesn't double count)
  ref.tick(7);
  assert.equal(points[0].rally.length, 2); // ...into the net or long
});

test('rally length ignores hits on the wrong side, or long after the bounce', () => {
  const r = {
    shots: [{ t: 10, side: 'R' }],
    hits: [{ t: 10.3, side: 'L' }, { t: 12, side: 'R' }, { t: 10.01, side: 'R' }],
  };
  assert.equal(rallyLength(r), 1);
  r.hits.push({ t: 10.5, side: 'R' });
  assert.equal(rallyLength(r), 2);
});

test('rally record: serve faults and double bounces keep the bounce that lost it', () => {
  const { ref, points } = mk();
  ref.onEvent(b('L', 4, 3));
  ref.onEvent(b('L', 4.3, 3, 120, 30)); // serve bounces twice on the server's side
  assert.equal(points[0].why, 'Serve fault');
  assert.deepEqual(points[0].rally.fault, { t: 4.3, tx: 120, ty: 30, side: 'L' });
  assert.equal(points[0].rally.length, 1);
  assert.equal(points[0].rally.shots.length, 0);

  ref.tick(10);
  ref.onEvent(b('L', 11, 3));
  ref.onEvent(b('R', 11.4, 3));
  ref.onEvent(b('R', 11.8, 1, 260, 90)); // receiver lets it bounce twice
  assert.equal(points[1].why, 'Ball bounced twice');
  assert.equal(points[1].rally.fault.tx, 260);
  assert.equal(points[1].rally.length, 1);
});

test('rally record: doubles serve to the wrong half', () => {
  const { ref, points } = mk({ diagonal: true });
  ref.onEvent(b('L', 4, 3, 60, 30)); // right half for the player on the left
  ref.onEvent(b('R', 4.4, 3, 210, 30)); // should have gone to the far half
  assert.equal(points[0].why, 'Serve not diagonal');
  assert.equal(points[0].rally.fault.ty, 30);
  assert.equal(points[0].rally.shots.length, 0);
});

test('hits outside a rally are ignored; a point given by hand keeps the rally so far', () => {
  const { ref } = mk();
  ref.onEvent(hit('L', 3)); // before the serve
  ref.onEvent(b('L', 4, 3));
  ref.onEvent(b('R', 4.4, 3));
  assert.equal(ref.rally.hits.length, 0);
  const r = ref.takeRally(5, 'Manual');
  assert.equal(r.shots.length, 1);
  assert.equal(r.reason, 'Manual');
  assert.equal(r.loser, null);
  assert.equal(ref.rally, null);
  ref.interrupt(5);
  assert.equal(ref.takeRally(6, 'Manual'), null); // nothing in play
});

test('rally stats, turning a spot round, and replay roles', () => {
  assert.equal(rallyStats([]), null);
  assert.deepEqual(rallyStats([{ length: 3 }, { length: 9 }, { length: 1 }]), { count: 3, longest: 9, average: 13 / 3 });
  assert.deepEqual(turned({ t: 1, tx: 74, ty: 52.5, side: 'L' }), { t: 1, tx: 200, ty: 100, side: 'R' });
  const rally = { serve: { t: 1 }, shots: [{ t: 1.4, n: 1 }, { t: 2, n: 2 }], fault: { t: 2.5 } };
  assert.deepEqual(bounceRole(rally, 1), { role: 'serve' });
  assert.deepEqual(bounceRole(rally, 2), { role: 'shot', n: 2 });
  assert.deepEqual(bounceRole(rally, 2.5), { role: 'fault' });
  assert.equal(bounceRole(rally, 0.5), null);
  assert.equal(bounceRole(null, 1), null);
});

// A tracker set up on a made-up view of the table, fed ball positions directly.
function tracker() {
  const t = new BallTracker();
  t.setup({
    procW: 480, procH: 270, ballRGB: [250, 250, 244],
    corners: { nl: [60, 200], nr: [420, 200], fr: [360, 150], fl: [120, 150] },
  });
  return t;
}
const fly = (tr, pts) => {
  const events = [];
  for (const [t, x, y] of pts) tr.push(t, x, y, events);
  return events.filter((e) => e.type === 'hit');
};
const line = (t0, t1, x0, x1, y = 110, fps = 60) => {
  const out = [];
  for (let t = t0; t <= t1 + 1e-9; t += 1 / fps) out.push([t, x0 + ((x1 - x0) * (t - t0)) / (t1 - t0), y]);
  return out;
};

test('bat hits: the ball turning round along the table', () => {
  const hits = fly(tracker(), [...line(0, 0.6, 100, 400), ...line(0.6 + 1 / 60, 1.2, 395, 100), ...line(1.2 + 1 / 60, 1.5, 105, 250)]);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].side, 'R');
  assert.ok(Math.abs(hits[0].x - 400) < 1 && Math.abs(hits[0].t - 0.6) < 0.02);
  assert.equal(hits[1].side, 'L');
  assert.ok(Math.abs(hits[1].x - 100) < 1);
});

test('bat hits: found when the bat hides the ball, not for bounces or a still ball', () => {
  // Lost behind the bat for 0.2 s, then seen going the other way.
  const hidden = fly(tracker(), [...line(0, 0.5, 100, 380), ...line(0.7, 1.0, 360, 200)]);
  assert.equal(hidden.length, 1);
  assert.ok(Math.abs(hidden[0].t - 0.5) < 0.02);
  // A bounce: down to the table and up again, still moving the same way.
  const pts = line(0, 0.8, 100, 380).map(([t, x]) => [t, x, 120 + 60 * (1 - Math.abs(t - 0.4) / 0.4)]);
  assert.equal(fly(tracker(), pts).length, 0);
  // A ball held in a hand, wobbling a few pixels.
  const still = Array.from({ length: 60 }, (_, i) => [i / 60, 200 + 3 * Math.sin(i), 120]);
  assert.equal(fly(tracker(), still).length, 0);
});

const cross = (to, t) => ({ type: 'cross', to, t });

test('serve whose first bounce the camera missed: its second starts the rally', () => {
  const { ref, points } = mk();
  ref.onEvent(b('R', 3, 0.3)); // receiver dribbling: not a serve
  ref.onEvent(b('R', 3.5, -2)); // ball sent back to the server: not a serve
  assert.equal(ref.state, 'ready');
  ref.onEvent(b('R', 4.4, 3, 220, 100)); // the serve lands, travelling on
  assert.equal(ref.state, 'live');
  assert.equal(ref.shotsIn, 1);
  ref.onEvent(b('L', 5.0, -4));
  ref.tick(7.1); // the server doesn't get it back
  const { w, why, rally } = points[0];
  assert.equal(w, 'R');
  assert.equal(why, 'No return');
  assert.equal(rally.serve, null);
  assert.deepEqual(rally.shots.map((s) => [s.n, s.by, s.side]), [[1, 'L', 'R'], [2, 'R', 'L']]);
});

test('a bounce the camera missed, when the ball was seen played back over the net', () => {
  const { ref, points } = mk();
  ref.onEvent(b('L', 4, 3));
  ref.onEvent(b('R', 4.4, 3)); // the right player must return it
  ref.onEvent(hit('R', 4.7));
  ref.onEvent(cross('L', 4.9));
  // the bounce on the left, missed
  ref.onEvent(hit('L', 5.3));
  ref.onEvent(cross('R', 5.45));
  ref.onEvent(b('R', 5.6, 4)); // not a second bounce: the left player played it
  assert.equal(points.length, 0);
  assert.equal(ref.shotsIn, 3);
  const missed = ref.rally.shots[1];
  assert.deepEqual([missed.by, missed.side, missed.unseen, missed.tx], ['R', 'L', true, null]);
  ref.tick(7.7);
  assert.deepEqual([points[0].w, points[0].why], ['L', 'No return']);
  assert.equal(points[0].rally.length, 3);
});

test('no bounce is made up without the ball coming back over the net', () => {
  let { ref, points } = mk();
  ref.onEvent(b('L', 4, 3));
  ref.onEvent(b('R', 4.4, 3));
  ref.onEvent(cross('L', 4.6)); // the picture jumped to something on the left
  ref.onEvent(hit('L', 4.7));
  ref.onEvent(b('R', 4.8, 1)); // second bounce on the right
  assert.deepEqual([points[0].w, points[0].why], ['L', 'Ball bounced twice']);

  ({ ref, points } = mk());
  ref.onEvent(b('L', 4, 3));
  ref.onEvent(b('R', 4.4, 3));
  ref.onEvent(hit('L', 4.6)); // a turn on the left, too soon to be a return
  ref.onEvent(cross('R', 4.8));
  ref.onEvent(b('R', 5.1, 1));
  assert.deepEqual([points[0].w, points[0].why], ['L', 'Ball bounced twice']);

  ({ ref, points } = mk());
  ref.onEvent(b('L', 4, 3));
  ref.onEvent(b('R', 4.4, 3));
  ref.onEvent(hit('L', 5.2, 10)); // a turn right at the net: off the net cord
  ref.onEvent(cross('R', 5.4));
  ref.onEvent(b('R', 5.6, 1));
  assert.deepEqual([points[0].w, points[0].why], ['L', 'Ball bounced twice']);
});

test('a missed bounce is still counted when the camera missed the crossing or the hit too', () => {
  // Seen turning round on the left and coming back, not crossing over.
  let { ref, points } = mk();
  ref.onEvent(b('L', 4, 3));
  ref.onEvent(b('R', 4.4, 3));
  ref.onEvent(hit('L', 5.3, 120));
  ref.onEvent(cross('R', 5.45));
  ref.onEvent(b('R', 5.6, 4));
  assert.equal(points.length, 0);
  assert.equal(ref.shotsIn, 3);
  // Seen crossing over and back, the hit missed.
  ({ ref, points } = mk());
  ref.onEvent(b('L', 4, 3));
  ref.onEvent(b('R', 4.4, 3));
  ref.onEvent(cross('L', 4.9));
  ref.onEvent(cross('R', 5.45));
  ref.onEvent(b('R', 5.6, 4));
  assert.equal(points.length, 0);
  // Seen crossing over and turning round, then landing here (crossing back missed).
  ({ ref, points } = mk());
  ref.onEvent(b('L', 4, 3));
  ref.onEvent(b('R', 4.4, 3));
  ref.onEvent(cross('L', 4.9));
  ref.onEvent(hit('L', 5.3, 120));
  ref.onEvent(b('R', 5.6, 4));
  assert.equal(points.length, 0);
  // Again later in the rally: each missed bounce between two seen ones.
  ref.onEvent(cross('L', 5.9));
  ref.onEvent(hit('L', 6.4, 120));
  ref.onEvent(cross('R', 6.6));
  ref.onEvent(b('R', 6.8, 4));
  assert.equal(points.length, 0);
  assert.equal(ref.rally.shots.filter((s) => s.unseen).length, 2);
});

test('a missed last bounce, then the ball played back long, loses for the one who hit it', () => {
  const { ref, points } = mk();
  ref.onEvent(b('L', 4, 3));
  ref.onEvent(b('R', 4.4, 3));
  ref.onEvent(hit('R', 4.7));
  ref.onEvent(cross('L', 4.9));
  ref.onEvent(hit('L', 5.3)); // after a bounce the camera missed
  ref.onEvent(cross('R', 5.45)); // ...and over the far end, no bounce
  ref.tick(6.5);
  assert.equal(points.length, 0); // the left player's return is still in the air
  ref.tick(7.2);
  assert.deepEqual([points[0].w, points[0].why], ['R', 'No return']);
});
