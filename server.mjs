#!/usr/bin/env node
/**
 * Echos local server — zero-dependency Node (>= 22) HTTP server.
 *
 *  - Serves static files from the echos/ directory on http://127.0.0.1:4173 (env PORT overrides).
 *  - Proxies + normalizes NetEase Cloud Music album search / album detail (music.163.com).
 *  - Proxies cover images from *.music.126.net (allow-listed hosts only).
 *  - Caches JSON on disk (search 12h, album 30d, song-url 5m) and serves stale cache when
 *    the upstream is unreachable or rate-limited.
 *  - NetEase account QR login (GET /api/netease/login/*, /api/netease/logout) and official
 *    full-length playback through the user's stored session (used first by /api/netease/audio-url).
 *
 * Run:  node echos/server.mjs
 */

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import qrcode from './tools/qrcode.mjs';
import {
  ADMIN_NETEASE_ID,
  RecommendationStoreError,
  decorateRecommendations,
  normalizeRecommendationInput,
  publicRecommendations,
  readRecommendations,
  sortRecommendations,
  todayBeijing,
  writeRecommendations,
  isPublished,
  storeKind,
} from './serverless/recommendations.mjs';
import {
  communityStoreKind,
  createChangelogEntry,
  deleteChangelogEntry,
  getCommunityStats,
  listChangelog,
  recordCommunityEvent,
  updateChangelogEntry,
} from './serverless/community.mjs';
import {
  collectSongStyleTags,
  normalizeDisc,
  normalizeSongStyleTags,
} from './serverless/netease-catalog.mjs';

// ---------------------------------------------------------------------------
// Environment: this machine exports dead proxy vars (127.0.0.1:11888) and
// NODE_USE_ENV_PROXY=1, which Node 24 would otherwise use for outbound https.
// Clear them for this process AND always pass an explicit https.Agent below.
// ---------------------------------------------------------------------------
for (const k of ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY', 'NODE_USE_ENV_PROXY']) {
  delete process.env[k];
}

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.dirname(__filename); // .../echos
const HOST = '127.0.0.1';
const PORT = clampInt(process.env.PORT, 4173, 1, 65535);
const CACHE_ROOT = path.resolve(ROOT, process.env.ECHOS_CACHE_DIR || path.join('.cache', 'netease')); // override keeps tests isolated
const RECS_FILE = path.resolve(ROOT, process.env.ECHOS_RECS_FILE || path.join('.cache', 'recommendations.json'));
process.env.ECHOS_RECS_FILE = RECS_FILE;
const COMMUNITY_FILE = path.resolve(ROOT, process.env.ECHOS_COMMUNITY_FILE || path.join('.cache', 'community.json'));
process.env.ECHOS_COMMUNITY_FILE = COMMUNITY_FILE;

// ---- Tunables -------------------------------------------------------------
const MIN_GAP_MS = clampInt(process.env.ECHOS_MIN_GAP_MS, 1500, 250, 10000); // spacing between music.163.com calls
const ATTEMPT_TIMEOUT_MS = 8500;
const TOTAL_BUDGET_MS = 22000; // per API call, including retries/backoff
const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [2000, 4000]; // + jitter
const SEARCH_TTL_MS = 12 * 60 * 60 * 1000; // 12h
const ALBUM_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30d
const COVER_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30d
const SONGURL_TTL_MS = 5 * 60 * 1000; // 5m
const SONG_TAG_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30d — per-song 曲风 labels
/* Genre fallback is best-effort and bounded (mirrors serverless/netease-catalog.mjs):
   at most 10 songs sampled across discs, 4 in flight, 6 tags, 5 s overall. */
const SONG_TAG_MAX_TRACKS = 10;
const SONG_TAG_CONCURRENCY = 4;
const SONG_TAG_BUDGET_MS = 5000;
const SONG_TAG_TIMEOUT_MS = 3000;
const SONG_TAG_MAX = 6;
// Resolved third-party audio URLs carry a timestamp and expire after a short while,
// so they are kept fresh for only a few minutes and re-resolved on demand.
const AUDIOURL_TTL_MS = 6 * 60 * 1000; // 6m
const COVER_MAX_BYTES = 12 * 1024 * 1024;
const UPSTREAM_MAX_BYTES = 8 * 1024 * 1024;
const SEARCH_MAX_LIMIT = 30;
const SEARCH_DEFAULT_LIMIT = 12;
// Album descriptions are kept whole so the story view ("显示更多") can show
// every character; this is only a safety cap against pathological upstream
// payloads (it used to be 600, which silently cut real album stories).
const DESCRIPTION_MAX_CHARS = 20000;
// Bump whenever normalized payloads change shape or value semantics: it is part of
// the search/album cache keys so older on-disk entries are simply ignored.
// 5: full album description (v4 cached the 600-char truncated text).
const NORMALIZATION_VERSION = 5;

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const NETEASE_BASE = 'https://music.163.com';

// ---- NetEase account (QR login) + official playback settings --------------
// The login QR endpoints live on interface.music.163.com, the Web API on
// music.163.com. Base URLs, the session file and a few timings can be overridden
// for local testing (tools/auth-test.mjs points them at a local mock upstream);
// leave these unset in normal use. Plain http:// is only accepted for loopback.
const NETEASE_LOGIN_BASE = resolveUpstreamBase(process.env.ECHOS_NETEASE_LOGIN_BASE, 'https://interface.music.163.com');
const NETEASE_API_BASE = resolveUpstreamBase(process.env.ECHOS_NETEASE_API_BASE, NETEASE_BASE);
// Session file (cookies + cached profile), owner-only by best effort. Never served statically.
const NETEASE_SESSION_FILE = path.resolve(ROOT, process.env.ECHOS_NETEASE_SESSION_FILE || path.join('.cache', 'netease', 'session.json'));
// Quality level requested from the official song URL endpoint; NetEase caps it to
// whatever the account may play (anonymous free songs max out at exhigh / 320k MP3).
const NETEASE_LEVEL = resolveQualityLevel(process.env.ECHOS_NETEASE_LEVEL);
const NETEASE_LOGIN_MIN_GAP_MS = clampInt(process.env.ECHOS_NETEASE_LOGIN_MIN_GAP_MS, 600, 100, 10000); // spacing of interface.music.163.com calls
const NETEASE_LOGIN_POLL_CACHE_MS = clampInt(process.env.ECHOS_NETEASE_LOGIN_POLL_CACHE_MS, 1000, 0, 10000); // coalesce rapid same-key polls
const NETEASE_STATUS_TTL_MS = clampInt(process.env.ECHOS_NETEASE_STATUS_TTL_MS, 60_000, 0, 3_600_000); // trust a just-verified session this long

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------
function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function isLoopbackHost(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}

/** Optional upstream base override: must be https, or http only for a loopback mock host. */
function resolveUpstreamBase(rawValue, fallback) {
  const value = String(rawValue ?? '').trim();
  if (!value) return fallback;
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password) throw new Error('credentials in URL');
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname))) {
      throw new Error('https required');
    }
    return value.replace(/\/+$/, '');
  } catch {
    log(`ignoring invalid upstream base override (${value.replace(/\/\/[^/@]*@/, '//')}); using the default`);
    return fallback;
  }
}

/** Allowed ECHOS_NETEASE_LEVEL values; anything else falls back to exhigh (320k MP3). */
function resolveQualityLevel(rawValue) {
  const allowed = ['standard', 'higher', 'exhigh', 'lossless', 'hires'];
  const value = String(rawValue ?? '').trim().toLowerCase();
  if (!value) return 'exhigh';
  if (!allowed.includes(value)) {
    log(`ignoring unsupported ECHOS_NETEASE_LEVEL="${value}"; using exhigh`);
    return 'exhigh';
  }
  return value;
}

function stamp() {
  return new Date().toTimeString().slice(0, 8);
}

function log(...args) {
  console.log(`[${stamp()}]`, ...args);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

let tmpCounter = 0;
async function atomicWriteFile(file, data) {
  const tmp = `${file}.${process.pid}.${++tmpCounter}.tmp`;
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(tmp, data);
  try {
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

// ---------------------------------------------------------------------------
// HTTP response helpers
// ---------------------------------------------------------------------------
const API_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Cache-Control, If-None-Match, If-Modified-Since, Range, Authorization',
  'Access-Control-Expose-Headers': 'X-Cache, X-Cache-Age, Content-Length, Content-Range, ETag, Last-Modified',
  'Access-Control-Max-Age': '86400',
};

function sendJson(req, res, status, payload, headers = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    ...API_CORS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  if (req.method === 'HEAD') res.end();
  else res.end(body);
}

function sendText(req, res, status, text, headers = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  if (req.method === 'HEAD') res.end();
  else res.end(body);
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------
class NotFoundError extends Error {
  constructor(message = 'not found upstream') {
    super(message);
    this.name = 'NotFoundError';
  }
}

// ---------------------------------------------------------------------------
// Outbound HTTPS (explicit agents => never routes through env proxy)
// ---------------------------------------------------------------------------
const apiAgent = new https.Agent({ keepAlive: true, maxSockets: 2, keepAliveMsecs: 30000 });
const cdnAgent = new https.Agent({ keepAlive: true, maxSockets: 6, keepAliveMsecs: 30000 });
// Public audio-URL resolvers (third-party hosts): own pool so they never queue behind NetEase API calls.
const resolverAgent = new https.Agent({ keepAlive: true, maxSockets: 6, keepAliveMsecs: 30000 });
// Loopback plain-HTTP pool: only used by the NetEase account helpers when their base
// URL was explicitly overridden to a local mock (e.g. tools/auth-test.mjs).
const localHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 2, keepAliveMsecs: 30000 });

/**
 * Outbound HTTP helper. Resolves for any HTTP status with
 * { status, headers, body: Buffer, url }. Rejects on network errors/timeouts/overflow.
 * Plain HTTP is refused unless `allowHttp` is set AND the host is a loopback address.
 */
function rawRequest(
  urlString,
  { method = 'GET', agent, headers = {}, body = null, timeoutMs = 10000, maxBytes = 2 * 1024 * 1024, allowHttp = false } = {}
) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(urlString);
    } catch {
      reject(new Error('invalid_url'));
      return;
    }
    const isHttps = url.protocol === 'https:';
    if (!isHttps && !(allowHttp && url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
      reject(new Error('invalid_protocol'));
      return;
    }
    const payload = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    let req;
    try {
      req = (isHttps ? https : http).request(
        url,
        {
          method,
          agent: agent || (isHttps ? apiAgent : localHttpAgent),
          headers: {
            'User-Agent': BROWSER_UA,
            Accept: '*/*',
            'Accept-Encoding': 'identity',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            ...(payload ? { 'Content-Length': String(payload.length) } : {}),
            ...headers,
          },
        },
        (res) => {
          const chunks = [];
          let size = 0;
          res.on('data', (chunk) => {
            size += chunk.length;
            if (size > maxBytes) {
              req.destroy(new Error('response_too_large'));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            finish(resolve, {
              status: res.statusCode || 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
              url: url.href,
            });
          });
          res.on('error', (err) => finish(reject, err));
          res.on('aborted', () => finish(reject, new Error('response_aborted')));
        }
      );
    } catch (err) {
      reject(err);
      return;
    }
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`timeout after ${timeoutMs}ms`));
    });
    req.on('error', (err) => finish(reject, err));
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * GET a URL with node:https (existing callers). Resolves for any HTTP status with
 * { status, headers, body: Buffer, url }. Rejects on network errors/timeouts/overflow.
 */
function rawGet(urlString, { agent, headers = {}, timeoutMs = 10000, maxBytes = 2 * 1024 * 1024, allowHttp = false } = {}) {
  return rawRequest(urlString, { method: 'GET', agent, headers, timeoutMs, maxBytes, allowHttp });
}

// ---------------------------------------------------------------------------
// NetEase API client: global spacing + retries/backoff + structured errors
// ---------------------------------------------------------------------------
let lastApiStart = 0;
let apiQueue = Promise.resolve();

/** Serialize music.163.com requests with a minimum gap (politeness / rate-limit avoidance). */
function scheduleApi(task) {
  const run = async () => {
    const wait = lastApiStart + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastApiStart = Date.now();
    return task();
  };
  const p = apiQueue.then(run, run);
  apiQueue = p.then(
    () => {},
    () => {}
  );
  return p;
}

const API_HEADERS = {
  Referer: 'https://music.163.com/',
  Origin: 'https://music.163.com',
  Accept: 'application/json, text/plain, */*',
};

/**
 * Fetch a music.163.com JSON endpoint. Retries on network errors, non-200 HTTP,
 * non-JSON/empty body, and NetEase error codes (e.g. -462/-460/400/403/405/406).
 * `parse(json)` normalizes the payload; throwing from it makes the attempt retryable.
 * A payload/HTTP 404 raises NotFoundError (not retried).
 */
async function fetchNeteaseJson(pathname, { parse, what = 'request', maxAttempts = MAX_ATTEMPTS, budgetMs = TOTAL_BUDGET_MS } = {}) {
  const deadline = Date.now() + budgetMs;
  let lastErr = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining < 1000) break;
    const timeoutMs = Math.max(1500, Math.min(ATTEMPT_TIMEOUT_MS, remaining));
    let res = null;
    let failure = null;

    try {
      res = await scheduleApi(() =>
        rawGet(NETEASE_API_BASE + pathname, {
          timeoutMs,
          maxBytes: UPSTREAM_MAX_BYTES,
          headers: API_HEADERS,
          allowHttp: true,
        })
      );
    } catch (err) {
      failure = `network error: ${err && err.message ? err.message : err}`;
    }

    if (res) {
      const text = res.body.toString('utf8');
      const snippet = text.slice(0, 70).replace(/\s+/g, ' ');
      if (res.status === 404) throw new NotFoundError('upstream returned HTTP 404');
      if (res.status !== 200) {
        failure = `HTTP ${res.status}${snippet ? ` (${snippet})` : ''}`;
      } else if (!text.trim()) {
        failure = 'empty response body';
      } else {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          failure = `non-JSON response (${snippet || 'empty'})`;
        }
        if (json && typeof json === 'object') {
          if (json.code === 404) throw new NotFoundError('upstream reported code 404');
          if (json.code === 200) {
            try {
              return parse ? parse(json) : json;
            } catch (err) {
              if (err instanceof NotFoundError) throw err;
              failure = `unexpected payload: ${err && err.message ? err.message : err}`;
            }
          } else {
            failure = `NetEase code ${json.code}${json.msg ? ` (${String(json.msg).slice(0, 80)})` : ''}`;
          }
        }
      }
    }

    lastErr = new Error(failure || 'upstream failure');
    if (attempt < maxAttempts) {
      const wait = (BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)] ?? 3000) + Math.floor(Math.random() * 400);
      if (Date.now() + wait + 1500 >= deadline) break;
      log(`upstream retry ${attempt}/${maxAttempts - 1} for ${what}: ${lastErr.message}`);
      await sleep(wait);
    }
  }

  throw lastErr || new Error('upstream unavailable');
}

// ---------------------------------------------------------------------------
// Caches
// ---------------------------------------------------------------------------
class JsonCache {
  constructor(name, ttlMs, maxEntries = 120) {
    this.name = name;
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.dir = path.join(CACHE_ROOT, name);
    this.mem = new Map();
  }

  fileFor(key) {
    return path.join(this.dir, `${sha256(key)}.json`);
  }

  async get(key) {
    let entry = this.mem.get(key);
    if (entry) {
      // refresh LRU position
      this.mem.delete(key);
      this.mem.set(key, entry);
    } else {
      try {
        const raw = await fsp.readFile(this.fileFor(key), 'utf8');
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || typeof parsed.savedAt !== 'number' || !('data' in parsed)) return null;
        entry = { data: parsed.data, savedAt: parsed.savedAt };
        this.memSet(key, entry);
      } catch {
        return null;
      }
    }
    return { data: entry.data, savedAt: entry.savedAt, fresh: Date.now() - entry.savedAt < this.ttlMs };
  }

  memSet(key, entry) {
    if (this.mem.has(key)) this.mem.delete(key);
    this.mem.set(key, entry);
    while (this.mem.size > this.maxEntries) {
      const oldest = this.mem.keys().next().value;
      this.mem.delete(oldest);
    }
  }

  async put(key, data) {
    const entry = { data, savedAt: Date.now() };
    this.memSet(key, entry);
    await atomicWriteFile(this.fileFor(key), JSON.stringify({ key, savedAt: entry.savedAt, data }));
    return { savedAt: entry.savedAt };
  }
}

class CoverCache {
  constructor() {
    this.name = 'cover';
    this.ttlMs = COVER_TTL_MS;
    this.dir = path.join(CACHE_ROOT, 'cover');
    this.mem = new Map();
    this.memBytes = 0;
    this.maxEntries = 80;
    this.maxMemBytes = 24 * 1024 * 1024;
  }

  baseFor(key) {
    return path.join(this.dir, sha256(key)); // + .bin / .json
  }

  async get(key) {
    let entry = this.mem.get(key);
    if (entry) {
      this.mem.delete(key);
      this.mem.set(key, entry);
    } else {
      try {
        const base = this.baseFor(key);
        const meta = JSON.parse(await fsp.readFile(`${base}.json`, 'utf8'));
        if (!meta || typeof meta.savedAt !== 'number' || typeof meta.contentType !== 'string') return null;
        const bytes = await fsp.readFile(`${base}.bin`);
        if (!bytes || !bytes.length) return null;
        entry = { bytes, contentType: meta.contentType, savedAt: meta.savedAt };
        this.memSet(key, entry);
      } catch {
        return null;
      }
    }
    return {
      data: { bytes: entry.bytes, contentType: entry.contentType },
      savedAt: entry.savedAt,
      fresh: Date.now() - entry.savedAt < this.ttlMs,
    };
  }

  memSet(key, entry) {
    if (this.mem.has(key)) {
      this.memBytes -= this.mem.get(key).bytes.length;
      this.mem.delete(key);
    }
    this.mem.set(key, entry);
    this.memBytes += entry.bytes.length;
    while (this.mem.size > this.maxEntries || (this.memBytes > this.maxMemBytes && this.mem.size > 1)) {
      const oldestKey = this.mem.keys().next().value;
      const oldest = this.mem.get(oldestKey);
      this.mem.delete(oldestKey);
      this.memBytes -= oldest.bytes.length;
    }
  }

  async put(key, { bytes, contentType }) {
    const savedAt = Date.now();
    this.memSet(key, { bytes, contentType, savedAt });
    const base = this.baseFor(key);
    await atomicWriteFile(`${base}.bin`, bytes);
    await atomicWriteFile(`${base}.json`, JSON.stringify({ key, savedAt, contentType, size: bytes.length }));
    return { savedAt };
  }
}

const searchCache = new JsonCache('search', SEARCH_TTL_MS, 100);
const albumCache = new JsonCache('album', ALBUM_TTL_MS, 400);
const songUrlCache = new JsonCache('songurl', SONGURL_TTL_MS, 100);
const audioUrlCache = new JsonCache('audiourl', AUDIOURL_TTL_MS, 400);
const songTagCache = new JsonCache('songtag', SONG_TAG_TTL_MS, 800);
const coverCache = new CoverCache();

const inflight = new Map();

/**
 * Cache-through helper: fresh cache -> HIT; otherwise run `produce()` (deduped across
 * concurrent callers); if produce fails, fall back to stale cache when available.
 */
async function cacheThrough(cache, key, produce, options = {}) {
  const allowStale = options.allowStale !== false;
  const cached = await cache.get(key);
  if (cached && cached.fresh) {
    return { data: cached.data, cache: 'HIT', savedAt: cached.savedAt };
  }
  const slot = `${cache.name}\u0000${key}`;
  let p = inflight.get(slot);
  if (!p) {
    p = (async () => {
      const data = await produce();
      let savedAt = Date.now();
      try {
        const entry = await cache.put(key, data);
        if (entry && typeof entry.savedAt === 'number') savedAt = entry.savedAt;
      } catch (err) {
        log(`cache write failed [${cache.name}]: ${err.message}`);
      }
      return { data, savedAt };
    })();
    inflight.set(slot, p);
    const cleanup = () => {
      if (inflight.get(slot) === p) inflight.delete(slot);
    };
    p.then(cleanup, cleanup);
  }
  try {
    const { data, savedAt } = await p;
    return { data, cache: 'MISS', savedAt };
  } catch (err) {
    if (cached && allowStale) {
      log(`stale cache fallback [${cache.name}] ${String(key).slice(0, 80)}: ${err.message}`);
      return { data: cached.data, cache: 'STALE', savedAt: cached.savedAt };
    }
    throw err;
  }
}

function cacheHeaders(result) {
  const age = Math.max(0, Math.round((Date.now() - (result.savedAt || Date.now())) / 1000));
  return { 'X-Cache': result.cache, 'X-Cache-Age': String(age) };
}

// ---------------------------------------------------------------------------
// Normalization: NetEase payloads -> Echos schema
// ---------------------------------------------------------------------------
function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\u0000/g, '').trim();
}

function toId(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(Math.trunc(value));
  if (typeof value === 'string') return value.trim();
  return '';
}

function toHttpsUrl(value) {
  let s = cleanText(value);
  if (!s) return '';
  if (s.startsWith('//')) s = `https:${s}`;
  else if (/^http:\/\//i.test(s)) s = `https://${s.slice(7)}`;
  return /^https:\/\/[^\s]+$/i.test(s) ? s : '';
}

/** publishTime (ms epoch) -> China-local calendar date (UTC+8). */
function dateFromPublishTime(publishTime) {
  const n = Number(publishTime);
  if (!Number.isFinite(n) || n <= 0) return { year: null, releaseDate: null };
  // publishTime is milliseconds, but tolerate seconds. The threshold must be well
  // below pre-2001 ms timestamps (e.g. 1995 = 7.95e11 ms), otherwise classic
  // albums (before 2001-09) get misread as seconds and normalize to null dates.
  const ms = n < 1e11 ? n * 1000 : n;
  const d = new Date(ms + 8 * 60 * 60 * 1000);
  const y = d.getUTCFullYear();
  if (!Number.isFinite(y) || y < 1800 || y > 2200) return { year: null, releaseDate: null };
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return { year: y, releaseDate: `${y}-${mm}-${dd}` };
}

/** Normalize artist fields. Returns { artist, artists, artistIds } with safe fallbacks. */
function normalizeArtists(item, fallbackArtist = '未知歌手') {
  const names = [];
  const ids = [];
  const list = Array.isArray(item && item.artists) ? item.artists : [];
  for (const a of list) {
    if (!a || typeof a !== 'object') continue;
    const n = cleanText(a.name);
    const id = toId(a.id);
    if (n && !names.includes(n)) names.push(n);
    if (id && !ids.includes(id)) ids.push(id);
  }
  const primaryName = cleanText(item && item.artist && item.artist.name);
  const primaryId = toId(item && item.artist && item.artist.id);
  if (primaryName && !names.includes(primaryName)) names.unshift(primaryName);
  if (primaryId && !ids.includes(primaryId)) ids.unshift(primaryId);
  const artist = primaryName || names[0] || fallbackArtist;
  if (!names.length) names.push(artist);
  return { artist, artists: names, artistIds: ids };
}

const ENTITY_MAP = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', middot: '·', hellip: '…', mdash: '—', ndash: '–', copy: '©' };

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, body) => {
    const key = body.toLowerCase();
    if (key.startsWith('#x')) {
      const cp = Number.parseInt(key.slice(2), 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    if (key.startsWith('#')) {
      const cp = Number.parseInt(key.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    return Object.prototype.hasOwnProperty.call(ENTITY_MAP, key) ? ENTITY_MAP[key] : match;
  });
}

/** Strip markup, decode common entities, normalize whitespace, trim to ~maxLen chars. */
function cleanDescription(raw, maxLen = DESCRIPTION_MAX_CHARS) {
  if (typeof raw !== 'string') return '';
  let s = raw.replace(/\r\n?/g, '\n');
  s = s.replace(/<\s*(script|style)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ');
  s = s.replace(/<\s*br\s*\/?\s*>/gi, '\n');
  s = s.replace(/<\s*\/\s*(p|div|li|h[1-6]|tr|blockquote)\s*>/gi, '\n');
  s = s.replace(/<[^>]*>/g, '');
  s = decodeEntities(s);
  s = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  s = s.replace(/[ \t\f\v\u00a0\u3000]+/g, ' ');
  s = s.replace(/ *\n */g, '\n');
  s = s.replace(/\n{3,}/g, '\n\n').trim();
  if (s.length > maxLen) {
    let cut = s.slice(0, maxLen - 1);
    if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1); // don't split a surrogate pair
    cut = cut.replace(/[\s,，。、；：.;:!?！？]+$/u, '').trimEnd() || cut;
    s = `${cut}…`;
  }
  return s;
}

function normalizeAlbumSummary(item) {
  const { artist, artists, artistIds } = normalizeArtists(item);
  const { year, releaseDate } = dateFromPublishTime(item.publishTime);
  const rawCount = Number(item.size ?? item.songSize ?? item.trackCount);
  let trackCount = Number.isFinite(rawCount) && rawCount > 0 ? Math.trunc(rawCount) : 0;
  if (!trackCount && Array.isArray(item.songs)) trackCount = item.songs.length;
  return {
    id: toId(item.id),
    name: cleanText(item.name) || '未知专辑',
    artist,
    artists,
    artistIds,
    cover: toHttpsUrl(item.picUrl || item.blurPicUrl),
    year,
    releaseDate,
    trackCount,
    company: cleanText(item.company),
    source: 'netease',
  };
}

function normalizeSearchResult(payload, query, limit) {
  const items = payload && payload.result && Array.isArray(payload.result.albums) ? payload.result.albums : [];
  const seen = new Set();
  const albums = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const id = toId(item.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    albums.push(normalizeAlbumSummary(item));
    if (albums.length >= limit) break;
  }
  return { source: 'netease', query, albums };
}

function trackArtist(song, fallback) {
  const parts = [];
  const list = Array.isArray(song.ar) ? song.ar : Array.isArray(song.artists) ? song.artists : [];
  for (const a of list) {
    const n = cleanText(a && a.name);
    if (n && !parts.includes(n)) parts.push(n);
  }
  return parts.length ? parts.join(' / ') : fallback;
}

function normalizeAlbumDetail(payload, requestedId) {
  const al = payload && payload.album;
  if (!al || typeof al !== 'object') throw new Error('missing album object');
  const rawSongs = Array.isArray(payload.songs) ? payload.songs : Array.isArray(al.songs) ? al.songs : null;
  if (!rawSongs) throw new Error('missing songs array');

  const { artist, artists, artistIds } = normalizeArtists(al);
  const { year, releaseDate } = dateFromPublishTime(al.publishTime);
  const albumId = toId(al.id) || requestedId;

  const tracks = [];
  rawSongs.forEach((song, index) => {
    if (!song || typeof song !== 'object') return;
    const noRaw = Number(song.no);
    const no = Number.isFinite(noRaw) && noRaw > 0 ? Math.trunc(noRaw) : index + 1;
    // NetEase returns the disc (CD) number as `cd: "1" | "2"`; fall back to 1 when absent.
    const disc = normalizeDisc(song.cd != null ? song.cd : song.disc);
    const durRaw = Number(song.dt ?? song.duration ?? 0);
    const durationMs = Number.isFinite(durRaw) && durRaw > 0 ? Math.trunc(durRaw) : 0;
    tracks.push({
      id: toId(song.id) || `${albumId}-t${index + 1}`,
      disc,
      no,
      name: cleanText(song.name) || '未知曲目',
      artist: trackArtist(song, artist),
      durationMs,
    });
  });

  // Keep upstream order when already ascending by (disc, no); otherwise stable-sort by disc then track number.
  const ascending = tracks.every((t, i) => i === 0
    || tracks[i - 1].disc < t.disc
    || (tracks[i - 1].disc === t.disc && tracks[i - 1].no <= t.no));
  const ordered = ascending
    ? tracks
    : tracks.map((t, i) => ({ t, i }))
      .sort((a, b) => a.t.disc - b.t.disc || a.t.no - b.t.no || a.i - b.i)
      .map((x) => x.t);

  // NetEase's `song.no` is cumulative across discs (Disc 2 may start at 6);
  // renumber each disc from 1 so every multi-disc album exposes per-disc ordinals.
  const discSeq = new Map();
  for (const track of ordered) {
    const next = (discSeq.get(track.disc) || 0) + 1;
    discSeq.set(track.disc, next);
    track.no = next;
  }

  const declared = Number(al.size);
  const trackCount = ordered.length || (Number.isFinite(declared) && declared > 0 ? Math.trunc(declared) : 0);
  const description = cleanDescription(al.description || al.briefDesc || '');
  const tags = (Array.isArray(al.tags) ? al.tags : [])
    .map((tag) => cleanText(tag)).filter(Boolean).slice(0, 6);

  return {
    id: albumId,
    name: cleanText(al.name) || '未知专辑',
    artist,
    artists,
    artistIds,
    cover: toHttpsUrl(al.picUrl || al.blurPicUrl),
    year,
    releaseDate,
    trackCount,
    company: cleanText(al.company),
    tags,
    description,
    tracks: ordered,
    source: 'netease',
    fetchedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Song genre (曲风) fallback: album.tags is empty on NetEase's public album API.
// The per-song "about" block page carries a songTag creative whose melody_style
// resources are the 曲风 labels (e.g. "流行-华语流行"). Used only to backfill an
// otherwise-empty album.tags; bounded and best-effort (never fails an album).
// ---------------------------------------------------------------------------
const SONG_TAG_BLOCK_PATH = '/api/song/play/about/block/page';

/**
 * Fetch one song's genre labels. Successful results (including "no genre") are cached for
 * SONG_TAG_TTL_MS; failures return [] without caching so a later album read can retry.
 * Deliberately bypasses scheduleApi: the 1.5 s upstream gap would make a 10-song sample
 * take 15 s; this is a bounded side request, 1 attempt, small body.
 */
async function fetchSongTagTitles(songId, { timeoutMs = SONG_TAG_TIMEOUT_MS } = {}) {
  const id = String(songId == null ? '' : songId).trim();
  if (!/^\d{1,15}$/.test(id)) return [];
  const cacheKey = `v1\u0000${id}`;
  const cached = await songTagCache.get(cacheKey);
  if (cached && cached.fresh) return Array.isArray(cached.data) ? cached.data : [];

  let tags;
  try {
    const res = await rawRequest(`${NETEASE_API_BASE}${SONG_TAG_BLOCK_PATH}`, {
      method: 'POST',
      body: `songId=${encodeURIComponent(id)}`,
      headers: { ...API_HEADERS, 'Content-Type': 'application/x-www-form-urlencoded' },
      timeoutMs: Math.max(800, Math.min(SONG_TAG_TIMEOUT_MS, Number(timeoutMs) || SONG_TAG_TIMEOUT_MS)),
      maxBytes: 2 * 1024 * 1024,
      allowHttp: true,
    });
    if (res.status !== 200) return [];
    const text = res.body.toString('utf8').trim();
    if (!text) return [];
    const json = JSON.parse(text);
    if (!json || Number(json.code) !== 200) return [];
    tags = normalizeSongStyleTags(json);
  } catch (err) {
    log(`song tag fetch failed for ${id}: ${err && err.message ? err.message : err}`);
    return [];
  }
  try {
    await songTagCache.put(cacheKey, tags);
  } catch (err) {
    log(`song tag cache write failed [${id}]: ${err.message}`);
  }
  return tags;
}

async function enrichAlbumGenreTags(album) {
  if (!album || !Array.isArray(album.tracks) || !album.tracks.length) return album;
  if (Array.isArray(album.tags) && album.tags.length) return album;
  const tags = await collectSongStyleTags(album.tracks, (songId, opts) => fetchSongTagTitles(songId, opts), {
    maxTracks: SONG_TAG_MAX_TRACKS,
    concurrency: SONG_TAG_CONCURRENCY,
    budgetMs: SONG_TAG_BUDGET_MS,
    maxTags: SONG_TAG_MAX,
  });
  if (tags.length) album.tags = tags.slice(0, SONG_TAG_MAX);
  return album;
}

// ---------------------------------------------------------------------------
// Cover image proxy
// ---------------------------------------------------------------------------
const ALLOWED_COVER_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.music\.126\.net$/i;

function isAllowedCoverHost(hostname) {
  return typeof hostname === 'string' && ALLOWED_COVER_HOST.test(hostname);
}

function sniffImageType(bytes) {
  if (!bytes || bytes.length < 4) return '';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString('latin1') === 'ftyp' && ['avif', 'avis'].includes(bytes.subarray(8, 12).toString('latin1'))) return 'image/avif';
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  return '';
}

function normalizeImageContentType(headerValue, bytes) {
  const ct = String(headerValue || '').split(';')[0].trim().toLowerCase();
  if (ct.startsWith('image/')) return ct;
  const sniffed = sniffImageType(bytes);
  if (sniffed) return sniffed;
  return '';
}

async function fetchCoverUpstream(startUrl) {
  let current = startUrl;
  for (let hop = 0; hop < 3; hop++) {
    const res = await rawGet(current, {
      agent: cdnAgent,
      timeoutMs: 10000,
      maxBytes: COVER_MAX_BYTES,
      headers: {
        Referer: 'https://music.163.com/',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
    });
    const location = res.headers && res.headers.location;
    if ([301, 302, 303, 307, 308].includes(res.status) && location) {
      let next;
      try {
        next = new URL(location, current);
      } catch {
        throw new Error('bad_redirect');
      }
      if (next.protocol !== 'https:' || !isAllowedCoverHost(next.hostname)) throw new Error('redirect_to_disallowed_host');
      current = next.href;
      continue;
    }
    return res;
  }
  throw new Error('too_many_redirects');
}

// ---------------------------------------------------------------------------
// API handlers
// ---------------------------------------------------------------------------
async function handleHealth(req, res) {
  sendJson(req, res, 200, {
    ok: true,
    service: 'echos-netease-proxy',
    time: new Date().toISOString(),
  });
}

async function handleSearch(req, res, url) {
  const rawQuery = url.searchParams.get('q') ?? '';
  const query = rawQuery.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!query) {
    return sendJson(req, res, 400, { error: 'invalid_request', message: 'Missing search query parameter "q".' });
  }
  if (query.length > 100) {
    return sendJson(req, res, 400, { error: 'invalid_request', message: 'Search query is too long (max 100 characters).' });
  }
  const limit = clampInt(url.searchParams.get('limit'), SEARCH_DEFAULT_LIMIT, 1, SEARCH_MAX_LIMIT);
  const cacheKey = `v${NORMALIZATION_VERSION}\u0000${query}\u0000${limit}`;
  const what = `search "${query}" (limit ${limit})`;

  try {
    const result = await cacheThrough(searchCache, cacheKey, () =>
      fetchNeteaseJson(
        `/api/cloudsearch/pc?s=${encodeURIComponent(query)}&type=10&offset=0&limit=${limit}`,
        { what, parse: (json) => normalizeSearchResult(json, query, limit) }
      )
    );
    sendJson(req, res, 200, result.data, cacheHeaders(result));
  } catch (err) {
    log(`search failed for "${query}": ${err.message}`);
    sendJson(req, res, 502, {
      error: 'upstream_failed',
      message: `Could not search NetEase right now: ${err.message}`.slice(0, 240),
    });
  }
}

async function handleAlbum(req, res, albumIdRaw) {
  let albumId;
  try {
    albumId = decodeURIComponent(albumIdRaw);
  } catch {
    return sendJson(req, res, 400, { error: 'invalid_request', message: 'Malformed album id.' });
  }
  albumId = albumId.trim();
  if (!/^\d{1,15}$/.test(albumId)) {
    return sendJson(req, res, 400, { error: 'invalid_request', message: 'Album id must be a number.' });
  }
  try {
    const cacheKey = `v${NORMALIZATION_VERSION}\u0000${albumId}`;
    const result = await cacheThrough(albumCache, cacheKey, () =>
      fetchNeteaseJson(`/api/v1/album/${albumId}`, {
        what: `album ${albumId}`,
        parse: (json) => normalizeAlbumDetail(json, albumId),
      })
    );
    // Album API never returns tags; backfill 曲风 from songs when tags are empty.
    // Runs outside the album fetch so a tag outage never fails or poisons the album cache:
    // tagless albums re-check on later hits, and successful per-song results are cached 30d.
    const hadTags = Array.isArray(result.data.tags) && result.data.tags.length > 0;
    await enrichAlbumGenreTags(result.data);
    if (!hadTags && Array.isArray(result.data.tags) && result.data.tags.length) {
      try {
        const entry = await albumCache.put(cacheKey, result.data);
        if (entry && typeof entry.savedAt === 'number') result.savedAt = entry.savedAt;
      } catch (err) {
        log(`album tag re-cache failed [${albumId}]: ${err.message}`);
      }
    }
    sendJson(req, res, 200, { source: 'netease', album: result.data }, cacheHeaders(result));
  } catch (err) {
    if (err instanceof NotFoundError) {
      log(`album ${albumId}: not found upstream`);
      return sendJson(req, res, 404, {
        error: 'album_not_found',
        message: `Album ${albumId} was not found on NetEase.`,
        source: 'netease',
      });
    }
    log(`album ${albumId} failed: ${err.message}`);
    sendJson(req, res, 502, {
      error: 'upstream_failed',
      message: `Could not load album ${albumId} from NetEase right now: ${err.message}`.slice(0, 240),
    });
  }
}

async function handleCover(req, res, url) {
  const head = req.method === 'HEAD';
  const raw = url.searchParams.get('url');
  if (!raw) {
    return sendJson(req, res, 400, { error: 'invalid_request', message: 'Missing "url" query parameter.' });
  }
  let target;
  try {
    target = new URL(raw);
  } catch {
    return sendJson(req, res, 400, { error: 'invalid_request', message: 'Malformed cover URL.' });
  }
  if (target.protocol !== 'https:') {
    return sendJson(req, res, 400, { error: 'invalid_request', message: 'Only https cover URLs are allowed.' });
  }
  if (target.username || target.password || (target.port && target.port !== '443')) {
    return sendJson(req, res, 400, { error: 'invalid_request', message: 'Unsupported cover URL.' });
  }
  if (!isAllowedCoverHost(target.hostname)) {
    return sendJson(req, res, 403, { error: 'forbidden_host', message: 'Only *.music.126.net cover hosts are allowed.' });
  }
  const key = target.href;

  try {
    const result = await cacheThrough(coverCache, key, async () => {
      const upstream = await fetchCoverUpstream(key);
      if (upstream.status === 404) throw new NotFoundError('cover returned HTTP 404');
      if (upstream.status !== 200) throw new Error(`cover upstream HTTP ${upstream.status}`);
      if (!upstream.body || !upstream.body.length) throw new Error('cover upstream returned empty body');
      const contentType = normalizeImageContentType(upstream.headers && upstream.headers['content-type'], upstream.body);
      if (!contentType) throw new Error(`cover upstream returned non-image content-type "${(upstream.headers && upstream.headers['content-type']) || 'unknown'}"`);
      return { bytes: upstream.body, contentType };
    });

    const { bytes, contentType } = result.data;
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(200, {
      ...API_CORS,
      'Content-Type': contentType,
      'Content-Length': String(bytes.length),
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      ...cacheHeaders(result),
    });
    if (head) res.end();
    else res.end(bytes);
  } catch (err) {
    if (err instanceof NotFoundError) {
      return sendJson(req, res, 404, { error: 'cover_not_found', message: 'Cover image was not found upstream.' });
    }
    log(`cover failed: ${err.message} (${key.slice(0, 100)})`);
    sendJson(req, res, 502, {
      error: 'upstream_failed',
      message: `Could not load cover image: ${err.message}`.slice(0, 240),
    });
  }
}

// ---------------------------------------------------------------------------
// Real playback URLs
// NetEase's unauthenticated player endpoints answer `url: null` (fee/login gated), so
// playback is resolved through public URL resolvers and checked against the NetEase CDN
// allow-list before the browser is allowed to load it.
// ---------------------------------------------------------------------------
// qijieya currently returns full-length CDN files for all seed albums (including VIP-only
// tracks), while injahow commonly returns only a 30-second preview; gdstudio is kept as a
// middle fallback because its availability has been intermittent. Order is behavioural:
// official full -> qijieya (full) -> gdstudio -> injahow (may be a 30s preview).
const AUDIO_RESOLVERS = [
  {
    name: 'meting-qijieya',
    kind: 'redirect',
    build: (id) => `https://api.qijieya.cn/meting/?type=url&id=${encodeURIComponent(id)}`,
  },
  {
    name: 'gdstudio',
    kind: 'json',
    build: (id) => `https://music-api.gdstudio.xyz/api.php?types=url&id=${encodeURIComponent(id)}&source=netease&br=320`,
  },
  {
    name: 'meting-injahow',
    kind: 'redirect',
    build: (id) => `https://api.injahow.cn/meting/?type=url&id=${encodeURIComponent(id)}`,
  },
];

function isAllowedAudioHost(urlString) {
  try {
    const u = new URL(urlString);
    if (u.protocol !== 'https:') return false;
    return /(^|\.)music\.126\.net$/i.test(u.hostname) || /(^|\.)126\.net$/i.test(u.hostname);
  } catch {
    return false;
  }
}

async function resolveAudioFromSource(resolver, id) {
  const endpoint = resolver.build(id);
  const response = await rawGet(endpoint, {
    agent: resolverAgent,
    headers: { Referer: 'https://music.163.com/', Accept: '*/*' },
    timeoutMs: 8000,
    maxBytes: 256 * 1024,
  });

  if (resolver.kind === 'json') {
    if (response.status !== 200) throw new Error(`resolver HTTP ${response.status}`);
    let json;
    try {
      json = JSON.parse(response.body.toString('utf8'));
    } catch {
      throw new Error('resolver returned invalid JSON');
    }
    const direct = toHttpsUrl(json && json.url);
    if (!direct) throw new Error('resolver returned no url');
    if (!isAllowedAudioHost(direct)) throw new Error('resolver returned a non-NetEase host');
    return {
      url: direct,
      source: resolver.name,
      br: Number(json.br) || null,
      size: Number(json.size) || null,
    };
  }

  // Redirect resolvers answer 302 with a short-lived CDN URL in `Location`.
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers && response.headers.location;
    if (!location) throw new Error(`redirect resolver HTTP ${response.status} without Location`);
    let target;
    try {
      target = new URL(String(location), endpoint).href;
    } catch {
      throw new Error('redirect resolver returned an invalid Location');
    }
    target = toHttpsUrl(target);
    if (!target) throw new Error('redirect resolver returned an unusable Location');
    if (!isAllowedAudioHost(target)) throw new Error('redirect resolver returned a non-NetEase host');
    return { url: target, source: resolver.name, br: null, size: null };
  }

  // Some deployments answer 200 with JSON {url} instead of redirecting.
  if (response.status === 200) {
    try {
      const json = JSON.parse(response.body.toString('utf8'));
      const direct = toHttpsUrl(json && (json.url || json.data));
      if (direct && isAllowedAudioHost(direct)) {
        return { url: direct, source: resolver.name, br: Number(json.br) || null, size: Number(json.size) || null };
      }
    } catch {
      /* fall through */
    }
  }
  throw new Error(`resolver HTTP ${response.status}`);
}

async function handleAudioUrl(req, res, url) {
  const idRaw = (url.searchParams.get('id') ?? '').trim();
  if (!/^\d{1,15}$/.test(idRaw)) {
    return sendJson(req, res, 400, { error: 'invalid_request', message: 'Song id must be a number.' });
  }
  // `skip` lets the client bypass sources it already tried (resolver names, 'official', or 'all').
  const skip = new Set(
    String(url.searchParams.get('skip') ?? '')
      .split(',')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean)
  );
  if (skip.has('all')) {
    skip.add('official');
    for (const resolver of AUDIO_RESOLVERS) skip.add(resolver.name);
  }
  const tried = [];
  let trialCandidate = null;
  const officialSkipped = skip.has('official');
  // A signed-in listener uses the stored, server-side verified NetEase session. A VIP/entitled
  // account gets its full-length official URL here; a 30-second preview ("trial") is held back
  // and only returned if the public resolvers also fail to deliver a full track.
  const session = officialSkipped ? null : await loadSession();

  // 0) Signed-in listeners: official source FIRST. Anonymous listeners keep the old order
  //    (public resolvers first) because NetEase only serves them free tracks or previews.
  if (session) {
    const audience = `user-${(session.profile && session.profile.userId) || 'unknown'}`;
    try {
      // Audio URLs are signed and short-lived: never re-serve a stale cached URL after a failed
      // refresh, because the CDN will reject it (e.g. HTTP 403) and the client wastes a retry.
      const result = await cacheThrough(audioUrlCache, `${idRaw}|official|${audience}|${NETEASE_LEVEL}`, () =>
        lookupOfficialAudio(idRaw, session), { allowStale: false }
      );
      const lookup = result.data;
      if (lookup && lookup.kind === 'full' && lookup.entry && lookup.entry.url) {
        log(`audio-url ${idRaw}: official full-length source resolved (loggedIn=true; cache ${result.cache})`);
        return sendJson(req, res, 200, { id: idRaw, ...lookup.entry }, cacheHeaders(result));
      }
      if (lookup && lookup.kind === 'trial' && lookup.entry && lookup.entry.url) {
        trialCandidate = { entry: lookup.entry, cache: result };
        tried.push({ source: 'official', error: 'only a 30-second preview is available for this account' });
        log(`audio-url ${idRaw}: official source only offers a 30-second preview for this account; trying public sources first`);
      } else {
        tried.push({ source: 'official', error: 'no official URL for this track/account' });
        log(`audio-url ${idRaw}: no official URL (loggedIn=true)`);
      }
    } catch (err) {
      tried.push({ source: 'official', error: String((err && err.message) || err).slice(0, 160) });
      log(`audio-url ${idRaw} via official failed: ${(err && err.message) || err}`);
    }
  }

  // 1) Public resolvers: they are fast and already serve full tracks (including many
  //    VIP/copyright tracks) without needing the listener's NetEase session. They are the
  //    first choice for anonymous listeners and the fallback when the official lookup only
  //    produced a preview / nothing for a signed-in listener.
  for (const resolver of AUDIO_RESOLVERS) {
    if (skip.has(resolver.name)) continue;
    try {
      const result = await cacheThrough(audioUrlCache, `${idRaw}|${resolver.name}`, () => resolveAudioFromSource(resolver, idRaw), { allowStale: false });
      if (result.data && result.data.url) {
        // Additive fields only; the resolver's own url/source/br/size/etc. are kept as-is.
        const quality = describeResolverQuality(result.data.br);
        const payload = {
          id: idRaw,
          ...result.data,
          official: false,
          trial: false,
          ...(quality ? { quality } : {}),
        };
        return sendJson(req, res, 200, payload, cacheHeaders(result));
      }
      tried.push({ source: resolver.name, error: 'empty result' });
    } catch (err) {
      tried.push({ source: resolver.name, error: String((err && err.message) || err).slice(0, 160) });
      log(`audio-url ${idRaw} via ${resolver.name} failed: ${(err && err.message) || err}`);
    }
  }

  // 2) Anonymous listeners: official source as the backup. Free songs are full length; a
  //    30-second VIP preview is held back and only used if every resolver fails.
  if (!officialSkipped && !session) {
    const audience = 'anon';
    try {
      const result = await cacheThrough(audioUrlCache, `${idRaw}|official|${audience}|${NETEASE_LEVEL}`, () =>
        lookupOfficialAudio(idRaw, null), { allowStale: false }
      );
      const lookup = result.data;
      if (lookup && lookup.kind === 'full' && lookup.entry && lookup.entry.url) {
        log(`audio-url ${idRaw}: official full-length source resolved (loggedIn=false; cache ${result.cache})`);
        return sendJson(req, res, 200, { id: idRaw, ...lookup.entry }, cacheHeaders(result));
      }
      if (lookup && lookup.kind === 'trial' && lookup.entry && lookup.entry.url) {
        trialCandidate = { entry: lookup.entry, cache: result };
        tried.push({ source: 'official', error: 'only a 30-second preview is available for this track' });
        log(`audio-url ${idRaw}: official source only offers a 30-second preview; using it only if no resolver works`);
      } else {
        tried.push({ source: 'official', error: 'no official URL for this track/account' });
        log(`audio-url ${idRaw}: no official URL (loggedIn=false)`);
      }
    } catch (err) {
      tried.push({ source: 'official', error: String((err && err.message) || err).slice(0, 160) });
      log(`audio-url ${idRaw} via official failed: ${(err && err.message) || err}`);
    }
  }

  // 3) Last resort: an official 30-second preview (VIP songs without playback rights return
  //    a preview for anonymous and logged-in callers alike).
  if (trialCandidate) {
    log(`audio-url ${idRaw}: falling back to the official 30-second preview`);
    return sendJson(req, res, 200, { id: idRaw, ...trialCandidate.entry }, cacheHeaders(trialCandidate.cache));
  }

  return sendJson(req, res, 404, {
    error: 'audio_unavailable',
    message: 'No playable source could be resolved for this track right now.',
    id: idRaw,
    tried,
  });
}

async function handleSongUrl(req, res, url) {
  const idRaw = (url.searchParams.get('id') ?? '').trim();
  if (!/^\d{1,15}$/.test(idRaw)) {
    return sendJson(req, res, 400, { error: 'invalid_request', message: 'Song id must be a number.' });
  }
  try {
    const result = await cacheThrough(songUrlCache, idRaw, () =>
      fetchNeteaseJson(
        `/api/song/enhance/player/url?id=${idRaw}&ids=${encodeURIComponent(`[${idRaw}]`)}&br=320000`,
        {
          what: `song-url ${idRaw}`,
          maxAttempts: 2,
          budgetMs: 12000,
          parse: (json) => {
            const entry = Array.isArray(json.data) ? json.data.find((d) => d && String(d.id) === idRaw) || json.data[0] : null;
            const u = entry && typeof entry.url === 'string' ? entry.url.trim() : '';
            return { url: /^https?:\/\//i.test(u) ? u : null };
          },
        }
      )
    );
    sendJson(req, res, 200, { url: result.data.url ?? null }, cacheHeaders(result));
  } catch (err) {
    // Optional convenience endpoint: never fail the caller, just report null.
    log(`song-url ${idRaw} unavailable: ${err.message}`);
    sendJson(req, res, 200, { url: null });
  }
}

function readJsonRequest(req, maxBytes = 160 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new RecommendationStoreError('提交的内容太长了。'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try {
        const data = JSON.parse(text);
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object');
        resolve(data);
      } catch (err) {
        reject(new RecommendationStoreError('请求内容不是有效的 JSON。'));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

/* Local mode admin check: the only source of identity is the server's own stored NetEase
   session (written after a verified QR login); a client-supplied admin flag/token is ignored. */
async function requireLocalAdmin(options = {}) {
  const forbiddenMessage = options.forbiddenMessage || '只有站点作者可以管理专辑推荐。';
  const session = await loadSession();
  if (!session || !session.profile) {
    return { error: [401, { error: 'login_required', message: '请先登录网易云音乐。' }] };
  }
  if (String(session.profile.userId) !== ADMIN_NETEASE_ID) {
    return { error: [403, { error: 'forbidden', message: forbiddenMessage }] };
  }
  return { session };
}

/* --------------------------------------------------------------------------
   Community stats (visits + albums added today, Beijing day) + admin status
   -------------------------------------------------------------------------- */
async function handleCommunity(req, res, url, method) {
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  if (pathname === '/api/community/stats') {
    if (method === 'GET' || method === 'HEAD') {
      const stats = await getCommunityStats(process.env);
      return sendJson(req, res, 200, { ok: true, visits: stats.visits, albums: stats.albums });
    }
    if (method === 'POST') {
      const body = await readJsonRequest(req, 8 * 1024);
      const result = await recordCommunityEvent(process.env, body);
      return sendJson(req, res, 200, { ok: true, visits: result.visits, albums: result.albums, counted: result.counted });
    }
    return sendJson(req, res, 405, { error: 'method_not_allowed', message: 'Method not allowed.' }, { Allow: 'GET, POST, OPTIONS' });
  }

  if (pathname === '/api/community/admin') {
    if (method !== 'GET' && method !== 'HEAD') {
      return sendJson(req, res, 405, { error: 'method_not_allowed', message: 'Method not allowed.' }, { Allow: 'GET, HEAD, OPTIONS' });
    }
    const auth = await requireLocalAdmin({ forbiddenMessage: '当前账号不是站点管理员。' });
    if (auth.error) return sendJson(req, res, auth.error[0], auth.error[1]);
    return sendJson(req, res, 200, { ok: true, admin: true, profile: auth.session.profile });
  }

  return sendJson(req, res, 404, { error: 'not_found', message: `Unknown API route: ${method} ${url.pathname}` });
}

/* --------------------------------------------------------------------------
   Changelog (public read; writes require the server-verified site author)
   -------------------------------------------------------------------------- */
const LOCAL_CHANGELOG_ADMIN = { forbiddenMessage: '只有站点作者可以管理更新日志。' };

async function handleChangelog(req, res, url, method) {
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  if (pathname === '/api/changelog') {
    if (method === 'GET' || method === 'HEAD') {
      const entries = await listChangelog(process.env);
      return sendJson(req, res, 200, { ok: true, entries });
    }
    if (method === 'POST') {
      const auth = await requireLocalAdmin(LOCAL_CHANGELOG_ADMIN);
      if (auth.error) return sendJson(req, res, auth.error[0], auth.error[1]);
      const body = await readJsonRequest(req);
      const entry = await createChangelogEntry(process.env, body);
      return sendJson(req, res, 201, { ok: true, entry });
    }
    return sendJson(req, res, 405, { error: 'method_not_allowed', message: 'Method not allowed.' }, { Allow: 'GET, POST, OPTIONS' });
  }

  const idMatch = /^\/api\/changelog\/([^/]+)$/.exec(pathname);
  if (idMatch) {
    if (method !== 'PATCH' && method !== 'PUT' && method !== 'DELETE') {
      return sendJson(req, res, 405, { error: 'method_not_allowed', message: 'Method not allowed.' }, { Allow: 'PATCH, PUT, DELETE, OPTIONS' });
    }
    const auth = await requireLocalAdmin(LOCAL_CHANGELOG_ADMIN);
    if (auth.error) return sendJson(req, res, auth.error[0], auth.error[1]);
    let id = '';
    try {
      id = decodeURIComponent(idMatch[1]).trim();
    } catch (err) {
      id = '';
    }
    if (!id) return sendJson(req, res, 400, { error: 'invalid_request', message: '更新日志 ID 不正确。' });
    if (method === 'DELETE') {
      const result = await deleteChangelogEntry(process.env, id);
      return sendJson(req, res, 200, { ok: true, deleted: result.id });
    }
    const body = await readJsonRequest(req);
    const entry = await updateChangelogEntry(process.env, id, body);
    return sendJson(req, res, 200, { ok: true, entry });
  }

  return sendJson(req, res, 404, { error: 'not_found', message: `Unknown API route: ${method} ${url.pathname}` });
}

async function handleRecommendations(req, res, url, method) {
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const isAdminList = pathname === '/api/recommendations/admin';
  const idMatch = /^\/api\/recommendations\/([^/]+)$/.exec(pathname);

  if ((pathname === '/api/recommendations' || pathname === '/api/recommendations/admin') && method === 'GET') {
    let all;
    try {
      all = await readRecommendations(process.env);
    } catch (err) {
      throw err;
    }
    const now = new Date();
    const today = todayBeijing(now);
    if (isAdminList) {
      const auth = await requireLocalAdmin();
      if (auth.error) return sendJson(req, res, auth.error[0], auth.error[1]);
      return sendJson(req, res, 200, {
        ok: true,
        today,
        recommendations: sortRecommendations(decorateRecommendations(all)).map((rec) => ({ ...rec, published: isPublished(rec, now) })),
      });
    }
    return sendJson(req, res, 200, { ok: true, today, recommendations: publicRecommendations(all, now) });
  }

  if (pathname === '/api/recommendations' && method === 'POST') {
    const auth = await requireLocalAdmin();
    if (auth.error) return sendJson(req, res, auth.error[0], auth.error[1]);
    const body = await readJsonRequest(req);
    const rec = normalizeRecommendationInput(body, null);
    const all = await readRecommendations(process.env);
    all.push(rec);
    await writeRecommendations(process.env, all);
    const now = new Date();
    const recommendation = decorateRecommendations(all).find((r) => r && String(r.id) === String(rec.id)) || { ...rec, ordinal: 1 };
    return sendJson(req, res, 201, {
      ok: true,
      recommendation: { ...recommendation, published: isPublished(recommendation, now) },
      today: todayBeijing(now),
    });
  }

  if (idMatch && (method === 'PUT' || method === 'DELETE')) {
    const auth = await requireLocalAdmin();
    if (auth.error) return sendJson(req, res, auth.error[0], auth.error[1]);
    const id = decodeURIComponent(idMatch[1]);
    const all = await readRecommendations(process.env);
    const index = all.findIndex((r) => r && String(r.id) === id);
    if (index < 0) return sendJson(req, res, 404, { error: 'not_found', message: '没有找到这条推荐。' });
    if (method === 'DELETE') {
      all.splice(index, 1);
      await writeRecommendations(process.env, all);
      return sendJson(req, res, 200, { ok: true, id, today: todayBeijing() });
    }
    const body = await readJsonRequest(req);
    const updated = normalizeRecommendationInput(body, all[index]);
    all[index] = updated;
    await writeRecommendations(process.env, all);
    const now = new Date();
    const recommendation = decorateRecommendations(all).find((r) => r && String(r.id) === String(updated.id)) || { ...updated, ordinal: 1 };
    return sendJson(req, res, 200, {
      ok: true,
      recommendation: { ...recommendation, published: isPublished(recommendation, now) },
      today: todayBeijing(now),
    });
  }

  return sendJson(req, res, 405, { error: 'method_not_allowed', message: 'Method not allowed.' }, { Allow: 'GET, POST, PUT, DELETE, OPTIONS' });
}

async function handleApi(req, res, url, method) {
  if (method === 'OPTIONS') {
    res.writeHead(204, { ...API_CORS, 'Content-Length': '0' });
    res.end();
    return;
  }
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const isRecommendationPath = pathname === '/api/recommendations' ||
    pathname === '/api/recommendations/admin' ||
    /^\/api\/recommendations\/[^/]+$/.test(pathname);
  const isCommunityPath = pathname === '/api/community/stats' || pathname === '/api/community/admin';
  const isChangelogPath = pathname === '/api/changelog' || /^\/api\/changelog\/[^/]+$/.test(pathname);
  if (method !== 'GET' && method !== 'HEAD' && !isRecommendationPath && !isCommunityPath && !isChangelogPath) {
    return sendJson(
      req,
      res,
      405,
      { error: 'method_not_allowed', message: 'Method not allowed.' },
      { Allow: 'GET, HEAD, OPTIONS' }
    );
  }

  if (isRecommendationPath) return handleRecommendations(req, res, url, method);
  if (isCommunityPath) return handleCommunity(req, res, url, method);
  if (isChangelogPath) return handleChangelog(req, res, url, method);

  if (pathname === '/api/health') return handleHealth(req, res);

  if (pathname === '/api/netease/search') return handleSearch(req, res, url);

  // Library manager「根据网易云歌单或收藏生成唱片库」 (see the import section below)
  if (pathname === '/api/netease/playlist') return handleNeteasePlaylist(req, res, url);
  if (pathname === '/api/netease/user-albums') return handleNeteaseUserAlbums(req, res, url);
  if (pathname === '/api/netease/albums') return handleAlbumsBulk(req, res, url);

  const albumMatch = /^\/api\/netease\/album\/([^/]+)$/.exec(pathname);
  if (albumMatch) return handleAlbum(req, res, albumMatch[1]);

  if (pathname === '/api/netease/cover') return handleCover(req, res, url);

  if (pathname === '/api/netease/login/qr/key') return handleNeteaseQrKey(req, res);
  if (pathname === '/api/netease/login/qr/check') return handleNeteaseQrCheck(req, res, url);
  if (pathname === '/api/netease/login/status') return handleNeteaseLoginStatus(req, res);
  if (pathname === '/api/netease/logout') return handleNeteaseLogout(req, res);

  if (pathname === '/api/netease/song-url') return handleSongUrl(req, res, url);

  if (pathname === '/api/netease/audio-url') return handleAudioUrl(req, res, url);

  return sendJson(req, res, 404, { error: 'not_found', message: `Unknown API route: ${method} ${url.pathname}` });
}

// ---------------------------------------------------------------------------
// NetEase playlist / collected-albums import (library generator, 1.1.3)
// ---------------------------------------------------------------------------
// Backs the 「根据网易云歌单或收藏生成唱片库」 flow in the library manager:
//   GET /api/netease/playlist?id=<id>      playlist meta + albums in song order
//   GET /api/netease/user-albums?uid=<id>  the logged-in user's collected albums
//   GET /api/netease/albums?ids=a,b,c      album details (normalized, cached)
// These do NOT go through the shared scheduleApi queue: an import needs one
// playlist call plus hundreds of album detail reads, and waiting the 1.5 s search
// gap between every one would make it unusable. Instead they use a small
// dedicated worker pool with 90 ms pacing and a short retry on rate-limit
// replies. Album details are written to the SAME v5 album cache that
// /api/netease/album/<id> reads, so a later add/search of the same album is a
// cache HIT. Genre enrichment and palette extraction are intentionally skipped
// for bulk imports (the album still renders with the default palette).
const NETEASE_IMPORT_URL = 'https://music.163.com';
const NETEASE_IMPORT_TIMEOUT_MS = 8000;
const NETEASE_IMPORT_GAP_MS = 35; // pacing between import upstream request starts
const NETEASE_IMPORT_CONCURRENCY = 4; // album detail workers per bulk request
const NETEASE_IMPORT_MAX_IDS = 12; // album ids accepted by /api/netease/albums
const NETEASE_SONG_DETAIL_CHUNK = 400; // tracks per /api/v3/song/detail POST
const NETEASE_IMPORT_MAX_TRACKS = 20000; // safety cap on a playlist's track list
const NETEASE_IMPORT_MAX_PAGES = 20; // safety cap on album sublist pages

let neteaseImportNextAt = 0;
let neteaseImportGate = Promise.resolve();
/** Space import upstream request starts by at least NETEASE_IMPORT_GAP_MS. */
function neteaseImportPace() {
  const run = neteaseImportGate.then(async () => {
    const wait = neteaseImportNextAt - Date.now();
    if (wait > 0) await sleep(wait);
    neteaseImportNextAt = Date.now() + NETEASE_IMPORT_GAP_MS;
  });
  neteaseImportGate = run.catch(() => {});
  return run;
}

/** Session cookie for import reads, or '' when logged out. Never logged. */
async function neteaseImportCookie() {
  try {
    const session = await loadSession();
    return session && session.cookies ? cookieHeaderFor(session.cookies) : '';
  } catch (err) {
    return '';
  }
}

/** Call a music.163.com web API endpoint directly for an import (unthrottled). */
async function neteaseImportJson(pathOrUrl, { method = 'GET', form = null, cookie = '', timeoutMs = NETEASE_IMPORT_TIMEOUT_MS, maxBytes = 4 * 1024 * 1024, retries = 2 } = {}) {
  const body = form == null ? null : typeof form === 'string' ? form : new URLSearchParams(form).toString();
  const url = /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : `${NETEASE_IMPORT_URL}${pathOrUrl}`;
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const headers = { ...NETEASE_API_HEADERS };
      if (cookie) headers.Cookie = cookie;
      if (body != null) headers['Content-Type'] = 'application/x-www-form-urlencoded';
      await neteaseImportPace();
      const response = await rawRequest(url, { method, body, headers, timeoutMs, maxBytes, allowHttp: true });
      const text = response.body.toString('utf8').trim();
      if (response.status !== 200) throw new Error(`import upstream HTTP ${response.status}${text ? ` (${text.slice(0, 60).replace(/\s+/g, ' ')})` : ''}`);
      if (!text) throw new Error('import upstream returned an empty body');
      let json;
      try {
        json = JSON.parse(text);
      } catch (err) {
        throw new Error('import upstream returned invalid JSON');
      }
      if (json && typeof json === 'object' && json.code != null) {
        const code = Number(json.code);
        if (code === 404) {
          const missing = new Error('upstream reported code 404');
          missing.notFound = true;
          throw missing;
        }
        if (code !== 200 && code !== 0) {
          throw new Error(`NetEase code ${json.code}${json.msg ? ` (${String(json.msg).slice(0, 60)})` : ''}`);
        }
      }
      return json;
    } catch (err) {
      if (err && err.notFound) throw err; // don't retry a missing resource
      lastErr = err;
      if (attempt < retries) await sleep(450 + attempt * 650 + Math.floor(Math.random() * 250));
    }
  }
  throw lastErr || new Error('import upstream unavailable');
}

/** Playlist detail (full trackIds order) + song details -> albums in first-appearance order. */
async function handleNeteasePlaylist(req, res, url) {
  const playlistId = String(url.searchParams.get('id') || '').trim();
  if (!/^\d{1,15}$/.test(playlistId)) {
    return sendJson(req, res, 400, { error: 'invalid_playlist_id', message: '歌单 ID 格式不正确。' });
  }
  const cookie = await neteaseImportCookie();
  try {
    const detail = await neteaseImportJson(`/api/v6/playlist/detail?id=${playlistId}&n=1&s=8`, { cookie, maxBytes: 8 * 1024 * 1024 });
    const playlist = detail && detail.playlist;
    const code = Number(detail && detail.code);
    if (!playlist || !playlist.id || code === 404) {
      return sendJson(req, res, 404, { error: 'playlist_not_found', message: '没有找到这个网易云歌单，请检查链接或 ID。' });
    }
    // `trackIds` holds the complete order; `tracks` in this response is only a preview.
    const trackIds = [];
    const seenTrack = new Set();
    for (const item of Array.isArray(playlist.trackIds) ? playlist.trackIds : []) {
      const id = toId(item && typeof item === 'object' ? item.id : item);
      if (!id || seenTrack.has(id)) continue;
      seenTrack.add(id);
      trackIds.push(id);
      if (trackIds.length >= NETEASE_IMPORT_MAX_TRACKS) break;
    }
    // Map songs -> albums in song order. One POST per 400 tracks (~850 KB).
    const albums = [];
    const seenAlbum = new Set();
    let songsResolved = 0;
    for (let i = 0; i < trackIds.length && albums.length < NETEASE_IMPORT_MAX_TRACKS; i += NETEASE_SONG_DETAIL_CHUNK) {
      const chunk = trackIds.slice(i, i + NETEASE_SONG_DETAIL_CHUNK);
      const form = `c=${encodeURIComponent(JSON.stringify(chunk.map((id) => ({ id }))))}`;
      const json = await neteaseImportJson('/api/v3/song/detail', { method: 'POST', form, cookie, maxBytes: 8 * 1024 * 1024, timeoutMs: 15000 });
      const byId = new Map();
      for (const song of Array.isArray(json.songs) ? json.songs : []) {
        const sid = toId(song && song.id);
        if (sid) byId.set(sid, song);
      }
      for (const tid of chunk) {
        const song = byId.get(tid);
        if (!song) continue;
        songsResolved += 1;
        const al = song.al && typeof song.al === 'object' ? song.al : {};
        const albumId = toId(al.id);
        if (!albumId || seenAlbum.has(albumId)) continue;
        seenAlbum.add(albumId);
        albums.push({
          id: albumId,
          name: cleanText(al.name) || '未知专辑',
          cover: toHttpsUrl(al.picUrl || al.blurPicUrl),
        });
      }
    }
    // Creator first, then every collaborator of a shared playlist, deduped.
    const creator = playlist.creator && typeof playlist.creator === 'object' ? playlist.creator : {};
    const contributors = [];
    const seenContrib = new Set();
    const addContributor = (user) => {
      if (!user || typeof user !== 'object') return;
      const nickname = cleanText(user.nickname);
      if (!nickname) return;
      const userId = toId(user.userId);
      const key = userId || `name:${nickname}`;
      if (seenContrib.has(key)) return;
      seenContrib.add(key);
      contributors.push({ userId, nickname });
    };
    addContributor(creator);
    for (const user of Array.isArray(playlist.sharedUsers) ? playlist.sharedUsers : []) addContributor(user);
    const tags = (Array.isArray(playlist.tags) ? playlist.tags : []).map(cleanText).filter(Boolean);
    const shared = contributors.length > 1 || (Array.isArray(playlist.sharedUsers) && playlist.sharedUsers.length > 0);
    sendJson(req, res, 200, {
      source: 'netease',
      playlist: {
        id: toId(playlist.id),
        name: cleanText(playlist.name) || '',
        creator: { userId: toId(creator.userId), nickname: cleanText(creator.nickname) || '' },
        tags,
        description: cleanText(playlist.description) || '',
        trackCount: Number(playlist.trackCount) > 0 ? Math.trunc(Number(playlist.trackCount)) : trackIds.length,
        specialType: Number(playlist.specialType) || 0,
      },
      contributors,
      author: contributors.map((c) => c.nickname).join(' / '),
      shared,
      albums,
      skippedTracks: Math.max(0, trackIds.length - songsResolved),
    });
  } catch (err) {
    if (err && err.notFound) {
      return sendJson(req, res, 404, { error: 'playlist_not_found', message: '没有找到这个网易云歌单，请检查链接或 ID。' });
    }
    log(`netease playlist ${playlistId} failed: ${err.message}`);
    sendJson(req, res, 502, { error: 'upstream_failed', message: '暂时无法读取网易云歌单，请稍后再试。' });
  }
}

/** The logged-in session's collected albums (NetEase has no public API for other users). */
async function handleNeteaseUserAlbums(req, res, url) {
  /* uid is optional: without it the handler reads the currently logged-in
     account's own favorite albums (NetEase's /api/album/sublist is self-only,
     there is no public API for another user's favorites). */
  const uid = String(url.searchParams.get('uid') || '').trim();
  if (uid && !/^\d{1,15}$/.test(uid)) {
    return sendJson(req, res, 400, { error: 'invalid_user_id', message: '用户 ID 格式不正确。' });
  }
  const session = await loadSession();
  const cookie = session && session.cookies ? cookieHeaderFor(session.cookies) : '';
  if (!cookie) {
    return sendJson(req, res, 401, {
      error: 'login_required',
      message: '读取网易云收藏专辑需要先登录：请在 Echos 中扫码登录网易云音乐后再试。',
    });
  }
  const profile = session && session.profile ? session.profile : null;
  const selfId = profile && profile.userId != null ? String(profile.userId) : '';
  if (uid && (!selfId || selfId !== uid)) {
    const who = profile && profile.nickname
      ? `当前 Echos 登录的网易云账号是「${profile.nickname}」（ID ${selfId}）`
      : '当前 Echos 登录的网易云账号不是这个用户';
    return sendJson(req, res, 403, {
      error: 'user_not_accessible',
      message: `网易云没有公开接口可以读取其他用户收藏的专辑，只能读取当前登录账号自己的收藏（${who}）。请登录该用户（ID ${uid}）的网易云账号后再试。`,
    });
  }
  if (!selfId) {
    return sendJson(req, res, 401, {
      error: 'login_required',
      message: '读取网易云收藏专辑需要先登录：请在 Echos 中扫码登录网易云音乐后再试。',
    });
  }
  try {
    const albums = [];
    const seen = new Set();
    let offset = 0;
    let hasMore = true;
    let pages = 0;
    while (hasMore && pages < NETEASE_IMPORT_MAX_PAGES) {
      const json = await neteaseImportJson(`/api/album/sublist?limit=500&offset=${offset}&total=true`, { cookie, maxBytes: 4 * 1024 * 1024, timeoutMs: 10000 });
      const list = Array.isArray(json.data) ? json.data : [];
      for (const item of list) {
        const album = normalizeAlbumSummary(item || {});
        if (!album.id || !/^\d{1,15}$/.test(album.id) || seen.has(album.id)) continue;
        seen.add(album.id);
        albums.push({ id: album.id, name: album.name, artist: album.artist, artists: album.artists, cover: album.cover, year: album.year });
      }
      offset += list.length;
      hasMore = json.hasMore === true || json.more === true;
      pages += 1;
      if (!list.length) break;
      if (offset > 5000) break;
    }
    sendJson(req, res, 200, {
      source: 'netease',
      user: { userId: selfId, nickname: (profile && profile.nickname) || `网易云用户 ${selfId}` },
      albums,
      count: albums.length,
      truncated: hasMore,
    });
  } catch (err) {
    log(`netease user albums ${uid || selfId} failed: ${err.message}`);
    sendJson(req, res, 502, { error: 'upstream_failed', message: '暂时无法读取网易云收藏，请稍后再试。' });
  }
}

/** Album detail for a bulk import: reuse the v5 album cache, otherwise fetch + normalize + cache. */
async function fetchAlbumDetailForImport(albumId) {
  const cacheKey = `v${NORMALIZATION_VERSION}\u0000${albumId}`;
  const cached = await albumCache.get(cacheKey);
  if (cached && cached.fresh && cached.data) return cached.data;
  const json = await neteaseImportJson(`/api/v1/album/${albumId}`, { maxBytes: 4 * 1024 * 1024 });
  if (Number(json && json.code) !== 200) throw new Error(`NetEase code ${json && json.code != null ? json.code : '?'}`);
  const album = normalizeAlbumDetail(json, albumId);
  try {
    await albumCache.put(cacheKey, album);
  } catch (err) {
    log(`album cache write failed [${albumId}]: ${err.message}`);
  }
  return album;
}

/** Batch album details for the generated library: GET /api/netease/albums?ids=a,b,c (<= 12 ids). */
async function handleAlbumsBulk(req, res, url) {
  const ids = [];
  for (const part of String(url.searchParams.get('ids') || '').split(',')) {
    const id = part.trim();
    if (!id) continue;
    if (!/^\d{1,15}$/.test(id)) {
      return sendJson(req, res, 400, { error: 'invalid_request', message: 'Album ids must be numbers.' });
    }
    if (!ids.includes(id)) ids.push(id);
  }
  if (!ids.length) return sendJson(req, res, 400, { error: 'invalid_request', message: 'Missing album ids.' });
  if (ids.length > NETEASE_IMPORT_MAX_IDS) {
    return sendJson(req, res, 400, { error: 'invalid_request', message: `At most ${NETEASE_IMPORT_MAX_IDS} album ids per request.` });
  }
  const albums = {};
  const failed = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < ids.length) {
      const id = ids[cursor];
      cursor += 1;
      try {
        albums[id] = await fetchAlbumDetailForImport(id);
      } catch (err) {
        log(`bulk album ${id} failed: ${err.message}`);
        failed.push({ id, error: String((err && err.message) || err).slice(0, 160) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(NETEASE_IMPORT_CONCURRENCY, ids.length) }, worker));
  if (failed.length === ids.length) {
    return sendJson(req, res, 502, { error: 'upstream_failed', message: '暂时无法从网易云载入这些专辑，请稍后再试。', failed });
  }
  sendJson(req, res, 200, { source: 'netease', albums, failed });
}

// ---------------------------------------------------------------------------
// NetEase account login (QR scan) + official full-length playback
// ---------------------------------------------------------------------------
// The site logs into the user's own NetEase Cloud Music account by QR scan:
//   1. POST interface.music.163.com/api/login/qrcode/unikey  (form type=3) -> unikey
//   2. POST interface.music.163.com/api/login/qrcode/client/login (form key, type=3)
//      -> code 800 expired / 801 waiting / 802 scanned / 803 authorized
// On 803 NetEase hands out the login session as cookies (MUSIC_U, __csrf_token, ...)
// in Set-Cookie headers and/or a `cookie` field in the body. Those cookies are kept
// only in a server-side session file and are never sent to the browser or logged.
// Authenticated playback then calls the official Web API with that Cookie:
//   POST music.163.com/api/song/enhance/player/url/v1 (form ids, level, encodeType)
// The encrypted `/weapi/*` endpoints answered HTTP 200 with empty bodies from our
// test environment, while these plain official `/api/*` endpoints work with Cookie
// auth, so no request crypto is needed here.
// ---------------------------------------------------------------------------

const NETEASE_ACCOUNT_PATH = '/api/w/nuser/account/get';
const NETEASE_SONG_URL_PATH = '/api/song/enhance/player/url/v1';
const NETEASE_QR_KEY_PATH = '/api/login/qrcode/unikey';
const NETEASE_QR_POLL_PATH = '/api/login/qrcode/client/login';
const NETEASE_LOGIN_UA = `${BROWSER_UA} NeteaseMusicDesktop/3.0.18`; // the unikey endpoint insists on the desktop client UA
const NETEASE_LOGIN_HEADERS = {
  'User-Agent': NETEASE_LOGIN_UA,
  Accept: 'application/json, text/plain, */*',
  'Content-Type': 'application/x-www-form-urlencoded',
  Origin: 'https://music.163.com',
  Referer: 'https://music.163.com/',
};
const NETEASE_API_HEADERS = {
  'User-Agent': BROWSER_UA,
  Accept: 'application/json, text/plain, */*',
  Origin: 'https://music.163.com',
  Referer: 'https://music.163.com/',
};
const NETEASE_AUTH_TIMEOUT_MS = 8000; // QR create/poll and account checks
const NETEASE_OFFICIAL_TIMEOUT_MS = 5000; // keep a slow official lookup from stalling the resolver fallback
const NETEASE_QR_MAX_AGE_MS = 10 * 60 * 1000; // stop tracking abandoned QR keys after 10 minutes
const NETEASE_QR_MAX_TRACKED = 100;
const NETEASE_QR_KEY_RE = /^[A-Za-z0-9_-]{8,128}$/; // unikeys are UUIDs; reject anything odd before it reaches a URL/form
const QR_CODE_MESSAGES = {
  800: '二维码已过期，请重新获取。',
  801: '等待扫码',
  802: '已扫码，请在手机上确认',
  803: '登录成功',
};
const OFFICIAL_QUALITY_NAMES = {
  standard: '标准',
  higher: '较高',
  exhigh: '极高',
  lossless: '无损',
  hires: 'Hi-Res',
  jyeffect: '沉浸环绕声',
  jymaster: '超清母带',
  sky: '沉浸声',
  vivid: '臻品音质',
};

// --- cookie jar helpers (cookies never leave the server) --------------------
/** RFC 6265-ish cookie name: token characters only, and never the __proto__ setter. */
function cookieNameAllowed(name) {
  return name !== '__proto__' && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name);
}

/** Cookie values must stay header-safe (no controls, whitespace or ';'). */
function cookieValueAllowed(value) {
  return typeof value === 'string' && value.length <= 4096 && !/[\u0000-\u0020\u007f;]/.test(value);
}

function parseCookiePair(segment) {
  const text = String(segment || '').trim();
  const eq = text.indexOf('=');
  if (eq <= 0) return null;
  const name = text.slice(0, eq).trim();
  const value = text.slice(eq + 1).trim();
  if (!cookieNameAllowed(name) || !cookieValueAllowed(value)) return null;
  return [name, value];
}

/** Merge a `Cookie`-style string ("a=1; b=2") into a jar object. */
function absorbCookieHeaderString(jar, headerValue) {
  if (typeof headerValue !== 'string') return;
  for (const part of headerValue.split(';')) {
    const pair = parseCookiePair(part);
    if (pair) jar[pair[0]] = pair[1];
  }
}

/** Merge response Set-Cookie headers into a jar object (attributes like Path/Expires are dropped). */
function absorbSetCookieHeaders(jar, headers) {
  const raw = headers && headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const line of list) {
    if (typeof line !== 'string') continue;
    const pair = parseCookiePair(line.split(';', 1)[0]);
    if (pair) jar[pair[0]] = pair[1];
  }
}

/** Some NetEase login responses also carry the session in a `cookie` / `cookies` body field. */
function absorbBodyCookies(jar, json) {
  if (!json || typeof json !== 'object') return;
  for (const field of ['cookie', 'cookies']) {
    const value = json[field];
    if (typeof value === 'string') absorbCookieHeaderString(jar, value);
    else if (Array.isArray(value)) {
      for (const item of value) if (typeof item === 'string') absorbCookieHeaderString(jar, item);
    }
  }
}

function cookieHeaderFor(cookies) {
  const parts = [];
  if (cookies && typeof cookies === 'object') {
    for (const [name, value] of Object.entries(cookies)) {
      if (cookieNameAllowed(name) && cookieValueAllowed(value) && value !== '') parts.push(`${name}=${value}`);
    }
  }
  return parts.join('; ');
}

function sanitizeCookieJar(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [name, value] of Object.entries(input)) {
    if (cookieNameAllowed(name) && cookieValueAllowed(value)) out[name] = value;
  }
  return out;
}

/** Whitelist + normalize the account profile we expose to the browser (no cookies, no raw account blob). */
function normalizeAccountProfile(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const numericId = Number(raw.userId);
  const userId = Number.isSafeInteger(numericId) && numericId > 0 ? numericId : cleanText(String(raw.userId ?? '')).slice(0, 64);
  if (!userId) return null;
  const vipTypeRaw = Number(raw.vipType);
  const vipType = Number.isFinite(vipTypeRaw) ? vipTypeRaw : 0;
  return {
    userId,
    nickname: cleanText(String(raw.nickname ?? '')).slice(0, 80) || `网易云用户 ${userId}`,
    avatarUrl: toHttpsUrl(raw.avatarUrl) || '',
    backgroundUrl: toHttpsUrl(raw.backgroundUrl) || '',
    signature: cleanText(String(raw.signature ?? '')).slice(0, 200),
    vipType,
    isVip: vipType > 0,
  };
}

// --- session persistence (.cache/netease/session.json, best effort 0600) ---
// sessionState caches the file content; sessionEpoch invalidates an in-flight load when
// the login is replaced or cleared meanwhile. Never log or return the cookie values.
const sessionState = { loaded: false, value: null };
let sessionLoadPromise = null;
let sessionEpoch = 0;

async function readSessionFile() {
  let parsed;
  try {
    parsed = JSON.parse(await fsp.readFile(NETEASE_SESSION_FILE, 'utf8'));
  } catch (err) {
    if (err && err.code !== 'ENOENT') log('netease session file is unreadable; treating as logged out');
    return null;
  }
  const cookies = sanitizeCookieJar(parsed && parsed.cookies);
  if (!cookies.MUSIC_U) {
    log('netease session file has no MUSIC_U; treating as logged out');
    return null;
  }
  const verifiedAt = Number(parsed && parsed.verifiedAt);
  return {
    cookies,
    profile: normalizeAccountProfile(parsed && parsed.profile),
    verifiedAt: Number.isFinite(verifiedAt) ? verifiedAt : 0,
    savedAt: Number(parsed && parsed.savedAt) || 0,
  };
}

/** Stored session (cookies + cached profile) or null. Read from disk once, then memory-cached. */
async function loadSession() {
  if (sessionState.loaded) return sessionState.value;
  if (!sessionLoadPromise) {
    const epoch = sessionEpoch;
    sessionLoadPromise = (async () => {
      const loaded = await readSessionFile();
      if (sessionEpoch === epoch) {
        sessionState.value = loaded;
        sessionState.loaded = true;
      }
      return sessionState.value;
    })().finally(() => {
      sessionLoadPromise = null;
    });
  }
  return sessionLoadPromise;
}

/** Persist a verified login (cookies + sanitized profile) in memory and in the 0600 session file. */
async function persistSession(cookies, profile) {
  const safeCookies = sanitizeCookieJar(cookies);
  if (!safeCookies.MUSIC_U) throw new Error('session without MUSIC_U');
  const now = Date.now();
  const session = { cookies: safeCookies, profile: normalizeAccountProfile(profile), verifiedAt: now, savedAt: now };
  sessionEpoch += 1;
  sessionState.loaded = true;
  sessionState.value = session;
  try {
    await atomicWriteFile(
      NETEASE_SESSION_FILE,
      `${JSON.stringify(
        { version: 1, savedAt: now, verifiedAt: now, profile: session.profile, cookies: session.cookies },
        null,
        2
      )}\n`
    );
    await fsp.chmod(NETEASE_SESSION_FILE, 0o600).catch(() => {});
  } catch (err) {
    log(`netease session file could not be written (${(err && err.code) || 'error'}); keeping the login in memory only`);
  }
  return session;
}

/** Clear the in-memory login and the session file. With `expected`, only clear that same session object. */
async function clearSession(expected = null) {
  if (expected && sessionState.value !== expected) return false;
  sessionEpoch += 1;
  sessionState.loaded = true;
  sessionState.value = null;
  try {
    await fsp.rm(NETEASE_SESSION_FILE, { force: true });
  } catch (err) {
    log(`netease session file could not be removed (${(err && err.code) || 'error'})`);
  }
  return true;
}

// --- upstream calls ---------------------------------------------------------
let lastLoginStart = 0;
let loginQueue = Promise.resolve();

/** Serialize interface.music.163.com login calls with a small minimum gap (QR polls arrive every ~2s). */
function scheduleLoginApi(task) {
  const run = async () => {
    const wait = lastLoginStart + NETEASE_LOGIN_MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastLoginStart = Date.now();
    return task();
  };
  const p = loginQueue.then(run, run);
  loginQueue = p.then(
    () => {},
    () => {}
  );
  return p;
}

/**
 * POST a form to the login host and parse the JSON reply. Returns { json, headers }.
 * Errors deliberately never include response-body snippets: a 803 body may contain session cookies.
 */
async function neteaseLoginPost(pathname, fields, { cookie = null } = {}) {
  const body = new URLSearchParams(fields).toString();
  const headers = { ...NETEASE_LOGIN_HEADERS };
  if (cookie) headers.Cookie = cookie;
  const response = await scheduleLoginApi(() =>
    rawRequest(`${NETEASE_LOGIN_BASE}${pathname}`, {
      method: 'POST',
      body,
      headers,
      timeoutMs: NETEASE_AUTH_TIMEOUT_MS,
      maxBytes: 256 * 1024,
      allowHttp: true,
    })
  );
  if (response.status !== 200) throw new Error(`login upstream HTTP ${response.status}`);
  const text = response.body.toString('utf8').trim();
  if (!text) throw new Error('login upstream returned an empty body');
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('login upstream returned invalid JSON');
  }
  return { json, headers: response.headers };
}

/** Call a plain official Web API endpoint (GET or form POST) and parse JSON. */
async function neteaseApiJson(pathname, { method = 'GET', form = null, cookie = null, timeoutMs = NETEASE_OFFICIAL_TIMEOUT_MS } = {}) {
  const body = form == null ? null : typeof form === 'string' ? form : new URLSearchParams(form).toString();
  const headers = { ...NETEASE_API_HEADERS };
  if (cookie) headers.Cookie = cookie;
  if (body != null) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  const response = await scheduleApi(() =>
    rawRequest(`${NETEASE_API_BASE}${pathname}`, {
      method,
      body,
      headers,
      timeoutMs,
      maxBytes: 512 * 1024,
      allowHttp: true,
    })
  );
  if (response.status !== 200) throw new Error(`api upstream HTTP ${response.status}`);
  const text = response.body.toString('utf8').trim();
  if (!text) throw new Error('api upstream returned an empty body');
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('api upstream returned invalid JSON');
  }
  return json;
}

/**
 * Check a session Cookie against the account endpoint.
 * Returns the normalized profile, or null when the login is invalid/expired.
 * Throws on network/upstream failure (treated as "cannot verify right now").
 */
async function fetchAccountProfile(cookieHeader) {
  const json = await neteaseApiJson(NETEASE_ACCOUNT_PATH, {
    method: 'GET',
    cookie: cookieHeader,
    timeoutMs: NETEASE_AUTH_TIMEOUT_MS,
  });
  if (Number(json && json.code) !== 200) throw new Error(`account upstream returned code ${Number(json && json.code) || '?'}`);
  return normalizeAccountProfile(json && json.profile);
}

// --- QR generation ----------------------------------------------------------
/** Render text as a QR code SVG data URL using the vendored MIT qrcode-generator. */
function renderQrSvgDataUrl(text) {
  const qr = qrcode(0, 'M'); // type 0 = auto version, error correction M (~15%)
  qr.addData(text, 'Byte');
  qr.make();
  const count = qr.getModuleCount();
  const margin = 4; // quiet zone, required for reliable scanning
  const size = count + margin * 2;
  let modules = '';
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.isDark(row, col)) modules += `M${col + margin} ${row + margin}h1v1h-1z`;
    }
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="480" height="480" shape-rendering="crispEdges" role="img" aria-label="NetEase Cloud Music login QR code">` +
    `<rect width="${size}" height="${size}" fill="#ffffff"/><path d="${modules}" fill="#000000"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

// In-progress QR logins: key -> { createdAt, cookies }. The key itself is only an
// upstream handle; per-key jars let cookies set on key/poll replies accumulate until 803.
const qrJars = new Map();
// Short per-key poll cache: coalesces rapid duplicate polls from a client (main loop polls ~2s).
const qrPollCache = new Map();

function pruneQrTracking(now = Date.now()) {
  for (const [key, entry] of qrJars) if (now - entry.createdAt > NETEASE_QR_MAX_AGE_MS) qrJars.delete(key);
  for (const [key, entry] of qrPollCache) if (now - entry.at > NETEASE_QR_MAX_AGE_MS) qrPollCache.delete(key);
  while (qrJars.size > NETEASE_QR_MAX_TRACKED) qrJars.delete(qrJars.keys().next().value);
  while (qrPollCache.size > NETEASE_QR_MAX_TRACKED) qrPollCache.delete(qrPollCache.keys().next().value);
}

function rememberQrPoll(key, payload) {
  if (NETEASE_LOGIN_POLL_CACHE_MS <= 0) return;
  qrPollCache.delete(key);
  qrPollCache.set(key, { at: Date.now(), payload });
  while (qrPollCache.size > NETEASE_QR_MAX_TRACKED) qrPollCache.delete(qrPollCache.keys().next().value);
}

// --- HTTP handlers ----------------------------------------------------------
/** GET /api/netease/login/qr/key -> { ok, key, url, qrDataUrl }. */
async function handleNeteaseQrKey(req, res) {
  try {
    const { json, headers } = await neteaseLoginPost(NETEASE_QR_KEY_PATH, { type: '3' });
    if (Number(json && json.code) !== 200) throw new Error(`unikey upstream returned code ${Number(json && json.code) || '?'}`);
    const key = cleanText(String((json && json.unikey) || ''));
    if (!NETEASE_QR_KEY_RE.test(key)) throw new Error('unikey upstream response had no usable key');
    const now = Date.now();
    pruneQrTracking(now);
    const cookies = {};
    absorbSetCookieHeaders(cookies, headers);
    absorbBodyCookies(cookies, json);
    qrJars.set(key, { createdAt: now, cookies });
    const url = `https://music.163.com/login?codekey=${encodeURIComponent(key)}`;
    sendJson(req, res, 200, { ok: true, key, url, qrDataUrl: renderQrSvgDataUrl(url) });
  } catch (err) {
    log(`netease login qr/key failed: ${(err && err.message) || err}`);
    sendJson(req, res, 502, { error: 'upstream_failed', message: 'Could not create a NetEase login QR code right now.' });
  }
}

/**
 * GET /api/netease/login/qr/check?key=... -> { code, message, loggedIn, profile? }.
 * Success is only reported when the poll is code 803, NetEase actually supplied a
 * MUSIC_U cookie, AND that cookie passes the account check. Anything else is a failure.
 */
async function handleNeteaseQrCheck(req, res, url) {
  const key = cleanText(String(url.searchParams.get('key') || ''));
  if (!NETEASE_QR_KEY_RE.test(key)) {
    sendJson(req, res, 400, { error: 'invalid_request', message: 'Missing or invalid "key" query parameter.' });
    return;
  }
  const now = Date.now();
  const cachedPoll = qrPollCache.get(key);
  if (cachedPoll && NETEASE_LOGIN_POLL_CACHE_MS > 0 && now - cachedPoll.at < NETEASE_LOGIN_POLL_CACHE_MS) {
    sendJson(req, res, 200, cachedPoll.payload);
    return;
  }
  try {
    pruneQrTracking(now);
    let entry = qrJars.get(key);
    if (!entry) {
      entry = { createdAt: now, cookies: {} };
      qrJars.set(key, entry);
    }
    const priorCookieHeader = cookieHeaderFor(entry.cookies);
    const { json, headers } = await neteaseLoginPost(NETEASE_QR_POLL_PATH, { key, type: '3' }, { cookie: priorCookieHeader || null });
    absorbSetCookieHeaders(entry.cookies, headers);
    absorbBodyCookies(entry.cookies, json);
    const code = Number(json && json.code);
    const upstreamMessage = cleanText(String((json && json.message) || '')).slice(0, 160);
    let payload;

    if (code === 803) {
      // Authorised: only trust the poll when NetEase actually handed us a session
      // (MUSIC_U) and that session passes the account check.
      if (!entry.cookies.MUSIC_U) {
        log('netease login: poll returned 803 without MUSIC_U; login rejected');
        payload = {
          code: 803,
          message: '登录失败：未收到完整的登录凭证，请重新扫描二维码。',
          loggedIn: false,
          error: 'login_failed',
        };
      } else {
        const profile = await fetchAccountProfile(cookieHeaderFor(entry.cookies));
        if (!profile) {
          log('netease login: 803 cookies were not accepted by the account endpoint; login rejected');
          payload = {
            code: 803,
            message: '登录失败：账号校验未通过，请重新扫描二维码。',
            loggedIn: false,
            error: 'login_failed',
          };
        } else {
          await persistSession(entry.cookies, profile);
          qrJars.delete(key); // the pending QR cookies are persisted; stop tracking them
          qrPollCache.delete(key);
          log(`netease login ok: userId=${profile.userId} vipType=${profile.vipType}`);
          sendJson(req, res, 200, { code: 803, message: upstreamMessage || QR_CODE_MESSAGES[803], loggedIn: true, profile });
          return;
        }
      }
    } else {
      const known = code === 800 || code === 801 || code === 802;
      payload = {
        code: Number.isFinite(code) ? code : 0,
        message: upstreamMessage || QR_CODE_MESSAGES[code] || '登录二维码状态异常，请重新获取二维码。',
        loggedIn: false,
      };
      if (!known) payload.error = 'unexpected_code';
    }
    rememberQrPoll(key, payload);
    sendJson(req, res, 200, payload);
  } catch (err) {
    log(`netease login qr/check failed: ${(err && err.message) || err}`);
    sendJson(req, res, 502, { error: 'upstream_failed', message: 'Could not check the login QR code right now.' });
  }
}

/** GET /api/netease/login/status -> { loggedIn, profile, verified }. */
async function handleNeteaseLoginStatus(req, res) {
  const session = await loadSession();
  if (!session) {
    sendJson(req, res, 200, { loggedIn: false, profile: null, verified: false });
    return;
  }
  if (session.profile && NETEASE_STATUS_TTL_MS > 0 && Date.now() - session.verifiedAt < NETEASE_STATUS_TTL_MS) {
    sendJson(req, res, 200, { loggedIn: true, profile: session.profile, verified: true });
    return;
  }
  try {
    const profile = await fetchAccountProfile(cookieHeaderFor(session.cookies));
    if (!profile) {
      // The stored MUSIC_U was rejected: forget the session so every caller sees logged-out.
      const cleared = await clearSession(session);
      if (cleared) log('netease session rejected by upstream; cleared');
      sendJson(req, res, 200, { loggedIn: false, profile: null, verified: true });
      return;
    }
    const saved = await persistSession(session.cookies, profile);
    sendJson(req, res, 200, { loggedIn: true, profile: saved.profile, verified: true });
  } catch (err) {
    log(`netease login/status verification unavailable: ${(err && err.message) || err}`);
    // Network/upstream trouble is not proof of an invalid login: keep the cached profile.
    if (session.profile) sendJson(req, res, 200, { loggedIn: true, profile: session.profile, verified: false });
    else sendJson(req, res, 200, { loggedIn: false, profile: null, verified: false });
  }
}

/** GET /api/netease/logout -> { loggedIn: false }; clears the stored session. */
async function handleNeteaseLogout(req, res) {
  await loadSession(); // let a pending initial read settle before clearing
  await clearSession(null);
  log('netease session cleared by logout');
  sendJson(req, res, 200, { loggedIn: false });
}

// --- official playback ------------------------------------------------------
/** Human-readable quality label, e.g. "极高 320k MP3" or "试听 30 秒 · 标准 128k MP3". */
function describeOfficialQuality({ level, br, type, trial }) {
  const name = OFFICIAL_QUALITY_NAMES[level] || '';
  const kbps = br ? `${Math.round(br / 1000)}k` : '';
  const format = type ? String(type).toUpperCase() : '';
  const detail = [name, kbps, format].filter(Boolean).join(' ');
  if (trial) return detail ? `试听 30 秒 · ${detail}` : '试听 30 秒';
  return detail || '官方音源';
}

/** Quality label for resolver results (from the bitrate they report; empty when unknown). */
function describeResolverQuality(br) {
  const n = Number(br);
  if (!Number.isFinite(n) || n <= 0) return '';
  // Resolvers report either bits per second (320000) or kilobits per second (320, e.g. gdstudio).
  const kbps = n >= 10000 ? Math.round(n / 1000) : Math.round(n);
  return kbps > 0 ? `${kbps}k` : '';
}

/**
 * Ask the official Web API for one song's playable URL.
 * Returns { kind: 'full' | 'trial', entry } when NetEase hands out a URL, or
 * { kind: 'none', fee } when there is none for this account. Throws on upstream/network
 * failure so callers can fall back without caching the failure.
 * A `trial` entry carries freeTrialInfo (a 30s VIP preview) and is never full-length.
 */
async function lookupOfficialAudio(id, session) {
  const form = new URLSearchParams({ ids: JSON.stringify([id]), level: NETEASE_LEVEL, encodeType: 'mp3' }).toString();
  const cookie = session ? cookieHeaderFor(session.cookies) : '';
  const json = await neteaseApiJson(NETEASE_SONG_URL_PATH, {
    method: 'POST',
    form,
    cookie: cookie || null,
    timeoutMs: NETEASE_OFFICIAL_TIMEOUT_MS,
  });
  if (Number(json && json.code) !== 200) throw new Error(`song-url upstream returned code ${Number(json && json.code) || '?'}`);
  const list = Array.isArray(json.data) ? json.data : [];
  const item = list.find((candidate) => candidate && String(candidate.id) === String(id)) || list[0] || null;
  const feeRaw = Number(item && item.fee);
  const fee = Number.isFinite(feeRaw) ? feeRaw : 0;
  const rawUrl = item && typeof item.url === 'string' ? item.url.trim() : '';
  if (!item || Number(item.code) !== 200 || !rawUrl) return { kind: 'none', fee };
  const url = toHttpsUrl(rawUrl);
  if (!url || !isAllowedAudioHost(url)) throw new Error('official song URL uses an unexpected host');
  const trial = !!(item.freeTrialInfo && typeof item.freeTrialInfo === 'object');
  const brRaw = Number(item.br);
  const sizeRaw = Number(item.size);
  const br = Number.isFinite(brRaw) && brRaw > 0 ? Math.round(brRaw) : null;
  const size = Number.isFinite(sizeRaw) && sizeRaw > 0 ? Math.round(sizeRaw) : null;
  const level = cleanText(String(item.level || '')).slice(0, 24);
  const type = cleanText(String(item.type || '')).slice(0, 16);
  const entry = {
    url,
    source: 'official',
    br,
    size,
    official: true,
    loggedIn: !!session,
    trial,
    vip: fee === 1,
    quality: describeOfficialQuality({ level, br, type, trial }),
    level: level || null,
    type: type || null,
    fee,
  };
  if (trial) {
    const start = Number(item.freeTrialInfo.start);
    const end = Number(item.freeTrialInfo.end);
    entry.trialInfo = { start: Number.isFinite(start) ? start : 0, end: Number.isFinite(end) ? end : 0 };
  }
  return { kind: trial ? 'trial' : 'full', entry };
}

// ---------------------------------------------------------------------------
// Static file server (echos/ root)
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};
const REVALIDATE_EXT = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.json']);

let REAL_ROOT = ROOT;

async function handleStatic(req, res, url, method) {
  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, If-None-Match, If-Modified-Since',
      'Allow': 'GET, HEAD, OPTIONS',
      'Content-Length': '0',
    });
    res.end();
    return;
  }
  if (method !== 'GET' && method !== 'HEAD') {
    return sendText(req, res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD, OPTIONS' });
  }

  let decoded;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return sendText(req, res, 400, 'Bad Request');
  }
  if (decoded.includes('\u0000')) return sendText(req, res, 400, 'Bad Request');

  let rel = decoded.replace(/\\/g, '/').replace(/^\/+/, '');
  if (rel === '') rel = 'index.html';
  if (rel.endsWith('/')) rel += 'index.html';

  const segments = rel.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return sendText(req, res, 403, 'Forbidden');
  }
  // Never serve dotfiles/dot-directories (e.g. .cache, .git).
  if (segments.some((seg) => seg.startsWith('.'))) {
    return sendText(req, res, 404, 'Not Found');
  }

  const target = path.resolve(ROOT, rel);
  if (target !== ROOT && !target.startsWith(ROOT + path.sep)) {
    return sendText(req, res, 403, 'Forbidden');
  }

  let stat;
  try {
    stat = await fsp.stat(target);
  } catch {
    return sendText(req, res, 404, 'Not Found');
  }
  if (!stat.isFile()) return sendText(req, res, 404, 'Not Found');

  // Symlink escape check.
  try {
    const real = await fsp.realpath(target);
    if (real !== REAL_ROOT && !real.startsWith(REAL_ROOT + path.sep)) return sendText(req, res, 404, 'Not Found');
  } catch {
    return sendText(req, res, 404, 'Not Found');
  }

  const ext = path.extname(target).toLowerCase();
  const contentType = MIME[ext] || 'application/octet-stream';
  const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
  const lastModified = stat.mtime.toUTCString();
  const cacheControl = REVALIDATE_EXT.has(ext) ? 'no-cache' : 'public, max-age=3600';
  const common = {
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    'ETag': etag,
    'Last-Modified': lastModified,
    'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
  };

  // Conditional GET.
  let notModified = false;
  const inm = req.headers['if-none-match'];
  if (inm) {
    const tags = String(inm).split(',').map((s) => s.trim());
    notModified = tags.includes('*') || tags.includes(etag);
  } else if (req.headers['if-modified-since']) {
    const since = Date.parse(String(req.headers['if-modified-since']));
    if (Number.isFinite(since) && Math.floor(stat.mtimeMs / 1000) * 1000 <= since) notModified = true;
  }
  if (notModified) {
    res.writeHead(304, {
      'ETag': etag,
      'Last-Modified': lastModified,
      'Cache-Control': cacheControl,
      'Access-Control-Allow-Origin': '*',
    });
    res.end();
    return;
  }

  // Single-range support (audio seeking in <audio>, etc.).
  let start = 0;
  let end = stat.size - 1;
  let partial = false;
  const rangeHeader = req.headers.range;
  if (typeof rangeHeader === 'string' && rangeHeader.trim() !== '' && stat.size > 0) {
    const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.split(',')[0].trim());
    let invalid = !m || (m[1] === '' && m[2] === '');
    if (!invalid) {
      if (m[1] === '') {
        const suffix = Number.parseInt(m[2], 10);
        if (!Number.isFinite(suffix) || suffix <= 0) invalid = true;
        else {
          start = Math.max(0, stat.size - suffix);
          end = stat.size - 1;
        }
      } else {
        start = Number.parseInt(m[1], 10);
        end = m[2] === '' ? stat.size - 1 : Math.min(Number.parseInt(m[2], 10), stat.size - 1);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) invalid = true;
      }
    }
    if (invalid) {
      res.writeHead(416, {
        ...common,
        'Content-Range': `bytes */${stat.size}`,
        'Content-Length': '0',
      });
      res.end();
      return;
    }
    partial = true;
  }

  const length = stat.size === 0 ? 0 : end - start + 1;
  const headers = { ...common, 'Content-Length': String(length) };
  if (partial) headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
  res.writeHead(partial ? 206 : 200, headers);
  if (req.method === 'HEAD' || length === 0) {
    res.end();
    return;
  }
  const stream = fs.createReadStream(target, { start, end });
  stream.on('error', (err) => {
    log(`static stream error for ${rel}: ${err.message}`);
    res.destroy();
  });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

// ---------------------------------------------------------------------------
// Request entry + startup
// ---------------------------------------------------------------------------
function logRequest(req, res, url, startedAt) {
  const qs = url.search.length > 110 ? `${url.search.slice(0, 110)}…` : url.search;
  const target = `${url.pathname}${qs}`;
  const cacheTag = res.getHeader && res.getHeader('X-Cache');
  log(`${req.method} ${target} ${res.statusCode} ${Date.now() - startedAt}ms${cacheTag ? ` cache=${cacheTag}` : ''}`);
}

async function handleRequest(req, res) {
  const startedAt = Date.now();
  let url;
  try {
    url = new URL(req.url || '/', 'http://127.0.0.1');
  } catch {
    sendText(req, res, 400, 'Bad Request');
    return;
  }
  // `new URL('//evil/x', base)` yields a different host; only pathname/search are used.
  const method = String(req.method || 'GET').toUpperCase();
  res.on('finish', () => logRequest(req, res, url, startedAt));

  try {
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url, method);
    } else {
      await handleStatic(req, res, url, method);
    }
  } catch (err) {
    log(`ERROR ${method} ${url.pathname}: ${err && err.stack ? err.stack : err}`);
    if (!res.headersSent) {
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        if (err instanceof RecommendationStoreError) {
          const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 400;
          const code = status === 400 ? 'invalid_request'
            : status === 404 ? 'not_found'
              : status === 401 ? 'login_required'
                : status === 403 ? 'forbidden'
                  : 'store_unavailable';
          sendJson(req, res, status, { error: code, message: err.message || '服务暂时不可用，请稍后再试。' });
        } else {
          sendJson(req, res, 500, { error: 'internal_error', message: 'Internal server error.' });
        }
      } else {
        sendText(req, res, 500, 'Internal Server Error');
      }
    } else {
      res.destroy();
    }
  }
}

async function main() {
  REAL_ROOT = await fsp.realpath(ROOT).catch(() => ROOT);
  for (const dir of ['search', 'album', 'cover', 'songurl', 'songtag']) {
    await fsp.mkdir(path.join(CACHE_ROOT, dir), { recursive: true }).catch(() => {});
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      log(`ERROR unhandled: ${err && err.stack ? err.stack : err}`);
      try {
        res.destroy();
      } catch {
        /* ignore */
      }
    });
  });
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;
  server.requestTimeout = 120000;

  server.on('clientError', (err, socket) => {
    try {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    } catch {
      /* ignore */
    }
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      log(`ERROR port ${PORT} on ${HOST} is already in use. Stop the other process or run with PORT=<other>.`);
    } else {
      log(`ERROR server failed: ${err && err.stack ? err.stack : err}`);
    }
    process.exit(1);
  });

  server.listen(PORT, HOST, () => {
    log(`Echos server listening on http://${HOST}:${PORT}`);
    log(`Static root: ${ROOT}`);
    log(`Cache: ${CACHE_ROOT} (search 12h, album 30d, cover 30d, song-url 5m); upstream gap ${MIN_GAP_MS}ms; proxy env cleared`);
    log(`NetEase login: QR scan only; session ${NETEASE_SESSION_FILE}; official level ${NETEASE_LEVEL}; login APIs ${NETEASE_LOGIN_BASE} / ${NETEASE_API_BASE}`);
  });

  const shutdown = (signal) => {
    log(`${signal} received, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('uncaughtException', (err) => log(`uncaughtException: ${err && err.stack ? err.stack : err}`));
  process.on('unhandledRejection', (err) => log(`unhandledRejection: ${err && err.stack ? err.stack : err}`));
}

main().catch((err) => {
  log(`FATAL: ${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
