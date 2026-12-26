"""对话批量任务 · 贴纸图定制模块（复用 label 编排/存储/导出）。"""
from __future__ import annotations

import asyncio
import os
from pathlib import Path
from typing import Any

from ...db import fetchone
from ...label import exporter, orchestrator, prompts
from ...label import store as label_store
from ...label.constants import (DEFAULT_FIG3_SPEC, DEFAULT_FIG4_SPEC, IMAGE_SIZE,
                                DESIGN_CENTER_CROP_RATIO)  # noqa: F401
from ...label.models import (
    Language,
)
from ..base import BatchError, ChatBatchModule, ItemResult, ModuleInfo, RunItemCtx, default_download_dir, register_module
from ..parser import parse_topics

_INFO = ModuleInfo(
    id="label",
    name="贴纸图定制",
    desc="设计稿变体 → 模糊背景主图 + 图3/图4 规格标注 + 场景套图",
    icon="sticker",
)

_SHAPES = {"round", "square"}
_LANGS = {"en", "zh", "bilingual"}
_SEARCH_HISTORY_PLACEHOLDER = ""


def _as_int(value: Any, default: int, lo: int, hi: int, label: str) -> int:
    if value is None or value == "":
        return default
    try:
        n = int(value)
    except Exception:
        raise BatchError(f"{label}必须是整数") from None
    if n < lo or n > hi:
        raise BatchError(f"{label}需在 {lo}–{hi} 之间（当前 {n}）")
    return n


def _clean_text(value: Any, limit: int, label: str, default: str = "") -> str:
    if value is None:
        return default
    if not isinstance(value, (str, int, float)):
        raise BatchError(f"{label}格式不正确")
    s = str(value).strip()
    if len(s) > limit:
        raise BatchError(f"{label}不能超过 {limit} 字")
    return s


def _clean_tokens(value: Any, limit: int, item_limit: int, label: str) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise BatchError(f"{label}格式不正确")
    out: list[str] = []
    for raw in value:
        token = str(raw or "").strip()[:item_limit]
        if token and token not in out:
            out.append(token)
    if len(out) > limit:
        raise BatchError(f"{label}最多 {limit} 个")
    return out


def _category_ids() -> set[str]:
    return set(prompts.categories().keys())


def primary_category(categories: list[str]) -> str:
    ids = _category_ids()
    return next((t for t in categories if t in ids), "other")


class LabelBatchModule:
    info = _INFO

    def default_draft(self, st: Any, user_sub: str) -> dict[str, Any]:
        meta = prompts.meta_payload({})
        defaults = meta.get("defaults") or {}
        return {
            "designCount": 1,
            "sceneCount": 5,
            "scenePrompt": "",
            "applyScene": "",
            "fig3Spec": defaults.get("fig3Spec") or DEFAULT_FIG3_SPEC,
            "fig4Spec": defaults.get("fig4Spec") or DEFAULT_FIG4_SPEC,
            "categories": ["other"],
            "motifs": [str(m.get("id")) for m in (meta.get("motifs") or []) if m.get("id")][:10],
            "shape": "round",
            "language": "en",
            "promptExtra": "",
            "outputDir": default_download_dir(),
            "concurrency": 1,
            "referenceAssetIds": [],
        }

    def public_meta(self, st: Any) -> dict[str, Any]:
        meta = prompts.meta_payload({})
        return {
            "categories": meta.get("categories") or [],
            "motifs": meta.get("motifs") or [],
            "shapes": meta.get("shapes") or [],
            "languages": meta.get("languages") or [],
            "limits": {
                "designCount": {"min": 1, "max": 3, "presets": [1, 2, 3]},
                "sceneCount": {"min": 0, "max": 30, "presets": [3, 4, 5, 6, 7, 8, 9, 10]},
                "concurrency": {"min": 1, "max": 3, "presets": [1, 2, 3]},
            },
            "defaultOutputDir": default_download_dir(),
            "note": "场景图数量填 0 = 仅批量生成贴纸头图（不生成场景图，场景相关参数不生效）；1–30 时生效张数 = max(2, 场景数)，图3/图4 为必备规格标注图且最先完成、主图/图3/图4 均自动生成",
        }

    def validate_draft(self, draft: dict[str, Any], *, require_output: bool) -> dict[str, Any]:
        d = draft if isinstance(draft, dict) else {}
        defaults = self.default_draft(None, "")
        out: dict[str, Any] = {}
        out["designCount"] = _as_int(d.get("designCount"), int(defaults["designCount"]), 1, 3, "每主题设计稿数量")
        out["sceneCount"] = _as_int(d.get("sceneCount"), int(defaults["sceneCount"]), 0, 30, "场景图数量")
        out["scenePrompt"] = _clean_text(d.get("scenePrompt"), 300, "适用场景")
        out["applyScene"] = _clean_text(d.get("applyScene"), 300, "应用物料 / 材质 / 材料")
        out["fig3Spec"] = _clean_text(d.get("fig3Spec"), 160, "图3规格尺寸", DEFAULT_FIG3_SPEC) or DEFAULT_FIG3_SPEC
        out["fig4Spec"] = _clean_text(d.get("fig4Spec"), 160, "图4规格尺寸", DEFAULT_FIG4_SPEC) or DEFAULT_FIG4_SPEC
        cats = _clean_tokens(d.get("categories"), 12, 40, "目标品类")
        out["categories"] = cats or ["other"]
        out["motifs"] = _clean_tokens(d.get("motifs"), 24, 60, "装饰元素")
        shape = str(d.get("shape") or "round").strip().lower()
        if shape not in _SHAPES:
            raise BatchError("贴纸形状仅支持圆形（round）或方形（square）")
        out["shape"] = shape
        lang = str(d.get("language") or "en").strip().lower()
        if lang not in _LANGS:
            raise BatchError("语言仅支持 en / zh / bilingual")
        out["language"] = lang
        out["promptExtra"] = _clean_text(d.get("promptExtra"), 2000, "补充要求")
        out["concurrency"] = _as_int(d.get("concurrency"), 1, 1, 3, "同时处理主题数")
        refs = _clean_tokens(d.get("referenceAssetIds"), 4, 64, "参考图")
        for aid in refs:
            if not fetchone("SELECT id FROM assets WHERE id=?", (aid,)):
                raise BatchError(f"参考图不存在：{aid}")
        out["referenceAssetIds"] = refs
        out_dir = _clean_text(d.get("outputDir"), 500, "保存文件夹")
        if out_dir and "\x00" in out_dir:
            raise BatchError("保存文件夹路径不合法")
        if out_dir:
            try:
                p = Path(os.path.expandvars(os.path.expanduser(out_dir)))
            except Exception:
                raise BatchError("保存文件夹路径不合法") from None
            if not p.is_absolute():
                raise BatchError("保存文件夹必须是绝对路径（或用卡片按钮选择）")
            out_dir = str(p)
        if require_output and not out_dir:
            raise BatchError("请先选择保存文件夹（默认可用本机「下载」文件夹）")
        out["outputDir"] = out_dir
        return out

    def parse_topics(self, name: str, raw: bytes) -> list[str]:
        return parse_topics(name, raw)

    async def run_item(self, ctx: RunItemCtx, run: dict[str, Any], item: dict[str, Any],
                       draft: dict[str, Any]) -> ItemResult:
        st = ctx.st
        user_sub = ctx.user_sub
        topic = item["topic"]
        cfg = draft
        try:
            scene_count = int(cfg.get("sceneCount") if cfg.get("sceneCount") is not None else 5)
            job = label_store.create_job(
                user_sub, topic=topic, prompt_extra=cfg.get("promptExtra") or "",
                category=primary_category(cfg.get("categories") or ["other"]),
                categories=cfg.get("categories") or ["other"],
                language=cfg.get("language") or "en", shape=cfg.get("shape") or "round",
                design_count=int(cfg.get("designCount") or 1),
                scene_count=max(0, scene_count),
                output_size=IMAGE_SIZE,
                reference_asset_ids=list(cfg.get("referenceAssetIds") or []),
                motifs=list(cfg.get("motifs") or []),
                fig3_spec=cfg.get("fig3Spec") or DEFAULT_FIG3_SPEC,
                fig4_spec=cfg.get("fig4Spec") or DEFAULT_FIG4_SPEC,
            )
            job_id = job["id"]
            ctx.emit("item_job_created", {"seq": item["seq"], "jobId": job_id})
            from .. import store as chat_store
            chat_store.update_item(item["id"], label_job_id=job_id)
            ctx.emit("item_stage", {"seq": item["seq"], "stage": "design", "jobId": job_id})
            await orchestrator.start_design_task(job_id, st)
            job = label_store.get_job(job_id)
            if not job:
                return ItemResult(ok=False, error="贴纸图任务记录丢失")
            all_designs = label_store.list_designs(job_id)
            ok_designs = [d for d in all_designs if d["status"] == "ok"]
            if job.get("stage") not in ("review", "completed") or not ok_designs:
                detail = next((str(d.get("error") or "").strip() for d in all_designs
                               if d.get("status") == "failed" and d.get("error")), "")
                err = detail or str(job.get("error") or "设计稿生成失败").strip()
                return ItemResult(ok=False, error=(err or "设计稿生成失败")[:500])
            for d in all_designs:
                label_store.update_design(d["id"], selected=(d["status"] == "ok"))
            item_dir = ctx.run_dir / f"{int(item['seq']):03d}_{exporter.safe_part(topic, 30)}"
            if scene_count <= 0:
                # 仅头图模式：不做套图渲染（不生成模糊背景主图副本 / 图3 / 图4 / 场景图），直接导出设计稿头图
                ctx.emit("item_stage", {"seq": item["seq"], "stage": "export", "jobId": job_id,
                                        "headOnly": True})
                fresh = label_store.get_job(job_id) or job
                data = label_store.serialize_job(fresh)
                exported = exporter.export_heads_to_dir(data, item_dir, date=ctx.date)
                return ItemResult(ok=True, images_ok=int(exported["count"]), export_dir=str(item_dir))
            label_store.job_updated(
                job_id, scene_count=scene_count,
                scene_prompt=str(cfg.get("scenePrompt") or ""),
                apply_scene=str(cfg.get("applyScene") or ""),
                fig3_spec=str(cfg.get("fig3Spec") or DEFAULT_FIG3_SPEC),
                fig4_spec=str(cfg.get("fig4Spec") or DEFAULT_FIG4_SPEC),
                scene_guide_json="{}",
            )
            ctx.emit("item_stage", {"seq": item["seq"], "stage": "render", "jobId": job_id})
            await orchestrator.start_render_task(
                job_id, st, [d["id"] for d in ok_designs], reset_existing=True)
            job = label_store.get_job(job_id)
            if not job or job.get("stage") != "completed":
                err = str((job or {}).get("error") or "套图生成失败").strip()
                return ItemResult(ok=False, error=err[:500])
            ok_imgs = [im for im in label_store.list_images(job_id=job_id) if im["status"] == "ok"]
            if not ok_imgs:
                return ItemResult(ok=False, error=str(job.get("error") or "没有成功生成的图片")[:500])
            data = label_store.serialize_job(job)
            exported = exporter.export_job_to_dir(data, item_dir, date=ctx.date)
            return ItemResult(ok=True, images_ok=int(exported["count"]), export_dir=str(item_dir))
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            return ItemResult(ok=False, error=str(exc)[:500] or "生成失败")


register_module(LabelBatchModule())
