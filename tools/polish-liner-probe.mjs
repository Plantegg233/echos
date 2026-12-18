/* v1.1.2 polish — live layout probe for the liner fallback facts table
 * (merged hatched filler cell), multi-disc grouping and .booklet-tags colour.
 *
 * Requires an already-running Echos server and a headless Edge/Chrome started
 * with --remote-debugging-port=<CDP_PORT>.  Uses the global WebSocket/fetch of
 * Node 22+; no npm dependencies.
 *
 *   node echos/tools/polish-liner-probe.mjs
 */
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

const PORT = process.env.CDP_PORT || '9347';
const APP = process.env.APP_URL || 'http://127.0.0.1:4173/';
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const TMP = join(process.cwd(), '.tmp-polish');
const SHOTS = process.env.SHOT_DIR || join(TMP, 'shots');
const PROFILE = process.env.PROFILE_DIR || join(TMP, 'profile');
/* CDP_EXTERNAL=1: do not spawn a browser; attach to one already listening on
   CDP_PORT (e.g. started from the desktop session when spawning from inside
   the sandboxed shell is blocked by the named-pipe restriction). */
const EXTERNAL = process.env.CDP_EXTERNAL === '1';
mkdirSync(SHOTS, { recursive: true });
if (!EXTERNAL) {
  try { rmSync(PROFILE, { recursive: true, force: true }); } catch (err) { /* ignore */ }
  mkdirSync(PROFILE, { recursive: true });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let failures = 0;
function check(cond, label, detail) {
  results.push({ ok: !!cond, label, detail: detail === undefined ? '' : detail });
  if (!cond) failures++;
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (detail !== undefined && detail !== '' ? '  [' + detail + ']' : ''));
}

async function httpJson(path, opts) {
  const res = await fetch('http://127.0.0.1:' + PORT + path, opts);
  return res.json();
}
async function waitFor(fn, timeout, label) {
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < timeout) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) { lastErr = err; }
    await sleep(200);
  }
  throw new Error('timeout waiting for ' + label + (lastErr ? ': ' + lastErr.message : ''));
}

/* ------------------------------------------------------------------ CDP ---- */
const browser = EXTERNAL ? null : spawn(EDGE, [
  '--headless=new',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + PROFILE,
  '--window-size=1440,900',
  '--force-device-scale-factor=1',
  '--hide-scrollbars',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-features=Translate,msEdgeFirstRunExperience',
  '--autoplay-policy=no-user-gesture-required',
  '--force-color-profile=srgb',
  'about:blank',
], { stdio: 'ignore' });
if (browser) browser.on('error', (err) => console.error('browser spawn error: ' + err.message));
let target = null;
for (let i = 0; i < 120 && !target; i++) {
  try {
    const list = await httpJson('/json/list');
    target = list.find((t) => t.type === 'page');
  } catch (err) { /* not ready */ }
  if (!target) await sleep(250);
}
if (!target || !target.webSocketDebuggerUrl) {
  try { if (browser) browser.kill(); } catch (err) { /* ignore */ }
  throw new Error('CDP target not found on port ' + PORT);
}
console.log('CDP ready: ' + target.url);

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = (e) => reject(new Error('ws error ' + (e && e.message))); });
let seq = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
    else p.resolve(msg.result);
  }
};
function send(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails.exception && r.exceptionDetails.exception.description;
    throw new Error('page eval failed: ' + (d || r.exceptionDetails.text));
  }
  return r.result.value;
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const file = join(SHOTS, name + '.png');
  writeFileSync(file, Buffer.from(r.data, 'base64'));
  console.log('SHOT ' + file);
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: APP });
await waitFor(
  () => evaluate("!!(window.EchosExtras && window.Echos && document.querySelectorAll('.slot').length)"),
  45000,
  'app ready'
);
await evaluate('document.fonts && document.fonts.ready ? document.fonts.ready.then(function(){return true;}) : true');

/* ----------------------------------------------------- in-page helpers ----- */
await evaluate(`(function () {
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var base = function () { return { name: 'Probe Album', artist: 'Probe Artist', releaseYear: 2020, catalog: 'CAT-001', tags: [], company: '', description: '', tracks: [] }; };
  var mk = function (disc, no, i) {
    var t = { id: 'd' + disc + 't' + i, name: 'Track D' + disc + '-' + i, artist: 'Probe Artist', durationMs: 180000 + i * 1000, no: no };
    if (disc !== undefined) t.disc = disc;
    return t;
  };
  var albums = {};
  albums.five = Object.assign(base(), { id: 'probe-five', name: 'Five Facts', tracks: [mk(undefined,1,1),mk(undefined,2,2),mk(undefined,3,3),mk(undefined,4,4),mk(undefined,5,5)] });
  albums.six = Object.assign(base(), { id: 'probe-six', name: 'Six Facts', tags: ['Pop', 'Rock'], tracks: [mk(undefined,1,1),mk(undefined,2,2),mk(undefined,3,3),mk(undefined,4,4),mk(undefined,5,5)] });
  albums.seven = Object.assign(base(), { id: 'probe-seven', name: 'Seven Facts', tags: ['Pop', 'Rock'], company: 'Probe Label', tracks: [mk(undefined,1,1),mk(undefined,2,2),mk(undefined,3,3),mk(undefined,4,4),mk(undefined,5,5)] });
  albums.multi7 = Object.assign(base(), { id: 'probe-multi7', name: 'Multi Seven', tags: ['Pop', 'Rock'], company: 'Probe Label', tracks: [mk(1,1,1),mk(1,2,2),mk(1,3,3),mk(1,4,4),mk(1,5,5),mk(2,undefined,1),mk(2,undefined,2)] });
  albums.multi5 = Object.assign(base(), { id: 'probe-multi5', name: 'Multi Five', tracks: [mk(1,1,1),mk(1,2,2),mk(1,3,3),mk(2,undefined,1),mk(2,undefined,2)] });
  albums.single = Object.assign(base(), { id: 'probe-single', name: 'Single Explicit', tracks: [mk(1,1,1),mk(1,2,2),mk(1,3,3),mk(1,4,4)] });
  var measure = function () {
    var facts = document.getElementById('linerFacts');
    var fill = facts.querySelector('.liner-fact-fill');
    var fb = facts.getBoundingClientRect();
    var fr = fill.getBoundingClientRect();
    var cs = getComputedStyle(facts);
    var fcs = getComputedStyle(fill);
    var cell = facts.querySelector('.liner-fact');
    var ccs = getComputedStyle(cell);
    var scroll = document.getElementById('linerScroll');
    var trackList = document.getElementById('linerTracks');
    var tracksCs = getComputedStyle(trackList);
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      factCount: facts.dataset.factCount,
      factsClientW: facts.clientWidth,
      factsClientH: facts.clientHeight,
      /* auto-fit keeps the empty track in the computed list at 0px */
      cols: cs.gridTemplateColumns.split(' ').filter(function (t) { return parseFloat(t) > 0.5; }).length,
      gap: cs.columnGap,
      bg: cs.backgroundColor,
      borders: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].join(' '),
      cellBorders: [ccs.borderTopWidth, ccs.borderRightWidth, ccs.borderBottomWidth, ccs.borderLeftWidth].join(' '),
      fillHidden: fill.hidden,
      fillDisplay: fcs.display,
      fillSpan: fill.style.gridColumn,
      fillPattern: fcs.backgroundImage,
      fillRight: fr.right,
      fillLeft: fr.left,
      fillW: fr.width,
      fillH: fr.height,
      gridLeft: fb.left,
      gridRight: fb.right,
      gridW: fb.width,
      gridH: fb.height,
      overflow: {
        scrollW: scroll.scrollWidth,
        clientW: scroll.clientWidth,
        docScrollW: document.documentElement.scrollWidth,
        docClientW: document.documentElement.clientWidth,
        factsScrollW: facts.scrollWidth,
        factsClientW: facts.clientWidth,
      },
      liner: {
        multi: trackList.classList.contains('is-multi'),
        display: tracksCs.display,
        discs: Array.prototype.map.call(document.querySelectorAll('.liner-disc-title'), function (x) { return x.textContent; }),
        groups: Array.prototype.map.call(document.querySelectorAll('.liner-disc-group'), function (g) {
          var ol = g.querySelector('.liner-disc-tracks');
          return {
            tracks: g.querySelectorAll('.liner-track').length,
            cols: getComputedStyle(ol).gridTemplateColumns.split(' ').filter(function (t) { return parseFloat(t) > 0.5; }).length,
            numbers: Array.prototype.map.call(g.querySelectorAll('.liner-track-no'), function (x) { return x.textContent; }),
            names: Array.prototype.map.call(g.querySelectorAll('.liner-track-name'), function (x) { return x.textContent; }),
          };
        }),
        numbers: Array.prototype.map.call(document.querySelectorAll('#linerTracks .liner-track-no'), function (x) { return x.textContent; }),
        names: Array.prototype.map.call(document.querySelectorAll('#linerTracks .liner-track-name'), function (x) { return x.textContent; }),
        trackCount: document.querySelectorAll('#linerTracks .liner-track').length,
        scrollW: scroll.scrollWidth,
        clientW: scroll.clientWidth,
        linerRight: document.getElementById('linerPanel').getBoundingClientRect().right,
      },
    };
  };
  window.__plRun = async function (names) {
    var out = {};
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      window.EchosExtras.openLiner(albums[name]);
      await sleep(140);
      out[name] = measure();
    }
    return out;
  };
  window.__plOpen = async function (name) {
    window.EchosExtras.openLiner(albums[name]);
    await sleep(180);
    return true;
  };
  window.__plAlbum = function (name) { return albums[name]; };
  return true;
})()`);

/* ------------------------------------------------------- assertions -------- */
function checkScenario(name, m, expect) {
  const tag = '[' + name + ' @' + m.viewport.w + 'x' + m.viewport.h + '] ';
  const count = Number(m.factCount);
  const auto = Math.max(1, Math.floor(m.factsClientW / 96));
  const expCols = Math.max(1, Math.min(auto, count));
  const rest = count % expCols;
  const expSpan = rest ? expCols - rest : 0;

  check(m.cols === expCols, tag + 'facts grid columns = ' + expCols + ' (auto ' + auto + ', count ' + count + ')', 'got ' + m.cols + ' cols, width ' + m.factsClientW + 'px');
  check(m.gap === '0px', tag + 'facts grid gap is 0', m.gap);
  check(m.bg === 'rgba(0, 0, 0, 0)' || m.bg === 'transparent', tag + 'facts wrapper has no filled background', m.bg);
  check(m.borders === '1px 0px 0px 1px', tag + 'facts wrapper draws only top/left edges', m.borders);
  check(m.cellBorders === '0px 1px 1px 0px', tag + 'fact cell draws only right/bottom hairlines', m.cellBorders);

  if (expSpan) {
    check(!m.fillHidden && m.fillDisplay !== 'none', tag + 'merged filler visible (rest ' + rest + ' of ' + expCols + ' cols)', 'hidden=' + m.fillHidden + ' display=' + m.fillDisplay);
    check(m.fillSpan === 'span ' + expSpan, tag + 'filler spans ' + expSpan + ' leftover columns', m.fillSpan);
    const contentRight = m.gridRight;
    check(Math.abs(m.fillRight - contentRight) <= 1.5, tag + 'filler reaches the grid right edge (no exposed empty cells)', 'fillR=' + m.fillRight.toFixed(1) + ' gridR=' + contentRight.toFixed(1));
    const expW = (expSpan / expCols) * (contentRight - m.gridLeft - 1);
    check(Math.abs(m.fillW - expW) <= 3, tag + 'filler width matches ' + expSpan + ' columns', 'fillW=' + m.fillW.toFixed(1) + ' exp~' + expW.toFixed(1));
    check(m.fillH > 20, tag + 'filler has the row height', 'h=' + m.fillH.toFixed(1));
    check(/repeating-linear-gradient/.test(m.fillPattern) && !/rgb\(/.test(m.fillPattern.split('repeating-linear-gradient')[0]), tag + 'filler background is diagonal hatch (not a solid fill)', m.fillPattern.slice(0, 140));
  } else {
    check(m.fillHidden || m.fillDisplay === 'none', tag + 'no filler when the last row is full', 'hidden=' + m.fillHidden + ' display=' + m.fillDisplay);
    check(m.fillDisplay === 'none', tag + 'hidden filler is display:none', m.fillDisplay);
  }

  const ov = m.overflow;
  check(ov.scrollW <= ov.clientW + 1, tag + 'liner scroll has no horizontal overflow', ov.scrollW + ' vs ' + ov.clientW);
  check(ov.docScrollW <= ov.docClientW + 1, tag + 'page has no horizontal overflow', ov.docScrollW + ' vs ' + ov.docClientW);
  check(ov.factsScrollW <= ov.factsClientW + 1, tag + 'facts grid does not overflow itself', ov.factsScrollW + ' vs ' + ov.factsClientW);
  check(m.liner.linerRight <= m.viewport.w + 1, tag + 'liner panel stays inside the viewport', m.liner.linerRight.toFixed(1) + ' vs ' + m.viewport.w);

  const L = m.liner;
  check(L.trackCount === expect.tracks, tag + 'track row count ' + expect.tracks, L.trackCount);
  if (expect.multi) {
    check(L.multi && L.display === 'block', tag + 'multi-disc list is block with is-multi', 'multi=' + L.multi + ' display=' + L.display);
    check(JSON.stringify(L.discs) === JSON.stringify(expect.discs), tag + 'disc headings ' + JSON.stringify(expect.discs), JSON.stringify(L.discs));
    check(L.groups.length === expect.groups.length, tag + 'disc group count ' + expect.groups.length, L.groups.length);
    expect.groups.forEach((g, gi) => {
      const got = L.groups[gi] || { tracks: -1, cols: -1, numbers: [], names: [] };
      check(got.tracks === g.tracks, tag + 'Disc ' + (gi + 1) + ' has ' + g.tracks + ' tracks', got.tracks);
      check(got.cols === g.cols, tag + 'Disc ' + (gi + 1) + ' track grid cols = ' + g.cols, got.cols);
      check(JSON.stringify(got.numbers) === JSON.stringify(g.numbers), tag + 'Disc ' + (gi + 1) + ' track numbers ' + JSON.stringify(g.numbers), JSON.stringify(got.numbers));
      check(JSON.stringify(got.names) === JSON.stringify(g.names), tag + 'Disc ' + (gi + 1) + ' track names in order', JSON.stringify(got.names));
    });
  } else {
    check(!L.multi && L.display === 'grid', tag + 'single-disc list stays the flat grid', 'multi=' + L.multi + ' display=' + L.display);
    check(L.discs.length === 0 && L.groups.length === 0, tag + 'single disc has no Disc heading/group', L.discs.join(','));
    check(JSON.stringify(L.numbers) === JSON.stringify(expect.numbers), tag + 'track numbers ' + JSON.stringify(expect.numbers), JSON.stringify(L.numbers));
  }
}

/* ----------------------------------------------------------- wide run ----- */
const wideNames = ['five', 'six', 'seven', 'multi7', 'multi5', 'single'];
const wide = await evaluate('window.__plRun(' + JSON.stringify(wideNames) + ')');

const fiveTracks = ['01', '02', '03', '04', '05'];
checkScenario('five', wide.five, { tracks: 5, multi: false, numbers: fiveTracks });
checkScenario('six', wide.six, { tracks: 5, multi: false, numbers: fiveTracks });
checkScenario('seven', wide.seven, { tracks: 5, multi: false, numbers: fiveTracks });
checkScenario('multi7', wide.multi7, {
  tracks: 7, multi: true, discs: ['Disc 1', 'Disc 2'],
  groups: [
    { tracks: 5, cols: 2, numbers: fiveTracks, names: ['Track D1-1', 'Track D1-2', 'Track D1-3', 'Track D1-4', 'Track D1-5'] },
    { tracks: 2, cols: 2, numbers: ['01', '02'], names: ['Track D2-1', 'Track D2-2'] },
  ],
});
checkScenario('multi5', wide.multi5, {
  tracks: 5, multi: true, discs: ['Disc 1', 'Disc 2'],
  groups: [
    { tracks: 3, cols: 2, numbers: ['01', '02', '03'], names: ['Track D1-1', 'Track D1-2', 'Track D1-3'] },
    { tracks: 2, cols: 2, numbers: ['01', '02'], names: ['Track D2-1', 'Track D2-2'] },
  ],
});
checkScenario('single', wide.single, { tracks: 4, multi: false, numbers: ['01', '02', '03', '04'] });

/* wide screenshots */
await evaluate("window.__plOpen('seven')");
await shot('wide-seven-facts');
await evaluate("window.__plOpen('multi7')");
await shot('wide-multi7-facts');

/* ---------------------------------------------------------- narrow run ----- */
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
await sleep(300);
const narrowNames = ['six', 'seven', 'multi7', 'multi5', 'single'];
const narrow = await evaluate('window.__plRun(' + JSON.stringify(narrowNames) + ')');
checkScenario('six', narrow.six, { tracks: 5, multi: false, numbers: fiveTracks });
checkScenario('seven', narrow.seven, { tracks: 5, multi: false, numbers: fiveTracks });
checkScenario('multi7', narrow.multi7, {
  tracks: 7, multi: true, discs: ['Disc 1', 'Disc 2'],
  groups: [
    { tracks: 5, cols: 1, numbers: fiveTracks, names: ['Track D1-1', 'Track D1-2', 'Track D1-3', 'Track D1-4', 'Track D1-5'] },
    { tracks: 2, cols: 1, numbers: ['01', '02'], names: ['Track D2-1', 'Track D2-2'] },
  ],
});
checkScenario('multi5', narrow.multi5, {
  tracks: 5, multi: true, discs: ['Disc 1', 'Disc 2'],
  groups: [
    { tracks: 3, cols: 1, numbers: ['01', '02', '03'], names: ['Track D1-1', 'Track D1-2', 'Track D1-3'] },
    { tracks: 2, cols: 1, numbers: ['01', '02'], names: ['Track D2-1', 'Track D2-2'] },
  ],
});
checkScenario('single', narrow.single, { tracks: 4, multi: false, numbers: ['01', '02', '03', '04'] });
await evaluate("window.__plOpen('multi7')");
await shot('narrow-multi7-facts');
await evaluate("window.__plOpen('seven')");
await shot('narrow-seven-facts');

/* --------------------------------------------------- booklet-tags colour --- */
await send('Emulation.clearDeviceMetricsOverride');
const booklet = await evaluate(`(async function () {
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  window.EchosExtras.closeLiner();
  await sleep(500);
  var slot = document.querySelector('.slot');
  if (!slot) return { error: 'no slot' };
  slot.click();
  for (var i = 0; i < 80; i++) {
    if (document.querySelector('.booklet-tags')) break;
    await sleep(100);
  }
  var el = document.querySelector('.booklet-tags');
  if (!el) return { error: 'no .booklet-tags rendered', inspectLayer: !!document.querySelector('.inspect-layer') };
  var read = function () {
    var cs = getComputedStyle(el);
    return { color: cs.color, theme: document.documentElement.dataset.theme };
  };
  var expectedG = function (expr) {
    var s = document.createElement('span');
    s.style.cssText = 'position:absolute;visibility:hidden;color:' + expr;
    el.parentNode.appendChild(s);
    var c = getComputedStyle(s).color;
    s.remove();
    return c;
  };
  var probe = function () {
    var cs = getComputedStyle(el);
    return {
      color: cs.color,
      theme: document.documentElement.dataset.theme,
      pText: cs.getPropertyValue('--p-text').trim(),
      ink: cs.getPropertyValue('--ink').trim(),
      expectedPText: expectedG('color-mix(in srgb, var(--p-text, #241e1a) 62%, transparent)'),
      expectedInk: expectedG('color-mix(in srgb, var(--ink) 62%, transparent)'),
    };
  };
  var prev = document.documentElement.dataset.theme || 'day';
  var day = probe();
  document.documentElement.dataset.theme = 'night';
  await sleep(150);
  var night = probe();
  document.documentElement.dataset.theme = prev;
  await sleep(150);
  var restored = probe();
  return { text: el.textContent, day: day, night: night, restored: restored, inspectCase: !!document.querySelector('.inspect-case') };
})()`);
console.log('booklet: ' + JSON.stringify(booklet));
if (booklet && !booklet.error) {
  check(booklet.day.color === booklet.night.color, 'booklet-tags colour identical in day and night', booklet.day.color + ' vs ' + booklet.night.color);
  check(booklet.day.color === booklet.day.expectedPText, 'booklet-tags colour is color-mix(--p-text 62%)', booklet.day.color + ' vs ' + booklet.day.expectedPText);
  check(booklet.day.color !== booklet.day.expectedInk, 'booklet-tags no longer follows --ink (theme ink would differ)', booklet.day.color + ' vs ink-mix ' + booklet.day.expectedInk);
  check(booklet.night.color === booklet.night.expectedPText, 'night: booklet-tags still follows --p-text', booklet.night.color + ' vs ' + booklet.night.expectedPText);
  check(booklet.day.ink !== booklet.night.ink, 'theme switch really changes --ink', booklet.day.ink + ' vs ' + booklet.night.ink);
  check(booklet.day.pText === booklet.night.pText && !!booklet.day.pText, 'palette --p-text stays fixed across themes', booklet.day.pText);
} else {
  check(false, 'booklet-tags probe ran', booklet && booklet.error);
}

/* --------------------------------------------------------------- report ----- */
writeFileSync(join(SHOTS, 'report.json'), JSON.stringify({ wide, narrow, booklet, results }, null, 2));
console.log('\n' + (failures ? 'FAILURES: ' + failures : 'ALL PASS') + ' (' + results.length + ' checks)');
try { ws.close(); } catch (err) { /* ignore */ }
if (browser) {
  try { browser.kill(); } catch (err) { /* ignore */ }
} else {
  /* external browser: closing the browser drops the socket before a reply
     arrives, so never await it unboundedly */
  try { await Promise.race([send('Browser.close'), sleep(700)]); } catch (err) { /* ignore */ }
  try { ws.close(); } catch (err) { /* ignore */ }
}
process.exit(failures ? 1 : 0);
