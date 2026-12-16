# -*- coding: utf-8 -*-
"""Validate echos/data/seed-albums.json and the asset deliverables.

Usage:
  python echos/tools/assets/validate-seed.py

Checks:
  * JSON parses as UTF-8; schema-level fields present
  * 9 albums in shelf order, ids match raw NetEase payloads
  * name / company / artists / track ids / track names / no / dt / artist all
    match _recon/albums/<id>.json exactly
  * releaseDate = publishTime at UTC+8, YYYY-MM-DD
  * cover files exist, are WebP, square, and <= 220 KB
  * palettes complete, hex-valid, unique names, text/bg contrast >= 4.5:1
  * descriptions 120-240 chars, single paragraph, no URLs/control chars
  * no placeholder text anywhere
  * textures exist and are small
"""
import json
import os
import re
import sys
import datetime
from pathlib import Path

try:
    from PIL import Image
except Exception:  # pragma: no cover
    Image = None

HERE = Path(__file__).resolve()
ECHOS = HERE.parents[2]
ART = ECHOS.parent
SEED = ECHOS / "data" / "seed-albums.json"
RAW = ART / "_recon" / "albums"
COVERS = ECHOS / "assets" / "covers"
TEXTURES = ECHOS / "assets" / "textures"

ORDER = ["29748", "7608", "21286", "35297662", "15190", "38306", "37651016", "137576313", "153153518"]
SHELF_BG = ["#E7C9C4", "#5D6B57", "#34A9C8", "#F0ECE1", "#1B1A17", "#A38F4C", "#F2ECE3", "#0B0B0B", "#49757A"]
TZ = datetime.timezone(datetime.timedelta(hours=8))
PALETTE_KEYS = ["nameZh", "nameEn", "bg", "text", "accent", "alt", "glow", "swatch"]
PLACEHOLDER_RE = re.compile(r"(TODO|TBD|FIXME|lorem|ipsum|placeholder|待补|占位|待定|xxx|\.\.\.\s*$)", re.I)
HEX_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")
RGBA_RE = re.compile(r"^rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*(0|1|0?\.\d+)\s*\)$")
URL_RE = re.compile(r"https?://|www\.", re.I)

errors = []
warnings = []


def err(msg):
    errors.append(msg)


def warn(msg):
    warnings.append(msg)


def luminance(hex_color):
    c = hex_color.lstrip("#")
    r, g, b = [int(c[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]

    def f(v):
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4

    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)


def contrast(a, b):
    la, lb = luminance(a), luminance(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)


def rgb_of(hex_color):
    c = hex_color.lstrip("#")
    return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4))


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    print("Validating:", SEED)
    if not SEED.exists():
        print("FATAL: seed file missing")
        return 1
    raw_bytes = SEED.read_bytes()
    try:
        text = raw_bytes.decode("utf-8")
    except UnicodeDecodeError as e:
        print("FATAL: not valid UTF-8:", e)
        return 1
    if text.startswith("\ufeff"):
        err("file starts with UTF-8 BOM")
    try:
        doc = json.loads(text)
    except json.JSONDecodeError as e:
        print("FATAL: JSON parse error:", e)
        return 1
    if not isinstance(doc, dict):
        err("root must be an object")
        doc = {}

    if doc.get("source") != "netease-cloud-music":
        err("source must be 'netease-cloud-music'")
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", str(doc.get("generatedAt", ""))):
        err("generatedAt must be YYYY-MM-DD")
    albums = doc.get("albums")
    if not isinstance(albums, list):
        err("albums must be a list")
        albums = []

    print(f"\nAlbums: {len(albums)} (expected {len(ORDER)})")
    if [a.get("id") for a in albums] != ORDER:
        err(f"album order/ids mismatch: {[a.get('id') for a in albums]} != {ORDER}")

    names_zh, names_en = set(), set()
    bgs = []
    total_tracks = 0
    for i, a in enumerate(albums):
        fid = str(a.get("id", ""))
        label = f"[{i + 1}] {fid}"
        raw_path = RAW / (fid + ".json")
        if not raw_path.exists():
            err(f"{label}: raw JSON missing at {raw_path}")
            raw = None
        else:
            raw = json.loads(raw_path.read_text(encoding="utf-8"))
        if raw is not None:
            ra, rs = raw["album"], raw["songs"]
            if a.get("name") != ra["name"]:
                err(f"{label}: name {a.get('name')!r} != raw {ra['name']!r}")
            exp_company = ra.get("company") or ""
            if a.get("company") != exp_company:
                err(f"{label}: company {a.get('company')!r} != {exp_company!r}")
            exp_artists = [x["name"] for x in (ra.get("artists") or [])]
            exp_artist_ids = [str(x["id"]) for x in (ra.get("artists") or [])]
            if a.get("artists") != exp_artists:
                err(f"{label}: artists mismatch {a.get('artists')} != {exp_artists}")
            if a.get("artistIds") != exp_artist_ids:
                err(f"{label}: artistIds mismatch {a.get('artistIds')} != {exp_artist_ids}")
            if a.get("artist") != " / ".join(exp_artists):
                err(f"{label}: artist mismatch {a.get('artist')!r}")
            dt = datetime.datetime.fromtimestamp(ra["publishTime"] / 1000, TZ)
            if a.get("releaseDate") != dt.strftime("%Y-%m-%d"):
                err(f"{label}: releaseDate {a.get('releaseDate')} != {dt.strftime('%Y-%m-%d')} (UTC+8)")
            if a.get("releaseYear") != dt.year:
                err(f"{label}: releaseYear {a.get('releaseYear')} != {dt.year}")
            # tracks
            tracks = a.get("tracks") or []
            if len(tracks) != len(rs):
                err(f"{label}: track count {len(tracks)} != raw songs {len(rs)}")
            if a.get("trackCount") != len(tracks):
                err(f"{label}: trackCount {a.get('trackCount')} != len(tracks) {len(tracks)}")
            raw_sorted = sorted(rs, key=lambda s: s["no"])
            for j, (t, rsong) in enumerate(zip(tracks, raw_sorted)):
                exp_artist = " / ".join(x["name"] for x in (rsong.get("ar") or []))
                if t.get("id") != str(rsong["id"]):
                    err(f"{label} track {j + 1}: id {t.get('id')} != {rsong['id']}")
                if t.get("name") != rsong["name"]:
                    err(f"{label} track {j + 1}: name {t.get('name')!r} != {rsong['name']!r}")
                if t.get("no") != rsong["no"]:
                    err(f"{label} track {j + 1}: no {t.get('no')} != {rsong['no']}")
                if t.get("durationMs") != rsong["dt"]:
                    err(f"{label} track {j + 1}: durationMs {t.get('durationMs')} != {rsong['dt']}")
                if t.get("artist") != exp_artist:
                    err(f"{label} track {j + 1}: artist {t.get('artist')!r} != {exp_artist!r}")
                if not isinstance(t.get("durationMs"), int) or t["durationMs"] <= 0:
                    err(f"{label} track {j + 1}: bad durationMs")
            # track order ascending by no
            nos = [t.get("no") for t in tracks]
            if any(not isinstance(n, int) for n in nos) or nos != sorted(nos):
                err(f"{label}: tracks not ordered by no: {nos}")
            total_tracks += len(tracks)
            print(f"  {fid:>9} {a.get('name'):<16} tracks={len(tracks):>2} date={a.get('releaseDate')}")

        # shortName
        sn = a.get("shortName", "")
        if not isinstance(sn, str) or not sn.strip():
            err(f"{label}: shortName empty")
        elif fid == "38306" and sn != "万能青年旅店":
            err(f"{label}: shortName should strip ' 同名专辑' -> 万能青年旅店, got {sn!r}")
        elif fid != "38306" and sn != a.get("name"):
            warn(f"{label}: shortName {sn!r} differs from name {a.get('name')!r}")

        # cover
        cover = a.get("cover", "")
        if cover != f"assets/covers/{fid}.webp":
            err(f"{label}: cover path {cover!r} unexpected")
        cp = ECHOS / cover
        if not cp.exists():
            err(f"{label}: cover missing {cp}")
        else:
            size = cp.stat().st_size
            if size > 220 * 1024:
                err(f"{label}: cover {size / 1024:.1f} KB exceeds 220 KB")
            if Image is not None:
                im = Image.open(cp)
                if im.format != "WEBP":
                    err(f"{label}: cover format is {im.format}, expected WEBP")
                w, h = im.size
                if w != h:
                    err(f"{label}: cover not square: {w}x{h}")
                if not (900 <= w <= 1000):
                    err(f"{label}: cover side {w} outside 900-1000 target")
                print(f"             cover {w}x{h} {size / 1024:5.1f} KB {im.format}")

        # description
        desc = a.get("description", "")
        if not isinstance(desc, str):
            err(f"{label}: description not a string")
            desc = ""
        n = len(desc)
        if not (120 <= n <= 240):
            err(f"{label}: description length {n} outside 120-240")
        if "\n" in desc or "\r" in desc or "\t" in desc:
            err(f"{label}: description contains newline/tab")
        if URL_RE.search(desc):
            err(f"{label}: description contains URL")
        if re.search(r"[\u00a0\u200b-\u200f\ufeff]", desc):
            err(f"{label}: description contains NBSP/zero-width chars")
        if "  " in desc:
            err(f"{label}: description contains double spaces")
        if desc != desc.strip():
            err(f"{label}: description has leading/trailing whitespace")
        if not re.search(r"[\u4e00-\u9fff]", desc):
            err(f"{label}: description has no Chinese")
        if PLACEHOLDER_RE.search(desc):
            err(f"{label}: description placeholder-like text")

        # tags
        tags = a.get("tags")
        if not isinstance(tags, list) or not (2 <= len(tags) <= 3):
            err(f"{label}: tags must be a list of 2-3 entries, got {tags!r}")
        else:
            for tg in tags:
                if not isinstance(tg, str) or not tg.strip() or not re.search(r"[\u4e00-\u9fff]", tg):
                    err(f"{label}: tag {tg!r} should be non-empty Chinese")
            if len(set(tags)) != len(tags):
                err(f"{label}: duplicate tags {tags}")

        # palette
        pal = a.get("palette")
        if not isinstance(pal, dict):
            err(f"{label}: palette missing/not object")
            pal = {}
        for k in PALETTE_KEYS:
            if k not in pal:
                err(f"{label}: palette missing key {k}")
        for k in ["bg", "text", "accent", "alt"]:
            v = pal.get(k, "")
            if not isinstance(v, str) or not HEX_RE.match(v):
                err(f"{label}: palette.{k} invalid hex {v!r}")
        glow = pal.get("glow", "")
        if not (isinstance(glow, str) and (HEX_RE.match(glow) or RGBA_RE.match(glow))):
            err(f"{label}: palette.glow must be rgba(...) or #hex, got {glow!r}")
            if isinstance(glow, str) and glow.startswith("rgba"):
                m = [float(x) for x in re.findall(r"[\d.]+", glow)]
                if len(m) == 4 and not (0 <= m[3] <= 1):
                    err(f"{label}: palette.glow alpha out of range: {glow}")
        sw = pal.get("swatch")
        if not isinstance(sw, list) or len(sw) != 4 or not all(isinstance(c, str) and HEX_RE.match(c) for c in sw):
            err(f"{label}: palette.swatch must be 4 hex colors, got {sw!r}")
        for k in ["nameZh", "nameEn"]:
            v = pal.get(k, "")
            if not isinstance(v, str) or not v.strip():
                err(f"{label}: palette.{k} empty")
            if len(v) > 24:
                err(f"{label}: palette.{k} too long: {v!r}")
        if pal.get("nameZh") in names_zh:
            err(f"{label}: duplicate palette nameZh {pal.get('nameZh')!r}")
        if pal.get("nameEn") in names_en:
            err(f"{label}: duplicate palette nameEn {pal.get('nameEn')!r}")
        names_zh.add(pal.get("nameZh"))
        names_en.add(pal.get("nameEn"))
        if not re.search(r"[\u4e00-\u9fff]", str(pal.get("nameZh", ""))):
            err(f"{label}: palette.nameZh should be Chinese")
        if pal.get("bg") and pal.get("text") and HEX_RE.match(str(pal.get("bg"))) and HEX_RE.match(str(pal.get("text"))):
            cr = contrast(pal["text"], pal["bg"])
            if cr < 4.5:
                err(f"{label}: text/bg contrast {cr:.2f} < 4.5")
            acr = contrast(pal["accent"], pal["bg"]) if HEX_RE.match(str(pal.get("accent"))) else 0
            print(f"             palette {pal.get('nameZh')} / {pal.get('nameEn')}  bg={pal['bg']} text={pal['text']} "
                  f"contrast={cr:.2f} accent={pal.get('accent')} ({acr:.2f})")
        if pal.get("bg") != SHELF_BG[i]:
            warn(f"{label}: bg {pal.get('bg')} differs from curated shelf {SHELF_BG[i]}")
        bgs.append(pal.get("bg"))

        # focal
        focal = a.get("focal")
        if focal is not None and not (isinstance(focal, str) and re.match(r"^\d{1,3}% \d{1,3}%$", focal)):
            err(f"{label}: focal must look like '50% 50%', got {focal!r}")

        # generic placeholder scan over text fields
        for k in ["name", "shortName", "artist", "company"]:
            v = a.get(k, "")
            if isinstance(v, str) and PLACEHOLDER_RE.search(v):
                err(f"{label}: {k} placeholder-like: {v!r}")

    # adjacent shelf bg variety
    for i in range(len(bgs) - 1):
        if bgs[i] == bgs[i + 1]:
            err(f"adjacent spines {i + 1}/{i + 2} share bg {bgs[i]}")

    # whole-file placeholder scan
    for m in re.finditer(r"(TODO|TBD|FIXME|lorem ipsum|placeholder|待补|占位|待定)", text, re.I):
        err(f"placeholder-like token in file: {m.group(0)!r}")

    # textures
    if not TEXTURES.exists():
        err("textures directory missing")
        print("\nTextures: MISSING")
    else:
        grain = TEXTURES / "grain.png"
        paper = TEXTURES / "paper.webp"
        for p in (grain, paper):
            if not p.exists():
                err(f"texture missing: {p.name}")
        if grain.exists():
            gs = grain.stat().st_size
            print(f"\nTextures: grain.png {gs} bytes; paper.webp {paper.stat().st_size if paper.exists() else 0} bytes")
            if gs > 80 * 1024:
                err(f"grain.png too large: {gs} bytes")
            if Image is not None:
                gim = Image.open(grain)
                if gim.mode != "RGBA":
                    err(f"grain.png mode {gim.mode}, expected RGBA")
                if not (150 <= gim.width <= 220 and gim.height == gim.width):
                    err(f"grain.png size {gim.size}, expected ~180x180")
                alpha = gim.getchannel("A")
                lo, hi = alpha.getextrema()
                if not (5 <= lo and hi <= 35):
                    err(f"grain alpha range {lo}-{hi}, expected light 10-25")
                else:
                    print(f"             grain {gim.size} alpha {lo}-{hi}")

    print("\nTotals: %d albums, %d tracks" % (len(albums), total_tracks))
    if warnings:
        print("\nWarnings:")
        for w in warnings:
            print("  -", w)
    if errors:
        print(f"\nFAILED with {len(errors)} error(s):")
        for e in errors:
            print("  -", e)
        return 1
    print("\nPASS: all checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
