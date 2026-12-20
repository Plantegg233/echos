/* v1.1.2 batch7 polish — live probe for the liner-notes long-story reveal
 * (m10592-6 + batch6 m09894-8 regressions).
 *
 * Covers:
 *  - fold threshold read from the live tunables (EchosExtras.linerFoldChars /
 *    linerFoldMin → effective limit = max(chars, min)); boundary at limit and
 *    limit+1;
 *  - a full-length story (> 600 chars) and an emoji/surrogate-at-cut story:
 *    "显示更多" reveals ALL stored text, leaves no ellipsis behind, does not
 *    append one, and keeps real "……" from the original text;
 *  - batch6 behaviour: fade of "… 显示更多", top-to-bottom reveal chunks,
 *    animated paragraph height, smooth slide-down of the track list, scroll
 *    anchoring, one-way (no re-fold), reopen reset, short/empty, mobile width,
 *    prefers-reduced-motion;
 *  - English prefix word boundary and expanded chunk boundaries (a Latin word is
 *    never split across lines at a chunk edge).
 *
 * Uses the shared ego-lite browser through tools/batch6-cdp.mjs (opens its own
 * background window; existing tabs are untouched).
 *   APP_URL=http://127.0.0.1:4185/index.html node echos/tools/polish-liner-full-probe.mjs
 * Env: APP_URL (default http://127.0.0.1:4185/index.html),
 *      SHOT_DIR (default E:\DSH\Workspace\ART\.tmp-frames).
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openPage, sleep } from './batch6-cdp.mjs';

const APP = process.env.APP_URL || 'http://127.0.0.1:4185/index.html';
const SHOTS = process.env.SHOT_DIR || 'E:\\DSH\\Workspace\\ART\\.tmp-frames';
mkdirSync(SHOTS, { recursive: true });

let failures = 0;
const results = [];
function check(cond, label, detail) {
  results.push({ ok: !!cond, label, detail: detail === undefined ? '' : String(detail) });
  if (!cond) failures++;
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (detail !== undefined && detail !== '' ? '  [' + detail + ']' : ''));
}

const c = await openPage(APP, { width: 1440, height: 960 });
const send = (method, params) => c.send(method, params || {});
const evaluate = (expression) => c.evaluate(expression);
async function shot(name) {
  const file = join(SHOTS, name + '.png');
  await c.shot(file);
  console.log('SHOT ' + file);
}

for (let i = 0; i < 200; i++) {
  try { if (await evaluate("!!(window.EchosExtras && window.Echos && document.querySelectorAll('.slot').length)")) break; } catch (err) { /* loading */ }
  await sleep(150);
}
await evaluate('document.fonts && document.fonts.ready ? document.fonts.ready.then(function(){return true;}) : true');

/* ------------------------------------------------------------- fixtures ---- */
const foldTun = await evaluate("({ chars: window.EchosExtras.linerFoldChars, min: window.EchosExtras.linerFoldMin })");
const FOLD_CHARS = Number(foldTun && foldTun.chars) || 650;
const FOLD_MIN = Number(foldTun && foldTun.min) || 0;
const FOLD_LIMIT = Math.max(FOLD_CHARS, FOLD_MIN);
console.log('fold tunables: chars=' + FOLD_CHARS + ' min=' + FOLD_MIN + ' → fold only when length > ' + FOLD_LIMIT);
check(FOLD_CHARS === 650 && FOLD_LIMIT === 650, 'tunables: default preview/fold point is 650 (m10699: 默认650字)', 'LINER_FOLD_CHARS=' + FOLD_CHARS + ', LINER_FOLD_MIN=' + FOLD_MIN + ', effective=' + FOLD_LIMIT);

const CJK = '这张专辑诞生于一个潮湿的南方雨季，录音棚的窗外整夜下着雨。制作人和乐队把排练室搬到了旧码头边上的一间仓库里，木吉他的共鸣被水泥墙一遍遍放大，许多歌曲的雏形就来自那些凌晨三点的即兴。\n\n' +
  '在混音阶段，他们刻意保留了磁带噪声与磁带机启动时的轻微抖动，让整张唱片听起来像是一卷被反复播放的旧磁带。人声被放得很近，呼吸、翻页和椅子挪动的声音都没有被剪掉，反而成为编曲的一部分。\n\n' +
  '最后一首歌录完的那个清晨，雨停了。制作人关掉台灯，说这张唱片就应该在雨停之前结束。于是母带处理只做了最轻的压缩，留给听众一个没有被修饰过的结尾，像是一封没有写完的信。\n\n' +
  '多年以后，乐队成员在采访里回忆说，那段时间他们几乎每天都在听同一批磁带，从六十年代的民谣到九十年代的海岸摇滚，试图找到一种既温暖又疏离的声音。这张专辑就是那次寻找的结果，也是他们第一次真正为自己录音。\n\n' +
  '发行之后，乐队带着这批歌曲走过十二座城市。每到一个地方，他们都会在演出结束后回到酒店，把当晚的现场录音拷进随身听，第二天早上在车上重听。有些编曲因此被悄悄改写，副歌的吉他从扫弦变成了分解和弦，鼓点也慢了下来。巡演的最后一站回到最初那间仓库，观众只有几十个人，屋顶漏下的雨水落在一只铁皮桶里，正好为最后一首歌打拍子。散场以后，鼓手把那只铁皮桶留在了仓库门口，说下次回来还要用它当节拍器。如今再去那间仓库，墙上还贴着当年的录音时间表，铅笔写的字迹已经模糊，但每一首歌旁边的勾都还在，像是一份被时间轻轻擦过的清单，提醒着每一个推门进来的人，这里曾经有过许多个不眠的夜晚。\n\n' +
  '又过了几年，那张唱片在二手店里被一次次转手，封套的边缘磨得发白，内页上也多了几行陌生人的铅笔字。有人在某个安静的下午把它放进唱机，跟着从头到尾听了一遍，然后在最后一页的空白处写下：谢谢你把它留在这里。也有人说，第一次听它是在长途夜班车上，窗外的路灯一盏盏退后，那些被保留下来的杂音，恰好盖住了发动机的轰鸣。后来，这段文字被乐队成员在巡演途中读到，他们只是笑了笑，没有擦掉它，说这张唱片本来就不只属于写下它的人。';
const ENGLISH = 'The record began as a set of voice memos recorded on a phone during a long drive along the coast. Most of the songs were written in motel rooms at night, with a borrowed acoustic guitar and a cassette deck that would not stop humming. \n\n' +
  'When the band finally reached the studio, they decided to keep the hiss, the wrong notes and the small laughter between takes. The result feels less like a polished statement and more like a postcard from the road. ' +
  'You can read the original release notes at https://echos.example.org/records/liner-notes/2020/coastline-sessions?ref=liners and in the printed booklet. \n\n' +
  'The second half of the album was assembled from late-night jams. The producer printed every take to tape first, then chose the ones that felt most alive. Nothing was tuned; almost nothing was cut. ' +
  'For the closing track they left the room microphones open while the band packed up, capturing the creak of the door, the rain outside and a final chord that nobody remembers playing.';
const SHORT = '这是一段很短的专辑介绍。\n第二行保留换行。';
/* Full-length story: ~1.3k characters, several paragraphs, a long URL and a
   real "……" in the body.  It must NOT end with an ellipsis. */
const LONG_STORY = [
  '这张专辑的完整故事从一次深夜的排练开始。' + '乐手们把每一段即兴都录在旧磁带上，那些没被剪掉的呼吸声后来成了开场曲的一部分。'.repeat(30),
  '你可以在巡演手记里读到全部记录：https://echos.example.org/notes/full-story/2024/complete-liner-notes-with-a-very-long-path?ref=liner&season=winter 以及随附的印刷册子。',
  '最后一段保留了所有参与者写下的句子……包括那些看似无关紧要的停顿与笑声，它们一起构成了这张唱片的完整记忆，直到最后一个句号落下。'
].join('\n\n');
const EMOJI = '甲'.repeat(Math.max(2, FOLD_CHARS - 2)) + '😀🎵🌙✨' + '乙'.repeat(220);
const BOUND_UNDER = '甲'.repeat(FOLD_LIMIT);
const BOUND_OVER = '甲'.repeat(FOLD_LIMIT + 1);
console.log('fixtures: long=' + Array.from(LONG_STORY).length + ' chars, emoji=' + Array.from(EMOJI).length + ', boundary=' + FOLD_LIMIT + '/' + (FOLD_LIMIT + 1));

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
  window.__probeFold = {
    short: ${JSON.stringify(SHORT)},
    cjk: ${JSON.stringify(CJK)},
    english: ${JSON.stringify(ENGLISH)},
    long: ${JSON.stringify(LONG_STORY)},
    emoji: ${JSON.stringify(EMOJI)},
    boundaryUnder: ${JSON.stringify(BOUND_UNDER)},
    boundaryOver: ${JSON.stringify(BOUND_OVER)},
    empty: '',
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
      var full = window.__probeFold.fullText || '';
      return {
        open: !!(layer && !layer.hidden && layer.classList.contains('is-open')),
        hasMore: !!more,
        moreText: more ? more.textContent : '',
        hasEllipsis: !!dots,
        oldFold: !!document.getElementById('linerFold') || !!document.querySelector('.liner-fold') || !!document.querySelector('.liner-story-head'),
        text: text,
        fullText: full,
        textMatchesFull: text === full,
        fullLen: Array.from(full).length,
        fullTail: full.slice(-8),
        prefixLen: Array.from(prefix).length,
        textLen: Array.from(text).length,
        textTail: text.slice(-8),
        textHasEllipsisChar: text.indexOf('…') !== -1,
        textEndsEllipsis: /…\\s*$/.test(text),
        newlines: (text.match(/\\n/g) || []).length,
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
  /* Count visible line breaks that fall between two Latin word characters
     (i.e. a word torn in half at a chunk / span edge). */
  window.__midWordBreaks = function () {
    var body = document.getElementById('linerBody');
    var walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    var chars = [], rects = [], node;
    while ((node = walker.nextNode())) {
      for (var i = 0; i < node.nodeValue.length; i++) {
        var range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        var rect = range.getBoundingClientRect();
        chars.push(node.nodeValue.charAt(i));
        rects.push(rect);
      }
    }
    var alnum = /[A-Za-z0-9\\u00C0-\\u024F']/;
    var bad = 0, samples = [];
    for (var k = 1; k < chars.length; k++) {
      if (Math.abs(rects[k].top - rects[k - 1].top) > 3 && alnum.test(chars[k - 1]) && alnum.test(chars[k])) {
        bad++;
        if (samples.length < 5) samples.push(chars.slice(Math.max(0, k - 4), k + 4).join(''));
      }
    }
    return { bad: bad, samples: samples };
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
check(s.text === SHORT && s.textMatchesFull === true && s.newlines === 1, 'short: full text shown, newline kept', 'len=' + s.textLen);
await shot('liner-full-short');
await closeAlbum();

/* ----------------------------------------------------- 2 · threshold ----- */
await openAlbum('boundaryUnder', 'At Limit ' + FOLD_LIMIT);
s = await st();
check(s.hasMore === false && s.hasEllipsis === false && s.textMatchesFull === true, 'threshold: ' + FOLD_LIMIT + ' chars (== limit) — no 显示更多, full text', 'len=' + s.textLen + ' limit=' + FOLD_LIMIT);
await closeAlbum();
await openAlbum('boundaryOver', 'Over Limit ' + (FOLD_LIMIT + 1));
s = await st();
check(s.hasMore === true && s.moreText === '显示更多' && s.hasEllipsis === true, 'threshold: ' + (FOLD_LIMIT + 1) + ' chars (> limit) — ends with … + 显示更多');
check(s.prefixLen === FOLD_CHARS && s.moreBeforeEllipsis === true, 'threshold: folded prefix is LINER_FOLD_CHARS (' + FOLD_CHARS + '), ellipsis before 显示更多', 'prefix=' + s.prefixLen);
check(s.moreBox && s.bodyBox && s.moreBox.t >= s.bodyBox.t - 2 && s.moreBox.b <= s.bodyBox.b + 1, 'threshold: 显示更多 is inline at the end of the body', JSON.stringify({ more: s.moreBox, body: s.bodyBox }));
await evaluate("document.querySelector('.liner-more').click(); true");
await sleep(1050);
s = await st();
check(s.textMatchesFull === true && s.textLen === FOLD_LIMIT + 1 && s.hasMore === false && s.hasEllipsis === false, 'threshold: click expands to the full ' + (FOLD_LIMIT + 1) + ' chars, control gone', 'len=' + s.textLen);
check(s.inlineH === '' && s.inlineTrans === '' && s.inlineOverflow === '' && s.scrollAnchorInline === '', 'threshold: inline animation styles / anchor override cleaned up', JSON.stringify({ h: s.inlineH, a: s.scrollAnchorInline }));
await evaluate("document.getElementById('linerBody').click(); true");
await sleep(300);
s = await st();
check(s.textMatchesFull === true && s.hasMore === false, 'threshold: no way to fold again after expanding');
await closeAlbum();
await openAlbum('boundaryOver', 'Over Limit Again');
s = await st();
check(s.hasMore === true && s.hasEllipsis === true && s.revealCount === 0 && s.prefixLen === FOLD_CHARS, 'reopen: folded state restored (显示更多 back, no reveal chunks)', 'hasMore=' + s.hasMore + ' reveal=' + s.revealCount);
await closeAlbum();

/* --------------------------------------------------------- 3 · CJK ------- */
await openAlbum('cjk', 'CJK Long Liner', { scrollToMore: true, frac: 0.48 });
s = await st();
const cjkBefore = s;
check(s.open && s.hasMore === true && s.moreText === '显示更多' && s.hasEllipsis === true && s.oldFold === false, 'cjk: folded by default with … + 显示更多');
check(s.prefixLen === FOLD_CHARS && s.newlines >= 3, 'cjk: folded prefix is exactly ' + FOLD_CHARS + ' code points with paragraph newlines kept', 'prefix=' + s.prefixLen + ' nl=' + s.newlines);
check(s.moreBox && s.moreBox.t > s.scrollBox.t && s.moreBox.b < s.scrollBox.b, 'cjk: 显示更多 is inside the viewport before clicking', JSON.stringify({ more: s.moreBox, scroll: s.scrollBox }));
check(s.scrollTop > 0, 'cjk: scrolled reading position before click', 'top=' + s.scrollTop);
const cjkFoldedH = s.bodyH;
await shot('liner-full-folded');

const cjkTimeline = await evaluate('window.__runTimeline(1050)');
await sleep(120);
s = await st();
const cjkFade = cjkTimeline.filter((x) => x.moreOpacity != null && x.moreOpacity > 0.05 && x.moreOpacity < 0.95);
const cjkGoneAt = (cjkTimeline.find((x) => !x.moreConnected) || {}).t;
const cjkChunkFade = cjkTimeline.filter((x) => x.firstOpacity != null && x.firstOpacity > 0.02 && x.firstOpacity < 0.98);
const cjkHeightMid = cjkTimeline.filter((x) => x.bodyH > cjkFoldedH + 1 && x.bodyH < s.bodyH - 1);
check(cjkFade.length >= 3, 'cjk click: 显示更多 fades out (intermediate opacity observed)', 'samples=' + cjkFade.length + ' first=' + (cjkFade[0] && cjkFade[0].moreOpacity));
check(cjkGoneAt != null && cjkGoneAt < 420, 'cjk click: ellipsis + button removed early, reveal chunks present', 'gone at ' + cjkGoneAt + 'ms, chunks=' + s.revealCount);
check(cjkChunkFade.length >= 2, 'cjk click: first revealed chunk fades in (intermediate opacity observed)', 'samples=' + cjkChunkFade.length);
check(s.revealCount > 0 && s.hasMore === false && s.hasEllipsis === false, 'cjk click: ellipsis / 显示更多 gone, reveal chunks in place', 'chunks=' + s.revealCount);
check(s.textMatchesFull === true && s.textLen === s.fullLen, 'cjk: expanded text equals the full stored story exactly', 'len=' + s.textLen + '/' + s.fullLen + ' nl=' + s.newlines);
check(s.bodyH > cjkFoldedH + 30, 'cjk click: paragraph grows to the full text height', cjkFoldedH + ' -> ' + s.bodyH);
check(cjkHeightMid.length >= 2, 'cjk click: paragraph height animates (intermediate frames observed)', 'mid frames=' + cjkHeightMid.length);
check(Math.abs(s.bodyH - cjkFoldedH) > 30, 'cjk expanded: body height is the full text height', cjkFoldedH + ' -> ' + s.bodyH);
const cjkTrackMoved = cjkTimeline[cjkTimeline.length - 1].trackTop > cjkBefore.trackTop + 30;
const cjkTrackMid = cjkTimeline.filter((x) => x.trackTop > cjkBefore.trackTop + 1 && x.trackTop < cjkTimeline[cjkTimeline.length - 1].trackTop - 1);
const cjkTrackMono = cjkTimeline.every((x, i, arr) => i === 0 || x.trackTop >= arr[i - 1].trackTop - 0.6);
check(cjkTrackMoved, 'cjk expanded: track list moved down to make room', cjkBefore.trackTop + ' -> ' + cjkTimeline[cjkTimeline.length - 1].trackTop);
check(cjkTrackMid.length >= 2 && cjkTrackMono, 'cjk click: track list slides down smoothly (intermediate, monotonic frames)', 'mid frames=' + cjkTrackMid.length);
const cjkDrift = cjkTimeline.filter((x) => Math.abs(x.scrollTop - cjkBefore.scrollTop) > 1);
const cjkTitleDrift = cjkTimeline.filter((x) => Math.abs(x.titleTop - cjkBefore.titleTop) > 1);
const cjkBodyDrift = cjkTimeline.filter((x) => Math.abs(x.bodyTop - cjkBefore.bodyTop) > 1);
check(cjkDrift.length === 0 && Math.abs(s.scrollTop - cjkBefore.scrollTop) <= 1, 'cjk click: scrollTop anchored throughout (no scroll jump)', 'before=' + cjkBefore.scrollTop + ' after=' + s.scrollTop + ' drifted=' + cjkDrift.map((x) => x.t + ':' + x.scrollTop).join(','));
check(cjkTitleDrift.length === 0 && cjkBodyDrift.length === 0, 'cjk click: content above the reveal point stays at the same viewport position', 'title drift=' + cjkTitleDrift.length + ' body drift=' + cjkBodyDrift.length);
check(s.inlineH === '' && s.inlineTrans === '' && s.inlineOverflow === '' && s.scrollAnchorInline === '', 'cjk expanded: inline height/transition/overflow + overflow-anchor restored', JSON.stringify({ h: s.inlineH, a: s.scrollAnchorInline }));
check(s.activeId === 'linerScroll', 'cjk expanded: keyboard focus continues from the reader', 'active=' + s.activeId);
await sleep(300);
const cjkSettled = await st();
check(Math.abs(cjkSettled.scrollTop - cjkBefore.scrollTop) <= 1 && cjkSettled.textMatchesFull === true, 'cjk expanded: position remains stable after settle');
await shot('liner-full-expanded');

await evaluate("document.getElementById('linerBody').click(); true");
await sleep(320);
s = await st();
check(s.hasMore === false && s.hasEllipsis === false && s.textMatchesFull === true && s.textLen > 600, 'cjk expanded: cannot collapse again — no control appears', 'len=' + s.textLen);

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
  return { before: before, after: after, cutsWord: alnum.test(before) && alnum.test(after), isHead: shownChars.join('') === fullChars.slice(0, shownChars.length).join(''), newlines: (prefix.match(/\\n/g) || []).length, prefixLen: shownChars.length };
})()`);
check(s.hasMore === true && s.moreText === '显示更多' && s.hasEllipsis === true, 'english: folded with … + 显示更多');
check(wordCut.prefixLen === FOLD_CHARS && wordCut.isHead === true, 'english: preview is exactly ' + FOLD_CHARS + ' code points (no word-boundary backtracking shrinks it) and is the head of the story', 'prefix=' + wordCut.prefixLen + ' boundary="' + wordCut.before + '|' + wordCut.after + '" midWord=' + wordCut.cutsWord);
check(wordCut.newlines >= 1, 'english: paragraph newlines kept while folded', 'nl=' + wordCut.newlines);
check(s.fullTail.slice(-1) === '.', 'english fixture: full stored text ends with "." (no backend ellipsis in fixture)', 'tail=' + JSON.stringify(s.fullTail));
await shot('liner-full-english-folded');
const enTimeline = await evaluate('window.__runTimeline(1000)');
await sleep(120);
s = await st();
const enDrift = enTimeline.filter((x) => Math.abs(x.scrollTop - enBefore.scrollTop) > 1);
const enTrackMoved = enTimeline[enTimeline.length - 1].trackTop > enBefore.trackTop + 20;
const enMid = await evaluate('window.__midWordBreaks()');
check(s.textMatchesFull === true && s.hasMore === false && s.hasEllipsis === false, 'english: click expands to the full text exactly, control gone', 'len=' + s.textLen);
check(s.textEndsEllipsis === false, 'english: expanded text keeps its real closing punctuation (no fold ellipsis appended)', 'tail=' + JSON.stringify(s.textTail));
check(enDrift.length === 0, 'english: scrollTop anchored throughout', 'before=' + enBefore.scrollTop + ' drift=' + enDrift.map((x) => x.t + ':' + x.scrollTop).join(','));
check(enTrackMoved, 'english: track list moved down', enBefore.trackTop + ' -> ' + enTimeline[enTimeline.length - 1].trackTop);
check(enMid.bad === 0, 'english: expanded chunks never break a Latin word across lines', 'bad=' + enMid.bad + ' ' + enMid.samples.join(' | '));
check(s.scrollW <= s.scrollCW + 1 && s.docW <= s.docCW, 'english expanded: no horizontal overflow', 'scroll ' + s.scrollW + '/' + s.scrollCW + ' doc ' + s.docW + '/' + s.docCW);
await closeAlbum();

/* ------------------------------------------------- 5 · full story > 600 -- */
await openAlbum('long', 'Full Story', { scrollToMore: true, frac: 0.5 });
s = await st();
const longBefore = s;
check(longBefore.fullLen > 600 && longBefore.hasMore === true && longBefore.hasEllipsis === true, 'long: story > 600 chars folds with … + 显示更多', 'full=' + longBefore.fullLen + ' prefix=' + longBefore.prefixLen);
check(longBefore.prefixLen === FOLD_CHARS, 'long: folded preview is exactly ' + FOLD_CHARS + ' code points', 'prefix=' + longBefore.prefixLen);
await shot('liner-full-long-folded');
const longTimeline = await evaluate('window.__runTimeline(1500)');
await sleep(250);
s = await st();
const longDrift = longTimeline.filter((x) => Math.abs(x.scrollTop - longBefore.scrollTop) > 1);
const longTrackEnd = longTimeline[longTimeline.length - 1].trackTop;
const longTrackMid = longTimeline.filter((x) => x.trackTop > longBefore.trackTop + 1 && x.trackTop < longTrackEnd - 1);
const longHeightMid = longTimeline.filter((x) => x.bodyH > longBefore.bodyH + 1 && x.bodyH < s.bodyH - 1);
check(s.textMatchesFull === true && s.textLen === longBefore.fullLen && s.hasMore === false && s.hasEllipsis === false, 'long: click reveals ALL stored text (no characters lost, no ellipsis control left)', 'len=' + s.textLen + '/' + longBefore.fullLen);
check(s.textEndsEllipsis === false && s.fullTail.slice(-1) === '。' && /…/.test(s.text), 'long: expanded text ends with the story\'s own punctuation (no synthetic …), real "……" kept', 'tail=' + JSON.stringify(s.fullTail));
check(s.text.indexOf('……') !== -1, 'long: real ellipsis inside the story is preserved', 'has ……=' + (s.text.indexOf('……') !== -1));
check(longHeightMid.length >= 2 && Math.abs(longTrackEnd - longBefore.trackTop) > 100, 'long: paragraph height animates and track list slides far down', 'h ' + longBefore.bodyH + ' -> ' + s.bodyH + ', tracks ' + longBefore.trackTop + ' -> ' + longTrackEnd + ', mid=' + longHeightMid.length);
check(longTrackMid.length >= 2, 'long: track list movement has intermediate frames', 'mid frames=' + longTrackMid.length);
check(longDrift.length === 0 && Math.abs(s.scrollTop - longBefore.scrollTop) <= 1, 'long: scrollTop anchored throughout', 'before=' + longBefore.scrollTop + ' after=' + s.scrollTop);
check(s.scrollW <= s.scrollCW + 1 && s.docW <= s.docCW, 'long: no horizontal overflow with the long URL', 'scroll ' + s.scrollW + '/' + s.scrollCW + ' doc ' + s.docW + '/' + s.docCW);
const longMid = await evaluate('window.__midWordBreaks()');
check(longMid.bad === 0, 'long: expanded chunks never break a Latin word across lines', 'bad=' + longMid.bad + ' ' + longMid.samples.join(' | '));
check(s.inlineH === '' && s.inlineTrans === '' && s.inlineOverflow === '' && s.scrollAnchorInline === '', 'long: inline animation styles / anchor override cleaned up', JSON.stringify({ h: s.inlineH, a: s.scrollAnchorInline }));
await shot('liner-full-long-expanded');
/* scroll to the very end: the last paragraph ends with "。" and the track list follows */
await evaluate("(function(){ var sc = document.getElementById('linerScroll'); sc.scrollTop = sc.scrollHeight; return sc.scrollTop; })()");
await sleep(160);
await shot('liner-full-long-end');
const longEnd = await evaluate(`(function(){
  var body = document.getElementById('linerBody');
  var tracks = document.getElementById('linerTracksWrap');
  var sc = document.getElementById('linerScroll');
  return {
    tail: body.textContent.slice(-12),
    tracksBelow: tracks.getBoundingClientRect().top >= body.getBoundingClientRect().bottom - 2,
    scrollAtEnd: Math.abs(sc.scrollTop + sc.clientHeight - sc.scrollHeight) <= 2,
    hasMore: !!document.querySelector('.liner-more'),
    hasEllipsis: !!document.querySelector('.liner-ellipsis')
  };
})()`);
check(longEnd.tail.slice(-1) === '。' && longEnd.hasMore === false && longEnd.hasEllipsis === false, 'long end: last visible text is the story\'s own ending, no ellipsis control below it', 'tail=' + JSON.stringify(longEnd.tail));
check(longEnd.tracksBelow === true, 'long end: track list sits below the fully revealed paragraph', 'tracksBelow=' + longEnd.tracksBelow);
check(longEnd.scrollAtEnd === true, 'long end: scrolled to the real bottom of the reader', 'scrollAtEnd=' + longEnd.scrollAtEnd);
await evaluate("document.getElementById('linerBody').click(); true");
await sleep(300);
s = await st();
check(s.hasMore === false && s.hasEllipsis === false && s.textMatchesFull === true, 'long expanded: no re-fold after clicking the body', 'len=' + s.textLen);
await closeAlbum();
await openAlbum('long', 'Full Story');
s = await st();
check(s.hasMore === true && s.hasEllipsis === true && s.revealCount === 0 && Math.abs(s.bodyH - longBefore.bodyH) < 3, 'long reopen: folded state restored', 'h=' + s.bodyH + ' vs ' + longBefore.bodyH + ' hasMore=' + s.hasMore + ' reveal=' + s.revealCount);
await closeAlbum();

/* -------------------------------------------------------- 6 · emoji ------ */
await openAlbum('emoji', 'Emoji Boundary', { scrollToMore: true, frac: 0.5 });
s = await st();
const emojiBefore = s;
check(s.hasMore === true && s.prefixLen === FOLD_CHARS, 'emoji: folded at ' + FOLD_CHARS + ' code points (surrogate pairs are not split)', 'prefix=' + s.prefixLen);
check(/😀|🎵|🌙|✨/.test(s.text), 'emoji: folded prefix keeps the emoji at the cut intact', 'tail=' + JSON.stringify(s.textTail));
await evaluate("document.querySelector('.liner-more').click(); true");
await sleep(1100);
s = await st();
check(s.textMatchesFull === true && s.textLen === emojiBefore.fullLen && s.hasMore === false && s.hasEllipsis === false, 'emoji: expansion restores every code point (no lost/replaced surrogate)', 'len=' + s.textLen + '/' + emojiBefore.fullLen);
check(s.inlineH === '' && s.scrollAnchorInline === '', 'emoji: inline styles cleaned up', JSON.stringify({ h: s.inlineH, a: s.scrollAnchorInline }));
await closeAlbum();

/* ------------------------------------------------------- 7 · empty ------- */
await openAlbum('empty', 'Empty Liner');
s = await st();
check(s.hasMore === false && s.bodyHidden === true && s.emptyHidden === false, 'empty: no 显示更多, body hidden, fallback facts shown', 'btn=' + s.hasMore);
await closeAlbum();

/* ------------------------------------------------------ 8 · mobile ------- */
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await sleep(250);
await openAlbum('cjk', 'CJK Mobile', { scrollToMore: true, frac: 0.5 });
s = await st();
const mBefore = s;
check(s.hasMore === true && s.hasEllipsis === true, 'mobile: folded with … + 显示更多');
check(s.scrollW <= s.scrollCW + 1 && s.docW <= s.docCW, 'mobile folded: no horizontal overflow', 'scroll ' + s.scrollW + '/' + s.scrollCW + ' doc ' + s.docW + '/' + s.docCW);
check(s.moreBox && s.moreBox.t > s.scrollBox.t && s.moreBox.b < s.scrollBox.b, 'mobile: 显示更多 visible inside the scroll viewport', JSON.stringify({ more: s.moreBox, scroll: s.scrollBox }));
await shot('liner-full-mobile-folded');
const mTimeline = await evaluate('window.__runTimeline(1050)');
await sleep(150);
s = await st();
const mDrift = mTimeline.filter((x) => Math.abs(x.scrollTop - mBefore.scrollTop) > 1);
const mTrackEnd = mTimeline[mTimeline.length - 1].trackTop;
const mTrackMid = mTimeline.filter((x) => x.trackTop > mBefore.trackTop + 1 && x.trackTop < mTrackEnd - 1);
const mHeightMid = mTimeline.filter((x) => x.bodyH > mBefore.bodyH + 1 && x.bodyH < s.bodyH - 1);
check(s.textMatchesFull === true && s.hasMore === false && s.hasEllipsis === false, 'mobile: click expands to the full text, control gone', 'len=' + s.textLen);
check(mDrift.length === 0 && Math.abs(s.scrollTop - mBefore.scrollTop) <= 1, 'mobile: scrollTop anchored throughout expansion', 'before=' + mBefore.scrollTop + ' after=' + s.scrollTop + ' drift=' + mDrift.map((x) => x.t + ':' + x.scrollTop).join(','));
check(mTrackEnd > mBefore.trackTop + 20 && mTrackMid.length >= 2, 'mobile: track list slides down smoothly', mBefore.trackTop + ' -> ' + mTrackEnd + ' midframes=' + mTrackMid.length);
check(mHeightMid.length >= 2, 'mobile: paragraph height animates', 'midframes=' + mHeightMid.length);
check(s.scrollW <= s.scrollCW + 1 && s.docW <= s.docCW, 'mobile expanded: no horizontal overflow', 'scroll ' + s.scrollW + '/' + s.scrollCW + ' doc ' + s.docW + '/' + s.docCW);
await shot('liner-full-mobile-expanded');
await closeAlbum();

/* ------------------------------------------------- 9 · reduced motion ----- */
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
check(reduced.after.bodyH > rBefore.bodyH + 30, 'reduced motion: height jumps straight to the full text height', rBefore.bodyH + ' -> ' + reduced.after.bodyH);
await sleep(180);
s = await st();
check(s.textMatchesFull === true && s.hasMore === false && s.scrollW <= s.scrollCW + 1, 'reduced motion: stable after 180ms, no overflow', 'len=' + s.textLen);
await shot('liner-full-reduced');
await send('Emulation.setEmulatedMedia', { features: [] });
await closeAlbum();

/* -------------------------------------------------------- report --------- */
writeFileSync(join(SHOTS, 'liner-full-report.json'), JSON.stringify({ tunables: { foldChars: FOLD_CHARS, foldMin: FOLD_MIN, foldLimit: FOLD_LIMIT }, fixtures: { long: Array.from(LONG_STORY).length, emoji: Array.from(EMOJI).length }, failures, results }, null, 2));
console.log('\n' + (failures ? 'FAILURES: ' + failures : 'ALL CHECKS PASSED') + ' (' + results.length + ' checks)');
console.log('report: ' + join(SHOTS, 'liner-full-report.json'));
try { await c.close(); } catch (err) { /* ignore */ }
process.exit(failures ? 1 : 0);
