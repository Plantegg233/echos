#!/usr/bin/env node
/* End-to-end UI test for the v1.1.2 batch-3 数据管理 tab of the Echos community panel
 * (community.js / community.css + window.EchosInfo from core.js).
 *
 * Drives a real browser over CDP and the static+API mock in tools/community-ui-mock.mjs
 * (default port 4199). It never edits index.html. The 数据管理 tab is local-only:
 *   清除信息缓存 -> window.EchosInfo.refresh({ onProgress }) -> progress -> reload
 *   重置网页     -> in-place second confirm -> window.EchosInfo.resetSite() -> reload
 *
 * Run (bundled node):
 *   node echos/tools/community-data-ui-test.mjs
 * Env: COMMUNITY_MOCK (default http://127.0.0.1:4199), CDP_HTTP / COMMUNITY_CDP
 *      (default http://127.0.0.1:61655, the visible agent browser).
 * Screenshots: echos/.tmp-frames/community-data-*.png
 * Report:      echos/.tmp-frames/community-data-report.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = (process.env.COMMUNITY_MOCK || 'http://127.0.0.1:4199').replace(/\/$/, '');
const CDP = (process.env.CDP_HTTP || process.env.COMMUNITY_CDP || 'http://127.0.0.1:61655').replace(/\/$/, '');
const FRAMES = path.join(ROOT, '.tmp-frames');
const REPORT = path.join(FRAMES, 'community-data-report.json');
fs.mkdirSync(FRAMES, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, cond, detail) {
  const ok = !!cond;
  results.push({ name, ok, detail: detail === undefined ? '' : String(detail) });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined && detail !== '' ? '  [' + String(detail).replace(/\s+/g, ' ').slice(0, 200) + ']' : ''));
}
async function mockConfig(patch) {
  return (await fetch(BASE + '/__mock/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) })).json();
}
let spawnedMock = null;
async function ensureMock() {
  try { const r = await fetch(BASE + '/api/health', { signal: AbortSignal.timeout(1500) }); if (r.ok) return; } catch (e) {}
  spawnedMock = spawn(process.execPath, [path.join(ROOT, 'tools', 'community-ui-mock.mjs'), new URL(BASE).port || '4199'], { stdio: 'ignore' });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/health', { signal: AbortSignal.timeout(1000) }); if (r.ok) return; } catch (e) {}
    await sleep(150);
  }
  throw new Error('mock server did not start at ' + BASE);
}

await ensureMock();
await fetch(BASE + '/__mock/reset', { method: 'POST' });
await mockConfig({ admin: false, failStats: false, failLog: false, failAdmin: false });

/* ------------------------------------------------------------------ CDP glue */
const target = await (await fetch(`${CDP}/json/new?${encodeURIComponent(BASE + '/')}`, { method: 'PUT' })).json();
const tabId = target.id;
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', () => rej(new Error('CDP socket failed')), { once: true }); });
let msgSeq = 0;
const pending = new Map();
const pageErrors = [];
const consoleErrors = [];
ws.addEventListener('message', (ev) => {
  let msg; try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch (e) { return; }
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id); pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message || 'CDP error')); else p.resolve(msg.result || {});
    return;
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params && msg.params.exceptionDetails || {};
    pageErrors.push((d.exception && (d.exception.description || d.exception.value)) || d.text || 'exception');
  } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params && msg.params.type === 'error') {
    consoleErrors.push((msg.params.args || []).map((a) => a.value !== undefined ? String(a.value) : (a.description || a.type)).join(' '));
  }
});
function send(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++msgSeq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
}
async function js(expression) {
  const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) {
    const d = res.exceptionDetails;
    throw new Error((d.exception && (d.exception.description || d.exception.value)) || d.text || 'evaluate failed');
  }
  return res.result ? res.result.value : undefined;
}
async function waitFor(expression, timeout, label) {
  const start = Date.now(); let last;
  while (Date.now() - start < (timeout || 8000)) {
    try { const v = await js(expression); if (v) return v; last = v; } catch (e) { last = e.message; }
    await sleep(60);
  }
  throw new Error('waitFor timed out (' + (label || expression) + '): ' + String(last).slice(0, 200));
}
async function mouseMove(x, y) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); }
async function clickAt(x, y) {
  await mouseMove(x, y);
  await sleep(50);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' });
  await sleep(30);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse' });
}
async function rect(selector) {
  return js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; })()`);
}
async function clickSel(selector) {
  const r = await waitFor(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; const b = e.getBoundingClientRect(); const cs = getComputedStyle(e); return b.width > 1 && b.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none'; })()`, 6000, 'visible ' + selector);
  const p = await rect(selector);
  if (!p) throw new Error('clickSel: missing ' + selector);
  await clickAt(p.x + p.w / 2, p.y + p.h / 2);
}
async function pressKey(key, code, vk, modifiers) {
  const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: modifiers || 0 };
  const text = key.length === 1 ? key : undefined;
  await send('Input.dispatchKeyEvent', Object.assign({ type: text ? 'keyDown' : 'rawKeyDown', text, unmodifiedText: text }, base));
  await send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  if (r && r.data) fs.writeFileSync(path.join(FRAMES, name), Buffer.from(r.data, 'base64'));
  return name;
}
async function settle(selector, label) {
  await waitFor(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); return cs.opacity === '1' && (cs.transform === 'none' || cs.transform === 'matrix(1, 0, 0, 1, 0, 0)') && r.width > 5 && r.height > 5; })()`, 3000, label || (selector + ' settled'));
  await sleep(80);
}
async function tabSettle() {
  await waitFor(`(() => { const v = document.getElementById('communityViewport'); return !!v && (v.style.height === '' || v.style.height === 'auto'); })()`, 3500, 'tab height animation settled');
  await sleep(120);
}
async function closePanelWait() {
  await waitFor(`document.getElementById('communityLayer').hidden === true`, 5000, 'panel layer hidden');
}
const bootedExpr = "document.readyState === 'complete' && !!(window.Echos && window.Echos.booted === true) && !!window.EchosCommunity && !!document.getElementById('communityRefreshInfo')";
const reloadsExpr = "Number(sessionStorage.getItem('__dataTestReloads')) || 0";

let crashed = null;
try {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Log.enable');
  await send('Page.bringToFront');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  /* Count full document loads so reloads triggered by 数据管理 can be verified. */
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: "(function(){ try { var k='__dataTestReloads'; var n=Number(sessionStorage.getItem(k))||0; sessionStorage.setItem(k, String(n+1)); } catch(e){} })();"
  });
  await send('Page.reload', { ignoreCache: true });
  await sleep(600);
  await waitFor(bootedExpr, 15000, 'app booted');
  await sleep(300);
  check('page origin is the mock server', (await js('location.origin')) === new URL(BASE).origin, await js('location.origin'));
  check('initial load counted as reload #1', (await js(reloadsExpr)) === 1, await js(reloadsExpr));

  /* ------------------------------------------------------- 0. static checks */
  const jsRaw = fs.readFileSync(path.join(ROOT, 'community.js'), 'utf8');
  const cssRaw = fs.readFileSync(path.join(ROOT, 'community.css'), 'utf8');
  const jsCode = jsRaw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  check('static: TAB_KEYS includes data tab', /TAB_KEYS\s*=\s*\['stats',\s*'log',\s*'data'\]/.test(jsCode));
  check('static: uses window.EchosInfo', jsCode.includes('window.EchosInfo'));
  check('static: calls refresh({ onProgress })', /\.refresh\(\s*\{\s*onProgress\s*:/.test(jsCode));
  check('static: calls resetSite() and location.reload()', jsCode.includes('resetSite()') && jsCode.includes('location.reload()'));
  check('static: no music-cache wording in UI', !/音乐缓存|music/i.test(jsRaw) && !/音乐缓存|music/i.test(cssRaw));
  check('static: security - no netease auth/localStorage identity', !/netease\.auth|echos\.v2\.netease|sessionStorage\.getItem\([^)]*auth|localStorage\.getItem\([^)]*auth/i.test(jsCode));
  check('static: security - admin only from GET /community/admin', jsCode.includes("API_ROOT + '/admin'") && jsCode.includes('state.isAdmin = !!(data && data.admin === true)'));
  check('static: no "account" identifier in code', !/\baccount\b/i.test(jsCode));
  check('static: data CSS present', ['.community-pane--data', '.community-data-card', '.community-data-progress', '.community-spinner', '.community-reset-confirm', '.community-data-unavailable'].every((s) => cssRaw.includes(s)));
  check('static: reduced-motion covers data-card', /prefers-reduced-motion:\s*reduce[\s\S]*\.community-data-card/.test(cssRaw));
  check('static: mobile block covers data pane', /max-width:\s*640px[\s\S]*\.community-pane--data/.test(cssRaw));

  /* ------------------------------------------- 1. runtime includes + tokens */
  const infoEnv = await js(`(() => {
    const info = window.EchosInfo;
    return {
      hasInfo: !!(info && typeof info === 'object'),
      refresh: !!(info && typeof info.refresh === 'function'),
      resetSite: !!(info && typeof info.resetSite === 'function'),
      key: info && info.key,
      version: window.EchosCommunity && window.EchosCommunity.version,
      infoApi: !!(window.Echos && typeof window.Echos.recommendApi === 'function')
    };
  })()`);
  check('EchosInfo present with refresh/resetSite/key', infoEnv.hasInfo && infoEnv.refresh && infoEnv.resetSite && infoEnv.key === 'echos.v2.info', JSON.stringify(infoEnv));
  check('EchosCommunity version 1.1.3', infoEnv.version === '1.1.3', infoEnv.version);

  /* --------------------------------------------- 2. open panel on data tab */
  await js("window.EchosCommunity.open('data')");
  await waitFor("document.getElementById('communityLayer').classList.contains('is-open')", 4000, 'panel open');
  await settle('#communityPanel');
  await tabSettle();
  const openState = await js(`(() => {
    const q = (s) => document.querySelector(s);
    return {
      layerOpen: q('#communityLayer').classList.contains('is-open'),
      panelInert: q('#communityPanel').inert === true,
      tabCount: q('.community-tabs') ? q('.community-tabs').querySelectorAll('.community-tab').length : 0,
      dataSelected: q('#communityTabData').getAttribute('aria-selected'),
      dataTabIndex: q('#communityTabData').tabIndex,
      statsTabIndex: q('#communityTabStats').tabIndex,
      logTabIndex: q('#communityTabLog').tabIndex,
      dataPaneHidden: q('#communityPaneData').hidden,
      statsPaneHidden: q('#communityPaneStats').hidden,
      logPaneHidden: q('#communityPaneLog').hidden,
      dataRole: q('#communityTabData').getAttribute('role'),
      dataControls: q('#communityTabData').getAttribute('aria-controls'),
      paneRole: q('#communityPaneData').getAttribute('role'),
      paneLabelledBy: q('#communityPaneData').getAttribute('aria-labelledby'),
      active: document.activeElement && document.activeElement.id,
      tabLabels: [...q('.community-tabs').querySelectorAll('.community-tab')].map((t) => t.textContent.replace(/\\s+/g, ' ').trim()),
      isAdmin: window.EchosCommunity.isAdmin()
    };
  })()`);
  check('panel opens on 数据管理 tab', openState.layerOpen && openState.dataSelected === 'true' && openState.dataPaneHidden === false && openState.statsPaneHidden === true && openState.logPaneHidden === true, JSON.stringify(openState));
  check('three tabs with roving tabindex', openState.tabCount === 3 && openState.dataTabIndex === 0 && openState.statsTabIndex === -1 && openState.logTabIndex === -1 && openState.dataRole === 'tab', JSON.stringify({ count: openState.tabCount, tabs: openState.tabLabels }));
  check('data tab/pane aria wiring', openState.dataControls === 'communityPaneData' && openState.paneRole === 'tabpanel' && openState.paneLabelledBy === 'communityTabData');
  check('tab labels are 数据统计 / 更新日志 / 数据管理', openState.tabLabels.length === 3 && openState.tabLabels[0].replace(/^\d+\s*/, '') === '数据统计' && openState.tabLabels[1].replace(/^\d+\s*/, '') === '更新日志' && openState.tabLabels[2].replace(/^\d+\s*/, '') === '数据管理', openState.tabLabels.join(' | '));
  check('focus lands on the active tab when opened', openState.active === 'communityTabData', openState.active);
  check('data tab is NOT admin gated', openState.isAdmin === false && (await js("document.getElementById('communityRefreshInfo').disabled === false && document.getElementById('communityResetSite').disabled === false && document.getElementById('communityDataUnavailable').hidden === true")));

  /* ------------------------------- 3. data pane content (two local-only cards) */
  const dataUi = await js(`(() => {
    const q = (s) => document.querySelector(s);
    const cards = [...document.querySelectorAll('#communityData .community-data-card')];
    return {
      cardCount: cards.length,
      ids: cards.map((c) => c.id),
      titles: cards.map((c) => c.querySelector('.community-data-title').textContent),
      text: q('#communityData').textContent,
      refreshText: q('#communityDataRefresh').textContent.replace(/\\s+/g, ' ').trim(),
      resetText: q('#communityDataReset').textContent.replace(/\\s+/g, ' ').trim(),
      historyNote: q('#communityDataRefresh .community-data-note--history') ? q('#communityDataRefresh .community-data-note--history').textContent : '',
      unavailableHidden: q('#communityDataUnavailable').hidden,
      errorHidden: q('#communityDataError').hidden,
      confirmHidden: q('#communityResetConfirm').hidden,
      refreshDisabled: q('#communityRefreshInfo').disabled,
      resetDisabled: q('#communityResetSite').disabled,
      refreshLabel: q('#communityRefreshInfo').getAttribute('aria-label'),
      resetLabel: q('#communityResetSite').getAttribute('aria-label'),
      refreshStatusHidden: q('#communityRefreshStatus').hidden,
      resetStatusHidden: q('#communityResetStatus').hidden,
      ariaBusy: q('#communityData').getAttribute('aria-busy'),
      visibleButtons: [...document.querySelectorAll('#communityData button')].filter((b) => !b.hidden && !b.closest('[hidden]')).map((b) => b.id),
      tabbables: [...document.querySelectorAll('#communityPaneData button, #communityPaneData input, #communityPaneData textarea')].filter((b) => !b.closest('[hidden]') && !b.disabled && b.tabIndex >= 0).map((b) => b.id)
    };
  })()`);
  check('data pane has exactly the two cards (刷新 + 重置)', dataUi.cardCount === 2 && dataUi.ids.join(',') === 'communityDataRefresh,communityDataReset', dataUi.ids.join(','));
  check('card titles 清除信息缓存 / 重置网页', dataUi.titles.join('|') === '清除信息缓存|重置网页', dataUi.titles.join('|'));
  check('clear-info copy keeps only the refresh description (old local-only note removed)', /刷新专辑的配色描述与内页随机美术设计/.test(dataUi.text) && !/只重置本地的信息缓存/.test(dataUi.text) && !/不会影响登录状态与唱片库/.test(dataUi.text));
  check('clear-info history line includes 清除信息缓存 + 搜索历史记录 (only on the 清除信息缓存 card)', dataUi.historyNote === '同时清除信息缓存与搜索历史记录。' && /同时清除信息缓存与搜索历史记录。/.test(dataUi.refreshText) && !/搜索历史/.test(dataUi.resetText), JSON.stringify({ historyNote: dataUi.historyNote, resetHasHistory: /搜索历史/.test(dataUi.resetText) }));
  check('clear-info button accessible name mentions 搜索历史记录', /搜索历史记录/.test(dataUi.refreshLabel || ''), dataUi.refreshLabel);
  check('reset copy warns about local data loss', /清除此网站本地保存的全部数据/.test(dataUi.text) && /唱片库/.test(dataUi.text) && /登录状态/.test(dataUi.text));
  check('no music cache / 音乐缓存 / 12-hour wording', !/音乐缓存|music|12\s*小时|十二小时/i.test(dataUi.text), dataUi.text.replace(/\s+/g, ' ').slice(0, 160));
  check('idle: unavailable/error/confirm/status all hidden', dataUi.unavailableHidden && dataUi.errorHidden && dataUi.confirmHidden && dataUi.refreshStatusHidden && dataUi.resetStatusHidden, JSON.stringify(dataUi));
  check('idle: both action buttons enabled with aria-labels', !dataUi.refreshDisabled && !dataUi.resetDisabled && !!dataUi.refreshLabel && !!dataUi.resetLabel, JSON.stringify({ refresh: dataUi.refreshLabel, reset: dataUi.resetLabel }));
  check('data pane tab order: refresh button then reset button', dataUi.tabbables.join(',') === 'communityRefreshInfo,communityResetSite', dataUi.tabbables.join(','));

  /* ------------------------------------- 4. tab switching + height easing */
  await clickSel('#communityTabStats');
  await tabSettle();
  check('mouse click switches to 数据统计', (await js("document.getElementById('communityTabStats').getAttribute('aria-selected') === 'true' && document.getElementById('communityPaneStats').hidden === false && document.getElementById('communityPaneData').hidden === true")));
  await sleep(150);
  // Sample the height transition from inside the page: a bubble-phase click listener on
  // the log tab runs right after the app's own click handler (registration order), so it
  // records the inline height the moment the old height gets locked.
  const hBefore = await js("document.getElementById('communityViewport').getBoundingClientRect().height");
  await js(`(() => {
    window.__lock = null;
    window.__hTimeline = [];
    document.getElementById('communityTabLog').addEventListener('click', function () {
      var v = document.getElementById('communityViewport');
      window.__lock = v.style.height;
      window.__hTimeline.push(v.style.height);
    });
    return true;
  })()`);
  await clickSel('#communityTabLog');
  await sleep(60);
  const hMid = await js("document.getElementById('communityViewport').getBoundingClientRect().height");
  await sleep(650);
  const hAfter = await js("({ h: document.getElementById('communityViewport').getBoundingClientRect().height, inline: document.getElementById('communityViewport').style.height, lock: window.__lock })");
  const easedInBetween = Math.abs(hBefore - hAfter.h) > 1.5 && hMid > Math.min(hBefore, hAfter.h) + 0.3 && hMid < Math.max(hBefore, hAfter.h) - 0.3;
  check('switching tabs eases the viewport height (old height locked, mid-flight height between old and new, then released)',
    /^\d+(\.\d+)?px$/.test(hAfter.lock || '') && Math.abs(parseFloat(hAfter.lock) - hBefore) < 1.5 && easedInBetween && (hAfter.inline === '' || hAfter.inline === 'auto'),
    JSON.stringify({ before: hBefore, lock: hAfter.lock, mid: hMid, after: hAfter.h, inline: hAfter.inline }));
  check('viewport transition is a height ease', /height/.test(await js("getComputedStyle(document.getElementById('communityViewport')).transitionProperty")) && /0\.52s/.test(await js("getComputedStyle(document.getElementById('communityViewport')).transitionDuration")), await js("getComputedStyle(document.getElementById('communityViewport')).transitionProperty + ' / ' + getComputedStyle(document.getElementById('communityViewport')).transitionDuration"));
  await tabSettle();
  check('log tab selected after switch', (await js("document.getElementById('communityTabLog').getAttribute('aria-selected') === 'true' && document.getElementById('communityPaneLog').hidden === false")));
  await waitFor("document.querySelectorAll('#communityLogList .community-log').length === 3", 5000, 'seeded log entries rendered');
  check('log tab shows seeded entries after switching (fetch still works)', (await js("document.querySelectorAll('#communityLogList .community-log').length === 3")));

  /* ------------------------------- 5. roving keyboard navigation (3 tabs) */
  await js("document.getElementById('communityTabLog').focus()");
  await pressKey('ArrowRight', 'ArrowRight', 39);
  await tabSettle();
  const kb1 = await js("({ sel: document.getElementById('communityTabData').getAttribute('aria-selected'), focus: document.activeElement && document.activeElement.id, pane: document.getElementById('communityPaneData').hidden })");
  check('ArrowRight: 更新日志 -> 数据管理, focus follows', kb1.sel === 'true' && kb1.focus === 'communityTabData' && kb1.pane === false, JSON.stringify(kb1));
  await pressKey('Home', 'Home', 36);
  await tabSettle();
  const kb2 = await js("({ sel: document.getElementById('communityTabStats').getAttribute('aria-selected'), focus: document.activeElement && document.activeElement.id })");
  check('Home jumps to 数据统计 with focus', kb2.sel === 'true' && kb2.focus === 'communityTabStats', JSON.stringify(kb2));
  await pressKey('End', 'End', 35);
  await tabSettle();
  const kb3 = await js("({ sel: document.getElementById('communityTabData').getAttribute('aria-selected'), focus: document.activeElement && document.activeElement.id })");
  check('End jumps to 数据管理 with focus', kb3.sel === 'true' && kb3.focus === 'communityTabData', JSON.stringify(kb3));
  await pressKey('ArrowLeft', 'ArrowLeft', 37);
  await tabSettle();
  const kb4 = await js("({ sel: document.getElementById('communityTabLog').getAttribute('aria-selected'), focus: document.activeElement && document.activeElement.id })");
  check('ArrowLeft: 数据管理 -> 更新日志, focus follows', kb4.sel === 'true' && kb4.focus === 'communityTabLog', JSON.stringify(kb4));
  await pressKey('ArrowRight', 'ArrowRight', 39);
  await tabSettle();
  check('back on 数据管理 for the local-data tests', (await js("document.getElementById('communityTabData').getAttribute('aria-selected') === 'true' && document.getElementById('communityPaneData').hidden === false")));
  await shot('community-data-01-tab.png');

  /* ------------------------- 6. fake EchosInfo: progress UI + error path */
  await js(`(() => {
    window.__realInfo = window.EchosInfo;
    window.__fakeRefreshCalls = 0;
    window.__fakeRefreshOpts = null;
    window.__fakeResolve = null;
    window.__fakeReject = null;
    window.__fakeResetCount = 0;
    window.EchosInfo = {
      key: 'echos.v2.info',
      refresh: function (opts) {
        window.__fakeRefreshCalls += 1;
        window.__fakeRefreshOpts = opts || {};
        return new Promise(function (resolve, reject) { window.__fakeResolve = resolve; window.__fakeReject = reject; });
      },
      resetSite: function () { window.__fakeResetCount += 1; }
    };
    return true;
  })()`);
  await clickSel('#communityRefreshInfo');
  await waitFor("window.__fakeRefreshCalls === 1 && document.getElementById('communityRefreshStatus').hidden === false", 3000, 'fake refresh started');
  const progStart = await js(`(() => {
    const q = (s) => document.querySelector(s);
    const btn = q('#communityRefreshInfo');
    const status = q('#communityRefreshStatus');
    return {
      label: q('#communityRefreshStatus .community-data-progress-label').textContent,
      statusHidden: status.hidden,
      role: status.getAttribute('role'),
      live: status.getAttribute('aria-live'),
      tabIndex: status.tabIndex,
      spinnerVisible: !!status.querySelector('.community-spinner') && getComputedStyle(status.querySelector('.community-spinner')).display !== 'none',
      refreshDisabled: btn.disabled,
      resetDisabled: q('#communityResetSite').disabled,
      ariaBusy: q('#communityData').getAttribute('aria-busy'),
      busyClass: q('#communityData').classList.contains('is-busy'),
      focus: document.activeElement && document.activeElement.id,
      options: { onProgress: typeof (window.__fakeRefreshOpts || {}).onProgress, keys: Object.keys(window.__fakeRefreshOpts || {}) }
    };
  })()`);
  check('refresh: button calls refresh({ onProgress })', progStart.options.onProgress === 'function' && progStart.options.keys.join(',') === 'onProgress', JSON.stringify(progStart.options));
  check('refresh: started state shows 正在刷新… + spinner, role=status, focus on status', progStart.statusHidden === false && progStart.label === '正在刷新…' && progStart.spinnerVisible && progStart.role === 'status' && progStart.live === 'polite' && progStart.focus === 'communityRefreshStatus', JSON.stringify(progStart));
  check('refresh: both action buttons disabled + aria-busy while running', progStart.refreshDisabled === true && progStart.resetDisabled === true && progStart.ariaBusy === 'true' && progStart.busyClass === true);

  await js("window.__fakeRefreshOpts.onProgress({ done: 1, total: 6, current: '测试专辑 A', failed: 0 })");
  await sleep(80);
  const prog1 = await js("({ label: document.querySelector('#communityRefreshStatus .community-data-progress-label').textContent, detail: document.querySelector('#communityRefreshStatus .community-data-progress-detail').textContent, detailHidden: document.querySelector('#communityRefreshStatus .community-data-progress-detail').hidden })");
  check('progress: label shows 正在刷新 1/6…', prog1.label === '正在刷新 1/6…', prog1.label);
  check('progress: detail shows current album', prog1.detail === '当前：测试专辑 A' && prog1.detailHidden === false, prog1.detail);

  await js("window.__fakeRefreshOpts.onProgress({ done: 6, total: 6, current: '测试专辑 F', failed: 2 })");
  await sleep(80);
  const prog2 = await js("({ label: document.querySelector('#communityRefreshStatus .community-data-progress-label').textContent, detail: document.querySelector('#communityRefreshStatus .community-data-progress-detail').textContent })");
  check('progress: 6/6 + current + failed count in detail', prog2.label === '正在刷新 6/6…' && prog2.detail.includes('当前：测试专辑 F') && prog2.detail.includes('2 张未能更新配色'), prog2.label + ' | ' + prog2.detail);
  await shot('community-data-02-progress.png');

  /* malformed progress payloads must not break the UI */
  await js("window.__fakeRefreshOpts.onProgress({ done: 'oops', total: -3, current: null, failed: 'x' })");
  await sleep(60);
  const progBad = await js("({ label: document.querySelector('#communityRefreshStatus .community-data-progress-label').textContent, detailHidden: document.querySelector('#communityRefreshStatus .community-data-progress-detail').hidden })");
  check('progress: malformed payload clamped safely (no NaN text)', !/NaN|undefined/.test(progBad.label) && progBad.label.indexOf('正在刷新') === 0, progBad.label);

  await js("window.__fakeReject(new Error('专辑数据尚未加载，请稍后再试。'))");
  await waitFor("document.getElementById('communityDataError').hidden === false && document.getElementById('communityRefreshStatus').hidden === true", 3000, 'fake refresh error state');
  const errState = await js(`(() => {
    const q = (s) => document.querySelector(s);
    return {
      text: q('#communityDataError').textContent,
      role: q('#communityDataError').getAttribute('role'),
      statusHidden: q('#communityRefreshStatus').hidden,
      refreshDisabled: q('#communityRefreshInfo').disabled,
      resetDisabled: q('#communityResetSite').disabled,
      ariaBusy: q('#communityData').getAttribute('aria-busy'),
      focus: document.activeElement && document.activeElement.id
    };
  })()`);
  check('refresh error: message surfaced in role=alert', errState.text === '专辑数据尚未加载，请稍后再试。' && errState.role === 'alert', JSON.stringify(errState));
  check('refresh error: controls re-enabled, aria-busy cleared, focus returns to refresh button', errState.statusHidden === true && errState.refreshDisabled === false && errState.resetDisabled === false && errState.ariaBusy === null && errState.focus === 'communityRefreshInfo', JSON.stringify(errState));
  await shot('community-data-03-error.png');
  await js("(window.EchosInfo = window.__realInfo, window.__realInfo = null, true)");

  /* --------------------------- 7. real EchosInfo.refresh -> progress -> reload */
  await js(`(() => {
    localStorage.setItem('echos.test.sentinel', 'keep');
    localStorage.setItem('echos.test.other', 'x');
    localStorage.setItem('test.keep', 'keep-untouched');
    sessionStorage.setItem('test.session.keep', 'skeep');
    localStorage.setItem('echos.v2.searchHistory', JSON.stringify(['周杰伦', 'The Wall', '晴天']));
    localStorage.setItem('echos.v2.searchPresetsHidden', '1');
    window.__paletteCalls = 0;
    window.EchosPalette.extractFromUrl = function (url, timeoutMs, salt) {
      window.__paletteCalls += 1;
      // Stagger the three parallel extractions so each 进度 step is visible long enough to sample.
      var delay = 180 + (window.__paletteCalls - 1) * 240;
      return new Promise(function (resolve) {
        setTimeout(function () {
          resolve({ name: '测试色谱', nameEn: 'Test Palette', bg: '#221E1A', text: '#F0E8DB', accent: '#E39B67', alt: '#6F5E47', swatch: ['#221E1A', '#E39B67', '#6F5E47', '#F0E8DB'], focal: '50% 50%', source: 'cover' });
        }, delay);
      });
    };
    try { sessionStorage.removeItem('__dataLabelLog'); } catch (e) {}
    window.__dataLabelTimer = setInterval(function () {
      try {
        var r = document.getElementById('communityRefreshStatus');
        var s = document.getElementById('communityResetStatus');
        var text = '';
        if (r && !r.hidden) text = 'R:' + r.textContent.replace(/\\s+/g, ' ').trim();
        else if (s && !s.hidden) text = 'S:' + s.textContent.replace(/\\s+/g, ' ').trim();
        if (text) {
          var log = [];
          try { log = JSON.parse(sessionStorage.getItem('__dataLabelLog') || '[]'); } catch (e) {}
          if (log[log.length - 1] !== text) { log.push(text); sessionStorage.setItem('__dataLabelLog', JSON.stringify(log.slice(-40))); }
        }
      } catch (e) {}
    }, 25);
    return true;
  })()`);
  check('real EchosInfo restored for the real refresh', (await js("!!(window.EchosInfo && typeof window.EchosInfo.refresh === 'function' && typeof window.EchosInfo.resetSite === 'function' && window.EchosInfo.key === 'echos.v2.info')")));
  await clickSel('#communityRefreshInfo');
  let reloaded = false;
  for (let i = 0; i < 500; i++) {
    try {
      const v = await js("({ r: Number(sessionStorage.getItem('__dataTestReloads')) || 0, b: document.readyState === 'complete' && !!(window.Echos && window.Echos.booted === true) && !!window.EchosCommunity })");
      if (v && v.r >= 2 && v.b) { reloaded = true; break; }
    } catch (e) {}
    await sleep(50);
  }
  check('real refresh: page reloads once after refresh resolves', reloaded, 'reloads=' + (await js(reloadsExpr).catch(() => '?')));
  await waitFor(bootedExpr, 15000, 'app booted after refresh reload');
  await sleep(350);
  const post = await js(`(() => {
    const raw = localStorage.getItem('echos.v2.info');
    let info = null; try { info = JSON.parse(raw || 'null'); } catch (e) {}
    const albums = (info && info.albums) || {};
    const ids = Object.keys(albums);
    const first = ids.length ? albums[ids[0]] : null;
    let labels = []; try { labels = JSON.parse(sessionStorage.getItem('__dataLabelLog') || '[]'); } catch (e) {}
    return {
      hasInfo: !!raw, version: info && info.version, albumCount: ids.length,
      first: first ? { artSeed: first.artSeed, paletteSalt: first.paletteSalt, palette: first.palette || null, keys: Object.keys(first) } : null,
      sentinel: localStorage.getItem('echos.test.sentinel'), other: localStorage.getItem('echos.test.other'),
      keep: localStorage.getItem('test.keep'), sessionKeep: sessionStorage.getItem('test.session.keep'),
      reloads: Number(sessionStorage.getItem('__dataTestReloads')) || 0,
      labels: labels, visitor: localStorage.getItem('echos.v2.community.visitor'),
      searchHistory: localStorage.getItem('echos.v2.searchHistory'),
      searchPresetsHidden: localStorage.getItem('echos.v2.searchPresetsHidden'),
      panelOpen: !!document.querySelector('#communityLayer.is-open'),
      errorText: document.getElementById('communityDataError') ? document.getElementById('communityDataError').textContent : null
    };
  })()`);
  check('real refresh: echos.v2.info written with version 1 and 3 albums', post.hasInfo && post.version === 1 && post.albumCount === 3, JSON.stringify({ hasInfo: post.hasInfo, version: post.version, albumCount: post.albumCount }));
  check('real refresh: entry has fresh artSeed/paletteSalt + stub palette', !!post.first && typeof post.first.artSeed === 'number' && typeof post.first.paletteSalt === 'number' && post.first.palette && post.first.palette.bg === '#221E1A' && post.first.palette.source === 'cover', JSON.stringify(post.first && { artSeed: post.first.artSeed, paletteSalt: post.first.paletteSalt, bg: post.first.palette && post.first.palette.bg, source: post.first.palette && post.first.palette.source, keys: post.first.keys }));
  check('real refresh: local sentinels survive (info cache only)', post.sentinel === 'keep' && post.other === 'x' && post.keep === 'keep-untouched', JSON.stringify({ sentinel: post.sentinel, other: post.other, keep: post.keep }));
  check('real refresh (batch 7): 清除信息缓存 also removes echos.v2.searchHistory + echos.v2.searchPresetsHidden', post.searchHistory === null && post.searchPresetsHidden === null, JSON.stringify({ history: post.searchHistory, hidden: post.searchPresetsHidden }));
  check('real refresh: exactly one extra reload (2 total)', post.reloads === 2, post.reloads);
  check('real refresh: staged progress labels captured (0/3 → 1/3 → 2/3 → 正在刷新页面…)',
    post.labels.some((l) => /^R:正在刷新 0\/3…/.test(l)) && post.labels.some((l) => /^R:正在刷新 1\/3…/.test(l)) && post.labels.some((l) => /^R:正在刷新 2\/3…/.test(l)) && post.labels.some((l) => /^R:正在刷新页面…/.test(l)),
    JSON.stringify(post.labels));
  check('real refresh: panel closed after reload, no error text', post.panelOpen === false && !post.errorText, JSON.stringify({ open: post.panelOpen, err: post.errorText }));
  check('real refresh: community visitor key rebuilt at boot', !!post.visitor, 'visitor=' + post.visitor);

  /* ------------------------- 8. reset site: inline confirm + cancel + reset */
  await js("window.EchosCommunity.open('data')");
  await waitFor("document.getElementById('communityLayer').classList.contains('is-open')", 4000, 'panel re-opened');
  await settle('#communityPanel');
  await tabSettle();
  const baselineLocal = await js("Object.keys(localStorage).filter((k) => k.indexOf('echos.') === 0)");
  await js(`(() => {
    localStorage.setItem('echos.test.sentinel2', 'bye');
    localStorage.setItem('echos.test.other2', 'y');
    localStorage.setItem('test.keep', 'keep-untouched');
    sessionStorage.setItem('echos.test.session', 's');
    sessionStorage.setItem('test.session.keep', 'skeep');
    return true;
  })()`);
  check('reset: real EchosInfo in place before reset', (await js("typeof window.EchosInfo.resetSite === 'function' && window.EchosInfo.key === 'echos.v2.info'")));
  await clickSel('#communityResetSite');
  await waitFor("document.getElementById('communityResetConfirm').hidden === false && document.getElementById('communityResetSite').hidden === true", 3000, 'inline reset confirm shown');
  const confirm = await js(`(() => {
    const q = (s) => document.querySelector(s);
    return {
      text: q('#communityResetConfirm').textContent.replace(/\\s+/g, ' ').trim(),
      focus: document.activeElement && document.activeElement.id,
      activeText: document.activeElement ? document.activeElement.textContent.trim() : '',
      refreshDisabled: q('#communityRefreshInfo').disabled,
      resetStatusHidden: q('#communityResetStatus').hidden,
      ariaBusy: q('#communityData').getAttribute('aria-busy')
    };
  })()`);
  check('reset: in-place confirm appears (no native confirm) with loss warning', /无法恢复/.test(confirm.text) && /确认重置/.test(confirm.text) && /取消/.test(confirm.text), confirm.text);
  check('reset: confirm focuses 取消 and disables the refresh action', confirm.focus === 'communityResetCancel' && confirm.refreshDisabled === true, JSON.stringify(confirm));
  await shot('community-data-04-confirm.png');
  await clickSel('#communityResetCancel');
  await waitFor("document.getElementById('communityResetConfirm').hidden === true && document.getElementById('communityResetSite').hidden === false", 3000, 'reset confirm cancelled');
  const cancelled = await js("({ focus: document.activeElement && document.activeElement.id, sentinel2: localStorage.getItem('echos.test.sentinel2'), session: sessionStorage.getItem('echos.test.session'), info: !!localStorage.getItem('echos.v2.info'), reloads: Number(sessionStorage.getItem('__dataTestReloads')) || 0 })");
  check('reset cancel: focus back to 重置网页, nothing cleared, no reload', cancelled.focus === 'communityResetSite' && cancelled.sentinel2 === 'bye' && cancelled.session === 's' && cancelled.info === true && cancelled.reloads === 2, JSON.stringify(cancelled));

  await clickSel('#communityResetSite');
  await waitFor("document.getElementById('communityResetConfirm').hidden === false", 3000, 'inline reset confirm shown again');
  await clickSel('#communityResetOk');
  await sleep(40);
  const during = await js(`(() => {
    const q = (s) => document.querySelector(s);
    const rs = q('#communityResetStatus');
    return {
      label: rs && !rs.hidden ? rs.textContent.replace(/\\s+/g, ' ').trim() : '',
      statusVisible: !!rs && !rs.hidden,
      sentinel2: localStorage.getItem('echos.test.sentinel2'),
      other2: localStorage.getItem('echos.test.other2'),
      info: localStorage.getItem('echos.v2.info'),
      echosLocal: Object.keys(localStorage).filter((k) => k.indexOf('echos.') === 0),
      echosSession: Object.keys(sessionStorage).filter((k) => k.indexOf('echos.') === 0),
      keep: localStorage.getItem('test.keep'),
      sessionKeep: sessionStorage.getItem('test.session.keep'),
      focus: document.activeElement && document.activeElement.id
    };
  })()`);
  check('reset: confirm calls resetSite() immediately, echos.* keys gone before reload', during.sentinel2 === null && during.other2 === null && during.info === null && during.echosLocal.length === 0 && during.echosSession.length === 0, JSON.stringify(during));
  check('reset: unrelated keys untouched during reset', during.keep === 'keep-untouched' && during.sessionKeep === 'skeep', JSON.stringify({ keep: during.keep, sessionKeep: during.sessionKeep }));
  check('reset: status line 正在重置并刷新页面… visible (role=status) and focused', during.statusVisible === true && /正在重置并刷新页面…/.test(during.label) && during.focus === 'communityResetStatus', during.label + ' | focus=' + during.focus);
  let resetReloaded = false;
  for (let i = 0; i < 400; i++) {
    try {
      const v = await js("({ r: Number(sessionStorage.getItem('__dataTestReloads')) || 0, b: document.readyState === 'complete' && !!(window.Echos && window.Echos.booted === true) && !!window.EchosCommunity })");
      if (v && v.r >= 3 && v.b) { resetReloaded = true; break; }
    } catch (e) {}
    await sleep(50);
  }
  check('reset: page reloads once after resetSite()', resetReloaded, 'reloads=' + (await js(reloadsExpr).catch(() => '?')));
  await waitFor(bootedExpr, 15000, 'app booted after reset reload');
  await sleep(350);
  const postReset = await js(`(() => ({
    reloads: Number(sessionStorage.getItem('__dataTestReloads')) || 0,
    info: localStorage.getItem('echos.v2.info'),
    sentinel: localStorage.getItem('echos.test.sentinel'),
    sentinel2: localStorage.getItem('echos.test.sentinel2'),
    other2: localStorage.getItem('echos.test.other2'),
    sessionEchos: sessionStorage.getItem('echos.test.session'),
    keep: localStorage.getItem('test.keep'),
    sessionKeep: sessionStorage.getItem('test.session.keep'),
    echosLocal: Object.keys(localStorage).filter((k) => k.indexOf('echos.') === 0),
    echosSession: Object.keys(sessionStorage).filter((k) => k.indexOf('echos.') === 0),
    visitor: localStorage.getItem('echos.v2.community.visitor'),
    booted: !!(window.Echos && window.Echos.booted === true),
    panelOpen: !!document.getElementById('communityLayer') && document.getElementById('communityLayer').classList.contains('is-open')
  }))()`);
  check('reset: after reload site boots fresh — info cache + sentinels gone', postReset.reloads === 3 && postReset.info === null && postReset.sentinel === null && postReset.sentinel2 === null && postReset.other2 === null && postReset.sessionEchos === null, JSON.stringify(postReset));
  check('reset: unrelated keys still untouched after reload', postReset.keep === 'keep-untouched' && postReset.sessionKeep === 'skeep', JSON.stringify({ keep: postReset.keep, sessionKeep: postReset.sessionKeep }));
  check('reset: echos.* keys present after reload are only app-recreated ones', postReset.echosLocal.every((k) => baselineLocal.includes(k)) && postReset.echosLocal.includes('echos.v2.community.visitor'), 'after=' + postReset.echosLocal.join(',') + ' | baseline=' + baselineLocal.join(','));
  check('reset: panel closed after reload and app booted', postReset.booted === true && postReset.panelOpen === false);

  /* ------------------------------------- 9. unavailable fallback (no EchosInfo) */
  await js("window.EchosCommunity.open('data')");
  await waitFor("document.getElementById('communityLayer').classList.contains('is-open')", 4000, 'panel open for unavailable test');
  await settle('#communityPanel');
  await tabSettle();
  await js(`(() => { window.__realInfo = window.EchosInfo; window.EchosInfo = undefined; window.EchosCommunity.open('data'); return true; })()`);
  await sleep(200);
  const unavail = await js(`(() => {
    const q = (s) => document.querySelector(s);
    return {
      unavailableHidden: q('#communityDataUnavailable').hidden,
      text: q('#communityDataUnavailable').textContent,
      refreshDisabled: q('#communityRefreshInfo').disabled,
      resetDisabled: q('#communityResetSite').disabled,
      descRefresh: q('#communityRefreshInfo').getAttribute('aria-describedby'),
      descReset: q('#communityResetSite').getAttribute('aria-describedby'),
      errorHidden: q('#communityDataError').hidden,
      ariaBusy: q('#communityData').getAttribute('aria-busy')
    };
  })()`);
  check('unavailable: 数据管理不可用 shown, both actions disabled + described', unavail.unavailableHidden === false && unavail.text === '数据管理不可用' && unavail.refreshDisabled === true && unavail.resetDisabled === true && unavail.descRefresh === 'communityDataUnavailable' && unavail.descReset === 'communityDataUnavailable', JSON.stringify(unavail));
  await shot('community-data-05-unavailable.png');
  await js("(window.EchosInfo = window.__realInfo, window.EchosCommunity.open('data'), true)");
  await sleep(200);
  const availAfter = await js("({ unavailableHidden: document.getElementById('communityDataUnavailable').hidden, refreshDisabled: document.getElementById('communityRefreshInfo').disabled, resetDisabled: document.getElementById('communityResetSite').disabled, descRefresh: document.getElementById('communityRefreshInfo').getAttribute('aria-describedby') })");
  check('unavailable: controls re-enable when EchosInfo is back', availAfter.unavailableHidden === true && availAfter.refreshDisabled === false && availAfter.resetDisabled === false && availAfter.descRefresh === null, JSON.stringify(availAfter));

  /* ---------------------------------------- 10. escape closes + re-open */
  await pressKey('Escape', 'Escape', 27);
  await closePanelWait();
  check('Escape closes the panel from the data tab', (await js("document.getElementById('communityLayer').hidden === true && !document.documentElement.classList.contains('community-modal-open') && !window.EchosCommunity.isOpen()")));
  await js("window.EchosCommunity.open('data')");
  await waitFor("document.getElementById('communityLayer').classList.contains('is-open')", 4000, 'panel re-opened');
  await settle('#communityPanel');
  await tabSettle();

  /* ------------------------------------------ 11. night theme + mobile fit */
  const paperDay = await js("getComputedStyle(document.documentElement).getPropertyValue('--paper').trim()");
  await js("document.documentElement.setAttribute('data-theme', 'night')");
  await sleep(350);
  const paperNight = await js("getComputedStyle(document.documentElement).getPropertyValue('--paper').trim()");
  check('night theme changes paper token on data tab', paperDay !== '' && paperNight !== '' && paperDay !== paperNight, paperDay + ' -> ' + paperNight);
  await shot('community-data-06-night.png');
  await js("document.documentElement.setAttribute('data-theme', 'day')");
  await sleep(250);

  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await sleep(500);
  const mobileFit = await js(`(() => {
    const q = (s) => document.querySelector(s);
    const panel = q('#communityPanel'); const pr = panel.getBoundingClientRect();
    const cards = [...document.querySelectorAll('#communityData .community-data-card')];
    return {
      vw: window.innerWidth, vh: window.innerHeight,
      panelLeft: Math.round(pr.left), panelRight: Math.round(pr.right), panelTop: Math.round(pr.top), panelBottom: Math.round(pr.bottom),
      panelOverflowX: panel.scrollWidth - panel.clientWidth,
      cardOverflowX: Math.max(...cards.map((c) => c.scrollWidth - c.clientWidth)),
      docOverflowX: document.documentElement.scrollWidth - window.innerWidth,
      paneOverflowX: q('#communityPaneData').scrollWidth - q('#communityPaneData').clientWidth,
      cardCols: getComputedStyle(cards[0]).gridTemplateColumns.split(' ').length
    };
  })()`);
  check('mobile 390x844: panel fits viewport, no horizontal overflow', mobileFit.panelLeft >= 0 && mobileFit.panelRight <= mobileFit.vw && mobileFit.panelTop >= 0 && mobileFit.panelBottom <= mobileFit.vh && mobileFit.panelOverflowX <= 1 && mobileFit.cardOverflowX <= 1 && mobileFit.docOverflowX <= 1 && mobileFit.paneOverflowX <= 1, JSON.stringify(mobileFit));
  check('mobile: cards stack into one column', mobileFit.cardCols === 1, 'cols=' + mobileFit.cardCols);
  await shot('community-data-07-mobile.png');
  await clickSel('#communityResetSite');
  await waitFor("document.getElementById('communityResetConfirm').hidden === false", 3000, 'mobile confirm shown');
  const mobileConfirm = await js(`(() => {
    const q = (s) => document.querySelector(s);
    const c = q('#communityResetConfirm').getBoundingClientRect();
    const panel = q('#communityPanel').getBoundingClientRect();
    return { fits: c.left >= panel.left - 1 && c.right <= panel.right + 1, panelBottom: Math.round(panel.bottom), vh: window.innerHeight, overflowX: q('#communityResetConfirm').scrollWidth - q('#communityResetConfirm').clientWidth, focus: document.activeElement && document.activeElement.id };
  })()`);
  check('mobile: confirm row fits inside panel, focus on 取消', mobileConfirm.fits && mobileConfirm.overflowX <= 1 && mobileConfirm.focus === 'communityResetCancel', JSON.stringify(mobileConfirm));
  await shot('community-data-08-mobile-confirm.png');
  await clickSel('#communityResetCancel');
  await waitFor("document.getElementById('communityResetConfirm').hidden === true", 3000, 'mobile confirm cancelled');
  await send('Emulation.clearDeviceMetricsOverride');
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await sleep(350);

  /* ------------------------------------------------------ 12. error audit */
  const realErrors = pageErrors.filter((e) => !/favicon/i.test(e));
  check('no uncaught page errors during the whole session', realErrors.length === 0, JSON.stringify(realErrors.slice(0, 4)));
  check('no console.error output during the whole session', consoleErrors.filter((e) => !/favicon/i.test(e)).length === 0, JSON.stringify(consoleErrors.slice(0, 4)));
} catch (err) {
  crashed = err && err.stack || String(err);
  console.error('CRASH: ' + crashed);
  try {
    await shot('99-crash.png');
    console.error('pageErrors=' + JSON.stringify(pageErrors.slice(-6)));
    console.error('consoleErrors=' + JSON.stringify(consoleErrors.slice(-6)));
    console.error('state=' + JSON.stringify(await js("({ reloads: sessionStorage.getItem('__dataTestReloads'), active: document.activeElement && document.activeElement.id, tab: document.querySelector('.community-tab.is-active') ? document.querySelector('.community-tab.is-active').id : null, layerOpen: !!document.querySelector('#communityLayer.is-open'), status: document.getElementById('communityRefreshStatus') ? document.getElementById('communityRefreshStatus').hidden : null, resetStatusHidden: document.getElementById('communityResetStatus') ? document.getElementById('communityResetStatus').hidden : null, confirmHidden: document.getElementById('communityResetConfirm') ? document.getElementById('communityResetConfirm').hidden : null })").catch((e) => e.message)));
  } catch (e2) {}
}

const failed = results.filter((r) => !r.ok).length;
const summary = { at: new Date().toISOString(), base: BASE, cdp: CDP, total: results.length, failed, crashed: !!crashed, pageErrors, consoleErrors, results, screenshots: fs.readdirSync(FRAMES).filter((n) => /^community-data-|^99-crash/.test(n)) };
fs.writeFileSync(REPORT, JSON.stringify(summary, null, 2));
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed' + (crashed ? ', CRASHED' : '') + ' | report: ' + REPORT);
try { await requestClose(); } catch (e) {}
async function requestClose() {
  try { await fetch(`${CDP}/json/close/${tabId}`, { method: 'PUT' }); } catch (e) { try { await fetch(`${CDP}/json/close/${tabId}`); } catch (e2) {} }
  try { ws.close(); } catch (e) {}
  if (spawnedMock) { try { spawnedMock.kill(); } catch (e) {} }
}
process.exitCode = failed || crashed ? 1 : 0;
