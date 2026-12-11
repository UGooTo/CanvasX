"""FastAPI 身份依赖：从 Bearer token 得到用户上下文。"""
from __future__ import annotations

from dataclasses import dataclass

from fastapi import Depends, HTTPException, Request, status

from ..config import get_settings
from ..db import db, now
from . import session
from .casdoor import is_dev, verify_token


@dataclass(frozen=True)
class UserCtx:
    sub: str
    name: str = ""
    email: str = ""
    avatar: str = ""
    vip_level: int = 0
    dev: bool = False


DEV_USER = UserCtx(sub="dev|local", name="本地开发者", dev=True)


def _upsert(u: UserCtx) -> None:
    t = now()
    with db() as c:
        c.execute(
            "INSERT INTO users(sub,display_name,email,avatar,created_at,last_login_at) "
            "VALUES(?,?,?,?,?,?) ON CONFLICT(sub) DO UPDATE SET "
            "display_name=excluded.display_name,email=excluded.email,"
            "avatar=excluded.avatar,last_login_at=excluded.last_login_at",
            (u.sub, u.name, u.email, u.avatar, t, t),
        )
        c.execute("INSERT OR IGNORE INTO wallets(user_sub,balance_credits,version) VALUES(?,0,0)", (u.sub,))
        c.execute("INSERT OR IGNORE INTO workspaces(id,owner_sub,name,created_at) VALUES(?,?,?,?)",
                  (f"ws-{u.sub[:16]}", u.sub, "默认工作区", t))


async def current_user(request: Request) -> UserCtx:
    auth = request.headers.get("authorization", "")
    # 优先显式 Bearer；其次用 sidecar 内存里的登录会话（桌面端不再自己拼头、也不暴露端口）
    token = auth[7:].strip() if auth.startswith("Bearer ") else session.get_token()
    if not token:
        if is_dev():
            return DEV_USER
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="未登录")
    try:
        claims = verify_token(get_settings(), token)
    except Exception as exc:
        if is_dev():
            return DEV_USER
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=f"无效令牌: {exc}") from exc
    u = UserCtx(
        sub=str(claims.get("sub", "")),
        name=str(claims.get("displayName") or claims.get("name") or ""),
        email=str(claims.get("email") or ""),
        avatar=str(claims.get("avatar") or ""),
        vip_level=int(claims.get("score", 0) or 0),
    )
    if not u.sub:
        raise HTTPException(status_code=401, detail="令牌缺少 sub")
    _upsert(u)
    return u


async def optional_user(request: Request) -> UserCtx:
    try:
        return await current_user(request)
    except HTTPException:
        return DEV_USER if is_dev() else UserCtx(sub="anonymous")
