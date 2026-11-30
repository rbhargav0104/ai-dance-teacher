#!/usr/bin/env bash
# Runs once when the Codespace / dev container is created.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
scripts/setup.sh
echo "== building the web app"
(cd frontend && npm run build)
echo "Dev container ready. The app starts automatically (scripts/start.sh) and opens on port 3000."
