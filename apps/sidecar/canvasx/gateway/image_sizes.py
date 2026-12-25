"""生图尺寸安全换算：部分上游（如 Seedream / 鱼骨网关）要求图像面积 ≥ 921600 像素。"""
from __future__ import annotations

import math

MIN_IMAGE_AREA = 921600  # 960×960


def parse_size(size: str) -> tuple[int, int] | None:
    try:
        w, h = str(size or "").lower().replace("×", "x").split("x")
        w, h = int(w), int(h)
        return (w, h) if w > 0 and h > 0 else None
    except Exception:
        return None


def safe_request_size(size: str, min_area: int = MIN_IMAGE_AREA, max_side: int = 4096) -> str:
    """不足最小面积时按原宽高比放大到安全分辨率（已经足够则原样返回）。"""
    wh = parse_size(size)
    if not wh:
        return size
    w, h = wh
    if w * h >= min_area:
        return f"{w}x{h}"
    g = math.gcd(w, h)
    rw, rh = w // g, h // g
    # 优先保持精确宽高比，使用最小整数倍放大；极端比例退化到等比例放大
    k = math.ceil(math.sqrt(min_area / float(rw * rh)))
    nw, nh = rw * k, rh * k
    if nw > max_side or nh > max_side or nw * nh < min_area:
        scale = math.sqrt(min_area / float(w * h))
        nw = min(max_side, max(w, int(math.ceil(w * scale))))
        nh = min(max_side, max(h, int(math.ceil(h * scale))))
        while nw * nh < min_area and (nw < max_side or nh < max_side):
            if nw / max(1, w) <= nh / max(1, h):
                nw = min(max_side, nw + 1)
            else:
                nh = min(max_side, nh + 1)
    return f"{nw}x{nh}"
