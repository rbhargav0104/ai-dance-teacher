#!/usr/bin/env bash
# Run one dedicated analysis worker (production layout: API with WORKER_MODE=external + this).
# Several may run at once against PostgreSQL. SIGTERM hands the running job back to the queue.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT/backend"
exec uv run python -m app.jobs.run_worker
