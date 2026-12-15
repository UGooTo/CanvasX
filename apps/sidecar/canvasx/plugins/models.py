"""cx-plugin/v1 协议模型（Pydantic v2）。

字段与 `docs/12-插件与开发中心-落地方案.md` 第 3 节逐条一致。
只做结构约束与基础格式校验；跨文件的「命名空间 / 模板悬空 / params 子集」等
上下文校验在 `validate.py` 统一做（需要 pluginId 等跨文件信息）。
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, field_validator

# 14 种端口类型（与前端 graph.ts PORT_TYPES 一致）
PORT_TYPES = (
    "text", "text[]", "json", "table", "file", "file[]",
    "media.image", "media.image[]", "media.video", "media.video[]",
    "media.audio", "media.audio[]", "artifact", "event",
)
PortType = Literal[
    "text", "text[]", "json", "table", "file", "file[]",
    "media.image", "media.image[]", "media.video", "media.video[]",
    "media.audio", "media.audio[]", "artifact", "event",
]

Capability = Literal["image_sync", "image_async", "video_async", "audio", "chat"]

# 执行器类型：v1 仅 gateway；app-bridge（iframe 沙箱）为 P6 可选，默认关闭。
ExecutorType = Literal["gateway", "app-bridge"]

# 网关字段白名单（映射到前端 GenParams）
GATEWAY_FIELDS = (
    "size", "count", "quality", "style", "negative", "seed",
    "steps", "duration", "aspect", "resolution", "fps",
)

ID_RE = r"^[a-z][a-z0-9-]{2,40}$"
VERSION_RE = r"^\d+\.\d+\.\d+$"
NODE_TYPE_RE = r"^[a-z][a-z0-9-]{0,40}\.[a-z][a-z0-9-]{0,40}$"


class Port(BaseModel):
    id: str = Field(min_length=1, max_length=40)
    title: str = ""
    type: PortType
    required: bool = False
    multiple: bool = False

    @field_validator("id")
    @classmethod
    def _id_ok(cls, v: str) -> str:
        if not v or any(ch in v for ch in " .:\\/|"):
            raise ValueError("端口 id 不能为空或含非法字符")
        return v


class GatewayExecutor(BaseModel):
    type: Literal["gateway"] = "gateway"
    capability: Capability
    promptTemplate: str = ""
    outputPort: str = ""
    fields: list[str] = Field(default_factory=list)

    @field_validator("fields")
    @classmethod
    def _fields_ok(cls, v: list[str]) -> list[str]:
        bad = [f for f in v if f not in GATEWAY_FIELDS]
        if bad:
            raise ValueError(f"不支持的字段：{bad}")
        return v


class AppBridgeExecutor(BaseModel):
    """iframe 沙箱执行器（P6，默认关闭）。沙箱代码内联为 sandboxHtml（不放开 .html 白名单），
    输出走声明过的 outputPort；沙箱内只允许 postMessage 单一 `plugin:execute`/`plugin:result`。
    storage=True 时开放 storage.get/set/delete/list host-call 桥（数据按 userId 隔离落 plugin_data）。"""
    type: Literal["app-bridge"] = "app-bridge"
    sandboxHtml: str = Field(default="", max_length=64 * 1024)
    outputPort: str = ""
    storage: bool = False


class Operation(BaseModel):
    id: str
    title: str = ""
    description: str = ""
    kind: Literal["query", "mutation", "execution", "control"] = "execution"
    sideEffect: Literal["none", "local", "external", "paid"] = "none"
    risk: Literal["low", "medium", "high"] = "low"
    idempotency: Literal["idempotent", "keyed", "non-idempotent"] = "non-idempotent"
    confirmation: Literal["never", "on-ambiguity", "on-risk", "always"] = "never"


class NodeDef(BaseModel):
    type: str
    title: str = Field(min_length=1, max_length=40)
    category: str = "插件/通用"
    description: str = ""
    icon: str = "◈"
    defaultSize: dict = Field(default_factory=lambda: {"width": 360, "height": 320})
    inputs: list[Port] = Field(default_factory=list, max_length=4)
    outputs: list[Port] = Field(default_factory=list, max_length=1)
    params: dict = Field(default_factory=dict)
    executor: GatewayExecutor | AppBridgeExecutor
    operations: list[Operation] = Field(default_factory=list)

    @field_validator("type")
    @classmethod
    def _type_ok(cls, v: str) -> str:
        import re
        if not re.match(NODE_TYPE_RE, v):
            raise ValueError("节点 type 必须为 '<pluginId>.<name>'（小写字母/数字/连字符）")
        return v

    @field_validator("defaultSize")
    @classmethod
    def _size_ok(cls, v: dict) -> dict:
        w = v.get("width", 0)
        h = v.get("height", 0)
        if not (220 <= w <= 900 and 160 <= h <= 900):
            raise ValueError(f"defaultSize 超范围（宽 220-900 / 高 160-900）：{v}")
        return v


class NodesManifest(BaseModel):
    format: Literal["cx-nodes/v1"] = "cx-nodes/v1"
    nodes: list[NodeDef] = Field(default_factory=list, max_length=50)


class TemplateManifest(BaseModel):
    format: Literal["cx-templates/v1"] = "cx-templates/v1"
    templates: list[dict] = Field(default_factory=list)


class PluginManifest(BaseModel):
    format: Literal["cx-plugin/v1"] = "cx-plugin/v1"
    id: str
    name: str = Field(min_length=1, max_length=40)
    version: str
    minAppVersion: str = "0.0.0"
    description: str = ""
    author: str = ""
    license: str = ""
    homepage: str = ""
    nodes: list[str] = Field(default_factory=list, min_length=1)
    templates: list[str] = Field(default_factory=list)

    @field_validator("id")
    @classmethod
    def _id_ok(cls, v: str) -> str:
        import re
        if not re.match(ID_RE, v):
            raise ValueError("插件 id 必须匹配 ^[a-z][a-z0-9-]{2,40}$")
        return v

    @field_validator("version", "minAppVersion")
    @classmethod
    def _ver_ok(cls, v: str) -> str:
        import re
        if not re.match(VERSION_RE, v):
            raise ValueError(f"版本号须为语义化 x.y.z：{v}")
        return v

    @field_validator("homepage")
    @classmethod
    def _homepage_ok(cls, v: str) -> str:
        if v and not v.startswith(("http://", "https://")):
            raise ValueError("homepage 须为 http(s) 链接")
        return v
