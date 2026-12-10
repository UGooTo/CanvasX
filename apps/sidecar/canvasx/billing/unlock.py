"""中转站切换解锁码。

安全约定：本地只存 PBKDF2-HMAC-SHA256 哈希（含随机 salt），
明文解锁码绝不写入代码 / 配置 / 仓库 / 日志；校验只在 sidecar 进行。
默认 provider 锁定，只有校验通过才允许修改 base_url。
"""
from __future__ import annotations

import hashlib
import hmac
import os
import secrets

_ITER = 210_000


def gen_hash(code: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", code.encode("utf-8"), salt, _ITER)
    return f"pbkdf2_sha256${_ITER}${salt.hex()}${dk.hex()}"


def verify(code: str, stored: str) -> bool:
    if not stored or "$" not in stored:
        return False
    try:
        alg, iters, salt_hex, hash_hex = stored.split("$", 3)
        if alg != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac("sha256", code.encode("utf-8"), bytes.fromhex(salt_hex), int(iters))
        return hmac.compare_digest(dk.hex(), hash_hex)
    except Exception:
        return False


def configured() -> bool:
    return bool(os.getenv("CANVASX_UNLOCK_HASH", ""))
