"""用量归一化 → 积分换算 → 记账（幂等）。

权威账本在云端；本地写入 usage_records / credit_ledger / wallet 镜像，
并通过 outbox 等待同步。积分规则可配置，这里给出透明的默认表。
"""
from __future__ import annotations

from ..db import db, new_id, now
from .base import Capability, Usage

# 1 credit = 0.01 元等价单位（示例，可配置）；按能力与单位计价
DEFAULT_PRICE = {
    "chat.prompt_tokens": 0.002,
    "chat.completion_tokens": 0.006,
    "image_sync.images": 12.0,
    "image_async.images": 15.0,
    "video_async.seconds": 3.0,
    "audio.seconds": 1.5,
    "embedding.prompt_tokens": 0.001,
}


def normalize(raw: dict) -> Usage:
    return Usage(
        prompt_tokens=int(raw.get("prompt_tokens", raw.get("input_tokens", 0)) or 0),
        completion_tokens=int(raw.get("completion_tokens", raw.get("output_tokens", 0)) or 0),
        images=int(raw.get("images", 0) or 0),
        seconds=float(raw.get("seconds", 0) or 0),
        raw=raw,
    )


def estimate_credits(u: Usage, cap: Capability) -> float:
    p = DEFAULT_PRICE
    total = 0.0
    if cap == Capability.CHAT:
        total += u.prompt_tokens * p["chat.prompt_tokens"] + u.completion_tokens * p["chat.completion_tokens"]
    elif cap == Capability.IMAGE_SYNC:
        total += u.images * p["image_sync.images"]
    elif cap == Capability.IMAGE_ASYNC:
        total += u.images * p["image_async.images"]
    elif cap == Capability.VIDEO_ASYNC:
        total += u.seconds * p["video_async.seconds"]
    elif cap == Capability.AUDIO:
        total += u.seconds * p["audio.seconds"]
    elif cap == Capability.EMBEDDING:
        total += u.prompt_tokens * p["embedding.prompt_tokens"]
    return round(total or min(u.images * 1.0 + u.prompt_tokens * 0.001, 50.0), 4)


def record_usage(
    *, user_sub: str, task_id: str | None, item_id: str | None, model: str,
    cap: Capability, u: Usage, mode: str = "vip",
) -> dict:
    """三段式：用量明细 → 账本流水（幂等）→ 钱包镜像扣减 + outbox。"""
    cost = estimate_credits(u, cap) if mode == "vip" else 0.0
    t = now()
    usage_id, idem = new_id("usg-"), new_id("idem-")
    with db() as c:
        c.execute(
            "INSERT INTO usage_records"
            "(id,task_id,item_id,user_sub,model,capability,prompt_tokens,completion_tokens,"
            " images,seconds,cost_credits,raw_usage,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (usage_id, task_id, item_id, user_sub, model, cap.value, u.prompt_tokens,
             u.completion_tokens, u.images, u.seconds, cost,
             __import__("json").dumps(u.raw, ensure_ascii=False), t),
        )
        if cost > 0:
            c.execute(
                "INSERT OR IGNORE INTO credit_ledger"
                "(id,user_sub,type,amount,task_id,idempotency_key,synced,created_at) "
                "VALUES(?,?,?,?,?,?,0,?)",
                (new_id("led-"), user_sub, "consume", -cost, task_id, idem, t),
            )
            c.execute(
                "UPDATE wallets SET balance_credits=MAX(0,balance_credits-?),version=version+1 "
                "WHERE user_sub=?", (cost, user_sub),
            )
        c.execute(
            "INSERT INTO outbox(id,event_type,payload,status,retry,created_at) VALUES(?,?,?,?,0,?)",
            (new_id("ob-"), "usage.report",
             __import__("json").dumps({"usage_id": usage_id, "cost": cost, "mode": mode}),
             "pending", t),
        )
    return {"usage_id": usage_id, "cost_credits": cost, "capability": cap.value}
