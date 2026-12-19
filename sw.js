// Offline support: keep the app's files on the phone.
const VERSION = 'rallycam-v15'; // and VERSION in js/app.js
const FONTS = 'rallycam-fonts-v1';
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
const FILES = [
  './', 'index.html', 'css/style.css', 'manifest.webmanifest',
  'js/app.js', 'js/match.js', 'js/referee.js', 'js/vision.js', 'js/geometry.js', 'js/demo.js',
  'js/replay.js', 'js/replay-player.js', 'js/replay-worker.js', 'js/rally.js', 'js/shotmap.js', 'js/spin.js', 'js/board.js', 'js/lock.js',
  'js/steady.js', 'js/tablefind.js', 'js/find-worker.js',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

// Fetches skip the browser's own HTTP cache, so a new version is never
// mixed with older copies of some files.
self.addEventListener('install', (e) => {
  const reqs = FILES.map((f) => new Request(f, { cache: 'reload' }));
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(reqs)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== FONTS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  // The typeface: keep the first copy and use it from then on, offline too.
  if (FONT_HOSTS.includes(url.hostname)) {
    e.respondWith(
      caches.open(FONTS).then((c) =>
        c.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
          if (res.ok) c.put(e.request, res.clone());
          return res;
        }))),
    );
    return;
  }
  if (url.origin !== location.origin) return;
  // The app's own files: network first (so updates show up), cache when
  // offline. 'no-cache' asks the server every time: a quick "not modified"
  // when nothing changed.
  const fresh = e.request.mode === 'navigate'
    ? new Request(e.request.url, { cache: 'no-cache' })
    : new Request(e.request, { cache: 'no-cache' });
  e.respondWith(
    fetch(fresh)
      .then((res) => {
        // Keep good copies only, so an error page never stands in offline.
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('index.html'))),
  );
});
