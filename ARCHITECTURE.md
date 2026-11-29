# Architecture

## Overview

```
Browser ──/api/*──▶ Next.js (frontend, :3000) ──rewrite──▶ FastAPI (backend, :8000)
                                                              │
                                    ┌─────────────────────────┼──────────────────────┐
                                    ▼                         ▼                      ▼
                           SQLite / PostgreSQL       Private object storage    Pose runtime
                           (metadata, landmarks)     (local dir / Supabase)    (MediaPipe + pinned model)
```

- **Frontend** — Next.js App Router, TypeScript strict, Tailwind v4 tokens from spec §7. A small typed
  fetch layer (`frontend/lib/api.ts`) owns the local session token and the single 401 → refresh → retry.
  `StudioStatusProvider` polls `/api/health` and drives the persistent READY / LIMITED / OFFLINE pill.
- **Backend** — FastAPI app factory (`backend/app/main.py`). Typed settings (`app/config.py`) refuse unsafe
  production configs at startup. Consistent error envelope `{error:{code,message}, request_id}`; no stack traces.
  Structured JSON logs carry a request ID and never include media, tokens or query strings.
- **Auth** — `AUTH_MODE=local`: `POST /api/session` creates a private user and returns a signed, expiring
  bearer token (itsdangerous, salted). Every protected endpoint resolves the user via `get_current_user`.
  Supabase JWT auth arrives in Outcome 10; until then a non-local mode refuses with 503 rather than guessing.
- **Persistence** — SQLAlchemy 2 models for every spec §10 table; Alembic migrations (`backend/migrations`).
  JSON on SQLite, JSONB on Postgres. Deleting a project cascades to derived rows (FK `ON DELETE CASCADE`,
  SQLite `foreign_keys=ON`). A test asserts ORM models and migrations never drift.
- **Storage** — `ObjectStorage` protocol; `LocalObjectStorage` writes atomically with 0600 files under
  `DATA_DIR/objects`, validates server-generated keys, and blocks traversal/symlink escapes. Video bytes never
  enter the database.
- **Pose runtime** — `app/pose/runtime.py` reports model presence, SHA-256 verification and MediaPipe
  availability. `/api/health` is READY only when those *and* the analysis pipeline exist.
  `python -m app.pose.verify` loads the real model and runs a VIDEO-mode inference; `/api/health` runs a cached
  self-test of the same load so missing native libs show as LIMITED.
- **Reference analysis (Outcome 2)** — `app/pipeline/reference.py`: source → `media/transcode.py` canonical copy
  (24 fps H.264 ≤1280 px) + poster → `pose/extract.py` (FFmpeg decodes at 12 fps, MediaPipe VIDEO mode, up to 2
  poses) → `pose/quality.select_track` (one dancer, no silent identity switch) → `pose/features.py` (One-Euro
  smoothing, aspect correction, hip-root/torso-scale normalization, angles, travel, velocity, labelled estimates)
  → `pose/quality.assess` (coverage / multi-person / cropped-body gates) → one `reference_pose_frames` row per
  analysed frame. Failed gates still store frames so the debugger can show *why*.
- **Jobs** — `app/jobs/queue.py` (idempotent enqueue; claim = `SELECT … FOR UPDATE SKIP LOCKED` + mark running on
  PostgreSQL, conditional UPDATE on SQLite; heartbeat lease; recovery with max attempts; stuck-project repair;
  hand-back with attempt refund) and `app/jobs/worker.py` (in-process thread when `WORKER_MODE=thread`; dedicated
  process `python -m app.jobs.run_worker` / `scripts/worker.sh` with `WORKER_MODE=external`). A side thread renews
  the job lease during long stages (stops after `ANALYSIS_TIMEOUT_SECONDS` so a hung job is recovered). Workers
  record presence in `worker_heartbeats`; in external mode the API is READY only while a worker with a passing
  pose-runtime self-test reported within 30 s. SIGTERM → no new claims, the running job goes back to the queue at
  its next progress step without using an attempt; SIGKILL → the lease lapses and the next worker re-runs it (frames
  are replaced in one transaction, so nothing is duplicated).
- **Identity** — `AUTH_MODE=local` (dev/demo signed tokens) or `supabase` (`app/auth/supabase.py`: access token
  verified against the project's JWKS — ES256/RS256 — or the legacy HS256 secret; issuer, audience, expiry, role
  `authenticated` and subject required; anon/service tokens refused; first request creates that account's `users`
  row). **RLS** (migration 0010, PostgreSQL): RLS on every table; with Supabase's `auth.uid()` present, a SELECT-only
  owner policy per user table for the `authenticated` role (via a SECURITY DEFINER lookup to avoid recursion);
  internal tables have no policy (deny). The API connects as the table owner and checks ownership itself.
- **Storage** — `ObjectStorage` protocol: `put_file`, `open_local` (a file for FFmpeg/OpenCV inside a `with`; S3 =
  private temp copy in a 0700 dir, always removed), `read_range` (ranged media proxied by the API), `size`, `exists`,
  `delete`, `delete_prefix` (never touches a sibling prefix), `healthy`. Adapters: `local` (0600 files) and `s3`
  (`app/storage/s3.py`, boto3; Supabase Storage's S3 endpoint, MinIO in CI, AWS/R2). Buckets stay private: media only
  leaves through the API's short-lived owner-bound links.
- **Rate limits** — `app/ratelimit.py`: fixed windows in `rate_limit_counters` (one atomic upsert per hit, shared by
  every API process): sessions per client IP, uploads / analyses / signed links per user → 429 + `Retry-After`.
  `X-Forwarded-For` is used only behind `TRUSTED_PROXY_HOPS` proxies. A failing counter store allows the request.
- **Observability** — JSON logs with `request_id` (accepted from `X-Request-ID`) and `job_id`; route templates, never
  ids, tokens or signed links (`/api/media/<token>`); `upload_accepted/rejected` with reason; `job_stage` durations,
  `job_succeeded` frames/fps; `app/observability.py` counters/summaries; `GET /api/ops/metrics` (OPS_TOKEN) = API
  process metrics + queue/worker facts from the DB; `/api/health/ready` for platform health checks.

## Planned (by outcome)

- Outcomes 3–9: segmentation, Teacher Mode, learner capture, normalization + bounded DTW, versioned scoring,
  feedback, report/dashboard — pure math in isolated `app/<domain>` modules with deterministic unit tests.
- Outcome 10 (rest): frontend Supabase sign-in (supabase-js) when `NEXT_PUBLIC_SUPABASE_URL` is set.
- Outcome 11: Codespaces devcontainer + docker compose, Playwright E2E with a fake webcam.

## Development job model

Development runs **one** API process with the worker as a background thread (SQLite). Production runs the API with
`WORKER_MODE=external` plus one or more `run_worker` processes on PostgreSQL. CI runs the whole backend suite on both
databases and boots the production layout (Postgres + API + separate worker + web) for the smoke test.
