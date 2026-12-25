"""贴纸图定制 · 省算力标准（Cost-Aware Standard v1）。

把「少调用、 少传图、少重绘、可复用」固化为贴纸图生成链路的核心策略：
1. 分辨率固定 800×800，参考图直传只保留 1 张低分辨率主参考；
2. 多参考图只在风格分析阶段拼成 1 张拼版做一次视觉理解，并做持久化缓存；
3. 场景母版 data URL 每款只编码一次、低分辨率（512px）复用到所有场景；
4. 级联质检：本地 Pillow 校验始终执行；VLM 质检仅图3 / 图4 文字标注场景触发；
   质检不自动重绘（避免 2 倍生图算力突刺），问题提示由用户决定是否单张重绘；
5. 场景统一理解结果复用（scene_guide 已存在时不再调用对话模型）；
6. 设计数量为 1 时跳过多余的变体规划对话调用；
7. 异步并发默认 3（可用 CANVASX_LABEL_CONCURRENCY 覆盖），Pillow 重处理放线程池。
"""
from __future__ import annotations

import os
from typing import Any

from .constants import IMAGE_REQUEST_SIZE, IMAGE_SIZE, IMAGE_SIDE

# 图像输入预算（按参考图张数与分辨率双限，直接决定图像模型输入 token）
DIRECT_REF_LIMIT = 1              # 设计稿生图只直传 1 张主参考（其余并入风格摘要）
REF_IMAGE_MAX_SIDE = 512          # 主参考压缩边长
REF_IMAGE_MAX_KB = 360
REF_SHEET_MAX_SIDE = 640          # 多参考拼版（仅用于风格分析）
REF_SHEET_MAX_KB = 360
MASTER_REF_MAX_SIDE = 512         # 场景生图输入的母版参考（每款编码一次复用）
MASTER_REF_MAX_KB = 420
QA_MASTER_MAX_SIDE = 384          # 视觉质检输入极限压缩
QA_MASTER_MAX_KB = 220
QA_SCENE_MAX_SIDE = 512
QA_SCENE_MAX_KB = 300

# 省算力智能质检：仅带强制文字标注的图3 / 图4 触发 VLM 质检
QA_SMART_SCENE_INDEXES = (3, 4)

_QA_MODES = {"smart", "all", "off"}


def concurrency() -> int:
    """全局生图并发（I/O 并发不增加总调用量，只缩短总耗时）。"""
    try:
        return max(1, min(6, int(os.getenv("CANVASX_LABEL_CONCURRENCY", "3"))))
    except Exception:
        return 3


def qa_mode() -> str:
    mode = (os.getenv("CANVASX_LABEL_QA_MODE") or "smart").strip().lower()
    return mode if mode in _QA_MODES else "smart"


def qa_decision(scene_index: int, vision_bound: bool, role: str | None = None) -> tuple[bool, str]:
    """返回 (是否调用 VLM 质检, 原因)。本地校验不在此决策内，始终执行。"""
    mode = qa_mode()
    if not vision_bound:
        return False, "未绑定视觉模型，跳过 VLM 质检"
    if mode == "off":
        return False, "省算力模式：已关闭 VLM 质检"
    if mode == "all":
        return True, "全量质检模式"
    if role in ("fig3", "fig4") or (role is None and scene_index in QA_SMART_SCENE_INDEXES):
        return True, "省算力智能质检：图3 / 图4 必备规格标注图含强制文字，启用视觉质检"
    return False, "省算力智能质检：常规场景本地校验通过，跳过 VLM 质检"


def public_policy() -> dict[str, Any]:
    """暴露给前端 / 文档的策略摘要（不包含模型密钥等敏感信息）。"""
    return {
        "version": "v1",
        "imageSize": IMAGE_SIZE,
        "imageRequestSize": IMAGE_REQUEST_SIZE,
        "directRefImages": DIRECT_REF_LIMIT,
        "refImageMaxSide": REF_IMAGE_MAX_SIDE,
        "refSheetMaxSide": REF_SHEET_MAX_SIDE,
        "masterRefMaxSide": MASTER_REF_MAX_SIDE,
        "qaMode": qa_mode(),
        "qaSmartSceneIndexes": list(QA_SMART_SCENE_INDEXES),
        "qaSmartRoles": ["fig3", "fig4"],
        "mandatoryFigImages": True,
        "autoRetryOnQaFail": False,
        "concurrency": concurrency(),
        "reuseSceneGuide": True,
        "singleDesignSkipPlanner": True,
        "highlights": [
            "800×800 成品统一（上游按 1024×1024 请求满足最小面积，本地压回 800×800）",
            "主参考仅直传 1 张 512px；多参考图拼版做一次风格分析并缓存",
            "母版参考每款编码一次复用全部场景，输入 512px 省图像 token",
            "图3 / 图4 必备规格标注图始终生成并最先生成，其余场景数量按所选设置",
            "智能质检：常规场景本地校验免 VLM，仅图3 / 图4 文字标注启用 VLM",
            "质检不自动重绘，问题提示交用户单张重绘，避免算力翻倍",
            "场景理解结果复用、单款跳过变体规划、Pillow 处理走线程池",
        ],
    }


def image_side() -> int:
    return IMAGE_SIDE
