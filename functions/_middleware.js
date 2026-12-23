import { sessionStatus } from './_lib/core.js';
import { APP_HTML, GATE_HTML } from './_lib/pages.js';

const release = APP_HTML.match(/APP_VERSION\s*=\s*'(\d+v\d+)'/)?.[1];
const page = (text, isApp) =>
  new Response(text, {
    headers: {
      ...(isApp && release ? { 'x-tp-version': release } : {}),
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
  // removed page: answer here, otherwise an old copy could still come from the edge cache
  if (/^\/peptid-projekt(\.html|\/)?$/.test(path)) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });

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
    return page(allowed ? APP_HTML : GATE_HTML, allowed);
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
