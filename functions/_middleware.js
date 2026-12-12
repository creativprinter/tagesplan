import { sessionStatus } from './_lib/core.js';

const page = (text, isApp) =>
  new Response(text, {
    headers: {
      'x-tp-app': isApp ? '1' : '0',
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'x-frame-options': 'DENY',
    },
  });

export async function onRequest({ request, env, next }) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path.startsWith('/api/')) return next();
  if (path === '/private' || path.startsWith('/private/')) return new Response('Not found', { status: 404 });

  if (['/', '/index.html', '/app', '/app.html'].includes(path)) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    let allowed = false;
    try {
      if (env.SECRET) {
        const s = await sessionStatus(request, env);
        // a valid signature is enough while the database is down, the app itself keeps working offline
        allowed = s.state === 'ok' || s.state === 'unavailable';
      }
    } catch (e) {
      allowed = false;
    }
    const asset = await env.ASSETS.fetch(new Request(new URL(allowed ? '/private/app.txt' : '/private/gate.txt', url)));
    return page(await asset.text(), allowed);
  }

  if (path === '/admin' || path === '/admin.html') {
    const res = await next();
    const out = new Response(res.body, res);
    out.headers.set('cache-control', 'no-store');
    out.headers.set('x-frame-options', 'DENY');
    out.headers.set('referrer-policy', 'no-referrer');
    out.headers.set('x-content-type-options', 'nosniff');
    return out;
  }

  return next();
}
