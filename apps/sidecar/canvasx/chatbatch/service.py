"""对话批量任务 · 业务服务（绑定/传参/确认/解绑/对话流分支）。"""
from __future__ import annotations

import json
import re
from typing import Any

from fastapi.responses import StreamingResponse

from ..db import execute, fetchall, fetchone, new_id, now
from . import extract as extract_mod
from . import runner, store
from .base import BatchError, BatchNotReady, get_module

_CONFIRM_WORDS = {
    "确认", "确认开始", "开始", "开始生成", "确认并开始", "确认并开始批量生成", "开始批量生成",
    "开始批量", "生成", "可以开始", "开始吧", "确认开始生成", "全部确认", "确认生成", "开始生成吧",
}
_CANCEL_WORDS = {"取消", "取消任务", "停止", "停止生成", "取消生成", "中止", "放弃", "解除", "解除任务", "不做了", "不要了"}
FIELD_LABELS = {
    "designCount": "每主题设计稿数量", "sceneCount": "场景图数量", "scenePrompt": "适用场景",
    "applyScene": "应用物料/材质/材料", "fig3Spec": "图3规格尺寸", "fig4Spec": "图4规格尺寸",
    "categories": "目标品类", "motifs": "装饰元素", "shape": "贴纸形状", "language": "语言",
    "promptExtra": "补充要求", "outputDir": "保存文件夹", "concurrency": "并发主题数",
    "referenceAssetIds": "参考图",
}


def _norm(text: str) -> str:
    return re.sub(r"[\s，。！？!?,.；;：:、\"'“”‘’（）()【】\[\]]+", "", str(text or "")).lower()


def is_confirm_text(text: str) -> bool:
    return _norm(text) in _CONFIRM_WORDS


def _is_head_only(task: dict[str, Any]) -> bool:
    try:
        draft = json.loads(task.get("draft_json") or "{}")
        raw = draft.get("sceneCount")
        return int(raw if raw is not None else 5) == 0
    except Exception:
        return False


def is_cancel_text(text: str) -> bool:
    n = _norm(text)
    return n in _CANCEL_WORDS or (("取消" in n or "停止" in n or "中止" in n) and len(n) <= 8)


def _msg(cid: str, role: str, kind: str, content: str) -> str:
    mid = new_id("m-")
    execute("INSERT INTO messages(id,conv_id,role,kind,content,created_at) VALUES(?,?,?,?,?,?)",
            (mid, cid, role, kind, content, now()))
    return mid


def _assistant_text(cid: str, text: str) -> None:
    _msg(cid, "assistant", "text", text)


def _assistant_card(cid: str, kind: str, payload: dict[str, Any]) -> None:
    _msg(cid, "assistant", kind, json.dumps(payload, ensure_ascii=False))


def _conv_or_raise(conv_id: str, user_sub: str) -> dict[str, Any]:
    row = fetchone("SELECT * FROM conversations WHERE id=? AND user_sub=? AND deleted_at IS NULL",
                   (conv_id, user_sub))
    if not row:
        raise BatchError("会话不存在")
    return row


def _module_or_raise(module_id: str):
    module = get_module(module_id)
    if not module:
        raise BatchError("该批量任务模块暂不支持对话自动生成")
    return module


def _task_view(task: dict[str, Any]) -> dict[str, Any]:
    module = get_module(task["module_id"])
    out = store.serialize_task(task)
    if module:
        out["meta"] = module.public_meta(None)
        out["module"] = module.info.to_dict()
    run_brief = None
    if task.get("run_id"):
        run = store.get_run(task["run_id"])
        if run:
            counts = store.item_counts(run["id"])
            run_brief = {"id": run["id"], "status": run["status"], "progress": {"total": int(run.get("topics_total") or 0), **counts}}
    out["run"] = run_brief
    return out


def bind_task(conv_id: str, user_sub: str, module_id: str) -> tuple[dict[str, Any], bool]:
    """绑定对话批量任务（幂等：同模块未结束草稿直接复用）。返回 (task, created)。"""
    _conv_or_raise(conv_id, user_sub)
    module = _module_or_raise(module_id)
    existing = store.get_active_task_by_conv(conv_id, user_sub)
    if existing:
        if existing["module_id"] == module_id and existing["stage"] in ("await_file", "collecting", "confirming"):
            return existing, False
        raise BatchError("当前会话已有进行中的批量任务，请先完成或解除后再添加")
    running = store.find_active_run()
    if running:
        raise BatchError("已有批量任务在运行，请等待其完成或先取消后再新建")
    draft = module.validate_draft(module.default_draft(None, user_sub), require_output=False)
    task = store.create_task(conv_id, user_sub, module_id, draft)
    _assistant_card(conv_id, "auto_task", {"taskId": task["id"]})
    return task, True


def get_task_for_user(task_id: str, user_sub: str) -> dict[str, Any]:
    task = store.get_task(task_id, user_sub)
    if not task:
        raise BatchError("批量任务不存在或已解除")
    return task


def patch_task(task: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    if task["stage"] not in ("await_file", "collecting", "confirming"):
        raise BatchError("批量任务进行中或已结束，暂不能修改参数")
    module = _module_or_raise(task["module_id"])
    old_draft = store.serialize_task(task)["draft"]
    merged = dict(old_draft)
    if isinstance(patch, dict):
        for k, v in patch.items():
            if k in FIELD_LABELS:
                merged[k] = v
    validated = module.validate_draft(merged, require_output=False)
    fields: dict[str, Any] = {"draft_json": validated}
    if task["stage"] == "await_file" and store.serialize_task(task)["topicsCount"] > 0:
        fields["stage"] = "collecting"
    store.update_task(task["id"], **fields)
    refreshed = store.get_task(task["id"], task["user_sub"])
    assert refreshed is not None
    return refreshed


def attach_file(task: dict[str, Any], asset_id: str, conv_id: str) -> dict[str, Any]:
    if task["stage"] == "running":
        raise BatchError("批量任务运行中，不能更换清单")
    if task["stage"] not in ("await_file", "collecting", "confirming"):
        raise BatchError("当前任务已结束，请新建批量任务")
    asset_id = str(asset_id or "").strip()
    if not asset_id:
        raise BatchError("缺少附件")
    row = fetchone(
        "SELECT a.path, a.meta FROM conversation_attachments ca JOIN assets a ON ca.asset_id=a.id "
        "WHERE ca.conv_id=? AND ca.asset_id=? LIMIT 1", (conv_id, asset_id))
    if not row:
        raise BatchError("附件不存在或不属于当前会话")
    try:
        raw = open(row["path"], "rb").read()
    except Exception:
        raise BatchError("附件文件读取失败，请重新上传") from None
    name = str(asset_id)
    try:
        meta = json.loads(row.get("meta") or "{}")
        name = str(meta.get("name") or asset_id)
    except Exception:
        pass
    module = _module_or_raise(task["module_id"])
    try:
        topics = module.parse_topics(name, raw)
    except ValueError as exc:
        raise BatchError(str(exc)) from None
    store.update_task(task["id"], source_asset_id=asset_id, source_name=name,
                      topics_json=topics, stage="collecting")
    refreshed = store.get_task(task["id"], task["user_sub"])
    assert refreshed is not None
    return refreshed


async def confirm_task(task: dict[str, Any], st: Any, user_sub: str, output_dir: str | None = None,
                       *, post_card: bool = True) -> dict[str, Any]:
    task = store.get_task(task["id"], user_sub) or task
    if task["stage"] not in ("collecting", "confirming"):
        if task["stage"] == "await_file":
            raise BatchError("请先上传 txt / md 清单文件（一行一个主题）")
        if task["stage"] == "running":
            raise BatchError("批量任务正在运行中")
        raise BatchError("当前任务已结束，请新建批量任务")
    ser = store.serialize_task(task)
    topics = ser["topics"]
    if not topics:
        raise BatchError("清单里还没有主题，请先上传 txt / md 文件")
    module = _module_or_raise(task["module_id"])
    draft_raw = dict(ser["draft"])
    if output_dir is not None and str(output_dir).strip():
        draft_raw["outputDir"] = str(output_dir).strip()
    cfg = module.validate_draft(draft_raw, require_output=True)
    ctx = st.ctx() if hasattr(st, "ctx") else None
    if ctx is not None and not getattr(ctx, "api_key", ""):
        raise BatchNotReady("未配置算力凭据，请先在「设置 → API 设置」填写 API Key")
    try:
        from ..api.routes import _bindings
        if not (_bindings().get("image") or "").strip():
            raise BatchError("未绑定生图模型，请先在「设置 → API 设置」绑定")
    except BatchError:
        raise
    except Exception:
        pass
    running = store.find_active_run()
    if running:
        raise BatchError("已有批量任务在运行，请等待其完成或先取消再开始")
    rid = new_id("cbr-")
    root = runner.prepare_run_dir(cfg["outputDir"], rid)
    title = f"贴纸图批量 · {topics[0][:24]}"
    run = store.create_run(run_id=rid, task_id=task["id"], conv_id=task["conv_id"], user_sub=user_sub,
                           module_id=task["module_id"], title=title, config=cfg,
                           output_root=str(root), topics_total=len(topics))
    store.insert_items(rid, topics)
    store.update_task(task["id"], draft_json=cfg, run_id=rid, stage="running")
    if post_card:
        _assistant_card(task["conv_id"], "auto_run", {"runId": rid})
    runner.start_run(rid, st)
    store.add_event(rid, "run_created", {"taskId": task["id"], "topics": len(topics),
                                         "outputRoot": str(root)})
    return store.get_run(rid) or run


def detach_task(task: dict[str, Any]) -> None:
    task = store.get_task(task["id"], task["user_sub"]) or task
    if task["stage"] == "running":
        raise BatchError("批量任务运行中，请先取消后再解除")
    if task.get("run_id"):
        run = store.get_run(task["run_id"])
        if run and run["status"] == "running":
            raise BatchError("批量任务运行中，请先取消后再解除")
    rows = fetchall("SELECT id,content FROM messages WHERE conv_id=? AND kind='auto_task'", (task["conv_id"],))
    for r in rows:
        try:
            if str(json.loads(r.get("content") or "{}").get("taskId") or "") == task["id"]:
                execute("DELETE FROM messages WHERE id=?", (r["id"],))
        except Exception:
            continue
    store.delete_task(task["id"])


def summarize_changes(old: dict[str, Any], new: dict[str, Any]) -> str:
    parts: list[str] = []
    for k, label in FIELD_LABELS.items():
        if k not in new or k == "referenceAssetIds":
            continue
        if old.get(k) == new.get(k):
            continue
        val = new.get(k)
        if isinstance(val, list):
            shown = "、".join(str(x) for x in val[:6]) or "无"
        elif k == "shape":
            shown = {"round": "圆形", "square": "方形"}.get(str(val), str(val))
        elif k == "language":
            shown = {"en": "English", "zh": "中文", "bilingual": "中英"}.get(str(val), str(val))
        elif k == "outputDir":
            shown = str(val)
        elif k == "sceneCount" and str(val).strip() in ("0", "0.0"):
            shown = "0（仅生成头图，不生成场景图）"
        else:
            shown = str(val) if str(val).strip() else "（留空）"
        parts.append(f"{label}：{shown}")
    return "；".join(parts)


def _sse_reply(cid: str, reply: str, *, add_text: bool = True) -> StreamingResponse:
    if add_text:
        _assistant_text(cid, reply)

    def gen():
        yield f"data: {json.dumps({'delta': reply}, ensure_ascii=False)}\n\n"
        yield f"data: {json.dumps({'done': True, 'usage': {}}, ensure_ascii=False)}\n\n"

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def _save_user_msg(cid: str, content: str) -> None:
    from ..api.chat import _save_user_message
    _save_user_message(cid, content)


async def handle_auto_stream(cid: str, content: str, model: str, st: Any, user: Any,
                             conv: dict[str, Any]) -> StreamingResponse | None:
    """对话流入口分流：有待确认任务时在对话内完成参数确认/启动；运行中识别取消。"""
    active = store.get_active_task_by_conv(cid, user.sub)
    if not active:
        return None
    stage = active["stage"]
    if stage in ("collecting", "confirming"):
        _save_user_msg(cid, content)
        if is_cancel_text(content):
            try:
                detach_task(active)
            except BatchError as exc:
                return _sse_reply(cid, f"暂时不能解除：{exc}")
            return _sse_reply(cid, "已解除当前对话的批量任务，本次不上传也不生成。需要时可在「＋ → 添加批量任务」重新开始。")
        if is_confirm_text(content):
            try:
                run = await confirm_task(active, st, user.sub, post_card=False)
            except BatchError as exc:
                return _sse_reply(cid, f"还不能开始批量生成：{exc}")
            topics_n = int(run.get("topics_total") or 0)
            reply = (f"已开始批量生成：共 {topics_n} 个主题，保存目录 {run.get('output_root')}。"
                     + ("本次仅生成贴纸头图（不生成场景图）。" if _is_head_only(active) else "")
                     + "进度会实时显示在下方运行卡片中，可随时取消；失败的主题可单独重试。")
            _assistant_text(cid, reply)
            _assistant_card(cid, "auto_run", {"runId": run["id"]})
            return _sse_reply(cid, reply, add_text=False)
        # 自然语言抽取参数
        model_name = (model or "").strip()
        if not model_name:
            try:
                from ..api.routes import _bindings
                model_name = (_bindings().get("chat") or "").strip()
            except Exception:
                model_name = ""
        ser = store.serialize_task(active)
        if not model_name:
            return _sse_reply(cid, "未绑定对话模型，无法解析自然语言。请在卡片里直接修改参数，改好后点「确认并开始批量生成」。")
        res = await extract_mod.extract_intent(st, model_name, user.sub, active["id"], ser["draft"], content)
        intent = res.get("intent") or "chat"
        reply = str(res.get("reply") or "").strip()
        if res.get("failed"):
            return _sse_reply(cid, "我没太理解这句话。可以在卡片中直接修改参数并点「确认并开始批量生成」，或换个说法（例如：场景图改成 5 张，适用场景客厅和书房）。")
        if intent == "cancel":
            try:
                detach_task(active)
            except BatchError as exc:
                return _sse_reply(cid, f"暂时不能解除：{exc}")
            return _sse_reply(cid, reply or "已解除当前对话的批量任务。")
        patch = res.get("patch") or {}
        if intent == "confirm":
            try:
                run = await confirm_task(active, st, user.sub, post_card=False)
            except BatchError as exc:
                return _sse_reply(cid, f"还不能开始：{exc}" + (f"\n{reply}" if reply else ""))
            head = reply or "已确认，开始批量生成。"
            full = f"{head}\n共 {int(run.get('topics_total') or 0)} 个主题，保存目录 {run.get('output_root')}。"
            if _is_head_only(active):
                full += "\n本次仅生成贴纸头图（不生成场景图）。"
            _assistant_text(cid, full)
            _assistant_card(cid, "auto_run", {"runId": run["id"]})
            return _sse_reply(cid, full, add_text=False)
        if patch:
            try:
                updated = patch_task(active, patch)
            except BatchError as exc:
                msg = (reply + "\n" if reply else "") + f"参数没有更新：{exc}。请在卡片里核对后再试。"
                return _sse_reply(cid, msg)
            new_ser = store.serialize_task(updated)
            changed = summarize_changes(ser["draft"], new_ser["draft"])
            msg = (reply or "已收到参数调整。")
            if changed:
                msg += f"\n已更新：{changed}"
            msg += "\n请核对卡片里的参数；确认无误后回复「确认开始」或点卡片上的「确认并开始批量生成」。"
            return _sse_reply(cid, msg)
        return _sse_reply(cid, reply or "请继续告诉我需要修改的参数（如场景图张数、适用场景、保存文件夹），或回复「确认开始」。")
    if stage == "running" and is_cancel_text(content):
        _save_user_msg(cid, content)
        rid = active.get("run_id") or ""
        if rid:
            try:
                await runner.cancel_run(rid, st)
            except Exception:
                pass
        return _sse_reply(cid, "已请求取消当前批量任务：正在进行的主题会尽快中断，未开始的不会继续生成。")
    if stage == "await_file" and is_confirm_text(content):
        _save_user_msg(cid, content)
        return _sse_reply(cid, "还没有上传清单文件。请点「＋ → 添加本地文件」上传 .txt 或 .md（一行一个主题），解析完成后再回复「确认开始」。")
    return None


def progress_context(cid: str, user_sub: str) -> str:
    """运行中会话的零算力状态注入：让普通对话能回答进度问题。"""
    active = store.get_active_task_by_conv(cid, user_sub)
    if not active or active["stage"] != "running" or not active.get("run_id"):
        return ""
    run = store.get_run(active["run_id"])
    if not run:
        return ""
    counts = store.item_counts(run["id"])
    total = int(run.get("topics_total") or 0)
    done = counts["ok"]
    failed = counts["failed"]
    root = run.get("output_root") or ""
    return (f"\n\n[当前会话正在执行对话批量任务] 贴纸图定制：已完成 {done}/{total}，失败 {failed}，"
            f"进行中 {counts['running']}，等待 {counts['pending']}；保存目录：{root}。"
            "用户询问进度时请据此回答。")
