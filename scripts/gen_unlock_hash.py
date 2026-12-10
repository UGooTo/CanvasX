"""生成中转站解锁码的 PBKDF2 哈希（明文不写入任何文件）。

用法（Windows PowerShell）：
    python scripts/gen_unlock_hash.py
    # 按提示输入解锁码，把输出的哈希设置到环境变量 CANVASX_UNLOCK_HASH
"""
from __future__ import annotations

import getpass
import hashlib
import hmac
import os
import secrets
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "apps", "sidecar"))

ITER = 210_000


def gen(code: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", code.encode("utf-8"), salt, ITER)
    return f"pbkdf2_sha256${ITER}${salt.hex()}${dk.hex()}"


if __name__ == "__main__":
    code = getpass.getpass("输入解锁码（不回显）: ")
    if not code:
        print("错误：不能为空")
        raise SystemExit(1)
    print("\n把下面这行设置到运行环境（切勿提交到仓库）：\n")
    print(f"CANVASX_UNLOCK_HASH={gen(code)}")
    print("\n提示：明文解锁码不会被保存、打印或写入文件。")
