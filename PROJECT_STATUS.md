# Project status

_Last updated: 2026-12-11 (session 22 — owner-requested "Stage" redesign, EDGE-inspired)_

**2026-12-11 redesign:** new look (night stage, coral + lavender), friendlier wording, technical numbers moved into
collapsed "details" sections, restyled 3D teacher. Not changed: analysis, scoring, feedback rules, API. Still planned
from the owner's feedback: a realistic skinned 3D character, live tips while practising.

**Live test site (free):** https://ai-dance-teacher.onrender.com — sleeps when idle (first visit ~1 min); uploads
are kept only until it sleeps; samples always there. See deployment/RUNBOOK.md.

## Handover summary (end of the 10-day build, 2026-12-04)

**Verified** (CI green on `main` across all 7 jobs: backend on SQLite, backend on PostgreSQL 16, frontend, smoke, production
layout, `docker compose`, and the Codespaces dev container):
- Every outcome 0–11 and amendments A1 (3D avatar teacher with voice) and A2 (pick the dancer) met its exit gate on
  real footage through the real MediaPipe pipeline (evidence per outcome below). No simulated scores or feedback; analysis
  that can't run shows LIMITED and is refused server-side.
- Spec §34 acceptance (items 1–18) passes in one browser flow in CI, inside the dev container, and in session 21 in
  a fresh clone (`scripts/setup.sh` 22 s → `scripts/start.sh` → SMOKE OK → ACCEPTANCE CHECK OK in 85 s → VISUAL QA OK).
- Desktop (1440×900) and iPhone 13 checked by browser scripts on every CI run: practice with a fake webcam fed real
  footage, Teacher Mode, feedback + replay, progress, choosing the dancer, honest states, back/forward, visual QA.

**Not verified** (see "Known gaps" for detail): a human dancing in front of a real laptop or phone camera; spoken
audio heard by a person and avatar frame rate on a real GPU; a real Codespace opened in the owner's account (CI runs the
identical container); hosted Supabase/Vercel/Railway (prepared in `deployment/`, not deployed — no accounts); scoring
and feedback thresholds rated by a human teacher (calibrated on 3 licensed references + FFmpeg variants).

**Left / next if work continues**: try it with real people and cameras and recalibrate thresholds from those attempts;
deploy using `deployment/RUNBOOK.md`; optional skinned v2 avatar; floor travel for the avatar; use world landmarks for
3-D angles.

## Outcomes

| # | Outcome | State | Notes |
|---|---|---|---|
| 0 | Engineering foundation | **tested** | Exit gate met: clean clone → `scripts/setup.sh` → `scripts/dev.sh` → health + session + /me reachable directly and via the web proxy (`scripts/smoke.sh`). CI runs the same boot smoke. |
| 1 | Robust private reference intake | **tested** | Exit gate met (see below). Session 16: first licence-verified **full-body** reference committed (Pexels 7571381, feet visible; 3rd sample "Full-body studio groove"). |
| 2 | Real reference pose + debugger | **tested** | Exit gate met (evidence below). Delivered a session early. Postgres `SKIP LOCKED` claiming deferred to Outcome 10 as planned. |
| 3 | Teachable sections | **tested** | Exit gate met (evidence below). Avatar retargeting maths started (`frontend/lib/avatar/retarget.ts`, unit-tested). |
| 4 | Teacher Mode — **3D AI avatar teacher with voice** | **tested** | Exit gate (A1) met on desktop + iPhone 13 (evidence below), a day early. Unverified: real spoken audio (headless browsers have the API, not speakers) and GPU frame rate on real devices. Optional v2 skinned avatar not started. |
| 5 | Learner capture + real learner pose | **tested** | Exit gate met (evidence below), ~1.5 days ahead of plan. Real webcam path verified with Chromium's fake camera fed real footage; a human webcam + phone camera not tried yet. |
| 6 | Normalized alignment | **tested** | Exit gate met on real footage (evidence below). |
| A2 | Choose the dancer (multi-person videos) | **tested** | Amendment exit gate met on real composited footage + Playwright desktop/mobile (evidence below). Scores follow automatically once Outcome 7 exists. |
| 7 | Versioned scoring | **tested** | Exit gate met on real footage, 2 references (evidence below), two days ahead of plan. A third, full-body reference + knee/late/good attempts were added in session 16. Gap: wrong-limb fixtures are pixel splices of real footage, not a person deliberately dancing it wrong; no human-rated attempts. |
| 8 | Actionable feedback | **tested** | Exit gate met on real footage incl. a new real wrong-arm fixture + its mirror image (evidence below), two days ahead of plan. Session 16: first real **leg** correction checked (spliced squat → "Straighten your left knee"). Session 17: `feedback-2` removes the false arm corrections on the full-body clip (foreshortened arms, tracking edges, fast sweeps); the re-encoded full-body performance now gets none. |
| 9 | Report, repeat, dashboard | **tested** | Exit gate met on real footage + Playwright desktop/iPhone 13 (evidence below), two days ahead of plan. The coach summary is rule-based (`coach-1`), not a language model. |
| 10 | Production identity + durable infra | **tested** | Exit gate met on SQLite *and* PostgreSQL (evidence below): isolation sweep + signed media; real worker processes killed / stopped mid-job. Delivered: Postgres, `SKIP LOCKED` worker processes, Supabase access-token auth, RLS, private S3 storage (Supabase Storage S3 / MinIO), rate limits, observability, and (session 13) the browser sign-in for `AUTH_MODE=supabase` (email code or PKCE link, sign out, token renewal, account deletion). Unverified: against a real Supabase project (none exists; owner supplies no accounts) — tested with real JWKS-signed tokens, Supabase-style `auth.uid()` RLS on Postgres 16, an S3 server, and a local Supabase Auth stand-in for the browser flow (the real GoTrue binary couldn't be run here). |
| 11 | One-click owner testing + deployment prep (adapted) | **tested** | Codespaces dev container, `docker compose up` (production layout) and the spec §34 acceptance walk (items 1–18) all verified in CI (evidence below); since session 20 the acceptance walk, fake-webcam practice and visual QA also run against the app *inside* the dev container. Vercel/Railway/Supabase configs + `deployment/RUNBOOK.md` prepared, **not deployed** (no accounts, by design). Unverified: a real Codespace in the owner's account (CI runs the same dev container with the devcontainers CLI). |

States: planned → implemented → tested → deployed. Outcome 10 backend done Nov 30 early (planned Dec 2). Ahead of the revised plan: Outcome 6 done Nov 27 pm (planned Nov 29). A2 (choose the dancer) done Nov 28 early. Outcome 7 done Nov 28 pm (planned Nov 30). Outcome 8 done Nov 29 early (planned Dec 1). Outcome 9 done Nov 29 pm (planned Dec 1). Outcome 11 done Dec 1 early (planned Dec 3). Session 15 (Dec 1 pm): visual QA pass started — `scripts/e2e/visual-qa.cjs` (every studio page, desktop + iPhone 13, real data) in CI; fixes below. Session 16 (Dec 2 early): honest-state browser check (LIMITED / RECOVER / OFFLINE, desktop + iPhone 13) in CI; full-body reference + 3 attempt fixtures; alignment `align-2` fix for attempts longer than 30 s. Session 17 (Dec 2 pm): `feedback-2` — false arm corrections on the full-body clip fixed (evidence below). Session 18 (Dec 3 early): back/forward stale-state audit (`navigation.cjs`, desktop + iPhone 13, in CI) — found and fixed a media-stream 500 when a video is deleted mid-playback and a library notice that outlived its moment. Session 19 (Dec 3 pm): A2 on the learner side checked in the browser (two-person practice attempt → picker → each dancer followed and scored), header "Your dances" link on every page, header fit checked at 320–768 px in READY and OFFLINE (found and fixed an overlap). Next: Dec 4 handover (final acceptance in CI + a clean Codespaces-equivalent container, README check).

### Session 20 — evidence (2026-12-04 early): final acceptance in a clean clone and inside the dev container
- *Clean clone* (fresh `git clone` of `build`, nothing cached): `scripts/setup.sh` → OK (24 s) → `scripts/start.sh` →
  "studio: ready" → `scripts/smoke.sh` SMOKE OK → `acceptance.cjs` ACCEPTANCE CHECK OK (87 s, spec §34 items 1–18) →
  `visual-qa.cjs` VISUAL QA OK; also `practice.cjs` + `acceptance.cjs` through a TCP port forward (as Codespaces does) OK.
- *Inside the Codespaces dev container* (CI job `devcontainer`, new steps): after the create/start hooks and smoke, the
  container's port 3000 is forwarded to the runner (`scripts/e2e/tcp-forward.cjs`, so `localhost` stays a secure
  context for the camera) and the browser checks run against the app *inside* the container: `practice.cjs` (fake
  webcam fed real footage), `acceptance.cjs` (§34 items 1–18), `visual-qa.cjs` (desktop + iPhone 13). Screenshots
  are kept as the `devcontainer-screenshots` artifact. First run failed only because the runner lacked FFmpeg for the
  fake-webcam file (fixed). CI run 47199600591 (5d74556): all 7 jobs green; inside the dev container SMOKE OK →
  PRACTICE CHECK OK → ACCEPTANCE CHECK OK (97 s) → VISUAL QA OK. `main` = 5d74556.
- A local container build is still impossible here (Docker runs, but every registry — mcr.microsoft.com, Docker Hub —
  is blocked), so CI remains the only place the dev container is built.
- Docs: `docs/TESTING.md` now lists the full-body sample's test attempts and the two-person clip; README banner no
  longer says "under construction"; stale gap notes corrected (there are 3 references and a real knee note now).

### Session 19 — evidence (2026-12-03 pm): two-person practice attempts, header navigation
- *A2 on the learner side, browser* (`node scripts/e2e/choose-dancer.cjs`, already a CI step in `smoke`; 2 local passes,
  ~65 s): the real duo clip (`fixtures/multi/duo_girl_left.mp4`) uploaded as an attempt on the girl's sample dance
  through the practice page's file picker → attempt stops at "Who should we follow?" with 2 candidates, report API 409,
  no score on screen → desktop picks person 1 → all 90 measured attempt frames on the left, score card = stored report
  (73, qualified: the clip covers 8 s of the 16 s dance) → iPhone 13 "Follow someone else" → person 2 → all 85 frames on
  the right, score card = the new stored report (23, qualified) — the boy's different dance scores lower than the girl
  on the girl's dance; no overflow, no console errors.
- *Header* (`site-header.tsx`, `studio-status.tsx`): a "Your dances" link to the library on every page (icon on phones;
  closes the "no direct link from practice/review to the library" gap). `visual-qa.cjs` now checks the header at
  320/375/390/430/640/768 px in READY and OFFLINE (+Retry): no overlap, no overflow. **Found and fixed**: OFFLINE on a
  390 px phone, the brand text ran under the status pill (also true before this session once Retry showed); the logo
  mark had been squeezed to 0 px on phones. Now: phones show the brand text (or only the mark below 380 px) and an icon
  Retry; the status still re-checks every 15 s and studio pages keep their "Try again" button. Screenshots looked at.
- `navigation.cjs` uses the header link from every page (asserts it is there) and its history steps follow it.
- *Robustness*: one CI `compose` run hit a proxy 500 (`ECONNRESET` from the API on a pooled connection, likely the
  5 s keep-alive race between Node's proxy and uvicorn; not reproduced locally). The API now keeps idle connections
  65 s everywhere it starts.

### Session 18 — evidence (2026-12-03): back/forward stale-state audit
- *Browser* (`node scripts/e2e/navigation.cjs`, new CI step in `smoke`; 2 consecutive local passes, ~3 min): one page
  load per context, then in-app links + the browser's Back/Forward only (Next keeps earlier pages mounted but hidden),
  desktop 1440×900 and iPhone 13, three real samples analysed by the real pipeline:
  dance A → library → dance B shows only B; Back ×2 / Forward ×2 flip A ↔ B correctly · a real attempt (`girl_good`)
  uploaded on A's practice page → review shows the stored score → Back: no upload progress, no leftover take, empty
  file picker, history lists the new attempt with its score · library totals = API (1 attempt) · attempt deleted on
  its review page → history drops it → Back: "This attempt isn't here", no score card, no video, no delete prompt ·
  Learn Mode's "practise this section" link (`?section=`) selects that section on the already-kept practice page,
  still selected after Back/Forward; the plain practice link → full dance · dance B deleted on its page → library
  without B → Back: "This dance isn't here", no title, no video → Forward: library still without B · dance C deleted
  from its library card → "Deleted …" notice → open A → Back: notice gone, card still gone · no console errors.
- *Bug found and fixed — media 500 on delete*: the review page's video was still fetching ranges while the attempt
  was deleted; the object existed for the size check and was gone by the first (lazy) read → 500 + ASGI traceback.
  `app/api/media.py` `open_stream` now opens the object before the response starts (→ clean 404 `media_not_found`)
  and ends the body quietly if storage fails after bytes were sent (logged `media_stream_interrupted`). Tests:
  `test_video_deleted_between_size_check_and_first_read_is_a_clean_404` (full + ranged; both failed before the fix),
  `test_a_stream_that_fails_after_the_first_bytes_ends_without_raising`.
- *Fixed — stale library notice*: "Deleted …" / "… is stored privately" stayed on the library on every later return
  (the page is kept, not remounted); it now clears when the library is hidden (`studio-shell.tsx`).
- Audited, no change needed: project/practice/review pages refetch on every return (their effects re-run when shown)
  and render the API's current answer; the practice page re-reads `?section=` (fixed in an earlier session).

### Session 17 — evidence (2026-12-02): `feedback-2`, no false arm corrections
- *Cause* (measured on the real MediaPipe frames of the full-body reference vs `man_good`, the same performance
  re-encoded at 640×360): all six false corrections sat where an arm segment points at the camera — its picture length
  was 6–40 % of its full length (e.g. forearm 0.06–0.16 torso lengths vs ~0.5) — so the 2-D angle swung 40–90° on a few
  pixels (MediaPipe's 3-D world angles disagreed by ~30° too, so they are no fix). The rest were the clip's last frames
  (tracking fading: angle lost 2 frames earlier, forearm reading longer than full length) and, on `man_late_0_4s`, a
  45°/0.17 s arm sweep compared one analysed frame apart.
- *Fix* (`app/pose/feedback.py` `judged_angle_differences`, pure): an angle is judged only where both segments of the
  joint are ≥ 50 % of their full picture length (90th percentile over the sequence; torso-normalized, so body-size
  free) on both sides, not within 0.25 s of that angle being unmeasured on either side, and as the learner's distance
  from the reference's range over ±0.25 s. Corrections and overlay use the same gated array.
- *Real footage* (`SCORE_DEBUG=1 uv run pytest tests/test_scoring_golden.py`, all 19 attempts, scores unchanged):
  `man_good` 6 → 0 corrections; `man_late_0_4s` 5 → 1 (the 0.33 s-late timing note only); `man_knees_bent` keeps
  left knee −54° + both hips (23.5–25 s), loses its 3 arm items; `girl_left_arm_out` keeps left elbow −130° (8.0–9.5 s);
  mirrored wrong-arm, freeze, occlusion and other girl/boy claims unchanged. New manifest claims:
  `fb-man-good-clean`, `fb-man-late-only-timing`, `fb-man-knee-only-legs`.
- *Unit tests* (`tests/test_feedback_math.py`, +5): same bend corrected in full view but not with the forearm at 30 %
  length (overlay still shows it off by position); a fast sweep 0.15 s late is ~0° of shape error, 0.5 s late still
  > 40°; one lost elbow frame blanks only that elbow within ±0.25 s; segment shares equal at 3× body size.

### Session 16 — evidence (2026-12-02)
- *Honest states in the browser* (`scripts/e2e/honest-states.cjs`, CI `compose` job on the containers, CI run 46740451742
  green; locally on API + external worker + web): worker stopped → the open page flips to LIMITED by itself (~14 s), the
  panel names the API's reason; a dance and an attempt uploaded now are stored, never queued or scored (no score/coach
  elements, API 503 `analysis_unavailable`, report 409); earlier real sections still shown; iPhone 13 fits → worker
  started → pages flip to READY by themselves, "Analyse now" / "Analyze Choreography" run the real pipeline on what was
  stored → API stopped → OFFLINE pill, "The studio is offline" with no library/scores, "Try again" → READY, library
  intact. Fixed from the screenshots: "isn't running.. We won't" (double full stop) — `asSentence` + unit test.
- *Full-body reference* (`fixtures/references/pexels_man_dancing_7571381.mp4`, Pexels 7571381 by Antoni Shkraba,
  Pexels License, from `eaviles/Ollin` which credits it; 720×720, 25 fps, 29.96 s): real pipeline 360/360 valid frames,
  feet visible 87 %, no `cropped_body` warning, knees/ankles measured in > 85 % of frames
  (`test_full_body_sample_measures_the_legs`). Learn Mode shows full legs on the avatar and knee instructions.
- *Attempt fixtures* (`man_good`, `man_late_0_4s`, `man_knees_bent` — rows below the hips 23.5–25 s spliced from a
  deep squat 3.75 s later, where the hips are within 2.5 % of the same place). Golden (`SCORE_DEBUG=1`): man_good 95.3,
  late 87.3 (timing 76, sequence 97.5), knees_bent → "Straighten your left knee more — about 55° straighter"
  (left_leg, 23.6–25.0 s). New manifest claims: man-late-timing/pose/sequence, fb-man-late, fb-man-knee.
- *Bug found and fixed — `align-2`*: alignment capped each side at 360 frames independently, so a 30.4 s attempt against
  a 30 s dance was thinned to half the reference's rate (sequence 45, confidence 0.75, half the moments compared). Both
  sides now share one stride (recorded in the alignment; scoring/feedback reuse it). Version bumped to `align-2`
  (stored alignments recompute). Unit test `test_a_slightly_longer_attempt_shares_the_reference_stride`.

### Visual QA — session 15 (`node scripts/e2e/visual-qa.cjs`, CI step in `smoke`)
- Landing, studio, dance, debugger, practice and attempt review at 1440×900 and iPhone 13 with the sample analysed by the
  real pipeline and one real attempt (`girl_late_0_4s`) uploaded through the UI: HTTP 200, heading visible, no horizontal
  overflow, no console errors; screenshots looked at.
- Fixed from the screenshots: library cards now show the dance's real poster frame (signed link; placeholder until analysed
  or on any error); on phones the camera set-up card was clipped at the top (now a 4:5 box with safe centring, checked by
  the script); the header brand and status pill wrapped onto two lines on phones (now one line each).
- Regression found by `practice.cjs` and fixed: since efdae71 the score card hid the whole per-section breakdown when
  sections were within 3 points; now the breakdown always shows for ≥2 scored sections, only the strongest/weakest tags
  wait for the 3-point gap, with an "about the same" note. CI had passed because its runner's section scores differed more.

### Outcome 11 — evidence (session 14, CI run 46509123099 on 4b36ac4 + the acceptance run noted in RUN_LOG)
- *Codespaces path* (CI job `devcontainer`): `@devcontainers/cli@0.90.0 up` builds `.devcontainer/` (Python 3.12 image
  + Node 22 feature + ffmpeg/EGL), runs the create hook (`scripts/setup.sh` + web build) and the start hook
  (`scripts/start.sh`, background processes survive the hook) → inside the container `scripts/wait-ready.sh` → "studio:
  ready", `scripts/smoke.sh` → SMOKE OK with real analysis (168 frames); re-running the start hook is idempotent. Locally:
  fresh clone → `scripts/setup.sh` (34 s) → `scripts/start.sh` → SMOKE OK; restart and `stop` clean.
- *`docker compose up`* (CI job `compose`): images built from `backend/Dockerfile` (model downloaded + SHA-256 verified
  in the build) and `frontend/Dockerfile`; Postgres 16 + API + separate worker + web; `up --wait` returns only when the
  worker is healthy (= studio READY). Against the containers: SMOKE OK, `practice.cjs` (fake webcam fed real footage),
  `progress.cjs`, `acceptance.cjs`; worker stopped → LIMITED "The analysis worker isn't running." → started → READY;
  `docker compose restart` keeps the user's dance.
- *Spec §34 acceptance* (`scripts/e2e/acceptance.cjs`, items 1–18 in one browser flow, ~90 s locally, 3 consecutive
  passes): real 15.97 s upload through the UI → analysed (192/192 frames) → debugger frame-steps to the API frame →
  3 suggested sections → boundary moved 5.667 → 6.167 s persists after reload → loop never passes the section end,
  0.5× measured at 0.50× real time, mirror, ‹/› step one analysed frame → real attempt (`boy_late_0_4s`) → both videos
  play in sync (max error 0.006 s, learner 0.42 s behind) → scores/confidence/coverage on screen = stored report, twice
  identical → timing note "about 0.4 s behind" → Replay stays in its window → weakest section practised with a real cut
  → history/progress/dashboard = API → UI deletes → every resource and old media link 404 → another session 404 on live
  and deleted data. Honest limits: this fixture yields one correction (the manifest guarantees only that one) and no
  "clearly weakest" section for the coach (section scores 92.4/92.5/92.4), so the script follows the score card's
  lowest section (the score card now uses the coach's 3-point gap too, so neither names a
  weakest section on near-equal scores); LIMITED is checked by the `smoke` and `compose` jobs, not in this script; desktop only.
- *Cross-origin production mode* (web built with `NEXT_PUBLIC_API_URL`, browser → API directly, as on Vercel + Railway):
  `progress.cjs` + `practice.cjs` OK locally (87 CORS preflights at the API), CI `smoke` job step.
- *Deployment configs* (`tests/test_deployment_config.py`, 7 tests): every key in `deployment/production.env.example` is
  a real setting; filled in it passes the production safety checks, unfilled it is refused; Railway configs use the
  tested Dockerfile/commands; compose runs a separate worker on Postgres with only the local-only password.
- *Bug found by the acceptance walk and fixed*: a new visitor's first studio page created **two** anonymous sessions
  (parallel first requests each called `POST /api/session`; last one won), so the first upload could land in a session
  the page then dropped. Now single-flight (`createSessionOnce`), regression test in `frontend/tests/api.test.ts`.

### Outcome 10 — browser sign-in evidence (session 13)
- *Browser* (`node scripts/e2e/supabase-signin.cjs`, CI job `smoke-production-layout` on Postgres + S3): real web app +
  API with `AUTH_MODE=supabase`, real supabase-js, against `scripts/e2e/auth_standin.py` (test-only stand-in for the
  Supabase Auth endpoints supabase-js uses; signs real HS256 tokens the API verifies). 26 checks: signed out → only the
  sign-in screen, no local session and no studio API call; bad email / wrong code → clear messages; code → signed in,
  `/api/me` = supabase; a dance added; session survives reload; a rejected access token is renewed once with the
  refresh token; second account on iPhone 13 signs in through the emailed PKCE link (URL cleaned), sees an empty
  library and gets 404 for the first account's dance; reused link → "expired"; link opened in another browser →
  explained, stays signed out; Sign out → survives reload, no token left in storage; revoked refresh token → sign-in
  screen; "Delete all my data" → signed out with a notice and the sign-in account deleted (admin lookup 404); no console
  errors, no phone overflow.
- *API* (`tests/test_supabase_auth.py`, +5): `/api/health.auth` carries only the public URL + anon key (never the
  service-role key or JWT secret), null without an anon key and in local mode; `DELETE /api/me` calls the admin API with
  the service-role key, still deletes all data when that call fails, makes no call without the key.
- *Frontend unit* (`tests/auth.test.ts`, 8): provider token used, never `/api/session`; 401 → one renewal + one retry;
  failed renewal → the 401 surfaces with no retry; signed out → no request; email validation, error mapping, URL
  cleaning, link-error wording.
- Local-mode regressions (dev layout, SQLite): `scripts/smoke.sh`, `progress.cjs`, `practice.cjs`, `teacher-mode.cjs` → OK.

### Outcome 10 exit gate — evidence ("one user cannot access another user's metadata or media; restarts do not lose or duplicate jobs")
- *Whole backend suite on PostgreSQL 16*: `TEST_DATABASE_URL=… uv run pytest` → 304 passed (fresh schema per test,
  real MediaPipe golden/progress/subject tests included); SQLite → 303 passed + 1 Postgres-only skip. Migrations match
  the models exactly on both (autogenerate diff = []), downgrade to base is clean. CI job `backend-postgres`.
- *Isolation* (`tests/test_isolation.py`): every API route with a resource id is enumerated **from the app** (25
  method/route pairs today, incl. PATCH/POST with valid bodies and the attempt upload): another user gets 404 with the
  same error body as a non-existent id, no id echoed; lists/dashboard empty; the owner's data unchanged afterwards.
  Signed media: owner link works (206 range), tampered → 403, a correctly signed token naming another user for the
  owner's object → 403, expired → 403 `media_link_expired`, dead after the dance is deleted.
- *Restarts* (`tests/test_durable_worker.py`, real `python -m app.jobs.run_worker` processes on real footage, both DBs):
  SIGKILL while tracking → job still "running", no frames saved → a second worker recovers it after the lease lapses
  → succeeded with attempts 2, one analysis job, every frame stored exactly once. SIGTERM while tracking → exits 0 in
  < 30 s, job back in the queue with its attempt refunded, project "queued", API LIMITED → next worker finishes it
  (attempts 1); per-stage durations in the worker log. 8 concurrent claimers × 40 jobs → each claimed exactly once.
- *Production layout* (locally and CI job `smoke-production-layout`): PostgreSQL + API (`WORKER_MODE=external`) +
  separate worker + web → `scripts/smoke.sh` SMOKE OK (real analysis by the worker process); worker SIGTERM → LIMITED;
  restart → READY; `/api/ops/metrics` shows the live worker. Locally on that layout the browser checks
  `progress.cjs`, `practice.cjs`, `feedback.cjs`, `choose-dancer.cjs` → all OK.
- *Supabase identity* (`tests/test_supabase_auth.py`): tokens signed with freshly generated ES256/RS256 keys served
  from a real JWKS HTTP endpoint (and the legacy HS256 secret) map one account → one private studio; keys fetched once;
  refused (401, no account created): expired, wrong audience/issuer, anon/service role, no subject, right kid but
  another key, unknown kid, `alg: none`, HS256 signed with the public key, garbage, local dev tokens. Two accounts are
  isolated. Production config requires https Supabase URL and S3 keys.
- *RLS* (`tests/test_rls.py`, PostgreSQL with Supabase-style `auth.uid()` + `authenticated` role): each account sees
  exactly its own row in all 10 user tables, strangers/no subject see nothing, internal tables nothing; the
  `authenticated` role can't write; downgrade/upgrade clean; the API (table owner) unaffected.
- *Private S3 storage* (`tests/test_storage_s3.py`, real S3 HTTP server: moto's S3 server locally and — so far — in CI,
  because the pinned MinIO image couldn't be pulled on the runner; MinIO is used automatically once it can be): same contract as local (sizes, ranged reads across chunks, temp copies, prefix delete never touches
  `p10` when deleting `p1`, unsafe keys refused, health); temp copies 0600 in a 0700 dir and removed on success and
  failure; API on S3: upload → ranged 206 identical bytes → rejected upload leaves the bucket unchanged → delete
  empties it; real MediaPipe analysis reads the source from and writes canonical/poster/thumbnails to S3.
  Production layout with S3 (Postgres + S3 + external worker + web, locally): SMOKE OK, `practice.cjs` and
  `progress.cjs` OK, no media on local disk.
- *Rate limits* (`tests/test_ratelimit.py`): sessions per IP, uploads/analyses/media links per user → 429 +
  Retry-After, refused upload leaves no row, per-user independence, spoofed X-Forwarded-For ignored unless
  `TRUSTED_PROXY_HOPS`, window reset + pruning, can be disabled.
- *Observability* (`tests/test_observability.py`): correlated request ids; no bearer/media tokens anywhere in logs
  (found and fixed: signed tokens were in request logs and uvicorn's access log); upload accepted/rejected + reason;
  ops metrics by route template with no ids; token-protected, absent in production without a token; readiness 200.

### Outcome 9 exit gate — evidence ("a learner can practice, understand results, repeat the weakest section, and see improvement history")
- *Complete report*: `GET /api/practice-sessions/{id}/report` now also returns `coach` (`app/pose/coach.py`, `coach-1`,
  pure, deterministic): headline band from the overall; sentences built only from measured fields — components ≥ 85
  "matched well", the two components that cost the most points (weight used × (100 − value)) + the most common
  correction's body part, weakest vs strongest section with both numbers (named only when ≥ 2 sections scored and they
  differ by ≥ 3), most common correction (with count), change since the previous attempt at the *same target* under the
  *same scoring version* (< 3 points = "about the same"); areas to improve, best matched pose, next step. No numbers at
  all when the score is withheld — a retry tip for the measured reason instead. 12 pure tests (`tests/test_coach.py`).
- *Practise-weakest loop*: the coach's next step is the weakest section for a full-dance attempt, the same section for a
  section attempt, a retry when withheld. The button opens the practice page with that section selected (`?section=`,
  re-applied even when Next restores the page's earlier state). After analysis the worker stores each attempt's score
  straight away, so history is complete without opening every report.
- *History / latest / best / progress*: `GET /api/progress` and `/api/projects/{id}/progress` (owner-scoped, stored
  still-valid scores only; unscored attempts counted, never drawn as 0): per dance attempts, scored, latest, best,
  sections learned (ring), per-target history with change since first/previous, what to practise next (weakest section
  of the latest full-dance attempt → lowest section score < 85 → first untried section → first not marked learned).
  Studio dashboard: totals strip + per-dance ring, latest, best, attempts, score line, "Practise …" link. Practice page:
  **Your progress** panel (full dance + every section: score line on a fixed 0–100 axis, latest, best, since first).
- *Deletion / retention*: `PATCH /api/me/preferences` (validated: `keep_until_deleted` / `30_days` / `7_days`, unknown
  fields → 422) — older attempts' videos are removed straight away and by the worker's periodic pass; scores, notes and
  landmarks stay; the attempt page says the video was removed, media → 410, re-analysis → 409 (migration 0008
  `media_removed_at`). `DELETE /api/me` deletes every dance, attempt, score, landmark, job, object and the user.
- *Real footage* (`tests/test_progress_api.py`, real MediaPipe + worker): empty dashboard has no numbers; 0.4 s-late then
  good full-dance attempts → both scored by the worker, the second's coach compares with the first (timing +27, "up on
  your last attempt"), next step = the measured weakest section (or the full dance when no section is clearly weaker); a
  real cut of that section → section attempt in the same history; progress order/latest/best/change equal the stored
  scores; marking the section learned moves the ring; another user gets 404 / an empty dashboard; retention 7 days on a
  10-day-old attempt removes only its files (score kept, 410, 409), a second pass removes nothing; delete-everything
  leaves no row or object of that user and the other user intact.
- *Browser* (`node scripts/e2e/progress.cjs`, also in CI): late then good uploads → coach panel, "+6 vs your last attempt
  (92)" from the stored scores (timing 100 vs 72.5) → **Practise …** → practice page with the target selected → real
  section cut uploaded → its coach says practise that section again → **Your progress**: 2 full-dance points, best =
  stored best, 1 section attempt → dashboard totals/latest/best equal the API → retention saved → **Delete all my data**
  → old session 401, empty library; iPhone 13 review/progress/dashboard without overflow; no console errors.

### Outcome 8 exit gate — evidence ("known fixture errors generate the correct category/body part/time and can be replayed")
- *New real wrong-limb fixtures* (`scripts/make_attempt_fixtures.py`, pixels only): `girl_left_arm_out` — 8.0–9.75 s the
  frame right of the dancer's torso (her LEFT arm) is taken from 8 s earlier, where that arm is held out with a bent
  elbow; `girl_left_arm_out_mirrored` — the same, flipped (a learner who copies as a mirror image).
- *Golden claims on real footage* (`feedback_relations` in `fixtures/fixture_manifest.json`, 13 claims, evaluated in
  `tests/test_scoring_golden.py` through the public report API): girl_good and boy_good → no corrections; wrong arm →
  "Straighten your left elbow much more — over 90° away from the dancer's" (joint_angle, left_arm, 8.0–9.75 s) and nothing else;
  mirrored → the learner's own RIGHT arm, recorded as mirroring the dancer's left, never "left"; 4 s freeze → "You held
  still here…" (missing_move) at 5.25–7.08 / 7.67–8.92 s with no angle/timing noise inside it; 0.4 s late (both refs) →
  timing +0.42 s "behind"; 1.1× → pace "about 10% faster"; blocked view 5–8 s → no corrections there, a "couldn't see
  you" note instead. Every item's replay window surrounds it; qualified reports never show "high"/red/praise; items are
  stored as `feedback_items` rows.
- *Pure rules* (`tests/test_feedback_math.py`, 19 tests): clean attempt → praise only; lower arm → one clustered "Lift your
  left arm higher"; mirror-image learner → right arm; bent elbow → "Straighten"; 28° tilt → posture; freeze → one
  held-still item; one late move located; late start → one global item; tempo direction ±20 %; untracked → grey + note;
  low confidence → no high/red/praise; suppressed/not_scored → no feedback; density cap keeps the most severe; spec
  fields + replay window; deterministic; run clustering; wording helpers (no precise-looking > 90° numbers).
- *Browser* (`node scripts/e2e/feedback.cjs`, also in CI): uploads the mirrored wrong-arm fixture → Coach notes show the
  right-elbow row (+ mirror note) → **Replay** plays the attempt 1 s around it and stops at the window end, reference follows the alignment
  (10.92 vs 10.92 s) → **Pause on it** holds the compared frame (8.92 s);
  unflipped upload → left arm (or "not judged" where untrackable), never right; iPhone 13 replay; no console errors, no overflow.

### Outcome 7 exit gate — evidence ("scores are deterministic, bounded, evidence-linked, and suppressed/qualified when data quality is inadequate")
- *Golden relationships on real footage* (`tests/test_scoring_golden.py`, 21 claims in `fixtures/fixture_manifest.json`
  → `scoring_relations`, both Mixkit references analysed by the real worker + MediaPipe, attempts are committed FFmpeg
  variants). Measured (overall · pose / timing / sequence / angles / rhythm): girl_good 97.9 (97/100/99/100/90);
  occluded 98.9 but confidence 0.72 vs 0.86 and 23 fewer moments compared; 0.4 s late 92.3 (pose 97, timing 73);
  0.9×/1.1× 84 (pose 97, timing 48/57); mirrored 92.9, compared as a mirror image; 4 s freeze 87.6 (sequence 80);
  60 %-size shifted 83.6 qualified (pose 73 — small figures measure less precisely); different dance 22.5.
  Second reference: boy_good 99.6, boy late 92.4 (timing 74, pose 99), girl's dance vs boy 26.1; rhythm honestly
  unavailable on the boy clip (no clear motion accents) and re-weighted.
- *Pure rules* (`tests/test_scoring_math.py`, 19 tests, synthetic sequences through the stored-payload path): curve
  bounded/monotonic; product weights; identical ≥ 95; size/position don't dominate; 0.5 s late hits timing ≥ 15 more than
  pose; wrong arm height lowers pose and names the left arm in every worst moment; straight elbow lowers joint angles;
  freeze lowers sequence; untracked span lowers confidence not points; mostly untracked → not scored; low confidence →
  suppressed with no numbers; qualified path; immobile reference → not scored; rhythm gated (too short / no accents) and
  re-weighted; tempo lowers rhythm; section breakdown finds the weak half; random movements stay in 0–100; deterministic
  (byte-identical report); alignment from other sequences rejected.
- *API contract* (`tests/test_report_api.py`): 409 before analysis, same 404 for foreign/missing; stored row reused
  (`cached`), summary on the attempt + list; section attempt scored on its window; moving a boundary invalidates the
  stored score; without numpy → 503 (nothing estimated); delete removes the stored score.
- *Browser* (`node scripts/e2e/practice.cjs`, also in CI): score card status/overall equal the report; withheld state
  shows no numbers; "Moments to replay" seeks the attempt 1 s before the moment and plays both videos; flipped upload
  scored as a mirror image with per-section breakdown; attempt list shows the stored score; desktop + iPhone 13 without
  overflow or console errors.

### A2 exit gate — evidence ("pick the left dancer → everything follows the left dancer; re-run with the right; a crossing never switches silently")
- *Real footage* (`tests/test_subject_choice.py`, real MediaPipe on `fixtures/multi/*`, identity checked on the video's own
  pixels: girl = maroon top, boy = navy shirt, sampled under the followed torso in every checked frame):
  two dancers → status `needs_subject` with 2 candidates (left/right, boxes apart, each followable in > 80 %), private
  JPEG of the choosing frame, sections refused (409) until a choice; pick person 1 → analysed, every frame is the girl
  (0 boy frames), sections tile the 8 s, "other people ignored" warning; same pick again → 200, no new job; pick person 2
  → every frame is the boy, candidates unchanged. Swapped positions → "left" follows the boy. Girl vanishes 3–5.5 s →
  those frames invalid and labelled lost, `chosen_dancer_lost` warning, 0 boy frames. Boy drifts across and hides the
  girl → whichever person is followed, 0 frames of the other.
- *Pure rules* (`tests/test_people.py`, 9 tests): overlapping second detection = same person; boxes/overlap; torso
  histogram + distance; candidates numbered left→right; crossing keeps identity; leaving → masked, comes back after the gap;
  look-alikes overlapping → never the wrong one; no appearance → only an unambiguous single body; re-locating the choice.
- *API contract* (`tests/test_subject_api.py`): one person → 409; unknown person → 422 (nothing stored); foreign owner →
  same 404; LIMITED → choice stored + 503 (status stays `needs_subject`); READY → 202 queued, same choice → same job,
  different choice mid-job → 409.
- *Browser* (`node scripts/e2e/choose-dancer.cjs`, also in CI): real duo upload → picker with the real frame, numbered
  outlines and 3:4 crops → desktop picks left → Learn Mode "Following person 1 (left) for the whole video", 90/90 frames
  on the left; iPhone 13 → **Follow someone else** → person 2 → 85/85 frames on the right; no console errors, no overflow.
- Re-checks: Teacher Mode arm errors identical to before (girl median 2.2°/max 6.1°, boy max 27.9°); practice, learn-mode
  and smoke browser checks pass.

### Outcome 6 exit gate — evidence ("scale/translation/speed tests behave as intended while wrong-limb, late and missing-movement tests remain distinguishable")
- *Real footage* (`tests/test_alignment_api.py`, real MediaPipe on FFmpeg variants of the Mixkit clip; mean per-pair movement
  distance after alignment, good attempt ≈ 0.07, different dance ≈ 0.50):
  shifted 200 px ≈ good (+0.00); speed 0.9×/1.1× ≈ good (+0.00) with pace measured 1.105/0.909 (timing kept, equal-time
  pairing ≈ 0.21); 0.4 s late ≈ good with offset 0.42 s; zoom 0.8 and 60 % size sit at 0.21 / 0.34 of the way to a different
  dance (the pose model measures small figures less precisely — their scale-free angle error also grows 2–4×); hflipped
  video → mirrored chosen ("clear", 0.89 as recorded vs 0.17 mirrored); 4 s freeze → missing span 5.25–8.9 s; 3 s blocked
  view → masked span, costs null there (never "wrong"); section attempt aligned to its window; moving the section boundary
  invalidates the cached alignment.
- *Synthetic invariance/sensitivity* (`tests/test_alignment_math.py`, 31 tests through the stored-payload path): size,
  position, resolution, portrait, taller subject, ±25 % speed stay within +0.06 of identical; wrong arm height, wrong elbow,
  opposite sweep, 28° lean, reversed phrase are ≥ +0.12; missing movement and 1 s late movement located in time; mirror
  transform is an involution; symmetric movement keeps the preferred mode and says "ambiguous"; gates for untracked
  attempt/reference and immobile reference; frozen learner can't earn many matches; DTW band/monotonicity/known shift.
- *Debug alignment view*: `/studio/practice/{id}/alignment` (path chart with band, per-moment distance strip with
  missing/masked/timing spans, stats, sides decision, measured facts). Attempt review plays the reference along the
  alignment path by default ("Matched moves" / "Same time"). Browser check (`practice.cjs`): reference position matches
  the path within 0.25 s, every paired frame drawn, desktop + iPhone 13 without overflow or console errors.

### Outcome 5 exit gate — evidence ("a learner attempt produces real stored pose data and can be reviewed beside the reference")
- *Webcam → real stored pose*: `node scripts/e2e/practice.cjs` (also in CI) feeds Chromium's fake camera a real fixture
  video, opens the dance → **Practise this section** → Turn on camera (mirrored preview) → Record → 3-2-1 → recording with
  the reference section playing in the corner, elapsed clock → Stop → preview → Record again → Use this take. The attempt
  (WebM, no container duration → stream-copy repair) is analysed by the real worker: 65 frames, 53 valid, coverage 0.82,
  `learner-pose-1`, same model hash as the reference, linked to the section, stored unmirrored.
- *Reviewed beside the reference*: side-by-side page plays the reference section and the attempt in step (drift 0.000 s
  after 2 s of playback), measured skeletons on both, 0.5/0.75/1×, scrub, mirror; tracking stats + notes, "nothing on this
  page is a score". Desktop 1440×900 and iPhone 13: no console errors, no horizontal overflow.
- *Upload path + honest quality*: the real `girl_mirrored` variant uploaded via the file picker → analysed, cropped-legs
  note shown.  Camera permission denied → "Camera access is blocked" + upload fallback. Attempt delete from the list → 404.
- *Same pipeline, same gates* (`tests/test_practice_analysis.py`, real MediaPipe on FFmpeg variants of real footage):
  thresholds/smoothing/model identical to the reference; `girl_good` coverage within 0.08 of the reference; skeleton lands on
  the learner's pixels; view blocked 5–8 s → those frames invalid (≥ 80%) and coverage ≥ 0.15 lower; two dancers → `multiple_people`
  (still inspectable); the dance's own status/latest job untouched by attempt jobs; delete while queued removes the job.
- *API contract* (`tests/test_practice_api.py`, 13 tests): 409 before the dance is analysed; private 0600 storage, ranged
  media; LIMITED stores but never analyses (503); idempotent retry; per-dance quota; owner isolation (same 404); 5 rejection
  kinds + bad section + bad capture source leave no row/object/temp file; dance delete cascades attempts and media.

### Outcome 4 exit gate — evidence (docs/SPEC_AMENDMENTS.md A1)
- *Learn a sample section by section from the 3D avatar, desktop + mobile*: `node scripts/e2e/teacher-mode.cjs` (also in CI)
  opens both analysed Mixkit samples at 1440×900 and iPhone 13: avatar stage renders, count-in "5 6 7 8" appears, the
  section plays at 1× with captions ("Raise your right arm above shoulder level."), Side / 3/4 / Front cameras, swap to
  video-main with avatar PiP, Mark complete → Next section → Previous → undo; no console errors, no horizontal overflow.
  Play/loop/0.25–1×/mirror are the Outcome 3 controls, now driving the avatar too (`learn-mode.cjs` still passes).
- *Avatar arm matches the measured landmarks at known timestamps*: rendered bone directions (read back from the meshes)
  vs raw API world landmarks at t = 1, 3, 5.5, 8, 10.5, 12.5 s, mirror on and off. Girl sample: median 2.2°, max 6.1°
  (36 bones). Boy sample: median 3.7–5.5°, max 27.9° (one fast forearm; smoothing + depth noise). Gate: median ≤ 8°, max ≤ 30°.
  Screenshots at those timestamps are uploaded as a CI artifact (`teacher-mode-screenshots`).
- *Untracked limbs visibly marked, not animated*: both samples crop the legs → "Not tracked in this video: legs · shown
  ghosted" (or "lower legs" when a thigh is tracked in most frames, as on the CI runner); every bone in the clip's
  ghosted set reports `untracked` at every checked timestamp (rest pose, 16% opacity).
- *Unit tests of the retargeting maths*: `tests/avatar-retarget.test.ts`, `avatar-track.test.ts` (One-Euro, gap bridging
  ≤ 2 frames, rare-limb ghosting, direction interpolation, fixed lengths, lost/outside, mirror side swap),
  `avatar-cues.test.ts` (perspective wording, caption timing, 8-count, count-in).

### Outcome 3 exit gate — evidence
- *Sections cover the whole video without gap/overlap*: analysis now ends with a `segmenting` stage that suggests
  sections from stored measurements (`app/pose/segmentation.py`: motion energy, local pauses, direction reversals,
  pose transitions; DP prefers 3–7 s, 2–8 s hard limits). Pure tests cover short clip, long continuous movement, clear
  pauses (cuts land within 0.6 s of each pause), no movement, missing pose spans, sparse frames. Real-footage tests
  assert full tiling on the Mixkit clip (2 sections: 0–6.917, 6.917–14.0; boy clip 3 sections).
- *Edits persist*: `PATCH /api/projects/{id}/segments` validated server-side (`sections_gap`, `sections_overlap`,
  `sections_incomplete`, `section_too_short`, `unknown_section`, `too_many_sections` → 422, nothing changed);
  unchanged sections keep thumbnail/instruction/completion, moved ones get fresh midpoint thumbnails + instructions and
  `manual`; split / merge / regenerate tested through the API and in the browser (split → save → reload keeps 3 sections).
- *Every section loops accurately*: player acts one frame (1/24 s) before the section end via `requestVideoFrameCallback`
  (rAF fallback). Playwright at 1× on the 0–6.917 s section for 2.3 loops: max currentTime 6.903 s, 2 wraps, never
  entered the next section. Pure loop rule unit-tested.

### Outcome 2 exit gate — evidence
- *Real sample/upload → correctly aligned skeleton*: `test_sample_reference_yields_aligned_skeleton_and_features` runs the
  real worker + MediaPipe on the committed Mixkit clip: 168 frames at 12 fps, 89% coverage, `cropped_body` warning; for
  sampled valid frames the torso midline lands on the dancer's (non-green) pixels in the canonical video and a background
  point stays green; nose above shoulders above hips on every valid frame; angles in 0–180°, ankle angles null (feet hidden).
- *Inspectable landmarks/angles*: `GET /api/projects/{id}/poses` + `/studio/projects/{id}/debug` (video + skeleton with IDs,
  frame stepping, per-frame confidence/angles/normalized pose/travel/energy/excluded joints, versions). Screenshots reviewed
  at 1440×900 and iPhone 13; no console errors, no horizontal overflow.
- *Low-quality and multi-person clips fail honestly* (real footage, FFmpeg variants generated in the test):
  two dancers side by side → `multiple_people`; dancer hidden for 10 of 14 s → `low_coverage` ("trackable in N%");
  empty scene → `no_dancer_detected`. Failed jobs are non-retryable; frames stay inspectable.
- *Real progress and recovery*: worker heartbeats stage + fraction; lapsed lease → requeue, 3rd interruption → failed/retryable;
  project stuck "processing" without a job → repaired; delete during a job → job stops, no stored objects remain; idempotent
  re-requests return the active job. `scripts/smoke.sh` on a READY server analyses the sample through the web proxy.

### Outcome 1 exit gate — evidence
- *Valid media persists privately*: `test_valid_upload_persists_privately` (object stored 0600, bytes identical, no keys/paths in responses), MP4/MOV/WebM accepted; signed media URLs with range support (`test_media.py`); 85 MB upload through the Next proxy → 201 in 0.3 s (manual).
- *All rejection fixtures leave no residue*: `test_rejections_leave_no_residue` × 11 (txt, wrong/no extension, corrupt bytes, truncated file, audio-only, image-in-mp4, empty, 64×64, 0.4 s, 25 s over a 20 s limit) + oversize-while-streaming, declared Content-Length over limit, missing file, two files, unauthenticated, FFprobe timeout, DB failure mid-persist — each asserts no project/reference/job row, no stored object, no temp file.
- *Refresh preserves project/job state*: `test_list_get_refresh_and_delete_cascade` reads the project + intake job from a fresh app instance; Playwright flow reloads `/studio` and the library shows the uploads.

## What exists today

- **Durable infrastructure (Outcome 10)**: `AUTH_MODE=supabase` (JWKS-verified access tokens), RLS on PostgreSQL,
  `STORAGE_PROVIDER=s3|supabase` private object storage (migration 0010); PostgreSQL support (`DATABASE_URL=postgresql://…`, psycopg 3);
  dedicated analysis workers (`scripts/worker.sh`, API `WORKER_MODE=external`) claiming with `FOR UPDATE SKIP LOCKED`,
  lease renewal, presence rows, graceful hand-back on SIGTERM; DB-backed rate limits (429 + Retry-After); structured
  logs without tokens, per-stage job timings, `GET /api/ops/metrics`, `GET /api/health/ready`. Migration 0009.

- **Report, repeat, progress (Outcome 9)**: the attempt page adds an **AI coach** card under the score (headline,
  measured sentences, "+N vs your last attempt", strongest/weakest section, areas to improve, **Practise weakest
  section**, replay most common correction / best pose). `/studio` shows totals, a progress ring + latest/best/attempts
  + score line per dance and a "Practise …" link; the practice page has **Your progress** (full dance + each section).
  **Your data** on `/studio`: keep attempt videos until deleted / 30 days / 7 days, and **Delete all my data**.

- **Feedback (Outcome 8)**: `feedback-1` (`app/pose/feedback.py`) inside the report (`report.feedback`) + `feedback_items`
  rows: clustered, timestamped corrections (joint angle, posture/tilt, timing, pace, missed move) with measured delta,
  severity, evidence, section and a replay window on both videos; up to 2 measured positives; "couldn't see you" notes for
  untracked spans; per-section summary; most common correction; a per-moment body-part overlay (good / moderate / off /
  unmeasured). Sides are named in the learner's own body terms (swapped when compared as a mirror image). Attempt page:
  **Coach notes** (Replay / Pause on it, section chips, mirror note, not-judged moments) and the learner skeleton drawn in
  feedback colours with a legend (toggle **Feedback colours**).

- **Scoring (Outcome 7)**: `GET /api/practice-sessions/{id}/report` → versioned report (`score-1` on `align-1`): overall
  0–100 + pose / timing / sequence / joint angles / rhythm (experimental, gated), the weights actually used, coverage
  (reference + learner tracking, compared moments, visible joints, alignment confidence, warp, confidence), measured
  evidence per component, body parts, worst/best moments (with times on both videos), per-section breakdown for
  full-dance attempts, warnings, and status `scored` / `qualified` / `suppressed` / `not_scored`. Stored in
  `performance_scores`; attempt responses carry a `score` summary. The attempt page shows the score card above the
  timing facts; moments replay in the side-by-side player.

- **Choose the dancer (A2)**: up to 4 real detections per frame; overlapping duplicates merged. When several people are
  visible for more than 20 % of a reference or attempt, analysis stops at **"Who should we follow?"**: the clearest real
  frame with each person outlined and numbered, a 3:4 crop of each, where they are and how much of the video they're in.
  Tap one → the real analysis re-runs following only that person (position + torso-colour identity); frames where they're
  lost or can't be told apart are masked and labelled ("Lost the dancer you chose here" on the avatar), never filled with
  someone else. The dance/attempt page shows whom it follows and offers **Follow someone else**. API:
  `POST /api/projects/{id}/subject`, `POST /api/practice-sessions/{id}/subject`, media kind `people`; `subject` on
  reference/attempt responses; per-frame `subject` status in poses. Migration 0007.

- **Alignment (Outcome 6)**: `GET /api/practice-sessions/{id}/alignment` aligns an analysed attempt to its reference window
  (`app/pose/alignment.py`, `align-1`): hip-centred torso-scaled shape + a global limb-ratio body-size factor; per pair a
  translation + bounded (±15 %) scale fit; cost = position (depth ×0.3, worst-3-joint focus) + joint angles + lean + motion
  direction; unmeasured pairs are masked. Learner compared as recorded and mirrored, switch only when ≥ 10 % better,
  decision stored. Two-pass bounded DTW (±max(2 s, 35 % of the window)), warp penalty, free lead-in/tail on the learner,
  every reference frame matched, collapse so a learner frame is credited once. Original timestamps kept: offset, robust
  pace (Theil–Sen), local deviation, "recording ended early". Accounting: masked vs missing spans. Cached on the attempt
  until either analysis or the section window changes; needs only numpy (works in LIMITED from stored frames).
  Measurements only — `scored: false` until Outcome 7.

- **Practice (Outcome 5)**: from a section card (**Practise this section**) or the dance page (**Practise & review attempts**)
  → `/studio/projects/{id}/practice`: pick Full dance or a section; **Record with camera** (setup tips, permission handling,
  mirrored preview saved unmirrored, framing guide, 3-2-1, REC clock with auto-stop at target + 3 s, muted reference guide in
  the corner, stop → preview → record again / use this take) or **Upload a video** (preview, "this video is mirrored").
  Real byte-progress upload with safe retry. `/studio/practice/{id}`: live analysis progress, honest failures with
  re-record, LIMITED "stored, not analysed", and once measured: reference + attempt side by side in step with skeletons,
  tracking stats and notes; attempts list with delete. API: `POST/GET /api/projects/{id}/practice-sessions`,
  `GET/DELETE /api/practice-sessions/{id}`, `POST …/analysis`, `GET …/poses`, `GET …/media/{source|canonical|poster}`.
  No comparison or scoring yet (`scored: false`).

- **Teacher Mode — 3D AI avatar (Outcome 4)**: an analysed dance opens on a studio stage where an original procedural
  mannequin performs the dancer's measured movement (MediaPipe world landmarks, One-Euro smoothed, fixed bone lengths).
  It follows the section player (loop, 0.25–1×, mirror by default), with the real video picture-in-picture (swap with
  **Video ⤢ / Avatar ⤢**), Front / 3/4 / Side cameras plus drag-to-orbit, a coach bar with always-on captions, an even
  8-count, a **Voice** toggle (Web Speech) and a "5, 6, 7, 8" count-in. Untracked limbs are ghosted and labelled;
  unmeasured moments show "Tracking lost here". Without WebGL it says so and keeps the 2-D skeleton on the video.

- **Learn Mode + teachable sections (Outcome 3)**: an analysed dance opens on a section player — large canonical video
  (mirrored by default), Play/Restart/±1 analysed frame, 0.25/0.5/0.75/1× speed, Loop, Mirror, Skeleton toggles; a
  timeline of section chips with midpoint thumbnails and a playhead; **Edit sections** mode with draggable (and
  keyboard ← → / Shift) boundary handles, Split at playhead, Merge with next, Reset to automatic, Save/Cancel. The side
  card shows the section, an **experimental** instruction worded only from measured facts (arm above shoulder, travel,
  knee bend only when legs were tracked, elbow bend, lean, relative pace), which swaps sides between mirror and direct
  view, per-section tracked-frame coverage, "not tracked here" limbs, Mark complete, Previous/Next.
  API: `GET/PATCH /api/projects/{id}/segments`, `PATCH /segments/{sid}` (title/completed), `POST /segments/regenerate`.

- **Reference analysis (Outcome 2)**: **Analyze Choreography** (or picking a sample) queues a durable job. The in-process
  worker makes a 24 fps H.264 canonical copy + poster, runs MediaPipe Pose Landmarker (VIDEO mode, 12 fps, up to 2 people),
  follows one dancer, smooths (One-Euro), normalizes (aspect-corrected, hip root, median torso scale), measures joint angles,
  travel, speed/energy, lean/tilts, an experimental yaw and a labelled centre-of-mass estimate, then applies quality gates.
  The dance page shows live stage/progress (survives refresh), the tracked skeleton over the canonical video, coverage and
  joint confidence ("not a dance score"), and actionable failures. `/studio/projects/{id}/debug` is the developer debugger.

- **Reference intake (Outcome 1)**: `POST /api/projects` streams multipart to a temp file (byte limit enforced while
  streaming, extension rejected as soon as part headers arrive), FFprobe validates (timeout, argv only), then the source
  is stored privately and project + reference + intake-job rows commit atomically; any failure deletes the prefix.
  Idempotency-Key replays return the same project. `GET/DELETE /api/projects[/{id}]` (owner-scoped, same 404 for
  missing and foreign), `GET /api/projects/{id}/media/source` → 15-min signed URL → `GET /api/media/{token}` with HTTP
  ranges + `private, no-store`. `POST /api/projects/{id}/analysis` returns 503 `analysis_unavailable` (backend-enforced
  LIMITED). `GET /api/samples` + `POST /api/projects/sample` add a committed Mixkit clip through the same checks.
- **Studio UI**: drag-drop/choose, local preview with length/dimensions/size, remove/reselect, optional title, real
  byte-progress upload (XHR) with one 401 refresh, safe manual retry (same idempotency key), actionable errors, URL-import
  placeholder marked unsupported, privacy note; library cards with delete-confirm; dance page with private playback,
  metadata, warnings, disabled **Analyze Choreography** with the reason; `/studio?demo=1` sample picker.
- **Fixtures**: `fixtures/references/` — two Mixkit clips (1280×720, 14 s / 16 s, no audio), provenance + SHA-256 in
  `fixtures/fixture_manifest.json`, attribution in `fixtures/LICENSES.md`.

- **Backend** (`backend/`, Python 3.12, FastAPI): typed settings with production guardrails; SQLAlchemy models for all
  spec §10 tables + Alembic migration `0001`; signed expiring local sessions (`POST /api/session`, `GET /api/me`);
  private local object storage (atomic, 0600, traversal/symlink-safe); `GET /api/health` capability report;
  JSON logs with request IDs; consistent error envelope; OpenAPI at `/api/docs`.
- **Frontend** (`frontend/`, Next.js 16, strict TS, Tailwind v4): landing page in the dark-studio / electric-lime design,
  `/studio` shell with a live system check, persistent READY / LIMITED / OFFLINE pill (desktop + mobile), typed fetch
  layer with a single 401 → new session → retry.
- **Scripts**: `setup.sh`, `dev.sh`, `smoke.sh`, `download_model.sh` (SHA-256 pinned, official URL then GitHub mirrors).
- **CI** (`.github/workflows/ci.yml`): backend ruff + mypy strict + pytest (incl. real model load) + pose smoke;
  frontend eslint + tsc + vitest + build; end-to-end boot smoke.

## Verified claims — session 11 (2026-11-29 pm)

- Backend lint/format/mypy clean; full pytest — see RUN_LOG. Frontend lint/typecheck/build clean; vitest 120 passed.
- Built web + API (READY): `progress.cjs` → PROGRESS CHECK OK; regression `feedback.cjs`, `practice.cjs`,
  `choose-dancer.cjs`, `teacher-mode.cjs` → OK; `smoke.sh` → SMOKE OK. Coach / progress / dashboard screenshots
  reviewed (desktop + iPhone 13).

## Verified claims — session 10 (2026-11-29 early)

- Backend lint/format/mypy clean; full pytest — see RUN_LOG. Frontend lint/typecheck/build clean; vitest 110 passed.
- Built web + API (READY): `feedback.cjs` → FEEDBACK CHECK OK; `practice.cjs` → PRACTICE CHECK OK; `smoke.sh` → SMOKE OK.
  Coach-notes screenshots reviewed (desktop + iPhone 13).

## Verified claims — session 9 (2026-11-28 pm)

- `cd backend && uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest` → see RUN_LOG.
- `cd frontend && npm run lint && npm run typecheck && npm test && npm run build` → clean; 101 passed.
- Built web + API (READY): `scripts/smoke.sh` → SMOKE OK; `practice.cjs` (incl. score card) → PRACTICE CHECK OK;
  `teacher-mode.cjs`, `choose-dancer.cjs`, `learn-mode.cjs` → OK. Score card screenshots reviewed (desktop + iPhone 13).

## Verified claims — session 8 (2026-11-28 early)

- `cd backend && uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest` → see RUN_LOG.
- `cd frontend && npm run lint && npm run typecheck && npm test && npm run build` → clean; 91 passed.
- Built web + API (READY): `scripts/smoke.sh` → SMOKE OK; `node scripts/e2e/choose-dancer.cjs` → CHOOSE DANCER CHECK OK;
  `teacher-mode.cjs`, `practice.cjs`, `learn-mode.cjs` → OK. Picker screenshots reviewed (desktop + iPhone 13).

## Verified claims — session 7 (2026-11-27 pm)

- `cd backend && uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest` → see RUN_LOG (full suite).
- `cd frontend && npm run lint && npm run typecheck && npm test && npm run build` → clean; 86 passed.
- Built web + API (READY): `node scripts/e2e/practice.cjs` → PRACTICE CHECK OK incl. alignment checks; screenshots reviewed.

## Verified claims — session 6 (2026-11-27 am)

- `cd backend && uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest` → clean; 184 passed.
- `cd frontend && npm run lint && npm run typecheck && npm test && npm run build` → clean; 76 passed.
- Built web + API (READY): `scripts/smoke.sh` → SMOKE OK; `node scripts/e2e/practice.cjs` → PRACTICE CHECK OK;
  `teacher-mode.cjs` → OK (girl median 2.2°, boy max 27.9°); `learn-mode.cjs` → OK. Screenshots reviewed (desktop + iPhone 13).
- CI run 45898502567 (0f00636) → green, incl. the Practice browser check on the runner.

## Verified claims — session 5 (2026-11-26 pm)

- `cd frontend && npm run lint && npm run typecheck && npm test && npm run build` → clean; 67 passed.
- Backend unchanged this session; `cd backend && uv run pytest -q` at session start → all passed (Outcome 3 gate re-check).
- `scripts/smoke.sh` on built web + API (READY) → SMOKE OK.
- `node scripts/e2e/teacher-mode.cjs` → TEACHER MODE CHECK OK (numbers above); `node scripts/e2e/learn-mode.cjs` → loop max
  6.877 s < 6.917 s, edits persist, no errors/overflow. Screenshots of desktop, mobile, all three camera views, PiP reviewed.

## Verified claims — session 4 (2026-11-26 am)

- `cd backend && uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest` → clean; 169 passed.
- `cd frontend && npm run lint && npm run typecheck && npm test && npm run build` → clean; 50 passed.
- `scripts/smoke.sh` on built web + API (READY) → SMOKE OK incl. sections: full coverage, thumbnail, edit, 422 on a bad edit, regenerate.
- `node scripts/e2e/learn-mode.cjs` (Playwright, 1440×900 + iPhone 13): loop accuracy above, mirror swaps instruction
  sides, split+save persists across reload, mark complete, no console errors, no horizontal overflow. Screenshots reviewed.

## Verified claims — session 3 (2026-11-25 pm)

- `cd backend && uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest` → clean; 133 passed
  (13 pure-math, 8 end-to-end on real footage, ~42 s total).
- `cd frontend && npm run lint && npm run typecheck && npm test && npm run build` → clean; 33 passed.
- `scripts/smoke.sh` against built web + API (READY) → sample analysed through the proxy: 168 frames, 149 valid, coverage 0.887.
- API boots without the vision extra (LIMITED) — checked by import with numpy/mediapipe blocked; CI smoke now runs both modes.
- Playwright desktop + iPhone 13: sample → live progress → skeleton overlay → debugger; two-dancer upload → honest failure.

## Verified claims — session 2 (2026-11-25)

- `cd backend && uv run pytest` → 111 passed; ruff check/format + mypy strict clean.
- `cd frontend && npm test` → 24 passed; lint, typecheck, build clean.
- `scripts/smoke.sh` against built web + API → SMOKE OK (now also: sample intake via proxy, ranged media 206, delete → media 404).
- Playwright (1440×900 and iPhone 13): sample picker → dance page with playing video (readyState 4); file select →
  preview + metadata → upload → dance page; library after reload. No console errors, no horizontal overflow.

## Verified claims — session 1 (2026-11-24)

- Backend: `uv run pytest` → 35 passed (one test loads the real pose model and runs a MediaPipe inference);
  `ruff check`, `ruff format --check`, `mypy` (strict) clean.
- Frontend: `npm test` → 12 passed; `npm run lint`, `npm run typecheck`, `npm run build` clean.
- Fresh `git clone` + `scripts/setup.sh` + `scripts/dev.sh` + `scripts/smoke.sh` → SMOKE OK.
- Playwright screenshots (1440×900 and iPhone 13) of `/` and `/studio`: no horizontal overflow; OFFLINE state renders
  with retry when the API is stopped.
- Server reports **LIMITED** (honestly): model verified + runtime installed, but the analysis pipeline isn't built yet.

## Known gaps / unverified

- Sign-in (supabase mode): tested against a local stand-in of the Supabase Auth API, not hosted Supabase or the GoTrue
  binary. Hosted Supabase's default magic-link email contains only the link; the code appears once `{{ .Token }}` is
  added to the email templates (to go in deployment/RUNBOOK.md). Local dev (the owner's test path) uses anonymous
  local sessions and never shows a sign-in screen.

- Practice: not yet tried with a human on a real laptop webcam or phone camera (Safari records MP4 — code path exists,
  untested). Upload goes through the Next proxy (buffers in memory, see below).
- Alignment: cost coefficients are calibrated on one reference clip (cropped at the hips) + its variants; smaller figures
  read as more different because the pose model measures them less precisely. A section attempt is expected to start with
  the section (the band is anchored at the recording's start). Re-check with more fixtures at Outcome 7.
- A2: people are told apart by torso colour; two people dressed alike who also overlap are masked rather than
  separated. Candidates come from one frame (the clearest with everyone apart) — someone who only appears at other
  times isn't offered. Picking re-runs MediaPipe (~10 s for a short clip) instead of reusing cached detections.
  Re-choosing a reference regenerates its automatic sections (manual section edits are lost). Practice-attempt picker
  is API-tested and browser-checked (session 19, desktop + iPhone 13).
- Torso scale measured 0.48× (not 0.6×) on the 60%-scaled variant (hips on the frame edge) — handled in alignment by the
  limb-ratio body-size factor and per-pair scale fit.

- Avatar: spoken audio not verified by a human ear yet (headless Chromium exposes speechSynthesis but has no speakers);
  real-device GPU frame rate not measured (headless SwiftShader software GL renders ~37 fps). Avatar stays hip-centred
  (no floor travel). Torso twist comes from the shoulder line only. Skinned v2 avatar not started (optional per A1).
- Section instructions use 2-D image-plane angles (foreshortening can under-read elbow angles, e.g. "about 20°") and assume
  the dancer faces the camera; labelled experimental. Boundary tuning is checked on 2 real clips + synthetic sequences.
- While editing, chips whose boundaries moved show no thumbnail until saved (server regenerates them).

- Feedback (`feedback-2`): joint angles are not judged where a limb segment points at the camera (picture length
  < 50 % of its full length), within 0.25 s of that angle being lost, or when the learner's angle is within the
  reference's range over ±0.25 s. On the clips so far that leaves arm angles judged on ~62–74 % of measured frames
  (legs ~95 % on the full-body clip); the overlay still colours those moments from joint positions, but no arm-shape
  *sentence* is given there. A held arm shape that is only wrong while pointing at the camera is not named. Scoring's
  joint-angle component (`score-1`) still uses every measured angle.
- Feedback: thresholds (20°/35° angles, 12°/25° tilt, 0.2 s/0.3 s timing, 6 % pace) calibrated on 3 references (two crop
  the legs; the full-body clip gave the first real knee note, session 16) + variants; not rated by a human teacher. Tilt is judged
  in the picture plane only (no forward/back). The wrong-arm fixture is a pixel splice; splices at 4–5.75 s lost body tracking on the
  CI runner (not locally), so it moved to 8–9.75 s, where the original is tracked in every frame. On the CI
  runner the unflipped splice is still untracked ("not judged"), the flipped one is named correctly. Angle/tilt
  differences within 0.5 s of an untracked span are ignored (a clean re-encode produced false elbow runs there on CI).
- Scoring: half-credit errors and gates calibrated on 3 references (two crop the legs) + their FFmpeg variants;
  wrong-limb fixtures are pixel splices; no human-rated attempts. Rhythm uses body-motion envelopes only (no
  audio) and is labelled experimental. A camera attempt whose recording doesn't line up with the section start can
  honestly be suppressed (seen with the looping fake camera).
- Smoothing parameters and gate thresholds (55%/85% coverage, 20% multi-person, 0.5 visibility) are spec defaults checked
  on 2 clips + variants only; recalibrate with more fixtures (Outcome 7).
- Joint angles are 2-D (image plane); world landmarks are stored but not yet used. Yaw is experimental and labelled so.
- Outcome 10 not yet checked against a real Supabase project (none exists; owner supplies no accounts): auth is tested
  with real JWKS-signed tokens, RLS with a Supabase-style `auth.uid()` on Postgres 16, storage on moto's S3 server
  (MinIO images can no longer be pulled from Docker Hub or quay.io on the runner).
- Outcome 11: nothing deployed (Vercel/Railway/Supabase need the owner's accounts; RUNBOOK is ~30 min of configuration).
  The Codespace itself hasn't been opened in the owner's account; CI builds and runs the identical dev container.
  Container builds couldn't be run in the build sandbox (every registry blocked) — CI is the only place they're built.
- After a worker *crash* the API may say READY for up to 30 s (the dead worker's presence row ages out); jobs queued in
  that window wait for the next worker. Rate-limit and metrics counters are per database / per process respectively.
- Next's proxy buffers upload bodies in memory (limit raised to MAX_UPLOAD_MB+1). Fine for one user in dev/Codespaces/
  compose; production sends uploads straight to the API (cross-origin, `NEXT_PUBLIC_API_URL`; tested in CI).

- Originals in codecs browsers can't play (e.g. HEVC .mov) play from the canonical copy once analysed; before analysis they show a message.
- SQLite returns naive timestamps (UTC by convention); Postgres keeps tz.
- Report/progress: the coach is rule-based wording over measured fields (no language model); the "about the same"
  band (3 points) comes from the golden fixtures' noise, not from human-rated attempts. On the sample's good attempt no
  section is clearly weaker, so the browser check exercises the weakest-section link only when this machine's
  measurements produce one (the API test and unit tests cover both branches). Retention runs on preference change and in
  the worker's 30 s maintenance pass; reference dances are kept until deleted (no auto-expiry).
- Next (cacheComponents) keeps earlier pages mounted but hidden. Audited with `navigation.cjs` (library, dance,
  practice, review; delete + Back/Forward; `?section=`): every page shows the API's current state. On Back to a
  deleted attempt the kept page briefly re-requests its sub-resources (clean 404s) before showing "isn't here".
  Not covered by the audit: the debugger and alignment pages (read-only views of one resource), the sign-in screen.

## Owner action needed
_None. The owner only tests. Sessions source every asset themselves (see `docs/SOURCING.md`)._

## How Bhargav can test right now

**Two clicks:** open https://codespaces.new/rbhargav0104/ai-dance-teacher?quickstart=1 → **Create codespace** → wait for
the first build (a few minutes) → the app opens on port 3000. Full walkthrough, plus test videos you can upload instead of
dancing: [`docs/TESTING.md`](docs/TESTING.md). With Docker on your own machine: `docker compose up --build` →
http://localhost:3000.

Evidence without running anything: repo **Actions** tab → latest **CI** run → artifacts **compose-screenshots**
(`compose-acceptance/`, `compose-practice/`, `compose-progress/`) and **teacher-mode-screenshots**.
