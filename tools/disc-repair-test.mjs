/* Echos — 1.1.3 multi-disc core helpers + stale snapshot repair tests (no browser)
 *
 * Loads the real echos/core.js into a vm sandbox (same minimal DOM/localStorage
 * stub as tools/libraries-core.test.cjs) and exercises:
 *   - discOfTrack / albumDiscs / tracksByDisc / firstIndexOfDisc
 *   - normalizeAlbum robust disc parsing + (disc, no) ordering
 *   - netAlbumDetail direct-fallback parsing of NetEase raw cd values
 *   - state.autoChangeDisc / player.disc / inspect.page/selectedDisc/discOutDisc
 *     defaults + persistence through loadStoredState/saveState
 *   - albumNeedsDiscRepair detection (legacy multi-disc vs single-disc, new
 *     format, mixed, invalid) and repairStaleDiscs() with a mocked fetchAlbum
 *     (success, failure, offline, no id, empty tracks, reload round-trip)
 *
 * Run: node echos/tools/disc-repair-test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { sanitizeAlbum } from '../serverless/recommendations.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const coreCode = await fs.promises.readFile(path.join(ROOT, 'core.js'), 'utf8');

let passed = 0;
let failed = 0;
const failures = [];
function check(label, cond, detail) {
  if (cond) {
    passed += 1;
    console.log(`PASS  ${label}`);
  } else {
    failed += 1;
    failures.push(label + (detail ? ` :: ${detail}` : ''));
    console.log(`FAIL  ${label}${detail ? ` :: ${detail}` : ''}`);
  }
}
function eq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, `got ${a}`);
}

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
  { id: '284075851', name: 'SWAG II', artist: 'Justin Bieber', releaseYear: 2025, tracks: [
    { id: '2743481009', disc: 1, no: 1, name: 'SPEED DEMON', artist: 'Justin Bieber', durationMs: 211960 },
    { id: '2743486296', disc: 1, no: 2, name: 'BETTER MAN', artist: 'Justin Bieber', durationMs: 169000 },
    { id: '2743486308', disc: 2, no: 1, name: 'ALL I CAN TAKE', artist: 'Justin Bieber', durationMs: 247546 },
    { id: '2743486309', disc: 2, no: 2, name: 'DAISIES', artist: 'Justin Bieber', durationMs: 176453 },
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

function customAlbum(id, neteaseId, name, tracks) {
  return {
    id: 'ne' + id, neteaseId: String(neteaseId), isSeed: false, catalog: '', addedAt: 1700000000000,
    name, artist: 'Test Artist', releaseYear: 2000,
    tracks: tracks.map((t, i) => ({ id: t.id || `t${i + 1}`, no: t.no, name: t.name || `Track ${i + 1}`, artist: 'Test Artist', durationMs: 1000 + i, ...(t.disc != null ? { disc: t.disc } : {}) })),
  };
}

function baseState(customs, extra) {
  return {
    version: 2, sort: 'curated', layout: 'front', volume: 0.8, muted: false, removedSeeds: [],
    customAlbums: customs || [], ...(extra || {}),
  };
}

const seq = (tracks) => tracks.map((t) => `${t.disc == null ? '-' : t.disc}:${t.no}`).join(',');
const ids = (tracks) => tracks.map((t) => t.id).join(',');

/* ========================================================================== */
console.log('\n== unit: disc helpers ==');
{
  const env = makeCoreEnv();
  env.win.loadStoredState();
  const E = env.E;
  eq('discOfTrack: number', E.discOfTrack({ disc: 2 }), 2);
  eq('discOfTrack: numeric string', E.discOfTrack({ disc: '3' }), 3);
  eq('discOfTrack: cd fallback', E.discOfTrack({ cd: '2' }), 2);
  eq('discOfTrack: "1/2" takes the first number', E.discOfTrack({ cd: '1/2' }), 1);
  eq('discOfTrack: zero/negative -> 1', [E.discOfTrack({ disc: 0 }), E.discOfTrack({ disc: -3 })], [1, 1]);
  eq('discOfTrack: clamp to 99', E.discOfTrack({ disc: 105 }), 99);
  eq('discOfTrack: float truncates', E.discOfTrack({ disc: 2.9 }), 2);
  eq('discOfTrack: missing/null/garbage -> 1', [E.discOfTrack({}), E.discOfTrack(null), E.discOfTrack({ disc: 'abc' }), E.discOfTrack({ disc: '' })], [1, 1, 1, 1]);

  const multi = { tracks: [
    { disc: 2, no: 2, id: 'b' }, { disc: 1, no: 2, id: 'c' }, { disc: 2, no: 1, id: 'a' }, { disc: 1, no: 1, id: 'd' },
  ] };
  eq('albumDiscs: contiguous 1..max', E.albumDiscs(multi), [1, 2]);
  eq('albumDiscs: 3 discs', E.albumDiscs({ tracks: [{ disc: 1, no: 1 }, { disc: 3, no: 1 }] }), [1, 2, 3]);
  eq('albumDiscs: single/empty -> [1]', [E.albumDiscs({ tracks: [{ no: 1 }] }), E.albumDiscs({ tracks: [] }), E.albumDiscs(null)], [[1], [1], [1]]);
  const grouped = E.tracksByDisc(multi);
  eq('tracksByDisc: discs', grouped.discs, [1, 2]);
  eq('tracksByDisc: multi flag', grouped.multi, true);
  eq('tracksByDisc: byDisc indexes are ordered by (disc, no)', grouped.byDisc, { 1: [3, 1], 2: [2, 0] });
  eq('tracksByDisc: single disc multi=false', (() => { const g = E.tracksByDisc({ tracks: [{ no: 2 }, { no: 1 }] }); return [g.multi, g.byDisc]; })(), [false, { 1: [1, 0] }]);
  eq('firstIndexOfDisc: finds first index of disc in (disc,no) order', [E.firstIndexOfDisc(multi, 1), E.firstIndexOfDisc(multi, 2), E.firstIndexOfDisc(multi, 3)], [3, 2, -1]);
  eq('firstIndexOfDisc: string/undefined disc, empty album', [E.firstIndexOfDisc(multi, '2'), E.firstIndexOfDisc(multi, undefined), E.firstIndexOfDisc({ tracks: [] }, 1)], [2, 3, -1]);
  eq('Echos exports all helpers', ['tracksByDisc', 'firstIndexOfDisc', 'discOfTrack', 'albumDiscs', 'discsOfAlbum', 'albumNeedsDiscRepair', 'repairStaleDiscs'].every((k) => typeof E[k] === 'function'), true);
}

/* ========================================================================== */
console.log('\n== unit: normalizeAlbum robust disc + ordering ==');
{
  const env = makeCoreEnv();
  env.win.loadStoredState();
  const normalizeAlbum = env.win.normalizeAlbum;
  const album = normalizeAlbum({
    name: 'Robust',
    tracks: [
      { id: 'a', no: 2, cd: '2' },
      { id: 'b', no: 1, disc: '3' },
      { id: 'c', no: 1, cd: '01' },
      { id: 'd', no: 2, cd: '1' },
      { id: 'e', no: 1, disc: 2.9 },
      { id: 'f', no: 3, disc: 105 },
    ],
  }, { id: 'robust' });
  eq('normalizeAlbum: disc parsing (cd "01"/"2", disc "3", float, clamp) + sort',
    album.tracks.map((t) => `${t.id}:d${t.disc}:n${t.no}`).join(','),
    'c:d1:n1,d:d1:n2,e:d2:n1,a:d2:n2,b:d3:n1,f:d99:n3');
  eq('normalizeAlbum: every track carries integer disc >= 1', album.tracks.every((t) => Number.isInteger(t.disc) && t.disc >= 1), true);
  const stable = normalizeAlbum({ name: 'Stable', tracks: [{ id: 'x', no: 1, disc: 2 }, { id: 'y', no: 1, disc: 2 }, { id: 'z', no: 1, disc: 1 }] }, { id: 'stable' });
  eq('normalizeAlbum: stable within same (disc, no)', ids(stable.tracks), 'z,x,y');
  const legacy = normalizeAlbum({ name: 'Legacy', tracks: [{ id: 'p', no: 2 }, { id: 'q', no: 1 }] }, { id: 'legacy' });
  eq('normalizeAlbum: legacy no disc -> disc 1, sorted by no', [seq(legacy.tracks), legacy.tracks.every((t) => t.disc === 1)], ['1:1,1:2', true]);
}

/* ========================================================================== */
console.log('\n== unit: netAlbumDetail direct-fallback cd parsing ==');
{
  const env = makeCoreEnv();
  env.win.loadStoredState();
  const payload = {
    album: {
      id: 428476, name: 'The Wall', picUrl: 'http://p1.music.126.net/cover.jpg', publishTime: 310000000000,
      company: 'Pink Floyd Records', description: 'desc', size: 4,
      artists: [{ name: 'Pink Floyd', id: 123 }],
    },
    songs: [
      { id: 9002, no: 2, cd: '02', name: 'Disc 2 - 2', dt: 200000, ar: [{ name: 'Pink Floyd' }] },
      { id: 9003, no: 1, cd: '02', name: 'Disc 2 - 1', dt: 200000, ar: [{ name: 'Pink Floyd' }] },
      { id: 9004, no: 2, cd: '01', name: 'Disc 1 - 2', dt: 200000, ar: [{ name: 'Pink Floyd' }] },
      { id: 9001, no: 1, cd: '01', name: 'Disc 1 - 1', dt: 200000, ar: [{ name: 'Pink Floyd' }] },
    ],
  };
  const detail = env.win.netAlbumDetail(payload, '428476');
  eq('netAlbumDetail: cd "01"/"02" parsed to 1/2 and sorted by (disc,no)', seq(detail.tracks), '1:1,1:2,2:1,2:2');
  eq('netAlbumDetail: track ids in sorted order', ids(detail.tracks), '9001,9004,9003,9002');
  const noCd = env.win.netAlbumDetail({ album: { id: 1, name: 'No cd' }, songs: [{ id: 11, no: 2 }, { id: 12, no: 1 }] }, '1');
  eq('netAlbumDetail: missing cd -> disc 1 sorted by no', [seq(noCd.tracks), ids(noCd.tracks)], ['1:1,1:2', '12,11']);
}

/* ========================================================================== */
console.log('\n== unit: state defaults + persistence ==');
{
  const fresh = makeCoreEnv();
  fresh.win.loadStoredState();
  eq('defaults: state.autoChangeDisc false', fresh.E.state.autoChangeDisc, false);
  eq('defaults: player.disc = 1', fresh.E.player.disc, 1);
  eq('defaults: inspect page/selectedDisc/discOutDisc', [fresh.E.inspect.page, fresh.E.inspect.selectedDisc, fresh.E.inspect.discOutDisc, fresh.E.inspect.discOut], [0, 1, null, false]);

  const storage = makeStorage();
  const env = makeCoreEnv({ storage });
  env.win.loadStoredState();
  env.E.state.autoChangeDisc = true;
  env.win.saveState();
  const saved = JSON.parse(storage.getItem('echos.v2'));
  eq('saveState: writes autoChangeDisc true into echos.v2', saved.autoChangeDisc, true);
  eq('saveState: version stays 2', saved.version, 2);

  const env2 = makeCoreEnv({ storage });
  env2.win.loadStoredState();
  eq('reload: autoChangeDisc restored true', env2.E.state.autoChangeDisc, true);
  env2.E.state.autoChangeDisc = false;
  env2.win.saveState();
  eq('saveState: writes autoChangeDisc false', JSON.parse(storage.getItem('echos.v2')).autoChangeDisc, false);
  const env3 = makeCoreEnv({ storage });
  env3.win.loadStoredState();
  eq('reload: autoChangeDisc false restored', env3.E.state.autoChangeDisc, false);

  const legacy = makeCoreEnv({ state: baseState() });
  legacy.win.loadStoredState();
  eq('legacy stored state without autoChangeDisc -> false', legacy.E.state.autoChangeDisc, false);
  const truthy = makeCoreEnv({ state: baseState([], { autoChangeDisc: 'yes' }) });
  truthy.win.loadStoredState();
  eq('stored autoChangeDisc must be boolean true (strings ignored)', truthy.E.state.autoChangeDisc, false);
}

/* ========================================================================== */
console.log('\n== unit: albumNeedsDiscRepair detection ==');
{
  const env = makeCoreEnv();
  env.win.loadStoredState();
  const needs = env.E.albumNeedsDiscRepair;
  const T = (tracks) => ({ tracks });

  check('detect: empty/absent tracks -> false', [needs(null), needs({}), needs({ tracks: [] })].every((v) => v === false));
  check('detect: legacy multi-disc interleaved (duplicate no, no disc) -> true',
    needs(T([{ no: 1, id: 'a' }, { no: 1, id: 'b' }, { no: 2, id: 'c' }, { no: 2, id: 'd' }])) === true);
  check('detect: legacy flattened 1..N then 1..M (duplicate no) -> true',
    needs(T([{ no: 1 }, { no: 2 }, { no: 3 }, { no: 1 }, { no: 2 }])) === true);
  check('detect: legacy single-disc sorted unique -> false (no wasted refetch)',
    needs(T([{ no: 1 }, { no: 2 }, { no: 3 }, { no: 5 }])) === false);
  check('detect: legacy single-disc descending -> true',
    needs(T([{ no: 2 }, { no: 1 }])) === true);
  check('detect: legacy invalid/missing no -> true',
    [needs(T([{ no: 0 }, { no: 1 }])), needs(T([{ no: 'x' }, { no: 1 }])), needs(T([{ no: 1 }, {}]))].every((v) => v === true));
  check('detect: new format multi-disc sorted -> false',
    needs(T([{ disc: 1, no: 1 }, { disc: 1, no: 2 }, { disc: 2, no: 1 }, { disc: 2, no: 2 }])) === false);
  check('detect: new format multi-disc unsorted -> true',
    needs(T([{ disc: 1, no: 2 }, { disc: 1, no: 1 }, { disc: 2, no: 1 }])) === true);
  check('detect: new format disc 2 before disc 1 -> true',
    needs(T([{ disc: 2, no: 1 }, { disc: 1, no: 1 }])) === true);
  check('detect: new format cd-only still counts as explicit disc -> false when ordered',
    needs(T([{ cd: '1', no: 1 }, { cd: '2', no: 1 }])) === false);
  check('detect: mixed explicit/missing disc -> true',
    needs(T([{ disc: 1, no: 1 }, { no: 2 }])) === true);
  check('detect: explicit disc but invalid no -> true',
    needs(T([{ disc: 1, no: 0 }])) === true);
  check('detect: explicit-all disc 1 + duplicate no (legacy flattened after normalizeAlbum) -> true',
    needs(T([{ disc: 1, no: 1 }, { disc: 1, no: 2 }, { disc: 1, no: 2 }])) === true);
  check('detect: clean single-disc with explicit disc=1 sorted unique -> false',
    needs(T([{ disc: 1, no: 1 }, { disc: 1, no: 2 }, { disc: 1, no: 3 }])) === false);
  check('detect: unknown disc value treated as missing -> mixed -> true',
    needs(T([{ disc: 'abc', no: 1 }, { disc: 1, no: 2 }])) === true);
}

/* ========================================================================== */
console.log('\n== integrated: repairStaleDiscs with mocked fetchAlbum ==');
{
  const customs = [
    /* A: Led Zeppelin 3-CD legacy snapshot, flattened: duplicate nos, no disc */
    customAlbum('3104456', '3104456', 'Physical Graffiti (Deluxe Edition)', [
      { id: 'a1', no: 1 }, { id: 'a2', no: 1 }, { id: 'a3', no: 2 }, { id: 'a4', no: 2 },
    ]),
    /* B: The Wall 2-CD legacy snapshot */
    customAlbum('428476', '428476', 'The Wall', [
      { id: 'w1', no: 1 }, { id: 'w2', no: 1 }, { id: 'w3', no: 2 }, { id: 'w4', no: 2 },
    ]),
    /* C: single-disc legacy snapshot, already fine -> must never be refetched */
    customAlbum('18909', '18909', 'Partners 拍档', [
      { id: 's1', no: 1 }, { id: 's2', no: 2 }, { id: 's3', no: 3 },
    ]),
    /* D: single-disc legacy snapshot saved in wrong order -> repair */
    customAlbum('18912', '18912', '逃生', [
      { id: 'd1', no: 2 }, { id: 'd2', no: 1 },
    ]),
    /* E: new-format multi-disc snapshot, clean -> must never be refetched */
    customAlbum('284075851', '284075851', 'SWAG II', [
      { id: 'n1', disc: 1, no: 1 }, { id: 'n2', disc: 1, no: 2 },
      { id: 'n3', disc: 2, no: 1 }, { id: 'n4', disc: 2, no: 2 },
    ]),
    /* F: stale snapshot whose refetch fails */
    customAlbum('999001', '999001', 'Failing Album', [
      { id: 'f1', no: 1 }, { id: 'f2', no: 1 },
    ]),
    /* G: stale snapshot with no usable netease id */
    { id: 'custom-abc', neteaseId: '', isSeed: false, catalog: '', addedAt: 1700000000000, name: 'No Id', artist: 'X', releaseYear: 2000,
      tracks: [{ id: 'g1', no: 1 }, { id: 'g2', no: 1 }] },
    /* H: stale snapshot whose refetch returns no tracks */
    customAlbum('999002', '999002', 'Empty Refetch', [
      { id: 'h1', no: 1 }, { id: 'h2', no: 1 },
    ]),
  ];
  const storage = makeStorage();
  const env = makeCoreEnv({ storage, state: baseState(customs) });
  await env.boot();

  const before = {
    A: env.album('ne3104456'), B: env.album('ne428476'), C: env.album('ne18909'), D: env.album('ne18912'),
    E: env.album('ne284075851'), F: env.album('ne999001'), G: env.album('custom-abc'), H: env.album('ne999002'),
  };
  check('boot: all custom albums loaded', Object.values(before).every(Boolean));
  eq('boot: legacy A tracks keep old flattened order (disc filled as 1 until repair)', seq(before.A.tracks), '1:1,1:1,1:2,1:2');
  check('boot: detection flags A/B/F/H (and G), not C/E; D was already re-ordered by normalizeAlbum on load',
    [before.A, before.B, before.F, before.H, before.G].every((a) => env.E.albumNeedsDiscRepair(a)) &&
    !env.E.albumNeedsDiscRepair(before.C) && !env.E.albumNeedsDiscRepair(before.E) && !env.E.albumNeedsDiscRepair(before.D));

  const calls = [];
  const fetchAlbum = async (id, album) => {
    calls.push(id);
    if (id === '3104456') {
      /* raw NetEase-shaped response: per-disc `no` + cd, interleaved order on purpose */
      return { album: { tracks: [
        { id: 'a1', cd: '1', no: 1, name: 'Custard Pie', artist: 'Led Zeppelin', durationMs: 100 },
        { id: 'a3', cd: '1', no: 2, name: 'The Rover', artist: 'Led Zeppelin', durationMs: 100 },
        { id: 'a4', cd: '2', no: 1, name: 'In My Time of Dying', artist: 'Led Zeppelin', durationMs: 100 },
        { id: 'a2', cd: '3', no: 1, name: 'Houses of the Holy', artist: 'Led Zeppelin', durationMs: 100 },
        { id: 'a5', cd: '2', no: 2, name: 'Houses of the Holy (alt)', artist: 'Led Zeppelin', durationMs: 100 },
      ] } };
    }
    if (id === '428476') {
      /* already-normalised album detail (disc field) */
      return { tracks: [
        { id: 'w1', disc: 1, no: 1, name: 'In the Flesh?', artist: 'Pink Floyd', durationMs: 100 },
        { id: 'w2', disc: 1, no: 2, name: 'The Thin Ice', artist: 'Pink Floyd', durationMs: 100 },
        { id: 'w3', disc: 2, no: 1, name: 'Hey You', artist: 'Pink Floyd', durationMs: 100 },
        { id: 'w4', disc: 2, no: 2, name: 'Is There Anybody Out There?', artist: 'Pink Floyd', durationMs: 100 },
      ] };
    }
    if (id === '18912') {
      return { album: { tracks: [
        { id: 'd1', cd: '01', no: 1, name: 'Track 1', artist: 'X', durationMs: 100 },
        { id: 'd2', cd: '01', no: 2, name: 'Track 2', artist: 'X', durationMs: 100 },
      ] } };
    }
    if (id === '999001') throw new Error('offline');
    if (id === '999002') return { album: { tracks: [] } };
    throw new Error('unexpected fetch for album ' + id);
  };

  const result = await env.E.repairStaleDiscs({ fetchAlbum });
  eq('repair result: repaired list', result.repaired.slice().sort(), ['ne3104456', 'ne428476']);
  eq('repair result: failed list', result.failed.slice().sort(), ['custom-abc', 'ne999001', 'ne999002']);
  eq('repair: single-disc C/D and clean new-format E were never fetched', ['18909', '18912', '284075851'].some((id) => calls.includes(id)), false);
  eq('repair: fetched ids', calls.slice().sort(), ['3104456', '428476', '999001', '999002']);

  const A = env.album('ne3104456');
  eq('repair A: tracks sorted by (disc, no) with disc assigned', seq(A.tracks), '1:1,1:2,2:1,2:2,3:1');
  eq('repair A: track ids follow disc order', ids(A.tracks), 'a1,a3,a4,a5,a2');
  eq('repair A: name/metadata untouched', [A.name, A.artist, A.albumIdCheck === undefined], ['Physical Graffiti (Deluxe Edition)', 'Test Artist', true]);
  check('repair A: no longer needs repair', env.E.albumNeedsDiscRepair(A) === false);
  const B = env.album('ne428476');
  eq('repair B: already-normalised tracks kept (disc + order)', seq(B.tracks), '1:1,1:2,2:1,2:2');
  const D = env.album('ne18912');
  eq('repair D: single-disc legacy snapshot re-ordered by normalizeAlbum on load (no refetch needed)', seq(D.tracks), '1:1,1:2');
  const C = env.album('ne18909');
  eq('repair C: untouched', [seq(C.tracks), ids(C.tracks)], ['1:1,1:2,1:3', 's1,s2,s3']);
  const Ealb = env.album('ne284075851');
  eq('repair E: untouched', seq(Ealb.tracks), '1:1,1:2,2:1,2:2');
  const F = env.album('ne999001');
  const G = env.album('custom-abc');
  const H = env.album('ne999002');
  eq('repair F (fetch failed): saved tracks unchanged', seq(F.tracks), '1:1,1:1');
  eq('repair G (no netease id): saved tracks unchanged', seq(G.tracks), '1:1,1:1');
  eq('repair H (empty refetch): saved tracks unchanged', seq(H.tracks), '1:1,1:1');
  eq('failed albums still flagged for a later retry', [F, G, H].every((a) => env.E.albumNeedsDiscRepair(a)), true);

  /* persistence: repaired tracks written to echos.v2, failed ones left as-is */
  const storedAfter = JSON.parse(storage.getItem('echos.v2'));
  const storedA = storedAfter.customAlbums.find((a) => a.id === 'ne3104456');
  const storedF = storedAfter.customAlbums.find((a) => a.id === 'ne999001');
  const storedC = storedAfter.customAlbums.find((a) => a.id === 'ne18909');
  eq('persist: repaired album tracks saved with disc + order', seq(storedA.tracks), '1:1,1:2,2:1,2:2,3:1');
  eq('persist: failed album tracks not corrupted (still flattened legacy)', seq(storedF.tracks), '1:1,1:1');
  eq('persist: untouched single-disc album tracks unchanged', seq(storedC.tracks), '1:1,1:2,1:3');

  /* reload from the same storage: repaired snapshot stays clean, failed is retried */
  const env2 = makeCoreEnv({ storage });
  await env2.boot();
  eq('reload: repaired A tracks keep disc + order', seq(env2.album('ne3104456').tracks), '1:1,1:2,2:1,2:2,3:1');
  check('reload: A no longer flagged, F still flagged', !env2.E.albumNeedsDiscRepair(env2.album('ne3104456')) && env2.E.albumNeedsDiscRepair(env2.album('ne999001')));

  /* second repair run only retries the still-stale albums */
  const calls2 = [];
  const res2 = await env2.E.repairStaleDiscs({
    fetchAlbum: async (id) => {
      calls2.push(id);
      if (id === '999001') return { album: { tracks: [{ id: 'f1', disc: 1, no: 1 }, { id: 'f2', disc: 1, no: 2 }, { id: 'f3', disc: 2, no: 1 }] } };
      if (id === '999002') return { album: { tracks: [{ id: 'h1', disc: 1, no: 1 }, { id: 'h2', disc: 2, no: 1 }] } };
      throw new Error('unexpected ' + id);
    },
  });
  eq('second run: only failed+retryable albums refetched', calls2.slice().sort(), ['999001', '999002']);
  eq('second run: repaired', res2.repaired.slice().sort(), ['ne999001', 'ne999002']);
  eq('second run: failed (still no netease id)', res2.failed, ['custom-abc']);
  eq('second run: F now multi-disc sorted', seq(env2.album('ne999001').tracks), '1:1,1:2,2:1');

  /* completely offline: nothing changes, everything stale reported as failed */
  const storage3 = makeStorage();
  const env3 = makeCoreEnv({ storage: storage3, state: baseState([
    customAlbum('3104456', '3104456', 'Physical Graffiti (Deluxe Edition)', [{ id: 'a1', no: 1 }, { id: 'a2', no: 1 }]),
    customAlbum('18909', '18909', 'Partners 拍档', [{ id: 's1', no: 1 }, { id: 's2', no: 2 }]),
  ]) });
  await env3.boot();
  const offline = await env3.E.repairStaleDiscs({ fetchAlbum: async () => { throw new Error('offline'); } });
  eq('offline: repaired none, failed stale only', [offline.repaired, offline.failed.slice().sort()], [[], ['ne3104456']]);
  eq('offline: stale snapshot left exactly as loaded', seq(env3.album('ne3104456').tracks), '1:1,1:1');
  eq('offline: nothing persisted (storage kept original raw state)', JSON.parse(storage3.getItem('echos.v2')).customAlbums.find((a) => a.id === 'ne3104456').tracks.map((t) => t.no).join(','), '1,1');
}

/* ========================================================================== */
console.log('\n== integrated: repair round-trip with real multi-disc seed (SWAG II, 2 discs) ==');
{
  /* seed SWAG II already carries disc; its single-disc sibling (I'm OK) must stay clean */
  const env = makeCoreEnv({ state: baseState([]) });
  await env.boot();
  const swag = env.album('284075851');
  const ok = env.album('15196');
  eq('seed SWAG II: discs/order preserved through normalizeAlbum + loadLibraryData', seq(swag.tracks), '1:1,1:2,2:1,2:2');
  eq('seed SWAG II: not flagged for repair', env.E.albumNeedsDiscRepair(swag), false);
  eq('seed single-disc: defaults to disc 1, not flagged', [seq(ok.tracks), env.E.albumNeedsDiscRepair(ok)], ['1:1,1:2,1:3', false]);
  eq('helpers on seed SWAG II', [env.E.albumDiscs(swag), env.E.tracksByDisc(swag).byDisc, env.E.firstIndexOfDisc(swag, 2)], [[1, 2], { 1: [0, 1], 2: [2, 3] }, 2]);
}

/* ========================================================================== */
console.log('\n== recommendation snapshot sanitizeAlbum keeps disc ==');
{
  const raw = {
    id: '284075851', name: 'SWAG II', artist: 'Justin Bieber',
    tracks: [
      { id: '2743486308', disc: 2, no: 1, name: 'ALL I CAN TAKE', artist: 'Justin Bieber', durationMs: 247546 },
      { id: '2743481009', cd: '01', no: 2, name: 'BETTER MAN', artist: 'Justin Bieber', durationMs: 169000 },
      { id: '2743481008', cd: '1', no: 1, name: 'SPEED DEMON', artist: 'Justin Bieber', durationMs: 211960 },
      { id: '2743486309', disc: '2/2', no: 2, name: 'DAISIES', artist: 'Justin Bieber', durationMs: 176453 },
      { id: 'legacy', no: 9, name: 'Legacy track', artist: 'x', durationMs: 1 },
    ],
  };
  const alb = sanitizeAlbum(raw);
  eq('sanitizeAlbum: disc preserved (disc/cd/"2/2"/legacy), sorted by (disc,no)',
    alb.tracks.map((t) => `${t.id}:d${t.disc}:n${t.no}`).join(','),
    '2743481008:d1:n1,2743481009:d1:n2,:d1:n9,2743486308:d2:n1,2743486309:d2:n2');
  check('sanitizeAlbum: every track has integer disc >= 1', alb.tracks.every((t) => Number.isInteger(t.disc) && t.disc >= 1));
  check('sanitizeAlbum: response shape still has id/name/artist/trackCount',
    alb.id === '284075851' && alb.name === 'SWAG II' && alb.artist === 'Justin Bieber' && alb.trackCount === 5);
  const legacyOnly = sanitizeAlbum({ id: '18909', name: 'Legacy single', tracks: [{ id: 'a', no: 1, name: 'A' }, { id: 'b', no: 2, name: 'B' }] });
  eq('sanitizeAlbum: old payload without disc -> disc 1', [legacyOnly.tracks.map((t) => t.disc), legacyOnly.tracks.map((t) => t.no)], [[1, 1], [1, 2]]);
}

/* ========================================================================== */
console.log('\n== SWAG II legacy snapshot (old no-only snapshot interleaved) ==');
{
  /* The real pre-1.1.3 SWAG II cache entry (`.cache/netease/album`, key
     "v2\\0284075851") was flattened by no-only sorting to no sequence
     1,1,2,2,3,3,... — the duplicate-`no` fingerprint albumNeedsDiscRepair uses. */
  const swagLegacy = customAlbum('284075851', '284075851', 'SWAG II', [
    { id: 's1', no: 1 }, { id: 's4', no: 1 }, { id: 's2', no: 2 }, { id: 's5', no: 2 }, { id: 's3', no: 3 }, { id: 's6', no: 3 },
  ]);
  const storage = makeStorage();
  const env = makeCoreEnv({ storage, state: baseState([swagLegacy]) });
  await env.boot();
  eq('SWAG legacy: loaded flattened (disc filled 1, no = 1,1,2,2,3,3)', seq(env.album('ne284075851').tracks), '1:1,1:1,1:2,1:2,1:3,1:3');
  check('SWAG legacy: flagged for repair', env.E.albumNeedsDiscRepair(env.album('ne284075851')) === true);
  const calls = [];
  const res = await env.E.repairStaleDiscs({
    fetchAlbum: async (id) => {
      calls.push(id);
      if (id !== '284075851') throw new Error('unexpected ' + id);
      return { album: { tracks: [
        { id: 's1', cd: '01', no: 1, name: 'SPEED DEMON', artist: 'Justin Bieber', durationMs: 211960 },
        { id: 's4', cd: '02', no: 1, name: 'ALL I CAN TAKE', artist: 'Justin Bieber', durationMs: 247546 },
        { id: 's2', cd: '01', no: 2, name: 'BETTER MAN', artist: 'Justin Bieber', durationMs: 169000 },
        { id: 's5', cd: '02', no: 2, name: 'DAISIES', artist: 'Justin Bieber', durationMs: 176453 },
        { id: 's3', cd: '01', no: 3, name: 'SWEET SOUND', artist: 'Justin Bieber', durationMs: 1 },
        { id: 's6', cd: '02', no: 3, name: 'BUTTERFLIES', artist: 'Justin Bieber', durationMs: 1 },
      ] } };
    },
  });
  eq('SWAG legacy: repaired only SWAG II', [res.repaired, res.failed, calls], [['ne284075851'], [], ['284075851']]);
  eq('SWAG legacy: tracks now disc-ordered', seq(env.album('ne284075851').tracks), '1:1,1:2,1:3,2:1,2:2,2:3');
  const stored = JSON.parse(storage.getItem('echos.v2')).customAlbums.find((a) => a.id === 'ne284075851');
  eq('SWAG legacy: persisted with disc', seq(stored.tracks), '1:1,1:2,1:3,2:1,2:2,2:3');
}

/* ========================================================================== */
console.log('\n== hypothetical global-numbered legacy snapshot (unique nos) ==');
{
  /* Every multi-disc album observed from NetEase (8 in the album cache + 5
     fetched live) numbers tracks per disc starting at 1, so an old no-only
     snapshot always contains duplicate `no` values and is caught above. A
     hypothetical old snapshot numbered globally 1..N would already be in the
     right play order (disc 1 then disc 2) and only lack disc labels; without a
     network call it is indistinguishable from a genuine single-disc album, so
     we deliberately do NOT refetch/rewrite it (no pointless requests). */
  const legacy = customAlbum('777001', '777001', 'Global Numbered Legacy', [
    { id: 'g1', no: 1 }, { id: 'g2', no: 2 }, { id: 'g3', no: 3 }, { id: 'g4', no: 4 },
  ]);
  const storage = makeStorage();
  const env = makeCoreEnv({ storage, state: baseState([legacy]) });
  await env.boot();
  const alb = env.album('ne777001');
  eq('global-numbered legacy: order intact, disc 1, not flagged',
    [seq(alb.tracks), env.E.albumNeedsDiscRepair(alb)], ['1:1,1:2,1:3,1:4', false]);
  let called = 0;
  const res = await env.E.repairStaleDiscs({ fetchAlbum: async () => { called += 1; throw new Error('should not be called'); } });
  eq('global-numbered legacy: repair makes no network call and changes nothing', [called, res.repaired, res.failed], [0, [], []]);
}

console.log(`\n== RESULT: ${passed} passed, ${failed} failed ==`);
if (failed) {
  console.log('Failures:');
  for (const f of failures) console.log(' - ' + f);
  process.exitCode = 1;
}
