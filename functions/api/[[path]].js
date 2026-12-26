import { json, randomHex, sha256, ipHash, isAdmin, getDb, makeCookie, clearCookie, sessionStatus } from '../_lib/core.js';

const MAX_DOC = 200000;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,120}\.[^\s@]{2,}$/;

async function readJson(request, max) {
  const text = await request.text();
  if (text.length > max) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

function notify(ctx, text) {
  const topic = ctx.env.NTFY_TOPIC;
  if (!topic || !/^[A-Za-z0-9_-]{8,64}$/.test(topic)) return;
  ctx.waitUntil(
    fetch('https://ntfy.sh/' + topic, {
      method: 'POST',
      body: text,
      headers: { Title: 'Baraka-Plan - neue Anfrage', Click: new URL(ctx.request.url).origin + '/admin', Priority: 'high', Tags: 'bell' },
    }).catch(() => {})
  );
}

async function requestAccess(ctx) {
  const { request, env } = ctx;
  const body = await readJson(request, 2000);
  if (!body) return json({ error: 'bad-request' }, 400);
  const email = String(body.email || '').trim().toLowerCase();
  const name = String(body.name || '').trim().slice(0, 60);
  const lang = ['de', 'en', 'ar', 'ru'].includes(body.lang) ? body.lang : 'de';
  if (email.length > 150 || !EMAIL.test(email)) return json({ error: 'email' }, 400);

  const db = await getDb(env);
  const now = Date.now();
  const ip = await ipHash(env, request.headers.get('cf-connecting-ip') || '');
  const recent = await db.prepare('SELECT COUNT(*) AS n FROM requests WHERE ip = ? AND created > ?').bind(ip, now - 3600000).first();
  const pending = await db.prepare("SELECT COUNT(*) AS n FROM requests WHERE status = 'pending'").first();
  if (recent.n >= 5 || pending.n >= 200) return json({ error: 'rate' }, 429);
  if (env.REVIEW_CODE && email === REVIEW_EMAIL) return await reviewAccess(env, db, name, lang, ip, now);

  const id = randomHex(16);
  const poll = randomHex(16);
  // a new request replaces an older waiting one of the same e-mail, so the list stays clean
  await db.batch([
    db.prepare("DELETE FROM requests WHERE email = ? AND status = 'pending'").bind(email),
    db.prepare('INSERT INTO requests (id, poll, email, name, lang, ip, status, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(id, await sha256(poll), email, name, lang, ip, 'pending', now),
  ]);
  notify(ctx, (name || 'Ohne Name') + ' (' + email + ')');
  return json({ poll });
}

// One separate demo account for the store review. It never touches other accounts or the administration.
// Without the Cloudflare setting REVIEW_CODE (at least 12 characters) this way in does not exist.
const REVIEW_EMAIL = 'store-review@baraka-plan.app';
async function reviewAccess(env, db, name, lang, ip, now) {
  const given = await sha256(name), wanted = await sha256(String(env.REVIEW_CODE));
  let diff = String(env.REVIEW_CODE).length >= 12 ? 0 : 1;
  for (let i = 0; i < wanted.length; i++) diff |= wanted.charCodeAt(i) ^ given.charCodeAt(i);
  const poll = randomHex(16);
  // wrong codes are stored as denied, so they count against the hourly limit
  await db.prepare('INSERT INTO requests (id, poll, email, name, lang, ip, status, created, decided) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(randomHex(16), await sha256(poll), REVIEW_EMAIL, 'Store-Review', lang, ip, diff ? 'denied' : 'approved', now, now).run();
  return json({ poll });
}

async function status(ctx) {
  const { request, env } = ctx;
  const poll = new URL(request.url).searchParams.get('poll') || '';
  if (!/^[0-9a-f]{32}$/.test(poll)) return json({ status: 'unknown' });
  const db = await getDb(env);
  const row = await db.prepare('SELECT id, status FROM requests WHERE poll = ?').bind(await sha256(poll)).first();
  if (!row) return json({ status: 'unknown' });
  if (row.status === 'approved') return json({ status: 'approved' }, 200, { 'set-cookie': await makeCookie(env, row.id) });
  return json({ status: row.status });
}

async function data(ctx) {
  const { request, env } = ctx;
  const s = await sessionStatus(request, env);
  if (s.state === 'unavailable') return json({ error: 'unavailable' }, 503);
  if (s.state !== 'ok') return json({ error: 'auth' }, 401);
  const session = s.session;
  const db = await getDb(env);

  if (request.method === 'GET') {
    const row = await db.prepare('SELECT data, updated FROM users WHERE email = ?').bind(session.email).first();
    if (!row) return json({ data: null, updated: 0 });
    return json({ data: JSON.parse(row.data), updated: row.updated });
  }

  if (request.method === 'PUT') {
    const body = await readJson(request, MAX_DOC);
    const doc = body && body.data;
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.tasks) || doc.tasks.length > 2000) return json({ error: 'bad-request' }, 400);
    const base = body.base;
    if (Number.isSafeInteger(base) && base >= 0) {
      // the client says which version it read; if the account changed since then, it has to merge again
      const next = Math.max(Date.now(), base + 1);
      const saved = base === 0
        ? await db.prepare('INSERT INTO users (email, data, updated) VALUES (?, ?, ?) ON CONFLICT(email) DO NOTHING RETURNING updated').bind(session.email, JSON.stringify(doc), next).first()
        : await db.prepare('UPDATE users SET data = ?, updated = ? WHERE email = ? AND updated = ? RETURNING updated').bind(JSON.stringify(doc), next, session.email, base).first();
      if (!saved) return json({ error: 'conflict' }, 409);
      return json({ updated: next });
    }
    // answer with the stamp that was really stored (it may be one above the clock)
    const row = await db
      .prepare('INSERT INTO users (email, data, updated) VALUES (?, ?, ?) ON CONFLICT(email) DO UPDATE SET data = excluded.data, updated = MAX(excluded.updated, users.updated + 1) RETURNING updated')
      .bind(session.email, JSON.stringify(doc), Date.now())
      .first();
    return json({ updated: row.updated });
  }

  return json({ error: 'method' }, 405);
}

// Cloudflare knows the rough location of every visitor, so no permission prompt is needed.
function where({ request }) {
  const cf = request.cf || {};
  const lat = parseFloat(cf.latitude);
  const lon = parseFloat(cf.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return json({});
  return json({ lat, lon, city: String(cf.city || '').slice(0, 80), country: String(cf.country || '').slice(0, 2) });
}

async function health({ env }) {
  try {
    const db = await getDb(env);
    const row = await db.prepare('SELECT 1 AS ok').first();
    return json({ ok: !!row && row.ok === 1 });
  } catch (e) {
    return json({ ok: false }, 503);
  }
}

async function me(ctx) {
  const { request, env } = ctx;
  const s = await sessionStatus(request, env);
  if (s.state === 'unavailable') return json({ error: 'unavailable' }, 503);
  if (s.state !== 'ok') return json({ error: 'auth' }, 401);
  if (request.method === 'GET') return json({ email: s.session.email, name: s.session.name || '' });
  if (request.method === 'DELETE') {
    const db = await getDb(env);
    await db.batch([db.prepare('DELETE FROM users WHERE email = ?').bind(s.session.email), db.prepare('DELETE FROM requests WHERE email = ?').bind(s.session.email)]);
    return json({ ok: true }, 200, { 'set-cookie': clearCookie() });
  }
  return json({ error: 'method' }, 405);
}

async function admin(ctx, route) {
  const { request, env } = ctx;
  if (!isAdmin(request, env)) return json({ error: 'auth' }, 401);
  const db = await getDb(env);

  if (route === 'admin/list' && request.method === 'GET') {
    const rows = await db
      .prepare('SELECT r.id, r.name, r.email, r.lang, r.status, r.created, r.decided, u.updated AS saved FROM requests r LEFT JOIN users u ON u.email = r.email ORDER BY r.created DESC LIMIT 300')
      .all();
    return json({ requests: rows.results || [] });
  }

  if (route === 'admin/export' && request.method === 'GET') {
    const users = await db.prepare('SELECT email, data, updated FROM users ORDER BY email LIMIT 5000').all();
    const reqs = await db.prepare('SELECT id, name, email, lang, status, created, decided FROM requests ORDER BY created LIMIT 20000').all();
    const parse = text => {
      try {
        return JSON.parse(text);
      } catch (e) {
        return null;
      }
    };
    return json({
      exported: new Date().toISOString(),
      users: (users.results || []).map(u => ({ email: u.email, updated: u.updated, data: parse(u.data) })),
      requests: reqs.results || [],
    });
  }

  if (route === 'admin/decide' && request.method === 'POST') {
    const body = await readJson(request, 1000);
    const id = body && String(body.id || '');
    const map = { approve: 'approved', deny: 'denied', revoke: 'revoked' };
    if (!/^[0-9a-f]{32}$/.test(id) || !map[body.action]) return json({ error: 'bad-request' }, 400);
    await db.prepare("UPDATE requests SET status = ?, decided = ?, ip = '' WHERE id = ?").bind(map[body.action], Date.now(), id).run();
    return json({ ok: true });
  }

  if (route === 'admin/delete' && request.method === 'POST') {
    const body = await readJson(request, 1000);
    const email = body && String(body.email || '').trim().toLowerCase();
    if (!email || !EMAIL.test(email)) return json({ error: 'bad-request' }, 400);
    await db.batch([db.prepare('DELETE FROM requests WHERE email = ?').bind(email), db.prepare('DELETE FROM users WHERE email = ?').bind(email)]);
    return json({ ok: true });
  }

  if (route === 'admin/self' && request.method === 'POST') {
    const body = await readJson(request, 1000);
    const email = body && String(body.email || '').trim().toLowerCase();
    const name = String((body && body.name) || '').trim().slice(0, 60);
    if (!email || email.length > 150 || !EMAIL.test(email)) return json({ error: 'email' }, 400);
    const id = randomHex(16);
    const now = Date.now();
    await db
      .prepare('INSERT INTO requests (id, poll, email, name, lang, ip, status, created, decided) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, await sha256(randomHex(16)), email, name, 'de', '', 'approved', now, now)
      .run();
    return json({ ok: true }, 200, { 'set-cookie': await makeCookie(env, id) });
  }

  return json({ error: 'not-found' }, 404);
}

export async function onRequest(ctx) {
  const { request, env } = ctx;
  const route = new URL(request.url).pathname.replace(/^\/api\/?/, '').replace(/\/$/, '');
  try {
    if (!env.SECRET || !env.DB) return json({ error: 'not-configured' }, 503);
    if (route === 'request' && request.method === 'POST') return await requestAccess(ctx);
    if (route === 'status' && request.method === 'GET') return await status(ctx);
    if (route === 'data') return await data(ctx);
    if (route === 'where' && request.method === 'GET') return where(ctx);
    if (route === 'me') return await me(ctx);
    if (route === 'health' && request.method === 'GET') return await health(ctx);
    if (route === 'logout' && request.method === 'POST') return json({ ok: true }, 200, { 'set-cookie': clearCookie() });
    if (route.startsWith('admin/')) return await admin(ctx, route);
    return json({ error: 'not-found' }, 404);
  } catch (e) {
    return json({ error: 'server' }, 500);
  }
}
