/* ECHOS — CD inner-page art visual probe (discart.js / discart.css).
   Attaches to an already running Chromium/Edge with remote debugging, opens
   tools/discart-preview.html, checks the redesign constraints (only the
   top-right stamp + arc lettering are printed; no album title / artist /
   palette swatches; the bottom arc never repeats the stamp), measures the
   stamp against the tray well and notch, and saves section screenshots.

   Usage:
     node echos/tools/polish-discart-probe.mjs
   Env:
     DISCART_CDP_PORT  remote debugging port   (default 9351)
     DISCART_URL       preview URL             (default http://127.0.0.1:4176/tools/discart-preview.html)
     DISCART_OUT       output directory        (default <workspace>/.tmp-frames)
   Requires Node 22+ (global WebSocket / fetch). Start the browser outside the
   sandbox, e.g.:
     msedge.exe --headless=new --remote-debugging-port=9351 ^
       --user-data-dir=<profile> --window-size=1500,1000 --hide-scrollbars --no-first-run
*/
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PORT = process.env.DISCART_CDP_PORT || '9351';
const TARGET_URL = process.env.DISCART_URL || 'http://127.0.0.1:4176/tools/discart-preview.html';
const OUT = process.env.DISCART_OUT || 'E:\\DSH\\Workspace\\ART\\.tmp-frames';
mkdirSync(OUT, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const cdpBase = `http://127.0.0.1:${PORT}`;

async function getPageTarget() {
  const list = await (await fetch(cdpBase + '/json/list')).json();
  let page = list.find(t => t.type === 'page');
  if (!page) {
    const created = await (await fetch(cdpBase + '/json/new?about:blank', { method: 'PUT' })).json();
    page = created;
  }
  if (!page || !page.webSocketDebuggerUrl) throw new Error('no page target on ' + cdpBase);
  return page;
}

let ws;
let seq = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) {
    throw new Error('evaluate failed: ' + JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails));
  }
  return r.result.value;
}
async function main() {
  const target = await getPageTarget();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = e => reject(new Error('ws error')); });
  ws.onmessage = ev => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    }
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 2, mobile: false });
  await send('Page.navigate', { url: TARGET_URL });
  let ready = false;
  for (let i = 0; i < 120; i++) {
    await sleep(300);
    try {
      ready = await evaluate('window.__PREVIEW_READY === true');
      if (ready) break;
    } catch { /* navigation in progress */ }
  }
  if (!ready) {
    const st = await evaluate('({ url: location.href, status: (document.getElementById("status")||{}).textContent||"", results: window.__PREVIEW_RESULTS||null, body: document.body.innerText.slice(0, 400) })').catch(e => ({ err: String(e) }));
    console.error('PREVIEW NOT READY', JSON.stringify(st, null, 2));
    try { ws.close(); } catch { /* ignore */ }
    process.exit(2);
  }
  await sleep(1400); // fonts, fade-in, stars
  const info = await evaluate('({ results: window.__PREVIEW_RESULTS, fonts: { serif: document.fonts.check("12px \\"Instrument Serif\\""), mono: document.fonts.check("12px \\"DM Mono\\""), noto: document.fonts.check("12px \\"Noto Serif SC\\"") }, stampFont: getComputedStyle(document.querySelector(".cda-year")).fontFamily, arcFont: getComputedStyle(document.querySelector(".cda-arc")).fontFamily, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth })');

  const report = await evaluate(`(() => {
    const out = { problems: [], pages: [], overflow: [], layer: null, colors: [] };
    for (const al of document.querySelectorAll('.album')) {
      const name = al.getAttribute('data-album');
      const head = al.querySelector('.album-head');
      const titleText = head && head.querySelector('h2') ? head.querySelector('h2').textContent : '';
      const metaParts = head && head.querySelector('.meta') ? head.querySelector('.meta').textContent.split(' · ') : [];
      const artistText = metaParts[0] || '';
      const pRes = (window.__PREVIEW_RESULTS || []).find(r => r.name === name);
      const palName = (pRes && pRes.palette && pRes.palette.nameEn) || '';
      for (const cd of al.querySelectorAll('.cd')) {
        const bare = cd.classList.contains('bare');
        const cr = cd.getBoundingClientRect();
        const layer = cd.querySelector('.cda-layer');
        if (!layer) { out.problems.push(name + ': no .cda-layer'); continue; }
        const rel = r => ({ x: +(r.left - cr.left).toFixed(1), y: +(r.top - cr.top).toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) });
        const lr = rel(layer.getBoundingClientRect());
        if (Math.abs(lr.w - 340) > 0.6 || Math.abs(lr.h - 300) > 0.6 || Math.abs(lr.x) > 0.6 || Math.abs(lr.y) > 0.6) {
          out.problems.push(name + ' layer rect ' + JSON.stringify(lr));
        }
        /* redesign: only the top-right stamp is HTML; the removed blocks must be gone */
        for (const sel of ['.cda-title', '.cda-pal', '.cda-name', '.cda-palname', '.cda-kicker', '.cda-swatches', '.cda-sw']) {
          if (cd.querySelector(sel)) out.problems.push(name + ' still contains ' + sel);
        }
        const text = (layer.textContent || '').replace(/\s+/g, ' ');
        if (titleText && titleText.length >= 2 && text.includes(titleText)) out.problems.push(name + ' prints the album title');
        if (artistText && artistText.length >= 2 && text.includes(artistText)) out.problems.push(name + ' prints the artist');
        if (palName && palName.length >= 2 && text.includes(palName)) out.problems.push(name + ' prints the palette name');
        /* arc lettering is one <text> per glyph; split the two bands by their baseline y */
        const arcEls = [...cd.querySelectorAll('.cda-arc')];
        const arcOf = (top) => arcEls.filter(t => (parseFloat(t.getAttribute('y')) < 150) === top).map(t => (t.textContent || '').replace(/\s+/g, '')).join('');
        const arcs = [arcOf(true), arcOf(false)];
        if (!arcs[0] || !arcs[1]) out.problems.push(name + ' missing arc band ' + JSON.stringify({ top: arcs[0].length, bottom: arcs[1].length }));
        else {
          if (!arcs[0].startsWith('ECHOSRECORDINGS')) out.problems.push(name + ' top arc unexpected: ' + arcs[0].slice(0, 48));
          if (/DISC|SIDE|CAT|ECH|\d/.test(arcs[1])) out.problems.push(name + ' bottom arc repeats the stamp: ' + arcs[1]);
        }
        const stamp = {
          disc: (cd.querySelector('.cda-disc') || {}).textContent || '', side: (cd.querySelector('.cda-side') || {}).textContent || '',
          year: (cd.querySelector('.cda-year') || {}).textContent || '', cat: (cd.querySelector('.cda-cat') || {}).textContent || '',
          arcTop: arcs[0] || '', arcBottom: arcs[1] || ''
        };
        if (!stamp.disc || !stamp.side || !stamp.year || !stamp.cat) out.problems.push(name + ' incomplete stamp ' + JSON.stringify(stamp));
        const blocks = [...cd.querySelectorAll('.cda-id')].map(el => ({ cls: el.className, rect: rel(el.getBoundingClientRect()) }));
        for (const b of blocks) {
          const r = b.rect;
          const pts = [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h], [r.x + r.w / 2, r.y], [r.x + r.w / 2, r.y + r.h], [r.x, r.y + r.h / 2], [r.x + r.w, r.y + r.h / 2]];
          let minD = Infinity;
          for (const [px, py] of pts) minD = Math.min(minD, Math.hypot(px - 170, py - 150));
          if (minD < 116.5) out.problems.push(name + ' ' + (bare ? 'bare ' : '') + b.cls + ' intrudes tray well r=' + minD.toFixed(1));
          if (r.x < 1 || r.y < 1 || r.x + r.w > 339.5 || r.y + r.h > 299.5) out.problems.push(name + ' ' + b.cls + ' outside page ' + JSON.stringify(r));
          const hx = Math.max(0, Math.min(r.x + r.w, 318) - Math.max(r.x, 288));
          const hy = Math.max(0, Math.min(r.y + r.h, 177) - Math.max(r.y, 123));
          if (hx > 0 && hy > 0) out.problems.push(name + ' ' + b.cls + ' overlaps notch ' + JSON.stringify(r));
        }
        for (const sel of ['.cda-disc', '.cda-side', '.cda-year', '.cda-cat']) {
          for (const el of cd.querySelectorAll(sel)) {
            if (el.scrollWidth > el.clientWidth + 1.5) out.overflow.push(name + ' ' + sel + ' ' + el.scrollWidth + '>' + el.clientWidth + (bare ? ' bare' : ''));
          }
        }
        const cs = getComputedStyle(layer);
        out.layer = out.layer || { position: cs.position, pointerEvents: cs.pointerEvents, overflow: cs.overflow, zIndex: cs.zIndex, opacity: cs.opacity, cursor: cs.cursor };
        const motif = layer.getAttribute('data-motif');
        const flowers = cd.querySelectorAll('.cda-flower').length;
        if (motif !== 'flora' && flowers > 0) out.problems.push(name + ' disc ' + layer.getAttribute('data-disc') + ' motif ' + motif + ' contains ' + flowers + ' flowers');
        out.pages.push({ album: name, disc: layer.getAttribute('data-disc'), bare, motif, flowers, blocks, stamp });
      }
    }
    // palette wiring: the stamp ink must follow --p-text and the paper must paint --p-bg
    for (const al of document.querySelectorAll('.album')) {
      const cd = al.querySelector('.cd:not(.bare)');
      if (!cd) continue;
      const layer = cd.querySelector('.cda-layer');
      const stampEl = cd.querySelector('.cda-year');
      const paper = cd.querySelector('.cda-paper');
      out.colors.push({
        album: al.getAttribute('data-album'),
        pText: getComputedStyle(cd).getPropertyValue('--p-text').trim(),
        ink: getComputedStyle(stampEl).color,
        bgVar: getComputedStyle(cd).getPropertyValue('--p-bg').trim(),
        paperHasBg: paper ? getComputedStyle(paper).backgroundImage.slice(0, 80) : null,
        layerColor: getComputedStyle(layer).color
      });
    }
    out.fontsReady = document.fonts.status;
    return out;
  })()`);

  /* hit-testing: the tray / disc must be the top element at the centre and well, not the art layer */
  const hits = await evaluate(`(async () => {
    const row = document.querySelector('.album .row.light');
    row.scrollIntoView({ block: 'start' });
    await new Promise(r => setTimeout(r, 300));
    const cd = row.querySelector('.cd');
    const cr = cd.getBoundingClientRect();
    const pts = [['centre', 170, 150], ['well-up', 170, 118], ['well-left', 112, 150], ['well-right', 228, 150], ['disc-upper', 170, 100], ['notch', 303, 150], ['page-corner', 20, 20], ['page-top', 170, 8], ['bottom-left', 40, 250], ['bottom-right', 318, 270]];
    return pts.map(([label, x, y]) => {
      const el = document.elementFromPoint(cr.left + x, cr.top + y);
      return { label, x, y, tag: el ? el.tagName : null, cls: el ? String(el.className.baseVal != null ? el.className.baseVal : el.className) : null, inLayer: !!(el && el.closest && el.closest('.cda-layer')) };
    });
  })()`);

  /* screenshots: per album, the "with tray" day + night rows, plus a 3x close-up of disc 1 */
  const shots = await evaluate(`(() => {
    const out = [];
    const albums = [...document.querySelectorAll('.album')];
    albums.forEach((al, i) => {
      const name = al.getAttribute('data-album') || ('album' + i);
      const rows = [...al.querySelectorAll('.row')];
      const defs = [
        { el: rows[0], suffix: 'light' },
        { el: rows[1], suffix: 'dark' },
        { el: rows[2], suffix: 'bare' },
        { el: rows[0].querySelector('.cd'), suffix: 'zoom', scale: 3 }
      ];
      for (const d of defs) {
        if (!d.el) continue;
        const r = d.el.getBoundingClientRect();
        out.push({ album: name, index: i, suffix: d.suffix, scale: d.scale || 2, x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height });
      }
    });
    return out;
  })()`);

  const slugs = ['swag', 'wall', 'bbc', 'bad', 'imok', 'neon', 'vinyl', 'swaga', 'swagb'];
  const written = [];
  for (const s of shots) {
    const slug = slugs[s.index] || ('album' + s.index);
    const pad = s.suffix === 'zoom' ? 6 : 0;
    const res = await send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: Math.max(0, s.x - pad), y: Math.max(0, s.y - pad), width: s.w + pad * 2, height: s.h + pad * 2, scale: s.scale }
    });
    const file = join(OUT, `discart3-${slug}-${s.suffix}.png`);
    writeFileSync(file, Buffer.from(res.data, 'base64'));
    written.push(file);
  }

  console.log('--- info ---');
  console.log(JSON.stringify(info, null, 2));
  console.log('--- problems ---');
  console.log('problems:', report.problems.length ? '\n' + report.problems.join('\n') : 'none');
  console.log('overflow:', report.overflow.length ? '\n' + report.overflow.join('\n') : 'none');
  console.log('layer:', JSON.stringify(report.layer));
  console.log('colors:', JSON.stringify(report.colors, null, 2));
  console.log('hit-test:', JSON.stringify(hits));
  console.log('pages measured:', report.pages.length, '| fonts:', report.fontsReady);
  const motifLines = [];
  const seen = new Set();
  for (const p of report.pages) {
    if (p.bare) continue;
    const key = p.album + '#' + p.disc + '#' + p.stamp.cat + '#' + p.stamp.year + '#' + p.stamp.arcBottom;
    if (seen.has(key)) continue;
    seen.add(key);
    motifLines.push(p.album + ' [' + p.stamp.cat + '] disc ' + p.disc + ': ' + p.motif + ' (flowers ' + p.flowers + ') | arc: ' + p.stamp.arcBottom +
      ' | stamp: ' + p.stamp.disc + ' ' + p.stamp.side + ' ' + p.stamp.year + ' ' + p.stamp.cat);
  }
  console.log('motifs:\n' + motifLines.join('\n'));
  console.log('screenshots:');
  written.forEach(f => console.log('  ' + f));
  writeFileSync(join(OUT, 'discart2-probe.json'), JSON.stringify({ info, report, hits, written }, null, 2));

  const fail = report.problems.length + report.overflow.length + hits.filter(h => h.inLayer).length;
  console.log(fail ? `\nPROBE FAILURES: ${fail}` : '\nPROBE OK');
  try { ws.close(); } catch { /* ignore */ }
  process.exit(fail ? 1 : 0);
}
main().catch(err => { console.error('PROBE ERROR', err); process.exit(1); });
