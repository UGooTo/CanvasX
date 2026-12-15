"""cx-plugin/v1 存储层：安装 / 卸载 / 启停 / 回滚 + 用户数据隔离 + 审计。

- 文件落 `data_dir/plugins/<id>/<version>/`，先写 staging 再原子改名，绝不写应用安装目录。
- 元数据落 SQLite（plugins / plugin_nodes / plugin_templates / plugin_versions / plugin_audit）。
- 卸载/停用保留 `plugin_data`；`purge_data=True` 才真删（含版本历史与插件行）。
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path

from ..config import APP_VERSION, Settings, get_settings
from ..db import db, fetchall, fetchone, new_id, now
from . import registry, validate as V

PLUGIN_ROOT_NAME = "plugins"
MAX_DATA_BYTES = 64 * 1024

MISSING_MSG = "插件安装记录暂不可用；代码与用户数据均未删除"


class PluginError(Exception):
    pass


def _root(s: Settings) -> Path:
    return s.data_dir / PLUGIN_ROOT_NAME


def _install_dir(s: Settings, pid: str, version: str) -> Path:
    return _root(s) / pid / version


def _cmp_ver(a: str, b: str) -> int:
    def parts(v: str):
        return tuple(int(x) for x in (v.split("-")[0]).split(".")[:3])
    try:
        pa, pb = parts(a), parts(b)
    except Exception:  # noqa: BLE001
        return 0
    return (pa > pb) - (pa < pb)


def _parse_nodes(files: dict[str, str], manifest: dict) -> list[dict]:
    from .models import NodesManifest
    out: list[dict] = []
    for np_ in manifest.get("nodes", []):
        if np_ not in files:
            continue
        nm = NodesManifest.model_validate(json.loads(files[np_]))
        out += [nd.model_dump() for nd in nm.nodes]
    return out


def _parse_templates(files: dict[str, str], manifest: dict) -> list[dict]:
    from .models import TemplateManifest
    out: list[dict] = []
    for tp_ in manifest.get("templates", []):
        if tp_ not in files:
            continue
        tm = TemplateManifest.model_validate(json.loads(files[tp_]))
        out += tm.templates
    return out


def _audit(c, pid: str, action: str, detail: dict, user_sub: str) -> None:
    c.execute("INSERT INTO plugin_audit(id,plugin_id,action,detail,user_sub,created_at) VALUES(?,?,?,?,?,?)",
              (new_id("pa-"), pid, action, json.dumps(detail, ensure_ascii=False), user_sub, now()))


def install(files: dict[str, str], sha256: str, confirm: bool, user_sub: str) -> dict:
    if not confirm:
        raise PluginError("安装需先经页面确认")
    s = get_settings()
    res = V.validate(files)
    if not res["ok"]:
        return {"ok": False, "checks": res["checks"], "digest": res["digest"]}
    if res["digest"]["sha256"] != sha256:
        raise PluginError("摘要不一致，请重新校验后安装")

    manifest = json.loads(files["cx-plugin.json"])
    pid = manifest["id"]
    ver = manifest["version"]
    if manifest.get("minAppVersion") and _cmp_ver(manifest["minAppVersion"], APP_VERSION) > 0:
        raise PluginError(f"插件要求最低应用版本 {manifest['minAppVersion']}，当前 {APP_VERSION}")

    nodes = _parse_nodes(files, manifest)
    templates = _parse_templates(files, manifest)

    # 写 staging → 原子改名
    root = _root(s)
    staging = root / ".staging" / (pid + "-" + new_id(""))
    staging.mkdir(parents=True, exist_ok=True)
    for path, text in files.items():
        p = staging / path
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
    dest = _install_dir(s, pid, ver)
    if dest.exists():
        shutil.rmtree(dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    staging.replace(dest)

    t = now()
    with db() as c:
        c.execute(
            "INSERT INTO plugins(id,name,version,format,min_app_ver,description,author,license,"
            "status,enabled,error,sha256,install_path,manifest,installed_at,updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) "
            "ON CONFLICT(id) DO UPDATE SET name=excluded.name,version=excluded.version,"
            "format=excluded.format,min_app_ver=excluded.min_app_ver,description=excluded.description,"
            "author=excluded.author,license=excluded.license,status='active',enabled=1,error='',"
            "sha256=excluded.sha256,install_path=excluded.install_path,manifest=excluded.manifest,updated_at=excluded.updated_at",
            (pid, manifest.get("name", pid), ver, manifest.get("format", "cx-plugin/v1"),
             manifest.get("minAppVersion", ""), manifest.get("description", ""),
             manifest.get("author", ""), manifest.get("license", ""), "active", 1, "",
             sha256, str(dest), json.dumps(manifest, ensure_ascii=False), t, t))
        c.execute("DELETE FROM plugin_nodes WHERE plugin_id=?", (pid,))
        for i, nd in enumerate(nodes):
            c.execute("INSERT INTO plugin_nodes(plugin_id,type,definition,ord) VALUES(?,?,?,?)",
                      (pid, nd["type"], json.dumps(nd, ensure_ascii=False), i))
        c.execute("DELETE FROM plugin_templates WHERE plugin_id=?", (pid,))
        for i, tp in enumerate(templates):
            c.execute("INSERT INTO plugin_templates(plugin_id,tid,definition) VALUES(?,?,?)",
                      (pid, tp.get("id", f"t{i}"), json.dumps(tp, ensure_ascii=False)))
        c.execute("INSERT INTO plugin_versions(id,plugin_id,version,manifest,nodes,templates,sha256,created_at) "
                  "VALUES(?,?,?,?,?,?,?,?)",
                  (new_id("pv-"), pid, ver, json.dumps(manifest, ensure_ascii=False),
                   json.dumps(nodes, ensure_ascii=False), json.dumps(templates, ensure_ascii=False), sha256, t))
        _audit(c, pid, "install", {"version": ver, "nodes": len(nodes), "templates": len(templates)}, user_sub)
    registry.bump()
    return {"ok": True, "plugin": _get(pid), "checks": res["checks"]}


def list_plugins() -> list[dict]:
    rows = fetchall(
        "SELECT p.*, "
        "(SELECT COUNT(*) FROM plugin_nodes n WHERE n.plugin_id=p.id) AS node_count, "
        "(SELECT COUNT(*) FROM plugin_templates t WHERE t.plugin_id=p.id) AS template_count "
        "FROM plugins p ORDER BY p.id")
    return rows


def _get(pid: str) -> dict | None:
    r = fetchone(
        "SELECT p.*, "
        "(SELECT COUNT(*) FROM plugin_nodes n WHERE n.plugin_id=p.id) AS node_count, "
        "(SELECT COUNT(*) FROM plugin_templates t WHERE t.plugin_id=p.id) AS template_count "
        "FROM plugins p WHERE p.id=?", (pid,))
    return r


def get_plugin(pid: str) -> dict:
    r = _get(pid)
    if not r:
        raise PluginError("插件不存在")
    r["versions"] = fetchall("SELECT id,version,sha256,created_at FROM plugin_versions WHERE plugin_id=? ORDER BY created_at DESC", (pid,))
    r["nodes"] = fetchall("SELECT type,definition FROM plugin_nodes WHERE plugin_id=? ORDER BY ord", (pid,))
    r["templates"] = fetchall("SELECT tid,definition FROM plugin_templates WHERE plugin_id=?", (pid,))
    return r


def set_enabled(pid: str, enabled: bool, user_sub: str) -> dict:
    s = get_settings()
    r = _get(pid)
    if not r:
        raise PluginError("插件不存在")
    has_files = _install_dir(s, pid, r["version"]).exists()
    if enabled and not has_files:
        raise PluginError("插件文件缺失，无法启用（请重新安装）")
    status = "active" if enabled else "disabled"
    with db() as c:
        c.execute("UPDATE plugins SET enabled=?, status=?, updated_at=? WHERE id=?", (1 if enabled else 0, status, now(), pid))
        _audit(c, pid, "enable" if enabled else "disable", {}, user_sub)
    registry.bump()
    return _get(pid)


def uninstall(pid: str, purge_data: bool, user_sub: str) -> dict:
    s = get_settings()
    r = _get(pid)
    if not r:
        raise PluginError("插件不存在")
    if purge_data:
        with db() as c:
            c.execute("DELETE FROM plugin_data WHERE plugin_id=?", (pid,))
            c.execute("DELETE FROM plugin_versions WHERE plugin_id=?", (pid,))
            c.execute("DELETE FROM plugins WHERE id=?", (pid,))
            _audit(c, pid, "purge", {}, user_sub)
        shutil.rmtree(_root(s) / pid, ignore_errors=True)
        registry.bump()
        return {"ok": True, "purged": True}
    with db() as c:
        c.execute("UPDATE plugins SET enabled=0, status='missing', error=?, updated_at=? WHERE id=?",
                  (MISSING_MSG, now(), pid))
        _audit(c, pid, "uninstall", {}, user_sub)
    shutil.rmtree(_root(s) / pid, ignore_errors=True)
    registry.bump()
    return {"ok": True, "purged": False}


def rollback(pid: str, version: str, user_sub: str) -> dict:
    s = get_settings()
    r = _get(pid)
    if not r:
        raise PluginError("插件不存在")
    pv = fetchone("SELECT * FROM plugin_versions WHERE plugin_id=? AND version=?", (pid, version))
    if not pv:
        raise PluginError(f"版本 {version} 不存在")
    manifest = json.loads(pv["manifest"])
    dest = _install_dir(s, pid, version)
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True, exist_ok=True)
    # 从 plugin_nodes / plugin_templates 表还原三件套文件（与原安装等价、幂等）
    nodes_rows = fetchall("SELECT definition FROM plugin_nodes WHERE plugin_id=?", (pid,))
    tpl_rows = fetchall("SELECT definition FROM plugin_templates WHERE plugin_id=?", (pid,))
    files = {"cx-plugin.json": json.dumps(manifest, ensure_ascii=False)}
    if nodes_rows:
        files[manifest["nodes"][0]] = json.dumps(
            {"format": "cx-nodes/v1", "nodes": [json.loads(x["definition"]) for x in nodes_rows]},
            ensure_ascii=False)
    if tpl_rows and manifest.get("templates"):
        files[manifest["templates"][0]] = json.dumps(
            {"format": "cx-templates/v1", "templates": [json.loads(x["definition"]) for x in tpl_rows]},
            ensure_ascii=False)
    for path, text in files.items():
        (dest / path).write_text(text, encoding="utf-8")

    with db() as c:
        c.execute("UPDATE plugins SET version=?, sha256=?, install_path=?, status='active', enabled=1, error='', "
                  "manifest=?, updated_at=? WHERE id=?",
                  (version, pv["sha256"], str(dest), json.dumps(manifest, ensure_ascii=False), now(), pid))
        _audit(c, pid, "rollback", {"version": version}, user_sub)
    registry.bump()
    return _get(pid)


def data_get(pid: str, key: str, user_sub: str) -> dict:
    r = fetchone("SELECT value, updated_at FROM plugin_data WHERE plugin_id=? AND user_sub=? AND key=?",
                 (pid, user_sub, key))
    if not r:
        raise PluginError("数据不存在")
    return r


def data_list(pid: str, user_sub: str) -> dict:
    rows = fetchall("SELECT key, value, updated_at FROM plugin_data WHERE plugin_id=? AND user_sub=? ORDER BY key",
                    (pid, user_sub))
    return {"items": [{"key": r["key"], "value": r["value"], "updatedAt": r["updated_at"]} for r in rows]}


def data_set(pid: str, key: str, value: str, user_sub: str) -> dict:
    if len(value.encode("utf-8")) > MAX_DATA_BYTES:
        raise PluginError(f"单键数据超过 {MAX_DATA_BYTES // 1024} KiB")
    with db() as c:
        c.execute("INSERT INTO plugin_data(plugin_id,user_sub,key,value,updated_at) VALUES(?,?,?,?,?) "
                  "ON CONFLICT(plugin_id,user_sub,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                  (pid, user_sub, key, value, now()))
    return {"ok": True}


def data_delete(pid: str, key: str, user_sub: str) -> dict:
    with db() as c:
        c.execute("DELETE FROM plugin_data WHERE plugin_id=? AND user_sub=? AND key=?", (pid, user_sub, key))
    return {"ok": True}
