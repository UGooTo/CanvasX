"""标贴套图 · 图片处理（Pillow）：参考图预处理、母版提取、白底合成、缩略图。"""
from __future__ import annotations

import base64
import io
import json
from typing import Any

from ..db import execute, fetchone, new_id, now

try:
    from PIL import Image, ImageDraw, ImageFilter
    _HAS_PIL = True
except Exception:  # pragma: no cover
    Image = None  # type: ignore[assignment]
    ImageDraw = None  # type: ignore[assignment]
    ImageFilter = None  # type: ignore[assignment]
    _HAS_PIL = False


def _pil() -> None:
    if not _HAS_PIL:
        raise RuntimeError("缺少 Pillow 依赖，无法处理图片")


def save_bytes_asset(st, raw: bytes, *, name: str, source: str, mime: str = "image/png",
                     job_id: str = "", design_id: str = "", extra: dict[str, Any] | None = None) -> str:
    """保存图片字节到资产库（磁盘 + assets 表），返回 assetId。"""
    ext = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}.get(mime, ".png")
    asset_id = new_id("ast-")
    path = st.s.asset_dir / f"{asset_id}{ext}"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(raw)
    meta: dict[str, Any] = {
        "name": name, "mime": mime, "source": source, "jobId": job_id, "designId": design_id,
    }
    if extra:
        meta.update(extra)
    execute(
        "INSERT INTO assets(id,kind,path,meta,created_at) VALUES(?,?,?,?,?)",
        (asset_id, "result", str(path), json.dumps(meta, ensure_ascii=False), now()),
    )
    return asset_id


def load_asset_bytes(asset_id: str) -> tuple[bytes, str] | None:
    row = fetchone("SELECT path,meta FROM assets WHERE id=?", (asset_id,))
    if not row:
        return None
    try:
        raw = open(row["path"], "rb").read()
    except Exception:
        return None
    mime = "image/png"
    try:
        mime = json.loads(row.get("meta") or "{}").get("mime") or mime
    except Exception:
        pass
    return raw, mime


def make_model_data_url(raw: bytes, mime: str = "image/png", *, max_side: int = 1024,
                        max_kb: int = 800) -> str:
    """把图片转成适合喂给生图/视觉模型的 data URL（透明铺白、缩到 max_side、压到 max_kb 内 JPEG）。"""
    if not _HAS_PIL:
        return f"data:{mime};base64," + base64.b64encode(raw).decode()
    try:
        im = Image.open(io.BytesIO(raw))
        if im.mode in ("RGBA", "LA", "P"):
            im = im.convert("RGBA")
            bg = Image.new("RGB", im.size, (255, 255, 255))
            bg.paste(im, mask=im.split()[-1])
            im = bg
        else:
            im = im.convert("RGB")
        im.thumbnail((max_side, max_side), Image.LANCZOS)
        q = 88
        out = b""
        while q >= 40:
            buf = io.BytesIO()
            im.save(buf, format="JPEG", quality=q, optimize=True)
            out = buf.getvalue()
            if len(out) <= max_kb * 1024:
                break
            q -= 10
        return "data:image/jpeg;base64," + base64.b64encode(out).decode()
    except Exception:
        return f"data:{mime};base64," + base64.b64encode(raw).decode()


def extract_master(raw: bytes, shape: str = "round") -> tuple[bytes, str]:
    """从生成的设计稿提取透明底母版 PNG（圆形 / 方形）；返回 (png_bytes, warning)。"""
    is_square = str(shape or "").lower() == "square"
    shape_label = "方形" if is_square else "圆形"
    _pil()
    im = Image.open(io.BytesIO(raw))
    im = im.convert("RGBA")
    w, h = im.size
    warning = ""

    # 1) 优先用 alpha 通道找主体（生成图通常无 alpha → 走白底检测）
    alpha = im.split()[-1]
    bbox: tuple[int, int, int, int] | None = None
    try:
        hist = alpha.histogram()
        transparent_ratio = sum(hist[:250]) / max(1, w * h)
        if transparent_ratio > 0.05 and hist[255] < w * h * 0.98:
            ab = alpha.getbbox()
            if ab and (ab[2] - ab[0]) > w * 0.15 and (ab[3] - ab[1]) > h * 0.15:
                bbox = ab
    except Exception:
        pass

    # 2) 白/近白背景检测：取四角均值作为背景色，找非背景包围盒
    if bbox is None:
        rgb = im.convert("RGB")
        px = rgb.load()
        corners = [px[0, 0], px[w - 1, 0], px[0, h - 1], px[w - 1, h - 1]]
        bg = tuple(sum(c[i] for c in corners) // 4 for i in range(3))
        # 用缩略图扫描加速
        scan_w, scan_h = min(w, 384), min(h, 384)
        small = rgb.resize((scan_w, scan_h), Image.BILINEAR)
        sp = small.load()
        minx, miny, maxx, maxy = scan_w, scan_h, -1, -1
        thr = 26
        for y in range(scan_h):
            for x in range(scan_w):
                r, g, b = sp[x, y]
                if abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2]) > thr:
                    if x < minx: minx = x
                    if x > maxx: maxx = x
                    if y < miny: miny = y
                    if y > maxy: maxy = y
        if maxx > minx and maxy > miny:
            sx, sy = w / scan_w, h / scan_h
            cand = (max(0, int(minx * sx)), max(0, int(miny * sy)),
                    min(w, int((maxx + 1) * sx)), min(h, int((maxy + 1) * sy)))
            cw, ch = cand[2] - cand[0], cand[3] - cand[1]
            if cw > w * 0.18 and ch > h * 0.18 and (cw * ch) < w * h * 0.97:
                bbox = cand

    # 3) 裁成正方形（不足补透明边）
    if bbox is None:
        warning = f"未识别到独立{shape_label}主体，已按画面中心裁切"
        side = min(w, h)
        left, top = (w - side) // 2, (h - side) // 2
        bbox = (left, top, left + side, top + side)
    x0, y0, x1, y1 = bbox
    cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
    side = max(x1 - x0, y1 - y0)
    side = max(side, 32)
    crop = im.crop((x0, y0, x1, y1))
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(crop, ((side - crop.width) // 2, (side - crop.height) // 2), crop)

    # 4) 抗锯齿轮廓遮罩（4 倍超采样）：圆形椭圆 / 方形微圆角矩形
    ss = 4
    mask = Image.new("L", (side * ss, side * ss), 0)
    d = ImageDraw.Draw(mask)
    pad = int(side * ss * 0.012)  # 留一线防切边
    if is_square:
        d.rectangle((pad, pad, side * ss - pad, side * ss - pad), fill=255)
    else:
        d.ellipse((pad, pad, side * ss - pad, side * ss - pad), fill=255)
    mask = mask.resize((side, side), Image.LANCZOS)
    canvas.putalpha(mask)

    # 5) 输出 1024 母版
    target = 1024
    if side != target:
        canvas = canvas.resize((target, target), Image.LANCZOS)

    buf = io.BytesIO()
    canvas.save(buf, format="PNG", optimize=True)
    return buf.getvalue(), warning


def parse_size(size: str) -> tuple[int, int]:
    try:
        w, h = str(size).lower().replace("×", "x").split("x")
        return max(256, int(w)), max(256, int(h))
    except Exception:
        return 1600, 1600


def compose_white_bg(master_png: bytes, output_size: str = "1600x1600", ratio: float = 0.78) -> bytes:
    """母版 → 纯白底 1:1 电商主图（本地确定性合成，纯白四角、标贴居中）。"""
    _pil()
    W, H = parse_size(output_size)
    canvas = Image.new("RGB", (W, H), (255, 255, 255))
    im = Image.open(io.BytesIO(master_png)).convert("RGBA")
    diameter = max(64, int(min(W, H) * max(0.4, min(0.9, ratio))))
    im = im.resize((diameter, diameter), Image.LANCZOS)
    x = (W - diameter) // 2
    y = (H - diameter) // 2
    canvas.paste(im, (x, y), im)
    buf = io.BytesIO()
    canvas.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def make_thumb(raw: bytes, max_side: int = 256) -> tuple[bytes, str]:
    """生成缩略图 PNG（保留透明），失败返回原图。"""
    if not _HAS_PIL:
        return raw, "image/png"
    try:
        im = Image.open(io.BytesIO(raw))
        im.thumbnail((max_side, max_side), Image.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, format="PNG", optimize=True)
        return buf.getvalue(), "image/png"
    except Exception:
        return raw, "image/png"
