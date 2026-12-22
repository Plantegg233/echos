/* ==========================================================================
   Echos — author recommendations: validation + zero-cost storage.

   Storage:
     - Production (Netlify Functions): Netlify Blobs site store, reached through
       the runtime's NETLIFY_BLOBS_CONTEXT (or globalThis.netlifyBlobsContext).
       No extra account, repo or package is required.
     - Local development: a JSON file (ECHOS_RECS_FILE), default .cache/recommendations.json.

   Schedule: a recommendation becomes public when the server's current UTC
   instant reaches its `recommendedAt` (Beijing `date` + `time`). Legacy
   date-only records fall back to 00:00:00 Beijing time, which matches the old
   "date reached" behaviour. Future items stay visible only to admins.
   ========================================================================== */
import fs from 'node:fs/promises';
import path from 'node:path';

export const ADMIN_NETEASE_ID = '1339611742';
export const RECS_BLOB_STORE = 'site:echos-recommendations';
export const RECS_BLOB_KEY = 'recommendations';
const MAX_RECS = 500;

export class RecommendationStoreError extends Error {
  constructor(message, details, status) {
    super(message);
    this.name = 'RecommendationStoreError';
    if (details) this.details = details;
    this.status = status || 400;
  }
}

/* --------------------------------------------------------------------------
   Beijing date/time helpers
   -------------------------------------------------------------------------- */
const BEIJING_TZ = 'Asia/Shanghai';
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;
/* Sorts last in ascending recommendedAt order (valid ISO strings start with a digit). */
const MISSING_AT = '~';

export function todayBeijing(now) {
  const d = now instanceof Date ? now : new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: BEIJING_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d);
  const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function isValidDate(value) {
  const s = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

/** Strict 24-hour HH:MM:SS (Beijing wall-clock time). */
export function isValidTime(value) {
  return typeof value === 'string' && TIME_RE.test(value.trim());
}

/** Beijing wall-clock date + time (default 00:00:00) -> UTC ISO string, or '' when invalid. */
export function beijingDateTimeToIso(date, time = '00:00:00') {
  if (!isValidDate(date)) return '';
  const t = isValidTime(time) ? time.trim() : '00:00:00';
  const ms = Date.parse(`${date}T${t}+08:00`);
  return Number.isNaN(ms) ? '' : new Date(ms).toISOString();
}

function beijingPartsOf(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: BEIJING_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(d);
  const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}:${get('second')}`,
  };
}

/**
 * Effective UTC instant of a record. Prefers a valid stored `recommendedAt`;
 * legacy records without it fall back to `date` + `time` (or 00:00:00) +08:00.
 * Returns '' when neither can be resolved. Never mutates the record.
 */
export function resolveRecommendedAt(rec) {
  if (!rec || typeof rec !== 'object') return '';
  const raw = rec.recommendedAt;
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw.trim());
    if (!Number.isNaN(ms)) return new Date(ms).toISOString();
  }
  const date = typeof rec.date === 'string' ? rec.date.trim() : '';
  if (!isValidDate(date)) return '';
  return beijingDateTimeToIso(date, isValidTime(rec.time) ? rec.time.trim() : '00:00:00');
}

/**
 * Visibility: server's current instant >= recommendedAt.
 * `now` accepts a Date or a string. A YYYY-MM-DD string keeps the legacy
 * date-only comparison (`rec.date <= now`); any other string is parsed as an
 * instant. Defaults to the current time.
 */
export function isPublished(rec, now = new Date()) {
  if (!rec || typeof rec !== 'object') return false;
  if (typeof now === 'string') {
    const s = now.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      return typeof rec.date === 'string' && rec.date <= s;
    }
    const ms = Date.parse(s);
    if (Number.isNaN(ms)) return false;
    now = new Date(ms);
  } else if (!(now instanceof Date)) {
    const ms = now == null ? Date.now() : Number(now);
    now = new Date(Number.isNaN(ms) ? Date.now() : ms);
  }
  if (Number.isNaN(now.getTime())) return false;
  const at = resolveRecommendedAt(rec);
  if (!at) return false;
  return now.getTime() >= Date.parse(at);
}

function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Newest recommendedAt first, then createdAt, then id (all descending). */
export function sortRecommendations(list) {
  return (Array.isArray(list) ? list : []).slice().sort((a, b) => {
    const byAt = cmpStr(String(resolveRecommendedAt(b) || ''), String(resolveRecommendedAt(a) || ''));
    if (byAt) return byAt;
    const byCreated = cmpStr(String((b && b.createdAt) || ''), String((a && a.createdAt) || ''));
    if (byCreated) return byCreated;
    return cmpStr(String((b && b.id) || ''), String((a && a.id) || ''));
  });
}

function albumGroupKey(rec) {
  const id = rec && rec.album && rec.album.id;
  return id == null ? '' : String(id);
}

/**
 * Return decorated copies of every record (input order preserved):
 *   - `time` (HH:MM:SS Beijing) and `recommendedAt` (ISO UTC) are filled with
 *     the legacy fallbacks when missing/invalid;
 *   - `ordinal` is the 1-based chronological position of this record among all
 *     recommendations of the same `album.id` (unpublished ones included),
 *     ordered by recommendedAt, then createdAt, then id ascending.
 * Never mutates the input records and never rewrites storage data.
 */
export function decorateRecommendations(list) {
  const source = Array.isArray(list) ? list : [];
  const decorated = source.map((raw) => {
    const rec = raw && typeof raw === 'object' ? raw : {};
    const recommendedAt = resolveRecommendedAt(rec);
    const derived = recommendedAt ? beijingPartsOf(recommendedAt) : null;
    let time = isValidTime(rec.time) ? rec.time.trim() : '';
    if (!time && derived) time = derived.time;
    if (!time) time = '00:00:00';
    let date = typeof rec.date === 'string' && isValidDate(rec.date.trim()) ? rec.date.trim() : '';
    if (!date && derived) date = derived.date;
    const next = { ...rec, time, recommendedAt };
    if (date) next.date = date;
    return next;
  });
  const groups = new Map();
  for (const rec of decorated) {
    const key = albumGroupKey(rec);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(rec);
  }
  for (const group of groups.values()) {
    group.slice().sort((a, b) => {
      const byAt = cmpStr(a.recommendedAt || MISSING_AT, b.recommendedAt || MISSING_AT);
      if (byAt) return byAt;
      const byCreated = cmpStr(String(a.createdAt || ''), String(b.createdAt || ''));
      if (byCreated) return byCreated;
      return cmpStr(String(a.id || ''), String(b.id || ''));
    }).forEach((rec, i) => { rec.ordinal = i + 1; });
  }
  return decorated;
}

/**
 * Published records for the public API, decorated with `time`, `recommendedAt`
 * and per-album `ordinal` (computed over ALL records, then filtered and sorted
 * newest-recommendedAt first). `now` accepts a Date (default: current time) or
 * a YYYY-MM-DD string for legacy date-only comparison.
 */
export function publicRecommendations(list, now = new Date()) {
  return sortRecommendations(decorateRecommendations(list).filter((rec) => isPublished(rec, now)));
}

/* --------------------------------------------------------------------------
   Input validation
   -------------------------------------------------------------------------- */
function cleanText(value, max) {
  return typeof value === 'string' ? value.replace(/\u0000/g, '').trim().slice(0, max) : '';
}

function cleanHttps(value) {
  const s = cleanText(value, 600);
  if (!/^https:\/\/[^\s]+$/i.test(s)) return '';
  return s;
}

export function sanitizeAlbum(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanText(String(raw.id != null ? raw.id : (raw.neteaseId != null ? raw.neteaseId : '')), 15);
  if (!/^\d{1,15}$/.test(id)) return null;
  const name = cleanText(raw.name || raw.title, 200);
  if (!name) return null;
  const tracks = (Array.isArray(raw.tracks) ? raw.tracks : []).slice(0, 200).map((t, i) => {
    t = t && typeof t === 'object' ? t : {};
    const tid = cleanText(String(t.id != null ? t.id : ''), 30);
    /* 1.1.3 multi-disc: keep the disc marker so recommendation snapshots of
       multi-disc albums do not flatten to disc 1. Accepts 1, "1", "1/2" and
       legacy cd-only tracks; old payloads without either default to disc 1. */
    const discRaw = t.disc != null ? t.disc : t.cd;
    const discText = typeof discRaw === 'number' && Number.isFinite(discRaw)
      ? String(Math.trunc(discRaw))
      : (typeof discRaw === 'string' ? discRaw.trim() : '');
    const discNum = parseInt((discText || '1').split('/')[0].trim(), 10);
    const disc = Number.isFinite(discNum) && discNum > 0 ? Math.min(99, discNum) : 1;
    return {
      id: /^\d{1,15}$/.test(tid) ? tid : '',
      disc,
      no: Number(t.no) > 0 ? Math.trunc(Number(t.no)) : i + 1,
      name: cleanText(t.name || t.title, 200) || '未知曲目',
      artist: cleanText(t.artist, 200),
      durationMs: Math.max(0, Math.trunc(Number(t.durationMs || 0) || 0)),
    };
  }).filter((t) => t.name)
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (a.t.disc - b.t.disc) || (a.t.no - b.t.no) || (a.i - b.i))
    .map((x) => x.t);
  // NetEase's `no` is cumulative across discs; renumber each disc from 1.
  const discSeq = new Map();
  for (const track of tracks) {
    const next = (discSeq.get(track.disc) || 0) + 1;
    discSeq.set(track.disc, next);
    track.no = next;
  }
  if (!tracks.length) return null;
  return {
    id,
    name,
    artist: cleanText(raw.artist, 200) || 'Unknown artist',
    cover: cleanHttps(raw.cover),
    year: Number(raw.year || raw.releaseYear) || null,
    releaseDate: cleanText(raw.releaseDate, 20),
    trackCount: tracks.length,
    company: cleanText(raw.company, 200),
    /* keep the whole album story (same 20000 safety cap as the catalog) so a
       recommendation snapshot never truncates the "显示更多" text */
    description: cleanText(raw.description || raw.desc, 20000),
    tracks,
  };
}

function randomId() {
  const rand = Math.random().toString(36).slice(2, 8);
  return `rec_${Date.now().toString(36)}_${rand}`;
}

/**
 * Validate/normalise one write. `existing` is the current stored record when editing.
 * Throws RecommendationStoreError with a user-safe Chinese message.
 */
export function normalizeRecommendationInput(input, existing) {
  input = input && typeof input === 'object' ? input : {};
  const album = sanitizeAlbum(input.album);
  if (!album) throw new RecommendationStoreError('请选择一张有效的专辑。');
  const reason = cleanText(input.reason, 4000);
  if (!reason) throw new RecommendationStoreError('请填写推荐理由。');
  const date = cleanText(input.date, 10);
  if (!isValidDate(date)) throw new RecommendationStoreError('推荐日期格式应为 YYYY-MM-DD。');
  /* `time` is optional for older clients and carried over when editing a legacy record. */
  const rawTime = input.time == null ? '' : String(input.time).replace(/\u0000/g, '').trim();
  let time;
  if (rawTime) {
    if (!isValidTime(rawTime)) throw new RecommendationStoreError('推荐时间格式应为 HH:MM:SS（24 小时制）。');
    time = rawTime;
  } else if (existing && isValidTime(existing.time)) {
    time = existing.time.trim();
  } else {
    time = '00:00:00';
  }
  const recommendedAt = beijingDateTimeToIso(date, time);
  if (!recommendedAt) throw new RecommendationStoreError('推荐日期或时间无效。');
  const note = cleanText(input.note, 600);
  const catalogCode = cleanText(input.catalogCode, 60);
  const now = new Date().toISOString();
  return {
    id: existing ? existing.id : randomId(),
    album,
    reason,
    date,
    time,
    recommendedAt,
    note,
    catalogCode,
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
  };
}

/* --------------------------------------------------------------------------
   Netlify Blobs (direct REST, no external package)
   -------------------------------------------------------------------------- */
function decodeBlobContext(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  try { return JSON.parse(s); } catch (err) { /* try base64 below */ }
  try {
    const bin = atob(s);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (err) {
    return null;
  }
}

export function getBlobContext(env) {
  const raw = (typeof globalThis !== 'undefined' && globalThis.netlifyBlobsContext) ||
    (env && env.NETLIFY_BLOBS_CONTEXT);
  const ctx = decodeBlobContext(raw);
  if (!ctx || !ctx.siteID || !ctx.token) return null;
  return ctx;
}

async function blobRequest(env, store, key, method, body, options = {}) {
  const ctx = getBlobContext(env);
  if (!ctx) throw new RecommendationStoreError(options.missingMessage || '推荐服务尚未配置存储。', null, 503);
  const siteID = String(ctx.siteID);
  const auth = `Bearer ${ctx.token}`;
  const headers = { authorization: auth, accept: 'application/json' };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    headers['cache-control'] = 'max-age=0, stale-while-revalidate=60';
  }
  const edge = String(ctx.edgeURL || ctx.uncachedEdgeURL || '').replace(/\/+$/, '');
  const regionPrefix = ctx.region ? `/region:${ctx.region}` : '';
  if (edge) {
    /* GET should bypass edge cache so an admin immediately sees a fresh write. */
    const base = (method === 'GET' && ctx.uncachedEdgeURL) ? String(ctx.uncachedEdgeURL).replace(/\/+$/, '') : edge;
    const url = new URL(`${regionPrefix}/${siteID}/${store}/${key}`, base).toString();
    const res = await fetch(url, { method, headers, body, cache: 'no-store' });
    if (res.status === 404 && method === 'GET') return null;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new RecommendationStoreError(`Netlify Blobs 请求失败（${res.status}）。`, { status: res.status, text: text.slice(0, 300) }, 502);
    }
    if (method === 'GET') return res.json();
    return null;
  }
  /* Fallback for an environment without an edge URL: API -> signed URL. */
  const apiBase = String(ctx.apiURL || 'https://api.netlify.com').replace(/\/+$/, '');
  const apiURL = `${apiBase}/api/v1/blobs/${siteID}/${store}/${key}${ctx.region ? `?region=${encodeURIComponent(ctx.region)}` : ''}`;
  if (method === 'GET' || method === 'PUT') {
    const signedRes = await fetch(apiURL, {
      method: 'GET', headers: { authorization: auth, accept: 'application/json;type=signed-url' }, cache: 'no-store',
    });
    if (!signedRes.ok) throw new RecommendationStoreError(`Netlify Blobs 签名请求失败（${signedRes.status}）。`);
    const signed = await signedRes.json();
    if (!signed || typeof signed.url !== 'string') throw new RecommendationStoreError('Netlify Blobs 没有返回可用地址。');
    const res = await fetch(signed.url, { method, headers, body, cache: 'no-store' });
    if (res.status === 404 && method === 'GET') return null;
    if (!res.ok) throw new RecommendationStoreError(`Netlify Blobs 请求失败（${res.status}）。`);
    if (method === 'GET') return res.json();
    return null;
  }
  const res = await fetch(apiURL, { method, headers, body, cache: 'no-store' });
  if (!res.ok) throw new RecommendationStoreError(`Netlify Blobs 请求失败（${res.status}）。`);
  return null;
}

/* --------------------------------------------------------------------------
   Read / write / list
   -------------------------------------------------------------------------- */
function localFile(env) {
  return String((env && env.ECHOS_RECS_FILE) || '').trim();
}

export async function readRecommendations(env = process.env) {
  const file = localFile(env);
  if (file) {
    try {
      const raw = await fs.readFile(path.resolve(file), 'utf8');
      const data = JSON.parse(raw);
      return Array.isArray(data) ? data : (data && Array.isArray(data.recommendations) ? data.recommendations : []);
    } catch (err) {
      if (err && err.code === 'ENOENT') return [];
      throw err;
    }
  }
  if (!getBlobContext(env)) return [];
  const data = await blobRequest(env, RECS_BLOB_STORE, RECS_BLOB_KEY, 'GET');
  return Array.isArray(data) ? data : (data && Array.isArray(data.recommendations) ? data.recommendations : []);
}

export async function writeRecommendations(env, list) {
  const clean = (Array.isArray(list) ? list : []).slice(0, MAX_RECS);
  const file = localFile(env);
  if (file) {
    const target = path.resolve(file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(clean, null, 2), 'utf8');
    await fs.rename(tmp, target);
    return;
  }
  if (!getBlobContext(env)) throw new RecommendationStoreError('推荐服务尚未配置存储。');
  await blobRequest(env, RECS_BLOB_STORE, RECS_BLOB_KEY, 'PUT', JSON.stringify(clean));
}

/* --------------------------------------------------------------------------
   Generic JSON helpers for other stores (community stats, changelog).
   They share the same Netlify Blobs transport but use a different store/key.
   -------------------------------------------------------------------------- */
export async function readBlobJson(env, store, key, missingMessage) {
  return blobRequest(env, store, key, 'GET', undefined, { missingMessage });
}

export async function writeBlobJson(env, store, key, value, missingMessage) {
  return blobRequest(env, store, key, 'PUT', JSON.stringify(value), { missingMessage });
}

export function storeKind(env = process.env) {
  if (localFile(env)) return 'file';
  if (getBlobContext(env)) return 'blobs';
  return 'none';
}
