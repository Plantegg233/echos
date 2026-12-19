/* ==========================================================================
   ECHOS — CD inner-page artwork (discart.js)
   window.EchosDiscArt.pageArt(album, discNumber) -> HTML string.
   window.EchosDiscArt.backInsideMarkup(album, opts) -> HTML string.

   Pure, deterministic, dependency-free. One 340 x 300 "page": a frame, arc
   lettering (brand line on top, a short motif motto below), a compact
   DISC/SIDE/year/catalogue stamp in the top-right corner, and a seeded
   illustration — one of six palette-driven motifs (flora / celestial /
   geometric / tide / confetti / sound) — that hugs the rim of the 232px
   tray well (centre 170,150), leaving the disc, the hub and the right notch
   untouched. The album title, artist and palette are not printed here (they
   repeat the cover/booklet); the lower corners belong to the decoration.
   album.artSeed (optional) re-rolls the seeded art without touching the
   palette-driven motif ranking. All styling is in discart.css; every class
   is prefixed "cda-".

   backInsideMarkup is the quiet endpaper printed on the multi-disc base's
   inside back cover (.inspect-case.is-multi .ib-front): a palette-paper
   colophon (brand, record emblem, catalogue · year, format, "Fin."), with
   no album title / artist / palette name. Its classes are prefixed "ibin-".
   ========================================================================== */
(function (global) {
  'use strict';

  var PAGE_W = 340;
  var PAGE_H = 300;
  var CX = 170;
  var CY = 150;
  var WELL_R = 116;

  /* ------------------------------------------------------------------------
     Deterministic helpers
     ------------------------------------------------------------------------ */
  function hashString(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function n2(v) { return Math.round(v * 100) / 100; }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  /* ------------------------------------------------------------------------
     Typography estimates (Instrument Serif + Noto Serif SC / DM Mono)
     ------------------------------------------------------------------------ */
  function isCJK(ch) {
    var c = ch.charCodeAt(0);
    return (c >= 0x2e80 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xff00 && c <= 0xffef) || (c >= 0xac00 && c <= 0xd7af);
  }

  /* (The former album-title / artist block was removed from the slot page:
     it repeated the cover and booklet. Only the mono label helper remains.) */

  /* Single-line mono label: width = per-char (0.6 + tracking) em; CJK 1em. */
  function clipMono(value, maxEm, size, track) {
    var text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    var chars = Array.from(text);
    function w(ch) { return ((isCJK(ch) ? 1 : 0.6) + track) * size; }
    var total = 0, i;
    for (i = 0; i < chars.length; i++) total += w(chars[i]);
    if (total <= maxEm || !chars.length) return text;
    var limit = maxEm - w('\u2026');
    var out = '', acc = 0;
    for (i = 0; i < chars.length; i++) {
      if (acc + w(chars[i]) > limit) break;
      out += chars[i];
      acc += w(chars[i]);
    }
    return out.replace(/\s+$/, '') + '\u2026';
  }

  /* ------------------------------------------------------------------------
     Small SVG primitives (viewBox 0 0 340 300, 1 unit = 1px)
     ------------------------------------------------------------------------ */
  function polar(r, deg) {
    var a = deg * Math.PI / 180;
    return [CX + r * Math.cos(a), CY + r * Math.sin(a)];
  }

  function arcPath(r, a0, a1) {
    var p0 = polar(r, a0), p1 = polar(r, a1);
    var span = ((a1 - a0) % 360 + 360) % 360;
    return 'M' + n2(p0[0]) + ' ' + n2(p0[1]) + ' A' + r + ' ' + r + ' 0 ' + (span > 180 ? 1 : 0) + ' 1 ' + n2(p1[0]) + ' ' + n2(p1[1]);
  }

  function tick(r0, r1, deg) {
    var a = polar(r0, deg), b = polar(r1, deg);
    return '<path class="cda-tick" d="M' + n2(a[0]) + ' ' + n2(a[1]) + ' L' + n2(b[0]) + ' ' + n2(b[1]) + '"/>';
  }

  /* One character per <text>, placed and rotated on a circle. dir +1 = text
     along the top (clockwise); dir -1 = text along the bottom (reads upright,
     left to right). */
  function arcText(text, size, track, r, centerDeg, dir, maxDeg) {
    var chars = Array.from(text);
    var limit = maxDeg * Math.PI / 180;
    var total = 0, i;
    for (;;) {
      total = 0;
      for (i = 0; i < chars.length; i++) total += (isCJK(chars[i]) ? 1 : 0.6) * size + track;
      if (total / r <= limit || chars.length <= 3) break;
      chars.pop();
      while (chars.length && chars[chars.length - 1] === ' ') chars.pop();
    }
    var cursor = -total / 2;
    var out = '';
    for (i = 0; i < chars.length; i++) {
      var ch = chars[i];
      var cw = (isCJK(ch) ? 1 : 0.6) * size + track;
      var mid = cursor + cw / 2;
      cursor += cw;
      if (ch === ' ') continue;
      var delta = (mid / r) * 180 / Math.PI;
      var theta = (centerDeg + dir * delta) * Math.PI / 180;
      var x = CX + r * Math.cos(theta);
      var y = CY + r * Math.sin(theta);
      var rot = centerDeg + dir * delta + (dir > 0 ? 90 : -90);
      out += '<text class="cda-arc" x="' + n2(x) + '" y="' + n2(y) + '" transform="rotate(' + n2(rot) + ' ' + n2(x) + ' ' + n2(y) + ')" text-anchor="middle">' + esc(ch) + '</text>';
    }
    return out;
  }

  function petalPath(R, halfW) {
    var w = R * halfW;
    return 'M0 0 C' + n2(-w) + ' ' + n2(-R * 0.3) + ' ' + n2(-w * 0.92) + ' ' + n2(-R * 0.78) + ' 0 ' + n2(-R) +
      ' C' + n2(w * 0.92) + ' ' + n2(-R * 0.78) + ' ' + n2(w) + ' ' + n2(-R * 0.3) + ' 0 0Z';
  }

  function flower(cx, cy, R, petals, rot) {
    var out = '<g class="cda-flower" transform="translate(' + n2(cx) + ' ' + n2(cy) + ')">';
    var step = 360 / petals;
    var i, a;
    var outer = '';
    for (i = 0; i < petals; i++) {
      a = n2(i * step + rot);
      outer += '<path class="cda-petal" transform="rotate(' + a + ')" d="' + petalPath(R, 0.36) + '"/>';
    }
    out += '<g class="cda-petals">' + outer + '</g>';
    var innerR = R * 0.52;
    var inner = '';
    for (i = 0; i < petals; i++) {
      a = n2(i * step + rot + step / 2);
      inner += '<path class="cda-petal cda-petal--in" transform="rotate(' + a + ')" d="' + petalPath(innerR, 0.42) + '"/>';
    }
    out += '<g class="cda-petals cda-petals--in">' + inner + '</g>';
    out += '<circle class="cda-core" r="' + n2(R * 0.19) + '"/>';
    out += '</g>';
    return out;
  }

  function leaf(x, y, angle, len, halfW) {
    var w = len * halfW;
    return '<g class="cda-leaf" transform="translate(' + n2(x) + ' ' + n2(y) + ') rotate(' + n2(angle) + ')">' +
      '<path class="cda-leaf-shape" d="M0 0 C' + n2(len * 0.3) + ' ' + n2(-w) + ' ' + n2(len * 0.72) + ' ' + n2(-w * 0.82) + ' ' + n2(len) + ' 0 C' + n2(len * 0.72) + ' ' + n2(w * 0.82) + ' ' + n2(len * 0.3) + ' ' + n2(w) + ' 0 0Z"/>' +
      '<path class="cda-leaf-vein" d="M1 0 L' + n2(len * 0.86) + ' 0"/>' +
      '</g>';
  }

  function bezPoint(p0, p1, p2, t) {
    var u = 1 - t;
    return [u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]];
  }

  function bezTangent(p0, p1, p2, t) {
    return [2 * (1 - t) * (p1[0] - p0[0]) + 2 * t * (p2[0] - p1[0]), 2 * (1 - t) * (p1[1] - p0[1]) + 2 * t * (p2[1] - p1[1])];
  }

  /* A curved stem with alternating leaves, an optional side bloom and a main
     bloom at the tip. All randomness comes from the seeded rnd() passed in. */
  function sprig(o, rnd) {
    var a = o.anchor, c = o.ctrl, t = o.tip;
    var out = '<g class="cda-sprig">';
    out += '<path class="cda-stem" d="M' + n2(a[0]) + ' ' + n2(a[1]) + ' Q' + n2(c[0]) + ' ' + n2(c[1]) + ' ' + n2(t[0]) + ' ' + n2(t[1]) + '"/>';

    var leaves = o.leaves || 4;
    for (var i = 0; i < leaves; i++) {
      var f = 0.26 + 0.6 * (leaves === 1 ? 0.5 : i / (leaves - 1));
      var pos = bezPoint(a, c, t, f);
      var d = bezTangent(a, c, t, f);
      var base = Math.atan2(d[1], d[0]) * 180 / Math.PI;
      var side = (i % 2 === 0) ? 1 : -1;
      if (o.leafSide) side = o.leafSide;
      var ang = base + side * (50 + rnd() * 16);
      var len = o.leafLen * (0.82 + rnd() * 0.32);
      out += leaf(pos[0], pos[1], ang, len, o.leafW || 0.33);
    }

    if (o.sideBloom) {
      var tf = o.sideBloom.t;
      var p = bezPoint(a, c, t, tf);
      var dt = bezTangent(a, c, t, tf);
      var dl = Math.sqrt(dt[0] * dt[0] + dt[1] * dt[1]) || 1;
      var nx = -dt[1] / dl, ny = dt[0] / dl;
      var s2 = o.sideBloom.side;
      var pbx = p[0] + nx * o.sideBloom.off * s2 + (dt[0] / dl) * 3;
      var pby = p[1] + ny * o.sideBloom.off * s2 + (dt[1] / dl) * 3;
      var mx = (p[0] + pbx) / 2 + nx * s2 * 2, my = (p[1] + pby) / 2 + ny * s2 * 2;
      out += '<path class="cda-stem cda-stem--thin" d="M' + n2(p[0]) + ' ' + n2(p[1]) + ' Q' + n2(mx) + ' ' + n2(my) + ' ' + n2(pbx) + ' ' + n2(pby) + '"/>';
      out += flower(pbx, pby, o.sideBloom.R, o.sideBloom.petals, rnd() * 360);
    }

    if (o.bloom) {
      var tipD = bezTangent(a, c, t, 1);
      var tipL = Math.sqrt(tipD[0] * tipD[0] + tipD[1] * tipD[1]) || 1;
      var off = o.bloom.offset || 0;
      var bx = t[0] + (tipD[0] / tipL) * off, by = t[1] + (tipD[1] / tipL) * off;
      out += flower(bx, by, o.bloom.R, o.bloom.petals, o.bloom.rot);
    }

    if (o.buds) {
      var bd = bezTangent(a, c, t, 1);
      var bl = Math.sqrt(bd[0] * bd[0] + bd[1] * bd[1]) || 1;
      var tx = bd[0] / bl, ty = bd[1] / bl;
      for (var b = 0; b < o.buds; b++) {
        var s = b === 0 ? 1 : -1;
        var bx2 = t[0] - ty * 4.4 * s - tx * 2.2;
        var by2 = t[1] + tx * 4.4 * s - ty * 2.2;
        out += '<circle class="cda-bud" cx="' + n2(bx2) + '" cy="' + n2(by2) + '" r="' + n2(1.5 + rnd() * 0.7) + '"/>';
      }
    }
    out += '</g>';
    return out;
  }

  function sparkle(x, y, r) {
    return '<path class="cda-star" d="M' + n2(x) + ' ' + n2(y - r) + ' Q' + n2(x) + ' ' + n2(y) + ' ' + n2(x + r) + ' ' + n2(y) +
      ' Q' + n2(x) + ' ' + n2(y) + ' ' + n2(x) + ' ' + n2(y + r) +
      ' Q' + n2(x) + ' ' + n2(y) + ' ' + n2(x - r) + ' ' + n2(y) +
      ' Q' + n2(x) + ' ' + n2(y) + ' ' + n2(x) + ' ' + n2(y - r) + 'Z"/>';
  }

  /* ------------------------------------------------------------------------
     Album content helpers
     ------------------------------------------------------------------------ */
  function toDisc(value) {
    var n = Number(value);
    if (!isFinite(n) || n < 1) return 1;
    return Math.floor(n);
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function sideLetter(disc) {
    /* SIDE A, B ... after 26 discs wraps with AA, AB (theoretically). */
    var index = (disc - 1) % 26;
    var lap = Math.floor((disc - 1) / 26);
    return String.fromCharCode(65 + index) + (lap > 0 ? String.fromCharCode(65 + (lap - 1) % 26) : '');
  }

  function paletteOf(album) {
    var p = album && album.palette && typeof album.palette === 'object' ? album.palette : {};
    var sw = Array.isArray(p.swatch) ? p.swatch.filter(function (c) { return typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c); }) : [];
    function pick(v, fallback) { return typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v) ? v : (fallback || ''); }
    return {
      nameEn: String(p.nameEn || p.name_en || p.name || p.nameZh || '').trim(),
      swatch: sw.slice(0, 4),
      bg: pick(p.bg, sw[0]),
      text: pick(p.text, sw[3]),
      accent: pick(p.accent, sw[1]),
      alt: pick(p.alt, sw[2])
    };
  }

  /* ------------------------------------------------------------------------
     Palette-driven motifs.  The palette (name + hue/saturation/lightness of
     its colours) and the album's own name decide which decoration family the
     page gets; the seeded PRNG then picks one of the strong candidates and
     draws its variation.  discNumber rotates through the resulting order so
     disc 1 / disc 2 of one album rarely look alike, without ever depending on
     anything outside (album, discNumber).
     ------------------------------------------------------------------------ */
  var MOTIFS = ['flora', 'celestial', 'geometric', 'tide', 'confetti', 'sound'];
  var STAR_SPOTS = [[88, 18], [26, 86], [128, 281], [252, 281], [316, 74]];
  /* Deliberately keyword based: "Coral Daylight" -> flora, "Mist Teal" -> tide,
     "Snow Sky" -> celestial, "Plaster" -> geometric, "Neon Candy" -> confetti,
     "Vinyl Groove" / "Sessions" -> sound. */
  var MOTIF_CUES = {
    flora: /(coral|rose|blossom|flower|garden|meadow|forest|moss|leaf|amber|afternoon|vintage|retro|peach|apricot|autumn|sunset|briar|petal|warm|spring|sage|olive|herb|tea)/,
    celestial: /(night|moon|star|dusk|midnight|constellation|nebula|cosmic|galaxy|indigo|evening|starlit|snow|sky|twilight|aurora|frost|clear|ice|glacier|winter|polar)/,
    geometric: /(plaster|mono|modern|minimal|steel|concrete|graphite|ink|slate|silver|urban|tech|grid|prism|white|paper|studio|noir|charcoal|metal|chrome)/,
    tide: /(sea|ocean|tide|wave|aqua|lagoon|harbor|river|water|mist|breeze|shore|pearl|teal|reef|marine|drift|dew|rain|salt)/,
    confetti: /(pop|neon|candy|confetti|party|festival|carnival|bubblegum|berry|punch|fizz|soda|disco|sunny|tropic|playful|sugar|jelly|lemon|mango|melon)/,
    sound: /(sound|song|vinyl|record|groove|echo|beat|tune|melody|music|rhythm|jazz|rock|blues|soul|folk|classic|broadcast|live|session|bbc|concert|radio|symphony|orchestra)/
  };

  /* The lower arc carries a short mood line instead of the old disc / side /
     year stamp (that lives in the top-right block and must not be repeated
     around the tray). Picked per motif from the page seed. */
  var MOTTOS = {
    flora: ['IN FULL BLOOM \u00b7 PLAY IT SLOW', 'SOFT LIGHT \u00b7 LONG AFTERNOON', 'A GARDEN IN EVERY NOTE', 'PRESSED LIKE A PETAL'],
    celestial: ['UNDER THE STARS \u00b7 ALL NIGHT', 'A SKY OF QUIET SIGNALS', 'NIGHT BLOOMS \u00b7 TURN IT UP', 'CHARTED BY HEART'],
    geometric: ['FORM FOLLOWS FEELING', 'LINES IN PERFECT ORDER', 'LESS, BUT BETTER', 'MEASURE TWICE \u00b7 PLAY ONCE'],
    tide: ['LIKE WATER \u00b7 LIKE SOUND', 'DRIFTING ON A SLOW WAVE', 'SALT AIR \u00b7 SOFT STATIC', 'TIDES KEEP TIME'],
    confetti: ['CONFETTI IN THE SPEAKERS', 'SUGAR \u00b7 STATIC \u00b7 SUNSHINE', 'LET IT SPILL \u00b7 LET IT SPIN', 'COLOR ON FULL BLAST'],
    sound: ['TURN IT UP \u00b7 LET IT STAY', 'THE RECORD REMEMBERS', 'ONE MORE SONG, PLEASE', 'PRESS PLAY \u00b7 CLOSE YOUR EYES'],
    other: ['KEEP THE MUSIC CLOSE', 'A QUIET MOMENT \u00b7 A LASTING SOUND', 'PLAY IT AGAIN \u00b7 KEEP IT NEAR']
  };

  function mottoFor(motif, rnd) {
    var pool = MOTTOS[motif] || MOTTOS.other;
    return pool[Math.floor(rnd() * pool.length)];
  }

  function hexRgb(hex) {
    var h = String(hex == null ? '' : hex).trim().replace(/^#/, '');
    if (h.length === 3) h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2);
    if (h.length < 6 || !/^[0-9a-f]{6}/i.test(h)) return null;
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
  }

  function rgbHsl(rgb) {
    if (!rgb) return null;
    var r = rgb[0], g = rgb[1], b = rgb[2];
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var l = (max + min) / 2, h = 0, s = 0, d = max - min;
    if (d > 0.0001) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    return { h: h, s: s, l: l };
  }

  /* Score every motif against the album.  Keywords are the strongest signal
     (they are how palette names are authored), colour statistics refine it. */
  function motifScores(album, pal) {
    var s = { flora: 0.55, celestial: 0.55, geometric: 0.55, tide: 0.55, confetti: 0.55, sound: 0.55 };
    var bg = rgbHsl(hexRgb(pal.bg));
    var ac = rgbHsl(hexRgb(pal.accent));
    var hue = bg ? bg.h : (ac ? ac.h : 30);
    var sat = Math.max(ac ? ac.s : 0, bg ? bg.s * 0.8 : 0);
    var light = bg ? bg.l : 0.5;
    var cues = (pal.nameEn + ' ' + String(album && album.name != null ? album.name : '')).toLowerCase();
    var k;
    for (k in MOTIF_CUES) {
      if (Object.prototype.hasOwnProperty.call(MOTIF_CUES, k) && MOTIF_CUES[k].test(cues)) s[k] += 1.8;
    }
    var warm = hue < 78 || hue > 332;
    var cool = hue >= 145 && hue <= 285;
    if (hue >= 160 && hue <= 205) s.tide += 0.9;
    if (cool) { s.tide += 0.35; s.celestial += 0.35; }
    if (light < 0.34) s.celestial += 1.0;
    if (light > 0.82) s.tide += 0.3;
    if (warm) {
      if (sat >= 0.14) s.flora += sat < 0.55 ? 0.9 : 0.35; /* soft warm pages suit flora; neutral plaster does not */
      s.confetti += 0.3;
    }
    if (sat > 0.62) { s.confetti += 1.0; s.geometric += 0.35; }
    if (sat < 0.13) { s.geometric += 1.3; s.celestial += 0.25; }
    return s;
  }

  /* Weighted ordering: each step picks among the candidates close to the top
     score (>= 70% of it), so near-ties are settled by the seed and the
     palette still decides the family. */
  function motifOrder(album, pal) {
    var scores = motifScores(album, pal);
    var keyParts = [(album && album.id != null ? album.id : ''), (album && album.neteaseId != null ? album.neteaseId : ''),
      (album && album.name != null ? album.name : ''), (album && album.artist != null ? album.artist : ''),
      pal.nameEn, pal.bg || '', pal.accent || '', pal.alt || ''];
    /* artSeed is appended only when present, so callers without it keep the
       exact pre-artSeed key (and therefore the same motif order). */
    if (album && album.artSeed != null) keyParts.push(String(album.artSeed));
    var key = keyParts.join('|');
    var rnd = mulberry32(hashString('motif|' + key));
    var left = MOTIFS.slice(), order = [];
    while (left.length) {
      var top = 0, i;
      for (i = 0; i < left.length; i++) top = Math.max(top, scores[left[i]]);
      var pool = [];
      for (i = 0; i < left.length; i++) if (scores[left[i]] >= top * 0.7 - 0.0001) pool.push(left[i]);
      var total = 0;
      for (i = 0; i < pool.length; i++) total += scores[pool[i]];
      var r = rnd() * total, acc = 0, pick = pool[pool.length - 1];
      for (i = 0; i < pool.length; i++) { acc += scores[pool[i]]; if (r <= acc) { pick = pool[i]; break; } }
      order.push(pick);
      left.splice(left.indexOf(pick), 1);
    }
    return order;
  }

  function motifFor(album, pal, disc) {
    var order = motifOrder(album, pal);
    return order[(toDisc(disc) - 1) % order.length];
  }

  function motifOf(album, discNumber) {
    var a = album && typeof album === 'object' ? album : {};
    return motifFor(a, paletteOf(a), discNumber);
  }

  /* ---- small drawing primitives shared by the motifs --------------------- */
  function arcAt(cx, cy, r, a0, a1) {
    var a = a0 * Math.PI / 180, b = a1 * Math.PI / 180;
    var x0 = cx + r * Math.cos(a), y0 = cy + r * Math.sin(a);
    var x1 = cx + r * Math.cos(b), y1 = cy + r * Math.sin(b);
    var span = ((a1 - a0) % 360 + 360) % 360;
    return 'M' + n2(x0) + ' ' + n2(y0) + ' A' + n2(r) + ' ' + n2(r) + ' 0 ' + (span > 180 ? 1 : 0) + ' 1 ' + n2(x1) + ' ' + n2(y1);
  }

  function orb(x, y, r, tone) {
    return '<circle class="cda-orb cda-orb--' + (tone || 'accent') + '" cx="' + n2(x) + '" cy="' + n2(y) + '" r="' + n2(r) + '"/>';
  }

  function ringlet(x, y, r, tone) {
    return '<circle class="cda-ringlet' + (tone ? ' cda-ringlet--' + tone : '') + '" cx="' + n2(x) + '" cy="' + n2(y) + '" r="' + n2(r) + '"/>';
  }

  function wavePath(x0, y0, len, amp, humps) {
    var seg = len / (humps * 2), d = 'M' + n2(x0) + ' ' + n2(y0), i;
    for (i = 0; i < humps * 2; i++) {
      var cx = x0 + seg * (i + 0.5), ex = x0 + seg * (i + 1);
      var cy = y0 + (i % 2 === 0 ? -amp * 2 : amp * 2);
      d += ' Q' + n2(cx) + ' ' + n2(cy) + ' ' + n2(ex) + ' ' + n2(y0);
    }
    return d;
  }

  function wavePathV(x0, y0, len, amp, humps) {
    var seg = len / (humps * 2), d = 'M' + n2(x0) + ' ' + n2(y0), i;
    for (i = 0; i < humps * 2; i++) {
      var cy = y0 + seg * (i + 0.5), ey = y0 + seg * (i + 1);
      var cx = x0 + (i % 2 === 0 ? amp * 2 : -amp * 2);
      d += ' Q' + n2(cx) + ' ' + n2(cy) + ' ' + n2(x0) + ' ' + n2(ey);
    }
    return d;
  }

  /* crescent / half / full / ring moon; rot is around (x, y) */
  function moon(x, y, r, kind, rot) {
    var tr = ' transform="rotate(' + n2(rot || 0) + ' ' + n2(x) + ' ' + n2(y) + ')"';
    if (kind === 'ring') return '<circle class="cda-moon cda-moon--ring" cx="' + n2(x) + '" cy="' + n2(y) + '" r="' + n2(r) + '"/>';
    if (kind === 'full') return '<circle class="cda-moon" cx="' + n2(x) + '" cy="' + n2(y) + '" r="' + n2(r) + '"/>';
    if (kind === 'accent') return '<circle class="cda-moon cda-moon--accent" cx="' + n2(x) + '" cy="' + n2(y) + '" r="' + n2(r) + '"/>';
    if (kind === 'half') {
      return '<path class="cda-moon"' + tr + ' d="M' + n2(x) + ' ' + n2(y - r) + ' A' + n2(r) + ' ' + n2(r) + ' 0 0 1 ' + n2(x) + ' ' + n2(y + r) + ' Z"/>';
    }
    /* crescent opening to the right: outer arc via the left, inner arc back */
    return '<path class="cda-moon"' + tr + ' d="M' + n2(x) + ' ' + n2(y - r) +
      ' A' + n2(r) + ' ' + n2(r) + ' 0 0 0 ' + n2(x) + ' ' + n2(y + r) +
      ' A' + n2(r * 0.74) + ' ' + n2(r * 0.74) + ' 0 0 1 ' + n2(x) + ' ' + n2(y - r) + ' Z"/>';
  }

  /* one note (anchor at the note head centre), local glyph ~ 3u left, 12u up */
  function note(x, y, s, rot, tone) {
    var cls = 'cda-note' + (tone ? ' cda-note--' + tone : '');
    return '<g class="' + cls + '" transform="translate(' + n2(x) + ' ' + n2(y) + ') rotate(' + n2(rot || 0) + ') scale(' + n2(s || 1) + ')">' +
      '<ellipse cx="0" cy="0" rx="3.1" ry="2.15" transform="rotate(-22)"/>' +
      '<path class="cda-note-stem" d="M2.8 -.9 L2.8 -10.4"/>' +
      '<path d="M2.8 -10.4 C5.5 -8.9 7 -6.7 6.4 -3.6 C6.4 -6.2 5 -7.7 2.8 -8.4Z"/>' +
      '</g>';
  }

  /* two beamed notes: heads at (0, 0) and (8.4, -1.6) in local space */
  function notePair(x, y, s, rot, tone) {
    var cls = 'cda-note' + (tone ? ' cda-note--' + tone : '');
    return '<g class="' + cls + '" transform="translate(' + n2(x) + ' ' + n2(y) + ') rotate(' + n2(rot || 0) + ') scale(' + n2(s || 1) + ')">' +
      '<ellipse cx="0" cy="0" rx="3.1" ry="2.15" transform="rotate(-22)"/>' +
      '<ellipse cx="8.4" cy="-1.6" rx="3.1" ry="2.15" transform="rotate(-22 8.4 -1.6)"/>' +
      '<path class="cda-note-stem" d="M2.8 -.9 L2.8 -10.4 M11.2 -2.5 L11.2 -12"/>' +
      '<path class="cda-note-beam" d="M2.8 -10.4 L11.2 -12 L11.2 -9.3 L2.8 -7.7Z"/>' +
      '</g>';
  }

  /* confetti piece: kind 0 dot / 1 ring / 2 chip / 3 triangle / 4 plus / 5 dash */
  function confettiPiece(x, y, rnd, kind, tone) {
    var rot = Math.floor(rnd() * 360);
    var t = 'translate(' + n2(x) + ' ' + n2(y) + ') rotate(' + rot + ')';
    if (kind === 0) return orb(x, y, 1.0 + rnd() * 1.0, tone);
    if (kind === 1) return ringlet(x, y, 1.7 + rnd() * 0.9, tone === 'ink' ? 'ink' : (tone === 'alt' ? 'alt' : ''));
    if (kind === 2) return '<rect class="cda-chip cda-chip--' + tone + '" x="' + n2(-2.2) + '" y="' + n2(-1.2) + '" width="' + n2(4.4 + rnd() * 1.6) + '" height="' + n2(2.4 + rnd() * 0.7) + '" rx=".5" transform="' + t + '"/>';
    if (kind === 3) return '<path class="cda-chip cda-chip--' + tone + '" transform="' + t + '" d="M0 -2.4 L2.4 2 L-2.4 2 Z"/>';
    if (kind === 4) return '<path class="cda-plus" transform="' + t + '" d="M-2.2 0 L2.2 0 M0 -2.2 L0 2.2"/>';
    return '<path class="cda-dash" transform="' + t + '" d="M-2.6 0 L2.6 0"/>';
  }

  function starField(rnd, count, spots) {
    var list = (spots || STAR_SPOTS).slice();
    for (var i = list.length - 1; i > 0; i--) {
      var j = Math.floor(rnd() * (i + 1)), t = list[i];
      list[i] = list[j];
      list[j] = t;
    }
    var out = '';
    var n = Math.min(count, list.length);
    for (var k = 0; k < n; k++) {
      var s = list[k];
      var jx = (rnd() - 0.5) * 6, jy = (rnd() - 0.5) * 6;
      var sr = k === 0 ? 2.3 + rnd() * 0.7 : 1.3 + rnd() * 1.0;
      out += sparkle(clamp(s[0] + jx, 16, PAGE_W - 16), clamp(s[1] + jy, 16, PAGE_H - 16), sr);
    }
    return out;
  }

  /* ---- motif: flora (the original botanicals: soft / warm / retro) -------- */
  function motifFlora(rnd) {
    var out = [];
    out.push(sprig({
      anchor: [13 + rnd() * 2, 13 + rnd() * 2],
      ctrl: [38 + rnd() * 5, 9 + rnd() * 3],
      tip: [63 + rnd() * 4, 48 + rnd() * 4],
      leaves: 4,
      leafLen: 10.5 + rnd() * 2,
      leafW: 0.33,
      sideBloom: { t: 0.44 + rnd() * 0.1, side: 1, off: 10 + rnd() * 2.5, R: 4.4 + rnd() * 0.9, petals: 5 },
      bloom: { R: 8.8 + rnd() * 1.8, petals: 6 + (rnd() < 0.45 ? 1 : 0), rot: rnd() * 360 },
      buds: 2
    }, rnd));
    out.push(sprig({
      anchor: [326 + rnd() * 2, 287 - rnd() * 2],
      ctrl: [300 + rnd() * 4, 290 - rnd() * 3],
      tip: [283 + rnd() * 3, 258 + rnd() * 3],
      leaves: 3,
      leafLen: 9 + rnd() * 2,
      leafW: 0.34,
      sideBloom: { t: 0.52 + rnd() * 0.1, side: -1, off: 8 + rnd() * 2, R: 3.6 + rnd() * 0.8, petals: 5 },
      bloom: { R: 7.4 + rnd() * 1.7, petals: 6 + (rnd() < 0.5 ? 1 : 0), rot: rnd() * 360 },
      buds: 1
    }, rnd));
    /* a smaller third sprig fills the lower-left corner (the old title block),
       leaves forced to the upper side so nothing dips under the frame */
    out.push(sprig({
      anchor: [13.5, 283.5],
      ctrl: [33 + rnd() * 3, 291],
      tip: [55 + rnd() * 4, 266 + rnd() * 3],
      leaves: 2,
      leafSide: -1,
      leafLen: 8.2 + rnd() * 1.6,
      leafW: 0.3,
      sideBloom: { t: 0.5, side: -1, off: 7.4 + rnd() * 2, R: 3.4 + rnd() * 0.7, petals: 5 },
      bloom: { R: 6.2 + rnd() * 1.3, petals: 6 + (rnd() < 0.5 ? 1 : 0), rot: rnd() * 360 },
      buds: 1
    }, rnd));
    out.push('<g class="cda-stars">' + starField(rnd, 2 + Math.floor(rnd() * 2)) + '</g>');
    return out.join('');
  }

  /* ---- motif: celestial (night / cool / snowy: moon, stars, constellations) */
  function motifCelestial(rnd) {
    var out = [];
    /* crescent moon top-left, opening toward the disc */
    var mx = 46 + rnd() * 6, my = 40 + rnd() * 6, mr = 11 + rnd() * 2.2;
    out.push(moon(mx, my, mr, 'accent', 115 + rnd() * 130));
    out.push(sparkle(mx + mr * 0.92, my - mr * 0.68, 2.1 + rnd() * 0.7));
    /* moon phases down the right band (between id block and notch) */
    var px = 322;
    out.push(moon(px, 82, 4.0, 'full'));
    out.push(moon(px, 94.5, 4.3, 'crescent', 150 + Math.floor(rnd() * 2) * 180));
    out.push(moon(px, 107, 3.8, 'ring'));
    /* long constellation down the left band */
    var ln = [[21, 102], [26 + rnd() * 2, 121 + rnd() * 3], [19 + rnd() * 2, 140 + rnd() * 3], [25 + rnd() * 2, 159 + rnd() * 3], [20 + rnd() * 2, 180 + rnd() * 3]];
    var d1 = '', i;
    for (i = 0; i < ln.length; i++) {
      d1 += (i ? ' L' : 'M') + n2(ln[i][0]) + ' ' + n2(ln[i][1]);
      out.push(orb(ln[i][0], ln[i][1], i === 0 || i === 3 ? 1.8 : 1.25, i === 1 || i === 4 ? 'accent' : 'ink'));
    }
    out.push('<path class="cda-const-line" d="' + d1 + '"/>');
    /* small constellation bottom-right */
    var br = [[279 + rnd() * 3, 269 + rnd() * 2], [290 + rnd() * 2, 260 + rnd() * 2], [301 + rnd() * 3, 267 + rnd() * 2], [312 + rnd() * 3, 280 + rnd() * 2], [297 + rnd() * 3, 284 + rnd() * 2]];
    var d2 = '';
    for (i = 0; i < br.length; i++) {
      d2 += (i ? ' L' : 'M') + n2(br[i][0]) + ' ' + n2(br[i][1]);
      out.push(orb(br[i][0], br[i][1], i === 2 ? 1.85 : 1.3, i === 1 ? 'accent' : 'ink'));
    }
    out.push('<path class="cda-const-line" d="' + d2 + '"/>');
    /* short constellation tucked into the lower-left corner */
    var bl = [[22, 256], [30 + rnd() * 2, 268 + rnd() * 2], [40 + rnd() * 2, 262 + rnd() * 2], [49 + rnd() * 2, 276 + rnd() * 2], [34 + rnd() * 2, 282 + rnd() * 2]];
    var d3 = '';
    for (i = 0; i < bl.length; i++) {
      d3 += (i ? ' L' : 'M') + n2(bl[i][0]) + ' ' + n2(bl[i][1]);
      out.push(orb(bl[i][0], bl[i][1], i === 0 || i === 3 ? 1.75 : 1.22, i === 2 || i === 4 ? 'accent' : 'ink'));
    }
    out.push('<path class="cda-const-line" d="' + d3 + '"/>');
    /* stardust in the corners (kept >= 3px inside the frame so the jitter
       and orb radius can never push a bead over the border) */
    var dust = [[16, 60], [66, 20], [80, 36], [34, 74], [30, 250], [56, 280], [16, 284], [64, 252], [274, 282], [322, 262], [262, 262], [320, 66], [48, 24], [300, 284]];
    for (i = 0; i < 6; i++) {
      var sp = dust[(i * 3 + Math.floor(rnd() * 2)) % dust.length];
      out.push(orb(sp[0] + (rnd() - 0.5) * 4, sp[1] + (rnd() - 0.5) * 4, 0.7 + rnd() * 0.5, i % 2 ? 'ink' : 'accent'));
    }
    /* the brightest twinkles sit in the top-left / bottom corners */
    out.push('<g class="cda-stars">' + starField(rnd, 3 + Math.floor(rnd() * 2)) + '</g>');
    return out.join('');
  }

  /* ---- motif: geometric (modern / minimal / high contrast: fans, rays, grids) */
  function motifGeometric(rnd) {
    var out = [], i, a;
    /* top-left fan: rays from the corner toward the disc */
    var ax = 13 + rnd() * 2, ay = 13 + rnd() * 2;
    var n = 7 + Math.floor(rnd() * 2);
    for (i = 0; i < n; i++) {
      a = 6 + (78 / (n - 1)) * i + (rnd() - 0.5) * 1.6;
      var len = 46 + rnd() * 16;
      out.push('<path class="cda-ray' + (i % 3 === 1 ? ' cda-ray--accent' : '') + '" d="M' + n2(ax) + ' ' + n2(ay) + ' L' + n2(ax + len * Math.cos(a * Math.PI / 180)) + ' ' + n2(ay + len * Math.sin(a * Math.PI / 180)) + '"/>');
    }
    var radii = [30 + rnd() * 4, 42 + rnd() * 4, 54 + rnd() * 4];
    for (i = 0; i < radii.length; i++) out.push('<path class="cda-fanarc' + (i === 1 ? ' cda-fanarc--accent' : '') + '" d="' + arcAt(ax, ay, radii[i], 4, 86) + '"/>');
    for (i = 1; i < n; i += 2) {
      a = 6 + (78 / (n - 1)) * i;
      var lr = 52 + rnd() * 10;
      out.push(orb(ax + lr * Math.cos(a * Math.PI / 180), ay + lr * Math.sin(a * Math.PI / 180), 1.15 + rnd() * 0.45, i % 4 === 1 ? 'accent' : 'alt'));
    }
    /* bottom-right fan */
    var bx = 327 - rnd() * 2, by = 289 - rnd() * 2;
    var m = 5 + Math.floor(rnd() * 2);
    for (i = 0; i < m; i++) {
      a = 188 + (50 / (m - 1)) * i + (rnd() - 0.5) * 1.6;
      var bl = 26 + rnd() * 22 - (a > 222 ? (a - 222) * 0.9 : 0);
      out.push('<path class="cda-ray' + (i % 2 ? '' : ' cda-ray--accent') + '" d="M' + n2(bx) + ' ' + n2(by) + ' L' + n2(bx + bl * Math.cos(a * Math.PI / 180)) + ' ' + n2(by + bl * Math.sin(a * Math.PI / 180)) + '"/>');
    }
    var brs = [22 + rnd() * 3, 32 + rnd() * 3, 42 + rnd() * 3];
    for (i = 0; i < brs.length; i++) out.push('<path class="cda-fanarc' + (i === 1 ? ' cda-fanarc--accent' : '') + '" d="' + arcAt(bx, by, brs[i], 186, 232) + '"/>');
    /* measuring ruler on the left band */
    var rx = 17 + rnd() * 2, ry0 = 104, ry1 = 200, ticks = '';
    out.push('<path class="cda-ray" d="M' + n2(rx) + ' ' + n2(ry0) + ' L' + n2(rx) + ' ' + n2(ry1) + '"/>');
    for (i = 0; i <= 12; i++) {
      var ty = ry0 + i * 8, major = i % 4 === 0;
      ticks += '<path class="cda-ray' + (major ? ' cda-ray--accent' : '') + '" d="M' + n2(rx) + ' ' + n2(ty) + ' L' + n2(rx + (major ? 11 : 6)) + ' ' + n2(ty) + '"/>';
    }
    out.push(ticks);
    /* dot matrix on the right band */
    var gx = 318 + rnd() * 1.5, gy = 76;
    for (var row = 0; row < 5; row++) {
      for (var col = 0; col < 2; col++) {
        if ((row + col) % 3 !== 1) out.push(orb(gx + col * 5.2, gy + row * 7.4, 1.2, (row + col) % 2 ? 'ink' : 'accent'));
      }
    }
    /* a thin accent bar on the right edge */
    out.push('<rect class="cda-bar" x="' + n2(323) + '" y="' + n2(72) + '" width="1.6" height="' + n2(10 + rnd() * 10) + '" rx=".8"/>');
    /* quarter fan tucked into the lower-left corner */
    var cx2 = 13.5 + rnd() * 1.5, cy2 = 289 - rnd() * 1.5;
    var crs = [15 + rnd() * 3, 24 + rnd() * 3, 33 + rnd() * 3];
    for (i = 0; i < crs.length; i++) out.push('<path class="cda-fanarc' + (i === 1 ? ' cda-fanarc--accent' : '') + '" d="' + arcAt(cx2, cy2, crs[i], -84, -6) + '"/>');
    out.push('<path class="cda-ray cda-ray--accent" d="M' + n2(cx2) + ' ' + n2(cy2) + ' L' + n2(cx2 + 46 * Math.cos(-45 * Math.PI / 180)) + ' ' + n2(cy2 + 46 * Math.sin(-45 * Math.PI / 180)) + '"/>');
    out.push(orb(cx2 + 34, cy2 - 20, 1.2, 'accent'));
    out.push('<g class="cda-stars">' + starField(rnd, 2 + Math.floor(rnd() * 2)) + '</g>');
    return out.join('');
  }

  /* ---- motif: tide (ocean / clear / teal: ripples, tide lines, wavelets) -- */
  function motifTide(rnd) {
    var out = [], i;
    /* ripples in the top-left corner */
    var ax = 13 + rnd() * 1.5, ay = 13 + rnd() * 1.5;
    var rr = [20 + rnd() * 3, 31 + rnd() * 3, 42 + rnd() * 3, 53 + rnd() * 3];
    for (i = 0; i < rr.length; i++) out.push('<path class="cda-wave' + (i === 1 || i === 3 ? ' cda-wave--accent' : '') + '" d="' + arcAt(ax, ay, rr[i], 8, 82) + '"/>');
    out.push(ringlet(25, 41, 2.4, 'ink'));
    out.push(orb(37, 27, 1.4, 'accent'));
    out.push(ringlet(45, 35, 1.5, ''));
    /* two flowing tide lines in the left band */
    out.push('<path class="cda-wave cda-wave--accent" d="' + wavePathV(15 + rnd() * 1.5, 94, 52, 2.4, 3) + '"/>');
    out.push('<path class="cda-wave" d="' + wavePathV(15 + rnd() * 1.5, 144, 56, 2.0, 3) + '"/>');
    out.push('<path class="cda-wave" d="' + wavePathV(26 + rnd() * 1.5, 106, 70, 2.2, 3) + '"/>');
    /* shallow wavelet under the tray */
    out.push('<path class="cda-wave cda-wave--accent" d="' + wavePath(98 + rnd() * 4, 287.4, 144 - rnd() * 8, 1.25, 4) + '"/>');
    /* ripples in the bottom-right corner */
    var bx = 327 - rnd() * 1.5, by = 289 - rnd() * 1.5;
    var br = [18 + rnd() * 3, 28 + rnd() * 3, 38 + rnd() * 3, 48 + rnd() * 2];
    for (i = 0; i < br.length; i++) out.push('<path class="cda-wave' + (i === 1 ? ' cda-wave--accent' : '') + '" d="' + arcAt(bx, by, br[i], 188, 230) + '"/>');
    out.push(ringlet(288, 272, 2.0, ''));
    out.push(orb(303, 262, 1.3, 'alt'));
    out.push(ringlet(314, 268, 1.4, 'ink'));
    /* two wavelets + beads in the lower-left corner */
    out.push('<path class="cda-wave cda-wave--accent" d="' + wavePath(14, 262 + rnd() * 2, 44, 1.7, 2) + '"/>');
    out.push('<path class="cda-wave" d="' + wavePath(18 + rnd() * 3, 273 + rnd() * 2, 34, 1.3, 2) + '"/>');
    out.push(ringlet(52, 279, 1.9, ''));
    out.push(orb(40, 254, 1.2, 'alt'));
    out.push('<g class="cda-stars">' + starField(rnd, 2 + Math.floor(rnd() * 2)) + '</g>');
    return out.join('');
  }

  /* ---- motif: confetti (pop / neon / candy: dots, chips, plus, dashes) ---- */
  function motifConfetti(rnd) {
    var out = [];
    var tones = ['accent', 'alt', 'ink'];
    function noise(x, y) {
      return Math.hypot(x - 170, y - 150) < 139 || (x > 268 && y < 68) || (x > 284 && x < 322 && y > 120 && y < 180);
    }
    function scatter(box, count) {
      for (var i = 0; i < count; i++) {
        var x, y, tries = 0;
        do {
          x = box[0] + rnd() * (box[2] - box[0]);
          y = box[1] + rnd() * (box[3] - box[1]);
          tries++;
        } while (tries < 16 && noise(x, y));
        out.push(confettiPiece(x, y, rnd, Math.floor(rnd() * 6), tones[Math.floor(rnd() * tones.length)]));
      }
    }
    scatter([14, 14, 84, 58], 8);
    scatter([13, 102, 30, 204], 5);
    scatter([14, 242, 80, 286], 6);
    scatter([270, 254, 326, 288], 7);
    scatter([319, 74, 327, 112], 4);
    out.push('<g class="cda-stars">' + starField(rnd, 2 + Math.floor(rnd() * 2)) + '</g>');
    return out.join('');
  }

  /* ---- motif: sound (music: notes, equaliser, vinyl, waveforms) ----------- */
  function motifSound(rnd) {
    var out = [];
    /* beamed notes, top-left */
    out.push(notePair(40 + rnd() * 4, 48 + rnd() * 4, 1.12 + rnd() * 0.16, -8 + rnd() * 10, 'accent'));
    out.push(note(64 + rnd() * 4, 30 + rnd() * 4, 0.82, 6 + rnd() * 6, ''));
    out.push(note(24 + rnd() * 3, 31 + rnd() * 4, 0.72, -8 + rnd() * 6, ''));
    /* equaliser bars in the left band */
    var heights = [9, 15, 23, 11, 19, 27, 13], bx = 14 + rnd() * 1.2, by = 150;
    for (var i = 0; i < heights.length; i++) {
      var h = heights[i] + (rnd() - 0.5) * 3;
      out.push('<rect class="cda-bar" x="' + n2(bx + i * 2.7) + '" y="' + n2(by - h / 2) + '" width="1.7" height="' + n2(h) + '" rx=".85"/>');
    }
    /* waveform strip under the tray */
    out.push('<path class="cda-wave cda-wave--accent" d="' + wavePath(96 + rnd() * 4, 287.2, 146 - rnd() * 6, 1.25 + rnd() * 0.45, 6) + '"/>');
    /* mini record + notes, bottom-right */
    var vx = 303 + rnd() * 3, vy = 271 + rnd() * 3;
    out.push('<circle class="cda-vinyl" cx="' + n2(vx) + '" cy="' + n2(vy) + '" r="11.5"/>');
    out.push('<circle class="cda-vinyl cda-vinyl--accent" cx="' + n2(vx) + '" cy="' + n2(vy) + '" r="8"/>');
    out.push('<circle class="cda-vinyl" cx="' + n2(vx) + '" cy="' + n2(vy) + '" r="4.6"/>');
    out.push(orb(vx, vy, 1.5, 'accent'));
    out.push(note(279 + rnd() * 3, 262 + rnd() * 3, 0.78, -6 + rnd() * 8, ''));
    out.push(note(292 + rnd() * 3, 283 + rnd() * 2, 0.66, 5 + rnd() * 5, 'alt'));
    /* two tiny notes in the right band above the notch */
    out.push(note(321.5, 86, 0.66, 4, ''));
    out.push(note(322.5, 103, 0.58, -6, 'accent'));
    /* a pair of notes + a short wavelet in the lower-left corner */
    out.push(note(33 + rnd() * 3, 275 + rnd() * 2, 0.82, -6 + rnd() * 8, 'accent'));
    out.push(note(48 + rnd() * 3, 262 + rnd() * 3, 0.66, 5 + rnd() * 6, ''));
    out.push('<path class="cda-wave" d="' + wavePath(15, 283.5, 30, 1.0, 2) + '"/>');
    out.push('<g class="cda-stars">' + starField(rnd, 2 + Math.floor(rnd() * 2)) + '</g>');
    return out.join('');
  }

  function motifArt(motif, rnd) {
    if (motif === 'celestial') return motifCelestial(rnd);
    if (motif === 'geometric') return motifGeometric(rnd);
    if (motif === 'tide') return motifTide(rnd);
    if (motif === 'confetti') return motifConfetti(rnd);
    if (motif === 'sound') return motifSound(rnd);
    return motifFlora(rnd);
  }

  /* ------------------------------------------------------------------------
     pageArt(album, discNumber)
     ------------------------------------------------------------------------ */
  function pageArt(album, discNumber) {
    var a = album && typeof album === 'object' ? album : {};
    var disc = toDisc(discNumber);
    var pal = paletteOf(a);
    var motif = motifFor(a, pal, disc);
    var name = String(a.name == null ? '' : a.name).trim();
    var year = a.releaseYear != null && a.releaseYear !== '' ? String(a.releaseYear) : (a.year != null ? String(a.year) : '');
    var catalog = a.catalog ? String(a.catalog).replace(/\s+/g, ' ').trim() : '';
    var side = sideLetter(disc);

    /* The info-cache "refresh art" action stores a new artSeed on the album;
       adding it to the seed changes the decoration (and, among near-tied
       palette families, the drawn motif). Callers without artSeed keep the
       exact old seed. */
    var seedText = [(a.id != null ? a.id : ''), (a.neteaseId != null ? a.neteaseId : ''), name,
      (a.artSeed != null ? String(a.artSeed) : '')].join('|') + '#' + disc;
    var rnd = mulberry32(hashString(seedText));
    var motto = mottoFor(motif, mulberry32(hashString(seedText + '|motto')));

    /* ---- SVG: frame, arcs, lettering, decoration ---- */
    var svg = [];
    svg.push('<rect class="cda-frame cda-frame--outer" x="5.5" y="5.5" width="329" height="289" rx="10"/>');
    svg.push('<rect class="cda-frame cda-frame--inner" x="8.5" y="8.5" width="323" height="283" rx="7"/>');

    /* top band: 198deg .. 342deg - label + format lettering */
    svg.push('<path class="cda-ring" d="' + arcPath(119.5, 198, 342) + '"/>');
    svg.push('<path class="cda-ring" d="' + arcPath(134.5, 198, 342) + '"/>');
    svg.push(tick(120.5, 133.5, 198) + tick(120.5, 133.5, 342));
    svg.push(arcText('ECHOS RECORDINGS \u00b7 COMPACT DISC \u00b7 STEREO \u00b7 44.1 KHZ', 5.9, 1.1, 127, 270, 1, 136));

    /* bottom band: 18deg .. 162deg - a short motto only. The disc / side /
       year / catalogue stamp lives at the top-right and is never repeated
       around the tray. */
    svg.push('<path class="cda-ring" d="' + arcPath(119.5, 18, 162) + '"/>');
    svg.push('<path class="cda-ring" d="' + arcPath(134.5, 18, 162) + '"/>');
    svg.push(tick(120.5, 133.5, 18) + tick(120.5, 133.5, 162));
    svg.push(arcText(motto, 5.9, 1.1, 127, 90, -1, 136));

    /* decoration family: chosen from the palette (name + colour statistics)
       and the album, balanced by the seed; discNumber rotates the order. */
    svg.push('<g class="cda-deco cda-deco--' + motif + '">' + motifArt(motif, rnd) + '</g>');

    /* ---- HTML: the top-right disc stamp is the only text block. The old
       bottom-left title / artist (duplicated on the cover + booklet) and the
       palette swatches / palette name are gone; the lower corners now carry
       decoration instead. ---- */
    var catLabel = catalog ? 'CAT. ' + clipMono(catalog, 50, 5.8, 0.2) : '';
    var yearLabel = year ? clipMono(year, 34, 5.8, 0.2) : '';
    var html = '';
    html += '<div class="cda-layer" data-disc="' + disc + '" data-motif="' + motif + '">';
    html += '<span class="cda-paper"></span>';
    html += '<svg class="cda-svg" viewBox="0 0 ' + PAGE_W + ' ' + PAGE_H + '" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">' + svg.join('') + '</svg>';
    html += '<div class="cda-id">' +
      '<span class="cda-disc">DISC ' + pad2(disc) + '</span>' +
      '<span class="cda-side">SIDE ' + esc(side) + '</span>' +
      '<span class="cda-id-rule"></span>' +
      (yearLabel ? '<span class="cda-year">' + esc(yearLabel) + '</span>' : '') +
      (catLabel ? '<span class="cda-cat">' + esc(catLabel) + '</span>' : '') +
      '</div>';
    html += '</div>';
    return html;
  }

  /* ------------------------------------------------------------------------
     backInsideMarkup(album, opts)
     The printed inside back cover of a multi-disc sleeve - the right-hand
     page that shows once the last leaf has been turned. A calm endpaper in
     the album's palette: a fine double frame, a small record emblem flanked
     by "echo" arcs, quiet corner ripples, a colophon (catalogue, year,
     format) and a closing "Fin.". No album title, artist or palette name.
     Every class is prefixed "ibin-"; styling lives in discart.css and the
     parent overrides are scoped to `.inspect-case.is-multi .ib-front`.
     Pure + deterministic; `opts` is reserved for callers.
     ------------------------------------------------------------------------ */
  function backInsideMarkup(album, opts) {
    var a = album && typeof album === 'object' ? album : {};
    var catalog = a.catalog ? String(a.catalog).replace(/\s+/g, ' ').trim() : '';
    var year = a.releaseYear != null && a.releaseYear !== '' ? String(a.releaseYear)
      : (a.year != null && a.year !== '' ? String(a.year) : '');
    var meta = '';
    if (catalog) {
      meta += '<span class="ibin-cat">' + esc('CAT. ' + clipMono(catalog, 54, 7, 0.24)) + '</span>';
    }
    if (year) {
      meta += (meta ? '<span class="ibin-sep" aria-hidden="true"></span>' : '') +
        '<span class="ibin-year">' + esc(clipMono(year, 30, 7, 0.24)) + '</span>';
    }
    if (meta) meta = '<div class="ibin-meta">' + meta + '</div>';

    var EX = 170, EY = 136; /* emblem centre */
    var svg = '';
    svg += '<rect class="ibin-frame" x="12.5" y="12.5" width="315" height="275" rx="6"/>';
    svg += '<rect class="ibin-frame ibin-frame--inner" x="16.5" y="16.5" width="307" height="267" rx="3"/>';
    /* quiet "echo" ripples tucked into the two free corners */
    svg += '<g class="ibin-ripples">';
    svg += '<path class="ibin-ripple ibin-ripple--ink" d="' + arcAt(16.5, 16.5, 20, 0, 90) + '"/>';
    svg += '<path class="ibin-ripple ibin-ripple--soft" d="' + arcAt(16.5, 16.5, 32, 0, 90) + '"/>';
    svg += '<path class="ibin-ripple ibin-ripple--accent" d="' + arcAt(16.5, 16.5, 44, 0, 90) + '"/>';
    svg += '<path class="ibin-ripple ibin-ripple--ink" d="' + arcAt(323.5, 283.5, 22, 180, 270) + '"/>';
    svg += '<path class="ibin-ripple ibin-ripple--accent" d="' + arcAt(323.5, 283.5, 36, 180, 270) + '"/>';
    svg += '<path class="ibin-ripple ibin-ripple--soft" d="' + arcAt(323.5, 283.5, 50, 180, 270) + '"/>';
    svg += '<path class="ibin-ripple ibin-ripple--soft" d="' + arcAt(323.5, 283.5, 66, 180, 270) + '"/>';
    svg += '</g>';
    /* record emblem with echo flanks */
    svg += '<g class="ibin-emblem">';
    svg += '<path class="ibin-echo" d="' + arcAt(EX, EY, 40, 152, 208) + '"/>';
    svg += '<path class="ibin-echo" d="' + arcAt(EX, EY, 40, 332, 388) + '"/>';
    svg += '<circle class="ibin-disc" cx="' + EX + '" cy="' + EY + '" r="31"/>';
    svg += '<circle class="ibin-groove" cx="' + EX + '" cy="' + EY + '" r="26"/>';
    svg += '<circle class="ibin-groove ibin-groove--soft" cx="' + EX + '" cy="' + EY + '" r="22.5"/>';
    svg += '<circle class="ibin-groove" cx="' + EX + '" cy="' + EY + '" r="19"/>';
    svg += '<circle class="ibin-label" cx="' + EX + '" cy="' + EY + '" r="15"/>';
    svg += '<circle class="ibin-hole" cx="' + EX + '" cy="' + EY + '" r="3.2"/>';
    svg += '<path class="ibin-glint" d="' + arcAt(EX, EY, 28.2, 198, 240) + '"/>';
    svg += '<path class="ibin-glint ibin-glint--soft" d="' + arcAt(EX, EY, 28.2, 42, 58) + '"/>';
    svg += '</g>';

    var html = '';
    html += '<div class="ibin" aria-hidden="true">';
    html += '<span class="ibin-paper"></span>';
    html += '<svg class="ibin-svg" viewBox="0 0 ' + PAGE_W + ' ' + PAGE_H + '" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">' + svg + '</svg>';
    html += '<div class="ibin-top"><span class="ibin-hair"></span><span class="ibin-sign">Echos<span class="ibin-sign-dot">.</span></span><span class="ibin-hair ibin-hair--r"></span></div>';
    html += meta;
    html += '<span class="ibin-rule" aria-hidden="true"></span>';
    html += '<div class="ibin-format">Compact Disc \u00b7 Stereo \u00b7 44.1 kHz</div>';
    html += '<div class="ibin-fin">Fin<span class="ibin-fin-dot">.</span></div>';
    html += '</div>';
    return html;
  }

  global.EchosDiscArt = {
    pageArt: pageArt,
    backInsideMarkup: backInsideMarkup,
    motifOf: motifOf,
    motifs: MOTIFS.slice(),
    version: '1.1.2'
  };
})(typeof window !== 'undefined' ? window : this);
