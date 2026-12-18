#!/usr/bin/env node
/* ============================================================
   polish-protection-test.mjs
   ------------------------------------------------------------
   Unit + static checks for echos/protection.js and
   echos/protection.css (and the two app.js call sites).

   Loads protection.js in a VM sandbox against a tiny fake DOM
   (elements with tag/id/class/attr, closest(), a document with
   addEventListener + getSelection) and verifies:
     · dragstart is blocked for media, artwork inside shelf/wall/
       inspect/deck/disc covers, drag proxies, the logo and
       [data-echos-drag-guard] — including images added later;
     · dragstart is NOT blocked for inputs, textareas, selects,
       contenteditable regions, links, selected text, plain text
       and library-reorder rows (custom pointer drags are covered
       by "no pointer/mouse/touch listeners" + CSS checks);
     · the context menu is NOT blocked anywhere (no contextmenu
       listener; dispatching contextmenu on img/logo is untouched);
     · the only listener installed is a capture-phase dragstart,
       install() is idempotent, no dragover/drop/pointer/mouse/
       touch/click listeners exist;
     · clampTitle: code-point-safe, deterministic, ` …`
       suffix, word-boundary backup for English, URL-like runs,
       Chinese and emoji; app.js uses hoverTitle/panelTitle and
       keeps the full name in title + aria-label when clamped;
     · CSS: -webkit-user-drag / user-select scoped to artwork and
       brand marks, inputs keep native text selection, no
       pointer-events / line-clamp / overflow:hidden rules.

   Usage: node polish-protection-test.mjs
   Exit code 1 when any check fails.
   ============================================================ */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROTECTION_JS = path.resolve(HERE, '..', 'protection.js');
const PROTECTION_CSS = path.resolve(HERE, '..', 'protection.css');
const APP_JS = path.resolve(HERE, '..', 'app.js');

const JS_SRC = fs.readFileSync(PROTECTION_JS, 'utf8');
const CSS_SRC = fs.readFileSync(PROTECTION_CSS, 'utf8');
const APP_SRC = fs.readFileSync(APP_JS, 'utf8');

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; return; }
  failures.push(name + (detail ? ' — ' + detail : ''));
  console.log('FAIL  ' + name + (detail ? ' — ' + detail : ''));
}
function eq(name, actual, expected) {
  check(name, actual === expected, 'got ' + JSON.stringify(actual) + ', expected ' + JSON.stringify(expected));
}

/* ---------------- fake DOM ---------------- */
function makeClassList(el) {
  return {
    contains(name) {
      return String(el.className || '').split(/\s+/).filter(Boolean).indexOf(name) !== -1;
    }
  };
}
function makeElement(tag, attrs, parent) {
  const a = Object.assign({}, attrs || {});
  const el = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    id: a.id || '',
    className: a.class || '',
    attrs: a,
    parentNode: null,
    children: [],
    getAttribute(name) {
      if (name === 'class') return this.className || null;
      if (name === 'id') return this.id || null;
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? String(this.attrs[name]) : null;
    },
    hasAttribute(name) { return this.getAttribute(name) !== null; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    closest(selector) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (matchesSelector(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
  };
  el.classList = makeClassList(el);
  if (parent) parent.appendChild(el);
  return el;
}
function makeText(text, parent) {
  const node = { nodeType: 3, nodeValue: text, parentNode: parent || null };
  if (parent) parent.appendChild(node);
  return node;
}
function splitSelector(selector) {
  const parts = [];
  let depth = 0, buf = '';
  for (const ch of selector) {
    if (ch === '[' || ch === '(') depth++;
    if (ch === ']' || ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(buf.trim()); buf = ''; } else buf += ch;
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}
function matchesSelector(el, selector) {
  return splitSelector(selector).some((part) => matchesCompound(el, part));
}
function matchesCompound(el, compound) {
  let rest = compound.trim();
  let m = rest.match(/^([a-zA-Z][\w-]*)/);
  if (m) {
    if (el.tagName !== m[1].toUpperCase()) return false;
    rest = rest.slice(m[0].length);
  }
  while (rest.length) {
    if ((m = rest.match(/^#([\w-]+)/))) {
      if (el.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
      continue;
    }
    if ((m = rest.match(/^\.([\w-]+)/))) {
      if (!el.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
      continue;
    }
    if ((m = rest.match(/^:not\(\[([\w-]+)(?:="([^"]*)")?\]\)/))) {
      const val = el.getAttribute(m[1]);
      const matched = m[2] !== undefined ? val === m[2] : val !== null;
      if (matched) return false;
      rest = rest.slice(m[0].length);
      continue;
    }
    if ((m = rest.match(/^\[([\w-]+)(?:="([^"]*)")?\]/))) {
      const val = el.getAttribute(m[1]);
      if (val === null) return false;
      if (m[2] !== undefined && val !== m[2]) return false;
      rest = rest.slice(m[0].length);
      continue;
    }
    return false;
  }
  return true;
}

function makeEnv(initialSelection) {
  let selectionText = initialSelection || '';
  const listeners = Object.create(null);
  const doc = {
    addEventListener(type, fn, capture) {
      (listeners[type] = listeners[type] || []).push({ fn, capture: !!capture });
    },
    getSelection() {
      return {
        rangeCount: selectionText ? 1 : 0,
        isCollapsed: !selectionText,
        toString() { return selectionText; }
      };
    },
    _setSelection(text) { selectionText = text || ''; }
  };
  const sandbox = { window: null, document: doc, console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(JS_SRC, sandbox, { filename: 'protection.js' });
  const lib = sandbox.EchosProtection;

  function fire(type, target, extra) {
    let prevented = false, stopped = false;
    const event = Object.assign({
      target,
      defaultPrevented: false,
      preventDefault() { prevented = true; this.defaultPrevented = true; },
      stopPropagation() { stopped = true; }
    }, extra || {});
    const entries = listeners[type] || [];
    for (const entry of entries) entry.fn(event);
    return { prevented, stopped, event, calls: entries.length };
  }
  return { sandbox, lib, doc, listeners, fire };
}

/* ============================================================
   1. clampTitle / hoverTitle / panelTitle
   ============================================================ */
{
  const env = makeEnv();
  const P = env.lib;
  eq('exports: EchosProtection present', typeof P, 'object');
  eq('limits: hover 34 / panel 24 / booklet 20', P.titleLimits.hover + '/' + P.titleLimits.panel + '/' + P.titleLimits.booklet, '34/24/20');

  const H = P.titleLimits.hover;
  const PN = P.titleLimits.panel;
  const SUFFIX = ' …';
  const SL = Array.from(SUFFIX).length;
  const cps = (s) => Array.from(s).length;
  const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

  const shortZh = '周杰伦的床边故事';
  eq('clamp: short Chinese unchanged', P.hoverTitle(shortZh), shortZh);
  eq('clamp: short English unchanged', P.hoverTitle('Kind of Blue'), 'Kind of Blue');
  eq('clamp: title exactly at hover limit unchanged', P.hoverTitle('x'.repeat(H)), 'x'.repeat(H));
  eq('clamp: title at panel limit unchanged', P.panelTitle('y'.repeat(PN)), 'y'.repeat(PN));
  eq('clamp: null/undefined/empty → empty', P.hoverTitle(null) + '|' + P.hoverTitle(undefined) + '|' + P.hoverTitle('   '), '||');
  eq('clamp: whitespace normalised', P.hoverTitle('  A   B  \n C '), 'A B C');

  /* 30 / 60 / 120 Chinese chars (task test matrix) */
  const zh30 = '回'.repeat(30);
  const zh60 = '回'.repeat(60);
  const zh120 = '回'.repeat(120);
  const zh40 = '回'.repeat(40);
  eq('clamp: 30 Chinese chars unchanged on hover (new hover limit 34)', P.hoverTitle(zh30), zh30);
  eq('clamp: 40 Chinese chars clamped on hover', P.hoverTitle(zh40), '回'.repeat(H - SL) + SUFFIX);
  eq('clamp: 30 Chinese chars clamped on panel', P.panelTitle(zh30), '回'.repeat(PN - SL) + SUFFIX);
  eq('clamp: booklet at its limit unchanged', P.bookletTitle('z'.repeat(P.titleLimits.booklet)), 'z'.repeat(P.titleLimits.booklet));
  const outBooklet = P.bookletTitle(zh30);
  check('clamp: 30 Chinese chars booklet clamped', outBooklet.endsWith(SUFFIX) && cps(outBooklet) <= P.titleLimits.booklet, outBooklet);
  for (const [label, text] of [['60', zh60], ['120', zh120]]) {
    const oh = P.hoverTitle(text);
    const op = P.panelTitle(text);
    check('clamp: ' + label + ' Chinese chars hover clamped', oh.endsWith(SUFFIX) && cps(oh) <= H, oh);
    check('clamp: ' + label + ' Chinese chars panel clamped', op.endsWith(SUFFIX) && cps(op) <= PN, op);
    check('clamp: ' + label + ' Chinese chars hover is a prefix', text.startsWith(oh.slice(0, -SUFFIX.length)), oh);
  }

  const longEn = 'A Very Long Album Title That Keeps Going And Going Forever';
  const outEnH = P.hoverTitle(longEn);
  eq('clamp: long English hover ends on a whole word (new hover limit backs up to "That")', outEnH, 'A Very Long Album Title That …');
  check('clamp: long English ≤ hover limit', cps(outEnH) <= H, cps(outEnH) + ' ' + outEnH);
  eq('clamp: long English panel backs up to a whole word', P.panelTitle(longEn), 'A Very Long Album …');
  check('clamp: panel English ≤ panel limit', cps(P.panelTitle(longEn)) <= PN, cps(P.panelTitle(longEn)) + '');

  const noBackup = 'Supercalifragilisticexpialidocious wordhere';
  const outNoBackup = P.hoverTitle(noBackup);
  eq('clamp: no backup when the only space is too early',
    outNoBackup,
    Array.from(noBackup).slice(0, H - SL).join('') + SUFFIX);

  const punct = 'One Two Three Four Five, Six Seven Eight';
  eq('clamp: trailing punctuation trimmed after backup', P.panelTitle(punct), 'One Two Three Four …');

  const longWord = 'Pneumonoultramicroscopicsilicovolcanoconiosis';
  const outWord = P.hoverTitle(longWord);
  check('clamp: single long English word cut cleanly', outWord.endsWith(SUFFIX) && cps(outWord) <= H && longWord.startsWith(outWord.slice(0, -SUFFIX.length)), outWord);

  const url = 'https://music.example.com/album/very/long/path/with-many-segments?x=1&y=2';
  const outUrl = P.hoverTitle(url);
  check('clamp: URL-like title ends with " …"', outUrl.endsWith(SUFFIX), outUrl);
  check('clamp: URL-like title ≤ limit and keeps scheme', cps(outUrl) <= H && outUrl.startsWith('https://'), outUrl);

  const emoji = '🎵'.repeat(40);
  const outEmoji = P.hoverTitle(emoji);
  check('clamp: emoji title ≤ limit in code points', cps(outEmoji) <= H, cps(outEmoji) + ' ' + outEmoji);
  check('clamp: emoji title ends with " …" and has no lone surrogate', outEmoji.endsWith(SUFFIX) && !loneSurrogate.test(outEmoji), outEmoji);
  check('clamp: emoji head keeps whole code points', Array.from(outEmoji).slice(0, -SL).every((ch) => ch === '🎵'), outEmoji);

  const midWord = 'x'.repeat(H + 1);
  eq('clamp: over-limit unbroken run cut to limit with suffix', P.hoverTitle(midWord), 'x'.repeat(H - SL) + SUFFIX);
  eq('clamp: custom max smaller than suffix → hard cut', P.clampTitle('abcdefghij', 2), 'ab');
  eq('clamp: custom max 0 → empty', P.clampTitle('abcdefghij', 0), '');
  eq('clamp: non-numeric max falls back to hover limit', P.clampTitle('z'.repeat(40), 'nope'), P.hoverTitle('z'.repeat(40)));
  eq('clamp: deterministic', P.hoverTitle(longEn) + '|' + P.panelTitle(zh60), P.hoverTitle(longEn) + '|' + P.panelTitle(zh60));

  /* evidence samples */
  console.log('clamp samples:');
  for (const [label, text] of [
    ['zh 30 hover', zh30],
    ['zh 60 hover', zh60],
    ['zh 120 panel', zh120],
    ['en hover', longEn],
    ['url hover', url]
  ]) {
    const out = label.includes('panel') ? P.panelTitle(text) : P.hoverTitle(text);
    console.log('  ' + label + ': ' + out + '  [' + cps(out) + ' cp]');
  }
}

/* ============================================================
   2. fake DOM fixtures
   ============================================================ */
function buildTree() {
  const root = makeElement('div', { id: 'app' });
  const nodes = {};
  nodes.img = makeElement('img', { class: 'cover-img', src: 'cover.jpg', draggable: 'false' }, root);
  nodes.picture = makeElement('picture', {}, root);
  nodes.svg = makeElement('svg', {}, root);
  nodes.svgImage = makeElement('image', {}, nodes.svg);
  nodes.canvas = makeElement('canvas', {}, root);
  nodes.video = makeElement('video', {}, root);
  nodes.object = makeElement('object', {}, root);
  nodes.embed = makeElement('embed', {}, root);
  nodes.anchor = makeElement('a', { href: '#album' }, root);
  nodes.anchorText = makeText('a link', nodes.anchor);
  nodes.dataGuard = makeElement('div', { 'data-echos-drag-guard': '' }, root);

  /* shelf slot: button.slot > span.slot-stage > .case > img.cover-img */
  nodes.slot = makeElement('button', { class: 'slot', type: 'button' }, root);
  nodes.slotStage = makeElement('span', { class: 'slot-stage' }, nodes.slot);
  nodes.slotCase = makeElement('div', { class: 'case-model' }, nodes.slotStage);
  nodes.slotImg = makeElement('img', { class: 'cover-img', src: 'cover.jpg' }, nodes.slotCase);

  /* cover wall */
  nodes.wall = makeElement('div', { class: 'wall' }, root);
  nodes.wallTile = makeElement('button', { class: 'wall-tile', type: 'button' }, nodes.wall);
  nodes.wallImg = makeElement('img', { class: 'wall-img', src: 'cover.jpg' }, nodes.wallTile);
  nodes.wallCaption = makeElement('span', { class: 'wall-caption' }, nodes.wallTile);

  /* 3D CD inspection: layer > rig > case (cover + disc label) + stage (pointer-rotated) */
  nodes.inspectLayer = makeElement('div', { class: 'inspect-layer' }, root);
  nodes.inspectRig = makeElement('div', { class: 'inspect-rig' }, nodes.inspectLayer);
  nodes.inspectCase = makeElement('div', { class: 'inspect-case' }, nodes.inspectRig);
  nodes.inspectCover = makeElement('img', { class: 'cover-img', src: 'cover.jpg' }, nodes.inspectCase);
  nodes.inspectLid = makeElement('div', { class: 'insp-lid', role: 'button' }, nodes.inspectCase);
  nodes.inspectBack = makeElement('img', { class: 'booklet-art', src: 'back.jpg' }, nodes.inspectCase);
  nodes.inspectStage = makeElement('div', { class: 'inspect-stage' }, nodes.inspectRig);
  nodes.inspectStageImg = makeElement('img', { class: 'cover-img' }, nodes.inspectStage);
  nodes.inspectDisc = makeElement('div', { class: 'disc' }, nodes.inspectRig);
  nodes.inspectDiscFace = makeElement('div', { class: 'disc-face disc-face--label' }, nodes.inspectDisc);
  nodes.inspectDiscLabel = makeElement('img', { class: 'disc-label-art', src: 'label.png' }, nodes.inspectDiscFace);
  nodes.inspectButton = makeElement('button', { class: 'inspect-close', type: 'button' }, nodes.inspectLayer);

  /* deck + disc */
  nodes.deck = makeElement('div', { class: 'deck' }, root);
  nodes.deckTilt = makeElement('div', { class: 'deck-tilt' }, nodes.deck);
  nodes.deckSlab = makeElement('div', { class: 'deck-slab' }, nodes.deckTilt);
  nodes.deckLam = makeElement('span', { class: 'deck-lam deck-lam--cap' }, nodes.deckSlab);
  nodes.discFace = makeElement('div', { class: 'disc-face disc-face--data' }, root);
  nodes.discOut = makeElement('div', { class: 'disc-out' }, root);

  /* drag proxies */
  nodes.flyLayer = makeElement('div', { class: 'fly-layer' }, root);
  nodes.flyClone = makeElement('div', { class: 'fly-clone case-disc-ghost' }, nodes.flyLayer);
  nodes.flyCloneImg = makeElement('img', { class: 'disc-label-art' }, nodes.flyClone);
  nodes.flyShelf = makeElement('div', { class: 'fly-shelf' }, root);
  nodes.flySlot = makeElement('div', { class: 'fly-shelf-slot' }, nodes.flyShelf);

  /* logo / brand marks */
  nodes.brand = makeElement('button', { id: 'brandHome', class: 'brand', type: 'button', draggable: 'false' }, root);
  nodes.brandDot = makeElement('span', { class: 'brand-dot' }, nodes.brand);
  nodes.brandText = makeText('Echos', nodes.brand);
  nodes.plainBrand = makeElement('div', { class: 'brand' }, root);
  nodes.deckBrand = makeElement('div', { class: 'deck-brand' }, root);
  nodes.loaderWord = makeElement('div', { class: 'loader-word' }, root);
  nodes.ambientCover = makeElement('span', { class: 'ambient-cover', id: 'ambientCover' }, root);
  nodes.ambientCoverImg = makeElement('img', {}, nodes.ambientCover);

  /* custom pointer-drag surfaces / ordinary UI that must stay untouched by dragstart guards */
  nodes.reorderRow = makeElement('li', { class: 'panel-track-row' }, root);
  nodes.dockButton = makeElement('button', { class: 'dock-btn', type: 'button' }, root);
  nodes.readerButton = makeElement('button', { class: 'reader-btn', type: 'button' }, root);
  nodes.plain = makeElement('div', { class: 'panel-desc' }, root);
  nodes.plainText = makeText('Some description text', nodes.plain);
  nodes.input = makeElement('input', { type: 'text', class: 'field' }, root);
  nodes.textarea = makeElement('textarea', { class: 'field' }, root);
  nodes.select = makeElement('select', {}, root);
  nodes.ce = makeElement('div', { contenteditable: 'true' }, root);
  nodes.ceChild = makeElement('span', {}, nodes.ce);
  nodes.ceText = makeText('editable', nodes.ceChild);
  nodes.ceFalse = makeElement('span', { contenteditable: 'false' }, nodes.ce);
  nodes.ceFalseText = makeText('not editable', nodes.ceFalse);
  nodes.ceInput = makeElement('input', { type: 'text' }, nodes.ce);

  return { root, nodes };
}

/* ============================================================
   3. dragstart guard
   ============================================================ */
{
  const env = makeEnv();
  const { root, nodes } = buildTree();
  const lib = env.lib;

  const blocked = [
    ['img', nodes.img],
    ['picture', nodes.picture],
    ['svg', nodes.svg],
    ['svg <image>', nodes.svgImage],
    ['canvas', nodes.canvas],
    ['video', nodes.video],
    ['object', nodes.object],
    ['embed', nodes.embed],
    ['[data-echos-drag-guard]', nodes.dataGuard],
    ['shelf slot (button.slot)', nodes.slot],
    ['shelf slot stage', nodes.slotStage],
    ['img inside shelf slot (3D cover)', nodes.slotImg],
    ['wall tile', nodes.wallTile],
    ['wall img', nodes.wallImg],
    ['wall caption (inside wall cover)', nodes.wallCaption],
    ['inspect layer', nodes.inspectLayer],
    ['inspect rig', nodes.inspectRig],
    ['inspect case', nodes.inspectCase],
    ['img inside inspect case (3D cover)', nodes.inspectCover],
    ['inspect lid (case face)', nodes.inspectLid],
    ['booklet back art', nodes.inspectBack],
    ['inspect stage layer', nodes.inspectStage],
    ['img inside inspect stage', nodes.inspectStageImg],
    ['inspect disc', nodes.inspectDisc],
    ['inspect disc face', nodes.inspectDiscFace],
    ['img inside inspect disc label (3D CD label)', nodes.inspectDiscLabel],
    ['button inside inspect layer', nodes.inspectButton],
    ['deck', nodes.deck],
    ['deck tilt', nodes.deckTilt],
    ['deck slab', nodes.deckSlab],
    ['deck laminate', nodes.deckLam],
    ['disc face (disc turn target)', nodes.discFace],
    ['disc out', nodes.discOut],
    ['fly layer', nodes.flyLayer],
    ['fly clone', nodes.flyClone],
    ['img inside fly clone', nodes.flyCloneImg],
    ['fly shelf slot', nodes.flySlot],
    ['logo button #brandHome', nodes.brand],
    ['logo .brand-dot child', nodes.brandDot],
    ['text node inside logo', nodes.brandText],
    ['.brand', nodes.plainBrand],
    ['.deck-brand', nodes.deckBrand],
    ['.loader-word', nodes.loaderWord],
    ['ambient cover span', nodes.ambientCover],
    ['ambient cover img', nodes.ambientCoverImg]
  ];
  for (const [label, target] of blocked) {
    const r = env.fire('dragstart', target);
    check('dragstart blocked: ' + label, r.prevented === true, 'prevented=' + r.prevented);
  }

  /* dynamically created images are blocked by the document-level guard */
  const dynImg = makeElement('img', { src: 'new.jpg' }, root);
  const dynWrap = makeElement('div', { class: 'slot' }, root);
  const dynImg2 = makeElement('img', { src: 'new2.jpg' }, dynWrap);
  let r = env.fire('dragstart', dynImg);
  check('dragstart blocked: img created after load', r.prevented === true, 'prevented=' + r.prevented);
  r = env.fire('dragstart', dynImg2);
  check('dragstart blocked: img created after load inside a new shelf slot', r.prevented === true, 'prevented=' + r.prevented);

  const allowed = [
    ['input', nodes.input],
    ['textarea', nodes.textarea],
    ['select', nodes.select],
    ['contenteditable region', nodes.ceChild],
    ['text inside contenteditable', nodes.ceText],
    ['input inside contenteditable', nodes.ceInput],
    ['contenteditable="false" island', nodes.ceFalse],
    ['plain description text', nodes.plainText],
    ['link a[href] (intentional link drag)', nodes.anchor],
    ['text node inside a link', nodes.anchorText],
    ['library reorder row', nodes.reorderRow],
    ['dock button', nodes.dockButton],
    ['reader button', nodes.readerButton]
  ];
  for (const [label, target] of allowed) {
    const res = env.fire('dragstart', target);
    check('dragstart allowed: ' + label, res.prevented === false, 'prevented=' + res.prevented);
  }

  /* selected text stays draggable outside inputs too (intentional text drag) */
  env.doc._setSelection('ECHOS selected description');
  r = env.fire('dragstart', nodes.plain);
  check('dragstart allowed: selected text drag (plain text)', r.prevented === false, 'prevented=' + r.prevented);
  r = env.fire('dragstart', nodes.plainText);
  check('dragstart allowed: selected text drag (text node)', r.prevented === false, 'prevented=' + r.prevented);
  r = env.fire('dragstart', nodes.input);
  check('dragstart allowed: selected text drag inside input', r.prevented === false, 'prevented=' + r.prevented);
  r = env.fire('dragstart', nodes.img);
  check('dragstart blocked: image even with a selection present', r.prevented === true, 'prevented=' + r.prevented);
  env.doc._setSelection('');
  r = env.fire('dragstart', nodes.plain);
  check('dragstart allowed: plain text with no selection', r.prevented === false, 'prevented=' + r.prevented);

  /* helper surface */
  eq('helper: isEditableTarget(input)', lib.isEditableTarget(nodes.input), true);
  eq('helper: isEditableTarget(anchor)', lib.isEditableTarget(nodes.anchor), false);
  eq('helper: isEditableTarget(contenteditable=false island)', lib.isEditableTarget(nodes.ceFalse), false);
  eq('helper: isGuardedTarget(inspect cover)', lib.isGuardedTarget(nodes.inspectCover), true);
  eq('helper: isGuardedTarget(anchor)', lib.isGuardedTarget(nodes.anchor), false);
  eq('helper: shouldBlockDrag(anchor)', lib.shouldBlockDrag(nodes.anchor), false);
  eq('helper: shouldBlockDrag(inspect stage)', lib.shouldBlockDrag(nodes.inspectStage), true);
}

/* ============================================================
   4. context menu is NOT blocked
   ============================================================ */
{
  const env = makeEnv();
  const { nodes } = buildTree();
  const targets = [
    ['img', nodes.img],
    ['inspect case', nodes.inspectCase],
    ['inspect disc label', nodes.inspectDiscLabel],
    ['logo button #brandHome', nodes.brand],
    ['logo .brand-dot', nodes.brandDot],
    ['link', nodes.anchor],
    ['plain description text', nodes.plainText],
    ['input', nodes.input],
    ['textarea', nodes.textarea],
    ['contenteditable', nodes.ceText]
  ];
  for (const [label, target] of targets) {
    const r = env.fire('contextmenu', target);
    check('contextmenu NOT blocked: ' + label, r.prevented === false && r.calls === 0, 'prevented=' + r.prevented + ' listeners=' + r.calls);
  }
  eq('contextmenu: no contextmenu listener installed', env.listeners.contextmenu === undefined, true);
}

/* ============================================================
   5. listeners: exactly one capture dragstart; no drop/pointer listeners
   ============================================================ */
{
  const env = makeEnv();
  const types = Object.keys(env.listeners).sort();
  eq('listeners: exactly dragstart', types.join(','), 'dragstart');
  check('listeners: dragstart installed in capture phase', env.listeners.dragstart.every((e) => e.capture === true));
  eq('listeners: one dragstart handler', env.listeners.dragstart.length, 1);
  eq('install: already installed after load', env.lib.isInstalled(), true);
  eq('install: second call is a no-op', env.lib.install(), false);
  eq('install: still one dragstart handler after second install()', env.listeners.dragstart.length, 1);

  const forbidden = ['dragover', 'drop', 'drag', 'dragend', 'pointerdown', 'pointermove', 'pointerup', 'mousedown', 'mousemove', 'mouseup', 'touchstart', 'touchmove', 'touchend', 'click', 'dblclick'];
  for (const t of forbidden) check('listeners: no ' + t + ' listener', !env.listeners[t], 'found ' + (env.listeners[t] ? env.listeners[t].length : 0));

  const r = env.fire('dragstart', buildTree().nodes.img);
  check('controller: dragstart handler calls preventDefault only (no stopPropagation)', r.prevented === true && r.stopped === false, 'prevented=' + r.prevented + ' stopped=' + r.stopped);
}

/* ============================================================
   6. static checks on protection.js / protection.css / app.js
   ============================================================ */
{
  const js = JS_SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  check('js: exactly one addEventListener registered', (js.match(/addEventListener\(/g) || []).length === 1, String((js.match(/addEventListener\(/g) || []).length));
  check('js: only dragstart is ever registered', !/addEventListener\(\s*['"](dragover|drop|dragend|pointerdown|pointermove|pointerup|mousedown|mousemove|mouseup|touchstart|touchmove|touchend|click|dblclick|contextmenu)/.test(js));
  check('js: no contextmenu handling', !/contextmenu/i.test(js));
  check('js: no pointer-events / setPointerCapture manipulation', !/pointer-events/.test(js) && !/setPointerCapture/.test(js));
  check('js: selector list includes cover surfaces', ['.slot', '.wall-tile', '.inspect-case', '.deck', '.disc', '.fly-clone'].every((s) => js.indexOf(s) !== -1));
  check('js: selector list includes #brandHome and [data-echos-drag-guard]', js.indexOf('#brandHome') !== -1 && js.indexOf('[data-echos-drag-guard]') !== -1);
  check('js: a[href] is NOT in the guard selector', !/['"]a\[href\]['"]/.test(js));
  check('js: exports hoverTitle and panelTitle', /hoverTitle:\s*hoverTitle/.test(js) && /panelTitle:\s*panelTitle/.test(js));
  check('js: suffix is " …"', /TITLE_SUFFIX = ' …'/.test(js));

  const css = CSS_SRC.replace(/\/\*[\s\S]*?\*\//g, '');
  check('css: -webkit-user-drag none (media rule)', /img,\s*picture,\s*svg,\s*image,\s*canvas,\s*video,\s*object,\s*embed\s*\{[^}]*-webkit-user-drag:\s*none/.test(css));
  check('css: touch-callout none on artwork/logo', /-webkit-touch-callout:\s*none/.test(css));
  check('css: brand marks unselectable (user-select none + -webkit-)', /#brandHome,[\s\S]*?-webkit-user-select:\s*none[\s\S]*?user-select:\s*none/.test(css));
  check('css: 3D CD surfaces unselectable', /\.inspect-case,[\s\S]*?user-select:\s*none/.test(css) && /\.deck,[\s\S]*?user-select:\s*none/.test(css));
  check('css: hover-card min-width 0', /\.hover-card\s*\{[^}]*min-width:\s*0/.test(css));
  check('css: title overflow-wrap anywhere', /\.hover-title,\s*\.panel-title,\s*\.booklet-title\s*\{[^}]*overflow-wrap:\s*anywhere/.test(css));
  check('css: panel-title-wrap min-width 0', /\.panel-title-wrap\s*\{[^}]*min-width:\s*0/.test(css));
  check('css: inputs keep user-select text', /input,[\s\S]*?\[contenteditable\]:not\(\[contenteditable="false"\]\)\s*\{[^}]*user-select:\s*text/.test(css));
  check('css: no pointer-events rules', !/pointer-events/.test(css));
  check('css: no line-clamp / ellipsis duplicate', !/line-clamp|text-overflow:\s*ellipsis/.test(css));
  check('css: no overflow hidden', !/overflow:\s*hidden/.test(css));
  check('css: no global user-select none on *, body or html', !/(^|[\s,}])(\*|body|html)\s*\{[^}]*user-select\s*:\s*none/m.test(css));
  check('css: hover card / panel text is not made unselectable', !/\.hover-title[\s\S]{0,120}user-select\s*:\s*none/.test(css) && !/\.panel-title[\s\S]{0,120}user-select\s*:\s*none/.test(css));
  check('css: inputs not inside an unselectable-scope rule', !/#brandHome[\s\S]*?input[\s\S]*?\{[^}]*user-select:\s*none/.test(css));

  check('app.js: hover title clamped via EchosProtection.hoverTitle',
    /fitHoverTitle = window\.EchosProtection && window\.EchosProtection\.hoverTitle;[\s\S]{0,400}dom\.hoverTitle\.textContent = hoverName;/.test(APP_SRC));
  check('app.js: hover full name kept in aria-label when clamped (no native title tooltip)',
    /if \(hoverName !== hoverFull\) dom\.hoverTitle\.setAttribute\('aria-label', a\.name\);\s*else dom\.hoverTitle\.removeAttribute\('aria-label'\);/.test(APP_SRC));
  check('app.js: hover title classes added from the full-name length',
    /const hoverChars = Array\.from\(hoverFull\)\.length;\s*dom\.hoverTitle\.classList\.toggle\('is-long', hoverChars > 20\);\s*dom\.hoverTitle\.classList\.toggle\('is-xlong', hoverChars > 28\);/.test(APP_SRC));
  check('app.js: hover title falls back to raw name without protection.js', /const hoverName = fitHoverTitle \? fitHoverTitle\(a\.name\) : a\.name;/.test(APP_SRC));
  check('app.js: panel title clamped via EchosProtection.panelTitle',
    /fitPanelTitle = window\.EchosProtection && window\.EchosProtection\.panelTitle;[\s\S]{0,400}dom\.panelTitle\.textContent = panelName;/.test(APP_SRC));
  check('app.js: panel full name kept in aria-label when clamped (no native title tooltip)',
    /if \(panelName !== panelFull\) dom\.panelTitle\.setAttribute\('aria-label', album\.name\);\s*else dom\.panelTitle\.removeAttribute\('aria-label'\);/.test(APP_SRC));
  check('protection.js: installs a title-attribute stripper (MutationObserver + sweep)',
    /MutationObserver/.test(js) && /attributeFilter:\s*\['title'\]/.test(js) && /removeAttribute\('title'\)/.test(js));
  check('app.js: panel title falls back to raw name without protection.js', /const panelName = fitPanelTitle \? fitPanelTitle\(album\.name\) : album\.name;/.test(APP_SRC));
  check('app.js: panelGhost still uses first letter of the full name', /dom\.panelGhost\.textContent = letterOf\(album\.name\)/.test(APP_SRC));
}

/* ---------------- summary ---------------- */
console.log('');
if (failures.length) {
  console.log('FAILED ' + failures.length + ' of ' + (passed + failures.length) + ' checks');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
console.log('PASS ' + passed + ' checks (protection.js + protection.css + app.js call sites)');
