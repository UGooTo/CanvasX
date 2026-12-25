"""标贴套图 · 提示词与资源加载（resources/label/*）。"""
from __future__ import annotations

import datetime as _dt
import hashlib
import json
from functools import lru_cache
from typing import Any

from ..config import RESOURCE_DIR
from . import cost_policy
from .constants import DEFAULT_FIG3_SPEC, DEFAULT_FIG4_SPEC, IMAGE_SIZE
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


def categories_text(job: dict[str, Any]) -> str:
    """任务所选目标品类（可多选 + 自定义）：内置 id 转中文名，自定义原样展示。"""
    raw = job.get("categories")
    tokens = [str(x).strip() for x in raw if str(x).strip()] if isinstance(raw, list) else []
    if not tokens:
        tokens = [str(job.get("category") or "other")]
    cats = categories()
    out: list[str] = []
    for t in tokens:
        name = str((cats.get(t) or {}).get("name") or t)
        if name and name not in out:
            out.append(name)
    return "、".join(out[:12]) or "其它 / 通用"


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


# ── 潮流风格方向（自动轮换：按当前时节 + 任务/款式哈希，无需用户指定也会每批变化） ──
_TREND_DIRECTIONS: tuple[dict[str, Any], ...] = (
    {"name": "新中式雅致", "seasons": ("winter", "spring"),
     "text": "朱砂红/黛青/宣纸米白，烫金细线与印章式小标，宣纸纤维肌理与浮雕压纹，东方留白构图"},
    {"name": "复古药剂师 Vintage Apothecary", "seasons": ("autumn", "winter"),
     "text": "琥珀棕/墨绿/羊皮纸，做旧印刷颗粒、烫金边框、复古衬线字与手写标注，铜版蚀刻质感"},
    {"name": "北欧 Hygge 暖居", "seasons": ("winter", "autumn"),
     "text": "燕麦奶白/暖灰/焦糖，亚麻与粗陶肌理、柔和哑光、极简线条与圆润手写体，温暖治愈氛围"},
    {"name": "Cottagecore 田园植物", "seasons": ("spring", "summer"),
     "text": "鼠尾草绿/奶黄/干花玫瑰，水彩边缘晕染、手绘枝叶、细线花环，柔和水彩纸肌理"},
    {"name": "Dopamine 多巴胺亮色", "seasons": ("summer", "spring"),
     "text": "高饱和撞色（橘粉/柠檬黄/亮蓝），粗描边贴纸风、几何波点与条纹，亮面 UV 光泽与涂鸦字体"},
    {"name": "Quiet Luxury 静奢极简", "seasons": ("winter", "autumn", "spring", "summer"),
     "text": "黑金/香槟/象牙白，细衬线大字、留白构图、烫金或压凹工艺、细腻特种纸纹理，克制高级感"},
    {"name": "Y2K 千禧复古", "seasons": ("summer", "spring"),
     "text": "镭射银/汽水蓝/荧光粉，液态金属与霓虹渐变、像素与贴纸拼贴元素，高光反光质感"},
    {"name": "暗黑学院 Dark Academia", "seasons": ("autumn", "winter"),
     "text": "深棕/墨黑/暗酒红，古籍装饰线、卷草纹、烫金徽章与哥特式衬线，旧书皮质感"},
    {"name": "北欧小森林 自然疗愈", "seasons": ("spring", "summer"),
     "text": "苔藓绿/雾蓝/原木色，木纹与棉麻肌理、手绘野花与果实、简洁手写体，自然有机感"},
    {"name": "Editorial 杂志大字排版", "seasons": ("winter", "spring", "summer", "autumn"),
     "text": "黑白高对比 + 一处高饱和点缀色，大号无衬线粗体、网格排版、模切留白，现代高级印刷感"},
    {"name": "节庆暖调 Festive", "seasons": ("winter",),
     "text": "松绿/莓红/暖金，星芒与雪花细线、烫金点缀、毛毡与木纹质感，温暖节日氛围但不俗气"},
    {"name": "Risograph 孔版印刷", "seasons": ("spring", "summer", "autumn"),
     "text": "荧光专色叠加错位、颗粒噪点与网点套印，手绘线条，明显孔版印刷肌理与油墨质感"},
    {"name": "Yuru 日系手账", "seasons": ("spring", "autumn"),
     "text": "奶油黄/雾粉/浅橄榄，蜡笔与水彩笔触、胶带撕边、可爱手写体与简笔小插画，纸质手账感"},
    {"name": "复古冲浪海岸", "seasons": ("summer",),
     "text": "日落橙/海盐蓝/沙色，复古度假徽章、波浪线条、粗体弧形字，做旧水洗印刷质感"},
)


def current_season(when: _dt.date | None = None) -> str:
    month = (when or _dt.date.today()).month
    if month in (3, 4, 5):
        return "spring"
    if month in (6, 7, 8):
        return "summer"
    if month in (9, 10, 11):
        return "autumn"
    return "winter"


def trend_direction(job: dict[str, Any], index: int = 1, when: _dt.date | None = None) -> str:
    """按「当前时节 + 日期 + 任务 id/主题 + 款式序号」自动选择潮流方向（每批/每款自动变化）。"""
    day = when or _dt.date.today()
    season = current_season(day)
    key = f"{day.isoformat()}|{job.get('id') or ''}|{job.get('topic') or ''}|{job.get('prompt_extra') or ''}|{index}"
    digest = hashlib.sha1(key.encode("utf-8")).digest()
    seed = int.from_bytes(digest[:4], "big")
    seasonal = [t for t in _TREND_DIRECTIONS if season in t["seasons"]]
    pick = seasonal[seed % len(seasonal)] if seasonal else _TREND_DIRECTIONS[seed % len(_TREND_DIRECTIONS)]
    accent = _TREND_DIRECTIONS[int.from_bytes(digest[4:8], "big") % len(_TREND_DIRECTIONS)]
    if accent["name"] != pick["name"]:
        return f"{pick['name']}（{pick['text']}）；点缀质感参考 {accent['name']}"
    return f"{pick['name']}（{pick['text']}）"


def build_design_prompt(job: dict[str, Any], variant: dict[str, Any], style_summary: str,
                        avoid_text: str = "") -> str:
    prompt = render(
        load_prompt("design_image_prompt.md"),
        index=variant.get("index", 1),
        topic=job.get("topic") or "",
        categories=categories_text(job),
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
        trend=trend_direction(job, int(variant.get("index") or 1)),
    )
    if avoid_text and avoid_text.strip() and avoid_text.strip() != "无":
        prompt += (
            "\n\n【差异化记忆（必须避开，严禁同质化）】"
            f"{avoid_text.strip()}；"
            "本款款名/主体元素/构图/纸张/字体/标贴文字与虚化背景均须明显区别于以上方案，不得只做微调。"
        )
    return prompt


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


def _fig_spec_parts(raw: str | None, default: str) -> tuple[str, str]:
    import re
    text = str(raw or "").strip() or default
    parts = [p.strip() for p in re.split(r"[;；\n]+", text) if p.strip()]
    if not parts:
        parts = [p.strip() for p in re.split(r"[;；]+", default) if p.strip()]
    first = parts[0] if parts else ""
    second = parts[1] if len(parts) > 1 else first
    return first, second


def build_fig_spec_block(job: dict[str, Any], scene_index: int = 0,
                         role: str | None = None) -> str:
    """图3 / 图4 必备规格标注图：主体占 3/5，数量文字在上居中、尺寸文字在下居中，强对比醒目。"""
    if role is not None:
        kind = role if role in ("fig3", "fig4") else ""
    else:
        kind = "fig3" if scene_index == 3 else "fig4" if scene_index == 4 else ""
    if not kind:
        return ""
    default = DEFAULT_FIG3_SPEC if kind == "fig3" else DEFAULT_FIG4_SPEC
    raw = job.get("fig3_spec" if kind == "fig3" else "fig4_spec")
    full = str(raw or "").strip() or default
    first, second = _fig_spec_parts(full, default)
    label = "图3" if kind == "fig3" else "图4"
    return (
        f"【{label} · 必备规格标注图（最高优先级，逐字准确，覆盖上方任何冲突描述）】\n"
        "画面中只允许出现以下两段标注文字，必须逐字准确、拼写正确，不得增删、改写、翻译或替换：\n"
        f"- 上方文字（数量）：{first}\n"
        f"- 下方文字（尺寸）：{second}\n"
        "硬性构图与排版要求：\n"
        f"1) 主体标贴（贴有标贴的载体产品）居中略偏上，**严格占画面约 3/5（约 60%）**，上下各留出完整安全区放文字，不可铺满画面；\n"
        f"2) 上方文字「{first}」：位于画面顶部安全区、**左右居中**，超大号粗体无衬线字（字高约占画面高度 12%），使用高饱和实色胶囊/色块底（深墨色或强对比主色）+ 反色（纯白或亮色）文字，或亮色大字加深色厚描边与投影，**与背景及主体形成强烈色彩对比、一眼可读**；\n"
        f"3) 下方文字「{second}」：位于画面底部安全区、**左右居中**，大号粗体字（字高约占画面高度 10%），使用实色尺寸标注条/色块 + 反色文字，同样**强烈色彩反差、清晰锐利**；\n"
        "4) 两处文字均独立于背景之上、与主体标贴完全分离、不遮挡标贴图案与标贴原有文字；禁止使用低对比半透明/淡灰/与背景相近的颜色；禁止把两段文字合并或放到左右两侧；\n"
        "5) 严禁出现「AI生成」「AI 生成」等字样或任何水印、平台角标、额外装饰文字。"
    )


def build_scene_prompt(job: dict[str, Any], design_spec: dict[str, Any], scene: dict[str, Any],
                       style_summary: str = "", scene_index: int = 0,
                       role: str | None = None) -> str:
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
    prompt = render(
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
    eff_role = role if role is not None else scene.get("role")
    fig_block = build_fig_spec_block(job, scene_index, role=eff_role)
    if fig_block:
        prompt += "\n\n" + fig_block
    return prompt


def build_variant_planner_prompt(job: dict[str, Any], style_summary: str, avoid_list: str) -> str:
    return render(
        load_prompt("variant_planner_prompt.md"),
        count=job.get("design_count", 1),
        topic=job.get("topic") or "",
        category_name=categories_text(job),
        language_name=language_name(job.get("language") or "en"),
        prompt_extra=job.get("prompt_extra") or "无",
        style_summary=style_summary or "参考图风格（保持同一系列气质）",
        reference_note="见参考图" if job.get("reference_asset_ids") else "无参考图",
        avoid_list=avoid_list or "无",
        motifs=motifs_text(job.get("motifs") if isinstance(job.get("motifs"), list) else []),
        shape_name=shape_name(job.get("shape")),
    )


def build_scene_planner_prompt(job: dict[str, Any], design_spec: dict[str, Any],
                               avoid_scenes: str = "") -> str:
    return render(
        load_prompt("scene_plan_prompt.md"),
        scene_count=job.get("scene_count", 5),
        topic=job.get("topic") or "",
        category_name=categories_text(job),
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
        avoid_scenes=avoid_scenes or "无",
    )


def build_scene_request_prompt(job: dict[str, Any], design_spec: dict[str, Any],
                               style_summary: str = "") -> str:
    return render(
        load_prompt("scene_request_prompt.md"),
        topic=job.get("topic") or "",
        category_name=categories_text(job),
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
            {"id": IMAGE_SIZE, "name": "800 × 800（1:1 · 全局固定）"},
        ],
        "defaults": {
            "category": "spice",
            "language": "en",
            "designCount": 1,
            "sceneCount": 5,
            "outputSize": IMAGE_SIZE,
            "fig3Spec": DEFAULT_FIG3_SPEC,
            "fig4Spec": DEFAULT_FIG4_SPEC,
        },
        "motifs": [{"id": str(m.get("id")), "name": str(m.get("name") or m.get("id"))} for m in motifs()],
        "limits": {
            "designCount": {"min": 1, "max": 100, "presets": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]},
            "sceneCount": {"min": 1, "max": 30, "presets": [3, 4, 5, 6, 7, 8, 9, 10]},
        },
        "integrations": {"temu": _temu_public()},
        "costPolicy": cost_policy.public_policy(),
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


def _pick_unused(options: list[str], start: int, used: set[str]) -> str:
    if not options:
        return ""
    n = len(options)
    for step in range(n):
        cand = options[(start + step) % n]
        if cand.lower() not in used:
            return cand
    return options[start % n]


def fallback_variant(job: dict[str, Any], index: int, avoid_titles: list[str] | None = None,
                     avoid_elements: list[str] | None = None,
                     avoid_compositions: list[str] | None = None,
                     avoid_papers: list[str] | None = None,
                     avoid_typographies: list[str] | None = None,
                     avoid_labels: list[str] | None = None) -> DesignVariant:
    """无 Chat / 规划失败 / 单款重绘时的确定性变体（按差异化轴轮换，并避开往期记忆）。"""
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
    composition = _pick_unused(comps, i, {x.lower() for x in (avoid_compositions or [])})
    paper = _pick_unused(papers, i * 3, {x.lower() for x in (avoid_papers or [])})
    typography = _pick_unused(typos, i * 2, {x.lower() for x in (avoid_typographies or [])})
    avoid_label_set = {x.lower() for x in (avoid_labels or [])}
    labels_sorted = sorted(labels, key=lambda tpl: (tpl.replace("{e}", e1).lower() in avoid_label_set, labels.index(tpl)))
    label_tpl = labels_sorted[0] if labels_sorted else "Handmade with Love {{e}}"
    # 标签模板都避开时，追加不同主体元素以区分
    label_text = label_tpl.replace("{e}", e1)
    if label_text.lower() in avoid_label_set:
        label_text = f"{label_text} · {e2}"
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
        composition=composition,
        paper=paper,
        typography=typography,
        label_text=label_text,
        prompt=f"{title}: {shape_prompt(job.get('shape'))} sticker design with {e1}, {e2}, {subject}, {composition}, {paper}",
    )
