/**
 * The 40 Mumbai store codes and how many bins Shipsy lists for each.
 *
 * Derived from data/master-index.json, which is generated alongside the
 * per-store master files. Counts are of NORMALISED bins, so they match what
 * lib/master.js will actually find when a scan is looked up.
 */

const INDEX = require('../data/master-index.json');

const STORE_CODES = Object.keys(INDEX).sort();

function isStore(code) {
  return typeof code === 'string'
    && Object.prototype.hasOwnProperty.call(INDEX, code);
}

/** How many bins the Shipsy master holds for this store. */
function masterSize(code) {
  return INDEX[code] || 0;
}

module.exports = { STORE_CODES, isStore, masterSize, INDEX };
