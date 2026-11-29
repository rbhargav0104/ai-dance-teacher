"""Durable job records: idempotent creation, atomic claiming, heartbeats, recovery (spec 24).

Claiming on PostgreSQL selects the oldest queued row with `FOR UPDATE SKIP LOCKED` and marks it
running in the same transaction, so any number of worker processes each get a different job and
never block on each other. SQLite (development, one worker) uses a conditional UPDATE
(`... WHERE id = ? AND status = 'queued'`), which also can never hand one job to two workers.
"""

from __future__ import annotations

import logging
from datetime import timedelta

from sqlalchemy import case, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db.base import utcnow
from app.models import AnalysisJob, DanceProject, PracticeSession

log = logging.getLogger("app.jobs")

REFERENCE_ANALYSIS = "reference_analysis"
PRACTICE_ANALYSIS = "practice_analysis"
ACTIVE = ("queued", "running")

# User-facing stage names (spec 24): inspecting, preparing, tracking, segmenting, comparing,
# scoring, saving.
STAGE_MESSAGES = {
    "queued": "Waiting for the analysis worker…",
    "preparing": "Preparing a steady 24 fps copy of your video…",
    "tracking": "Tracking the dancer's body frame by frame…",
    "saving": "Saving landmarks and measurements…",
    "segmenting": "Suggesting teachable sections…",
}

PRACTICE_STAGE_MESSAGES = {
    **STAGE_MESSAGES,
    "preparing": "Preparing a steady 24 fps copy of your attempt…",
    "tracking": "Tracking your body frame by frame…",
}


class JobLost(Exception):
    """The job was deleted, cancelled or reclaimed; the current worker must stop."""


def active_job(db: Session, project_id: str, kind: str = REFERENCE_ANALYSIS) -> AnalysisJob | None:
    return db.scalars(
        select(AnalysisJob)
        .where(
            AnalysisJob.project_id == project_id,
            AnalysisJob.kind == kind,
            AnalysisJob.status.in_(ACTIVE),
        )
        .order_by(AnalysisJob.created_at.desc())
    ).first()


def enqueue_reference_analysis(db: Session, project: DanceProject) -> tuple[AnalysisJob, bool]:
    """Return (job, created). Re-requests while a job is active return that job."""
    existing = active_job(db, project.id)
    if existing is not None:
        return existing, False
    n = db.scalar(
        select(func.count())
        .select_from(AnalysisJob)
        .where(AnalysisJob.project_id == project.id, AnalysisJob.kind == REFERENCE_ANALYSIS)
    )
    job = AnalysisJob(
        owner_id=project.owner_id,
        project_id=project.id,
        kind=REFERENCE_ANALYSIS,
        idempotency_key=f"analysis:{project.id}:{(n or 0) + 1}",
        status="queued",
        stage="queued",
        progress=0.0,
        message=STAGE_MESSAGES["queued"],
        attempts=0,
    )
    project.status = "queued"
    project.progress = 0.0
    project.error_code = None
    project.error_message = None
    db.add(job)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        existing = active_job(db, project.id)
        if existing is None:
            raise
        return existing, False
    return job, True


def active_practice_job(db: Session, session_id: str) -> AnalysisJob | None:
    return db.scalars(
        select(AnalysisJob)
        .where(
            AnalysisJob.practice_session_id == session_id,
            AnalysisJob.kind == PRACTICE_ANALYSIS,
            AnalysisJob.status.in_(ACTIVE),
        )
        .order_by(AnalysisJob.created_at.desc())
    ).first()


def latest_practice_job(db: Session, session_id: str) -> AnalysisJob | None:
    return db.scalars(
        select(AnalysisJob)
        .where(AnalysisJob.practice_session_id == session_id)
        .order_by(AnalysisJob.created_at.desc(), AnalysisJob.id.desc())
    ).first()


def enqueue_practice_analysis(db: Session, practice: PracticeSession) -> tuple[AnalysisJob, bool]:
    """Same contract as reference analysis: re-requests while active return the active job."""
    existing = active_practice_job(db, practice.id)
    if existing is not None:
        return existing, False
    n = db.scalar(
        select(func.count())
        .select_from(AnalysisJob)
        .where(AnalysisJob.practice_session_id == practice.id)
    )
    job = AnalysisJob(
        owner_id=practice.owner_id,
        project_id=practice.project_id,
        practice_session_id=practice.id,
        kind=PRACTICE_ANALYSIS,
        idempotency_key=f"practice:{practice.id}:{(n or 0) + 1}",
        status="queued",
        stage="queued",
        progress=0.0,
        message=PRACTICE_STAGE_MESSAGES["queued"],
        attempts=0,
    )
    practice.status = "queued"
    practice.progress = 0.0
    practice.error_code = None
    practice.error_message = None
    db.add(job)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        existing = active_practice_job(db, practice.id)
        if existing is None:
            raise
        return existing, False
    return job, True


def _targets(db: Session, job_id: str) -> tuple[str | None, str | None]:
    """(project_id to update, practice_session_id to update) for a job's status mirror.

    A practice job updates its attempt, never the dance project's own status."""
    row = db.execute(
        select(AnalysisJob.project_id, AnalysisJob.practice_session_id).where(
            AnalysisJob.id == job_id
        )
    ).first()
    if row is None:
        return None, None
    project_id, practice_id = row
    if practice_id:
        return None, practice_id
    return project_id, None


def _claim_values(worker_id: str) -> dict[str, object]:
    now = utcnow()
    return {
        "status": "running",
        "worker_id": worker_id,
        "locked_at": now,
        "heartbeat_at": now,
        "started_at": now,
        "attempts": AnalysisJob.attempts + 1,
        "updated_at": now,
    }


def claim_next(db: Session, worker_id: str) -> str | None:
    if db.get_bind().dialect.name == "postgresql":
        return _claim_next_skip_locked(db, worker_id)
    return _claim_next_conditional(db, worker_id)


def _claim_next_skip_locked(db: Session, worker_id: str) -> str | None:
    job_id = db.scalar(
        select(AnalysisJob.id)
        .where(AnalysisJob.status == "queued")
        .order_by(AnalysisJob.created_at, AnalysisJob.id)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    if job_id is None:
        db.rollback()
        return None
    res = db.execute(
        update(AnalysisJob)
        .where(AnalysisJob.id == job_id, AnalysisJob.status == "queued")
        .values(**_claim_values(worker_id))
    )
    db.commit()
    return job_id if res.rowcount == 1 else None


def _claim_next_conditional(db: Session, worker_id: str) -> str | None:
    candidates = db.scalars(
        select(AnalysisJob.id)
        .where(AnalysisJob.status == "queued")
        .order_by(AnalysisJob.created_at, AnalysisJob.id)
        .limit(5)
    ).all()
    for job_id in candidates:
        res = db.execute(
            update(AnalysisJob)
            .where(AnalysisJob.id == job_id, AnalysisJob.status == "queued")
            .values(**_claim_values(worker_id))
        )
        db.commit()
        if res.rowcount == 1:
            return job_id
    return None


def _is_practice(db: Session, job_id: str) -> bool:
    kind = db.scalar(select(AnalysisJob.kind).where(AnalysisJob.id == job_id))
    return kind == PRACTICE_ANALYSIS


def heartbeat(
    db: Session,
    job_id: str,
    worker_id: str,
    *,
    stage: str,
    progress: float,
    message: str | None = None,
) -> None:
    now = utcnow()
    messages = PRACTICE_STAGE_MESSAGES if _is_practice(db, job_id) else STAGE_MESSAGES
    res = db.execute(
        update(AnalysisJob)
        .where(
            AnalysisJob.id == job_id,
            AnalysisJob.worker_id == worker_id,
            AnalysisJob.status == "running",
        )
        .values(
            stage=stage,
            progress=round(progress, 4),
            message=message or messages.get(stage),
            heartbeat_at=now,
            updated_at=now,
        )
    )
    if res.rowcount != 1:
        db.rollback()
        raise JobLost(job_id)
    project_id, practice_id = _targets(db, job_id)
    if project_id:
        db.execute(
            update(DanceProject)
            .where(DanceProject.id == project_id)
            .values(status="processing", progress=round(progress, 4), updated_at=now)
        )
    if practice_id:
        db.execute(
            update(PracticeSession)
            .where(PracticeSession.id == practice_id)
            .values(status="processing", progress=round(progress, 4), updated_at=now)
        )
    db.commit()


def finish(
    db: Session,
    job_id: str,
    worker_id: str,
    *,
    status: str,
    message: str,
    error_code: str | None = None,
    retryable: bool = False,
    project_status: str | None = None,
    project_error: str | None = None,
) -> None:
    now = utcnow()
    res = db.execute(
        update(AnalysisJob)
        .where(
            AnalysisJob.id == job_id,
            AnalysisJob.worker_id == worker_id,
            AnalysisJob.status == "running",
        )
        .values(
            status=status,
            progress=1.0 if status == "succeeded" else AnalysisJob.progress,
            message=message,
            error_code=error_code,
            retryable=retryable,
            finished_at=now,
            updated_at=now,
        )
    )
    if res.rowcount != 1:
        db.rollback()
        raise JobLost(job_id)
    project_id, practice_id = _targets(db, job_id)
    target = DanceProject if project_id else PracticeSession if practice_id else None
    target_id = project_id or practice_id
    if target is not None and project_status:
        db.execute(
            update(target)
            .where(target.id == target_id)
            .values(
                status=project_status,
                progress=1.0 if project_status == "analyzed" else 0.0,
                error_code=error_code,
                error_message=project_error,
                updated_at=now,
            )
        )
    db.commit()


def requeue(
    db: Session, job_id: str, worker_id: str, message: str, *, refund_attempt: bool = False
) -> bool:
    """Put a job this worker holds back in the queue. `refund_attempt` is for a planned
    shutdown (deploy/restart): the interruption was ours, so it must not use up one of the
    job's automatic attempts. Returns False if the job is no longer this worker's."""
    now = utcnow()
    values: dict[str, object] = {
        "status": "queued",
        "worker_id": None,
        "locked_at": None,
        "stage": "queued",
        "message": message,
        "updated_at": now,
    }
    if refund_attempt:
        values["attempts"] = case((AnalysisJob.attempts > 0, AnalysisJob.attempts - 1), else_=0)
    res = db.execute(
        update(AnalysisJob)
        .where(
            AnalysisJob.id == job_id,
            AnalysisJob.worker_id == worker_id,
            AnalysisJob.status == "running",
        )
        .values(**values)
    )
    if res.rowcount != 1:
        db.rollback()
        return False
    project_id, practice_id = _targets(db, job_id)
    target = DanceProject if project_id else PracticeSession if practice_id else None
    if target is not None:
        db.execute(
            update(target)
            .where(target.id == (project_id or practice_id))
            .values(status="queued", updated_at=now)
        )
    db.commit()
    return True


def renew_lease(db: Session, job_id: str, worker_id: str) -> bool:
    """Keep a running job's lease alive while a long stage is busy (no progress callback)."""
    now = utcnow()
    res = db.execute(
        update(AnalysisJob)
        .where(
            AnalysisJob.id == job_id,
            AnalysisJob.worker_id == worker_id,
            AnalysisJob.status == "running",
        )
        .values(heartbeat_at=now)
    )
    db.commit()
    return res.rowcount == 1


def recover(db: Session, *, lease_seconds: float, max_attempts: int) -> int:
    """Requeue running jobs whose heartbeat lapsed (worker died); fail them after
    `max_attempts`; repair projects stuck in queued/processing with no live job."""
    now = utcnow()
    cutoff = now - timedelta(seconds=lease_seconds)
    stale = db.scalars(
        select(AnalysisJob).where(
            AnalysisJob.status == "running", AnalysisJob.heartbeat_at < cutoff
        )
    ).all()
    repaired = 0
    for job in stale:
        repaired += 1
        project: DanceProject | PracticeSession | None
        if job.practice_session_id:
            project = db.get(PracticeSession, job.practice_session_id)
        else:
            project = db.get(DanceProject, job.project_id) if job.project_id else None
        if job.attempts >= max_attempts:
            log.warning("job_failed_interrupted", extra={"job_id": job.id, "attempt": job.attempts})
            job.status = "failed"
            job.error_code = "interrupted"
            job.retryable = True
            job.message = "Analysis was interrupted repeatedly. You can try again."
            job.finished_at = now
            if project is not None:
                project.status = "failed"
                project.error_code = "interrupted"
                project.error_message = job.message
                project.progress = 0.0
        else:
            log.warning(
                "job_requeued_after_lapse",
                extra={"job_id": job.id, "attempt": job.attempts, "worker_id": job.worker_id},
            )
            job.status = "queued"
            job.worker_id = None
            job.locked_at = None
            job.stage = "queued"
            job.message = "Analysis was interrupted; resuming…"
            if project is not None:
                project.status = "queued"
    db.commit()

    # Projects that claim to be busy without any active job (e.g. a crash between commits).
    busy = db.scalars(
        select(DanceProject).where(DanceProject.status.in_(("queued", "processing")))
    ).all()
    for project in busy:
        if active_job(db, project.id) is None:
            repaired += 1
            project.status = "failed"
            project.error_code = "interrupted"
            project.error_message = "Analysis stopped unexpectedly. You can try again."
            project.progress = 0.0
    busy_practice = db.scalars(
        select(PracticeSession).where(PracticeSession.status.in_(("queued", "processing")))
    ).all()
    for practice in busy_practice:
        if active_practice_job(db, practice.id) is None:
            repaired += 1
            practice.status = "failed"
            practice.error_code = "interrupted"
            practice.error_message = "Analysis stopped unexpectedly. You can try again."
            practice.progress = 0.0
    db.commit()
    return repaired
