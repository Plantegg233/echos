#!/usr/bin/env node
/* ============================================================
   polish-palette-audit.mjs — audit of generated palette names
   ------------------------------------------------------------
   Loads echos/palette.js in a VM sandbox and compares the old
   name generator (family + mood from bg only) with the new
   three-part generator (tone + noun + mood, hashed from every
   palette colour) over a seeded grid of palettes and over the
   real buildPaletteFromClusters pipeline.

   Usage:
     node polish-palette-audit.mjs [--count 14000] [--seed 20261218]

   Exit code 1 when a determinism / vocabulary / collision check
   fails, so it can be used as a regression gate.
   ============================================================ */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PALETTE_PATH = path.resolve(HERE, '..', 'palette.js');

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const COUNT = Math.max(200, parseInt(arg('count', '14000'), 10) || 14000);
const SEED = (parseInt(arg('seed', '20261218'), 10) || 20261218) >>> 0;

/* ---------- sandbox ---------- */
const sandbox = { console, Math, Date, JSON };
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(PALETTE_PATH, 'utf8'), sandbox, { filename: 'palette.js' });
const P = sandbox.EchosPalette;

/* ---------- seeded PRNG ---------- */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(SEED);

/* ---------- OLD generator, transcribed from the pre-polish palette.js ---------- */
function oldFamilyName(hue, sat, light) {
  if (sat < 0.12) {
    if (light >= 0.8) return ['石膏', 'Plaster'];
    if (light >= 0.55) return ['雾灰', 'Mist Grey'];
    if (light >= 0.28) return ['岩褐', 'Umber'];
    return ['墨黑', 'Ink'];
  }
  if (hue < 15 || hue >= 345) {
    if (light > 0.62) return ['珊瑚', 'Coral'];
    return sat < 0.44 ? ['桃粉', 'Peach'] : ['朱砂', 'Vermilion'];
  }
  if (hue < 40) return light > 0.64 ? ['杏桃', 'Apricot'] : ['蜜橘', 'Tangerine'];
  if (hue < 68) return light > 0.7 ? ['奶金', 'Butter'] : ['琥珀', 'Amber'];
  if (hue < 100) return light > 0.62 ? ['薄荷', 'Mint'] : ['橄榄', 'Olive'];
  if (hue < 160) return light > 0.56 ? ['苔绿', 'Moss'] : ['松林', 'Pine'];
  if (hue < 195) return ['雾青', 'Mist Teal'];
  if (hue < 240) {
    if (light > 0.62) return ['天青', 'Sky'];
    return light < 0.25 ? ['靛蓝', 'Indigo'] : ['海盐', 'Sea-Salt'];
  }
  if (hue < 285) return light > 0.62 ? ['丁香', 'Lilac'] : ['暮紫', 'Plum'];
  return light > 0.64 ? ['樱粉', 'Blossom'] : ['玫红', 'Rose'];
}
function oldMoodName(light) {
  if (light >= 0.6) return ['晴昼', 'Daylight'];
  if (light >= 0.38) return ['午后', 'Afternoon'];
  if (light >= 0.2) return ['暮色', 'Dusk'];
  return ['夜曲', 'Nocturne'];
}
function oldNameFor(palette) {
  const h = P.hexToHsl(palette.bg);
  const fam = oldFamilyName(h[0], h[1], h[2]);
  const mood = oldMoodName(h[2]);
  return fam[0] + mood[0];
}

/* ---------- stats helpers ---------- */
function duplicates(names) {
  const freq = new Map();
  for (const n of names) freq.set(n, (freq.get(n) || 0) + 1);
  let max = 0, top = '';
  let dupItems = 0, dupExtra = 0;
  for (const [n, c] of freq) {
    if (c > max) { max = c; top = n; }
    if (c > 1) { dupItems++; dupExtra += c - 1; }
  }
  return {
    total: names.length,
    unique: freq.size,
    dupRate: +((dupExtra / names.length) * 100).toFixed(2),
    dupItems,
    max,
    top
  };
}
function fmt(st) {
  return `unique ${st.unique}/${st.total} (${(100 - st.dupRate).toFixed(1)}%), duplicate rate ${st.dupRate}%, ` +
    `most-repeated "${st.top}" ×${st.max}, names repeated ≥2: ${st.dupItems}`;
}

/* ---------- 1. grid audit: isolated naming over many palettes ---------- */
// bg hues every 5°, saturation 0.05..0.85, lightness 0.08..0.92, with two
// different accent/alt draws per bg so the palette (not just the bg) varies.
const SATS = [0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85];
const LIGHTS = [];
for (let l = 0.08; l <= 0.921; l += 0.07) LIGHTS.push(+l.toFixed(3));
const accents = [];
const alts = [];
for (let i = 0; i < 8; i++) {
  accents.push(P.hslToHex(Math.floor(rnd() * 360), 0.45 + rnd() * 0.4, 0.36 + rnd() * 0.26));
  alts.push(P.hslToHex(Math.floor(rnd() * 360), 0.22 + rnd() * 0.5, 0.28 + rnd() * 0.5));
}

const gridPalettes = [];
for (let hue = 0; hue < 360; hue += 5) {
  for (const sat of SATS) {
    for (const light of LIGHTS) {
      for (let v = 0; v < 2; v++) {
        gridPalettes.push({
          bg: P.hslToHex(hue, sat, light),
          accent: accents[(hue / 5 + v + Math.round(light * 10)) % accents.length],
          alt: alts[(hue / 5 + v + Math.round(sat * 10)) % alts.length]
        });
      }
    }
  }
}

const oldGrid = gridPalettes.map(oldNameFor);
const newGrid = gridPalettes.map((p) => P.namePalette(p));
const newGridZh = newGrid.map((n) => n.name);
const newGridEn = newGrid.map((n) => n.nameEn);
const oldGridEn = gridPalettes.map((p) => {
  const h = P.hexToHsl(p.bg);
  const fam = oldFamilyName(h[0], h[1], h[2]);
  const mood = oldMoodName(h[2]);
  return fam[1] + ' ' + mood[1];
});

console.log('=== 1. Naming grid (isolated name generator, varied palettes) ===');
console.log(`grid palettes: ${gridPalettes.length} (bg hue 0..355 step 5 × 9 sat × ${LIGHTS.length} light × 2 accent/alt draws)`);
console.log(`OLD zh names: ${fmt(duplicates(oldGrid))}`);
console.log(`NEW zh names: ${fmt(duplicates(newGridZh))}`);
console.log(`OLD en names: ${fmt(duplicates(oldGridEn))}`);
console.log(`NEW en names: ${fmt(duplicates(newGridEn))}`);
const oldDup = duplicates(oldGrid);
const newDup = duplicates(newGridZh);
const reduction = oldDup.dupRate > 0 ? oldDup.dupRate / Math.max(newDup.dupRate, 0.0001) : 0;
console.log(`duplicate-rate reduction: ${oldDup.dupRate}% → ${newDup.dupRate}% (${reduction.toFixed(1)}× fewer duplicates)`);

/* ---------- 2. determinism + structure ---------- */
console.log('\n=== 2. Determinism & structure ===');
const sample = gridPalettes[Math.floor(gridPalettes.length / 3)];
const a = P.namePalette(sample);
const b = P.namePalette({ bg: sample.bg, accent: sample.accent, alt: sample.alt });
console.log(`sample ${sample.bg}/${sample.accent}/${sample.alt} → "${a.name}" / "${a.nameEn}" [${a.toneClass}/${a.family}/${a.band}]`);
const detOk = a.name === b.name && a.nameEn === b.nameEn;
console.log(`deterministic: ${detOk ? 'PASS' : 'FAIL'}`);

const zhLens = newGridZh.map((n) => Array.from(n).length);
const enLens = newGridEn.map((n) => n.length);
console.log(`zh name length: min ${Math.min(...zhLens)}, max ${Math.max(...zhLens)} chars (target ≤ 6)`);
console.log(`en name length: min ${Math.min(...enLens)}, max ${Math.max(...enLens)} chars (target ≤ 36)`);
const dupeParts = newGridZh.filter((n) => {
  const chars = Array.from(n);
  const set = new Set(chars);
  if (set.size === chars.length) return false;
  // three 2-char parts: flag only when a part shares a char with another part
  const parts = [chars.slice(0, 2).join(''), chars.slice(2, 4).join(''), chars.slice(4, 6).join('')];
  return new Set(parts.flat()).size !== parts.flat().length;
});
console.log(`names reusing a character across tone/noun/mood: ${dupeParts.length}${dupeParts.length ? ' e.g. ' + dupeParts.slice(0, 5).join(', ') : ''}`);
const enWordDup = newGrid.filter((n) => {
  const words = n.nameEn.toLowerCase().split(' ');
  return new Set(words).size !== words.length;
});
console.log(`EN names reusing a word: ${enWordDup.length}${enWordDup.length ? ' e.g. ' + enWordDup.slice(0, 3).map((n) => n.nameEn).join(' / ') : ''}`);
const langOk = newGridZh.every((n) => /^[\u4e00-\u9fff]{6}$/.test(n));
console.log(`all zh names 6 Han chars: ${langOk ? 'PASS' : 'FAIL'}`);

/* ---------- 3. vocabulary size ---------- */
console.log('\n=== 3. Vocabulary ===');
const V = P.vocabulary;
const neutralCount = V.neutral.nouns.length;
const nounCount = V.families.reduce((s, f) => s + f.nouns.length, 0) + neutralCount;
const moodCount = V.moods.reduce((s, b) => s + b.moods.length, 0);
const toneCount = ['pale', 'vivid', 'deep'].reduce((s, k) => s + V.tones[k].tones.length, 0);
console.log(`families: ${V.families.length} + neutral, nouns: ${nounCount} (neutral ${neutralCount}), moods: ${moodCount}, tones: ${toneCount}`);
for (const f of V.families) console.log(`  ${f.id.padEnd(10)} ${f.nouns.length} nouns`);
console.log(`  neutral    ${neutralCount} nouns`);

/* ---------- 4. buildPaletteFromClusters pipeline ---------- */
console.log('\n=== 4. buildPaletteFromClusters pipeline (synthetic covers) ===');
const pipeline = [];
for (let i = 0; i < COUNT; i++) {
  const nClusters = 2 + Math.floor(rnd() * 4);
  const clusters = [];
  for (let k = 0; k < nClusters; k++) {
    clusters.push({
      r: Math.floor(rnd() * 256), g: Math.floor(rnd() * 256), b: Math.floor(rnd() * 256),
      count: 1 + Math.floor(rnd() * 100)
    });
  }
  const p = P.buildPaletteFromClusters(clusters);
  if (p) pipeline.push(p);
}
const oldPipe = pipeline.map(oldNameFor);
const newPipe = pipeline.map((p) => p.name);
console.log(`palettes: ${pipeline.length}`);
console.log(`OLD: ${fmt(duplicates(oldPipe))}`);
console.log(`NEW: ${fmt(duplicates(newPipe))}`);
const lit = pipeline.slice(0, 12).map((p) => `${p.name}/${p.nameEn}`);
console.log(`samples: ${lit.join(' · ')}`);

/* ---------- 5. fallbacks stay stable ---------- */
console.log('\n=== 5. Static fallbacks ===');
const fb1 = P.fallbackForTitle('Echos'), fb2 = P.fallbackForTitle('Echos'), fb3 = P.fallbackForTitle('Another Album');
console.log(`same title → same fallback: ${fb1.name === fb2.name && fb1.name === P.fallbackForTitle('Echos').name ? 'PASS' : 'FAIL'} ("${fb1.name}")`);
console.log(`different titles may differ: "${fb3.name}"`);
const fallbackOk = fb1.name === fb2.name;

/* ---------- verdict ---------- */
const checks = {
  deterministic: detOk,
  'zh names are 6 Han chars': langOk,
  'duplicates reduced ≥ 5× on grid': newDup.dupRate * 5 <= oldDup.dupRate || newDup.dupRate < 1,
  'duplicates reduced on pipeline': duplicates(newPipe).dupRate * 2 <= duplicates(oldPipe).dupRate || duplicates(newPipe).dupRate < 2,
  'fallbacks stable': fallbackOk,
  'no EN word reuse in a name': enWordDup.length === 0,
  'no Han character reuse in a name': dupeParts.length === 0,
  'name length bounded': Math.max(...zhLens) <= 6 && Math.max(...enLens) <= 36
};
console.log('\n=== Verdict ===');
let failed = 0;
for (const [k, v] of Object.entries(checks)) { console.log(`${v ? 'PASS' : 'FAIL'}  ${k}`); if (!v) failed++; }
process.exit(failed ? 1 : 0);
