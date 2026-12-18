import test from 'node:test';
import assert from 'node:assert/strict';
import { ReplayBuffer, replayWindow, frameIndexAt, pathUpTo } from '../js/replay.js';
import { Referee } from '../js/referee.js';

const blob = (size = 1000) => ({ size, type: 'image/jpeg' });
const fill = (b, from, to, fps = 60, size = 1000) => {
  for (let i = Math.round(from * fps); i <= Math.round(to * fps); i++) b.add({ t: i / fps, blob: blob(size), w: 640, h: 360 });
};

test('buffer keeps only the last few seconds', () => {
  const b = new ReplayBuffer({ keep: 2 });
  fill(b, 0, 5);
  assert.ok(b.frames[0].t >= 3 - 1e-9);
  assert.equal(b.frames.at(-1).t, 5);
  assert.equal(b.bytes, b.frames.length * 1000);
});

test('buffer drops the oldest frames when it hits its memory cap', () => {
  const b = new ReplayBuffer({ keep: 10, maxBytes: 50_000 });
  fill(b, 0, 99 / 60);
  assert.equal(b.frames.length, 50);
  assert.equal(b.frames.at(-1).t, 99 / 60);
  assert.ok(b.bytes <= 50_000);
});

test('frames that arrive out of order are put back in order', () => {
  const b = new ReplayBuffer();
  for (const t of [0, 0.1, 0.3, 0.2, 0.4]) b.add({ t, blob: blob() });
  assert.deepEqual(b.frames.map((f) => f.t), [0, 0.1, 0.2, 0.3, 0.4]);
});

test('ball positions and bounces are kept as fractions of the frame', () => {
  const b = new ReplayBuffer();
  b.note(1, { x: 240, y: 135 }, [{ type: 'bounce', t: 0.98, x: 120, y: 216, inTable: true, side: 'L' }], 480, 270);
  b.note(1.02, null, [], 480, 270);
  b.note(1.04, undefined, undefined, 480, 270);
  assert.deepEqual(b.track[0], { t: 1, x: 0.5, y: 0.5 });
  assert.equal(b.track[1].x, null);
  assert.equal(b.track.length, 3);
  assert.deepEqual(b.events[0], { t: 0.98, type: 'bounce', x: 0.25, y: 0.8, inTable: true, side: 'L' });
  assert.equal(b.lastSeen(), 1);
  assert.equal(b.lastSeen(0.5), null);
});

test('a clip holds its frames, path and bounces after the buffer moves on', () => {
  const b = new ReplayBuffer({ keep: 3 });
  fill(b, 0, 2);
  for (let i = 0; i <= 120; i++) b.note(i / 60, i % 10 ? { x: 100, y: 100 } : null, [], 480, 270);
  b.note(1.5, null, [{ type: 'bounce', t: 1.5, x: 10, y: 10, inTable: false }], 480, 270);
  const c = b.clip(1, 1.75); // 0.75 s at 60 fps, both ends included
  assert.equal(c.frames.length, 46);
  assert.equal(c.t0, 1);
  assert.equal(c.t1, 1.75);
  assert.ok(Math.abs(c.fps - 60) < 1e-6);
  assert.equal(c.bytes, 46_000);
  assert.equal(c.events.length, 1);
  fill(b, 2, 9); // the buffer rolls on; the clip keeps its frames
  assert.ok(b.frames[0].t > 5);
  assert.equal(c.frames.length, 46);
});

test('frameIndexAt finds the frame on screen at a time', () => {
  const frames = [0, 0.1, 0.2, 0.3].map((t) => ({ t }));
  assert.equal(frameIndexAt(frames, -1), 0);
  assert.equal(frameIndexAt(frames, 0.1), 1);
  assert.equal(frameIndexAt(frames, 0.15), 1);
  assert.equal(frameIndexAt(frames, 0.29), 2);
  assert.equal(frameIndexAt(frames, 5), 3);
  assert.equal(frameIndexAt([], 1), -1);
});

test('the drawn path breaks where the ball was lost', () => {
  const s = (t, x) => ({ t, x, y: 0.5 });
  const track = [s(0, 0.1), s(0.02, 0.2), s(0.04, null), s(0.06, 0.3), s(0.08, 0.4), s(0.5, 0.5), s(0.52, 0.6)];
  const pieces = pathUpTo(track, 0.51);
  assert.equal(pieces.length, 3);
  assert.deepEqual(pieces.map((p) => p.length), [2, 2, 1]);
  assert.equal(pathUpTo(track, 0.03).length, 1);
});

test('replay of a point called on a bounce runs from just before the serve to just after', () => {
  const w = replayWindow({ awardT: 13, auto: true, liveSince: 10, lastGood: 12.4, lastSeen: 13, have: [4, 13.6] });
  assert.ok(Math.abs(w.t0 - 8.8) < 1e-9);
  assert.ok(Math.abs(w.t1 - 13.6) < 1e-9);
  assert.equal(w.truncated, false);
});

test('replay of a time-out ends soon after the ball was last seen, not at the call', () => {
  const w = replayWindow({ awardT: 14.2, auto: true, liveSince: 10, lastGood: 12, timedOut: true, lastSeen: 12.9, have: [5, 14.8] });
  assert.ok(Math.abs(w.t1 - 13.9) < 1e-9);
  assert.ok(Math.abs(w.t0 - 8.8) < 1e-9);
});

test('replay of a point added by hand shows the play just before the tap', () => {
  const seen = replayWindow({ awardT: 20, auto: false, lastSeen: 17, have: [10, 20] });
  assert.deepEqual(seen, { t0: 13, t1: 18, truncated: false });
  const unseen = replayWindow({ awardT: 20, auto: false, lastSeen: null, have: [10, 20] });
  assert.deepEqual(unseen, { t0: 15, t1: 20, truncated: false });
});

test('a long rally that still has its serve is not flagged as cut short', () => {
  const w = replayWindow({ awardT: 12.25, auto: true, liveSince: 3.23, lastGood: 10.5, timedOut: true, lastSeen: 11.03, have: [2.85, 12.85] });
  assert.ok(Math.abs(w.t1 - 12.03) < 1e-9);
  assert.equal(w.t0, 2.85); // part of the lead-in before the serve is gone
  assert.equal(w.truncated, false);
});

test('a rally longer than the buffer is cut to its end and says so', () => {
  const w = replayWindow({ awardT: 30, auto: true, liveSince: 12, lastGood: 29.5, lastSeen: 30, have: [20.6, 30.6] });
  assert.equal(w.truncated, true);
  assert.ok(Math.abs(w.t1 - 30.6) < 1e-9);
  assert.ok(Math.abs(w.t0 - 20.6) < 1e-9);
});

test('referee remembers when the rally went live', () => {
  const r = new Referee({ rallyTimeout: 2 });
  r.setServer('L');
  r.start(0);
  r.tick(1);
  r.onEvent({ type: 'bounce', side: 'L', vx: 2, inTable: true, t: 3.25, ty: 40 });
  assert.equal(r.state, 'live');
  assert.equal(r.liveSince, 3.25);
});
