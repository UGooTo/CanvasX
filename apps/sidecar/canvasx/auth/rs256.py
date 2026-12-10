"""纯标准库 RS256 验签（RSASSA-PKCS1-v1_5 + SHA-256）。

设计动机：CanvasX 是本地桌面应用，打包时不想携带 cryptography / PyJWT 的
平台二进制。RS256 的验证只需一次 RSA 模幂 + PKCS#1 v1.5 padding 比对，
用标准库 pow()/hashlib 即可完成，且保持离线可验。

安全边界：只做「验证」，不做签名、不做密钥生成（那是云端 Casdoor 的事）。
若环境里已安装 PyJWT，则 casdoor.py 优先走 PyJWT，本模块作为零依赖降级。
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from typing import Any

import httpx

# SHA-256 的 DER DigestInfo 前缀（OID 2.16.840.1.101.3.4.2.1 + NULL + OCTET STRING）
_SHA256_DER_PREFIX = bytes.fromhex("3031300d060960864801650304020105000420")
_JWKS_CACHE: dict[str, tuple[float, dict]] = {}
_JWKS_TTL = 3600.0


def _b64url_decode(seg: str) -> bytes:
    seg = seg + "=" * (-len(seg) % 4)
    return base64.urlsafe_b64decode(seg.encode("ascii"))


def _b64url_int(seg: str) -> int:
    return int.from_bytes(_b64url_decode(seg), "big")


def load_jwks(url: str, ttl: float = _JWKS_TTL) -> dict:
    """拉取并缓存 JWKS（带 TTL，避免每次请求都联网）。"""
    hit = _JWKS_CACHE.get(url)
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    r = httpx.get(url, timeout=15.0, follow_redirects=True)
    r.raise_for_status()
    data = r.json()
    if not isinstance(data.get("keys"), list):
        raise ValueError("JWKS 响应缺少 keys")
    _JWKS_CACHE[url] = (time.time(), data)
    return data


def _find_key(jwks: dict, kid: str | None) -> dict:
    keys = [k for k in jwks["keys"] if k.get("kty") == "RSA"]
    if kid:
        keys = [k for k in keys if k.get("kid") == kid] or keys
    if not keys:
        raise ValueError("JWKS 中无可用 RSA 公钥")
    return keys[0]


def _claims_ok(claims: dict, issuer: str, audience: str, leeway: int) -> None:
    now = time.time()
    exp = claims.get("exp")
    if exp is None:
        raise ValueError("令牌缺少 exp")
    if now - leeway >= float(exp):
        raise ValueError("令牌已过期")
    nbf = claims.get("nbf")
    if nbf is not None and now + leeway < float(nbf):
        raise ValueError("令牌尚未生效")
    if issuer and claims.get("iss") not in (issuer, issuer.rstrip("/")):
        raise ValueError("iss 不匹配")
    if audience:
        aud = claims.get("aud")
        aud_list = aud if isinstance(aud, list) else [aud]
        if audience not in aud_list:
            raise ValueError("aud 不匹配")
    if not claims.get("sub"):
        raise ValueError("令牌缺少 sub")


def verify_rs256(
    token: str,
    jwks: dict,
    *,
    issuer: str = "",
    audience: str = "",
    leeway: int = 30,
) -> dict[str, Any]:
    """校验 RS256 JWT 并返回 claims；任何不合法都抛 ValueError。

    :param jwks: 已加载的 JWKS dict（便于离线自测，不强制联网）
    """
    parts = token.split(".")
    if len(parts) != 3:
        raise ValueError("JWT 格式错误")
    h_b64, p_b64, s_b64 = parts
    header = json.loads(_b64url_decode(h_b64))
    if header.get("alg") != "RS256":
        raise ValueError(f"不支持的 alg: {header.get('alg')}")

    key = _find_key(jwks, header.get("kid"))
    try:
        n = _b64url_int(key["n"])
        e = _b64url_int(key["e"])
    except KeyError as exc:
        raise ValueError("RSA 公钥缺少 n/e") from exc

    k = (n.bit_length() + 7) // 8
    sig = _b64url_int(s_b64)
    if sig >= n:
        raise ValueError("签名数值越界")
    em = pow(sig, e, n).to_bytes(k, "big")

    digest = hashlib.sha256(f"{h_b64}.{p_b64}".encode("ascii")).digest()
    di = _SHA256_DER_PREFIX + digest
    ps_len = k - 3 - len(di)
    if ps_len < 8:
        raise ValueError("密钥长度不足")
    expected = b"\x00\x01" + b"\xff" * ps_len + b"\x00" + di
    if not hmac.compare_digest(em, expected):
        raise ValueError("签名校验失败")

    claims = json.loads(_b64url_decode(p_b64))
    _claims_ok(claims, issuer, audience, leeway)
    return claims
