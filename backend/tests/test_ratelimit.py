"""Rate limits (spec 26): session, upload, analysis and signed-link endpoints."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from tests.conftest import _clear_caches
from tests.test_practice_api import analysed_project


@pytest.fixture
def limited(migrated: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setenv("RATE_LIMIT_SESSIONS_PER_10_MIN", "3")
    monkeypatch.setenv("RATE_LIMIT_UPLOADS_PER_HOUR", "2")
    monkeypatch.setenv("RATE_LIMIT_ANALYSES_PER_HOUR", "2")
    monkeypatch.setenv("RATE_LIMIT_MEDIA_LINKS_PER_10_MIN", "3")
    _clear_caches()
    from app.main import create_app

    with TestClient(create_app()) as c:
        yield c


def _err(res: object) -> tuple[int, str]:
    from httpx import Response

    assert isinstance(res, Response)
    return res.status_code, res.json()["error"]["code"]


def test_session_creation_is_limited_per_client_ip(limited: TestClient) -> None:
    for _ in range(3):
        assert limited.post("/api/session").status_code == 201
    res = limited.post("/api/session")
    assert _err(res) == (429, "rate_limited")
    assert 1 <= int(res.headers["Retry-After"]) <= 600
    assert "try again" in res.json()["error"]["message"]


def test_forwarded_for_is_only_trusted_behind_configured_proxies(
    limited: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.config import get_settings

    # Untrusted: spoofed X-Forwarded-For values don't buy extra sessions.
    for i in range(3):
        assert limited.post("/api/session", headers={"X-Forwarded-For": f"9.9.9.{i}"}).is_success
    assert limited.post("/api/session", headers={"X-Forwarded-For": "8.8.8.8"}).status_code == 429
    # Behind one trusted proxy, the address it appended is the client.
    monkeypatch.setattr(get_settings(), "trusted_proxy_hops", 1)
    for _ in range(3):
        res = limited.post("/api/session", headers={"X-Forwarded-For": "spoof, 1.2.3.4"})
        assert res.status_code == 201
    assert (
        limited.post("/api/session", headers={"X-Forwarded-For": "x, 1.2.3.4"}).status_code == 429
    )
    assert (
        limited.post("/api/session", headers={"X-Forwarded-For": "x, 5.6.7.8"}).status_code == 201
    )


def test_uploads_analysis_and_media_links_are_limited_per_user(
    limited: TestClient, media: dict[str, Path]
) -> None:
    alice = {"Authorization": f"Bearer {limited.post('/api/session').json()['token']}"}
    bob = {"Authorization": f"Bearer {limited.post('/api/session').json()['token']}"}
    pid, _ = analysed_project(limited, alice, media["valid.mp4"])  # upload 1
    with media["valid.mp4"].open("rb") as fh:
        assert limited.post(
            "/api/projects", headers=alice, files={"file": ("b.mp4", fh)}
        ).is_success
    with media["valid.mp4"].open("rb") as fh:
        res = limited.post("/api/projects", headers=alice, files={"file": ("c.mp4", fh)})
    assert _err(res) == (429, "rate_limited")
    from app.db.session import get_sessionmaker
    from app.models import DanceProject

    with get_sessionmaker()() as db:  # the refused upload left nothing behind
        assert db.query(DanceProject).count() == 2
    # Limits are per user: Bob can still upload.
    with media["valid.mp4"].open("rb") as fh:
        assert limited.post("/api/projects", headers=bob, files={"file": ("d.mp4", fh)}).is_success

    for _ in range(3):
        assert limited.get(f"/api/projects/{pid}/media/source", headers=alice).status_code == 200
    assert _err(limited.get(f"/api/projects/{pid}/media/source", headers=alice)) == (
        429,
        "rate_limited",
    )

    # Analysis requests (here refused as LIMITED/conflict, but still counted) are limited too.
    for _ in range(2):
        assert limited.post(f"/api/projects/{pid}/analysis", headers=alice).status_code != 429
    assert _err(limited.post(f"/api/projects/{pid}/analysis", headers=alice))[0] == 429
    # Unauthenticated callers get 401, not a rate-limit count.
    assert limited.post(f"/api/projects/{pid}/analysis").status_code == 401


def test_windows_reset_and_old_counters_are_pruned(migrated: Path) -> None:
    from app.db.session import get_sessionmaker
    from app.models import RateLimitCounter
    from app.ratelimit import Rule, hit, prune

    rule = Rule("t", 2, 60, "x")
    with get_sessionmaker()() as db:
        t0 = 1_000_040.0  # 20 s into a 60 s window (windows start at multiples of 60)
        assert hit(db, "t:a", rule, t0) == (True, 40)
        assert hit(db, "t:a", rule, t0 + 1)[0] is True
        assert hit(db, "t:a", rule, t0 + 2) == (False, 38)
        assert hit(db, "t:b", rule, t0 + 2)[0] is True  # another subject
        assert hit(db, "t:a", rule, t0 + 41)[0] is True  # next window
        assert db.query(RateLimitCounter).count() == 3
        assert prune(db) == 3  # all long in the past relative to the real clock
        assert db.query(RateLimitCounter).count() == 0


def test_limits_can_be_disabled(migrated: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RATE_LIMITS_ENABLED", "false")
    monkeypatch.setenv("RATE_LIMIT_SESSIONS_PER_10_MIN", "1")
    _clear_caches()
    from app.main import create_app

    with TestClient(create_app()) as c:
        assert all(c.post("/api/session").status_code == 201 for _ in range(4))
