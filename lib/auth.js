/**
 * Session tokens.
 *
 * There is NO passcode. Anyone who opens the URL can start a session for any
 * store, so treat the deployment URL itself as the only access control and keep
 * it off public channels.
 *
 * The token still matters: it is minted server-side, bound to ONE store, and
 * checked on every write. That stops a session started for TL6T from posting
 * data into TD0S's row — whether by a mistyped payload, a stale tab, or someone
 * poking at the API. It is integrity, not authentication.
 */

const crypto = require('crypto');

const TOKEN_TTL_SEC = 60 * 60 * 12; // one shift

function secret() {
  const s = process.env.APP_SECRET;
  if (!s || s.length < 16) throw new Error('APP_SECRET is not set (min 16 chars)');
  return s;
}

function hmac(key, msg) {
  return crypto.createHmac('sha256', key).update(msg).digest();
}

function safeEqual(a, b) {
  const A = Buffer.from(String(a));
  const B = Buffer.from(String(b));
  if (A.length !== B.length) return false;
  return crypto.timingSafeEqual(A, B);
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** token = base64url({store,exp}) + "." + base64url(hmac) */
function mintToken(store) {
  const payload = b64url(JSON.stringify({
    s: String(store).toUpperCase(),
    e: Math.floor(Date.now() / 1000) + TOKEN_TTL_SEC,
  }));
  return `${payload}.${b64url(hmac(secret(), payload))}`;
}

/** Returns the store code the token is valid for, or null. */
function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const dot = token.lastIndexOf('.');
  if (dot < 1) return null;

  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!safeEqual(sig, b64url(hmac(secret(), payload)))) return null;

  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!p || !p.s || !p.e) return null;
    if (p.e < Math.floor(Date.now() / 1000)) return null;
    return p.s;
  } catch {
    return null;
  }
}

/**
 * Pull + verify the bearer token, and require it to match `store`.
 * Returns { ok } or { error, status }.
 */
function requireStore(req, store) {
  const raw = req.headers.authorization || '';
  const token = raw.startsWith('Bearer ') ? raw.slice(7) : '';
  const tokenStore = verifyToken(token);
  if (!tokenStore) return { error: 'Your session has expired. Please go back and start again.', status: 401 };
  if (!store || tokenStore !== String(store).toUpperCase()) {
    return { error: 'This session is not authorised for that store.', status: 403 };
  }
  return { ok: true, store: tokenStore };
}

module.exports = { mintToken, verifyToken, requireStore, TOKEN_TTL_SEC };
