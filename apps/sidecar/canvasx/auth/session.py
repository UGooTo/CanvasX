"""进程内登录会话。

桌面端把令牌留在 sidecar 内存里，前端不再自己拼 Authorization 头，
也不再需要知道本地端口。进程退出即失效（符合「不落盘」纪律）。
"""
from __future__ import annotations

from typing import Any

_session: dict[str, Any] = {"token": "", "claims": {}}


def set_token(token: str, claims: dict[str, Any] | None = None) -> None:
    _session["token"] = token or ""
    _session["claims"] = claims or {}


def get_token() -> str:
    return _session["token"]


def get_claims() -> dict[str, Any]:
    return _session["claims"]


def clear() -> None:
    _session["token"] = ""
    _session["claims"] = {}


def logged_in() -> bool:
    return bool(_session["token"])
