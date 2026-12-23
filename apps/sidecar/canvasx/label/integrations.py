"""贴纸图定制 · 外部发布预留接口（Temu 草稿箱）。

当前版本不内置 Temu 开放平台签名/上传逻辑，预留统一网关契约：
- 未配置 `CANVASX_TEMU_API_URL` 时，接口仅返回「已预留」提示并引导打开 Temu 卖家后台；
- 配置后，把任务与套图清单 POST 到该网关（可自行对接 Temu API 或 MCP 网关），
  由网关完成商品草稿创建 / 图片上传；返回结果原样透传。

环境变量：
- `CANVASX_TEMU_API_URL`     草稿箱对接网关地址（API 或 MCP bridge）
- `CANVASX_TEMU_API_TOKEN`   可选 Bearer Token
- `CANVASX_TEMU_MODE`        可选 api | mcp（默认 api，仅写入 payload 供网关识别）
- `CANVASX_TEMU_SELLER_URL`  可选，覆盖卖家后台地址（默认 https://seller.temu.com/）
"""
from __future__ import annotations

import os
from typing import Any

import httpx

DEFAULT_SELLER_CENTER_URL = "https://seller.temu.com/"


def seller_center_url() -> str:
    return (os.getenv("CANVASX_TEMU_SELLER_URL") or DEFAULT_SELLER_CENTER_URL).strip() or DEFAULT_SELLER_CENTER_URL


def temu_public_status() -> dict[str, Any]:
    api_url = (os.getenv("CANVASX_TEMU_API_URL") or "").strip()
    configured = bool(api_url)
    return {
        "configured": configured,
        "mode": (os.getenv("CANVASX_TEMU_MODE") or "api").strip().lower() if configured else "unconfigured",
        "sellerCenterUrl": seller_center_url(),
        "reserved": True,
        "note": (
            "Temu 草稿箱对接网关已配置，可将套图任务发送到商品草稿箱。"
            if configured else
            "Temu 草稿箱接口已预留：配置 CANVASX_TEMU_API_URL 后可直连 API / MCP 网关；未配置时可打开 Temu 卖家后台手动创建商品。"
        ),
    }


def build_temu_payload(job_data: dict[str, Any]) -> dict[str, Any]:
    """构造发送给外部网关的草稿载荷（资产以 CanvasX assetId 引用，由网关决定上传方式）。"""
    designs_out: list[dict[str, Any]] = []
    image_count = 0
    for d in sorted(job_data.get("designs") or [], key=lambda x: x.get("idx", 0)):
        imgs: list[dict[str, Any]] = []
        for im in sorted(d.get("images") or [], key=lambda x: x.get("idx", 0)):
            if im.get("status") != "ok" or not im.get("assetId"):
                continue
            image_count += 1
            imgs.append({
                "assetId": im.get("assetId", ""),
                "kind": im.get("kind", "scene"),
                "index": im.get("idx", 0),
                "title": im.get("title", ""),
                "sceneKey": im.get("sceneKey", ""),
            })
        if imgs:
            designs_out.append({
                "index": d.get("idx", 0) + 1,
                "title": d.get("title", ""),
                "spec": d.get("spec") or {},
                "images": imgs,
            })
    return {
        "action": "temu.publish_draft",
        "source": "CanvasX",
        "schema": "canvasx.temu-draft/v1",
        "transport": (os.getenv("CANVASX_TEMU_MODE") or "api").strip().lower(),
        "job": {
            "id": job_data.get("id", ""),
            "topic": job_data.get("topic", ""),
            "category": job_data.get("category", ""),
            "language": job_data.get("language", ""),
            "designCount": job_data.get("designCount", 0),
            "sceneCount": job_data.get("sceneCount", 0),
            "scenePrompt": job_data.get("scenePrompt", ""),
            "applyScene": job_data.get("applyScene", ""),
            "motifs": job_data.get("motifs") or [],
        },
        "designs": designs_out,
        "imageCount": image_count,
        "note": "assetId 为 CanvasX 本地资产库 ID；外部网关可据此回传图片或按约定扩展上传字段。",
    }


async def publish_temu_draft(job_data: dict[str, Any]) -> dict[str, Any]:
    seller_url = seller_center_url()
    api_url = (os.getenv("CANVASX_TEMU_API_URL") or "").strip()
    payload = build_temu_payload(job_data)
    if not payload["designs"]:
        return {
            "ok": False, "configured": bool(api_url), "reserved": True,
            "message": "还没有可发送的套图，请先生成场景图。",
            "sellerCenterUrl": seller_url,
        }
    if not api_url:
        return {
            "ok": False, "configured": False, "reserved": True,
            "message": "Temu 草稿箱接口已预留，尚未配置对接网关（CANVASX_TEMU_API_URL）；可点击「打开 Temu 卖家后台」手动创建商品草稿。",
            "sellerCenterUrl": seller_url,
            "payload": {"jobId": payload["job"]["id"], "imageCount": payload["imageCount"], "designs": len(payload["designs"])},
        }
    headers: dict[str, str] = {"Content-Type": "application/json"}
    token = (os.getenv("CANVASX_TEMU_API_TOKEN") or "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.post(api_url, json=payload, headers=headers)
        try:
            body: Any = resp.json()
        except Exception:
            body = (resp.text or "")[:800]
        if 200 <= resp.status_code < 300:
            return {
                "ok": True, "configured": True, "reserved": False,
                "message": "已提交到 Temu 草稿箱对接网关。",
                "statusCode": resp.status_code,
                "response": body,
                "sellerCenterUrl": seller_url,
            }
        return {
            "ok": False, "configured": True, "reserved": False,
            "message": f"Temu 对接网关返回 {resp.status_code}，请检查网关配置或稍后重试。",
            "statusCode": resp.status_code,
            "response": body,
            "sellerCenterUrl": seller_url,
        }
    except Exception as exc:
        return {
            "ok": False, "configured": True, "reserved": False,
            "message": f"Temu 对接网关请求失败：{exc}",
            "sellerCenterUrl": seller_url,
        }
