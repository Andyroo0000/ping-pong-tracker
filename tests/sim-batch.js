// Many simulated matches at once, each in its own worker.
//
// In the browser console on the app's page:
//   const { runBatch, table } = await import('./tests/sim-batch.js');
//   const res = await runBatch([{ seconds: 300, fps: 60, theme: 0 }, ...]);
//   console.log(table(res));
// runBatch.done / runBatch.total show progress while it runs.
//
// For long runs, runStored keeps each result in localStorage as it comes
// in, so a page that gets reloaded loses only the runs still going: call it
// again with the same key (and no jobs) to finish the rest.
//   runStored('matrix', jobs); ... storedTable('matrix')

// The modules the workers load. Fetched fresh first, so a worker never runs
// an old copy from the browser's cache after an edit.
const MODULES = ['../js/demo.js', '../js/vision.js', '../js/referee.js', '../js/geometry.js', '../js/rally.js', './simulate.js', './sim-worker.js'];

export async function runBatch(jobs, { workers = Math.max(1, (navigator.hardwareConcurrency || 4) - 2), onResult = null } = {}) {
  runBatch.done = 0;
  runBatch.total = jobs.length;
  await Promise.all(MODULES.map((m) => fetch(new URL(m, import.meta.url), { cache: 'reload' })));
  return new Promise((resolve) => {
    const out = new Array(jobs.length);
    if (!jobs.length) return resolve(out);
    let next = 0;
    const n = Math.min(workers, jobs.length);
    for (let k = 0; k < n; k++) {
      const w = new Worker(new URL('./sim-worker.js', import.meta.url), { type: 'module' });
      let current = -1;
      const feed = () => {
        if (next >= jobs.length) return w.terminate();
        current = next++;
        w.postMessage({ id: current, job: jobs[current] });
      };
      const finish = (id, result) => {
        out[id] = { job: jobs[id], ...result };
        onResult?.(id, out[id]);
        if (++runBatch.done === jobs.length) resolve(out);
        feed();
      };
      w.onmessage = (e) => finish(e.data.id, e.data.err ? { err: e.data.err } : e.data.res);
      w.onerror = (e) => { e.preventDefault(); finish(current, { err: e.message || 'worker failed' }); };
      feed();
    }
  });
}

// One line per run: points called right, the calls that were wrong, and
// how the tracker did on bounces.
export function table(results) {
  return results.map((r) => {
    if (r.err) return `${r.job.name || ''} ERROR ${r.err.split('\n')[0]}`;
    const b = r.bounces;
    const bad = r.wrong.map((w) => (w.extra ? `extra:${w.extra.reason}` : w.app ? `${w.sim.reason}->${w.app.reason}` : `missed:${w.sim.reason}`));
    return [
      (r.job.name || '').padEnd(22), String(r.fps).padStart(2), r.theme.split(',')[0].padEnd(11),
      `${r.agree}/${r.simPoints}`.padStart(7), `app ${r.appPoints}`.padStart(7),
      `rally bounces ${b.playFound}/${b.play}`.padStart(19), `all ${b.found}/${b.real}`.padStart(11), `false ${b.falseIn}`.padStart(8),
      `seen ${Math.round((100 * r.counts.seen) / r.counts.frames)}%`.padStart(9), `${(r.ms / 1000).toFixed(0)}s`.padStart(5),
      bad.length ? ' ' + bad.join('; ') : '',
    ].join(' ');
  }).join('\n');
}

const store = (key) => ({
  jobs: () => JSON.parse(localStorage.getItem(`${key}:jobs`) || '[]'),
  get: (i) => JSON.parse(localStorage.getItem(`${key}:${i}`) || 'null'),
  put: (i, r) => localStorage.setItem(`${key}:${i}`, JSON.stringify(r)),
});

// Run the jobs not yet done under this key; jobs, if given, start afresh.
export async function runStored(key, jobs = null, opts = {}) {
  const st = store(key);
  if (jobs) {
    Object.keys(localStorage).filter((k) => k.startsWith(`${key}:`)).forEach((k) => localStorage.removeItem(k));
    localStorage.setItem(`${key}:jobs`, JSON.stringify(jobs));
  }
  const all = st.jobs();
  const todo = all.map((j, i) => i).filter((i) => !st.get(i));
  await runBatch(todo.map((i) => all[i]), { ...opts, onResult: (k, r) => st.put(todo[k], r) });
  return storedResults(key);
}

// What has come in so far under this key (null for runs not done).
export function storedResults(key) {
  const st = store(key);
  return st.jobs().map((j, i) => st.get(i));
}

export function storedTable(key) {
  const res = storedResults(key);
  const done = res.filter(Boolean);
  return `${done.length}/${res.length} done\n` + table(done);
}
