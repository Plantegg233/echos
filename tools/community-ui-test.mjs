#!/usr/bin/env node
/* End-to-end UI test for the Echos community panel (community.js / community.css).
 *
 * Uses a real browser over CDP (the visible agent browser on 127.0.0.1:50496) and the
 * mock server in tools/community-ui-mock.mjs (default http://127.0.0.1:4199).
 * community.css + community.js are included by index.html (wired by the lead). This test
 * verifies that include order — community.css after styles.css / extras.css /
 * protection.css, community.js (defer) after core.js — and only injects the assets itself
 * if the page was served without them (e.g. an older index.html). It never edits index.html.
 * The test drives the suite through a mock that mirrors the real backend contract:
 * GET/POST /api/community/stats, GET /api/community/admin, GET/POST/PATCH /api/changelog.
 *
 * Run: node echos/tools/community-ui-test.mjs
 * Screenshots + report: echos/.shots/community-ui/
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CDP = process.env.CDP_HTTP || 'http://127.0.0.1:50496';
const BASE = process.env.COMMUNITY_MOCK || 'http://127.0.0.1:4199';
const SHOTS = path.join(ROOT, '.shots', 'community-ui');
fs.mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, cond, detail) {
  const ok = !!cond;
  results.push({ name, ok, detail: detail === undefined ? '' : String(detail) });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined && detail !== '' ? '  [' + detail + ']' : ''));
}
async function mockState() { return (await fetch(BASE + '/__mock/state')).json(); }
async function mockConfig(patch) {
  const r = await fetch(BASE + '/__mock/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
  return r.json();
}
let spawnedMock = null;
async function ensureMock() {
  try { const r = await fetch(BASE + '/api/health', { signal: AbortSignal.timeout(1500) }); if (r.ok) return; } catch {}
  spawnedMock = spawn(process.execPath, [path.join(ROOT, 'tools', 'community-ui-mock.mjs'), new URL(BASE).port || '4199'], { stdio: 'ignore' });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/health', { signal: AbortSignal.timeout(1000) }); if (r.ok) return; } catch {}
    await sleep(150);
  }
  throw new Error('mock server did not start at ' + BASE + ' (start tools/community-ui-mock.mjs first)');
}

await ensureMock();
await fetch(BASE + '/__mock/reset', { method: 'POST' });
await mockConfig({ admin: false, failStats: false, failLog: false, failAdmin: false });

/* ------------------------------------------------------------------ CDP glue */
const tab = await (await fetch(`${CDP}/json/new?${encodeURIComponent(BASE + '/')}`, { method: 'PUT' })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', () => rej(new Error('CDP socket failed')), { once: true }); });
let msgId = 0;
const pending = new Map();
const pageErrors = [];
const consoleErrors = [];
const netLog = [];
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
  if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails;
    pageErrors.push((d.exception && d.exception.description) || d.text || 'unknown exception');
  } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    consoleErrors.push(msg.params.args.map((a) => a.value != null ? a.value : (a.description || '')).join(' '));
  } else if (msg.method === 'Network.requestWillBeSent' && /\/api\/(changelog|community)/.test(msg.params.request.url)) {
    netLog.push(Date.now() + ' REQ ' + msg.params.request.method + ' ' + msg.params.request.url.replace(BASE, ''));
  } else if (msg.method === 'Network.responseReceived' && /\/api\/(changelog|community)/.test(msg.params.response.url)) {
    netLog.push(Date.now() + ' RES ' + msg.params.response.status + ' ' + msg.params.response.url.replace(BASE, ''));
  } else if (msg.method === 'Network.loadingFailed') {
    netLog.push(Date.now() + ' FAIL ' + msg.params.errorText + ' ' + msg.params.requestId);
  }
});
function send(method, params = {}) {
  return new Promise((resolve) => { const id = ++msgId; pending.set(id, (m) => resolve(m.result || m)); ws.send(JSON.stringify({ id, method, params })); });
}
async function js(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: false });
  if (r.exceptionDetails) throw new Error('evaluate failed: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
  return r.result ? r.result.value : undefined;
}
async function waitFor(expression, timeout = 5000, label = expression) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try { last = await js(expression); if (last) return last; } catch (e) { last = String(e && e.message); }
    await sleep(60);
  }
  throw new Error('waitFor timeout: ' + label + ' (last=' + JSON.stringify(last) + ')');
}
async function mouseMove(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', pointerType: 'mouse' });
}
async function clickAt(x, y) {
  await mouseMove(x, y);
  await sleep(40);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' });
  await sleep(30);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse' });
}
async function rect(selector) {
  return js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; })()`);
}
async function clickSel(selector) {
  const r = await rect(selector);
  if (!r) throw new Error('clickSel: missing ' + selector);
  await clickAt(r.x + r.w / 2, r.y + r.h / 2);
}
async function pressKey(key, code, vk, modifiers = 0) {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  if (r && r.data) fs.writeFileSync(path.join(SHOTS, name), Buffer.from(r.data, 'base64'));
  return name;
}
async function longPressBrand() {
  const w = await js('window.innerWidth');
  let b = null, x = 0, y = 0;
  // The app's top bar peeks in when the pointer is near the top edge (<=84px).
  // It can be briefly unavailable during the entrance animation, so retry a few times.
  for (let i = 0; i < 25; i++) {
    await mouseMove(Math.round(w / 2), 8);
    await sleep(220);
    b = await rect('#brandHome');
    if (b && b.w > 5 && b.h > 5 && b.y >= 0) {
      x = b.x + b.w / 2; y = b.y + b.h / 2;
      await mouseMove(x, y);
      await sleep(100);
      const hit = await js(`(() => { const e = document.elementFromPoint(${x}, ${y}); return !!(e && e.closest && e.closest('#brandHome')); })()`);
      if (hit) break;
    }
    if (i === 14) {
      // Test-only fallback: if the host app's pointer-driven top-bar peek is unavailable
      // in this browser session, reveal the top bar directly; the long-press itself is
      // still exercised for real below.
      console.log('WARN top-bar peek did not engage via hover; applying test-only is-peek-top fallback');
      await js(`document.querySelector('.app').classList.add('is-peek-top')`);
    }
    b = null;
  }
  if (!b) throw new Error('brand not reachable (topbar not peeking?): ' + await js(`JSON.stringify({app: document.querySelector('.app') ? document.querySelector('.app').className : null, brand: (() => { const r = document.getElementById('brandHome').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })(), hit: (() => { const e = document.elementFromPoint(${Math.round(w / 2)}, 8); return e ? (e.id || e.className || e.tagName) : null; })()})`));
  await sleep(80);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' });
  await sleep(3250);
  const openedDuringHold = await js(`!!(document.getElementById('communityLayer') && document.getElementById('communityLayer').classList.contains('is-open'))`);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse' });
  await sleep(250);
  return openedDuringHold;
}
async function setField(id, value) {
  return js(`(() => { const e = document.getElementById(${JSON.stringify(id)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return e.value; })()`);
}
async function closeEditorWait() {
  await waitFor(`!document.getElementById('communityEditorLayer').classList.contains('is-open') && !document.getElementById('communityEditor').getAttribute('inert') && document.getElementById('communityEditorLayer').hidden`, 5000, 'editor closed').catch(() => {});
  await waitFor(`document.getElementById('communityEditorLayer').hidden === true`, 4000, 'editor layer hidden');
}
async function settle(selector, label) {
  // Wait until the panel/editor entrance animation (transform/opacity) has finished so
  // click coordinates are measured on the final layout, like a user would see it.
  await waitFor(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); return cs.opacity === '1' && (cs.transform === 'none' || cs.transform === 'matrix(1, 0, 0, 1, 0, 0)') && r.width > 5 && r.height > 5; })()`, 2500, label || (selector + ' settled'));
  await sleep(80);
}
async function tabSettle() {
  // Tab switches ease the viewport height; content near the bottom can still be clipped
  // while it animates. Wait for the inline height lock to be released before clicking
  // inside the newly shown pane (mirrors a user waiting for the transition).
  await waitFor(`(() => { const v = document.getElementById('communityViewport'); return !!v && (v.style.height === '' || v.style.height === 'auto'); })()`, 3000, 'tab height animation settled');
  await sleep(120);
}
async function closePanelWait() {
  await waitFor(`document.getElementById('communityLayer').hidden === true`, 4000, 'panel layer hidden');
}

try {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Log.enable');
  await send('Network.enable');
  // The browser window may be occluded/minimized in a headless test session; without
  // focus emulation the tab reports visibilityState "hidden", rAF stops firing and CSS
  // :hover / the app's rAF-driven top-bar peek never update. Emulate focus so the page
  // is visible and focused exactly like a user's foreground tab.
  await send('Page.bringToFront');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await sleep(1800);
  await waitFor(`document.readyState === 'complete' && !!window.Echos && window.Echos.booted === true`, 8000, 'app booted');

  /* index.html carries the includes (lead integrates them). Never inject a second copy:
     a second script instance would build a second layer and split element ids.
     Read the include state from the page and verify the order; inject only if missing. */
  const includes = await js(`(() => {
    const links = [...document.querySelectorAll('link[rel="stylesheet"]')].map(l => l.getAttribute('href') || '');
    const scripts = [...document.querySelectorAll('script[src]')].map(s => s.getAttribute('src') || '');
    const cssAt = links.findIndex(h => /community\\.css/.test(h));
    const jsAt = scripts.findIndex(h => /community\\.js/.test(h));
    const extrasAt = links.findIndex(h => /extras\\.css/.test(h));
    const coreAt = scripts.findIndex(h => /core\\.js/.test(h));
    return {
      cssAt, jsAt, extrasAt, coreAt,
      cssCount: links.filter(h => /community\\.css/.test(h)).length,
      jsCount: scripts.filter(h => /community\\.js/.test(h)).length,
      cssAfterExtras: extrasAt >= 0 && cssAt > extrasAt,
      jsAfterCore: coreAt >= 0 && jsAt > coreAt
    };
  })()`);
  console.log('index includes:', JSON.stringify(includes));
  check('index.html includes community.css exactly once, after extras.css', includes.cssCount === 1 && includes.cssAfterExtras);
  check('index.html includes community.js exactly once, after core.js', includes.jsCount === 1 && includes.jsAfterCore);
  if (includes.cssCount === 0) {
    await send('Runtime.evaluate', { expression: `new Promise((resolve, reject) => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/community.css?test=' + Date.now(); l.onload = () => resolve(true); l.onerror = () => reject(new Error('community.css failed')); document.head.appendChild(l); })`, awaitPromise: true });
  }
  if (includes.jsCount === 0) {
    await send('Runtime.evaluate', { expression: `new Promise((resolve, reject) => { const s = document.createElement('script'); s.src = '/community.js?test=' + Date.now(); s.onload = () => resolve(true); s.onerror = () => reject(new Error('community.js failed')); document.body.appendChild(s); })`, awaitPromise: true });
  }
  await waitFor(`!!window.EchosCommunity && !!document.getElementById('communityLayer')`, 4000, 'community assets loaded');
  const layers = await js(`document.querySelectorAll('#communityLayer').length`);
  check('assets load (window.EchosCommunity + exactly one layer built by boot)', layers === 1);
  await js(`(() => { window.__brandClicks = 0; document.getElementById('brandHome').addEventListener('click', () => { window.__brandClicks++; }); })()`);

  /* 1. visit report on boot */
  await sleep(600);
  let st = await mockState();
  check('visit reported once on boot (visits 128 -> 129)', st.stats.visits === 129, 'visits=' + st.stats.visits);
  check('album count untouched by visit', st.stats.albums === 37, 'albums=' + st.stats.albums);

  /* 2. long press opens the panel on 数据统计 */
  const openedDuringHold = await longPressBrand();
  check('long-press 2s opens panel before mouseup', openedDuringHold === true);
  check('panel open after release (suppressed release click)', await js(`document.getElementById('communityLayer').classList.contains('is-open')`));
  await settle('#communityPanel', 'panel settled');
  await waitFor(`(document.querySelector('#communityStats [data-stat="visits"]') || {}).textContent === '129'`, 4000, 'stats visits rendered');
  const statsText = await js(`document.getElementById('communityStats').innerText.replace(/\\s+/g, ' ').trim()`);
  check('stats line 1 text (共访问次数：129)', statsText.includes('共访问次数： 129') || statsText.includes('共访问次数：129'), statsText.slice(0, 60));
  check('stats line 2 text (已有 37 张专辑…)', statsText.includes('已有 37 张专辑被添加到唱片架中！'), statsText.slice(60, 140));
  check('dialog semantics', await js(`(() => { const p = document.getElementById('communityPanel'); return p.getAttribute('role') === 'dialog' && p.getAttribute('aria-modal') === 'true' && p.getAttribute('aria-labelledby') === 'communityTitle'; })()`));
  check('brand click NOT fired by long-press release', (await js('window.__brandClicks')) === 0, 'clicks=' + (await js('window.__brandClicks')));
  check('tab semantics initial (stats active)', await js(`document.getElementById('communityTabStats').getAttribute('aria-selected') === 'true' && document.getElementById('communityTabStats').tabIndex === 0 && document.getElementById('communityTabLog').tabIndex === -1 && document.getElementById('communityPaneStats').hidden === false && document.getElementById('communityPaneLog').hidden === true`));
  await shot('01-stats-light.png');

  /* 3. tab switch with height easing */
  const heightBefore = await js(`document.getElementById('communityViewport').getBoundingClientRect().height`);
  await js(`(() => { window.__heightSamples = []; const v = document.getElementById('communityViewport'); const t0 = performance.now(); (function tick() { window.__heightSamples.push([Math.round(performance.now() - t0), +v.getBoundingClientRect().height.toFixed(1), v.style.height]); if (performance.now() - t0 < 1100) requestAnimationFrame(tick); })(); })()`);
  await clickSel('#communityTabLog');
  await sleep(1200);
  const samples = await js('window.__heightSamples');
  const heightAfter = await js(`document.getElementById('communityViewport').getBoundingClientRect().height`);
  const minH = Math.min(heightBefore, heightAfter), maxH = Math.max(heightBefore, heightAfter);
  const intermediate = (samples || []).filter((s) => s[1] > minH + 1 && s[1] < maxH - 1);
  check('log tab shows 3 seeded entries', (await js(`document.querySelectorAll('#communityLogList .community-log').length`)) === 3, 'entries=' + (await js(`document.querySelectorAll('#communityLogList .community-log').length`)));
  const logTitles = await js(`Array.from(document.querySelectorAll('#communityLogList .community-log-title')).map(e => e.textContent)`);
  check('changelog sorted newest first', logTitles[0] === '社区面板上线' && logTitles[1] === '唱片架支持拖拽排序' && logTitles[2] === '初次见面', logTitles.join(' | '));
  check('tab aria updated (log active)', await js(`document.getElementById('communityTabLog').getAttribute('aria-selected') === 'true' && document.getElementById('communityTabLog').tabIndex === 0 && document.getElementById('communityTabStats').tabIndex === -1 && document.getElementById('communityPaneLog').hidden === false && document.getElementById('communityPaneStats').hidden === true`));
  check('height easing produced intermediate heights', intermediate.length >= 2, 'samples=' + (samples || []).length + ' intermediate=' + intermediate.length + ' before=' + heightBefore + ' after=' + heightAfter);
  check('viewport height released after transition', await js(`document.getElementById('communityViewport').style.height === '' && !document.getElementById('communityViewport').classList.contains('is-height-lock')`), await js(`JSON.stringify({h: document.getElementById('communityViewport').style.height, cls: document.getElementById('communityViewport').className})`));
  await shot('02-log-light.png');

  /* 4. non-admin: no edit affordances even if a client id says otherwise */
  await js(`try { localStorage.setItem('echos.v2.netease.auth', JSON.stringify({ account: { id: 1, isAdmin: true }, token: 'forged' })); } catch (e) {}`);
  await js(`if (window.EchosCommunity) window.EchosCommunity.refreshChangelog();`);
  await sleep(300);
  check('non-admin: isAdmin false', (await js('window.EchosCommunity.isAdmin()')) === false);
  check('non-admin: add button hidden', await js(`document.getElementById('communityAddBtn').hidden === true && getComputedStyle(document.getElementById('communityAddBtn')).display === 'none'`));
  check('non-admin: no edit buttons', (await js(`document.querySelectorAll('#communityLogList .community-log-edit').length`)) === 0, 'edit=' + (await js(`document.querySelectorAll('#communityLogList .community-log-edit').length`)));
  await js(`try { localStorage.removeItem('echos.v2.netease.auth'); } catch (e) {}`);

  /* 5. focus trap + Escape close + focus restore */
  let trapOk = true, trapTrace = [];
  for (let i = 0; i < 7; i++) {
    await pressKey('Tab', 'Tab', 9);
    await sleep(70);
    const info = await js(`(() => { const a = document.activeElement; return { inPanel: !!document.getElementById('communityPanel').contains(a), tag: a && a.tagName, id: a && a.id, cls: a && a.className }; })()`);
    trapTrace.push(info.tag + '#' + info.id + '.' + info.cls);
    if (!info.inPanel) trapOk = false;
  }
  check('Tab cycles inside panel (never escapes)', trapOk, trapTrace.join(' > '));
  await pressKey('Tab', 'Tab', 9, 8);
  await sleep(70);
  check('Shift+Tab stays inside panel', await js(`document.getElementById('communityPanel').contains(document.activeElement)`), await js(`document.activeElement.id || document.activeElement.className`));
  await pressKey('Escape', 'Escape', 27);
  await closePanelWait();
  await sleep(120);
  check('Escape closes panel and restores focus to brand', (await js('document.activeElement && document.activeElement.id')) === 'brandHome', await js('document.activeElement && (document.activeElement.id || document.activeElement.tagName)'));
  await js(`window.__brandClicks = 0`);
  await mouseMove(640, 8); await sleep(400);
  await clickSel('#brandHome');
  await sleep(200);
  check('normal short click on brand still works', (await js('window.__brandClicks')) === 1, 'clicks=' + (await js('window.__brandClicks')));

  /* 6. admin controls are unlocked only by server-verified GET /api/community/admin */
  await mockConfig({ admin: true });
  await longPressBrand();
  await settle('#communityPanel', 'panel settled (admin)');
  // Each fresh open starts on the first tab (数据统计); switch to 更新日志 like a user would.
  await waitFor(`document.getElementById('communityPaneStats').hidden === false`, 3000, 'reopened on stats tab');
  await clickSel('#communityTabLog');
  await waitFor(`document.getElementById('communityPaneLog').hidden === false`, 3000, 'log pane visible');
  await waitFor(`document.getElementById('communityLogList').querySelectorAll('.community-log-edit').length === 3`, 4000, 'admin list unlocked');
  await sleep(300);
  check('admin: isAdmin true from server reply', (await js('window.EchosCommunity.isAdmin()')) === true);
  check('admin: add button present', await js(`document.getElementById('communityAddBtn').hidden === false`));
  check('admin: 3 edit buttons', (await js(`document.querySelectorAll('#communityLogList .community-log-edit').length`)) === 3);
  await mouseMove(4, 4); await sleep(250);
  const addOpacityBefore = await js(`getComputedStyle(document.getElementById('communityAddBtn')).opacity`);
  const entryBox = await rect('#communityLogList .community-log');
  const ex = entryBox.x + entryBox.w / 2, ey = entryBox.y + entryBox.h / 2;
  await mouseMove(ex, ey);
  await sleep(450);
  console.log('hover debug:', await js(`JSON.stringify((() => { const at = document.elementFromPoint(${ex}, ${ey}); const ch = document.querySelector('.community-changelog'); const r = document.querySelector('#communityLogList .community-log').getBoundingClientRect(); return { vis: document.visibilityState, focus: document.hasFocus(), at: at && (at.tagName + '#' + at.id + '.' + at.className), chain: [...document.querySelectorAll(':hover')].map(e => e.id || e.className || e.tagName), chHover: ch && ch.matches(':hover'), rect: { x: r.x, y: r.y, w: r.width, h: r.height }, pointer: { x: ${ex}, y: ${ey} }, scrollY: scrollY, bodyClass: document.body.className }; })())`));
  const addOpacityHover = await js(`getComputedStyle(document.getElementById('communityAddBtn')).opacity`);
  const editOpacityHover = await js(`getComputedStyle(document.querySelector('#communityLogList .community-log-edit')).opacity`);
  check('add button is hover-revealed (opacity 0 -> 1)', addOpacityBefore === '0' && addOpacityHover === '1', addOpacityBefore + ' -> ' + addOpacityHover);
  check('edit button is hover-revealed (opacity 1 on hovered entry)', editOpacityHover === '1', editOpacityHover);
  await shot('03-log-admin-light.png');

  /* 7. create an entry via the editor */
  await clickSel('#communityAddBtn');
  await waitFor(`document.getElementById('communityEditorLayer').classList.contains('is-open') && !document.getElementById('communityEditorLayer').hidden`, 3000, 'editor opened');
  await settle('#communityEditor', 'editor create settled');
  check('editor create mode title', (await js(`document.getElementById('communityEditorTitle').textContent`)) === '新增更新日志', await js(`document.getElementById('communityEditorTitle').textContent`));
  check('editor fields empty on create', await js(`['communityFieldVersion','communityFieldTitle','communityFieldBody','communityFieldNote'].every(id => document.getElementById(id).value === '')`));
  const dtVal = await js(`document.getElementById('communityFieldUpdatedAt').value`);
  check('editor defaults 更新时间 to now', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(dtVal), dtVal);
  check('main panel inert while editor open', await js(`document.getElementById('communityPanel').inert === true`));
  const beforeSave = Date.now();
  await shot('04-editor-create-light.png');
  await setField('communityFieldVersion', 'v1.3.0');
  await setField('communityFieldTitle', '社区面板 · 编辑能力');
  await setField('communityFieldBody', '第一行\n第二行 · 长文本换行测试');
  await setField('communityFieldNote', '管理员可以在这里发布更新。');
  await clickSel('#communitySave');
  await waitFor(`document.getElementById('communityEditorLayer').hidden === true`, 5000, 'editor closed after save');
  await waitFor(`document.querySelector('#communityLogList .community-log-title') && document.querySelector('#communityLogList .community-log-title').textContent === '社区面板 · 编辑能力'`, 4000, 'new entry rendered');
  st = await mockState();
  check('create: server has 4 entries, newest first', st.entries.length === 4 && st.entries[0].title === '社区面板 · 编辑能力' && st.entries[0].version === 'v1.3.0', 'n=' + st.entries.length + ' first=' + (st.entries[0] && st.entries[0].title));
  const created = st.entries[0];
  check('create: updatedAt defaults to now', Math.abs(Date.parse(created.updatedAt) - beforeSave) < 15000 && beforeSave - Date.parse(created.updatedAt) < 15000, created.updatedAt);
  check('create: note + body persisted', created.note === '管理员可以在这里发布更新。' && created.body === '第一行\n第二行 · 长文本换行测试', JSON.stringify({ note: created.note, body: created.body }));
  check('create: list DOM has 4 entries', (await js(`document.querySelectorAll('#communityLogList .community-log').length`)) === 4);
  check('create: version pill rendered', (await js(`document.querySelector('#communityLogList .community-log .community-log-version').textContent`)) === 'v1.3.0');
  check('create: body newline preserved in DOM', (await js(`document.querySelector('#communityLogList .community-log .community-log-body').textContent`)) === '第一行\n第二行 · 长文本换行测试');
  check('create: note rendered', (await js(`document.querySelector('#communityLogList .community-log .community-log-note-text').textContent`)) === '管理员可以在这里发布更新。');
  const statusText = await js(`document.getElementById('communityLogStatus').textContent`);
  check('create: "已保存" status shown', statusText === '已保存', statusText);
  await sleep(150);
  await shot('05-log-saved-light.png');

  /* 8. edit the new entry */
  await mouseMove(4, 4); await sleep(100);
  await mouseMove(entryBox.x + entryBox.w / 2, entryBox.y + entryBox.h / 2);
  await sleep(450);
  await clickSel('#communityLogList .community-log-edit');
  await waitFor(`document.getElementById('communityEditorLayer').classList.contains('is-open')`, 3000, 'editor reopened');
  await settle('#communityEditor', 'editor edit settled');
  check('editor edit mode title + prefilled fields', await js(`document.getElementById('communityEditorTitle').textContent === '编辑更新日志' && document.getElementById('communityFieldTitle').value === '社区面板 · 编辑能力' && document.getElementById('communityFieldVersion').value === 'v1.3.0' && document.getElementById('communityFieldNote').value === '管理员可以在这里发布更新。'`));
  await setField('communityFieldTitle', '社区面板 · 编辑能力（已修订）');
  await setField('communityFieldNote', '修订备注');
  await clickSel('#communitySave');
  await waitFor(`document.getElementById('communityEditorLayer').hidden === true`, 5000, 'editor closed after patch');
  await waitFor(`document.querySelector('#communityLogList .community-log-title').textContent === '社区面板 · 编辑能力（已修订）'`, 4000, 'patched title rendered');
  st = await mockState();
  check('edit: still 4 entries, same id, createdAt preserved', st.entries.length === 4 && st.entries[0].id === created.id && st.entries[0].createdAt === created.createdAt, 'id=' + st.entries[0].id);
  check('edit: title+note updated, version+body untouched', st.entries[0].title === '社区面板 · 编辑能力（已修订）' && st.entries[0].note === '修订备注' && st.entries[0].version === 'v1.3.0' && st.entries[0].body === '第一行\n第二行 · 长文本换行测试');
  check('edit: updatedAt moved forward', Date.parse(st.entries[0].updatedAt) >= Date.parse(created.updatedAt), created.updatedAt + ' -> ' + st.entries[0].updatedAt);
  check('edit: list DOM keeps 4 entries and first title updated', (await js(`document.querySelectorAll('#communityLogList .community-log').length`)) === 4 && (await js(`document.querySelector('#communityLogList .community-log-title').textContent`)) === '社区面板 · 编辑能力（已修订）');

  /* 9. Escape closes editor (not panel) and restores focus to the edit trigger */
  await mouseMove(4, 4); await sleep(100);
  await mouseMove(entryBox.x + entryBox.w / 2, entryBox.y + entryBox.h / 2);
  await sleep(450);
  await clickSel('#communityLogList .community-log-edit');
  await waitFor(`document.getElementById('communityEditorLayer').classList.contains('is-open')`, 3000, 'editor opened for escape test');
  await pressKey('Escape', 'Escape', 27);
  await sleep(500);
  check('Escape closes editor only', await js(`document.getElementById('communityEditorLayer').hidden === true && document.getElementById('communityLayer').classList.contains('is-open')`));
  const focusAfterEditor = await js(`document.activeElement && document.activeElement.className`);
  check('focus returns to edit trigger after editor closes', typeof focusAfterEditor === 'string' && focusAfterEditor.indexOf('community-log-edit') !== -1, focusAfterEditor);
  await pressKey('Escape', 'Escape', 27);
  await closePanelWait();
  await sleep(120);
  check('second Escape closes panel; focus restored to brand', (await js('document.activeElement && document.activeElement.id')) === 'brandHome', await js('document.activeElement && (document.activeElement.id || document.activeElement.tagName)'));

  /* 10. backdrop click closes */
  await js(`window.EchosCommunity.open('stats')`);
  await waitFor(`document.getElementById('communityLayer').classList.contains('is-open')`, 2000, 'open for backdrop test');
  await sleep(450);
  await clickAt(6, 6);
  await closePanelWait();
  check('backdrop click closes panel', true);

  /* 11. error states + retry */
  await mockConfig({ failStats: true, failLog: true, failAdmin: true });
  await js(`window.EchosCommunity.open('stats')`);
  await waitFor(`document.getElementById('communityStats').textContent.indexOf('统计暂不可用') !== -1`, 4000, 'stats error state');
  check('stats failure shows fallback + retry', await js(`!!document.querySelector('#communityStats .community-retry') && document.getElementById('communityStats').getAttribute('aria-busy') !== 'true'`));
  check('stats tab active after open(stats)', await js(`document.getElementById('communityTabStats').getAttribute('aria-selected') === 'true'`));
  await clickSel('#communityTabLog');
  await waitFor(`document.getElementById('communityLogList').textContent.indexOf('更新日志暂时无法读取') !== -1`, 4000, 'log error state');
  check('changelog failure shows fallback + retry', await js(`!!document.querySelector('#communityLogList .community-retry')`));
  await mockConfig({ failStats: false, failLog: false, failAdmin: false });
  await tabSettle();
  await clickSel('#communityLogList .community-retry');
  await waitFor(`document.querySelectorAll('#communityLogList .community-log').length === 4`, 4000, 'log retry recovered');
  check('changelog retry recovers', true);
  await clickSel('#communityTabStats');
  await waitFor(`!!document.querySelector('#communityStats .community-retry')`, 3000, 'stats still in error before retry');
  await tabSettle();
  await clickSel('#communityStats .community-retry');
  await waitFor(`(document.querySelector('#communityStats [data-stat="albums"]') || {}).textContent === '37'`, 4000, 'stats retry recovered');
  check('stats retry recovers (visits 129 / albums 37)', await js(`document.querySelector('#communityStats [data-stat="visits"]').textContent === '129'`));
  check('admin re-check after failures keeps controls hidden', (await js(`document.querySelectorAll('#communityLogList .community-log-edit').length`)) === 0);

  /* 12. recordAlbumAdded integration (called from libraries) */
  const r1 = await js(`window.EchosCommunity.recordAlbumAdded({ id: 9001, neteaseId: 9001, name: '测试专辑', artist: 'X' })`);
  await sleep(150);
  st = await mockState();
  check('recordAlbumAdded(object) counts +1', r1 === true && st.stats.albums === 38, 'albums=' + st.stats.albums);
  check('stats DOM refreshes while panel is open', (await js(`document.querySelector('#communityStats [data-stat="albums"]').textContent`)) === '38', await js(`document.querySelector('#communityStats [data-stat="albums"]').textContent`));
  const r2 = await js(`window.EchosCommunity.recordAlbumAdded({ id: 9001, neteaseId: 9001, name: '测试专辑' })`);
  await sleep(150);
  st = await mockState();
  check('recordAlbumAdded same album again does not double count', r2 === true && st.stats.albums === 38, 'albums=' + st.stats.albums);
  const r3 = await js(`Promise.all([ window.EchosCommunity.recordAlbumAdded({ neteaseId: '9002', name: '并发专辑' }), window.EchosCommunity.recordAlbumAdded({ neteaseId: '9002', name: '并发专辑' }) ])`);
  await sleep(150);
  st = await mockState();
  check('concurrent recordAlbumAdded de-dupes in-flight (+1 only)', Array.isArray(r3) && r3[0] === true && r3[1] === true && st.stats.albums === 39, 'albums=' + st.stats.albums);
  const r4 = await js(`window.EchosCommunity.recordAlbumAdded('仅名称专辑')`);
  await sleep(150);
  st = await mockState();
  check('recordAlbumAdded(name string) works', r4 === true && st.stats.albums === 40, 'albums=' + st.stats.albums);
  const r5 = await js(`Promise.all([ window.EchosCommunity.recordAlbumAdded('仅名称专辑'), window.EchosCommunity.recordAlbumAdded('仅名称专辑') ])`);
  await sleep(150);
  st = await mockState();
  check('same name-only album twice counts once', Array.isArray(r5) && r5.every((x) => x === true) && st.stats.albums === 40, 'albums=' + st.stats.albums);
  const r6 = await js(`window.EchosCommunity.recordAlbumAdded()`);
  await sleep(150);
  st = await mockState();
  check('recordAlbumAdded() without info does not count', r6 === true && st.stats.albums === 40, 'albums=' + st.stats.albums);
  check('stats DOM shows final albums=40', (await js(`document.querySelector('#communityStats [data-stat="albums"]').textContent`)) === '40');

  /* 13. reduced motion: tab switch is instant, no height lock left behind */
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await clickSel('#communityTabLog');
  await sleep(60);
  check('reduced motion: no inline height lock after tab switch', await js(`document.getElementById('communityViewport').style.height === '' && !document.getElementById('communityViewport').classList.contains('is-height-lock')`), await js(`JSON.stringify({h: document.getElementById('communityViewport').style.height, cls: document.getElementById('communityViewport').className})`));
  check('reduced motion: next pane not animated with is-entering', (await js(`document.getElementById('communityPaneLog').classList.contains('is-entering')`)) === false);
  await send('Emulation.setEmulatedMedia', { features: [] });
  await sleep(200);

  /* 14. dark theme screenshots */
  const paperDay = await js(`getComputedStyle(document.documentElement).getPropertyValue('--paper').trim()`);
  await clickSel('#communityTabStats');
  await sleep(700);
  await js(`document.documentElement.setAttribute('data-theme', 'night')`);
  await sleep(350);
  const paperNight = await js(`getComputedStyle(document.documentElement).getPropertyValue('--paper').trim()`);
  check('night theme changes paper token', paperDay !== '' && paperNight !== '' && paperDay !== paperNight, paperDay + ' -> ' + paperNight);
  await shot('06-stats-night.png');
  await clickSel('#communityTabLog');
  await sleep(800);
  await shot('07-log-night.png');
  await pressKey('Escape', 'Escape', 27);
  await closePanelWait();
  await sleep(150);
  await mockConfig({ admin: true });
  await js(`window.EchosCommunity.open('log')`);
  await sleep(600);
  await waitFor(`document.querySelectorAll('#communityLogList .community-log-edit').length === 4`, 4000, 'admin re-unlocked after check');
  await mouseMove(4, 4); await sleep(100);
  await mouseMove(entryBox.x + entryBox.w / 2, entryBox.y + entryBox.h / 2);
  await sleep(400);
  await clickSel('#communityAddBtn');
  await waitFor(`document.getElementById('communityEditorLayer').classList.contains('is-open')`, 3000, 'editor for night shot');
  await sleep(450);
  await shot('08-editor-night.png');
  await pressKey('Escape', 'Escape', 27);
  await sleep(450);
  await js(`document.documentElement.setAttribute('data-theme', 'day')`);
  await pressKey('Escape', 'Escape', 27);
  await closePanelWait();
  await sleep(150);

  /* 15. mobile layout */
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Page.bringToFront');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await sleep(500);
  await js(`window.EchosCommunity.open('stats')`);
  await waitFor(`document.getElementById('communityLayer').classList.contains('is-open')`, 2000, 'mobile open');
  await waitFor(`!!document.querySelector('#communityStats [data-stat="visits"]')`, 3000, 'mobile stats');
  await sleep(500);
  const mobileLayout = await js(`(() => { const p = document.getElementById('communityPanel').getBoundingClientRect(); return { innerW: innerWidth, innerH: innerHeight, left: p.left, right: p.right, top: p.top, bottom: p.bottom, panelScrollW: document.getElementById('communityPanel').scrollWidth, panelClientW: document.getElementById('communityPanel').clientWidth, docScrollW: document.documentElement.scrollWidth }; })()`);
  check('mobile: panel fits viewport vertically', mobileLayout.top >= 0 && mobileLayout.bottom <= mobileLayout.innerH + 1, JSON.stringify({ top: Math.round(mobileLayout.top), bottom: Math.round(mobileLayout.bottom), innerH: mobileLayout.innerH }));
  check('mobile: no horizontal overflow (panel + document)', mobileLayout.panelScrollW <= mobileLayout.panelClientW + 1 && mobileLayout.docScrollW <= mobileLayout.innerW + 1, JSON.stringify({ panelScrollW: mobileLayout.panelScrollW, panelClientW: mobileLayout.panelClientW, docScrollW: mobileLayout.docScrollW, innerW: mobileLayout.innerW }));
  await shot('09-mobile-stats-light.png');
  await clickSel('#communityTabLog');
  await sleep(900);
  const mobileLogLayout = await js(`(() => { const p = document.getElementById('communityPanel').getBoundingClientRect(); const l = document.getElementById('communityPaneLog'); return { top: p.top, bottom: p.bottom, innerH: innerHeight, left: p.left, right: p.right, innerW: innerWidth, paneScrollW: l.scrollWidth, paneClientW: l.clientWidth }; })()`);
  check('mobile: log pane no horizontal overflow', mobileLogLayout.paneScrollW <= mobileLogLayout.paneClientW + 1 && mobileLogLayout.left >= 0 && mobileLogLayout.right <= mobileLogLayout.innerW + 1, JSON.stringify(mobileLogLayout));
  await shot('10-mobile-log-light.png');
  await sleep(300);
  const addVisibleMobile = await js(`(() => { const b = document.getElementById('communityAddBtn'); return b.hidden === false && getComputedStyle(b).opacity === '1' && getComputedStyle(b).pointerEvents !== 'none'; })()`);
  check('mobile (hover:none): add button always visible for admin', addVisibleMobile === true);
  await clickSel('#communityAddBtn');
  await waitFor(`document.getElementById('communityEditorLayer').classList.contains('is-open')`, 3000, 'mobile editor');
  await settle('#communityEditor', 'mobile editor settled');
  await sleep(300);
  const mobileEditor = await js(`(() => { const e = document.getElementById('communityEditor').getBoundingClientRect(); const f = document.getElementById('communityEditorForm'); return { top: e.top, bottom: e.bottom, left: e.left, right: e.right, innerH: innerHeight, innerW: innerWidth, formScrollW: f.scrollWidth, formClientW: f.clientWidth }; })()`);
  check('mobile: editor fits viewport', mobileEditor.top >= 0 && mobileEditor.bottom <= mobileEditor.innerH + 1 && mobileEditor.left >= 0 && mobileEditor.right <= mobileEditor.innerW + 1, JSON.stringify({ top: Math.round(mobileEditor.top), bottom: Math.round(mobileEditor.bottom), innerH: mobileEditor.innerH }));
  await shot('11-mobile-editor-light.png');
  await pressKey('Escape', 'Escape', 27);
  await sleep(450);
  await pressKey('Escape', 'Escape', 27);
  await closePanelWait();
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Emulation.clearDeviceMetricsOverride');
  await send('Page.bringToFront');
  await sleep(400);

  /* 16. CSS / static checks */
  const cssInfo = await js(`(() => {
    const sheet = Array.from(document.styleSheets).find(s => (s.href || '').indexOf('community.css') !== -1);
    if (!sheet) return { found: false };
    let rules = [];
    try { rules = Array.from(sheet.cssRules || []); } catch (e) {}
    const text = rules.map(r => r.cssText).join('\\n');
    return {
      found: true,
      count: rules.length,
      hoverAdd: text.indexOf('.community-changelog:hover .community-add') !== -1,
      hoverEdit: text.indexOf('.community-log:hover .community-log-edit') !== -1,
      heightTransition: text.indexOf('transition: height') !== -1 || /transition:[^;]*height/.test(text),
      reducedMotion: text.indexOf('prefers-reduced-motion') !== -1,
      activeUnderline: text.indexOf('.community-tab.is-active::after') !== -1,
      focusVisibleRules: (text.match(/:focus-visible/g) || []).length,
      brandHold: text.indexOf('#brandHome.is-community-holding::after') !== -1,
      btnVisibleOnHoverNone: text.indexOf('(hover: none)') !== -1
    };
  })()`);
  check('community.css loaded with rules', cssInfo.found && cssInfo.count > 40, 'rules=' + cssInfo.count);
  check('CSS: hover-reveal add/edit rules + focus-visible fallbacks', cssInfo.hoverAdd && cssInfo.hoverEdit && cssInfo.focusVisibleRules >= 4, JSON.stringify({ hoverAdd: cssInfo.hoverAdd, hoverEdit: cssInfo.hoverEdit, focusVisible: cssInfo.focusVisibleRules }));
  check('CSS: height transition + reduced motion + active underline', cssInfo.heightTransition && cssInfo.reducedMotion && cssInfo.activeUnderline, JSON.stringify({ heightTransition: cssInfo.heightTransition, reducedMotion: cssInfo.reducedMotion, activeUnderline: cssInfo.activeUnderline }));
  check('CSS: brand hold affordance + (hover:none) fallback', cssInfo.brandHold && cssInfo.btnVisibleOnHoverNone);

  const jsText = fs.readFileSync(path.join(ROOT, 'community.js'), 'utf8');
  check('security: community.js never reads/parses netease auth storage', !/netease\.auth/.test(jsText) && !/echos\.v2\.netease/.test(jsText));
  check('security: admin unlock only via /community/admin reply (data.admin === true)', jsText.indexOf("API_ROOT + '/admin'") !== -1 && jsText.indexOf('data.admin === true') !== -1 && jsText.indexOf('state.isAdmin = !!(data && data.admin === true)') !== -1);
  check('security: no client-side account id comparison', !/\baccount\b/.test(jsText.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')));
  check('public API: recordAlbumAdded + open/close exposed', /recordAlbumAdded:\s*recordAlbumAdded/.test(jsText) && /open:\s*function/.test(jsText) && /close:\s*function/.test(jsText));

  const relevantErrors = pageErrors.filter((e) => /community/i.test(String(e)));
  check('no uncaught community exceptions in page', pageErrors.length === 0, pageErrors.slice(0, 4).join(' | '));
  if (consoleErrors.length) console.log('console.error (informational): ' + consoleErrors.slice(0, 6).join(' | '));
  if (relevantErrors.length) console.log('community errors: ' + relevantErrors.join(' | '));

  const failed = results.filter((r) => !r.ok);
  const summary = { total: results.length, passed: results.length - failed.length, failed: failed.length, failures: failed, screenshots: fs.readdirSync(SHOTS).filter((f) => f.endsWith('.png')), pageErrors, consoleErrors };
  fs.writeFileSync(path.join(SHOTS, 'report.json'), JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(SHOTS, 'report.txt'), results.map((r) => (r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.detail ? '  [' + r.detail + ']' : '')).join('\n') + '\n\n' + summary.passed + '/' + summary.total + ' passed\n');
  console.log('\n==== ' + summary.passed + '/' + summary.total + ' checks passed, ' + summary.failed + ' failed ====');
  console.log('screenshots: ' + SHOTS);

  try { await fetch(`${CDP}/json/close/${tab.id}`); } catch {}
  ws.close();
  if (spawnedMock) spawnedMock.kill();
  process.exit(failed.length ? 1 : 0);
} catch (err) {
  console.error('TEST CRASH: ' + (err && err.stack || err));
  console.error('pageErrors: ' + JSON.stringify(pageErrors.slice(-6)));
  console.error('consoleErrors: ' + JSON.stringify(consoleErrors.slice(-6)));
  console.error('netLog (last 14):\n' + netLog.slice(-14).join('\n'));
  fs.writeFileSync(path.join(SHOTS, 'report.json'), JSON.stringify({ crashed: String(err && err.stack || err), results, pageErrors, consoleErrors, netLog }, null, 2));
  try { await shot('99-crash.png'); } catch {}
  try { await fetch(`${CDP}/json/close/${tab.id}`); } catch {}
  ws.close();
  if (spawnedMock) spawnedMock.kill();
  process.exit(2);
}
