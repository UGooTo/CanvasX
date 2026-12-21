"""BYOK API Key 的安全持久化。

- Windows：用 DPAPI（CryptProtectData）加密后落盘到 `data_dir/byok.dat`；DPAPI 以「当前
  Windows 用户」为密钥，跨应用更新/重启仍能解密（%APPDATA% 不被更新器清理）。
- 非 Windows：无等效系统保险箱时回退为 base64 文件（仅开发态，仍非明文裸存）。
- 明文只存在于进程内存，绝不写日志、绝不入库。
"""
from __future__ import annotations

import base64
import ctypes
import os
from ctypes import wintypes
from pathlib import Path

_FILE = "byok.dat"


class _DATA_BLOB(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _protect(data: bytes) -> bytes:
    buf = ctypes.create_string_buffer(data, len(data))
    bl_in = _DATA_BLOB(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
    bl_out = _DATA_BLOB()
    if not ctypes.windll.crypt32.CryptProtectData(
        ctypes.byref(bl_in), None, None, None, None, 0, ctypes.byref(bl_out)
    ):
        raise OSError("CryptProtectData 失败")
    try:
        return ctypes.string_at(bl_out.pbData, bl_out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(bl_out.pbData)


def _unprotect(data: bytes) -> bytes:
    buf = ctypes.create_string_buffer(data, len(data))
    bl_in = _DATA_BLOB(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
    bl_out = _DATA_BLOB()
    if not ctypes.windll.crypt32.CryptUnprotectData(
        ctypes.byref(bl_in), None, None, None, None, 0, ctypes.byref(bl_out)
    ):
        raise OSError("CryptUnprotectData 失败")
    try:
        return ctypes.string_at(bl_out.pbData, bl_out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(bl_out.pbData)


def _path(data_dir: Path) -> Path:
    return data_dir / _FILE


def save_byok(data_dir: Path, key: str) -> bool:
    try:
        data_dir.mkdir(parents=True, exist_ok=True)
        if os.name == "nt":
            blob = _protect(key.encode("utf-8"))
        else:
            blob = b"b64:" + base64.b64encode(key.encode("utf-8"))
        _path(data_dir).write_bytes(blob)
        return True
    except Exception:
        return False


def load_byok(data_dir: Path) -> str:
    p = _path(data_dir)
    if not p.exists():
        return ""
    try:
        blob = p.read_bytes()
        if os.name == "nt":
            return _unprotect(blob).decode("utf-8")
        if blob.startswith(b"b64:"):
            return base64.b64decode(blob[4:]).decode("utf-8")
        return ""
    except Exception:
        return ""


def delete_byok(data_dir: Path) -> bool:
    try:
        _path(data_dir).unlink(missing_ok=True)
        return True
    except Exception:
        return False
