"""红绿书图片工具（docs/15 · P2）：上游响应提取、资产落库、参考图压缩 ≤200KB。"""
from __future__ import annotations

import base64
import io
import json
from typing import Any

import httpx

from ..db import execute, fetchone, new_id, now

try:  # Pillow 在 sidecar requirements 中，打包环境缺失时降级为原样返回
    from PIL import Image
except Exception:  # pragma: no cover
    Image = None  # type: ignore[assignment]


def _decode_b64(value: str) -> bytes | None:
    s = (value or "").strip()
    if not s:
        return None
    if s.startswith("data:") and "," in s:
        s = s.split(",", 1)[1]
    try:
        return base64.b64decode(s)
    except Exception:
        return None


async def _resolve_item(item: Any, client: httpx.AsyncClient) -> bytes | None:
    if isinstance(item, dict):
        b64 = item.get("b64_json") or item.get("b64") or item.get("base64")
        if isinstance(b64, str) and b64.strip():
            raw = _decode_b64(b64)
            if raw:
                return raw
        url = item.get("url") or item.get("image_url") or item.get("imageUrl")
        if isinstance(url, dict):
            url = url.get("url")
        if isinstance(url, str) and url.strip():
            return await _resolve_item(url, client)
        return None
    if isinstance(item, str):
        s = item.strip()
        if not s:
            return None
        if s.startswith("data:"):
            return _decode_b64(s)
        if s.startswith(("http://", "https://")):
            try:
                r = await client.get(s)
                if r.status_code == 200 and r.content:
                    return r.content
            except Exception:
                return None
            return None
        return _decode_b64(s)
    return None


async def fetch_generated_images(data: Any, limit: int = 4) -> list[bytes]:
    """从 GatewayResult.data 提取图片字节：支持 b64_json / data URL / 临时 URL。"""
    items: list[Any]
    if isinstance(data, dict):
        inner = data.get("data")
        items = inner if isinstance(inner, list) else [data]
    elif isinstance(data, list):
        items = data
    elif isinstance(data, str):
        items = [data]
    else:
        items = []
    out: list[bytes] = []
    async with httpx.AsyncClient(timeout=120, follow_redirects=True) as client:
        for item in items:
            if len(out) >= limit:
                break
            raw = await _resolve_item(item, client)
            if raw:
                out.append(raw)
    return out


def compress_for_reference(raw: bytes, max_kb: int = 200) -> bytes:
    """压缩参考图到 ≤max_kb（JPEG 质量循环 + 必要时缩小尺寸）。Pillow 缺失时原样返回。"""
    if not raw or Image is None:
        return raw
    try:
        im = Image.open(io.BytesIO(raw))
        im.load()
        if im.mode in ("RGBA", "LA", "P"):
            im = im.convert("RGBA")
            bg = Image.new("RGB", im.size, (255, 255, 255))
            bg.paste(im, mask=im.split()[-1])
            im = bg
        elif im.mode != "RGB":
            im = im.convert("RGB")
        max_bytes = max_kb * 1024
        if len(raw) <= max_bytes:
            return raw
        out = io.BytesIO()
        for quality in (88, 80, 72, 64, 56, 48, 40):
            out = io.BytesIO()
            im.save(out, format="JPEG", quality=quality, optimize=True)
            if out.tell() <= max_bytes:
                return out.getvalue()
        w, h = im.size
        cur = im
        while w > 320 and h > 320:
            w, h = int(w * 0.85), int(h * 0.85)
            cur = cur.resize((max(1, w), max(1, h)))
            for quality in (80, 65, 50):
                out = io.BytesIO()
                cur.save(out, format="JPEG", quality=quality, optimize=True)
                if out.tell() <= max_bytes:
                    return out.getvalue()
        return out.getvalue()
    except Exception:
        return raw


def save_image_asset(st, raw: bytes, *, session_id: str, page_idx: int, name: str = "") -> str:
    """生成图落资产库（磁盘 + assets 表），返回 assetId。"""
    asset_id = new_id("ast-")
    path = st.s.asset_dir / f"{asset_id}.png"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(raw)
    meta = {
        "name": name or f"红绿书 · 第 {page_idx + 1} 页",
        "mime": "image/png",
        "source": "redbook",
        "sessionId": session_id,
        "pageIndex": page_idx,
    }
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


def load_reference(asset_id: str, max_kb: int = 200) -> tuple[str, str] | None:
    """读取参考图并压缩 ≤max_kb，返回 (裸 base64, mime)。"""
    got = load_asset_bytes(asset_id)
    if not got:
        return None
    raw, mime = got
    compressed = compress_for_reference(raw, max_kb=max_kb)
    out_mime = "image/jpeg" if compressed is not raw else mime
    return base64.b64encode(compressed).decode(), out_mime
