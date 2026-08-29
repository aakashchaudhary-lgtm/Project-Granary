/**
 * Zero-dependency Supabase REST client.
 *
 * Uses the server-only service role key from Vercel env vars. Nothing here is
 * imported by the browser, and no Supabase secret is sent to the phone.
 */

const DEFAULT_SCAN_TABLE = 'bin_census_scans';
const DEFAULT_SESSION_TABLE = 'bin_census_sessions';

function configured() {
  return !!(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

function env() {
  const url = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url) throw new Error('SUPABASE_URL is not set');
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not set');
  return { url, key };
}

function table(name, fallback) {
  return encodeURIComponent(process.env[name] || fallback);
}

async function upsertRows(tableName, conflictColumns, rows) {
  if (!rows.length) return {};
  const { url, key } = env();
  const res = await fetch(
    `${url}/rest/v1/${tableName}?on_conflict=${encodeURIComponent(conflictColumns)}`,
    {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(rows),
    },
  );

  if (res.ok) return res.text().catch(() => '');

  const text = await res.text().catch(() => '');
  const err = new Error(`Supabase insert failed (${res.status}): ${text.slice(0, 400)}`);
  err.status = res.status;
  err.storage = 'supabase';
  throw err;
}

function scanObject(row) {
  return {
    session_id: row[0],
    seq: row[1],
    captured_at: row[2],
    store_code: row[3],
    captured_by: row[4],
    employee_id: row[5],
    designation: row[6],
    contact_number: row[7],
    bin_id: row[8],
    normalised_bin_id: row[9],
    method: row[10],
    format: row[11],
    in_shipsy_master: row[12] === 'YES',
    flag: row[13] || null,
  };
}

function sessionObject(row) {
  return {
    session_id: row[0],
    finished_at: row[1],
    store_code: row[2],
    captured_by: row[3],
    employee_id: row[4],
    designation: row[5],
    contact_number: row[6],
    total_captured: row[7],
    scanned: row[8],
    typed: row[9],
    in_master: row[10],
    not_in_master: row[11],
    non_standard_format: row[12],
    shipsy_master_size: row[13],
    status: row[14],
  };
}

function upsertScans(sheetRows) {
  return upsertRows(
    table('SUPABASE_SCANS_TABLE', DEFAULT_SCAN_TABLE),
    'session_id,seq',
    sheetRows.map(scanObject),
  );
}

function upsertSessions(sheetRows) {
  return upsertRows(
    table('SUPABASE_SESSIONS_TABLE', DEFAULT_SESSION_TABLE),
    'session_id',
    sheetRows.map(sessionObject),
  );
}

module.exports = { configured, upsertScans, upsertSessions };
