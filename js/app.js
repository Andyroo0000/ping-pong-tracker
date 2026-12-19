import { newMatch, awardPoint, currentServer, sideOf, teamOn, teamName, playerName, other, moment, serveTurn } from './match.js';
import { Referee } from './referee.js';
import { BallTracker, detectTable, pickBallColor, colorContrast, missedBecause } from './vision.js';
import { DemoTable } from './demo.js';
import { orderCorners, polyArea, tableHomographies, applyH, TABLE, isConvex, slideNet, solveHomography } from './geometry.js';
import { ReplayBuffer, replayWindow } from './replay.js';
import { ReplayPlayer } from './replay-player.js';
import { rallyText, rallyStats } from './rally.js';
import { mapFrame, drawTable, drawPlacements, prepCanvas } from './shotmap.js';
import { cameraModel, rallySpin, SPIN_FPS } from './spin.js';
import { buildStack, setCard, blankCard } from './board.js';
import { frameMove } from './lock.js';
import { Follow, steadyROI, Stillness } from './steady.js';
import { findTable, findTableAgain } from './tablefind.js';

// Which version this is (sw.js keeps the same number in its cache's name).
// Shown at the foot of the start screen.
const VERSION = 15;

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
let calib = store.get('calib', null); // { corners (0-1), cornersBy, table, lens, ball, ballKind }
// Every change to the table can be undone, even after the setup panel has
// been closed, or the app (for the camera; the demo keeps its own).
let tableHistory = store.get('calibHistory', []);

const S = {
  match: null, history: [], source: null, stream: null, demo: null,
  calibrating: false, tool: 'table', auto: true,
  trail: [], marks: [], ball: null, blobs: [],
  procW: 0, procH: 0, vw: 0, vh: 0,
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
  // Setting up: where the picture is drawn while it shrinks to make room
  // round it (null: filling the view), a corner or the net being dragged,
  // and the camera's lenses (the table step offers a wider one).
  fit: null, grab: null, lenses: [], lens: null,
  // The table lock: the table's corners are kept in the pixels of the
  // picture they were set on (the reference); lockH carries them to where
  // the table is in the live picture (null: the same place). lockOk is
  // false once the table can't be found. While corners are placed the
  // picture is held still: `still` is the paused picture.
  refImg: null, lockH: null, lockGuess: null, lockOk: true, lockMiss: 0, lockAt: 0, lockLostAt: 0, lockSearch: false,
  still: null,
  // Looking for the table again once the phone is put down somewhere new
  // (see lookAgain): whether a look is under way, when the last one began,
  // how long to wait before the next, and how many have found nothing.
  // refGen counts changes of the reference, so a look that ends after
  // one is let go.
  // When the reference picture was taken, and when the phone was last seen
  // moving (see settle).
  looking: false, lookedAt: -Infinity, lookWait: 0, lookFails: 0, refGen: 0, refAt: 0, movedAt: -Infinity, lostAt: 0,
  // The table was found, but the picture changed since (the phone turned,
  // or another lens): it's looked for by its colour in the new picture.
  findAnew: false,
};

const video = $('#video');
const overlay = $('#overlay');
const octx = overlay.getContext('2d');
const proc = document.createElement('canvas');
const pctx = proc.getContext('2d', { willReadFrequently: true });
const maskCanvas = document.createElement('canvas');
const mctx = maskCanvas.getContext('2d');
const tracker = new BallTracker();
// Follows the table from picture to picture (steady.js), with its lock.
const follow = new Follow();
const lock = follow.lock;
const stillness = new Stillness(); // whether the phone is lying still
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
      S.stream = await openCamera(calib?.lens);
      video.srcObject = S.stream;
    } else if (source === 'demo') {
      // The demo's table (and its undo history) is its own: the camera's is
      // put back when the demo ends.
      S.restoreCalib = calib;
      S.restoreHistory = tableHistory;
      calib = null;
      tableHistory = [];
      S.demo = new DemoTable({
        look: demoLook(),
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
  // The camera's table may come with the picture it was set on: wait for
  // it, rather than take this one.
  S.refLoading = source === 'camera';
  startLoops();
  if (source === 'camera') {
    await findLenses();
    await loadRef();
    S.refLoading = false;
  }
  if (source === 'demo') {
    await calibrateDemo();
  } else {
    openCalib();
  }
}

// The demo's camera can be moved for testing, e.g. ?demoCam=1.2 puts it
// 1.2 m from the table (too close to see the near corners), or
// ?demoCam=1.2,0.6,0.3 also sets its height and how far it is from the net.
// The demo's camera from the address: demoCam=back,height,side (metres
// from the table's near edge and top), demoLens=0.5 (the wide lens),
// demoHand=1 (held in the hand: 0.5 steadier, 2 shakier), demoRoom=1
// (a room round the table instead of plain dark) and demoPlace (the phone
// put down somewhere else after the table is found: see below).
function demoLook() {
  const q = new URLSearchParams(location.search);
  const look = {};
  const v = q.get('demoCam');
  if (v) {
    const [back, height, side] = v.split(',').map(Number);
    const camera = {};
    if (back > 0) camera.back = back;
    if (height > 0) camera.height = height;
    if (Number.isFinite(side)) camera.side = side;
    look.camera = camera;
  }
  if (Number(q.get('demoLens')) === 0.5) look.camera = { ...look.camera, f: 490 };
  const hand = Number(q.get('demoHand'));
  if (hand > 0) look.hand = hand;
  if (q.get('demoRoom') === '1') look.room = true;
  // demoPlace=back,height,side,at: the table is found with the phone where
  // demoCam says (in the hand, with demoHand), and `at` seconds in (12 if
  // not given) the phone is carried over and stood still there.
  const pl = q.get('demoPlace');
  if (pl) {
    const [back, height, side, at] = pl.split(',').map(Number);
    look.place = {
      at: at > 0 ? at : 12, carry: 2.5,
      camera: { back: back > 0 ? back : 2, height: height > 0 ? height : 0.6, side: Number.isFinite(side) ? side : 0, f: look.camera?.f },
    };
  }
  return look;
}

const CAMERA = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60, max: 60 } };
// The back camera, or the lens chosen last time ('dev:<id>', or
// 'zoom:<factor>' for one camera zoomed out past 1x).
async function openCamera(lens) {
  const [kind, val] = (lens || '').split(':');
  if (kind === 'dev' && val) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: false, video: { deviceId: { exact: val }, ...CAMERA } });
    } catch (err) {
      if (err.name === 'NotAllowedError') throw err; // otherwise that lens is gone: use the usual one
    }
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, ...CAMERA } });
  if (kind === 'zoom') await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ zoom: Number(val) }] }).catch(() => {});
  return stream;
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
  if ('restoreHistory' in S) { tableHistory = S.restoreHistory; delete S.restoreHistory; }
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
  if (S.tool === 'corners' || S.tool === 'adjust') hideBar();
  S.still = null;
  dropRef();
  S.refLoading = false;
  S.grab = null;
  S.lenses = [];
  S.lens = null;
  S.calibrating = false;
  resetFit();
  hideNote();
  $('#calib').hidden = true;
  $('#stage').classList.remove('calibrating');
  $('#stage').hidden = true;
  $('#setup').hidden = false;
  releaseAwake();
  renderForm();
  if (S.updateReady) location.reload();
}
$('#btnExit').onclick = leaveStage;

function setupProc() {
  const was = [S.procW, S.procH];
  S.vw = video.videoWidth;
  S.vh = video.videoHeight;
  S.procW = Math.min(480, S.vw);
  S.procH = Math.round((S.procW * S.vh) / S.vw);
  proc.width = S.procW;
  proc.height = S.procH;
  // A picture of another shape (the phone turned): the reference picture
  // no longer fits. If the table's colour is known, it's looked for again
  // in the new picture (scanned upright, say, then stood sideways); if
  // not, the next picture takes the reference's place.
  if (S.refImg && (was[0] !== S.procW || was[1] !== S.procH)) {
    dropRef();
    if (calib?.corners && calib.table) {
      calib = { ...calib, corners: null, cornersBy: null };
      lookAnew();
    }
  }
  configureTracker();
}

// The table's corners in the reference picture's pixels (where they were set).
function refCornersPx() {
  if (!calib?.corners) return null;
  const c = {};
  for (const k of ['nl', 'nr', 'fr', 'fl']) c[k] = [calib.corners[k][0] * S.procW, calib.corners[k][1] * S.procH];
  return c;
}
const mapCorners = (c, H) => (c && H ? Object.fromEntries(Object.entries(c).map(([k, p]) => [k, applyH(H, ...p)])) : c);
// Where the table is in the live picture, which the tracker watches.
const liveCornersPx = () => mapCorners(refCornersPx(), S.lockH);
// Where it is in the picture on screen: the paused one while corners are
// placed (the reference), else the live one.
const cornersPx = () => (S.still ? refCornersPx() : liveCornersPx());

// The tracker works on the reference's view of the table, each picture
// drawn back onto it (steady.js), so a phone held in the hand keeps its
// background still.
function configureTracker() {
  const corners = refCornersPx();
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
    if (!S.replayOpen && (S.calibrating || S.view === 'camera')) {
      updateFit();
      drawOverlay();
    }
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
  runLock(t);
  const res = tracker.ready && S.steadyOk ? trackFrame(t) : null;
  // Instant replay: keep this frame and where the ball was in it (in this
  // frame's own picture, not the reference's).
  replays.capture(video, t);
  replays.note(t, res?.ball && livePoint(res.ball), res?.events.map(livePoint), S.procW, S.procH);
  if (S.replayPending && t >= S.replayPending.readyAt) finishReplay();
}

// A spot the tracker reports (reference pixels) in the live picture: an
// object with x and y, copied.
const livePoint = (o) => {
  if (!o || o.x == null || !S.lockH) return o;
  const [x, y] = applyH(S.lockH, o.x, o.y);
  return { ...o, x, y };
};
// [x, y] in the reference to the picture on screen now: the paused one is
// the reference itself.
const toLive = (x, y) => (S.lockH && !S.still ? applyH(S.lockH, x, y) : [x, y]);

let roiBuf = null;
function trackFrame(t) {
  const r = tracker.roi;
  // The phone has moved since the reference: this picture drawn back onto
  // the reference's view, for the tracker.
  let img;
  if (S.lockH && S.frameImg) {
    if (!roiBuf || roiBuf.width !== r.w || roiBuf.height !== r.h) roiBuf = new ImageData(r.w, r.h);
    img = steadyROI(S.frameImg, S.lockH, r, roiBuf, { fill: tracker.frames ? tracker.bg : null, ref: S.refImg });
  } else img = pctx.getImageData(r.x, r.y, r.w, r.h);
  const res = tracker.process(img, t);
  watchShake(t);
  S.ball = res.ball;
  S.blobs = res.blobs;
  if (res.ball) S.trail.push({ x: res.ball.x, y: res.ball.y, t });
  while (S.trail.length && t - S.trail[0].t > 0.45) S.trail.shift();
  // Nothing is scored while the table can't be found.
  const scoring = !S.calibrating && S.auto && S.lockOk;
  for (const ev of res.events) {
    if (ev.type === 'bounce') {
      S.marks.push({ kind: ev.inTable ? 'in' : 'out', x: ev.x, y: ev.y, t });
      if (scoring) {
        referee.onEvent(ev);
        if (referee.state === 'live') renderStatus(); // the shot count
      }
    } else if (ev.type === 'hit') {
      S.marks.push({ kind: 'hit', x: ev.x, y: ev.y, t });
      if (scoring) referee.onEvent(ev);
    } else if (ev.type === 'cross') {
      if (scoring) referee.onEvent(ev);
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

// ========================================================== table lock ===
// The phone needn't stay put. The table's corners are set on one picture,
// the reference: a still taken the moment the screen is touched, so a phone
// held in the hand can wobble while they're placed. Every new picture is
// matched against it (lock.js, steady.js): the outline follows the table,
// the tracker gets each picture drawn back onto the reference's view, so a
// phone held in the hand scores like one on a stand, and scoring waits
// while the table can't be found.
//
// The table can be found with the phone in the hand and the phone then
// stood beside the table: once it lies still, the table is followed there
// and its new view taken up (settle), or, if it was lost on the way,
// looked for again by its colour (lookAgain).

const LOST_AFTER = { setup: 0.6, between: 1.2, rally: 2.5 }; // seconds without the table
const MISSES_OK = 3; // pictures in a row the table can go unseen before the tracker waits too
const STILL_FOR = 1; // seconds the phone must lie still before its new view counts
const SETTLE_PX = 40; // how far the view must have moved to be taken up (pixels): further than a hand wanders

function runLock(t) {
  S.frameImg = null;
  S.steadyOk = true;
  if (!(calib?.corners || S.findAnew) || S.replayOpen || S.refLoading) return;
  const phase = S.calibrating ? 'setup' : referee.state === 'live' ? 'rally' : 'between';
  const img = pctx.getImageData(0, 0, S.procW, S.procH);
  const still = stillness.push(img, t);
  if (!still) { // moved: wherever it's put next, look straight away
    S.lookWait = 0;
    S.lookFails = 0;
    S.movedAt = t;
  }
  if (!calib?.corners) return lookAgain(t, img, still); // the picture changed: the table is looked for in it
  // No reference yet (a table set before there was a lock): the table is
  // where its corners say in this picture.
  if (!S.refImg) return setRef(img);
  if (!lock.ref) {
    // Too little to match on: the camera is taken to stay put. But if it
    // was seen moving since, and now lies still (not in a rally), it may
    // have been stood somewhere else: the table is looked for there.
    if (S.lockOk && still >= STILL_FOR && S.movedAt > S.refAt + 1 && referee.state !== 'live') lostTable();
    if (!S.lockOk) lookAgain(t, img, still);
    return;
  }
  S.frameImg = img;
  const st = follow.step(img, { search: S.lockSearch });
  S.lockSearch = false;
  if (st?.ok) {
    S.lockMiss = 0;
    S.lockLostAt = 0;
    S.lockH = st.H;
    // Found again after it was lost: only once it's sure.
    if (!S.lockOk && st.sure) foundTable();
    S.steadyOk = S.lockOk;
    if (S.lockOk) settle(t, img, still, st);
    else lookAgain(t, img, still);
    return;
  }
  S.lockMiss++;
  S.steadyOk = S.lockOk && S.lockMiss <= MISSES_OK;
  S.lockLostAt ||= t;
  if (S.lockOk && t - S.lockLostAt >= LOST_AFTER[phase]) lostTable();
  if (!S.lockOk) lookAgain(t, img, still);
}

// The picture changed (the phone turned, or another lens), so the table
// is somewhere else in it: look for it there, by its colour.
function lookAnew() {
  S.findAnew = true;
  S.lookFails = 0;
  S.lookWait = 0;
  S.lostAt = now();
  if (!S.calibrating) referee.pause();
  renderStatus();
  if (S.calibrating) renderCalib();
}

function lostTable() {
  S.lockOk = false;
  S.lookFails = 0;
  S.lookWait = 0;
  S.lostAt = now();
  if (!S.calibrating) {
    referee.pause();
    toast('Lost the table. Stand the phone facing it and it will find it again.', 4000);
  }
  renderStatus();
  if (S.calibrating) renderCalib();
}
function foundTable() {
  S.lockOk = true;
  configureTracker();
  if (S.calibrating) { renderStatus(); renderCalib(); } else resumeAuto();
}

// The phone was put down somewhere else and the table followed all the way
// there. Once it lies still, the picture it sees now becomes the
// reference, so the tracker watches the table as this camera sees it, not
// drawn back onto the old view. Only if the phone really moved since the
// reference was taken (a match on a thin sliver of table can wander a
// little where the phone hasn't), on a sure match that held steady from the
// picture before, and not in a rally (the tracker starts over).
function settle(t, img, still, st) {
  if (still < STILL_FOR || S.movedAt < S.refAt || !st.sure || !S.lockH || S.still || referee.state === 'live') return;
  if (frameMove(S.lockH, null, S.procW, S.procH) < SETTLE_PX) return;
  if (!follow.prev || frameMove(S.lockH, follow.prev, S.procW, S.procH) > 2) return;
  rebase(S.lockH);
  setRef(img);
  saveCalib();
}

// The table is lost and the phone lies still: it has likely been stood
// somewhere new, from where the table looks too different to follow. Look
// for it there by its colour (tablefind.js) on a bigger picture than the
// tracker's, off the page; and again every so often while it isn't found.
// If the phone never seems to lie still (something keeps moving in front
// of it), it looks anyway, every few seconds, once the table has been lost
// a while.
function lookAgain(t, img, still) {
  if (S.looking || !calib?.table || S.still) return;
  const quiet = still >= STILL_FOR;
  if (!quiet && t - S.lostAt < 8) return;
  if (t - S.lookedAt < (quiet ? S.lookWait : Math.max(5, S.lookWait))) return;
  S.looking = true;
  S.lookedAt = t;
  const gen = S.refGen;
  const big = grabBig();
  const seen = new ImageData(new Uint8ClampedArray(big.data), big.width, big.height); // its data goes to the finder
  const k = S.procW / big.width;
  renderStatus();
  if (S.calibrating) renderCalib();
  const f0 = (calib.f ?? lensF()) * Math.max(big.width, big.height);
  finder.run({ kind: 'again', width: big.width, height: big.height, data: big.data, rgb: calib.table, f0 }).then((res) => {
    S.looking = false;
    // Found, or set by hand, meanwhile.
    if (gen !== S.refGen || (calib?.corners ? S.lockOk : !S.findAnew)) return;
    S.lastLook = { img: seen, res, f0 };
    if (!res || res.fail) {
      S.lookFails++;
      S.lookWait = Math.min(30, 3 * 2 ** (S.lookFails - 1)); // 3, 6, 12, 24, 30 s
      renderStatus();
      if (S.calibrating) renderCalib();
      return;
    }
    const corners = Object.fromEntries(Object.entries(res.corners).map(([q, [x, y]]) => [q, [x * k, y * k]]));
    tableFoundAgain(corners, img, { f: res.f * k, cut: !Object.values(res.seen).every(Boolean) });
  });
}

// corners: the table found again in img, where the phone is now. img
// becomes the reference; the corners kept for undo move with the table.
function tableFoundAgain(corners, img, { f, cut }) {
  const K = ['nl', 'nr', 'fr', 'fl'];
  const old = refCornersPx();
  const M = old && solveHomography(K.map((q) => old[q]), K.map((q) => corners[q]));
  if (M) rebase(M);
  calib = { ...calib, corners: toUnit(corners), cornersBy: cut ? 'estimate' : 'tap', f: f / longSide() };
  setRef(img);
  saveCalib();
  foundTable();
  toast('Found the table again', 2500);
}

// A bigger picture than the tracker's, straight from the camera, for
// finding the table: from a phone stood beside it, its lines are thin.
let bigCanvas = null;
function grabBig() {
  const w = Math.min(960, S.vw), h = Math.round((w * S.vh) / S.vw);
  bigCanvas ||= document.createElement('canvas');
  if (bigCanvas.width !== w || bigCanvas.height !== h) {
    bigCanvas.width = w;
    bigCanvas.height = h;
  }
  const g = bigCanvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(video, 0, 0, w, h);
  return g.getImageData(0, 0, w, h);
}

// The table is looked for off the page (find-worker.js), so the picture
// and the scoreboard keep going meanwhile; on the page if the browser
// can't. run({ kind: 'tap' or 'again', width, height, data, tap or rgb,
// f0 }) gives a promise of what tablefind.js says (null: try again). The
// data's buffer is handed over.
const finder = {
  worker: null, broken: false, seq: 0, waiting: new Map(),
  start() {
    try {
      this.worker = new Worker(new URL('./find-worker.js', import.meta.url), { type: 'module' });
    } catch (err) {
      console.warn('[find] no worker, looking on the page instead:', err);
      this.broken = true;
      return;
    }
    this.worker.onmessage = (e) => {
      const cb = this.waiting.get(e.data.id);
      this.waiting.delete(e.data.id);
      cb?.(e.data.res);
    };
    this.worker.onerror = (e) => {
      console.warn('[find] worker failed, looking on the page instead:', e.message);
      this.broken = true;
      this.worker.terminate();
      this.worker = null;
      for (const cb of this.waiting.values()) cb(null);
      this.waiting.clear();
    };
  },
  run(msg) {
    if (!this.worker && !this.broken) this.start();
    if (this.worker) {
      const id = ++this.seq;
      return new Promise((resolve) => {
        this.waiting.set(id, resolve);
        this.worker.postMessage({ ...msg, id, data: msg.data.buffer }, [msg.data.buffer]);
      });
    }
    return new Promise((resolve) => setTimeout(() => {
      const img = { width: msg.width, height: msg.height, data: msg.data };
      resolve(msg.kind === 'again' ? findTableAgain(img, msg.rgb, { f0: msg.f0 }) : findTable(img, msg.tap, { f0: msg.f0, rgb: msg.rgb }));
    }, 30));
  },
};

// img (a picture at the processing size) becomes the reference: the table
// is where the corners are now, in it.
function setRef(img) {
  S.refImg = img;
  S.lockH = null;
  S.refGen++;
  S.refAt = now();
  updateRef();
  configureTracker(); // the reference's view is the tracker's
}
// After the corners change: match on the table where they now are.
function updateRef() {
  const c = refCornersPx();
  if (c) { // there's a table again
    S.findAnew = false;
    S.lookFails = 0;
    S.lastLook = null;
  }
  if (!c || !S.refImg) return;
  follow.setReference(S.refImg, c, S.lockH); // false if too little to match on: the camera is taken to stay put
  S.refGen++;
  S.lockOk = true;
  S.lockMiss = 0;
  S.lockLostAt = 0;
  saveRef();
}
function dropRef() {
  follow.clear();
  S.refGen++;
  S.refImg = null;
  S.lockH = null;
  S.lockOk = true;
  S.lockMiss = 0;
  S.lockLostAt = 0;
}

// The reference becomes another picture, in which the old one's table is
// at M: the corners, and the ones kept for undo, move with it.
function rebase(M) {
  const move = (u) => toUnit(mapCorners(Object.fromEntries(Object.entries(u).map(([k, [x, y]]) => [k, [x * S.procW, y * S.procH]])), M));
  const lens = S.lens ?? calib.lens ?? null;
  calib = { ...calib, corners: move(calib.corners) };
  tableHistory = tableHistory.map((st) => (st.corners && (st.lens ?? null) === lens ? { ...st, corners: move(st.corners) } : st));
}

// Hold the picture still from the moment the screen is touched. The paused
// picture becomes the reference, the corners moving onto it from wherever
// the table had got to; and everything placed is placed on it.
function pausePicture() {
  if (S.still || !S.procW || !video.videoWidth) return;
  const big = document.createElement('canvas');
  big.width = Math.min(1280, S.vw);
  big.height = Math.round((big.width * S.vh) / S.vw);
  big.getContext('2d').drawImage(video, 0, 0, big.width, big.height);
  const small = document.createElement('canvas');
  small.width = S.procW;
  small.height = S.procH;
  const g = small.getContext('2d', { willReadFrequently: true });
  g.drawImage(big, 0, 0, S.procW, S.procH);
  const img = g.getImageData(0, 0, S.procW, S.procH);
  S.still = { canvas: big, img };
  if (!calib?.corners) { // nothing set yet: what is set, is set on this picture
    dropRef();
    S.refImg = img;
    return;
  }
  if (!S.refImg) return setRef(img); // no reference yet: the table is where its corners say, here
  let M = S.lockH;
  if (lock.ref) {
    const res = lock.align(img, S.lockH, { fine: true });
    if (res?.ok) M = res.H;
  }
  if (frameMove(M, null, S.procW, S.procH) < 0.5) return; // the reference's view: it stays
  rebase(M);
  setRef(img);
  saveCalib();
}
// Back to the live picture: find the table in it, however far the phone
// went meanwhile.
function resumePicture() {
  if (!S.still) return;
  S.still = null;
  S.lockSearch = true;
  showLoupe(null);
}

// The reference picture is kept with the table (camera only), so the table
// is found again next time, wherever the phone is put.
function saveRef() {
  if (S.source !== 'camera' || !S.refImg) return;
  try {
    const c = document.createElement('canvas');
    c.width = S.refImg.width;
    c.height = S.refImg.height;
    c.getContext('2d').putImageData(S.refImg, 0, 0);
    store.set('tableRef', { url: c.toDataURL('image/jpeg', 0.85), w: c.width, h: c.height, lens: S.lens ?? null });
  } catch {}
}
async function loadRef() {
  const r = store.get('tableRef', null);
  if (!r || !calib?.corners || r.w !== S.procW || r.h !== S.procH || (r.lens ?? null) !== (S.lens ?? null)) return;
  try {
    const im = new Image();
    im.src = r.url;
    await im.decode();
    if (S.refImg || !calib?.corners) return; // one was set meanwhile
    const c = document.createElement('canvas');
    c.width = r.w;
    c.height = r.h;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(im, 0, 0);
    S.refImg = g.getImageData(0, 0, r.w, r.h);
    S.lockH = null;
    follow.setReference(S.refImg, refCornersPx());
    configureTracker();
    S.lockSearch = true; // the phone may be anywhere now
  } catch {}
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

// Where the video is drawn on screen: filling the view (object-fit:
// contain), or smaller while setting up (S.fit).
function baseRect() {
  const W = overlay.clientWidth, H = overlay.clientHeight;
  if (!S.vw) return { x: 0, y: 0, w: W, h: H };
  const s = Math.min(W / S.vw, H / S.vh);
  const w = S.vw * s, h = S.vh * s;
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}
const videoRect = () => S.fit || baseRect();
const inPicture = ({ x, y }) => {
  const r = videoRect();
  return x >= r.x && y >= r.y && x <= r.x + r.w && y <= r.y + r.h;
};

// While setting up, the picture shrinks to stay clear of the panel and the
// bar along the top, and to show every corner: a camera too close to see
// the table's ends puts those corners off the picture. Placing or adjusting
// the corners leaves room all round it, to put one past its edge.
function fitTarget() {
  const base = baseRect();
  if (!S.calibrating || !S.procW) return base;
  const W = overlay.clientWidth, H = overlay.clientHeight;
  const box = overlay.getBoundingClientRect();
  const area = { x0: 6, y0: 6, x1: W - 6, y1: H - 6 };
  const sheet = $('#calib');
  if (!sheet.hidden) {
    const r = sheet.getBoundingClientRect();
    if (r.width < box.width * 0.7) area.x1 = Math.min(area.x1, r.left - box.left - 8); // beside it
    else area.y1 = Math.min(area.y1, r.top - box.top - 8); // above it
  }
  const bar = $('#cornerBar');
  if (!bar.hidden) area.y0 = Math.max(area.y0, bar.getBoundingClientRect().bottom - box.top + 8);
  // What has to show, in processing pixels.
  const roomy = S.tool === 'adjust' || S.tool === 'corners';
  let x0 = roomy ? -0.14 * S.procW : 0, x1 = roomy ? 1.14 * S.procW : S.procW;
  let y0 = roomy ? -0.1 * S.procH : 0, y1 = roomy ? 1.1 * S.procH : S.procH;
  const c = cornersPx();
  if (c && S.tool !== 'corners') {
    const pad = 0.05 * S.procW;
    for (const [x, y] of Object.values(c)) {
      x0 = Math.min(x0, x - pad); x1 = Math.max(x1, x + pad);
      y0 = Math.min(y0, y - pad); y1 = Math.max(y1, y + pad);
    }
  }
  const k = base.w / S.procW; // screen pixels per processing pixel, full size
  const aw = Math.max(40, area.x1 - area.x0), ah = Math.max(40, area.y1 - area.y0);
  const s = Math.max(roomy ? 0.3 : 0.4, Math.min(1, aw / ((x1 - x0) * k), ah / ((y1 - y0) * k)));
  const ks = k * s;
  return {
    x: area.x0 + (aw - (x1 - x0) * ks) / 2 - x0 * ks,
    y: area.y0 + (ah - (y1 - y0) * ks) / 2 - y0 * ks,
    w: S.procW * ks,
    h: S.procH * ks,
  };
}

// Move the picture a step towards where it should be (held still while a
// corner is being dragged, so it doesn't slide away under the finger).
function updateFit() {
  if (!S.calibrating) { if (S.fit) resetFit(); return; }
  if (S.grab) return;
  const to = fitTarget();
  const cur = S.fit || baseRect();
  const k = reduceMotion.matches ? 1 : 0.2;
  const next = {};
  let still = true;
  for (const key of ['x', 'y', 'w', 'h']) {
    next[key] = cur[key] + (to[key] - cur[key]) * k;
    if (Math.abs(to[key] - next[key]) > 0.3) still = false;
  }
  S.fit = still ? to : next;
  const base = baseRect();
  const sc = S.fit.w / base.w;
  const dx = S.fit.x + S.fit.w / 2 - (base.x + base.w / 2);
  const dy = S.fit.y + S.fit.h / 2 - (base.y + base.h / 2);
  video.style.transform = `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px) scale(${sc.toFixed(4)})`;
}
function resetFit() {
  S.fit = null;
  video.style.transform = '';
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
  c.save();
  if (S.calibrating) drawBorder(c, rect, W, H);
  else {
    // While scoring, only over the picture (the table's ends can be off it).
    c.beginPath();
    c.rect(rect.x, rect.y, rect.w, rect.h);
    c.clip();
  }
  // The paused picture, over the live one.
  if (S.still) c.drawImage(S.still.canvas, rect.x, rect.y, rect.w, rect.h);

  // (The tracker's view is of the live picture.)
  if (S.calibrating && tracker.ready && !S.still && $('#showMask').checked) {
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
    if (S.grab?.kind === 'corner') drawGuides(c, corners, S.grab.key, rect, W + H);
    c.lineWidth = S.calibrating ? 2.5 : 1.5;
    c.strokeStyle = S.calibrating ? '#fff' : 'rgba(255,255,255,.32)';
    // Dashed while the table can't be found: where it was last seen.
    if (!S.lockOk) {
      c.setLineDash([8, 6]);
      c.strokeStyle = orange(S.calibrating ? 0.95 : 0.7);
    }
    c.beginPath();
    q.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
    c.stroke();
    c.setLineDash([]);
    const toImage = tableHomographies(corners).toImage;
    if (toImage) {
      // The net, carried on upward (the camera is level with the net).
      const a = toScreen(rect, ...applyH(toImage, TABLE.L / 2, 0));
      const b = toScreen(rect, ...applyH(toImage, TABLE.L / 2, TABLE.W));
      const top = tracker.ready ? Math.min(b[1], toScreen(rect, 0, tracker.roi.y)[1]) : b[1];
      const f = (top - a[1]) / (b[1] - a[1] || 1e-6);
      c.setLineDash([6, 6]);
      c.lineWidth = S.calibrating ? 2 : 1.5;
      c.strokeStyle = S.calibrating ? 'rgba(255,255,255,.75)' : 'rgba(255,255,255,.45)';
      c.beginPath();
      c.moveTo(a[0], a[1]);
      c.lineTo(a[0] + (b[0] - a[0]) * f, top);
      c.stroke();
      c.setLineDash([]);
    }
    if (S.calibrating && tracker.ready && !S.still) {
      const r = tracker.roi;
      const [x, y] = toScreen(rect, r.x, r.y);
      c.lineWidth = 1;
      c.strokeStyle = 'rgba(255,255,255,.18)';
      c.strokeRect(x, y, r.w * k, r.h * k);
    }
    if (S.calibrating) {
      const big = S.tool === 'adjust' ? 15 : 13;
      ['nl', 'nr', 'fr', 'fl'].forEach((n, i) => {
        const [x, y] = q[i];
        const held = S.grab?.kind === 'corner' && S.grab.key === n;
        c.fillStyle = held ? ORANGE : 'rgba(15,61,115,.85)';
        c.strokeStyle = '#fff';
        c.lineWidth = 2.5;
        c.beginPath();
        c.arc(x, y, big, 0, Math.PI * 2);
        c.fill();
        c.stroke();
        c.fillStyle = held ? '#fff' : ORANGE;
        c.beginPath();
        c.arc(x, y, 3, 0, Math.PI * 2);
        c.fill();
      });
      const net = netHandle();
      if (net) drawNetHandle(c, toScreen(rect, ...net.at), S.grab?.kind === 'net');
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
      c.moveTo(...toScreen(rect, ...toLive(a.x, a.y)));
      c.lineTo(...toScreen(rect, ...toLive(b.x, b.y)));
      c.stroke();
    }
  }
  if (S.ball && t - S.lastFrameTime < 0.2) {
    const [x, y] = toScreen(rect, ...toLive(S.ball.x, S.ball.y));
    c.strokeStyle = ORANGE;
    c.lineWidth = 3;
    c.beginPath();
    c.arc(x, y, Math.max(10, tracker.D * k * 1.4), 0, Math.PI * 2);
    c.stroke();
  }
  // Bounce marks
  for (const m of S.marks) {
    const age = (t - m.t) / 2.5;
    const [x, y] = toScreen(rect, ...toLive(m.x, m.y));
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
  if (S.still) drawPausedTag(c, rect);
  c.restore();
}

// On the paused picture, top left: a tag saying it's paused.
function drawPausedTag(c, rect) {
  const text = 'Picture paused';
  c.font = 'italic 800 12px Archivo, "Helvetica Neue", Arial, sans-serif';
  const w = c.measureText(text).width + 36, h = 24;
  const x = rect.x + 10, y = rect.y + 10;
  c.fillStyle = 'rgba(8,26,56,.9)';
  c.beginPath();
  if (c.roundRect) c.roundRect(x, y, w, h, 3);
  else c.rect(x, y, w, h);
  c.fill();
  c.fillStyle = ORANGE;
  c.fillRect(x + 10, y + 7, 3, 10);
  c.fillRect(x + 16, y + 7, 3, 10);
  c.fillStyle = '#fff';
  c.textAlign = 'left';
  c.textBaseline = 'middle';
  c.fillText(text, x + 26, y + h / 2 + 0.5);
}

// Past the picture's edge, while setting up: a dark hatched border, so a
// corner out there plainly sits off the picture.
function drawBorder(c, rect, W, H) {
  if (rect.x <= 0.5 && rect.y <= 0.5 && rect.w >= W - 1 && rect.h >= H - 1) return;
  c.save();
  c.beginPath();
  c.rect(0, 0, W, H);
  c.rect(rect.x, rect.y, rect.w, rect.h);
  c.clip('evenodd');
  c.fillStyle = '#081a38';
  c.fillRect(0, 0, W, H);
  c.strokeStyle = 'rgba(255,255,255,.06)';
  c.lineWidth = 1;
  c.beginPath();
  for (let d = -H; d < W; d += 12) {
    c.moveTo(d, H);
    c.lineTo(d + H, 0);
  }
  c.stroke();
  c.restore();
  c.lineWidth = 1;
  c.strokeStyle = 'rgba(255,255,255,.4)';
  c.strokeRect(rect.x - 0.5, rect.y - 0.5, rect.w + 1, rect.h + 1);
}

// While a corner is dragged: the two table edges that meet there, carried
// on across the view, to line up with what can be seen of them.
function drawGuides(c, corners, key, rect, reach) {
  const p = toScreen(rect, ...corners[key]);
  const ends = { nl: ['nr', 'fl'], nr: ['nl', 'fr'], fr: ['fl', 'nr'], fl: ['fr', 'nl'] }[key];
  c.strokeStyle = orange(0.6);
  c.lineWidth = 1.5;
  c.setLineDash([4, 5]);
  c.beginPath();
  for (const n of ends) {
    const q = toScreen(rect, ...corners[n]);
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    const ux = (q[0] - p[0]) / len, uy = (q[1] - p[1]) / len;
    c.moveTo(p[0] - ux * reach, p[1] - uy * reach);
    c.lineTo(p[0] + ux * reach, p[1] + uy * reach);
  }
  c.stroke();
  c.setLineDash([]);
}

// The net handle: a tab on the net line, to slide it along the table.
function drawNetHandle(c, [x, y], held) {
  const w = 46, h = 28;
  c.fillStyle = held ? ORANGE : 'rgba(15,61,115,.92)';
  c.strokeStyle = '#fff';
  c.lineWidth = 2;
  c.beginPath();
  if (c.roundRect) c.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
  else c.rect(x - w / 2, y - h / 2, w, h);
  c.fill();
  c.stroke();
  c.fillStyle = '#fff';
  c.fillRect(x - 1, y - 8, 2, 16);
  for (const sgn of [-1, 1]) {
    c.beginPath();
    c.moveTo(x + sgn * 16, y);
    c.lineTo(x + sgn * 8, y - 5.5);
    c.lineTo(x + sgn * 8, y + 5.5);
    c.closePath();
    c.fill();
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
  if (S.findAnew) return setStatus(lostText(), 'paused');
  if (!tracker.ready) return setStatus('Set up the view to score automatically', 'paused');
  if (!S.lockOk) return setStatus(lostText(), 'paused');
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

// What's said while the table can't be found.
function lostText() {
  if (S.looking) return 'Looking for the table\u2026';
  if (S.lookFails >= 2) return 'Can\u2019t find the table from here. Stand the phone higher, with all of the table in view, or open setup and tap the table';
  return 'Lost the table. Stand the phone facing it and it will find it again';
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
  const wide = S.lenses.find((l) => l.f < 0.6 && l.key !== S.lens);
  const by = calib?.cornersBy;
  $('#stepTable .hint').textContent = !hasTable
    ? (S.findAnew ? (S.looking ? lostText() : 'Hold the phone still, facing the table, to find it again. Or tap the table top.') : 'Tap the table top, or tap its 4 corners.')
    : !S.lockOk
      ? (S.looking ? lostText() : `${lostText()}, or tap the table.`)
      : by === 'estimate'
      ? `It runs off the picture, so its ends are estimated. Check that the dashed line sits on the net.${wide ? ` The ${wide.label} lens can show all of it.` : ''}`
      : by === 'taps'
        ? 'Set from your 4 corners.'
        : by === 'dragged'
          ? 'Placed by hand.'
          : by === 'guess'
            ? 'Rough outline only. Press Adjust and drag its corners onto the table.'
            : 'Found. For accurate landing spots on the shot map, tap the 4 corners instead.';
  $('#btnAdjust').hidden = !hasTable;
  $('#btnTableUndo').disabled = !tableHistory.length;
  $('#btnShareView').hidden = S.source !== 'camera' || !(S.findAnew || !S.lockOk || S.lookFails > 0 || S.lastLook?.res?.fail);
  renderLenses();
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
  if (S.tool === 'adjust') return endAdjust();
  S.calibrating ? closeCalib() : openCalib();
};
$('#calibDone').onclick = () => closeCalib();

function closeCalib() {
  if (!calib?.corners || !calib?.ball) return toast('Find the table and the ball first');
  resumePicture();
  saveCalib();
  S.calibrating = false;
  $('#stage').classList.remove('calibrating');
  $('#calib').hidden = true;
  resetFit();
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

// ----------------------------------------------------- table history ---

const tableState = () => ({
  corners: calib?.corners ? { ...calib.corners } : null,
  cornersBy: calib?.cornersBy ?? null,
  table: calib?.table ?? null,
  f: calib?.f ?? null, // the lens's focal length as a share of the picture's longer side, if a table was found with it
  lens: S.lens ?? calib?.lens ?? null, // the lens in use (a table found before lenses were kept has none)
});
// Call before changing the table, so the change can be undone.
function rememberTable(state = tableState()) {
  tableHistory.push(state);
  if (tableHistory.length > 30) tableHistory.shift();
}
function setTable(st) {
  calib = { ...(calib || {}), corners: st.corners, cornersBy: st.cornersBy, table: st.table, f: st.f ?? null, lens: st.lens ?? S.lens ?? null };
  configureTracker();
  updateRef();
}
function saveCalib() {
  if (S.source === 'demo') return; // the demo's table is its own
  if (calib && S.lens) calib.lens = S.lens; // the table belongs to this lens's picture
  store.set('calib', calib);
  store.set('calibHistory', tableHistory);
}
async function undoTable() {
  const prev = tableHistory.pop();
  if (!prev) return;
  // Undoing a change of lens goes back to that lens too.
  if (S.source === 'camera' && prev.lens && prev.lens !== S.lens && S.lenses.some((l) => l.key === prev.lens)) {
    await useLens(prev.lens, { remember: false });
  }
  setTable(prev);
  saveCalib();
  if (S.tool === 'adjust' && !calib.corners) endAdjust();
  else if (!calib.corners) S.tool = 'table';
  renderCalib();
  if (S.tool === 'adjust') renderCornerBar();
}
$('#btnTableUndo').onclick = () => undoTable();

// ---------------------------------------------------------- lenses ---
// A phone with a wider lens (an iPhone's 0.5x) sees the whole table from
// much closer: the table step offers it. iPhones name their lenses; other
// phones may zoom one camera out past 1x, or list their cameras by number.

async function findLenses() {
  S.lenses = [];
  S.lens = null;
  const track = S.stream?.getVideoTracks()[0];
  if (!track || !navigator.mediaDevices?.enumerateDevices) return;
  let devs = [];
  try { devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'); } catch {}
  const set = track.getSettings?.() || {};
  const back = devs.filter((d) => d.label && !/front|user|face ?time|desk view/i.test(d.label));
  const out = [];
  const ultra = back.find((d) => /ultra ?wide/i.test(d.label));
  const zoom = track.getCapabilities?.().zoom;
  if (ultra) {
    // The others are a zoomed-in lens, or several lenses joined into one.
    const main = back.find((d) => /^(back|rear) camera$/i.test(d.label.trim()));
    if (main) out.push({ key: 'dev:' + main.deviceId, label: '1×', f: 0.75 });
    out.push({ key: 'dev:' + ultra.deviceId, label: '0.5×', f: 0.37 });
  } else if (zoom && zoom.min < 0.95) {
    out.push({ key: 'zoom:1', label: '1×', f: 0.75, zoom: 1 });
    out.push({ key: `zoom:${zoom.min}`, label: `${+zoom.min.toFixed(1)}×`, f: 0.75 * zoom.min, zoom: zoom.min });
  } else if (back.length > 1) {
    back.forEach((d, i) => out.push({ key: 'dev:' + d.deviceId, label: `Camera ${i + 1}`, f: 0.75 }));
  }
  if (out.length < 2) return;
  S.lenses = out;
  const on = out.find((l) => (l.zoom != null ? Math.abs((set.zoom ?? 1) - l.zoom) < 0.05 : l.key === 'dev:' + set.deviceId));
  S.lens = on?.key ?? null;
}

// The lens's focal length as a share of the picture's width: how wide it
// sees, for working out where a table's hidden ends are.
// A lens's focal length as a share of the picture's longer side, which
// stays the same when the phone is turned upright.
const lensF = () => S.lenses.find((l) => l.key === S.lens)?.f ?? 0.75;
const longSide = () => Math.max(S.procW, S.procH);

function renderLenses() {
  const row = $('#lensRow');
  row.hidden = S.source !== 'camera' || S.lenses.length < 2;
  if (row.hidden) return;
  const box = $('#lensChips');
  if (box.dataset.keys !== S.lenses.map((l) => l.key).join()) {
    box.dataset.keys = S.lenses.map((l) => l.key).join();
    box.replaceChildren(...S.lenses.map((l) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.lens = l.key;
      b.textContent = l.label;
      b.onclick = () => useLens(l.key);
      return b;
    }));
  }
  for (const b of box.children) {
    b.classList.toggle('on', b.dataset.lens === S.lens);
    b.setAttribute('aria-pressed', String(b.dataset.lens === S.lens));
  }
}

let lensBusy = false;
async function useLens(key, { remember = true } = {}) {
  const lens = S.lenses.find((l) => l.key === key);
  if (!lens || key === S.lens || lensBusy || S.source !== 'camera') return false;
  lensBusy = true;
  const before = tableState();
  const was = S.lens;
  try {
    await switchCamera(lens);
  } catch (err) {
    console.warn('lens', err);
    try { await switchCamera(S.lenses.find((l) => l.key === was) || null); } catch {}
    lensBusy = false;
    toast('That lens would not start, so the camera stayed as it was.');
    return false;
  }
  lensBusy = false;
  S.lens = key;
  // Another lens sees another picture: the next one is the reference.
  resumePicture();
  dropRef();
  if (remember) rememberTable(before);
  // The table is somewhere else in another lens's picture: it's looked
  // for there by its colour, if that's known.
  setTable({ corners: null, cornersBy: null, table: before.table, f: null, lens: key });
  saveCalib();
  if (S.tool !== 'ball' && S.tool !== 'corners') S.tool = 'table';
  if (before.corners && before.table) lookAnew();
  if (remember) toast(S.findAnew ? `${lens.label} lens. Finding the table\u2026` : `${lens.label} lens. Tap the table top to find it again.`);
  renderCalib();
  return true;
}
async function switchCamera(lens) {
  const track = S.stream?.getVideoTracks()[0];
  if (lens?.zoom != null && track) {
    await track.applyConstraints({ advanced: [{ zoom: lens.zoom }] });
    return;
  }
  S.stream?.getTracks().forEach((t) => t.stop());
  S.stream = lens
    ? await navigator.mediaDevices.getUserMedia({ audio: false, video: { deviceId: { exact: lens.key.slice(4) }, ...CAMERA } })
    : await openCamera(null);
  video.srcObject = S.stream;
  await video.play().catch(() => {});
  await waitForVideo();
}

function resumeAuto() {
  if (S.auto && tracker.ready && S.lockOk && !S.calibrating && !S.match?.over) referee.start(now());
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
// which the shot map shows. The picture shrinks to leave a border round
// it, for a corner the camera can't see.

function startCorners() {
  S.tool = 'corners';
  S.cornerTaps = [];
  S.press = null;
  showBar();
}
function endCorners() {
  S.cornerTaps = [];
  S.press = null;
  hideBar();
}
$('#btnCorners').onclick = startCorners;

// ------------------------------------------------------------ adjust ---
// Moving the table's outline with the panel out of the way: the corners
// (anywhere, the border past the picture's edge too), and for a table whose
// ends are off the picture, the net line.

function startAdjust(why = null) {
  S.tool = 'adjust';
  S.adjustWhy = why;
  showBar();
}
function endAdjust() {
  hideBar();
}
$('#btnAdjust').onclick = () => startAdjust();
$('#btnShareView').onclick = () => shareView();

// A picture of what the camera sees (the one the table was last looked for
// in, if it wasn't found there), with what the app made of it written
// underneath, to send to someone helping with a table it can't find. The
// picture itself is left as the camera gave it, so the finder can be tried
// on it again.
async function shareView() {
  const look = S.lastLook;
  const img = look?.img ?? grabBig();
  const strip = 54;
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height + strip;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, img.height, c.width, strip);
  g.putImageData(img, 0, 0);
  const res = look?.res;
  const lines = [
    `RallyCam ${VERSION}  ${new Date().toISOString()}  video ${S.vw}x${S.vh}  lens ${S.lens ?? '-'}  ${navigator.userAgent.match(/\(([^)]+)\)/)?.[1] ?? ''}`,
    `table ${calib?.table?.join(',') ?? '-'}  f ${calib?.f?.toFixed(3) ?? '-'}  f0 ${look?.f0?.toFixed(0) ?? '-'}  ${!look ? 'not looked yet' : !res ? 'finder failed' : res.fail ? `not found: ${res.fail}` : 'found'}  seeds ${res?.seeds?.map((p) => p.map(Math.round).join(',')).join(' ') || '-'}  fails ${S.lookFails}`,
  ];
  g.fillStyle = '#000';
  g.font = '15px sans-serif';
  lines.forEach((l, i) => g.fillText(l, 8, img.height + 21 + i * 22));
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  if (!blob) return toast('Could not make the picture.');
  const file = new File([blob], `rallycam-view-${Date.now()}.png`, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'RallyCam view' }); } catch {}
    return;
  }
  const a = document.createElement('a'); // no share sheet: save it instead
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

function showBar() {
  showLoupe(null);
  $('#calib').hidden = true;
  $('#cornerBar').hidden = false;
  $('#stage').classList.add('placing');
  renderCornerBar();
}
function hideBar() {
  S.tool = calib?.corners ? (calib.ball ? null : 'ball') : 'table';
  S.grab = null;
  S.adjustWhy = null;
  resumePicture();
  showLoupe(null);
  $('#cornerBar').hidden = true;
  $('#stage').classList.remove('placing');
  $('#calib').hidden = !S.calibrating;
  renderCalib();
}

function renderCornerBar() {
  const bar = $('#cornerBar');
  if (S.tool === 'corners') {
    const n = S.cornerTaps.length;
    bar.querySelector('b').textContent = `Corner ${Math.min(4, n + 1)} of 4`;
    bar.querySelector('span').textContent = 'Touch a corner of the table top, slide until the cross sits on it, then let go. The picture holds still from your first touch. One the camera can\u2019t see goes in the border.';
    $('#cornerUndo').disabled = n === 0;
    $('#cornerCancel').textContent = 'Cancel';
  } else {
    bar.querySelector('b').textContent = S.adjustWhy === 'guess' ? 'Couldn\u2019t find the table\u2019s edges' : 'Adjust the table';
    bar.querySelector('span').textContent = netHandle()
      ? (S.adjustWhy === 'estimate' ? 'Its ends are off the picture, so they\u2019re estimated. ' : '')
        + 'Slide the net handle onto the net, or drag a corner.'
      : 'Drag each corner onto the table\u2019s corner. The picture holds still from your first touch. A corner can go past the picture\u2019s edge.';
    $('#cornerUndo').disabled = !tableHistory.length;
    $('#cornerCancel').textContent = 'Done';
  }
}
$('#cornerCancel').onclick = () => (S.tool === 'corners' ? endCorners() : endAdjust());
$('#cornerUndo').onclick = () => {
  if (S.tool !== 'corners') return undoTable();
  S.cornerTaps.pop();
  renderCornerBar();
};

// The net handle, while adjusting a table with a corner off the picture: on
// the net line at the middle of the table. Sliding it moves the corners that
// can't be seen, along the table's edges.
function netHandle() {
  if (S.tool !== 'adjust') return null;
  const c = cornersPx();
  if (!c) return null;
  const moving = {};
  for (const [k, [x, y]] of Object.entries(c)) moving[k] = x < -1 || y < -1 || x > S.procW + 1 || y > S.procH + 1;
  if (!Object.values(moving).some(Boolean)) return null;
  const { toImage, toTable } = tableHomographies(c);
  if (!toImage || !toTable) return null;
  return { at: applyH(toImage, TABLE.L / 2, TABLE.W / 2), moving, toTable, corners: c };
}

const toUnit = (c) => Object.fromEntries(Object.entries(c).map(([k, [x, y]]) => [k, [x / S.procW, y / S.procH]]));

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
  // The table's colour, from spots across it that are in the picture
  // (clear of the lines).
  const img = S.still?.img ?? pctx.getImageData(0, 0, S.procW, S.procH);
  const spots = [];
  for (const u of [0.15, 0.3, 0.4, 0.6, 0.7, 0.85]) {
    for (const v of [0.25, 0.75]) {
      const [x, y] = applyH(H.toImage, u * TABLE.L, v * TABLE.W);
      if (x > 4 && y > 4 && x < S.procW - 4 && y < S.procH - 4) spots.push([x, y]);
    }
  }
  const table = spots.length
    ? [0, 1, 2].map((k) => Math.round(spots.reduce((sum, p) => sum + pixelAvg(img, p)[k], 0) / spots.length))
    : calib?.table ?? null;
  rememberTable();
  calib = { ...(calib || {}), corners: toUnit(q), cornersBy: 'taps', table };
  configureTracker();
  updateRef();
  saveCalib();
  endCorners();
  toast('Table set from your 4 corners');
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

// The magnifier: three times closer, from the full-size camera picture (or
// the paused one), above the finger (below it near the top of the screen).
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
  const src = S.still?.canvas ?? video;
  const k = (S.still ? src.width : video.videoWidth) / rect.w; // picture pixels per screen pixel
  const span = (size / zoom) * k;
  const vx = (at.x - rect.x) * k;
  const vy = (at.y - rect.y) * k;
  const g = loupe.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#000';
  g.fillRect(0, 0, size, size);
  g.imageSmoothingEnabled = false;
  g.drawImage(src, vx - span / 2, vy - span / 2, span, span, 0, 0, size, size);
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
  if (!S.calibrating || !S.procW || S.grab || S.press || S.finding) return;
  // The picture holds still from the moment of the touch: whatever is
  // placed is placed on it, however the phone wobbles meanwhile. It stays
  // paused until the corners are placed (or Done), or the finger lifts.
  pausePicture();
  const at = pointerAt(e);
  if (S.tool === 'corners') {
    if (S.cornerTaps.length >= 4) return;
    S.press = at;
    capture(e);
    showLoupe(inPicture(at) ? at : null);
    return;
  }
  const rect = videoRect();
  // A corner or the net handle under the finger: drag it.
  const corners = cornersPx();
  let grab = null;
  if (corners) {
    let best = S.tool === 'adjust' ? 36 : 30;
    for (const n of ['nl', 'nr', 'fr', 'fl']) {
      const [x, y] = toScreen(rect, ...corners[n]);
      const d = Math.hypot(x - at.x, y - at.y);
      if (d < best) {
        best = d;
        grab = { kind: 'corner', key: n, dx: x - at.x, dy: y - at.y };
      }
    }
    const net = netHandle();
    if (net) {
      const [x, y] = toScreen(rect, ...net.at);
      const d = Math.hypot(x - at.x, y - at.y);
      if (d < 32 && d < best) grab = { kind: 'net', ...net };
    }
  }
  if (grab) {
    S.grab = { ...grab, before: tableState(), moved: false };
    capture(e);
    if (grab.kind === 'corner') {
      const p = { x: at.x + grab.dx, y: at.y + grab.dy };
      showLoupe(inPicture(p) ? p : null);
    }
    return;
  }
  if (S.tool === 'adjust') return; // only the handles move here
  const [px, py] = toProc(rect, at.x, at.y);
  if (px < 0 || py < 0 || px >= S.procW || py >= S.procH) return resumePicture();
  const frame = S.still?.img ?? pctx.getImageData(0, 0, S.procW, S.procH);
  if (S.tool === 'ball') {
    const rgb = pickBallColor(frame, px, py, Math.max(6, Math.round(S.procW / 60)));
    resumePicture();
    if (!rgb) return toast('Could not see a ball there. Hold it against a plain background and tap it.');
    calib = { ...(calib || {}), ball: rgb, ballKind: 'tap' };
    S.tool = null;
    configureTracker();
    toast('Ball colour saved');
    renderCalib();
    return;
  }
  // Finding it takes a moment: say so.
  S.finding = true;
  toast('Finding the table\u2026', 1200);
  findByTap(frame, px, py).then((lines) => {
    S.finding = false;
    tableFromTap(frame, px, py, lines);
  });
});

// The table from a tap at (px, py) on its top in frame (the paused
// picture), by its white lines (tablefind.js), which works from anywhere:
// beside it or at an end, close up, with its ends or its near edge off
// the picture. Off the page, on the picture itself; and if that finds
// nothing, on a bigger copy of the paused picture, where the lines of a
// table further off show better.
async function findByTap(frame, px, py) {
  const f0 = lensF() * longSide();
  const big = S.still?.canvas;
  // Looking for the same table again (it was lost, or the picture
  // changed): its colour as found before counts too, as from where the
  // phone is now it can look paler.
  const rgb = calib?.table && (S.findAnew || !S.lockOk) ? calib.table : null;
  const first = await finder.run({ kind: 'tap', width: frame.width, height: frame.height, data: new Uint8ClampedArray(frame.data), tap: [px, py], f0, rgb });
  if ((first && !first.fail) || !big || big.width < 1.5 * S.procW) return first;
  const w = Math.min(960, big.width), h = Math.round((w * big.height) / big.width), k = w / S.procW;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(big, 0, 0, w, h);
  const img = g.getImageData(0, 0, w, h);
  const res = await finder.run({ kind: 'tap', width: w, height: h, data: img.data, tap: [px * k, py * k], f0: f0 * k, rgb });
  if (!res || res.fail) return first;
  return { ...res, corners: Object.fromEntries(Object.entries(res.corners).map(([q, [x, y]]) => [q, [x / k, y / k]])), f: res.f / k };
}

// The table from a tap, found (or not) by its lines: else by its colour,
// as before, and failing that a rough box to drag into place.
function tableFromTap(frame, px, py, lines) {
  const f0 = lensF() * longSide();
  let res = null;
  if (lines && !lines.fail) {
    res = { corners: lines.corners, color: lines.rgb, cut: !Object.values(lines.seen).every(Boolean), byLines: true, f: lines.f / longSide() };
  } else {
    const fill = detectTable(frame, px, py, { f0 });
    if (fill) res = fill;
  }
  if (!res && (missedBecause === 'near' || missedBecause === 'far') && lines?.fail !== 'tap') {
    resumePicture();
    return toast(missedBecause === 'near'
      ? 'Couldn\u2019t find the table. Tilt the camera down so the near edge of the table is in the picture, then tap the table again.'
      : 'Couldn\u2019t find the table. Get all of the table top\u2019s width in the picture, then tap it again, or tap its 4 corners.', 5000);
  }
  rememberTable();
  let adjust = null;
  if (!res) {
    // Fall back to a rough box around the tap, to drag into place.
    const w = S.procW * 0.32, h = S.procH * 0.1;
    const box = { nl: [px - w, py + h], nr: [px + w, py + h], fr: [px + w * 0.7, py - h], fl: [px - w * 0.7, py - h] };
    calib = { ...(calib || {}), corners: toUnit(box), cornersBy: 'guess', f: null };
    adjust = 'guess';
  } else {
    calib = { ...(calib || {}), corners: toUnit(res.corners), cornersBy: res.cut ? 'estimate' : 'tap', table: res.color.map(Math.round), f: res.f ?? null };
    // The colour fill only guesses where the ends are: check it. The
    // lines say, from the whole table's shape.
    if (res.cut && !res.byLines) adjust = 'estimate';
    else toast(res.cut ? 'Table found. Its ends are off the picture, so they\u2019re worked out from what\u2019s in view.' : 'Table found', res.cut ? 4000 : 2000);
  }
  S.tool = calib.ball ? null : 'ball';
  configureTracker();
  updateRef();
  saveCalib();
  if (adjust) startAdjust(adjust); // on the paused picture still
  else {
    resumePicture();
    renderCalib();
  }
}
overlay.addEventListener('pointermove', (e) => {
  if (S.press) {
    S.press = pointerAt(e);
    showLoupe(inPicture(S.press) ? S.press : null);
    return;
  }
  const g = S.grab;
  if (!g) return;
  const rect = videoRect();
  const at = pointerAt(e);
  if (g.kind === 'corner') {
    const p = { x: at.x + g.dx, y: at.y + g.dy };
    const [px, py] = toProc(rect, p.x, p.y);
    calib.corners = { ...calib.corners, [g.key]: [px / S.procW, py / S.procH] };
    showLoupe(inPicture(p) ? p : null);
  } else {
    const [px, py] = toProc(rect, at.x, at.y);
    const moved = slideNet(g.corners, applyH(g.toTable, px, py)[0], g.moving);
    if (moved) calib.corners = toUnit(moved);
  }
  g.moved = true;
});
const endDrag = (e) => {
  if (S.press) {
    const at = S.press;
    S.press = null;
    showLoupe(null);
    if (e.type !== 'pointerup') return;
    const [px, py] = toProc(videoRect(), at.x, at.y);
    S.cornerTaps.push([px / S.procW, py / S.procH]);
    renderCornerBar();
    if (S.cornerTaps.length === 4) finishCorners();
    return;
  }
  const g = S.grab;
  if (!g) return;
  S.grab = null;
  showLoupe(null);
  // Adjusting keeps the picture paused until Done; a drag from the setup
  // panel lets it go with the finger.
  if (S.tool !== 'adjust') resumePicture();
  if (!g.moved) return;
  const cut = e.type !== 'pointerup';
  if (cut || !isConvex(['nl', 'nr', 'fr', 'fl'].map((k) => calib.corners[k]))) {
    // Put it back: the move was cut short, or folded the table up.
    setTable(g.before);
    if (!cut) toast('That would fold the table over, so the corner went back.');
    return;
  }
  rememberTable(g.before);
  if (calib.cornersBy !== 'taps') calib.cornersBy = 'dragged';
  configureTracker();
  updateRef();
  saveCalib();
  renderCalib();
  if (S.tool === 'adjust') renderCornerBar();
};
overlay.addEventListener('pointerup', endDrag);
overlay.addEventListener('pointercancel', endDrag);
// The browser let go of the finger without a pointerup (after one, this
// finds nothing left to do).
overlay.addEventListener('lostpointercapture', endDrag);

// =============================================================== demo ===

async function calibrateDemo() {
  const d = S.demo;
  // Give the background model a moment (and a slow device its first few
  // pictures), then find the table like a user tap would.
  const from = S.frames;
  await new Promise((r) => setTimeout(r, 400));
  for (let k = 0; k < 50 && S.frames - from < 5; k++) await new Promise((r) => setTimeout(r, 100));
  if (S.demo !== d) return; // left the demo meanwhile
  const [sx, sy] = d.tableSeed();
  const frame = pctx.getImageData(0, 0, S.procW, S.procH);
  const f0 = (d.f / 1280) * S.procW;
  const lines = findTable(frame, [sx * S.procW, sy * S.procH], { f0 });
  const byLines = lines && !lines.fail;
  const res = byLines ? lines : detectTable(frame, sx * S.procW, sy * S.procH, { f0 });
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
  // The table's colour and the lens, as a tap would find them: for finding
  // the table again if the camera moves (look.place, demoPlace).
  const rgb = byLines ? lines.rgb : res?.color;
  const f = byLines && corners !== truth ? lines.f / longSide() : d.f / 1280;
  calib = { corners, ball: d.theme.ball, ballKind: 'demo', table: rgb ? rgb.map(Math.round) : null, f };
  setRef(frame);
  configureTracker();
  updateDemoBadge();
  // Opened the setup panel while the table was being found: scoring starts
  // when it is closed.
  if (S.calibrating) return renderCalib();
  syncServer();
  referee.start(now());
  dealIn();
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

$('#version').textContent = `Version ${VERSION}.`;
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  // A new version is looked for whenever the app is opened or comes back
  // to the front (a phone often keeps it open in the background for days),
  // and it loads straight away on the start screen, or once back there
  // after a match.
  const had = !!navigator.serviceWorker.controller; // none: the first visit, already the newest
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!had) return;
    if ($('#stage').hidden) location.reload();
    else if (!S.updateReady) {
      S.updateReady = true;
      toast('A new version is ready. It loads when you go back to the start screen.', 5000);
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => {});
  });
}

renderForm();
window.__ppc = {
  S, referee, tracker, settings, renderHud, award, replays, player, lock, follow, shareView,
  showReplay(clip, meta) { S.replayPending = null; S.replay = { clip, meta }; openReplay(); },
  get calib() { return calib; },
};
