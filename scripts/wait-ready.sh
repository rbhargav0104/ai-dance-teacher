#!/usr/bin/env bash
# Wait until the API answers and the web app serves the landing page through its /api proxy.
# Prints the studio state (ready / limited / offline). Usage: scripts/wait-ready.sh [web_base] [timeout_s]
set -euo pipefail
WEB="${1:-http://localhost:3000}"
TIMEOUT="${2:-180}"
for _ in $(seq 1 "$TIMEOUT"); do
  if curl -fsS "$WEB/" >/dev/null 2>&1 && body="$(curl -fsS "$WEB/api/health" 2>/dev/null)"; then
    echo "$body" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("studio:", d["status"], "|", d["message"])'
    exit 0
  fi
  sleep 1
done
echo "not ready after ${TIMEOUT}s: $WEB" >&2
exit 1
