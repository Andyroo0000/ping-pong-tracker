// A table, its net and the floor, drawn from a pinhole camera anywhere in
// the room, for the finder, follow and tracker tests (no canvas needed).
// Table coordinates in cm: x along the table from the left end, y across it
// from the near edge (the camera's side), z up from the table top.

import { TABLE } from '../js/geometry.js';

export const W = 480, H = 270;
const NET_H = 15.25, NET_OUT = 15.25, FLOOR = -76;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };

// at: where the camera is; look: the point it looks at; f: focal length in
// pixels; roll: radians, turning the picture about its middle; w, h: the
// picture's size.
export function camera({ at, look, f, roll = 0, w = W, h = H }) {
  const fw = unit(sub(look, at));
  let rt = unit(cross(fw, [0, 0, 1]));
  let dn = cross(fw, rt);
  if (roll) {
    const c = Math.cos(roll), s = Math.sin(roll);
    [rt, dn] = [rt.map((v, i) => c * v + s * dn[i]), dn.map((v, i) => c * v - s * rt[i])];
  }
  return { at, fw, rt, dn, f, w, h };
}

export function project(cam, p) {
  const d = sub(p, cam.at);
  const z = dot(d, cam.fw);
  return [cam.w / 2 + (cam.f * dot(d, cam.rt)) / z, cam.h / 2 + (cam.f * dot(d, cam.dn)) / z];
}

export const cornersOf = (cam) => ({
  nl: project(cam, [0, 0, 0]), nr: project(cam, [TABLE.L, 0, 0]),
  fr: project(cam, [TABLE.L, TABLE.W, 0]), fl: project(cam, [0, TABLE.W, 0]),
});

// sheen: how much the top mirrors the room when seen flat (0 to 1), as a
// painted top does: from low down it looks paler, its far side most.
function colourAt(cam, u, v, { table, floor, sheen = 0 }) {
  const dir = cam.fw.map((x, i) => x + ((u - cam.w / 2) / cam.f) * cam.rt[i] + ((v - cam.h / 2) / cam.f) * cam.dn[i]);
  const C = cam.at;
  let best = Infinity, col = [70, 74, 82]; // a wall far off
  if (dir[2] < 0) {
    const s = -C[2] / dir[2];
    const x = C[0] + s * dir[0], y = C[1] + s * dir[1];
    if (x >= 0 && x <= TABLE.L && y >= 0 && y <= TABLE.W) {
      best = s;
      const line = x < 2 || x > TABLE.L - 2 || y < 2 || y > TABLE.W - 2 || Math.abs(y - TABLE.W / 2) < 0.15;
      col = line ? [240, 240, 236] : table;
      if (sheen) {
        const cos = -dir[2] / Math.hypot(...dir);
        const a = sheen * (0.04 + 0.96 * (1 - cos) ** 5);
        col = col.map((c, i) => c + ([196, 192, 184][i] - c) * a);
      }
    } else {
      const sf = (FLOOR - C[2]) / dir[2];
      const fx = C[0] + sf * dir[0], fy = C[1] + sf * dir[1];
      best = sf;
      col = floor.map((c, i) => c + 12 * Math.sin(fx * 0.04 + i) * Math.cos(fy * 0.05));
    }
  }
  if (dir[0]) {
    const s = (TABLE.L / 2 - C[0]) / dir[0];
    if (s > 0 && s < best) {
      const y = C[1] + s * dir[1], z = C[2] + s * dir[2];
      if (y >= -NET_OUT && y <= TABLE.W + NET_OUT && z >= 0 && z <= NET_H) col = z > NET_H - 1.5 ? [235, 235, 230] : [34, 36, 40];
    }
  }
  return col;
}

// The picture, 2 x 2 samples a pixel for smooth edges. balls: [x, y, z, r]
// spheres drawn in ballRGB over everything.
export function draw(cam, { table = [29, 79, 143], floor = [96, 80, 64], balls = [], ballRGB = [246, 246, 240], sheen = 0 } = {}) {
  const { w, h } = cam;
  const data = new Uint8ClampedArray(w * h * 4);
  const discs = balls.map(([x, y, z, r]) => {
    const [u, v] = project(cam, [x, y, z]);
    const d = Math.abs(dot(sub([x, y, z], cam.at), cam.fw));
    return [u, v, (cam.f * r) / d];
  });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (const [dx, dy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        const u = x + dx, v = y + dy;
        const c = discs.some(([bu, bv, br]) => Math.hypot(u - bu, v - bv) < br) ? ballRGB : colourAt(cam, u, v, { table, floor, sheen });
        r += c[0] / 4; g += c[1] / 4; b += c[2] / 4;
      }
      const p = (y * w + x) * 4;
      data[p] = r; data[p + 1] = g; data[p + 2] = b; data[p + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

// A little noise, as a camera's picture has (repeatable).
export function grain(img, amount = 3, seed = 1) {
  let a = seed >>> 0;
  const rnd = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (rnd() - 0.5) * 2 * amount;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  return img;
}
