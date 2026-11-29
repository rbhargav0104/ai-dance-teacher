"""Outcome 10 exit gate, part 1: one user cannot access another user's metadata or media.

Every API route that takes a resource id is enumerated from the app itself, so a route added
later without an ownership check fails this test until it is covered here.
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from tests.conftest import _clear_caches
from tests.test_practice_api import analysed_project, post_attempt

# A valid body for every route with one, so the ownership check is what answers (not 422).
BODIES: dict[tuple[str, str], dict[str, object]] = {
    ("PATCH", "/api/projects/{project_id}/segments"): {
        "sections": [{"start": 0.0, "end": 1.0}, {"start": 1.0, "end": 2.0}]
    },
    ("PATCH", "/api/projects/{project_id}/segments/{section_id}"): {"title": "pwned"},
    ("POST", "/api/projects/{project_id}/analysis"): {"rerun": True},
    ("POST", "/api/practice-sessions/{session_id}/analysis"): {"rerun": True},
    ("POST", "/api/projects/{project_id}/subject"): {"person": 1},
    ("POST", "/api/practice-sessions/{session_id}/subject"): {"person": 1},
}
MULTIPART = {("POST", "/api/projects/{project_id}/practice-sessions")}


@pytest.fixture
def client(migrated: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setenv("MAX_DURATION_SECONDS", "20")
    _clear_caches()
    from app.main import create_app

    with TestClient(create_app()) as c:
        yield c


def _user(c: TestClient) -> dict[str, str]:
    return {"Authorization": f"Bearer {c.post('/api/session').json()['token']}"}


def test_every_id_route_hides_other_users_resources(
    client: TestClient, media: dict[str, Path]
) -> None:
    from app.main import create_app

    alice = _user(client)
    pid, sid = analysed_project(client, alice, media["valid.mp4"])
    code, attempt = post_attempt(client, alice, pid, media["valid.webm"])
    assert code == 201, attempt
    session_id = str(attempt["id"])
    before = client.get(f"/api/projects/{pid}", headers=alice).json()
    before_sections = client.get(f"/api/projects/{pid}/segments", headers=alice).json()

    bob = _user(client)
    ids = {"project_id": pid, "session_id": session_id, "section_id": sid, "kind": "source"}
    checked = []
    for route in create_app().routes:
        if not isinstance(route, APIRoute) or not any(k in route.path for k in ids):
            continue
        if "{token}" in route.path:
            continue  # signed media: covered below
        url = route.path.format(**ids)
        for method in sorted(route.methods):
            key = (method, route.path)
            if key in MULTIPART:
                with media["valid.webm"].open("rb") as fh:
                    res = client.request(
                        method, url, headers=bob, files={"file": ("a.webm", fh, "video/webm")}
                    )
            else:
                res = client.request(method, url, headers=bob, json=BODIES.get(key))
            assert res.status_code == 404, f"{method} {route.path} → {res.status_code} {res.text}"
            body = res.text
            assert pid not in body and session_id not in body and sid not in body
            # The same answer as for an id that never existed: nothing to probe.
            missing = route.path.format(**{k: ("0" * 32 if k != "kind" else "source") for k in ids})
            if key in MULTIPART:
                with media["valid.webm"].open("rb") as fh:
                    res2 = client.request(
                        method, missing, headers=bob, files={"file": ("a.webm", fh, "video/webm")}
                    )
            else:
                res2 = client.request(method, missing, headers=bob, json=BODIES.get(key))
            assert (res2.status_code, res2.json()["error"]) == (404, res.json()["error"])
            checked.append(key)
    assert len(checked) >= 20, checked  # the sweep really ran over the API surface

    # Lists and dashboards: Bob sees nothing of Alice's.
    assert client.get("/api/projects", headers=bob).json()["projects"] == []
    progress = client.get("/api/progress", headers=bob).json()
    assert pid not in str(progress)

    # Alice's data is untouched by everything Bob tried.
    after = client.get(f"/api/projects/{pid}", headers=alice).json()
    assert after["status"] == before["status"] and after["title"] == before["title"]
    assert client.get(f"/api/projects/{pid}/segments", headers=alice).json() == before_sections
    assert client.get(f"/api/practice-sessions/{session_id}", headers=alice).status_code == 200


def test_signed_media_is_owner_bound_short_lived_and_tamper_proof(
    client: TestClient, media: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.config import get_settings
    from app.db.session import get_sessionmaker
    from app.media import signing
    from app.models import DanceProject

    alice = _user(client)
    pid, _sid = analysed_project(client, alice, media["valid.mp4"])
    grant = client.get(f"/api/projects/{pid}/media/source", headers=alice).json()
    assert grant["expires_in"] <= 15 * 60
    ok = client.get(grant["url"], headers={"Range": "bytes=0-99"})
    assert ok.status_code == 206 and len(ok.content) == 100
    assert "no-store" in ok.headers["cache-control"]

    token = grant["url"].rsplit("/", 1)[1]
    tampered = token[:-2] + ("AA" if token[-2:] != "AA" else "BB")
    assert client.get(f"/api/media/{tampered}").status_code == 403

    settings = get_settings()
    with get_sessionmaker()() as db:
        project = db.get(DanceProject, pid)
        assert project is not None and project.reference_video is not None
        alice_key = project.reference_video.source_object_key
    bob = _user(client)
    bob_id = client.get("/api/me", headers=bob).json()["user_id"]
    # Even a correctly signed token naming Bob cannot reach an object under Alice's prefix.
    forged = signing.sign_media(
        settings, signing.MediaGrant(object_key=alice_key, user_id=bob_id, content_type="video/mp4")
    )
    assert client.get(f"/api/media/{forged}").status_code == 403

    # Expired links stop working.
    monkeypatch.setattr(signing, "MEDIA_TOKEN_TTL_SECONDS", -1)
    res = client.get(grant["url"])
    assert res.status_code == 403 and res.json()["error"]["code"] == "media_link_expired"
    monkeypatch.setattr(signing, "MEDIA_TOKEN_TTL_SECONDS", 15 * 60)

    # Once Alice deletes the dance, her old link is dead too.
    assert client.get(grant["url"]).status_code in (200, 206)
    assert client.delete(f"/api/projects/{pid}", headers=alice).status_code == 204
    assert client.get(grant["url"]).status_code in (403, 404, 410)
