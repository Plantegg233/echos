/* ==========================================================================
   Echos — serverless NetEase album search / album detail (cached, bounded).

   Used by the hosted API (netease-api.mjs) for:
     GET /api/netease/search?q=&limit=
     GET /api/netease/album/:id

   The normalizers mirror echos/server.mjs (same output schema) so local and
   hosted modes return identical album objects. Calls go straight from the
   function to music.163.com with Node's global fetch (no CORS proxy), with a
   short per-attempt timeout, one retry, and a small warm-instance in-memory
   TTL cache (search 10 min, album 6 h) so repeat queries are instant.
   ========================================================================== */
import { RecommendationStoreError } from './recommendations.mjs';

export const SEARCH_DEFAULT_LIMIT = 12;
export const SEARCH_MAX_LIMIT = 30;
export const DESCRIPTION_MAX_CHARS = 600;

const API_BASE = 'https://music.163.com';
const SEARCH_TTL_MS = 10 * 60 * 1000;
const ALBUM_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 300;
const ATTEMPT_TIMEOUT_MS = 4000;
const MAX_ATTEMPTS = 2;
const RETRY_BACKOFF_MS = 200;

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const CATALOG_HEADERS = {
  'User-Agent': BROWSER_UA,
  Accept: 'application/json, text/plain, */*',
  Origin: 'https://music.163.com',
  Referer: 'https://music.163.com/',
};

export class CatalogUpstreamError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CatalogUpstreamError';
  }
}

class CatalogNotFoundError extends Error {}

/* Optional upstream override for local end-to-end tests. Plain HTTP is
   accepted only for loopback hosts (same rule as netease-api.mjs). */
function catalogBase(env) {
  const raw = String((env && env.ECHOS_NETEASE_API_BASE) || '').trim().replace(/\/+$/, '');
  if (!raw) return API_BASE;
  try {
    const u = new URL(raw);
    const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
    if (u.protocol === 'https:') return raw;
    if (u.protocol === 'http:' && loopback) return raw;
  } catch (err) { /* fall through */ }
  return API_BASE;
}

/* --------------------------------------------------------------------------
   Warm-instance cache
   -------------------------------------------------------------------------- */
const catalogCache = new Map();

export function clearCatalogCache() {
  catalogCache.clear();
}

function cacheGet(key, now) {
  const entry = catalogCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    catalogCache.delete(key);
    return null;
  }
  catalogCache.delete(key);
  catalogCache.set(key, entry);
  return entry.value;
}

function cacheSet(key, value, ttlMs, now) {
  catalogCache.delete(key);
  catalogCache.set(key, { value, expiresAt: now + ttlMs });
  while (catalogCache.size > MAX_CACHE_ENTRIES) {
    const oldest = catalogCache.keys().next().value;
    catalogCache.delete(oldest);
  }
}

function nowOf(options) {
  if (options && options.now instanceof Date) return options.now.getTime();
  if (options && typeof options.now === 'number') return options.now;
  return Date.now();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(String(value == null ? '' : value), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeQuery(raw) {
  return String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

/* --------------------------------------------------------------------------
   Upstream fetch: global fetch + per-attempt timeout + one retry
   -------------------------------------------------------------------------- */
async function fetchCatalogJson(env, pathname, { parse, fetchImpl, timeoutMs, attempts } = {}) {
  const url = `${catalogBase(env)}${pathname}`;
  const doFetch = fetchImpl || globalThis.fetch;
  const timeout = Number(timeoutMs) > 0 ? Number(timeoutMs) : ATTEMPT_TIMEOUT_MS;
  const maxAttempts = Number(attempts) > 0 ? Math.floor(Number(attempts)) : MAX_ATTEMPTS;
  let lastFailure = 'upstream unavailable';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let failure = null;
    let parsed = null;
    let notFound = null;
    try {
      const res = await doFetch(url, {
        method: 'GET',
        headers: CATALOG_HEADERS,
        signal: controller.signal,
        redirect: 'follow',
      });
      const text = await res.text();
      const snippet = String(text || '').slice(0, 70).replace(/\s+/g, ' ');
      if (res.status === 404) {
        notFound = new CatalogNotFoundError('upstream returned HTTP 404');
      } else if (res.status !== 200) {
        failure = `HTTP ${res.status}${snippet ? ` (${snippet})` : ''}`;
      } else if (!String(text || '').trim()) {
        failure = 'empty response body';
      } else {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          failure = `non-JSON response (${snippet || 'empty'})`;
        }
        if (json && typeof json === 'object') {
          if (json.code === 404) {
            notFound = new CatalogNotFoundError('upstream reported code 404');
          } else if (json.code === undefined || json.code === 200) {
            try {
              parsed = parse ? parse(json) : json;
            } catch (err) {
              if (err instanceof CatalogNotFoundError) notFound = err;
              else failure = `unexpected payload: ${(err && err.message) || err}`;
            }
          } else {
            failure = `NetEase code ${json.code}${json.msg ? ` (${String(json.msg).slice(0, 80)})` : ''}`;
          }
        } else if (!failure) {
          failure = 'unexpected payload: not a JSON object';
        }
      }
    } catch (err) {
      failure = controller.signal.aborted
        ? `request timed out after ${timeout}ms`
        : `network error: ${(err && err.message) || err}`;
    } finally {
      clearTimeout(timer);
    }
    if (notFound) throw notFound;
    if (parsed !== null) return parsed;
    lastFailure = failure || 'upstream failure';
    if (attempt < maxAttempts) await sleep(RETRY_BACKOFF_MS);
  }
  throw new CatalogUpstreamError(lastFailure);
}

/* --------------------------------------------------------------------------
   Normalization: NetEase payloads -> Echos schema (mirrors server.mjs)
   -------------------------------------------------------------------------- */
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
  const ms = n < 1e11 ? n * 1000 : n;
  const d = new Date(ms + 8 * 60 * 60 * 1000);
  const y = d.getUTCFullYear();
  if (!Number.isFinite(y) || y < 1800 || y > 2200) return { year: null, releaseDate: null };
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return { year: y, releaseDate: `${y}-${mm}-${dd}` };
}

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
    if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);
    cut = cut.replace(/[\s,，。、；：.;:!?！？]+$/u, '').trimEnd() || cut;
    s = `${cut}…`;
  }
  return s;
}

export function normalizeAlbumSummary(item) {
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

export function normalizeSearchResult(payload, query, limit) {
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

export function normalizeAlbumDetail(payload, requestedId) {
  const al = payload && payload.album;
  if (!al || typeof al !== 'object') throw new CatalogNotFoundError('missing album object');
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
    const durRaw = Number(song.dt ?? song.duration ?? 0);
    const durationMs = Number.isFinite(durRaw) && durRaw > 0 ? Math.trunc(durRaw) : 0;
    tracks.push({
      id: toId(song.id) || `${albumId}-t${index + 1}`,
      no,
      name: cleanText(song.name) || '未知曲目',
      artist: trackArtist(song, artist),
      durationMs,
    });
  });

  const ascending = tracks.every((t, i) => i === 0 || tracks[i - 1].no <= t.no);
  const ordered = ascending ? tracks : tracks.map((t, i) => ({ t, i })).sort((a, b) => a.t.no - b.t.no || a.i - b.i).map((x) => x.t);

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

/* --------------------------------------------------------------------------
   Public API
   -------------------------------------------------------------------------- */

/**
 * Search albums: GET /api/netease/search?q=&limit=
 * Returns { source:'netease', query, albums:[AlbumSummary] }. Throws
 * RecommendationStoreError(400) for bad input and CatalogUpstreamError for
 * upstream failure. Results are cached in memory for 10 minutes.
 */
export async function searchAlbums(env, params = {}, options = {}) {
  const query = normalizeQuery(params.q);
  if (!query) throw new RecommendationStoreError('Missing search query parameter "q".');
  if (query.length > 100) throw new RecommendationStoreError('Search query is too long (max 100 characters).');
  const limit = clampInt(params.limit, SEARCH_DEFAULT_LIMIT, 1, SEARCH_MAX_LIMIT);

  const now = nowOf(options);
  const cacheKey = `search|${query}|${limit}`;
  const hit = cacheGet(cacheKey, now);
  if (hit) return hit;

  /* NetEase's /api/search/get/web now returns an opaque encrypted string from some
     datacenter IPs (observed on Netlify). /api/cloudsearch/pc returns the same plain
     album objects from both local and hosted networks, so it is the primary path. */
  const payload = await fetchCatalogJson(
    env,
    `/api/cloudsearch/pc?s=${encodeURIComponent(query)}&type=10&offset=0&limit=${limit}`,
    {
      parse: (json) => normalizeSearchResult(json, query, limit),
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
      attempts: options.attempts,
    }
  );
  cacheSet(cacheKey, payload, SEARCH_TTL_MS, now);
  return payload;
}

/**
 * Load an album: GET /api/netease/album/:id
 * Returns the normalized album ({...album, tracks:[...]}) or null when NetEase
 * says the album does not exist. Throws RecommendationStoreError(400) for a
 * malformed id and CatalogUpstreamError for upstream failure. Cached 6 hours.
 */
export async function getAlbum(env, rawId, options = {}) {
  const id = String(rawId == null ? '' : rawId).trim();
  if (!/^\d{1,15}$/.test(id)) throw new RecommendationStoreError('Album id must be a number.');

  const now = nowOf(options);
  const cacheKey = `album|${id}`;
  const hit = cacheGet(cacheKey, now);
  if (hit) return hit;

  let album = null;
  try {
    album = await fetchCatalogJson(env, `/api/v1/album/${id}`, {
      parse: (json) => normalizeAlbumDetail(json, id),
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
      attempts: options.attempts,
    });
  } catch (err) {
    if (err instanceof CatalogNotFoundError) return null;
    throw err;
  }
  cacheSet(cacheKey, album, ALBUM_TTL_MS, now);
  return album;
}
