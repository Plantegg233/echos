#!/usr/bin/env node
/* Browser test for the v1.1.2 catalog behaviour (task-9):
 *   1. "Curated" sort follows the active library's managed order (lib.albumIds).
 *   2. Auto catalog numbers (ECH-xxx) are scoped to the active library and
 *      restart at ECH-001 in the current display order (current sort mode).
 *      Switching library / sort / reordering in the manager renumbers them.
 *
 * Drives the real app in the agent browser over raw CDP against
 * tools/libraries-preview.html (generated from index.html). The localhost
 * origin's localStorage is snapshotted before the run and restored afterwards.
 *
 * Run:  node echos/tools/libraries-catalog-ui-test.mjs
 * Env:  CDP_HTTP (default http://127.0.0.1:50496), LIB_URL (default below)
 * Out:  echos/.shots/libraries-catalog-ui/*.png + report.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CDP = process.env.CDP_HTTP || 'http://127.0.0.1:50496';
const URL_ = process.env.LIB_URL || 'http://localhost:4173/tools/libraries-preview.html';
const SHOTS = path.join(ROOT, '.shots', 'libraries-catalog-ui');
fs.mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, cond, detail) {
  const ok = !!cond;
  results.push({ name, ok, detail: detail === undefined ? '' : String(detail) });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined && detail !== '' ? '  [' + detail + ']' : ''));
}
const ECH = (n) => 'ECH-' + String(n).padStart(3, '0');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ------------------------------------------------------------------ CDP glue */
const tab = await (await fetch(`${CDP}/json/new?${encodeURIComponent(URL_)}`, { method: 'PUT' })).json();
if (!tab || !tab.webSocketDebuggerUrl) throw new Error('could not open a CDP tab at ' + CDP + ' (set CDP_HTTP)');
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true });
  ws.addEventListener('error', () => rej(new Error('CDP socket failed')), { once: true });
});
let msgId = 0;
const pending = new Map();
const pageErrors = [];
const consoleErrors = [];
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
  if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails;
    pageErrors.push((d.exception && d.exception.description) || d.text || 'unknown exception');
  } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    consoleErrors.push(msg.params.args.map((a) => (a.value != null ? a.value : (a.description || ''))).join(' '));
  }
});
function send(method, params = {}) {
  return new Promise((resolve) => { const id = ++msgId; pending.set(id, (m) => resolve(m.result || m)); ws.send(JSON.stringify({ id, method, params })); });
}
async function js(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: false });
  if (r.exceptionDetails) throw new Error('evaluate failed: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text) + '\n  expr: ' + String(expression).slice(0, 160));
  return r.result ? r.result.value : undefined;
}
async function waitFor(expression, timeout = 6000, label = expression) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try { last = await js(expression); if (last) return last; } catch (e) { last = String(e && e.message); }
    await sleep(70);
  }
  throw new Error('waitFor timeout: ' + String(label).slice(0, 200) + ' (last=' + JSON.stringify(last) + ')');
}
async function mouseMove(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', pointerType: 'mouse' });
}
async function clickAt(x, y) {
  await mouseMove(x, y);
  await sleep(50);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' });
  await sleep(35);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse' });
}
async function rect(selector) {
  return js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; })()`);
}
async function clickSel(selector) {
  await js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (e && e.scrollIntoView) { try { e.scrollIntoView({ block: 'center', inline: 'center' }); } catch (err) {} } return true; })()`);
  await sleep(60);
  const r = await rect(selector);
  if (!r || r.w < 1 || r.h < 1) throw new Error('clickSel: missing/zero-size ' + selector);
  await clickAt(r.x + r.w / 2, r.y + r.h / 2);
  await sleep(90);
}
async function pressKey(key, code, vk, modifiers = 0) {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
  await sleep(40);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
  await sleep(80);
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  if (r && r.data) fs.writeFileSync(path.join(SHOTS, name), Buffer.from(r.data, 'base64'));
}
function storeExpr() { return "JSON.parse(localStorage.getItem('echos.libraries.v1') || 'null')"; }
const libById = (st, id) => st.libraries.find((l) => l.id === id);
async function showDock() {
  const r = await rect('.lib-dock-pill');
  await mouseMove(r.x + r.w / 2, r.y + r.h / 2);
  await waitFor("!document.getElementById('libDock').hidden && document.getElementById('libDock').classList.contains('is-visible')", 2500, 'dock visible near pointer');
}
/* Replicates core.js's collator + title/year comparators for expected orders. */
const coll = new Intl.Collator(['zh-Hans-CN', 'en'], { numeric: true, sensitivity: 'base' });
const sortByTitle = (albums) => albums.slice().sort((a, b) => coll.compare(a.name, b.name) || coll.compare(a.artist, b.artist));
const sortByYear = (albums) => albums.slice().sort((a, b) => ((b.releaseYear || 0) - (a.releaseYear || 0)) || coll.compare(a.name, b.name));
async function snap() {
  return js("({ ids: window.Echos.catalog.map(function (a) { return a.id; }), codes: window.Echos.catalog.map(function (a) { return a.catalog; }), slots: Array.from(document.querySelectorAll('.slot')).map(function (e) { return e.dataset.slotId; }), labels: Array.from(document.querySelectorAll('.slot')).map(function (e) { return e.getAttribute('aria-label') || ''; }) })");
}
async function waitShelf(ids, label) {
  await waitFor("(() => { const c = window.Echos.catalog.map(function (a) { return a.id; }); const s = Array.from(document.querySelectorAll('.slot')).map(function (e) { return e.dataset.slotId; }); const want = " + JSON.stringify(ids) + "; return JSON.stringify(c) === JSON.stringify(want) && JSON.stringify(s) === JSON.stringify(want); })()", 5000, label);
  await sleep(120);
}
function labelsHaveCodes(s) {
  return s.labels.length === s.ids.length && s.labels.every((l, i) => l.indexOf(ECH(i + 1) + '. Pull out to inspect.') !== -1);
}

let snapshot = '[]';
let exited = false;
try {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitFor("document.readyState === 'complete' && !!window.EchosLibraries", 20000, 'preview page loaded');

  /* clean start on this origin (snapshot + drop only the libraries store) */
  snapshot = await js("JSON.stringify(Object.entries(localStorage))");
  await js("localStorage.removeItem('echos.libraries.v1'); location.reload(); true");
  await waitFor("document.readyState === 'complete' && !!window.Echos && !!window.EchosLibraries && !!document.querySelector('.app') && document.querySelector('.app').dataset.boot === 'ready'", 25000, 'app boot ready');
  await waitFor("document.getElementById('libDock') && !document.getElementById('libDock').hidden", 8000, 'dock visible');
  await sleep(1000); // let the shelf entrance finish so slots can be hovered

  const all = await js("window.Echos.allAlbums().map(function (a) { return { id: a.id, name: a.name, artist: a.artist || '', releaseYear: a.releaseYear || 0, catalog: a.catalog }; })");
  const allIds = all.map((a) => a.id);
  const baseCodes = all.map((a) => a.catalog);
  const baseOrder = allIds.slice();
  const byId = Object.fromEntries(all.map((a) => [a.id, a]));
  const nextCode0 = await js('nextCatalogCode()');
  check('setup: catalog has the built-in albums', all.length >= 2, all.length + ' albums: ' + allIds.join(','));

  /* ------------------------------------------- 1. fresh: curated = seed order + ECH-001.. */
  const fresh = await snap();
  check('fresh: curated display order is the default library order', same(fresh.ids, baseOrder) && same(fresh.slots, baseOrder), fresh.ids.join(','));
  check('fresh: codes run ECH-001.. in display order', same(fresh.codes, fresh.ids.map((_, i) => ECH(i + 1))) && labelsHaveCodes(fresh), fresh.codes.join(','));
  await shot('01-fresh-curated.png');

  /* ------------------------------------------- 2. new library with a custom managed order */
  const rev = allIds.slice().reverse();
  const libB = await js("window.EchosLibraries.createLibrary('顺序验证', { albumIds: " + JSON.stringify(rev) + " }).id");
  await waitShelf(rev, 'switched to new library order');
  const bCurated = await snap();
  check('curated: follows the library manager order (reversed), not seed order', same(bCurated.ids, rev) && same(bCurated.slots, rev), bCurated.ids.join(','));
  check('numbers: restart at ECH-001 in the library order', same(bCurated.codes, rev.map((_, i) => ECH(i + 1))) && labelsHaveCodes(bCurated), bCurated.codes.join(','));
  const codeOfLastInDefault = bCurated.codes[0]; // rev[0] is the last album of the default library
  const codeOfFirstInDefault = bCurated.codes[bCurated.codes.length - 1];
  check('numbers: same album gets a library-scoped code (last default album = ECH-001 here)', rev[0] === baseOrder[baseOrder.length - 1] && codeOfLastInDefault === 'ECH-001' && rev[rev.length - 1] === baseOrder[0] && codeOfFirstInDefault === ECH(allIds.length), 'last=' + codeOfLastInDefault + ' first=' + codeOfFirstInDefault);

  /* shelf hover card shows the catalog number from the active library */
  let hoverShown = false;
  let hoverText = '';
  try {
    const r0 = await rect('.slot');
    if (r0 && r0.w > 1) {
      await mouseMove(r0.x + r0.w / 2, r0.y + r0.h / 2);
      await waitFor("document.getElementById('hoverCard').classList.contains('is-visible')", 1500, 'hover card');
      hoverShown = true;
      hoverText = await js("document.getElementById('hoverKicker').textContent");
      await mouseMove(20, 20);
      await sleep(250);
    }
  } catch (e) { console.log('WARN shelf hover card not engaged: ' + String(e.message).slice(0, 140)); }
  check('shelf hover: kicker shows the album catalog number', hoverShown && hoverText.indexOf('ECH-001 · ') === 0, hoverText || 'not hovered');
  await shot('02-lib-order.png');

  /* ------------------------------------------- 3. sort = title: renumber in title order */
  await js("applySort('title')");
  const titleOrder = sortByTitle(rev.map((id) => byId[id])).map((a) => a.id);
  await waitShelf(titleOrder, 'title sort');
  const bTitle = await snap();
  const titleLabel = await js("document.getElementById('sortLabel').textContent");
  check('title: display order is the title order of the library albums', same(bTitle.ids, titleOrder), bTitle.ids.join(','));
  check('title: codes are recomputed ECH-001.. in the title order', same(bTitle.codes, titleOrder.map((_, i) => ECH(i + 1))) && labelsHaveCodes(bTitle), bTitle.codes.join(',') + ' | label=' + titleLabel);
  await shot('03-title-renumbered.png');

  /* ------------------------------------------- 4. sort = year, then back to curated */
  await js("applySort('year')");
  const yearOrder = sortByYear(rev.map((id) => byId[id])).map((a) => a.id);
  await waitShelf(yearOrder, 'year sort');
  const bYear = await snap();
  check('year: codes are recomputed ECH-001.. in the year order', same(bYear.ids, yearOrder) && same(bYear.codes, yearOrder.map((_, i) => ECH(i + 1))), bYear.ids.join(',') + ' => ' + bYear.codes.join(','));
  await js("applySort('curated')");
  await waitShelf(rev, 'curated again');
  const bBack = await snap();
  check('curated again: codes and order return to the managed order', same(bBack.codes, rev.map((_, i) => ECH(i + 1))) && labelsHaveCodes(bBack), bBack.codes.join(','));

  /* ------------------------------------------- 5. switch to default library: independent numbers */
  await showDock();
  const gear = await rect('.lib-dock-gear');
  await mouseMove(gear.x + gear.w / 2, gear.y + gear.h / 2);
  await waitFor("(() => { const b = document.querySelector('[data-lib-bubble]'); return !b.hidden && b.classList.contains('is-visible'); })()", 2500, 'bubble open');
  await clickSel('.lib-bubble-item[data-lib-switch="lib_default"]');
  await waitFor("(JSON.parse(localStorage.getItem('echos.libraries.v1') || '{}').activeId) === 'lib_default'", 3000, 'default active');
  await waitShelf(baseOrder, 'default library shelf');
  const dSnap = await snap();
  check('switch: default library shows seed order and its own ECH-001.. numbers', same(dSnap.ids, baseOrder) && same(dSnap.codes, baseOrder.map((_, i) => ECH(i + 1))) && labelsHaveCodes(dSnap), dSnap.codes.join(','));
  check('switch: the same album keeps a DIFFERENT code per library', dSnap.codes[baseOrder.length - 1] === ECH(allIds.length) && codeOfLastInDefault === 'ECH-001', 'default last=' + dSnap.codes[baseOrder.length - 1] + ' vs libB=' + codeOfLastInDefault);
  await shot('04-default-library.png');

  /* base records + nextCatalogCode must not be mutated by the display renumbering */
  const baseAfter = await js("window.Echos.allAlbums().map(function (a) { return a.catalog; })");
  const nextCode1 = await js('nextCatalogCode()');
  check('base records: allAlbums() catalog codes and nextCatalogCode() are unchanged', same(baseAfter, baseCodes) && nextCode1 === nextCode0, baseAfter.join(',') + ' / next=' + nextCode1 + ' (was ' + nextCode0 + ')');

  /* ------------------------------------------- 6. back to libB, reorder through the manager UI */
  await showDock();
  const gear2 = await rect('.lib-dock-gear');
  await mouseMove(gear2.x + gear2.w / 2, gear2.y + gear2.h / 2);
  await waitFor("(() => { const b = document.querySelector('[data-lib-bubble]'); return !b.hidden && b.classList.contains('is-visible'); })()", 2500, 'bubble open 2');
  await clickSel(`.lib-bubble-item[data-lib-switch="${libB}"]`);
  await waitFor("(JSON.parse(localStorage.getItem('echos.libraries.v1') || '{}').activeId) === " + JSON.stringify(libB), 3000, 'libB active');
  await waitShelf(rev, 'libB shelf again');
  await mouseMove(30, 300);
  await sleep(200);
  await showDock();
  await clickSel('.lib-dock-gear');
  await waitFor("!document.getElementById('libManager').hidden", 3000, 'manager open');
  await waitFor("document.querySelectorAll('[data-lib-album-row]').length === " + rev.length, 3000, 'manager rows');
  const managerName = await js("document.querySelector('[data-lib-name-input]').value");
  check('manager: opens on the active library with its albums in managed order', managerName === '顺序验证' && same(await js("Array.from(document.querySelectorAll('[data-lib-album-row]')).map(function (r) { return r.getAttribute('data-key'); })"), rev), managerName);
  await clickSel('[data-lib-album-list] [data-lib-mgr-action="album-down"]');
  const moved = [rev[1], rev[0]].concat(rev.slice(2));
  await waitFor("(() => { const st = JSON.parse(localStorage.getItem('echos.libraries.v1') || '{}'); const l = (st.libraries || []).filter(function (x) { return x.id === " + JSON.stringify(libB) + "; })[0]; return !!l && JSON.stringify(l.albumIds) === " + JSON.stringify(JSON.stringify(moved)) + "; })()", 4000, 'store order moved');
  await waitShelf(moved, 'shelf follows manager reorder');
  const afterMove = await snap();
  check('manager reorder: shelf order + ECH numbers update immediately', same(afterMove.ids, moved) && same(afterMove.codes, moved.map((_, i) => ECH(i + 1))) && labelsHaveCodes(afterMove), moved.join(',') + ' => ' + afterMove.codes.join(','));
  await shot('05-manager-reordered.png');
  await clickSel(`[data-lib-album-list] [data-lib-mgr-action="album-up"][data-key="${rev[0]}"]`);
  await waitFor("(() => { const st = JSON.parse(localStorage.getItem('echos.libraries.v1') || '{}'); const l = (st.libraries || []).filter(function (x) { return x.id === " + JSON.stringify(libB) + "; })[0]; return !!l && JSON.stringify(l.albumIds) === " + JSON.stringify(JSON.stringify(rev)) + "; })()", 4000, 'store order restored');
  await waitShelf(rev, 'shelf restored');
  const afterUp = await snap();
  check('manager reorder back: codes return to ECH-001.. in the original library order', same(afterUp.codes, rev.map((_, i) => ECH(i + 1))), afterUp.codes.join(','));
  await pressKey('Escape', 'Escape', 27);
  await waitFor("document.getElementById('libManager').hidden === true", 3000, 'manager closed');

  check('no uncaught page exceptions', pageErrors.length === 0, pageErrors.slice(0, 3).join(' || ').slice(0, 400));
} catch (err) {
  exited = true;
  console.error('TEST ABORTED: ' + (err && err.stack ? err.stack : err));
  results.push({ name: 'TEST COMPLETED', ok: false, detail: String(err && err.message ? err.message : err).slice(0, 300) });
  try { await shot('99-abort.png'); } catch (e) { /* ignore */ }
} finally {
  try {
    await js(`(() => { localStorage.clear(); const snap = ${snapshot}; for (let i = 0; i < snap.length; i++) localStorage.setItem(snap[i][0], snap[i][1]); return true; })()`);
  } catch (e) { console.log('WARN could not restore localStorage: ' + e.message); }
  fs.writeFileSync(path.join(SHOTS, 'report.json'), JSON.stringify({ at: new Date().toISOString(), url: URL_, results, pageErrors, consoleErrors }, null, 2));
  try { await fetch(`${CDP}/json/close/${tab.id}`); } catch (e) { /* ignore */ }
  try { ws.close(); } catch (e) { /* ignore */ }
  const passed = results.filter((r) => r.ok).length;
  console.log('\n' + passed + ' passed, ' + (results.length - passed) + ' failed' + (consoleErrors.length ? '  (console errors: ' + consoleErrors.length + ')' : ''));
  if (consoleErrors.length) console.log('console errors (sample): ' + consoleErrors.slice(0, 4).join(' | ').slice(0, 500));
  process.exit(exited || passed !== results.length ? 1 : 0);
}
