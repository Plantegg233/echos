/* Echos — album disc/track ordering + song genre (曲风) fallback checks.
   Run with the bundled Node (or any Node >= 20):
     node echos/tools/catalog-test.mjs

   No real network: the serverless catalog (serverless/netease-catalog.mjs) is
   exercised with an injected fetch impl, and the local server (server.mjs) is
   spawned as a short-lived child that talks to a loopback mock of music.163.com. */
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  clearCatalogCache,
  collectSongStyleTags,
  getAlbum,
  normalizeAlbumDetail,
  normalizeDisc,
  normalizeSongStyleTags,
} from '../serverless/netease-catalog.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SERVER_PATH = path.join(ROOT, 'server.mjs');

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed += 1; console.log(`PASS  ${name}`); }
  else {
    failed += 1;
    const extra = detail === undefined ? '' : ` :: ${String(detail).slice(0, 600)}`;
    failures.push(`${name}${extra}`);
    console.log(`FAIL  ${name}${extra}`);
  }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sameMembers = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.slice().sort().join('\u0000') === b.slice().sort().join('\u0000');

// ---------------------------------------------------------------------------
// Fixtures: NetEase-shaped payloads
// ---------------------------------------------------------------------------
function albumPayload(id, songs, albumExtra = {}) {
  return {
    code: 200,
    album: {
      id,
      name: `专辑${id}`,
      artists: [{ id: 1, name: '歌手甲' }],
      artist: { id: 1, name: '歌手甲' },
      picUrl: 'http://p1.music.126.net/mock-cover.jpg',
      publishTime: 1600000000000,
      size: songs.length,
      company: '测试唱片',
      description: '<p>专辑简介 &amp; 详情</p>',
      ...albumExtra,
    },
    songs,
  };
}

function song(id, no, cd, name) {
  return {
    id,
    no,
    ...(cd === undefined ? {} : { cd }),
    name: name || `曲目${id}`,
    ar: [{ id: 1, name: '歌手甲' }],
    dt: 200000,
  };
}

/** The song "about" block page shape as returned by NetEase (songTag creative). */
function blockPage(tags, { extraCreatives = true } = {}) {
  const creatives = [
    {
      creativeType: 'songTag',
      uiElement: { mainTitle: { title: '曲风' } },
      resources: tags.map((title) => ({
        resourceType: 'melody_style',
        uiElement: { mainTitle: { title } },
        action: { targetUrl: 'orpheus://rnpage?component=rn-song-tag&tagId=1020' },
      })),
    },
  ];
  if (extraCreatives) {
    creatives.push(
      { creativeType: 'bpm', uiElement: { mainTitle: { title: 'BPM' } }, resources: [{ resourceType: 'bpm', uiElement: { mainTitle: { title: '120' } } }] },
      { creativeType: 'songBizTag', uiElement: { mainTitle: { title: '标签' } }, resources: [{ resourceType: 'melody_style', uiElement: { mainTitle: { title: '不应出现-错误创意' } } }] }
    );
  }
  return {
    code: 200,
    data: {
      blocks: [
        {
          showType: 'SONG_PLAY_ABOUT_TAB_SONG_BASIC',
          creatives,
        },
      ],
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Unit: normalizers
// ---------------------------------------------------------------------------
async function unitTests() {
  console.log('\n== unit: normalizeDisc / normalizeSongStyleTags / normalizeAlbumDetail ==');

  const discCases = [
    ['1', 1], ['2', 2], ['01', 1], ['10', 10], ['1/2', 1], ['2/2', 2], [2, 2], [' 2 ', 2],
    [0, 1], [-3, 1], ['', 1], [null, 1], [undefined, 1], ['abc', 1], ['0', 1],
  ];
  for (const [input, expected] of discCases) {
    check(`normalizeDisc(${JSON.stringify(input)}) -> ${expected}`, normalizeDisc(input) === expected, normalizeDisc(input));
  }

  // songStyleTags: only songTag creative -> melody_style resources, dedupe, cap 6.
  const page = blockPage(['流行-华语流行', '流行', '流行-华语流行', '华语流行', '流行', '经典', '治愈', '电影原声', '第九个']);
  const tags = normalizeSongStyleTags(page);
  check('normalizeSongStyleTags extracts songTag melody_style labels only (ignores songBizTag/bpm)',
    Array.isArray(tags) && !tags.includes('不应出现-错误创意'), JSON.stringify(tags));
  check('normalizeSongStyleTags dedupes preserving order and caps at 6',
    JSON.stringify(tags) === JSON.stringify(['流行-华语流行', '流行', '华语流行', '经典', '治愈', '电影原声']), JSON.stringify(tags));
  check('normalizeSongStyleTags garbage payloads -> []',
    normalizeSongStyleTags(null).length === 0 && normalizeSongStyleTags({}).length === 0 &&
    normalizeSongStyleTags({ code: 200, data: { blocks: null } }).length === 0 &&
    normalizeSongStyleTags({ code: 200, data: { blocks: [{}] } }).length === 0 &&
    normalizeSongStyleTags({ code: 200, data: { blocks: [{ creatives: [{ creativeType: 'songTag', resources: [{ resourceType: 'melody_style', uiElement: { mainTitle: { title: '  ' } } }] }] }] } }).length === 0);

  // normalizeAlbumDetail: multi-disc ordering, cd "01", missing cd -> 1.
  const detail = normalizeAlbumDetail(albumPayload(8801, [
    song(9104, 2, '1', 'Disc1-2'),
    song(9103, 1, '2', 'Disc2-1'),
    song(9101, 1, '01', 'Disc1-1'),
    song(9102, 2, '2', 'Disc2-2'),
    song(9105, 1, undefined, 'NoDisc-1'),
  ]), '8801');
  check('normalizeAlbumDetail track order is disc then no (stable within same disc/no)',
    detail.tracks.map((t) => t.id).join(',') === '9101,9105,9104,9103,9102',
    detail.tracks.map((t) => `${t.id}:d${t.disc}:n${t.no}`).join(' '));
  check('normalizeAlbumDetail tracks carry integer disc (>=1)',
    detail.tracks.every((t) => Number.isInteger(t.disc) && t.disc >= 1) &&
    detail.tracks.map((t) => t.disc).join(',') === '1,1,1,2,2',
    detail.tracks.map((t) => t.disc).join(','));
  check('normalizeAlbumDetail keeps track keys {id,disc,no,name,artist,durationMs}',
    detail.tracks.every((t) => Object.keys(t).sort().join(',') === 'artist,disc,durationMs,id,name,no'),
    Object.keys(detail.tracks[0]).sort().join(','));

  // Already-ascending upstream order is preserved (stable) and same-no rows keep their order.
  const sorted = normalizeAlbumDetail(albumPayload(8802, [
    song(9201, 1, '1'), song(9202, 1, '1'), song(9203, 2, '1'),
  ]), '8802');
  check('normalizeAlbumDetail keeps ascending (disc, no) order stable',
    sorted.tracks.map((t) => t.id).join(',') === '9201,9202,9203', sorted.tracks.map((t) => t.id).join(','));

  // Album tags from upstream are kept (sliced to 6); no genre fallback needed.
  const withTags = normalizeAlbumDetail(albumPayload(8803, [song(9301, 1, '1')], { tags: ['摇滚', '摇滚', '独立'] }), '8803');
  check('normalizeAlbumDetail keeps upstream album tags', JSON.stringify(withTags.tags) === JSON.stringify(['摇滚', '摇滚', '独立']), JSON.stringify(withTags.tags));
}

// ---------------------------------------------------------------------------
// 2. Unit: collectSongStyleTags (sampling, dedupe, early stop, failure tolerance)
// ---------------------------------------------------------------------------
async function collectTests() {
  console.log('\n== unit: collectSongStyleTags ==');
  const tracks = [
    { id: '1', disc: 1, no: 1 }, { id: '2', disc: 1, no: 2 }, { id: '3', disc: 1, no: 3 },
    { id: '4', disc: 2, no: 1 }, { id: '5', disc: 2, no: 2 }, { id: '6', disc: 2, no: 3 },
  ];
  const labels = { 1: ['A'], 2: ['B'], 3: ['C'], 4: ['A'], 5: ['D'], 6: ['E'] };

  let calls = [];
  const tags = await collectSongStyleTags(tracks, async (id) => { calls.push(id); return labels[id] || []; }, { maxTracks: 4, concurrency: 1, maxTags: 6 });
  check('collectSongStyleTags samples round-robin across discs (4 tracks -> 1,4,2,5)',
    calls.join(',') === '1,4,2,5', calls.join(','));
  check('collectSongStyleTags dedupes labels across songs', JSON.stringify(tags) === JSON.stringify(['A', 'B', 'D']), JSON.stringify(tags));

  calls = [];
  const early = await collectSongStyleTags(tracks, async (id) => { calls.push(id); return labels[id] || []; }, { maxTracks: 10, concurrency: 1, maxTags: 2 });
  check('collectSongStyleTags stops early once maxTags reached (duplicate A skipped, stops after B)',
    JSON.stringify(early) === JSON.stringify(['A', 'B']) && calls.join(',') === '1,4,2', `${calls.join(',')} :: ${JSON.stringify(early)}`);

  calls = [];
  const tolerant = await collectSongStyleTags(tracks, async (id) => {
    calls.push(id);
    if (id === '1' || id === '4') throw new Error('boom');
    return labels[id] || [];
  }, { maxTracks: 4, concurrency: 1 });
  check('collectSongStyleTags tolerates individual fetch failures', JSON.stringify(tolerant) === JSON.stringify(['B', 'D']), JSON.stringify(tolerant));

  check('collectSongStyleTags empty tracks / non-function fetcher -> []',
    (await collectSongStyleTags([], async () => ['x'])).length === 0 &&
    (await collectSongStyleTags(tracks, null)).length === 0);

  // Deadline: slow fetches must not hold the album forever.
  const startedAt = Date.now();
  const deadlineTags = await collectSongStyleTags(tracks, async () => { await sleep(150); return ['慢']; }, { maxTracks: 10, concurrency: 2, budgetMs: 80 });
  const elapsed = Date.now() - startedAt;
  check('collectSongStyleTags honours budgetMs with slow fetches', elapsed < 900 && Array.isArray(deadlineTags), `${elapsed}ms :: ${JSON.stringify(deadlineTags)}`);
}

// ---------------------------------------------------------------------------
// 3. Serverless getAlbum with an injected fetch impl
// ---------------------------------------------------------------------------
function makeFetcher({ albums = {}, songTags = {}, failSongTag = false, albumStatus = {} } = {}) {
  const stats = { album: 0, songtag: 0, songtagIds: [] };
  const state = { failSongTag, albumStatus };
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    if (u.includes('/api/song/play/about/block/page')) {
      stats.songtag += 1;
      const id = new URLSearchParams(String(init.body || '')).get('songId') || '';
      stats.songtagIds.push(id);
      if (state.failSongTag) {
        return { status: 500, text: async () => JSON.stringify({ code: 500, message: 'mock song-tag failure' }) };
      }
      return { status: 200, text: async () => JSON.stringify(blockPage(songTags[id] || [])) };
    }
    const m = u.match(/\/api\/v1\/album\/(\d+)/);
    if (m && method === 'GET') {
      stats.album += 1;
      const id = m[1];
      const status = state.albumStatus[id] || 200;
      if (status !== 200) {
        return { status, text: async () => JSON.stringify({ code: status, message: 'mock album failure' }) };
      }
      const payload = albums[id];
      if (!payload) return { status: 404, text: async () => JSON.stringify({ code: 404, message: 'not found' }) };
      return { status: 200, text: async () => JSON.stringify(payload) };
    }
    return { status: 404, text: async () => JSON.stringify({ code: 404, message: 'unknown mock route' }) };
  };
  return { fetchImpl, stats, state };
}

async function serverlessTests() {
  console.log('\n== serverless catalog: getAlbum (genre fallback + disc + cache) ==');

  // 8002: multi-disc album with NO album tags -> per-song 曲风 fills tags.
  const albums = {
    8002: albumPayload(8002, [
      song(9001, 1, '2', 'Disc2-1'),
      song(9002, 2, '1', 'Disc1-2'),
      song(9003, 1, '1', 'Disc1-1'),
    ]),
    8003: albumPayload(8003, [song(9010, 1, '1')]),
    8004: albumPayload(8004, [song(9020, 1, '1')], { tags: ['摇滚'] }),
  };
  const songTags = {
    9003: ['流行-华语流行'],
    9002: ['流行'],
    9010: ['摇滚'],
  };

  clearCatalogCache();
  const now = Date.now();
  const mock = makeFetcher({ albums, songTags });
  const first = await getAlbum({}, '8002', { fetchImpl: mock.fetchImpl, now });
  check('serverless getAlbum 8002: tracks ordered by disc then no and carry disc',
    first && first.tracks.map((t) => t.id).join(',') === '9003,9002,9001' &&
    first.tracks.map((t) => `${t.disc}:${t.no}`).join(',') === '1:1,1:2,2:1',
    first && first.tracks.map((t) => `${t.id}:d${t.disc}:n${t.no}`).join(' '));
  check('serverless getAlbum 8002: empty album.tags backfilled from song 曲风 labels',
    sameMembers(first.tags, ['流行-华语流行', '流行']), JSON.stringify(first.tags));
  check('serverless getAlbum 8002: sampled all 3 songs once, album fetched once',
    mock.stats.album === 1 && mock.stats.songtag === 3 && mock.stats.songtagIds.slice().sort().join(',') === '9001,9002,9003',
    JSON.stringify(mock.stats));

  const second = await getAlbum({}, '8002', { fetchImpl: mock.fetchImpl, now });
  check('serverless getAlbum 8002 repeat: served from cache (no new upstream calls), tags kept',
    mock.stats.album === 1 && mock.stats.songtag === 3 && sameMembers(second.tags, ['流行-华语流行', '流行']) &&
    second.tracks.length === 3,
    JSON.stringify(mock.stats));

  // Album with upstream tags: no genre requests at all.
  clearCatalogCache();
  const m2 = makeFetcher({ albums, songTags });
  const withTags = await getAlbum({}, '8004', { fetchImpl: m2.fetchImpl, now });
  check('serverless getAlbum 8004: existing album.tags skip song-tag fallback',
    JSON.stringify(withTags.tags) === JSON.stringify(['摇滚']) && m2.stats.songtag === 0 && m2.stats.album === 1,
    JSON.stringify(m2.stats));

  // Song-tag outage: album still succeeds with empty tags; a later album hit retries and backfills.
  clearCatalogCache();
  const m3 = makeFetcher({ albums, songTags, failSongTag: true });
  const degraded = await getAlbum({}, '8003', { fetchImpl: m3.fetchImpl, now });
  check('serverless getAlbum 8003: song-tag failure tolerated -> album ok, tags []',
    degraded && degraded.tracks.length === 1 && Array.isArray(degraded.tags) && degraded.tags.length === 0 &&
    m3.stats.album === 1 && m3.stats.songtag === 1,
    JSON.stringify({ stats: m3.stats, tags: degraded && degraded.tags }));
  m3.state.failSongTag = false;
  const retried = await getAlbum({}, '8003', { fetchImpl: m3.fetchImpl, now });
  check('serverless getAlbum 8003 retry on cache hit: no album refetch, tags backfilled',
    sameMembers(retried.tags, ['摇滚']) && m3.stats.album === 1 && m3.stats.songtag === 2,
    JSON.stringify({ stats: m3.stats, tags: retried.tags }));
  const afterBackfill = await getAlbum({}, '8003', { fetchImpl: m3.fetchImpl, now });
  check('serverless getAlbum 8003 after backfill: tags cached, no more song-tag requests',
    sameMembers(afterBackfill.tags, ['摇滚']) && m3.stats.album === 1 && m3.stats.songtag === 2,
    JSON.stringify(m3.stats));

  // Not found -> null; upstream error -> throws.
  clearCatalogCache();
  const m4 = makeFetcher({ albums, songTags });
  check('serverless getAlbum 8005: NetEase 404 -> null', (await getAlbum({}, '8005', { fetchImpl: m4.fetchImpl, now })) === null);
  clearCatalogCache();
  const m5 = makeFetcher({ albums, songTags, albumStatus: { 8002: 502 } });
  let threw = false;
  try { await getAlbum({}, '8002', { fetchImpl: m5.fetchImpl, now }); } catch { threw = true; }
  check('serverless getAlbum album 502 -> throws upstream error', threw);
}

// ---------------------------------------------------------------------------
// 4. Local server end-to-end: loopback mock upstream, disk caches, X-Cache
// ---------------------------------------------------------------------------
function startMockUpstream() {
  const stats = { album: 0, songtag: 0, songtagIds: [] };
  const state = { failSongTag: false };
  const albums = {
    8001: albumPayload(8001, [
      song(9104, 2, '1', 'Disc1-2'),
      song(9103, 1, '2', 'Disc2-1'),
      song(9101, 1, '01', 'Disc1-1'),
      song(9102, 2, '2', 'Disc2-2'),
    ]),
    8002: albumPayload(8002, [song(9201, 1, '1'), song(9202, 2, '1')]),
    8003: albumPayload(8003, [song(9301, 1, '1'), song(9302, 1, '1')]),
  };
  const songTags = {
    9101: ['流行-华语流行'],
    9103: ['嘻哈说唱-中文说唱'],
    9104: ['流行-华语流行'],
    9301: ['摇滚'],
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
        const id = new URLSearchParams(body).get('songId') || '';
        stats.songtagIds.push(id);
        if (state.failSongTag) { send({ code: 500, message: 'mock failure' }, 500); return; }
        send(blockPage(songTags[id] || []));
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
      resolve({
        base: `http://127.0.0.1:${port}`,
        stats,
        state,
        close: () => new Promise((done) => server.close(() => done())),
      });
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
  console.log('\n== local server: album disc + 曲风 fallback + cache invalidation ==');
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'echos-catalog-test-'));
  const cacheDir = path.join(tmpDir, 'cache');
  const albumCacheDir = path.join(cacheDir, 'album');
  await fsp.mkdir(albumCacheDir, { recursive: true });

  // Seed a legacy (NORMALIZATION_VERSION 3) album cache entry for 8001: tracks lack disc,
  // tags empty. The v4 key must not read it, so the first request is a MISS with fresh data.
  const legacyKey = 'v3\u00008001';
  const legacyHash = crypto.createHash('sha256').update(legacyKey).digest('hex');
  await fsp.writeFile(path.join(albumCacheDir, `${legacyHash}.json`), JSON.stringify({
    key: legacyKey,
    savedAt: Date.now(),
    data: {
      id: '8001', name: '旧缓存专辑', artist: '旧', artists: ['旧'], artistIds: [], cover: '', year: 2020,
      releaseDate: '2020-01-01', trackCount: 1, company: '', tags: [],
      description: '', source: 'netease', fetchedAt: new Date().toISOString(),
      tracks: [{ id: 'old', no: 1, name: '旧曲目', artist: '旧', durationMs: 1000 }],
    },
  }), 'utf8');

  const mock = await startMockUpstream();
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const localSessionFile = path.join(tmpDir, 'session.json');
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      ...process.env,
      PORT: String(port),
      ECHOS_CACHE_DIR: cacheDir,
      ECHOS_RECS_FILE: path.join(tmpDir, 'recs.json'),
      ECHOS_COMMUNITY_FILE: path.join(tmpDir, 'community.json'),
      ECHOS_NETEASE_SESSION_FILE: localSessionFile,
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

    // --- 8001: legacy v3 cache entry ignored; disc ordering; 曲风 backfill; MISS -> HIT ---
    let r = await lcall('/api/netease/album/8001');
    let al = r.json && r.json.album;
    check('local album 8001: legacy v3 cache entry ignored -> X-Cache MISS, fresh data (not 旧缓存)',
      r.status === 200 && r.headers.get('x-cache') === 'MISS' && al && al.name === '专辑8001' && al.tracks.length === 4,
      `${r.status} X-Cache=${r.headers.get('x-cache')} ${r.text.slice(0, 200)}`);
    check('local album 8001: tracks ordered by disc then no (multi-disc)',
      al && al.tracks.map((t) => t.id).join(',') === '9101,9104,9103,9102' &&
      al.tracks.map((t) => `${t.disc}:${t.no}`).join(',') === '1:1,1:2,2:1,2:2',
      al && al.tracks.map((t) => `${t.id}:d${t.disc}:n${t.no}`).join(' '));
    check('local album 8001: album.tags empty from upstream -> 曲风 backfilled from songs',
      al && sameMembers(al.tags, ['流行-华语流行', '嘻哈说唱-中文说唱']), JSON.stringify(al && al.tags));
    check('local album 8001: sampled all 4 songs across both discs once, album fetched once',
      mock.stats.album === 1 && mock.stats.songtag === 4 && mock.stats.songtagIds.slice().sort().join(',') === '9101,9102,9103,9104',
      JSON.stringify(mock.stats));

    r = await lcall('/api/netease/album/8001');
    al = r.json && r.json.album;
    check('local album 8001 repeat: X-Cache HIT from disk/memory, no new upstream calls, tags+disc kept',
      r.status === 200 && r.headers.get('x-cache') === 'HIT' &&
      sameMembers(al.tags, ['流行-华语流行', '嘻哈说唱-中文说唱']) &&
      al.tracks.map((t) => t.id).join(',') === '9101,9104,9103,9102' &&
      mock.stats.album === 1 && mock.stats.songtag === 4,
      `${r.status} X-Cache=${r.headers.get('x-cache')} ${JSON.stringify(mock.stats)}`);

    // --- 8002: album with tracks but no genre info at all -> tags [], empty song results cached ---
    r = await lcall('/api/netease/album/8002');
    al = r.json && r.json.album;
    check('local album 8002: no 曲风 available -> album ok with tags []',
      r.status === 200 && al && Array.isArray(al.tags) && al.tags.length === 0 && al.tracks.length === 2 &&
      mock.stats.album === 2 && mock.stats.songtag === 6,
      JSON.stringify({ stats: mock.stats, tags: al && al.tags }));
    r = await lcall('/api/netease/album/8002');
    check('local album 8002 repeat: cached, empty song-tag results not refetched',
      r.status === 200 && r.headers.get('x-cache') === 'HIT' && mock.stats.album === 2 && mock.stats.songtag === 6,
      JSON.stringify(mock.stats));

    // --- 8003: song-tag endpoint fails -> album still 200 with tags []; later retry backfills ---
    mock.state.failSongTag = true;
    r = await lcall('/api/netease/album/8003');
    al = r.json && r.json.album;
    check('local album 8003: 曲风 endpoint 500 tolerated -> 200, tags []',
      r.status === 200 && al && Array.isArray(al.tags) && al.tags.length === 0 &&
      mock.stats.album === 3 && mock.stats.songtag === 8,
      JSON.stringify({ stats: mock.stats, status: r.status, tags: al && al.tags }));
    mock.state.failSongTag = false;
    r = await lcall('/api/netease/album/8003');
    al = r.json && r.json.album;
    check('local album 8003 retry on cache hit: no album refetch, tags backfilled from 9301',
      r.status === 200 && r.headers.get('x-cache') === 'HIT' && al && sameMembers(al.tags, ['摇滚']) &&
      mock.stats.album === 3 && mock.stats.songtag === 10,
      JSON.stringify({ stats: mock.stats, xcache: r.headers.get('x-cache'), tags: al && al.tags }));
    r = await lcall('/api/netease/album/8003');
    al = r.json && r.json.album;
    check('local album 8003 after backfill: tags cached, no further song-tag requests',
      r.status === 200 && r.headers.get('x-cache') === 'HIT' && al && sameMembers(al.tags, ['摇滚']) &&
      mock.stats.album === 3 && mock.stats.songtag === 10,
      JSON.stringify({ stats: mock.stats, xcache: r.headers.get('x-cache') }));

    // New cache disk entry for 8001 was written under the current (v5) key (disc + tags + full description).
    const v5Key = 'v5\u00008001';
    const v5Hash = crypto.createHash('sha256').update(v5Key).digest('hex');
    let v5Raw = null;
    try { v5Raw = JSON.parse(await fsp.readFile(path.join(albumCacheDir, `${v5Hash}.json`), 'utf8')); } catch { /* missing */ }
    check('local cache: v5 album entry persisted with disc tracks and backfilled tags',
      !!(v5Raw && v5Raw.data && v5Raw.data.tracks && v5Raw.data.tracks.every((t) => Number.isInteger(t.disc)) &&
        sameMembers(v5Raw.data.tags, ['流行-华语流行', '嘻哈说唱-中文说唱'])),
      v5Raw ? JSON.stringify(v5Raw.data && { tags: v5Raw.data.tags, tracks: v5Raw.data.tracks }) : 'missing v5 cache file');
  } finally {
    try { child.kill(); } catch { /* already gone */ }
    await mock.close();
    await sleep(100);
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// 5. core.js normalizeAlbum (read-only extraction, no frontend modification)
// ---------------------------------------------------------------------------
async function coreNormalizeTests() {
  console.log('\n== core.js normalizeAlbum: disc field + disc-then-no sort ==');
  let src = '';
  try { src = await fsp.readFile(path.join(ROOT, 'core.js'), 'utf8'); } catch { /* handled below */ }
  const start = src.indexOf('function normalizeAlbum(raw, meta)');
  const end = src.indexOf('function totalDuration(album)');
  check('core.js normalizeAlbum located', start > 0 && end > start, `${start}..${end}`);
  if (!(start > 0 && end > start)) return;
  let normalizeAlbum = null;
  try {
    // eslint-disable-next-line no-new-func
    normalizeAlbum = new Function('makePalette', `${src.slice(start, end)}\nreturn normalizeAlbum;`)(() => ({ focal: '50% 50%', accent: '#fff' }));
  } catch (err) {
    check('core.js normalizeAlbum evaluates in isolation', false, err && err.message);
    return;
  }
  const album = normalizeAlbum({
    name: '多盘专辑',
    tracks: [
      { id: '11', disc: 2, no: 2, name: 'D2-2' },
      { id: '12', no: 1, cd: '2', name: 'D2-1' },
      { id: '13', cd: '01', no: 2, name: 'D1-2' },
      { id: '14', name: 'D1-1', no: 1 },
    ],
  }, { id: '77' });
  check('core normalizeAlbum: tracks gain integer disc (missing -> 1, cd fallback honoured)',
    album && album.tracks.every((t) => Number.isInteger(t.disc) && t.disc >= 1) &&
    album.tracks.map((t) => `${t.id}:d${t.disc}:n${t.no}`).join(',') === '14:d1:n1,13:d1:n2,12:d2:n1,11:d2:n2',
    album && album.tracks.map((t) => `${t.id}:d${t.disc}:n${t.no}`).join(','));
  const legacy = normalizeAlbum({ name: '无分盘旧专辑', tracks: [{ id: '21', no: 2 }, { id: '22', no: 1 }] }, { id: '78' });
  check('core normalizeAlbum: legacy albums without disc default to disc 1 and sort by no',
    legacy && legacy.tracks.map((t) => t.id).join(',') === '22,21' && legacy.tracks.every((t) => t.disc === 1),
    legacy && JSON.stringify(legacy.tracks));
  const empty = normalizeAlbum({ name: '空专辑' }, { id: '79' });
  check('core normalizeAlbum: album without tracks still normalizes', !!empty && Array.isArray(empty.tracks) && empty.tracks.length === 0);
}

// ---------------------------------------------------------------------------
async function main() {
  await unitTests();
  await collectTests();
  await serverlessTests();
  await localServerTests();
  await coreNormalizeTests();
  console.log(`\n== RESULT: ${passed} passed, ${failed} failed ==`);
  if (failed) {
    console.log('Failures:');
    for (const f of failures) console.log(` - ${f}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('catalog-test crashed:', err);
  process.exitCode = 1;
});
