"""标贴套图 · 图片处理（Pillow）：参考图预处理、母版提取、白底合成、缩略图。"""
from __future__ import annotations

import base64
import io
import json
from typing import Any

from ..db import execute, fetchone, new_id, now
from .constants import DESIGN_CENTER_CROP_RATIO, IMAGE_SIDE, IMAGE_SIZE

try:
    from PIL import Image, ImageDraw, ImageFilter, ImageOps, ImageStat
    _HAS_PIL = True
except Exception:  # pragma: no cover
    Image = None  # type: ignore[assignment]
    ImageDraw = None  # type: ignore[assignment]
    ImageFilter = None  # type: ignore[assignment]
    ImageOps = None  # type: ignore[assignment]
    ImageStat = None  # type: ignore[assignment]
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


def _to_white_rgb(im: "Image.Image") -> "Image.Image":
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        bg = Image.new("RGB", im.size, (255, 255, 255))
        bg.paste(im, mask=im.split()[-1])
        return bg
    return im.convert("RGB")


def _encode_jpeg_data_url(im: "Image.Image", max_kb: int = 360) -> str:
    """把 RGB 图压成受控体积 JPEG data URL（质量自适应，最低 45）。"""
    q = 86
    out = b""
    while q >= 45:
        buf = io.BytesIO()
        # 4:2:0 子采样进一步减小体积；对参考图 / 质检图足够
        im.save(buf, format="JPEG", quality=q, optimize=True, progressive=True,
                subsampling=2)
        out = buf.getvalue()
        if len(out) <= max_kb * 1024:
            break
        q -= 8
    return "data:image/jpeg;base64," + base64.b64encode(out).decode()


def make_reference_sheet(asset_ids: list[str], *, max_side: int = 640, max_kb: int = 360) -> str | None:
    """多张参考图拼成 1 张拼版 data URL（省算力：视觉风格分析只发 1 张图）。"""
    if not _HAS_PIL:
        return None
    imgs: list["Image.Image"] = []
    for aid in (asset_ids or [])[:4]:
        got = load_asset_bytes(aid)
        if not got:
            continue
        try:
            imgs.append(_to_white_rgb(Image.open(io.BytesIO(got[0]))))
        except Exception:
            continue
    if not imgs:
        return None
    if len(imgs) == 1:
        im = imgs[0].copy()
        im.thumbnail((max_side, max_side), Image.LANCZOS)
        return _encode_jpeg_data_url(im, max_kb)
    cols = 2
    rows = (len(imgs) + cols - 1) // cols
    gap = 8
    cell = max(64, (max_side - gap) // cols)
    sheet_w = cols * cell + gap * (cols - 1)
    sheet_h = rows * cell + gap * (rows - 1)
    sheet = Image.new("RGB", (sheet_w, sheet_h), (255, 255, 255))
    for i, im in enumerate(imgs):
        copy = im.copy()
        copy.thumbnail((cell, cell), Image.LANCZOS)
        x = (i % cols) * (cell + gap) + (cell - copy.width) // 2
        y = (i // cols) * (cell + gap) + (cell - copy.height) // 2
        sheet.paste(copy, (x, y))
    return _encode_jpeg_data_url(sheet, max_kb)


def local_image_check(raw: bytes, *, min_side: int = 320) -> dict[str, Any]:
    """本地零算力图片校验：可解码、尺寸、非纯色/空白；替代常规场景的 VLM 质检。"""
    if not _HAS_PIL:
        return {"pass": True, "local": True, "skipped": True, "issues": []}
    try:
        im = Image.open(io.BytesIO(raw))
        im.load()
        w, h = im.size
        issues: list[str] = []
        if min(w, h) < min_side:
            issues.append(f"分辨率偏低（{w}×{h}）")
        g = im.convert("L")
        g.thumbnail((160, 160), Image.BILINEAR)
        stat = ImageStat.Stat(g)
        std = float((stat.stddev or [0])[0])
        if std < 6.0:
            issues.append("画面疑似纯色/空白")
        return {"pass": not issues, "local": True, "width": w, "height": h,
                "contrast": round(std, 2), "issues": issues}
    except Exception as exc:
        return {"pass": False, "local": True, "issues": [f"图片文件损坏或无法解码：{exc}"][:1]}


def extract_master(raw: bytes, shape: str = "round", background: str = "auto",
                   target: int = IMAGE_SIDE) -> tuple[bytes, str]:
    """从生成的设计稿提取透明底母版 PNG（圆形 / 方形）；返回 (png_bytes, warning)。

    background="blur" 用于第一步模糊背景标准贴纸图：按画面中心 84% 裁切提取，
    避免虚化背景被误判为标贴主体；background="auto" 维持白底/透明底检测。
    """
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
    if str(background or "").lower() == "blur":
        side0 = max(32, int(min(w, h) * DESIGN_CENTER_CROP_RATIO))
        left0, top0 = (w - side0) // 2, (h - side0) // 2
        bbox = (left0, top0, left0 + side0, top0 + side0)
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

    # 5) 输出母版（全局 800×800）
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
        return IMAGE_SIDE, IMAGE_SIDE


def normalize_output(raw: bytes, output_size: str = IMAGE_SIZE) -> bytes:
    """上游生图结果归一化为固定成品尺寸（默认 800×800 PNG，居中裁切铺满）。"""
    _pil()
    W, H = parse_size(output_size)
    im = Image.open(io.BytesIO(raw))
    im.load()
    has_alpha = im.mode in ("RGBA", "LA", "P") and "transparency" in im.info or im.mode == "RGBA"
    target_mode = "RGBA" if has_alpha else "RGB"
    src = im.convert(target_mode)
    out = ImageOps.fit(src, (W, H), Image.LANCZOS, centering=(0.5, 0.5))
    buf = io.BytesIO()
    out.save(buf, format="PNG", optimize=True)
    return buf.getvalue()



def is_white_background(raw: bytes) -> bool:
    """判断图片四角是否接近纯白（用于识别旧版纯白底设计稿，需本地补模糊背景）。"""
    if not _HAS_PIL:
        return False
    try:
        im = Image.open(io.BytesIO(raw)).convert("RGB")
        w, h = im.size
        patch = max(4, min(12, min(w, h) // 24))
        boxes = [
            (0, 0, patch, patch), (w - patch, 0, w, patch),
            (0, h - patch, patch, h), (w - patch, h - patch, w, h),
        ]
        total = 0.0
        for box in boxes:
            stat = ImageStat.Stat(im.crop(box))
            r, g, b = stat.mean[:3]
            if min(r, g, b) < 247:
                return False
            total += (r + g + b) / 3.0
        return total / len(boxes) >= 250.0
    except Exception:
        return False


def compose_blur_bg(master_png: bytes, output_size: str = IMAGE_SIZE, ratio: float = 0.82) -> bytes:
    """母版 → 模糊虚化背景 1:1 主图（本地确定性合成，绝不为纯白底；不耗算力）。"""
    _pil()
    import hashlib as _hashlib
    W, H = parse_size(output_size)
    im = Image.open(io.BytesIO(master_png)).convert("RGBA")
    small = im.resize((32, 32), Image.BILINEAR)
    pixels = [p for p in small.getdata() if p[3] > 40]
    if pixels:
        avg = tuple(sum(c[i] for c in pixels) // len(pixels) for i in range(3))
    else:
        avg = (206, 190, 164)

    def tint(color: tuple[int, int, int], t: float) -> tuple[int, int, int]:
        return tuple(int(round(color[i] * (1.0 - t) + 255.0 * t)) for i in range(3))

    top = tint(avg, 0.62)
    bottom = tint(avg, 0.34)
    bg = Image.new("RGB", (W, H))
    draw = ImageDraw.Draw(bg)
    for y in range(H):
        f = y / max(1, H - 1)
        draw.line([(0, y), (W, y)],
                  fill=tuple(int(round(top[i] * (1.0 - f) + bottom[i] * f)) for i in range(3)))
    seed = int(_hashlib.md5(master_png[:4096]).hexdigest()[:8], 16)

    def rnd() -> float:
        nonlocal seed
        seed = (seed * 1103515245 + 12345) & 0x7FFFFFFF
        return seed / 0x7FFFFFFF

    side = min(W, H)
    for _ in range(18):
        r = int(side * (0.12 + rnd() * 0.30))
        cx = int(rnd() * W)
        cy = int(rnd() * H)
        color = tint(avg, 0.18 + rnd() * 0.58)
        draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=color)
    try:
        bg = bg.filter(ImageFilter.GaussianBlur(radius=max(10, int(side * 0.07))))
    except Exception:
        pass
    canvas = bg.convert("RGBA")
    diameter = max(64, int(side * max(0.4, min(0.9, ratio))))
    paste = im.resize((diameter, diameter), Image.LANCZOS)
    x = (W - diameter) // 2
    y = (H - diameter) // 2
    canvas.paste(paste, (x, y), paste)
    buf = io.BytesIO()
    canvas.convert("RGB").save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def compose_white_bg(master_png: bytes, output_size: str = IMAGE_SIZE, ratio: float = 0.78) -> bytes:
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
