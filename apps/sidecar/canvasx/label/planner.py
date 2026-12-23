"""标贴套图 · 规划与质检（变体规划 / 场景匹配 / 视觉 QA），全部带规则兜底。"""
from __future__ import annotations

import json
import logging
from typing import Any

from ..gateway import Capability, GatewayRequest, UnifiedGateway, record_usage
from . import media, parser, prompts
from .models import DesignVariant, SceneSpec

logger = logging.getLogger(__name__)


def _bindings() -> dict[str, str]:
    from ..api.routes import _bindings
    return _bindings()


def _guide(job: dict[str, Any]) -> dict[str, Any]:
    raw = job.get("scene_guide")
    if isinstance(raw, dict):
        return raw
    val = job.get("scene_guide_json")
    if isinstance(val, str) and val.strip():
        try:
            got = json.loads(val)
            return got if isinstance(got, dict) else {}
        except Exception:
            return {}
    return {}


def _has_scene_request(job: dict[str, Any]) -> bool:
    return bool(str(job.get("scene_prompt") or "").strip() or str(job.get("apply_scene") or "").strip())


async def plan_scene_guidance(job: dict[str, Any], st, user_sub: str) -> dict[str, Any]:
    """后台静默理解用户填写的场景 / 应用载体（调用对话模型，不展示中间结果）。

    返回可执行场景指南；未填写场景需求 / 未绑定对话模型 / 调用失败均返回 {}，由原始输入兜底。
    """
    if not _has_scene_request(job):
        return {}
    chat = (_bindings().get("chat") or "").strip()
    if not chat:
        return {}
    prompt = prompts.build_scene_request_prompt(job, {}, job.get("style_summary") or "")
    messages = [
        {"role": "system", "content": "你是电商场景策划助手，只输出严格 JSON，不要输出解释或寒暄。"},
        {"role": "user", "content": prompt},
    ]
    try:
        res = await UnifiedGateway(st.s).invoke(
            GatewayRequest(capability=Capability.CHAT, model=chat, messages=messages),
            st.ctx(),
        )
        if not res.ok:
            return {}
        try:
            record_usage(user_sub=user_sub, task_id=job["id"], item_id=None, model=chat,
                         cap=Capability.CHAT, u=res.usage, mode=st.mode)
        except Exception:
            pass
        guide = parser.parse_scene_guide(str(res.data or ""))
        logger.info("label scene guidance prepared job=%s keys=%s", job.get("id"), list(guide.keys()))
        return guide
    except Exception as exc:
        logger.warning("label scene guidance fallback: %s", exc)
        return {}


async def analyze_reference(st, job_id: str, user_sub: str, ref_ids: list[str]) -> str:
    """参考图风格摘要：绑定视觉模型时看图描述，否则给数量占位。"""
    ids = [i for i in ref_ids if i][:4]
    if not ids:
        return "无参考图（按主题与西式审美原创设计）"
    vision = (_bindings().get("vision") or "").strip()
    fallback = f"用户提供了 {len(ids)} 张标贴参考图（未解析画面内容，请保持同类不干胶标贴的西式印刷风格）"
    if not vision:
        return fallback
    images: list[str] = []
    for aid in ids[:2]:
        got = media.load_asset_bytes(aid)
        if not got:
            continue
        raw, mime = got
        images.append(media.make_model_data_url(raw, mime, max_side=768, max_kb=500))
    if not images:
        return fallback
    prompt = (
        "请用中文简洁描述这张不干胶标贴参考图的视觉风格，控制在 120 字内，包含："
        "形状、纸张/材质、主色、构图、字体风格、主体元素、整体审美气质。不要输出其他内容。"
    )
    messages = [{
        "role": "user",
        "content": [
            {"type": "text", "text": prompt},
            *[{"type": "image_url", "image_url": {"url": u}} for u in images],
        ],
    }]
    try:
        res = await UnifiedGateway(st.s).invoke(
            GatewayRequest(capability=Capability.CHAT, model=vision, messages=messages),
            st.ctx(),
        )
        if res.ok:
            try:
                record_usage(user_sub=user_sub, task_id=job_id, item_id=None, model=vision,
                             cap=Capability.CHAT, u=res.usage, mode=st.mode)
            except Exception:
                pass
            text = str(res.data or "").strip().replace("\n", " ")[:400]
            if text:
                return text
    except Exception as exc:
        logger.debug("label reference analyze failed: %s", exc)
    return fallback


def _avoid_text(avoid: dict[str, Any] | None) -> str:
    if not avoid:
        return "无"
    titles = [str(x) for x in (avoid.get("titles") or []) if str(x).strip()]
    elements = [str(x) for x in (avoid.get("elements") or []) if str(x).strip()]
    comps = [str(x) for x in (avoid.get("compositions") or []) if str(x).strip()]
    parts = []
    if titles:
        parts.append("已用款名：" + "、".join(titles[:20]))
    if elements:
        parts.append("已用主体元素：" + "、".join(elements[:30]))
    if comps:
        parts.append("已用构图：" + "、".join(comps[:10]))
    return "；".join(parts) or "无"


async def plan_variants(job: dict[str, Any], st, user_sub: str,
                        avoid: dict[str, Any] | None = None) -> list[DesignVariant]:
    """N 款变体规划：优先 Chat，解析失败/未绑定则规则兜底，并保证数量与差异化。"""
    count = max(1, min(100, int(job.get("design_count") or 10)))
    style_summary = job.get("style_summary") or ""
    chat = (_bindings().get("chat") or "").strip()
    variants: list[DesignVariant] = []
    if chat:
        prompt = prompts.build_variant_planner_prompt(job, style_summary, _avoid_text(avoid))
        messages = [
            {"role": "system", "content": "你只输出严格 JSON，不要输出解释或寒暄。"},
            {"role": "user", "content": prompt},
        ]
        try:
            res = await UnifiedGateway(st.s).invoke(
                GatewayRequest(capability=Capability.CHAT, model=chat, messages=messages),
                st.ctx(),
            )
            if res.ok:
                try:
                    record_usage(user_sub=user_sub, task_id=job["id"], item_id=None, model=chat,
                                 cap=Capability.CHAT, u=res.usage, mode=st.mode)
                except Exception:
                    pass
                _, variants = parser.parse_variant_plan(str(res.data or ""), count)
                if variants:
                    logger.info("label variants planned by chat: %d", len(variants))
        except Exception as exc:
            logger.warning("label variant planner fallback: %s", exc)

    # 补齐/兜底：保证数量、标题与元素不重复堆积
    avoid_titles_base = set((avoid or {}).get("titles") or [])
    used_titles = {v.title for v in variants}
    used_elements = [e for v in variants for e in v.subject_elements]
    if not used_elements:
        used_elements = list((avoid or {}).get("elements") or [])
    if len(variants) < count:
        for i in range(len(variants), count):
            fb = prompts.fallback_variant(
                job, i + 1, avoid_titles=list(used_titles | avoid_titles_base),
                avoid_elements=used_elements[-4:],
            )
            variants.append(fb)
            used_titles.add(fb.title)
            used_elements.extend(fb.subject_elements)

    variants = variants[:count]
    for i, v in enumerate(variants):
        v.index = i + 1
        if not v.subject_elements:
            v.subject_elements = prompts.fallback_variant(job, i + 1).subject_elements
        if not v.label_text:
            v.label_text = prompts.fallback_variant(job, i + 1).label_text
    return variants


def _custom_scene(job: dict[str, Any]) -> SceneSpec | None:
    """按用户填写的场景 / 应用载体生成首选的指定场景（不满意可单张重绘）。"""
    scene_req = str(job.get("scene_prompt") or "").strip()
    apply_req = str(job.get("apply_scene") or "").strip()
    if not scene_req and not apply_req:
        return None
    g = _guide(job)
    direction = str(g.get("scene_direction") or "").strip()
    carrier_hint = str(g.get("carrier_hint") or "").strip()
    scene_desc = scene_req or direction or "真实生活化电商场景"
    if direction and direction not in scene_desc:
        scene_desc = f"{scene_desc}；{direction}"[:240]
    carrier = apply_req or carrier_hint or "与标贴主题匹配的载体产品"
    placement = carrier_hint if (carrier_hint and apply_req and carrier_hint not in carrier) else ""
    if not placement:
        placement = f"标贴贴在{carrier}的醒目正面，贴合材质曲面与透视，不悬浮不扭曲"
    props = g.get("props") if isinstance(g.get("props"), list) else []
    lighting = str(g.get("lighting") or "自然柔和光，突出产品质感与标贴细节")
    camera = str(g.get("camera") or "50mm 生活化视角，主体产品占画面 65%")
    name = (apply_req or direction or scene_req or "指定场景")[:60]
    return SceneSpec(
        key="user_scene",
        name=name,
        scene=scene_desc[:240],
        product=carrier[:180],
        placement=placement[:200],
        props=[str(x)[:60] for x in props[:8]],
        lighting=lighting[:120],
        camera=camera[:180],
        palette=[],
        reason="按用户指定的场景与应用载体优先安排",
    )


def _fallback_scene_pool(job: dict[str, Any], count: int, custom: SceneSpec | None) -> list[SceneSpec]:
    """无 Chat / 规划不足时的场景兜底：优先用户指定场景，其次品类预设，超过预设数量时按变体扩展。"""
    rows = prompts.scene_presets(job.get("category") or "other")
    base = parser.parse_scene_presets(rows, max(1, min(len(rows), count))) if rows else []
    out: list[SceneSpec] = []
    if custom is not None:
        out.append(custom)
    for sc in base:
        if len(out) >= count:
            break
        if custom is not None and (sc.key == custom.key or sc.name == custom.name):
            continue
        out.append(sc)
    if not base and custom is None:
        base = [SceneSpec(key="studio_desk", name="桌面陈列", scene="干净明亮桌面，柔和自然光",
                          product="贴有标贴的日常载体产品", placement="标贴贴在正面醒目位置",
                          props=["浅色托盘", "绿植"], lighting="柔和侧光", camera="50mm 平视")]
    suffixes = ["近景", "俯拍", "窗边光", "细节特写", "收纳视角"]
    round_n = 2
    while len(out) < count and base:
        for sc in base:
            if len(out) >= count:
                break
            suffix = suffixes[(round_n - 2) % len(suffixes)] if round_n <= 6 else f"变体{round_n}"
            variant = sc.model_copy(deep=True)
            variant.key = f"{sc.key}_v{round_n}"[:40]
            variant.name = f"{sc.name} · {suffix}"[:60]
            if not variant.reason:
                variant.reason = "品类场景扩展变体"
            out.append(variant)
        round_n += 1
    return out[:count]


async def plan_scenes(job: dict[str, Any], design: dict[str, Any], st, user_sub: str) -> list[SceneSpec]:
    """为单款标贴规划 N 个场景（3–10 预设或自定义 1–30）；优先满足用户指定场景与载体。"""
    scene_count = max(1, min(30, int(job.get("scene_count") or 5)))
    spec = design.get("spec") or {}
    custom = _custom_scene(job)
    fallback = _fallback_scene_pool(job, scene_count, custom)
    chat = (_bindings().get("chat") or "").strip()
    scenes: list[SceneSpec] = []
    if chat:
        prompt = prompts.build_scene_planner_prompt(job, spec)
        messages = [
            {"role": "system", "content": "你只输出严格 JSON，不要输出解释或寒暄。"},
            {"role": "user", "content": prompt},
        ]
        try:
            res = await UnifiedGateway(st.s).invoke(
                GatewayRequest(capability=Capability.CHAT, model=chat, messages=messages),
                st.ctx(),
            )
            if res.ok:
                try:
                    record_usage(user_sub=user_sub, task_id=job["id"], item_id=design["id"], model=chat,
                                 cap=Capability.CHAT, u=res.usage, mode=st.mode)
                except Exception:
                    pass
                scenes = parser.parse_scene_plan(str(res.data or ""), scene_count)
        except Exception as exc:
            logger.warning("label scene planner fallback: %s", exc)

    # 去重 + 用户指定场景优先 + 补齐
    out: list[SceneSpec] = []
    seen: set[str] = set()
    seen_names: set[str] = set()
    if custom is not None:
        out.append(custom)
        seen.add(custom.key)
        seen_names.add(custom.name)
    for sc in scenes:
        if sc.key in seen or sc.name in seen_names:
            continue
        seen.add(sc.key)
        seen_names.add(sc.name)
        out.append(sc)
        if len(out) >= scene_count:
            break
    for sc in fallback:
        if len(out) >= scene_count:
            break
        if sc.key in seen or sc.name in seen_names:
            continue
        seen.add(sc.key)
        seen_names.add(sc.name)
        out.append(sc)
    return out[:scene_count]


async def qa_scene(master_asset_id: str, scene_asset_id: str, st, job_id: str,
                   item_id: str, user_sub: str) -> dict[str, Any] | None:
    """视觉质检（仅绑定 vision 时）；返回 qa dict 或 None（跳过）。"""
    vision = (_bindings().get("vision") or "").strip()
    if not vision:
        return None
    got_m = media.load_asset_bytes(master_asset_id)
    got_s = media.load_asset_bytes(scene_asset_id)
    if not got_m or not got_s:
        return None
    m_url = media.make_model_data_url(got_m[0], got_m[1], max_side=640, max_kb=400)
    s_url = media.make_model_data_url(got_s[0], got_s[1], max_side=768, max_kb=500)
    prompt = prompts.build_qa_prompt()
    messages = [{
        "role": "user",
        "content": [
            {"type": "text", "text": prompt},
            {"type": "image_url", "image_url": {"url": m_url}},
            {"type": "image_url", "image_url": {"url": s_url}},
        ],
    }]
    try:
        res = await UnifiedGateway(st.s).invoke(
            GatewayRequest(capability=Capability.CHAT, model=vision, messages=messages),
            st.ctx(),
        )
        if not res.ok:
            return None
        try:
            record_usage(user_sub=user_sub, task_id=job_id, item_id=item_id, model=vision,
                         cap=Capability.CHAT, u=res.usage, mode=st.mode)
        except Exception:
            pass
        return parser.parse_qa(str(res.data or ""))
    except Exception as exc:
        logger.debug("label qa skipped: %s", exc)
        return None
