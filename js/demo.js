// Demo mode: a simulated table filmed from the side, with a computer rally.
// Its video goes through exactly the same camera pipeline as a real camera,
// so you can see how detection and scoring behave without a table. The
// simulation also knows who really won each point, to compare with the app.

const G = 9.81;
const R = 0.02; // ball radius (m)
const MASS = 0.0027;
const K_AIR = (1.2 * Math.PI * R * R) / (2 * MASS); // air force per (coefficient x speed²), per metre
const STEP = 1 / 240; // physics step (s)
const TL = 2.74, TW = 1.525, NET_H = 0.1525;
const WALL_Y = TW + 2.5; // the wall behind the table (m)
const rand = (a, b) => a + Math.random() * (b - a);
const opp = (s) => (s === 'L' ? 'R' : 'L');
// The tests also run the simulation in workers, where there is no document.
const makeCanvas = (w, h) => {
  if (typeof document === 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};
// People for the tests' harder scenes: a white shirt (hard with a white
// ball) and skin (close to an orange ball's colour).
const PEOPLE = {
  L: { shirt: '#eeeee8', skin: '#c68b62', legs: '#22252d', hair: '#1c1510' },
  R: { shirt: '#24324f', skin: '#7b4d31', legs: '#2b2b2b', hair: '#0e0c0b' },
};
const pick = (list) => {
  let r = Math.random() * list.reduce((s, x) => s + x.p, 0);
  for (const x of list) if ((r -= x.p) < 0) return x;
  return list[list.length - 1];
};

// Shots and serves the computer players use, with their spin in revolutions
// per second (top < 0 is backspin; side is sidespin), how long the ball is
// in the air and how far from the end line it lands.
const SHOTS = [
  { kind: 'loop', p: 0.26, top: [45, 110], T: [0.36, 0.52], land: [0.25, 0.9] },
  { kind: 'drive', p: 0.22, top: [18, 45], T: [0.42, 0.6], land: [0.3, 1.0] },
  { kind: 'push', p: 0.22, top: [-42, -14], T: [0.55, 0.8], land: [0.7, 1.12] },
  { kind: 'block', p: 0.18, top: [-4, 12], T: [0.42, 0.62], land: [0.35, 1.1] },
  { kind: 'lob', p: 0.12, top: [25, 60], T: [0.95, 1.15], land: [0.2, 0.8] },
];
const SERVES = [
  { kind: 'backspin serve', p: 0.35, top: [-48, -18], side: [0, 10] },
  { kind: 'topspin serve', p: 0.2, top: [15, 40], side: [0, 10] },
  { kind: 'sidespin serve', p: 0.25, top: [-15, 15], side: [20, 45] },
  { kind: 'float serve', p: 0.2, top: [-6, 6], side: [0, 5] },
];
const spinOf = (type) => ({
  top: rand(...type.top),
  side: (type.side ? rand(...type.side) : rand(0, 12)) * (Math.random() < 0.5 ? -1 : 1),
});
// Spin as a vector (rad/s) for a ball travelling along d (horizontal, unit).
const spinVector = (d, { top, side }) => [-d[1] * top * 2 * Math.PI, d[0] * top * 2 * Math.PI, side * 2 * Math.PI];

// The simulation's own ball physics: gravity, air drag and lift from spin.
// Each shot gets slightly different air (cd: drag, cl: how strongly spin
// bends the path) and each rally a slightly different table, the way real
// balls, rooms and tables differ, so the app's spin estimate isn't marked
// against its own model.
function airAccel(v, w, air) {
  const sp = Math.hypot(v[0], v[1], v[2]) || 1e-9;
  const kd = K_AIR * air.cd * sp;
  const a = [-kd * v[0], -kd * v[1], -G - kd * v[2]];
  const along = (w[0] * v[0] + w[1] * v[1] + w[2] * v[2]) / sp;
  const wp = [w[0] - (along * v[0]) / sp, w[1] - (along * v[1]) / sp, w[2] - (along * v[2]) / sp];
  const wl = Math.hypot(wp[0], wp[1], wp[2]);
  if (wl > 1e-6) {
    const S = (R * wl) / sp;
    const k = (K_AIR * air.cl * (S / (1 + 2 * S)) * sp) / wl;
    const c = cross(wp, v);
    for (let i = 0; i < 3; i++) a[i] += k * c[i];
  }
  return a;
}

function flyStep(b, h, air) {
  const a1 = airAccel(b.v, b.w, air);
  const vm = b.v.map((x, i) => x + 0.5 * h * a1[i]);
  const a2 = airAccel(vm, b.w, air);
  for (let i = 0; i < 3; i++) {
    b.p[i] += h * vm[i];
    b.v[i] += h * a2[i];
    b.w[i] *= 1 - h / 6; // spin fades slowly in the air
  }
}

// A bounce on the table: friction at the contact either stops the ball's
// underside slipping or acts for the whole contact.
function tableBounce(b, table) {
  const { e, mu } = table;
  const jn = (1 + e) * Math.abs(b.v[2]);
  const s = [b.v[0] - R * b.w[1], b.v[1] + R * b.w[0]];
  const sl = Math.hypot(s[0], s[1]);
  let jt = [0, 0];
  if (sl > 1e-9) jt = 0.4 * sl <= mu * jn ? [0.4 * s[0], 0.4 * s[1]] : [(mu * jn * s[0]) / sl, (mu * jn * s[1]) / sl];
  b.v[0] -= jt[0];
  b.v[1] -= jt[1];
  b.v[2] = -e * b.v[2];
  b.w[0] -= (1.5 / R) * jt[1];
  b.w[1] += (1.5 / R) * jt[0];
}

const hitsNet = (prev, p) => (prev[0] - TL / 2) * (p[0] - TL / 2) < 0 && p[2] < NET_H + R && p[2] > -0.02 && p[1] > -0.15 && p[1] < TW + 0.15;
const overTable = (p) => p[0] >= 0 && p[0] <= TL && p[1] >= 0 && p[1] <= TW;
const onTable = (b, m) => b.x > m && b.x < TL - m && b.y > m && b.y < TW - m;

export const THEMES = [
  { name: 'Blue table, white ball', table: '#1d4f8f', ball: [250, 250, 244] },
  { name: 'Green table, orange ball', table: '#1f6a3c', ball: [255, 128, 24] },
  { name: 'Grey table, white ball', table: '#3b3f46', ball: [248, 248, 242] },
];

export class DemoTable {
  // look (for the tests; the demo itself leaves it out):
  //   exposure: seconds the shutter is open, smearing a fast ball into a
  //     faint streak the way a real camera does (1/60 is typical indoors);
  //   players: draw people at the ends (true, or { L, R } colours);
  //   glare: shine from ceiling lights on the table top;
  //   camera: { back, height, side, f } to move the camera.
  constructor({ getServerSide, isReady, isHeld, mayServe, onPoint, theme, look = {} }) {
    this.getServerSide = getServerSide;
    this.isReady = isReady || (() => true);
    this.isHeld = isHeld || (() => false); // players stop while a replay is watched
    this.mayServe = mayServe || (() => true); // false: finish the rally, then wait
    this.onPoint = onPoint || (() => {});
    this.theme = theme ?? THEMES[Math.floor(Math.random() * THEMES.length)];
    this.look = look;
    this.canvas = makeCanvas(1280, 720);
    this.ctx = this.canvas.getContext('2d');
    const cam = look.camera || {};
    this.f = cam.f ?? 950;
    const C = [TL / 2 + (cam.side ?? 0), -(cam.back ?? 2.3), cam.height ?? 0.95];
    const T = [TL / 2, 0.7, -0.05];
    const fw = norm(sub(T, C));
    const rt = norm(cross(fw, [0, 0, 1]));
    this.cam = { C, fw, rt, up: cross(rt, fw) };
    this.home = this.cam;
    // Where the wall meets the floor behind the table: put so that it is
    // where the room's colours change (0.555 of the way down) from where
    // the camera starts, so a moved camera sees the room move too.
    {
      const a = WALL_Y - C[1], t = (360 - 0.555 * 720) / this.f;
      const { fw: f, up: u } = this.cam;
      this.wallZ = C[2] + (a * (t * f[1] - u[1])) / (u[2] - t * f[2]);
    }
    this.ball = { p: [0, 0, -5], v: [0, 0, 0], w: [0, 0, 0], visible: false };
    this.air = { cd: 0.45, cl: 1 };
    this.table = { e: 0.88, mu: 0.25 };
    this.trail = [];
    this.hist = []; // [t, x, y, z] of the ball, for the shutter's streak
    this.paddles = { L: [-0.35, 0.7, 0.2], R: [TL + 0.35, 0.7, 0.2] };
    if (look.players) {
      const who = look.players === true ? PEOPLE : { ...PEOPLE, ...look.players };
      this.people = {
        L: { ...who.L, x: -0.62, y: 0.7 },
        R: { ...who.R, x: TL + 0.62, y: 0.8 },
      };
    }
    this.phase = 'wait';
    this.phaseT = 0;
    this.t = 0;
    this.points = [];
    this.rallies = 0; // serves so far
    this.scheduled = null;
    this.waitPlan(2.0);
  }

  // Move the camera from where it started, like a phone that slips or is
  // put back a little differently (for testing the table lock): dx along
  // the table, dy further back, dz up (metres); yaw, pitch (up) and roll
  // in degrees.
  setPose({ dx = 0, dy = 0, dz = 0, yaw = 0, pitch = 0, roll = 0 } = {}) {
    const { C, fw, rt, up } = this.home;
    const rad = Math.PI / 180;
    const z = [0, 0, 1];
    let f = rotate(fw, z, yaw * rad), r = rotate(rt, z, yaw * rad), u = rotate(up, z, yaw * rad);
    f = rotate(f, r, pitch * rad);
    u = rotate(u, r, pitch * rad);
    r = rotate(r, f, roll * rad);
    u = rotate(u, f, roll * rad);
    this.cam = { C: [C[0] + dx, C[1] - dy, C[2] + dz], fw: f, rt: r, up: u };
  }

  project([x, y, z]) {
    const d = sub([x, y, z], this.cam.C);
    const zc = dot(d, this.cam.fw);
    return [640 + (this.f * dot(d, this.cam.rt)) / zc, 360 - (this.f * dot(d, this.cam.up)) / zc, zc];
  }

  // Table corners as fractions of the frame, for instant calibration.
  corners() {
    const n = (p) => { const [u, v] = this.project(p); return [u / 1280, v / 720]; };
    return { nl: n([0, 0, 0]), nr: n([TL, 0, 0]), fr: n([TL, TW, 0]), fl: n([0, TW, 0]) };
  }

  tableSeed() {
    const [u, v] = this.project([TL * 0.3, TW * 0.5, 0]);
    return [u / 1280, v / 720];
  }

  start() {
    this.stream = this.canvas.captureStream(60);
    let last = performance.now();
    const loop = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!this.isHeld()) this.step(dt);
      this.draw();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
    return this.stream;
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.stream?.getTracks().forEach((t) => t.stop());
  }

  // ----------------------------------------------------------- the rally ---

  waitPlan(minWait) {
    this.phase = 'wait';
    this.phaseT = 0;
    this.minWait = minWait;
    this.ball.visible = false;
    // Sometimes the ball comes back across the table to the server: once
    // someone has fetched it, so not straight after the point.
    this.passback = Math.random() < 0.6 ? rand(1.5, 2.5) : null;
    this.dribbled = false;
  }

  // Send the ball from where it is to `target` in T seconds, with spin
  // {top, side} (rev/s; leave it out to keep the spin the ball has). Drag
  // and spin bend the path, so the start speed is found by trial: fly it,
  // see how far off it ends up, correct, and again.
  aim(target, T, spin) {
    const b = this.ball;
    const d = [target[0] - b.p[0], target[1] - b.p[1]];
    const dl = Math.hypot(d[0], d[1]) || 1;
    if (spin) b.w = spinVector([d[0] / dl, d[1] / dl], spin);
    const v = [d[0] / T, d[1] / T, (target[2] - b.p[2] + 0.5 * G * T * T) / T];
    const n = Math.ceil(T / STEP);
    for (let i = 0; i < 30; i++) {
      const s = { p: [...b.p], v: [...v], w: [...b.w] };
      for (let k = 0; k < n; k++) flyStep(s, T / n, this.air);
      const miss = [target[0] - s.p[0], target[1] - s.p[1], target[2] - s.p[2]];
      if (Math.hypot(miss[0], miss[1], miss[2]) < 2e-4) break;
      for (let k = 0; k < 3; k++) v[k] += miss[k] / T;
    }
    b.v = v;
  }

  // Where the ball would go from here (its bounces on the table, and whether
  // it meets the net), without anyone being told.
  rollout(maxT = 1.6) {
    const b = { p: [...this.ball.p], v: [...this.ball.v], w: [...this.ball.w] };
    const out = { bounces: [], net: false };
    for (let i = 0; i < maxT / STEP; i++) {
      const prev = [...b.p];
      flyStep(b, STEP, this.air);
      if (hitsNet(prev, b.p)) { out.net = true; break; }
      if (overTable(b.p) && b.p[2] < R && prev[2] >= R && b.v[2] < 0) {
        b.p[2] = R;
        tableBounce(b, this.table);
        out.bounces.push({ t: (i + 1) * STEP, x: b.p[0], y: b.p[1], side: b.p[0] < TL / 2 ? 'L' : 'R' });
        if (out.bounces.length >= 2) break;
      }
      if (b.p[2] < -0.7) break;
    }
    return out;
  }

  place(p, v = [0, 0, 0]) {
    this.ball.p = [...p];
    this.ball.v = [...v];
    this.ball.w = [0, 0, 0];
    this.ball.visible = true;
    this.trail = [];
    this.hist = [[this.t, ...p]];
  }

  endX(side) {
    return side === 'L' ? -0.15 : TL + 0.15;
  }

  ownX(side, a, b) {
    const d = rand(a, b);
    return side === 'L' ? d : TL - d;
  }

  serve() {
    // A serve that works: first bounce on the server's side, second on the
    // receiver's. Spin changes how it comes off the first bounce, so try
    // serves until one does.
    this.rallies++;
    const s = this.getServerSide();
    const rs = opp(s);
    this.server = s;
    const fault = Math.random() < 0.08;
    this.table = { e: rand(0.86, 0.92), mu: rand(0.2, 0.32) };
    const back = s === 'L' ? -1 : 1;
    let type;
    for (let tries = 0; tries < 40; tries++) {
      type = pick(SERVES);
      this.air = { cd: rand(0.4, 0.5), cl: rand(0.8, 1.2) };
      const p1 = [this.ownX(s, 0.3, 0.75), rand(0.3, 1.2), R];
      this.place([this.endX(s) + back * rand(0, 0.15), p1[1] + rand(-0.2, 0.2), rand(0.1, 0.3)]);
      this.aim(p1, rand(0.15, 0.28), spinOf(type));
      const { net, bounces: [b1, b2] } = this.rollout(1.4);
      if (!net && b1?.side === s && b2?.side === rs && onTable(b2, 0.05)) break;
    }
    this.shot = { by: s, kind: 'serve', stage: 0, fault, spin: type.kind };
    this.phase = 'play';
    this.phaseT = 0;
    this.expect = null;
  }

  decide(winner, reason) {
    if (!this.expect) {
      this.expect = { winner, reason };
      this.decidedAt = this.phaseT;
    }
  }

  onTableBounce(side) {
    if (this.phase === 'passback' || this.phase === 'dribble') return;
    if (this.phase !== 'play') return;
    const shot = this.shot;
    if (shot.kind === 'serve' && shot.stage === 0 && side === shot.by) {
      shot.stage = 1;
      const rs = opp(side);
      if (shot.fault) {
        this.decide(rs, 'serve into net');
        // Too low: same pace, but it meets the net below the tape.
        const b = this.ball;
        const T = Math.abs(TL / 2 - b.p[0]) / Math.max(0.5, Math.abs(b.v[0]));
        this.aim([TL / 2, b.p[1] + b.v[1] * T, 0.08], T);
      }
      return;
    }
    if (side !== shot.by && !this.expect) {
      // Good ball: the other player plays it, or misses.
      shot.landed = true;
      if (Math.random() < 0.12) {
        this.decide(shot.by, `${side === 'L' ? 'left' : 'right'} player missed`);
      } else {
        // A moment after the bounce, but before the ball can come down on
        // this side again (topspin pulls it down fast).
        const next = this.rollout(0.6).bounces[0];
        const wait = rand(0.2, 0.3);
        this.scheduled = { at: this.phaseT + (next ? Math.min(wait, next.t * rand(0.6, 0.85)) : wait), by: side };
      }
    } else if (side === shot.by) {
      this.decide(opp(side), 'ball fell on own side');
    } else {
      this.decide(shot.by, 'double bounce');
    }
  }

  hit(by) {
    const r = Math.random();
    const o = opp(by);
    let type = pick(SHOTS);
    this.shot = { by, kind: 'rally', spin: type.kind };
    this.air = { cd: rand(0.4, 0.5), cl: rand(0.8, 1.2) };
    const start = { p: [...this.ball.p], v: [...this.ball.v] };
    const reset = () => Object.assign(this.ball, { p: [...start.p], v: [...start.v] });
    if (r < 0.12) {
      // Long or into the net. Without spin if the spin would bring it down on
      // the table after all.
      const long = r < 0.07;
      this.decide(o, long ? 'hit long' : 'hit the net');
      const target = long ? [by === 'L' ? TL + 1.6 : -1.6, rand(0.2, 1.3), -0.76] : [TL / 2, rand(0.2, 1.3), 0.07];
      const T = long ? rand(0.75, 0.85) : rand(0.35, 0.45);
      this.aim(target, T, spinOf(type));
      if (this.rollout(T).bounces.length) {
        reset();
        this.aim(target, T, { top: 0, side: 0 });
      }
      return;
    }
    // A good shot: try this kind of shot, then higher, then a lob, until
    // one clears the net and lands.
    for (let tries = 0; tries < 12; tries++) {
      if (tries === 8) type = SHOTS.find((x) => x.kind === 'lob');
      reset();
      const T = rand(...type.T) * (1 + 0.08 * Math.max(0, tries - 3));
      this.aim([this.ownX(o, ...type.land), rand(0.15, 1.35), R], T, spinOf(type));
      const { net, bounces: [b1] } = this.rollout(T + 0.3);
      if (!net && b1?.side === o && onTable(b1, 0.02)) break;
    }
    this.shot.spin = type.kind;
  }

  step(dt) {
    this.t += dt;
    this.phaseT += dt;
    const b = this.ball;
    if (this.phase === 'wait') {
      if (this.passback != null && this.phaseT > this.passback) {
        // The receiver sends the ball back across the table to the server.
        this.passback = null;
        const s = this.getServerSide();
        this.place([this.endX(opp(s)), 0.8, 0.3]);
        this.aim([this.ownX(s, 0.6, 0.9), 0.8, R], 0.55);
        this.phase = 'passback';
        this.phaseT = 0;
        return;
      }
      const ready = this.mayServe() && this.phaseT > this.minWait && (this.isReady() || this.phaseT > 9);
      if (ready && !this.dribbled) {
        // Bounce the ball twice before serving.
        this.dribbled = true;
        const s = this.getServerSide();
        this.place([this.ownX(s, 0.12, 0.2), rand(0.5, 1.0), 0.32]);
        this.phase = 'dribble';
        this.phaseT = 0;
        return;
      }
      if (ready && this.dribbled) this.serve();
      return;
    }
    if (this.phase === 'passback' || this.phase === 'dribble') {
      this.physics(dt);
      if (this.phaseT > (this.phase === 'dribble' ? 0.9 : 1.1)) {
        const keepDribble = this.phase === 'dribble';
        this.phase = 'wait';
        this.phaseT = keepDribble ? 999 : 0;
        b.visible = false;
        if (keepDribble) this.dribbled = true;
      }
      return;
    }
    if (this.phase === 'play') {
      if (this.scheduled && this.phaseT >= this.scheduled.at) {
        const { by } = this.scheduled;
        this.scheduled = null;
        if (!this.expect) this.hit(by);
      }
      this.physics(dt);
      const settled = this.expect && this.phaseT - this.decidedAt > 1.2;
      const out = settled || b.p[2] < -0.7 || Math.abs(b.p[0] - TL / 2) > 3.2 || b.p[1] < -1.5 || b.p[1] > TW + 2 || this.phaseT > 12;
      if (out && !this.deadAt) this.deadAt = this.phaseT;
      if (this.deadAt && this.phaseT - this.deadAt > 0.6) {
        this.deadAt = null;
        // Gone without a call (off the table before the player got to it,
        // or a shot that never came down on the table): the rules decide.
        const lost = this.shot.landed ? { winner: this.shot.by, reason: 'not played' } : { winner: opp(this.shot.by), reason: 'ball lost' };
        const e = this.expect || lost;
        this.points.push(e);
        this.onPoint(e);
        this.waitPlan(1.8);
      }
    }
  }

  physics(dt) {
    const b = this.ball;
    const steps = Math.max(1, Math.ceil(dt / STEP - 1e-9));
    const h = dt / steps;
    const t0 = this.t - dt;
    for (let i = 0; i < steps; i++) {
      const prev = [...b.p];
      flyStep(b, h, this.air);
      // Net
      if (hitsNet(prev, b.p)) {
        b.p[0] = TL / 2 + Math.sign(prev[0] - TL / 2) * 0.03;
        b.v[0] *= -0.15;
        b.v[2] *= 0.2;
        b.w = b.w.map((x) => x * 0.3);
      }
      // Table. The spin just before and after is kept for checking the
      // app's spin estimate.
      if (overTable(b.p) && b.p[2] < R && prev[2] >= R && b.v[2] < 0) {
        b.p[2] = R;
        const before = { v: [...b.v], w: [...b.w] };
        tableBounce(b, this.table);
        this.lastBounce = { before, after: { v: [...b.v], w: [...b.w] }, kind: this.shot?.spin };
        this.onTableBounce(b.p[0] < TL / 2 ? 'L' : 'R');
      }
      // Floor
      if (b.p[2] < -0.76 + R && b.v[2] < 0) {
        b.p[2] = -0.76 + R;
        b.v[2] = -b.v[2] * 0.6;
        b.v[0] *= 0.8;
        b.v[1] *= 0.8;
        b.w = b.w.map((x) => x * 0.5);
      }
      if (this.look.exposure) {
        this.hist.push([t0 + (i + 1) * h, ...b.p]);
        if (this.hist.length > 120) this.hist.splice(0, 60);
      }
    }
  }

  // The spin a ball had just before its last bounce on the table, as the
  // app reports it: topspin (+) or backspin (-) and sidespin, in rev/s.
  static spinOfBounce(lb) {
    if (!lb) return null;
    const { v, w } = lb.before;
    const h = Math.hypot(v[0], v[1]) || 1;
    const d = [v[0] / h, v[1] / h];
    const k = 1 / (2 * Math.PI);
    return { top: (-d[1] * w[0] + d[0] * w[1]) * k, side: w[2] * k, speed: Math.hypot(...v), kind: lb.kind };
  }

  // -------------------------------------------------------------- drawing ---

  draw() {
    const c = this.ctx;
    const P = (x, y, z) => this.project([x, y, z]);
    // Room: the wall, and the floor in front of it. (Turned and moved with
    // the line where they meet, for a camera that has moved.)
    const g = c.createLinearGradient(0, 0, 0, 720);
    g.addColorStop(0, '#5d6066');
    g.addColorStop(0.55, '#4a4c50');
    g.addColorStop(0.56, '#6b5a48');
    g.addColorStop(1, '#4b3e31');
    c.fillStyle = g;
    if (this.cam === this.home) c.fillRect(0, 0, 1280, 720);
    else {
      const [u1, v1] = P(TL / 2 - 3, WALL_Y, this.wallZ), [u2, v2] = P(TL / 2 + 3, WALL_Y, this.wallZ);
      const ang = Math.atan2(v2 - v1, u2 - u1);
      const vc = v1 + ((640 - u1) * (v2 - v1)) / (u2 - u1 || 1e-9);
      c.save();
      c.translate(640, vc);
      c.rotate(ang);
      c.translate(-640, -0.555 * 720);
      c.fillRect(-800, -800, 2880, 2320);
      c.restore();
    }
    // Legs
    c.strokeStyle = '#202226';
    c.lineWidth = 6;
    for (const [x, y] of [[0.15, 0.1], [TL - 0.15, 0.1], [0.15, TW - 0.1], [TL - 0.15, TW - 0.1]]) {
      line(c, P(x, y, -0.03), P(x, y, -0.76));
    }
    if (this.people) this.drawLegs(c);
    // Apron and top
    poly(c, [P(0, 0, 0), P(TL, 0, 0), P(TL, 0, -0.03), P(0, 0, -0.03)], shade(this.theme.table, -0.35));
    poly(c, [P(0, 0, 0), P(TL, 0, 0), P(TL, TW, 0), P(0, TW, 0)], this.theme.table);
    c.strokeStyle = '#f4f4f0';
    c.lineWidth = 3;
    c.beginPath();
    for (const [a, b2] of [[[0, 0], [TL, 0]], [[TL, 0], [TL, TW]], [[TL, TW], [0, TW]], [[0, TW], [0, 0]]]) {
      const p1 = P(a[0], a[1], 0), p2 = P(b2[0], b2[1], 0);
      c.moveTo(p1[0], p1[1]);
      c.lineTo(p2[0], p2[1]);
    }
    c.stroke();
    c.lineWidth = 1;
    line(c, P(0, TW / 2, 0), P(TL, TW / 2, 0));
    if (this.look.glare) this.drawGlare(c);
    // Shadow
    const b = this.ball;
    if (b.visible && b.p[2] > 0 && b.p[0] > 0 && b.p[0] < TL && b.p[1] > 0 && b.p[1] < TW) {
      const [u, v, z] = P(b.p[0], b.p[1], 0);
      c.fillStyle = `rgba(0,0,0,${Math.max(0.08, 0.35 - b.p[2] * 0.4)})`;
      c.beginPath();
      c.ellipse(u, v, (this.f * R * 1.3) / z, (this.f * R * 0.5) / z, 0, 0, Math.PI * 2);
      c.fill();
    }
    // Net (edge-on from the camera, so a thin band)
    poly(c, [P(TL / 2, -0.15, 0), P(TL / 2, TW + 0.15, 0), P(TL / 2, TW + 0.15, NET_H), P(TL / 2, -0.15, NET_H)], 'rgba(25,25,30,0.85)');
    c.strokeStyle = '#ddd';
    c.lineWidth = 2;
    line(c, P(TL / 2, -0.15, NET_H), P(TL / 2, TW + 0.15, NET_H));
    // Paddles follow the ball on their side
    const bats = [];
    for (const s of ['L', 'R']) {
      const pd = this.paddles[s];
      const target = b.visible && (s === 'L' ? b.p[0] < TL * 0.45 : b.p[0] > TL * 0.55)
        ? [s === 'L' ? Math.min(-0.1, b.p[0] - 0.12) : Math.max(TL + 0.1, b.p[0] + 0.12), b.p[1], Math.max(0.05, b.p[2])]
        : [s === 'L' ? -0.4 : TL + 0.4, 0.75, 0.25];
      for (let k = 0; k < 3; k++) pd[k] += (target[k] - pd[k]) * 0.18;
      if (this.people) this.drawPerson(c, s, pd);
      const [u, v, z] = P(...pd);
      if (z < 0.3) continue;
      const r = (this.f * 0.075) / z;
      c.fillStyle = s === 'L' ? '#b3202a' : '#16161a';
      c.beginPath();
      c.ellipse(u, v, r * 0.55, r, 0, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = '#8a6a44';
      c.fillRect(u - r * 0.12, v + r * 0.9, r * 0.24, r * 0.8);
      if (this.people) bats.push({ u, v, rx: r * 0.55, ry: r, z });
    }
    // Ball
    if (b.visible && this.look.exposure) {
      this.drawStreak(c, bats);
    } else if (b.visible) {
      // A little motion blur
      this.trail.push([...b.p]);
      if (this.trail.length > 2) this.trail.shift();
      const [r0, g0, b0] = this.theme.ball;
      const pts = this.trail.length === 2 ? [0.33, 0.66, 1] : [1];
      for (const f of pts) {
        const p = this.trail.length === 2
          ? this.trail[0].map((v0, k) => v0 + (this.trail[1][k] - v0) * f)
          : this.trail[0];
        const [u, v, z] = P(...p);
        if (z < 0.3) continue; // behind or right at the camera
        c.fillStyle = `rgba(${r0},${g0},${b0},${f === 1 ? 1 : 0.5})`;
        c.beginPath();
        c.arc(u, v, (this.f * R) / z, 0, Math.PI * 2);
        c.fill();
      }
    } else {
      this.trail = [];
    }
    c.fillStyle = 'rgba(255,255,255,0.5)';
    c.font = '600 18px system-ui, sans-serif';
    c.fillText('SIMULATION', 24, 40);
  }

  // Where the ball was at time t (for the shutter's streak).
  ballAt(t) {
    const H = this.hist;
    if (!H.length || t >= H[H.length - 1][0]) return this.ball.p;
    for (let i = H.length - 1; i > 0; i--) {
      if (H[i - 1][0] <= t) {
        const a = H[i - 1], b = H[i];
        const f = (t - a[0]) / (b[0] - a[0] || 1);
        return [1, 2, 3].map((k) => a[k] + (b[k] - a[k]) * f);
      }
    }
    return H[0].slice(1);
  }

  // What the camera records of a moving ball: its whole path while the
  // shutter is open, each spot covered for only part of that time, so a
  // fast ball is a faint streak tinted by the table behind it. A bat in
  // front hides it.
  drawStreak(c, bats) {
    const E = this.look.exposure;
    const a = this.project(this.ballAt(this.t - E));
    const z = this.project(this.ball.p);
    const r0 = (this.f * R) / Math.max(0.3, z[2]);
    const n = Math.min(24, Math.max(2, Math.ceil(Math.hypot(z[0] - a[0], z[1] - a[1]) / (r0 * 0.5)) + 1));
    const pts = [];
    for (let k = 0; k < n; k++) {
      const [u, v, d] = this.project(this.ballAt(this.t - E * (1 - (k + 0.5) / n)));
      if (d < 0.3) continue;
      if (bats.some((q) => q.z < d && ((u - q.u) / q.rx) ** 2 + ((v - q.v) / q.ry) ** 2 < 1)) continue;
      pts.push([u, v, (this.f * R) / d]);
    }
    if (!pts.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [u, v, r] of pts) {
      x0 = Math.min(x0, u - r); y0 = Math.min(y0, v - r);
      x1 = Math.max(x1, u + r); y1 = Math.max(y1, v + r);
    }
    x0 = Math.floor(x0) - 1; y0 = Math.floor(y0) - 1;
    const w = Math.ceil(x1) + 2 - x0, h = Math.ceil(y1) + 2 - y0;
    if (w > 1280 || h > 720) return;
    const o = (this.streak ||= makeCanvas(64, 64));
    if (o.width < w || o.height < h) {
      o.width = Math.max(o.width, w);
      o.height = Math.max(o.height, h);
    }
    const oc = o.getContext('2d');
    oc.globalCompositeOperation = 'source-over';
    oc.clearRect(0, 0, w, h);
    // Added up, so each pixel ends up as ball for the share of the exposure
    // the ball covered it, and table for the rest.
    oc.globalCompositeOperation = 'lighter';
    const [rr, gg, bb] = this.theme.ball;
    oc.fillStyle = `rgba(${rr},${gg},${bb},${1 / n})`;
    for (const [u, v, r] of pts) {
      oc.beginPath();
      oc.arc(u - x0, v - y0, r, 0, Math.PI * 2);
      oc.fill();
    }
    c.drawImage(o, 0, 0, w, h, x0, y0, w, h);
  }

  // Ceiling lights shining off the table top, burnt out white in the middle.
  drawGlare(c) {
    for (const [x, y, sx, sy] of [[0.8, 1.0, 0.32, 0.16], [1.95, 0.9, 0.3, 0.15]]) {
      const [u, v] = this.project([x, y, 0]);
      const rx = Math.abs(this.project([x + sx, y, 0])[0] - u);
      const ry = Math.abs(this.project([x, y + sy, 0])[1] - v);
      c.save();
      c.translate(u, v);
      c.scale(1, ry / rx);
      const g = c.createRadialGradient(0, 0, 0, 0, 0, rx);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.3, 'rgba(255,255,255,0.9)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g;
      c.beginPath();
      c.arc(0, 0, rx, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }
  }

  limb(c, a, b, width, color) {
    const pa = this.project(a), pb = this.project(b);
    if (pa[2] < 0.3 || pb[2] < 0.3) return;
    c.strokeStyle = color;
    c.lineWidth = (this.f * width) / ((pa[2] + pb[2]) / 2);
    c.lineCap = 'round';
    line(c, pa, pb);
    c.lineCap = 'butt';
  }

  drawLegs(c) {
    for (const s of ['L', 'R']) {
      const m = this.people[s];
      const dir = s === 'L' ? 1 : -1;
      this.limb(c, [m.x, m.y, 0.18], [m.x + dir * 0.2, m.y + 0.04, -0.74], 0.14, m.legs);
      this.limb(c, [m.x, m.y, 0.18], [m.x - dir * 0.22, m.y - 0.04, -0.74], 0.14, m.legs);
    }
  }

  // A player side-on at their end of the table, holding the bat.
  drawPerson(c, s, pd) {
    const m = this.people[s];
    const dir = s === 'L' ? 1 : -1;
    const home = s === 'L' ? -0.4 : TL + 0.4;
    m.y += (Math.min(1.35, Math.max(0.15, pd[1])) - m.y) * 0.06;
    m.x = (s === 'L' ? -0.62 : TL + 0.62) + (pd[0] - home) * 0.35;
    const { x, y } = m;
    const P = (px, py, pz) => this.project([px, py, pz]);
    // Free arm, behind the body
    this.limb(c, [x - dir * 0.03, y + 0.06, 0.6], [x + dir * 0.06, y + 0.08, 0.36], 0.08, m.skin);
    this.limb(c, [x + dir * 0.06, y + 0.08, 0.36], [x + dir * 0.26, y + 0.05, 0.44], 0.07, m.skin);
    poly(c, [P(x - 0.13, y, 0.16), P(x + 0.13, y, 0.16), P(x + 0.15, y, 0.63), P(x - 0.15, y, 0.63)], m.shirt);
    const [hu, hv, hz] = P(x, y, 0.86);
    const hr = (this.f * 0.105) / hz;
    c.fillStyle = m.skin;
    c.beginPath();
    c.arc(hu, hv, hr, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = m.hair;
    c.beginPath();
    c.arc(hu - dir * hr * 0.2, hv - hr * 0.15, hr * 0.98, Math.PI * 0.95, Math.PI * 2.05);
    c.fill();
    // Bat arm: shoulder, elbow, hand on the handle
    const sh = [x + dir * 0.04, y - 0.05, 0.6];
    const hand = [pd[0], pd[1], pd[2] - 0.1];
    const el = [(sh[0] + hand[0]) / 2 - dir * 0.05, (sh[1] + hand[1]) / 2, Math.min(sh[2], hand[2]) - 0.08];
    this.limb(c, sh, el, 0.08, m.skin);
    this.limb(c, el, hand, 0.07, m.skin);
    this.limb(c, sh, sh.map((v, k) => v + (el[k] - v) * 0.45), 0.11, m.shirt);
    this.limb(c, hand, hand, 0.09, m.skin);
  }
}

function line(c, a, b) {
  c.beginPath();
  c.moveTo(a[0], a[1]);
  c.lineTo(b[0], b[1]);
  c.stroke();
}
function poly(c, pts, fill) {
  c.fillStyle = fill;
  c.beginPath();
  pts.forEach(([u, v], i) => (i ? c.lineTo(u, v) : c.moveTo(u, v)));
  c.closePath();
  c.fill();
}
function shade(hex, k) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v * (1 + k)));
  return `rgb(${ch.join(',')})`;
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
// v turned by angle a (radians) about the unit axis k.
const rotate = (v, k, a) => {
  const c = Math.cos(a), s = Math.sin(a), kv = cross(k, v), d = dot(k, v) * (1 - c);
  return [v[0] * c + kv[0] * s + k[0] * d, v[1] * c + kv[1] * s + k[1] * d, v[2] * c + kv[2] * s + k[2] * d];
};
