// Simulated matches in Node instead of the browser, many at once, each in
// its own thread. Needs a 2D canvas for Node: @napi-rs/canvas (free; give
// its folder in CANVAS_MODULE if it isn't installed in this project).
//
//   CANVAS_MODULE=/path/to/node_modules/@napi-rs/canvas \
//     node tests/run-node.mjs jobs.json results.jsonl [threads]
//
// jobs.json: an array of runSim options, each with a name (and kind:
// 'placement' or 'spin' for those sims instead of a match). Each result is
// added to results.jsonl as soon as it is in (a run that is stopped keeps
// what it has; run it again and it skips the jobs already done), and the
// table is printed at the end (tests/sim-batch.js has its format).

import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';

const require = createRequire(import.meta.url);
const loadCanvas = () => require(process.env.CANVAS_MODULE || '@napi-rs/canvas');

if (isMainThread) {
  const [jobsFile, outFile, threads] = process.argv.slice(2);
  if (!jobsFile || !outFile) {
    console.error('usage: node tests/run-node.mjs jobs.json results.jsonl [threads]');
    process.exit(1);
  }
  loadCanvas(); // fail here, not in every thread
  const jobs = JSON.parse(readFileSync(jobsFile, 'utf8'));
  const done = new Map();
  if (existsSync(outFile)) {
    for (const line of readFileSync(outFile, 'utf8').split('\n')) {
      if (line.trim()) { const r = JSON.parse(line); done.set(r.job.name, r); }
    }
  }
  const todo = jobs.filter((j) => !done.has(j.name));
  const n = Math.min(todo.length, Number(threads) || Math.max(1, availableParallelism() - 2));
  console.log(`${todo.length} to run (${done.size} done before), ${n} threads`);
  let next = 0;
  let running = 0;
  const finish = async () => {
    const { table } = await import('./sim-batch.js');
    const all = jobs.map((j) => done.get(j.name)).filter(Boolean);
    const matches = all.filter((r) => !r.job.kind && !r.err);
    if (matches.length) console.log(table(matches));
    for (const r of all.filter((r) => r.job.kind || r.err)) {
      const { job, rows, byKind, ...rest } = r;
      console.log(job.name, JSON.stringify(rest));
    }
  };
  if (!todo.length) await finish();
  for (let k = 0; k < n; k++) {
    const w = new Worker(new URL(import.meta.url));
    running++;
    const feed = () => {
      if (next >= todo.length) { w.terminate(); return; }
      w.postMessage(todo[next++]);
    };
    w.on('message', (r) => {
      done.set(r.job.name, r);
      appendFileSync(outFile, JSON.stringify(r) + '\n');
      console.log(`done ${done.size}/${jobs.length}: ${r.job.name}${r.err ? ' ERROR ' + r.err : ''}`);
      feed();
    });
    w.on('error', (e) => console.error('thread failed:', e));
    w.on('exit', () => { if (--running === 0) finish(); });
    feed();
  }
} else {
  // A canvas the simulation can draw on, as OffscreenCanvas in a browser.
  const { createCanvas, ImageData } = loadCanvas();
  globalThis.OffscreenCanvas = class { constructor(w, h) { return createCanvas(w, h); } };
  globalThis.ImageData ??= ImageData;
  const run = {
    match: async () => (await import('./simulate.js')).runSim,
    placement: async () => (await import('./placement-sim.js')).runPlacement,
    spin: async () => (await import('./spin-sim.js')).runSpin,
  };
  // job.seed makes Math.random repeatable, so two settings can be compared
  // on the same matches (they drift apart once the app calls a point
  // differently, as the simulated players wait for the app).
  const random = Math.random;
  const seeded = (seed) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  parentPort.on('message', async (job) => {
    const t0 = performance.now();
    Math.random = job.seed != null ? seeded(job.seed) : random;
    try {
      const res = await (await run[job.kind || 'match']())(job);
      parentPort.postMessage({ job, ...res, ms: performance.now() - t0 });
    } catch (err) {
      parentPort.postMessage({ job, err: String(err?.stack || err) });
    }
  });
}
