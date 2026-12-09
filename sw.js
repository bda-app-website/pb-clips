// PB Studio offline cache. The app files are cached; /api and Gemini calls always use the network.
const CACHE = 'pbstudio-v17';
const SHELL = ['./', './index.html', './church-key.js', './logo.png', './manifest.webmanifest', './icon-192.png', './icon-512.png',
  './vendor/mediabunny.min.mjs', './vendor/mediabunny-aac-encoder.min.mjs', './music/gentle-worship.m4a', './music/hope-rising.m4a', './music/joyful-fellowship.m4a', './music/playful-fun.m4a', './music/quiz-countdown.m4a', './logos/aurora-wordmark.png', './logos/aurora-wordmark-deep.png', './logos/sunset-trilingual.png', './logos/sunset-trilingual-deep.png', './logos/gold-script.png', './logos/gold-script-deep.png', './logos/emerald-shield.png', './logos/midnight-badge.png', './logos/stained-glass-arch.png', './logos/hexagon-light.png', './logos/rose-diamond.png', './logos/rose-diamond-deep.png', './logos/teal-pb.png', './logos/charcoal-gold-wordmark.png', './logos/classic-red.png', './logos/navy-gold-seal.png', './logos/royal-purple-cross.png', './logos/sunrise-bible.png', './logos/teal-modern.png', './sfx/applause.m4a', './sfx/boing.m4a', './sfx/buzzer.m4a', './sfx/ding.m4a', './sfx/drumroll.m4a', './sfx/pop.m4a', './sfx/tada.m4a', './sfx/tick.m4a', './sfx/whoosh.m4a', './apple-touch-icon.png', './studio-logo.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => Promise.allSettled(SHELL.map(f => c.add(f)))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.pathname.includes('/api/') || u.hostname.includes('generativelanguage')) return;
  if (u.origin === location.origin) {
    if (u.pathname.includes('/vendor/')) { e.respondWith(caches.match(e.request).then(r => r || fetch(e.request))); return; }
    e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request)));
    return;
  }
  if (u.hostname.includes('fonts.g')) e.respondWith(caches.open(CACHE).then(c => c.match(e.request).then(r => r || fetch(e.request).then(n => { c.put(e.request, n.clone()); return n; }))));
});
