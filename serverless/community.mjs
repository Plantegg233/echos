/* ==========================================================================
   Echos — community stats + changelog: validation + zero-cost storage.

   Shared by the local server (echos/server.mjs) and the hosted Netlify
   function (echos/serverless/netease-api.mjs).

   Storage (same pattern as recommendations.mjs):
     - Local server: a JSON file (ECHOS_COMMUNITY_FILE, default
       .cache/community.json), written atomically via tmp file + rename.
     - Hosted: Netlify Blobs site store reached through NETLIFY_BLOBS_CONTEXT
       (or globalThis.netlifyBlobsContext). No extra account/package needed.

   Data shape:
     {
       version: 1,
       visits: <int>,            // accepted "visit" events (one per visitor per Beijing day)
       albums: <int>,            // accepted "album-added" events (one per visitor+album per Beijing day)
       day: "YYYY-MM-DD",        // Beijing day the dedupe key sets below belong to
       visitKeys: ["<hash>"],    // today's accepted visitor hashes
       albumKeys: ["<hash>"],    // today's accepted visitor+album hashes
       albumVisitors: { "<visitorHash>": <int> },  // today's accepted album-added count per visitor
       changelog: [{ id, version, title, body, note, createdAt, updatedAt }]
     }

   Raw visitor IDs and album keys are never stored: only truncated SHA-256
   hashes. Dedupe sets rotate at Beijing midnight; the counters are lifetime
   totals. A reload (same visitor, same day) therefore cannot inflate counts.
   ========================================================================== */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  RecommendationStoreError,
  getBlobContext,
  readBlobJson,
  writeBlobJson,
  todayBeijing,
} from './recommendations.mjs';

export const COMMUNITY_BLOB_STORE = 'site:echos-community';
export const COMMUNITY_BLOB_KEY = 'data';

export const VISITOR_MIN = 8;
export const VISITOR_MAX = 128;
export const ALBUM_ID_MAX = 160;
export const TITLE_MAX = 160;
export const VERSION_MAX = 32;
export const BODY_MAX = 8000;
export const NOTE_MAX = 500;
export const MAX_CHANGELOG_ENTRIES = 200;

/* Light abuse caps (per Beijing day) so one script cannot grow the store forever. */
const MAX_VISIT_KEYS_PER_DAY = 20000;
const MAX_ALBUM_KEYS_PER_DAY = 50000;
const MAX_ALBUM_VISITORS_PER_DAY = 20000;
const MAX_ALBUMS_PER_VISITOR_PER_DAY = 50;

const HASH_LEN = 32;

const VISITOR_RE = new RegExp(`^[\\x21-\\x7E]{${VISITOR_MIN},${VISITOR_MAX}}$`);

/* In-process serial queue: read-modify-write mutations never interleave inside
   one server instance. (Atomic rename protects against crashes; a second
   process/instance would still be last-writer-wins.) */
let lockChain = Promise.resolve();
function withCommunityLock(task) {
  const run = lockChain.then(task, task);
  lockChain = run.then(() => undefined, () => undefined);
  return run;
}

function toNowMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return Date.now();
}

function isoSecond(nowMs) {
  return new Date(Math.floor(nowMs / 1000) * 1000).toISOString();
}

/* The changelog editor exposes an editable 更新时间 (datetime-local) field and
   sends it as `updatedAt`. A valid date string is honoured, normalised to
   exact-second UTC ISO; anything missing/invalid falls back to the server's
   current time. (createdAt is always server-set and never taken from input.) */
function updatedAtFrom(value, nowMs) {
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value.trim());
    if (Number.isFinite(ms)) {
      const year = new Date(ms).getUTCFullYear();
      if (year >= 1970 && year <= 2999) return isoSecond(ms);
    }
  }
  return isoSecond(nowMs);
}

function hashKey(parts) {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, HASH_LEN);
}

function intOr0(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function stringArray(value, max) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !item) continue;
    out.push(item.length > 128 ? item.slice(0, 128) : item);
    if (out.length >= max) break;
  }
  return out;
}

function normalizeChangelogList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = typeof item.id === 'string' ? item.id.slice(0, 128) : '';
    const title = typeof item.title === 'string' ? item.title.slice(0, TITLE_MAX) : '';
    if (!id || !title) continue;
    const createdAt = typeof item.createdAt === 'string' ? item.createdAt : '';
    const updatedAt = typeof item.updatedAt === 'string' ? item.updatedAt : createdAt;
    out.push({
      id,
      version: typeof item.version === 'string' ? item.version.slice(0, VERSION_MAX) : '',
      title,
      body: typeof item.body === 'string' ? item.body.slice(0, BODY_MAX) : '',
      note: typeof item.note === 'string' ? item.note.slice(0, NOTE_MAX) : '',
      createdAt,
      updatedAt,
    });
    if (out.length >= MAX_CHANGELOG_ENTRIES) break;
  }
  return out;
}

function normalizeCommunityData(raw, nowMs) {
  const day = todayBeijing(new Date(nowMs));
  const data = {
    version: 1,
    visits: 0,
    albums: 0,
    day,
    visitKeys: [],
    albumKeys: [],
    albumVisitors: {},
    changelog: [],
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return data;
  data.visits = intOr0(raw.visits);
  data.albums = intOr0(raw.albums);
  data.changelog = normalizeChangelogList(raw.changelog);
  if (raw.day === day) {
    data.visitKeys = stringArray(raw.visitKeys, MAX_VISIT_KEYS_PER_DAY);
    data.albumKeys = stringArray(raw.albumKeys, MAX_ALBUM_KEYS_PER_DAY);
    if (raw.albumVisitors && typeof raw.albumVisitors === 'object' && !Array.isArray(raw.albumVisitors)) {
      let count = 0;
      for (const key of Object.keys(raw.albumVisitors)) {
        const n = intOr0(raw.albumVisitors[key]);
        if (!key || n <= 0) continue;
        data.albumVisitors[key.slice(0, 128)] = n;
        if (++count >= MAX_ALBUM_VISITORS_PER_DAY) break;
      }
    }
  }
  return data;
}

export function communityStoreKind(env = process.env) {
  if (String((env && env.ECHOS_COMMUNITY_FILE) || '').trim()) return 'file';
  if (getBlobContext(env)) return 'blobs';
  return 'none';
}

function communityFile(env) {
  return String((env && env.ECHOS_COMMUNITY_FILE) || '').trim();
}

async function loadCommunity(env, nowMs) {
  const file = communityFile(env);
  if (file) {
    let raw = null;
    try {
      raw = JSON.parse(await fs.readFile(path.resolve(file), 'utf8'));
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        throw new RecommendationStoreError('社区数据读取失败。', { code: err && err.code }, 503);
      }
    }
    return normalizeCommunityData(raw, nowMs);
  }
  if (getBlobContext(env)) {
    const raw = await readBlobJson(env, COMMUNITY_BLOB_STORE, COMMUNITY_BLOB_KEY, '社区服务尚未配置存储。');
    return normalizeCommunityData(raw, nowMs);
  }
  throw new RecommendationStoreError('社区服务尚未配置存储。', null, 503);
}

async function saveCommunity(env, data) {
  const file = communityFile(env);
  if (file) {
    const target = path.resolve(file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.${Date.now().toString(36)}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
    await fs.rename(tmp, target);
    return;
  }
  if (getBlobContext(env)) {
    await writeBlobJson(env, COMMUNITY_BLOB_STORE, COMMUNITY_BLOB_KEY, data, '社区服务尚未配置存储。');
    return;
  }
  throw new RecommendationStoreError('社区服务尚未配置存储。', null, 503);
}

/* --------------------------------------------------------------------------
   Stats
   -------------------------------------------------------------------------- */
function validateVisitorId(value) {
  if (typeof value !== 'string') throw new RecommendationStoreError('访客标识不正确。');
  const s = value.trim();
  if (!VISITOR_RE.test(s)) throw new RecommendationStoreError('访客标识不正确。');
  return s;
}

function validateAlbumId(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new RecommendationStoreError('专辑标识不正确。');
  if (/[\u0000-\u001F\u007F]/.test(value)) throw new RecommendationStoreError('专辑标识不正确。');
  const s = value.trim();
  if (!s) return null;
  if (s.length > ALBUM_ID_MAX) throw new RecommendationStoreError(`专辑标识太长了（最多 ${ALBUM_ID_MAX} 个字符）。`);
  return s;
}

export async function getCommunityStats(env = process.env, options = {}) {
  const nowMs = toNowMs(options.now);
  return withCommunityLock(async () => {
    const data = await loadCommunity(env, nowMs);
    return { visits: data.visits, albums: data.albums };
  });
}

/**
 * Record one stats event.
 *   { event: 'visit', visitorId } -> counts once per visitor per Beijing day.
 *   { event: 'album-added', visitorId, albumId? } -> counts once per
 *   visitor+album per Beijing day (visitor-only when albumId is absent/empty).
 * Returns { visits, albums, counted } — `counted` is false for duplicates or
 * when a per-day abuse cap is reached (the request still succeeds).
 */
export async function recordCommunityEvent(env = process.env, payload = {}, options = {}) {
  const nowMs = toNowMs(options.now);
  const body = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const event = typeof body.event === 'string' ? body.event.trim() : '';
  if (event !== 'visit' && event !== 'album-added') {
    throw new RecommendationStoreError('统计事件不正确。');
  }
  const visitorId = validateVisitorId(body.visitorId);
  const albumId = event === 'album-added' ? validateAlbumId(body.albumId) : null;

  return withCommunityLock(async () => {
    const data = await loadCommunity(env, nowMs);
    const visitorHash = hashKey(['visitor', visitorId]);
    let counted = false;
    if (event === 'visit') {
      if (!data.visitKeys.includes(visitorHash) && data.visitKeys.length < MAX_VISIT_KEYS_PER_DAY) {
        data.visitKeys.push(visitorHash);
        data.visits += 1;
        counted = true;
      }
    } else {
      const albumHash = albumId === null ? '' : hashKey(['album', albumId]);
      const dedupeKey = albumId === null ? visitorHash : `${visitorHash}:${albumHash}`;
      const perVisitor = intOr0(data.albumVisitors[visitorHash]);
      if (
        !data.albumKeys.includes(dedupeKey) &&
        data.albumKeys.length < MAX_ALBUM_KEYS_PER_DAY &&
        perVisitor < MAX_ALBUMS_PER_VISITOR_PER_DAY
      ) {
        data.albumKeys.push(dedupeKey);
        data.albumVisitors[visitorHash] = perVisitor + 1;
        data.albums += 1;
        counted = true;
      }
    }
    if (counted) await saveCommunity(env, data);
    return { visits: data.visits, albums: data.albums, counted };
  });
}

/* --------------------------------------------------------------------------
   Changelog
   -------------------------------------------------------------------------- */
export function sortChangelog(entries) {
  return (Array.isArray(entries) ? entries : []).slice().sort((a, b) => {
    const au = String((a && a.updatedAt) || '');
    const bu = String((b && b.updatedAt) || '');
    if (au !== bu) return au < bu ? 1 : -1;
    const ac = String((a && a.createdAt) || '');
    const bc = String((b && b.createdAt) || '');
    if (ac !== bc) return ac < bc ? 1 : -1;
    return String((a && a.id) || '').localeCompare(String((b && b.id) || ''));
  });
}

function cleanField(value, { name, max, required = false, multiline = false }) {
  if (value === undefined || value === null) {
    if (required) throw new RecommendationStoreError(`${name}不能为空。`);
    return '';
  }
  if (typeof value !== 'string') throw new RecommendationStoreError(`${name}格式不正确。`);
  let s = value;
  if (multiline) {
    s = s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  } else {
    s = s.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ');
  }
  s = s.trim();
  if (!s) {
    if (required) throw new RecommendationStoreError(`${name}不能为空。`);
    return '';
  }
  if (s.length > max) throw new RecommendationStoreError(`${name}太长了（最多 ${max} 个字符）。`);
  return s;
}

function hasOwn(body, key) {
  return Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;
}

export async function listChangelog(env = process.env, options = {}) {
  const nowMs = toNowMs(options.now);
  const data = await loadCommunity(env, nowMs);
  return sortChangelog(data.changelog);
}

/**
 * Create an entry. Body: { version?, title, body?, note?, updatedAt? }.
 * createdAt is always server-now (whole seconds); id is server-generated. An
 * explicit valid `updatedAt` (the editor's 更新时间 field) is honoured and
 * normalised to exact-second ISO; missing/invalid falls back to server-now.
 * Unknown keys (including a client `createdAt`/`id`) are ignored.
 */
export async function createChangelogEntry(env = process.env, payload = {}, options = {}) {
  const nowMs = toNowMs(options.now);
  const body = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const title = cleanField(body.title, { name: '标题', max: TITLE_MAX, required: true });
  const version = cleanField(body.version, { name: '版本号', max: VERSION_MAX });
  const text = cleanField(body.body, { name: '正文', max: BODY_MAX, multiline: true });
  const note = cleanField(body.note, { name: '备注', max: NOTE_MAX });
  const stamp = isoSecond(nowMs);
  const entry = {
    id: randomUUID(),
    version,
    title,
    body: text,
    note,
    createdAt: stamp,
    updatedAt: hasOwn(body, 'updatedAt') ? updatedAtFrom(body.updatedAt, nowMs) : stamp,
  };

  return withCommunityLock(async () => {
    const data = await loadCommunity(env, nowMs);
    data.changelog = sortChangelog([entry, ...data.changelog]).slice(0, MAX_CHANGELOG_ENTRIES);
    await saveCommunity(env, data);
    return entry;
  });
}

/**
 * Patch an entry. Body: any of { version?, title?, body?, note?, updatedAt? };
 * at least one is required. A valid `updatedAt` is honoured (exact-second ISO);
 * missing/invalid falls back to server-now. createdAt is preserved (a client
 * `createdAt` is ignored).
 */
export async function updateChangelogEntry(env = process.env, id, payload = {}, options = {}) {
  const entryId = String(id == null ? '' : id);
  const nowMs = toNowMs(options.now);
  const body = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const patch = {};
  if (hasOwn(body, 'title')) patch.title = cleanField(body.title, { name: '标题', max: TITLE_MAX, required: true });
  if (hasOwn(body, 'version')) patch.version = cleanField(body.version, { name: '版本号', max: VERSION_MAX });
  if (hasOwn(body, 'body')) patch.body = cleanField(body.body, { name: '正文', max: BODY_MAX, multiline: true });
  if (hasOwn(body, 'note')) patch.note = cleanField(body.note, { name: '备注', max: NOTE_MAX });
  const hasStamp = hasOwn(body, 'updatedAt');
  if (Object.keys(patch).length === 0 && !hasStamp) throw new RecommendationStoreError('没有需要更新的内容。');

  return withCommunityLock(async () => {
    const data = await loadCommunity(env, nowMs);
    const index = data.changelog.findIndex((entry) => entry && String(entry.id) === entryId);
    if (index < 0) throw new RecommendationStoreError('没有找到这条更新日志。', null, 404);
    const nextUpdatedAt = hasStamp ? updatedAtFrom(body.updatedAt, nowMs) : isoSecond(nowMs);
    const updated = { ...data.changelog[index], ...patch, updatedAt: nextUpdatedAt };
    data.changelog[index] = updated;
    data.changelog = sortChangelog(data.changelog);
    await saveCommunity(env, data);
    return updated;
  });
}

export async function deleteChangelogEntry(env = process.env, id, options = {}) {
  const entryId = String(id == null ? '' : id);
  const nowMs = toNowMs(options.now);
  return withCommunityLock(async () => {
    const data = await loadCommunity(env, nowMs);
    const next = data.changelog.filter((entry) => !(entry && String(entry.id) === entryId));
    if (next.length === data.changelog.length) {
      throw new RecommendationStoreError('没有找到这条更新日志。', null, 404);
    }
    data.changelog = next;
    await saveCommunity(env, data);
    return { id: entryId };
  });
}
