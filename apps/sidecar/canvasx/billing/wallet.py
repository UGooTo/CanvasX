"""钱包镜像 / 积分账本 / 用量汇总。

权威余额在云端账本服务；本地表用于离线展示与断网续用，
通过 outbox 异步对账。VIP 扣费以云端三段式（预授权→结算→冲正）为准。
"""
from __future__ import annotations

import json

from ..db import db, fetchall, fetchone, new_id, now


def get_wallet(user_sub: str) -> dict:
    w = fetchone("SELECT * FROM wallets WHERE user_sub=?", (user_sub,)) or {}
    usage = fetchone(
        "SELECT COUNT(*) AS calls, COALESCE(SUM(cost_credits),0) AS cost, "
        "COALESCE(SUM(prompt_tokens),0) AS tokens, COALESCE(SUM(images),0) AS images "
        "FROM usage_records WHERE user_sub=?", (user_sub,),
    ) or {}
    return {
        "user_sub": user_sub,
        "balance_credits": float(w.get("balance_credits", 0) or 0),
        "vip_expires_at": w.get("vip_expires_at"),
        "synced_at": w.get("synced_at"),
        "version": int(w.get("version", 0) or 0),
        "stats": {k: (float(v) if isinstance(v, float) else int(v or 0)) for k, v in usage.items()},
    }


def grant_credits(user_sub: str, amount: float, note: str = "", idempotency_key: str | None = None) -> dict:
    """本地充值镜像（生产由云端账本下发，本地仅同步结果）。"""
    t, idem = now(), idempotency_key or new_id("idem-")
    with db() as c:
        c.execute(
            "INSERT OR IGNORE INTO credit_ledger"
            "(id,user_sub,type,amount,idempotency_key,synced,created_at) VALUES(?,?,?,?,?,0,?)",
            (new_id("led-"), user_sub, "grant", amount, idem, t),
        )
        c.execute(
            "UPDATE wallets SET balance_credits=balance_credits+?,version=version+1 WHERE user_sub=?",
            (amount, user_sub),
        )
        c.execute(
            "INSERT INTO outbox(id,event_type,payload,status,retry,created_at) VALUES(?,?,?,?,0,?)",
            (new_id("ob-"), "wallet.grant",
             json.dumps({"amount": amount, "note": note, "idem": idem}), "pending", t),
        )
    return get_wallet(user_sub)


def ledger(user_sub: str, limit: int = 50) -> list[dict]:
    return fetchall(
        "SELECT * FROM credit_ledger WHERE user_sub=? ORDER BY created_at DESC LIMIT ?",
        (user_sub, limit),
    )


def usage(user_sub: str, limit: int = 50) -> list[dict]:
    return fetchall(
        "SELECT * FROM usage_records WHERE user_sub=? ORDER BY created_at DESC LIMIT ?",
        (user_sub, limit),
    )
