// Looks for the table away from the page (tablefind.js), so the camera
// picture and the scoreboard keep going while it looks.
import { findTable, findTableAgain } from './tablefind.js';

self.onmessage = (e) => {
  const { id, kind, width, height, data, tap, rgb, f0 } = e.data;
  const img = { width, height, data: new Uint8ClampedArray(data) };
  let res;
  try {
    res = kind === 'again' ? findTableAgain(img, rgb, { f0 }) : findTable(img, tap, { f0, rgb });
  } catch (err) {
    res = { fail: 'error', error: String((err && err.message) || err) };
  }
  self.postMessage({ id, res });
};
