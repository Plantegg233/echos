#!/usr/bin/env node
/**
 * Echos NetEase probe — repeatable end-to-end check of the local server.
 *
 *   node echos/tools/netease-probe.mjs                 # probe a server already on :4173
 *   node echos/tools/netease-probe.mjs --spawn         # start server.mjs temporarily if needed
 *   node echos/tools/netease-probe.mjs --deep          # extra checks: unknown album, song-url, pre-2001 dates
 *   node echos/tools/netease-probe.mjs --base http://127.0.0.1:4173
 *
 * Exercises: /api/health, live search (王菲 + Radiohead), album 21286, cover proxy,
 * cache hit, CORS preflight, unknown route, malformed URLs, blocked cover hosts,
 * static traversal protection. Exit code 0 when everything passes.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.resolve(__dirname, '..', 'server.mjs');
const PROBE_LOG = path.resolve(__dirname, '..', '.cache', 'netease', 'probe-server.log');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- args -----------------------------------------------------------------
const args = process.argv.slice(2);
let base = 'http://127.0.0.1:4173';
let spawnServer = false;
let deep = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--spawn') spawnServer = true;
  else if (a === '--deep') deep = true;
  else if (a === '--base') base = String(args[++i] || '').replace(/\/+$/, '');
  else if (a.startsWith('--base=')) base = a.slice(7).replace(/\/+$/, '');
  else if (a === '--help' || a === '-h') {
    console.log('Usage: node echos/tools/netease-probe.mjs [--spawn] [--deep] [--base http://127.0.0.1:4173]');
    process.exit(0);
  } else {
    console.error(`Unknown argument: ${a}`);
    process.exit(2);
  }
}
try {
  const u = new URL(base);
  if (u.protocol !== 'http:') throw new Error('only http:// base URLs are supported');
} catch (err) {
  console.error(`Invalid --base "${base}": ${err.message}`);
  process.exit(2);
}
base = base.replace(/\/+$/, '');

// ---- HTTP helper ----------------------------------------------------------
function request(pathname, { method = 'GET', timeoutMs = 60000, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const url = new URL(pathname, base + '/');
    const req = http.request(
      url,
      { method, headers: { Accept: 'application/json, */*', ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          let json = null;
          try {
            json = JSON.parse(body.toString('utf8'));
          } catch {
            /* not JSON */
          }
          resolve({ status: res.statusCode, headers: res.headers, body, json, ms: Date.now() - started });
        });
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`client timeout after ${timeoutMs}ms`)));
    req.on('error', reject);
    req.end();
  });
}

// ---- test harness ---------------------------------------------------------
const results = [];
function check(condition, message) {
  if (!condition) throw new Error(message);
}
const isStr = (v) => typeof v === 'string';
function short(value, max = 160) {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  return s && s.length > max ? `${s.slice(0, max)}…` : s;
}
async function test(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true });
    console.log(`[PASS] ${name}${detail ? ` — ${detail}` : ''} (${Date.now() - started}ms)`);
  } catch (err) {
    results.push({ name, ok: false });
    console.log(`[FAIL] ${name} — ${err.message}`);
  }
}

// ---- schema validators (mirror the contract in docs/netease-api.md) --------
const SUMMARY_KEYS = 'artist,artistIds,artists,company,cover,id,name,releaseDate,source,trackCount,year';
const ALBUM_KEYS = 'artist,artistIds,artists,company,cover,description,fetchedAt,id,name,releaseDate,source,tags,trackCount,tracks,year';
const TRACK_KEYS = 'artist,disc,durationMs,id,name,no';

function assertSummary(a, where) {
  check(a && typeof a === 'object', `${where}: not an object`);
  check(Object.keys(a).sort().join(',') === SUMMARY_KEYS, `${where}: summary keys mismatch: ${Object.keys(a).sort().join(',')}`);
  check(isStr(a.id) && /^\d+$/.test(a.id), `${where}: id must be a numeric string, got ${short(a.id)}`);
  check(isStr(a.name) && a.name.length > 0, `${where}: name must be a non-empty string`);
  check(isStr(a.artist) && a.artist.length > 0, `${where}: artist must be a non-empty string`);
  for (const k of ['artists', 'artistIds']) {
    check(Array.isArray(a[k]) && a[k].every(isStr), `${where}: ${k} must be a string array`);
  }
  check(a.cover === '' || /^https:\/\//.test(a.cover), `${where}: cover must be https or empty, got ${short(a.cover)}`);
  check(a.year === null || Number.isInteger(a.year), `${where}: year must be integer|null`);
  check(a.releaseDate === null || /^\d{4}-\d{2}-\d{2}$/.test(a.releaseDate), `${where}: releaseDate must be YYYY-MM-DD|null, got ${short(a.releaseDate)}`);
  check(Number.isInteger(a.trackCount) && a.trackCount >= 0, `${where}: trackCount must be a non-negative integer`);
  check(isStr(a.company), `${where}: company must be a string`);
  check(a.source === 'netease', `${where}: source must be "netease"`);
}

function assertAlbumDetail(al, expectedId) {
  check(al && typeof al === 'object', 'album: not an object');
  check(Object.keys(al).sort().join(',') === ALBUM_KEYS, `album: keys mismatch: ${Object.keys(al).sort().join(',')}`);
  check(al.id === expectedId, `album: id ${short(al.id)} !== ${expectedId}`);
  check(isStr(al.name) && al.name.length > 0, 'album: name empty');
  check(isStr(al.artist) && al.artist.length > 0, 'album: artist empty');
  check(Array.isArray(al.artists) && al.artists.length > 0 && al.artists.every(isStr), 'album: artists must be a non-empty string array');
  check(Array.isArray(al.artistIds) && al.artistIds.every(isStr), 'album: artistIds must be a string array');
  check(al.cover === '' || /^https:\/\//.test(al.cover), 'album: cover must be https or empty');
  check(al.year === null || Number.isInteger(al.year), 'album: year must be integer|null');
  check(al.releaseDate === null || /^\d{4}-\d{2}-\d{2}$/.test(al.releaseDate), 'album: releaseDate must be YYYY-MM-DD|null');
  check(Number.isInteger(al.trackCount) && al.trackCount >= 0, 'album: trackCount must be a non-negative integer');
  check(isStr(al.company), 'album: company must be a string');
  check(isStr(al.description) && al.description.length <= 20000, `album: description must be a string <= 20000 chars (got ${al.description && al.description.length})`);
  check(!/<[a-z/][^>]*>/i.test(al.description), 'album: description must be plain text (no tags)');
  check(Array.isArray(al.tags) && al.tags.length <= 6 && al.tags.every(isStr), 'album: tags must be a string array of <= 6 items');
  check(Array.isArray(al.tracks) && al.tracks.length > 0, 'album: tracks must be a non-empty array');
  check(al.tracks.length === al.trackCount, `album: trackCount ${al.trackCount} !== tracks.length ${al.tracks.length}`);
  const seen = new Set();
  al.tracks.forEach((t, i) => {
    const where = `track[${i}]`;
    check(t && typeof t === 'object' && Object.keys(t).sort().join(',') === TRACK_KEYS, `${where}: keys mismatch`);
    check(isStr(t.id) && t.id.length > 0, `${where}: id empty`);
    check(!seen.has(t.id), `${where}: duplicate track id ${t.id}`);
    seen.add(t.id);
    check(Number.isInteger(t.disc) && t.disc >= 1, `${where}: disc must be a positive integer`);
    check(Number.isInteger(t.no) && t.no >= 1, `${where}: no must be a positive integer`);
    check(isStr(t.name) && t.name.length > 0, `${where}: name empty`);
    check(isStr(t.artist) && t.artist.length > 0, `${where}: artist empty`);
    check(Number.isInteger(t.durationMs) && t.durationMs >= 0, `${where}: durationMs must be a non-negative integer`);
    if (i > 0) {
      const prev = al.tracks[i - 1];
      check(prev.disc < t.disc || (prev.disc === t.disc && prev.no <= t.no), `tracks not ordered by disc then no at index ${i}`);
    }
  });
  check(isStr(al.fetchedAt) && !Number.isNaN(Date.parse(al.fetchedAt)), 'album: fetchedAt must be an ISO date string');
  check(al.source === 'netease', 'album: source must be "netease"');
}

// ---- tests ----------------------------------------------------------------
async function run() {
  let child = null;
  const readChildLogs = () => {
    try {
      return fs.readFileSync(PROBE_LOG, 'utf8');
    } catch {
      return '';
    }
  };

  // Make sure the server is up; optionally spawn it for this run.
  let up = false;
  try {
    const r = await request('/api/health', { timeoutMs: 3000 });
    up = r.status === 200;
  } catch {
    up = false;
  }
  if (!up && spawnServer) {
    const u = new URL(base);
    const port = u.port || '4173';
    // Child stdout/stderr go to a log file: piped stdio is blocked by the Windows
    // sandbox for some users, while a regular file descriptor always works.
    fs.mkdirSync(path.dirname(PROBE_LOG), { recursive: true });
    const logFd = fs.openSync(PROBE_LOG, 'w');
    try {
      child = spawn(process.execPath, [SERVER_PATH], {
        env: { ...process.env, PORT: port },
        stdio: ['ignore', logFd, logFd],
        windowsHide: true,
      });
    } finally {
      try {
        fs.closeSync(logFd);
      } catch {
        /* ignore */
      }
    }
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && !up) {
      if (child.exitCode !== null) break;
      try {
        const r = await request('/api/health', { timeoutMs: 1500 });
        up = r.status === 200;
      } catch {
        /* keep waiting */
      }
      if (!up) await sleep(250);
    }
    if (!up) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      const childLogs = readChildLogs();
      throw new Error(`server did not become healthy at ${base}${childLogs ? `\n--- server log ---\n${childLogs.trim()}` : ''}`);
    }
    console.log(`(spawned server.mjs on port ${port})\n`);
  }
  if (!up) {
    throw new Error(`server is not reachable at ${base}. Start it with "node echos/server.mjs" or re-run with --spawn.`);
  }

  try {
    console.log(`Echos NetEase probe — base ${base}\n`);

    // 1. health
    await test('health', async () => {
      const r = await request('/api/health');
      check(r.status === 200, `status ${r.status}`);
      check(r.json && r.json.ok === true, `ok !== true: ${short(r.body.toString())}`);
      check(r.json.service === 'echos-netease-proxy', `service = ${short(r.json.service)}`);
      check(isStr(r.json.time) && !Number.isNaN(Date.parse(r.json.time)), `bad time: ${short(r.json.time)}`);
      check(r.headers['access-control-allow-origin'] === '*', 'missing CORS header');
      return `ok=true service=${r.json.service} time=${r.json.time}`;
    });

    // 2. live search: 王菲
    let searchArtist = '';
    await test('search q=王菲', async () => {
      const r = await request(`/api/netease/search?q=${encodeURIComponent('王菲')}&limit=12`);
      check(r.status === 200, `status ${r.status}: ${short(r.body.toString())}`);
      check(r.json && r.json.source === 'netease', `source = ${short(r.json && r.json.source)}`);
      check(r.json.query === '王菲', `query = ${short(r.json.query)}`);
      check(Array.isArray(r.json.albums) && r.json.albums.length > 0 && r.json.albums.length <= 12, `albums length = ${r.json.albums && r.json.albums.length}`);
      const ids = new Set();
      r.json.albums.forEach((a, i) => {
        assertSummary(a, `albums[${i}]`);
        check(!ids.has(a.id), `duplicate album id ${a.id}`);
        ids.add(a.id);
      });
      searchArtist = r.json.albums[0].name;
      const top = r.json.albums.slice(0, 3).map((a) => `${a.name} — ${a.artist} (${a.year ?? '?'}) [${a.id}]`);
      return `${r.json.albums.length} albums, x-cache=${r.headers['x-cache']}; top: ${top.join(' | ')}`;
    });

    // 3. live search: Radiohead
    await test('search q=Radiohead', async () => {
      const r = await request(`/api/netease/search?q=Radiohead&limit=6`);
      check(r.status === 200, `status ${r.status}: ${short(r.body.toString())}`);
      check(r.json && r.json.source === 'netease' && r.json.query === 'Radiohead', 'source/query mismatch');
      check(Array.isArray(r.json.albums) && r.json.albums.length > 0 && r.json.albums.length <= 6, `albums length = ${r.json.albums && r.json.albums.length}`);
      r.json.albums.forEach((a, i) => assertSummary(a, `albums[${i}]`));
      const top = r.json.albums.slice(0, 3).map((a) => `${a.name} — ${a.artist} (${a.year ?? '?'}) [${a.id}]`);
      return `${r.json.albums.length} albums, x-cache=${r.headers['x-cache']}; top: ${top.join(' | ')}`;
    });

    // 4. search cache hit
    await test('search cache hit (repeat 王菲)', async () => {
      const r = await request(`/api/netease/search?q=${encodeURIComponent('王菲')}&limit=12`);
      check(r.status === 200, `status ${r.status}`);
      check(r.headers['x-cache'] === 'HIT', `x-cache=${r.headers['x-cache']} (expected HIT)`);
      return `x-cache=HIT in ${r.ms}ms (age ${r.headers['x-cache-age']}s)`;
    });

    // 5. album detail: 21286 华丽的冒险
    await test('album 21286 (album detail)', async () => {
      const r = await request('/api/netease/album/21286');
      check(r.status === 200, `status ${r.status}: ${short(r.body.toString())}`);
      check(r.json && r.json.source === 'netease' && r.json.album, 'missing album/source');
      const al = r.json.album;
      assertAlbumDetail(al, '21286');
      const first = al.tracks[0];
      return `${al.name} — ${al.artist} (${al.releaseDate ?? '?'}), ${al.tracks.length} tracks, desc ${al.description.length} chars, first: ${first.no}. ${first.name} (${first.durationMs}ms), x-cache=${r.headers['x-cache']}`;
    });

    // 6. album cache hit
    await test('album cache hit (repeat 21286)', async () => {
      const r = await request('/api/netease/album/21286');
      check(r.status === 200, `status ${r.status}`);
      check(r.headers['x-cache'] === 'HIT', `x-cache=${r.headers['x-cache']} (expected HIT)`);
      check(r.json && r.json.album && r.json.album.id === '21286', 'album id mismatch');
      return `x-cache=HIT in ${r.ms}ms`;
    });

    // 7. cover proxy (use album cover + ?param=600y600 to keep bytes small)
    let coverUrl = '';
    await test('cover proxy', async () => {
      const r = await request('/api/netease/album/21286');
      check(r.status === 200 && r.json && r.json.album, `could not load album for cover url (status ${r.status})`);
      const original = r.json.album.cover;
      check(/^https:\/\/[a-z0-9.-]+\.music\.126\.net\//i.test(original), `unexpected album cover url: ${short(original)}`);
      coverUrl = `${original}${original.includes('?') ? '&' : '?'}param=600y600`;
      const p = `/api/netease/cover?url=${encodeURIComponent(coverUrl)}`;
      const c = await request(p);
      check(c.status === 200, `status ${c.status}: ${short(c.body.toString())}`);
      const ct = String(c.headers['content-type'] || '');
      check(ct.startsWith('image/'), `content-type = ${ct}`);
      check(c.body.length > 500, `body too small: ${c.body.length} bytes`);
      check(c.headers['access-control-allow-origin'] === '*', 'missing CORS header');
      const c2 = await request(p);
      check(c2.status === 200, `second request status ${c2.status}`);
      check(c2.headers['x-cache'] === 'HIT', `second request x-cache=${c2.headers['x-cache']} (expected HIT)`);
      return `${c.body.length} bytes ${ct}, x-cache=${c.headers['x-cache']}, repeat HIT ${c2.ms}ms; url=${short(coverUrl, 90)}`;
    });

    // 8. cover rejects disallowed hosts / schemes / malformed input
    await test('cover host allowlist + malformed input', async () => {
      const badHost = await request(`/api/netease/cover?url=${encodeURIComponent('https://example.com/a.jpg')}`);
      check(badHost.status === 403 && badHost.json && badHost.json.error === 'forbidden_host', `example.com -> ${badHost.status} ${short(badHost.body.toString())}`);
      const badScheme = await request(`/api/netease/cover?url=${encodeURIComponent('http://p1.music.126.net/a.jpg')}`);
      check(badScheme.status === 400 && badScheme.json && badScheme.json.error === 'invalid_request', `http scheme -> ${badScheme.status}`);
      const bare = await request(`/api/netease/cover?url=${encodeURIComponent('https://music.126.net/a.jpg')}`);
      check(bare.status === 403, `bare music.126.net -> ${bare.status} (should be 403)`);
      const malformed = await request('/api/netease/cover?url=not-a-url');
      check(malformed.status === 400, `malformed -> ${malformed.status}`);
      const missing = await request('/api/netease/cover');
      check(missing.status === 400, `missing url -> ${missing.status}`);
      return 'example.com=403, http=400, bare music.126.net=403, not-a-url=400, missing=400';
    });

    // 9. API errors + CORS
    await test('API routing, CORS preflight, validation', async () => {
      const opt = await request('/api/netease/search', { method: 'OPTIONS' });
      check(opt.status === 204, `OPTIONS status ${opt.status}`);
      check(opt.headers['access-control-allow-origin'] === '*', 'OPTIONS missing CORS origin');
      check(/GET/.test(String(opt.headers['access-control-allow-methods'] || '')), 'OPTIONS missing GET in allow-methods');
      const unknown = await request('/api/does-not-exist');
      check(unknown.status === 404 && unknown.json && unknown.json.error === 'not_found', `unknown route -> ${unknown.status}`);
      const noQ = await request('/api/netease/search');
      check(noQ.status === 400 && noQ.json && noQ.json.error === 'invalid_request', `missing q -> ${noQ.status}`);
      const badAlbum = await request('/api/netease/album/abc');
      check(badAlbum.status === 400 && badAlbum.json && badAlbum.json.error === 'invalid_request', `album/abc -> ${badAlbum.status}`);
      const post = await request('/api/health', { method: 'POST' });
      check(post.status === 405, `POST /api/health -> ${post.status}`);
      return 'OPTIONS=204, unknown=404, missing q=400, album/abc=400, POST=405';
    });

    // 10. static traversal + dotfiles
    await test('static traversal/dotfile protection', async () => {
      const trav = await request('/..%2f..%2f_recon%2falbum_search_seeds.json');
      check([403, 404].includes(trav.status), `encoded traversal -> ${trav.status}`);
      const trav2 = await request('/..%5c..%5c_recon%5calbum_search_seeds.json');
      check([403, 404].includes(trav2.status), `backslash traversal -> ${trav2.status}`);
      const dot = await request('/.cache/netease/cover/');
      check([403, 404].includes(dot.status), `dotdir -> ${dot.status}`);
      const root = await request('/');
      check(root.status === 200 || root.status === 404, `GET / -> ${root.status}`);
      if (root.status === 200) check(String(root.headers['content-type'] || '').includes('text/html'), `GET / content-type ${root.headers['content-type']}`);
      return `traversal=${trav.status}/${trav2.status}, /.cache=${dot.status}, GET / -> ${root.status}`;
    });

    if (deep) {
      await test('unknown album -> 404 album_not_found', async () => {
        const r = await request('/api/netease/album/999999999999');
        check(r.status === 404, `status ${r.status}: ${short(r.body.toString())}`);
        check(r.json && r.json.error === 'album_not_found', `error = ${short(r.json && r.json.error)}`);
        return `404 ${r.json.error}`;
      });
      await test('song-url (optional endpoint never hard-fails)', async () => {
        const r = await request('/api/netease/song-url?id=209228');
        check(r.status === 200, `status ${r.status}: ${short(r.body.toString())}`);
        check(r.json && 'url' in r.json && (r.json.url === null || isStr(r.json.url)), `bad body: ${short(r.body.toString())}`);
        return `url=${r.json.url === null ? 'null (expected without login / VIP track)' : short(r.json.url, 70)}`;
      });
      // Regression: publishTime is ms. Pre-2001 ms values are < 1e12; misreading
      // them as seconds (or an off-by-one UTC+8 conversion) yields null/wrong dates.
      await test('date normalization (pre-2001 albums, UTC+8)', async () => {
        const s = await request(`/api/netease/search?q=${encodeURIComponent('王菲 浮躁')}&limit=6`);
        check(s.status === 200, `search status ${s.status}: ${short(s.body.toString())}`);
        const hit = s.json && Array.isArray(s.json.albums) ? s.json.albums.find((a) => a.id === '29748') : null;
        check(!!hit, `浮躁 (29748) not found in search results`);
        check(hit.year === 1996 && hit.releaseDate === '1996-06-03', `summary date = ${hit.year}/${hit.releaseDate} (expected 1996/1996-06-03)`);
        const d = await request('/api/netease/album/29748');
        check(d.status === 200, `album status ${d.status}: ${short(d.body.toString())}`);
        const al = d.json && d.json.album;
        check(al.year === 1996 && al.releaseDate === '1996-06-03', `detail date = ${al && al.year}/${al && al.releaseDate} (expected 1996/1996-06-03)`);
        check(al.trackCount === 10 && al.tracks.length === 10, `tracks = ${al && al.tracks.length} (expected 10)`);
        return `浮躁 summary ${hit.year}/${hit.releaseDate}; detail ${al.year}/${al.releaseDate}, ${al.tracks.length} tracks`;
      });
    }

    const passed = results.filter((r) => r.ok).length;
    const failed = results.length - passed;
    console.log(`\nSummary: ${passed} passed, ${failed} failed`);
    return failed === 0;
  } finally {
    if (child) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
  }
}

run()
  .then((ok) => {
    process.exit(ok ? 0 : 1);
  })
  .catch((err) => {
    console.error(`\nPROBE ERROR: ${err.message}`);
    process.exit(1);
  });
