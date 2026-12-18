// The flip scoreboard: white cards hanging on red rings from a blue stand,
// like the scoreboards beside club tables. Raising a score lifts the front
// card up and over the rings to the back, which shows the next card; taking
// a point back brings the card back over the top and drops it in front.
//
// Sizes are in ems of the stand's font size, which is one card height: the
// CSS sets it to fit the screen.

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

// Where the rings go through each kind of card, across its width.
const RING_SPOTS = { big: [0.22, 0.5, 0.78], small: [0.5] };

// One ring, in units of 0.005 card heights. It comes out of the card's hole
// (y 56), loops over the stand's rod and goes down behind it (y 29). The
// card's top edge is at y 40; the card turns about the line through the holes.
const RING_PATH = 'M5 56V9a4 4 0 0 1 8 0v20';
const RING = '<svg viewBox="0 0 18 60" aria-hidden="true" focusable="false">'
  + '<ellipse class="hole" cx="5" cy="56" rx="3.3" ry="2.3"/>'
  + `<path class="r-edge" d="${RING_PATH}"/>`
  + `<path class="r-body" transform="translate(-.5 0)" d="${RING_PATH}"/>`
  + '<path class="r-shine" transform="translate(-1.3 0)" d="M5 53V9a4 4 0 0 1 8 0v18"/>'
  + '</svg>';

// A card going over to the back: a quick lift that slows as it passes over
// the top, then falls away behind the stand.
const UP_MS = 620;
const UP = [
  { transform: 'rotateX(0deg)', easing: 'cubic-bezier(.3,.05,.3,1)' },
  { transform: 'rotateX(168deg)', offset: 0.62, easing: 'cubic-bezier(.55,0,.95,.55)' },
  { transform: 'rotateX(255deg)' },
];
// A card coming back over the top, falling onto the stack and bouncing once.
const DOWN_MS = 660;
const DOWN = [
  { transform: 'rotateX(255deg)', easing: 'cubic-bezier(.1,.5,.4,1)' },
  { transform: 'rotateX(168deg)', offset: 0.3, easing: 'cubic-bezier(.6,0,.95,.6)' },
  { transform: 'rotateX(0deg)', offset: 0.8, easing: 'cubic-bezier(.2,.7,.4,1)' },
  { transform: 'rotateX(7deg)', offset: 0.9, easing: 'ease-in' },
  { transform: 'rotateX(0deg)' },
];
// Behind the rod the card fades from view. The fade goes on each face, not
// on the turning card: opacity there would flatten it, and its back would
// show the front's number through it.
const UP_FADE = [{ opacity: 1 }, { opacity: 1, offset: 0.62 }, { opacity: 0 }];
const DOWN_FADE = [{ opacity: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 1 }];
// Light on the turning card: its face dims as it tips away from the light,
// its back is in shadow until it stands up over the rings.
const UP_FRONT = [{ opacity: 0 }, { opacity: 0.22, offset: 0.3 }, { opacity: 0.22 }];
const UP_BACK = [{ opacity: 0.55 }, { opacity: 0.5, offset: 0.3 }, { opacity: 0.06, offset: 0.62 }, { opacity: 0.4 }];
const DOWN_FRONT = [{ opacity: 0.22 }, { opacity: 0.22, offset: 0.55 }, { opacity: 0, offset: 0.8 }, { opacity: 0 }];
const DOWN_BACK = [{ opacity: 0.4 }, { opacity: 0.06, offset: 0.3 }, { opacity: 0.55, offset: 0.55 }, { opacity: 0.55 }];
// The turning card's shadow on the card underneath.
const UP_CAST = [
  { opacity: 0, transform: 'scaleY(1)' },
  { opacity: 0.5, transform: 'scaleY(0.85)', offset: 0.12 },
  { opacity: 0, transform: 'scaleY(0.3)', offset: 0.42 },
  { opacity: 0, transform: 'scaleY(0.3)' },
];
const DOWN_CAST = [
  { opacity: 0, transform: 'scaleY(0.3)' },
  { opacity: 0, transform: 'scaleY(0.3)', offset: 0.55 },
  { opacity: 0.45, transform: 'scaleY(0.85)', offset: 0.74 },
  { opacity: 0, transform: 'scaleY(1)', offset: 0.8 },
  { opacity: 0, transform: 'scaleY(1)' },
];

// Fills an empty .stack (class big or small) with its cards and rings.
export function buildStack(el) {
  const kind = el.classList.contains('small') ? 'small' : 'big';
  el.innerHTML = '<div class="pages"><i></i><i></i></div>'
    + '<div class="card"><b class="num"></b><i class="cast"></i></div>'
    + '<div class="rings">'
    + RING_SPOTS[kind].map((x) => `<i class="ring" style="left:${x * 100}%">${RING}</i>`).join('')
    + '</div>';
  el._st = { shown: null, anims: [], leaves: [], seq: 0 };
}

// A blank card in front, so the next setCard deals the number in over the top.
export function blankCard(el) {
  settle(el);
  el._st.shown = '';
  show(el, '');
}

// Shows value on the stack. With animate, a higher number lifts the old card
// over to the back; a lower one brings cards back over the top (several in a
// quick fan when it drops by more than one, as when a new game starts).
export function setCard(el, value, { animate = false, delay = 0 } = {}) {
  const st = el._st;
  const v = value == null ? '' : String(value);
  if (st.shown === v) return;
  const from = st.shown;
  st.shown = v;
  settle(el);
  if (!animate || from === null || reduceMotion.matches) return show(el, v);
  const a = Number(from);
  const b = Number(v);
  if (from !== '' && v !== '' && b > a) {
    show(el, v);
    lift(el, from, delay);
    return;
  }
  show(el, from);
  const steps = from === '' || v === '' ? [v] : backSteps(a, b);
  const seq = st.seq;
  steps.forEach((x, i) => {
    const last = i === steps.length - 1;
    drop(el, x, delay + i * 120, last ? () => { if (st.seq === seq) show(el, v); } : null);
  });
}

// The cards that come back over the top going from a down to b: the one just
// before a, then a few more, ending on b.
function backSteps(a, b) {
  const n = Math.min(4, a - b);
  if (n <= 1) return [b];
  return Array.from({ length: n }, (_, i) => Math.round(a - 1 - (i * (a - 1 - b)) / (n - 1)));
}

function show(el, text) {
  fit(el.querySelector('.card .num'), text);
}

function fit(num, text) {
  num.textContent = text;
  num.style.setProperty('--digits', Math.max(2, String(text).length));
}

// Stops any flip in progress; the caller then sets the front card.
function settle(el) {
  const st = el._st;
  st.seq++;
  for (const a of st.anims) a.cancel();
  for (const l of st.leaves) l.remove();
  st.anims = [];
  st.leaves = [];
}

function leaf(el, text) {
  const lf = document.createElement('div');
  lf.className = 'leaf';
  lf.innerHTML = '<div class="face front"><b class="num"></b><i class="shade"></i></div>'
    + '<div class="face back"><i class="shade"></i></div>';
  fit(lf.querySelector('.num'), text);
  el.querySelector('.rings').before(lf);
  return lf;
}

function lift(el, text, delay) {
  const lf = leaf(el, text);
  const o = { duration: UP_MS, delay, fill: 'both' };
  run(el, lf, [
    lf.animate(UP, o),
    ...[...lf.children].map((face) => face.animate(UP_FADE, o)),
    lf.querySelector('.front .shade').animate(UP_FRONT, o),
    lf.querySelector('.back .shade').animate(UP_BACK, o),
    el.querySelector('.cast').animate(UP_CAST, o),
  ]);
}

function drop(el, text, delay, onLand) {
  const lf = leaf(el, text);
  const o = { duration: DOWN_MS, delay, fill: 'both' };
  run(el, lf, [
    lf.animate(DOWN, o),
    ...[...lf.children].map((face) => face.animate(DOWN_FADE, o)),
    lf.querySelector('.front .shade').animate(DOWN_FRONT, o),
    lf.querySelector('.back .shade').animate(DOWN_BACK, o),
    el.querySelector('.cast').animate(DOWN_CAST, o),
  ], onLand);
}

function run(el, lf, anims, onDone) {
  const st = el._st;
  st.leaves.push(lf);
  st.anims.push(...anims);
  anims[0].finished.then(() => {
    onDone?.();
    lf.remove();
    // Let go of the held end states (the shadow is back to none by then).
    for (const a of anims) a.cancel();
    st.leaves = st.leaves.filter((x) => x !== lf);
    st.anims = st.anims.filter((x) => !anims.includes(x));
  }, () => {}); // cancelled: settle() has already cleaned up
}
