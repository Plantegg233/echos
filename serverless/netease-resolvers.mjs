/* ==========================================================================
   Echos — public NetEase audio-URL fallback for the hosted API.

   Used by netease-api.mjs only after the authenticated official source was
   unavailable (or was skipped by the caller). Mirrors the public resolver chain
   in echos/server.mjs, in the same behavioural order:

     qijieya (redirect, usually full) -> gdstudio (JSON) -> injahow (redirect)

   Every returned URL is validated against the NetEase CDN allow-list
   (*.music.126.net / *.126.net, https only) before it leaves the server.
   Timeouts are short and the whole chain has a time budget so a dead resolver
   cannot stall the request.
   ========================================================================== */

export const PUBLIC_RESOLVERS = [
  {
    name: 'qijieya',
    kind: 'redirect',
    build: (id) => `https://api.qijieya.cn/meting/?type=url&id=${encodeURIComponent(id)}`,
  },
  {
    name: 'gdstudio',
    kind: 'json',
    build: (id) => `https://music-api.gdstudio.xyz/api.php?types=url&id=${encodeURIComponent(id)}&source=netease&br=320`,
  },
  {
    name: 'injahow',
    kind: 'redirect',
    build: (id) => `https://api.injahow.cn/meting/?type=url&id=${encodeURIComponent(id)}`,
  },
];

export const PUBLIC_RESOLVER_NAMES = PUBLIC_RESOLVERS.map((r) => r.name);

/* Client-side skip names may use the local server's "meting-*" names; accept
   both spellings (and the legacy aliases) so a skip list works on either mode. */
const SKIP_ALIASES = {
  qijieya: 'qijieya',
  gdstudio: 'gdstudio',
  injahow: 'injahow',
  'meting-qijieya': 'qijieya',
  'meting-injahow': 'injahow',
};

export function normalizeSkipSet(skip) {
  const out = new Set();
  let parts;
  if (Array.isArray(skip)) parts = skip;
  else if (typeof skip === 'string') parts = skip.split(',');
  else parts = [];
  for (const raw of parts) {
    const name = String(raw == null ? '' : raw).trim().toLowerCase();
    if (!name) continue;
    if (name === 'all') {
      for (const r of PUBLIC_RESOLVERS) out.add(r.name);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(SKIP_ALIASES, name)) out.add(SKIP_ALIASES[name]);
  }
  return out;
}

function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\u0000/g, '').trim();
}

function toHttpsUrl(value) {
  let s = cleanText(value);
  if (!s) return '';
  if (s.startsWith('//')) s = `https:${s}`;
  else if (/^http:\/\//i.test(s)) s = `https://${s.slice(7)}`;
  return /^https:\/\/[^\s]+$/i.test(s) ? s : '';
}

export function isAllowedAudioHost(urlString) {
  try {
    const u = new URL(urlString);
    if (u.protocol !== 'https:') return false;
    return /(^|\.)music\.126\.net$/i.test(u.hostname) || /(^|\.)126\.net$/i.test(u.hostname);
  } catch {
    return false;
  }
}

async function readLimitedText(res, maxBytes = 256 * 1024) {
  const text = await res.text();
  if (text.length > maxBytes) throw new Error('resolver response is too large');
  return text;
}

async function resolveFromResolver(resolver, id, { fetchImpl, timeoutMs }) {
  const endpoint = resolver.build(id);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  let text = '';
  try {
    res = await fetchImpl(endpoint, {
      method: 'GET',
      headers: { Referer: 'https://music.163.com/', Accept: '*/*' },
      redirect: 'manual',
      signal: controller.signal,
    });
    if (res.status === 200) text = await readLimitedText(res);
  } catch (err) {
    if (controller.signal.aborted) throw new Error(`resolver timed out after ${timeoutMs}ms`);
    throw err;
  } finally {
    clearTimeout(timer);
  }

  if (resolver.kind === 'json') {
    if (res.status !== 200) throw new Error(`resolver HTTP ${res.status}`);
    let json;
    try {
      json = JSON.parse(text);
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

  /* Redirect resolvers answer 302 with a short-lived CDN URL in `Location`. */
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers && res.headers.get ? res.headers.get('location') : null;
    if (!location) throw new Error(`redirect resolver HTTP ${res.status} without Location`);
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

  /* Some deployments answer 200 with JSON {url} instead of redirecting. */
  if (res.status === 200) {
    try {
      const json = JSON.parse(text);
      const direct = toHttpsUrl(json && (json.url || json.data));
      if (direct && isAllowedAudioHost(direct)) {
        return { url: direct, source: resolver.name, br: Number(json.br) || null, size: Number(json.size) || null };
      }
    } catch {
      /* fall through */
    }
  }
  throw new Error(`resolver HTTP ${res.status}`);
}

/**
 * Try the public resolvers in order until one yields an allow-listed URL.
 * Never throws: failures are reported in `tried`.
 * Returns { result: {url, source, br, size} | null, tried: [{source, error}] }.
 */
export async function resolvePublicAudio(id, options = {}) {
  const skip = options.skip instanceof Set ? options.skip : normalizeSkipSet(options.skip);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const budgetMs = Number(options.budgetMs) > 0 ? Number(options.budgetMs) : 7000;
  const resolverTimeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 3500;
  const deadline = Date.now() + budgetMs;
  const tried = [];

  for (const resolver of PUBLIC_RESOLVERS) {
    if (skip.has(resolver.name)) continue;
    const remaining = deadline - Date.now();
    if (remaining < 400) {
      tried.push({ source: resolver.name, error: 'time budget exhausted' });
      continue;
    }
    const timeoutMs = Math.max(400, Math.min(resolverTimeoutMs, remaining));
    try {
      const entry = await resolveFromResolver(resolver, id, { fetchImpl, timeoutMs });
      if (entry && entry.url) return { result: entry, tried };
      tried.push({ source: resolver.name, error: 'empty result' });
    } catch (err) {
      tried.push({ source: resolver.name, error: String((err && err.message) || err).slice(0, 160) });
    }
  }
  return { result: null, tried };
}
