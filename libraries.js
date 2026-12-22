/* ==========================================================================
   Echos — libraries.js
   Local-first record libraries: storage, share/import codec, dock switcher,
   add-target picker and the full management modal.

   Depends on (when present): window.Echos / normalizeAlbum / nextCatalogCode /
   apiGet / coverUrl / proxiedCover / findSeedByNeteaseId / saveState /
   announce / showToast / customAlbums / removedSeeds / EchosPalette.
   Exposes: window.EchosLibraries
   ========================================================================== */
(function () {
  'use strict';

  var STORE_KEY = 'echos.libraries.v1';
  var CODE_PREFIX = 'ECHOSLIB1.';
  var MAX_LIBRARIES = 24;
  var MAX_ALBUMS = 500;
  /* A shared library can hold as many albums as a local one; the v2 binary
     codec keeps a full 500-album list short enough to paste. */
  var MAX_IMPORT_ALBUMS = MAX_ALBUMS;
  var DEFAULT_LIBRARY_NAME = '我的唱片架';
  var DEFAULT_LIBRARY_ID = 'lib_default';
  var XOR_KEY = 'echos-libraries-v1:local-first';
  var VERSION = 1;

  var win = typeof window !== 'undefined' ? window : globalThis;
  var doc = null;
  var appEl = null;

  /* ------------------------------------------------------------------ state */

  var store = { version: VERSION, activeId: '', libraries: [] };
  var loaded = false;
  var uiReady = false;
  var host = { refresh: null };

  var dockEl = null, pillEl = null, dockNameEl = null, dockCountEl = null;
  var dockPrevBtn = null, dockNextBtn = null, gearBtn = null;
  var bubbleEl = null, bubbleListEl = null;
  var managerEl = null, managerPanel = null, sideListEl = null, mainEl = null, shareEl = null;
  var pickerEl = null, pickerPanel = null;
  var grabPending = null; // pointer is down on a drag handle, waiting for the long-press timer

  var bubbleOpen = false;
  var bubbleCloseTimer = 0;
  var mgr = {
    open: false, mode: 'edit', libId: '', form: { name: '', author: '', intro: '', tags: '' },
    creatingName: '', albumQuery: '', dirty: false, error: '', notice: '',
    confirmDelete: false, importText: '', importBusy: false, importStatus: '',
    neteaseSource: 'playlist', neteaseInput: '', neteaseBusy: false, neteaseStatus: '', neteasePct: -1,
    share: { open: false, code: '', busy: false, copied: false, error: '' },
    searchSeq: 0, searchAc: null, searchTimer: 0, searchResults: [], searchState: 'idle', searchError: '',
    lastFocus: null, viewSig: '', drag: null, renderQueued: false
  };
  var picker = {
    open: false, resolve: null, ids: [], albumName: '', albumArtist: '',
    lastFocus: null, defaultId: '', error: ''
  };

  /* ------------------------------------------------------------------ utils */

  function escHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;';
    });
  }

  function now() { return Date.now(); }

  function uid() {
    return 'lib_' + now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function cleanId(value) {
    var s = String(value == null ? '' : value).trim();
    return /^[A-Za-z0-9_-]{1,48}$/.test(s) ? s : '';
  }

  function cleanName(value) {
    var s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    return s.slice(0, 40);
  }

  function cleanAuthor(value) {
    var s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    /* 60 (was 30) so a shared NetEase playlist can list every contributor
       (creator + sharedUsers, e.g. "A / B / C"). Purely additive: older
       libraries and share codes keep their shorter authors. */
    return s.slice(0, 60);
  }

  function cleanText(value, max) {
    var s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    return s.slice(0, max || 80);
  }

  function cleanIntro(value) {
    var s = String(value == null ? '' : value).replace(/\r\n?/g, '\n');
    s = s.split('\n').map(function (line) { return line.replace(/[ \t]+/g, ' ').trim(); }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return s.slice(0, 240);
  }

  function parseTags(value) {
    var arr = Array.isArray(value) ? value : String(value == null ? '' : value).split(/[,，、#;；\n]+/);
    var out = [], seen = {};
    arr.forEach(function (tag) {
      tag = cleanText(tag, 16).replace(/^#+/, '');
      if (!tag) return;
      var k = tag.toLowerCase();
      if (seen[k]) return;
      seen[k] = 1;
      if (out.length < 8) out.push(tag);
    });
    return out;
  }

  function num(value, fallback) {
    var n = Number(value);
    return isFinite(n) && n > 0 ? n : fallback;
  }

  function safeGet(key) {
    try { return win.localStorage.getItem(key); } catch (err) { return null; }
  }

  function safeSet(key, value) {
    try { win.localStorage.setItem(key, value); return true; } catch (err) { return false; }
  }

  /* ------------------------------------------------------------- core access */

  function coreAlbums() {
    try {
      if (win.Echos && typeof win.Echos.allAlbums === 'function') return win.Echos.allAlbums() || [];
    } catch (err) { /* ignore */ }
    try {
      if (typeof window !== 'undefined' && typeof window.allAlbums === 'function') return window.allAlbums() || [];
    } catch (err) { /* ignore */ }
    return [];
  }

  function coreAlbumById(id) {
    var key = String(id == null ? '' : id);
    if (!key) return null;
    var list = coreAlbums();
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === key) return list[i];
    }
    return null;
  }

  function seedByNeteaseId(nid) {
    try {
      if (typeof win.findSeedByNeteaseId === 'function') return win.findSeedByNeteaseId(String(nid));
    } catch (err) { /* ignore */ }
    return null;
  }

  function findAlbumInAll(item) {
    if (item == null) return null;
    var list = coreAlbums();
    if (!list.length) return null;
    var keys = [];
    if (typeof item === 'object') {
      if (item.id != null && item.id !== '') keys.push(String(item.id));
      if (item.neteaseId != null && item.neteaseId !== '') {
        keys.push(String(item.neteaseId));
        keys.push('ne' + String(item.neteaseId));
      }
    } else {
      keys.push(String(item));
    }
    for (var k = 0; k < keys.length; k++) {
      var key = keys[k];
      if (!key) continue;
      for (var i = 0; i < list.length; i++) {
        var a = list[i];
        if (a && (a.id === key || a.neteaseId === key)) return a;
      }
    }
    return null;
  }

  /**
   * Canonical membership key for an album-ish value:
   *  - catalog albums → their own id ('15196' seed, 'ne123' custom)
   *  - removed seeds → the seed id
   *  - not-yet-added NetEase results → 'ne' + neteaseId
   */
  function albumKeysFor(item) {
    if (item == null) return [];
    var found = findAlbumInAll(item);
    if (found) return [found.id];
    var keys = [];
    if (typeof item === 'object') {
      var rawId = item.id != null ? String(item.id) : '';
      var nid = item.neteaseId != null && item.neteaseId !== '' ? String(item.neteaseId) : '';
      if (!nid && /^ne\d+$/.test(rawId)) nid = rawId.slice(2);
      if (!nid && rawId) nid = rawId;
      var seed = nid ? seedByNeteaseId(nid) : null;
      if (seed) return [seed.id];
      if (/^(ne\d+|rec-)/.test(rawId)) keys.push(rawId);
      else if (rawId) {
        keys.push('ne' + rawId);
        // a raw numeric id could also be a seed id that vanished from the catalog
        if (seedByNeteaseId(rawId)) keys.push(rawId);
      }
      if (nid && keys.indexOf('ne' + nid) === -1) keys.push('ne' + nid);
      return keys;
    }
    var s = String(item).trim();
    if (!s) return [];
    if (/^ne\d+$/.test(s)) return [s];
    var seed2 = seedByNeteaseId(s);
    if (seed2) return [seed2.id];
    if (/^rec-/.test(s)) return [s];
    keys.push(s);
    if (/^\d+$/.test(s)) keys.push('ne' + s);
    return keys;
  }

  function albumKeyFor(item) {
    var keys = albumKeysFor(item);
    return keys[0] || '';
  }

  function seedAlbumObject(seed) {
    if (!seed) return null;
    var existing = coreAlbumById(seed.id);
    return existing || seed;
  }

  /* ------------------------------------------------------------- persistence */

  function readStore() {
    var raw = safeGet(STORE_KEY);
    if (!raw) return null;
    try {
      var obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object' || !Array.isArray(obj.libraries)) return null;
      return obj;
    } catch (err) { return null; }
  }

  function writeStore() {
    return safeSet(STORE_KEY, JSON.stringify({ version: VERSION, activeId: store.activeId, libraries: store.libraries }));
  }

  function sanitizeLibrary(raw, fallbackStamp) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var stamp = num(raw.createdAt, fallbackStamp || now());
    var lib = {
      id: cleanId(raw.id) || uid(),
      name: cleanName(raw.name) || '未命名唱片库',
      author: cleanAuthor(raw.author),
      intro: cleanIntro(raw.intro),
      tags: parseTags(raw.tags),
      albumIds: [],
      createdAt: stamp,
      updatedAt: num(raw.updatedAt, stamp)
    };
    var seen = {};
    (Array.isArray(raw.albumIds) ? raw.albumIds : []).forEach(function (key) {
      key = cleanId(key);
      if (!key || seen[key] || lib.albumIds.length >= MAX_ALBUMS) return;
      seen[key] = 1;
      lib.albumIds.push(key);
    });
    return lib;
  }

  function sortLibraries(list) {
    list.sort(function (a, b) {
      return (b.createdAt - a.createdAt) || (b.updatedAt - a.updatedAt) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    });
    return list;
  }

  function defaultAlbumIds() {
    var ids = [], seen = {};
    coreAlbums().forEach(function (a) {
      if (!a || a.id == null) return;
      var id = String(a.id);
      if (seen[id] || ids.length >= MAX_ALBUMS) return;
      seen[id] = 1;
      ids.push(id);
    });
    return ids;
  }

  function loadStore() {
    if (loaded) return;
    var raw = readStore();
    var libs = [];
    var seen = {};
    if (raw) {
      (raw.libraries || []).forEach(function (r) {
        if (!r || typeof r !== 'object') return;
        if (libs.length >= MAX_LIBRARIES) return;
        var lib = sanitizeLibrary(r);
        if (seen[lib.id]) lib.id = uid();
        seen[lib.id] = 1;
        libs.push(lib);
      });
    }
    if (!libs.length) {
      var defaults = defaultAlbumIds();
      libs = [sanitizeLibrary({ id: DEFAULT_LIBRARY_ID, name: DEFAULT_LIBRARY_NAME, albumIds: defaults, createdAt: 1, updatedAt: 1 }, 1)];
      seen = {};
      seen[libs[0].id] = 1;
    }
    sortLibraries(libs);
    var wanted = raw && raw.activeId != null ? String(raw.activeId) : '';
    store = {
      version: VERSION,
      activeId: libs.some(function (l) { return l.id === wanted; }) ? wanted : libs[0].id,
      libraries: libs
    };
    loaded = true;
    if (!raw) writeStore();
  }

  function ensureLoaded() {
    if (!loaded) loadStore();
    if (!store.libraries.length) {
      store.libraries = [sanitizeLibrary({ id: DEFAULT_LIBRARY_ID, name: DEFAULT_LIBRARY_NAME, createdAt: 1, updatedAt: 1 }, 1)];
      store.activeId = store.libraries[0].id;
    }
    if (!findLib(store.activeId)) store.activeId = store.libraries[0].id;
  }

  function findLib(id) {
    var key = String(id == null ? '' : id);
    for (var i = 0; i < store.libraries.length; i++) {
      if (store.libraries[i].id === key) return store.libraries[i];
    }
    return null;
  }

  function activeLibrary() {
    return findLib(store.activeId) || store.libraries[0] || null;
  }

  function activeId() {
    ensureLoaded();
    return store.activeId;
  }

  function libraryName(id) {
    ensureLoaded();
    var lib = findLib(id == null ? store.activeId : id);
    return lib ? lib.name : '';
  }

  function listLibraries() {
    ensureLoaded();
    var out = store.libraries.map(function (lib) {
      var resolved = resolveAlbums(lib);
      return {
        id: lib.id, name: lib.name, author: lib.author, intro: lib.intro, tags: lib.tags.slice(),
        createdAt: lib.createdAt, updatedAt: lib.updatedAt, count: lib.albumIds.length,
        active: lib.id === store.activeId, albums: resolved
      };
    });
    return out;
  }

  function listLibraryIds() {
    ensureLoaded();
    return store.libraries.map(function (lib) { return lib.id; });
  }

  function uniqueName(name, exceptId) {
    var base = cleanName(name) || '未命名唱片库';
    var taken = {};
    store.libraries.forEach(function (lib) { if (lib.id !== exceptId) taken[lib.name] = 1; });
    if (!taken[base]) return base;
    for (var n = 2; n < 100; n++) {
      var candidate = (base + ' ' + n).slice(0, 40);
      if (!taken[candidate]) return candidate;
    }
    return (base + ' ' + now().toString(36)).slice(0, 40);
  }

  function nextCreatedAt() {
    var max = 0;
    store.libraries.forEach(function (lib) { if (lib.createdAt > max) max = lib.createdAt; });
    return Math.max(now(), max + 1);
  }

  /* ---------------------------------------------------------------- selectors */

  function resolveAlbums(lib) {
    var out = [];
    if (!lib) return out;
    var list = coreAlbums();
    var map = Object.create(null);
    list.forEach(function (a) { if (a && a.id) map[a.id] = a; });
    lib.albumIds.forEach(function (key) {
      var found = map[key];
      if (found) { out.push(found); return; }
      // removed seed still referenced by a library: resolve through the seed store
      var seed = seedByNeteaseId(key);
      if (seed) out.push(seedAlbumObject(seed));
    });
    return out;
  }

  function resolvedRows(lib) {
    var rows = [];
    if (!lib) return rows;
    var list = coreAlbums();
    var map = Object.create(null);
    list.forEach(function (a) { if (a && a.id) map[a.id] = a; });
    lib.albumIds.forEach(function (key) {
      var album = map[key] || seedAlbumObject(seedByNeteaseId(key));
      rows.push({ key: key, album: album || null });
    });
    return rows;
  }

  function latestAlbum(lib) {
    var albums = resolveAlbums(lib);
    var best = null, bestAt = -1;
    albums.forEach(function (a) {
      var at = Number(a.addedAt || a.createdAt || 0) || 0;
      if (at >= bestAt) { bestAt = at; best = a; }
    });
    if (!best) {
      // fall back to the last key in the library when nothing is resolvable
      for (var i = lib.albumIds.length - 1; i >= 0 && !best; i--) {
        best = seedAlbumObject(seedByNeteaseId(lib.albumIds[i]));
      }
    }
    return best;
  }

  function libContains(lib, key) {
    return !!lib && !!key && lib.albumIds.indexOf(key) !== -1;
  }

  function librariesContaining(item) {
    ensureLoaded();
    var keys = albumKeysFor(item);
    if (!keys.length) return [];
    var out = [];
    store.libraries.forEach(function (lib) {
      for (var i = 0; i < keys.length; i++) {
        if (libContains(lib, keys[i])) { out.push(lib.id); return; }
      }
    });
    return out;
  }

  function isInLibrary(item, libId) {
    ensureLoaded();
    var keys = albumKeysFor(item);
    if (!keys.length) return false;
    var libs = libId == null ? store.libraries : [findLib(libId)];
    for (var l = 0; l < libs.length; l++) {
      var lib = libs[l];
      if (!lib) continue;
      for (var i = 0; i < keys.length; i++) {
        if (libContains(lib, keys[i])) return true;
      }
    }
    return false;
  }

  function isInAnyLibrary(item) {
    return librariesContaining(item).length > 0;
  }

  function isInActiveLibrary(item) {
    ensureLoaded();
    return isInLibrary(item, store.activeId);
  }

  function libraryIdsForAlbum(item) {
    return librariesContaining(item);
  }

  function applyFilter(all) {
    ensureLoaded();
    all = Array.isArray(all) ? all : [];
    var lib = activeLibrary();
    if (!lib) return all.slice();
    var set = Object.create(null);
    lib.albumIds.forEach(function (key) { set[key] = 1; });
    return all.filter(function (a) { return a && set[String(a.id)]; });
  }

  /* -------------------------------------------------------- curated ordering */

  /* Whether the store has been read (or created) yet. The host's first
     buildCatalog() runs before EchosLibraries.init(), so curated sorting must
     not call ensureLoaded() there: a default library created from the empty
     initial catalog would capture no albums. */
  function isStoreLoaded() {
    return loaded;
  }

  /* The active library's album order exactly as managed in the library panel. */
  function activeAlbumOrder() {
    if (!loaded) return [];
    var lib = activeLibrary();
    return lib ? lib.albumIds.slice() : [];
  }

  /* Curated sort: albums of the active library follow the order managed in the
     library panel (lib.albumIds); anything else keeps its incoming relative
     order after them. Matching uses the same canonical keys as membership so
     seed, custom and imported albums line up with the ids stored in the
     library (including removed seeds and 'ne'-prefixed NetEase ids). */
  function sortCurated(list) {
    var arr = Array.isArray(list) ? list.slice() : [];
    if (!loaded) return arr;
    var lib = activeLibrary();
    if (!lib || !lib.albumIds.length) return arr;
    var rank = Object.create(null);
    lib.albumIds.forEach(function (key, i) { if (rank[key] == null) rank[key] = i; });
    var rows = arr.map(function (album, index) {
      var best = -1;
      if (album) {
        albumKeysFor(album).forEach(function (key) {
          if (rank[key] != null && (best < 0 || rank[key] < best)) best = rank[key];
        });
      }
      return { album: album, index: index, rank: best };
    });
    rows.sort(function (x, y) {
      if (x.rank !== y.rank) {
        if (x.rank < 0) return 1;
        if (y.rank < 0) return -1;
        return x.rank - y.rank;
      }
      return x.index - y.index;
    });
    return rows.map(function (row) { return row.album; });
  }

  /* ----------------------------------------------------------------- mutators */

  function notify() {
    if (!uiReady && !host.refresh) return;
    if (typeof host.refresh === 'function') {
      try { host.refresh(); } catch (err) { /* host refresh must never break library ops */ }
    }
  }

  function addAlbumToLibraries(item, ids) {
    ensureLoaded();
    var keys = albumKeysFor(item);
    var added = [];
    var result = { key: keys[0] || '', keys: keys, added: added, addedCount: 0 };
    if (!keys.length) return result;
    var wanted = Array.isArray(ids) ? ids : [ids];
    var stamp = now();
    wanted.forEach(function (id) {
      var lib = findLib(id);
      if (!lib) return;
      var key = keys.filter(function (k) { return !libContains(lib, k); })[0];
      if (!key) return;
      if (lib.albumIds.length >= MAX_ALBUMS) return;
      lib.albumIds.push(key);
      lib.updatedAt = stamp;
      if (added.indexOf(lib.id) === -1) added.push(lib.id);
    });
    if (added.length) {
      /* Low-level mutator: the caller (app.js) refreshes the catalog/shelf itself
         right after this call — never fire host.refresh() from in the middle of
         its flow (e.g. removeInspectedAlbum updates removedSeeds afterwards). */
      writeStore();
      render();
    }
    result.added = added;
    result.addedCount = added.length;
    return result;
  }

  function removeAlbumFromLibraries(item, ids) {
    ensureLoaded();
    var keys = albumKeysFor(item);
    var removedFrom = [];
    if (!keys.length) return { key: '', removedFrom: removedFrom };
    var wanted = Array.isArray(ids) ? ids : (ids == null ? store.libraries.map(function (l) { return l.id; }) : [ids]);
    var stamp = now();
    wanted.forEach(function (id) {
      var lib = findLib(id);
      if (!lib) return;
      var changed = false;
      keys.forEach(function (key) {
        var idx;
        while ((idx = lib.albumIds.indexOf(key)) !== -1) { lib.albumIds.splice(idx, 1); changed = true; }
      });
      if (changed) {
        lib.updatedAt = stamp;
        if (removedFrom.indexOf(lib.id) === -1) removedFrom.push(lib.id);
      }
    });
    if (removedFrom.length) {
      /* Caller refreshes (see addAlbumToLibraries note). */
      writeStore();
      render();
    }
    return { key: keys[0], keys: keys, removedFrom: removedFrom };
  }

  function removeAlbumEverywhere(item) {
    return removeAlbumFromLibraries(item, null);
  }

  function ensureInActive(item) {
    ensureLoaded();
    var lib = activeLibrary();
    if (!lib) return false;
    var key = albumKeysFor(item).filter(function (k) { return !libContains(lib, k); })[0];
    if (!key || lib.albumIds.length >= MAX_ALBUMS) return false;
    lib.albumIds.push(key);
    lib.updatedAt = now();
    /* Called from app.js restoreSeeds(), which refreshes right afterwards. */
    writeStore();
    render();
    return true;
  }

  function createLibrary(name, opts) {
    ensureLoaded();
    opts = opts || {};
    if (store.libraries.length >= MAX_LIBRARIES) throw new Error('最多只能保存 ' + MAX_LIBRARIES + ' 张唱片库，请先删除一张。');
    var baseName = cleanName(name);
    if (!baseName) throw new Error('请先给唱片库起个名字。');
    var id;
    do { id = uid(); } while (findLib(id));
    var stamp = nextCreatedAt();
    var lib = sanitizeLibrary({
      id: id,
      name: uniqueName(baseName, null),
      author: opts.author, intro: opts.intro, tags: opts.tags,
      albumIds: opts.albumIds || [],
      createdAt: stamp, updatedAt: stamp
    }, stamp);
    lib.createdAt = stamp;
    lib.updatedAt = stamp;
    store.libraries.unshift(lib);
    if (opts.activate !== false) store.activeId = lib.id;
    writeStore();
    render();
    notify();
    return lib;
  }

  function updateLibrary(id, patch) {
    ensureLoaded();
    var lib = findLib(id);
    if (!lib) throw new Error('唱片库不存在。');
    patch = patch || {};
    // a patch may update only author/intro/tags; the name falls back to the current one
    var name = cleanName('name' in patch ? patch.name : lib.name);
    if (!name) throw new Error('请先给唱片库起个名字。');
    lib.name = uniqueName(name, lib.id);
    if ('author' in patch) lib.author = cleanAuthor(patch.author);
    if ('intro' in patch) lib.intro = cleanIntro(patch.intro);
    if ('tags' in patch) lib.tags = parseTags(patch.tags);
    lib.updatedAt = now();
    writeStore();
    render();
    notify();
    return lib;
  }

  function deleteLibrary(id) {
    ensureLoaded();
    var lib = findLib(id);
    if (!lib) return false;
    if (store.libraries.length <= 1) throw new Error('至少保留一张唱片库。');
    var idx = store.libraries.indexOf(lib);
    store.libraries.splice(idx, 1);
    if (store.activeId === lib.id) {
      var next = store.libraries[Math.min(idx, store.libraries.length - 1)];
      store.activeId = next.id;
      writeStore();
      render();
      notify();
      return { nextActiveId: next.id };
    }
    writeStore();
    render();
    notify();
    return { nextActiveId: null };
  }

  function setActiveLibrary(id) {
    ensureLoaded();
    var lib = findLib(id);
    if (!lib || lib.id === store.activeId) return false;
    store.activeId = lib.id;
    writeStore();
    render();
    notify();
    var label = '已切换到唱片库《' + lib.name + '》';
    try { if (typeof win.announce === 'function') win.announce(label); } catch (err) { /* ignore */ }
    return true;
  }

  function cycle(dir) {
    ensureLoaded();
    var libs = store.libraries;
    if (libs.length < 2) {
      try { if (typeof win.showToast === 'function') win.showToast('只有一张唱片库', { icon: 'info' }); } catch (err) { /* ignore */ }
      return false;
    }
    var idx = -1;
    for (var i = 0; i < libs.length; i++) if (libs[i].id === store.activeId) { idx = i; break; }
    var next = (idx + (dir < 0 ? -1 : 1) + libs.length) % libs.length;
    return setActiveLibrary(libs[next].id);
  }

  function refresh() {
    if (!uiReady) return;
    render();
    syncDockVisibility();
  }

  function render() {
    if (!uiReady) return;
    renderDock();
    if (bubbleOpen) renderBubble();
    if (mgr.open) renderManager();
  }

  /* --------------------------------------------------------------- share codec */

  function utf8Encode(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(str));
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        var c2 = str.charCodeAt(++i);
        var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return new Uint8Array(out);
  }

  function utf8Decode(bytes) {
    if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
    var out = '', i = 0;
    while (i < bytes.length) {
      var b = bytes[i++];
      if (b < 0x80) out += String.fromCharCode(b);
      else if (b < 0xe0) out += String.fromCharCode(((b & 31) << 6) | (bytes[i++] & 63));
      else if (b < 0xf0) out += String.fromCharCode(((b & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63));
      else {
        var cp = ((b & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
        cp -= 0x10000;
        out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 1023));
      }
    }
    return out;
  }

  function b64FromBytes(bytes) {
    var bin = '', chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunk, bytes.length)));
    }
    var b64;
    if (typeof btoa === 'function') b64 = btoa(bin);
    else if (typeof Buffer !== 'undefined') b64 = Buffer.from(bytes).toString('base64');
    else throw new Error('当前环境不支持 Base64。');
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function bytesFromB64(str) {
    var s = String(str == null ? '' : str).replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var bin;
    if (typeof atob === 'function') bin = atob(s);
    else if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(s, 'base64'));
    else throw new Error('当前环境不支持 Base64。');
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function xorBytes(bytes) {
    var key = utf8Encode(XOR_KEY);
    var out = new Uint8Array(bytes.length);
    for (var i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ key[i % key.length];
    return out;
  }

  function checksum(bytes) {
    var h = 0x811c9dc5;
    for (var i = 0; i < bytes.length; i++) {
      h ^= bytes[i];
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
  }

  async function deflateBytes(bytes) {
    try {
      if (typeof CompressionStream !== 'function' || typeof Blob !== 'function' || typeof Response !== 'function') return null;
      var stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      var buf = await new Response(stream).arrayBuffer();
      return new Uint8Array(buf);
    } catch (err) { return null; }
  }

  async function inflateBytes(bytes) {
    if (typeof DecompressionStream !== 'function' || typeof Blob !== 'function' || typeof Response !== 'function') {
      throw new Error('当前浏览器不支持解压分享码，请换用较新的浏览器再试。');
    }
    var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    var buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }

  /* Library metadata shared by the legacy JSON (P/D) and compact binary (B/Z)
     payloads. */
  function shareMeta(lib) {
    return {
      n: cleanName(lib && lib.name),
      a: cleanAuthor(lib && lib.author),
      i: cleanIntro(lib && lib.intro),
      t: parseTags(lib && lib.tags)
    };
  }

  /* Canonical album list for sharing: numeric NetEase ids only (a numeric local
     id is used when neteaseId is absent), in library order. Names and artists
     are kept for the legacy JSON payload only: the binary payload drops them
     because import hydrates them from the album detail API and falls back to
     the NetEase id for any entry that cannot be fetched. */
  function shareAlbums(albums) {
    var out = [];
    (Array.isArray(albums) ? albums : []).forEach(function (a) {
      if (!a || out.length >= MAX_ALBUMS) return;
      var raw = a.neteaseId != null && a.neteaseId !== '' ? a.neteaseId : a.id;
      var nid = cleanId(raw);
      if (!nid || !/^\d+$/.test(nid)) return;
      var aid = cleanId(a.id);
      if (aid === nid) aid = ''; // v1 omitted d when it matched the NetEase id
      var y = Number(a.releaseYear || a.year || 0);
      out.push({
        neteaseId: nid, id: aid,
        name: cleanText(a.name, 80), artist: cleanText(a.artist, 60),
        year: y > 0 ? Math.round(y) : 0
      });
    });
    return out;
  }

  /* Legacy v1 JSON payload shape (still decoded by P/D and exposed for tests). */
  function sharePayload(lib, albums) {
    var meta = shareMeta(lib);
    var payload = { v: 1, n: meta.n, a: meta.a, i: meta.i, t: meta.t, b: [] };
    shareAlbums(albums).forEach(function (a) {
      var entry = { i: a.neteaseId, n: a.name, r: a.artist };
      if (a.id && a.id !== a.neteaseId) entry.d = a.id;
      if (a.year > 0) entry.y = a.year;
      payload.b.push(entry);
    });
    return payload;
  }

  /* ---- Compact binary payload (mode B plain, Z deflated) --------------------
     Layout, all integers unsigned LEB128 varints and all strings UTF-8 with a
     varint byte length:
       byte   version = 2
       str    library name, author, intro
       varint tag count, then one str per tag
       varint album count, then per album:
         byte flags: bits 0-1 local-id mode (0 none, 1 = 'ne' + NetEase id,
                     2 = explicit str follows), bit 2 = NetEase id stored as a
                     str (leading zero / too large for a JS number), bit 3 = year
         varint NetEase id, or str when bit 2 is set
         str    local id when mode 2
         year   (bit 3) one byte = year - 1900 for 1900..2154, else 0xFF + varint
     Per-album names/artists are intentionally absent (see shareAlbums); the
     local id is only stored when it is not already implied by the NetEase id. */
  var SHARE_BIN_VERSION = 2;

  function binPushVarint(out, value) {
    var n = Math.floor(Number(value) || 0);
    while (n >= 0x80) { out.push((n % 128) | 0x80); n = Math.floor(n / 128); }
    out.push(n);
  }

  function binPushString(out, value) {
    var bytes = utf8Encode(value == null ? '' : String(value));
    binPushVarint(out, bytes.length);
    for (var i = 0; i < bytes.length; i++) out.push(bytes[i]);
  }

  function binPushYear(out, year) {
    if (year >= 1900 && year <= 2154) out.push(year - 1900);
    else { out.push(0xff); binPushVarint(out, year); }
  }

  function binPushAlbum(out, a) {
    var nid = a.neteaseId;
    var big = nid.charAt(0) === '0' || Number(nid) > 9007199254740991;
    var idMode = 0;
    if (a.id) idMode = a.id === 'ne' + nid ? 1 : (a.id !== nid ? 2 : 0);
    out.push(idMode | (big ? 4 : 0) | (a.year > 0 ? 8 : 0));
    if (big) binPushString(out, nid); else binPushVarint(out, Number(nid));
    if (idMode === 2) binPushString(out, a.id);
    if (a.year > 0) binPushYear(out, a.year);
  }

  function encodeShareBinary(lib, albums) {
    var meta = shareMeta(lib);
    var list = shareAlbums(albums);
    var out = [SHARE_BIN_VERSION];
    binPushString(out, meta.n);
    binPushString(out, meta.a);
    binPushString(out, meta.i);
    binPushVarint(out, meta.t.length);
    meta.t.forEach(function (tag) { binPushString(out, tag); });
    binPushVarint(out, list.length);
    list.forEach(function (a) { binPushAlbum(out, a); });
    return new Uint8Array(out);
  }

  function binReadByte(r) {
    if (r.offset >= r.bytes.length) throw new Error('truncated');
    return r.bytes[r.offset++];
  }

  function binReadVarint(r) {
    var value = 0, mul = 1, count = 0, b;
    do {
      b = binReadByte(r);
      value += (b & 0x7f) * mul;
      mul *= 128;
      if (++count > 8) throw new Error('malformed');
    } while (b & 0x80);
    return value;
  }

  function binReadString(r) {
    var len = binReadVarint(r);
    if (len > r.bytes.length - r.offset) throw new Error('truncated');
    var str = utf8Decode(r.bytes.subarray(r.offset, r.offset + len));
    r.offset += len;
    return str;
  }

  function binReadYear(r) {
    var b = binReadByte(r);
    return b === 0xff ? binReadVarint(r) : b + 1900;
  }

  /* Rebuild the v1 JSON payload shape so decodeShare can run it through the
     same decodeShareObject validation/cleaning as legacy codes. */
  function decodeShareBinary(bytes) {
    var r = { bytes: bytes, offset: 0 };
    if (binReadByte(r) !== SHARE_BIN_VERSION) throw new Error('分享码版本不受支持，请确认分享码来自新版 Echos。');
    var obj = {
      v: 1, n: binReadString(r), a: binReadString(r), i: binReadString(r), t: [], b: []
    };
    var tagCount = binReadVarint(r);
    if (tagCount > 64) throw new Error('malformed');
    for (var t = 0; t < tagCount; t++) obj.t.push(binReadString(r));
    var count = binReadVarint(r);
    if (count > MAX_ALBUMS) count = MAX_ALBUMS; // never decode more than a library can hold
    for (var k = 0; k < count; k++) {
      var flags = binReadByte(r);
      if (flags & ~0x0f) throw new Error('malformed');
      var idMode = flags & 3;
      if (idMode === 3) throw new Error('malformed');
      var nid = (flags & 4) ? binReadString(r) : String(binReadVarint(r));
      var entry = { i: nid };
      if (idMode === 1) entry.d = 'ne' + nid;
      else if (idMode === 2) entry.d = binReadString(r);
      if (flags & 8) entry.y = binReadYear(r);
      obj.b.push(entry);
    }
    return obj;
  }

  async function encodeShare(lib, albums) {
    var raw = encodeShareBinary(lib, albums);
    var packed = await deflateBytes(raw);
    var mode = 'B', data = raw;
    if (packed && packed.length + 8 < raw.length) { mode = 'Z'; data = packed; }
    var ob = xorBytes(data);
    return CODE_PREFIX + mode + b64FromBytes(ob) + '.' + checksum(ob);
  }

  function decodeShareObject(obj) {
    if (!obj || typeof obj !== 'object' || obj.v !== 1 || !Array.isArray(obj.b)) throw new Error('分享码版本不受支持，请确认分享码来自新版 Echos。');
    var albums = [];
    obj.b.forEach(function (entry) {
      if (!entry || typeof entry !== 'object' || albums.length >= MAX_IMPORT_ALBUMS) return;
      var nid = cleanId(entry.i);
      if (!nid || !/^\d+$/.test(nid)) return;
      albums.push({
        neteaseId: nid,
        id: cleanId(entry.d),
        name: cleanText(entry.n, 80),
        artist: cleanText(entry.r, 60),
        year: Number(entry.y) || 0
      });
    });
    return {
      name: cleanName(obj.n) || '导入的唱片库',
      author: cleanAuthor(obj.a),
      intro: cleanIntro(obj.i),
      tags: parseTags(obj.t),
      albums: albums
    };
  }

  async function decodeShare(text) {
    var code = String(text == null ? '' : text).replace(/\s+/g, '');
    if (!code) throw new Error('请先粘贴分享码。');
    if (code.indexOf(CODE_PREFIX) !== 0) throw new Error('分享码无效：应以 ' + CODE_PREFIX + ' 开头。');
    var rest = code.slice(CODE_PREFIX.length);
    var dot = rest.lastIndexOf('.');
    if (dot <= 1) throw new Error('分享码不完整，请重新复制整段分享码。');
    var body = rest.slice(0, dot), sum = rest.slice(dot + 1).toLowerCase();
    var mode = body.charAt(0);
    /* P/D = legacy JSON payload (plain / deflated), B/Z = compact binary
       payload (plain / deflated). Unknown modes are rejected up front. */
    if (mode !== 'P' && mode !== 'D' && mode !== 'B' && mode !== 'Z') throw new Error('分享码版本不受支持，请确认分享码来自新版 Echos。');
    var ob;
    try { ob = bytesFromB64(body.slice(1)); } catch (err) { throw new Error('分享码格式有误，无法解码，请确认复制完整。'); }
    if (!ob.length) throw new Error('分享码内容为空。');
    if (checksum(ob) !== sum) throw new Error('分享码校验失败，可能没有复制完整。');
    var data = xorBytes(ob);
    var rawBytes = data;
    if (mode === 'D' || mode === 'Z') {
      try { rawBytes = await inflateBytes(data); } catch (err) {
        if (err && /不支持解压/.test(err.message)) throw err;
        throw new Error('分享码解压失败，请重新复制完整分享码。');
      }
    }
    var obj;
    if (mode === 'B' || mode === 'Z') {
      try { obj = decodeShareBinary(rawBytes); } catch (err) {
        if (err && /版本不受支持/.test(err.message)) throw err;
        throw new Error('分享码内容无法识别，可能来自不兼容的版本。');
      }
    } else {
      try { obj = JSON.parse(utf8Decode(rawBytes)); } catch (err) { throw new Error('分享码内容无法识别，可能来自不兼容的版本。'); }
    }
    return decodeShareObject(obj);
  }

  function runPool(items, limit, worker) {
    var index = 0;
    var runners = [];
    var count = Math.min(Math.max(1, limit), items.length);
    function run() {
      return (async function () {
        while (index < items.length) {
          var current = items[index++];
          await worker(current);
        }
      })();
    }
    for (var i = 0; i < count; i++) runners.push(run());
    return Promise.all(runners);
  }

  async function hydrateAlbum(entry, key) {
    var api = win.apiGet;
    if (typeof api !== 'function') throw new Error('无法获取专辑详情。');
    var data = await api('/api/netease/album/' + encodeURIComponent(entry.neteaseId), { timeout: 15000 });
    var detail = data && data.album ? data.album : null;
    if (!detail) return false;
    var merged = Object.assign({}, { name: entry.name || '', artist: entry.artist || '', releaseYear: entry.year || null }, detail);
    if (!merged.name) merged.name = entry.name || 'Untitled';
    if (!Array.isArray(merged.tracks) || !merged.tracks.length) return false;
    var normalize = win.normalizeAlbum;
    if (typeof normalize !== 'function') throw new Error('唱片数据不可用。');
    var cover = merged.cover || '';
    var palette = null;
    if (cover && win.EchosPalette && typeof win.EchosPalette.extractFromUrl === 'function' && typeof win.proxiedCover === 'function') {
      try { palette = await win.EchosPalette.extractFromUrl(win.proxiedCover(cover, 600), 1600); } catch (err) { palette = null; }
    }
    if (palette) merged.palette = palette;
    var nextCode = win.nextCatalogCode;
    var album = normalize(merged, {
      isSeed: false,
      id: key || ('ne' + entry.neteaseId),
      neteaseId: String(entry.neteaseId),
      catalog: typeof nextCode === 'function' ? nextCode() : '',
      addedAt: now()
    });
    if (!album || !Array.isArray(album.tracks) || !album.tracks.length) return false;
    try {
      if (typeof customAlbums !== 'undefined' && Array.isArray(customAlbums)) {
        var exists = customAlbums.some(function (a) { return a && a.id === album.id; });
        if (!exists) customAlbums.push(album);
      }
    } catch (err) { /* customAlbums unavailable */ }
    return true;
  }

  function findCatalogForEntry(entry) {
    var list = coreAlbums();
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      if (!a) continue;
      if (a.neteaseId === entry.neteaseId || a.id === entry.neteaseId || a.id === ('ne' + entry.neteaseId)) return a;
      if (entry.id && a.id === entry.id) return a;
    }
    return null;
  }

  async function resolveImportedAlbums(decoded, onProgress) {
    var keys = [], seen = {}, pending = [];
    decoded.albums.forEach(function (entry) {
      var found = findCatalogForEntry(entry);
      var seed = null;
      if (!found) {
        seed = seedByNeteaseId(entry.neteaseId);
        if (seed) {
          // a seed removed on this device: importing the library brings it back
          try {
            if (typeof removedSeeds !== 'undefined' && removedSeeds && typeof removedSeeds.delete === 'function') removedSeeds.delete(seed.id);
          } catch (err) { /* ignore */ }
        }
      }
      var key = found ? found.id : (seed ? seed.id : ('ne' + entry.neteaseId));
      if (seen[key]) return;
      seen[key] = 1;
      keys.push(key);
      if (!found && !seed) pending.push({ entry: entry, key: key });
    });
    var failedKeys = {}, failures = [], done = 0;
    if (pending.length && typeof onProgress === 'function') {
      try { onProgress({ done: 0, total: pending.length, name: '' }); } catch (err) { /* ignore */ }
    }
    await runPool(pending, 3, async function (item) {
      var label = item.entry.name || item.entry.neteaseId;
      try {
        var ok = await hydrateAlbum(item.entry, item.key);
        if (!ok) { failedKeys[item.key] = 1; failures.push({ name: label, neteaseId: item.entry.neteaseId }); }
      } catch (err) {
        failedKeys[item.key] = 1;
        failures.push({ name: label, neteaseId: item.entry.neteaseId });
      }
      done++;
      if (typeof onProgress === 'function') {
        try { onProgress({ done: done, total: pending.length, name: label }); } catch (err) { /* ignore */ }
      }
    });
    return {
      albumIds: keys.filter(function (k) { return !failedKeys[k]; }),
      failures: failures,
      skipped: keys.length
    };
  }

  async function importShareCode(rawText, onProgress) {
    ensureLoaded();
    if (store.libraries.length >= MAX_LIBRARIES) throw new Error('最多只能保存 ' + MAX_LIBRARIES + ' 张唱片库，请先删除一张再导入。');
    var decoded = await decodeShare(rawText);
    var result = await resolveImportedAlbums(decoded, onProgress);
    if (!result.albumIds.length) {
      if (!decoded.albums.length) throw new Error('分享码里没有可识别的专辑。');
      var names = result.failures.slice(0, 3).map(function (f) { return f.name || f.neteaseId; }).join('、');
      throw new Error('没有可导入的唱片' + (names ? '：《' + names + '》' + (result.failures.length > 3 ? ' 等 ' + result.failures.length + ' 张' : '') + '暂时无法获取。' : '。'));
    }
    var stamp = nextCreatedAt();
    var name = uniqueName(decoded.name);
    var lib = sanitizeLibrary({
      name: name, author: decoded.author, intro: decoded.intro, tags: decoded.tags,
      albumIds: result.albumIds, createdAt: stamp, updatedAt: stamp
    }, stamp);
    while (findLib(lib.id)) lib.id = uid();
    lib.createdAt = stamp;
    lib.updatedAt = stamp;
    store.libraries.unshift(lib);
    store.activeId = lib.id;
    writeStore();
    render();
    notify();
    return {
      library: lib, imported: result.albumIds.length, total: decoded.albums.length,
      failures: result.failures, nameApplied: name
    };
  }

  /* --------------------------------------------------------------------------
     NetEase playlist / collection → library (pure helpers)
     -------------------------------------------------------------------------- */

  /* Accept a full music.163.com link or a bare numeric ID. kind is 'playlist'
     or 'user'. Returns the digits as a string, or '' when nothing plausible
     was found. Links may carry the id in the hash route (#/playlist?id=…) or
     in the query string (/playlist?id=…, y.music.163.com/m/playlist?id=…). */
  function parseNeteaseId(raw, kind) {
    var text = String(raw == null ? '' : raw).trim();
    if (!text) return '';
    if (/^\d{1,15}$/.test(text)) return text;
    var url = text;
    if (!/^https?:\/\//i.test(url)) {
      if (!/^(?:[a-z0-9-]+\.)*music\.163\.com(?:[/?#]|$)/i.test(url)) return '';
      url = 'https://' + url;
    }
    var hostMatch = /^https?:\/\/([^/?#]+)/i.exec(url);
    var host = hostMatch ? hostMatch[1].toLowerCase() : '';
    if (!/(^|\.)music\.163\.com$/.test(host)) return '';
    var hashAt = url.indexOf('#');
    var scopes = hashAt >= 0 ? [url.slice(hashAt + 1), url.slice(0, hashAt)] : [url];
    var pathOk = kind === 'user' ? /\/user(?:\/home)?(?:[/?#]|$)/i : /\/playlist(?:[/?#]|$)/i;
    var idRe = /[?&]id=(\d{1,15})(?:&|#|$)/;
    for (var i = 0; i < scopes.length; i++) {
      var scope = scopes[i];
      if (!pathOk.test(scope)) continue;
      var m = idRe.exec(scope);
      if (m) return m[1];
    }
    return '';
  }

  function neteaseDelay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function neteaseErrorMessage(err, source) {
    if (!err) return '生成失败，请稍后再试。';
    var msg = String(err.message || '');
    if (err.status === 400) return msg || '链接或 ID 格式不正确，请检查后再试。';
    if (err.status === 401) return msg || '读取网易云收藏需要登录，请先在 Echos 中扫码登录网易云音乐后再试。';
    if (err.status === 403) return msg || '只能读取当前登录账号自己的网易云收藏。';
    if (err.status === 404) return msg || (source === 'user' ? '没有找到当前网易云账号的收藏，请确认登录状态后再试。' : '没有找到这个网易云歌单，请检查链接或 ID。');
    if (err.status === 429) return msg || '网易云音乐请求太频繁了，请稍等片刻再试。';
    if (err.cancelled) return '已取消。';
    if (err.timeout || /abort|timeout|timed out|超时/i.test(msg)) return '请求超时，请检查网络后重试。';
    if (err.network) return '网络错误：无法连接到本地 Echos 服务，请确认服务正在运行后重试。';
    return '生成失败：' + (msg ? msg + '。' : '网易云音乐暂时不可用，请稍后重试。');
  }

  /* One batch call: /api/netease/albums?ids=a,b,c → { albums: {id: normalizedDetail}, failed: [] } */
  async function fetchNeteaseAlbumBatch(ids) {
    var api = win.apiGet;
    if (typeof api !== 'function') throw new Error('无法获取专辑详情。');
    var data = await api('/api/netease/albums?ids=' + encodeURIComponent(ids.join(',')), { timeout: 45000 });
    return data && data.albums ? data.albums : {};
  }

  /* Hydrate missing albums in batches of 12 (server caps at 12 ids per call).
     A failed batch is retried once; 4xx answers are not retried. onProgress is
     called after every batch with { done, total }. */
  async function fetchNeteaseAlbumDetails(ids, onProgress) {
    var list = Array.isArray(ids) ? ids.slice() : [];
    var albums = {}, failed = [], done = 0;
    var BATCH = 12;
    for (var i = 0; i < list.length; i += BATCH) {
      var chunk = list.slice(i, i + BATCH);
      var got = null, lastErr = null;
      for (var attempt = 0; attempt < 2; attempt++) {
        try {
          got = await fetchNeteaseAlbumBatch(chunk);
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (err && (err.status === 400 || err.status === 401 || err.status === 403)) break;
          if (attempt === 0) await neteaseDelay(600);
        }
      }
      if (!got) {
        /* 4xx answers are actionable (bad ids, logged out, forbidden) — surface them
           instead of silently skipping every album in the batch. */
        if (lastErr && (lastErr.status === 400 || lastErr.status === 401 || lastErr.status === 403)) throw lastErr;
        for (var c = 0; c < chunk.length; c++) failed.push({ id: chunk[c], error: 'batch_failed' });
      } else {
        for (var k = 0; k < chunk.length; k++) {
          var id = String(chunk[k]);
          var detail = got[id];
          if (detail && Array.isArray(detail.tracks) && detail.tracks.length) albums[id] = detail;
          else failed.push({ id: id, error: 'not_found' });
        }
      }
      done += chunk.length;
      if (typeof onProgress === 'function') {
        try { onProgress({ done: done, total: list.length }); } catch (err2) { /* ignore */ }
      }
    }
    return { albums: albums, failed: failed };
  }

  async function shareCodeForLibrary(libId) {
    ensureLoaded();
    var lib = findLib(libId == null ? store.activeId : libId);
    if (!lib) throw new Error('唱片库不存在。');
    return encodeShare(lib, resolveAlbums(lib));
  }

  /* --------------------------------------------------------------- UI: helpers */

  function svg(paths, viewBox) {
    return '<svg class="lib-svg" viewBox="' + (viewBox || '0 0 24 24') + '" aria-hidden="true" focusable="false">' + paths + '</svg>';
  }

  var ICON = {
    prev: svg('<path d="M14.5 5 7.5 12l7 7"/>'),
    next: svg('<path d="M9.5 5l7 7-7 7"/>'),
    gear: svg('<path d="M12.2 2h-.4a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>'),
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    close: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
    up: svg('<path d="m6 14 6-6 6 6"/>'),
    down: svg('<path d="m6 10 6 6 6-6"/>'),
    minus: svg('<path d="M5 12h14"/>'),
    grip: svg('<path d="M8 6h8M8 12h8M8 18h8"/>'),
    arrow: svg('<path d="M5 12h14M13 6l6 6-6 6"/>'),
    importIco: svg('<path d="M12 3v12M7 10l5 5 5-5M4 20h16"/>'),
    folder: svg('<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.2h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5h5"/>'),
    share: svg('<path d="M12 15V3M8 7l4-4 4 4M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>'),
    netease: svg('<path d="M9 18V5l10-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/>'),
    check: svg('<path d="m4.5 12.5 5 5 10-11"/>')
  };

  function coverHtml(album, size, alt) {
    var name = album ? (album.name || '') : '';
    var url = '';
    if (album) {
      try {
        if (typeof win.coverUrl === 'function') url = win.coverUrl(album, size || 200) || '';
        else if (album.cover) url = String(album.cover);
      } catch (err) { url = album.cover ? String(album.cover) : ''; }
    }
    if (url) {
      return '<span class="lib-cover"><img src="' + escHtml(url) + '" alt="' + escHtml(alt || name) + '" loading="lazy" decoding="async"></span>';
    }
    var ch = (name || '?').trim().charAt(0) || '?';
    return '<span class="lib-cover lib-cover--empty" aria-hidden="true">' + escHtml(ch) + '</span>';
  }

  function libCountText(lib) {
    return lib.albumIds.length + ' 张';
  }

  /* ---------------------------------------------------------------- UI: dock */

  function buildDockMarkup() {
    return '' +
      '<div class="lib-dock" id="libDock" data-lib-dock hidden>' +
        '<span class="lib-dock-halo" aria-hidden="true"></span>' +
        '<div class="lib-dock-pill" data-lib-pill role="group" aria-label="唱片库切换">' +
          '<button type="button" class="lib-dock-arrow lib-dock-prev" data-lib-action="prev" aria-label="上一张唱片库" title="上一张唱片库">' + ICON.prev + '</button>' +
          '<div class="lib-dock-current">' +
            '<span class="lib-dock-kicker" data-lib-count></span>' +
            '<span class="lib-dock-name" data-lib-name></span>' +
          '</div>' +
          '<button type="button" class="lib-dock-arrow lib-dock-next" data-lib-action="next" aria-label="下一张唱片库" title="下一张唱片库">' + ICON.next + '</button>' +
          '<span class="lib-dock-sep" aria-hidden="true"></span>' +
          '<button type="button" class="lib-dock-gear" data-lib-action="gear" aria-label="管理唱片库" title="管理唱片库" aria-haspopup="dialog" aria-expanded="false">' + ICON.gear + '</button>' +
        '</div>' +
        '<div class="lib-bubble" data-lib-bubble role="dialog" aria-label="切换唱片库" hidden>' +
          '<div class="lib-bubble-card">' +
            '<p class="lib-bubble-head">切换唱片库</p>' +
            '<div class="lib-bubble-list" data-lib-bubble-list></div>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  function renderDock() {
    if (!dockEl) return;
    ensureLoaded();
    var libs = store.libraries;
    var lib = activeLibrary();
    var idx = lib ? libs.indexOf(lib) : -1;
    if (dockNameEl) dockNameEl.textContent = lib ? lib.name : '';
    if (dockCountEl) dockCountEl.textContent = '唱片库 · ' + (idx >= 0 ? idx + 1 : 0) + ' / ' + libs.length;
    if (dockPrevBtn) { dockPrevBtn.disabled = libs.length < 2; dockPrevBtn.setAttribute('aria-disabled', String(libs.length < 2)); }
    if (dockNextBtn) { dockNextBtn.disabled = libs.length < 2; dockNextBtn.setAttribute('aria-disabled', String(libs.length < 2)); }
    dockEl.dataset.libTotal = String(libs.length);
  }

  function renderBubble() {
    if (!bubbleListEl) return;
    ensureLoaded();
    bubbleListEl.innerHTML = store.libraries.map(function (lib) {
      var latest = latestAlbum(lib);
      var isActive = lib.id === store.activeId;
      return '' +
        '<button type="button" class="lib-bubble-item' + (isActive ? ' is-active' : '') + '" data-lib-switch="' + escHtml(lib.id) + '" aria-pressed="' + (isActive ? 'true' : 'false') + '">' +
          coverHtml(latest, 160, lib.name) +
          '<span class="lib-bubble-meta">' +
            '<span class="lib-bubble-name">' + escHtml(lib.name) + '</span>' +
            '<span class="lib-bubble-sub">' + (isActive ? '当前 · ' : '') + libCountText(lib) + (lib.author ? ' · ' + escHtml(lib.author) : '') + '</span>' +
          '</span>' +
          '<span class="lib-bubble-mark" aria-hidden="true">' + (isActive ? ICON.check : '') + '</span>' +
        '</button>';
    }).join('');
  }

  var bubbleHideTimer = 0;

  function openBubble() {
    if (!uiReady || !bubbleEl || mgr.open || picker.open) return;
    clearTimeout(bubbleCloseTimer);
    bubbleCloseTimer = 0;
    clearTimeout(bubbleHideTimer);
    bubbleHideTimer = 0;
    if (bubbleOpen) return;
    bubbleOpen = true;
    renderBubble();
    bubbleEl.hidden = false;
    requestAnimationFrame(function () { if (bubbleOpen && bubbleEl) bubbleEl.classList.add('is-visible'); });
    if (gearBtn) gearBtn.setAttribute('aria-expanded', 'true');
    refreshDockReveal();
  }

  function closeBubble() {
    clearTimeout(bubbleCloseTimer);
    bubbleCloseTimer = 0;
    if (!bubbleOpen) return;
    bubbleOpen = false;
    if (bubbleEl) {
      /* Let the CSS opacity/transform transition play before display:none;
         hiding it synchronously made the bubble vanish with no exit motion. */
      bubbleEl.classList.remove('is-visible');
      clearTimeout(bubbleHideTimer);
      bubbleHideTimer = setTimeout(function () {
        bubbleHideTimer = 0;
        if (!bubbleOpen && bubbleEl) bubbleEl.hidden = true;
      }, 340);
    }
    if (gearBtn) gearBtn.setAttribute('aria-expanded', 'false');
    if (uiReady) refreshDockReveal();
  }

  function scheduleCloseBubble(delay) {
    if (!bubbleOpen) return;
    clearTimeout(bubbleCloseTimer);
    bubbleCloseTimer = setTimeout(function () {
      bubbleCloseTimer = 0;
      if (!bubbleOpen) return;
      var active = doc && doc.activeElement;
      if (bubbleEl && active && bubbleEl.contains(active)) return;
      closeBubble();
    }, delay == null ? 280 : delay);
  }

  /* --------------------------------------------------------------- UI: halo */

  var haloRaf = 0;
  var haloPoint = null;

  function applyHalo(x, y) {
    if (!dockEl || dockEl.hidden) return;
    var target = pillEl || dockEl;
    var rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    var cx = rect.left + rect.width / 2;
    var cy = rect.top + rect.height / 2;
    var dx = x - cx;
    var dy = (y - cy) * 1.35;
    var dist = Math.sqrt(dx * dx + dy * dy);
    var radius = 190;
    var strength = dist >= radius ? 0 : Math.max(0, Math.min(1, 1 - dist / radius));
    strength = strength * strength * (3 - 2 * strength);
    if (strength > 0.04) {
      dockEl.classList.add('is-near');
      dockEl.style.setProperty('--lib-halo', strength.toFixed(3));
      refreshDockReveal();
    } else {
      resetHalo();
    }
  }

  function resetHalo() {
    if (haloRaf) { cancelAnimationFrame(haloRaf); haloRaf = 0; }
    haloPoint = null;
    if (dockEl) {
      dockEl.classList.remove('is-near');
      dockEl.style.removeProperty('--lib-halo');
      refreshDockReveal();
    }
  }

  /* The whole dock (pill included) only shows while the pointer is inside its
     halo, the bubble is open, or keyboard focus is inside it. The element
     stays in the DOM so pointer distance can still be measured while faded. */
  function refreshDockReveal() {
    if (!uiReady || !dockEl) return;
    var allowed = sceneAllowsDock() && !mgr.open && !picker.open;
    if (!allowed || dockEl.hidden) {
      dockEl.classList.remove('is-visible');
      return;
    }
    var keep = !!(dockEl.classList.contains('is-near') || bubbleOpen || (dockEl.matches && dockEl.matches(':focus-within')));
    dockEl.classList.toggle('is-visible', keep);
  }

  function onHaloPointerMove(e) {
    if (!uiReady || !dockEl || dockEl.hidden) return;
    haloPoint = { x: e.clientX, y: e.clientY };
    if (haloRaf) return;
    haloRaf = requestAnimationFrame(function () {
      haloRaf = 0;
      if (haloPoint) { applyHalo(haloPoint.x, haloPoint.y); haloPoint = null; }
    });
  }

  /* ------------------------------------------------------------ UI: manager */

  function buildManagerMarkup() {
    return '' +
      '<div class="lib-manager" id="libManager" hidden>' +
        '<div class="lib-manager-backdrop" data-lib-mgr-action="close" aria-hidden="true"></div>' +
        '<section class="lib-manager-panel" data-lib-manager-panel role="dialog" aria-modal="true" aria-labelledby="libManagerTitle" tabindex="-1">' +
          '<header class="lib-manager-head">' +
            '<div class="lib-manager-heading">' +
              '<p class="lib-kicker">LIBRARIES</p>' +
              '<h2 class="lib-manager-title" id="libManagerTitle">唱片库管理</h2>' +
              '<p class="lib-manager-sub">每张唱片库都是你自己的唱片架，保存在这台设备上。可以随时切换、编辑、删除，或者生成分享码交给朋友导入。</p>' +
            '</div>' +
            '<button type="button" class="lib-icon-btn lib-manager-close" data-lib-mgr-action="close" aria-label="关闭唱片库管理" title="关闭">' + ICON.close + '</button>' +
          '</header>' +
          '<div class="lib-manager-body">' +
            '<aside class="lib-manager-side" aria-label="唱片库列表">' +
              '<button type="button" class="lib-add-tile" data-lib-mgr-action="add" data-lib-add-tile>' +
                '<span class="lib-add-ico" aria-hidden="true">' + ICON.plus + '</span>' +
                '<span class="lib-add-text"><span class="lib-add-title">添加唱片库</span><span class="lib-add-sub">新建或导入分享码</span></span>' +
              '</button>' +
              '<div class="lib-side-list" data-lib-side></div>' +
            '</aside>' +
            '<div class="lib-manager-main" data-lib-main></div>' +
          '</div>' +
          '<div class="lib-share" data-lib-share hidden></div>' +
        '</section>' +
      '</div>';
  }

  function renderManager() {
    if (!uiReady || !mgr.open) return;
    ensureLoaded();
    var libs = store.libraries;
    if (!findLib(mgr.libId)) mgr.libId = store.activeId;
    if (sideListEl) {
      sideListEl.innerHTML = libs.map(function (lib) {
        var latest = latestAlbum(lib);
        var isActive = lib.id === store.activeId;
        var isSelected = lib.id === mgr.libId && mgr.mode === 'edit';
        return '' +
          '<button type="button" class="lib-side-card' + (isActive ? ' is-active' : '') + (isSelected ? ' is-selected' : '') + '" data-lib-mgr-action="select" data-lib-id="' + escHtml(lib.id) + '" aria-current="' + (isSelected ? 'true' : 'false') + '">' +
            '<span class="lib-side-name">' + escHtml(lib.name) + '</span>' +
            '<span class="lib-side-cover">' + coverHtml(latest, 220, lib.name) +
              '<span class="lib-side-count">' + lib.albumIds.length + ' 张</span>' +
              (isActive ? '<span class="lib-side-current">当前</span>' : '') +
            '</span>' +
            (lib.author ? '<span class="lib-side-author">' + escHtml(lib.author) + '</span>' : '') +
          '</button>';
      }).join('');
    }
    var addTile = managerEl ? managerEl.querySelector('[data-lib-add-tile]') : null;
    if (addTile) {
      var adding = mgr.mode === 'chooser' || mgr.mode === 'create' || mgr.mode === 'import' || mgr.mode === 'netease';
      addTile.classList.toggle('is-active', adding);
      addTile.setAttribute('aria-pressed', adding ? 'true' : 'false');
    }
    renderManagerMain();
    renderSharePanel();
  }

  function formErrorHtml() {
    return '<p class="lib-form-error" data-lib-mgr-error role="alert" hidden></p>';
  }

  function editMainHtml(lib) {
    var rows = resolvedRows(lib);
    var albumRows = rows.length ? rows.map(function (row, i) {
      var a = row.album;
      var cover = a ? coverHtml(a, 96, a.name) : '<span class="lib-cover lib-cover--empty" aria-hidden="true">?</span>';
      var name = a ? (a.name || 'Untitled') : '暂不可用';
      var sub = a ? [(a.artist || ''), (a.releaseYear || '')].filter(Boolean).join(' · ') : ('这张唱片暂时不在唱片架上（' + row.key + '）');
      return '' +
        '<li class="lib-album-row' + (a ? '' : ' is-missing') + '" data-lib-album-row data-key="' + escHtml(row.key) + '">' +
          '<span class="lib-album-idx" aria-hidden="true">' + String(i + 1).padStart(2, '0') + '</span>' +
          cover +
          '<span class="lib-album-text">' +
            '<span class="lib-album-name">' + escHtml(name) + '</span>' +
            '<span class="lib-album-sub">' + escHtml(sub) + '</span>' +
          '</span>' +
          '<span class="lib-album-actions">' +
            '<button type="button" class="lib-mini-btn" data-lib-mgr-action="album-up" data-key="' + escHtml(row.key) + '" aria-label="上移《' + escHtml(name) + '》" title="上移一位（分享码顺序）"' + (i === 0 ? ' disabled' : '') + '>' + ICON.up + '</button>' +
            '<button type="button" class="lib-mini-btn" data-lib-mgr-action="album-down" data-key="' + escHtml(row.key) + '" aria-label="下移《' + escHtml(name) + '》" title="下移一位（分享码顺序）"' + (i === rows.length - 1 ? ' disabled' : '') + '>' + ICON.down + '</button>' +
            /* Long-press drag handle: right beside the remove (X) button, as asked
               for; the up/down arrows stay as the keyboard / accessibility fallback. */
            '<button type="button" class="lib-mini-btn lib-album-grip" data-lib-drag-handle aria-label="拖动《' + escHtml(name) + '》调整顺序" title="拖动排序">' + ICON.grip + '</button>' +
            '<button type="button" class="lib-mini-btn lib-mini-btn--remove" data-lib-mgr-action="album-remove" data-key="' + escHtml(row.key) + '" aria-label="把《' + escHtml(name) + '》移出这张唱片库" title="移出唱片库">' + ICON.close + '</button>' +
          '</span>' +
        '</li>';
    }).join('') : '<li class="lib-album-empty"><p>这张唱片库还是空的。</p><p>去搜索页找到喜欢的唱片，点「Add」，勾选这张唱片库就能放进来；也可以在上面的搜索框里直接添加。</p></li>';

    var notice = mgr.notice ? '<p class="lib-note" role="status" data-lib-note>' + escHtml(mgr.notice) + '</p>' : '';
    var displayName = cleanName(mgr.form.name) || '未命名唱片库';
    var deleteArea = mgr.confirmDelete
      ? '<span class="lib-delete-confirm"><span class="lib-delete-hint">再点一次「确认删除」。这张唱片库里的唱片不会从其他唱片库中消失。</span>' +
          '<button type="button" class="lib-btn lib-btn--danger" data-lib-mgr-action="delete">确认删除</button>' +
          '<button type="button" class="lib-btn lib-btn--ghost" data-lib-mgr-action="delete-cancel">取消</button></span>'
      : '<button type="button" class="lib-btn lib-btn--danger-ghost" data-lib-mgr-action="delete"' + (store.libraries.length <= 1 ? ' disabled title="至少保留一张唱片库"' : '') + '>删除唱片库</button>';

    return '' +
      '<div class="lib-main-scroll">' +
        '<header class="lib-edit-head">' +
          '<div class="lib-edit-heading">' +
            '<p class="lib-kicker">EDIT LIBRARY</p>' +
            '<h3 class="lib-edit-title" data-lib-edit-title>' + escHtml(displayName) + '</h3>' +
          '</div>' +
          '<div class="lib-edit-badges">' +
            (lib.id === store.activeId ? '<span class="lib-badge is-accent">当前使用</span>' : '<span class="lib-badge">未切换</span>') +
            '<span class="lib-badge">' + lib.albumIds.length + ' 张唱片</span>' +
          '</div>' +
        '</header>' +
        notice +
        '<form class="lib-form" data-lib-form novalidate>' +
          '<label class="lib-field">' +
            '<span class="lib-field-label">名称 <em>必填</em></span>' +
            '<input type="text" class="lib-input" data-lib-name-input maxlength="40" autocomplete="off" placeholder="给唱片库起个名字" value="' + escHtml(mgr.form.name) + '">' +
          '</label>' +
          '<div class="lib-field-row">' +
            '<label class="lib-field">' +
              '<span class="lib-field-label">作者 <em>可选</em></span>' +
              '<input type="text" class="lib-input" data-lib-author-input maxlength="60" autocomplete="off" placeholder="谁整理的这张唱片库" value="' + escHtml(mgr.form.author) + '">' +
            '</label>' +
            '<label class="lib-field">' +
              '<span class="lib-field-label">标签 <em>可选 · 用逗号分隔</em></span>' +
              '<input type="text" class="lib-input" data-lib-tags-input maxlength="100" autocomplete="off" placeholder="夜晚, 华语, 1999" value="' + escHtml(mgr.form.tags) + '">' +
            '</label>' +
          '</div>' +
          '<label class="lib-field">' +
            '<span class="lib-field-label">简介 <em>可选</em></span>' +
            '<textarea class="lib-input lib-textarea" data-lib-intro-input maxlength="240" rows="2" placeholder="一句话说明这张唱片库……">' + escHtml(mgr.form.intro) + '</textarea>' +
          '</label>' +
          formErrorHtml() +
        '</form>' +
        '<section class="lib-albums" aria-label="收录唱片">' +
          '<header class="lib-albums-head">' +
            '<h4 class="lib-albums-title">收录唱片 <span class="lib-albums-count" data-lib-albums-count>' + rows.length + '</span></h4>' +
            '<p class="lib-albums-hint">拖动每行右侧、叉号左边的三横杠把手可排序（鼠标直接拖动，触屏或触控笔长按约 0.3 秒再拖；顺序也会写进分享码）；箭头可以上下微调，叉号把唱片移出这张库，也可以从下面搜索添加。</p>' +
          '</header>' +
          '<div class="lib-album-search">' +
            '<input type="search" class="lib-input lib-album-query" data-lib-album-query placeholder="搜索唱片名或音乐人，添加到这张库…" value="' + escHtml(mgr.albumQuery) + '" autocomplete="off" aria-label="搜索要添加到这张唱片库的唱片">' +
            '<div class="lib-album-results" data-lib-album-results hidden></div>' +
          '</div>' +
          '<ol class="lib-album-list" data-lib-album-list>' + albumRows + '</ol>' +
        '</section>' +
      '</div>' +
      '<footer class="lib-main-foot">' +
        '<div class="lib-foot-left">' + deleteArea + '</div>' +
        '<div class="lib-foot-right">' +
          '<button type="button" class="lib-btn lib-btn--ghost" data-lib-mgr-action="share">' + ICON.share + '<span>生成分享码</span></button>' +
          '<button type="button" class="lib-btn lib-btn--primary" data-lib-mgr-action="save">保存修改</button>' +
        '</div>' +
      '</footer>';
  }

  function chooserMainHtml() {
    return '' +
      '<div class="lib-main-scroll">' +
        '<header class="lib-edit-head">' +
          '<div class="lib-edit-heading">' +
            '<p class="lib-kicker">ADD A LIBRARY</p>' +
            '<h3 class="lib-edit-title">添加唱片库</h3>' +
            '<p class="lib-section-desc">新建一张自己的唱片库，用朋友分享的分享码导入一张，或者根据网易云歌单、网易云收藏直接生成一张。</p>' +
          '</div>' +
        '</header>' +
        '<div class="lib-chooser">' +
          '<button type="button" class="lib-choice" data-lib-mgr-action="choose-create">' +
            '<span class="lib-choice-ico" aria-hidden="true">' + ICON.folder + '</span>' +
            '<span class="lib-choice-text"><span class="lib-choice-title">新建唱片库</span><span class="lib-choice-desc">从一张空唱片架开始，自己决定放哪些唱片。</span></span>' +
            '<span class="lib-choice-arrow" aria-hidden="true">' + ICON.arrow + '</span>' +
          '</button>' +
          '<button type="button" class="lib-choice" data-lib-mgr-action="choose-import">' +
            '<span class="lib-choice-ico" aria-hidden="true">' + ICON.importIco + '</span>' +
            '<span class="lib-choice-text"><span class="lib-choice-title">导入分享码</span><span class="lib-choice-desc">粘贴以 ECHOSLIB1. 开头的分享码。</span></span>' +
            '<span class="lib-choice-arrow" aria-hidden="true">' + ICON.arrow + '</span>' +
          '</button>' +
          '<button type="button" class="lib-choice" data-lib-mgr-action="choose-netease">' +
            '<span class="lib-choice-ico" aria-hidden="true">' + ICON.netease + '</span>' +
            '<span class="lib-choice-text"><span class="lib-choice-title">根据网易云歌单或收藏生成唱片库</span><span class="lib-choice-desc">粘贴网易云歌单链接，按歌单顺序收集专辑；或一键读取当前登录的网易云账号收藏的专辑，自动生成唱片库。</span></span>' +
            '<span class="lib-choice-arrow" aria-hidden="true">' + ICON.arrow + '</span>' +
          '</button>' +
        '</div>' +
      '</div>' +
      '<footer class="lib-main-foot">' +
        '<div class="lib-foot-left"></div>' +
        '<div class="lib-foot-right"><button type="button" class="lib-btn lib-btn--ghost" data-lib-mgr-action="cancel-mode">返回</button></div>' +
      '</footer>';
  }

  function createMainHtml() {
    return '' +
      '<div class="lib-main-scroll">' +
        '<header class="lib-edit-head">' +
          '<div class="lib-edit-heading">' +
            '<p class="lib-kicker">NEW LIBRARY</p>' +
            '<h3 class="lib-edit-title">新建唱片库</h3>' +
            '<p class="lib-section-desc">先起个名字。创建后会立刻切换到这张空唱片库；接着就能去搜索页把唱片加进来，也可以回到这里直接搜索添加。</p>' +
          '</div>' +
        '</header>' +
        '<form class="lib-form" data-lib-form novalidate>' +
          '<label class="lib-field">' +
            '<span class="lib-field-label">名称 <em>必填</em></span>' +
            '<input type="text" class="lib-input" data-lib-create-name maxlength="40" autocomplete="off" placeholder="例如：有品有品" value="' + escHtml(mgr.creatingName) + '">' +
          '</label>' +
          formErrorHtml() +
        '</form>' +
      '</div>' +
      '<footer class="lib-main-foot">' +
        '<div class="lib-foot-left"></div>' +
        '<div class="lib-foot-right">' +
          '<button type="button" class="lib-btn lib-btn--ghost" data-lib-mgr-action="cancel-mode">取消</button>' +
          '<button type="button" class="lib-btn lib-btn--primary" data-lib-mgr-action="create-confirm">创建唱片库</button>' +
        '</div>' +
      '</footer>';
  }

  function importMainHtml() {
    var busy = mgr.importBusy;
    return '' +
      '<div class="lib-main-scroll">' +
        '<header class="lib-edit-head">' +
          '<div class="lib-edit-heading">' +
            '<p class="lib-kicker">IMPORT SHARE CODE</p>' +
            '<h3 class="lib-edit-title">导入分享码</h3>' +
            '<p class="lib-section-desc">把朋友发来的分享码整段粘贴到下面，本机已有的唱片会直接对应上。</p>' +
          '</div>' +
        '</header>' +
        '<form class="lib-form" data-lib-form novalidate>' +
          '<label class="lib-field">' +
            '<span class="lib-field-label">分享码 <em>以 ECHOSLIB1. 开头</em></span>' +
            '<textarea class="lib-input lib-code-input" data-lib-import-input rows="6" spellcheck="false" autocomplete="off" placeholder="ECHOSLIB1...." ' + (busy ? 'disabled' : '') + '>' + escHtml(mgr.importText) + '</textarea>' +
          '</label>' +
          '<p class="lib-import-status" data-lib-import-status role="status">' + escHtml(mgr.importBusy ? (mgr.importStatus || '正在导入…') : mgr.importStatus) + '</p>' +
          formErrorHtml() +
        '</form>' +
      '</div>' +
      '<footer class="lib-main-foot">' +
        '<div class="lib-foot-left"></div>' +
        '<div class="lib-foot-right">' +
          '<button type="button" class="lib-btn lib-btn--ghost" data-lib-mgr-action="cancel-mode"' + (busy ? ' disabled' : '') + '>取消</button>' +
          '<button type="button" class="lib-btn lib-btn--primary" data-lib-mgr-action="import-confirm"' + (busy ? ' disabled' : '') + '>' + (busy ? '导入中…' : '导入唱片库') + '</button>' +
        '</div>' +
      '</footer>';
  }

  function neteaseMainHtml() {
    var busy = mgr.neteaseBusy;
    var source = mgr.neteaseSource === 'user' ? 'user' : 'playlist';
    var isUser = source === 'user';
    var title = isUser ? '从网易云收藏生成唱片库' : '从网易云歌单生成唱片库';
    var kicker = isUser ? 'FROM NETEASE COLLECTION' : 'FROM NETEASE PLAYLIST';
    var desc = isUser
      ? '一键读取当前登录的网易云账号收藏的专辑，生成一张唱片库。开始前请先在 Echos 中扫码登录网易云音乐。'
      : '粘贴网易云歌单链接或数字 ID，Echos 会按歌曲顺序收集歌单里出现的专辑（重复的只留第一次出现的那张）。';
    var label = '网易云歌单';
    var placeholder = 'https://music.163.com/#/playlist?id=… 或歌单 ID';
    var hint = isUser
      ? '网易云没有公开接口可以读取其他用户收藏的专辑，因此这里只能读取当前 Echos 已登录的网易云账号自己的收藏；登录后点击下方“生成唱片库”即可，无需填写链接。'
      : '支持 music.163.com/#/playlist?id=…、music.163.com/playlist?id=…、y.music.163.com/m/playlist?id=… 和纯数字 ID。';
    var status = busy ? (mgr.neteaseStatus || (isUser ? '正在读取网易云收藏…' : '正在解析歌单…')) : mgr.neteaseStatus;
    var pct = Math.max(0, Math.min(100, Number(mgr.neteasePct) || 0));
    var fieldHtml = isUser ? '' :
      '<label class="lib-field">' +
        '<span class="lib-field-label">' + label + ' <em>链接或数字 ID</em></span>' +
        '<input type="text" class="lib-input" data-lib-netease-input maxlength="300" autocomplete="off" spellcheck="false" placeholder="' + placeholder + '" value="' + escHtml(mgr.neteaseInput) + '"' + (busy ? ' disabled' : '') + '>' +
      '</label>';
    return '' +
      '<div class="lib-main-scroll">' +
        '<header class="lib-edit-head">' +
          '<div class="lib-edit-heading">' +
            '<p class="lib-kicker">' + kicker + '</p>' +
            '<h3 class="lib-edit-title">' + title + '</h3>' +
            '<p class="lib-section-desc">' + desc + '</p>' +
          '</div>' +
        '</header>' +
        '<div class="lib-ne-sources" role="tablist" aria-label="网易云来源">' +
          '<button type="button" class="lib-ne-source' + (isUser ? '' : ' is-active') + '" role="tab" aria-selected="' + (isUser ? 'false' : 'true') + '" data-lib-mgr-action="netease-source" data-source="playlist"' + (busy ? ' disabled' : '') + '>网易云歌单</button>' +
          '<button type="button" class="lib-ne-source' + (isUser ? ' is-active' : '') + '" role="tab" aria-selected="' + (isUser ? 'true' : 'false') + '" data-lib-mgr-action="netease-source" data-source="user"' + (busy ? ' disabled' : '') + '>网易云收藏</button>' +
        '</div>' +
        '<form class="lib-form" data-lib-form novalidate>' +
          fieldHtml +
          '<p class="lib-ne-hint">' + hint + '</p>' +
          '<p class="lib-import-status" data-lib-netease-status role="status">' + escHtml(status) + '</p>' +
          '<div class="lib-ne-progress" data-lib-netease-progress' + (busy ? '' : ' hidden') + '><span class="lib-ne-progress-bar" data-lib-netease-bar style="width:' + pct + '%"></span></div>' +
          formErrorHtml() +
        '</form>' +
      '</div>' +
      '<footer class="lib-main-foot">' +
        '<div class="lib-foot-left"></div>' +
        '<div class="lib-foot-right">' +
          '<button type="button" class="lib-btn lib-btn--ghost" data-lib-mgr-action="cancel-mode"' + (busy ? ' disabled' : '') + '>取消</button>' +
          '<button type="button" class="lib-btn lib-btn--primary" data-lib-mgr-action="netease-confirm"' + (busy ? ' disabled' : '') + '>' + (busy ? '正在生成…' : '生成唱片库') + '</button>' +
        '</div>' +
      '</footer>';
  }

  /* The main pane is rebuilt with innerHTML on every manager render, which used
     to reset `.lib-main-scroll` to the top (a list move jumped back to the
     first row). Remember the scroll offset for the same view (mode + library)
     and put it back right after the HTML swap. */
  function captureManagerScroll() {
    var sc = mainEl ? mainEl.querySelector('.lib-main-scroll') : null;
    return { top: sc ? sc.scrollTop : 0, left: sc ? sc.scrollLeft : 0 };
  }

  function restoreManagerScroll(state) {
    var sc = mainEl ? mainEl.querySelector('.lib-main-scroll') : null;
    if (!sc || !state) return;
    sc.scrollTop = state.top;
    sc.scrollLeft = state.left;
  }

  function renderManagerMain() {
    if (!mainEl) return;
    /* Never swap the list out from under an in-flight drag: the dragged row
       holds pointer capture. Remember the request and render once it ends. */
    if (mgr.drag || grabPending) { mgr.renderQueued = true; return; }
    var lib = mgr.mode === 'edit' ? findLib(mgr.libId) : null;
    if (mgr.mode === 'edit' && !lib) mgr.mode = 'chooser';
    var sig = mgr.mode + '|' + (mgr.mode === 'edit' ? (mgr.libId || '') : '') + (mgr.mode === 'netease' ? '|' + mgr.neteaseSource : '');
    var keepScroll = !!mgr.viewSig && mgr.viewSig === sig;
    var scroll = keepScroll ? captureManagerScroll() : null;
    var html;
    if (mgr.mode === 'create') html = createMainHtml();
    else if (mgr.mode === 'import') html = importMainHtml();
    else if (mgr.mode === 'netease') html = neteaseMainHtml();
    else if (mgr.mode === 'chooser') html = chooserMainHtml();
    else html = editMainHtml(lib);
    mainEl.innerHTML = html;
    mgr.viewSig = sig;
    if (scroll) restoreManagerScroll(scroll);
    if (mgr.error) {
      var errEl = mainEl.querySelector('[data-lib-mgr-error]');
      if (errEl) { errEl.textContent = mgr.error; errEl.hidden = false; }
    }
    if (mgr.mode === 'edit') renderAlbumResults();
  }

  function renderSharePanel() {
    if (!shareEl) return;
    var share = mgr.share;
    if (!share || !share.open) {
      shareEl.hidden = true;
      shareEl.innerHTML = '';
      return;
    }
    shareEl.hidden = false;
    var lib = findLib(mgr.libId);
    var title = lib ? lib.name : '唱片库';
    var body;
    if (share.busy) {
      body = '<div class="lib-share-busy"><span class="lib-share-spinner" aria-hidden="true"></span><p>正在生成分享码…</p></div>';
    } else if (share.error) {
      body = '<p class="lib-form-error" role="alert">' + escHtml(share.error) + '</p>' +
        '<div class="lib-share-foot"><button type="button" class="lib-btn lib-btn--ghost" data-lib-mgr-action="share-close">返回</button>' +
        '<button type="button" class="lib-btn lib-btn--primary" data-lib-mgr-action="share-retry">重试</button></div>';
    } else {
      body = '<label class="lib-field">' +
          '<span class="lib-field-label">分享码 <em>复制后发给朋友</em></span>' +
          '<textarea class="lib-input lib-code-input lib-share-code" data-lib-share-code readonly rows="7" spellcheck="false" aria-label="唱片库分享码">' + escHtml(share.code) + '</textarea>' +
        '</label>' +
        '<p class="lib-share-meta">' + libCountText(lib || { albumIds: [] }) + ' · 分享码可以离线复制、粘贴导入；本机没有的唱片会在导入时尝试重新获取。</p>' +
        '<div class="lib-share-foot">' +
          '<button type="button" class="lib-btn lib-btn--ghost" data-lib-mgr-action="share-close">返回编辑</button>' +
          '<button type="button" class="lib-btn lib-btn--primary" data-lib-mgr-action="share-copy">' + (share.copied ? ICON.check + '<span>已复制</span>' : '<span>复制分享码</span>') + '</button>' +
        '</div>';
    }
    shareEl.innerHTML = '' +
      '<div class="lib-share-inner" role="dialog" aria-modal="true" aria-label="分享唱片库">' +
        '<header class="lib-share-head">' +
          '<div>' +
            '<p class="lib-kicker">SHARE CODE</p>' +
            '<h3 class="lib-share-title">分享《' + escHtml(title) + '》</h3>' +
          '</div>' +
          '<button type="button" class="lib-icon-btn" data-lib-mgr-action="share-close" aria-label="关闭分享面板">' + ICON.close + '</button>' +
        '</header>' +
        '<p class="lib-share-sub">朋友在「唱片库管理 → 添加唱片库 → 导入分享码」里粘贴这段分享码，就能导入同一张唱片库。名称、作者、标签和简介都会一起带过去。</p>' +
        body +
      '</div>';
  }

  function showManagerError(message, focusSelector) {
    mgr.error = String(message || '');
    if (managerEl) {
      var errEl = managerEl.querySelector('[data-lib-mgr-error]');
      if (errEl) { errEl.textContent = mgr.error; errEl.hidden = !mgr.error; }
    }
    if (focusSelector && managerEl) {
      var field = managerEl.querySelector(focusSelector);
      if (field && typeof field.focus === 'function') {
        try { field.focus({ preventScroll: true }); } catch (err) { try { field.focus(); } catch (err2) { /* ignore */ } }
      }
    }
  }

  function clearManagerError() {
    if (!mgr.error) return;
    mgr.error = '';
    if (managerEl) {
      var errEl = managerEl.querySelector('[data-lib-mgr-error]');
      if (errEl) { errEl.textContent = ''; errEl.hidden = true; }
    }
  }

  function syncFormFromLib() {
    var lib = findLib(mgr.libId);
    mgr.form = {
      name: lib ? lib.name : '',
      author: lib ? lib.author : '',
      intro: lib ? lib.intro : '',
      tags: lib ? lib.tags.join(', ') : ''
    };
    mgr.dirty = false;
    mgr.confirmDelete = false;
    mgr.notice = '';
    mgr.error = '';
    mgr.albumQuery = '';
    resetAlbumSearch();
  }

  function commitManagerForm() {
    if (mgr.mode !== 'edit') return true;
    var lib = findLib(mgr.libId);
    if (!lib) return true;
    var name = cleanName(mgr.form.name);
    if (!name) {
      showManagerError('请先给唱片库起个名字。', '[data-lib-name-input]');
      return false;
    }
    if (!mgr.dirty) return true;
    var finalName = uniqueName(name, lib.id);
    var prevName = lib.name;
    lib.name = finalName;
    lib.author = cleanAuthor(mgr.form.author);
    lib.intro = cleanIntro(mgr.form.intro);
    lib.tags = parseTags(mgr.form.tags);
    lib.updatedAt = now();
    mgr.form.name = finalName;
    mgr.form.author = lib.author;
    mgr.form.intro = lib.intro;
    mgr.form.tags = lib.tags.join(', ');
    mgr.dirty = false;
    mgr.notice = finalName !== name ? '这个名称已被另一张唱片库使用，已保存为《' + finalName + '》。' : '已保存修改。';
    writeStore();
    render();
    notify();
    return true;
  }

  function saveEdit() {
    if (mgr.mode !== 'edit') return;
    var lib = findLib(mgr.libId);
    if (!lib) return;
    if (!mgr.dirty) {
      mgr.notice = '没有需要保存的修改。';
      renderManager();
      return;
    }
    if (!commitManagerForm()) return;
    renderManager();
    var input = mainEl && mainEl.querySelector('[data-lib-name-input]');
    if (input) { try { input.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
  }

  function selectLibrary(id) {
    if (mgr.mode === 'edit') {
      if (id === mgr.libId) return;
      if (!commitManagerForm()) return;
    }
    var lib = findLib(id);
    if (!lib) return;
    mgr.mode = 'edit';
    mgr.libId = lib.id;
    mgr.confirmDelete = false;
    mgr.error = '';
    mgr.notice = '';
    syncFormFromLib();
    renderManager();
    var title = mainEl && mainEl.querySelector('[data-lib-name-input]');
    if (title) { try { title.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
  }

  function switchManagerMode(mode) {
    if (mgr.mode === 'edit' && !commitManagerForm()) return false;
    mgr.mode = mode;
    mgr.error = '';
    mgr.notice = '';
    mgr.confirmDelete = false;
    if (mode === 'chooser') {
      mgr.creatingName = ''; mgr.importText = ''; mgr.importBusy = false; mgr.importStatus = '';
      mgr.neteaseSource = 'playlist'; mgr.neteaseInput = ''; mgr.neteaseBusy = false; mgr.neteaseStatus = ''; mgr.neteasePct = -1;
    }
    renderManager();
    return true;
  }

  function beginAddFlow() {
    switchManagerMode('chooser');
  }

  function beginCreate() {
    if (!switchManagerMode('create')) return;
    var input = mainEl && mainEl.querySelector('[data-lib-create-name]');
    if (input) { try { input.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
  }

  function beginImport() {
    if (!switchManagerMode('import')) return;
    var input = mainEl && mainEl.querySelector('[data-lib-import-input]');
    if (input) { try { input.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
  }

  function beginNetease() {
    if (!switchManagerMode('netease')) return;
    var input = mainEl && mainEl.querySelector('[data-lib-netease-input]');
    if (input) { try { input.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
  }

  function createFromForm() {
    if (mgr.mode !== 'create' || mgr.importBusy) return;
    var name = cleanName(mgr.creatingName);
    if (!name) {
      showManagerError('请先给唱片库起个名字。', '[data-lib-create-name]');
      return;
    }
    var lib;
    try {
      lib = createLibrary(name, { activate: true });
    } catch (err) {
      showManagerError(err && err.message ? err.message : '创建失败，请稍后再试。', '[data-lib-create-name]');
      return;
    }
    mgr.mode = 'edit';
    mgr.libId = lib.id;
    mgr.creatingName = '';
    syncFormFromLib();
    mgr.notice = '已创建并切换到《' + lib.name + '》。现在去搜索页把唱片加进来吧。';
    renderManager();
    try { if (typeof win.showToast === 'function') win.showToast('已创建唱片库《' + lib.name + '》', { icon: 'check' }); } catch (err) { /* ignore */ }
    var input = mainEl && mainEl.querySelector('[data-lib-name-input]');
    if (input) { try { input.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
  }

  function setImportStatus(text) {
    mgr.importStatus = String(text || '');
    if (managerEl) {
      var el = managerEl.querySelector('[data-lib-import-status]');
      if (el) el.textContent = mgr.importStatus;
    }
  }

  async function importFromForm() {
    if (mgr.mode !== 'import' || mgr.importBusy) return;
    var text = String(mgr.importText || '').trim();
    if (!text) {
      showManagerError('请先粘贴分享码。', '[data-lib-import-input]');
      return;
    }
    clearManagerError();
    mgr.importBusy = true;
    mgr.importStatus = '正在解码分享码…';
    renderManager();
    var result, failure = null;
    try {
      result = await importShareCode(text, function (info) {
        if (!mgr.importBusy) return;
        if (info && info.total) {
          setImportStatus('正在获取本机没有的唱片 ' + info.done + ' / ' + info.total + (info.name ? ' · ' + info.name : ''));
        }
      });
    } catch (err) {
      failure = err && err.message ? err.message : '导入失败，请检查分享码后重试。';
    }
    mgr.importBusy = false;
    if (failure) {
      mgr.importStatus = '';
      if (mgr.open && mgr.mode === 'import') {
        renderManager();
        showManagerError(failure, '[data-lib-import-input]');
      } else {
        try { if (typeof win.showToast === 'function') win.showToast(failure, { icon: 'info' }); } catch (err) { /* ignore */ }
      }
      return;
    }
    var lib = result.library;
    var failCount = result.failures.length;
    var failNames = result.failures.slice(0, 3).map(function (f) { return f.name || f.neteaseId; }).join('、');
    var note = '已导入《' + lib.name + '》：' + result.imported + ' 张唱片' +
      (failCount ? '；' + failCount + ' 张暂时无法获取并已跳过（' + failNames + (failCount > 3 ? ' 等' : '') + '）' : '') + '。';
    mgr.importStatus = '';
    mgr.importBusy = false;
    if (mgr.open) {
      mgr.mode = 'edit';
      mgr.libId = lib.id;
      mgr.importText = '';
      syncFormFromLib();
      mgr.notice = note;
      renderManager();
    }
    try { if (typeof win.showToast === 'function') win.showToast('已导入《' + lib.name + '》· ' + result.imported + ' 张', { icon: 'check' }); } catch (err) { /* ignore */ }
  }

  function setNeteaseStatus(text) {
    mgr.neteaseStatus = String(text || '');
    if (managerEl) {
      var el = managerEl.querySelector('[data-lib-netease-status]');
      if (el) el.textContent = mgr.neteaseStatus;
    }
  }

  function setNeteasePct(pct) {
    mgr.neteasePct = Math.max(0, Math.min(100, Number(pct) || 0));
    if (managerEl) {
      var bar = managerEl.querySelector('[data-lib-netease-bar]');
      if (bar) bar.style.width = mgr.neteasePct + '%';
    }
  }

  /* 「根据网易云歌单或收藏生成唱片库」 — one flow, two sources:
       playlist: /api/netease/playlist?id=…   (server collects albums in song order)
       user    : /api/netease/user-albums?uid=… (only the logged-in account's own collection)
     Albums already on the shelf (seed / custom) reuse their local record; the
     rest are hydrated in batches of 12 through /api/netease/albums so a 100+
     album library does not go through the 1.5 s rate-limited single-album route. */
  async function generateFromNetease() {
    if (mgr.mode !== 'netease' || mgr.neteaseBusy) return;
    var source = mgr.neteaseSource === 'user' ? 'user' : 'playlist';
    var isUser = source === 'user';
    var raw = String(mgr.neteaseInput || '').trim();
    var inputSelector = isUser ? '' : '[data-lib-netease-input]';
    /* 收藏 (user) reads the currently logged-in NetEase account — NetEase has
       no public API for another user's favorite albums, so there is no input
       to validate. The playlist source still accepts a link or numeric ID. */
    var neteaseId = '';
    if (!isUser) {
      if (!raw) {
        showManagerError('请先粘贴网易云歌单链接，或直接填歌单 ID。', inputSelector);
        return;
      }
      neteaseId = parseNeteaseId(raw, source);
      if (!neteaseId) {
        showManagerError('没有识别出歌单 ID：请粘贴网易云歌单链接（如 https://music.163.com/#/playlist?id=…）或纯数字 ID。', inputSelector);
        return;
      }
    }
    if (store.libraries.length >= MAX_LIBRARIES) {
      showManagerError('最多只能保存 ' + MAX_LIBRARIES + ' 张唱片库，请先删除一张再生成。', inputSelector);
      return;
    }
    clearManagerError();
    mgr.neteaseBusy = true;
    mgr.neteaseStatus = isUser ? '正在读取网易云收藏…' : '正在解析歌单…';
    mgr.neteasePct = -1;
    renderManager();
    var failure = null;
    var autoName = '', autoAuthor = '', autoTags = [], autoIntro = '';
    var keys = [], pending = [], truncated = false, collectedTotal = 0, extraTruncated = false;
    var hydrated = {};
    try {
      var albums;
      if (isUser) {
        /* Older local servers require ?uid=<self>; newer ones read the session
           directly. Read the logged-in profile first so both work: pass our own
           uid when we have it, and fall back to the session-only call. */
        var selfId = '';
        try {
          var loginStatus = await win.apiGet('/api/netease/login/status', { timeout: 8000 });
          if (loginStatus && loginStatus.loggedIn && loginStatus.profile && loginStatus.profile.userId != null) {
            selfId = String(loginStatus.profile.userId).trim();
          }
        } catch (statusErr) { /* fall through to the session-only request */ }
        var userData;
        try {
          userData = await win.apiGet('/api/netease/user-albums' + (selfId ? '?uid=' + encodeURIComponent(selfId) : ''), { timeout: 30000 });
        } catch (userErr) {
          if (!selfId) throw userErr;
          userData = await win.apiGet('/api/netease/user-albums', { timeout: 30000 });
        }
        var user = (userData && userData.user) || {};
        var uname = cleanName(user.nickname) || '当前网易云账号';
        albums = Array.isArray(userData && userData.albums) ? userData.albums.slice() : [];
        if (!albums.length) throw new Error('这个网易云账号还没有收藏任何专辑。');
        collectedTotal = albums.length;
        extraTruncated = !!(userData && userData.truncated === true);
        truncated = extraTruncated || collectedTotal > MAX_ALBUMS;
        if (albums.length > MAX_ALBUMS) albums = albums.slice(0, MAX_ALBUMS);
        autoName = cleanName(uname + ' 收藏的专辑');
        autoAuthor = '';
        autoTags = [];
        autoIntro = cleanIntro('根据 ' + uname + ' 收藏的专辑自动生成的唱片库');
      } else {
        var playlistData = await win.apiGet('/api/netease/playlist?id=' + encodeURIComponent(neteaseId), { timeout: 45000 });
        var pl = (playlistData && playlistData.playlist) || {};
        albums = Array.isArray(playlistData && playlistData.albums) ? playlistData.albums.slice() : [];
        if (!albums.length) throw new Error('这个歌单里没有可以生成唱片库的专辑。');
        collectedTotal = albums.length;
        truncated = collectedTotal > MAX_ALBUMS;
        if (albums.length > MAX_ALBUMS) albums = albums.slice(0, MAX_ALBUMS);
        var creator = pl.creator || {};
        autoName = cleanName(pl.name) || '网易云歌单';
        autoAuthor = cleanAuthor((playlistData && playlistData.author) || creator.nickname || '');
        autoTags = parseTags(Array.isArray(pl.tags) ? pl.tags : []);
        autoIntro = cleanIntro(pl.description || '');
      }
      /* Map every collected album to the key its library entry should use:
         a seed / custom album that is already on the shelf keeps its own id,
         everything else gets a stable "ne<neteaseId>" id and is hydrated below. */
      var seenKeys = {};
      var i;
      for (i = 0; i < albums.length; i++) {
        var entry = {
          neteaseId: String((albums[i] && albums[i].id) || ''),
          name: (albums[i] && albums[i].name) || '',
          artist: (albums[i] && albums[i].artist) || '',
          cover: (albums[i] && albums[i].cover) || ''
        };
        if (!entry.neteaseId) continue;
        var found = findCatalogForEntry(entry);
        var seed = null;
        if (!found) {
          seed = seedByNeteaseId(entry.neteaseId);
          if (seed && seed.id) {
            /* The user explicitly wants this album back: lift a former seed removal. */
            try { if (typeof removedSeeds !== 'undefined' && removedSeeds && typeof removedSeeds.delete === 'function') removedSeeds.delete(seed.id); } catch (err) { /* ignore */ }
          }
        }
        var key = found && found.id ? found.id : (seed && seed.id ? seed.id : ('ne' + entry.neteaseId));
        if (seenKeys[key]) continue;
        seenKeys[key] = 1;
        keys.push(key);
        if (!found && !seed) pending.push({ entry: entry, key: key });
      }
      if (!keys.length) throw new Error('没有找到可以生成唱片库的专辑。');
      var pendingIds = pending.map(function (p) { return p.entry.neteaseId; });
      if (pendingIds.length) {
        setNeteaseStatus('已收集 ' + keys.length + ' 张专辑，正在载入专辑 0 / ' + pendingIds.length);
        var detailResult = await fetchNeteaseAlbumDetails(pendingIds, function (info) {
          if (!mgr.neteaseBusy) return;
          mgr.neteasePct = Math.round(info.done / info.total * 100);
          setNeteaseStatus('已收集 ' + keys.length + ' 张专辑，正在载入专辑 ' + info.done + ' / ' + info.total);
          setNeteasePct(mgr.neteasePct);
        });
        hydrated = detailResult.albums || {};
      }
      /* Palette truth lives in the sleeve, not in the album title: extract it
         here for every newly imported case so bulk imports never land with the
         title-hashed fallback palette. */
      var palettes = {};
      var paletteApi = win.EchosPalette;
      if (paletteApi && typeof paletteApi.extractFromUrl === 'function' && typeof win.proxiedCover === 'function') {
        var paletteTargets = pending.filter(function (p) {
          var d = hydrated[String(p.entry.neteaseId)];
          return !!(d && (d.cover || p.entry.cover));
        });
        if (paletteTargets.length) {
          var paletteDone = 0;
          setNeteaseStatus('已收集 ' + keys.length + ' 张专辑，正在提取封面配色 0 / ' + paletteTargets.length);
          await runPool(paletteTargets, 3, async function (item) {
            var d = hydrated[String(item.entry.neteaseId)] || {};
            var cover = d.cover || item.entry.cover || '';
            try {
              var extracted = await paletteApi.extractFromUrl(win.proxiedCover(cover, 600), 3000);
              if (extracted) {
                var normalizedPalette = typeof paletteApi.normalizePalette === 'function'
                  ? paletteApi.normalizePalette(extracted, item.entry.name || d.name)
                  : extracted;
                if (normalizedPalette && normalizedPalette.source === 'cover') {
                  palettes[String(item.entry.neteaseId)] = normalizedPalette;
                }
              }
            } catch (err) { /* the fallback-palette repair retries this on next boot */ }
            paletteDone++;
            if (mgr.neteaseBusy) {
              mgr.neteasePct = Math.round(paletteDone / paletteTargets.length * 100);
              setNeteaseStatus('已收集 ' + keys.length + ' 张专辑，正在提取封面配色 ' + paletteDone + ' / ' + paletteTargets.length);
              setNeteasePct(mgr.neteasePct);
            }
          });
        }
      }
      var normalize = win.normalizeAlbum;
      if (typeof normalize !== 'function') throw new Error('唱片数据不可用，请刷新页面后再试。');
      var nextCode = win.nextCatalogCode;
      var failedKeys = {}, failures = [];
      for (i = 0; i < pending.length; i++) {
        var item = pending[i];
        var detail = hydrated[item.entry.neteaseId];
        if (!detail || !Array.isArray(detail.tracks) || !detail.tracks.length) {
          failedKeys[item.key] = 1;
          failures.push({ name: item.entry.name || item.entry.neteaseId, neteaseId: item.entry.neteaseId });
          continue;
        }
        /* Album-list entries carry the freshest name/artist; the bulk detail fills
           tracks, release date, company, description, etc. */
        var merged = Object.assign({}, { name: item.entry.name || '', artist: item.entry.artist || '' }, detail);
        if (!merged.cover) merged.cover = item.entry.cover || '';
        if (palettes[String(item.entry.neteaseId)]) merged.palette = palettes[String(item.entry.neteaseId)];
        if (!merged.name) merged.name = item.entry.name || 'Untitled';
        var album = null;
        try {
          album = normalize(merged, {
            isSeed: false,
            id: item.key,
            neteaseId: String(item.entry.neteaseId),
            catalog: typeof nextCode === 'function' ? (nextCode() || '') : '',
            addedAt: now()
          });
        } catch (err) { album = null; }
        if (!album || !Array.isArray(album.tracks) || !album.tracks.length) {
          failedKeys[item.key] = 1;
          failures.push({ name: item.entry.name || item.entry.neteaseId, neteaseId: item.entry.neteaseId });
          continue;
        }
        try {
          if (typeof customAlbums !== 'undefined' && Array.isArray(customAlbums) && !customAlbums.some(function (a) { return a && a.id === album.id; })) {
            customAlbums.push(album);
          }
        } catch (err) { /* ignore */ }
      }
      var albumIds = keys.filter(function (k) { return !failedKeys[k]; });
      if (!albumIds.length) {
        var missingNames = failures.slice(0, 3).map(function (f) { return f.name || f.neteaseId; }).join('、');
        throw new Error('没有生成任何唱片' + (missingNames ? '：《' + missingNames + '》' + (failures.length > 3 ? ' 等 ' + failures.length + ' 张' : '') + '暂时无法获取，请稍后再试。' : '。'));
      }
      if (store.libraries.length >= MAX_LIBRARIES) throw new Error('最多只能保存 ' + MAX_LIBRARIES + ' 张唱片库，请先删除一张再生成。');
      var stamp = nextCreatedAt();
      var lib = sanitizeLibrary({
        name: uniqueName(autoName || '网易云歌单'),
        author: autoAuthor,
        intro: autoIntro,
        tags: autoTags,
        albumIds: albumIds,
        createdAt: stamp,
        updatedAt: stamp
      }, stamp);
      while (findLib(lib.id)) lib.id = uid();
      lib.createdAt = stamp;
      lib.updatedAt = stamp;
      store.libraries.unshift(lib);
      store.activeId = lib.id;
      writeStore();
      render();
      notify();
      var failCount = failures.length;
      var failNames = failures.slice(0, 3).map(function (f) { return f.name || f.neteaseId; }).join('、');
      var note = '已根据' + (isUser ? '网易云收藏' : '网易云歌单') + '生成《' + lib.name + '》：' + albumIds.length + ' 张专辑' +
        (truncated ? '（共收集到 ' + collectedTotal + (extraTruncated ? '+' : '') + ' 张专辑，受上限 ' + MAX_ALBUMS + ' 张限制只取前 ' + MAX_ALBUMS + ' 张）' : '') +
        (failCount ? '；' + failCount + ' 张暂时无法获取并已跳过（' + failNames + (failCount > 3 ? ' 等' : '') + '）' : '') + '。';
      mgr.neteaseBusy = false;
      mgr.neteasePct = -1;
      mgr.neteaseStatus = '';
      if (mgr.open) {
        mgr.mode = 'edit';
        mgr.libId = lib.id;
        mgr.neteaseInput = '';
        syncFormFromLib();
        mgr.notice = note;
        renderManager();
      }
      try { if (typeof win.showToast === 'function') win.showToast('已生成《' + lib.name + '》· ' + albumIds.length + ' 张', { icon: 'check' }); } catch (err) { /* ignore */ }
      return;
    } catch (err) {
      failure = neteaseErrorMessage(err, source);
    }
    mgr.neteaseBusy = false;
    mgr.neteasePct = -1;
    mgr.neteaseStatus = '';
    if (mgr.open && mgr.mode === 'netease') {
      renderManager();
      showManagerError(failure, inputSelector);
    } else {
      try { if (typeof win.showToast === 'function') win.showToast(failure, { icon: 'info' }); } catch (err) { /* ignore */ }
    }
  }

  function requestDelete() {
    if (mgr.mode !== 'edit') return;
    var lib = findLib(mgr.libId);
    if (!lib) return;
    if (store.libraries.length <= 1) {
      showManagerError('至少保留一张唱片库。');
      return;
    }
    if (!mgr.confirmDelete) {
      mgr.confirmDelete = true;
      mgr.error = '';
      mgr.notice = '';
      renderManager();
      var btn = mainEl && mainEl.querySelector('[data-lib-mgr-action="delete"]');
      if (btn) { try { btn.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
      return;
    }
    var wasActive = lib.id === store.activeId;
    var res;
    try {
      res = deleteLibrary(lib.id);
    } catch (err) {
      showManagerError(err && err.message ? err.message : '删除失败。');
      return;
    }
    mgr.confirmDelete = false;
    mgr.libId = store.activeId;
    mgr.mode = 'edit';
    syncFormFromLib();
    mgr.notice = '已删除《' + lib.name + '》' + (wasActive ? '，并切换到《' + libraryName(store.activeId) + '》。' : '。');
    renderManager();
  }

  async function requestShare() {
    if (mgr.mode !== 'edit') return;
    if (!commitManagerForm()) return;
    mgr.share = { open: true, code: '', busy: true, copied: false, error: '' };
    renderSharePanel();
    var share = mgr.share;
    try {
      var code = await shareCodeForLibrary(mgr.libId);
      if (mgr.share !== share) return;
      share.code = code;
      share.busy = false;
    } catch (err) {
      if (mgr.share !== share) return;
      share.busy = false;
      share.error = err && err.message ? err.message : '分享码生成失败，请稍后再试。';
    }
    if (mgr.open && mgr.share === share) renderSharePanel();
  }

  function closeShare() {
    if (!mgr.share || !mgr.share.open) return;
    mgr.share = { open: false, code: '', busy: false, copied: false, error: '' };
    renderSharePanel();
    var btn = mainEl && mainEl.querySelector('[data-lib-mgr-action="share"]');
    if (btn) { try { btn.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
  }

  function copyShareCode() {
    var share = mgr.share;
    if (!share || !share.open || !share.code) return;
    var done = function (ok) {
      if (mgr.share !== share) return;
      share.copied = !!ok;
      if (mgr.open && mgr.share === share) renderSharePanel();
      try {
        if (typeof win.showToast === 'function') win.showToast(ok ? '分享码已复制' : '复制失败，请手动选中分享码复制', { icon: ok ? 'check' : 'info' });
      } catch (err) { /* ignore */ }
    };
    var fallback = function () {
      try {
        var area = shareEl && shareEl.querySelector('[data-lib-share-code]');
        if (area) { area.focus(); area.select(); }
        var ok = doc && doc.execCommand ? doc.execCommand('copy') : false;
        if (!ok && area) {
          // let the user copy manually; selection is already made
          done(false);
          return;
        }
        done(!!ok);
      } catch (err) { done(false); }
    };
    try {
      if (win.navigator && win.navigator.clipboard && typeof win.navigator.clipboard.writeText === 'function') {
        win.navigator.clipboard.writeText(share.code).then(function () { done(true); }, fallback);
      } else fallback();
    } catch (err) { fallback(); }
  }

  /* ----------------------------------------------------- manager: album tools */

  function updateAlnumCount() {
    var lib = findLib(mgr.libId);
    if (!lib || !managerEl) return;
    var countEl = managerEl.querySelector('[data-lib-albums-count]');
    if (countEl) countEl.textContent = String(lib.albumIds.length);
    var badge = managerEl.querySelectorAll('.lib-edit-badges .lib-badge');
    if (badge && badge.length > 1) badge[badge.length - 1].textContent = lib.albumIds.length + ' 张唱片';
  }

  function renderAlbumResults() {
    if (!managerEl || mgr.mode !== 'edit') return;
    var resultsEl = managerEl.querySelector('[data-lib-album-results]');
    if (!resultsEl) return;
    var lib = findLib(mgr.libId);
    var query = String(mgr.albumQuery == null ? '' : mgr.albumQuery).trim();
    if (!lib || !query) { resultsEl.hidden = true; resultsEl.innerHTML = ''; return; }
    if (mgr.searchState === 'loading') {
      resultsEl.innerHTML = '<p class="lib-results-empty lib-results-loading"><span class="lib-share-spinner" aria-hidden="true"></span><span>正在搜索网易云音乐…</span></p>';
      resultsEl.hidden = false;
      return;
    }
    if (mgr.searchState === 'error') {
      resultsEl.innerHTML = '<p class="lib-results-empty">' + escHtml(mgr.searchError || '搜索失败，请稍后重试。') + '</p>' +
        '<button type="button" class="lib-result lib-result-retry" data-lib-mgr-action="album-retry"><span class="lib-result-text"><span class="lib-result-name">重新搜索</span></span></button>';
      resultsEl.hidden = false;
      return;
    }
    var matches = mgr.searchResults || [];
    if (!matches.length) {
      resultsEl.innerHTML = '<p class="lib-results-empty">没有找到唱片。可以换个关键词，或直接粘贴网易云专辑链接。</p>';
      resultsEl.hidden = false;
      return;
    }
    resultsEl.innerHTML = matches.map(function (item) {
      if (!item || item.id == null) return '';
      var nid = String(item.id);
      var seed = seedByNeteaseId(nid);
      var existing = seed || coreAlbums().filter(function (a) {
        return a && (a.id === 'ne' + nid || String(a.neteaseId || '') === nid);
      })[0] || null;
      var inLib = isInLibrary(item, lib.id);
      var meta = [item.artist || '', item.year ? String(item.year) : '',
        item.trackCount ? item.trackCount + ' tracks' : ''].filter(Boolean).join(' · ');
      return '<button type="button" class="lib-result' + (inLib ? ' is-in-library' : '') + '" data-lib-mgr-action="album-add" data-netease-id="' + escHtml(nid) + '" data-key="' + escHtml(existing ? existing.id : 'ne' + nid) + '"' + (inLib ? ' disabled' : '') + '>' +
        coverHtml(existing || { cover: item.cover, name: item.name }, 72, item.name) +
        '<span class="lib-result-text"><span class="lib-result-name">' + escHtml(item.name || 'Untitled') + '</span>' +
        '<span class="lib-result-sub">' + escHtml(meta) + '</span></span>' +
        (inLib
          ? '<span class="lib-result-added" aria-label="已收录">' + ICON.check + '<span>已收录</span></span>'
          : '<span class="lib-result-add" aria-hidden="true">' + ICON.plus + '</span>') +
      '</button>';
    }).join('');
    resultsEl.hidden = false;
  }

  function resetAlbumSearch() {
    if (mgr.searchTimer) { clearTimeout(mgr.searchTimer); mgr.searchTimer = 0; }
    if (mgr.searchAc) { try { mgr.searchAc.abort(); } catch (err) { /* ignore */ } mgr.searchAc = null; }
    mgr.searchSeq = (mgr.searchSeq || 0) + 1;
    mgr.searchResults = [];
    mgr.searchState = 'idle';
    mgr.searchError = '';
  }

  function cancelAlbumSearch() {
    resetAlbumSearch();
  }

  function scheduleAlbumSearch() {
    if (mgr.searchTimer) { clearTimeout(mgr.searchTimer); mgr.searchTimer = 0; }
    if (mgr.searchAc) { try { mgr.searchAc.abort(); } catch (err) { /* ignore */ } mgr.searchAc = null; }
    var raw = String(mgr.albumQuery == null ? '' : mgr.albumQuery).trim();
    if (raw.length > 240) raw = raw.slice(0, 240);
    var seq = (mgr.searchSeq || 0) + 1;
    mgr.searchSeq = seq;
    if (!raw) {
      mgr.searchResults = [];
      mgr.searchState = 'idle';
      mgr.searchError = '';
      renderAlbumResults();
      return;
    }
    mgr.searchState = 'loading';
    mgr.searchError = '';
    mgr.searchResults = [];
    renderAlbumResults();
    mgr.searchTimer = setTimeout(function () { runAlbumSearch(raw, seq); }, 260);
  }

  function runAlbumSearch(raw, seq) {
    var host = win.Echos;
    if (!host || typeof host.searchLibraryAlbums !== 'function') {
      if (seq !== mgr.searchSeq) return;
      mgr.searchState = 'error';
      mgr.searchError = '当前无法连接搜索服务，请稍后重试。';
      renderAlbumResults();
      return;
    }
    var ac = null;
    try { ac = new AbortController(); } catch (err) { ac = null; }
    mgr.searchAc = ac;
    host.searchLibraryAlbums(raw, ac ? { signal: ac.signal } : {}).then(function (results) {
      if (seq !== mgr.searchSeq) return;
      mgr.searchAc = null;
      mgr.searchResults = Array.isArray(results) ? results : [];
      mgr.searchState = 'done';
      mgr.searchError = '';
      renderAlbumResults();
    }).catch(function (err) {
      if (seq !== mgr.searchSeq) return;
      if (err && err.name === 'AbortError') return;
      mgr.searchAc = null;
      mgr.searchState = 'error';
      mgr.searchError = (err && err.message) ? err.message : '搜索失败，请稍后重试。';
      renderAlbumResults();
    });
  }

  function retryAlbumSearch() {
    var raw = String(mgr.albumQuery == null ? '' : mgr.albumQuery).trim();
    if (!raw) return;
    scheduleAlbumSearch();
  }

  function managerAlbumAdd(key) {
    var lib = findLib(mgr.libId);
    if (!lib) return;
    var album = coreAlbumById(key);
    if (!album) return;
    if (libContains(lib, album.id)) return;
    if (lib.albumIds.length >= MAX_ALBUMS) {
      showManagerError('这张唱片库已经收录了 ' + MAX_ALBUMS + ' 张唱片，无法再添加。');
      return;
    }
    lib.albumIds.push(album.id);
    lib.updatedAt = now();
    writeStore();
    mgr.albumQuery = '';
    render();
    notify();
    var input = mainEl && mainEl.querySelector('[data-lib-album-query]');
    if (input) { try { input.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
  }

  function managerAlbumAddOnline(btn) {
    if (!btn || mgr.mode !== 'edit' || btn.disabled) return;
    var nid = btn.getAttribute('data-netease-id');
    var item = null;
    (mgr.searchResults || []).forEach(function (r) {
      if (r && String(r.id) === String(nid)) item = r;
    });
    if (!item) return;
    var host = win.Echos;
    if (!host || typeof host.libraryAddAlbumFromSearch !== 'function') {
      mgr.searchState = 'error';
      mgr.searchError = '当前无法添加唱片，请稍后重试。';
      renderAlbumResults();
      return;
    }
    var libId = mgr.libId;
    var lib = findLib(libId);
    if (!lib) return;
    btn.disabled = true;
    btn.classList.add('is-loading');
    btn.setAttribute('aria-busy', 'true');
    host.libraryAddAlbumFromSearch(item, libId).then(function (res) {
      if (!mgr.open || mgr.mode !== 'edit' || mgr.libId !== libId) return;
      if (!res || !res.added) {
        mgr.notice = '《' + ((res && res.album && res.album.name) || item.name) + '》已经在这张唱片库里了。';
        render();
        return;
      }
      cancelAlbumSearch();
      mgr.albumQuery = '';
      mgr.searchResults = [];
      mgr.searchState = 'idle';
      mgr.searchError = '';
      var targetLib = findLib(libId);
      mgr.notice = '《' + res.album.name + '》已加入《' + (targetLib ? targetLib.name : '') + '》。';
      render();
      var input = mainEl && mainEl.querySelector('[data-lib-album-query]');
      if (input) { try { input.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
    }).catch(function (err) {
      if (!mgr.open || mgr.mode !== 'edit' || mgr.libId !== libId) return;
      var msg = (err && err.message) ? err.message : '添加失败，请稍后重试。';
      mgr.searchState = 'error';
      mgr.searchError = msg;
      renderAlbumResults();
      if (typeof win.showToast === 'function') {
        try { win.showToast(msg, { icon: 'info' }); } catch (err2) { /* ignore */ }
      }
    });
  }

  /* --------------------------------------------- manager: drag-to-reorder */
  /*
   * Every row has a grip handle right beside the remove (X) button (m09894-4:
   * "在「删除此唱片」按钮的左侧"). A mouse drag starts on pointerdown; touch and
   * pen hold for ~300 ms to lift the row into drag mode, so a swipe over the
   * list does not grab a row by accident. Pointer movement then swaps the row
   * with its neighbours in real time. The new order is saved on release;
   * Esc / pointercancel restores the managed order. The up/down arrow buttons
   * stay as the keyboard-accessible fallback.
   */
  var DRAG_HOLD_MS = 300;
  var DRAG_EDGE_ZONE = 56;
  var DRAG_EDGE_SPEED = 18;

  function grabTolerance(pointerType) {
    return pointerType === 'mouse' ? 6 : 10;
  }

  function focusAlbumRow(key, dir) {
    if (!mainEl || key == null) return;
    var escaped = String(key).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    function pick(action) {
      return mainEl.querySelector('[data-lib-mgr-action="' + action + '"][data-key="' + escaped + '"]');
    }
    var primary = pick(dir === 'up' ? 'album-up' : 'album-down');
    var secondary = pick(dir === 'up' ? 'album-down' : 'album-up');
    var btn = primary && !primary.disabled ? primary : secondary;
    if (btn && !btn.disabled) {
      try { btn.focus({ preventScroll: true }); return; } catch (err) { /* ignore */ }
      try { btn.focus(); return; } catch (err2) { /* ignore */ }
    }
    var row = mainEl.querySelector('[data-lib-album-row][data-key="' + escaped + '"]');
    var handle = row ? row.querySelector('[data-lib-drag-handle]') : null;
    if (handle) { try { handle.focus({ preventScroll: true }); } catch (err3) { /* ignore */ } }
  }

  function releaseGrab(p) {
    if (!p) return;
    if (p.timer) { try { win.clearTimeout(p.timer); } catch (err) { /* ignore */ } p.timer = 0; }
    var target = p.capture || p.handle;
    if (target && typeof target.releasePointerCapture === 'function') {
      try {
        if (typeof target.hasPointerCapture !== 'function' || target.hasPointerCapture(p.pointerId)) target.releasePointerCapture(p.pointerId);
      } catch (err2) { /* ignore */ }
    }
  }

  function cancelPendingGrab() {
    var p = grabPending;
    if (!p) return;
    grabPending = null;
    releaseGrab(p);
  }

  /* Put the dragged row in the slot under the pointer: before the first other
     row whose vertical midpoint lies below the pointer, else at the end. */
  function positionDraggedRow(y) {
    var d = mgr.drag;
    if (!d || !d.list || !d.row) return;
    var rows = Array.prototype.slice.call(d.list.querySelectorAll('[data-lib-album-row]'));
    var before = null;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (r === d.row) continue;
      var rect = r.getBoundingClientRect();
      if (y < rect.top + rect.height / 2) { before = r; break; }
    }
    if (before) {
      if (d.row.nextElementSibling !== before) d.list.insertBefore(d.row, before);
    } else if (d.list.lastElementChild !== d.row) {
      d.list.appendChild(d.row);
    }
  }

  /* Auto-scroll the list while the pointer sits near the top/bottom edge of
     `.lib-main-scroll`; re-evaluate the slot after every scroll step. */
  function dragAutoScroll() {
    var d = mgr.drag;
    if (!d) return;
    d.raf = 0;
    var sc = d.scroller;
    if (sc) {
      var rect = sc.getBoundingClientRect();
      var y = d.lastY;
      var dy = 0;
      if (y < rect.top + DRAG_EDGE_ZONE) dy = -Math.ceil((rect.top + DRAG_EDGE_ZONE - y) / DRAG_EDGE_ZONE * DRAG_EDGE_SPEED);
      else if (y > rect.bottom - DRAG_EDGE_ZONE) dy = Math.ceil((y - (rect.bottom - DRAG_EDGE_ZONE)) / DRAG_EDGE_ZONE * DRAG_EDGE_SPEED);
      if (dy) {
        dy = Math.max(-DRAG_EDGE_SPEED, Math.min(DRAG_EDGE_SPEED, dy));
        var before = sc.scrollTop;
        var next = Math.max(0, Math.min(sc.scrollHeight - sc.clientHeight, before + dy));
        if (next !== before) {
          sc.scrollTop = next;
          positionDraggedRow(d.lastY);
        }
      }
    }
    d.raf = win.requestAnimationFrame(dragAutoScroll);
  }

  function restoreDragOrder(d) {
    if (!d || !d.list || !d.originalKeys) return;
    for (var i = 0; i < d.originalKeys.length; i++) {
      var rows = d.list.querySelectorAll('[data-lib-album-row]');
      for (var j = 0; j < rows.length; j++) {
        if (rows[j].getAttribute('data-key') === d.originalKeys[i]) {
          d.list.appendChild(rows[j]);
          break;
        }
      }
    }
  }

  function cleanupAlbumDrag(d) {
    if (!d) return;
    if (d.raf) { try { win.cancelAnimationFrame(d.raf); } catch (err) { /* ignore */ } d.raf = 0; }
    if (d.row) d.row.classList.remove('is-dragging');
    if (d.list) d.list.classList.remove('is-reordering');
    if (managerEl) managerEl.classList.remove('is-album-dragging');
    if (managerPanel) managerPanel.classList.remove('is-album-dragging');
    releaseGrab({ handle: d.handle, capture: d.capture, pointerId: d.pointerId });
  }

  function beginAlbumDrag() {
    var p = grabPending;
    if (!p) return;
    grabPending = null;
    p.timer = 0;
    if (!p.handle || !p.handle.isConnected || !mgr.open || mgr.mode !== 'edit' || !p.list) { releaseGrab(p); return; }
    var rows = Array.prototype.slice.call(p.list.querySelectorAll('[data-lib-album-row]'));
    if (rows.length < 2) { releaseGrab(p); return; }
    mgr.drag = {
      pointerId: p.pointerId, pointerType: p.pointerType,
      handle: p.handle, capture: p.capture, row: p.row, list: p.list, scroller: p.scroller,
      lastY: p.lastY, originalKeys: rows.map(function (r) { return r.getAttribute('data-key'); }),
      raf: 0
    };
    /* Pointer capture lives on the stable manager panel, not on the handle:
       moving the dragged row inside the <ol> would make the browser drop the
       capture (and end the drag at the first live swap). The row itself keeps
       its DOM node, so no full re-render happens while it moves. */
    try { (p.capture || p.handle).setPointerCapture(p.pointerId); } catch (err) { /* ignore */ }
    p.row.classList.add('is-dragging');
    p.list.classList.add('is-reordering');
    if (managerEl) managerEl.classList.add('is-album-dragging');
    if (managerPanel) managerPanel.classList.add('is-album-dragging');
    positionDraggedRow(p.lastY);
    mgr.drag.raf = win.requestAnimationFrame(dragAutoScroll);
  }

  function finishAlbumDrag(commit) {
    var d = mgr.drag;
    if (!d) { cancelPendingGrab(); return; }
    mgr.drag = null;
    var lib = findLib(mgr.libId);
    var keys = [];
    if (commit && d.list) {
      var rows = d.list.querySelectorAll('[data-lib-album-row]');
      for (var i = 0; i < rows.length; i++) keys.push(rows[i].getAttribute('data-key'));
    }
    var movedKey = d.row ? d.row.getAttribute('data-key') : null;
    if (!commit) restoreDragOrder(d);
    cleanupAlbumDrag(d);
    var queued = mgr.renderQueued;
    mgr.renderQueued = false;
    if (!commit || !lib || !keys.length) {
      if (queued) render();
      return;
    }
    var changed = keys.length !== lib.albumIds.length;
    if (!changed) {
      for (var j = 0; j < keys.length; j++) { if (keys[j] !== lib.albumIds[j]) { changed = true; break; } }
    }
    if (!changed) {
      if (queued) render();
      return;
    }
    lib.albumIds = keys;
    lib.updatedAt = now();
    writeStore();
    render(); // same view signature -> the scroll offset is restored
    notify();
    if (movedKey != null) focusAlbumRow(movedKey, 'up');
  }

  /* Cancel an in-flight drag (or a pending long press) without saving. */
  function abortAlbumDrag() {
    cancelPendingGrab();
    var d = mgr.drag;
    if (!d) return;
    mgr.drag = null;
    restoreDragOrder(d);
    cleanupAlbumDrag(d);
    if (mgr.renderQueued) { mgr.renderQueued = false; render(); }
  }

  function onManagerContextMenu(e) {
    var target = e.target;
    if (target && target.closest && target.closest('[data-lib-drag-handle]')) e.preventDefault();
  }

  function onManagerPointerDown(e) {
    if (!mgr.open || !uiReady || mgr.mode !== 'edit' || grabPending || mgr.drag) return;
    if (mgr.share && mgr.share.open) return;
    if (e.button != null && e.button !== 0) return;
    if (e.isPrimary === false) return;
    var target = e.target;
    var handle = target && target.closest ? target.closest('[data-lib-drag-handle]') : null;
    if (!handle || !mainEl || !mainEl.contains(handle)) return;
    var row = handle.closest('[data-lib-album-row]');
    var list = row ? row.parentNode : null;
    if (!row || !list) return;
    var scroller = mainEl.querySelector('.lib-main-scroll');
    /* Capture on the manager panel (stable while the dragged row moves in the
       list); capture on the handle itself is lost as soon as the row is moved
       to another slot. */
    var capture = managerPanel || managerEl || handle;
    grabPending = {
      pointerId: e.pointerId, pointerType: e.pointerType || 'mouse',
      handle: handle, capture: capture, row: row, list: list, scroller: scroller,
      startX: e.clientX, startY: e.clientY, lastY: e.clientY, timer: 0
    };
    try { capture.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    /* Mouse drags start right away; touch/pen keep the hold so scrolling the
       list does not lift a row. A mouse press that never moves still ends as a
       harmless no-op drag on release. */
    if (grabPending.pointerType === 'mouse') beginAlbumDrag();
    else grabPending.timer = win.setTimeout(beginAlbumDrag, DRAG_HOLD_MS);
    if (e.cancelable) e.preventDefault(); // no text selection / compatibility mouse events
  }

  function onDragPointerMove(e) {
    var d = mgr.drag;
    if (d) {
      if (e.pointerId !== d.pointerId) return;
      if (d.row && !d.row.isConnected) { finishAlbumDrag(false); return; }
      d.lastY = e.clientY;
      if (e.cancelable) e.preventDefault();
      positionDraggedRow(e.clientY);
      return;
    }
    var p = grabPending;
    if (!p || e.pointerId !== p.pointerId) return;
    p.lastY = e.clientY;
    var dx = e.clientX - p.startX;
    var dy = e.clientY - p.startY;
    /* Small jitter is fine; moving past the threshold before the hold timer
       fires means this is not a long press, so drop it (no drag starts). */
    if (Math.sqrt(dx * dx + dy * dy) > grabTolerance(p.pointerType)) cancelPendingGrab();
  }

  function onDragPointerUp(e) {
    var d = mgr.drag;
    if (d && e.pointerId === d.pointerId) { finishAlbumDrag(true); return; }
    var p = grabPending;
    if (p && e.pointerId === p.pointerId) cancelPendingGrab();
  }

  function onDragPointerCancel(e) {
    var d = mgr.drag;
    if (d && e.pointerId === d.pointerId) { finishAlbumDrag(false); return; }
    var p = grabPending;
    if (p && e.pointerId === p.pointerId) cancelPendingGrab();
  }

  /* Capture is held by the stable manager panel, so this only fires on a real
     capture loss (pointerup/cancel release it right after their own events,
     when the drag is already finished). An unexpected loss means we can no
     longer track the pointer: cancel and restore the original order. */
  function onDragLostCapture(e) {
    var d = mgr.drag;
    if (d && e.pointerId === d.pointerId) { finishAlbumDrag(false); return; }
    var p = grabPending;
    if (p && e.pointerId === p.pointerId) cancelPendingGrab();
  }

  function onDragWindowBlur() {
    if (mgr.drag) finishAlbumDrag(false);
    else if (grabPending) cancelPendingGrab();
  }

  function managerAlbumRemove(key) {
    if (mgr.drag) return;
    var lib = findLib(mgr.libId);
    if (!lib) return;
    var idx = lib.albumIds.indexOf(key);
    if (idx === -1) return;
    lib.albumIds.splice(idx, 1);
    lib.updatedAt = now();
    writeStore();
    render();
    notify();
    /* renderManagerMain keeps the scroll offset; move focus to the row that
       now sits at the removed position (or previous last row / search box). */
    var after = resolvedRows(findLib(mgr.libId));
    if (after.length) {
      var pick = after[Math.min(idx, after.length - 1)];
      if (pick) focusAlbumRow(pick.key, 'down');
    } else {
      var q = mainEl && mainEl.querySelector('[data-lib-album-query]');
      if (q) { try { q.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
    }
  }

  function managerAlbumMove(key, dir) {
    if (mgr.drag) return;
    var lib = findLib(mgr.libId);
    if (!lib) return;
    var idx = lib.albumIds.indexOf(key);
    if (idx === -1) return;
    var next = idx + (dir < 0 ? -1 : 1);
    if (next < 0 || next >= lib.albumIds.length) return;
    var moved = lib.albumIds.splice(idx, 1)[0];
    lib.albumIds.splice(next, 0, moved);
    lib.updatedAt = now();
    writeStore();
    render();
    notify();
    /* Keep focus on the moved row's arrow; when that arrow became disabled at
       the end of the list, fall back to the opposite arrow of the same row. */
    focusAlbumRow(key, dir < 0 ? 'up' : 'down');
  }

  /* ------------------------------------------------------- manager: lifecycle */

  function openManager() {
    if (!uiReady || !managerEl || mgr.open) return;
    ensureLoaded();
    if (!findLib(mgr.libId)) mgr.libId = store.activeId;
    mgr.open = true;
    mgr.mode = 'edit';
    mgr.viewSig = ''; // a freshly opened manager starts at the top of its pane
    mgr.renderQueued = false;
    mgr.lastFocus = doc.activeElement;
    mgr.share = { open: false, code: '', busy: false, copied: false, error: '' };
    if (!findLib(mgr.libId)) mgr.libId = store.activeId;
    syncFormFromLib();
    renderManager();
    closeBubble();
    managerEl.hidden = false;
    requestAnimationFrame(function () { if (mgr.open && managerEl) managerEl.classList.add('is-open'); });
    syncDockVisibility();
    if (managerPanel) {
      try { managerPanel.focus({ preventScroll: true }); } catch (err) { try { managerPanel.focus(); } catch (err2) { /* ignore */ } }
    }
  }

  function closeManager() {
    if (!mgr.open) return;
    abortAlbumDrag();
    mgr.renderQueued = false;
    mgr.viewSig = '';
    mgr.open = false;
    mgr.mode = 'edit';
    mgr.confirmDelete = false;
    mgr.error = '';
    mgr.notice = '';
    mgr.importBusy = false;
    mgr.importStatus = '';
    mgr.neteaseBusy = false;
    mgr.neteaseStatus = '';
    mgr.neteasePct = -1;
    mgr.share = { open: false, code: '', busy: false, copied: false, error: '' };
    mgr.albumQuery = '';
    resetAlbumSearch();
    if (managerEl) { managerEl.classList.remove('is-open'); managerEl.hidden = true; }
    syncDockVisibility();
    var last = mgr.lastFocus;
    mgr.lastFocus = null;
    if (last && typeof last.focus === 'function' && doc && doc.contains(last)) {
      try { last.focus({ preventScroll: true }); } catch (err) { try { last.focus(); } catch (err2) { /* ignore */ } }
    }
  }

  function requestCloseManager() {
    if (!mgr.open) return;
    if (mgr.share && mgr.share.open) { closeShare(); return; }
    if (mgr.mode === 'edit' && !commitManagerForm()) return;
    closeManager();
  }

  /* ------------------------------------------------------------ UI: picker */

  function buildPickerMarkup() {
    return '' +
      '<div class="lib-picker" id="libPicker" hidden>' +
        '<div class="lib-picker-backdrop" data-lib-pick-action="cancel" aria-hidden="true"></div>' +
        '<section class="lib-picker-panel" data-lib-picker-panel role="dialog" aria-modal="true" aria-labelledby="libPickerTitle" tabindex="-1">' +
          '<header class="lib-picker-head">' +
            '<div class="lib-picker-heading">' +
              '<p class="lib-kicker">ADD TO LIBRARIES</p>' +
              '<h2 class="lib-picker-title" id="libPickerTitle">添加到唱片库</h2>' +
              '<p class="lib-picker-sub" data-lib-pick-sub></p>' +
            '</div>' +
            '<button type="button" class="lib-icon-btn" data-lib-pick-action="cancel" aria-label="取消添加" title="取消">' + ICON.close + '</button>' +
          '</header>' +
          '<div class="lib-picker-list" data-lib-pick-list></div>' +
          '<p class="lib-form-error" data-lib-pick-error role="alert" hidden></p>' +
          '<footer class="lib-picker-foot">' +
            '<p class="lib-picker-hint">可以只加入其中几张；已经收录这张唱片的唱片库会显示为灰色。</p>' +
            '<div class="lib-picker-buttons">' +
              '<button type="button" class="lib-btn lib-btn--ghost" data-lib-pick-action="cancel">取消</button>' +
              '<button type="button" class="lib-btn lib-btn--primary" data-lib-pick-action="confirm">加入所选</button>' +
            '</div>' +
          '</footer>' +
        '</section>' +
      '</div>';
  }

  function renderPicker() {
    if (!pickerEl) return;
    ensureLoaded();
    var sub = pickerEl.querySelector('[data-lib-pick-sub]');
    if (sub) {
      sub.textContent = picker.albumName
        ? '《' + picker.albumName + '》' + (picker.albumArtist ? ' · ' + picker.albumArtist : '') + ' —— 选择要加入的唱片库：'
        : '选择要加入的唱片库：';
    }
    var listEl = pickerEl.querySelector('[data-lib-pick-list]');
    if (!listEl) return;
    listEl.innerHTML = store.libraries.map(function (lib) {
      var contained = picker.ids.indexOf(lib.id) !== -1;
      var full = !contained && lib.albumIds.length >= MAX_ALBUMS;
      var latest = latestAlbum(lib);
      var disabled = contained || full;
      /* Default to the shelf currently on display; the listener can tick any
         other library in the same dialog. */
      var checked = !disabled && lib.id === store.activeId;
      return '' +
        '<label class="lib-pick-item' + (contained ? ' is-in' : '') + (disabled ? ' is-disabled' : '') + '">' +
          '<input type="checkbox" class="lib-pick-check" data-lib-pick-id="' + escHtml(lib.id) + '" value="' + escHtml(lib.id) + '"' + (disabled ? ' disabled' : checked ? ' checked' : '') + '>' +
          coverHtml(latest, 120, lib.name) +
          '<span class="lib-pick-text">' +
            '<span class="lib-pick-name">' + escHtml(lib.name) + '</span>' +
            '<span class="lib-pick-sub">' + libCountText(lib) + (lib.id === store.activeId ? ' · 当前' : '') + (lib.author ? ' · ' + escHtml(lib.author) : '') + '</span>' +
          '</span>' +
          '<span class="lib-pick-state">' + (contained ? '已收录' : full ? '已满' : '未收录') + '</span>' +
        '</label>';
    }).join('');
    var errEl = pickerEl.querySelector('[data-lib-pick-error]');
    if (errEl) { errEl.textContent = picker.error || ''; errEl.hidden = !picker.error; }
  }

  function showPickerError(message) {
    picker.error = String(message || '');
    if (pickerEl) {
      var errEl = pickerEl.querySelector('[data-lib-pick-error]');
      if (errEl) { errEl.textContent = picker.error; errEl.hidden = !picker.error; }
    }
  }

  function closePicker(result) {
    if (!picker.open) return;
    var resolve = picker.resolve;
    picker.open = false;
    picker.resolve = null;
    picker.error = '';
    if (pickerEl) { pickerEl.classList.remove('is-open'); pickerEl.hidden = true; }
    syncDockVisibility();
    var last = picker.lastFocus;
    picker.lastFocus = null;
    if (last && typeof last.focus === 'function' && doc && doc.contains(last)) {
      try { last.focus({ preventScroll: true }); } catch (err) { try { last.focus(); } catch (err2) { /* ignore */ } }
    }
    if (resolve) resolve(result);
  }

  function pickerConfirm() {
    if (!picker.open || !pickerEl) return;
    var checked = [];
    var inputs = pickerEl.querySelectorAll('[data-lib-pick-id]:checked');
    for (var i = 0; i < inputs.length; i++) {
      if (!inputs[i].disabled) checked.push(inputs[i].getAttribute('data-lib-pick-id'));
    }
    if (!checked.length) { showPickerError('请至少选择一张唱片库。'); return; }
    closePicker(checked);
  }

  function defaultPickTargets(snapshot) {
    ensureLoaded();
    var ids = librariesContaining(snapshot);
    if (!ids.length) return [store.activeId];
    return [];
  }

  function pickTargets(snapshot, opts) {
    ensureLoaded();
    opts = opts || {};
    return new Promise(function (resolve) {
      var ids = librariesContaining(snapshot);
      var libs = store.libraries;
      if (!libs.length) { resolve(null); return; }
      /* A brand-new record still lets the listener pick which shelf(s) it
         should land on — auto-adding only to the active one would silently
         skip that choice. With a single library there is nothing to choose. */
      if (!ids.length && libs.length === 1) { resolve([libs[0].id]); return; }
      var allInside = libs.every(function (lib) { return ids.indexOf(lib.id) !== -1; });
      if (allInside) { resolve([]); return; }
      if (!uiReady || !pickerEl) {
        // no UI available (tests / non-DOM): fall back to adding into the active library only
        resolve(ids.indexOf(store.activeId) === -1 ? [store.activeId] : []);
        return;
      }
      if (picker.open) { resolve(null); return; }
      picker.open = true;
      picker.resolve = resolve;
      picker.ids = ids;
      picker.albumName = snapshot && typeof snapshot === 'object'
        ? String(snapshot.name || (snapshot.album && snapshot.album.name) || '') : '';
      picker.albumArtist = snapshot && typeof snapshot === 'object' ? String(snapshot.artist || '') : '';
      picker.lastFocus = doc.activeElement;
      picker.defaultId = store.activeId;
      picker.error = '';
      pickerEl.classList.remove('is-open');
      pickerEl.hidden = false;
      renderPicker();
      requestAnimationFrame(function () {
        if (!picker.open || !pickerEl) return;
        pickerEl.classList.add('is-open');
        var panel = pickerEl.querySelector('[data-lib-picker-panel]');
        var first = pickerEl.querySelector('.lib-pick-check:not(:disabled)') || panel;
        if (first && typeof first.focus === 'function') {
          try { first.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
        }
      });
      syncDockVisibility();
    });
  }

  /* ------------------------------------------------------------ UI: key/focus */

  function focusables(root) {
    if (!root || !root.querySelectorAll) return [];
    var list = root.querySelectorAll('button:not([disabled]):not([hidden]), [href], input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])');
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (el.offsetParent === null && el.getClientRects && el.getClientRects().length === 0) continue;
      if (el.closest && el.closest('[hidden]')) continue;
      out.push(el);
    }
    return out;
  }

  function trapFocus(e, root) {
    var items = focusables(root);
    if (!items.length) { e.preventDefault(); return; }
    var active = doc.activeElement;
    var idx = items.indexOf(active);
    if (e.shiftKey) {
      if (idx <= 0) { e.preventDefault(); items[items.length - 1].focus(); }
    } else if (idx === -1 || idx === items.length - 1) {
      e.preventDefault();
      items[0].focus();
    }
  }

  /**
   * Registered at script-eval time (before extras.js / sound.js add their own
   * window-capture listeners) so that, while one of our dialogs is open, stray
   * shortcuts (fullscreen, mute, search, …) never fire underneath it.
   */
  function onKeydownCapture(e) {
    if (!uiReady) return;
    var key = e.key || '';
    if (mgr.open) {
      e.stopImmediatePropagation();
      if (mgr.drag || grabPending) {
        if (key === 'Escape') { e.preventDefault(); abortAlbumDrag(); }
        return; // ignore other shortcuts while a row is being dragged
      }
      if (key === 'Escape') {
        e.preventDefault();
        if (mgr.share && mgr.share.open) closeShare();
        else requestCloseManager();
        return;
      }
      if (key === 'Tab') { trapFocus(e, mgr.share && mgr.share.open ? shareEl : managerPanel); return; }
      if (key === 'Enter' && !e.isComposing) {
        var target = e.target;
        if (target && target.matches) {
          if (target.matches('[data-lib-create-name]')) { e.preventDefault(); createFromForm(); return; }
          if (target.matches('[data-lib-netease-input]')) { e.preventDefault(); generateFromNetease(); return; }
          if (target.matches('[data-lib-import-input]')) {
            if (e.ctrlKey || e.metaKey) { e.preventDefault(); importFromForm(); }
            return;
          }
          if (target.matches('input, select')) { e.preventDefault(); return; }
        }
      }
      return;
    }
    if (picker.open) {
      e.stopImmediatePropagation();
      if (key === 'Escape') { e.preventDefault(); closePicker(null); return; }
      if (key === 'Tab') { trapFocus(e, pickerPanel); return; }
      if (key === 'Enter' && !e.isComposing) {
        var t2 = e.target;
        if (t2 && t2.closest && t2.closest('button')) return; // let the button click fire
        e.preventDefault();
        pickerConfirm();
      }
      return;
    }
    if (bubbleOpen && key === 'Escape') {
      e.stopImmediatePropagation();
      closeBubble();
    }
  }

  /* ------------------------------------------------------------ UI: events */

  function onOutsidePointerDown(e) {
    if (!bubbleOpen || !dockEl) return;
    var target = e.target;
    if (target && dockEl.contains(target)) return;
    closeBubble();
  }

  function onDockClick(e) {
    var target = e.target && e.target.closest ? e.target.closest('[data-lib-action], [data-lib-switch]') : null;
    if (!target || !dockEl || !dockEl.contains(target)) return;
    if (target.hasAttribute('data-lib-switch')) {
      e.preventDefault();
      var id = target.getAttribute('data-lib-switch');
      if (id === store.activeId) { closeBubble(); return; }
      setActiveLibrary(id);
      return;
    }
    var action = target.getAttribute('data-lib-action');
    if (action === 'prev' || action === 'next') {
      e.preventDefault();
      if (target.disabled) return;
      cycle(action === 'prev' ? -1 : 1);
    } else if (action === 'gear') {
      e.preventDefault();
      openManager();
    }
  }

  function onDockFocusOut(e) {
    var next = e.relatedTarget;
    if (next && dockEl && dockEl.contains(next)) return;
    scheduleCloseBubble(80);
    setTimeout(refreshDockReveal, 0);
  }

  function onDockFocusIn(e) {
    refreshDockReveal();
    var target = e.target;
    if (!target || !target.closest) return;
    if (target.closest('.lib-dock-gear')) openBubble();
  }

  function onDockPointerOver(e) {
    var target = e.target;
    if (target && target.closest && target.closest('.lib-dock-gear')) openBubble();
  }

  function onDockPointerOut(e) {
    var target = e.target;
    if (target && target.closest && target.closest('.lib-dock-gear')) scheduleCloseBubble(300);
  }

  function onBubblePointerEnter() { clearTimeout(bubbleCloseTimer); bubbleCloseTimer = 0; }
  function onBubblePointerLeave() {
    if (dockEl && dockEl.matches && dockEl.matches(':hover')) {
      // pointer is still on the pill area: let the next move decide
    }
    scheduleCloseBubble(260);
  }

  function onManagerClick(e) {
    var target = e.target && e.target.closest ? e.target.closest('[data-lib-mgr-action]') : null;
    if (!target || !managerEl || !managerEl.contains(target)) return;
    var action = target.getAttribute('data-lib-mgr-action');
    if (!action) return;
    switch (action) {
      case 'close': requestCloseManager(); break;
      case 'add': beginAddFlow(); break;
      case 'select': selectLibrary(target.getAttribute('data-lib-id')); break;
      case 'save': saveEdit(); break;
      case 'delete': requestDelete(); break;
      case 'delete-cancel':
        mgr.confirmDelete = false;
        renderManager();
        break;
      case 'share': requestShare(); break;
      case 'choose-create': beginCreate(); break;
      case 'choose-import': beginImport(); break;
      case 'choose-netease': beginNetease(); break;
      case 'netease-source': {
        if (mgr.neteaseBusy) return;
        var nextSource = target.getAttribute('data-source') === 'user' ? 'user' : 'playlist';
        if (nextSource !== mgr.neteaseSource) {
          mgr.neteaseSource = nextSource;
          clearManagerError();
          renderManager();
          var srcInput = mainEl && mainEl.querySelector('[data-lib-netease-input]');
          if (srcInput) { try { srcInput.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
        }
        break;
      }
      case 'netease-confirm': generateFromNetease(); break;
      case 'create-confirm': createFromForm(); break;
      case 'import-confirm': importFromForm(); break;
      case 'cancel-mode':
        if (mgr.importBusy || mgr.neteaseBusy) return;
        if (mgr.mode === 'edit' || mgr.mode === 'chooser') { switchManagerMode('edit'); }
        else { switchManagerMode('chooser'); }
        break;
      case 'album-up': managerAlbumMove(target.getAttribute('data-key'), -1); break;
      case 'album-down': managerAlbumMove(target.getAttribute('data-key'), 1); break;
      case 'album-remove': managerAlbumRemove(target.getAttribute('data-key')); break;
      case 'album-add':
        if (target.hasAttribute('data-netease-id')) managerAlbumAddOnline(target);
        else managerAlbumAdd(target.getAttribute('data-key'));
        break;
      case 'album-retry': retryAlbumSearch(); break;
      case 'share-close': closeShare(); break;
      case 'share-copy': copyShareCode(); break;
      case 'share-retry': requestShare(); break;
      default: break;
    }
  }

  function onManagerInput(e) {
    var target = e.target;
    if (!target || !target.matches) return;
    if (target.matches('[data-lib-name-input]')) {
      mgr.form.name = target.value;
      mgr.dirty = true;
      clearManagerError();
      var title = mainEl && mainEl.querySelector('[data-lib-edit-title]');
      if (title) title.textContent = cleanName(target.value) || '未命名唱片库';
    } else if (target.matches('[data-lib-author-input]')) {
      mgr.form.author = target.value;
      mgr.dirty = true;
      clearManagerError();
    } else if (target.matches('[data-lib-intro-input]')) {
      mgr.form.intro = target.value;
      mgr.dirty = true;
      clearManagerError();
    } else if (target.matches('[data-lib-tags-input]')) {
      mgr.form.tags = target.value;
      mgr.dirty = true;
      clearManagerError();
    } else if (target.matches('[data-lib-create-name]')) {
      mgr.creatingName = target.value;
      clearManagerError();
    } else if (target.matches('[data-lib-import-input]')) {
      mgr.importText = target.value;
      clearManagerError();
    } else if (target.matches('[data-lib-netease-input]')) {
      mgr.neteaseInput = target.value;
      clearManagerError();
    } else if (target.matches('[data-lib-album-query]')) {
      mgr.albumQuery = target.value;
      scheduleAlbumSearch();
    }
  }

  function onPickerClick(e) {
    var target = e.target && e.target.closest ? e.target.closest('[data-lib-pick-action]') : null;
    if (!target || !pickerEl || !pickerEl.contains(target)) return;
    var action = target.getAttribute('data-lib-pick-action');
    e.preventDefault();
    if (action === 'cancel') closePicker(null);
    else if (action === 'confirm') pickerConfirm();
  }

  function onPickerChange(e) {
    var target = e.target;
    if (!target || !target.matches || !target.matches('[data-lib-pick-id]')) return;
    if (picker.error) showPickerError('');
  }

  function bindUi() {
    dockEl.addEventListener('click', onDockClick);
    dockEl.addEventListener('focusin', onDockFocusIn);
    dockEl.addEventListener('focusout', onDockFocusOut);
    dockEl.addEventListener('pointerover', onDockPointerOver);
    dockEl.addEventListener('pointerout', onDockPointerOut);
    if (bubbleEl) {
      bubbleEl.addEventListener('pointerenter', onBubblePointerEnter);
      bubbleEl.addEventListener('pointerleave', onBubblePointerLeave);
    }
    managerEl.addEventListener('click', onManagerClick);
    managerEl.addEventListener('input', onManagerInput);
    managerEl.addEventListener('pointerdown', onManagerPointerDown);
    managerEl.addEventListener('contextmenu', onManagerContextMenu);
    managerEl.addEventListener('lostpointercapture', onDragLostCapture);
    win.addEventListener('pointermove', onDragPointerMove, { passive: false });
    win.addEventListener('pointerup', onDragPointerUp);
    win.addEventListener('pointercancel', onDragPointerCancel);
    win.addEventListener('blur', onDragWindowBlur);
    pickerEl.addEventListener('click', onPickerClick);
    pickerEl.addEventListener('change', onPickerChange);
  }

  function buildUi() {
    var wrapper = doc.createElement('div');
    wrapper.className = 'lib-ui';
    wrapper.innerHTML = buildDockMarkup() + buildManagerMarkup() + buildPickerMarkup();
    doc.body.appendChild(wrapper);
    dockEl = doc.getElementById('libDock');
    pillEl = dockEl ? dockEl.querySelector('[data-lib-pill]') : null;
    dockNameEl = dockEl ? dockEl.querySelector('[data-lib-name]') : null;
    dockCountEl = dockEl ? dockEl.querySelector('[data-lib-count]') : null;
    dockPrevBtn = dockEl ? dockEl.querySelector('.lib-dock-prev') : null;
    dockNextBtn = dockEl ? dockEl.querySelector('.lib-dock-next') : null;
    gearBtn = dockEl ? dockEl.querySelector('.lib-dock-gear') : null;
    bubbleEl = dockEl ? dockEl.querySelector('[data-lib-bubble]') : null;
    bubbleListEl = dockEl ? dockEl.querySelector('[data-lib-bubble-list]') : null;
    managerEl = doc.getElementById('libManager');
    managerPanel = managerEl ? managerEl.querySelector('[data-lib-manager-panel]') : null;
    sideListEl = managerEl ? managerEl.querySelector('[data-lib-side]') : null;
    mainEl = managerEl ? managerEl.querySelector('[data-lib-main]') : null;
    shareEl = managerEl ? managerEl.querySelector('[data-lib-share]') : null;
    pickerEl = doc.getElementById('libPicker');
    pickerPanel = pickerEl ? pickerEl.querySelector('[data-lib-picker-panel]') : null;
  }

  /* --------------------------------------------------------- dock visibility */

  function overlaysOpen() {
    if (!doc) return false;
    var dialogs = doc.querySelectorAll('[role="dialog"][aria-modal="true"]');
    for (var d = 0; d < dialogs.length; d++) {
      var dl = dialogs[d];
      if (!dl.getClientRects || !dl.getClientRects().length) continue;
      var cs = win.getComputedStyle ? win.getComputedStyle(dl) : null;
      if (cs && (cs.visibility === 'hidden' || cs.display === 'none')) continue;
      return true;
    }
    var ids = ['inspectLayer', 'playerLayer', 'loginLayer', 'recAdminLayer'];
    for (var i = 0; i < ids.length; i++) {
      var el = doc.getElementById(ids[i]);
      if (el && !el.hidden) return true;
    }
    var search = doc.getElementById('searchLayer');
    if (search && search.classList && search.classList.contains('is-open')) return true;
    return false;
  }

  function sceneAllowsDock() {
    if (!appEl) return false;
    if (appEl.dataset.boot !== 'ready') return false;
    var scene = appEl.dataset.scene;
    if (scene !== 'shelf' && scene !== 'wall') return false;
    if (overlaysOpen()) return false;
    return true;
  }

  function syncDockVisibility() {
    if (!uiReady || !dockEl) return;
    var show = sceneAllowsDock() && !mgr.open && !picker.open;
    if (show) {
      if (dockEl.hidden) {
        dockEl.hidden = false;
        renderDock();
      }
      refreshDockReveal();
    } else {
      if (bubbleOpen) {
        bubbleOpen = false;
        clearTimeout(bubbleHideTimer);
        bubbleHideTimer = 0;
        if (bubbleEl) { bubbleEl.classList.remove('is-visible'); bubbleEl.hidden = true; }
        if (gearBtn) gearBtn.setAttribute('aria-expanded', 'false');
      }
      if (!dockEl.hidden) {
        dockEl.classList.remove('is-visible');
        dockEl.hidden = true;
      }
      resetHalo();
    }
  }

  var observer = null;
  var syncQueued = false;

  function queueSync() {
    if (syncQueued) return;
    syncQueued = true;
    var runner = function () {
      syncQueued = false;
      syncDockVisibility();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(runner);
    else setTimeout(runner, 16);
  }

  function observeHost() {
    if (typeof MutationObserver !== 'function' || !appEl) return;
    observer = new MutationObserver(queueSync);
    observer.observe(appEl, { attributes: true, attributeFilter: ['data-scene', 'data-boot', 'class'] });
    ['inspectLayer', 'playerLayer', 'loginLayer', 'recAdminLayer', 'searchLayer'].forEach(function (id) {
      var el = doc.getElementById(id);
      if (el) observer.observe(el, { attributes: true, attributeFilter: ['class', 'hidden'] });
    });
  }

  /* -------------------------------------------------------------------- init */

  function init(opts) {
    if (opts && typeof opts === 'object' && typeof opts.refresh === 'function') host.refresh = opts.refresh;
    loadStore();
    if (uiReady) { refresh(); return API; }
    if (typeof document === 'undefined' || !document.body) return API;
    doc = document;
    appEl = doc.getElementById('app');
    if (!appEl) return API;
    buildUi();
    if (!dockEl || !managerEl || !pickerEl) return API;
    bindUi();
    uiReady = true;
    observeHost();
    win.addEventListener('pointermove', onHaloPointerMove, { passive: true });
    win.addEventListener('pointerdown', onOutsidePointerDown, true);
    win.addEventListener('resize', function () { resetHalo(); }, { passive: true });
    doc.addEventListener('pointerleave', resetHalo);
    refresh();
    return API;
  }

  /* -------------------------------------------------------------------- API */

  var API = {
    version: VERSION,
    storageKey: STORE_KEY,
    sharePrefix: CODE_PREFIX,
    maxLibraries: MAX_LIBRARIES,
    maxAlbums: MAX_ALBUMS,

    init: init,
    refresh: refresh,
    applyFilter: applyFilter,
    isStoreLoaded: isStoreLoaded,
    activeAlbumOrder: activeAlbumOrder,
    sortCurated: sortCurated,

    isInLibrary: isInLibrary,
    isInAnyLibrary: isInAnyLibrary,
    isInActiveLibrary: isInActiveLibrary,
    inLibrary: isInActiveLibrary,
    libraryIdsForAlbum: libraryIdsForAlbum,

    addAlbumToLibraries: addAlbumToLibraries,
    removeAlbumFromLibraries: removeAlbumFromLibraries,
    removeAlbumEverywhere: removeAlbumEverywhere,
    ensureInActive: ensureInActive,
    pickTargets: pickTargets,

    createLibrary: createLibrary,
    updateLibrary: updateLibrary,
    deleteLibrary: deleteLibrary,
    setActiveLibrary: setActiveLibrary,
    cycle: cycle,
    activeId: activeId,
    libraryName: libraryName,
    listLibraries: listLibraries,
    listLibraryIds: listLibraryIds,
    getActive: function () {
      ensureLoaded();
      var lib = activeLibrary();
      return lib ? { id: lib.id, name: lib.name } : null;
    },

    encodeShare: encodeShare,
    decodeShare: decodeShare,
    shareCodeForLibrary: shareCodeForLibrary,
    importShareCode: importShareCode,

    openManager: openManager,
    openPicker: function (snapshot) {
      ensureLoaded();
      var ids = librariesContaining(snapshot);
      if (!ids.length) return Promise.resolve([store.activeId]);
      if (store.libraries.every(function (lib) { return ids.indexOf(lib.id) !== -1; })) return Promise.resolve([]);
      return pickTargets(snapshot);
    },

    /* internals exposed for tests / debugging */
    __test: {
      loadStore: function (force) {
        if (force) { loaded = false; }
        loadStore();
        return API;
      },
      store: function () { ensureLoaded(); return store; },
      libContains: libContains,
      albumKeyFor: albumKeyFor,
      albumKeysFor: albumKeysFor,
      sanitizeLibrary: sanitizeLibrary,
      parseTags: parseTags,
      cleanName: cleanName,
      cleanAuthor: cleanAuthor,
      parseNeteaseId: parseNeteaseId,
      neteaseErrorMessage: neteaseErrorMessage,
      fetchNeteaseAlbumDetails: fetchNeteaseAlbumDetails,
      fetchNeteaseAlbumBatch: fetchNeteaseAlbumBatch,
      checksum: checksum,
      sharePayload: sharePayload,
      encodeShareBinary: encodeShareBinary,
      decodeShareBinary: decodeShareBinary,
      decodeShareObject: decodeShareObject,
      resolveAlbums: resolveAlbums,
      latestAlbum: latestAlbum,
      uniqueName: uniqueName,
      findAlbumInAll: findAlbumInAll,
      setStoreRaw: function (raw) {
        loaded = false;
        if (raw == null) { try { win.localStorage.removeItem(STORE_KEY); } catch (err) { /* ignore */ } }
        else { safeSet(STORE_KEY, JSON.stringify(raw)); }
        loadStore();
        render();
        return store;
      }
    }
  };

  win.EchosLibraries = API;
  win.addEventListener('keydown', onKeydownCapture, true);
})();
