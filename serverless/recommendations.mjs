/* ==========================================================================
   Echos — author recommendations: validation + zero-cost storage.

   Storage:
     - Production (Netlify Functions): Netlify Blobs site store, reached through
       the runtime's NETLIFY_BLOBS_CONTEXT (or globalThis.netlifyBlobsContext).
       No extra account, repo or package is required.
     - Local development: a JSON file (ECHOS_RECS_FILE), default .cache/recommendations.json.

   Schedule: a recommendation becomes public when the Beijing calendar date
   reaches its `date` (YYYY-MM-DD). Future items stay visible only to admins.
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
   Beijing date helpers
   -------------------------------------------------------------------------- */
export function todayBeijing(now) {
  const d = now instanceof Date ? now : new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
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

export function isPublished(rec, today = todayBeijing()) {
  return !!rec && typeof rec.date === 'string' && rec.date <= today;
}

export function sortRecommendations(list) {
  return (Array.isArray(list) ? list : []).slice().sort((a, b) => {
    const byDate = String(b.date || '').localeCompare(String(a.date || ''));
    if (byDate) return byDate;
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });
}

export function publicRecommendations(list, today = todayBeijing()) {
  return sortRecommendations(list).filter((rec) => isPublished(rec, today));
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
    return {
      id: /^\d{1,15}$/.test(tid) ? tid : '',
      no: Number(t.no) > 0 ? Math.trunc(Number(t.no)) : i + 1,
      name: cleanText(t.name || t.title, 200) || '未知曲目',
      artist: cleanText(t.artist, 200),
      durationMs: Math.max(0, Math.trunc(Number(t.durationMs || 0) || 0)),
    };
  }).filter((t) => t.name);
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
    description: cleanText(raw.description || raw.desc, 4000),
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
  const note = cleanText(input.note, 600);
  const catalogCode = cleanText(input.catalogCode, 60);
  const now = new Date().toISOString();
  return {
    id: existing ? existing.id : randomId(),
    album,
    reason,
    date,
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

async function blobRequest(env, method, body) {
  const ctx = getBlobContext(env);
  if (!ctx) throw new RecommendationStoreError('推荐服务尚未配置存储。', null, 503);
  const siteID = String(ctx.siteID);
  const store = RECS_BLOB_STORE;
  const key = RECS_BLOB_KEY;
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
  const data = await blobRequest(env, 'GET');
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
  await blobRequest(env, 'PUT', JSON.stringify(clean));
}

export function storeKind(env = process.env) {
  if (localFile(env)) return 'file';
  if (getBlobContext(env)) return 'blobs';
  return 'none';
}
