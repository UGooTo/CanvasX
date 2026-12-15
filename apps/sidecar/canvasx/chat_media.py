"""AI 对话中心 · 附件本地处理（docs/14 第 9 章算力最小化策略）。

- 图片压缩：长边 ≤768px 且宽高 ≥10px（OpenAI 系按固定分辨率网格计 token，
  压缩可省约 80%；qwen-vl 系要求宽高 >10px）。
- 文档本地抽取：pdf/docx/xlsx/txt/md 直接抽文本（零算力）；抽不出文本的
  （扫描件/纯图 PDF）返回空串，由调用方走视觉兜底。
"""
from __future__ import annotations

import io
from pathlib import Path

# 图片压缩
try:
    from PIL import Image
except Exception:  # pragma: no cover - 打包环境偶发缺 Pillow，降级为不压缩
    Image = None

_MAX_EDGE = 768
_MIN_EDGE = 10

_TEXT_EXTS = {".txt", ".md", ".csv", ".json", ".log"}


def _read_text(raw: bytes) -> str:
    for enc in ("utf-8", "gb18030", "utf-16"):
        try:
            return raw.decode(enc)
        except Exception:
            continue
    return ""


def compress_image(raw: bytes, mime: str) -> tuple[bytes, str]:
    """压缩图片到长边 ≤768、宽高 ≥10。返回 (新字节, 输出 mime)。PIL 缺失时原样返回。"""
    if Image is None or not raw:
        return raw, mime
    try:
        im = Image.open(io.BytesIO(raw))
        im.load()
        w, h = im.size
        if w < _MIN_EDGE or h < _MIN_EDGE:
            return raw, mime  # 极小图不放大
        scale = _MAX_EDGE / max(w, h)
        if scale < 1.0:
            im = im.resize((max(_MIN_EDGE, int(w * scale)), max(_MIN_EDGE, int(h * scale))))
        # RGBA → 白底 RGB，否则 JPEG 保存会报错
        if im.mode in ("RGBA", "LA", "P"):
            im = im.convert("RGBA")
            bg = Image.new("RGB", im.size, (255, 255, 255))
            bg.paste(im, mask=im.split()[-1])
            im = bg
        elif im.mode != "RGB":
            im = im.convert("RGB")
        out = io.BytesIO()
        im.save(out, format="JPEG", quality=82)
        return out.getvalue(), "image/jpeg"
    except Exception:
        return raw, mime


def extract_document(name: str, raw: bytes) -> str:
    """按扩展名本地抽取文本；抽不出返回空串（调用方走视觉兜底）。"""
    ext = Path(name or "").suffix.lower()
    try:
        if ext == ".pdf":
            return _extract_pdf(raw)
        if ext == ".docx":
            return _extract_docx(raw)
        if ext == ".xlsx":
            return _extract_xlsx(raw)
        if ext in _TEXT_EXTS:
            return _read_text(raw)
    except Exception:
        return ""
    return ""


def _extract_pdf(raw: bytes) -> str:
    from pypdf import PdfReader
    reader = PdfReader(io.BytesIO(raw))
    parts = []
    for page in reader.pages[:30]:  # 最多抽前 30 页，防超长
        t = page.extract_text() or ""
        if t.strip():
            parts.append(t)
    return "\n".join(parts)


def _extract_docx(raw: bytes) -> str:
    import docx
    d = docx.Document(io.BytesIO(raw))
    parts = [p.text for p in d.paragraphs if p.text.strip()]
    for table in d.tables:
        for row in table.rows:
            cells = [c.text.strip() for c in row.cells]
            if any(cells):
                parts.append(" | ".join(cells))
    return "\n".join(parts)


def _extract_xlsx(raw: bytes) -> str:
    import openpyxl
    wb = openpyxl.load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
    parts = []
    for ws in wb.worksheets:
        parts.append(f"## {ws.title}")
        for row in ws.iter_rows(values_only=True):
            vals = [str(c) for c in row if c is not None and str(c).strip()]
            if vals:
                parts.append(" | ".join(vals))
        if len(parts) > 2000:  # 防超长
            break
    return "\n".join(parts[:3000])
