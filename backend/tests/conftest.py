from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient

BACKEND = Path(__file__).resolve().parent.parent

pytest_plugins = ["tests.media_factory"]


def _clear_caches() -> None:
    from app.config import get_settings
    from app.db.session import get_engine, get_sessionmaker
    from app.jobs.worker import reset_worker
    from app.storage import get_storage

    reset_worker()
    for fn in (get_settings, get_engine, get_sessionmaker, get_storage):
        fn.cache_clear()


def _reset_postgres(url: str) -> None:
    from sqlalchemy import create_engine, text

    from app.config import Settings

    engine = create_engine(Settings(database_url=url).resolved_database_url)
    with engine.begin() as conn:
        conn.execute(text("DROP SCHEMA IF EXISTS public CASCADE"))
        conn.execute(text("CREATE SCHEMA public"))
    engine.dispose()


def on_postgres() -> bool:
    return bool(os.environ.get("TEST_DATABASE_URL"))


def migrate(url: str) -> None:
    cfg = Config(str(BACKEND / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", url)
    command.upgrade(cfg, "head")


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("MODEL_PATH", str(tmp_path / "models" / "missing.task"))
    monkeypatch.setenv("SECRET_KEY", "test-secret-key-that-is-long-enough-123456")
    monkeypatch.setenv("WORKER_MODE", "manual")
    monkeypatch.delenv("DATABASE_URL", raising=False)
    pg = os.environ.get("TEST_DATABASE_URL")
    if pg:
        # Whole suite on PostgreSQL (CI `backend-postgres` job): a fresh empty schema per test.
        _reset_postgres(pg)
        monkeypatch.setenv("DATABASE_URL", pg)
    _clear_caches()
    yield tmp_path
    _clear_caches()


@pytest.fixture
def migrated(env: Path) -> Path:
    from app.config import get_settings

    migrate(get_settings().resolved_database_url)
    return env


@pytest.fixture
def client(migrated: Path) -> Iterator[TestClient]:
    from app.main import create_app

    with TestClient(create_app()) as c:
        yield c


@pytest.fixture
def auth_headers(client: TestClient) -> dict[str, str]:
    token = client.post("/api/session").json()["token"]
    return {"Authorization": f"Bearer {token}"}
