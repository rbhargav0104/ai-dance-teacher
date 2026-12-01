# AI Dance Teacher

**Learn any dance. Frame by frame.**

A private computer-vision dance coach: upload choreography, see it broken into teachable sections, practice, and get real pose-based feedback. Scores come only from measured movement — never invented.

> 🚧 Under active construction (Nov 24 – Dec 4, 2026). `PROJECT_STATUS.md` says exactly what works today; `docs/MASTER_PROMPT.md` is the full spec.

## How to test (2 clicks)

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/rbhargav0104/ai-dance-teacher?quickstart=1)

1. Click the badge → **Create codespace**.
2. Wait for the first build (a few minutes); the app opens on port 3000 by itself.

What to try, and test videos you can upload instead of dancing: [`docs/TESTING.md`](docs/TESTING.md).
With Docker instead: `docker compose up --build` → http://localhost:3000 (PostgreSQL + API + worker + web).
Going live on Vercel + Railway + Supabase: [`deployment/RUNBOOK.md`](deployment/RUNBOOK.md).

## Run it locally

Requirements: **Node.js ≥ 20.9**, **[uv](https://docs.astral.sh/uv/)** (it fetches Python 3.12 for you), **FFmpeg** (needed from Outcome 1 onward), `curl`.

```bash
git clone https://github.com/rbhargav0104/ai-dance-teacher.git
cd ai-dance-teacher
scripts/setup.sh     # backend + frontend deps, pose model (SHA-256 verified), DB migrations, .env from .env.example
scripts/dev.sh       # API on :8000, web on :3000
```

Then open:

- http://localhost:3000 — landing page; the status pill (top right) shows **STUDIO READY / LIMITED / OFFLINE**
- http://localhost:3000/studio — upload a reference dance (drag-drop), see your library, open/play/delete a dance
- http://localhost:3000/studio?demo=1 — add a licensed sample clip (Mixkit) through the same private intake
- http://localhost:8000/api/health — capability JSON
- http://localhost:8000/api/docs — OpenAPI docs

Check a running stack: `scripts/smoke.sh`.

The browser calls the API **same-origin** (`/api/*`), and Next.js proxies to `API_INTERNAL_URL` — so only port 3000 needs to be exposed. Uploads go through that proxy too; `next.config.ts` raises Next's proxied-body limit to `MAX_UPLOAD_MB + 1` MB (the API enforces the real limit while streaming).

Video inspection needs `ffprobe` (`apt install ffmpeg` / `brew install ffmpeg`). Reference uploads are validated with FFprobe, stored privately under `data/objects/`, and served only through short-lived signed URLs.

### Running pieces by hand

```bash
# backend
cd backend
uv sync --extra vision            # drop --extra vision to run without MediaPipe (LIMITED mode)
uv run alembic upgrade head       # SQLite at ./data/app.db by default
uv run uvicorn app.main:app --port 8000
uv run pytest                     # tests
uv run ruff check . && uv run mypy
uv run python -m app.pose.verify  # load the real model and run one inference

# frontend
cd frontend
npm ci
npm run dev                       # http://localhost:3000
npm test && npm run lint && npm run typecheck && npm run build
```

## Honest capability states

| State | Meaning |
|---|---|
| **STUDIO READY** | API, database, private storage, verified pose model that actually loads (self-test), FFmpeg and the analysis worker all available |
| **LIMITED** | Private studio works, but movement analysis is unavailable (model missing/corrupt, runtime or native libs absent, worker off). Analysis is refused server-side, not faked |
| **OFFLINE** | The API can't be reached or persistence is broken. Retry is offered |

## Layout

```
backend/    FastAPI + SQLAlchemy + Alembic (Python 3.12). Pure movement math lives in isolated modules.
frontend/   Next.js (App Router, TypeScript strict, Tailwind v4)
scripts/    setup.sh, dev.sh, start.sh (background), smoke.sh, download_model.sh, e2e/ browser checks
deployment/ Railway/Vercel/Supabase configs + RUNBOOK.md (prepared, not deployed)
.devcontainer/  GitHub Codespaces
fixtures/   licensed reference clips + generated learner attempts (see docs/SOURCING.md)
docs/       spec, sourcing plan, run log
```

See `ARCHITECTURE.md` for how the pieces fit, and `DECISIONS.md` for why.

## Troubleshooting

- **`scripts/download_model.sh` fails** — the app still runs in LIMITED mode. The script tries the official URL, then GitHub mirrors, and only accepts the pinned SHA-256.
- **MediaPipe `libEGL.so.1` / OpenCV import errors on Linux** — install `libegl1 libgles2 libgl1 libglib2.0-0` (Debian/Ubuntu). MediaPipe 1.2.x loads EGL even for CPU inference.
- **Status pill says OFFLINE** — the API isn't running on `API_INTERNAL_URL` (default `http://127.0.0.1:8000`), or migrations haven't run (`cd backend && uv run alembic upgrade head`).

## Privacy

Videos are private to the session that uploaded them, stored outside any public path, and deletable. Nothing is used for model training.
