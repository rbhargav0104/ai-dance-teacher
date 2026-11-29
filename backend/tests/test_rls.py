"""Row level security on PostgreSQL (migration 0010), checked the way Supabase applies it:
as the `authenticated` role with the request's JWT subject, against real rows."""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

from tests.conftest import migrate, on_postgres

pytestmark = pytest.mark.skipif(not on_postgres(), reason="PostgreSQL run only")

TABLES = [
    "users",
    "dance_projects",
    "reference_videos",
    "dance_segments",
    "reference_pose_frames",
    "practice_sessions",
    "user_pose_frames",
    "performance_scores",
    "feedback_items",
    "analysis_jobs",
]


@pytest.fixture
def supabase_like(env: Path) -> Iterator[str]:
    """Supabase's auth schema in miniature: `auth.uid()` reads the request's JWT subject."""
    from app.config import get_settings

    url = get_settings().resolved_database_url
    engine = create_engine(url)
    with engine.begin() as conn:
        conn.execute(text("CREATE SCHEMA IF NOT EXISTS auth"))
        conn.execute(
            text(
                "CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS "
                "$$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$"
            )
        )
        conn.execute(
            text(
                "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') "
                "THEN CREATE ROLE authenticated NOLOGIN; END IF; END $$"
            )
        )
        conn.execute(text("GRANT USAGE ON SCHEMA auth, public TO authenticated"))
    migrate(url)
    with engine.begin() as conn:
        conn.execute(text("GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated"))
    yield url
    with engine.begin() as conn:
        conn.execute(text("DROP SCHEMA public CASCADE"))
        conn.execute(text("CREATE SCHEMA public"))
        conn.execute(text("DROP SCHEMA auth CASCADE"))
        conn.execute(text("REVOKE ALL ON SCHEMA public FROM authenticated"))
    engine.dispose()


def _seed(owner_sub: str) -> dict[str, str]:
    from app.db.session import get_sessionmaker
    from app.models import (
        AnalysisJob,
        DanceProject,
        DanceSegment,
        FeedbackItem,
        PerformanceScore,
        PracticeSession,
        ReferencePoseFrame,
        ReferenceVideo,
        User,
        UserPoseFrame,
    )

    with get_sessionmaker()() as db:
        u = User(auth_provider="supabase", auth_provider_id=owner_sub)
        db.add(u)
        db.flush()
        p = DanceProject(owner_id=u.id, title="mine", status="analyzed")
        db.add(p)
        db.flush()
        r = ReferenceVideo(
            project_id=p.id,
            source_object_key=f"users/{u.id}/x.mp4",
            duration=1.0,
            source_fps=24.0,
            width=640,
            height=360,
        )
        seg = DanceSegment(project_id=p.id, position=0, start_time=0, end_time=1, title="s")
        db.add_all([r, seg])
        db.flush()
        db.add(
            ReferencePoseFrame(
                reference_video_id=r.id,
                timestamp=0,
                frame_number=0,
                payload={},
                valid=True,
                confidence=1,
                pipeline_version="t",
            )
        )
        s = PracticeSession(owner_id=u.id, project_id=p.id, status="analyzed")
        db.add(s)
        db.flush()
        db.add_all(
            [
                UserPoseFrame(
                    practice_session_id=s.id,
                    timestamp=0,
                    frame_number=0,
                    payload={},
                    valid=True,
                    confidence=1,
                    pipeline_version="t",
                ),
                PerformanceScore(
                    practice_session_id=s.id,
                    scoring_version="t",
                    components={},
                    weights={},
                    coverage=1.0,
                    confidence=1.0,
                    report={},
                ),
                FeedbackItem(
                    practice_session_id=s.id,
                    reference_time=0.0,
                    practice_time=0.0,
                    category="timing",
                    severity="low",
                    message="m",
                ),
                AnalysisJob(
                    owner_id=u.id,
                    project_id=p.id,
                    kind="reference_analysis",
                    idempotency_key=f"k-{u.id}",
                    status="succeeded",
                ),
            ]
        )
        db.commit()
        return {"user": u.id, "project": p.id}


def _visible(url: str, sub: str | None) -> dict[str, int]:
    engine = create_engine(url)
    out = {}
    with engine.begin() as conn:
        conn.execute(text("SET LOCAL ROLE authenticated"))
        conn.execute(text("SELECT set_config('request.jwt.claim.sub', :s, true)"), {"s": sub or ""})
        for t in [*TABLES, "worker_heartbeats", "rate_limit_counters"]:
            out[t] = int(conn.execute(text(f"SELECT count(*) FROM {t}")).scalar_one())  # noqa: S608
    engine.dispose()
    return out


def test_each_account_sees_only_its_own_rows(supabase_like: str) -> None:
    from app.db.session import get_sessionmaker
    from app.models import WorkerHeartbeat

    alice, bob = str(uuid.uuid4()), str(uuid.uuid4())
    _seed(alice)
    _seed(bob)
    with get_sessionmaker()() as db:
        db.add(WorkerHeartbeat(id="w1", hostname="h", pid=1, version="v", runtime_ok=True))
        db.commit()
    for sub in (alice, bob):
        seen = _visible(supabase_like, sub)
        assert all(seen[t] == 1 for t in TABLES), seen  # exactly their one row per table
        assert seen["worker_heartbeats"] == 0 and seen["rate_limit_counters"] == 0
    nobody = _visible(supabase_like, None)
    assert all(v == 0 for v in nobody.values()), nobody
    stranger = _visible(supabase_like, str(uuid.uuid4()))
    assert all(v == 0 for v in stranger.values()), stranger
    # The API's own connection (table owner) still sees everything.
    with get_sessionmaker()() as db:
        assert db.execute(text("SELECT count(*) FROM dance_projects")).scalar_one() == 2


def test_writes_are_refused_for_the_authenticated_role(supabase_like: str) -> None:
    _seed(str(uuid.uuid4()))
    engine = create_engine(supabase_like)
    with engine.connect() as conn, pytest.raises(Exception, match="permission denied"):
        conn.execute(text("SET ROLE authenticated"))
        conn.execute(text("UPDATE dance_projects SET title = 'x'"))
    engine.dispose()


def test_rls_migration_downgrades_and_reapplies(supabase_like: str) -> None:
    from alembic import command
    from alembic.config import Config

    from tests.conftest import BACKEND

    cfg = Config(str(BACKEND / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", supabase_like)
    engine = create_engine(supabase_like)

    def policies() -> int:
        with engine.connect() as conn:
            q = "SELECT count(*) FROM pg_policies WHERE schemaname = 'public'"
            return int(conn.execute(text(q)).scalar_one())

    assert policies() == len(TABLES)
    command.downgrade(cfg, "0009")
    assert policies() == 0
    command.upgrade(cfg, "head")
    assert policies() == len(TABLES)
    engine.dispose()
