/* ==========================================================================
   Echos — online NetEase Cloud Music login + official playback backend.

   This is a stateless serverless handler. It never writes a session to disk:
   the encrypted NetEase cookie jar lives in the browser (localStorage) as an
   opaque AES-GCM token, and is only sent back in an Authorization header.

   Routes (prefix is added by the host; the handler also normalises /api):
     GET  /netease/login/status
     GET  /netease/login/qr/key          -> { ok, key, url, qrDataUrl }
           `key` is an opaque, encrypted pending-login token.
     GET  /netease/login/qr/check?key=... -> { code, message, loggedIn, profile?, session?, pending? }
     GET  /netease/logout
     GET  /netease/audio-url?id=...&skip=...
     GET  /health

   Environment:
     ECHOS_SESSION_SECRET  required, >= 32 chars; encrypts login/session tokens
     ECHOS_ALLOW_ORIGIN    optional; CORS allow-origin (default '*')
     ECHOS_NETEASE_LEVEL   optional; exhigh (default), lossless, hires, ...
   ========================================================================== */
import qrcode from './vendor/qrcode.mjs';
import {
  ADMIN_NETEASE_ID,
  RecommendationStoreError,
  decorateRecommendations,
  normalizeRecommendationInput,
  publicRecommendations,
  readRecommendations,
  sortRecommendations,
  storeKind,
  todayBeijing,
  writeRecommendations,
  isPublished,
} from './recommendations.mjs';

const LOGIN_BASE = 'https://interface.music.163.com';
const API_BASE = 'https://music.163.com';
/* Optional upstream overrides for local end-to-end tests. Plain HTTP is accepted
   only for loopback hosts; production should leave these unset. */
function envBase(env, key, fallback) {
  const raw = String((env && env[key]) || '').trim().replace(/\/+$/, '');
  if (!raw) return fallback;
  try {
    const u = new URL(raw);
    const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
    if (u.protocol === 'https:') return raw;
    if (u.protocol === 'http:' && loopback) return raw;
  } catch (err) { /* fall through */ }
  return fallback;
}
function loginBase(env) {
  return envBase(env, 'ECHOS_NETEASE_LOGIN_BASE', LOGIN_BASE);
}
function apiBase(env) {
  return envBase(env, 'ECHOS_NETEASE_API_BASE', API_BASE);
}
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const LOGIN_UA = `${BROWSER_UA} NeteaseMusicDesktop/3.0.18`;
const LOGIN_HEADERS = {
  'User-Agent': LOGIN_UA,
  Accept: 'application/json, text/plain, */*',
  'Content-Type': 'application/x-www-form-urlencoded',
  Origin: 'https://music.163.com',
  Referer: 'https://music.163.com/',
};
const API_HEADERS = {
  'User-Agent': BROWSER_UA,
  Accept: 'application/json, text/plain, */*',
  Origin: 'https://music.163.com',
  Referer: 'https://music.163.com/',
};

const PENDING_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const QR_KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;
const QR_CODE_MESSAGES = {
  800: '二维码已过期，请重新获取。',
  801: '等待扫码',
  802: '已扫码，请在手机上确认',
  803: '登录成功',
};
const QUALITY_NAMES = {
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
const ALLOWED_LEVELS = ['standard', 'higher', 'exhigh', 'lossless', 'hires'];

class UpstreamError extends Error {}

/* --------------------------------------------------------------------------
   HTTP / CORS helpers
   -------------------------------------------------------------------------- */
function allowOrigin(env) {
  return String((env && env.ECHOS_ALLOW_ORIGIN) || '*').trim() || '*';
}

function corsHeaders(env) {
  const headers = {
    'Access-Control-Allow-Origin': allowOrigin(env),
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
  };
  if (allowOrigin(env) !== '*') headers.Vary = 'Origin';
  return headers;
}

function jsonResponse(status, body, env, extra) {
  const headers = { ...corsHeaders(env), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(extra || {}) };
  return new Response(JSON.stringify(body), { status, headers });
}

function normalizePath(pathname) {
  const i = pathname.indexOf('/netease/');
  if (i >= 0) return pathname.slice(i);
  if (pathname.endsWith('/health')) return '/health';
  const stripped = pathname.replace(/^\/api(?=\/|$)/, '');
  return stripped || '/';
}

/* --------------------------------------------------------------------------
   Cookie helpers (copied semantics from server.mjs; cookies never leave tokens)
   -------------------------------------------------------------------------- */
function cookieNameAllowed(name) {
  return name !== '__proto__' && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name);
}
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
function absorbCookieString(jar, value) {
  if (typeof value !== 'string') return;
  for (const part of value.split(';')) {
    const pair = parseCookiePair(part);
    if (pair) jar[pair[0]] = pair[1];
  }
}
function setCookieList(headers) {
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const raw = headers.get('set-cookie');
  if (!raw) return [];
  return raw.split(/,(?=\s*[A-Za-z0-9!#$%&'*+\-.^_`|~]+=)/);
}
function absorbSetCookies(jar, list) {
  for (const line of Array.isArray(list) ? list : []) {
    if (typeof line !== 'string') continue;
    const pair = parseCookiePair(line.split(';', 1)[0]);
    if (pair) jar[pair[0]] = pair[1];
  }
}
function absorbBodyCookies(jar, json) {
  if (!json || typeof json !== 'object') return;
  for (const field of ['cookie', 'cookies']) {
    const value = json[field];
    if (typeof value === 'string') absorbCookieString(jar, value);
    else if (Array.isArray(value)) for (const item of value) if (typeof item === 'string') absorbCookieString(jar, item);
  }
}
function cookieHeaderFor(jar) {
  const parts = [];
  if (jar && typeof jar === 'object') {
    for (const [name, value] of Object.entries(jar)) {
      if (cookieNameAllowed(name) && cookieValueAllowed(value) && value !== '') parts.push(`${name}=${value}`);
    }
  }
  return parts.join('; ');
}
function sanitizeJar(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  let count = 0;
  for (const [name, value] of Object.entries(input)) {
    if (count >= 32) break;
    if (cookieNameAllowed(name) && cookieValueAllowed(value)) {
      out[name] = value;
      count += 1;
    }
  }
  return out;
}

/* --------------------------------------------------------------------------
   Encrypted opaque tokens (AES-GCM, key derived from the server secret)
   -------------------------------------------------------------------------- */
function b64url(bytes) {
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(text) {
  const s = String(text || '').replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(s + '='.repeat((4 - (s.length % 4)) % 4), 'base64');
}
async function aesKey(secret, purpose) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`echos-online-auth:v1:${purpose}:${secret}`));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}
async function sealToken(secret, purpose, payload) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(secret, purpose);
  const plain = new TextEncoder().encode(JSON.stringify(payload));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
  const out = new Uint8Array(iv.length + cipher.length);
  out.set(iv, 0);
  out.set(cipher, iv.length);
  return b64url(out);
}
async function openToken(secret, purpose, token) {
  try {
    const bytes = unb64url(token);
    if (bytes.length < 12 + 16) return null;
    const iv = bytes.subarray(0, 12);
    const cipher = bytes.subarray(12);
    const key = await aesKey(secret, purpose);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
    const payload = JSON.parse(new TextDecoder().decode(plain));
    if (!payload || payload.v !== 1 || payload.typ !== (purpose === 'session' ? 's' : 'p')) return null;
    if (!Number.isFinite(Number(payload.exp)) || Number(payload.exp) <= Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

/* --------------------------------------------------------------------------
   Upstream calls
   -------------------------------------------------------------------------- */
async function upstreamJson(url, { method = 'GET', body = null, cookie = '', headers = API_HEADERS, timeoutMs = 10000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const h = { ...headers };
    if (cookie) h.Cookie = cookie;
    if (body != null) h['Content-Type'] = 'application/x-www-form-urlencoded';
    const res = await fetch(url, { method, headers: h, body: body == null ? undefined : body, signal: ctrl.signal, redirect: 'manual' });
    const cookies = setCookieList(res.headers);
    const text = await res.text();
    if (res.status !== 200) throw new UpstreamError(`upstream HTTP ${res.status}`);
    const trimmed = text.trim();
    if (!trimmed) throw new UpstreamError('upstream empty body');
    let json;
    try {
      json = JSON.parse(trimmed);
    } catch {
      throw new UpstreamError('upstream invalid JSON');
    }
    return { json, cookies };
  } catch (err) {
    if (err && err.name === 'AbortError') throw new UpstreamError('upstream timeout');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function loginPost(pathname, fields, cookie = '', env) {
  return upstreamJson(`${loginBase(env)}${pathname}`, {
    method: 'POST',
    body: new URLSearchParams(fields).toString(),
    cookie,
    headers: LOGIN_HEADERS,
    timeoutMs: 10000,
  });
}

function apiPost(pathname, fields, cookie, env) {
  return upstreamJson(`${apiBase(env)}${pathname}`, {
    method: 'POST',
    body: fields instanceof URLSearchParams ? fields.toString() : new URLSearchParams(fields).toString(),
    cookie,
    headers: API_HEADERS,
    timeoutMs: 8000,
  });
}

function cleanText(value) {
  return typeof value === 'string' ? value.replace(/\u0000/g, '').trim() : '';
}
function toHttpsUrl(value) {
  let s = cleanText(value);
  if (!s) return '';
  if (s.indexOf('//') === 0) s = 'https:' + s;
  else if (/^http:\/\//i.test(s)) s = 'https://' + s.slice(7);
  return /^https:\/\/[^\s]+$/i.test(s) ? s : '';
}
function normalizeProfile(raw) {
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
async function fetchProfile(cookie, env) {
  const { json } = await upstreamJson(`${apiBase(env)}/api/w/nuser/account/get`, {
    method: 'GET',
    cookie,
    headers: API_HEADERS,
    timeoutMs: 10000,
  });
  if (Number(json && json.code) !== 200) throw new UpstreamError('account upstream code');
  return normalizeProfile(json && json.profile);
}

/* --------------------------------------------------------------------------
   QR code
   -------------------------------------------------------------------------- */
function qrSvgDataUrl(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const count = qr.getModuleCount();
  const margin = 4;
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

/* --------------------------------------------------------------------------
   Official audio
   -------------------------------------------------------------------------- */
function isAllowedAudioHost(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:') return false;
    return /(^|\.)music\.126\.net$/i.test(u.hostname) || /(^|\.)126\.net$/i.test(u.hostname);
  } catch {
    return false;
  }
}
function describeQuality({ level, br, type, trial }) {
  const name = QUALITY_NAMES[level] || '';
  const kbps = br ? `${Math.round(br / 1000)}k` : '';
  const format = type ? String(type).toUpperCase() : '';
  const detail = [name, kbps, format].filter(Boolean).join(' ');
  if (trial) return detail ? `试听 30 秒 · ${detail}` : '试听 30 秒';
  return detail || '官方音源';
}
function resolveLevel(env) {
  const raw = String((env && env.ECHOS_NETEASE_LEVEL) || '').trim().toLowerCase();
  if (!raw) return 'exhigh';
  return ALLOWED_LEVELS.includes(raw) ? raw : 'exhigh';
}

async function officialAudioUrl(id, jar, env) {
  const level = resolveLevel(env);
  const form = new URLSearchParams({ ids: JSON.stringify([id]), level, encodeType: 'mp3' });
  const { json } = await apiPost('/api/song/enhance/player/url/v1', form, cookieHeaderFor(jar), env);
  if (Number(json && json.code) !== 200) throw new UpstreamError('song-url upstream code');
  const list = Array.isArray(json.data) ? json.data : [];
  const item = list.find((candidate) => candidate && String(candidate.id) === String(id)) || list[0] || null;
  const feeRaw = Number(item && item.fee);
  const fee = Number.isFinite(feeRaw) ? feeRaw : 0;
  const rawUrl = item && typeof item.url === 'string' ? item.url.trim() : '';
  if (!item || Number(item.code) !== 200 || !rawUrl) return null;
  const url = toHttpsUrl(rawUrl);
  if (!url || !isAllowedAudioHost(url)) throw new UpstreamError('unexpected audio host');
  const trial = !!(item.freeTrialInfo && typeof item.freeTrialInfo === 'object');
  const brRaw = Number(item.br);
  const sizeRaw = Number(item.size);
  const br = Number.isFinite(brRaw) && brRaw > 0 ? Math.round(brRaw) : null;
  const size = Number.isFinite(sizeRaw) && sizeRaw > 0 ? Math.round(sizeRaw) : null;
  const itemLevel = cleanText(String(item.level || '')).slice(0, 24);
  const type = cleanText(String(item.type || '')).slice(0, 16);
  const entry = {
    url,
    source: 'official',
    br,
    size,
    official: true,
    loggedIn: true,
    trial,
    vip: fee === 1,
    quality: describeQuality({ level: itemLevel, br, type, trial }),
    level: itemLevel || null,
    type: type || null,
    fee,
  };
  if (trial) {
    const start = Number(item.freeTrialInfo.start);
    const end = Number(item.freeTrialInfo.end);
    entry.trialInfo = { start: Number.isFinite(start) ? start : 0, end: Number.isFinite(end) ? end : 0 };
  }
  return entry;
}

/* --------------------------------------------------------------------------
   Route implementations
   -------------------------------------------------------------------------- */
function authToken(request) {
  const header = request.headers.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : '';
}

async function qrKey(secret, env) {
  const { json, cookies } = await loginPost('/api/login/qrcode/unikey', { type: '3' }, '', env);
  if (Number(json && json.code) !== 200) throw new UpstreamError('unikey upstream code');
  const upstreamKey = cleanText(String((json && json.unikey) || ''));
  if (!QR_KEY_RE.test(upstreamKey)) throw new UpstreamError('unikey response had no usable key');
  const jar = {};
  absorbSetCookies(jar, cookies);
  absorbBodyCookies(jar, json);
  const pending = await sealToken(secret, 'pending', {
    v: 1,
    typ: 'p',
    exp: Date.now() + PENDING_TTL_MS,
    key: upstreamKey,
    cookies: sanitizeJar(jar),
  });
  const loginUrl = `https://music.163.com/login?codekey=${encodeURIComponent(upstreamKey)}`;
  return jsonResponse(200, { ok: true, key: pending, url: loginUrl, qrDataUrl: qrSvgDataUrl(loginUrl) }, env);
}

async function qrCheck(request, url, secret, env) {
  const pendingToken = cleanText(url.searchParams.get('key') || '');
  if (!pendingToken) return jsonResponse(400, { error: 'invalid_request', message: '缺少二维码参数，请刷新后重试。' }, env);
  const pending = await openToken(secret, 'pending', pendingToken);
  if (!pending || !QR_KEY_RE.test(pending.key || '')) {
    return jsonResponse(400, { error: 'invalid_request', message: '二维码已失效，请刷新后重试。' }, env);
  }
  const jar = sanitizeJar(pending.cookies);
  let reply;
  try {
    reply = await loginPost('/api/login/qrcode/client/login', { key: pending.key, type: '3' }, cookieHeaderFor(jar), env);
  } catch (err) {
    return jsonResponse(502, { error: 'upstream_failed', message: '暂时无法确认二维码状态，请稍后再试。' }, env);
  }
  absorbSetCookies(jar, reply.cookies);
  absorbBodyCookies(jar, reply.json);
  const code = Number(reply.json && reply.json.code);
  const upstreamMessage = cleanText(String((reply.json && reply.json.message) || '')).slice(0, 160);

  if (code === 803) {
    if (!jar.MUSIC_U) {
      return jsonResponse(200, { code: 803, message: '登录失败：未收到完整的登录凭证，请重新扫描二维码。', loggedIn: false, error: 'login_failed' }, env);
    }
    let profile = null;
    try {
      profile = await fetchProfile(cookieHeaderFor(jar), env);
    } catch (err) {
      return jsonResponse(502, { error: 'upstream_failed', message: '暂时无法核对登录状态，请稍后再试。' }, env);
    }
    if (!profile) {
      return jsonResponse(200, { code: 803, message: '登录失败：账号校验未通过，请重新扫描二维码。', loggedIn: false, error: 'login_failed' }, env);
    }
    const session = await sealToken(secret, 'session', {
      v: 1,
      typ: 's',
      exp: Date.now() + SESSION_TTL_MS,
      cookies: sanitizeJar(jar),
      profile,
    });
    return jsonResponse(200, { code: 803, message: upstreamMessage || QR_CODE_MESSAGES[803], loggedIn: true, profile, session }, env);
  }

  const known = code === 800 || code === 801 || code === 802;
  const payload = {
    code: Number.isFinite(code) ? code : 0,
    message: upstreamMessage || QR_CODE_MESSAGES[code] || '登录二维码状态异常，请重新获取二维码。',
    loggedIn: false,
  };
  if (!known) payload.error = 'unexpected_code';
  payload.pending = await sealToken(secret, 'pending', {
    v: 1,
    typ: 'p',
    exp: pending.exp,
    key: pending.key,
    cookies: sanitizeJar(jar),
  });
  return jsonResponse(200, payload, env);
}

async function loginStatus(request, secret, env) {
  const token = authToken(request);
  if (!token) return jsonResponse(200, { loggedIn: false, profile: null, verified: false }, env);
  const session = await openToken(secret, 'session', token);
  if (!session) return jsonResponse(200, { loggedIn: false, profile: null, verified: true }, env);
  try {
    const profile = await fetchProfile(cookieHeaderFor(sanitizeJar(session.cookies)), env);
    if (!profile) return jsonResponse(200, { loggedIn: false, profile: null, verified: true }, env);
    const renewed = await sealToken(secret, 'session', {
      v: 1,
      typ: 's',
      exp: Date.now() + SESSION_TTL_MS,
      cookies: sanitizeJar(session.cookies),
      profile,
    });
    return jsonResponse(200, { loggedIn: true, profile, verified: true, session: renewed }, env);
  } catch (err) {
    const profile = normalizeProfile(session.profile);
    if (profile) return jsonResponse(200, { loggedIn: true, profile, verified: false }, env);
    return jsonResponse(200, { loggedIn: false, profile: null, verified: false }, env);
  }
}

async function audioUrl(request, url, secret, env) {
  const id = cleanText(url.searchParams.get('id') || '');
  if (!/^\d{1,15}$/.test(id)) return jsonResponse(400, { error: 'invalid_request', message: '歌曲 ID 不正确。' }, env);
  const token = authToken(request);
  const session = token ? await openToken(secret, 'session', token) : null;
  if (!session) return jsonResponse(401, { error: 'login_required', message: '请先登录网易云音乐。' }, env);
  try {
    const entry = await officialAudioUrl(id, sanitizeJar(session.cookies), env);
    if (!entry) return jsonResponse(404, { error: 'audio_unavailable', message: '当前账号没有可播放的官方音源。', id }, env);
    return jsonResponse(200, { id, ...entry }, env);
  } catch (err) {
    return jsonResponse(502, { error: 'upstream_failed', message: '官方音源暂时不可用，请稍后再试。' }, env);
  }
}

/* --------------------------------------------------------------------------
   Author recommendations (NetEase Blobs) — admin is exclusively userId 1339611742
   -------------------------------------------------------------------------- */
async function readJsonBody(request, maxBytes = 160 * 1024) {
  const text = await request.text();
  if (text.length > maxBytes) throw new RecommendationStoreError('提交的内容太长了。');
  if (!text) return {};
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object');
    return data;
  } catch (err) {
    throw new RecommendationStoreError('请求内容不是有效的 JSON。');
  }
}

async function requireAdmin(request, secret, env) {
  const token = authToken(request);
  if (!token) return { response: jsonResponse(401, { error: 'login_required', message: '请先登录网易云音乐。' }, env) };
  const session = await openToken(secret, 'session', token);
  if (!session) return { response: jsonResponse(401, { error: 'login_required', message: '登录已失效，请重新登录。' }, env) };
  let profile = normalizeProfile(session.profile);
  if (!profile) {
    try {
      profile = await fetchProfile(cookieHeaderFor(sanitizeJar(session.cookies)), env);
    } catch (err) {
      profile = null;
    }
  }
  if (!profile) return { response: jsonResponse(401, { error: 'login_required', message: '登录已失效，请重新登录。' }, env) };
  if (String(profile.userId) !== ADMIN_NETEASE_ID) {
    return { response: jsonResponse(403, { error: 'forbidden', message: '只有站点作者可以管理专辑推荐。' }, env) };
  }
  return { session, profile };
}

async function listPublicRecommendations(env) {
  const now = new Date();
  const today = todayBeijing(now);
  const all = await readRecommendations(env);
  const recommendations = publicRecommendations(all, now);
  return jsonResponse(200, { ok: true, recommendations, today }, env);
}

async function listAdminRecommendations(request, secret, env) {
  const auth = await requireAdmin(request, secret, env);
  if (auth.response) return auth.response;
  const now = new Date();
  const today = todayBeijing(now);
  const all = sortRecommendations(decorateRecommendations(await readRecommendations(env))).map((rec) => ({
    ...rec, published: isPublished(rec, now),
  }));
  return jsonResponse(200, { ok: true, recommendations: all, today }, env);
}

async function createRecommendation(request, secret, env) {
  const auth = await requireAdmin(request, secret, env);
  if (auth.response) return auth.response;
  const body = await readJsonBody(request);
  const rec = normalizeRecommendationInput(body, null);
  const list = await readRecommendations(env);
  list.push(rec);
  await writeRecommendations(env, list);
  const now = new Date();
  const decorated = decorateRecommendations(list);
  const recommendation = decorated.find((r) => r && String(r.id) === String(rec.id)) || { ...rec, ordinal: 1 };
  return jsonResponse(201, {
    ok: true,
    recommendation: { ...recommendation, published: isPublished(recommendation, now) },
    today: todayBeijing(now),
  }, env);
}

async function updateRecommendation(request, secret, env, id) {
  const auth = await requireAdmin(request, secret, env);
  if (auth.response) return auth.response;
  const body = await readJsonBody(request);
  const list = await readRecommendations(env);
  const index = list.findIndex((r) => r && String(r.id) === id);
  if (index < 0) return jsonResponse(404, { error: 'not_found', message: '没有找到这条推荐。' }, env);
  const updated = normalizeRecommendationInput(body, list[index]);
  list[index] = updated;
  await writeRecommendations(env, list);
  const now = new Date();
  const decorated = decorateRecommendations(list);
  const recommendation = decorated.find((r) => r && String(r.id) === String(updated.id)) || { ...updated, ordinal: 1 };
  return jsonResponse(200, {
    ok: true,
    recommendation: { ...recommendation, published: isPublished(recommendation, now) },
    today: todayBeijing(now),
  }, env);
}

async function deleteRecommendation(request, secret, env, id) {
  const auth = await requireAdmin(request, secret, env);
  if (auth.response) return auth.response;
  const list = await readRecommendations(env);
  const next = list.filter((r) => !(r && String(r.id) === id));
  if (next.length === list.length) return jsonResponse(404, { error: 'not_found', message: '没有找到这条推荐。' }, env);
  await writeRecommendations(env, next);
  return jsonResponse(200, { ok: true, id, today: todayBeijing() }, env);
}

/* --------------------------------------------------------------------------
   Entry point
   -------------------------------------------------------------------------- */
export async function handleRequest(request, env = process.env) {
  const method = String(request.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(env) });
  if (method !== 'GET' && method !== 'POST' && method !== 'PUT' && method !== 'DELETE') {
    return jsonResponse(405, { error: 'method_not_allowed', message: 'Method not allowed.' }, env, { Allow: 'GET, POST, PUT, DELETE, OPTIONS' });
  }
  const url = new URL(request.url);
  const path = normalizePath(url.pathname);
  const secret = String((env && env.ECHOS_SESSION_SECRET) || '').trim();

  try {
    if (path === '/health') {
      return jsonResponse(200, {
        ok: true, service: 'echos-online-auth', version: 3, configured: secret.length >= 32,
        recommendations: storeKind(env),
      }, env);
    }
    if (secret.length < 32) {
      return jsonResponse(503, { error: 'not_configured', message: '在线登录服务尚未配置，请稍后再试。' }, env);
    }

    if (path === '/recommendations' && method === 'GET') return await listPublicRecommendations(env);
    if (path === '/recommendations/admin' && method === 'GET') return await listAdminRecommendations(request, secret, env);
    if (path === '/recommendations' && method === 'POST') return await createRecommendation(request, secret, env);
    const recMatch = /^\/recommendations\/([^/]+)$/.exec(path);
    if (recMatch && method === 'PUT') return await updateRecommendation(request, secret, env, decodeURIComponent(recMatch[1]));
    if (recMatch && method === 'DELETE') return await deleteRecommendation(request, secret, env, decodeURIComponent(recMatch[1]));

    if (path === '/netease/login/status') return loginStatus(request, secret, env);
    if (path === '/netease/login/qr/key') return qrKey(secret, env);
    if (path === '/netease/login/qr/check') return qrCheck(request, url, secret, env);
    if (path === '/netease/logout') return jsonResponse(200, { loggedIn: false }, env);
    if (path === '/netease/audio-url') return audioUrl(request, url, secret, env);
    return jsonResponse(404, { error: 'not_found', message: 'Unknown online-login route.' }, env);
  } catch (err) {
    // Never log request/response cookies or tokens.
    console.error(`[echos-online-auth] ${path} failed: ${(err && err.message) || 'error'}`);
    if (err instanceof RecommendationStoreError) {
      const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 400;
      return jsonResponse(status, { error: status === 400 ? 'invalid_request' : 'store_unavailable', message: err.message || '推荐服务暂时不可用。' }, env);
    }
    if (err instanceof UpstreamError) {
      return jsonResponse(502, { error: 'upstream_failed', message: '网易云音乐暂时没有响应，请稍后再试。' }, env);
    }
    return jsonResponse(500, { error: 'server_error', message: '在线登录服务暂时不可用，请稍后再试。' }, env);
  }
}

export default handleRequest;
