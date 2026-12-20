/* Echos 1.1.3 — real-network multi-disc probe (not part of the offline unit suite).
 * Fetches real NetEase albums and checks disc counts + (disc, no) order through:
 *   core.js netAlbumDetail / normalizeAlbum, serverless normalizeAlbumDetail / getAlbum,
 *   local server.mjs (fresh temp cache on port 4184 + default cache on port 4185),
 *   .cache/netease/album v4 entries, and data/seed-albums.json.
 * Run: node echos/tools/disc-verify.mjs   (needs outbound HTTPS to music.163.com)
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getAlbum, normalizeAlbumDetail } from '../serverless/netease-catalog.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;
const ALBUMS = [
  { id: '3104456', name: 'Led Zeppelin - Physical Graffiti (Deluxe)', discs: 3 },
  { id: '428476', name: 'Pink Floyd - The Wall', discs: 2 },
  { id: '284075851', name: 'Justin Bieber - SWAG II', discs: 2 },
  { id: '401574853', name: 'The Beatles - Rubber Soul (Super Deluxe)', discs: 4 },
  { id: '18909', name: 'Alan Tam - Partners 拍档 (single disc)', discs: 1 },
];
const seq = (tracks) => tracks.map((t) => `${t.disc == null ? 1 : t.disc}:${t.no}`).join(',');
const discCount = (tracks) => tracks.reduce((m, t) => Math.max(m, Number(t.disc) || 1), 1);

let fails = 0;
function check(label, cond, detail) {
  if (cond) console.log(`PASS  ${label}${detail ? '  [' + detail + ']' : ''}`);
  else { fails += 1; console.log(`FAIL  ${label}${detail ? '  [' + detail + ']' : ''}`); }
}

/* ---- expected order from the raw NetEase payload ---- */
function expectedFromRaw(payload) {
  const songs = (payload && (payload.songs || (payload.album && payload.album.songs))) || [];
  const items = songs.map((s, i) => {
    const raw = s.cd != null ? s.cd : s.disc;
    const d = Math.max(1, parseInt(String(raw != null && String(raw).trim() !== '' ? raw : '1').split('/')[0], 10) || 1);
    return { disc: d, no: Number(s.no) || i + 1, i };
  });
  items.sort((a, b) => a.disc - b.disc || a.no - b.no || a.i - b.i);
  return { seq: items.map((x) => `${x.disc}:${x.no}`).join(','), discs: items.reduce((m, x) => Math.max(m, x.disc), 1) };
}

async function fetchRaw(id) {
  const res = await fetch('https://music.163.com/api/v1/album/' + id, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
      Referer: 'https://music.163.com/', Origin: 'https://music.163.com', Accept: 'application/json',
    },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error('raw HTTP ' + res.status);
  const text = await res.text();
  return JSON.parse(text);
}

/* ---- core.js in a vm sandbox (real file, no network) ---- */
const coreCode = await fsp.readFile(path.join(ROOT, 'core.js'), 'utf8');
function loadCore() {
  const storage = new Map();
  const store = { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) };
  const classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    TextEncoder, TextDecoder, Blob, Response, CompressionStream, DecompressionStream, atob, btoa,
    localStorage: store,
    document: {
      documentElement: { dataset: {}, style: {}, classList }, head: { appendChild() {} }, body: null,
      getElementById() { return null; }, querySelector() { return null; }, querySelectorAll() { return []; },
      createElement() { return { style: {}, dataset: {}, classList, addEventListener() {}, appendChild() {}, remove() {} }; },
      addEventListener() {}, removeEventListener() {},
    },
    location: { protocol: 'file:', href: 'file:///echos/preview.html', search: '', hash: '', pathname: '/preview.html' },
    navigator: { clipboard: { writeText() { return Promise.resolve(); } }, onLine: true, userAgent: 'node' },
    matchMedia() { return { matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }; },
    addEventListener() {}, removeEventListener() {},
    requestAnimationFrame(fn) { return setTimeout(fn, 0); }, cancelAnimationFrame: clearTimeout,
    ECHOS_SEED: { albums: [] }, EchosPalette: null,
  };
  sandbox.window = sandbox;
  vm.runInContext(coreCode, vm.createContext(sandbox), { filename: 'core.js' });
  sandbox.loadStoredState();
  return sandbox;
}

/* ---- local server.mjs child helpers ---- */
async function waitHealth(port, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return;
    } catch (e) { /* retry */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('server on ' + port + ' did not become healthy');
}
function startServer(port, envExtra) {
  /* stdio must be 'ignore'/'inherit' here: piped child stdio is blocked (EPERM)
     in this sandboxed session. */
  const child = spawn(NODE, ['server.mjs'], {
    cwd: ROOT, env: { ...process.env, PORT: String(port), ECHOS_LOG: 'off', ...envExtra }, stdio: 'ignore',
  });
  child.on('error', () => {});
  return { child };
}
function stopServer(s) { try { s.child.kill(); } catch (e) { /* ignore */ } }

async function serverGetAlbum(port, id) {
  const res = await fetch(`http://127.0.0.1:${port}/api/netease/album/${id}`, { signal: AbortSignal.timeout(120000) });
  const body = await res.json();
  return { status: res.status, cache: res.headers.get('x-cache'), body };
}

/* ========================================================================== */
const core = loadCore();
const rawByAlbum = {};
const expected = {};
console.log('== fetching raw NetEase payloads ==');
for (const a of ALBUMS) {
  try {
    const raw = await fetchRaw(a.id);
    rawByAlbum[a.id] = raw;
    expected[a.id] = expectedFromRaw(raw);
    const rawTracks = (raw.songs || []);
    const cds = [...new Set(rawTracks.map((s) => String(s.cd)))];
    console.log(`raw ${a.id}: HTTP ok, songs=${rawTracks.length}, cd values=${JSON.stringify(cds)}, expected discs=${expected[a.id].discs}, seq=${expected[a.id].seq.slice(0, 60)}...`);
  } catch (e) {
    console.log(`raw ${a.id}: FETCH FAILED: ${e.message}`);
  }
}

/* ---- 1. core.js netAlbumDetail (client direct fallback) ---- */
console.log('\n== core.js netAlbumDetail(raw payload) ==');
for (const a of ALBUMS) {
  if (!rawByAlbum[a.id]) { check(`core netAlbumDetail ${a.id}`, false, 'no raw payload'); continue; }
  try {
    const d = core.netAlbumDetail(rawByAlbum[a.id], a.id);
    const ok = seq(d.tracks) === expected[a.id].seq && discCount(d.tracks) === expected[a.id].discs;
    check(`core netAlbumDetail ${a.id} (${a.name})`, ok,
      `discs=${discCount(d.tracks)}, tracks=${d.tracks.length}, seqMatch=${seq(d.tracks) === expected[a.id].seq}`);
  } catch (e) { check(`core netAlbumDetail ${a.id}`, false, e.message); }
}

/* ---- 2. serverless normalizeAlbumDetail + getAlbum (real upstream, real network) ---- */
console.log('\n== serverless normalizeAlbumDetail(raw payload) ==');
for (const a of ALBUMS) {
  if (!rawByAlbum[a.id]) { check(`serverless normalizeAlbumDetail ${a.id}`, false, 'no raw payload'); continue; }
  try {
    const alb = normalizeAlbumDetail(rawByAlbum[a.id], a.id);
    const ok = seq(alb.tracks) === expected[a.id].seq && discCount(alb.tracks) === expected[a.id].discs;
    check(`serverless normalizeAlbumDetail ${a.id}`, ok, `discs=${discCount(alb.tracks)}, tracks=${alb.tracks.length}`);
  } catch (e) { check(`serverless normalizeAlbumDetail ${a.id}`, false, e.message); }
}

console.log('\n== serverless getAlbum(env, id) (real upstream + tag enrichment) ==');
const serverlessAlbums = {};
for (const a of ALBUMS) {
  const t0 = Date.now();
  try {
    const alb = await getAlbum({}, a.id);
    serverlessAlbums[a.id] = alb;
    const ok = seq(alb.tracks) === expected[a.id].seq && discCount(alb.tracks) === expected[a.id].discs;
    check(`serverless getAlbum ${a.id} (${a.name})`, ok, `discs=${discCount(alb.tracks)}, tracks=${alb.tracks.length}, tags=${JSON.stringify(alb.tags || [])}, ${Date.now() - t0}ms`);
  } catch (e) { check(`serverless getAlbum ${a.id}`, false, e.message); }
}

/* ---- 3. core.js normalizeAlbum over serverless-normalized album + raw album-shaped ---- */
console.log('\n== core.js normalizeAlbum ==');
for (const a of ALBUMS) {
  const alb = serverlessAlbums[a.id];
  if (!alb) { check(`core normalizeAlbum ${a.id}`, false, 'no serverless album'); continue; }
  const n = core.normalizeAlbum(alb, { id: 'ne' + a.id });
  check(`core normalizeAlbum(disc shape) ${a.id}`, seq(n.tracks) === expected[a.id].seq && discCount(n.tracks) === expected[a.id].discs,
    `discs=${discCount(n.tracks)}, tracks=${n.tracks.length}`);
  /* raw album-shaped legacy-ish input: tracks without disc fields but cd values (like NetEase /api/v1/album songs mapped) */
  const rawSongs = (rawByAlbum[a.id] && rawByAlbum[a.id].songs) || [];
  const fake = { name: a.name, tracks: rawSongs.map((s) => ({ id: s.id, no: s.no, cd: s.cd, name: s.name, artist: 'x', durationMs: s.dt })) };
  const n2 = core.normalizeAlbum(fake, { id: 'ne' + a.id });
  check(`core normalizeAlbum(cd shape, raw order) ${a.id}`, seq(n2.tracks) === expected[a.id].seq && discCount(n2.tracks) === expected[a.id].discs,
    `discs=${discCount(n2.tracks)}, tracks=${n2.tracks.length}`);
}

/* ---- 4. local server.mjs: fresh cache dir (normalization path) + default cache dir (old cache path) ---- */
console.log('\n== local server.mjs with FRESH temp cache dir (port 4184) ==');
const tmpDir = await fsp.mkdtemp(path.join(requireTmp(), 'echos-disc-verify-'));
const fresh = startServer(4184, { ECHOS_CACHE_DIR: tmpDir });
try {
  await waitHealth(4184);
  for (const a of ALBUMS) {
    const t0 = Date.now();
    const r = await serverGetAlbum(4184, a.id);
    const alb = r.body && r.body.album;
    const ok = r.status === 200 && alb && seq(alb.tracks) === expected[a.id].seq && discCount(alb.tracks) === expected[a.id].discs;
    check(`server fresh-cache album ${a.id} (${a.name})`, ok,
      `status=${r.status}, cache=${r.cache}, discs=${alb ? discCount(alb.tracks) : '-'}, tracks=${alb ? alb.tracks.length : '-'}, tags=${JSON.stringify(alb && alb.tags || [])}, ${Date.now() - t0}ms`);
    if (alb) {
      const r2 = await serverGetAlbum(4184, a.id);
      check(`server fresh-cache HIT repeat ${a.id}`, r2.status === 200 && r2.cache === 'HIT' && seq(r2.body.album.tracks) === expected[a.id].seq, `cache=${r2.cache}`);
    }
    await new Promise((r2) => setTimeout(r2, 50));
  }
} finally { stopServer(fresh); }
function requireTmp() { return process.env.TEMP || process.env.TMP || '/tmp'; }

console.log('\n== local server.mjs with DEFAULT cache dir (reads .cache/netease, v4 entries) (port 4185) ==');
const def = startServer(4185, {});
try {
  await waitHealth(4185);
  for (const a of ALBUMS) {
    const t0 = Date.now();
    const r = await serverGetAlbum(4185, a.id);
    const alb = r.body && r.body.album;
    const ok = r.status === 200 && alb && seq(alb.tracks) === expected[a.id].seq && discCount(alb.tracks) === expected[a.id].discs;
    check(`server default-cache album ${a.id} (${a.name})`, ok,
      `status=${r.status}, cache=${r.cache}, discs=${alb ? discCount(alb.tracks) : '-'}, tracks=${alb ? alb.tracks.length : '-'}, ${Date.now() - t0}ms`);
  }
} finally { stopServer(def); }

/* ---- 5. direct .cache/netease read for v5 entries ---- */
console.log('\n== .cache/netease/album files (v5 entries) ==');
try {
  const dir = path.join(ROOT, '.cache', 'netease', 'album');
  const files = await fsp.readdir(dir);
  const byKey = {};
  for (const f of files) {
    try {
      const envl = JSON.parse(await fsp.readFile(path.join(dir, f), 'utf8'));
      if (envl && typeof envl.key === 'string') byKey[envl.key] = envl;
    } catch (e) { /* skip non-json */ }
  }
  for (const a of ALBUMS) {
    const key = `v5\u0000${a.id}`;
    const e = byKey[key];
    if (!e) { check(`cache v5 album ${a.id} present`, false, 'missing'); continue; }
    const tr = (e.data && e.data.tracks) || [];
    check(`cache v5 album ${a.id} (${a.name})`, seq(tr) === expected[a.id].seq && discCount(tr) === expected[a.id].discs,
      `discs=${discCount(tr)}, tracks=${tr.length}, savedAt=${e.savedAt ? new Date(e.savedAt).toISOString() : '-'}`);
  }
  const old = Object.keys(byKey).filter((k) => /^v[234]\u0000/.test(k));
  console.log(`info: cache keys sample: ${Object.keys(byKey).filter((k) => k.startsWith('v5')).slice(0, 3).map((k) => JSON.stringify(k)).join(', ')}`);
  console.log(`info: old v2/v3/v4 album cache entries still on disk = ${old.length} (ignored by server because keys are v5)`);
} catch (e) { check('.cache/netease/album readable', false, e.message); }

/* ---- 6. seed data ---- */
console.log('\n== data/seed-albums.json / seed-data.js ==');
try {
  const seed = JSON.parse(await fsp.readFile(path.join(ROOT, 'data', 'seed-albums.json'), 'utf8'));
  const swag = seed.albums.find((x) => String(x.id) === '284075851');
  const n = core.normalizeAlbum(swag, { id: '284075851', isSeed: true, seedIndex: 0 });
  const rawSwag = rawByAlbum['284075851'];
  const rawIds = rawSwag ? (rawSwag.songs || []).slice().sort((a, b) => (Number(a.cd) || 1) - (Number(b.cd) || 1) || (Number(a.no) || 0) - (Number(b.no) || 0)).map((s) => String(s.id)).join(',') : '';
  check('seed SWAG II: 2 discs, seq matches raw', discCount(n.tracks) === 2 && seq(n.tracks) === expected['284075851'].seq, `tracks=${n.tracks.length}`);
  check('seed SWAG II: track id order matches real upstream order', rawIds !== '' && n.tracks.map((t) => String(t.id)).join(',') === rawIds);
  const seedData = await fsp.readFile(path.join(ROOT, 'data', 'seed-data.js'), 'utf8');
  const m = seedData.match(/284075851/);
  check('data/seed-data.js includes SWAG II', !!m);
  for (const single of ['15196', '1958163']) {
    const s = seed.albums.find((x) => String(x.id) === single);
    const ns = core.normalizeAlbum(s, { id: single, isSeed: true });
    const uniq = new Set(ns.tracks.map((t) => `${t.disc}:${t.no}`)).size === ns.tracks.length;
    const ordered = ns.tracks.every((t, i) => i === 0 || ns.tracks[i - 1].no <= t.no);
    check(`seed single ${single}: disc 1, unique ordered, not repair-flagged`, discCount(ns.tracks) === 1 && uniq && ordered && !core.albumNeedsDiscRepair(ns),
      `tracks=${ns.tracks.length}`);
  }
} catch (e) { check('seed data check', false, e.message); }

console.log(`\n== VERIFY RESULT: ${fails} failed ==`);
if (fails) process.exitCode = 1;
