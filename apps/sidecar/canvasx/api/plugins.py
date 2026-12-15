"""插件体系 HTTP 接口（cx-plugin/v1）。

- P1：validate / install / list / detail / enabled / uninstall / rollback / data / dev/docs
- P2：registry（节点合并快照，ETag/304）
- P4：dev/scaffold（表单向导）、dev/bundle（导出单 JSON 包）
- P5：builtin（内置电商插件包清单 + 一键安装）
"""
from __future__ import annotations

import json
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

from ..auth import UserCtx, current_user, optional_user
from ..config import APP_VERSION, RESOURCE_DIR
from ..plugins import registry, store, validate as V

router = APIRouter(prefix="/api")

BUILTIN_PLUGINS_DIR = RESOURCE_DIR / "plugins"


class ValidateIn(BaseModel):
    files: dict[str, str] = Field(default_factory=dict)


class InstallIn(BaseModel):
    files: dict[str, str] = Field(default_factory=dict)
    sha256: str = ""
    confirm: bool = False


class EnabledIn(BaseModel):
    enabled: bool


class UninstallIn(BaseModel):
    purgeData: bool = False


class RollbackIn(BaseModel):
    version: str


class DataIn(BaseModel):
    value: str


class ScaffoldNodeIn(BaseModel):
    name: str
    title: str
    description: str = ""
    capability: str = "image_sync"
    promptTemplate: str = ""
    params: dict = Field(default_factory=dict)


class ScaffoldIn(BaseModel):
    pluginId: str
    name: str
    description: str = ""
    author: str = ""
    category: str = "插件/通用"
    nodes: list[ScaffoldNodeIn] = Field(default_factory=list)


class BundleIn(BaseModel):
    files: dict[str, str] = Field(default_factory=dict)


def _raise(e: Exception) -> HTTPException:
    msg = str(e)
    return HTTPException(400, msg if msg else "插件操作失败")


@router.post("/plugins/validate")
async def plugins_validate(body: ValidateIn):
    return V.validate(body.files)


@router.post("/plugins/install")
async def plugins_install(body: InstallIn, user: UserCtx = Depends(current_user)):
    try:
        return store.install(body.files, body.sha256, body.confirm, user.sub)
    except (store.PluginError, ValueError) as e:
        raise _raise(e)


@router.get("/plugins")
async def plugins_list():
    return {"plugins": store.list_plugins()}


@router.get("/plugins/registry")
async def plugins_registry(request: Request, response: Response):
    """enabled 插件的节点 + 模板合并快照（ETag = 缓存 rev，命中回 304）。"""
    snap = registry.snapshot()
    etag = f'W/"plugins-{snap["rev"]}"'
    if request.headers.get("if-none-match") == etag:
        response.status_code = 304
        return response
    response.headers["ETag"] = etag
    response.headers["Cache-Control"] = "no-cache"
    return snap


# ── 内置电商插件包（P5）─────────────────────────────────────────
# 注意：/plugins/builtin 必须在 /plugins/{plugin_id} 之前，避免被动态路由遮蔽。
def _builtin_packs() -> list[dict]:
    """扫描 resources/plugins/<id>/ 下的成品包，返回清单（含 validate 结果，供前端展示与安装）。"""
    out: list[dict] = []
    if not BUILTIN_PLUGINS_DIR.exists():
        return out
    for d in sorted(BUILTIN_PLUGINS_DIR.iterdir()):
        if not d.is_dir():
            continue
        files: dict[str, str] = {f.name: f.read_text(encoding="utf-8") for f in d.iterdir() if f.is_file()}
        if not files:
            continue
        res = V.validate(files)
        manifest: dict = {}
        try:
            manifest = json.loads(files.get("cx-plugin.json", "{}"))
        except Exception:  # noqa: BLE001
            manifest = {}
        nodes: list = []
        templates: list = []
        try:
            nodes = json.loads(files["cx-nodes.json"]).get("nodes", []) if "cx-nodes.json" in files else []
        except Exception:  # noqa: BLE001
            nodes = []
        try:
            templates = json.loads(files["cx-templates.json"]).get("templates", []) if "cx-templates.json" in files else []
        except Exception:  # noqa: BLE001
            templates = []
        out.append({
            "id": manifest.get("id", d.name),
            "name": manifest.get("name", d.name),
            "version": manifest.get("version", ""),
            "description": manifest.get("description", ""),
            "author": manifest.get("author", ""),
            "ok": res["ok"],
            "nodeCount": len(nodes),
            "templateCount": len(templates),
            "checks": res["checks"],
            "digest": res["digest"],
        })
    return out


@router.get("/plugins/builtin")
async def plugins_builtin():
    """内置电商插件包清单（贴纸 / 3C / 服装），附各自 validate 结果，供前端一键安装。"""
    return {"packs": _builtin_packs()}


class InstallBuiltinIn(BaseModel):
    confirm: bool = False


@router.post("/plugins/install-builtin/{pack_id}")
async def plugins_install_builtin(pack_id: str, body: InstallBuiltinIn, user: UserCtx = Depends(current_user)):
    """读 resources/plugins/<pack_id>/ 成品包 → 重校验 → 安装（须页面确认）。"""
    if not body.confirm:
        raise HTTPException(400, "安装需先经页面确认")
    d = BUILTIN_PLUGINS_DIR / pack_id
    if not d.is_dir():
        raise HTTPException(404, f"内置包 {pack_id} 不存在")
    files: dict[str, str] = {f.name: f.read_text(encoding="utf-8") for f in d.iterdir() if f.is_file()}
    res = V.validate(files)
    if not res["ok"]:
        return {"ok": False, "checks": res["checks"]}
    try:
        return store.install(files, res["digest"]["sha256"], True, user.sub)
    except (store.PluginError, ValueError) as e:
        msg = str(e)
        raise HTTPException(400, msg if msg else "插件安装失败")


@router.get("/plugins/{plugin_id}")
async def plugins_get(plugin_id: str):
    try:
        return store.get_plugin(plugin_id)
    except store.PluginError as e:
        raise _raise(e)


@router.post("/plugins/{plugin_id}/enabled")
async def plugins_enabled(plugin_id: str, body: EnabledIn, user: UserCtx = Depends(current_user)):
    try:
        return store.set_enabled(plugin_id, body.enabled, user.sub)
    except store.PluginError as e:
        raise _raise(e)


@router.post("/plugins/{plugin_id}/uninstall")
async def plugins_uninstall(plugin_id: str, body: UninstallIn | None, user: UserCtx = Depends(current_user)):
    body = body or UninstallIn()
    try:
        return store.uninstall(plugin_id, body.purgeData, user.sub)
    except store.PluginError as e:
        raise _raise(e)


@router.post("/plugins/{plugin_id}/rollback")
async def plugins_rollback(plugin_id: str, body: RollbackIn, user: UserCtx = Depends(current_user)):
    try:
        return store.rollback(plugin_id, body.version, user.sub)
    except store.PluginError as e:
        raise _raise(e)


@router.get("/plugins/{plugin_id}/data/{key}")
async def plugins_data_get(plugin_id: str, key: str, user: UserCtx = Depends(current_user)):
    try:
        return store.data_get(plugin_id, key, user.sub)
    except store.PluginError as e:
        raise _raise(e)


@router.get("/plugins/{plugin_id}/data")
async def plugins_data_list(plugin_id: str, user: UserCtx = Depends(current_user)):
    """沙箱 storage 桥 list：返回该插件当前用户全部键值（按 key 排序）。"""
    try:
        return store.data_list(plugin_id, user.sub)
    except store.PluginError as e:
        raise _raise(e)


@router.put("/plugins/{plugin_id}/data/{key}")
async def plugins_data_set(plugin_id: str, key: str, body: DataIn, user: UserCtx = Depends(current_user)):
    try:
        return store.data_set(plugin_id, key, body.value, user.sub)
    except store.PluginError as e:
        raise _raise(e)


@router.delete("/plugins/{plugin_id}/data/{key}")
async def plugins_data_delete(plugin_id: str, key: str, user: UserCtx = Depends(current_user)):
    try:
        return store.data_delete(plugin_id, key, user.sub)
    except store.PluginError as e:
        raise _raise(e)


_GUIDE = """# CanvasX 插件开发协议（cx-plugin/v1）

一个插件 = 一个声明式 JSON 包，装进来就是画布上的一类新节点 / 一套模板。不含任何可执行代码。

## 包结构
- cx-plugin.json  必填，清单
- cx-nodes.json   节点定义（清单声明）
- cx-templates.json 可选，模板定义
- README.md       可选，仅展示

## 硬边界
- 1–64 个文件，单文件 ≤256KiB，总计 ≤1MiB；扩展名仅 .json/.md/.txt
- 路径 ≤3 段，每段 ^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$，禁 node_modules/.git/mcp/skills/tools
- 节点 type 必须 "<pluginId>.<name>"
- params 仅支持 string/number/integer/boolean 的 JSON Schema 子集
- promptTemplate 占位符仅 {{input.<id>}} / {{params.<key>}} / {{<输入端口id>}}
- 执行器仅 gateway（image_sync/image_async/video_async/audio/chat）
- 付费操作 sideEffect=paid 时 confirmation 不得为 never

## 安装
先 POST /plugins/validate 校验，再 POST /plugins/install（需 confirm:true 与 sha256）。"""

_STARTER = {
    "cx-plugin.json": json.dumps({
        "format": "cx-plugin/v1", "id": "my-plugin", "name": "我的插件",
        "version": "1.0.0", "minAppVersion": APP_VERSION,
        "description": "", "author": "", "license": "MIT",
        "nodes": ["cx-nodes.json"], "templates": [],
    }, ensure_ascii=False, indent=2),
    "cx-nodes.json": json.dumps({
        "format": "cx-nodes/v1",
        "nodes": [{
            "type": "my-plugin.gen", "title": "生成", "category": "插件/通用",
            "defaultSize": {"width": 360, "height": 320},
            "inputs": [{"id": "text", "title": "提示词", "type": "text"}],
            "outputs": [{"id": "images", "title": "图", "type": "media.image[]"}],
            "params": {"type": "object", "properties": {}, "additionalProperties": False},
            "executor": {"type": "gateway", "capability": "image_sync",
                         "promptTemplate": "{{text}}", "outputPort": "images",
                         "fields": ["size", "count"]},
        }],
    }, ensure_ascii=False, indent=2),
    "cx-templates.json": json.dumps({"format": "cx-templates/v1", "templates": []}, ensure_ascii=False, indent=2),
}


@router.get("/plugins/dev/docs")
async def plugins_dev_docs():
    return {
        "guide": _GUIDE,
        "starterFiles": _STARTER,
        "limits": {
            "maxFiles": 64, "maxFileBytes": 256 * 1024, "maxTotalBytes": 1024 * 1024,
            "allowedExt": [".json", ".md", ".txt"],
            "capabilities": ["image_sync", "image_async", "video_async", "audio", "chat"],
            "protocol": "cx-plugin/v1", "appVersion": APP_VERSION,
        },
    }


# capability → 输出端口类型（与 validate.CAP_OUTPUT 一致）
_CAP_OUTPUT = {
    "image_sync": "media.image[]",
    "image_async": "media.image[]",
    "video_async": "media.video",
    "audio": "media.audio",
    "chat": "text",
}
_CAP_TITLE = {
    "image_sync": "图像", "image_async": "图像(异步)", "video_async": "视频",
    "audio": "音频", "chat": "文本",
}


def _scaffold_files(body: ScaffoldIn) -> dict[str, str]:
    """由表单向导输入生成三件套 JSON（cx-plugin / cx-nodes / cx-templates）。"""
    pid = body.pluginId.strip()
    nodes: list[dict] = []
    for n in body.nodes:
        name = n.name.strip()
        cap = n.capability if n.capability in _CAP_OUTPUT else "image_sync"
        out_type = _CAP_OUTPUT[cap]
        nd: dict = {
            "type": f"{pid}.{name}",
            "title": n.title.strip() or name,
            "category": body.category or "插件/通用",
            "description": n.description,
            "defaultSize": {"width": 360, "height": 320},
            "inputs": [{"id": "text", "title": "提示词", "type": "text"}],
            "outputs": [{"id": "out", "title": _CAP_TITLE[cap], "type": out_type}],
            "executor": {
                "type": "gateway", "capability": cap,
                "promptTemplate": n.promptTemplate or "{{text}}",
                "outputPort": "out", "fields": ["size", "count"],
            },
        }
        if n.params:
            nd["params"] = n.params
        nodes.append(nd)

    manifest = {
        "format": "cx-plugin/v1", "id": pid, "name": body.name.strip() or pid,
        "version": "1.0.0", "minAppVersion": APP_VERSION,
        "description": body.description, "author": body.author or "CanvasX", "license": "MIT",
        "nodes": ["cx-nodes.json"], "templates": ["cx-templates.json"],
    }
    return {
        "cx-plugin.json": json.dumps(manifest, ensure_ascii=False, indent=2),
        "cx-nodes.json": json.dumps({"format": "cx-nodes/v1", "nodes": nodes}, ensure_ascii=False, indent=2),
        "cx-templates.json": json.dumps({"format": "cx-templates/v1", "templates": []}, ensure_ascii=False, indent=2),
    }


@router.post("/plugins/dev/scaffold")
async def plugins_dev_scaffold(body: ScaffoldIn):
    """表单向导：填插件信息 + 节点 → 生成三件套 JSON → 自动 validate → 返回 checks。

    不落盘、不安装；用户确认后再走 /plugins/install。
    """
    files = _scaffold_files(body)
    res = V.validate(files)
    return {"files": files, "ok": res["ok"], "checks": res["checks"], "digest": res["digest"]}


@router.post("/plugins/dev/bundle")
async def plugins_dev_bundle(body: BundleIn):
    """把一组文件打包为单个 JSON 对象（供复制/存档/分享），不安装、不执行。"""
    res = V.validate(body.files)
    return {
        "ok": res["ok"], "checks": res["checks"], "digest": res["digest"],
        "bundle": body.files,
    }
