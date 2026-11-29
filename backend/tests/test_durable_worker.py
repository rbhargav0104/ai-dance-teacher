"""Outcome 10 exit gate, part 2: restarts do not lose or duplicate jobs.

Real worker *processes* (`python -m app.jobs.run_worker`) analyse real footage with MediaPipe
against the shared database (SQLite locally, PostgreSQL in the `backend-postgres` CI job, where
claiming uses `FOR UPDATE SKIP LOCKED`). A hard kill mid-job is recovered by the next worker; a
planned stop (SIGTERM) hands the job back at once without using up an attempt.
"""

from __future__ import annotations

import os
import shutil
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.config import REPO_ROOT
from tests.conftest import BACKEND

MODEL = REPO_ROOT / "models" / "pose_landmarker_full.task"
BOY = REPO_ROOT / "fixtures" / "references" / "mixkit_boy_funny_28289.mp4"


# -- claiming: many workers, each job exactly once ------------------------------------------


def _seed_jobs(n: int) -> list[str]:
    from app.db.session import get_sessionmaker
    from app.jobs import queue
    from app.models import AnalysisJob, DanceProject, User

    with get_sessionmaker()() as db:
        user = User(auth_provider="local", auth_provider_id="claim-test")
        db.add(user)
        db.flush()
        ids = []
        for i in range(n):
            project = DanceProject(owner_id=user.id, title=f"p{i}", status="queued")
            db.add(project)
            db.flush()
            job = AnalysisJob(
                owner_id=user.id,
                project_id=project.id,
                kind=queue.REFERENCE_ANALYSIS,
                idempotency_key=f"claim-test:{i}",
                status="queued",
                stage="queued",
                attempts=0,
            )
            db.add(job)
            db.flush()
            ids.append(job.id)
        db.commit()
        return ids


def test_concurrent_workers_claim_every_job_exactly_once(migrated: Path) -> None:
    from app.db.session import get_sessionmaker
    from app.jobs import queue
    from app.models import AnalysisJob

    ids = _seed_jobs(40)
    claimed: dict[str, list[str]] = {}
    lock = threading.Lock()
    errors: list[BaseException] = []

    def worker(name: str) -> None:
        try:
            while True:
                with get_sessionmaker()() as db:
                    job_id = queue.claim_next(db, name)
                if job_id is None:
                    with get_sessionmaker()() as db:
                        left = db.scalar(
                            select(func.count())
                            .select_from(AnalysisJob)
                            .where(AnalysisJob.status == "queued")
                        )
                    if not left:
                        return
                    continue
                with lock:
                    claimed.setdefault(job_id, []).append(name)
        except BaseException as exc:  # surfaced below
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(f"w{i}",)) for i in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    assert not errors, errors
    assert sorted(claimed) == sorted(ids)
    assert all(len(v) == 1 for v in claimed.values()), "a job was claimed twice"
    with get_sessionmaker()() as db:
        rows = db.scalars(select(AnalysisJob)).all()
        assert {r.status for r in rows} == {"running"}
        assert {r.attempts for r in rows} == {1}
        assert all(r.worker_id == claimed[r.id][0] for r in rows)


def test_planned_stop_hands_the_job_back_without_using_an_attempt(migrated: Path) -> None:
    from app.db.session import get_sessionmaker
    from app.jobs import queue
    from app.jobs.worker import Worker, WorkerStopping
    from app.models import AnalysisJob, DanceProject

    (job_id,) = _seed_jobs(1)
    w = Worker()
    with get_sessionmaker()() as db:
        assert queue.claim_next(db, w.worker_id) == job_id
        assert queue.renew_lease(db, job_id, w.worker_id) is True
        assert queue.renew_lease(db, job_id, "someone-else") is False
        assert queue.requeue(db, job_id, "someone-else", "x", refund_attempt=True) is False
        assert queue.requeue(db, job_id, w.worker_id, "back", refund_attempt=True) is True
        job = db.get(AnalysisJob, job_id)
        assert job is not None
        db.refresh(job)
        assert (job.status, job.attempts, job.worker_id, job.stage) == ("queued", 0, None, "queued")
        project = db.get(DanceProject, job.project_id)
        assert project is not None and project.status == "queued"
    assert issubclass(WorkerStopping, Exception)


def test_worker_presence_drives_external_mode_readiness(
    migrated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.config import get_settings
    from app.db.base import utcnow
    from app.db.session import get_sessionmaker
    from app.jobs.worker import PRESENCE_STALE_SECONDS, Worker, worker_available
    from app.models import WorkerHeartbeat

    settings = get_settings()
    monkeypatch.setattr(settings, "worker_mode", "external")
    assert worker_available(settings) is False  # nobody has reported in
    broken = Worker(settings, runtime_ok=False)
    broken.beat_presence(force=True)
    assert worker_available(settings) is False  # a worker without a pose runtime is not READY
    good = Worker(settings, runtime_ok=True)
    good.beat_presence(force=True)
    assert worker_available(settings) is True
    from datetime import timedelta

    with get_sessionmaker()() as db:
        row = db.get(WorkerHeartbeat, good.worker_id)
        assert row is not None
        row.last_seen_at = utcnow() - timedelta(seconds=PRESENCE_STALE_SECONDS + 5)
        db.commit()
    assert worker_available(settings) is False  # silent for too long → gone
    good.beat_presence(force=True)
    assert worker_available(settings) is True
    good.request_stop()
    good.beat_presence(force=True)
    assert worker_available(settings) is False  # stopping workers don't count
    good.leave()
    broken.leave()
    with get_sessionmaker()() as db:
        assert db.scalar(select(func.count()).select_from(WorkerHeartbeat)) == 0


# -- real worker processes on real footage ----------------------------------------------------

needs_vision = pytest.mark.skipif(
    not MODEL.is_file() or not shutil.which("ffmpeg"), reason="pose model / ffmpeg missing"
)


@pytest.fixture
def api(env: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    pytest.importorskip("mediapipe")
    from app.config import get_settings
    from app.main import create_app
    from tests.conftest import _clear_caches, migrate

    monkeypatch.setenv("MODEL_PATH", str(MODEL))
    monkeypatch.setenv("WORKER_MODE", "external")
    _clear_caches()
    migrate(get_settings().resolved_database_url)
    with TestClient(create_app()) as c:
        yield c


def _spawn_worker(log: Path) -> subprocess.Popen[bytes]:
    env = dict(os.environ)
    env.update({"JOB_LEASE_SECONDS": "3", "WORKER_POLL_SECONDS": "0.2", "WORKER_MODE": "external"})
    fh = log.open("ab")
    return subprocess.Popen(  # noqa: S603 - fixed argv
        [sys.executable, "-m", "app.jobs.run_worker"],
        cwd=BACKEND,
        env=env,
        stdout=fh,
        stderr=subprocess.STDOUT,
    )


def _job(job_id: str) -> dict[str, object]:
    from app.db.session import get_sessionmaker
    from app.models import AnalysisJob

    with get_sessionmaker()() as db:
        job = db.get(AnalysisJob, job_id)
        assert job is not None
        return {
            "status": job.status,
            "stage": job.stage,
            "progress": job.progress,
            "attempts": job.attempts,
            "worker_id": job.worker_id,
        }


def _wait(pred: object, timeout: float, what: str, log: Path) -> None:
    assert callable(pred)
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if pred():
            return
        time.sleep(0.2)
    tail = log.read_text(errors="replace")[-3000:] if log.exists() else ""
    raise AssertionError(f"timed out waiting for {what}\n--- worker log ---\n{tail}")


def _start_analysis(c: TestClient) -> tuple[dict[str, str], str, str]:
    auth = {"Authorization": f"Bearer {c.post('/api/session').json()['token']}"}
    with BOY.open("rb") as fh:
        res = c.post("/api/projects", headers=auth, files={"file": (BOY.name, fh, "video/mp4")})
    assert res.status_code == 201, res.text
    pid = res.json()["id"]
    res = c.post(f"/api/projects/{pid}/analysis", headers=auth)
    assert res.status_code == 202, res.text
    return auth, pid, res.json()["id"]


def _stop(proc: subprocess.Popen[bytes]) -> None:
    if proc.poll() is None:
        proc.kill()
        proc.wait(10)


def _frames(pid: str) -> tuple[int, int]:
    from app.db.session import get_sessionmaker
    from app.models import ReferencePoseFrame, ReferenceVideo

    with get_sessionmaker()() as db:
        ref_id = db.scalar(select(ReferenceVideo.id).where(ReferenceVideo.project_id == pid))
        rows = db.scalars(
            select(ReferencePoseFrame.frame_number).where(
                ReferencePoseFrame.reference_video_id == ref_id
            )
        ).all()
        return len(rows), len(set(rows))


@needs_vision
def test_killed_worker_job_is_recovered_once_by_the_next_worker(api: TestClient, env: Path) -> None:
    log = env / "worker.log"
    # Without a live worker the API says LIMITED and refuses analysis (503) instead of queueing
    # work nobody will do.
    health = api.get("/api/health").json()
    assert health["status"] == "limited" and "worker" in health["message"]
    first = _spawn_worker(log)
    try:
        _wait(lambda: api.get("/api/health").json()["status"] == "ready", 60, "READY", log)
        auth, pid, job_id = _start_analysis(api)
        _wait(
            lambda: _job(job_id)["stage"] == "tracking" and float(_job(job_id)["progress"]) > 0.3,
            120,
            "first worker tracking",
            log,
        )
        first.send_signal(signal.SIGKILL)  # a crash: no chance to hand the job back
        first.wait(10)
        dead = _job(job_id)
        assert dead["status"] == "running" and dead["attempts"] == 1
        assert _frames(pid) == (0, 0)  # nothing half-saved

        second = _spawn_worker(log)
        try:
            _wait(lambda: _job(job_id)["status"] == "succeeded", 240, "recovered job", log)
        finally:
            second.send_signal(signal.SIGTERM)
            second.wait(30)
        assert second.returncode == 0
    finally:
        _stop(first)

    done = _job(job_id)
    assert done["attempts"] == 2 and done["worker_id"] != dead["worker_id"]
    n, unique = _frames(pid)
    assert n > 100 and n == unique  # every frame stored exactly once
    project = api.get(f"/api/projects/{pid}", headers=auth).json()
    assert project["status"] == "analyzed"
    jobs = project.get("jobs") or [project["latest_job"]]
    assert len([j for j in jobs if j]) == 1
    from app.db.session import get_sessionmaker
    from app.models import AnalysisJob

    with get_sessionmaker()() as db:
        kinds = db.scalars(select(AnalysisJob.kind)).all()
        assert kinds.count("reference_analysis") == 1, kinds  # no duplicate analysis job
    # The stopped worker removed its presence row; the killed one could not, so its row only
    # ages out (PRESENCE_STALE_SECONDS) — it never counts once it is that old.
    from app.models import WorkerHeartbeat

    with get_sessionmaker()() as db:
        left = db.scalars(select(WorkerHeartbeat.id)).all()
    assert left == [dead["worker_id"]]


@needs_vision
def test_sigterm_hands_the_job_back_and_the_next_worker_finishes_it(
    api: TestClient, env: Path
) -> None:
    log = env / "worker.log"
    first = _spawn_worker(log)
    try:
        _wait(lambda: api.get("/api/health").json()["status"] == "ready", 60, "READY", log)
        auth, pid, job_id = _start_analysis(api)
        _wait(
            lambda: _job(job_id)["stage"] == "tracking" and float(_job(job_id)["progress"]) > 0.3,
            120,
            "first worker tracking",
            log,
        )
        t0 = time.monotonic()
        first.send_signal(signal.SIGTERM)
        first.wait(60)
        assert first.returncode == 0
        handed_back = _job(job_id)
        assert handed_back["status"] == "queued"
        assert handed_back["attempts"] == 0  # a deploy doesn't use up an automatic attempt
        assert time.monotonic() - t0 < 30
        assert api.get(f"/api/projects/{pid}", headers=auth).json()["status"] == "queued"
        assert api.get("/api/health").json()["status"] == "limited"

        second = _spawn_worker(log)
        try:
            _wait(lambda: _job(job_id)["status"] == "succeeded", 240, "job finished", log)
        finally:
            second.send_signal(signal.SIGTERM)
            second.wait(30)
    finally:
        _stop(first)
    assert _job(job_id)["attempts"] == 1
    # Observability: per-stage durations and the finished job, correlated by job id.
    import json

    events = []
    for line in log.read_text(errors="replace").splitlines():
        if line.startswith("{"):
            try:
                events.append(json.loads(line))
            except ValueError:
                continue
    mine = [e for e in events if e.get("job_id") == job_id]
    stages = {e["stage"] for e in mine if e["event"] == "job_stage"}
    assert {"preparing", "tracking", "saving"} <= stages, stages
    done = [e for e in mine if e["event"] == "job_succeeded"]
    assert len(done) == 1 and done[0]["frames"] > 100 and done[0]["frames_per_second"] > 0
    assert [e for e in mine if e["event"] == "job_handed_back"]
    n, unique = _frames(pid)
    assert n > 100 and n == unique
    assert api.get(f"/api/projects/{pid}", headers=auth).json()["status"] == "analyzed"
