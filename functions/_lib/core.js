const enc = new TextEncoder();

export function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });
}

const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

export function randomHex(bytes = 16) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return toHex(a);
}

export async function sha256(text) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function hmac(key, text) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', k, enc.encode(text)));
}

// Keyed hash of the visitor address: only good for the short rate limit, useless without SECRET.
export async function ipHash(env, ip) {
  return hmac(String(env.SECRET), 'ip-v1:' + ip);
}

export function normKey(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function isAdmin(request, env) {
  const secret = normKey(env.SECRET);
  return secret.length >= 20 && safeEqual(normKey(request.headers.get('x-admin-key')), secret);
}

let ready = false;
export async function getDb(env) {
  const db = env.DB;
  if (!ready) {
    await db.batch([
      db.prepare('CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, poll TEXT NOT NULL, email TEXT NOT NULL, name TEXT, lang TEXT, ip TEXT, status TEXT NOT NULL, created INTEGER NOT NULL, decided INTEGER)'),
      db.prepare('CREATE INDEX IF NOT EXISTS idx_requests_poll ON requests(poll)'),
      db.prepare('CREATE INDEX IF NOT EXISTS idx_requests_email ON requests(email)'),
      db.prepare('CREATE TABLE IF NOT EXISTS users (email TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL)'),
      db.prepare("UPDATE requests SET ip = '' WHERE status != 'pending' AND ip != ''"),
    ]);
    ready = true;
  }
  return db;
}

async function sessionKey(env) {
  return hmac(String(env.SECRET), 'session-v1');
}

export async function makeCookie(env, id) {
  const sig = await hmac(await sessionKey(env), id);
  return 'tp=' + id + '.' + sig + '; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax';
}

export function clearCookie() {
  return 'tp=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax';
}

// state: none | invalid | revoked | ok | unavailable (valid signature, but the database cannot be reached)
export async function sessionStatus(request, env) {
  const m = (request.headers.get('cookie') || '').match(/(?:^|;\s*)tp=([0-9a-f]{32})\.([0-9a-f]{64})/);
  if (!m) return { state: 'none' };
  if (!safeEqual(await hmac(await sessionKey(env), m[1]), m[2])) return { state: 'invalid' };
  try {
    const db = await getDb(env);
    const row = await db.prepare("SELECT id, email, name FROM requests WHERE id = ? AND status = 'approved'").bind(m[1]).first();
    return row ? { state: 'ok', session: row } : { state: 'revoked' };
  } catch (e) {
    return { state: 'unavailable' };
  }
}

export async function sessionFrom(request, env) {
  const s = await sessionStatus(request, env);
  return s.state === 'ok' ? s.session : null;
}
