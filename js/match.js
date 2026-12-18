// Match scoring under the ITTF rules: games to 11 (win by 2), serve changes
// every 2 points and every point from 10-10, ends change after each game and
// at 5 points in the last possible game, doubles service order and the
// receiving-order change in the deciding game. 21-point games (serve every 5)
// are kept as a casual option.
//
// Rally mode (cfg.endless) has no games: the points just keep counting, with
// the serve changing every 2 points.
//
// A match is a plain object, so it can be copied for undo and saved as JSON.

export const other = (team) => (team === 'A' ? 'B' : 'A');

export function newMatch(cfg) {
  const c = {
    mode: 'singles',
    target: 11,
    bestOf: 5,
    firstServer: 'A',
    leftTeam: 'A',
    switchEnds: true,
    endless: false,
    names: {},
    ...cfg,
  };
  const f = c.firstServer;
  const r = other(f);
  // Doubles rotation: server = order[i], receiver = order[i + 1].
  const order = c.mode === 'doubles' ? [f + '1', r + '1', f + '2', r + '2'] : null;
  return {
    cfg: c,
    score: { A: 0, B: 0 },
    gamesWon: { A: 0, B: 0 },
    games: [],
    gameFirstServer: f,
    order,
    gameStartOrder: order ? [...order] : null,
    leftTeam: c.leftTeam,
    midSwitched: false,
    over: false,
    winner: null,
    log: [],
  };
}

export const gamesNeeded = (m) => (m.cfg.bestOf + 1) / 2;
const serveRun = (m) => (m.cfg.target === 21 && !m.cfg.endless ? 5 : 2);
// Rally mode keeps this many points in the log (a match keeps them all).
const ENDLESS_LOG = 100;
const halfway = (m) => (m.cfg.target === 21 ? 10 : 5);

// Which serve turn we are in: a run of 2 (or 5) serves each, then one each
// once both players reach target - 1.
export function serveIndex(m) {
  const total = m.score.A + m.score.B;
  const deuceTotal = (m.cfg.target - 1) * 2;
  const run = serveRun(m);
  if (m.cfg.endless || total < deuceTotal) return Math.floor(total / run);
  return Math.floor(deuceTotal / run) + (total - deuceTotal);
}

export function currentServer(m) {
  const idx = serveIndex(m);
  if (m.cfg.mode === 'doubles') {
    const server = m.order[idx % 4];
    const receiver = m.order[(idx + 1) % 4];
    return { team: server[0], player: server, receiver };
  }
  const team = idx % 2 === 0 ? m.gameFirstServer : other(m.gameFirstServer);
  return { team, player: team, receiver: other(team) };
}

export function isDecidingGame(m) {
  if (m.cfg.endless) return false;
  const n = gamesNeeded(m) - 1;
  return m.gamesWon.A === n && m.gamesWon.B === n;
}

export const sideOf = (m, team) => (m.leftTeam === team ? 'L' : 'R');
export const teamOn = (m, side) => (side === 'L' ? m.leftTeam : other(m.leftTeam));

// Returns { match, events }. Events: 'game', 'match', 'switch', 'receiveOrder'.
export function awardPoint(m0, team, reason = '') {
  const m = structuredClone(m0);
  const events = [];
  if (m.over) return { match: m, events };
  m.score[team] += 1;
  m.log.push({ team, reason, score: { ...m.score }, game: m.games.length + 1, at: Date.now() });
  if (m.cfg.endless) {
    if (m.log.length > ENDLESS_LOG) m.log.splice(0, m.log.length - ENDLESS_LOG);
    return { match: m, events };
  }

  const { A, B } = m.score;
  const T = m.cfg.target;
  if ((A >= T || B >= T) && Math.abs(A - B) >= 2) {
    const winner = A > B ? 'A' : 'B';
    m.games.push({ A, B, winner });
    m.gamesWon[winner] += 1;
    events.push({ type: 'game', winner, A, B });
    if (m.gamesWon[winner] >= gamesNeeded(m)) {
      m.over = true;
      m.winner = winner;
      events.push({ type: 'match', winner });
      return { match: m, events };
    }
    // Next game: whoever received first in the last game serves first.
    m.score = { A: 0, B: 0 };
    m.gameFirstServer = other(m.gameFirstServer);
    if (m.order) {
      // The pair serving first picks its server (we take the player who
      // received first); the first receiver is whoever served to them.
      const o = m.gameStartOrder;
      m.order = [o[1], o[0], o[3], o[2]];
      m.gameStartOrder = [...m.order];
    }
    m.midSwitched = false;
    if (m.cfg.switchEnds) {
      m.leftTeam = other(m.leftTeam);
      events.push({ type: 'switch', why: 'game' });
    }
    return { match: m, events };
  }

  // Last possible game: change ends when someone first reaches 5.
  if (isDecidingGame(m) && !m.midSwitched && Math.max(A, B) === halfway(m)) {
    m.midSwitched = true;
    if (m.cfg.switchEnds) {
      m.leftTeam = other(m.leftTeam);
      events.push({ type: 'switch', why: 'deciding' });
    }
    if (m.order) {
      // The receiving pair changes its order of receiving.
      const { receiver } = currentServer(m);
      const t = receiver[0];
      const i = m.order.indexOf(t + '1');
      const j = m.order.indexOf(t + '2');
      [m.order[i], m.order[j]] = [m.order[j], m.order[i]];
      events.push({ type: 'receiveOrder', team: t });
    }
  }
  return { match: m, events };
}

// Big moments: who is one point from the game (and the match), and deuce.
export function moment(m) {
  const res = { gamePoint: null, matchPoint: false, deuce: false };
  if (m.over || m.cfg.endless) return res;
  const T = m.cfg.target;
  for (const t of ['A', 'B']) {
    const mine = m.score[t] + 1;
    if (mine >= T && mine - m.score[other(t)] >= 2) {
      res.gamePoint = t;
      res.matchPoint = m.gamesWon[t] + 1 >= gamesNeeded(m);
    }
  }
  res.deuce = m.score.A === m.score.B && m.score.A >= T - 1;
  return res;
}

// Which serve of the current server's turn this is: 1 of 2, 2 of 2, or 1 of 1
// once both players reach target - 1.
export function serveTurn(m) {
  const total = m.score.A + m.score.B;
  if (!m.cfg.endless && total >= (m.cfg.target - 1) * 2) return { n: 1, of: 1 };
  const run = serveRun(m);
  return { n: (total % run) + 1, of: run };
}

export function teamName(m, team) {
  const n = m.cfg.names || {};
  if (m.cfg.mode === 'doubles') {
    const a = n[team + '1'] || team + '1';
    const b = n[team + '2'] || team + '2';
    return `${a} & ${b}`;
  }
  return n[team] || (team === 'A' ? 'Player A' : 'Player B');
}

export function playerName(m, id) {
  const n = m.cfg.names || {};
  return n[id] || id;
}
