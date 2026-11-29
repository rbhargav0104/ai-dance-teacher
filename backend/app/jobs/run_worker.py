"""Dedicated analysis-worker process (production; Railway "worker" service).

    uv run python -m app.jobs.run_worker

Runs the same claim → analyse → finish loop as the development thread, against the shared
database. Several can run at once on PostgreSQL (`FOR UPDATE SKIP LOCKED`). SIGTERM/SIGINT
(deploys, restarts) stop new claims and hand the running job back to the queue at its next
progress step without using up one of its automatic attempts; a hard kill is recovered by
whichever worker next sees the job's lease lapse.
"""

from __future__ import annotations

import logging
import signal
import sys
from types import FrameType

from app.config import get_settings
from app.db.session import schema_revision
from app.jobs.worker import Worker
from app.logging_setup import configure_logging
from app.pose.runtime import probe, selftest

log = logging.getLogger("app.worker")


def main() -> int:
    configure_logging()
    settings = get_settings()
    if schema_revision() is None:
        log.error("worker_no_schema", extra={"hint": "run `alembic upgrade head` first"})
        return 2
    pose = probe(settings.model_path, settings.model_sha256)
    runtime_ok = False
    problem = pose.problem
    if problem is None:
        runtime_ok, problem = selftest(settings.model_path, settings.model_sha256)
    if not runtime_ok:
        # Keep running: jobs fail honestly as `analysis_unavailable` and the API stays LIMITED
        # (this worker reports runtime_ok = false), never a simulated result.
        log.error("worker_runtime_unavailable", extra={"reason": problem})

    worker = Worker(settings, runtime_ok=runtime_ok)

    def _graceful(signum: int, _frame: FrameType | None) -> None:
        log.info("worker_stop_requested", extra={"signal": signum, "worker_id": worker.worker_id})
        worker.request_stop()

    signal.signal(signal.SIGTERM, _graceful)
    signal.signal(signal.SIGINT, _graceful)
    worker.run_forever()
    log.info("worker_stopped", extra={"worker_id": worker.worker_id})
    return 0


if __name__ == "__main__":
    sys.exit(main())
