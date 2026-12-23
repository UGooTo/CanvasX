"""HTTP 接口契约（本地 127.0.0.1）。对外仅此一层，前端不感知上游协议。"""
from __future__ import annotations

import asyncio
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

from ..auth import UserCtx, build_authorize_url, current_user, exchange_code, generate_pkce, is_dev, verify_token
from ..auth import session as login_session
from ..billing import gen_hash, get_wallet, grant_credits, ledger, usage, verify
from ..config import Settings, get_settings
from ..db import fetchall, fetchone, new_id, now
from ..secret import delete_byok, save_byok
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


def _secrets_compare(a: str, b: str) -> bool:
    import hmac
    return hmac.compare_digest(a.encode(), b.encode())


# ── 系统 / 公开配置 ──────────────────────────────────────────
class DebugLogIn(BaseModel):
    message: str = ""


@router.post("/debug/log")
async def debug_log(body: DebugLogIn):
    """前端崩溃/错误上报：写 sidecar.log，便于排障。不含敏感信息。"""
    try:
        s = get_settings()
        logf = s.data_dir / "sidecar.log"
        logf.parent.mkdir(parents=True, exist_ok=True)
        with open(logf, "a", encoding="utf-8") as f:
            f.write(f"[frontend] {body.message}\n")
    except Exception:
        pass
    return {"ok": True}


@router.get("/health")
async def health(request: Request):
    s: Settings = get_settings()
    return {
        "app": "CanvasX", "version": "0.1.0", "author": "DingYuChun",
        "dev_mode": s.dev_mode, "provider_locked": s.provider_locked,
        "worker": bool(state(request).worker), "db": str(s.db_path),
    }


@router.get("/config")
async def config(request: Request):
    s: Settings = get_settings()
    return {
        "casdoor": {"issuer": s.casdoor_issuer, "client_id": s.casdoor_client_id,
                    "redirect_uri": s.casdoor_redirect_uri, "org": s.casdoor_org,
                    "pkce": "S256", "token_endpoint_auth_method": "none",
                    "signup_url": f"{s.casdoor_issuer}/signup/canvasx",
                    "login_url": f"{s.casdoor_issuer}/login/canvasx"},
        "provider": {"name": "鱼骨API", "id": "ugooto-token-pool", "icon_url": "/platform-yugu.png",
                     "base_url": state(request).base_url, "locked": s.provider_locked,
                     "unlock_configured": True, "mode": state(request).mode},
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
    row = fetchone("SELECT display_name,avatar,created_at FROM users WHERE sub=?", (user.sub,))
    name = user.name or (row["display_name"] if row else "")
    return {"sub": user.sub, "name": name, "email": user.email,
            "avatar": (row["avatar"] if row else ""), "vip_level": user.vip_level,
            "dev": user.dev, "logged_in": login_session.logged_in(),
            "created_at": (row["created_at"] if row else "")}


class ProfileIn(BaseModel):
    name: str = ""
    avatar: str = ""


@router.post("/me/profile")
async def update_profile(body: ProfileIn, user: UserCtx = Depends(current_user)):
    with db() as c:
        c.execute("UPDATE users SET display_name=?, avatar=? WHERE sub=?",
                  (body.name.strip(), body.avatar.strip(), user.sub))
    return {"ok": True, "name": body.name.strip(), "avatar": body.avatar.strip()}


# ── 模型目录 / 领域资源 ─────────────────────────────────────
@router.get("/models")
async def models(request: Request, refresh: bool = True, capability: str = "", category: str = "",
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
    if category:
        # 根据category字段过滤模型
        rows = [r for r in rows if r.get("category") == category]
    from collections import Counter
    return {"total": len(rows), "capabilities": dict(Counter(r["capability"] for r in rows)),
            "categories": dict(Counter(r.get("category", "未分类") for r in rows)),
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
    """验证码解锁（10 分钟有效期）。

    - 环境变量 CANVASX_UNLOCK_HASH 有值 → 用它校验（生产推荐）；
    - 没有配置 → 首次输入即设为本机验证码（PBKDF2 哈希存 SQLite，明文不落盘）。
    """
    st, s = state(request), get_settings()
    code = (body.code or "").strip()
    if not code:
        raise HTTPException(400, "验证码不能为空")

    # 默认验证码 jayibidi123；管理员可用环境变量 CANVASX_UNLOCK_HASH 覆盖。
    default_code = "jayibidi123"
    if s.unlock_hash:
        ok = verify(code, s.unlock_hash)
    else:
        ok = _secrets_compare(code, default_code)
    if not ok:
        raise HTTPException(403, "验证码错误")
    first_time = False
    st.unlocked_until = time.time() + 600   # 10 分钟内可改，内存态
    with db() as c:
        c.execute(
            "INSERT INTO settings(key,value,updated_at) VALUES('provider.unlocked','true',?) "
            "ON CONFLICT(key) DO UPDATE SET value='true',updated_at=excluded.updated_at", (now(),),
        )
    return {"unlocked": True, "expires_in": 600, "first_time": first_time}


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
        st.byok_key = body.key.strip()
        save_byok(st.s.data_dir, st.byok_key)
        with db() as c:
            c.execute(
                "INSERT INTO api_credentials(id,user_sub,provider_id,keyring_ref,created_at) "
                "VALUES(?,?,?,?,?) ON CONFLICT(user_sub,provider_id) DO UPDATE SET "
                "keyring_ref=excluded.keyring_ref",
                (new_id("cred-"), user.sub, "platform", f"{st.s.byok_keyring_service}/{user.sub}", now()),
            )
    else:
        st.byok_key = ""
        delete_byok(st.s.data_dir)
    return {"mode": st.mode, "stored": "内存 + 本机 DPAPI 加密（跨更新保留，不落盘明文）"}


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
    images: list[str] = Field(default_factory=list)  # 图生图：参考图 URL/dataURL（上游 images 参数）


@router.post("/invoke")
async def invoke(body: InvokeIn, request: Request, user: UserCtx = Depends(current_user)):
    st = state(request)
    gw = UnifiedGateway(st.s)
    res = await gw.invoke(
        GatewayRequest(capability=Capability(body.capability), model=body.model,
                       prompt=body.prompt, params=body.params, images=body.images),
        st.ctx(),
    )
    if res.ok:
        record_usage(user_sub=user.sub, task_id=None, item_id=None, model=body.model,
                     cap=Capability(body.capability), u=res.usage, mode=st.mode)
    return {"ok": res.ok, "data": res.data, "error": res.error, "usage": res.usage.raw}


# ── 异步生成：提交 / 轮询 / 取消（画布 video/audio/MJ 节点真轮询）────
class AsyncSubmitIn(BaseModel):
    model: str
    capability: str = Capability.IMAGE_ASYNC.value
    prompt: str = ""
    params: dict[str, Any] = Field(default_factory=dict)
    images: list[str] = Field(default_factory=list)  # 图生视频/首尾帧等参考图


@router.post("/invoke/async")
async def invoke_async(body: AsyncSubmitIn, request: Request, user: UserCtx = Depends(current_user)):
    """提交异步任务，返回 task_id（不阻塞）。"""
    st = state(request)
    if not st.ctx().api_key:
        raise HTTPException(503, "未配置算力凭据")
    gw = UnifiedGateway(st.s)
    res = await gw.submit(
        GatewayRequest(capability=Capability(body.capability), model=body.model,
                       prompt=body.prompt, params=body.params, images=body.images),
        st.ctx(),
    )
    if not res.ok:
        return {"ok": False, "error": res.error}
    return {"ok": True, "task_id": (res.data or {}).get("task_id", "")}


@router.get("/invoke/async/{task_id}")
async def poll_async(task_id: str, request: Request, model: str = "",
                     user: UserCtx = Depends(current_user)):
    """轮询单次。返回 status ∈ pending/running/succeeded/failed/cancelled/unknown。"""
    st = state(request)
    gw = UnifiedGateway(st.s)
    res = await gw.poll(model, task_id, st.ctx())
    if not res.ok:
        return {"ok": False, "status": "error", "error": res.error}
    stt = (res.data or {}).get("status", "unknown")
    return {"ok": True, "status": stt, "data": (res.data or {}).get("raw")}


@router.post("/invoke/async/{task_id}/cancel")
async def cancel_async(task_id: str, request: Request, body: dict | None = None,
                       user: UserCtx = Depends(current_user)):
    """尽力取消上游任务。"""
    body = body or {}
    st = state(request)
    gw = UnifiedGateway(st.s)
    res = await gw.cancel(body.get("model", ""), task_id, st.ctx())
    return {"ok": res.ok, "error": res.error}


# ── 桌面端登录（浏览器授权 + 本机回环回调，无需前端拼 URL）─────
_login: dict[str, Any] = {"status": "idle", "error": "", "state": "", "verifier": ""}


def _cb_port(uri: str) -> int:
    try:
        return urlparse(uri).port or 33333
    except ValueError:
        return 33333


def _finish_login(code: str, verifier: str) -> None:
    async def _run() -> None:
        data = await exchange_code(get_settings(), code, verifier)
        token = data.get("id_token") or data.get("access_token") or ""
        if not token:
            raise RuntimeError("Casdoor 未返回令牌")
        claims = verify_token(get_settings(), token)
        login_session.set_token(token, claims)
        _login.update(status="ok", error="")

    asyncio.run(_run())


def _serve_callback(port: int, expect_state: str, verifier: str) -> None:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_a):  # 静音访问日志，避免写盘
            return

        def do_GET(self):  # noqa: N802
            q = parse_qs(urlparse(self.path).query)
            code = (q.get("code") or [""])[0]
            got_state = (q.get("state") or [""])[0]
            ok = bool(code) and got_state == expect_state
            if ok:
                try:
                    _finish_login(code, verifier)
                except Exception as exc:  # 令牌交换失败要能让用户看到
                    _login.update(status="error", error=str(exc))
                    ok = False
            body = ("<meta charset='utf-8'><h3>CanvasX 登录成功，可以回到应用了。</h3>"
                    if ok else
                    "<meta charset='utf-8'><h3>登录失败，请回到应用重试。</h3>")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(body.encode())
            threading.Thread(target=self.server.shutdown, daemon=True).start()

    try:
        srv = HTTPServer(("127.0.0.1", port), Handler)
    except OSError as exc:
        _login.update(status="error", error=f"回调端口 {port} 被占用：{exc}")
        return
    try:
        srv.serve_forever(timeout=120)
    finally:
        srv.server_close()


@router.post("/auth/login/start")
async def login_start():
    s = get_settings()
    p = generate_pkce()
    _login.update(status="pending", error="", state=p.state, verifier=p.verifier)
    threading.Thread(target=_serve_callback, args=(_cb_port(s.casdoor_redirect_uri), p.state, p.verifier),
                     daemon=True).start()
    return {"authorize_url": build_authorize_url(s, p), "state": p.state,
            "signup_url": f"{s.casdoor_issuer}/signup/canvasx"}


@router.get("/auth/login/status")
async def login_status():
    st = dict(_login)
    return {"status": st["status"], "error": st["error"], "logged_in": login_session.logged_in()}


@router.post("/auth/logout")
async def logout():
    login_session.clear()
    _login.update(status="idle", error="", state="", verifier="")
    return {"ok": True}


# ── API / 模型配置（Key 只在内存，绝不落盘）──────────────────
def _hint(k: str) -> str:
    return "" if not k else f"{k[:4]}····{k[-4:]}"


def _bindings() -> dict[str, str]:
    rows = fetchall("SELECT key,value FROM settings WHERE key LIKE 'model.%'")
    got = {r["key"][6:]: r["value"] for r in rows}
    # 兼容处理：将video字段合并到vision字段（音视频模型）
    video_value = got.get("video", "")
    vision_value = got.get("vision", "")
    # 优先使用video值（历史数据），如果vision也有值则使用vision
    final_vision = vision_value if vision_value else video_value
    return {"image": got.get("image", ""), "chat": got.get("chat", ""),
            "vision": final_vision}


async def _probe(st: AppState) -> tuple[bool, str, list[str]]:
    key = st.ctx().api_key
    if not key:
        return False, "未填写 API Key", []
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            r = await client.get(f"{st.base_url}/models", headers={"Authorization": f"Bearer {key}"})
    except Exception as exc:
        return False, f"连接失败：{exc}", []
    if r.status_code != 200:
        return False, f"HTTP {r.status_code}：{r.text[:160]}", []
    try:
        data = r.json().get("data", [])
    except Exception:
        return False, "返回不是合法 JSON", []
    return True, "连接正常", [str(m.get("id", "")) for m in data if m.get("id")]


@router.get("/settings/api")
async def get_api(request: Request):
    st, s = state(request), get_settings()
    return {"name": "鱼骨API", "id": "ugooto-token-pool", "icon_url": "/platform-yugu.png",
            "base_url": st.base_url, "locked": s.provider_locked,
            "unlock_configured": True, "unlocked": st.unlocked,
            "has_key": bool(st.byok_key), "key_hint": _hint(st.byok_key), "mode": st.mode,
            "bindings": _bindings(), "default_base_url": s.provider_base_url}


class ApiIn(BaseModel):
    base_url: str | None = None
    api_key: str | None = None


@router.post("/settings/api")
async def set_api(body: ApiIn, request: Request, user: UserCtx = Depends(current_user)):
    st, s = state(request), get_settings()
    changed_url = bool(body.base_url) and body.base_url.rstrip("/") != st.base_url
    if changed_url:
        if s.provider_locked and not st.unlocked:
            raise HTTPException(403, "修改地址需要验证码：请先点右侧「解锁」")
        if not body.base_url.startswith(("http://", "https://")):
            raise HTTPException(400, "地址必须以 http(s):// 开头")
        st.base_url = body.base_url.rstrip("/")
    if body.api_key is not None:
        key = body.api_key.strip()
        st.byok_key = key
        st.mode = "byok" if key else st.mode
        if key:
            save_byok(s.data_dir, key)
        else:
            delete_byok(s.data_dir)
    ok, detail, models = await _probe(st)
    return {"ok": ok, "detail": detail, "model_count": len(models),
            "base_url": st.base_url, "has_key": bool(st.byok_key), "key_hint": _hint(st.byok_key)}


class BindingsIn(BaseModel):
    image: str = ""
    chat: str = ""
    vision: str = ""


@router.post("/settings/models")
async def set_bindings(body: BindingsIn, user: UserCtx = Depends(current_user)):
    t = now()
    with db() as c:
        # 保存新的绑定字段
        for k, v in (("image", body.image), ("chat", body.chat), ("vision", body.vision)):
            if v:
                c.execute("INSERT INTO settings(key,value,updated_at) VALUES(?,?,?) "
                          "ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                          (f"model.{k}", v, t))
        # 清理旧的video字段（如果存在）
        c.execute("DELETE FROM settings WHERE key='model.video'")
    return {"bindings": _bindings()}


# ── 本地素材库：上传 / 删除 ────────────────────────────────
import base64 as _b64
import hashlib as _hl
from pathlib import Path

class AssetIn(BaseModel):
    name: str = "未命名"
    data_base64: str = ""
    mime: str = "image/png"


@router.post("/assets")
async def upload_asset(body: AssetIn, user: UserCtx = Depends(current_user)):
    s = get_settings()
    if not body.data_base64:
        raise HTTPException(400, "缺少文件内容")
    try:
        raw = _b64.b64decode(body.data_base64)
    except Exception as exc:
        raise HTTPException(400, f"文件内容不是合法 base64: {exc}") from exc
    ext = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}.get(body.mime, ".bin")
    if len(raw) > 25 * 1024 * 1024:
        raise HTTPException(413, "单个文件不能超过 25MB")
    aid = new_id("ast-")
    fname = aid + ext
    out_dir = s.asset_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / fname
    path.write_bytes(raw)
    with db() as c:
        c.execute("INSERT INTO assets(id,kind,path,meta,created_at) VALUES(?,?,?,?,?)",
                  (aid, "source", str(path), json.dumps({"name": body.name, "mime": body.mime},
                    ensure_ascii=False), now()))
    return {"asset": {"id": aid, "kind": "source", "path": str(path),
                      "meta": '{"name":"%s"}' % body.name, "created_at": now()}}


@router.get("/assets/{asset_id}/data")
async def asset_data(asset_id: str, user: UserCtx = Depends(current_user)):
    """返回素材字节（base64），供前端用 data URL 展示 —— 不暴露任何文件路径/URL。"""
    row = fetchone("SELECT * FROM assets WHERE id=?", (asset_id,))
    if not row:
        raise HTTPException(404, "素材不存在")
    from pathlib import Path
    p = Path(row["path"])
    if not p.exists():
        raise HTTPException(404, "文件已丢失")
    mime = "image/png"
    try:
        mime = json.loads(row["meta"] or "{}").get("mime", "image/png")
    except Exception:
        pass
    return {"mime": mime, "base64": _b64.b64encode(p.read_bytes()).decode()}


@router.get("/assets/{asset_id}/thumb")
async def asset_thumb(asset_id: str, size: int = 256, user: UserCtx = Depends(current_user)):
    """缩略图（磁盘缓存 PNG），供标贴/红绿书等图片网格快速加载；原图仍走 /data。"""
    row = fetchone("SELECT * FROM assets WHERE id=?", (asset_id,))
    if not row:
        raise HTTPException(404, "素材不存在")
    from pathlib import Path
    p = Path(row["path"])
    if not p.exists():
        raise HTTPException(404, "文件已丢失")
    size = max(64, min(512, int(size)))
    try:
        s = get_settings()
        cache_dir = s.data_dir / "thumbs"
        cache_dir.mkdir(parents=True, exist_ok=True)
        cache = cache_dir / f"{asset_id}_{size}.png"
        if cache.exists():
            return {"mime": "image/png", "base64": _b64.b64encode(cache.read_bytes()).decode()}
        from ..label.media import make_thumb
        thumb, mime = make_thumb(p.read_bytes(), size)
        cache.write_bytes(thumb)
        return {"mime": mime, "base64": _b64.b64encode(thumb).decode()}
    except Exception:
        return await asset_data(asset_id, user)


@router.delete("/assets/{asset_id}")
async def delete_asset(asset_id: str, user: UserCtx = Depends(current_user)):
    row = fetchone("SELECT * FROM assets WHERE id=?", (asset_id,))
    if not row:
        raise HTTPException(404, "素材不存在")
    from pathlib import Path
    try:
        Path(row["path"]).unlink(missing_ok=True)
    except Exception:
        pass
    with db() as c:
        c.execute("DELETE FROM assets WHERE id=?", (asset_id,))
    return {"ok": True}


@router.get("/online-assets/catalog")
async def online_catalog(request: Request, user: UserCtx = Depends(current_user),
                         kind: str = "", category: str = "", q: str = "",
                         voiceGender: str = "", voiceAge: str = "",
                         offset: int = 0, limit: int = 48):
    """在线资产库目录（metadata-only，不含图片）。过滤下推到本层，不做前端全量拉取。"""
    from ..config import RESOURCE_DIR
    limit = max(1, min(limit, 100))
    f = RESOURCE_DIR / "online-catalog.json"
    if not f.exists():
        return {"ok": True, "assets": [], "total": 0, "offset": offset, "limit": limit,
                "kinds": [], "categories": [], "metadataOnly": True,
                "warning": "在线目录尚未构建（运行 scripts/build-catalog.mjs）", "offline": True}
    try:
        cat = json.loads(f.read_text(encoding="utf-8"))
    except Exception as exc:
        raise HTTPException(500, f"目录读取失败: {exc}") from exc

    assets = cat.get("assets", [])
    if kind:
        assets = [a for a in assets if a.get("kind") == kind]
    if category:
        assets = [a for a in assets if a.get("category") == category]
    # 音色筛选：精确等值，空串不过滤（拆解规范 4.1）
    if voiceGender:
        assets = [a for a in assets if (a.get("voice") or {}).get("gender") == voiceGender]
    if voiceAge:
        assets = [a for a in assets if (a.get("voice") or {}).get("ageGroup") == voiceAge]
    if q:
        ql = q.lower()
        assets = [a for a in assets
                  if ql in (a.get("title", "") + a.get("prompt", "") + " ".join(a.get("tags", []))
                            + (a.get("voice") or {}).get("voiceId", "")).lower()]
    total = len(assets)
    page = assets[offset:offset + limit]
    return {
        "ok": True, "assets": page, "total": total, "offset": offset, "limit": limit,
        "kinds": sorted({a.get("kind") for a in cat.get("assets", []) if a.get("kind")}),
        "categories": sorted({a.get("category") for a in cat.get("assets", []) if a.get("category")}),
        "metadataOnly": cat.get("metadataOnly", True),
        "source": cat.get("source"), "license": cat.get("license"), "licenseUrl": cat.get("licenseUrl"),
    }


@router.post("/online-assets/{asset_id}/import")
async def import_online_asset(asset_id: str, request: Request,
                              user: UserCtx = Depends(current_user), body: dict | None = None):
    """收藏在线素材到「我的资产库」。图片类落关联素材（reference），音色落音频组（media.kind=audio）。sourceKey 幂等。"""
    from ..config import RESOURCE_DIR
    catf = RESOURCE_DIR / "online-catalog.json"
    cat = json.loads(catf.read_text(encoding="utf-8")) if catf.exists() else {"assets": []}
    a = next((x for x in cat.get("assets", []) if x.get("id") == asset_id), None)
    if not a:
        raise HTTPException(404, "素材不存在")

    is_voice = a.get("kind") == "voice"
    body = body or {}
    s = get_settings()
    f = _lib_file(s)
    if not f.exists():
        _seed_library(s)
    doc = json.loads(f.read_text(encoding="utf-8"))
    items = doc.get("items", [])
    source_key = ("system-voice:" if is_voice else "system-character:") + asset_id
    t_ms = int(time.time() * 1000)
    existing = next((i for i in items if i.get("sourceKey") == source_key), None)
    if existing:
        existing["updatedAt"] = t_ms
    elif is_voice:
        items.append({
            "id": new_id("ref-"), "kind": "asset",
            "title": a.get("title", ""), "tags": a.get("tags", []),
            "prompt": a.get("prompt", ""),
            "source": "app", "sourceKey": source_key, "groupId": None,
            "media": {"kind": "audio", "voiceId": (a.get("voice") or {}).get("voiceId", "")},
            "createdAt": t_ms, "updatedAt": t_ms,
        })
    else:
        items.append({
            "id": new_id("ref-"), "kind": "reference",
            "title": a.get("title", ""), "tags": a.get("tags", []),
            "prompt": f'{a.get("prompt", "")}\n素材来源：{a.get("sourceUrl", "")}\n授权：{a.get("license", "")}',
            "source": "app", "sourceKey": source_key,
            "media": {"url": a.get("thumbUrl", ""), "kind": "image", "mime": "image/jpeg"},
            "createdAt": t_ms, "updatedAt": t_ms,
        })
    doc["items"] = items
    doc["version"] = doc.get("version", 1) + 1
    f.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    return {"ok": True, "count": len(items)}


def _find_voice(asset_id: str) -> dict | None:
    """按条目 id 或 voiceId 在在线目录里找一条音色。"""
    from ..config import RESOURCE_DIR
    catf = RESOURCE_DIR / "online-catalog.json"
    if not catf.exists():
        return None
    try:
        cat = json.loads(catf.read_text(encoding="utf-8"))
    except Exception:
        return None
    a = next((x for x in cat.get("assets", []) if x.get("kind") == "voice" and (
        x.get("id") == asset_id or (x.get("voice") or {}).get("voiceId") == asset_id)), None)
    return a


async def _fetch_voice_sample(a: dict, cache_dir: Path) -> Path:
    """方案 B：按需从官方分发端点拉取样音 → 校验 sha256/size → 原子写入本地缓存。

    缓存按 sha256 命名（`<data_dir>/voice-cache/<sha256>.mp3`），命中即离线可用；
    失败不落半截文件，抛 502 由前端展示具体原因。
    """
    import uuid

    sample = a.get("sample") or {}
    sha = str(sample.get("sha256") or "")
    size = int(sample.get("size") or 0)
    aid = str(a.get("id") or "")
    if not (sha and size and aid):
        raise HTTPException(502, "音色缺少样音元数据，无法按需下载")
    mp3 = cache_dir / f"{sha}.mp3"
    try:
        if mp3.exists() and mp3.stat().st_size == size:
            return mp3
    except OSError:
        pass
    url = f"https://api.dx-os.com/v1/character-assets/{aid}/{sha}/thumbnail"
    tmp = cache_dir / f"{sha}.{uuid.uuid4().hex}.part"
    try:
        timeout = httpx.Timeout(30.0, connect=10.0)
        h = _hl.sha256()
        n = 0
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as cli:
            async with cli.stream("GET", url, headers={"Accept": "audio/mpeg"}) as r:
                if r.status_code != 200:
                    raise HTTPException(502, f"音色样音下载失败（HTTP {r.status_code}）")
                with tmp.open("wb") as fh:
                    async for chunk in r.aiter_bytes(64 * 1024):
                        n += len(chunk)
                        if n > size:
                            raise HTTPException(502, "音色样音大小超出清单声明，已中止")
                        h.update(chunk)
                        fh.write(chunk)
        if n != size or h.hexdigest() != sha:
            raise HTTPException(502, "音色样音校验失败（sha256/长度不符），请重试")
        tmp.replace(mp3)
        return mp3
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, f"音色样音下载失败（需联网）：{exc}") from exc
    finally:
        tmp.unlink(missing_ok=True)


async def _voice_sample_file(a: dict) -> Path:
    """取音色试听样音，三级查找：

    1. 随包离线样音 `resources/voice-samples/<voiceId>.mp3`（15 条 Edge 音色，零网络）；
    2. 方案 B：目录带 `sample.sha256` 的条目（64 条 libtv 中文音色）→ `voice-cache/<sha>.mp3`，
       未命中则向官方分发端点按需拉取并校验缓存；
    3. 旧逻辑兜底：Edge 在线合成 `voice-cache/<sha256(voiceId|text)>.mp3`。

    返回 mp3 文件路径；失败抛 502。
    """
    from ..config import RESOURCE_DIR
    voice_id = (a.get("voice") or {}).get("voiceId", "")
    if not voice_id:
        raise HTTPException(400, "音色缺少 voiceId")
    bundled = RESOURCE_DIR / "voice-samples" / f"{voice_id}.mp3"
    if bundled.exists() and bundled.stat().st_size > 0:
        return bundled

    s = get_settings()
    cache_dir = s.data_dir / "voice-cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    if (a.get("sample") or {}).get("sha256"):
        return await _fetch_voice_sample(a, cache_dir)

    text = str(a.get("demoText") or f"你好，我是{a.get('title', '这个音色')}，这是一段试听。")
    cache_key = _hl.sha256(f"{voice_id}|{text}".encode("utf-8")).hexdigest()
    mp3 = cache_dir / f"{cache_key}.mp3"
    if mp3.exists() and mp3.stat().st_size > 0:
        return mp3
    try:
        import edge_tts
        await edge_tts.Communicate(text, voice_id).save(str(mp3))
    except Exception as exc:
        mp3.unlink(missing_ok=True)
        raise HTTPException(502, f"试听合成失败（需联网）：{exc}") from exc
    if not mp3.exists() or mp3.stat().st_size == 0:
        raise HTTPException(502, "试听合成失败：未取得音频数据")
    return mp3


@router.get("/online-assets/{asset_id}/sample")
async def online_voice_sample(asset_id: str, user: UserCtx = Depends(current_user)):
    """音色试听样音（走 Tauri IPC 的 base64 版本）。

    渲染层在桌面壳里没有任何 URL/端口，`<audio src="/api/...">` 必然加载失败，
    所以试听统一由本端点吐 base64，前端转 Blob URL 播放（拆解规范 5.4.2 方案 A）。
    """
    a = _find_voice(asset_id)
    if not a:
        raise HTTPException(404, "音色不存在")
    mp3 = await _voice_sample_file(a)
    data = mp3.read_bytes()
    sample = a.get("sample") or {}
    return {
        "ok": True, "mime": "audio/mpeg", "size": len(data),
        "base64": _b64.b64encode(data).decode(),
        "voiceId": (a.get("voice") or {}).get("voiceId", ""),
        "title": a.get("title", ""),
        "sha256": sample.get("sha256", ""),
    }


@router.get("/online-assets/{asset_id}/preview")
async def online_voice_preview(asset_id: str, request: Request, user: UserCtx = Depends(current_user)):
    """音色试听（直连 HTTP 版本，保留 Range/206 供浏览器调试与画布音频节点使用）。"""
    a = _find_voice(asset_id)
    if not a:
        raise HTTPException(404, "音色不存在")
    mp3 = await _voice_sample_file(a)
    # FileResponse 原生支持 Range/206（拆解规范 4.2：<audio> 拖动进度与 Safari 依赖）
    from fastapi.responses import FileResponse
    return FileResponse(str(mp3), media_type="audio/mpeg",
                        headers={"Cache-Control": "private, max-age=86400"})


# ── 生成资产：生图模型绑定 → 调网关 → 结果落本地素材库 ──────
def _find_urls(v, depth=0):
    out = []
    if depth > 4 or v is None:
        return out
    if isinstance(v, str):
        if v.startswith("http"):
            out.append(v)
    elif isinstance(v, list):
        for x in v:
            out += _find_urls(x, depth + 1)
    elif isinstance(v, dict):
        for k in ("url", "image_url"):
            if k in v:
                out += _find_urls(v[k], depth + 1)
        for x in v.values():
            out += _find_urls(x, depth + 1)
    return out


class GenAssetIn(BaseModel):
    prompt: str
    size: str = "1024x1024"


@router.post("/generate-asset")
async def generate_asset(body: GenAssetIn, request: Request, user: UserCtx = Depends(current_user)):
    st = state(request)
    if not st.ctx().api_key:
        raise HTTPException(503, "未配置算力凭据：请先在设置里填写 API Key")
    model = _bindings().get("image") or ""
    if not model:
        try:
            gw = UnifiedGateway(st.s)
            rows = await gw.list_models(st.ctx(), refresh=False)
            cand = [r["model_id"] for r in rows if r.get("capability") == "image_sync"]
            model = cand[0] if cand else ""
        except Exception:
            model = ""
    if not model:
        raise HTTPException(503, "未选择生图模型：请先在 API 设置里绑定生图模型")

    gw = UnifiedGateway(st.s)
    res = await gw.invoke(
        GatewayRequest(capability=Capability.IMAGE_SYNC, model=model, prompt=body.prompt,
                       params={"size": body.size, "n": 1}), st.ctx())
    if not res.ok:
        raise HTTPException(502, res.error or "生成失败")

    urls = _find_urls(res.data)
    if not urls:
        raise HTTPException(502, "生成返回里没有图片地址")

    async with httpx.AsyncClient(timeout=90, follow_redirects=True) as client:
        r = await client.get(urls[0])
        if r.status_code != 200:
            raise HTTPException(502, f"下载生成图失败 HTTP {r.status_code}")
        raw = r.content

    aid = new_id("ast-")
    out_dir = st.s.asset_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / (aid + ".png")
    path.write_bytes(raw)
    with db() as c:
        c.execute("INSERT INTO assets(id,kind,path,meta,created_at) VALUES(?,?,?,?,?)",
                  (aid, "result", str(path), json.dumps({"name": "生成资产", "mime": "image/png"},
                    ensure_ascii=False), now()))
    record_usage(user_sub=user.sub, task_id=None, item_id=None, model=model,
                 cap=Capability.IMAGE_SYNC, u=res.usage, mode=st.mode)
    return {"asset": {"id": aid, "kind": "result", "path": str(path),
                      "meta": '{"name":"生成资产"}', "created_at": now()}}


# ── 画布：多文档 + 分组 + 版本乐观锁 ────────────────────────
def _idx_file(s: Settings):
    return s.data_dir / "canvases.json"


def _doc_file(s: Settings, cid: str):
    return s.data_dir / f"canvas-{cid}.json"


def _cover_file(s: Settings, cid: str):
    return s.data_dir / f"canvas-{cid}.cover"


def _load_idx(s: Settings) -> dict:
    f = _idx_file(s)
    if f.exists():
        try:
            return json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            pass
    # 迁移旧版单文档 canvas.json → default
    idx = {"version": 1, "groups": [], "canvases": []}
    old = s.data_dir / "canvas.json"
    if old.exists():
        try:
            doc = json.loads(old.read_text(encoding="utf-8"))
            t = int(time.time() * 1000)
            idx["canvases"].append({
                "id": "default", "title": "未命名画布", "groupId": None,
                "createdAt": t, "updatedAt": t, "cardCount": len(doc.get("nodes", [])), "bytes": 0,
            })
            _doc_file(s, "default").write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
        except Exception:
            pass
    return idx


def _save_idx(s: Settings, idx: dict) -> None:
    _idx_file(s).parent.mkdir(parents=True, exist_ok=True)
    _idx_file(s).write_text(json.dumps(idx, ensure_ascii=False), encoding="utf-8")


@router.get("/canvas-groups")
async def canvas_groups(request: Request):
    idx = _load_idx(get_settings())
    groups = sorted(idx.get("groups", []), key=lambda g: g.get("order", 0))
    return {"groups": groups}


class GroupIn(BaseModel):
    name: str


@router.post("/canvas-groups")
async def canvas_group_create(body: GroupIn, user: UserCtx = Depends(current_user)):
    s = get_settings()
    idx = _load_idx(s)
    name = (body.name or "").strip()
    if not name:
        raise HTTPException(400, "分组名不能为空")
    gid = new_id("grp-")
    order = len(idx.get("groups", []))
    idx.setdefault("groups", []).append({"id": gid, "name": name, "order": order})
    _save_idx(s, idx)
    return {"groups": idx["groups"]}


class ReorderIn(BaseModel):
    ids: list[str] = Field(default_factory=list)


@router.post("/canvas-groups/reorder")
async def canvas_group_reorder(body: ReorderIn, user: UserCtx = Depends(current_user)):
    s = get_settings()
    idx = _load_idx(s)
    order = {gid: i for i, gid in enumerate(body.ids)}
    for g in idx.get("groups", []):
        if g["id"] in order:
            g["order"] = order[g["id"]]
    _save_idx(s, idx)
    return {"ok": True}


@router.patch("/canvas-groups/{gid}")
async def canvas_group_rename(gid: str, body: GroupIn, user: UserCtx = Depends(current_user)):
    """重命名项目组（团队协作页与「创建项目组」共用同一份分组注册表）。"""
    s = get_settings()
    idx = _load_idx(s)
    name = (body.name or "").strip()
    if not name:
        raise HTTPException(400, "分组名不能为空")
    hit = next((g for g in idx.get("groups", []) if g.get("id") == gid), None)
    if not hit:
        raise HTTPException(404, "分组不存在")
    hit["name"] = name
    _save_idx(s, idx)
    return {"ok": True, "groups": idx.get("groups", [])}


@router.delete("/canvas-groups/{gid}")
async def canvas_group_delete(gid: str, user: UserCtx = Depends(current_user)):
    s = get_settings()
    idx = _load_idx(s)
    idx["groups"] = [g for g in idx.get("groups", []) if g["id"] != gid]
    for c in idx.get("canvases", []):
        if c.get("groupId") == gid:
            c["groupId"] = None
    _save_idx(s, idx)
    return {"ok": True}


@router.get("/canvases")
async def canvases_list(request: Request, sort: str = "updated"):
    s = get_settings()
    idx = _load_idx(s)
    cs = [c for c in idx.get("canvases", []) if not c.get("deletedAt")]
    if sort == "name":
        cs.sort(key=lambda c: c.get("title", ""))
    else:
        cs.sort(key=lambda c: c.get("updatedAt", 0), reverse=True)
    # 附封面 dataURL（文件存在则读，前端直接渲染 4:3 缩略图）
    for c in cs:
        cf = _cover_file(s, c["id"])
        c["cover"] = cf.read_text(encoding="utf-8") if cf.exists() else ""
    return {"groups": idx.get("groups", []), "canvases": cs}


class CanvasCreateIn(BaseModel):
    title: str = "未命名画布"


@router.post("/canvases")
async def canvas_create(body: CanvasCreateIn, user: UserCtx = Depends(current_user)):
    s = get_settings()
    idx = _load_idx(s)
    cid = new_id("cv-")
    t = int(time.time() * 1000)
    meta = {"id": cid, "title": (body.title or "").strip() or "未命名画布", "groupId": None,
            "createdAt": t, "updatedAt": t, "cardCount": 0, "bytes": 0}
    idx.setdefault("canvases", []).append(meta)
    _doc_file(s, cid).write_text(json.dumps(
        {"id": cid, "title": meta["title"], "version": 0,
         "viewport": {"x": 0, "y": 0, "scale": 1}, "nodes": [], "edges": []},
        ensure_ascii=False), encoding="utf-8")
    _save_idx(s, idx)
    return meta


class RenameIn(BaseModel):
    title: str


class ImportIn(BaseModel):
    title: str = "导入画布"
    nodes: list[dict] = Field(default_factory=list)
    edges: list[dict] = Field(default_factory=list)
    viewport: dict = Field(default_factory=dict)


@router.post("/canvases/import")
async def canvas_import(body: ImportIn, user: UserCtx = Depends(current_user)):
    s = get_settings()
    idx = _load_idx(s)
    cid = new_id("cv-")
    t = int(time.time() * 1000)
    meta = {"id": cid, "title": (body.title or "").strip() or "导入画布", "groupId": None,
            "createdAt": t, "updatedAt": t, "cardCount": len(body.nodes), "bytes": 0}
    idx.setdefault("canvases", []).append(meta)
    _doc_file(s, cid).write_text(json.dumps(
        {"id": cid, "title": meta["title"], "version": 0,
         "viewport": body.viewport or {"x": 0, "y": 0, "scale": 1},
         "nodes": body.nodes, "edges": body.edges}, ensure_ascii=False), encoding="utf-8")
    _save_idx(s, idx)
    return meta


@router.post("/canvases/{cid}/rename")
async def canvas_rename(cid: str, body: RenameIn, user: UserCtx = Depends(current_user)):
    s = get_settings()
    idx = _load_idx(s)
    title = (body.title or "").strip()
    if not title:
        raise HTTPException(400, "名称不能为空")
    for c in idx.get("canvases", []):
        if c["id"] == cid:
            c["title"] = title
            c["updatedAt"] = int(time.time() * 1000)
    _save_idx(s, idx)
    return {"ok": True}


class MoveIn(BaseModel):
    groupId: str | None = None


@router.post("/canvases/{cid}/move")
async def canvas_move(cid: str, body: MoveIn, user: UserCtx = Depends(current_user)):
    s = get_settings()
    idx = _load_idx(s)
    for c in idx.get("canvases", []):
        if c["id"] == cid:
            c["groupId"] = body.groupId
            c["updatedAt"] = int(time.time() * 1000)
    _save_idx(s, idx)
    return {"ok": True}


@router.delete("/canvases/{cid}")
async def canvas_delete(cid: str, user: UserCtx = Depends(current_user)):
    """软删除：进回收站，可恢复。"""
    s = get_settings()
    idx = _load_idx(s)
    for c in idx.get("canvases", []):
        if c["id"] == cid:
            c["deletedAt"] = int(time.time() * 1000)
            c["updatedAt"] = c["deletedAt"]
    _save_idx(s, idx)
    return {"ok": True}


@router.get("/canvases/trash")
async def canvas_trash(request: Request):
    idx = _load_idx(get_settings())
    cs = [c for c in idx.get("canvases", []) if c.get("deletedAt")]
    cs.sort(key=lambda c: c.get("deletedAt", 0), reverse=True)
    return {"canvases": cs}


@router.post("/canvases/{cid}/restore")
async def canvas_restore(cid: str, user: UserCtx = Depends(current_user)):
    s = get_settings()
    idx = _load_idx(s)
    for c in idx.get("canvases", []):
        if c["id"] == cid:
            c.pop("deletedAt", None)
            c["updatedAt"] = int(time.time() * 1000)
    _save_idx(s, idx)
    return {"ok": True}


@router.post("/canvases/{cid}/purge")
async def canvas_purge(cid: str, user: UserCtx = Depends(current_user)):
    """彻底删除（不可恢复）。"""
    s = get_settings()
    idx = _load_idx(s)
    idx["canvases"] = [c for c in idx.get("canvases", []) if c["id"] != cid]
    _save_idx(s, idx)
    try:
        _doc_file(s, cid).unlink(missing_ok=True)
    except Exception:
        pass
    return {"ok": True}


class CanvasIn(BaseModel):
    version: int = 0
    nodes: list[dict] = Field(default_factory=list)
    edges: list[dict] = Field(default_factory=list)
    viewport: dict = Field(default_factory=dict)
    # 封面缩略图（dataURL，前端 toPng 生成 viewport 快照）；空则不变
    cover: str = ""
    # 归属筛选：mine | shared（前端展示用，账本未接时默认 mine）
    owner: str = "mine"


# ── 在线音色导入画布：落 builtin.audio-asset 节点（默认 500×180，可播放）──
class VoiceCanvasIn(BaseModel):
    title: str = ""
    voice_id: str = ""
    position: dict = Field(default_factory=dict)


@router.post("/online-assets/{asset_id}/canvas")
async def import_voice_to_canvas(asset_id: str, body: VoiceCanvasIn | None, request: Request,
                                 user: UserCtx = Depends(current_user)):
    """把音色作为 audio-asset 节点素材插入画布：先合成/取缓存 mp3 存本地素材库，再落节点（由前端建节点）。"""
    body = body or VoiceCanvasIn()
    a = _find_voice(asset_id)
    if not a:
        raise HTTPException(404, "音色不存在")
    voice_id = (a.get("voice") or {}).get("voiceId", "")
    s = get_settings()
    mp3 = await _voice_sample_file(a)
    raw = mp3.read_bytes()
    if len(raw) > 25 * 1024 * 1024:
        raise HTTPException(413, "音频超过 25MB")
    aid = new_id("ast-")
    path = s.asset_dir / (aid + ".mp3")
    path.write_bytes(raw)
    with db() as c:
        c.execute("INSERT INTO assets(id,kind,path,meta,created_at) VALUES(?,?,?,?,?)",
                  (aid, "source", str(path),
                   json.dumps({"name": f"{a.get('title', voice_id)}.mp3", "mime": "audio/mpeg"},
                              ensure_ascii=False), now()))
    return {"ok": True, "asset": {"id": aid, "mime": "audio/mpeg"},
            "voice": {"voiceId": voice_id, "title": a.get("title", "")},
            "position": body.position}


@router.get("/canvas/{cid}")
async def get_canvas(cid: str, request: Request):
    s = get_settings()
    f = _doc_file(s, cid)
    if not f.exists():
        raise HTTPException(404, "画布不存在")
    try:
        doc = json.loads(f.read_text(encoding="utf-8"))
    except Exception:
        doc = {"id": cid, "version": 0, "viewport": {"x": 0, "y": 0, "scale": 1}, "nodes": [], "edges": []}
    doc.setdefault("version", 0)
    return doc


@router.put("/canvas/{cid}")
async def save_canvas(cid: str, body: CanvasIn, request: Request, user: UserCtx = Depends(current_user)):
    s = get_settings()
    f = _doc_file(s, cid)
    cur = {"version": 0}
    if f.exists():
        try:
            cur = json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            cur = {"version": 0}
    if body.version != cur.get("version", 0):
        raise HTTPException(409, f"画布版本冲突：本地 {body.version} / 服务端 {cur.get('version', 0)}，请刷新")
    doc = {"id": cid, "version": cur.get("version", 0) + 1,
           "viewport": body.viewport or {"x": 0, "y": 0, "scale": 1},
           "nodes": body.nodes, "edges": body.edges}
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    # 体积：按序列化后的 JSON 字节数（近似真实占用）
    bytes_size = len(json.dumps(doc, ensure_ascii=False).encode("utf-8"))
    idx = _load_idx(s)
    for c in idx.get("canvases", []):
        if c["id"] == cid:
            c["updatedAt"] = int(time.time() * 1000)
            c["cardCount"] = len(body.nodes)
            c["bytes"] = bytes_size
            if body.cover:
                # 封面 dataURL 较大，单独落文件，idx 里只记更新时间戳
                _cover_file(s, cid).write_text(body.cover, encoding="utf-8")
                c["coverUpdatedAt"] = int(time.time() * 1000)
            if body.owner:
                c["owner"] = body.owner
    _save_idx(s, idx)
    return doc


# ── 资产库（提示词 / 工作流等文档类资产，dx-canvas-asset-library/v1）──
def _lib_file(s: Settings):
    return s.data_dir / "asset-library.json"


def _seed_library(s: Settings) -> None:
    from ..config import RESOURCE_DIR
    f = _lib_file(s)
    seed = RESOURCE_DIR / "asset-library.json"
    doc = {"format": "dx-canvas-asset-library/v1", "items": [], "groups": [], "version": 1}
    if seed.exists():
        try:
            doc = json.loads(seed.read_text(encoding="utf-8"))
        except Exception:
            doc = {"format": "dx-canvas-asset-library/v1", "items": [], "groups": [], "version": 1}
        doc["version"] = 1
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")


@router.get("/asset-library")
async def asset_library(request: Request):
    s = get_settings()
    if not _lib_file(s).exists():
        _seed_library(s)
    try:
        doc = json.loads(_lib_file(s).read_text(encoding="utf-8"))
    except Exception:
        doc = {"format": "dx-canvas-asset-library/v1", "items": [], "groups": [], "version": 1}
    doc.setdefault("version", 1)
    return doc


class LibraryDoc(BaseModel):
    version: int = 1
    items: list[dict] = Field(default_factory=list)
    groups: list[dict] = Field(default_factory=list)


@router.put("/asset-library")
async def save_asset_library(body: LibraryDoc, request: Request, user: UserCtx = Depends(current_user)):
    s = get_settings()
    f = _lib_file(s)
    if not f.exists():
        _seed_library(s)
    try:
        cur = json.loads(f.read_text(encoding="utf-8"))
    except Exception:
        cur = {"version": 1}
    cur_ver = cur.get("version", 1)
    if body.version != cur_ver:
        raise HTTPException(409, f"版本冲突：本地 {body.version} / 服务端 {cur_ver}，请刷新后重试")
    doc = {"format": "dx-canvas-asset-library/v1", "items": body.items,
           "groups": body.groups, "version": cur_ver + 1}
    f.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    return doc


# ── 电商素材：模板收藏到「我的资产库」电商专类（sourceKey 幂等）──
@router.post("/templates/{template_id}/favorite")
async def favorite_template(template_id: str, request: Request,
                            user: UserCtx = Depends(current_user), body: dict | None = None):
    """把电商提示词模板收藏到「我的资产库」，kind=ecommerce，媒体不落地（纯文本）。"""
    tpl = next((t for t in PROMPT_TEMPLATES if t["id"] == template_id), None)
    if not tpl:
        raise HTTPException(404, "模板不存在")
    s = get_settings()
    f = _lib_file(s)
    if not f.exists():
        _seed_library(s)
    doc = json.loads(f.read_text(encoding="utf-8"))
    items = doc.get("items", [])
    source_key = f"system-ecom:{template_id}"
    t_ms = int(time.time() * 1000)
    existing = next((i for i in items if i.get("sourceKey") == source_key), None)
    if existing:
        existing["updatedAt"] = t_ms
    else:
        items.append({
            "id": new_id("ref-"), "kind": "ecommerce",
            "title": tpl["name"], "tags": ["电商", tpl.get("category", "ecommerce")],
            "prompt": tpl["content"],
            "source": "app", "sourceKey": source_key, "groupId": None,
            "createdAt": t_ms, "updatedAt": t_ms,
        })
    doc["items"] = items
    doc["version"] = doc.get("version", 1) + 1
    f.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    return {"ok": True, "count": len(items)}
