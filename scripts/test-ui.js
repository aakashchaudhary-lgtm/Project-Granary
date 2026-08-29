#!/usr/bin/env node
/**
 * Front-end tests —  node scripts/test-ui.js
 *
 * Drives public/index.html through REAL DOM EVENTS in a fake DOM, rather than
 * calling its functions directly. That distinction matters: an earlier version
 * of this suite called renderPicker()/choose() by hand and passed while the
 * store picker was broken in the browser, because the bugs were in event
 * wiring and async load order, not in the functions themselves.
 *
 * Regressions locked down here:
 *   1. tapping an option must select it (pointerdown/click wiring)
 *   2. the store list is embedded, so the login screen must work with the
 *      network entirely down (it previously fetched, and could fail)
 *   3. assets must use relative paths, so the page works off a subpath
 *   4. capture rules: QR format gate, success pause, dedupe, blanks, over-long
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

let pass = 0; let fail = 0;
const ck = (n, c, e) => {
  if (c) { pass++; console.log('  PASS  ' + n); }
  else { fail++; console.log('  FAIL  ' + n + (e !== undefined ? '  [' + e + ']' : '')); }
};
const section = (s) => console.log('\n== ' + s + ' ==');

/* ------------------------------------------------------------ fake DOM --- */
function makeDom() {
  const els = {};
  const DESC = { pick: ['f_store', 'clr', 'plist'] };

  function El(id) {
    this.id = id;
    this.value = ''; this.className = ''; this.textContent = ''; this._html = '';
    this.style = {}; this.children = []; this._ev = {}; this._attrs = {};
    const set = new Set();
    this.classList = {
      add: (c) => set.add(c), remove: (c) => set.delete(c),
      contains: (c) => set.has(c),
      toggle: (c) => (set.has(c) ? set.delete(c) : set.add(c)),
    };
  }
  Object.defineProperty(El.prototype, 'innerHTML', {
    get() { return this._html; }, set(v) { this._html = v; },
  });
  El.prototype.addEventListener = function (t, f) { (this._ev[t] = this._ev[t] || []).push(f); };
  El.prototype.appendChild = function (c) { this.children.push(c); return c; };
  El.prototype.removeChild = function () {};
  El.prototype.focus = function () { this.fire('focus'); };
  El.prototype.click = function () {};
  El.prototype.select = function () {};
  El.prototype.getAttribute = function (k) { return this._attrs[k]; };
  El.prototype.setAttribute = function (k, v) { this._attrs[k] = v; };
  El.prototype.querySelector = function () { return null; };
  El.prototype.querySelectorAll = function () { return []; };
  El.prototype.closest = function () { return null; };
  El.prototype.contains = function (n) {
    if (!n) return false;
    if (n === this) return true;
    return (DESC[this.id] || []).indexOf(n.id) >= 0;
  };
  El.prototype.fire = function (type, extra) {
    const ev = Object.assign({ type, target: this, preventDefault() {}, stopPropagation() {} }, extra || {});
    (this._ev[type] || []).forEach((f) => f.call(this, ev));
    // The page assigns some handlers as .onclick properties rather than via
    // addEventListener — fire those too, or the test silently exercises nothing.
    const prop = this['on' + type];
    if (typeof prop === 'function') prop.call(this, ev);
    return ev;
  };
  Object.defineProperty(El.prototype, 'offsetHeight', { get() { return 100; } });
  Object.defineProperty(El.prototype, 'parentNode', { get() { return get('body'); } });

  function get(id) { return els[id] || (els[id] = new El(id)); }

  const doc = {
    getElementById: get,
    createElement: (t) => new El(t),
    body: get('body'),
    _ev: {},
    addEventListener(t, f) { (this._ev[t] = this._ev[t] || []).push(f); },
    fire(t, ev) { (this._ev[t] || []).forEach((f) => f(ev)); },
    execCommand: () => true,
    visibilityState: 'visible',
  };
  return { doc, get };
}

/** An option node as it would exist inside #plist, for hit-testing. */
function optionNode(code) {
  return {
    id: 'opt_' + code,
    _attrs: { 'data-c': code },
    getAttribute(k) { return this._attrs[k]; },
    closest(sel) { return sel === '[data-c]' ? this : null; },
  };
}

function loadPage(fetchImpl, search) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const scripts = html.match(/<script>([\s\S]*?)<\/script>/g) || [];
  const code = scripts
    .map((s) => s.replace(/^<script>/, '').replace(/<\/script>$/, ''))
    .sort((a, b) => b.length - a.length)[0];

  const { doc, get } = makeDom();
  const ctx = {
    document: doc,
    window: { scrollTo() {}, addEventListener() {} },
    location: { search: search || '' },
    navigator: {},
    localStorage: {
      _d: {}, getItem(k) { return k in this._d ? this._d[k] : null; },
      setItem(k, v) { this._d[k] = v; }, removeItem(k) { delete this._d[k]; },
    },
    URLSearchParams,
    Event: class { constructor(t) { this.type = t; } },
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
    confirm: () => true, alert: () => {},
    Blob: function () {}, URL: { createObjectURL: () => 'b', revokeObjectURL() {} },
    console,
    fetch: fetchImpl || (() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })),
  };
  ctx.window.document = doc;
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return { ctx, get, doc };
}

const ROOT = path.join(__dirname, '..', 'public');
const storesJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'stores.json'), 'utf8'));
const served = (url) => {
  const p = String(url).split('?')[0].replace(/^\//, '');
  const f = path.join(ROOT, p);
  if (fs.existsSync(f)) {
    return Promise.resolve({ ok: true, json: () => Promise.resolve(JSON.parse(fs.readFileSync(f, 'utf8'))) });
  }
  return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
};

(async () => {
  /* ================= the store list is embedded ================= */
  section('store list — embedded, no network needed');
  // Every fetch REJECTS: proves the login screen does not depend on the network.
  // This is the regression that produced "Could not load the store list."
  const page = loadPage(() => Promise.reject(new Error('no network')));
  const F = page.get('f_store');
  const LIST = page.get('plist');

  F.fire('focus');
  ck('PICKER WORKS WITH EVERY FETCH FAILING', page.ctx.PICK.filtered.length === 40,
    page.ctx.PICK.filtered.length);
  ck('options render immediately', LIST.innerHTML.indexOf('data-c="TL5C"') > 0);
  ck('never shows a loading state', LIST.innerHTML.indexOf('Loading') < 0);
  ck('never shows a load-failure message', LIST.innerHTML.indexOf('Could not load') < 0);

  const embedded = page.ctx.STORES;
  const M0 = require('../lib/master');
  ck('embedded codes match the master index',
    embedded.map((s) => s.c).join(',') === require('../lib/stores').STORE_CODES.join(','));
  const badCount = embedded.filter((s) => s.m !== M0.countFor(s.c));
  ck('embedded counts match the master', badCount.length === 0,
    badCount.map((s) => s.c).join(','));

  section('?store= pre-selection');
  const pre = loadPage(served, '?store=tl6t');
  ck('pre-selects from the URL, case-insensitively', pre.get('f_store').value === 'TL6T',
    pre.get('f_store').value);
  const junk = loadPage(served, '?store=NOTREAL');
  ck('ignores an unknown code in the URL', junk.get('f_store').value === '');

  /* ================= picker interaction ================= */
  section('store picker — interaction');
  F.value = 'tl6'; F.fire('input');
  ck('typing filters', page.ctx.PICK.filtered.length > 0
    && page.ctx.PICK.filtered.every((s) => s.c.indexOf('TL6') === 0),
  page.ctx.PICK.filtered.map((s) => s.c).join(','));
  ck('highlights the matched substring', LIST.innerHTML.indexOf('<mark>') > 0);
  ck('shows the master size per option', LIST.innerHTML.indexOf('bins in system') > 0);

  LIST.fire('pointerdown', { target: optionNode('TL6T') });
  ck('TAPPING AN OPTION SELECTS IT', F.value === 'TL6T', F.value);
  ck('selecting closes the list', !page.get('pick').classList.contains('open'));
  ck('selected() resolves it', page.ctx.selected() === 'TL6T');
  ck('store banner appears', page.get('storeinfo').innerHTML.indexOf('TL6T') >= 0);

  F.value = ''; F.fire('focus');
  LIST.fire('click', { target: optionNode('TD0S') });
  ck('click also selects (fallback path)', F.value === 'TD0S', F.value);

  F.value = 'ZZZZ'; F.fire('input');
  ck('genuine no-match still says so', LIST.innerHTML.indexOf('No store code matches') > 0);

  section('store picker — keyboard');
  F.value = ''; F.fire('focus');
  F.fire('keydown', { key: 'ArrowDown' });
  ck('ArrowDown highlights the first option', page.ctx.PICK.hi === 0, page.ctx.PICK.hi);
  F.fire('keydown', { key: 'ArrowDown' });
  ck('ArrowDown moves on', page.ctx.PICK.hi === 1, page.ctx.PICK.hi);
  F.fire('keydown', { key: 'ArrowUp' });
  ck('ArrowUp moves back', page.ctx.PICK.hi === 0, page.ctx.PICK.hi);
  const expect = page.ctx.PICK.filtered[0].c;
  F.fire('keydown', { key: 'Enter' });
  ck('Enter selects the highlighted option', F.value === expect, F.value);
  F.fire('focus'); F.fire('keydown', { key: 'Escape' });
  ck('Escape closes', !page.get('pick').classList.contains('open'));

  section('store picker — clear + outside click');
  F.value = 'TD0S'; F.fire('focus');
  page.get('clr').fire('click');
  ck('clear empties the field', F.value === '');
  ck('clear reopens the list', page.get('pick').classList.contains('open'));
  page.doc.fire('click', { target: page.get('body') });
  ck('clicking outside closes', !page.get('pick').classList.contains('open'));
  page.get('pick').classList.add('open'); page.ctx.PICK.open = true;
  page.doc.fire('click', { target: F });
  ck('clicking INSIDE does not close', page.get('pick').classList.contains('open'));

  /* ================= capture rules ================= */
  section('capture rules');
  const cap = loadPage(served);
  await new Promise((r) => setTimeout(r, 30));
  const M = require('../lib/master');
  const master = JSON.parse(fs.readFileSync(path.join(ROOT, 'master', 'T6HZ.json'), 'utf8'));

  cap.ctx.S.store = 'T6HZ';
  cap.ctx.S.scans = []; cap.ctx.S.seq = 0; cap.ctx.S.synced = 0;
  cap.ctx.SEEN = Object.create(null);
  const idx = Object.create(null);
  master.bins.forEach((b) => { idx[cap.ctx.norm(b)] = true; });
  cap.ctx.MASTER = idx;

  cap.ctx.add('101-1-5', 'scanned');
  ck('captures a known bin as IN SYSTEM', cap.ctx.S.scans.length === 1 && cap.ctx.S.scans[0].known === true);
  ck('pauses after a successful QR scan',
    cap.get('scanhold').className === 'scanhold'
    && cap.get('holdbin').textContent === '101-1-5'
    && cap.get('nextbin').textContent === 'Next Bin',
    cap.get('scanhold').className);
  cap.get('nextbin').fire('click');
  ck('Next Bin clears the scan pause', cap.get('scanhold').className.indexOf('hide') >= 0,
    cap.get('scanhold').className);
  cap.ctx.add('999-9-9', 'scanned');
  ck('flags an unknown bin as NOT IN SYSTEM', cap.ctx.S.scans[1].known === false);
  cap.ctx.add('101-1-5', 'scanned');
  ck('rejects an exact duplicate', cap.ctx.S.scans.length === 2);
  cap.ctx.onScan('101.1.5');
  ck('rejects a non-standard QR scan', cap.ctx.S.scans.length === 2);
  ck('prompts manual entry for non-standard QR',
    cap.get('scanhold').className === 'scanhold'
    && cap.get('holdstatus').textContent === 'INVALID QR FORMAT',
    cap.get('holdstatus').textContent);
  cap.get('nextbin').fire('click');
  ck('manual prompt moves to the typing path',
    cap.ctx.NEEDS_MANUAL_AFTER_QR === true
    && cap.get('m_bin').placeholder.indexOf('manually') >= 0);
  cap.get('m_bin').value = 'ODD BIN 7';
  cap.ctx.manualAdd();
  ck('accepts a typed non-standard bin', cap.ctx.S.scans.length === 3 && cap.ctx.S.scans[2].method === 'typed');
  ck('manual entry after a bad QR clears the prompt', cap.ctx.NEEDS_MANUAL_AFTER_QR === false);
  cap.ctx.add('   ', 'scanned');
  ck('ignores blank scans', cap.ctx.S.scans.length === 3);
  cap.ctx.add('x'.repeat(80), 'scanned');
  ck('rejects an over-long payload', cap.ctx.S.scans.length === 3);
  ck('sequence numbers stay unique', new Set(cap.ctx.S.scans.map((s) => s.seq)).size === 3);

  section('client / server agreement');
  const badN = ['101-1-5', '118.6.1', '101_1_5', '  ccvl positive ', 'ZZZ-1', 'PUT_DFLT', '']
    .filter((x) => cap.ctx.norm(x) !== M.normalise(x));
  ck('norm() matches lib/master.js', badN.length === 0, badN.join('|'));
  const badS = ['101-1-5', '118.6.1', '1234-1-5', '101-10-5', 'PUT_DFLT', '']
    .filter((x) => cap.ctx.isStandard(x) !== M.isStandard(x));
  ck('isStandard() matches lib/master.js', badS.length === 0, badS.join('|'));

  const t = cap.ctx.totals();
  ck('totals agree with the server master',
    t.known === cap.ctx.S.scans.filter((s) => M.inMaster('T6HZ', s.bin)).length, `${t.known}`);

  section('camera fallback');
  cap.ctx.startCamera();
  ck('no BarcodeDetector -> explains, manual entry survives',
    cap.get('camoff').innerHTML.indexOf('cannot scan') > 0);


  /* ================= offline start ================= */
  section('offline start — no server at all');
  const off = loadPage(() => Promise.reject(new Error('no network')));
  off.get('f_store').value = 'T6HZ';
  off.get('f_desig').value = 'Store Manager';
  off.get('f_name').value = 'Rahul Sharma';
  off.get('f_emp').value = 'FYND12345';
  off.get('f_num').value = '9820011223';
  off.get('start').fire('click');
  await new Promise((r) => setTimeout(r, 60));

  ck('STARTS ANYWAY WITH NO SERVER', off.get('scan').className === '', off.get('scan').className);
  ck('login screen is dismissed', off.get('login').className === 'hide');
  ck('flagged offline', off.ctx.S.offline === true);
  ck('no token held', off.ctx.S.token === '');
  ck('session id still generated', /^T6HZ-/.test(off.ctx.S.sessionId), off.ctx.S.sessionId);
  ck('explains itself in a banner', off.get('offbanner').innerHTML.indexOf('Working offline') > 0);
  ck('sync line shows offline', off.get('synctxt').textContent.indexOf('Offline') >= 0,
    off.get('synctxt').textContent);

  off.ctx.add('101-1-5', 'scanned');
  off.ctx.add('999-9-9', 'scanned');
  off.ctx.add('NO LABEL 3', 'typed');
  ck('capture works offline', off.ctx.S.scans.length === 3, off.ctx.S.scans.length);
  ck('banner counts what is waiting', off.get('offbanner').innerHTML.indexOf('3') > 0);
  ck('persisted to the device', JSON.parse(off.ctx.localStorage.getItem('bincensus_v1')).scans.length === 3);

  await off.ctx.flush();
  ck('flush offline keeps everything queued', off.ctx.S.synced === 0);
  ck('nothing silently dropped', off.ctx.S.scans.length === 3);

  section('offline -> online recovery');
  const calls = [];
  let online = false;
  const rec = loadPage((url, opts) => {
    calls.push(String(url));
    if (!online) return Promise.reject(new Error('no network'));
    if (String(url).indexOf('api/auth') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ token: 'TOK', expiresIn: 999, bins: 10 }) });
    }
    if (String(url).indexOf('api/scan') >= 0) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, written: 2 }) });
    }
    return served(url);
  });
  rec.get('f_store').value = 'T6HZ'; rec.get('f_desig').value = 'Store Manager';
  rec.get('f_name').value = 'A B'; rec.get('f_emp').value = 'E1'; rec.get('f_num').value = '9820011223';
  rec.get('start').fire('click');
  await new Promise((r) => setTimeout(r, 60));
  ck('starts offline', rec.ctx.S.offline === true);

  rec.ctx.add('101-1-5', 'scanned');
  rec.ctx.add('102-1-1', 'scanned');
  ck('two bins queued', rec.ctx.S.scans.length === 2);

  online = true;                      // signal comes back
  await rec.ctx.flush();
  await new Promise((r) => setTimeout(r, 20));
  ck('MINTS A TOKEN ON RECONNECT', rec.ctx.S.token === 'TOK', rec.ctx.S.token);
  ck('clears the offline flag', rec.ctx.S.offline === false);
  ck('uploads the queue', rec.ctx.S.synced === 2, rec.ctx.S.synced);
  ck('banner cleared', rec.get('offbanner').innerHTML === '');
  ck('auth was retried, not assumed', calls.filter((c) => c.indexOf('api/auth') >= 0).length >= 2);

  section('expired token mid-walk');
  rec.ctx.S.token = 'STALE';
  rec.ctx.S.synced = 0;
  const before = rec.ctx.S.scans.length;
  online = 'expire';
  const rec2 = rec;
  // simulate a 401 from the scan endpoint
  rec2.ctx.fetch = (url) => {
    if (String(url).indexOf('api/scan') >= 0) {
      const e = { ok: false, status: 401, json: () => Promise.resolve({ error: 'expired' }) };
      return Promise.resolve(e);
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ token: 'FRESH', expiresIn: 9, bins: 1 }) });
  };
  await rec2.ctx.flush();
  await new Promise((r) => setTimeout(r, 20));
  ck('drops the stale token instead of stranding the walk', rec2.ctx.S.token === '' || rec2.ctx.S.token === 'FRESH',
    rec2.ctx.S.token);
  ck('no scans lost', rec2.ctx.S.scans.length === before);


  section('finishing while still offline');
  const fin = loadPage(() => Promise.reject(new Error('no network')));
  fin.get('f_store').value = 'T6HZ'; fin.get('f_desig').value = 'Store Manager';
  fin.get('f_name').value = 'C D'; fin.get('f_emp').value = 'E9'; fin.get('f_num').value = '9820011223';
  fin.get('start').fire('click');
  await new Promise((r) => setTimeout(r, 60));
  fin.ctx.add('101-1-5', 'scanned');
  fin.ctx.add('777-7-7', 'scanned');

  fin.get('finish').fire('click');
  ck('review screen opens', fin.get('done').className === '', fin.get('done').className);
  ck('counts shown', fin.get('d_n').textContent === '2', fin.get('d_n').textContent);

  fin.get('dosubmit').fire('click');
  await new Promise((r) => setTimeout(r, 60));
  const rec3 = fin.get('d_receipt').innerHTML;
  ck('SUBMIT OFFLINE IS NOT A DEAD END', rec3.indexOf('Still offline') > 0, rec3.slice(0, 80));
  ck('tells them to retry when they have signal', rec3.indexOf('Submit census') > 0);
  ck('offers the CSV as a fallback', rec3.indexOf('CSV') > 0);
  ck('CSV download button is reachable', fin.get('d_post').className === 'card', fin.get('d_post').className);
  ck('submit button re-enabled for a retry', fin.get('dosubmit').textContent === 'Submit census');
  ck('scans still intact', fin.ctx.S.scans.length === 2);

  /* ================= static hygiene ================= */
  section('page hygiene');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  ck('no passcode field or wording', html.indexOf('f_pass') < 0 && !/passcode/i.test(html));
  ck('no link to the removed validation app', !/Bin Validation/i.test(html));
  ck('store list is embedded, never fetched', html.indexOf('stores.json') < 0);
  ck('embed markers present for build-stores',
    html.indexOf('/*__STORES_START__*/') > 0 && html.indexOf('/*__STORES_END__*/') > 0);
  ck('master fetched relatively', html.indexOf("fetch('master/'") > 0);
  ck('api calls relative', html.indexOf("api('api/auth'") > 0 && html.indexOf("api('/api/") < 0);
  ck('manual entry field present', html.indexOf('id="m_bin"') > 0);

  console.log('\n' + (fail === 0 ? `ALL ${pass} UI CHECKS PASSED` : `${fail} FAILED, ${pass} passed`) + '\n');
  process.exit(fail ? 1 : 0);
})();
