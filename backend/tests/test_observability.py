"""Observability (spec 29): correlated structured logs, upload outcomes, metrics, readiness —
and nothing personal (no tokens, signed links or media) in any of it."""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from tests.conftest import _clear_caches
from tests.test_practice_api import analysed_project


class _Capture(logging.Handler):
    def __init__(self) -> None:
        super().__init__()
        from app.logging_setup import JsonFormatter

        self.setFormatter(JsonFormatter())
        self.lines: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.lines.append(self.format(record))

    def events(self, name: str) -> list[dict[str, object]]:
        out = [json.loads(line) for line in self.lines]
        return [e for e in out if e["event"] == name]


@pytest.fixture
def logs(client: TestClient) -> Iterator[_Capture]:
    cap = _Capture()
    root = logging.getLogger("app")
    root.addHandler(cap)
    from app.observability import metrics

    metrics.reset()
    yield cap
    root.removeHandler(cap)


def test_requests_are_correlated_and_never_log_tokens(
    client: TestClient, logs: _Capture, auth_headers: dict[str, str], media: dict[str, Path]
) -> None:
    pid, _ = analysed_project(client, auth_headers, media["valid.mp4"])
    url = client.get(f"/api/projects/{pid}/media/source", headers=auth_headers).json()["url"]
    token = url.rsplit("/", 1)[1]
    res = client.get(url, headers={"X-Request-ID": "trace123"})
    assert res.headers["X-Request-ID"] == "trace123"
    req = [e for e in logs.events("request") if e["request_id"] == "trace123"]
    assert (
        req and req[0]["path"] == "/api/media/<token>" and req[0]["route"] == "/api/media/{token}"
    )
    bearer = auth_headers["Authorization"].split()[1]
    everything = "\n".join(logs.lines)
    assert token not in everything and bearer not in everything
    # Uvicorn's own access log (full request lines incl. tokens) is switched off.
    assert logging.getLogger("uvicorn.access").disabled is True
    # Bad request ids are replaced, not echoed into logs.
    res = client.get("/api/health/live", headers={"X-Request-ID": "x" * 100})
    assert len(res.headers["X-Request-ID"]) == 32


def test_upload_outcomes_are_logged_with_their_reason(
    client: TestClient, logs: _Capture, auth_headers: dict[str, str], media: dict[str, Path]
) -> None:
    from app.observability import metrics

    with media["valid.mp4"].open("rb") as fh:
        ok = client.post("/api/projects", headers=auth_headers, files={"file": ("a.mp4", fh)})
    assert ok.status_code == 201
    bad = client.post(
        "/api/projects", headers=auth_headers, files={"file": ("notes.txt", b"hello", "text/plain")}
    )
    assert bad.status_code in (400, 415, 422)
    code = bad.json()["error"]["code"]
    accepted = logs.events("upload_accepted")
    rejected = logs.events("upload_rejected")
    assert len(accepted) == 1 and accepted[0]["kind"] == "reference"
    assert len(rejected) == 1 and rejected[0]["reason"] == code
    counters = {
        (c["name"], c["labels"].get("outcome"), c["labels"].get("reason")): c["value"]
        for c in metrics.snapshot()["counters"]  # type: ignore[union-attr]
    }
    assert counters[("uploads_total", "accepted", "ok")] == 1
    assert counters[("uploads_total", "rejected", code)] == 1


def test_ops_metrics_report_api_and_queue_without_personal_data(
    client: TestClient, logs: _Capture, auth_headers: dict[str, str], media: dict[str, Path]
) -> None:
    pid, _ = analysed_project(client, auth_headers, media["valid.mp4"])
    client.get(f"/api/projects/{pid}", headers=auth_headers)
    client.get("/api/projects/does-not-exist", headers=auth_headers)
    body = client.get("/api/ops/metrics").json()
    names = {c["name"] for c in body["api_process"]["counters"]}
    assert {"http_requests_total", "http_errors_total", "uploads_total"} <= names
    routes = {s["labels"]["route"] for s in body["api_process"]["summaries"]}
    assert "/api/projects/{project_id}" in routes  # templates, never concrete ids
    text = json.dumps(body)
    assert pid not in text
    me = client.get("/api/me", headers=auth_headers).json()["user_id"]
    assert me not in text
    assert body["queue"]["workers"] == [] and "oldest_queued_age_seconds" in body["queue"]


def test_ops_metrics_need_the_token_when_set_and_vanish_in_production(
    migrated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api.ops import _authorize
    from app.config import AppEnv, Settings
    from app.errors import ApiError

    monkeypatch.setenv("OPS_TOKEN", "ops-secret-value")
    _clear_caches()
    from app.main import create_app

    with TestClient(create_app()) as c:
        assert c.get("/api/ops/metrics").status_code == 404
        assert (
            c.get("/api/ops/metrics", headers={"Authorization": "Bearer nope"}).status_code == 404
        )
        ok = c.get("/api/ops/metrics", headers={"Authorization": "Bearer ops-secret-value"})
        assert ok.status_code == 200
    prod = Settings.model_construct(app_env=AppEnv.production, ops_token="")
    with pytest.raises(ApiError) as exc:
        _authorize(prod, None)
    assert exc.value.status_code == 404


def test_readiness_endpoint(client: TestClient) -> None:
    res = client.get("/api/health/ready")
    assert res.status_code == 200 and res.json() == {"status": "ready"}
