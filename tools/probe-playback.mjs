// Probe unauthenticated NetEase audio URL sources. Run: node tools/probe-playback.mjs
// Uses node:https with an explicit Agent (this machine has a dead system proxy at 127.0.0.1:11888
// and Node's fetch/undici picks it up even after env cleanup).
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const seed = JSON.parse(fs.readFileSync(path.join(root, 'data/seed-albums.json'), 'utf8'));

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const agent = new https.Agent({ keepAlive: false });
const targets = [];
for (const a of seed.albums) {
  for (const t of a.tracks.slice(0, 1)) targets.push({ id: String(t.id), name: t.name, album: a.name });
}
const args = process.argv.slice(2);
const idArgs = args.filter((a) => /^\d+$/.test(a));
if (idArgs.length) {
  targets.length = 0;
  for (const id of idArgs) targets.push({ id, name: '(arg)', album: '' });
}

function requestOnce(url, { headers = {}, timeout = 15000, wantBody = false } = {}) {
  return new Promise((resolve) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.request(
      url,
      {
        method: 'GET',
        agent: url.startsWith('https:') ? agent : undefined,
        headers: {
          'user-agent': UA,
          referer: 'https://music.163.com/',
          accept: '*/*',
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          if (wantBody && size < 4000) {
            chunks.push(c);
            size += c.length;
          } else if (!wantBody) {
            res.destroy();
          }
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: wantBody ? Buffer.concat(chunks).toString('utf8') : '',
          });
        });
        res.on('error', () => resolve({ status: res.statusCode, headers: res.headers, body: '' }));
        if (!wantBody) {
          res.once('data', () => {
            res.destroy();
            resolve({ status: res.statusCode, headers: res.headers, body: '' });
          });
        }
      }
    );
    req.setTimeout(timeout, () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ error: e.code || e.message }));
    req.end();
  });
}

async function resolveFollow(url, opts = {}) {
  const chain = [];
  let cur = url;
  for (let i = 0; i < 6; i++) {
    const r = await requestOnce(cur, opts);
    chain.push({ status: r.status, loc: r.headers?.location, ct: r.headers?.['content-type'], len: r.headers?.['content-length'] });
    if (!r.status || r.status < 300 || r.status >= 400 || !r.headers?.location) {
      return { ...r, chain, finalUrl: cur };
    }
    cur = new URL(r.headers.location, cur).toString();
    if (opts.wantBody && i === 5) break;
  }
  return { chain, finalUrl: cur };
}

async function get(url, { wantBody = false, follow = false } = {}) {
  const t0 = Date.now();
  try {
    if (follow) {
      const r = await resolveFollow(url, { wantBody });
      return { status: r.status, ms: Date.now() - t0, loc: r.finalUrl?.slice(0, 140), ct: r.headers?.['content-type'], body: r.body || '', chain: r.chain?.map((c) => c.status + (c.loc ? '→' : '') + (c.ct || '')).join(' '), error: r.error };
    }
    const r = await requestOnce(url, { wantBody });
    return { status: r.status, ms: Date.now() - t0, loc: (r.headers?.location || '').slice(0, 160), ct: r.headers?.['content-type'] || '', len: r.headers?.['content-length'] || '', body: r.body || '', error: r.error };
  } catch (e) {
    return { error: e.code || e.name + ': ' + e.message, ms: Date.now() - t0 };
  }
}

const sources = {
  'outer': (id) => `https://music.163.com/song/media/outer/url?id=${id}.mp3`,
  'api-player': (id) => `https://music.163.com/api/song/enhance/player/url?id=${id}&ids=${encodeURIComponent(`[${id}]`)}&br=128000`,
  'interface3': (id) => `https://interface3.music.163.com/api/song/enhance/player/url?ids=${encodeURIComponent(`[${id}]`)}&br=128000`,
  'api-v1': (id) => `https://music.163.com/api/song/enhance/player/url/v1?ids=${encodeURIComponent(`[${id}]`)}&level=standard&encodeType=mp3`,
  'gdstudio': (id) => `https://music-api.gdstudio.xyz/api.php?types=url&id=${id}&source=netease&br=320`,
  'meting-injahow': (id) => `https://api.injahow.cn/meting/?type=url&id=${id}`,
  'meting-qijieya': (id) => `https://api.qijieya.cn/meting/?type=url&id=${id}`,
};

const sourceArg = args.find((a) => a.startsWith('--source='));
const chosen = sourceArg ? sourceArg.split('=')[1].split(',') : ['outer', 'api-player', 'interface3', 'api-v1', 'gdstudio', 'meting-injahow', 'meting-qijieya'];
const limitArg = args.find((a) => a.startsWith('--limit='));
const limit = limitArg ? Number(limitArg.split('=')[1]) : 9;

for (const t of targets.slice(0, limit)) {
  console.log(`\n=== ${t.id} ${t.name} — ${t.album}`);
  for (const name of chosen) {
    const fn = sources[name];
    if (!fn) continue;
    const url = fn(t.id);
    const bodyWanted = ['gdstudio', 'meting-injahow', 'meting-qijieya', 'api-player', 'interface3', 'api-v1'].includes(name);
    const r = await get(url, { wantBody: bodyWanted, follow: name === 'outer' || name.startsWith('meting') || name === 'gdstudio' });
    console.log(`${name.padEnd(16)} ${String(r.status ?? r.error)} ${r.ms}ms ${r.loc || ''} ${r.ct ? '[' + r.ct + ']' : ''} ${r.chain ? 'chain=' + r.chain : ''} ${r.body ? '| ' + r.body.replace(/\s+/g, ' ').slice(0, 260) : ''}`);
  }
}
