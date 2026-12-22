
  /* v1.1.3 snow easter egg: a track whose name contains "Christmas" or "Xmas"
     (case-insensitive) lets white snow dots drift down over the playing stage.
     The canvas lives between the ambient wall and the inspect/player layers;
     stop spawning at track end, but let existing flakes finish falling out. */
  const SNOW_TRACK_RE = /(?:christmas|xmas)/i;
  const SNOW_RATE = 13;
  const SNOW_MAX = 220;
  let snowState = { raf: 0, last: 0, particles: [], spawning: false, acc: 0, w: 0, h: 0 };

  /* ==========================================================================
     THEME / BOOT / CHROME
     ========================================================================== */
  function applyTheme(theme, opts) {
    opts = opts || {};
    state.theme = theme === 'night' ? 'night' : 'day';
    document.documentElement.dataset.theme = state.theme;
    dom.themeBtn.setAttribute('aria-checked', String(state.theme === 'night'));
    dom.themeBtn.setAttribute('title', state.theme === 'night' ? 'Switch to daylight' : 'Switch to night');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', state.theme === 'night' ? '#12100e' : '#f2ede3');
    if (opts.persist !== false) saveState();
    if (opts.announce) announce(state.theme === 'night' ? 'Night mode' : 'Day mode');
  }

  function showBootError(err) {
    console.error('[Echos] boot failed:', err);
    dom.app.dataset.boot = 'error';
    dom.loader.classList.add('is-error');
    dom.loaderError.hidden = false;
    dom.loaderErrorText.textContent = (err && err.message) || 'Something went wrong while opening the record shelf.';
  }

  function setBootReady() {
    if (booted) return;
    booted = true;
    dom.app.dataset.boot = 'ready';
    window.setTimeout(() => {
      if (dom.loader) dom.loader.setAttribute('aria-hidden', 'true');
      if (scene === 'shelf') startEntrance();
      else if (scene === 'wall') { entranceDone = true; renderWall(); updateChrome(); }
      startChromeIntro();
      window.setTimeout(showFirstHintOnce, 1500);
    }, 650);
  }

  /* On every page load, briefly reveal the top bar and the library dock so
     visitors can see that both edges are interactive; they fade back out
     after 1.5s. The classes are also mirrored on <html> because the library
     dock lives outside .app. Normal hover / focus rules take over afterwards. */
  function startChromeIntro() {
    if (chromeIntroTimer) window.clearTimeout(chromeIntroTimer);
    dom.app.classList.add('is-chrome-intro');
    document.documentElement.classList.add('is-chrome-intro');
    chromeIntroTimer = window.setTimeout(() => {
      chromeIntroTimer = 0;
      dom.app.classList.remove('is-chrome-intro');
      document.documentElement.classList.remove('is-chrome-intro');
    }, 1500);
  }

  function showFirstHintOnce() {
    if (!dom.firstHint || hintTimer) return;
    if (scene !== 'shelf' && scene !== 'wall') return;
    dom.firstHint.classList.add('is-visible');
    hintTimer = window.setTimeout(() => {
      dom.firstHint.classList.remove('is-visible');
      hintTimer = 0;
    }, 3600);
  }

  function setAppScene(name) {
    scene = name;
    dom.app.dataset.scene = name;
    if (name === 'shelf' || name === 'wall') dom.app.dataset.view = state.view;
    /* the inspect dock (and its bottom-edge peek) belongs to the inspect scene:
       leaving inspect must drop the peek class immediately, otherwise a cursor
       still parked on the Play button keeps the dock on screen in the player */
    if (name !== 'inspect') dom.app.classList.remove('is-peek-dock');
    updateDockVisibility();
    syncRecommendationChrome();
    /* 1.1.3: the snow easter egg only lives on the playing stage */
    if (typeof syncSnowParticles === 'function') syncSnowParticles();
  }
  function updateDockVisibility() {
    const show = scene === 'inspect' && !busy && !searchOpen && !deckPeek && !caseDiscDrag && !loginOpen && !inspect.locked;
    dom.app.classList.toggle('is-dock-visible', !!show);
    /* the bottom-edge peek is a stand-in for is-dock-visible, never an override:
       once the dock must hide (Play, scene switch, packing) its peek class goes
       with it, otherwise a pointer resting on the Play button keeps the dock
       on screen through the whole playing transition. */
    if (!show) dom.app.classList.remove('is-peek-dock');
    dom.dock.setAttribute('aria-hidden', String(!show));
    dom.dock.inert = !show;
    renderDock();
    syncReturnPrompt();
  }
  function updateChrome() {
    updateDockVisibility();
  }

  /* v1.1.3: libraries over 150 albums are wall-only. A shelf with hundreds of
     full 3D jewel cases is too costly to build and scroll, so above the limit
     the shelf view is unavailable and the cover wall is the only library view. */
  const SHELF_ALBUM_LIMIT = 150;
  function shelfModeAllowed() {
    return !catalog || catalog.length <= SHELF_ALBUM_LIMIT;
  }
  function syncShelfAvailability() {
    const allowed = shelfModeAllowed();
    dom.viewBtns.forEach((b) => {
      if (b.dataset.view !== 'shelf') return;
      b.hidden = !allowed;
      b.disabled = !allowed;
      if (b.dataset.view === 'shelf') b.title = allowed ? '' : 'Libraries over ' + SHELF_ALBUM_LIMIT + ' albums are wall-only';
    });
    const layoutWrap = dom.layoutBtn && dom.layoutBtn.closest ? dom.layoutBtn.closest('.layout-wrap') : null;
    if (layoutWrap) layoutWrap.hidden = !allowed;
    if (!allowed) closeLayoutMenu();
  }

  function syncTopbarControls() {
    syncShelfAvailability();
    dom.viewBtns.forEach((b) => {
      const active = b.dataset.view === state.view;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    dom.sortLabel.textContent = SORT_LABELS[state.sort] || 'Curated';
    dom.sortItems.forEach((it) => {
      const active = it.dataset.sort === state.sort;
      it.classList.toggle('is-active', active);
      it.setAttribute('aria-selected', String(active));
    });
    if (dom.layoutLabel) dom.layoutLabel.textContent = LAYOUT_LABELS[state.layout] || 'Front';
    if (dom.layoutItems) dom.layoutItems.forEach((it) => {
      const active = it.dataset.layout === state.layout;
      it.classList.toggle('is-active', active);
      it.setAttribute('aria-selected', String(active));
    });
  }

  function openSortMenu() {
    closeLayoutMenu();
    dom.sortMenu.hidden = false;
    dom.sortBtn.setAttribute('aria-expanded', 'true');
    dom.app.classList.add('is-peek-top');
  }
  function closeSortMenu() {
    if (dom.sortMenu.hidden) return;
    dom.sortMenu.hidden = true;
    dom.sortBtn.setAttribute('aria-expanded', 'false');
    refreshTopPeek();
  }
  function toggleSortMenu() { if (dom.sortMenu.hidden) openSortMenu(); else closeSortMenu(); }
  function openLayoutMenu() {
    if (!dom.layoutMenu) return;
    if (!shelfModeAllowed()) return;
    closeSortMenu();
    dom.layoutMenu.hidden = false;
    dom.layoutBtn.setAttribute('aria-expanded', 'true');
    dom.app.classList.add('is-peek-top');
  }
  function closeLayoutMenu() {
    if (!dom.layoutMenu || dom.layoutMenu.hidden) return;
    dom.layoutMenu.hidden = true;
    dom.layoutBtn.setAttribute('aria-expanded', 'false');
    refreshTopPeek();
  }
  function toggleLayoutMenu() { if (dom.layoutMenu.hidden) openLayoutMenu(); else closeLayoutMenu(); }
  function closeMenus() { closeSortMenu(); closeLayoutMenu(); }
  function refreshTopPeek() {
    const anyOpen = (dom.sortMenu && !dom.sortMenu.hidden) || (dom.layoutMenu && !dom.layoutMenu.hidden);
    if (anyOpen) return;
    if (pointer.y > 100 && !dom.topbar.matches(':hover') && !topbarHoldsFocus()) dom.app.classList.remove('is-peek-top');
  }

  /* ==========================================================================
     SORT / VIEW / LIBRARY RENDERING
     ========================================================================== */
  function applySort(value) {
    closeMenus();
    if (!SORTS.includes(value) || value === state.sort) return;
    if (!entranceDone) finishEntranceInstant();
    state.sort = value;
    saveState();
    buildCatalog();
    renderWall();
    rebuildShelf(false);
    syncTopbarControls();
    if (scene === 'shelf') {
      shelfSlots.forEach((s) => { s.el.classList.add('is-ready'); });
      layoutShelf();
      syncHoverCardAfterLayout();
    }
    announce('Sorted by ' + SORT_LABELS[value]);
  }

  function applyLayout(value) {
    closeMenus();
    if (!shelfModeAllowed()) return;
    if (!LAYOUTS.includes(value) || value === state.layout) return;
    if (scene === 'shelf' && busy) return;
    if (scene === 'inspect' || scene === 'playing') return;
    if (!entranceDone) finishEntranceInstant();
    state.layout = value;
    saveState();
    hideHoverCard();
    cancelShelfCameraGesture();
    resetShelfCamera({ direct: true });
    dom.shelf.classList.add('is-layout-animating');
    layoutShelf();
    syncTopbarControls();
    window.clearTimeout(layoutAnimTimer);
    const timeout = reduceMotion.matches ? 0 : 880;
    if (reduceMotion.matches) dom.shelf.classList.remove('is-layout-animating');
    layoutAnimTimer = window.setTimeout(() => {
      dom.shelf.classList.remove('is-layout-animating');
      if (scene === 'shelf') { layoutShelf(); applyParallaxToAll(); syncHoverCardAfterLayout(); }
    }, timeout);
    announce('Shelf display: ' + (LAYOUT_LABELS[value] || value));
  }

  function switchLibraryView(view, opts) {
    opts = opts || {};
    view = view === 'wall' ? 'wall' : 'shelf';
    if (view === 'shelf' && !shelfModeAllowed()) {
      if (opts.user) announce('Libraries over ' + SHELF_ALBUM_LIMIT + ' albums are wall-only');
      view = 'wall';
    }
    if (scene !== 'shelf' && scene !== 'wall') return;
    if (state.view === view && (scene === view)) { if (opts.user) return; }
    if (view === 'wall' && !entranceDone) finishEntranceInstant();
    state.view = view;
    hideHoverCard();
    if (view === 'shelf') { cancelShelfCameraGesture(); resetShelfCamera({ direct: true }); }
    closeMenus();
    dom.app.dataset.view = view;
    dom.shelfScene.hidden = view !== 'shelf';
    dom.wallScene.hidden = view !== 'wall';
    setAppScene(view);
    syncTopbarControls();
    if (view === 'wall') {
      renderWall();
      entranceDone = true;
    } else {
      if (!entranceDone) {
        if (booted) startEntrance();
      } else {
        shelfSlots.forEach((s) => s.el.classList.add('is-ready'));
        layoutShelf();
      }
    }
    if (opts.persist !== false) saveState();
    announce(view === 'wall' ? 'Cover wall' : 'Shelf');
  }

  /* ---------- edge peek ---------- */
  let edgeScheduled = false;
  /* Keyboard focus keeps the top bar pinned; a pointer press releases it.
     :focus-visible tells the two apart even while a clicked button keeps focus. */
  let topbarKeyFocus = false;
  function topbarHoldsFocus() {
    const active = document.activeElement;
    if (!active || active === document.body || !dom.topbar.contains(active)) return false;
    if (topbarKeyFocus) return true;
    try { return active.matches(':focus-visible'); } catch (err) { return false; }
  }
  function recRailIsOpen() {
    return !!(dom.recRail && !dom.recRail.hidden && dom.recRail.classList.contains('is-open'));
  }
  /* Any open modal dialog owns the pointer: moving inside it must not reveal
     the top bar (or the inspect dock) behind the overlay. */
  function modalDialogOpen() {
    const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
    for (let i = 0; i < dialogs.length; i++) {
      const el = dialogs[i];
      if (!el.getClientRects().length) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility !== 'hidden' && cs.display !== 'none') return true;
    }
    return false;
  }
  function updateEdgePeek() {
    edgeScheduled = false;
    if (searchOpen || modalDialogOpen()) { dom.app.classList.remove('is-peek-top', 'is-peek-dock'); return; }
    const sortOpen = dom.sortMenu && !dom.sortMenu.hidden;
    const layoutOpen = dom.layoutMenu && !dom.layoutMenu.hidden;
    const topActive = dom.topbar.matches(':hover') || topbarHoldsFocus() || sortOpen || layoutOpen;
    /* A full-height recommendation rail and the top bar must never be visible
       together: the rail owns the left edge while the pointer is inside it. */
    const railOpen = recRailIsOpen();
    const nearTop = !railOpen && (topActive || (pointer.y != null && pointer.y <= (sortOpen || layoutOpen ? 200 : 84)));
    dom.app.classList.toggle('is-peek-top', !!nearTop);
    /* edge-peek only while the dock actually has actions to offer: not during a
       Play flight (busy / peek stage) or while the case is locked */
    const dockCanPeek = scene === 'inspect' && !busy && !deckPeek && !caseDiscDrag && !inspect.locked;
    dom.app.classList.toggle('is-peek-dock', !!dockCanPeek && pointer.y >= window.innerHeight - 104);
  }
  function scheduleEdge() {
    if (edgeScheduled) return;
    edgeScheduled = true;
    requestAnimationFrame(updateEdgePeek);
  }

  /* ==========================================================================
     COVER WALL
     ========================================================================== */
  const WALL_RATIOS = [1, 1.25, 0.8, 1.3333, 0.8333, 0.75, 1.2, 1];
  let wallCols = 0;

  function wallColumnCount() {
    const w = window.innerWidth || 1256;
    if (w <= 560) return 2;
    if (w <= 820) return 3;
    if (w <= 980) return 4;
    return 5;
  }

  /* 15 · A cover wall of real sleeves: every tile keeps its cover's original
     aspect ratio (never cropped). Each column is an equal-width masonry stack;
     cards are placed into whichever column is currently shortest so the ragged
     bottom stays minimal. The old ratio weights live on as a fallback until an
     image reports its natural size. */
  const wallImageAspect = new Map(); // cover src -> measured width / height
  const wallAlbumAspect = new Map(); // album id -> measured width / height

  function wallAspectFor(album) {
    const key = String(album.id);
    if (wallAlbumAspect.has(key)) return wallAlbumAspect.get(key);
    const src = album.cover ? String(album.cover) : '';
    if (src && wallImageAspect.has(src)) return wallImageAspect.get(src);
    const w = Number(album.coverWidth || album.width || 0);
    const h = Number(album.coverHeight || album.height || 0);
    if (w > 0 && h > 0) return w / h;
    return 1;
  }

  function measureWallTile(tile) {
    const img = tile.querySelector('.wall-img');
    if (!img) return;
    const apply = function () {
      if (img.naturalWidth > 1 && img.naturalHeight > 1) {
        const r = img.naturalWidth / img.naturalHeight;
        tile.style.setProperty('--ar', r.toFixed(5));
        tile.classList.add('is-measured');
        wallAlbumAspect.set(String(tile.dataset.wallId), r);
        if (img.getAttribute('src')) wallImageAspect.set(img.getAttribute('src'), r);
      }
    };
    if (img.complete && img.naturalWidth > 1) apply();
    else img.addEventListener('load', apply, { once: true });
  }

  function renderWall() {
    if (!dom.wall) return;
    const empty = catalog.length === 0;
    wallCols = wallColumnCount();
    dom.wallEmpty.hidden = !empty;
    dom.wall.classList.toggle('is-empty', empty);
    dom.wallRestoreBtn.hidden = removedSeeds.size === 0;
    if (empty) { dom.wall.innerHTML = ''; return; }
    // greedy shortest-column placement, measured in units of column width
    const columns = Array.from({ length: wallCols }, () => ({ items: [], h: 0 }));
    catalog.forEach((a, i) => {
      let target = columns[0];
      for (let c = 1; c < columns.length; c++) if (columns[c].h < target.h - 1e-6) target = columns[c];
      target.items.push({ a, i });
      target.h += 1 / wallAspectFor(a);
    });
    dom.wall.innerHTML = columns.map((col, ci) => {
      return '<div class="wall-col" data-col="' + ci + '">' + col.items.map(({ a, i }) => {
        const up = a.cover ? coverUrl(a, 600) : '';
        const ar = wallAspectFor(a);
        const style = '--i:' + i + ';--ar:' + ar.toFixed(5) + ';' + styleString(paletteVars(a.palette, a.focal));
        return '<button class="wall-tile" type="button" data-wall-id="' + esc(a.id) + '" style="' + esc(style) + '" aria-label="' + esc(a.name + ' — ' + a.artist + '. Open record.') + '">' +
          '<span class="wall-fallback" aria-hidden="true">' + esc(letterOf(a.name)) + '</span>' +
          (up ? '<img class="wall-img" src="' + esc(up) + '" alt="" loading="lazy" decoding="async" draggable="false" onerror="this.closest(\'.wall-tile\').classList.add(\'img-broken\')">' : '') +
          '<span class="wall-caption"><strong>' + esc(a.name) + '</strong><span>' + esc(a.artist) + (a.releaseYear ? ' · ' + a.releaseYear : '') + '</span></span>' +
          '</button>';
      }).join('') + '</div>';
    }).join('');
    Array.prototype.forEach.call(dom.wall.querySelectorAll('.wall-tile'), measureWallTile);
  }

  function styleString(vars) {
    return Object.keys(vars).map((k) => k + ':' + vars[k]).join(';');
  }

  /* ==========================================================================
     SHELF — face-out jewel cases
     ========================================================================== */
  /* The closed jewel case — the very same 340×300×30 model the inspect stage
     uses (.insp-base + .insp-lid), minus everything hidden in the closed view.
     Shelf slots and the fly clones render this so a click never swaps models. */
  /* The back cover of the base — exactly the artwork the inspect stage shows
     when the case turns around. The shelf renders the same thing so a side-on
     case never falls back to a bare black shell that the selected model lacks. */
  function caseBackMarkup(album, opts) {
    opts = opts || {};
    const back = album.cover ? coverUrl(album, 520) : '';
    const p = album.palette;
    const sw = (p.swatch || []).slice(0, 4);
    const loading = opts.lazy ? ' loading="lazy" decoding="async"' : '';
    return (back ? '<img class="back-art" src="' + esc(back) + '" alt="" draggable="false"' + loading + ' onerror="this.style.opacity=0">' : '') +
      '<span class="back-wash"></span>' +
      '<span class="back-rule"></span>' +
      '<div class="back-layout">' +
        '<p class="back-eyebrow"><span>Echos</span><em>' + esc(album.catalog) + '</em></p>' +
        '<p class="back-title">' + esc(album.name) + '</p>' +
        '<p class="back-artist">' + esc(album.artist) + (album.releaseYear ? ' <i>·</i> ' + esc(String(album.releaseYear)) : '') + '</p>' +
        '<div class="back-foot"><span class="back-line"></span><span class="back-note">Stereo · 44.1 kHz · Compact Disc</span><span class="back-swatches">' + sw.map(function (c) { return '<i style="background:' + esc(c) + '"></i>'; }).join('') + '</span></div>' +
      '</div>';
  }

  /* v112 batch4 #8: the printed inside-back board of a multi-disc sleeve. The
     disc-art module (polish) owns the concise print; until it ships (or if it
     throws) the built-in back-cover print is used, so the case never renders an
     empty inside back. Both the live inspect rig and the closed/flight models
     call this so every clone shows the same board. */
  function caseInsideBackMarkup(album, opts) {
    try {
      const art = window.EchosDiscArt;
      if (art && typeof art.backInsideMarkup === 'function') {
        const html = art.backInsideMarkup(album, opts || {});
        if (html) return html;
      }
    } catch (err) { /* fall through to the built-in print */ }
    return caseBackMarkup(album, opts);
  }

  /* Tray + disc inside the base. Inspect builds the live copy (ids / button role);
     the return flights carry an inert copy so the CD stays inside its case until
     the case lands, instead of blinking out at the start of the animation. */
  function caseTrayMarkup(album, opts) {
    opts = opts || {};
    /* Multi-disc pages carry one tray per face: data-case-disc names the disc
       on that face (single-disc keeps the legacy ids for old selectors). */
    const discNo = Math.max(1, Math.round(Number(opts.disc) || 1));
    const multiFace = opts.disc != null;
    const ids = opts.live && !multiFace;
    const attrs = ' data-case-disc="' + discNo + '"';
    return '<div class="tray-well"></div><div class="tray-notch"></div><div class="tray-hub"></div>' +
      '<div class="in-tray"' + attrs + (ids ? ' id="inTray"' : '') + (opts.live ? ' role="button" tabindex="-1" aria-label="Lift the disc out"' : ' aria-hidden="true"') + '>' +
        '<div class="disc"' + attrs + (ids ? ' id="trayDisc"' : '') + '>' + discInnerMarkup(album) + '</div>' +
      '</div>';
  }

  function caseModelMarkup(album, opts) {
    opts = opts || {};
    const cover = album.cover ? coverUrl(album, 700) : '';
    const loading = opts.lazy ? ' loading="lazy" decoding="async"' : '';
    const multi = caseIsMulti(album);
    /* v112 batch3 #13: flight clones of a sleeve carry the same printed leaves
       as the open inspect rig (folded at opts.page), so the page art never
       vanishes while the lid closes on the way back to the shelf. */
    /* v112 batch7 #1: single-disc flight clones (shelf/wall return) also carry
       the tray-page art so it no longer vanishes the moment the rig hands off. */
    const inner = multi && opts.tray
      ? casePagesMarkup(album, opts.page || 0, { live: false })
      : (opts.tray ? casePageArtMarkup(album, 1) + caseTrayMarkup(album) : '');
    return '<div class="inspect-case' + (multi ? ' is-multi' : '') + '" aria-hidden="true">' +
      '<div class="insp-base' + (multi ? ' is-multidisc' : '') + '">' +
        '<div class="ib-face ib-front">' + (multi ? caseInsideBackMarkup(album, opts) : '') + '</div>' +
        '<div class="ib-face ib-back">' + caseBackMarkup(album, opts) + '</div>' +
        '<div class="ib-face ib-left"></div><div class="ib-face ib-right"></div>' +
        '<div class="ib-face ib-top"></div><div class="ib-face ib-bottom"></div>' +
        inner +
      '</div>' +
      '<div class="insp-lid">' +
        '<div class="lid-face lf-front">' +
          '<span class="case-fallback">' + esc(letterOf(album.name)) + '</span>' +
          (cover ? '<img class="cover-img" src="' + esc(cover) + '" alt="" draggable="false"' + loading + ' onerror="this.closest(\'.lf-front\').classList.add(\'img-broken\')">' : '') +
        '</div>' +
        '<div class="lid-face lf-back">' + bookletMarkup(album, { lazy: !!opts.lazy }) + '</div>' +
        '<div class="lid-face lf-left"></div><div class="lid-face lf-right"></div>' +
        '<div class="lid-face lf-top"></div><div class="lid-face lf-bottom"></div>' +
      '</div>' +
    '</div>';
  }

  function slotMarkup(album, index) {
    const vars = paletteVars(album.palette, album.focal);
    const style = '--i:' + index + ';' + styleString(vars);
    const label = '「' + album.name + '」 — ' + album.artist + (album.releaseYear ? ', ' + album.releaseYear : '') + '. ' + album.catalog + '. Pull out to inspect.';
    return '<button class="slot" type="button" data-slot-id="' + esc(album.id) + '" style="' + esc(style) + '" aria-label="' + esc(label) + '">' +
      '<span class="slot-shadow" aria-hidden="true"></span>' +
      '<span class="slot-stage" aria-hidden="true">' +
        caseModelMarkup(album, { lazy: true }) +
      '</span>' +
    '</button>';
  }

  function rebuildShelf(entrance) {
    shelfEntranceToken++;
    cancelShelfAnimations();
    cancelShelfSettle();
    dom.hoverCard.classList.remove('is-visible');
    dom.hoverCard.setAttribute('aria-hidden', 'true');
    activeSlot = null; hoveredId = null;
    dom.shelf.classList.remove('is-shelving', 'is-layout-animating');
    window.clearTimeout(layoutAnimTimer);
    cancelShelfCameraGesture();
    resetShelfCamera({ direct: true });
    if (!shelfModeAllowed()) {
      dom.shelf.innerHTML = '';
      dom.shelf.dataset.layout = state.layout;
      shelfSlots = [];
      return;
    }
    dom.shelf.dataset.layout = state.layout;
    dom.shelf.innerHTML = catalog.map((a, i) => slotMarkup(a, i)).join('');
    shelfSlots = $$('.slot', dom.shelf).map((el) => {
      const rec = { el, id: el.dataset.slotId, album: getAlbum(el.dataset.slotId) };
      el.dataset.index = String(shelfSlots.length);
      bindSlotEvents(rec);
      return rec;
    });
  }

  function renderShelf(opts) {
    opts = opts || {};
    rebuildShelf(!!opts.entrance);
  }

  function cancelShelfAnimations() {
    if (!dom.shelf) return;
    shelfSlots.forEach((s) => { if (s.anim) { try { s.anim.cancel(); } catch (err) { /* ignore */ } s.anim = null; } });
  }

  function bindSlotEvents(rec) {
    const { el, album } = rec;
    el.style.transform = 'none';
    el.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'touch' || !entranceDone || dom.shelf.classList.contains('is-shelving') || busy || scene !== 'shelf') return;
      if (activeSlot && activeSlot !== rec) activeSlot.el.classList.remove('is-hover');
      activeSlot = rec;
      el.classList.add('is-hover');
      hoveredId = rec.id;
      clearTimeout(hoverHideTimer);
      showHoverCard(rec);
    });
    el.addEventListener('pointerleave', () => {
      el.classList.remove('is-hover');
      if (activeSlot === rec) { activeSlot = null; hoveredId = null; }
      hoverHideTimer = window.setTimeout(() => { if (!activeSlot) hideHoverCard(); }, 80);
      if (pointerDown && pointerDown.slot === rec) el.classList.remove('is-pressed');
    });
    el.addEventListener('focus', () => {
      if (!entranceDone || dom.shelf.classList.contains('is-shelving') || busy || scene !== 'shelf') return;
      if (el.matches(':focus-visible')) {
        if (activeSlot && activeSlot !== rec) activeSlot.el.classList.remove('is-hover');
        activeSlot = rec; el.classList.add('is-hover'); hoveredId = rec.id;
        showHoverCard(rec);
      }
    });
    el.addEventListener('blur', () => {
      if (activeSlot === rec) { activeSlot = null; hoveredId = null; hideHoverCard(); }
      el.classList.remove('is-hover');
    });
    el.addEventListener('pointerdown', (e) => {
      if (e.button != null && e.button !== 0) return;
      if (!entranceDone || busy) return;
      pointerDown = { slot: rec, id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, type: e.pointerType };
      el.classList.add('is-pressed');
      hideHoverCardSoon();
    });
    el.addEventListener('pointerup', (e) => {
      if (pointerDown && pointerDown.slot === rec && pointerDown.id === e.pointerId) {
        el.classList.remove('is-pressed');
        if (pointerDown.moved) suppressClickUntil = performance.now() + 350;
        pointerDown = null;
      }
    });
    el.addEventListener('pointercancel', () => { el.classList.remove('is-pressed'); pointerDown = null; });
    el.addEventListener('click', (e) => {
      if (performance.now() < suppressClickUntil) { e.preventDefault(); return; }
      if (!entranceDone || busy) return;
      openInspect(rec.id, { origin: 'shelf' });
    });
  }

  function hideHoverCardSoon() {
    window.setTimeout(() => { if (!activeSlot && !pointerDown) hideHoverCard(); }, 40);
  }

  function showHoverCard(rec) {
    const a = rec.album;
    if (!a || !entranceDone) return;
    const r = rec.el.getBoundingClientRect();
    dom.hoverKicker.textContent = a.catalog + ' · ' + (a.releaseYear || '—');
    /* Long names: protection.js clamps the title to fit the card (` …`);
       the full name stays available via title / aria-label when clamped. */
    const fitHoverTitle = window.EchosProtection && window.EchosProtection.hoverTitle;
    const hoverFull = String(a.name == null ? '' : a.name).replace(/\s+/g, ' ').trim();
    const hoverName = fitHoverTitle ? fitHoverTitle(a.name) : a.name;
    dom.hoverTitle.textContent = hoverName;
    /* Longer names get a smaller face and a third line instead of being cut
       at 20 characters; the clamp itself is still the final guard. */
    const hoverChars = Array.from(hoverFull).length;
    dom.hoverTitle.classList.toggle('is-long', hoverChars > 20);
    dom.hoverTitle.classList.toggle('is-xlong', hoverChars > 28);
    if (hoverName !== hoverFull) dom.hoverTitle.setAttribute('aria-label', a.name);
    else dom.hoverTitle.removeAttribute('aria-label');
    dom.hoverSub.textContent = a.artist + ' · ' + a.tracks.length + ' track' + (a.tracks.length === 1 ? '' : 's');
    const sw = (a.palette.swatch || []).slice(0, 4);
    dom.hoverDots.innerHTML = sw.map((c) => '<i style="background:' + esc(c) + '"></i>').join('');
    dom.hoverPalName.textContent = a.palette.name + ' — ' + a.palette.nameEn;
    positionHoverCard(rec.el);
    dom.hoverCard.classList.add('is-visible');
    dom.hoverCard.setAttribute('aria-hidden', 'false');
  }

  function positionHoverCard(el) {
    const r = el.getBoundingClientRect();
    const cardH = dom.hoverCard.offsetHeight || 120;
    const left = clamp(r.left + r.width / 2, 150, window.innerWidth - 150);
    const above = r.top - 8 - cardH - 20;
    const below = above < 12;
    const top = below ? r.bottom + 2 : Math.max(22, r.top - 8);
    dom.hoverCard.classList.toggle('is-below', below);
    dom.hoverCard.style.left = Math.round(left) + 'px';
    dom.hoverCard.style.top = Math.round(top) + 'px';
  }

  function syncHoverCardAfterLayout() {
    if (activeSlot && dom.hoverCard.classList.contains('is-visible')) positionHoverCard(activeSlot.el);
  }

  function hideHoverCard() {
    clearTimeout(hoverHideTimer);
    dom.hoverCard.classList.remove('is-visible');
    dom.hoverCard.setAttribute('aria-hidden', 'true');
    if (activeSlot) { activeSlot.el.classList.remove('is-hover'); activeSlot = null; }
    hoveredId = null;
  }

  function computeShelfMetrics(n) {
    const vw = dom.shelf.clientWidth || window.innerWidth;
    const vh = dom.shelf.clientHeight || window.innerHeight;
    const layout = LAYOUTS.includes(state.layout) ? state.layout : 'front';
    const pad = clamp(vw * 0.035, 20, 60);
    const slots = [];
    const base = { layout, vw, vh, pad, cw: 176, ch: 156, cd: 16, gap: 0, rowW: 0, scrollable: false, slots, cy: vh * 0.53, cx: vw / 2 };
    if (!n) return base;

    if (layout === 'ring') {
      const cx = vw / 2;
      const cy = vh * 0.52;
      const baseAx = Math.min(vw * 0.30, 352);
      const baseAy = Math.min(vh * 0.245, 196);
      /* Halo (ring) layout: radius and ring count are dynamic.
         - Few albums → one small ring, radius shrinks so the group stays compact.
         - Many albums → add inner rings so albums keep a readable size instead
           of shrinking forever. Ring counts are proportional to each ring's
           perimeter so inner rings are never overcrowded. */
      const grow = clamp(0.46 + n * 0.03, 0.46, 1);
      const ax0 = baseAx * grow;
      const ay0 = baseAy * grow;
      const ringCount = n <= 10 ? 1 : n <= 24 ? 2 : n <= 42 ? 3 : n <= 64 ? 4 : 5;
      const RING_RATIOS = {
        1: [1],
        2: [1, 0.62],
        3: [1, 0.70, 0.42],
        4: [1, 0.76, 0.54, 0.32],
        5: [1, 0.80, 0.62, 0.45, 0.28]
      };
      const ratios = RING_RATIOS[ringCount];
      const perim = (a, b) => {
        const h = Math.pow(a - b, 2) / Math.pow(a + b, 2);
        return Math.PI * (a + b) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
      };
      const ringDefs = ratios.map((q, r) => ({
        ax: ax0 * q, ay: ay0 * q, ratio: q
      }));
      let ringCounts;
      if (n === 1) ringCounts = [1];
      else {
        const perims = ringDefs.map((ring) => perim(Math.max(ring.ax, 1), Math.max(ring.ay, 1)));
        const totalP = perims.reduce((a, b) => a + b, 0) || 1;
        const raws = perims.map((P) => (n * P) / totalP);
        ringCounts = raws.map((v) => Math.max(1, Math.floor(v)));
        let left = n - ringCounts.reduce((a, b) => a + b, 0);
        if (left > 0) {
          const order = raws
            .map((v, i) => ({ i, frac: v - Math.floor(v) }))
            .sort((a, b) => b.frac - a.frac);
          for (let j = 0; left > 0 && j < order.length; j++, left--) ringCounts[order[j].i]++;
        } else if (left < 0) {
          /* extremely narrow viewport: fall back to proportional rounding */
          ringCounts = raws.map((v) => Math.max(1, Math.round(v)));
          let diff = n - ringCounts.reduce((a, b) => a + b, 0);
          for (let j = 0; diff !== 0 && j < ringDefs.length * 2; j++) {
            const idx = j % ringDefs.length;
            if (diff > 0) { ringCounts[idx]++; diff--; }
            else if (ringCounts[idx] > 1) { ringCounts[idx]--; diff++; }
          }
        }
      }
      const rings = ringDefs.map((ring, r) => ({ ...ring, count: ringCounts[r] }));
      const minRingSize = ringCount >= 3 ? 44 : 58;
      rings.forEach((ring, r) => {
        if (n === 1) {
          const s = clamp(140, 44, 152);
          const ch = Math.round(s * 0.885);
          const cd = Math.max(7, Math.round(s * 0.10));
          slots.push({
            x: cx, y: cy, left: Math.round(cx - s / 2), top: Math.round(cy - ch / 2), w: s, h: ch,
            cw: s, ch, cd, rz: 0, ry: -32, rx: 0, z: 100 + Math.round(cy / 2)
          });
          return;
        }
        const P = perim(Math.max(ring.ax, 1), Math.max(ring.ay, 1));
        const s = clamp(Math.round((P / ring.count) * (r === 0 ? 0.78 : 0.74)), minRingSize, 152);
        const ch = Math.round(s * 0.885);
        const cd = Math.max(7, Math.round(s * 0.10));
        for (let k = 0; k < ring.count; k++) {
          const theta = (k / ring.count) * Math.PI * 2;
          const x = cx + ring.ax * Math.sin(theta);
          const y = cy - ring.ay * Math.cos(theta);
          slots.push({
            x, y, left: Math.round(x - s / 2), top: Math.round(y - ch / 2), w: s, h: ch,
            cw: s, ch, cd, rz: (theta * 180) / Math.PI, ry: -32, rx: 0,
            z: 100 + Math.round(y / 2) - (r ? 12 : 0)
          });
        }
      });
      return Object.assign(base, {
        cw: slots[0].cw, ch: slots[0].ch, cd: slots[0].cd, slots, cx, cy, rowW: vw, scrollable: false,
        ringAx: ax0, ringAy: ay0, ringCount,
        ringGuides: ringDefs.map((ring) => ({ ax: Math.max(ring.ax, 1), ay: Math.max(ring.ay, 1) }))
      });
    }

    if (layout === 'side') {
      const yaw = 86;
      const cosY = Math.cos((yaw * Math.PI) / 180);
      const sinY = Math.sin((yaw * Math.PI) / 180);
      const tr = 30 / 340; /* real closed-case depth of the shared 340×300×30 model */
      const gapRatio = 0.24;
      /* The resting shelf camera scales the whole shelf (side: 118%). Lay out
         inside the zoomed-away viewport so the enlarged grid still fits edge to
         edge instead of letting the outer albums push past the screen edges. */
      const viewZoom = 1.18;
      const avail = Math.max(120, (vw - pad * 2) / viewZoom);
      const availH = Math.max(160, (vh - 2 * clamp(vh * 0.10, 56, 96)) / viewZoom);
      const rowGapRatio = 0.20;
      const minW = vw < 720 ? 96 : 100;
      const maxW = 264;
      /* How many rows does the collection need at the minimum width before it
         can be laid out without overflowing sideways? That is also the row cap
         we search: like front view, a huge collection grows downwards (the
         shelf camera can pan the extra rows into view) instead of stretching
         into one impossibly wide strip. */
      const minFoot = Math.round(minW * cosY + Math.round(minW * tr) * sinY + 4);
      const minGap = Math.floor(minW * gapRatio);
      const colsAtMin = Math.max(1, Math.floor((avail + minGap) / (minFoot + minGap)));
      const rowsNeeded = Math.ceil(n / colsAtMin);
      const maxRows = Math.min(n, Math.max(6, rowsNeeded));
      let best = null;
      for (let r = 1; r <= maxRows; r++) {
        const cols = Math.ceil(n / r);
        const cwW = (avail - cols * 4) / (cols * (cosY + tr * sinY) + Math.max(0, cols - 1) * gapRatio);
        const cwH = availH / (0.885 * (r + Math.max(0, r - 1) * rowGapRatio));
        const cw = clamp(Math.floor(Math.min(cwW, cwH)), minW, maxW);
        const chC = Math.round(cw * 0.885);
        const cdC = Math.round(cw * tr);
        const gapC = Math.floor(cw * gapRatio);
        const footC = Math.round(cw * cosY + cdC * sinY + 4);
        const rowGapC = Math.floor(chC * rowGapRatio);
        const rowWC = cols * footC + Math.max(0, cols - 1) * gapC;
        const totalHC = r * chC + Math.max(0, r - 1) * rowGapC;
        const widthFits = rowWC <= avail + 1;
        const heightFits = totalHC <= availH + 1;
        const overflow = Math.max(rowWC / avail, totalHC / availH);
        const cand = { rows: r, cols, cw, ch: chC, cd: cdC, gap: gapC, foot: footC, rowGap: rowGapC, rowW: rowWC, totalH: totalHC, widthFits, heightFits, overflow };
        if (!best) { best = cand; continue; }
        if (cand.widthFits !== best.widthFits) {
          if (cand.widthFits) best = cand;
          continue;
        }
        if (!cand.widthFits) {
          if (cand.overflow < best.overflow - 0.005 ||
              (Math.abs(cand.overflow - best.overflow) <= 0.005 && cand.cw > best.cw + 0.5)) best = cand;
          continue;
        }
        if (cand.heightFits !== best.heightFits) {
          if (cand.heightFits) best = cand;
          continue;
        }
        if (cand.heightFits) {
          if (cand.cw > best.cw + 0.5 || (Math.abs(cand.cw - best.cw) <= 0.5 && cand.rows < best.rows)) best = cand;
        } else if (cand.totalH < best.totalH - 0.5 ||
                   (Math.abs(cand.totalH - best.totalH) <= 0.5 && cand.cw > best.cw + 0.5)) {
          /* vertical overflow is unavoidable: prefer the shortest (fewest-row)
             arrangement so the initial view shows the most rows */
          best = cand;
        }
      }
      const rows = best.rows;
      const cw = best.cw;
      const ch = best.ch;
      const cd = best.cd;
      const gap = best.gap;
      const foot = best.foot;
      const rowGap = best.rowGap;
      const baseCount = Math.floor(n / rows);
      const extra = n % rows;
      const rowCounts = [];
      for (let r = 0; r < rows; r++) rowCounts.push(baseCount + (r < extra ? 1 : 0));
      const widest = Math.max.apply(null, rowCounts);
      const rowW = widest * foot + Math.max(0, widest - 1) * gap;
      const scrollable = rowW > avail + 1;
      const totalH = rows * ch + Math.max(0, rows - 1) * rowGap;
      const overflowY = totalH > availH + 1;
      const centerY = vh * 0.53;
      /* In shelf space, a screen-top margin of `pad` after the resting camera
         zoom sits at vh/2 + (pad - vh/2) / viewZoom. */
      const topStart = overflowY ? vh / 2 + (pad - vh / 2) / viewZoom : centerY - totalH / 2;
      let idx = 0;
      for (let r = 0; r < rows; r++) {
        const k = rowCounts[r];
        const rw = k * foot + Math.max(0, k - 1) * gap;
        const x0 = scrollable ? vw / 2 + (pad - vw / 2) / viewZoom : (vw - rw) / 2;
        const y = topStart + r * (ch + rowGap) + ch / 2;
        for (let c = 0; c < k; c++, idx++) {
          const left = x0 + c * (foot + gap);
          slots.push({
            x: left + foot / 2, y, left, top: Math.round(y - ch / 2), w: foot, h: ch,
            cw, ch, cd, rz: 0, ry: -yaw, rx: 0,
            /* side-on, every case shows its back / spine at an angle and overlaps
               its neighbour. v9 #3: stacking is centre-symmetric across each row —
               the middle case sits on top, the cases step down toward both ends;
               the hovered slot still jumps to z-index 400 in styles.css */
            z: 100 - Math.round(Math.abs(c - (k - 1) / 2) * 16)
          });
        }
      }
      return Object.assign(base, {
        cw, ch, cd, gap, rowW, scrollable, slots, cy: centerY,
        rows, rowGap, overflowY, footprint: foot
      });
    }

    const maxW = vw < 720 ? 132 : 184;
    const minW = vw < 720 ? 38 : 60;
    const gapRatio = 0.18;
    /* front view rests at 112% — lay out inside the zoomed-away viewport so the
       enlarged grid stays fully visible (same idea as side view). */
    const viewZoom = 1.12;
    const avail = Math.max(120, (vw - pad * 2) / viewZoom);
    const availH = Math.max(160, (vh - 2 * clamp(vh * 0.10, 56, 96)) / viewZoom);
    const rowGapRatio = 0.20;
    /* Grow downwards when the collection is too large for a readable single
       screen: the row cap is the number of rows needed at the minimum cover
       width to keep every row inside the available width. Normal collections
       still fit in <=10 rows; huge ones receive extra rows (and can be panned
       /zoomed with the shelf camera) instead of shrinking covers to dust. */
    const minGap = Math.floor(minW * gapRatio);
    const colsAtMin = Math.max(1, Math.floor((avail + minGap) / (minW + minGap)));
    const rowsNeeded = Math.ceil(n / colsAtMin);
    const maxRows = Math.min(n, Math.max(10, rowsNeeded));
    let best = null;
    for (let r = 1; r <= maxRows; r++) {
      const cols = Math.ceil(n / r);
      const cwW = avail / (cols + Math.max(0, cols - 1) * gapRatio);
      const cwH = availH / (0.885 * (r + Math.max(0, r - 1) * rowGapRatio));
      const cw = clamp(Math.floor(Math.min(cwW, cwH)), minW, maxW);
      const gapC = Math.floor(cw * gapRatio);
      const chC = Math.round(cw * 0.885);
      const rowGapC = Math.floor(chC * rowGapRatio);
      const rowWC = cols * cw + Math.max(0, cols - 1) * gapC;
      const totalHC = r * chC + Math.max(0, r - 1) * rowGapC;
      const widthFits = rowWC <= avail + 1;
      const heightFits = totalHC <= availH + 1;
      const overflow = Math.max(rowWC / avail, totalHC / availH);
      const cand = { rows: r, cols, cw, ch: chC, gap: gapC, rowGap: rowGapC, rowW: rowWC, totalH: totalHC, widthFits, heightFits, overflow };
      if (!best) { best = cand; continue; }
      if (cand.widthFits !== best.widthFits) {
        if (cand.widthFits) best = cand;
        continue;
      }
      if (!cand.widthFits) {
        if (cand.overflow < best.overflow - 0.005 ||
            (Math.abs(cand.overflow - best.overflow) <= 0.005 && cand.cw > best.cw + 0.5)) best = cand;
        continue;
      }
      if (cand.heightFits !== best.heightFits) {
        if (cand.heightFits) best = cand;
        continue;
      }
      if (cand.heightFits) {
        if (cand.cw > best.cw + 0.5 || (Math.abs(cand.cw - best.cw) <= 0.5 && cand.rows < best.rows)) best = cand;
      } else if (cand.totalH < best.totalH - 0.5 ||
                 (Math.abs(cand.totalH - best.totalH) <= 0.5 && cand.cw > best.cw + 0.5)) {
        /* vertical overflow is unavoidable: prefer the shortest (fewest-row)
           arrangement so the initial view shows the most rows */
        best = cand;
      }
    }
    const rows = best.rows;
    const cw = best.cw;
    const gap = best.gap;
    const ch = best.ch;
    const cd = Math.max(9, Math.round(cw * 0.09));
    const rowGap = best.rowGap;
    const baseCount = Math.floor(n / rows);
    const extra = n % rows;
    const rowCounts = [];
    for (let r = 0; r < rows; r++) rowCounts.push(baseCount + (r < extra ? 1 : 0));
    const widest = Math.max.apply(null, rowCounts);
    const rowW = widest * cw + Math.max(0, widest - 1) * gap;
    const scrollable = rowW > avail + 1;
    const totalH = rows * ch + Math.max(0, rows - 1) * rowGap;
    const overflowY = totalH > availH + 1;
    const centerY = vh * 0.53;
    /* Map a screen-top `pad` through the resting camera zoom. */
    const topStart = overflowY ? vh / 2 + (pad - vh / 2) / viewZoom : centerY - totalH / 2;
    let idx = 0;
    for (let r = 0; r < rows; r++) {
      const k = rowCounts[r];
      const rw = k * cw + Math.max(0, k - 1) * gap;
      const x0 = scrollable ? vw / 2 + (pad - vw / 2) / viewZoom : (vw - rw) / 2;
      const y = topStart + r * (ch + rowGap) + ch / 2;
      for (let c = 0; c < k; c++, idx++) {
        const left = Math.round(x0 + c * (cw + gap));
        const u = k > 1 ? (c - (k - 1) / 2) / ((k - 1) / 2) : 0;
        slots.push({
          x: left + cw / 2, y, left, top: Math.round(y - ch / 2), w: cw, h: ch,
          cw, ch, cd, rz: 0, ry: -u * 3.6, rx: 0, z: 0
        });
      }
    }
    return Object.assign(base, {
      cw, ch, cd, gap, rowW, scrollable, slots, cy: centerY,
      rows, rowGap, overflowY
    });
  }

  function shelfBaseCenter(rec, i) {
    const m = shelfMetrics;
    const s = m && m.slots[i];
    return s ? { x: s.x, y: s.y } : { x: m.vw / 2, y: m.vh / 2 };
  }

  function ensureHaloGuides(m, n) {
    let wrap = dom.shelf.querySelector('.shelf-halo-guides');
    const show = m.layout === 'ring' && n >= 3 && Array.isArray(m.ringGuides) && m.ringGuides.length;
    if (!show) {
      if (wrap) wrap.remove();
      return;
    }
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = 'shelf-halo-guides';
      wrap.setAttribute('aria-hidden', 'true');
      dom.shelf.insertBefore(wrap, dom.shelf.firstChild);
    }
    wrap.textContent = '';
    m.ringGuides.forEach((g, i) => {
      const el = document.createElement('span');
      el.className = 'shelf-halo-guide';
      el.style.width = Math.round(g.ax * 2) + 'px';
      el.style.height = Math.round(g.ay * 2) + 'px';
      el.style.opacity = i === 0 ? '0.65' : '0.5';
      wrap.appendChild(el);
    });
  }

  function layoutShelf() {
    const n = shelfSlots.length;
    const m = computeShelfMetrics(n);
    shelfMetrics = m;
    dom.shelf.dataset.layout = m.layout;
    dom.shelf.style.setProperty('--cw', m.cw + 'px');
    dom.shelf.style.setProperty('--ch', m.ch + 'px');
    dom.shelf.style.setProperty('--cd', m.cd + 'px');
    dom.shelf.classList.toggle('is-scrollable', m.scrollable);
    dom.shelf.style.overflowX = m.scrollable ? 'auto' : '';
    dom.shelf.style.overflowY = m.overflowY ? 'auto' : '';
    if (m.layout === 'ring') {
      dom.shelf.style.setProperty('--halo-ax', (m.ringAx || 0) + 'px');
      dom.shelf.style.setProperty('--halo-ay', (m.ringAy || 0) + 'px');
    } else {
      dom.shelf.style.removeProperty('--halo-ax');
      dom.shelf.style.removeProperty('--halo-ay');
    }
    ensureHaloGuides(m, n);
    shelfSlots.forEach((rec, i) => {
      const s = m.slots[i];
      if (!s) return;
      rec.el.style.left = s.left + 'px';
      rec.el.style.top = s.top + 'px';
      rec.el.style.width = s.w + 'px';
      rec.el.style.height = s.h + 'px';
      rec.el.style.setProperty('--cw', s.cw + 'px');
      rec.el.style.setProperty('--ch', s.ch + 'px');
      rec.el.style.setProperty('--cd', s.cd + 'px');
      rec.el.style.setProperty('--base-rz', s.rz + 'deg');
      rec.el.style.setProperty('--base-ry', s.ry + 'deg');
      rec.el.style.setProperty('--base-rx', s.rx + 'deg');
      /* the slot's jewel case is the 340×300 inspect model, scaled to the slot.
         --slot-lift / --slot-lift-press are world px inside the shelf lens:
         .slot-stage uses scale3d so the whole model (including depth) follows
         --slot-scale; divide by it so the child translateZ lift stays constant
         on screen for small and large covers alike. Centre lift is kept modest;
         it falls off toward the row ends so the hovered case barely moves and
         raised neighbours never collide. */
      const edge = Math.abs(slotEdgeU(s, i, n, m));
      const slotScale = Math.max(0.05, s.cw / 340);
      const liftCss = 28 * (1 - 0.6 * edge) / slotScale;
      const pressCss = 14 * (1 - 0.6 * edge) / slotScale;
      rec.el.style.setProperty('--slot-scale', (s.cw / 340).toFixed(5));
      rec.el.style.setProperty('--slot-lift', liftCss.toFixed(1) + 'px');
      rec.el.style.setProperty('--slot-lift-press', pressCss.toFixed(1) + 'px');
      rec.el.style.zIndex = String(s.z || '');
      s.el = rec.el;
    });
    if (entranceDone && !dom.shelf.classList.contains('is-layout-animating')) applyParallaxToAll();
    else if (entranceDone) applyParallaxToAll();
    clampShelfCameraToMetrics();
  }

  /* ==========================================================================
     SHELF CAMERA — zoom & pan the whole selection stage
     The transform lives on .shelf itself, so every slot's getBoundingClientRect
     (hover card, inspect FLIP source, return target) already includes it.
     ========================================================================== */
  const SHELF_CAMERA = { zoom: 1, x: 0, y: 0 };
  /* Initial (resting) zoom per shelf layout: front/side rows start slightly
     enlarged so the albums read bigger in the viewport; halo keeps 100%. */
  const SHELF_LAYOUT_ZOOM = { front: 1.12, side: 1.18, ring: 1 };
  function shelfBaseZoom() {
    const z = SHELF_LAYOUT_ZOOM[state.layout];
    return typeof z === 'number' ? z : 1;
  }
  const SHELF_ZOOM_MIN = 0.42;
  const SHELF_ZOOM_MAX = 3;
  let shelfPointerDrag = null;
  let shelfPinch = null;
  const shelfTouchPoints = new Map();
  let shelfZoomHud = null;

  function shelfSceneBox() {
    const r = dom.shelfScene && dom.shelfScene.getBoundingClientRect();
    if (r && r.width > 1 && r.height > 1) {
      return { left: r.left, top: r.top, width: r.width, height: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    }
    return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight, cx: window.innerWidth / 2, cy: window.innerHeight / 2 };
  }

  function shelfCameraBounds() {
    const box = shelfSceneBox();
    const halfW = box.width / 2;
    const halfH = box.height / 2;
    const m = shelfMetrics;
    if (!m || !m.slots || !m.slots.length) {
      return { minUx: -halfW, maxUx: halfW, minUy: -halfH, maxUy: halfH, padX: 0, padY: 0, box };
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    m.slots.forEach(function (s) {
      minX = Math.min(minX, s.left); maxX = Math.max(maxX, s.left + s.w);
      minY = Math.min(minY, s.top); maxY = Math.max(maxY, s.top + s.h);
    });
    if (m.layout === 'ring') {
      // include the decorative halo so the whole ring can be brought into view
      const ax = (m.ringAx || Math.min(m.vw * 0.30, 352)) + 14;
      const ay = (m.ringAy || Math.min(m.vh * 0.245, 196)) + 14;
      minX = Math.min(minX, m.cx - ax); maxX = Math.max(maxX, m.cx + ax);
      minY = Math.min(minY, m.cy - ay); maxY = Math.max(maxY, m.cy + ay);
    }
    const padX = clamp(m.pad || 0, 12, 60);
    const padY = clamp((m.pad || 0) + 26, 24, 90);
    return { minUx: minX - halfW, maxUx: maxX - halfW, minUy: minY - halfH, maxUy: maxY - halfH, padX, padY, box };
  }

  function clampShelfAxis(value, minU, maxU, size, zoom, pad) {
    const padC = Math.min(pad, Math.max(0, size / 2 - 1));
    const scaled = zoom * (maxU - minU);
    const room = Math.max(1, size - padC * 2);
    let lo, hi;
    if (scaled <= room) {
      // content fits: let it slide, but stay inside the padded viewport
      lo = -size / 2 + padC - zoom * minU;
      hi = size / 2 - padC - zoom * maxU;
    } else {
      // content overflows: never let the viewport drift past its edges
      lo = size / 2 - padC - zoom * maxU;
      hi = -size / 2 + padC - zoom * minU;
    }
    if (lo > hi) { const mid = (lo + hi) / 2; lo = mid; hi = mid; }
    return clamp(value, lo, hi);
  }

  function clampShelfCamera(zoom, x, y) {
    const b = shelfCameraBounds();
    return {
      x: clampShelfAxis(x, b.minUx, b.maxUx, b.box.width, zoom, b.padX),
      y: clampShelfAxis(y, b.minUy, b.maxUy, b.box.height, zoom, b.padY)
    };
  }

  function shelfCameraIsIdle() {
    return Math.abs(SHELF_CAMERA.zoom - shelfBaseZoom()) < 0.001 && Math.abs(SHELF_CAMERA.x) < 0.5 && Math.abs(SHELF_CAMERA.y) < 0.5;
  }

  function ensureShelfZoomHud() {
    if (shelfZoomHud || !dom.shelfScene) return;
    shelfZoomHud = document.createElement('div');
    shelfZoomHud.className = 'shelf-zoom-hud';
    shelfZoomHud.setAttribute('role', 'group');
    shelfZoomHud.setAttribute('aria-label', 'Shelf view controls');
    shelfZoomHud.innerHTML =
      '<span class="shelf-zoom-pan" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.6v12.8M1.6 8h12.8M8 1.6 5.9 3.7M8 1.6l2.1 2.1M8 14.4l-2.1-2.1M8 14.4l2.1-2.1M1.6 8l2.1-2.1M1.6 8l2.1 2.1M14.4 8l-2.1-2.1M14.4 8l-2.1 2.1"/></svg></span>' +
      '<button class="shelf-zoom-btn" type="button" data-shelf-zoom="out" aria-label="Zoom out">−</button>' +
      '<output class="shelf-zoom-readout" aria-label="Zoom level">100%</output>' +
      '<button class="shelf-zoom-btn" type="button" data-shelf-zoom="in" aria-label="Zoom in">+</button>' +
      '<span class="shelf-zoom-sep" aria-hidden="true"></span>' +
      '<button class="shelf-zoom-reset" type="button" data-shelf-zoom="reset">Reset view</button>';
    dom.shelfScene.appendChild(shelfZoomHud);
    shelfZoomHud.addEventListener('click', function (e) {
      const btn = e.target && e.target.closest ? e.target.closest('[data-shelf-zoom]') : null;
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const act = btn.dataset.shelfZoom;
      if (act === 'in') shelfZoomAt(1.22);
      else if (act === 'out') shelfZoomAt(1 / 1.22);
      else resetShelfCamera();
    });
    shelfZoomHud.addEventListener('wheel', function (e) { e.stopPropagation(); }, { passive: true });
    shelfZoomHud.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  }

  function updateShelfZoomHud(idle) {
    if (!shelfZoomHud) return;
    if (idle == null) idle = shelfCameraIsIdle();
    const readout = shelfZoomHud.querySelector('.shelf-zoom-readout');
    if (readout) readout.textContent = Math.round((SHELF_CAMERA.zoom / shelfBaseZoom()) * 100) + '%';
    shelfZoomHud.classList.toggle('is-panned', Math.abs(SHELF_CAMERA.x) > 0.5 || Math.abs(SHELF_CAMERA.y) > 0.5);
    shelfZoomHud.setAttribute('aria-hidden', String(idle));
  }

  function applyShelfCamera(opts) {
    opts = opts || {};
    if (!dom.shelf) return;
    const base = shelfBaseZoom();
    const idle = shelfCameraIsIdle();
    if (idle) { SHELF_CAMERA.zoom = base; SHELF_CAMERA.x = 0; SHELF_CAMERA.y = 0; }
    if (opts.direct) {
      dom.shelf.classList.add('is-camera-direct');
      window.clearTimeout(applyShelfCamera._timer);
      applyShelfCamera._timer = window.setTimeout(function () {
        if (dom.shelf) dom.shelf.classList.remove('is-camera-direct');
      }, 90);
    }
    if (idle && Math.abs(base - 1) < 0.001) {
      dom.shelf.style.transform = '';
      dom.shelf.style.removeProperty('--shelf-zoom');
    } else {
      dom.shelf.style.transform = 'translate3d(' + SHELF_CAMERA.x.toFixed(2) + 'px, ' + SHELF_CAMERA.y.toFixed(2) + 'px, 0) scale(' + SHELF_CAMERA.zoom.toFixed(4) + ')';
      dom.shelf.style.setProperty('--shelf-zoom', SHELF_CAMERA.zoom.toFixed(4));
    }
    if (dom.shelfScene) dom.shelfScene.classList.toggle('is-camera-active', !idle);
    updateShelfZoomHud(idle);
    if (activeSlot && dom.hoverCard && dom.hoverCard.classList.contains('is-visible')) positionHoverCard(activeSlot.el);
  }

  function resetShelfCamera(opts) {
    SHELF_CAMERA.zoom = shelfBaseZoom(); SHELF_CAMERA.x = 0; SHELF_CAMERA.y = 0;
    applyShelfCamera(opts || { direct: true });
  }

  function clampShelfCameraToMetrics() {
    if (shelfCameraIsIdle()) {
      if (dom.shelf && dom.shelf.style.transform) resetShelfCamera({ direct: true });
      else { if (dom.shelfScene) dom.shelfScene.classList.remove('is-camera-active'); updateShelfZoomHud(true); }
      return;
    }
    const p = clampShelfCamera(SHELF_CAMERA.zoom, SHELF_CAMERA.x, SHELF_CAMERA.y);
    SHELF_CAMERA.x = p.x; SHELF_CAMERA.y = p.y;
    applyShelfCamera({ direct: true });
  }

  function shelfZoomAt(factor, clientX, clientY, opts) {
    const box = shelfSceneBox();
    let px = box.cx, py = box.cy;
    if (typeof clientX === 'number' && isFinite(clientX) && clientX >= box.left && clientX <= box.left + box.width &&
        typeof clientY === 'number' && isFinite(clientY) && clientY >= box.top && clientY <= box.top + box.height) {
      px = clientX; py = clientY;
    }
    const next = clamp(SHELF_CAMERA.zoom * factor, SHELF_ZOOM_MIN, SHELF_ZOOM_MAX);
    if (Math.abs(next - SHELF_CAMERA.zoom) < 0.0005) return false;
    const ratio = next / SHELF_CAMERA.zoom;
    const dx = px - box.cx, dy = py - box.cy;
    const nx = dx - ratio * (dx - SHELF_CAMERA.x);
    const ny = dy - ratio * (dy - SHELF_CAMERA.y);
    const p = clampShelfCamera(next, nx, ny);
    SHELF_CAMERA.zoom = next; SHELF_CAMERA.x = p.x; SHELF_CAMERA.y = p.y;
    applyShelfCamera(opts || { direct: true });
    return true;
  }

  function panShelfBy(dx, dy, opts) {
    const p = clampShelfCamera(SHELF_CAMERA.zoom, SHELF_CAMERA.x + dx, SHELF_CAMERA.y + dy);
    if (Math.abs(p.x - SHELF_CAMERA.x) < 0.05 && Math.abs(p.y - SHELF_CAMERA.y) < 0.05) return false;
    SHELF_CAMERA.x = p.x; SHELF_CAMERA.y = p.y;
    applyShelfCamera(opts || { direct: true });
    return true;
  }

  function shelfCameraAllowed() {
    if (!dom.shelf || !dom.shelfScene) return false;
    if (scene !== 'shelf' || state.view !== 'shelf' || !entranceDone || busy) return false;
    if (!shelfSlots.length) return false;
    return !dom.shelf.classList.contains('is-layout-animating');
  }

  function onShelfWheel(e) {
    if (!shelfCameraAllowed()) return;
    if (e.target && e.target.closest && e.target.closest('.shelf-zoom-hud')) return;
    let dx = e.deltaX || 0, dy = e.deltaY || 0;
    if (e.deltaMode === 1) { dx *= 16; dy *= 16; } else if (e.deltaMode === 2) { dx *= 400; dy *= 400; }
    if (!dx && !dy) return;
    if (e.ctrlKey || e.metaKey) {
      // trackpad pinch arrives as ctrl+wheel
      e.preventDefault();
      shelfZoomAt(Math.exp(-clamp(dy, -240, 240) * 0.011), e.clientX, e.clientY);
      return;
    }
    if (e.shiftKey || Math.abs(dx) > Math.abs(dy) * 1.35) {
      e.preventDefault();
      panShelfBy(-clamp(e.shiftKey ? (dy || dx) : dx, -120, 120), 0);
      return;
    }
    e.preventDefault();
    shelfZoomAt(Math.exp(-clamp(dy, -180, 180) * 0.0016), e.clientX, e.clientY);
  }

  function shelfTouchPair() {
    const pts = [];
    shelfTouchPoints.forEach(function (p, id) { pts.push({ id: id, x: p.x, y: p.y }); });
    return pts;
  }

  function beginShelfPinch() {
    const pts = shelfTouchPair();
    if (pts.length < 2) return;
    const a = pts[0], b = pts[1];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    const box = shelfSceneBox();
    const world = {
      x: ((mid.x - box.cx) - SHELF_CAMERA.x) / SHELF_CAMERA.zoom,
      y: ((mid.y - box.cy) - SHELF_CAMERA.y) / SHELF_CAMERA.zoom
    };
    const wasMoved = !!(shelfPointerDrag && shelfPointerDrag.moved);
    shelfPointerDrag = null;
    shelfPinch = { dist, zoom: SHELF_CAMERA.zoom, world, moved: wasMoved, mid };
    dom.shelf.classList.add('is-camera-direct', 'is-panning');
    dom.shelfScene.classList.add('is-shelf-panning');
  }

  function updateShelfPinch() {
    if (!shelfPinch) return;
    const pts = shelfTouchPair();
    if (pts.length < 2) return;
    const a = pts[0], b = pts[1];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    const box = shelfSceneBox();
    const nextZoom = clamp(shelfPinch.zoom * (dist / shelfPinch.dist), SHELF_ZOOM_MIN, SHELF_ZOOM_MAX);
    const p = clampShelfCamera(nextZoom, mid.x - box.cx - nextZoom * shelfPinch.world.x, mid.y - box.cy - nextZoom * shelfPinch.world.y);
    if (!shelfPinch.moved && (Math.abs(nextZoom - shelfPinch.zoom) > 0.015 || Math.hypot(mid.x - shelfPinch.mid.x, mid.y - shelfPinch.mid.y) > 7)) shelfPinch.moved = true;
    SHELF_CAMERA.zoom = nextZoom; SHELF_CAMERA.x = p.x; SHELF_CAMERA.y = p.y;
    applyShelfCamera({ direct: true });
  }

  function onShelfCameraPointerDown(e) {
    if (!shelfCameraAllowed()) return;
    if (e.target && e.target.closest && e.target.closest('.shelf-zoom-hud')) return;
    const touch = e.pointerType === 'touch' || e.pointerType === 'pen';
    if (!touch && e.button !== 0) return;
    const onSlot = !!(e.target && e.target.closest && e.target.closest('.slot'));
    if (touch) {
      shelfTouchPoints.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (shelfTouchPoints.size === 1) {
        shelfPointerDrag = { id: e.pointerId, startX: e.clientX, startY: e.clientY, panX: SHELF_CAMERA.x, panY: SHELF_CAMERA.y, moved: false, touch: true, onSlot };
      } else if (shelfTouchPoints.size === 2) {
        beginShelfPinch();
      }
      return;
    }
    // mouse / pen: pan from anywhere on the rack (including a sleeve). A
    // stationary press is still a click; once the pointer travels 5px the
    // click is suppressed and the whole grid pans — this is how a tall
    // multi-row shelf is brought into view.
    shelfPointerDrag = { id: e.pointerId, startX: e.clientX, startY: e.clientY, panX: SHELF_CAMERA.x, panY: SHELF_CAMERA.y, moved: false, touch: false, onSlot };
  }

  function onShelfCameraPointerMove(e) {
    if (shelfTouchPoints.has(e.pointerId)) shelfTouchPoints.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (shelfPinch) {
      if (shelfTouchPoints.size >= 2) updateShelfPinch();
      return;
    }
    const drag = shelfPointerDrag;
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.startX, dy = e.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 5) return;
      drag.moved = true;
      dom.shelf.classList.add('is-camera-direct', 'is-panning');
      dom.shelfScene.classList.add('is-shelf-panning');
      if (drag.onSlot && pointerDown && pointerDown.slot && pointerDown.id === e.pointerId) pointerDown.moved = true;
    }
    const p = clampShelfCamera(SHELF_CAMERA.zoom, drag.panX + dx, drag.panY + dy);
    SHELF_CAMERA.x = p.x; SHELF_CAMERA.y = p.y;
    applyShelfCamera({ direct: true });
  }

  function endShelfCameraDragVisuals() {
    if (dom.shelf) dom.shelf.classList.remove('is-panning');
    if (dom.shelfScene) dom.shelfScene.classList.remove('is-shelf-panning');
  }

  function onShelfCameraPointerUp(e) {
    const wasTouch = shelfTouchPoints.has(e.pointerId);
    if (wasTouch) shelfTouchPoints.delete(e.pointerId);
    if (shelfPinch) {
      if (shelfTouchPoints.size >= 2) return;
      const moved = shelfPinch.moved;
      shelfPinch = null;
      if (wasTouch || moved) suppressClickUntil = performance.now() + 380;
      endShelfCameraDragVisuals();
      if (shelfTouchPoints.size === 1) {
        const p = shelfTouchPair()[0];
        shelfPointerDrag = { id: p.id, startX: p.x, startY: p.y, panX: SHELF_CAMERA.x, panY: SHELF_CAMERA.y, moved: true, touch: true, onSlot: false };
        return;
      }
    }
    const drag = shelfPointerDrag;
    if (!drag || drag.id !== e.pointerId) return;
    shelfPointerDrag = null;
    if (drag.moved) {
      if (drag.touch || drag.onSlot) suppressClickUntil = performance.now() + 380;
      endShelfCameraDragVisuals();
    }
  }

  function cancelShelfCameraGesture() {
    shelfTouchPoints.clear();
    shelfPinch = null;
    shelfPointerDrag = null;
    endShelfCameraDragVisuals();
  }

  function bindShelfCameraEvents() {
    if (!dom.shelf || !dom.shelfScene) return;
    ensureShelfZoomHud();
    if (dom.shelfScene.dataset.cameraBound === '1') return;
    dom.shelfScene.dataset.cameraBound = '1';
    dom.shelfScene.addEventListener('wheel', onShelfWheel, { passive: false });
    dom.shelf.addEventListener('pointerdown', onShelfCameraPointerDown);
    window.addEventListener('pointermove', onShelfCameraPointerMove, { passive: true });
    window.addEventListener('pointerup', onShelfCameraPointerUp);
    window.addEventListener('pointercancel', onShelfCameraPointerUp);
    window.addEventListener('blur', cancelShelfCameraGesture);
  }

  function neutralTransform() { return 'translate3d(0px, 0px, 0px) rotateY(0deg) rotateX(0deg)'; }

  function slotRestTransform(rec, i, n) {
    return 'none';
  }

  /* Edge weight of a slot: 1 at the centre of the row / ring, 0 at the ends.
     Hover lift and the pointer lens fall off toward the edges so a wide spread
     never pulls the outer cases into each other. */
  function slotEdgeU(s, i, n, m) {
    if (m.layout === 'ring') return clamp((s.x - m.cx) / Math.max(1, m.vw * 0.3), -1, 1);
    return n > 1 ? (i - (n - 1) / 2) / ((n - 1) / 2) : 0;
  }

  function slotTransformPose(rec, i, n) {
    const m = shelfMetrics;
    const s = m && m.slots[i];
    if (!s) return null;
    const layout = m.layout;
    const base = { x: s.x, y: s.y };
    const u = slotEdgeU(s, i, n, m);
    let hoverIdx = -1;
    if (hoveredId) hoverIdx = shelfSlots.findIndex((x) => x.id === hoveredId);
    const dxp = pointer.x - base.x;
    const dyp = pointer.y - base.y;
    const sig = Math.max(window.innerWidth * 0.16, 150);
    const local = Math.exp(-(dxp * dxp + dyp * dyp) / (2 * sig * sig));
    const dxAmp = layout === 'front' ? 6 : layout === 'side' ? 5 : 4;
    const dyAmp = layout === 'front' ? 4 : 3;
    let dx = pointer.nx * (dxAmp + (layout === 'front' ? 7 : 4) * Math.abs(u));
    let dy = pointer.ny * (dyAmp + (layout === 'front' ? 4 : 2) * Math.abs(u));
    let ry = pointer.nx * (layout === 'front' ? 8 + 6 * Math.abs(u) : layout === 'side' ? 7 + 4 * Math.abs(u) : 5 + 3 * Math.abs(u));
    let rx = -pointer.ny * 4.2;
    let dz = 0;
    const sizeW = layout === 'front' ? s.cw : Math.max(s.w, s.cw * 0.62);
    const sizeH = s.ch;
    if (pointer.active) {
      ry += clamp(dxp / Math.max(120, sizeW * 2.4), -1, 1) * (layout === 'ring' ? 4 : 7) * local;
      rx += -clamp(dyp / Math.max(100, sizeH * 2.4), -1, 1) * (layout === 'ring' ? 4 : 6) * local;
      /* the lens also falls off toward the row ends: a full-strength z push on
         outer cases is what made neighbours overlap at the edges */
      dz += local * (layout === 'ring' ? 7 : 5) * (1 - 0.6 * Math.abs(u));
      dy += -local * 3;
    }
    if (hoverIdx !== -1 && hoverIdx !== i) {
      const d = i - hoverIdx;
      const spread = Math.max(0, 1 - Math.abs(d) / 3);
      const spreadPx = layout === 'front' ? 11 : layout === 'side' ? 7 : 4;
      dx += Math.sign(d) * spreadPx * spread;
      ry += Math.sign(d) * (layout === 'ring' ? 1.3 : 2.2) * spread;
    }
    return { x: dx, y: dy, z: dz, ry: ry, rx: rx };
  }

  function formatSlotPose(p) {
    if (!p) return 'none';
    /* one shared lens lives on .shelf (2100px @ 50% 46%), exactly like the
       inspect layer — no per-slot perspective anymore */
    return 'translate3d(' + p.x.toFixed(2) + 'px, ' + p.y.toFixed(2) + 'px, ' + p.z.toFixed(2) + 'px) rotateY(' + p.ry.toFixed(2) + 'deg) rotateX(' + p.rx.toFixed(2) + 'deg)';
  }

  function parseSlotPose(str) {
    const m = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*([-\d.]+)px\)\s*rotateY\(([-\d.]+)deg\)\s*rotateX\(([-\d.]+)deg\)/.exec(String(str || ''));
    if (!m) return { x: 0, y: 0, z: 0, ry: 0, rx: 0 };
    return { x: +m[1], y: +m[2], z: +m[3], ry: +m[4], rx: +m[5] };
  }

  function computeSlotTransform(rec, i, n) {
    return formatSlotPose(slotTransformPose(rec, i, n));
  }

  /* true while a fly clone has taken over from a slot / the inspect rig, so the
     live slots keep the exact pose the clone starts from / lands on */
  let shelfFlightActive = false;

  /* After a case lands back in the rack the pointer may have moved while the
     return flight was in the air. Ease every slot from its landing pose to the
     pose the current pointer asks for instead of snapping on the next tick. */
  const SHELF_SETTLE_MS = 600;
  let shelfSettle = null;

  function cancelShelfSettle() {
    if (!shelfSettle) return;
    window.cancelAnimationFrame(shelfSettle.raf);
    shelfSettle = null;
  }

  /* Pointer parallax (the shared lens) rewrites every slot's transform on each
     frame — fine for a normal rack, wasteful for a 100+ album library. Above
     this count the shelf keeps each slot's resting pose and lets CSS handle
     hover lift; hover cards, clicks and the camera still work normally. */
  const SHELF_PARALLAX_LIMIT = 72;

  function startShelfSettle() {
    cancelShelfSettle();
    if (reduceMotion.matches || !entranceDone || scene !== 'shelf') return;
    if (!shelfSlots.length || shelfFlightActive) return;
    if (shelfSlots.length > SHELF_PARALLAX_LIMIT) return;
    if (dom.shelf.classList.contains('is-shelving') || dom.shelf.classList.contains('is-layout-animating')) return;
    if (parallaxRaf) { window.cancelAnimationFrame(parallaxRaf); parallaxRaf = 0; }
    pointer.nx = pointer.tx;
    pointer.ny = pointer.ty;
    const from = shelfSlots.map((rec) => parseSlotPose(rec.el.style.transform));
    const state = { start: performance.now(), from: from, raf: 0 };
    shelfSettle = state;
    const step = (now) => {
      state.raf = 0;
      if (shelfSettle !== state) return;
      if (reduceMotion.matches || !entranceDone || scene !== 'shelf' || shelfFlightActive || !shelfSlots.length ||
          dom.shelf.classList.contains('is-shelving') || dom.shelf.classList.contains('is-layout-animating') ||
          shelfSlots.length !== from.length) {
        shelfSettle = null;
        return;
      }
      pointer.nx = pointer.tx;
      pointer.ny = pointer.ty;
      const t = clamp((now - state.start) / SHELF_SETTLE_MS, 0, 1);
      const k = 1 - Math.pow(1 - t, 3);
      const n = shelfSlots.length;
      shelfSlots.forEach((rec, i) => {
        const target = slotTransformPose(rec, i, n);
        if (!target) return;
        const a = from[i];
        const pose = {
          x: a.x + (target.x - a.x) * k,
          y: a.y + (target.y - a.y) * k,
          z: a.z + (target.z - a.z) * k,
          ry: a.ry + (target.ry - a.ry) * k,
          rx: a.rx + (target.rx - a.rx) * k,
        };
        rec.el.style.transform = formatSlotPose(pose);
      });
      if (activeSlot && dom.hoverCard.classList.contains('is-visible')) positionHoverCard(activeSlot.el);
      if (t >= 1) {
        shelfSettle = null;
        applyParallaxToAll();
        return;
      }
      state.raf = window.requestAnimationFrame(step);
    };
    state.raf = window.requestAnimationFrame(step);
  }

  function applyParallaxToAll() {
    if (!shelfSlots.length) return;
    if (shelfFlightActive) return;
    if (shelfSettle) return;
    if (!entranceDone || reduceMotion.matches || dom.shelf.classList.contains('is-shelving') || dom.shelf.classList.contains('is-layout-animating')) return;
    if (scene !== 'shelf') return;
    const n = shelfSlots.length;
    if (n > SHELF_PARALLAX_LIMIT) {
      if (activeSlot && dom.hoverCard.classList.contains('is-visible')) positionHoverCard(activeSlot.el);
      return;
    }
    shelfSlots.forEach((rec, i) => {
      rec.el.style.transform = computeSlotTransform(rec, i, n);
    });
    if (activeSlot && dom.hoverCard.classList.contains('is-visible')) positionHoverCard(activeSlot.el);
  }

  function startParallaxLoop() {
    if (parallaxRaf) return;
    let settledFrames = 0;
    const step = () => {
      parallaxRaf = 0;
      if (reduceMotion.matches || !entranceDone) { pointer.nx = 0; pointer.ny = 0; applyParallaxToAll(); return; }
      const prevX = pointer.nx;
      const prevY = pointer.ny;
      pointer.nx += (pointer.tx - pointer.nx) * 0.14;
      pointer.ny += (pointer.ty - pointer.ny) * 0.14;
      if (Math.abs(pointer.tx - pointer.nx) < 0.004) pointer.nx = pointer.tx;
      if (Math.abs(pointer.ty - pointer.ny) < 0.004) pointer.ny = pointer.ty;
      applyParallaxToAll();
      const moving = pointer.tx !== pointer.nx || pointer.ty !== pointer.ny;
      if (moving || prevX !== pointer.nx || prevY !== pointer.ny || (activeSlot && hoveredId)) {
        settledFrames = 0;
        parallaxRaf = requestAnimationFrame(step);
      } else {
        settledFrames++;
        if (settledFrames < 2) parallaxRaf = requestAnimationFrame(step);
        else if (pointer.active === false) { pointer.nx = 0; pointer.ny = 0; }
      }
    };
    parallaxRaf = requestAnimationFrame(step);
  }
  function requestParallax() {
    if (!entranceDone || reduceMotion.matches) return;
    /* the landing settle drives the slots itself and follows pointer.tx/ty */
    if (shelfSettle) return;
    if (shelfSlots.length > SHELF_PARALLAX_LIMIT) return;
    if (!parallaxRaf) startParallaxLoop();
  }

  /* ---------- entrance ---------- */
  let entranceResolve = null;
  function finishEntranceInstant() {
    cancelShelfAnimations();
    dom.shelf.classList.remove('is-shelving');
    shelfSlots.forEach((rec) => { rec.el.classList.add('is-ready'); rec.el.style.opacity = ''; rec.el.style.transform = slotRestTransform(rec, 0, shelfSlots.length); });
    if (!entranceDone) {
      entranceDone = true;
      updateChrome();
      if (entranceResolve) { const r = entranceResolve; entranceResolve = null; r(); }
      startParallaxLoop();
    }
  }

  function startEntrance() {
    if (scene !== 'shelf') return Promise.resolve();
    if (!shelfSlots.length) {
      entranceDone = true; updateChrome(); return Promise.resolve();
    }
    if (entranceDone) { layoutShelf(); applyParallaxToAll(); return Promise.resolve(); }
    if (reduceMotion.matches || typeof dom.shelf.animate !== 'function' || !shelfSlots[0].el.animate) {
      finishEntranceInstant();
      showFirstHintOnce();
      return Promise.resolve();
    }
    cancelShelfAnimations();
    const n = shelfSlots.length;
    entranceDone = false;
    const m = (shelfMetrics = computeShelfMetrics(n));
    layoutShelf();
    shelfEntranceToken++;
    const token = shelfEntranceToken;
    dom.shelf.classList.add('is-shelving');
    if (entranceResolve) { entranceResolve(); entranceResolve = null; }
    const promise = new Promise((resolve) => { entranceResolve = resolve; });
    let remaining = n;
    const center = { x: m.cx, y: m.cy };
    const order = shelfSlots.map(function (rec, i) {
      const s = m.slots[i] || { x: center.x, y: center.y };
      return { i: i, d: Math.hypot(s.x - center.x, (s.y - center.y) * 0.7) };
    }).sort(function (a, b) { return a.d - b.d; });
    const rank = {};
    order.forEach(function (o, k) { rank[o.i] = k; });
    shelfSlots.forEach((rec, i) => {
      const s = m.slots[i] || { x: center.x, y: center.y, ch: m.ch, cw: m.cw };
      const baseX = s.x;
      const baseY = s.y;
      const side = baseX < center.x ? -1 : 1;
      const edgeBias = clamp(Math.abs(baseX - center.x) / Math.max(1, m.vw * 0.5), 0, 1);
      const startX = baseX + (baseX - center.x) * 0.75 + side * (m.vw * 0.16 + 40);
      const startY = window.innerHeight + (s.ch || m.ch) * 1.3 + (m.layout === 'ring' ? 120 : 40) + edgeBias * 40;
      const startRot = side * (30 + edgeBias * 16) + (m.layout === 'ring' ? side * 60 : 0);
      const midX = baseX + (startX - baseX) * 0.32 - side * 40;
      const midY = baseY + Math.max(120, (s.ch || m.ch) * 1.05);
      const overX = baseX - side * 10;
      const overY = baseY - 7;
      const keyframes = [{
        opacity: 0,
        transform: 'translate3d(' + (startX - baseX).toFixed(1) + 'px, ' + (startY - baseY).toFixed(1) + 'px, 0px) rotateZ(' + startRot.toFixed(1) + 'deg) rotateY(' + (-side * 58).toFixed(1) + 'deg) rotateX(16deg) scale(.82)',
      }, {
        opacity: 0.55,
        offset: 0.42,
        transform: 'translate3d(' + (midX - baseX).toFixed(1) + 'px, ' + (midY - baseY).toFixed(1) + 'px, 26px) rotateZ(' + (startRot * 0.42).toFixed(1) + 'deg) rotateY(' + (-side * 26).toFixed(1) + 'deg) rotateX(8deg) scale(.94)',
      }, {
        opacity: 1,
        offset: 0.8,
        transform: 'translate3d(' + (overX - baseX).toFixed(1) + 'px, ' + (overY - baseY).toFixed(1) + 'px, 0px) rotateZ(' + (-side * 2).toFixed(1) + 'deg) rotateY(' + (side * 2.4).toFixed(1) + 'deg) rotateX(-1.2deg) scale(1.012)',
      }, {
        opacity: 1,
        transform: neutralTransform(),
      }];
      const delay = (rank[i] || 0) * 48 + (i % 2) * 14;
      let anim;
      try {
        anim = rec.el.animate(keyframes, { duration: 1160, delay, easing: 'cubic-bezier(.2,.72,.2,1)', fill: 'both' });
      } catch (err) { anim = null; }
      rec.anim = anim;
      const done = () => {
        if (token !== shelfEntranceToken || !rec.anim) { if (anim && token !== shelfEntranceToken) { try { anim.cancel(); } catch (err) { /* ignore */ } } return; }
        rec.el.classList.add('is-ready');
        try { anim.cancel(); } catch (err) { /* ignore */ }
        rec.anim = null;
        rec.el.style.opacity = '';
        const idx = shelfSlots.indexOf(rec);
        rec.el.style.transform = slotRestTransform(rec, idx, n);
        remaining--;
        if (remaining <= 0 && token === shelfEntranceToken) {
          dom.shelf.classList.remove('is-shelving');
          entranceDone = true;
          if (entranceResolve) { const r = entranceResolve; entranceResolve = null; r(); }
          updateChrome();
          requestParallax();
          applyParallaxToAll();
          if (scene === 'shelf') showFirstHintOnce();
        }
      };
      if (anim) anim.finished.then(done).catch(() => { /* cancelled */ });
      else { window.setTimeout(done, 0); }
    });
    // safety fallback
    window.setTimeout(() => {
      if (token === shelfEntranceToken && !entranceDone) finishEntranceInstant();
    }, 2600);
    return promise;
  }

  /* ---------- global pointer tracking ---------- */
  function onPointerMove(e) {
    if (e.pointerType === 'touch') {
      pointer.x = e.clientX; pointer.y = e.clientY;
      return;
    }
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.tx = clamp((e.clientX / window.innerWidth) * 2 - 1, -1, 1);
    pointer.ty = clamp((e.clientY / window.innerHeight) * 2 - 1, -1, 1);
    pointer.active = true;
    scheduleEdge();
    if (scene === 'shelf' && entranceDone) requestParallax();
  }
  function onPointerLeaveWindow() {
    pointer.active = false;
    pointer.tx = 0; pointer.ty = 0;
    dom.app.classList.remove('is-peek-top', 'is-peek-dock');
    if (scene === 'shelf' && entranceDone) requestParallax();
  }
  function onPointerDownGlobal(e) {
    if (e.pointerType === 'touch') return;
    if (pointerDown && pointerDown.slot) {
      pointerDown.startX = e.clientX;
      pointerDown.startY = e.clientY;
    }
  }
  function onPointerMoveGlobal(e) {
    if (!pointerDown || !pointerDown.slot) return;
    if (Math.abs(e.clientX - pointerDown.x) > 7 || Math.abs(e.clientY - pointerDown.y) > 7) pointerDown.moved = true;
  }
  function onPointerUpGlobal() {
    if (pointerDown && pointerDown.slot) { pointerDown.slot.el.classList.remove('is-pressed'); }
    pointerDown = null;
  }

  /* ---------- empty states + restore ---------- */
  function updateEmptyStates() {
    const empty = catalog.length === 0;
    if (dom.shelfEmpty) dom.shelfEmpty.hidden = !empty;
    if (dom.wallEmpty) dom.wallEmpty.hidden = ! empty;
    if (dom.wall) dom.wall.classList.toggle('is-empty', empty);
    if (dom.emptyRestoreBtn) dom.emptyRestoreBtn.hidden = removedSeeds.size === 0;
    if (dom.wallRestoreBtn) dom.wallRestoreBtn.hidden = removedSeeds.size === 0;
  }

  function restoreSeeds() {
    if (removedSeeds.size === 0) { showToast('All nine records are already in the room.', { plain: true, icon: 'info' }); return; }
    const libs = window.EchosLibraries;
    const restored = seedAlbums.filter(function (s) { return removedSeeds.has(s.id); });
    removedSeeds.clear();
    if (libs && typeof libs.ensureInActive === 'function') {
      restored.forEach(function (s) {
        let changed = false;
        try { changed = !!libs.ensureInActive(s); } catch (err) { changed = false; }
        if (changed) recordAlbumAdded(s);
      });
      if (typeof libs.refresh === 'function') libs.refresh();
    } else {
      restored.forEach(function (s) { recordAlbumAdded(s); });
    }
    saveState();
    buildCatalog();
    renderWall();
    rebuildShelf(false);
    updateEmptyStates();
    syncHoverCardAfterLayout();
    if (scene === 'shelf') {
      shelfSlots.forEach((s) => { if (!s.anim) s.el.classList.remove('is-ready'); });
      layoutShelf();
      entranceDone = false;
      startEntrance();
    } else if (scene === 'wall') {
      renderWall();
    }
    showToast('The nine original records are back on the shelf.', { icon: 'check' });
    announce('Collection restored');
  }

  /* ==========================================================================
     PART 3 — INSPECT, THE CD MACHINE, PACKING, DOCK
     ========================================================================== */
  let AUDIO = dom.audio;
  /* Up to five tracks keep their own <audio> element, so going back to a
     previous track resumes from the already-buffered media instead of asking
     the resolver (or the network) for it again. */
  const AUDIO_CACHE_LIMIT = 5;
  const audioCache = new Map();
  let audioCacheSeq = 0;
  let pendingSeek = 0;
  /* v4 stage state: deck preview while dragging a disc out of the case, plus
     the case-disc drag session and account state. */
  let deckPeek = false;
  let caseDiscDrag = null;
  let discHoverId = 0;
  let account = { loggedIn: false, user: null };
  let loginOpen = false;
  let loginSeq = 0;
  let loginPollTimer = 0;
  let loginKey = '';
  let qrLibPromise = null;
  let playFlow = 0;
  let promptNudgeTimer = 0;

  /* Owner recommendations. The records are author-published snapshots (not the
     listener's library); the admin surface is gated by both the UI and server. */
  const REC_ADMIN_ID = '1339611742';
  const recState = {
    loaded: false,
    items: [],
    today: '',
    currentId: '',
    returnScene: 'shelf',
    emptyOpen: false,
    noticeDismissed: false,
    loading: false,
    switching: false,
    adminOpen: false,
    serverAdmin: false,
    adminVerifySeq: 0,
    adminItems: [],
    formMode: 'add',
    formId: '',
    formAlbum: null,
    searchSeq: 0,
    railHideTimer: 0,
    railPinnedUntil: 0,
    particlesRaf: 0,
    particlesLast: 0,
    particles: [],
    particlesW: 0,
    particlesH: 0
  };
  let recFetchPromise = null;

  function inspectIsMobile() { return window.innerWidth <= 820; }

  /* world-space layout of the inspect composition (px, relative to the rig centre).
     Case base is 340x300; the open lid swings left ~300px. */
  const INSPECT_OPEN_SPAN = 692;
  const INSPECT_OPEN_DX = 174;
  function compositionMetrics() {
    const mobile = inspectIsMobile();
    void mobile;
    if (!inspect.open) return { caseDx: 0, discX: 0, discY: 0, spanX: 340, spanY: 300, groupOffsetY: 0 };
    /* v112 batch4 #1: the loose-disc (disc-out) layout is gone; the open sleeve is
       always the centred two-spread composition. */
    return { caseDx: INSPECT_OPEN_DX, discX: 0, discY: 0, spanX: INSPECT_OPEN_SPAN, spanY: 300, groupOffsetY: 0 };
  }

  /* ---------- discs + inspect markup ---------- */
  function discInnerMarkup(album) {
    const label = album.cover ? coverUrl(album, 420) : '';
    return '<div class="disc-rotor" aria-hidden="true">' +
      '<div class="disc-face disc-face--label">' +
        '<span class="disc-label-fallback">' + esc(letterOf(album.name)) + '</span>' +
        (label ? '<img class="disc-label-art" src="' + esc(label) + '" alt="" draggable="false" onerror="this.style.opacity=0">' : '') +
      '</div>' +
      '<div class="disc-face disc-face--data"></div>' +
    '</div>' +
    '<span class="disc-hole" aria-hidden="true"></span>' +
    '<span class="disc-gloss" aria-hidden="true"></span>';
  }

  /* ---------- multi-disc case model (1.1.3) --------------------------------
     The case is a little book: page p carries disc 2p+1 on its front face and
     disc 2p+2 on its back face. `inspect.page` counts the pages flipped to the
     left; `inspect.selectedDisc` is the right-top page's front disc, else the
     left-top page's back disc. Helpers are global (audio looks them up on
     window by name: caseEnsureDiscOnTop / caseDiscInfo / caseHideDisc / ...). */
  function caseAlbumOf(albumOrId) {
    if (albumOrId && typeof albumOrId === 'object' && Array.isArray(albumOrId.tracks)) return albumOrId;
    if (typeof albumOrId === 'string' || typeof albumOrId === 'number') {
      const found = getAlbum(albumOrId);
      if (found) return found;
    }
    return inspect.albumId != null ? getAlbum(inspect.albumId) : null;
  }
  function caseDiscs(albumOrId) {
    const album = caseAlbumOf(albumOrId);
    let discs = null;
    if (album) {
      if (typeof albumDiscs === 'function') { try { discs = albumDiscs(album); } catch (err) { discs = null; } }
      if (!discs && Array.isArray(album.tracks)) {
        let max = 1;
        album.tracks.forEach(function (t) { const d = (typeof discOfTrack === 'function' ? discOfTrack(t) : 1) || 1; if (d > max) max = d; });
        discs = []; for (let n = 1; n <= max; n++) discs.push(n);
      }
    }
    return discs && discs.length ? discs : [1];
  }
  function caseIsMulti(albumOrId) {
    return caseDiscs(albumOrId).length > 1;
  }
  function caseDiscSlot(album, disc) {
    const discs = caseDiscs(album);
    const d = Math.max(1, Math.round(Number(disc) || 1));
    const at = discs.indexOf(d);
    return at >= 0 ? at : Math.max(0, d - 1);
  }
  function casePageOfDisc(albumOrId, disc) {
    return Math.floor(caseDiscSlot(caseAlbumOf(albumOrId), disc) / 2);
  }
  function casePageCount(albumOrId) {
    return Math.max(1, Math.ceil(caseDiscs(albumOrId).length / 2));
  }
  /* The furthest spread the reader can reach. The last leaf only folds over
     when its back face carries a disc; with an odd disc count that leaf is
     single-sided, and turning it would only reveal bare board on both sides. */
  function caseMaxPage(albumOrId) {
    const discs = caseDiscs(albumOrId);
    const total = Math.max(1, Math.ceil(discs.length / 2));
    if (total > 1 && discs.length % 2 === 1) return total - 1;
    return total;
  }
  /* number of pages that must sit flipped-left for `disc` to be on top of its
     stack: an odd disc (front face) shows with its page unflipped, an even disc
     (back face) shows once its page is flipped to the left. */
  function caseFlipsForDisc(albumOrId, disc) {
    const slot = caseDiscSlot(caseAlbumOf(albumOrId), disc);
    const page = Math.floor(slot / 2);
    return slot % 2 === 0 ? page : page + 1;
  }
  function caseTopDisc(albumOrId, page) {
    const discs = caseDiscs(albumOrId);
    const total = Math.max(1, Math.ceil(discs.length / 2));
    const p = clamp(Math.round(Number(page) || 0), 0, total);
    if (p < total) return discs[Math.min(discs.length - 1, p * 2)];
    /* all pages flipped: the left-top page's back face. For an odd disc count
       the last page has no back disc — keep the last disc selected. */
    return discs[Math.min(discs.length - 1, p * 2 - 1)];
  }
  function caseCurrentDisc() {
    const album = caseAlbumOf(inspect.albumId);
    const discs = caseDiscs(album);
    let d = inspect.selectedDisc;
    d = Math.max(1, Math.round(Number(d) || 1));
    if (discs.indexOf(d) < 0 || (caseIsMulti(album) && caseFlipsForDisc(album, d) !== clamp(inspect.page, 0, caseMaxPage(album)))) {
      d = caseTopDisc(album, inspect.page);
    }
    if (discs.indexOf(d) < 0) d = discs[0];
    return d;
  }
  function caseDiscWrapFor(disc, root) {
    const scope = root || dom.inspectRig;
    return scope ? scope.querySelector('.in-tray[data-case-disc="' + disc + '"]') : null;
  }
  function getInspectEls() {
    const album = inspect.albumId != null ? getAlbum(inspect.albumId) : null;
    const disc = caseCurrentDisc();
    let trayWrap = null;
    let trayDisc = null;
    if (album && caseIsMulti(album)) {
      trayWrap = caseDiscWrapFor(disc);
      trayDisc = trayWrap ? trayWrap.querySelector('.disc') : null;
    } else {
      trayWrap = dom.inspectRig.querySelector('.in-tray');
      trayDisc = dom.inspectRig.querySelector('#trayDisc') || (trayWrap ? trayWrap.querySelector('.disc') : null);
    }
    return {
      caseEl: dom.inspectRig.querySelector('.inspect-case'),
      lidEl: dom.inspectRig.querySelector('.insp-lid'),
      trayWrap: trayWrap,
      trayDisc: trayDisc,
      baseEl: dom.inspectRig.querySelector('.insp-base'),
      disc: disc
    };
  }
  function caseDiscInfo(disc) {
    const d = Math.max(1, Math.round(Number(disc) || 1));
    const wrap = caseDiscWrapFor(d);
    const el = wrap ? wrap.querySelector('.disc') : null;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    return {
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      cx: r.left + r.width / 2,
      cy: r.top + r.height / 2,
      transform: discWorldTransform(el),
      faceOn: faceOnTraySize(el)
    };
  }
  function caseHideDisc(disc) {
    const wrap = caseDiscWrapFor(Math.max(1, Math.round(Number(disc) || 1)));
    if (!wrap) return;
    wrap.classList.add('is-away');
    wrap.style.visibility = 'hidden';
    wrap.style.transition = 'none';
  }
  function caseShowDisc(disc) {
    const d = Math.max(1, Math.round(Number(disc) || 1));
    const wrap = caseDiscWrapFor(d);
    if (!wrap) return;
    wrap.classList.remove('is-away', 'slot-ghost');
    wrap.style.visibility = '';
    wrap.style.transition = '';
    const el = wrap.querySelector('.disc');
    if (el) el.style.visibility = '';
    /* only the current disc takes the hand-drag pose */
    if (d === caseCurrentDisc()) applyDiscPoseToTray();
  }
  function caseSyncPages() {
    const pages = dom.inspectRig ? dom.inspectRig.querySelectorAll('.cd-page') : [];
    const total = caseMaxPage(inspect.albumId);
    const page = clamp(Math.round(Number(inspect.page) || 0), 0, total);
    for (let i = 0; i < pages.length; i++) {
      const p = Number(pages[i].dataset.page) || 0;
      const flipped = p < page;
      pages[i].classList.toggle('is-flipped', flipped);
      pages[i].setAttribute('aria-hidden', flipped ? 'true' : 'false');
      /* depth order inside the book: on the left stack the highest flipped page
         wins; on the right stack the first unflipped page (`page`) wins. A
         flipped page leaves the base plane and lays itself over the open lid
         (-112deg, inside face at ~19px), so flipped depth starts at 23px; the
         registered --page-z transition eases that depth as the page turns. */
      const depth = flipped ? 23 + p * 0.25 : 12 - Math.max(0, p - page) * 0.25;
      pages[i].style.setProperty('--page-z', depth.toFixed(2) + 'px');
    }
  }
  let caseFlipChain = Promise.resolve();
  /* v112 batch6 m09894-2: a leaf turns through the space in front of the left
     half of the box. If the lid is still shut at that moment it would be
     opening at the same time as the leaf sweeps past and the two planes
     briefly clip through each other. So a fold on a closed case first opens
     the lid and lets it get a head start (CASE_LID_LEAD_MS) before the leaf
     starts to turn; the lid keeps opening while the leaf follows it. */
  const CASE_LID_LEAD_MS = 260;
  function caseLidClosedNow() {
    if (!inspect.albumId || !dom.inspectRig) return false;
    if (!inspect.open) return true;
    const caseEl = dom.inspectRig.querySelector('.inspect-case');
    return !!(caseEl && !caseEl.classList.contains('is-open'));
  }
  function caseOpenLidForFlip() {
    if (!inspect.albumId || !dom.inspectRig || !caseLidClosedNow()) return Promise.resolve(false);
    window.clearTimeout(lidTimer);
    lidClosing = false;
    inspect.open = true;
    const els = getInspectEls();
    if (els.caseEl) {
      els.caseEl.classList.remove('is-closing-fast');
      els.caseEl.classList.add('is-open');
    }
    applySceneLayout();
    updateEdgePeek();
    if (scene === 'playing') syncPlayerUI(); else updateInspectDock();
    updateTitleForStage();
    syncReturnPrompt();
    if (reduceMotion.matches) return Promise.resolve(true);
    return new Promise(function (resolve) { window.setTimeout(resolve, CASE_LID_LEAD_MS); });
  }
  /* Move the spread so `page` pages sit flipped-left. Returns a promise that
     settles once the 0.85s fold has finished (instant for reduced motion). */
  function caseSetPage(albumOrId, page, opts) {
    opts = opts || {};
    const album = caseAlbumOf(albumOrId);
    if (!album || !caseIsMulti(album)) return Promise.resolve();
    const total = caseMaxPage(album);
    const target = clamp(Math.round(Number(page) || 0), 0, total);
    const run = function () {
      const current = caseAlbumOf(inspect.albumId) || album;
      if (!dom.inspectRig || !dom.inspectRig.querySelector('.cd-page')) return Promise.resolve();
      const applyPage = function () {
        inspect.page = target;
        inspect.selectedDisc = caseTopDisc(current, target);
        caseSyncPages();
        updateInspectDock();
        if (opts.instant || reduceMotion.matches) return Promise.resolve();
        return new Promise(function (resolve) { window.setTimeout(resolve, 900); });
      };
      if (caseLidClosedNow()) {
        /* m09894-2: open the lid first and give it a head start; only then does
           the leaf start to turn, so cover and inner page never unfold in
           lock-step and never clip through each other. */
        return caseOpenLidForFlip().then(function () {
          if (!dom.inspectRig || !dom.inspectRig.querySelector('.cd-page')) return;
          return applyPage();
        });
      }
      return applyPage();
    };
    caseFlipChain = caseFlipChain.then(run, run);
    return caseFlipChain;
  }
  /* audio contract: flip the spread until `disc` sits on top of a stack (right
     front or left back), wait for the fold, then report the disc's pose. */
  function caseEnsureDiscOnTop(albumOrId, disc) {
    let album = null;
    let d = disc;
    if (typeof albumOrId === 'number' && disc === undefined) { d = albumOrId; album = caseAlbumOf(inspect.albumId); }
    else album = caseAlbumOf(albumOrId);
    if (!album) album = caseAlbumOf(inspect.albumId);
    if (!album) return Promise.resolve(null);
    const discs = caseDiscs(album);
    const n = Math.max(1, Math.round(Number(d) || 1));
    if (discs.indexOf(n) < 0) return Promise.resolve(null);
    if (discs.length <= 1) return Promise.resolve(trayDiscInfo());
    const target = Math.min(caseFlipsForDisc(album, n), caseMaxPage(album));
    const finish = function () {
      inspect.selectedDisc = caseTopDisc(album, inspect.page);
      updateInspectDock();
      return caseDiscInfo(n) || trayDiscInfo();
    };
    if (target === inspect.page) { caseSyncPages(); return Promise.resolve(finish()); }
    return caseSetPage(album, target, {}).then(finish);
  }
  /* click a visible page (non-disc area): a right-stack page folds its top
     leaf over to the left; a flipped left-stack page folds back to the right
     (and any pages above it follow). */
  function caseFlipByClick(pageIndex) {
    const album = caseAlbumOf(inspect.albumId);
    if (!album || !caseIsMulti(album)) return false;
    const max = caseMaxPage(album);
    const page = clamp(Math.round(Number(inspect.page) || 0), 0, max);
    const hasIndex = pageIndex != null && pageIndex !== '' && isFinite(Number(pageIndex));
    let target = page;
    if (hasIndex && Number(pageIndex) < page) target = Math.max(0, Math.round(Number(pageIndex)));
    else if (page < max) target = page + 1;  /* flip the top right leaf left */
    if (target === page) return false;
    caseSetPage(album, target, {});
    return true;
  }
  /* v112 batch3 #14: the disc the dock Play / inspect play takes. On a spread
     page p>=1 the left-hand disc is 2p; page 0 has the booklet on the left so
     it is the front disc 1; a lifted (loose) disc wins while it is out. */
  function casePlayDisc(album) {
    if (!album || !caseIsMulti(album)) return 1;
    const page = clamp(Math.round(Number(inspect.page) || 0), 0, caseMaxPage(album));
    const discs = caseDiscs(album);
    let d = page >= 1 ? 2 * page : 1;
    if (discs.indexOf(d) < 0) d = caseTopDisc(album, page);
    if (discs.indexOf(d) < 0) d = discs[0];
    return d;
  }
  /* v112 batch3 #10: z for flying disc ghosts. 85 while the sleeve is open (the
     ghost may pass over the pages); 19 once the lid is closing/closed so the
     ghost tucks under the lid. The audio swap flow reads this before it starts
     a flight (dom.flyLayer.style.zIndex). */
  function caseFlightLayerZ() {
    let open = !!inspect.open;
    const lidEl = dom.inspectRig ? dom.inspectRig.querySelector('.insp-lid') : null;
    if (lidEl) {
      try {
        const tf = window.getComputedStyle(lidEl).transform;
        if (tf && tf.indexOf('matrix3d') === 0) {
          const v = tf.slice(9, -1).split(',').map(Number);
          if (v.length === 16 && isFinite(v[10])) open = v[10] < -0.17;
        }
      } catch (err) { /* keep inspect.open */ }
    }
    return open ? 85 : 19;
  }
  /* exposed on window for the audio swap flow (see caseApiFn in the player) */
  window.caseDiscs = caseDiscs;
  window.caseIsMulti = caseIsMulti;
  window.casePageOfDisc = casePageOfDisc;
  window.casePageCount = casePageCount;
  window.caseMaxPage = caseMaxPage;
  window.caseFlipsForDisc = caseFlipsForDisc;
  window.caseEnsureDiscOnTop = caseEnsureDiscOnTop;
  window.caseDiscInfo = caseDiscInfo;
  window.caseHideDisc = caseHideDisc;
  window.caseShowDisc = caseShowDisc;
  window.casePlayDisc = casePlayDisc;
  window.caseFlightLayerZ = caseFlightLayerZ;
  /* Snap every turned page back onto the right stack with no transition. Used
     by the flows that close the lid fast or clone the case for a return flight:
     a page still lying over the lid would ride along or stick out of the closed
     case, so the spread is folded back to page 0 in the same frame. */
  function foldPagesInstant() {
    const album = caseAlbumOf(inspect.albumId);
    if (!album || !caseIsMulti(album)) return;
    const pages = dom.inspectRig.querySelectorAll('.cd-page');
    if (!(Number(inspect.page) > 0)) { caseSyncPages(); return; }
    const current = Number(inspect.page) || 0;
    inspect.page = 0;
    inspect.selectedDisc = caseTopDisc(album, 0);
    for (let i = 0; i < pages.length; i++) pages[i].classList.add('is-page-snap');
    if (typeof current === 'number') caseSyncPages();
    void dom.inspectRig.offsetWidth;
    window.setTimeout(function () {
      for (let i = 0; i < pages.length; i++) pages[i].classList.remove('is-page-snap');
    }, 60);
  }
  window.foldPagesInstant = foldPagesInstant;

  /* The printed inside of the lid: artwork, title, tags, palette. Shared by the
     inspect rig and the closed shelf / flight models so the design is already
     there when the lid swings open during a return flight. */
  function bookletMarkup(album, opts) {
    opts = opts || {};
    const p = album.palette || {};
    const back = album.cover ? coverUrl(album, 520) : '';
    const loading = opts.lazy ? ' loading="lazy" decoding="async"' : '';
    const sw = (p.swatch || []).slice(0, 4);
    const tags = (album.tags || []).slice(0, 5).join(' · ');
    const fitBookletTitle = window.EchosProtection && window.EchosProtection.bookletTitle;
    const bookletName = fitBookletTitle ? fitBookletTitle(album.name) : album.name;
    const bookletChars = Array.from(String(album.name == null ? '' : album.name).replace(/\s+/g, ' ').trim()).length;
    const bookletClass = bookletChars > 17 ? ' is-xlong' : bookletChars > 12 ? ' is-long' : '';
    const paletteZh = String(p.name == null ? '' : p.name).trim();
    const paletteEn = String(p.nameEn || '').trim();
    /* m09894-7: vocabulary count = Chinese name (when present) + English words.
       Three or more vocabulary items are split onto separate lines (Chinese on
       one, English below) so the English never wraps mid-name; one/two stay inline. */
    const paletteStacked = (paletteZh ? 1 : 0) + paletteEn.split(/\s+/).filter(Boolean).length >= 3;
    return '<div class="booklet">' +
      (back ? '<img class="booklet-art" src="' + esc(back) + '" alt="" draggable="false"' + loading + ' onerror="this.style.opacity=0">' : '') +
      '<span class="booklet-veil"></span><span class="booklet-grain"></span>' +
      '<div class="booklet-copy">' +
        '<p class="booklet-kicker">' + esc(album.catalog + ' · ' + (album.releaseYear || '—')) + '</p>' +
        '<p class="booklet-title' + bookletClass + '">' + esc(bookletName) + '</p>' +
        '<p class="booklet-artist">' + esc(album.artist) + '</p>' +
        '<span class="booklet-rule"></span>' +
        (tags ? '<p class="booklet-tags">' + esc(tags) + '</p>' : '') +
        '<div class="booklet-palette' + (paletteStacked ? ' is-stacked' : '') + '"><span class="booklet-palette-label">Palette</span><span class="booklet-palette-name">' +
          (paletteStacked
            ? '<span class="booklet-palette-zh">' + esc(p.name) + '</span><em>' + esc(p.nameEn || '') + '</em>'
            : esc(p.name) + ' <em>' + esc(p.nameEn || '') + '</em>') +
        '</span><span class="booklet-dots">' +
          sw.map(function (c) { return '<i style="background:' + esc(c) + '"></i>'; }).join('') +
        '</span></div>' +
        '<div class="booklet-foot"><span>Echos</span><span>' + esc(album.catalog) + '</span></div>' +
      '</div>' +
    '</div>';
  }

  /* v112 batch3 #13: shared sleeve-leaf markup. Same leaves in the opened
     inspect rig (live trays) and in the shelf/wall flight clones (inert trays,
     folded at `page`), so the printed pages survive every close animation. */
  function casePagesMarkup(album, page, opts) {
    opts = opts || {};
    const discs = caseDiscs(album);
    if (discs.length <= 1) return '';
    const total = casePageCount(album);
    const cur = clamp(Math.round(Number(page) || 0), 0, caseMaxPage(album));
    let out = '';
    for (let p = 0; p < total; p++) {
      const front = discs[p * 2];
      const back = discs[p * 2 + 1];
      const flipped = p < cur;
      const depth = flipped ? 23 + p * 0.25 : 12 - Math.max(0, p - cur) * 0.25;
      out += '<div class="cd-page' + (flipped ? ' is-flipped' : '') + '" data-page="' + p + '" style="--page-i:' + p + ';--page-n:' + total + ';--page-z:' + depth.toFixed(2) + 'px" role="group" aria-label="Sleeve page ' + (p + 1) + '">' +
        '<div class="cd-face cd-front" data-case-disc="' + front + '">' +
          casePageArtMarkup(album, front) +
          caseTrayMarkup(album, { live: !!opts.live, disc: front }) +
        '</div>' +
        '<div class="cd-face cd-back"' + (back != null ? ' data-case-disc="' + back + '"' : ' data-empty="true"') + '>' +
          (back != null ? casePageArtMarkup(album, back) + caseTrayMarkup(album, { live: !!opts.live, disc: back }) : '') +
        '</div>' +
      '</div>';
    }
    return out;
  }

  function casePageArtMarkup(album, disc) {
    try {
      if (window.EchosDiscArt && typeof window.EchosDiscArt.pageArt === 'function') {
        return window.EchosDiscArt.pageArt(album, disc) || '';
      }
    } catch (err) { /* art is optional: fall back to the face background */ }
    return '';
  }

  function inspectMarkup(album) {
    const cover = album.cover ? coverUrl(album, 700) : '';
    const discs = caseDiscs(album);
    const multi = discs.length > 1;
    let base = '';
    let pages = '';
    if (!multi) {
      /* single-disc keeps the legacy model, now with the page art printed on the
         base (the cda layer sits under the tray/well/hub and the front face). */
      base = '<div class="insp-base" aria-hidden="true">' +
        casePageArtMarkup(album, 1) +
        '<div class="ib-face ib-front"></div>' +
        '<div class="ib-face ib-back">' + caseBackMarkup(album) + '</div>' +
        '<div class="ib-face ib-left"></div><div class="ib-face ib-right"></div>' +
        '<div class="ib-face ib-top"></div><div class="ib-face ib-bottom"></div>' +
        caseTrayMarkup(album, { live: true }) +
      '</div>';
    } else {
      /* multi-disc: the base loses its tray and becomes the inside back cover;
         every page is a double-sided sleeve leaf carrying two trays. */
      base = '<div class="insp-base is-multidisc" aria-hidden="true">' +
        /* the inside back board shows the album's back-cover print once every
           leaf has been turned over (the end of the book). */
        '<div class="ib-face ib-front">' + caseInsideBackMarkup(album) + '</div>' +
        '<div class="ib-face ib-back">' + caseBackMarkup(album) + '</div>' +
        '<div class="ib-face ib-left"></div><div class="ib-face ib-right"></div>' +
        '<div class="ib-face ib-top"></div><div class="ib-face ib-bottom"></div>' +
      '</div>';
      pages = casePagesMarkup(album, 0, { live: true });
    }
    return '<div class="inspect-case' + (multi ? ' is-multi' : '') + '" id="inspectCase">' +
      base +
      pages +
      '<div class="insp-lid" id="inspLid" role="button" tabindex="-1" aria-label="Open or close the lid">' +
        '<div class="lid-face lf-front">' +
          '<span class="case-fallback">' + esc(letterOf(album.name)) + '</span>' +
          (cover ? '<img class="cover-img" src="' + esc(cover) + '" alt="" draggable="false" onerror="this.closest(\'.lf-front\').classList.add(\'img-broken\')">' : '') +
        '</div>' +
        '<div class="lid-face lf-back">' + bookletMarkup(album) + '</div>' +
        '<div class="lid-face lf-left"></div><div class="lid-face lf-right"></div>' +
        '<div class="lid-face lf-top"></div><div class="lid-face lf-bottom"></div>' +
      '</div>' +
    '</div>';
  }

  /* The playing scene's cover wash used to be a full-resolution image blurred
     at 32px on the GPU. On a busy compositor that giant filter surface is a
     prime suspect for dropped tiles (the "flicker" on inspect entry/exit).
     Bake the blur once into a tiny JPEG instead: upscaling a 96px texture is
     visually indistinguishable here and costs a fraction of the GPU memory. */
  const ambientBlurCache = new Map();
  const AMBIENT_BLUR_CACHE_LIMIT = 24;
  let ambientBlurSeq = 0;
  function ambientBlurredUrl(src) {
    if (!src) return Promise.resolve('');
    if (ambientBlurCache.has(src)) return Promise.resolve(ambientBlurCache.get(src));
    return new Promise(function (resolve) {
      const img = new Image();
      img.decoding = 'async';
      img.crossOrigin = 'anonymous';
      img.onload = function () {
        try {
          const size = 96;
          const canvas = document.createElement('canvas');
          canvas.width = size; canvas.height = size;
          const ctx = canvas.getContext('2d');
          if (!ctx) { resolve(''); return; }
          const sw = img.naturalWidth || img.width;
          const sh = img.naturalHeight || img.height;
          const s = Math.max(size / sw, size / sh);
          const dw = sw * s, dh = sh * s;
          const dx = (size - dw) / 2, dy = (size - dh) / 2;
          /* opaque base so the blurred edge never turns into a dark/transparent
             rim when the JPEG is flattened */
          ctx.drawImage(img, dx, dy, dw, dh);
          ctx.filter = 'blur(7px) saturate(1.22)';
          ctx.drawImage(img, dx, dy, dw, dh);
          const url = canvas.toDataURL('image/jpeg', 0.86);
          if (!url || url.length < 800) { resolve(''); return; }
          ambientBlurCache.set(src, url);
          if (ambientBlurCache.size > AMBIENT_BLUR_CACHE_LIMIT) {
            ambientBlurCache.delete(ambientBlurCache.keys().next().value);
          }
          resolve(url);
        } catch (err) {
          resolve('');
        }
      };
      img.onerror = function () { resolve(''); };
      img.src = src;
    });
  }
  function applyStageAmbient(album, opts) {
    if (!album) return;
    opts = opts || {};
    const p = album.palette || {};
    dom.app.style.setProperty('--ambient-a', p.bg || '#e6c7c0');
    dom.app.style.setProperty('--ambient-b', p.accent || '#c7d0b7');
    dom.app.style.setProperty('--ambient-c', p.alt || '#e7d8b9');
    if (opts.cover) {
      const src = album.cover ? coverUrl(album, 700) : '';
      const seq = ++ambientBlurSeq;
      if (dom.ambientCoverImg) {
        dom.ambientCoverImg.classList.remove('is-preblurred');
        if (src) dom.app.classList.add('has-cover-ambient');
        else dom.app.classList.remove('has-cover-ambient');
        if (src) {
          ambientBlurredUrl(src).then(function (url) {
            if (seq !== ambientBlurSeq) return;
            if (!dom.ambientCoverImg) return;
            if (url) {
              dom.ambientCoverImg.src = url;
              dom.ambientCoverImg.classList.add('is-preblurred');
            } else {
              /* CORS / decode failure: keep the old GPU blur as a fallback. */
              dom.ambientCoverImg.src = src;
            }
          });
        }
      }
    }
  }
  function clearStageAmbient() {
    dom.app.style.removeProperty('--ambient-a');
    dom.app.style.removeProperty('--ambient-b');
    dom.app.style.removeProperty('--ambient-c');
    dom.app.classList.remove('has-cover-ambient');
  }

  /* ---------- composition solver: inspect, loose disc, playing stage ---------- */
  function computeDesiredRig() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const mobile = vw <= 820;
    if (scene === 'inspect') {
      const comp = compositionMetrics();
      if (deckPeek) {
        /* the deck quietly slides in while a disc is lifted out of the case */
        if (mobile) {
          const stageTop = 58;
          const stageBottom = Math.max(stageTop + 230, vh - 150);
          const stageH = stageBottom - stageTop;
          const cy = stageTop + stageH / 2;
          const availW = vw - 22;
          const gap = 10;
          const deckSize = clamp(Math.min(availW * 0.4, stageH * 0.56), 132, 212);
          /* An opened jewel case projects past its layout box on the hinge side
             (its lid is rotated in 3D). Reserve that overhang so the lid never
             clips against the viewport edge under the stronger perspective. */
          const lidPad = inspect.open ? 216 : 0;
          let scale = Math.min(0.72, (availW - gap - deckSize) / (comp.spanX + lidPad), Math.max(0.2, (stageH - 14) / 300));
          scale = Math.max(0.2, scale);
          const caseW = comp.spanX * scale;
          const total = caseW + gap + deckSize;
          const left = Math.max(8, (vw - total) / 2);
          return {
            x: left + caseW / 2, y: cy, scale: scale, caseDx: comp.caseDx, discX: 0, discY: 0,
            deckX: left + caseW + gap + deckSize / 2, deckY: cy, deckSize: deckSize
          };
        }
        const pad = clamp(vw * 0.04, 28, 88);
        const deckSize = clamp(vw * 0.24, 240, 332);
        const gap = clamp(vw * 0.035, 22, 54);
        const avail = Math.max(280, vw - pad * 2);
        const scale = Math.max(0.24, Math.min(0.82, (avail - gap - deckSize) / comp.spanX, (vh - 120) / comp.spanY));
        const caseW = comp.spanX * scale;
        const total = caseW + gap + deckSize;
        const left = Math.max(12, pad + Math.max(0, (avail - total) / 2));
        const y = vh * 0.49;
        return {
          x: left + caseW / 2, y: y, scale: scale, caseDx: comp.caseDx, discX: 0, discY: 0,
          deckX: left + caseW + gap + deckSize / 2, deckY: y, deckSize: deckSize
        };
      }
      if (mobile) {
        const stageTop = 66;
        const stageBottom = vh - 150;
        const stageH = Math.max(230, stageBottom - stageTop);
        const cy = stageTop + stageH / 2;
        const fitW = Math.min(0.9, (vw - 26) / comp.spanX);
        const fitH = Math.min(0.9, (stageH - 16) / comp.spanY);
        const scale = Math.max(0.16, Math.min(fitW, fitH));
        const y = cy - comp.groupOffsetY * scale;
        return { x: vw / 2, y: y, scale: scale, caseDx: comp.caseDx, discX: comp.discX, discY: comp.discY };
      }
      const pad = clamp(vw * 0.06, 44, 130);
      const scale = Math.max(0.28, Math.min(0.94, (vw - pad * 2) / comp.spanX, (vh - 110) / comp.spanY));
      return { x: vw / 2, y: vh * 0.5 - comp.groupOffsetY * scale, scale: scale, caseDx: comp.caseDx, discX: comp.discX, discY: comp.discY };
    }
    if (scene === 'playing') {
      const open = inspect.open;
      const spanX = open ? INSPECT_OPEN_SPAN : 340;
      const showDeck = player.discOnDeck || deckPeek || player.state === 'loading' || inspect.holdStage;
      if (!showDeck) {
        /* the disc is back in its case and the deck has faded out: the
           record owns the stage again, with only the info panel beside it */
        const comp = compositionMetrics();
        if (mobile) {
          const panelH = Math.min(Math.max(dom.infoPanel.offsetHeight || 300, 190), vh * 0.52);
          const stageTop = 58;
          const stageBottom = Math.max(stageTop + 190, vh - panelH - 40);
          const stageH = stageBottom - stageTop;
          const cy = stageTop + stageH / 2;
          const scale = Math.max(0.16, Math.min(0.62, (vw - 24) / comp.spanX, (stageH - 14) / comp.spanY));
          return {
            x: vw / 2, y: cy - comp.groupOffsetY * scale, scale: scale,
            caseDx: open ? INSPECT_OPEN_DX : 0, discX: 0, discY: 0
          };
        }
        const pad = clamp(vw * 0.03, 18, 54);
        const panelW = dom.infoPanel.offsetWidth || Math.min(vw * 0.29, 360);
        const cs = getComputedStyle(dom.infoPanel);
        const rightPx = parseFloat(cs.right) || 0;
        const rightLimit = vw - rightPx - panelW - 14;
        const avail = Math.max(220, rightLimit - pad * 2);
        const scale = Math.max(0.2, Math.min(0.78, avail / comp.spanX, (vh - 120) / comp.spanY));
        return {
          x: pad + avail / 2, y: vh * 0.49, scale: scale,
          caseDx: open ? INSPECT_OPEN_DX : 0, discX: 0, discY: 0
        };
      }
      if (mobile) {
        const panelH = Math.min(Math.max(dom.infoPanel.offsetHeight || 300, 190), vh * 0.52);
        const stageTop = 58;
        const stageBottom = Math.max(stageTop + 190, vh - panelH - 40);
        const stageH = stageBottom - stageTop;
        const cy = stageTop + stageH / 2;
        const availW = vw - 22;
        const gap = 10;
        let deckSize = clamp(Math.min(availW * 0.4, stageH * 0.56), 132, 212);
        const maxCaseW = Math.max(110, availW - gap - deckSize);
        const lidPad = open ? 216 : 0;
        let scale = Math.min(maxCaseW / (spanX + lidPad), Math.max(0.18, (stageH - 14) / 300), 0.62);
        scale = Math.max(0.16, scale);
        const caseW = spanX * scale;
        const total = caseW + gap + deckSize;
        const left = Math.max(8, (vw - total) / 2);
        return {
          x: left + caseW / 2, y: cy, scale: scale, caseDx: open ? INSPECT_OPEN_DX : 0, discX: 0, discY: 0,
          deckX: left + caseW + gap + deckSize / 2, deckY: cy, deckSize: deckSize
        };
      }
      const pad = clamp(vw * 0.03, 18, 54);
      const panelW = dom.infoPanel.offsetWidth || Math.min(vw * 0.29, 360);
      const cs = getComputedStyle(dom.infoPanel);
      const rightPx = parseFloat(cs.right) || 0;
      const rightLimit = vw - rightPx - panelW - 14;
      const deckSize = clamp(vw * 0.24, 240, 336);
      const gap = clamp(vw * 0.035, 22, 54);
      const avail = Math.max(220, rightLimit - pad * 2);
      let scale = Math.min(0.82, (avail - gap - deckSize) / spanX);
      scale = Math.max(0.22, scale);
      const caseW = spanX * scale;
      const total = caseW + gap + deckSize;
      let left = Math.max(12, pad + Math.max(0, (avail - total) / 2));
      if (open) {
        /* The opened lid swings toward the viewer and projects ~100 local px
           past the book's layout box; nudge the stage right so it keeps a
           margin at the viewport edge while staying clear of the info panel. */
        const minLeft = 102 * scale + 10;
        const maxLeft = Math.max(12, rightLimit - total - 8);
        left = Math.min(Math.max(left, minLeft), maxLeft);
      }
      const y = vh * 0.49;
      return {
        x: left + caseW / 2, y: y, scale: scale, caseDx: open ? INSPECT_OPEN_DX : 0, discX: 0, discY: 0,
        deckX: left + caseW + gap + deckSize / 2, deckY: y, deckSize: deckSize
      };
    }
    return null;
  }
  function applySceneLayout(instant) {
    const t = computeDesiredRig();
    if (!t) return;
    const apply = function () {
      dom.inspectRig.style.setProperty('--rig-x', t.x + 'px');
      dom.inspectRig.style.setProperty('--rig-y', t.y + 'px');
      dom.inspectRig.style.setProperty('--rig-scale', String(t.scale));
      dom.inspectRig.style.setProperty('--case-dx', (t.caseDx || 0) + 'px');
      dom.inspectRig.style.setProperty('--disc-x', (t.discX || 0) + 'px');
      dom.inspectRig.style.setProperty('--disc-y', (t.discY || 0) + 'px');
      if (t.deckX != null) {
        dom.deck.style.setProperty('--deck-x', t.deckX + 'px');
        dom.deck.style.setProperty('--deck-y', (t.deckY != null ? t.deckY : window.innerHeight / 2) + 'px');
        if (t.deckSize) dom.deck.style.setProperty('--ds', t.deckSize + 'px');
      }
      if (dom.returnPrompt) {
        /* anchor the return prompt just below the case, inside the record area */
        const cx = t.x + (t.caseDx || 0) * t.scale;
        let cy = t.y + 150 * t.scale + 36;
        const maxY = window.innerHeight - 64;
        cy = Math.max(96, Math.min(maxY, cy));
        dom.returnPrompt.style.setProperty('--prompt-x', clamp(cx, 112, window.innerWidth - 112) + 'px');
        dom.returnPrompt.style.setProperty('--prompt-y', cy + 'px');
      }
    };
    dom.inspectLayer.classList.toggle('is-deck-peek', !!deckPeek);
    if (!instant && !reduceMotion.matches) { apply(); return; }
    dom.inspectLayer.classList.add('is-instant');
    apply();
    void dom.inspectRig.offsetWidth;
    dom.inspectLayer.classList.remove('is-instant');
  }

  /* ---------- unified jewel-case hand-off: model ⇄ shelf slot / wall tile -----
     Every shelf slot, wall morph and inspect rig now shows the SAME 340×300×30
     model (.insp-base + .insp-lid). A flight is one real object moving — no
     cross-fade between two different boxes.
       flyShelfOpen   : shelf slot pose (parallax + camera) → inspect rest pose
       flyShelfReturn : inspect pose (rotation / lid / off-centre) → slot pose
       flyWallOpen    : flat sleeve → front-view case at the rig → inspect pose
       flyWallReturn  : front-view case → flat sleeve melting into the wall tile
     Only the shelf / wall branches of openInspect / returnCaseToLibraryView
     use these; reduced-motion keeps the short legacy paths. */
  const CASE_W = 340;
  const CASE_H = 300;
  /* closed jewel-case depth = 30 (a real jewel case is ~10mm on a 142mm sleeve,
     ≈ 24px on this 340px model; 30 keeps the plastic shell readable):
     base −8…+8, lid hinge plane +17, lid faces ±5 → outer faces +12…+22 */
  const CASE_LID_Z = 17; /* the lid's hinge plane (was 25 in the 46-deep model) */
  const CASE_FACE_Z = 5; /* lf-front / lf-back sit ±5 around the lid plane */
  const CASE_FLAT_Z = -CASE_LID_Z; /* lid-front local z that lands on the wall plane (z 0) */

  function shelfCameraCss() {
    if (shelfCameraIsIdle()) {
      const base = shelfBaseZoom();
      return 'translate3d(0px, 0px, 0px) scale(' + (Math.abs(base - 1) < 0.001 ? '1' : base.toFixed(4)) + ')';
    }
    return 'translate3d(' + SHELF_CAMERA.x.toFixed(2) + 'px, ' + SHELF_CAMERA.y.toFixed(2) + 'px, 0px) scale(' + SHELF_CAMERA.zoom.toFixed(4) + ')';
  }

  function baseStageTransform(s) {
    const sc = (s.cw / 340).toFixed(5);
    return 'translate(-50%, -50%) rotateZ(' + s.rz + 'deg) rotateY(' + s.ry + 'deg) rotateX(' + s.rx + 'deg) scale3d(' + sc + ', ' + sc + ', ' + sc + ')';
  }

  function buildShelfStage(album, opts) {
    opts = opts || {};
    const root = document.createElement('div');
    root.className = 'fly-shelf';
    root.setAttribute('aria-hidden', 'true');
    const cam = document.createElement('div');
    cam.className = 'fly-shelf-cam';
    const slot = document.createElement('div');
    slot.className = 'fly-shelf-slot';
    let shadow = null;
    if (opts.shadow !== false) {
      shadow = document.createElement('span');
      shadow.className = 'slot-shadow';
      slot.appendChild(shadow);
    }
    const stage = document.createElement('div');
    stage.className = 'slot-stage';
    stage.innerHTML = caseModelMarkup(album, { tray: !!opts.tray, page: opts.page || 0 });
    slot.appendChild(stage);
    cam.appendChild(slot);
    root.appendChild(cam);
    setVars(root, paletteVars(album.palette, album.focal));
    return { root: root, cam: cam, slot: slot, stage: stage, model: stage.firstElementChild, shadow: shadow };
  }

  /* A flying shelf clone must start in the same projection as the live shelf:
     the side layout uses a shorter shared lens than front/ring, so copy the
     shelf's computed perspective onto the clone's own camera. */
  function syncShelfFlightLens(cam) {
    if (!cam || !dom.shelf) return;
    const cs = window.getComputedStyle(dom.shelf);
    if (cs && cs.perspective && cs.perspective !== 'none') {
      cam.style.perspective = cs.perspective;
      cam.style.perspectiveOrigin = cs.perspectiveOrigin || '';
    }
  }

  function buildWallStage(album, ar, opts) {
    opts = opts || {};
    const root = document.createElement('div');
    root.className = 'fly-wall';
    root.setAttribute('aria-hidden', 'true');
    const holder = document.createElement('div');
    holder.className = 'fly-wall-holder';
    holder.innerHTML = caseModelMarkup(album, { tray: !!opts.tray, page: opts.page || 0 });
    root.appendChild(holder);
    setVars(root, paletteVars(album.palette, album.focal));
    return { root: root, holder: holder, model: holder.firstElementChild, ar: clamp(ar || 1, 0.4, 2.6) };
  }

  function wallHolderTransform(cx, cy, scale) {
    return 'translate3d(' + (cx - 170).toFixed(1) + 'px, ' + (cy - 150).toFixed(1) + 'px, 0px) scale(' + scale.toFixed(4) + ')';
  }

  function caseSideFaces(model) {
    return ['lf-back', 'lf-left', 'lf-right', 'lf-top', 'lf-bottom']
      .map(function (cls) { return model.querySelector('.' + cls); })
      .filter(Boolean);
  }

  /* Re-create the tray's state inside a return flight: the disc either still
     sits in the tray (possibly rotated by a hand drag) or the tray is empty
     because the disc is currently out — the same thing the inspect rig shows. */
  function applyFlightTray(root, tray) {
    if (!root || !tray) return;
    const sel = tray.disc != null ? '.in-tray[data-case-disc="' + Math.max(1, Math.round(Number(tray.disc) || 1)) + '"]' : '.in-tray';
    const wrap = root.querySelector(sel) || root.querySelector('.in-tray');
    if (wrap) wrap.classList.toggle('is-away', !!tray.away);
    const disc = wrap ? wrap.querySelector('.disc') : null;
    if (disc) disc.style.transform = '';
  }

  function flyWallOpen(album, source, target, finishOpen) {
    const parts = buildWallStage(album, source.ratio);
    const root = parts.root;
    const holder = parts.holder;
    const model = parts.model;
    const cover = model.querySelector('.lf-front');
    const base = model.querySelector('.insp-base');
    const sides = caseSideFaces(model);
    if (!cover || !base) { parts.root.remove(); return false; }
    const ar = parts.ar;
    const H0 = CASE_W / ar;
    const s0 = source.scale || 0.3;
    const s1 = target.scale;
    const targetCx = target.x + (target.caseDx || 0) * target.scale;
    const targetCy = target.y;
    const DUR = 860;
    root.classList.add('is-flat');
    holder.style.transform = wallHolderTransform(source.cx, source.cy, s0);
    cover.style.height = H0.toFixed(2) + 'px';
    cover.style.marginTop = (-H0 / 2).toFixed(2) + 'px';
    cover.style.transform = 'translateZ(' + CASE_FLAT_Z + 'px)';
    dom.flyLayer.appendChild(root);
    let settled = false;
    const anims = [];
    let flatTimer = 0;
    const land = function () {
      if (settled) return;
      settled = true;
      window.clearTimeout(flatTimer);
      anims.forEach(function (a) { try { a.cancel(); } catch (err) { /* ignore */ } });
      try { root.remove(); } catch (err) { /* ignore */ }
      if (inspect.albumId !== album.id) return;
      /* hand over in the front-view pose with no transition, then settle into
         the resting inspection angle so the turn continues seamlessly */
      const caseEl = dom.inspectRig.querySelector('.inspect-case');
      dom.inspectLayer.classList.add('is-instant');
      if (caseEl) {
        caseEl.style.setProperty('--irx', '0deg');
        caseEl.style.setProperty('--iry', '0deg');
        caseEl.style.setProperty('--irz', '0deg');
      }
      dom.inspectRig.classList.remove('is-arriving');
      void dom.inspectRig.offsetWidth;
      dom.inspectLayer.classList.remove('is-instant');
      finishOpen();
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          if (inspect.albumId === album.id) applyInspectRotation();
        });
      });
    };
    window.setTimeout(land, 1400);
    try {
      /* the sleeve flies to the rig while folding into the case */
      anims.push(holder.animate([
        { transform: wallHolderTransform(source.cx, source.cy, s0) },
        { transform: wallHolderTransform(targetCx, targetCy, s1) }
      ], { duration: DUR, easing: 'cubic-bezier(.22,.8,.16,1)', fill: 'both' }));
      /* the lid front: grows from the sleeve's ratio to the 340×300 face while
         rising off the wall plane (z 0) to its resting depth (z +22 = lid 17 + face 5) */
      anims.push(cover.animate([
        { height: H0.toFixed(2) + 'px', marginTop: (-H0 / 2).toFixed(2) + 'px', transform: 'translateZ(' + CASE_FLAT_Z + 'px)' },
        { height: CASE_H + 'px', marginTop: (-CASE_H / 2) + 'px', transform: 'translateZ(' + CASE_FACE_Z + 'px)' }
      ], { duration: DUR, easing: 'cubic-bezier(.3,.7,.2,1)', fill: 'both' }));
      /* the rest of the case materialises as the sleeve peels off the wall */
      anims.push(base.animate([
        { opacity: 0, offset: 0 }, { opacity: 0, offset: 0.44 }, { opacity: 1, offset: 0.8 }, { opacity: 1, offset: 1 }
      ], { duration: DUR, easing: 'linear', fill: 'both' }));
      sides.forEach(function (face) {
        anims.push(face.animate([
          { opacity: 0, offset: 0 }, { opacity: 0, offset: 0.44 }, { opacity: 1, offset: 0.8 }, { opacity: 1, offset: 1 }
        ], { duration: DUR, easing: 'linear', fill: 'both' }));
      });
      /* the case turns in the hand mid-flight, ending front-facing */
      anims.push(model.animate([
        { transform: 'rotateZ(0deg) rotateY(0deg) rotateX(0deg)' },
        { transform: 'rotateZ(0deg) rotateY(-32deg) rotateX(5deg)', offset: 0.46 },
        { transform: 'rotateZ(0deg) rotateY(0deg) rotateX(0deg)' }
      ], { duration: DUR, easing: 'cubic-bezier(.34,.6,.3,1)', fill: 'both' }));
      flatTimer = window.setTimeout(function () { if (!settled) root.classList.remove('is-flat'); }, DUR * 0.46);
      anims[0].finished.then(land).catch(function () { /* cancelled */ });
    } catch (err) { land(); }
    return true;
  }

  function flyWallReturn(album, origin, targetRect, land, targetTile) {
    const ar = clamp(targetRect.width / Math.max(1, targetRect.height), 0.4, 2.6);
    /* v112 batch6 m09894-1: the returning wall clone must be built with its
       leaves already folded on the right stack. At hand-off the lid is already
       swinging shut, so a clone built at the turned spread would stick its
       turned page out to the left of the cover for a few frames and then snap
       away — the "wrong texture flashes and disappears" seen on wall Back/logo.
       The folded leaves still carry the page art on the right stack, matching
       the live rig (which is folded in the same frame before the hand-off). */
    const parts = buildWallStage(album, ar, { tray: true, page: 0 });
    const root = parts.root;
    const holder = parts.holder;
    const model = parts.model;
    const cover = model.querySelector('.lf-front');
    const base = model.querySelector('.insp-base');
    const sides = caseSideFaces(model);
    if (!cover || !base) { root.remove(); land(); return; }
    /* the CD travels inside its case; it only dissolves once the case itself
       dissolves into the flat sleeve (the tray lives inside the base) */
    applyFlightTray(root, origin.tray);
    const H1 = CASE_W / ar;
    let tileCx = targetRect.left + targetRect.width / 2;
    let tileCy = targetRect.top + targetRect.height / 2;
    const s0 = origin.scale;
    let s1 = Math.max(0.02, targetRect.width / CASE_W);
    const DUR = 800;
    holder.style.transform = wallHolderTransform(origin.cx, origin.cy, s0);
    cover.style.height = CASE_H + 'px';
    cover.style.marginTop = (-CASE_H / 2) + 'px';
    cover.style.transform = 'translateZ(' + CASE_FACE_Z + 'px)';
    dom.flyLayer.appendChild(root);
    let lid = null;
    const lidEl = model.querySelector('.insp-lid');
    if (origin.lidOpen && lidEl && origin.lid && origin.lid !== 'none') {
      lidEl.style.transform = origin.lid;
      lid = lidEl;
    }
    let settled = false;
    const anims = [];
    let flatTimer = 0;
    let rafId = 0;
    const bezier = function (t, x1, y1, x2, y2) {
      if (t <= 0) return 0;
      if (t >= 1) return 1;
      let lo = 0;
      let hi = 1;
      let u = t;
      for (let i = 0; i < 10; i++) {
        u = (lo + hi) / 2;
        const x = 3 * (1 - u) * (1 - u) * u * x1 + 3 * (1 - u) * u * u * x2 + u * u * u;
        if (x < t) lo = u; else hi = u;
      }
      const uu = (lo + hi) / 2;
      return 3 * (1 - uu) * (1 - uu) * uu * y1 + 3 * (1 - uu) * uu * uu * y2 + uu * uu * uu;
    };
    const done = function () {
      if (settled) return;
      settled = true;
      if (rafId) { window.cancelAnimationFrame(rafId); rafId = 0; }
      window.clearTimeout(flatTimer);
      anims.forEach(function (a) { try { a.cancel(); } catch (err) { /* ignore */ } });
      try { root.remove(); } catch (err) { /* ignore */ }
      land();
    };
    window.setTimeout(done, 1500);
    try {
      /* The wall can scroll while the case is flying home, so the holder is
         driven by rAF instead of a fixed destination keyframe: every frame
         re-reads the tile and retargets the eased position/scale. */
      const start = (window.performance && performance.now) ? performance.now() : Date.now();
      const tick = function (now) {
        if (settled) return;
        if (targetTile && targetTile.isConnected) {
          const tr = targetTile.getBoundingClientRect();
          if (tr.width >= 2 && tr.height >= 2) {
            tileCx = tr.left + tr.width / 2;
            tileCy = tr.top + tr.height / 2;
            s1 = Math.max(0.02, tr.width / CASE_W);
          }
        }
        const tt = clamp((now - start) / DUR, 0, 1);
        const e = bezier(tt, 0.3, 0.72, 0.16, 1);
        holder.style.transform = wallHolderTransform(
          origin.cx + (tileCx - origin.cx) * e,
          origin.cy + (tileCy - origin.cy) * e,
          origin.scale + (s1 - origin.scale) * e
        );
        if (tt >= 1) { done(); return; }
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
      /* the front face shrinks back to the tile's ratio and drops to the wall plane */
      anims.push(cover.animate([
        { height: CASE_H + 'px', marginTop: (-CASE_H / 2) + 'px', transform: 'translateZ(' + CASE_FACE_Z + 'px)' },
        { height: H1.toFixed(2) + 'px', marginTop: (-H1 / 2).toFixed(2) + 'px', transform: 'translateZ(' + CASE_FLAT_Z + 'px)' }
      ], { duration: DUR, easing: 'cubic-bezier(.3,.7,.2,1)', fill: 'both' }));
      /* case material dissolves while the sleeve floats up and turns flat */
      anims.push(base.animate([
        { opacity: 1, offset: 0 }, { opacity: 0, offset: 0.56 }, { opacity: 0, offset: 1 }
      ], { duration: DUR, easing: 'linear', fill: 'both' }));
      sides.forEach(function (face) {
        anims.push(face.animate([
          { opacity: 1, offset: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 0, offset: 1 }
        ], { duration: DUR, easing: 'linear', fill: 'both' }));
      });
      anims.push(model.animate([
        { transform: 'rotateZ(0deg) rotateY(0deg) rotateX(0deg)' },
        { transform: 'rotateZ(0deg) rotateY(-28deg) rotateX(4deg)', offset: 0.45 },
        { transform: 'rotateZ(0deg) rotateY(0deg) rotateX(0deg)' }
      ], { duration: DUR, easing: 'cubic-bezier(.34,.6,.3,1)', fill: 'both' }));
      flatTimer = window.setTimeout(function () { if (!settled) root.classList.add('is-flat'); }, DUR * 0.5);
      if (lid) {
        anims.push(lid.animate([
          { transform: origin.lid },
          { transform: 'translateZ(' + CASE_LID_Z + 'px) rotateY(0deg)' }
        ], { duration: 320, easing: 'cubic-bezier(.4,.1,.2,1)', fill: 'both' }));
      }
      anims[0].finished.then(done).catch(function () { /* cancelled */ });
    } catch (err) { done(); }
  }

  /* Keep a hand-rotated case's angle in (-180, 180]. A full 370° spin and a 10°
     turn show the same face; storing the short equivalent makes the return
     animation retrace 10° instead of unwinding 370° the wrong way. */
  function wrapInspectAngle(deg) {
    let a = ((Number(deg) || 0) + 180) % 360;
    if (a < 0) a += 360;
    return a - 180;
  }

  /* Normalize the stored angle to its short equivalent without letting the CSS
     transition replay the difference. The visible pose is unchanged: 370° and
     10° are the same orientation. */
  function normalizeInspectAngleSilently(els) {
    const wrapped = wrapInspectAngle(inspect.ry);
    if (Math.abs(wrapped - inspect.ry) < 0.01) return;
    const data = els || getInspectEls();
    if (!data || !data.caseEl || dom.inspectLayer.hidden) {
      inspect.ry = wrapped;
      return;
    }
    dom.inspectLayer.classList.add('is-angle-normalizing');
    inspect.ry = wrapped;
    applyInspectRotation();
    void data.caseEl.offsetWidth;
    dom.inspectLayer.classList.remove('is-angle-normalizing');
  }

  /* The returning inspect rig at the moment it is captured: its rest position /
     scale (including any hand drag) and the orientation it currently shows. */
  function shelfReturnOrigin(caseEl) {
    if (!caseEl) return null;
    const rig = dom.inspectRig;
    let cx = parseFloat(rig.style.getPropertyValue('--rig-x'));
    let cy = parseFloat(rig.style.getPropertyValue('--rig-y'));
    let scale = parseFloat(rig.style.getPropertyValue('--rig-scale'));
    const caseDx = parseFloat(rig.style.getPropertyValue('--case-dx')) || 0;
    if (!isFinite(cx) || !isFinite(cy) || !isFinite(scale) || scale <= 0) {
      const r = caseEl.getBoundingClientRect();
      if (!r.width) return null;
      cx = r.left + r.width / 2;
      cy = r.top + r.height / 2;
      scale = r.width / CASE_W;
    } else {
      cx += caseDx * scale;
    }
    const lidEl = rig.querySelector('.insp-lid');
    let lid = null;
    let lidOpen = false;
    if (lidEl) {
      const cs = getComputedStyle(lidEl).transform;
      if (cs && cs !== 'none') {
        lid = cs;
        lidOpen = cs !== 'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, ' + CASE_LID_Z + ', 1)';
      }
    }
    /* the disc that sits in (or is missing from) the tray goes with the case;
       on a multi-disc spread that is the disc currently on top of the pages */
    const trayWrap = rig.querySelector('.in-tray[data-case-disc="' + caseCurrentDisc() + '"]') || rig.querySelector('.in-tray');
    const tray = trayWrap ? {
      disc: caseCurrentDisc(),
      away: trayWrap.classList.contains('is-away')
    } : null;
    return { cx: cx, cy: cy, scale: scale, rx: inspect.rx, ry: wrapInspectAngle(inspect.ry), rz: inspect.rz, lid: lid, lidOpen: lidOpen, tray: tray };
  }

  function flyShelfOpen(album, rec, target, finishOpen) {
    if (!rec || !target) return false;
    const idx = shelfSlots.indexOf(rec);
    const m = shelfMetrics;
    const s = m && m.slots ? m.slots[idx] : null;
    if (!s) return false;
    const ring = m.layout === 'ring';
    const liveCase = rec.el.querySelector('.inspect-case');
    const liveShadow = rec.el.querySelector('.slot-shadow');
    let caseFrom = 'none';
    if (liveCase) {
      const cs = getComputedStyle(liveCase).transform;
      if (cs && cs !== 'none') caseFrom = cs;
    }
    let shadowOp = 0;
    if (liveShadow && getComputedStyle(liveShadow).display !== 'none') shadowOp = parseFloat(getComputedStyle(liveShadow).opacity) || 0;
    const parts = buildShelfStage(album, { shadow: !ring && !!liveShadow });
    syncShelfFlightLens(parts.cam);
    shelfFlightActive = true;
    dom.flyLayer.appendChild(parts.root);

    const camCss = shelfCameraCss();
    parts.cam.style.transform = camCss;
    parts.slot.style.left = s.left + 'px';
    parts.slot.style.top = s.top + 'px';
    parts.slot.style.width = s.w + 'px';
    parts.slot.style.height = s.h + 'px';
    const slotFrom = rec.el.style.transform || 'none';
    parts.slot.style.transform = slotFrom;
    /* take the short way round: ring slots carry rz 0..360, so 300° must
       turn +60° into the reading pose instead of spinning -300° the long way */
    const stageFrom = ring
      ? baseStageTransform(Object.assign({}, s, { rz: wrapInspectAngle(s.rz) }))
      : baseStageTransform(s);
    parts.stage.style.transform = stageFrom;
    if (caseFrom !== 'none') parts.model.style.transform = caseFrom;
    if (parts.shadow) parts.shadow.style.opacity = String(shadowOp);

    const targetCx = target.x + (target.caseDx || 0) * target.scale;
    const targetCy = target.y;
    const slotTo = 'translate3d(' + (targetCx - (s.left + s.w / 2)).toFixed(2) + 'px, ' + (targetCy - (s.top + s.h / 2)).toFixed(2) + 'px, 0px) rotateY(0deg) rotateX(0deg)';
    const stageTo = 'translate(-50%, -50%) rotateZ(0deg) rotateY(-14deg) rotateX(-4deg) scale(' + target.scale.toFixed(4) + ')';
    const DUR = 820;
    const EASE = 'cubic-bezier(.22,.8,.16,1)';
    let settled = false;
    const anims = [];
    let timer = 0;
    const land = function () {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      anims.forEach(function (a) { try { a.cancel(); } catch (err) { /* ignore */ } });
      try { parts.root.remove(); } catch (err) { /* ignore */ }
      shelfFlightActive = false;
      if (inspect.albumId !== album.id) return;
      /* the clone ends in the rig's rest pose: swap with no transition */
      dom.inspectLayer.classList.add('is-instant');
      dom.inspectRig.classList.remove('is-arriving');
      void dom.inspectRig.offsetWidth;
      dom.inspectLayer.classList.remove('is-instant');
      finishOpen();
    };
    timer = window.setTimeout(land, DUR + 380);
    try {
      anims.push(parts.cam.animate([
        { transform: camCss },
        { transform: 'translate3d(0px, 0px, 0px) scale(1)' }
      ], { duration: DUR, easing: EASE, fill: 'both' }));
      anims.push(parts.slot.animate([
        { transform: slotFrom },
        { transform: slotTo }
      ], { duration: DUR, easing: EASE, fill: 'both' }));
      anims.push(parts.stage.animate([
        { transform: stageFrom },
        { transform: stageTo }
      ], { duration: DUR, easing: EASE, fill: 'both' }));
      if (caseFrom !== 'none') {
        anims.push(parts.model.animate([
          { transform: caseFrom },
          { transform: 'none' }
        ], { duration: 560, easing: EASE, fill: 'both' }));
      }
      if (parts.shadow) {
        anims.push(parts.shadow.animate([
          { opacity: shadowOp },
          { opacity: 0 }
        ], { duration: 520, easing: 'ease-out', fill: 'both' }));
      }
      anims[0].finished.then(land).catch(function () { /* cancelled */ });
    } catch (err) { land(); }
    return true;
  }

  function flyShelfReturn(album, rec, origin, land, page) {
    if (!rec || !origin) return false;
    const idx = shelfSlots.indexOf(rec);
    const m = shelfMetrics;
    const s = m && m.slots ? m.slots[idx] : null;
    if (!s) return false;
    const ring = m.layout === 'ring';
    /* v112 batch3 #13: the return clone carries the sleeve's printed leaves at
       the spread the user was reading, so the page art stays in the box while
       the lid swings shut instead of vanishing the moment the flight starts. */
    const parts = buildShelfStage(album, { shadow: !ring, tray: true, page: page || 0 });
    syncShelfFlightLens(parts.cam);
    shelfFlightActive = true;
    dom.flyLayer.appendChild(parts.root);
    /* the CD stays in the tray for the whole flight and only disappears in the
       frame the real slot (which has no tray) takes over */
    applyFlightTray(parts.root, origin.tray);

    const sx = s.left + s.w / 2;
    const sy = s.top + s.h / 2;
    const slotFrom = 'translate3d(' + (origin.cx - sx).toFixed(2) + 'px, ' + (origin.cy - sy).toFixed(2) + 'px, 0px) rotateY(0deg) rotateX(0deg)';
    const stageFrom = 'translate(-50%, -50%) rotateZ(' + (origin.rz || 0).toFixed(2) + 'deg) rotateY(' + (origin.ry || 0).toFixed(2) + 'deg) rotateX(' + (origin.rx || 0).toFixed(2) + 'deg) scale(' + origin.scale.toFixed(4) + ')';
    const camTo = shelfCameraCss();
    const slotTo = rec.el.style.transform || 'none';
    /* the ring slot's rz lives in 0..360; choose the target equivalent closest
       to the current inspect rz so the album turns back the short way too */
    let stageTo = baseStageTransform(s);
    if (ring) {
      const fromRz = Number(origin.rz) || 0;
      const toRz = fromRz + wrapInspectAngle((Number(s.rz) || 0) - fromRz);
      const rsc = (s.cw / 340).toFixed(5);
      stageTo = 'translate(-50%, -50%) rotateZ(' + toRz.toFixed(2) + 'deg) rotateY(' + s.ry + 'deg) rotateX(' + s.rx + 'deg) scale3d(' + rsc + ', ' + rsc + ', ' + rsc + ')';
    }
    parts.cam.style.transform = 'translate3d(0px, 0px, 0px) scale(1)';
    parts.slot.style.left = s.left + 'px';
    parts.slot.style.top = s.top + 'px';
    parts.slot.style.width = s.w + 'px';
    parts.slot.style.height = s.h + 'px';
    parts.slot.style.transform = slotFrom;
    parts.stage.style.transform = stageFrom;
    if (parts.shadow) parts.shadow.style.opacity = '0';
    let lid = null;
    if (origin.lidOpen && parts.model) {
      lid = parts.model.querySelector('.insp-lid');
      if (lid && origin.lid && origin.lid !== 'none') lid.style.transform = origin.lid;
      else lid = null;
    }
    const DUR = 780;
    const EASE = 'cubic-bezier(.22,.8,.16,1)';
    let settled = false;
    const anims = [];
    let timer = 0;
    const done = function () {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      anims.forEach(function (a) { try { a.cancel(); } catch (err) { /* ignore */ } });
      try { parts.root.remove(); } catch (err) { /* ignore */ }
      shelfFlightActive = false;
      land();
    };
    timer = window.setTimeout(done, DUR + 420);
    try {
      anims.push(parts.cam.animate([
        { transform: 'translate3d(0px, 0px, 0px) scale(1)' },
        { transform: camTo }
      ], { duration: DUR, easing: EASE, fill: 'both' }));
      anims.push(parts.slot.animate([
        { transform: slotFrom },
        { transform: slotTo }
      ], { duration: DUR, easing: EASE, fill: 'both' }));
      anims.push(parts.stage.animate([
        { transform: stageFrom },
        { transform: stageTo }
      ], { duration: DUR, easing: EASE, fill: 'both' }));
      if (parts.shadow) {
        anims.push(parts.shadow.animate([
          { opacity: 0 },
          { opacity: 0.55 }
        ], { duration: DUR * 0.8, easing: 'ease-out', fill: 'both' }));
      }
      if (lid) {
        anims.push(lid.animate([
          { transform: origin.lid },
          { transform: 'translateZ(' + CASE_LID_Z + 'px) rotateY(0deg)' }
        ], { duration: Math.min(DUR, 720), easing: 'cubic-bezier(.4,.1,.2,1)', fill: 'both' }));
      }
      /* fold the clone's turned leaves back onto the right stack while the lid
         closes (same 0.85s fold as the live rig, no snap) */
      const clonePages = parts.model ? parts.model.querySelectorAll('.cd-page') : [];
      if (clonePages.length) {
        window.setTimeout(function () {
          for (let i = 0; i < clonePages.length; i++) {
            clonePages[i].classList.remove('is-flipped');
            clonePages[i].style.setProperty('--page-z', '12px');
          }
        }, 60);
      }
      anims[0].finished.then(done).catch(function () { /* cancelled */ });
    } catch (err) { done(); }
    return true;
  }

  function openInspect(id, opts) {
    opts = opts || {};
    if (busy || (scene !== 'shelf' && scene !== 'wall')) return;
    if (inspect.albumId || player.deckActive || packing.active) return;
    if (dom.shelf.classList.contains('is-layout-animating')) return;
    const album = getAlbum(id);
    if (!album) return;
    const origin = opts.origin === 'recommend' ? 'recommend' : (opts.origin === 'wall' ? 'wall' : 'shelf');
    hideHoverCard();
    cancelShelfSettle();
    closeMenus();
    busy = true;
    let source = null;
    let shelfRec = null;
    if (origin === 'wall') {
      const tile = Array.prototype.find.call(dom.wall.querySelectorAll('.wall-tile'), function (el) { return el.dataset.wallId === String(id); }) || null;
      if (tile) {
        const rect = tile.getBoundingClientRect();
        if (rect.width > 2 && rect.height > 2) {
          /* wall → case: the sleeve starts on the tile; its width maps onto the
             340px lid-front of the shared case model, so start scale is
             tileWidth / 340 and the model's z 0 plane sits on the wall. */
          source = {
            el: tile, cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2,
            w: rect.width, h: rect.height,
            ratio: rect.width / Math.max(1, rect.height),
            scale: rect.width / 340, rx: 0, ry: 0, rz: 0, wallMorph: true
          };
        }
      }
    } else if (origin === 'shelf') {
      const rec = shelfSlots.find(function (s) { return s.id === String(id); });
      if (rec) {
        shelfRec = rec;
        const idx = shelfSlots.indexOf(rec);
        const s = shelfMetrics && shelfMetrics.slots ? shelfMetrics.slots[idx] : null;
        const rect = rec.el.getBoundingClientRect();
        if (rect.width > 2 && rect.height > 2) {
          source = {
            el: rec.el, cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2,
            scale: (s ? s.cw : rect.width) / 340,
            rx: s ? s.rx : -4, ry: s ? s.ry : -14, rz: s ? s.rz : 0
          };
        }
      }
    }
    if (source && source.el) source.el.style.visibility = 'hidden';

    inspect.albumId = album.id;
    inspect.origin = origin;
    inspect.open = false;
    inspect.locked = true;
    inspect.rx = -4; inspect.ry = -14; inspect.rz = 0;
    inspect.page = 0; inspect.selectedDisc = 1;
    packing.active = false; packing.step = 0; packing.auto = false; packing.busy = false;
    lidClosing = false;
    deckPeek = false;
    dom.app.classList.remove('is-packing');
    dom.app.classList.remove('is-case-hover');
    caseCatchActive = false;
    deckCatchActive = false;
    dom.inspectRig.classList.remove('is-case-catch', 'is-drop-target');
    dom.deck.classList.remove('is-disc-target');
    dom.playerLayer.classList.remove('is-peeking', 'is-visible');
    dom.inspectLayer.classList.remove('is-deck-peek');

    setVars(dom.inspectRig, paletteVars(album.palette, album.focal));
    dom.inspectRigInner.innerHTML = inspectMarkup(album);
    caseSyncPages();
    applyInspectRotation();
    dom.inspectRig.classList.remove('is-dragging');
    hidePanel();
    dom.infoPanel.setAttribute('aria-hidden', 'true');
    dom.playerLayer.hidden = true;

    dom.inspectLayer.hidden = false;
    dom.inspectLayer.classList.toggle('is-rec-enter', origin === 'recommend');
    dom.inspectRig.classList.add('is-arriving');
    setAppScene('inspect');
    applySceneLayout(true);
    clearStageAmbient();
    document.title = album.name + ' — 回声 Echos';
    dom.deck.style.removeProperty('--deck-x');
    dom.deck.style.removeProperty('--deck-y');
    applyInspectRotation();

    const target = computeDesiredRig();
    const finishOpen = function () {
      if (inspect.albumId !== album.id) return;
      dom.inspectRig.classList.remove('is-arriving');
      dom.inspectLayer.classList.remove('is-rec-enter');
      busy = false;
      inspect.locked = false;
      updateDockVisibility();
      updateEdgePeek();
      syncReturnPrompt();
      announce(album.name + ' by ' + album.artist + '. Drag to turn, open the lid, or press Play.');
    };
    /* wall → case: a true morph (flat sleeve → front-view CD case → inspect rig).
       Shelf → rig: the real slot model flies out of the current camera view.
       The generic clone below stays as the fallback (and for reduced motion). */
    if (origin === 'wall' && source && target && !reduceMotion.matches) {
      if (flyWallOpen(album, source, target, finishOpen)) return;
    }
    if (origin === 'shelf' && source && target && shelfRec && !reduceMotion.matches) {
      if (flyShelfOpen(album, shelfRec, target, finishOpen)) return;
    }
    if (source && target && !reduceMotion.matches) {
      const clone = document.createElement('div');
      clone.className = 'fly-case-clone inspect-fly-case';
      clone.setAttribute('aria-hidden', 'true');
      clone.style.width = '340px';
      clone.style.height = '300px';
      clone.innerHTML = inspectMarkup(album);
      Array.prototype.forEach.call(clone.querySelectorAll('[id]'), function (el) { el.removeAttribute('id'); });
      Array.prototype.forEach.call(clone.querySelectorAll('button, a, input, [tabindex]'), function (el) { el.setAttribute('tabindex', '-1'); });
      const innerCase = clone.querySelector('.inspect-case');
      if (innerCase) {
        innerCase.style.setProperty('--irx', '0deg');
        innerCase.style.setProperty('--iry', '0deg');
        innerCase.style.setProperty('--irz', '0deg');
      }
      setVars(clone, paletteVars(album.palette, album.focal));
      dom.flyLayer.appendChild(clone);
      const targetCx = target.x + (target.caseDx || 0) * target.scale;
      const targetCy = target.y;
      /* Keep the fallback's projection identical to the real rig (1100px) and hand
         the clone over to the real case in the same frame with no opacity fade. */
      const fromT = 'perspective(1100px) translate3d(' + (source.cx - 170).toFixed(1) + 'px, ' + (source.cy - 150).toFixed(1) + 'px, 0px) rotateZ(' + source.rz.toFixed(1) + 'deg) rotateY(' + source.ry.toFixed(1) + 'deg) rotateX(' + source.rx.toFixed(1) + 'deg) scale(' + source.scale.toFixed(4) + ')';
      const toT = 'perspective(1100px) translate3d(' + (targetCx - 170).toFixed(1) + 'px, ' + (targetCy - 150).toFixed(1) + 'px, 0px) rotateZ(0deg) rotateY(-14deg) rotateX(-4deg) scale(' + target.scale.toFixed(4) + ')';
      let settled = false;
      const land = function () {
        if (settled) return;
        settled = true;
        try { clone.remove(); } catch (err) { /* ignore */ }
        dom.inspectLayer.classList.add('is-instant');
        void dom.inspectLayer.offsetWidth;
        dom.inspectRig.classList.remove('is-arriving');
        void dom.inspectRig.offsetWidth;
        finishOpen();
        window.requestAnimationFrame(function () {
          window.requestAnimationFrame(function () {
            dom.inspectLayer.classList.remove('is-instant');
          });
        });
      };
      try {
        const anim = clone.animate([
          { transform: fromT, opacity: 1 },
          { transform: toT, opacity: 1 }
        ], { duration: 820, easing: 'cubic-bezier(.22,.8,.16,1)', fill: 'both' });
        anim.finished.then(land).catch(land);
      } catch (err) { land(); }
      window.setTimeout(land, 1100);
    } else {
      window.setTimeout(finishOpen, reduceMotion.matches ? 20 : 30);
    }
  }

  function applyInspectRotation() {
    const els = getInspectEls();
    if (!els.caseEl) return;
    els.caseEl.style.setProperty('--irx', inspect.rx.toFixed(2) + 'deg');
    els.caseEl.style.setProperty('--iry', inspect.ry.toFixed(2) + 'deg');
    els.caseEl.style.setProperty('--irz', inspect.rz.toFixed(2) + 'deg');
  }
  function resetInspectRotation() {
    inspect.rx = -4; inspect.ry = -14; inspect.rz = 0;
    applyInspectRotation();
  }

  /* Is the open sleeve turned so its front / inner pages no longer face the
     viewer? The case rotates by ry (hand drag adds dx*0.42 with no clamp), so
     |wrap(ry)| > threshold means the front is turned away and a disc entering
     or leaving should straighten the case first. v1.1.3 lowered the threshold
     from ±120° to ±60°: the auto-return now triggers across a much wider range
     (60°–180° on each side of the reading pose) so it is easier to trigger.
     A closed lid or a non-inspect scene has no visible tray, so it is never
     reported as "away" (the audio swap flow only runs with the sleeve open). */
  const CASE_FACING_AWAY_ANGLE = 60;
  function caseInnerFacingAway() {
    if (!inspect.albumId || !inspect.open) return false;
    if (scene === 'shelf' || scene === 'wall') return false;
    return Math.abs(wrapInspectAngle(inspect.ry)) > CASE_FACING_AWAY_ANGLE;
  }
  /* v112 batch4 #5: turn the case smoothly back to the reading pose (ry -14,
     rx -4, rz 0 — the same CSS 0.85s transition the hand drag uses) and, when
     needed, bring `disc`'s leaf on top of the spread. Resolves when the
     rotation and the (possible) page fold have both settled, so the caller can
     sample trayDiscInfo()/caseDiscInfo() right away; resolves immediately when
     already facing the disc's page. `opts` = { album, disc } (either optional;
     defaults: inspect album / caseCurrentDisc()). A newer call supersedes the
     settle bookkeeping; user drags are left untouched (the final pose is always
     whatever inspect.rx/ry/rz hold, so later hand rotation keeps working). */
  let caseFaceToken = 0;
  function caseFaceViewer(opts) {
    if (typeof opts === 'number') opts = { disc: opts };
    opts = opts || {};
    const album = caseAlbumOf(opts.album != null ? opts.album : inspect.albumId);
    if (!album || !inspect.albumId || !dom.inspectLayer || dom.inspectLayer.hidden) return Promise.resolve(null);
    if (scene === 'shelf' || scene === 'wall') return Promise.resolve(null);
    const disc = Math.max(1, Math.round(Number(opts.disc != null ? opts.disc : caseCurrentDisc()) || 1));
    const multi = caseIsMulti(album);
    const hasDisc = caseDiscs(album).indexOf(disc) >= 0;
    const targetPage = multi && hasDisc ? Math.min(caseFlipsForDisc(album, disc), caseMaxPage(album)) : null;
    const token = ++caseFaceToken;
    const reduce = !!(reduceMotion && reduceMotion.matches);
    const els = getInspectEls();
    if (!els.caseEl) return Promise.resolve(null);
    /* only a case off the reading pose needs the rotation to run */
    const needRotate = Math.abs(inspect.rx + 4) > 0.01 || Math.abs(inspect.rz) > 0.01 || Math.abs(wrapInspectAngle(inspect.ry) + 14) > 0.01;
    if (needRotate) {
      /* v1.1.3: normalize the stored angle to its short equivalent before the
         return pose is written. A case dragged several turns (e.g. ry 730°)
         would otherwise transition to -14° by spinning the long way round. */
      normalizeInspectAngleSilently(els);
      inspect.rx = -4; inspect.ry = -14; inspect.rz = 0;
      /* a live drag class would suppress the CSS transition */
      dom.inspectRig.classList.remove('is-dragging');
      applyInspectRotation();
    }
    const spinP = needRotate && !reduce ? new Promise(function (res) { window.setTimeout(res, 880); }) : Promise.resolve();
    const flipP = targetPage != null && targetPage !== inspect.page ? caseSetPage(album, targetPage, {}) : Promise.resolve();
    return Promise.all([spinP, flipP]).then(function () {
      if (token === caseFaceToken && !inspectDrag) {
        if (multi && hasDisc) inspect.selectedDisc = caseTopDisc(album, inspect.page);
        caseSyncPages();
        updateInspectDock();
      }
      return caseDiscInfo(disc) || trayDiscInfo() || null;
    });
  }
  window.caseInnerFacingAway = caseInnerFacingAway;
  window.caseFaceViewer = caseFaceViewer;

  function updateInspectDock() {
    updateDockVisibility();
  }

  function lidInteractive() {
    return scene === 'inspect' || (scene === 'playing' && player.deckActive && !packing.active);
  }
  function openInspectLid() {
    if (!lidInteractive() || busy || inspect.locked || packing.active || !inspect.albumId) return;
    if (inspect.open) return;
    window.clearTimeout(lidTimer);
    lidClosing = false;
    inspect.open = true;
    const els = getInspectEls();
    if (els.caseEl) els.caseEl.classList.add('is-open');
    applySceneLayout();
    if (scene === 'playing') syncPlayerUI(); else updateInspectDock();
    updateEdgePeek();
    syncReturnPrompt();
    updateTitleForStage();
    announce('Case opened');
  }
  function closeInspectLid() {
    if (!lidInteractive() || busy || inspect.locked || packing.active || !inspect.albumId) return;
    if (!inspect.open) return;
    const finish = function () {
      inspect.open = false;
      const els = getInspectEls();
      if (els.caseEl) els.caseEl.classList.remove('is-open', 'is-closing-fast');
      applySceneLayout();
      if (scene === 'playing') {
        lidClosing = true;
        window.clearTimeout(lidTimer);
        syncPlayerUI();
        lidTimer = window.setTimeout(function () {
          lidClosing = false;
          if (scene === 'playing') { syncPlayerUI(); }
          syncReturnPrompt();
        }, reduceMotion.matches ? 40 : 760);
      } else {
        updateInspectDock();
      }
      updateEdgePeek();
      syncReturnPrompt();
      updateTitleForStage();
      announce('Case closed — press Return, or click the lid to open it again.');
    };
    const closeAfterPages = function () {
      /* fold every turned page back onto the right stack before the lid falls,
         otherwise a page would be left lying over the closing lid */
      if (caseIsMulti(inspect.albumId) && Number(inspect.page) > 0) {
        caseSetPage(inspect.albumId, 0, {}).then(finish);
        return;
      }
      finish();
    };
    /* make the lid fall with a soft ease from any rotation */
    closeAfterPages();
  }
  function toggleInspectLid() {
    if (inspect.open) closeInspectLid(); else openInspectLid();
  }

  /* v112 batch4 #1: a disc resting in a tray never keeps a hand-drag tilt (the
     loose-disc inspect is gone); clear any legacy inline pose. */
  function applyDiscPoseToTray() {
    const els = getInspectEls();
    if (els.trayDisc) els.trayDisc.style.transform = '';
  }

  /* ---------- inspect drag: rotate the case ---------- */
  function canRotateCase() {
    if (busy || inspect.locked || packing.active || !inspect.albumId) return false;
    if (scene === 'inspect') return true;
    return scene === 'playing' && player.deckActive;
  }
  function onInspectPointerDown(e) {
    if (!canRotateCase()) return;
    if (e.button != null && e.button !== 0) return;
    if (e.target.closest && e.target.closest('.deck')) return;
    /* taking the disc out of the tray is a drag gesture, not a rotation */
    const onDisc = e.target.closest && e.target.closest('.in-tray, .tray-hub, .tray-well, .tray-notch');
    if (onDisc && inspect.open) {
      dismissRecNotice();
      const hitFace = e.target.closest && e.target.closest('.in-tray[data-case-disc], .cd-face[data-case-disc]');
      const dragDisc = hitFace ? Math.max(1, Math.round(Number(hitFace.getAttribute('data-case-disc')) || 1)) : caseCurrentDisc();
      if (startCaseDiscDrag(e, dragDisc)) return;
    }
    e.preventDefault();
    inspectDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, rx: inspect.rx, ry: inspect.ry, rz: inspect.rz, moved: false };
    window.addEventListener('pointermove', onInspectDragMove);
    window.addEventListener('pointerup', onInspectDragEnd);
    window.addEventListener('pointercancel', onInspectDragEnd);
  }
  function onInspectDragMove(e) {
    if (!inspectDrag || e.pointerId !== inspectDrag.id) return;
    const dx = e.clientX - inspectDrag.x;
    const dy = e.clientY - inspectDrag.y;
    if (!inspectDrag.moved && Math.hypot(dx, dy) > 4) {
      inspectDrag.moved = true;
      dom.inspectRig.classList.add('is-dragging');
      document.body.classList.add('is-rotating');
    }
    if (!inspectDrag.moved) return;
    e.preventDefault();
    inspect.rx = clamp(inspectDrag.rx - dy * 0.32, -46, 46);
    inspect.ry = inspectDrag.ry + dx * 0.42;
    inspect.rz = clamp(inspectDrag.rz + (e.shiftKey ? dx * 0.18 : 0), -22, 22);
    applyInspectRotation();
  }
  function onInspectDragEnd(e) {
    if (!inspectDrag || (e && e.pointerId !== inspectDrag.id)) return;
    window.removeEventListener('pointermove', onInspectDragMove);
    window.removeEventListener('pointerup', onInspectDragEnd);
    window.removeEventListener('pointercancel', onInspectDragEnd);
    dom.inspectRig.classList.remove('is-dragging');
    document.body.classList.remove('is-rotating');
    if (inspectDrag.moved) {
      suppressClickUntil = performance.now() + 260;
      /* Keep the visible rotation continuous. The short equivalent is only
         derived when a return/pack animation needs it (shelfReturnOrigin), so
         releasing the pointer never triggers a CSS transition unwind. */
    }
    inspectDrag = null;
  }
  function onInspectClick(e) {
    if (performance.now() < suppressClickUntil) return;
    if (!(scene === 'inspect' || (scene === 'playing' && player.deckActive)) || packing.active || busy || inspect.locked || !inspect.albumId) return;
    if (e.target.closest && e.target.closest('.insp-lid')) { toggleInspectLid(); return; }
    /* multi-disc sleeve: tap a page (outside its tray) to fold the leaf over —
       left-stack pages fold back, the top right leaf folds to the left. */
    if (inspect.open && caseIsMulti(inspect.albumId) && e.target.closest && e.target.closest('.cd-page')) {
      if (!e.target.closest('.in-tray, .tray-hub, .tray-well, .tray-notch')) {
        const pageEl = e.target.closest('.cd-page');
        if (caseFlipByClick(Number(pageEl.dataset.page))) return;
      }
    }
    /* Chrome's real pointer hit-testing drops clicks on the open (back-facing) 3D
       lid onto the rig underneath, even though elementsFromPoint reports the lid.
       Treat a rig-targeted click whose coordinates really sit on the open lid as a
       lid click so the case can always be closed. */
    if (inspect.open && e.target.closest && e.target.closest('#inspectRig')
      && !e.target.closest('.in-tray, .tray-hub, .tray-well, .tray-notch, .cd-page, .cd-face')) {
      /* batch4 verification: the open lid's projection also lies behind the flipped
         left page in elementsFromPoint; a genuine hit on a sleeve page/tray disc must
         never fall into the lid fallback (tapping disc 2 on the left page used to
         close the lid). The real hit test already picked the page/disc target above. */
      const stack = document.elementsFromPoint(e.clientX, e.clientY);
      let overLid = false;
      for (let i = 0; i < stack.length; i++) {
        const el = stack[i];
        if (!el.closest) continue;
        if (el.closest('.insp-lid')) { overLid = true; break; }
        if (el.closest('.in-tray') || el.closest('.deck') || el.closest('.info-panel') || el.closest('.dock')) break;
      }
      if (overLid) { toggleInspectLid(); return; }
    }
  }
  /* v112 batch4 #1: the loose-disc (disc-out) inspect is removed. A disc in the
     open sleeve is selected on click and leaves the case only by being dragged
     to the deck (startCaseDiscDrag below); double-click does nothing. */

  /* ---------- v4: the disc leaves the case by dragging it toward the deck ------- */
  function showDeckPeek() {
    if (deckPeek || !dom.playerLayer) return;
    deckPeek = true;
    dom.playerLayer.hidden = false;
    dom.playerLayer.classList.remove('is-deck-away');
    dom.playerLayer.classList.add('is-visible', 'is-peeking', 'is-instant');
    dom.deck.classList.remove('is-leaving');
    dom.deck.dataset.state = 'peek';
    dom.inspectLayer.classList.add('is-deck-peek');
    applySceneLayout();
    /* the machine appears where the peek layout wants it; only later moves ease */
    void dom.deck.offsetWidth;
    dom.playerLayer.classList.remove('is-instant');
    updateDockVisibility();
  }
  function hideDeckPeek() {
    if (!deckPeek) return;
    deckPeek = false;
    dom.app.classList.remove('is-case-hover', 'is-returning-disc');
    dom.inspectLayer.classList.remove('is-deck-peek');
    dom.inspectRig.classList.remove('is-drop-target');
    dom.playerLayer.classList.remove('is-peeking', 'is-visible');
    if (!player.deckActive) dom.playerLayer.hidden = true;
    else if (!player.discOnDeck && player.state === 'eject') dom.playerLayer.classList.add('is-deck-away');
    dom.deck.dataset.state = 'eject';
    applySceneLayout();
    updateDockVisibility();
  }

  /* Face-on diameters for carried discs: the projected bbox of a 3D-rotated
     disc can collapse to a sliver, so carried discs use their layout size
     (plus the rig scale for the tray) to stay a readable, square frisbee. */
  function faceOnTraySize(discEl) {
    const els = getInspectEls();
    const rigScale = parseFloat(dom.inspectRig.style.getPropertyValue('--rig-scale')) || 1;
    const el = discEl || (els && els.trayDisc);
    const base = (el && el.offsetWidth) || 178;
    return Math.max(24, base * rigScale);
  }
  function faceOnDeckDiscSize() {
    return Math.max(24, dom.deckDisc.offsetWidth || 150);
  }

  /* ── carried disc helpers: one continuous 3D ghost from lift to landing ── */
  const DISC_CATCH_CASE = { rx: -8, ry: -24, rz: 0 };
  let caseCatchActive = false;
  let deckCatchActive = false;

  function casePose() {
    return { rx: inspect.rx, ry: inspect.ry, rz: inspect.rz };
  }
  function deckPose() {
    return {
      rx: player.deckRx == null ? 16 : player.deckRx,
      ry: player.deckRy == null ? -18 : player.deckRy,
      rz: 0
    };
  }
  function discPoseTransform(mode, rx, ry, rz) {
    rx = Number(rx) || 0; ry = Number(ry) || 0; rz = Number(rz) || 0;
    if (mode === 'case') {
      return 'rotateZ(' + rz.toFixed(2) + 'deg) rotateY(' + ry.toFixed(2) + 'deg) rotateX(' + rx.toFixed(2) + 'deg)';
    }
    return 'rotateX(' + rx.toFixed(2) + 'deg) rotateY(' + ry.toFixed(2) + 'deg)' + (rz ? ' rotateZ(' + rz.toFixed(2) + 'deg)' : '');
  }
  /* The rotor is the artwork layer that actually spins inside a disc: its
     computed matrix carries the current platter angle (0..360deg) even while
     the animation runs, and is identity in a tray. */
  function discRotorAngle(el) {
    if (!el || !el.querySelector) return 0;
    const rotor = el.querySelector('.disc-rotor');
    if (!rotor) return 0;
    let tf = '';
    try { tf = getComputedStyle(rotor).transform; } catch (err) { return 0; }
    if (!tf || tf === 'none') return 0;
    try {
      const m = new DOMMatrix(tf);
      const deg = Math.atan2(m.m12, m.m11) * 180 / Math.PI;
      return isFinite(deg) ? deg : 0;
    } catch (err) { return 0; }
  }
  /* A carried pose with the artwork's in-plane spin kept as an extra Z turn:
     world = host pose * rotor(spin), which is the same order the DOM uses. */
  function discPoseWithSpin(mode, rx, ry, rz, spin) {
    const base = discPoseTransform(mode, rx, ry, rz);
    const s = Number(spin) || 0;
    return s ? (base + ' rotateZ(' + s.toFixed(2) + 'deg)') : base;
  }
  /* The world-space rotation a disc actually has while it lives in its host
     (case tray / deck platter). The spinning rotor is part of that world
     rotation, so a disc picked up from the platter starts at the exact angle
     the eye saw and eases back to 0deg during the flight. */
  function discWorldTransform(el, includeSpin) {
    if (!el) return '';
    let m = new DOMMatrix();
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.transform && cs.transform !== 'none') {
        try { m = new DOMMatrix(cs.transform).multiply(m); } catch (err) { /* ignore singular */ }
      }
    }
    if (includeSpin !== false && el.querySelector) {
      const rotor = el.querySelector('.disc-rotor');
      if (rotor) {
        try {
          const cs = getComputedStyle(rotor);
          if (cs.transform && cs.transform !== 'none') m = m.multiply(new DOMMatrix(cs.transform));
        } catch (err) { /* ignore singular */ }
      }
    }
    const cols = [
      [m.m11, m.m12, m.m13],
      [m.m21, m.m22, m.m23],
      [m.m31, m.m32, m.m33]
    ].map(function (c) {
      const l = Math.hypot(c[0], c[1], c[2]) || 1;
      return [c[0] / l, c[1] / l, c[2] / l];
    });
    const v = [];
    cols.forEach(function (c) { v.push(c[0], c[1], c[2], 0); });
    v.push(0, 0, 0, 1);
    return 'matrix3d(' + v.map(function (x) { return Number(x.toFixed(5)); }).join(',') + ')';
  }
  function deckDiscInfo(includeSpin) {
    if (!dom.deckDisc) return null;
    const r = dom.deckDisc.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    return {
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      cx: r.left + r.width / 2, cy: r.top + r.height / 2,
      /* use the matrix the deck actually renders with: while the deck is being
         turned it eases toward the new angle, so the target must follow what
         the eye sees instead of the not-yet-reached CSS variables. */
      transform: discWorldTransform(dom.deckDisc, includeSpin !== false),
      faceOn: Math.max(24, dom.deckDisc.offsetWidth || r.width)
    };
  }
  /* Public helpers for the shelf side (contract item 11): the current in-machine
     spin angle in degrees and the full platter matrix including that spin. */
  window.__echosDeckDiscAngle = function () {
    return dom.deckDisc ? discRotorAngle(dom.deckDisc) : 0;
  };
  window.__echosDeckDiscTransform = function () {
    return dom.deckDisc ? discWorldTransform(dom.deckDisc) : '';
  };
  /* `disc` is optional: multi-disc pages each hold their own tray, so callers
     that target a specific disc pass its number; without it this reports the
     disc currently on top (the legacy single-disc behaviour). */
  function trayDiscInfo(disc) {
    const d = disc == null ? null : Math.max(1, Math.round(Number(disc) || 1));
    const wrap = d != null ? caseDiscWrapFor(d) : null;
    const els = getInspectEls();
    const el = wrap ? (wrap.querySelector('.disc') || ((els && els.disc === d) ? els.trayDisc : null)) : (els && els.trayDisc);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    return {
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      cx: r.left + r.width / 2, cy: r.top + r.height / 2,
      transform: discWorldTransform(el),
      faceOn: faceOnTraySize(el)
    };
  }
  function carriedDiscInfo(d) {
    if (!d || !d.ghost || !d.ghost.isConnected) return null;
    const r = d.ghost.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    let tf = '';
    try { tf = getComputedStyle(d.inner).transform; } catch (err) { /* ignore */ }
    if (!tf || tf === 'none') tf = d.carriedFrom || '';
    return {
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      cx: r.left + r.width / 2, cy: r.top + r.height / 2,
      transform: tf,
      faceOn: d.size || r.width
    };
  }
  /* reveal the tray disc in the same frame the flying ghost is removed: the
     opacity/visibility/scale transitions on the tray would otherwise blink */
  function revealTrayDiscInstant(disc) {
    const d = disc == null ? null : Math.max(1, Math.round(Number(disc) || 1));
    const els = getInspectEls();
    const wrap = d != null ? (caseDiscWrapFor(d) || (els && els.disc === d ? els.trayWrap : null)) : (els && els.trayWrap);
    if (!wrap) { applyDiscPoseToTray(); return; }
    wrap.classList.add('is-snap');
    void wrap.offsetWidth;
    wrap.classList.remove('is-away', 'slot-ghost');
    wrap.style.visibility = '';
    wrap.style.transition = '';
    const td = wrap.querySelector('.disc');
    if (td) td.style.visibility = '';
    if (d == null || d === caseCurrentDisc()) applyDiscPoseToTray();
    window.setTimeout(function () {
      try { wrap.classList.remove('is-snap'); } catch (err) { /* ignore */ }
    }, 320);
  }
  /* glide one loose album disc from a source spot (with its real 3-D pose) onto
     the platter / tray. The caller reveals the destination disc before the
     ghost is removed, so the handoff is a swap between two identical discs. */
  /* batch4 #7: a flying ghost lives under the fly-layer's own perspective while
     the real disc lives inside the deck's / sleeve's 3D chain; a ghost of the
     nominal size therefore does not project onto the same pixels as the disc it
     replaces. These helpers solve for the inner scale + box offset that make a
     ghost's projected bounding box equal the real disc's box, so lift, pickup
     and landing swap frames at identical size and position. */
  function flightProjectBox(m, size, bx, by, bz, k, persp, kx, ky) {
    /* project the 4 corners of a box centred at plane point (bx,by,bz) with
       local transform scale(kx,ky) translateZ(bz) R (m = R, rotation only);
       k is the uniform z-scale companion of bz (both 1/0 for the fits below) */
    const h = size / 2;
    const ax = kx == null ? k : kx, ay = ky == null ? k : ky;
    const pts = [[-h, -h], [h, -h], [h, h], [-h, h]];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < 4; i++) {
      const p = m.transformPoint(new DOMPoint(pts[i][0], pts[i][1], 0, 1));
      const z = bz + k * p.z;
      const f = persp.d / (persp.d - z);
      const x = persp.ox + (bx + ax * p.x - persp.ox) * f;
      const y = persp.oy + (by + ay * p.y - persp.oy) * f;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return { left: minX, top: minY, right: maxX, bottom: maxY, w: maxX - minX, h: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
  }
  function flightPerspective() {
    try {
      const cs = getComputedStyle(dom.flyLayer);
      const d = parseFloat(cs.perspective) || 0;
      if (!(d > 0)) return null;
      const parts = (cs.perspectiveOrigin || '0px 0px').split(' ');
      return { d: d, ox: parseFloat(parts[0]) || 0, oy: parseFloat(parts[1]) || 0 };
    } catch (err) { return null; }
  }
  function flightMatrix3d(m) {
    const n = function (v) { return String(Math.round(v * 1e6) / 1e6); };
    return 'matrix3d(' + [m.m11, m.m12, m.m13, 0, m.m21, m.m22, m.m23, 0, m.m31, m.m32, m.m33, 0, 0, 0, 0, 1].map(n).join(',') + ')';
  }
  function flightMatched(transform, faceOn, rect, cx, cy) {
    /* returns {transform, cx, cy, k, z, Rstr}: inner transform
       translateZ(z) scale(k) R and the ghost-box plane centre (cx, cy) such that
       a ghost box of faceOn px with that transform projects onto rect exactly
       under the fly-layer perspective. A flat z=0/scale-1 ghost cannot do that
       near the sleeve (different perspective + rotated pages sit at large z). */
    const fallback = { transform: transform, cx: cx, cy: cy, kx: 1, ky: 1, Rstr: transform || '' };
    const persp = flightPerspective();
    if (!persp || !transform || transform === 'none' || !rect || !(rect.width > 1) || !(rect.height > 1)) return fallback;
    let M;
    try {
      /* a previously fitted transform carries a leading screen-plane scale; strip
         it so R is recovered from the pure world rotation matrix itself */
      let raw = transform;
      const lead = /^scale(?:3d)?\([^)]*\)\s*/.exec(raw);
      if (lead) raw = raw.slice(lead[0].length);
      M = new DOMMatrix(raw);
    } catch (err) { return fallback; }
    let R;
    try {
      const sx = Math.hypot(M.m11, M.m12, M.m13) || 1;
      const sy = Math.hypot(M.m21, M.m22, M.m23) || 1;
      R = new DOMMatrix([M.m11 / sx, M.m12 / sx, M.m13 / sx, 0, M.m21 / sy, M.m22 / sy, M.m23 / sy, 0, M.m31 / sx, M.m32 / sx, M.m33 / sx, 0, 0, 0, 0, 1]);
    } catch (err) { return fallback; }
    const Rstr = flightMatrix3d(R);
    const rcx = rect.left + rect.width / 2, rcy = rect.top + rect.height / 2;
    /* centre-then-size: fix bx/by so the projected box is centred on the target
      的中点, then solve a well-conditioned 2x2 system on (k, z) for width & height. */
    const fitAt = function (kx, ky) {
      let cx = rcx, cy = rcy;
      for (let i = 0; i < 8; i++) {
        const b = flightProjectBox(R, faceOn, cx, cy, 0, 1, persp, kx, ky);
        const ex = rcx - b.cx, ey = rcy - b.cy;
        if (Math.abs(ex) < 0.02 && Math.abs(ey) < 0.02) break;
        cx += ex / 0.94; cy += ey / 0.94;
      }
      const b = flightProjectBox(R, faceOn, cx, cy, 0, 1, persp, kx, ky);
      return { cx: cx, cy: cy, w: b.w, h: b.h };
    };
    let kx = 1, ky = 1, ok = false, cur = fitAt(kx, ky);
    for (let iter = 0; iter < 10; iter++) {
      const rw = cur.w - rect.width, rh = cur.h - rect.height;
      if (Math.abs(rw) < 0.06 && Math.abs(rh) < 0.06) { ok = true; break; }
      const hs = 0.004;
      const rkx = fitAt(kx + hs, ky), rky = fitAt(kx, ky + hs);
      const a = (rkx.w - cur.w) / hs, b = (rky.w - cur.w) / hs;
      const c = (rkx.h - cur.h) / hs, d = (rky.h - cur.h) / hs;
      const det = a * d - b * c;
      if (Math.abs(det) < 1e-12) break;
      const dkx = (-rw * d + b * rh) / det;
      const dky = (-a * rh + c * rw) / det;
      const cap = Math.min(1, 1 / Math.max(1, Math.abs(dkx) / 0.5, Math.abs(dky) / 0.5));
      kx = clamp(kx + dkx * cap, 0.05, 20);
      ky = clamp(ky + dky * cap, 0.05, 20);
      cur = fitAt(kx, ky);
    }
    if (!ok) {
      const rw = Math.abs(cur.w - rect.width), rh = Math.abs(cur.h - rect.height);
      if (rw > 2.5 || rh > 2.5) return fallback;
    }
    return {
      transform: 'scale(' + kx.toFixed(4) + ',' + ky.toFixed(4) + ') ' + Rstr,
      cx: cur.cx, cy: cur.cy, kx: kx, ky: ky, Rstr: Rstr
    };
  }
  function flightInnerAt(fit, s) {
    /* inner transform when the outer ghost box is scaled by s (start of a flight):
       scale3d(kx/s, ky/s, 1/s) then R, so the outer scale(s) yields exactly
       (kx*p.x, ky*p.y, p.z); the same projected box as the s=1 fit at its source. */
    if (!fit || !fit.Rstr) return fit ? fit.transform : '';
    const q = s || 1;
    return 'scale3d(' + ((fit.kx || 1) / q).toFixed(4) + ',' + ((fit.ky || 1) / q).toFixed(4) + ',' + (1 / q).toFixed(4) + ') ' + fit.Rstr;
  }
  function flightFitForBox(fit, fitBox, box) {
    /* the fit was solved for a box of fitBox px; a ghost of another box size keeps
       the same view direction and the same relative projected footprint. */
    if (!fit || !fit.Rstr) return fit ? fit.transform : '';
    const ratio = (Number(box) > 0 && Number(fitBox) > 0) ? box / fitBox : 1;
    if (Math.abs(ratio - 1) < 1e-6) return fit.transform;
    return 'scale(' + ((fit.kx || 1) * ratio).toFixed(4) + ',' + ((fit.ky || 1) * ratio).toFixed(4) + ') ' + fit.Rstr;
  }
  function flyAlbumDiscTo(album, source, target, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      const duration = opts.duration || 700;
      if (!album || !source || !target || !source.rect || !target.rect || reduceMotion.matches) { resolve(); return; }
      let settled = false;
      const finish = function () {
        if (settled) return;
        settled = true;
        try { ghost.remove(); } catch (err) { /* ignore */ }
        /* v112 batch3 #10: hand the dedicated layer back to the shelf level */
        try { dom.flyLayer.style.zIndex = ''; } catch (err) { /* ignore */ }
        resolve();
      };
      /* batch4 #7: match the ghost to the real disc's projected box at both ends */
      const tgt = flightMatched(target.transform, target.faceOn, target.rect, target.cx, target.cy);
      const src = flightMatched(source.transform, source.faceOn, source.rect, source.cx, source.cy);
      const ghost = document.createElement('div');
      ghost.className = 'fly-clone case-disc-ghost';
      ghost.style.width = target.faceOn + 'px';
      ghost.style.height = target.faceOn + 'px';
      ghost.style.left = (tgt.cx - target.faceOn / 2) + 'px';
      ghost.style.top = (tgt.cy - target.faceOn / 2) + 'px';
      setVars(ghost, paletteVars(album.palette, album.focal));
      const inner = document.createElement('div');
      inner.className = 'disc';
      inner.innerHTML = discInnerMarkup(album);
      const s = source.faceOn / target.faceOn;
      inner.style.transform = flightInnerAt(src, s);
      ghost.appendChild(inner);
      /* batch4 #3: a travelling ghost stays beneath a hovering disc in the same
         layer (the hover ghost uses z-index 6); caseFlightLayerZ still decides
         the whole layer against the open sleeve pages. */
      ghost.style.zIndex = '2';
      dom.flyLayer.appendChild(ghost);
      /* v112 batch3 #10: while the sleeve is open the flying disc passes above
         the pages; once the lid is closing/closed it tucks under the lid. */
      try {
        if (typeof window.caseFlightLayerZ === 'function') dom.flyLayer.style.zIndex = String(window.caseFlightLayerZ() || 85);
      } catch (err) { /* ignore */ }
      const dx = src.cx - tgt.cx;
      const dy = src.cy - tgt.cy;
      try {
        const anim = ghost.animate([
          { transform: 'translate3d(' + dx.toFixed(2) + 'px,' + dy.toFixed(2) + 'px,0) scale(' + s.toFixed(4) + ')' },
          { transform: 'translate3d(' + (dx * 0.45).toFixed(2) + 'px,' + (dy * 0.45 - 18).toFixed(2) + 'px,0) scale(' + ((s + 1) / 2).toFixed(4) + ')', offset: 0.55 },
          { transform: 'translate3d(0,0,0) scale(1)' }
        ], { duration: duration, easing: 'cubic-bezier(.22,.74,.16,1)', fill: 'both' });
        anim.finished.then(finish).catch(finish);
        try {
          inner.animate([{ transform: flightInnerAt(src, s) }, { transform: tgt.transform }], {
            duration: duration, easing: 'cubic-bezier(.22,.74,.16,1)', fill: 'both'
          });
        } catch (err) { inner.style.transform = target.transform; }
      } catch (err) { finish(); }
      window.setTimeout(finish, duration + 700);
    });
  }
  function setCaseDisplayPose(pose) {
    const els = getInspectEls();
    if (!els || !els.caseEl) return;
    els.caseEl.style.setProperty('--irx', pose.rx + 'deg');
    els.caseEl.style.setProperty('--iry', pose.ry + 'deg');
    els.caseEl.style.setProperty('--irz', (pose.rz || 0) + 'deg');
  }
  function caseCatch(active) {
    if (caseCatchActive === active) return;
    caseCatchActive = active;
    /* feedback is a glow only: the case keeps its own 3-D pose and model so it
       never flattens or spins while a disc hovers it. The carried disc turns to
       match the case's current pose instead. */
    dom.inspectRig.classList.toggle('is-drop-target', active);
    dom.inspectRig.classList.toggle('is-case-catch', active);
    dom.app.classList.toggle('is-case-hover', active);
  }
  function deckCatch(active) {
    if (deckCatchActive === active) return;
    deckCatchActive = active;
    dom.deck.classList.toggle('is-disc-target', active);
  }
  function resetDiscCatch() {
    caseCatchActive = false;
    deckCatchActive = false;
    dom.inspectRig.classList.remove('is-drop-target', 'is-case-catch');
    dom.deck.classList.remove('is-disc-target');
    dom.app.classList.remove('is-case-hover', 'is-returning-disc');
    applyInspectRotation();
  }
  function isOverCase(x, y, pad) {
    const sel = inspect.open ? '.insp-base, .insp-lid' : '.insp-base';
    const parts = dom.inspectRig.querySelectorAll(sel);
    for (let i = 0; i < parts.length; i++) {
      const r = parts[i].getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const p = pad == null ? 20 : pad;
      if (x >= r.left - p && x <= r.right + p && y >= r.top - p && y <= r.bottom + p) return true;
    }
    return false;
  }
  function isDeckCarryAvailable() {
    if (!dom.playerLayer || dom.playerLayer.hidden) return false;
    return dom.deck.getBoundingClientRect().width > 2;
  }
  /* target picking has hysteresis: it takes a firmer move to gain a target than
     to keep the one already acquired, so a disc hovering an edge never flickers
     the highlight or re-triggers the alignment animation. */
  function dropTargetFor(source, x, y, current) {
    const overCase = isOverCase(x, y, 20) || (current === 'case' && isOverCase(x, y, 54));
    const deckOk = isDeckCarryAvailable();
    const overDeck = deckOk && (isOverDeck(x, y, 18) || (current === 'deck' && isOverDeck(x, y, 46)));
    if (overCase && overDeck) return source === 'deck' ? 'case' : 'deck';
    if (overDeck) return 'deck';
    if (overCase) return 'case';
    return null;
  }
  function ghostTargetPose(target, opts) {
    opts = opts || {};
    if (target === 'case') {
      /* while the disc is out, the tray disc itself is hidden: the pose cached at
         pickup is the only exact record of how the tray sits under the case turns */
      const info = (caseDiscDrag && caseDiscDrag.caseAim) || trayDiscInfo();
      if (info) {
        return { mode: 'case', transform: info.transform, faceOn: info.faceOn, cx: info.cx, cy: info.cy, fit: info.fit || null };
      }
      const p = casePose();
      return {
        rx: p.rx, ry: p.ry, rz: p.rz || 0, mode: 'case',
        transform: discPoseTransform('case', p.rx, p.ry, p.rz || 0)
      };
    }
    if (target === 'deck') {
      /* a disc picked up from the platter keeps the spin it had in the machine;
         a disc coming from the case must not inherit the platter's spin */
      const info = deckDiscInfo(opts.spin === true);
      if (info) {
        /* batch4 #7: aim the ghost at the platter disc's fitted projection so a
           hovering disc covers the real one at the same size */
        const fit = flightMatched(info.transform, info.faceOn, info.rect, info.cx, info.cy);
        return { mode: 'deck', transform: fit.transform, faceOn: info.faceOn, cx: fit.cx, cy: fit.cy, fit: fit };
      }
      const p = deckPose();
      return { rx: p.rx, ry: p.ry, rz: 0, mode: 'deck', transform: discPoseTransform('deck', p.rx, p.ry, 0) };
    }
    return null;
  }
  function applyCarriedDiscPose(d, target, e, snap) {
    if (e) { d.lastX = e.clientX; d.lastY = e.clientY; }
    /* over the case / deck the ghost is aimed by aimCarriedGhost() when the target
       changes, so it settles parallel even if the pointer stops dead still.
       v1.1.3: if this drag would make the case flip / turn to the viewer on
       drop, hover over the case keeps the carried angle instead (no slot aim). */
    const aimed = (target === 'case' && d.keepCasePose)
      ? null
      : ghostTargetPose(target, { spin: d.sourceMode === 'deck' });
    if (aimed) {
      d.mode = aimed.mode;
      if (typeof aimed.rx === 'number') d.rx = aimed.rx;
      if (typeof aimed.ry === 'number') d.ry = aimed.ry;
      d.rz = aimed.rz || 0;
      return;
    }
    if (d.aiming) {
      d.aiming = false;
      try { d.inner.getAnimations().forEach(function (a) { a.cancel(); }); } catch (err) { /* ignore */ }
    }
    const base = d.sourceMode === 'case' ? { rx: -8, ry: -22 } : { rx: 16, ry: -18 };
    const tp = {
      rx: clamp(base.rx - (d.lastY - d.y) * 0.16, -46, 46),
      ry: clamp(base.ry + (d.lastX - d.x) * 0.28, -58, 58),
      rz: 0,
      mode: d.sourceMode
    };
    const k = snap ? 1 : 0.24;
    d.rx += (tp.rx - d.rx) * k;
    d.ry += (tp.ry - d.ry) * k;
    d.rz += (tp.rz - d.rz) * k;
    d.mode = tp.mode;
    /* the in-machine spin eases back to 0deg along the same catch-up curve, so a
       disc dragged off the platter never snaps to upright on the first move */
    d.spin = (Number(d.spin) || 0) * (1 - k);
    if (Math.abs(d.spin) < 0.05) d.spin = 0;
    /* batch4 #7: keep the fitted (anisotropic) scale of the disc we picked up
       while it flies free; the rotation eases back to the pointer pose as before */
    const fkx = Number(d.fitKx) || 1, fky = Number(d.fitKy) || 1;
    const fitK = (Math.abs(fkx - 1) > 0.01 || Math.abs(fky - 1) > 0.01) ? 'scale(' + fkx.toFixed(4) + ',' + fky.toFixed(4) + ') ' : '';
    d.inner.style.transform = fitK + discPoseWithSpin(d.mode, d.rx, d.ry, d.rz, d.spin);
  }
  function aimCarriedGhost(d, pose, mode, duration) {
    if (!d || !d.inner) return;
    /* back over its tray the disc settles upright (spin 0); over the platter it
       keeps the spin it was carrying */
    if (mode === 'case') d.spin = 0;
    const hasMatrix = !!(pose && typeof pose.transform === 'string' && pose.transform.indexOf('matrix') !== -1);
    let to = hasMatrix ? pose.transform : discPoseWithSpin(mode, pose.rx, pose.ry, pose.rz, mode === 'deck' ? (Number(d.spin) || 0) : 0);
    /* batch4 #7: a fitted aim pose was solved for the target's box size; a carried
       disc of another size keeps its own footprint while matching the view angle */
    if (hasMatrix && pose.fit) to = flightFitForBox(pose.fit, pose.faceOn, d.size);
    /* read what the disc currently looks like BEFORE retargeting it, then drop
       any earlier alignment animation so stacked targets can never make the disc
       keep spinning on its own. */
    let from = to;
    try { from = getComputedStyle(d.inner).transform || to; } catch (err) { /* ignore */ }
    try { d.inner.getAnimations().forEach(function (a) { a.cancel(); }); } catch (err) { /* ignore */ }
    if (typeof pose.rx === 'number') d.rx = pose.rx;
    if (typeof pose.ry === 'number') d.ry = pose.ry;
    d.rz = pose.rz || 0;
    d.mode = mode;
    d.inner.style.transform = to;
    d.aiming = false;
    if (reduceMotion.matches || typeof d.inner.animate !== 'function' || from === 'none' || from === to) return;
    try {
      const token = (d.aimToken = (d.aimToken || 0) + 1);
      const anim = d.inner.animate([{ transform: from }, { transform: to }], {
        duration: duration || 460, easing: 'cubic-bezier(.2,.75,.2,1)', fill: 'both'
      });
      d.aiming = true;
      anim.finished.then(function () {
        if (d.aimToken !== token) return;
        d.aiming = false;
        try { anim.cancel(); } catch (err) { /* ignore */ }
      }).catch(function () {
        if (d.aimToken === token) d.aiming = false;
      });
    } catch (err) { /* inline target already applies */ }
  }
  function placeCarriedGhost(d, x, y) {
    if (!d || !d.ghost) return;
    d.lastX = x; d.lastY = y;
    d.ghost.style.left = (x - d.anchorX) + 'px';
    d.ghost.style.top = (y - d.anchorY) + 'px';
  }
  function createCarriedDisc(album, d, className, size) {
    const ghost = document.createElement('div');
    ghost.className = 'fly-clone ' + className;
    ghost.style.width = size + 'px';
    ghost.style.height = size + 'px';
    setVars(ghost, paletteVars(album.palette, album.focal));
    const inner = document.createElement('div');
    inner.className = 'disc';
    inner.innerHTML = discInnerMarkup(album);
    ghost.appendChild(inner);
    /* batch4 #3: carried/travelling discs pass below a waiting hover disc */
    ghost.style.zIndex = '2';
    dom.flyLayer.appendChild(ghost);
    d.ghost = ghost; d.inner = inner; d.size = size;
    return ghost;
  }
  function pickupCarriedDisc(d, sourceRect, sourcePose, sourceMode, sourceTransform, sourceFit) {
    d.sourceMode = sourceMode;
    d.rx = sourcePose.rx || 0; d.ry = sourcePose.ry || 0; d.rz = sourcePose.rz || 0;
    d.mode = sourceMode;
    /* artwork angle at pickup: kept while airborne and eased to 0deg afterwards */
    try { d.spin = sourceMode === 'deck' ? discRotorAngle(dom.deckDisc) : 0; } catch (err) { d.spin = 0; }
    d.fitKx = (sourceFit && sourceFit.kx) || 1;
    d.fitKy = (sourceFit && sourceFit.ky) || 1;
    /* batch4 #7: a fitted transform (screen-plane scale + matrix) already projects
       onto the real disc's box, so the carried copy must NOT morph at pickup. */
    const matched = typeof sourceTransform === 'string' && (sourceTransform.indexOf('scale(') === 0 || sourceTransform.indexOf('scale3d(') === 0);
    d.carriedFrom = (typeof sourceTransform === 'string' && sourceTransform.indexOf('matrix') !== -1)
      ? sourceTransform : discPoseTransform(sourceMode, d.rx, d.ry, d.rz);
    d.inner.style.transform = d.carriedFrom;
    if (matched) return;
    const fromCx = sourceRect.left + sourceRect.width / 2;
    const fromCy = sourceRect.top + sourceRect.height / 2;
    const baseCx = d.lastX - d.anchorX + d.size / 2;
    const baseCy = d.lastY - d.anchorY + d.size / 2;
    const dx = fromCx - baseCx, dy = fromCy - baseCy;
    const scale = clamp(sourceRect.width / Math.max(1, d.size), 0.2, 1.6);
    if (reduceMotion.matches || typeof d.ghost.animate !== 'function') return;
    try {
      d.pickAnim = d.ghost.animate([
        { transform: 'translate3d(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px,0) scale(' + scale.toFixed(3) + ')' },
        { transform: 'translate3d(0px,0px,0) scale(1)' }
      ], { duration: 280, easing: 'cubic-bezier(.2,.78,.18,1)', fill: 'both' });
    } catch (err) { /* ignore */ }
  }
  function setDiscCatchForSource(source, target) {
    caseCatch(target === 'case');
    deckCatch(target === 'deck');
    dom.app.classList.toggle('is-case-hover', target === 'case');
    dom.app.classList.toggle('is-returning-disc', target === 'case' && source === 'deck');
  }

  function startCaseDiscDrag(e, disc) {
    /* v112 batch3 #9: while the machine is playing, a new disc may still be
       pulled out of an opened sleeve (to swap on the deck or put back). */
    const canDrag = scene === 'inspect' || (scene === 'playing' && player.deckActive && (inspect.open || !player.discOnDeck));
    if (!canDrag || !inspect.open || inspect.locked || busy || packing.active || caseDiscDrag) return false;
    const album = getAlbum(inspect.albumId);
    if (!album) return false;
    const want = disc == null ? caseCurrentDisc() : Math.max(1, Math.round(Number(disc) || 1));
    const wrap = caseDiscWrapFor(want);
    const discEl = wrap ? wrap.querySelector('.disc') : null;
    if (!wrap || !discEl) return false;
    e.preventDefault();
    caseDiscDrag = {
      id: e.pointerId, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY,
      moved: false, ghost: null, inner: null, albumId: album.id, size: 0, anchorX: 0, anchorY: 0,
      sourceMode: 'case', mode: 'case', rx: 0, ry: 0, rz: 0, target: null, pickAnim: null,
      keepCasePose: caseDropNeedsAutoAdjust(album, want, 'case'),
      disc: want, wrap: wrap, discEl: discEl
    };
    window.addEventListener('pointermove', onCaseDiscDragMove);
    window.addEventListener('pointerup', onCaseDiscDragEnd);
    window.addEventListener('pointercancel', onCaseDiscDragEnd);
    return true;
  }
  function onCaseDiscDragMove(e) {
    const d = caseDiscDrag;
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) > 7) {
      const album = getAlbum(d.albumId);
      const wrap = d.wrap && d.wrap.isConnected ? d.wrap : caseDiscWrapFor(d.disc);
      const discEl = wrap ? wrap.querySelector('.disc') : null;
      if (!album || !wrap || !discEl) return;
      d.wrap = wrap;
      d.discEl = discEl;
      const rect = discEl.getBoundingClientRect();
      if (rect.width < 2) return;
      const size = faceOnTraySize(discEl);
      const srcInfo = trayDiscInfo(d.disc) || caseDiscInfo(d.disc);
      const fx = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      const fy = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
      d.moved = true;
      /* batch4 #7: the carried copy projects onto the real tray disc's box;
         anchor it so the projected box sits under the pointer at pickup */
      const fit = flightMatched(srcInfo ? srcInfo.transform : '', size, rect, rect.left + rect.width / 2, rect.top + rect.height / 2);
      d.anchorX = e.clientX - fit.cx + size / 2;
      d.anchorY = e.clientY - fit.cy + size / 2;
      d.lastX = e.clientX; d.lastY = e.clientY;
      /* snapshot the tray's true pose before it is hidden, so retargeting the
         ghost (and dropping back) can use the exact matrix it had in the case */
      d.caseAim = srcInfo ? {
        transform: fit.transform,
        faceOn: size,
        cx: fit.cx,
        cy: fit.cy,
        fit: fit
      } : null;
      createCarriedDisc(album, d, 'case-disc-ghost', size);
      placeCarriedGhost(d, e.clientX, e.clientY);
      pickupCarriedDisc(d, rect, {
        rx: inspect.rx,
        ry: inspect.ry,
        rz: inspect.rz || 0
      }, 'case', srcInfo ? fit.transform : '', fit);
      /* batch3 #7: the emptied slot hides AT ONCE (CSS .in-tray.slot-ghost has
         opacity 0 / visibility hidden / transition:none) — no fading ghost CD. */
      wrap.classList.add('slot-ghost');
      document.body.classList.add('is-rotating');
      showDeckPeek();
    }
    if (!d.moved || !d.ghost) return;
    e.preventDefault();
    placeCarriedGhost(d, e.clientX, e.clientY);
    const target = dropTargetFor('case', e.clientX, e.clientY, d.target);
    if (target !== d.target) {
      d.target = target;
      setDiscCatchForSource('case', target);
      const tp = (target === 'case' && d.keepCasePose) ? null : ghostTargetPose(target);
      if (tp) aimCarriedGhost(d, tp, tp.mode, 280);
    }
    applyCarriedDiscPose(d, target, e, false);
  }
  function finishCaseDiscBack(d) {
    if (d.ghost) { try { d.ghost.remove(); } catch (err) { /* ignore */ } d.ghost = null; }
    resetDiscCatch();
    if (document.body.classList.contains('is-rotating')) document.body.classList.remove('is-rotating');
    hideDeckPeek();
    const backWrap = d && d.disc != null ? caseDiscWrapFor(d.disc) : null;
    if (backWrap) backWrap.classList.remove('slot-ghost');
    revealTrayDiscInstant(d && d.disc);
    syncReturnPrompt();
    updateDockVisibility();
    suppressClickUntil = Math.max(suppressClickUntil, performance.now() + 240);
    announce('The disc is back in its case.');
  }
  function onCaseDiscDragEnd(e) {
    if (!caseDiscDrag || (e && e.pointerId !== caseDiscDrag.id)) return;
    window.removeEventListener('pointermove', onCaseDiscDragMove);
    window.removeEventListener('pointerup', onCaseDiscDragEnd);
    window.removeEventListener('pointercancel', onCaseDiscDragEnd);
    const d = caseDiscDrag;
    caseDiscDrag = null;
    document.body.classList.remove('is-rotating');
    /* batch3 #5: the click that follows a drag must never reach onInspectClick
       (a drag released over the case used to fold the page under the ghost
       before the 640ms return flight had even started). Cover the whole
       gesture, not only the moment the flight lands. */
    if (d.moved) suppressClickUntil = performance.now() + 1100;
    if (!d.moved || !d.ghost) {
      /* batch3 #6 / batch4 #1: a single click on a disc only selects it — a disc
         never floats loose; it can only be dragged out of the sleeve. */
      if (e.type === 'pointerup' && scene === 'inspect' && inspect.open && !inspect.locked && !busy && !packing.active && !player.deckActive) {
        const picked = Math.max(1, Math.round(Number(d.disc) || 1));
        const albumNow = getAlbum(inspect.albumId);
        if (albumNow && caseIsMulti(albumNow) && caseFlipsForDisc(albumNow, picked) === clamp(inspect.page, 0, caseMaxPage(albumNow))) {
          inspect.selectedDisc = picked;
          updateInspectDock();
        }
      }
      resetDiscCatch();
      hideDeckPeek();
      updateDockVisibility();
      return;
    }
    const onDeckDrop = e.type === 'pointerup' && dropTargetFor('case', e.clientX, e.clientY, d.target) === 'deck';
    if (onDeckDrop) {
      /* keep the carried disc alive; enterPlaying / swapDiscOnDeck flies this
         same ghost onto the platter — for a multi-disc album the disc that was
         dragged is the one that must start playing, not disc 1. */
      const albumId = d.albumId;
      const album = getAlbum(albumId);
      const ghost = d.ghost;
      d.ghost = null;
      const disc = Math.max(1, Math.trunc(Number(d.disc) || 1));
      /* batch3 #2: the dragged tray is already hidden; hand it over as the
         proper "away" tray and make it the current disc before audio takes
         its inspect-element snapshot, so the other discs on the spread (e.g.
         disc 3 on the left page) stay visible and clickable. */
      if (d.wrap && d.wrap.isConnected) {
        d.wrap.classList.remove('slot-ghost');
        d.wrap.classList.add('is-away');
        d.wrap.style.visibility = '';
      }
      if (album && caseIsMulti(album)) {
        inspect.selectedDisc = disc;
        updateInspectDock();
      }
      caseCatch(false);
      deckCatch(false);
      dom.inspectRig.classList.remove('is-drop-target', 'is-case-catch');
      dom.app.classList.remove('is-case-hover', 'is-returning-disc');
      dom.playerLayer.classList.add('is-visible');
      const multi = !!(album && typeof isMultiDiscAlbum === 'function' ? isMultiDiscAlbum(album) : caseIsMulti(album));
      const startIdx = multi && album && typeof firstIndexOnDisc === 'function'
        ? Math.max(0, firstIndexOnDisc(album, disc))
        : (multi && album && typeof firstIndexOfDisc === 'function' ? Math.max(0, firstIndexOfDisc(album, disc)) : 0);
      const payload = {
        ghost: ghost, ghostInner: d.inner, ghostSize: d.size,
        ghostAnchorX: d.anchorX, ghostAnchorY: d.anchorY
      };
      if (multi && player.deckActive && player.discOnDeck && typeof swapDiscOnDeck === 'function') {
        swapDiscOnDeck(disc, startIdx, payload);
      } else if (player.deckActive && player.discOnDeck) {
        /* single-disc sleeve while its disc is already on the platter:
           nothing to swap, just put the sleeve copy back in its tray */
        try { ghost.remove(); } catch (err) { /* ignore */ }
        finishCaseDiscBack(d);
      } else {
        enterPlaying(albumId, startIdx, payload);
      }
      return;
    }
    /* dropped on the case (or anywhere else): glide home from where the ghost
       actually is, keeping its 3-D angle all the way into the tray */
    const album = getAlbum(d.albumId);
    const wantDisc = Math.max(1, Math.round(Number(d.disc) || 1));
    const sourceInfo = carriedDiscInfo(d);
    /* batch3 #4: if the spread does not show this disc's slot yet, the ghost
       hovers over the open case while the sleeve turns to the right page, then
       lands in the tray — it never flies off to a hidden page and vanishes. */
    const spreadMismatch = !!(album && caseIsMulti(album) && caseFlipsForDisc(album, wantDisc) !== clamp(inspect.page, 0, caseMaxPage(album)));
    if (album && sourceInfo && !reduceMotion.matches) {
      try { d.ghost.remove(); } catch (err) { /* ignore */ }
      d.ghost = null;
      if (spreadMismatch) {
        const caseEl = dom.inspectRig.querySelector('.inspect-case');
        const cr = caseEl ? caseEl.getBoundingClientRect() : null;
        const baseAim = trayDiscInfo(wantDisc) || caseDiscInfo(wantDisc);
        const hover = cr && cr.width && baseAim ? {
          rect: { left: cr.left, top: cr.top, width: cr.width, height: cr.height },
          cx: cr.left + cr.width / 2,
          cy: Math.max(48, cr.top - 30),
          transform: baseAim.transform,
          faceOn: baseAim.faceOn
        } : null;
        if (hover) {
          updateDockVisibility();
          flyAlbumDiscTo(album, sourceInfo, hover, { duration: 300 }).then(function () {
            return caseEnsureDiscOnTop(album, wantDisc);
          }).then(function () {
            const land = trayDiscInfo(wantDisc) || caseDiscInfo(wantDisc);
            return land ? flyAlbumDiscTo(album, hover, land, { duration: 500 }) : null;
          }).then(function () {
            finishCaseDiscBack(d);
          }, function () {
            finishCaseDiscBack(d);
          });
          return;
        }
      }
      const targetInfo = trayDiscInfo(wantDisc) || trayDiscInfo();
      if (targetInfo) {
        flyAlbumDiscTo(album, sourceInfo, targetInfo, { duration: 640 }).then(function () {
          finishCaseDiscBack(d);
        });
        updateDockVisibility();
        return;
      }
    }
    finishCaseDiscBack(d);
  }

  /* bottom Play in inspect: open the lid if needed, then let the disc travel to the deck */
  async function playFromInspect() {
    if (scene !== 'inspect' || busy || inspect.locked || packing.active || player.deckActive || !inspect.albumId) return;
    const albumId = inspect.albumId;
    const openAlbum = getAlbum(albumId);
    if (!openAlbum) return;
    /* multi-disc: Play takes the disc that is on top of the case right now */
    let startIdx = 0;
    if (isMultiDiscAlbum(openAlbum)) {
      /* v112 batch3 #14: the Play button on an open multi-disc sleeve plays the
         left-hand disc of the spread (2*page). */
      const picked = typeof casePlayDisc === 'function' ? casePlayDisc(openAlbum) : inspect.selectedDisc;
      const at = firstIndexOnDisc(openAlbum, Math.trunc(Number(picked) || 1));
      if (at >= 0) startIdx = at;
    }
    if (inspect.open) { await enterPlaying(albumId, startIdx, { fromTray: true }); return; }
    const token = ++playFlow;
    busy = true;
    window.clearTimeout(lidTimer);
    lidClosing = false;
    inspect.open = true;
    const els = getInspectEls();
    if (els && els.caseEl) els.caseEl.classList.add('is-open');
    applySceneLayout();
    updateDockVisibility();
    updateEdgePeek();
    await wait(reduceMotion.matches ? 40 : 880);
    if (token !== playFlow || scene !== 'inspect' || inspect.albumId !== albumId || !inspect.open) { busy = false; return; }
    busy = false;
    await enterPlaying(albumId, startIdx, { fromTray: true });
  }

  /* ==========================================================================
     THE PLAYER — UI glue (audio engine lives just below)
     ========================================================================== */
  function currentTrackInfo() {
    const album = getAlbum(player.albumId);
    if (!album) return null;
    const track = album.tracks[player.trackIndex];
    return track ? { album: album, track: track } : null;
  }
  function plainDuration() {
    const info = currentTrackInfo();
    if (!info) return 0;
    if (player.duration > 0) return player.duration;
    return (info.track.durationMs || 0) / 1000 || 180;
  }
  function elapsedNow() {
    const dur = plainDuration();
    if (!player.isPlaying) return clamp(player.clockBase, 0, dur || 0);
    return clamp(player.clockBase + (performance.now() - player.clockStart) / 1000, 0, dur || Infinity);
  }
  function elapsedRaw() {
    return player.clockBase + (performance.now() - player.clockStart) / 1000;
  }

  function syncPanelReaderLabel(isRecommendation) {
    const btn = byId('panelDescMore');
    if (!btn) return;
    btn.innerHTML = isRecommendation
      ? '<span>Read the full reason</span><em>完整理由</em><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h13M13 6.5l5.5 5.5L13 17.5"/></svg>'
      : '<span>Read the full story</span><em>完整介绍</em><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h13M13 6.5l5.5 5.5L13 17.5"/></svg>';
  }

  /* v1.1.2: group the panel track list by disc. `disc` is a 1-based integer
     produced by the album normalizers; older records without it count as
     disc 1. Groups are ordered by disc, each disc keeps the album's own track
     order, and only multi-disc albums get a heading row. */
  function panelDiscGroups(album) {
    const groups = [];
    const byDisc = new Map();
    (album && Array.isArray(album.tracks) ? album.tracks : []).forEach(function (t, i) {
      const d = Number(t && t.disc);
      const disc = Number.isFinite(d) && d > 0 ? Math.trunc(d) : 1;
      let group = byDisc.get(disc);
      if (!group) { group = { disc: disc, items: [] }; byDisc.set(disc, group); groups.push(group); }
      group.items.push({ track: t, index: i });
    });
    groups.sort(function (a, b) { return a.disc - b.disc; });
    return groups;
  }

  function renderPanel(album) {
    setVars(dom.infoPanel, paletteVars(album.palette, album.focal));
    /* Long names: protection.js clamps the title to fit the panel (` …`);
       the full name stays available via aria-label when clamped. No native
       `title` tooltip is set (protection.js also strips any title attribute). */
    const fitPanelTitle = window.EchosProtection && window.EchosProtection.panelTitle;
    const panelFull = String(album.name == null ? '' : album.name).replace(/\s+/g, ' ').trim();
    const panelName = fitPanelTitle ? fitPanelTitle(album.name) : album.name;
    dom.panelTitle.textContent = panelName;
    if (panelName !== panelFull) dom.panelTitle.setAttribute('aria-label', album.name);
    else dom.panelTitle.removeAttribute('aria-label');
    dom.panelArtist.textContent = album.artist;
    dom.panelYear.textContent = album.releaseYear ? String(album.releaseYear) : '—';
    if (dom.panelCatalog) dom.panelCatalog.textContent = album.catalog || '';
    if (dom.panelGhost) dom.panelGhost.textContent = letterOf(album.name) || 'E';
    const sw = (album.palette.swatch || []).slice(0, 4);
    dom.panelSwatches.innerHTML = sw.map(function (c) { return '<i style="background:' + esc(c) + '"></i>'; }).join('');
    dom.panelPalette.textContent = album.palette.name || album.palette.nameEn || '';
    const recNote = recommendationForAlbum(album);
    dom.panelDesc.textContent = recNote ? (recNote.reason || '') : (album.description || '');
    syncPanelReaderLabel(!!recNote);
    const discGroups = panelDiscGroups(album);
    const multiDisc = discGroups.length > 1;
    const trackRows = [];
    discGroups.forEach(function (group) {
      if (multiDisc) {
        trackRows.push('<li class="panel-disc-item" data-disc="' + group.disc + '">' +
          '<span class="panel-disc-head">Disc ' + group.disc + '</span></li>');
      }
      group.items.forEach(function (item, pos) {
        const t = item.track || {};
        const i = item.index;
        const noRaw = Number(t.no);
        /* Multi-disc albums always number each disc from 01, even for legacy
           snapshots whose upstream `no` was cumulative across discs. */
        const no = multiDisc ? pos + 1 : (Number.isFinite(noRaw) && noRaw > 0 ? Math.trunc(noRaw) : pos + 1);
        trackRows.push('<li class="track-item" data-item-index="' + i + '" data-disc="' + group.disc + '">' +
          '<button class="panel-track" type="button" data-track-index="' + i + '">' +
            '<span class="track-no">' + pad2(no) + '</span>' +
            '<span class="track-name">' + esc(t.name) + '</span>' +
            '<span class="track-dur">' + esc(fmtDuration(t.durationMs, '—')) + '</span>' +
          '</button></li>');
      });
    });
    dom.panelTracks.innerHTML = trackRows.join('');
  }
  function hidePanel() {
    dom.infoPanel.classList.remove('is-visible');
    dom.infoPanel.setAttribute('aria-hidden', 'true');
    dom.infoPanel.inert = true;
  }
  function showPanel(album) {
    dom.infoPanel.inert = false;
    dom.infoPanel.setAttribute('aria-hidden', 'false');
    /* v9: a panel that is already on screen for the same album must not be
       rebuilt — re-entering Play from the case reuses the visible track list
       instead of replacing its DOM (which flashed the right-hand text). */
    var sameAlbum = dom.infoPanel.classList.contains('is-visible') && album &&
      dom.infoPanel.dataset.albumId === String(album.id);
    if (!sameAlbum) {
      renderPanel(album);
      dom.infoPanel.dataset.albumId = album && album.id != null ? String(album.id) : '';
    }
    syncPanelReaderLabel(!!recommendationForAlbum(album));
    dom.infoPanel.classList.add('is-visible');
  }

  function updateProgressUI(t, dur) {
    t = Math.max(0, Number(t) || 0);
    dur = Math.max(0, Number(dur) || 0);
    const pct = dur > 0 ? clamp((t / dur) * 100, 0, 100) : 0;
    dom.progressFill.style.width = pct.toFixed(2) + '%';
    dom.progressKnob.style.left = pct.toFixed(2) + '%';
    dom.timeCurrent.textContent = fmtTime(t);
    dom.timeTotal.textContent = fmtTime(dur);
    dom.progress.setAttribute('aria-valuenow', String(Math.round(pct)));
    dom.progress.setAttribute('aria-valuetext', fmtTime(t) + ' / ' + fmtTime(dur));
  }

  function returnReadyNow() {
    if (busy || packing.active || inspect.locked || lidClosing || !inspect.albumId || inspect.open) return false;
    if (scene === 'inspect') return !player.deckActive;
    if (scene === 'playing') return !!(player.deckActive && !player.discOnDeck);
    return false;
  }
  function syncReturnPrompt() {
    if (!dom.returnPrompt) return;
    const show = returnReadyNow() && !recState.currentId && !recState.emptyOpen;
    dom.returnPrompt.hidden = !show;
    dom.returnPrompt.inert = !show;
    dom.returnPrompt.setAttribute('aria-hidden', show ? 'false' : 'true');
    dom.returnPrompt.classList.toggle('is-visible', show);
  }
  function updateTitleForStage() {
    const active = !!(player.deckActive && player.albumId);
    const info = currentTrackInfo();
    if (scene === 'playing' && active && info) {
      if (player.discOnDeck) {
        const prefix = player.state === 'playing' ? '▶ ' : player.state === 'paused' ? '❚❚ ' : '';
        document.title = prefix + info.track.name + ' — ' + info.album.artist + ' · 回声 Echos';
      } else {
        document.title = info.album.name + ' — 回声 Echos';
      }
    } else if (scene === 'inspect') {
      const a = getAlbum(inspect.albumId);
      document.title = a ? a.name + ' — 回声 Echos' : DEFAULT_TITLE;
    } else if (scene === 'shelf' || scene === 'wall') {
      document.title = DEFAULT_TITLE;
    }
  }

  function syncPlayerUI() {
    const info = currentTrackInfo();
    const active = !!info && player.deckActive;
    const onDeck = !!(active && player.discOnDeck);
    const st = onDeck ? player.state : 'eject';
    dom.deck.dataset.state = st;
    dom.deckDisc.classList.toggle('is-on', onDeck);
    /* keep the rotor animation alive through a pause so resuming never restarts the spin */
    dom.deckDisc.classList.toggle('is-spinning', !!(onDeck && (st === 'playing' || st === 'loading' || st === 'paused')));
    dom.deckDisc.classList.toggle('is-paused', !!(onDeck && st === 'paused'));
    dom.deckState.textContent = st === 'loading' ? 'LOADING' : st === 'playing' ? 'PLAYING' : st === 'paused' ? 'PAUSED' : 'EJECT';
    dom.deckTrack.textContent = active && info && onDeck ? 'TRACK ' + pad2(player.trackIndex + 1) : 'TRACK --';

    const loading = st === 'loading';
    const playing = st === 'playing';
    const locked = packing.active || busy;
    dom.playBtnIco.innerHTML = loading ? ICON.spinner : (playing ? ICON.pause : ICON.play);
    dom.playBtn.setAttribute('aria-label', loading ? '正在载入' : playing ? '暂停' : '播放');
    dom.playBtn.disabled = loading || !onDeck || locked;
    dom.prevBtn.disabled = loading || !onDeck || locked;
    dom.nextBtn.disabled = loading || !onDeck || locked;
    if (dom.packAllBtn) dom.packAllBtn.disabled = locked;
    dom.progress.classList.toggle('is-disabled', !onDeck || loading || locked);
    const ready = returnReadyNow();
    if (dom.returnBtn) dom.returnBtn.hidden = true;
    if (dom.packAllBtn) dom.packAllBtn.hidden = false;
    syncReturnPrompt();
    dom.panelDot.classList.toggle('is-paused', st === 'paused');
    dom.panelDot.classList.toggle('is-loading', loading);
    let kicker;
    if (!onDeck) {
      kicker = ready ? 'READY TO RETURN' : (lidClosing ? 'CLOSING THE CASE' : 'DISC IN THE CASE');
    } else {
      kicker = loading ? 'LOADING RECORD' : st === 'paused' ? 'PAUSED' : st === 'playing' ? 'NOW SPINNING' : 'ON THE DECK';
    }
    /* v9: while the panel is hidden or fading out, leave its text alone — the
       next showPanel() is followed by syncPlayerUI() in the same tick, so the
       copy is written before the panel can be seen again.  This keeps
       "Put away all" / disc-back from swapping the kicker on a fading panel. */
    if (dom.infoPanel.classList.contains('is-visible')) {
      dom.panelKicker.textContent = kicker;
      dom.nowTitle.textContent = info && onDeck ? info.track.name : '—';
      dom.nowIndex.textContent = info && onDeck ? 'TRACK ' + pad2(player.trackIndex + 1) + ' / ' + pad2(info.album.tracks.length) : (info ? 'IN THE CASE' : '');
      /* v1.1.2: multi-disc lists include heading rows, so match rows by their
         album index instead of relying on child position. */
      var actLi = null;
      Array.prototype.forEach.call(dom.panelTracks.querySelectorAll('.track-item[data-item-index]'), function (li) {
        const idx = Number(li.getAttribute('data-item-index'));
        const on = onDeck && idx === player.trackIndex;
        li.classList.toggle('is-active', on);
        li.classList.toggle('is-paused', on && st !== 'playing' && st !== 'loading');
        if (on) actLi = li;
      });
      if (onDeck && actLi && actLi.scrollIntoView) { try { actLi.scrollIntoView({ block: 'nearest' }); } catch (err) { /* ignore */ } }
    }
    if (onDeck) {
      updateProgressUI(elapsedNow(), plainDuration());
    } else {
      updateProgressUI(0, 0);
    }

    updateTitleForStage();
    syncAutoDiscButton();
    if (player.isPlaying && onDeck && !tickRaf) startTicker();
    renderDock();
    syncRecLibraryButton();
    syncSnowParticles();
  }

  /* ---------- v1.1.3 snow easter egg ---------------------------------------- */
  function snowTrackWanted(info) {
    if (!info || !info.track) return false;
    return SNOW_TRACK_RE.test(String(info.track.name == null ? '' : info.track.name));
  }
  function snowShouldSpawn() {
    if (reduceMotion.matches) return false;
    if (scene !== 'playing' || !player.deckActive || !player.discOnDeck) return false;
    if (player.state !== 'playing') return false;
    return snowTrackWanted(currentTrackInfo());
  }
  function stopSnowParticles(clear) {
    snowState.spawning = false;
    snowState.acc = 0;
    if (!clear) return;
    snowState.particles = [];
    if (snowState.raf) {
      window.cancelAnimationFrame(snowState.raf);
      snowState.raf = 0;
    }
    snowState.last = 0;
    if (dom.snowParticles) {
      try {
        const ctx = dom.snowParticles.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, dom.snowParticles.width, dom.snowParticles.height);
      } catch (err) { /* ignore */ }
      dom.snowParticles.hidden = true;
    }
  }
  function syncSnowParticles() {
    const should = snowShouldSpawn();
    snowState.spawning = should;
    if (should) {
      if (!dom.snowParticles) return;
      if (!snowState.raf) {
        snowState.last = 0;
        dom.snowParticles.hidden = false;
        snowState.raf = window.requestAnimationFrame(snowTick);
      }
      return;
    }
    snowState.acc = 0;
    /* Not spawning any more. If we left the playing stage entirely the effect
       no longer belongs on screen: clear it at once. When the song merely
       ended / paused / changed, existing flakes keep falling and are removed
       only after crossing the bottom edge. */
    if (scene !== 'playing' || !player.deckActive || !player.discOnDeck) stopSnowParticles(true);
  }
  function snowTick(t) {
    snowState.raf = 0;
    const canvas = dom.snowParticles;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(1, window.innerWidth);
    const H = Math.max(1, window.innerHeight);
    const pw = Math.max(1, Math.floor(W * dpr));
    const ph = Math.max(1, Math.floor(H * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
      snowState.w = W;
      snowState.h = H;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const dt = Math.min(0.05, Math.max(0.001, ((t - snowState.last) / 1000) || 0.016));
    snowState.last = t;
    ctx.clearRect(0, 0, W, H);
    const list = snowState.particles;
    if (snowState.spawning) {
      snowState.acc += dt * SNOW_RATE;
      if (list.length >= SNOW_MAX) snowState.acc = 0;
      while (snowState.acc >= 1 && list.length < SNOW_MAX) {
        snowState.acc -= 1;
        const r = 1.15 + Math.random() * 2.35;
        list.push({
          x: Math.random() * (W + 80) - 40,
          y: -r - Math.random() * 36,
          vx: (Math.random() - 0.5) * 18,
          vy: 48 + Math.random() * 42,
          r: r,
          alpha: 0.32 + Math.random() * 0.56
        });
      }
    } else {
      snowState.acc = 0;
    }
    let alive = 0;
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      /* once fully below the bottom edge the flake is dropped for good */
      if (p.y - p.r > H) continue;
      list[alive++] = p;
      ctx.globalAlpha = p.alpha;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    list.length = alive;
    if (snowState.spawning || alive > 0) {
      snowState.raf = window.requestAnimationFrame(snowTick);
    } else {
      ctx.clearRect(0, 0, W, H);
      canvas.hidden = true;
      snowState.last = 0;
    }
  }
  window.EchosSnowDebug = function () {
    return { spawning: snowState.spawning, count: snowState.particles.length, raf: !!snowState.raf };
  };

  /* ==========================================================================
     BOTTOM DOCK — contextual, quiet, only where it helps
     ========================================================================== */
  let dockClearTimer = 0;
  function renderDock() {
    if (!dom.dock) return;
    let spec = null;
    if (scene === 'inspect' && !player.deckActive && !searchOpen && recState.emptyOpen) {
      spec = {
        kicker: "AUTHOR'S PICKS",
        label: '这里空空如也...',
        actions: [
          { id: 'back', label: 'Home', icon: 'home', style: 'dock-btn--quiet' }
        ]
      };
      if (busy || inspect.locked || packing.active || lidClosing) spec.disabled = true;
    } else if (scene === 'inspect' && !player.deckActive && inspect.albumId && !searchOpen) {
      const album = getAlbum(inspect.albumId);
      if (album) {
        const isRec = inspect.origin === 'recommend';
        const multi = caseIsMulti(album);
        const curDisc = multi ? casePlayDisc(album) : 1;
        const playLabel = multi ? ('Play Disc ' + curDisc) : 'Play';
        const discKicker = multi ? (' · DISC ' + curDisc) : '';
        const homeAction = { id: 'back', label: isRec ? 'Home' : 'Back', icon: 'home', style: 'dock-btn--quiet' };
        const tailAction = isRec
          ? { id: 'add', label: 'Add to library', icon: 'plus', style: 'dock-btn--quiet' }
          : { id: 'remove', label: 'Remove', icon: 'trash', style: 'dock-btn--quiet' };
        if (!inspect.open) {
          spec = {
            kicker: (isRec ? "AUTHOR'S PICK · " : 'INSPECTING · ') + album.catalog,
            label: isRec ? 'Drag to turn · open the case to read why it was picked' : 'Drag to turn · open the case to read the liner notes',
            actions: [
              { id: 'open-lid', label: 'Open case', icon: 'lidOpen', style: 'dock-btn--primary' },
              homeAction,
              tailAction
            ]
          };
        } else {
          spec = {
            kicker: (isRec ? "AUTHOR'S PICK · " : 'INSPECTING · ') + album.catalog + discKicker,
            label: isRec ? 'Drag the disc to the player — or press Play' : 'Drag the disc to the player — or press Play',
            actions: [
              { id: 'play', label: playLabel, icon: 'play', style: 'dock-btn--primary' },
              homeAction,
              tailAction
            ]
          };
        }
        if (busy || inspect.locked || packing.active || lidClosing) spec.disabled = true;
      }
    }
    const key = spec ? JSON.stringify({
      scene: scene, albumId: inspect.albumId, open: inspect.open,
      deck: player.deckActive, busy: packing.busy || busy || inspect.locked, label: spec.label,
      empty: recState.emptyOpen, rec: recState.currentId, origin: inspect.origin,
      disc: scene === 'inspect' && inspect.albumId != null && caseIsMulti(inspect.albumId) ? casePlayDisc(inspect.albumId) : 0
    }) : 'none';
    if (key === dockSpecKey) return;
    dockSpecKey = key;
    if (!spec) {
      /* v7: keep the complete pill while it fades out — wiping the actions the
         moment the dock hides collapses .dock-inner to a blank dot mid-fade.
         Clear the content only after the fade, and not while it's peeking. */
      if (!dockClearTimer) {
        dockClearTimer = window.setTimeout(function () {
          dockClearTimer = 0;
          if (dockSpecKey !== 'none') return;
          if (dom.app.classList.contains('is-dock-visible') || dom.app.classList.contains('is-peek-dock')) return;
          dom.dockActions.innerHTML = '';
          dom.dockKicker.textContent = '';
          dom.dockStepLabel.textContent = '';
        }, 520);
      }
      return;
    }
    if (dockClearTimer) {
      window.clearTimeout(dockClearTimer);
      dockClearTimer = 0;
    }
    dom.dockKicker.textContent = spec.kicker;
    dom.dockStepLabel.textContent = spec.label;
    dom.dockActions.innerHTML = spec.actions.map(function (a, i) {
      const divider = (i === 1 && spec.actions.length > 1) ? '<span class="dock-divider" aria-hidden="true"></span>' : '';
      return divider + '<button class="dock-btn ' + a.style + '" type="button" data-dock-action="' + a.id + '"' + (spec.disabled ? ' disabled' : '') + '>' + (ICON[a.icon] || '') + '<span>' + esc(a.label) + '</span></button>';
    }).join('');
  }
  function refreshDock() { renderDock(); }

  /* ==========================================================================
     THE PLAYER — audio engine (NetEase streaming source only)
     ========================================================================== */
  function startTicker() {
    if (tickRaf) return;
    tickRaf = window.requestAnimationFrame(tickLoop);
  }
  function stopTicker() {
    if (tickRaf) window.cancelAnimationFrame(tickRaf);
    tickRaf = 0;
  }
  function tickLoop() {
    tickRaf = 0;
    if (!player.isPlaying || !player.discOnDeck) return;
    const dur = plainDuration();
    const elapsed = elapsedRaw();
    if (player.state === 'playing' && !packing.active && elapsed >= dur - 0.04) {
      updateProgressUI(dur, dur);
      nextTrackAuto();
      return;
    }
    updateProgressUI(clamp(elapsed, 0, dur), dur);
    /* v1.1.2: entering the final five seconds warms the next track's cache entry. */
    maybePrefetchNextTrack();
    tickRaf = window.requestAnimationFrame(tickLoop);
  }

  function stopAudioHard() {
    /* v1.1.2: stopping or switching abandons any in-flight next-track preload. */
    resetNextTrackPrefetch();
    try {
      AUDIO.pause();
      AUDIO.loop = false;
    } catch (err) { /* ignore */ }
  }

  /* ---- a five-record playback cache ---------------------------------------
     Every cached track owns an <audio> node and its already-loaded media.
     Switching tracks pauses the old node but leaves its data intact (cached
     nodes are released only when the LRU grows past five). Coming back simply
     swaps AUDIO to that node, seeks to 0 and plays — no resolver round-trip
     and no reload. */
  function audioCacheKey(albumId, trackIndex) {
    return String(albumId) + '|' + String(trackIndex);
  }
  function bindPooledAudio(el) {
    if (!el || el.dataset.echosBound) return;
    el.dataset.echosBound = '1';
    el.addEventListener('ended', onAudioEnded);
    el.addEventListener('error', onAudioRuntimeError);
  }
  function createPooledAudio() {
    const el = document.createElement('audio');
    el.preload = 'auto';
    el.className = 'echos-audio';
    el.setAttribute('aria-hidden', 'true');
    document.body.appendChild(el);
    bindPooledAudio(el);
    return el;
  }
  function touchAudioEntry(entry) {
    entry.used = ++audioCacheSeq;
  }
  function clearAudioEntry(key) {
    const entry = audioCache.get(key);
    if (!entry) return;
    audioCache.delete(key);
    try {
      entry.el.pause();
      entry.el.removeAttribute('src');
      entry.el.load();
      if (entry.el.parentNode) entry.el.parentNode.removeChild(entry.el);
    } catch (err) { /* ignore */ }
    if (AUDIO === entry.el) AUDIO = dom.audio;
  }
  function evictAudioCache(keepKey) {
    while (audioCache.size > AUDIO_CACHE_LIMIT) {
      let victimKey = null;
      let victimUsed = Infinity;
      audioCache.forEach(function (entry, key) {
        if (key === keepKey) return;
        if (entry.used < victimUsed) { victimUsed = entry.used; victimKey = key; }
      });
      if (victimKey == null) break;
      clearAudioEntry(victimKey);
    }
  }
  function acquireAudioEntry(key) {
    const existing = audioCache.get(key);
    if (existing) { touchAudioEntry(existing); return existing; }
    const entry = {
      el: createPooledAudio(), url: '', source: '', quality: '', trial: false,
      used: ++audioCacheSeq
    };
    audioCache.set(key, entry);
    evictAudioCache(key);
    return entry;
  }

  /* ---- v1.1.2: warm the next track during the final five seconds ----------
     When the current track enters its last five seconds, the next track in
     album order gets its own cache entry loaded in the background. Resolution
     and media loading run on that entry's own <audio> node (never on the
     global AUDIO and never touching player.gen); when the current track ends,
     prepareCurrentTrack finds entry.url already set and tryCachedAudio starts
     it immediately. One attempt per track: a failed preload stays quiet and
     the normal resolver path handles the switch. */
  const NEXT_TRACK_PREFETCH_LEAD = 5;
  const nextPrefetch = { gen: -1, key: '', state: 'idle' }; /* idle | loading | ready | failed */
  let nextPrefetchSeq = 0;

  function resetNextTrackPrefetch() {
    nextPrefetch.gen = -1;
    nextPrefetch.key = '';
    nextPrefetch.state = 'idle';
    nextPrefetchSeq++;
  }

  function preloadEntryMedia(entry, url) {
    return new Promise(function (resolve) {
      const el = entry && entry.el;
      if (!el) { resolve({ ok: false, error: new Error('No audio entry') }); return; }
      let settled = false;
      let timer = 0;
      const finish = function (result) {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        el.removeEventListener('error', onErr);
        el.removeEventListener('canplay', onReady);
        el.removeEventListener('canplaythrough', onReady);
        if (!result.ok) {
          try { el.removeAttribute('src'); el.load(); } catch (err) { /* ignore */ }
        }
        resolve(result);
      };
      const onErr = function () { finish({ ok: false, error: el.error || new Error('The preloaded audio failed') }); };
      const onReady = function () { finish({ ok: true }); };
      el.addEventListener('error', onErr);
      el.addEventListener('canplay', onReady);
      el.addEventListener('canplaythrough', onReady);
      try {
        el.pause();
        el.loop = false;
        el.preload = 'auto';
        el.src = url;
        el.load();
        if (el.readyState >= 3) finish({ ok: true });
      } catch (err) { finish({ ok: false, error: err }); }
      timer = window.setTimeout(function () { finish({ ok: false, error: new Error('The preload timed out') }); }, 15000);
    });
  }

  async function prefetchNextTrack(gen, key, track) {
    const token = nextPrefetchSeq;
    const isCurrent = function () {
      return token === nextPrefetchSeq && gen === player.gen && nextPrefetch.key === key;
    };
    /* Keep the playing entry newest so acquiring the next one cannot evict it. */
    const currentEntry = audioCache.get(audioCacheKey(player.albumId, player.trackIndex));
    if (currentEntry) touchAudioEntry(currentEntry);
    const entry = acquireAudioEntry(key);
    if (entry.url) {
      if (isCurrent()) nextPrefetch.state = 'ready';
      return;
    }
    let skip = [];
    for (let attempt = 0; attempt < 4; attempt++) {
      let resolved = null;
      try {
        resolved = await resolveAudioUrl(track.id, skip);
      } catch (err) { break; }
      if (!isCurrent()) return;
      if (!resolved || !resolved.url) break;
      /* Playback may have taken the entry over while the resolver was in flight. */
      if (entry.url) { if (isCurrent()) nextPrefetch.state = 'ready'; return; }
      const loaded = await preloadEntryMedia(entry, resolved.url);
      if (!isCurrent()) return;
      if (loaded.ok) {
        entry.url = resolved.url;
        entry.source = resolved.source || '';
        entry.quality = resolved.quality || '';
        entry.trial = !!resolved.trial;
        touchAudioEntry(entry);
        nextPrefetch.state = 'ready';
        return;
      }
      if (resolved.source) skip = skip.concat(resolved.source);
    }
    if (isCurrent()) nextPrefetch.state = 'failed';
  }

  /* Called from tickLoop (every frame while playing) and right after a seek. */
  function maybePrefetchNextTrack() {
    if (!player.isPlaying || player.state !== 'playing') return;
    if (!player.deckActive || !player.discOnDeck || packing.active) return;
    const info = currentTrackInfo();
    if (!info) return;
    const remaining = plainDuration() - elapsedRaw();
    if (!(remaining > 0 && remaining <= NEXT_TRACK_PREFETCH_LEAD)) return;
    const album = info.album;
    /* prefetch what will play next: the following track on this disc; only
       auto-change wraps past the end of the disc (onto the next disc, or back
       to the start when there is none). Manual playback must not prefetch a
       wrapped track — the last track has no next one. */
    const auto = state.autoChangeDisc === true;
    const nextIndex = auto ? nextAutoDiscIndex(album, player.trackIndex) : player.trackIndex + 1;
    if (auto && nextIndex === player.trackIndex) return;
    if (nextIndex < 0 || nextIndex >= album.tracks.length) return;
    const nextTrack = album.tracks[nextIndex];
    if (!nextTrack || !nextTrack.id) return;
    const key = audioCacheKey(album.id, nextIndex);
    if (nextPrefetch.gen === player.gen && nextPrefetch.key === key) return;
    const cached = audioCache.get(key);
    if (cached && cached.url) {
      /* already buffered (e.g. the listener bounced back): nothing to fetch */
      nextPrefetch.gen = player.gen;
      nextPrefetch.key = key;
      nextPrefetch.state = 'ready';
      return;
    }
    nextPrefetch.gen = player.gen;
    nextPrefetch.key = key;
    nextPrefetch.state = 'loading';
    nextPrefetchSeq++;
    prefetchNextTrack(player.gen, key, nextTrack).catch(function () {
      if (nextPrefetch.gen === player.gen && nextPrefetch.key === key && nextPrefetch.state === 'loading') {
        nextPrefetch.state = 'failed';
      }
    });
  }

  function tryAudioUrl(gen, url, loop, defer) {
    return new Promise(function (resolve) {
      if (gen !== player.gen) { resolve({ ok: false, stale: true }); return; }
      let settled = false;
      let timer = 0;
      const finish = function (result) {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        AUDIO.removeEventListener('error', onErr);
        AUDIO.removeEventListener('playing', onPlaying);
        AUDIO.removeEventListener('canplay', onReady);
        AUDIO.removeEventListener('loadedmetadata', onReady);
        resolve(result);
      };
      const onErr = function () { finish({ ok: false, error: AUDIO.error || new Error('The audio source failed') }); };
      const onPlaying = function () { finish({ ok: true }); };
      const onReady = function () { if (defer) finish({ ok: true }); };
      AUDIO.addEventListener('error', onErr);
      if (defer) {
        AUDIO.addEventListener('canplay', onReady);
        AUDIO.addEventListener('loadedmetadata', onReady);
      } else {
        AUDIO.addEventListener('playing', onPlaying);
      }
      try {
        AUDIO.pause();
        AUDIO.loop = !!loop;
        AUDIO.preload = 'auto';
        AUDIO.src = url;
        AUDIO.volume = clamp(state.volume, 0, 1);
        AUDIO.muted = !!state.muted;
        AUDIO.load();
        if (defer) {
          /* loaded but silent: enterPlaying starts playback only after the disc has landed */
          if (AUDIO.readyState >= 1) finish({ ok: true });
        } else {
          const p = AUDIO.play();
          if (p && typeof p.then === 'function') {
            p.then(function () { finish({ ok: true }); }).catch(function (err) {
              if (err && err.name === 'NotAllowedError') finish({ ok: false, notAllowed: true, error: err });
              else finish({ ok: false, error: err });
            });
          }
        }
      } catch (err) { finish({ ok: false, error: err }); }
      timer = window.setTimeout(function () { finish({ ok: false, error: new Error('The audio source timed out') }); }, 9000);
    });
  }

  /* Play a track that prepareCurrentTrack(... , true) loaded silently. */
  function startDeferredPlayback(gen) {
    return new Promise(function (resolve) {
      if (gen !== player.gen) { resolve({ ok: false, stale: true }); return; }
      let settled = false;
      const finish = function (result) {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      let p = null;
      try { p = AUDIO.play(); } catch (err) { finish({ ok: false, error: err }); return; }
      const begin = function () {
        if (gen !== player.gen) { finish({ ok: false, stale: true }); return; }
        player.clockBase = 0;
        player.clockStart = performance.now();
        player.isPlaying = true;
        startTicker();
        finish({ ok: true });
      };
      if (p && typeof p.then === 'function') {
        p.then(begin).catch(function (err) {
          finish({ ok: false, error: err, notAllowed: !!(err && err.name === 'NotAllowedError') });
        });
      } else {
        begin();
      }
      window.setTimeout(function () { finish({ ok: false, error: new Error('Playback did not start') }); }, 9000);
    });
  }

  /* Play a cached track: AUDIO already has the media; just rewind and play
     (or load silently for a deferred start after the disc lands). */
  function tryCachedAudio(gen, entry, defer) {
    return new Promise(function (resolve) {
      if (gen !== player.gen) { resolve({ ok: false, stale: true }); return; }
      const el = entry.el;
      if (AUDIO !== el) {
        try { AUDIO.pause(); } catch (err) { /* ignore */ }
        AUDIO = el;
      }
      let settled = false;
      let timer = 0;
      const finish = function (result) {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        el.removeEventListener('error', onErr);
        el.removeEventListener('playing', onPlaying);
        el.removeEventListener('canplay', onReady);
        el.removeEventListener('loadedmetadata', onReady);
        resolve(result);
      };
      const onErr = function () { finish({ ok: false, error: el.error || new Error('The cached audio failed') }); };
      const onPlaying = function () { finish({ ok: true }); };
      const onReady = function () { if (defer) finish({ ok: true }); };
      el.addEventListener('error', onErr);
      if (defer) {
        el.addEventListener('canplay', onReady);
        el.addEventListener('loadedmetadata', onReady);
      } else {
        el.addEventListener('playing', onPlaying);
      }
      try {
        el.pause();
        el.loop = false;
        el.volume = clamp(state.volume, 0, 1);
        el.muted = !!state.muted;
        try { el.currentTime = 0; } catch (err) { /* ignore */ }
        if (defer) {
          if (el.readyState >= 1) finish({ ok: true });
        } else {
          const p = el.play();
          if (p && typeof p.then === 'function') {
            p.then(function () { finish({ ok: true }); }).catch(function (err) {
              if (err && err.name === 'NotAllowedError') finish({ ok: false, notAllowed: true, error: err });
              else finish({ ok: false, error: err });
            });
          }
        }
      } catch (err) { finish({ ok: false, error: err }); }
      timer = window.setTimeout(function () { finish({ ok: false, error: new Error('The cached audio timed out') }); }, 9000);
    });
  }

  async function prepareCurrentTrack(gen, albumId, trackIndex, skip, defer) {
    const album = getAlbum(albumId);
    if (!album || !album.tracks[trackIndex]) return { ok: false, error: new Error('Track unavailable') };
    const track = album.tracks[trackIndex];
    let skipped = Array.isArray(skip) ? skip.slice() : [];
    let lastError = null;

    const acceptRealSource = function (resolved) {
      player.engine = 'real';
      player.source = resolved.source || '';
      player.ready = true;
      player.skipSources = skipped;
      player.quality = resolved.quality || '';
      // A resolver may quietly hand back a 30-second preview (e.g. when only meting-injahow is
      // reachable) even though its metadata says trial:false. Trust the actual media duration
      // so the progress bar and auto-advance stay honest, and tell the listener why.
      const expectedDur = track.durationMs ? track.durationMs / 1000 : 0;
      const actualDur = isFinite(AUDIO.duration) && AUDIO.duration > 0 ? AUDIO.duration : 0;
      const looksPreview = !resolved.trial && expectedDur > 75 && actualDur > 0 && actualDur < expectedDur * 0.6;
      if (resolved.trial) {
        showToast('当前音源只提供 30 秒试听 — 完整版本可能需要网易云会员。', { icon: 'info', duration: 5200 });
      } else if (looksPreview) {
        showToast('当前公开音源只提供了试听片段，完整版本可登录网易云音乐或稍后重试。', { icon: 'info', duration: 5200 });
      }
      player.duration = (resolved.trial || looksPreview) ? (actualDur || 30) : (expectedDur || actualDur || 180);
      player.preview = resolved.trial || looksPreview;
      if (!defer) {
        player.clockBase = 0;
        player.clockStart = performance.now();
        player.isPlaying = true;
        startTicker();
      }
      return { ok: true, engine: 'real' };
    };

    if (track.id) {
      const key = audioCacheKey(albumId, trackIndex);

      /* Cache hit: no resolver call, no src change, no network reload. */
      if (skipped.length === 0) {
        const cached = audioCache.get(key);
        if (cached && cached.url) {
          touchAudioEntry(cached);
          const cachedOutcome = await tryCachedAudio(gen, cached, defer);
          if (gen !== player.gen) return { ok: false, stale: true };
          if (cachedOutcome.ok) {
            return acceptRealSource({ source: cached.source, quality: cached.quality, trial: cached.trial });
          }
          if (cachedOutcome.notAllowed) return { ok: false, notAllowed: true, error: cachedOutcome.error };
          lastError = cachedOutcome.error || lastError;
          if (cached.source) skipped = skipped.concat(cached.source);
          clearAudioEntry(key);
        }
      }

      const entry = acquireAudioEntry(key);
      /* Four attempts let all three public sources fail over to the logged-in
         official URL as the last resort (the previous code only allowed two). */
      for (let attempt = 0; attempt < 4; attempt++) {
        let resolved = null;
        try {
          resolved = await resolveAudioUrl(track.id, skipped);
        } catch (err) {
          lastError = err;
          break;
        }
        if (gen !== player.gen) return { ok: false, stale: true };
        if (!resolved || !resolved.url) { lastError = new Error('No playable source'); break; }
        if (AUDIO !== entry.el) {
          try { AUDIO.pause(); } catch (err) { /* ignore */ }
          AUDIO = entry.el;
        }
        const outcome = await tryAudioUrl(gen, resolved.url, false, defer);
        if (gen !== player.gen) return { ok: false, stale: true };
        if (outcome.ok) {
          entry.url = resolved.url;
          entry.source = resolved.source || '';
          entry.quality = resolved.quality || '';
          entry.trial = !!resolved.trial;
          touchAudioEntry(entry);
          evictAudioCache(key);
          return acceptRealSource(resolved);
        }
        if (outcome.notAllowed) return { ok: false, notAllowed: true, error: outcome.error };
        lastError = outcome.error || lastError;
        if (resolved.source) skipped = skipped.concat(resolved.source);
      }
      if (gen === player.gen) clearAudioEntry(key);
    }

    player.engine = 'none';
    player.source = '';
    player.preview = false;
    player.ready = false;
    player.isPlaying = false;
    player.clockBase = 0;
    player.error = shortError(lastError);
    stopTicker();
    return { ok: false, error: lastError };
  }

  function togglePlayPause() {
    if (!player.deckActive || !player.albumId || !player.discOnDeck || packing.active || busy) return;
    if (player.state === 'loading') return;
    if (player.state === 'playing') { pausePlayback(); return; }
    if (player.state === 'paused') {
      if (!player.ready || player.engine === 'none' || player.engine === 'pending') {
        restartTrackPlayback({ skip: player.skipSources || [] });
      } else {
        resumePlayback();
      }
    }
  }

  function pausePlayback() {
    if (!player.deckActive || !player.discOnDeck || !player.isPlaying || packing.active || player.state === 'loading') return;
    player.clockBase = elapsedNow();
    player.isPlaying = false;
    stopTicker();
    try { AUDIO.pause(); } catch (err) { /* ignore */ }
    player.state = 'paused';
    syncPlayerUI();
    announce('已暂停');
  }

  function resumePlayback() {
    if (!player.deckActive || !player.discOnDeck || player.state !== 'paused' || packing.active) return;
    if (!player.ready || player.engine === 'none' || player.engine === 'pending') {
      restartTrackPlayback({ skip: player.skipSources || [] });
      return;
    }
    const genAt = player.gen;
    player.clockStart = performance.now();
    player.isPlaying = true;
    player.state = 'playing';
    let p = null;
    try { p = AUDIO.play(); } catch (err) { p = null; }
    if (p && typeof p.catch === 'function') {
      p.catch(function (err) {
        if (genAt !== player.gen) return;
        if (err && err.name === 'NotAllowedError') {
          player.isPlaying = false;
          player.state = 'paused';
          syncPlayerUI();
          showToast('浏览器拦截了播放，请再按一次播放键。', { icon: 'info' });
        } else {
          if (player.engine === 'real' && player.source) player.skipSources = (player.skipSources || []).concat(player.source);
          restartTrackPlayback({ skip: player.skipSources || [] });
        }
      });
    }
    startTicker();
    syncPlayerUI();
    announce('正在播放');
  }

  async function restartTrackPlayback(opts) {
    opts = opts || {};
    if (!player.deckActive || !player.albumId || !player.discOnDeck || packing.active) return;
    const gen = ++player.gen;
    stopTicker();
    player.isPlaying = false;
    player.ready = false;
    player.engine = 'pending';
    player.state = 'loading';
    player.clockBase = 0;
    player.clockStart = 0;
    stopAudioHard();
    syncPlayerUI();
    const res = await prepareCurrentTrack(gen, player.albumId, player.trackIndex, Array.isArray(opts.skip) ? opts.skip : []);
    if (gen !== player.gen) return;
    if (res.ok) {
      player.state = 'playing';
      syncPlayerUI();
      const info = currentTrackInfo();
      if (info) announce('Now playing ' + info.track.name + ' — ' + info.album.artist);
    } else if (res.notAllowed) {
      player.state = 'paused';
      syncPlayerUI();
      showToast('浏览器拦截了播放，请再按一次播放键。', { icon: 'info' });
    } else {
      player.state = 'paused';
      syncPlayerUI();
      showToast('无法载入可播放的音源' + ((window.Echos && window.Echos.networkMode === 'remote' ? ' — 在线模式暂时无法解析音频：网络或公共代理可能不可用，请稍后重试。' : ((location.protocol === 'file:' || (document.querySelector && document.querySelector('meta[name="echos-standalone"]'))) ? ' — 请先运行 start.bat 启动本机服务，再按播放键重试。' : '，按播放键再试一次。'))), { icon: 'info' });
    }
  }

  /* ==========================================================================
     MULTI-DISC PLAYBACK (1.1.2) — one disc on the deck at a time.
     Track rules are closed per disc: next/prev stay on the disc currently on
     the deck; crossing to another disc is the swap flow below.
     ========================================================================== */
  function discPlaybackModel(album) {
    if (!album || !Array.isArray(album.tracks) || !album.tracks.length) return { discs: [1], byDisc: { 1: [] }, multi: false };
    if (typeof tracksByDisc === 'function') {
      try { return tracksByDisc(album); } catch (err) { /* fall through to the local copy */ }
    }
    const tracks = album.tracks;
    const discOf = function (t) {
      const raw = t && (t.disc != null ? t.disc : t.cd);
      const n = parseInt(String(raw == null ? '' : raw).split('/')[0], 10);
      return isFinite(n) && n > 0 ? Math.min(99, Math.trunc(n)) : 1;
    };
    let max = 1;
    tracks.forEach(function (t) { const d = discOf(t); if (d > max) max = d; });
    const discs = []; const byDisc = {};
    for (let n = 1; n <= max; n++) { discs.push(n); byDisc[n] = []; }
    tracks.map(function (t, i) { return { i: i, disc: discOf(t), no: Number(t && t.no) || 0 }; })
      .sort(function (a, b) { return (a.disc - b.disc) || (a.no - b.no) || (a.i - b.i); })
      .forEach(function (x) { if (byDisc[x.disc]) byDisc[x.disc].push(x.i); });
    return { discs: discs, byDisc: byDisc, multi: discs.length > 1 };
  }
  function isMultiDiscAlbum(album) {
    return !!discPlaybackModel(album).multi;
  }
  function discOfTrackIndex(album, index) {
    const tracks = album && Array.isArray(album.tracks) ? album.tracks : [];
    const t = tracks[index];
    if (!t) return 1;
    if (typeof discOfTrack === 'function') {
      try { return discOfTrack(t); } catch (err) { /* ignore */ }
    }
    const raw = t.disc != null ? t.disc : t.cd;
    const n = parseInt(String(raw == null ? '' : raw).split('/')[0], 10);
    return isFinite(n) && n > 0 ? Math.min(99, Math.trunc(n)) : 1;
  }
  function discIndexesOf(album, disc) {
    const model = discPlaybackModel(album);
    return model.byDisc[disc] || [];
  }
  function firstIndexOnDisc(album, disc) {
    const list = discIndexesOf(album, disc);
    return list.length ? list[0] : -1;
  }
  function nextDiscNumber(album, disc) {
    const discs = discPlaybackModel(album).discs;
    const at = discs.indexOf(disc);
    return discs[(at >= 0 ? at + 1 : 0) % discs.length] || 1;
  }
  /* Next track when the current one ends (or Next is pressed). Same disc;
     at the disc's last track: auto-change on + multi-disc -> next disc's first
     track, otherwise loop back to this disc's first track (never the album's). */
  function nextPlaybackIndex(album, index, auto) {
    if (!album || !Array.isArray(album.tracks) || !album.tracks.length) return 0;
    const disc = discOfTrackIndex(album, index);
    const list = discIndexesOf(album, disc);
    const at = list.indexOf(index);
    if (at >= 0 && at + 1 < list.length) return list[at + 1];
    const model = discPlaybackModel(album);
    if (auto && model.multi) {
      const first = firstIndexOnDisc(album, nextDiscNumber(album, disc));
      if (first >= 0) return first;
    }
    return list.length ? list[0] : 0;
  }
  /* Prev stays on the disc: first track -> last track of the same disc. */
  function prevPlaybackIndex(album, index) {
    if (!album || !Array.isArray(album.tracks) || !album.tracks.length) return 0;
    const list = discIndexesOf(album, discOfTrackIndex(album, index));
    const at = list.indexOf(index);
    return at > 0 ? list[at - 1] : (list.length ? list[list.length - 1] : 0);
  }
  function nextAutoDiscIndex(album, index) {
    return nextPlaybackIndex(album, index, state.autoChangeDisc === true);
  }

  /* ---- shelf case API (optional: shelf may land it later) ------------------
     Calls the contract helpers by name; until they exist the flow degrades to
     the single-disc tray helpers so playback never breaks. */
  function caseApiFn(name) {
    const fn = window[name];
    return typeof fn === 'function' ? fn : null;
  }
  function caseEnsureOnTop(album, disc) {
    const fn = caseApiFn('caseEnsureDiscOnTop');
    if (!fn) return Promise.resolve(caseDiscInfoSafe(disc));
    try {
      const r = fn(album, disc);
      if (r && typeof r.then === 'function') {
        return r.then(function (info) { return info || caseDiscInfoSafe(disc); }, function () { return caseDiscInfoSafe(disc); });
      }
      return Promise.resolve(r || caseDiscInfoSafe(disc));
    } catch (err) { return Promise.resolve(caseDiscInfoSafe(disc)); }
  }
  function caseDiscInfoSafe(disc) {
    const fn = caseApiFn('caseDiscInfo');
    if (fn) {
      try { const info = fn(disc); if (info) return info; } catch (err) { /* ignore */ }
    }
    return trayDiscInfo();
  }
  function caseRevealDisc(disc) {
    const fn = caseApiFn('caseShowDisc');
    if (fn) {
      try { fn(disc); return; } catch (err) { /* ignore */ }
    }
    revealTrayDiscInstant();
  }
  function caseHideDiscForFlight(disc) {
    const fn = caseApiFn('caseHideDisc');
    if (fn) {
      try { fn(disc); return; } catch (err) { /* ignore */ }
    }
    const els = getInspectEls();
    if (els && els.trayWrap) els.trayWrap.classList.add('is-away');
  }
  function currentDeckDiscNumber(album) {
    const trackDisc = discOfTrackIndex(album, player.trackIndex);
    const n = Number(player.disc);
    /* the platter must really carry a disc of this album: a leftover number
       from a previous album (or a disc this album does not have) falls back to
       the playing track's own disc instead of sending Next into a swap. */
    const discs = discPlaybackModel(album).discs;
    if (Number.isFinite(n) && n > 0 && discs.indexOf(Math.trunc(n)) >= 0) return Math.trunc(n);
    return trackDisc;
  }

  /* ---- auto-change-disc button (#autoDiscBtn) ----------------------------- */
  const AUTO_DISC_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.6 9.4A7.6 7.6 0 0 1 18.7 6.1"/><path d="M18.9 3.8v3.5h-3.5"/><path d="M19.4 14.6A7.6 7.6 0 0 1 5.3 17.9"/><path d="M5.1 20.2v-3.5h3.5"/><circle cx="12" cy="12" r="2.9"/><circle cx="12" cy="12" r="0.7"/></svg>';

  function syncAutoDiscButton() {
    const btn = byId('autoDiscBtn');
    if (!btn) return;
    const album = player.deckActive ? getAlbum(player.albumId) : null;
    const multi = !!(album && isMultiDiscAlbum(album));
    const on = state.autoChangeDisc === true;
    btn.hidden = !multi;
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    const ico = byId('autoDiscIco');
    if (ico && ico.dataset.echosIcon !== 'auto-disc') {
      ico.innerHTML = AUTO_DISC_ICON;
      ico.dataset.echosIcon = 'auto-disc';
    }
    btn.disabled = !multi || packing.active || busy || player.state === 'loading';
  }
  function toggleAutoChangeDisc() {
    const album = player.deckActive ? getAlbum(player.albumId) : null;
    if (!album || !isMultiDiscAlbum(album) || packing.active || busy) return;
    state.autoChangeDisc = !(state.autoChangeDisc === true);
    try {
      if (typeof saveState === 'function') saveState();
      else if (window.Echos && typeof window.Echos.saveState === 'function') window.Echos.saveState();
    } catch (err) { /* storage blocked — the session setting still applies */ }
    syncPlayerUI();
    announce(state.autoChangeDisc ? '自动换碟已开启' : '自动换碟已关闭');
  }

  async function switchTrack(index, opts) {
    opts = opts || {};
    if (!player.deckActive || !player.albumId || !player.discOnDeck || packing.active) return;
    const album = getAlbum(player.albumId);
    if (!album || !album.tracks.length) return;
    const len = album.tracks.length;
    const next = ((Math.trunc(Number(index) || 0) % len) + len) % len;
    /* one disc at a time: a track on another disc goes through the swap flow */
    if (discOfTrackIndex(album, next) !== discOfTrackIndex(album, player.trackIndex)) {
      if (isMultiDiscAlbum(album)) swapDiscOnDeck(discOfTrackIndex(album, next), next, { auto: false });
      return;
    }
    const gen = ++player.gen;
    stopTicker();
    player.isPlaying = false;
    player.ready = false;
    player.engine = 'pending';
    player.state = 'loading';
    player.trackIndex = next;
    player.clockBase = 0;
    player.clockStart = 0;
    player.duration = (album.tracks[next].durationMs || 0) / 1000 || 180;
    player.source = '';
    player.skipSources = [];
    stopAudioHard();
    syncPlayerUI();
    const res = await prepareCurrentTrack(gen, album.id, next);
    if (gen !== player.gen) return;
    if (res.ok) {
      player.state = 'playing';
      syncPlayerUI();
      announce('Now playing ' + album.tracks[next].name + ' — ' + album.artist);
    } else if (res.notAllowed) {
      player.state = 'paused';
      syncPlayerUI();
      showToast('浏览器拦截了播放，请再按一次播放键。', { icon: 'info' });
    } else {
      player.state = 'paused';
      syncPlayerUI();
      showToast('无法载入可播放的音源' + ((window.Echos && window.Echos.networkMode === 'remote' ? ' — 在线模式暂时无法解析音频：网络或公共代理可能不可用，请稍后重试。' : ((location.protocol === 'file:' || (document.querySelector && document.querySelector('meta[name="echos-standalone"]'))) ? ' — 请先运行 start.bat 启动本机服务，再按播放键重试。' : '，按播放键再试一次。'))), { icon: 'info' });
    }
  }

  function nextTrackAuto() {
    if (!player.deckActive || !player.albumId || !player.discOnDeck || player.state !== 'playing' || packing.active || busy) return;
    const album = getAlbum(player.albumId);
    if (!album || !album.tracks.length) return;
    const target = nextAutoDiscIndex(album, player.trackIndex);
    const targetDisc = discOfTrackIndex(album, target);
    if (targetDisc !== currentDeckDiscNumber(album)) {
      /* disc end with auto-change on: pause, send the disc home, bring the next over */
      swapDiscOnDeck(targetDisc, target, { auto: true });
      return;
    }
    switchTrack(target, { auto: true });
  }
  function nextTrack() {
    if (!player.deckActive || !player.discOnDeck || player.albumId == null || player.state === 'loading' || packing.active || busy) return;
    const album = getAlbum(player.albumId);
    if (!album || !album.tracks.length) return;
    const target = nextAutoDiscIndex(album, player.trackIndex);
    const targetDisc = discOfTrackIndex(album, target);
    if (targetDisc !== currentDeckDiscNumber(album)) {
      swapDiscOnDeck(targetDisc, target, { auto: false });
      return;
    }
    switchTrack(target);
  }
  function prevTrack() {
    if (!player.deckActive || !player.discOnDeck || player.albumId == null || player.state === 'loading' || packing.active || busy) return;
    if (elapsedNow() > 3) { seekTo(0); return; }
    const album = getAlbum(player.albumId);
    if (!album || !album.tracks.length) return;
    switchTrack(prevPlaybackIndex(album, player.trackIndex));
  }

  function seekTo(seconds) {
    if (!player.deckActive || !player.discOnDeck || !player.albumId || packing.active || player.state === 'loading' || player.state === 'none') return;
    const dur = plainDuration();
    if (!dur) return;
    const target = clamp(Number(seconds) || 0, 0, dur);
    player.clockBase = target;
    player.clockStart = performance.now();
    try {
      if (AUDIO.getAttribute('src') && isFinite(AUDIO.duration) && AUDIO.duration > 0) {
        if (AUDIO.loop) AUDIO.currentTime = target >= AUDIO.duration ? (target % AUDIO.duration) : target;
        else AUDIO.currentTime = Math.min(target, Math.max(0, AUDIO.duration - 0.05));
      }
    } catch (err) { /* seeking can fail on a still-loading source */ }
    const info = currentTrackInfo();
    const title = activeTitlePrefix() + (info ? info.track.name + ' — ' + info.album.artist + ' · Echos' : '');
    if (activeTitlePrefix() && info) document.title = title;
    updateProgressUI(target, dur);
    /* v1.1.2: seeking into the final five seconds also warms the next track. */
    maybePrefetchNextTrack();
  }
  function activeTitlePrefix() {
    if (!player.deckActive || !player.albumId || !player.discOnDeck) return '';
    return player.state === 'playing' ? '▶ ' : player.state === 'paused' ? '❚❚ ' : '';
  }

  /* ==========================================================================
     SWAP THE DISC ON THE DECK (multi-disc)
     One disc lives on the platter at a time. The disc currently playing goes
     home to its tray, the case flips to the tray of the wanted disc, and that
     disc is carried over. Used by: selecting a track on another disc (panel /
     next / prev), the end of a disc with auto-change on, and a case disc
     dropped onto an occupied deck (shelf drag handler calls this function).
     ========================================================================== */
  let swapSeq = 0;

  /* Auto-change order (contract item 8): lift the disc currently on the platter
     into a hovering copy with the same world matrix (in-machine spin included)
     in the same frame the real disc is hidden. The copy waits above the machine
     while the case turns to the next disc, and is replaced by a flight ghost at
     the same spot when it finally goes home. */
  function liftDeckDiscToHover(album, info) {
    if (!album || !info || !info.rect) return null;
    /* batch4 #7: the hover copy must project onto the real platter disc's box */
    const fit = flightMatched(info.transform, info.faceOn, info.rect, info.cx, info.cy);
    const ghost = document.createElement('div');
    ghost.className = 'fly-clone case-disc-ghost deck-disc-ghost';
    ghost.style.width = info.faceOn + 'px';
    ghost.style.height = info.faceOn + 'px';
    ghost.style.left = (fit.cx - info.faceOn / 2) + 'px';
    ghost.style.top = (fit.cy - info.faceOn / 2) + 'px';
    setVars(ghost, paletteVars(album.palette, album.focal));
    const inner = document.createElement('div');
    inner.className = 'disc';
    inner.innerHTML = discInnerMarkup(album);
    inner.style.transform = fit.transform;
    ghost.appendChild(inner);
    /* batch4 #3: the disc waiting above the machine must occlude every disc
       that travels to/from the platter meanwhile (moving ghosts use z-index 2). */
    ghost.style.zIndex = '6';
    dom.flyLayer.appendChild(ghost);
    return { ghost: ghost, inner: inner, info: info, fit: fit };
  }

  /* batch4 #5: the open sleeve can be turned away from the viewer (back cover
     or a rotated case). Shelf owns the rotation; these helpers let a disc
     flight ask for the target sleeve to face the viewer first, with a safe
     no-op when the shelf API is not present (or the case already faces us). */
  function caseFacingAway() {
    try {
      return typeof window.caseInnerFacingAway === 'function' ? !!window.caseInnerFacingAway() : false;
    } catch (err) { return false; }
  }
  /* v1.1.3: decided once at drag start. If dropping the carried disc on the
     case would make the case turn to its page (opening the cover / folding
     an inner leaf) or rotate a back-facing case to the viewer, the slot pose
     visible now is stale. Aiming the ghost parallel to it first would be a
     pointless spin: keep the carried disc's own angle over the case instead. */
  function caseDropNeedsAutoAdjust(album, disc, sourceMode) {
    if (!album) return false;
    if (sourceMode === 'deck' && caseFacingAway()) return true;
    /* a closed case opens its cover on drop, so nothing can be aligned to the
       hidden tray inside the closed box */
    if (!inspect.open) return sourceMode === 'deck';
    const hasDisc = !!disc && caseDiscs(album).indexOf(disc) >= 0;
    if (!hasDisc || !caseIsMulti(album)) return false;
    return caseFlipsForDisc(album, disc) !== clamp(inspect.page, 0, caseMaxPage(album));
  }
  function faceCaseForDisc(album, disc) {
    if (!caseFacingAway()) return Promise.resolve(false);
    const fn = typeof window.caseFaceViewer === 'function' ? window.caseFaceViewer : null;
    if (!fn) return Promise.resolve(false);
    try {
      const r = fn({ album: album, disc: disc });
      if (r && typeof r.then === 'function') return r.then(function () { return true; }, function () { return false; });
      return Promise.resolve(true);
    } catch (err) { return Promise.resolve(false); }
  }

  async function swapDiscOnDeck(newDisc, startIndex, opts) {
    opts = opts || {};
    const album = player.deckActive ? getAlbum(player.albumId) : null;
    if (!album || !isMultiDiscAlbum(album)) return false;
    if (packing.active || busy || inspect.locked || !player.deckActive || !player.discOnDeck) return false;
    newDisc = Math.trunc(Number(newDisc) || 1);
    if (!discIndexesOf(album, newDisc).length) return false;
    const oldDisc = currentDeckDiscNumber(album);
    const oldIndex = player.trackIndex;
    let targetIndex = Math.trunc(Number(startIndex));
    if (!isFinite(targetIndex) || targetIndex < 0 || targetIndex >= album.tracks.length || discOfTrackIndex(album, targetIndex) !== newDisc) {
      targetIndex = firstIndexOnDisc(album, newDisc);
    }
    if (targetIndex < 0) return false;
    const carriedGhost = opts.ghost && opts.ghost.isConnected ? opts.ghost : null;
    const carriedInner = carriedGhost ? (opts.ghostInner || carriedGhost.querySelector('.disc')) : null;
    const carriedSize = carriedGhost ? (opts.ghostSize || carriedGhost.offsetWidth) : 0;
    if (newDisc === oldDisc) {
      /* same disc: no travel needed, just start the track */
      if (carriedGhost) { try { carriedGhost.remove(); } catch (err) { /* ignore */ } }
      switchTrack(targetIndex, { auto: !!opts.auto });
      return true;
    }
    const seq = ++swapSeq;
    let lifted = false;
    let hover = null;
    let oldPose = null;
    /* Auto-change order (old disc waits above the machine, new disc lands, then
       the old disc goes home) vs. the manual order (old disc goes home first).
       A disc dragged out of the case always follows the manual order. */
    const autoOrder = !carriedGhost && (opts.auto === true || state.autoChangeDisc === true);
    busy = true;
    inspect.locked = true;
    try {
      /* freeze the transport while the two discs travel */
      player.gen++;
      stopTicker();
      stopAudioHard();
      player.isPlaying = false;
      player.ready = false;
      player.engine = 'none';
      player.state = 'loading';
      player.error = '';
      dom.deck.classList.remove('is-disc-dragging');
      /* settle the platter at its resting pose before anything is sampled: the
         hover, the flight home and the landing must all share this exact pose */
      player.deckRx = 16;
      player.deckRy = -18;
      dom.deck.classList.add('is-pose-snap');
      applyDeckPose();
      void dom.deck.offsetWidth;
      dom.deck.classList.remove('is-pose-snap');
      syncPlayerUI();
      updateDockVisibility();
      updateEdgePeek();

      if (autoOrder) {
        /* 1a. auto order: lift the platter disc into a hovering copy in the same
           frame the real disc is hidden; it keeps its in-machine spin while it
           waits above the machine and the case turns to the next disc */
        const oldInfo = deckDiscInfo();
        oldPose = oldInfo;
        if (oldInfo && !reduceMotion.matches) hover = liftDeckDiscToHover(album, oldInfo);
        if (hover) {
          dom.deckDisc.classList.add('is-lifted');
          lifted = true;
        }
        dom.deckDisc.classList.remove('is-spinning', 'is-paused');
        /* batch4 #5: if the sleeve currently shows its back, turn it to face the
           viewer while the old disc lifts into its hover; the new disc only
           leaves the tray once that page is in front (no clipping). */
        const faceNew = faceCaseForDisc(album, newDisc);
        if (hover) {
          /* batch4 #7: keep the matched box centre when the hover copy rises */
          const hoverLift = Math.max(22, oldInfo.faceOn * 0.16);
          const hoverFlight = flyGhostTo(hover.ghost, {
            cx: hover.fit.cx,
            cy: hover.fit.cy - hoverLift,
            size: oldInfo.faceOn
          }, 320, 0);
          await Promise.all([hoverFlight, faceNew]);
          if (seq !== swapSeq) return false;
        } else {
          await faceNew;
          if (seq !== swapSeq) return false;
        }
        /* 2a. the case turns to the next disc while the old one waits */
        await caseEnsureOnTop(album, newDisc);
        if (seq !== swapSeq) return false;
      } else {
        /* batch7 #2: a sleeve turned away from the viewer must first turn back to
           face the room (and, when needed, to the old disc's page) before the
           current disc is sent home — otherwise the flight clips through the
           cover. caseFaceViewer resolves once the case is front-facing, so the
           ensure below is then a same-page no-op; never run the two concurrently
           or both would drive the page turn. */
        if (caseFacingAway()) {
          await faceCaseForDisc(album, oldDisc);
          if (seq !== swapSeq) return false;
        }
        if (carriedGhost) {
          /* hold the carried disc just above the platter while its predecessor leaves */
          const hold = deckDiscInfo();
          if (hold) {
            await flyGhostTo(carriedGhost, { cx: hold.cx, cy: hold.cy - Math.max(22, hold.faceOn * 0.16), size: hold.faceOn }, 320, 0);
          }
          if (seq !== swapSeq) { try { carriedGhost.remove(); } catch (err) { /* ignore */ } return false; }
        }
        /* 1b. manual order: the current disc goes home to the tray of its own page */
        await caseEnsureOnTop(album, oldDisc);
        if (seq !== swapSeq) return false;
        const deckInfo = deckDiscInfo();
        const homeInfo = caseDiscInfoSafe(oldDisc);
        if (deckInfo && homeInfo && !reduceMotion.matches) {
          dom.deckDisc.classList.add('is-lifted');
          lifted = true;
          dom.deckDisc.classList.remove('is-spinning', 'is-paused');
          await flyAlbumDiscTo(album, deckInfo, homeInfo, { duration: 620 });
        } else {
          dom.deckDisc.classList.remove('is-spinning', 'is-paused');
        }
        if (seq !== swapSeq) return false;
        caseRevealDisc(oldDisc);
        /* 2b. the case flips to the tray of the next disc, which then comes over.
           batch4 #6: a disc carried out of the sleeve by hand goes straight from
           the hand onto the platter: the sleeve stays on the old disc's page and
           never flips back to the dragged disc's page. */
        if (!carriedGhost) {
          await caseEnsureOnTop(album, newDisc);
          if (seq !== swapSeq) return false;
        }
      }

      /* the next disc comes over from the open case (or from the dragged ghost) */
      const sourceInfo = carriedGhost
        ? carriedDiscInfo({ ghost: carriedGhost, inner: carriedInner, size: carriedSize, carriedFrom: '' })
        : caseDiscInfoSafe(newDisc);
      if (carriedGhost) {
        try { carriedGhost.remove(); } catch (err) { /* ignore */ }
      } else {
        caseHideDiscForFlight(newDisc);
      }
      dom.deckDisc.classList.remove('is-on', 'is-spinning', 'is-paused');
      const landInfo = deckDiscInfo();
      if (sourceInfo && landInfo && !reduceMotion.matches) {
        await flyAlbumDiscTo(album, sourceInfo, landInfo, { duration: carriedGhost ? 560 : 700 });
      }
      if (seq !== swapSeq) return false;

      /* 3. repaint the platter with the new disc */
      const pv = paletteVars(album.palette, album.focal);
      setVars(dom.deck, pv);
      setVars(dom.deckDisc, pv);
      dom.deckDisc.innerHTML = discInnerMarkup(album);
      dom.deckDisc.style.transform = '';
      player.deckRx = 16;
      player.deckRy = -18;
      applyDeckPose();
      player.disc = newDisc;
      player.trackIndex = targetIndex;
      player.discOnDeck = true;
      revealDeckDiscInstant();
      if (autoOrder) {
        /* 4. auto order: the case turns back to the old disc's own page while the
           old disc keeps hovering above the machine, then that disc goes home to
           its tray. One flight ghost replaces the hovering copy in the same
           frame, so the in-machine spin eases back to the tray's resting pose
           without a pop and the tray disc reappears in the same frame it lands. */
        /* batch4 #5: when the sleeve faces away, turn it back to the viewer and
           to the old disc's page before the hover copy starts flying home, so
           it never aims at a tray hidden behind the case. */
        const faceOld = faceCaseForDisc(album, oldDisc);
        await Promise.all([caseEnsureOnTop(album, oldDisc), faceOld]);
        if (seq !== swapSeq) return false;
        const homeInfo = caseDiscInfoSafe(oldDisc);
        /* batch4 #7: the hover copy leaves from the exact lifted box (matched
           transform), so the handover from hover to flight home has no scale jump */
        const hoverLiftOld = Math.max(22, oldPose ? oldPose.faceOn * 0.16 : 22);
        const hoverPose = oldPose ? {
          rect: {
            left: oldPose.rect.left,
            top: oldPose.rect.top - hoverLiftOld,
            width: oldPose.rect.width,
            height: oldPose.rect.height
          },
          cx: hover ? hover.fit.cx : oldPose.cx,
          cy: hover ? hover.fit.cy - hoverLiftOld : oldPose.cy - hoverLiftOld,
          faceOn: oldPose.faceOn,
          transform: hover ? hover.fit.transform : oldPose.transform
        } : null;
        if (hover) { try { hover.ghost.remove(); } catch (err) { /* ignore */ } hover = null; }
        if (hoverPose && homeInfo && !reduceMotion.matches) {
          await flyAlbumDiscTo(album, hoverPose, homeInfo, { duration: 620 });
        }
        if (seq !== swapSeq) return false;
        caseRevealDisc(oldDisc);
      } else if (inspect.open && !carriedGhost) {
        /* an open inspector follows the new disc (manual sleeve->deck swaps
           keep the sleeve on the old disc's page, see #6) */
        const caseShow = caseApiFn('caseEnsureDiscOnTop');
        if (caseShow) { try { const r = caseShow(album, newDisc); if (r && typeof r.catch === 'function') r.catch(function () {}); } catch (err) { /* ignore */ } }
        else if (typeof inspect.page === 'number') { inspect.page = Math.floor((newDisc - 1) / 2); inspect.selectedDisc = newDisc; }
      }
      busy = false;
      inspect.locked = false;
      syncPlayerUI();
      updateDockVisibility();
      updateEdgePeek();
      await switchTrack(targetIndex, { auto: !!opts.auto, fromSwap: true });
      return true;
    } catch (err) {
      /* put the old disc's state back if anything above failed */
      if (seq === swapSeq) {
        try {
          dom.deckDisc.classList.remove('is-lifted');
          if (!dom.deckDisc.classList.contains('is-on')) revealDeckDiscInstant();
          player.disc = oldDisc;
          player.trackIndex = oldIndex;
          if (player.discOnDeck) revealTrayDiscInstant();
        } catch (e2) { /* ignore */ }
      }
      return false;
    } finally {
      if (hover) { try { hover.ghost.remove(); } catch (err) { /* ignore */ } hover = null; }
      if (lifted) { try { dom.deckDisc.classList.remove('is-lifted'); } catch (err) { /* ignore */ } }
      if (seq === swapSeq) {
        busy = false;
        inspect.locked = false;
        syncPlayerUI();
        updateDockVisibility();
        updateEdgePeek();
      }
    }
  }

  async function enterPlaying(albumId, startIndex, opts) {
    opts = opts || {};
    const reentry = scene === 'playing' && player.deckActive && !player.discOnDeck;
    if (busy || packing.active) return;
    if (player.deckActive && !reentry) return;
    if (scene !== 'inspect' && !reentry) return;
    if (!inspect.open || !inspect.albumId) return;
    const album = getAlbum(albumId || inspect.albumId);
    if (!album) return;
    if (!album.tracks.length) { showToast('这张专辑没有可播放的曲目。', { icon: 'info' }); return; }
    startIndex = Math.trunc(Number(startIndex) || 0);
    if (startIndex < 0 || startIndex >= album.tracks.length) startIndex = 0;
    const startDisc = discOfTrackIndex(album, startIndex);
    /* multi-disc: make sure the sheet holding the wanted disc faces the
       viewer before we measure/land the disc on the deck */
    if (isMultiDiscAlbum(album)) {
      await caseEnsureOnTop(album, startDisc);
      /* the sheet flip resets selectedDisc to the top-right disc; the disc that
         is about to play (pointer-carried from the sleeve) stays the current
         one, so no helper accidentally targets a neighbour's tray. */
      if (inspect.albumId === album.id && caseIsMulti(album)) inspect.selectedDisc = startDisc;
    }
    /* a disc dropped straight from the pointer: land it on the machine where it
       currently sits first, then reveal the playing layout with an eased move.
       Nothing may relocate the deck while the carried disc is still in the air. */
    const ghostDrop = !!(opts.ghost && opts.ghost.isConnected);
    const deckWasVisible = !dom.playerLayer.hidden && dom.playerLayer.classList.contains('is-visible');
    busy = true;
    inspect.locked = true;
    packing.active = false; packing.step = 0; packing.auto = false; packing.busy = false;
    dom.app.classList.remove('is-packing');
    hideHoverCard();
    closeMenus();
    /* batch3 #2: a pointer-carried disc's own tray was already hidden by
       startCaseDiscDrag (slot-ghost -> is-away). Do NOT snapshot
       getInspectEls() here: on a spread showing two discs it resolves to the
       other (still-visible) disc, whose tray this flow would then hide for
       good. The ghost carries its own rect / transform. */
    const els = ghostDrop ? null : getInspectEls();
    const sourceEl = els ? els.trayDisc : null;
    let sourceRect = null;
    if (opts.fromRect && opts.fromRect.width > 1) {
      const r = opts.fromRect;
      sourceRect = { left: r.left, top: r.top, width: r.width, height: r.height };
    } else {
      sourceRect = sourceEl ? sourceEl.getBoundingClientRect() : null;
    }
    if (sourceRect && (sourceRect.width < 2 || sourceRect.height < 2)) sourceRect = null;
    const sourceDiscInfo = ghostDrop ? null : trayDiscInfo();

    const gen = ++player.gen;
    stopTicker();
    stopAudioHard();
    player.deckActive = true;
    player.albumId = album.id;
    player.trackIndex = startIndex;
    player.disc = startDisc;
    player.state = 'loading';
    player.isPlaying = false;
    player.ready = false;
    player.engine = 'pending';
    player.source = '';
    player.skipSources = [];
    player.discOnDeck = false;
    player.clockBase = 0;
    player.clockStart = 0;
    player.error = '';
    player.duration = (album.tracks[startIndex].durationMs || 0) / 1000 || 180;

    const audioPromise = prepareCurrentTrack(gen, album.id, startIndex, null, true);

    const pv = paletteVars(album.palette, album.focal);
    setVars(dom.deck, pv);
    setVars(dom.deckDisc, pv);
    dom.deckDisc.innerHTML = discInnerMarkup(album);
    dom.deckDisc.classList.remove('is-on', 'is-spinning', 'is-paused');
    dom.deckDisc.style.transform = '';
    player.deckRx = 16;
    player.deckRy = -18;
    /* the landing target must be the final pose, not a rotation still in flight:
       settle the deck instantly before measuring it whenever the stage is being
       revealed or the disc was carried */
    const snapPose = ghostDrop || !deckWasVisible;
    if (snapPose) dom.deck.classList.add('is-pose-snap');
    applyDeckPose();
    if (snapPose) {
      void dom.deck.offsetWidth;
      dom.deck.classList.remove('is-pose-snap');
    }
    /* Play must travel like a hand-carried disc: keep the inspect composition,
       reveal the machine on its right (peek), fly the tray's disc onto that
       platter, and only then move the stage into the playing layout. Reduced
       motion / a missing source keep the instant path below. */
    const playFlight = !ghostDrop && !reduceMotion.matches && !!sourceDiscInfo;
    if (playFlight) {
      showDeckPeek();
    } else {
      dom.playerLayer.hidden = false;
      dom.playerLayer.classList.remove('is-deck-away');
      if (!ghostDrop) dom.playerLayer.classList.remove('is-peeking');
    }
    dom.deck.classList.remove('is-leaving');
    dom.deck.dataset.state = 'loading';
    applyStageAmbient(album, { cover: true });

    if (!ghostDrop && !playFlight) {
      /* first reveal of the player stage must not slide in from CSS defaults */
      if (!deckWasVisible) dom.playerLayer.classList.add('is-instant');
      showPanel(album);
      setAppScene('playing');
      applySceneLayout();
      void dom.deck.offsetWidth;
      dom.playerLayer.classList.remove('is-instant');
      syncPlayerUI();
      updateDockVisibility();
    }

    /* The source disc is hidden only in the same frame its flying copy is born;
       otherwise there would be one or more frames with no disc at all. The source
       is the snapshot taken before the layout change: the case starts gliding at
       this moment, so a re-measure would read a shrinking, already-moving tray. */
    const liveSource = sourceDiscInfo;
    if (!ghostDrop && els && els.trayWrap) {
      /* the tray keeps gliding away with the case; its own disc is now the
         flying copy, so hide it in the same frame (never two discs at once) */
      const td = els.trayWrap.querySelector('.disc');
      if (td) td.style.visibility = 'hidden';
    }
    if (els && els.trayWrap) {
      if (!ghostDrop) {
        els.trayWrap.classList.add('is-snap');
        void els.trayWrap.offsetWidth;
      }
      els.trayWrap.classList.add('is-away');
      if (!ghostDrop) {
        const tw = els.trayWrap;
        window.setTimeout(function () {
          try { tw.classList.remove('is-snap'); } catch (err) { /* ignore */ }
        }, 320);
      }
    }

    if (ghostDrop) {
      await wait(reduceMotion.matches ? 30 : 50);
      if (gen !== player.gen) { busy = false; return; }
      /* the drag ghost is already at the pointer: fly this very disc onto the
         machine where the user dropped it (the peek layout), never to a deck
         that teleported elsewhere. Only after landing does the stage switch. */
      const carried = {
        ghost: opts.ghost,
        inner: opts.ghostInner || opts.ghost.querySelector('.disc'),
        size: opts.ghostSize || opts.ghost.offsetWidth,
        anchorX: opts.ghostAnchorX || 0,
        anchorY: opts.ghostAnchorY || 0
      };
      const targetInfo = deckDiscInfo();
      const g = carried.ghost.getBoundingClientRect();
      const sourceInfo = {
        rect: { left: g.left, top: g.top, width: g.width, height: g.height },
        cx: g.left + g.width / 2, cy: g.top + g.height / 2,
        transform: (function () {
          try { return getComputedStyle(carried.inner).transform; } catch (err) { return ''; }
        })(),
        faceOn: carried.size
      };
      try { carried.ghost.remove(); } catch (err) { /* ignore */ }
      if (targetInfo && sourceInfo.transform && !reduceMotion.matches) {
        await flyAlbumDiscTo(album, sourceInfo, targetInfo, { duration: 700 });
      }
      if (gen !== player.gen) { busy = false; return; }
    } else if (playFlight) {
      /* The peek machine's entrance animation (deckInCrisp) is still running:
         read its settled landing pose through one synchronous style flush, then
         let the animation restart and run in parallel with the flight, so the
         disc lands on the final spindle instead of a mid-animation pose. */
      const prevDeckAnimation = dom.deck.style.animation;
      dom.deck.style.animation = 'none';
      void dom.deck.offsetWidth;
      const targetInfo = deckDiscInfo();
      dom.deck.style.animation = prevDeckAnimation;
      void dom.deck.offsetWidth;
      if (targetInfo) {
        await flyAlbumDiscTo(album, liveSource, targetInfo, { duration: 700 });
      }
      if (gen !== player.gen) { busy = false; return; }
    }
    if (ghostDrop || playFlight) {
      /* the disc is resting on the peek machine: reveal the playing stage and
         let the case + deck glide into their final composition together */
      deckPeek = false;
      dom.playerLayer.classList.remove('is-peeking');
      dom.inspectLayer.classList.remove('is-deck-peek');
      showPanel(album);
      setAppScene('playing');
      applySceneLayout();
      player.discOnDeck = true;
      revealDeckDiscInstant();
      syncPlayerUI();
      updateDockVisibility();
    }
    if (gen !== player.gen) { busy = false; return; }
    if (!player.discOnDeck) {
      player.discOnDeck = true;
      revealDeckDiscInstant();
    }
    syncPlayerUI();
    if (ghostDrop || playFlight) {
      /* let the eased composition move finish before the transport starts */
      await wait(reduceMotion.matches ? 20 : 760);
      if (gen !== player.gen) { busy = false; return; }
    } else if (!reduceMotion.matches) {
      /* the disc has settled on the spindle: give the eye a beat before audio */
      await wait(140);
      if (gen !== player.gen) { busy = false; return; }
    }

    let res = { ok: false };
    try { res = await audioPromise; } catch (err) { res = { ok: false, error: err }; }
    if (gen !== player.gen) { busy = false; return; }
    if (res && res.ok) {
      /* the disc has landed: only now start the transport */
      let started = { ok: false };
      try { started = await startDeferredPlayback(gen); } catch (err) { started = { ok: false, error: err }; }
      if (gen !== player.gen) { busy = false; return; }
      busy = false;
      inspect.locked = false;
      if (started.ok) {
        player.state = 'playing';
        syncPlayerUI();
        const info = currentTrackInfo();
        if (info) announce('Now playing ' + info.track.name + ' by ' + album.artist);
      } else if (started.notAllowed) {
        player.state = 'paused';
        player.isPlaying = false;
        syncPlayerUI();
        showToast('浏览器拦截了播放，请再按一次播放键。', { icon: 'info' });
      } else {
        player.state = 'paused';
        player.isPlaying = false;
        player.ready = false;
        player.engine = 'none';
        stopTicker();
        syncPlayerUI();
        showToast('无法开始播放，按播放键再试一次。', { icon: 'info' });
      }
    } else {
      busy = false;
      inspect.locked = false;
      if (res && res.notAllowed) {
        player.state = 'paused';
        player.ready = false;
        player.engine = 'none';
        syncPlayerUI();
        showToast('浏览器拦截了播放，请再按一次播放键。', { icon: 'info' });
      } else {
        player.state = 'paused';
        player.isPlaying = false;
        player.ready = false;
        player.engine = 'none';
        stopTicker();
        syncPlayerUI();
        showToast('无法载入可播放的音源' + ((window.Echos && window.Echos.networkMode === 'remote' ? ' — 在线模式暂时无法解析音频：网络或公共代理可能不可用，请稍后重试。' : ((location.protocol === 'file:' || (document.querySelector && document.querySelector('meta[name="echos-standalone"]'))) ? ' — 请先运行 start.bat 启动本机服务，再按播放键重试。' : '，按播放键再试一次。'))), { icon: 'info' });
      }
    }
    updateDockVisibility();
  }

  function onAudioEnded() {
    if (player.state === 'playing' && player.engine === 'real' && player.isPlaying && player.discOnDeck && !packing.active) nextTrackAuto();
  }
  function onAudioRuntimeError() {
    if (!player.deckActive || !player.albumId || !player.discOnDeck || packing.active) return;
    if (player.state !== 'playing' && player.state !== 'paused') return;
    if (!AUDIO.getAttribute('src')) return;
    if (player.engine === 'real' && player.source) player.skipSources = (player.skipSources || []).concat(player.source);
    restartTrackPlayback({ skip: player.skipSources || [] });
  }

  function applyAudioSettings() {
    try {
      AUDIO.volume = clamp(state.volume, 0, 1);
      AUDIO.muted = !!state.muted;
    } catch (err) { /* ignore */ }
    setAudioSettingsUI();
  }

  /* ==========================================================================
     RETURNING — drag the disc home, fold the lid, then send the whole case back
     ========================================================================== */
  function applyDeckPose() {
    if (!dom.deckTilt) return;
    const rx = player.deckRx == null ? 16 : player.deckRx;
    const ry = player.deckRy == null ? -18 : player.deckRy;
    dom.deckTilt.style.setProperty('--deck-rx', rx.toFixed(2) + 'deg');
    dom.deckTilt.style.setProperty('--deck-ry', ry.toFixed(2) + 'deg');
    /* The chassis stays fully 3D at every angle: four solid side walls bridge
       the front and back plates, so there are no stacked slice layers to
       z-fight when the front turns edge-on. Nothing is hidden or swapped. */
  }
  /* show the platter disc with no fade: the flying ghost is removed in the same
     frame, so a CSS opacity transition would read as a flash or a late fade-in */
  function revealDeckDiscInstant() {
    dom.deckDisc.classList.remove('is-vanish', 'is-lifted');
    dom.deckDisc.classList.add('is-snap');
    dom.deckDisc.classList.add('is-on');
    void dom.deckDisc.offsetWidth;
    window.setTimeout(function () {
      try { dom.deckDisc.classList.remove('is-snap'); } catch (err) { /* ignore */ }
    }, 360);
  }

  function onDeckPointerDown(e) {
    if (scene !== 'playing' || !player.deckActive || packing.active || busy) return;
    if (e.button != null && e.button !== 0) return;
    if (player.state === 'loading') return;
    if (!e.target.closest || !e.target.closest('.deck')) return;
    /* the three keys on the chassis are real controls — let their click fire
       instead of swallowing the gesture into a rotation drag */
    if (e.target.closest('.deck-key')) return;
    if (e.target.closest('.deck-disc') && player.discOnDeck) {
      e.preventDefault();
      dismissRecNotice();
      deckDiscDrag = {
        id: e.pointerId, x: e.clientX, y: e.clientY,
        moved: false, started: false, over: false,
        wasPlaying: player.state === 'playing', ghost: null, anchorX: 0, anchorY: 0
      };
      window.addEventListener('pointermove', onDeckDiscDragMove);
      window.addEventListener('pointerup', onDeckDiscDragEnd);
      window.addEventListener('pointercancel', onDeckDiscDragEnd);
      return;
    }
    e.preventDefault();
    deckDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, rx: player.deckRx, ry: player.deckRy, moved: false };
    window.addEventListener('pointermove', onDeckDragMove);
    window.addEventListener('pointerup', onDeckDragEnd);
    window.addEventListener('pointercancel', onDeckDragEnd);
  }

  function onDeckDragMove(e) {
    if (!deckDrag || e.pointerId !== deckDrag.id) return;
    const dx = e.clientX - deckDrag.x;
    const dy = e.clientY - deckDrag.y;
    if (!deckDrag.moved && Math.hypot(dx, dy) > 5) {
      deckDrag.moved = true;
      dom.deck.classList.add('is-rotating');
      document.body.classList.add('is-rotating');
    }
    if (!deckDrag.moved) return;
    e.preventDefault();
    player.deckRx = clamp(deckDrag.rx - dy * 0.3, -38, 64);
    player.deckRy = deckDrag.ry + dx * 0.46;
    applyDeckPose();
  }
  function onDeckDragEnd(e) {
    if (!deckDrag || (e && e.pointerId !== deckDrag.id)) return;
    window.removeEventListener('pointermove', onDeckDragMove);
    window.removeEventListener('pointerup', onDeckDragEnd);
    window.removeEventListener('pointercancel', onDeckDragEnd);
    dom.deck.classList.remove('is-rotating');
    document.body.classList.remove('is-rotating');
    const moved = deckDrag.moved;
    deckDrag = null;
    /* only drags rotate the machine; a tap on bare chassis no longer toggles
       playback — the three keys on the console own that */
    if (moved) suppressClickUntil = performance.now() + 260;
  }

  function onDeckKeyClick(e) {
    const key = e.target && e.target.closest ? e.target.closest('.deck-key') : null;
    if (!key || scene !== 'playing' || !player.deckActive || busy || player.state === 'loading') return;
    e.preventDefault();
    e.stopPropagation();
    suppressClickUntil = performance.now() + 260;
    if (key.classList.contains('deck-key--b')) prevTrack();
    else if (key.classList.contains('deck-key--c')) nextTrack();
    else if (key.classList.contains('deck-key--a')) togglePlayPause();
  }

  function isOverOpenCase(x, y) {
    if (!inspect.open) return false;
    const parts = dom.inspectRig.querySelectorAll('.insp-base, .insp-lid');
    for (let i = 0; i < parts.length; i++) {
      const r = parts[i].getBoundingClientRect();
      const pad = 20;
      if (x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad) return true;
    }
    return false;
  }
  function isOverDeck(x, y) {
    const r = dom.deck.getBoundingClientRect();
    if (!r.width) return false;
    const pad = 18;
    return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
  }

  function beginDeckDiscGhost(e) {
    const album = getAlbum(player.albumId);
    if (!album) return false;
    const d = deckDiscDrag;
    const rect = dom.deckDisc.getBoundingClientRect();
    const size = faceOnDeckDiscSize();
    const fx = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const fy = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    d.lastX = e.clientX; d.lastY = e.clientY;
    d.sourceMode = 'deck';
    d.mode = 'deck';
    d.rx = 0; d.ry = 0; d.rz = 0;
    d.target = null;
    d.keepCasePose = caseDropNeedsAutoAdjust(album, Math.max(1, Math.round(Number(player.disc) || 1)), 'deck');
    /* freeze the platter FIRST (pause the spin) and only then sample its real
       world rotation, so the lifted disc starts at the exact frozen angle */
    if (player.state === 'playing') pausePlayback();
    const sourceTransform = discWorldTransform(dom.deckDisc);
    /* batch4 #7: the carried copy must project onto the real platter disc's box;
       anchor it so the projected box sits under the pointer at pickup */
    const fit = flightMatched(sourceTransform, size, rect, rect.left + rect.width / 2, rect.top + rect.height / 2);
    d.anchorX = e.clientX - fit.cx + size / 2;
    d.anchorY = e.clientY - fit.cy + size / 2;
    createCarriedDisc(album, d, 'deck-disc-ghost', size);
    placeCarriedGhost(d, e.clientX, e.clientY);
    const dp = deckPose();
    pickupCarriedDisc(d, rect, { rx: dp.rx, ry: dp.ry, rz: 0 }, 'deck', fit.transform, fit);
    dom.deckDisc.classList.add('is-lifted');
    dom.deck.classList.add('is-disc-dragging');
    document.body.classList.add('is-rotating');
    return true;
  }

  function onDeckDiscDragMove(e) {
    if (!deckDiscDrag || e.pointerId !== deckDiscDrag.id) return;
    const dx = e.clientX - deckDiscDrag.x;
    const dy = e.clientY - deckDiscDrag.y;
    if (!deckDiscDrag.moved && Math.hypot(dx, dy) > 6) {
      deckDiscDrag.moved = true;
      deckDiscDrag.started = beginDeckDiscGhost(e);
    }
    if (!deckDiscDrag.started || !deckDiscDrag.ghost) return;
    e.preventDefault();
    const d = deckDiscDrag;
    placeCarriedGhost(d, e.clientX, e.clientY);
    const target = dropTargetFor('deck', e.clientX, e.clientY, d.target);
    if (target !== d.target) {
      d.target = target;
      setDiscCatchForSource('deck', target);
      const tp = (target === 'case' && d.keepCasePose) ? null : ghostTargetPose(target, { spin: true });
      if (tp) aimCarriedGhost(d, tp, tp.mode, 280);
    }
    applyCarriedDiscPose(d, target, e, false);
  }

  function flyGhostTo(ghost, target, duration, spin) {
    return new Promise(function (resolve) {
      if (!ghost || !target || reduceMotion.matches) { resolve(); return; }
      duration = duration || 520;
      /* sample where the disc is right now, then drop any pickup/flight transform so
         the flight starts exactly from that sampled spot (no jump) */
      const startRect = ghost.getBoundingClientRect();
      if (!startRect.width) { resolve(); return; }
      try { ghost.getAnimations().forEach(function (a) { a.cancel(); }); } catch (err) { /* ignore */ }
      const base = ghost.getBoundingClientRect();
      if (!base.width) { resolve(); return; }
      const baseCx = base.left + base.width / 2;
      const baseCy = base.top + base.height / 2;
      const fromCx = startRect.left + startRect.width / 2;
      const fromCy = startRect.top + startRect.height / 2;
      const startScale = startRect.width / base.width;
      const endSize = target.size || startRect.width;
      const scale = endSize / base.width;
      const s0x = fromCx - baseCx, s0y = fromCy - baseCy;
      const tx = target.cx - baseCx, ty = target.cy - baseCy;
      const midX = s0x + (tx - s0x) * 0.55;
      const midY = s0y + (ty - s0y) * 0.55 - 26;
      const turn = Number(spin) || 0;
      let settled = false;
      const finish = function () { if (settled) return; settled = true; resolve(); };
      try {
        const anim = ghost.animate([
          { transform: 'translate3d(' + s0x.toFixed(1) + 'px,' + s0y.toFixed(1) + 'px,0) scale(' + startScale.toFixed(3) + ') rotate(0deg)' },
          { transform: 'translate3d(' + midX.toFixed(1) + 'px,' + midY.toFixed(1) + 'px,0) scale(' + ((startScale + scale) / 2).toFixed(3) + ') rotate(' + (turn * 0.55).toFixed(1) + 'deg)', offset: 0.55 },
          { transform: 'translate3d(' + tx.toFixed(1) + 'px,' + ty.toFixed(1) + 'px,0) scale(' + scale.toFixed(3) + ') rotate(' + turn.toFixed(1) + 'deg)' }
        ], { duration: duration, easing: 'cubic-bezier(.22,.74,.16,1)', fill: 'both' });
        anim.finished.then(finish).catch(finish);
      } catch (err) { finish(); }
      window.setTimeout(finish, duration + 600);
    });
  }

  function restoreDeckDisc(drag, resume) {
    const done = function () {
      try { if (drag.ghost) drag.ghost.remove(); } catch (err) { /* ignore */ }
      dom.deckDisc.classList.remove('is-lifted');
      /* no opacity fade after a cancelled pickup: the deck disc must reappear
         in the same frame the carried copy is removed */
      revealDeckDiscInstant();
      resetDiscCatch();
      if (resume && player.discOnDeck && player.state === 'paused') resumePlayback();
      syncPlayerUI();
    };
    const album = getAlbum(player.albumId);
    const source = carriedDiscInfo(drag);
    const target = deckDiscInfo();
    if (!drag.ghost || !album || !source || !target || reduceMotion.matches) { done(); return; }
    try { drag.ghost.remove(); } catch (err) { /* ignore */ }
    drag.ghost = null;
    flyAlbumDiscTo(album, source, target, { duration: 480 }).then(done);
  }

  /* commit the visual + logical state of "the disc lives in the case again" */
  function commitDiscReturn(opts) {
    opts = opts || {};
    if (!player.deckActive || !player.discOnDeck) return;
    player.gen++;
    stopTicker();
    stopAudioHard();
    player.isPlaying = false;
    player.ready = false;
    player.engine = 'none';
    player.source = '';
    player.skipSources = [];
    player.error = '';
    player.state = 'eject';
    player.discOnDeck = false;
    player.clockBase = 0;
    player.clockStart = 0;
    dom.deckDisc.classList.remove('is-on', 'is-spinning', 'is-paused', 'is-lifted');
    dom.deckDisc.style.transform = '';
    applyDiscPoseToTray();
    const els = getInspectEls();
    /* batch4 #4: hide/reveal the tray of the disc that is actually returning; the
       inspection selection may point at another disc of the same spread (e.g.
       caseFaceViewer resolves by selecting the top-right disc of the page). */
    const returnWrap = (opts.disc != null && typeof caseDiscWrapFor === 'function')
      ? caseDiscWrapFor(opts.disc)
      : (els && els.trayWrap);
    if (returnWrap) {
      if (opts.keepTrayHidden) returnWrap.classList.add('is-away');
      else returnWrap.classList.remove('is-away');
    }
    clearStageAmbient();
    dom.app.classList.remove('is-returning-disc');
    if (scene === 'playing' && player.deckActive) dom.playerLayer.classList.add('is-deck-away');
    syncPlayerUI();
    applySceneLayout();
    updateEdgePeek();
    announce('唱片已放回盒中');
  }

  function onDeckDiscDragEnd(e) {
    if (!deckDiscDrag || (e && e.pointerId !== deckDiscDrag.id)) return;
    window.removeEventListener('pointermove', onDeckDiscDragMove);
    window.removeEventListener('pointerup', onDeckDiscDragEnd);
    window.removeEventListener('pointercancel', onDeckDiscDragEnd);
    const d = deckDiscDrag;
    deckDiscDrag = null;
    dom.deck.classList.remove('is-disc-dragging');
    document.body.classList.remove('is-rotating');
    if (!d.moved) {
      /* a tap on the disc is not a play/pause toggle any more */
      resetDiscCatch();
      syncPlayerUI();
      return;
    }
    if (e.type === 'pointercancel' || !d.started || !d.ghost) {
      restoreDeckDisc(d, d.wasPlaying);
      return;
    }
    const target = dropTargetFor('deck', e.clientX, e.clientY, d.target);
    if (target !== 'case') {
      restoreDeckDisc(d, d.wasPlaying);
      return;
    }
    if (inspect.open) {
      dropDeckDiscIntoOpenCase(d);
      return;
    }
    dropDeckDiscOnClosedCase(d);
  }

  /* the case was already open: drop the carried disc into it and let it fly home */
  async function dropDeckDiscIntoOpenCase(d) {
    inspect.locked = true;
    const album = getAlbum(player.albumId) || getAlbum(inspect.albumId);
    const deckDiscNo = Math.max(1, Math.round(Number(player.disc) || 1));
    let source = carriedDiscInfo(d);
    const finish = function () {
      dom.deckDisc.classList.remove('is-lifted');
      revealTrayDiscInstant(deckDiscNo);
      resetDiscCatch();
      inspect.locked = false;
      /* the disc is safely in the tray: now let the case ease out of the deck
         layout and grow to its solo stage position together with the disc */
      inspect.holdStage = false;
      syncPlayerUI();
      applySceneLayout();
      updateEdgePeek();
      announce('唱片已放回盒中。');
    };
    /* keep the playing-stage layout frozen while the disc flies to the tray,
       otherwise commitDiscReturn moves the case and the target is left behind */
    inspect.holdStage = true;
    const multiInCase = !!(album && caseIsMulti(album) && caseDiscs(album).indexOf(deckDiscNo) >= 0);
    const spreadMismatch = multiInCase
      && caseFlipsForDisc(album, deckDiscNo) !== clamp(inspect.page, 0, caseMaxPage(album));
    /* batch4 #5: if the open sleeve faces away, turn it to the viewer before the
       disc aims at / flies into its tray (started here so it overlaps the hover) */
    const faceP = faceCaseForDisc(album, deckDiscNo);
    try {
      /* batch4 #4: when the disc's slot lives on a page that is turned away, the
         dragged disc must stay visible over the open case while the sleeve turns
         to that page, then fly in from above; it never disappears into the page. */
      if (spreadMismatch && album && d.ghost && source && !reduceMotion.matches) {
        const caseEl = dom.inspectRig.querySelector('.inspect-case');
        const cr = caseEl ? caseEl.getBoundingClientRect() : null;
        const aimInfo = trayDiscInfo(deckDiscNo) || caseDiscInfo(deckDiscNo);
        const hoverSize = Math.max(24, (aimInfo && aimInfo.faceOn) || faceOnTraySize());
        if (cr && cr.width > 2) {
          await flyGhostTo(d.ghost, {
            cx: cr.left + cr.width / 2,
            cy: Math.max(48, cr.top - 30),
            size: hoverSize
          }, 300, 0);
          /* flyGhostTo only scales the ghost's transform: keep the carried
             faceOn in sync so the flight home starts at the visual size */
          if (d.ghost) d.size = hoverSize;
          const refreshed = carriedDiscInfo(d);
          if (refreshed) source = refreshed;
        }
      }
      /* multi-disc: bring the page holding this disc to the top while the disc
         hovers over the case, then aim the flight at its real tray */
      if (multiInCase) {
        if (spreadMismatch) await caseEnsureDiscOnTop(album, deckDiscNo);
        inspect.selectedDisc = deckDiscNo;
      }
      await faceP;
      /* caseFaceViewer resolves by selecting the top disc of the page; re-assert
         the disc that is actually returning before the handover */
      if (multiInCase) inspect.selectedDisc = deckDiscNo;
      /* the old ghost is replaced by an equivalent flying disc in this same turn */
      if (d.ghost) {
        try { d.ghost.remove(); } catch (err) { /* ignore */ }
        d.ghost = null;
      }
      commitDiscReturn({ keepTrayHidden: true, disc: deckDiscNo });
      const target = (album && caseIsMulti(album) ? trayDiscInfo(deckDiscNo) : null) || trayDiscInfo();
      if (album && source && target && !reduceMotion.matches) {
        flyAlbumDiscTo(album, source, target, { duration: 620 }).then(finish);
        return;
      }
      finish();
    } catch (err) {
      if (d.ghost) {
        try { d.ghost.remove(); } catch (e2) { /* ignore */ }
        d.ghost = null;
      }
      finish();
    }
  }

  /* the case was closed: open it, slide the carried disc in, then fold the lid shut */
  async function dropDeckDiscOnClosedCase(d) {
    inspect.locked = true;
    busy = true;
    window.clearTimeout(lidTimer);
    lidClosing = false;
    resetDiscCatch();
    const album = getAlbum(player.albumId) || getAlbum(inspect.albumId);
    const deckDiscNo = Math.max(1, Math.round(Number(player.disc) || 1));
    /* m09894-2: open the lid first; if the sleeve has to turn to the page that
       holds the returning disc, give the lid a head start before the leaf
       starts to turn (and wait for the whole fold to settle) so cover and
       inner page never unfold in the same instant and clip through each other. */
    const multiInCase = !!(album && caseIsMulti(album) && caseDiscs(album).indexOf(deckDiscNo) >= 0);
    let needFlip = false;
    if (multiInCase) {
      const wantPage = Math.min(caseFlipsForDisc(album, deckDiscNo), caseMaxPage(album));
      needFlip = wantPage !== clamp(inspect.page, 0, caseMaxPage(album));
    }
    inspect.open = true;
    const els = getInspectEls();
    if (els.caseEl) {
      els.caseEl.classList.remove('is-closing-fast');
      els.caseEl.classList.add('is-open');
    }
    applySceneLayout();
    updateEdgePeek();
    if (scene === 'playing') syncPlayerUI(); else updateInspectDock();
    /* batch4 #4: the tray stays empty (hidden) while the case opens; the real
       tray disc is revealed in the same frame the flying ghost lands */
    if (album) caseHideDiscForFlight(deckDiscNo);
    /* batch4 #5: if the open sleeve faces away, turn it to the viewer first;
       only then aim the carried disc at the real tray pose */
    const lidOpenedAt = performance.now();
    if (needFlip) {
      await wait(reduceMotion.matches ? 0 : CASE_LID_LEAD_MS);
      /* waits for the 0.85s fold to finish while the ghost hovers above the box */
      await caseEnsureDiscOnTop(album, deckDiscNo);
      if (album && caseIsMulti(album)) inspect.selectedDisc = deckDiscNo;
    }
    await faceCaseForDisc(album, deckDiscNo);
    if (!d.ghost) { busy = false; inspect.locked = false; return; }
    const aim = ghostTargetPose('case');
    if (aim) aimCarriedGhost(d, aim, 'case', 500);
    const lidRest = (reduceMotion.matches ? 30 : 760) - (performance.now() - lidOpenedAt);
    if (lidRest > 0) await wait(lidRest);
    if (!d.ghost) { busy = false; inspect.locked = false; return; }
    const source = carriedDiscInfo(d);
    /* hand the carried disc over to a fresh flight from its exact current pose;
       the case stays open underneath so the landing reveals a real tray disc */
    try { d.ghost.remove(); } catch (err) { /* ignore */ }
    d.ghost = null;
    /* freeze the deck-stage layout so the tray target stays where it is while
       the disc flies in; the case only moves once the disc has landed */
    inspect.holdStage = true;
    if (album && caseIsMulti(album)) inspect.selectedDisc = deckDiscNo;
    commitDiscReturn({ keepTrayHidden: true, disc: deckDiscNo });
    const target = (album && caseIsMulti(album) ? trayDiscInfo(deckDiscNo) : null) || trayDiscInfo();
    if (album && source && target && !reduceMotion.matches) {
      await flyAlbumDiscTo(album, source, target, { duration: 600 });
    }
    dom.deckDisc.classList.remove('is-lifted');
    revealTrayDiscInstant(deckDiscNo);
    syncPlayerUI();
    updateEdgePeek();
    await wait(reduceMotion.matches ? 20 : 220);
    /* fold turned pages back to the right stack, then fold the lid shut again,
       just as if the listener had closed it */
    foldPagesInstant();
    inspect.open = false;
    const els3 = getInspectEls();
    if (els3.caseEl) els3.caseEl.classList.remove('is-open', 'is-closing-fast');
    applySceneLayout();
    lidClosing = true;
    window.clearTimeout(lidTimer);
    syncPlayerUI();
    updateEdgePeek();
    syncReturnPrompt();
    updateTitleForStage();
    lidTimer = window.setTimeout(function () {
      lidClosing = false;
      if (scene === 'playing') syncPlayerUI();
      syncReturnPrompt();
    }, reduceMotion.matches ? 40 : 760);
    await wait(reduceMotion.matches ? 30 : 720);
    busy = false;
    inspect.locked = false;
    /* the lid is shut with the disc inside; now let the case ease out of the
       deck composition to its return-ready spot */
    inspect.holdStage = false;
    syncPlayerUI();
    applySceneLayout();
    updateEdgePeek();
    announce('唱片已放回盒中，盒盖已合上。');
  }

  /* ==========================================================================
     PUT AWAY ALL — one fluid motion: disc home, lid shut, case back in line
     ========================================================================== */
  async function putAwayAll() {
    if (recState.currentId) { await closeRecommendationView(); return; }
    if (scene !== 'playing' || !player.deckActive || packing.active || busy) return;
    if (inspect.locked) return;
    if (returnReadyNow()) {
      await returnCaseToLibraryView(inspect.origin === 'wall' ? 'wall' : 'shelf');
      return;
    }
    packing.active = true;
    packing.auto = true;
    packing.step = 2;
    packing.busy = true;
    hidePanel();
    syncPlayerUI();
    updateDockVisibility();
    updateEdgePeek();
    clearStageAmbient();
    if (player.discOnDeck) {
      const album = getAlbum(player.albumId);
      const deckDiscNo = Math.max(1, Math.round(Number(player.disc) || 1));
      const els = getInspectEls();
      if (player.isPlaying || player.state === 'loading') {
        player.gen++;
        stopTicker();
        stopAudioHard();
        player.isPlaying = false;
        player.ready = false;
        player.engine = 'none';
        player.state = 'paused';
      }
      /* m09894-2/-3: the sleeve turns to the page holding the playing disc.
         - closed case: open the lid first and let it lead the leaf (no clipping
           between the unfolding cover and the turning page);
         - any case that needs a page turn: wait for the whole fold to settle
           BEFORE the disc leaves the platter, so nothing flies while the box
           is still turning. */
      const multiInCase = !!(album && caseIsMulti(album) && caseDiscs(album).indexOf(deckDiscNo) >= 0);
      let needFlip = false;
      if (multiInCase) {
        const wantPage = Math.min(caseFlipsForDisc(album, deckDiscNo), caseMaxPage(album));
        needFlip = wantPage !== clamp(inspect.page, 0, caseMaxPage(album));
      }
      const lidWasClosed = !inspect.open || !els.caseEl || !els.caseEl.classList.contains('is-open');
      if (lidWasClosed) {
        inspect.open = true;
        if (els.caseEl) {
          els.caseEl.classList.remove('is-closing-fast');
          els.caseEl.classList.add('is-open');
        }
        applySceneLayout();
        updateEdgePeek();
        if (needFlip) await wait(reduceMotion.matches ? 0 : CASE_LID_LEAD_MS);
        else await wait(reduceMotion.matches ? 30 : 800);
      }
      if (needFlip) {
        /* waits for the 0.85s fold (plus the lid lead when the case was shut) */
        await caseEnsureDiscOnTop(album, deckDiscNo);
      }
      if (multiInCase) inspect.selectedDisc = deckDiscNo;
      /* batch5 #1: Put away all / brand logo must check the sleeve's inner
         pages before sending the platter disc home: when the case is turned
         away (inner pages/back facing the viewer), swing it back to the
         reading pose first, otherwise the disc clips through the boards. */
      await faceCaseForDisc(album, deckDiscNo);
      if (album && caseIsMulti(album)) inspect.selectedDisc = deckDiscNo;
      /* sample the platter disc's true 3-D pose before hiding it; the platter
         disc is hidden with no fade while the flying copy is born in the same frame */
      const source = deckDiscInfo();
      dom.deckDisc.classList.add('is-vanish');
      dom.deckDisc.classList.remove('is-on', 'is-spinning', 'is-paused');
      /* keep the case in the deck composition until the disc has landed and the
         lid is shut, so the flew-to point cannot slide away mid-flight */
      inspect.holdStage = true;
      if (album && caseIsMulti(album)) inspect.selectedDisc = deckDiscNo;
      commitDiscReturn({ keepTrayHidden: true, disc: deckDiscNo });
      const target = (album && caseIsMulti(album) ? trayDiscInfo(deckDiscNo) : null) || trayDiscInfo();
      if (album && source && target && !reduceMotion.matches) {
        await flyAlbumDiscTo(album, source, target, { duration: 700 });
      }
      dom.deckDisc.classList.remove('is-lifted');
      revealTrayDiscInstant(deckDiscNo);
      syncPlayerUI();
      updateEdgePeek();
    }
    if (inspect.open) {
      foldPagesInstant();
      const els = getInspectEls();
      inspect.open = false;
      if (els && els.caseEl) {
        els.caseEl.classList.add('is-closing-fast');
        els.caseEl.classList.remove('is-open');
      }
      applySceneLayout();
      await wait(reduceMotion.matches ? 30 : 540);
      if (els && els.caseEl) els.caseEl.classList.remove('is-closing-fast');
    }
    inspect.holdStage = false;
    syncPlayerUI();
    applySceneLayout();
    updateEdgePeek();
    if (!player.deckActive) { packing.busy = false; return; }
    await returnCaseToLibraryView(inspect.origin === 'wall' ? 'wall' : 'shelf');
  }

  function stopPlaybackCore() {
    window.clearTimeout(lidTimer);
    lidClosing = false;
    player.gen++;
    stopTicker();
    stopAudioHard();
    player.isPlaying = false;
    player.ready = false;
    player.engine = 'none';
    player.state = 'eject';
    player.albumId = null;
    player.trackIndex = 0;
    player.disc = 1;
    player.deckActive = false;
    player.discOnDeck = false;
    player.clockBase = 0;
    player.clockStart = 0;
    player.duration = 0;
    player.source = '';
    player.skipSources = [];
    player.error = '';
    dom.deck.dataset.state = 'eject';
    dom.deckDisc.classList.remove('is-on', 'is-spinning', 'is-paused', 'is-lifted');
    dom.deckDisc.innerHTML = '';
    dom.deckState.textContent = 'EJECT';
    dom.deckTrack.textContent = 'TRACK --';
    dom.playBtnIco.innerHTML = ICON.play;
    dom.panelKicker.textContent = 'ON THE DECK';
    dom.nowTitle.textContent = '—';
    dom.nowIndex.textContent = '';
    dom.progress.classList.add('is-disabled');
    updateProgressUI(0, 0);
    if (dom.returnBtn) dom.returnBtn.hidden = true;
    if (dom.packAllBtn) dom.packAllBtn.hidden = false;
    hidePanel();
    dom.playerLayer.hidden = true;
    document.title = DEFAULT_TITLE;
    clearStageAmbient();
    renderDock();
  }

  /* FLIP the whole case (and its entire 3D content) back to its shelf slot / wall tile */
  async function returnCaseToLibraryView(targetView) {
    if (recState.currentId || recState.emptyOpen) return closeRecommendationView();
    if (!inspect.albumId) return;
    if (busy) return;
    const albumId = inspect.albumId;
    const origin = inspect.origin === 'wall' ? 'wall' : 'shelf';
    targetView = targetView === 'wall' ? 'wall' : (targetView === 'shelf' ? 'shelf' : origin);
    if (!shelfModeAllowed()) targetView = 'wall';
    busy = true;
    packing.busy = true;
    inspect.locked = true;
    window.clearTimeout(lidTimer);
    lidClosing = false;
    closeMenus();
    hideHoverCard();

    const hadDeck = player.deckActive;
    if (hadDeck) {
      dom.deck.classList.add('is-leaving');
      stopPlaybackCore();
    }

    const els = getInspectEls();
    normalizeInspectAngleSilently(els);
    /* v112 batch3 #13: remember the spread being read, then fold the live rig's
       leaves back in the same frame (the rig is hidden at the hand-off). The
       return clone is built with these pages so the box keeps its page art all
       the way through the lid-closing animation. */
    const spreadPage = clamp(Math.round(Number(inspect.page) || 0), 0, caseMaxPage(albumId));
    foldPagesInstant();
    /* Capture the pose while the lid is still open: the return flight clone
       starts from this exact orientation and carries the printed booklet. */
    const returnOrigin = els && els.caseEl ? shelfReturnOrigin(els.caseEl) : null;
    if (els && els.caseEl) {
      els.caseEl.classList.remove('is-closing-fast');
      els.caseEl.classList.remove('is-open');
    }
    inspect.open = false;

    const cleanup = function () {
      dom.inspectLayer.hidden = true;
      dom.inspectLayer.classList.remove('is-dismissing', 'is-instant', 'is-disc-dragging', 'is-wall-return', 'is-returning');
      dom.inspectRig.classList.remove('is-arriving', 'is-dragging', 'is-drop-target');
      dom.inspectRigInner.innerHTML = '';
      dom.inspectRig.style.removeProperty('--rig-x');
      dom.inspectRig.style.removeProperty('--rig-y');
      dom.inspectRig.style.removeProperty('--rig-scale');
      dom.inspectRig.style.removeProperty('--case-dx');
      dom.inspectRig.style.removeProperty('--disc-x');
      dom.inspectRig.style.removeProperty('--disc-y');
      dom.inspectLayer.classList.remove('is-drop-target');
      clearStageAmbient();
      window.clearTimeout(lidTimer);
      lidClosing = false;
      packing.active = false; packing.step = 0; packing.auto = false; packing.busy = false;
      inspect.albumId = null; inspect.open = false; inspect.locked = false; inspect.origin = 'shelf'; inspect.holdStage = false;
      inspect.page = 0; inspect.selectedDisc = 1;
      inspect.rx = -4; inspect.ry = -14; inspect.rz = 0;
      busy = false;
      player.deckRx = 16;
      player.deckRy = -18;
      applyDeckPose();
      document.title = DEFAULT_TITLE;
      updateChrome();
      syncTopbarControls();
      updateEdgePeek();
      saveState();
      if (state.view === 'shelf') applyParallaxToAll();
      document.title = DEFAULT_TITLE;
      announce('已回到唱片架');
    };

    const finishReturn = function () {
      cleanup();
    };

    if (targetView === 'wall') {
      state.view = 'wall';
      dom.app.dataset.view = 'wall';
      dom.shelfScene.hidden = true;
      dom.wallScene.hidden = false;
      setAppScene('wall');
      syncTopbarControls();
      if (!dom.wall.querySelector('.wall-tile')) renderWall();
      let tile = null;
      Array.prototype.forEach.call(dom.wall.querySelectorAll('.wall-tile'), function (el) { if (el.dataset.wallId === String(albumId)) tile = el; });
      if (tile) tile.style.visibility = 'hidden';
      let targetRect = tile ? tile.getBoundingClientRect() : null;
      if (!targetRect || targetRect.width < 2) {
        const w = 160;
        targetRect = { left: window.innerWidth / 2 - w / 2, top: window.innerHeight / 2 - w / 2, width: w, height: w };
      }
      const landTile = function () {
        if (tile) { tile.style.visibility = ''; }
        dom.inspectLayer.style.visibility = '';
        dom.inspectLayer.classList.remove('is-dismissing', 'is-wall-return', 'is-returning');
        finishReturn();
      };
      if (reduceMotion.matches) { window.setTimeout(landTile, 20); return; }
      const caseEl = els && els.caseEl;
      const album = getAlbum(albumId);
      if (!caseEl || !album) { window.setTimeout(landTile, 20); return; }
      /* 1 · the CD case first turns to its front view (wherever the rig is) */
      dom.inspectLayer.classList.add('is-wall-return');
      dom.inspectLayer.classList.remove('is-instant');
      caseEl.style.setProperty('--irx', '0deg');
      caseEl.style.setProperty('--iry', '0deg');
      caseEl.style.setProperty('--irz', '0deg');
      window.setTimeout(function () {
        if (inspect.albumId !== albumId) {
          dom.inspectLayer.classList.remove('is-wall-return');
          return;
        }
        /* 2 · the front-view case flips over into a flat sleeve and melts into
           the original wall tile; the clone takes over exactly where the case
           stood, so hiding the real rig below is invisible.
           Use the rig's own (un-projected) centre + scale: the inspected case
           sits inside a 2100px perspective, so measuring its projected rect
           would make the clone pop ~1.5% larger at the hand-off. */
        let rx = parseFloat(dom.inspectRig.style.getPropertyValue('--rig-x'));
        let ry = parseFloat(dom.inspectRig.style.getPropertyValue('--rig-y'));
        let rscale = parseFloat(dom.inspectRig.style.getPropertyValue('--rig-scale'));
        const rDx = parseFloat(dom.inspectRig.style.getPropertyValue('--case-dx')) || 0;
        if (!isFinite(rx) || !isFinite(ry) || !isFinite(rscale) || rscale <= 0) {
          const r = caseEl.getBoundingClientRect();
          rx = r.left + r.width / 2; ry = r.top + r.height / 2;
          rscale = clamp(r.width / 340, 0.06, 2.4);
        } else {
          rx += rDx * rscale;
        }
        const origin = { cx: rx, cy: ry, scale: rscale };
        /* a lid that is still closing (is-closing-fast) is handed to the clone */
        const lidEl = dom.inspectRig.querySelector('.insp-lid');
        if (lidEl) {
          const lidCs = getComputedStyle(lidEl).transform;
          if (lidCs && lidCs !== 'none') {
            origin.lid = lidCs;
            origin.lidOpen = lidCs !== 'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, ' + CASE_LID_Z + ', 1)';
          }
        }
        /* the CD in the tray goes with the flying case: hand its exact state to
           the clone, then silence the rig's own tray (its inherited .3s
           visibility transition would otherwise leave a disc ghost behind) */
        const trayWrap = els && els.trayWrap;
        origin.tray = trayWrap ? {
          away: trayWrap.classList.contains('is-away')
        } : null;
        dom.inspectLayer.classList.add('is-returning');
        dom.inspectLayer.style.visibility = 'hidden';
        /* the wall may have scrolled during the 430ms lid turn: re-measure the
           destination tile right before take-off, then flyWallReturn keeps
           tracking it every frame until landing */
        if (tile && tile.isConnected) {
          const fresh = tile.getBoundingClientRect();
          if (fresh.width >= 2 && fresh.height >= 2) targetRect = fresh;
        }
        flyWallReturn(album, origin, targetRect, landTile, tile);
      }, 430);
      return;
    }

    /* shelf */
    state.view = 'shelf';
    dom.app.dataset.view = 'shelf';
    dom.shelfScene.hidden = false;
    dom.wallScene.hidden = true;
    setAppScene('shelf');
    syncTopbarControls();
    layoutShelf();
    const idx = shelfSlots.findIndex(function (s) { return s.id === albumId; });
    const rec = idx >= 0 ? shelfSlots[idx] : null;
    const metric = rec && shelfMetrics && shelfMetrics.slots ? shelfMetrics.slots[idx] : null;
    let targetEl = rec ? rec.el : null;
    if (targetEl) targetEl.style.visibility = 'hidden';
    if (targetEl) targetEl.classList.add('is-ready');
    let targetRect = targetEl ? targetEl.getBoundingClientRect() : null;
    if (!targetRect || targetRect.width < 2) {
      const w = 80;
      targetRect = { left: window.innerWidth / 2 - w / 2, top: window.innerHeight * 0.46, width: w, height: 100 };
    }
    /* the real case flies from the floating rig back into its slot: same model,
       same camera, no ghost of a second box */
    if (targetEl && rec && metric && els && els.caseEl && !reduceMotion.matches) {
      const album = getAlbum(albumId);
      const flightOrigin = album ? (returnOrigin || shelfReturnOrigin(els.caseEl)) : null;
      if (flightOrigin && flyShelfReturn(album, rec, flightOrigin, function () {
        targetEl.style.visibility = '';
        targetEl.classList.add('is-ready');
        dom.inspectLayer.style.visibility = '';
        startShelfSettle();
        finishReturn();
      }, spreadPage)) {
        /* the rig is hidden the instant the clone takes over the case + tray;
           without this the rig's tray disc (visibility transition .3s) ghosts
           at the centre while the case flies home */
        dom.inspectLayer.classList.add('is-returning');
        dom.inspectLayer.style.visibility = 'hidden';
        return;
      }
    }
    const tScale = clamp(((metric && metric.cw) || targetRect.width) / 340, 0.08, 1.2);
    const tx = targetRect.left + targetRect.width / 2;
    const ty = targetRect.top + targetRect.height / 2;
    if (els && els.caseEl) {
      const rx = metric ? metric.rx : -4;
      const ry = metric ? metric.ry : -14;
      const rz = metric ? metric.rz : 0;
      els.caseEl.style.setProperty('--irx', rx.toFixed(2) + 'deg');
      els.caseEl.style.setProperty('--iry', ry.toFixed(2) + 'deg');
      els.caseEl.style.setProperty('--irz', rz.toFixed(2) + 'deg');
    }
    dom.inspectRig.classList.remove('is-instant');
    dom.inspectRig.style.setProperty('--rig-x', tx + 'px');
    dom.inspectRig.style.setProperty('--rig-y', ty + 'px');
    dom.inspectRig.style.setProperty('--rig-scale', String(tScale));
    dom.inspectRig.style.setProperty('--case-dx', '0px');
    const landShelf = function () {
      if (targetEl) {
        targetEl.style.visibility = '';
        targetEl.classList.add('is-ready');
      }
      startShelfSettle();
      finishReturn();
    };
    if (reduceMotion.matches) { window.setTimeout(landShelf, 20); return; }
    window.setTimeout(landShelf, 900);
  }

  function leaveInspect() {
    if (recState.emptyOpen || recState.currentId) { closeRecommendationView(); return; }
    if (scene !== 'inspect' || busy || inspect.locked || packing.active || player.deckActive) return;
    returnCaseToLibraryView(inspect.origin === 'wall' ? 'wall' : 'shelf');
  }

  function removeInspectedAlbum() {
    if (scene !== 'inspect' || !inspect.albumId || busy || inspect.locked || packing.active || player.deckActive) return;
    const id = inspect.albumId;
    const album = getAlbum(id);
    if (!album) return;
    const seed = !!album.isSeed;
    const originView = inspect.origin === 'wall' ? 'wall' : 'shelf';
    const libs = window.EchosLibraries;
    let removedFromLibs = [];
    if (libs && typeof libs.removeAlbumEverywhere === 'function') {
      try { removedFromLibs = libs.removeAlbumEverywhere(album).removedFrom || []; } catch (err) { removedFromLibs = []; }
    }
    busy = true;
    inspect.locked = true;
    if (seed) removedSeeds.add(id);
    else {
      const idx = customAlbums.findIndex(function (a) { return a.id === id; });
      if (idx >= 0) customAlbums.splice(idx, 1);
    }
    buildCatalog();
    saveState();
    dom.inspectLayer.classList.add('is-dismissing');
    window.setTimeout(function () {
      dom.inspectLayer.hidden = true;
      dom.inspectLayer.classList.remove('is-dismissing');
      dom.inspectRigInner.innerHTML = '';
      dom.inspectRig.classList.remove('is-arriving', 'is-dragging');
      clearStageAmbient();
      packing.active = false; packing.step = 0; packing.auto = false; packing.busy = false;
      inspect.albumId = null; inspect.open = false; inspect.locked = false; inspect.origin = 'shelf'; inspect.holdStage = false;
      inspect.page = 0; inspect.selectedDisc = 1;
      busy = false;
      const view = originView === 'wall' || !shelfModeAllowed() ? 'wall' : 'shelf';
      state.view = view;
      dom.app.dataset.view = view;
      dom.shelfScene.hidden = view !== 'shelf';
      dom.wallScene.hidden = view !== 'wall';
      hideHoverCard();
      closeMenus();
      entranceDone = true;
      setAppScene(view);
      syncTopbarControls();
      rebuildShelf(false);
      renderWall();
      updateEmptyStates();
      shelfSlots.forEach(function (s) { s.el.classList.add('is-ready'); });
      if (view === 'shelf') {
        layoutShelf();
        applyParallaxToAll();
      }
      updateEdgePeek();
      document.title = DEFAULT_TITLE;
      showToast('《' + album.name + '》已从唱片架移除', {
        icon: 'trash', actionLabel: '撤销', duration: 8000,
        onAction: function () { undoRemoveAlbum(album, seed, removedFromLibs); }
      });
      announce('Removed ' + album.name + ' from the shelf');
    }, reduceMotion.matches ? 20 : 330);
  }

  function undoRemoveAlbum(album, seed, libIds) {
    if (!album) return;
    if (seed) {
      if (!removedSeeds.has(album.id)) return;
      removedSeeds.delete(album.id);
    } else if (!customAlbums.some(function (a) { return a.id === album.id; })) {
      customAlbums.push(album);
    }
    /* put the membership back where the album was before it was removed */
    const libs = window.EchosLibraries;
    if (libs && typeof libs.addAlbumToLibraries === 'function') {
      const targets = Array.isArray(libIds) && libIds.length
        ? libIds
        : (typeof libs.activeId === 'function' && libs.activeId() ? [libs.activeId()] : []);
      if (targets.length) {
        try { libs.addAlbumToLibraries(album, targets); } catch (err) { /* library storage is best-effort */ }
      }
      if (typeof libs.refresh === 'function') libs.refresh();
    }
    buildCatalog();
    saveState();
    syncTopbarControls();
    rebuildShelf(false);
    renderWall();
    updateEmptyStates();
    shelfSlots.forEach(function (s) { s.el.classList.add('is-ready'); });
    if (scene === 'shelf' && state.view === 'shelf') {
      layoutShelf();
      applyParallaxToAll();
    }
    showToast('《' + album.name + '》已放回唱片架', { icon: 'check' });
    announce('Restored ' + album.name);
  }

  /* ==========================================================================
     AUTHOR'S PICKS — owner recommendations
     ========================================================================== */
  function isRecommendationAdmin() {
    /* The server is the only authority: /api/community/admin verifies the
       trusted NetEase session and returns admin:true solely for the owner.
       Client account fields are never sufficient to open the admin surface. */
    return recState.serverAdmin === true;
  }

  function refreshAdminVerification() {
    const seq = ++recState.adminVerifySeq;
    if (!account || !account.loggedIn) {
      recState.serverAdmin = false;
      syncRecommendationChrome();
      return Promise.resolve(false);
    }
    return recommendApi('/community/admin', { auth: true, timeout: 8000 }).then(function (data) {
      if (seq !== recState.adminVerifySeq) return recState.serverAdmin;
      recState.serverAdmin = !!(data && data.admin === true);
      syncRecommendationChrome();
      return recState.serverAdmin;
    }).catch(function () {
      if (seq !== recState.adminVerifySeq) return recState.serverAdmin;
      recState.serverAdmin = false;
      syncRecommendationChrome();
      return false;
    });
  }

  function recTimeString(value, fallback) {
    const s = String(value == null ? '' : value).trim();
    if (/^\d{2}:\d{2}:\d{2}$/.test(s)) return s;
    if (/^\d{2}:\d{2}$/.test(s)) return s + ':00';
    return fallback == null ? '00:00:00' : fallback;
  }

  function recDateTimeMs(rec) {
    if (!rec) return 0;
    let t = Date.parse(String(rec.recommendedAt || ''));
    if (!isFinite(t) && rec.date) {
      t = Date.parse(String(rec.date) + 'T' + recTimeString(rec.time) + '+08:00');
    }
    return isFinite(t) ? t : 0;
  }

  /* The right-hand panel switches to the selected recommendation's reason only
     while the listener is inside the recommendation flow. The same album opened
     from the shelf or wall keeps its own album description. */
  function recommendationForAlbum(album) {
    if (!album || inspect.origin !== 'recommend' || !recState.currentId) return null;
    const item = recItemById(recState.currentId);
    if (!item || String(item.album.id) !== String(album.id)) return null;
    return item.rec;
  }

  /* All published recommendations for an album, newest first. Used by the liner
     reader, which can show the recommendation history from ordinary playback
     as well as from inside the recommendation flow. */
  function recommendationsForAlbum(album) {
    if (!album) return [];
    const nid = album.neteaseId == null ? '' : String(album.neteaseId);
    const rid = album.id == null ? '' : String(album.id);
    return recState.items.filter(function (item) {
      const a = item && item.album;
      if (!a) return false;
      return (!!nid && String(a.neteaseId) === nid) || (!!rid && String(a.id) === rid);
    }).map(function (item) { return item.rec; }).sort(function (a, b) {
      return recDateTimeMs(b) - recDateTimeMs(a) ||
        (Number(b && b.ordinal) || 0) - (Number(a && a.ordinal) || 0);
    });
  }

  function recOrdinalWord(n) {
    const num = Math.max(1, Math.floor(Number(n) || 1));
    let total = num - 1;
    if (!total) return '';
    const digits = ['', '又', '双', '叒'];
    let out = '';
    while (total >= 4) {
      out += '叕';
      total -= 4;
    }
    return out + digits[total % 4];
  }

  function recAlbumFromRecord(rec) {
    if (!rec || !rec.album) return null;
    const time = recTimeString(rec.time, '00:00:00');
    let recommendedAt = String(rec.recommendedAt || '');
    if (!recommendedAt && rec.date) {
      const parsed = Date.parse(String(rec.date) + 'T' + time + '+08:00');
      if (isFinite(parsed)) recommendedAt = new Date(parsed).toISOString();
    }
    const album = normalizeAlbum(rec.album, {
      isSeed: false,
      id: 'rec-' + String(rec.id),
      neteaseId: String(rec.album.id != null ? rec.album.id : ''),
      catalog: rec.catalogCode || 'ECH-XXX',
      addedAt: Date.parse(rec.createdAt || '') || Date.now()
    });
    if (!album) return null;
    album.recommendation = {
      id: String(rec.id),
      reason: String(rec.reason || ''),
      date: String(rec.date || ''),
      time: time,
      recommendedAt: recommendedAt,
      ordinal: Number(rec.ordinal) || 0,
      note: String(rec.note || ''),
      catalogCode: String(rec.catalogCode || ''),
      published: rec.published !== false,
      createdAt: String(rec.createdAt || ''),
      updatedAt: String(rec.updatedAt || '')
    };
    return registerRecommendationAlbum(album);
  }

  function recItemById(recId) {
    const key = String(recId);
    return recState.items.find(function (item) { return String(item.rec.id) === key; }) || null;
  }

  function recItemByAlbumId(albumId) {
    const key = String(albumId);
    return recState.items.find(function (item) { return String(item.album.id) === key; }) || null;
  }

  async function fetchPublicRecommendations() {
    const data = await recommendApi('/recommendations', { timeout: 15000 });
    const list = data && Array.isArray(data.recommendations) ? data.recommendations : [];
    if (data && data.today) recState.today = String(data.today);
    recState.items = list.map(function (rec) {
      const album = recAlbumFromRecord(rec);
      return album ? { rec: rec, album: album } : null;
    }).filter(Boolean);
    recState.loaded = true;
    return recState.items;
  }

  async function refreshPublicRecommendations() {
    try {
      await fetchPublicRecommendations();
      syncRecommendationChrome();
      if (typeof window.CustomEvent === 'function') {
        try { window.dispatchEvent(new CustomEvent('echos:recommendations')); } catch (err) { /* ignore */ }
      }
    } catch (err) { /* keep the last known list; admin writes still succeeded */ }
  }

  function ensurePublicRecommendations() {
    if (recState.loaded) return Promise.resolve(recState.items);
    if (!recFetchPromise) {
      recFetchPromise = refreshPublicRecommendations().then(function () {
        return recState.items;
      }, function () { return recState.items; }).finally(function () {
        recFetchPromise = null;
      });
    }
    return recFetchPromise;
  }

  async function onRecStarClick() {
    if (recState.loading || busy || searchOpen || loginOpen) return;
    if (scene !== 'shelf' && scene !== 'wall') return;
    recState.loading = true;
    try {
      await fetchPublicRecommendations();
      if (scene !== 'shelf' && scene !== 'wall') return;
      recState.returnScene = scene === 'wall' || !shelfModeAllowed() ? 'wall' : 'shelf';
      if (!recState.items.length) openRecommendationEmpty();
      else openRecommendationById(recState.items[0].rec.id);
    } catch (err) {
      showToast(shortError(err), { icon: 'info', duration: 5200 });
    } finally {
      recState.loading = false;
      syncRecommendationChrome();
    }
  }

  function openRecommendationById(recId) {
    if (busy) return false;
    if (scene !== 'shelf' && scene !== 'wall') return false;
    if (recState.emptyOpen || recState.currentId) return false;
    const item = recItemById(recId);
    if (!item || !item.album) return false;
    recState.currentId = String(item.rec.id);
    recState.noticeDismissed = false;
    recState.railPinnedUntil = 0;
    openInspect(item.album.id, { origin: 'recommend' });
    if (inspect.albumId !== item.album.id) { recState.currentId = ''; return false; }
    syncRecommendationChrome();
    return true;
  }

  function openRecommendationEmpty() {
    if (busy) return;
    recState.emptyOpen = true;
    recState.currentId = '';
    recState.noticeDismissed = false;
    if (player.deckActive) stopPlaybackCore();
    inspect.albumId = null;
    inspect.open = false;
    inspect.locked = false;
    inspect.origin = 'recommend';
    inspect.page = 0; inspect.selectedDisc = 1;
    dom.inspectLayer.hidden = true;
    dom.playerLayer.hidden = true;
    hidePanel();
    dom.recEmptyLayer.hidden = false;
    setAppScene('inspect');
    updateEdgePeek();
  }

  function stopRecParticles() {
    if (recState.particlesRaf) window.cancelAnimationFrame(recState.particlesRaf);
    recState.particlesRaf = 0;
    if (dom.recParticles) {
      try {
        const ctx = dom.recParticles.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, dom.recParticles.width, dom.recParticles.height);
      } catch (err) { /* ignore */ }
      dom.recParticles.hidden = true;
    }
    recState.particles = [];
  }

  function startRecParticles() {
    if (!dom.recParticles || reduceMotion.matches) return;
    stopRecParticles();
    const canvas = dom.recParticles;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = window.innerWidth;
    const H = window.innerHeight;
    canvas.width = Math.max(1, Math.floor(W * dpr));
    canvas.height = Math.max(1, Math.floor(H * dpr));
    canvas.hidden = false;
    const ctx = canvas.getContext('2d');
    if (!ctx) { canvas.hidden = true; return; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const colors = ['#e9b648', '#f4d889', '#e7a45f', '#fff0c2', '#d9c07a'];
    const now = performance.now();
    const list = [];
    for (let i = 0; i < 42; i++) {
      const angle = Math.PI * 2 * (i / 42) + (Math.random() - 0.5) * 0.22;
      const speed = 150 + Math.random() * 250;
      list.push({
        x: W * 0.5 + (Math.random() - 0.5) * 70,
        y: H * 0.54 + (Math.random() - 0.5) * 24,
        vx: Math.cos(angle) * speed * 1.25,
        vy: Math.sin(angle) * speed * 0.85 - 170 - Math.random() * 110,
        r: 2.4 + Math.random() * 3.8,
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 6,
        color: colors[i % colors.length],
        born: now,
        life: 1.5 + Math.random() * 0.9
      });
    }
    recState.particles = list;
    recState.particlesLast = now;
    const drawStar = function (r, color) {
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const rad = i % 2 === 0 ? r : r * 0.45;
        const a = -Math.PI / 2 + i * Math.PI / 5;
        const x = Math.cos(a) * rad;
        const y = Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };
    const tick = function (t) {
      const dt = Math.min(0.034, Math.max(0.001, (t - recState.particlesLast) / 1000 || 0.016));
      recState.particlesLast = t;
      ctx.clearRect(0, 0, W, H);
      let alive = false;
      for (let i = 0; i < recState.particles.length; i++) {
        const p = recState.particles[i];
        const age = (t - p.born) / 1000;
        if (age > p.life) continue;
        alive = true;
        p.vy += 430 * dt;
        p.vx *= 0.996;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        const alpha = Math.max(0, Math.min(1, (p.life - age) / 0.5));
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        drawStar(p.r, p.color);
        ctx.restore();
      }
      if (alive) recState.particlesRaf = window.requestAnimationFrame(tick);
      else {
        recState.particlesRaf = 0;
        ctx.clearRect(0, 0, W, H);
        canvas.hidden = true;
      }
    };
    recState.particlesRaf = window.requestAnimationFrame(tick);
  }

  function dismissRecNotice() {
    if (!recState.currentId || recState.noticeDismissed || !dom.recNotice) return;
    recState.noticeDismissed = true;
    if (dom.recNotice.hidden) return;
    dom.recNotice.classList.add('is-leaving');
    window.setTimeout(function () {
      if (recState.noticeDismissed) dom.recNotice.hidden = true;
      dom.recNotice.classList.remove('is-leaving');
    }, reduceMotion.matches ? 0 : 380);
  }

  function renderRecRailItems() {
    if (!dom.recRailList) return;
    if (!recState.items.length) {
      dom.recRailList.innerHTML = '<p class="rec-rail-none">还没有往期推荐。</p>';
      return;
    }
    dom.recRailList.innerHTML = recState.items.map(function (item) {
      const album = item.album;
      const current = String(item.rec.id) === String(recState.currentId);
      const img = album.cover ? coverUrl(album, 360) : '';
      const ord = Number(item.rec.ordinal) || 0;
      const ordWord = ord > 1 ? recOrdinalWord(ord) : '';
      const when = [item.rec.date, item.rec.time].filter(Boolean).join(' ');
      const ordLong = ord > 1 ? ordWord + '推荐' : '';
      const label = album.name + ' — ' + album.artist +
        (ordLong ? ' · ' + ordLong : '') + (when ? ' · ' + when : '');
      const title = album.name + (when ? ' · ' + when : '') +
        (ordLong ? ' · ' + ordLong : '');
      return '<button class="rec-rail-item' + (current ? ' is-current' : '') + '" type="button" data-rec-id="' + esc(item.rec.id) + '" aria-label="' + esc(label) + '" title="' + esc(title) + '" aria-pressed="' + String(current) + '">' +
        (img ? '<img src="' + esc(img) + '" alt="" loading="lazy" draggable="false" onerror="this.style.opacity=0">' : '') +
        (ordWord ? '<span class="rec-rail-ord" aria-hidden="true">' + esc(ordWord) + '</span>' : '') +
        '</button>';
    }).join('');
  }

  function revealRecRailCurrent() {
    if (!dom.recRailList) return;
    const current = dom.recRailList.querySelector('.rec-rail-item.is-current');
    if (current && current.scrollIntoView) {
      try { current.scrollIntoView({ block: 'nearest' }); } catch (err) { /* ignore */ }
    }
  }

  function syncRecommendationChrome() {
    if (!dom.recStarBtn) return;
    const inRec = !!recState.currentId;
    const empty = recState.emptyOpen;
    const isAdmin = isRecommendationAdmin();
    dom.recStarBtn.classList.toggle('is-active', inRec || empty);
    dom.recStarBtn.setAttribute('aria-pressed', String(inRec || empty));
    if (dom.recEmptyLayer) dom.recEmptyLayer.hidden = !empty;
    if (dom.recAdminGear) dom.recAdminGear.hidden = !isAdmin;
    if (dom.recEmptyAdmin) dom.recEmptyAdmin.hidden = !isAdmin;
    if (!isAdmin && recState.adminOpen) closeRecAdmin();

    const showRail = !!(inRec && (scene === 'playing' || recState.switching));
    if (dom.recRail) {
      if (!showRail) {
        dom.recRail.classList.remove('is-open');
        dom.app.classList.remove('is-rec-rail-open');
        dom.recRail.hidden = true;
        recState.railPinnedUntil = 0;
        window.clearTimeout(recState.railHideTimer);
        recState.railHideTimer = 0;
      } else {
        dom.recRail.hidden = false;
        if (dom.recRailTab) dom.recRailTab.setAttribute('aria-expanded', String(dom.recRail.classList.contains('is-open')));
      }
    }

    if (dom.recNotice) {
      const show = inRec && !recState.noticeDismissed &&
        (scene === 'inspect' || scene === 'playing') &&
        recState.items.length > 0 &&
        String(recState.items[0].rec.id) === String(recState.currentId);
      if (show) {
        dom.recNotice.hidden = false;
        dom.recNotice.classList.remove('is-leaving');
      } else if (!dom.recNotice.classList.contains('is-leaving')) {
        dom.recNotice.hidden = true;
      }
    }

    if (showRail) renderRecRailItems();
    const sceneKey = inRec ? (String(recState.currentId) + '|' + scene) : '';
    if (showRail && sceneKey !== recState.railSceneKey) {
      recState.railSceneKey = sceneKey;
      window.setTimeout(function () { if (recState.currentId) revealRecRailCurrent(); }, 80);
    }
    if (inRec && (scene === 'inspect' || scene === 'playing') && sceneKey !== recState.particlesKey) {
      recState.particlesKey = sceneKey;
      window.setTimeout(function () {
        if (recState.currentId && (scene === 'inspect' || scene === 'playing')) startRecParticles();
      }, 420);
    }
    if (!inRec) {
      recState.railSceneKey = '';
      recState.particlesKey = '';
    }
  }

  function setRecRailOpen(open) {
    if (!dom.recRail) return;
    window.clearTimeout(recState.railHideTimer);
    recState.railHideTimer = 0;
    recState.railPinnedUntil = 0;
    dom.recRail.classList.toggle('is-open', !!open);
    dom.app.classList.toggle('is-rec-rail-open', !!open);
    if (dom.recRailTab) dom.recRailTab.setAttribute('aria-expanded', String(!!open));
    /* Opening/closing the rail changes whether the top bar may peek in. */
    scheduleEdge();
  }

  async function switchRecommendation(recId) {
    if (recState.switching || busy || packing.active || scene !== 'playing' || !player.deckActive) return;
    if (String(recState.currentId) === String(recId)) return;
    const item = recItemById(recId);
    if (!item || !item.album) return;
    recState.switching = true;
    busy = true;
    setRecRailOpen(true);
    try {
      if (player.isPlaying || player.state === 'loading') {
        player.gen++;
        stopTicker();
        stopAudioHard();
        player.isPlaying = false;
      }
      const els = getInspectEls();
      if (els && els.caseEl) els.caseEl.classList.remove('is-open');
      inspect.open = false;

      stopPlaybackCore();
      dom.inspectLayer.classList.remove('is-rec-leaving', 'is-dismissing', 'is-instant', 'is-disc-dragging', 'is-wall-return', 'is-returning');
      dom.playerLayer.classList.remove('is-rec-leaving');
      dom.deck.classList.remove('is-leaving');
      dom.inspectLayer.hidden = true;
      dom.inspectLayer.style.visibility = '';
      dom.inspectRig.classList.remove('is-arriving', 'is-dragging', 'is-drop-target');
      dom.inspectRigInner.innerHTML = '';
      dom.inspectRig.style.removeProperty('--rig-x');
      dom.inspectRig.style.removeProperty('--rig-y');
      dom.inspectRig.style.removeProperty('--rig-scale');
      dom.inspectRig.style.removeProperty('--case-dx');
      dom.inspectRig.style.removeProperty('--disc-x');
      dom.inspectRig.style.removeProperty('--disc-y');
      clearStageAmbient();
      window.clearTimeout(lidTimer);
      lidClosing = false;
      packing.active = false; packing.step = 0; packing.auto = false; packing.busy = false;
      inspect.albumId = null; inspect.open = false; inspect.locked = false; inspect.origin = 'shelf'; inspect.holdStage = false;
      inspect.page = 0; inspect.selectedDisc = 1;
      inspect.rx = -4; inspect.ry = -14; inspect.rz = 0;
      busy = false;
      playFlow++;

      recState.currentId = String(item.rec.id);
      recState.noticeDismissed = false;
      /* openInspect normally only starts from a library scene. Point the scene
         variable at the remembered library view for the one synchronous call;
         openInspect immediately sets the DOM back to 'inspect' and the rail
         remains pinned open while the new case is prepared. */
      scene = recState.returnScene === 'wall' || !shelfModeAllowed() ? 'wall' : 'shelf';
      openInspect(item.album.id, { origin: 'recommend' });
      let tries = 0;
      while (busy && tries < 120) { await wait(30); tries++; }
      if (scene === 'inspect' && inspect.albumId === item.album.id && !busy) {
        await playFromInspect();
      }
    } catch (err) {
      showToast(shortError(err), { icon: 'info', duration: 4800 });
    } finally {
      recState.switching = false;
      syncRecommendationChrome();
    }
  }

  async function closeRecommendationView() {
    if (busy || packing.active || recState.switching) return;
    if (!recState.currentId && !recState.emptyOpen) return;
    const view = shelfModeAllowed() ? (recState.returnScene === 'wall' ? 'wall' : 'shelf') : 'wall';
    if (player.deckActive) {
      dom.deck.classList.add('is-leaving');
      stopPlaybackCore();
    }
    dom.inspectLayer.hidden = true;
    dom.inspectLayer.classList.remove('is-dismissing', 'is-instant', 'is-disc-dragging', 'is-wall-return', 'is-returning', 'is-rec-leaving');
    dom.inspectLayer.style.visibility = '';
    dom.inspectRig.classList.remove('is-arriving', 'is-dragging', 'is-drop-target');
    dom.inspectRigInner.innerHTML = '';
    dom.inspectRig.style.removeProperty('--rig-x');
    dom.inspectRig.style.removeProperty('--rig-y');
    dom.inspectRig.style.removeProperty('--rig-scale');
    dom.inspectRig.style.removeProperty('--case-dx');
    dom.inspectRig.style.removeProperty('--disc-x');
    dom.inspectRig.style.removeProperty('--disc-y');
    clearStageAmbient();
    window.clearTimeout(lidTimer);
    lidClosing = false;
    window.clearTimeout(recState.railHideTimer);
    recState.railHideTimer = 0;
    recState.railPinnedUntil = 0;
    packing.active = false; packing.step = 0; packing.auto = false; packing.busy = false;
    inspect.albumId = null; inspect.open = false; inspect.locked = false; inspect.origin = 'shelf'; inspect.holdStage = false;
    inspect.page = 0; inspect.selectedDisc = 1;
    inspect.rx = -4; inspect.ry = -14; inspect.rz = 0;
    busy = false;
    playFlow++;
    dom.deck.classList.remove('is-leaving');
    recState.currentId = '';
    recState.emptyOpen = false;
    recState.noticeDismissed = false;
    recState.switching = false;
    recState.railSceneKey = '';
    recState.particlesKey = '';
    stopRecParticles();
    dom.recEmptyLayer.hidden = true;
    dom.recRail.hidden = true;
    dom.recRail.classList.remove('is-open');
    dom.recNotice.hidden = true;
    dom.recNotice.classList.remove('is-leaving');
    closeRecAdmin();
    state.view = view;
    dom.app.dataset.view = view;
    dom.shelfScene.hidden = view !== 'shelf';
    dom.wallScene.hidden = view !== 'wall';
    closeMenus();
    hideHoverCard();
    entranceDone = true;
    setAppScene(view);
    syncTopbarControls();
    rebuildShelf(false);
    if (view === 'wall') renderWall();
    updateEmptyStates();
    shelfSlots.forEach(function (s) { s.el.classList.add('is-ready'); });
    if (view === 'shelf') {
      layoutShelf();
      applyParallaxToAll();
    }
    updateEdgePeek();
    document.title = DEFAULT_TITLE;
    syncRecommendationChrome();
    announce('已回到唱片架');
  }

  async function addRecommendationToLibrary(albumId) {
    if (addBusy) return;
    const album = getAlbum(albumId);
    if (!album) return;
    const libs = libsApi();
    const neteaseId = String(album.neteaseId || album.id);
    const seed = findSeedByNeteaseId(neteaseId);
    const existing = seed || customAlbums.find(function (a) {
      return a.id === 'ne' + neteaseId || a.neteaseId === neteaseId;
    }) || null;
    if (existing) {
      const libsNow = window.EchosLibraries;
      const already = (libsNow && typeof libsNow.isInActiveLibrary === 'function')
        ? !!libsNow.isInActiveLibrary(existing)
        : isResultInLibrary({ id: neteaseId });
      if (already) {
        showToast('《' + existing.name + '》已经在唱片架上了', { icon: 'info' });
        return;
      }
    }

    addBusy = true;
    let targets = null;
    try {
      if (libs) {
        targets = await libs.pickTargets(existing || {
          id: 'ne' + neteaseId, neteaseId: neteaseId,
          name: album.name || album.title || '', artist: album.artist || ''
        });
        if (targets == null) return;             // cancelled in the picker
        if (!targets.length) {
          showToast('《' + (existing ? existing.name : album.name) + '》已经在所有唱片库里了', { icon: 'info' });
          return;
        }
      }
      const wasRemovedSeed = !!(seed && removedSeeds.has(seed.id));
      if (seed && wasRemovedSeed) removedSeeds.delete(seed.id);
      let targetAlbum = existing;
      let created = false;
      if (!targetAlbum) {
        const data = await apiGet('/api/netease/album/' + encodeURIComponent(neteaseId), { timeout: 15000 });
        const detail = data && data.album ? data.album : null;
        if (!detail) throw new Error('The album details could not be read.');
        const merged = Object.assign({}, album, detail);
        let palette = album.palette || null;
        if (merged.cover && PAL && typeof PAL.extractFromUrl === 'function') {
          try { palette = await PAL.extractFromUrl(proxiedCover(merged.cover, 600), 5500); } catch (err) { palette = null; }
        }
        if (palette) merged.palette = palette;
        const fresh = normalizeAlbum(merged, {
          isSeed: false, id: 'ne' + neteaseId, neteaseId: neteaseId,
          catalog: nextCatalogCode(), addedAt: Date.now()
        });
        if (!fresh || !fresh.tracks.length) throw new Error('The album could not be added.');
        customAlbums.push(fresh);
        targetAlbum = fresh;
        created = true;
      }
      let addedIds = [];
      if (libs && targets) {
        addedIds = libs.addAlbumToLibraries(targetAlbum, targets).added;
        if (!addedIds.length) {
          if (wasRemovedSeed && seed) removedSeeds.add(seed.id);
          if (created) {
            const idx = customAlbums.lastIndexOf(targetAlbum);
            if (idx >= 0) customAlbums.splice(idx, 1);
          }
          saveState();
          showToast('《' + targetAlbum.name + '》已经在这些唱片库里了', { icon: 'info' });
          return;
        }
      }
      refreshLibraryAfterChange();
      addedToast(targetAlbum, addedIds, { closeRec: true, restore: wasRemovedSeed });
      recordAlbumAdded(targetAlbum);
      updateDockVisibility();
      syncRecLibraryButton();
    } catch (err) {
      showToast(shortError(err), { icon: 'info', duration: 4800 });
    } finally {
      addBusy = false;
    }
  }

  function recLibraryAlbum() {
    if (scene !== 'playing' || inspect.origin !== 'recommend') return null;
    if (!recState.currentId || !player.albumId) return null;
    const item = recItemByAlbumId(player.albumId);
    if (!item || String(item.rec.id) !== String(recState.currentId)) return null;
    return getAlbum(player.albumId);
  }

  function syncRecLibraryButton() {
    const btn = dom.recLibraryBtn;
    if (!btn) return;
    const album = recLibraryAlbum();
    if (!album) {
      btn.hidden = true;
      btn.disabled = true;
      return;
    }
    const libs = window.EchosLibraries;
    const inLibrary = (libs && typeof libs.isInActiveLibrary === 'function')
      ? !!libs.isInActiveLibrary({ id: album.neteaseId, neteaseId: album.neteaseId })
      : isResultInLibrary({ id: album.neteaseId });
    btn.hidden = false;
    btn.disabled = inLibrary || addBusy;
    btn.classList.toggle('is-added', inLibrary);
    btn.setAttribute('aria-label', inLibrary ? 'Already in library' : 'Add to library');
    if (dom.recLibraryBtnLabel) dom.recLibraryBtnLabel.textContent = inLibrary ? 'In library' : 'Add to library';
  }

  function onRecLibraryClick() {
    const album = recLibraryAlbum();
    if (album) addRecommendationToLibrary(album.id);
  }

  /* ---------- admin: recommendation list + edit form ---------- */
  function recAdminError(message) {
    if (!dom.recFormError) return;
    dom.recFormError.textContent = message || '';
    dom.recFormError.hidden = !message;
  }

  function recCoverOfAlbum(album, size) {
    const cover = album && album.cover ? String(album.cover) : '';
    if (!cover) return '';
    return proxiedCover(cover, size || 300);
  }

  function recFormAlbumPayload(album) {
    return {
      id: String(album.id != null ? album.id : ''),
      name: String(album.name || ''),
      artist: String(album.artist || ''),
      cover: String(album.cover || ''),
      year: Number(album.year || album.releaseYear) || null,
      releaseDate: String(album.releaseDate || ''),
      company: String(album.company || ''),
      description: String(album.description || ''),
      tracks: (album.tracks || []).map(function (t, i) {
        t = t || {};
        return {
          id: String(t.id != null ? t.id : ''),
          disc: Math.max(1, Number(t.disc) || 1),
          no: Number(t.no) > 0 ? Number(t.no) : i + 1,
          name: String(t.name || t.title || '未知曲目'),
          artist: String(t.artist || ''),
          durationMs: Math.max(0, Number(t.durationMs) || 0)
        };
      })
    };
  }

  function renderRecAdminGrid() {
    if (!dom.recAdminGrid) return;
    const items = recState.adminItems || [];
    let html = '<button class="rec-admin-add" type="button" data-rec-add aria-label="添加推荐" title="添加推荐">+</button>';
    items.forEach(function (rec) {
      const album = rec.album || {};
      const img = recCoverOfAlbum(album, 360);
      const future = !rec.published;
      html += '<div class="rec-admin-tile' + (future ? ' is-future' : '') + '" data-rec-id="' + esc(rec.id) + '">' +
        (img ? '<img src="' + esc(img) + '" alt="" loading="lazy" draggable="false" onerror="this.style.opacity=0">' : '') +
        '<div class="rec-admin-hover">' +
          '<button class="rec-admin-action" type="button" data-rec-edit="' + esc(rec.id) + '" aria-label="修改推荐" title="修改">' +
            '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 19.5h4l10-10-4-4-10 10v4Z"/><path d="m13 7 4 4"/></svg>' +
          '</button>' +
          '<button class="rec-admin-action rec-admin-action--del" type="button" data-rec-del="' + esc(rec.id) + '" aria-label="删除推荐" title="删除">' + ICON.trash + '</button>' +
        '</div>' +
        '<span class="rec-admin-date">' + esc((rec.date || '') + (rec.time ? ' ' + rec.time : '')) + '</span>' +
      '</div>';
    });
    if (!items.length) html += '<p class="rec-admin-empty">还没有推荐。点左上角的加号添加第一张。</p>';
    dom.recAdminGrid.innerHTML = html;
  }

  async function loadAdminRecommendations() {
    if (!dom.recAdminGrid) return;
    dom.recAdminGrid.innerHTML = '<p class="rec-admin-empty">正在读取推荐…</p>';
    try {
      const data = await recommendApi('/recommendations/admin', { auth: true, timeout: 15000 });
      if (!recState.adminOpen) return;
      recState.adminItems = data && Array.isArray(data.recommendations) ? data.recommendations : [];
      if (data && data.today) recState.today = String(data.today);
      renderRecAdminGrid();
    } catch (err) {
      if (dom.recAdminGrid) dom.recAdminGrid.innerHTML = '<p class="rec-admin-empty">' + esc(shortError(err)) + '</p>';
    }
  }

  function openRecAdmin() {
    if (!isRecommendationAdmin() || recState.adminOpen) return;
    recState.adminOpen = true;
    dom.recAdminLayer.hidden = false;
    dom.recAdminList.hidden = false;
    dom.recForm.hidden = true;
    renderRecAdminGrid();
    loadAdminRecommendations();
    window.setTimeout(function () {
      if (dom.recAdminLayer && !dom.recAdminLayer.hidden) {
        const closeBtn = dom.recAdminLayer.querySelector('.rec-admin-close');
        if (closeBtn) try { closeBtn.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
      }
    }, 40);
  }

  function closeRecAdmin() {
    if (!recState.adminOpen) { if (dom.recAdminLayer) dom.recAdminLayer.hidden = true; return; }
    recState.adminOpen = false;
    if (dom.recAdminLayer) dom.recAdminLayer.hidden = true;
    if (dom.recForm) dom.recForm.hidden = true;
    if (dom.recAdminList) dom.recAdminList.hidden = false;
    recAdminError('');
  }

  function trapRecAdminFocus(e) {
    if (!dom.recAdminLayer) return;
    const focusables = Array.prototype.slice.call(
      dom.recAdminLayer.querySelectorAll('button:not([hidden]):not(:disabled), input:not([hidden]), textarea:not([hidden]), [tabindex]:not([tabindex="-1"])')
    ).filter(function (el) { return el.offsetParent !== null; });
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  function renderRecFormPicked(album) {
    if (!dom.recFormPicked) return;
    if (!album) {
      dom.recFormPicked.hidden = true;
      dom.recFormPicked.innerHTML = '';
      return;
    }
    const img = recCoverOfAlbum(album, 180);
    const meta = [album.artist || '', album.year || album.releaseYear || ''].filter(Boolean).join(' · ');
    dom.recFormPicked.hidden = false;
    dom.recFormPicked.innerHTML = (img ? '<img src="' + esc(img) + '" alt="" draggable="false">' : '') +
      '<div class="rec-form-picked-copy"><strong>' + esc(album.name || '未命名专辑') + '</strong><span>' + esc(meta) + '</span></div>' +
      '<button class="rec-form-picked-clear" type="button" data-rec-form-clear aria-label="清除所选专辑">×</button>';
  }

  function renderRecFormResults(albums) {
    if (!dom.recFormResults) return;
    if (!albums.length) {
      dom.recFormResults.hidden = false;
      dom.recFormResults.innerHTML = '<div class="rec-form-result-empty">没有找到专辑，换个关键词试试。</div>';
      return;
    }
    dom.recFormResults.hidden = false;
    dom.recFormResults.innerHTML = albums.map(function (a) {
      const img = recCoverOfAlbum(a, 120);
      return '<button class="rec-form-result" type="button" data-rec-album="' + esc(a.id) + '">' +
        (img ? '<img src="' + esc(img) + '" alt="" draggable="false">' : '') +
        '<span><strong>' + esc(a.name || '未知专辑') + '</strong><em>' + esc(a.artist || '') + (a.year ? ' · ' + esc(a.year) : '') + '</em></span>' +
      '</button>';
    }).join('');
  }

  function beijingNowParts() {
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    const iso = d.toISOString();
    return { date: iso.slice(0, 10), time: iso.slice(11, 19) };
  }

  function openRecForm(mode, recId) {
    if (!isRecommendationAdmin()) return;
    recState.formMode = mode === 'edit' ? 'edit' : 'add';
    recState.formId = recState.formMode === 'edit' ? String(recId) : '';
    recState.formAlbum = null;
    recState.formResults = [];
    recState.searchSeq++;
    if (dom.recForm) dom.recForm.reset();
    recAdminError('');
    if (dom.recFormResults) { dom.recFormResults.hidden = true; dom.recFormResults.innerHTML = ''; }
    renderRecFormPicked(null);
    if (dom.recFormTitle) dom.recFormTitle.textContent = recState.formMode === 'edit' ? '修改推荐' : '添加推荐';
    if (dom.recFormSubmit) dom.recFormSubmit.textContent = recState.formMode === 'edit' ? '保存修改' : '确定添加推荐';
    const nowBeijing = beijingNowParts();
    if (dom.recFormDate) dom.recFormDate.value = recState.today || nowBeijing.date;
    if (dom.recFormTime) dom.recFormTime.value = nowBeijing.time;
    if (dom.recAdminList) dom.recAdminList.hidden = true;
    if (dom.recForm) dom.recForm.hidden = false;
    if (recState.formMode === 'edit') {
      const rec = (recState.adminItems || []).find(function (r) { return String(r.id) === recState.formId; });
      if (rec) {
        recState.formAlbum = rec.album || null;
        if (dom.recFormReason) dom.recFormReason.value = rec.reason || '';
        if (dom.recFormDate) dom.recFormDate.value = rec.date || '';
        if (dom.recFormTime) dom.recFormTime.value = recTimeString(rec.time, '00:00:00');
        if (dom.recFormCatalog) dom.recFormCatalog.value = rec.catalogCode || '';
        if (dom.recFormNote) dom.recFormNote.value = rec.note || '';
        renderRecFormPicked(rec.album);
      }
    }
    if (dom.recFormSearch) window.setTimeout(function () { if (dom.recFormSearch) dom.recFormSearch.focus({ preventScroll: true }); }, 60);
  }

  async function loadRecFormAlbum(albumId) {
    const seq = ++recState.searchSeq;
    recState.formAlbum = null;
    if (dom.recFormResults) dom.recFormResults.hidden = true;
    if (dom.recFormPicked) {
      dom.recFormPicked.hidden = false;
      dom.recFormPicked.innerHTML = '<div class="rec-form-picked-copy"><strong>正在读取专辑…</strong></div>';
    }
    try {
      const data = await apiGet('/api/netease/album/' + encodeURIComponent(albumId), { timeout: 15000 });
      if (seq !== recState.searchSeq) return;
      const album = data && data.album ? data.album : null;
      if (!album) throw new Error('这张专辑的信息读取失败。');
      recState.formAlbum = album;
      renderRecFormPicked(album);
      recAdminError('');
    } catch (err) {
      if (seq !== recState.searchSeq) return;
      recState.formAlbum = null;
      renderRecFormPicked(null);
      recAdminError(shortError(err));
    }
  }

  async function searchRecForm() {
    if (!dom.recFormSearch) return;
    const q = dom.recFormSearch.value.trim();
    if (!q) { if (dom.recFormResults) { dom.recFormResults.hidden = false; dom.recFormResults.innerHTML = '<div class="rec-form-result-empty">请输入专辑名称。</div>'; } return; }
    const seq = ++recState.searchSeq;
    if (dom.recFormResults) {
      dom.recFormResults.hidden = false;
      dom.recFormResults.innerHTML = '<div class="rec-form-result-empty">正在查找…</div>';
    }
    if (dom.recFormSearchBtn) dom.recFormSearchBtn.disabled = true;
    try {
      const data = await apiGet('/api/netease/search?q=' + encodeURIComponent(q) + '&limit=8', { timeout: 15000 });
      if (seq !== recState.searchSeq) return;
      const albums = data && Array.isArray(data.albums) ? data.albums : [];
      recState.formResults = albums;
      renderRecFormResults(albums);
    } catch (err) {
      if (seq !== recState.searchSeq) return;
      if (dom.recFormResults) {
        dom.recFormResults.hidden = false;
        dom.recFormResults.innerHTML = '<div class="rec-form-result-empty">' + esc(shortError(err)) + '</div>';
      }
    } finally {
      if (seq === recState.searchSeq && dom.recFormSearchBtn) dom.recFormSearchBtn.disabled = false;
    }
  }

  async function saveRecForm() {
    if (recState.formBusy || !isRecommendationAdmin()) return;
    const album = recState.formAlbum;
    const reason = dom.recFormReason ? dom.recFormReason.value.trim() : '';
    const date = dom.recFormDate ? dom.recFormDate.value : '';
    const time = recTimeString(dom.recFormTime ? dom.recFormTime.value : '', '');
    const note = dom.recFormNote ? dom.recFormNote.value.trim() : '';
    const catalogCode = dom.recFormCatalog ? dom.recFormCatalog.value.trim() : '';
    if (!album || !Array.isArray(album.tracks) || !album.tracks.length) { recAdminError('请选择一张有效的专辑。'); return; }
    if (!reason) { recAdminError('请填写推荐理由。'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { recAdminError('请选择推荐日期。'); return; }
    if (!/^\d{2}:\d{2}:\d{2}$/.test(time)) { recAdminError('请选择推荐时间（北京时间，精确到秒）。'); return; }
    if (catalogCode && catalogCode.length > 60) { recAdminError('自定义编号太长了。'); return; }
    recState.formBusy = true;
    recAdminError('');
    if (dom.recFormSubmit) { dom.recFormSubmit.disabled = true; dom.recFormSubmit.textContent = '正在保存…'; }
    try {
      const body = { album: recFormAlbumPayload(album), reason: reason, date: date, time: time, note: note, catalogCode: catalogCode };
      if (recState.formMode === 'edit') {
        await recommendApi('/recommendations/' + encodeURIComponent(recState.formId), { method: 'PUT', auth: true, body: body, timeout: 20000 });
      } else {
        await recommendApi('/recommendations', { method: 'POST', auth: true, body: body, timeout: 20000 });
      }
      recState.adminOpen = true;
      await loadAdminRecommendations();
      if (dom.recForm) dom.recForm.hidden = true;
      if (dom.recAdminList) dom.recAdminList.hidden = false;
      await refreshPublicRecommendations();
      showToast(recState.formMode === 'edit' ? '推荐已更新' : '推荐已添加', { icon: 'check' });
    } catch (err) {
      recAdminError(shortError(err));
    } finally {
      recState.formBusy = false;
      if (dom.recFormSubmit) {
        dom.recFormSubmit.disabled = false;
        dom.recFormSubmit.textContent = recState.formMode === 'edit' ? '保存修改' : '确定添加推荐';
      }
    }
  }

  const confirmState = { open: false, resolve: null, lastFocus: null, layer: null };

  function ensureConfirmLayer() {
    if (confirmState.layer) return confirmState.layer;
    const layer = document.createElement('div');
    layer.className = 'confirm-layer';
    layer.hidden = true;
    layer.innerHTML =
      '<div class="confirm-backdrop" data-confirm-cancel></div>' +
      '<div class="confirm-panel" role="dialog" aria-modal="true" aria-labelledby="confirmTitle" aria-describedby="confirmMessage">' +
        '<span class="confirm-kicker" data-confirm-kicker>RECOMMENDATION</span>' +
        '<h2 class="confirm-title" id="confirmTitle" data-confirm-title>删除这条推荐？</h2>' +
        '<p class="confirm-message" id="confirmMessage" data-confirm-message></p>' +
        '<div class="confirm-actions">' +
          '<button class="confirm-btn confirm-btn--ghost" type="button" data-confirm-cancel>取消</button>' +
          '<button class="confirm-btn confirm-btn--danger" type="button" data-confirm-ok>确认删除</button>' +
        '</div>' +
      '</div>';
    layer.addEventListener('click', function (e) {
      if (!e.target.closest) return;
      if (e.target.closest('[data-confirm-ok]')) { settleConfirm(true); return; }
      if (e.target.closest('[data-confirm-cancel]')) settleConfirm(false);
    });
    document.body.appendChild(layer);
    confirmState.layer = layer;
    return layer;
  }

  function openConfirmDialog(opts) {
    const o = opts || {};
    if (confirmState.open) settleConfirm(false);
    const layer = ensureConfirmLayer();
    const lastFocus = document.activeElement;
    layer.querySelector('[data-confirm-kicker]').textContent = o.kicker || 'ECHOS';
    layer.querySelector('[data-confirm-title]').textContent = o.title || '确定继续？';
    layer.querySelector('[data-confirm-message]').textContent = o.message || '';
    const okBtn = layer.querySelector('[data-confirm-ok]');
    const cancelBtn = layer.querySelector('[data-confirm-cancel]:not(.confirm-backdrop)');
    okBtn.textContent = o.confirmLabel || '确认';
    cancelBtn.textContent = o.cancelLabel || '取消';
    layer.hidden = false;
    confirmState.open = true;
    confirmState.lastFocus = lastFocus;
    requestAnimationFrame(function () { if (layer && !layer.hidden) layer.classList.add('is-visible'); });
    try { cancelBtn.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
    return new Promise(function (resolve) { confirmState.resolve = resolve; });
  }

  function settleConfirm(result) {
    if (!confirmState.open) return;
    const layer = confirmState.layer;
    const resolve = confirmState.resolve;
    const lastFocus = confirmState.lastFocus;
    confirmState.open = false;
    confirmState.resolve = null;
    confirmState.lastFocus = null;
    if (layer) {
      layer.classList.remove('is-visible');
      layer.hidden = true;
    }
    if (lastFocus && lastFocus.isConnected && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
    }
    if (resolve) resolve(!!result);
  }

  function trapConfirmFocus(e) {
    const layer = confirmState.layer;
    if (!layer) return;
    const btns = Array.prototype.slice.call(layer.querySelectorAll('button:not(:disabled)'));
    if (!btns.length) return;
    const first = btns[0];
    const last = btns[btns.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  async function deleteRecommendation(recId) {
    if (!isRecommendationAdmin() || recState.formBusy) return;
    const rec = (recState.adminItems || []).find(function (r) { return String(r.id) === String(recId); });
    const albumName = rec && rec.album && rec.album.name ? String(rec.album.name) : '';
    const confirmed = await openConfirmDialog({
      kicker: 'RECOMMENDATION',
      title: '删除这条推荐？',
      message: '删除后，这条推荐会从推荐管理中移除，且无法恢复。' + (albumName ? '（' + albumName + '）' : ''),
      confirmLabel: '确认删除',
      cancelLabel: '取消'
    });
    if (!confirmed) return;
    try {
      await recommendApi('/recommendations/' + encodeURIComponent(recId), { method: 'DELETE', auth: true, timeout: 15000 });
      showToast('推荐已删除', { icon: 'check' });
      await loadAdminRecommendations();
      await refreshPublicRecommendations();
    } catch (err) {
      showToast(shortError(err), { icon: 'info', duration: 4800 });
    }
  }

  window.Echos.recommendationFor = recommendationForAlbum;
  window.Echos.recommendationsFor = recommendationsForAlbum;
  window.Echos.ensureRecommendations = ensurePublicRecommendations;
  window.Echos.refreshRecommendations = refreshPublicRecommendations;
  window.Echos.recOrdinalWord = recOrdinalWord;
  window.Echos.searchLibraryAlbums = searchLibraryAlbums;
  window.Echos.libraryAddAlbumFromSearch = libraryAddAlbumFromSearch;

  /* ---------- dock + panel + deck wiring helpers (bound in Part 4) ---------- */
  function onDockClick(e) {
    const btn = e.target.closest ? e.target.closest('[data-dock-action]') : null;
    if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return;
    const act = btn.dataset.dockAction;
    if (act === 'open-lid') openInspectLid();
    else if (act === 'play') playFromInspect();
    else if (act === 'back') leaveInspect();
    else if (act === 'remove') removeInspectedAlbum();
    else if (act === 'add') addRecommendationToLibrary(inspect.albumId);
  }
  function onPanelTrackClick(e) {
    const btn = e.target.closest ? e.target.closest('[data-track-index]') : null;
    if (!btn || scene !== 'playing' || packing.active || busy || player.state === 'loading' || !player.discOnDeck) return;
    const idx = Number(btn.dataset.trackIndex);
    if (!isFinite(idx)) return;
    if (idx === player.trackIndex) { togglePlayPause(); return; }
    const album = getAlbum(player.albumId);
    if (album && isMultiDiscAlbum(album) && discOfTrackIndex(album, idx) !== currentDeckDiscNumber(album)) {
      swapDiscOnDeck(discOfTrackIndex(album, idx), idx, { auto: false });
      return;
    }
    switchTrack(idx, { auto: false });
  }
  function progressRatioFromEvent(e) {
    const r = dom.progress.getBoundingClientRect();
    return clamp((e.clientX - r.left) / Math.max(1, r.width), 0, 1);
  }
  function previewProgress(t) {
    updateProgressUI(t, plainDuration());
  }
  function onProgressPointerDown(e) {
    if (scene !== 'playing' || packing.active || !player.albumId || !player.discOnDeck || player.state === 'loading' || player.state === 'none') return;
    if (e.button != null && e.button !== 0) return;
    draggingProgress = true;
    dom.progress.classList.add('is-dragging');
    pendingSeek = progressRatioFromEvent(e) * plainDuration();
    previewProgress(pendingSeek);
    window.addEventListener('pointermove', onProgressPointerMove);
    window.addEventListener('pointerup', onProgressPointerUp);
    window.addEventListener('pointercancel', onProgressPointerUp);
    e.preventDefault();
  }
  function onProgressPointerMove(e) {
    if (!draggingProgress) return;
    pendingSeek = progressRatioFromEvent(e) * plainDuration();
    previewProgress(pendingSeek);
  }
  function onProgressPointerUp() {
    if (!draggingProgress) return;
    draggingProgress = false;
    dom.progress.classList.remove('is-dragging');
    window.removeEventListener('pointermove', onProgressPointerMove);
    window.removeEventListener('pointerup', onProgressPointerUp);
    window.removeEventListener('pointercancel', onProgressPointerUp);
    seekTo(pendingSeek);
  }
  function onProgressKeyDown(e) {
    if (scene !== 'playing' || packing.active || !player.albumId || !player.discOnDeck || player.state === 'loading' || player.state === 'none') return;
    const dur = plainDuration();
    let t = elapsedNow();
    if (e.key === 'ArrowLeft') t -= e.shiftKey ? 15 : 5;
    else if (e.key === 'ArrowRight') t += e.shiftKey ? 15 : 5;
    else if (e.key === 'Home') t = 0;
    else if (e.key === 'End') t = Math.max(0, dur - 0.5);
    else return;
    e.preventDefault();
    e.stopPropagation();
    seekTo(t);
    announce(fmtTime(t) + ' of ' + fmtTime(dur));
  }

  /* ==========================================================================
     PART 4 — SEARCH, ADDING, EVENT WIRING, BOOT
     ========================================================================== */
  const SEARCH_HINT = 'Search NetEase for an album, or paste an album link.';
  let eventsBound = false;
  let bootStarted = false;

  function isEditableTarget(target) {
    if (!target || !target.tagName) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!target.isContentEditable;
  }

  /* ---------- theme + sound settings ---------- */
  function toggleTheme() {
    applyTheme(state.theme === 'night' ? 'day' : 'night', { announce: true });
  }

  function setVolume(value, opts) {
    const v = clamp(Number(value) || 0, 0, 1);
    state.volume = v;
    if (v > 0) {
      lastVolume = v;
      state.muted = false;
    }
    applyAudioSettings();
    saveState();
    if (!opts || !opts.silent) announce('Volume ' + Math.round(v * 100) + '%');
  }

  function toggleMute() {
    if (state.muted) {
      state.muted = false;
      if (!(state.volume > 0)) state.volume = lastVolume > 0 ? lastVolume : 0.8;
    } else {
      if (state.volume > 0) lastVolume = state.volume;
      state.muted = true;
    }
    applyAudioSettings();
    saveState();
    announce(state.muted ? 'Muted' : 'Sound on');
  }

  /* ==========================================================================
     SEARCH OVERLAY
     ========================================================================== */
  function setSearchStatus(kind, text, action) {
    if (!dom.searchStatus || !dom.searchStatusText) return;
    dom.searchStatus.classList.toggle('is-loading', kind === 'loading');
    dom.searchStatus.classList.toggle('is-error', kind === 'error');
    Array.prototype.forEach.call(dom.searchStatus.querySelectorAll('.status-action'), function (el) { el.remove(); });
    dom.searchStatusText.textContent = text || '';
    if (action && action.label) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'status-action';
      btn.textContent = action.label;
      btn.addEventListener('click', action.onClick);
      dom.searchStatus.appendChild(btn);
    }
  }

  function setSearchBusy(loading) {
    if (dom.searchSubmit) {
      dom.searchSubmit.classList.toggle('is-loading', !!loading);
      dom.searchSubmit.setAttribute('aria-busy', loading ? 'true' : 'false');
    }
    if (dom.searchSubmitText) dom.searchSubmitText.textContent = loading ? 'Searching' : 'Search';
  }

  function cancelPendingSearch() {
    if (searchAc) {
      try { searchAc.abort(); } catch (err) { /* ignore */ }
      searchAc = null;
      searchSeq++;
      setSearchBusy(false);
      if (dom.searchStatus && dom.searchStatus.classList.contains('is-loading')) {
        dom.searchResults.innerHTML = '';
        setSearchStatus('idle', SEARCH_HINT);
      }
    }
  }

  function searchFocusables() {
    if (!dom.searchPanel) return [];
    return $$('button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])', dom.searchPanel)
      .filter(function (el) { return !!el.getClientRects().length; });
  }

  function trapSearchFocus(e) {
    const list = searchFocusables();
    if (!list.length) return;
    const first = list[0];
    const last = list[list.length - 1];
    const active = document.activeElement;
    if (!dom.searchPanel.contains(active)) {
      e.preventDefault();
      first.focus();
      return;
    }
    if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  }

  /* ---- search history (batch 6): persisted in core.js SEARCH_HISTORY_KEY ---- */
  const SEARCH_HISTORY_MAX = 10;
  const SEARCH_HISTORY_MAX_LEN = 80;
  const SEARCH_HISTORY_DISPLAY_MAX = 50;
  let searchHistory = loadSearchHistory();
  let searchPresetsHidden = false;
  let searchSuggestAnimSeq = 0;
  let searchSuggestTimer = 0;
  let searchSuggestOnEnd = null;

  function searchPresetsHiddenKey() {
    try {
      const keys = window.Echos && window.Echos.keys;
      if (keys && keys.SEARCH_PRESETS_HIDDEN_KEY) return keys.SEARCH_PRESETS_HIDDEN_KEY;
    } catch (err) { /* ignore */ }
    return 'echos.v2.searchPresetsHidden';
  }

  function loadSearchPresetsHidden() {
    try { return window.localStorage.getItem(searchPresetsHiddenKey()) === '1'; } catch (err) { return false; }
  }

  function saveSearchPresetsHidden(hidden) {
    try {
      const key = searchPresetsHiddenKey();
      if (hidden) window.localStorage.setItem(key, '1'); else window.localStorage.removeItem(key);
    } catch (err) { /* storage unavailable: keep the in-memory flag */ }
  }

  function loadSearchHistory() {
    const out = [];
    try {
      const raw = window.localStorage.getItem(SEARCH_HISTORY_KEY);
      if (!raw) return out;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return out;
      parsed.forEach(function (item) {
        if (typeof item !== 'string') return;
        const q = item.trim().slice(0, SEARCH_HISTORY_MAX_LEN);
        if (!q || out.indexOf(q) >= 0) return;
        if (out.length < SEARCH_HISTORY_MAX) out.push(q);
      });
    } catch (err) { return out; }
    return out;
  }

  function saveSearchHistory() {
    try {
      if (!searchHistory.length) window.localStorage.removeItem(SEARCH_HISTORY_KEY);
      else window.localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(searchHistory));
    } catch (err) { /* storage unavailable: keep the in-memory list */ }
  }

  function searchSuggestHasItems() {
    return searchHistory.length > 0 || !searchPresetsHidden;
  }

  /* v1.1.3: a history pill shows at most 50 characters (code points, so an
     emoji is never split) followed by three ASCII dots; the full query stays
     in data-q and still runs when the pill is clicked. */
  function searchHistoryLabel(q) {
    const chars = Array.from(String(q == null ? '' : q));
    return chars.length > SEARCH_HISTORY_DISPLAY_MAX
      ? chars.slice(0, SEARCH_HISTORY_DISPLAY_MAX).join('') + '...'
      : chars.join('');
  }

  function renderSearchSuggest() {
    const el = dom.searchSuggest;
    if (!el) return;
    const old = el.querySelectorAll('.search-history-item');
    for (let i = 0; i < old.length; i++) old[i].remove();
    /* v1.1.3: history sits inline directly before the first preset; there is no
       separate history row / row-breaking gap any more. */
    const anchor = el.querySelector('.search-suggest-preset');
    searchHistory.forEach(function (q) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'search-history-item';
      btn.dataset.q = q;
      const label = searchHistoryLabel(q);
      btn.textContent = label;
      if (label !== q) btn.setAttribute('aria-label', q);
      el.insertBefore(btn, anchor);
    });
    const presets = el.querySelectorAll('.search-suggest-preset');
    for (let i = 0; i < presets.length; i++) presets[i].hidden = searchPresetsHidden;
    const clearBtn = el.querySelector('[data-clear-search-history]');
    if (clearBtn) clearBtn.hidden = !searchSuggestHasItems();
  }

  function rememberSearch(raw) {
    const q = String(raw == null ? '' : raw).trim().slice(0, SEARCH_HISTORY_MAX_LEN);
    if (!q) return;
    searchHistory = searchHistory.filter(function (item) { return item !== q; });
    searchHistory.unshift(q);
    if (searchHistory.length > SEARCH_HISTORY_MAX) searchHistory.length = SEARCH_HISTORY_MAX;
    saveSearchHistory();
    if (!searchOpen) return;
    const wrap = dom.searchSuggest;
    const before = wrap ? wrap.getBoundingClientRect().height : 0;
    renderSearchSuggest();
    setSearchSuggestOpen(true, { fromHeight: before });
  }

  /* v1.1.3: measure the fully-open suggestion row without touching the live
     element. Reading `height: auto` right after removing `is-collapsed` returns
     the pre-transition box (30px) because the row's 6px paddings are still
     animating from 0, so the old code transitioned to 30px and then jumped to
     42px when `height` settled back to `auto`. A hidden clone in the same
     parent gives the true final height (and wraps at the real width). */
  function measureSearchSuggestOpenHeight(el) {
    if (!el || !el.parentNode) return 0;
    const rect = el.getBoundingClientRect();
    const clone = el.cloneNode(true);
    clone.removeAttribute('id');
    clone.classList.remove('is-collapsed');
    clone.removeAttribute('aria-hidden');
    clone.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden;pointer-events:none;' +
      'width:' + rect.width + 'px;height:auto;margin:0;transition:none;';
    el.parentNode.appendChild(clone);
    const h = clone.getBoundingClientRect().height;
    clone.remove();
    return h;
  }

  function setSearchSuggestOpen(open, opts) {
    const el = dom.searchSuggest;
    if (!el) return;
    opts = opts || {};
    const seq = ++searchSuggestAnimSeq;
    const show = !!open;
    const clearAnim = function () {
      if (searchSuggestOnEnd) {
        el.removeEventListener('transitionend', searchSuggestOnEnd);
        searchSuggestOnEnd = null;
      }
      window.clearTimeout(searchSuggestTimer);
      searchSuggestTimer = 0;
    };
    clearAnim();
    if (opts.instant || reduceMotion.matches) {
      el.classList.toggle('is-collapsed', !show);
      if (show) el.removeAttribute('aria-hidden'); else el.setAttribute('aria-hidden', 'true');
      el.style.height = '';
      el.style.marginTop = '';
      el.style.marginBottom = '';
      el.style.paddingTop = '';
      el.style.paddingBottom = '';
      return;
    }
    /* batch7 #3: when the row is already open and only its content changed, start
       from the height currently on screen and glide to the new one instead of
       collapsing to 0 and re-expanding — an unchanged row (history going from 2 to
       3 entries without wrapping) stays put and the results below do not jump.
       `opts.fromHeight` is captured before the DOM is rewritten. */
    const wasCollapsed = el.classList.contains('is-collapsed');
    if (show) {
      const before = opts.fromHeight != null && isFinite(opts.fromHeight)
        ? Math.max(0, Number(opts.fromHeight))
        : el.getBoundingClientRect().height;
      const target = measureSearchSuggestOpenHeight(el);
      if (!wasCollapsed && Math.abs(target - before) <= 0.5) {
        el.style.height = '';
        el.style.marginTop = '';
        el.style.marginBottom = '';
        el.style.paddingTop = '';
        el.style.paddingBottom = '';
        return;
      }
      el.classList.remove('is-collapsed');
      el.removeAttribute('aria-hidden');
      /* Start height, paddings and the -6px bottom margin from the compact
         state whenever the row was collapsed; then let each transition to its
         CSS value together. Without explicit start values the class change
         would already jump the margins while only `height` was pinned. */
      el.style.height = (wasCollapsed ? 0 : before) + 'px';
      if (wasCollapsed) {
        el.style.marginTop = '0px';
        el.style.marginBottom = '0px';
        el.style.paddingTop = '0px';
        el.style.paddingBottom = '0px';
      }
      void el.offsetWidth;
      el.style.height = target + 'px';
      if (wasCollapsed) {
        el.style.marginTop = '';
        el.style.marginBottom = '';
        el.style.paddingTop = '';
        el.style.paddingBottom = '';
      }
    } else {
      const current = el.getBoundingClientRect().height;
      el.style.height = current + 'px';
      void el.offsetWidth;
      el.classList.add('is-collapsed');
      el.setAttribute('aria-hidden', 'true');
      el.style.height = '0px';
    }
    const settle = function () {
      clearAnim();
      if (seq !== searchSuggestAnimSeq) return;
      el.style.height = '';
      if (show) {
        el.style.marginTop = '';
        el.style.marginBottom = '';
        el.style.paddingTop = '';
        el.style.paddingBottom = '';
      }
    };
    const onEnd = function (e) {
      if (e.target !== el || e.propertyName !== 'height') return;
      settle();
    };
    searchSuggestOnEnd = onEnd;
    el.addEventListener('transitionend', onEnd);
    searchSuggestTimer = window.setTimeout(function () {
      if (seq === searchSuggestAnimSeq && el.style.height && el.style.height !== 'auto') settle();
    }, 640);
  }

  function clearSearchHistory() {
    /* batch7 #4: deleting the row also hides the presets for good — persisted
       under SEARCH_PRESETS_HIDDEN_KEY so reopening / reloading keeps them gone
       (only clearing the site/info cache brings them back). */
    searchPresetsHidden = true;
    saveSearchPresetsHidden(true);
    searchHistory = [];
    saveSearchHistory();
    /* batch7 #3/#4: collapse FIRST while the DOM still holds the old row, so
       setSearchSuggestOpen(false) measures the real current height and the
       results below glide up over the 0.42s height transition; only then drop
       the history nodes / hide the presets while the inline height is already
       pinned at 0px. */
    setSearchSuggestOpen(false);
    renderSearchSuggest();
    if (searchOpen && dom.searchInput) {
      try { dom.searchInput.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
    }
  }

  function openSearch() {
    if (searchOpen) {
      if (dom.searchInput) { dom.searchInput.focus(); dom.searchInput.select(); }
      return;
    }
    if (scene !== 'shelf' && scene !== 'wall') return;
    if (busy) return;
    const active = document.activeElement;
    searchOpener = (active && active !== document.body && typeof active.focus === 'function') ? active : null;
    window.clearTimeout(searchCloseTimer);
    searchCloseTimer = 0;
    searchOpen = true;
    closeMenus();
    dom.app.classList.remove('is-peek-top', 'is-peek-dock');
    dom.searchLayer.hidden = false;
    dom.searchLayer.inert = false;
    void dom.searchLayer.offsetWidth;
    dom.searchLayer.classList.add('is-open');
    searchPresetsHidden = loadSearchPresetsHidden();
    searchHistory = loadSearchHistory();
    renderSearchSuggest();
    setSearchSuggestOpen(searchSuggestHasItems(), { instant: true });
    if (dom.searchInput) {
      dom.searchInput.focus();
      dom.searchInput.select();
    }
    announce('Search NetEase Music');
  }

  function closeSearch() {
    if (!searchOpen) return;
    searchOpen = false;
    cancelPendingSearch();
    dom.searchLayer.classList.remove('is-open');
    const opener = searchOpener;
    searchOpener = null;
    let focused = false;
    if (opener && opener.isConnected && typeof opener.focus === 'function' && opener.getClientRects().length) {
      try { opener.focus({ preventScroll: true }); focused = true; } catch (err) { /* ignore */ }
    }
    if (!focused && dom.searchBtn && dom.searchBtn.getClientRects().length) {
      try { dom.searchBtn.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
    }
    dom.searchLayer.inert = true;
    if (dom.searchLayer.contains(document.activeElement)) {
      try { document.activeElement.blur(); } catch (err) { /* ignore */ }
    }
    window.clearTimeout(searchCloseTimer);
    searchCloseTimer = window.setTimeout(function () {
      if (!searchOpen) dom.searchLayer.hidden = true;
    }, reduceMotion.matches ? 30 : 430);
    scheduleEdge();
  }

  function renderSearchSkeletons(count) {
    let html = '';
    for (let i = 0; i < count; i++) {
      html += '<div class="result-skeleton" aria-hidden="true">' +
        '<span class="sk sk-art"></span>' +
        '<span class="sk-lines"><span class="sk sk-line"></span><span class="sk sk-line short"></span></span>' +
        '<span class="sk sk-pill"></span>' +
      '</div>';
    }
    dom.searchResults.innerHTML = html;
  }

  function renderSearchEmpty() {
    dom.searchResults.innerHTML = '<div class="result-empty">' +
      '<span class="empty-mark" aria-hidden="true">∅</span>' +
      '<strong>No record found.</strong>' +
      '<p>Try a different spelling, the artist name, or paste the NetEase album link.</p>' +
    '</div>';
  }

  function resultCardMarkup(item, i) {
    const inAny = isResultInLibrary(item);
    const libs = window.EchosLibraries;
    const inLibrary = (libs && typeof libs.isInActiveLibrary === 'function') ? !!libs.isInActiveLibrary(item) : inAny;
    const seed = findSeedByNeteaseId(item.id);
    const removed = !inAny && !!seed && removedSeeds.has(seed.id);
    const img = item.cover ? resultCover(item.cover, 400) : '';
    const meta = [];
    if (item.year) meta.push(String(item.year));
    if (item.company) meta.push(String(item.company));
    if (item.trackCount) meta.push(item.trackCount + (item.trackCount === 1 ? ' track' : ' tracks'));
    const metaHtml = meta.length
      ? '<p class="result-meta">' + meta.map(esc).join('<i></i>') + '</p>'
      : '';
    let addCls = 'result-add';
    let addLabel = 'Add';
    let addIcon = ICON.plus;
    if (inLibrary) { addCls += ' is-added'; addLabel = 'In library'; addIcon = ICON.check; }
    else if (removed) { addCls += ' is-restore'; addLabel = 'Restore'; addIcon = ICON.undo; }
    const addBtn = '<button class="' + addCls + '" type="button" data-add-id="' + esc(item.id) + '"' +
      (inLibrary ? ' disabled' : '') + (removed ? ' data-restore="true"' : '') +
      (inAny && !inLibrary ? ' title="Add to another library"' : '') + '>' +
      addIcon + '<span>' + addLabel + '</span></button>';
    return '<article class="result-card" style="--i:' + i + '">' +
      '<div class="result-art" aria-hidden="true">' + esc(letterOf(item.name)) +
        (img ? '<img src="' + esc(img) + '" alt="" loading="lazy" decoding="async" draggable="false" onerror="this.style.opacity=0">' : '') +
      '</div>' +
      '<div class="result-main">' +
        '<p class="result-title">' + esc(item.name) + '</p>' +
        '<p class="result-artist">' + esc(item.artist) + '</p>' +
        metaHtml +
      '</div>' +
      addBtn +
    '</article>';
  }

  function renderSearchResults(results, query) {
    lastResults = results.slice();
    dom.searchResults.innerHTML = results.map(function (item, i) { return resultCardMarkup(item, i); }).join('');
    if (query) dom.searchResults.setAttribute('aria-label', 'Search results for ' + query);
  }

  /* Shared NetEase album search used by both the topbar search and the library
     manager. Keeping one implementation guarantees identical result sets,
     limit and album-link handling in both places. */
  async function searchLibraryAlbums(rawQuery, opts) {
    opts = opts || {};
    const q = String(rawQuery == null ? '' : rawQuery).trim();
    if (!q) return [];
    const albumId = parseAlbumId(q);
    if (albumId) {
      const data = await apiGet('/api/netease/album/' + encodeURIComponent(albumId), { timeout: 14000, signal: opts.signal });
      if (!data || !data.album) throw new Error('The album could not be read.');
      return [albumToResult(data.album)];
    }
    const data = await apiGet('/api/netease/search?q=' + encodeURIComponent(q) + '&limit=18', { timeout: 14000, signal: opts.signal });
    const albums = data && Array.isArray(data.albums) ? data.albums : [];
    return albums.map(function (raw) { return albumToResult(raw); });
  }

  async function runSearch(rawQuery) {
    if (addBusy) return;
    const q = String(rawQuery == null ? '' : rawQuery).trim();
    if (!q) {
      setSearchStatus('idle', SEARCH_HINT);
      if (dom.searchInput) dom.searchInput.focus();
      return;
    }
    rememberSearch(q);
    if (searchAc) { try { searchAc.abort(); } catch (err) { /* ignore */ } }
    const ac = new AbortController();
    searchAc = ac;
    const seq = ++searchSeq;
    lastQuery = q;
    if (dom.searchInput) dom.searchInput.value = q;
    setSearchBusy(true);
    setSearchStatus('loading', 'Searching NetEase Music…');
    renderSearchSkeletons(5);
    try {
      const results = await searchLibraryAlbums(q, { signal: ac.signal });
      if (seq !== searchSeq) return;
      lastResults = results;
      if (!results.length) {
        lastResults = [];
        renderSearchEmpty();
        setSearchStatus('done', 'Nothing found — try another spelling or artist');
      } else {
        renderSearchResults(results, q);
        setSearchStatus('done', results.length === 1 ? '1 record · NetEase Cloud Music' : results.length + ' records · NetEase Cloud Music');
      }
    } catch (err) {
      if (seq !== searchSeq) return;
      if (err && err.cancelled) return;
      lastResults = [];
      dom.searchResults.innerHTML = '';
      setSearchStatus('error', shortError(err), { label: 'Try again', onClick: function () { runSearch(lastQuery); } });
    } finally {
      if (seq === searchSeq) {
        setSearchBusy(false);
        if (searchAc === ac) searchAc = null;
      }
    }
  }

  function refreshLibraryAfterChange() {
    buildCatalog();
    saveState();
    syncTopbarControls();
    if (!shelfModeAllowed()) {
      const wasShelf = state.view === 'shelf' || scene === 'shelf';
      state.view = 'wall';
      dom.app.dataset.view = 'wall';
      dom.shelfScene.hidden = true;
      dom.wallScene.hidden = false;
      if (wasShelf && (scene === 'shelf' || scene === 'wall')) {
        hideHoverCard();
        closeMenus();
        entranceDone = true;
        setAppScene('wall');
      }
      saveState();
      syncTopbarControls();
    }
    if (window.EchosLibraries && typeof window.EchosLibraries.refresh === 'function') window.EchosLibraries.refresh();
    if (scene !== 'shelf' && scene !== 'wall') return;
    if (!entranceDone) finishEntranceInstant();
    rebuildShelf(false);
    renderWall();
    updateEmptyStates();
    updateChrome();
    shelfSlots.forEach(function (s) { s.el.classList.add('is-ready'); });
    if (state.view === 'shelf' || scene === 'shelf') {
      layoutShelf();
      applyParallaxToAll();
    }
    syncHoverCardAfterLayout();
  }

  /* v1.1.2: one-shot legacy repair for multi-disc albums saved before the
     disc field was persisted by the client (runs in the background). */
  async function repairStaleDiscsOnBoot() {
    if (!window.Echos || typeof window.Echos.repairStaleDiscs !== 'function') return;
    try {
      const result = await window.Echos.repairStaleDiscs();
      if (!result || !result.repaired || !result.repaired.length) return;
      refreshLibraryAfterChange();
    } catch (err) { /* offline / source failure: keep the saved data as-is */ }
  }

  /* Older playlist / user-collection imports were saved with a title-hashed
     fallback palette. Re-derive those colours from each sleeve in the
     background; the repair writes the album records + info cache itself. */
  async function repairFallbackPalettesOnBoot() {
    if (!window.Echos || typeof window.Echos.repairFallbackPalettes !== 'function') return;
    try {
      const result = await window.Echos.repairFallbackPalettes();
      if (!result || !result.repaired) return;
      refreshLibraryAfterChange();
    } catch (err) { /* offline / source failure: keep the saved colours */ }
  }

  function viewAlbumFromToast(albumId) {
    if (scene !== 'shelf' && scene !== 'wall') return;
    if (!getAlbum(albumId)) return;
    openInspect(albumId, { origin: state.view === 'wall' ? 'wall' : 'shelf' });
  }

  function markAddButtonAdded(btn) {
    if (!btn) return;
    btn.disabled = true;
    btn.classList.remove('is-loading');
    btn.classList.add('is-added');
    btn.innerHTML = ICON.check + '<span>In library</span>';
  }

  /* ---------- libraries bridge (libraries.js owns the shelf/wall filtering) ---------- */
  function libsApi() {
    const libs = window.EchosLibraries;
    return libs && typeof libs.pickTargets === 'function' ? libs : null;
  }

  /* Stats: EchosCommunity derives its album key from neteaseId (or the name as a
     fallback). The call is fire-and-forget and must never break adding. */
  function recordAlbumAdded(album) {
    try {
      const community = window.EchosCommunity;
      if (community && typeof community.recordAlbumAdded === 'function' && album) {
        community.recordAlbumAdded({
          id: album.id, neteaseId: album.neteaseId, name: album.name, artist: album.artist
        });
      }
    } catch (err) { /* stats are optional */ }
  }

  function libraryNamesText(libIds) {
    const libs = window.EchosLibraries;
    if (!libs || typeof libs.libraryName !== 'function') return '';
    return (libIds || []).map(function (id) { return libs.libraryName(id); }).filter(Boolean).join('、');
  }

  /* Toast + screen-reader message after an album lands in at least one library.
     opts.restore  — the record was a removed seed that is now back in the data
     opts.closeRec — the add started from the recommendation player, so the
                     View action leaves that view first */
  function addedToast(album, addedLibIds, opts) {
    opts = opts || {};
    const libs = window.EchosLibraries;
    const activeId = libs && typeof libs.activeId === 'function' ? libs.activeId() : '';
    const inActive = !libs || (addedLibIds || []).indexOf(activeId) !== -1;
    const restore = !!opts.restore;
    let message;
    let actionLib = '';
    if (inActive) {
      message = restore ? ('《' + album.name + '》已放回唱片架') : ('《' + album.name + '》已加入唱片架');
    } else {
      actionLib = (addedLibIds && addedLibIds[0]) || '';
      message = (restore ? '《' + album.name + '》已放回《' : '《' + album.name + '》已加入《') +
        libraryNamesText(addedLibIds) + '》';
    }
    const openAlbum = function (libId) {
      if (opts.closeRec && (recState.currentId || recState.emptyOpen)) {
        closeRecommendationView().then(function () { viewAlbumInLibrary(album.id, libId); });
      } else {
        viewAlbumInLibrary(album.id, libId);
      }
    };
    showToast(message, {
      icon: 'check', actionLabel: 'View', duration: 7000,
      onAction: function () { openAlbum(actionLib); }
    });
    announce((restore ? 'Restored ' : 'Added ') + album.name +
      (restore ? ' from the collection' : ' by ' + album.artist) +
      (inActive ? '' : ' to ' + libraryNamesText(addedLibIds)));
  }

  /* Open an album that may live in a library other than the active one. */
  function viewAlbumInLibrary(albumId, libId) {
    const libs = window.EchosLibraries;
    if (libId && libs && typeof libs.setActiveLibrary === 'function' && !getAlbum(albumId)) {
      libs.setActiveLibrary(libId);
    }
    viewAlbumFromToast(albumId);
  }

  async function addResultToLibrary(rawId, btn) {
    if (addBusy) return;
    const item = lastResults.find(function (r) { return String(r.id) === String(rawId); });
    if (!item) return;
    const libs = libsApi();
    const seed = findSeedByNeteaseId(item.id);
    const existing = seed || customAlbums.find(function (a) {
      return a.id === 'ne' + String(item.id) || a.neteaseId === String(item.id);
    }) || null;

    /* 1 — choose the target libraries (active one pre-checked when it is a candidate) */
    let targets = null;
    if (libs) {
      addBusy = true;
      if (btn) btn.setAttribute('aria-busy', 'true');
      try {
        targets = await libs.pickTargets(existing || {
          id: 'ne' + String(item.id), neteaseId: String(item.id),
          name: item.name || item.title || '', artist: item.artist || ''
        });
      } finally {
        addBusy = false;
        if (btn && btn.isConnected) btn.removeAttribute('aria-busy');
      }
      if (targets == null) return;            // cancelled in the picker
      if (addBusy) return;
      if (!targets.length) {
        showToast('《' + (existing ? existing.name : item.name) + '》已经在所有唱片库里了', { icon: 'info' });
        return;
      }
    }

    /* 2 — a removed original record: bring the data back and attach it */
    if (seed) {
      if (!removedSeeds.has(seed.id)) {
        if (libs && targets) {
          const res = libs.addAlbumToLibraries(seed, targets);
          if (!res.added.length) {
            showToast('《' + seed.name + '》已经在这些唱片库里了', { icon: 'info' });
            return;
          }
          refreshLibraryAfterChange();
          closeSearch();
          addedToast(seed, res.added, {});
          recordAlbumAdded(seed);
          return;
        }
        markAddButtonAdded(btn);
        return;
      }
      removedSeeds.delete(seed.id);
      let addedIds = [];
      if (libs && targets) {
        addBusy = true;
        try { addedIds = libs.addAlbumToLibraries(seed, targets).added; } finally { addBusy = false; }
        if (!addedIds.length) {
          removedSeeds.add(seed.id);
          saveState();
          showToast('《' + seed.name + '》已经在这些唱片库里了', { icon: 'info' });
          return;
        }
      }
      if (btn) markAddButtonAdded(btn);
      refreshLibraryAfterChange();
      closeSearch();
      addedToast(seed, addedIds, { restore: true });
      recordAlbumAdded(seed);
      return;
    }

    /* 3 — a NetEase record: reuse catalog data when present, otherwise fetch it */
    addBusy = true;
    if (btn) {
      btn.classList.add('is-loading');
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      btn.innerHTML = ICON.spinner + '<span>Adding…</span>';
    }
    try {
      let album = existing;
      let created = false;
      if (!album) {
        const data = await apiGet('/api/netease/album/' + encodeURIComponent(item.id), { timeout: 15000 });
        const detail = data && data.album ? data.album : null;
        if (!detail) throw new Error('The album details could not be read.');
        const merged = Object.assign({}, item, detail);
        if (!Array.isArray(merged.tracks) || !merged.tracks.length) throw new Error('This album has no track list to play.');
        let palette = null;
        if (merged.cover && PAL && typeof PAL.extractFromUrl === 'function') {
          try { palette = await PAL.extractFromUrl(proxiedCover(merged.cover, 600), 5500); } catch (err) { palette = null; }
        }
        if (palette) merged.palette = palette;
        const id = 'ne' + String(item.id);
        album = normalizeAlbum(merged, {
          isSeed: false, id: id, neteaseId: String(item.id),
          catalog: nextCatalogCode(), addedAt: Date.now()
        });
        if (!album || !album.tracks.length) throw new Error('The album could not be added.');
        customAlbums.push(album);
        created = true;
      }
      let addedIds = [];
      if (libs && targets) {
        addedIds = libs.addAlbumToLibraries(album, targets).added;
        if (!addedIds.length) {
          if (created) {
            const idx = customAlbums.lastIndexOf(album);
            if (idx >= 0) customAlbums.splice(idx, 1);
            saveState();
          }
          showToast('《' + album.name + '》已经在这些唱片库里了', { icon: 'info' });
          return;
        }
      }
      refreshLibraryAfterChange();
      const libsNow = window.EchosLibraries;
      const inActive = !libsNow || !libsNow.activeId || addedIds.indexOf(libsNow.activeId()) !== -1;
      if (inActive) markAddButtonAdded(btn);
      closeSearch();
      addedToast(album, addedIds, {});
      recordAlbumAdded(album);
    } catch (err) {
      if (btn && btn.isConnected) {
        btn.classList.remove('is-loading');
        btn.classList.remove('is-added');
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
        btn.innerHTML = ICON.plus + '<span>Add</span>';
      }
      showToast(shortError(err), { icon: 'info', duration: 4800 });
    } finally {
      addBusy = false;
    }
  }

  /* Add one of the shared search results straight into a specific library.
     Used by the library manager's "收录唱片" search box. Mirrors the topbar
     add flow (removed seed revival, existing catalog record, NetEase detail
     fetch + palette extraction) without opening the target picker. */
  async function libraryAddAlbumFromSearch(item, libId) {
    const libs = libsApi();
    if (!libs || typeof libs.listLibraries !== 'function') throw new Error('唱片库暂时不可用。');
    const target = String(libId == null ? '' : libId);
    const info = libs.listLibraries().filter(function (l) { return l.id === target; })[0];
    if (!info) throw new Error('找不到这张唱片库。');
    if (!item || item.id == null || item.id === '') throw new Error('缺少专辑信息。');
    const nid = String(item.id);
    const seed = findSeedByNeteaseId(nid);
    const existing = seed || customAlbums.find(function (a) {
      return a.id === 'ne' + nid || a.neteaseId === nid;
    }) || null;
    if (libs.isInLibrary(existing || item, target)) {
      return { added: false, album: existing, reason: 'exists' };
    }
    if (info.count >= libs.maxAlbums) {
      throw new Error('这张唱片库已经收录了 ' + libs.maxAlbums + ' 张唱片，无法再添加。');
    }
    let album = existing;
    let created = false;
    if (!album) {
      const data = await apiGet('/api/netease/album/' + encodeURIComponent(nid), { timeout: 15000 });
      const detail = data && data.album ? data.album : null;
      if (!detail) throw new Error('The album details could not be read.');
      const merged = Object.assign({}, item, detail);
      if (!Array.isArray(merged.tracks) || !merged.tracks.length) throw new Error('This album has no track list to play.');
      let palette = null;
      if (merged.cover && PAL && typeof PAL.extractFromUrl === 'function') {
        try { palette = await PAL.extractFromUrl(proxiedCover(merged.cover, 600), 5500); } catch (err) { palette = null; }
      }
      if (palette) merged.palette = palette;
      album = normalizeAlbum(merged, {
        isSeed: false, id: 'ne' + nid, neteaseId: nid,
        catalog: nextCatalogCode(), addedAt: Date.now()
      });
      if (!album || !album.tracks.length) throw new Error('The album could not be added.');
      customAlbums.push(album);
      created = true;
    }
    const revived = !!(seed && removedSeeds.has(seed.id));
    if (revived) removedSeeds.delete(seed.id);
    let res;
    try {
      res = libs.addAlbumToLibraries(album, [target]);
    } catch (err) {
      if (created) { const idx = customAlbums.lastIndexOf(album); if (idx >= 0) customAlbums.splice(idx, 1); }
      if (revived) removedSeeds.add(seed.id);
      saveState();
      throw err;
    }
    if (!res || !res.added || !res.added.length) {
      if (created) { const idx = customAlbums.lastIndexOf(album); if (idx >= 0) customAlbums.splice(idx, 1); }
      if (revived) removedSeeds.add(seed.id);
      saveState();
      return { added: false, album, reason: 'exists' };
    }
    refreshLibraryAfterChange();
    recordAlbumAdded(album);
    return { added: true, album, libId: target };
  }

  function onSearchResultsClick(e) {
    const btn = e.target.closest ? e.target.closest('.result-add[data-add-id]') : null;
    if (!btn || btn.disabled || btn.classList.contains('is-loading')) return;
    addResultToLibrary(btn.dataset.addId, btn);
  }

  /* ==========================================================================
     NETEASE ACCOUNT — QR sign-in, status, logout
     ========================================================================== */
  let loginCloseTimer = 0;

  function loginSetStatus(text, kind) {
    if (!dom.loginStatus) return;
    dom.loginStatus.textContent = text || '';
    dom.loginStatus.dataset.kind = kind || '';
  }

  function setLoginQrState(state) {
    const wrap = dom.loginLayer ? dom.loginLayer.querySelector('.login-qr-wrap') : null;
    if (wrap) wrap.classList.toggle('is-expired', state === 'expired');
    if (dom.loginQr) dom.loginQr.classList.toggle('is-expired', state === 'expired');
    if (dom.loginQrExpired) dom.loginQrExpired.hidden = state !== 'expired';
    if (dom.loginRefresh) dom.loginRefresh.textContent = state === 'expired' ? '重新生成二维码' : '刷新二维码';
  }

  /* NetEase avatar on the top-bar account orb (falls back to the gradient orb). */
  function syncAccountAvatar(user) {
    const orb = dom.accountBtn ? dom.accountBtn.querySelector('.account-orb') : null;
    if (!orb) return;
    const raw = user && user.avatarUrl ? String(user.avatarUrl).trim() : '';
    const src = raw ? raw + (raw.indexOf('?') === -1 ? '?' : '&') + 'param=80y80' : '';
    if (!src) {
      orb.dataset.avatarSrc = '';
      orb.classList.remove('has-avatar', 'has-avatar-broken');
      orb.style.backgroundImage = '';
      return;
    }
    const previous = orb.dataset.avatarSrc || '';
    if (previous === src && orb.classList.contains('has-avatar') && !orb.classList.contains('has-avatar-broken')) return;
    orb.dataset.avatarSrc = src;
    orb.classList.remove('has-avatar-broken');
    orb.style.backgroundImage = 'url("' + src.replace(/["\\\n\r]/g, encodeURIComponent) + '")';
    orb.classList.add('has-avatar');
    const probe = new Image();
    probe.onload = function () {
      if (orb.dataset.avatarSrc !== src) return;
      orb.classList.remove('has-avatar-broken');
      orb.classList.add('has-avatar');
    };
    probe.onerror = function () {
      if (orb.dataset.avatarSrc !== src) return;
      orb.classList.remove('has-avatar');
      orb.classList.add('has-avatar-broken');
      orb.style.backgroundImage = '';
    };
    probe.src = src;
  }

  function setAccountUI() {
    const user = account && account.loggedIn ? account.user : null;
    if (dom.accountBtn) {
      dom.accountBtn.classList.toggle('is-logged-in', !!user);
      dom.accountBtn.setAttribute('aria-label', user ? '网易云音乐账号：' + (user.nickname || '已登录') : '登录网易云音乐');
    }
    if (dom.accountLabel) dom.accountLabel.textContent = user ? (user.nickname || 'Account') : 'Sign in';
    syncAccountAvatar(user);
    syncRecommendationChrome();
  }

  function renderLoginAccount() {
    const user = account && account.loggedIn ? account.user : null;
    if (!dom.loginLayer) return;
    dom.loginLayer.classList.toggle('is-account', !!user);
    setLoginQrState('idle');
    if (dom.loginUser) dom.loginUser.hidden = !user;
    if (dom.logoutBtn) dom.logoutBtn.hidden = !user;
    const qrWrap = dom.loginLayer.querySelector('.login-qr-wrap');
    if (qrWrap) qrWrap.hidden = !!user;
    if (user) {
      if (dom.loginName) dom.loginName.textContent = user.nickname || 'NetEase listener';
      const bits = [];
      if (user.isVip || user.vipType) bits.push('VIP');
      if (user.userId) bits.push('UID ' + user.userId);
      bits.push('网易云音乐');
      if (dom.loginMeta) dom.loginMeta.textContent = bits.join(' · ');
      if (dom.loginAvatar) {
        const initial = (user.nickname || 'N').trim().charAt(0).toUpperCase();
        dom.loginAvatar.textContent = initial;
        dom.loginAvatar.style.backgroundImage = user.avatarUrl ? 'url("' + String(user.avatarUrl).replace(/"/g, '%22') + '?param=160y160")' : '';
        dom.loginAvatar.classList.toggle('has-image', !!user.avatarUrl);
      }
      loginSetStatus('已登录。会员曲目会以更高音质与完整时长播放。', 'ok');
      if (dom.loginRefresh) dom.loginRefresh.hidden = true;
    } else {
      if (dom.loginRefresh) dom.loginRefresh.hidden = false;
    }
  }

  async function refreshLoginStatus() {
    try {
      const data = await apiGet('/api/netease/login/status', { timeout: 8000 });
      account = { loggedIn: !!(data && data.loggedIn), user: (data && data.profile) || null };
    } catch (err) {
      /* keep whatever we knew; the modal surfaces a clearer message on demand */
    }
    setAccountUI();
    if (loginOpen) renderLoginAccount();
    await refreshAdminVerification();
    return account;
  }

  function stopLoginPoll() {
    window.clearTimeout(loginPollTimer);
    loginPollTimer = 0;
  }

  async function pollLoginQR(seq) {
    if (!loginOpen || seq !== loginSeq || !loginKey) return;
    let data = null;
    try {
      data = await apiGet('/api/netease/login/qr/check?key=' + encodeURIComponent(loginKey), { timeout: 9000 });
    } catch (err) {
      if (seq !== loginSeq || !loginOpen) return;
      loginSetStatus('网络有些迟疑，正在重新确认登录状态…', 'wait');
      loginPollTimer = window.setTimeout(function () { pollLoginQR(seq); }, 2400);
      return;
    }
    if (seq !== loginSeq || !loginOpen) return;
    if (!data) { pollLoginTimer = window.setTimeout(function () { pollLoginQR(seq); }, 2000); return; }
    if (typeof data.pending === 'string' && data.pending) loginKey = data.pending;
    if (data.loggedIn === true) {
      stopLoginPoll();
      account = { loggedIn: true, user: data.profile || null };
      if (!account.user) {
        try { await refreshLoginStatus(); } catch (err) { /* ignore */ }
      }
      setAccountUI();
      renderLoginAccount();
      await refreshAdminVerification();
      loginSetStatus('登录成功，正在回到唱片架…', 'ok');
      showToast('已登录网易云音乐' + (account.user && account.user.nickname ? ' · ' + account.user.nickname : ''), { icon: 'check' });
      const doneSeq = loginSeq;
      window.setTimeout(function () { if (loginOpen && loginSeq === doneSeq) closeLogin(); }, 950);
      return;
    }
    const code = Number(data.code);
    if (code === 800) {
      stopLoginPoll();
      setLoginQrState('expired');
      loginSetStatus('二维码已失效，请重新生成。', 'error');
      return;
    }
    if (code === 801) {
      loginSetStatus('请打开网易云音乐 App，扫描右侧二维码。', 'wait');
      loginPollTimer = window.setTimeout(function () { pollLoginQR(seq); }, 2000);
      return;
    }
    if (code === 802) {
      loginSetStatus('已扫码，请在手机上确认登录。', 'wait');
      loginPollTimer = window.setTimeout(function () { pollLoginQR(seq); }, 2000);
      return;
    }
    if (code === 803) {
      stopLoginPoll();
      loginSetStatus('登录未能确认，请刷新二维码后再试。', 'error');
      setLoginQrState('stale');
      return;
    }
    stopLoginPoll();
    setLoginQrState('stale');
    loginSetStatus((data && data.message) || '登录没有完成，请刷新二维码后再试。', 'error');
  }

  async function startLoginQR() {
    if (!loginOpen) return;
    const seq = ++loginSeq;
    stopLoginPoll();
    loginKey = '';
    setLoginQrState('loading');
    if (dom.loginQr) { dom.loginQr.removeAttribute('src'); dom.loginQr.classList.add('is-loading'); }
    loginSetStatus('正在生成二维码…', 'wait');
    try {
      const data = await apiGet('/api/netease/login/qr/key', { timeout: 10000 });
      if (seq !== loginSeq || !loginOpen) return;
      if (!data || !data.key || !data.qrDataUrl) throw new Error('The service did not return a QR code.');
      loginKey = String(data.key);
      if (dom.loginQr) {
        dom.loginQr.src = data.qrDataUrl;
        dom.loginQr.classList.remove('is-loading');
      }
      setLoginQrState('scan');
      loginSetStatus('请打开网易云音乐 App，扫描右侧二维码。', 'wait');
      loginPollTimer = window.setTimeout(function () { pollLoginQR(seq); }, 1600);
    } catch (err) {
      if (seq !== loginSeq || !loginOpen) return;
      if (dom.loginQr) dom.loginQr.classList.remove('is-loading');
      setLoginQrState('error');
      loginSetStatus(shortError(err), 'error');
    }
  }

  function openLogin() {
    if (!dom.loginLayer || loginOpen) return;
    window.clearTimeout(loginCloseTimer);
    loginOpen = true;
    closeMenus();
    hideHoverCard();
    dom.loginLayer.hidden = false;
    dom.loginLayer.inert = false;
    dom.loginLayer.classList.add('is-open');
    document.body.classList.add('is-login-open');
    updateDockVisibility();
    scheduleEdge();
    if (account.loggedIn) {
      renderLoginAccount();
    } else {
      renderLoginAccount();
      startLoginQR();
    }
    window.setTimeout(function () {
      if (!loginOpen) return;
      const focusEl = account.loggedIn ? dom.logoutBtn : dom.loginRefresh;
      if (focusEl && !focusEl.hidden) focusEl.focus({ preventScroll: true });
    }, 60);
  }

  function closeLogin() {
    if (!dom.loginLayer || !loginOpen) return;
    loginOpen = false;
    loginSeq++;
    stopLoginPoll();
    loginKey = '';
    dom.loginLayer.classList.remove('is-open');
    dom.loginLayer.inert = true;
    document.body.classList.remove('is-login-open');
    window.clearTimeout(loginCloseTimer);
    loginCloseTimer = window.setTimeout(function () {
      if (!loginOpen) dom.loginLayer.hidden = true;
    }, 420);
    updateDockVisibility();
    if (dom.accountBtn) dom.accountBtn.focus({ preventScroll: true });
  }

  async function onLogoutClick() {
    if (!dom.logoutBtn) return;
    dom.logoutBtn.disabled = true;
    try {
      await apiGet('/api/netease/logout', { timeout: 8000 });
      account = { loggedIn: false, user: null };
      recState.serverAdmin = false;
      setAccountUI();
      renderLoginAccount();
      showToast('已退出网易云音乐登录', { icon: 'info' });
      if (loginOpen) startLoginQR();
    } catch (err) {
      showToast(shortError(err), { icon: 'info' });
    } finally {
      dom.logoutBtn.disabled = false;
    }
  }

  /* ==========================================================================
     EVENT WIRING
     ========================================================================== */
  function onBrandClick(e) {
    if (e) e.preventDefault();
    if (busy) return;
    if (recState.currentId || recState.emptyOpen) { closeRecommendationView(); return; }
    if (scene === 'inspect') {
      if (!inspect.locked && !packing.active) leaveInspect();
      return;
    }
    if (scene === 'playing') {
      if (packing.active) return;
      if (returnReadyNow()) { returnCaseToLibraryView(shelfModeAllowed() && inspect.origin !== 'wall' ? 'shelf' : 'wall'); return; }
      putAwayAll();
      return;
    }
    switchLibraryView(shelfModeAllowed() ? 'shelf' : 'wall', { user: true });
  }

  function onDocPointerDown(e) {
    if (dom.sortMenu && !dom.sortMenu.hidden) {
      if (!(e.target.closest && e.target.closest('.sort-wrap'))) closeSortMenu();
    }
    if (dom.layoutMenu && !dom.layoutMenu.hidden) {
      if (!(e.target.closest && e.target.closest('.layout-wrap'))) closeLayoutMenu();
    }
  }

  function onResize() {
    hideHoverCard();
    if (wallCols !== wallColumnCount()) renderWall();
    if (scene === 'shelf' && entranceDone) {
      layoutShelf();
      applyParallaxToAll();
    } else if (scene === 'inspect' || scene === 'playing') {
      applySceneLayout();
    }
    scheduleEdge();
  }

  function trapLoginFocus(e) {
    if (!dom.loginLayer) return;
    const focusables = Array.prototype.slice.call(dom.loginLayer.querySelectorAll('button:not([hidden]):not(:disabled), a[href], [tabindex]:not([tabindex="-1"])')).filter(function (el) {
      return el.offsetParent !== null;
    });
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  function onKeyDown(e) {
    if (e.defaultPrevented) return;
    const key = e.key;
    if (confirmState.open) {
      if (key === 'Escape') { e.preventDefault(); settleConfirm(false); }
      else if (key === 'Tab') trapConfirmFocus(e);
      return;
    }
    if (loginOpen) {
      if (key === 'Escape') { e.preventDefault(); closeLogin(); }
      else if (key === 'Tab') trapLoginFocus(e);
      return;
    }
    if (searchOpen) {
      if (key === 'Escape') { e.preventDefault(); closeSearch(); }
      else if (key === 'Tab') trapSearchFocus(e);
      return;
    }
    if (recState.adminOpen) {
      if (key === 'Escape') { e.preventDefault(); closeRecAdmin(); }
      else if (key === 'Tab') trapRecAdminFocus(e);
      return;
    }
    if (recState.emptyOpen) {
      if (key === 'Escape') { e.preventDefault(); closeRecommendationView(); }
      return;
    }
    if (key === 'Escape' && recState.currentId && !busy) {
      e.preventDefault();
      closeRecommendationView();
      return;
    }
    if (key === 'Escape') {
      if (dom.sortMenu && !dom.sortMenu.hidden) { e.preventDefault(); closeSortMenu(); return; }
      if (dom.layoutMenu && !dom.layoutMenu.hidden) { e.preventDefault(); closeLayoutMenu(); return; }
      if (scene === 'inspect' && !busy) {
        if (inspect.locked || packing.active) return;
        e.preventDefault();
        if (inspect.open) closeInspectLid();
        else leaveInspect();
        return;
      }
      if (scene === 'playing' && !busy && !packing.active) {
        if (returnReadyNow()) {
          e.preventDefault();
          returnCaseToLibraryView(inspect.origin === 'wall' ? 'wall' : 'shelf');
          return;
        }
        if (inspect.open && !player.discOnDeck) { e.preventDefault(); closeInspectLid(); }
        return;
      }
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) {
      if ((key === 'k' || key === 'K') && !e.shiftKey && !e.altKey) {
        if (scene === 'shelf' || scene === 'wall') { e.preventDefault(); openSearch(); }
      }
      return;
    }
    if (isEditableTarget(e.target)) return;

    if (key === '/') {
      if (scene === 'shelf' || scene === 'wall') { e.preventDefault(); openSearch(); }
      return;
    }
    if (key === 't' || key === 'T') { e.preventDefault(); toggleTheme(); return; }
    if (key === 'm' || key === 'M') { e.preventDefault(); toggleMute(); return; }
    if ((key === 'l' || key === 'L') && scene === 'shelf' && entranceDone && !busy) {
      e.preventDefault();
      const order = ['front', 'side', 'ring'];
      const cur = order.indexOf(state.layout);
      applyLayout(order[(cur + 1) % order.length]);
      return;
    }

    /* shelf camera: arrows pan, +/- zoom, 0 resets (only when no menu is open) */
    if (scene === 'shelf' && state.view === 'shelf' && entranceDone && !busy) {
      const menuOpen = (dom.sortMenu && !dom.sortMenu.hidden) || (dom.layoutMenu && !dom.layoutMenu.hidden);
      if (!menuOpen) {
        if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown') {
          e.preventDefault();
          const step = e.shiftKey ? 200 : 84;
          const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
          const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
          panShelfBy(dx, dy);
          return;
        }
        if (key === '+' || key === '=') { e.preventDefault(); shelfZoomAt(1.16); return; }
        if (key === '-' || key === '_') { e.preventDefault(); shelfZoomAt(1 / 1.16); return; }
        if (key === '0' && !(e.target && e.target.closest && e.target.closest('input, textarea, [contenteditable="true"]'))) {
          if (!shelfCameraIsIdle()) { e.preventDefault(); resetShelfCamera(); return; }
        }
      }
    }

    const onControl = e.target && e.target.closest && e.target.closest('button, a, input, select, textarea, [role="slider"], [contenteditable="true"]');
    if (key === ' ' || key === 'Spacebar') {
      if (onControl) return;
      if (scene === 'playing' && !packing.active && player.deckActive && player.discOnDeck) { e.preventDefault(); togglePlayPause(); }
      else if (scene === 'inspect' && inspect.albumId && !busy && !inspect.locked) { e.preventDefault(); playFromInspect(); }
      return;
    }
    if (scene !== 'playing' || !player.deckActive || !player.discOnDeck || packing.active || busy) return;
    if (onControl) return;
    if (key === 'n' || key === 'N') { e.preventDefault(); nextTrack(); }
    else if (key === 'p' || key === 'P') { e.preventDefault(); prevTrack(); }
    else if (key === 'ArrowRight') { e.preventDefault(); seekTo(elapsedNow() + 5); }
    else if (key === 'ArrowLeft') { e.preventDefault(); seekTo(elapsedNow() - 5); }
  }

  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;
    const on = function (el, type, handler, opts) {
      if (el) el.addEventListener(type, handler, opts || false);
    };

    /* top bar */
    on(dom.brandHome, 'click', onBrandClick);
    dom.viewBtns.forEach(function (btn) {
      on(btn, 'click', function () { switchLibraryView(btn.dataset.view, { user: true }); });
    });
    on(dom.sortBtn, 'click', function (e) { e.stopPropagation(); toggleSortMenu(); });
    dom.sortItems.forEach(function (item) {
      on(item, 'click', function () { applySort(item.dataset.sort); });
    });
    on(dom.layoutBtn, 'click', function (e) { e.stopPropagation(); toggleLayoutMenu(); });
    if (dom.layoutItems) dom.layoutItems.forEach(function (item) {
      on(item, 'click', function () { applyLayout(item.dataset.layout); });
    });
    on(dom.themeBtn, 'click', toggleTheme);
    on(dom.searchBtn, 'click', function () { openSearch(); });
    on(dom.accountBtn, 'click', function () { if (loginOpen) closeLogin(); else openLogin(); });

    /* author recommendations: star, empty state, rail, admin */
    on(dom.recStarBtn, 'click', onRecStarClick);
    on(dom.recEmptyHome, 'click', function () { closeRecommendationView(); });
    on(dom.recEmptyAdmin, 'click', function () { openRecAdmin(); });
    on(dom.recRailTab, 'click', function () {
      if (!recState.currentId || scene !== 'playing') return;
      setRecRailOpen(true);
    });
    on(dom.recRail, 'pointerenter', function () {
      if (!recState.currentId || scene !== 'playing') return;
      setRecRailOpen(true);
    });
    on(dom.recRail, 'pointerleave', function () {
      if (!recState.currentId || scene !== 'playing') return;
      setRecRailOpen(false);
    });
    on(dom.recRailList, 'click', function (e) {
      const item = e.target.closest ? e.target.closest('.rec-rail-item[data-rec-id]') : null;
      if (!item || !recState.currentId || scene !== 'playing') return;
      switchRecommendation(item.dataset.recId);
    });
    on(dom.recAdminGear, 'click', function (e) { e.stopPropagation(); openRecAdmin(); });
    if (dom.recAdminLayer) {
      on(dom.recAdminLayer, 'click', function (e) {
        if (e.target.closest && e.target.closest('[data-close-rec-admin]')) closeRecAdmin();
      });
    }
    on(dom.recAdminGrid, 'click', function (e) {
      if (!e.target.closest) return;
      const add = e.target.closest('[data-rec-add]');
      if (add) { openRecForm('add'); return; }
      const edit = e.target.closest('[data-rec-edit]');
      if (edit) { openRecForm('edit', edit.dataset.recEdit); return; }
      const del = e.target.closest('[data-rec-del]');
      if (del) { deleteRecommendation(del.dataset.recDel); }
    });
    on(dom.recForm, 'submit', function (e) { e.preventDefault(); saveRecForm(); });
    on(dom.recFormSearchBtn, 'click', function () { searchRecForm(); });
    on(dom.recFormSearch, 'keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); searchRecForm(); }
    });
    on(dom.recFormResults, 'click', function (e) {
      const btn = e.target.closest ? e.target.closest('[data-rec-album]') : null;
      if (btn) loadRecFormAlbum(btn.dataset.recAlbum);
    });
    on(dom.recFormPicked, 'click', function (e) {
      if (e.target.closest && e.target.closest('[data-rec-form-clear]')) {
        recState.formAlbum = null;
        renderRecFormPicked(null);
        if (dom.recFormResults) dom.recFormResults.hidden = true;
        recAdminError('');
      }
    });
    on(dom.recFormBack, 'click', function () {
      if (recState.formBusy) return;
      if (dom.recForm) dom.recForm.hidden = true;
      if (dom.recAdminList) dom.recAdminList.hidden = false;
      recAdminError('');
    });
    on(dom.recFormCancel, 'click', function () {
      if (recState.formBusy) return;
      if (dom.recForm) dom.recForm.hidden = true;
      if (dom.recAdminList) dom.recAdminList.hidden = false;
      recAdminError('');
    });

    /* library empty states */
    on(dom.emptySearchBtn, 'click', function () { openSearch(); });
    on(dom.wallSearchBtn, 'click', function () { openSearch(); });
    on(dom.emptyRestoreBtn, 'click', restoreSeeds);
    on(dom.wallRestoreBtn, 'click', restoreSeeds);
    on(dom.wall, 'click', function (e) {
      const tile = e.target.closest ? e.target.closest('.wall-tile') : null;
      if (!tile || busy) return;
      openInspect(tile.dataset.wallId, { origin: 'wall' });
    });
    on(dom.shelf, 'scroll', hideHoverCard, { passive: true });
    bindShelfCameraEvents();

    /* inspect */
    on(dom.inspectLayer, 'pointerdown', onInspectPointerDown);
    on(dom.inspectLayer, 'click', onInspectClick);

    /* dock + player + info panel */
    on(dom.dockActions, 'click', onDockClick);
    on(dom.deck, 'pointerdown', onDeckPointerDown);
    on(dom.deck, 'click', onDeckKeyClick);
    on(dom.panelTracks, 'click', onPanelTrackClick);
    on(dom.playBtn, 'click', togglePlayPause);
    on(dom.prevBtn, 'click', prevTrack);
    on(dom.nextBtn, 'click', nextTrack);
    const autoDiscBtn = byId('autoDiscBtn');
    if (autoDiscBtn) on(autoDiscBtn, 'click', toggleAutoChangeDisc);
    on(dom.muteBtn, 'click', toggleMute);
    on(dom.volume, 'input', function () { setVolume(dom.volume.value, { silent: true }); });
    on(dom.packAllBtn, 'click', function () { putAwayAll(); });
    on(dom.recLibraryBtn, 'click', onRecLibraryClick);
    on(dom.returnPrompt, 'click', function () {
      if (busy || packing.active || !returnReadyNow()) return;
      returnCaseToLibraryView(inspect.origin === 'wall' ? 'wall' : 'shelf');
    });
    if (dom.returnBtn) on(dom.returnBtn, 'click', function () {
      if (busy || packing.active) return;
      returnCaseToLibraryView(inspect.origin === 'wall' ? 'wall' : 'shelf');
    });
    on(dom.progress, 'pointerdown', onProgressPointerDown);
    on(dom.progress, 'keydown', onProgressKeyDown);
    on(AUDIO, 'ended', onAudioEnded);
    on(AUDIO, 'error', onAudioRuntimeError);

    /* account / QR sign-in */
    if (dom.loginLayer) {
      on(dom.loginLayer, 'click', function (e) {
        if (e.target.closest && e.target.closest('[data-close-login]')) closeLogin();
      });
    }
    on(dom.loginRefresh, 'click', function () { startLoginQR(); });
    on(dom.logoutBtn, 'click', onLogoutClick);

    /* search overlay */
    on(dom.searchForm, 'submit', function (e) {
      e.preventDefault();
      if (addBusy) return;
      runSearch(dom.searchInput.value);
    });
    on(dom.searchSuggest, 'click', function (e) {
      if (e.target.closest && e.target.closest('[data-clear-search-history]')) {
        clearSearchHistory();
        return;
      }
      const btn = e.target.closest ? e.target.closest('[data-q]') : null;
      if (!btn || addBusy) return;
      dom.searchInput.value = btn.dataset.q;
      try { dom.searchInput.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
      runSearch(btn.dataset.q);
    });
    on(dom.searchResults, 'click', onSearchResultsClick);
    on(dom.searchLayer, 'click', function (e) {
      const closer = e.target.closest ? e.target.closest('[data-close-search]') : null;
      if (closer) closeSearch();
    });

    /* edge-peek modality: Tab reaches the top bar (keep it pinned); a pointer press releases it */
    on(document, 'keydown', function (e) { if (e.key === 'Tab') topbarKeyFocus = true; }, true);
    on(document, 'pointerdown', function () { topbarKeyFocus = false; }, true);

    /* global pointer tracking + edge peek */
    on(document, 'pointermove', onPointerMove, { passive: true });
    on(document.documentElement, 'pointerleave', onPointerLeaveWindow);
    on(window, 'blur', onPointerLeaveWindow);
    on(window, 'pointerdown', onPointerDownGlobal);
    on(window, 'pointermove', onPointerMoveGlobal, { passive: true });
    on(window, 'pointerup', onPointerUpGlobal);
    on(window, 'pointercancel', onPointerUpGlobal);
    on(document, 'pointerdown', onDocPointerDown, true);
    [dom.topbar, dom.dock].forEach(function (el) {
      if (!el) return;
      on(el, 'pointerenter', scheduleEdge);
      on(el, 'pointerleave', scheduleEdge);
      on(el, 'focusin', scheduleEdge);
      on(el, 'focusout', function () { window.setTimeout(scheduleEdge, 0); });
    });

    on(window, 'resize', onResize);
    on(window, 'keydown', onKeyDown);
  }

  /* ==========================================================================
     BOOT
     ========================================================================== */
  async function boot() {
    if (bootStarted) return;
    bootStarted = true;
    const loaderStarted = performance.now();
    if (dom.loaderRetry) {
      dom.loaderRetry.addEventListener('click', function () { location.reload(); });
    }
    try {
      loadStoredState();
      if (state.volume > 0) lastVolume = state.volume;
      await loadLibraryData();
      // Build the catalog once before libraries initialise so a fresh default
      // library captures the built-in seed albums instead of starting empty.
      buildCatalog();
      if (window.EchosLibraries && typeof window.EchosLibraries.init === 'function') {
        window.EchosLibraries.init({
          refresh: function () { refreshLibraryAfterChange(); }
        });
      }
      const fontsReady = (document.fonts && document.fonts.ready)
        ? document.fonts.ready.catch(function () { /* fall back to system fonts */ })
        : Promise.resolve();
      await Promise.all([
        wait(Math.max(0, 950 - (performance.now() - loaderStarted))),
        Promise.race([fontsReady, wait(1800)])
      ]);
      buildCatalog();
      applyTheme(state.theme, { persist: false });
      applyAudioSettings();

      dom.inspectLayer.hidden = true;
      dom.playerLayer.hidden = true;
      dom.searchLayer.hidden = true;
      dom.searchLayer.inert = true;
      dom.infoPanel.inert = true;
      if (dom.loginLayer) { dom.loginLayer.hidden = true; dom.loginLayer.inert = true; }
      setAccountUI();
      dom.app.classList.remove('is-packing', 'is-peek-top', 'is-peek-dock', 'is-top-visible');
      const initialView = shelfModeAllowed() ? 'shelf' : 'wall';
      state.view = initialView;
      dom.app.dataset.view = initialView;
      dom.shelfScene.hidden = initialView !== 'shelf';
      dom.wallScene.hidden = initialView !== 'wall';
      setAppScene(initialView);

      rebuildShelf(false);
      renderWall();
      updateEmptyStates();
      syncTopbarControls();
      bindEvents();
      setBootReady();
      refreshLoginStatus();
      ensurePublicRecommendations();
      repairStaleDiscsOnBoot();
      repairFallbackPalettesOnBoot();
    } catch (err) {
      showBootError(err);
    }
  }

  boot();
