"""对话批量任务 · 模块协议与注册表。"""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable, Protocol


class BatchError(ValueError):
    """用户可读的业务校验/执行错误（API 转 400）。"""


class BatchNotReady(BatchError):
    """缺少算力凭据等服务未就绪错误（API 转 503）。"""


@dataclass(frozen=True)
class ModuleInfo:
    id: str
    name: str
    desc: str
    icon: str
    accepts: tuple[str, ...] = (".txt", ".md")
    accepts_desc: str = "txt / md，一行一个主题（最多 500 行）"

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id, "name": self.name, "desc": self.desc, "icon": self.icon,
            "supported": True, "accepts": list(self.accepts), "acceptsDesc": self.accepts_desc,
        }


@dataclass
class ItemResult:
    ok: bool
    images_ok: int = 0
    export_dir: str = ""
    error: str = ""
    cancelled: bool = False


@dataclass
class RunItemCtx:
    st: Any
    user_sub: str
    run: dict[str, Any]
    item: dict[str, Any]
    run_dir: Path
    date: str
    emit: Callable[[str, dict[str, Any]], None] = field(default=lambda _e, _d: None)


class ChatBatchModule(Protocol):
    info: ModuleInfo

    def default_draft(self, st: Any, user_sub: str) -> dict[str, Any]: ...
    def public_meta(self, st: Any) -> dict[str, Any]: ...
    def validate_draft(self, draft: dict[str, Any], *, require_output: bool) -> dict[str, Any]: ...
    def parse_topics(self, name: str, raw: bytes) -> list[str]: ...
    async def run_item(self, ctx: RunItemCtx, run: dict[str, Any], item: dict[str, Any],
                       draft: dict[str, Any]) -> ItemResult: ...


_MODULES: dict[str, ChatBatchModule] = {}


def register_module(mod: ChatBatchModule) -> None:
    _MODULES[mod.info.id] = mod


def get_module(module_id: str) -> ChatBatchModule | None:
    _load_modules()
    return _MODULES.get(module_id)


def list_modules() -> list[ChatBatchModule]:
    _load_modules()
    return list(_MODULES.values())


def _load_modules() -> None:
    if _MODULES:
        return
    from .modules import label as _label  # noqa: F401  导入即注册


def default_download_dir() -> str:
    """默认保存位置：本机「下载」文件夹（用户不知道选哪时直接用它）。"""
    home = Path(os.environ.get("USERPROFILE") or Path.home())
    return str(home / "Downloads")
