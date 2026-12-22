# Echos · 回声

**A record shelf you can pick up and play.**

Echos turns albums from NetEase Cloud Music into physical-feeling CD cases: a cover wall and a record shelf, reversible sleeves and booklets, a case you can turn in your hands, and a turntable that actually spins. Pull a record from the shelf, open the case, flip through the liner, put the disc on the turntable, and listen to a whole album.

[Live demo](https://plantegg233.github.io/echos/) · [中文](./README.md) · [Development docs](./docs/DEVELOPMENT.md)

![Echos record shelf](docs/images/shelf.jpg)

> Current version: **v1.1.3**

## Open Echos

Go to **<https://plantegg233.github.io/echos/>**. Nothing to install, and no account is needed to browse the shelf, open a case, and try the demo albums.

- Three demo albums are ready on first launch to browse, inspect, and play.
- Click `Sign in` in the top-right corner and scan the QR code with the NetEase Cloud Music app to search and add more albums, hear full-quality audio, and build a library from the albums you have collected.
- To keep Echos offline or carry it around, download [`Echos-standalone.html`](./Echos-standalone.html) and double-click it. The interface, fonts, demo albums, and online features are all inside one HTML file; playback and online search still need a connection.
- Libraries, preferences, and sign-in state are stored in the current browser and are not synced across devices or browsers. To move a library to another device, use the share code in **Library manager**.
- The web version and the standalone file keep separate data spaces. Pick one and stick with it so your records do not seem to disappear.
- A desktop Chrome / Edge browser is recommended. Narrow screens, touch devices, and keyboards work too, though dragging and page-turning feel better on desktop. Online search and audio come from third-party services, so a few tracks may be unavailable for licensing, regional, or upstream reasons.

## What you can do

### The record shelf and the cover wall

The shelf offers **Front**, **Sides**, and **Halo** arrangements. With a few albums they cluster closely; with many, they flow onto several rows or into more rings while staying centred overall. Scroll to zoom, drag empty space to pan, and move the pointer toward the top edge to bring the navigation back.

Switch to **Wall** and albums form a waterfall that preserves each cover's original aspect ratio. Click a cover and it flies toward the centre of the screen, turning into a front-facing CD case along the way. When a library holds more than 150 albums, Echos stays in Wall mode to keep browsing smooth.

Press `L` in the shelf, or use the top `Shelf` menu, to change the arrangement. The search bar remembers recent searches: click one to run it again, or use the clear button to remove search history and suggested keywords.

### A CD case you can really open

Click an album and its case flies from the shelf to the centre of the screen. Drag the case to turn it a full 360°; hold `Shift` while dragging to tilt it slightly. The case turns back to face you along the shortest arc instead of spinning the long way round. Click the lid, or `Open case`, to lift it: inside is a liner coloured from the cover, the album story, booklet-style artwork, and a record jacket with real depth.

Multi-disc albums have flip-able pages inside the case, each with its own tray and disc. Tap a page edge or a disc to turn the leaf, and tracks are numbered from 1 on each disc. Turn on auto disc change during playback to move to the next disc automatically. Or drag the disc back into its case, close the lid, or press `Put away all` to open the lid, return the disc, close the case, and put it away in one motion.

Turn the case all the way around and it will turn back to face you rather than leaving the back cover in the centre of the screen.

### Put the disc on the turntable

Once the lid is open, press `Play` or `Space`: the CD flies from its tray to the turntable spindle and starts playing after it settles. While playing, the turntable, case, and disc can still be dragged, turned, opened, and closed.

The right-hand panel holds the track list, progress bar, previous / next controls, auto disc change, and volume. When you are listening to an author's pick, the panel shows the reason for that pick, and an `Add to library` / `In library` control appears so you can keep it in your own library.

### The full story and author's picks

Click `Read the full story` for the album story, track list, year, runtime, and every moment the album has been picked by the author.

Picked albums carry a large pick stamp in the top-right corner. An album can be picked more than once: stamps and reasons stack newest first, and the reason box shows timestamps down to the second. The pick count uses a playful base-four counter: the second pick is marked 「又」, the fifth 「叕」, and the tenth 「叕叕又」.

When you enter from the star in the top bar or from the past-picks rail on the left, the right panel shows the reason for the particular pick you selected. Playing the same album from the ordinary shelf or cover wall shows the album description instead. Move the pointer to the left edge to open the past-picks rail; moving away closes it.

### Search, libraries, and data management

- Search: press `/` or `Ctrl/⌘ + K` to search for an album or artist, or paste a NetEase Cloud Music album link. Signing in also lets you import your own NetEase Cloud Music collection.
- Library manager: open it from the library dock at the bottom to create multiple libraries, switch between them, rename or delete them, import a library with a share code, or choose **Generate a library from a NetEase playlist or collection** — paste a public playlist link to collect albums in playlist order, or one-click read the albums collected by the currently signed-in account. Details are filled in for each album, so large collections take a little while.
- Echos Community: press and hold the `Echos.` mark in the top-left corner to open it. It shows visit statistics and release notes. Under **Data management** you can clear the information cache (re-match album palettes and regenerate inner artwork, and clear search history) or reset the page (clear libraries, custom albums, and sign-in state on this device and return to a fresh first launch).
- After signing in, the site author can switch between local and online data on the Data management tab; ordinary users do not see this control.

### Day, night, and small details

Warm paper-white and near-black copper-orange themes follow your system preference on first launch and remember your choice after that. Picking up a disc, opening a lid, lowering the arm, and pressing a button each have a small, synthesized sound effect; you can mute them. The experience works on wide screens, narrow screens, touch devices, and with a keyboard.

## Screens

| Halo arrangement | Full story |
| --- | --- |
| ![Halo arrangement](docs/images/halo.jpg) | ![Full story](docs/images/liner.jpg) |

## Controls

| Action | Effect |
| --- | --- |
| Click a case / wall tile | Fly to the centre for inspection |
| Drag the inspected case | Turn 360°; hold `Shift` while dragging to tilt; works during playback |
| Click the lid / `Open case` | Open or close the lid, including during playback |
| Drag the CD from its tray | Keeps a 3D spin; drop on the turntable to play, or on a closed case to open, load, and close it |
| Drag the CD from the turntable back | Slides back into the tray; the turntable fades as the CD covers the case |
| Drag the turntable body / click the platter | Turn the turntable / play or pause |
| `Play` / `Space` | Send the disc to the turntable when the lid is open; play/pause during playback |
| `N` / `P` | Next / previous track while the CD is on the turntable |
| `M` / `T` | Mute / switch between day and night |
| `L` (shelf) | Cycle the arrangement: Front → Sides → Halo |
| `Put away all` | Open the lid if needed → return the CD → close the lid → put the case away |
| `Esc` / `Back` | Close a dialog, close the lid, or return the case to its previous view |
| `/` or `Ctrl/⌘ + K` | Open NetEase Cloud Music search |
| `←` / `→` | Seek when the progress bar has focus |

## Music and copyright

- This project contains no audio files. Metadata and covers for the demo albums come from NetEase Cloud Music's public data and belong to their respective rights holders.
- Audio is resolved from third-party public sources, with NetEase Cloud Music's official source as a fallback after signing in; not every track is guaranteed to stay playable.
- Sign-in uses a QR code only. No password is collected; signing out clears the current session, and resetting the page also clears sign-in state.
- Echos is intended for personal listening, learning, and interface experiments. Please respect NetEase Cloud Music's terms and copyright rules, and do not use resolved URLs, sessions, or this application for commercial redistribution.

## Version

**v1.1.3** is the current version. It adds multi-disc cases with per-disc numbering, library management and share codes, library generation from a NetEase playlist or the signed-in collection, Echos Community and data management, cover-matched palettes and album information refresh, steadier playback and disc-change behaviour, and continued polish on the shelf, cover wall, inspection, and return animations.

Earlier v4–v13 releases were alpha previews, and v1.0.0 was the first stable release. For the latest notes, open **Echos Community → Release notes** inside the app.

## Author

Design and development: **Plantegg_**

Fonts: DM Mono, Instrument Serif, Manrope, Noto Sans SC / Noto Serif SC (all under the SIL Open Font License; rights remain with their authors).
