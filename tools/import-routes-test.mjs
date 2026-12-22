/* Online import routes test — serverless/netease-api.mjs
 * Verifies the routes used by the library generator in hosted online mode:
 *   GET /netease/playlist?id=...
 *   GET /netease/user-albums[?uid=...]
 *   GET /netease/albums?ids=...
 * A local mock upstream stands in for music.163.com; no network is used.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { handleRequest } from '../serverless/netease-api.mjs';

const SECRET = 'import-routes-test-secret-0123456789abcdef';
const USER_ID = 42;
let checks = 0;
let failures = 0;
function check(name, cond, detail) {
  checks += 1;
  if (cond) console.log(`PASS ${name}`);
  else {
    failures += 1;
    console.error(`FAIL ${name}${detail !== undefined ? ` :: ${JSON.stringify(detail)}` : ''}`);
  }
}

function forgeSession(payload = { cookies: { MUSIC_U: 'demo-cookie' }, profile: { userId: USER_ID, nickname: 'Tester' } }) {
  const key = crypto.createHash('sha256').update(`echos-online-auth:v1:session:${SECRET}`).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify({
    v: 1, typ: 's', exp: Date.now() + 3600 * 1000, ...payload,
  }), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function startMock() {
  const seen = { playlistCookie: '', sublistCookie: '', playlistPosts: 0 };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/api/v6/playlist/detail') {
      seen.playlistCookie = req.headers.cookie || '';
      if (url.searchParams.get('id') === '999') return send(200, { code: 404 });
      return send(200, {
        code: 200,
        playlist: {
          id: 17608428701,
          name: '测试歌单',
          creator: { userId: 100, nickname: 'ListMaker' },
          sharedUsers: [{ userId: 55, nickname: 'Collaborator' }],
          tags: ['pop', 'chill'],
          description: '测试简介',
          trackCount: 3,
          specialType: 0,
          trackIds: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 1 }],
        },
      });
    }
    if (url.pathname === '/api/v3/song/detail') {
      const body = await readBody(req);
      seen.playlistPosts += 1;
      const c = JSON.parse(decodeURIComponent(String(new URLSearchParams(body).get('c') || '[]')));
      const all = {
        1: { id: 1, al: { id: 111, name: 'Album A', picUrl: 'http://p1.music.126.net/a.jpg' } },
        2: { id: 2, al: { id: 111, name: 'Album A', picUrl: 'http://p1.music.126.net/a.jpg' } },
        3: { id: 3, al: { id: 222, name: 'Album B', picUrl: '//p1.music.126.net/b.jpg' } },
      };
      return send(200, { code: 200, songs: c.map((x) => all[x.id]).filter(Boolean) });
    }
    if (url.pathname === '/api/album/sublist') {
      seen.sublistCookie = req.headers.cookie || '';
      if (!/MUSIC_U=demo-cookie/.test(req.headers.cookie || '')) return send(200, { code: 301 });
      return send(200, {
        code: 200,
        hasMore: false,
        data: [
          { id: 333, name: 'Collected C', picUrl: 'http://p1.music.126.net/c.jpg', artists: [{ id: 3, name: 'Artist C' }] },
          { id: 333, name: 'Collected C dup', picUrl: 'http://p1.music.126.net/c.jpg', artists: [{ id: 3, name: 'Artist C' }] },
        ],
      });
    }
    if (url.pathname === '/api/v1/album/333') {
      return send(200, {
        code: 200,
        album: { id: 333, name: 'Collected C', picUrl: 'http://p1.music.126.net/c.jpg', artists: [{ id: 3, name: 'Artist C' }], publishTime: 1600000000000 },
        songs: [
          { id: 10, name: 'Track One', no: 1, cd: '1', dt: 180000, ar: [{ name: 'Artist C' }] },
          { id: 11, name: 'Track Two', no: 6, cd: '2', dt: 190000, ar: [{ name: 'Artist C' }] },
        ],
      });
    }
    if (url.pathname === '/api/song/play/about/block/page') return send(200, { code: 200, data: { blocks: [] } });
    return send(404, { code: 404, msg: 'not found' });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

async function call(env, path, { token } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await handleRequest(new Request(`https://example.test/api${path}`, { method: 'GET', headers }), env);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (err) { json = { raw: text }; }
  return { status: res.status, json };
}

const mock = await startMock();
const env = {
  ECHOS_SESSION_SECRET: SECRET,
  ECHOS_NETEASE_API_BASE: mock.base,
  ECHOS_NETEASE_LOGIN_BASE: mock.base,
};
const token = forgeSession();
try {
  // --- playlist -----------------------------------------------------------
  let r = await call(env, '/netease/playlist?id=17608428701');
  check('playlist 200 without login', r.status === 200, r);
  check('playlist meta', r.json?.playlist?.name === '测试歌单' && r.json?.playlist?.id === '17608428701', r.json?.playlist);
  check('playlist albums order + names', JSON.stringify(r.json?.albums?.map((a) => a.id)) === '["111","222"]'
    && r.json?.albums?.[0]?.name === 'Album A' && r.json?.albums?.[1]?.name === 'Album B', r.json?.albums);
  check('playlist cover upgraded to https', r.json?.albums?.[0]?.cover === 'https://p1.music.126.net/a.jpg'
    && r.json?.albums?.[1]?.cover === 'https://p1.music.126.net/b.jpg', r.json?.albums);
  check('playlist contributors deduped', r.json?.author === 'ListMaker / Collaborator'
    && r.json?.shared === true && r.json?.contributors?.length === 2, { author: r.json?.author, shared: r.json?.shared });
  check('playlist skippedTracks 0', r.json?.skippedTracks === 0, r.json?.skippedTracks);
  check('playlist anonymous sends no cookie', mock.seen.playlistCookie === '', mock.seen.playlistCookie);

  r = await call(env, '/netease/playlist?id=17608428701', { token });
  check('playlist accepts optional session cookie', r.status === 200 && /MUSIC_U=demo-cookie/.test(mock.seen.playlistCookie), mock.seen.playlistCookie);

  r = await call(env, '/netease/playlist?id=999');
  check('playlist 404 -> 404 playlist_not_found', r.status === 404 && r.json?.error === 'playlist_not_found', r);

  r = await call(env, '/netease/playlist?id=abc');
  check('playlist bad id -> 400', r.status === 400 && r.json?.error === 'invalid_playlist_id', r);

  // --- user-albums --------------------------------------------------------
  r = await call(env, '/netease/user-albums');
  check('user-albums no token -> 401 login_required', r.status === 401 && r.json?.error === 'login_required', r);

  r = await call(env, '/netease/user-albums', { token: 'not-a-real-token' });
  check('user-albums bad token -> 401', r.status === 401 && r.json?.error === 'login_required', r);

  r = await call(env, '/netease/user-albums', { token });
  check('user-albums 200 with token', r.status === 200 && r.json?.user?.userId === String(USER_ID)
    && r.json?.user?.nickname === 'Tester' && r.json?.count === 1, r);
  check('user-albums maps normalized summaries and dedupes', r.json?.albums?.length === 1
    && r.json?.albums?.[0]?.id === '333' && r.json?.albums?.[0]?.name === 'Collected C'
    && r.json?.albums?.[0]?.artist === 'Artist C', r.json?.albums);
  check('user-albums sends session cookie', /MUSIC_U=demo-cookie/.test(mock.seen.sublistCookie), mock.seen.sublistCookie);

  r = await call(env, `/netease/user-albums?uid=${USER_ID}`, { token });
  check('user-albums own uid -> 200', r.status === 200, r);

  r = await call(env, '/netease/user-albums?uid=99', { token });
  check('user-albums other uid -> 403 user_not_accessible', r.status === 403 && r.json?.error === 'user_not_accessible', r);

  r = await call(env, '/netease/user-albums?uid=xx', { token });
  check('user-albums bad uid -> 400 invalid_user_id', r.status === 400 && r.json?.error === 'invalid_user_id', r);

  // --- bulk albums --------------------------------------------------------
  r = await call(env, '/netease/albums?ids=333,444');
  check('albums bulk partial -> 200', r.status === 200 && r.json?.source === 'netease', r);
  check('albums bulk normalizes disc numbering', r.json?.albums?.['333']?.tracks?.length === 2
    && r.json?.albums?.['333']?.tracks?.[0]?.no === 1 && r.json?.albums?.['333']?.tracks?.[1]?.disc === 2
    && r.json?.albums?.['333']?.tracks?.[1]?.no === 1, r.json?.albums?.['333']?.tracks);
  check('albums bulk failed lists missing id', Array.isArray(r.json?.failed)
    && r.json?.failed?.length === 1 && r.json?.failed?.[0]?.id === '444', r.json?.failed);

  r = await call(env, '/netease/albums?ids=444,555');
  check('albums bulk all failed -> 502', r.status === 502 && r.json?.error === 'upstream_failed' && r.json?.failed?.length === 2, r);

  r = await call(env, '/netease/albums?ids=abc');
  check('albums bulk bad id -> 400', r.status === 400, r);

  r = await call(env, '/netease/albums?ids=' + Array.from({ length: 13 }, (_, i) => String(1000 + i)).join(','));
  check('albums bulk >12 ids -> 400', r.status === 400, r);

  r = await call(env, '/netease/albums?ids=');
  check('albums bulk missing ids -> 400', r.status === 400, r);
} finally {
  await new Promise((resolve) => mock.server.close(resolve));
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
