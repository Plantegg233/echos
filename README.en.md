# Echos · 回声

**A record shelf you can pick up and play.**

Echos is an online record collection that you can pick up, open, and spin. Albums from NetEase Cloud Music become physical-feeling CD cases with weight, sleeves, and liner notes: browse the shelf or the cover wall, pull out an album, open the case, and put the disc on a turntable for a full listen.

[Live demo](https://plantegg233.github.io/echos/) · [中文](./README.md) · [Development docs](./docs/DEVELOPMENT.md) · [v1.0.0 release](https://github.com/Plantegg233/echos/releases/tag/v1.0.0)

![Echos record shelf](docs/images/shelf.jpg)

> Current version: **v1.0.0**. Earlier releases were alpha previews.

## Open Echos

Open **<https://plantegg233.github.io/echos/>**. Nothing to install, and no account is needed just to look around. The root address <https://plantegg233.github.io/> redirects here automatically.

- The first screen is the record shelf. Three demo albums are ready to browse, inspect, and play.
- For the fuller catalogue and higher audio quality, click `Sign in` in the top-right corner and scan the QR code with the NetEase Cloud Music app.
- To keep a copy offline or on your own site, download [`Echos-standalone.html`](./Echos-standalone.html) and double-click it. The interface, fonts, demo albums, and online capabilities are all inside that single HTML file.
- To run it locally, see “Run locally” in the [development docs](./docs/DEVELOPMENT.md). The local service offers more reliable search and keeps your session on your own machine.

> A desktop Chrome / Edge browser is recommended. Covers and fonts load on first launch; online search and audio come from third-party services, so a few tracks may be unavailable because of licensing, region, or upstream availability.

## What you can do

### A shelf you can actually browse

The shelf offers **Front**, **Sides**, and **Halo** arrangements: a row facing you, a row of spines, or a circular flower of albums. Scroll to zoom, drag empty space to pan, and bring the navigation back by moving the pointer toward the top edge.

Switch to **Wall** and albums lay out as a waterfall that preserves each cover’s original aspect ratio. Click a cover and it flies toward the centre of the screen, turning into a front-facing CD case along the way.

Use `Search` in the top bar to look up albums on NetEase Cloud Music and add them to your shelf. Sort by curated order, recently added, release year, title, or artist. The stage light shifts with the palette of the album you are looking at.

### A CD case you can really open

Click an album and its case flies from its place on the shelf to the centre of the screen. Drag the case to turn it a full 360° (hold `Shift` while dragging for a slight Z-axis tilt). Click the lid, or `Open case`, to lift it: inside is a liner page coloured from the cover, and on the back a record jacket with real depth.

Turn the case several times and let go — it stays where you left it instead of snapping back. The palette text on the liner stays fixed to the cover’s palette in both day and night themes.

### Put the disc on the turntable

Once the lid is open, press `Play` or `Space`: the CD flies from its tray to the turntable spindle and starts playing after it settles. While playing, the turntable, case, and disc can still be dragged, turned, opened, and closed.

Drag the CD back into its case, close the lid, or press `Put away all` to let Echos open the lid, return the disc, close the case, and put it away in one motion. The right-hand panel holds the track list, progress bar, previous / next controls, and volume. When you are listening to an author’s pick, the panel shows the reason for that pick, and an `Add to library` / `In library` control appears to the left of `Put away all`.

### Read the whole record

Click `Read the full story` for the album story, track list, year, runtime, and every moment the album has been picked by the author.

If the album has been picked, the top-right corner carries a large pick stamp. An album can be picked more than once: stamps and reasons stack newest first, and the reason box shows timestamps down to the second. The pick count uses a playful base-four counter: the second pick is marked 「又」, the fifth 「叕」, and the tenth 「叕叕又」.

When you enter from the star in the top bar or from the past-picks rail on the left, the right panel shows the reason for the particular pick you selected. Playing the same album from the ordinary shelf or cover wall shows the album description instead, while the full story still keeps every pick.

### Past picks

While listening to an author’s pick, a “Past picks” rail peeks out from the left edge. Each pick has its own cover item, so multiple picks of the same album appear separately. Move the pointer into it to open it; move away and it closes at once. It and the top navigation never cover the screen at the same time, and the rail stays out of the way while a new case is opening. Click any item and the case, turntable, and panel switch to that pick together.

### Day, night, and small details

Warm paper-white and near-black copper-orange themes follow your system preference on first launch and remember your choice after that. Picking up a disc, opening a lid, lowering the arm, and pressing a button each have a small, synthesized sound effect; you can mute them. The experience works on wide screens, narrow screens, and touch devices.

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

For keyboard and accessibility details, see the [development docs](./docs/DEVELOPMENT.md).

## Music and copyright

- This project contains no audio files. Metadata and covers for the demo albums come from NetEase Cloud Music’s public data and belong to their respective rights holders.
- Audio is resolved from third-party public sources, with NetEase Cloud Music’s official source as a fallback; not every track is guaranteed to stay playable.
- Sign-in uses a QR code only. No password is collected; signing out clears the current session.
- Echos is intended for personal listening, learning, and interface experiments. Please respect NetEase Cloud Music’s terms and copyright rules, and do not use resolved URLs, sessions, or this application for commercial redistribution.

## Version

**v1.0.0** is the first stable release of Echos. The earlier v4–v13 releases were alpha previews and no longer have separate change notes. This release brings the shelf, inspection, turntable, full story, author’s picks, online sign-in, and responsive interface together as one stable product.

See the [v1.0.0 release](https://github.com/Plantegg233/echos/releases/tag/v1.0.0) for the full notes.

## Author

Design and development: **Plantegg_**

Fonts: DM Mono, Instrument Serif, Manrope, Noto Sans SC / Noto Serif SC (all under the SIL Open Font License; rights remain with their authors).
