/** Small helpers shared by the API routes. */

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

/** Vercel parses JSON bodies for us, but be defensive about raw strings. */
function readBody(req) {
  const b = req.body;
  if (!b) return {};
  if (typeof b === 'object') return b;
  try { return JSON.parse(b); } catch { return {}; }
}

function methodGuard(req, res, allowed) {
  if (allowed.includes(req.method)) return false;
  res.setHeader('Allow', allowed.join(', '));
  json(res, 405, { error: 'Method not allowed' });
  return true;
}

/** Trim + hard-cap a user-supplied string so nothing oversized reaches the sheet. */
function clean(v, max = 120) {
  return String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
}

/**
 * Google Sheets treats a leading =, +, - or @ as a formula. Prefix those with
 * an apostrophe so a name like "=cmd" lands as text, not an executable cell.
 */
function deFormula(v) {
  const s = clean(v);
  return /^[=+\-@]/.test(s) ? `'${s}` : s;
}

function fail(res, err) {
  const status = err && err.status === 429 ? 429 : 500;
  const msg = status === 429
    ? 'Storage is rate-limiting right now. Your progress is safe on this device — it will sync shortly.'
    : 'Could not reach storage. Your progress is saved on this device.';
  console.error('[api]', err && err.message ? err.message : err);
  json(res, status, { error: msg });
}

module.exports = { json, readBody, methodGuard, clean, deFormula, fail };
