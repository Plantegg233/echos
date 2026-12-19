/* ECHOS — static checks for the CD inner-page art (discart.js / discart.css).
   Run:  node echos/tools/polish-discart-test.mjs
   No dependencies, no browser. Exits 1 on any failure. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const js = readFileSync(join(root, 'discart.js'), 'utf8');
const css = readFileSync(join(root, 'discart.css'), 'utf8');

let failures = 0;
function check(name, ok, detail) {
  if (ok) { console.log('  PASS  ' + name); return; }
  failures++;
  console.log('  FAIL  ' + name + (detail ? '  -- ' + detail : ''));
}

const sandbox = { window: {} };
sandbox.window = sandbox;
vm.runInNewContext(js, sandbox, { filename: 'discart.js' });
const api = sandbox.window && sandbox.window.EchosDiscArt;
check('api: window.EchosDiscArt.pageArt is a function', !!api && typeof api.pageArt === 'function');
check('api: motifOf + 6 motifs exported', !!api && typeof api.motifOf === 'function' && Array.isArray(api.motifs) && api.motifs.length === 6
  && ['flora', 'celestial', 'geometric', 'tide', 'confetti', 'sound'].every(m => api.motifs.includes(m)));

const pageArt = api.pageArt;

/* --- fixtures ------------------------------------------------------------ */
const seedSwag = {
  id: 'seed:284075851', neteaseId: 284075851, name: 'SWAG II', artist: 'Justin Bieber',
  releaseYear: 2025, catalog: 'ECH-003', tracks: Array.from({ length: 44 }, (_, i) => ({ disc: i < 23 ? 1 : 2, no: (i % 23) + 1 })),
  palette: { nameEn: 'Coral Daylight', nameZh: '珊瑚晴昼', bg: '#F4BAC8', text: '#1B1612', accent: '#CD7085', alt: '#B88794', swatch: ['#F4BAC8', '#CD7085', '#B88794', '#1B1612'] }
};
const cake = {
  id: 428476, name: 'The Wall', artist: 'Pink Floyd', releaseYear: 1979, catalog: 'ECH-004',
  palette: { nameEn: 'Sea-Salt Afternoon', nameZh: '海盐午后', bg: '#BFD9D2', text: '#1B1612', accent: '#C96A45', alt: '#7D8F93', swatch: ['#BFD9D2', '#C96A45', '#7D8F93', '#1B1612'] }
};
/* real fetched palettes (cover-extracted names + colours) + two synthetic
   palettes that exercise the pop and music motifs */
const wallReal = {
  id: 428476, name: 'The Wall', artist: 'Pink Floyd', releaseYear: 1979, catalog: 'ECH-004',
  palette: { nameEn: 'Delicate Mist Teal Morning Star', nameZh: '薄雾青星', bg: '#DEE5E7', text: '#1B1612', accent: '#B07A70', alt: '#7D8F93', swatch: ['#DEE5E7', '#B07A70', '#7D8F93', '#1B1612'] }
};
const bbc = {
  id: 34875705, name: 'The Complete BBC Sessions', artist: 'Led Zeppelin', releaseYear: 2016, catalog: 'ECH-005',
  palette: { nameEn: 'Delicate Snow Clear Sky', nameZh: '雪后清空', bg: '#E1E5E3', text: '#1B1612', accent: '#5C7A82', alt: '#9FB2B8', swatch: ['#E1E5E3', '#5C7A82', '#9FB2B8', '#1B1612'] }
};
const bad = {
  id: 1958163, name: 'Bad', artist: 'Michael Jackson', releaseYear: 1987, catalog: 'ECH-002',
  palette: { nameEn: 'Plaster Daylight', nameZh: '石膏晴昼', bg: '#E5E3E1', text: '#1B1612', accent: '#88303E', alt: '#D9CCBF', swatch: ['#E5E3E1', '#88303E', '#D9CCBF', '#1B1612'] }
};
const imok = {
  id: 'seed:15196', neteaseId: 15196, name: "I'm OK", artist: '陶喆', releaseYear: 1999, catalog: 'ECH-001',
  palette: { nameEn: 'Amber Afternoon', nameZh: '琥珀午后', bg: '#D7C423', text: '#1B1612', accent: '#948624', alt: '#665B29', swatch: ['#D7C423', '#948624', '#665B29', '#1B1612'] }
};
const neon = {
  id: 'synth:neon', name: 'Sugar Rush', artist: 'Echo Pop', releaseYear: 2024, catalog: 'SYN-01',
  palette: { nameEn: 'Neon Candy Pop', nameZh: '霓虹糖纸', bg: '#FFB3D9', text: '#2A1030', accent: '#FF4FA3', alt: '#7A5CFF', swatch: ['#FFB3D9', '#FF4FA3', '#7A5CFF', '#2A1030'] }
};
const vinyl = {
  id: 'synth:vinyl', name: 'Sessions at the Roundhouse', artist: 'The Echos', releaseYear: 2023, catalog: 'SYN-02',
  palette: { nameEn: 'Vinyl Groove', nameZh: '唱片律动', bg: '#4A3428', text: '#F2E7D8', accent: '#C98B4B', alt: '#8C6A4F', swatch: ['#4A3428', '#C98B4B', '#8C6A4F', '#F2E7D8'] }
};

/* --- determinism / variation -------------------------------------------- */
const h1 = pageArt(seedSwag, 1);
const h1b = pageArt(seedSwag, 1);
const h2 = pageArt(seedSwag, 2);
const hc1 = pageArt(cake, 1);
check('deterministic: same album+disc gives identical output', h1 === h1b);
check('varies by disc', h1 !== h2);
check('varies by album', h1 !== hc1);
check('does not mutate the album object', JSON.stringify(seedSwag).indexOf('cda-') < 0 && Object.keys(seedSwag).length === 8);
const clone = JSON.parse(JSON.stringify(cake));
check('same album data (different key order) gives same output', pageArt(clone, 1) === hc1);

/* --- markup shape -------------------------------------------------------- */
check('root element is <div class="cda-layer">', /^<div class="cda-layer"[ >]/.test(h1));
const classTokens = [...h1.matchAll(/class="([^"]+)"/g)].flatMap(m => m[1].split(/\s+/));
check('all class tokens are cda- prefixed', classTokens.every(c => c.startsWith('cda-')), classTokens.filter(c => !c.startsWith('cda-')).join(','));
check('no id attributes', !/\sid="/.test(h1));
check('no inline style attributes', !/\sstyle="/.test(h1));
check('no event handler attributes', !/\son[a-z]+="/i.test(h1));
check('no img/link/script/iframe', !/<(img|link|script|iframe|video|audio|object|embed)\b/i.test(h1));
check('no external href/src', !/\s(href|src)="/.test(h1));
check('no url() / @import in markup', !/url\(|@import/i.test(h1));
check('no title attributes', !/\stitle="/.test(h1));
check('svg has explicit viewBox 0 0 340 300', /<svg[^>]*viewBox="0 0 340 300"/.test(h1));

/* --- content ------------------------------------------------------------- */
check('title text present', h1.includes('SWAG II') || h1.includes('SWAG<br>II'));
check('artist present', h1.includes('Justin Bieber'));
check('DISC 01 / SIDE A on disc 1', /cda-disc">DISC 01</.test(h1) && /cda-side">SIDE A</.test(h1));
check('DISC 02 / SIDE B on disc 2', /cda-disc">DISC 02</.test(h2) && /cda-side">SIDE B</.test(h2));
check('catalog present', h1.includes('CAT. ECH-003'));
check('year present', h1.includes('2025'));
check('palette name present', h1.includes('CORAL DAYLIGHT') || h1.includes('Coral Daylight'));
check('4 palette swatches', (h1.match(/class="cda-sw /g) || []).length === 4);
check('disc beyond 26 -> SIDE AA', pageArt(cake, 27).includes('SIDE AA'));
check('disc 0/undefined -> DISC 01', pageArt(cake, 0).includes('DISC 01') && pageArt(cake, undefined).includes('DISC 01'));
check('album without palette/fields does not throw', typeof pageArt({ name: 'X' }, 1) === 'string' && typeof pageArt(null, 1) === 'string');
check('empty album name falls back to Untitled', pageArt({}, 1).includes('Untitled'));

/* --- escaping ------------------------------------------------------------ */
const evil = { id: 9, name: '<b>"Wall" & </b>', artist: '<img src=x onerror=1>', releaseYear: '<i>1980</i>', catalog: '<script>', palette: { nameEn: '<u>P</u>' } };
const he = pageArt(evil, 1);
check('no raw markup from album fields', !/<b>|<img|<i>|<script>|<u>/.test(he), he.slice(0, 200));
check('escaped markup entities present', he.includes('&lt;') && he.includes('&quot;') && he.includes('&amp;'));
check('no unescaped quote-in-attribute style injection', !/onerror=/.test(he));

/* --- title fitting ------------------------------------------------------- */
const serifEm = ch => {
  const c = ch.codePointAt(0);
  if (ch === ' ') return 0.27;
  if (c >= 0x2e80 && c <= 0x9fff) return 1;
  if (ch === 'm' || ch === 'w' || ch === 'M' || ch === 'W') return 0.74;
  if ("ilI.,:;'!|`".includes(ch)) return 0.25; /* narrow glyphs: must come before the a-z range */
  if (ch >= 'A' && ch <= 'Z') return 0.6;
  if (ch >= 'a' && ch <= 'z') return 0.45;
  if (ch >= '0' && ch <= '9') return 0.54;
  if ('-–—'.includes(ch)) return 0.34;
  if (ch === '…') return 0.8;
  return 0.42;
};
function titleInfo(html) {
  const m = html.match(/class="cda-title cda-title--(\d+)"><p class="cda-kicker">[\s\S]*?<\/p><p class="cda-name">([\s\S]*?)<\/p>/) ||
    html.match(/class="cda-title cda-title--(\d+)"><p class="cda-name">([\s\S]*?)<\/p>/);
  if (!m) return null;
  const lines = m[2].split('<br>').map(s => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"));
  const size = Number(m[1]);
  return { size, lines, width: lines.map(l => [...l].reduce((a, ch) => a + serifEm(ch), 0) * size) };
}
const longFixtures = [
  { name: '七', label: '1 CJK' },
  { name: '一二三四五六七八九十'.repeat(3), label: '30 CJK' },
  { name: '一二三四五六七八九十'.repeat(6), label: '60 CJK' },
  { name: '一二三四五六七八九十'.repeat(12), label: '120 CJK' },
  { name: 'The Complete BBC Sessions', label: '21 latin' },
  { name: 'A Very Long Album Title That Goes On And On And On Forever', label: 'long latin' },
  { name: 'Supercalifragilisticexpialidocious', label: 'single long word' },
  { name: 'https://music.example.com/album/1234567890?utm_source=very-long-url', label: 'URL-like' }
];
for (const fx of longFixtures) {
  const t = titleInfo(pageArt({ id: 1, name: fx.name, artist: 'Artist', releaseYear: 2024 }, 1));
  check('fit [' + fx.label + ']: 1-3 lines, max 72px at its size',
    !!t && t.lines.length >= 1 && t.lines.length <= 3 && t.width.every(w => w <= 72.5) && t.lines.every(l => l.length > 0),
    t ? `size ${t.size}, lines ${t.lines.length}, widths ${t.width.map(w => w.toFixed(1)).join('/')}` : 'no title block');
  const cjk = /[\u2e80-\u9fff]/.test(fx.name);
  if (t && [...fx.name].length > 72 && cjk) check('fit [' + fx.label + ']: truncated with ellipsis', t.lines.join('').includes('…'));
  if (t && fx.name.length > 60 && !cjk) check('fit [' + fx.label + ']: truncated with ellipsis', t.lines.join('').includes('…'));
}

/* --- palette-driven motif selection ------------------------------------- */
const motifCases = [
  ['SWAG II d1', seedSwag, 1, 'flora'],
  ['SWAG II d2', seedSwag, 2, 'confetti'],
  ['The Wall d1', wallReal, 1, 'tide'],
  ['The Wall d2', wallReal, 2, null],
  ['BBC d1', bbc, 1, ['celestial', 'sound']], /* snow/sky cue + BBC/sessions cue tie; hash picks */
  ['BBC d2', bbc, 2, ['celestial', 'sound']],
  ['Bad d1', bad, 1, 'geometric'],
  ['Bad d2', bad, 2, null],
  ["I'm OK d1", imok, 1, 'flora'],
  ["I'm OK d2", imok, 2, 'confetti'],
  ['Neon d1', neon, 1, 'confetti'],
  ['Neon d2', neon, 2, null],
  ['Vinyl d1', vinyl, 1, 'sound'],
  ['Vinyl d2', vinyl, 2, null]
];
for (const [label, album, disc, expected] of motifCases) {
  const html = pageArt(album, disc), m = api.motifOf(album, disc);
  if (expected) check(`motif [${label}]: palette picks ${[].concat(expected).join(' / ')}`, [].concat(expected).includes(m), 'got ' + m);
  check(`motif [${label}]: data-motif matches motifOf (${m})`, html.includes('data-motif="' + m + '"') && html.includes('cda-deco cda-deco--' + m));
  if (disc === 1) check(`motif [${label}]: stable across calls`, api.motifOf(album, 1) === api.motifOf(album, 1) && pageArt(album, 1) === html);
  if (disc === 2) check(`motif [${label}]: disc 2 differs from disc 1`, m !== api.motifOf(album, 1));
}
/* same album fields, different palette -> different family (palette-driven) */
const bareBase = { id: 'p:test', name: 'Untitled', artist: 'X' };
const bareNeon = { ...bareBase, palette: { nameEn: 'Neon Candy Pop', bg: '#FFB3D9', text: '#2A1030', accent: '#FF4FA3', alt: '#7A5CFF' } };
const bareSnow = { ...bareBase, palette: { nameEn: 'Snow Sky', bg: '#E1E5E3', text: '#1B1612', accent: '#5C7A82', alt: '#9FB2B8' } };
const bareSea = { ...bareBase, palette: { nameEn: 'Sea Mist', bg: '#BFD9D2', text: '#1B1612', accent: '#C96A45', alt: '#7D8F93' } };
check('motif: palette alone drives family (confetti / celestial / tide)',
  api.motifOf(bareNeon, 1) === 'confetti' && api.motifOf(bareSnow, 1) === 'celestial' && api.motifOf(bareSea, 1) === 'tide',
  [api.motifOf(bareNeon, 1), api.motifOf(bareSnow, 1), api.motifOf(bareSea, 1)].join('/'));
const allMotifs = new Set(motifCases.map(([, a, d]) => api.motifOf(a, d)));
check('motif: all 6 families occur across the fixtures', api.motifs.every(m => allMotifs.has(m)), [...allMotifs].join(','));
const floraCount = motifCases.filter(([, a, d]) => api.motifOf(a, d) === 'flora').length;
check('motif: flora is not the dominant decoration (<= 4 of 14 cases)', floraCount <= 4, 'flora cases: ' + floraCount);

/* --- geometry: decor stays outside the tray well and inside the page ----- */
const CX = 170, CY = 150;
const dist = (x, y) => Math.hypot(x - CX, y - CY);
for (const [label, album, disc] of motifCases) {
  const html = pageArt(album, disc), motif = api.motifOf(album, disc);
  const flowers = [...html.matchAll(/<g class="cda-flower" transform="translate\((-?[\d.]+) (-?[\d.]+)\)">/g)].map(m => [+m[1], +m[2]]);
  const stars = [...html.matchAll(/<path class="cda-star" d="M([\d.]+) ([\d.]+) Q/g)].map(m => [+m[1], +m[2] + 2.5]);
  const circles = [...html.matchAll(/<circle class="([^"]+)" cx="(-?[\d.]+)" cy="(-?[\d.]+)" r="(-?[\d.]+)"/g)].map(m => ({ cls: m[1], x: +m[2], y: +m[3], r: +m[4] }));
  const marks = [...circles.filter(c => /^cda-(orb|ringlet)/.test(c.cls)).map(c => [c.x, c.y]),
    [...html.matchAll(/<path class="cda-moon" transform="rotate\(-?[\d.]+ (-?[\d.]+) (-?[\d.]+)\)"/g)].map(m => [+m[1], +m[2]]),
    [...html.matchAll(/<g class="cda-note[^"]*" transform="translate\((-?[\d.]+) (-?[\d.]+)\)/g)].map(m => [+m[1], +m[2]]),
    [...html.matchAll(/<path class="cda-(?:chip|plus|dash)[^"]*" transform="translate\((-?[\d.]+) (-?[\d.]+)\)/g)].map(m => [+m[1], +m[2]]),
    [...html.matchAll(/<rect class="cda-chip[^"]*" [^>]*transform="translate\((-?[\d.]+) (-?[\d.]+)\)/g)].map(m => [+m[1], +m[2]]),
    flowers
  ].flat().filter(p => p.length === 2);
  const inPage = p => p[0] > 9 && p[0] < 331 && p[1] > 9 && p[1] < 291;
  const rounded = circles.filter(c => /^cda-(orb|ringlet|moon|vinyl)/.test(c.cls));
  const roundedIn = rounded.every(c => c.x - c.r >= 8.5 && c.x + c.r <= 331.5 && c.y - c.r >= 8.5 && c.y + c.r <= 291.5);
  check(`geometry [${label} ${motif}]: motif marks clear of tray well (r>=134)`, marks.every(p => dist(p[0], p[1]) >= 134), marks.filter(p => dist(p[0], p[1]) < 134).map(p => dist(p[0], p[1]).toFixed(0)).join(','));
  check(`geometry [${label} ${motif}]: stars clear of tray well (r>=124)`, stars.every(p => dist(p[0], p[1]) >= 124), stars.filter(p => dist(p[0], p[1]) < 124).map(p => dist(p[0], p[1]).toFixed(0)).join(','));
  check(`geometry [${label} ${motif}]: marks inside 340x300 and circles inside the frame`, marks.every(inPage) && stars.every(p => p[0] > 8 && p[0] < 332 && p[1] > 8 && p[1] < 292) && roundedIn);
  /* motif-specific marks */
  let ok = false, detail = '';
  if (motif === 'flora') {
    ok = flowers.length >= 3; detail = 'flowers ' + flowers.length;
  } else if (motif === 'celestial') {
    const moons = (html.match(/class="cda-moon/g) || []).length, lines = (html.match(/class="cda-const-line"/g) || []).length;
    ok = moons >= 3 && lines >= 2 && circles.filter(c => /^cda-orb/.test(c.cls)).length >= 4; detail = 'moons ' + moons + ', constellations ' + lines;
  } else if (motif === 'geometric') {
    const rays = (html.match(/class="cda-ray/g) || []).length, fans = (html.match(/class="cda-fanarc/g) || []).length;
    ok = rays >= 8 && fans >= 3; detail = 'rays ' + rays + ', fans ' + fans;
  } else if (motif === 'tide') {
    const waves = (html.match(/class="cda-wave/g) || []).length, dots = circles.filter(c => /^cda-(orb|ringlet)/.test(c.cls)).length;
    ok = waves >= 6 && dots >= 3; detail = 'waves ' + waves + ', dots ' + dots;
  } else if (motif === 'confetti') {
    const bits = (html.match(/class="cda-chip|class="cda-plus|class="cda-dash/g) || []).length + circles.filter(c => /^cda-(orb|ringlet)/.test(c.cls)).length;
    ok = bits >= 12; detail = 'bits ' + bits;
  } else if (motif === 'sound') {
    const notes = (html.match(/<g class="cda-note/g) || []).length, bars = (html.match(/class="cda-bar"/g) || []).length, vinyls = (html.match(/class="cda-vinyl/g) || []).length;
    ok = notes >= 4 && bars >= 5 && vinyls >= 3; detail = 'notes ' + notes + ', bars ' + bars + ', vinyl ' + vinyls;
  }
  check(`geometry [${label} ${motif}]: motif-specific decoration present`, ok, detail);
  check(`geometry [${label} ${motif}]: flowers only appear on the flora motif`, motif === 'flora' || flowers.length === 0, 'flowers ' + flowers.length);
  /* equaliser / bar rectangles stay inside the frame */
  let barsIn = true;
  for (const m of html.matchAll(/<rect class="cda-bar" x="(-?[\d.]+)" y="(-?[\d.]+)" width="(-?[\d.]+)" height="(-?[\d.]+)"/g)) {
    const x = +m[1], y = +m[2], w = +m[3], h = +m[4];
    if (x < 9 || y < 9 || x + w > 331 || y + h > 291) barsIn = false;
  }
  check(`geometry [${label} ${motif}]: bars/waveforms inside the frame`, barsIn);
}

/* --- CSS checks ---------------------------------------------------------- */
const cssClean = css.replace(/\/\*[\s\S]*?\*\//g, '');
check('css: no url(), @import, @font-face', !/url\(|@import|@font-face/i.test(cssClean));
let cssOk = true, badSel = [];
for (const m of cssClean.matchAll(/([^{}]+)\{/g)) {
  const prelude = m[1].trim();
  if (!prelude || prelude.startsWith('@')) continue;
  for (const sel of prelude.split(',')) {
    const s = sel.trim();
    if (!s) continue;
    if (!s.startsWith('.cda-') && !/^(\d+%|from|to|)$/.test(s)) { cssOk = false; badSel.push(s); }
  }
}
check('css: every selector scoped to .cda-', cssOk, badSel.join(' | '));
check('css: layer is absolute, inset 0, pointer-events none, overflow hidden, z-index 0',
  /\.cda-layer\s*\{[^}]*position:\s*absolute[^}]*inset:\s*0[^}]*z-index:\s*0[^}]*overflow:\s*hidden[^}]*pointer-events:\s*none/s.test(cssClean));
check('css: palette-driven via --p-bg/--p-text/--p-accent/--p-alt', ['--p-bg', '--p-text', '--p-accent', '--p-alt'].every(v => cssClean.includes('var(' + v)));
check('css: no hard-coded colours outside palette fallbacks', !/#[0-9a-fA-F]{3,8}\b/.test(cssClean.replace(/var\(--p-[a-z-]+,\s*#[0-9a-fA-F]{3,8}\)/g, '')));
check('css: prefers-reduced-motion handled', /prefers-reduced-motion:\s*reduce/.test(cssClean));
check('css: no position fixed', !/position:\s*fixed/.test(cssClean));
check('css: title sizes 17..10 present', [17, 16, 15, 14, 13, 12, 11, 10].every(s => cssClean.includes('.cda-title--' + s + ' .cda-name')));
check('css: keyframes are cda- prefixed', [...cssClean.matchAll(/@keyframes\s+([\w-]+)/g)].every(m => m[1].startsWith('cda-')));
check('css: motif primitives styled (orb/ringlet/chip/const/moon/ray/fan/wave/note/vinyl/bar)',
  ['.cda-orb', '.cda-ringlet', '.cda-chip', '.cda-const-line', '.cda-moon', '.cda-ray', '.cda-fanarc', '.cda-wave', '.cda-note', '.cda-vinyl', '.cda-bar', '.cda-deco'].every(s => cssClean.includes(s)));

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
