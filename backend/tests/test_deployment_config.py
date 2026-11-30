"""Outcome 11: the prepared deployment files stay in step with the code.

- deployment/production.env.example names only real settings, and once its CHANGE_ME values are
  filled in it passes the production safety checks; left unfilled it is refused.
- docker-compose.yml, the Railway configs and the dev container start the same app the tests cover.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.config import REPO_ROOT, Settings

PROD_ENV = REPO_ROOT / "deployment" / "production.env.example"

FILLED = {
    "SECRET_KEY": "s" * 48,
    "DATABASE_URL": "postgresql://postgres.ref:pw@aws-0-eu.pooler.supabase.com:5432/postgres",
    "API_PUBLIC_URL": "https://api.example.app",
    "CORS_ORIGINS": "https://dance.example.app",
    "OPS_TOKEN": "o" * 40,
    "SUPABASE_URL": "https://abcdefgh.supabase.co",
    "SUPABASE_ANON_KEY": "anon-public-key",
    "SUPABASE_SERVICE_ROLE_KEY": "service-role-key",
    "S3_ACCESS_KEY_ID": "key-id",
    "S3_SECRET_ACCESS_KEY": "key-secret",
    "S3_REGION": "eu-central-1",
}


def _read_env(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, _, value = line.partition("=")
        values[key.strip()] = value.strip()
    return values


def _apply(monkeypatch: pytest.MonkeyPatch, values: dict[str, str]) -> None:
    for key in Settings.model_fields:
        monkeypatch.delenv(key.upper(), raising=False)
    for k, v in values.items():
        monkeypatch.setenv(k, v)


def test_every_production_key_is_a_real_setting() -> None:
    fields = {name.upper() for name in Settings.model_fields}
    unknown = sorted(set(_read_env(PROD_ENV)) - fields)
    assert unknown == []


def test_every_change_me_has_a_filled_test_value() -> None:
    placeholders = {k for k, v in _read_env(PROD_ENV).items() if v == "CHANGE_ME"}
    assert placeholders == set(FILLED)


def test_filled_production_env_passes_the_safety_checks(monkeypatch: pytest.MonkeyPatch) -> None:
    values = {k: FILLED.get(k, v) for k, v in _read_env(PROD_ENV).items()}
    _apply(monkeypatch, values)
    s = Settings(_env_file=None)  # type: ignore[call-arg]
    assert s.production_problems() == []
    assert s.worker_mode == "external"
    assert s.resolved_s3[0] == "https://abcdefgh.supabase.co/storage/v1/s3"
    assert s.resolved_s3[1] == "dance-media"


def test_unfilled_production_env_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    _apply(monkeypatch, _read_env(PROD_ENV))
    with pytest.raises(ValidationError, match="SECRET_KEY"):
        Settings(_env_file=None)  # type: ignore[call-arg]


def test_railway_configs_use_the_tested_image_and_commands() -> None:
    api = json.loads((REPO_ROOT / "deployment" / "railway" / "api.json").read_text())
    worker = json.loads((REPO_ROOT / "deployment" / "railway" / "worker.json").read_text())
    for cfg in (api, worker):
        assert cfg["build"]["dockerfilePath"] == "backend/Dockerfile"
        assert (REPO_ROOT / cfg["build"]["dockerfilePath"]).is_file()
    assert api["deploy"]["preDeployCommand"] == ["alembic upgrade head"]
    assert "app.main:app" in api["deploy"]["startCommand"]
    assert api["deploy"]["healthcheckPath"] == "/api/health/ready"
    assert worker["deploy"]["startCommand"] == "python -m app.jobs.run_worker"


def test_compose_runs_api_and_a_separate_worker_on_postgres() -> None:
    text = (REPO_ROOT / "docker-compose.yml").read_text()
    assert "WORKER_MODE: external" in text
    assert re.search(r"command: \[\"python\", \"-m\", \"app.jobs.run_worker\"\]", text)
    assert "postgres:16" in text
    # No real secrets: only the documented local-only password.
    assert set(re.findall(r"POSTGRES_PASSWORD: (\S+)", text)) == {"adt-local-only"}


def test_dev_container_forwards_only_the_web_app_and_starts_it() -> None:
    raw = (REPO_ROOT / ".devcontainer" / "devcontainer.json").read_text()
    cfg = json.loads(re.sub(r"^\s*//.*$", "", raw, flags=re.M))
    assert cfg["forwardPorts"] == [3000]
    assert cfg["postStartCommand"] == "bash scripts/start.sh"
    assert (REPO_ROOT / "scripts" / "start.sh").is_file()
    assert (REPO_ROOT / ".devcontainer" / "post-create.sh").is_file()
