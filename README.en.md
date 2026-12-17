# Echos.

**A record shelf you can actually pick up.**  
A private listening archive made of jewel cases, a 3D turntable, a shelf and a cover wall — with albums and real playback sources discovered through NetEase Cloud Music.

[中文](./README.md) · English · [Live site](https://plantegg233.github.io/echos/) · [Development docs](./docs/DEVELOPMENT.md) · [GitHub](https://github.com/Plantegg233/echos)

![Echos shelf](docs/images/shelf.jpg)

> The screenshot shows a library after adding more albums. The default collection ships with three albums: David Tao — *I'm OK* (1999), Michael Jackson — *Bad* (1987), and Justin Bieber — *SWAG II* (2025). Search online to add more.

## Try it online

**<https://plantegg233.github.io/echos/>**

Open it in a browser to browse the shelf, search NetEase albums and play real audio — no Node.js or local service required. The root address <https://plantegg233.github.io/> redirects here automatically.

> The online build relies on public CORS relays and public audio resolvers, so a search may take a dozen seconds and playback availability depends on those third-party services. `Sign in` now supports NetEase QR login through a stateless Netlify backend; the session is stored as an encrypted token in this browser, with no local service required. For more reliable search and a fully local session, the local service is still recommended.
>
> Since v12, the star in the top bar opens the author's recommendations. The author's NetEase account (user ID `1339611742`) can manage them from the gear in the “Past picks” rail. Recommendations live in Netlify Blobs and need no extra database.

## What is this

Echos is not another list-style music player. It turns “pick a record, open the case, take out the CD, put it on the turntable” into a real, tactile 3D scene:

- **Shelf view** — three display layouts (Front / Sides / Halo), wheel zoom, drag-to-pan, hover cards.
- **Wall view** — a masonry wall that keeps every cover's original aspect ratio. Clicking a cover makes it fly to the centre while morphing into a front-facing jewel case.
- **Inspect** — drag to rotate a CD case in 360°, open its lid from the centre hinge, zoom with the wheel; the CD and the turntable can be handled and aligned like physical objects.
- **Playing** — the CD really flies from the tray into the turntable, lands, and only then starts playback. The case can still open and close while playing. Track list, seek bar, previous / next, volume and the full liner-notes reader live in the right panel. The player keeps the last five audio objects cached, so returning to the previous track usually avoids a fresh load; when signed in, the official source is only a fallback after the public resolvers fail, so it does not slow normal playback.
- **Sound** — subtle, realistic sounds for dragging, landing, opening the case and pressing buttons (no sound on automatic track advance).
- **Day / Night** — warm paper white or near-black copper; the transition is animated and remembered.
- **Online / Offline** — the three bundled albums work completely offline; when online you can search NetEase albums, add them to your shelf, and play real audio. The online build also supports NetEase QR login.
- **Author's picks (v12)** — a star in the top bar opens the author's latest recommendation; it can be inspected and played, with a reason, a past-picks rail and a custom `[ECH-XXX]` code.

| Open case | Now playing |
| --- | --- |
| ![CD case inspection](docs/images/inspect.jpg) | ![Playing view](docs/images/playing.jpg) |

| Wall | Night mode |
| --- | --- |
| ![Wall view](docs/images/wall.jpg) | ![Night mode](docs/images/night.jpg) |

## Four ways to run it

### 1. Online (best for sharing)

Open **<https://plantegg233.github.io/echos/>** directly. It hosts the single-file build described below: the interface, font subsets, three covers, online network layer and hosted-login configuration all live in one HTML file, with no Node.js and no sibling files required. `Sign in` at the top right performs NetEase QR login through `https://echos-netease-api.netlify.app/api`; the author's picks and past-picks rail are served by the same backend and Netlify Blobs.

### 2. Single-file build (offline / self-hosting)

Download [`Echos-standalone.html`](./Echos-standalone.html) and double-click it. The interface, font subsets, three covers and the online network layer are all inside this one file — **no Node.js and no other files required**.

- Whether opened from `file://`, an HTTP preview in a chat/cloud app, or static hosting, it first probes for a local Echos service (`127.0.0.1:4173`); if none is found, it switches to online mode automatically.
- With internet access you can search and add NetEase albums and play real audio. Offline, you can still browse, inspect and drag CDs.
- Online mode supports NetEase QR login: the single file finds the hosted backend via `meta[name="echos-online-api"]` (`https://echos-netease-api.netlify.app/api`). The backend returns only an encrypted session token, which the browser stores in `localStorage["echos.v2.netease.auth"]`; plain cookies never reach the page. When signed in, the official audio source is only a fallback after the public resolvers fail, so normal playback keeps the fast public path. Whether VIP/lossless is available depends on the account and upstream; search still relies on public relays, and the local service remains the best choice for reliable search and a fully local session.

### 3. Local service (full feature set)

Requires [Node.js 20+](https://nodejs.org/). In the project folder:

```bash
git clone https://github.com/Plantegg233/echos.git
cd echos
# On Windows you can also double-click start.bat
node server.mjs
```

Then open <http://127.0.0.1:4173>. The server has zero dependencies and only listens on localhost. Use the `PORT` environment variable to change the port:

```bash
PORT=4180 node server.mjs
```

The local service adds stable search/album APIs, a local cover proxy and cache, NetEase QR login (top-right account button), and member-quality playback. Login is stored only on this machine at `.cache/netease/session.json`; it is never uploaded anywhere.

### 4. Open the source version directly

You can also open `index.html` directly: the shelf, case inspection and the three bundled albums work without Node. When online and no local service is available, search, playback and NetEase QR login fall back to online mode (login uses the hosted backend). More reliable search, member sources and a fully local session are still best with the local service.

## Quick reference

| Action | Effect |
| --- | --- |
| Click a case / a wall tile | Fly to the centre and enter inspection |
| Click the top-bar star | Open the author's picks; shows “这里空空如也...” when nothing is published |
| Drag the inspected case | 360° rotation (`Shift` + drag for a small Z rotation); works while playing too |
| Click the lid / `Open case` | Open or close the lid, even while playing; it rotates around the centre hinge |
| Drag the CD from the tray | The CD rises to the pointer in 3D; near the case or the deck it aligns parallel to that object; drop on the deck to play, or on a closed case to auto-open → insert → close |
| Drag the CD from the deck back to the case | It glides back into the tray; it can also be dropped elsewhere |
| Drag the turntable body / click the platter | Rotate the deck / play or pause |
| `Space` | With the case open: send the CD to the deck and play; while playing: play / pause |
| `N` / `P` | Next / previous track (when the CD is on the deck) |
| `M` / `T` | Mute / toggle Day–Night |
| `L` (shelf) | Cycle layouts: Front → Sides → Halo |
| `Put away all` | Open the case if needed → return the CD → close the lid → put the case away |
| `Esc` / `Back` | Close a dialog, close the lid, or return the case to the view it came from |
| `/` or `Ctrl/⌘ + K` | Open NetEase search |
| `←` / `→` | Seek when the progress bar is focused |

See the [development docs](./docs/DEVELOPMENT.md) for more shortcuts and accessibility details.

## Author's picks (v12)

A star now sits between search and the day/night switch. Clicking it opens the author's most recent recommendation that has reached its date:

- With no recommendations it shows “这里空空如也...” and only a `Home` action.
- With a recommendation it shows “收到了新的专辑推荐！” and dock actions `Open case` / `Home` / `Add to library`; the case and CD can be inspected, opened and played as usual.
- A recommendation album's `[ECH-XXX]` code can be customised; the panel summary becomes the recommendation reason and the reader link becomes “Read the full reason”.
- The reader shows the reason above the album story plus a slightly tilted stamp, “茄 在 YY.MM.DD 推荐了这张专辑！”.
- While playing a recommendation, a hideable “往期推荐” rail appears on the left with 1:1 covers sorted newest first; the current album is dimmed. Once opened, the rail stays open while switching picks.
- `Add to library` adds the recommended album to your own shelf, after which it behaves like any other album.
- Dates use Beijing time: an item appears in the star, the rail and the public API only once its date has arrived. Future items are visible in the admin panel only, dimmed and marked “未推送”.

The admin entry is visible only to NetEase user ID `1339611742`: hover the “往期推荐” title to reveal a gear, then open the management panel. The first tile is a plus for choosing an album and filling in the reason, date, note and custom `[ECH-XXX]` code; existing picks are sorted newest first, show their date on hover, and can be edited or deleted. The server re-checks the admin identity for every management call.

All recommendations live in one site-level Netlify Blobs store (`site:echos-recommendations`); local mode writes `.cache/recommendations.json`. No database, extra server or hosting account is needed. See the [development docs](./docs/DEVELOPMENT.md) for the API and deployment details.

## Music & copyright

- This project **contains no audio files**; all bundled preview audio was removed in v9.
- Metadata and covers of the default albums come from NetEase Cloud Music public data; all rights belong to their respective owners.
- Audio URLs prefer third-party public resolvers (GD Studio / Meting); the official NetEase API (when signed in) is only a fallback after public resolvers fail. They are not guaranteed to stay available. Online mode relies on public CORS relays and may be rate-limited.
- Online login uses a stateless backend: plain cookies are encrypted into a token that stays in the current browser; the backend keeps no disk state and no account database. Never share or commit your browser token, `.cache/netease/session.json`, or `ECHOS_SESSION_SECRET`.
- This project is for personal listening, learning and interface experiments. Do not redistribute resolved URLs or account sessions, and do not use the app commercially. Respect NetEase Cloud Music's terms and copyright rules.

## Tech stack

- Vanilla HTML / CSS / JavaScript. No frontend framework, no build step, no runtime dependencies.
- All 3D is done with CSS `preserve-3d`, perspective and hand-written pose math; flights and morphs use FLIP and the Web Animations API.
- The server is a single zero-dependency Node.js file (`server.mjs`, built-in `http` / `https` / `fs`): static hosting, NetEase API proxy, QR login session, audio URL resolution and cache.
- The online-login backend is `serverless/netease-api.mjs`, a zero-dependency Web Fetch handler deployed to Netlify Functions through `netlify/functions/api.mjs`; it is stateless, wraps the session with AES-GCM, and the browser only holds an opaque token.
- Author recommendations and past picks are managed by `serverless/recommendations.mjs`; production writes to the site-level Netlify Blobs store (`site:echos-recommendations`), while local mode uses a JSON file. Neither adds a database. Admin identity is checked server-side from the NetEase session `userId`.
- `node tools/build-standalone.mjs` inlines scripts, styles, covers, font subsets, the online network layer and hosted-login configuration into one HTML file.

## Repository layout

```text
.
├─ Echos-standalone.html     # single-file build (share / open directly)
├─ index.html                # source entry
├─ app.js / core.js / extras.js / sound.js / palette.js
├─ styles.css / extras.css
├─ server.mjs                # local service (Node 20+, zero dependencies)
├─ serverless/               # stateless backend (netease-api.mjs / recommendations.mjs / vendor)
├─ netlify.toml              # Netlify Functions + static landing page config
├─ netlify/
│  ├─ functions/api.mjs      # Netlify Functions entry
│  └─ site/index.html        # backend landing page
├─ start.bat                 # one-click launcher for Windows
├─ assets/                   # covers, fonts, textures
├─ data/                     # default albums (3)
├─ docs/
│  ├─ DEVELOPMENT.md         # detailed development docs & changelog
│  └─ images/                # README screenshots
└─ tools/                    # standalone build, font subsetting, test scripts
```

## Development

- Rebuild the single file after editing sources: `node tools/build-standalone.mjs`
- The build verifies no external resources, checks inline counts and script closure, and writes `<meta name="echos-standalone">` into the file.
- The live site <https://plantegg233.github.io/echos/> is published from the `gh-pages` branch (with `Echos-standalone.html` as `index.html`); update that branch whenever you rebuild the single-file build.
- The online-login backend lives in `serverless/` and is deployed at `https://echos-netease-api.netlify.app/api`. Deployment uses the Netlify Build API with a zip containing `serverless/`, `netlify/` and `netlify.toml`, plus an `ECHOS_SESSION_SECRET` (32+ chars, stored only in Netlify env). Do not add an `/api/*` redirect; the function already exposes its route through `config.path`.
- Recommendations are stored in the site-level Netlify Blobs store `site:echos-recommendations` (the Functions runtime provides the Blobs context; no extra token is needed), or in `echos/.cache/recommendations.json` locally. Admin read/write calls accept only NetEase user ID `1339611742`.
- Architecture, local API, online login flow, verification notes and the v4–v12 changelog are in [`docs/DEVELOPMENT.md`](./docs/DEVELOPMENT.md).

## Author

Design & code: **Plantegg_**  
Open the account / login dialog from the top-right corner and you will find the `Plantegg_` signature.

Fonts: DM Mono, Instrument Serif, Manrope, Noto Sans SC and Noto Serif SC — all under the SIL Open Font License, copyright their respective authors.
