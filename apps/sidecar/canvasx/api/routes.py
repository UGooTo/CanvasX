"""HTTP 接口契约（本地 127.0.0.1）。对外仅此一层，前端不感知上游协议。"""
from __future__ import annotations

import json
import time
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from ..auth import UserCtx, build_authorize_url, current_user, exchange_code, generate_pkce, is_dev
from ..billing import gen_hash, get_wallet, grant_credits, ledger, usage, verify
from ..config import Settings, get_settings
from ..db import fetchall, fetchone, new_id, now
from ..domain import PLATFORMS, PLATFORM_PRESETS, PROMPT_TEMPLATES
from ..engine import BatchStatus, TaskStatus, TaskWorker, create_batch, transition
from ..gateway import Capability, GatewayContext, GatewayRequest, UnifiedGateway, record_usage
from ..db import db

router = APIRouter(prefix="/api")


class AppState:
    """进程内运行时状态。api_key / byok key 只存在内存，绝不落盘。"""

    def __init__(self, s: Settings):
        self.s = s
        self.base_url = s.provider_base_url
        self.mode = "vip"           # vip | byok
        self.byok_key = ""          # 内存态；生产写入系统钥匙串
        self.unlocked_until = 0.0   # 解锁有效期（内存，不持久化）
        self.worker: TaskWorker | None = None

    @property
    def unlocked(self) -> bool:
        return time.time() < self.unlocked_until

    def ctx(self) -> GatewayContext:
        # 生产：vip 模式向云端账本换取「短期算力令牌」；平台母密钥绝不下发客户端。
        # 开发：由环境变量 CANVASX_DEV_MASTER_KEY 注入临时主令牌，仅用于跑通验证。
        key = self.byok_key if (self.mode == "byok" and self.byok_key) else self.s.dev_master_key
        return GatewayContext(base_url=self.base_url, api_key=key, mode=self.mode)


def state(request: Request) -> AppState:
    return request.app.state.state


# ── 系统 / 公开配置 ──────────────────────────────────────────
@router.get("/health")
async def health(request: Request):
    s: Settings = get_settings()
    return {
        "app": "CanvasX", "version": "0.1.0", "author": "yuguding",
        "dev_mode": s.dev_mode, "provider_locked": s.provider_locked,
        "worker": bool(state(request).worker), "db": str(s.db_path),
    }


@router.get("/config")
async def config(request: Request):
    s: Settings = get_settings()
    return {
        "casdoor": {"issuer": s.casdoor_issuer, "client_id": s.casdoor_client_id,
                    "redirect_uri": s.casdoor_redirect_uri, "org": s.casdoor_org,
                    "pkce": "S256", "token_endpoint_auth_method": "none"},
        "provider": {"base_url": state(request).base_url, "locked": s.provider_locked,
                     "unlock_configured": bool(s.unlock_hash), "mode": state(request).mode},
        "billing": {"endpoint_configured": bool(s.billing_endpoint), "audience": s.billing_audience},
        "platforms": PLATFORMS,
    }


# ── 认证（PKCE 公开客户端）──────────────────────────────────
@router.post("/auth/pkce")
async def auth_pkce():
    p = generate_pkce()
    url = build_authorize_url(get_settings(), p)
    return {"state": p.state, "challenge": p.challenge, "verifier": p.verifier,
            "authorize_url": url, "note": "桌面端应本地保存 verifier，勿上传"}


@router.post("/auth/callback")
async def auth_callback(body: dict = None):
    body = body or {}
    code, verifier = body.get("code"), body.get("verifier")
    if not code or not verifier:
        raise HTTPException(400, "缺少 code / verifier")
    try:
        return await exchange_code(get_settings(), code, verifier)
    except Exception as exc:
        raise HTTPException(400, f"换取令牌失败: {exc}") from exc


@router.get("/me")
async def me(user: UserCtx = Depends(current_user)):
    return {"sub": user.sub, "name": user.name, "email": user.email,
            "vip_level": user.vip_level, "dev": user.dev}


# ── 模型目录 / 领域资源 ─────────────────────────────────────
@router.get("/models")
async def models(request: Request, refresh: bool = True, capability: str = "",
                 user: UserCtx = Depends(current_user)):
    st = state(request)
    if not st.ctx().api_key:
        if refresh:
            raise HTTPException(503, "未配置算力凭据：请设置 BYOK 或 VIP 令牌")
        refresh = False
    gw = UnifiedGateway(st.s)
    try:
        rows = await gw.list_models(st.ctx(), refresh=refresh)
    except Exception as exc:
        raise HTTPException(502, f"拉取模型目录失败: {exc}") from exc
    if capability:
        rows = [r for r in rows if r["capability"] == capability]
    from collections import Counter
    return {"total": len(rows), "capabilities": dict(Counter(r["capability"] for r in rows)),
            "models": rows}


@router.get("/platform-presets")
async def platform_presets(platform: str = "", user: UserCtx = Depends(current_user)):
    rows = [p for p in PLATFORM_PRESETS if not platform or p["platform"] == platform]
    return {"total": len(rows), "presets": rows}


@router.get("/templates")
async def templates(user: UserCtx = Depends(current_user)):
    return {"templates": PROMPT_TEMPLATES}


# ── 设置：解锁码 / 中转站 / BYOK ─────────────────────────────
class UnlockIn(BaseModel):
    code: str


@router.post("/settings/unlock")
async def unlock(body: UnlockIn, request: Request, user: UserCtx = Depends(current_user)):
    st, s = state(request), get_settings()
    if not s.unlock_hash:
        raise HTTPException(503, "未配置解锁哈希（CANVASX_UNLOCK_HASH）")
    if not verify(body.code, s.unlock_hash):
        raise HTTPException(403, "解锁码错误")
    st.unlocked_until = time.time() + 600   # 10 分钟内可改，内存态
    with db() as c:
        c.execute(
            "INSERT INTO settings(key,value,updated_at) VALUES('provider.unlocked','true',?) "
            "ON CONFLICT(key) DO UPDATE SET value='true',updated_at=excluded.updated_at", (now(),),
        )
    return {"unlocked": True, "expires_in": 600}


class ProviderIn(BaseModel):
    base_url: str


@router.post("/settings/provider")
async def set_provider(body: ProviderIn, request: Request, user: UserCtx = Depends(current_user)):
    st = state(request)
    if get_settings().provider_locked and not st.unlocked:
        raise HTTPException(403, "中转站已锁定，请先解锁")
    if not body.base_url.startswith(("http://", "https://")):
        raise HTTPException(400, "非法地址")
    st.base_url = body.base_url.rstrip("/")
    with db() as c:
        c.execute("UPDATE provider_profiles SET base_url=? WHERE id='platform'", (st.base_url,))
    return {"base_url": st.base_url}


class ByokIn(BaseModel):
    key: str
    mode: str = "byok"   # byok | vip


@router.post("/settings/credential")
async def set_credential(body: ByokIn, request: Request, user: UserCtx = Depends(current_user)):
    st = state(request)
    st.mode = "vip" if body.mode == "vip" else "byok"
    if st.mode == "byok":
        if not body.key.strip():
            raise HTTPException(400, "key 不能为空")
        st.byok_key = body.key.strip()   # 仅内存；生产写入系统钥匙串
        with db() as c:
            c.execute(
                "INSERT INTO api_credentials(id,user_sub,provider_id,keyring_ref,created_at) "
                "VALUES(?,?,?,?,?) ON CONFLICT(user_sub,provider_id) DO UPDATE SET "
                "keyring_ref=excluded.keyring_ref",
                (new_id("cred-"), user.sub, "platform", f"{st.s.byok_keyring_service}/{user.sub}", now()),
            )
    else:
        st.byok_key = ""
    return {"mode": st.mode, "stored": "内存/系统钥匙串（不落盘明文）"}


@router.get("/settings/unlock-hash")
async def gen_unlock_hash_tool(code: str, user: UserCtx = Depends(current_user)):
    """仅管理员本地调用：生成哈希供配置使用；不记录明文。"""
    if not is_dev() and not user.dev:
        raise HTTPException(403, "仅开发态可用")
    return {"hash": gen_hash(code), "note": "把该值放入环境变量 CANVASX_UNLOCK_HASH"}


# ── 钱包 / 用量 ─────────────────────────────────────────────
@router.get("/wallet")
async def wallet(user: UserCtx = Depends(current_user)):
    return get_wallet(user.sub)


class GrantIn(BaseModel):
    amount: float = Field(gt=0)
    note: str = ""


@router.post("/wallet/grant")
async def wallet_grant(body: GrantIn, user: UserCtx = Depends(current_user)):
    return grant_credits(user.sub, body.amount, body.note)


@router.get("/usage")
async def usage_list(limit: int = 50, user: UserCtx = Depends(current_user)):
    return {"ledger": ledger(user.sub, limit), "usage": usage(user.sub, limit)}


@router.get("/assets")
async def assets(limit: int = 60, user: UserCtx = Depends(current_user)):
    return {"assets": fetchall("SELECT * FROM assets ORDER BY created_at DESC LIMIT ?", (limit,))}


# ── 批量任务台 ──────────────────────────────────────────────
class BatchItemIn(BaseModel):
    sku: str = ""
    prompt: str
    params: dict[str, Any] = Field(default_factory=dict)
    images: list[str] = Field(default_factory=list)


class BatchIn(BaseModel):
    name: str = "未命名批量任务"
    platform: str = ""
    template_id: str | None = None
    model: str
    capability: str = Capability.IMAGE_SYNC.value
    items: list[BatchItemIn]
    project_id: str | None = None


@router.post("/batches")
async def create_batch_api(body: BatchIn, request: Request, user: UserCtx = Depends(current_user)):
    if not body.items:
        raise HTTPException(400, "items 不能为空")
    if body.capability not in {c.value for c in Capability}:
        raise HTTPException(400, "非法 capability")
    if not state(request).ctx().api_key:
        raise HTTPException(503, "未配置算力凭据")
    return create_batch(
        user_sub=user.sub, name=body.name, platform=body.platform,
        template_id=body.template_id, model=body.model, capability=body.capability,
        items=[i.model_dump() for i in body.items], project_id=body.project_id,
    )


@router.get("/batches")
async def list_batches(limit: int = 30, user: UserCtx = Depends(current_user)):
    return {"batches": fetchall(
        "SELECT * FROM batch_jobs WHERE user_sub=? ORDER BY created_at DESC LIMIT ?",
        (user.sub, limit))}


@router.get("/batches/{batch_id}")
async def batch_detail(batch_id: str, user: UserCtx = Depends(current_user)):
    b = fetchone("SELECT * FROM batch_jobs WHERE id=? AND user_sub=?", (batch_id, user.sub))
    if not b:
        raise HTTPException(404, "批量任务不存在")
    tasks = fetchall("SELECT * FROM tasks WHERE batch_id=?", (batch_id,))
    items = fetchall(
        "SELECT ti.* FROM task_items ti JOIN tasks t ON ti.task_id=t.id WHERE t.batch_id=? ORDER BY ti.idx",
        (batch_id,))
    return {"batch": b, "tasks": tasks, "items": items}


@router.post("/batches/{batch_id}/cancel")
async def cancel_batch(batch_id: str, request: Request, user: UserCtx = Depends(current_user)):
    b = fetchone("SELECT * FROM batch_jobs WHERE id=? AND user_sub=?", (batch_id, user.sub))
    if not b:
        raise HTTPException(404, "批量任务不存在")
    st = state(request)
    ok = False
    for t in fetchall("SELECT id FROM tasks WHERE batch_id=?", (batch_id,)):
        if st.worker:
            ok = (await st.worker.cancel(t["id"])) or ok
    return {"cancelled": ok}


@router.get("/tasks/{task_id}")
async def task_status(task_id: str, user: UserCtx = Depends(current_user)):
    t = fetchone("SELECT * FROM tasks WHERE id=? AND user_sub=?", (task_id, user.sub))
    if not t:
        raise HTTPException(404, "任务不存在")
    return t


# ── 单次直调（调试 / 画布节点用）─────────────────────────────
class InvokeIn(BaseModel):
    model: str
    capability: str = Capability.CHAT.value
    prompt: str = ""
    params: dict[str, Any] = Field(default_factory=dict)


@router.post("/invoke")
async def invoke(body: InvokeIn, request: Request, user: UserCtx = Depends(current_user)):
    st = state(request)
    gw = UnifiedGateway(st.s)
    res = await gw.invoke(
        GatewayRequest(capability=Capability(body.capability), model=body.model,
                       prompt=body.prompt, params=body.params),
        st.ctx(),
    )
    if res.ok:
        record_usage(user_sub=user.sub, task_id=None, item_id=None, model=body.model,
                     cap=Capability(body.capability), u=res.usage, mode=st.mode)
    return {"ok": res.ok, "data": res.data, "error": res.error, "usage": res.usage.raw}
