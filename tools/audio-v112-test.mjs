#!/usr/bin/env node
/**
 * Echos v1.1.2 audio suite verification (task-8)
 *
 * Spins up a tiny mock backend + static server for the page, attaches to the
 * running agent browser's CDP endpoint (or launches headless Edge/Chrome with
 * --launch) and checks three things end to end:
 *   A. the player-panel right-hand track list groups multi-disc albums under
 *      per-disc headings (and keeps single-disc / legacy albums unchanged);
 *   B. the next track is prefetched into its own cache entry during the final
 *      five seconds (or after a seek into that window), and real playback
 *      advances seamlessly without re-resolving (B7/B8 use the mock WAVs);
 *   C. failures are quiet and bounded: fallback to the next source, and one
 *      failed attempt per track with no retry loop.
 *
 * Run: node echos/tools/audio-v112-test.mjs [--launch] [--headed]
 */
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HEADED = process.argv.includes('--headed');
const FORCE_LAUNCH = process.argv.includes('--launch');
const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------------------------ mock backend */
const audioCalls = [];
const seenRequests = [];

const WAV_RATE = 8000;
function wavSeconds(id) {
  if (/^long/.test(id)) return 10;
  if (/^(t\d|slow\d|bad\d|nope\d|s\d|st\d|ev\d|o\d)/.test(id)) return 6;
  return 4;
}
function makeWav(seconds, freq = 330) {
  const count = Math.round(seconds * WAV_RATE);
  const buf = Buffer.alloc(44 + count * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + count * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(WAV_RATE, 24);
  buf.writeUInt32LE(WAV_RATE * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) {
    const sample = Math.sin((2 * Math.PI * freq * i) / WAV_RATE) * 0.25;
    buf.writeInt16LE(Math.round(sample * 32767), 44 + i * 2);
  }
  return buf;
}
const wavCache = new Map();
function wavFor(id) {
  if (!wavCache.has(id)) wavCache.set(id, makeWav(wavSeconds(id), 220 + (id.charCodeAt(id.length - 1) % 5) * 60));
  return wavCache.get(id);
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
  res.end(body);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = decodeURIComponent(u.pathname);
    seenRequests.push(p);

    if (p === '/api/health') return json(res, 200, { ok: true, service: 'echos-audio-mock' });
    if (p === '/api/netease/login/status') return json(res, 200, { loggedIn: false, profile: null, verified: false });
    if (p === '/api/community/admin') return json(res, 200, { admin: false });
    if (p === '/api/recommendations') return json(res, 200, { recommendations: [], today: '2026-12-19' });
    if (p === '/api/changelog') return json(res, 200, { entries: [] });
    if (p === '/api/community/stats') return json(res, 200, { stats: {}, total: 0, items: [] });

    if (p === '/api/netease/audio-url') {
      const id = u.searchParams.get('id') || '';
      const skip = (u.searchParams.get('skip') || '').split(',').filter(Boolean);
      audioCalls.push({ id, skip: skip.slice(), at: Date.now() });
      if (/^slow/.test(id)) await sleep(400);
      if (/^bad/.test(id)) {
        if (!skip.includes('broken-src')) {
          return json(res, 200, { url: '/mock-audio/broken.wav', source: 'broken-src', quality: 'standard', trial: false });
        }
        if (!skip.includes('broken-src2')) {
          return json(res, 200, { url: '/mock-audio/broken2.wav', source: 'broken-src2', quality: 'standard', trial: false });
        }
        return json(res, 200, { url: '/mock-audio/' + id + '.wav', source: 'good-src', quality: 'standard', trial: false });
      }
      if (/^nope/.test(id)) {
        return json(res, 200, { url: '/mock-audio/broken.wav', source: 'broken-' + skip.length, quality: 'standard', trial: false });
      }
      return json(res, 200, { url: '/mock-audio/' + id + '.wav', source: 'mock-public', quality: 'standard', trial: false });
    }

    if (p.startsWith('/mock-audio/')) {
      const id = path.basename(p, '.wav');
      if (/^broken/.test(id)) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
        return;
      }
      const body = wavFor(id);
      const range = req.headers.range;
      const baseHeaders = { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        let start = m && m[1] ? parseInt(m[1], 10) : 0;
        let end = m && m[2] ? parseInt(m[2], 10) : body.length - 1;
        if (!m) { start = 0; end = body.length - 1; }
        if (isNaN(start) || start < 0) start = 0;
        if (isNaN(end) || end >= body.length) end = body.length - 1;
        if (start > end) { res.writeHead(416, { 'Content-Range': 'bytes */' + body.length }); res.end(); return; }
        res.writeHead(206, Object.assign({}, baseHeaders, {
          'Content-Range': 'bytes ' + start + '-' + end + '/' + body.length,
          'Content-Length': end - start + 1
        }));
        if (req.method === 'HEAD') res.end(); else res.end(body.subarray(start, end + 1));
        return;
      }
      res.writeHead(200, Object.assign({}, baseHeaders, { 'Content-Length': body.length }));
      if (req.method === 'HEAD') res.end(); else res.end(body);
      return;
    }

    if (p.startsWith('/api/')) return json(res, 200, {});

    let rel = p === '/' ? '/index.html' : p;
    const full = path.join(ROOT, rel);
    if (!full.startsWith(ROOT)) { res.writeHead(404); res.end(); return; }
    fs.readFile(full, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found: ' + rel);
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(data);
    });
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('mock error: ' + (err && err.message));
  }
});

/* ------------------------------------------------------------------ CDP glue */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function fetchJson(url, opts) {
  return fetch(url, opts).then((r) => r.json());
}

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
    pageErrors.push({ desc: String(desc), url: d && d.url, line: d && d.lineNumber });
  }
  if (m.method === 'Runtime.consoleAPICalled' && m.params && m.params.type === 'error') {
    const text = (m.params.args || []).map((a) => (a.value != null ? a.value : (a.description || a.type))).join(' ');
    consoleErrors.push(String(text));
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
    throw new Error('page evaluation failed: ' + (desc || d.text) + '\n--- expression head ---\n' + expression.slice(0, 300));
  }
  return r.result ? r.result.value : undefined;
}

async function pollPage(expr, timeoutMs, label, intervalMs = 80) {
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

/* ------------------------------------------------------------------ page setup */
const PAGE_SETUP = `(() => {
  const PAL = {
    name: 'Test Palette', nameEn: 'Test Palette', bg: '#221E1A', text: '#F2EDE3', accent: '#E39B67',
    alt: '#6F5E47', glow: 'rgba(227,155,103,.36)', swatch: ['#221E1A', '#E39B67', '#6F5E47', '#F2EDE3'], focal: '50% 50%'
  };
  const A = {};
  window.__at = A;
  A.sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  A.make = function (id, tracks) {
    const album = normalizeAlbum(
      { id: id, name: 'Test Album ' + id, artist: 'Test Artist', releaseYear: 2024, description: 'Test album for audio suite', palette: PAL, tracks: tracks },
      { id: id, isSeed: false, catalog: 'ECH-TEST', addedAt: Date.now() }
    );
    registerRecommendationAlbum(album);
    return album;
  };
  A.albums = {
    multi: A.make('test-multi', [
      { id: 't1', disc: 1, no: 1, name: 'D1 Track 1', durationMs: 6000 },
      { id: 't2', disc: 1, no: 2, name: 'D1 Track 2', durationMs: 6000 },
      { id: 't3', disc: 2, no: 1, name: 'D2 Track 1', durationMs: 6000 },
      { id: 't4', disc: 2, no: 2, name: 'D2 Track 2', durationMs: 6000 }
    ]),
    single: A.make('test-single', [
      { id: 's1', no: 1, name: 'Single One', durationMs: 6000 },
      { id: 's2', no: 2, name: 'Single Two', durationMs: 6000 },
      { id: 's3', no: 3, name: 'Single Three', durationMs: 6000 }
    ]),
    old: A.make('test-old', [
      { id: 'o1', no: 1, name: 'Old One', durationMs: 6000 },
      { id: 'o2', no: 2, name: 'Old Two', durationMs: 6000 }
    ]),
    state: A.make('test-state', [
      { id: 'st1', no: 1, name: 'St 1', durationMs: 6000 },
      { id: 'st2', no: 2, name: 'St 2', durationMs: 6000 },
      { id: 'st3', no: 3, name: 'St 3', durationMs: 6000 }
    ]),
    slow: A.make('test-slow', [
      { id: 'slow1', no: 1, name: 'Slow 1', durationMs: 6000 },
      { id: 'slow2', no: 2, name: 'Slow 2', durationMs: 6000 },
      { id: 'slow3', no: 3, name: 'Slow 3', durationMs: 6000 }
    ]),
    bad: A.make('test-bad', [
      { id: 'bad1', no: 1, name: 'Bad 1', durationMs: 6000 },
      { id: 'bad2', no: 2, name: 'Bad 2', durationMs: 6000 }
    ]),
    nope: A.make('test-nope', [
      { id: 'nope1', no: 1, name: 'Nope 1', durationMs: 6000 },
      { id: 'nope2', no: 2, name: 'Nope 2', durationMs: 6000 }
    ]),
    /* B7 auto-advance runs with the default state (autoChangeDisc off): at a
       disc's last track playback loops back to that disc's first track, so the
       linear t1 -> t2 -> t3 walk below must stay on one disc. Cross-disc
       auto-change is covered by the multi-disc e2e tool instead. */
    e2e: A.make('test-e2e', [
      { id: 't1', disc: 1, no: 1, name: 'E2E 1', durationMs: 6000 },
      { id: 't2', disc: 1, no: 2, name: 'E2E 2', durationMs: 6000 },
      { id: 't3', disc: 1, no: 3, name: 'E2E 3', durationMs: 6000 }
    ])
  };

  /* instrumentation: resolver calls, media events, auto-advance, scrollIntoView */
  A.resolves = [];
  A.events = [];
  A.autos = [];
  A.scrolls = [];
  A.origResolve = window.resolveAudioUrl;
  window.resolveAudioUrl = function (songId, skip) {
    A.resolves.push({ id: String(songId), skip: Array.from(skip || []), t: performance.now(), gen: player.gen });
    return A.origResolve(songId, skip);
  };
  ['ended', 'playing', 'pause', 'error'].forEach(function (type) {
    document.addEventListener(type, function (e) {
      const el = e.target;
      if (!el || el.tagName !== 'AUDIO') return;
      const src = String(el.currentSrc || el.src || '');
      A.events.push({ type: type, t: performance.now(), src: src.split('/').pop(), rs: el.readyState });
    }, true);
  });
  A.origNextAuto = window.nextTrackAuto;
  window.nextTrackAuto = function () {
    const album = getAlbum(player.albumId);
    const len = album && album.tracks ? album.tracks.length : 0;
    const nextIndex = len ? (player.trackIndex + 1) % len : player.trackIndex + 1;
    const key = audioCacheKey(player.albumId, nextIndex);
    const cache = audioCache.get(key);
    A.autos.push({
      t: performance.now(), from: player.trackIndex, key: key,
      cacheUrl: !!(cache && cache.url), cacheRs: cache && cache.el ? cache.el.readyState : -1,
      ct: Number(AUDIO.currentTime.toFixed(3)), rs: AUDIO.readyState,
      src: String(AUDIO.currentSrc || AUDIO.src || '').split('/').pop()
    });
    return A.origNextAuto.apply(this, arguments);
  };
  A.wrappedSwitch = window.switchTrack;
  const origScroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function (opts) {
    A.scrolls.push({ idx: this.getAttribute ? this.getAttribute('data-item-index') : null, opts: opts });
  };
  A.clearLogs = function () { A.resolves.length = 0; A.events.length = 0; A.autos.length = 0; };
  A.resetPlayer = function () {
    stopTicker();
    try { AUDIO.pause(); } catch (e) { /* ignore */ }
    player.gen++;
    player.isPlaying = false;
    player.ready = false;
    player.state = 'paused';
    player.engine = 'none';
    player.deckActive = false;
    player.discOnDeck = false;
    player.albumId = null;
    player.trackIndex = 0;
    player.disc = 1;
    player.deckRx = 16;
    player.deckRy = -18;
    player.clockBase = 0;
    player.clockStart = 0;
    player.duration = 0;
    player.source = '';
    player.skipSources = [];
    player.error = '';
    player.preview = false;
    resetNextTrackPrefetch();
  };
  A.clearTestCache = function () {
    Array.from(audioCache.keys()).forEach(function (k) {
      if (k.indexOf('test-') === 0) clearAudioEntry(k);
    });
  };
  A.fakeState = function (albumId, trackIndex, duration, clockBase, gen) {
    A.resetPlayer();
    player.gen = gen;
    player.albumId = albumId;
    player.trackIndex = trackIndex;
    player.deckActive = true;
    player.discOnDeck = true;
    player.state = 'playing';
    player.isPlaying = true;
    player.engine = 'real';
    player.duration = duration;
    player.clockBase = clockBase;
    player.clockStart = performance.now();
  };
  A.poll = async function (fn, timeoutMs, intervalMs) {
    const started = performance.now();
    while (performance.now() - started < (timeoutMs || 5000)) {
      if (fn()) return true;
      await A.sleep(intervalMs || 40);
    }
    return false;
  };
  return true;
})()`;

/* ------------------------------------------------------------------ tests */
const results = [];
let currentName = '';
async function test(name, fn) {
  currentName = name;
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Date.now() - started, detail });
    console.log('  ok   ' + name + ' (' + (Date.now() - started) + 'ms)');
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - started, error: err && err.message ? err.message : String(err) });
    console.log('  FAIL ' + name);
    console.log('       ' + String(err && err.stack ? err.stack : err).split('\n').slice(0, 6).join('\n       '));
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}
function assertEqual(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error((msg || 'values differ') + ': expected ' + e + ' but got ' + a);
}

async function resolveRunningCdp() {
  if (FORCE_LAUNCH) return null;
  const candidates = [];
  if (process.env.ECHOS_TEST_CDP) candidates.push(process.env.ECHOS_TEST_CDP);
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const infoFile = path.join(local, 'ego-lite-linux', 'browser.json');
  if (fs.existsSync(infoFile)) {
    try {
      const info = JSON.parse(fs.readFileSync(infoFile, 'utf8'));
      if (info && info.port) candidates.push('http://127.0.0.1:' + info.port);
    } catch (err) { /* ignore */ }
  }
  for (const base of candidates) {
    try {
      const clean = base.replace(/\/$/, '');
      const version = await fetchJson(clean + '/json/version');
      if (version && version.webSocketDebuggerUrl) return { httpBase: clean, wsUrl: version.webSocketDebuggerUrl };
    } catch (err) { /* try next */ }
  }
  return null;
}

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const httpPort = server.address().port;
  const baseUrl = 'http://127.0.0.1:' + httpPort + '/';
  console.log('Mock backend: ' + baseUrl);

  let exitCode = 0;
  let edge = null;
  let profileDir = null;
  let shared = false;
  let targetId = null;
  try {
    const running = await resolveRunningCdp();
    if (running) {
      shared = true;
      console.log('Browser: attaching to running CDP endpoint ' + running.httpBase + ' (one background tab, closed after the run)');
      await openSocket(running.wsUrl);
      ws.addEventListener('message', onCdpMessage);
      const created = await send('Target.createTarget', { url: 'about:blank', background: true, newWindow: true });
      targetId = created.targetId;
      const attached = await send('Target.attachToTarget', { targetId, flatten: true });
      cdpSessionId = attached.sessionId;
      await send('Runtime.enable');
      await send('Page.enable');
      await send('Page.navigate', { url: baseUrl });
    } else {
      const browser = BROWSERS.find((p) => fs.existsSync(p));
      if (!browser) throw new Error('No Edge/Chrome executable found at: ' + BROWSERS.join(', '));
      const cdpPort = await freePort();
      profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'echos-audio-v112-'));
      console.log('Browser: ' + browser + (HEADED ? ' (headed)' : ' (headless)'));

      const args = [
        '--no-first-run', '--no-default-browser-check', '--disable-extensions',
        '--autoplay-policy=no-user-gesture-required', '--mute-audio',
        '--remote-debugging-port=' + cdpPort, '--remote-allow-origins=*',
        '--user-data-dir=' + profileDir,
        '--window-size=1440,900',
        'about:blank'
      ];
      if (!HEADED) args.unshift('--headless=new');
      edge = spawn(browser, args, { stdio: 'ignore', windowsHide: true });
      let version = null;
      for (let i = 0; i < 80 && !version; i++) {
        try { version = await fetchJson('http://127.0.0.1:' + cdpPort + '/json/version'); } catch (err) { await sleep(150); }
      }
      if (!version) throw new Error('CDP endpoint did not come up on port ' + cdpPort);
      const tab = await fetchJson('http://127.0.0.1:' + cdpPort + '/json/new', { method: 'PUT' });
      await openSocket(tab.webSocketDebuggerUrl);
      ws.addEventListener('message', onCdpMessage);
      await send('Runtime.enable');
      await send('Page.enable');
      await send('Page.navigate', { url: baseUrl });
    }
    await pollPage("(document.querySelector('#app') && document.querySelector('#app').dataset.boot) === 'ready'", 30000, 'app boot ready', 150);
    console.log('App booted.');

    await evaluate(PAGE_SETUP, 15000);
    const setupInfo = await evaluate(`(() => {
      const A = window.__at;
      return {
        albums: Object.keys(A.albums),
        wrapperWorks: window.switchTrack !== A.wrappedSwitch,
        nextAutoWrapped: window.nextTrackAuto !== A.origNextAuto,
        resolveWrapped: window.resolveAudioUrl !== A.origResolve,
        globals: { player: typeof player, audioCache: typeof audioCache, nextPrefetch: typeof nextPrefetch, resetNextTrackPrefetch: typeof resetNextTrackPrefetch }
      };
    })()`);
    console.log('Setup: ' + JSON.stringify(setupInfo));

    /* ---------------- A. right-hand track list grouping ---------------- */
    await test('A1 multi-disc panel: Disc headings + per-disc numbering', async () => {
      const rows = await evaluate(`(() => {
        hidePanel();
        renderPanel(window.__at.albums.multi);
        return Array.from(dom.panelTracks.children).map(function (li) {
          const btn = li.querySelector('.panel-track');
          return {
            cls: li.className,
            disc: li.getAttribute('data-disc'),
            idx: li.getAttribute('data-item-index'),
            trackIdx: btn ? btn.getAttribute('data-track-index') : null,
            no: li.querySelector('.track-no') ? li.querySelector('.track-no').textContent : null,
            name: li.querySelector('.track-name') ? li.querySelector('.track-name').textContent : null,
            dur: li.querySelector('.track-dur') ? li.querySelector('.track-dur').textContent : null,
            head: li.querySelector('.panel-disc-head') ? li.querySelector('.panel-disc-head').textContent : null
          };
        });
      })()`);
      assertEqual(rows.map((r) => r.cls), ['panel-disc-item', 'track-item', 'track-item', 'panel-disc-item', 'track-item', 'track-item'], 'row classes (top-level)');
      assertEqual(rows.map((r) => r.head), ['Disc 1', null, null, 'Disc 2', null, null], 'disc headings');
      const tracks = rows.filter((r) => r.cls === 'track-item');
      assertEqual(tracks.map((r) => r.idx), ['0', '1', '2', '3'], 'album index mapping');
      assertEqual(tracks.map((r) => r.trackIdx), ['0', '1', '2', '3'], 'data-track-index mapping');
      assertEqual(tracks.map((r) => r.disc), ['1', '1', '2', '2'], 'disc markers on track rows');
      assertEqual(tracks.map((r) => r.no), ['01', '02', '01', '02'], 'per-disc numbering, not 01..04');
      assertEqual(tracks.map((r) => r.name), ['D1 Track 1', 'D1 Track 2', 'D2 Track 1', 'D2 Track 2'], 'track names');
      assertEqual(tracks.map((r) => r.dur), ['0:06', '0:06', '0:06', '0:06'], 'durations');
      const headings = rows.filter((r) => r.cls === 'panel-disc-item');
      assertEqual(headings.map((r) => r.disc), ['1', '2'], 'heading disc order');
      return { rows: rows.length, tracks: tracks.length };
    });

    await test('A2 single-disc + old data: no headings, numbering unchanged', async () => {
      const single = await evaluate(`(() => {
        renderPanel(window.__at.albums.single);
        return Array.from(dom.panelTracks.children).map(function (li) {
          return { cls: li.className, no: li.querySelector('.track-no') ? li.querySelector('.track-no').textContent : null };
        });
      })()`);
      assertEqual(single.map((r) => r.cls), ['track-item', 'track-item', 'track-item'], 'single disc row classes');
      assertEqual(single.map((r) => r.no), ['01', '02', '03'], 'single disc numbering');
      const old = await evaluate(`(() => {
        renderPanel(window.__at.albums.old);
        return Array.from(dom.panelTracks.children).map(function (li) {
          return { cls: li.className, no: li.querySelector('.track-no') ? li.querySelector('.track-no').textContent : null };
        });
      })()`);
      assertEqual(old.map((r) => r.cls), ['track-item', 'track-item'], 'old data (no disc) row classes');
      assertEqual(old.map((r) => r.no), ['01', '02'], 'old data numbering');
      return { single: single.length, old: old.length };
    });

    await test('A3 raw tracks missing `no` fall back to per-disc ordinal', async () => {
      const rows = await evaluate(`(() => {
        const A = window.__at;
        renderPanel({
          id: 'raw-fallback',
          name: 'Raw Fallback', artist: 'Raw Artist', releaseYear: 2020, description: 'raw',
          palette: A.albums.multi.palette,
          tracks: [
            { id: 'r1', disc: 2, name: 'Disc2 First', durationMs: 1000 },
            { id: 'r2', disc: 1, name: 'Disc1 First', durationMs: 1000 },
            { id: 'r3', disc: 1, name: 'Disc1 Second', durationMs: 1000 },
            { id: 'r4', disc: 2, name: 'Disc2 Second', durationMs: 1000 }
          ]
        });
        return Array.from(dom.panelTracks.children).map(function (li) {
          return {
            cls: li.className,
            head: li.querySelector('.panel-disc-head') ? li.querySelector('.panel-disc-head').textContent : null,
            no: li.querySelector('.track-no') ? li.querySelector('.track-no').textContent : null,
            name: li.querySelector('.track-name') ? li.querySelector('.track-name').textContent : null
          };
        });
      })()`);
      assertEqual(rows.map((r) => r.cls), ['panel-disc-item', 'track-item', 'track-item', 'panel-disc-item', 'track-item', 'track-item'], 'fallback row order (sorted by disc)');
      const tracks = rows.filter((r) => r.cls === 'track-item');
      assertEqual(tracks.map((r) => r.no), ['01', '02', '01', '02'], 'per-disc fallback numbering');
      assertEqual(tracks.map((r) => r.name), ['Disc1 First', 'Disc1 Second', 'Disc2 First', 'Disc2 Second'], 'fallback track order');
      return { rows: rows.length };
    });

    await test('B1 syncPlayerUI highlights by data-item-index in grouped list', async () => {
      const r = await evaluate(`(async () => {
        const A = window.__at;
        hidePanel();
        renderPanel(A.albums.multi);
        dom.infoPanel.classList.add('is-visible');
        A.resetPlayer();
        scene = 'playing';
        player.deckActive = true; player.discOnDeck = true;
        player.albumId = 'test-multi'; player.trackIndex = 2; player.state = 'playing'; player.isPlaying = true;
        A.scrolls.length = 0;
        syncPlayerUI();
        const active = Array.from(dom.panelTracks.querySelectorAll('.is-active')).map(function (li) { return li.getAttribute('data-item-index'); });
        const paused0 = Array.from(dom.panelTracks.querySelectorAll('.is-paused')).map(function (li) { return li.getAttribute('data-item-index'); });
        const scroll1 = A.scrolls.map(function (s) { return { idx: s.idx, block: s.opts && s.opts.block }; });
        player.state = 'paused'; player.isPlaying = false;
        syncPlayerUI();
        const active2 = Array.from(dom.panelTracks.querySelectorAll('.is-active')).map(function (li) { return li.getAttribute('data-item-index'); });
        const paused2 = Array.from(dom.panelTracks.querySelectorAll('.is-paused')).map(function (li) { return li.getAttribute('data-item-index'); });
        const headingsState = dom.panelTracks.querySelectorAll('.panel-disc-item.is-active, .panel-disc-item.is-paused').length;
        A.resetPlayer();
        scene = 'shelf';
        hidePanel();
        return { active: active, paused0: paused0, scroll1: scroll1, active2: active2, paused2: paused2, headingsState: headingsState };
      })()`);
      assertEqual(r.active, ['2'], 'only album index 2 is active (two rows share the Disc2/01 label)');
      assertEqual(r.paused0, [], 'playing state is not marked paused');
      assertEqual(r.scroll1.length >= 1, true, 'active row is scrolled into view');
      assertEqual(r.scroll1[0].idx, '2', 'scrolled row is album index 2');
      assertEqual(r.scroll1[0].block, 'nearest', 'scrollIntoView block');
      assertEqual(r.active2, ['2'], 'paused row stays active');
      assertEqual(r.paused2, ['2'], 'paused row marked is-paused');
      assertEqual(r.headingsState, 0, 'heading rows never receive active/paused state');
      return r;
    });

    await test('A4 clicking a panel row still maps to the album track index', async () => {
      const r = await evaluate(`(async () => {
        const A = window.__at;
        const realSwitch = window.switchTrack;
        const calls = [];
        window.switchTrack = function (index, opts) { calls.push({ index: index, auto: !!(opts && opts.auto) }); return Promise.resolve({ ok: true }); };
        try {
          A.resetPlayer();
          renderPanel(A.albums.multi);
          dom.infoPanel.classList.add('is-visible');
          scene = 'playing';
          player.deckActive = true; player.discOnDeck = true;
          player.albumId = 'test-multi'; player.trackIndex = 0; player.state = 'playing'; player.isPlaying = true;
          const btn3 = dom.panelTracks.querySelector('.panel-track[data-track-index="3"]');
          btn3.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          await A.sleep(30);
          return { calls: calls.slice() };
        } finally {
          window.switchTrack = realSwitch;
          A.resetPlayer();
          scene = 'shelf';
          hidePanel();
        }
      })()`);
      assertEqual(r.calls, [{ index: 3, auto: false }], 'clicking Disc2 Track2 calls switchTrack(3, {auto:false})');
      return r;
    });

    await test('A5 disc heading styles come from styles.css inside the visible panel', async () => {
      const r = await evaluate(`(() => {
        hidePanel();
        renderPanel(window.__at.albums.multi);
        dom.infoPanel.classList.add('is-visible');
        const head = dom.panelTracks.querySelector('.panel-disc-head');
        const item = dom.panelTracks.querySelector('.panel-disc-item');
        const cs = getComputedStyle(head);
        const csItem = getComputedStyle(item);
        const after = getComputedStyle(head, '::after');
        const out = {
          itemDisplay: csItem.display,
          itemListStyle: csItem.listStyleType,
          itemPointerEvents: csItem.pointerEvents,
          headDisplay: cs.display,
          headTransform: cs.textTransform,
          headFontSize: cs.fontSize,
          headLetterSpacing: cs.letterSpacing,
          afterContent: after.content,
          afterHeight: after.height
        };
        hidePanel();
        return out;
      })()`);
      assertEqual(r.itemDisplay, 'list-item', 'heading row keeps list-item box');
      assertEqual(r.itemListStyle, 'none', 'heading row has no bullet');
      assertEqual(r.itemPointerEvents, 'none', 'heading row is not clickable');
      assertEqual(r.headDisplay, 'flex', 'heading uses flex row');
      assertEqual(r.headTransform, 'uppercase', 'heading is uppercase');
      assertEqual(r.headFontSize, '8px', 'heading mono size');
      assert(r.afterContent && r.afterContent !== 'none', 'heading draws the trailing rule via ::after');
      return r;
    });

    /* ---------------- B. prefetch state machine ---------------- */
    await test('B2 no prefetch before the final 5 seconds', async () => {
      const r = await evaluate(`(async () => {
        const A = window.__at;
        A.clearTestCache(); A.clearLogs();
        A.fakeState('test-state', 0, 10, 4.7, 600); /* remaining ~5.3s */
        maybePrefetchNextTrack();
        await A.sleep(150);
        const e = audioCache.get('test-state|1');
        return { state: nextPrefetch.state, key: nextPrefetch.key, resolves: A.resolves.length, hasEntry: !!e };
      })()`);
      assertEqual(r.state, 'idle', 'state idle before window');
      assertEqual(r.resolves, 0, 'no resolver call before window');
      assertEqual(r.hasEntry, false, 'no next entry before window');
      return r;
    });

    await test('B3 final 5 seconds: resolve once, preload into next cache entry, ready', async () => {
      const r = await evaluate(`(async () => {
        const A = window.__at;
        A.clearTestCache(); A.clearLogs();
        A.fakeState('test-state', 0, 10, 5.2, 601); /* remaining ~4.8s */
        maybePrefetchNextTrack();
        const immediate = { state: nextPrefetch.state, gen: nextPrefetch.gen, key: nextPrefetch.key };
        await A.poll(function () { return nextPrefetch.state === 'ready' || nextPrefetch.state === 'failed'; }, 5000, 30);
        const entry = audioCache.get('test-state|1');
        const first = {
          state: nextPrefetch.state,
          gen: nextPrefetch.gen,
          key: nextPrefetch.key,
          url: entry ? entry.url : null,
          source: entry ? entry.source : null,
          readyState: entry && entry.el ? entry.el.readyState : -1,
          resolves: A.resolves.map(function (x) { return x.id; })
        };
        for (let k = 0; k < 8; k++) maybePrefetchNextTrack();
        await A.sleep(200);
        return {
          immediate: immediate,
          first: first,
          afterCalls: {
            state: nextPrefetch.state,
            resolveCount: A.resolves.filter(function (x) { return x.id === 'st2'; }).length,
            url: entry ? entry.url : null
          }
        };
      })()`);
      assertEqual(r.immediate.state, 'loading', 'state goes loading synchronously on trigger');
      assertEqual(r.immediate.key, 'test-state|1', 'next cache key is test-state|1');
      assertEqual(r.first.state, 'ready', 'prefetch reaches ready');
      assertEqual(String(r.first.url).endsWith('/mock-audio/st2.wav'), true, 'entry.url points at the next track');
      assertEqual(r.first.source, 'mock-public', 'entry.source recorded');
      assert(r.first.readyState >= 2, 'prefetched element is buffered (readyState ' + r.first.readyState + ')');
      assertEqual(r.first.resolves, ['st2'], 'resolver called exactly once for next track');
      assertEqual(r.afterCalls.state, 'ready', 'state stays ready');
      assertEqual(r.afterCalls.resolveCount, 1, 'repeated helper calls do not re-resolve');
      return r;
    });

    await test('B4 last track: no prefetch beyond album end', async () => {
      const r = await evaluate(`(async () => {
        const A = window.__at;
        A.clearTestCache(); A.clearLogs();
        A.fakeState('test-state', 2, 6, 5.5, 602);
        maybePrefetchNextTrack();
        await A.sleep(250);
        return { state: nextPrefetch.state, resolves: A.resolves.length, keys: Array.from(audioCache.keys()) };
      })()`);
      assertEqual(r.state, 'idle', 'no prefetch state for last track');
      assertEqual(r.resolves, 0, 'no resolver call for last track');
      return r;
    });

    await test('B5 in-flight prefetch is reset/aborted by stopAudioHard (gen change)', async () => {
      const r = await evaluate(`(async () => {
        const A = window.__at;
        A.clearTestCache(); A.clearLogs();
        A.fakeState('test-slow', 0, 6, 2.0, 603);
        maybePrefetchNextTrack();
        await A.sleep(70);
        const mid = { state: nextPrefetch.state, resolves: A.resolves.map(function (x) { return x.id; }) };
        stopAudioHard();
        const afterStop = { state: nextPrefetch.state, gen: nextPrefetch.gen, key: nextPrefetch.key };
        await A.sleep(900);
        const entry = audioCache.get('test-slow|1');
        return {
          mid: mid,
          afterStop: afterStop,
          after: {
            state: nextPrefetch.state,
            entryUrl: entry ? entry.url : null,
            entrySrc: entry && entry.el ? entry.el.getAttribute('src') : null,
            resolves: A.resolves.map(function (x) { return x.id; })
          }
        };
      })()`);
      assertEqual(r.mid.state, 'loading', 'slow resolve leaves state loading');
      assertEqual(r.mid.resolves, ['slow2'], 'slow resolve requested');
      assertEqual(r.afterStop.state, 'idle', 'stopAudioHard resets prefetch state');
      assertEqual(r.afterStop.gen, -1, 'stopAudioHard clears prefetch gen');
      assertEqual(r.afterStop.key, '', 'stopAudioHard clears prefetch key');
      assertEqual(r.after.state, 'idle', 'aborted in-flight result is ignored');
      assert(!r.after.entryUrl, 'aborted prefetch does not publish entry.url (got ' + r.after.entryUrl + ')');
      assert(!r.after.entrySrc, 'aborted prefetch does not touch element src (got ' + r.after.entrySrc + ')');
      return r;
    });

    await test('B6 acquiring the next entry protects the currently playing entry', async () => {
      const r = await evaluate(`(async () => {
        const A = window.__at;
        A.resetPlayer(); A.clearTestCache(); A.clearLogs();
        for (let k = 0; k < 4; k++) {
          const e = acquireAudioEntry('test-evict|' + k);
          e.url = '/mock-audio/ev' + k + '.wav';
        }
        const cur = acquireAudioEntry('test-state|0');
        cur.url = '/mock-audio/st1.wav';
        touchAudioEntry(cur);
        AUDIO = cur.el;
        A.fakeState('test-state', 0, 10, 5.3, 604);
        maybePrefetchNextTrack();
        await A.poll(function () { return nextPrefetch.state === 'ready' || nextPrefetch.state === 'failed'; }, 5000, 30);
        const out = {
          state: nextPrefetch.state,
          size: audioCache.size,
          keys: Array.from(audioCache.keys()).sort(),
          hasCurrent: audioCache.has('test-state|0'),
          hasNext: audioCache.has('test-state|1'),
          audioIsCurrent: AUDIO === cur.el
        };
        A.resetPlayer();
        A.clearTestCache();
        return out;
      })()`);
      assertEqual(r.state, 'ready', 'prefetch still succeeds under cache pressure');
      assert(r.size <= 5, 'cache size within limit (' + r.size + ')');
      assertEqual(r.hasCurrent, true, 'current entry not evicted');
      assertEqual(r.hasNext, true, 'next entry present');
      assertEqual(r.audioIsCurrent, true, 'AUDIO still points at the playing entry');
      return r;
    });

    /* ---------------- B. real playback e2e ---------------- */
    await test('B7 real playback: prefetch during last 5s, seamless advance without re-resolve', async () => {
      const r = await evaluate(`(async () => {
        const A = window.__at;
        try { AUDIO.pause(); } catch (e) { /* ignore */ }
        A.resetPlayer();
        A.clearTestCache();
        A.clearLogs();
        hidePanel();
        renderPanel(A.albums.e2e);
        dom.infoPanel.classList.add('is-visible');
        scene = 'playing';
        player.gen = 700;
        player.albumId = 'test-e2e';
        player.trackIndex = 0;
        player.deckActive = true;
        player.discOnDeck = true;
        player.state = 'playing';
        player.isPlaying = false;
        player.ready = false;
        player.engine = 'none';
        player.duration = 6;
        player.clockBase = 0;
        player.clockStart = 0;
        player.source = '';
        player.skipSources = [];
        resetNextTrackPrefetch();
        const out = {};
        const prep = await prepareCurrentTrack(700, 'test-e2e', 0, [], false);
        out.prepOk = !!(prep && prep.ok);
        out.prepState = player.state;
        out.prepIsPlaying = player.isPlaying;
        /* wait until t1 is audibly playing */
        await A.poll(function () { return A.events.some(function (e) { return e.type === 'playing' && e.src === 't1.wav'; }); }, 4000, 25);
        out.t1Playing = A.events.some(function (e) { return e.type === 'playing' && e.src === 't1.wav'; });
        out.t1ElapsedAtStart = elapsedRaw();
        /* wait for auto-advance to t2 */
        await A.poll(function () { return player.trackIndex >= 1; }, 10000, 25);
        out.trackIndexAfterT1 = player.trackIndex;
        out.auto0 = A.autos[0] || null;
        await A.poll(function () { return A.events.some(function (e) { return e.type === 'playing' && e.src === 't2.wav'; }); }, 3000, 20);
        const t2play = A.events.find(function (e) { return e.type === 'playing' && e.src === 't2.wav'; });
        const c1 = audioCache.get('test-e2e|1');
        out.t2Playing = !!t2play;
        out.gap1 = t2play && out.auto0 ? t2play.t - out.auto0.t : null;
        out.audioIsCachedT2 = !!c1 && AUDIO === c1.el;
        out.t2Cache = c1 ? { url: c1.url, source: c1.source, rs: c1.el ? c1.el.readyState : -1, t: c1.t } : null;
        /* while t2 is still playing, t3 should get prefetched */
        await A.poll(function () { const e = audioCache.get('test-e2e|2'); return (e && e.url) || player.trackIndex > 1; }, 6000, 40);
        const c2 = audioCache.get('test-e2e|2');
        out.prefetchT3WhileT2 = player.trackIndex === 1 && !!(c2 && c2.url);
        out.t3Cache = c2 ? { url: c2.url, source: c2.source } : null;
        out.autoCountBeforeT2Ends = A.autos.length;
        /* wait for auto-advance to t3 */
        await A.poll(function () { return player.trackIndex >= 2; }, 10000, 25);
        out.trackIndexAfterT2 = player.trackIndex;
        out.auto1 = A.autos[1] || null;
        await A.poll(function () { return A.events.some(function (e) { return e.type === 'playing' && e.src === 't3.wav'; }); }, 3000, 20);
        const t3play = A.events.find(function (e) { return e.type === 'playing' && e.src === 't3.wav'; });
        const c2b = audioCache.get('test-e2e|2');
        out.t3Playing = !!t3play;
        out.gap2 = t3play && out.auto1 ? t3play.t - out.auto1.t : null;
        out.audioIsCachedT3 = !!c2b && AUDIO === c2b.el;
        out.genNow = player.gen;
        /* t3 is the last track: during its last 5s there must be no new resolve */
        await A.sleep(1700);
        out.t3StillPlaying = player.trackIndex === 2 && player.isPlaying;
        out.nextPrefetchOnLast = { state: nextPrefetch.state, key: nextPrefetch.key, gen: nextPrefetch.gen };
        out.cacheSize = audioCache.size;
        out.audioCacheKeys = Array.from(audioCache.keys()).sort();
        out.allCacheHaveUrl = Array.from(audioCache.values()).every(function (e) { return !!e.url; });
        out.resolves = A.resolves.map(function (x) { return { id: x.id, t: x.t, gen: x.gen, skip: x.skip }; });
        out.events = A.events.map(function (e) { return { type: e.type, src: e.src, t: e.t }; });
        out.autos = A.autos.map(function (a) { return { from: a.from, t: a.t, key: a.key, cacheUrl: a.cacheUrl, cacheRs: a.cacheRs, ct: a.ct, rs: a.rs, src: a.src }; });
        stopTicker();
        player.isPlaying = false;
        player.state = 'paused';
        try { AUDIO.pause(); } catch (e) { /* ignore */ }
        return out;
      })()`, 45000);
      assertEqual(r.prepOk, true, 'initial prepareCurrentTrack ok');
      assertEqual(r.t1Playing, true, 't1 plays via mock WAV');
      assertEqual(r.trackIndexAfterT1, 1, 'auto-advance to index 1');
      assert(r.t2Playing, 't2 emits playing event');
      assert(r.auto0, 'nextTrackAuto was called for t1 end');
      assertEqual(r.auto0.cacheUrl, true, 'next entry url was set before auto-advance');
      assert(r.auto0.cacheRs >= 2, 'next entry was buffered before auto-advance (readyState ' + r.auto0.cacheRs + ')');
      assert(r.gap1 != null && r.gap1 < 1000, 't1->t2 switch latency under 1s (got ' + r.gap1 + 'ms)');
      assertEqual(r.audioIsCachedT2, true, 'AUDIO is the preloaded t2 cache element');
      assertEqual(r.prefetchT3WhileT2, true, 't3 prefetched while t2 still playing');
      assert(r.t3Cache && String(r.t3Cache.url).endsWith('/mock-audio/t3.wav'), 't3 cache entry url set during t2');
      assertEqual(r.trackIndexAfterT2, 2, 'auto-advance to index 2');
      assert(r.t3Playing, 't3 emits playing event');
      assert(r.auto1, 'nextTrackAuto was called for t2 end');
      assertEqual(r.auto1.cacheUrl, true, 't3 entry url set before t2 auto-advance');
      assert(r.auto1.cacheRs >= 2, 't3 entry buffered before t2 auto-advance (readyState ' + r.auto1.cacheRs + ')');
      assert(r.gap2 != null && r.gap2 < 1000, 't2->t3 switch latency under 1s (got ' + r.gap2 + 'ms)');
      assertEqual(r.audioIsCachedT3, true, 'AUDIO is the preloaded t3 cache element');
      const count = (id) => r.resolves.filter((x) => x.id === id).length;
      assertEqual(count('t1'), 1, 't1 resolved exactly once');
      assertEqual(count('t2'), 1, 't2 resolved exactly once (prefetch only, no second resolve at switch)');
      assertEqual(count('t3'), 1, 't3 resolved exactly once (prefetch only, no second resolve at switch)');
      const t2Resolve = r.resolves.find((x) => x.id === 't2');
      const t3Resolve = r.resolves.find((x) => x.id === 't3');
      assert(t2Resolve.t < r.auto0.t, 't2 was resolved before t1 ended');
      assert(t3Resolve.t < r.auto1.t, 't3 was resolved before t2 ended');
      assertEqual(r.t3StillPlaying, true, 't3 still playing after extra 1.7s wait');
      assertEqual(r.nextPrefetchOnLast.state, 'idle', 'no prefetch state on last track');
      assertEqual(r.nextPrefetchOnLast.key, '', 'no prefetch key on last track');
      assert(r.cacheSize <= 5, 'audio cache within limit (' + r.cacheSize + ')');
      assertEqual(r.allCacheHaveUrl, true, 'every cache entry has a resolved url');
      console.log('  B7 metrics: ' + JSON.stringify({
        gapMs: [Math.round(r.gap1), Math.round(r.gap2)],
        endCurrentTime: [r.auto0.ct, r.auto1.ct],
        readyStateAtEnd: [r.auto0.cacheRs, r.auto1.cacheRs],
        resolveLeadMs: [Math.round(r.auto0.t - t2Resolve.t), Math.round(r.auto1.t - t3Resolve.t)]
      }));
      return {
        gap1: Math.round(r.gap1), gap2: Math.round(r.gap2),
        t2ResolveBeforeEndBy: Math.round(r.auto0.t - t2Resolve.t),
        t3ResolveBeforeEndBy: Math.round(r.auto1.t - t3Resolve.t),
        readyStates: [r.auto0.cacheRs, r.auto1.cacheRs],
        endCurrentTime: [r.auto0.ct, r.auto1.ct],
        endSrc: [r.auto0.src, r.auto1.src],
        cacheKeys: r.audioCacheKeys
      };
    });

    await test('B8 seeking into the final 5 seconds triggers the prefetch and seamless advance', async () => {
      const r = await evaluate(`(async () => {
        const A = window.__at;
        A.resetPlayer();
        A.clearTestCache();
        A.clearLogs();
        hidePanel();
        renderPanel(A.albums.state);
        dom.infoPanel.classList.add('is-visible');
        scene = 'playing';
        player.gen = 720;
        player.albumId = 'test-state';
        player.trackIndex = 0;
        player.deckActive = true;
        player.discOnDeck = true;
        player.state = 'playing';
        player.isPlaying = false;
        player.ready = false;
        player.engine = 'none';
        player.duration = 6;
        player.clockBase = 0;
        player.clockStart = 0;
        player.source = '';
        player.skipSources = [];
        resetNextTrackPrefetch();
        const prep = await prepareCurrentTrack(720, 'test-state', 0, [], false);
        await A.poll(function () { return A.events.some(function (e) { return e.type === 'playing' && e.src === 'st1.wav'; }); }, 4000, 25);
        const out = { prepOk: !!(prep && prep.ok) };
        out.stateBeforeSeek = nextPrefetch.state;
        out.resolvesBeforeSeek = A.resolves.length;
        /* seek to 4.4s of a 6s track -> 1.6s remaining, inside the final-5s window */
        seekTo(4.4);
        out.ctAfterSeek = Number(AUDIO.currentTime.toFixed(2));
        out.clockBaseAfterSeek = Number(player.clockBase.toFixed(2));
        await A.poll(function () { const e = audioCache.get('test-state|1'); return (e && e.url) || player.trackIndex > 0; }, 4000, 30);
        const c1 = audioCache.get('test-state|1');
        out.prefetchAfterSeek = { state: nextPrefetch.state, key: nextPrefetch.key, hasUrl: !!(c1 && c1.url), source: c1 ? c1.source : null, rs: c1 && c1.el ? c1.el.readyState : -1 };
        await A.poll(function () { return player.trackIndex >= 1; }, 6000, 20);
        const auto = A.autos[0] || null;
        out.trackIndexAfter = player.trackIndex;
        out.auto = auto ? { from: auto.from, key: auto.key, ct: auto.ct, cacheUrl: auto.cacheUrl, cacheRs: auto.cacheRs, src: auto.src } : null;
        await A.poll(function () { return A.events.some(function (e) { return e.type === 'playing' && e.src === 'st2.wav'; }); }, 3000, 20);
        const c2 = audioCache.get('test-state|1');
        out.st2Playing = A.events.some(function (e) { return e.type === 'playing' && e.src === 'st2.wav'; });
        out.audioIsCachedSt2 = !!c2 && AUDIO === c2.el;
        out.genChanged = player.gen !== 720;
        out.resolves = A.resolves.map(function (x) { return { id: x.id, t: x.t }; });
        stopTicker();
        player.isPlaying = false;
        player.state = 'paused';
        try { AUDIO.pause(); } catch (e) { /* ignore */ }
        return out;
      })()`, 20000);
      assertEqual(r.prepOk, true, 'initial prepareCurrentTrack ok');
      assertEqual(r.ctAfterSeek, 4.4, 'seek moved AUDIO.currentTime into the final window');
      assertEqual(r.clockBaseAfterSeek, 4.4, 'seek updated player.clockBase');
      assertEqual(r.prefetchAfterSeek.hasUrl, true, 'next entry url set after seeking into final 5s');
      assertEqual(r.prefetchAfterSeek.key, 'test-state|1', 'prefetch key is next track');
      assertEqual(r.trackIndexAfter, 1, 'auto-advanced to index 1 after the seek');
      assert(r.auto && r.auto.cacheUrl === true && r.auto.cacheRs >= 2, 'next track was buffered before auto-advance (rs ' + (r.auto ? r.auto.cacheRs : '-1') + ')');
      assert(r.auto && r.auto.ct > 5.8, 'auto-advance happened at the natural end of the track (currentTime ' + (r.auto ? r.auto.ct : '?') + ')');
      assertEqual(r.auto && r.auto.src, 'st1.wav', 'auto-advance source was the currently playing element');
      assertEqual(r.st2Playing, true, 'st2 emits playing event');
      assertEqual(r.audioIsCachedSt2, true, 'AUDIO switched to the preloaded st2 cache element');
      assertEqual(r.genChanged, true, 'switchTrack bumped generation');
      const count = (id) => r.resolves.filter((x) => x.id === id).length;
      assertEqual(count('st1'), 1, 'st1 resolved once');
      assertEqual(count('st2'), 1, 'st2 resolved once (prefetch only)');
      console.log('  B8 metrics: ' + JSON.stringify({
        ctAfterSeek: r.ctAfterSeek,
        autoCurrentTime: r.auto && r.auto.ct,
        autoCacheRs: r.auto && r.auto.cacheRs,
        prefetchState: r.prefetchAfterSeek && r.prefetchAfterSeek.state
      }));
      return r;
    });

    /* ---------------- C. failure handling ---------------- */
    await test('C1 failed source falls back to the next source, then ready', async () => {
      const r = await evaluate(`(async () => {
        const A = window.__at;
        A.clearTestCache(); A.clearLogs();
        A.fakeState('test-bad', 0, 6, 2.5, 800);
        maybePrefetchNextTrack();
        await A.poll(function () { return nextPrefetch.state === 'ready' || nextPrefetch.state === 'failed'; }, 8000, 40);
        const entry = audioCache.get('test-bad|1');
        return {
          state: nextPrefetch.state,
          url: entry ? entry.url : null,
          source: entry ? entry.source : null,
          rs: entry && entry.el ? entry.el.readyState : -1,
          resolves: A.resolves.filter(function (x) { return x.id === 'bad2'; }).map(function (x) { return { id: x.id, skip: x.skip }; }),
          allResolved: A.resolves.map(function (x) { return x.id; })
        };
      })()`);
      assertEqual(r.state, 'ready', 'eventually ready after fallback');
      assertEqual(String(r.url).endsWith('/mock-audio/bad2.wav'), true, 'entry.url points at good source');
      assertEqual(r.source, 'good-src', 'entry.source is the good source');
      assert(r.rs >= 2, 'good source buffered (readyState ' + r.rs + ')');
      assertEqual(r.resolves.length, 3, 'three resolve attempts');
      assertEqual(r.resolves[0].skip, [], 'attempt 1 has no skips');
      assertEqual(r.resolves[1].skip, ['broken-src'], 'attempt 2 skips the first broken source');
      assertEqual(r.resolves[2].skip, ['broken-src', 'broken-src2'], 'attempt 3 skips both broken sources');
      return r;
    });

    await test('C2 all sources failing: quiet, bounded (4 attempts), no retry loop', async () => {
      const r = await evaluate(`(async () => {
        const A = window.__at;
        A.clearTestCache(); A.clearLogs();
        A.fakeState('test-nope', 0, 6, 2.5, 801);
        const genBefore = player.gen;
        const audioBefore = AUDIO;
        maybePrefetchNextTrack();
        await A.poll(function () { return nextPrefetch.state === 'failed' || nextPrefetch.state === 'ready'; }, 10000, 50);
        const entry1 = audioCache.get('test-nope|1');
        const first = {
          state: nextPrefetch.state,
          url: entry1 ? entry1.url : null,
          resolveCount: A.resolves.filter(function (x) { return x.id === 'nope2'; }).length,
          genSame: player.gen === genBefore,
          audioSame: AUDIO === audioBefore,
          entrySrc: entry1 && entry1.el ? entry1.el.getAttribute('src') : null
        };
        for (let k = 0; k < 5; k++) maybePrefetchNextTrack();
        await A.sleep(400);
        const entry2 = audioCache.get('test-nope|1');
        return {
          first: first,
          after: {
            state: nextPrefetch.state,
            url: entry2 ? entry2.url : null,
            resolveCount: A.resolves.filter(function (x) { return x.id === 'nope2'; }).length,
            genSame: player.gen === genBefore,
            audioSame: AUDIO === audioBefore
          }
        };
      })()`);
      assertEqual(r.first.state, 'failed', 'prefetch gives up after bounded attempts');
      assert(!r.first.url, 'failed entry has no url (got ' + r.first.url + ')');
      assertEqual(r.first.resolveCount, 4, 'exactly four resolver attempts');
      assertEqual(r.first.genSame, true, 'player.gen untouched by failed prefetch');
      assertEqual(r.first.audioSame, true, 'AUDIO untouched by failed prefetch');
      assert(!r.first.entrySrc, 'failed entry element src cleared');
      assertEqual(r.after.state, 'failed', 'state stays failed');
      assertEqual(r.after.resolveCount, 4, 'no retry after failure (same track prefetched once)');
      assert(!r.after.url, 'still no url');
      return r;
    });

    /* ---------------- global sanity ---------------- */
    await test('Z1 no uncaught page errors or console errors during suite', async () => {
      assertEqual(pageErrors, [], 'uncaught exceptions');
      assertEqual(consoleErrors, [], 'console.error calls');
      return { pageErrors: pageErrors.length, consoleErrors: consoleErrors.length };
    });

    /* optional: server-side cross-check */
    const t2Calls = audioCalls.filter((c) => c.id === 't2');
    console.log('\nServer audio-url calls: ' + audioCalls.length + ' (t2: ' + t2Calls.length + ', t3: ' + audioCalls.filter((c) => c.id === 't3').length + ')');
  } finally {
    if (shared) {
      try {
        cdpSessionId = null;
        if (ws && ws.readyState === 1 && targetId) await Promise.race([send('Target.closeTarget', { targetId }), sleep(1500)]);
      } catch (err) { /* ignore */ }
      try { if (ws) ws.close(); } catch (err) { /* ignore */ }
    } else {
      try { if (ws) ws.close(); } catch (err) { /* ignore */ }
      if (edge) { try { spawnSync('taskkill', ['/pid', String(edge.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (err) { /* ignore */ } }
      if (profileDir) {
        for (let i = 0; i < 5; i++) {
          try { fs.rmSync(profileDir, { recursive: true, force: true }); break; } catch (err) { await sleep(250); }
        }
      }
    }
    await new Promise((resolve) => server.close(resolve));
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (failed.length ? 'FAILED' : 'PASSED') + ': ' + (results.length - failed.length) + '/' + results.length + ' tests');
  if (failed.length) {
    for (const f of failed) console.log(' - ' + f.name + '\n   ' + f.error);
    exitCode = 1;
  }
  process.exitCode = exitCode;
}

main().catch((err) => {
  console.error('Fatal: ' + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
});
