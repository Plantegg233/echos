/* ============================================================
   ECHOS — colour atelier
   Turns a sleeve into a named palette: bg / text / accent / alt.
   Used by app.js when a fresh album arrives from NetEase Cloud Music.
   ============================================================ */
(function (global) {
  'use strict';

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const wrapHue = (h) => ((h % 360) + 360) % 360;

  function hexToRgb(hex) {
    if (typeof hex !== 'string') return null;
    let h = hex.trim().replace(/^#/, '');
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
  }

  function rgbToHex(r, g, b) {
    const to = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
    return ('#' + to(r) + to(g) + to(b)).toUpperCase();
  }

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r: h = ((g - b) / d + (g < b ? 6 : 0)); break;
        case g: h = ((b - r) / d + 2); break;
        default: h = ((r - g) / d + 4);
      }
      h *= 60;
    }
    return [wrapHue(h), clamp(s, 0, 1), clamp(l, 0, 1)];
  }

  function hslToRgb(h, s, l) {
    h = wrapHue(h) / 360; s = clamp(s, 0, 1); l = clamp(l, 0, 1);
    if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue2rgb = (t) => {
      t = ((t % 1) + 1) % 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return [Math.round(hue2rgb(h + 1 / 3) * 255), Math.round(hue2rgb(h) * 255), Math.round(hue2rgb(h - 1 / 3) * 255)];
  }

  function hslToHex(h, s, l) { const [r, g, b] = hslToRgb(h, s, l); return rgbToHex(r, g, b); }
  function hexToHsl(hex) { const c = hexToRgb(hex) || { r: 30, g: 26, b: 21 }; return rgbToHsl(c.r, c.g, c.b); }

  function relLum(hex) {
    const c = hexToRgb(hex) || { r: 0, g: 0, b: 0 };
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  }

  function contrast(a, b) {
    const la = relLum(a), lb = relLum(b);
    const hi = Math.max(la, lb), lo = Math.min(la, lb);
    return (hi + 0.05) / (lo + 0.05);
  }

  function pickText(bgHex) {
    const dark = '#1B1612', light = '#F9F3E7';
    return contrast(bgHex, light) >= contrast(bgHex, dark) ? light : dark;
  }

  function hexToRgba(hex, alpha) {
    const c = hexToRgb(hex) || { r: 30, g: 26, b: 21 };
    return `rgba(${c.r},${c.g},${c.b},${alpha})`;
  }

  function rgbDist(a, b) {
    return Math.sqrt((a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2);
  }

  function hslDist(a, b) {
    let dh = Math.abs(a[0] - b[0]);
    if (dh > 180) dh = 360 - dh;
    return Math.sqrt((dh / 180) ** 2 * 2.4 + ((a[1] - b[1]) * 1.3) ** 2 + ((a[2] - b[2]) * 1.6) ** 2);
  }

  /* ---------- Poetic colour names ---------- */
  function familyName(hue, sat, light) {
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

  function moodName(light) {
    if (light >= 0.6) return ['晴昼', 'Daylight'];
    if (light >= 0.38) return ['午后', 'Afternoon'];
    if (light >= 0.2) return ['暮色', 'Dusk'];
    return ['夜曲', 'Nocturne'];
  }

  function nameForColor(hex) {
    const h = hexToHsl(hex);
    return { family: familyName(h[0], h[1], h[2]), mood: moodName(h[2]), hsl: h };
  }

  /* ---------- Hand-tuned fallback palettes ---------- */
  const FALLBACKS = [
    { name: '海盐午后', nameEn: 'Sea-Salt Afternoon', bg: '#9FC6CB', accent: '#C95B38', alt: '#345F66' },
    { name: '苔绿夜曲', nameEn: 'Moss Nocturne', bg: '#3F4C3B', accent: '#D9A441', alt: '#7C8C6A' },
    { name: '梅子黄昏', nameEn: 'Plum Dusk', bg: '#5A3E52', accent: '#E39B67', alt: '#2E2030' },
    { name: '杏桃晴昼', nameEn: 'Apricot Daylight', bg: '#F1D9C6', accent: '#C75F3F', alt: '#E8B46A' },
    { name: '靛蓝夜曲', nameEn: 'Indigo Nocturne', bg: '#1E2A44', accent: '#E0A458', alt: '#405A82' },
    { name: '橄榄午后', nameEn: 'Olive Afternoon', bg: '#8B8852', accent: '#C75B39', alt: '#3F4128' },
    { name: '樱粉晴昼', nameEn: 'Blossom Daylight', bg: '#F0D3D5', accent: '#A1445A', alt: '#F0A6A0' },
    { name: '墨灰夜曲', nameEn: 'Charcoal Nocturne', bg: '#242220', accent: '#D8A35A', alt: '#5B5348' }
  ].map((p) => ({
    ...p,
    text: pickText(p.bg),
    glow: hexToRgba(p.accent, 0.4),
    swatch: [p.bg, p.accent, p.alt, pickText(p.bg)],
    focal: '50% 50%',
    source: 'fallback'
  }));

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function fallbackForTitle(title) {
    const h = hashString(String(title || 'echos'));
    const base = FALLBACKS[h % FALLBACKS.length];
    return { ...base, swatch: base.swatch.slice(), focal: '50% 50%', source: 'fallback' };
  }

  const DEFAULT_PALETTE = {
    name: '未名色谱', nameEn: 'Untitled Palette',
    bg: '#E7C9C4', text: '#221E1A', accent: '#C95B38', alt: '#E39B67',
    glow: 'rgba(201,91,56,0.32)', swatch: ['#E7C9C4', '#C95B38', '#E39B67', '#221E1A'],
    focal: '50% 50%', source: 'default'
  };

  /* ---------- Palette extraction ---------- */
  function buildPaletteFromClusters(clusters) {
    const withHsl = clusters.map((c) => {
      const hsl = rgbToHsl(c.r, c.g, c.b);
      const hex = rgbToHex(c.r, c.g, c.b);
      return { ...c, hex, h: hsl[0], s: hsl[1], l: hsl[2], lum: relLum(hex) };
    });
    if (!withHsl.length) return null;

    // Dominant sleeve tone (slightly favour colour over mud).
    const bgScore = (c) => c.count * (0.4 + c.s * 0.85) * (1 - Math.abs(c.l - 0.52) * 0.42);
    const bgPick = withHsl.slice().sort((a, b) => bgScore(b) - bgScore(a))[0];
    const bgHsl = [bgPick.h, clamp(bgPick.s * 0.9, 0.06, 0.72), clamp(bgPick.l, 0.14, 0.89)];
    const bg = hslToHex(bgHsl[0], bgHsl[1], bgHsl[2]);

    const bgRgb = hexToRgb(bg);
    const bgH = bgHsl[0], bgS = bgHsl[1];

    // Accent: the most vivid distinct colour in the sleeve.
    const accentCandidates = withHsl
      .filter((c) => rgbDist(c, bgRgb) > 58)
      .map((c) => {
        const vivid = c.s * (1 - Math.abs(c.l - 0.52) * 0.9);
        return { c, score: vivid * Math.log(2 + c.count) };
      })
      .sort((a, b) => b.score - a.score);
    let accent;
    if (accentCandidates.length) {
      const c = accentCandidates[0].c;
      const s = clamp(Math.max(c.s, 0.48), 0.45, 0.88);
      const l = clamp(c.l, 0.36, 0.62);
      accent = hslToHex(c.h, s, l);
    } else {
      accent = hslToHex(bgH + 150, 0.58, clamp(bgHsl[2] > 0.55 ? 0.5 : 0.62, 0.36, 0.64));
    }
    let accentHsl = hexToHsl(accent);
    const accentRgb = hexToRgb(accent);

    // Alt: a third colour with some breathing room from both.
    const altPool = withHsl
      .filter((c) => rgbDist(c, bgRgb) > 45 && rgbDist(c, accentRgb) > 40)
      .sort((a, b) => (b.count * (0.5 + b.s)) - (a.count * (0.5 + a.s)));
    let alt;
    if (altPool.length) {
      const c = altPool[0];
      alt = hslToHex(c.h, clamp(Math.max(c.s, 0.26), 0.22, 0.8), clamp(c.l, 0.28, 0.8));
    } else {
      alt = hslToHex(bgH - 38, clamp(bgS + 0.12, 0.24, 0.66), clamp(bgHsl[2] > 0.5 ? bgHsl[2] - 0.14 : bgHsl[2] + 0.2, 0.26, 0.76));
    }

    const text = pickText(bg);
    const fam = familyName(bgHsl[0], bgHsl[1], bgHsl[2]);
    const mood = moodName(bgHsl[2]);

    return {
      name: fam[0] + mood[0],
      nameEn: fam[1] + ' ' + mood[1],
      bg, text, accent, alt,
      glow: hexToRgba(accent, bgHsl[2] > 0.55 ? 0.3 : 0.42),
      swatch: [bg, accent, alt, text],
      focal: '50% 50%',
      source: 'cover'
    };
  }

  function paletteFromImage(img) {
    try {
      const size = 52;
      const canvas = document.createElement('canvas');
      canvas.width = size; canvas.height = size;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, size, size);
      const { data } = ctx.getImageData(0, 0, size, size);
      const buckets = new Map();
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        if (a < 150) continue;
        let r = data[i], g = data[i + 1], b = data[i + 2];
        if (a < 255) {
          r = Math.round((r * a + 245 * (255 - a)) / 255);
          g = Math.round((g * a + 240 * (255 - a)) / 255);
          b = Math.round((b * a + 230 * (255 - a)) / 255);
        }
        // Soft-quantise into 5 bits/channel.
        const qr = r >> 3, qg = g >> 3, qb = b >> 3;
        const key = (qr << 10) | (qg << 5) | qb;
        let bucket = buckets.get(key);
        if (!bucket) { bucket = { r: 0, g: 0, b: 0, n: 0 }; buckets.set(key, bucket); }
        bucket.r += r; bucket.g += g; bucket.b += b; bucket.n++;
      }
      if (!buckets.size) return null;
      let clusters = Array.from(buckets.values())
        .map((b) => ({ r: b.r / b.n, g: b.g / b.n, b: b.b / b.n, count: b.n }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 18);

      // Merge clusters that are too close to each other, keeping weights.
      const merged = [];
      for (const c of clusters) {
        const near = merged.find((m) => rgbDist(m, c) < 34);
        if (near) {
          const total = near.count + c.count;
          near.r = (near.r * near.count + c.r * c.count) / total;
          near.g = (near.g * near.count + c.g * c.count) / total;
          near.b = (near.b * near.count + c.b * c.count) / total;
          near.count = total;
        } else {
          merged.push({ ...c });
        }
      }
      clusters = merged.slice(0, 12);
      return buildPaletteFromClusters(clusters);
    } catch (err) {
      return null;
    }
  }

  function extractFromUrl(url, timeoutMs = 6000) {
    return new Promise((resolve) => {
      if (!url) { resolve(null); return; }
      let settled = false;
      const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      const timer = setTimeout(() => finish(null), timeoutMs);
      img.onload = () => {
        clearTimeout(timer);
        try { finish(paletteFromImage(img)); } catch (err) { finish(null); }
      };
      img.onerror = () => { clearTimeout(timer); finish(null); };
      img.src = url;
    });
  }

  function normalizePalette(p, fallbackName) {
    if (!p || typeof p !== 'object') return fallbackForTitle(fallbackName || 'echos');
    const bg = typeof p.bg === 'string' && hexToRgb(p.bg) ? p.bg : '#221E1A';
    const text = typeof p.text === 'string' && hexToRgb(p.text) ? p.text : pickText(bg);
    const accent = typeof p.accent === 'string' && hexToRgb(p.accent) ? p.accent : '#E39B67';
    const alt = typeof p.alt === 'string' && hexToRgb(p.alt) ? p.alt : '#6F5E47';
    const swatch = Array.isArray(p.swatch) && p.swatch.length >= 2 ? p.swatch.filter((c) => hexToRgb(c)) : [bg, accent, alt, text];
    return {
      name: p.name || p.nameZh || '未名色谱',
      nameEn: p.nameEn || p.name_en || 'Untitled Palette',
      bg, text, accent, alt,
      glow: typeof p.glow === 'string' && p.glow ? p.glow : hexToRgba(accent, 0.36),
      swatch: swatch.length ? swatch : [bg, accent, alt, text],
      focal: p.focal || '50% 50%',
      source: p.source || 'given'
    };
  }

  global.EchosPalette = {
    extractFromUrl, paletteFromImage, buildPaletteFromClusters, paletteFromClusters: buildPaletteFromClusters,
    fallbackForTitle, defaultPalette: DEFAULT_PALETTE, normalizePalette, nameForColor,
    hexToRgb, rgbToHex, rgbToHsl, hslToRgb, hslToHex, hexToHsl, relLum, contrast, pickText, hexToRgba, hashString
  };
})(window);
