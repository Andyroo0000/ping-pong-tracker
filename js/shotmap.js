// The shot map: the table seen from above, with where the ball landed.
//
// The camera's side of the table is at the bottom and its left end on the
// left, so the map is the live picture folded flat. Table coordinates are cm
// (see rally.js). One rally is drawn as numbered landings joined in order,
// zig-zagging across the net; a whole game is drawn as a dot per shot in the
// hitter's colour.

import { TABLE } from './geometry.js';
import { turned } from './rally.js';

const COL = { table: '#0f3d73', line: '#ffffff', ball: '#ff7a12', red: '#d71e28', black: '#000000', A: '#d71e28', B: '#000000' };
const NET_OUT = 15.25; // cm the net reaches past each side
const FONT = 'Archivo, "Helvetica Neue", Arial, sans-serif';

// Where the table goes inside a box: scale s (px per cm) and its top-left.
export function mapFrame(box, pad = 0.1) {
  const wCm = TABLE.L * (1 + 2 * pad * 0.6);
  const hCm = TABLE.W + 2 * NET_OUT + TABLE.W * pad * 0.6;
  const s = Math.min(box.w / wCm, box.h / hCm);
  return { s, x: box.x + (box.w - TABLE.L * s) / 2, y: box.y + (box.h - TABLE.W * s) / 2, box };
}

const at = (f, p) => {
  const tx = Math.min(TABLE.L + 8, Math.max(-8, p.tx));
  const ty = Math.min(TABLE.W + 8, Math.max(-8, p.ty));
  return [f.x + tx * f.s, f.y + (TABLE.W - ty) * f.s];
};

// The table: blue top, white edge and centre lines, the net with its posts,
// and a bar in each player's colour past their end line.
export function drawTable(g, f, ends = null) {
  const w = TABLE.L * f.s, h = TABLE.W * f.s;
  const edge = Math.max(1.5, 2 * f.s);
  g.fillStyle = COL.table;
  g.fillRect(f.x, f.y, w, h);
  g.strokeStyle = COL.line;
  g.lineWidth = edge;
  g.strokeRect(f.x + edge / 2, f.y + edge / 2, w - edge, h - edge);
  g.globalAlpha = 0.7;
  g.lineWidth = Math.max(1, 0.6 * f.s);
  g.beginPath();
  g.moveTo(f.x + edge, f.y + h / 2);
  g.lineTo(f.x + w - edge, f.y + h / 2);
  g.stroke();
  g.globalAlpha = 1;
  // Net: a white band across the middle, posts sticking out past each side.
  const nx = f.x + w / 2;
  const out = NET_OUT * f.s;
  const band = Math.max(2.5, 2.2 * f.s);
  g.fillStyle = COL.line;
  g.fillRect(nx - band / 2, f.y - out, band, h + 2 * out);
  const post = Math.max(3, 3.4 * f.s);
  g.fillStyle = COL.black;
  g.strokeStyle = COL.line;
  g.lineWidth = 1;
  for (const y of [f.y - out, f.y + h + out]) {
    g.fillRect(nx - post, y - post, post * 2, post * 2);
    g.strokeRect(nx - post + 0.5, y - post + 0.5, post * 2 - 1, post * 2 - 1);
  }
  if (ends) {
    const bar = Math.max(3, 4 * f.s);
    const gap = Math.max(2, 2 * f.s);
    for (const [side, x] of [['L', f.x - gap - bar], ['R', f.x + w + gap]]) {
      g.fillStyle = COL[ends[side]] || COL.line;
      g.fillRect(x, f.y, bar, h);
      if (ends[side] === 'B') {
        g.strokeStyle = COL.line;
        g.lineWidth = 1;
        g.strokeRect(x + 0.5, f.y + 0.5, bar - 1, h - 1);
      }
    }
  }
}

// One rally. opts:
//   upTo     only what had happened by this time (replay and build-up)
//   now      time for the splash ring on a fresh landing (default upTo)
//   splash   how long the ring lasts, in rally seconds (0 = none)
//   numbers  draw shot numbers in the dots
export function drawRally(g, f, rally, opts = {}) {
  if (!rally) return;
  const upTo = opts.upTo ?? Infinity;
  const now = opts.now ?? upTo;
  const splash = opts.splash ?? 0;
  const r = Math.max(3.5, Math.min(9, TABLE.W * f.s * 0.075));
  // (A bounce the camera missed, counted from the play around it, has no
  // spot to draw.)
  const seen = (p) => p && !p.unseen && p.t <= upTo + 1e-6;
  const route = [rally.serve, ...rally.shots].filter(seen);
  const fault = seen(rally.fault) && rally.fault !== rally.serve ? rally.fault : null;

  // The order of play: dashed for the serve's first leg, solid after.
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (let i = 1; i < route.length; i++) {
    const [x0, y0] = at(f, route[i - 1]);
    const [x1, y1] = at(f, route[i]);
    const latest = i === route.length - 1 && !fault;
    g.setLineDash(i === 1 && route[0] === rally.serve ? [3, 3] : []);
    g.strokeStyle = latest ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.5)';
    g.lineWidth = latest ? 2 : 1.5;
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
  }
  if (fault && route.length) {
    const [x0, y0] = at(f, route[route.length - 1]);
    const [x1, y1] = at(f, fault);
    g.setLineDash([3, 3]);
    g.strokeStyle = COL.red;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
  }
  g.setLineDash([]);

  // The serve's first bounce: a small open ring on the server's side.
  if (seen(rally.serve) && rally.fault !== rally.serve) {
    const [x, y] = at(f, rally.serve);
    g.strokeStyle = COL.line;
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(x, y, r * 0.55, 0, Math.PI * 2);
    g.stroke();
  }

  const ring = (p, col) => {
    const age = now - p.t;
    if (!splash || age < 0 || age > splash) return;
    const k = age / splash;
    g.globalAlpha = 1 - k;
    g.strokeStyle = col;
    g.lineWidth = 2;
    g.beginPath();
    g.arc(...at(f, p), r + 2 + k * r * 2.2, 0, Math.PI * 2);
    g.stroke();
    g.globalAlpha = 1;
  };

  // Landings: the ball's orange, numbered from the serve. The newest gets a
  // white halo so the last shot reads first.
  const shots = rally.shots.filter(seen);
  const font = `italic 800 ${Math.round(r * 1.3)}px ${FONT}`;
  shots.forEach((p, i) => {
    const [x, y] = at(f, p);
    const last = i === shots.length - 1 && !fault;
    ring(p, COL.ball);
    if (last) {
      g.fillStyle = 'rgba(255,255,255,0.35)';
      g.beginPath();
      g.arc(x, y, r + 3.5, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = COL.ball;
    g.strokeStyle = COL.line;
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    if (opts.numbers && r >= 6) {
      g.fillStyle = COL.black;
      g.font = font;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(String(p.n), x - 0.5, y + 0.5);
    }
  });

  // The bounce that lost the point: red, with a white cross.
  if (seen(rally.fault)) {
    const [x, y] = at(f, rally.fault);
    ring(rally.fault, COL.red);
    g.fillStyle = COL.red;
    g.strokeStyle = COL.line;
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    const k = r * 0.45;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(x - k, y - k); g.lineTo(x + k, y + k);
    g.moveTo(x + k, y - k); g.lineTo(x - k, y + k);
    g.stroke();
  }
}

// Every shot of many rallies, seen with `left` (a team) at the left end:
// a dot per landing in the colour of the player who hit it. Serves are rings.
export function drawPlacements(g, f, rallies, left) {
  const r = Math.max(2.5, Math.min(4.5, TABLE.W * f.s * 0.032));
  for (const rally of rallies) {
    const flip = rally.ends && rally.ends.L !== left;
    for (const shot of rally.shots) {
      if (shot.unseen) continue;
      const p = flip ? turned(shot) : shot;
      const team = rally.ends ? rally.ends[shot.by] : null;
      const col = team ? COL[team] : COL.ball;
      const [x, y] = at(f, p);
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      if (shot.n === 1) {
        g.strokeStyle = COL.line;
        g.lineWidth = 4;
        g.stroke();
        g.strokeStyle = col;
        g.lineWidth = 2;
        g.stroke();
      } else {
        g.globalAlpha = 0.9;
        g.fillStyle = col;
        g.fill();
        g.globalAlpha = 1;
        g.strokeStyle = COL.line;
        g.lineWidth = 1;
        g.stroke();
      }
    }
  }
}

// Size a canvas to its CSS box at the screen's pixel density; returns the
// context with CSS pixels as units, and the box.
export function prepCanvas(cv) {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
  }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  return { g, box: { x: 0, y: 0, w, h } };
}
