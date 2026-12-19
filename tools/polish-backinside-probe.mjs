// polish-backinside-probe.mjs — batch4 #8 visual probe for the multi-disc inside back cover.
// Attaches to an already-running headless Edge (launched from the desktop session, since the
// sandbox cannot spawn Chromium). Usage:
//   DISCART_CDP_PORT=9371 node echos/tools/polish-backinside-probe.mjs
// Env: PAGE_URL (default file:///E:/DSH/Workspace/ART/echos/tools/polish-backinside-preview.html),
//      OUT_DIR (default E:/DSH/Workspace/ART/.tmp-frames).
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.DISCART_CDP_PORT || 9371);
const PAGE_URL = process.env.PAGE_URL || 'file:///E:/DSH/Workspace/ART/echos/tools/polish-backinside-preview.html';
const OUT_DIR = process.env.OUT_DIR || 'E:/DSH/Workspace/ART/.tmp-frames';
fs.mkdirSync(OUT_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function httpJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

async function main() {
  const targets = await httpJson(`http://127.0.0.1:${PORT}/json/list`);
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('no page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  const pending = new Map();
  let nextId = 1;
  const events = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
    }
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('evaluate failed: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1400, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: PAGE_URL });
  let ready = false;
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    try {
      ready = await evaluate('window.__PREVIEW_READY === true');
      if (ready) break;
    } catch {
      /* navigation in progress */
    }
  }
  if (!ready) throw new Error('preview never became ready');
  await sleep(350);
  const fontsOk = await evaluate(`document.fonts.check('16px "Instrument Serif"') && document.fonts.check('10px "DM Mono"')`);

  const report = await evaluate(`(() => {
    const problems = [];
    const notes = [];
    const parse = (c) => {
      c = String(c || '');
      let m = /rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,\\s/]+([\\d.]+))?\\s*\\)/.exec(c);
      if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] == null ? 1 : +m[4] };
      m = /color\\(srgb\\s+([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)(?:\\s*\\/\\s*([\\d.]+))?\\s*\\)/.exec(c);
      if (m) return { r: +m[1] * 255, g: +m[2] * 255, b: +m[3] * 255, a: m[4] == null ? 1 : +m[4] };
      return null;
    };
    const lumRgb = (p) => {
      const f = (v) => { v = v / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(p.r) + 0.7152 * f(p.g) + 0.0722 * f(p.b);
    };
    const contrast = (fg, bg) => {
      const f = parse(fg), b = parse(bg);
      if (!f || !b) return { ratio: null, raw: [fg, bg] };
      if (f.a < 1) { f.r = f.r * f.a + b.r * (1 - f.a); f.g = f.g * f.a + b.g * (1 - f.a); f.b = f.b * f.a + b.b * (1 - f.a); }
      const la = lumRgb(f), lb = lumRgb(b);
      return { ratio: (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05), raw: [fg, bg] };
    };
    const cells = [];
    document.querySelectorAll('.cell').forEach((cell) => {
      const sample = cell.dataset.sample;
      const front = cell.querySelector('.ib-front');
      const root = cell.querySelector('.ibin');
      const isNew = !!root;
      const fr = front.getBoundingClientRect();
      const fcs = getComputedStyle(front);
      const rec = { sample, isNew, frontBg: fcs.backgroundColor, frontBefore: getComputedStyle(front, '::before').content };
      if (isNew) {
        const rr = root.getBoundingClientRect();
        const cs = getComputedStyle(root);
        rec.layer = { pos: cs.position, pe: cs.pointerEvents, overflow: cs.overflow, z: cs.zIndex, bg: cs.backgroundColor };
        if (cs.pointerEvents !== 'none') problems.push(sample + ': layer pointer-events ' + cs.pointerEvents);
        if (cs.overflow !== 'hidden') problems.push(sample + ': layer overflow ' + cs.overflow);
        if (cs.position !== 'absolute') problems.push(sample + ': layer position ' + cs.position);
        if (cs.zIndex !== '1') problems.push(sample + ': layer z-index ' + cs.zIndex);
        if (Math.abs(rr.left - fr.left) > 0.6 || Math.abs(rr.top - fr.top) > 0.6 || Math.abs(rr.width - fr.width) > 0.6 || Math.abs(rr.height - fr.height) > 0.6) {
          problems.push(sample + ': layer box differs from .ib-front');
        }
        if (root.scrollWidth > root.clientWidth + 0.5 || root.scrollHeight > root.clientHeight + 0.5) {
          problems.push(sample + ': layer overflows (' + root.scrollWidth + 'x' + root.scrollHeight + ' vs ' + root.clientWidth + 'x' + root.clientHeight + ')');
        }
        const paperBg = fcs.backgroundColor;
        rec.paperBg = paperBg;
        if (fcs.backgroundColor === 'rgb(20, 17, 14)') problems.push(sample + ': .ib-front still has the old dark cover background');
        if (fcs.backgroundImage !== 'none') problems.push(sample + ': old .ib-front gradient still applied: ' + fcs.backgroundImage.slice(0, 60));
        if (rec.frontBefore !== 'none') problems.push(sample + ': .ib-front::before still rendered: ' + rec.frontBefore);
        const afterC = getComputedStyle(front, '::after').content;
        if (afterC !== 'none') problems.push(sample + ': .ib-front::after still rendered: ' + afterC);
        root.querySelectorAll('.ibin-top, .ibin-meta, .ibin-rule, .ibin-format, .ibin-fin').forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.left < rr.left - 0.6 || r.right > rr.right + 0.6 || r.top < rr.top - 0.6 || r.bottom > rr.bottom + 0.6) {
            problems.push(sample + ': ' + el.className + ' outside layer');
          }
        });
        const textCls = ['.ibin-sign', '.ibin-meta', '.ibin-format', '.ibin-fin'];
        rec.contrast = {};
        rec.colors = {};
        textCls.forEach((sel) => {
          const el = root.querySelector(sel);
          if (!el) { problems.push(sample + ': missing ' + sel); return; }
          const res = contrast(getComputedStyle(el).color, paperBg);
          if (res.ratio == null) {
            rec.contrast[sel] = null;
            rec.colors[sel] = res.raw.join(' / ');
            problems.push(sample + ': unparsed color ' + sel + ' ' + res.raw.join(' / '));
            return;
          }
          rec.contrast[sel] = +res.ratio.toFixed(2);
          if (res.ratio < 3) problems.push(sample + ': low contrast ' + sel + ' ' + res.ratio.toFixed(2));
        });
        const txt = root.textContent.replace(/\\s+/g, ' ').trim();
        rec.text = txt;
        if (/CAT\\./.test(txt)) notes.push(sample + ': ' + txt);
        if (!/Echos\\./.test(txt)) problems.push(sample + ': missing Echos. wordmark');
        if (!/Fin\\./.test(txt)) problems.push(sample + ': missing Fin.');
        if (cell.querySelector('.back-art, .back-wash, .back-layout')) problems.push(sample + ': old back-* markup inside new cell');
      } else {
        // legacy cell: .ibin gate must NOT leak into it
        if (fcs.backgroundColor !== 'rgb(20, 17, 14)') problems.push(sample + ': legacy .ib-front bg changed to ' + fcs.backgroundColor);
        const bt = cell.querySelector('.back-title');
        if (!bt || getComputedStyle(bt).display === 'none') problems.push(sample + ': legacy back-title hidden');
      }
      cells.push(rec);
    });
    return { problems, notes, cells };
  })()`);

  const pageData = await evaluate(`(() => {
    const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
    return { docH: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight), cells: Array.from(document.querySelectorAll('.cell')).map((c) => ({ sample: c.dataset.sample, rect: (() => { const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })() })), stage: rect('.stage') };
  })()`);

  const shots = [];
  for (const c of pageData.cells) {
    const clip = { x: Math.max(0, c.rect.x - 8), y: Math.max(0, c.rect.y - 8), width: c.rect.w + 16, height: c.rect.h + 16, scale: 2 };
    const shot = await send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true });
    const file = path.join(OUT_DIR, `discart-backinside-${c.sample}.png`);
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    shots.push(file);
  }
  const full = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1400, height: pageData.docH, scale: 1 }, captureBeyondViewport: true });
  const fullFile = path.join(OUT_DIR, 'discart-backinside-full.png');
  fs.writeFileSync(fullFile, Buffer.from(full.data, 'base64'));

  const out = { pageUrl: PAGE_URL, fontsOk, problems: report.problems, notes: report.notes, cells: report.cells, shots, fullFile };
  fs.writeFileSync(path.join(OUT_DIR, 'discart-backinside-probe.json'), JSON.stringify(out, null, 2));
  console.log('fontsOk:', fontsOk);
  console.log('cells:', report.cells.map((c) => c.sample + (c.isNew ? ' (new)' : ' (old)') + ' frontBg=' + c.frontBg + ' paper=' + (c.paperBg || '-')).join('\n       '));
  console.log('contrast:', JSON.stringify(report.cells.filter((c) => c.contrast).map((c) => [c.sample, c.contrast])));
  console.log('notes:', report.notes.join(' | '));
  console.log('problems:', report.problems.length ? report.problems.join('\n  ') : 'none');
  console.log('shots:', shots.length, fullFile);

  try {
    await send('Browser.close');
  } catch {
    /* browser may already be gone */
  }
  await sleep(300);
  ws.close();
  process.exit(report.problems.length ? 1 : 0);
}

main().catch((err) => {
  console.error('PROBE FAILED:', err.message);
  process.exit(2);
});
