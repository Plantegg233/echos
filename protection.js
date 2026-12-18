/* ============================================================
   ECHOS — protection: no native asset drag + long-title clamp
   ------------------------------------------------------------
   What this file does
   · One capture-phase `dragstart` listener on document. It calls
     preventDefault() only when the drag starts on
       - a media element (img / picture / svg / svg <image> / canvas /
         video / object / embed), or
       - any element inside the artwork surfaces: shelf slots, cover
         wall tiles, the inspect rig + 3D CD case, the deck, the disc,
         the drag proxies (fly layer / fly clones), or
       - the brand wordmark (#brandHome / .brand / .deck-brand /
         .loader-word) or an explicit [data-echos-drag-guard] hook.
     That blocks Edge "super drag" / Chrome drag-search and drag-out
     for every cover, the 3D CD case/label and the logo — including
     images created later, because the guard is a document-level
     capture listener (no per-node draggable wiring or observer).
   · It does NOT touch pointer/mouse/touch events or CSS pointer-events,
     so custom pointer drags (inspect rotation, disc turn, library
     reorder, shelf pan) keep working.
   · It does NOT block the context menu. Links stay draggable, selected
     text stays draggable, and inputs / textareas / contenteditable
     keep native text selection and insertion.
   · clampTitle(text, max) / hoverTitle / panelTitle: deterministic,
     code-point-safe truncation used by app.js for the shelf hover card
     and the player panel title. Over-long titles are cut and end with
     ` …`; the full name is kept on the element via title/aria-label
     in app.js. protection.css adds overflow-wrap:anywhere as layout
     defense for URL-like runs.
   ============================================================ */
(function (global) {
  'use strict';

  var doc = global.document;

  /* Hover card (26→21px serif, up to 3 lines for long names), player panel
     (clamp 38–56px serif, ~330px inner width) and the booklet back cover
     (40→28px serif, 2 lines). Thresholds are Unicode code points INCLUDING
     the ` …` suffix; the CSS clamps in styles.css are the final guard, so
     the suffix may itself be clipped by a very wide glyph set. */
  var TITLE_LIMITS = { hover: 34, panel: 24, booklet: 20 };
  var TITLE_SUFFIX = ' …';

  /* Native drag-start guard. Container entries cover "any element
     inside inspect/deck/disc/shelf/wall covers" (e.g. the CSS-3D
     case faces, the deck slabs, the disc rotor, drag proxies). */
  var DRAG_GUARD_SELECTOR = [
    'img', 'picture', 'svg', 'image', 'canvas', 'video', 'object', 'embed',
    '#brandHome', '.brand', '.brand-dot', '.deck-brand', '.loader-word',
    '.slot', '.slot-stage',
    '.wall', '.wall-tile', '.wall-img',
    '.inspect-layer', '.inspect-rig', '.inspect-case', '.inspect-fly-case',
    '.deck', '.disc', '.disc-out', '.disc-face',
    '.fly-layer', '.fly-shelf', '.fly-wall', '.fly-clone', '.fly-case-clone',
    '#ambientCover',
    '[data-echos-drag-guard]'
  ].join(', ');

  var EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

  /* ---------- long titles ---------- */
  function normalizeTitle(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  function clampTitle(value, max) {
    var text = normalizeTitle(value);
    var limit = (typeof max === 'number' && isFinite(max)) ? Math.floor(max) : TITLE_LIMITS.hover;
    if (limit <= 0) return '';
    var chars = Array.from(text);
    if (chars.length <= limit) return text;
    var room = limit - Array.from(TITLE_SUFFIX).length;
    if (room < 1) return chars.slice(0, limit).join('');
    var head = chars.slice(0, room);

    /* Do not cut a Latin word in half when the cut falls inside a word
       and a reasonable space exists earlier in the head. URL-like runs
       (no spaces) are cut as-is; Chinese/emoji break anywhere. */
    var next = chars[room];
    var last = head[head.length - 1];
    if (last && next && /[A-Za-z0-9]/.test(last) && /[A-Za-z0-9]/.test(next)) {
      var joined = head.join('');
      var space = joined.lastIndexOf(' ');
      if (space > Math.floor(room * 0.55)) head = Array.from(joined.slice(0, space));
    }

    var out = head.join('').replace(/[\s,.;:!?，。、；：！？·—–-]+$/, '');
    if (!out) out = head.join('');
    return out + TITLE_SUFFIX;
  }

  function hoverTitle(value) { return clampTitle(value, TITLE_LIMITS.hover); }
  function panelTitle(value) { return clampTitle(value, TITLE_LIMITS.panel); }
  function bookletTitle(value) { return clampTitle(value, TITLE_LIMITS.booklet); }

  /* ---------- target helpers ---------- */
  function elementOf(node) {
    if (!node) return null;
    if (node.nodeType === 3) return node.parentNode || null;
    return node.nodeType === 1 ? node : null;
  }

  function closestIn(node, selector) {
    var el = elementOf(node);
    if (!el || !el.closest) return null;
    try { return el.closest(selector); } catch (err) { return null; }
  }

  function isEditableTarget(node) {
    var el = elementOf(node);
    if (!el) return false;
    /* Inputs / textareas / selects always keep native text behaviour. */
    if (el.closest) {
      try { if (el.closest('input, textarea, select')) return true; } catch (err) { /* ignore */ }
    }
    /* contenteditable: stop at the NEAREST contenteditable ancestor so a
       contenteditable="false" island inside an editable region stays
       non-editable. */
    var cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute && cur.hasAttribute('contenteditable')) {
        return cur.getAttribute('contenteditable') !== 'false';
      }
      cur = cur.parentNode;
    }
    return false;
  }

  function isGuardedTarget(target) {
    return !!closestIn(target, DRAG_GUARD_SELECTOR);
  }

  function shouldBlockDrag(target) {
    if (!target) return false;
    if (isEditableTarget(target)) return false;
    return isGuardedTarget(target);
  }

  /* ---------- native tooltip guard ---------- */
  /* The browser's `title` tooltip (e.g. "Switch to daylight") is a stray
     second UI layer and cannot be styled, so every title attribute is
     stripped. Page-title assignments live on <title>/document.title and are
     untouched. The observer also catches attributes set later by dynamic
     renders. */
  function stripTitleAttribute(el) {
    if (el && el.nodeType === 1 && el.hasAttribute && el.hasAttribute('title')) {
      el.removeAttribute('title');
    }
  }

  function sweepTitles(root) {
    if (!root || root.nodeType !== 1) return;
    stripTitleAttribute(root);
    if (root.querySelectorAll) {
      var list = root.querySelectorAll('[title]');
      for (var i = 0; i < list.length; i++) stripTitleAttribute(list[i]);
    }
  }

  var titleObserver = null;
  function installTitleGuard() {
    if (!doc || !doc.documentElement) return false;
    sweepTitles(doc.documentElement);
    if (typeof MutationObserver === 'function' && !titleObserver) {
      titleObserver = new MutationObserver(function (records) {
        for (var r = 0; r < records.length; r++) {
          var rec = records[r];
          if (rec.type === 'attributes') stripTitleAttribute(rec.target);
          else if (rec.type === 'childList') {
            for (var n = 0; n < rec.addedNodes.length; n++) sweepTitles(rec.addedNodes[n]);
          }
        }
      });
      titleObserver.observe(doc.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['title']
      });
    }
    return true;
  }

  /* ---------- listener (document, capture phase) ---------- */
  function onDragStart(e) {
    if (!e || !shouldBlockDrag(e.target)) return;
    e.preventDefault();
  }

  var installed = false;
  function install() {
    if (installed || !doc || !doc.addEventListener) return false;
    installed = true;
    doc.addEventListener('dragstart', onDragStart, true);
    installTitleGuard();
    return true;
  }

  global.EchosProtection = {
    titleLimits: TITLE_LIMITS,
    clampTitle: clampTitle,
    hoverTitle: hoverTitle,
    panelTitle: panelTitle,
    bookletTitle: bookletTitle,
    install: install,
    isInstalled: function () { return installed; },
    isGuardedTarget: isGuardedTarget,
    isEditableTarget: isEditableTarget,
    shouldBlockDrag: shouldBlockDrag,
    selectors: {
      drag: DRAG_GUARD_SELECTOR,
      editable: EDITABLE_SELECTOR
    }
  };

  if (doc && doc.addEventListener) install();
})(window);
