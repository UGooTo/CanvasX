"""标贴套图 · 规划与质检（变体规划 / 场景匹配 / 视觉 QA），全部带规则兜底。"""
from __future__ import annotations

import hashlib
import json
import logging
from typing import Any

from ..gateway import Capability, GatewayRequest, UnifiedGateway, record_usage
from . import cost_policy, media, parser, prompts, store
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
    """参考图风格摘要：1 张拼版图做一次视觉理解并持久化缓存（同参考图跨任务零算力复用）。"""
    ids = [i for i in ref_ids if i][:4]
    if not ids:
        return "无参考图（按主题与西式审美原创设计）"
    vision = (_bindings().get("vision") or "").strip()
    fallback = f"用户提供了 {len(ids)} 张标贴参考图（未解析画面内容，请保持同类不干胶标贴的西式印刷风格）"
    if not vision:
        return fallback
    cache_key = hashlib.sha256(("|".join([vision] + ids)).encode("utf-8")).hexdigest()
    cached = store.get_ref_summary(cache_key)
    if cached:
        logger.info("label reference summary cache hit job=%s", job_id)
        return cached
    # 多参考图先本地拼成 1 张低分辨率拼版，只发 1 张图给视觉模型
    sheet = media.make_reference_sheet(
        ids, max_side=cost_policy.REF_SHEET_MAX_SIDE, max_kb=cost_policy.REF_SHEET_MAX_KB,
    )
    if not sheet:
        return fallback
    prompt = (
        "请用中文简洁描述参考图中的不干胶标贴视觉风格（多图拼版时综合整体风格），120 字内："
        "形状、纸张/材质、主色、构图、字体、主体元素、整体气质。只输出描述。"
    )
    messages = [{
        "role": "user",
        "content": [
            {"type": "text", "text": prompt},
            {"type": "image_url", "image_url": {"url": sheet}},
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
                try:
                    store.save_ref_summary(cache_key, text)
                except Exception:
                    pass
                return text
    except Exception as exc:
        logger.debug("label reference analyze failed: %s", exc)
    return fallback


def _avoid_text(avoid: dict[str, Any] | None) -> str:
    if not avoid:
        return "无"
    parts = []
    for key, label, limit in (
        ("titles", "已用款名", 12),
        ("elements", "已用主体元素", 16),
        ("compositions", "已用构图", 6),
        ("papers", "已用纸张/底色", 6),
        ("typographies", "已用字体", 6),
        ("labels", "已用标贴文字", 8),
    ):
        vals = [str(x).strip() for x in (avoid.get(key) or []) if str(x).strip()]
        if vals:
            parts.append(f"{label}：" + "、".join(vals[:limit]))
    return "；".join(parts) or "无"


def _scene_avoid_text(avoid_scenes: list[dict[str, Any]] | None) -> str:
    if not avoid_scenes:
        return "无"
    names: list[str] = []
    products: list[str] = []
    cameras: list[str] = []
    keys: list[str] = []
    for meta in avoid_scenes:
        if not isinstance(meta, dict):
            continue
        for val, bucket, limit in (
            (meta.get("name") or meta.get("title"), names, 16),
            (meta.get("product"), products, 10),
            (meta.get("camera"), cameras, 8),
            (meta.get("key"), keys, 16),
        ):
            t = str(val or "").strip()
            if t and t not in bucket:
                bucket.append(t[:limit])
    parts = []
    if names:
        parts.append("已用场景名：" + "、".join(names[:16]))
    if keys:
        parts.append("已用场景 key：" + "、".join(keys[:16]))
    if products:
        parts.append("已用载体产品：" + "、".join(products[:10]))
    if cameras:
        parts.append("已用镜头构图：" + "、".join(cameras[:8]))
    return "；".join(parts) or "无"


async def plan_variants(job: dict[str, Any], st, user_sub: str,
                        avoid: dict[str, Any] | None = None) -> list[DesignVariant]:
    """N 款变体规划：优先 Chat，解析失败/未绑定则规则兜底，并保证数量与差异化。"""
    count = max(1, min(100, int(job.get("design_count") or 1)))
    style_summary = job.get("style_summary") or ""
    chat = (_bindings().get("chat") or "").strip()
    variants: list[DesignVariant] = []
    # 省算力：单款无需对话规划，直接用确定性变体（保留历史记忆避开）
    if chat and count > 1:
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
    used_comps = list((avoid or {}).get("compositions") or []) + [v.composition for v in variants if v.composition]
    used_papers = list((avoid or {}).get("papers") or []) + [v.paper for v in variants if v.paper]
    used_typos = list((avoid or {}).get("typographies") or []) + [v.typography for v in variants if v.typography]
    used_labels = list((avoid or {}).get("labels") or []) + [v.label_text for v in variants if v.label_text]
    if len(variants) < count:
        for i in range(len(variants), count):
            fb = prompts.fallback_variant(
                job, i + 1, avoid_titles=list(used_titles | avoid_titles_base),
                avoid_elements=used_elements[-4:],
                avoid_compositions=used_comps[-6:],
                avoid_papers=used_papers[-6:],
                avoid_typographies=used_typos[-6:],
                avoid_labels=used_labels[-12:],
            )
            variants.append(fb)
            used_titles.add(fb.title)
            used_elements.extend(fb.subject_elements)
            used_comps.append(fb.composition)
            used_papers.append(fb.paper)
            used_typos.append(fb.typography)
            used_labels.append(fb.label_text)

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


def _fallback_scene_pool(job: dict[str, Any], count: int, custom: SceneSpec | None,
                         recent_keys: set[str] | None = None,
                         recent_names: set[str] | None = None) -> list[SceneSpec]:
    """无 Chat / 规划不足时的场景兜底：优先用户指定场景，其次未用过的品类预设，超过预设数量时按视角变体扩展。"""
    recent_keys = recent_keys or set()
    recent_names = recent_names or set()
    rows = prompts.scene_presets(job.get("category") or "other")
    base = parser.parse_scene_presets(rows, max(1, min(len(rows), count))) if rows else []
    if not base and custom is None:
        base = [SceneSpec(key="studio_desk", name="桌面陈列", scene="干净明亮桌面，柔和自然光",
                          product="贴有标贴的日常载体产品", placement="标贴贴在正面醒目位置",
                          props=["浅色托盘", "绿植"], lighting="柔和侧光", camera="50mm 平视")]
    # 记忆去重：优先选择近期未使用过的预设；使用过的预设降级为「新视角」变体
    unused = [sc for sc in base if sc.key not in recent_keys and sc.name not in recent_names]
    used = [sc for sc in base if sc.key in recent_keys or sc.name in recent_names]
    base = unused + used
    out: list[SceneSpec] = []
    if custom is not None:
        out.append(custom)
    suffixes = ["近景", "俯拍", "窗边光", "细节特写", "收纳视角", "手持互动", "晨光", "暖调"]
    for sc in base:
        if len(out) >= count:
            break
        if custom is not None and (sc.key == custom.key or sc.name == custom.name):
            continue
        need_var = sc.key in recent_keys or sc.name in recent_names
        if need_var:
            variant = sc.model_copy(deep=True)
            suffix = suffixes[len(out) % len(suffixes)]
            variant.key = f"{sc.key}_new{len(out)}"[:40]
            variant.name = f"{sc.name} · {suffix}"[:60]
            variant.camera = f"{variant.camera}，{suffix}构图与不同道具"[:180]
            variant.scene = f"{variant.scene}，{suffix}视角，更换道具与陈列方式"[:240]
            out.append(variant)
        else:
            out.append(sc)
    round_n = 2
    while len(out) < count and base:
        for sc in base:
            if len(out) >= count:
                break
            suffix = suffixes[(round_n - 2 + len(out)) % len(suffixes)] if round_n <= 9 else f"变体{round_n}"
            variant = sc.model_copy(deep=True)
            variant.key = f"{sc.key}_v{round_n}_{len(out)}"[:40]
            variant.name = f"{sc.name} · {suffix}"[:60]
            variant.camera = f"{variant.camera}，{suffix}构图"[:180]
            variant.scene = f"{variant.scene}，{suffix}视角"[:240]
            if not variant.reason:
                variant.reason = "品类场景扩展变体"
            out.append(variant)
        round_n += 1
    return out[:count]


async def plan_scenes(job: dict[str, Any], design: dict[str, Any], st, user_sub: str,
                      avoid_scenes: list[dict[str, Any]] | None = None,
                      count: int | None = None) -> list[SceneSpec]:
    """为单款标贴规划 N 个场景（3–10 预设或自定义 1–30）；优先满足用户指定场景与载体，并避开往期场景记忆。"""
    raw_count = count if count is not None else int(job.get("scene_count") or 5)
    scene_count = max(0, min(30, raw_count))
    if scene_count == 0:
        return []
    spec = design.get("spec") or {}
    custom = _custom_scene(job)
    recent_keys = {str(m.get("key") or "").strip() for m in (avoid_scenes or []) if isinstance(m, dict) and m.get("key")}
    recent_names = {str(m.get("name") or m.get("title") or "").strip() for m in (avoid_scenes or []) if isinstance(m, dict)}
    fallback = _fallback_scene_pool(job, scene_count, custom, recent_keys, recent_names)
    chat = (_bindings().get("chat") or "").strip()
    scenes: list[SceneSpec] = []
    if chat:
        prompt = prompts.build_scene_planner_prompt(job, spec, _scene_avoid_text(avoid_scenes))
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
        # 跨任务记忆：跳过近期已生成过的同名/同 key 场景，由兜底池补足差异化变体
        if sc.key in recent_keys or sc.name in recent_names:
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
    m_url = media.make_model_data_url(
        got_m[0], got_m[1], max_side=cost_policy.QA_MASTER_MAX_SIDE, max_kb=cost_policy.QA_MASTER_MAX_KB)
    s_url = media.make_model_data_url(
        got_s[0], got_s[1], max_side=cost_policy.QA_SCENE_MAX_SIDE, max_kb=cost_policy.QA_SCENE_MAX_KB)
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
