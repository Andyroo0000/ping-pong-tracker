// Runs one simulated match (tests/simulate.js) off the page, for sim-batch.js.
import { runSim } from './simulate.js';

self.onmessage = async (e) => {
  const { id, job } = e.data;
  const t0 = performance.now();
  try {
    const res = await runSim(job);
    self.postMessage({ id, res: { ...res, ms: Math.round(performance.now() - t0) } });
  } catch (err) {
    self.postMessage({ id, err: String(err?.stack || err) });
  }
};
