# Echos local server + NetEase API proxy

`echos/server.mjs` is a single-file, **zero-dependency** Node HTTP server (Node built-ins only). It serves the Echos static app from `echos/` and exposes a small cached JSON API that normalizes NetEase Cloud Music album data, plus an allow-listed cover-image proxy. It also supports **NetEase account login by QR scan** and **official full-length playback** using the logged-in session (with the resolver chain below kept as fallback); see [NetEase account login (QR scan) & official playback](#netease-account-login-qr-scan--official-playback).

- Bind address: `127.0.0.1` only
- Port: `4173` by default, override with `PORT` (there is no `ECHOS_PORT` variable)
- Front-end files are read from the `echos/` directory (the directory containing `server.mjs`)

## Run

```powershell
# From E:\DSH\Workspace\ART
& "C:\Users\Plantegg\.dsh\dsh-runtimes\dsh-next-primary-runtime\dependencies\node\bin\node.exe" "E:\DSH\Workspace\ART\echos\server.mjs"

# Custom port
$env:PORT = 4174; node "E:\DSH\Workspace\ART\echos\server.mjs"

# Open the app
# http://127.0.0.1:4173/
```

Node 22+ is recommended (verified on v24.21.0). There is no `npm install` step and no `package.json` requirement.

### Environment / network caveat (important on this machine)

This machine exports dead proxy variables (`http_proxy`/`https_proxy=127.0.0.1:11888`) and `NODE_USE_ENV_PROXY=1`. The server:

1. deletes `http_proxy`, `https_proxy`, `HTTP_PROXY`, `HTTPS_PROXY`, `all_proxy`, `ALL_PROXY` and `NODE_USE_ENV_PROXY` from its own `process.env` at startup, and
2. always passes an explicit `https.Agent` to `https.request` (so Node 24's env-proxy support never kicks in).

No shell-level proxy unsetting is required. If you test NetEase from your own Node script, do both (or unset the variables before launching Node).

Tunables (environment variables):

| Var | Default | Meaning |
| --- | --- | --- |
| `PORT` | `4173` | HTTP port (1–65535) |
| `ECHOS_MIN_GAP_MS` | `1500` | Minimum spacing between two `music.163.com` calls (clamped 250–10000 ms) |
| `ECHOS_CACHE_DIR` | `.cache/netease` | Disk cache root (relative to `echos/` or absolute); the test script uses this to isolate its throw-away cache |
| `ECHOS_NETEASE_LOGIN_BASE` | `https://interface.music.163.com` | Host for QR create/poll (must be `https://`; `http://` is accepted only for loopback test servers) |
| `ECHOS_NETEASE_API_BASE` | `https://music.163.com` | Host for the official account/song endpoints (same https/loopback rule) |
| `ECHOS_NETEASE_SESSION_FILE` | `.cache/netease/session.json` | Where the logged-in cookie jar + cached profile are persisted (relative to `echos/`; created lazily, best-effort mode `0600`) |
| `ECHOS_NETEASE_LEVEL` | `exhigh` | Official playback quality requested: `standard`, `higher`, `exhigh`, `lossless`, or `hires` (actual result depends on the account's entitlement and the track) |
| `ECHOS_NETEASE_LOGIN_MIN_GAP_MS` | `600` | Minimum spacing between login-host calls (QR create/poll) |
| `ECHOS_NETEASE_LOGIN_POLL_CACHE_MS` | `1000` | Coalesce duplicate polls for the same QR key within this window (`0` disables) |
| `ECHOS_NETEASE_STATUS_TTL_MS` | `60000` | Trust a just-verified login this long before re-checking the account endpoint (`0` = verify every time) |

## Static file serving

- `GET`/`HEAD` from `echos/`; `/` serves `index.html`. No directory listing (404).
- MIME types: html, css, js/mjs, json/map, svg, webp, png, jpg/jpeg, gif, avif, ico, mp3, wav, ogg, m4a, flac, woff2, woff, ttf, otf, txt, md, xml, wasm, mp4, webm.
- `Cache-Control: no-cache` for `.html/.css/.js/.mjs/.json` (revalidate each load); other files `public, max-age=3600`. `ETag` + `Last-Modified` with `304` handling.
- Single `Range: bytes=...` supported for media (`206`/`416`), `Accept-Ranges: bytes`.
- Path traversal (`..`, `%2e%2e`, backslashes) → `403`; dot-files/dot-directories (`.cache`, `.tmp-audio`, `.git`, …) → `404`; symlinks resolving outside `echos/` are refused.
- Unknown paths → `404` (no SPA fallback). All `/api/*` routes take precedence over static files and get CORS headers.

## API conventions

- All `/api/*` responses carry `Access-Control-Allow-Origin: *` and are `Cache-Control: no-store` (server-side caching is separate; see `X-Cache`).
- `OPTIONS /api/*` → `204` with CORS allow headers. Methods other than `GET`/`HEAD`/`OPTIONS` → `405`.
- `HEAD` is supported on all API routes (same headers, empty body).
- JSON errors have the shape `{ "error": "<code>", "message": "human readable" }`.
- Successful proxied responses include `X-Cache: HIT | MISS | STALE` and `X-Cache-Age: <seconds>`.

| Error code | HTTP | When |
| --- | --- | --- |
| `invalid_request` | 400 | missing/too-long `q`, non-numeric album id or song id, missing/malformed/non-https `url`, missing/invalid login `key` |
| `forbidden_host` | 403 | cover URL host is not an allow-listed `*.music.126.net` |
| `not_found` | 404 | unknown `/api/*` route |
| `album_not_found` | 404 | NetEase has no such album |
| `audio_unavailable` | 404 | no audio resolver produced a playable NetEase CDN URL (or all resolvers were skipped); response also includes `id` and `tried[]` |
| `cover_not_found` | 404 | cover upstream returned HTTP 404 |
| `method_not_allowed` | 405 | non-GET/HEAD/OPTIONS on an API route |
| `upstream_failed` | 502 | network failure, timeout, rate limit persisted after retries, or malformed upstream payload (only if no cache entry exists); also QR create/poll upstream failures |
| `login_failed` | 200 (poll body) | `qr/check` got code 803 but NetEase supplied no `MUSIC_U` or the account check rejected it: `{code:803, loggedIn:false, error:"login_failed", message}` — treat as not logged in and re-scan |
| `unexpected_code` | 200 (poll body) | `qr/check` got a code other than 800/801/802/803: `{code:<n|0>, loggedIn:false, error:"unexpected_code", message}` — treat as failure and re-scan |

### GET /api/health

```json
{ "ok": true, "service": "echos-netease-proxy", "time": "2026-12-15T17:59:18.965Z" }
```

### GET /api/netease/search?q=&limit=

Search albums on NetEase. `q` is trimmed/collapsed; max 100 characters. `limit` is clamped to `1..30` (default `12`). Upstream call: `https://music.163.com/api/search/get/web?s=<q>&type=10&offset=0&limit=<limit>`. Results are de-duplicated by album id (first occurrence wins).

```bash
curl.exe "http://127.0.0.1:4173/api/netease/search?q=Radiohead&limit=6"
curl.exe --get "http://127.0.0.1:4173/api/netease/search" --data-urlencode "q=王菲" --data-urlencode "limit=12"
```

Response (`{source, query, albums}`):

```json
{
  "source": "netease",
  "query": "Radiohead",
  "albums": [
    {
      "id": "1720840",
      "name": "The Bends",
      "artist": "Radiohead",
      "artists": ["Radiohead"],
      "artistIds": ["99384"],
      "cover": "https://p1.music.126.net/H7ysAOLTYGA5PwMLGfrayA==/18328858835191227.jpg",
      "year": 1995,
      "releaseDate": "1995-03-13",
      "trackCount": 12,
      "company": "Beggars Group",
      "source": "netease"
    }
  ]
}
```

Observed live (cache cleared): `q=Radiohead` → 6 albums for `limit=6` (The Bends 1995, OK Computer 1997, In Rainbows 2007, A Moon Shaped Pool 2016, Kid A 2000, Pablo Honey 1993); `q=王菲` → 12 albums.

`AlbumSummary` fields:

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | NetEase album id |
| `name` | string | `"未知专辑"` fallback |
| `artist` | string | primary artist, fallback `"未知歌手"` |
| `artists` | string[] | all artist names |
| `artistIds` | string[] | matching NetEase artist ids (may be shorter) |
| `cover` | string | **original https URL** (or `""`); front-end may use it directly or via the cover proxy |
| `year` | number \| null | China-local year from `publishTime`; `null` only if upstream `publishTime` is missing/0 |
| `releaseDate` | string \| null | `"YYYY-MM-DD"` in UTC+8 from `publishTime` |
| `trackCount` | number | NetEase `size` (0 if unknown) |
| `company` | string | label, `""` if unknown |
| `source` | `"netease"` | constant |

### GET /api/netease/album/:id

Album detail + ordered track list. Upstream: `https://music.163.com/api/v1/album/<id>`.

```bash
curl.exe "http://127.0.0.1:4173/api/netease/album/21286"
curl.exe "http://127.0.0.1:4173/api/netease/album/29748"
```

Response (`{source, album}`); sample values from album `21286`:

```json
{
  "source": "netease",
  "album": {
    "id": "21286",
    "name": "华丽的冒险",
    "artist": "陈绮贞",
    "artists": ["陈绮贞"],
    "artistIds": ["7217"],
    "cover": "https://p2.music.126.net/NbGB1_vTJ6jX4B2r_I-EvA==/109951172349668373.jpg",
    "year": 2005,
    "releaseDate": "2005-09-23",
    "trackCount": 11,
    "company": "",
    "description": "…plain text, HTML stripped, entities decoded, whitespace collapsed; full album story kept, safety cap 20000 chars (ellipsis appended only when that cap is exceeded)…",
    "tracks": [
      { "id": "209228", "disc": 1, "no": 1, "name": "旅行的意义", "artist": "陈绮贞", "durationMs": 257973 }
    ],
    "source": "netease",
    "fetchedAt": "2026-12-15T17:59:22.032Z"
  }
}
```

`AlbumDetail`: same fields as `AlbumSummary` plus `description` (string, possibly `""`, the full album story kept as returned by NetEase — safety cap 20000 chars, no 600-char cut; old 600-char caches are invalidated by the v5 cache key / `album|v3` serverless key), `tracks` and `fetchedAt` (ISO timestamp of normalization). Each track: `{id: string, disc: number (1-based), no: number (1-based), name: string, artist: string ("A / B" for multiple), durationMs: number}`. `disc` comes from NetEase's per-song `cd` field (`"1"`, `"2"`, `"01"`, `"1/2"`), defaulting to `1`. Tracks keep upstream order when already ascending by `(disc, no)`, otherwise they are stable-sorted by `disc` then `no`. `trackCount` is the number of tracks returned when available, else the upstream `size`.

**Genre tags fallback (v1.1.2):** NetEase's public album API returns an empty `tags` array for most albums. When an album has no tags, the server samples up to 10 songs (round-robin across discs), fetches `POST https://music.163.com/api/song/play/about/block/page` (`songId=<id>`) and reads the `songTag` creative's `melody_style` resources (`uiElement.mainTitle.title`, e.g. `"流行-华语流行"`), collecting up to 6 unique labels into `album.tags`. Bounded and best-effort: 4 concurrent requests, 3 s per song, 5 s overall budget; failures never fail the album and are retried on a later read. Per-song results are cached 30 days (`cache/songtag`). The album cache key was bumped (`NORMALIZATION_VERSION = 5`) so old disc-less/tag-less/600-char-truncated entries are ignored.

Pre-2001 albums work: `publishTime` is **milliseconds** and is always interpreted as ms (seconds only tolerated below 1e11), then converted to UTC+8 before formatting. Example: `29748` 浮躁 → `1996-06-03`. A regression test for this is included in the probe (`--deep`).

Many older search hits historically showed `year: null` because pre-2001 ms values (< 1e12) were misread as seconds; that bug is fixed and old normalized caches are ignored via the cache-key version (`NORMALIZATION_VERSION`).

### GET /api/netease/cover?url=<encoded https url>

Image proxy for album covers/artist images.

```bash
curl.exe "http://127.0.0.1:4173/api/netease/cover?url=https%3A%2F%2Fp2.music.126.net%2FNbGB1_vTJ6jX4B2r_I-EvA%3D%3D%2F109951172349668373.jpg%3Fparam%3D600y600" -o cover.jpg
```

- `url` must be an absolute **https** URL whose hostname matches `^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.music\.126\.net$` (e.g. `p1`–`p4.music.126.net`). `http://` and bare `music.126.net` are rejected.
- Up to 3 redirects are followed, but every hop must stay on an allow-listed host.
- Success: original image bytes with the upstream `Content-Type` (or magic-byte sniffing), `Access-Control-Allow-Origin: *`, `Cache-Control: public, max-age=86400`, `X-Cache`.
- Size cap 12 MB; timeouts 10 s per attempt.
- `404` upstream → `404 {error:"cover_not_found"}`; other upstream failures → `502 {error:"upstream_failed"}`; 403 for disallowed hosts.

Tip for the front-end: append `?param=600y600` (or `300y300` for thumbnails) to the original cover URL before proxying (or while proxying) to get a resized JPEG instead of the multi-MB original. Proxied example with `param=600y600` measured **827,291 bytes, `image/jpg`**.

### GET /api/netease/song-url?id=<songId> (optional, best-effort)

Attempts `https://music.163.com/api/song/enhance/player/url?id=<id>&ids=[<id>]&br=320000`. Always responds `200 { "url": string | null }`; `null` on any failure or when NetEase returns no playable URL without a login/VIP (the normal case here, e.g. song `209228` → `null`). Kept for diagnostics only — the app now resolves playback URLs through `audio-url` below.

### GET /api/netease/audio-url?id=<songId>&skip=<source,source>

Best-effort real playback URL for one NetEase song. Sources are tried in a fixed order; only an **https URL on a NetEase host** (`*.music.126.net` or `*.126.net`) is ever returned.

| Order | Source name | Upstream | Notes |
| --- | --- | --- | --- |
| 1 | `official` | `POST https://music.163.com/api/song/enhance/player/url/v1` (form `ids=["<id>"]&level=<ECHOS_NETEASE_LEVEL>&encodeType=mp3`) with the stored login `Cookie` when logged in, anonymous otherwise | Full-length results return immediately. A 30-second VIP preview (`freeTrialInfo`) is **not** returned here; it is held back as a last resort. A failed official lookup (5 s timeout, one attempt) never blocks the resolvers. |
| 2 | `meting-qijieya` | `https://api.qijieya.cn/meting/?type=url&id=<id>` | redirect; CDN URL in the `Location` header (302), or `{url}` JSON. Live check (2026-12-16): returned full-length files for 90/92 seed tracks (all VIP-only albums included); 2 redirect targets failed DNS, handled by the next resolver |
| 3 | `gdstudio` | `https://music-api.gdstudio.xyz/api.php?types=url&id=<id>&source=netease&br=320` | JSON; returns `{url, br, size, from}` (`br` in kbps); availability is intermittent (Cloudflare 521 observed 2026-12-16) |
| 4 | `meting-injahow` | `https://api.injahow.cn/meting/?type=url&id=<id>` | redirect; same behavior as above. Live check: commonly returns only a 30-second preview (~0.5 MB) for VIP tracks, so it is the last resolver |
| last resort | `official` preview | (reuses the step-1 result) | Returned only when step 1 produced a 30-second preview and every resolver failed or was skipped |

- `id` must match `^\d{1,15}$`; otherwise `400 invalid_request`.
- `skip` is an optional comma-separated list of source names to exclude (case-insensitive, unknown names ignored): any resolver name, `official`, or `all` (which skips `official` plus all three resolvers; handy for deterministic tests). The front-end uses it after a returned URL fails to load in `<audio>`: it adds the failed `source` to `skip` and calls again for the next source. Example: `&skip=official,gdstudio`.
- Resolvers are requested once with an 8 s timeout, a 256 KiB response cap, `Referer: https://music.163.com/`, and an explicit `https.Agent` (the same dead-proxy workaround as the rest of the server). A failed candidate is logged (`audio-url <id> via <source> failed: …`) and the next one is tried. `<source>` in `tried[]` is the source name (e.g. `official`, `gdstudio`).
- Caching: the official lookup is cached under `<id>|official|<audience>|<level>` (`audience` is `anon` or `user-<userId>`), so logging in or out never serves another audience's result; resolvers stay under `<id>|<resolver>`. TTL 6 min for both; skipped sources are not added to `tried[]`. **Audio URLs never use the stale-cache fallback:** if a cached signed URL has expired and refreshing it fails, the server drops it, logs the failure and tries the next source instead of returning a URL the CDN will reject with 403.

Success (`200`, plus `X-Cache: HIT|MISS|STALE` / `X-Cache-Age`). Official full-length result (live, anonymous, free track `1330348068`):

```json
{
  "id": "1330348068",
  "url": "https://m801.music.126.net/…/….mp3",
  "source": "official",
  "br": 320000,
  "size": 5120000,
  "official": true,
  "loggedIn": false,
  "trial": false,
  "vip": false,
  "quality": "极高 320k MP3",
  "level": "exhigh",
  "type": "mp3",
  "fee": 8
}
```

Resolver result (shape unchanged, three additive fields):

```json
{
  "id": "209228",
  "url": "https://m8.music.126.net/…/….mp3",
  "source": "gdstudio",
  "br": 320,
  "size": 10321546,
  "official": false,
  "trial": false,
  "quality": "320k"
}
```

Official 30-second preview (last resort; `freeTrialInfo` present upstream):

```json
{
  "id": "209228",
  "url": "https://m7.music.126.net/…/….mp3",
  "source": "official",
  "br": 128000,
  "size": 480000,
  "official": true,
  "loggedIn": false,
  "trial": true,
  "vip": true,
  "quality": "试听 30 秒 · 标准 128k MP3",
  "level": "standard",
  "type": "mp3",
  "fee": 1,
  "trialInfo": { "start": 0, "end": 30 }
}
```

Field notes (all additive; existing consumers of `{id,url,source,br,size}` keep working):

| Field | Type | Meaning |
| --- | --- | --- |
| `official` | boolean | `true` for the official endpoint, `false` for third-party resolvers |
| `loggedIn` | boolean | (official only) whether the official request carried a stored login; the request can still return a preview or nothing |
| `trial` | boolean | `true` only for the 30-second VIP preview; never full-length |
| `vip` | boolean | (official only) upstream `fee === 1` (VIP track) |
| `quality` | string | human label, e.g. `极高 320k MP3`, `无损 FLAC 999k`, `试听 30 秒 · 标准 128k MP3`, resolver `320k` |
| `level` / `type` / `fee` | string \| null / number | (official only) upstream values, used by the label |
| `trialInfo` | `{start,end}` | (official preview only) seconds |
| `br` / `size` | number \| null | official: upstream bitrate (bps) and bytes; `gdstudio`: kbps and bytes; redirect resolvers: `null` |

`br` and `size` are whatever the source reports (`gdstudio` reports kbps, e.g. `320`, and bytes; redirect resolvers report `br: null` and `size: null`). When no source produces a playable URL — and no official preview exists either — the response is `404`:

```json
{
  "error": "audio_unavailable",
  "message": "No playable source could be resolved for this track right now.",
  "id": "209228",
  "tried": [
    { "source": "official", "error": "no official URL for this track/account" },
    { "source": "gdstudio", "error": "resolver HTTP 404" },
    { "source": "meting-injahow", "error": "resolver returned no url" }
  ]
}
```

- Resolved URLs point directly at the NetEase CDN; the server does not proxy audio bytes. They are short-lived, so the disk-cache TTL is only 6 minutes.
- The browser calls this endpoint before each track. If the returned CDN URL fails in `<audio>` for any reason (expired, geo-blocked, codec, network), the front-end retries with `skip`; if every source fails, it plays one of the bundled original demo instrumentals instead (the UI still shows the real track title and duration) and shows a toast when even that fails.
- Quality behavior observed live (anonymous, `ECHOS_NETEASE_LEVEL=exhigh`): free track `1330348068` → official full **320k MP3** (`极高 320k MP3`); VIP track `209228` → no full official URL, so a resolver supplied the URL (`gdstudio` on one run, `meting-injahow` on another; redirect resolvers report no bitrate, so `quality` is omitted). With a stored login, VIP/full-length/lossless results depend on that account's entitlement (e.g. lossless with `ECHOS_NETEASE_LEVEL=lossless` needs a VIP/SVIP account); a logged-out or non-entitled account gets a preview or no URL and the resolver fallback still applies.
- Verified live earlier: `29748` tracks (王菲《浮躁》《无常》《想像》) and `153153518` tracks (吴青峰) resolved via `gdstudio` and played in Chromium; the standalone probe showed all three resolvers successfully returning NetEase CDN targets for the nine seed albums' first tracks (with `gdstudio` fastest).

## NetEase account login (QR scan) & official playback

The site can log in to the user's own NetEase Cloud Music account by scanning a QR code with the NetEase mobile app. **QR only** — no phone/password/SMS login and no captcha flow (risk control). The browser only ever receives a whitelisted profile; the cookie jar never leaves the server.

### How it works (verified against the real endpoints)

1. `POST https://interface.music.163.com/api/login/qrcode/unikey` with form `type=3` and a UA containing `NeteaseMusicDesktop/3.0.18` → JSON `{code:200, unikey}` (the unikey looks like a UUID). `Set-Cookie` and body cookies from this reply are kept server-side per key.
2. QR content: `https://music.163.com/login?codekey=<unikey>`. There is **no official QR-image endpoint**, so the server renders the QR locally as an SVG data URL using the vendored MIT `qrcode-generator` (v2.0.4, `echos/tools/qrcode.mjs`); no external QR service is contacted. Error correction level M, 4-module quiet zone, 480×480 SVG.
3. `POST https://interface.music.163.com/api/login/qrcode/client/login` with form `key=<unikey>&type=3` → `code`: `800` expired, `801` waiting, `802` scanned (confirm on phone), `803` authorised. On 803 NetEase returns the session cookies (`MUSIC_U`, `__csrf_token`, …) via `Set-Cookie` headers and/or a `cookie` field in the body. The poll request echoes cookies accumulated for that key.
4. Login is accepted **only** when `code === 803`, a non-empty `MUSIC_U` cookie was received, **and** `GET https://music.163.com/api/w/nuser/account/get` with those cookies returns a profile. Otherwise:
   - 803 without `MUSIC_U` or rejected by the account endpoint → `{code:803, loggedIn:false, error:"login_failed", message}` (not logged in);
   - `800`/`801`/`802` → `{code, message, loggedIn:false}`;
   - any other code → `{code, message, loggedIn:false, error:"unexpected_code"}`.
   A key stays tracked for 10 minutes (max 100 keys); polls for the same key may be retried while upstream allows it.

### Official Web API used (plain `/api/*` + Cookie auth)

- Account check: `GET https://music.163.com/api/w/nuser/account/get` with `Cookie`. Anonymous/invalid → `{code:200, profile:null}` and is treated as logged out (the stored session is cleared by `login/status`). The exposed profile is whitelisted/normalised: `userId`, `nickname`, `avatarUrl` (forced https or `""`), `backgroundUrl`, `signature`, `vipType`, `isVip` (`vipType > 0`). Missing nickname → `网易云用户 <userId>`.
- Playback: `POST https://music.163.com/api/song/enhance/player/url/v1` with form `ids=["<id>"]&level=<level>&encodeType=mp3` (plus the session `Cookie` when logged in). The server reads `data[0].url/code/br/size/type/level/fee/freeTrialInfo`; only `code===200` + a non-empty URL on an allowed NetEase host is accepted, and `http://` CDN URLs are upgraded to `https://`.
- **No request crypto in this build.** The standard `weapi` scheme was implemented and tested first (`/weapi/song/enhance/player/url` and `/weapi/nuser/account/get` with AES-128-CBC + RSA `encSecKey`); from this machine every `/weapi/*` call returned HTTP 200 with an **empty body**, while the plain `/api/song/enhance/player/url/v1` and `/api/w/nuser/account/get` endpoints answered correctly with Cookie auth (and anonymously for free songs). The server therefore uses the plain official endpoints and ships no weapi code. If weapi ever becomes necessary, the reference implementation is NeteaseCloudMusicApi (`util/crypto.js`).
- Live anonymous observations (before any real-phone scan): free track `1330348068` → official full 320k MP3; VIP track `209228` → no full official URL (resolvers used). The official endpoint can return a 30-second VIP preview for non-entitled callers; `audio-url` holds it back as a last resort (see above).

### Session persistence

- File: `echos/.cache/netease/session.json` (override with `ECHOS_NETEASE_SESSION_FILE`, relative to `echos/`). Content: `{version, savedAt, verifiedAt, profile, cookies}` written atomically (temp + rename), best-effort `0600` permissions, created lazily on first login. Loaded once at startup, so the login survives server restarts. A corrupt/unreadable file (or one without `MUSIC_U`) is treated as logged out. `.cache` is never served statically (dot paths → 404).
- Cookie values are never returned to the browser and never logged; upstream error strings never embed response-body snippets (a 803 body can contain cookies). Error logs for login only mention codes/userId/vipType.
- Logout deletes the file and clears memory; invalid stored cookies are cleared on the next `login/status` (or when the account endpoint rejects them). There is no refresh flow: `MUSIC_U` is long-lived and when NetEase rejects it the server just clears the session.
- Official playback requests reuse the stored login automatically (no token or cookie from the browser). Cache entries are keyed by audience (`anon` vs `user-<userId>`), so logging in/out never mixes results.

### Endpoints

All are `GET` (HEAD supported; JSON + CORS like every `/api/*` route). No request body, no auth from the browser.

#### GET /api/netease/login/qr/key

```bash
curl.exe "http://127.0.0.1:4173/api/netease/login/qr/key"
```

Creates a new unikey and returns it together with the QR content and an inline SVG data URL:

```json
{
  "ok": true,
  "key": "5f0d6c8e-5a1e-4c4a-9f6d-0d4f3e2a1b7c",
  "url": "https://music.163.com/login?codekey=5f0d6c8e-5a1e-4c4a-9f6d-0d4f3e2a1b7c",
  "qrDataUrl": "data:image/svg+xml;base64,PHN2ZyB4bWxucz0i…"
}
```

- Client: render `<img src=qrDataUrl alt="网易云音乐登录二维码">` (it is a ready-to-use image; nothing else needed) and optionally show `url` as text. The QR encodes exactly `url`.
- `key` chars are `[A-Za-z0-9_-]`, 8–128 long; pass it back verbatim to `qr/check`.
- Errors: `502 {error:"upstream_failed", message:"Could not create a NetEase login QR code right now."}` when the login host fails/times out/returns no usable key.

#### GET /api/netease/login/qr/check?key=\<key\>

```bash
curl.exe "http://127.0.0.1:4173/api/netease/login/qr/check?key=5f0d6c8e-5a1e-4c4a-9f6d-0d4f3e2a1b7c"
```

Poll this while the modal is open (~every 2 s; the server coalesces duplicate polls for the same key for 1 s). HTTP 200 is used for all QR states; branch on `code` / `loggedIn`:

| Case | Response body |
| --- | --- |
| waiting | `{ "code": 801, "message": "等待扫码", "loggedIn": false }` |
| scanned, awaiting phone confirmation | `{ "code": 802, "message": "已扫码，请在手机上确认", "loggedIn": false }` |
| expired | `{ "code": 800, "message": "二维码已过期，请重新获取。", "loggedIn": false }` |
| **logged in** | `{ "code": 803, "message": "登录成功", "loggedIn": true, "profile": { "userId": 123456789, "nickname": "…", "avatarUrl": "https://…", "backgroundUrl": "", "signature": "", "vipType": 11, "isVip": true } }` |
| 803 but untrusted (no `MUSIC_U` / account check failed) | `{ "code": 803, "message": "登录失败：…", "loggedIn": false, "error": "login_failed" }` |
| any other upstream code | `{ "code": 0, "message": "…", "loggedIn": false, "error": "unexpected_code" }` |
| missing/invalid `key` | `400 { "error": "invalid_request", "message": "Missing or invalid \"key\" query parameter." }` |
| upstream/network failure | `502 { "error": "upstream_failed", "message": "Could not check the login QR code right now." }` |

- `message` is NetEase's own message when present, otherwise the server's Chinese default shown above. `code` is a number (0 when upstream sent none).
- On a successful 803 the server persists the session and the same key is no longer tracked; a successful login is verified against the account endpoint before it is reported, so `profile` is real and ready to display.
- Keep polling through 801/802; stop on `loggedIn:true`, on `code === 800` (offer "refresh QR"), or on `error:"login_failed"`/`"unexpected_code"` (offer re-scan).
- If a key was rejected (803 without trusted cookies), the same key may be polled again later; upstream decides.

#### GET /api/netease/login/status

```bash
curl.exe "http://127.0.0.1:4173/api/netease/login/status"
```

```json
{
  "loggedIn": true,
  "profile": {
    "userId": 123456789,
    "nickname": "…",
    "avatarUrl": "https://p1.music.126.net/…?param=200y200",
    "backgroundUrl": "",
    "signature": "",
    "vipType": 11,
    "isVip": true
  },
  "verified": true
}
```

- Not logged in: `{ "loggedIn": false, "profile": null, "verified": false }` (HTTP 200, not an error).
- `verified` means the login was checked against (or, within `ECHOS_NETEASE_STATUS_TTL_MS`, has just been verified by) the account endpoint; `false` with `loggedIn:true` means a cached profile is being shown because the account endpoint could not be reached right now.
- A stored cookie rejected by the account endpoint is cleared: `{ "loggedIn": false, "profile": null, "verified": true }` and the session file is deleted.
- This is the endpoint to call on page load (and after closing the login modal).

#### GET /api/netease/logout

```bash
curl.exe "http://127.0.0.1:4173/api/netease/logout"
```

Clears the in-memory session and deletes the session file; idempotent. Response: `200 { "loggedIn": false }`. NetEase's server-side session is not revoked (no official logout call is made) — it is only forgotten locally.

### UI wiring notes

- On startup: `GET /api/netease/login/status` → keep `profile` in app state; show avatar/nickname/VIP badge when `loggedIn`.
- Login modal: `GET /api/netease/login/qr/key` → show `qrDataUrl`; then poll `GET /api/netease/login/qr/check?key=<key>` about every 2 s. Map 801 "等待扫码" / 802 "已扫码，请在手机上确认" / 800 "二维码已过期" (refresh button re-calls `qr/key`). On `loggedIn:true`, store `profile`, close the modal and (optionally) re-resolve the current track via `audio-url` so the official source is used. On HTTP 502 show a retry hint; on `error` payloads offer re-scan.
- Logout: call `GET /api/netease/logout`, clear profile, optionally re-resolve the current track.
- Playback UI can show `quality` and `official`/`trial` from `audio-url`: e.g. "官方 · 极高 320k MP3", "试听 30 秒" when `trial:true`; the existing `source`-based retry with `skip=<source>` still works for both official and resolvers (`skip=all` is available for tests).
- No login data or cookies need to be sent from the browser; never read or store them client-side.

### Tests

`echos/tools/auth-test.mjs` (zero dependencies, Node 22+):

```powershell
$node = "C:\Users\plantegg\.dsh\dsh-runtimes\dsh-next-primary-runtime\dependencies\node\bin\node.exe"

# 1) Offline end-to-end mock suite (no network, ~20 s): local mock NetEase login/playback host +
#    throw-away Echos server on a free port + temp session file. Safe to run anytime.
& $node "E:\DSH\Workspace\ART\echos\tools\auth-test.mjs"

# 2) Live read-only checks against the real NetEase endpoints, with its own throw-away server
#    (free port, temp session file, real session untouched; does not use port 4173/4174):
& $node "E:\DSH\Workspace\ART\echos\tools\auth-test.mjs" --live --spawn

# Against an already-running server (read-only unless --logout is passed):
& $node "E:\DSH\Workspace\ART\echos\tools\auth-test.mjs" --live --base http://127.0.0.1:4174
```

- Mock suite covers: QR create form/UA, QR SVG data URL, 801→802→803 flow, 803-without-cookie rejection, 803-with-invalid-cookie rejection, 803-with-valid-cookie success + persisted session, session reuse for official VIP playback, QR expiry 800, unknown key, QR key validation, upstream down/recovery (502s, server stays healthy), login/status verification + invalid-cookie cleanup, restart persistence of the session, corrupt session file, resolver fallback, trial fallback, skip semantics, `skip=all`, non-NetEase official host rejection, invalid id, logout + file removal, and a secret-leak audit (no cookie names/values in any response or log). Last run: **66/66 checks passed**.
- Live `--spawn` suite covers: health, login/status, real `qr/key` (valid key + SVG), poll 801 twice, bad key 400, unknown key non-803, session-file non-exposure, `audio-url` for free track `1330348068` and VIP track `209228`, invalid id, and leak audit; `--spawn` also seeds a fake `MUSIC_U` into its **temporary** session file first and verifies the real account endpoint rejects it (`login/status` → `{loggedIn:false, profile:null, verified:true}`) and the file is removed. Last run: **16/16 checks passed** (free track → official 320k MP3; VIP track → fallback resolver, `gdstudio` on one run and `meting-injahow` on another — redirect resolvers report `br:null`, so no quality label; anonymous).
- **Not verified in this environment (needs a real phone + account):** scanning the QR with the NetEase app (real 803), real `MUSIC_U` cookie capture, logged-in VIP full-length/lossless playback, real cookie expiry/revocation, and whether NetEase's risk control behaves differently for a real scan. All code paths around them (verification, persistence, playback request, cleanup) are covered by the mock suite; the live endpoints and anonymous/fallback paths are covered by the live suite.

## Caching and upstream robustness

Disk cache root: `echos/.cache/netease/` (override with `ECHOS_CACHE_DIR`; safe to delete while the server is stopped; dot-directories are never served statically). The login session lives in the same directory as `session.json` but is not a cache.

| Cache | Disk subdir | TTL | Notes |
| --- | --- | --- | --- |
| Search | `search/<sha256>.json` | 12 h | key includes query, limit and normalization version |
| Album | `album/<sha256>.json` | 30 d | key includes album id and normalization version |
| Cover | `cover/<sha256>.bin` + `.json` | 30 d | key is the exact upstream URL; in-memory LRU (≤80 entries / 24 MB) in front |
| Song URL | `songurl/<sha256>.json` | 5 min | diagnostics-only endpoint |
| Audio URL (official) | `audiourl/<sha256>.json` | 6 min | key is `<songId>|official|<audience>|<level>` where audience is `anon` or `user-<userId>`; upstream failures are not cached; **no stale fallback** — signed URLs are discarded when refresh fails; skipped sources are never cached |
| Audio URL (resolvers) | `audiourl/<sha256>.json` | 6 min | key is `<songId>|<resolver>`; in-memory LRU (≤400 entries) in front; failed resolver results are not cached; **no stale fallback** (a resolver outage must fall through to the next source, never to an expired URL) |
| Login QR poll | in-memory only (`qrPollCache`) | 1 s | per-key coalescing of duplicate `qr/check` polls; non-success payloads (800/801/802/failed 803) only; successful logins are not cached; cleared on logout/expiry after 10 min |
| Login status | in-memory (`verifiedAt`) | 60 s | `login/status` trusts a just-verified session for this long before re-checking the account endpoint; invalid cookies clear the session immediately |

- Entries are `{key, savedAt, data}` written atomically (temp file + rename); in-memory LRU (search 100 / album 400) in front.
- A fresh cache hit is answered without touching the network and marked `X-Cache: HIT`.
- **Stale fallback:** if a cached entry exists but is expired and the network attempt fails, the stale value is returned with `X-Cache: STALE` (and `X-Cache-Age`) rather than an error. This lets the UI keep working during NetEase rate limits/outages. Audio URL caches (`audiourl`) are the exception: signed CDN URLs are never served stale, so an upstream failure falls through to the next playback source.
- If there is no cache and the network fails after retries → `502` JSON (`upstream_failed`) instead of hanging.

Upstream request policy (`music.163.com`):

- One shared queue enforces `ECHOS_MIN_GAP_MS` (default 1500 ms; the task suggested 1.5–3 s) between API calls.
- Login host (`interface.music.163.com`, base override `ECHOS_NETEASE_LOGIN_BASE`): its own queue with `ECHOS_NETEASE_LOGIN_MIN_GAP_MS` (default 600 ms), one attempt per create/poll, 8 s timeout, 256 KiB cap, form-encoded POSTs, browser UA + `NeteaseMusicDesktop/3.0.18`; never retried into a different key.
- Official account/playback API (`music.163.com`, base override `ECHOS_NETEASE_API_BASE`): plain `GET`/`POST` through the shared queue; timeouts 8 s (account) / 5 s (song URL), 512 KiB cap, `Cookie` header only when a session exists; official song lookup failure is logged and the resolver chain continues (never turns into a 502 by itself).
- Per attempt timeout 8.5 s; total budget per API request 22 s; up to 3 attempts with backoff 2 s / 4 s (+jitter); `song-url` uses 2 attempts / 12 s.
- Retries on network errors, non-200, invalid JSON, empty bodies, and NetEase error codes other than 200 (see `-462`, `-460`, `400`, `403`, `405`, `406`). HTTP/payload 404 on album detail becomes `404 album_not_found` (no retry).
- Browser-like headers: Chrome UA, `Referer: https://music.163.com/`, JSON `Accept`.
- Upstream response cap 8 MB (covers 12 MB). Response bodies are never written to disk raw with user input in the path; disk keys are SHA-256 hashes.
- Audio resolvers (`gdstudio` / `meting-injahow` / `meting-qijieya`) are called outside the `music.163.com` queue: one attempt each, 8 s timeout, 256 KiB cap, `Referer: https://music.163.com/`, `Accept: */*`, explicit `resolverAgent` (no proxy env vars). Their results are validated before being returned: JSON `url` or redirect `Location` must be https and end in `music.126.net` / `126.net`; anything else is rejected as a failed candidate.
- `uncaughtException`/`unhandledRejection` are logged (one line) instead of killing the process; `SIGINT`/`SIGTERM` shut down cleanly; port in use exits 1 with a one-line message.

Logs are concise one-liners to stdout, e.g.:

```
[01:57:49] GET /api/netease/album/21286 200 1447ms
[01:57:51] GET /api/health 200 1ms
```

## Probe script

`echos/tools/netease-probe.mjs` is a repeatable end-to-end test for the running server (or it can spawn one).

```powershell
# Server already running on 4173
& $node "E:\DSH\Workspace\ART\echos\tools\netease-probe.mjs"

# If nothing is listening on the --base port (default 4173), start a throw-away
# server, run the checks, then stop it. With --base on a free port it won't
# disturb an already-running server on 4173.
& $node "E:\DSH\Workspace\ART\echos\tools\netease-probe.mjs" --spawn

# Extra negative + regression checks (unknown album, song-url, date normalization)
& $node "E:\DSH\Workspace\ART\echos\tools\netease-probe.mjs" --spawn --deep

# Custom target
& $node "E:\DSH\Workspace\ART\echos\tools\netease-probe.mjs" --base http://127.0.0.1:4174
```

It validates strict key sets (`AlbumSummary`, `AlbumDetail`, track), data types, de-duplication, track order, cache HIT behavior, cover bytes/content-type/CORS, host allowlist rejection, CORS preflight, routing/validation, traversal protection, and (with `--deep`) an unknown album 404, song-url null behavior, and the pre-2001 date regression (`浮躁` → `1996-06-03`). `--spawn` writes the child server log to `echos/.cache/netease/probe-server.log` and uses `PORT` derived from `--base`. Last full run: **13 passed, 0 failed**.

`echos/tools/auth-test.mjs` tests the QR-login and official-playback work: an offline end-to-end mock suite (default) and live read-only checks (`--live --spawn`). See [NetEase account login (QR scan) & official playback → Tests](#tests) for commands and coverage. Last runs: mock **66/66**, live **16/16**.

`echos/tools/probe-playback.mjs` is a separate diagnostic probe for playback sources. It queries the official NetEase endpoints (`outer`, `api-player`, `interface3`, `api-v1`) and the three audio resolvers (`gdstudio`, `meting-injahow`, `meting-qijieya`) directly with `node:https` and an explicit agent, printing status/latency/redirect chain/first bytes for each. Run `node tools/probe-playback.mjs` (first track of each seed album, limit 9), pass numeric song ids to check specific tracks, or `--source=gdstudio,meting-injahow` / `--limit=3` to narrow the run. It does not call the local `/api/netease/audio-url` route and writes nothing into the app's data files.

## Known caveats

- The NetEase endpoints are unofficial and unauthenticated; they occasionally rate-limit (`-462`/`-460`/`403`/`406`/empty) and can change shape without notice. Retries + stale cache mitigate this; if search/album requests are made back-to-back, expect ~1.5–2 s latency (queue spacing). The probe makes 5+ upstream calls and can take ~10–15 s.
- `song-url` returns `null` without login/VIP and is not used for playback. Playback resolution happens through `audio-url`, which now tries the official Web API first (using the stored QR-login session when present, otherwise anonymous) and then the **third-party public resolvers** (GD Studio and two Meting instances) that are unofficial, unauthenticated, and may rate-limit, change shape, or disappear at any time. The server falls through to the next source; the browser falls back to the bundled 27 original demo instrumentals if every source fails. Resolved NetEase CDN links can also expire or be geo-blocked, which is why the server caches them for only 6 minutes and the browser can retry with `skip`.
- Login is **QR only**; the stored cookie jar (including `MUSIC_U`) is plaintext in `.cache/netease/session.json` (best-effort `0600`). Treat that file as a secret: delete it via `GET /api/netease/logout` (or remove `.cache/netease/session.json` while the server is stopped) to log out; never commit or share `.cache`.
- **Unverified with a real account:** the QR scan itself (real 803 + real `MUSIC_U`), logged-in VIP full-length/lossless playback, and cookie expiry/revocation. The login/persistence/playback code paths are covered by the mock suite, and the real endpoints, anonymous official playback and fallback behavior by the live suite; a real phone scan is still required to confirm end-to-end entitlement.
- Official `/weapi/*` calls returned empty bodies (HTTP 200) from this environment during research; this build uses the plain `/api/song/enhance/player/url/v1` and `/api/w/nuser/account/get` endpoints with Cookie auth instead. Those are still undocumented, subject to NetEase rate limiting/risk control, and may change; the resolver fallback keeps playback working if they do.
- `ECHOS_NETEASE_LEVEL` is a request, not a guarantee: NetEase may return a lower quality (or a 30-second preview) depending on account entitlement and the track. Always read the actual result fields (`level`, `br`, `type`, `quality`, `trial`); `trial:true` means 30 seconds, not full length.
- `login/status` keeps a cached login (`loggedIn:true, verified:false`) when the account endpoint is temporarily unreachable; only an explicit rejection from the account endpoint clears the session. A 502 from `qr/check` is a network problem, not an expired QR code (keep the modal open and retry).
- All `/api/*` responses still send `Access-Control-Allow-Origin: *` (existing convention). With a stored login, any page open in the browser that can reach the loopback server can read the profile and trigger `logout` or `audio-url`, though it can never read cookies or the session file; bind stays `127.0.0.1` only, and logout is local-only (NetEase-side sessions are not revoked).
- Search ranking is NetEase's own. For `q=王菲` the current live top results include recent 2026 releases before classic albums; the UI's curated seed data is used for the 9 core albums instead.
- `year`/`releaseDate` come solely from upstream `publishTime`; albums where NetEase itself reports 0/missing get `null`. Album detail and search use the same rule.
- Cover CDN images without `?param=` are large (e.g. 3.9 MB); use `?param=600y600` or seed WebP covers for grid thumbnails.
- Static `Cache-Control: no-cache` relies on ETag revalidation; browsers may still hold stale JS/CSS after edits until refresh — hard-refresh if needed.
- Server is intentionally loopback-only and unauthenticated; do not expose it to a network. The cover proxy is restricted to `*.music.126.net` and https.
- On Windows, child processes with piped stdio can be blocked in sandboxed shells; the probe redirects the spawned server's output to a log file instead of using pipes.

## File layout (owned by this task)

```
echos/
  server.mjs                 # zero-dependency server (static + API + QR login + official playback + resolvers)
  docs/netease-api.md        # this file
  tools/netease-probe.mjs    # repeatable live probe (search/album/cover)
  tools/probe-playback.mjs   # audio-url playback resolver probe
  tools/auth-test.mjs        # QR-login + official-playback tests (offline mock suite / live read-only)
  tools/qrcode.mjs           # vendored MIT qrcode-generator v2.0.4 (local QR SVG rendering, no deps)
  .cache/netease/            # runtime caches, session.json (secret login), test logs (safe to delete)
```
