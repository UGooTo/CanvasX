"""集中配置。

安全约定：
  * 真实 API Key / 密码永不写入代码、配置文件或仓库；
  * BYOK key 由系统钥匙串保存，这里只保存引用名；
  * VIP 母密钥只在云端账本服务，`dev_master_key` 仅供本地开发注入。
"""
from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[3]  # CanvasX/（开发态）


def _resource_dir() -> Path:
    """resources 目录定位。

    - PyInstaller frozen：资源随 exe 打进 `sys._MEIPASS/resources`（--add-data）。
    - 开发态 / 复制解释器运行：仓库根下的 `resources/`。
    """
    if getattr(sys, "frozen", False):
        base = Path(getattr(sys, "_MEIPASS", str(Path(sys.executable).parent)))
        return base / "resources"
    return PROJECT_ROOT / "resources"


RESOURCE_DIR = _resource_dir()
SIDECAR_DIR = Path(__file__).resolve().parents[1]

# 应用版本（发版时与 tauri.conf.json / package.json / Cargo.toml 同步）。
# 插件安装用它做 minAppVersion 校验。
APP_VERSION = "0.1.38"


def _default_data_dir() -> Path:
    env = os.getenv("CANVASX_DATA_DIR")
    if env:
        return Path(env)
    if os.name == "nt":
        return Path(os.getenv("APPDATA", str(Path.home()))) / "CanvasX"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "CanvasX"
    return Path.home() / ".local" / "share" / "CanvasX"


@dataclass(frozen=True)
class Settings:
    # 本地服务
    host: str = "127.0.0.1"
    port: int = 8787
    data_dir: Path = _default_data_dir()
    # Casdoor（公开客户端）
    casdoor_issuer: str = "https://auth.ugooto.cn"
    casdoor_client_id: str = "a7c3e91f5b2d4860f13ea"
    casdoor_org: str = "UG·AEO"
    casdoor_redirect_uri: str = "http://127.0.0.1:33333/oauth/callback"
    # 中转站
    provider_base_url: str = "https://api.ugooto-ai.com/v1"
    provider_locked: bool = True
    unlock_hash: str = ""  # PBKDF2 hex；留空 = 禁用解锁
    # 云端账本 / VIP
    billing_endpoint: str = ""
    billing_audience: str = "canvasx-desktop"
    # 开发态
    dev_mode: bool = False
    dev_master_key: str = ""  # DEV ONLY，环境变量注入，绝不落盘
    byok_keyring_service: str = "CanvasX"
    # 插件 iframe 沙箱（P6）：默认关闭。开启后 app-bridge 执行器才被放行。
    plugin_sandbox: bool = False

    @property
    def db_path(self) -> Path:
        return self.data_dir / "canvasx.db"

    @property
    def asset_dir(self) -> Path:
        return self.data_dir / "assets"

    @property
    def output_dir(self) -> Path:
        return self.data_dir / "output"

    @property
    def jwks_url(self) -> str:
        return f"{self.casdoor_issuer}/.well-known/jwks"

    @property
    def token_endpoint(self) -> str:
        return f"{self.casdoor_issuer}/api/login/oauth/access_token"


def _bool(name: str, default: bool) -> bool:
    return os.getenv(name, "1" if default else "0").strip().lower() in {"1", "true", "yes", "on"}


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    s = Settings(
        host=os.getenv("CANVASX_SIDECAR_HOST", "127.0.0.1"),
        port=int(os.getenv("CANVASX_SIDECAR_PORT", "8787")),
        data_dir=_default_data_dir(),
        casdoor_issuer=os.getenv("CANVASX_CASDOOR_ISSUER", "https://auth.ugooto.cn"),
        casdoor_client_id=os.getenv("CANVASX_CASDOOR_CLIENT_ID", "a7c3e91f5b2d4860f13ea"),
        casdoor_org=os.getenv("CANVASX_CASDOOR_ORG", "UG·AEO"),
        casdoor_redirect_uri=os.getenv(
            "CANVASX_CASDOOR_REDIRECT_URI", "http://127.0.0.1:33333/oauth/callback"
        ),
        provider_base_url=os.getenv("CANVASX_PROVIDER_BASE_URL", "https://api.ugooto-ai.com/v1"),
        provider_locked=_bool("CANVASX_PROVIDER_LOCKED", True),
        unlock_hash=os.getenv("CANVASX_UNLOCK_HASH", ""),
        billing_endpoint=os.getenv("CANVASX_BILLING_ENDPOINT", ""),
        billing_audience=os.getenv("CANVASX_BILLING_AUDIENCE", "canvasx-desktop"),
        dev_mode=_bool("CANVASX_DEV_MODE", False),
        dev_master_key=os.getenv("CANVASX_DEV_MASTER_KEY", ""),
        byok_keyring_service=os.getenv("CANVASX_BYOK_KEYRING_SERVICE", "CanvasX"),
        plugin_sandbox=_bool("CANVASX_PLUGIN_SANDBOX", False),
    )
    s.data_dir.mkdir(parents=True, exist_ok=True)
    s.asset_dir.mkdir(parents=True, exist_ok=True)
    s.output_dir.mkdir(parents=True, exist_ok=True)
    return s
