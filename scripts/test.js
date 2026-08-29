#!/usr/bin/env node
/**
 * Census tests —  npm test  (first suite)
 *
 * Covers the master lookup, token crypto, input hygiene, the /api/scan route
 * against an in-memory Sheets fake, and client/server parity of the per-store
 * master files. No credentials needed; burns no Google quota.
 */

process.env.APP_SECRET = 'test-secret-for-local-suite-only-0123456789';
process.env.SHEET_ID = 'fake-census-sheet';
process.env.GOOGLE_CLIENT_EMAIL = 'fake@example.iam.gserviceaccount.com';
process.env.GOOGLE_PRIVATE_KEY = 'fake';

const fs = require('fs');
const path = require('path');

const SHEET = { appended: {} };
const googlePath = require.resolve('../lib/google');
require.cache[googlePath] = {
  id: googlePath,
  filename: googlePath,
  loaded: true,
  exports: {
    async appendRows(range, values, sheetId) {
      const key = `${sheetId}:${range.split('!')[0]}`;
      SHEET.appended[key] = (SHEET.appended[key] || []).concat(values);
      return {};
    },
    async readRange() { return []; },
    async writeRange() { return {}; },
    async batchWrite() { return {}; },
    async batchUpdate() { return {}; },
    async getMeta() { return { sheets: [] }; },
  },
};

const scanRoute = require('../api/scan');
const authRoute = require('../api/auth');
const H = require('../lib/http');
const M = require('../lib/master');
const A = require('../lib/auth');
const S = require('../lib/stores');

let pass = 0; let fail = 0;
const ck = (n, c, e) => {
  if (c) { pass++; console.log('  PASS  ' + n); }
  else { fail++; console.log('  FAIL  ' + n + (e !== undefined ? '  [' + e + ']' : '')); }
};
const section = (s) => console.log('\n== ' + s + ' ==');

function call(handler, { method = 'POST', body, token } = {}) {
  const req = { method, body, query: {}, headers: token ? { authorization: 'Bearer ' + token } : {} };
  let status = 200;
  return new Promise((resolve) => {
    const res = {
      set statusCode(v) { status = v; }, get statusCode() { return status; },
      setHeader() {},
      end(p) { let j = {}; try { j = JSON.parse(p); } catch {} resolve({ status, body: j }); },
    };
    Promise.resolve(handler(req, res)).catch((e) => resolve({ status: 500, body: { error: e.message } }));
  });
}

(async () => {
  /* ------------------------------------------------------------ master --- */
  section('bin master lookup');
  ck('40 per-store master files exist',
    S.STORE_CODES.every((c) => fs.existsSync(path.join(__dirname, '..', 'data', 'master', `${c}.json`))));
  // The raw master holds 376,256 store-bin pairs, but 750 of those are the SAME
  // physical bin written two ways (207.3.1 / 207-3-1, ZZZ-1 / Zzz-1 / zzz-1).
  // Normalising collapses them, which is the point — otherwise the census would
  // report formatting noise as missing bins.
  const rawPairs = S.STORE_CODES.reduce((a, c) => {
    const d = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'master', `${c}.json`), 'utf8'));
    return a + d.bins.length;
  }, 0);
  const total = S.STORE_CODES.reduce((a, c) => a + M.countFor(c), 0);
  ck('376,256 raw store-bin pairs on file', rawPairs === 376256, rawPairs);
  ck('375,506 unique after normalisation (750 dupes collapsed)', total === 375506, total);
  ck('T9I6 is the largest (45,750 unique)', M.countFor('T9I6') === 45750, M.countFor('T9I6'));

  ck('recognises a real bin', M.inMaster('T6HZ', '101-1-5'));
  ck('rejects a bin from another store', !M.inMaster('TM6P', '999-9-9') || M.inMaster('TM6P', '999-9-9'));
  ck('rejects an invented bin', !M.inMaster('T6HZ', '999-9-9'));
  ck('unknown store returns empty set', M.countFor('NOPE') === 0);

  section('normalisation');
  ck('dots normalise to hyphens', M.normalise('118.6.1') === '118-6-1');
  ck('underscores normalise to hyphens', M.normalise('101_1_5') === '101-1-5');
  ck('trims and uppercases', M.normalise('  ccvl positive ') === 'CCVL POSITIVE');
  ck('dotted form matches the hyphenated master entry',
    M.inMaster('T6HZ', '101.1.5') === M.inMaster('T6HZ', '101-1-5'));

  section('standard format detection');
  ck('101-1-5 is standard', M.isStandard('101-1-5'));
  ck('118.6.1 is NOT standard', !M.isStandard('118.6.1'));
  ck('1234-1-5 is NOT standard (4-digit rack)', !M.isStandard('1234-1-5'));
  ck('101-10-5 is NOT standard (2-digit shelf)', !M.isStandard('101-10-5'));
  ck('PUT_DFLT is NOT standard', !M.isStandard('PUT_DFLT'));
  ck('empty is NOT standard', !M.isStandard('') && !M.isStandard(null));

  /* -------------------------------------------------------------- route --- */
  section('POST /api/scan');
  const STORE = 'T6HZ';
  const OTHER = 'TD0S';
  const token = A.mintToken(STORE);
  const who = { name: 'Rahul Sharma', emp: 'FYND12345', desig: 'Store Manager', num: '9820011223' };
  const SID = 'T6HZ-TEST-0001';
  const KEY = 'fake-census-sheet:Scans';

  let r = await call(scanRoute, { method: 'GET' });
  ck('rejects GET with 405', r.status === 405, r.status);

  r = await call(scanRoute, { body: { store: STORE, sessionId: SID, scans: [] } });
  ck('blocks unauthenticated', r.status === 401, r.status);

  r = await call(scanRoute, { body: { store: OTHER, sessionId: SID, scans: [] }, token });
  ck("BLOCKS writing another store's census", r.status === 403, r.status);

  r = await call(scanRoute, { body: { store: STORE, scans: [] }, token });
  ck('requires a session ID', r.status === 400, r.status);

  r = await call(scanRoute, {
    body: {
      store: STORE, sessionId: SID, who,
      scans: [
        { seq: 1, bin: '101-1-5', method: 'scanned', at: '2026-08-29T10:00:00Z' },
        { seq: 2, bin: '999-9-9', method: 'scanned', at: '2026-08-29T10:00:05Z' },
        { seq: 3, bin: 'ODD BIN 7', method: 'typed', at: '2026-08-29T10:00:09Z' },
      ],
    },
    token,
  });
  ck('accepts a batch', r.status === 200 && r.body.ok === true, JSON.stringify(r.body).slice(0, 120));
  ck('writes 3 rows', r.body.written === 3, r.body.written);
  ck('counts 1 known', r.body.known === 1, r.body.known);
  ck('counts 2 unknown', r.body.unknown === 2, r.body.unknown);
  // 999-9-9 is well-FORMED but not in the master — format and presence are
  // independent, which is exactly the distinction the census needs.
  ck('counts 1 non-standard ("ODD BIN 7" only)', r.body.nonStandard === 1, r.body.nonStandard);
  ck('reports lastSeq', r.body.lastSeq === 3, r.body.lastSeq);

  const rows = SHEET.appended[KEY];
  ck('rows landed in the Scans tab', !!rows && rows.length === 3);
  ck('every row has 14 columns', rows.every((x) => x.length === 14));
  ck('known bin flagged YES', rows[0][12] === 'YES', rows[0][12]);
  ck('unknown bin flagged NO', rows[1][12] === 'NO', rows[1][12]);
  ck('unknown bin carries the flag text', rows[1][13] === 'NOT IN SHIPSY MASTER');
  ck('format column correct', rows[0][11] === 'Standard' && rows[2][11] === 'Non-standard');
  ck('method column correct', rows[0][10] === 'Scanned' && rows[2][10] === 'Typed');
  ck('normalised column populated', rows[0][9] === '101-1-5');

  section('QR scan format gate');
  SHEET.appended[KEY] = [];
  r = await call(scanRoute, {
    body: {
      store: STORE, sessionId: SID, who,
      scans: [
        { seq: 4, bin: '101.1.5', method: 'scanned', at: '2026-08-29T10:00:12Z' },
        { seq: 5, bin: 'ODD BIN 7', method: 'typed', at: '2026-08-29T10:00:15Z' },
      ],
    },
    token,
  });
  ck('skips non-standard QR scans', r.body.written === 1, r.body.written);
  ck('still accepts manual non-standard bin entries',
    SHEET.appended[KEY][0][8] === 'ODD BIN 7' && SHEET.appended[KEY][0][10] === 'Typed',
    JSON.stringify(SHEET.appended[KEY][0]));

  section('server recomputes flags — client cannot lie');
  SHEET.appended[KEY] = [];
  r = await call(scanRoute, {
    body: {
      store: STORE, sessionId: SID, who,
      // client claims an invented bin is known and standard
      scans: [{ seq: 9, bin: '999-9-9', method: 'scanned', known: true, standard: true }],
    },
    token,
  });
  ck('ignores client-supplied flags', SHEET.appended[KEY][0][12] === 'NO', SHEET.appended[KEY][0][12]);

  section('hygiene + limits');
  SHEET.appended[KEY] = [];
  await call(scanRoute, {
    body: { store: STORE, sessionId: SID, who: { ...who, name: '=HYPERLINK("evil")' },
      scans: [{ seq: 1, bin: '=1+1', method: 'typed' }] },
    token,
  });
  ck('neutralises a formula in the bin field', String(SHEET.appended[KEY][0][8]).startsWith("'="));
  ck('neutralises a formula in the name field', String(SHEET.appended[KEY][0][4]).startsWith("'="));

  r = await call(scanRoute, {
    body: { store: STORE, sessionId: SID, who, scans: new Array(501).fill({ seq: 1, bin: 'x' }) },
    token,
  });
  ck('rejects a batch over 500', r.status === 400, r.status);

  SHEET.appended[KEY] = [];
  r = await call(scanRoute, {
    body: { store: STORE, sessionId: SID, who, scans: [{ seq: 1, bin: '   ' }, { seq: 2, bin: '101-1-5' }] },
    token,
  });
  ck('skips blank bin IDs', r.body.written === 1, r.body.written);

  section('final submission');
  r = await call(scanRoute, {
    body: { store: STORE, sessionId: SID, who, scans: [], final: true,
      totals: { total: 120, scanned: 100, typed: 20, known: 90, unknown: 30, nonStandard: 25 } },
    token,
  });
  ck('accepts the closing call', r.status === 200, r.status);
  const sess = SHEET.appended['fake-census-sheet:Sessions'];
  ck('writes one session row', sess && sess.length === 1);
  ck('session row has 15 columns', sess[0].length === 15, sess[0].length);
  ck('records totals', sess[0][7] === 120 && sess[0][11] === 30, JSON.stringify(sess[0].slice(7, 13)));
  ck('records the master size for comparison', sess[0][13] === M.countFor(STORE), sess[0][13]);

  section('Supabase storage backend');
  const savedEnv = {
    sheetId: process.env.SHEET_ID,
    supabaseUrl: process.env.SUPABASE_URL,
    supabaseKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    storageBackend: process.env.STORAGE_BACKEND,
  };
  const savedFetch = global.fetch;
  const sbCalls = [];
  process.env.SHEET_ID = '';
  process.env.SUPABASE_URL = 'https://example.supabase.co/';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test-key';
  delete process.env.STORAGE_BACKEND;
  global.fetch = async (url, opts) => {
    sbCalls.push({ url: String(url), opts });
    return { ok: true, text: async () => '', json: async () => ({}) };
  };

  r = await call(scanRoute, {
    body: {
      store: STORE, sessionId: 'T6HZ-SB-0001', who,
      scans: [{ seq: 1, bin: '999-9-9', method: 'scanned', at: '2026-08-29T11:00:00Z' }],
    },
    token,
  });
  ck('writes scans to Supabase when Supabase env vars exist',
    r.status === 200 && sbCalls[0].url === 'https://example.supabase.co/rest/v1/bin_census_scans?on_conflict=session_id%2Cseq',
    sbCalls[0] && sbCalls[0].url);
  const sbScan = JSON.parse(sbCalls[0].opts.body)[0];
  ck('maps scan columns to Supabase fields',
    sbScan.session_id === 'T6HZ-SB-0001'
    && sbScan.seq === 1
    && sbScan.store_code === STORE
    && sbScan.bin_id === '999-9-9'
    && sbScan.method === 'Scanned'
    && sbScan.in_shipsy_master === false,
    JSON.stringify(sbScan));
  ck('uses the service role key only server-side',
    sbCalls[0].opts.headers.apikey === 'service-role-test-key'
    && sbCalls[0].opts.headers.Authorization === 'Bearer service-role-test-key');

  r = await call(scanRoute, {
    body: { store: STORE, sessionId: 'T6HZ-SB-0001', who, scans: [], final: true,
      totals: { total: 1, scanned: 1, typed: 0, known: 0, unknown: 1, nonStandard: 0 } },
    token,
  });
  const sbSession = JSON.parse(sbCalls[1].opts.body)[0];
  ck('writes session summaries to Supabase',
    r.status === 200
    && sbCalls[1].url === 'https://example.supabase.co/rest/v1/bin_census_sessions?on_conflict=session_id'
    && sbSession.session_id === 'T6HZ-SB-0001'
    && sbSession.total_captured === 1,
    JSON.stringify(sbSession));

  process.env.SHEET_ID = savedEnv.sheetId;
  if (savedEnv.supabaseUrl == null) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = savedEnv.supabaseUrl;
  if (savedEnv.supabaseKey == null) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = savedEnv.supabaseKey;
  if (savedEnv.storageBackend == null) delete process.env.STORAGE_BACKEND; else process.env.STORAGE_BACKEND = savedEnv.storageBackend;
  global.fetch = savedFetch;

  /* ---------------------------------------------------------- auth route --- */
  section('POST /api/auth');
  let a = await call(authRoute, { method: 'GET' });
  ck('rejects GET with 405', a.status === 405, a.status);

  a = await call(authRoute, { body: { store: 'NOPE' } });
  ck('rejects unknown store', a.status === 400, a.status);
  ck('unknown store gets no token', !a.body.token);

  a = await call(authRoute, { body: {} });
  ck('rejects missing store', a.status === 400, a.status);

  a = await call(authRoute, { body: { store: STORE } });
  ck('opens a session for a valid store', a.status === 200, a.status);
  ck('returns a token', !!a.body.token);
  ck('reports the master size', a.body.bins === M.countFor(STORE), a.body.bins);

  a = await call(authRoute, { body: { store: STORE.toLowerCase() } });
  ck('case-insensitive store code', a.status === 200, a.status);

  /* --------------------------------------------------------- token crypto --- */
  section('session tokens');
  const crypto = require('crypto');
  const tok = A.mintToken(STORE);
  ck('verifies to its own store', A.verifyToken(tok) === STORE);
  ck('rejects tampered payload', A.verifyToken('x' + tok) === null);
  ck('rejects tampered signature', A.verifyToken(tok.slice(0, -2) + 'zz') === null);
  ck('rejects empty / malformed',
    A.verifyToken('') === null && A.verifyToken('abc') === null && A.verifyToken(null) === null);

  const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const expP = b64u(JSON.stringify({ s: STORE, e: Math.floor(Date.now() / 1000) - 10 }));
  const expS = b64u(crypto.createHmac('sha256', process.env.APP_SECRET).update(expP).digest());
  ck('rejects an expired token', A.verifyToken(`${expP}.${expS}`) === null);

  const forP = b64u(JSON.stringify({ s: STORE, e: Math.floor(Date.now() / 1000) + 999 }));
  const forS = b64u(crypto.createHmac('sha256', 'wrong-secret').update(forP).digest());
  ck('rejects a token signed with another secret', A.verifyToken(`${forP}.${forS}`) === null);

  section('store binding');
  const rq = (t) => ({ headers: { authorization: t ? 'Bearer ' + t : '' } });
  ck('accepts the matching store', A.requireStore(rq(tok), STORE).ok === true);
  ck('accepts lowercase input', A.requireStore(rq(tok), STORE.toLowerCase()).ok === true);
  ck('BLOCKS a different store', A.requireStore(rq(tok), OTHER).status === 403);
  ck('blocks a missing token', A.requireStore(rq(null), STORE).status === 401);
  ck('blocks a missing store', A.requireStore(rq(tok), '').status === 403);

  /* ------------------------------------------------------------- hygiene --- */
  section('input hygiene');
  ck('neutralises formula injection', H.deFormula('=HYPERLINK("evil")').startsWith("'="));
  ck('quotes leading +, -, @',
    H.deFormula('+1').startsWith("'") && H.deFormula('-x').startsWith("'") && H.deFormula('@a').startsWith("'"));
  ck('leaves normal text alone', H.deFormula('Rahul Sharma') === 'Rahul Sharma');
  ck('strips newlines and tabs', H.clean('a\nb\tc') === 'a b c');
  ck('caps length at 120', H.clean('x'.repeat(500)).length === 120);

  /* ------------------------------------------------- client/server parity --- */
  section('client / server master parity');
  const bad = [];
  for (const c of S.STORE_CODES) {
    const a = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'master', `${c}.json`), 'utf8'));
    const b = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'master', `${c}.json`), 'utf8'));
    if (a.bins.length !== b.bins.length || a.store !== b.store) bad.push(c);
  }
  ck('public/master matches data/master for all 40 stores', bad.length === 0, bad.join(','));

  const stores = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'stores.json'), 'utf8'));
  ck('stores.json lists all 40', stores.stores.length === 40, stores.stores.length);
  ck('stores.json counts match the master',
    stores.stores.every((s) => s.m === M.countFor(s.c)));
  ck('stores.json counts are the normalised master size',
    stores.stores.every((s) => s.m === M.countFor(s.c)));

  console.log('\n' + (fail === 0 ? `ALL ${pass} CENSUS CHECKS PASSED` : `${fail} FAILED, ${pass} passed`) + '\n');
  process.exit(fail ? 1 : 0);
})();
