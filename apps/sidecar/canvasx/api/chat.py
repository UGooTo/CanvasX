"""AI 对话中心（docs/14）· P1/P2：会话 CRUD + 非流式 + SSE 流式文本对话。

- 会话/消息/附件落 SQLite（schema.sql 增量，init_db 幂等）。
- 文本对话走 UnifiedGateway CHAT 能力（messages 透传）。
- P2 流式：POST /stream → SSE（data: {json}），流式结束后一次性落
  assistant 消息 + usage 记账；客户端断开则落已生成的部分文本。
- 自动标题：会话首条用户消息截前 30 字。
"""
from __future__ import annotations

import base64 as _b64
import hashlib as _hl
import json
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from ..auth import UserCtx, current_user
from ..config import RESOURCE_DIR
from ..db import db, execute, fetchall, fetchone, new_id, now
from ..gateway import Capability, GatewayRequest, UnifiedGateway, normalize, record_usage
from .. import chat_media

router = APIRouter(prefix="/api/chat")

_IMG_MIMES = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}


def _state(request: Request):
    from .routes import state  # 复用进程内 AppState（api_key 内存态）
    return state(request)


def _est_tokens(s: str) -> int:
    """粗略 token 估算：中文约 1 字 1 token，英文约 4 字符 1 token，折中按 len/2。"""
    return max(1, len(s or "") // 2)


# 上下文预算：约 8k tokens（留给回复空间，超了丢最老，最省算力的滑动窗口）
_CONTEXT_BUDGET = 8000


def _build_context(conv: dict, cid: str) -> list[dict[str, Any]]:
    """最近文本消息 + 专家/技能 system 注入 + 附件本地摘要（滑动窗口截断，守算力最小化）。

    - 消息从新到旧累加，超 8k tokens 预算则丢弃更早的（避免每轮全量重发）；
    - 专家/技能/附件是零算力的 system 注入，始终保留。
    """
    hist = fetchall(
        "SELECT role,content FROM messages WHERE conv_id=? AND kind='text' ORDER BY created_at DESC LIMIT 40",
        (cid,))
    messages: list[dict[str, Any]] = [{"role": m["role"], "content": m["content"]} for m in reversed(hist)]
    # 滑动窗口：从新到旧保留，超出预算丢弃更早的（首条用户消息尽量保留，承载标题语义）
    budget = _CONTEXT_BUDGET
    kept: list[dict[str, Any]] = []
    dropped = False
    for m in reversed(messages):  # 从新到旧
        cost = _est_tokens(m["content"])
        if budget - cost >= 0:
            kept.insert(0, m)
            budget -= cost
        else:
            dropped = True
    if dropped:
        kept.insert(0, {"role": "system", "content": "（更早的对话已因长度限制省略，请基于当前上下文回答）"})
    messages = kept
    if conv.get("expert"):
        from ..config import RESOURCE_DIR
        try:
            if (RESOURCE_DIR / "experts.json").exists():
                experts = json.loads((RESOURCE_DIR / "experts.json").read_text(encoding="utf-8"))
                exp = next((e for e in experts if e["id"] == conv["expert"]), {})
                if exp.get("system"):
                    messages.insert(0, {"role": "system", "content": exp["system"]})
        except Exception:
            pass
    # 勾选的技能 system 片段注入（纯提示词挂载，零算力）
    try:
        skill_ids = json.loads(conv.get("skills") or "[]")
        if skill_ids and (RESOURCE_DIR / "skills.json").exists():
            skills = json.loads((RESOURCE_DIR / "skills.json").read_text(encoding="utf-8"))
            frags = [s["system"] for s in skills if s.get("id") in skill_ids and s.get("system")]
            if frags:
                messages.insert(0, {"role": "system", "content": "已启用技能指令：\n" + "\n".join(frags)})
    except Exception:
        pass
    # 附件本地摘要注入（文档文本 / 图片视觉描述）：零额外算力，让对话"知道"附件内容
    atts = fetchall(
        "SELECT ca.kind,ca.summary,a.meta FROM conversation_attachments ca JOIN assets a ON ca.asset_id=a.id "
        "WHERE ca.conv_id=? AND ca.summary IS NOT NULL AND ca.summary != '' ORDER BY ca.created_at ASC LIMIT 10",
        (cid,))
    if atts:
        parts = []
        for a in atts:
            name = "附件"
            try:
                name = json.loads(a["meta"] or "{}").get("name", "附件")
            except Exception:
                pass
            tag = "图片" if a["kind"] == "image" else "文档"
            parts.append(f"【{tag}《{name}》】\n{a['summary'][:1500]}")
        if parts:
            messages.insert(0, {"role": "system", "content": "以下是用户上传的附件内容摘要：\n\n" + "\n\n".join(parts)})
    return messages


def _sse(obj: dict[str, Any]) -> str:
    """SSE 单事件：data: {json}\n\n。"""
    return f"data: {json.dumps(obj, ensure_ascii=False)}\n\n"


def _save_user_message(cid: str, content: str) -> None:
    """落用户消息 + 自动标题（首条截前 30 字）/ updated_at 刷新。"""
    t = now()
    execute("INSERT INTO messages(id,conv_id,role,kind,content,created_at) VALUES(?,?,?,?,?,?)",
            (new_id("m-"), cid, "user", "text", content, t))
    count = fetchone("SELECT COUNT(*) AS n FROM messages WHERE conv_id=?", (cid,))["n"]
    if count == 1:
        title = content.replace("\n", " ")[:30]
        execute("UPDATE conversations SET title=?, updated_at=? WHERE id=?", (title, t, cid))
    else:
        execute("UPDATE conversations SET updated_at=? WHERE id=?", (t, cid))


def _resolve_model(request: Request, model: str) -> str:
    """空 model 取设置绑定 chat 模型；无绑定 → 400。"""
    from .routes import _bindings
    m = model or _bindings().get("chat") or ""
    if not m:
        raise HTTPException(400, "未绑定聊天模型，请先在设置里绑定")
    return m


class ConvIn(BaseModel):
    title: str = "新对话"
    mode: str = "text"          # text | image | batch
    expert: str = ""
    skills: list[str] = Field(default_factory=list)


class ConvPatch(BaseModel):
    title: str | None = None
    mode: str | None = None
    expert: str | None = None
    skills: list[str] | None = None


class MsgIn(BaseModel):
    content: str
    model: str = ""             # 空 = 取设置绑定 chat 模型
    attachments: list[str] = Field(default_factory=list)  # asset_id 列表（P3 用）


@router.get("/conversations")
async def list_conversations(user: UserCtx = Depends(current_user)):
    rows = fetchall(
        "SELECT id,title,mode,expert,skills,created_at,updated_at FROM conversations "
        "WHERE user_sub=? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 200",
        (user.sub,))
    return {"conversations": rows}


@router.post("/conversations")
async def create_conversation(body: ConvIn, user: UserCtx = Depends(current_user)):
    cid = new_id("c-")
    t = now()
    execute(
        "INSERT INTO conversations(id,user_sub,title,mode,expert,skills,context,created_at,updated_at) "
        "VALUES(?,?,?,?,?,?,?,?,?)",
        (cid, user.sub, body.title, body.mode, body.expert, json.dumps(body.skills, ensure_ascii=False), "[]", t, t))
    return {"id": cid, "title": body.title, "mode": body.mode, "expert": body.expert, "skills": body.skills}


@router.patch("/conversations/{cid}")
async def patch_conversation(cid: str, body: ConvPatch, user: UserCtx = Depends(current_user)):
    row = fetchone("SELECT * FROM conversations WHERE id=? AND user_sub=? AND deleted_at IS NULL", (cid, user.sub))
    if not row:
        raise HTTPException(404, "会话不存在")
    sets, args = [], []
    if body.title is not None:
        sets.append("title=?"); args.append(body.title)
    if body.mode is not None:
        sets.append("mode=?"); args.append(body.mode)
    if body.expert is not None:
        sets.append("expert=?"); args.append(body.expert)
    if body.skills is not None:
        sets.append("skills=?"); args.append(json.dumps(body.skills, ensure_ascii=False))
    if sets:
        sets.append("updated_at=?"); args.append(now())
        execute(f"UPDATE conversations SET {', '.join(sets)} WHERE id=?", (*args, cid))
    return {"ok": True}


@router.delete("/conversations/{cid}")
async def delete_conversation(cid: str, user: UserCtx = Depends(current_user)):
    row = fetchone("SELECT id FROM conversations WHERE id=? AND user_sub=? AND deleted_at IS NULL", (cid, user.sub))
    if not row:
        raise HTTPException(404, "会话不存在")
    execute("UPDATE conversations SET deleted_at=? WHERE id=?", (now(), cid))
    return {"ok": True}


@router.get("/conversations/{cid}/messages")
async def list_messages(cid: str, user: UserCtx = Depends(current_user)):
    row = fetchone("SELECT id FROM conversations WHERE id=? AND user_sub=? AND deleted_at IS NULL", (cid, user.sub))
    if not row:
        raise HTTPException(404, "会话不存在")
    rows = fetchall(
        "SELECT id,role,kind,content,usage,created_at FROM messages WHERE conv_id=? ORDER BY created_at ASC LIMIT 500",
        (cid,))
    return {"messages": rows}


@router.post("/conversations/{cid}/messages")
async def send_message(cid: str, body: MsgIn, request: Request, user: UserCtx = Depends(current_user)):
    conv = fetchone("SELECT * FROM conversations WHERE id=? AND user_sub=? AND deleted_at IS NULL", (cid, user.sub))
    if not conv:
        raise HTTPException(404, "会话不存在")
    content = body.content.strip()
    if not content:
        raise HTTPException(400, "消息不能为空")

    # 1) 落用户消息（含自动标题）
    _save_user_message(cid, content)

    # 2) 组装上下文（最近 20 条，只带 role/content；专家 system 注入）
    messages: list[dict[str, Any]] = _build_context(conv, cid)

    # 3) 调网关（非流式）
    st = _state(request)
    if not st.ctx().api_key:
        raise HTTPException(503, "未配置算力凭据，请先在设置里填写 API Key")
    model = _resolve_model(request, body.model)
    gw = UnifiedGateway(st.s)
    res = await gw.invoke(
        GatewayRequest(capability=Capability.CHAT, model=model, messages=messages),
        st.ctx(),
    )
    if not res.ok:
        execute("INSERT INTO messages(id,conv_id,role,kind,content,created_at) VALUES(?,?,?,?,?,?)",
                (new_id("m-"), cid, "assistant", "error", res.error, now()))
        return {"ok": False, "error": res.error}
    reply = str(res.data or "")
    execute("INSERT INTO messages(id,conv_id,role,kind,content,usage,created_at) VALUES(?,?,?,?,?,?,?)",
            (new_id("m-"), cid, "assistant", "text", reply, json.dumps(res.usage.raw, ensure_ascii=False), now()))
    record_usage(user_sub=user.sub, task_id=None, item_id=None, model=model, cap=Capability.CHAT, u=res.usage, mode=st.mode)
    return {"ok": True, "reply": reply, "usage": res.usage.raw, "model": model}


class StreamIn(BaseModel):
    cid: str
    content: str
    model: str = ""


@router.post("/stream")
async def chat_stream(body: StreamIn, request: Request, user: UserCtx = Depends(current_user)):
    """P2 SSE 流式：Rust Channel 透传，事件 JSON 形如 {"delta": "..."} / {"done": true, "usage": {...}} / {"error": "..."}。

    - 用户消息先落库（与 send_message 同规则，含自动标题）；
    - 结束后一次性落 assistant 消息 + usage 记账；客户端中途断开（停止生成）
      也落已生成的部分文本（kind='text'），若出错则落 error 消息。
    """
    conv = fetchone("SELECT * FROM conversations WHERE id=? AND user_sub=? AND deleted_at IS NULL", (body.cid, user.sub))
    if not conv:
        raise HTTPException(404, "会话不存在")
    content = body.content.strip()
    if not content:
        raise HTTPException(400, "消息不能为空")

    st = _state(request)
    # 对话批量任务（docs/17）：待确认参数走对话内确认/抽取；运行中识别取消
    try:
        from ..chatbatch import service as cb_service
        handled = await cb_service.handle_auto_stream(body.cid, content, body.model, st, user, conv)
        if handled is not None:
            return handled
        auto_ctx = cb_service.progress_context(body.cid, user.sub)
    except HTTPException:
        raise
    except Exception:
        auto_ctx = ""
    if not st.ctx().api_key:
        raise HTTPException(503, "未配置算力凭据，请先在设置里填写 API Key")
    model = _resolve_model(request, body.model)
    _save_user_message(body.cid, content)
    messages = _build_context(conv, body.cid)
    if auto_ctx:
        messages.append({"role": "system", "content": auto_ctx.strip()})

    async def gen():
        chunks: list[str] = []
        usage: dict[str, Any] = {}
        error = ""
        try:
            gw = UnifiedGateway(st.s)
            async for ev in gw.stream(
                GatewayRequest(capability=Capability.CHAT, model=model, messages=messages),
                st.ctx(),
            ):
                if await request.is_disconnected():
                    # 客户端停止生成：落已生成部分后中断上游
                    break
                if ev.error:
                    error = ev.error
                    yield _sse({"error": error})
                    break
                if ev.delta:
                    chunks.append(ev.delta)
                    yield _sse({"delta": ev.delta})
                if ev.usage:
                    usage = ev.usage
            yield _sse({"done": True, "usage": usage})
        finally:
            # 流结束/断开/异常统一落库：优先 error，其次部分文本，再次「（空回复）」
            text = "".join(chunks)
            t = now()
            u = normalize(usage) if usage else None
            if error:
                execute("INSERT INTO messages(id,conv_id,role,kind,content,created_at) VALUES(?,?,?,?,?,?)",
                        (new_id("m-"), body.cid, "assistant", "error", error, t))
                return
            if not text:
                text = "（空回复）"
            execute(
                "INSERT INTO messages(id,conv_id,role,kind,content,usage,created_at) VALUES(?,?,?,?,?,?,?)",
                (new_id("m-"), body.cid, "assistant", "text", text,
                 json.dumps(usage, ensure_ascii=False) if usage else None, t))
            # 有 usage 才记账，避免重复扣（部分模型不带 usage）
            if u is not None and (u.prompt_tokens or u.completion_tokens):
                record_usage(user_sub=user.sub, task_id=None, item_id=None, model=model,
                             cap=Capability.CHAT, u=u, mode=st.mode)

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


# ── P3 专家 / 技能资源 ──────────────────────────────────────
@router.get("/experts")
async def list_experts():
    """预设专家（resources/experts.json），纯注册表读取，零算力。"""
    try:
        return {"experts": json.loads((RESOURCE_DIR / "experts.json").read_text(encoding="utf-8"))}
    except Exception:
        return {"experts": []}


@router.get("/skills")
async def list_skills():
    """预装通用技能（resources/skills.json），纯提示词级，零算力。"""
    try:
        return {"skills": json.loads((RESOURCE_DIR / "skills.json").read_text(encoding="utf-8"))}
    except Exception:
        return {"skills": []}


# ── P3 附件上传 / 分析 ──────────────────────────────────────
class AttachIn(BaseModel):
    cid: str
    name: str = "未命名"
    mime: str = "application/octet-stream"
    data_base64: str = ""


@router.post("/attachments")
async def upload_attachment(body: AttachIn, request: Request, user: UserCtx = Depends(current_user)):
    """附件上传：图片压缩、文档本地抽取（零算力），落 assets + conversation_attachments。

    - 图片：压缩到长边 ≤768，存 assets，summary 留空（等 /analyze 视觉兜底）。
    - 文档：本地抽文本存 summary，抽不出（扫描件）则 summary 空、后续走视觉。
    """
    conv = fetchone("SELECT id FROM conversations WHERE id=? AND user_sub=? AND deleted_at IS NULL", (body.cid, user.sub))
    if not conv:
        raise HTTPException(404, "会话不存在")
    if not body.data_base64:
        raise HTTPException(400, "缺少文件内容")
    try:
        raw = _b64.b64decode(body.data_base64)
    except Exception as exc:
        raise HTTPException(400, f"文件内容不是合法 base64: {exc}") from exc
    if len(raw) > 64 * 1024 * 1024:
        raise HTTPException(413, "单个文件不能超过 64MB")

    st = _state(request)
    s = st.s
    name = body.name or "未命名"
    ext = Path(name).suffix.lower()

    kind = "image" if body.mime.startswith("image/") else "document"
    summary = ""
    store_mime = body.mime

    if kind == "image":
        raw, store_mime = chat_media.compress_image(raw, body.mime)
    else:
        summary = chat_media.extract_document(name, raw)

    aid = new_id("ast-")
    out_dir = s.asset_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    fname = aid + (_IMG_MIMES.get(store_mime, ".bin" if kind == "image" else (ext or ".bin")))
    path = out_dir / fname
    path.write_bytes(raw)

    with db() as c:
        c.execute("INSERT INTO assets(id,kind,path,meta,created_at) VALUES(?,?,?,?,?)",
                  (aid, "source", str(path), json.dumps({"name": name, "mime": store_mime}, ensure_ascii=False), now()))
        c.execute(
            "INSERT INTO conversation_attachments(id,conv_id,asset_id,kind,summary,created_at) VALUES(?,?,?,?,?,?)",
            (new_id("att-"), body.cid, aid, kind, summary or None, now()))
    return {"attachment": {"id": aid, "kind": kind, "name": name, "mime": store_mime,
                           "summary": summary[:2000], "has_text": bool(summary.strip())}}


@router.get("/conversations/{cid}/attachments")
async def list_attachments(cid: str, user: UserCtx = Depends(current_user)):
    rows = fetchall(
        "SELECT ca.id,ca.kind,ca.summary,ca.created_at,a.id AS asset_id,a.meta "
        "FROM conversation_attachments ca JOIN assets a ON ca.asset_id=a.id "
        "WHERE ca.conv_id=? ORDER BY ca.created_at ASC", (cid,))
    out = []
    for r in rows:
        meta = {}
        try:
            meta = json.loads(r["meta"] or "{}")
        except Exception:
            pass
        out.append({"id": r["asset_id"], "kind": r["kind"], "name": meta.get("name", "附件"),
                    "mime": meta.get("mime", ""), "summary": r["summary"], "created_at": r["created_at"]})
    return {"attachments": out}


class AnalyzeIn(BaseModel):
    cid: str
    asset_id: str = ""
    question: str = ""


@router.post("/analyze")
async def analyze_attachment(body: AnalyzeIn, request: Request, user: UserCtx = Depends(current_user)):
    """附件分析：文档有本地文本 → 纯文本问答（零算力）；图片/扫描件 → 视觉模型（压缩后）。"""
    conv = fetchone("SELECT id FROM conversations WHERE id=? AND user_sub=? AND deleted_at IS NULL", (body.cid, user.sub))
    if not conv:
        raise HTTPException(404, "会话不存在")
    row = fetchone(
        "SELECT ca.kind,ca.summary,a.path,a.meta FROM conversation_attachments ca "
        "JOIN assets a ON ca.asset_id=a.id WHERE ca.asset_id=? AND ca.conv_id=?", (body.asset_id, body.cid))
    if not row:
        raise HTTPException(404, "附件不存在")
    st = _state(request)
    if not st.ctx().api_key:
        raise HTTPException(503, "未配置算力凭据，请先在设置里填写 API Key")

    question = body.question.strip() or "请分析这个附件的内容"
    kind, summary = row["kind"], (row["summary"] or "").strip()
    meta = {}
    try:
        meta = json.loads(row["meta"] or "{}")
    except Exception:
        pass

    # 1) 文档已有本地文本 → 纯文本问答（chat 模型，零视觉成本）
    if kind == "document" and summary:
        model = _resolve_model(request, "")
        prompt = f"以下是附件《{meta.get('name', '文档')}》的文本内容：\n\n{summary[:6000]}\n\n用户问题：{question}\n请基于附件内容回答。"
        res = await UnifiedGateway(st.s).invoke(
            GatewayRequest(capability=Capability.CHAT, model=model, prompt=prompt), st.ctx())
        if not res.ok:
            return {"ok": False, "error": res.error}
        record_usage(user_sub=user.sub, task_id=None, item_id=None, model=model,
                     cap=Capability.CHAT, u=res.usage, mode=st.mode)
        return {"ok": True, "answer": str(res.data or ""), "via": "text"}

    # 2) 图片 / 扫描件 → 视觉模型（多模态 content 数组）
    p = Path(row["path"])
    if not p.exists():
        raise HTTPException(404, "附件文件已丢失")
    raw, mime = chat_media.compress_image(p.read_bytes(), meta.get("mime", "image/jpeg"))
    data_url = f"data:{mime};base64," + _b64.b64encode(raw).decode()
    model = _resolve_vision(request)
    messages = [{
        "role": "user",
        "content": [
            {"type": "text", "text": question},
            {"type": "image_url", "image_url": {"url": data_url}},
        ],
    }]
    res = await UnifiedGateway(st.s).invoke(
        GatewayRequest(capability=Capability.CHAT, model=model, messages=messages), st.ctx())
    if not res.ok:
        return {"ok": False, "error": res.error}
    answer = str(res.data or "")
    record_usage(user_sub=user.sub, task_id=None, item_id=None, model=model,
                 cap=Capability.CHAT, u=res.usage, mode=st.mode)
    # 视觉结果写回 summary 缓存：同附件二次引用不重复调视觉（算力最小化 #2）
    if kind == "image":
        execute("UPDATE conversation_attachments SET summary=? WHERE asset_id=? AND conv_id=?",
                (answer[:4000], body.asset_id, body.cid))
    return {"ok": True, "answer": answer, "via": "vision", "model": model}


def _resolve_vision(request: Request) -> str:
    """视觉模型：优先设置绑定 model.vision，其次回退 chat 绑定。"""
    from .routes import _bindings
    m = _bindings().get("vision") or _bindings().get("chat") or ""
    if not m:
        raise HTTPException(400, "未绑定视觉/聊天模型，请先在设置里绑定")
    return m


# ── P4 图片生成 ─────────────────────────────────────────────
class GenImageIn(BaseModel):
    cid: str
    prompt: str
    n: int = 1                 # 1–4
    size: str = "1024x1024"
    images: list[str] = Field(default_factory=list)  # 参考图 base64（图生图/套图变体）


@router.post("/generate-image")
async def generate_image(body: GenImageIn, request: Request, user: UserCtx = Depends(current_user)):
    """对话内图片生成：文生图 / 参考图套图（1–4 张），走 IMAGE_SYNC，结果落资产库 + 消息。"""
    conv = fetchone("SELECT id FROM conversations WHERE id=? AND user_sub=? AND deleted_at IS NULL", (body.cid, user.sub))
    if not conv:
        raise HTTPException(404, "会话不存在")
    if not body.prompt.strip():
        raise HTTPException(400, "提示词不能为空")
    st = _state(request)
    if not st.ctx().api_key:
        raise HTTPException(503, "未配置算力凭据，请先在设置里填写 API Key")
    model = _bindings_image(request)
    if not model:
        raise HTTPException(400, "未绑定生图模型，请先在设置里绑定")
    n = max(1, min(4, int(body.n or 1)))

    params: dict[str, Any] = {"size": body.size, "n": n}
    images = [i for i in body.images if i][:4]
    if images:
        # 参考图：压缩后再送，省 token（裸 base64 或 dataURL 统一转裸 base64）
        images = [_norm_ref(i) for i in images]

    # 结果缓存（算力最小化 #7）：纯文生图（无参考图）命中 7 天内缓存直接复用，不调上游不扣费
    cache_hash = _hl.sha256(f"{model}|{body.size}|{body.prompt}".encode("utf-8")).hexdigest()
    if not images:
        hit = fetchone(
            "SELECT result FROM generation_cache WHERE user_sub=? AND capability='image_sync' AND hash=? "
            "AND created_at >= ? ORDER BY created_at DESC LIMIT 1",
            (user.sub, cache_hash, _days_ago(7)))
        if hit:
            cached = json.loads(hit["result"])
            content = json.dumps({"asset_ids": cached.get("asset_ids", []), "urls": cached.get("urls", []),
                                  "prompt": body.prompt, "cached": True}, ensure_ascii=False)
            execute("INSERT INTO messages(id,conv_id,role,kind,content,created_at) VALUES(?,?,?,?,?,?)",
                    (new_id("m-"), body.cid, "assistant", "image_gen", content, now()))
            execute("UPDATE conversations SET updated_at=? WHERE id=?", (now(), body.cid))
            return {"ok": True, "asset_ids": cached.get("asset_ids", []),
                    "urls": cached.get("urls", []), "cached": True}

    res = await UnifiedGateway(st.s).invoke(
        GatewayRequest(capability=Capability.IMAGE_SYNC, model=model, prompt=body.prompt,
                       params=params, images=images), st.ctx())
    if not res.ok:
        execute("INSERT INTO messages(id,conv_id,role,kind,content,created_at) VALUES(?,?,?,?,?,?)",
                (new_id("m-"), body.cid, "assistant", "error", res.error, now()))
        return {"ok": False, "error": res.error}

    # 下载/解码生成图落资产库（不依赖上游 URL 长期有效，本地留档）
    from .routes import _find_urls
    urls = _find_urls(res.data)
    asset_ids: list[str] = []

    def _save_png(data: bytes) -> str:
        aid = new_id("ast-")
        p = st.s.asset_dir / (aid + ".png")
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
        with db() as c:
            c.execute("INSERT INTO assets(id,kind,path,meta,created_at) VALUES(?,?,?,?,?)",
                      (aid, "result", str(p), json.dumps({"name": "对话生图", "mime": "image/png"}, ensure_ascii=False), now()))
        return aid

    # 1) b64_json 结果（OpenAI 系 response_format=b64_json）
    items = res.data if isinstance(res.data, list) else []
    for it in items[:n]:
        if isinstance(it, dict) and it.get("b64_json"):
            try:
                asset_ids.append(_save_png(_b64.b64decode(it["b64_json"])))
            except Exception:
                continue
    # 2) url 结果（response_format=url）→ 下载
    if not asset_ids and urls:
        async with httpx.AsyncClient(timeout=120, follow_redirects=True) as client:
            for u in urls[:n]:
                try:
                    r = await client.get(u)
                    if r.status_code != 200:
                        continue
                    asset_ids.append(_save_png(r.content))
                except Exception:
                    continue

    record_usage(user_sub=user.sub, task_id=None, item_id=None, model=model,
                 cap=Capability.IMAGE_SYNC, u=res.usage, mode=st.mode)
    # 写结果缓存（7 天有效）
    if asset_ids and not images:
        execute("INSERT INTO generation_cache(id,user_sub,capability,hash,result,created_at) VALUES(?,?,?,?,?,?)",
                (new_id("gc-"), user.sub, "image_sync", cache_hash,
                 json.dumps({"asset_ids": asset_ids, "urls": urls[:n]}, ensure_ascii=False), now()))
    # 落消息（kind=image_gen，content 存结构化结果：asset_ids + urls）
    content = json.dumps({"asset_ids": asset_ids, "urls": urls[:n], "prompt": body.prompt}, ensure_ascii=False)
    execute("INSERT INTO messages(id,conv_id,role,kind,content,usage,created_at) VALUES(?,?,?,?,?,?,?)",
            (new_id("m-"), body.cid, "assistant", "image_gen", content,
             json.dumps(res.usage.raw, ensure_ascii=False), now()))
    execute("UPDATE conversations SET updated_at=? WHERE id=?", (now(), body.cid))
    return {"ok": True, "asset_ids": asset_ids, "urls": urls[:n], "usage": res.usage.raw}


def _norm_ref(i: str) -> str:
    """参考图统一：dataURL → 裸 base64；裸 base64 原样。"""
    if i.startswith("data:"):
        return i.split(",", 1)[-1]
    return i


# ── P5 批量生图 ─────────────────────────────────────────────
class GenBatchIn(BaseModel):
    cid: str
    prompt: str = ""            # 主题描述（作为 fallback 模板）
    platform: str = ""
    skus: list[dict] = Field(default_factory=list)  # [{sku, desc}]
    model: str = ""


@router.post("/generate-batch")
async def generate_batch(body: GenBatchIn, request: Request, user: UserCtx = Depends(current_user)):
    """对话内批量生图：组装参数 → 复用现有 batch 引擎（不新建执行链）→ 落任务卡消息。"""
    conv = fetchone("SELECT id FROM conversations WHERE id=? AND user_sub=? AND deleted_at IS NULL", (body.cid, user.sub))
    if not conv:
        raise HTTPException(404, "会话不存在")
    st = _state(request)
    if not st.ctx().api_key:
        raise HTTPException(503, "未配置算力凭据，请先在设置里填写 API Key")
    model = body.model or _bindings_image(request)
    if not model:
        raise HTTPException(400, "未绑定生图模型，请先在设置里绑定")
    if not body.skus:
        raise HTTPException(400, "SKU 清单不能为空")

    from ..engine import create_batch
    items = []
    for i, s in enumerate(body.skus[:50]):  # 单批上限 50，防超发
        sku = str(s.get("sku", "")).strip() or f"SKU-{i + 1:03d}"
        desc = str(s.get("desc", "")).strip() or sku
        prompt = desc if desc else body.prompt
        items.append({"sku": sku, "prompt": prompt, "params": {}, "images": []})
    r = create_batch(user_sub=user.sub, name=f"对话批量出图 · {body.platform or '通用'}",
                     platform=body.platform, template_id=None, model=model,
                     capability=Capability.IMAGE_SYNC.value, items=items)
    # 落任务卡消息
    content = json.dumps({"batch_id": r["batch_id"], "total": r["total"], "platform": body.platform}, ensure_ascii=False)
    execute("INSERT INTO messages(id,conv_id,role,kind,content,created_at) VALUES(?,?,?,?,?,?)",
            (new_id("m-"), body.cid, "assistant", "batch_gen", content, now()))
    execute("UPDATE conversations SET updated_at=? WHERE id=?", (now(), body.cid))
    return {"ok": True, "batch_id": r["batch_id"], "total": r["total"]}


def _bindings_image(request: Request) -> str:
    from .routes import _bindings
    return _bindings().get("image") or ""


def _days_ago(days: int) -> str:
    """返回 days 天前的 ISO 时间串（用于缓存/清理的 created_at 比较）。"""
    import datetime
    return (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=days)).isoformat()


def purge_old_conversations(retain_days: int = 30) -> int:
    """物理清理软删除超过 retain_days 的会话（级联删消息/附件 + 附件磁盘文件）。

    在 sidecar 启动时调用一次（见 main.py lifespan）。返回清理的会话数。
    """
    cutoff = _days_ago(retain_days)
    rows = fetchall("SELECT id FROM conversations WHERE deleted_at IS NOT NULL AND deleted_at < ?", (cutoff,))
    s = None
    for r in rows:
        # 先删附件磁盘文件（需在删 DB 行之前拿到 asset_id）
        try:
            from ..config import get_settings
            s = s or get_settings()
            for att in fetchall("SELECT asset_id FROM conversation_attachments WHERE conv_id=?", (r["id"],)):
                a = fetchone("SELECT path FROM assets WHERE id=?", (att["asset_id"],))
                if a:
                    Path(a["path"]).unlink(missing_ok=True)
        except Exception:
            pass
        # messages / conversation_attachments 有 ON DELETE CASCADE，删会话即级联删除
        with db() as c:
            c.execute("DELETE FROM conversations WHERE id=?", (r["id"],))
    return len(rows)
