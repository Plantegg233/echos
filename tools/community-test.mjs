/* Echos — community stats / changelog / hosted search+album / hosted audio-url checks.
   Run with the bundled Node (or any Node >= 20):
     node echos/tools/community-test.mjs

   Everything is local: the hosted handler (serverless/netease-api.mjs) is invoked
   in-process with a temp file store + a loopback mock NetEase upstream, and the
   local server (server.mjs) is spawned as a short-lived child on a free port.
   No real network / credentials are needed. */
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handleRequest } from '../serverless/netease-api.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SERVER_PATH = path.join(ROOT, 'server.mjs');
const SECRET = 'community-test-secret-0123456789abcdefghijklmnopqrstuvwxyz';
const ADMIN_ID = 1339611742;
const OTHER_ID = 42;
const PUBLIC_SKIP = 'qijieya,gdstudio,injahow,meting-qijieya,meting-injahow';

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed += 1; console.log(`PASS  ${name}`); }
  else {
    failed += 1;
    const extra = detail === undefined ? '' : ` :: ${String(detail).slice(0, 500)}`;
    failures.push(`${name}${extra}`);
    console.log(`FAIL  ${name}${extra}`);
  }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- forged serverless session token (mirrors netease-api.mjs sealToken) ---
async function forgeSession(userId, { exp = Date.now() + 3600 * 1000, cookies } = {}) {
  const b64url = (bytes) => Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const digest = await crypto.webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(`echos-online-auth:v1:session:${SECRET}`));
  const key = await crypto.webcrypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = crypto.webcrypto.getRandomValues(new Uint8Array(12));
  const payload = {
    v: 1, typ: 's', exp,
    profile: { userId, nickname: `User ${userId}`, vipType: userId === ADMIN_ID ? 11 : 0 },
  };
  if (cookies) payload.cookies = cookies;
  const cipher = new Uint8Array(await crypto.webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(payload))));
  const out = new Uint8Array(iv.length + cipher.length);
  out.set(iv, 0);
  out.set(cipher, iv.length);
  return b64url(out);
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// --- loopback mock NetEase upstream ---
function startMockUpstream() {
  const stats = { search: 0, album: 0, song: 0, account: 0 };
  const albumSummary = {
    id: 7001, name: '测试专辑', artists: [{ id: 1, name: '歌手甲' }], artist: { id: 1, name: '歌手甲' },
    picUrl: 'http://p1.music.126.net/mock-cover.jpg', publishTime: 1600000000000, size: 10, company: '测试唱片',
  };
  const albumDetail = {
    album: {
      id: 7001, name: '测试专辑', artists: [{ id: 1, name: '歌手甲' }], artist: { id: 1, name: '歌手甲' },
      picUrl: 'http://p1.music.126.net/mock-cover.jpg', publishTime: 1600000000000, size: 2, company: '测试唱片',
      description: '<p>介绍 &amp; 详情</p>',
    },
    songs: [
      { id: 9001, no: 1, name: '第一首', ar: [{ name: '歌手甲' }], dt: 200000 },
      { id: 9002, no: 2, name: '第二首', ar: [{ name: '歌手甲' }], dt: 180000 },
    ],
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url, 'http://127.0.0.1');
      const send = (status, obj) => {
        const text = JSON.stringify(obj);
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
        res.end(text);
      };
      if (req.method === 'GET' && (url.pathname === '/api/search/get/web' || url.pathname === '/api/cloudsearch/pc')) {
        stats.search += 1;
        return send(200, { code: 200, result: { albums: [albumSummary, { ...albumSummary, id: 7002, name: '第二张' }] } });
      }
      if (req.method === 'GET' && url.pathname === '/api/w/nuser/account/get') {
        stats.account += 1;
        return send(200, { code: 200, profile: { userId: ADMIN_ID, nickname: '站点作者', vipType: 11, avatarUrl: 'https://p1.music.126.net/a.jpg' } });
      }
      const albumMatch = /^\/api\/v1\/album\/(\d+)$/.exec(url.pathname) || /^\/api\/album\/(\d+)$/.exec(url.pathname);
      if (req.method === 'GET' && albumMatch) {
        stats.album += 1;
        if (albumMatch[1] === '404') return send(200, { code: 404, message: 'not found' });
        return send(200, { code: 200, ...albumDetail });
      }
      if (req.method === 'POST' && url.pathname === '/api/song/enhance/player/url/v1') {
        stats.song += 1;
        const form = new URLSearchParams(body);
        const ids = JSON.parse(form.get('ids') || '[]');
        const id = Number(ids[0]);
        const cookie = String(req.headers.cookie || '');
        const loggedIn = /MUSIC_U=(?!\s*(?:;|$))[^;]+/.test(cookie);
        const base = (url.pathname === '/api/song/enhance/player/url/v1') ? {} : {};
        const anonTrial = { id, url: 'https://m801.music.126.net/mock/trial.mp3', br: 128000, size: 960000, type: 'mp3', level: 'standard', fee: 1, code: 200, freeTrialInfo: { start: 0, end: 30 } };
        const userFull = { id, url: 'https://m801.music.126.net/mock/full.flac', br: 999000, size: 30000000, type: 'flac', level: 'lossless', fee: 1, code: 200 };
        const freeFull = { id, url: 'https://m801.music.126.net/mock/free.mp3', br: 320000, size: 5120000, type: 'mp3', level: 'exhigh', fee: 0, code: 200 };
        let item;
        if (id === 1003) item = { id, url: null, br: 0, size: 0, type: null, level: null, fee: 1, code: 404 };
        else if (id === 1002) item = loggedIn ? userFull : anonTrial;
        else item = freeFull;
        return send(200, { code: 200, data: [{ ...base, ...item }] });
      }
      return send(200, { code: 200 });
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, stats, base: `http://127.0.0.1:${port}` });
    });
  });
}

function serverlessCall(env, base) {
  return async function call(method, pathname, { body, token, headers = {} } = {}) {
    const h = { ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (token) h.Authorization = `Bearer ${token}`;
    const request = new Request(`${base}${pathname}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    });
    const response = await handleRequest(request, env);
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    return { status: response.status, json, text, headers: response.headers };
  };
}

// ---------------------------------------------------------------------------
async function run() {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'echos-community-'));
  const mock = await startMockUpstream();
  const visitor1 = 'visitor-11111111';
  const visitor2 = 'visitor-22222222';

  try {
    // =====================================================================
    console.log('\n== serverless: search / album ==');
    const communityFile = path.join(tmpDir, 'community.json');
    const recsFile = path.join(tmpDir, 'recs.json');
    const env = {
      ECHOS_SESSION_SECRET: SECRET,
      ECHOS_COMMUNITY_FILE: communityFile,
      ECHOS_RECS_FILE: recsFile,
      ECHOS_NETEASE_API_BASE: mock.base,
    };
    const call = serverlessCall(env, 'https://echos.test');
    const adminToken = await forgeSession(ADMIN_ID);
    const otherToken = await forgeSession(OTHER_ID);

    let r = await call('GET', '/api/netease/search?q=%E5%91%A8%E6%9D%B0%E4%BC%A6&limit=2');
    const a0 = r.json && r.json.albums && r.json.albums[0];
    check('serverless search -> 200 {source:"netease", query, albums:[2 normalized]}',
      r.status === 200 && r.json.source === 'netease' && r.json.query === '周杰伦' && r.json.albums.length === 2 &&
      a0.id === '7001' && a0.name === '测试专辑' && a0.artist === '歌手甲' && Array.isArray(a0.artists) && Array.isArray(a0.artistIds) &&
      a0.cover === 'https://p1.music.126.net/mock-cover.jpg' && typeof a0.year === 'number' && /^\d{4}-\d{2}-\d{2}$/.test(a0.releaseDate) &&
      a0.trackCount === 10 && a0.source === 'netease',
      r.text);
    const searchCallsAfterFirst = mock.stats.search;
    r = await call('GET', '/api/netease/search?q=%E5%91%A8%E6%9D%B0%E4%BC%A6&limit=2');
    check('serverless search repeat -> 200 and served from the warm-instance cache (no new upstream call)',
      r.status === 200 && r.json.albums.length === 2 && mock.stats.search === searchCallsAfterFirst, `${r.status} calls=${mock.stats.search}`);
    check('serverless search actually hit the upstream once', searchCallsAfterFirst === 1, String(searchCallsAfterFirst));
    await call('GET', '/api/netease/search?q=%E5%91%A8%E6%9D%B0%E4%BC%A6&limit=2');

    r = await call('GET', '/api/netease/search');
    check('serverless search missing q -> 400 invalid_request (English message identical to local)',
      r.status === 400 && r.json.error === 'invalid_request' && r.json.message === 'Missing search query parameter "q".', r.text);
    r = await call('GET', `/api/netease/search?q=${'a'.repeat(101)}`);
    check('serverless search q > 100 chars -> 400 "Search query is too long (max 100 characters)."',
      r.status === 400 && r.json.error === 'invalid_request' && r.json.message === 'Search query is too long (max 100 characters).', r.text);

    r = await call('GET', '/api/netease/album/7001');
    const alb = r.json && r.json.album;
    check('serverless album/7001 -> 200 {source:"netease", album:{id:"7001",tracks:[2],description}}',
      r.status === 200 && r.json.source === 'netease' && alb.id === '7001' && alb.name === '测试专辑' &&
      alb.trackCount === 2 && Array.isArray(alb.tracks) && alb.tracks.length === 2 && alb.tracks[0].id === '9001' &&
      alb.tracks[0].name === '第一首' && alb.tracks[0].no === 1 && alb.tracks[0].durationMs === 200000 &&
      alb.tracks[0].artist === '歌手甲' && alb.description === '介绍 & 详情' && alb.source === 'netease' && typeof alb.fetchedAt === 'string',
      r.text);
    const albumCallsAfterFirst = mock.stats.album;
    r = await call('GET', '/api/netease/album/7001');
    check('serverless album repeat -> 200 and cached (no new upstream call)',
      r.status === 200 && r.json.album.id === '7001' && mock.stats.album === albumCallsAfterFirst, `${r.status} calls=${mock.stats.album}`);
    check('serverless album actually hit the upstream once', albumCallsAfterFirst === 1, String(albumCallsAfterFirst));

    r = await call('GET', '/api/netease/album/not-a-number');
    check('serverless album invalid id -> 400 {error:"invalid_request", message:"Album id must be a number."}',
      r.status === 400 && r.json.error === 'invalid_request' && r.json.message === 'Album id must be a number.', r.text);
    r = await call('GET', '/api/netease/album/404');
    check('serverless album unknown -> 404 {error:"album_not_found", source:"netease"}',
      r.status === 404 && r.json.error === 'album_not_found' && r.json.source === 'netease', r.text);

    // =====================================================================
    console.log('\n== serverless: community stats ==');
    r = await call('GET', '/api/community/stats');
    check('GET /api/community/stats empty -> 200 {ok:true, visits:0, albums:0}',
      r.status === 200 && r.json.ok === true && r.json.visits === 0 && r.json.albums === 0, r.text);
    r = await call('POST', '/api/community/stats', { body: { event: 'visit', visitorId: visitor1 } });
    check('POST visit -> 200 {ok:true, visits:1, albums:0, counted:true}',
      r.status === 200 && r.json.ok === true && r.json.visits === 1 && r.json.albums === 0 && r.json.counted === true, r.text);
    r = await call('POST', '/api/community/stats', { body: { event: 'visit', visitorId: visitor1 } });
    check('POST visit repeat same day -> counted:false, visits stays 1',
      r.status === 200 && r.json.counted === false && r.json.visits === 1, r.text);
    r = await call('POST', '/api/community/stats', { body: { event: 'album-added', visitorId: visitor1, albumId: 'album-A' } });
    check('POST album-added {albumId:"album-A"} -> albums:1 counted:true',
      r.status === 200 && r.json.counted === true && r.json.albums === 1 && r.json.visits === 1, r.text);
    r = await call('POST', '/api/community/stats', { body: { event: 'album-added', visitorId: visitor1, albumId: 'album-A' } });
    check('POST album-added same visitor+album -> counted:false, albums stays 1',
      r.status === 200 && r.json.counted === false && r.json.albums === 1, r.text);
    r = await call('POST', '/api/community/stats', { body: { event: 'album-added', visitorId: visitor1, albumId: 'album-B' } });
    check('POST album-added same visitor different album -> counted:true, albums:2',
      r.status === 200 && r.json.counted === true && r.json.albums === 2, r.text);
    r = await call('POST', '/api/community/stats', { body: { event: 'album-added', visitorId: visitor2, albumId: 'album-A' } });
    check('POST album-added different visitor same album -> counted:true, albums:3',
      r.status === 200 && r.json.counted === true && r.json.albums === 3, r.text);
    r = await call('POST', '/api/community/stats', { body: { event: 'album-added', visitorId: visitor2 } });
    check('POST album-added without albumId -> dedupes visitor-only, counted:true, albums:4',
      r.status === 200 && r.json.counted === true && r.json.albums === 4, r.text);
    r = await call('POST', '/api/community/stats', { body: { event: 'album-added', visitorId: visitor2, albumId: '' } });
    check('POST album-added empty albumId -> treated as visitor-only (duplicate, counted:false)',
      r.status === 200 && r.json.counted === false && r.json.albums === 4, r.text);

    r = await call('GET', '/api/community/stats');
    check('GET stats after events -> {visits:1, albums:4}',
      r.status === 200 && r.json.visits === 1 && r.json.albums === 4, r.text);

    r = await call('POST', '/api/community/stats', { body: { event: 'bogus', visitorId: visitor1 } });
    check('POST bad event -> 400 invalid_request', r.status === 400 && r.json.error === 'invalid_request', r.text);
    r = await call('POST', '/api/community/stats', { body: { event: 'visit', visitorId: 'short' } });
    check('POST visitorId too short -> 400 invalid_request', r.status === 400 && r.json.error === 'invalid_request', r.text);
    r = await call('POST', '/api/community/stats', { body: { event: 'visit', visitorId: 12345678 } });
    check('POST non-string visitorId -> 400 invalid_request', r.status === 400 && r.json.error === 'invalid_request', r.text);
    r = await call('POST', '/api/community/stats', { body: { event: 'album-added', visitorId: visitor1, albumId: 12345 } });
    check('POST non-string albumId -> 400 invalid_request', r.status === 400 && r.json.error === 'invalid_request', r.text);
    r = await call('POST', '/api/community/stats', { body: { event: 'album-added', visitorId: visitor1, albumId: 'x'.repeat(161) } });
    check('POST albumId > 160 chars -> 400 invalid_request', r.status === 400 && r.json.error === 'invalid_request', r.text);
    r = await call('POST', '/api/community/stats', { body: { event: 'album-added', visitorId: visitor1, albumId: 'line\nbreak' } });
    check('POST albumId with control chars -> 400 invalid_request', r.status === 400 && r.json.error === 'invalid_request', r.text);
    r = await call('POST', '/api/community/stats', { body: '{not json' });
    check('POST malformed JSON body -> 400 invalid_request', r.status === 400 && r.json.error === 'invalid_request', r.text);

    const storedRaw = await fsp.readFile(communityFile, 'utf8');
    const stored = JSON.parse(storedRaw);
    check('stats file stores only hashed visitor/album keys (raw visitorId absent), counters persisted',
      !storedRaw.includes(visitor1) && !storedRaw.includes('album-A') && stored.visits === 1 && stored.albums === 4 &&
      stored.visitKeys.length === 1 && stored.albumKeys.length === 4,
      storedRaw.slice(0, 300));

    // =====================================================================
    console.log('\n== serverless: admin + changelog ==');
    r = await call('GET', '/api/community/admin');
    check('GET /api/community/admin without token -> 401 login_required',
      r.status === 401 && r.json.error === 'login_required', r.text);
    r = await call('GET', '/api/community/admin', { token: 'not-a-token' });
    check('GET /api/community/admin invalid token -> 401 login_required',
      r.status === 401 && r.json.error === 'login_required', r.text);
    r = await call('GET', '/api/community/admin', { token: otherToken });
    check('GET /api/community/admin non-admin -> 403 forbidden', r.status === 403 && r.json.error === 'forbidden', r.text);
    r = await call('GET', '/api/community/admin', { token: adminToken });
    check('GET /api/community/admin admin -> 200 {ok:true, admin:true, profile:{userId}}',
      r.status === 200 && r.json.ok === true && r.json.admin === true && r.json.profile && String(r.json.profile.userId) === String(ADMIN_ID), r.text);

    r = await call('POST', '/api/changelog', { body: { title: 'x' } });
    check('POST /api/changelog without token -> 401 login_required', r.status === 401 && r.json.error === 'login_required', r.text);
    r = await call('POST', '/api/changelog', { token: otherToken, body: { title: 'x' } });
    check('POST /api/changelog non-admin -> 403 forbidden (admin userId message)',
      r.status === 403 && r.json.error === 'forbidden' && r.json.message === '只有站点作者可以管理更新日志。', r.text);

    const sentAt = Date.now();
    r = await call('POST', '/api/changelog', {
      token: adminToken,
      body: {
        version: 'v2.0', title: '回声社区上线', body: '第一行\n第二行', note: '备注',
        updatedAt: '2000-01-01T00:00:00.000Z', createdAt: '2000-01-01T00:00:00.000Z',
        id: 'client-id', junk: true,
      },
    });
    const e1 = r.json && r.json.entry;
    check('POST /api/changelog admin -> 201 {ok:true, entry}: server id/createdAt, explicit ISO updatedAt honoured, client id/createdAt ignored',
      r.status === 201 && r.json.ok === true && e1 && typeof e1.id === 'string' && e1.id !== 'client-id' && e1.id.length > 8 &&
      e1.version === 'v2.0' && e1.title === '回声社区上线' && e1.body === '第一行\n第二行' && e1.note === '备注' &&
      e1.updatedAt === '2000-01-01T00:00:00.000Z' && !e1.createdAt.startsWith('2000') &&
      Math.abs(Date.parse(e1.createdAt) - sentAt) < 5000,
      r.text);
    await sleep(1100);
    r = await call('POST', '/api/changelog', { token: adminToken, body: { title: '第二条' } });
    const e2 = r.json && r.json.entry;
    check('POST /api/changelog minimal body -> 201, version/body/note default to ""',
      r.status === 201 && e2 && e2.title === '第二条' && e2.version === '' && e2.body === '' && e2.note === '', r.text);

    r = await call('GET', '/api/changelog');
    check('GET /api/changelog public -> 200 {ok:true, entries} newest first, only whitelisted fields',
      r.status === 200 && r.json.ok === true && Array.isArray(r.json.entries) && r.json.entries.length === 2 &&
      r.json.entries[0].id === e2.id && r.json.entries[1].id === e1.id &&
      Object.keys(r.json.entries[0]).sort().join(',') === 'body,createdAt,id,note,title,updatedAt,version',
      r.text);

    r = await call('POST', '/api/changelog', { token: adminToken, body: { title: '' } });
    check('POST /api/changelog empty title -> 400 invalid_request', r.status === 400 && r.json.error === 'invalid_request', r.text);
    r = await call('POST', '/api/changelog', { token: adminToken, body: { title: 'x'.repeat(161) } });
    check('POST /api/changelog title > 160 -> 400 invalid_request', r.status === 400 && r.json.error === 'invalid_request', r.text);
    r = await call('POST', '/api/changelog', { token: adminToken, body: { title: 't', body: 'x'.repeat(8001) } });
    check('POST /api/changelog body > 8000 -> 400 invalid_request', r.status === 400 && r.json.error === 'invalid_request', r.text);

    r = await call('PATCH', `/api/changelog/${encodeURIComponent(e1.id)}`, { token: otherToken, body: { title: 'hack' } });
    check('PATCH /api/changelog/:id non-admin -> 403 forbidden', r.status === 403 && r.json.error === 'forbidden', r.text);
    r = await call('PATCH', `/api/changelog/${encodeURIComponent(e1.id)}`, { body: { title: 'hack' } });
    check('PATCH /api/changelog/:id without token -> 401 login_required', r.status === 401 && r.json.error === 'login_required', r.text);
    await sleep(1100);
    const patchAt = Date.now();
    r = await call('PATCH', `/api/changelog/${encodeURIComponent(e1.id)}`, {
      token: adminToken, body: { title: '回声社区上线（修订）', updatedAt: '2099-01-01T00:00:00.000Z' },
    });
    const e1b = r.json && r.json.entry;
    check('PATCH admin -> 200 {ok:true, entry}: title updated, createdAt preserved, explicit ISO updatedAt honoured',
      r.status === 200 && r.json.ok === true && e1b.id === e1.id && e1b.title === '回声社区上线（修订）' &&
      e1b.createdAt === e1.createdAt && e1b.updatedAt === '2099-01-01T00:00:00.000Z' &&
      e1b.version === 'v2.0' && e1b.body === e1.body,
      r.text);
    r = await call('GET', '/api/changelog');
    check('GET /api/changelog after PATCH -> patched entry moves to top',
      r.status === 200 && r.json.entries[0].id === e1.id, r.text);
    r = await call('PATCH', `/api/changelog/${encodeURIComponent(e1.id)}`, { token: adminToken, body: {} });
    check('PATCH no fields -> 400 invalid_request', r.status === 400 && r.json.error === 'invalid_request', r.text);
    r = await call('PATCH', `/api/changelog/${encodeURIComponent(e1.id)}`, { token: adminToken, body: { updatedAt: '2030-01-01T00:00:00.000Z' } });
    check('PATCH only updatedAt -> 200, normalised to exact-second ISO',
      r.status === 200 && r.json.entry && r.json.entry.updatedAt === '2030-01-01T00:00:00.000Z', r.text);
    const invalidAt = Date.now();
    r = await call('PATCH', `/api/changelog/${encodeURIComponent(e1.id)}`, {
      token: adminToken, body: { note: '时间回退', updatedAt: 'not-a-date', createdAt: '2000-01-01T00:00:00.000Z' },
    });
    const e1c = r.json && r.json.entry;
    check('PATCH invalid updatedAt -> falls back to server-now; createdAt stays server-set',
      r.status === 200 && e1c && Math.abs(Date.parse(e1c.updatedAt) - invalidAt) < 5000 &&
      e1c.createdAt === e1.createdAt && e1c.note === '时间回退', r.text);
    r = await call('PATCH', '/api/changelog/no-such-id', { token: adminToken, body: { title: 'x' } });
    check('PATCH unknown id -> 404 not_found', r.status === 404 && r.json.error === 'not_found', r.text);

    r = await call('DELETE', `/api/changelog/${encodeURIComponent(e2.id)}`, { token: otherToken });
    check('DELETE /api/changelog/:id non-admin -> 403 forbidden', r.status === 403 && r.json.error === 'forbidden', r.text);
    r = await call('DELETE', `/api/changelog/${encodeURIComponent(e2.id)}`);
    check('DELETE /api/changelog/:id without token -> 401 login_required', r.status === 401 && r.json.error === 'login_required', r.text);
    r = await call('DELETE', '/api/changelog/no-such-id', { token: adminToken });
    check('DELETE unknown id -> 404 not_found', r.status === 404 && r.json.error === 'not_found', r.text);
    r = await call('DELETE', `/api/changelog/${encodeURIComponent(e2.id)}`, { token: adminToken });
    check('DELETE admin -> 200 {ok:true, deleted:id}',
      r.status === 200 && r.json.ok === true && r.json.deleted === e2.id, r.text);
    r = await call('GET', '/api/changelog');
    check('GET /api/changelog after DELETE -> only the remaining entry', r.status === 200 && r.json.entries.length === 1 && r.json.entries[0].id === e1.id, r.text);

    // CORS: PATCH + Authorization allowed on both the handler's preflight and errors
    let opt = await call('OPTIONS', '/api/changelog/anything', { headers: { Origin: 'https://echos.example', 'Access-Control-Request-Method': 'PATCH' } });
    let acao = opt.headers.get('access-control-allow-origin');
    let methods = opt.headers.get('access-control-allow-methods') || '';
    let allowHeaders = opt.headers.get('access-control-allow-headers') || '';
    check('OPTIONS /api/changelog/anything -> 204, CORS allows PATCH + Authorization',
      opt.status === 204 && (acao === '*' || acao === 'https://echos.example') && /\bPATCH\b/.test(methods) &&
      /\bAuthorization\b/i.test(allowHeaders) && /\bContent-Type\b/i.test(allowHeaders),
      `acao=${acao} methods=${methods} headers=${allowHeaders}`);

    // =====================================================================
    console.log('\n== serverless: audio-url (verified session, official first) ==');
    const fullToken = await forgeSession(ADMIN_ID, { cookies: { MUSIC_U: 'GOOD_TOKEN_A' } });
    const t0 = Date.now();
    r = await call('GET', '/api/netease/audio-url?id=1001', { token: fullToken });
    check('serverless audio-url 1001 signed-in -> 200 official full FIRST (no resolver wait)',
      r.status === 200 && r.json.id === '1001' && r.json.source === 'official' && r.json.official === true &&
      r.json.trial === false && r.json.loggedIn === true && r.json.url === 'https://m801.music.126.net/mock/free.mp3' &&
      r.json.br === 320000 && /exhigh/.test(r.json.level || '') && Date.now() - t0 < 3000,
      `${r.text} (${Date.now() - t0}ms)`);
    const songCallsBefore = mock.stats.song;
    r = await call('GET', '/api/netease/audio-url?id=1002', { token: fullToken });
    check('serverless audio-url 1002 signed-in VIP (session cookie) -> 200 full FLAC, trial:false',
      r.status === 200 && r.json.source === 'official' && r.json.trial === false && r.json.vip === true &&
      r.json.br === 999000 && r.json.url === 'https://m801.music.126.net/mock/full.flac' && r.json.loggedIn === true,
      r.text);
    check('serverless audio-url sent the session cookie upstream', mock.stats.song === songCallsBefore + 1, String(mock.stats.song));

    // trial-only account: public resolvers skipped -> trial returned, tried lists official
    const anonToken = await forgeSession(ADMIN_ID);
    r = await call('GET', `/api/netease/audio-url?id=1002&skip=${PUBLIC_SKIP}`, { token: anonToken });
    check('serverless audio-url 1002 trial-only account + public skipped -> 200 official 30s trial',
      r.status === 200 && r.json.source === 'official' && r.json.official === true && r.json.trial === true &&
      r.json.trialInfo && r.json.trialInfo.start === 0 && r.json.trialInfo.end === 30 &&
      r.json.url === 'https://m801.music.126.net/mock/trial.mp3', r.text);
    r = await call('GET', `/api/netease/audio-url?id=1003&skip=${PUBLIC_SKIP}`, { token: anonToken });
    check('serverless audio-url 1003 no URL + public skipped -> 404 audio_unavailable, tried only official',
      r.status === 404 && r.json.error === 'audio_unavailable' && Array.isArray(r.json.tried) &&
      r.json.tried.length === 1 && r.json.tried[0].source === 'official' && /no official URL/i.test(r.json.tried[0].error || ''),
      r.text);
    r = await call('GET', '/api/netease/audio-url?id=1001');
    check('serverless audio-url without Bearer session -> 401 login_required (never trusts anonymous/VIP markers)',
      r.status === 401 && r.json.error === 'login_required', r.text);
    r = await call('GET', '/api/netease/audio-url?id=1001', { token: 'forged' });
    check('serverless audio-url invalid Bearer -> 401 login_required', r.status === 401 && r.json.error === 'login_required', r.text);
    r = await call('GET', '/api/netease/audio-url?id=abc', { token: fullToken });
    check('serverless audio-url invalid id -> 400 invalid_request', r.status === 400 && r.json.error === 'invalid_request', r.text);
    const expired = await forgeSession(ADMIN_ID, { exp: Date.now() - 1000 });
    r = await call('GET', '/api/netease/audio-url?id=1001', { token: expired });
    check('serverless audio-url expired session token -> 401 login_required', r.status === 401 && r.json.error === 'login_required', r.text);

    // =====================================================================
    console.log('\n== local server: community / changelog / catalog (short-lived child) ==');
    const localSessionFile = path.join(tmpDir, 'local-session-admin.json');
    await fsp.writeFile(localSessionFile, JSON.stringify({
      version: 1, savedAt: Date.now(), verifiedAt: Date.now(),
      profile: { userId: ADMIN_ID, nickname: '本地作者', vipType: 0 },
      cookies: { MUSIC_U: 'TEST_SESSION_COOKIE' },
    }), 'utf8');
    const localCommunityFile = path.join(tmpDir, 'local-community.json');
    const port = await getFreePort();
    const base = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, [SERVER_PATH], {
      env: {
        ...process.env,
        PORT: String(port),
        ECHOS_COMMUNITY_FILE: localCommunityFile,
        ECHOS_RECS_FILE: recsFile,
        ECHOS_NETEASE_SESSION_FILE: localSessionFile,
        ECHOS_CACHE_DIR: path.join(tmpDir, 'local-cache'),
        ECHOS_NETEASE_API_BASE: mock.base,
        ECHOS_NETEASE_LOGIN_BASE: mock.base,
      },
      stdio: 'ignore',
      windowsHide: true,
    });
    let childError = null;
    child.once('error', (err) => { childError = err; });
    try {
      let ready = false;
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        if (child.exitCode !== null || childError) break;
        try {
          const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1000) });
          const json = await res.json().catch(() => null);
          if (res.status === 200 && json && json.ok) { ready = true; break; }
        } catch { /* not up yet */ }
        await sleep(150);
      }
      check('local server child starts and /api/health responds', ready, childError && childError.message);
      if (ready) {
        const lcall = async (method, pathname, { body, headers = {} } = {}) => {
          const h = { Accept: 'application/json', ...headers };
          if (body !== undefined) h['Content-Type'] = 'application/json';
          const response = await fetch(`${base}${pathname}`, {
            method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(10000),
          });
          const text = await response.text();
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
          return { status: response.status, json, text, headers: response.headers };
        };

        r = await lcall('GET', '/api/community/stats');
        check('local GET /api/community/stats -> 200 {ok:true, visits:0, albums:0}',
          r.status === 200 && r.json.ok === true && r.json.visits === 0 && r.json.albums === 0, r.text);
        r = await lcall('POST', '/api/community/stats', { body: { event: 'visit', visitorId: visitor1 } });
        check('local POST visit -> counted:true visits:1',
          r.status === 200 && r.json.counted === true && r.json.visits === 1, r.text);
        r = await lcall('POST', '/api/community/stats', { body: { event: 'visit', visitorId: visitor1 } });
        check('local POST visit repeat -> counted:false visits:1',
          r.status === 200 && r.json.counted === false && r.json.visits === 1, r.text);
        r = await lcall('POST', '/api/community/stats', { body: { event: 'album-added', visitorId: visitor1, albumId: 'local-album-1' } });
        check('local POST album-added with albumId -> counted:true albums:1',
          r.status === 200 && r.json.counted === true && r.json.albums === 1, r.text);
        r = await lcall('POST', '/api/community/stats', { body: { event: 'visit', visitorId: 'x' } });
        check('local POST invalid visitorId -> 400 invalid_request', r.status === 400 && r.json.error === 'invalid_request', r.text);

        r = await lcall('GET', '/api/community/admin');
        check('local GET /api/community/admin uses stored session -> 200 {ok:true, admin:true, profile}',
          r.status === 200 && r.json.ok === true && r.json.admin === true && r.json.profile && String(r.json.profile.userId) === String(ADMIN_ID), r.text);

        r = await lcall('POST', '/api/changelog', { body: { version: 'v3', title: '本地更新', body: '内容', note: 'n', updatedAt: '2000-01-01T00:00:00.000Z' } });
        const le = r.json && r.json.entry;
        check('local POST /api/changelog (stored admin session, no Bearer) -> 201, explicit updatedAt honoured, createdAt server-set',
          r.status === 201 && r.json.ok === true && le && le.title === '本地更新' && le.version === 'v3' &&
          le.updatedAt === '2000-01-01T00:00:00.000Z' && !le.createdAt.startsWith('2000'), r.text);
        r = await lcall('GET', '/api/changelog');
        check('local GET /api/changelog public -> 200 entries[1]', r.status === 200 && r.json.entries.length === 1 && r.json.entries[0].id === le.id, r.text);
        r = await lcall('PATCH', `/api/changelog/${encodeURIComponent(le.id)}`, { body: { note: '改过的备注' } });
        check('local PATCH /api/changelog/:id -> 200 {ok:true, entry}', r.status === 200 && r.json.entry.note === '改过的备注' && r.json.entry.createdAt === le.createdAt, r.text);
        r = await lcall('PATCH', '/api/changelog/nope', { body: { note: 'x' } });
        check('local PATCH unknown changelog id -> 404 not_found', r.status === 404 && r.json.error === 'not_found', r.text);
        r = await lcall('DELETE', `/api/changelog/${encodeURIComponent(le.id)}`);
        check('local DELETE /api/changelog/:id -> 200 {ok:true, deleted:id}', r.status === 200 && r.json.deleted === le.id, r.text);
        r = await lcall('GET', '/api/changelog');
        check('local GET /api/changelog after DELETE -> []', r.status === 200 && r.json.entries.length === 0, r.text);

        r = await lcall('OPTIONS', '/api/changelog/whatever');
        check('local OPTIONS -> 204, CORS allows PATCH + Authorization',
          r.status === 204 && /\bPATCH\b/.test(r.headers.get('access-control-allow-methods') || '') &&
          /\bAuthorization\b/i.test(r.headers.get('access-control-allow-headers') || ''),
          JSON.stringify({ methods: r.headers.get('access-control-allow-methods'), headers: r.headers.get('access-control-allow-headers') }));

        // local search/album through the shared normalizers + mock upstream
        r = await lcall('GET', '/api/netease/search?q=%E6%B5%8B%E8%AF%95&limit=2');
        const la = r.json && r.json.albums && r.json.albums[0];
        check('local GET /api/netease/search -> 200 normalized albums',
          r.status === 200 && r.json.source === 'netease' && r.json.query === '测试' && r.json.albums.length === 2 &&
          la.id === '7001' && la.name === '测试专辑' && la.cover === 'https://p1.music.126.net/mock-cover.jpg' &&
          la.source === 'netease' && typeof la.year === 'number', r.text);
        r = await lcall('GET', '/api/netease/album/7001');
        check('local GET /api/netease/album/7001 -> 200 album with 2 tracks',
          r.status === 200 && r.json.source === 'netease' && r.json.album.id === '7001' && r.json.album.tracks.length === 2 &&
          r.json.album.tracks[0].id === '9001', r.text);

        // local signed-in VIP: official first -> full lossless (mock returns full when the session cookie is sent)
        r = await lcall('GET', '/api/netease/audio-url?id=1002');
        check('local audio-url 1002 with stored session -> official full FLAC first (trial:false, loggedIn:true)',
          r.status === 200 && r.json.source === 'official' && r.json.official === true && r.json.trial === false &&
          r.json.loggedIn === true && r.json.vip === true && r.json.br === 999000 &&
          r.json.url === 'https://m801.music.126.net/mock/full.flac', r.text);
      }
    } finally {
      try { child.kill(); } catch { /* ignore */ }
    }

    // non-admin local session: writes denied, and a forged admin Bearer is ignored in local mode
    const otherSessionFile = path.join(tmpDir, 'local-session-other.json');
    await fsp.writeFile(otherSessionFile, JSON.stringify({
      version: 1, savedAt: Date.now(), verifiedAt: Date.now(),
      profile: { userId: OTHER_ID, nickname: '普通用户', vipType: 0 },
      cookies: { MUSIC_U: 'TEST_SESSION_COOKIE' },
    }), 'utf8');
    const port2 = await getFreePort();
    const base2 = `http://127.0.0.1:${port2}`;
    const child2 = spawn(process.execPath, [SERVER_PATH], {
      env: {
        ...process.env,
        PORT: String(port2),
        ECHOS_COMMUNITY_FILE: path.join(tmpDir, 'local-community-2.json'),
        ECHOS_RECS_FILE: recsFile,
        ECHOS_NETEASE_SESSION_FILE: otherSessionFile,
        ECHOS_CACHE_DIR: path.join(tmpDir, 'local-cache-2'),
        ECHOS_NETEASE_API_BASE: mock.base,
        ECHOS_NETEASE_LOGIN_BASE: mock.base,
      },
      stdio: 'ignore',
      windowsHide: true,
    });
    let child2Error = null;
    child2.once('error', (err) => { child2Error = err; });
    try {
      let ready = false;
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        if (child2.exitCode !== null || child2Error) break;
        try {
          const res = await fetch(`${base2}/api/health`, { signal: AbortSignal.timeout(1000) });
          const json = await res.json().catch(() => null);
          if (res.status === 200 && json && json.ok) { ready = true; break; }
        } catch { /* not up yet */ }
        await sleep(150);
      }
      check('local non-admin server child starts', ready, child2Error && child2Error.message);
      if (ready) {
        const lcall2 = async (method, pathname, { body, headers = {} } = {}) => {
          const h = { Accept: 'application/json', ...headers };
          if (body !== undefined) h['Content-Type'] = 'application/json';
          const response = await fetch(`${base2}${pathname}`, {
            method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(10000),
          });
          const text = await response.text();
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
          return { status: response.status, json, text };
        };
        r = await lcall2('GET', '/api/community/admin', { headers: { Authorization: `Bearer ${adminToken}` } });
        check('local GET /api/community/admin non-admin session -> 403 (forged Bearer ignored)',
          r.status === 403 && r.json.error === 'forbidden', r.text);
        r = await lcall2('POST', '/api/changelog', { body: { title: 'x' }, headers: { Authorization: `Bearer ${adminToken}` } });
        check('local POST /api/changelog non-admin session -> 403 (forged Bearer ignored)',
          r.status === 403 && r.json.error === 'forbidden' && r.json.message === '只有站点作者可以管理更新日志。', r.text);
        r = await lcall2('DELETE', '/api/changelog/whatever', { headers: { Authorization: `Bearer ${adminToken}` } });
        check('local DELETE /api/changelog/:id non-admin session -> 403', r.status === 403 && r.json.error === 'forbidden', r.text);
        r = await lcall2('GET', '/api/changelog');
        check('local GET /api/changelog is public even for non-admin', r.status === 200 && r.json.ok === true && Array.isArray(r.json.entries), r.text);
      }
    } finally {
      try { child2.kill(); } catch { /* ignore */ }
    }
  } finally {
    mock.server.close();
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

run()
  .catch((err) => {
    console.error(`\nSuite crashed: ${err && err.stack ? err.stack : err}`);
    process.exitCode = 1;
  })
  .finally(() => {
    console.log(`\n${passed}/${passed + failed} checks passed.`);
    if (failed) {
      console.log(`Failures:\n  - ${failures.join('\n  - ')}`);
      process.exitCode = 1;
    }
  });
