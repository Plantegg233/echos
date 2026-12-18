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
     ` [...]`; the full name is kept on the element via title/aria-label
     in app.js. protection.css adds overflow-wrap:anywhere as layout
     defense for URL-like runs.
   ============================================================ */
(function (global) {
  'use strict';

  var doc = global.document;

  /* Hover card (30px serif, 280px inner width) and player panel
     (clamp 38–56px serif, ~330px inner width). Thresholds are Unicode
     code points INCLUDING the ` [...]` suffix. */
  var TITLE_LIMITS = { hover: 34, panel: 30 };
  var TITLE_SUFFIX = ' [...]';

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
    return true;
  }

  global.EchosProtection = {
    titleLimits: TITLE_LIMITS,
    clampTitle: clampTitle,
    hoverTitle: hoverTitle,
    panelTitle: panelTitle,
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
