"""红绿书大纲/文案解析（docs/15）。

主协议：严格 JSON（可带 markdown 代码块）；兜底：RedInk 的 <page> + [封面]/[内容]/[总结]。
解析失败必须抛 ValueError，不静默返回空大纲。
"""
from __future__ import annotations

import json
import re
from typing import Any

from .models import OutlineDoc, OutlinePage, RedbookContent

_TYPE_MAP = {
    "封面": "cover",
    "内容": "content",
    "总结": "summary",
    "cover": "cover",
    "content": "content",
    "summary": "summary",
}


def _clean(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, (list, tuple)):
        return "\n".join(_clean(v) for v in value if _clean(v))
    return str(value).strip()


def extract_json(text: str) -> Any | None:
    """尽力从模型输出中提取 JSON 对象：直接解析 → 代码块 → 首尾大括号。"""
    raw = (text or "").strip()
    if not raw:
        return None
    try:
        return json.loads(raw)
    except Exception:
        pass
    m = re.search(r"```(?:json)?\s*\n?([\s\S]*?)\n?```", raw)
    if m:
        try:
            return json.loads(m.group(1).strip())
        except Exception:
            pass
    start, end = raw.find("{"), raw.rfind("}")
    if start != -1 and end != -1 and end > start:
        try:
            return json.loads(raw[start:end + 1])
        except Exception:
            pass
    return None


def _normalize_type(value: Any) -> str:
    t = _clean(value).lower()
    return _TYPE_MAP.get(t, _TYPE_MAP.get(_clean(value), "content"))


def _page_from_dict(data: dict[str, Any], idx: int) -> OutlinePage:
    content = _clean(data.get("content") or data.get("description") or data.get("body"))
    points = data.get("points") or data.get("bullets")
    if points and not content:
        content = _clean(points)
    elif points and content and isinstance(points, (list, tuple)):
        # 保留正文并补充要点
        content = content + "\n" + _clean(points)
    visual = _clean(
        data.get("visual") or data.get("visual_prompt") or data.get("image_prompt") or data.get("image")
    )
    return OutlinePage(
        idx=idx,
        type=_normalize_type(data.get("type")),  # type: ignore[arg-type]
        title=_clean(data.get("title") or data.get("heading")),
        subtitle=_clean(data.get("subtitle") or data.get("sub_title")),
        content=content,
        visual=visual,
    )


def _ensure_cover_first(pages: list[OutlinePage]) -> list[OutlinePage]:
    """封面固定第 0 位；无封面则把第一页当封面；多封面只保留第一个。"""
    if not pages:
        return pages
    cover_pos = next((i for i, p in enumerate(pages) if p.type == "cover"), -1)
    if cover_pos < 0:
        pages[0].type = "cover"
    elif cover_pos > 0:
        cover = pages.pop(cover_pos)
        pages.insert(0, cover)
    for p in pages[1:]:
        if p.type == "cover":
            p.type = "content"
    for i, p in enumerate(pages):
        p.idx = i
    return pages


def normalize_outline(data: dict[str, Any]) -> OutlineDoc:
    """把 dict 归一化为 OutlineDoc；页数上限 18，至少 1 页。"""
    raw_pages = data.get("pages")
    if not isinstance(raw_pages, list) or not raw_pages:
        raise ValueError("大纲缺少 pages 数组")
    pages: list[OutlinePage] = []
    for i, item in enumerate(raw_pages[:18]):
        if isinstance(item, dict):
            pages.append(_page_from_dict(item, i))
        elif isinstance(item, str) and item.strip():
            pages.append(OutlinePage(idx=i, type="content", content=item.strip(), title=item.strip()[:30]))
    if not pages:
        raise ValueError("大纲 pages 为空")
    pages = _ensure_cover_first(pages)
    keywords = data.get("keywords") or []
    if isinstance(keywords, str):
        keywords = [keywords]
    return OutlineDoc(
        title=_clean(data.get("title")),
        subtitle=_clean(data.get("subtitle")),
        keywords=[_clean(k) for k in keywords if _clean(k)][:10],
        pages=pages,
    )


def _parse_legacy_pages(text: str) -> OutlineDoc:
    """RedInk 旧格式兜底：<page> 分割 + [封面]/[内容]/[总结]。"""
    has_marker = bool(re.search(r"<page>", text, flags=re.I)) or "---" in text or bool(
        re.match(r"^\s*\[(\S+?)\]", text)
    )
    if not has_marker:
        raise ValueError("大纲格式不符（既非 JSON 也非 <page> 格式）")
    if re.search(r"<page>", text, flags=re.I):
        chunks = re.split(r"<page>", text, flags=re.I)
    elif "---" in text:
        chunks = text.split("---")
    else:
        chunks = [text]
    pages: list[OutlinePage] = []
    for chunk in chunks:
        chunk = chunk.strip()
        if not chunk:
            continue
        type_match = re.match(r"\[(\S+?)\]", chunk)
        page_type = _normalize_type(type_match.group(1)) if type_match else "content"
        body = re.sub(r"^\[(\S+?)\]\s*", "", chunk, count=1).strip()
        title = subtitle = visual = ""
        content_lines: list[str] = []
        for line in body.splitlines():
            s = line.strip()
            if not s:
                continue
            if s.startswith(("标题：", "标题:")) and not title:
                title = s.split("：", 1)[-1].split(":", 1)[-1].strip()
            elif s.startswith(("副标题：", "副标题:")) and not subtitle:
                subtitle = s.split("：", 1)[-1].split(":", 1)[-1].strip()
            elif s.startswith(("配图建议：", "配图建议:", "配图：", "配图:")) and not visual:
                visual = s.split("：", 1)[-1].split(":", 1)[-1].strip()
            else:
                content_lines.append(s)
        content = "\n".join(content_lines).strip() or body
        if not title:
            title = content.splitlines()[0][:30] if content else ""
        pages.append(OutlinePage(
            idx=len(pages), type=page_type, title=title, subtitle=subtitle,
            content=content, visual=visual,
        ))
    if not pages:
        raise ValueError("无法解析大纲内容")
    pages = _ensure_cover_first(pages[:18])
    return OutlineDoc(title="", subtitle="", keywords=[], pages=pages)


def parse_outline(text: str) -> OutlineDoc:
    """解析模型返回的大纲：JSON 优先，<page> 兜底，失败抛 ValueError。"""
    data = extract_json(text)
    if isinstance(data, dict) and isinstance(data.get("pages"), list) and data["pages"]:
        return normalize_outline(data)
    try:
        return _parse_legacy_pages(text)
    except Exception as exc:
        raise ValueError(f"无法解析大纲内容：{exc}") from exc


def parse_content(text: str) -> RedbookContent:
    """解析标题/文案/标签 JSON。"""
    data = extract_json(text)
    if not isinstance(data, dict):
        raise ValueError("无法解析文案内容")
    titles = data.get("titles") or []
    if isinstance(titles, str):
        titles = [titles]
    tags = data.get("tags") or []
    if isinstance(tags, str):
        tags = [t.strip() for t in re.split(r"[,，\s]+", tags) if t.strip()]
    return RedbookContent(
        titles=[_clean(t) for t in titles if _clean(t)][:5],
        copywriting=_clean(data.get("copywriting") or data.get("content") or data.get("body")),
        tags=[_clean(t).lstrip("#") for t in tags if _clean(t)][:12],
    )


def parse_qa(text: str) -> dict[str, Any]:
    """解析视觉质检 JSON；解析失败视为跳过（不阻塞结果）。"""
    data = extract_json(text)
    if not isinstance(data, dict):
        return {"pass": True, "score": 0, "issues": [], "skipped": True}
    issues = data.get("issues") or []
    if isinstance(issues, str):
        issues = [issues]
    return {
        "pass": bool(data.get("pass", True)),
        "score": int(data.get("score", 0) or 0),
        "issues": [str(i) for i in issues if str(i).strip()][:8],
        "text_match": bool(data.get("text_match", True)),
        "watermark": bool(data.get("watermark", False)),
        "style_consistency": bool(data.get("style_consistency", True)),
    }
