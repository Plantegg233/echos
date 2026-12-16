# -*- coding: utf-8 -*-
"""Build subtle textures for Echos: grain.png (transparent noise tile) and paper.webp.

Outputs:
  echos/assets/textures/grain.png   180x180 RGBA seamless monochrome grain, alpha 10-25
  echos/assets/textures/paper.webp  256x256 RGB subtle warm paper tile, seamless
"""
import os
import sys
import numpy as np
from PIL import Image, ImageFilter

ROOT = r"E:\DSH\Workspace\ART"
OUT = os.path.join(ROOT, "echos", "assets", "textures")
os.makedirs(OUT, exist_ok=True)


def build_grain():
    """180x180 transparent tile: neutral gray speckle at alpha 10-25 (seamless by construction)."""
    rng = np.random.default_rng(20261216)
    n = 180
    # Monochrome neutral grain: constant mid-gray RGB with per-pixel alpha 10-25.
    # Keeping RGB constant keeps the PNG tiny while the alpha channel carries the grain.
    gray = np.full((n, n), 128, dtype=np.uint8)
    alpha = rng.integers(10, 26, size=(n, n)).astype(np.uint8)
    rgba = np.dstack([gray, gray, gray, alpha])
    img = Image.fromarray(rgba, mode="RGBA")
    path = os.path.join(OUT, "grain.png")
    img.save(path, "PNG", optimize=True)
    return path


def build_paper():
    """256x256 seamless warm paper: cream base, low-contrast fibre grain + soft mottling."""
    rng = np.random.default_rng(1996)
    n = 256
    base = np.array([243.0, 238.0, 228.0], dtype="float32")  # warm cream

    # Seamless low-frequency mottling: build in 3x3 tiles, blur, crop centre.
    # (Pillow's GaussianBlur only supports 8-bit modes, so quantise noise to L first.)
    low = rng.normal(0.0, 1.0, (n, n)).astype("float32")
    low_u8 = np.clip(128.0 + 32.0 * low, 0, 255).astype(np.uint8)
    tiled = np.tile(low_u8, (3, 3))
    low_blur = np.asarray(
        Image.fromarray(tiled, mode="L").filter(ImageFilter.GaussianBlur(radius=9)),
        dtype="float32",
    )[n:2 * n, n:2 * n]
    low_blur = (low_blur - low_blur.mean()) / (low_blur.std() + 1e-6)

    # Fine paper tooth: per-pixel noise blurred slightly (wrap-aware via 3x3 tiling).
    fine = rng.normal(0.0, 1.0, (n, n)).astype("float32")
    fine_u8 = np.clip(128.0 + 32.0 * fine, 0, 255).astype(np.uint8)
    tiled_f = np.tile(fine_u8, (3, 3))
    fine_blur = np.asarray(
        Image.fromarray(tiled_f, mode="L").filter(ImageFilter.GaussianBlur(radius=0.6)),
        dtype="float32",
    )[n:2 * n, n:2 * n]
    fine_blur = (fine_blur - fine_blur.mean()) / (fine_blur.std() + 1e-6)

    # A few faint fibres (short slightly darker strokes) drawn on a tiled layer.
    fibre = np.zeros((n, n), dtype="float32")
    for _ in range(70):
        x, y = rng.integers(0, n), rng.integers(0, n)
        ang = rng.uniform(0, np.pi)
        length = rng.integers(4, 12)
        amp = rng.uniform(-1.0, -0.35)
        for t in range(length):
            xx = int(round(x + np.cos(ang) * t)) % n
            yy = int(round(y + np.sin(ang) * t)) % n
            fibre[yy, xx] += amp

    tone = 0.9 * low_blur + 0.55 * fine_blur + 0.32 * fibre
    out = np.empty((n, n, 3), dtype="float32")
    for c, k in enumerate([1.0, 1.02, 1.12]):  # cream -> slightly warmer in shadows
        out[:, :, c] = base[c] + tone * 3.4 * k
    out = np.clip(out, 0, 255).astype(np.uint8)
    img = Image.fromarray(out, mode="RGB")
    path = os.path.join(OUT, "paper.webp")
    img.save(path, "WEBP", quality=72, method=6)
    return path


def verify_seamless(img, name, tolerance=8):
    """Compare mean abs difference across the wrap seams vs. neighbouring rows/cols."""
    arr = np.asarray(img.convert("RGB")).astype("float32")
    if arr.ndim == 2:
        arr = arr[:, :, None]
    # colour channels only; alpha seam is statistical noise
    seam_v = np.abs(arr[:, 0] - arr[:, -1]).mean()
    seam_h = np.abs(arr[0, :] - arr[-1, :]).mean()
    inner_v = np.abs(arr[:, 1] - arr[:, 0]).mean()
    inner_h = np.abs(arr[1, :] - arr[0, :]).mean()
    print(f"  {name}: seam L/R={seam_v:.2f} (inner {inner_v:.2f}), T/B={seam_h:.2f} (inner {inner_h:.2f})")


def main():
    gp = build_grain()
    pp = build_paper()
    print("grain.png:", os.path.getsize(gp), "bytes", Image.open(gp).size, Image.open(gp).mode)
    print("paper.webp:", os.path.getsize(pp), "bytes", Image.open(pp).size, Image.open(pp).mode)
    verify_seamless(Image.open(gp).convert("RGB"), "grain")
    verify_seamless(Image.open(pp), "paper")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
