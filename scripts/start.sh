#!/usr/bin/env bash
# Start the app in the background for testing (used by the Codespaces dev container on every start).
# API on :8000 (SQLite, in-process analysis worker), production build of the web app on :3000.
# Safe to run again: stops the previous copies first. Logs: $LOG_DIR/{api,web}.log (default /tmp/adt).
# Needs scripts/setup.sh to have run once. Stop with: scripts/start.sh stop
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="${LOG_DIR:-/tmp/adt}"
mkdir -p "$LOG_DIR"

stop_pid() {
  local f="$LOG_DIR/$1.pid"
  if [[ -f "$f" ]]; then
    local pid; pid="$(cat "$f")"
    # The process group was created by setsid; stop the whole group (uv/npm wrappers + children).
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    for _ in $(seq 1 30); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
    kill -KILL -- "-$pid" 2>/dev/null || true
    rm -f "$f"
  fi
}

stop_pid api
stop_pid web
[[ "${1:-}" == "stop" ]] && { echo "stopped"; exit 0; }

[[ -f "$ROOT/.env" ]] || cp "$ROOT/.env.example" "$ROOT/.env"
(cd "$ROOT/backend" && uv run alembic upgrade head)
if [[ ! -f "$ROOT/frontend/.next/BUILD_ID" ]]; then
  echo "== building the web app (first start only)"
  (cd "$ROOT/frontend" && npm run build)
fi

cd "$ROOT/backend"
setsid nohup uv run uvicorn app.main:app --host 0.0.0.0 --port 8000 --timeout-keep-alive 65 >"$LOG_DIR/api.log" 2>&1 </dev/null &
echo $! >"$LOG_DIR/api.pid"
cd "$ROOT/frontend"
setsid nohup npx next start --port 3000 --hostname 0.0.0.0 >"$LOG_DIR/web.log" 2>&1 </dev/null &
echo $! >"$LOG_DIR/web.pid"
cd "$ROOT"

if "$ROOT/scripts/wait-ready.sh"; then
  echo "AI Dance Teacher is running → http://localhost:3000  (logs: $LOG_DIR)"
else
  echo "The app did not come up. Last log lines:"
  tail -n 40 "$LOG_DIR/api.log" "$LOG_DIR/web.log" || true
  exit 1
fi
