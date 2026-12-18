// Pictures of what the tracker saw, for finding out why a call went wrong.
// Runs a simulated match on the page and keeps the frames around each bounce
// the tracker reported that never happened (want: 'false'), each real bounce
// it missed ('missed'), or each time it followed something that isn't the
// ball ('ghost'), drawn with the ball mask in red, blobs in yellow, the
// tracked ball in cyan, its recent path in green and the real ball as a
// white cross.
//
// In the browser console on the app's page:
//   const { inspectSim, showSheet } = await import('./tests/inspect-sim.js');
//   const sheets = await inspectSim({ seconds: 60, theme: 0, look: { players: true } });
//   showSheet(sheets[0]);

import { runSim } from './simulate.js';

export async function inspectSim({ want = 'false', max = 4, keep = 8, scale = 2, crop = null, ...opts } = {}) {
  const ring = [];
  const sheets = [];
  const pending = [];
  let ghost = 0;
  const probe = ({ t, img, res, tracker, real, sim, moved }) => {
    // Where the real ball is in the tracker's picture, if it's in view.
    let at = null;
    if (sim.ball.visible) {
      const [u, v, d] = sim.project(sim.ball.p);
      if (d > 0) at = [u * 0.375 + moved[0], v * 0.375 + moved[1]];
    }
    ring.push(snap(t, img, res, tracker, scale, crop, at));
    if (ring.length > keep) ring.shift();
    if (want === 'ghost') {
      const off = res.ball && (!at || Math.hypot(res.ball.x - at[0], res.ball.y - at[1]) > 4 * tracker.D);
      ghost = off ? ghost + 1 : 0;
      if (ghost === Math.ceil(keep / 2)) sheets.push(sheet([...ring], `following ${at ? 'something else' : 'a ball that is out of play'} at ${t.toFixed(2)} s (${sim.phase})`));
    }
    for (const ev of res.events) {
      if (ev.type !== 'bounce' || !ev.inTable) continue;
      const isReal = real.some((b) => Math.abs(b.t - ev.t) < 0.06 && b.side === ev.side);
      if (want === 'false' && !isReal) sheets.push(sheet([...ring], `false bounce ${ev.side} at ${ev.t.toFixed(2)} s (${ev.tx.toFixed(0)}, ${ev.ty.toFixed(0)} cm)`));
    }
    if (want === 'missed') {
      // A real rally bounce 0.15 s ago with no bounce reported near it.
      for (const b of real) {
        if (b.phase !== 'play' || b.checked || t - b.t < 0.15) continue;
        b.checked = true;
        if (!tracker.reported?.some((r) => Math.abs(r.t - b.t) < 0.06)) pending.push(sheet([...ring], `missed ${b.side} bounce at ${b.t.toFixed(2)} s`));
      }
      for (const ev of res.events) if (ev.type === 'bounce') (tracker.reported ||= []).push(ev);
      while (pending.length) sheets.push(pending.shift());
    }
    return sheets.length < max;
  };
  const result = await runSim({ ...opts, probe });
  return Object.assign(sheets, { result });
}

function snap(t, img, res, tracker, scale, crop, at) {
  const r = tracker.roi;
  const c = crop || { x: 0, y: 0, w: r.w, h: r.h };
  const cv = document.createElement('canvas');
  cv.width = c.w * scale;
  cv.height = c.h * scale;
  const cx = cv.getContext('2d');
  const out = new ImageData(c.w, c.h);
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) {
      const p = (y + c.y) * r.w + x + c.x;
      const i = p * 4, o = (y * c.w + x) * 4;
      if (tracker.mask[p]) { out.data[o] = 255; out.data[o + 1] = 40; out.data[o + 2] = 40; }
      else { out.data[o] = img.data[i]; out.data[o + 1] = img.data[i + 1]; out.data[o + 2] = img.data[i + 2]; }
      out.data[o + 3] = 255;
    }
  }
  const tmp = document.createElement('canvas');
  tmp.width = c.w;
  tmp.height = c.h;
  tmp.getContext('2d').putImageData(out, 0, 0);
  cx.imageSmoothingEnabled = false;
  cx.drawImage(tmp, 0, 0, cv.width, cv.height);
  const X = (x) => (x - r.x - c.x) * scale, Y = (y) => (y - r.y - c.y) * scale;
  cx.lineWidth = 1;
  cx.strokeStyle = '#ffe14d';
  for (const b of res.blobs) cx.strokeRect(X(b.x - b.bw / 2), Y(b.y - b.bh / 2), b.bw * scale, b.bh * scale);
  cx.fillStyle = '#3cff6e';
  for (const p of tracker.track) cx.fillRect(X(p.x) - 1, Y(p.y) - 1, 3, 3);
  if (res.ball) {
    cx.strokeStyle = '#2ee6ff';
    cx.lineWidth = 2;
    cx.beginPath();
    cx.arc(X(res.ball.x), Y(res.ball.y), 6 + tracker.D * scale * 0.5, 0, Math.PI * 2);
    cx.stroke();
  }
  if (at) {
    cx.strokeStyle = '#fff';
    cx.lineWidth = 1.5;
    cx.beginPath();
    cx.moveTo(X(at[0]) - 7, Y(at[1]));
    cx.lineTo(X(at[0]) + 7, Y(at[1]));
    cx.moveTo(X(at[0]), Y(at[1]) - 7);
    cx.lineTo(X(at[0]), Y(at[1]) + 7);
    cx.stroke();
  }
  cx.fillStyle = '#fff';
  cx.font = '12px sans-serif';
  cx.fillText(`${t.toFixed(3)} s  blobs ${res.blobs.length}${res.ball ? '' : '  no ball'}`, 4, 14);
  return cv;
}

function sheet(frames, title) {
  const cols = 2;
  const w = frames[0].width, h = frames[0].height;
  const cv = document.createElement('canvas');
  cv.width = w * cols;
  cv.height = h * Math.ceil(frames.length / cols) + 20;
  const cx = cv.getContext('2d');
  cx.fillStyle = '#000';
  cx.fillRect(0, 0, cv.width, cv.height);
  frames.forEach((f, k) => cx.drawImage(f, (k % cols) * w, 20 + Math.floor(k / cols) * h));
  cx.fillStyle = '#fff';
  cx.font = '14px sans-serif';
  cx.fillText(title, 6, 15);
  cv.title = title;
  return cv;
}

// Put a sheet over the page, to look at (and take a screenshot of).
export function showSheet(cv) {
  let el = document.getElementById('__sheet');
  if (!el) {
    el = document.createElement('img');
    el.id = '__sheet';
    el.style.cssText = 'position:fixed;inset:0;z-index:99999;width:100vw;height:100vh;object-fit:contain;background:#000';
    el.onclick = () => el.remove();
    document.body.appendChild(el);
  }
  el.src = cv.toDataURL();
  return cv.title;
}
