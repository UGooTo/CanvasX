"""后处理流水线：生成结果落地本地素材库 + 按平台规格裁切 / 白底 / 水印。

Pillow 为可选依赖；未安装时保留原图并跳过处理，不阻塞任务引擎。
"""
from __future__ import annotations

import base64
import json
from pathlib import Path

import httpx

try:
    from PIL import Image, ImageOps  # type: ignore
    _HAS_PIL = True
except ImportError:
    _HAS_PIL = False


class PostProcessor:
    def __init__(self, output_dir: Path):
        self.output_dir = output_dir
        self.output_dir.mkdir(parents=True, exist_ok=True)

    async def persist_images(self, data: list, sku: str) -> list[str]:
        """把上游返回的 url / b64_json 保存到本地，并登记 assets 表。"""
        from ..db import db, new_id, now

        paths: list[str] = []
        safe = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in sku)[:40]
        for i, entry in enumerate(data or []):
            raw: bytes | None = None
            ext = ".png"
            if isinstance(entry, dict):
                url = entry.get("url")
                b64 = entry.get("b64_json")
                if url:
                    try:
                        async with httpx.AsyncClient(timeout=60) as client:
                            r = await client.get(url)
                            r.raise_for_status()
                            raw = r.content
                            ext = ".jpg" if "jpeg" in r.headers.get("content-type", "") else ".png"
                    except Exception:
                        raw = None
                elif b64:
                    raw = base64.b64decode(b64)
            if raw is None:
                continue
            raw, ext = self._fit_raw(raw, target_size, ext)
            p = self.output_dir / f"{safe}_{i+1:02d}{ext}"
            p.write_bytes(raw)
            with db() as c:
                c.execute(
                    "INSERT INTO assets(id,kind,path,meta,created_at) VALUES(?,?,?,?,?)",
                    (new_id("ast-"), "result", str(p),
                     json.dumps({"sku": sku, "index": i}, ensure_ascii=False), now()),
                )
            paths.append(str(p))
        return paths

    def apply_preset(self, src: Path, width: int, height: int, background: str = "") -> Path:
        """按平台规格等比裁切 / 补边；无 Pillow 时原样返回。"""
        if not _HAS_PIL or not src.exists():
            return src
        out = src.with_name(src.stem + f"_{width}x{height}" + src.suffix)
        with Image.open(src) as im:
            im = im.convert("RGB")
            fitted = ImageOps.fit(im, (width, height), method=Image.LANCZOS)
            fitted.save(out, quality=92)
        return out
