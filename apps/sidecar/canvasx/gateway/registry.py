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


def capability_from_endpoints(model_type: str, endpoints: list[str], category: str = "") -> Capability:
    """根据category、model_type和endpoints确定模型能力分类。
    
    优先使用category字段，与 https://api.ugooto-ai.com/pricing?category=... 保持一致：
    - "图像" → IMAGE_SYNC
    - "对话" → CHAT
    - "音视频" → VIDEO_ASYNC 或 AUDIO（根据端点类型细分）
    
    向后兼容：如果category为空，则使用原来的model_type和endpoints逻辑。
    """
    # 优先使用category字段进行分类
    if category:
        category_lower = category.lower()
        if "图像" in category or "图生" in category or "文生图" in category:
            return Capability.IMAGE_SYNC
        elif "对话" in category or "聊天" in category or "文本" in category:
            return Capability.CHAT
        elif "音视频" in category or "语音" in category or "视频" in category:
            # 根据端点进一步细分音视频类型
            eps = set(endpoints or [])
            if any(any(h in e for h in _VIDEO_EP_HINT) for e in eps):
                return Capability.VIDEO_ASYNC
            if any(any(h in e for h in _AUDIO_EP_HINT) for e in eps):
                return Capability.AUDIO
            # 如果没有匹配的端点类型，默认为VIDEO_ASYNC
            return Capability.VIDEO_ASYNC
    
    # 向后兼容：使用原来的逻辑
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

    async def stream(self, req: GatewayRequest, ctx: GatewayContext):
        """SSE 流式：产出 StreamEvent（delta/done/error）。OpenAI 系中转站统一格式。"""
        from .base import StreamEvent

        messages = req.messages or [{"role": "user", "content": req.prompt}]
        body: dict[str, Any] = {
            "model": req.model, "messages": messages, "stream": True,
            # 让上游在最后一个 chunk 回 usage（OpenAI 系协议，多数中转站兼容）
            "stream_options": {"include_usage": True},
        }
        body.update({k: v for k, v in req.params.items() if v is not None})
        try:
            async with ctx.client() as client:
                async with client.stream("POST", ctx.url("chat/completions"), json=body) as r:
                    if r.status_code >= 400:
                        raw = await r.aread()
                        try:
                            err = json.loads(raw).get("error", raw.decode(errors="replace"))
                        except Exception:
                            err = raw.decode(errors="replace")
                        yield StreamEvent(error=str(err)[:500])
                        return
                    buf = ""
                    async for chunk in r.aiter_text():
                        if not chunk:
                            continue
                        buf += chunk
                        while "\n" in buf:
                            line, buf = buf.split("\n", 1)
                            line = line.strip()
                            if not line or not line.startswith("data:"):
                                continue
                            data = line[5:].strip()
                            if data == "[DONE]":
                                yield StreamEvent(done=True)
                                return
                            try:
                                obj = json.loads(data)
                            except Exception:
                                continue
                            # 最后一个 chunk 通常 choices=[] 且携带 usage，先取 usage 再判 choices
                            u = obj.get("usage")
                            if u:
                                yield StreamEvent(usage=u)
                            choices = obj.get("choices") or []
                            if not choices:
                                continue
                            delta = (choices[0].get("delta") or {}).get("content") or ""
                            if delta:
                                yield StreamEvent(delta=delta)
                    yield StreamEvent(done=True)
        except Exception as exc:
            yield StreamEvent(error=f"{type(exc).__name__}: {exc}")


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
        # 图生图：上游 OpenAI 协议族 images 参数可为 url 数组或 b64_json 数组；
        # data:image/* 与 http(s) 直接透传，裸 base64 包成 b64_json 对象。
        if req.images:
            body["images"] = [
                i if i.startswith(("http://", "https://", "data:"))
                else {"b64_json": i}
                for i in req.images
            ]
        try:
            async with ctx.client() as client:
                r = await client.post(ctx.url("images/generations"), json=body)
                data = r.json()
                if r.status_code >= 400:
                    return GatewayResult(False, error=str(data.get("error", data))[:500], raw=data)
                items = data.get("data") or []
                u = data.get("usage") or {}
                pt = int(u.get("prompt_tokens", u.get("input_tokens", 0)) or 0)
                ct = int(u.get("completion_tokens", u.get("output_tokens", 0)) or 0)
                return GatewayResult(
                    True, data=items, raw=data,
                    usage=Usage(pt, ct, images=len(items), raw=u),
                )
        except Exception as exc:
            return GatewayResult(False, error=f"{type(exc).__name__}: {exc}")


class AsyncGenerationAdapter(ModelAdapter):
    """MJ / 视频 / 音频异步任务：提交-轮询骨架。

    上游协议族各异，生产按族细化 submit/poll 路径；此处统一约定
    「提交返回 task_id → 轮询 /v1/tasks/{id}」，保证上层状态机一致。
    拆出 submit / poll 两个动作，供路由层实现真轮询与取消。
    """
    name = "async-task"
    capability = Capability.IMAGE_ASYNC

    def supports(self, spec: ModelSpec) -> bool:
        return spec.capability in (
            Capability.IMAGE_ASYNC, Capability.VIDEO_ASYNC, Capability.AUDIO, Capability.EMBEDDING
        )

    async def submit(self, req: GatewayRequest, ctx: GatewayContext) -> GatewayResult:
        """提交任务，返回里尽力取 task_id。"""
        body = {"model": req.model, "prompt": req.prompt, "params": req.params}
        if req.images:
            body["images"] = req.images
        try:
            async with ctx.client() as client:
                r = await client.post(ctx.url("tasks"), json=body)
                data = r.json()
                if r.status_code >= 400:
                    return GatewayResult(False, error=str(data.get("error", data))[:500], raw=data)
                tid = ""
                if isinstance(data, dict):
                    tid = str(data.get("task_id") or data.get("id") or data.get("taskId") or "")
                return GatewayResult(True, data={"task_id": tid, "raw": data}, raw=data,
                                     usage=Usage(raw=data.get("usage") or {}))
        except Exception as exc:
            return GatewayResult(False, error=f"{type(exc).__name__}: {exc}")

    async def poll(self, task_id: str, ctx: GatewayContext) -> GatewayResult:
        """轮询单次，返回状态。约定上游返回 status ∈ {pending,queued,running,processing,succeeded,failed,cancelled}。"""
        try:
            async with ctx.client() as client:
                r = await client.get(ctx.url(f"tasks/{task_id}"))
                data = r.json()
                if r.status_code >= 400:
                    return GatewayResult(False, error=str(data.get("error", data))[:500], raw=data)
                status = ""
                if isinstance(data, dict):
                    status = str(data.get("status") or data.get("state") or "").lower()
                return GatewayResult(True, data={"status": status, "raw": data}, raw=data)
        except Exception as exc:
            return GatewayResult(False, error=f"{type(exc).__name__}: {exc}")

    async def cancel(self, task_id: str, ctx: GatewayContext) -> GatewayResult:
        """尽力取消上游任务（协议族各异，失败不阻断本地取消）。"""
        try:
            async with ctx.client() as client:
                # 优先 DELETE，部分族用 POST /cancel
                r = await client.delete(ctx.url(f"tasks/{task_id}"))
                if r.status_code >= 400:
                    r = await client.post(ctx.url(f"tasks/{task_id}/cancel"))
                data = r.json()
                if r.status_code >= 400:
                    return GatewayResult(False, error=str(data.get("error", data))[:300], raw=data)
                return GatewayResult(True, data=data, raw=data)
        except Exception as exc:
            return GatewayResult(False, error=f"{type(exc).__name__}: {exc}")

    async def invoke(self, req: GatewayRequest, ctx: GatewayContext) -> GatewayResult:
        # 同步兜底：一次 submit + 有限轮询（给仍走 /invoke 直调的调用方）。
        import asyncio as _aio
        sub = await self.submit(req, ctx)
        if not sub.ok:
            return sub
        tid = (sub.data or {}).get("task_id", "")
        if not tid:
            return GatewayResult(False, error="上游未返回 task_id", raw=sub.raw)
        deadline = _aio.get_event_loop().time() + (float(req.params.get("timeout", 300)))
        while _aio.get_event_loop().time() < deadline:
            await _aio.sleep(float(req.params.get("poll_interval", 3)))
            r = await self.poll(tid, ctx)
            if not r.ok:
                return r
            st = (r.data or {}).get("status", "")
            if st in ("succeeded", "success", "ready", "completed", "done"):
                return GatewayResult(True, data={"task_id": tid, "status": st, "raw": (r.data or {}).get("raw")}, raw=r.raw)
            if st in ("failed", "error", "cancelled"):
                return GatewayResult(False, error=f"上游任务 {st}", raw=r.raw)
        return GatewayResult(False, error=f"轮询超时（{req.params.get('timeout', 300)}s）")


ADAPTERS: tuple[ModelAdapter, ...] = (
    OpenAIChatAdapter(), OpenAIImageAdapter(), AsyncGenerationAdapter(),
)


def select_adapter(spec: ModelSpec) -> ModelAdapter | None:
    return next((a for a in ADAPTERS if a.supports(spec)), None)


_PRICING_CACHE: dict[str, object] = {"base": "", "at": 0.0, "map": {}}
_PRICING_TTL = 600.0


def _pricing_root(models_url: str) -> str:
    base = models_url.rsplit("/models", 1)[0]
    return base[:-3] if base.endswith("/v1") else base


async def _pricing_category_map(ctx: GatewayContext) -> dict[str, str]:
    """从官网定价目录 /api/pricing_new 取 model_name -> model_type（对话/图像/音视频…）。

    该字段是官方页面 ?category= 的同一数据源：对话 146 / 图像 48 / 音视频 73。
    带 10 分钟进程内缓存；拉取失败返回空表，由调用方回退到 /v1/models 的字段。
    """
    import time
    try:
        root = _pricing_root(ctx.url("models"))
    except Exception:
        return {}
    cache = _PRICING_CACHE
    if cache.get("base") == root and cache.get("map") and time.time() - float(cache.get("at") or 0) < _PRICING_TTL:
        return cache["map"]  # type: ignore[return-value]
    try:
        async with ctx.client() as client:
            r = await client.get(f"{root}/api/pricing_new")
            r.raise_for_status()
            rows = r.json().get("data") or []
        got = {
            str(m.get("model_name") or ""): str(m.get("model_type") or "").strip()
            for m in rows if m.get("model_name")
        }
        cache.update(base=root, at=time.time(), map=got)
        return got
    except Exception:
        return cache["map"] if cache.get("base") == root else {}  # type: ignore[return-value]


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
            pmap = await _pricing_category_map(ctx)
            specs = []
            for m in raw:
                eps = tuple(m.get("supported_endpoint_types") or [])
                mt = m.get("model_type", "")
                # 分类以官网 pricing 目录的 model_type 为准（对话/图像/音视频），缺失再回退接口字段
                cat = pmap.get(m.get("id", ""), "") or m.get("category", "") or mt
                cap = capability_from_endpoints(mt, list(eps), cat)
                specs.append(ModelSpec(
                    model_id=m.get("id", ""), model_type=mt, category=cat,
                    endpoint_types=eps, capability=cap,
                    description=m.get("description", ""),
                ))
            t = now()
            with db() as c:
                for sp in specs:
                    c.execute(
                        "INSERT INTO model_catalog"
                        "(provider_id,model_id,model_type,category,capability,endpoint_types,description,cached_at) "
                        "VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(provider_id,model_id) DO UPDATE SET "
                        "model_type=excluded.model_type,category=excluded.category,capability=excluded.capability,"
                        "endpoint_types=excluded.endpoint_types,description=excluded.description,"
                        "cached_at=excluded.cached_at",
                        ("platform", sp.model_id, sp.model_type, sp.category, sp.capability.value,
                         json.dumps(list(sp.endpoint_types), ensure_ascii=False), sp.description, t),
                    )
            return [
                dict(model_id=sp.model_id, model_type=sp.model_type, category=sp.category,
                     capability=sp.capability.value, endpoints=list(sp.endpoint_types), 
                     description=sp.description)
                for sp in specs
            ]
        rows = fetchall(
            "SELECT model_id,model_type,category,capability,endpoint_types,description FROM model_catalog"
        )
        return [dict(model_id=r["model_id"], model_type=r["model_type"], category=r["category"],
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
            model_id=r["model_id"], model_type=r["model_type"], category=r["category"],
            endpoint_types=tuple(json.loads(r["endpoint_types"] or "[]")),
            capability=Capability(r["capability"]), description=r["description"],
        )

    async def invoke(self, req: GatewayRequest, ctx: GatewayContext) -> GatewayResult:
        adapter = select_adapter(self.spec(req.model))
        if adapter is None:
            return GatewayResult(False, error=f"模型 {req.model} 无可用适配器")
        return await adapter.invoke(req, ctx)

    async def stream(self, req: GatewayRequest, ctx: GatewayContext):
        """流式：产出 StreamEvent；适配器不支持时回退为单次 invoke（整段 delta + done）。"""
        from .base import StreamEvent

        adapter = select_adapter(self.spec(req.model))
        if adapter is not None and hasattr(adapter, "stream"):
            async for ev in adapter.stream(req, ctx):
                yield ev
            return
        res = await self.invoke(req, ctx) if adapter else GatewayResult(False, error=f"模型 {req.model} 无可用适配器")
        if res.ok:
            yield StreamEvent(delta=str(res.data or ""))
        else:
            yield StreamEvent(error=res.error)
        yield StreamEvent(done=True, usage=res.usage.raw if res.ok else {})

    async def submit(self, req: GatewayRequest, ctx: GatewayContext) -> GatewayResult:
        """提交异步任务；模型不是异步族时回退到同步 invoke。"""
        adapter = select_adapter(self.spec(req.model))
        if adapter is None:
            return GatewayResult(False, error=f"模型 {req.model} 无可用适配器")
        if isinstance(adapter, AsyncGenerationAdapter):
            return await adapter.submit(req, ctx)
        return await adapter.invoke(req, ctx)

    async def poll(self, model_id: str, task_id: str, ctx: GatewayContext) -> GatewayResult:
        adapter = select_adapter(self.spec(model_id))
        if isinstance(adapter, AsyncGenerationAdapter):
            return await adapter.poll(task_id, ctx)
        return GatewayResult(False, error=f"模型 {model_id} 不是异步任务，无需轮询")

    async def cancel(self, model_id: str, task_id: str, ctx: GatewayContext) -> GatewayResult:
        adapter = select_adapter(self.spec(model_id))
        if isinstance(adapter, AsyncGenerationAdapter):
            return await adapter.cancel(task_id, ctx)
        return GatewayResult(False, error=f"模型 {model_id} 不支持取消")
