import { sessionFrom } from './_lib/core.js';

const page = text =>
  new Response(text, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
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
      allowed = !!(env.SECRET && env.DB && (await sessionFrom(request, env)));
    } catch (e) {
      allowed = false;
    }
    const asset = await env.ASSETS.fetch(new Request(new URL(allowed ? '/private/app.txt' : '/private/gate.txt', url)));
    return page(await asset.text());
  }

  return next();
}
