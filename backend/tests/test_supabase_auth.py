"""AUTH_MODE=supabase: access tokens verified against a real JWKS endpoint (served locally over
HTTP with freshly generated keys), mapped to private per-account studios."""

from __future__ import annotations

import json
import threading
import time
import uuid
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from fastapi.testclient import TestClient
from jwt.algorithms import ECAlgorithm, RSAAlgorithm

from tests.conftest import _clear_caches

SUPABASE_URL = "https://example-project.supabase.co"
ISS = SUPABASE_URL + "/auth/v1"
LEGACY_SECRET = "legacy-hs256-secret-for-tests-only-0123456789"


class Keys:
    def __init__(self) -> None:
        self.ec = ec.generate_private_key(ec.SECP256R1())
        self.rsa = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        self.rogue = ec.generate_private_key(ec.SECP256R1())
        self.hits = 0

    def jwks(self) -> dict[str, Any]:
        e = json.loads(ECAlgorithm.to_jwk(self.ec.public_key()))
        e.update(kid="ec-1", alg="ES256", use="sig")
        r = json.loads(RSAAlgorithm.to_jwk(self.rsa.public_key()))
        r.update(kid="rsa-1", alg="RS256", use="sig")
        return {"keys": [e, r]}


@pytest.fixture
def keys() -> Iterator[tuple[Keys, str]]:
    k = Keys()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            k.hits += 1
            body = json.dumps(k.jwks()).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    yield k, f"http://127.0.0.1:{server.server_address[1]}/auth/v1/.well-known/jwks.json"
    server.shutdown()


@pytest.fixture
def sb(
    migrated: Path, monkeypatch: pytest.MonkeyPatch, keys: tuple[Keys, str]
) -> Iterator[TestClient]:
    from app.auth.supabase import reset_jwks_cache

    monkeypatch.setenv("AUTH_MODE", "supabase")
    monkeypatch.setenv("SUPABASE_URL", SUPABASE_URL)
    monkeypatch.setenv("SUPABASE_JWKS_URL", keys[1])
    monkeypatch.setenv("SUPABASE_JWT_SECRET", LEGACY_SECRET)
    reset_jwks_cache()
    _clear_caches()
    from app.main import create_app

    with TestClient(create_app()) as c:
        yield c
    reset_jwks_cache()


def token(
    k: Keys,
    sub: str | None = None,
    *,
    alg: str = "ES256",
    kid: str | None = "ec-1",
    key: Any = None,
    **over: Any,
) -> str:
    now = int(time.time())
    claims: dict[str, Any] = {
        "sub": sub if sub is not None else str(uuid.uuid4()),
        "aud": "authenticated",
        "iss": ISS,
        "role": "authenticated",
        "email": "dancer@example.com",
        "iat": now,
        "exp": now + 3600,
    }
    claims.update(over)
    claims = {k2: v for k2, v in claims.items() if v is not None}
    signing = key if key is not None else {"ES256": k.ec, "RS256": k.rsa}.get(alg, LEGACY_SECRET)
    headers = {"kid": kid} if kid else {}
    return jwt.encode(claims, signing, algorithm=alg, headers=headers)


def _b64(b: bytes) -> str:
    import base64

    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _raw_jws(header: dict[str, str], key: bytes, *, hs256: bool = False) -> str:
    """Hand-built tokens PyJWT itself refuses to create (alg confusion attacks)."""
    import hashlib
    import hmac

    claims = {
        "sub": str(uuid.uuid4()),
        "aud": "authenticated",
        "iss": ISS,
        "role": "authenticated",
        "exp": int(time.time()) + 600,
    }
    signing_input = f"{_b64(json.dumps(header).encode())}.{_b64(json.dumps(claims).encode())}"
    sig = hmac.new(key, signing_input.encode(), hashlib.sha256).digest() if hs256 else b""
    return f"{signing_input}.{_b64(sig)}"


def h(t: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {t}"}


def test_valid_tokens_map_to_one_private_studio_per_account(
    sb: TestClient, keys: tuple[Keys, str]
) -> None:
    k = keys[0]
    alice, bob = str(uuid.uuid4()), str(uuid.uuid4())
    me1 = sb.get("/api/me", headers=h(token(k, alice)))
    assert me1.status_code == 200 and me1.json()["auth_provider"] == "supabase"
    uid = me1.json()["user_id"]
    # Same account via an RS256 key and the legacy HS256 secret → the same user row.
    rs = sb.get("/api/me", headers=h(token(k, alice, alg="RS256", kid="rsa-1")))
    assert rs.json()["user_id"] == uid
    hs = sb.get("/api/me", headers=h(token(k, alice, alg="HS256", kid=None)))
    assert hs.json()["user_id"] == uid
    me2 = sb.get("/api/me", headers=h(token(k, bob))).json()
    assert me2["user_id"] != uid
    # Keys were fetched once and cached.
    assert k.hits == 1
    # Local dev sessions don't exist in this mode.
    assert sb.post("/api/session").status_code == 404


@pytest.mark.parametrize(
    "case",
    [
        "expired",
        "wrong_audience",
        "wrong_issuer",
        "anon_role",
        "service_role",
        "no_sub",
        "rogue_key_same_kid",
        "unknown_kid",
        "alg_none",
        "hs256_signed_with_public_key",
        "garbage",
        "local_dev_token",
    ],
)
def test_bad_tokens_are_refused(sb: TestClient, keys: tuple[Keys, str], case: str) -> None:
    k = keys[0]
    from cryptography.hazmat.primitives import serialization

    pub_pem = k.rsa.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    t = {
        "expired": lambda: token(k, exp=int(time.time()) - 120),
        "wrong_audience": lambda: token(k, aud="anon"),
        "wrong_issuer": lambda: token(k, iss="https://evil.example/auth/v1"),
        "anon_role": lambda: token(k, role="anon"),
        "service_role": lambda: token(k, role="service_role"),
        "no_sub": lambda: token(k, sub="", role="authenticated"),
        "rogue_key_same_kid": lambda: token(k, key=k.rogue),
        "unknown_kid": lambda: token(k, kid="nope"),
        "alg_none": lambda: _raw_jws({"alg": "none", "kid": "ec-1"}, b""),
        "hs256_signed_with_public_key": lambda: _raw_jws(
            {"alg": "HS256", "kid": "rsa-1"}, pub_pem, hs256=True
        ),
        "garbage": lambda: "not.a.jwt",
        "local_dev_token": lambda: "eyJ1aWQiOiJ4In0.local.sig",
    }[case]
    bad = t()
    res = sb.get("/api/me", headers=h(bad))
    assert res.status_code == 401, (case, res.text)
    code = res.json()["error"]["code"]
    assert code == ("session_expired" if case == "expired" else "invalid_session")
    from app.db.session import get_sessionmaker
    from app.models import User

    with get_sessionmaker()() as db:
        assert db.query(User).count() == 0  # no account is created from a refused token


def test_supabase_accounts_are_isolated(
    sb: TestClient, keys: tuple[Keys, str], media: dict[str, Path]
) -> None:
    k = keys[0]
    alice, bob = h(token(k, str(uuid.uuid4()))), h(token(k, str(uuid.uuid4())))
    with media["valid.mp4"].open("rb") as fh:
        res = sb.post("/api/projects", headers=alice, files={"file": ("a.mp4", fh)})
    assert res.status_code == 201, res.text
    pid = res.json()["id"]
    assert sb.get(f"/api/projects/{pid}", headers=bob).status_code == 404
    assert sb.get("/api/projects", headers=bob).json()["projects"] == []
    assert sb.get(f"/api/projects/{pid}", headers=alice).status_code == 200


def test_production_config_requires_https_supabase(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.config import Settings

    base = {
        "app_env": "production",
        "database_url": "postgresql://u:p@db/x",
        "secret_key": "x" * 40,
        "auth_mode": "supabase",
        "storage_provider": "supabase",
        "api_public_url": "https://api.example.com",
        "cors_origins": "https://app.example.com",
        "supabase_url": "https://p.supabase.co",
        "s3_access_key_id": "a",
        "s3_secret_access_key": "b",
    }
    s = Settings(**base)  # type: ignore[arg-type]
    assert s.resolved_s3 == ("https://p.supabase.co/storage/v1/s3", "dance-media")
    with pytest.raises(ValueError, match="SUPABASE_URL"):
        Settings(**{**base, "supabase_url": "http://p.supabase.co"})  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="S3 access keys"):
        Settings(**{**base, "s3_access_key_id": ""})  # type: ignore[arg-type]


# ---- browser sign-in config + account deletion (Supabase admin API) ---------------------------


def test_health_exposes_public_sign_in_config_only(
    migrated: Path, monkeypatch: pytest.MonkeyPatch, keys: tuple[Keys, str]
) -> None:
    from app.main import create_app

    monkeypatch.setenv("AUTH_MODE", "supabase")
    monkeypatch.setenv("SUPABASE_URL", SUPABASE_URL + "/")
    monkeypatch.setenv("SUPABASE_JWKS_URL", keys[1])
    monkeypatch.setenv("SUPABASE_ANON_KEY", "public-anon-key")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "service-role-secret")
    monkeypatch.setenv("SUPABASE_JWT_SECRET", LEGACY_SECRET)
    _clear_caches()
    with TestClient(create_app()) as c:
        body = c.get("/api/health").json()
        text = c.get("/api/health").text
    assert body["auth"] == {"supabase_url": SUPABASE_URL, "supabase_anon_key": "public-anon-key"}
    assert "service-role-secret" not in text and LEGACY_SECRET not in text

    # Without an anon key the browser is told sign-in isn't configured (auth null).
    monkeypatch.delenv("SUPABASE_ANON_KEY")
    _clear_caches()
    with TestClient(create_app()) as c:
        assert c.get("/api/health").json()["auth"] is None


def test_health_has_no_auth_config_in_local_mode(client: TestClient) -> None:
    assert client.get("/api/health").json()["auth"] is None


@pytest.fixture
def admin_api() -> Iterator[tuple[str, list[tuple[str, str, str]], dict[str, int]]]:
    """A local HTTP server standing in for Supabase's admin endpoint; records each call."""
    calls: list[tuple[str, str, str]] = []
    status = {"code": 200}

    class Handler(BaseHTTPRequestHandler):
        def do_DELETE(self) -> None:  # noqa: N802
            calls.append(("DELETE", self.path, self.headers.get("Authorization", "")))
            self.send_response(status["code"])
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, *_: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}", calls, status
    server.shutdown()


def _sb_client(monkeypatch: pytest.MonkeyPatch, url: str, service_key: str | None) -> TestClient:
    from app.auth.supabase import reset_jwks_cache
    from app.main import create_app

    monkeypatch.setenv("AUTH_MODE", "supabase")
    monkeypatch.setenv("SUPABASE_URL", url)
    monkeypatch.setenv("SUPABASE_JWT_SECRET", LEGACY_SECRET)
    if service_key:
        monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", service_key)
    else:
        monkeypatch.delenv("SUPABASE_SERVICE_ROLE_KEY", raising=False)
    reset_jwks_cache()
    _clear_caches()
    return TestClient(create_app())


def _hs_token(url: str, sub: str) -> str:
    now = int(time.time())
    claims = {
        "sub": sub,
        "aud": "authenticated",
        "iss": url + "/auth/v1",
        "role": "authenticated",
        "iat": now,
        "exp": now + 600,
    }
    return jwt.encode(claims, LEGACY_SECRET, algorithm="HS256")


def test_delete_everything_removes_the_sign_in_account(
    migrated: Path,
    monkeypatch: pytest.MonkeyPatch,
    admin_api: tuple[str, list[tuple[str, str, str]], dict[str, int]],
) -> None:
    url, calls, _ = admin_api
    sub = str(uuid.uuid4())
    with _sb_client(monkeypatch, url, "service-role-key") as c:
        h = {"Authorization": "Bearer " + _hs_token(url, sub)}
        assert c.get("/api/me", headers=h).status_code == 200
        assert c.delete("/api/me", headers=h).status_code == 204
    assert calls == [("DELETE", f"/auth/v1/admin/users/{sub}", "Bearer service-role-key")]


def test_delete_everything_still_deletes_data_when_account_removal_fails(
    migrated: Path,
    monkeypatch: pytest.MonkeyPatch,
    admin_api: tuple[str, list[tuple[str, str, str]], dict[str, int]],
) -> None:
    from sqlalchemy import select

    from app.db.session import get_sessionmaker
    from app.models import User

    url, calls, status = admin_api
    status["code"] = 500
    sub = str(uuid.uuid4())
    with _sb_client(monkeypatch, url, "service-role-key") as c:
        h = {"Authorization": "Bearer " + _hs_token(url, sub)}
        assert c.get("/api/me", headers=h).status_code == 200
        assert c.delete("/api/me", headers=h).status_code == 204
    assert len(calls) == 1
    with get_sessionmaker()() as db:
        assert db.scalars(select(User).where(User.auth_provider_id == sub)).first() is None


def test_delete_everything_without_service_key_makes_no_admin_call(
    migrated: Path,
    monkeypatch: pytest.MonkeyPatch,
    admin_api: tuple[str, list[tuple[str, str, str]], dict[str, int]],
) -> None:
    url, calls, _ = admin_api
    with _sb_client(monkeypatch, url, None) as c:
        h = {"Authorization": "Bearer " + _hs_token(url, str(uuid.uuid4()))}
        assert c.get("/api/me", headers=h).status_code == 200
        assert c.delete("/api/me", headers=h).status_code == 204
    assert calls == []
