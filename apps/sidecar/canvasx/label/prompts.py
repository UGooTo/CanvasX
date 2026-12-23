"""标贴套图 · 提示词与资源加载（resources/label/*）。"""
from __future__ import annotations

import json
from functools import lru_cache
from typing import Any

from ..config import RESOURCE_DIR
from .models import DesignVariant, SceneSpec

_DIR = RESOURCE_DIR / "label"
_PH = r"\{\{\s*([\w.]+)\s*\}\}"


@lru_cache(maxsize=1)
def _axes() -> dict[str, Any]:
    try:
        return json.loads((_DIR / "variant_axes.json").read_text(encoding="utf-8"))
    except Exception:
        return {}


@lru_cache(maxsize=1)
def _motifs_doc() -> dict[str, Any]:
    try:
        return json.loads((_DIR / "motifs.json").read_text(encoding="utf-8"))
    except Exception:
        return {"motifs": []}


@lru_cache(maxsize=1)
def _presets() -> dict[str, Any]:
    try:
        return json.loads((_DIR / "scene_presets.json").read_text(encoding="utf-8"))
    except Exception:
        return {"presets": {}}


def axes() -> dict[str, Any]:
    return _axes()


def categories() -> dict[str, dict[str, Any]]:
    return dict(axes().get("categories") or {})


def category_info(cat: str) -> dict[str, Any]:
    cats = categories()
    return cats.get(cat) or cats.get("other") or {
        "name": "通用", "subject": "handmade products", "elements": ["Botanical Leaf", "Star"],
        "labels": ["Handmade with Love {e}"],
    }


def category_name(cat: str) -> str:
    return str(category_info(cat).get("name") or cat or "通用")


def motifs() -> list[dict[str, Any]]:
    rows = _motifs_doc().get("motifs") or []
    return [r for r in rows if isinstance(r, dict) and r.get("id")]


def motif_ids() -> set[str]:
    return {str(m.get("id") or "") for m in motifs()}


def motifs_text(ids: list[str] | None) -> str:
    """装饰元素 → 提示词片段：内置按 id / 名称匹配；自定义元素原样写入（支持用户自定义增删）。"""
    by_id = {str(m.get("id")): m for m in motifs()}
    by_name = {str(m.get("name")): m for m in motifs()}
    parts: list[str] = []
    for raw in ids or []:
        token = str(raw or "").strip()
        if not token:
            continue
        m = by_id.get(token) or by_name.get(token)
        if m:
            parts.append(f"{m.get('name') or token}（{m.get('prompt') or token}）")
        else:
            parts.append(token[:60])
    return "；".join(parts[:24]) or "无"


def shape_name(shape: str | None) -> str:
    return "方形" if str(shape or "").lower() == "square" else "圆形"


def shape_prompt(shape: str | None) -> str:
    return "square" if str(shape or "").lower() == "square" else "round"


def scene_presets(cat: str) -> list[dict[str, Any]]:
    presets = _presets().get("presets") or {}
    rows = presets.get(cat) or presets.get("other") or []
    return list(rows) if isinstance(rows, list) else []


def load_prompt(name: str) -> str:
    try:
        return (_DIR / name).read_text(encoding="utf-8")
    except Exception:
        return ""


def render(template: str, **values: Any) -> str:
    import re

    def repl(m: "re.Match[str]") -> str:
        key = m.group(1).strip()
        if key in values:
            val = values[key]
            if isinstance(val, (list, tuple)):
                return "、".join(str(x) for x in val if x is not None)
            return "" if val is None else str(val)
        return m.group(0)

    return re.sub(_PH, repl, template or "")


def language_name(lang: str) -> str:
    return {"en": "英文", "zh": "中文", "bilingual": "英文主标题 + 中文小字"}.get(lang or "en", "英文")


def build_design_prompt(job: dict[str, Any], variant: dict[str, Any], style_summary: str) -> str:
    return render(
        load_prompt("design_image_prompt.md"),
        index=variant.get("index", 1),
        topic=job.get("topic") or "",
        title=variant.get("title") or "",
        subject_elements=variant.get("subject_elements") or [],
        composition=variant.get("composition") or "",
        paper=variant.get("paper") or "",
        typography=variant.get("typography") or "",
        label_text=variant.get("label_text") or "",
        style_summary=style_summary or "参考图风格（保持同一系列气质）",
        prompt_extra=job.get("prompt_extra") or "无",
        motifs=motifs_text(job.get("motifs") if isinstance(job.get("motifs"), list) else []),
        shape_name=shape_name(job.get("shape")),
    )


def guide_summary(job: dict[str, Any]) -> str:
    """后台场景理解结果的紧凑文本（隐藏模型输出用）。"""
    guide = job.get("scene_guide")
    if not isinstance(guide, dict) or not guide:
        return "无"
    parts: list[str] = []
    for key, label in (("scene_direction", "场景方向"), ("carrier_hint", "载体与贴附"),
                       ("lighting", "光线"), ("camera", "镜头"), ("avoid", "避免")):
        val = str(guide.get(key) or "").strip()
        if val:
            parts.append(f"{label}：{val}")
    for key, label in (("props", "道具"), ("keywords", "关键词")):
        val = guide.get(key)
        if isinstance(val, list) and val:
            parts.append(f"{label}：{'、'.join(str(x) for x in val if str(x).strip())[:200]}")
    return "；".join(parts) or "无"


def build_scene_prompt(job: dict[str, Any], design_spec: dict[str, Any], scene: dict[str, Any],
                       style_summary: str = "") -> str:
    lines: list[str] = []
    scene_req = str(job.get("scene_prompt") or "").strip()
    apply_req = str(job.get("apply_scene") or "").strip()
    if scene_req:
        lines.append(f"- 场景偏好：{scene_req}")
    if apply_req:
        lines.append(f"- 应用载体：{apply_req}")
    guide_text = guide_summary(job)
    if guide_text != "无":
        lines.append(f"- 后台需求理解：{guide_text}")
    block = ("【用户指定场景与载体（最高优先级，必须遵守）】\n" + "\n".join(lines)) if lines else ""
    return render(
        load_prompt("scene_image_prompt.md"),
        scene=scene.get("scene") or scene.get("name") or "",
        product=scene.get("product") or "",
        placement=scene.get("placement") or "",
        props=scene.get("props") or [],
        lighting=scene.get("lighting") or "",
        camera=scene.get("camera") or "",
        palette=scene.get("palette") or [],
        style_summary=style_summary or "与标贴母版一致",
        label_text=design_spec.get("label_text") or "",
        shape_name=shape_name(job.get("shape")),
        user_requirement_block=block,
    )


def build_variant_planner_prompt(job: dict[str, Any], style_summary: str, avoid_list: str) -> str:
    return render(
        load_prompt("variant_planner_prompt.md"),
        count=job.get("design_count", 10),
        topic=job.get("topic") or "",
        category_name=category_name(job.get("category") or "other"),
        language_name=language_name(job.get("language") or "en"),
        prompt_extra=job.get("prompt_extra") or "无",
        style_summary=style_summary or "参考图风格（保持同一系列气质）",
        reference_note="见参考图" if job.get("reference_asset_ids") else "无参考图",
        avoid_list=avoid_list or "无",
        motifs=motifs_text(job.get("motifs") if isinstance(job.get("motifs"), list) else []),
        shape_name=shape_name(job.get("shape")),
    )


def build_scene_planner_prompt(job: dict[str, Any], design_spec: dict[str, Any]) -> str:
    return render(
        load_prompt("scene_plan_prompt.md"),
        scene_count=job.get("scene_count", 5),
        topic=job.get("topic") or "",
        category_name=category_name(job.get("category") or "other"),
        title=design_spec.get("title") or "",
        subject_elements=design_spec.get("subject_elements") or [],
        composition=design_spec.get("composition") or "",
        paper=design_spec.get("paper") or "",
        typography=design_spec.get("typography") or "",
        label_text=design_spec.get("label_text") or "",
        style_summary=job.get("style_summary") or "",
        prompt_extra=job.get("prompt_extra") or "无",
        user_scene=str(job.get("scene_prompt") or "").strip() or "无（按品类自动匹配）",
        user_apply=str(job.get("apply_scene") or "").strip() or "无（按品类自动匹配）",
        scene_guide=guide_summary(job),
    )


def build_scene_request_prompt(job: dict[str, Any], design_spec: dict[str, Any],
                               style_summary: str = "") -> str:
    return render(
        load_prompt("scene_request_prompt.md"),
        topic=job.get("topic") or "",
        category_name=category_name(job.get("category") or "other"),
        style_summary=style_summary or job.get("style_summary") or "西式复古标贴风格",
        scene_prompt=str(job.get("scene_prompt") or "").strip() or "无",
        apply_scene=str(job.get("apply_scene") or "").strip() or "无",
        shape_name=shape_name(job.get("shape")),
    )


def build_qa_prompt() -> str:
    return load_prompt("label_qa_prompt.md")


def meta_payload(bindings: dict[str, str]) -> dict[str, Any]:
    cats = categories()
    return {
        "categories": [{"id": k, "name": str(v.get("name") or k)} for k, v in cats.items()],
        "shapes": [{"id": "round", "name": "圆形"}, {"id": "square", "name": "方形"}],
        "languages": [
            {"id": "en", "name": "English"},
            {"id": "zh", "name": "中文"},
            {"id": "bilingual", "name": "英文 + 中文"},
        ],
        "outputSizes": [
            {"id": "1600x1600", "name": "1600 × 1600（1:1 · 推荐）"},
            {"id": "1080x1080", "name": "1080 × 1080（1:1）"},
            {"id": "2048x2048", "name": "2048 × 2048（1:1 · 高清）"},
        ],
        "defaults": {
            "category": "spice",
            "language": "en",
            "designCount": 10,
            "sceneCount": 5,
            "outputSize": "1600x1600",
        },
        "motifs": [{"id": str(m.get("id")), "name": str(m.get("name") or m.get("id"))} for m in motifs()],
        "limits": {
            "designCount": {"min": 1, "max": 100, "presets": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]},
            "sceneCount": {"min": 1, "max": 30, "presets": [3, 4, 5, 6, 7, 8, 9, 10]},
        },
        "integrations": {"temu": _temu_public()},
        "promptExample": "参考图再生成 10 张香料主题圆形贴纸，创意设计，符合西式审美，注意跟前面生成的区分开避免同质化，增加主体相关元素画面",
        "bindings": bindings,
    }


def _temu_public() -> dict[str, Any]:
    try:
        from .integrations import temu_public_status
        return temu_public_status()
    except Exception:
        return {"configured": False, "sellerCenterUrl": "https://seller.temu.com/", "note": "Temu 草稿箱接口已预留"}


def motif_text_for_job(job: dict[str, Any]) -> str:
    return motifs_text(job.get("motifs") if isinstance(job.get("motifs"), list) else [])


def fallback_variant(job: dict[str, Any], index: int, avoid_titles: list[str] | None = None,
                     avoid_elements: list[str] | None = None) -> DesignVariant:
    """无 Chat / 规划失败 / 单款重绘时的确定性变体（按差异化轴轮换）。"""
    ax = axes()
    info = category_info(job.get("category") or "other")
    comps = list(ax.get("compositions") or ["环形主体元素 + 中央主题字"])
    papers = list(ax.get("papers") or ["牛皮纸原色"])
    typos = list(ax.get("typographies") or ["复古手写脚本体"])
    elements = list(info.get("elements") or ["Botanical Leaf", "Star", "Wreath"])
    labels = list(info.get("labels") or ["Handmade with Love {e}"])
    avoid_el = {e.lower() for e in (avoid_elements or [])}
    # 避开已用主体元素（若可选出足够不同元素）
    pool = [e for e in elements if e.lower() not in avoid_el] or elements
    if len(pool) < 3:
        pool = elements
    i = max(0, index - 1)
    e1 = pool[(i * 2) % len(pool)]
    e2 = pool[(i * 2 + 1) % len(pool)]
    if e2 == e1 and len(pool) > 1:
        e2 = pool[(i * 2 + 2) % len(pool)]
    subject = str(info.get("subject") or "handmade products")
    label_tpl = labels[i % len(labels)]
    label_text = label_tpl.replace("{e}", e1)
    suffixes = ["Classic", "Harvest", "Atelier", "Garden", "Study", "Rustic", "Bloom", "Story", "Noir", "Kitchen"]
    suffix = suffixes[i % len(suffixes)]
    title = f"{e1} {suffix}"
    avoid_t = set(avoid_titles or [])
    n = 1
    base = title
    while title in avoid_t:
        n += 1
        title = f"{base} {n}"
    return DesignVariant(
        index=index,
        title=title,
        subject_elements=[e1, e2],
        composition=comps[i % len(comps)],
        paper=papers[(i * 3) % len(papers)],
        typography=typos[(i * 2) % len(typos)],
        label_text=label_text,
        prompt=f"{title}: {shape_prompt(job.get('shape'))} sticker design with {e1}, {e2}, {subject}, {comps[i % len(comps)]}, {papers[(i * 3) % len(papers)]}",
    )
