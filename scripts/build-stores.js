#!/usr/bin/env node
/**
 * Regenerates the store list embedded in public/index.html.
 * Run:  npm run build-stores
 *
 * The list is inlined rather than fetched — it is ~1 KB for all 40 stores, and
 * a login screen that can fail to load on a weak warehouse signal is not worth
 * the saving. Run this after any change to data/master/.
 *
 * Also rewrites public/stores.json, which is no longer used by the page but is
 * handy as a reference file.
 */

const fs = require('fs');
const path = require('path');
const S = require('../lib/stores');
const M = require('../lib/master');

const PAGE = path.join(__dirname, '..', 'public', 'index.html');
const START = '/*__STORES_START__*/';
const END = '/*__STORES_END__*/';

// Counts are of NORMALISED bins, matching what lib/master.js will actually find.
const stores = S.STORE_CODES.map((c) => ({ c, m: M.countFor(c) }));
const json = JSON.stringify(stores);

const html = fs.readFileSync(PAGE, 'utf8');
const a = html.indexOf(START);
const b = html.indexOf(END);
if (a < 0 || b < 0) {
  console.error(`\n  Could not find the ${START} … ${END} markers in public/index.html.\n`);
  process.exit(1);
}

fs.writeFileSync(PAGE, html.slice(0, a + START.length) + json + html.slice(b));
fs.writeFileSync(
  path.join(__dirname, '..', 'public', 'stores.json'),
  JSON.stringify({ stores }),
);

const total = stores.reduce((t, s) => t + s.m, 0);
console.log(`  embedded ${stores.length} stores (${total.toLocaleString('en-IN')} bins, ${(json.length / 1024).toFixed(1)} KB) into public/index.html`);
