/* Echos — 1.1.2 batch 3 album-info cache + salted palette tests (no browser)
 *
 * Loads the real echos/palette.js + echos/core.js into a vm sandbox with a
 * minimal DOM/localStorage/canvas/Image stub and exercises:
 *   - palette.js: salted namePalette / buildPaletteFromClusters / paletteFromImage
 *     / extractFromUrl (optional third `salt` arg); salt-less calls stay legacy
 *   - window.EchosInfo.refresh({ onProgress }): walks active seeds + custom
 *     albums, writes echos.v2.info + echos.v2 state before resolving, merges the
 *     overrides onto catalog/getAlbum views, never mutates the base records
 *   - progress callback shape { done, total, current, failed } (0..total)
 *   - extraction failures (null/timeout), previous-override fallback, base
 *     fallback, albums without a cover, empty eligible set, onProgress throwing
 *   - refresh rejects before boot / when echos.v2.info cannot be written, and
 *     leaves stored + in-memory overrides untouched on a failed write
 *   - successful refresh also drops echos.v2.searchHistory + echos.v2.searchPresetsHidden
 *     (1.1.2 batch 7 「清除信息缓存」); a failed refresh keeps both
 *   - clear(): drops echos.v2.info + echos.v2.searchHistory + echos.v2.searchPresetsHidden
 *     and falls back to base palettes; other echos.* / non-echos keys stay
 *   - resetSite(): removes every `echos.*` key from localStorage + sessionStorage
 *     and leaves unrelated keys alone; returns undefined (caller reloads)
 *
 * Run: node echos/tools/info-cache-test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const paletteCode = await fs.promises.readFile(path.join(ROOT, 'palette.js'), 'utf8');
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

/* -------------------------------------------------------------------------- */
/* fixtures                                                                    */
/* -------------------------------------------------------------------------- */

/* A tiny 6-colour "sleeve" so the cover-derived palette has several vivid
   accent candidates for saltedPick to re-roll between. */
const CLUSTERS = [
  { r: 214, g: 64, b: 69, count: 200 },
  { r: 69, g: 123, b: 157, count: 150 },
  { r: 244, g: 162, b: 97, count: 120 },
  { r: 42, g: 157, b: 143, count: 90 },
  { r: 29, g: 53, b: 87, count: 70 },
  { r: 233, g: 196, b: 106, count: 50 },
];

/* Deterministic 52x52 RGBA pixels for paletteFromImage (same weights as the
   clusters above, row-major). */
const PIXEL_COLORS = [
  [214, 64, 69, 0.28],
  [69, 123, 157, 0.2],
  [244, 162, 97, 0.16],
  [42, 157, 143, 0.14],
  [29, 53, 87, 0.12],
  [233, 196, 106, 0.1],
];
function makePixelData(w, h) {
  const data = new Uint8ClampedArray(w * h * 4);
  const total = w * h;
  for (let i = 0; i < total; i += 1) {
    const t = (i + 0.5) / total;
    let acc = 0;
    let pick = PIXEL_COLORS[0];
    for (const c of PIXEL_COLORS) {
      acc += c[3];
      if (t <= acc) { pick = c; break; }
    }
    data[i * 4] = pick[0];
    data[i * 4 + 1] = pick[1];
    data[i * 4 + 2] = pick[2];
    data[i * 4 + 3] = 255;
  }
  return data;
}

/* URL-controlled image: `fail` → onerror, `timeout` → never settles, else
   onload on the next tick. */
class FakeImage {
  constructor() {
    this._src = '';
    this.onload = null;
    this.onerror = null;
  }
  set src(v) {
    this._src = String(v);
    const s = this._src;
    if (/fail/.test(s)) {
      setTimeout(() => { if (typeof this.onerror === 'function') this.onerror(new Error('image failed')); }, 1);
    } else if (/timeout/.test(s)) {
      /* deliberately never settles so extractFromUrl's timer fires */
    } else {
      setTimeout(() => { if (typeof this.onload === 'function') this.onload(); }, 1);
    }
  }
  get src() { return this._src; }
}

function makeCanvas() {
  return {
    width: 0,
    height: 0,
    getContext() {
      return {
        drawImage() {},
        getImageData(x, y, w, h) { return { data: makePixelData(w, h) }; },
      };
    },
  };
}

function makeStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    key(i) {
      const keys = Array.from(map.keys());
      return i >= 0 && i < keys.length ? keys[i] : null;
    },
    get length() { return map.size; },
    _map: map,
  };
}

function basePalette(name, accent) {
  return {
    name, nameEn: name, bg: '#221E1A', text: '#F5EFE6', accent, alt: '#6F5E47',
    glow: 'rgba(227,155,103,0.3)', swatch: ['#221E1A', accent, '#6F5E47', '#F5EFE6'],
    focal: '50% 50%', source: 'default',
  };
}

const BASE_PALETTES = {
  s1: basePalette('Base One', '#E39B67'),
  s2: basePalette('Base Two', '#5BC0EB'),
  s3: basePalette('Base Removed', '#123456'),
  c1: basePalette('Base Custom', '#9BC53D'),
  c2: basePalette('Base NoCover', '#FDE74C'),
};

function makeTrack(id, no, artist) {
  return { id, no, name: `Track ${no}`, artist, durationMs: 120000 + no * 1000 };
}

const SEED_ALBUMS = [
  {
    id: 's1', name: 'Sleeve One', artist: 'Artist A', releaseYear: 2001,
    cover: 'assets/covers/s1.webp', palette: BASE_PALETTES.s1,
    tracks: [makeTrack('t-s1-1', 1, 'Artist A'), makeTrack('t-s1-2', 2, 'Artist A')],
  },
  {
    id: 's2', name: 'Sleeve Two', artist: 'Artist B', releaseYear: 2002,
    cover: 'https://img.example/s2.jpg', palette: BASE_PALETTES.s2,
    tracks: [makeTrack('t-s2-1', 1, 'Artist B')],
  },
  {
    id: 's3', name: 'Removed Seed', artist: 'Artist C', releaseYear: 2003,
    cover: 'assets/covers/s3.webp', palette: BASE_PALETTES.s3,
    tracks: [makeTrack('t-s3-1', 1, 'Artist C')],
  },
];

function customAlbum(neteaseId, overrides) {
  return {
    id: 'ne' + neteaseId, neteaseId: String(neteaseId), isSeed: false, catalog: '',
    addedAt: 1700000000000, name: 'Custom ' + neteaseId, artist: 'Artist K',
    releaseYear: 2020, cover: 'https://img.example/c' + neteaseId + '.jpg',
    palette: BASE_PALETTES.c1,
    tracks: [makeTrack('ct-' + neteaseId + '-1', 1, 'Artist K')],
    ...(overrides || {}),
  };
}

function cleanState(extra) {
  return {
    version: 2, sort: 'curated', layout: 'front', volume: 0.8, muted: false,
    autoChangeDisc: false, removedSeeds: [], customAlbums: [],
    ...(extra || {}),
  };
}

const COVER_NEEDLE = { s1: 's1.webp', s2: 's2.jpg', ne555: 'c555.jpg' };

function makeEnv(opts = {}) {
  const storage = makeStorage();
  const session = makeStorage();
  const setLog = [];
  const ctl = { failInfoWrite: false };
  const origSet = storage.setItem.bind(storage);
  storage.setItem = function (k, v) {
    if (ctl.failInfoWrite && String(k) === 'echos.v2.info') throw new Error('QuotaExceededError');
    setLog.push(String(k));
    return origSet(k, v);
  };
  if (opts.state) storage.setItem('echos.v2', JSON.stringify(opts.state));

  const seeds = (opts.seedAlbums || SEED_ALBUMS).map((a) => JSON.parse(JSON.stringify(a)));
  const classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
  function genericEl() {
    return {
      style: { setProperty() {}, removeProperty() {} }, dataset: {}, classList,
      addEventListener() {}, appendChild() {}, remove() {}, setAttribute() {}, getAttribute() { return null; },
    };
  }
  const documentStub = {
    documentElement: { dataset: {}, style: {}, classList },
    head: { appendChild() {} },
    body: null,
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement(tag) { return String(tag).toLowerCase() === 'canvas' ? makeCanvas() : genericEl(); },
    addEventListener() {}, removeEventListener() {},
  };

  let randCounter = 0;
  const cryptoMock = {
    getRandomValues(buf) {
      for (let i = 0; i < buf.length; i += 1) {
        randCounter += 1;
        buf[i] = (Math.imul(0x9E3779B1, randCounter) >>> 0);
      }
      return buf;
    },
  };

  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    TextEncoder, TextDecoder, Blob, Response, CompressionStream, DecompressionStream,
    atob, btoa, URL, URLSearchParams,
    localStorage: storage, sessionStorage: session,
    crypto: cryptoMock,
    Image: FakeImage,
    document: documentStub,
    location: { protocol: 'file:', href: 'file:///echos/preview.html', search: '', hash: '', pathname: '/preview.html' },
    navigator: { clipboard: { writeText() { return Promise.resolve(); } }, onLine: true, userAgent: 'node' },
    matchMedia() { return { matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }; },
    addEventListener() {}, removeEventListener() {},
    requestAnimationFrame(fn) { return setTimeout(fn, 0); },
    cancelAnimationFrame: clearTimeout,
    ECHOS_SEED: { albums: seeds },
    announce() {}, showToast() {},
  };
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(paletteCode, ctx, { filename: 'palette.js' });
  vm.runInContext(coreCode, ctx, { filename: 'core.js' });

  const env = {
    win: sandbox, ctx, storage, session, setLog, ctl, calls: [],
    async boot() {
      sandbox.loadStoredState();
      await sandbox.loadLibraryData();
      sandbox.buildCatalog();
      return env;
    },
    get(id) { return sandbox.Echos.getAlbum(id); },
    album(id) { return sandbox.Echos.allAlbums().find((a) => String(a.id) === String(id)) || null; },
    info() {
      const raw = storage.getItem('echos.v2.info');
      return raw ? JSON.parse(raw) : null;
    },
    savedState() {
      const raw = storage.getItem('echos.v2');
      return raw ? JSON.parse(raw) : null;
    },
    eval(expr) { return vm.runInContext(expr, ctx); },
    callFor(needle) { return env.calls.find((c) => c.url.indexOf(needle) !== -1) || null; },
  };
  return env;
}

/* Replace window.EchosPalette.extractFromUrl so refresh() gets deterministic
   results; records every call as { url, timeoutMs, salt }. */
function stubPalette(env, handler) {
  const P = env.win.EchosPalette;
  const realExtract = P.extractFromUrl;
  P.extractFromUrl = async function (url, timeoutMs, salt) {
    env.calls.push({ url, timeoutMs, salt });
    return handler(url, timeoutMs, salt, P);
  };
  return function restore() { P.extractFromUrl = realExtract; };
}

const saltedHandler = (url, timeoutMs, salt, P) => P.buildPaletteFromClusters(CLUSTERS, salt);

/* ========================================================================== */
console.log('\n== unit: salted palette.js ==');
{
  const env = makeEnv();
  const P = env.win.EchosPalette;
  check('palette.js exposes the public API', P && typeof P.extractFromUrl === 'function' && typeof P.paletteFromImage === 'function'
    && typeof P.buildPaletteFromClusters === 'function' && typeof P.namePalette === 'function' && typeof P.normalizePalette === 'function');

  const input = { bg: '#2b3a55', accent: '#e07a5f', alt: '#81b29a' };
  const legacy = P.namePalette(input);
  const legacyNull = P.namePalette(input, null);
  const legacyEmpty = P.namePalette(input, '');
  check('namePalette: salt-less calls stay legacy (undefined/null/empty agree)',
    legacy.name === legacyNull.name && legacy.name === legacyEmpty.name
    && legacy.nameEn === legacyNull.nameEn && legacy.nameEn === legacyEmpty.nameEn && typeof legacy.name === 'string' && legacy.name.length > 0,
    legacy.name);
  check('namePalette: same salt is deterministic',
    P.namePalette(input, 7).name === P.namePalette(input, 7).name && P.namePalette(input, 'abc').name === P.namePalette(input, 'abc').name);
  const nameVariants = new Set();
  for (let s = 1; s <= 40; s += 1) nameVariants.add(P.namePalette(input, s).name);
  check('namePalette: a salt re-rolls the poetic name for at least some values', nameVariants.size >= 2, `got ${nameVariants.size} distinct names`);

  const legacyBuild = P.buildPaletteFromClusters(CLUSTERS);
  const legacyBuildNull = P.buildPaletteFromClusters(CLUSTERS, null);
  const legacyBuildEmpty = P.buildPaletteFromClusters(CLUSTERS, '');
  eq('buildPaletteFromClusters: salt-less calls stay legacy',
    [legacyBuild.name, legacyBuild.bg, legacyBuild.accent, legacyBuild.alt, legacyBuild.source],
    [legacyBuildNull.name, legacyBuildNull.bg, legacyBuildNull.accent, legacyBuildNull.alt, legacyBuildNull.source]);
  eq('buildPaletteFromClusters: empty-string salt equals no salt',
    [legacyBuild.name, legacyBuild.bg, legacyBuild.accent, legacyBuild.alt],
    [legacyBuildEmpty.name, legacyBuildEmpty.bg, legacyBuildEmpty.accent, legacyBuildEmpty.alt]);
  check('buildPaletteFromClusters: returns a normal cover palette', legacyBuild && legacyBuild.source === 'cover'
    && /^#[0-9a-f]{6}$/i.test(legacyBuild.bg) && /^#[0-9a-f]{6}$/i.test(legacyBuild.accent) && /^#[0-9a-f]{6}$/i.test(legacyBuild.alt),
    `${legacyBuild && legacyBuild.bg}/${legacyBuild && legacyBuild.accent}/${legacyBuild && legacyBuild.alt}`);
  const buildVariants = new Set();
  for (let s = 1; s <= 40; s += 1) {
    const p = P.buildPaletteFromClusters(CLUSTERS, s);
    buildVariants.add(`${p.name}|${p.accent}|${p.alt}`);
    check(`buildPaletteFromClusters(salt=${s}): valid hex colours`, /^#[0-9a-f]{6}$/i.test(p.bg) && /^#[0-9a-f]{6}$/i.test(p.accent) && /^#[0-9a-f]{6}$/i.test(p.alt), `${p.bg}/${p.accent}/${p.alt}`);
  }
  check('buildPaletteFromClusters: a salt shifts name/accent/alt for at least some values', buildVariants.size >= 2, `got ${buildVariants.size} distinct variants`);
  const b7a = P.buildPaletteFromClusters(CLUSTERS, 7);
  const b7b = P.buildPaletteFromClusters(CLUSTERS, 7);
  eq('buildPaletteFromClusters: same salt is deterministic', [b7a.name, b7a.bg, b7a.accent, b7a.alt], [b7b.name, b7b.bg, b7b.accent, b7b.alt]);

  const imgPal = P.paletteFromImage({});
  const imgPalNull = P.paletteFromImage({}, null);
  check('paletteFromImage: reads the canvas into a cover palette', imgPal && imgPal.source === 'cover' && typeof imgPal.name === 'string', imgPal && imgPal.name);
  eq('paletteFromImage: salt-less call equals null salt',
    [imgPal.name, imgPal.bg, imgPal.accent, imgPal.alt], [imgPalNull.name, imgPalNull.bg, imgPalNull.accent, imgPalNull.alt]);
  const imgVariants = new Set();
  for (let s = 1; s <= 40; s += 1) {
    const p = P.paletteFromImage({}, s);
    imgVariants.add(`${p.name}|${p.accent}|${p.alt}`);
  }
  check('paletteFromImage: a salt shifts the cover palette for at least some values', imgVariants.size >= 2, `got ${imgVariants.size} distinct variants`);

  const ok2 = await P.extractFromUrl('https://cover.example/ok.jpg', 500);
  check('extractFromUrl: 2-arg call still returns a cover palette', ok2 && ok2.source === 'cover' && typeof ok2.name === 'string', ok2 && ok2.name);
  const okNull = await P.extractFromUrl('https://cover.example/ok.jpg', 500, null);
  eq('extractFromUrl: 2-arg call equals explicit null/undefined salt',
    [ok2.name, ok2.bg, ok2.accent, ok2.alt], [okNull.name, okNull.bg, okNull.accent, okNull.alt]);
  const extVariants = new Set();
  for (let s = 1; s <= 24; s += 1) {
    const p = await P.extractFromUrl('https://cover.example/ok.jpg', 500, s);
    extVariants.add(`${p.name}|${p.accent}|${p.alt}`);
  }
  check('extractFromUrl: optional third salt arg shifts the palette for at least some values', extVariants.size >= 2, `got ${extVariants.size} distinct variants`);
  const failP = await P.extractFromUrl('https://cover.example/fail.jpg', 300);
  check('extractFromUrl: image error resolves null', failP === null, String(failP));
  const timeoutP = await P.extractFromUrl('https://cover.example/timeout.jpg', 30);
  check('extractFromUrl: timeout resolves null', timeoutP === null, String(timeoutP));
  const emptyP = await P.extractFromUrl('', 100);
  check('extractFromUrl: empty url resolves null', emptyP === null, String(emptyP));
}

/* ========================================================================== */
console.log('\n== main env: refresh -> info cache -> catalog merge ==');
{
  const env = makeEnv({
    state: cleanState({ removedSeeds: ['s3'], customAlbums: [customAlbum('555')] }),
  });
  const EI = env.win.EchosInfo;
  check('window.EchosInfo exposed: refresh/clear/resetSite + key', EI && typeof EI.refresh === 'function' && typeof EI.clear === 'function'
    && typeof EI.resetSite === 'function' && EI.key === 'echos.v2.info');
  eq('Echos.keys.INFO_KEY', env.win.Echos.keys.INFO_KEY, 'echos.v2.info');
  eq('Echos.keys.SEARCH_HISTORY_KEY', env.win.Echos.keys.SEARCH_HISTORY_KEY, 'echos.v2.searchHistory');
  eq('Echos.keys.SEARCH_PRESETS_HIDDEN_KEY', env.win.Echos.keys.SEARCH_PRESETS_HIDDEN_KEY, 'echos.v2.searchPresetsHidden');
  eq('Echos.version stays 1.1.2', env.win.Echos.version, '1.1.2');

  await env.boot();
  eq('eligible albums = active seeds + custom (removed seed s3 excluded)', env.win.Echos.allAlbums().map((a) => a.id).sort(), ['ne555', 's1', 's2']);
  eq('boot: no info cache yet', env.storage.getItem('echos.v2.info'), null);

  /* 1.1.2 batch 7: 「清除信息缓存」 (refresh) also drops the local search history
     and the "presets hidden" marker, while every other echos.* / non-echos key stays. */
  env.storage.setItem('echos.v2.searchHistory', JSON.stringify(['周杰伦', 'The Wall']));
  env.storage.setItem('echos.v2.searchPresetsHidden', '1');
  env.storage.setItem('echos.v2.other', 'keep-other');
  env.storage.setItem('other.key', 'keep-me');

  const restore = stubPalette(env, saltedHandler);
  env.calls.length = 0;
  env.setLog.length = 0;
  const progress = [];
  const result = await EI.refresh({ onProgress(p) { progress.push(p); } });
  eq('refresh result: { ok:true, count:3, failed:0 }', [result.ok, result.count, result.failed], [true, 3, 0]);
  check('refresh (batch 7): also removes echos.v2.searchHistory + echos.v2.searchPresetsHidden',
    env.storage.getItem('echos.v2.searchHistory') === null && env.storage.getItem('echos.v2.searchPresetsHidden') === null,
    `history=${env.storage.getItem('echos.v2.searchHistory')} hidden=${env.storage.getItem('echos.v2.searchPresetsHidden')}`);
  check('refresh (batch 7): leaves other echos.* + non-echos keys untouched',
    env.storage.getItem('echos.v2.other') === 'keep-other' && env.storage.getItem('other.key') === 'keep-me',
    `other=${env.storage.getItem('echos.v2.other')} plain=${env.storage.getItem('other.key')}`);

  check('progress: 4 calls (initial 0 + one per album)', progress.length === 4, JSON.stringify(progress));
  check('progress: first call is { done:0, total:3, current:"", failed:0 }',
    progress[0] && progress[0].done === 0 && progress[0].total === 3 && progress[0].current === '' && progress[0].failed === 0,
    JSON.stringify(progress[0]));
  check('progress: done is monotonic 0..total, total fixed at 3, current is a string, failed is a number',
    progress.every((p, i) => p && p.total === 3 && typeof p.done === 'number' && p.done >= 0 && p.done <= 3
      && (i === 0 || p.done >= progress[i - 1].done) && typeof p.current === 'string' && typeof p.failed === 'number'),
    JSON.stringify(progress));
  check('progress: final call is { done:3, current:<album name>, failed:0 }',
    progress[3] && progress[3].done === 3 && progress[3].current.length > 0 && progress[3].failed === 0,
    JSON.stringify(progress[3]));
  eq('progress: every album name is reported exactly once', progress.slice(1).map((p) => p.current).sort(), ['Custom 555', 'Sleeve One', 'Sleeve Two']);

  eq('refresh: extractFromUrl called once per eligible album', env.calls.length, 3);
  check('refresh: every extract uses timeout 5500 and a numeric salt',
    env.calls.every((c) => c.timeoutMs === 5500 && typeof c.salt === 'number' && c.salt >= 0), JSON.stringify(env.calls));
  check('refresh: relative bundled cover passed as-is (s1)',
    env.callFor(COVER_NEEDLE.s1) && env.callFor(COVER_NEEDLE.s1).url === 'assets/covers/s1.webp', env.callFor(COVER_NEEDLE.s1) && env.callFor(COVER_NEEDLE.s1).url);
  check('refresh: remote cover goes through the sized/proxied cover URL (s2)',
    env.callFor('s2.jpg') && env.callFor('s2.jpg').url.indexOf('s2.jpg') !== -1 && env.callFor('s2.jpg').url.indexOf('param=600y600') !== -1,
    env.callFor('s2.jpg') && env.callFor('s2.jpg').url);
  check('refresh: remote cover for the custom album is sized too (ne555)',
    env.callFor(COVER_NEEDLE.ne555) && env.callFor(COVER_NEEDLE.ne555).url.indexOf('c555.jpg') !== -1 && env.callFor(COVER_NEEDLE.ne555).url.indexOf('param=600y600') !== -1,
    env.callFor(COVER_NEEDLE.ne555) && env.callFor(COVER_NEEDLE.ne555).url);

  const info = env.info();
  check('echos.v2.info saved: { version:1, albums:{...} }', info && info.version === 1 && info.albums && typeof info.albums === 'object' && !Array.isArray(info.albums), JSON.stringify(info && Object.keys(info.albums || {})));
  eq('info albums = eligible album ids (s3 excluded)', Object.keys(info.albums).sort(), ['ne555', 's1', 's2']);
  for (const id of ['s1', 's2', 'ne555']) {
    const e = info.albums[id];
    check(`info[${id}]: artSeed + paletteSalt + palette stored`,
      e && Number.isInteger(e.artSeed) && e.artSeed >= 0 && Number.isInteger(e.paletteSalt) && e.paletteSalt >= 0
      && e.palette && typeof e.palette.name === 'string' && typeof e.palette.bg === 'string' && typeof e.palette.accent === 'string',
      JSON.stringify(e));
    const expected = env.win.EchosPalette.buildPaletteFromClusters(CLUSTERS, e.paletteSalt);
    eq(`info[${id}]: stored palette equals the salted extraction for its paletteSalt`,
      [e.palette.name, e.palette.bg, e.palette.accent, e.palette.alt],
      [expected.name, expected.bg, expected.accent, expected.alt]);
    const call = env.callFor(COVER_NEEDLE[id]);
    eq(`info[${id}]: extractFromUrl received the stored paletteSalt as its third arg`, call && call.salt, e.paletteSalt);
  }

  check('state + info persisted before refresh resolves',
    env.storage.getItem('echos.v2') !== null && env.storage.getItem('echos.v2.info') !== null
    && env.setLog.includes('echos.v2.info') && env.setLog.includes('echos.v2'), JSON.stringify(env.setLog));
  check('info cache written before state save', env.setLog.indexOf('echos.v2.info') !== -1
    && env.setLog.indexOf('echos.v2.info') < env.setLog.lastIndexOf('echos.v2') && env.setLog.lastIndexOf('echos.v2') !== env.setLog.indexOf('echos.v2.info'));

  const a1 = env.get('s1');
  const a2 = env.get('s2');
  const ac = env.get('ne555');
  check('catalog view (getAlbum) carries the artSeed + palette overrides',
    a1.artSeed === info.albums.s1.artSeed && a1.palette.name === info.albums.s1.palette.name
    && a2.artSeed === info.albums.s2.artSeed && a2.palette.name === info.albums.s2.palette.name
    && ac.artSeed === info.albums.ne555.artSeed && ac.palette.name === info.albums.ne555.palette.name);
  check('allAlbums() exposes the same merged copies',
    env.album('s1').artSeed === info.albums.s1.artSeed && env.album('s1').palette.name === info.albums.s1.palette.name
    && env.album('s2').artSeed === info.albums.s2.artSeed && env.album('ne555').artSeed === info.albums.ne555.artSeed);
  check('window.getAlbum shares the merged view', env.win.getAlbum('s1') && env.win.getAlbum('s1').palette.name === info.albums.s1.palette.name);
  check('catalog copy is not the base record', env.eval("seedAlbums.find(a => a.id === 's1')") !== a1);

  eq('base seed record palette untouched', env.eval("seedAlbums.find(a => a.id === 's1').palette.name"), 'Base One');
  eq('base seed record artSeed untouched', env.eval("typeof seedAlbums.find(a => a.id === 's1').artSeed"), 'undefined');
  eq('base custom record palette untouched', env.eval('customAlbums[0].palette.name'), 'Base Custom');
  eq('base custom record tracks untouched', env.eval('customAlbums[0].tracks.length'), 1);
  const saved = env.savedState();
  eq('saved state keeps the base custom palette (override not persisted into library data)', saved.customAlbums[0].palette.name, 'Base Custom');
  eq('saved state keeps autoChangeDisc as stored', saved.autoChangeDisc, false);
  eq('saved state version stays 2', saved.version, 2);

  const recMerged = env.win.Echos.registerRecommendationAlbum({ id: 's1', name: 'Rec copy', artist: 'X', tracks: [] });
  check('registerRecommendationAlbum id also receives the info override (s1)', recMerged && recMerged.id === 's1' && recMerged.artSeed === info.albums.s1.artSeed,
    JSON.stringify(recMerged && { id: recMerged.id, artSeed: recMerged.artSeed }));

  /* second refresh: every album gets a fresh artSeed + paletteSalt */
  const oldInfo = info;
  env.calls.length = 0;
  env.setLog.length = 0;
  const r2 = await EI.refresh();
  eq('second refresh result', [r2.ok, r2.count, r2.failed], [true, 3, 0]);
  const info2 = env.info();
  check('second refresh re-rolls artSeed + paletteSalt for every album',
    ['s1', 's2', 'ne555'].every((id) => info2.albums[id].artSeed !== oldInfo.albums[id].artSeed && info2.albums[id].paletteSalt !== oldInfo.albums[id].paletteSalt));
  check('second refresh re-extracts with the new salts',
    ['s1', 's2', 'ne555'].every((id) => { const c = env.callFor(COVER_NEEDLE[id]); return c && c.salt === info2.albums[id].paletteSalt; }));
  check('second refresh updates the catalog view to the new overrides',
    env.get('s1').artSeed === info2.albums.s1.artSeed && env.get('s1').palette.name === info2.albums.s1.palette.name);

  /* a throwing listener must never break refresh */
  const rThrow = await EI.refresh({ onProgress() { throw new Error('listener boom'); } });
  eq('a throwing onProgress listener never breaks refresh', [rThrow.ok, rThrow.count, rThrow.failed], [true, 3, 0]);

  /* failed write: reject + leave stored/in-memory state untouched */
  const beforeFailRaw = env.storage.getItem('echos.v2.info');
  const beforeFailSeed = env.get('s1').artSeed;
  env.storage.setItem('echos.v2.searchHistory', JSON.stringify(['失败时保留']));
  env.storage.setItem('echos.v2.searchPresetsHidden', '1');
  env.ctl.failInfoWrite = true;
  let writeErr = null;
  try { await EI.refresh(); } catch (err) { writeErr = err; }
  env.ctl.failInfoWrite = false;
  check('refresh rejects when echos.v2.info cannot be written', writeErr && /无法写入本地缓存/.test(writeErr.message), writeErr && writeErr.message);
  eq('failed write leaves the stored info cache unchanged', env.storage.getItem('echos.v2.info'), beforeFailRaw);
  eq('failed write leaves the in-memory override unchanged', env.get('s1').artSeed, beforeFailSeed);
  check('failed write (batch 7): search history + presets marker are NOT removed on a failed refresh',
    env.storage.getItem('echos.v2.searchHistory') === JSON.stringify(['失败时保留']) && env.storage.getItem('echos.v2.searchPresetsHidden') === '1',
    `history=${env.storage.getItem('echos.v2.searchHistory')} hidden=${env.storage.getItem('echos.v2.searchPresetsHidden')}`);
  const rAfterFail = await EI.refresh();
  eq('refresh works again once writing recovers', [rAfterFail.ok, rAfterFail.failed], [true, 0]);
  check('recovered refresh (batch 7): clears the search history + presets marker',
    env.storage.getItem('echos.v2.searchHistory') === null && env.storage.getItem('echos.v2.searchPresetsHidden') === null);
  restore();
}

/* ========================================================================== */
console.log('\n== failure fallbacks ==');
{
  /* previous override exists: extraction failure keeps the previous palette */
  const envF = makeEnv({ seedAlbums: SEED_ALBUMS.slice(0, 2), state: cleanState() });
  await envF.boot();
  const restoreOk = stubPalette(envF, saltedHandler);
  const r1 = await envF.win.EchosInfo.refresh();
  const infoOk = envF.info();
  check('failure env: first refresh succeeds', r1.ok && r1.failed === 0 && infoOk && infoOk.albums.s1 && infoOk.albums.s2);
  const restoreNull = stubPalette(envF, () => null);
  const progF = [];
  const r2 = await envF.win.EchosInfo.refresh({ onProgress(p) { progF.push(p); } });
  eq('extraction failures still resolve { ok:true, count:2, failed:2 }', [r2.ok, r2.count, r2.failed], [true, 2, 2]);
  const infoPrev = envF.info();
  check('failed extraction keeps the previous override palette for each album',
    ['s1', 's2'].every((id) => infoPrev.albums[id].palette.name === infoOk.albums[id].palette.name
      && infoPrev.albums[id].palette.bg === infoOk.albums[id].palette.bg
      && infoPrev.albums[id].palette.accent === infoOk.albums[id].palette.accent
      && infoPrev.albums[id].palette.alt === infoOk.albums[id].palette.alt),
    ['s1', 's2'].map((id) => `${infoOk.albums[id].palette.name} -> ${infoPrev.albums[id].palette.name}`).join(' / '));
  check('failed extraction still re-rolls artSeed + paletteSalt',
    ['s1', 's2'].every((id) => infoPrev.albums[id].artSeed !== infoOk.albums[id].artSeed && infoPrev.albums[id].paletteSalt !== infoOk.albums[id].paletteSalt));
  eq('progress reports the final failed count', progF[progF.length - 1].failed, 2);
  eq('progress reports failed count on the last done step only', progF.map((p) => p.failed), [0, 1, 2]);
  check('catalog view keeps the previous override palette after failed extraction',
    envF.get('s1').palette.name === infoOk.albums.s1.palette.name && envF.get('s1').artSeed === infoPrev.albums.s1.artSeed);
  restoreNull();
  restoreOk();

  /* no previous override: fall back to the base palette, still new artSeed */
  const envB = makeEnv({ seedAlbums: SEED_ALBUMS.slice(0, 2), state: cleanState() });
  await envB.boot();
  stubPalette(envB, () => null);
  const progB = [];
  const rB = await envB.win.EchosInfo.refresh({ onProgress(p) { progB.push(p); } });
  eq('fresh env: all extraction fails -> { ok:true, count:2, failed:2 }', [rB.ok, rB.count, rB.failed], [true, 2, 2]);
  const infoB = envB.info();
  check('failed extraction without previous override falls back to the base palette',
    infoB.albums.s1.palette.name === 'Base One' && infoB.albums.s2.palette.name === 'Base Two',
    `${infoB.albums.s1.palette.name} / ${infoB.albums.s2.palette.name}`);
  check('failed extraction still gives a numeric artSeed in the catalog view',
    typeof envB.get('s1').artSeed === 'number' && envB.get('s1').artSeed === infoB.albums.s1.artSeed && typeof envB.get('s2').artSeed === 'number');

  /* listener omitted entirely */
  const rNoCb = await envB.win.EchosInfo.refresh();
  eq('refresh works without an onProgress option', [rNoCb.ok, rNoCb.count], [true, 2]);
}

/* ========================================================================== */
console.log('\n== guard + edge cases ==');
{
  /* refresh before the library is loaded */
  const envN = makeEnv({ seedAlbums: SEED_ALBUMS.slice(0, 1), state: cleanState() });
  let bootErr = null;
  try { await envN.win.EchosInfo.refresh(); } catch (err) { bootErr = err; }
  check('refresh before loadLibraryData rejects with the Chinese message', bootErr && bootErr.message === '专辑数据尚未加载，请稍后再试。', bootErr && bootErr.message);
  eq('refresh before boot writes nothing', envN.storage.getItem('echos.v2.info'), null);

  /* album without any cover: counted, extraction skipped, failed++ */
  const envC = makeEnv({
    seedAlbums: [SEED_ALBUMS[0]],
    state: cleanState({ customAlbums: [customAlbum('777', { cover: '', name: 'No Cover Album', palette: BASE_PALETTES.c2 })] }),
  });
  await envC.boot();
  stubPalette(envC, saltedHandler);
  const rC = await envC.win.EchosInfo.refresh();
  eq('album without cover: still counted, extraction skipped, failed=1', [rC.ok, rC.count, rC.failed, envC.calls.length], [true, 2, 1, 1]);
  const infoC = envC.info();
  check('album without cover keeps its base palette and still gets a numeric artSeed',
    infoC.albums.ne777 && infoC.albums.ne777.palette.name === 'Base NoCover'
    && Number.isInteger(infoC.albums.ne777.artSeed) && Number.isInteger(infoC.albums.ne777.paletteSalt) && envC.get('ne777').artSeed === infoC.albums.ne777.artSeed,
    JSON.stringify(infoC.albums.ne777 && { palette: infoC.albums.ne777.palette.name, artSeed: infoC.albums.ne777.artSeed }));

  /* empty eligible set (only seed removed) */
  const envE = makeEnv({ seedAlbums: [SEED_ALBUMS[0]], state: cleanState({ removedSeeds: ['s1'] }) });
  await envE.boot();
  stubPalette(envE, saltedHandler);
  const progE = [];
  const rE = await envE.win.EchosInfo.refresh({ onProgress(p) { progE.push(p); } });
  const infoE = envE.info();
  check('empty eligible set: resolves { ok:true, count:0, failed:0 } and writes an empty info cache',
    rE.ok === true && rE.count === 0 && rE.failed === 0 && infoE && infoE.version === 1 && Object.keys(infoE.albums).length === 0 && envE.calls.length === 0,
    JSON.stringify([rE, infoE]));
  eq('empty eligible set: progress is the single initial call', progE.map((p) => [p.done, p.total]), [[0, 0]]);

  /* malformed / old-version info cache is ignored */
  const envBad = makeEnv({ seedAlbums: SEED_ALBUMS.slice(0, 1), state: cleanState() });
  envBad.storage.setItem('echos.v2.info', JSON.stringify({ version: 2, albums: { s1: { artSeed: 123, palette: { name: 'Poison' } } } }));
  await envBad.boot();
  check('an info cache with the wrong version is ignored',
    envBad.get('s1').palette.name === 'Base One' && typeof envBad.get('s1').artSeed === 'undefined',
    `${envBad.get('s1').palette.name}/${envBad.get('s1').artSeed}`);
  const envBad2 = makeEnv({ seedAlbums: SEED_ALBUMS.slice(0, 1), state: cleanState() });
  envBad2.storage.setItem('echos.v2.info', '{not valid json');
  await envBad2.boot();
  check('corrupt info cache JSON is ignored', envBad2.get('s1').palette.name === 'Base One' && typeof envBad2.get('s1').artSeed === 'undefined');
}

/* ========================================================================== */
console.log('\n== clear(): drop the info cache + search history, keep other data ==');
{
  const env = makeEnv({ seedAlbums: SEED_ALBUMS.slice(0, 1), state: cleanState() });
  await env.boot();
  stubPalette(env, saltedHandler);
  const r1 = await env.win.EchosInfo.refresh();
  const info1 = env.info();
  check('clear setup: refresh gives an override in the catalog', r1.ok && info1.albums.s1
    && env.get('s1').palette.name === info1.albums.s1.palette.name && env.get('s1').artSeed === info1.albums.s1.artSeed);
  const stateBefore = env.storage.getItem('echos.v2');
  /* 1.1.2 batch 6: 「清除信息缓存」 also clears the local search history, while
     every other echos.* key (library state, NetEase auth/session, …) and any
     unrelated origin key is left alone. */
  env.storage.setItem('echos.v2.searchHistory', JSON.stringify(['周杰伦', 'The Wall', '晴天']));
  env.storage.setItem('echos.v2.searchPresetsHidden', '1');
  env.storage.setItem('echos.v2.netease.auth', '{"token":"keep"}');
  env.storage.setItem('echos.v2.other', 'keep-other');
  env.session.setItem('echos.session.keep', 'keep-session-echos');
  env.storage.setItem('other.key', 'keep-me');
  const ret = env.win.EchosInfo.clear();
  check('clear(): removes echos.v2.info', env.storage.getItem('echos.v2.info') === null);
  check('clear(): also removes echos.v2.searchHistory', env.storage.getItem('echos.v2.searchHistory') === null,
    String(env.storage.getItem('echos.v2.searchHistory')));
  check('clear() (batch 7): also removes echos.v2.searchPresetsHidden', env.storage.getItem('echos.v2.searchPresetsHidden') === null,
    String(env.storage.getItem('echos.v2.searchPresetsHidden')));
  check('clear(): returns undefined', ret === undefined);
  check('clear(): catalog falls back to the base palette + no artSeed',
    env.get('s1').palette.name === 'Base One' && typeof env.get('s1').artSeed === 'undefined' && env.album('s1').palette.name === 'Base One',
    `${env.get('s1').palette.name}/${env.get('s1').artSeed}`);
  eq('clear(): leaves the library state (echos.v2) untouched', env.storage.getItem('echos.v2'), stateBefore);
  check('clear(): leaves other echos.* keys untouched (local + session)',
    env.storage.getItem('echos.v2.netease.auth') === '{"token":"keep"}'
    && env.storage.getItem('echos.v2.other') === 'keep-other'
    && env.session.getItem('echos.session.keep') === 'keep-session-echos',
    `${env.storage.getItem('echos.v2.netease.auth')}/${env.storage.getItem('echos.v2.other')}/${env.session.getItem('echos.session.keep')}`);
  check('clear(): leaves unrelated origin keys untouched', env.storage.getItem('other.key') === 'keep-me');
  check('clear(): idempotent (second call is safe)', env.win.EchosInfo.clear() === undefined
    && env.storage.getItem('echos.v2.info') === null && env.storage.getItem('echos.v2.searchHistory') === null
    && env.storage.getItem('echos.v2.searchPresetsHidden') === null);
  eq('clear(): does not recreate the info key', env.info(), null);
  const rAgain = await env.win.EchosInfo.refresh();
  const infoAgain = env.info();
  check('refresh after clear re-creates overrides from scratch',
    rAgain.ok && rAgain.count === 1 && rAgain.failed === 0 && infoAgain && infoAgain.albums.s1
    && env.get('s1').artSeed === infoAgain.albums.s1.artSeed && env.get('s1').palette.name === infoAgain.albums.s1.palette.name);
}

/* ========================================================================== */
console.log('\n== resetSite(): clear every echos.* key, keep other origin data ==');
{
  const env = makeEnv({ seedAlbums: SEED_ALBUMS.slice(0, 2), state: cleanState() });
  await env.boot();
  stubPalette(env, saltedHandler);
  await env.win.EchosInfo.refresh();
  env.storage.setItem('echos.v2.searchHistory', JSON.stringify(['周杰伦', 'The Wall']));
  env.storage.setItem('echos.v2.searchPresetsHidden', '1');
  env.storage.setItem('other.key', 'keep-me');
  env.session.setItem('echos.temp', 'x');
  env.session.setItem('other.session', 'keep-session');
  const beforeKeys = Array.from(env.storage._map.keys());
  check('resetSite setup: echos.* (incl. searchHistory) + non-echos keys exist in both storages',
    beforeKeys.some((k) => k.indexOf('echos.') === 0) && beforeKeys.includes('echos.v2.searchHistory')
    && beforeKeys.includes('other.key')
    && env.session.length === 2 && env.session.getItem('echos.v2.info') === null);
  const ret = env.win.EchosInfo.resetSite();
  check('resetSite(): returns undefined', ret === undefined);
  const afterKeys = Array.from(env.storage._map.keys());
  const afterSession = Array.from(env.session._map.keys());
  check('resetSite(): removes every echos.* key from localStorage', afterKeys.every((k) => k.indexOf('echos.') !== 0), JSON.stringify(afterKeys));
  check('resetSite(): removes echos.* keys from sessionStorage', afterSession.every((k) => k.indexOf('echos.') !== 0) && afterSession.includes('other.session'), JSON.stringify(afterSession));
  check('resetSite(): leaves unrelated localStorage/sessionStorage keys alone',
    env.storage.getItem('other.key') === 'keep-me' && env.session.getItem('other.session') === 'keep-session');
  check('resetSite(): echos.v2 + echos.v2.info + echos.v2.searchHistory are gone',
    env.storage.getItem('echos.v2') === null && env.storage.getItem('echos.v2.info') === null
    && env.storage.getItem('echos.v2.searchHistory') === null);
  check('resetSite() (batch 7): echos.v2.searchPresetsHidden is gone too', env.storage.getItem('echos.v2.searchPresetsHidden') === null);
  /* resetSite() does not touch the live catalog (community reloads right after);
     proving the in-memory infoCache was cleared: a rebuild alone drops overrides. */
  env.win.buildCatalog();
  check('resetSite(): after a catalog rebuild the in-memory overrides are gone',
    env.get('s1').palette.name === 'Base One' && typeof env.get('s1').artSeed === 'undefined', `${env.get('s1').palette.name}/${env.get('s1').artSeed}`);
  env.win.loadStoredState();
  await env.win.loadLibraryData();
  env.win.buildCatalog();
  eq('after resetSite: a fresh boot loads the clean seed library', env.win.Echos.allAlbums().map((a) => a.id).sort(), ['s1', 's2']);
  check('after resetSite: fresh boot has default state + base palettes',
    env.win.Echos.state.sort === 'curated' && env.get('s1').palette.name === 'Base One' && env.get('s2').palette.name === 'Base Two');
}

/* ========================================================================== */
console.log(`\n== RESULT: ${passed} passed, ${failed} failed ==`);
if (failed) {
  console.log('Failures:');
  for (const f of failures) console.log(' - ' + f);
  process.exitCode = 1;
}
