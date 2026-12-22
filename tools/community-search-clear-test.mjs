#!/usr/bin/env node
/* Batch 7 / task-32 end-to-end test: the REAL 清除信息缓存 button flow must clear
 *   localStorage['echos.v2.searchHistory'] and localStorage['echos.v2.searchPresetsHidden']
 * while still refreshing the info cache (palette / artSeed, echos.v2.info) and reloading once.
 *
 * Drives a real Echos preview server on its own port (default 4184) through the visible
 * ego-lite browser (openPage from tools/batch6-cdp.mjs, a NEW background window).
 * It never touches existing user tabs and never edits index.html.
 *
 * Run (preview server on 4184, e.g. PORT=4184 ... node echos/server.mjs):
 *   node echos/tools/community-search-clear-test.mjs
 * Env: ECHOS_URL (default http://127.0.0.1:4184/), ECHOS_SHOTS (default E:/DSH/Workspace/ART/.tmp-community/)
 * Screenshots + report: .tmp-community/community-search-clear-*
 */
import fs from 'node:fs';
import path from 'node:path';
import { openPage, sleep } from './batch6-cdp.mjs';

const PAGE_URL = (process.env.ECHOS_URL || 'http://127.0.0.1:4184/').replace(/\/?$/, '/');
const OUT = (process.env.ECHOS_SHOTS || 'E:/DSH/Workspace/ART/.tmp-community/').replace(/\/?$/, '/');
const REPORT = path.join(OUT, 'community-search-clear-report.json');
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function check(name, ok, detail) {
  const passed = !!ok;
  results.push({ name, ok: passed, detail: detail === undefined ? '' : String(detail) });
  console.log((passed ? 'PASS ' : 'FAIL ') + name + (detail !== undefined && detail !== '' ? '  [' + String(detail).replace(/\s+/g, ' ').slice(0, 260) + ']' : ''));
}
function info(name, detail) {
  results.push({ name, ok: true, info: true, detail: detail === undefined ? '' : String(detail) });
  console.log('INFO ' + name + (detail !== undefined && detail !== '' ? '  [' + String(detail).replace(/\s+/g, ' ').slice(0, 260) + ']' : ''));
}

const booted = "!!(window.Echos && window.Echos.booted === true) && !!window.EchosCommunity";
const c = await openPage(PAGE_URL, { width: 1256, height: 808 });
let crashed = null;
try {
  await c.send('Page.bringToFront');
  await c.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await c.waitFor(booted, 30000, 'app booted');
  await sleep(300);
  check('page origin is the batch-7 preview server', (await c.evaluate('location.origin')) === new URL(PAGE_URL).origin, await c.evaluate('location.origin'));

  const env = await c.evaluate(`(() => ({
    info: !!(window.EchosInfo && typeof window.EchosInfo.refresh === 'function' && typeof window.EchosInfo.resetSite === 'function'),
    keys: window.Echos && window.Echos.keys ? window.Echos.keys.SEARCH_PRESETS_HIDDEN_KEY : null,
    communityVersion: window.EchosCommunity && window.EchosCommunity.version
  }))()`);
  check('EchosInfo + EchosCommunity available', env.info && !!env.communityVersion, JSON.stringify(env));
  check('Echos.keys exports SEARCH_PRESETS_HIDDEN_KEY', env.keys === 'echos.v2.searchPresetsHidden', String(env.keys));

  /* ---- seed local state: history + presets-hidden marker + old info cache + unrelated keys */
  await c.evaluate(`(() => {
    localStorage.setItem('echos.v2.searchHistory', JSON.stringify(['周杰伦', 'The Wall', '晴天']));
    localStorage.setItem('echos.v2.searchPresetsHidden', '1');
    localStorage.setItem('echos.v2.info', JSON.stringify({ version: 1, albums: {} }));
    localStorage.setItem('echos.v2.other', 'keep-echo');
    localStorage.setItem('other.keep', 'keep-me');
    return true;
  })()`);
  await c.send('Page.reload', { ignoreCache: true });
  await sleep(400);
  await c.waitFor(booted, 30000, 'booted after seed reload');
  await sleep(300);

  /* ---- before: the real search UI reads the seeded history + presets marker */
  await c.evaluate("document.getElementById('searchBtn').click(); true");
  await c.waitFor("document.getElementById('searchLayer').classList.contains('is-open')", 6000, 'search layer open before clear');
  await sleep(300);
  const searchExpr = `(() => {
    const layer = document.getElementById('searchLayer');
    const items = [...document.querySelectorAll('#searchSuggest .search-history-item')];
    const presets = [...document.querySelectorAll('#searchSuggest .search-suggest-preset')];
    const clearBtn = document.querySelector('#searchSuggest [data-clear-search-history]');
    return {
      open: !!layer && layer.classList.contains('is-open') && !layer.hidden,
      history: items.map((i) => i.textContent.trim()),
      historyCount: items.length,
      presetCount: presets.length,
      visiblePresets: presets.filter((p) => !p.hidden && !p.closest('[hidden]')).length,
      clearHidden: clearBtn ? clearBtn.hidden : null,
      marker: localStorage.getItem('echos.v2.searchPresetsHidden'),
      storedHistory: localStorage.getItem('echos.v2.searchHistory')
    };
  })()`;
  const beforeSearch = await c.evaluate(searchExpr);
  check('before: real search UI shows the 3 seeded history items', beforeSearch.open && beforeSearch.historyCount === 3, JSON.stringify(beforeSearch));
  info('before: presets hidden while marker=1 (audio app.js item 4; informational until audio lands)', 'visiblePresets=' + beforeSearch.visiblePresets + '/' + beforeSearch.presetCount + ' marker=' + beforeSearch.marker);
  await c.shot(OUT + 'community-search-clear-00-before-search.png');
  await c.clickSel('#searchLayer .search-close');
  await c.waitFor("!document.getElementById('searchLayer').classList.contains('is-open') || document.getElementById('searchLayer').hidden", 6000, 'search layer closed');
  await sleep(300);

  /* ---- open community panel directly on the 数据管理 tab */
  await c.evaluate("window.EchosCommunity.open('data'); true");
  await c.waitFor("document.getElementById('communityLayer').classList.contains('is-open') && !document.getElementById('communityLayer').hidden", 6000, 'community panel open');
  await sleep(700);
  const panelState = await c.evaluate(`(() => {
    const q = (s) => document.querySelector(s);
    const btn = q('#communityRefreshInfo');
    const r = btn ? btn.getBoundingClientRect() : null;
    return {
      dataSelected: q('#communityTabData') && q('#communityTabData').getAttribute('aria-selected'),
      paneHidden: q('#communityPaneData') ? q('#communityPaneData').hidden : null,
      btnVisible: !!r && r.width > 20 && r.height > 20,
      btnText: btn ? btn.textContent.trim() : null,
      note: q('#communityDataRefresh') ? q('#communityDataRefresh').textContent.replace(/\\s+/g, ' ').trim() : null,
      before: {
        searchHistory: localStorage.getItem('echos.v2.searchHistory'),
        searchPresetsHidden: localStorage.getItem('echos.v2.searchPresetsHidden'),
        info: localStorage.getItem('echos.v2.info'),
        other: localStorage.getItem('echos.v2.other'),
        keep: localStorage.getItem('other.keep')
      }
    };
  })()`);
  check('data tab open with the real 清除信息缓存 button visible', panelState.dataSelected === 'true' && panelState.paneHidden === false && panelState.btnVisible === true && panelState.btnText === '清除信息缓存', JSON.stringify(panelState));
  check('clear-info card keeps copy + history note', /同时清除信息缓存与搜索历史记录/.test(panelState.note || ''), panelState.note);
  check('before click: seeded search keys + old empty info cache present', panelState.before.searchPresetsHidden === '1' && /周杰伦/.test(panelState.before.searchHistory || '') && panelState.before.info === '{"version":1,"albums":{}}', JSON.stringify(panelState.before));
  await c.shot(OUT + 'community-search-clear-01-before-click.png');

  /* ---- real mouse click on the button; count full document loads with an init script */
  await c.send('Page.addScriptToEvaluateOnNewDocument', {
    source: "(function(){ try { var k='__b7Reloads'; sessionStorage.setItem(k, String((Number(sessionStorage.getItem(k))||0)+1)); } catch(e){} })();"
  });
  await c.evaluate("sessionStorage.setItem('__b7Reloads', '0'); true");
  await c.clickSel('#communityRefreshInfo');
  await sleep(120);
  const during = await c.evaluate(`(() => {
    const q = (s) => document.querySelector(s);
    const rs = q('#communityRefreshStatus');
    return {
      reloads: Number(sessionStorage.getItem('__b7Reloads')) || 0,
      statusVisible: !!rs && !rs.hidden,
      statusText: rs && !rs.hidden ? rs.textContent.replace(/\\s+/g, ' ').trim() : '',
      refreshDisabled: q('#communityRefreshInfo') ? q('#communityRefreshInfo').disabled : null,
      historyStillThere: localStorage.getItem('echos.v2.searchHistory') !== null
    };
  })()`).catch((e) => ({ error: String(e && e.message || e) }));
  check('click: button starts the refresh (status line / disabled button, no reload yet)', during.error === undefined && (during.statusVisible === true || during.refreshDisabled === true) && during.reloads === 0, JSON.stringify(during));
  await c.shot(OUT + 'community-search-clear-02-progress.png');

  let reloaded = false;
  try {
    await c.waitFor("(Number(sessionStorage.getItem('__b7Reloads')) || 0) >= 1 && !!(window.Echos && window.Echos.booted === true) && !!(window.EchosCommunity)", 40000, 'page reloaded after 清除信息缓存');
    reloaded = true;
  } catch (e) {
    info('reload wait failed', String(e && e.message || e).slice(0, 300));
  }
  await sleep(600);
  await c.waitFor(booted, 30000, 'booted after clear reload');
  await sleep(300);
  const after = await c.evaluate(`(() => {
    const raw = localStorage.getItem('echos.v2.info');
    let info = null; try { info = JSON.parse(raw || 'null'); } catch (e) {}
    const albums = (info && info.albums) || {};
    const ids = Object.keys(albums);
    return {
      reloads: Number(sessionStorage.getItem('__b7Reloads')) || 0,
      searchHistory: localStorage.getItem('echos.v2.searchHistory'),
      searchPresetsHidden: localStorage.getItem('echos.v2.searchPresetsHidden'),
      infoRaw: raw,
      infoVersion: info && info.version,
      albumCount: ids.length,
      albumsOk: ids.length > 0 && ids.every((id) => albums[id] && typeof albums[id].artSeed === 'number' && typeof albums[id].paletteSalt === 'number'),
      stateKept: localStorage.getItem('echos.v2') !== null,
      otherKept: localStorage.getItem('echos.v2.other'),
      keepKept: localStorage.getItem('other.keep'),
      panelOpen: !!document.querySelector('#communityLayer.is-open'),
      booted: !!(window.Echos && window.Echos.booted === true)
    };
  })()`);
  check('after: page reloaded once after the refresh resolved', reloaded && after.reloads === 1 && after.booted === true, 'reloads=' + after.reloads);
  check('after: REAL button flow removed echos.v2.searchHistory', after.searchHistory === null, 'searchHistory=' + after.searchHistory);
  check('after: REAL button flow removed echos.v2.searchPresetsHidden', after.searchPresetsHidden === null, 'searchPresetsHidden=' + after.searchPresetsHidden);
  check('after: info cache refreshed (version 1, 3 albums with fresh artSeed/paletteSalt)', after.infoVersion === 1 && after.albumCount === 3 && after.albumsOk === true && after.infoRaw !== '{"version":1,"albums":{}}', JSON.stringify({ v: after.infoVersion, n: after.albumCount, albumsOk: after.albumsOk, rawLen: after.infoRaw ? after.infoRaw.length : 0 }));
  check('after: unrelated keys kept (echos.v2, echos.v2.other, other.keep)', after.stateKept === true && after.otherKept === 'keep-echo' && after.keepKept === 'keep-me', JSON.stringify({ state: after.stateKept, other: after.otherKept, keep: after.keepKept }));
  check('after: panel closed after the reload', after.panelOpen === false, 'panelOpen=' + after.panelOpen);

  /* ---- after: the real search UI shows NO history and default presets visible again */
  await c.evaluate("document.getElementById('searchBtn').click(); true");
  await c.waitFor("document.getElementById('searchLayer').classList.contains('is-open')", 6000, 'search layer open after clear');
  await sleep(350);
  const afterSearch = await c.evaluate(searchExpr);
  check('after: opening search shows no history items', afterSearch.open && afterSearch.historyCount === 0, JSON.stringify({ open: afterSearch.open, history: afterSearch.history }));
  check('after: default presets are visible again (all 6, none hidden)', afterSearch.presetCount === 6 && afterSearch.visiblePresets === 6, JSON.stringify({ presetCount: afterSearch.presetCount, visiblePresets: afterSearch.visiblePresets, clearHidden: afterSearch.clearHidden }));
  check('after: presets-hidden marker still absent in storage', afterSearch.marker === null && afterSearch.storedHistory === null, JSON.stringify({ marker: afterSearch.marker, storedHistory: afterSearch.storedHistory }));
  await c.shot(OUT + 'community-search-clear-03-after-search.png');

  info('console errors seen', JSON.stringify(c.console.slice(0, 8)));
  check('no uncaught page exceptions during the whole session', c.exceptions.length === 0, JSON.stringify(c.exceptions.slice(0, 5)));
} catch (e) {
  crashed = String(e && e.stack || e);
  check('test ran to completion without crashing', false, crashed.slice(0, 400));
  try { await c.shot(OUT + 'community-search-clear-99-crash.png'); } catch (e2) { /* ignore */ }
} finally {
  try { await c.close(); } catch (e) { /* ignore */ }
}

const failed = results.filter((r) => !r.ok);
fs.writeFileSync(REPORT, JSON.stringify({ at: new Date().toISOString(), url: PAGE_URL, total: results.length, failed: failed.length, crashed, exceptions: c.exceptions, console: c.console, results }, null, 2));
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed' + (crashed ? ' | CRASHED' : '') + ' | report: ' + REPORT);
process.exit(failed.length || crashed ? 1 : 0);
