// Turns ball events from the camera into points.
//
// Sides are 'L' and 'R' as the camera sees the table. The camera only has to
// report where the ball bounces on the table (and which way it was moving);
// the rules follow from that:
//
//   * A serve bounces on the server's side moving toward the net, then on
//     the receiver's side.
//   * After a good bounce on side S, the player on S must get the ball to
//     land on the other side. If it bounces on S again (double bounce, or
//     they hit it into their own side / the net), or no good bounce comes in
//     time (missed it, hit it long or wide, net), S loses the point.
//
// Before the serve, bounces that are not a serve (dribbling the ball, the
// ball being sent back to the server) are ignored.
//
// The camera misses a bounce now and then (the ball a blur, or behind a bat
// or an arm). Two things keep a missed bounce from deciding the point:
//
//   * If the serve's first bounce was missed, its second (on the receiver's
//     side, still travelling away from the server) starts the rally.
//   * If, since the last good bounce, the ball was seen going over to the
//     other side (crossing the net, or turning round there: a bat hit) and
//     coming back over the net, the other player played it: it must have
//     bounced there first.
//
// Each rally is also written down for the shot map: the serve's first
// bounce, where every good shot landed, the bounce that lost the point (if
// there was one) and the bat hits the camera saw.

import { rallyLength } from './rally.js';

const opp = (s) => (s === 'L' ? 'R' : 'L');
const spot = (ev) => ({ t: ev.t, tx: ev.tx, ty: ev.ty, side: ev.side });
const HALF_W = 152.5 / 2;
const CENTER_TOL = 4; // cm: the centre line belongs to both halves, plus slack
const NET_GAP = 25; // cm: a bat hit is at least this far from the net

export class Referee {
  constructor(opts = {}) {
    this.rallyTimeout = opts.rallyTimeout ?? 2.2; // s with no good bounce
    this.cooldown = opts.cooldown ?? 2.5; // s after a point before arming
    this.serveMinSpeed = opts.serveMinSpeed ?? 0.6; // m/s toward the net
    this.lateServeMinSpeed = opts.lateServeMinSpeed ?? 1; // m/s on away from the server
    this.diagonal = opts.diagonal ?? false; // doubles: right half to right half
    this.onPoint = opts.onPoint || (() => {});
    this.onChange = opts.onChange || (() => {});
    this.serverSide = 'L';
    this.state = 'paused';
    this.until = 0;
    this.responsible = null;
    this.serving = false;
    this.lastGood = 0;
    this.liveSince = 0; // the serve's first bounce, for the replay
    this.bounces = 0;
    this.rally = null; // the rally being played, from the serve
    this.seen = []; // hits and net crossings since the last good bounce
    this.guessed = false; // whether the last good bounce was one the camera missed
  }

  // Shots that have landed in so far this rally (the serve counts).
  get shotsIn() {
    return this.state === 'live' && this.rally ? this.rally.shots.length : 0;
  }

  // Close the rally being played (for a point given by hand) and return it.
  takeRally(t, reason) {
    const r = this.rally;
    this.rally = null;
    return r && this.state === 'live' ? finish(r, t, null, reason) : null;
  }

  setServer(side) {
    this.serverSide = side;
  }

  start(t) {
    this.cooldownUntil(t, 0.6);
  }

  pause() {
    this.set('paused');
  }

  cooldownUntil(t, secs = this.cooldown) {
    this.until = t + secs;
    this.responsible = null;
    this.serving = false;
    this.rally = null;
    this.seen = [];
    this.set('cooldown');
  }

  // A point decided by hand (or a let): stop the rally and re-arm.
  interrupt(t) {
    if (this.state !== 'paused') this.cooldownUntil(t);
  }

  set(state) {
    if (this.state === state) return;
    this.state = state;
    this.onChange(state);
  }

  tick(t) {
    if (this.state === 'cooldown' && t >= this.until) this.set('ready');
    if (this.state === 'live' && t - this.lastGood > this.rallyTimeout) {
      // Played back after a bounce the camera missed: wait for the next.
      if (this.inferBounce(t)) return;
      const s = this.responsible;
      const why = this.serving ? 'Serve fault' : 'No return';
      this.lose(s, why, t);
    }
  }

  lose(side, reason, t) {
    const winner = opp(side);
    const rally = this.rally ? finish(this.rally, t, side, reason) : null;
    this.cooldownUntil(t);
    this.onPoint(winner, reason, rally);
  }

  // ev: { type: 'bounce', side, tx, ty, vx, inTable, t }
  //   vx: m/s along the table, + toward the right end.
  // or: { type: 'hit', side, t } when the camera saw a bat hit,
  // or: { type: 'cross', to, t } when it saw the ball cross the net.
  onEvent(ev) {
    if (ev.type === 'hit' || ev.type === 'cross') {
      if (this.state !== 'live' || !this.rally) return;
      if (ev.type === 'hit') this.rally.hits.push({ t: ev.t, side: ev.side });
      // A turn right at the net is the ball off the net cord, not a player.
      if (ev.type === 'cross' || !(ev.net < NET_GAP)) this.seen.push(ev);
      return;
    }
    if (ev.type !== 'bounce' || !ev.inTable) return;
    const t = ev.t;
    if (this.state === 'ready') {
      // Speed in the serve's direction, from the server toward the receiver.
      const away = this.serverSide === 'L' ? ev.vx : -ev.vx;
      if (ev.side === this.serverSide) {
        if (away < this.serveMinSpeed) return;
        // Serve has started.
        this.liveSince = t;
        this.begin(t, ev.side, spot(ev));
        this.serving = true;
        if (this.diagonal && !this.inRightHalf(ev.side, ev.ty)) {
          this.rally.fault = this.rally.serve;
          this.lose(ev.side, 'Serve not from right half', t);
        }
        return;
      }
      // The serve's second bounce, its first missed.
      if (away < this.lateServeMinSpeed) return;
      this.liveSince = t - 0.5; // about when it was served
      this.begin(t, this.serverSide, null);
      this.serving = true;
    }
    if (this.state !== 'live') return;

    // A bounce on the side that should have played the ball: unless it was
    // played back after a bounce the camera missed, that side loses.
    if (ev.side === this.responsible) this.inferBounce(t, true);
    if (ev.side === this.responsible) {
      const why = this.serving ? 'Serve fault' : 'Ball bounced twice';
      this.rally.fault = spot(ev);
      this.lose(ev.side, why, t);
      return;
    }
    // Good bounce on the other side.
    if (this.serving && this.diagonal && !this.inRightHalf(ev.side, ev.ty)) {
      this.rally.fault = spot(ev);
      this.lose(this.responsible, 'Serve not diagonal', t);
      return;
    }
    this.good(spot(ev));
  }

  begin(t, server, serve) {
    this.set('live');
    this.responsible = server;
    this.lastGood = t;
    this.bounces = serve ? 1 : 0;
    this.seen = [];
    this.guessed = false;
    this.rally = { server, since: t, serve, shots: [], hits: [], fault: null };
  }

  // A good shot landed at `at` on the other side.
  good(at) {
    this.rally.shots.push({ ...at, by: this.responsible, n: this.rally.shots.length + 1 });
    this.guessed = !!at.unseen;
    this.serving = false;
    this.responsible = at.side;
    this.lastGood = at.t;
    this.bounces += 1;
    this.seen = this.seen.filter((e) => e.t > at.t);
  }

  // Since the last good bounce (up to time t), did the ball go over to the
  // other side and come back over the net? Then the other player played
  // it, so it bounced there first: count that bounce, with no spot (the
  // camera didn't see where). The ball counts as over there if it was seen
  // crossing the net or turning round there (a bat hit); back if it was
  // seen crossing back, or (with a bounce on this side: onBounce) if it was
  // seen both crossing and turning round there. Returns whether it did.
  // Never twice in a row: two bounces missed back to back is more likely
  // the camera following something else.
  inferBounce(t, onBounce = false) {
    if (this.guessed) return false;
    const S = this.responsible;
    const o = opp(S);
    const seen = this.seen.filter((e) => e.t <= t).sort((a, b) => a.t - b.t);
    let over = null, turn = null, back = null;
    // (Not sooner than the ball could get there: this side has to play it
    // first, and the other side to wait for the bounce.)
    for (const e of seen) {
      if (e.type === 'cross' && e.to === o) { if (e.t - this.lastGood >= 0.15) over ??= e; }
      else if (e.type === 'hit' && e.side === o) { if (e.t - this.lastGood >= 0.4) turn ??= e; }
      else if (e.type === 'cross' && e.to === S && (over || turn)) {
        // Long enough over there to bounce and be played back.
        if ((turn && e.t - turn.t >= 0.1) || (over && e.t - over.t >= 0.35)) { back = e; break; }
      }
    }
    // Or, coming down on this side now: over there, played, and back in
    // the time that takes.
    const returned = onBounce && over && turn && turn.t > over.t && t - over.t >= 0.45 && t - turn.t >= 0.25;
    if (!back && !returned) return false;
    const bt = turn ? Math.max(over?.t ?? -Infinity, turn.t - 0.15) : Math.min(over.t + 0.2, back.t - 0.1);
    this.good({ t: bt, tx: null, ty: null, side: o, unseen: true });
    const after = turn?.t ?? over.t;
    this.seen = this.seen.filter((x) => x.t > after);
    return true;
  }

  // Right half of the court from the point of view of the player on `side`.
  // ty runs from the camera's edge (0) to the far edge (152.5).
  inRightHalf(side, ty) {
    return side === 'L' ? ty <= HALF_W + CENTER_TOL : ty >= HALF_W - CENTER_TOL;
  }
}

function finish(r, t, loser, reason) {
  r.end = t;
  r.loser = loser;
  r.reason = reason;
  r.length = rallyLength(r);
  return r;
}
