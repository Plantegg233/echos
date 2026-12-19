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

  /* ---------- Poetic colour names ----------
     A generated name has three short parts:
       tone (a 2-character adjective from lightness + saturation)
       + colour noun (a hue family, filtered by light and saturation windows)
       + mood (a light band).
     The noun and mood pools are deliberately broad, and the pick is a hash of
     *all* palette attributes (bg, accent and alt, in HSL), so the same colours
     always keep the same name while different sleeves spread widely across the
     vocabulary. The tone is filtered so it never repeats a character or English
     word used by the chosen noun/mood (no "墨色墨夜" or "Deep Deep Sea"). */
  const N = (zh, en, light, sat) => ({ zh: zh, en: en, l: light || [0, 1], s: sat || [0, 1] });
  const Z = (zh, en) => ({ zh: zh, en: en });

  // Light bands, keyed by the background's HSL lightness.
  const MOOD_BANDS = [
    { id: 'day', min: 0.58, moods: [
      Z('晴昼', 'Daylight'), Z('晨光', 'Sunrise'), Z('拂晓', 'First Light'), Z('初晴', 'Clearing'),
      Z('朝露', 'Morning Dew'), Z('春日', 'Springtide'), Z('暖阳', 'Sunlit'), Z('晨风', 'Morning Air'),
      Z('午前', 'Late Morning'), Z('清晓', 'Clear Dawn'), Z('盛夏', 'Midsummer'), Z('晴空', 'Clear Sky'),
      Z('小满', 'Grain Buds'), Z('谷雨', 'Grain Rain'), Z('初夏', 'Early Summer'), Z('花朝', 'Bloom Day'),
      Z('春分', 'Vernal Tide'), Z('白昼', 'Bright Day'), Z('晓风', 'Dawn Breeze'), Z('晨雾', 'Dawn Mist'),
      Z('晨星', 'Morning Star'), Z('浅夏', 'Pale Summer'), Z('晴岚', 'Sunlit Mist'), Z('芳菲', 'Fragrance')
    ] },
    { id: 'gold', min: 0.40, moods: [
      Z('午后', 'Afternoon'), Z('斜阳', 'Slant Sun'), Z('晚照', 'Late Glow'), Z('夕照', 'Sunset Glow'),
      Z('余晖', 'Afterglow'), Z('金时', 'Golden Hour'), Z('薄暖', 'Soft Warmth'), Z('微醺', 'Tipsy'),
      Z('灯下', 'Lamplight'), Z('晴好', 'Fair Weather'), Z('晚风', 'Night Breeze'), Z('深秋', 'Deep Autumn'),
      Z('麦秋', 'Harvest'), Z('暖秋', 'Warm Autumn'), Z('长昼', 'Long Day'), Z('浮光', 'Glimmer'),
      Z('桂月', 'Osmanthus'), Z('秋分', 'Autumn Tide'), Z('白露', 'White Dew'), Z('斜晖', 'Slant Glow'),
      Z('暮前', 'Before Dusk'), Z('晴暖', 'Warm Sun'), Z('秋声', 'Autumn Hush'), Z('温昼', 'Warm Day')
    ] },
    { id: 'dusk', min: 0.22, moods: [
      Z('暮色', 'Dusk'), Z('黄昏', 'Twilight'), Z('薄暮', 'Gloaming'), Z('夕暮', 'Sundown'),
      Z('暮霭', 'Evening Mist'), Z('暮云', 'Dusk Cloud'), Z('蓝调', 'Blue Hour'), Z('雨暮', 'Rainy Dusk'),
      Z('灯火', 'Lanterns'), Z('晚秋', 'Late Autumn'), Z('霜降', 'Frostfall'), Z('寒露', 'Cold Dew'),
      Z('夜临', 'Nightfall'), Z('暮春', 'Late Spring'), Z('微光', 'Low Light'), Z('星起', 'Star Rise'),
      Z('晚钟', 'Vesper'), Z('落霞', 'Rosy Dusk'), Z('归途', 'Homeward'), Z('雨后', 'After Rain'),
      Z('暮雨', 'Dusk Rain'), Z('秋暮', 'Autumn Dusk'), Z('冷暮', 'Cold Dusk'), Z('幽暮', 'Dim Dusk')
    ] },
    { id: 'night', min: 0, moods: [
      Z('夜曲', 'Nocturne'), Z('静夜', 'Quiet Night'), Z('子夜', 'Midnight'), Z('深夜', 'Deep Night'),
      Z('星夜', 'Starlight'), Z('月夜', 'Moonlit'), Z('夜航', 'Night Sail'), Z('长夜', 'Long Night'),
      Z('夜雨', 'Night Rain'), Z('雪夜', 'Snowy Night'), Z('墨夜', 'Ink Night'), Z('冬夜', 'Winter Night'),
      Z('暗夜', 'Dark Night'), Z('梦夜', 'Dream Night'), Z('余烬', 'Embers'), Z('夜语', 'Night Hush'),
      Z('夜潮', 'Night Tide'), Z('寒星', 'Cold Stars'), Z('霜夜', 'Frost Night'), Z('永夜', 'Eternal'),
      Z('残灯', 'Last Lamp'), Z('夜行', 'Night Walk'), Z('幽夜', 'Gloomy Night'), Z('星河', 'Star River')
    ] }
  ];

  // Tone adjectives, split by lightness and saturation.
  const TONES = {
    pale: { id: 'pale', tones: [
      Z('薄雾', 'Misty'), Z('轻纱', 'Sheer'), Z('素雅', 'Muted'), Z('淡雅', 'Delicate'),
      Z('朦胧', 'Hazy'), Z('清浅', 'Pale'), Z('净澈', 'Clear'), Z('柔光', 'Luminous')
    ] },
    vivid: { id: 'vivid', tones: [
      Z('鲜亮', 'Vivid'), Z('明净', 'Bright'), Z('明艳', 'Radiant'), Z('浓郁', 'Rich'),
      Z('澄明', 'Lucid'), Z('流彩', 'Iridescent'), Z('炽烈', 'Blazing'), Z('鲜妍', 'Lush')
    ] },
    deep: { id: 'deep', tones: [
      Z('沉静', 'Hushed'), Z('静谧', 'Serene'), Z('幽微', 'Faint'), Z('深邃', 'Deep'),
      Z('暗香', 'Subtle'), Z('冷冽', 'Chill'), Z('沉郁', 'Somber'), Z('低语', 'Whispered')
    ] }
  };

  // Colour nouns. `hues` are [from, to) ranges on the 0-360 wheel; the neutral
  // family (saturation below 0.14) has no hue range. Each noun may declare the
  // lightness / saturation window it fits.
  const NEUTRAL_FAMILY = { id: 'neutral', hues: [], nouns: [
    N('雪白', 'Snow', [0.86, 1]),
    N('月白', 'Moon White', [0.78, 1]),
    N('宣纸', 'Rice Paper', [0.72, 0.92]),
    N('石膏', 'Plaster', [0.66, 1]),
    N('银灰', 'Silver', [0.58, 1]),
    N('石灰', 'Limewash', [0.62, 0.88]),
    N('云母', 'Mica', [0.60, 0.84]),
    N('珍珠', 'Pearl', [0.64, 1]),
    N('亚麻', 'Linen', [0.52, 0.80]),
    N('燕麦', 'Oat', [0.54, 0.82]),
    N('雾灰', 'Mist Grey', [0.42, 0.72]),
    N('烟灰', 'Smoke Grey', [0.30, 0.58]),
    N('尘灰', 'Dust', [0.34, 0.64]),
    N('锡灰', 'Tin', [0.36, 0.60]),
    N('铅灰', 'Pewter', [0.24, 0.54]),
    N('岩褐', 'Umber', [0, 0.42]),
    N('泥炭', 'Peat', [0, 0.32]),
    N('炭黑', 'Charcoal', [0, 0.24]),
    N('乌木', 'Ebony', [0, 0.22]),
    N('墨黑', 'Ink', [0, 0.20]),
    N('玄石', 'Basalt', [0, 0.18]),
    N('曜石', 'Obsidian', [0, 0.16])
  ] };

  const NOUN_FAMILIES = [
    { id: 'red', hues: [[0, 14], [344, 360]], nouns: [
      N('珊瑚', 'Coral', [0.55, 1], [0, 0.62]),
      N('桃粉', 'Peach', [0.60, 1], [0, 0.60]),
      N('鲑粉', 'Salmon', [0.52, 0.82], [0, 0.68]),
      N('海棠', 'Begonia', [0.44, 0.74]),
      N('晚霞', 'Afterglow', [0.46, 0.72], [0, 0.62]),
      N('落日', 'Sunset', [0.40, 0.64]),
      N('山茶', 'Camellia', [0, 0.54]),
      N('石榴', 'Garnet', [0, 0.48]),
      N('砖红', 'Brick', [0, 0.44], [0, 0.60]),
      N('赤陶', 'Terracotta', [0, 0.52], [0, 0.54]),
      N('胭脂', 'Rouge', [0, 0.48]),
      N('绯红', 'Scarlet', [0, 0.56], [0.55, 1]),
      N('朱砂', 'Vermilion', [0, 0.58], [0.48, 1]),
      N('玫瑰', 'Rose', [0, 0.48], [0.32, 1]),
      N('枫红', 'Maple', [0, 0.50], [0.45, 1]),
      N('番茄', 'Tomato', [0, 0.54], [0.55, 1]),
      N('莓果', 'Berry', [0, 0.48], [0.40, 1]),
      N('红酒', 'Wine', [0, 0.36], [0.35, 1]),
      N('茜红', 'Madder', [0, 0.50], [0.30, 1])
    ] },
    { id: 'orange', hues: [[14, 40]], nouns: [
      N('蜜橘', 'Tangerine', [0, 1], [0.45, 1]),
      N('杏桃', 'Apricot', [0.56, 1], [0, 0.62]),
      N('琥珀', 'Amber', [0.32, 0.68], [0.30, 1]),
      N('焦糖', 'Caramel', [0.36, 0.64]),
      N('肉桂', 'Cinnamon', [0, 0.50], [0, 0.55]),
      N('南瓜', 'Pumpkin', [0.32, 0.60], [0.40, 1]),
      N('姜黄', 'Ginger', [0, 0.60], [0, 0.60]),
      N('蜂蜜', 'Honey', [0.46, 0.90], [0, 0.66]),
      N('枫糖', 'Syrup', [0, 0.52], [0.40, 1]),
      N('金盏', 'Marigold', [0.44, 0.70], [0.45, 1]),
      N('橙光', 'Orange', [0.42, 0.68], [0.50, 1]),
      N('栗褐', 'Chestnut', [0, 0.46], [0, 0.50]),
      N('陶土', 'Clay', [0, 0.54], [0, 0.50]),
      N('麦芽', 'Malt', [0.40, 0.64], [0, 0.58]),
      N('柿子', 'Persimmon', [0.44, 0.66], [0, 0.70]),
      N('铜橙', 'Copper', [0.34, 0.58], [0.40, 1])
    ] },
    { id: 'yellow', hues: [[40, 68]], nouns: [
      N('奶金', 'Butter', [0.60, 1], [0, 0.70]),
      N('香槟', 'Champagne', [0.62, 1], [0, 0.50]),
      N('柠檬', 'Lemon', [0.50, 1], [0.50, 1]),
      N('芥末', 'Mustard', [0, 0.56], [0, 0.62]),
      N('麦穗', 'Wheat', [0.48, 0.78], [0, 0.60]),
      N('奶油', 'Cream', [0.64, 1], [0, 0.55]),
      N('蜂蜡', 'Beeswax', [0.42, 0.68], [0, 0.60]),
      N('杏仁', 'Almond', [0.50, 0.78], [0, 0.48]),
      N('沙丘', 'Dune', [0.52, 0.76], [0, 0.50]),
      N('稻草', 'Straw', [0.50, 0.74], [0, 0.55]),
      N('金桂', 'Osmanthus', [0.44, 0.68], [0.40, 1]),
      N('黄铜', 'Brass', [0.36, 0.60], [0, 0.58]),
      N('枯叶', 'Dry Leaf', [0, 0.50], [0, 0.58]),
      N('米黄', 'Beige', [0.56, 0.84], [0, 0.40]),
      N('金箔', 'Gold Leaf', [0.48, 0.70], [0.42, 1]),
      N('香草', 'Vanilla', [0.62, 0.88], [0, 0.50])
    ] },
    { id: 'chartreuse', hues: [[68, 100]], nouns: [
      N('薄荷', 'Mint', [0.52, 0.92], [0, 0.58]),
      N('橄榄', 'Olive', [0, 0.58], [0.25, 1]),
      N('青提', 'Muscat', [0.40, 0.66], [0, 0.62]),
      N('青柠', 'Lime', [0.44, 0.70], [0.45, 1]),
      N('抹茶', 'Matcha', [0, 0.58], [0, 0.52]),
      N('茶青', 'Tea Green', [0.36, 0.62], [0, 0.46]),
      N('灰绿', 'Sage', [0.40, 0.68], [0, 0.38]),
      N('嫩芽', 'Sprout', [0.58, 0.86], [0, 0.58]),
      N('芦荟', 'Aloe', [0, 0.58], [0, 0.50]),
      N('龙井', 'Longjing', [0, 0.56], [0, 0.48]),
      N('柳芽', 'Willow Bud', [0.58, 0.80], [0, 0.52]),
      N('豆绿', 'Pea Green', [0.38, 0.66], [0, 0.50]),
      N('青豆', 'Edamame', [0.36, 0.58], [0.30, 1]),
      N('苦艾', 'Absinthe', [0, 0.56], [0.35, 1])
    ] },
    { id: 'green', hues: [[100, 158]], nouns: [
      N('苔绿', 'Moss', [0.30, 0.64], [0, 0.56]),
      N('松林', 'Pine', [0, 0.46], [0.22, 1]),
      N('森林', 'Forest', [0, 0.40], [0.30, 1]),
      N('翡翠', 'Jade', [0.30, 0.58], [0.35, 1]),
      N('竹青', 'Bamboo', [0.34, 0.64], [0, 0.52]),
      N('草甸', 'Meadow', [0.42, 0.70], [0.30, 1]),
      N('青瓷', 'Celadon', [0.56, 0.92], [0, 0.42]),
      N('碧玉', 'Jasper', [0, 0.50], [0.40, 1]),
      N('苔原', 'Tundra', [0, 0.52], [0, 0.45]),
      N('茶园', 'Tea Garden', [0.36, 0.64], [0, 0.52]),
      N('藤蔓', 'Ivy', [0, 0.56], [0, 0.55]),
      N('芭蕉', 'Plantain', [0.42, 0.68], [0, 0.60]),
      N('碧螺', 'Biluochun', [0, 0.56], [0, 0.50]),
      N('冬青', 'Holly', [0, 0.44], [0.35, 1]),
      N('雪松', 'Cedar', [0, 0.42], [0, 0.45]),
      N('松针', 'Fir Needle', [0, 0.46], [0, 0.50]),
      N('艾草', 'Mugwort', [0.44, 0.68], [0, 0.42])
    ] },
    { id: 'teal', hues: [[158, 194]], nouns: [
      N('雾青', 'Mist Teal', [0.52, 0.92], [0, 0.46]),
      N('海沫', 'Seafoam', [0.60, 0.92], [0, 0.52]),
      N('孔雀', 'Peacock', [0, 0.54], [0.40, 1]),
      N('松石', 'Turquoise', [0.40, 0.72], [0.38, 1]),
      N('浅滩', 'Shoal', [0.52, 0.76], [0, 0.52]),
      N('冰川', 'Glacier', [0.62, 0.94], [0, 0.42]),
      N('碧涛', 'Billow', [0, 0.52], [0.38, 1]),
      N('青碧', 'Viridian', [0, 0.52], [0, 0.52]),
      N('雨青', 'Rain Teal', [0.36, 0.64], [0, 0.40]),
      N('青黛', 'Teal Ink', [0, 0.36], [0, 0.48]),
      N('水色', 'Water Blue', [0.58, 0.92], [0, 0.40]),
      N('碧潭', 'Deep Pool', [0, 0.38], [0.32, 1]),
      N('湖青', 'Lake Teal', [0.44, 0.58], [0, 0.55]),
      N('青釉', 'Glaze', [0.50, 0.70], [0, 0.48]),
      N('墨青', 'Deep Teal', [0, 0.36]),
      N('青灰', 'Teal Grey', [0.30, 0.60], [0, 0.35])
    ] },
    { id: 'blue', hues: [[194, 242]], nouns: [
      N('海盐', 'Sea-Salt', [0.46, 0.76], [0, 0.58]),
      N('天青', 'Sky', [0.58, 0.92], [0, 0.58]),
      N('雾蓝', 'Mist Blue', [0.40, 0.88], [0, 0.44]),
      N('湖蓝', 'Lake Blue', [0.42, 0.68], [0.30, 1]),
      N('冰蓝', 'Ice Blue', [0.64, 0.92], [0, 0.48]),
      N('群青', 'Ultramarine', [0, 0.50], [0.50, 1]),
      N('靛蓝', 'Indigo', [0, 0.42], [0.30, 1]),
      N('深海', 'Deep Sea', [0, 0.32], [0.30, 1]),
      N('蓝莓', 'Blueberry', [0.34, 0.58]),
      N('牛仔', 'Denim', [0.34, 0.64], [0, 0.50]),
      N('晴蓝', 'Azurite', [0.52, 0.82], [0, 0.62]),
      N('琉璃', 'Lazuli', [0, 0.58], [0, 0.60]),
      N('港湾', 'Harbor', [0, 0.44], [0.30, 1]),
      N('蓝墨', 'Blue Ink', [0, 0.30], [0, 0.50]),
      N('青花', 'Porcelain', [0.48, 0.76], [0, 0.56]),
      N('海蓝', 'Marine', [0.38, 0.62], [0.42, 1]),
      N('钴蓝', 'Cobalt', [0, 0.52], [0.55, 1]),
      N('钢蓝', 'Steel Blue', [0.28, 0.60], [0, 0.45]),
      N('夜蓝', 'Night Blue', [0, 0.36])
    ] },
    { id: 'violet', hues: [[242, 288]], nouns: [
      N('丁香', 'Lilac', [0.56, 0.92], [0, 0.52]),
      N('暮紫', 'Plum', [0.28, 0.58], [0, 0.48]),
      N('紫藤', 'Wisteria', [0.44, 0.72], [0, 0.55]),
      N('鸢尾', 'Iris', [0, 0.52], [0.32, 1]),
      N('葡萄', 'Grape', [0, 0.50], [0.28, 1]),
      N('茄紫', 'Eggplant', [0, 0.36], [0, 0.48]),
      N('紫烟', 'Mauve', [0.42, 0.68], [0, 0.42]),
      N('梅子', 'Plum Wine', [0, 0.46], [0, 0.50]),
      N('紫陶', 'Mauve Clay', [0, 0.46], [0, 0.42]),
      N('紫雾', 'Mauve Mist', [0.36, 0.66], [0, 0.38]),
      N('紫晶', 'Amethyst', [0, 0.52], [0.35, 1]),
      N('桑葚', 'Mulberry', [0, 0.38], [0.30, 1]),
      N('紫苏', 'Perilla', [0.36, 0.60], [0, 0.46])
    ] },
    { id: 'pink', hues: [[288, 344]], nouns: [
      N('樱粉', 'Blossom', [0.60, 0.94], [0, 0.58]),
      N('玫红', 'Fuchsia', [0, 0.54], [0.42, 1]),
      N('藕粉', 'Lotus Pink', [0.58, 0.92], [0, 0.42]),
      N('木槿', 'Hibiscus', [0.42, 0.68], [0, 0.60]),
      N('玫紫', 'Magenta', [0, 0.48], [0.45, 1]),
      N('莓紫', 'Berry Violet', [0, 0.48], [0, 0.58]),
      N('杜鹃', 'Azalea', [0.46, 0.70], [0, 0.62]),
      N('桃夭', 'Peach Bloom', [0.58, 0.82], [0, 0.55]),
      N('樱红', 'Cherry', [0, 0.50], [0.42, 1]),
      N('木莓', 'Raspberry', [0, 0.50], [0.36, 1]),
      N('紫红', 'Crimson', [0, 0.48], [0, 0.60]),
      N('晚樱', 'Late Bloom', [0.50, 0.76], [0, 0.50]),
      N('霞粉', 'Cloud Pink', [0.56, 0.80], [0, 0.50]),
      N('梅红', 'Plum Red', [0, 0.48], [0, 0.60])
    ] }
  ];

  function inRange(v, range) { return v >= range[0] && v <= range[1]; }

  function familyFor(hue, sat) {
    if (sat < 0.14) return NEUTRAL_FAMILY;
    const h = wrapHue(hue);
    for (let i = 0; i < NOUN_FAMILIES.length; i++) {
      const ranges = NOUN_FAMILIES[i].hues;
      for (let j = 0; j < ranges.length; j++) {
        if (h >= ranges[j][0] && h < ranges[j][1]) return NOUN_FAMILIES[i];
      }
    }
    return NEUTRAL_FAMILY;
  }

  function bandFor(light) {
    for (let i = 0; i < MOOD_BANDS.length; i++) {
      if (light >= MOOD_BANDS[i].min) return MOOD_BANDS[i];
    }
    return MOOD_BANDS[MOOD_BANDS.length - 1];
  }

  function toneClassFor(light, sat) {
    if (light < 0.38) return TONES.deep;
    return sat >= 0.46 ? TONES.vivid : TONES.pale;
  }

  function eligibleNouns(family, light, sat) {
    return family.nouns.filter(function (n) {
      return inRange(light, n.l) && inRange(sat, n.s);
    });
  }

  function sharesHan(a, b) {
    for (let i = 0; i < a.length; i++) {
      if (b.indexOf(a.charAt(i)) !== -1) return true;
    }
    return false;
  }

  function wordsOf(text) {
    return String(text).toLowerCase().split(/[^a-z]+/).filter(Boolean);
  }

  function sharesWord(en, zhOrEn) {
    const mine = wordsOf(en);
    const theirs = wordsOf(zhOrEn);
    return mine.some(function (w) { return theirs.indexOf(w) !== -1; });
  }

  function wordsDisjoint(a, b) {
    return !sharesWord(a, b) && !sharesWord(b, a);
  }

  function toneFits(tone, noun, mood) {
    return !sharesHan(tone.zh, noun.zh) && !sharesHan(tone.zh, mood.zh) &&
      !sharesWord(tone.en, noun.en) && !sharesWord(tone.en, mood.en);
  }

  function paletteKey(bgHsl, accentHsl, altHsl) {
    const r = function (v) { return Math.round(v * 1000); };
    return [r(bgHsl[0]), r(bgHsl[1]), r(bgHsl[2]),
      r(accentHsl[0]), r(accentHsl[1]), r(accentHsl[2]),
      r(altHsl[0]), r(altHsl[1]), r(altHsl[2])].join(':');
  }

  function pickFrom(list, key, salt) {
    const h = hashString(key + '|' + salt);
    return list[((h ^ (h >>> 15)) >>> 0) % list.length];
  }

  // Deterministic name for a palette's colours. Accepts { bg, accent, alt }.
  // Optional `salt` (1.1.2 batch 3, 清除信息缓存) re-rolls which noun / mood /
  // tone are picked from the same sleeve-derived pools, so refreshing the info
  // cache gives a visibly different poetic name while keeping the old,
  // salt-less calls byte-for-byte compatible.
  // Returns the display name plus the chosen parts (handy for audits/tests).
  function namePalette(palette, salt) {
    const p = palette || {};
    const bgHsl = hexToHsl(typeof p.bg === 'string' ? p.bg : '#221E1A');
    const accentHsl = hexToHsl(typeof p.accent === 'string' ? p.accent : '#E39B67');
    const altHsl = hexToHsl(typeof p.alt === 'string' ? p.alt : '#6F5E47');
    const family = familyFor(bgHsl[0], bgHsl[1]);
    const band = bandFor(bgHsl[2]);
    let nouns = eligibleNouns(family, bgHsl[2], bgHsl[1]);
    if (!nouns.length) nouns = family.nouns;
    const key = paletteKey(bgHsl, accentHsl, altHsl);
    const saltKey = (salt === undefined || salt === null || salt === '') ? '' : '|' + String(salt);
    const noun = pickFrom(nouns, key, 'noun' + saltKey);
    // Mood must not echo a word from the noun ("Afterglow Afterglow").
    let moods = band.moods.filter(function (m) { return wordsDisjoint(noun.en, m.en); });
    if (!moods.length) moods = band.moods;
    const mood = pickFrom(moods, key, 'mood' + saltKey);
    const toneClass = toneClassFor(bgHsl[2], bgHsl[1]);
    let tones = toneClass.tones.filter(function (t) { return toneFits(t, noun, mood); });
    if (!tones.length) tones = toneClass.tones;
    const tone = pickFrom(tones, key, 'tone' + saltKey);
    return {
      name: tone.zh + noun.zh + mood.zh,
      nameEn: tone.en + ' ' + noun.en + ' ' + mood.en,
      family: family.id, band: band.id, toneClass: toneClass.id,
      tone: tone.en, noun: noun.en, mood: mood.en
    };
  }

  // Basic descriptors (kept for compatibility with nameForColor and older callers).
  function familyName(hue, sat, light) {
    const family = familyFor(hue, sat);
    const nouns = eligibleNouns(family, light, sat);
    const n = nouns[0] || family.nouns[0];
    return [n.zh, n.en];
  }

  function moodName(light) {
    const m = bandFor(light).moods[0];
    return [m.zh, m.en];
  }

  function nameForColor(hex) {
    const h = hexToHsl(hex);
    return {
      family: familyName(h[0], h[1], h[2]),
      mood: moodName(h[2]),
      tone: TONES.pale.tones[0],
      hsl: h
    };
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
  // Pick one of the top sleeve-derived candidates. Without a salt this is
  // always index 0 (legacy behaviour); a salt shifts accent / alt within the
  // strongest candidates, so the refreshed palette still comes straight from
  // the cover but reads differently after "清除信息缓存".
  function saltedPick(pool, salt, key) {
    if (!pool.length) return null;
    if (salt === undefined || salt === null || salt === '') return pool[0];
    const top = pool.slice(0, Math.min(3, pool.length));
    const h = hashString(String(salt) + '|' + key);
    return top[((h ^ (h >>> 15)) >>> 0) % top.length];
  }

  function buildPaletteFromClusters(clusters, salt) {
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
      const pickedAccent = saltedPick(accentCandidates, salt, 'accent');
      const c = pickedAccent.c;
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
      const c = saltedPick(altPool, salt, 'alt');
      alt = hslToHex(c.h, clamp(Math.max(c.s, 0.26), 0.22, 0.8), clamp(c.l, 0.28, 0.8));
    } else {
      alt = hslToHex(bgH - 38, clamp(bgS + 0.12, 0.24, 0.66), clamp(bgHsl[2] > 0.5 ? bgHsl[2] - 0.14 : bgHsl[2] + 0.2, 0.26, 0.76));
    }

    const text = pickText(bg);
    const naming = namePalette({ bg: bg, accent: accent, alt: alt }, salt);

    return {
      name: naming.name,
      nameEn: naming.nameEn,
      bg, text, accent, alt,
      glow: hexToRgba(accent, bgHsl[2] > 0.55 ? 0.3 : 0.42),
      swatch: [bg, accent, alt, text],
      focal: '50% 50%',
      source: 'cover'
    };
  }

  function paletteFromImage(img, salt) {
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
      return buildPaletteFromClusters(clusters, salt);
    } catch (err) {
      return null;
    }
  }

  // extractFromUrl(url, timeoutMs = 6000, salt?) — the optional third argument
  // re-rolls the palette variant for the same cover; older two-argument calls
  // keep their exact previous behaviour.
  function extractFromUrl(url, timeoutMs = 6000, salt) {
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
        try { finish(paletteFromImage(img, salt)); } catch (err) { finish(null); }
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
    fallbackForTitle, defaultPalette: DEFAULT_PALETTE, normalizePalette, nameForColor, namePalette,
    vocabulary: { tones: TONES, families: NOUN_FAMILIES, neutral: NEUTRAL_FAMILY, moods: MOOD_BANDS },
    hexToRgb, rgbToHex, rgbToHsl, hslToRgb, hslToHex, hexToHsl, relLum, contrast, pickText, hexToRgba, hashString
  };
})(window);
