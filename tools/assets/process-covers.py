# -*- coding: utf-8 -*-
"""Build optimized WebP covers for Echos from the read-only source JPGs.

Source:  E:\\DSH\\Workspace\\ART\\assets\\covers\\<id>.jpg  (read-only)
Output:  E:\\DSH\\Workspace\\ART\\echos\\assets\\covers\\<id>.webp
Contact: E:\\DSH\\Workspace\\ART\\_recon\\covers_webp_contact.png

Notes
-----
* 29748 is 800x715 with flat #E9D7D5 bands top/bottom; we extend that exact
  pink vertically to 800x800 (no cropping of the two portraits), then scale.
* 137576313 is pure black with three tiny yellow dots -> lossless WebP keeps
  the dots crisp and is still only a few KB.
* 21286 / 153153518 are dense photographic covers; quality is tuned so each
  lands under 220 KB.
"""
import os
import sys
from PIL import Image, ImageDraw, ImageFont

ROOT = r"E:\DSH\Workspace\ART"
SRC = os.path.join(ROOT, "assets", "covers")
OUT = os.path.join(ROOT, "echos", "assets", "covers")
RECON = os.path.join(ROOT, "_recon")

# id: (target_side, quality, mode)
PLAN = {
    "29748":     (1000, 86, "pad"),
    "7608":      (1000, 86, "lossy"),
    "21286":     (1000, 82, "lossy"),
    "35297662":  (1000, 86, "lossy"),
    "15190":     (1000, 86, "lossy"),
    "38306":     (900,  86, "lossy"),   # 500px source, limit upscaling
    "37651016":  (1000, 86, "lossy"),
    "137576313": (1000, None, "lossless"),
    "153153518": (1000, 81, "lossy"),
}
ORDER = ["29748", "7608", "21286", "35297662", "15190", "38306", "37651016", "137576313", "153153518"]


def pad_29748(im):
    """Extend 800x715 -> 800x800 with the exact flat pink border colour."""
    assert im.size == (800, 715), im.size
    pink = im.getpixel((0, 0))
    assert pink == (233, 215, 213), pink
    canvas = Image.new("RGB", (800, 800), pink)
    canvas.paste(im, (0, 42))  # band centered: 42 top, 43 bottom extra pink
    return canvas


def main():
    os.makedirs(OUT, exist_ok=True)
    os.makedirs(RECON, exist_ok=True)
    results = []
    for fid in ORDER:
        side, q, mode = PLAN[fid]
        src_path = os.path.join(SRC, fid + ".jpg")
        im = Image.open(src_path).convert("RGB")
        orig_size = im.size
        if mode == "pad":
            im = pad_29748(im)
        if im.size != (side, side):
            im = im.resize((side, side), Image.LANCZOS)
        out_path = os.path.join(OUT, fid + ".webp")
        if mode == "lossless":
            im.save(out_path, "WEBP", lossless=True, method=6)
        else:
            im.save(out_path, "WEBP", quality=q, method=6)
        size = os.path.getsize(out_path)
        results.append((fid, orig_size, side, mode, q, size))
        print(f"{fid}: {orig_size} -> {side}x{side} {mode} q={q} -> {size/1024:.1f} KB")

    # Contact sheet of the WebP results (read back the encoded files).
    # Labels sit in their own strip above each tile so the art stays unobstructed.
    cell, lab_h, pad, cols = 380, 26, 16, 3
    rows = (len(ORDER) + cols - 1) // cols
    W = cols * cell + (cols + 1) * pad
    H = pad + rows * (lab_h + cell + pad)
    sheet = Image.new("RGB", (W, H), "#141413")
    draw = ImageDraw.Draw(sheet)
    font = None
    for cand in ("DMMono-normal-500.woff2", "NotoSansSC-VF.ttf"):
        try:
            font = ImageFont.truetype(os.path.join(ROOT, "echos", "assets", "fonts", cand), 14)
            break
        except Exception:
            font = None
    if font is None:
        font = ImageFont.load_default()
    sizes = {fid: size for fid, _, _, _, _, size in results}
    for i, fid in enumerate(ORDER):
        src = Image.open(os.path.join(OUT, fid + ".webp"))
        w, h = src.size
        im = src.convert("RGB")
        im.thumbnail((cell, cell), Image.LANCZOS)
        x = pad + (i % cols) * (cell + pad)
        y = pad + (i // cols) * (lab_h + cell + pad)
        draw.text((x + 2, y + 4), f"{fid}  |  {w}x{h}  |  {sizes[fid] / 1024:.1f} KB",
                  fill="#CFC9BC", font=font)
        cx = x + (cell - im.width) // 2
        cy = y + lab_h + (cell - im.height) // 2
        sheet.paste(im, (cx, cy))
    sheet_path = os.path.join(RECON, "covers_webp_contact.png")
    sheet.save(sheet_path)
    print("contact sheet:", sheet_path, sheet.size)

    print("\nSummary:")
    total = 0
    for fid, orig, side, mode, q, size in results:
        total += size
        flag = "OK" if size <= 220 * 1024 else "OVER"
        print(f"  {fid:>9}  {side}x{side}  {size/1024:6.1f} KB  {flag}")
    print(f"  total {total/1024:.1f} KB")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
