"""能力路由 + 适配器实现 + 统一网关门面。

端点族归并规则（依据 api.ugooto-ai.com/v1/models 实测）：
  openai / openai-response / gemini / anthropic  → chat       → /chat/completions
  image-generation / dall-e-3 / images-generations /
    OpenAI image edit / openai-绘图 / openai-编辑 → image_sync  → /images/generations|edits
  MJ imagine / MJ action / MJ blend …             → image_async → 提交 + 轮询
  各类 video / Vidu / Wan / Kling / hailuo …      → video_async → 提交 + 轮询
  TTS / Speech / Suno …                           → audio       → 提交 + 轮询
  Embedding / rerank                              → embedding
"""
from __future__ import annotations

import json
from typing import Any

import httpx

from ..config import Settings, get_settings
from ..db import db, fetchall, now
from .base import (
    Capability, GatewayContext, GatewayRequest, GatewayResult, ModelAdapter,
    ModelSpec, Usage,
)

_CHAT_EP = {"openai", "openai-response", "gemini", "anthropic", "typesafe-systemone", "jev", "realtime"}
_IMAGE_SYNC_EP = {
    "image-generation", "OpenAI image edit", "dall-e-3", "images-generations",
    "openai-绘图", "openai-编辑", "image edit", "Image template", "MJ image upload",
}
_IMAGE_ASYNC_EP = {"MJ imagine", "MJ action", "MJ blend", "MJ modal", "MJ describe", "MJ upscale", "MJ variation"}
_VIDEO_EP_HINT = ("video", "Video", "hailuo", "Wan", "Vidu", "Kling", "omni-video", "aigc-video", "lip-sync", "Lip-sync")
_AUDIO_EP_HINT = ("speech", "Speech", "tts", "TTS", "Suno", "sound", "Sound", "music")
_EMBED_EP = {"Embedding", "rerank", "Image recognition"}


def capability_from_endpoints(model_type: str, endpoints: list[str]) -> Capability:
    eps = set(endpoints or [])
    if eps & _IMAGE_SYNC_EP or (model_type == "图像" and not eps & _IMAGE_ASYNC_EP):
        return Capability.IMAGE_SYNC
    if eps & _IMAGE_ASYNC_EP:
        return Capability.IMAGE_ASYNC
    if eps & _EMBED_EP or model_type == "检索":
        return Capability.EMBEDDING
    if any(any(h in e for h in _VIDEO_EP_HINT) for e in eps) or model_type == "音视频":
        return Capability.VIDEO_ASYNC
    if any(any(h in e for h in _AUDIO_EP_HINT) for e in eps):
        return Capability.AUDIO
    if eps & _CHAT_EP or model_type in ("对话", "chat", "文本"):
        return Capability.CHAT
    return Capability.UNKNOWN


class OpenAIChatAdapter(ModelAdapter):
    name = "openai-chat"
    capability = Capability.CHAT

    def supports(self, spec: ModelSpec) -> bool:
        return spec.capability == Capability.CHAT

    async def invoke(self, req: GatewayRequest, ctx: GatewayContext) -> GatewayResult:
        messages = req.messages or [{"role": "user", "content": req.prompt}]
        body: dict[str, Any] = {"model": req.model, "messages": messages, "stream": bool(req.stream)}
        body.update({k: v for k, v in req.params.items() if v is not None})
        try:
            async with ctx.client() as client:
                r = await client.post(ctx.url("chat/completions"), json=body)
                data = r.json()
                if r.status_code >= 400:
                    return GatewayResult(False, error=str(data.get("error", data))[:500], raw=data)
                choice = (data.get("choices") or [{}])[0]
                text = (choice.get("message") or {}).get("content", "")
                u = data.get("usage") or {}
                return GatewayResult(
                    True, data=text, raw=data,
                    usage=Usage(int(u.get("prompt_tokens", 0)), int(u.get("completion_tokens", 0)), raw=u),
                )
        except Exception as exc:
            return GatewayResult(False, error=f"{type(exc).__name__}: {exc}")


class OpenAIImageAdapter(ModelAdapter):
    name = "openai-image"
    capability = Capability.IMAGE_SYNC

    def supports(self, spec: ModelSpec) -> bool:
        return spec.capability == Capability.IMAGE_SYNC

    async def invoke(self, req: GatewayRequest, ctx: GatewayContext) -> GatewayResult:
        p = req.params
        body: dict[str, Any] = {
            "model": req.model,
            "prompt": req.prompt,
            "n": int(p.get("n", 1)),
            "size": p.get("size", "1024x1024"),
            "response_format": p.get("response_format", "url"),
        }
        for k in ("quality", "style", "seed", "extra_body"):
            if k in p:
                body[k] = p[k]
        try:
            async with ctx.client() as client:
                r = await client.post(ctx.url("images/generations"), json=body)
                data = r.json()
                if r.status_code >= 400:
                    return GatewayResult(False, error=str(data.get("error", data))[:500], raw=data)
                items = data.get("data") or []
                u = data.get("usage") or {}
                return GatewayResult(
                    True, data=items, raw=data,
                    usage=Usage(images=len(items), raw=u),
                )
        except Exception as exc:
            return GatewayResult(False, error=f"{type(exc).__name__}: {exc}")


class AsyncGenerationAdapter(ModelAdapter):
    """MJ / 视频 / 音频异步任务：提交-轮询骨架。

    上游协议族各异，生产按族细化 submit/poll 路径；此处统一约定
    「提交返回 task_id → 轮询 /v1/tasks/{id}」，保证上层状态机一致。
    """
    name = "async-task"
    capability = Capability.IMAGE_ASYNC

    def supports(self, spec: ModelSpec) -> bool:
        return spec.capability in (
            Capability.IMAGE_ASYNC, Capability.VIDEO_ASYNC, Capability.AUDIO, Capability.EMBEDDING
        )

    async def invoke(self, req: GatewayRequest, ctx: GatewayContext) -> GatewayResult:
        body = {"model": req.model, "prompt": req.prompt, "params": req.params}
        try:
            async with ctx.client() as client:
                r = await client.post(ctx.url("tasks"), json=body)
                data = r.json()
                if r.status_code >= 400:
                    return GatewayResult(False, error=str(data.get("error", data))[:500], raw=data)
                return GatewayResult(True, data=data, raw=data, usage=Usage(raw=data.get("usage") or {}))
        except Exception as exc:
            return GatewayResult(False, error=f"{type(exc).__name__}: {exc}")


ADAPTERS: tuple[ModelAdapter, ...] = (
    OpenAIChatAdapter(), OpenAIImageAdapter(), AsyncGenerationAdapter(),
)


def select_adapter(spec: ModelSpec) -> ModelAdapter | None:
    return next((a for a in ADAPTERS if a.supports(spec)), None)


class UnifiedGateway:
    """业务唯一的模型入口。"""

    def __init__(self, settings: Settings | None = None):
        self.s = settings or get_settings()

    async def list_models(self, ctx: GatewayContext, refresh: bool = True) -> list[dict]:
        if refresh:
            async with ctx.client() as client:
                r = await client.get(ctx.url("models"))
                r.raise_for_status()
                raw = r.json().get("data") or []
            specs = []
            for m in raw:
                eps = tuple(m.get("supported_endpoint_types") or [])
                cap = capability_from_endpoints(m.get("model_type", ""), list(eps))
                spec = ModelSpec(m.get("id", ""), m.get("model_type", ""), eps, cap,
                                 m.get("description", ""))
                specs.append(spec)
            t = now()
            with db() as c:
                for sp in specs:
                    c.execute(
                        "INSERT INTO model_catalog"
                        "(provider_id,model_id,model_type,capability,endpoint_types,description,cached_at) "
                        "VALUES(?,?,?,?,?,?,?) ON CONFLICT(provider_id,model_id) DO UPDATE SET "
                        "model_type=excluded.model_type,capability=excluded.capability,"
                        "endpoint_types=excluded.endpoint_types,description=excluded.description,"
                        "cached_at=excluded.cached_at",
                        ("platform", sp.model_id, sp.model_type, sp.capability.value,
                         json.dumps(list(sp.endpoint_types), ensure_ascii=False), sp.description, t),
                    )
            return [
                dict(model_id=sp.model_id, model_type=sp.model_type, capability=sp.capability.value,
                     endpoints=list(sp.endpoint_types), description=sp.description)
                for sp in specs
            ]
        rows = fetchall(
            "SELECT model_id,model_type,capability,endpoint_types,description FROM model_catalog"
        )
        return [dict(model_id=r["model_id"], model_type=r["model_type"],
                     capability=r["capability"],
                     endpoints=json.loads(r["endpoint_types"] or "[]"),
                     description=r["description"]) for r in rows]

    def spec(self, model_id: str) -> ModelSpec:
        from ..db import fetchone
        r = fetchone("SELECT * FROM model_catalog WHERE provider_id='platform' AND model_id=?", (model_id,))
        if not r:
            return ModelSpec(model_id, capability=Capability.CHAT)
        import json
        return ModelSpec(
            model_id=r["model_id"], model_type=r["model_type"],
            endpoint_types=tuple(json.loads(r["endpoint_types"] or "[]")),
            capability=Capability(r["capability"]), description=r["description"],
        )

    async def invoke(self, req: GatewayRequest, ctx: GatewayContext) -> GatewayResult:
        adapter = select_adapter(self.spec(req.model))
        if adapter is None:
            return GatewayResult(False, error=f"模型 {req.model} 无可用适配器")
        return await adapter.invoke(req, ctx)
