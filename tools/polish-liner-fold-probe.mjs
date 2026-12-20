/* v1.1.2 batch6 polish — live probe for the liner-notes long-story reveal
 * (m09894-8, corrected 19:20): truncated story ends with "… 显示更多"; clicking
 * fades the ellipsis / button and reveals the rest top-to-bottom while the
 * paragraph height (and the track list below it) slides down smoothly, with the
 * scroll position anchored; no collapse; reopening resets; reduced motion.
 *
 * Requires a running Echos server and a browser with --remote-debugging-port.
 *   CDP_PORT=56447 APP_URL=http://127.0.0.1:4181/index.html \
 *     CDP_EXTERNAL=1 node echos/tools/polish-liner-fold-probe.mjs
 * CDP_EXTERNAL=1: attach to a shared agent browser; a tab on APP_URL (4181) is
 * opened by the caller; the probe closes only that tab when done.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const PORT = process.env.CDP_PORT || '56447';
const APP = process.env.APP_URL || 'http://127.0.0.1:4181/index.html';
const SHOTS = process.env.SHOT_DIR || 'E:\\DSH\\Workspace\\ART\\.tmp-frames';
mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const results = [];
function check(cond, label, detail) {
  results.push({ ok: !!cond, label, detail: detail === undefined ? '' : String(detail) });
  if (!cond) failures++;
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (detail !== undefined && detail !== '' ? '  [' + detail + ']' : ''));
}

async function httpJson(path) {
  const res = await fetch('http://127.0.0.1:' + PORT + path);
  return res.json();
}
async function waitFor(fn, timeout, label) {
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v; } catch (err) { lastErr = err; }
    await sleep(200);
  }
  throw new Error('timeout waiting for ' + label + (lastErr ? ': ' + lastErr.message : ''));
}

let target = null;
for (let i = 0; i < 40 && !target; i++) {
  try {
    const list = await httpJson('/json/list');
    target = list.find((t) => t.type === 'page' && String(t.url || '').indexOf('4181') !== -1);
  } catch (err) { /* not ready */ }
  if (!target) await sleep(250);
}
if (!target || !target.webSocketDebuggerUrl) throw new Error('CDP target on 4181 not found on port ' + PORT);
console.log('CDP ready: ' + target.url);

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = (e) => reject(new Error('ws error ' + (e && e.message))); });
let seq = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
    else p.resolve(msg.result);
  }
};
function send(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails.exception && r.exceptionDetails.exception.description;
    throw new Error('page eval failed: ' + (d || r.exceptionDetails.text));
  }
  return r.result.value;
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const file = join(SHOTS, name + '.png');
  writeFileSync(file, Buffer.from(r.data, 'base64'));
  console.log('SHOT ' + file);
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: APP });
await waitFor(
  () => evaluate("!!(window.EchosExtras && window.Echos && document.querySelectorAll('.slot').length)"),
  45000,
  'app ready'
);
await evaluate('document.fonts && document.fonts.ready ? document.fonts.ready.then(function(){return true;}) : true');

/* In-page fixtures + helpers. */
await evaluate(`(function () {
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var make = function (description, name) {
    return {
      id: 'probe-fold-' + name, neteaseId: 'probe-fold-' + name, name: name || 'Probe Album',
      artist: 'Probe Artist', releaseYear: 2020, catalog: 'PRB-001', tags: ['Pop', 'Rock'],
      company: 'Probe Label', description: description, tracks: [
        { id: 'pt1', name: 'Probe Track One', artist: 'Probe Artist', durationMs: 200000, no: 1, disc: 1 },
        { id: 'pt2', name: 'Probe Track Two', artist: 'Probe Artist', durationMs: 210000, no: 2, disc: 1 },
        { id: 'pt3', name: 'Probe Track Three', artist: 'Probe Artist', durationMs: 220000, no: 3, disc: 2 }
      ]
    };
  };
  /* CJK long text: five paragraphs with real newlines, 696 chars (> 500). */
  var cjk = '这张专辑诞生于一个潮湿的南方雨季，录音棚的窗外整夜下着雨。制作人和乐队把排练室搬到了旧码头边上的一间仓库里，木吉他的共鸣被水泥墙一遍遍放大，许多歌曲的雏形就来自那些凌晨三点的即兴。' +
    '\\n\\n在混音阶段，他们刻意保留了磁带噪声与磁带机启动时的轻微抖动，让整张唱片听起来像是一卷被反复播放的旧磁带。人声被放得很近，呼吸、翻页和椅子挪动的声音都没有被剪掉，反而成为编曲的一部分。' +
    '\\n\\n最后一首歌录完的那个清晨，雨停了。制作人关掉台灯，说这张唱片就应该在雨停之前结束。于是母带处理只做了最轻的压缩，留给听众一个没有被修饰过的结尾，像是一封没有写完的信。' +
    '\\n\\n多年以后，乐队成员在采访里回忆说，那段时间他们几乎每天都在听同一批磁带，从六十年代的民谣到九十年代的海岸摇滚，试图找到一种既温暖又疏离的声音。这张专辑就是那次寻找的结果，也是他们第一次真正为自己录音。' +
    '\\n\\n发行之后，乐队带着这批歌曲走过十二座城市。每到一个地方，他们都会在演出结束后回到酒店，把当晚的现场录音拷进随身听，第二天早上在车上重听。有些编曲因此被悄悄改写，副歌的吉他从扫弦变成了分解和弦，鼓点也慢了下来。巡演的最后一站回到最初那间仓库，观众只有几十个人，屋顶漏下的雨水落在一只铁皮桶里，正好为最后一首歌打拍子。散场以后，鼓手把那只铁皮桶留在了仓库门口，说下次回来还要用它当节拍器。如今再去那间仓库，墙上还贴着当年的录音时间表，铅笔写的字迹已经模糊，但每一首歌旁边的勾都还在，像是一份被时间轻轻擦过的清单，提醒着每一个推门进来的人，这里曾经有过许多个不眠的夜晚。';
  /* English long text: words + URL token + paragraphs (> 500 chars). */
  var english = 'The record began as a set of voice memos recorded on a phone during a long drive along the coast. Most of the songs were written in motel rooms at night, with a borrowed acoustic guitar and a cassette deck that would not stop humming. ' + '\\n\\n' +
    'When the band finally reached the studio, they decided to keep the hiss, the wrong notes and the small laughter between takes. The result feels less like a polished statement and more like a postcard from the road. ' +
    'You can read the original release notes at https://echos.example.org/records/liner-notes/2020/coastline-sessions?ref=liners and in the printed booklet. ' +
    '\\n\\nThe second half of the album was assembled from late-night jams. The producer printed every take to tape first, then chose the ones that felt most alive. Nothing was tuned; almost nothing was cut. ' +
    'For the closing track they left the room microphones open while the band packed up, capturing the creak of the door, the rain outside and a final chord that nobody remembers playing.';
  var short = '这是一段很短的专辑介绍。\\n第二行保留换行。';
  window.__probeFold = {
    cjk: cjk, english: english, short: short,
    exact500: Array(501).join('甲'), exact501: Array(502).join('甲'), empty: '',
    fullText: '',
    open: function (desc, name) {
      window.__probeFold.fullText = desc;
      window.EchosExtras.openLiner(make(desc, name));
    },
    close: function () { window.EchosExtras.closeLiner(); },
    scrollToMore: function (frac) {
      var scroll = document.getElementById('linerScroll');
      var more = document.querySelector('.liner-more');
      if (!scroll || !more) return null;
      var sr = scroll.getBoundingClientRect(), mr = more.getBoundingClientRect();
      var target = scroll.scrollTop + (mr.top - sr.top) - sr.height * (frac == null ? 0.5 : frac);
      scroll.scrollTop = Math.max(0, Math.round(target));
      return scroll.scrollTop;
    },
    state: function () {
      var body = document.getElementById('linerBody');
      var more = document.querySelector('.liner-more');
      var dots = document.querySelector('.liner-ellipsis');
      var scroll = document.getElementById('linerScroll');
      var layer = document.getElementById('linerLayer');
      var tracks = document.getElementById('linerTracksWrap');
      var title = document.getElementById('linerTitle');
      var empty = document.getElementById('linerEmpty');
      var text = body ? body.textContent : '';
      var br = body ? body.getBoundingClientRect() : null;
      var sr = scroll ? scroll.getBoundingClientRect() : null;
      var mr = more ? more.getBoundingClientRect() : null;
      var er = dots ? dots.getBoundingClientRect() : null;
      var tr = tracks ? tracks.getBoundingClientRect() : null;
      var tir = title ? title.getBoundingClientRect() : null;
      var prefix = body && body.firstChild && body.firstChild.nodeType === 3 ? body.firstChild.nodeValue : '';
      var scs = scroll ? getComputedStyle(scroll) : null;
      return {
        open: !!(layer && !layer.hidden && layer.classList.contains('is-open')),
        hasMore: !!more,
        moreText: more ? more.textContent : '',
        hasEllipsis: !!dots,
        oldFold: !!document.getElementById('linerFold') || !!document.querySelector('.liner-fold') || !!document.querySelector('.liner-story-head'),
        text: text,
        prefixLen: Array.from(prefix).length,
        textLen: Array.from(text).length,
        newlines: (text.match(/\\n/g) || []).length,
        endsEllipsis: text.indexOf('…') !== -1,
        bodyH: br ? Math.round(br.height * 10) / 10 : null,
        bodyTop: br ? Math.round(br.top * 10) / 10 : null,
        bodyHidden: body ? body.hidden : null,
        inlineH: body ? body.style.height : '',
        inlineTrans: body ? body.style.transition : '',
        inlineOverflow: body ? body.style.overflow : '',
        scrollTop: scroll ? scroll.scrollTop : null,
        scrollH: scroll ? scroll.scrollHeight : null,
        scrollCH: scroll ? scroll.clientHeight : null,
        scrollW: scroll ? scroll.scrollWidth : null,
        scrollCW: scroll ? scroll.clientWidth : null,
        scrollAnchorInline: scroll ? scroll.style.overflowAnchor : '',
        trackTop: tr ? Math.round(tr.top * 10) / 10 : null,
        titleTop: tir ? Math.round(tir.top * 10) / 10 : null,
        moreBox: mr ? { l: Math.round(mr.left), t: Math.round(mr.top), r: Math.round(mr.right), b: Math.round(mr.bottom), h: Math.round(mr.height) } : null,
        ellBox: er ? { l: Math.round(er.left), t: Math.round(er.top), r: Math.round(er.right), b: Math.round(er.bottom) } : null,
        bodyBox: br ? { l: Math.round(br.left), t: Math.round(br.top), r: Math.round(br.right), b: Math.round(br.bottom) } : null,
        scrollBox: sr ? { t: Math.round(sr.top), b: Math.round(sr.bottom) } : null,
        revealCount: body ? body.querySelectorAll('.liner-reveal').length : 0,
        moreBeforeEllipsis: !!(mr && er && mr.left >= er.left),
        activeId: document.activeElement ? (document.activeElement.id || document.activeElement.tagName) : '',
        emptyHidden: empty ? empty.hidden : null,
        docW: document.documentElement.scrollWidth,
        docCW: document.documentElement.clientWidth
      };
    }
  };
  window.__runTimeline = function (ms) {
    var scroll = document.getElementById('linerScroll');
    var body = document.getElementById('linerBody');
    var tracks = document.getElementById('linerTracksWrap');
    var title = document.getElementById('linerTitle');
    var more = document.querySelector('.liner-more');
    var dots = document.querySelector('.liner-ellipsis');
    var samples = [];
    var t0 = performance.now();
    if (more) more.click();
    return new Promise(function (resolve) {
      function tick() {
        var now = performance.now() - t0;
        var first = document.querySelector('.liner-reveal');
        samples.push({
          t: Math.round(now),
          scrollTop: scroll.scrollTop,
          bodyTop: Math.round(body.getBoundingClientRect().top * 10) / 10,
          bodyH: Math.round(body.getBoundingClientRect().height * 10) / 10,
          trackTop: Math.round(tracks.getBoundingClientRect().top * 10) / 10,
          titleTop: Math.round(title.getBoundingClientRect().top * 10) / 10,
          moreConnected: !!(more && more.isConnected),
          moreOpacity: more && more.isConnected ? Number(getComputedStyle(more).opacity) : null,
          ellConnected: !!(dots && dots.isConnected),
          chunks: document.querySelectorAll('.liner-reveal').length,
          firstOpacity: first ? Number(getComputedStyle(first).opacity) : null
        });
        if (now < ms) requestAnimationFrame(tick);
        else resolve(samples);
      }
      requestAnimationFrame(tick);
    });
  };
  return true;
})()`);

async function openAlbum(kind, name, opts) {
  await evaluate(`(function(){
    var f = window.__probeFold;
    var desc = f.${kind};
    if (window.EchosExtras.readerOpen) window.EchosExtras.closeLiner();
    return new Promise(function(r){ setTimeout(function(){ f.open(desc, ${JSON.stringify(name)}); setTimeout(r, 760); }, 80); });
  })()`);
  await evaluate('document.fonts && document.fonts.ready ? document.fonts.ready.then(function(){return true;}) : true');
  if (opts && opts.scrollToMore) {
    await evaluate(`window.__probeFold.scrollToMore(${opts.frac == null ? 0.5 : opts.frac})`);
    await sleep(120);
  }
}
async function closeAlbum() {
  await evaluate('(function(){ window.EchosExtras.closeLiner(); return new Promise(function(r){ setTimeout(r, 560); }); })()');
}
const st = () => evaluate('window.__probeFold.state()');

/* ---------------------------------------------------------- 1 · short ---- */
await openAlbum('short', 'Short Notes');
let s = await st();
check(s.open && s.bodyHidden === false, 'short: liner opens with body visible');
check(s.hasMore === false && s.hasEllipsis === false && s.oldFold === false, 'short: no 显示更多 / no ellipsis / no old fold UI');
check(s.text === '这是一段很短的专辑介绍。\n第二行保留换行。' && s.newlines === 1, 'short: full text shown, newline kept', 'len=' + s.textLen);
await shot('liner-more-short');
await closeAlbum();

/* ------------------------------------------------------ 2 · 500 bound ---- */
await openAlbum('exact500', 'Exactly 500');
s = await st();
check(s.hasMore === false && s.text === '甲'.repeat(500), 'threshold: exactly 500 chars — no 显示更多, full text', 'len=' + s.textLen);
await closeAlbum();
await openAlbum('exact501', 'Just Over');
s = await st();
check(s.hasMore === true && s.moreText === '显示更多' && s.hasEllipsis === true, 'threshold: 501 chars — ends with … + 显示更多');
check(s.prefixLen === 500 && s.moreBeforeEllipsis === true, 'threshold: prefix is 500 chars, ellipsis before 显示更多', 'prefix=' + s.prefixLen);
check(s.moreBox && s.bodyBox && s.moreBox.t >= s.bodyBox.t - 2 && s.moreBox.b <= s.bodyBox.b + 1, 'threshold: 显示更多 is inline at the end of the body', JSON.stringify({ more: s.moreBox, body: s.bodyBox }));
/* click → full 501 chars, no more button, cannot fold again */
await evaluate("document.querySelector('.liner-more').click(); true");
await sleep(760);
s = await st();
check(s.text === '甲'.repeat(501) && s.hasMore === false && s.hasEllipsis === false, 'threshold: click expands to the full 501 chars, control gone', 'len=' + s.textLen);
check(s.inlineH === '' && s.inlineTrans === '' && s.inlineOverflow === '' && s.scrollAnchorInline === '', 'threshold: inline animation styles / anchor override cleaned up', JSON.stringify({ h: s.inlineH, a: s.scrollAnchorInline }));
await evaluate("document.getElementById('linerBody').click(); true");
await sleep(300);
s = await st();
check(s.text === '甲'.repeat(501) && s.hasMore === false, 'threshold: no way to fold again after expanding');
await closeAlbum();
await openAlbum('exact501', 'Just Over Again');
s = await st();
check(s.hasMore === true && s.hasEllipsis === true && s.revealCount === 0 && s.prefixLen === 500, 'reopen: folded state restored (显示更多 back, no reveal chunks)', 'hasMore=' + s.hasMore + ' reveal=' + s.revealCount);
await closeAlbum();

/* --------------------------------------------------------- 3 · CJK ------- */
await openAlbum('cjk', 'CJK Long Liner', { scrollToMore: true, frac: 0.48 });
s = await st();
const cjkBefore = s;
check(s.open && s.hasMore === true && s.moreText === '显示更多' && s.hasEllipsis === true && s.oldFold === false, 'cjk: folded by default with … + 显示更多');
check(s.prefixLen > 440 && s.prefixLen <= 500 && s.newlines >= 3, 'cjk: folded prefix ≈ 500 chars (word-safe) with paragraph newlines kept', 'prefix=' + s.prefixLen + ' nl=' + s.newlines);
check(s.moreBox && s.moreBox.t > s.scrollBox.t && s.moreBox.b < s.scrollBox.b, 'cjk: 显示更多 is inside the viewport before clicking', JSON.stringify({ more: s.moreBox, scroll: s.scrollBox }));
check(s.scrollTop > 0, 'cjk: scrolled reading position before click', 'top=' + s.scrollTop);
const cjkFoldedH = s.bodyH;
const cjkFoldedTracks = s.trackTop;
await shot('liner-more-folded');

/* click and sample frames of the reveal: fade, chunk opacity, height, track list,
   scroll and the position of the content at the top of the viewport */
const timeline = await evaluate('window.__runTimeline(950)');
await sleep(120);
s = await st();
const cjkAfter = s;
const t0 = timeline[0];
const fadeMid = timeline.filter((x) => x.moreConnected && x.moreOpacity !== null && x.moreOpacity > 0.01 && x.moreOpacity < 0.99);
const fadeEll = timeline.filter((x) => x.ellConnected === false);
const goneBy = timeline.find((x) => x.moreConnected === false && x.ellConnected === false);
check(fadeMid.length >= 1, 'cjk click: 显示更多 fades out (intermediate opacity observed)', 'samples=' + fadeMid.map((x) => x.t + ':' + x.moreOpacity).join(','));
check(goneBy && goneBy.t < 420 && goneBy.chunks > 0, 'cjk click: ellipsis + button removed early, reveal chunks present', 'gone at ' + (goneBy ? goneBy.t : 'never') + 'ms, chunks=' + (goneBy ? goneBy.chunks : 0));
const revealFirst = timeline.filter((x) => x.firstOpacity !== null && x.firstOpacity > 0.01 && x.firstOpacity < 0.99);
check(revealFirst.length >= 1, 'cjk click: first revealed chunk fades in (intermediate opacity observed)', 'first=' + (timeline.find((x) => x.firstOpacity !== null) ? timeline.find((x) => x.firstOpacity !== null).firstOpacity : 'n/a'));
const bodySamples = timeline.map((x) => x.bodyH);
const bodyMin = Math.min.apply(null, bodySamples);
const bodyMax = Math.max.apply(null, bodySamples);
check(bodyMax > cjkFoldedH + 30, 'cjk click: paragraph grows to the full text height', cjkFoldedH + ' -> ' + bodyMax);
const bodyMid = bodySamples.filter((h) => h > cjkFoldedH + 1 && h < bodyMax - 1);
check(bodyMid.length >= 2, 'cjk click: paragraph height animates (intermediate frames observed)', 'mid frames=' + bodyMid.length + ' samples=' + bodyMid.slice(0, 6).join(','));
check(s.bodyH > cjkFoldedH + 30, 'cjk expanded: body height is the full text height', cjkFoldedH + ' -> ' + s.bodyH);

/* track list slides down smoothly */
const trackSamples = timeline.map((x) => x.trackTop);
const trackMid = trackSamples.filter((h) => h > cjkFoldedTracks + 1 && h < trackSamples[trackSamples.length - 1] - 1);
const trackMono = trackSamples.every((v, i) => i === 0 || v >= trackSamples[i - 1] - 0.3);
check(cjkAfter.trackTop > cjkFoldedTracks + 20, 'cjk expanded: track list moved down to make room', cjkFoldedTracks + ' -> ' + cjkAfter.trackTop);
check(trackMid.length >= 2 && trackMono, 'cjk click: track list slides down smoothly (intermediate, monotonic frames)', 'mid frames=' + trackMid.length + ' samples=' + trackMid.slice(0, 6).join(','));

/* scroll anchoring: the reading position and the content at the viewport top
   must not jump at any sampled frame */
const scrollDrift = timeline.filter((x) => Math.abs(x.scrollTop - cjkBefore.scrollTop) > 1);
const titleDrift = timeline.filter((x) => Math.abs(x.titleTop - cjkBefore.titleTop) > 0.75);
const bodyTopDrift = timeline.filter((x) => Math.abs(x.bodyTop - cjkBefore.bodyTop) > 0.75);
check(scrollDrift.length === 0, 'cjk click: scrollTop anchored throughout (no scroll jump)', 'before=' + cjkBefore.scrollTop + ' drifted=' + scrollDrift.map((x) => x.t + ':' + x.scrollTop).join(','));
check(titleDrift.length === 0 && bodyTopDrift.length === 0, 'cjk click: content above the reveal point stays at the same viewport position', 'title ' + cjkBefore.titleTop + '->' + titleDrift.map((x) => x.titleTop).join(',') + ' body ' + cjkBefore.bodyTop + '->' + bodyTopDrift.map((x) => x.bodyTop).join(','));
check(Math.abs(cjkAfter.scrollTop - cjkBefore.scrollTop) <= 1, 'cjk expanded: scroll position kept after animation', 'before=' + cjkBefore.scrollTop + ' after=' + cjkAfter.scrollTop);
check(s.inlineH === '' && s.inlineTrans === '' && s.inlineOverflow === '' && s.scrollAnchorInline === '', 'cjk expanded: inline height/transition/overflow + overflow-anchor restored', JSON.stringify({ h: s.inlineH, a: s.scrollAnchorInline }));
check(s.scrollTop === cjkAfter.scrollTop, 'cjk expanded: position remains stable after settle');

const cjkFull = await evaluate("document.getElementById('linerBody').textContent === window.__probeFold.fullText");
check(cjkFull === true && s.newlines === 8, 'cjk expanded: full text restored exactly (8 newlines kept)', 'len=' + s.textLen + ' nl=' + s.newlines);
check(s.hasMore === false && s.hasEllipsis === false && s.revealCount > 0, 'cjk expanded: 显示更多 / ellipsis gone, reveal chunks in place', 'chunks=' + s.revealCount);
check(s.activeId === 'linerScroll', 'cjk expanded: keyboard focus continues from the reader', 'active=' + s.activeId);
await shot('liner-more-expanded');
/* no collapse: clicking the body (or anywhere) must not re-fold */
await evaluate("document.getElementById('linerBody').click(); true");
await sleep(320);
s = await st();
check(s.hasMore === false && s.hasEllipsis === false && s.textLen > 600, 'cjk expanded: cannot collapse again — no control appears', 'len=' + s.textLen);
await closeAlbum();
await openAlbum('cjk', 'CJK Long Liner');
s = await st();
check(s.hasMore === true && s.hasEllipsis === true && s.revealCount === 0 && Math.abs(s.bodyH - cjkFoldedH) < 3, 'reopen: folded state restored (显示更多 back, same folded height)', 'h=' + s.bodyH + ' vs ' + cjkFoldedH + ' hasMore=' + s.hasMore + ' reveal=' + s.revealCount);
await closeAlbum();

/* ------------------------------------------------------ 4 · English ------ */
await openAlbum('english', 'English Long Liner', { scrollToMore: true, frac: 0.5 });
s = await st();
const enBefore = s;
const wordCut = await evaluate(`(function(){
  var body = document.getElementById('linerBody');
  var prefix = body.firstChild && body.firstChild.nodeType === 3 ? body.firstChild.nodeValue : '';
  var shownChars = Array.from(prefix);
  var fullChars = Array.from(window.__probeFold.fullText);
  var before = shownChars[shownChars.length - 1] || '';
  var after = fullChars[shownChars.length] || '';
  var alnum = /[A-Za-z0-9\\u00C0-\\u024F']/;
  return { before: before, after: after, cutsWord: alnum.test(before) && alnum.test(after), newlines: (prefix.match(/\\n/g) || []).length, prefixLen: shownChars.length };
})()`);
check(s.hasMore === true && s.moreText === '显示更多' && s.hasEllipsis === true, 'english: folded with … + 显示更多');
check(wordCut.cutsWord === false, 'english: does not cut a Latin word in half', 'before="' + wordCut.before + '" after="' + wordCut.after + '"');
check(wordCut.newlines >= 1, 'english: paragraph newlines kept while folded', 'nl=' + wordCut.newlines);
await shot('liner-more-english-folded');
const enTimeline = await evaluate('window.__runTimeline(950)');
await sleep(120);
s = await st();
const enFull = await evaluate("document.getElementById('linerBody').textContent === window.__probeFold.fullText");
const enDrift = enTimeline.filter((x) => Math.abs(x.scrollTop - enBefore.scrollTop) > 1);
const enTrackMoved = enTimeline[enTimeline.length - 1].trackTop > enBefore.trackTop + 20;
check(enFull === true && s.hasMore === false && s.hasEllipsis === false, 'english: click expands to the full text exactly, control gone', 'len=' + s.textLen);
check(enDrift.length === 0, 'english: scrollTop anchored throughout', 'before=' + enBefore.scrollTop + ' drift=' + enDrift.map((x) => x.t + ':' + x.scrollTop).join(','));
check(enTrackMoved, 'english: track list moved down', enBefore.trackTop + ' -> ' + enTimeline[enTimeline.length - 1].trackTop);
await closeAlbum();

/* ------------------------------------------------------- 5 · empty ------- */
await openAlbum('empty', 'Empty Liner');
s = await st();
check(s.hasMore === false && s.bodyHidden === true && s.emptyHidden === false, 'empty: no 显示更多, body hidden, fallback facts shown', 'btn=' + s.hasMore);
await closeAlbum();

/* ------------------------------------------------------ 6 · mobile ------- */
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await sleep(250);
await openAlbum('cjk', 'CJK Mobile', { scrollToMore: true, frac: 0.5 });
s = await st();
const mBefore = s;
check(s.hasMore === true && s.hasEllipsis === true, 'mobile: folded with … + 显示更多');
check(s.scrollW <= s.scrollCW + 1 && s.docW <= s.docCW, 'mobile folded: no horizontal overflow', 'scroll ' + s.scrollW + '/' + s.scrollCW + ' doc ' + s.docW + '/' + s.docCW);
check(s.moreBox && s.moreBox.t > s.scrollBox.t && s.moreBox.b < s.scrollBox.b, 'mobile: 显示更多 visible inside the scroll viewport', JSON.stringify({ more: s.moreBox, scroll: s.scrollBox }));
await shot('liner-more-mobile-folded');
const mTimeline = await evaluate('window.__runTimeline(950)');
await sleep(120);
s = await st();
const mDrift = mTimeline.filter((x) => Math.abs(x.scrollTop - mBefore.scrollTop) > 1);
const mTrackMoved = mTimeline[mTimeline.length - 1].trackTop > mBefore.trackTop + 20;
const mTrackMid = mTimeline.filter((x) => x.trackTop > mBefore.trackTop + 1 && x.trackTop < mTimeline[mTimeline.length - 1].trackTop - 1);
const mBodyMid = mTimeline.filter((x) => x.bodyH > mBefore.bodyH + 1 && x.bodyH < mTimeline[mTimeline.length - 1].bodyH - 1);
check(s.hasMore === false && s.hasEllipsis === false && s.textLen > 600, 'mobile: click expands to the full text, control gone', 'len=' + s.textLen);
check(mDrift.length === 0 && Math.abs(s.scrollTop - mBefore.scrollTop) <= 1, 'mobile: scrollTop anchored throughout expansion', 'before=' + mBefore.scrollTop + ' after=' + s.scrollTop + ' drift=' + mDrift.map((x) => x.t + ':' + x.scrollTop).join(','));
check(mTrackMoved && mTrackMid.length >= 2, 'mobile: track list slides down smoothly', mBefore.trackTop + ' -> ' + mTimeline[mTimeline.length - 1].trackTop + ' midframes=' + mTrackMid.length);
check(mBodyMid.length >= 2, 'mobile: paragraph height animates', 'midframes=' + mBodyMid.length);
check(s.scrollW <= s.scrollCW + 1 && s.docW <= s.docCW, 'mobile expanded: no horizontal overflow', 'scroll ' + s.scrollW + '/' + s.scrollCW + ' doc ' + s.docW + '/' + s.docCW);
await shot('liner-more-mobile-expanded');
await closeAlbum();

/* ------------------------------------------------- 7 · reduced motion ---- */
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
await sleep(200);
await openAlbum('cjk', 'CJK Reduced', { scrollToMore: true, frac: 0.5 });
s = await st();
const rBefore = s;
const reduced = await evaluate(`(function(){
  var before = window.__probeFold.state();
  var more = document.querySelector('.liner-more');
  more.click();
  var body = document.getElementById('linerBody');
  var scroll = document.getElementById('linerScroll');
  var chunk = document.querySelector('.liner-reveal');
  var dots = document.querySelector('.liner-ellipsis');
  return {
    before: before,
    after: window.__probeFold.state(),
    full: body.textContent === window.__probeFold.fullText,
    hasMore: !!document.querySelector('.liner-more'),
    hasEllipsis: !!dots,
    chunkAnim: chunk ? getComputedStyle(chunk).animationName : 'no-chunk',
    scrollTop: scroll.scrollTop
  };
})()`);
check(reduced.full === true && reduced.hasMore === false && reduced.hasEllipsis === false, 'reduced motion: click reveals the full text immediately, control gone', 'full=' + reduced.full + ' more=' + reduced.hasMore);
check(reduced.chunkAnim === 'none', 'reduced motion: reveal chunk animation disabled', 'animationName=' + reduced.chunkAnim);
check(reduced.after.inlineH === '' && reduced.after.inlineTrans === '' && reduced.after.inlineOverflow === '' && reduced.after.scrollAnchorInline === '', 'reduced motion: no inline height animation / anchor override', JSON.stringify({ h: reduced.after.inlineH, a: reduced.after.scrollAnchorInline }));
check(Math.abs(reduced.scrollTop - rBefore.scrollTop) <= 1, 'reduced motion: scroll position kept', 'before=' + rBefore.scrollTop + ' after=' + reduced.scrollTop);
const reducedBodyMid = rBefore.bodyH ? reduced.after.bodyH : 0;
check(reducedBodyMid > rBefore.bodyH + 30, 'reduced motion: height jumps straight to the full text height', rBefore.bodyH + ' -> ' + reduced.after.bodyH);
await sleep(180);
s = await st();
check(s.textLen > 600 && s.hasMore === false && s.scrollW <= s.scrollCW + 1, 'reduced motion: stable after 180ms, no overflow', 'len=' + s.textLen);
await shot('liner-more-reduced');
await send('Emulation.setEmulatedMedia', { features: [] });
await closeAlbum();

writeFileSync(join(SHOTS, 'liner-more-report.json'), JSON.stringify({ failures, results }, null, 2));
console.log('\n' + (failures ? 'FAILURES: ' + failures : 'ALL CHECKS PASSED') + ' (' + results.length + ' checks)');
console.log('report: ' + join(SHOTS, 'liner-more-report.json'));
/* CDP_EXTERNAL=1: the probe attached to a shared agent browser; close only the
   tab it was pointed at (the caller opened that tab) and never the browser. */
if (process.env.CDP_EXTERNAL === '1') { try { await send('Page.close'); } catch (err) { /* ignore */ } }
else { try { await send('Browser.close'); } catch (err) { /* ignore */ } }
process.exit(failures ? 1 : 0);

