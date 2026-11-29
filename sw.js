// PB Clips offline cache. The app files are cached; /api and Gemini calls always use the network.
const CACHE = 'pbclips-v4';
const SHELL = ['./', './index.html', './church-key.js', './logo.png', './manifest.webmanifest', './icon-192.png', './icon-512.png',
  './vendor/mediabunny.min.mjs', './vendor/mediabunny-aac-encoder.min.mjs'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.pathname.startsWith('/api/') || u.hostname.includes('generativelanguage')) return;
  if (u.origin === location.origin) {
    if (u.pathname.includes('/vendor/')) { e.respondWith(caches.match(e.request).then(r => r || fetch(e.request))); return; }
    e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request)));
    return;
  }
  if (u.hostname.includes('fonts.g')) e.respondWith(caches.open(CACHE).then(c => c.match(e.request).then(r => r || fetch(e.request).then(n => { c.put(e.request, n.clone()); return n; }))));
});
