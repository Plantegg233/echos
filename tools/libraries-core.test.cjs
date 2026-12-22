/* Echos — libraries.js headless core tests (no DOM)
 *
 * Loads the real libraries.js into a vm sandbox with a fake localStorage and a
 * minimal host surface (window.Echos.allAlbums, findSeedByNeteaseId, apiGet,
 * normalizeAlbum, ...), then exercises the persistence, membership, library CRUD,
 * active-library filtering and share-code codec paths without touching the UI.
 *
 * Run: node echos/tools/libraries-core.test.cjs
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const LIB_FILE = path.join(__dirname, '..', 'libraries.js');
const code = fs.readFileSync(LIB_FILE, 'utf8');

function makeStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    _map: map,
  };
}

function seed(id, name, artist, year) {
  return {
    id: String(id), neteaseId: String(id), name, artist, releaseYear: year,
    cover: 'https://p1.music.126.net/' + id + '.jpg', isSeed: true, seedIndex: 0,
    addedAt: 1000 + (Number(id) % 100),
  };
}

function custom(id, neteaseId, name, artist, year) {
  return {
    id: 'ne' + id, neteaseId: String(neteaseId), name, artist, releaseYear: year,
    cover: 'https://p1.music.126.net/' + neteaseId + '.jpg', isSeed: false, seedIndex: 0,
    addedAt: 1700000000000 + Number(neteaseId),
  };
}

function defaultAlbums() {
  return [
    seed('15196', "I'm OK", '周杰伦', 1999),
    seed('20001', '范特西', '周杰伦', 2001),
  ];
}

function makeEnv(opts) {
  opts = opts || {};
  const storage = opts.storage || makeStorage();
  const albums = (opts.albums || defaultAlbums()).slice();
  const seeds = (opts.seeds || albums).slice();
  const customAlbums = opts.customAlbums || [];
  const removedSeeds = opts.removedSeeds || new Set();
  let catalogSeq = 0;
  const apiCalls = [];

  const sandbox = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    TextEncoder, TextDecoder, Blob, Response, CompressionStream, DecompressionStream,
    atob, btoa,
    localStorage: storage,
    addEventListener() {}, removeEventListener() {},
    requestAnimationFrame(fn) { return setTimeout(fn, 0); },
    cancelAnimationFrame: clearTimeout,
    navigator: { clipboard: { writeText() { return Promise.resolve(); } } },
    Echos: { allAlbums() { return albums; } },
    findSeedByNeteaseId(id) {
      const k = String(id);
      return seeds.find((s) => s && (s.neteaseId === k || s.id === k)) || null;
    },
    normalizeAlbum(merged, o) {
      return Object.assign({}, merged, o, {
        tracks: merged.tracks || [], cover: merged.cover || '',
        palette: merged.palette || null,
      });
    },
    nextCatalogCode() { catalogSeq += 1; return 'C' + catalogSeq; },
    apiGet(url) {
      apiCalls.push(String(url));
      if (opts.apiGet) return opts.apiGet(url);
      const m = /\/album\/(\d+)/.exec(String(url));
      const id = m ? m[1] : '0';
      return Promise.resolve({
        album: {
          name: 'Album ' + id, artist: 'Artist ' + id,
          cover: 'https://p1.music.126.net/' + id + '.jpg', releaseYear: 2010,
          tracks: [{ id: 't' + id, name: 'Track ' + id, duration: 1000 }],
        },
      });
    },
    customAlbums, removedSeeds,
    announce() {}, showToast() {},
  };
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(code, ctx, { filename: 'libraries.js' });
  return { win: sandbox, libs: sandbox.EchosLibraries, storage, albums, seeds, customAlbums, removedSeeds, apiCalls };
}

/* ------------------------------------------------------------------ runner */

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

async function run() {
  let pass = 0, fail = 0;
  for (const t of tests) {
    try {
      await t.fn();
      pass += 1;
      console.log('ok   - ' + t.name);
    } catch (err) {
      fail += 1;
      console.log('FAIL - ' + t.name);
      console.log('       ' + (err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n       ') : err));
    }
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  if (fail) process.exitCode = 1;
}

/* ------------------------------------------------------------------- tests */

test('fresh store seeds one default library with the full catalog', () => {
  const env = makeEnv();
  const libs = env.libs;
  assert.strictEqual(libs.activeId(), 'lib_default');
  const list = libs.listLibraries();
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].name, '我的唱片架');
  assert.strictEqual(list[0].active, true);
  assert.strictEqual(list[0].count, 2);
  assert.deepEqual(list[0].albums.map((a) => a.id), ['15196', '20001']);
  const raw = JSON.parse(env.storage.getItem('echos.libraries.v1'));
  assert.strictEqual(raw.version, 1);
  assert.strictEqual(raw.activeId, 'lib_default');
  assert.strictEqual(raw.libraries.length, 1);
  assert.strictEqual(libs.getActive().name, '我的唱片架');
});

test('applyFilter returns the active library slice, preserving catalog order', () => {
  const env = makeEnv();
  const libs = env.libs;
  libs.createLibrary('旅行', { activate: false });
  const other = libs.listLibraries().find((l) => l.name === '旅行');
  assert.ok(other, 'created library exists');
  assert.strictEqual(libs.activeId(), 'lib_default', 'activate:false keeps the default library');
  assert.strictEqual(libs.applyFilter(env.albums).length, 2, 'active default library shows its two albums');
  libs.setActiveLibrary(other.id);
  assert.strictEqual(libs.applyFilter(env.albums).length, 0, 'empty library filters everything out');
  libs.addAlbumToLibraries('20001', [other.id]);
  assert.deepEqual(libs.applyFilter(env.albums).map((a) => a.id), ['20001']);
  libs.setActiveLibrary('lib_default');
  assert.deepEqual(libs.applyFilter(env.albums).map((a) => a.id), ['15196', '20001']);
  assert.strictEqual(libs.applyFilter(null).length, 0);
});

test('membership + add/remove/pickTargets without UI', async () => {
  const env = makeEnv();
  const libs = env.libs;
  libs.createLibrary('旅行', { activate: false });
  const travel = libs.listLibraries().find((l) => l.name === '旅行').id;

  assert.strictEqual(libs.isInAnyLibrary({ id: 'ne777', neteaseId: '777' }), false);
  // not in any library -> active library is the default target
  assert.deepEqual(await libs.pickTargets({ id: 'ne777', neteaseId: '777', name: '新唱片' }), ['lib_default']);

  const added = libs.addAlbumToLibraries({ id: 'ne777', neteaseId: '777' }, ['lib_default']);
  assert.deepEqual(added.added, ['lib_default']);
  assert.strictEqual(added.addedCount, 1);
  assert.strictEqual(libs.isInActiveLibrary({ id: 'ne777', neteaseId: '777' }), true);
  assert.strictEqual(libs.isInLibrary({ id: 'ne777', neteaseId: '777' }, travel), false);
  assert.deepEqual(libs.libraryIdsForAlbum({ id: 'ne777', neteaseId: '777' }), ['lib_default']);

  // already in one of two libraries -> UI-less fallback targets the active library only if missing there
  assert.deepEqual(await libs.pickTargets({ id: 'ne777', neteaseId: '777' }), []);
  libs.setActiveLibrary(travel);
  assert.deepEqual(await libs.pickTargets({ id: 'ne777', neteaseId: '777' }), [travel]);
  const second = libs.addAlbumToLibraries({ id: 'ne777', neteaseId: '777' }, [travel]);
  assert.deepEqual(second.added, [travel]);
  assert.strictEqual(second.addedCount, 1);
  // adding again to the same library is a no-op
  const again = libs.addAlbumToLibraries({ id: 'ne777', neteaseId: '777' }, [travel]);
  assert.strictEqual(again.addedCount, 0);
  // in every library -> empty target list (nothing to add)
  assert.deepEqual(await libs.pickTargets({ id: 'ne777', neteaseId: '777' }), []);

  // catalog seed by raw id and by object
  assert.strictEqual(libs.isInAnyLibrary('15196'), true, 'default library holds all seeds');
  assert.strictEqual(libs.isInAnyLibrary({ id: '15196' }), true);
  assert.strictEqual(libs.isInAnyLibrary({ id: '20001', neteaseId: '20001' }), true);
  // ensureInActive is idempotent
  libs.removeAlbumFromLibraries('15196', ['lib_default']);
  assert.strictEqual(libs.isInAnyLibrary('15196'), false);
  assert.strictEqual(libs.ensureInActive('15196'), true);
  assert.strictEqual(libs.ensureInActive('15196'), false);
  assert.strictEqual(libs.isInActiveLibrary({ id: '15196' }), true);

  // removeAlbumEverywhere removes every membership
  const removed = libs.removeAlbumEverywhere({ id: 'ne777', neteaseId: '777' });
  assert.deepEqual(removed.removedFrom.sort(), ['lib_default', travel].sort());
  assert.strictEqual(libs.isInAnyLibrary({ id: 'ne777', neteaseId: '777' }), false);
});

test('unknown or empty items are safe no-ops', () => {
  const env = makeEnv();
  const libs = env.libs;
  assert.strictEqual(libs.isInAnyLibrary(null), false);
  const before = libs.listLibraries()[0].count;
  const r1 = libs.addAlbumToLibraries(null, ['lib_default']);
  assert.strictEqual(r1.addedCount, 0);
  const r2 = libs.addAlbumToLibraries({ id: 'x' }, ['nope']);
  assert.strictEqual(r2.addedCount, 0);
  const r3 = libs.removeAlbumEverywhere(null);
  assert.deepEqual(r3.removedFrom, []);
  assert.strictEqual(libs.listLibraries()[0].count, before);
});

test('library CRUD, unique names, switching and cycle', () => {
  const env = makeEnv();
  const libs = env.libs;
  const created = libs.createLibrary('  旅行  ', { author: '  阿澈  ', intro: '  夜晚\n\n\n听  ', tags: '#夜晚, 循环，旅行;夜晚' });
  assert.strictEqual(created.name, '旅行');
  assert.strictEqual(created.author, '阿澈');
  assert.strictEqual(created.intro, '夜晚\n\n听');
  assert.deepEqual(created.tags, ['夜晚', '循环', '旅行']);
  assert.strictEqual(libs.activeId(), created.id, 'new library becomes active by default');
  assert.strictEqual(libs.listLibraries().length, 2);

  const dup = libs.createLibrary('旅行', { activate: false });
  assert.strictEqual(dup.name, '旅行 2');
  assert.strictEqual(libs.activeId(), created.id, 'activate:false keeps the previous active library');

  assert.throws(() => libs.createLibrary('   '), /请先给唱片库起个名字/);
  assert.throws(() => libs.updateLibrary(created.id, { name: '' }), /请先给唱片库起个名字/);
  const updated = libs.updateLibrary(created.id, { name: '旅行', author: '新作者', intro: '新简介', tags: ['a', 'b'] });
  assert.strictEqual(updated.name, '旅行');
  assert.strictEqual(updated.author, '新作者');
  assert.strictEqual(updated.intro, '新简介');
  assert.deepEqual(updated.tags, ['a', 'b']);
  assert.throws(() => libs.updateLibrary('missing', { name: 'x' }), /唱片库不存在/);

  assert.strictEqual(libs.setActiveLibrary('missing'), false);
  assert.strictEqual(libs.setActiveLibrary(created.id), false, 'already active');
  assert.strictEqual(libs.setActiveLibrary(dup.id), true);
  assert.strictEqual(libs.activeId(), dup.id);

  // cycle walks the sorted list (newest first: [dup, 旅行, default])
  assert.strictEqual(libs.cycle(1), true);
  assert.strictEqual(libs.activeId(), created.id);
  assert.strictEqual(libs.cycle(1), true);
  assert.strictEqual(libs.activeId(), 'lib_default');
  assert.strictEqual(libs.cycle(1), true);
  assert.strictEqual(libs.activeId(), dup.id);
  assert.strictEqual(libs.cycle(-1), true);
  assert.strictEqual(libs.activeId(), 'lib_default');

  // deleting a non-active library keeps the active one and reports nextActiveId:null
  const res = libs.deleteLibrary(dup.id);
  assert.strictEqual(res.nextActiveId, null);
  assert.strictEqual(libs.activeId(), 'lib_default');
  assert.strictEqual(libs.listLibraries().length, 2);
  // deleting the active library promotes its neighbour and reports it
  const tmp = libs.createLibrary('临时', { activate: true });
  const res2 = libs.deleteLibrary(tmp.id);
  assert.ok(res2.nextActiveId && res2.nextActiveId !== tmp.id, 'nextActiveId reported');
  assert.strictEqual(libs.activeId(), res2.nextActiveId);
  assert.strictEqual(libs.listLibraries().length, 2);
  assert.strictEqual(libs.deleteLibrary('missing'), false);
  libs.deleteLibrary(created.id);
  assert.strictEqual(libs.listLibraries().length, 1);
  assert.throws(() => libs.deleteLibrary('lib_default'), /至少保留一张唱片库/);
  assert.strictEqual(libs.cycle(1), false, 'cycle with one library is a no-op');
});

test('limits: 24 libraries and 500 albums per library', () => {
  const env = makeEnv();
  const libs = env.libs;
  for (let i = 0; i < 23; i++) libs.createLibrary('L' + i, { activate: false });
  assert.strictEqual(libs.listLibraries().length, 24);
  assert.throws(() => libs.createLibrary('overflow'), /最多只能保存 24 张唱片库/);

  const ids = [];
  for (let i = 0; i < 510; i++) ids.push('ne' + (1000 + i));
  libs.__test.setStoreRaw({ version: 1, activeId: 'big', libraries: [{ id: 'big', name: '大库', albumIds: ids, createdAt: 1, updatedAt: 1 }] });
  assert.strictEqual(libs.listLibraries()[0].count, 500, 'albumIds are capped at 500 on load');
});

test('store sanitising: garbage, duplicates, bad activeId, tags and albumIds', () => {
  const env = makeEnv();
  const libs = env.libs;
  const store = libs.__test.setStoreRaw({
    version: 1,
    activeId: 'missing',
    libraries: [
      null, 42, 'nope',
      {
        id: 'bad id!', name: '  两个   空格  ', albumIds: ['15196', '15196', 'bad id!', 'ne777', 7],
        tags: ['#a', 'A', 'b', '  ', 'x'.repeat(20)], createdAt: 'x',
      },
      { id: 'second', name: '第二', albumIds: ['20001'], createdAt: 5, updatedAt: 6 },
    ],
  });
  assert.strictEqual(store.libraries.length, 2);
  assert.strictEqual(store.activeId, store.libraries[0].id, 'bad activeId falls back to the first library');
  const first = store.libraries[0];
  assert.ok(/^lib_/.test(first.id), 'invalid id is regenerated: ' + first.id);
  assert.strictEqual(first.name, '两个 空格');
  // numeric keys coerce to strings; 'bad id!' is dropped; duplicates collapse
  assert.deepEqual(first.albumIds, ['15196', 'ne777', '7']);
  assert.deepEqual(first.tags, ['a', 'b', 'xxxxxxxxxxxxxxxx']);
  assert.strictEqual(libs.listLibraries().length, 2);
  assert.strictEqual(libs.listLibraries()[0].count, 3);
});

test('store persists across reloads and keeps active library + memberships', () => {
  const storage = makeStorage();
  const env = makeEnv({ storage });
  const libs = env.libs;
  const lib = libs.createLibrary('夜行歌单', { author: '测试', intro: '一条简介', tags: ['夜晚'], activate: false });
  libs.addAlbumToLibraries({ id: 'ne777', neteaseId: '777' }, ['lib_default', lib.id]);
  libs.updateLibrary(lib.id, { intro: '改过的简介' });
  libs.setActiveLibrary(lib.id);

  const env2 = makeEnv({ storage });
  const libs2 = env2.libs;
  assert.strictEqual(libs2.activeId(), lib.id);
  const list = libs2.listLibraries();
  const names = list.map((l) => l.name);
  assert.deepEqual(names, ['夜行歌单', '我的唱片架']);
  const reloaded = list.find((l) => l.id === lib.id);
  assert.strictEqual(reloaded.intro, '改过的简介');
  assert.strictEqual(reloaded.author, '测试');
  assert.deepEqual(reloaded.tags, ['夜晚']);
  assert.strictEqual(reloaded.count, 1);
  // the non-catalog snapshot is still tracked by key, even though it does not resolve
  assert.strictEqual(libs2.isInAnyLibrary({ id: 'ne777', neteaseId: '777' }), true);
});

test('share code round-trip and tamper/corruption handling', async () => {
  const albums = defaultAlbums().concat([custom('777', 777, '夜航', '某人', 2020)]);
  const env = makeEnv({ albums });
  const libs = env.libs;
  const lib = libs.createLibrary('夜行歌单', { author: '测试', intro: '一条简介', tags: ['夜晚', '循环'], activate: false });
  libs.addAlbumToLibraries('15196', [lib.id]);
  libs.addAlbumToLibraries({ id: 'ne777', neteaseId: '777' }, [lib.id]);
  libs.addAlbumToLibraries('20001', [lib.id]);

  const codeStr = await libs.shareCodeForLibrary(lib.id);
  assert.ok(codeStr.startsWith('ECHOSLIB1.'), 'prefix: ' + codeStr.slice(0, 12));
  assert.ok(/^ECHOSLIB1\.[PDBZ][A-Za-z0-9_-]+\.[0-9a-z]+$/.test(codeStr), 'shape: ' + codeStr.slice(0, 24) + '…');

  const decoded = await libs.decodeShare(codeStr);
  assert.strictEqual(decoded.name, '夜行歌单');
  assert.strictEqual(decoded.author, '测试');
  assert.strictEqual(decoded.intro, '一条简介');
  assert.deepEqual(decoded.tags, ['夜晚', '循环']);
  assert.deepEqual(decoded.albums.map((a) => a.neteaseId).sort(), ['15196', '20001', '777']);
  assert.strictEqual(decoded.albums.find((a) => a.neteaseId === '777').id, 'ne777');

  // whitespace / line wrapping is tolerated
  const wrapped = '  ' + codeStr.slice(0, 40) + '\n ' + codeStr.slice(40) + '  ';
  const decodedWrapped = await libs.decodeShare(wrapped);
  assert.strictEqual(decodedWrapped.albums.length, 3);

  // tampering the payload (not the checksum) breaks the checksum
  const bodyStart = 'ECHOSLIB1.'.length + 1;
  const tampered = codeStr.slice(0, bodyStart + 5) + (codeStr[bodyStart + 5] === 'A' ? 'B' : 'A') + codeStr.slice(bodyStart + 6);
  await assert.rejects(() => libs.decodeShare(tampered), /校验失败|格式有误|无法解码/);
  // truncation
  await assert.rejects(() => libs.decodeShare(codeStr.slice(0, codeStr.length - 4)), /校验失败|不完整|格式有误/);
  await assert.rejects(() => libs.decodeShare('hello world'), /分享码无效/);
  await assert.rejects(() => libs.decodeShare(''), /请先粘贴分享码/);
  await assert.rejects(() => libs.decodeShare('ECHOSLIB1.Xabc.zzz'), /版本不受支持/);
  await assert.rejects(() => libs.decodeShare('ECHOSLIB1.P!!!.zzz'), /格式有误|无法解码/);
});

test('importShareCode: catalog matches, seed restore and hydration', async () => {
  const albums = defaultAlbums().concat([custom('777', 777, '夜航', '某人', 2020)]);
  const env = makeEnv({ albums });
  const libs = env.libs;
  const lib = libs.createLibrary('歌单甲', { author: '甲', intro: '简介', tags: ['夜'], activate: false });
  libs.addAlbumToLibraries('15196', [lib.id]);
  libs.addAlbumToLibraries('20001', [lib.id]);
  libs.addAlbumToLibraries({ id: 'ne777', neteaseId: '777' }, [lib.id]);
  const codeStr = await libs.shareCodeForLibrary(lib.id);

  // target: only seed 15196 is on the shelf; 20001 is a removed seed and 777 is unknown
  const removedSeeds = new Set(['20001']);
  const env2 = makeEnv({
    albums: [seed('15196', "I'm OK", '周杰伦', 1999)],
    seeds: defaultAlbums(),
    removedSeeds,
  });
  const libs2 = env2.libs;
  assert.strictEqual(libs2.listLibraries().length, 1);
  let progress = [];
  const result = await libs2.importShareCode(codeStr, (p) => progress.push(p));
  assert.strictEqual(result.imported, 3);
  assert.strictEqual(result.total, 3);
  assert.deepEqual(result.failures, []);
  assert.strictEqual(result.library.name, '歌单甲');
  assert.strictEqual(libs2.activeId(), result.library.id, 'imported library becomes active');
  assert.strictEqual(libs2.listLibraries().length, 2);
  assert.deepEqual(result.library.albumIds.sort(), ['15196', '20001', 'ne777'].sort());
  assert.strictEqual(removedSeeds.has('20001'), false, 'importing revives a removed seed');
  assert.strictEqual(env2.apiCalls.length, 1, 'only the unknown album is hydrated');
  assert.ok(env2.apiCalls[0].endsWith('/api/netease/album/777'));
  assert.strictEqual(env2.customAlbums.length, 1);
  assert.strictEqual(env2.customAlbums[0].id, 'ne777');
  assert.ok(env2.customAlbums[0].tracks.length > 0);
  assert.ok(Array.isArray(progress) && progress.length >= 2 && progress[progress.length - 1].done === 1);
});

test('importShareCode: duplicate names are suffixed and all-failed albums raise', async () => {
  const env = makeEnv();
  const libs = env.libs;
  const lib = libs.createLibrary('我的唱片架 2', { activate: false });
  libs.addAlbumToLibraries('15196', [lib.id]);
  const codeStr = await libs.shareCodeForLibrary(lib.id);

  // target already has 我的唱片架 and 我的唱片架 2 -> imported name becomes 我的唱片架 2 2? (base unique suffix)
  const env2 = makeEnv({ albums: [seed('99999', '别的', '某人', 2000)] });
  const libs2 = env2.libs;
  libs2.createLibrary('我的唱片架 2', { activate: false });
  const result = await libs2.importShareCode(codeStr);
  assert.strictEqual(result.library.name, '我的唱片架 2 2');
  assert.strictEqual(result.imported, 1);
  // the imported album (15196) is unknown in env2 -> hydrated
  assert.ok(env2.apiCalls.some((u) => /\/album\/15196$/.test(u)));

  // every album fails to hydrate -> descriptive error, no library created
  const albums = [seed('88888', '未知', '某人', 2000)];
  const env3 = makeEnv({ albums });
  const libs3 = env3.libs;
  libs3.createLibrary('源', { activate: false });
  const src = libs3.listLibraries().find((l) => l.name === '源');
  libs3.addAlbumToLibraries('88888', [src.id]);
  const code3 = await libs3.shareCodeForLibrary(src.id);

  const env4 = makeEnv({ albums: [], seeds: [], apiGet: () => Promise.resolve({ album: null }) });
  const libs4 = env4.libs;
  await assert.rejects(() => libs4.importShareCode(code3), /没有可导入的唱片/);
  assert.strictEqual(libs4.listLibraries().length, 1, 'nothing created on failure');
  assert.strictEqual(libs4.activeId(), 'lib_default');
});

test('importShareCode: limit and empty payload guards', async () => {
  const env = makeEnv();
  const libs = env.libs;
  for (let i = 0; i < 23; i++) libs.createLibrary('L' + i, { activate: false });
  const lib = libs.listLibraries()[0];
  const codeStr = await libs.shareCodeForLibrary(lib.id);
  await assert.rejects(() => libs.importShareCode(codeStr), /最多只能保存 24 张唱片库/);

  // a decode-able but empty payload (encodeShare with no albums)
  const env2 = makeEnv();
  const emptyCode = await env2.libs.encodeShare({ name: '空库', author: '', intro: '', tags: [] }, []);
  const env3 = makeEnv();
  env3.libs.createLibrary('空库', { activate: false });
  await assert.rejects(() => env3.libs.importShareCode(emptyCode), /没有可识别的专辑/);
});

test('sortCurated / activeAlbumOrder mirror the active library order; unloaded store is a no-op', () => {
  const env = makeEnv();
  const libs = env.libs;
  // before any library op the store is not loaded: curated sorting is a safe pass-through
  assert.strictEqual(libs.isStoreLoaded(), false);
  assert.deepEqual(Array.from(libs.activeAlbumOrder()), []);
  assert.deepEqual(libs.sortCurated(env.albums).map((a) => a.id), ['15196', '20001']);

  libs.applyFilter(env.albums); // creates the default library from the core albums
  assert.strictEqual(libs.isStoreLoaded(), true);

  libs.createLibrary('顺序', { albumIds: ['20001', '15196'] });
  assert.deepEqual(Array.from(libs.activeAlbumOrder()), ['20001', '15196']);
  assert.deepEqual(libs.sortCurated(env.albums).map((a) => a.id), ['20001', '15196']);

  // albums outside the active library keep their relative order after members
  const other = { id: '99999', neteaseId: '99999', name: 'Other', artist: 'X', isSeed: false };
  assert.deepEqual(libs.sortCurated(env.albums.concat([other])).map((a) => a.id), ['20001', '15196', '99999']);

  libs.setActiveLibrary('lib_default');
  assert.deepEqual(Array.from(libs.activeAlbumOrder()), ['15196', '20001']);
  assert.deepEqual(libs.sortCurated(env.albums).map((a) => a.id), ['15196', '20001']);
});

/* --------------------------------------- libraries.js + core.js integration
 *
 * The second half loads the real libraries.js AND core.js into one vm context
 * (core.js with a minimal DOM stub) so curated sorting and per-library ECH
 * numbering are exercised through the real sortCatalog()/buildCatalog() path.
 * The boot sequence mirrors app.js: loadStoredState -> loadLibraryData ->
 * buildCatalog -> EchosLibraries.init({refresh}) -> buildCatalog.
 */

const CORE_FILE = path.join(__dirname, '..', 'core.js');
const coreCode = fs.readFileSync(CORE_FILE, 'utf8');

function rawSeed(id, name, artist, year) {
  return { id: String(id), neteaseId: String(id), name, artist, releaseYear: year, tracks: [] };
}

function coreSeeds() {
  return [
    rawSeed('101', 'Alpha', 'Artist A', 1999),
    rawSeed('102', 'Beta', 'Artist B', 2005),
    rawSeed('103', 'Gamma', 'Artist C', 2001),
  ];
}

function customState() {
  return {
    version: 2, sort: 'curated', layout: 'front', volume: 0.8, muted: false,
    removedSeeds: [],
    customAlbums: [{
      id: 'ne555', neteaseId: '555', isSeed: false, catalog: 'ECH-010', addedAt: 1700000000000,
      name: 'Delta', artist: 'Artist D', releaseYear: 2010, tracks: [],
    }],
  };
}

function makeCoreEnv(opts) {
  opts = opts || {};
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
    ECHOS_SEED: { albums: (opts.seedAlbums || []).map((a) => Object.assign({}, a)) },
    EchosPalette: null,
    announce() {}, showToast() {},
  };
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(code, ctx, { filename: 'libraries.js' });
  vm.runInContext(coreCode, ctx, { filename: 'core.js' });
  const libs = sandbox.EchosLibraries;
  const env = {
    win: sandbox, ctx, libs, storage, document: documentStub,
    async boot() {
      sandbox.loadStoredState();
      await sandbox.loadLibraryData();
      sandbox.buildCatalog();
      libs.init({ refresh() { sandbox.buildCatalog(); } });
      sandbox.buildCatalog();
      return env;
    },
    catalog() { return sandbox.Echos.catalog; },
    order() { return Array.from(libs.activeAlbumOrder()); },
    ids() { return Array.from(sandbox.Echos.catalog, (a) => a.id); },
    codes() { return Array.from(sandbox.Echos.catalog, (a) => a.catalog); },
    setSort(sort) { sandbox.Echos.state.sort = sort; sandbox.buildCatalog(); },
  };
  return env;
}

test('curated sort follows the library manager order; first boot keeps the built-in order', async () => {
  const env = makeCoreEnv({ seedAlbums: coreSeeds(), state: customState() });
  await env.boot();

  // fresh default library captured the built-in order (not an empty library)
  assert.deepStrictEqual(env.order(), ['101', '102', '103', 'ne555']);
  assert.deepStrictEqual(env.ids(), ['101', '102', '103', 'ne555']);
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002', 'ECH-003', 'ECH-004']);

  // a library whose managed order differs from every sort field -> curated follows it
  env.libs.createLibrary('管理顺序', { albumIds: ['ne555', '103', '101', '102'] });
  assert.deepStrictEqual(env.order(), ['ne555', '103', '101', '102']);
  assert.deepStrictEqual(env.ids(), ['ne555', '103', '101', '102']);
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002', 'ECH-003', 'ECH-004']);

  // switching back restores the default library's managed order
  env.libs.setActiveLibrary('lib_default');
  assert.deepStrictEqual(env.ids(), ['101', '102', '103', 'ne555']);
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002', 'ECH-003', 'ECH-004']);
});

test('reordering/adding/removing inside a library updates the numbered catalog codes', async () => {
  const env = makeCoreEnv({ seedAlbums: coreSeeds(), state: customState() });
  await env.boot();
  const libB = env.libs.createLibrary('重排', { albumIds: ['101', '102', '103', 'ne555'] });
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002', 'ECH-003', 'ECH-004']);

  // manager move: lib.albumIds is reordered, then notify -> host.refresh -> buildCatalog
  const store = env.libs.__test.store();
  const live = store.libraries.find((l) => l.id === libB.id);
  const moved = live.albumIds.splice(3, 1)[0];
  live.albumIds.splice(0, 0, moved);
  env.libs.updateLibrary(libB.id, {});
  assert.deepStrictEqual(env.ids(), ['ne555', '101', '102', '103']);
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002', 'ECH-003', 'ECH-004']);

  // app.js add/remove flows: mutate, then refreshLibraryAfterChange() -> buildCatalog
  env.libs.removeAlbumFromLibraries('102', [libB.id]);
  env.win.buildCatalog();
  assert.deepStrictEqual(env.ids(), ['ne555', '101', '103']);
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002', 'ECH-003']);
  env.libs.addAlbumToLibraries('102', [libB.id]); // appended at the end
  env.win.buildCatalog();
  assert.deepStrictEqual(env.ids(), ['ne555', '101', '103', '102']);
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002', 'ECH-003', 'ECH-004']);
});

test('ECH numbers are library-scoped: the same album gets a different code per library', async () => {
  const env = makeCoreEnv({ seedAlbums: coreSeeds(), state: customState() });
  await env.boot();
  const libB = env.libs.createLibrary('交换顺序', { albumIds: ['103', '101', '102'] });
  assert.deepStrictEqual(env.ids(), ['103', '101', '102']);
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002', 'ECH-003']); // Gamma is ECH-001 here

  env.libs.setActiveLibrary('lib_default');
  assert.deepStrictEqual(env.ids(), ['101', '102', '103', 'ne555']);
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002', 'ECH-003', 'ECH-004']); // Gamma is ECH-003 here

  // base records (and persisted custom codes that feed nextCatalogCode/share) stay untouched
  const base = env.win.Echos.allAlbums();
  assert.strictEqual(base.find((a) => a.id === '101').catalog, 'ECH-001');
  assert.strictEqual(base.find((a) => a.id === '103').catalog, 'ECH-003');
  assert.strictEqual(base.find((a) => a.id === 'ne555').catalog, 'ECH-010');
  assert.strictEqual(env.win.nextCatalogCode(), 'ECH-011');

  // switching back to the other library re-applies its own numbering
  env.libs.setActiveLibrary(libB.id);
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002', 'ECH-003']);
});

test('curated filters to the active library; other sorts keep their ordering and renumber display order', async () => {
  const env = makeCoreEnv({ seedAlbums: coreSeeds(), state: customState() });
  await env.boot();
  const libC = env.libs.createLibrary('精选', { albumIds: ['102', '101'] });
  assert.deepStrictEqual(env.ids(), ['102', '101']);
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002']);

  env.setSort('title'); // Alpha, Beta
  assert.deepStrictEqual(env.ids(), ['101', '102']);
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002']);

  env.setSort('year'); // Beta 2005, Alpha 1999
  assert.deepStrictEqual(env.ids(), ['102', '101']);
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002']);

  env.setSort('artist'); // Artist A, Artist B
  assert.deepStrictEqual(env.ids(), ['101', '102']);

  env.setSort('recent'); // seed addedAt 2 > 1
  assert.deepStrictEqual(env.ids(), ['102', '101']);

  env.setSort('curated'); // back to the managed order
  assert.deepStrictEqual(env.ids(), ['102', '101']);
  assert.strictEqual(env.libs.activeId(), libC.id);

  // full library: numbers follow the display order of whichever sort is active
  env.libs.createLibrary('全部', { albumIds: ['ne555', '103', '102', '101'] });
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002', 'ECH-003', 'ECH-004']);
  env.setSort('year'); // Delta 2010, Beta 2005, Gamma 2001, Alpha 1999
  assert.deepStrictEqual(env.ids(), ['ne555', '102', '103', '101']);
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002', 'ECH-003', 'ECH-004']);
  env.setSort('title'); // Alpha, Beta, Delta, Gamma
  assert.deepStrictEqual(env.ids(), ['101', '102', 'ne555', '103']);
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002', 'ECH-003', 'ECH-004']);
  env.setSort('curated');
  assert.deepStrictEqual(env.ids(), ['ne555', '103', '102', '101']);
  assert.deepStrictEqual(env.codes(), ['ECH-001', 'ECH-002', 'ECH-003', 'ECH-004']);
});

/* --------------------------------------------------------------------- run */

run();
