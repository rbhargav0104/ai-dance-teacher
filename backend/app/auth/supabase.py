"""Supabase Auth (production): verify the user's access token and map it to a `users` row.

The browser signs in with Supabase and sends `Authorization: Bearer <access_token>`. The API
verifies the JWT itself — signature (the project's JWKS: ES256/RS256 signing keys, or the legacy
HS256 JWT secret when SUPABASE_JWT_SECRET is set), expiry, issuer `<SUPABASE_URL>/auth/v1`,
audience `authenticated`, role `authenticated` and a subject — and never trusts unverified claims.
The anon key (role `anon`) and service-role tokens are not user sessions and are refused.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from typing import Any

import jwt
from jwt import PyJWKClient

from app.config import Settings

ASYMMETRIC_ALGS = ["ES256", "RS256"]
LEEWAY_SECONDS = 30


class InvalidSupabaseToken(Exception):
    def __init__(self, expired: bool = False, reason: str = "invalid") -> None:
        super().__init__(reason)
        self.expired = expired
        self.reason = reason


@dataclass(frozen=True)
class SupabaseClaims:
    sub: str
    email: str | None


def issuer(settings: Settings) -> str:
    return settings.supabase_url.rstrip("/") + "/auth/v1"


def jwks_url(settings: Settings) -> str:
    return settings.supabase_jwks_url or issuer(settings) + "/.well-known/jwks.json"


_clients: dict[str, PyJWKClient] = {}
_lock = threading.Lock()


def _jwk_client(url: str) -> PyJWKClient:
    with _lock:
        client = _clients.get(url)
        if client is None:
            # Keys are cached for 5 minutes; an unknown `kid` triggers one refetch (key rotation).
            client = PyJWKClient(url, cache_keys=True, lifespan=300, timeout=5)
            _clients[url] = client
        return client


def reset_jwks_cache() -> None:
    with _lock:
        _clients.clear()


def verify_supabase_token(settings: Settings, token: str) -> SupabaseClaims:
    if not settings.supabase_url:
        raise InvalidSupabaseToken(reason="supabase_not_configured")
    try:
        header = jwt.get_unverified_header(token)
    except jwt.PyJWTError as exc:
        raise InvalidSupabaseToken(reason="malformed") from exc
    alg = header.get("alg")
    key: Any
    if alg == "HS256" and settings.supabase_jwt_secret:
        key, algorithms = settings.supabase_jwt_secret, ["HS256"]
    elif alg in ASYMMETRIC_ALGS:
        try:
            key = _jwk_client(jwks_url(settings)).get_signing_key_from_jwt(token).key
        except jwt.PyJWKClientError as exc:
            raise InvalidSupabaseToken(reason="unknown_signing_key") from exc
        algorithms = [alg]
    else:
        raise InvalidSupabaseToken(reason="algorithm_not_allowed")
    try:
        claims = jwt.decode(
            token,
            key,
            algorithms=algorithms,
            audience=settings.supabase_jwt_audience,
            issuer=issuer(settings),
            leeway=LEEWAY_SECONDS,
            options={"require": ["exp", "sub", "iss", "aud"]},
        )
    except jwt.ExpiredSignatureError as exc:
        raise InvalidSupabaseToken(expired=True, reason="expired") from exc
    except jwt.PyJWTError as exc:
        raise InvalidSupabaseToken(reason="invalid") from exc
    sub = claims.get("sub")
    if claims.get("role") != "authenticated" or not isinstance(sub, str) or not sub:
        raise InvalidSupabaseToken(reason="not_a_user_session")
    if len(sub) > 128:
        raise InvalidSupabaseToken(reason="invalid")
    email = claims.get("email")
    return SupabaseClaims(sub=sub, email=email if isinstance(email, str) else None)


def delete_supabase_account(settings: Settings, sub: str) -> bool:
    """Remove the sign-in account itself (Supabase Auth admin API) after the user's data is gone.

    Needs SUPABASE_SERVICE_ROLE_KEY (server-side only, never sent to the browser). Returns False
    when it isn't configured or the call fails; the caller has already deleted every dance,
    attempt and video, so a failure here leaves only an empty account behind.
    """
    if not settings.supabase_url or not settings.supabase_service_role_key:
        return False
    import urllib.error
    import urllib.parse
    import urllib.request

    url = issuer(settings) + "/admin/users/" + urllib.parse.quote(sub, safe="")
    if urllib.parse.urlsplit(url).scheme not in ("http", "https"):
        return False
    request = urllib.request.Request(  # noqa: S310 (scheme checked above)
        url,
        method="DELETE",
        headers={
            "Authorization": f"Bearer {settings.supabase_service_role_key}",
            "apikey": settings.supabase_service_role_key,
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:  # noqa: S310 (scheme checked above)
            status: int = response.status
            return 200 <= status < 300
    except (urllib.error.URLError, TimeoutError, OSError):
        return False
