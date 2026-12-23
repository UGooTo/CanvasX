"""标贴套图 · 规划/质检 JSON 解析（容错 + 字段清洗）。"""
from __future__ import annotations

import re
from typing import Any

from ..redbook.parser import extract_json
from .models import DesignVariant, LabelQA, SceneSpec


def _s(value: Any, limit: int = 300) -> str:
    if value is None:
        return ""
    if isinstance(value, (list, tuple)):
        return "、".join(_s(v, 80) for v in value if _s(v, 80))
    return str(value).strip().replace("\r", " ").replace("\n", " ")[:limit]


def _slist(value: Any, limit: int = 12) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        parts = re.split(r"[,，、;；\n]+", value)
        return [p.strip()[:80] for p in parts if p.strip()][:limit]
    if isinstance(value, (list, tuple)):
        out = []
        for v in value:
            t = _s(v, 80)
            if t and t not in out:
                out.append(t)
        return out[:limit]
    return []


def normalize_variant(data: dict[str, Any], idx: int) -> DesignVariant:
    elements = _slist(data.get("subject_elements") or data.get("elements") or data.get("motifs"), 6)
    title = _s(data.get("title") or data.get("name"), 60) or f"Design {idx + 1}"
    label_text = _s(data.get("label_text") or data.get("text") or data.get("labelText"), 80)
    return DesignVariant(
        index=idx + 1,
        title=title,
        subject_elements=elements,
        composition=_s(data.get("composition"), 120),
        paper=_s(data.get("paper") or data.get("paper_tone") or data.get("background"), 80),
        typography=_s(data.get("typography") or data.get("font"), 100),
        label_text=label_text,
        prompt=_s(data.get("prompt") or data.get("image_prompt"), 1000),
    )


def parse_variant_plan(text: str, count: int) -> tuple[str, list[DesignVariant]]:
    """解析变体规划 JSON；解析失败抛出 ValueError 由调用方走兜底。"""
    data = extract_json(text)
    if not isinstance(data, dict):
        raise ValueError("变体规划不是合法 JSON")
    raw = data.get("variants")
    if not isinstance(raw, list) or not raw:
        raise ValueError("变体规划缺少 variants")
    theme = _s(data.get("theme"), 100)
    out: list[DesignVariant] = []
    for i, item in enumerate(raw[:count]):
        if isinstance(item, dict):
            v = normalize_variant(item, i)
            if v.subject_elements or v.label_text or v.composition:
                out.append(v)
    if not out:
        raise ValueError("变体规划为空")
    return theme, out


def normalize_scene(data: dict[str, Any], idx: int, used_keys: set[str]) -> SceneSpec:
    raw_key = _s(data.get("key") or data.get("scene_key") or data.get("id"), 60)
    key = re.sub(r"[^a-z0-9_]+", "_", raw_key.lower()).strip("_") or f"scene_{idx + 1}"
    if not key or key in used_keys:
        key = f"scene_{idx + 1}"
        n = 2
        while key in used_keys:
            key = f"scene_{idx + 1}_{n}"
            n += 1
    used_keys.add(key)
    return SceneSpec(
        key=key[:40],
        name=_s(data.get("name") or data.get("title") or data.get("scene_name"), 60) or f"场景 {idx + 1}",
        scene=_s(data.get("scene") or data.get("description") or data.get("background"), 240),
        product=_s(data.get("product") or data.get("carrier") or data.get("item"), 180),
        placement=_s(data.get("placement") or data.get("position"), 200),
        props=_slist(data.get("props") or data.get("properties"), 8),
        lighting=_s(data.get("lighting") or data.get("light"), 120),
        palette=_slist(data.get("palette") or data.get("colors"), 8),
        camera=_s(data.get("camera") or data.get("composition") or data.get("shot"), 180),
        reason=_s(data.get("reason"), 160),
    )


def parse_scene_plan(text: str, count: int) -> list[SceneSpec]:
    data = extract_json(text)
    if not isinstance(data, dict):
        raise ValueError("场景规划不是合法 JSON")
    raw = data.get("scenes")
    if not isinstance(raw, list) or not raw:
        raise ValueError("场景规划缺少 scenes")
    used: set[str] = set()
    out: list[SceneSpec] = []
    for i, item in enumerate(raw[:count]):
        if isinstance(item, dict):
            sc = normalize_scene(item, i, used)
            if sc.name or sc.product or sc.scene:
                out.append(sc)
    if not out:
        raise ValueError("场景规划为空")
    return out


def parse_scene_presets(items: list[dict[str, Any]], count: int) -> list[SceneSpec]:
    used: set[str] = set()
    out: list[SceneSpec] = []
    for i, item in enumerate(items[:count]):
        out.append(normalize_scene(item, i, used))
    return out


def parse_scene_guide(text: str) -> dict[str, Any]:
    """解析后台场景理解 JSON；失败返回空 dict（不阻塞，回退用户原始输入）。"""
    data = extract_json(text)
    if not isinstance(data, dict):
        return {}
    keys = ("scene_direction", "carrier_hint", "lighting", "camera", "avoid")
    out: dict[str, Any] = {}
    for k in keys:
        val = _s(data.get(k), 200)
        if val:
            out[k] = val
    for k in ("props", "keywords"):
        val = _slist(data.get(k), 8)
        if val:
            out[k] = val
    return out


def parse_qa(text: str) -> dict[str, Any]:
    """解析视觉质检 JSON；失败视为跳过（不阻塞）。"""
    data = extract_json(text)
    if not isinstance(data, dict):
        return {"pass": True, "score": 0, "issues": [], "skipped": True}
    try:
        qa = LabelQA(
            pass_=bool(data.get("pass", True)),
            label_visible=bool(data.get("label_visible", True)),
            label_shape_ok=bool(data.get("label_shape_ok", True)),
            text_ok=bool(data.get("text_ok", True)),
            style_match=bool(data.get("style_match", True)),
            watermark=bool(data.get("watermark", False)),
            score=int(data.get("score", 0) or 0),
            issues=_slist(data.get("issues"), 8),
        )
        out = qa.model_dump(by_alias=True)
        out["skipped"] = False
        return out
    except Exception:
        return {"pass": True, "score": 0, "issues": [], "skipped": True}
