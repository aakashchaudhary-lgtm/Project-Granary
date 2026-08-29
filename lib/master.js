/**
 * The FULL Shipsy bin master (376,256 store-bin pairs), used to tell a scanned
 * bin apart from one that is not in the system.
 *
 * Loaded per store and cached, never all at once: the largest store (T9I6) is
 * 45,755 bins / 447 KB, the median is ~8,000. Requiring all 40 would be 3.7 MB
 * on every cold start for no reason.
 *
 * The client gets the same files from /master/<STORE>.json for live badges, but
 * the flag written to the sheet is ALWAYS recomputed here — a client could
 * claim anything.
 */

const path = require('path');
const fs = require('fs');

const DIR = path.join(__dirname, '..', 'data', 'master');
const cache = new Map();

/** The standard bin format: 3-digit rack, 1-digit shelf, 1-digit slot. */
const STANDARD = /^\d{3}-\d-\d$/;

function isStandard(bin) {
  return STANDARD.test(String(bin || '').trim());
}

/**
 * Normalise a bin ID for comparison: uppercase, trimmed, dot/underscore
 * separators unified to hyphens. `118.6.1` and `118-6-1` are the same physical
 * bin recorded two ways — treating them as different would inflate the
 * "not in master" count with pure formatting noise.
 */
function normalise(bin) {
  return String(bin || '').trim().toUpperCase().replace(/[._]/g, '-');
}

/** Set of normalised bin IDs for one store. Empty set for an unknown store. */
function binsFor(store) {
  const code = String(store || '').toUpperCase();
  if (cache.has(code)) return cache.get(code);

  const file = path.join(DIR, `${code}.json`);
  let set = new Set();
  try {
    if (fs.existsSync(file)) {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      set = new Set((d.bins || []).map(normalise));
    }
  } catch (e) {
    console.error('[master] could not load', code, e.message);
  }
  cache.set(code, set);
  return set;
}

function inMaster(store, bin) {
  return binsFor(store).has(normalise(bin));
}

function countFor(store) {
  return binsFor(store).size;
}

module.exports = { isStandard, normalise, binsFor, inMaster, countFor, STANDARD };
