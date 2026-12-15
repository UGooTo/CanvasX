"""cx-plugin/v1 校验器。

P0 已有：文件数体积 / 扩展名 / 路径分段 / cx-plugin/v1 格式 / type 命名空间 + 凭据键名、URL。
P1 补齐：params JSON Schema 子集 / promptTemplate 占位符 / executor 输出端口与能力 / operations 付费确认 /
         模板（nodeType 已知、ref 唯一、连线不悬空、端口兼容）。

纯函数、不落盘、不执行：`validate(files) -> {ok, checks, digest}`。
"""
from __future__ import annotations

import hashlib
import json
import re
from typing import Any

from .models import NodesManifest, PluginManifest, TemplateManifest

MAX_FILES = 64
MAX_TOTAL = 1024 * 1024          # 1 MiB
MAX_FILE = 256 * 1024            # 256 KiB
MAX_DEPTH = 3
SEG_RE = re.compile(r"^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$")
ALLOWED_EXT = {".json", ".md", ".txt"}
FORBIDDEN_DIRS = {"node_modules", ".git", ".svn", "__MACOSX", "mcp", "skills", "tools", "__pycache__"}
FORBIDDEN_KEYS = ("key", "token", "secret", "password", "credential")
MANIFEST = "cx-plugin.json"

NODE_TYPE_RE = re.compile(r"^([a-z][a-z0-9-]{0,40})\.([a-z][a-z0-9-]{0,40})$")

# params 子集白名单（docs/12 §3.3 第 5 条）
ALLOWED_PARAM_TYPES = {"string", "number", "integer", "boolean"}
ALLOWED_PROP_KEYS = {"type", "title", "description", "default", "enum", "minimum", "maximum", "maxLength"}
FORBIDDEN_SCHEMA_KEYS = ("$ref", "oneOf", "anyOf", "allOf", "patternProperties", "not", "if", "then", "else")

# 能力 → 输出端口类型（docs/12 §3.3 第 8 条）
CAP_OUTPUT = {
    "image_sync": "media.image[]",
    "image_async": "media.image[]",
    "video_async": "media.video",
    "audio": "media.audio",
    "chat": "text",
}

PORT_TYPES = {
    "text", "text[]", "json", "table", "file", "file[]",
    "media.image", "media.image[]", "media.video", "media.video[]",
    "media.audio", "media.audio[]", "artifact", "event",
}

# 内置节点 type 集合（graph.ts NODE_REGISTRY 的 key + 既有 node kind）。
# 模板 nodeType 必须落在 内置 ∪ 本包节点；跨插件引用由 P2 注册表再放行。
BUILTIN_NODE_TYPES = {
    "image-asset", "video-asset", "audio-asset", "file-asset",
    "image-generator", "midjourney", "video-generator", "audio-generator",
    "llm", "deepseek", "table", "image-compare", "mosaic", "color-restore",
    "group", "prompt", "sticky", "loop", "junction",
    "text", "sku", "image", "output",
}

PH_RE = re.compile(r"\{\{\s*([^{}]+?)\s*\}\}")


def _check(checks: list[dict], cid: str, ok: bool, label: str, detail: str) -> None:
    checks.append({"id": cid, "level": "pass" if ok else "fail", "label": label, "detail": detail})


def _ext(p: str) -> str:
    dot = p.rfind(".")
    return p[dot:].lower() if dot >= 0 else ""


def _path_segments(p: str) -> list[str]:
    return p.replace("\\", "/").split("/")


def _scan_keys(obj: Any, hits: list[str], prefix: str = "") -> None:
    if isinstance(obj, dict):
        for k, v in obj.items():
            low = str(k).lower()
            if any(fb in low for fb in FORBIDDEN_KEYS):
                hits.append(f"{prefix}{k}")
            _scan_keys(v, hits, f"{prefix}{k}.")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            _scan_keys(v, hits, f"{prefix}[{i}].")


# ── 端口兼容（与前端 graph.ts portsCompatible 等价）───────────
def _base(t: str) -> str:
    return t[:-2] if t.endswith("[]") else t


def _is_arr(t: str) -> bool:
    return t.endswith("[]")


def ports_compatible(src: str, dst: str, dst_multiple: bool = False) -> bool:
    if dst == "artifact":
        return src != "event"
    if src == "artifact":
        return dst != "event"
    if dst == "event":
        return src == "event"
    if src == "event":
        return False
    if dst in ("file", "file[]") and _base(src).startswith("media."):
        return True
    if dst == "json" and src == "table":
        return True
    if src == dst:
        return True
    if _is_arr(src) and not _is_arr(dst) and _base(src) == _base(dst):
        return dst_multiple
    if not _is_arr(src) and _is_arr(dst) and _base(src) == _base(dst):
        return True
    return False


# ── 节点语义校验 ──────────────────────────────────────────────
def _check_params(params: dict) -> list[str]:
    errs: list[str] = []
    if not params:
        return errs  # 无参数节点允许为空
    if params.get("type") != "object":
        errs.append("params.type 须为 object")
    if params.get("additionalProperties") is not False:
        errs.append("params.additionalProperties 须为 false")
    for fk in FORBIDDEN_SCHEMA_KEYS:
        if fk in params:
            errs.append(f"params 禁用 {fk}")
    props = params.get("properties")
    if not isinstance(props, dict) or not props:
        errs.append("params.properties 须为非空对象")
    else:
        for k, sch in props.items():
            if not isinstance(sch, dict):
                errs.append(f"params.{k} 须为对象")
                continue
            t = sch.get("type")
            if t not in ALLOWED_PARAM_TYPES:
                errs.append(f"params.{k}.type 仅支持 {sorted(ALLOWED_PARAM_TYPES)}")
            bad = [x for x in sch if x not in ALLOWED_PROP_KEYS]
            if bad:
                errs.append(f"params.{k} 含不支持键：{bad}")
            if "enum" in sch and (not isinstance(sch["enum"], list) or not sch["enum"]):
                errs.append(f"params.{k}.enum 须为非空数组")
            for kk in ("minimum", "maximum", "maxLength"):
                if kk in sch and not isinstance(sch[kk], int):
                    errs.append(f"params.{k}.{kk} 须为整数")
    req = params.get("required")
    if req is not None:
        if not isinstance(req, list) or not all(r in (props or {}) for r in req):
            errs.append("params.required 必须引用 properties 中已声明的键")
    return errs


def _check_prompt_template(tpl: str, node) -> list[str]:
    errs: list[str] = []
    input_ids = {p.id for p in node.inputs}
    input_types = {p.id: p.type for p in node.inputs}
    param_keys = set((node.params.get("properties") or {}).keys())
    for m in PH_RE.finditer(tpl or ""):
        ref = m.group(1).strip()
        if ref.startswith("input."):
            pid = ref[len("input."):]
            if pid not in input_ids:
                errs.append(f"占位符引用未声明的输入端口：{ref}")
            elif not input_types[pid].startswith("text"):
                errs.append(f"media 输入 {pid} 不能进提示词模板（走参考图通道）")
        elif ref.startswith("params."):
            pk = ref[len("params."):]
            if pk not in param_keys:
                errs.append(f"占位符引用未声明的参数：{ref}")
        elif ref in input_ids:
            # 裸输入 id（如 {{text}}）视为等价 {{input.<id>}}
            if not input_types[ref].startswith("text"):
                errs.append(f"media 输入 {ref} 不能进提示词模板（走参考图通道）")
        else:
            errs.append(f"非法占位符 {ref}（仅支持 input.* / params.* / 输入端口 id）")
    return errs


def _check_executor(node) -> list[str]:
    errs: list[str] = []
    ex = node.executor
    outs = {o.id: o.type for o in node.outputs}
    if getattr(ex, "type", "gateway") == "app-bridge":
        # iframe 沙箱执行器（P6）：outputPort 必须存在；沙箱开关由 validate 顶层把关（默认关闭拒绝）。
        if not getattr(ex, "sandboxHtml", "").strip():
            errs.append("app-bridge 执行器须提供非空 sandboxHtml")
        if ex.outputPort:
            if ex.outputPort not in outs:
                errs.append(f"outputPort {ex.outputPort} 不在 outputs")
        elif len(node.outputs) > 1:
            errs.append("多个输出时必须声明 outputPort")
        return errs
    want = CAP_OUTPUT[ex.capability]
    if ex.outputPort:
        if ex.outputPort not in outs:
            errs.append(f"outputPort {ex.outputPort} 不在 outputs")
        elif outs[ex.outputPort] != want:
            errs.append(f"输出端口 {ex.outputPort} 类型应为 {want}，实际 {outs[ex.outputPort]}")
    elif len(node.outputs) > 1:
        errs.append("多个输出时必须声明 outputPort")
    elif len(node.outputs) == 1 and next(iter(outs.values())) != want:
        errs.append(f"唯一输出类型应为 {want}，实际 {next(iter(outs.values()))}")
    return errs


def _check_operations(ops: list) -> list[str]:
    errs: list[str] = []
    seen: set[str] = set()
    for o in ops:
        if o.id in seen:
            errs.append(f"operation id 重复：{o.id}")
        seen.add(o.id)
        if o.sideEffect == "paid" and o.confirmation == "never":
            errs.append(f"付费操作 {o.id} 不得 confirmation=never")
    return errs


# ── 模板语义校验 ──────────────────────────────────────────────
def _check_templates(templates: list[dict], own_types: dict) -> list[str]:
    errs: list[str] = []
    for ti, t in enumerate(templates):
        tid = t.get("id", f"#{ti}")
        nodes = t.get("nodes", [])
        edges = t.get("edges", [])
        if not isinstance(nodes, list) or not isinstance(edges, list):
            errs.append(f"模板 {tid} 的 nodes/edges 须为数组")
            continue
        refs: set[str] = set()
        for n in nodes:
            if not isinstance(n, dict):
                errs.append(f"模板 {tid} 存在非对象节点")
                continue
            r = n.get("ref", "")
            if not r:
                errs.append(f"模板 {tid} 节点缺 ref")
                continue
            if r in refs:
                errs.append(f"模板 {tid} ref 重复：{r}")
            refs.add(r)
            nt = n.get("nodeType", "")
            if nt not in BUILTIN_NODE_TYPES and nt not in own_types:
                errs.append(f"模板 {tid} 节点 {r} 的 nodeType 未知：{nt}")

        for e in edges:
            if not isinstance(e, dict):
                errs.append(f"模板 {tid} 存在非对象连线")
                continue
            f, t2 = e.get("from", ""), e.get("to", "")
            if f and f not in refs:
                errs.append(f"模板 {tid} 连线起点悬空：{f}")
            if t2 and t2 not in refs:
                errs.append(f"模板 {tid} 连线终点悬空：{t2}")

        # 端口兼容（双方类型可解析时判断；内置节点端口 id 即类型）
        node_map = {n.get("ref"): n for n in nodes if isinstance(n, dict) and n.get("ref")}
        for e in edges:
            f, t2 = e.get("from", ""), e.get("to", "")
            fp, tp = e.get("fromPort", ""), e.get("toPort", "")
            if f not in node_map or t2 not in node_map:
                continue
            src_nt = node_map[f].get("nodeType", "")
            dst_nt = node_map[t2].get("nodeType", "")
            if not fp or not tp:
                errs.append(f"模板 {tid} 连线缺 fromPort/toPort：{f}→{t2}")
                continue
            src_type, dst_type, dst_multiple = None, None, False
            if src_nt in own_types:
                so = next((o for o in own_types[src_nt].outputs if o.id == fp), None)
                if so:
                    src_type = so.type
            else:
                src_type = fp if fp in PORT_TYPES else None
            if dst_nt in own_types:
                di = next((i for i in own_types[dst_nt].inputs if i.id == tp), None)
                if di:
                    dst_type = di.type
                    dst_multiple = di.multiple
            else:
                dst_type = tp if tp in PORT_TYPES else None
                dst_multiple = tp.endswith("[]")
            if src_type is None or dst_type is None:
                errs.append(f"模板 {tid} 连线端口类型未知：{f}.{fp}→{t2}.{tp}")
            elif not ports_compatible(src_type, dst_type, dst_multiple):
                errs.append(f"模板 {tid} 端口不兼容：{f}.{fp}({src_type}) → {t2}.{tp}({dst_type})")
    return errs


# ── 主入口 ────────────────────────────────────────────────────
def validate(files: dict[str, str]) -> dict[str, Any]:
    checks: list[dict] = []

    # 1) 文件数与体积
    n = len(files)
    _check(checks, "files.count", 1 <= n <= MAX_FILES, "文件数 1-64", f"共 {n} 个文件")
    total = sum(len(v.encode("utf-8")) for v in files.values())
    _check(checks, "files.total", total <= MAX_TOTAL, "总体积 ≤ 1MiB", f"{total} 字节")
    over = [p for p, v in files.items() if len(v.encode("utf-8")) > MAX_FILE]
    _check(checks, "files.each", not over, "单文件 ≤ 256KiB", f"超限：{over}" if over else "ok")

    # 2) 扩展名白名单 + 3) 路径分段
    bad_ext: list[str] = []
    bad_path: list[str] = []
    seen: set[str] = set()
    for p in files:
        segs = _path_segments(p)
        if _ext(p) not in ALLOWED_EXT:
            bad_ext.append(p)
        if not all(SEG_RE.match(s) for s in segs) or ".." in segs or len(segs) > MAX_DEPTH:
            bad_path.append(p)
        if any(s.lower() in FORBIDDEN_DIRS for s in segs):
            bad_path.append(p)
        if p.lower() in seen:
            bad_path.append(p)
        seen.add(p.lower())
    _check(checks, "files.ext", not bad_ext, "扩展名白名单 json/md/txt", f"非法扩展名：{bad_ext}" if bad_ext else "ok")
    _check(checks, "files.path", not bad_path, "路径分段合法（无 .. / 禁目录 / 无重复）", f"非法路径：{bad_path}" if bad_path else "ok")

    # 4) cx-plugin/v1 格式
    manifest: PluginManifest | None = None
    raw = files.get(MANIFEST)
    if raw is None:
        _check(checks, "manifest.exists", False, "cx-plugin.json 存在", "缺少 cx-plugin.json")
    else:
        _check(checks, "manifest.exists", True, "cx-plugin.json 存在", "ok")
        try:
            manifest = PluginManifest.model_validate(json.loads(raw))
            _check(checks, "manifest.schema", True, "清单 schema 合法", f"id={manifest.id} v{manifest.version}")
        except Exception as e:  # noqa: BLE001
            manifest = None
            _check(checks, "manifest.schema", False, "清单 schema 合法", _err(e))

    # 5) 节点清单解析 + 命名空间 + 语义
    own_types: dict[str, Any] = {}
    if manifest is not None:
        parse_err: list[str] = []
        ns_err: list[str] = []
        all_types: list[str] = []
        for np_ in manifest.nodes:
            if np_ not in files:
                parse_err.append(f"缺失 {np_}")
                continue
            try:
                nm = NodesManifest.model_validate(json.loads(files[np_]))
                for nd in nm.nodes:
                    m = NODE_TYPE_RE.match(nd.type)
                    if not m or m.group(1) != manifest.id:
                        ns_err.append(nd.type)
                    if nd.type not in all_types:
                        all_types.append(nd.type)
                    else:
                        ns_err.append(f"{nd.type}（type 重复）")
                    own_types[nd.type] = nd
            except Exception as e:  # noqa: BLE001
                parse_err.append(f"{np_}: {_err(e)}")
        _check(checks, "nodes.parse", not parse_err, "节点清单可解析", "；".join(parse_err) or "ok")
        _check(checks, "nodes.namespace", not ns_err, "type 命名空间 <pluginId>.<name>", f"错误：{ns_err}" if ns_err else "ok")

        sem: list[str] = []
        for nd in own_types.values():
            ex_type = getattr(nd.executor, "type", "gateway")
            sem += [f"{nd.type}: {e}" for e in _check_params(nd.params)]
            if ex_type == "app-bridge":
                # 沙箱执行器无 promptTemplate，走 sandboxHtml；默认关闭时拒绝（安全红线）。
                from ..config import get_settings
                if not get_settings().plugin_sandbox:
                    sem.append(f"{nd.type}: iframe 沙箱默认关闭（app-bridge 执行器不可用）")
            else:
                sem += [f"{nd.type}: {e}" for e in _check_prompt_template(nd.executor.promptTemplate, nd)]
            sem += [f"{nd.type}: {e}" for e in _check_executor(nd)]
            sem += [f"{nd.type}: {e}" for e in _check_operations(nd.operations)]
        _check(checks, "nodes.semantic", not sem, "节点参数/占位符/执行器/操作合法", "；".join(sem[:8]) if sem else "ok")

        tpl_err: list[str] = []
        templates: list[dict] = []
        for tp_ in manifest.templates:
            if tp_ not in files:
                tpl_err.append(f"缺失 {tp_}")
                continue
            try:
                tm = TemplateManifest.model_validate(json.loads(files[tp_]))
                templates += tm.templates
            except Exception as e:  # noqa: BLE001
                tpl_err.append(f"{tp_}: {_err(e)}")
        _check(checks, "templates.parse", not tpl_err, "模板清单可解析", "；".join(tpl_err) or "ok")
        sem_t = _check_templates(templates, own_types)
        _check(checks, "templates.semantic", not sem_t, "模板节点/连线/端口合法", "；".join(sem_t[:8]) if sem_t else "ok")
    else:
        for cid, label in (("nodes.parse", "节点清单可解析"), ("nodes.semantic", "节点语义合法"),
                           ("templates.parse", "模板清单可解析"), ("templates.semantic", "模板语义合法")):
            _check(checks, cid, False, label, "清单无效，跳过")

    # 附加：凭据键名 + 非 homepage URL
    cred_hits: list[str] = []
    for p, v in files.items():
        if _ext(p) != ".json":
            continue
        try:
            _scan_keys(json.loads(v), cred_hits, f"{p}.")
        except Exception:  # noqa: BLE001
            continue
    url_hits: list[str] = []
    for p, v in files.items():
        if p == MANIFEST:
            continue
        for u in re.findall(r"https?://[^\s\"'<>]+", v):
            url_hits.append(f"{p}:{u[:40]}")
    _check(checks, "security.credentials", not cred_hits, "不含凭据键名", f"命中：{cred_hits[:5]}" if cred_hits else "ok")
    _check(checks, "security.url", not url_hits, "manifest 外不含 URL", f"命中：{url_hits[:5]}" if url_hits else "ok")

    ok = all(c["level"] == "pass" for c in checks)
    digest = hashlib.sha256(
        "".join(sorted(files)).encode("utf-8") + b"|"
        + b"".join(v.encode("utf-8") for _, v in sorted(files.items()))
    ).hexdigest()
    return {"ok": ok, "checks": checks, "digest": {"sha256": digest, "fileCount": n, "bytes": total}}


def _err(e: Exception) -> str:
    return str(e).replace("\n", " ")[:300]
