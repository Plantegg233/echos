#!/usr/bin/env node
// tools/auth-test.mjs — zero-dependency tests for the Echos NetEase QR-login + official playback API.
//
// Two modes:
//   node tools/auth-test.mjs
//       Self-contained mock end-to-end suite. Starts a local mock NetEase upstream and a
//       throw-away Echos server (spawned from server.mjs on a free port, with a temporary
//       session file under .cache/netease/auth-test-*), then walks through QR key -> 801 ->
//       802 -> 800 -> 803 (missing cookie / rejected cookie / account outage / success),
//       session persistence across restarts, invalid-session cleanup, official full-length
//       vs 30s-trial playback, resolver skip/fallback behaviour, logout, error responses and
//       a secret-leak audit. No real NetEase calls, safe to run at any time.
//   node tools/auth-test.mjs --live [--base http://127.0.0.1:4174 | --spawn] [--logout]
//       Read-only checks against a running Echos server (default ECHOS_TEST_BASE or
//       http://127.0.0.1:4174), or with --spawn against its own throw-away server on a free
//       port with a temporary session file (safe: never touches the real session or port
//       4173/4174). It creates a real QR key, polls it once (expects 801), checks
//       login/status and resolves one free and one VIP song through /api/netease/audio-url.
//       It never calls /api/netease/logout unless you pass --logout (that clears any real
//       stored login), so it will not disturb an existing session.
//
// Exit code 0 = every check passed, 1 = at least one failed / the suite crashed.

import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SERVER_PATH = path.join(ROOT, 'server.mjs');
const QR_KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

const argv = process.argv.slice(2);
const LIVE_MODE = argv.includes('--live');
const LOGOUT_FLAG = argv.includes('--logout');
function argValue(name, fallback) {
  const index = argv.indexOf(name);
  if (index >= 0 && argv[index + 1] && !argv[index + 1].startsWith('--')) return argv[index + 1];
  return fallback;
}

// --- tiny test harness -------------------------------------------------------
const checks = [];
function section(title) {
  console.log(`\n== ${title} ==`);
}
function check(name, ok, detail = '') {
  const pass = !!ok;
  checks.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass || !detail ? '' : `\n      -> ${String(detail).replace(/\s+/g, ' ').slice(0, 700)}`}`);
}
function summaryAndExit() {
  const failed = checks.filter((c) => !c.pass);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed${failed.length ? `, ${failed.length} FAILED` : ''}.`);
  if (failed.length) {
    for (const f of failed) console.log(`  failed: ${f.name}`);
    process.exitCode = 1;
  }
}

// --- HTTP helpers ------------------------------------------------------------
async function fetchJson(base, pathname, timeoutMs = 15000) {
  try {
    const response = await fetch(`${base}${pathname}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON */
    }
    return { status: response.status, json, text, headers: response.headers };
  } catch (err) {
    return { status: 0, json: null, text: String((err && err.message) || err), headers: new Headers() };
  }
}

function isLoopback(urlString) {
  try {
    const u = new URL(urlString);
    return (u.protocol === 'http:' || u.protocol === 'https:') && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

function decodeQrSvg(qrDataUrl) {
  const match = /^data:image\/svg\+xml;base64,(.+)$/.exec(String(qrDataUrl || ''));
  if (!match) return '';
  try {
    return Buffer.from(match[1], 'base64').toString('utf8');
  } catch {
    return '';
  }
}

// --- mock NetEase upstream ---------------------------------------------------
// State is mutated directly by the test steps. Endpoints mirror the real ones:
//   POST /api/login/qrcode/unikey        (form type=3, desktop UA required)
//   POST /api/login/qrcode/client/login  (form key, type=3; key = unikey)
//   GET  /api/w/nuser/account/get        (Cookie MUSIC_U validates the login)
//   POST /api/song/enhance/player/url/v1 (form ids, level, encodeType)
function createMockUpstream() {
  const state = {
    seq: 0,
    keys: new Map(),
    poll: 'waiting', // waiting | scanned | expired | authorized | authorized-no-cookie | authorized-bad-cookie | error
    musicU: 'GOOD_TOKEN_A',
    validMusicU: ['GOOD_TOKEN_A', 'GOOD_TOKEN_B'],
    accountMode: 'ok', // ok | error
    unikeyMode: 'ok', // ok | error
    calls: [],
    lastSong: null,
  };

  const songs = {
    // 1001: free song -> full 320k MP3 for everyone.
    1001: { base: { url: 'https://m801.music.126.net/mock/free-1001.mp3', br: 320000, size: 5120000, type: 'mp3', level: 'exhigh', fee: 0 } },
    // 1002: VIP song -> 30s trial anonymously, full lossless FLAC with a valid login.
    1002: {
      anon: {
        url: 'https://m801.music.126.net/mock/trial-1002.mp3',
        br: 128000,
        size: 960000,
        type: 'mp3',
        level: 'standard',
        fee: 1,
        freeTrialInfo: { fragmentType: -1, start: 0, end: 30, algData: { fragSource: 'default' } },
      },
      user: { url: 'https://m801.music.126.net/mock/full-1002.flac', br: 999000, size: 40960000, type: 'flac', level: 'lossless', fee: 1 },
    },
    // 1003: VIP song with no URL at all for this account.
    1003: { base: { url: null, br: 0, size: 0, type: null, level: null, fee: 1, code: 404 } },
    // 1004: official-looking response pointing at a non-NetEase host (must be rejected).
    1004: { base: { url: 'https://evil.example.com/mock/evil-1004.mp3', br: 320000, size: 1000, type: 'mp3', level: 'exhigh', fee: 0 } },
    // 1005: plain-http CDN URL (must be upgraded to https).
    1005: { base: { url: 'http://m801.music.126.net/mock/free-1005.mp3', br: 192000, size: 3840000, type: 'mp3', level: 'higher', fee: 0 } },
  };

  function musicUFromCookie(cookieHeader) {
    const match = /(?:^|;\s*)MUSIC_U=([^;]+)/.exec(String(cookieHeader || ''));
    return match ? match[1] : '';
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    let body = '';
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 64 * 1024) {
          req.destroy();
          return;
        }
        chunks.push(chunk);
      }
      body = Buffer.concat(chunks).toString('utf8');
    } catch {
      return;
    }
    const form = new URLSearchParams(body);
    const cookie = req.headers.cookie || '';
    const ua = req.headers['user-agent'] || '';
    state.calls.push({ method: req.method, path: url.pathname, cookie, form: body, ua });

    const send = (status, payload, extraHeaders = {}) => {
      const text = JSON.stringify(payload);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
      res.end(text);
    };

    try {
      // ---- 1) QR unikey
      if (url.pathname === '/api/login/qrcode/unikey') {
        if (req.method !== 'POST' || form.get('type') !== '3' || !/NeteaseMusicDesktop\/3\.0\.18/.test(ua)) {
          return send(200, { code: 400, message: 'mock: unikey needs POST type=3 + NeteaseMusicDesktop/3.0.18 UA' });
        }
        if (state.unikeyMode === 'error') return send(500, { code: 500, message: 'mock: unikey failure' });
        const key = `mock-key-${process.pid}-${++state.seq}-abcdef`;
        state.keys.set(key, { polls: 0 });
        // A pre-login cookie: the server must echo it on the poll request.
        return send(200, { code: 200, unikey: key, message: 'ok' }, { 'Set-Cookie': [`NMTID=mock-nmtid-${state.seq}; Path=/; HttpOnly`] });
      }

      // ---- 2) QR poll
      if (url.pathname === '/api/login/qrcode/client/login') {
        if (req.method !== 'POST' || form.get('type') !== '3') return send(200, { code: 400, message: 'mock: poll needs POST type=3' });
        const key = form.get('key') || '';
        if (!state.keys.has(key)) return send(200, { code: 800, message: '二维码不存在或已过期' });
        state.keys.get(key).polls += 1;
        switch (state.poll) {
          case 'waiting':
            return send(200, { code: 801, message: '等待扫码' });
          case 'scanned':
            return send(200, { code: 802, message: '待确认', nickname: 'should-not-be-used', avatarUrl: 'https://example.invalid/a.jpg' });
          case 'expired':
            return send(200, { code: 800, message: '二维码已过期' });
          case 'error':
            return send(500, { code: 500, message: 'mock: poll failure' });
          case 'authorized-no-cookie':
            // 803 without MUSIC_U must be rejected by Echos.
            return send(200, { code: 803, message: '授权登陆成功' });
          case 'authorized-bad-cookie':
            // 803 with a MUSIC_U the account endpoint will not accept.
            return send(200, { code: 803, message: '授权登陆成功' }, { 'Set-Cookie': ['MUSIC_U=BAD_TOKEN_MUST_NOT_WORK; Path=/; HttpOnly'] });
          case 'authorized': {
            // Real flow: the poll request echoes the cookies stored during key creation
            // (and any cookie returned by an earlier poll, e.g. the body NMTID below).
            if (!/NMTID=(?:mock|body)-nmtid-/.test(cookie)) return send(200, { code: 400, message: 'mock: pre-login cookie was not echoed on the poll' });
            return send(
              200,
              { code: 803, message: '授权登陆成功', cookie: `__csrf_token=csrf-${state.seq}; NMTID=body-nmtid-${state.seq}` },
              { 'Set-Cookie': [`MUSIC_U=${state.musicU}; Path=/; HttpOnly`, `__csrf_token=csrf-${state.seq}; Path=/`] }
            );
          }
          default:
            return send(200, { code: 801, message: '等待扫码' });
        }
      }

      // ---- 3) Account status (validates MUSIC_U)
      if (url.pathname === '/api/w/nuser/account/get') {
        if (state.accountMode === 'error') return send(500, { code: 500, message: 'mock: account failure' });
        const token = musicUFromCookie(cookie);
        if (!state.validMusicU.includes(token)) return send(200, { code: 200, account: null, profile: null });
        return send(200, {
          code: 200,
          // Deliberately full of fields that must NOT reach the browser (including decoys).
          account: { id: 987654321, userName: 'mock', cookie: 'LEAK_ACCOUNT_COOKIE', token: 'LEAK_ACCOUNT_TOKEN' },
          profile: {
            userId: 987654321,
            nickname: '回声测试用户',
            avatarUrl: 'http://p1.music.126.net/mock-avatar.jpg?param=200y200',
            backgroundUrl: 'http://p1.music.126.net/mock-bg.jpg',
            signature: 'mock signature',
            vipType: 11,
            cookie: 'LEAK_PROFILE_COOKIE',
            token: 'LEAK_PROFILE_TOKEN',
            mobile: '13800000000',
          },
        });
      }

      // ---- 4) Official song URL
      if (url.pathname === '/api/song/enhance/player/url/v1') {
        if (req.method !== 'POST' || !form.get('ids')) return send(200, { code: 400, message: 'mock: song url needs POST ids' });
        let ids = [];
        try {
          ids = JSON.parse(form.get('ids'));
        } catch {
          ids = [form.get('ids')];
        }
        const id = String(Array.isArray(ids) ? ids[0] : ids);
        const loggedIn = state.validMusicU.includes(musicUFromCookie(cookie));
        state.lastSong = { id, level: form.get('level'), encodeType: form.get('encodeType'), cookie, loggedIn };
        const def = songs[id];
        let entry;
        if (!def) entry = { url: null, code: 404, br: 0, size: 0, type: null, level: null, fee: 0 };
        else if (def.anon || def.user) entry = loggedIn ? def.user : def.anon;
        else entry = def.base;
        return send(200, { code: 200, data: [{ id: Number(id), freeTrialInfo: null, code: 200, ...entry }] });
      }

      return send(404, { code: 404, message: 'mock: unknown path' });
    } catch {
      try {
        send(500, { code: 500, message: 'mock: internal error' });
      } catch {
        /* ignore */
      }
    }
  });
  return { server, state };
}

// --- throw-away Echos server -------------------------------------------------
function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function waitForExit(child, timeoutMs = 4000) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      resolve();
    }, timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function startServer(env, logFile) {
  const port = await getFreePort();
  // The child's stdout/stderr go to a log file rather than pipes: this keeps the
  // test working in sandboxed shells that disallow piped child stdio.
  const logFd = fs.openSync(logFile, 'a');
  let child;
  try {
    child = spawn(process.execPath, [SERVER_PATH], {
      cwd: ROOT,
      env: {
        ...process.env,
        // Fast, deterministic test settings. The session file and upstream bases come from env.
        PORT: String(port),
        ECHOS_MIN_GAP_MS: '250',
        ECHOS_NETEASE_LOGIN_MIN_GAP_MS: '100',
        ECHOS_NETEASE_LOGIN_POLL_CACHE_MS: '0',
        ECHOS_NETEASE_STATUS_TTL_MS: '0',
        ECHOS_NETEASE_LEVEL: 'exhigh',
        ...env,
      },
      stdio: ['ignore', logFd, logFd],
    });
  } finally {
    try {
      fs.closeSync(logFd);
    } catch {
      /* ignore */
    }
  }
  const readLogs = () => {
    try {
      return fs.readFileSync(logFile, 'utf8');
    } catch {
      return '';
    }
  };
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 12000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    const probe = await fetchJson(base, '/api/health', 800);
    if (probe.status === 200) {
      ready = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  if (!ready) {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    throw new Error(`test server did not start on ${base}\n${readLogs()}`);
  }
  return {
    child,
    base,
    logs: readLogs,
    async stop() {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      await waitForExit(child);
    },
  };
}

// --- mock end-to-end suite ---------------------------------------------------
async function runMockSuite() {
  console.log('Echos NetEase auth/playback mock end-to-end suite (self-contained, no real NetEase calls)');
  const mock = createMockUpstream();
  await new Promise((resolve, reject) => {
    mock.server.once('error', reject);
    mock.server.listen(0, '127.0.0.1', resolve);
  });
  const mockBase = `http://127.0.0.1:${mock.server.address().port}`;
  const testDir = path.join(ROOT, '.cache', 'netease', `auth-test-${process.pid}-${Date.now()}`);
  const sessionFile = path.join(testDir, 'session.json');
  const logFile = path.join(testDir, 'server.log');
  await fsp.rm(testDir, { recursive: true, force: true });
  await fsp.mkdir(testDir, { recursive: true });
  const env = {
    ECHOS_NETEASE_LOGIN_BASE: mockBase,
    ECHOS_NETEASE_API_BASE: mockBase,
    ECHOS_NETEASE_SESSION_FILE: sessionFile,
    // Isolate the disk cache too, so repeated mock runs never see each other's audio-url entries
    // (and the app's real .cache/netease is untouched).
    ECHOS_CACHE_DIR: path.join(testDir, 'cache'),
  };
  const servers = [];
  const stoppedLogs = [];
  const clientTexts = [];
  const start = async () => {
    const s = await startServer(env, logFile);
    servers.push(s);
    return s;
  };
  const stop = async (s) => {
    const index = servers.indexOf(s);
    if (index >= 0) servers.splice(index, 1);
    stoppedLogs.push(s.logs());
    await s.stop();
  };
  const get = async (base, pathname, timeoutMs = 15000) => {
    const result = await fetchJson(base, pathname, timeoutMs);
    clientTexts.push(result.text);
    return result;
  };
  const accountCalls = (predicate = () => true) => mock.state.calls.filter((c) => c.path === '/api/w/nuser/account/get' && predicate(c));
  const SKIP_RESOLVERS = 'skip=gdstudio,meting-injahow,meting-qijieya';

  try {
    // ================= Phase A: full QR state machine + official playback =================
    section('A. QR login state machine and official playback (anonymous -> logged in)');
    let s = await start();

    let r = await get(s.base, '/api/health');
    check('GET /api/health -> 200 {ok:true}', r.status === 200 && r.json && r.json.ok === true, r.text);

    r = await get(s.base, '/api/netease/login/status');
    check(
      'GET login/status (no session) -> 200 {loggedIn:false, profile:null, verified:false}',
      r.status === 200 && r.json && r.json.loggedIn === false && r.json.profile === null && r.json.verified === false,
      r.text
    );
    check('login/status (no session) made no account request', accountCalls().length === 0);

    r = await get(s.base, '/.cache/netease/session.json');
    check('static server does not expose /.cache/... (404)', r.status === 404, `status ${r.status}`);

    // ---- QR key
    r = await get(s.base, '/api/netease/login/qr/key');
    const key1 = r.json && r.json.key;
    const expectedUrl = `https://music.163.com/login?codekey=${encodeURIComponent(String(key1 || ''))}`;
    check(
      'GET login/qr/key -> 200 {ok, key, url, qrDataUrl}',
      r.status === 200 && r.json && r.json.ok === true && QR_KEY_RE.test(String(key1 || '')) && r.json.url === expectedUrl && typeof r.json.qrDataUrl === 'string' && r.json.qrDataUrl.startsWith('data:image/svg+xml;base64,'),
      r.text.slice(0, 300)
    );
    const svg = decodeQrSvg(r.json && r.json.qrDataUrl);
    check(
      'qrDataUrl decodes to an SVG QR code with a module path',
      svg.startsWith('<svg') && svg.includes('</svg>') && /<path d="M\d+ \d+h1v1h-1z/.test(svg) && svg.includes('viewBox="0 0 '),
      svg.slice(0, 160)
    );
    check('QR content equals https://music.163.com/login?codekey=<key>', (r.json && r.json.url) === expectedUrl && String(r.json.url).includes(String(key1)), r.json && r.json.url);
    const unikeyCalls = mock.state.calls.filter((c) => c.path === '/api/login/qrcode/unikey');
    const firstUnikey = unikeyCalls[0];
    check(
      'unikey upstream call: POST form "type=3" + NeteaseMusicDesktop/3.0.18 UA',
      unikeyCalls.length === 1 && firstUnikey.method === 'POST' && firstUnikey.form === 'type=3' && /NeteaseMusicDesktop\/3\.0\.18/.test(firstUnikey.ua),
      JSON.stringify(firstUnikey)
    );

    // ---- invalid keys
    for (const [label, query] of [
      ['missing', ''],
      ['too short', '?key=abc'],
      ['bad characters', '?key=bad%20key%21%21%21%21%21%21'],
    ]) {
      r = await get(s.base, `/api/netease/login/qr/check${query}`);
      check(`qr/check invalid key (${label}) -> 400 invalid_request`, r.status === 400 && r.json && r.json.error === 'invalid_request', r.text);
    }
    check('invalid keys never reached the upstream poll endpoint', mock.state.calls.filter((c) => c.path === '/api/login/qrcode/client/login').length === 0);

    // ---- 801 waiting
    mock.state.poll = 'waiting';
    r = await get(s.base, `/api/netease/login/qr/check?key=${encodeURIComponent(key1)}`);
    check('qr/check waiting -> 200 {code:801, message:"等待扫码", loggedIn:false}', r.status === 200 && r.json.code === 801 && r.json.message === '等待扫码' && r.json.loggedIn === false && !('profile' in r.json), r.text);
    const pollCalls = () => mock.state.calls.filter((c) => c.path === '/api/login/qrcode/client/login');
    const firstPoll = pollCalls()[0];
    check(
      'poll upstream call: POST form key=<key>&type=3, pre-login cookie (NMTID) echoed',
      pollCalls().length === 1 && firstPoll.method === 'POST' && firstPoll.form === `key=${encodeURIComponent(key1)}&type=3` && /NMTID=mock-nmtid-1/.test(firstPoll.cookie),
      JSON.stringify(firstPoll)
    );

    // ---- 802 scanned
    mock.state.poll = 'scanned';
    r = await get(s.base, `/api/netease/login/qr/check?key=${encodeURIComponent(key1)}`);
    check('qr/check scanned -> 200 {code:802, loggedIn:false}', r.status === 200 && r.json.code === 802 && r.json.loggedIn === false && !('profile' in r.json), r.text);

    // ---- 800 expired
    mock.state.poll = 'expired';
    r = await get(s.base, `/api/netease/login/qr/check?key=${encodeURIComponent(key1)}`);
    check('qr/check expired -> 200 {code:800, loggedIn:false}', r.status === 200 && r.json.code === 800 && r.json.loggedIn === false, r.text);

    // ---- upstream failure while polling
    mock.state.poll = 'error';
    r = await get(s.base, `/api/netease/login/qr/check?key=${encodeURIComponent(key1)}`);
    check('qr/check upstream 500 -> 502 {error:"upstream_failed"}', r.status === 502 && r.json && r.json.error === 'upstream_failed', r.text);
    check('failed poll did not create a session file', !fs.existsSync(sessionFile));

    // ---- 803 WITHOUT MUSIC_U must be rejected
    mock.state.poll = 'authorized-no-cookie';
    r = await get(s.base, `/api/netease/login/qr/check?key=${encodeURIComponent(key1)}`);
    check('poll 803 without MUSIC_U -> 200 {code:803, loggedIn:false, error:"login_failed"}', r.status === 200 && r.json.code === 803 && r.json.loggedIn === false && r.json.error === 'login_failed', r.text);
    check('803 without MUSIC_U did not create a session file', !fs.existsSync(sessionFile));
    check('803 without MUSIC_U did not return a profile', r.json && !('profile' in r.json), r.text);

    // ---- 803 with a MUSIC_U the account endpoint rejects
    mock.state.poll = 'authorized-bad-cookie';
    r = await get(s.base, `/api/netease/login/qr/check?key=${encodeURIComponent(key1)}`);
    check('poll 803 with rejected MUSIC_U -> {code:803, loggedIn:false, error:"login_failed"}', r.status === 200 && r.json.code === 803 && r.json.loggedIn === false && r.json.error === 'login_failed', r.text);
    check('rejected MUSIC_U was actually verified against the account endpoint', accountCalls((c) => /MUSIC_U=BAD_TOKEN_MUST_NOT_WORK/.test(c.cookie)).length === 1);
    check('rejected login did not create a session file', !fs.existsSync(sessionFile));
    r = await get(s.base, '/api/netease/login/status');
    check('after rejected logins: status is still logged out', r.status === 200 && r.json.loggedIn === false && r.json.profile === null, r.text);

    // ---- 803 while the account endpoint is down -> retryable failure, same key
    mock.state.poll = 'authorized';
    mock.state.musicU = 'GOOD_TOKEN_A';
    mock.state.accountMode = 'error';
    r = await get(s.base, `/api/netease/login/qr/check?key=${encodeURIComponent(key1)}`);
    check('poll 803 during account-endpoint outage -> 502 upstream_failed (not cached, retryable)', r.status === 502 && r.json && r.json.error === 'upstream_failed', r.text);
    check('outage during verification did not create a session file', !fs.existsSync(sessionFile));
    mock.state.accountMode = 'ok';

    // ---- retry the SAME key after recovery -> success
    r = await get(s.base, `/api/netease/login/qr/check?key=${encodeURIComponent(key1)}`);
    check(
      'retry same key after recovery -> 200 {code:803, loggedIn:true, profile}',
      r.status === 200 && r.json.code === 803 && r.json.loggedIn === true && r.json.profile && r.json.profile.userId === 987654321 && r.json.profile.nickname === '回声测试用户' && r.json.profile.vipType === 11 && r.json.profile.isVip === true && r.json.profile.avatarUrl === 'https://p1.music.126.net/mock-avatar.jpg?param=200y200',
      r.text.slice(0, 500)
    );
    const profileKeys = Object.keys((r.json && r.json.profile) || {}).sort().join(',');
    check('profile is a whitelist (no cookie/token/account/mobile fields)', !/LEAK_|cookie|token|account|mobile/i.test(profileKeys), profileKeys);
    check('login success response carries no cookie/token strings', !/GOOD_TOKEN|BAD_TOKEN|csrf-|MUSIC_U|NMTID|LEAK_/.test(r.text), r.text);

    // ---- session file
    let session = null;
    try {
      session = JSON.parse(await fsp.readFile(sessionFile, 'utf8'));
    } catch {
      /* checked below */
    }
    check(
      'session file persisted: MUSIC_U + __csrf_token + NMTID + sanitized profile',
      !!session && session.version === 1 && session.cookies.MUSIC_U === 'GOOD_TOKEN_A' && /^csrf-\d+$/.test(session.cookies.__csrf_token || '') && session.cookies.NMTID === 'body-nmtid-1' && session.profile && session.profile.userId === 987654321 && !('token' in session.profile) && !('cookie' in session.profile),
      JSON.stringify(session && { keys: Object.keys(session), cookieNames: Object.keys(session.cookies || {}), profileKeys: Object.keys(session.profile || {}) })
    );
    if (process.platform !== 'win32') {
      const mode = (await fsp.stat(sessionFile)).mode & 0o777;
      check('session file mode is 0600', mode === 0o600, `mode ${mode.toString(8)}`);
    } else {
      console.log('SKIP  session file chmod 0600 assertion (file mode is not a security boundary on Windows; chmod is best effort)');
    }

    // ---- status after login
    r = await get(s.base, '/api/netease/login/status');
    check('login/status after login -> {loggedIn:true, profile, verified:true}', r.status === 200 && r.json.loggedIn === true && r.json.verified === true && r.json.profile && r.json.profile.userId === 987654321, r.text.slice(0, 400));
    check('login/status verified the stored login against the account endpoint', accountCalls((c) => /MUSIC_U=GOOD_TOKEN_A/.test(c.cookie)).length >= 1);

    // ---- status while the account endpoint is down keeps the cached profile
    mock.state.accountMode = 'error';
    r = await get(s.base, '/api/netease/login/status');
    check('login/status during account outage -> cached profile, verified:false', r.status === 200 && r.json.loggedIn === true && r.json.verified === false && r.json.profile && r.json.profile.userId === 987654321, r.text.slice(0, 400));
    mock.state.accountMode = 'ok';

    // ---- official free song (logged in)
    r = await get(s.base, '/api/netease/audio-url?id=1001');
    check(
      'audio-url 1001 free song (logged in) -> official full 320k MP3',
      r.status === 200 && r.json.id === '1001' && r.json.source === 'official' && r.json.official === true && r.json.loggedIn === true && r.json.trial === false && r.json.br === 320000 && r.json.size === 5120000 && r.json.level === 'exhigh' && r.json.type === 'mp3' && r.json.quality === '极高 320k MP3' && r.json.vip === false && r.json.fee === 0 && r.json.url === 'https://m801.music.126.net/mock/free-1001.mp3' && r.headers.get('x-cache') === 'MISS',
      `${r.status} ${r.headers.get('x-cache')} ${r.text}`
    );
    const songCall = mock.state.lastSong;
    check(
      'official song request: POST form ids=["1001"], level=exhigh, encodeType=mp3, login Cookie sent',
      !!songCall && songCall.id === '1001' && songCall.level === 'exhigh' && songCall.encodeType === 'mp3' && songCall.loggedIn === true && /MUSIC_U=GOOD_TOKEN_A/.test(songCall.cookie),
      JSON.stringify(songCall)
    );
    r = await get(s.base, '/api/netease/audio-url?id=1001');
    check('audio-url 1001 repeat -> X-Cache HIT with same URL', r.status === 200 && r.json.url === 'https://m801.music.126.net/mock/free-1001.mp3' && r.headers.get('x-cache') === 'HIT', `${r.status} ${r.headers.get('x-cache')}`);

    // ---- official VIP song (logged in): full-length lossless
    r = await get(s.base, '/api/netease/audio-url?id=1002');
    check(
      'audio-url 1002 VIP song (logged in) -> official full lossless FLAC 999k (trial:false)',
      r.status === 200 && r.json.id === '1002' && r.json.source === 'official' && r.json.official === true && r.json.loggedIn === true && r.json.trial === false && r.json.vip === true && r.json.fee === 1 && r.json.br === 999000 && r.json.type === 'flac' && r.json.level === 'lossless' && r.json.quality === '无损 999k FLAC' && r.json.url === 'https://m801.music.126.net/mock/full-1002.flac',
      `${r.status} ${r.text}`
    );

    // ---- plain-http CDN URL is upgraded to https
    r = await get(s.base, '/api/netease/audio-url?id=1005');
    check('audio-url 1005 -> official http CDN URL upgraded to https', r.status === 200 && r.json.source === 'official' && r.json.url === 'https://m801.music.126.net/mock/free-1005.mp3' && r.json.br === 192000, r.text);

    // ---- official returns no URL + resolvers skipped: clean 404 with tried[]
    r = await get(s.base, `/api/netease/audio-url?id=1003&${SKIP_RESOLVERS}`);
    check('audio-url 1003 (no official URL), resolvers skipped -> 404 audio_unavailable', r.status === 404 && r.json && r.json.error === 'audio_unavailable' && r.json.id === '1003' && Array.isArray(r.json.tried) && r.json.message === 'No playable source could be resolved for this track right now.', r.text);
    const triedOfficial = ((r.json && r.json.tried) || []).find((t) => t && t.source === 'official');
    check(
      '404 tried[] lists the official attempt ("no official URL") and skips the 3 skipped resolvers',
      !!triedOfficial && /no official URL/i.test(triedOfficial.error || '') && (r.json.tried || []).length === 1 && ['gdstudio', 'meting-injahow', 'meting-qijieya'].every((name) => !(r.json.tried || []).some((t) => t.source === name)),
      JSON.stringify(r.json && r.json.tried)
    );

    // ---- official returns a non-NetEase host: rejected, never leaked into the response
    r = await get(s.base, `/api/netease/audio-url?id=1004&${SKIP_RESOLVERS}`);
    check('audio-url 1004 (non-NetEase official host) -> rejected, 404, no evil URL in response', r.status === 404 && r.json.error === 'audio_unavailable' && !r.text.includes('evil.example.com') && (r.json.tried || []).some((t) => t.source === 'official' && /host/i.test(t.error || '')), r.text);

    // ---- validation
    r = await get(s.base, '/api/netease/audio-url?id=abc');
    check('audio-url invalid id -> 400 invalid_request', r.status === 400 && r.json && r.json.error === 'invalid_request', r.text);
    r = await get(s.base, '/api/netease/audio-url');
    check('audio-url missing id -> 400 invalid_request', r.status === 400 && r.json && r.json.error === 'invalid_request', r.text);

    // ---- logout
    r = await get(s.base, '/api/netease/logout');
    check('GET /api/netease/logout -> 200 {loggedIn:false}', r.status === 200 && r.json && r.json.loggedIn === false, r.text);
    check('logout removed the session file', !fs.existsSync(sessionFile));
    r = await get(s.base, '/api/netease/login/status');
    check('login/status after logout -> {loggedIn:false, profile:null, verified:false}', r.status === 200 && r.json.loggedIn === false && r.json.profile === null && r.json.verified === false, r.text);

    // ---- anonymous playback: VIP song gets the 30s trial only as the last resort
    r = await get(s.base, `/api/netease/audio-url?id=1002&${SKIP_RESOLVERS}`);
    check(
      'audio-url 1002 VIP song anonymous, resolvers skipped -> official 30s trial with trialInfo + trial label',
      r.status === 200 && r.json.id === '1002' && r.json.source === 'official' && r.json.official === true && r.json.loggedIn === false && r.json.trial === true && r.json.vip === true && r.json.br === 128000 && r.json.size === 960000 && r.json.level === 'standard' && r.json.quality === '试听 30 秒 · 标准 128k MP3' && r.json.trialInfo && r.json.trialInfo.start === 0 && r.json.trialInfo.end === 30 && r.json.url === 'https://m801.music.126.net/mock/trial-1002.mp3',
      `${r.status} ${r.text}`
    );
    r = await get(s.base, '/api/netease/audio-url?id=1001');
    check('audio-url 1001 free song anonymous -> official full 320k, loggedIn:false', r.status === 200 && r.json.source === 'official' && r.json.loggedIn === false && r.json.trial === false && r.json.br === 320000 && r.json.quality === '极高 320k MP3', r.text);
    await stop(s);

    // ================= Phase B: persistence across restarts + invalid sessions =================
    section('B. Session persistence across restart and invalid stored sessions');
    mock.state.poll = 'authorized';
    mock.state.musicU = 'GOOD_TOKEN_B';
    s = await start();
    r = await get(s.base, '/api/netease/login/qr/key');
    const key2 = r.json && r.json.key;
    r = await get(s.base, `/api/netease/login/qr/check?key=${encodeURIComponent(key2)}`);
    check('fresh server: QR login with GOOD_TOKEN_B -> 803 loggedIn:true', r.status === 200 && r.json.code === 803 && r.json.loggedIn === true && r.json.profile && r.json.profile.userId === 987654321, r.text.slice(0, 400));
    await stop(s);

    s = await start();
    r = await get(s.base, '/api/netease/login/status');
    check('after restart: login/status reads the persisted session -> loggedIn:true, profile restored', r.status === 200 && r.json.loggedIn === true && r.json.profile && r.json.profile.userId === 987654321 && r.json.profile.nickname === '回声测试用户', r.text.slice(0, 400));
    check('after restart: account endpoint saw the persisted MUSIC_U=GOOD_TOKEN_B', accountCalls((c) => /MUSIC_U=GOOD_TOKEN_B/.test(c.cookie)).length >= 1);
    r = await get(s.base, '/api/netease/audio-url?id=1002');
    check('after restart: VIP song 1002 is full-length (persisted login reused)', r.status === 200 && r.json.source === 'official' && r.json.trial === false && r.json.loggedIn === true && r.json.br === 999000 && r.json.url === 'https://m801.music.126.net/mock/full-1002.flac', r.text);
    await stop(s);

    // Stored cookie no longer accepted -> status must clear it and report logged out.
    await fsp.writeFile(sessionFile, JSON.stringify({ version: 1, savedAt: 1, verifiedAt: 1, profile: { userId: 987654321, nickname: 'stale' }, cookies: { MUSIC_U: 'EXPIRED_TOKEN', __csrf_token: 'csrf-x' } }));
    s = await start();
    r = await get(s.base, '/api/netease/login/status');
    check('invalid stored MUSIC_U -> login/status clears it: 200 {loggedIn:false, profile:null, verified:true}', r.status === 200 && r.json.loggedIn === false && r.json.profile === null && r.json.verified === true, r.text);
    check('invalid stored session file was removed', !fs.existsSync(sessionFile));
    r = await get(s.base, `/api/netease/audio-url?id=1002&${SKIP_RESOLVERS}`);
    check('after invalid-session cleanup: VIP song 1002 falls back to the anonymous 30s trial (loggedIn:false)', r.status === 200 && r.json.trial === true && r.json.loggedIn === false && r.json.url === 'https://m801.music.126.net/mock/trial-1002.mp3' && r.json.quality === '试听 30 秒 · 标准 128k MP3', r.text);
    r = await get(s.base, `/api/netease/audio-url?id=1001&${SKIP_RESOLVERS}`);
    check('after invalid-session cleanup: free song 1001 still plays anonymously via official', r.status === 200 && r.json.source === 'official' && r.json.loggedIn === false && r.json.trial === false && r.json.br === 320000, r.text);
    await stop(s);

    // Corrupt session file -> treated as logged out, no crash.
    await fsp.writeFile(sessionFile, '{not valid json');
    s = await start();
    r = await get(s.base, '/api/netease/login/status');
    check('corrupt session file -> 200 {loggedIn:false, profile:null}, server stays healthy', r.status === 200 && r.json.loggedIn === false && r.json.profile === null && r.json.verified === false, r.text);
    r = await get(s.base, '/api/health');
    check('server healthy after corrupt session file', r.status === 200 && r.json.ok === true, r.text);
    await stop(s);

    // ================= Phase C: upstream failure resilience =================
    section('C. Upstream failure handling');
    await fsp.rm(sessionFile, { force: true });
    mock.state.poll = 'waiting';
    s = await start();
    mock.state.unikeyMode = 'error';
    r = await get(s.base, '/api/netease/login/qr/key');
    check('login/qr/key upstream failure -> 502 {error:"upstream_failed"}', r.status === 502 && r.json && r.json.error === 'upstream_failed', r.text);
    mock.state.unikeyMode = 'ok';
    r = await get(s.base, '/api/netease/login/qr/key');
    const key3 = r.json && r.json.key;
    check('login/qr/key recovers after upstream is back', r.status === 200 && r.json.ok === true && QR_KEY_RE.test(String(key3 || '')), r.text.slice(0, 200));
    mock.state.poll = 'error';
    r = await get(s.base, `/api/netease/login/qr/check?key=${encodeURIComponent(key3)}`);
    check('login/qr/check upstream failure -> 502 {error:"upstream_failed"}', r.status === 502 && r.json && r.json.error === 'upstream_failed', r.text);
    mock.state.poll = 'authorized-no-cookie';
    r = await get(s.base, `/api/netease/login/qr/check?key=${encodeURIComponent(key3)}`);
    check('fresh key still polls correctly after upstream recovery (803 without cookie rejected)', r.status === 200 && r.json.code === 803 && r.json.loggedIn === false && r.json.error === 'login_failed', r.text);
    await stop(s);

    // ================= Phase D: secret-leak audit =================
    section('D. Secret-leak audit');
    const clientBlob = clientTexts.join('\n');
    const secretMarkers = ['GOOD_TOKEN_A', 'GOOD_TOKEN_B', 'BAD_TOKEN_MUST_NOT_WORK', 'EXPIRED_TOKEN', 'csrf-', 'MUSIC_U', 'NMTID', 'LEAK_'];
    const leakedClient = secretMarkers.filter((marker) => clientBlob.includes(marker));
    check('no cookie names, cookie values, tokens or decoy fields in ANY client response', leakedClient.length === 0, leakedClient.join(', '));
    const serverLogs = stoppedLogs.join('\n') + servers.map((x) => x.logs()).join('\n');
    const leakedLogs = ['GOOD_TOKEN_A', 'GOOD_TOKEN_B', 'BAD_TOKEN_MUST_NOT_WORK', 'EXPIRED_TOKEN', 'csrf-', 'MUSIC_U=', 'LEAK_'].filter((marker) => serverLogs.includes(marker));
    check('server logs never contain cookie values or tokens', leakedLogs.length === 0, leakedLogs.join(', '));
    check('server log shows successful QR logins without sensitive data', /netease login ok: userId=987654321 vipType=11/.test(serverLogs), serverLogs.split('\n').filter((l) => /netease login/.test(l)).slice(0, 4).join(' | '));
  } finally {
    for (const s of [...servers]) await s.stop().catch(() => {});
    await new Promise((resolve) => mock.server.close(() => resolve()));
    await fsp.rm(testDir, { recursive: true, force: true }).catch(() => {});
  }
}

// --- live read-only checks ---------------------------------------------------
async function runLiveChecks(base) {
  console.log(`Echos NetEase auth/playback live checks against ${base}`);
  if (!isLoopback(base) && !argv.includes('--allow-remote')) {
    console.log(`Refusing to run live checks against a non-loopback base (${base}) without --allow-remote.`);
    process.exitCode = 1;
    return;
  }
  const texts = [];
  const get = async (pathname, timeoutMs = 15000) => {
    const result = await fetchJson(base, pathname, timeoutMs);
    texts.push(result.text);
    return result;
  };
  const explain = (json) =>
    JSON.stringify({
      id: json.id,
      source: json.source,
      official: json.official,
      loggedIn: json.loggedIn,
      trial: json.trial,
      vip: json.vip,
      br: json.br,
      type: json.type,
      quality: json.quality,
      url: typeof json.url === 'string' ? `${json.url.slice(0, 48)}…` : json.url,
      tried: json.tried,
    });

  section('1. Health and login status');
  let r = await get('/api/health');
  check('GET /api/health -> 200 {ok:true}', r.status === 200 && r.json && r.json.ok === true, r.text);
  if (r.status !== 200) {
    console.log('Server is not reachable at this base; start it with `node server.mjs` (PORT defaults to 4173) or set ECHOS_TEST_BASE/--base.');
    return;
  }
  r = await get('/api/netease/login/status');
  const statusOk = r.status === 200 && r.json && typeof r.json.loggedIn === 'boolean' && typeof r.json.verified === 'boolean' && (r.json.profile === null || (r.json.profile && r.json.profile.userId !== undefined && typeof r.json.profile.nickname === 'string'));
  check('GET /api/netease/login/status -> 200 {loggedIn, profile, verified} (profile exposes userId/nickname, never cookies)', statusOk, r.text.slice(0, 400));
  if (statusOk) console.log(`INFO  current account: ${r.json.loggedIn ? `${r.json.profile.nickname} (userId ${r.json.profile.userId}, vipType ${r.json.profile.vipType})` : 'anonymous (no stored login)'}; verified=${r.json.verified}`);
  const wasLoggedIn = !!(r.json && r.json.loggedIn);

  section('2. QR key + one poll');
  r = await get('/api/netease/login/qr/key');
  const key = r.json && r.json.key;
  const qrOk = r.status === 200 && r.json && r.json.ok === true && QR_KEY_RE.test(String(key || '')) && r.json.url === `https://music.163.com/login?codekey=${encodeURIComponent(String(key || ''))}` && typeof r.json.qrDataUrl === 'string';
  check('GET /api/netease/login/qr/key -> 200 {ok, key, url, qrDataUrl}', qrOk, r.text.slice(0, 300));
  if (qrOk) {
    const svg = decodeQrSvg(r.json.qrDataUrl);
    check('qrDataUrl decodes to an SVG QR code', svg.startsWith('<svg') && svg.includes('</svg>') && /<path d="M\d+ \d+h1v1h-1z/.test(svg) && svg.includes('viewBox="0 0 '), svg.slice(0, 160));
    r = await get(`/api/netease/login/qr/check?key=${encodeURIComponent(key)}`);
    check('GET login/qr/check?key=<fresh key> -> 200 {code:801, loggedIn:false} (waiting for scan)', r.status === 200 && r.json && r.json.code === 801 && r.json.loggedIn === false && !r.json.profile, r.text);
    r = await get(`/api/netease/login/qr/check?key=${encodeURIComponent(key)}`);
    check('second poll of same key still waiting (or coalesced cache) -> code 801, loggedIn:false', r.status === 200 && r.json && r.json.code === 801 && r.json.loggedIn === false, r.text);
  }
  for (const [label, query] of [
    ['missing', ''],
    ['bad characters', '?key=bad%20key%21%21%21%21%21%21'],
  ]) {
    r = await get(`/api/netease/login/qr/check${query}`);
    check(`login/qr/check invalid key (${label}) -> 400 invalid_request`, r.status === 400 && r.json && r.json.error === 'invalid_request', r.text);
  }
  r = await get('/api/netease/login/qr/check?key=00000000-0000-4000-8000-000000000000');
  check('login/qr/check unknown key -> 200, loggedIn:false, numeric code/message', r.status === 200 && r.json && r.json.loggedIn === false && typeof r.json.code === 'number' && typeof r.json.message === 'string', r.text);

  section('3. Static guard');
  r = await get('/.cache/netease/session.json');
  check('GET /.cache/netease/session.json -> 404 (session file is never served)', r.status === 404, `status ${r.status}`);

  section('4. Official playback (anonymous or stored session)');
  r = await get('/api/netease/audio-url?id=1330348068', 60000);
  check('audio-url free song 1330348068 -> 200 with playable https URL + additive fields', r.status === 200 && r.json && typeof r.json.url === 'string' && r.json.url.startsWith('https://') && r.json.id === '1330348068' && typeof r.json.source === 'string' && typeof r.json.official === 'boolean' && typeof r.json.trial === 'boolean' && typeof r.json.quality === 'string', `${r.status} ${r.json ? explain(r.json) : r.text.slice(0, 300)}`);
  if (r.status === 200 && r.json) console.log(`INFO  free song  1330348068 -> ${explain(r.json)}`);
  r = await get('/api/netease/audio-url?id=209228', 60000);
  // quality is optional: redirect resolvers (meting-*) report br:null, so no label is added.
  check('audio-url VIP song 209228 -> 200 with playable https URL + additive fields', r.status === 200 && r.json && typeof r.json.url === 'string' && r.json.url.startsWith('https://') && r.json.id === '209228' && typeof r.json.source === 'string' && typeof r.json.official === 'boolean' && typeof r.json.trial === 'boolean' && (r.json.quality === undefined || typeof r.json.quality === 'string'), `${r.status} ${r.json ? explain(r.json) : r.text.slice(0, 300)}`);
  if (r.status === 200 && r.json) {
    console.log(`INFO  VIP song   209228    -> ${explain(r.json)}`);
    if (r.json.source === 'official' && r.json.trial === false && r.json.vip === true) console.log(`INFO  VIP song returned FULL-LENGTH official audio (loggedIn=${r.json.loggedIn}).`);
    else if (r.json.trial === true) console.log('INFO  VIP song returned a 30s preview (anonymous, or account without VIP rights).');
    else console.log('INFO  VIP song came from a fallback resolver (official had no playable URL for this account).');
  }
  r = await get('/api/netease/audio-url?id=abc');
  check('audio-url invalid id -> 400 invalid_request', r.status === 400 && r.json && r.json.error === 'invalid_request', r.text);

  section('5. Leak audit + optional logout');
  const blob = texts.join('\n');
  check('no MUSIC_U / __csrf_token cookie material in any API response', !/MUSIC_U|__csrf_token|NMTID=|MUSIC_A=/.test(blob), (blob.match(/.{0,30}(MUSIC_U|__csrf_token|NMTID=|MUSIC_A=).{0,30}/) || [''])[0]);
  if (LOGOUT_FLAG) {
    r = await get('/api/netease/logout');
    check('GET /api/netease/logout -> 200 {loggedIn:false}', r.status === 200 && r.json && r.json.loggedIn === false, r.text);
    r = await get('/api/netease/login/status');
    check('login/status after logout -> loggedIn:false, profile:null', r.status === 200 && r.json && r.json.loggedIn === false && r.json.profile === null, r.text);
  } else {
    console.log(`SKIP  logout check (would clear a real stored login${wasLoggedIn ? '; a login IS currently stored' : ''}); re-run with --logout if clearing is intended.`);
  }
}

/**
 * Extra live check available only with --spawn. The throw-away server starts with a seeded
 * fake MUSIC_U in its temporary session file, so the first login/status must ask the real
 * account endpoint, be rejected, clear the session and delete that temp file. Only the
 * temp directory is ever touched; the real .cache/netease/session.json is never seeded.
 */
async function liveStaleSessionCheck(base, sessionFile) {
  section('0. Stale stored session rejected by the real account endpoint (seeded in temp dir)');
  let status = 0;
  let json = null;
  let text = '';
  try {
    const res = await fetch(`${base}/api/netease/login/status`, { signal: AbortSignal.timeout(40000) });
    status = res.status;
    text = await res.text();
    try { json = JSON.parse(text); } catch { json = null; }
  } catch (err) {
    text = String((err && err.message) || err);
  }
  check(
    'login/status with fake stored MUSIC_U -> 200 {loggedIn:false, profile:null, verified:true}',
    status === 200 && json && json.loggedIn === false && json.profile === null && json.verified === true,
    `${status} ${text.slice(0, 300)}`
  );
  let gone = false;
  try { await fsp.access(sessionFile); } catch { gone = true; }
  check('real account endpoint rejection removed the seeded session file', gone, gone ? 'session file removed' : 'session file still exists');
}

/**
 * Live suite entry. Without --spawn it checks a server that is already running
 * (--base / ECHOS_TEST_BASE / http://127.0.0.1:4174). With --spawn it starts its own
 * throw-away server on a free port with a temporary session file, so the real live
 * checks never touch the default .cache/netease/session.json and never need port 4173/4174.
 */
async function runLiveSuite() {
  const explicitBase = argValue('--base', process.env.ECHOS_TEST_BASE || '');
  const spawnOwn = argv.includes('--spawn');
  let base = String(explicitBase || (spawnOwn ? '' : 'http://127.0.0.1:4174')).replace(/\/+$/, '');
  let temp = null;
  if (spawnOwn) {
    const dir = path.join(ROOT, '.cache', 'netease', `live-test-${process.pid}-${Date.now()}`);
    const sessionFile = path.join(dir, 'session.json');
    await fsp.rm(dir, { recursive: true, force: true });
    await fsp.mkdir(dir, { recursive: true });
    // Seed a fake login in the TEMP session file only, to prove the real account endpoint
    // rejects it and the server cleans up (see liveStaleSessionCheck).
    await fsp.writeFile(
      sessionFile,
      JSON.stringify({
        version: 1,
        savedAt: Date.now(),
        verifiedAt: 0,
        profile: { userId: 1, nickname: 'stale-test', avatarUrl: '', backgroundUrl: '', signature: '', vipType: 0, isVip: false },
        cookies: { MUSIC_U: `stale-invalid-${Date.now()}` },
      }),
      { mode: 0o600 }
    );
    const server = await startServer(
      {
        ECHOS_NETEASE_SESSION_FILE: sessionFile,
        // Throw-away cache too, so live checks never read/write the app's real .cache/netease cache.
        ECHOS_CACHE_DIR: path.join(dir, 'cache'),
        // Realistic production-ish timings (startServer's test overrides are otherwise fine).
        ECHOS_NETEASE_LOGIN_POLL_CACHE_MS: '1000',
        ECHOS_NETEASE_STATUS_TTL_MS: '60000',
      },
      path.join(dir, 'server.log')
    );
    temp = { dir, server, sessionFile };
    base = server.base;
  }
  try {
    if (temp) await liveStaleSessionCheck(base, temp.sessionFile);
    await runLiveChecks(base);
  } finally {
    if (temp) {
      await temp.server.stop().catch(() => {});
      await fsp.rm(temp.dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

// --- entry point -------------------------------------------------------------
try {
  if (LIVE_MODE) await runLiveSuite();
  else await runMockSuite();
} catch (err) {
  console.error(`\nSuite crashed: ${(err && err.stack) || err}`);
  process.exitCode = 1;
}
summaryAndExit();
