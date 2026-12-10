# Deployment runbook

## Live test deployment (Render free, 2026-12-11)

- Web: https://ai-dance-teacher.onrender.com (service `ai-dance-teacher`, `frontend/Dockerfile`, context `frontend/`,
  `API_INTERNAL_URL=https://ai-dance-teacher-api.onrender.com` so the browser stays same-origin via `/api/*`).
- API + in-process worker: https://ai-dance-teacher-api.onrender.com (service `ai-dance-teacher-api`,
  `backend/Dockerfile`, context repo root; `APP_ENV=development`, `AUTH_MODE=local`, `STORAGE_PROVIDER=local`,
  `WORKER_MODE=thread`, SQLite; `SECRET_KEY`/`OPS_TOKEN` random, set in the Render dashboard only).
- Region Singapore, free plan, both auto-deploy from `main` (so only green commits reach it).
- Free-plan limits, by design: services sleep after ~15 min idle (first visit ~1 min); no persistent disk, so
  uploaded dances/attempts last until the API sleeps or redeploys (the built-in samples are always there); 512 MB RAM
  (measured peak for analysis + API: ~260 MB). Private per-browser sessions, no email sign-in.
- Owner choice: free only (Railway trial expired; Supabase not connected). The full production setup below remains
  the path for durable data and real sign-in.

# Production runbook (prepared, not deployed)

Target: **Vercel** (web) + **Railway** (API + worker, one Docker image) + **Supabase** (Postgres, Auth,
private Storage). Nothing here has been deployed: the owner supplies no accounts (IMPLEMENTATION_PLAN.md).
Every piece is exercised in CI with local stand-ins — see "What CI already proves" below — so going live is
configuration, not code. Budget about 30 minutes.

## 1. Supabase (≈10 min)

1. Create a project (region close to your users). Note **Project URL**, **anon key**, **service_role key**
   (Project Settings → API).
2. SQL editor → run [`supabase/storage.sql`](supabase/storage.sql) → it must print `dance-media | false`
   (a **private** bucket).
3. Storage → S3 Connection → **New access key** → note the access key id, secret and the region shown there.
4. Project Settings → Database → Connection string → **Session pooler** (port 5432) URI. Not the transaction
   pooler (6543): the worker claims jobs with `FOR UPDATE SKIP LOCKED` inside transactions.
5. Authentication → Emails → **Magic Link** *and* **Confirm signup** templates → paste
   [`supabase/email-magic-link.html`](supabase/email-magic-link.html) (it contains both `{{ .Token }}` for the
   6-digit code and `{{ .ConfirmationURL }}` for the link; the app accepts either).
6. Authentication → URL Configuration → Site URL = the Vercel URL; add `https://<vercel-domain>/studio` to
   Redirect URLs.
7. Built-in email is rate-limited (a few per hour): before real users, set Authentication → SMTP to a real
   provider.

Row level security: migration `0010` enables RLS with owner-only policies on every user table when
`auth.uid()` exists (it does on Supabase). The API connects as the table owner, so it is unaffected; the
anon/authenticated roles can read nothing that isn't theirs and write nothing.

## 2. Railway (≈10 min)

Create one project with **two services from this repo**, both "Deploy from GitHub repo":

| Service | Settings → Config-as-code file | What it runs |
|---|---|---|
| `api` | `deployment/railway/api.json` | migrations as pre-deploy, then `uvicorn` on `$PORT`; health `/api/health/ready` |
| `worker` | `deployment/railway/worker.json` | `python -m app.jobs.run_worker` (40 s draining so a running job is handed back) |

Both build `backend/Dockerfile` (which downloads and SHA-256-verifies the pose model at build time).
Give **both** the variables from [`production.env.example`](production.env.example), filled in:

- `SECRET_KEY`, `OPS_TOKEN`: `python3 -c "import secrets;print(secrets.token_urlsafe(48))"` (each different).
- `DATABASE_URL`: the session-pooler URI from step 1.4.
- `API_PUBLIC_URL`: the api service's public `https://…up.railway.app` domain (Settings → Networking → Generate domain).
- `CORS_ORIGINS`: the Vercel URL (comma-separated if several; never `*`).
- `TRUSTED_PROXY_HOPS=1` (Railway's proxy appends one `X-Forwarded-For` hop; used by the per-IP rate limit).
- `SUPABASE_*`, `S3_*`: from step 1.

`APP_ENV=production` makes the API refuse to start on any unsafe value (local sign-in, local disk, SQLite,
http URLs, weak secret, wildcard CORS) and say which. Only the API service needs a public domain.

Scale: more `worker` replicas are safe (each job is claimed exactly once). Several `api` replicas are safe too
(migrations run once, in the pre-deploy step; rate limits are shared through the database).

## 3. Vercel (≈5 min)

New project → import this repo → **Root Directory `frontend`** (picks up `frontend/vercel.json`). Environment
variables (Production):

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_API_URL` | the Railway api URL, e.g. `https://api-production-xxxx.up.railway.app` |
| `API_INTERNAL_URL` | the same URL (used only by the optional `/api` rewrite) |

The browser calls the API directly (`NEXT_PUBLIC_API_URL`), so uploads never pass through a Vercel function
(Vercel limits function request bodies to a few MB). That is why `CORS_ORIGINS` on Railway must list the Vercel
domain. This cross-origin mode is browser-tested in CI (`smoke` job). Sign-in config (Supabase URL + anon key) is served by the API's `/api/health`, so the web app needs no
Supabase variables of its own.

## 4. Verify (≈5 min)

```bash
API=https://<railway-api-domain>; WEB=https://<vercel-domain>
curl -fsS $API/api/health/ready                 # {"status":"ready"}
curl -fsS $API/api/health | python3 -m json.tool # status "ready", auth_mode "supabase", storage_provider "supabase"
curl -fsS -H "Authorization: Bearer $OPS_TOKEN" $API/api/ops/metrics   # a live worker listed
```

Then in a browser: `$WEB/studio` → sign in with an email code → add the sample → analyse → practise with the
camera → report. In a second browser profile sign in as someone else and check the first account's dance URL
gives "This dance isn't here". Finally **Delete all my data** → signed out; the account is gone from
Supabase → Authentication → Users and the bucket has no objects under that user.

## Operations

- **Logs**: JSON lines with a request id on every request; tokens are never logged. Railway → service → Logs.
- **Metrics**: `GET /api/ops/metrics` with `Authorization: Bearer $OPS_TOKEN` — routes (by template, no ids),
  queue depth, job outcomes and stage timings, live workers.
- **Worker down** → the app shows LIMITED (at once after a clean stop; after a crash once its heartbeat goes
  stale) and refuses analysis; uploads and
  existing results still work. Restart the worker service; queued jobs continue. A worker killed mid-job is
  recovered after the job lease (`JOB_LEASE_SECONDS`, 90 s) by any other worker.
- **Rollback**: Railway → Deployments → previous → Redeploy (migrations are additive; `alembic downgrade` is
  tested to base but should not be needed for a rollback of app code). Vercel → Deployments → Promote previous.
- **Pose model**: pinned by SHA-256 in `scripts/download_model.sh`; a build fails rather than ship another model.
- **Backups**: Supabase daily backups (Pro plan) cover the database; media lives only in the private bucket.

## What CI already proves (`.github/workflows/ci.yml`)

| Production piece | CI stand-in |
|---|---|
| Supabase Postgres | `postgres:16` — whole backend suite, migrations up/down, RLS with Supabase-style `auth.uid()` |
| Supabase Auth tokens | real ES256/RS256 tokens from a JWKS endpoint + HS256; browser sign-in via supabase-js against a local Auth stand-in |
| Supabase Storage (S3) | an S3 HTTP server (MinIO when pullable, else moto) — private bucket, ranged reads, deletes |
| Railway API + worker | `docker compose up` of the same `backend/Dockerfile` with a separate worker container; smoke + browser checks; worker stop → LIMITED → start → READY |
| Vercel web | `next build` + `next start` of the same app; browser checks on desktop and iPhone 13 |

Not proven until a real deployment: Supabase's real email delivery and GoTrue behaviour, Railway's proxy
headers, Vercel's edge, real-world latency.
