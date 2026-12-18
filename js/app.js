import { newMatch, awardPoint, currentServer, sideOf, teamOn, teamName, playerName, other, moment, serveTurn } from './match.js';
import { Referee } from './referee.js';
import { BallTracker, detectTable, pickBallColor, colorContrast } from './vision.js';
import { DemoTable } from './demo.js';
import { orderCorners, polyArea, tableHomographies, applyH, TABLE } from './geometry.js';
import { ReplayBuffer, replayWindow } from './replay.js';
import { ReplayPlayer } from './replay-player.js';
import { rallyText, rallyStats } from './rally.js';
import { mapFrame, drawTable, drawPlacements, prepCanvas } from './shotmap.js';
import { cameraModel, rallySpin, SPIN_FPS } from './spin.js';
import { buildStack, setCard, blankCard } from './board.js';

const $ = (s) => document.querySelector(s);
const store = {
  get(k, d) {
    try { const v = localStorage.getItem('ppc.' + k); return v ? JSON.parse(v) : d; } catch { return d; }
  },
  set(k, v) {
    try { v == null ? localStorage.removeItem('ppc.' + k) : localStorage.setItem('ppc.' + k, JSON.stringify(v)); } catch {}
  },
};

const DEFAULTS = {
  play: 'match', mode: 'singles', names: {}, target: 11, bestOf: 5, firstServer: 'A', leftTeam: 'A',
  switchEnds: true, voice: true, rallyTimeout: 2.2, diagonal: true, tolerance: 0.5, sensitivity: 0.5,
  view: 'board', // while scoring: 'board' (the scoreboard) or 'camera'
};
const BALLS = { white: [246, 246, 240], orange: [255, 132, 30] };
const settings = { ...DEFAULTS, ...store.get('settings', {}) };
settings.names = { ...(settings.names || {}) };
let calib = store.get('calib', null); // { corners (0-1), ball, ballKind, table }

const S = {
  match: null, history: [], source: null, stream: null, demo: null,
  calibrating: false, tool: 'table', auto: true,
  trail: [], marks: [], ball: null, blobs: [],
  procW: 0, procH: 0, vw: 0, vh: 0, drag: null,
  bannerOpen: false, demoCalls: [], demoEnded: null, stats: { agree: 0, disagree: 0, missed: 0 },
  lastFrameTime: -1, frames: 0, steadyFps: 0,
  replay: null, replayPending: null, replayOpen: false, replayHeld: false,
  rallies: [], // this match's rallies, for the shot maps
  // After a game, or when the players change ends, the board stays as it was
  // (the game's last score, each player still at their end) until the slate
  // is closed: { score, ends }.
  held: null,
  dealt: false, // the board's cards have come in over the top
  view: 'board',
};

const video = $('#video');
const overlay = $('#overlay');
const octx = overlay.getContext('2d');
const proc = document.createElement('canvas');
const pctx = proc.getContext('2d', { willReadFrequently: true });
const maskCanvas = document.createElement('canvas');
const mctx = maskCanvas.getContext('2d');
const tracker = new BallTracker();
const referee = new Referee({
  rallyTimeout: settings.rallyTimeout,
  onPoint: (side, reason, rally) => award(teamOn(S.match, side), reason, side, rally),
  onChange: () => renderStatus(),
});
const now = () => performance.now() / 1000;
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const replays = new ReplayBuffer();
const player = new ReplayPlayer($('#replay'), { onClose: onReplayClosed, reduceMotion });

// Broadcast colours, shared with the CSS.
const ORANGE = '#ff7a12';
const orange = (a) => `rgba(255,122,18,${a})`;
const RED = '#d71e28';

// =============================================================== setup ===

const form = $('#form');

function renderForm() {
  form.classList.toggle('form-doubles', settings.mode === 'doubles');
  form.classList.toggle('form-singles', settings.mode !== 'doubles');
  form.classList.toggle('form-rally', settings.play === 'rally');
  form.classList.toggle('form-match', settings.play !== 'rally');
  for (const seg of form.querySelectorAll('.seg')) {
    const v = String(settings[seg.dataset.name]);
    for (const b of seg.children) b.classList.toggle('on', b.value === v);
  }
  for (const id of ['A', 'B', 'A1', 'A2', 'B1', 'B2']) form.elements[id].value = settings.names[id] || '';
  form.elements.switchEnds.checked = settings.switchEnds;
  form.elements.voice.checked = settings.voice;
  form.elements.diagonal.checked = settings.diagonal;
  form.elements.rallyTimeout.value = settings.rallyTimeout;
  $('#timeoutVal').textContent = `${Number(settings.rallyTimeout).toFixed(1)} s`;
  const saved = store.get('match', null);
  const r = $('#resume');
  if (saved && !saved.over) {
    const g = saved.gamesWon;
    const score = `${teamName(saved, 'A')} ${saved.score.A}–${saved.score.B} ${teamName(saved, 'B')}`;
    r.hidden = false;
    r.innerHTML = saved.cfg.endless ? '<b>Rally mode in progress</b>' : '<b>Match in progress</b>';
    r.append(saved.cfg.endless ? `Resume ${score}` : `Resume ${score}, games ${g.A}–${g.B}`);
  } else r.hidden = true;
  renderHero();
}

// The scoreboard at the top of setup is the one these settings give: the
// names on their ends, games or no games. Tap a card and it flips.
const hero = $('#hero');
const heroStacks = [...hero.querySelectorAll('.stack')]; // big left, games left, games right, big right
const heroVals = [10, 1, 1, 9];
heroStacks.forEach((el, i) => {
  buildStack(el);
  setCard(el, heroVals[i]);
  const most = el.classList.contains('small') ? 4 : 30;
  (el.classList.contains('big') ? el.closest('.side') : el).addEventListener('click', () => {
    heroVals[i] = heroVals[i] >= most ? 0 : heroVals[i] + 1;
    setCard(el, heroVals[i], { animate: true });
  });
});
// One flip when the page opens, to show how the cards turn.
setTimeout(() => { heroVals[0] = 11; setCard(heroStacks[0], 11, { animate: true }); }, 700);

function renderHero() {
  const rally = settings.play === 'rally';
  const single = settings.bestOf === 1;
  hero.classList.toggle('no-games', rally || single);
  const asMatch = { cfg: { mode: settings.mode, names: settings.names } };
  const left = settings.leftTeam === 'B' ? 'B' : 'A';
  for (const [side, team] of [['L', left], ['R', other(left)]]) {
    const el = hero.querySelector(`.side.${side}`);
    el.classList.toggle('team-b', team === 'B');
    el.querySelector('.name').textContent = teamName(asMatch, team);
  }
  const [title, sub] = hero.querySelector('.center-label').children;
  title.textContent = rally ? 'Rally mode' : single ? 'One game' : 'Game 3';
  sub.textContent = rally ? 'Points never end' : single ? '' : `Best of ${settings.bestOf}`;
}

form.addEventListener('click', (e) => {
  const b = e.target.closest('.seg button');
  if (!b) return;
  const name = b.parentElement.dataset.name;
  settings[name] = ['target', 'bestOf'].includes(name) ? Number(b.value) : b.value;
  saveSettings();
});
form.addEventListener('input', (e) => {
  const el = e.target;
  if (['A', 'B', 'A1', 'A2', 'B1', 'B2'].includes(el.name)) settings.names[el.name] = el.value.trim();
  else if (el.type === 'checkbox') settings[el.name] = el.checked;
  else if (el.name === 'rallyTimeout') settings.rallyTimeout = Number(el.value);
  saveSettings(el.type !== 'text');
});
form.addEventListener('submit', (e) => e.preventDefault());

function saveSettings(rerender = true) {
  store.set('settings', settings);
  referee.rallyTimeout = settings.rallyTimeout;
  if (rerender) renderForm();
}

function freshMatch() {
  const first = settings.firstServer === 'toss' ? (Math.random() < 0.5 ? 'A' : 'B') : settings.firstServer;
  S.match = newMatch({
    mode: settings.mode, target: settings.target, bestOf: settings.bestOf,
    firstServer: first, leftTeam: settings.leftTeam, switchEnds: settings.switchEnds,
    endless: settings.play === 'rally', names: { ...settings.names },
  });
  S.history = [];
  S.rallies = [];
  saveMatch();
}

$('#startCam').onclick = () => { freshMatch(); enterStage('camera'); };
$('#startDemo').onclick = () => { freshMatch(); enterStage('demo'); };
$('#fileIn').onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) { freshMatch(); enterStage('file', f); }
};
$('#resume').onclick = () => {
  S.match = store.get('match', null);
  S.history = [];
  S.rallies = [];
  enterStage('camera');
};

// =============================================================== stage ===

async function enterStage(source, file) {
  unlockSpeech();
  S.source = source;
  S.demoCalls = [];
  S.demoEnded = null;
  S.stats = { agree: 0, disagree: 0, missed: 0 };
  resetReplays();
  $('#setup').hidden = true;
  $('#stage').hidden = false;
  $('#demoBadge').hidden = source !== 'demo';
  for (const el of document.querySelectorAll('#stand .side')) delete el.dataset.team;
  S.held = null;
  hideNote();
  blankBoard();
  setView(settings.view);
  renderHud();
  setStatus(source === 'file' ? 'Loading the video' : 'Starting the camera', '');
  keepAwake();
  try {
    if (source === 'camera') {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('insecure');
      S.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 }, height: { ideal: 720 },
          frameRate: { ideal: 60, max: 60 },
        },
      });
      video.srcObject = S.stream;
    } else if (source === 'demo') {
      S.demo = new DemoTable({
        getServerSide: () => sideOf(S.match, currentServer(S.match).team),
        isReady: () => referee.state === 'ready' && !S.bannerOpen,
        isHeld: () => S.replayOpen,
        // No serves once the match is won, or while the view is being set up.
        mayServe: () => !S.match?.over && !S.calibrating,
        onPoint: (e) => simEnded(e),
      });
      video.srcObject = S.demo.start();
    } else {
      video.srcObject = null;
      video.src = URL.createObjectURL(file);
      video.loop = true;
    }
    await video.play().catch(() => {});
    await waitForVideo();
  } catch (err) {
    console.error(err);
    showCameraError(err);
    return;
  }
  setupProc();
  startLoops();
  if (source === 'demo') {
    await calibrateDemo();
  } else {
    openCalib();
  }
}

function waitForVideo() {
  return new Promise((res, rej) => {
    const t0 = Date.now();
    const check = () => {
      if (video.videoWidth && video.readyState >= 2) return res();
      if (Date.now() - t0 > 8000) return rej(new Error('no video'));
      setTimeout(check, 50);
    };
    check();
  });
}

function showCameraError(err) {
  const insecure = err.message === 'insecure' || err.name === 'SecurityError';
  const denied = err.name === 'NotAllowedError';
  const msg = insecure
    ? 'The camera only works when the app is opened over https (or on localhost).'
    : denied
      ? 'Camera permission was turned down. Allow the camera for this site in your browser settings, then try again.'
      : 'Could not start the camera on this device.';
  banner('Camera unavailable', msg, [['Back', leaveStage]]);
}

function leaveStage() {
  if (player.isOpen) { S.replayHeld = false; player.close(); }
  resetReplays();
  if ('restoreCalib' in S) { calib = S.restoreCalib; delete S.restoreCalib; }
  S.held = null; // nothing to put back on a board that's going away
  closeBanner();
  S.stream?.getTracks().forEach((t) => t.stop());
  S.stream = null;
  S.demo?.stop();
  S.demo = null;
  video.pause();
  video.removeAttribute('src');
  video.srcObject = null;
  referee.pause();
  if (S.tool === 'corners') endCorners();
  S.calibrating = false;
  hideNote();
  $('#calib').hidden = true;
  $('#stage').classList.remove('calibrating');
  $('#stage').hidden = true;
  $('#setup').hidden = false;
  releaseAwake();
  renderForm();
}
$('#btnExit').onclick = leaveStage;

function setupProc() {
  S.vw = video.videoWidth;
  S.vh = video.videoHeight;
  S.procW = Math.min(480, S.vw);
  S.procH = Math.round((S.procW * S.vh) / S.vw);
  proc.width = S.procW;
  proc.height = S.procH;
  configureTracker();
}

function cornersPx() {
  if (!calib?.corners) return null;
  const c = {};
  for (const k of ['nl', 'nr', 'fr', 'fl']) c[k] = [calib.corners[k][0] * S.procW, calib.corners[k][1] * S.procH];
  return c;
}

function configureTracker() {
  const corners = cornersPx();
  if (!corners || !calib.ball || !S.procW) { tracker.ready = false; return; }
  tracker.setup({
    procW: S.procW, procH: S.procH, corners, ballRGB: calib.ball,
    tolerance: settings.tolerance, sensitivity: settings.sensitivity,
  });
  maskCanvas.width = tracker.roi.w;
  maskCanvas.height = tracker.roi.h;
  S.trail = [];
  // Where the camera is, worked out from the table's corners: the spin
  // estimates fit the ball's flight in 3D through it.
  S.cam = tracker.ready ? cameraModel(tracker.H.toImage, S.procW, S.procH) : null;
}

// ================================================================ loops ===

let loopsRunning = false;
function startLoops() {
  if (loopsRunning) return;
  loopsRunning = true;
  const hasRVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
  const onFrame = () => {
    if ($('#stage').hidden) { loopsRunning = false; return; }
    processFrame();
    if (hasRVFC) video.requestVideoFrameCallback(onFrame);
  };
  if (hasRVFC) video.requestVideoFrameCallback(onFrame);
  let lastVT = -1;
  const draw = () => {
    if ($('#stage').hidden) return;
    if (!hasRVFC && video.currentTime !== lastVT) {
      lastVT = video.currentTime;
      processFrame();
    }
    if (!S.calibrating && S.match) referee.tick(now());
    // The camera picture only shows in the camera view and while setting up.
    if (!S.replayOpen && (S.calibrating || S.view === 'camera')) drawOverlay();
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}

function processFrame() {
  if (!video.videoWidth || video.readyState < 2) return;
  if (video.videoWidth !== S.vw || video.videoHeight !== S.vh) setupProc();
  const t = now();
  S.lastFrameTime = t;
  S.frames++; // for the frame rate in the setup sheet
  pctx.drawImage(video, 0, 0, S.procW, S.procH);
  const res = tracker.ready ? trackFrame(t) : null;
  // Instant replay: keep this frame and where the ball was in it.
  replays.capture(video, t);
  replays.note(t, res?.ball, res?.events, S.procW, S.procH);
  if (S.replayPending && t >= S.replayPending.readyAt) finishReplay();
}

function trackFrame(t) {
  const r = tracker.roi;
  const res = tracker.process(pctx.getImageData(r.x, r.y, r.w, r.h), t);
  watchShake(t);
  S.ball = res.ball;
  S.blobs = res.blobs;
  if (res.ball) S.trail.push({ x: res.ball.x, y: res.ball.y, t });
  while (S.trail.length && t - S.trail[0].t > 0.45) S.trail.shift();
  for (const ev of res.events) {
    if (ev.type === 'bounce') {
      S.marks.push({ kind: ev.inTable ? 'in' : 'out', x: ev.x, y: ev.y, t });
      if (!S.calibrating && S.auto) {
        referee.onEvent(ev);
        if (referee.state === 'live') renderStatus(); // the shot count
      }
    } else if (ev.type === 'hit') {
      S.marks.push({ kind: 'hit', x: ev.x, y: ev.y, t });
      if (!S.calibrating && S.auto) referee.onEvent(ev);
    } else if (ev.type === 'cross') {
      if (!S.calibrating && S.auto) referee.onEvent(ev);
    }
  }
  while (S.marks.length && t - S.marks[0].t > 2.5) S.marks.shift();
  if ($('#showMask').checked && S.calibrating) paintMask();
  return res;
}

function paintMask() {
  const { w, h } = tracker.roi;
  const img = mctx.createImageData(w, h);
  const m = tracker.mask;
  for (let p = 0; p < w * h; p++) {
    if (m[p]) {
      const i = p * 4;
      img.data[i] = 255; img.data[i + 1] = 122; img.data[i + 2] = 18; img.data[i + 3] = 255;
    }
  }
  mctx.putImageData(img, 0, 0);
}

// The corners tapped so far, numbered, joined in the order they were tapped,
// and a cross-hair where the finger is.
function drawCornerTaps(c, rect) {
  const pts = S.cornerTaps.map(([x, y]) => toScreen(rect, x * S.procW, y * S.procH));
  if (S.press) pts.push([S.press.x, S.press.y]);
  // The outline goes round the shape, whatever order the corners came in.
  const cx = pts.reduce((a, p) => a + p[0], 0) / (pts.length || 1);
  const cy = pts.reduce((a, p) => a + p[1], 0) / (pts.length || 1);
  const ring = pts.length > 2 ? [...pts].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx)) : pts;
  c.lineWidth = 2;
  c.strokeStyle = 'rgba(255,255,255,.75)';
  c.setLineDash([6, 5]);
  c.beginPath();
  ring.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  if (ring.length > 2) c.closePath();
  c.stroke();
  c.setLineDash([]);
  c.font = 'italic 800 13px Archivo, "Helvetica Neue", Arial, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  S.cornerTaps.forEach((_, i) => {
    const [x, y] = pts[i];
    c.fillStyle = '#fff';
    c.strokeStyle = 'rgba(0,0,0,.6)';
    c.lineWidth = 2;
    c.beginPath();
    c.arc(x, y, 9, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.fillStyle = '#000';
    c.fillText(String(i + 1), x, y + 0.5);
  });
  if (S.press) {
    const { x, y } = S.press;
    c.strokeStyle = ORANGE;
    c.lineWidth = 2.5;
    c.beginPath();
    c.arc(x, y, 14, 0, Math.PI * 2);
    c.stroke();
  }
}

// Where the video is drawn on screen (object-fit: contain).
function videoRect() {
  const W = overlay.clientWidth, H = overlay.clientHeight;
  if (!S.vw) return { x: 0, y: 0, w: W, h: H };
  const s = Math.min(W / S.vw, H / S.vh);
  const w = S.vw * s, h = S.vh * s;
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}
const toScreen = (rect, x, y) => [rect.x + (x / S.procW) * rect.w, rect.y + (y / S.procH) * rect.h];
const toProc = (rect, sx, sy) => [((sx - rect.x) / rect.w) * S.procW, ((sy - rect.y) / rect.h) * S.procH];

function drawOverlay() {
  const dpr = window.devicePixelRatio || 1;
  const W = overlay.clientWidth, H = overlay.clientHeight;
  if (overlay.width !== Math.round(W * dpr) || overlay.height !== Math.round(H * dpr)) {
    overlay.width = Math.round(W * dpr);
    overlay.height = Math.round(H * dpr);
  }
  const c = octx;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, W, H);
  if (!S.procW) return;
  const rect = videoRect();
  const k = rect.w / S.procW;
  const corners = cornersPx();
  const t = now();

  if (S.calibrating && tracker.ready && $('#showMask').checked) {
    const r = tracker.roi;
    const [x, y] = toScreen(rect, r.x, r.y);
    c.globalAlpha = 0.9;
    c.imageSmoothingEnabled = false;
    c.drawImage(maskCanvas, x, y, r.w * k, r.h * k);
    c.globalAlpha = 1;
  }

  if (S.tool === 'corners') {
    drawCornerTaps(c, rect);
  } else if (corners) {
    const q = ['nl', 'nr', 'fr', 'fl'].map((n) => toScreen(rect, ...corners[n]));
    c.lineWidth = S.calibrating ? 2.5 : 1.5;
    c.strokeStyle = S.calibrating ? '#fff' : 'rgba(255,255,255,.32)';
    c.beginPath();
    q.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
    c.stroke();
    if (tracker.ready) {
      const [a, b] = tracker.net.map((p) => toScreen(rect, ...p));
      // The net plane, extended upward (the camera is level with the net).
      const up = tracker.roi.y;
      const top = toScreen(rect, 0, up)[1];
      const f = (top - a[1]) / (b[1] - a[1] || 1e-6);
      c.setLineDash([6, 6]);
      c.strokeStyle = 'rgba(255,255,255,.45)';
      c.beginPath();
      c.moveTo(a[0], a[1]);
      c.lineTo(a[0] + (b[0] - a[0]) * f, top);
      c.stroke();
      c.setLineDash([]);
      if (S.calibrating) {
        const r = tracker.roi;
        const [x, y] = toScreen(rect, r.x, r.y);
        c.strokeStyle = 'rgba(255,255,255,.18)';
        c.strokeRect(x, y, r.w * k, r.h * k);
      }
    }
    if (S.calibrating) {
      for (const [x, y] of q) {
        c.fillStyle = 'rgba(15,61,115,.8)';
        c.strokeStyle = '#fff';
        c.lineWidth = 2.5;
        c.beginPath();
        c.arc(x, y, 13, 0, Math.PI * 2);
        c.fill();
        c.stroke();
        c.fillStyle = ORANGE;
        c.beginPath();
        c.arc(x, y, 3, 0, Math.PI * 2);
        c.fill();
      }
    }
  }

  // Ball trail and current position
  if (S.trail.length > 1) {
    c.lineWidth = 3;
    c.lineCap = 'round';
    for (let i = 1; i < S.trail.length; i++) {
      const a = S.trail[i - 1], b = S.trail[i];
      if (b.t - a.t > 0.12) continue;
      c.strokeStyle = orange(0.2 + 0.7 * (1 - (t - b.t) / 0.45));
      c.beginPath();
      c.moveTo(...toScreen(rect, a.x, a.y));
      c.lineTo(...toScreen(rect, b.x, b.y));
      c.stroke();
    }
  }
  if (S.ball && t - S.lastFrameTime < 0.2) {
    const [x, y] = toScreen(rect, S.ball.x, S.ball.y);
    c.strokeStyle = ORANGE;
    c.lineWidth = 3;
    c.beginPath();
    c.arc(x, y, Math.max(10, tracker.D * k * 1.4), 0, Math.PI * 2);
    c.stroke();
  }
  // Bounce marks
  for (const m of S.marks) {
    const age = (t - m.t) / 2.5;
    const [x, y] = toScreen(rect, m.x, m.y);
    c.globalAlpha = Math.max(0, 1 - age);
    if (m.kind === 'hit') {
      c.strokeStyle = '#fff';
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(x - 5, y - 5); c.lineTo(x + 5, y + 5);
      c.moveTo(x + 5, y - 5); c.lineTo(x - 5, y + 5);
      c.stroke();
    } else {
      const col = m.kind === 'in' ? ORANGE : RED;
      c.fillStyle = col;
      c.strokeStyle = '#fff';
      c.lineWidth = 1.5;
      c.beginPath();
      c.arc(x, y, 5, 0, Math.PI * 2);
      c.fill();
      c.stroke();
      // A ring spreads out from the bounce (held still when motion is reduced).
      c.strokeStyle = col;
      c.lineWidth = 2;
      c.beginPath();
      c.arc(x, y, reduceMotion.matches ? 10 : 6 + age * 22, 0, Math.PI * 2);
      c.stroke();
    }
    c.globalAlpha = 1;
  }
}

// ============================================================ scoring ===

// The scoreboard's cards (and the small ones beside the camera picture).
for (const el of document.querySelectorAll('#stage .stack')) buildStack(el);

// The board starts with blank cards; the numbers come in over the top once
// the view is set up and scoring starts.
function blankBoard() {
  S.dealt = false;
  for (const el of document.querySelectorAll('#stand .stack')) blankCard(el);
}
function dealIn() {
  if (S.dealt) return renderHud();
  S.dealt = true;
  renderHud({ animate: true, deal: true });
}

// The scoreboard, or the camera picture with the score down its sides.
function setView(v) {
  S.view = v === 'camera' ? 'camera' : 'board';
  if (settings.view !== S.view) {
    settings.view = S.view;
    store.set('settings', settings);
  }
  $('#stage').classList.toggle('view-camera', S.view === 'camera');
  // The key says where it goes.
  $('#btnView span').textContent = S.view === 'camera' ? 'Scoreboard' : 'Camera';
}
$('#btnView').onclick = () => setView(S.view === 'camera' ? 'board' : 'camera');

function award(team, reason, autoSide, rally = null) {
  if (!S.match || S.match.over) return;
  const prevServer = currentServer(S.match);
  // Which end each team was at, and which game, before the ends change.
  const ends = { L: teamOn(S.match, 'L'), R: teamOn(S.match, 'R') };
  const game = S.match.games.length;
  // A point given by hand keeps whatever the camera saw of the rally.
  if (!autoSide) rally = referee.takeRally(now(), 'Manual');
  S.history.push(S.match);
  if (S.history.length > 300) S.history.shift();
  const { match, events } = awardPoint(S.match, team, reason);
  S.match = match;
  if (rally) {
    Object.assign(rally, { ends, game, after: match });
    addSpin(rally);
    S.rallies.push(rally);
    if (match.cfg.endless) {
      // Rally mode never ends, so only recent rallies are kept. The longest
      // goes on the match itself, so Undo and Resume keep it right.
      match.longest = Math.max(match.longest || 0, rally.length);
      if (S.rallies.length > 100) S.rallies.shift();
    }
  }
  saveMatch();
  queueReplay(team, reason, autoSide, rally);
  if (!autoSide) referee.interrupt(now());
  syncServer();
  // A won game stays up on the cards (11, say), and the players stay at
  // their ends, until the slate is closed: the winning card flips first.
  const gameEnd = events.find((e) => e.type === 'game');
  if (gameEnd || events.some((e) => e.type === 'switch')) {
    S.held = { score: gameEnd ? { A: gameEnd.A, B: gameEnd.B } : null, ends };
  }
  renderHud({ animate: true });
  if (autoSide && S.source === 'demo') compareDemo(autoSide);
  // The slates cover game and match ends; the note in the bar everything else.
  if (!events.some((e) => ['game', 'match', 'switch', 'receiveOrder'].includes(e.type))) {
    pointNote(`Point to ${teamName(match, team)}.`, reasonText(match, team, reason), rally);
  } else hideNote();
  announce(team, prevServer, events);
  handleEvents(team, events);
}

// Spin estimates for each landing of the rally, from the path the replay
// buffer kept. They need the camera worked out from the table's corners.
function addSpin(rally) {
  if (!S.cam || !rally.shots.length || rally.shots.some((s) => s.spin)) return;
  try {
    rallySpin(rally, { track: replays.track, events: replays.events, cam: S.cam, w: S.procW, h: S.procH });
  } catch (err) {
    console.warn('Spin estimate failed', err);
  }
}

// Plain-language reason, said about the player who lost the point.
function reasonText(m, team, reason) {
  const loser = teamName(m, other(team));
  switch (reason) {
    case 'Ball bounced twice': return `Two bounces on ${loser}'s side.`;
    case 'No return': return `No good return from ${loser}.`;
    case 'Serve fault': return `Serve fault by ${loser}.`;
    case 'Serve not diagonal': return `${loser}'s serve didn't go diagonally.`;
    case 'Serve not from right half': return `${loser} served from the wrong half.`;
    case 'Manual': return 'Added by hand.';
    default: return reason || '';
  }
}

// After a point, who won it and why takes the status's place in the bar until
// the next rally starts (the spin and the shot map are in the replay).
let noteTimer;
function pointNote(title, detail, rally = null) {
  const el = $('#note');
  const b = document.createElement('b');
  b.textContent = title;
  const span = document.createElement('span');
  span.textContent = ` ${detail}${rally && rally.length > 1 ? ` ${rallyText(rally.length)}.` : ''}`;
  el.replaceChildren(b, span);
  el.hidden = false;
  $('#status').hidden = true;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(hideNote, 6000);
}
function hideNote() {
  clearTimeout(noteTimer);
  $('#note').hidden = true;
  $('#status').hidden = false;
}

// ========================================================== shot maps ===

const hasLandings = (r) => !!r && (r.shots.length > 0 || !!r.fault);

// The end-of-game slate: every landing in those rallies, and how long they went.
function slateMap(rallies) {
  const box = $('#banner .slate-map-box');
  const cv = $('#banner .slate-map');
  const stats = $('#banner .slate-stats');
  const used = rallies.filter(hasLandings);
  box.hidden = !used.length;
  $('#banner .slate-table').classList.toggle('with-map', used.length > 0);
  $('#banner').classList.toggle('with-map', used.length > 0);
  const st = rallyStats(rallies);
  stats.hidden = !st;
  if (st) {
    const avg = Math.round(st.average * 10) / 10;
    stats.textContent = `Longest rally: ${st.longest} shots. Average: ${avg}, over ${st.count} tracked ${st.count === 1 ? 'rally' : 'rallies'}.`;
  }
  if (!used.length) return;
  requestAnimationFrame(() => {
    const { g, box: b } = prepCanvas(cv);
    if (!b.w) return;
    const left = S.held?.ends.L || teamOn(S.match, 'L'); // as the board shows them
    const f = mapFrame(b, 0.06);
    drawTable(g, f, { L: left, R: other(left) });
    drawPlacements(g, f, used, left);
  });
}

function handleEvents(team, events) {
  const m = S.match;
  const name = teamName(m, team);
  const ev = (type) => events.find((e) => e.type === type);
  if (ev('match')) {
    referee.pause();
    banner(`${name} ${m.cfg.mode === 'doubles' ? 'win' : 'wins'} the match`,
      `Game by game, ${teamName(m, 'A')} first: ${m.games.map((x) => `${x.A}–${x.B}`).join(', ')}`, [
        ['New match', () => { closeBanner(); freshMatch(); syncServer(); renderHud({ animate: true }); resumeAuto(); }],
        ...replayAction(),
        ['Done', leaveStage],
      ], { games: true, rallies: S.rallies, after: 900 });
    store.set('match', null);
    return;
  }
  const game = ev('game');
  const sw = ev('switch');
  if (game) {
    referee.pause();
    const s = currentServer(m);
    banner(`Game to ${name}, ${Math.max(game.A, game.B)}–${Math.min(game.A, game.B)}`,
      `${sw ? 'Change ends. ' : ''}${serverName(m, s)} serves first in game ${m.games.length + 1}.`,
      [[`Start game ${m.games.length + 1}`, () => { closeBanner(); resumeAuto(); }], ...replayAction()],
      { games: true, rallies: S.rallies.filter((r) => r.game === m.games.length - 1), after: 900 });
  } else if (sw || ev('receiveOrder')) {
    referee.pause();
    const recv = ev('receiveOrder') ? ' The receiving pair swaps who receives.' : '';
    banner('Change ends', `First to ${m.cfg.target === 21 ? 10 : 5} in the last game.${recv}`,
      [['Carry on', () => { closeBanner(); resumeAuto(); }], ...replayAction()], { after: 700 });
  }
}

const serverName = (m, s) => (m.cfg.mode === 'doubles' ? playerName(m, s.player) : teamName(m, s.team));

function syncServer() {
  if (!S.match) return;
  referee.setServer(sideOf(S.match, currentServer(S.match).team));
  referee.diagonal = S.match.cfg.mode === 'doubles' && settings.diagonal;
}

function saveMatch() {
  store.set('match', S.match);
}

// animate: cards whose number changed flip over (up for a point, back for
// an undo or a new game). deal: the cards come in one after another, as the
// board first shows.
function renderHud({ animate = false, deal = false } = {}) {
  const m = S.match;
  if (!m) return;
  const s = currentServer(m);
  const mo = moment(m);
  const turn = serveTurn(m);
  const noGames = m.cfg.bestOf === 1 || m.cfg.endless;
  $('#stand').classList.toggle('no-games', noGames);
  // A finished game's score stays up until the next game starts.
  const shown = S.held?.score || m.score;
  const said = [];
  for (const side of ['L', 'R']) {
    const el = side === 'L' ? $('#sideL') : $('#sideR');
    const team = S.held?.ends[side] || teamOn(m, side);
    const swapped = !!el.dataset.team && el.dataset.team !== team;
    el.dataset.team = team;
    el.classList.toggle('team-b', team === 'B');
    const name = teamName(m, team);
    el.querySelector('.name').textContent = name;
    el.setAttribute('aria-label', `${name}, ${shown[team]} points. Tap to add a point.`);
    said.push(`${name} ${shown[team]}`);
    // Swapping ends slides the cards across rather than flipping them.
    const flip = animate && !swapped;
    if (S.dealt) {
      const wait = deal ? (side === 'L' ? 0 : 330) : 0;
      setCard(el.querySelector('.stack'), shown[team], { animate: flip, delay: wait });
      setCard($(side === 'L' ? '#gamesL' : '#gamesR'), m.gamesWon[team], { animate: flip, delay: wait + 110 });
    }

    const serving = s.team === team && !m.over && !S.held?.score;
    el.classList.toggle('serving', serving);
    if (serving) {
      const count = turn.of > 1 ? `serve ${turn.n} of ${turn.of}` : 'serve';
      const who = m.cfg.mode === 'doubles' ? `${playerName(m, s.player)}, ${count}` : count;
      el.querySelector('.serve span').textContent = who[0].toUpperCase() + who.slice(1);
    }
    const tag = el.querySelector('.moment');
    const label = mo.gamePoint === team ? (mo.matchPoint ? 'Match point' : 'Game point') : '';
    if (tag.textContent !== label) {
      tag.textContent = label;
      tag.classList.remove('show');
      if (label) { void tag.offsetWidth; tag.classList.add('show'); }
      tag.classList.toggle('match', mo.matchPoint && !!label);
    }
    if (swapped && !reduceMotion.matches) {
      el.classList.remove('swap');
      void el.offsetWidth;
      el.classList.add('swap');
    }

    // The camera view's columns.
    const mini = $(side === 'L' ? '#miniL' : '#miniR');
    mini.querySelector('.name').textContent = name;
    setCard(mini.querySelector('.stack'), shown[team], { animate: flip && S.view === 'camera' });
    mini.querySelector('.mini-games').textContent = noGames ? '' : `Games ${m.gamesWon[team]}`;
    mini.classList.toggle('serving', serving);
  }
  const single = m.cfg.bestOf === 1;
  if (m.cfg.endless) {
    $('#gameNo').textContent = 'Rally mode';
    $('#bestOf').textContent = m.longest ? `Longest rally ${m.longest}` : '';
  } else {
    const done = S.held?.score ? 1 : 0; // the game just won is still up
    $('#gameNo').textContent = m.over ? 'Final' : single ? 'One game' : `Game ${m.games.length + 1 - done}`;
    $('#bestOf').textContent = single ? '' : `Best of ${m.cfg.bestOf}`;
  }
  $('#deuce').hidden = !mo.deuce || !!S.held?.score;
  const text = said.join(', ');
  if ($('#scoreText').textContent !== text) $('#scoreText').textContent = text;
  renderStatus();
}

function renderStatus() {
  if (!S.match) return;
  if (S.calibrating) return setStatus('Setting up the view', '');
  const m = S.match;
  if (m.over) return setStatus('Match over', 'paused');
  const s = currentServer(m);
  const who = m.cfg.mode === 'doubles'
    ? `${playerName(m, s.player)} serves to ${playerName(m, s.receiver)}`
    : `${teamName(m, s.team)} to serve`;
  if (!S.auto) return setStatus(`Scoring by hand. ${who}`, 'paused');
  if (!tracker.ready) return setStatus('Set up the view to score automatically', 'paused');
  switch (referee.state) {
    case 'ready': return setStatus(who, 'ready');
    case 'live': {
      if (!$('#note').hidden) hideNote(); // the next rally is on
      const n = referee.shotsIn;
      return setStatus(n ? `Rally: ${n} ${n === 1 ? 'shot' : 'shots'}` : 'Rally', 'live');
    }
    case 'cooldown': return setStatus(m.cfg.mode === 'doubles' ? `Next, ${who}` : `${teamName(m, s.team)} serves next`, '');
    default: return setStatus(`Paused. ${who}`, 'paused');
  }
}

function setStatus(text, cls) {
  const el = $('#status');
  el.className = 'state ' + cls;
  el.querySelector('span').textContent = text;
}

let toastTimer;
function toast(text, ms = 2600) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), ms);
}

// Full-width slate. opts.games shows each end's games won, split by the net;
// opts.after waits that many milliseconds first, so the cards can be seen
// flipping (play is held from the start).
let bannerTimer, slateTimer;
function banner(title, text, actions, opts = {}) {
  S.bannerOpen = true;
  clearTimeout(bannerTimer);
  clearTimeout(slateTimer);
  if (opts.after) slateTimer = setTimeout(() => showSlate(title, text, actions, opts), opts.after);
  else showSlate(title, text, actions, opts);
}
function showSlate(title, text, actions, opts) {
  const b = $('#banner');
  b.querySelector('h2').textContent = title;
  b.querySelector('p').textContent = text;
  const table = b.querySelector('.slate-table');
  table.hidden = !(opts.games && S.match);
  b.querySelector('.slate-map-box').hidden = true;
  b.querySelector('.slate-stats').hidden = true;
  table.classList.remove('with-map');
  b.classList.remove('with-map');
  if (opts.rallies && S.match) slateMap(opts.rallies);
  if (opts.games && S.match) {
    // The players are where the board behind shows them until they move.
    for (const [side, cls] of [['L', '.l'], ['R', '.r']]) {
      const team = S.held?.ends[side] || teamOn(S.match, side);
      const half = table.querySelector(cls);
      half.classList.toggle('team-b', team === 'B');
      half.querySelector('.nm').textContent = teamName(S.match, team);
      half.querySelector('.gw').textContent = S.match.gamesWon[team];
    }
  }
  const box = b.querySelector('.banner-actions');
  box.replaceChildren();
  actions.forEach(([label, fn], i) => {
    const btn = document.createElement('button');
    btn.textContent = label;
    if (i === 0) btn.className = 'primary';
    btn.onclick = fn;
    box.append(btn);
  });
  // Restart the opening animation.
  const band = b.querySelector('.slate-band');
  band.style.animation = 'none';
  void band.offsetWidth;
  band.style.animation = '';
  b.hidden = false;
  // The demo carries on by itself (after any replay being watched), leaving
  // longer to look at a shot map.
  if (S.source === 'demo' && S.match && !S.match.over) {
    const go = () => {
      if (S.replayOpen) bannerTimer = setTimeout(go, 1000);
      else actions[0][1]();
    };
    bannerTimer = setTimeout(go, b.classList.contains('with-map') ? 7000 : 3500);
  }
}
function closeBanner() {
  S.bannerOpen = false;
  clearTimeout(bannerTimer);
  clearTimeout(slateTimer);
  $('#banner').hidden = true;
  // Play goes on: the cards go back to love for the next game, then the
  // players change ends if they're due to.
  const held = S.held;
  if (!held) return;
  S.held = null;
  if ($('#stage').hidden || !S.match) return;
  const moving = ['L', 'R'].some((side) => held.ends[side] !== teamOn(S.match, side));
  if (held.score && moving && !reduceMotion.matches) {
    S.held = { score: null, ends: held.ends };
    renderHud({ animate: true });
    setTimeout(() => {
      if (S.held?.ends !== held.ends) return; // undone, or left, meanwhile
      S.held = null;
      renderHud({ animate: true });
    }, 1100); // once the last card is down
  } else {
    renderHud({ animate: true });
  }
}

// Tap (or press Enter on) a counter to add a point by hand.
for (const id of ['#sideL', '#sideR']) {
  const el = $(id);
  const add = () => {
    if (S.calibrating || S.bannerOpen || !S.match) return;
    award(el.dataset.team, 'Manual', null);
  };
  el.addEventListener('click', add);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); add(); }
  });
}

$('#btnUndo').onclick = () => {
  if (!S.history.length) return toast('Nothing to undo');
  const before = S.match;
  S.match = S.history.pop();
  S.rallies = S.rallies.filter((r) => r.after !== before);
  saveMatch();
  closeBanner();
  syncServer();
  resumeAuto();
  // The card comes back over the top.
  renderHud({ animate: true });
  toast('Last point undone');
};
$('#btnLet').onclick = () => {
  referee.interrupt(now());
  renderStatus();
  toast('Let. Play the serve again.');
};
$('#btnAuto').onclick = () => {
  S.auto = !S.auto;
  const b = $('#btnAuto');
  b.classList.toggle('on', S.auto);
  b.setAttribute('aria-pressed', S.auto);
  b.querySelector('span').textContent = S.auto ? 'Auto' : 'By hand';
  if (S.auto) resumeAuto();
  else { referee.pause(); renderStatus(); }
};

// ============================================================= replay ===

// After a point, give the ball a moment to land, then cut the rally out of
// the rolling buffer for the Replay tab.
function queueReplay(team, reason, autoSide, rally = null) {
  if (S.replayPending) finishReplay();
  if (!replays.span()) return;
  const t = now();
  S.replayPending = {
    awardT: t,
    readyAt: t + 0.6,
    auto: !!autoSide,
    liveSince: autoSide ? referee.liveSince : null,
    lastGood: autoSide ? referee.lastGood : null,
    timedOut: !!autoSide && t - referee.lastGood >= referee.rallyTimeout - 0.05,
    team,
    title: `Point to ${teamName(S.match, team)}`,
    detail: reasonText(S.match, team, reason),
    rally,
  };
}

function finishReplay() {
  const p = S.replayPending;
  S.replayPending = null;
  const have = p && replays.span();
  if (!have) return;
  const w = replayWindow({ ...p, lastSeen: replays.lastSeen(p.awardT + 0.6), have });
  const clip = replays.clip(w.t0, w.t1);
  if (clip.frames.length < 3) return;
  const detail = w.truncated
    ? `${p.detail} Only the last ${Math.round(clip.t1 - clip.t0)} seconds of the rally were kept.`
    : p.detail;
  S.replay = {
    clip,
    meta: {
      team: p.team, title: p.title, detail, awardT: p.awardT, liveSince: p.liveSince,
      ballD: tracker.ready ? tracker.D / S.procW : 0, rally: p.rally,
    },
  };
  const b = $('#btnReplay');
  b.disabled = false;
  b.classList.add('fresh');
}

function openReplay() {
  if (S.replayPending) finishReplay();
  if (S.replayOpen) return;
  if (!S.replay) return toast('No replay for that point');
  S.replayOpen = true;
  // Everyone is watching rather than playing, so automatic scoring waits.
  S.replayHeld = referee.state !== 'paused';
  if (S.replayHeld) referee.pause();
  setStageInert(true);
  $('#btnReplay').classList.remove('fresh');
  player.open(S.replay.clip, S.replay.meta);
}

function onReplayClosed() {
  S.replayOpen = false;
  setStageInert(false);
  const resume = S.replayHeld;
  S.replayHeld = false;
  if (resume && !S.bannerOpen && !S.calibrating) resumeAuto();
  else renderStatus();
  const back = S.bannerOpen ? $('#banner .banner-actions button') : $('#btnReplay');
  back?.focus({ preventScroll: true });
}

function resetReplays() {
  S.replay = null;
  S.replayPending = null;
  replays.reset();
  const b = $('#btnReplay');
  b.disabled = true;
  b.classList.remove('fresh');
}

// Keep focus and taps inside the replay while it's open.
function setStageInert(on) {
  for (const el of $('#stage').children) if (el.id !== 'replay') el.inert = on;
}

const replayAction = () => (S.replayPending || S.replay ? [['Watch the replay', openReplay]] : []);

$('#btnReplay').onclick = openReplay;

// ============================================================== voice ===

const NUM = ['love', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
function unlockSpeech() {
  // iOS only speaks after a first utterance started from a tap.
  if (!('speechSynthesis' in window) || !settings.voice) return;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  speechSynthesis.speak(u);
}
function say(text) {
  if (!settings.voice || !('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 1.05;
  speechSynthesis.speak(u);
}
function announce(team, prevServer, events) {
  const m = S.match;
  if (m.cfg.endless) return; // rally mode is played without calls
  const name = teamName(m, team);
  if (events.some((e) => e.type === 'match')) return say(`Match to ${name}.`);
  const g = events.find((e) => e.type === 'game');
  if (g) return say(`Game to ${name}. ${Math.max(g.A, g.B)}, ${Math.min(g.A, g.B)}.`);
  const s = currentServer(m);
  const n = (x) => (x <= 10 ? NUM[x] : String(x));
  let text = `${n(m.score[s.team])}, ${n(m.score[other(s.team)])}`; // server's score first
  if (s.player !== prevServer.player) text += `. ${serverName(m, s)} to serve`;
  if (events.some((e) => e.type === 'switch')) text += '. Change ends';
  say(text + '.');
}

// ======================================================== calibration ===

function openCalib() {
  S.calibrating = true;
  S.steadyFps = 0; // measured afresh while the sheet is open
  referee.pause();
  closeBanner();
  $('#stage').classList.add('calibrating');
  $('#calib').hidden = false;
  $('#tol').value = settings.tolerance;
  $('#sens').value = settings.sensitivity;
  S.tool = calib?.corners ? (calib.ball ? null : 'ball') : 'table';
  renderCalib();
  renderStatus();
}

// How many frames a second the camera is giving the tracker, said in the
// setup sheet: spin estimates need about 60; scoring works at 30. Counted
// over each second, so it holds steady.
let fpsTimer = 0;
let fpsMark = null;
function renderFps() {
  const el = $('#fpsHint');
  if (!S.calibrating) {
    clearInterval(fpsTimer);
    fpsTimer = 0;
    fpsMark = null;
    return;
  }
  if (!fpsTimer) fpsTimer = setInterval(renderFps, 1000);
  const t = now();
  if (fpsMark && t - fpsMark.t >= 0.9) S.steadyFps = (S.frames - fpsMark.frames) / (t - fpsMark.t);
  if (!fpsMark || t - fpsMark.t >= 0.9) fpsMark = { t, frames: S.frames };
  const fps = Math.round(S.steadyFps);
  const slow = fps < SPIN_FPS;
  const shaky = tracker.ready && tracker.wobble > SHAKY;
  el.classList.toggle('warn', (slow && fps > 0) || shaky);
  const rate = !fps
    ? ''
    : slow
      ? `Camera: ${fps} frames a second. Spin estimates need about 60. Scoring works at 30 in bright light, but a dim room blurs the ball and bounces get missed.`
      : `Camera: ${fps} frames a second, quick enough for spin estimates.`;
  el.textContent = [rate, shaky ? SHAKY_TEXT : ''].filter(Boolean).join(' ');
}

// The tracker allows for a camera that trembles a little. Much more than
// that (a phone propped on something that moves) and it misses bounces.
const SHAKY = 0.6; // average move between frames, processing pixels
const SHAKY_TEXT = 'The picture is shaking. Rest the camera on something firm, or bounces can be missed.';
function watchShake(t) {
  if (tracker.wobble < SHAKY * 0.7) S.shakySince = 0;
  else if (tracker.wobble > SHAKY) {
    S.shakySince ||= t;
    if (!S.calibrating && t - S.shakySince > 2 && !(t - S.shakyToldAt < 60)) {
      S.shakyToldAt = t;
      toast(SHAKY_TEXT, 5000);
    }
  }
}

function renderCalib() {
  renderFps();
  const hasTable = !!calib?.corners;
  const hasBall = !!calib?.ball;
  $('#stepTable').className = hasTable ? 'done' : 'active';
  $('#stepBall').className = hasBall ? 'done' : hasTable ? 'active' : '';
  $('#stepTable .hint').textContent = !hasTable
    ? 'Tap the table top, or tap its 4 corners.'
    : calib.cornersBy === 'taps'
      ? 'Set from your 4 corners. Drag one if it is off.'
      : 'Found. For accurate landing spots on the shot map, tap the 4 corners instead.';
  for (const b of document.querySelectorAll('[data-ball]')) {
    const k = b.dataset.ball;
    b.classList.toggle('on', S.tool === 'ball' ? k === 'tap' : calib?.ballKind === k);
  }
  const sw = $('#ballSwatch');
  if (calib?.ballKind === 'tap' && calib.ball) sw.style.background = `rgb(${calib.ball.join(',')})`;
  const hint = $('#ballHint');
  hint.classList.remove('warn');
  if (S.tool === 'ball') hint.textContent = 'Hold the ball still where the camera can see it and tap it.';
  else if (hasBall && calib.table && colorContrast(calib.ball, calib.table) < 0.22) {
    hint.textContent = 'The ball looks a lot like the table. A different ball colour will work better.';
    hint.classList.add('warn');
  } else hint.textContent = hasBall ? '' : 'Pick the ball colour, or tap the ball.';
  $('#calibDone').disabled = !(hasTable && hasBall);
  $('#calibDone').style.opacity = hasTable && hasBall ? 1 : 0.45;
}

$('#btnCalib').onclick = () => {
  if (S.tool === 'corners') return endCorners();
  S.calibrating ? closeCalib() : openCalib();
};
$('#calibDone').onclick = () => closeCalib();

function closeCalib() {
  if (!calib?.corners || !calib?.ball) return toast('Find the table and the ball first');
  if (S.source !== 'demo') store.set('calib', calib);
  S.calibrating = false;
  $('#stage').classList.remove('calibrating');
  $('#calib').hidden = true;
  configureTracker();
  syncServer();
  resumeAuto();
  dealIn();
  // Once a session, say so if the camera is too slow for spin estimates.
  const fps = Math.round(S.steadyFps);
  if (fps > 0 && fps < SPIN_FPS && !S.fpsWarned) {
    S.fpsWarned = true;
    toast(`Camera at ${fps} fps: spin estimates will be rough, and scoring needs bright light.`, 4200);
  }
}

function resumeAuto() {
  if (S.auto && tracker.ready && !S.calibrating && !S.match?.over) referee.start(now());
  renderStatus();
}

for (const b of document.querySelectorAll('[data-ball]')) {
  b.onclick = () => {
    const k = b.dataset.ball;
    if (k === 'tap') {
      S.tool = 'ball';
    } else {
      calib = { ...(calib || {}), ball: BALLS[k], ballKind: k };
      S.tool = null;
      configureTracker();
    }
    renderCalib();
  };
}
$('#tol').oninput = (e) => { settings.tolerance = Number(e.target.value); tracker.ready && tracker.setColor(calib.ball, settings.tolerance, settings.sensitivity); saveSettings(false); };
$('#sens').oninput = (e) => { settings.sensitivity = Number(e.target.value); tracker.ready && tracker.setColor(calib.ball, settings.tolerance, settings.sensitivity); saveSettings(false); };

// ------------------------------------------------- the four corners ---
// Tap the corners one at a time. The panel gets out of the way, and while a
// finger is down a magnifier above it shows exactly where the corner goes:
// one-tap table finding can be a few centimetres out across the table,
// which the shot map shows.

function startCorners() {
  S.tool = 'corners';
  S.cornerTaps = [];
  S.press = null;
  $('#calib').hidden = true;
  $('#cornerBar').hidden = false;
  $('#stage').classList.add('placing');
  renderCornerBar();
}
function endCorners() {
  S.tool = calib?.ball ? null : 'ball';
  S.cornerTaps = [];
  S.press = null;
  showLoupe(null);
  $('#cornerBar').hidden = true;
  $('#stage').classList.remove('placing');
  $('#calib').hidden = false;
  renderCalib();
}
function renderCornerBar() {
  const n = S.cornerTaps.length;
  $('#cornerBar b').textContent = `Corner ${Math.min(4, n + 1)} of 4`;
  $('#cornerUndo').disabled = n === 0;
}
$('#btnCorners').onclick = startCorners;
$('#cornerCancel').onclick = endCorners;
$('#cornerUndo').onclick = () => {
  S.cornerTaps.pop();
  renderCornerBar();
};

function finishCorners() {
  const pts = S.cornerTaps.map(([x, y]) => [x * S.procW, y * S.procH]);
  const q = orderCorners(pts);
  const quad = [q.nl, q.nr, q.fr, q.fl];
  const H = tableHomographies(q);
  if (!isConvex(quad) || polyArea(quad) < S.procW * S.procH * 0.01 || !H.toImage) {
    S.cornerTaps = [];
    renderCornerBar();
    return toast('Those four points don\'t make the table\'s shape. Tap each corner of the table top again.', 4000);
  }
  // The table's colour, from the middle of each half (clear of the lines).
  const img = pctx.getImageData(0, 0, S.procW, S.procH);
  const spots = [[0.25, 0.3], [0.75, 0.7]].map(([u, v]) => applyH(H.toImage, u * TABLE.L, v * TABLE.W));
  const table = [0, 1, 2].map((k) => Math.round(spots.reduce((sum, p) => sum + pixelAvg(img, p)[k], 0) / spots.length));
  const n = ([x, y]) => [x / S.procW, y / S.procH];
  calib = { ...(calib || {}), corners: { nl: n(q.nl), nr: n(q.nr), fr: n(q.fr), fl: n(q.fl) }, cornersBy: 'taps', table };
  configureTracker();
  endCorners();
  toast('Table set from your 4 corners');
}

function isConvex(p) {
  let sign = 0;
  for (let i = 0; i < p.length; i++) {
    const [a, b, c] = [p[i], p[(i + 1) % p.length], p[(i + 2) % p.length]];
    const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(z) < 1e-6) return false;
    if (sign && Math.sign(z) !== sign) return false;
    sign = Math.sign(z);
  }
  return true;
}
function pixelAvg(img, [x, y], r = 3) {
  const out = [0, 0, 0];
  let n = 0;
  for (let j = Math.round(y) - r; j <= Math.round(y) + r; j++) {
    for (let i = Math.round(x) - r; i <= Math.round(x) + r; i++) {
      if (i < 0 || j < 0 || i >= img.width || j >= img.height) continue;
      const k = (j * img.width + i) * 4;
      out[0] += img.data[k]; out[1] += img.data[k + 1]; out[2] += img.data[k + 2];
      n++;
    }
  }
  return n ? out.map((v) => v / n) : out;
}

// The magnifier: three times closer, from the full-size camera picture,
// above the finger (below it near the top of the screen).
const loupe = $('#loupe');
function showLoupe(at) {
  if (!at || !video.videoWidth) { loupe.hidden = true; return; }
  const size = 132;
  const zoom = 3;
  const dpr = window.devicePixelRatio || 1;
  if (loupe.width !== size * dpr) { loupe.width = loupe.height = size * dpr; }
  loupe.hidden = false;
  const box = overlay.getBoundingClientRect();
  const above = at.y - size - 46 >= 8;
  loupe.style.left = `${Math.min(box.width - size - 4, Math.max(4, at.x - size / 2))}px`;
  loupe.style.top = `${above ? at.y - size - 46 : at.y + 46}px`;
  const rect = videoRect();
  const k = video.videoWidth / rect.w; // video pixels per screen pixel
  const span = (size / zoom) * k;
  const vx = (at.x - rect.x) * k;
  const vy = (at.y - rect.y) * k;
  const g = loupe.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#000';
  g.fillRect(0, 0, size, size);
  g.imageSmoothingEnabled = false;
  g.drawImage(video, vx - span / 2, vy - span / 2, span, span, 0, 0, size, size);
  // Cross-hair: white with a dark edge, so it shows on any table colour.
  const c = size / 2;
  for (const [col, w] of [['rgba(0,0,0,.65)', 4], ['#fff', 1.5]]) {
    g.strokeStyle = col;
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(c, 10); g.lineTo(c, c - 6);
    g.moveTo(c, c + 6); g.lineTo(c, size - 10);
    g.moveTo(10, c); g.lineTo(c - 6, c);
    g.moveTo(c + 6, c); g.lineTo(size - 10, c);
    g.stroke();
  }
}

// Keep getting the finger's moves even off the canvas (a no-op if the
// pointer has already gone).
const capture = (e) => { try { overlay.setPointerCapture(e.pointerId); } catch {} };
const pointerAt = (e) => {
  const box = overlay.getBoundingClientRect();
  return { x: e.clientX - box.left, y: e.clientY - box.top };
};

overlay.addEventListener('pointerdown', (e) => {
  if (!S.calibrating || !S.procW) return;
  if (S.tool === 'corners') {
    if (S.cornerTaps.length >= 4) return;
    S.press = pointerAt(e);
    capture(e);
    showLoupe(S.press);
    return;
  }
  const rect = videoRect();
  const { x: sx, y: sy } = pointerAt(e);
  const corners = cornersPx();
  if (corners) {
    for (const n of ['nl', 'nr', 'fr', 'fl']) {
      const [x, y] = toScreen(rect, ...corners[n]);
      if (Math.hypot(x - sx, y - sy) < 30) {
        S.drag = n;
        capture(e);
        showLoupe({ x, y });
        return;
      }
    }
  }
  const [px, py] = toProc(rect, sx, sy);
  if (px < 0 || py < 0 || px >= S.procW || py >= S.procH) return;
  const frame = pctx.getImageData(0, 0, S.procW, S.procH);
  if (S.tool === 'ball') {
    const rgb = pickBallColor(frame, px, py, Math.max(6, Math.round(S.procW / 60)));
    if (!rgb) return toast('Could not see a ball there. Hold it against a plain background and tap it.');
    calib = { ...(calib || {}), ball: rgb, ballKind: 'tap' };
    S.tool = null;
    configureTracker();
    toast('Ball colour saved');
  } else {
    const res = detectTable(frame, px, py);
    if (!res) {
      // Fall back to a rough box around the tap, to drag into place.
      const w = S.procW * 0.32, h = S.procH * 0.1;
      const n = (x, y) => [Math.min(1, Math.max(0, x / S.procW)), Math.min(1, Math.max(0, y / S.procH))];
      calib = { ...(calib || {}), corners: { nl: n(px - w, py + h), nr: n(px + w, py + h), fr: n(px + w * 0.7, py - h), fl: n(px - w * 0.7, py - h) }, cornersBy: 'guess' };
      toast('Could not find the table edges. Tap its 4 corners instead.', 4000);
    } else {
      const n = ([x, y]) => [x / S.procW, y / S.procH];
      const c = res.corners;
      calib = { ...(calib || {}), corners: { nl: n(c.nl), nr: n(c.nr), fr: n(c.fr), fl: n(c.fl) }, cornersBy: 'tap', table: res.color.map(Math.round) };
      toast('Table found');
    }
    if (!calib.ball) S.tool = 'ball';
    else S.tool = null;
    configureTracker();
  }
  renderCalib();
});
overlay.addEventListener('pointermove', (e) => {
  if (S.press) {
    S.press = pointerAt(e);
    showLoupe(S.press);
    return;
  }
  if (!S.drag) return;
  const rect = videoRect();
  const at = pointerAt(e);
  const [px, py] = toProc(rect, at.x, at.y);
  calib.corners[S.drag] = [Math.min(1, Math.max(0, px / S.procW)), Math.min(1, Math.max(0, py / S.procH))];
  showLoupe(at);
});
const endDrag = (e) => {
  if (S.press) {
    const at = S.press;
    S.press = null;
    showLoupe(null);
    if (e.type === 'pointercancel') return;
    const [px, py] = toProc(videoRect(), at.x, at.y);
    if (px < 0 || py < 0 || px > S.procW || py > S.procH) return;
    S.cornerTaps.push([px / S.procW, py / S.procH]);
    renderCornerBar();
    if (S.cornerTaps.length === 4) finishCorners();
    return;
  }
  if (!S.drag) return;
  S.drag = null;
  showLoupe(null);
  calib.cornersBy = calib.cornersBy === 'taps' ? 'taps' : 'dragged';
  configureTracker();
  renderCalib();
};
overlay.addEventListener('pointerup', endDrag);
overlay.addEventListener('pointercancel', endDrag);

// =============================================================== demo ===

async function calibrateDemo() {
  const d = S.demo;
  // Give the background model a moment, then find the table like a user tap would.
  await new Promise((r) => setTimeout(r, 400));
  const [sx, sy] = d.tableSeed();
  const frame = pctx.getImageData(0, 0, S.procW, S.procH);
  const res = detectTable(frame, sx * S.procW, sy * S.procH);
  const truth = d.corners();
  let corners = truth;
  let err = null;
  if (res) {
    const n = ([x, y]) => [x / S.procW, y / S.procH];
    const found = { nl: n(res.corners.nl), nr: n(res.corners.nr), fr: n(res.corners.fr), fl: n(res.corners.fl) };
    err = Math.max(...['nl', 'nr', 'fr', 'fl'].map((k) => Math.hypot((found[k][0] - truth[k][0]) * S.procW, (found[k][1] - truth[k][1]) * S.procH)));
    if (err < 6) corners = found;
  }
  console.info('[demo] table detection', res ? `max corner error ${err.toFixed(1)} px` : 'failed');
  S.demoCalib = { found: !!res, err };
  // Demo calibration is kept separate from the real camera's.
  const saved = calib;
  calib = { corners, ball: d.theme.ball, ballKind: 'demo', table: null };
  configureTracker();
  S.restoreCalib = saved;
  S.calibrating = false;
  syncServer();
  referee.start(now());
  dealIn();
  updateDemoBadge();
  toast('Demo table. Scoring is automatic.', 3000);
}

// The demo checks each call against the simulation. Either can end a point
// first: the app gives a double bounce at once, while the simulation ends
// the point once the ball has stopped; the app waits out a missed return.
// So each is marked with the simulated rally it came in (the simulated
// players don't serve again until the app is ready), and a call and an end
// of point from the same rally are paired, whichever came first.
const demoRally = () => S.demo?.rallies ?? 0;

function simEnded(e) {
  // A rally that ends while the view is being set up isn't scored.
  if (S.calibrating) { S.demoCalls = []; S.demoEnded = null; return; }
  const rally = demoRally();
  const mine = S.demoCalls.filter((c) => c.rally === rally);
  extraCalls(S.demoCalls.length - (mine.length ? 1 : 0));
  S.demoCalls = [];
  if (mine.length) tallyDemo(e, mine[mine.length - 1].side);
  else S.demoEnded = { e, rally };
  updateDemoBadge();
}

function compareDemo(appSide) {
  const rally = demoRally();
  if (S.demoEnded && S.demoEnded.rally === rally) {
    tallyDemo(S.demoEnded.e, appSide);
  } else {
    if (S.demoEnded) {
      S.stats.missed++;
      console.info('[demo] the app did not call a point the sim ended');
    }
    S.demoCalls.push({ side: appSide, rally });
  }
  S.demoEnded = null;
  updateDemoBadge();
}

function extraCalls(n) {
  if (!n) return;
  S.stats.disagree += n;
  console.info(`[demo] app scored ${n} point${n > 1 ? 's' : ''} the sim did not end`);
}

function tallyDemo(e, appSide) {
  if (e.winner === appSide) S.stats.agree++;
  else { S.stats.disagree++; console.info('[demo] disagree: sim', e, 'app', appSide); }
}
function updateDemoBadge() {
  const s = S.stats;
  const n = s.agree + s.disagree + s.missed;
  $('#demoBadge').textContent = n ? `Demo: ${s.agree} of ${n} calls match the simulation` : 'Demo table';
}

// ============================================================ helpers ===

let wakeLock = null;
async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
}
function releaseAwake() {
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !$('#stage').hidden) keepAwake();
});

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

renderForm();
window.__ppc = {
  S, referee, tracker, settings, renderHud, award, replays, player,
  showReplay(clip, meta) { S.replayPending = null; S.replay = { clip, meta }; openReplay(); },
  get calib() { return calib; },
};
