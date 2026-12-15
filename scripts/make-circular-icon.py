"""CanvasX 应用图标 → 圆形版（纯标准库）。

以现有方形图标为源，套圆形遮罩（边缘按覆盖率抗锯齿），输出：
  - apps/desktop/src-tauri/icons/icon.png   512
  - apps/desktop/src-tauri/icons/icon.ico   16..256（PNG 内嵌）
  - apps/desktop/src-tauri/icons/icon.icns  16..512

用法：python scripts/make-circular-icon.py
"""
from __future__ import annotations

import importlib.util
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
ICONS = os.path.join(ROOT, "apps", "desktop", "src-tauri", "icons")
SRC = os.path.join(ICONS, "icon.png")


def _load_branding():
    spec = importlib.util.spec_from_file_location("branding", os.path.join(HERE, "make-branding.py"))
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader
    spec.loader.exec_module(mod)
    return mod


b = _load_branding()


def circle_mask(px: bytes, size: int, inset: float = 1.0) -> bytes:
    """把方形 RGBA 裁成圆形：圆外 alpha=0，边缘按距离线性抗锯齿。"""
    out = bytearray(px)
    c = (size - 1) / 2.0
    r = size / 2.0 - inset
    for y in range(size):
        for x in range(size):
            dx, dy = x - c, y - c
            d = (dx * dx + dy * dy) ** 0.5
            cov = r - d + 0.5          # 0..1 覆盖（±0.5px 过渡）
            if cov <= 0:
                a = 0
            elif cov >= 1:
                a = 255
            else:
                a = int(255 * cov)
            i = (y * size + x) * 4 + 3
            if a == 0:
                out[i] = 0
            else:
                out[i] = (out[i] * a) // 255
    return bytes(out)


def main() -> None:
    w, h, px = b.decode_png(SRC)
    if w != h:
        print(f"source not square: {w}x{h}", file=sys.stderr)
        sys.exit(2)
    print(f"source: {w}x{h}")

    # 保留方形母版，便于回退（不覆盖已有母版）
    square = os.path.join(ICONS, "icon-square.png")
    if not os.path.exists(square):
        open(square, "wb").write(b.encode_png(px, w, h))
        print("backup icon-square.png")

    sizes = [16, 24, 32, 48, 64, 128, 256, 512]
    pngs = {}
    for s in sizes:
        scaled = b.scale(px, w, h, s, s)
        rounded = circle_mask(scaled, s, inset=max(0.6, s * 0.01))
        pngs[s] = b.encode_png(rounded, s, s)

    open(os.path.join(ICONS, "icon.png"), "wb").write(pngs[512])
    print("wrote icon.png (512)")

    ico = b.make_ico([(s, pngs[s]) for s in sizes if s <= 256])
    open(os.path.join(ICONS, "icon.ico"), "wb").write(ico)
    print(f"wrote icon.ico ({len(ico)} bytes)")

    icns = b.make_icns([(b"ic09", pngs[512]), (b"ic08", pngs[256]), (b"ic07", pngs[128]),
                        (b"icp6", pngs[64]), (b"icp5", pngs[32]), (b"icp4", pngs[16])])
    open(os.path.join(ICONS, "icon.icns"), "wb").write(icns)
    print(f"wrote icon.icns ({len(icns)} bytes)")

    # 自检：四角全透明、中心不透明、透明面积≈1-π/4=21.46%
    for s in (16, 32, 256, 512):
        tmp = os.path.join(ICONS, f".check-{s}.png")
        open(tmp, "wb").write(pngs[s])
        cw, ch, a = b.decode_png(tmp)
        os.unlink(tmp)

        def alpha(x, y, arr=a, width=cw):
            return arr[(y * width + x) * 4 + 3]

        zeros = sum(1 for i in range(3, len(a), 4) if a[i] == 0)
        ratio = zeros / (cw * ch)
        ok = (alpha(0, 0) == 0 and alpha(cw - 1, 0) == 0 and
              alpha(0, ch - 1) == 0 and alpha(cw - 1, ch - 1) == 0 and
              alpha(cw // 2, ch // 2) >= 250 and 0.17 <= ratio <= 0.25)
        print(f"  [{s}] corners=transparent center-a={alpha(cw // 2, ch // 2)} "
              f"transparent={ratio:.2%} {'OK' if ok else 'FAIL'}")



if __name__ == "__main__":
    main()
