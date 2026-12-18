#!/usr/bin/env node
/* Mock server for the Echos community panel UI (community.js / community.css).
 *
 * Serves the echos/ static files plus a small in-memory implementation of the
 * community contract:
 *   GET  /api/community/stats, POST /api/community/stats
 *   GET  /api/community/admin
 *   GET  /api/changelog, POST /api/changelog, PATCH /api/changelog/:id
 * Test controls (only on this mock):
 *   GET/POST /__mock/config   { admin: boolean, failStats: boolean, failLog: boolean, failAdmin: boolean }
 *   GET      /__mock/state    current counters/entries
 *   POST     /__mock/reset    reset everything
 *
 * Run: node echos/tools/community-ui-mock.mjs [port]   (default 4199)
 * It does NOT check tokens; admin is toggled by /__mock/config for UI tests.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] || process.env.PORT || 4199);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.txt': 'text/plain; charset=utf-8'
};
const config = { admin: false, failStats: false, failLog: false, failAdmin: false };
const stats = { visits: 128, albums: 37 };
const seenVisits = new Set();
const seenAlbums = new Set();
let entries = [];
let nextId = 4;
const nowIso = () => new Date().toISOString();

function resetChangelog() {
  // Seeds are relative to "now" (in the past) so a freshly created entry — whose
  // updatedAt defaults to now — always sorts first, independent of the wall clock.
  const DAY = 86400000;
  const iso = (offset) => new Date(Date.now() - offset).toISOString();
  entries = [
    { id: '3', version: 'v1.2.0', title: '社区面板上线', body: '按住左上角的 Echos. 标志三秒，就能打开回声社区。\n可以查看访问统计与更新日志。', note: '长按 3 秒，不要松手。', updatedAt: iso(2 * DAY), createdAt: iso(3 * DAY) },
    { id: '2', version: 'v1.1.0', title: '唱片架支持拖拽排序', body: '拖动专辑即可调整顺序，布局会在下次打开时保留。', note: '', updatedAt: iso(9 * DAY), createdAt: iso(9 * DAY) },
    { id: '1', version: '', title: '初次见面', body: 'Echos 的第一个版本。\n谢谢你来听歌。', note: '音乐不会消失，它只是换了一种方式陪着你。', updatedAt: iso(20 * DAY), createdAt: iso(20 * DAY) }
  ];
  nextId = 4;
}
resetChangelog();

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1e6) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}

function beijingDay() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function clean(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/\u0000/g, '').trim().slice(0, max);
}

function handleStatsPost(body) {
  if (!body || typeof body !== 'object') return [400, { error: 'bad body' }];
  const event = body.event;
  const visitorId = clean(body.visitorId, 128);
  if (!visitorId) return [400, { error: 'visitorId required' }];
  if (event === 'visit') {
    const key = visitorId + '|' + beijingDay();
    let counted = false;
    if (!seenVisits.has(key)) { seenVisits.add(key); stats.visits++; counted = true; }
    return [200, { ok: true, counted, visits: stats.visits, albums: stats.albums }];
  }
  if (event === 'album-added') {
    if (body.albumId == null || body.albumId === '') return [200, { ok: true, counted: false, visits: stats.visits, albums: stats.albums }];
    if (typeof body.albumId !== 'string') return [400, { error: 'albumId must be string' }];
    const albumId = body.albumId.trim();
    if (!albumId || albumId.length > 160 || /[\u0000-\u001f\u007f]/.test(albumId)) return [400, { error: 'bad albumId' }];
    const key = visitorId + '|' + albumId + '|' + beijingDay();
    let counted = false;
    if (!seenAlbums.has(key)) { seenAlbums.add(key); stats.albums++; counted = true; }
    return [200, { ok: true, counted, visits: stats.visits, albums: stats.albums }];
  }
  return [400, { error: 'unknown event' }];
}

function buildEntryFromBody(body, existing) {
  const version = body.version !== undefined ? clean(body.version, 32) : (existing ? existing.version : '');
  const title = body.title !== undefined ? clean(body.title, 160) : (existing ? existing.title : '');
  const bodyText = body.body !== undefined ? String(body.body).replace(/\r\n?/g, '\n').replace(/\s+$/, '').slice(0, 8000) : (existing ? existing.body : '');
  const note = body.note !== undefined ? clean(body.note, 500) : (existing ? existing.note : '');
  let updatedAt = nowIso();
  if (typeof body.updatedAt === 'string' && body.updatedAt) {
    const t = Date.parse(body.updatedAt);
    if (Number.isFinite(t)) updatedAt = new Date(t).toISOString();
  }
  return { version, title, body: bodyText, note, updatedAt };
}

async function api(req, res, url) {
  const p = url.pathname;
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS' }); return res.end(); }
  if (p === '/api/health') return json(res, 200, { ok: true, service: 'echos-community-mock' });
  if (p === '/api/netease/login/status') return json(res, 200, { ok: true, loggedIn: false, account: null });
  if (p === '/api/community/stats' && req.method === 'GET') {
    if (config.failStats) return json(res, 500, { error: 'mock failure' });
    return json(res, 200, { ok: true, visits: stats.visits, albums: stats.albums });
  }
  if (p === '/api/community/stats' && req.method === 'POST') {
    if (config.failStats) return json(res, 500, { error: 'mock failure' });
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'bad json' }); }
    const [status, payload] = handleStatsPost(body);
    return json(res, status, payload);
  }
  if (p === '/api/community/admin' && req.method === 'GET') {
    if (config.failAdmin) return json(res, 500, { error: 'mock failure' });
    return json(res, 200, { ok: true, admin: config.admin === true });
  }
  if (p === '/api/changelog' && req.method === 'GET') {
    if (config.failLog) return json(res, 500, { error: 'mock failure' });
    return json(res, 200, { ok: true, entries });
  }
  if (p === '/api/changelog' && req.method === 'POST') {
    if (!config.admin) return json(res, 403, { error: 'forbidden' });
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'bad json' }); }
    const fields = buildEntryFromBody(body, null);
    if (!fields.title) return json(res, 400, { error: 'title required' });
    const entry = { id: String(nextId++), createdAt: nowIso(), ...fields };
    entries.unshift(entry);
    return json(res, 200, { ok: true, entry });
  }
  const m = /^\/api\/changelog\/([^/]+)$/.exec(p);
  if (m && req.method === 'PATCH') {
    if (!config.admin) return json(res, 403, { error: 'forbidden' });
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'bad json' }); }
    const id = decodeURIComponent(m[1]);
    const idx = entries.findIndex((e) => e.id === id);
    if (idx < 0) return json(res, 404, { error: 'not found' });
    const fields = buildEntryFromBody(body, entries[idx]);
    if (!fields.title) return json(res, 400, { error: 'title required' });
    const entry = { ...entries[idx], ...fields };
    entries[idx] = entry;
    return json(res, 200, { ok: true, entry });
  }
  // mock controls
  if (p === '/__mock/config') {
    if (req.method === 'POST') {
      let body;
      try { body = await readBody(req); } catch { return json(res, 400, { error: 'bad json' }); }
      for (const k of ['admin', 'failStats', 'failLog', 'failAdmin']) if (typeof body[k] === 'boolean') config[k] = body[k];
      return json(res, 200, config);
    }
    return json(res, 200, config);
  }
  if (p === '/__mock/state' && req.method === 'GET') return json(res, 200, { config, stats, entries });
  if (p === '/__mock/reset' && req.method === 'POST') {
    stats.visits = 128; stats.albums = 37; seenVisits.clear(); seenAlbums.clear(); resetChangelog();
    return json(res, 200, { ok: true, ...config });
  }
  return json(res, 404, { error: 'not found' });
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const filePath = path.normalize(path.join(ROOT, rel));
  if (!filePath.startsWith(ROOT + path.sep) && filePath !== path.join(ROOT, 'index.html')) return json(res, 403, { error: 'forbidden' });
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  try {
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/__mock/')) return await api(req, res, url);
    return serveStatic(req, res, url);
  } catch (err) {
    if (!res.headersSent) json(res, 500, { error: String(err && err.message || err) });
    else res.end();
  }
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`community-ui-mock listening http://127.0.0.1:${PORT}/ (root ${ROOT})`);
});
