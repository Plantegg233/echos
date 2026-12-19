#!/usr/bin/env node
/**
 * Echos — standalone single-file build.
 *
 * Reads the regular multi-file app in the project root and writes one
 * self-contained HTML file:
 *
 *   node tools/build-standalone.mjs
 *   -> Echos-standalone.html
 *
 * Everything needed for the built-in library is embedded as data URIs:
 * stylesheet, scripts, seed data, the 3 covers, the fonts, the grain
 * texture and the favicon. No audio is bundled — playback always streams
 * from the local Echos server.
 *
 * Notes:
 *  - The two large Noto CJK variable fonts are replaced by WOFF2 subsets
 *    from tools/standalone/ (current UI text + GB2312). Characters outside
 *    that set fall back to the next font in the CSS stack (system fonts).
 *  - No demo audio is bundled. Playback always asks the local server for
 *    a stream, so the single file stays small.
 *  - Network features (NetEase search / login / audio-url) still call the
 *    local server; core.js already switches API_BASE to
 *    http://127.0.0.1:4173 when opened from file://.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const toolsDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(toolsDir, '..');
const subsetDir = path.join(toolsDir, 'standalone');
const outFile = path.join(root, 'Echos-standalone.html');

const fail = (message) => {
  console.error('build-standalone: ' + message);
  process.exit(1);
};
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const count = (text, needle) => text.split(needle).length - 1;

const MIME = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};
const mimeFor = (rel) => MIME[path.extname(rel).toLowerCase()] || 'application/octet-stream';

const assetCache = new Map();
function dataUri(rel) {
  if (!assetCache.has(rel)) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) fail('missing asset: ' + rel);
    assetCache.set(rel, 'data:' + mimeFor(rel) + ';base64,' + fs.readFileSync(abs).toString('base64'));
  }
  return assetCache.get(rel);
}
function subsetUri(file) {
  const abs = path.join(subsetDir, file);
  if (!fs.existsSync(abs)) {
    fail('missing font subset ' + path.relative(root, abs) + ' — see tools/standalone/README.md');
  }
  return 'data:font/woff2;base64,' + fs.readFileSync(abs).toString('base64');
}
function parseWindowJson(source, name) {
  const marker = name + ' = ';
  const start = source.indexOf(marker);
  if (start < 0) fail('could not find "' + name + ' = " in data file');
  const body = source.slice(start + marker.length);
  const end = body.lastIndexOf(';');
  if (end < 0) fail('could not find the closing ";" after ' + name);
  try {
    return JSON.parse(body.slice(0, end));
  } catch (err) {
    fail('could not parse ' + name + ' as JSON: ' + err.message);
  }
}
function replaceExact(text, needle, replacement, label) {
  const n = count(text, needle);
  if (n < 1) fail('expected to find ' + label);
  return text.split(needle).join(replacement);
}

/* ------------------------------------------------------------------ inputs */
const htmlSource = read('index.html');
const cssSource = read('styles.css');
const extrasCss = read('extras.css');
const protectionCss = read('protection.css');
const librariesCss = read('libraries.css');
const communityCss = read('community.css');
const discartCss = read('discart.css');
const paletteJs = read('palette.js');
const coreJs = read('core.js');
const protectionJs = read('protection.js');
const librariesJs = read('libraries.js');
const communityJs = read('community.js');
const discartJs = read('discart.js');
const appJs = read('app.js');
const extrasJs = read('extras.js');
const soundJs = read('sound.js');
const seedSource = read('data/seed-data.js');

if (/<\/script/i.test(paletteJs + coreJs + protectionJs + librariesJs + communityJs + discartJs + appJs + extrasJs + soundJs)) fail('a JS source contains "</script"');
if (/<\/style/i.test(cssSource + extrasCss + protectionCss + librariesCss + communityCss + discartCss)) fail('a CSS source contains "</style"');
if (/assets\//.test(extrasCss + protectionCss + librariesCss + communityCss + discartCss)) fail('an extra CSS source references assets/, which this build does not inline');

/* ------------------------------------------------------------ css + fonts */
let css = cssSource;
const serifSubset = subsetUri('NotoSerifSC-VF.gb2312.woff2');
const sansSubset = subsetUri('NotoSansSC-VF.gb2312.woff2');
css = replaceExact(
  css,
  "url('assets/fonts/NotoSerifSC-VF.ttf') format('truetype')",
  "url('" + serifSubset + "') format('woff2')",
  'the Noto Serif SC @font-face source'
);
css = replaceExact(
  css,
  "url('assets/fonts/NotoSansSC-VF.ttf') format('truetype')",
  "url('" + sansSubset + "') format('woff2')",
  'the Noto Sans SC @font-face source'
);
css = css.replace(/url\((['"]?)(assets\/[^'")]+)\1\)/g, (match, quote, rel) => {
  return "url('" + dataUri(rel) + "')";
});
if (/assets\//.test(css)) fail('styles.css still references assets/ after inlining');

/* --------------------------------------------------------------- seed data */
const seed = parseWindowJson(seedSource, 'window.ECHOS_SEED');
if (!seed || !Array.isArray(seed.albums)) fail('seed data has no albums array');
let embeddedCovers = 0;
for (const album of seed.albums) {
  if (typeof album.cover === 'string' && album.cover.startsWith('assets/')) {
    album.cover = dataUri(album.cover);
    embeddedCovers += 1;
  }
}
const seedJs = '/* Echos seed albums — embedded for the standalone build. */\n' +
  'window.ECHOS_SEED = ' + JSON.stringify(seed) + ';';

if (/assets\//.test(seedJs)) fail('seed data still references assets/ after inlining');

/* ------------------------------------------------------------- html inlining */
let html = htmlSource;

// favicon -> data URI
html = replaceExact(
  html,
  '<link rel="icon" href="assets/favicon.svg" type="image/svg+xml">',
  '<link rel="icon" href="' + dataUri('assets/favicon.svg') + '" type="image/svg+xml">',
  'the favicon link'
);

// mark the build so core.js can enable the remote network layer even when the
// file is opened through an HTTP preview / static host instead of file://
html = replaceExact(
  html,
  '<head>',
  '<head>\n  <meta name="echos-standalone" content="1">',
  'the head element'
);

// preload hints are meaningless in a single file
html = html.replace(/^[ \t]*<link rel="preload"[^>]*>\r?\n/gm, '');

// stylesheet -> inline <style>
html = replaceExact(
  html,
  '<link rel="stylesheet" href="styles.css">',
  '<style>\n' + css + '\n</style>',
  'the styles.css link'
);
html = replaceExact(
  html,
  '<link rel="stylesheet" href="extras.css">',
  '<style>\n/* Echos extras.css — inlined for the standalone build. */\n' + extrasCss + '\n</style>',
  'the extras.css link'
);
html = replaceExact(
  html,
  '<link rel="stylesheet" href="protection.css">',
  '<style>\n/* Echos protection.css — inlined for the standalone build. */\n' + protectionCss + '\n</style>',
  'the protection.css link'
);
html = replaceExact(
  html,
  '<link rel="stylesheet" href="libraries.css">',
  '<style>\n/* Echos libraries.css — inlined for the standalone build. */\n' + librariesCss + '\n</style>',
  'the libraries.css link'
);
html = replaceExact(
  html,
  '<link rel="stylesheet" href="community.css">',
  '<style>\n/* Echos community.css — inlined for the standalone build. */\n' + communityCss + '\n</style>',
  'the community.css link'
);
html = replaceExact(
  html,
  '<link rel="stylesheet" href="discart.css">',
  '<style>\n/* Echos discart.css — inlined for the standalone build. */\n' + discartCss + '\n</style>',
  'the discart.css link'
);

// classic scripts, in their original order
const inlineScripts = new Map([
  ['palette.js', paletteJs],
  ['data/seed-data.js', seedJs],
  ['core.js', coreJs],
  ['protection.js', protectionJs],
  ['libraries.js', librariesJs],
  ['community.js', communityJs],
  ['discart.js', discartJs],
  ['app.js', appJs],
  ['extras.js', extrasJs],
  ['sound.js', soundJs],
]);
const usedScripts = [];
html = html.replace(/<script src="([^"]+)" defer><\/script>/g, (match, src) => {
  const body = inlineScripts.get(src);
  if (body === undefined) fail('unexpected external script: ' + src);
  usedScripts.push(src);
  return '<script>\n/* Echos ' + src + ' — inlined for the standalone build. */\n' + body + '\n</script>';
});
if (usedScripts.length !== inlineScripts.size) {
  fail('expected ' + inlineScripts.size + ' external scripts, inlined ' + usedScripts.length);
}

/* --------------------------------------------------------------- validations */
if (/assets\//.test(html)) fail('the output still contains an assets/ path');
if (/<script[^>]+\bsrc=/.test(html)) fail('the output still contains an external script');
if (/<link[^>]+\bhref="(?!data:)/.test(html)) fail('the output still contains an external link');
const expected = [
  ['audio data URIs', 'data:audio/', 0],
  ['cover data URIs', 'data:image/webp;base64,', embeddedCovers],
  ['font data URIs', 'data:font/woff2;base64,', 7],
  ['grain data URIs', 'data:image/png;base64,', 3],
  ['favicon data URIs', 'data:image/svg+xml;base64,', 1],
  ['inline </script> closers', '</script>', 11],
];
if (embeddedCovers !== seed.albums.length) fail('only ' + embeddedCovers + ' of ' + seed.albums.length + ' covers were embedded');
for (const [label, needle, want] of expected) {
  const got = count(html, needle);
  if (got !== want) fail(label + ': expected ' + want + ', found ' + got);
}
if (fs.existsSync(path.join(subsetDir, 'charset.txt'))) {
  const charset = fs.readFileSync(path.join(subsetDir, 'charset.txt'), 'utf8');
  const used = new Set();
  for (const text of [htmlSource, cssSource, extrasCss, protectionCss, librariesCss, communityCss, discartCss, paletteJs, coreJs, protectionJs, librariesJs, communityJs, discartJs, appJs, extrasJs, soundJs, seedJs]) {
    for (const ch of text) if (ch.codePointAt(0) > 0x7f) used.add(ch);
  }
  const missing = [...used].filter((ch) => !charset.includes(ch));
  if (missing.length) {
    console.warn('build-standalone: ' + missing.length + ' character(s) not in the embedded font subset ' +
      '(system fonts will cover them): ' + missing.slice(0, 40).join(''));
  }
}

fs.writeFileSync(outFile, html, 'utf8');
const size = fs.statSync(outFile).size;
console.log('Echos standalone build written: ' + path.relative(root, outFile));
console.log('  size: ' + (size / 1024 / 1024).toFixed(2) + ' MB (' + size + ' bytes)');
console.log('  albums: ' + seed.albums.length + ' | covers embedded: ' + embeddedCovers +
  ' | audio bundled: none | scripts inlined: ' + usedScripts.length);
console.log('  fonts: 5 Latin woff2 + 2 CJK subsets (tools/standalone) | texture + favicon embedded');
