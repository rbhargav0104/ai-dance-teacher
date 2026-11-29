"""Operator endpoints: metrics for dashboards/alerts (spec 29). No personal data, ever.

`GET /api/ops/metrics` needs `Authorization: Bearer $OPS_TOKEN`. Without OPS_TOKEN it is open in
development/test and does not exist (404) in production.
"""

from __future__ import annotations

import hmac
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import __version__
from app.config import AppEnv, Settings, get_settings
from app.db.base import utcnow
from app.db.session import get_db
from app.errors import ApiError
from app.jobs.worker import PRESENCE_STALE_SECONDS
from app.models import AnalysisJob, WorkerHeartbeat
from app.observability import metrics

router = APIRouter(tags=["ops"])

ANALYSIS_KINDS = ("reference_analysis", "practice_analysis")


def _authorize(settings: Settings, authorization: str | None) -> None:
    expected = settings.ops_token
    if not expected:
        if settings.app_env is AppEnv.production:
            raise ApiError(404, "not_found", "Not Found")
        return
    given = (authorization or "").removeprefix("Bearer ").strip()
    if not hmac.compare_digest(given.encode(), expected.encode()):
        raise ApiError(404, "not_found", "Not Found")


def _age(ts: datetime | None) -> float | None:
    if ts is None:
        return None
    if ts.tzinfo is None:  # SQLite returns naive UTC
        ts = ts.replace(tzinfo=UTC)
    return round((utcnow() - ts).total_seconds(), 1)


def queue_snapshot(db: Session) -> dict[str, Any]:
    by_status = db.execute(
        select(AnalysisJob.kind, AnalysisJob.status, func.count())
        .where(AnalysisJob.kind.in_(ANALYSIS_KINDS))
        .group_by(AnalysisJob.kind, AnalysisJob.status)
    ).all()
    since = utcnow() - timedelta(hours=24)
    failures = db.execute(
        select(AnalysisJob.error_code, func.count())
        .where(
            AnalysisJob.kind.in_(ANALYSIS_KINDS),
            AnalysisJob.status == "failed",
            AnalysisJob.updated_at >= since,
        )
        .group_by(AnalysisJob.error_code)
    ).all()
    retried = db.scalar(
        select(func.count())
        .select_from(AnalysisJob)
        .where(
            AnalysisJob.kind.in_(ANALYSIS_KINDS),
            AnalysisJob.attempts > 1,
            AnalysisJob.updated_at >= since,
        )
    )
    oldest = db.scalar(
        select(func.min(AnalysisJob.created_at)).where(AnalysisJob.status == "queued")
    )
    workers = db.scalars(select(WorkerHeartbeat).order_by(WorkerHeartbeat.started_at)).all()
    return {
        "jobs": [{"kind": k, "status": s, "count": n} for k, s, n in by_status],
        "failed_last_24h": {code or "unknown": n for code, n in failures},
        "retried_last_24h": retried or 0,
        "oldest_queued_age_seconds": _age(oldest),
        "workers": [
            {
                "id": w.id,
                "hostname": w.hostname,
                "version": w.version,
                "runtime_ok": w.runtime_ok,
                "busy": w.current_job_id is not None,
                "stopping": w.stopping,
                "last_seen_age_seconds": _age(w.last_seen_at),
                "live": (_age(w.last_seen_at) or 0) <= PRESENCE_STALE_SECONDS and not w.stopping,
            }
            for w in workers
        ],
    }


@router.get("/api/ops/metrics", include_in_schema=False)
def ops_metrics(
    response: Response,
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    authorization: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    _authorize(settings, authorization)
    response.headers["Cache-Control"] = "no-store"
    return {
        "version": __version__,
        "api_process": metrics.snapshot(),
        "queue": queue_snapshot(db),
    }
