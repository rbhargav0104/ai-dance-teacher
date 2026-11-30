#!/usr/bin/env python3
"""Local stand-in for Supabase Auth (GoTrue) — TEST TOOLING ONLY, never used by the app itself.

Why: the owner supplies no Supabase project, and this build environment can't run the real GoTrue
binary, yet the browser sign-in (supabase-js) must be exercised end to end. This server speaks the
subset of the Supabase Auth HTTP API that supabase-js uses for passwordless email sign-in, with the
same wire format, and signs real HS256 access tokens that the API verifies exactly as it verifies
Supabase's legacy-secret tokens (signature, expiry, issuer, audience, role):

  POST /auth/v1/otp                         send a one-time code + PKCE sign-in link ("email")
  POST /auth/v1/verify                      code → session
  GET  /auth/v1/verify?token=&type=&redirect_to=   link → redirect with ?code= (PKCE)
  POST /auth/v1/token?grant_type=pkce       auth code + verifier → session
  POST /auth/v1/token?grant_type=refresh_token     rotate refresh token → session
  GET  /auth/v1/user                        the signed-in user
  POST /auth/v1/logout                      revoke the session's refresh tokens
  GET|DELETE /auth/v1/admin/users/{id}      service-role admin (account deletion)

Emails are not sent: they land in an in-memory outbox the E2E reads at GET /__outbox?email=.
Python stdlib only. Run: python3 scripts/e2e/auth_standin.py --port 54321 --secret <secret>
`--print-env` prints the backend settings (SUPABASE_URL, anon key, service-role key) and exits.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import secrets
import sys
import threading
import time
import uuid
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, quote, urlencode, urlsplit, urlunsplit

OTP_TTL = 600
CODE_TTL = 300


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def b64url_decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def sign_jwt(claims: dict[str, Any], secret: str) -> str:
    header = b64url(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    payload = b64url(json.dumps(claims, separators=(",", ":")).encode())
    sig = hmac.new(secret.encode(), f"{header}.{payload}".encode(), hashlib.sha256).digest()
    return f"{header}.{payload}.{b64url(sig)}"


def verify_jwt(token: str, secret: str) -> dict[str, Any] | None:
    try:
        header, payload, sig = token.split(".")
        expected = hmac.new(secret.encode(), f"{header}.{payload}".encode(), hashlib.sha256).digest()
        if not hmac.compare_digest(expected, b64url_decode(sig)):
            return None
        claims: dict[str, Any] = json.loads(b64url_decode(payload))
    except (ValueError, json.JSONDecodeError):
        return None
    if claims.get("exp", 0) < time.time():
        return None
    return claims


def iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, UTC).isoformat().replace("+00:00", "Z")


class State:
    def __init__(self, external: str, secret: str, jwt_exp: int, allowed_origins: list[str]) -> None:
        self.external = external.rstrip("/")
        self.secret = secret
        self.jwt_exp = jwt_exp
        self.allowed = allowed_origins
        self.lock = threading.Lock()
        self.users: dict[str, dict[str, Any]] = {}  # id → user
        self.otps: dict[str, dict[str, Any]] = {}  # email → latest pending sign-in
        self.codes: dict[str, dict[str, Any]] = {}  # PKCE auth code → pending session
        self.refresh: dict[str, dict[str, Any]] = {}  # refresh token → {user_id, session_id, revoked}
        self.outbox: dict[str, list[dict[str, Any]]] = {}

    @property
    def issuer(self) -> str:
        return self.external + "/auth/v1"

    def user_by_email(self, email: str) -> dict[str, Any] | None:
        return next((u for u in self.users.values() if u["email"] == email), None)

    def session(self, user: dict[str, Any], session_id: str | None = None) -> dict[str, Any]:
        now = time.time()
        sid = session_id or str(uuid.uuid4())
        claims = {
            "iss": self.issuer,
            "aud": "authenticated",
            "sub": user["id"],
            "email": user["email"],
            "role": "authenticated",
            "aal": "aal1",
            "session_id": sid,
            "is_anonymous": False,
            "iat": int(now),
            "exp": int(now) + self.jwt_exp,
        }
        refresh = secrets.token_urlsafe(24)
        self.refresh[refresh] = {"user_id": user["id"], "session_id": sid, "revoked": False}
        user["last_sign_in_at"] = iso(now)
        return {
            "access_token": sign_jwt(claims, self.secret),
            "token_type": "bearer",
            "expires_in": self.jwt_exp,
            "expires_at": int(now) + self.jwt_exp,
            "refresh_token": refresh,
            "user": user,
        }


def make_handler(state: State) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:  # quiet, but keep a trace on stderr
            sys.stderr.write("auth-standin: " + (fmt % args) + "\n")

        # ---- plumbing -------------------------------------------------------------------------
        def cors(self) -> None:
            origin = self.headers.get("Origin")
            if origin:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Credentials", "true")
                self.send_header(
                    "Access-Control-Allow-Headers",
                    "authorization, apikey, content-type, x-client-info, x-supabase-api-version",
                )
                self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")

        def reply(self, status: int, body: Any = None, headers: dict[str, str] | None = None) -> None:
            data = b"" if body is None else json.dumps(body).encode()
            self.send_response(status)
            self.cors()
            if body is not None:
                self.send_header("Content-Type", "application/json")
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def error(self, status: int, code: str, msg: str) -> None:
            self.reply(status, {"code": status, "error_code": code, "msg": msg})

        def body(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or 0)
            if not length:
                return {}
            try:
                parsed = json.loads(self.rfile.read(length))
            except json.JSONDecodeError:
                return {}
            return parsed if isinstance(parsed, dict) else {}

        def bearer(self) -> dict[str, Any] | None:
            auth = self.headers.get("Authorization", "")
            if not auth.lower().startswith("bearer "):
                return None
            return verify_jwt(auth.split(" ", 1)[1].strip(), state.secret)

        def allowed_redirect(self, url: str | None) -> str:
            if url:
                parts = urlsplit(url)
                origin = f"{parts.scheme}://{parts.netloc}"
                if origin in state.allowed:
                    return url
            return state.allowed[0] + "/"

        # ---- routes ---------------------------------------------------------------------------
        def do_OPTIONS(self) -> None:  # noqa: N802
            self.reply(204)

        def do_GET(self) -> None:  # noqa: N802
            url = urlsplit(self.path)
            query = {k: v[0] for k, v in parse_qs(url.query).items()}
            if url.path == "/__outbox":
                with state.lock:
                    mails = state.outbox.get(query.get("email", "").lower(), [])
                    self.reply(200, mails[-1] if mails else None)
                return
            if url.path == "/auth/v1/verify":
                self.verify_link(query)
                return
            if url.path == "/auth/v1/user":
                claims = self.bearer()
                with state.lock:
                    user = state.users.get(claims["sub"]) if claims else None
                if not user:
                    self.error(401, "bad_jwt", "invalid JWT")
                else:
                    self.reply(200, user)
                return
            if url.path.startswith("/auth/v1/admin/users/"):
                if not self.service_role():
                    return
                with state.lock:
                    user = state.users.get(url.path.rsplit("/", 1)[1])
                if user:
                    self.reply(200, user)
                else:
                    self.error(404, "user_not_found", "User not found")
                return
            self.error(404, "not_found", "not found")

        def do_DELETE(self) -> None:  # noqa: N802
            url = urlsplit(self.path)
            if url.path.startswith("/auth/v1/admin/users/"):
                if not self.service_role():
                    return
                uid = url.path.rsplit("/", 1)[1]
                with state.lock:
                    user = state.users.pop(uid, None)
                    for rec in state.refresh.values():
                        if rec["user_id"] == uid:
                            rec["revoked"] = True
                if user:
                    self.reply(200, {})
                else:
                    self.error(404, "user_not_found", "User not found")
                return
            self.error(404, "not_found", "not found")

        def do_POST(self) -> None:  # noqa: N802
            url = urlsplit(self.path)
            query = {k: v[0] for k, v in parse_qs(url.query).items()}
            body = self.body()
            if url.path == "/auth/v1/otp":
                self.otp(body, query)
            elif url.path == "/auth/v1/verify":
                self.verify_code(body)
            elif url.path == "/auth/v1/token":
                self.token(query.get("grant_type", ""), body)
            elif url.path == "/auth/v1/logout":
                claims = self.bearer()
                if claims:
                    with state.lock:
                        for rec in state.refresh.values():
                            if rec["session_id"] == claims.get("session_id"):
                                rec["revoked"] = True
                self.reply(204)
            else:
                self.error(404, "not_found", "not found")

        def service_role(self) -> bool:
            claims = self.bearer()
            if not claims or claims.get("role") != "service_role":
                self.error(403, "not_admin", "User not allowed")
                return False
            return True

        def otp(self, body: dict[str, Any], query: dict[str, str]) -> None:
            email = str(body.get("email") or "").strip().lower()
            if "@" not in email or "." not in email.split("@")[-1]:
                self.error(400, "email_address_invalid", "Email address is invalid")
                return
            with state.lock:
                pending = state.otps.get(email)
                if pending and time.time() - pending["sent_at"] < 2:
                    self.error(429, "over_email_send_rate_limit", "email rate limit exceeded")
                    return
                user = state.user_by_email(email)
                if user is None:
                    if body.get("create_user") is False:
                        self.error(422, "otp_disabled", "Signups not allowed for otp")
                        return
                    now = iso(time.time())
                    user = {
                        "id": str(uuid.uuid4()),
                        "aud": "authenticated",
                        "role": "authenticated",
                        "email": email,
                        "phone": "",
                        "app_metadata": {"provider": "email", "providers": ["email"]},
                        "user_metadata": {},
                        "identities": [],
                        "created_at": now,
                        "updated_at": now,
                        "is_anonymous": False,
                    }
                    state.users[user["id"]] = user
                otp = f"{secrets.randbelow(10**6):06d}"
                token_hash = hashlib.sha224((email + otp).encode()).hexdigest()
                redirect = self.allowed_redirect(query.get("redirect_to"))
                state.otps[email] = {
                    "otp": otp,
                    "hash": token_hash,
                    "sent_at": time.time(),
                    "used": False,
                    "challenge": body.get("code_challenge"),
                    "method": (body.get("code_challenge_method") or "").lower(),
                    "redirect": redirect,
                }
                link = f"{state.issuer}/verify?" + urlencode(
                    {"token": token_hash, "type": "magiclink", "redirect_to": redirect}
                )
                state.outbox.setdefault(email, []).append(
                    {"to": email, "subject": "Your sign-in code", "code": otp, "link": link}
                )
            self.reply(200, {})

        def take_otp(self, match: str, by: str) -> tuple[dict[str, Any], dict[str, Any]] | None:
            """Find an unused, unexpired pending sign-in by code (per email) or by link hash."""
            for email, rec in state.otps.items():
                if rec["used"] or time.time() - rec["sent_at"] > OTP_TTL:
                    continue
                if (by == "hash" and hmac.compare_digest(rec["hash"], match)) or (
                    by.startswith("code:") and email == by[5:] and hmac.compare_digest(rec["otp"], match)
                ):
                    rec["used"] = True
                    user = state.user_by_email(email)
                    if user is None:
                        return None
                    user.setdefault("email_confirmed_at", iso(time.time()))
                    user.setdefault("confirmed_at", user["email_confirmed_at"])
                    return rec, user
            return None

        def verify_code(self, body: dict[str, Any]) -> None:
            email = str(body.get("email") or "").strip().lower()
            token = str(body.get("token") or "").strip()
            with state.lock:
                found = self.take_otp(token, f"code:{email}") if email and token else None
                session = state.session(found[1]) if found else None
            if session is None:
                self.error(403, "otp_expired", "Token has expired or is invalid")
            else:
                self.reply(200, session)

        def verify_link(self, query: dict[str, str]) -> None:
            redirect = self.allowed_redirect(query.get("redirect_to"))
            with state.lock:
                found = self.take_otp(query.get("token", ""), "hash")
                code = None
                if found and found[0]["challenge"]:
                    code = str(uuid.uuid4())
                    state.codes[code] = {
                        "user_id": found[1]["id"],
                        "challenge": found[0]["challenge"],
                        "method": found[0]["method"],
                        "at": time.time(),
                    }
            parts = urlsplit(redirect)
            if code:
                q = parts.query + ("&" if parts.query else "") + "code=" + quote(code)
                target = urlunsplit((parts.scheme, parts.netloc, parts.path, q, ""))
            else:
                frag = urlencode(
                    {
                        "error": "access_denied",
                        "error_code": "otp_expired",
                        "error_description": "Email link is invalid or has expired",
                    }
                )
                target = urlunsplit((parts.scheme, parts.netloc, parts.path, parts.query, frag))
            self.send_response(303)
            self.send_header("Location", target)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def token(self, grant: str, body: dict[str, Any]) -> None:
            with state.lock:
                if grant == "pkce":
                    rec = state.codes.pop(str(body.get("auth_code") or ""), None)
                    verifier = str(body.get("code_verifier") or "")
                    ok = False
                    if rec and time.time() - rec["at"] < CODE_TTL:
                        if rec["method"] == "s256":
                            ok = hmac.compare_digest(
                                b64url(hashlib.sha256(verifier.encode()).digest()), rec["challenge"]
                            )
                        else:
                            ok = hmac.compare_digest(verifier, rec["challenge"])
                    user = state.users.get(rec["user_id"]) if rec and ok else None
                    if user is None:
                        self.error(400, "flow_state_not_found", "invalid flow state, no valid flow state found")
                        return
                    self.reply(200, state.session(user))
                    return
                if grant == "refresh_token":
                    rec = state.refresh.get(str(body.get("refresh_token") or ""))
                    user = state.users.get(rec["user_id"]) if rec and not rec["revoked"] else None
                    if rec is None or user is None:
                        self.error(400, "refresh_token_not_found", "Invalid Refresh Token: Refresh Token Not Found")
                        return
                    rec["revoked"] = True  # rotation
                    self.reply(200, state.session(user, rec["session_id"]))
                    return
            self.error(400, "unsupported_grant_type", "unsupported_grant_type")

    return Handler


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=54321)
    ap.add_argument("--secret", required=True, help="HS256 secret (the API's SUPABASE_JWT_SECRET)")
    ap.add_argument("--jwt-exp", type=int, default=3600)
    ap.add_argument("--allow-origin", action="append", default=None)
    ap.add_argument("--print-env", action="store_true")
    args = ap.parse_args()
    external = f"http://{args.host}:{args.port}"
    if args.print_env:
        far = int(time.time()) + 10 * 365 * 86400
        iss = external + "/auth/v1"
        print(f"SUPABASE_URL={external}")
        print("SUPABASE_ANON_KEY=" + sign_jwt({"iss": iss, "role": "anon", "exp": far}, args.secret))
        print(
            "SUPABASE_SERVICE_ROLE_KEY="
            + sign_jwt({"iss": iss, "role": "service_role", "exp": far}, args.secret)
        )
        return
    origins = args.allow_origin or ["http://localhost:3000", "http://127.0.0.1:3000"]
    state = State(external, args.secret, args.jwt_exp, origins)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(state))
    print(f"auth stand-in on {external} (issuer {state.issuer})", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
