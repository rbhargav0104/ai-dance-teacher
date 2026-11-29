"""Fixed-window rate limits shared by every API process (spec 26).

Counters live in the database (`rate_limit_counters`), so limits hold across API restarts and
across several API instances. Each hit is one atomic upsert (`INSERT … ON CONFLICT DO UPDATE …
RETURNING count`) on SQLite and PostgreSQL alike. If the counter store itself fails, the request
is allowed and the failure logged: a broken limiter must not take the studio down.
"""

from __future__ import annotations

import logging
import math
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy import delete
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.auth.deps import CurrentUser
from app.config import Settings, get_settings
from app.db.session import get_db
from app.errors import ApiError
from app.models import RateLimitCounter

log = logging.getLogger("app.ratelimit")


@dataclass(frozen=True)
class Rule:
    name: str
    limit: int
    window_seconds: int
    message: str


def rules(settings: Settings) -> dict[str, Rule]:
    return {
        "session": Rule(
            "session",
            settings.rate_limit_sessions_per_10_min,
            600,
            "Too many sign-ins from this network.",
        ),
        "upload": Rule(
            "upload", settings.rate_limit_uploads_per_hour, 3600, "You've uploaded a lot of videos."
        ),
        "analysis": Rule(
            "analysis",
            settings.rate_limit_analyses_per_hour,
            3600,
            "You've started a lot of analyses.",
        ),
        "media": Rule(
            "media",
            settings.rate_limit_media_links_per_10_min,
            600,
            "Too many video links were requested.",
        ),
    }


def hit(db: Session, bucket: str, rule: Rule, now: float | None = None) -> tuple[bool, int]:
    """Count one request in `bucket`'s current window. Returns (allowed, retry_after_seconds)."""
    t = time.time() if now is None else now
    window = int(t // rule.window_seconds) * rule.window_seconds
    insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    stmt = insert(RateLimitCounter).values(bucket=bucket[:160], window_start=window, count=1)
    upsert = stmt.on_conflict_do_update(
        index_elements=["bucket", "window_start"],
        set_={"count": RateLimitCounter.count + 1},
    ).returning(RateLimitCounter.count)
    count = int(db.execute(upsert).scalar_one())
    db.commit()
    retry_after = max(1, math.ceil(window + rule.window_seconds - t))
    return count <= rule.limit, retry_after


def prune(db: Session, older_than_seconds: int = 2 * 3600) -> int:
    """Drop windows that ended long ago (called from the worker's maintenance pass)."""
    cutoff = int(time.time()) - older_than_seconds
    res = db.execute(delete(RateLimitCounter).where(RateLimitCounter.window_start < cutoff))
    db.commit()
    return int(res.rowcount or 0)


def client_ip(request: Request, settings: Settings) -> str:
    """The caller's address. Behind N trusted proxies (Railway, Vercel rewrites) the real client
    is the N-th address from the right of X-Forwarded-For; untrusted headers are ignored."""
    hops = settings.trusted_proxy_hops
    if hops > 0:
        parts = [p.strip() for p in request.headers.get("x-forwarded-for", "").split(",")]
        parts = [p for p in parts if p]
        if len(parts) >= hops:
            return parts[-hops][:64]
    return (request.client.host if request.client else "unknown")[:64]


def _enforce(db: Session, settings: Settings, rule_name: str, subject: str) -> None:
    if not settings.rate_limits_enabled:
        return
    rule = rules(settings)[rule_name]
    try:
        allowed, retry_after = hit(db, f"{rule_name}:{subject}", rule)
    except SQLAlchemyError:
        db.rollback()
        log.warning("rate_limit_store_failed", extra={"rule": rule_name})
        return
    if not allowed:
        log.info("rate_limited", extra={"rule": rule_name})
        minutes = math.ceil(retry_after / 60)
        wait = f"{retry_after} seconds" if retry_after < 120 else f"{minutes} minutes"
        raise ApiError(
            429,
            "rate_limited",
            f"{rule.message} Please try again in {wait}.",
            headers={"Retry-After": str(retry_after)},
        )


def per_user(rule_name: str) -> Callable[..., None]:
    def dependency(
        user: CurrentUser,
        db: Annotated[Session, Depends(get_db)],
        settings: Annotated[Settings, Depends(get_settings)],
    ) -> None:
        _enforce(db, settings, rule_name, f"user:{user.id}")

    return dependency


def per_ip(rule_name: str) -> Callable[..., None]:
    def dependency(
        request: Request,
        db: Annotated[Session, Depends(get_db)],
        settings: Annotated[Settings, Depends(get_settings)],
    ) -> None:
        _enforce(db, settings, rule_name, f"ip:{client_ip(request, settings)}")

    return dependency
