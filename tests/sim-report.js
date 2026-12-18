// Reading the results of simulated matches run with detail: true.
//
//   const { storedResults } = await import('./tests/sim-batch.js');
//   const { wrongCalls, rallies } = await import('./tests/sim-report.js');
//   console.log(wrongCalls(storedResults('key')[0]));

const f2 = (t) => t.toFixed(2);

// Each call the app got wrong, with what happened around it: the real
// bounces (+ found by the tracker, - missed, * after the point was
// decided), the real bat hits, and the hits and net crossings the tracker
// reported.
export function wrongCalls(r, { before = 6 } = {}) {
  const out = [];
  for (const w of r.wrong) {
    const at = w.app?.t ?? w.sim?.t ?? w.extra?.t;
    const t0 = at - before, t1 = at + 0.2;
    const head = w.extra
      ? `extra: app ${w.extra.winner} "${w.extra.reason}" @${f2(w.extra.t)}`
      : w.app
        ? `sim ${w.sim.winner} "${w.sim.reason}" @${f2(w.sim.t)} | app ${w.app.winner} "${w.app.reason}" @${f2(w.app.t)}`
        : `missed: sim ${w.sim.winner} "${w.sim.reason}" @${f2(w.sim.t)}`;
    const a = w.app || w.extra;
    out.push([
      `## ${r.job?.name || ''} ${head}`,
      a?.shots != null ? `  app's rally: ${a.serveSeen ? 'serve seen' : 'serve not seen'}; shots ${a.shots}` : null,
      `  real bounces: ${(r.realBounces || []).filter((b) => b.t > t0 && b.t < t1 && b.phase === 'play').map((b) => `${b.side}${b.found ? '+' : '-'}${b.decided ? '*' : ''}@${f2(b.t)}`).join(' ')}`,
      `  real hits: ${(r.realHits || []).filter((h) => h.t > t0 && h.t < t1).map((h) => `${h.by}@${f2(h.t)}`).join(' ')}`,
      `  tracker: ${(r.marks || []).filter((x) => x.t > t0 && x.t < t1).map((x) => (x.hit ? `hit${x.hit}@${f2(x.t)}` : `>${x.cross}@${f2(x.t)}`)).join(' ')}`,
      `  tracker bounces: ${(r.seenBounces || []).filter((b) => b.t > t0 && b.t < t1 && b.inTable).map((b) => `${b.side}${b.real ? '' : '?'}(${b.state[0]}${b.vx.toFixed(1)})@${f2(b.t)}`).join(' ')}`,
    ].filter(Boolean).join('\n'));
  }
  return out.join('\n');
}

// One line per simulated rally: the referee's state when it was served,
// how soon it went live, the real bounces, the tracker's bounces, and the
// two calls.
export function rallies(r) {
  const out = [];
  const plays = r.phases.filter((p) => p.phase === 'play');
  for (const p of plays) {
    const t0 = p.t;
    const t1 = r.phases.find((q) => q.t > t0 && q.phase !== 'play')?.t ?? Infinity;
    const real = r.realBounces.filter((b) => b.t >= t0 - 0.02 && b.t < t1 && b.phase === 'play');
    const seen = r.seenBounces.filter((b) => b.t >= t0 - 0.3 && b.t < t1 + 0.3 && b.inTable);
    const truth = r.truth.find((e) => e.t >= t0 && e.t < t1 + 3);
    const app = r.app.find((a) => a.t >= t0 - 0.5 && a.t < t1 + 3.5);
    const stateAt = [...r.states].reverse().find((s) => s.t <= t0)?.state;
    const live = r.states.find((s) => s.t >= t0 - 0.3 && s.t < t1 + 1 && s.state === 'live');
    const ok = truth && app && truth.winner === app.winner;
    out.push(`${ok ? 'ok ' : 'BAD'} ${f2(t0).padStart(6)} ${(stateAt || '').padEnd(8)} live ${live ? f2(live.t - t0) : '-   '}` +
      `  real[${real.map((b) => `${b.side}${b.found ? '+' : '-'}${b.decided ? '*' : ''}`).join(' ')}]` +
      `  seen[${seen.map((b) => `${b.side}${b.real ? '' : '?'}(${b.state[0]}${b.vx.toFixed(1)})`).join(' ')}]` +
      `  sim ${truth ? `${truth.winner} ${truth.reason}` : '-'} | app ${app ? `${app.winner} ${app.reason}` : '-'}`);
  }
  return out.join('\n');
}
