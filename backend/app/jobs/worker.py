"""Background analysis worker.

Development runs one in-process thread next to the single API process (spec 24 allows a single
worker with SQLite). Production runs dedicated worker processes (`python -m app.jobs.run_worker`,
WORKER_MODE=external on the API) that claim jobs with `FOR UPDATE SKIP LOCKED` on PostgreSQL.

Every worker claims jobs atomically, keeps the job's lease alive from a side thread while it works,
records its presence in `worker_heartbeats` (the API's READY/LIMITED state reads it), recovers
jobs whose worker died, and on a planned stop (SIGTERM on deploy) puts its job straight back in
the queue without using up one of the job's automatic attempts.
"""

from __future__ import annotations

import logging
import os
import socket
import threading
import time
import uuid
from datetime import timedelta

from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app import __version__
from app.config import Settings, get_settings
from app.db.base import utcnow
from app.db.session import get_sessionmaker
from app.jobs import queue
from app.models import AnalysisJob, DanceProject, PracticeSession, WorkerHeartbeat
from app.observability import metrics
from app.pipeline.errors import AnalysisFailed, SubjectChoiceNeeded
from app.services.intake import project_prefix
from app.services.practice import practice_prefix
from app.storage import get_storage

log = logging.getLogger("app.worker")

PRESENCE_SECONDS = 5.0  # how often a worker refreshes its presence row
PRESENCE_STALE_SECONDS = 30.0  # a worker unseen for this long is treated as gone


class WorkerStopping(Exception):
    """A planned stop was requested while a job was running; the job goes back in the queue."""


class Worker:
    def __init__(self, settings: Settings | None = None, *, runtime_ok: bool = True) -> None:
        self.settings = settings or get_settings()
        self.worker_id = f"{os.getpid()}-{uuid.uuid4().hex[:8]}"
        self.runtime_ok = runtime_ok
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._last_recover = 0.0
        self._last_presence = 0.0
        self._started_at = utcnow()
        self._current_job: str | None = None

    def request_stop(self) -> None:
        """Planned stop (SIGTERM): no new claims; the running job is handed back at its next
        progress step."""
        self._stop.set()

    @property
    def stopping(self) -> bool:
        return self._stop.is_set()

    # -- lifecycle -------------------------------------------------------------------------
    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="analysis-worker", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 5.0) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout)
        self.leave()

    @property
    def alive(self) -> bool:
        return bool(self._thread and self._thread.is_alive())

    def run_forever(self) -> None:
        """Dedicated worker process main loop (returns after `request_stop`)."""
        self._loop()
        self.leave()

    def _loop(self) -> None:
        log.info("worker_started", extra={"worker_id": self.worker_id})
        while not self._stop.is_set():
            try:
                did_work = self.run_once()
            except Exception:  # pragma: no cover - keep the loop alive; logged
                log.exception("worker_loop_error")
                did_work = False
            if not did_work:
                self._stop.wait(self.settings.worker_poll_seconds)

    # -- presence ----------------------------------------------------------------------------
    def beat_presence(self, *, force: bool = False) -> None:
        now = time.monotonic()
        if not force and now - self._last_presence < PRESENCE_SECONDS:
            return
        self._last_presence = now
        try:
            with get_sessionmaker()() as db:
                ts = utcnow()
                row = db.get(WorkerHeartbeat, self.worker_id)
                if row is None:
                    db.add(
                        WorkerHeartbeat(
                            id=self.worker_id,
                            hostname=socket.gethostname()[:128],
                            pid=os.getpid(),
                            version=__version__,
                            runtime_ok=self.runtime_ok,
                            current_job_id=self._current_job,
                            stopping=self.stopping,
                            started_at=self._started_at,
                            last_seen_at=ts,
                        )
                    )
                else:
                    row.current_job_id = self._current_job
                    row.stopping = self.stopping
                    row.runtime_ok = self.runtime_ok
                    row.last_seen_at = ts
                # Forget workers that have been gone for a long time.
                db.execute(
                    delete(WorkerHeartbeat).where(
                        WorkerHeartbeat.last_seen_at < ts - timedelta(hours=1)
                    )
                )
                db.commit()
        except SQLAlchemyError:
            log.warning("worker_presence_failed", extra={"worker_id": self.worker_id})

    def leave(self) -> None:
        try:
            with get_sessionmaker()() as db:
                db.execute(delete(WorkerHeartbeat).where(WorkerHeartbeat.id == self.worker_id))
                db.commit()
        except SQLAlchemyError:
            pass

    # -- one iteration -----------------------------------------------------------------------
    def recover(self) -> int:
        with get_sessionmaker()() as db:
            return queue.recover(
                db,
                lease_seconds=self.settings.job_lease_seconds,
                max_attempts=self.settings.job_max_attempts,
            )

    def run_once(self) -> bool:
        """Recover stale jobs (at most every 30 s), then claim and run one job."""
        self.beat_presence()
        if self.stopping:
            return False
        now = time.monotonic()
        interval = min(30.0, self.settings.job_lease_seconds)
        if now - self._last_recover > interval or self._last_recover == 0.0:
            self._last_recover = now
            self.recover()
            self._retention()
        with get_sessionmaker()() as db:
            job_id = queue.claim_next(db, self.worker_id)
        if job_id is None:
            return False
        self._current_job = job_id
        self.beat_presence(force=True)
        renewer = _LeaseRenewer(self, job_id)
        renewer.start()
        try:
            self._run(job_id)
        finally:
            renewer.stop()
            self._current_job = None
            self.beat_presence(force=True)
        return True

    def _run(self, job_id: str) -> None:
        storage = get_storage()
        with get_sessionmaker()() as db:
            job = db.get(AnalysisJob, job_id)
            if job is None:
                return
            project_id = job.project_id
            practice_id = job.practice_session_id
            owner_id = job.owner_id
            attempts = job.attempts

            kind = job.kind
            clock = _StageClock(job_id, kind)

            def progress(stage: str, frac: float) -> None:
                if self.stopping:
                    raise WorkerStopping(job_id)
                clock.enter(stage)
                with get_sessionmaker()() as hb:
                    queue.heartbeat(hb, job_id, self.worker_id, stage=stage, progress=frac)

            log.info(
                "job_started",
                extra={
                    "job_id": job_id,
                    "kind": kind,
                    "attempt": attempts,
                    "worker_id": self.worker_id,
                },
            )
            metrics.inc("jobs_started_total", kind=kind, retry=attempts > 1)
            try:
                if job.kind not in (queue.REFERENCE_ANALYSIS, queue.PRACTICE_ANALYSIS):
                    raise AnalysisFailed("unknown_job", "Unknown job type.")
                try:
                    if job.kind == queue.PRACTICE_ANALYSIS:
                        from app.pipeline.practice import run_practice_analysis

                        res = run_practice_analysis(db, storage, self.settings, job, progress)
                        warnings, frames = res.warnings, res.frames
                    else:
                        from app.pipeline.reference import run_reference_analysis

                        out = run_reference_analysis(db, storage, self.settings, job, progress)
                        warnings, frames = out.warnings, out.frames
                except ImportError as exc:
                    raise AnalysisFailed(
                        "analysis_unavailable",
                        "The movement-analysis runtime is not installed on this server.",
                        retryable=True,
                    ) from exc
                note = "Analysis complete."
                if warnings:
                    note = "Analysis complete with warnings."
                queue.finish(
                    db,
                    job_id,
                    self.worker_id,
                    status="succeeded",
                    message=note,
                    project_status="analyzed",
                )
                total = clock.finish()
                metrics.inc("jobs_finished_total", kind=kind, outcome="succeeded")
                log.info(
                    "job_succeeded",
                    extra={
                        "job_id": job_id,
                        "kind": kind,
                        "frames": frames,
                        "duration_ms": total,
                        "frames_per_second": round(frames / (total / 1000), 1) if total else None,
                        "warnings": warnings,
                    },
                )
                if practice_id is not None:
                    self._score_attempt(practice_id)
            except queue.JobLost:
                db.rollback()
                self._cleanup_if_deleted(project_id, owner_id, practice_id)
                metrics.inc("jobs_finished_total", kind=kind, outcome="lost")
                log.info("job_lost", extra={"job_id": job_id})
            except WorkerStopping:
                db.rollback()
                if not self._cleanup_if_deleted(project_id, owner_id, practice_id):
                    queue.requeue(
                        db,
                        job_id,
                        self.worker_id,
                        "The analysis worker restarted; resuming…",
                        refund_attempt=True,
                    )
                metrics.inc("jobs_finished_total", kind=kind, outcome="handed_back")
                log.info("job_handed_back", extra={"job_id": job_id})
            except SubjectChoiceNeeded as exc:
                # Several people: wait for the user to choose whom to follow (A2).
                db.rollback()
                try:
                    queue.finish(
                        db,
                        job_id,
                        self.worker_id,
                        status="failed",
                        message=exc.message,
                        error_code=exc.code,
                        retryable=False,
                        project_status="needs_subject",
                        project_error=exc.message,
                    )
                    log.info("job_needs_subject", extra={"job_id": job_id})
                except queue.JobLost:
                    pass
                self._cleanup_if_deleted(project_id, owner_id, practice_id)
            except AnalysisFailed as exc:
                db.rollback()
                self._safe_finish_failed(db, job_id, exc.code, exc.message, exc.retryable)
                self._cleanup_if_deleted(project_id, owner_id, practice_id)
            except Exception:
                db.rollback()
                metrics.inc("jobs_finished_total", kind=kind, outcome="crashed")
                log.exception("job_crashed", extra={"job_id": job_id, "attempt": attempts})
                if self._cleanup_if_deleted(project_id, owner_id, practice_id):
                    return
                if attempts < self.settings.job_max_attempts:
                    queue.requeue(db, job_id, self.worker_id, "Retrying after an internal error…")
                else:
                    self._safe_finish_failed(
                        db,
                        job_id,
                        "analysis_crashed",
                        "Analysis failed unexpectedly. You can try again.",
                        True,
                    )

    def _score_attempt(self, practice_id: str) -> None:
        """Score + coach-ready report right after analysis, so history and the dashboard
        are complete without the learner opening every attempt. Best-effort: the report
        endpoint computes the same thing on demand if this fails."""
        try:
            from app.services.scoring import get_report

            with get_sessionmaker()() as db:
                practice = db.get(PracticeSession, practice_id)
                if practice is None or practice.status != "analyzed":
                    return
                get_report(db, practice)
        except Exception as exc:  # ApiError (honest refusal) or unexpected; never fatal
            db_note = getattr(exc, "code", type(exc).__name__)
            log.info("auto_score_skipped", extra={"practice_id": practice_id, "reason": db_note})

    def _retention(self) -> None:
        try:
            from app.services.progress import apply_retention_all

            with get_sessionmaker()() as db:
                apply_retention_all(db, get_storage())
        except Exception:  # pragma: no cover - logged, retried on the next pass
            log.exception("retention_pass_failed")
        try:
            from app.ratelimit import prune

            with get_sessionmaker()() as db:
                prune(db)
        except Exception:  # pragma: no cover - logged, retried on the next pass
            log.exception("rate_limit_prune_failed")

    def _safe_finish_failed(
        self, db: Session, job_id: str, code: str, message: str, retryable: bool
    ) -> None:
        try:
            queue.finish(
                db,
                job_id,
                self.worker_id,
                status="failed",
                message=message,
                error_code=code,
                retryable=retryable,
                project_status="failed",
                project_error=message,
            )
            metrics.inc("jobs_finished_total", outcome="failed", code=code)
            log.info("job_failed", extra={"job_id": job_id, "code": code, "retryable": retryable})
        except queue.JobLost:
            pass

    def _cleanup_if_deleted(
        self, project_id: str | None, owner_id: str, practice_id: str | None = None
    ) -> bool:
        """If the dance (or attempt) was deleted mid-job, remove anything the job wrote after."""
        if project_id is None:
            return False
        with get_sessionmaker()() as db:
            project_exists = db.get(DanceProject, project_id) is not None
            practice_exists = (
                practice_id is None or db.get(PracticeSession, practice_id) is not None
            )
        if not project_exists:
            get_storage().delete_prefix(project_prefix(owner_id, project_id))
            return True
        if not practice_exists and practice_id is not None:
            get_storage().delete_prefix(practice_prefix(owner_id, project_id, practice_id))
            return True
        return False


class _StageClock:
    """Logs how long each analysis stage took (spec 29: job duration per stage)."""

    def __init__(self, job_id: str, kind: str) -> None:
        self.job_id = job_id
        self.kind = kind
        self.t0 = time.perf_counter()
        self.stage: str | None = None
        self.stage_t0 = self.t0

    def enter(self, stage: str) -> None:
        if stage == self.stage:
            return
        self._close()
        self.stage = stage
        self.stage_t0 = time.perf_counter()

    def _close(self) -> None:
        if self.stage is None:
            return
        ms = round((time.perf_counter() - self.stage_t0) * 1000, 1)
        metrics.observe("job_stage_ms", ms, kind=self.kind, stage=self.stage)
        log.info(
            "job_stage",
            extra={"job_id": self.job_id, "kind": self.kind, "stage": self.stage, "ms": ms},
        )

    def finish(self) -> float:
        self._close()
        self.stage = None
        total = round((time.perf_counter() - self.t0) * 1000, 1)
        metrics.observe("job_total_ms", total, kind=self.kind)
        return total


class _LeaseRenewer:
    """Side thread that keeps a running job's lease fresh while a long stage (one FFmpeg call,
    a long stretch of tracking) has no progress callback. It stops renewing once the job has run
    longer than the analysis timeout, so a hung job is recovered like a dead worker's."""

    def __init__(self, worker: Worker, job_id: str) -> None:
        self.worker = worker
        self.job_id = job_id
        self._done = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="lease-renewer", daemon=True)
        self._interval = max(0.2, worker.settings.job_lease_seconds / 3)
        self._deadline = time.monotonic() + worker.settings.analysis_timeout_seconds + 60

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._done.set()
        self._thread.join(5)

    def _loop(self) -> None:
        while not self._done.wait(self._interval):
            if time.monotonic() > self._deadline:
                log.warning("lease_renewal_stopped_timeout", extra={"job_id": self.job_id})
                return
            try:
                with get_sessionmaker()() as db:
                    if not queue.renew_lease(db, self.job_id, self.worker.worker_id):
                        return
                self.worker.beat_presence()
            except SQLAlchemyError:
                log.warning("lease_renewal_failed", extra={"job_id": self.job_id})


_worker: Worker | None = None
_worker_lock = threading.Lock()


def get_worker() -> Worker:
    global _worker
    with _worker_lock:
        if _worker is None:
            _worker = Worker()
        return _worker


def reset_worker() -> None:
    global _worker
    with _worker_lock:
        if _worker is not None:
            _worker.stop()
        _worker = None


def live_workers(db: Session) -> list[WorkerHeartbeat]:
    cutoff = utcnow() - timedelta(seconds=PRESENCE_STALE_SECONDS)
    return list(
        db.scalars(
            select(WorkerHeartbeat).where(
                WorkerHeartbeat.last_seen_at >= cutoff, WorkerHeartbeat.stopping.is_(False)
            )
        ).all()
    )


def worker_available(settings: Settings) -> bool:
    if settings.worker_mode == "off":
        return False
    if settings.worker_mode == "manual":
        return True
    if settings.worker_mode == "external":
        # Dedicated worker processes: READY only while one has reported in recently and its own
        # pose-runtime self-test passed.
        try:
            with get_sessionmaker()() as db:
                return any(w.runtime_ok for w in live_workers(db))
        except SQLAlchemyError:
            return False
    return get_worker().alive
