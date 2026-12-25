"""对话批量任务 · 清单文件（txt/md）解析：一行一个主题。"""
from __future__ import annotations

import os
import re

from ..config import get_settings

MAX_LINE = 120
_HEADING_RE = re.compile(r"^#{1,6}\s")
_FENCE_RE = re.compile(r"^(```|~~~)")
_COMMENT_RE = re.compile(r"^(//|<!--)")
_BULLET_RE = re.compile(r"^[-*+•]\s+")
_NUMBER_RE = re.compile(r"^\d{1,3}[.、)]\s+")


def _limits() -> tuple[int, int, int]:
    try:
        max_topics = max(1, min(2000, int(os.getenv("CANVASX_CHAT_BATCH_MAX_TOPICS", "500"))))
    except Exception:
        max_topics = 500
    try:
        max_line = max(20, min(500, int(os.getenv("CANVASX_CHAT_BATCH_MAX_LINE", str(MAX_LINE)))))
    except Exception:
        max_line = MAX_LINE
    try:
        max_bytes = max(1024, int(os.getenv("CANVASX_CHAT_BATCH_MAX_BYTES", str(2 * 1024 * 1024))))
    except Exception:
        max_bytes = 2 * 1024 * 1024
    return max_topics, max_line, max_bytes


def _decode(raw: bytes) -> str:
    """解码：UTF-8（含 BOM）/ UTF-16（有 BOM）/ GB18030 依次尝试。"""
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return raw.decode("utf-16")
        except Exception:
            pass
    for enc in ("utf-8-sig", "gb18030"):
        try:
            return raw.decode(enc)
        except Exception:
            continue
    return raw.decode("utf-8", errors="replace")


def parse_topics(name: str, raw: bytes) -> list[str]:
    """解析 txt/md 清单为去重主题列表；不合法抛 ValueError（中文原因）。"""
    ext = os.path.splitext(str(name or ""))[1].lower()
    if ext not in (".txt", ".md"):
        raise ValueError("请上传 .txt 或 .md 清单文件（一行一个主题）")
    max_topics, max_line, max_bytes = _limits()
    if not raw:
        raise ValueError("清单文件为空")
    if len(raw) > max_bytes:
        raise ValueError(f"清单文件不能超过 {max_bytes // (1024 * 1024)} MB")
    text = _decode(raw)
    topics: list[str] = []
    seen: set[str] = set()
    in_fence = False
    for lineno, line in enumerate(text.splitlines(), start=1):
        s = line.strip()
        if _FENCE_RE.match(s):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        if not s:
            continue
        if _HEADING_RE.match(s) or _COMMENT_RE.match(s):
            continue
        if s.startswith("<!--") and s.endswith("-->"):
            continue
        if _BULLET_RE.match(s):
            s = _BULLET_RE.sub("", s, count=1).strip()
        elif _NUMBER_RE.match(s):
            s = _NUMBER_RE.sub("", s, count=1).strip()
        if not s:
            continue
        if len(s) > max_line:
            raise ValueError(f"第 {lineno} 行主题超过 {max_line} 字，请精简后重试")
        if s in seen:
            continue
        seen.add(s)
        topics.append(s)
    if not topics:
        raise ValueError("文件中没有可用主题行（请每行写一个主题）")
    if len(topics) > max_topics:
        raise ValueError(f"清单最多 {max_topics} 行主题，当前 {len(topics)} 行，请拆分后分批生成")
    return topics
