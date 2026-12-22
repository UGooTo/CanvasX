"""红绿书提示词与资源加载（resources/redbook/*）。"""
from __future__ import annotations

import json
import re
from functools import lru_cache
from typing import Any

from ..config import RESOURCE_DIR

_DIR = RESOURCE_DIR / "redbook"


@lru_cache(maxsize=1)
def _style_presets() -> dict[str, Any]:
    path = _DIR / "style_presets.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {"default": "fresh", "presets": {}}


@lru_cache(maxsize=1)
def _patterns() -> list[dict[str, Any]]:
    path = _DIR / "patterns.json"
    try:
        return list(json.loads(path.read_text(encoding="utf-8")).get("patterns") or [])
    except Exception:
        return []


def list_style_presets() -> list[dict[str, Any]]:
    data = _style_presets()
    out: list[dict[str, Any]] = []
    for pid, p in (data.get("presets") or {}).items():
        item = dict(p)
        item["id"] = pid
        out.append(item)
    return out


def default_style_preset() -> str:
    data = _style_presets()
    presets = data.get("presets") or {}
    default = str(data.get("default") or "")
    if default in presets:
        return default
    return next(iter(presets.keys()), "fresh")


def get_style_preset(name: str, strict: bool = False) -> dict[str, Any]:
    data = _style_presets()
    presets = data.get("presets") or {}
    key = name if name in presets else data.get("default", "fresh")
    if strict and name not in presets:
        raise ValueError(f"未知风格预设：{name}")
    preset = dict(presets.get(key) or {})
    preset["id"] = key
    return preset


def load_prompt(name: str) -> str:
    """读取 resources/redbook/<name>；不存在返回空串。"""
    path = _DIR / name
    try:
        return path.read_text(encoding="utf-8")
    except Exception:
        return ""


def render_prompt(template: str, **values: Any) -> str:
    """替换 {{key}} 占位符（只替换已传入的 key）。"""
    def repl(m: re.Match[str]) -> str:
        key = m.group(1).strip()
        if key in values:
            val = values[key]
            return "" if val is None else str(val)
        return m.group(0)
    return re.sub(r"\{\{\s*([\w.]+)\s*\}\}", repl, template or "")


def select_patterns(style_preset: str, topic: str, limit: int = 5) -> str:
    """按关键词做确定性匹配，返回可注入提示词的爆款结构摘要。"""
    items = list(_patterns())
    if not items:
        return "（无）"
    preset = get_style_preset(style_preset)
    haystack = f"{topic} {preset.get('name', '')} {preset.get('description', '')}"
    scored: list[tuple[int, int, dict[str, Any]]] = []
    for order, item in enumerate(items):
        kws = item.get("keywords") or []
        score = sum(1 for kw in kws if kw and kw in haystack)
        scored.append((score, -order, item))
    scored.sort(reverse=True)
    chosen = [it for _, _, it in scored[:max(1, limit)]]
    return "\n".join(f"- [{it.get('category', '结构')}] {it.get('text', '')}" for it in chosen)


def build_outline_prompt(topic: str, page_count: int, style_preset: str,
                         reference_note: str, patterns: str) -> str:
    preset = get_style_preset(style_preset)
    style_label = f"{preset.get('name', style_preset)}（{preset.get('description', '')}）"
    return render_prompt(
        load_prompt("outline_prompt.md"),
        topic=topic,
        page_count=page_count,
        style_preset=style_label,
        reference_note=reference_note,
        patterns=patterns,
    )
