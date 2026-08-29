/**
 * Floor census — captured bins.
 *
 *   POST /api/scan   { store, sessionId, scans:[{seq,bin,method,at}], final?, who }
 *
 * APPEND-ONLY INCREMENTAL SYNC.
 * A census cannot be held in one cell: T9I6 alone would be ~366 KB of bin IDs,
 * far past the 50,000-character cell limit. So the phone sends only the scans
 * it has not sent yet and they are appended. Each row carries (Session ID,
 * Seq), which makes the stream replay-safe — see "Duplicates" below.
 *
 * DUPLICATES: Sheets may receive duplicate rows if a write succeeds but the
 * response is lost. Supabase upserts by (Session ID, Seq), so retries are
 * idempotent there. Either way, losing a scan is worse than retrying one.
 *
 * The In Shipsy Master flag is recomputed here from data/master/, never trusted
 * from the client.
 */

const { appendRows } = require('../lib/google');
const Supabase = require('../lib/supabase');
const { requireStore } = require('../lib/auth');
const M = require('../lib/master');
const S = require('../lib/stores');
const { json, readBody, methodGuard, clean, deFormula, fail } = require('../lib/http');

const MAX_BATCH = 500;      // scans accepted per request
const SHEET = () => process.env.SHEET_ID;
const BACKEND = () => String(process.env.STORAGE_BACKEND || '').trim().toLowerCase();

function targetBackend() {
  const explicit = BACKEND();
  if (['supabase', 'sheets', 'both'].includes(explicit)) return explicit;
  return Supabase.configured() ? 'supabase' : 'sheets';
}

function storageReady(backend) {
  if (backend === 'supabase') return Supabase.configured();
  if (backend === 'sheets') return !!SHEET();
  if (backend === 'both') return Supabase.configured() && !!SHEET();
  return false;
}

async function storeScanRows(rows) {
  const backend = targetBackend();
  if (backend === 'supabase' || backend === 'both') await Supabase.upsertScans(rows);
  if (backend === 'sheets' || backend === 'both') await appendRows('Scans!A1', rows, SHEET());
}

async function storeSessionRows(rows) {
  const backend = targetBackend();
  if (backend === 'supabase' || backend === 'both') await Supabase.upsertSessions(rows);
  if (backend === 'sheets' || backend === 'both') await appendRows('Sessions!A1', rows, SHEET());
}

module.exports = async (req, res) => {
  if (methodGuard(req, res, ['POST'])) return;

  const body = readBody(req);
  const store = clean(body.store, 12).toUpperCase();
  if (!S.isStore(store)) return json(res, 400, { error: 'Unknown store code.' });

  const auth = requireStore(req, store);
  if (auth.error) return json(res, auth.status, { error: auth.error });

  const sessionId = clean(body.sessionId, 40);
  if (!sessionId) return json(res, 400, { error: 'Missing session ID.' });

  const scans = Array.isArray(body.scans) ? body.scans : [];
  if (scans.length > MAX_BATCH) {
    return json(res, 400, { error: `Too many scans in one batch (max ${MAX_BATCH}).` });
  }

  const backend = targetBackend();
  if (!storageReady(backend)) {
    return json(res, 500, {
      error: backend === 'both'
        ? 'Storage is not configured. Add both Supabase and Google Sheets env vars on the server.'
        : `Storage is not configured. Add ${backend === 'supabase' ? 'Supabase' : 'Google Sheets'} env vars on the server.`,
    });
  }

  const who = {
    name: deFormula((body.who || {}).name),
    emp: deFormula((body.who || {}).emp),
    desig: deFormula((body.who || {}).desig),
    num: deFormula((body.who || {}).num),
  };

  // ---- build rows, recomputing every derived flag server-side ----
  const rows = [];
  let known = 0; let unknown = 0; let nonStandard = 0;

  for (const s of scans) {
    const bin = clean(s && s.bin, 60);
    if (!bin) continue;

    const seq = Number(s.seq) || 0;
    const methodKey = s && s.method === 'typed' ? 'typed' : 'scanned';
    const standard = M.isStandard(bin);
    if (methodKey === 'scanned' && !standard) continue;

    const method = methodKey === 'typed' ? 'Typed' : 'Scanned';
    const present = M.inMaster(store, bin);

    if (present) known++; else unknown++;
    if (!standard) nonStandard++;

    rows.push([
      sessionId,
      seq,
      clean(s && s.at, 30) || new Date().toISOString(),
      store,
      who.name, who.emp, who.desig, who.num,
      deFormula(bin),
      M.normalise(bin),
      method,
      standard ? 'Standard' : 'Non-standard',
      present ? 'YES' : 'NO',
      present ? '' : 'NOT IN SHIPSY MASTER',
    ]);
  }

  try {
    if (rows.length) {
      await storeScanRows(rows);
    }

    // A finished walk also writes a one-line session summary.
    if (body.final) {
      const t = body.totals || {};
      await storeSessionRows([[
        sessionId,
        new Date().toISOString(),
        store,
        who.name, who.emp, who.desig, who.num,
        Number(t.total) || 0,
        Number(t.scanned) || 0,
        Number(t.typed) || 0,
        Number(t.known) || 0,
        Number(t.unknown) || 0,
        Number(t.nonStandard) || 0,
        M.countFor(store),
        'Complete',
      ]]);
    }

    return json(res, 200, {
      ok: true,
      written: rows.length,
      known,
      unknown,
      nonStandard,
      lastSeq: rows.length ? rows[rows.length - 1][1] : null,
    });
  } catch (err) {
    return fail(res, err);
  }
};
