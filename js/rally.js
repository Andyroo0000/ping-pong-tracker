// Rally records, written by the referee, read by the shot map, the replay
// and the end-of-game slate.
//
// A rally: {
//   server: 'L' | 'R', since, end: seconds,
//   serve: spot,              the serve's first bounce, on the server's side
//   shots: [spot + {n, by}],  where each good shot landed; n counts from 1 (the serve)
//   fault: spot | null,       the bounce that lost the point, if there was one
//   hits: [{t, side}],        bat hits the camera saw
//   loser, reason, length,
// }
// spot = { t, tx, ty, side }: table cm, tx from the left end as the camera
// sees it, ty from the near (camera) edge.

import { TABLE } from './geometry.js';

// Shots played: every shot that landed, plus the last one if the player
// reached the ball but it didn't land (into the net, long or wide). A bat
// hit on their side soon after the ball landed there means they reached it.
export function rallyLength(r) {
  if (!r.shots.length) return 1; // only the serve was played
  const last = r.shots[r.shots.length - 1];
  const tried = r.hits.some((h) => h.side === last.side && h.t > last.t + 0.03 && h.t < last.t + 1.6);
  return r.shots.length + (tried ? 1 : 0);
}

export const rallyText = (n) => `${n}-shot rally`;

// Longest and average rally, over the rallies the camera followed.
export function rallyStats(rallies) {
  const lens = rallies.map((r) => r.length).filter((n) => n > 0);
  if (!lens.length) return null;
  return {
    count: lens.length,
    longest: Math.max(...lens),
    average: lens.reduce((s, n) => s + n, 0) / lens.length,
  };
}

// The same rally seen from the other side of the table: for maps where one
// team keeps the same end across games.
export function turned(spot) {
  return spot && { ...spot, tx: TABLE.L - spot.tx, ty: TABLE.W - spot.ty, side: spot.side === 'L' ? 'R' : 'L' };
}

// What each bounce in a replay was, from the rally record: 'serve', 'shot'
// (with n), 'fault', or null for bounces the referee didn't count.
export function bounceRole(rally, t) {
  if (!rally) return null;
  const at = (s) => s && Math.abs(s.t - t) < 1e-4;
  if (at(rally.fault)) return { role: 'fault' };
  if (at(rally.serve)) return { role: 'serve' };
  const shot = rally.shots.find(at);
  return shot ? { role: 'shot', n: shot.n } : null;
}
