// Keeps the app openable without a network. Only the signed-in app page is stored, never the sign-in page.
const CACHE = 'tagesplan-shell-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin && url.pathname.startsWith('/fonts/')) {
    event.respondWith(caches.open(CACHE).then(async cache => (await cache.match(req)) || fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; })));
    return;
  }
  if (req.mode !== 'navigate') return;
  if (url.origin !== self.location.origin || (url.pathname !== '/' && url.pathname !== '/index.html')) return;
  event.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && res.headers.get('x-tp-app') === '1') {
        const cache = await caches.open(CACHE);
        await cache.put('/__app', res.clone());
      }
      return res;
    } catch (e) {
      const hit = await caches.match('/__app');
      return hit || new Response('Offline', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
  })());
});
