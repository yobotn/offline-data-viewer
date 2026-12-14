// Caches the app's own static files so it opens with no connection after the first visit.
// It never sees user data: files are read in the page with FileReader, not fetched.
const CACHE = 'odv-v7';
const FILES = ['./', './index.html', './style.css?v=7', './parsers.js?v=7', './diff.js?v=7', './app.js?v=7', './favicon.svg', './icon-192.png', './manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Network first (revalidating the HTTP cache) so updates arrive; cache when offline.
  e.respondWith(
    fetch(url.href, { cache: 'no-cache' }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request).then((r) => r || caches.match('./index.html')))
  );
});
