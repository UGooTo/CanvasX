"""统一模型网关的抽象层。

中转站实测 286 个模型、9 大端点协议族，这里用「能力(capability)」收敛，
业务层只面向能力编程，不感知上游是 OpenAI / Gemini / Anthropic / MJ / 异步视频。
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from enum import Enum
from typing import Any

import httpx


class Capability(str, Enum):
    CHAT = "chat"
    IMAGE_SYNC = "image_sync"
    IMAGE_ASYNC = "image_async"
    VIDEO_ASYNC = "video_async"
    AUDIO = "audio"
    EMBEDDING = "embedding"
    UNKNOWN = "unknown"


@dataclass(frozen=True)
class ModelSpec:
    model_id: str
    model_type: str = ""
    category: str = ""  # 新增：模型分类，如"图像"、"对话"、"音视频"
    endpoint_types: tuple[str, ...] = ()
    capability: Capability = Capability.UNKNOWN
    description: str = ""

    @property
    def supports_stream(self) -> bool:
        return self.capability in (Capability.CHAT,)


@dataclass
class GatewayRequest:
    capability: Capability
    model: str
    prompt: str = ""
    messages: list[dict] | None = None
    images: list[str] = field(default_factory=list)
    params: dict[str, Any] = field(default_factory=dict)
    stream: bool = False


@dataclass
class Usage:
    prompt_tokens: int = 0
    completion_tokens: int = 0
    images: int = 0
    seconds: float = 0.0
    raw: dict[str, Any] = field(default_factory=dict)


@dataclass
class GatewayResult:
    ok: bool
    data: Any = None
    usage: Usage = field(default_factory=Usage)
    error: str = ""
    raw: dict[str, Any] = field(default_factory=dict)


@dataclass
class StreamEvent:
    """流式分块事件：delta=增量文本，done=结束（带 usage），error=出错。"""
    delta: str = ""
    done: bool = False
    usage: dict[str, Any] = field(default_factory=dict)
    error: str = ""


@dataclass(frozen=True)
class GatewayContext:
    """一次调用的凭据与连接参数。api_key 只存在于内存，绝不入库。"""
    base_url: str
    api_key: str
    mode: str = "vip"          # vip | byok
    timeout: float = 120.0

    def url(self, path: str) -> str:
        return self.base_url.rstrip("/") + "/" + path.lstrip("/")

    @property
    def headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(timeout=self.timeout, headers=self.headers)


class ModelAdapter(ABC):
    name: str = "base"
    capability: Capability = Capability.UNKNOWN

    @abstractmethod
    def supports(self, spec: ModelSpec) -> bool:  # pragma: no cover
        ...

    @abstractmethod
    async def invoke(self, req: GatewayRequest, ctx: GatewayContext) -> GatewayResult:  # pragma: no cover
        ...
