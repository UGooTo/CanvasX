"""标贴套图 · 导出（ZIP / 文件夹 / 对话批量本地目录共用）。"""
from __future__ import annotations

import json
import re
from datetime import datetime
from pathlib import Path
from typing import Any

from . import media


def date_code() -> str:
    """导出文件名日期码：如 261224（YYMMDD，本地时间）。"""
    return datetime.now().strftime("%y%m%d")


def safe_part(text: str, limit: int = 22) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\s]+', "_", str(text or "")).strip("._ ")
    return (cleaned[:limit] or "design")


def build_job_bundle(data: dict[str, Any], date: str | None = None) -> tuple[str, list[tuple[str, bytes]], dict[str, Any]]:
    """生成导出基础名（带日期）+ 文件清单（图片带日期）+ manifest。"""
    date = date or date_code()
    base = f"CanvasX-贴纸图-{safe_part(data.get('topic') or '')}-{date}"
    manifest: dict[str, Any] = {
        "topic": data["topic"], "category": data["category"], "language": data["language"],
        "outputSize": data["outputSize"], "styleSummary": data["styleSummary"],
        "scenePrompt": data.get("scenePrompt") or "", "applyScene": data.get("applyScene") or "",
        "fig3Spec": data.get("fig3Spec") or "", "fig4Spec": data.get("fig4Spec") or "",
        "motifs": data.get("motifs") or [], "dateCode": date, "designs": [],
    }
    files: list[tuple[str, bytes]] = []
    for d in data["designs"]:
        entry: dict[str, Any] = {
            "index": d["idx"] + 1, "title": d["title"], "spec": d["spec"], "images": [],
        }
        for im in d["images"]:
            if im["status"] != "ok" or not im["assetId"]:
                continue
            got = media.load_asset_bytes(im["assetId"])
            if not got:
                continue
            raw, mime = got
            ext = ".jpg" if "jpeg" in (mime or "") else ".png"
            kind = "white" if im["kind"] == "white" else "scene"
            safe = safe_part(f"{d['idx'] + 1:02d}_{d['title'] or 'design'}_{kind}_{im['idx']}_{date}", 72)
            arc = f"{safe}{ext}"
            files.append((arc, raw))
            entry["images"].append({
                "file": arc, "kind": im["kind"], "title": im["title"],
                "sceneKey": im["sceneKey"], "meta": im.get("meta") or {},
                "prompt": im.get("prompt") or "", "qa": im.get("qa") or {},
                "usage": im.get("usage") or {},
            })
        if entry["images"]:
            manifest["designs"].append(entry)
    return base, files, manifest


def build_heads_bundle(data: dict[str, Any], date: str | None = None) -> tuple[str, list[tuple[str, bytes]], dict[str, Any]]:
    """仅头图导出（批量任务「场景图数量 = 0」）：每款一张标准贴纸头图，不含主图副本 / 场景图。"""
    date = date or date_code()
    base = f"CanvasX-贴纸头图-{safe_part(data.get('topic') or '')}-{date}"
    manifest: dict[str, Any] = {
        "mode": "head_only",
        "topic": data["topic"], "category": data["category"], "language": data["language"],
        "outputSize": data["outputSize"], "styleSummary": data["styleSummary"],
        "sceneCount": 0, "motifs": data.get("motifs") or [], "dateCode": date, "designs": [],
    }
    files: list[tuple[str, bytes]] = []
    for d in data.get("designs") or []:
        if d.get("status") != "ok":
            continue
        aid = str(d.get("assetId") or d.get("masterAssetId") or "")
        if not aid:
            continue
        got = media.load_asset_bytes(aid)
        if not got:
            continue
        raw, mime = got
        ext = ".jpg" if "jpeg" in (mime or "") else ".png"
        idx = int(d.get("idx") or 0) + 1
        safe = safe_part(f"{idx:02d}_{d.get('title') or 'design'}_head_{date}", 72)
        arc = f"{safe}{ext}"
        files.append((arc, raw))
        manifest["designs"].append({
            "index": idx, "title": d.get("title") or "", "spec": d.get("spec") or {},
            "images": [{"file": arc, "kind": "head", "title": "标准贴纸头图（模糊背景）",
                        "usage": d.get("usage") or {}}],
        })
    return base, files, manifest


def export_heads_to_dir(data: dict[str, Any], target_dir: Path, date: str | None = None) -> dict[str, Any]:
    """把一批仅头图设计稿写入指定目录（图片 + manifest.json）；返回 {dir, count, files, manifest}。"""
    base, files, manifest = build_heads_bundle(data, date=date)
    if not files:
        raise RuntimeError("没有可导出的贴纸头图")
    target_dir = Path(target_dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    written: list[str] = []
    for arc, raw in files:
        p = target_dir / arc
        p.write_bytes(raw)
        written.append(arc)
    manifest_path = target_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"dir": str(target_dir), "count": len(files), "files": written,
            "manifest": manifest, "base": base}


def export_job_to_dir(data: dict[str, Any], target_dir: Path, date: str | None = None) -> dict[str, Any]:
    """把单主题套图写入指定目录（图片 + manifest.json）；返回 {dir, count, files, manifest}。"""
    base, files, manifest = build_job_bundle(data, date=date)
    if not files:
        raise RuntimeError("没有可导出的图片")
    target_dir = Path(target_dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    written: list[str] = []
    for arc, raw in files:
        p = target_dir / arc
        p.write_bytes(raw)
        written.append(arc)
    manifest_path = target_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"dir": str(target_dir), "count": len(files), "files": written,
            "manifest": manifest, "base": base}
