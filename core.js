/* ==========================================================================
   ECHOS — core.js
   Shared state, DOM references, data access, audio resolution and helpers.
   Loaded as a classic script before app.js. Everything here is intentionally
   plain and synchronous except for the network loaders.
   ========================================================================== */
'use strict';

  const PAL = window.EchosPalette || null;
  const STORAGE_KEY = 'echos.v2';
  const LEGACY_KEY = 'echos.v1';
  /* 1.1.2 batch 3 「清除信息缓存」: per-album artSeed + palette overrides */
  const INFO_KEY = STORAGE_KEY + '.info';
  /* 1.1.2 batch 6: local search history (JSON string array, newest first).
     「清除信息缓存」 also drops this key; resetSite() already covers all echos.*. */
  const SEARCH_HISTORY_KEY = STORAGE_KEY + '.searchHistory';
  /* 1.1.2 batch 7: "默认预设已全部隐藏" marker written by app.js clearSearchHistory
     (value '1'); the key being absent means the default presets are visible again.
     「清除信息缓存」 drops it together with the search history so both the history
     and the hidden-preset state are reset. */
  const SEARCH_PRESETS_HIDDEN_KEY = STORAGE_KEY + '.searchPresetsHidden';
  const IS_FILE = location.protocol === 'file:';
  /* The standalone build is marked in its <head>. Treat it as remote-capable
     no matter how it is opened: file://, an HTTP preview, a chat app's
     sandboxed viewer or a static host. Otherwise a recipient who opens the
     shared HTML over HTTP would be stuck with the local-service error. */
  const IS_STANDALONE = !!(document.querySelector && document.querySelector('meta[name="echos-standalone"]'));
  /* A standalone build served over HTTP(S) is a published page: it must always
     use the online services and never probe or fall back to the developer's
     local Echos service. A standalone file opened straight from disk (file://)
     keeps the local-first behaviour so it can still use the local service for
     login and full audio when one is running. */
  const PUBLISHED_STANDALONE = IS_STANDALONE && !IS_FILE;
  const REMOTE_CAPABLE = IS_FILE || IS_STANDALONE;
  /* Development page (multi-file, served by the local Echos server) defaults
     to the local service. Append ?mode=online to the dev URL (or use the
     header's data-source switch) to view the online data instead; the
     published standalone page ignores the parameter. */
  const DEV_ONLINE = !REMOTE_CAPABLE && (function () {
    try {
      const params = new URLSearchParams(location.search);
      return params.get('mode') === 'online' || params.get('online') === '1';
    } catch (err) { return false; }
  })();
  const LOCAL_API_BASE = 'http://127.0.0.1:4173';
  const API_BASE = REMOTE_CAPABLE ? LOCAL_API_BASE : '';
  /* Optional serverless login backend (Netlify Functions / equivalent). When it is
     present, online mode can do NetEase QR login without a local Echos server.
     The backend is stateless; the encrypted session token stays in this browser. */
  const ONLINE_API_BASE = (function () {
    var meta = document.querySelector && document.querySelector('meta[name="echos-online-api"]');
    return meta ? String(meta.getAttribute('content') || '').trim().replace(/\/+$/, '') : '';
  })();
  const ONLINE_NETEASE_AUTH_KEY = STORAGE_KEY + '.netease.auth';
  const DEFAULT_TITLE = '回声 Echos';
  const SORTS = ['curated', 'recent', 'year', 'title', 'artist'];
  const SORT_LABELS = { curated: 'Curated', recent: 'Recent', year: 'Year', title: 'Title', artist: 'Artist' };
  const LAYOUTS = ['front', 'side', 'ring'];
  const LAYOUT_LABELS = { front: 'Front', side: 'Sides', ring: 'Halo' };
  const collator = new Intl.Collator(['zh-Hans-CN', 'en'], { numeric: true, sensitivity: 'base' });
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const touchQuery = window.matchMedia('(hover: none), (pointer: coarse)');

  /* --------------------------------------------------------------------------
     tiny utilities
     -------------------------------------------------------------------------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function byId(id) { return document.getElementById(id); }
  function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function pad3(n) { return String(n).padStart(3, '0'); }
  function wait(ms) { return new Promise(function (resolve) { window.setTimeout(resolve, ms); }); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function letterOf(name) {
    const s = String(name || '').trim();
    if (!s) return '♪';
    const m = s.match(/[A-Za-z0-9\u00C0-\u024F]/);
    return (m ? m[0] : s.charAt(0)).toUpperCase();
  }
  function fmtTime(seconds) {
    let s = Number(seconds);
    if (!isFinite(s) || s < 0) s = 0;
    s = Math.floor(s);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m + ':' + pad2(r);
  }
  function fmtLongTime(seconds) {
    let s = Math.max(0, Number(seconds) || 0);
    const m = Math.round(s / 60);
    return m + ' min';
  }
  function fmtDuration(ms, fallback) {
    const s = Math.round((Number(ms) || 0) / 1000);
    if (!s) return fallback || '—';
    return fmtTime(s);
  }
  function fmtYear(y) { return y ? String(y) : '—'; }

  /* --------------------------------------------------------------------------
     inline icon set (stroke icons inherit currentColor from CSS)
     -------------------------------------------------------------------------- */
  function svg(inner, cls) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"' + (cls ? ' class="' + cls + '"' : '') + '>' + inner + '</svg>';
  }
  const ICON = {
    play: svg('<path d="M8.3 5.1v13.8L19.4 12Z" fill="currentColor" stroke="none"/>'),
    pause: svg('<rect x="7" y="5.1" width="3.6" height="13.8" rx="1" fill="currentColor" stroke="none"/><rect x="13.4" y="5.1" width="3.6" height="13.8" rx="1" fill="currentColor" stroke="none"/>'),
    spinner: svg('<path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1"/>', 'icon-spin'),
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    check: svg('<path d="m5 12.6 4.4 4.4L19 6.8"/>'),
    undo: svg('<path d="M9.6 7 4.6 12l5 5"/><path d="M4.6 12H14a5 5 0 0 1 5 5v1"/>'),
    info: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 11.2v5.2"/><circle cx="12" cy="8" r=".7" fill="currentColor" stroke="none"/>'),
    trash: svg('<path d="M4.5 7h15M9.6 7V5h4.8v2M7 7l.8 11.6h8.4L17 7M10.2 10.6v5M13.8 10.6v5"/>'),
    arrow: svg('<path d="M5 12h13M13 6.5l5.5 5.5L13 17.5"/>'),
    close: svg('<path d="m6 6 12 12M18 6 6 18"/>'),
    restore: svg('<path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4.6V9.4h4.8"/>'),
    lidOpen: svg('<path d="M4 11h16v8.4H4z"/><path d="M4 11l3-6.2h13.4L17 11"/><path d="M7.2 15.2h9.6"/>'),
    lidClose: svg('<rect x="4" y="7.6" width="16" height="11.6" rx="1.2"/><path d="M4 12.2h16"/><path d="M8 7.6V6.2h8v1.4"/>'),
    disc: svg('<circle cx="12" cy="12" r="8.6"/><circle cx="12" cy="12" r="2.4"/><path d="M12 3.4a8.6 8.6 0 0 1 8.6 8.6" opacity=".5"/><path d="M12 20.6A8.6 8.6 0 0 1 3.4 12" opacity=".35"/>'),
    putaway: svg('<path d="M12 4v11.2M7.4 11.2 12 15.8l4.6-4.6"/><path d="M4.6 19.6h14.8"/>'),
    auto: svg('<path d="M5 6.6 10.4 12 5 17.4M12.4 6.6 17.8 12l-5.4 5.4"/>'),
    volume: svg('<path d="M4 9.5h3.4L12 6v12l-4.6-3.5H4z"/><path d="M15.2 9.2a4 4 0 0 1 0 5.6"/><path d="M17.8 6.8a7.4 7.4 0 0 1 0 10.4"/>'),
    mute: svg('<path d="M4 9.5h3.4L12 6v12l-4.6-3.5H4z"/><path d="m16 9.6 5 5M21 9.6l-5 5"/>'),
    home: svg('<path d="M4.5 11 12 4.5 19.5 11"/><path d="M6.5 9.8V19.5h11V9.8"/>'),
    step: svg('<path d="M5 6.5 10.5 12 5 17.5"/><path d="M12.5 6.5 18 12l-5.5 5.5"/>'),
    return: svg('<path d="M4.5 12h14M12.5 6l6 6-6 6"/>'),
    front: svg('<rect x="6" y="4" width="12" height="16" rx="1.2"/><path d="M6 9h12"/>'),
    side: svg('<path d="M9 4.5h3.5v15H9zM13 6l3.5-1.5v15L13 18"/><path d="M9 4.5 12.5 6M9 19.5 12.5 18"/>'),
    halo: svg('<circle cx="12" cy="12" r="7.2"/><circle cx="12" cy="12" r="2.2"/><path d="M12 4.8v2M12 17.2v2M4.8 12h2M17.2 12h2"/>')
  };

  /* --------------------------------------------------------------------------
     DOM references
     -------------------------------------------------------------------------- */
  const dom = {
    app: byId('app'),
    stage: byId('stage'),
    loader: byId('loader'),
    loaderError: byId('loaderError'),
    loaderErrorText: byId('loaderErrorText'),
    loaderRetry: byId('loaderRetry'),
    ambientA: byId('ambientA'), ambientB: byId('ambientB'), ambientC: byId('ambientC'),
    ambientCover: byId('ambientCover'), ambientCoverImg: byId('ambientCoverImg'),

    topbar: byId('topbar'),
    brandHome: byId('brandHome'),
    viewBtns: $$('.seg-btn[data-view]'),
    sortBtn: byId('sortBtn'), sortLabel: byId('sortLabel'), sortMenu: byId('sortMenu'),
    sortItems: $$('#sortMenu [data-sort]'),
    layoutBtn: byId('layoutBtn'), layoutLabel: byId('layoutLabel'), layoutMenu: byId('layoutMenu'),
    layoutItems: $$('#layoutMenu [data-layout]'),
    searchBtn: byId('searchBtn'), themeBtn: byId('themeBtn'),
    accountBtn: byId('accountBtn'), accountLabel: byId('accountLabel'),

    shelfScene: byId('shelfScene'), shelf: byId('shelf'),
    shelfEmpty: byId('shelfEmpty'), emptySearchBtn: byId('emptySearchBtn'), emptyRestoreBtn: byId('emptyRestoreBtn'),
    hoverCard: byId('hoverCard'), hoverKicker: byId('hoverKicker'), hoverTitle: byId('hoverTitle'),
    hoverSub: byId('hoverSub'), hoverDots: byId('hoverDots'), hoverPalName: byId('hoverPalName'),

    wallScene: byId('wallScene'), wall: byId('wall'), wallEmpty: byId('wallEmpty'),
    wallSearchBtn: byId('wallSearchBtn'), wallRestoreBtn: byId('wallRestoreBtn'),

    inspectLayer: byId('inspectLayer'), inspectRig: byId('inspectRig'), inspectRigInner: byId('inspectRigInner'),

    playerLayer: byId('playerLayer'), deck: byId('deck'), deckTilt: byId('deckTilt'), deckDisc: byId('deckDisc'),
    deckArm: byId('deckArm'), deckLed: byId('deckLed'), deckState: byId('deckState'),
    deckTrack: byId('deckTrack'),

    infoPanel: byId('infoPanel'), panelInner: byId('panelInner'), panelDot: byId('panelDot'),
    panelKicker: byId('panelKicker'), panelTitle: byId('panelTitle'), panelArtist: byId('panelArtist'),
    panelCatalog: byId('panelCatalog'), panelGhost: byId('panelGhost'),
    panelYear: byId('panelYear'), panelSwatches: byId('panelSwatches'), panelPalette: byId('panelPalette'),
    panelDesc: byId('panelDesc'), panelTracks: byId('panelTracks'), nowTitle: byId('nowTitle'),
    nowIndex: byId('nowIndex'), progress: byId('progress'), progressFill: byId('progressFill'),
    progressKnob: byId('progressKnob'), timeCurrent: byId('timeCurrent'), timeTotal: byId('timeTotal'),
    prevBtn: byId('prevBtn'), playBtn: byId('playBtn'), playBtnIco: byId('playBtnIco'),
    nextBtn: byId('nextBtn'), muteBtn: byId('muteBtn'), muteIco: byId('muteIco'), volume: byId('volume'),
    returnBtn: byId('returnBtn'), packAllBtn: byId('packAllBtn'),
    recLibraryBtn: byId('recLibraryBtn'), recLibraryBtnLabel: byId('recLibraryBtnLabel'),

    firstHint: byId('firstHint'), returnPrompt: byId('returnPrompt'),
    loginLayer: byId('loginLayer'), loginQr: byId('loginQr'), loginStatus: byId('loginStatus'),
    loginRefresh: byId('loginRefresh'), loginQrExpired: byId('loginQrExpired'),
    loginUser: byId('loginUser'), loginAvatar: byId('loginAvatar'), loginName: byId('loginName'),
    loginMeta: byId('loginMeta'), logoutBtn: byId('logoutBtn'), loginTitle: byId('loginTitle'),
    dock: byId('dock'), dockInner: byId('dockInner'), dockKicker: byId('dockKicker'),
    dockStepLabel: byId('dockStepLabel'), dockActions: byId('dockActions'),

    searchLayer: byId('searchLayer'), searchPanel: $('.search-panel'),
    searchForm: byId('searchForm'), searchInput: byId('searchInput'), searchSubmit: byId('searchSubmit'),
    searchSuggest: byId('searchSuggest'), searchStatus: byId('searchStatus'), searchStatusText: byId('searchStatusText'),
    searchResults: byId('searchResults'),

    snowParticles: byId('snowParticles'),
    recStarBtn: byId('recStarBtn'), recNotice: byId('recNotice'), recParticles: byId('recParticles'),
    recEmptyLayer: byId('recEmptyLayer'), recEmptyHome: byId('recEmptyHome'), recEmptyAdmin: byId('recEmptyAdmin'),
    recRail: byId('recRail'), recRailTab: byId('recRailTab'), recRailPanel: byId('recRailPanel'),
    recAdminGear: byId('recAdminGear'), recRailList: byId('recRailList'),
    recAdminLayer: byId('recAdminLayer'), recAdminGrid: byId('recAdminGrid'), recAdminList: byId('recAdminList'),
    recForm: byId('recForm'), recFormTitle: byId('recFormTitle'), recFormSearch: byId('recFormSearch'),
    recFormSearchBtn: byId('recFormSearchBtn'), recFormResults: byId('recFormResults'),
    recFormPicked: byId('recFormPicked'), recFormReason: byId('recFormReason'), recFormDate: byId('recFormDate'),
    recFormTime: byId('recFormTime'),
    recFormCatalog: byId('recFormCatalog'), recFormNote: byId('recFormNote'), recFormError: byId('recFormError'),
    recFormSubmit: byId('recFormSubmit'), recFormBack: byId('recFormBack'), recFormCancel: byId('recFormCancel'),

    toastStack: byId('toastStack'), liveRegion: byId('liveRegion'),
    audio: byId('audio'), flyLayer: byId('flyLayer')
  };
  if (dom.searchSubmit) dom.searchSubmitText = dom.searchSubmit.querySelector('.search-submit-text');
  if (dom.panelInner) dom.panelRest = [dom.panelTitle, dom.panelArtist, dom.panelYear, dom.panelSwatches, dom.panelPalette, dom.panelDesc, dom.panelTracks];

  /* --------------------------------------------------------------------------
     state + shared globals (declared once, used by app.js as well)
     -------------------------------------------------------------------------- */
  const state = {
    theme: document.documentElement.dataset.theme === 'night' ? 'night' : 'day',
    sort: 'curated',
    layout: 'front',
    view: 'shelf',
    volume: 0.8,
    muted: false,
    /* 1.1.2/1.1.3: when a disc finishes (or the listener skips across a disc
       boundary) automatically move the next disc onto the deck; off by default */
    autoChangeDisc: false
  };

  let seedAlbums = [];
  const seedById = new Map();
  let removedSeeds = new Set();
  let customRaw = [];
  let customAlbums = [];
  let catalog = [];
  /* every shelf record regardless of the active library (libraries.js filters it) */
  let allCatalog = [];
  /* Recommendation snapshots are not part of the user's library. They are kept
     in a separate lookup so a recommended album can be inspected/played without
     being added to the shelf or persisted in customAlbums. */
  const recommendationAlbums = new Map();

  let booted = false;
  let chromeIntroTimer = 0;
  let scene = 'shelf';
  let entranceDone = false;
  let hintTimer = 0;
  let busy = false;

  let shelfSlots = [];
  let shelfMetrics = null;
  let shelfEntranceToken = 0;
  let parallaxRaf = 0;
  let hoveredId = null;
  let hoverHideTimer = 0;
  let activeSlot = null;
  let pointerDown = null;
  let suppressClickUntil = 0;

  let pointer = { x: 0, y: 0, tx: 0, ty: 0, nx: 0, ny: 0, active: false };

  const inspect = {
    albumId: null, origin: 'shelf', open: false, rx: -4, ry: -14, rz: 0,
    locked: false,
    /* 1.1.2/1.1.3 multi-disc state: page = 0-based spread page (discs 2p+1 /
       2p+2), selectedDisc = disc whose face is shown. */
    page: 0, selectedDisc: 1,
    /* while a disc flies home the stage keeps the deck layout so the tray target
       does not move underneath the flight; released only after the disc lands */
    holdStage: false
  };
  let inspectDrag = null;
  let discDrag = null;
  let deckDrag = null;
  let deckDiscDrag = null;
  let lidClosing = false;
  let lidTimer = 0;
  let layoutAnimTimer = 0;
  let returnSeq = 0;

  const packing = { active: false, step: 0, auto: false, busy: false };

  const player = {
    albumId: null, trackIndex: 0, disc: 1, state: 'eject', isPlaying: false, loading: false,
    engine: 'none', deckActive: false, discOnDeck: false, gen: 0, clockBase: 0,
    clockStart: 0, duration: 0, ready: false, source: '', skipSources: [], error: '',
    preview: false, deckRx: 16, deckRy: -18
  };

  let draggingProgress = false;
  let tickRaf = 0;
  let dockSpecKey = '';
  let lastVolume = 0.8;

  let searchOpen = false;
  let searchCloseTimer = 0;
  let searchSeq = 0;
  let searchAc = null;
  let lastQuery = '';
  let lastResults = [];
  let addBusy = false;
  let searchOpener = null;

  /* --------------------------------------------------------------------------
     storage
     -------------------------------------------------------------------------- */
  function readStore(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      return obj && typeof obj === 'object' ? obj : null;
    } catch (err) { return null; }
  }

  function loadStoredState() {
    loadInfoCache();
    const stored = readStore(STORAGE_KEY);
    const legacy = stored ? null : readStore(LEGACY_KEY);
    const src = stored || legacy || {};
    state.sort = SORTS.includes(src.sort) ? src.sort : 'curated';
    state.layout = LAYOUTS.includes(src.layout) ? src.layout : 'front';
    state.volume = clamp(typeof src.volume === 'number' && isFinite(src.volume) ? src.volume : 0.8, 0, 1);
    state.muted = !!src.muted;
    state.autoChangeDisc = src.autoChangeDisc === true;
    state.view = 'shelf';
    removedSeeds = new Set(Array.isArray(src.removedSeeds) ? src.removedSeeds.map(String) : []);
    customRaw = [];
    if (Array.isArray(src.customAlbums)) customRaw = src.customAlbums.slice();
  }

  function serializeAlbum(a) {
    return {
      id: a.id, neteaseId: a.neteaseId, isSeed: false, catalog: a.catalog, addedAt: a.addedAt,
      name: a.name, shortName: a.shortName, artist: a.artist, artists: a.artists,
      releaseYear: a.releaseYear, releaseDate: a.releaseDate, cover: a.cover,
      company: a.company, description: a.description, tags: a.tags, tracks: a.tracks,
      palette: a.palette, focal: a.focal
    };
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        version: 2, theme: state.theme, sort: state.sort, layout: state.layout, volume: state.volume, muted: state.muted,
        autoChangeDisc: state.autoChangeDisc === true,
        removedSeeds: Array.from(removedSeeds), customAlbums: customAlbums.map(serializeAlbum)
      }));
    } catch (err) { /* storage can be full or blocked — the session still works */ }
  }

  /* --------------------------------------------------------------------------
     album info cache (echos.v2.info) — 1.1.2 batch 3 「清除信息缓存」
     Written by window.EchosInfo.refresh(): a per-album random artSeed plus a
     palette override re-extracted from the cover with a salted pick. The base
     seed / custom album records are never modified: overrides are merged onto
     the album views produced by buildCatalog()/getAlbum(), so clear() falls
     back to the default palette + artSeed without touching saved library data.
     -------------------------------------------------------------------------- */
  let infoCache = null;
  let libraryLoaded = false;

  function readInfoCache() {
    const raw = readStore(INFO_KEY);
    if (raw && raw.version === 1 && raw.albums && typeof raw.albums === 'object' && !Array.isArray(raw.albums)) {
      return { version: 1, albums: raw.albums };
    }
    return { version: 1, albums: {} };
  }

  function loadInfoCache() {
    infoCache = readInfoCache();
    return infoCache;
  }

  function infoEntryFor(albumId) {
    if (!infoCache) infoCache = readInfoCache();
    const albums = infoCache && infoCache.albums;
    const entry = albums ? albums[String(albumId)] : null;
    return entry && typeof entry === 'object' ? entry : null;
  }

  /* Override-merged shallow copy of an album (base record stays untouched). */
  function applyAlbumInfo(album) {
    if (!album || album.id == null) return album;
    const info = infoEntryFor(album.id);
    if (!info) return album;
    const out = Object.assign({}, album);
    const seed = Number(info.artSeed);
    if (isFinite(seed) && seed >= 0) out.artSeed = Math.floor(seed) >>> 0;
    if (info.palette && typeof info.palette === 'object') out.palette = makePalette(info.palette, album.name);
    return out;
  }

  function randomUint32() {
    try {
      const c = window.crypto || (typeof crypto !== 'undefined' ? crypto : null);
      if (c && typeof c.getRandomValues === 'function') {
        const buf = new Uint32Array(1);
        c.getRandomValues(buf);
        return buf[0] >>> 0;
      }
    } catch (err) { /* fall through to Math.random */ }
    return Math.floor(Math.random() * 0x100000000) >>> 0;
  }

  /* Albums eligible for info overrides: active seeds + custom albums, deduped. */
  function infoEligibleAlbums() {
    const list = [];
    const seen = new Set();
    seedAlbums.forEach(function (a) {
      if (!a || removedSeeds.has(a.id) || seen.has(a.id)) return;
      seen.add(a.id); list.push(a);
    });
    customAlbums.forEach(function (a) {
      if (!a || seen.has(a.id)) return;
      seen.add(a.id); list.push(a);
    });
    return list;
  }

  /* Cover URL for palette extraction: relative bundled covers load directly
     (coverUrl), remote sleeves go through the same proxy as the UI. */
  function infoCoverUrl(album) {
    const c = album && album.cover ? String(album.cover) : '';
    if (!c) return '';
    return coverUrl(album, 600);
  }

  /* Re-roll artSeed + paletteSalt for every active seed / custom album and
     re-extract the palette from the sleeve with that salt. Resolves only after
     echos.v2.info + echos.v2 state are persisted (safe to reload on resolve).
     Palette extraction failures keep the previous colours (seed/salt still
     refresh) and are counted in `failed`; the promise rejects only when the
     library is not loaded or the info cache cannot be written. */
  async function refreshInfo(options) {
    options = options || {};
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const notify = function (done, total, current, failedCount) {
      if (!onProgress) return;
      try {
        onProgress({ done: done, total: total, current: current || '', failed: failedCount || 0 });
      } catch (err) { /* a progress listener must never break the refresh */ }
    };
    if (!libraryLoaded) throw new Error('专辑数据尚未加载，请稍后再试。');
    const albums = infoEligibleAlbums();
    const total = albums.length;
    const paletteApi = window.EchosPalette || PAL;
    const currentInfo = readInfoCache();
    const nextAlbums = Object.assign({}, currentInfo.albums);
    let failedCount = 0;
    let done = 0;
    let cursor = 0;
    notify(0, total, '', 0);
    const runAlbum = async function (album) {
      const artSeed = randomUint32();
      const paletteSalt = randomUint32();
      let palette = null;
      try {
        if (paletteApi && typeof paletteApi.extractFromUrl === 'function') {
          const url = infoCoverUrl(album);
          if (url) {
            const found = await paletteApi.extractFromUrl(url, 5500, paletteSalt);
            if (found && typeof found === 'object') {
              palette = typeof paletteApi.normalizePalette === 'function'
                ? paletteApi.normalizePalette(found, album.name)
                : found;
            }
          }
        }
      } catch (err) { palette = null; }
      if (!palette) {
        /* Extraction failed (offline / CORS / timeout): keep the album's
           current colours (previous override if any, else the base palette)
           and still refresh artSeed + salt so the inner art changes. */
        failedCount += 1;
        const prev = nextAlbums[album.id];
        palette = makePalette(prev && prev.palette ? prev.palette : album.palette, album.name);
      }
      nextAlbums[album.id] = { artSeed: artSeed, paletteSalt: paletteSalt, palette: palette };
      done += 1;
      notify(done, total, album.name, failedCount);
    };
    const worker = async function () {
      while (cursor < albums.length) {
        const album = albums[cursor];
        cursor += 1;
        await runAlbum(album);
      }
    };
    const workers = [];
    for (let w = 0; w < Math.min(3, total); w++) workers.push(worker());
    await Promise.all(workers);
    const next = { version: 1, albums: nextAlbums };
    try {
      localStorage.setItem(INFO_KEY, JSON.stringify(next));
    } catch (err) {
      throw new Error('无法写入本地缓存，刷新失败。');
    }
    /* 1.1.2 batch 7: a successful 「清除信息缓存」 also clears the local search
       history and the "presets hidden" marker, so opening search afterwards shows
       neither the old history nor a preset-less list. Done only after the info
       cache was written: a failed refresh leaves search data untouched. */
    try { localStorage.removeItem(SEARCH_HISTORY_KEY); } catch (err) { /* ignore */ }
    try { localStorage.removeItem(SEARCH_PRESETS_HIDDEN_KEY); } catch (err) { /* ignore */ }
    infoCache = next;
    saveState();
    buildCatalog();
    return { ok: true, count: done, failed: failedCount };
  }

  /* Older bulk imports (playlists / a user's collected albums) were saved
     without a sleeve palette, so their records carry a title-hashed fallback
     (source === 'fallback') that has nothing to do with the cover art. Repair
     those in the background: extract the real colours from the sleeve once,
     persist them on the album record, and patch any fallback that a cached
     info override may still be imposing. New imports extract directly, so
     this only ever does work for libraries saved by earlier versions. */
  let paletteRepairInFlight = null;
  async function repairFallbackPalettes(options) {
    options = options || {};
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    if (!libraryLoaded) return { repaired: 0, failed: 0, total: 0, skipped: true };
    if (paletteRepairInFlight) return paletteRepairInFlight;
    const paletteApi = window.EchosPalette || PAL;
    if (!paletteApi || typeof paletteApi.extractFromUrl !== 'function') {
      return { repaired: 0, failed: 0, total: 0 };
    }
    paletteRepairInFlight = (async function () {
      const currentInfo = readInfoCache();
      infoCache = currentInfo;
      const infoAlbums = Object.assign({}, currentInfo.albums || {});
      const targets = [];
      customAlbums.forEach(function (album) {
        if (!album || album.id == null) return;
        const info = infoAlbums[String(album.id)];
        const infoPalette = info && info.palette && typeof info.palette === 'object' ? info.palette : null;
        const basePalette = album.palette && typeof album.palette === 'object' ? album.palette : null;
        const baseFallback = !basePalette || basePalette.source === 'fallback';
        const infoFallback = !!(infoPalette && infoPalette.source === 'fallback');
        if (!baseFallback && !infoFallback) return;
        targets.push({ album: album, baseFallback: baseFallback, info: info || null, infoFallback: infoFallback });
      });
      const total = targets.length;
      if (!total) return { repaired: 0, failed: 0, total: 0 };
      let repaired = 0;
      let failed = 0;
      let done = 0;
      let cursor = 0;
      let infoDirty = false;
      const notify = function (album) {
        done += 1;
        if (!onProgress) return;
        try { onProgress({ done: done, total: total, current: album && album.name ? album.name : '' }); } catch (err) { /* ignore */ }
      };
      const runTarget = async function (target) {
        const album = target.album;
        let resolved = null;
        if (target.baseFallback) {
          try {
            const url = infoCoverUrl(album);
            if (url) {
              const found = await paletteApi.extractFromUrl(url, 4200);
              if (found && typeof found === 'object') {
                const normalized = typeof paletteApi.normalizePalette === 'function'
                  ? paletteApi.normalizePalette(found, album.name)
                  : found;
                if (normalized && normalized.source === 'cover') resolved = normalized;
              }
            }
          } catch (err) { resolved = null; }
          if (resolved) {
            album.palette = resolved;
            if (typeof album.focal !== 'string' || !album.focal) album.focal = resolved.focal || '50% 50%';
            repaired += 1;
          } else {
            failed += 1;
          }
        } else {
          /* The record itself already has a real sleeve palette; only the
             info-cache override was a stale title fallback. */
          resolved = makePalette(album.palette, album.name);
          repaired += 1;
        }
        const info = target.info;
        if (info && target.infoFallback) {
          const id = String(album.id);
          if (resolved) {
            infoAlbums[id] = Object.assign({}, info, { palette: resolved });
          } else {
            delete infoAlbums[id];
          }
          infoDirty = true;
        }
        notify(album);
      };
      const worker = async function () {
        while (cursor < targets.length) {
          const target = targets[cursor];
          cursor += 1;
          await runTarget(target);
        }
      };
      const workers = [];
      for (let w = 0; w < Math.min(3, total); w++) workers.push(worker());
      await Promise.all(workers);
      if (infoDirty) {
        try {
          infoCache = { version: 1, albums: infoAlbums };
          localStorage.setItem(INFO_KEY, JSON.stringify(infoCache));
        } catch (err) { /* storage unavailable: the session still repairs visually */ }
      }
      if (repaired > 0) saveState();
      if (repaired > 0 || infoDirty) {
        try { buildCatalog(); } catch (err) { /* ignore */ }
      }
      return { repaired: repaired, failed: failed, total: total };
    })();
    try { return await paletteRepairInFlight; } finally { paletteRepairInFlight = null; }
  }

  /* 「清除信息缓存」: drop the info cache (palettes fall back to the base
     records), the local search history AND the "presets hidden" marker. Other
     echos.* data (library state, NetEase auth/session, recommendations, …) is
     left untouched — only resetSite() wipes everything under `echos.`. */
  function clearInfo() {
    try { localStorage.removeItem(INFO_KEY); } catch (err) { /* ignore */ }
    try { localStorage.removeItem(SEARCH_HISTORY_KEY); } catch (err) { /* ignore */ }
    try { localStorage.removeItem(SEARCH_PRESETS_HIDDEN_KEY); } catch (err) { /* ignore */ }
    infoCache = { version: 1, albums: {} };
    if (libraryLoaded || seedAlbums.length || customAlbums.length) buildCatalog();
  }

  /* 重置网页: delete every `echos.*` key from localStorage + sessionStorage,
     leaving any other origin data untouched. Does not reload — the caller
     (community) does that after this returns. */
  function resetSite() {
    const removePrefixed = function (storage) {
      if (!storage) return;
      try {
        const keys = [];
        const n = Number(storage.length) || 0;
        for (let i = 0; i < n; i++) {
          const key = storage.key(i);
          if (typeof key === 'string' && key.indexOf('echos.') === 0) keys.push(key);
        }
        keys.forEach(function (k) { storage.removeItem(k); });
      } catch (err) { /* blocked storage — nothing else we can do */ }
    };
    removePrefixed(window.localStorage);
    removePrefixed(window.sessionStorage);
    infoCache = { version: 1, albums: {} };
  }

  /* --------------------------------------------------------------------------
     data normalisation
     -------------------------------------------------------------------------- */
  function fallbackPalette(title) {
    const t = String(title || 'echos');
    const fallback = PAL && typeof PAL.fallbackForTitle === 'function' ? PAL.fallbackForTitle(t) : null;
    return PAL ? PAL.normalizePalette(fallback, t) : {
      name: '未名色谱', nameEn: 'Untitled Palette', bg: '#221E1A', text: '#F2EDE3',
      accent: '#E39B67', alt: '#6F5E47', glow: 'rgba(227,155,103,.36)',
      swatch: ['#221E1A', '#E39B67', '#6F5E47', '#F2EDE3'], focal: '50% 50%', source: 'fallback'
    };
  }

  function makePalette(raw, title) {
    if (PAL && typeof PAL.normalizePalette === 'function') {
      const fallback = fallbackPalette(title);
      return PAL.normalizePalette(raw || fallback, title);
    }
    return fallbackPalette(title);
  }

  function normalizeAlbum(raw, meta) {
    raw = raw && typeof raw === 'object' ? raw : {};
    meta = meta || {};
    const id = String(meta.id != null ? meta.id : (raw.id != null ? raw.id : (raw.neteaseId != null ? raw.neteaseId : ''))).trim();
    if (!id) return null;
    const name = String(raw.name || raw.title || 'Untitled').trim();
    const artist = String(
      raw.artist || (Array.isArray(raw.artists) && raw.artists.length ? raw.artists.join(' / ') : '') ||
      meta.artist || 'Unknown artist'
    ).trim();
    const isSeed = !!meta.isSeed;
    const seedIndex = isSeed ? (Number(meta.seedIndex) || 0) : -1;
    const releaseYear = Number(raw.releaseYear != null ? raw.releaseYear : raw.year) || null;
    const palette = makePalette(raw.palette, name);
    const rawTracks = Array.isArray(raw.tracks) ? raw.tracks : [];
    /* Only renumber when the snapshot actually carries disc numbers. A legacy
       no-disc snapshot must keep its flattened duplicate track numbers so
       albumNeedsDiscRepair() still recognises it and refetches the real discs. */
    const hasExplicitDisc = rawTracks.some(function (t) {
      return t && (t.disc != null || t.cd != null);
    });
    const tracks = rawTracks.map(function (t, i) {
      t = t || {};
      const discRaw = t.disc != null ? t.disc : t.cd;
      /* NetEase sends "1" | "1/2" | 1; old snapshots have no disc at all. The
         parse stays inline so normalizeAlbum can still be extracted in
         isolation by the test harness (no outer helper dependency). */
      const discText = typeof discRaw === 'number' && isFinite(discRaw)
        ? String(Math.trunc(discRaw))
        : (typeof discRaw === 'string' ? discRaw.trim() : '');
      const discNum = parseInt((discText || '1').split('/')[0].trim(), 10);
      const disc = isFinite(discNum) && discNum > 0 ? Math.min(99, discNum) : 1;
      return {
        id: String(t.id != null ? t.id : (t.songId != null ? t.songId : '')),
        disc: disc,
        no: Number(t.no != null ? t.no : i + 1) || i + 1,
        name: String(t.name || t.title || 'Untitled track'),
        artist: String(t.artist || artist),
        durationMs: Math.max(0, Number(t.durationMs != null ? t.durationMs : (t.duration != null ? t.duration : 0)) || 0)
      };
    }).sort(function (a, b) { return (a.disc - b.disc) || (a.no - b.no); });
    /* Upstream `no` is cumulative across discs (Disc 2 may start at 6);
       renumber each disc from 1 so saved snapshots and new fetches agree.
       Exception: a legacy flattened multi-disc snapshot saved back by an older
       build carries disc=1 on every track with duplicate `no`s — keeping those
       duplicates is what lets albumNeedsDiscRepair() refetch the real discs. */
    if (hasExplicitDisc) {
      const seenPos = {};
      let duplicatePos = false;
      let multiDisc = false;
      tracks.forEach(function (t) {
        if (t.disc > 1) multiDisc = true;
        const key = t.disc + ':' + t.no;
        if (seenPos[key]) duplicatePos = true;
        seenPos[key] = true;
      });
      if (multiDisc || !duplicatePos) {
        const discSeq = {};
        tracks.forEach(function (t) {
          discSeq[t.disc] = (discSeq[t.disc] || 0) + 1;
          t.no = discSeq[t.disc];
        });
      }
    }
    const addedAt = Number(meta.addedAt != null ? meta.addedAt : raw.addedAt);
    return {
      id: id,
      neteaseId: String(meta.neteaseId || raw.neteaseId || raw.id || id),
      isSeed: isSeed,
      seedIndex: seedIndex,
      catalog: String(meta.catalog || raw.catalog || 'ECH-000'),
      addedAt: isFinite(addedAt) && addedAt ? addedAt : (isSeed ? seedIndex + 1 : Date.now()),
      name: name,
      shortName: String(raw.shortName || raw.name || 'Untitled'),
      artist: artist,
      artists: Array.isArray(raw.artists) && raw.artists.length ? raw.artists.map(String) : [artist],
      artistIds: Array.isArray(raw.artistIds) ? raw.artistIds.map(String) : [],
      releaseYear: releaseYear,
      releaseDate: raw.releaseDate ? String(raw.releaseDate) : '',
      cover: typeof raw.cover === 'string' ? raw.cover : '',
      trackCount: tracks.length || Number(raw.trackCount) || 0,
      company: String(raw.company || raw.label || ''),
      description: String(raw.description || raw.desc || ''),
      tags: Array.isArray(raw.tags) ? raw.tags.map(String).slice(0, 6) : [],
      tracks: tracks,
      palette: palette,
      focal: String(raw.focal || palette.focal || '50% 50%')
    };
  }

  function totalDuration(album) {
    if (!album || !Array.isArray(album.tracks)) return 0;
    return album.tracks.reduce(function (sum, t) { return sum + (Number(t.durationMs) || 0) / 1000; }, 0);
  }

  /* --------------------------------------------------------------------------
     multi-disc helpers (1.1.3)
     album.tracks is one flat array ordered by (disc, no). A disc number is a
     1-based integer; single-disc albums and legacy data use disc 1.
     -------------------------------------------------------------------------- */
  function parseDiscValue(raw) {
    let s = '';
    if (typeof raw === 'number' && isFinite(raw)) s = String(Math.trunc(raw));
    else if (typeof raw === 'string') s = raw.trim();
    if (!s) return 1;
    const n = parseInt(s.split('/')[0].trim(), 10);
    return isFinite(n) && n > 0 ? Math.min(99, n) : 1;
  }

  function discOfTrack(track) {
    if (!track || typeof track !== 'object') return 1;
    return parseDiscValue(track.disc != null ? track.disc : track.cd);
  }

  /* contiguous [1..maxDisc]; [1] for empty / single-disc albums */
  function albumDiscs(album) {
    const tracks = album && Array.isArray(album.tracks) ? album.tracks : [];
    let max = 1;
    for (let i = 0; i < tracks.length; i++) {
      const d = discOfTrack(tracks[i]);
      if (d > max) max = d;
    }
    const discs = [];
    for (let n = 1; n <= max; n++) discs.push(n);
    return discs;
  }

  /* -> { discs:[1,2,...], byDisc:{ 1:[trackIndex,...], ... }, multi:boolean }
     byDisc indexes always follow the authoritative (disc, no, originalIndex)
     order so a caller can jump to any disc even if the array was saved
     unsorted. */
  function tracksByDisc(album) {
    const tracks = album && Array.isArray(album.tracks) ? album.tracks : [];
    const discs = albumDiscs(album);
    const byDisc = {};
    discs.forEach(function (d) { byDisc[d] = []; });
    tracks
      .map(function (t, i) { return { i: i, disc: discOfTrack(t), no: Number(t && t.no) || 0 }; })
      .sort(function (a, b) { return (a.disc - b.disc) || (a.no - b.no) || (a.i - b.i); })
      .forEach(function (x) { if (byDisc[x.disc]) byDisc[x.disc].push(x.i); });
    return { discs: discs, byDisc: byDisc, multi: discs.length > 1 };
  }

  /* index in album.tracks of the first track on `disc`; -1 when absent */
  function firstIndexOfDisc(album, disc) {
    const d = parseDiscValue(disc);
    const info = tracksByDisc(album);
    const list = info.byDisc[d];
    return list && list.length ? list[0] : -1;
  }

  /* ---- stale snapshot detection / repair (1.1.3) -------------------------
     Saved custom albums written before discs existed have no `disc` and their
     per-disc track numbers were interleaved by the old no-only sort. They can
     only be restored from the source, so repairStaleDiscs() refetches them by
     neteaseId. Single-disc albums already in plain track order are left
     untouched (never a pointless network request), and a failed or offline
     refetch keeps the saved snapshot exactly as it was. */

  /* explicit disc number carried by a track, or null when absent/invalid */
  function explicitTrackDisc(track) {
    if (!track || typeof track !== 'object') return null;
    const raw = track.disc != null ? track.disc : track.cd;
    let s = '';
    if (typeof raw === 'number' && isFinite(raw)) s = String(Math.trunc(raw));
    else if (typeof raw === 'string') s = raw.trim();
    if (!s) return null;
    const n = parseInt(s.split('/')[0].trim(), 10);
    return isFinite(n) && n > 0 ? Math.min(99, n) : null;
  }

  function validTrackNo(no) {
    const n = typeof no === 'number' ? no : Number(String(no == null ? '' : no).trim());
    return isFinite(n) && n > 0;
  }

  function tracksOrderedByDiscNo(tracks) {
    for (let i = 1; i < tracks.length; i++) {
      const ad = explicitTrackDisc(tracks[i - 1]) || 1;
      const bd = explicitTrackDisc(tracks[i]) || 1;
      if (ad > bd) return false;
      if (ad === bd) {
        const an = Number(tracks[i - 1] && tracks[i - 1].no) || 0;
        const bn = Number(tracks[i] && tracks[i].no) || 0;
        if (an > bn) return false;
      }
    }
    return true;
  }

  function albumNeedsDiscRepair(album) {
    const tracks = album && Array.isArray(album.tracks) ? album.tracks : null;
    if (!tracks || !tracks.length) return false;
    let explicitCount = 0;
    for (let i = 0; i < tracks.length; i++) {
      if (explicitTrackDisc(tracks[i]) != null) explicitCount += 1;
    }
    const ordered = tracksOrderedByDiscNo(tracks);
    const nosValid = tracks.every(function (t) { return validTrackNo(t && t.no); });
    /* Duplicate (disc, no) positions are the fingerprint of an old multi-disc
       snapshot flattened to one disc: normalizeAlbum() fills in disc=1 for
       legacy tracks, so the missing `disc` itself is no longer visible after a
       load — the repeated per-disc track numbers are. A genuine single-disc
       album has unique track numbers and is never flagged. */
    const seenPos = {};
    let duplicatePos = false;
    for (let k = 0; k < tracks.length; k++) {
      const key = (explicitTrackDisc(tracks[k]) || 1) + ':' + (Number(tracks[k] && tracks[k].no) || 0);
      if (seenPos[key]) { duplicatePos = true; break; }
      seenPos[key] = true;
    }
    if (explicitCount === tracks.length) {
      /* new-format snapshot: clean only when every track has a disc, the array
         is already in (disc, no) order and no two tracks share a position */
      return !(ordered && nosValid) || duplicatePos;
    }
    if (explicitCount === 0) {
      /* legacy snapshot: duplicate track numbers (or a descending order) are
         the fingerprint of a multi-disc album flattened to disc 1; a single
         disc already in 1..n order is left alone */
      if (!nosValid || !ordered) return true;
      const seen = {};
      for (let j = 0; j < tracks.length; j++) {
        const no = Number(tracks[j].no);
        if (seen[no]) return true;
        seen[no] = true;
      }
      return false;
    }
    /* mixed (some tracks have disc, some do not) can only be fixed from source */
    return true;
  }

  function repairNeteaseId(album) {
    if (!album) return '';
    const nid = album.neteaseId != null ? String(album.neteaseId).trim() : '';
    if (/^\d{1,15}$/.test(nid)) return nid;
    const id = String(album.id == null ? '' : album.id).trim();
    const m = /^ne(\d{1,15})$/.exec(id);
    if (m) return m[1];
    if (/^\d{1,15}$/.test(id)) return id;
    return '';
  }

  /* ---- legacy 600-char description snapshots ------------------------------
     Old server/serverless/client normalizers cut album descriptions at 600
     characters and appended "…". Such archives cannot be un-cut locally; they
     are refetched by neteaseId and the full description replaces the old one.
     The fingerprint is deliberately narrow: a 550..600-char string ending in
     "…" is what the old cleanDescription produced. Single short descriptions
     (even a genuine trailing "…") are never flagged, and seeds are bundled
     data that is already full. */
  function looksTruncatedDescription(text) {
    if (typeof text !== 'string') return false;
    if (text.length < 550 || text.length > 600) return false;
    return /…$/.test(text);
  }

  /* true for a saved custom album whose description still carries the old
     600-char cut and that can be refetched from NetEase by its neteaseId */
  function albumNeedsDescriptionRefresh(album) {
    if (!album || album.isSeed) return false;
    if (!looksTruncatedDescription(album.description)) return false;
    return !!repairNeteaseId(album);
  }

  function normalizeRepairedTracks(rawTracks, fallbackArtist) {
    const list = [];
    (Array.isArray(rawTracks) ? rawTracks : []).forEach(function (t) {
      if (!t || typeof t !== 'object') return;
      const disc = explicitTrackDisc(t) || 1;
      const noRaw = Number(t.no);
      const no = isFinite(noRaw) && noRaw > 0 ? Math.trunc(noRaw) : list.length + 1;
      const durRaw = Number(t.durationMs != null ? t.durationMs : (t.duration != null ? t.duration : 0));
      list.push({
        id: String(t.id != null ? t.id : (t.songId != null ? t.songId : '')),
        disc: disc,
        no: no,
        name: String(t.name || t.title || 'Untitled track'),
        artist: String(t.artist || fallbackArtist || 'Unknown artist'),
        durationMs: isFinite(durRaw) && durRaw > 0 ? Math.trunc(durRaw) : 0
      });
    });
    const sorted = list
      .map(function (t, i) { return { t: t, i: i }; })
      .sort(function (a, b) { return (a.t.disc - b.t.disc) || (a.t.no - b.t.no) || (a.i - b.i); })
      .map(function (x) { return x.t; });
    /* Renumber per disc from 1 (upstream `no` is cumulative across discs). */
    const discSeq = {};
    sorted.forEach(function (t) {
      discSeq[t.disc] = (discSeq[t.disc] || 0) + 1;
      t.no = discSeq[t.disc];
    });
    return sorted;
  }

  let discRepairPromise = null;
  /* refetch stale custom albums and persist the restored tracks / full story.
     Two reasons a saved custom album is refetched by neteaseId:
       - its tracks came from an old multi-disc snapshot (missing disc / bad
         order) — albumNeedsDiscRepair;
       - its description carries the old 600-char cut — albumNeedsDescriptionRefresh.
     options.fetchAlbum(id, album) may inject a loader (tests); it returns the
     album API payload (or an already-normalised album). Returns
     { repaired:[albumId,...], failed:[albumId,...] }. */
  function repairStaleDiscs(options) {
    options = options || {};
    if (discRepairPromise) return discRepairPromise;
    const fetchAlbum = typeof options.fetchAlbum === 'function'
      ? options.fetchAlbum
      : function (id) { return apiGet('/api/netease/album/' + encodeURIComponent(id), { timeout: 15000 }); };
    const run = (async function () {
      const repaired = [];
      const failed = [];
      const targets = customAlbums.filter(function (album) {
        return albumNeedsDiscRepair(album) || albumNeedsDescriptionRefresh(album);
      });
      for (let i = 0; i < targets.length; i++) {
        const album = targets[i];
        const nid = repairNeteaseId(album);
        if (!nid) { failed.push(album.id); continue; }
        const needDisc = albumNeedsDiscRepair(album);
        const needStory = albumNeedsDescriptionRefresh(album);
        try {
          const data = await fetchAlbum(nid, album);
          const detail = data && data.album && typeof data.album === 'object' ? data.album : data;
          const rawTracks = detail && Array.isArray(detail.tracks) ? detail.tracks : null;
          const fixed = rawTracks ? normalizeRepairedTracks(rawTracks, album.artist) : [];
          /* the story is applied only when the refetch returned a full text */
          const nextStory = detail && typeof detail.description === 'string' ? detail.description.trim() : '';
          const storyOk = !needStory || (!!nextStory && nextStory !== album.description && !looksTruncatedDescription(nextStory));
          const tracksOk = !needDisc || fixed.length > 0;
          if (!storyOk || !tracksOk) { failed.push(album.id); continue; }
          /* mutate only after a complete refetch succeeded */
          if (needDisc) album.tracks = fixed;
          if (needStory) album.description = nextStory;
          repaired.push(album.id);
        } catch (err) {
          failed.push(album.id);
        }
      }
      if (repaired.length) saveState();
      return { repaired: repaired, failed: failed };
    })();
    if (typeof options.fetchAlbum === 'function') return run;
    discRepairPromise = run.then(
      function (result) { discRepairPromise = null; return result; },
      function (err) { discRepairPromise = null; throw err; }
    );
    return discRepairPromise;
  }

  function fetchJson(url, timeoutMs) {
    const ctrl = new AbortController();
    const timer = window.setTimeout(function () { ctrl.abort(); }, timeoutMs || 10000);
    return fetch(url, { cache: 'no-store', signal: ctrl.signal }).then(function (res) {
      if (!res.ok) throw new Error('Request failed (' + res.status + ')');
      return res.json();
    }).finally(function () { window.clearTimeout(timer); });
  }

  async function loadLibraryData() {
    let seedRaw = null;
    if (location.protocol !== 'file:') {
      const settled = await Promise.allSettled([
        fetchJson('data/seed-albums.json', 9000)
      ]);
      if (settled[0].status === 'fulfilled' && settled[0].value) seedRaw = settled[0].value;
    }
    if (!seedRaw || !Array.isArray(seedRaw.albums)) seedRaw = window.ECHOS_SEED || null;
    if (!seedRaw || !Array.isArray(seedRaw.albums) || !seedRaw.albums.length) {
      throw new Error('The record library could not be loaded. Open Echos with start.bat, or run "node server.mjs" inside the echos folder.');
    }
    seedAlbums = [];
    seedById.clear();
    seedRaw.albums.forEach(function (raw, i) {
      raw = raw || {};
      const id = String(raw.id != null ? raw.id : '');
      if (!id) return;
      const album = normalizeAlbum(raw, { isSeed: true, seedIndex: i, id: id, catalog: 'ECH-' + pad3(i + 1), addedAt: i + 1 });
      if (album) { seedAlbums.push(album); seedById.set(album.id, album); }
    });
    customAlbums = customRaw.map(function (raw) {
      raw = raw || {};
      const id = String(raw.id != null ? raw.id : (raw.neteaseId || ''));
      return normalizeAlbum(raw, {
        isSeed: false, id: id, neteaseId: String(raw.neteaseId || raw.id || id),
        catalog: raw.catalog || '', addedAt: raw.addedAt || Date.now()
      });
    }).filter(Boolean);
    customRaw = [];
    const seen = new Set();
    customAlbums = customAlbums.filter(function (a) {
      if (seen.has(a.id) || seedById.has(a.id)) return false;
      seen.add(a.id);
      return true;
    });
    const usedCodes = new Set(seedAlbums.map(function (s) { return 'ECH-' + pad3(s.seedIndex + 1); }));
    let maxCode = seedAlbums.length;
    customAlbums.forEach(function (a) {
      const m = /^ECH-(\d+)$/.exec(a.catalog || '');
      if (!m || usedCodes.has(a.catalog)) { a.catalog = ''; return; }
      usedCodes.add(a.catalog);
      maxCode = Math.max(maxCode, Number(m[1]));
    });
    customAlbums.forEach(function (a) {
      if (!a.catalog) { maxCode += 1; a.catalog = 'ECH-' + pad3(maxCode); usedCodes.add(a.catalog); }
    });
    libraryLoaded = true;
  }

  function nextCatalogCode() {
    let max = seedAlbums.length;
    customAlbums.forEach(function (a) {
      const m = /^ECH-(\d+)$/.exec(a.catalog || '');
      if (m) max = Math.max(max, Number(m[1]));
    });
    return 'ECH-' + pad3(max + 1);
  }

  function sortCatalog(list) {
    let arr = list.slice();
    switch (state.sort) {
      case 'recent':
        arr.sort(function (a, b) { return (b.addedAt - a.addedAt) || collator.compare(a.name, b.name); });
        break;
      case 'year':
        arr.sort(function (a, b) { return ((b.releaseYear || 0) - (a.releaseYear || 0)) || collator.compare(a.name, b.name); });
        break;
      case 'title':
        arr.sort(function (a, b) { return collator.compare(a.name, b.name) || collator.compare(a.artist, b.artist); });
        break;
      case 'artist':
        arr.sort(function (a, b) {
          return collator.compare(a.artist, b.artist) || ((b.releaseYear || 0) - (a.releaseYear || 0)) || collator.compare(a.name, b.name);
        });
        break;
      default: {
        /* Curated = the active library's managed order (lib.albumIds). Before
           the libraries store exists (fresh boot, before applyFilter() creates
           the default library) fall back to the seed/custom order. */
        const libs = window.EchosLibraries;
        if (libs && typeof libs.sortCurated === 'function'
          && (typeof libs.isStoreLoaded !== 'function' || libs.isStoreLoaded())) {
          arr = libs.sortCurated(arr);
          break;
        }
        arr.sort(function (a, b) {
          if (a.isSeed && b.isSeed) return a.seedIndex - b.seedIndex;
          if (a.isSeed) return -1;
          if (b.isSeed) return 1;
          return a.addedAt - b.addedAt;
        });
      }
    }
    return arr;
  }

  function buildCatalog() {
    const active = seedAlbums.filter(function (s) { return !removedSeeds.has(s.id); });
    /* Merge echos.v2.info overrides (artSeed + palette) onto fresh copies so
       the base seed/custom records — and what saveState() persists — stay
       untouched and clear() falls back to the default look. */
    allCatalog = sortCatalog(active.concat(customAlbums)).map(applyAlbumInfo);
    const libs = window.EchosLibraries;
    const visible = (libs && typeof libs.applyFilter === 'function') ? libs.applyFilter(allCatalog) : allCatalog.slice();
    /* Catalog numbers are scoped to the active library: ECH-001… follow the
       library's current display order (curated = managed order, or the active
       sort mode). Shallow copies keep the base records — and the persisted
       custom codes used by nextCatalogCode()/share — untouched, so the same
       album can carry a different number in each library. */
    catalog = visible.map(function (a, i) {
      if (!a) return a;
      return Object.assign({}, a, { catalog: 'ECH-' + pad3(i + 1) });
    });
  }

  function allAlbums() { return allCatalog; }

  function getAlbum(id) {
    const key = String(id);
    for (let i = 0; i < catalog.length; i++) if (catalog[i].id === key) return catalog[i];
    const rec = recommendationAlbums.get(key);
    return rec ? applyAlbumInfo(rec) : null;
  }

  function registerRecommendationAlbum(album) {
    if (!album || album.id == null) return null;
    const key = String(album.id);
    recommendationAlbums.set(key, album);
    return applyAlbumInfo(album);
  }

  function clearRecommendationAlbums() {
    recommendationAlbums.clear();
  }

  function findSeedByNeteaseId(id) {
    const key = String(id);
    if (seedById.has(key)) return seedById.get(key);
    for (let i = 0; i < seedAlbums.length; i++) {
      if (seedAlbums[i].neteaseId === key) return seedAlbums[i];
    }
    return null;
  }

  function findCustomByNeteaseId(id) {
    const key = String(id);
    for (let i = 0; i < customAlbums.length; i++) {
      if (customAlbums[i].id === key || customAlbums[i].neteaseId === key) return customAlbums[i];
    }
    return null;
  }

  function isResultInLibrary(item) {
    if (!item) return false;
    const libs = window.EchosLibraries;
    if (libs && typeof libs.isInAnyLibrary === 'function') return !!libs.isInAnyLibrary(item);
    const key = String(item.id);
    return allCatalog.some(function (a) { return a.id === key || a.neteaseId === key; });
  }

  /* --------------------------------------------------------------------------
     covers + palette variables
     -------------------------------------------------------------------------- */
  function withParam(url, param) {
    if (!url) return '';
    if (/[?&]param=/.test(url)) return url;
    return url + (url.indexOf('?') === -1 ? '?' : '&') + 'param=' + param;
  }

  function proxiedCover(remoteUrl, size) {
    if (!remoteUrl) return '';
    let url = String(remoteUrl);
    if (url.indexOf('//') === 0) url = 'https:' + url;
    const sized = withParam(url, size + 'y' + size);
    // A single-file / remote-capable page can load the music.126.net CDN directly
    // (images are not subject to CORS), so covers do not depend on a local proxy.
    if (REMOTE_CAPABLE || DEV_ONLINE) return sized;
    return API_BASE + '/api/netease/cover?url=' + encodeURIComponent(sized);
  }

  function coverUrl(album, size) {
    const c = album && album.cover ? String(album.cover) : '';
    if (!c) return '';
    size = size || 600;
    if (/^https?:\/\//i.test(c) || c.indexOf('//') === 0) return proxiedCover(c, size);
    return c;
  }

  function resultCover(remoteUrl, size) {
    if (!remoteUrl) return '';
    return proxiedCover(remoteUrl, size || 400);
  }

  function paletteVars(p, focal) {
    p = p || fallbackPalette('echos');
    return {
      '--p-bg': p.bg || '#221E1A',
      '--p-text': p.text || '#F2EDE3',
      '--p-accent': p.accent || '#E39B67',
      '--p-alt': p.alt || '#6F5E47',
      '--p-glow': p.glow || p.accent || '#E39B67',
      '--focal': focal || p.focal || '50% 50%'
    };
  }

  function setVars(el, vars) {
    if (!el) return;
    Object.keys(vars).forEach(function (k) { el.style.setProperty(k, vars[k]); });
  }

  function clearVars(el) {
    if (!el) return;
    ['--p-bg', '--p-text', '--p-accent', '--p-alt', '--p-glow', '--focal'].forEach(function (k) { el.style.removeProperty(k); });
  }

  /* --------------------------------------------------------------------------
     audio resolution (streaming only — no bundled audio)
     -------------------------------------------------------------------------- */
  async function resolveAudioUrl(songId, skip) {
    const params = new URLSearchParams();
    params.set('id', String(songId));
    if (Array.isArray(skip) && skip.length) params.set('skip', skip.join(','));
    const data = await apiGet('/api/netease/audio-url?' + params.toString(), { timeout: 16000 });
    if (!data || !data.url) {
      const err = new Error('No playable source was returned.');
      err.noSource = true;
      throw err;
    }
    return data;
  }

  /* --------------------------------------------------------------------------
     online mode
     - Published standalone (HTTP/HTTPS): always online; never probes local.
     - Standalone opened from file://: probes the local Echos service first.
       When it does not answer, the API surface below is fulfilled remotely:
         - search / album metadata  -> NetEase API through public CORS relays
         - playback                 -> GDStudio resolver, then Meting redirects
         - covers                   -> music.126.net CDN directly (see proxiedCover)
       The local service stays the first choice for login and full audio.
     - Development page with ?mode=online: forces online without probing local.
     -------------------------------------------------------------------------- */
  const NET = { mode: (PUBLISHED_STANDALONE || DEV_ONLINE) ? 'remote' : (REMOTE_CAPABLE ? 'probing' : 'local'), promise: null };
  const NET_ENTITY_MAP = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', middot: '·', hellip: '…', mdash: '—', ndash: '–', copy: '©' };

  function probeLocalService() {
    return new Promise(function (resolve) {
      if (!REMOTE_CAPABLE) { resolve(true); return; }
      if (PUBLISHED_STANDALONE || DEV_ONLINE) { resolve(false); return; }
      const ctrl = new AbortController();
      let done = false;
      let timer = 0;
      const finish = function (ok) {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        resolve(ok);
      };
      timer = window.setTimeout(function () {
        try { ctrl.abort(); } catch (err) {}
        finish(false);
      }, 1500);
      fetch(LOCAL_API_BASE + '/api/health', { cache: 'no-store', signal: ctrl.signal, headers: { Accept: 'application/json' } })
        .then(function (res) {
          return res.json().then(function (data) {
            finish(!!(res.ok && data && data.ok === true && data.service === 'echos-netease-proxy'));
          }, function () { finish(false); });
        }, function () { finish(false); });
    });
  }

  function resolveNetworkMode() {
    if (!REMOTE_CAPABLE && !DEV_ONLINE) return Promise.resolve('local');
    if (NET.mode !== 'probing') return Promise.resolve(NET.mode);
    if (!NET.promise) {
      NET.promise = probeLocalService().then(function (ok) {
        NET.mode = ok ? 'local' : 'remote';
        return NET.mode;
      });
    }
    return NET.promise;
  }

  /* normalizers mirror server.mjs so callers receive the exact same shape */
  function netCleanText(value) {
    return typeof value === 'string' ? value.replace(/\u0000/g, '').trim() : '';
  }
  function netToId(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return String(Math.trunc(value));
    if (typeof value === 'string') return value.trim();
    return '';
  }
  function netToHttpsUrl(value) {
    let s = netCleanText(value);
    if (!s) return '';
    if (s.indexOf('//') === 0) s = 'https:' + s;
    else if (/^http:\/\//i.test(s)) s = 'https://' + s.slice(7);
    return /^https:\/\/[^\s]+$/i.test(s) ? s : '';
  }
  function netDateFromPublishTime(publishTime) {
    const n = Number(publishTime);
    if (!Number.isFinite(n) || n <= 0) return { year: null, releaseDate: null };
    const ms = n < 1e11 ? n * 1000 : n;
    const d = new Date(ms + 8 * 60 * 60 * 1000);
    const y = d.getUTCFullYear();
    if (!Number.isFinite(y) || y < 1800 || y > 2200) return { year: null, releaseDate: null };
    return {
      year: y,
      releaseDate: y + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0')
    };
  }
  function netNormalizeArtists(item, fallbackArtist) {
    fallbackArtist = fallbackArtist || '未知歌手';
    const names = [];
    const ids = [];
    const list = Array.isArray(item && item.artists) ? item.artists : [];
    list.forEach(function (a) {
      if (!a || typeof a !== 'object') return;
      const n = netCleanText(a.name);
      const id = netToId(a.id);
      if (n && names.indexOf(n) === -1) names.push(n);
      if (id && ids.indexOf(id) === -1) ids.push(id);
    });
    const primaryName = netCleanText(item && item.artist && item.artist.name);
    const primaryId = netToId(item && item.artist && item.artist.id);
    if (primaryName && names.indexOf(primaryName) === -1) names.unshift(primaryName);
    if (primaryId && ids.indexOf(primaryId) === -1) ids.unshift(primaryId);
    const artist = primaryName || names[0] || fallbackArtist;
    if (!names.length) names.push(artist);
    return { artist: artist, artists: names, artistIds: ids };
  }
  function netDecodeEntities(text) {
    return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, function (match, body) {
      const key = body.toLowerCase();
      if (key.indexOf('#x') === 0) {
        const cp = Number.parseInt(key.slice(2), 16);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
      }
      if (key.charAt(0) === '#') {
        const cp = Number.parseInt(key.slice(1), 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
      }
      return Object.prototype.hasOwnProperty.call(NET_ENTITY_MAP, key) ? NET_ENTITY_MAP[key] : match;
    });
  }
  function netCleanDescription(raw, maxLen) {
    if (typeof raw !== 'string') return '';
    /* keep the whole album story (safety cap only); 600 used to cut off the
       "显示更多" text. An explicit maxLen still wins for callers that want a cut. */
    maxLen = maxLen || 20000;
    let s = raw.replace(/\r\n?/g, '\n');
    s = s.replace(/<\s*(script|style)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ');
    s = s.replace(/<\s*br\s*\/?\s*>/gi, '\n');
    s = s.replace(/<\s*\/\s*(p|div|li|h[1-6]|tr|blockquote)\s*>/gi, '\n');
    s = s.replace(/<[^>]*>/g, '');
    s = netDecodeEntities(s);
    s = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
    s = s.replace(/[ \t\f\v\u00a0\u3000]+/g, ' ');
    s = s.replace(/ *\n */g, '\n');
    s = s.replace(/\n{3,}/g, '\n\n').trim();
    if (s.length > maxLen) {
      let cut = s.slice(0, maxLen - 1);
      if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);
      cut = cut.replace(/[\s,，。、；：.;:!?！？]+$/u, '').trimEnd() || cut;
      s = cut + '…';
    }
    return s;
  }
  function netAlbumSummary(item) {
    item = item && typeof item === 'object' ? item : {};
    const artists = netNormalizeArtists(item);
    const dates = netDateFromPublishTime(item.publishTime);
    const rawCount = Number(item.size != null ? item.size : (item.songSize != null ? item.songSize : item.trackCount));
    let trackCount = Number.isFinite(rawCount) && rawCount > 0 ? Math.trunc(rawCount) : 0;
    if (!trackCount && Array.isArray(item.songs)) trackCount = item.songs.length;
    return {
      id: netToId(item.id),
      name: netCleanText(item.name) || '未知专辑',
      artist: artists.artist,
      artists: artists.artists,
      artistIds: artists.artistIds,
      cover: netToHttpsUrl(item.picUrl || item.blurPicUrl),
      year: dates.year,
      releaseDate: dates.releaseDate,
      trackCount: trackCount,
      company: netCleanText(item.company),
      source: 'netease'
    };
  }
  function netSearchResult(payload, query, limit) {
    const items = payload && payload.result && Array.isArray(payload.result.albums) ? payload.result.albums : [];
    const seen = {};
    const albums = [];
    items.forEach(function (item) {
      if (!item || typeof item !== 'object') return;
      const id = netToId(item.id);
      if (!id || seen[id] || albums.length >= limit) return;
      seen[id] = true;
      albums.push(netAlbumSummary(item));
    });
    return { source: 'netease', query: query, albums: albums, remote: true };
  }
  function netTrackArtist(song, fallback) {
    const parts = [];
    const list = Array.isArray(song.ar) ? song.ar : Array.isArray(song.artists) ? song.artists : [];
    list.forEach(function (a) {
      const n = netCleanText(a && a.name);
      if (n && parts.indexOf(n) === -1) parts.push(n);
    });
    return parts.length ? parts.join(' / ') : fallback;
  }
  function netAlbumDetail(payload, requestedId) {
    const al = payload && payload.album;
    if (!al || typeof al !== 'object') {
      const e = new Error('missing album object');
      e.badReply = true;
      throw e;
    }
    const rawSongs = Array.isArray(payload.songs) ? payload.songs : Array.isArray(al.songs) ? al.songs : null;
    if (!rawSongs) {
      const e2 = new Error('missing songs array');
      e2.badReply = true;
      throw e2;
    }
    const artists = netNormalizeArtists(al);
    const dates = netDateFromPublishTime(al.publishTime);
    const albumId = netToId(al.id) || requestedId;
    const tracks = [];
    rawSongs.forEach(function (song, index) {
      if (!song || typeof song !== 'object') return;
      const noRaw = Number(song.no);
      const no = Number.isFinite(noRaw) && noRaw > 0 ? Math.trunc(noRaw) : index + 1;
      /* NetEase returns the disc number as `cd: "1" | "2"`; old data without it
         stays on disc 1. */
      const discRaw = song.cd != null ? song.cd : song.disc;
      const disc = Math.max(1, parseInt(String(discRaw != null && String(discRaw).trim() !== '' ? discRaw : '1').split('/')[0], 10) || 1);
      const durRaw = Number(song.dt != null ? song.dt : (song.duration != null ? song.duration : 0));
      tracks.push({
        id: netToId(song.id) || albumId + '-t' + (index + 1),
        disc: disc,
        no: no,
        name: netCleanText(song.name) || '未知曲目',
        artist: netTrackArtist(song, artists.artist),
        durationMs: Number.isFinite(durRaw) && durRaw > 0 ? Math.trunc(durRaw) : 0
      });
    });
    /* Keep upstream order when already ascending by (disc, no); otherwise
       stable-sort by disc then track number so multi-disc albums never
       interleave their two track-number sequences. */
    const ascending = tracks.every(function (t, i) {
      return i === 0
        || tracks[i - 1].disc < t.disc
        || (tracks[i - 1].disc === t.disc && tracks[i - 1].no <= t.no);
    });
    const ordered = ascending ? tracks : tracks.map(function (t, i) { return { t: t, i: i }; })
      .sort(function (x, y) { return x.t.disc - y.t.disc || x.t.no - y.t.no || x.i - y.i; })
      .map(function (x) { return x.t; });
    /* Upstream `no` is cumulative across discs (Disc 2 may start at 6);
       renumber each disc from 1 so every multi-disc album exposes per-disc ordinals. */
    const discSeq = {};
    ordered.forEach(function (t) {
      discSeq[t.disc] = (discSeq[t.disc] || 0) + 1;
      t.no = discSeq[t.disc];
    });
    const declared = Number(al.size);
    return {
      id: albumId,
      name: netCleanText(al.name) || '未知专辑',
      artist: artists.artist,
      artists: artists.artists,
      artistIds: artists.artistIds,
      cover: netToHttpsUrl(al.picUrl || al.blurPicUrl),
      year: dates.year,
      releaseDate: dates.releaseDate,
      trackCount: ordered.length || (Number.isFinite(declared) && declared > 0 ? Math.trunc(declared) : 0),
      company: netCleanText(al.company),
      description: netCleanDescription(al.description || al.briefDesc || ''),
      tracks: ordered,
      source: 'netease',
      fetchedAt: new Date().toISOString()
    };
  }

  /* ---- remote transport helpers ---- */
  function netRemoteError(message, flags) {
    const err = new Error(message);
    err.remote = true;
    if (flags) Object.keys(flags).forEach(function (k) { err[k] = flags[k]; });
    return err;
  }

  function netParseJson(text) {
    if (typeof text !== 'string') throw new Error('empty reply');
    let s = text.replace(/^\ufeff/, '').trim();
    if (!s) throw new Error('empty reply');
    s = s.replace(/^\)\]\}',?\s*/, '');
    if (!/^[\[{]/.test(s)) {
      const start = s.indexOf('{');
      const end = s.lastIndexOf('}');
      if (start >= 0 && end > start) s = s.slice(start, end + 1);
    }
    return JSON.parse(s);
  }

  /* Public relays, tried with staggered starts; the first valid payload wins.
     Every attempt is bounded, and a failed relay is retried once after 1.2s. */
  const REMOTE_JSON_PROXIES = [
    {
      id: 'allorigins-raw',
      delay: 0,
      timeout: 8000,
      build: function (target) { return 'https://api.allorigins.win/raw?url=' + encodeURIComponent(target); },
      parse: function (text) { return netParseJson(text); }
    },
    {
      id: 'corsfix',
      delay: 0,
      timeout: 5000,
      build: function (target) { return 'https://proxy.corsfix.com/?' + target; },
      parse: function (text) { return netParseJson(text); }
    },
    {
      id: 'allorigins-get',
      delay: 900,
      timeout: 8000,
      build: function (target) { return 'https://api.allorigins.win/get?url=' + encodeURIComponent(target); },
      parse: function (text) {
        const j = netParseJson(text);
        return netParseJson(j && typeof j.contents === 'string' ? j.contents : '');
      }
    },
    {
      id: 'codetabs',
      delay: 1500,
      timeout: 7000,
      build: function (target) { return 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(target); },
      parse: function (text) { return netParseJson(text); }
    },
    {
      id: 'json2jsonp',
      delay: 2200,
      timeout: 8000,
      build: function (target) { return 'https://json2jsonp.com/?url=' + encodeURIComponent(target).replace(/'/g, '%27') + '&callback=cb'; },
      parse: function (text) { return netParseJson(text); }
    },
    {
      id: 'microlink',
      delay: 2900,
      timeout: 9000,
      build: function (target) {
        return 'https://api.microlink.io/?url=' + encodeURIComponent(target) + '&meta=false&data=' +
          encodeURIComponent(JSON.stringify({ raw: { selector: 'body', type: 'text' } }));
      },
      parse: function (text) {
        const j = netParseJson(text);
        return j && j.status === 'success' && j.data && typeof j.data.raw === 'string' ? netParseJson(j.data.raw) : null;
      }
    }
  ];

  function remoteFetchJson(target, opts) {
    opts = opts || {};
    const budget = Math.max(3500, Math.min(opts.timeout || 12000, 14000));
    const validate = typeof opts.validate === 'function' ? opts.validate : null;
    const outer = opts.signal || null;
    return new Promise(function (resolve, reject) {
      const controllers = [];
      const timers = [];
      let done = false;
      let failedCount = 0;
      let lastMessage = '';
      const maxFailures = REMOTE_JSON_PROXIES.length * 2;
      const deadline = Date.now() + budget;

      function stopAll() {
        controllers.forEach(function (c) { try { c.abort(); } catch (err) {} });
        timers.forEach(function (t) { window.clearTimeout(t); });
      }
      function finish(err, value) {
        if (done) return;
        done = true;
        stopAll();
        if (outer) outer.removeEventListener('abort', onAbort);
        if (err) reject(err); else resolve(value);
      }
      function onAbort() {
        const e = new Error('Request cancelled');
        e.cancelled = true;
        finish(e);
      }
      function failOne() {
        failedCount += 1;
        if (failedCount >= maxFailures && !done) {
          finish(netRemoteError(lastMessage || '在线模式：公共代理暂时都不可用，请稍后再试。'));
        }
      }
      if (outer) {
        if (outer.aborted) { onAbort(); return; }
        outer.addEventListener('abort', onAbort, { once: true });
      }
      timers.push(window.setTimeout(function () {
        finish(netRemoteError(lastMessage || '在线模式请求超时了，请稍后再试。', { timeout: true }));
      }, budget));

      function runAttempt(proxy, round) {
        if (done) return;
        const ctrl = new AbortController();
        controllers.push(ctrl);
        const timer = window.setTimeout(function () {
          try { ctrl.abort(); } catch (err) {}
          lastMessage = '在线模式的公共代理响应太慢，请稍后再试。';
          settle(false);
        }, proxy.timeout);
        timers.push(timer);
        let settled = false;
        function settle(ok) {
          if (done || settled) return;
          settled = true;
          window.clearTimeout(timer);
          if (ok) return;
          if (round === 1 && Date.now() + 2500 < deadline) {
            timers.push(window.setTimeout(function () { runAttempt(proxy, 2); }, 1200));
          }
          failOne();
        }
        let pending;
        try {
          pending = fetch(proxy.build(target), { cache: 'no-store', signal: ctrl.signal, headers: { Accept: 'application/json, text/plain, */*' } });
        } catch (err) {
          settle(false);
          return;
        }
        pending
          .then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.text();
          })
          .then(function (text) {
            if (done || settled) return;
            let payload = null;
            try { payload = proxy.parse(text); } catch (err) { payload = null; }
            if (payload == null || (validate && !validate(payload))) {
              lastMessage = '在线模式的公共代理返回了无法识别的内容，请稍后再试。';
              settle(false);
              return;
            }
            settled = true;
            window.clearTimeout(timer);
            if (done) return;
            done = true;
            stopAll();
            if (outer) outer.removeEventListener('abort', onAbort);
            resolve(payload);
          })
          .catch(function () {
            if (done || settled) return;
            lastMessage = '在线模式的公共代理暂时都不可用，请检查网络后重试。';
            settle(false);
          });
      }

      REMOTE_JSON_PROXIES.forEach(function (proxy) {
        if (proxy.delay <= 0) { runAttempt(proxy, 1); return; }
        timers.push(window.setTimeout(function () { runAttempt(proxy, 1); }, proxy.delay));
      });
    });
  }

  function netFetchJsonDirect(url, opts) {
    opts = opts || {};
    return new Promise(function (resolve, reject) {
      const outer = opts.signal || null;
      if (outer && outer.aborted) {
        const e = new Error('Request cancelled');
        e.cancelled = true;
        reject(e);
        return;
      }
      const ctrl = new AbortController();
      let timedOut = false;
      let timer = 0;
      const cleanup = function () {
        window.clearTimeout(timer);
        if (outer) outer.removeEventListener('abort', onOuterAbort);
      };
      const onOuterAbort = function () { try { ctrl.abort(); } catch (err) {} };
      timer = window.setTimeout(function () {
        timedOut = true;
        try { ctrl.abort(); } catch (err) {}
      }, opts.timeout || 10000);
      if (outer) outer.addEventListener('abort', onOuterAbort, { once: true });
      fetch(url, { cache: 'no-store', signal: ctrl.signal, headers: { Accept: 'application/json, text/plain, */*' } })
        .then(function (res) {
          return res.text().then(function (text) {
            let data = null;
            if (text) { try { data = JSON.parse(text); } catch (err) { data = null; } }
            if (!res.ok) {
              const e = new Error('HTTP ' + res.status);
              e.status = res.status;
              e.data = data;
              throw e;
            }
            if (data == null) {
              const e2 = new Error('The service returned an empty reply.');
              e2.badReply = true;
              throw e2;
            }
            return data;
          });
        })
        .then(function (data) { cleanup(); resolve(data); })
        .catch(function (err) {
          cleanup();
          if (err && (err.status || err.badReply)) { reject(err); return; }
          if (timedOut) {
            const e = new Error('在线音源解析超时了，请稍后再试。');
            e.timeout = true;
            e.remote = true;
            reject(e);
            return;
          }
          if (outer && outer.aborted) {
            const e2 = new Error('Request cancelled');
            e2.cancelled = true;
            reject(e2);
            return;
          }
          const e3 = new Error('在线音源服务暂时不可用，请稍后再试。');
          e3.network = true;
          e3.remote = true;
          reject(e3);
        });
    });
  }

  async function netRemoteAudio(songId, skip, opts) {
    const id = String(songId == null ? '' : songId).trim();
    if (!/^\d{1,15}$/.test(id)) {
      const e = new Error('Only tracks with a NetEase song ID can be streamed online.');
      e.noSource = true;
      throw e;
    }
    const tried = {};
    (Array.isArray(skip) ? skip : []).forEach(function (s) { tried[String(s)] = true; });
    opts = opts || {};
    let gdError = null;
    if (!tried.gdstudio) {
      try {
        const data = await netFetchJsonDirect(
          'https://music-api.gdstudio.xyz/api.php?types=url&source=netease&id=' + encodeURIComponent(id) + '&br=320',
          { signal: opts.signal, timeout: Math.min(opts.timeout || 10000, 10000) }
        );
        if (data && typeof data.url === 'string' && /^https?:\/\//i.test(data.url)) {
          const br = Number(data.br);
          return {
            id: id,
            url: data.url,
            source: 'gdstudio',
            quality: Number.isFinite(br) && br > 0 ? br + ' kbps' : '',
            trial: false
          };
        }
        gdError = new Error('在线音源没有返回可播放地址。');
        gdError.noSource = true;
      } catch (err) {
        if (err && err.cancelled) throw err;
        gdError = err;
      }
    }
    if (!tried.qijieya) {
      return {
        id: id,
        url: 'https://api.qijieya.cn/meting/?server=netease&type=url&id=' + encodeURIComponent(id),
        source: 'qijieya',
        quality: '',
        trial: false
      };
    }
    if (!tried.injahow) {
      return {
        id: id,
        url: 'https://api.injahow.cn/meting/?type=url&id=' + encodeURIComponent(id),
        source: 'injahow',
        quality: '',
        trial: false
      };
    }
    if (gdError && gdError.cancelled) throw gdError;
    const finalErr = new Error('这首歌暂时找不到可播放的在线音源。');
    finalErr.noSource = true;
    throw finalErr;
  }

  /* ---- optional serverless login backend (online / standalone mode) ---- */
  function onlineReadAuth() {
    try {
      const raw = localStorage.getItem(ONLINE_NETEASE_AUTH_KEY);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      if (!saved || typeof saved.token !== 'string' || !saved.token) return null;
      return saved;
    } catch (err) {
      return null;
    }
  }

  function onlineSaveAuth(token, profile) {
    try {
      localStorage.setItem(ONLINE_NETEASE_AUTH_KEY, JSON.stringify({
        token: String(token),
        profile: profile || null,
        savedAt: Date.now()
      }));
    } catch (err) { /* storage can be unavailable in private mode */ }
  }

  function onlineClearAuth() {
    try { localStorage.removeItem(ONLINE_NETEASE_AUTH_KEY); } catch (err) { /* ignore */ }
  }

  function onlineApiJson(path, opts) {
    opts = opts || {};
    if (!ONLINE_API_BASE) return Promise.reject(netRemoteError('在线登录服务还没有配置，请稍后再试。'));
    return new Promise(function (resolve, reject) {
      const ctrl = new AbortController();
      const outer = opts.signal || null;
      let timedOut = false;
      const timer = window.setTimeout(function () {
        timedOut = true;
        try { ctrl.abort(); } catch (err) { /* already aborted */ }
      }, opts.timeout || 12000);
      function cleanup() {
        window.clearTimeout(timer);
        if (outer) outer.removeEventListener('abort', onOuterAbort);
      }
      function onOuterAbort() {
        try { ctrl.abort(); } catch (err) { /* already aborted */ }
      }
      if (outer) {
        if (outer.aborted) {
          cleanup();
          const e = new Error('Request cancelled');
          e.cancelled = true;
          reject(e);
          return;
        }
        outer.addEventListener('abort', onOuterAbort, { once: true });
      }
      const headers = { Accept: 'application/json' };
      if (opts.auth) {
        const saved = onlineReadAuth();
        if (saved && saved.token) headers.Authorization = 'Bearer ' + saved.token;
      }
      const init = {
        method: opts.method || 'GET',
        cache: 'no-store',
        headers: headers,
        signal: ctrl.signal
      };
      if (opts.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
      }
      fetch(ONLINE_API_BASE + path, init).then(function (res) {
        return res.text().then(function (text) {
          let data = null;
          if (text) {
            try { data = JSON.parse(text); } catch (err) { data = null; }
          }
          if (!res.ok) {
            const message = data && (data.message || data.error)
              ? String(data.message || data.error)
              : '在线登录服务请求失败（' + res.status + '）。';
            throw netRemoteError(message, { status: res.status, data: data });
          }
          if (data == null) throw netRemoteError('在线登录服务返回了空内容，请稍后再试。', { badReply: true });
          cleanup();
          resolve(data);
        });
      }).catch(function (err) {
        if (err && err.remote) { cleanup(); reject(err); return; }
        if (err && err.name === 'AbortError') {
          cleanup();
          if (timedOut) {
            reject(netRemoteError('在线登录服务响应超时，请稍后再试。', { timeout: true }));
          } else {
            const e = new Error('Request cancelled');
            e.cancelled = true;
            reject(e);
          }
          return;
        }
        cleanup();
        reject(netRemoteError('无法连接在线登录服务，请检查网络后重试。', { network: true }));
      });
    });
  }

  function remoteApiGet(path, opts) {
    opts = opts || {};
    let url;
    try { url = new URL(path, 'https://echos.invalid'); } catch (err) { return Promise.reject(netRemoteError('请求地址无效。')); }
    const p = url.pathname;

    if (p === '/api/netease/login/status') {
      const saved = onlineReadAuth();
      if (!ONLINE_API_BASE || !saved) {
        return Promise.resolve({ loggedIn: false, profile: null, verified: false, remote: true });
      }
      return onlineApiJson('/netease/login/status', { auth: true, timeout: 8000 }).then(function (data) {
        if (!data || !data.loggedIn) {
          onlineClearAuth();
          return { loggedIn: false, profile: null, verified: true, remote: true };
        }
        const profile = data.profile || saved.profile || null;
        if (data.session) onlineSaveAuth(data.session, profile);
        else if (profile) onlineSaveAuth(saved.token, profile);
        return { loggedIn: true, profile: profile, verified: !!data.verified, remote: true };
      }).catch(function (err) {
        if (err && err.status === 401) {
          onlineClearAuth();
          return { loggedIn: false, profile: null, verified: true, remote: true };
        }
        if (saved.profile) {
          return { loggedIn: true, profile: saved.profile, verified: false, remote: true };
        }
        return { loggedIn: false, profile: null, verified: false, remote: true };
      });
    }
    if (p === '/api/netease/login/qr/key') {
      return onlineApiJson('/netease/login/qr/key', { timeout: 15000 }).then(function (data) {
        if (!data || typeof data.key !== 'string' || !data.key ||
            typeof data.qrDataUrl !== 'string' || !/^data:image\//i.test(data.qrDataUrl)) {
          throw netRemoteError('在线登录服务没有返回可用的二维码，请稍后再试。', { badReply: true });
        }
        return data;
      });
    }
    if (p === '/api/netease/login/qr/check') {
      const key = url.searchParams.get('key') || '';
      if (!key) return Promise.reject(netRemoteError('登录二维码缺少校验参数，请刷新后重试。', { status: 400 }));
      return onlineApiJson('/netease/login/qr/check?key=' + encodeURIComponent(key), { timeout: 9000 }).then(function (data) {
        if (data && data.loggedIn) {
          if (typeof data.session !== 'string' || !data.session) {
            throw netRemoteError('登录成功但未收到登录凭证，请刷新二维码后再试。', { badReply: true });
          }
          onlineSaveAuth(data.session, data.profile || null);
          const safe = {};
          Object.keys(data).forEach(function (k) { if (k !== 'session') safe[k] = data[k]; });
          return safe;
        }
        return data;
      });
    }
    if (p === '/api/netease/logout') {
      onlineClearAuth();
      return Promise.resolve({ loggedIn: false, remote: true });
    }
    if (p === '/api/netease/search') {
      const query = (url.searchParams.get('q') || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!query) return Promise.reject(netRemoteError('请输入要搜索的专辑或歌手。', { status: 400 }));
      if (query.length > 100) return Promise.reject(netRemoteError('搜索内容太长了，请缩短后再试。', { status: 400 }));
      const limit = Math.min(30, Math.max(1, parseInt(url.searchParams.get('limit') || '12', 10) || 12));
      /* Prefer our own serverless proxy: it talks to NetEase directly, caches results
         and normalizes them. The public CORS relays below are only a fallback for
         deployments whose backend is missing or unreachable. */
      const fromOwnBackend = ONLINE_API_BASE
        ? onlineApiJson('/netease/search?q=' + encodeURIComponent(query) + '&limit=' + limit, {
            signal: opts.signal,
            timeout: Math.min(opts.timeout || 9000, 9000)
          }).then(function (data) {
            if (!data || !Array.isArray(data.albums)) {
              const bad = new Error('在线搜索服务返回了无效内容。');
              bad.badReply = true;
              throw bad;
            }
            const seen = {};
            const albums = [];
            data.albums.forEach(function (item) {
              if (!item || typeof item !== 'object') return;
              const id = netToId(item.id);
              if (!id || seen[id] || albums.length >= limit) return;
              seen[id] = true;
              albums.push(item);
            });
            return { source: 'netease', query: query, albums: albums, remote: true };
          })
        : Promise.reject(new Error('online backend not configured'));
      return fromOwnBackend.catch(function (ownErr) {
        if (ownErr && (ownErr.cancelled || ownErr.name === 'AbortError')) throw ownErr;
        const target = 'https://music.163.com/api/cloudsearch/pc?s=' + encodeURIComponent(query) + '&type=10&offset=0&limit=' + limit;
        return remoteFetchJson(target, {
          signal: opts.signal,
          timeout: opts.timeout,
          validate: function (payload) { return !!(payload && payload.result && Array.isArray(payload.result.albums)); }
        }).then(function (payload) { return netSearchResult(payload, query, limit); });
      });
    }
    if (p.indexOf('/api/netease/album/') === 0) {
      let id = '';
      try { id = decodeURIComponent(p.slice('/api/netease/album/'.length)); } catch (err) { id = ''; }
      id = id.trim();
      if (!/^\d{1,15}$/.test(id)) return Promise.reject(netRemoteError('专辑链接或 ID 不正确。', { status: 400 }));
      const fromOwnBackend = ONLINE_API_BASE
        ? onlineApiJson('/netease/album/' + encodeURIComponent(id), {
            signal: opts.signal,
            timeout: Math.min(opts.timeout || 9000, 9000)
          }).then(function (data) {
            if (!data || !data.album || typeof data.album !== 'object' || !Array.isArray(data.album.tracks)) {
              const bad = new Error('在线专辑服务返回了无效内容。');
              bad.badReply = true;
              throw bad;
            }
            return { source: 'netease', album: data.album, remote: true };
          })
        : Promise.reject(new Error('online backend not configured'));
      return fromOwnBackend.catch(function (ownErr) {
        if (ownErr && (ownErr.cancelled || ownErr.name === 'AbortError')) throw ownErr;
        const target = 'https://music.163.com/api/v1/album/' + id;
        return remoteFetchJson(target, {
          signal: opts.signal,
          timeout: opts.timeout,
          validate: function (payload) {
            return !!(payload && payload.album && (Array.isArray(payload.songs) || Array.isArray(payload.album.songs)));
          }
        }).then(function (payload) {
          return { source: 'netease', album: netAlbumDetail(payload, id), remote: true };
        });
      });
    }
    if (p === '/api/netease/playlist') {
      const id = (url.searchParams.get('id') || '').trim();
      if (!/^\d{1,15}$/.test(id)) return Promise.reject(netRemoteError('歌单 ID 格式不正确。', { status: 400 }));
      return onlineApiJson('/netease/playlist?id=' + encodeURIComponent(id), {
        auth: true,
        signal: opts.signal,
        timeout: Math.min(opts.timeout || 45000, 45000)
      }).then(function (data) {
        if (!data || !data.playlist || typeof data.playlist !== 'object' || !Array.isArray(data.albums)) {
          throw netRemoteError('在线歌单服务返回了无效内容，请稍后再试。', { badReply: true });
        }
        return Object.assign({}, data, { source: 'netease', remote: true });
      });
    }
    if (p === '/api/netease/user-albums') {
      const saved = onlineReadAuth();
      if (!ONLINE_API_BASE || !saved) {
        return Promise.reject(netRemoteError('读取网易云收藏需要先登录：请在 Echos 中扫码登录网易云音乐后再试。', { status: 401 }));
      }
      const uid = (url.searchParams.get('uid') || '').trim();
      if (uid && !/^\d{1,15}$/.test(uid)) {
        return Promise.reject(netRemoteError('用户 ID 格式不正确。', { status: 400 }));
      }
      return onlineApiJson('/netease/user-albums' + (uid ? '?uid=' + encodeURIComponent(uid) : ''), {
        auth: true,
        signal: opts.signal,
        timeout: Math.min(opts.timeout || 30000, 30000)
      }).then(function (data) {
        if (!data || !Array.isArray(data.albums)) {
          throw netRemoteError('在线收藏服务返回了无效内容，请稍后再试。', { badReply: true });
        }
        return Object.assign({}, data, { source: 'netease', remote: true });
      }).catch(function (err) {
        if (err && err.status === 401) onlineClearAuth();
        throw err;
      });
    }
    if (p === '/api/netease/albums') {
      const raw = (url.searchParams.get('ids') || '').split(',');
      const ids = [];
      for (let i = 0; i < raw.length; i++) {
        const id = raw[i].trim();
        if (!id) continue;
        if (!/^\d{1,15}$/.test(id)) {
          return Promise.reject(netRemoteError('Album ids must be numbers.', { status: 400 }));
        }
        if (ids.indexOf(id) < 0) ids.push(id);
      }
      if (!ids.length) return Promise.reject(netRemoteError('Missing album ids.', { status: 400 }));
      if (ids.length > 12) return Promise.reject(netRemoteError('At most 12 album ids per request.', { status: 400 }));
      return onlineApiJson('/netease/albums?ids=' + encodeURIComponent(ids.join(',')), {
        signal: opts.signal,
        timeout: Math.min(opts.timeout || 45000, 45000)
      }).then(function (data) {
        if (!data || !data.albums || typeof data.albums !== 'object' || Array.isArray(data.albums)) {
          throw netRemoteError('在线专辑服务返回了无效内容，请稍后再试。', { badReply: true });
        }
        return Object.assign({}, data, { source: 'netease', remote: true });
      });
    }
    if (p === '/api/netease/audio-url') {
      const id = (url.searchParams.get('id') || '').trim();
      const skip = (url.searchParams.get('skip') || '').split(',').filter(Boolean);
      const saved = onlineReadAuth();
      /* A signed-in listener gets the official authenticated source FIRST: its
         response carries the account's real entitlement (full track vs 30s trial).
         Public resolvers are still the fallback for tracks the account cannot
         unlock, and the only path for anonymous listeners (hosted official audio
         requires a session token). */
      const canUseOfficial = !!(ONLINE_API_BASE && saved && skip.indexOf('official') < 0);
      const tryPublic = function () { return netRemoteAudio(id, skip, opts); };
      if (!canUseOfficial) return tryPublic();
      return onlineApiJson('/netease/audio-url?id=' + encodeURIComponent(id), {
        auth: true,
        signal: opts.signal,
        timeout: Math.min(opts.timeout || 12000, 12000)
      }).then(function (data) {
        if (data && data.url && !data.trial) return data;
        if (data && data.url && data.trial) {
          /* The account only offers a preview here (expired login or no VIP
             entitlement for this track): prefer a full public source when one
             exists, otherwise fall back to the official preview. */
          return tryPublic().catch(function (publicErr) {
            if (publicErr && publicErr.cancelled) throw publicErr;
            return data;
          });
        }
        throw netRemoteError('官方音源没有返回可播放地址。', { badReply: true });
      }).catch(function (officialErr) {
        if (officialErr && officialErr.cancelled) throw officialErr;
        if (officialErr && officialErr.status === 401) onlineClearAuth();
        return tryPublic().catch(function (publicErr) {
          if (publicErr && publicErr.cancelled) throw publicErr;
          throw (publicErr && !publicErr.noSource) ? publicErr : officialErr;
        });
      });
    }
    if (p === '/api/netease/cover') {
      return Promise.reject(netRemoteError('单文件在线模式不使用本地封面代理。'));
    }
    return Promise.reject(netRemoteError('单文件在线模式不支持这个请求。'));
  }

  function recommendApi(path, opts) {
    opts = opts || {};
    if (!REMOTE_CAPABLE && !DEV_ONLINE) return requestJson(API_BASE + '/api' + path, opts);
    return resolveNetworkMode().then(function (mode) {
      if (mode === 'remote') return onlineApiJson(path, opts);
      return requestJson(LOCAL_API_BASE + '/api' + path, opts);
    });
  }

  function apiGet(path, opts) {
    opts = opts || {};
    if (/^https?:/i.test(path)) return requestJson(path, opts);
    if (!REMOTE_CAPABLE && !DEV_ONLINE) return requestJson(API_BASE + path, opts);
    return resolveNetworkMode().then(function (mode) {
      if (opts.signal && opts.signal.aborted) {
        const e = new Error('Request cancelled');
        e.cancelled = true;
        throw e;
      }
      if (mode === 'remote') return remoteApiGet(path, opts);
      return requestJson(LOCAL_API_BASE + path, opts);
    });
  }

  /* --------------------------------------------------------------------------
     HTTP API
     -------------------------------------------------------------------------- */
  function requestJson(url, opts) {
    opts = opts || {};
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = window.setTimeout(function () { timedOut = true; try { ctrl.abort(); } catch (err) {} }, opts.timeout || 15000);
    let onOuterAbort = null;
    if (opts.signal) {
      if (opts.signal.aborted) { try { ctrl.abort(); } catch (err) {} }
      else {
        onOuterAbort = function () { try { ctrl.abort(); } catch (err) {} };
        opts.signal.addEventListener('abort', onOuterAbort, { once: true });
      }
    }
    const cleanup = function () {
      window.clearTimeout(timer);
      if (opts.signal && onOuterAbort) opts.signal.removeEventListener('abort', onOuterAbort);
    };
    const init = { cache: 'no-store', signal: ctrl.signal, headers: { Accept: 'application/json' } };
    if (opts.method) init.method = String(opts.method).toUpperCase();
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    }
    return fetch(url, init)
      .then(function (res) {
        return res.text().then(function (text) {
          let data = null;
          if (text) { try { data = JSON.parse(text); } catch (err) { data = null; } }
          if (!res.ok) {
            let message = 'Request failed (' + res.status + ')';
            if (data && (data.message || data.error)) message = data.message || data.error;
            const e = new Error(message);
            e.status = res.status;
            e.data = data;
            e.isApi = true;
            throw e;
          }
          if (data == null) {
            const e = new Error('The service returned an empty reply.');
            e.badReply = true;
            throw e;
          }
          return data;
        });
      })
      .catch(function (err) {
        if (err && (err.isApi || err.badReply)) throw err;
        if (err && err.name === 'AbortError') {
          if (timedOut) { const e = new Error('Request timed out'); e.timeout = true; throw e; }
          const e2 = new Error('Request cancelled'); e2.cancelled = true; throw e2;
        }
        const e3 = new Error('Cannot reach the local Echos service');
        e3.network = true;
        throw e3;
      })
      .finally(cleanup);
  }

  function shortError(err) {
    if (!err) return '出了点问题，请再试一次。';
    if (err.cancelled) return '';
    if (err.remote) return err.message || '在线模式暂时不可用，请稍后再试。';
    if (err.timeout) return '请求超时了。网易云音乐或本地服务反应有点慢，请稍后再试。';
    if (err.network) return (REMOTE_CAPABLE || DEV_ONLINE)
      ? '在线模式：网络或公共代理暂时不可用，请稍后重试。'
      : '无法连接本地服务。请确认已运行 node server.mjs，然后再试一次。';
    if (err.status === 429) return '请求太频繁了，请稍等片刻再试。';
    if (err.status === 404) return '网易云音乐没有找到对应的内容（404）。';
    if (err.status === 400) return (err.data && err.data.message) || '请求格式不太对，请检查专辑链接或歌名后再试。';
    if (err.status) return '网易云音乐暂时没有回应（HTTP ' + err.status + '），请稍后再试。';
    if (err.badReply) return '服务返回了无法识别的内容，请稍后再试。';
    if (err.noSource) return '这首歌暂时找不到可播放的音源。';
    return err.message || '出了点问题，请再试一次。';
  }

  function parseAlbumId(text) {
    const s = String(text == null ? '' : text).trim();
    if (!s) return null;
    if (/^\d{4,}$/.test(s)) return s;
    let m = s.match(/\/album\/(\d+)/i);
    if (!m) m = s.match(/[?&#]id=(\d+)/i);
    if (m) return m[1];
    return null;
  }

  function albumToResult(raw, fallback) {
    raw = raw && typeof raw === 'object' ? raw : {};
    fallback = fallback && typeof fallback === 'object' ? fallback : {};
    const tracks = Array.isArray(raw.tracks) ? raw.tracks : [];
    const idVal = raw.id != null ? raw.id : (fallback.id != null ? fallback.id : '');
    return {
      id: String(idVal),
      name: String(raw.name || raw.title || fallback.name || 'Untitled').trim(),
      artist: String(
        raw.artist || (Array.isArray(raw.artists) ? raw.artists.join(' / ') : '') ||
        fallback.artist || 'Unknown artist'
      ).trim(),
      cover: String(raw.cover || raw.picUrl || fallback.cover || ''),
      year: Number(raw.year != null ? raw.year : (raw.releaseYear != null ? raw.releaseYear : fallback.year)) || null,
      releaseDate: String(raw.releaseDate || fallback.releaseDate || ''),
      trackCount: Number(raw.trackCount || tracks.length || fallback.trackCount) || 0,
      company: String(raw.company || fallback.company || ''),
      description: String(raw.description || raw.desc || fallback.description || ''),
      tracks: tracks,
      raw: raw
    };
  }

  /* --------------------------------------------------------------------------
     toasts + announcements
     -------------------------------------------------------------------------- */
  function showToast(message, opts) {
    opts = opts || {};
    if (!dom.toastStack) return;
    while (dom.toastStack.children.length >= 3) dom.toastStack.firstElementChild.remove();
    const el = document.createElement('div');
    el.className = 'toast' + (opts.plain ? ' toast--plain' : '');
    if (opts.actionLabel) el.classList.add('toast--action');
    const iconName = opts.icon || 'info';
    if (ICON[iconName]) {
      const ico = document.createElement('span');
      ico.className = 'toast-ico';
      ico.innerHTML = ICON[iconName];
      el.appendChild(ico);
    }
    const text = document.createElement('span');
    text.className = 'toast-text';
    text.textContent = String(message == null ? '' : message);
    el.appendChild(text);
    let done = false;
    let timer = 0;
    const dismiss = function () {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      el.classList.add('is-leaving');
      window.setTimeout(function () { el.remove(); }, 280);
    };
    if (opts.actionLabel && typeof opts.onAction === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = opts.actionLabel;
      btn.addEventListener('click', function () {
        if (done) return;
        window.clearTimeout(timer);
        try { opts.onAction(); } finally { dismiss(); }
      });
      el.appendChild(btn);
    }
    dom.toastStack.appendChild(el);
    timer = window.setTimeout(dismiss, opts.duration || (opts.actionLabel ? 7000 : 3600));
  }

  function announce(message) {
    if (!dom.liveRegion) return;
    dom.liveRegion.textContent = '';
    window.setTimeout(function () { dom.liveRegion.textContent = message; }, 30);
  }

  /* --------------------------------------------------------------------------
     search helpers (markup + state machinery shared with Part 4)
     -------------------------------------------------------------------------- */
  function setAudioSettingsUI() {
    if (dom.volume) {
      dom.volume.value = String(state.muted ? 0 : state.volume);
      dom.volume.style.setProperty('--vol', Math.round((state.muted ? 0 : state.volume) * 100) + '%');
      dom.volume.setAttribute('aria-valuetext', Math.round((state.muted ? 0 : state.volume) * 100) + '%');
    }
    if (dom.muteBtn) {
      dom.muteBtn.innerHTML = state.muted ? ICON.mute : ICON.volume;
      dom.muteBtn.setAttribute('aria-label', state.muted ? '取消静音' : '静音');
      dom.muteBtn.setAttribute('title', state.muted ? 'Unmute (M)' : 'Mute (M)');
      dom.muteBtn.setAttribute('aria-pressed', String(state.muted));
    }
  }

  /* expose the shared surface (app.js is loaded in the same global scope and
     simply references these identifiers; window.Echos is a small debug hook) */
  window.Echos = {
    version: '1.1.3',
    keys: { STORAGE_KEY: STORAGE_KEY, LEGACY_KEY: LEGACY_KEY, INFO_KEY: INFO_KEY, SEARCH_HISTORY_KEY: SEARCH_HISTORY_KEY, SEARCH_PRESETS_HIDDEN_KEY: SEARCH_PRESETS_HIDDEN_KEY, API_BASE: API_BASE, LOCAL_API_BASE: LOCAL_API_BASE },
    get networkMode() { return NET.mode; },
    get devOnline() { return DEV_ONLINE; },
    get devModeAvailable() { return !REMOTE_CAPABLE; },
    get publishedStandalone() { return PUBLISHED_STANDALONE; },
    resolveNetworkMode: resolveNetworkMode,
    state: state, get catalog() { return catalog; }, get player() { return player; },
    get inspect() { return inspect; }, get packing() { return packing; },
    get scene() { return scene; }, get booted() { return booted; },
    getAlbum: getAlbum,
    allAlbums: allAlbums,
    registerRecommendationAlbum: registerRecommendationAlbum,
    recommendApi: recommendApi,
    /* multi-disc helpers (1.1.3) */
    discOfTrack: discOfTrack,
    albumDiscs: albumDiscs,
    discsOfAlbum: albumDiscs,
    tracksByDisc: tracksByDisc,
    firstIndexOfDisc: firstIndexOfDisc,
    albumNeedsDiscRepair: albumNeedsDiscRepair,
    albumNeedsDescriptionRefresh: albumNeedsDescriptionRefresh,
    repairStaleDiscs: repairStaleDiscs,
    repairFallbackPalettes: repairFallbackPalettes,
    saveState: saveState,
    fmtTime: fmtTime, shortError: shortError
  };
  /* 1.1.2 batch 3 data management (long-press logo → 数据管理). Community calls
     refresh() then location.reload(); resetSite() only clears `echos.*` data and
     returns, then community reloads. */
  window.EchosInfo = {
    refresh: refreshInfo,
    clear: clearInfo,
    resetSite: resetSite,
    logout: function () { return apiGet('/api/netease/logout', { timeout: 8000 }); },
    key: INFO_KEY
  };
  /* extras.js's liner reader resolves albums through window.getAlbum; keep
     recommendation snapshots and library records reachable from there. */
  window.getAlbum = getAlbum;

  /* The dev-only data-source switch lives in the Echo Community modal and is
     rendered ONLY after the server has verified the logged-in NetEase account
     as the admin (community.js checks /community/admin). The URL parameter
     stays the source of truth; the button just toggles ?mode=online and
     reloads. `devModeAvailable` is false on the published standalone page,
     where there is no local service to switch back to. */

  /* core.js is a classic script: its top-level declarations share the global
     lexical scope with app.js, which is loaded after it. */
