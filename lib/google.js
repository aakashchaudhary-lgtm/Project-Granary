/**
 * Zero-dependency Google Sheets client.
 *
 * Signs a JWT with the service-account private key using Node's built-in crypto,
 * exchanges it for an access token, and talks to the Sheets REST API with fetch.
 * No googleapis package — smaller cold starts, no supply-chain surface.
 */

const crypto = require('crypto');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';

// Cached across warm invocations of the same lambda container.
let _tok = null; // { access_token, exp }

function b64url(buf) {
  return Buffer.from(buf).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function privateKey() {
  const k = process.env.GOOGLE_PRIVATE_KEY;
  if (!k) throw new Error('GOOGLE_PRIVATE_KEY is not set');
  // Vercel env vars store the key with literal \n sequences.
  return k.includes('\\n') ? k.replace(/\\n/g, '\n') : k;
}

async function accessToken() {
  const now = Math.floor(Date.now() / 1000);
  if (_tok && _tok.exp > now + 60) return _tok.access_token;

  const email = process.env.GOOGLE_CLIENT_EMAIL;
  if (!email) throw new Error('GOOGLE_CLIENT_EMAIL is not set');

  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600,
  }));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const sig = b64url(signer.sign(privateKey()));

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claim}.${sig}`,
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Token exchange failed (${res.status}): ${JSON.stringify(json)}`);

  _tok = { access_token: json.access_token, exp: now + (json.expires_in || 3600) };
  return _tok.access_token;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Sheets API call with exponential backoff on 429/5xx.
 *
 * Sheets allows 60 write requests/min/user and 300/min/project. The service
 * account is a single "user", so 60/min is the real ceiling for this app.
 * See README "Quota" section before raising the autosave frequency.
 */
async function api(path, { method = 'GET', body, tries = 5, sheetId } = {}) {
  const id = sheetId || process.env.SHEET_ID;
  if (!id) throw new Error('SHEET_ID is not set');

  let delay = 500;
  for (let i = 0; i < tries; i++) {
    const token = await accessToken();
    const res = await fetch(`${SHEETS}/${id}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    if (res.ok) return res.json().catch(() => ({}));

    const retryable = res.status === 429 || res.status >= 500;
    const text = await res.text().catch(() => '');
    if (!retryable || i === tries - 1) {
      const err = new Error(`Sheets ${method} ${path} failed (${res.status}): ${text.slice(0, 400)}`);
      err.status = res.status;
      err.retryable = retryable;
      throw err;
    }
    // Full jitter backoff: 0.5s, 1s, 2s, 4s (+/- jitter)
    await sleep(delay + Math.random() * delay);
    delay *= 2;
  }
}

/**
 * All helpers below take an optional `sheetId` so the same client can drive
 * both spreadsheets (validation + scan census).
 *
 * NOTE: a second spreadsheet does NOT give you fresh quota. The 60 writes/min
 * limit is per USER, and the service account is one user across every sheet
 * it touches. Separate sheets buy organisation, not headroom.
 */

/** Overwrite an exact A1 range. */
function writeRange(range, values, sheetId) {
  return api(`/values/${encodeURIComponent(range)}?valueInputOption=RAW`, {
    method: 'PUT',
    body: { range, majorDimension: 'ROWS', values },
    sheetId,
  });
}

/** Read an A1 range. Returns [] when the range is empty. */
async function readRange(range, sheetId) {
  const r = await api(`/values/${encodeURIComponent(range)}`, { sheetId });
  return r.values || [];
}

/** Append rows to the end of a sheet's table. */
function appendRows(range, values, sheetId) {
  return api(
    `/values/${encodeURIComponent(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    { method: 'POST', body: { range, majorDimension: 'ROWS', values }, sheetId },
  );
}

/** Several range writes in a single API request — counts as ONE against quota. */
function batchWrite(data, sheetId) {
  return api('/values:batchUpdate', {
    method: 'POST',
    body: { valueInputOption: 'RAW', data },
    sheetId,
  });
}

/** Structural operations (create sheets, formatting, freeze panes...). */
function batchUpdate(requests, sheetId) {
  return api(':batchUpdate', { method: 'POST', body: { requests }, sheetId });
}

function getMeta(sheetId) {
  return api('?fields=sheets.properties', { sheetId });
}

module.exports = {
  accessToken, api, readRange, writeRange, appendRows, batchWrite, batchUpdate, getMeta,
};
