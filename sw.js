/* Filmkeus: alleen de eigen bestanden in cache, zodat de app offline start. Versie gelijk houden met VERSION in js/app.js. */
'use strict';
const CACHE = 'filmkeus-0.2.1';
const FILES = ['./', './index.html', './style.css', './js/app.js', './js/taste.js', './js/store.js', './js/api.js', './js/demo.js',
  './manifest.webmanifest', './assets/icon-192.png', './assets/icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE)
  .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(keys => Promise.all(keys.filter(k => k.startsWith('filmkeus-') && k !== CACHE).map(k => caches.delete(k))))
  .then(() => self.clients.claim())));
// Alleen eigen bestanden: TMDB, OMDb en JustWatch-verzoeken worden niet onderschept en nooit gecachet.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request)));
});
