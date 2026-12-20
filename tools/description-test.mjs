/* Echos — 1.1.2 batch 7: full album descriptions (no 600-char cut) tests (no browser)
 *
 * Covers the three normalizers + cache versions + the legacy-snapshot repair:
 *   - serverless normalizeAlbumDetail / getAlbum (full story, HTML/entities/newlines,
 *     only above the 20000 safety cap is it cut, album|v3 cache key)
 *   - local server.mjs end-to-end with a loopback mock upstream: long story kept,
 *     a pre-seeded old v4 (600-char) cache entry is ignored (MISS), v5 entry saved
 *   - core.js netCleanDescription / netAlbumDetail / normalizeAlbum keep the full text
 *   - core.js albumNeedsDescriptionRefresh detection + repairStaleDiscs() refetch
 *     of legacy ~600-char "…" snapshots (offline / still-truncated / empty / both
 *     stale disc+story / persistence round-trip / never touches single short text)
 *   - recommendations.mjs sanitizeAlbum keeps stories > 4000 chars
 *   - bundled seed data: 15196 story is the full 1504-char text (not the old 600 cut)
 *
 * Run: node echos/tools/description-test.mjs
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DESCRIPTION_MAX_CHARS,
  normalizeAlbumDetail,
  getAlbum,
  clearCatalogCache,
} from '../serverless/netease-catalog.mjs';
import { sanitizeAlbum } from '../serverless/recommendations.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SERVER_PATH = path.join(ROOT, 'server.mjs');
const coreCode = await fs.promises.readFile(path.join(ROOT, 'core.js'), 'utf8');

let passed = 0;
let failed = 0;
const failures = [];
function check(label, cond, detail) {
  if (cond) { passed += 1; console.log(`PASS  ${label}`); }
  else {
    failed += 1;
    const extra = detail === undefined ? '' : ` :: ${String(detail).slice(0, 600)}`;
    failures.push(`${label}${extra}`);
    console.log(`FAIL  ${label}${extra}`);
  }
}
function eq(label, actual, expected) {
  check(label, JSON.stringify(actual) === JSON.stringify(expected), `got ${JSON.stringify(actual)}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* Fixture: raw upstream story with markup, entities and line breaks. */
const RAW_STORY = `<p>第一段 &amp; 引子</p><p>第二段<br>换行</p>${'长'.repeat(900)}&lt;不是标签&gt; &amp; 结尾。`;
const CLEAN_STORY = `第一段 & 引子\n第二段\n换行\n${'长'.repeat(900)}<不是标签> & 结尾。`;
const FULL_STORY = '新'.repeat(1499) + '。'; // 1500 chars, no ellipsis
const OLD_STORY = '旧'.repeat(599) + '…'; // what the old 600-char normalizer produced

/* ========================================================================== */
console.log('\n== constants + cache-version source checks ==');
{
  check('serverless DESCRIPTION_MAX_CHARS is 20000 (was 600)', DESCRIPTION_MAX_CHARS === 20000, DESCRIPTION_MAX_CHARS);
  const serverSrc = await fsp.readFile(SERVER_PATH, 'utf8');
  check('server.mjs DESCRIPTION_MAX_CHARS = 20000', /const DESCRIPTION_MAX_CHARS = 20000;/.test(serverSrc));
  check('server.mjs NORMALIZATION_VERSION bumped to 5', /const NORMALIZATION_VERSION = 5;/.test(serverSrc));
  const catalogSrc = await fsp.readFile(path.join(ROOT, 'serverless', 'netease-catalog.mjs'), 'utf8');
  check('serverless getAlbum cache key bumped to album|v3|', /const cacheKey = `album\|v3\|\$\{id\}`;/.test(catalogSrc));
  const recSrc = await fsp.readFile(path.join(ROOT, 'serverless', 'recommendations.mjs'), 'utf8');
  check('recommendations sanitizeAlbum keeps description up to 20000', /cleanText\(raw\.description \|\| raw\.desc, 20000\)/.test(recSrc));
}

/* ========================================================================== */
console.log('\n== serverless: normalizeAlbumDetail long description ==');
{
  const payload = {
    code: 200,
    album: {
      id: 8101, name: '长故事专辑', artists: [{ id: 1, name: '歌手甲' }], artist: { id: 1, name: '歌手甲' },
      picUrl: 'http://p1.music.126.net/mock-cover.jpg', publishTime: 1600000000000, size: 1,
      company: '测试唱片', description: RAW_STORY,
    },
    songs: [{ id: 71, no: 1, cd: '1', name: '曲目一', ar: [{ id: 1, name: '歌手甲' }], dt: 200000 }],
  };
  const al = normalizeAlbumDetail(payload, '8101');
  check('normalizeAlbumDetail: story > 600 chars is kept whole (markup stripped, entities decoded, newlines kept)',
    al.description === CLEAN_STORY && al.description.length > 600 && !/…$/.test(al.description),
    `len=${al.description.length} tail=${JSON.stringify(al.description.slice(-30))}`);
  check('normalizeAlbumDetail: story tail is not replaced by an ellipsis', al.description.endsWith('结尾。'));
  check('normalizeAlbumDetail: 601-char story untouched', (() => {
    const p = JSON.parse(JSON.stringify(payload)); p.album.description = '故'.repeat(601);
    return normalizeAlbumDetail(p, '8101').description === '故'.repeat(601);
  })());
  check('normalizeAlbumDetail: exactly 20000 chars untouched', (() => {
    const p = JSON.parse(JSON.stringify(payload)); p.album.description = '甲'.repeat(20000);
    const d = normalizeAlbumDetail(p, '8101').description;
    return d.length === 20000 && !/…$/.test(d);
  })());
  check('normalizeAlbumDetail: story above safety cap is cut to <= 20000 and marked with …', (() => {
    const p = JSON.parse(JSON.stringify(payload)); p.album.description = '甲'.repeat(25000);
    const d = normalizeAlbumDetail(p, '8101').description;
    return d.length === DESCRIPTION_MAX_CHARS && d.endsWith('…') && d.startsWith('甲'.repeat(100));
  })());
}

/* ========================================================================== */
console.log('\n== serverless: getAlbum long description + cache ==');
{
  const albums = {
    8101: {
      code: 200,
      album: {
        id: 8101, name: '长故事专辑', artists: [{ id: 1, name: '歌手甲' }], artist: { id: 1, name: '歌手甲' },
        picUrl: 'http://p1.music.126.net/mock-cover.jpg', publishTime: 1600000000000, size: 1,
        company: '测试唱片', description: RAW_STORY,
      },
      songs: [{ id: 71, no: 1, cd: '1', name: '曲目一', ar: [{ id: 1, name: '歌手甲' }], dt: 200000 }],
    },
  };
  const stats = { album: 0, songtag: 0 };
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('/api/song/play/about/block/page')) {
      stats.songtag += 1;
      return { status: 200, text: async () => JSON.stringify({ code: 200, data: { blocks: [] } }) };
    }
    const m = u.match(/\/api\/v1\/album\/(\d+)/);
    if (m && albums[m[1]]) {
      stats.album += 1;
      return { status: 200, text: async () => JSON.stringify(albums[m[1]]) };
    }
    return { status: 404, text: async () => JSON.stringify({ code: 404 }) };
  };
  clearCatalogCache();
  const now = Date.now();
  const first = await getAlbum({}, '8101', { fetchImpl, now });
  check('serverless getAlbum: album detail returns the full story (> 600, no trailing …)',
    first && first.description === CLEAN_STORY && first.description.length > 600 && !/…$/.test(first.description),
    first && `len=${first.description.length}`);
  const second = await getAlbum({}, '8101', {
    fetchImpl: async () => { throw new Error('cache miss: should not refetch'); },
    now,
  });
  check('serverless getAlbum: repeat served from album|v3 cache with full story',
    second && second.description === CLEAN_STORY && stats.album === 1, JSON.stringify(stats));
}

/* ========================================================================== */
console.log('\n== recommendations: sanitizeAlbum keeps long stories ==');
{
  const base = { id: '8101', name: '长故事', artist: '歌手甲', tracks: [{ id: '71', disc: 1, no: 1, name: '曲目一' }] };
  const s5000 = sanitizeAlbum({ ...base, description: '文'.repeat(5000) });
  check('sanitizeAlbum: 5000-char story preserved (no 4000 cut)', s5000 && s5000.description.length === 5000,
    s5000 && s5000.description.length);
  const s25000 = sanitizeAlbum({ ...base, description: '文'.repeat(25000) });
  check('sanitizeAlbum: story capped at 20000', s25000 && s25000.description.length === 20000,
    s25000 && s25000.description.length);
  const sOld = sanitizeAlbum({ ...base, description: OLD_STORY });
  check('sanitizeAlbum: 600-char legacy story kept as-is (server repair refetches it)', sOld && sOld.description === OLD_STORY);
}

/* ========================================================================== */
console.log('\n== local server.mjs: long story + old v4 cache ignored ==');
function startMockUpstream() {
  const stats = { album: 0, songtag: 0 };
  const albums = {
    8101: {
      code: 200,
      album: {
        id: 8101, name: '长故事专辑', artists: [{ id: 1, name: '歌手甲' }], artist: { id: 1, name: '歌手甲' },
        picUrl: 'http://p1.music.126.net/mock-cover.jpg', publishTime: 1600000000000, size: 1,
        company: '测试唱片', description: RAW_STORY,
      },
      songs: [{ id: 71, no: 1, cd: '1', name: '曲目一', ar: [{ id: 1, name: '歌手甲' }], dt: 200000 }],
    },
  };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url, 'http://127.0.0.1');
      const send = (payload, status = 200) => {
        const text = JSON.stringify(payload);
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
        res.end(text);
      };
      if (url.pathname === '/api/song/play/about/block/page') {
        stats.songtag += 1;
        const id = new URLSearchParams(body).get('songId') || url.searchParams.get('songId') || '';
        if (!id) { send({ code: 400 }); return; }
        send({ code: 200, data: { blocks: [] } });
        return;
      }
      const m = url.pathname.match(/^\/api\/v1\/album\/(\d+)$/);
      if (m) {
        stats.album += 1;
        const payload = albums[m[1]];
        if (!payload) { send({ code: 404, message: 'not found' }, 404); return; }
        send(payload);
        return;
      }
      send({ code: 200 });
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ base: `http://127.0.0.1:${port}`, stats, close: () => new Promise((done) => server.close(() => done())) });
    });
  });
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
async function localServerTests() {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'echos-desc-test-'));
  const cacheDir = path.join(tmpDir, 'cache');
  const albumCacheDir = path.join(cacheDir, 'album');
  await fsp.mkdir(albumCacheDir, { recursive: true });

  // Pre-seed the OLD v4 cache entry for 8101 holding the 600-char truncated story:
  // NORMALIZATION_VERSION 5 must ignore it (MISS, fresh full story).
  const oldKey = 'v4\u00008101';
  const oldHash = crypto.createHash('sha256').update(oldKey).digest('hex');
  await fsp.writeFile(path.join(albumCacheDir, `${oldHash}.json`), JSON.stringify({
    key: oldKey,
    savedAt: Date.now(),
    data: {
      id: '8101', name: '旧缓存专辑', artist: '旧', artists: ['旧'], artistIds: [], cover: '', year: 2020,
      releaseDate: '2020-01-01', trackCount: 1, company: '', tags: [],
      description: OLD_STORY, source: 'netease', fetchedAt: new Date().toISOString(),
      tracks: [{ id: '71', disc: 1, no: 1, name: '曲目一', artist: '旧', durationMs: 200000 }],
    },
  }), 'utf8');

  const mock = await startMockUpstream();
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      ...process.env,
      PORT: String(port),
      ECHOS_CACHE_DIR: cacheDir,
      ECHOS_RECS_FILE: path.join(tmpDir, 'recs.json'),
      ECHOS_COMMUNITY_FILE: path.join(tmpDir, 'community.json'),
      ECHOS_NETEASE_SESSION_FILE: path.join(tmpDir, 'session.json'),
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
    if (!ready) return;

    const lcall = async (pathname) => {
      const response = await fetch(`${base}${pathname}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
      const text = await response.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
      return { status: response.status, json, text, headers: response.headers };
    };

    let r = await lcall('/api/netease/album/8101');
    const al = r.json && r.json.album;
    check('local album 8101: old v4 (600-char) cache entry ignored -> MISS, fresh full story, no trailing …',
      r.status === 200 && r.headers.get('x-cache') === 'MISS' && al && al.name === '长故事专辑' &&
      al.description === CLEAN_STORY && al.description.length > 600 && !/…$/.test(al.description),
      `${r.status} X-Cache=${r.headers.get('x-cache')} len=${al && al.description && al.description.length}`);
    const v5Key = 'v5\u00008101';
    const v5Hash = crypto.createHash('sha256').update(v5Key).digest('hex');
    let v5Raw = null;
    try { v5Raw = JSON.parse(await fsp.readFile(path.join(albumCacheDir, `${v5Hash}.json`), 'utf8')); } catch { /* missing */ }
    check('local cache: v5 album entry persisted with the full story',
      !!(v5Raw && v5Raw.data && v5Raw.data.description === CLEAN_STORY),
      v5Raw ? `len=${v5Raw.data && v5Raw.data.description && v5Raw.data.description.length}` : 'missing v5 cache file');
    r = await lcall('/api/netease/album/8101');
    const al2 = r.json && r.json.album;
    check('local album 8101 repeat: HIT from cache with full story, no extra upstream album fetch',
      r.status === 200 && r.headers.get('x-cache') === 'HIT' && al2 && al2.description === CLEAN_STORY && mock.stats.album === 1,
      `${r.status} X-Cache=${r.headers.get('x-cache')} albumFetches=${mock.stats.album}`);
  } finally {
    try { child.kill(); } catch { /* already gone */ }
    await mock.close();
    await sleep(100);
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ========================================================================== */
console.log('\n== core.js vm: netCleanDescription / netAlbumDetail / normalizeAlbum ==');
function makeStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    _map: map,
  };
}
const SEEDS = [
  { id: '15196', name: "I'm OK", artist: '陶喆', artistIds: ['5196'], releaseYear: 1999, tracks: [
    { id: '150615', no: 1, name: 'Doxology', artist: '陶喆', durationMs: 47426 },
    { id: '150617', no: 2, name: '找自己', artist: '陶喆', durationMs: 304706 },
    { id: '150619', no: 3, name: '小镇姑娘', artist: '陶喆', durationMs: 295666 },
  ] },
];
function makeCoreEnv(opts = {}) {
  const storage = opts.storage || makeStorage();
  if (opts.state) storage.setItem('echos.v2', JSON.stringify(opts.state));
  const classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
  const documentStub = {
    documentElement: { dataset: {}, style: {}, classList },
    head: { appendChild() {} },
    body: null,
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement() { return { style: {}, dataset: {}, classList, addEventListener() {}, appendChild() {}, remove() {} }; },
    addEventListener() {}, removeEventListener() {},
  };
  const sandbox = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    TextEncoder, TextDecoder, Blob, Response, CompressionStream, DecompressionStream,
    atob, btoa,
    localStorage: storage,
    document: documentStub,
    location: { protocol: 'file:', href: 'file:///echos/preview.html', search: '', hash: '', pathname: '/preview.html' },
    navigator: { clipboard: { writeText() { return Promise.resolve(); } }, onLine: true, userAgent: 'node' },
    matchMedia() { return { matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }; },
    addEventListener() {}, removeEventListener() {},
    requestAnimationFrame(fn) { return setTimeout(fn, 0); },
    cancelAnimationFrame: clearTimeout,
    ECHOS_SEED: { albums: (opts.seedAlbums || SEEDS).map((a) => JSON.parse(JSON.stringify(a))) },
    EchosPalette: null,
    announce() {}, showToast() {},
  };
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(coreCode, ctx, { filename: 'core.js' });
  const E = sandbox.Echos;
  return {
    win: sandbox,
    ctx,
    E,
    storage,
    async boot() {
      sandbox.loadStoredState();
      await sandbox.loadLibraryData();
      sandbox.buildCatalog();
      return this;
    },
    album(id) { return E.allAlbums().find((a) => a.id === id) || null; },
  };
}

async function coreDescriptionTests() {
  const env = makeCoreEnv();
  const win = env.win;
  check('core.js exposes netCleanDescription + netAlbumDetail', typeof win.netCleanDescription === 'function' && typeof win.netAlbumDetail === 'function');
  if (typeof win.netCleanDescription === 'function') {
    const d = win.netCleanDescription(RAW_STORY);
    check('netCleanDescription: default keeps full story (> 600, no trailing …)',
      d === CLEAN_STORY && d.length > 600 && !/…$/.test(d), `len=${d && d.length}`);
    const big = win.netCleanDescription('甲'.repeat(25000));
    check('netCleanDescription: only above 20000 safety cap is it cut (… appended)',
      big.length === 20000 && big.endsWith('…'), `len=${big.length}`);
    const explicit = win.netCleanDescription('甲'.repeat(2000), 500);
    check('netCleanDescription: explicit maxLen still honoured', explicit.length <= 500 && explicit.endsWith('…'), `len=${explicit.length}`);
  }
  if (typeof win.netAlbumDetail === 'function') {
    const payload = {
      album: { id: 8101, name: '长故事专辑', artists: [{ id: 1, name: '歌手甲' }], artist: { id: 1, name: '歌手甲' }, publishTime: 1600000000000, size: 1, description: RAW_STORY },
      songs: [{ id: 71, no: 1, cd: '1', name: '曲目一', ar: [{ id: 1, name: '歌手甲' }], dt: 200000 }],
    };
    const al = win.netAlbumDetail(payload, '8101');
    check('netAlbumDetail: client direct fallback keeps full story', al && al.description === CLEAN_STORY && al.description.length > 600,
      al && `len=${al.description.length}`);
  }
  const norm = win.normalizeAlbum;
  check('core.js exposes normalizeAlbum', typeof norm === 'function');
  if (typeof norm === 'function') {
    const al = norm({ name: '长故事', description: '文'.repeat(5000), tracks: [{ id: 'a', no: 1, name: '曲目', durationMs: 1000 }] }, { id: '8101' });
    check('normalizeAlbum: stored description is not truncated', al && al.description.length === 5000, al && al.description.length);
  }
}

/* ========================================================================== */
function customAlbum(id, name, tracks, extra) {
  return {
    id: 'ne' + id, neteaseId: String(id), isSeed: false, catalog: '', addedAt: 1700000000000,
    name, artist: 'Test Artist', releaseYear: 2000,
    tracks: tracks.map((t, i) => ({ id: t.id || `t${i + 1}`, no: t.no, name: t.name || `Track ${i + 1}`, artist: 'Test Artist', durationMs: 1000 + i, ...(t.disc != null ? { disc: t.disc } : {}) })),
    ...(extra || {}),
  };
}
function baseState(customs) {
  return {
    version: 2, sort: 'curated', layout: 'front', volume: 0.8, muted: false, removedSeeds: [],
    customAlbums: customs || [],
  };
}
const seq = (tracks) => tracks.map((t) => `${t.disc == null ? '-' : t.disc}:${t.no}`).join(',');

console.log('\n== core.js: legacy 600-char story detection + repairStaleDiscs refetch ==');
async function migrationTests() {
  // --- detection (pure) ---
  {
    const env = makeCoreEnv();
    const E = env.E;
    await env.boot();
    check('Echos exports albumNeedsDescriptionRefresh', typeof E.albumNeedsDescriptionRefresh === 'function');
    const A = customAlbum('9101', 'Old Story', [{ no: 1 }, { no: 2 }], { description: OLD_STORY });
    const B = customAlbum('9102', 'Short', [{ no: 1 }], { description: '短介绍…' });
    const C = { id: 'custom-abc', neteaseId: '', isSeed: false, name: 'No Id', description: OLD_STORY, tracks: [{ no: 1 }] };
    const D = { id: '15196', neteaseId: '15196', isSeed: true, name: 'Seed', description: OLD_STORY, tracks: [{ no: 1 }] };
    const E2 = { id: 'ne9103', neteaseId: '9103', isSeed: false, name: 'LongWithEllipsis', description: '长'.repeat(700) + '…', tracks: [{ no: 1 }] };
    const F = customAlbum('9104', 'Fresh', [{ no: 1 }], { description: FULL_STORY });
    check('detection: 600-char … story on custom album -> needs refresh', E.albumNeedsDescriptionRefresh(A) === true);
    check('detection: short genuine "…" description is NOT flagged', E.albumNeedsDescriptionRefresh(B) === false);
    check('detection: no neteaseId is NOT flagged', E.albumNeedsDescriptionRefresh(C) === false);
    check('detection: seed albums are NOT flagged (bundled data)', E.albumNeedsDescriptionRefresh(D) === false);
    check('detection: a real >600-char story ending "…" is NOT flagged', E.albumNeedsDescriptionRefresh(E2) === false);
    check('detection: full-story album is NOT flagged', E.albumNeedsDescriptionRefresh(F) === false);
    check('detection: null / non-object is NOT flagged', E.albumNeedsDescriptionRefresh(null) === false && E.albumNeedsDescriptionRefresh(undefined) === false);
  }

  // --- repair success + persistence + reload ---
  {
    const A = customAlbum('9101', 'Old Story', [{ no: 1 }, { no: 2 }], { description: OLD_STORY });
    const B = customAlbum('9102', 'Short', [{ no: 1 }], { description: '短介绍…' });
    const F = customAlbum('9104', 'Fresh', [{ no: 1 }], { description: FULL_STORY });
    const env = makeCoreEnv({ state: baseState([A, B, F]) });
    const E = env.E;
    await env.boot();
    const calls = [];
    const result = await E.repairStaleDiscs({
      fetchAlbum: async (id) => {
        calls.push(id);
        return { description: FULL_STORY, tracks: [{ id: 'x1', no: 1, name: 'T1' }, { id: 'x2', no: 2, name: 'T2' }] };
      },
    });
    eq('repair: only the flagged album is refetched', calls, ['9101']);
    eq('repair: result reports the repaired album', result, { repaired: ['ne9101'], failed: [] });
    const a = env.album('ne9101');
    check('repair: album description replaced by the full story', a && a.description === FULL_STORY, a && a.description.length);
    check('repair: album tracks untouched for a story-only repair', a && seq(a.tracks) === '1:1,1:2');
    check('repair: no longer flagged after repair', E.albumNeedsDescriptionRefresh(a) === false);
    const saved = JSON.parse(env.storage.getItem('echos.v2'));
    check('repair: full story persisted to echos.v2 customAlbums',
      saved.customAlbums.find((x) => x.id === 'ne9101').description === FULL_STORY);
    check('repair: short-description album unchanged', env.album('ne9102').description === '短介绍…');
    check('repair: full-story album unchanged', env.album('ne9104').description === FULL_STORY);

    // reload from persisted state
    const env2 = makeCoreEnv({ storage: env.storage });
    await env2.boot();
    const a2 = env2.album('ne9101');
    check('reload: repaired album keeps the full story', a2 && a2.description === FULL_STORY && env2.E.albumNeedsDescriptionRefresh(a2) === false);
  }

  // --- offline / failed refetch keeps the old snapshot; a later retry repairs it ---
  {
    const A = customAlbum('9101', 'Old Story', [{ no: 1 }, { no: 2 }], { description: OLD_STORY });
    const env = makeCoreEnv({ state: baseState([A]) });
    await env.boot();
    const before = env.storage.getItem('echos.v2');
    const result = await env.E.repairStaleDiscs({ fetchAlbum: async () => { throw new Error('offline'); } });
    eq('offline: result failed list', result, { repaired: [], failed: ['ne9101'] });
    check('offline: old story kept, still flagged', env.album('ne9101').description === OLD_STORY && env.E.albumNeedsDescriptionRefresh(env.album('ne9101')) === true);
    check('offline: saved state not rewritten', env.storage.getItem('echos.v2') === before);
    check('offline: nothing in repaired list', result.repaired.length === 0);

    const env2 = makeCoreEnv({ storage: env.storage });
    await env2.boot();
    const retry = await env2.E.repairStaleDiscs({ fetchAlbum: async () => ({ description: FULL_STORY, tracks: [{ id: 'x1', no: 1 }, { id: 'x2', no: 2 }] }) });
    eq('offline retry: repaired on the next run', retry, { repaired: ['ne9101'], failed: [] });
    check('offline retry: full story now stored', env2.album('ne9101').description === FULL_STORY);
  }

  // --- refetched description that is still truncated / empty must NOT replace the old one ---
  {
    const A = customAlbum('9101', 'Old Story', [{ no: 1 }], { description: OLD_STORY });
    const env = makeCoreEnv({ state: baseState([A]) });
    await env.boot();
    const r1 = await env.E.repairStaleDiscs({
      fetchAlbum: async () => ({ description: '残'.repeat(599) + '…', tracks: [{ id: 'x1', no: 1 }] }),
    });
    eq('refetch still truncated: counted as failed, old text kept', [r1, env.album('ne9101').description], [{ repaired: [], failed: ['ne9101'] }, OLD_STORY]);
    const env2 = makeCoreEnv({ state: baseState([customAlbum('9101', 'Old Story', [{ no: 1 }], { description: OLD_STORY })]) });
    await env2.boot();
    const r2 = await env2.E.repairStaleDiscs({ fetchAlbum: async () => ({ description: '', tracks: [{ id: 'x1', no: 1 }] }) });
    eq('refetch empty description: counted as failed, old text kept', [r2, env2.album('ne9101').description], [{ repaired: [], failed: ['ne9101'] }, OLD_STORY]);
  }

  // --- both stale multi-disc tracks AND stale story are repaired in one refetch ---
  {
    const G = customAlbum('9105', 'Old Multi', [{ no: 1 }, { no: 2 }, { no: 1 }, { no: 2 }], { description: OLD_STORY });
    const env = makeCoreEnv({ state: baseState([G]) });
    await env.boot();
    check('both stale: detected for disc and story', env.E.albumNeedsDiscRepair(env.album('ne9105')) === true && env.E.albumNeedsDescriptionRefresh(env.album('ne9105')) === true);
    let fetchCount = 0;
    const r = await env.E.repairStaleDiscs({
      fetchAlbum: async () => {
        fetchCount += 1;
        return {
          description: FULL_STORY,
          tracks: [
            { id: 'g1', disc: 1, no: 1, name: 'D1-1' }, { id: 'g2', disc: 1, no: 2, name: 'D1-2' },
            { id: 'g3', disc: 2, no: 1, name: 'D2-1' }, { id: 'g4', disc: 2, no: 2, name: 'D2-2' },
          ],
        };
      },
    });
    const g = env.album('ne9105');
    eq('both stale: repaired in a single refetch', [r, fetchCount], [{ repaired: ['ne9105'], failed: [] }, 1]);
    check('both stale: tracks restored to (disc, no) with disc', g && seq(g.tracks) === '1:1,1:2,2:1,2:2' && g.tracks.map((t) => t.id).join(',') === 'g1,g2,g3,g4', g && seq(g.tracks));
    check('both stale: full story applied too', g && g.description === FULL_STORY);
    check('both stale: no longer flagged for either repair', env.E.albumNeedsDiscRepair(g) === false && env.E.albumNeedsDescriptionRefresh(g) === false);
  }
}

/* ========================================================================== */
console.log('\n== bundled seed data: 15196 story is full (not the old 600 cut) ==');
async function seedTests() {
  const seedJson = JSON.parse(await fsp.readFile(path.join(ROOT, 'data', 'seed-albums.json'), 'utf8'));
  const seedJs = await fsp.readFile(path.join(ROOT, 'data', 'seed-data.js'), 'utf8');
  const a15196 = (seedJson.albums || []).find((a) => String(a.id) === '15196');
  check('seed 15196: description length is the full 1504-char story', a15196 && a15196.description.length === 1504, a15196 && a15196.description.length);
  check('seed 15196: story does not end with an appended "…" and carries the real ending',
    a15196 && !/…$/.test(a15196.description) && a15196.description.endsWith('就像他的人一样。”'),
    a15196 && JSON.stringify(a15196.description.slice(-30)));
  check('seed 15196: story starts with the real original opening (old truncated prefix preserved)',
    a15196 && a15196.description.startsWith('第一张专辑的成功试探，金曲奖最佳新人，最佳制作人的奖项，纯正美式R&B的唱腔'), a15196 && a15196.description.slice(0, 30));
  const looksTruncated = (t) => typeof t === 'string' && t.length >= 550 && t.length <= 600 && /…$/.test(t);
  check('all seed albums: no description carries the old 550..600 + … fingerprint',
    (seedJson.albums || []).every((a) => !looksTruncated(a.description)),
    (seedJson.albums || []).map((a) => `${a.id}:${String(a.description || '').length}`).join(', '));
  let embedded = null;
  const marker = 'window.ECHOS_SEED = ';
  const start = seedJs.indexOf(marker);
  if (start >= 0) {
    const end = seedJs.indexOf(';', start + marker.length);
    try { embedded = JSON.parse(seedJs.slice(start + marker.length, end)); } catch { /* handled below */ }
  }
  check('seed-data.js embeds the same seed object as seed-albums.json', JSON.stringify(embedded) === JSON.stringify(seedJson));
  const env = makeCoreEnv({ seedAlbums: seedJson.albums });
  await env.boot();
  const seedAlbum = env.album('15196');
  check('core loadLibraryData: seed 15196 album keeps the full story', seedAlbum && seedAlbum.description.length === 1504 && !/…$/.test(seedAlbum.description),
    seedAlbum && seedAlbum.description.length);
  check('core loadLibraryData: seed album is not flagged for description refresh', env.E.albumNeedsDescriptionRefresh(seedAlbum) === false);
}

/* ========================================================================== */
async function main() {
  await localServerTests();
  await coreDescriptionTests();
  await migrationTests();
  await seedTests();
  console.log(`\n== RESULT: ${passed} passed, ${failed} failed ==`);
  if (failed) {
    console.log('Failures:');
    for (const f of failures) console.log(` - ${f}`);
    process.exitCode = 1;
  }
}
main().catch((err) => {
  console.error('description-test crashed:', err);
  process.exitCode = 1;
});
