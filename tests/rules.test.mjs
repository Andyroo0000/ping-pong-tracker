import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newMatch, awardPoint, currentServer, moment, serveTurn } from '../js/match.js';
import { Referee } from '../js/referee.js';

const play = (m, seq) => {
  let events = [];
  for (const t of seq) ({ match: m, events } = awardPoint(m, t));
  return { m, events };
};

test('serve alternates every 2 points, then every point from 10-10', () => {
  let m = newMatch({ firstServer: 'A' });
  const servers = [];
  for (let i = 0; i < 6; i++) {
    servers.push(currentServer(m).team);
    m = awardPoint(m, i % 2 ? 'A' : 'B').match;
  }
  assert.deepEqual(servers, ['A', 'A', 'B', 'B', 'A', 'A']);
  m = newMatch({ firstServer: 'A' });
  ({ m } = play(m, Array(10).fill('A').concat(Array(10).fill('B'))));
  assert.equal(currentServer(m).team, 'A'); // 20 points -> 10th serve turn
  m = awardPoint(m, 'A').match;
  assert.equal(currentServer(m).team, 'B');
  m = awardPoint(m, 'B').match;
  assert.equal(currentServer(m).team, 'A');
});

test('game needs 11 and a 2-point lead; ends switch; receiver serves next game', () => {
  let m = newMatch({ firstServer: 'A', leftTeam: 'A', bestOf: 3 });
  let r = play(m, Array(10).fill('A').concat(Array(10).fill('B'), ['A']));
  assert.equal(r.m.games.length, 0);
  r = play(r.m, ['A']);
  assert.equal(r.m.games.length, 1);
  assert.equal(r.m.leftTeam, 'B');
  assert.equal(currentServer(r.m).team, 'B');
  assert.ok(r.events.some((e) => e.type === 'switch'));
});

test('deciding game switches ends at 5 and match ends', () => {
  let m = newMatch({ firstServer: 'A', leftTeam: 'A', bestOf: 3 });
  ({ m } = play(m, Array(11).fill('A')));
  ({ m } = play(m, Array(11).fill('B')));
  const left = m.leftTeam;
  let r = play(m, ['A', 'A', 'A', 'A']);
  assert.equal(r.m.leftTeam, left);
  r = play(r.m, ['A']);
  assert.notEqual(r.m.leftTeam, left);
  r = play(r.m, ['B', 'B', 'B', 'B', 'B']); // B reaching 5 must not switch again
  assert.notEqual(r.m.leftTeam, left);
  r = play(r.m, Array(6).fill('A'));
  assert.ok(r.m.over);
  assert.equal(r.m.winner, 'A');
});

test('doubles rotation and next-game order', () => {
  let m = newMatch({ mode: 'doubles', firstServer: 'A', bestOf: 3 });
  const pairs = [];
  for (let i = 0; i < 10; i++) {
    const s = currentServer(m);
    if (i % 2 === 0) pairs.push(s.player + '>' + s.receiver);
    m = awardPoint(m, 'A').match;
  }
  assert.deepEqual(pairs, ['A1>B1', 'B1>A2', 'A2>B2', 'B2>A1', 'A1>B1']);
  ({ m } = play(m, ['A']));
  const s = currentServer(m);
  assert.equal(s.player + '>' + s.receiver, 'B1>A1');
});

test('doubles receiving order changes at 5 in the deciding game', () => {
  let m = newMatch({ mode: 'doubles', firstServer: 'A', bestOf: 1 });
  ({ m } = play(m, ['A', 'A', 'A', 'A']));
  assert.equal(currentServer(m).receiver, 'B2'); // 4 points: A2 serves to B2
  const before = currentServer(m);
  m = awardPoint(m, 'A').match; // 5-0
  const after = currentServer(m);
  assert.equal(before.player, 'A2');
  assert.equal(after.player, 'A2');
  assert.equal(after.receiver, 'B1'); // was B2, receiving pair swapped
});

const mk = () => {
  const points = [];
  const ref = new Referee({ onPoint: (w, why) => points.push([w, why]), rallyTimeout: 2 });
  ref.setServer('L');
  ref.start(0);
  ref.tick(1);
  return { ref, points };
};
const b = (side, t, vx, ty = 70) => ({ type: 'bounce', side, t, vx, ty, inTable: true });

test('referee: normal rally, then receiver fails to return', () => {
  const { ref, points } = mk();
  ref.onEvent(b('L', 2, 0.1)); // dribble, ignored
  ref.onEvent(b('L', 3, -3)); // moving away from net, ignored
  assert.equal(ref.state, 'ready');
  ref.onEvent(b('L', 4, 3)); // serve
  ref.onEvent(b('R', 4.4, 3));
  ref.onEvent(b('L', 5.0, -4));
  ref.onEvent(b('R', 5.6, 4));
  ref.tick(7.0);
  assert.equal(points.length, 0);
  ref.tick(7.7);
  assert.deepEqual(points, [['L', 'No return']]);
  assert.equal(ref.state, 'cooldown');
});

test('referee: double bounce and serve into net', () => {
  let { ref, points } = mk();
  ref.onEvent(b('L', 4, 3));
  ref.onEvent(b('R', 4.4, 3));
  ref.onEvent(b('R', 4.8, 3));
  assert.deepEqual(points, [['L', 'Ball bounced twice']]);
  ({ ref, points } = mk());
  ref.onEvent(b('L', 4, 3));
  ref.tick(6.5);
  assert.deepEqual(points, [['R', 'Serve fault']]);
});

test('referee: doubles serve must be diagonal', () => {
  const { ref, points } = mk();
  ref.diagonal = true;
  ref.onEvent(b('L', 4, 3, 40)); // L's right half is the near half
  ref.onEvent(b('R', 4.4, 3, 40)); // R's right half is the far half
  assert.deepEqual(points, [['R', 'Serve not diagonal']]);
});

test('moments: game point, match point, deuce', () => {
  let m = newMatch({ bestOf: 3 });
  ({ m } = play(m, Array(10).fill('A').concat(Array(8).fill('B'))));
  assert.deepEqual(moment(m), { gamePoint: 'A', matchPoint: false, deuce: false });
  ({ m } = play(m, ['B', 'B']));
  assert.deepEqual(moment(m), { gamePoint: null, matchPoint: false, deuce: true });
  ({ m } = play(m, ['A', 'A'])); // A wins game 1
  ({ m } = play(m, Array(10).fill('A')));
  assert.deepEqual(moment(m), { gamePoint: 'A', matchPoint: true, deuce: false });
  m = newMatch({ bestOf: 3 });
  ({ m } = play(m, Array(9).fill('A')));
  assert.equal(moment(m).gamePoint, null);
});

test('serve turn counts 1 of 2, 2 of 2, then 1 of 1 from 10-10', () => {
  let m = newMatch({});
  assert.deepEqual(serveTurn(m), { n: 1, of: 2 });
  m = awardPoint(m, 'A').match;
  assert.deepEqual(serveTurn(m), { n: 2, of: 2 });
  ({ m } = play(m, Array(9).fill('A').concat(Array(10).fill('B'))));
  assert.deepEqual(serveTurn(m), { n: 1, of: 1 });
  m = newMatch({ target: 21 });
  ({ m } = play(m, ['A', 'A', 'A']));
  assert.deepEqual(serveTurn(m), { n: 4, of: 5 });
});

test('rally mode: points go on with no games, serve every 2 points', () => {
  let m = newMatch({ endless: true, bestOf: 5, target: 21 });
  const events = [];
  for (let i = 0; i < 30; i++) {
    const res = awardPoint(m, i % 3 === 0 ? 'B' : 'A');
    m = res.match;
    events.push(...res.events);
  }
  assert.deepEqual(m.score, { A: 20, B: 10 });
  assert.deepEqual(m.games, []);
  assert.equal(m.over, false);
  assert.deepEqual(events, []);
  // Past 11 and past 10-10 alike, the serve still changes every 2 points.
  assert.equal(currentServer(m).team, 'B'); // 30 points in: the 16th turn, A had the first
  assert.deepEqual(serveTurn(m), { n: 1, of: 2 });
  m = awardPoint(m, 'B').match;
  assert.deepEqual(serveTurn(m), { n: 2, of: 2 });
  assert.deepEqual(moment(m), { gamePoint: null, matchPoint: false, deuce: false });
});

test('rally mode keeps only the latest 100 points in the log', () => {
  let m = newMatch({ endless: true });
  for (let i = 0; i < 250; i++) m = awardPoint(m, 'A').match;
  assert.equal(m.score.A, 250);
  assert.equal(m.log.length, 100);
  assert.equal(m.log[m.log.length - 1].score.A, 250);
});
