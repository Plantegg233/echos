// batch 6 / task-29: search history e2e on http://127.0.0.1:4177
// Run (preview server on 4177 + ego-lite browser): node echos/tools/test-search-history.mjs
// Screenshots are written to .tmp-audio/.
import { openPage, sleep } from './batch6-cdp.mjs';
const OUT = 'E:/DSH/Workspace/ART/.tmp-audio/';
const URL = 'http://127.0.0.1:4177/';
const KEY = 'echos.v2.searchHistory';
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (detail !== undefined ? ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''));
}
const rowState = `(() => {
  const el = document.getElementById('searchSuggest');
  const kids = Array.from(el.children);
  const r = el.getBoundingClientRect();
  const st = document.getElementById('searchStatus').getBoundingClientRect();
  const cs = getComputedStyle(el);
  return {
    order: kids.map(k => k.className === 'search-suggest-clear' ? '[clear]' : (k.classList.contains('search-history-item') ? 'H:' + k.textContent : (k.hidden ? 'P(hidden):' : 'P:') + k.textContent)),
    history: kids.filter(k => k.classList.contains('search-history-item')).map(k => k.textContent),
    presets: kids.filter(k => k.classList.contains('search-suggest-preset')),
    presetHidden: kids.filter(k => k.classList.contains('search-suggest-preset')).map(k => k.hidden),
    clearHidden: kids[0] && kids[0].classList.contains('search-suggest-clear') ? kids[0].hidden : null,
    store: localStorage.getItem('echos.v2.searchHistory'),
    height: +r.height.toFixed(2), top: +r.top.toFixed(2), statusTop: +st.top.toFixed(2),
    classes: el.className, collapsed: el.classList.contains('is-collapsed'),
    transition: cs.transitionProperty + ' / ' + cs.transitionDuration,
    overflowX: cs.overflowX, flexWrap: cs.flexWrap, scrollW: el.scrollWidth, clientW: el.clientWidth,
    active: document.activeElement ? (document.activeElement.id || document.activeElement.className || document.activeElement.tagName) : null
  };
})()`;
const state = (c) => c.evaluate(rowState);
async function patchInput(c) {
  await c.evaluate(`(() => { const i = document.getElementById('searchInput'); i.focus(); i.select(); return true; })()`);
}
async function typeSearch(c, text) {
  await patchInput(c);
  await c.send('Input.insertText', { text });
  await c.clickSel('#searchSubmit');
  await c.waitFor(`!document.getElementById('searchStatus').classList.contains('is-loading') && !document.getElementById('searchSubmit').classList.contains('is-loading') && document.querySelectorAll('#searchResults .result-card').length > 0`, 15000, 'search done');
  await sleep(120);
}
async function stub(c) {
  await c.evaluate(`(() => {
    window.__stubHits = 0;
    window.searchLibraryAlbums = async function (q) {
      window.__stubHits++;
      await new Promise(r => setTimeout(r, 70));
      return [{ id: 'stub-' + window.__stubHits, name: 'Stub ' + q, artist: 'Stub Artist', year: 2020, company: 'Stub Co', trackCount: 10, cover: '' }];
    };
    return true;
  })()`);
}
async function openSearchUi(c) {
  await c.waitFor(`(scene === 'shelf' || scene === 'wall') && !busy`, 20000, 'shelf+idle');
  // 手机端 topbar 可横向滚动，scrollIntoView 后坐标时序不稳；真实鼠标点击已由 probe-mobile.mjs 单独验证。
  await c.evaluate(`document.getElementById('searchBtn').click(); true`);
  await c.waitFor(`searchOpen && document.getElementById('searchLayer').classList.contains('is-open')`, 8000, 'search open');
  await sleep(700);
}
async function closeSearchUi(c) {
  await c.clickSel('.search-close');
  await c.waitFor(`!searchOpen`, 6000, 'search closed');
  await sleep(650);
}
async function reload(c) {
  await c.evaluate(`location.reload(); true`, { awaitPromise: false }).catch(() => {});
  await sleep(1200);
  await c.waitFor(`document.readyState === 'complete' && document.querySelector('#app') && document.querySelector('#app').dataset.boot === 'ready'`, 45000, 'reload boot');
  await sleep(700);
}
async function press(c, key, code, vk, text) {
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, text: text || undefined });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await sleep(120);
}

let pageError = null;
const c = await openPage(URL);
try {
  await c.waitFor(`document.querySelector('#app') && document.querySelector('#app').dataset.boot === 'ready'`, 45000, 'boot');
  await c.evaluate(`localStorage.removeItem(${JSON.stringify(KEY)}); true`);
  await reload(c);
  await stub(c);
  await openSearchUi(c);

  // T1: empty history
  let s = await state(c);
  console.log('T1', JSON.stringify(s));
  check('T1 无历史: 顺序 [删除图标]+预设', s.order[0] === '[clear]' && s.presets.length === 6 && s.history.length === 0, s.order);
  check('T1 无历史: 预设可见/删除图标可见/行展开', s.presetHidden.every(h => !h) && s.clearHidden === false && s.height > 20 && !s.collapsed, { h: s.height, clearHidden: s.clearHidden });
  check('T1 无历史: 过渡属性含 height', /height/.test(s.transition) && /margin-top/.test(s.transition) && /opacity/.test(s.transition), s.transition);
  const statusY0 = s.statusTop;
  await c.shot(OUT + 'search-history-empty.png');

  // T2: real typing + submit
  await typeSearch(c, '王菲');
  s = await state(c);
  console.log('T2', JSON.stringify(s));
  check('T2 搜索后历史写入 localStorage', s.store === JSON.stringify(['王菲']), s.store);
  check('T2 历史词条在预设之前、删除图标在最前', s.order[0] === '[clear]' && s.order[1] === 'H:王菲' && s.order.slice(2).every(x => x.startsWith('P:')), s.order);
  check('T2 历史/预设/删除均可见', s.clearHidden === false && s.presetHidden.every(h => !h) && s.height > 20, { h: s.height });

  // T3: second search
  await typeSearch(c, 'Radiohead');
  s = await state(c);
  check('T3 最近搜索在最前', s.store === JSON.stringify(['Radiohead', '王菲']) && s.order[1] === 'H:Radiohead' && s.order[2] === 'H:王菲', { store: s.store, order: s.order });
  await c.shot(OUT + 'search-history-open.png');

  // T4: whitespace / empty / trim / dedupe
  await patchInput(c);
  await c.send('Input.insertText', { text: '   ' });
  await c.clickSel('#searchSubmit');
  await sleep(350);
  s = await state(c);
  check('T4 空白查询不记录历史', s.store === JSON.stringify(['Radiohead', '王菲']), s.store);
  await typeSearch(c, '  Radiohead  ');
  s = await state(c);
  check('T4 前后空白剔除且去重前置', s.store === JSON.stringify(['Radiohead', '王菲']), s.store);

  // T5: reload persistence
  await reload(c);
  await stub(c);
  await openSearchUi(c);
  s = await state(c);
  console.log('T5', JSON.stringify(s));
  check('T5 刷新后历史仍在（最近在前）', s.order[0] === '[clear]' && s.order[1] === 'H:Radiohead' && s.order[2] === 'H:王菲' && s.store === JSON.stringify(['Radiohead', '王菲']), { order: s.order, store: s.store });

  // T6: click history item
  await c.clickSel('.search-history-item', 1);
  await c.waitFor(`!document.getElementById('searchStatus').classList.contains('is-loading') && document.querySelectorAll('#searchResults .result-card').length > 0`, 15000, 'history click search');
  await sleep(150);
  s = await state(c);
  const inputVal = await c.evaluate(`document.getElementById('searchInput').value`);
  check('T6 点击历史词条=填入并搜索，且该词前置', inputVal === '王菲' && s.store === JSON.stringify(['王菲', 'Radiohead']), { inputVal, store: s.store, order: s.order });
  check('T6 点击历史词条后焦点回到输入框', s.active === 'searchInput', s.active);

  // T7: delete icon click, sample collapse animation
  const pre = await state(c);
  const collapseSamples = await c.evaluate(`(async () => {
    const el = document.getElementById('searchSuggest');
    const status = document.getElementById('searchStatus');
    const out = [];
    const t0 = performance.now();
    document.querySelector('[data-clear-search-history]').click();
    await new Promise((resolve) => {
      const tick = () => {
        const t = performance.now() - t0;
        out.push({ t: Math.round(t), h: +el.getBoundingClientRect().height.toFixed(2), sy: +status.getBoundingClientRect().top.toFixed(2) });
        if (t < 620) requestAnimationFrame(tick); else resolve();
      };
      requestAnimationFrame(tick);
    });
    return out;
  })()`);
  s = await state(c);
  console.log('T7', JSON.stringify(s), 'preHeight', pre.height, 'samples', collapseSamples.length);
  const midHeights = collapseSamples.filter(x => x.h > 0.5 && x.h < pre.height - 0.5).map(x => x.h);
  const endH = collapseSamples[collapseSamples.length - 1].h;
  const startH = collapseSamples[0].h;
  check('T7 删除后 localStorage 键被移除、内存历史清空', s.store === null && s.history.length === 0, { store: s.store, history: s.history });
  check('T7 删除后预设隐藏、删除图标隐藏、行收起', s.presetHidden.every(h => h) && s.clearHidden === true && s.collapsed === true && s.height < 0.5, { presetHidden: s.presetHidden, clearHidden: s.clearHidden, h: s.height });
  check('T7 收起为平滑动画（有中间高度帧）', midHeights.length >= 2, { frames: collapseSamples.length, midHeights: midHeights.slice(0, 8), startH, endH });
  check('T7 下方 status 平滑上移', s.statusTop < pre.statusTop - 30, { initial: statusY0, expanded: pre.statusTop, collapsed: s.statusTop });
  check('T7 删除后焦点回到输入框', s.active === 'searchInput', s.active);
  await c.shot(OUT + 'search-history-collapsed.png');

  // T8: search while presets-hidden session, row expands again with only the new history
  const expandSamples = await c.evaluate(`(async () => {
    const el = document.getElementById('searchSuggest');
    const status = document.getElementById('searchStatus');
    const out = [];
    const t0 = performance.now();
    const p = runSearch('陶喆');
    await new Promise((resolve) => {
      const tick = () => {
        const t = performance.now() - t0;
        out.push({ t: Math.round(t), h: +el.getBoundingClientRect().height.toFixed(2), sy: +status.getBoundingClientRect().top.toFixed(2) });
        if (t < 720) requestAnimationFrame(tick); else resolve();
      };
      requestAnimationFrame(tick);
    });
    await p;
    return out;
  })()`);
  s = await state(c);
  console.log('T8', JSON.stringify(s));
  const expMid = expandSamples.filter(x => x.h > 0.5 && x.h < (s.height - 0.5)).map(x => x.h);
  const expEndH = expandSamples[expandSamples.length - 1].h;
  check('T8 删除后同一次浮层内再搜索: 预设仍隐藏、历史新增', s.presetHidden.every(h => h) && s.order[1] === 'H:陶喆' && s.store === JSON.stringify(['陶喆']) && s.clearHidden === false, { order: s.order, store: s.store });
  check('T8 行平滑展开（有中间高度帧）', expMid.length >= 2 && expEndH > 20, { frames: expandSamples.length, expMid: expMid.slice(0, 8), expEndH });
  check('T8 展开时 status 平滑下移', s.statusTop > pre.statusTop - 2 && s.statusTop > statusY0 - 2, { expandedNow: s.statusTop, expandedBefore: pre.statusTop });

  // T9: close + reopen restores presets and keeps history
  await closeSearchUi(c);
  await openSearchUi(c);
  s = await state(c);
  check('T9 重开浮层: 预设恢复、历史保留', s.presetHidden.every(h => !h) && s.order[0] === '[clear]' && s.order[1] === 'H:陶喆' && s.order.slice(2).every(x => x.startsWith('P:')), s.order);
  await c.shot(OUT + 'search-history-reopen.png');

  // T10: keyboard Tab -> submit -> clear button, Enter -> clear
  await press(c, 'Tab', 'Tab', 9);
  s = await state(c);
  check('T10 Tab 焦点进入搜索提交按钮', s.active === 'searchSubmit', s.active);
  await press(c, 'Tab', 'Tab', 9);
  s = await state(c);
  check('T10 再 Tab 焦点落到删除图标按钮', /search-suggest-clear/.test(s.active), s.active);
  await press(c, 'Enter', 'Enter', 13, '\r');
  await sleep(650);
  s = await state(c);
  check('T10 键盘 Enter 触发删除（清空+收起+焦点回输入框）', s.store === null && s.history.length === 0 && s.presetHidden.every(h => h) && s.collapsed === true && s.height < 0.5 && s.active === 'searchInput', { store: s.store, collapsed: s.collapsed, active: s.active, h: s.height });
  await closeSearchUi(c);

  // T11: max 10, dedupe, 80-char truncation via runSearch
  await reload(c);
  await stub(c);
  await openSearchUi(c);
  const capped = await c.evaluate(`(async () => {
    for (let i = 0; i < 12; i++) await runSearch('query' + i);
    await runSearch('x'.repeat(100));
    await runSearch('query11');
    await runSearch('  ' + 'y'.repeat(90) + '  ');
    return { store: localStorage.getItem(${JSON.stringify(KEY)}), order: Array.from(document.querySelectorAll('#searchSuggest .search-history-item')).map(b => b.textContent), persist: JSON.parse(localStorage.getItem(${JSON.stringify(KEY)})) };
  })()`);
  console.log('T11', JSON.stringify({ store: capped.store && capped.store.slice(0, 140), count: capped.persist.length, order: capped.order }));
  check('T11 最多 10 条、最近在前、去重', capped.persist.length === 10 && capped.persist[0] === 'y'.repeat(80) && capped.persist[1] === 'query11' && capped.persist[9] === 'query4' && capped.order.length === 10, { count: capped.persist.length, first: capped.persist[0].length, p1: capped.persist[1], p9: capped.persist[9] });
  check('T11 超过 80 字符截断', capped.persist[0].length === 80 && capped.persist[0] === 'y'.repeat(80), capped.persist[0].length);

  // T12: corrupt storage tolerance
  await c.evaluate(`localStorage.setItem(${JSON.stringify(KEY)}, '{bad json'); true`);
  await reload(c);
  await stub(c);
  await openSearchUi(c);
  s = await state(c);
  check('T12a 损坏 JSON 容错: 不崩溃、历史为空、预设可见', s.history.length === 0 && s.presetHidden.every(h => !h) && s.height > 20 && s.clearHidden === false, { order: s.order, h: s.height });
  await closeSearchUi(c);
  await c.evaluate(`localStorage.setItem(${JSON.stringify(KEY)}, JSON.stringify([' a ', 'a', 123, 'b', 'c'])); true`);
  await reload(c);
  await stub(c);
  await openSearchUi(c);
  s = await state(c);
  check('T12b 非字符串/重复/空白项容错清洗', s.order[0] === '[clear]' && s.order[1] === 'H:a' && s.order[2] === 'H:b' && s.order[3] === 'H:c' && s.order[4].startsWith('P:'), { order: s.order, store: s.store });

  // T13: hover preset & history still work with pill style; click preset triggers search+history
  await c.clickSel('.search-suggest-preset', 0);
  await c.waitFor(`!document.getElementById('searchStatus').classList.contains('is-loading') && document.querySelectorAll('#searchResults .result-card').length > 0`, 15000, 'preset search');
  await sleep(150);
  s = await state(c);
  const presetVal = await c.evaluate(`document.getElementById('searchInput').value`);
  check('T13 预设词点击仍可搜索并记录历史', presetVal === '王菲' && s.order[1] === 'H:王菲' && s.store === JSON.stringify(['王菲', 'a', 'b', 'c']), { presetVal, store: s.store, order: s.order });

  const errs = { ex: c.exceptions.slice(), con: c.console.slice() };
  check('Z 无页面异常/控制台错误', errs.ex.length === 0 && errs.con.length === 0, errs);
  await c.close();
} catch (e) {
  pageError = e;
  console.error('FAIL harness:', e && e.stack || e);
  try { await c.shot(OUT + 'search-history-fail.png'); } catch (err) { /* ignore */ }
  try { console.log('errors', JSON.stringify({ ex: c.exceptions, con: c.console }).slice(0, 1600)); } catch (err) { /* ignore */ }
  try { await c.close(); } catch (err) { /* ignore */ }
}

// T14: mobile viewport horizontal row
let m = null;
try {
  m = await openPage(URL, { width: 390, height: 844, mobile: true });
  await m.waitFor(`document.querySelector('#app') && document.querySelector('#app').dataset.boot === 'ready'`, 45000, 'mobile boot');
  await m.evaluate(`localStorage.setItem(${JSON.stringify(KEY)}, JSON.stringify(['万能青年旅店', 'Radiohead', '坂本龍一', '王菲', '陈绮贞', '陶喆'])); true`);
  await reload(m);
  await stub(m);
  await openSearchUi(m);
  const ms = await state(m);
  console.log('T14', JSON.stringify(ms));
  check('T14 手机宽度: 历史在前、预设在后、行可横向滚动（nowrap）', ms.order[0] === '[clear]' && ms.order[1] === 'H:万能青年旅店' && ms.presetHidden.every(h => !h) && ms.flexWrap === 'nowrap' && ms.overflowX === 'auto' && ms.scrollW > ms.clientW && ms.height > 20, { order: ms.order.slice(0, 9), flexWrap: ms.flexWrap, overflowX: ms.overflowX, scrollW: ms.scrollW, clientW: ms.clientW, h: ms.height });
  await m.shot(OUT + 'search-history-mobile.png');
  const mErr = { ex: m.exceptions.slice(), con: m.console.slice() };
  check('T14 手机页面无异常', mErr.ex.length === 0 && mErr.con.length === 0, mErr);
  await m.close();
} catch (e) {
  console.error('FAIL mobile:', e && e.stack || e);
  check('T14 手机端测试执行', false, e.message);
  try { if (m) await m.close(); } catch (err) { /* ignore */ }
}

const failed = results.filter(r => !r.ok);
console.log('\nSUMMARY ' + (results.length - failed.length) + '/' + results.length + ' passed' + (failed.length ? ' — FAILED: ' + failed.map(f => f.name).join(' | ') : ''));
if (pageError || failed.length) process.exitCode = 1;
