#!/usr/bin/env node
/**
 * Echos v1.1.3 multi-disc smoke test (task-12)
 *
 * Drives the LIVE preview page (default http://127.0.0.1:4173/) inside the
 * running agent browser (ego-lite CDP endpoint from browser.json) and checks
 * the multi-disc behaviours end to end against the real seed albums:
 *   SWAG II (284075851, 2 discs: 23 + 21 tracks) and "I'm OK" (15196, 1 disc).
 *
 * Audio is stubbed through window.resolveAudioUrl -> a 2 s data:audio/wav URI so
 * every track ends quickly and onAudioEnded triggers the real auto-advance logic.
 *
 * Run: node echos/tools/multidisc-smoke.mjs [--url=http://127.0.0.1:4173/] [--headed]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const urlArg = process.argv.find((a) => a.startsWith('--url='));
const PREVIEW = (urlArg && urlArg.slice(6)) || 'http://127.0.0.1:4173/';
const FRAMES = path.resolve(ROOT, '..', '.tmp-frames');

const MULTI_ID = 284075851;
const SINGLE_ID = 15196;
const DISC2_FIRST = 23;   /* SWAG II disc 2 first track index */
const DISC1_LAST = 22;    /* SWAG II disc 1 last track index */
const MULTI_LAST = 43;    /* SWAG II last track index */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------------------------ CDP plumbing */
let ws = null;
let cdpSessionId = null;
let msgId = 0;
const pending = new Map();
const pageErrors = [];
const consoleErrors = [];

function send(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    try {
      const payload = { id, method, params: params || {} };
      if (cdpSessionId) payload.sessionId = cdpSessionId;
      ws.send(JSON.stringify(payload));
    } catch (err) {
      pending.delete(id);
      reject(err);
    }
  });
}

function onCdpMessage(ev) {
  let m;
  try { m = JSON.parse(ev.data); } catch (err) { return; }
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error.message || JSON.stringify(m.error)));
    else p.resolve(m.result);
    return;
  }
  if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params && m.params.exceptionDetails;
    const desc = (d && d.exception && (d.exception.description || d.exception.value)) || (d && d.text) || 'unknown exception';
    pageErrors.push({ desc: String(desc).slice(0, 400), line: d && d.lineNumber });
  }
  if (m.method === 'Runtime.consoleAPICalled' && m.params && m.params.type === 'error') {
    const text = (m.params.args || []).map((a) => (a.value != null ? a.value : (a.description || a.type))).join(' ');
    consoleErrors.push(String(text).slice(0, 400));
  }
}

function openSocket(url) {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(url);
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
}

function sendWithTimeout(method, params, timeoutMs) {
  return Promise.race([
    send(method, params),
    sleep(timeoutMs || 45000).then(() => { throw new Error('CDP timeout: ' + method); })
  ]);
}

async function evaluate(expression, timeoutMs) {
  const r = await sendWithTimeout('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
  }, timeoutMs || 45000);
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    const desc = d.exception && (d.exception.description || d.exception.value);
    throw new Error('page evaluation failed: ' + (desc || d.text) + '\n--- expression head ---\n' + expression.slice(0, 400));
  }
  return r.result ? r.result.value : undefined;
}

async function pollPage(expr, timeoutMs, label, intervalMs = 100) {
  const started = Date.now();
  let lastErr = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const v = await evaluate(expr, 10000);
      if (v) return v;
      lastErr = null;
    } catch (err) {
      lastErr = err;
    }
    await sleep(intervalMs);
  }
  throw new Error('timeout after ' + timeoutMs + 'ms waiting for ' + (label || expr) + (lastErr ? ' (' + lastErr.message + ')' : ''));
}

function resolveRunningCdp() {
  const local = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Local');
  const infoFile = path.join(local, 'ego-lite-linux', 'browser.json');
  try {
    const info = JSON.parse(fs.readFileSync(infoFile, 'utf8'));
    if (info && info.wsUrl) return { wsUrl: info.wsUrl, httpBase: 'http://127.0.0.1:' + info.port };
  } catch (err) { /* ignore */ }
  return null;
}

/* ------------------------------------------------------------------ reporting */
const results = [];
let failed = 0;
function check(name, cond, detail) {
  const ok = !!cond;
  results.push({ name, ok, detail: detail === undefined ? null : detail });
  if (!ok) failed++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''));
}

async function screenshot(name) {
  try {
    const r = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.mkdirSync(FRAMES, { recursive: true });
    const p = path.join(FRAMES, name);
    fs.writeFileSync(p, Buffer.from(r.data, 'base64'));
    console.log('Screenshot: ' + p);
  } catch (err) {
    console.log('Screenshot failed (' + name + '): ' + err.message);
  }
}

/* ------------------------------------------------------------------ page helpers */
/* Installs a 2 s data-URI WAV resolver so track ends are quick and deterministic. */
const INSTALL_AUDIO_STUB = `(() => {
  if (!window.__smokeWavUrl) {
    const rate = 8000, secs = 2.0, n = Math.round(rate * secs);
    const buf = new ArrayBuffer(44 + n * 2);
    const dv = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    w(36, 'data'); dv.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.round(Math.sin(2 * Math.PI * 330 * i / rate) * 0.2 * 32767), true);
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    window.__smokeWavUrl = 'data:audio/wav;base64,' + btoa(bin);
  }
  window.__smokeResolveCalls = [];
  window.resolveAudioUrl = function (songId, skip) {
    window.__smokeResolveCalls.push(String(songId));
    return Promise.resolve({ url: window.__smokeWavUrl, source: 'smoke', quality: 'standard', trial: false });
  };
  return true;
})()`;

async function waitBoot() {
  await pollPage("(document.querySelector('#app') && document.querySelector('#app').dataset.boot) === 'ready'", 30000, 'app boot ready', 150);
  await pollPage("typeof getAlbum === 'function' && !!getAlbum(" + MULTI_ID + ") && scene === 'shelf'", 15000, 'shelf scene ready', 150);
  await sleep(700);
}

async function reload(installStub) {
  await send('Page.navigate', { url: PREVIEW });
  await waitBoot();
  if (installStub) await evaluate(INSTALL_AUDIO_STUB, 15000);
}

const READ_PLAYER = `(() => ({
  scene: scene, state: player.state, isPlaying: player.isPlaying, albumId: player.albumId,
  disc: player.disc, trackIndex: player.trackIndex, discOnDeck: player.discOnDeck,
  deckActive: player.deckActive, gen: player.gen, duration: player.duration,
  clock: elapsedNow(), busy: busy, locked: inspect.locked,
  page: inspect.page, selectedDisc: inspect.selectedDisc, discOut: inspect.discOut,
  albumIdInspect: inspect.albumId, inspectOpen: inspect.open,
  auto: state.autoChangeDisc === true,
  btn: (() => { const b = document.getElementById('autoDiscBtn'); if (!b) return null; return {
    hidden: b.hidden, pressed: b.getAttribute('aria-pressed'), on: b.classList.contains('is-on'),
    disabled: b.disabled, icon: !!(b.querySelector('svg')), rect: (() => { const r = b.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })()
  }; })(),
  panel: (() => {
    const rows = Array.from(document.querySelectorAll('#panelTracks > li'));
    const tracks = rows.filter((li) => li.classList.contains('track-item'));
    return {
      rows: rows.length, tracks: tracks.length,
      heads: rows.filter((li) => li.classList.contains('panel-disc-item')).map((li) => (li.querySelector('.panel-disc-head') || li).textContent.trim()),
      discCounts: tracks.reduce((acc, li) => { const d = li.getAttribute('data-disc') || '?'; acc[d] = (acc[d] || 0) + 1; return acc; }, {}),
      current: (() => { const cur = document.querySelector('#panelTracks .track-item.is-active'); return cur ? cur.dataset.itemIndex : null; })(),
      visible: dom.infoPanel.classList.contains('is-visible'),
      firstHeadBeforeFirstTrack: rows.length > 0 && rows[0].classList.contains('panel-disc-item') && rows[1] && rows[1].classList.contains('track-item')
    };
  })(),
  audioSrc: (() => { try { return String(AUDIO.currentSrc || AUDIO.src || '').slice(0, 24); } catch (err) { return 'ERR'; } })(),
  elapsedTicker: typeof tickRaf === 'number' ? tickRaf : null
}))()`;

const SNAPSHOT = `(() => {
  const p = ${READ_PLAYER};
  p.storageAuto = (() => { try { const s = JSON.parse(localStorage.getItem('echos.v2') || '{}'); return s.autoChangeDisc === true; } catch (err) { return 'ERR'; } })();
  p.store = (() => { try { const s = JSON.parse(localStorage.getItem('echos.v2') || '{}'); return { autoChangeDisc: s.autoChangeDisc === true }; } catch (err) { return null; } })();
  return p;
})()`;

async function waitPlaying(expr, timeoutMs, label) {
  return pollPage("(() => { const p = " + READ_PLAYER + "; return (" + expr + ") ? p : null; })()", timeoutMs, label, 120);
}

/* ------------------------------------------------------------------ main */
async function main() {
  const running = resolveRunningCdp();
  if (!running) throw new Error('no running agent browser (browser.json not found)');
  await openSocket(running.wsUrl);
  ws.addEventListener('message', onCdpMessage);
  const created = await send('Target.createTarget', { url: 'about:blank', background: true, newWindow: true });
  const targetId = created.targetId;
  const attached = await send('Target.attachToTarget', { targetId, flatten: true });
  cdpSessionId = attached.sessionId;
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  let originalAuto = false;
  try {
    console.log('Preview: ' + PREVIEW + '  (attached to ' + running.httpBase + ', new background window, closed after run)');
    await send('Page.navigate', { url: PREVIEW });
    await waitBoot();
    originalAuto = await evaluate("state.autoChangeDisc === true");
    console.log('Original state.autoChangeDisc = ' + originalAuto);
    await evaluate(INSTALL_AUDIO_STUB, 15000);

    /* ---------------- 1. inspecting a multi-disc album: inspect stage only --------- */
    await evaluate("openInspect(" + MULTI_ID + ", {})");
    await pollPage("scene === 'inspect' && Number(inspect.albumId) === " + MULTI_ID + " && busy === false", 12000, 'openInspect SWAG II');
    await sleep(600);
    let s = await evaluate(SNAPSHOT);
    check('1a inspect stage: track panel is hidden (track list belongs to the playing page)',
      s.panel.visible === false, { visible: s.panel.visible });
    check('1b auto button hidden before any playback', s.btn && s.btn.hidden === true, s.btn);
    await screenshot('audio-multidisc-inspect.png');
    check('1c inspect page for disc 1 is page 0', s.page === 0 && s.selectedDisc === 1, { page: s.page, selectedDisc: s.selectedDisc });

    /* ---------------- 2. Play from inspect starts the top disc (disc 1) ----------- */
    await evaluate("playFromInspect()");
    s = await waitPlaying("p.deckActive && p.discOnDeck && p.state === 'playing' && Number(p.albumId) === " + MULTI_ID + " && p.trackIndex === 0", 20000, 'playing disc 1 track 0');
    check('2a playFromInspect starts disc 1 track 0', s.disc === 1 && s.trackIndex === 0 && s.discOnDeck === true, { disc: s.disc, trackIndex: s.trackIndex });
    check('2b auto button visible only on multi-disc playback (icon injected)',
      s.btn && s.btn.hidden === false && s.btn.icon === true && s.btn.pressed === 'false' && s.btn.on === false,
      s.btn);
    await sleep(350);
    s = await evaluate(SNAPSHOT);
    check('2c playing page panel: Disc 1 + Disc 2 headings, 44 tracks in 23/21 groups',
      s.panel.visible === true && s.panel.heads.length === 2 && /Disc\s*1/i.test(s.panel.heads[0]) && /Disc\s*2/i.test(s.panel.heads[1]) &&
      s.panel.tracks === 44 && s.panel.discCounts['1'] === 23 && s.panel.discCounts['2'] === 21 && s.panel.firstHeadBeforeFirstTrack,
      { visible: s.panel.visible, heads: s.panel.heads, tracks: s.panel.tracks, discCounts: s.panel.discCounts });
    check('2d playing page panel highlights the current track (track 0)', String(s.panel.current) === '0', { current: s.panel.current });
    await screenshot('audio-multidisc-panel.png');
    await screenshot('audio-multidisc-playing.png');

    /* ---------------- 3. toggle auto-change-disc: state + aria + localStorage ----- */
    await evaluate("document.getElementById('autoDiscBtn').click()");
    await sleep(250);
    s = await evaluate(SNAPSHOT);
    check('3a toggle ON: state.autoChangeDisc, aria-pressed=true, is-on class, persisted',
      s.auto === true && s.btn.pressed === 'true' && s.btn.on === true && s.storageAuto === true,
      { auto: s.auto, btn: s.btn, storageAuto: s.storageAuto });
    await screenshot('audio-multidisc-auto-on.png');

    /* ---------------- 4. auto swap at the end of disc 1 --------------------------- */
    await evaluate("switchTrack(" + DISC1_LAST + ")");
    await waitPlaying("p.state === 'playing' && p.trackIndex === " + DISC1_LAST + " && p.disc === 1", 10000, 'disc 1 last track playing');
    const tSwap = Date.now();
    await pollPage("(() => { const p = " + READ_PLAYER + "; return p.disc === 2 && p.trackIndex === " + DISC2_FIRST + " && p.state === 'playing' && Number(p.albumId) === " + MULTI_ID + " ? p : null; })()", 25000, 'auto swap to disc 2 track 23', 140);
    const swapMs = Date.now() - tSwap;
    await sleep(500);
    s = await evaluate(SNAPSHOT);
    check('4a autoChangeDisc ON: end of disc 1 -> disc 2 first track playing',
      s.disc === 2 && s.trackIndex === DISC2_FIRST && s.state === 'playing' && s.discOnDeck === true && String(s.albumId) === String(MULTI_ID),
      { disc: s.disc, trackIndex: s.trackIndex, state: s.state, swapMs: swapMs });
    check('4b case page follows the new disc (page 1, selectedDisc 2)',
      s.page === 1 && s.selectedDisc === 2, { page: s.page, selectedDisc: s.selectedDisc });
    check('4c swap finished clean: not busy, not locked, ticker/audio running',
      s.busy === false && s.locked === false && s.isPlaying === true && s.elapsedTicker !== null,
      { busy: s.busy, locked: s.locked, isPlaying: s.isPlaying, ticker: s.elapsedTicker });
    check('4d panel highlights the new track row', String(s.panel.current) === String(DISC2_FIRST), { current: s.panel.current });
    await screenshot('audio-multidisc-after-swap.png');

    /* ---------------- 5. last disc end with auto ON -> wraps to disc 1 ----------- */
    await evaluate("switchTrack(" + MULTI_LAST + ")");
    await waitPlaying("p.state === 'playing' && p.trackIndex === " + MULTI_LAST + " && p.disc === 2", 10000, 'last track of last disc playing');
    await evaluate("nextTrackAuto()");
    await pollPage("(() => { const p = " + READ_PLAYER + "; return p.disc === 1 && p.trackIndex === 0 && p.state === 'playing' ? p : null; })()", 25000, 'last disc wraps to disc 1 track 0', 140);
    s = await evaluate(SNAPSHOT);
    check('5a autoChangeDisc ON: last disc last track -> wraps to disc 1 first track',
      s.disc === 1 && s.trackIndex === 0 && s.state === 'playing' && s.page === 0 && s.selectedDisc === 1,
      { disc: s.disc, trackIndex: s.trackIndex, page: s.page, selectedDisc: s.selectedDisc });

    /* ---------------- 6. prevTrack stays on the current disc and wraps ----------- */
    await evaluate("switchTrack(0)");
    await waitPlaying("p.state === 'playing' && p.trackIndex === 0 && p.disc === 1", 10000, 'disc 1 track 0 playing');
    await evaluate("prevTrack()");
    s = await waitPlaying("p.state === 'playing' && p.trackIndex === " + DISC1_LAST + " && p.disc === 1", 10000, 'prevTrack wraps to disc 1 last track');
    check('6a prevTrack from disc 1 track 0 wraps to disc 1 last track (no disc swap)',
      s.disc === 1 && s.trackIndex === DISC1_LAST && s.page === 0, { disc: s.disc, trackIndex: s.trackIndex, page: s.page });
    await evaluate("prevTrack()");
    s = await waitPlaying("p.state === 'playing' && p.trackIndex === 21 && p.disc === 1", 10000, 'prevTrack to disc 1 track 21');
    check('6b prevTrack goes back one track on the same disc', s.disc === 1 && s.trackIndex === 21, { disc: s.disc, trackIndex: s.trackIndex });

    /* ---------------- 7. auto OFF: disc end stays on disc and wraps to its start -- */
    await evaluate("document.getElementById('autoDiscBtn').click()");
    await sleep(200);
    s = await evaluate(SNAPSHOT);
    check('7a toggle OFF: aria-pressed=false, is-on removed, persisted false',
      s.auto === false && s.btn.pressed === 'false' && s.btn.on === false && s.storageAuto === false,
      { auto: s.auto, btn: s.btn, storageAuto: s.storageAuto });
    await evaluate("switchTrack(0)");
    await waitPlaying("p.state === 'playing' && p.trackIndex === 0 && p.disc === 1", 10000, 'disc 1 track 0 playing for OFF test');
    await evaluate("switchTrack(" + DISC1_LAST + ")");
    await waitPlaying("p.state === 'playing' && p.trackIndex === " + DISC1_LAST + " && p.disc === 1", 10000, 'disc 1 last track playing for OFF test');
    const tOff = Date.now();
    await pollPage("(() => { const p = " + READ_PLAYER + "; return p.trackIndex === 0 && p.disc === 1 && p.state === 'playing' ? p : null; })()", 15000, 'auto OFF wrap to disc 1 track 0', 140);
    s = await evaluate(SNAPSHOT);
    check('7b autoChangeDisc OFF: end of disc 1 -> disc 1 first track (no swap)',
      s.disc === 1 && s.trackIndex === 0 && s.page === 0 && s.state === 'playing', { disc: s.disc, trackIndex: s.trackIndex, ms: Date.now() - tOff });

    /* ---------------- 8. panel cross-disc click -> swap; same-disc click -> switch */
    await sleep(200);
    await evaluate("document.querySelector('#panelTracks .panel-track[data-track-index=\"" + DISC2_FIRST + "\"]').click()");
    await pollPage("(() => { const p = " + READ_PLAYER + "; return p.disc === 2 && p.trackIndex === " + DISC2_FIRST + " && p.state === 'playing' ? p : null; })()", 25000, 'panel cross-disc click swap', 140);
    s = await evaluate(SNAPSHOT);
    check('8a panel click on a track on the other disc swaps the deck disc and plays it',
      s.disc === 2 && s.trackIndex === DISC2_FIRST && s.state === 'playing' && s.page === 1, { disc: s.disc, trackIndex: s.trackIndex, page: s.page });
    await evaluate("document.querySelector('#panelTracks .panel-track[data-track-index=\"" + (DISC2_FIRST + 1) + "\"]').click()");
    s = await waitPlaying("p.state === 'playing' && p.trackIndex === " + (DISC2_FIRST + 1) + " && p.disc === 2", 10000, 'same-disc panel click');
    check('8b panel click on the same disc switches track without a disc swap', s.disc === 2 && s.trackIndex === DISC2_FIRST + 1, { disc: s.disc, trackIndex: s.trackIndex });

    /* ---------------- 9. persistence across reload + restored button state ------- */
    await evaluate("document.getElementById('autoDiscBtn').click()");   /* back ON (was OFF after 7a) */
    await sleep(250);
    await reload(true);
    s = await evaluate(SNAPSHOT);
    check('9a autoChangeDisc persisted across reload', s.auto === true && s.storageAuto === true, { auto: s.auto, storageAuto: s.storageAuto });
    await evaluate("openInspect(" + MULTI_ID + ", {})");
    await pollPage("scene === 'inspect' && Number(inspect.albumId) === " + MULTI_ID + " && busy === false", 12000, 'inspect after reload');
    await sleep(400);
    await evaluate("playFromInspect()");
    s = await waitPlaying("p.deckActive && p.discOnDeck && p.state === 'playing' && Number(p.albumId) === " + MULTI_ID + " && p.trackIndex === 0", 20000, 'playing after reload');
    check('9b after reload: multi-disc button visible with restored is-on/aria-pressed=true',
      s.btn && s.btn.hidden === false && s.btn.on === true && s.btn.pressed === 'true' && s.auto === true, s.btn);

    /* ---------------- 10. single-disc album: no headings, button hidden ---------- */
    await reload(true);   /* state.autoChangeDisc stays true in storage */
    await evaluate("openInspect(" + SINGLE_ID + ", {})");
    await pollPage("scene === 'inspect' && Number(inspect.albumId) === " + SINGLE_ID + " && busy === false", 12000, 'openInspect single-disc album');
    await sleep(500);
    await evaluate("playFromInspect()");
    s = await waitPlaying("p.deckActive && p.discOnDeck && p.state === 'playing' && Number(p.albumId) === " + SINGLE_ID + " && p.trackIndex === 0", 20000, 'single-disc playback');
    check('10a single-disc playing page: no Disc headings, all 12 tracks in one group',
      s.panel.visible === true && s.panel.heads.length === 0 && s.panel.tracks === 12 && s.panel.discCounts['1'] === 12,
      { visible: s.panel.visible, heads: s.panel.heads, tracks: s.panel.tracks, discCounts: s.panel.discCounts });
    check('10b single-disc playback: auto button stays hidden even with autoChangeDisc=true',
      s.btn && s.btn.hidden === true && s.disc === 1, { btn: s.btn, disc: s.disc });

    /* ---------------- 11. inspect Play takes the disc on top of the case --------- */
    await reload(true);
    await evaluate("openInspect(" + MULTI_ID + ", {})");
    await pollPage("scene === 'inspect' && Number(inspect.albumId) === " + MULTI_ID + " && busy === false", 12000, 'inspect for top-disc play');
    await evaluate("(async () => { await caseEnsureDiscOnTop(getAlbum(" + MULTI_ID + "), 2); return true; })()");
    await pollPage("inspect.page === 1 && inspect.selectedDisc === 2 && busy === false && inspect.locked === false", 8000, 'case flipped to disc 2 page');
    await sleep(300);
    await evaluate("playFromInspect()");
    s = await waitPlaying("p.deckActive && p.discOnDeck && p.state === 'playing' && Number(p.albumId) === " + MULTI_ID, 22000, 'playing from top disc (disc 2)');
    check('11a Play from inspect with disc 2 on top starts at disc 2 first track',
      s.disc === 2 && s.trackIndex === DISC2_FIRST && s.page === 1, { disc: s.disc, trackIndex: s.trackIndex, page: s.page });

    /* ---------------- 12. graceful when the auto button is absent / title-free --- */
    s = await evaluate(SNAPSHOT);
    check('12a auto button has no title attribute and is non-zero sized',
      await evaluate("(() => { const b = document.getElementById('autoDiscBtn'); return !!b && !b.hasAttribute('title') && b.getBoundingClientRect().width > 0; })()") === true,
      s.btn);
  } catch (err) {
    console.error('SMOKE ERROR: ' + (err && err.stack || err));
    failed = Math.max(failed, 1);
  } finally {
    try {
      await evaluate("(() => { try { if (typeof state !== 'undefined') { state.autoChangeDisc = " + (originalAuto === true) + "; if (typeof saveState === 'function') saveState(); } } catch (err) {} try { if (typeof stopPlaybackCore === 'function') stopPlaybackCore(); } catch (err) {} try { if (typeof AUDIO !== 'undefined' && AUDIO) AUDIO.pause(); } catch (err) {} return true; })()", 8000);
    } catch (err) { /* ignore */ }
    if (targetId) {
      try { await sendWithTimeout('Target.closeTarget', { targetId }, 5000); } catch (err) { /* ignore */ }
    }
    console.log('\n--- summary ---');
    console.log('passed ' + (results.length - failed) + '/' + results.length);
    if (pageErrors.length) console.log('page errors: ' + JSON.stringify(pageErrors, null, 1));
    if (consoleErrors.length) console.log('console errors: ' + JSON.stringify(consoleErrors.slice(0, 10), null, 1));
    if (!pageErrors.length && !consoleErrors.length) console.log('page/console errors: none');
    if (ws) { try { ws.close(); } catch (err) { /* ignore */ } }
    process.exit(failed ? 1 : 0);
  }
}

main().catch((err) => {
  console.error('SMOKE FAILED: ' + (err && err.stack || err));
  process.exit(2);
});
