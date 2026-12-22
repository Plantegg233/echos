/* ==========================================================================
   ECHOS — extras.js
   Tiny, self-contained layer loaded after app.js (classic script, defer).
   It owns:
     · inspect zoom (wheel → --rig-zoom, 0.75–1.9, centre-anchored, resets)
     · fullscreen toggle button in the top bar
     · liner-notes reader overlay ("Read more" under #panelDesc)
     · hover-card hint, dock copy removal, account avatar sync helper
   It never edits shelf / wall / deck behaviour and never sets --rig-scale.
   ========================================================================== */
(function () {
  'use strict';

  var doc = document;
  var app = doc.getElementById('app');
  if (!app) return;

  /* ------------------------------------------------------------------------
     small helpers
     ------------------------------------------------------------------------ */
  function byId(id) { return doc.getElementById(id); }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function toast(msg) {
    if (typeof window.showToast === 'function') {
      try { window.showToast(msg, { plain: true }); return; } catch (err) { /* ignore */ }
    }
  }
  function initialOf(text) {
    var s = String(text == null ? '' : text).trim();
    if (!s) return '♪';
    if (typeof window.letterOf === 'function') {
      try { return window.letterOf(s); } catch (err) { /* fall through */ }
    }
    var m = s.match(/[A-Za-z0-9\u00C0-\u024F]/);
    return (m ? m[0] : s.charAt(0)).toUpperCase();
  }
  function fmt(ms, fallback) {
    if (typeof window.fmtDuration === 'function') {
      try { return window.fmtDuration(ms, fallback); } catch (err) { /* fall through */ }
    }
    return fallback || '—';
  }
  function catalogList() {
    try {
      if (window.Echos && Array.isArray(window.Echos.catalog)) return window.Echos.catalog;
    } catch (err) { /* ignore */ }
    return [];
  }
  function sceneName() {
    try { return (window.Echos && window.Echos.scene) || app.dataset.scene || ''; } catch (err) { return ''; }
  }
  function inspectAlbumId() {
    try {
      return (window.Echos && window.Echos.inspect && window.Echos.inspect.albumId) || '';
    } catch (err) { return ''; }
  }
  function overlayOpen() {
    try {
      if (doc.querySelector('.search-layer.is-open, .login-layer.is-open, .menu:not([hidden]), .topbar [aria-expanded="true"]')) return true;
    } catch (err) { /* ignore */ }
    return false;
  }

  /* ========================================================================
     1 · FULLSCREEN
     ======================================================================== */
  var FS_ENTER = '<svg class="fs-ico fs-ico--enter" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
  var FS_EXIT = '<svg class="fs-ico fs-ico--exit" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>';
  var fsBtn = null;

  function fsElement() {
    return doc.fullscreenElement || doc.webkitFullscreenElement || null;
  }
  function fsRequest() {
    var root = doc.documentElement;
    return root.requestFullscreen || root.webkitRequestFullscreen || null;
  }
  function fsExit() {
    return doc.exitFullscreen || doc.webkitExitFullscreen || null;
  }
  function fsSupported() {
    var enabled = doc.fullscreenEnabled;
    if (typeof enabled !== 'boolean') enabled = doc.webkitFullscreenEnabled;
    if (enabled === false) return false;
    return typeof fsRequest() === 'function' && typeof fsExit() === 'function';
  }
  function fsSync() {
    if (!fsBtn) return;
    var on = !!fsElement();
    fsBtn.dataset.fullscreen = on ? 'on' : 'off';
    var label = on ? '退出全屏' : '进入全屏';
    fsBtn.setAttribute('aria-label', label);
    fsBtn.title = label;
  }
  function fsFail() {
    toast('当前环境无法切换全屏');
    fsSync();
  }
  function fsToggle() {
    var p;
    try {
      if (fsElement()) {
        var exit = fsExit();
        if (!exit) return;
        p = exit.call(doc);
      } else {
        var req = fsRequest();
        if (!req) return;
        p = req.call(doc.documentElement);
      }
    } catch (err) { fsFail(); return; }
    if (p && typeof p.then === 'function') p.then(fsSync, fsFail);
    window.setTimeout(fsSync, 70);
  }
  function mountFullscreen() {
    var accountBtn = byId('accountBtn');
    if (!accountBtn || !accountBtn.parentNode) return;
    fsBtn = byId('fullscreenBtn');
    if (!fsBtn) {
      fsBtn = doc.createElement('button');
      fsBtn.id = 'fullscreenBtn';
      fsBtn.type = 'button';
      fsBtn.className = 'theme-btn fullscreen-btn';
      fsBtn.innerHTML = FS_ENTER + FS_EXIT;
      fsBtn.dataset.fullscreen = 'off';
      fsBtn.setAttribute('aria-label', '进入全屏');
      fsBtn.title = '进入全屏';
      accountBtn.parentNode.insertBefore(fsBtn, accountBtn);
    }
    if (!fsSupported()) {
      /* graceful degradation: no Fullscreen API → keep the control hidden */
      fsBtn.hidden = true;
      return;
    }
    fsBtn.addEventListener('click', fsToggle);
    doc.addEventListener('fullscreenchange', fsSync);
    doc.addEventListener('webkitfullscreenchange', fsSync);
    fsSync();
  }

  /* ========================================================================
     2 · LINER-NOTES READER
     ======================================================================== */
  var LINER_HTML = [
    '<div class="liner-backdrop" data-close-liner></div>',
    /* opaque paper veil: covers the one-off blur pass, then fades to reveal it */
    '<div class="liner-wash" aria-hidden="true"></div>',
    '<div class="liner-panel" id="linerPanel" role="dialog" aria-modal="true" aria-labelledby="linerTitle" tabindex="-1">',
      '<button class="liner-close" id="linerClose" type="button" aria-label="关闭完整介绍" data-close-liner>',
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
      '</button>',
      '<div class="liner-scroll" id="linerScroll" tabindex="0">',
        '<div class="liner-rec-stamps" id="linerRecStamps" aria-live="polite" hidden></div>',
        '<header class="liner-head">',
          '<div class="liner-sleeve" id="linerSleeve">',
            '<img id="linerCover" alt="" decoding="async">',
            '<span class="liner-sleeve-fallback" id="linerCoverFallback" aria-hidden="true"></span>',
          '</div>',
          '<div class="liner-copy">',
            '<p class="liner-kicker">Liner notes<span>完整介绍</span></p>',
            '<h2 class="liner-title" id="linerTitle"></h2>',
            '<p class="liner-sub" id="linerSub"></p>',
            '<div class="liner-meta" id="linerMeta"></div>',
          '</div>',
        '</header>',
        '<div class="liner-rule" aria-hidden="true"></div>',
        '<div class="liner-story">',
          '<p class="liner-label">The story<em>专辑故事</em></p>',
          '<p class="liner-body" id="linerBody" hidden></p>',
          '<div class="liner-empty" id="linerEmpty" hidden>',
            '<h3 class="liner-empty-title">No liner notes.<em>暂无完整介绍</em></h3>',
            '<p class="liner-empty-copy">这张专辑暂时还没有收录完整的文字介绍。你可以先从下面的唱片信息开始了解它，或稍后再来看看。</p>',
            '<dl class="liner-facts" id="linerFacts"></dl>',
          '</div>',
        '</div>',
        '<section class="liner-tracks-wrap" id="linerTracksWrap" aria-label="曲目">',
          '<p class="liner-label">Record<em>曲目</em></p>',
          '<ol class="liner-tracks" id="linerTracks"></ol>',
        '</section>',
      '</div>',
    '</div>'
  ].join('');

  var linerLayer = null;
  var linerScroll = null;
  var linerClose = null;
  var linerOpen = false;
  var linerLastFocus = null;
  var linerTimer = 0;
  var linerAlbum = null;
  var linerFactsObserver = null;
  /* Long liner notes stop after LINER_FOLD_CHARS characters and end with
     "… 显示更多".  Pressing it fades the ellipsis / button and reveals the rest
     of the story in one top-to-bottom pass while the paragraph's growing height
     slides the track list down; the reading position is kept (scroll anchored).
     There is no way back to the folded state in this view — closing and
     reopening the liner starts folded again.

     Tunables for m10592-6 ("增加150最小字数"; user confirmed m10699:
     "默认650字，点击「显示更多」后显示全部原文"):
       LINER_FOLD_CHARS  preview length before "… 显示更多" (500 + 150 = 650).
       LINER_FOLD_MIN    guard so a mis-configured CHARS can never fold really
                         short stories; the effective fold point is
                         Math.max(CHARS, MIN).
     With the values below a story folds only when it is longer than 650
     characters, the preview is exactly 650 code points, and expanding shows
     the stored text verbatim with no ellipsis truncation. */
  var LINER_FOLD_CHARS = 650;
  var LINER_FOLD_MIN = 150;
  var LINER_REVEAL_STEP = 34;
  var linerFullText = '';
  var linerExpanded = false;
  var linerExpanding = false;
  var linerExpandDelay = 0;
  var linerExpandTimer = 0;

  /* Keep one veil layer in the overlay, right above the backdrop and below the
     panel.  The backdrop's blur stays at full strength while the veil fades,
     so the blur is never animated (animating opacity on a backdrop-filter
     element makes Chromium drop the blur until the transition ends). */
  function ensureWash(layer, className, beforeEl) {
    if (!layer) return null;
    var wash = layer.querySelector('.' + className);
    if (!wash) {
      wash = doc.createElement('div');
      wash.className = className;
      wash.setAttribute('aria-hidden', 'true');
      if (beforeEl && beforeEl.parentNode === layer) layer.insertBefore(wash, beforeEl);
      else layer.appendChild(wash);
    }
    return wash;
  }

  function mountWashes() {
    var searchLayer = byId('searchLayer');
    if (searchLayer) ensureWash(searchLayer, 'search-wash', searchLayer.querySelector('.search-panel'));
  }

  function mountLiner() {
    if (byId('linerLayer')) {
      linerLayer = byId('linerLayer');
    } else {
      linerLayer = doc.createElement('section');
      linerLayer.id = 'linerLayer';
      linerLayer.className = 'liner-layer';
      linerLayer.hidden = true;
      linerLayer.inert = true;
      linerLayer.setAttribute('aria-hidden', 'true');
      linerLayer.innerHTML = LINER_HTML;
      app.appendChild(linerLayer);
    }
    /* the backdrop cross-fade needs a wash layer above the pre-blurred backdrop */
    ensureWash(linerLayer, 'liner-wash', byId('linerPanel'));
    linerScroll = byId('linerScroll');
    linerClose = byId('linerClose');
    linerLayer.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('[data-close-liner]') : null;
      if (t) {
        e.preventDefault();
        closeLiner();
      }
    });
    window.addEventListener('echos:recommendations', function () {
      if (linerOpen && linerAlbum && linerLayer) fillLinerRecs(linerAlbum);
    });
    /* the fallback facts grid can change width when the liner panel resizes
       (viewport, open/close); re-fit the merged filler cell when it does */
    var factsEl = byId('linerFacts');
    if (factsEl && !factsEl.dataset.fillObserved && typeof window.ResizeObserver === 'function') {
      factsEl.dataset.fillObserved = '1';
      linerFactsObserver = new window.ResizeObserver(function () { syncLinerFactsFill(); });
      linerFactsObserver.observe(factsEl);
    }
  }

  function setLinerCover(album, initial) {
    var sleeve = byId('linerSleeve');
    var img = byId('linerCover');
    var fallback = byId('linerCoverFallback');
    if (!sleeve || !img || !fallback) return;
    sleeve.classList.remove('is-broken');
    fallback.textContent = initial;
    fallback.hidden = true;
    img.hidden = true;
    img.removeAttribute('alt');
    var url = '';
    if (typeof window.coverUrl === 'function') {
      try { url = window.coverUrl(album, 700) || ''; } catch (err) { url = ''; }
    }
    if (!url) {
      img.removeAttribute('src');
      fallback.hidden = false;
      return;
    }
    img.alt = (album.name || 'Album') + ' · cover';
    img.onload = function () {
      sleeve.classList.remove('is-broken');
      img.hidden = false;
      fallback.hidden = true;
    };
    img.onerror = function () {
      sleeve.classList.add('is-broken');
      img.hidden = true;
      fallback.hidden = false;
    };
    img.hidden = false;
    img.src = url;
  }

  function recMs(rec) {
    if (!rec) return 0;
    var t = Date.parse(String(rec.recommendedAt || ''));
    if (!isFinite(t) && rec.date) {
      var time = String(rec.time || '00:00:00');
      if (/^\d{2}:\d{2}$/.test(time)) time += ':00';
      t = Date.parse(String(rec.date) + 'T' + time + '+08:00');
    }
    return isFinite(t) ? t : 0;
  }

  function recBeijingDate(rec) {
    var date = rec && rec.date ? String(rec.date) : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) && rec && rec.recommendedAt) {
      var t = Date.parse(String(rec.recommendedAt));
      if (isFinite(t)) date = new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 10);
    }
    return date;
  }

  function recShortDate(rec) {
    var date = recBeijingDate(rec);
    return date ? date.slice(2).replace(/-/g, '.') : '';
  }

  function recTimeLabel(rec) {
    if (!rec) return '';
    var s = rec.time ? String(rec.time) : '';
    if (/^\d{2}:\d{2}$/.test(s)) s += ':00';
    if (/^\d{2}:\d{2}:\d{2}$/.test(s)) return s;
    var t = Date.parse(String(rec.recommendedAt || ''));
    if (!isFinite(t)) return '';
    return new Date(t + 8 * 3600 * 1000).toISOString().slice(11, 19);
  }

  function recOrdinalMark(n) {
    if (window.Echos && typeof window.Echos.recOrdinalWord === 'function') {
      try { return window.Echos.recOrdinalWord(n); } catch (err) { /* ignore */ }
    }
    var num = Math.max(1, Math.floor(Number(n) || 1));
    var total = num - 1;
    if (!total) return '';
    var digits = ['', '又', '双', '叒'];
    var out = '';
    while (total >= 4) {
      out += '叕';
      total -= 4;
    }
    return out + digits[total % 4];
  }

  function fillLinerRecs(album) {
    var recs = [];
    try {
      if (window.Echos && typeof window.Echos.recommendationsFor === 'function') recs = window.Echos.recommendationsFor(album) || [];
    } catch (err) { recs = []; }
    if ((!Array.isArray(recs) || !recs.length) && album && album.recommendation) recs = [album.recommendation];
    recs = (Array.isArray(recs) ? recs : []).filter(function (r) { return r && r.reason; }).slice().sort(function (a, b) {
      return recMs(b) - recMs(a) || (Number(b.ordinal) || 0) - (Number(a.ordinal) || 0);
    });

    var panel = byId('linerPanel');
    var stamps = byId('linerRecStamps');
    var storyEl = linerLayer ? linerLayer.querySelector('.liner-story') : null;
    var recBox = byId('linerRec');
    if (!recs.length) {
      if (panel) panel.classList.remove('has-rec-stamps');
      if (stamps) { stamps.hidden = true; stamps.innerHTML = ''; }
      if (recBox) { recBox.hidden = true; recBox.innerHTML = ''; }
      return;
    }

    if (panel) panel.classList.add('has-rec-stamps');
    if (stamps) {
      stamps.hidden = false;
      stamps.innerHTML = recs.map(function (rec, i) {
        var n = Number(rec.ordinal) || (recs.length - i);
        var dateText = recShortDate(rec);
        return '<p class="liner-rec-stamp">茄 在 ' + escHtml(dateText) + ' ' +
          escHtml(recOrdinalMark(n)) + '推荐了这张专辑！</p>';
      }).join('');
    }
    if (!recBox && storyEl) {
      recBox = doc.createElement('section');
      recBox.id = 'linerRec';
      recBox.className = 'liner-rec';
      storyEl.insertBefore(recBox, storyEl.firstChild);
    }
    if (recBox) {
      recBox.hidden = false;
      recBox.innerHTML = recs.map(function (rec, i) {
        var n = Number(rec.ordinal) || (recs.length - i);
        var date = recBeijingDate(rec);
        var time = recTimeLabel(rec);
        var when = [date, time].filter(Boolean).join(' ');
        return '<article class="liner-rec-entry">' +
          '<p class="liner-rec-meta"><span>第 ' + n + ' 次推荐</span>' +
            (when ? '<time>' + escHtml(when) + '</time>' : '') + '</p>' +
          '<p class="liner-rec-reason">' + escHtml(String(rec.reason)).replace(/\n/g, '<br>') + '</p>' +
        '</article>';
      }).join('');
    }
  }

  /* ---- fallback facts table: merged, diagonally hatched leftover cell --------
     On wide panels five compact facts share the first row and the Style (or
     Label) cell gets a ~1.9x wide column, so three long genre tags wrap to at
     most two lines and the whole row is not stretched by one tall cell.  On
     narrow panels the grid falls back to uniform auto-fit columns at least
     96px wide.  When the fact count does not fill the last row, a single
     filler cell spans the leftover columns so the panel itself shows through
     (with fine diagonal lines) instead of a large block of the old line-colour
     background.  The column count mirrors the template set below, gap 0. */
  var LINER_FACT_MIN = 96;
  var LINER_FACT_WIDE_MIN = 540;

  function syncLinerFactsFill() {
    var factsEl = byId('linerFacts');
    if (!factsEl) return;
    var fill = factsEl.querySelector('.liner-fact-fill');
    if (!fill) return;
    var count = Number(factsEl.dataset.factCount) || 0;
    var width = factsEl.clientWidth || 0;
    if (!count || !width) return;
    var cols;
    if (width >= LINER_FACT_WIDE_MIN && count >= 5) {
      /* five compact cells; the last column is wide enough for the Style cell
         (or the Label when a style is missing).  A seventh fact (Label) wraps
         to row two and the hatch covers the rest of that row. */
      var wideCol = count >= 6;
      factsEl.style.gridTemplateColumns = wideCol
        ? 'repeat(5, minmax(0, 1fr)) minmax(150px, 1.9fr)'
        : 'repeat(5, minmax(0, 1fr))';
      cols = wideCol ? 6 : 5;
    } else {
      factsEl.style.gridTemplateColumns = '';
      /* auto-fit collapses columns when there are fewer facts than columns, so
         the effective column count is capped by the fact count */
      var auto = Math.max(1, Math.floor(width / LINER_FACT_MIN));
      cols = Math.max(1, Math.min(auto, count));
    }
    var rest = count % cols;
    var span = rest ? cols - rest : 0;
    if (span) {
      fill.hidden = false;
      fill.style.gridColumn = 'span ' + span;
    } else {
      fill.hidden = true;
      fill.style.gridColumn = '';
    }
  }

  /* ---- track list helpers: multi-disc grouping ------------------------------- */
  function linerTrackDisc(t) {
    var d = Number(t && t.disc);
    return Number.isFinite(d) && d > 0 ? Math.floor(d) : 1;
  }
  function linerTrackNo(t, fallback) {
    var n = Number(t && t.no);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
  }
  function linerTrackHtml(t, no) {
    var name = (t && t.name) || 'Untitled';
    var dur = fmt(t && t.durationMs, '—');
    return '<li class="liner-track"><span class="liner-track-no">' + String(no).padStart(2, '0') + '</span><span class="liner-track-name">' + escHtml(name) + '</span><span class="liner-track-dur">' + escHtml(dur) + '</span></li>';
  }

  /* ---- long liner notes: truncate, then reveal the rest in one pass -------- */
  /* Newlines survive untouched: the body is plain text rendered with
     white-space: pre-wrap.  The cut never splits a Latin word in half (CJK can
     break anywhere) and trailing whitespace / weak punctuation is dropped
     before the ellipsis, but every dropped code point comes back once the
     story is expanded. */
  function linerFoldPlan(text) {
    var chars = Array.from ? Array.from(text) : text.split('');
    /* m10592-6 / m10699: a story folds only past the effective fold point
       (max of the two constants) and the preview is exactly LINER_FOLD_CHARS
       code points, so the "650字" default is deterministic.  No word-boundary
       or punctuation trimming: the "… 显示更多" control marks the cut and
       expanding renders the stored text verbatim (renderLinerReveal finishes a
       word that straddles the cut inside the static prefix, so the cut word is
       never split across nodes). */
    var limit = Math.max(LINER_FOLD_CHARS, LINER_FOLD_MIN);
    if (chars.length <= limit) return null;
    var cut = Math.min(LINER_FOLD_CHARS, chars.length - 1);
    return { showLen: cut, shown: chars.slice(0, cut).join(''), total: chars.length };
  }

  function prefersReducedMotion() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
    catch (err) { return false; }
  }

  /* Folded state: [opening LINER_FOLD_CHARS characters] … [显示更多]. */
  function renderLinerFolded(body, plan) {
    body.textContent = '';
    body.appendChild(doc.createTextNode(plan.shown));
    var dots = doc.createElement('span');
    dots.className = 'liner-ellipsis';
    dots.textContent = '…';
    body.appendChild(dots);
    var more = doc.createElement('button');
    more.type = 'button';
    more.className = 'liner-more';
    more.textContent = '显示更多';
    more.addEventListener('click', expandLiner);
    body.appendChild(more);
  }

  /* Expanded state: the visible prefix stays put; every remaining code point is
     wrapped in small inline chunks so the tail can fade in from the top while
     the paragraph's growing height clips it in line by line. */
  function renderLinerReveal(body, plan) {
    var chars = Array.from(linerFullText);
    var frag = doc.createDocumentFragment();
    /* The folded preview is exactly LINER_FOLD_CHARS code points, so it may end
       in the middle of a Latin word.  In the expanded view finish that word in
       the static prefix: the word then lives in one node and can never be
       line-broken mid-word at the prefix / first-chunk edge. */
    var wordChar = /[A-Za-z0-9\u00C0-\u024F']/;
    var start = plan.showLen;
    while (start < chars.length && wordChar.test(chars[start - 1]) && wordChar.test(chars[start])) start++;
    frag.appendChild(doc.createTextNode(chars.slice(0, start).join('')));
    var chunk = '';
    var index = 0;
    var flush = function () {
      if (!chunk) return;
      var span = doc.createElement('span');
      span.className = 'liner-reveal';
      span.style.setProperty('--liner-i', String(Math.min(index, 12)));
      span.textContent = chunk;
      frag.appendChild(span);
      chunk = '';
      index++;
    };
    for (var i = start; i < chars.length; i++) {
      chunk += chars[i];
      var next = chars[i + 1];
      /* Prefer a whitespace boundary so a Latin word is never split between
         two chunks (and therefore never broken across lines at a span edge).
         CJK has no spaces, so a chunk simply runs to 34–46 code points; an
         unbroken token (a URL, an id) is cut only once it grows past that. */
      var longChunk = chunk.length >= LINER_REVEAL_STEP;
      if (chars[i] === '\n' || (longChunk && (!next || /\s/.test(next) || chunk.length >= LINER_REVEAL_STEP + 12))) flush();
    }
    flush();
    body.textContent = '';
    body.appendChild(frag);
  }

  function clearLinerExpandStyle() {
    window.clearTimeout(linerExpandDelay);
    window.clearTimeout(linerExpandTimer);
    var body = byId('linerBody');
    var scroll = byId('linerScroll');
    if (body) {
      body.removeEventListener('transitionend', onLinerExpandEnd);
      body.style.transition = '';
      body.style.height = '';
      body.style.overflow = '';
    }
    if (scroll && scroll.dataset.anchorOff === '1') {
      scroll.style.overflowAnchor = '';
      delete scroll.dataset.anchorOff;
    }
  }

  function finishLinerExpand() {
    clearLinerExpandStyle();
    linerExpanding = false;
    /* the "显示更多" button is gone now — continue from the reader itself
       without moving the viewport */
    var scroll = byId('linerScroll');
    var active = doc.activeElement;
    if (scroll && (!active || active === doc.body)) {
      try { scroll.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
    }
  }

  function onLinerExpandEnd(ev) {
    if (!linerExpanding) return;
    var body = byId('linerBody');
    if (!body || ev.target !== body || ev.propertyName !== 'height') return;
    finishLinerExpand();
  }

  function expandLiner() {
    if (linerExpanded || linerExpanding || !linerFullText) return;
    var plan = linerFoldPlan(linerFullText);
    var body = byId('linerBody');
    if (!plan || !body) return;
    var scroll = byId('linerScroll');
    var reduce = prefersReducedMotion();
    /* keep the reading position: stop the scroller from re-anchoring itself
       while the paragraph grows above / below the viewport */
    var anchor = 0;
    if (scroll) {
      scroll.style.overflowAnchor = 'none';
      scroll.dataset.anchorOff = '1';
    }
    linerExpanded = true;
    linerExpanding = true;
    window.clearTimeout(linerExpandDelay);
    window.clearTimeout(linerExpandTimer);
    var more = body.querySelector('.liner-more');
    var dots = body.querySelector('.liner-ellipsis');
    var start = function () {
      if (!linerOpen || !linerExpanded) return;
      anchor = scroll ? scroll.scrollTop : 0;
      var from = body.getBoundingClientRect().height;
      renderLinerReveal(body, plan);
      if (scroll) scroll.scrollTop = anchor;
      if (reduce) { finishLinerExpand(); return; }
      body.style.transition = 'none';
      body.style.overflow = 'hidden';
      body.style.height = 'auto';
      var to = body.getBoundingClientRect().height;
      /* nothing to slide (e.g. the hidden tail fits on the same last line):
         settle at once so the anchor override and inline height do not linger */
      if (Math.abs(to - from) < 0.5) { finishLinerExpand(); return; }
      /* 0.5s for ordinary stories; a little longer only when full-length
         liner notes add many lines, so the line-by-line wipe stays readable */
      var dur = Math.max(0.5, Math.min(1.2, 0.34 + (to - from) / 3200));
      body.style.height = from + 'px';
      void body.offsetHeight;
      body.style.transition = 'height ' + dur.toFixed(2) + 's cubic-bezier(.22, .75, .2, 1)';
      body.style.height = to + 'px';
      if (scroll) scroll.scrollTop = anchor;
      body.addEventListener('transitionend', onLinerExpandEnd);
      linerExpandTimer = window.setTimeout(finishLinerExpand, dur * 1000 + 260);
    };
    if (reduce) { start(); return; }
    /* the ellipsis and "显示更多" fade out first, then the rest appears */
    if (more) { more.disabled = true; more.classList.add('is-fading'); }
    if (dots) dots.classList.add('is-fading');
    linerExpandDelay = window.setTimeout(start, 170);
  }

  function fillLiner(album) {
    var title = album.name || 'Untitled';
    var initial = initialOf(title);
    var artist = album.artist || '—';
    var year = album.releaseYear ? String(album.releaseYear) : '';
    var tracks = Array.isArray(album.tracks) ? album.tracks : [];
    var totalMs = 0;
    tracks.forEach(function (t) { totalMs += Number(t && t.durationMs) || 0; });
    var total = fmt(totalMs, '—');

    var panel = byId('linerPanel');
    if (panel) panel.dataset.initial = initial;
    var titleEl = byId('linerTitle');
    if (titleEl) titleEl.textContent = title;

    var sub = '<strong>' + escHtml(artist) + '</strong>';
    if (year) sub += '<i>·</i>' + escHtml(year);
    sub += '<i>·</i>' + tracks.length + ' tracks';
    var subEl = byId('linerSub');
    if (subEl) subEl.innerHTML = sub;

    var chips = [];
    if (album.catalog) chips.push('Catalog <b>' + escHtml(album.catalog) + '</b>');
    if (year) chips.push('Year <b>' + escHtml(year) + '</b>');
    chips.push('Tracks <b>' + tracks.length + '</b>');
    chips.push('Total <b>' + escHtml(total) + '</b>');
    var styleTags = (Array.isArray(album.tags) ? album.tags : [])
      .map(function (tag) { return String(tag == null ? '' : tag).trim(); })
      .filter(Boolean);
    var style = styleTags.join(' · ');
    /* the fallback facts table only has room for three genre tags; the chips
       above still list every tag */
    var styleFacts = styleTags.slice(0, 3).join(' · ');
    if (style) chips.push('Style <b>' + escHtml(style) + '</b>');
    if (album.company) chips.push('Label <b>' + escHtml(album.company) + '</b>');
    var metaEl = byId('linerMeta');
    if (metaEl) metaEl.innerHTML = chips.map(function (c) { return '<span class="liner-chip">' + c + '</span>'; }).join('');

    /* Author's recommendations belong with the liner notes. The modal shows
       the full history; the right-hand panel only switches to a reason while
       the listener is inside the recommendation flow. */
    fillLinerRecs(album);

    var raw = album.description == null ? '' : String(album.description);
    var text = raw.replace(/\r\n?/g, '\n').trim();
    var body = byId('linerBody');
    var empty = byId('linerEmpty');
    /* every album starts folded after LINER_FOLD_CHARS characters; a short text
       shows in full with no "显示更多" at all */
    clearLinerExpandStyle();
    linerExpanding = false;
    linerFullText = text;
    linerExpanded = false;
    var foldPlan = text ? linerFoldPlan(text) : null;
    if (text) {
      if (body) {
        if (foldPlan) renderLinerFolded(body, foldPlan);
        else body.textContent = text;
        body.hidden = false;
      }
      if (empty) empty.hidden = true;
    } else {
      if (body) { body.textContent = ''; body.hidden = true; }
      if (empty) empty.hidden = false;
      var factsEl = byId('linerFacts');
      if (factsEl) {
        var facts = [
          ['Artist', artist],
          ['Released', year || '—'],
          ['Catalogue', album.catalog || '—'],
          ['Tracks', String(tracks.length)],
          ['Total time', total]
        ];
        if (styleFacts) facts.push(['Style', styleFacts, 'is-style']);
        if (album.company) facts.push(['Label', album.company, 'is-label']);
        factsEl.dataset.factCount = String(facts.length);
        factsEl.innerHTML = facts.map(function (f) {
          return '<div class="liner-fact' + (f[2] ? ' ' + f[2] : '') + '"><dt>' + escHtml(f[0]) + '</dt><dd>' + escHtml(f[1]) + '</dd></div>';
        }).join('') + '<div class="liner-fact-fill" aria-hidden="true" hidden></div>';
        syncLinerFactsFill();
      }
    }

    var tracksWrap = byId('linerTracksWrap');
    var list = byId('linerTracks');
    if (tracks.length) {
      if (list) {
        /* group by disc (ascending), keeping each disc's track order.  A
           single-disc album — or old data without `disc` — stays the flat
           two-column list it always was. */
        var groups = [];
        var byDisc = {};
        tracks.forEach(function (t) {
          var disc = linerTrackDisc(t);
          if (!byDisc[disc]) { byDisc[disc] = []; groups.push(disc); }
          byDisc[disc].push(t);
        });
        groups.sort(function (a, b) { return a - b; });
        if (groups.length > 1) {
          list.classList.add('is-multi');
          list.innerHTML = groups.map(function (disc) {
            var inner = byDisc[disc].map(function (t, i) {
              /* Each disc restarts at 01, even for legacy cumulative `no`. */
              return linerTrackHtml(t, i + 1);
            }).join('');
            return '<li class="liner-disc-group"><p class="liner-disc-title">Disc ' + escHtml(disc) + '</p><ol class="liner-disc-tracks">' + inner + '</ol></li>';
          }).join('');
        } else {
          list.classList.remove('is-multi');
          list.innerHTML = byDisc[groups[0]].map(function (t, i) {
            return linerTrackHtml(t, linerTrackNo(t, i + 1));
          }).join('');
        }
      }
      if (tracksWrap) tracksWrap.hidden = false;
    } else {
      if (list) {
        list.innerHTML = '';
        list.classList.remove('is-multi');
      }
      if (tracksWrap) tracksWrap.hidden = true;
    }

    setLinerCover(album, initial);
  }

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function openLiner(album) {
    if (!linerLayer || !album) return;
    linerAlbum = album;
    fillLiner(album);
    if (window.Echos && typeof window.Echos.ensureRecommendations === 'function') {
      try { window.Echos.ensureRecommendations(); } catch (err) { /* ignore */ }
    }
    var active = doc.activeElement;
    linerLastFocus = active && active !== doc.body ? active : null;
    window.clearTimeout(linerTimer);
    linerLayer.hidden = false;
    linerLayer.inert = false;
    linerLayer.setAttribute('aria-hidden', 'false');
    syncLinerFactsFill();
    void linerLayer.offsetWidth;
    linerLayer.classList.add('is-open');
    linerOpen = true;
    if (linerScroll) linerScroll.scrollTop = 0;
    window.requestAnimationFrame(function () {
      if (!linerOpen || !linerScroll) return;
      try { linerScroll.focus({ preventScroll: true }); } catch (err) { linerScroll.focus(); }
    });
  }

  function closeLiner() {
    if (!linerLayer || !linerOpen) return;
    linerOpen = false;
    clearLinerExpandStyle();
    linerExpanding = false;
    linerLayer.classList.remove('is-open');
    linerLayer.setAttribute('aria-hidden', 'true');
    linerLayer.inert = true;
    window.clearTimeout(linerTimer);
    linerTimer = window.setTimeout(function () {
      if (!linerOpen) linerLayer.hidden = true;
    }, 440);
    var back = linerLastFocus;
    linerLastFocus = null;
    if (back && doc.contains(back) && typeof back.focus === 'function') {
      try { back.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
    }
  }

  function albumForPanel() {
    var list = catalogList();
    var i;
    /* Resolve the album that is actually on stage first: recommendations keep
       their own lookup and may reuse an ECH code, so a catalog-only lookup
       would open the wrong liner notes. */
    var id = '';
    try {
      id = (window.Echos && window.Echos.player && window.Echos.player.albumId) || inspectAlbumId() || '';
    } catch (err) { id = ''; }
    if (id && typeof window.getAlbum === 'function') {
      var hit = null;
      try { hit = window.getAlbum(id); } catch (err) { hit = null; }
      if (hit) return hit;
    }
    var catEl = byId('panelCatalog');
    var cat = catEl ? String(catEl.textContent || '').trim().toLowerCase() : '';
    if (cat) {
      for (i = 0; i < list.length; i++) {
        if (list[i] && String(list[i].catalog || '').toLowerCase() === cat) return list[i];
      }
    }
    var titleEl = byId('panelTitle');
    var title = titleEl ? String(titleEl.textContent || '').trim() : '';
    if (title) {
      for (i = 0; i < list.length; i++) {
        if (list[i] && list[i].name === title) return list[i];
      }
    }
    return null;
  }

  function openPanelLiner() {
    var album = albumForPanel();
    if (album) openLiner(album);
    else toast('还没有可查看的专辑');
  }

  function mountPanelReader() {
    var desc = byId('panelDesc');
    if (!desc || !desc.parentNode) return;
    var btn = byId('panelDescMore');
    if (!btn) {
      btn = doc.createElement('button');
      btn.id = 'panelDescMore';
      btn.type = 'button';
      btn.className = 'panel-more';
      btn.setAttribute('aria-haspopup', 'dialog');
      btn.innerHTML = '<span>Read the full story</span><em>完整介绍</em><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h13M13 6.5l5.5 5.5L13 17.5"/></svg>';
      desc.insertAdjacentElement('afterend', btn);
    }
    if (btn.dataset.bound === '1') return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', openPanelLiner);
    desc.dataset.reader = 'true';
    desc.title = '查看完整介绍';
    desc.addEventListener('click', function () {
      if (desc.dataset.reader === 'true') openPanelLiner();
    });
  }

  /* ========================================================================
     3 · HOVER-CARD HINT
     ======================================================================== */
  function mountHoverHint() {
    var card = byId('hoverCard');
    if (!card || card.querySelector('.hover-hint')) return;
    var hint = doc.createElement('p');
    hint.className = 'hover-hint';
    hint.innerHTML = '<span>Click to inspect</span><em>·</em><span>播放后查看完整介绍</span>';
    var palette = card.querySelector('.hover-palette');
    if (palette && palette.parentNode === card) palette.insertAdjacentElement('afterend', hint);
    else card.appendChild(hint);
  }

  /* ========================================================================
     4 · DOCK — remove the copy column, keep the button group only
     ======================================================================== */
  function stripDockCopy() {
    var inner = byId('dockInner');
    if (!inner) return;
    var kids = Array.prototype.slice.call(inner.children);
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].classList && kids[i].classList.contains('dock-copy')) {
        if (kids[i].parentNode) kids[i].parentNode.removeChild(kids[i]);
      }
    }
  }
  function mountDockTidy() {
    var inner = byId('dockInner');
    if (!inner) return;
    stripDockCopy();
    if (typeof window.MutationObserver !== 'function') return;
    var obs = new window.MutationObserver(stripDockCopy);
    obs.observe(inner, { childList: true });
  }

  /* ========================================================================
     5 · INSPECT ZOOM — wheel over #inspectLayer drives --rig-zoom
     ======================================================================== */
  var ZOOM_MIN = 0.75;
  var ZOOM_MAX = 1.9;
  var ZOOM_RATE = 0.0011;
  var rigZoom = 1;
  var zoomAlbumId = '';
  var zoomClassTimer = 0;
  var zoomLayer = null;
  var zoomRig = null;

  function paintZoom() {
    if (!zoomRig) return;
    zoomRig.style.setProperty('--rig-zoom', String(Math.round(rigZoom * 1000) / 1000));
    if (zoomLayer) {
      zoomLayer.classList.add('is-rig-zooming');
      window.clearTimeout(zoomClassTimer);
      zoomClassTimer = window.setTimeout(function () {
        if (zoomLayer) zoomLayer.classList.remove('is-rig-zooming');
      }, 240);
    }
  }
  function resetZoom() {
    window.clearTimeout(zoomClassTimer);
    rigZoom = 1;
    if (zoomRig) zoomRig.style.removeProperty('--rig-zoom');
    if (zoomLayer) zoomLayer.classList.remove('is-rig-zooming');
    zoomAlbumId = '';
  }
  function onZoomWheel(e) {
    if (sceneName() !== 'inspect') return;
    if (e.ctrlKey || e.metaKey) return;
    var id = inspectAlbumId();
    if (id !== zoomAlbumId) {
      /* a new album slid under the lens → start from its own neutral framing */
      resetZoom();
      zoomAlbumId = id;
    }
    var unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 380 : 1;
    var delta = (e.deltaY || 0) * unit;
    e.preventDefault();
    if (!delta) return;
    rigZoom = clamp(rigZoom * Math.exp(-delta * ZOOM_RATE), ZOOM_MIN, ZOOM_MAX);
    paintZoom();
  }
  function syncZoomWithScene() {
    if (!zoomRig) return;
    var inInspect = sceneName() === 'inspect';
    if (!inInspect) {
      if (rigZoom !== 1 || zoomRig.style.getPropertyValue('--rig-zoom')) {
        resetZoom();
      } else {
        zoomAlbumId = '';
      }
      return;
    }
    var id = inspectAlbumId();
    if (id && id !== zoomAlbumId) {
      if (zoomAlbumId) resetZoom();
      zoomAlbumId = id;
    }
  }
  function mountZoom() {
    zoomLayer = byId('inspectLayer');
    zoomRig = byId('inspectRig');
    if (!zoomLayer || !zoomRig) return;
    zoomLayer.addEventListener('wheel', onZoomWheel, { passive: false });
    if (typeof window.MutationObserver !== 'function') return;
    var obs = new window.MutationObserver(function () { syncZoomWithScene(); });
    obs.observe(app, { attributes: true, attributeFilter: ['data-scene'] });
    var inner = byId('inspectRigInner');
    if (inner) obs.observe(inner, { childList: true, subtree: true });
    var panelTitle = byId('panelTitle');
    if (panelTitle) obs.observe(panelTitle, { childList: true, characterData: true, subtree: true });
    var panelCatalog = byId('panelCatalog');
    if (panelCatalog) obs.observe(panelCatalog, { childList: true, characterData: true, subtree: true });
    syncZoomWithScene();
  }

  /* ========================================================================
     6 · GLOBAL KEYS — reader focus trap + Escape, fullscreen Escape
     ======================================================================== */
  function onGlobalKeyDown(e) {
    if (e.defaultPrevented) return;
    if (linerOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeLiner();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopImmediatePropagation();
        var items = [];
        if (linerClose && !linerClose.disabled) items.push(linerClose);
        if (linerScroll) items.push(linerScroll);
        if (!items.length) return;
        var idx = items.indexOf(doc.activeElement);
        var next;
        if (idx === -1) next = e.shiftKey ? items.length - 1 : 0;
        else next = (idx + (e.shiftKey ? items.length - 1 : 1)) % items.length;
        try { items[next].focus({ preventScroll: true }); } catch (err) { items[next].focus(); }
        return;
      }
      /* reading mode: keep app shortcuts (space to play, / to search…) out of the way,
         but leave default scrolling of the focused reader untouched */
      e.stopImmediatePropagation();
      return;
    }
    if (e.key === 'Escape' && fsElement() && !overlayOpen()) {
      var exit = fsExit();
      if (!exit) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      try {
        var p = exit.call(doc);
        if (p && typeof p.catch === 'function') p.catch(function () { /* ignore */ });
      } catch (err) { /* ignore */ }
      window.setTimeout(fsSync, 80);
    }
  }

  /* ========================================================================
     6.1 · ONBOARDING HINT — belongs to the library only
     Once the visitor steps into inspect / playing the shelf hint is retired
     for good; extras.css hides it instantly there so it can never ghost
     through the dock that fades in ~0.9s later. (app.js's own 3.6s timer fades
     it over 1.2s — far too slow for the scene hand-off.)
     ======================================================================== */
  function mountHintTidy() {
    var hint = byId('firstHint');
    if (!hint) return;
    function retire() {
      var s = sceneName();
      if (s === 'shelf' || s === 'wall') return;
      if (hint.classList.contains('is-visible')) hint.classList.remove('is-visible');
    }
    if (typeof window.MutationObserver === 'function') {
      new window.MutationObserver(retire).observe(app, { attributes: true, attributeFilter: ['data-scene'] });
    }
    retire();
  }

  /* ========================================================================
     6.2 · FULLSCREEN TOPBAR RE-SYNC
     Entering / leaving fullscreen moves and resizes the window under a
     stationary pointer.  app.js caches the last CLIENT pointer position, so
     after that geometry change its peek logic (pointer.y <= 84 → topbar) can
     be stale: the cursor may now sit inside the top band while the cached
     value points elsewhere, leaving the nav bar hidden / late to reveal.
     Once the fullscreen state settles we map the pointer's last SCREEN
     position into the new viewport and send one synthetic pointermove, so the
     app's own onPointerMove re-evaluates peek + parallax with fresh numbers.
     Nothing here changes hover/hit-testing; it only refreshes coordinates.
     ======================================================================== */
  var lastPointer = null; /* { x, y, sx, sy } — client + screen coordinates */

  function rememberPointer(e) {
    if (!e || e.pointerType === 'touch') return;
    lastPointer = {
      x: typeof e.clientX === 'number' ? e.clientX : 0,
      y: typeof e.clientY === 'number' ? e.clientY : 0,
      sx: typeof e.screenX === 'number' ? e.screenX : null,
      sy: typeof e.screenY === 'number' ? e.screenY : null
    };
  }

  function resyncTopbarPointer() {
    if (overlayOpen()) return;
    var vw = window.innerWidth || doc.documentElement.clientWidth || 0;
    var vh = window.innerHeight || doc.documentElement.clientHeight || 0;
    if (!vw || !vh) return;
    var x = null, y = null;
    if (lastPointer) {
      if (lastPointer.sx != null && lastPointer.sy != null) {
        /* screen → client: fullscreen has no browser chrome, windowed needs the
           chrome height (and side borders) taken off */
        x = lastPointer.sx - (window.screenX || 0);
        y = lastPointer.sy - (window.screenY || 0);
        if (!fsElement()) {
          y -= Math.max(0, (window.outerHeight || vh) - vh);
          x -= Math.max(0, ((window.outerWidth || vw) - vw) / 2);
        }
      } else {
        x = lastPointer.x; y = lastPointer.y;
      }
    } else if (fsBtn && fsBtn.getBoundingClientRect) {
      var r = fsBtn.getBoundingClientRect();
      x = r.left + r.width / 2;
      y = r.top + r.height / 2;
    }
    if (x == null || y == null) return;
    /* pointer is outside the new window (e.g. exiting fullscreen put the
       window back elsewhere): leave it to the real pointerleave/blur events */
    if (x < 0 || y < 0 || x > vw || y > vh) return;
    var ev;
    try {
      ev = new window.PointerEvent('pointermove', {
        bubbles: true, cancelable: false, clientX: x, clientY: y,
        screenX: lastPointer && lastPointer.sx != null ? lastPointer.sx : x,
        screenY: lastPointer && lastPointer.sy != null ? lastPointer.sy : y,
        pointerType: 'mouse', pointerId: 1, isPrimary: true
      });
    } catch (err) {
      try { ev = new window.MouseEvent('pointermove', { bubbles: true, cancelable: false, clientX: x, clientY: y }); } catch (err2) { return; }
    }
    try { doc.dispatchEvent(ev); } catch (err) { /* ignore */ }
  }

  function mountFullscreenResync() {
    window.addEventListener('pointermove', rememberPointer, { capture: true, passive: true });
    window.addEventListener('pointerdown', rememberPointer, { capture: true, passive: true });
    function afterGeometry() {
      window.setTimeout(resyncTopbarPointer, 60);
      window.setTimeout(resyncTopbarPointer, 300);
    }
    doc.addEventListener('fullscreenchange', afterGeometry);
    doc.addEventListener('webkitfullscreenchange', afterGeometry);
    window.addEventListener('resize', afterGeometry);
  }

  /* ========================================================================
     7 · MOUNT
     ======================================================================== */
  mountFullscreen();
  mountWashes();
  mountLiner();
  mountPanelReader();
  mountHoverHint();
  mountDockTidy();
  mountHintTidy();
  mountFullscreenResync();
  mountZoom();
  window.addEventListener('keydown', onGlobalKeyDown, true);

  /* small debug surface for QA (does not affect the app) */
  window.EchosExtras = {
    openLiner: openLiner,
    closeLiner: closeLiner,
    resetZoom: resetZoom,
    toggleFullscreen: fsToggle,
    get zoom() { return rigZoom; },
    get readerOpen() { return linerOpen; },
    /* folding tunables (m10592-6), readable for QA / probes */
    get linerFoldChars() { return LINER_FOLD_CHARS; },
    get linerFoldMin() { return LINER_FOLD_MIN; }
  };
})();
