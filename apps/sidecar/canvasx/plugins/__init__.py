"""CanvasX 插件体系（cx-plugin/v1）。

协议模型见 `models.py`；校验见 `validate.py`；存储/注册表在 P1 起实现。
"""
from .models import (
    GATEWAY_FIELDS,
    ID_RE,
    NODE_TYPE_RE,
    PORT_TYPES,
    AppBridgeExecutor,
    GatewayExecutor,
    NodeDef,
    NodesManifest,
    Operation,
    PluginManifest,
    Port,
    TemplateManifest,
)

__all__ = [
    "GATEWAY_FIELDS", "ID_RE", "NODE_TYPE_RE", "PORT_TYPES",
    "AppBridgeExecutor", "GatewayExecutor", "NodeDef", "NodesManifest", "Operation",
    "PluginManifest", "Port", "TemplateManifest",
]
