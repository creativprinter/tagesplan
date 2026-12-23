// Keeps the app openable without a network. Only the signed-in app page is stored, never the sign-in page.
const CACHE = 'tagesplan-shell-v1';
const PATIENCE = 2500;
const GIVE_UP = 15000;
const pause = ms => new Promise(done => setTimeout(done, ms, null));
const stored = () => caches.match('/__app').catch(() => undefined);

// Resolves only when the whole page has arrived and is stored.
async function refresh(req) {
  const before = await stored();
  const res = await fetch(req);
  const kind = res.headers.get('x-tp-app');
  if (res.ok && kind === '1') {
    await res.clone().arrayBuffer();   // a connection that breaks off halfway counts as no answer
    // signed out in the meantime: the copy was removed on purpose
    if (!before || await stored()) { try { await (await caches.open(CACHE)).put('/__app', res.clone()); } catch (e) {} }
  } else if (res.ok && kind === '0') {
    try { await (await caches.open(CACHE)).delete('/__app'); } catch (e) {}
  }
  return res;
}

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
  const load = refresh(req);
  // the page may already be on screen from the stored copy while this still runs
  event.waitUntil(Promise.race([load.catch(() => {}), pause(GIVE_UP)]));
  event.respondWith((async () => {
    const copy = await stored();
    if (!copy) return load.catch(() => new Response('Offline', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } }));
    // connected but nothing arrives: start from the stored copy instead of an empty screen
    const fresh = await Promise.race([load.catch(() => null), pause(PATIENCE)]);
    return fresh && fresh.status < 500 ? fresh : copy;
  })());
});
