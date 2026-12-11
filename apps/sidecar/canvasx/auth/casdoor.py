"""Casdoor OIDC / PKCE 辅助与 JWT 校验。

桌面端是公开客户端：不持有 client_secret，走 authorization_code + PKCE(S256)。
服务端仅用 JWKS 校验 id_token / access_token 的 RS256 签名。
"""
from __future__ import annotations

import base64
import hashlib
import os
import secrets
import time
from dataclasses import dataclass
from urllib.parse import urlencode

import httpx

from ..config import Settings

try:  # PyJWT 可选：桌面打包默认不携带，缺失时走纯标准库 RS256 降级
    import jwt as _pyjwt
except ImportError:  # pragma: no cover - 取决于部署环境
    _pyjwt = None

from .rs256 import load_jwks, verify_rs256

_jwks_client = None


@dataclass(frozen=True)
class PKCEPair:
    verifier: str
    challenge: str
    state: str


def generate_pkce() -> PKCEPair:
    verifier = base64.urlsafe_b64encode(secrets.token_bytes(40)).decode().rstrip("=")
    challenge = base64.urlsafe_b64encode(
        hashlib.sha256(verifier.encode()).digest()
    ).decode().rstrip("=")
    return PKCEPair(verifier, challenge, secrets.token_urlsafe(24))


def build_authorize_url(s: Settings, pkce: PKCEPair, scope: str = "openid profile email") -> str:
    """Casdoor 对 scope 校验很严：只列 OIDC 标准项，多写一个（如 offline_access）就会报「无效的 scope」。
    refresh_token 由 Casdoor 应用配置决定，不靠 scope 里的 offline_access 强求。"""
    params = {
        "client_id": s.casdoor_client_id,
        "response_type": "code",
        "redirect_uri": s.casdoor_redirect_uri,
        "scope": scope,
        "state": pkce.state,
        "code_challenge": pkce.challenge,
        "code_challenge_method": "S256",
    }
    return f"{s.casdoor_issuer}/login/oauth/authorize?{urlencode(params)}"


async def exchange_code(s: Settings, code: str, verifier: str) -> dict:
    """公开客户端：不带 client_secret。"""
    data = {
        "grant_type": "authorization_code",
        "client_id": s.casdoor_client_id,
        "code": code,
        "redirect_uri": s.casdoor_redirect_uri,
        "code_verifier": verifier,
    }
    async with httpx.AsyncClient(timeout=20) as client:
        r = await client.post(s.token_endpoint, data=data)
        r.raise_for_status()
        return r.json()


def verify_token(s: Settings, token: str) -> dict:
    """校验 Casdoor 签发的 RS256 令牌。

    优先使用 PyJWT（若环境已安装）；否则用零第三方依赖的 RS256 实现。
    两条路径都强制校验 alg / 签名 / exp / iss / aud / sub。
    """
    if _pyjwt is not None:
        global _jwks_client
        if _jwks_client is None:
            _jwks_client = _pyjwt.PyJWKClient(s.jwks_url, cache_keys=True, lifespan=3600)
        key = _jwks_client.get_signing_key_from_jwt(token).key
        return _pyjwt.decode(
            token,
            key,
            algorithms=["RS256"],
            audience=s.casdoor_client_id,
            issuer=s.casdoor_issuer,
            options={"verify_exp": True, "require": ["exp", "iss", "sub"]},
            leeway=30,
        )
    return verify_rs256(
        token,
        load_jwks(s.jwks_url),
        issuer=s.casdoor_issuer,
        audience=s.casdoor_client_id,
        leeway=30,
    )


def is_dev() -> bool:
    return os.getenv("CANVASX_DEV_MODE", "0").strip().lower() in {"1", "true", "yes", "on"}


def dev_clock() -> int:
    return int(time.time())
