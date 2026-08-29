#!/usr/bin/env node
/**
 * One-time preparation of the census spreadsheet.  Run:  npm run setup
 *
 * Create a blank Google Sheet, share it with the service account as Editor,
 * put its ID in SHEET_ID, then run this. Safe to re-run: existing tabs are
 * reused and only headers plus the Reference list are rewritten. Captured
 * scans are never touched.
 */

require('../lib/loadenv')();
const { getMeta, batchUpdate, batchWrite } = require('../lib/google');
const S = require('../lib/stores');
const M = require('../lib/master');

const SCANS = [
  'Session ID', 'Seq', 'Captured At (UTC)', 'Store Code', 'Captured By',
  'Employee ID', 'Designation', 'Contact Number', 'Bin ID (as captured)',
  'Bin ID (normalised)', 'Method', 'Format', 'In Shipsy Master', 'Flag',
];
const SESSIONS = [
  'Session ID', 'Finished At (UTC)', 'Store Code', 'Captured By', 'Employee ID',
  'Designation', 'Contact Number', 'Total Captured', 'Scanned', 'Typed',
  'In Master', 'Not In Master', 'Non-standard Format', 'Shipsy Master Size', 'Status',
];
const REFERENCE = ['Store Code', 'Bins in Shipsy Master'];

const TABS = [
  { title: 'Scans', headers: SCANS },
  { title: 'Sessions', headers: SESSIONS },
  { title: 'Reference', headers: REFERENCE },
];

(async () => {
  for (const k of ['SHEET_ID', 'GOOGLE_CLIENT_EMAIL', 'GOOGLE_PRIVATE_KEY', 'APP_SECRET']) {
    if (!process.env[k]) {
      console.error(`\n  Missing ${k}. Add it to .env (see .env.example).\n`);
      process.exit(1);
    }
  }
  const ID = process.env.SHEET_ID;

  console.log('Connecting to the census spreadsheet…');
  const meta = await getMeta(ID);
  const existing = {};
  (meta.sheets || []).forEach((s) => { existing[s.properties.title] = s.properties.sheetId; });
  console.log('  found tabs:', Object.keys(existing).join(', ') || '(none)');

  const creates = TABS.filter((t) => !(t.title in existing))
    .map((t) => ({ addSheet: { properties: { title: t.title } } }));
  if (creates.length) {
    console.log('  creating:', creates.map((c) => c.addSheet.properties.title).join(', '));
    const r = await batchUpdate(creates, ID);
    (r.replies || []).forEach((rep) => {
      if (rep.addSheet) existing[rep.addSheet.properties.title] = rep.addSheet.properties.sheetId;
    });
  }

  const data = TABS.map((t) => ({ range: `${t.title}!A1`, majorDimension: 'ROWS', values: [t.headers] }));
  data.push({
    range: 'Reference!A2',
    majorDimension: 'ROWS',
    values: S.STORE_CODES.map((c) => [c, M.countFor(c)]),
  });
  await batchWrite(data, ID);
  console.log(`  headers written; ${S.STORE_CODES.length} stores listed in Reference`);

  const fmt = [];
  for (const t of TABS) {
    const id = existing[t.title];
    if (id === undefined) continue;
    fmt.push(
      { updateSheetProperties: {
        properties: { sheetId: id, gridProperties: { frozenRowCount: 1 } },
        fields: 'gridProperties.frozenRowCount',
      } },
      { repeatCell: {
        range: { sheetId: id, startRowIndex: 0, endRowIndex: 1 },
        cell: { userEnteredFormat: {
          textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } },
          backgroundColor: { red: 0.12, green: 0.22, blue: 0.39 },
          verticalAlignment: 'MIDDLE',
        } },
        fields: 'userEnteredFormat(textFormat,backgroundColor,verticalAlignment)',
      } },
    );
  }
  // Highlight bins the floor found that the system does not know about —
  // the whole point of the census.
  if (existing.Scans !== undefined) {
    fmt.push({ addConditionalFormatRule: {
      rule: {
        ranges: [{ sheetId: existing.Scans, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: 14 }],
        booleanRule: {
          condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: '=$M2="NO"' }] },
          format: { backgroundColor: { red: 1, green: 0.94, blue: 0.90 } },
        },
      },
      index: 0,
    } });
  }
  await batchUpdate(fmt, ID);

  console.log('\n  Census sheet is ready.\n');
  console.log('  Scans       one row per captured bin');
  console.log('  Sessions    one row per completed floor walk');
  console.log('  Reference   Shipsy master size per store, for comparison\n');
  console.log('  Rows where "In Shipsy Master" = NO are highlighted — those are');
  console.log('  physical bins the system does not know about.\n');
})().catch((e) => {
  console.error('\n  Setup failed:', e.message, '\n');
  process.exit(1);
});
