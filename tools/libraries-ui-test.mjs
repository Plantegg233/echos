#!/usr/bin/env node
/* End-to-end UI test for the Echos record libraries (libraries.js / libraries.css).
 *
 * Drives the real app in the visible agent browser over raw CDP and checks the
 * bottom switcher, hover halo, gear bubble, management modal (create/edit/
 * rename/add album/remove album/share/import/delete), the add-target picker wired
 * into the search "Add" flow, the community stats hook, and shelf/wall filtering.
 *
 * It loads tools/libraries-preview.html (index.html + libraries tags injected by
 * tools/libraries-make-preview.cjs; index.html itself is never edited here) from
 * http://localhost:4173 so its localStorage is isolated from the 127.0.0.1 origin
 * used by the rest of the team. The origin's localStorage is snapshotted before
 * the run and restored afterwards.
 *
 * Run:  node echos/tools/libraries-ui-test.cjs
 * Env:  CDP_HTTP (default http://127.0.0.1:50496), LIB_URL (default above)
 * Out:  echos/.shots/libraries-ui/*.png + report.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CDP = process.env.CDP_HTTP || 'http://127.0.0.1:50496';
const URL_ = process.env.LIB_URL || 'http://localhost:4173/tools/libraries-preview.html';
const SHOTS = path.join(ROOT, '.shots', 'libraries-ui');
fs.mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, cond, detail) {
  const ok = !!cond;
  results.push({ name, ok, detail: detail === undefined ? '' : String(detail) });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined && detail !== '' ? '  [' + detail + ']' : ''));
}

/* ------------------------------------------------------------------ CDP glue */
const tab = await (await fetch(`${CDP}/json/new?${encodeURIComponent(URL_)}`, { method: 'PUT' })).json();
if (!tab || !tab.webSocketDebuggerUrl) throw new Error('could not open a CDP tab at ' + CDP);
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
async function clickSel(selector, label) {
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
async function fill(selector, text) {
  await clickSel(selector);
  const ok = await js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  if (!ok) throw new Error('fill: missing ' + selector);
  if (text) await send('Input.insertText', { text: String(text) });
  await sleep(80);
}
function storeExpr() { return "JSON.parse(localStorage.getItem('echos.libraries.v1') || 'null')"; }
async function getStore() { return js(storeExpr()); }
async function waitStore(fn, timeout = 6000, label = 'store') {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    const st = await getStore();
    last = st;
    try { if (st && fn(st)) return st; } catch (e) { /* keep polling */ }
    await sleep(80);
  }
  const brief = last && last.libraries ? last.libraries.map((l) => l.name + ':' + l.albumIds.length).join(' | ') : String(last);
  throw new Error('waitStore timeout: ' + label + ' (last=' + brief + ')');
}
const libById = (st, id) => st.libraries.find((l) => l.id === id);
async function showDock() {
  const r = await rect('.lib-dock-pill');
  await mouseMove(r.x + r.w / 2, r.y + r.h / 2);
  await waitFor("!document.getElementById('libDock').hidden && document.getElementById('libDock').classList.contains('is-visible')", 2500, 'dock visible near pointer');
}

async function waitBoot() {
  await waitFor("document.readyState === 'complete' && !!window.Echos && !!window.EchosLibraries && document.querySelector('.app') && document.querySelector('.app').dataset.boot === 'ready'", 25000, 'app boot ready');
  await waitFor("document.getElementById('libDock') && !document.getElementById('libDock').hidden", 8000, 'dock visible');
  await sleep(250);
}
async function revealTopBar() {
  const w = await js('window.innerWidth');
  let hit = false;
  for (let i = 0; i < 16 && !hit; i++) {
    await mouseMove(Math.round(w / 2), 8);
    await sleep(220);
    const r = await rect('#searchBtn');
    if (r && r.w > 5 && r.h > 5 && r.y >= 0 && r.y < 120) {
      hit = await js(`(() => { const r = document.querySelector('#searchBtn').getBoundingClientRect(); const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!(e && e.closest && e.closest('#searchBtn')); })()`);
    }
    if (i === 9 && !hit) {
      // Test-only fallback (same trick as tools/community-ui-test.mjs): reveal the
      // peek top bar directly when the pointer-driven peek did not engage.
      console.log('WARN top-bar peek did not engage via hover; applying test-only is-peek-top fallback');
      await js("document.querySelector('.app').classList.add('is-peek-top')");
    }
  }
  if (!hit) { console.log('WARN top bar still not hit-testable'); await sleep(300); }
}

let snapshot = '[]';
let exited = false;
try {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitFor("document.readyState === 'complete' && !!window.EchosLibraries", 20000, 'preview page loaded');

  /* ---- clean start: snapshot this origin's storage, then drop only our store */
  snapshot = await js("JSON.stringify(Object.entries(localStorage))");
  await js("localStorage.removeItem('echos.libraries.v1'); location.reload(); true");
  await waitBoot();

  /* ================================================================ fresh dock */
  let st = await getStore();
  const allCount = await js('window.Echos.allAlbums().length');
  check('fresh: default library seeded with the full catalog', st && st.libraries.length === 1 && st.libraries[0].id === 'lib_default' && st.libraries[0].name === '我的唱片架' && st.libraries[0].albumIds.length === allCount && st.activeId === 'lib_default', st && (st.libraries.length + ' libs, ' + st.libraries[0].albumIds.length + '/' + allCount + ' albums'));
  const dockName0 = await js("document.querySelector('[data-lib-name]').textContent");
  const dockCount0 = await js("document.querySelector('[data-lib-count]').textContent");
  check('fresh: dock shows name + 1/1 counter', dockName0 === '我的唱片架' && dockCount0 === '唱片库 · 1 / 1', dockName0 + ' / ' + dockCount0);
  check('fresh: prev/next disabled with a single library', await js("document.querySelector('.lib-dock-prev').disabled && document.querySelector('.lib-dock-next').disabled"));
  check('fresh: filtered shelf catalog equals default library', (await js('window.Echos.catalog.length')) === st.libraries[0].albumIds.length, 'catalog=' + (await js('window.Echos.catalog.length')));
  check('fresh: isResultInLibrary sees the default library', (await js("typeof isResultInLibrary === 'function' && isResultInLibrary({ id: window.Echos.allAlbums()[0].id })")) === true);

  /* -------------------------------------------------------------- hover halo */
  let pill = await rect('.lib-dock-pill');
  await mouseMove(pill.x + pill.w / 2, pill.y + pill.h / 2);
  await waitFor("document.getElementById('libDock').classList.contains('is-near')", 1500, 'halo near');
  await sleep(120);
  const halo = await js("parseFloat(document.getElementById('libDock').style.getPropertyValue('--lib-halo')) || 0");
  const haloEl = await js("getComputedStyle(document.querySelector('.lib-dock-halo')).opacity");
  check('halo: hovering the pill engages the halo', halo > 0.2, '--lib-halo=' + halo.toFixed(2) + ', halo opacity=' + haloEl);
  await shot('01-dock-halo.png');
  await mouseMove(50, 50);
  await waitFor("!document.getElementById('libDock').classList.contains('is-near')", 2000, 'halo reset');

  /* ------------------------------------------------------------ gear bubble */
  const curRect = await rect('.lib-dock-current');
  await mouseMove(curRect.x + curRect.w / 2, curRect.y + curRect.h / 2);
  await sleep(400);
  check('bubble: hovering the name does not open the bubble', (await js("document.querySelector('[data-lib-bubble]').hidden")) === true);
  const gearRect = await rect('.lib-dock-gear');
  await mouseMove(gearRect.x + gearRect.w / 2, gearRect.y + gearRect.h / 2);
  await waitFor("(() => { const b = document.querySelector('[data-lib-bubble]'); return !b.hidden && b.classList.contains('is-visible'); })()", 2500, 'bubble open');
  check('bubble: one item for one library, marked active', (await js("document.querySelectorAll('.lib-bubble-item').length")) === 1 && (await js("document.querySelector('.lib-bubble-item.is-active').getAttribute('data-lib-switch')")) === 'lib_default');
  await shot('02-bubble.png');
  await mouseMove(50, 50);
  await waitFor("document.querySelector('[data-lib-bubble]').hidden === true", 2500, 'bubble close');

  /* --------------------------------------------------------------- open manager */
  await clickSel('.lib-dock-gear');
  await waitFor("!document.getElementById('libManager').hidden", 3000, 'manager open');
  await waitFor("document.getElementById('libDock').hidden === true", 2000, 'dock hidden while manager open');
  check('manager: opens from the gear and hides the dock', (await js("document.querySelector('#libManagerTitle').textContent")).indexOf('唱片库管理') !== -1);
  check('manager: one side card for the default library', (await js("document.querySelectorAll('.lib-side-card').length")) === 1);

  /* ------------------------------------------------------------- create library */
  await clickSel('[data-lib-mgr-action="add"]');
  await waitFor("!!document.querySelector('[data-lib-mgr-action=\"choose-create\"]')", 2000, 'chooser');
  await clickSel('[data-lib-mgr-action="choose-create"]');
  await waitFor("!!document.querySelector('[data-lib-create-name]')", 2000, 'create form');
  await fill('[data-lib-create-name]', '深夜车窗');
  await shot('03-manager-create.png');
  await clickSel('[data-lib-mgr-action="create-confirm"]');
  st = await waitStore((s) => s.libraries.length === 2, 4000, '2 libraries');
  const libB = st.libraries.find((l) => l.name === '深夜车窗');
  check('manager: create adds a named library and activates it', !!libB && st.activeId === libB.id, libB ? libB.id : 'missing');
  check('manager: editor switches to the new library', (await js("document.querySelector('[data-lib-name-input]').value")) === '深夜车窗' && (await js("document.querySelector('[data-lib-edit-title]').textContent")).indexOf('深夜车窗') !== -1);

  /* ------------------------------------------------------- add / remove albums in manager */
  // Manager search must use the same online source/limit as the topbar search.
  await fill('[data-lib-album-query]', '陶喆');
  await waitFor("document.querySelectorAll('[data-lib-album-results] .lib-result[data-netease-id]').length >= 18", 9000, 'manager online search results');
  const mgrNames = await js("Array.from(document.querySelectorAll('[data-lib-album-results] .lib-result .lib-result-name')).map(function (e) { return e.textContent; })");
  check('manager search: returns the same 18 NetEase albums as the topbar search', mgrNames.length === 18 && mgrNames.indexOf('黑色柳丁') !== -1 && mgrNames.indexOf('太美丽') !== -1 && mgrNames.indexOf('Soul Power Live 陶喆现场原音专辑') !== -1, mgrNames.length + ' results');
  await fill('[data-lib-album-query]', '');
  await sleep(350);
  await fill('[data-lib-album-query]', 'SWAG');
  await waitFor("!!document.querySelector('[data-lib-album-results]:not([hidden]) .lib-result[data-netease-id=\"284075851\"]')", 8000, 'album search results');
  await clickSel('[data-lib-album-results] .lib-result[data-netease-id="284075851"]');
  st = await waitStore((s) => libById(s, libB.id).albumIds.indexOf('284075851') !== -1, 8000, 'SWAG II added');
  check('manager: album search adds an album to the edited library', (await js("document.querySelectorAll('[data-lib-album-row]').length")) === 1 && (await js("window.Echos.catalog.length")) === 1);
  await shot('04-manager-edit-added.png');
  await clickSel('[data-lib-album-list] [data-lib-mgr-action="album-remove"]');
  st = await waitStore((s) => libById(s, libB.id).albumIds.length === 0, 4000, 'album removed');
  check('manager: removing the only album empties the shelf catalog', (await js("document.querySelectorAll('[data-lib-album-row]').length")) === 0 && (await js("window.Echos.catalog.length")) === 0);
  await fill('[data-lib-album-query]', 'SWAG');
  await waitFor("!!document.querySelector('[data-lib-album-results]:not([hidden]) .lib-result[data-netease-id=\"284075851\"]')", 8000, 'album search results again');
  await clickSel('[data-lib-album-results] .lib-result[data-netease-id="284075851"]');
  st = await waitStore((s) => libById(s, libB.id).albumIds.indexOf('284075851') !== -1, 8000, 'SWAG II re-added');
  check('manager: re-adding after removal works', (await js("document.querySelectorAll('[data-lib-album-row]').length")) === 1);

  /* ------------------------------------------------------------------ rename */
  await fill('[data-lib-name-input]', '深夜车窗 A');
  await clickSel('[data-lib-mgr-action="save"]');
  st = await waitStore((s) => libById(s, libB.id).name === '深夜车窗 A', 4000, 'renamed');
  check('manager: rename persists', (await js("document.querySelector('[data-lib-name-input]').value")) === '深夜车窗 A', 'store=' + libById(st, libB.id).name);

  /* ------------------------------------------------------------------- share */
  await clickSel('[data-lib-mgr-action="share"]');
  await waitFor("(() => { const s = document.querySelector('[data-lib-share]'); return s && !s.hidden; })()", 3000, 'share overlay');
  await waitFor("(() => { const c = document.querySelector('[data-lib-share-code]'); return c && c.value.indexOf('ECHOSLIB1.') === 0; })()", 10000, 'share code');
  const code = await js("document.querySelector('[data-lib-share-code]').value");
  check('share: generates an ECHOSLIB1 code', !!code && code.indexOf('ECHOSLIB1.') === 0 && code.length > 30, code.length + ' chars');
  await shot('05-share.png');
  await clickSel('[data-lib-mgr-action="share-close"]');
  await waitFor("document.querySelector('[data-lib-share]').hidden === true", 2000, 'share closed');

  /* ------------------------------------------------------------------ import */
  await clickSel('[data-lib-mgr-action="add"]');
  await waitFor("!!document.querySelector('[data-lib-mgr-action=\"choose-import\"]')", 2000, 'chooser again');
  await clickSel('[data-lib-mgr-action="choose-import"]');
  await waitFor("!!document.querySelector('[data-lib-import-input]')", 2000, 'import form');
  await fill('[data-lib-import-input]', code);
  await shot('06-manager-import.png');
  await clickSel('[data-lib-mgr-action="import-confirm"]');
  st = await waitStore((s) => s.libraries.length === 3, 15000, 'imported library');
  const libC = st.libraries.find((l) => l.id !== 'lib_default' && l.id !== libB.id);
  check('import: creates a distinct library from the share code', !!libC && libC.name.indexOf('深夜车窗 A') === 0 && libC.name !== '深夜车窗 A', libC && libC.name);
  check('import: imports the album and activates the new library', !!libC && libC.albumIds.length === 1 && libC.albumIds[0] === '284075851' && st.activeId === libC.id);
  check('import: editor switches to the imported library', (await js("document.querySelector('[data-lib-name-input]').value")) === (libC && libC.name));
  await shot('06b-manager-imported.png');

  /* ---------------------------------------------- close manager, check dock */
  await pressKey('Escape', 'Escape', 27);
  await waitFor("document.getElementById('libManager').hidden === true", 3000, 'manager closed');
  await waitFor("!document.getElementById('libDock').hidden && document.getElementById('libDock').classList.contains('is-visible')", 3000, 'dock back');
  await sleep(150);
  check('dock: reflects the imported active library (1 / 3)', (await js("document.querySelector('[data-lib-name]').textContent")) === libC.name && (await js("document.querySelector('[data-lib-count]').textContent")) === '唱片库 · 1 / 3', (await js("document.querySelector('[data-lib-count]').textContent")));

  /* ============================================== search add flow with picker */
  const seedS2 = await js("(() => { const a = window.Echos.allAlbums().filter(function (x) { return String(x.neteaseId || x.id) === '15196'; })[0]; return a ? { id: a.id, nid: a.neteaseId || a.id, name: a.name } : null; })()");
  check('setup: seed "I\'m OK" is in the catalog', !!seedS2, seedS2 && JSON.stringify(seedS2));
  await revealTopBar();
  await clickSel('#searchBtn');
  await waitFor("document.getElementById('searchLayer').classList.contains('is-open') || !document.getElementById('searchLayer').hidden", 3000, 'search open');
  await waitFor("document.getElementById('libDock').hidden === true", 2500, 'dock hidden while search open');
  let foundResult = false;
  for (const q of ['陶喆', "I'm OK", '陶喆 I\'m OK']) {
    await fill('#searchInput', q);
    await clickSel('#searchSubmit');
    try {
      await waitFor("!!document.querySelector('.result-add[data-add-id=\"15196\"]:not([disabled])')", 9000, 'search result add 15196');
      foundResult = true;
      break;
    } catch (err) { console.log('WARN search query did not surface 15196: ' + q + ' — ' + err.message.slice(0, 120)); }
  }
  check('search: NetEase result for the seed album is listed with an enabled Add button', foundResult && (await js("document.querySelectorAll('.result-card').length")) > 0, 'cards=' + (await js("document.querySelectorAll('.result-card').length")));
  await shot('07-search-results.png');
  await js("(() => { window.__addedCalls = []; const c = window.EchosCommunity; if (c && typeof c.recordAlbumAdded === 'function') { const orig = c.recordAlbumAdded; c.recordAlbumAdded = function (a) { window.__addedCalls.push({ id: a && a.id, neteaseId: a && a.neteaseId, name: a && a.name, artist: a && a.artist }); return orig.apply(this, arguments); }; } return true; })()");
  await clickSel('.result-add[data-add-id="15196"]');
  await waitFor("document.getElementById('libPicker') && !document.getElementById('libPicker').hidden", 4000, 'picker open');
  await sleep(200);
  const pickInfo = await js("(() => { const pick = document.getElementById('libPicker'); const all = Array.from(pick.querySelectorAll('[data-lib-pick-id]')); return { total: all.length, enabled: all.filter(function (i) { return !i.disabled; }).length, checked: all.filter(function (i) { return i.checked && !i.disabled; }).map(function (i) { return i.getAttribute('data-lib-pick-id'); }), disabled: all.filter(function (i) { return i.disabled; }).map(function (i) { return i.getAttribute('data-lib-pick-id'); }), sub: (pick.querySelector('[data-lib-pick-sub]') || {}).textContent || '' }; })()");
  check('picker: lists all libraries, disables the one already containing the album, pre-checks the current library', pickInfo.total === 3 && pickInfo.disabled.length === 1 && pickInfo.disabled[0] === 'lib_default' && pickInfo.enabled === 2 && pickInfo.checked.length === 1 && pickInfo.checked[0] === libC.id, JSON.stringify(pickInfo));
  check('picker: header names the album', pickInfo.sub.indexOf("I'm OK") !== -1, pickInfo.sub);
  await shot('08-picker.png');
  // error path: untick every candidate and confirm
  await clickSel(`[data-lib-pick-id="${libC.id}"]`);
  await clickSel('[data-lib-pick-action="confirm"]');
  await waitFor("(() => { const e = document.querySelector('[data-lib-pick-error]'); return e && !e.hidden && e.textContent.length > 0; })()", 2000, 'picker error');
  const pickErr = await js("document.querySelector('[data-lib-pick-error]').textContent");
  check('picker: confirming with no selection shows an inline error and keeps the picker open', pickErr.indexOf('请至少选择') !== -1 && (await js("!document.getElementById('libPicker').hidden")) === true, pickErr);
  // real pick: only library B
  await clickSel(`[data-lib-pick-id="${libB.id}"]`);
  await clickSel('[data-lib-pick-action="confirm"]');
  await waitFor("document.getElementById('libPicker').hidden === true", 3000, 'picker closed');
  st = await waitStore((s) => libById(s, libB.id).albumIds.indexOf('15196') !== -1 && libById(s, libC.id).albumIds.indexOf('15196') === -1, 5000, 'album added to chosen library only');
  const calls = await js('window.__addedCalls || []');
  check('picker: chosen target only (B) receives the album, active C does not', libById(st, libB.id).albumIds.length === 2 && libById(st, libC.id).albumIds.length === 1, 'B=' + libById(st, libB.id).albumIds.join(',') + ' C=' + libById(st, libC.id).albumIds.join(','));
  check('stats: EchosCommunity.recordAlbumAdded called once with the album', Array.isArray(calls) && calls.length === 1 && String(calls[0].neteaseId) === '15196' && calls[0].name === "I'm OK", JSON.stringify(calls));
  await waitFor("(() => { const s = document.getElementById('searchLayer'); return s.hidden || !s.classList.contains('is-open'); })()", 4000, 'search closed after add');
  await waitFor("!document.getElementById('libDock').hidden", 3000, 'dock back after add');
  // The dock only becomes visible when the pointer approaches it (by design).
  const dockR = await rect('.lib-dock-pill');
  await mouseMove(dockR.x + dockR.w / 2, dockR.y + dockR.h / 2);
  await waitFor("document.getElementById('libDock').classList.contains('is-visible')", 2500, 'dock visible near pointer');
  check('search add: active library C was not modified (catalog still 1)', (await js('window.Echos.catalog.length')) === 1 && (await js("window.Echos.catalog[0].id")) === '284075851');
  await shot('09-dock-after-search-add.png');

  /* ----------------------------------------- isResultInLibrary via core.js hook */
  check('core hook: isResultInLibrary sees any library while isInActiveLibrary follows the ACTIVE library', (await js("isResultInLibrary({ id: '15196' })")) === true && (await js("window.EchosLibraries.isInActiveLibrary({ id: '15196' })")) === false && (await js("isResultInLibrary({ id: '284075851' })")) === true && (await js("window.EchosLibraries.isInActiveLibrary({ id: '284075851' })")) === true, 'active=' + (await js("document.querySelector('[data-lib-name]').textContent")));

  /* ------------------------------------------------- bubble switch to library B */
  const gear2 = await rect('.lib-dock-gear');
  await mouseMove(gear2.x + gear2.w / 2, gear2.y + gear2.h / 2);
  await waitFor("(() => { const b = document.querySelector('[data-lib-bubble]'); return !b.hidden && b.classList.contains('is-visible'); })()", 2500, 'bubble open 2');
  check('bubble: shows all three libraries with the active one marked', (await js("document.querySelectorAll('.lib-bubble-item').length")) === 3 && (await js("document.querySelector('.lib-bubble-item.is-active').getAttribute('data-lib-switch')")) === libC.id);
  await clickSel(`.lib-bubble-item[data-lib-switch="${libB.id}"]`);
  st = await waitStore((s) => s.activeId === libB.id, 3000, 'switched to B');
  await waitFor("document.querySelector('[data-lib-name]').textContent === '深夜车窗 A'", 2500, 'dock name B');
  await waitFor("window.Echos.catalog.length === 2", 2500, 'shelf filtered to B');
  const catIds = await js("window.Echos.catalog.map(function (a) { return a.id; }).sort()");
  check('switch: B becomes active, filtered catalog = B (2 albums) and dock updates', JSON.stringify(catIds) === JSON.stringify(['15196', '284075851']), JSON.stringify(catIds));
  check('switch: isResultInLibrary now sees the new active library', (await js("isResultInLibrary({ id: '15196' })")) === true && (await js("isResultInLibrary({ id: '284075851' })")) === true);
  await shot('10-dock-after-switch.png');
  await mouseMove(60, 60);
  await waitFor("document.querySelector('[data-lib-bubble]').hidden === true", 2500, 'bubble close 2');

  /* -------------------------------------------------------- next / prev cycling */
  await clickSel('.lib-dock-next');
  st = await waitStore((s) => s.activeId === 'lib_default', 3000, 'next -> default');
  check('dock next: cycles to the next library and shows its full shelf', (await js("document.querySelector('[data-lib-name]').textContent")) === '我的唱片架' && (await js('window.Echos.catalog.length')) === (await js('window.Echos.allAlbums().length')), (await js("document.querySelector('[data-lib-count]').textContent")));

  /* ------------------------------------------------------------ wall filtering */
  await revealTopBar();
  await clickSel('.seg-btn[data-view="wall"]');
  await waitFor("(document.querySelector('.app').dataset.view === 'wall') || (document.querySelector('.app').dataset.scene === 'wall')", 4000, 'wall scene');
  await showDock();
  const wallCount = await js("document.querySelectorAll('#wall > *').length");
  check('wall: dock stays visible in wall scene and wall renders the filtered shelf', wallCount > 0, 'wall children=' + wallCount);
  await shot('11-wall.png');
  await revealTopBar();
  await clickSel('.seg-btn[data-view="shelf"]');
  await waitFor("document.querySelector('.app').dataset.view === 'shelf' || document.querySelector('.app').dataset.scene === 'shelf'", 4000, 'shelf scene');

  /* -------------------------------------------------- manager: cancel + delete C */
  await showDock();
  await clickSel('.lib-dock-gear');
  await waitFor("!document.getElementById('libManager').hidden", 3000, 'manager open 2');
  await clickSel(`.lib-side-card[data-lib-id="${libC.id}"]`);
  await waitFor("document.querySelector('[data-lib-name-input]').value === " + JSON.stringify(libC.name), 2500, 'C selected in manager');
  await clickSel('[data-lib-mgr-action="delete"]');
  await waitFor("!!document.querySelector('[data-lib-mgr-action=\"delete-cancel\"]')", 2000, 'delete confirm state');
  await shot('12-manager-delete-confirm.png');
  await clickSel('[data-lib-mgr-action="delete-cancel"]');
  await waitFor("!document.querySelector('[data-lib-mgr-action=\"delete-cancel\"]')", 2000, 'delete cancelled');
  check('manager: cancelling delete keeps all three libraries', (await getStore()).libraries.length === 3);
  await clickSel('[data-lib-mgr-action="delete"]');
  await waitFor("!!document.querySelector('[data-lib-mgr-action=\"delete-cancel\"]')", 2000, 'delete confirm state 2');
  await clickSel('[data-lib-mgr-action="delete"]');
  st = await waitStore((s) => s.libraries.length === 2, 4000, 'C deleted');
  check('manager: confirmed delete removes only the selected library', !libById(st, libC.id) && !!libById(st, libB.id) && !!libById(st, 'lib_default') && !!libById(st, st.activeId), 'active=' + st.activeId);
  await shot('13-manager-after-delete.png');
  await pressKey('Escape', 'Escape', 27);
  await waitFor("document.getElementById('libManager').hidden === true", 3000, 'manager closed after delete');
  await showDock();
  await sleep(120);
  const finalSt = await getStore();
  const finalActive = libById(finalSt, finalSt.activeId);
  check('dock: after delete the counter and name match the remaining active library', (await js("document.querySelector('[data-lib-count]').textContent")) === ('唱片库 · ' + (finalSt.libraries.indexOf(finalActive) + 1) + ' / 2') && (await js("document.querySelector('[data-lib-name]').textContent")) === finalActive.name, (await js("document.querySelector('[data-lib-count]').textContent")) + ' / ' + finalActive.name);
  await shot('14-final-dock.png');

  /* ----------------------------------------------------------- error surface */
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
