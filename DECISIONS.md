# Decisions

Append new entries at the bottom. Format: date — decision — reason.

- 2026-11-24 — Build runs as scheduled autonomous sessions (twice daily, Nov 24–Dec 4) that push directly to `main`. — Owner's request; the repo is the only state shared between sessions.
- 2026-11-24 — `docs/MASTER_PROMPT.md` is the authoritative spec. — Owner-provided.
- 2026-11-24 — ~~Real end-to-end fixtures come from the owner.~~ Superseded below.
- 2026-11-24 — Owner only tests; sessions source everything. Pose model from GitHub mirrors with SHA-256 pinning; reference clips from openly licensed stock footage committed in public GitHub repos; learner attempts generated from real footage with FFmpeg transforms. — Owner's instruction. See `docs/SOURCING.md`.
- 2026-11-24 — Owner testing via GitHub Codespaces devcontainer + `docker compose`, and CI on GitHub Actions, instead of a Vercel/Railway/Supabase deployment. — No third-party accounts available; GitHub is already connected. Deployment configs still prepared.
- 2026-11-24 — Browser calls the API same-origin (`/api/*`) and Next.js rewrites to `API_INTERNAL_URL`. — One forwarded port in Codespaces, no CORS in dev. Large uploads may need a direct API URL (`NEXT_PUBLIC_API_URL`) because proxied bodies are size-limited; revisit in Outcome 1.
- 2026-11-24 — `/api/health` reports LIMITED until the analysis pipeline is actually implemented, even with a verified model. — Spec §3.4/§25: never advertise capability that doesn't exist.
- 2026-11-24 — Local sessions: itsdangerous-signed, salted, expiring bearer tokens bound to a `users` row; refused (503/404) in any non-local auth mode. — Dev/demo only per spec §23; Supabase JWT in Outcome 10.
- 2026-11-24 — Python deps via `uv` (lockfile committed); MediaPipe/OpenCV/NumPy/SciPy in the `vision` extra. — Lets the API boot in LIMITED mode without the vision stack, and keeps installs reproducible.
- 2026-11-24 — Next.js 16 + Tailwind v4 + vitest; fonts self-hosted via npm (`geist`, `@fontsource-variable/unbounded`). — No build-time Google Fonts fetch (blocked in sandboxes, flaky in CI).
- 2026-11-24 — MediaPipe 1.2.x needs `libegl1 libgles2 libgl1` on Linux even for CPU inference. — Found via CI failure; added to CI and README, to be baked into the Docker image.
- 2026-11-25 — Upload creates a completed `reference_intake` job record (stage `inspecting`); analysis jobs are created only by `POST /api/projects/{id}/analysis`, which returns 503 until the pipeline exists. — Satisfies "job record" honestly without a queued job that no worker would ever pick up (spec 24: no stuck jobs).
- 2026-11-25 — Custom streaming multipart parser (python-multipart callbacks) instead of FastAPI `UploadFile`. — Enforce the byte limit and extension while streaming; nothing buffered in memory; no temp file survives a rejection.
- 2026-11-25 — Source objects written first under a fresh `users/<uid>/projects/<pid>/` prefix, then DB rows in one transaction; failure → rollback + delete prefix. Delete = DB cascade then prefix delete. — No-residue invariant with a single, testable cleanup unit.
- 2026-11-25 — Media playback via 15-minute itsdangerous-signed, owner-bound tokens (`/api/media/{token}`) with range support; foreign/missing projects both return 404 `project_not_found`. — `<video>` can't send bearer headers; never confirm other users' IDs exist.
- 2026-11-25 — Next.js `experimental.proxyClientMaxBodySize` = MAX_UPLOAD_MB+1 MB. — Default 10 MB silently truncated proxied uploads. Revisit for production (direct-to-API or signed storage uploads).
- 2026-11-25 — Committed samples (`fixtures/references/`) are offered via `POST /api/projects/sample`, using the identical validation + storage path and flagged `is_demo`. — Spec Journey A/"sample" without any shortcut path; the real-pipeline demo comes with Outcome 2.
- 2026-11-25 — Development analysis worker = in-process thread started by the API lifespan (`WORKER_MODE=thread`); tests use `manual`, `off` forces LIMITED. Claims are conditional UPDATEs (`WHERE status='queued'`), heartbeat lease 90 s, recovery requeues up to `JOB_MAX_ATTEMPTS`=3 then fails retryable. — Spec 24 allows one worker with SQLite; claim semantics already safe for multiple processes; `SKIP LOCKED` comes with Postgres in Outcome 10.
- 2026-11-25 — READY requires a cached real model *load + inference* self-test, FFmpeg/FFprobe and a live worker, not just a verified file. — CI showed a verified model can still fail to load (libEGL); spec 3.4.
- 2026-11-25 — Frames decoded by FFmpeg (`fps=12` rawvideo pipe) from the 24 fps canonical copy, timestamps `i/12`, canonical frame `round(t·24)`. MediaPipe asked for 2 poses so a second person is detected, not ignored. — Deterministic timeline for feedback seeking; spec 11 multi-person gate.
- 2026-11-25 — Dancer selection: start on the largest body, then nearest hip midpoint; a detection > 0.2 (image-normalized) away is treated as someone else (frame left empty), re-acquire after 1 s missing. — "Do not silently switch identities."
- 2026-11-25 — Frame valid = shoulders + hips reliable (min(visibility, presence) ≥ 0.5) and ≥ 8 of 12 major joints. One-Euro (min_cutoff 1.7, beta 0.3) chosen over EMA/Savitzky-Golay (test compares jitter + lag); only gaps ≤ 2 frames bridged, flagged `interpolated`, never counted as measured/valid. — Spec 12; keeps cropped arm-heavy clips analysable while masking legs.
- 2026-11-25 — `low_tracking_confidence` warning uses the confidence of joints actually measured; out-of-frame joints are reported as `cropped_body`/excluded instead. — Otherwise every thighs-up clip would be mislabelled noisy.
- 2026-11-25 — Quality-gate failures still persist frames + quality report (project `failed`, job non-retryable) so the debugger can show why. — Spec 22 "every processed video" + honest failure.
- 2026-11-25 — Picking a sample auto-queues real analysis when READY (same queue/pipeline as uploads; labelled sample). — Spec Journey A demo via the real pipeline, no preprocessed shortcut.
- 2026-11-25 — Vision imports are lazy (worker imports the pipeline at job time) so the API still boots LIMITED without numpy/MediaPipe; CI smoke checks both. — Spec 25 LIMITED must stay usable.
- 2026-11-25 — **Owner decision: a full 3D AI avatar teaches the dance, with spoken cues** (chose 3D over a 2D coach, and voice over text-only). Overrides spec §5's exclusion of 3D avatars; becomes the centrepiece of Outcome 4. v1 = original procedural three.js mannequin driven by measured MediaPipe world landmarks (no licensing, no account); untracked limbs ghosted in rest pose, never inferred; cues from measured features via Web Speech API. Details and exit gate: docs/SPEC_AMENDMENTS.md A1. — Owner's product call; honesty rules of spec §3 unchanged.
- 2026-11-26 — Segmentation = per-frame cut cost (0.65·normalised smoothed energy − pause/reversal/transition bonuses, 0.6 in tracking gaps) + DP with length penalty (prefer 3–7 s, ~5 s; hard 2–8 s; clips ≤ 7 s stay one section). Boundaries snap to analysed frames; manual edits snap to the 24 fps grid, min 0.5 s, max 40 sections. — Spec 14: deterministic, suggestion-only, full coverage.
- 2026-11-26 — Section edits are a whole-list PATCH validated server-side; sections whose id + boundaries are unchanged keep thumbnail/instruction/completion, moved ones are regenerated and marked `manual`; regenerate clears completion. — Spec 14 "update thumbnails/instructions and preserve ordering/coverage".
- 2026-11-26 — Instructions are stored for two perspectives: mirror (default; learner uses the dancer's own side) and direct (sides swapped, as when following an unflipped screen). Legs are only described when knee angles were reliable in ≥ 50% of the section's valid frames. — Spec 15 "identify direction from the learner's selected mirror perspective"; never invent untracked limbs.
- 2026-11-26 — Section maths lives behind lazy imports (numpy is the vision extra); listing/renaming sections works in LIMITED, recomputing returns 503. — Spec 25.
- 2026-11-26 — Learn Mode loop acts one canonical frame (1/24 s) before the section end using requestVideoFrameCallback (rAF fallback), default speed 0.5×, mirror on. — Exit gate "looped accurately" without showing the next section.
- 2026-11-26 — Avatar stack: `three@0.187.0` + `@react-three/fiber@9.8.2` + `@react-three/drei@10.7.9`, loaded with `next/dynamic` (client only) so three.js never enters SSR or the studio bundle. The `<video>` element stays the single clock; the stage samples the track at `video.currentTime` every rendered frame. — Spec A1 technical direction; one time source keeps avatar, PiP video, loop and captions in sync.
- 2026-11-26 — Client-side One-Euro on world landmarks uses the backend parameters (min_cutoff 1.7, beta 0.3); gaps ≤ 2 analysed frames bridged (drawn at 50% opacity); a bone needing an unreliable landmark is held at its rest direction (16% ghost). Between analysed frames directions are nlerped and re-chained with fixed per-clip median lengths. Next to an invalid frame the stage shows "Tracking lost here" with the rest pose — never the last known pose. — A1 honesty rules.
- 2026-11-26 — Bones tracked in < 50% of a clip's valid frames are ghosted for the **whole** clip (labelled "Not tracked in this video: legs · shown ghosted"), even where MediaPipe briefly reports them. — Found on the boy sample: sporadic edge-of-frame thigh detections animated limbs that the label called untracked. Consistency with the label wins; arms/torso unaffected.
- 2026-11-26 — Avatar is hip-centred (no floor travel yet); root travel from `data.travel` can be added later. — World landmarks are hip-origin; travel is in image units and needs its own scaling. Recorded as a known gap.
- 2026-11-26 — Coach cues = the section's measured facts in the viewing perspective, spread evenly over the section; captions always on, Web Speech voice optional (default on), count-in "5, 6, 7, 8" at an even-8 beat × playback speed, clamped 0.45–1.2 s. Labelled experimental and "even 8-count" (music tempo isn't measured until Outcome 7). — A1 voice + captions without language-model wording.
- 2026-11-26 — Exit-gate arm check compares the *rendered* bone direction (read back from the three.js meshes) with the *raw, unsmoothed* API world landmarks at the same analysed frame: median ≤ 8°, max ≤ 30° per run. Observed: Mixkit girl median 2.2°/max 6.1°, Mixkit boy median 3.7–5.5°/max 27.9° (one fast forearm at t = 1 s, smoothing + MediaPipe depth noise). Runs in CI (`scripts/e2e/teacher-mode.cjs`, SwiftShader WebGL). — A1 verification requirement; tolerance documents smoothing rather than hiding it.
- 2026-11-26 — If the browser blocks sound when the video starts after the count-in (no longer inside the click), the video retries muted and says so. — Better than silently failing or muting everyone's music.
- 2026-11-27 — Reference and learner analysis share one module (`pipeline/common.py`: prepare → measure → frame rows → quality dict); learner frames are stored as `learner-pose-1` in `user_pose_frames` with the same model, smoothing, features and thresholds. — Spec 16 "same normalization, pose model, features and quality thresholds".
- 2026-11-27 — Attempt jobs reuse `analysis_jobs` (kind `practice_analysis`, `practice_session_id` set, `project_id` kept for cascade). Heartbeat/finish/recover update the attempt, never the dance; the dance's `latest_job` ignores attempt jobs. — One durable queue; the dance page must not flicker to "processing" when a learner records.
- 2026-11-27 — Attempts live under `users/{u}/projects/{p}/practice/{id}/`; deleting the dance deletes every attempt's media (one prefix). An attempt whose section is later edited away is kept and shown as a full-dance attempt (FK `SET NULL`). — Privacy + editable segmentation (rule 9).
- 2026-11-27 — Browser recordings: MediaRecorder WebM has no container duration, so intake stream-copies (`-c copy`, no re-encode) a `.webm` that fails only on `invalid_timing`, then re-probes. Everything else is rejected as for references. — Verified with a real Chromium MediaRecorder file (ffprobe: no duration) and an FFmpeg pipe-written WebM in tests.
- 2026-11-27 — Webcam preview is mirrored with CSS only; MediaRecorder captures the camera's own frames, so stored attempts are never flipped (`declared_mirrored=false`). Uploads can declare "this video is mirrored". Mirror *detection* is Outcome 6. — Spec 16 "mirrored selfie preview without corrupting the stored comparison orientation".
- 2026-11-27 — Recording auto-stops at the practised length + 3 s (capped by MAX_DURATION_SECONDS); the reference section plays muted (mirrored by default) in a corner while recording. Review plays the reference window and the attempt side by side from their starts, learner video leads, reference re-seeked when drift > 80 ms. This is time lined-up playback, explicitly not alignment. — Outcome 5 "synchronized dual video"; DTW alignment is Outcome 6.
- 2026-11-27 — Attempt fixtures are 640x360 FFmpeg variants of the committed Mixkit clips (9 files, 3.1 MB), regenerated by `scripts/make_attempt_fixtures.py`; expected relationships recorded per variant in the manifest for Outcome 7 calibration. — docs/SOURCING.md; small enough to commit, real footage only.
- 2026-11-27 — Finding for Outcome 6: the 60%-scaled variant measures a torso scale 0.48× (not 0.6×) of the full-frame copy, because hips on the frame's bottom edge are placed differently by MediaPipe. Normalization should not rely on the hip line alone. — Measured in `test_practice_analysis.py`.
- 2026-11-27 — `girl_occluded` fixture blocks the whole view 5–8 s instead of a band over the hips: with the band, the CI
  runner's MediaPipe saw two partial "people" (>20% of frames) and the clip failed `multiple_people`. Kept as a known gate
  weakness (second detections overlapping the main dancer should not count as another person) for Outcome 7.
- 2026-11-27 — Owner: "jobs are failing" (red CI emails from pushes that went to `main` before CI passed: runs 12, 15, 16, 17). Process change: sessions push to `build`, CI runs there, `main` is only fast-forwarded once green. CI now also runs on pushes to `build`. — Owner request, live.
- 2026-11-27 — Owner amendment A2: multi-person videos lead to a "choose the dancer" step (real detections, stored choice,
  re-pickable, no silent identity switches) instead of failing `multiple_people`. Scheduled with Outcome 6, before scoring.
- 2026-11-27 — Alignment `align-1` (`app/pose/alignment.py`): per-pair cost = 0.45 position + 0.30 joint angles + 0.10
  lean + 0.15 motion direction, each ~1.0 for "clearly different" (0.6 torso, 60°, 30°, opposite direction); position and
  angle terms = ½ mean + ½ mean of the worst 3 joints / 2 angles, so one wrong limb isn't diluted. Depth weight 0.3. — Spec 17;
  coefficients versioned and tested.
- 2026-11-27 — Normalization for comparison: global body-size factor = median of reference/learner limb-segment length ratios
  (clamped 0.67–1.5) plus a per-pair translation + uniform scale fit (±15 %) over joints measured on both. — Torso length
  alone is wrong when hips sit on the frame edge (60 % variant measured 0.48×); the clamp keeps wrong-extension errors visible.
- 2026-11-27 — Bounded DTW in seconds: |t_learner − t_ref| ≤ max(2 s, 0.35 × window); warp penalty 0.15/step; free
  learner lead-in and tail; a recording that stops early may hold its last frame (reported as `attempt_ended_early_s`).
  Two passes: unmeasured pairs first cost 0.8, then the attempt's own median measured cost (clamped 0.1–0.8). — Fixed
  high cost made the path hold one measured frame for seconds to avoid untracked frames (seen on the 60 % variant).
- 2026-11-27 — Mirror handling: compare as recorded and mirrored (reflect x + swap sides); switch from the preferred mode
  only when ≥ 10 % cheaper, otherwise keep it and record "ambiguous". Preferred = mirrored only if the upload was declared
  mirrored (Learn Mode's default mirror view means learners use the dancer's own side → "as recorded"). Stored in
  `practice_sessions.detected_mirror_choice`.
- 2026-11-27 — Timing kept on original timestamps: median offset, Theil–Sen pace (robust to held tails), per-frame local
  deviation, timing spans > 0.3 s. Missing = reference moving (≥ max(0.15, ½ median energy)) and the learner still (< 30 %)
  or clearly different (cost ≥ 0.75); untracked frames are "masked", never missing; masked gaps ≤ 1 s don't split a span.
- 2026-11-27 — Alignment computed on demand and cached on the attempt (migration 0006, key = version + both analyses +
  window + declared mirror); needs numpy only, so LIMITED servers still serve/compute from stored real frames.
- 2026-11-27 — Bug fixed: saving section edits deleted and re-inserted every section, which fired ON DELETE SET NULL and
  silently detached every practice attempt from its section. Surviving sections are now updated in place. — Found by the
  alignment cache-invalidation test.
- 2026-11-27 — Attempt review follows the alignment path by default ("Matched moves"), "Same time" for clock playback. — The
  point of Outcome 6 for the learner: late or slower attempts still show the matching moves side by side.
- 2026-11-28 — A2 "choose the dancer": the pose model now returns up to 4 people (was 2). A detection whose body box sits
  ≥ 60 % inside a bigger one is the same person (fixes the hip-band false "second person" from 2026-11-27); the
  multi-person gate counts only these distinct people. Single-dancer clips keep the old follower and gave identical
  results (Teacher Mode arm errors unchanged to 0.1°).
- 2026-11-28 — Identity = position + appearance: a 4×4×4 RGB histogram of the inner torso measured on the real frame for
  every detection. The chosen person is accepted only within a growing radius AND within Hellinger 0.45 of their
  remembered look, at least 0.12 closer than anyone nearby; otherwise the frame is "lost"/"uncertain" and masked, never
  filled with someone else. After 6 missed frames they may be reacquired anywhere, by appearance only. Calibrated on the
  real composites: own-look distance ≤ 0.47 (99th pct 0.39), other person ≥ 0.55. Limitation: two people dressed alike
  who also overlap will be masked rather than told apart.
- 2026-11-28 — Several people for > 20 % of frames (the existing gate) → job ends with project/attempt status
  `needs_subject` (error code `choose_dancer`, job `failed`/non-retryable so nothing downstream runs) and a stored
  record: the clearest frame showing everyone apart (JPEG, private) + candidates numbered left→right with box, hip point
  and the share of the video each can be followed. Below 20 % the main person is followed (now with the identity-aware
  follower when ≥ 2 people were ever seen apart) and "Follow someone else" is offered. The choice is stored by time + hip
  point and re-located after re-extraction (deterministic), candidates are kept while a choice is in force.
- 2026-11-28 — `POST /api/projects/{id}/subject` and `/api/practice-sessions/{id}/subject`: 202 + re-analysis; same person
  again → 200 with the current job; different person while a job runs → 409; LIMITED → choice saved, 503.
- 2026-11-28 — Outcome 7 scoring `score-1` (`app/pose/scoring.py`) works on the `align-1` pairs (one representative
  learner frame per reference frame; held/re-used frames and masked frames excluded). Per pair a 0–100 value via
  100 / (1 + (error / half-credit)²); a component is the mean over the pairs it can measure. Half-credit errors: pose
  0.30 torso lengths of mean joint distance (same per-pair translation + ±15 % scale fit as the alignment; + 0.01 per
  degree of lean difference), joint angles 30° (½ mean + ½ two worst angles, so one wrong elbow shows), timing 0.5 s of
  |original-timestamp lag| beyond 0.12 s. Sequence = 100 × matched share (measured reference moves credited with a
  distinct, not-missing learner move) × direction factor (first 0.15 of disagreement free — a re-encode of the reference
  itself measures 0.14) × warp factor (non-diagonal steps beyond 35 %, floor 0.7). Rhythm (experimental) = ½ motion-
  envelope correlation (0.75 s smoothing, full credit at r ≥ 0.7) + ½ pace curve on |log pace|; unavailable when the
  window < 4 s, < 30 compared moments or the reference envelope has no accents (CV < 0.25) — then the other weights are
  re-normalised. Weights are the spec's product weights, labelled "not a validated grading scale" in the UI.
- 2026-11-28 — Confidence = alignment confidence (measured share × warp) × min(1, visible-joint share / 0.75) × min(1,
  compared / 24). Visible-joint share counts only joints the *reference* shows (the reference's cropping is not the
  learner's fault). Suppressed (no numbers at all) when < 12 compared moments, confidence < 0.40, visible joints < 50 % or
  a core component is missing; qualified ("low confidence" label) when confidence < 0.70, visible joints < 75 % or masked
  > 25 %. Alignment not scorable (insufficient tracking/reference, out of band, immobile reference) → `not_scored`.
- 2026-11-28 — Golden relationships live in `fixtures/fixture_manifest.json` → `scoring_relations` (21 claims on 2
  references, real footage) and are evaluated by `tests/test_scoring_golden.py`. New committed attempts: `boy_good`,
  `boy_late_0_4s` (second reference, different motion); the "different dance" for the boy reference is `girl_good`.
  No real wrong-limb fixture exists (FFmpeg can't change one limb); wrong-arm/elbow relationships are covered by the
  synthetic pure-maths tests only. Third reference dance still missing (no licence-verified full-body clip).
- 2026-11-28 — Scores are computed on first `GET /api/practice-sessions/{id}/report` and stored in `performance_scores`
  (one current row per attempt), reused while key = score version + alignment key + section boundaries matches; no
  migration needed (key kept in the report JSON). Without numpy a stale/missing score → 503, never estimated.
- 2026-11-29 — Outcome 8 feedback `feedback-1` (`app/pose/feedback.py`) is computed from the same pairs as `score-1`
  and stored inside the report (cache key now `score-1+feedback-1|…`) plus `feedback_items` rows (replaced on recompute).
  A correction = a run (≥ 0.33 s, ≥ 3 frames, gaps ≤ 0.5 s merged, 3-frame running median) of a same-signed measured
  difference: joint angle ≥ 20° (high ≥ 35°; the spec's 18° flags isolated noise on a re-encode of the reference), sideways
  tilt ≥ 12° (high ≥ 25°), local timing ≥ 0.3 s for ≥ 0.75 s against the learner's own overall offset/pace, a whole-attempt
  offset ≥ 0.2 s, pace ≥ 6 % off, and the alignment's missing spans ("held still" when the learner's motion energy < 0.3×
  the reference's in ≥ 60 % of it). Missing spans (±0.5 s) subsume angle/timing runs; timing runs within 0.5 s of an
  untracked span are dropped (the DTW path is unconstrained there — it produced a false "1 s early" on the 60 %-size
  fixture). Cap: 6 corrections ranked by severity × size × √duration, 2 positives (only when status `scored`, section/3 s
  window without corrections, pose value ≥ 92), 3 tracking notes. Qualified → no "high", no red, no praise. Wording is
  approximate (nearest 5°; "over 90°" instead of a precise-looking huge number).
- 2026-11-29 — Sides in feedback are the LEARNER's own: when the alignment chose "mirrored", reference-side parts are
  swapped (`body_part` = learner's, `reference_body_part` = dancer's, `mirrored: true`). Score body parts stay in the
  dancer's terms (warning text says so). Replay windows: attempt ±1 s around the item, reference = where the alignment
  path puts those attempt times (matches what the player shows).
- 2026-11-29 — Real wrong-limb fixtures made by a pixel splice (numpy on decoded frames, then the usual x264 encode):
  columns x ≥ 425/640 for 8.0–9.75 s taken from 8 s earlier (a 4.0–5.75 s splice lost body tracking on the CI runner) (the dancer's left arm held out), and the same flipped.
  Replaces the "no real wrong-limb fixture" gap noted on 2026-11-28.
- 2026-11-29 — Angle/tilt differences within 0.5 s of an untracked span are ignored (tracking degrades just before it is
  lost: on the CI runner a clean re-encode of the reference produced 4–6-frame 50–70° elbow runs there). The runner's
  MediaPipe also loses the body on the unflipped wrong-arm splice (locally it is tracked); the golden claim for that
  fixture accepts "left arm" OR "not judged" (≥ 1 s untracked in the window) and never a wrong-side correction, while the
  flipped fixture (tracked on both machines) must name the learner's right arm. The browser check replays the flipped one.
- 2026-11-29 — Outcome 9 coach summary is rule-based (`coach-1`, `app/pose/coach.py`), not a language model: every
  sentence is a template over measured report fields, so it can't state anything the measurements don't. Comparisons only
  between attempts at the same target scored by the same scoring version; |Δ| < 3 points is "about the same" (golden
  fixtures move ~1 point on tracking noise alone). Weakest section named only with ≥ 2 scored sections ≥ 3 points apart.
- 2026-11-29 — The worker scores every attempt right after its analysis succeeds (best-effort, never fails the job), so
  history and the dashboard don't depend on the learner opening each report. Dashboards read stored, still-valid scores
  only and never compute one.
- 2026-11-29 — Retention applies to practice-attempt videos only (keep until deleted / 30 days / 7 days): files are
  removed, scores, feedback and landmarks stay so progress history survives; reference dances are kept until the user
  deletes them. "Delete all my data" (`DELETE /api/me`) removes everything including the user row.
- 2026-11-29 — Next 16 `cacheComponents` keeps visited routes mounted (hidden) and restores their state; pages that
  navigate away after an action must reset that state themselves (practice page does now). E2E checks select
  `:visible` elements for the same reason.
- 2026-11-30 — Outcome 10 durable jobs: PostgreSQL claims use `SELECT … FOR UPDATE SKIP LOCKED LIMIT 1` + UPDATE in one
  transaction; SQLite keeps the conditional UPDATE. Production = API with `WORKER_MODE=external` + dedicated
  `python -m app.jobs.run_worker` processes (same image). A planned stop (SIGTERM) hands the running job back with
  its attempt refunded (deploys must not burn the 3 automatic attempts); a crash (SIGKILL) is recovered via the lapsed
  lease and counts as an attempt. Lease renewal runs on a side thread but stops after the analysis timeout, so a hung
  job is still recovered.
- 2026-11-30 — External-mode readiness comes from `worker_heartbeats` (fresh within 30 s, not stopping, own pose
  self-test passed). Without a live worker the API is LIMITED and refuses analysis with 503 rather than queueing work
  nobody will run. A crashed worker's row ages out after 30 s (it can't remove itself), so READY may lag a crash by up
  to 30 s; the queued job is then picked up when a worker returns.
- 2026-11-30 — Rate limits are DB-backed fixed windows (not in-memory) so they hold across API restarts and
  instances; defaults are generous (sessions 120/10 min/IP, uploads 60/h, analyses 120/h, signed links 1200/10 min per
  user). If the counter store fails, requests are allowed (logged): the limiter must not become an outage.
- 2026-11-30 — Signed media tokens were appearing in request logs (`path` = `/api/media/<token>`); request logs now
  record the route template and mask that path. `/api/ops/metrics` needs `OPS_TOKEN`; without one it is open only
  outside production.
- 2026-11-30 — `practice_sessions.media_removed_at` (0008) made timezone-aware in 0009 so PostgreSQL schema exactly
  matches the models (autogenerate diff = [] on both databases).
- 2026-11-30 — Private storage goes through the S3 API (`app/storage/s3.py`, boto3) rather than Supabase's REST storage
  API: Supabase Storage exposes an S3 endpoint, and the same adapter is tested against MinIO/moto in CI and works with
  AWS S3/R2. Media is proxied by the API with ranged GETs behind the existing short-lived owner-bound links (no
  public or presigned bucket URLs reach the browser). FFmpeg/OpenCV get a private temp copy via `open_local`.
- 2026-11-30 — Supabase tokens are verified locally (JWKS, ES256/RS256; HS256 only with SUPABASE_JWT_SECRET) instead
  of calling Supabase per request: no network round trip, and a Supabase outage can't be mistaken for a valid session.
  First verified request creates the account's `users` row (auth_provider `supabase`, id = token `sub`).
- 2026-11-30 — RLS is defence in depth: the API connects as the table owner and enforces ownership itself; RLS (all
  tables) + SELECT-only owner policies for Supabase's `authenticated` role (created only where `auth.uid()` exists)
  make a leaked anon key read nothing but the caller's own rows. A SECURITY DEFINER lookup avoids policy recursion.
- 2026-11-30 — MinIO stopped publishing new community images in 2025; CI pins the last known release tag and falls back
  to moto's S3 server (with a CI warning) if it can't be pulled, so the S3 tests always run against a real HTTP endpoint.
- 2026-11-30 — Browser sign-in (AUTH_MODE=supabase): passwordless email via supabase-js (PKCE flow), loaded only in
  that mode. The learner types the emailed one-time code *or* opens the link on the same device (PKCE: a link opened in
  another browser is explained, not silently failed). Hosted Supabase's default magic-link email has only the link —
  add `{{ .Token }}` to the Magic Link and Confirm signup templates to show the code (RUNBOOK, Outcome 11). The public
  URL + anon key come from `/api/health` (`auth`) at runtime, so one web build serves any project; the service-role key
  never leaves the server. Everything under `/studio` sits behind `AuthGate`: in supabase mode nothing renders and no
  API call is made until signed in, and no local session is ever created. A 401 renews once with the refresh token;
  if that fails the browser signs out locally and shows the sign-in screen.
- 2026-11-30 — "Delete all my data" in supabase mode also deletes the sign-in account through the Auth admin API when
  `SUPABASE_SERVICE_ROLE_KEY` is set (data first; a failed account removal leaves only an empty account and is logged).
- 2026-11-30 — The real GoTrue binary could not be run in the build environment (blocked), and the owner supplies no
  Supabase project, so the browser flow is tested against `scripts/e2e/auth_standin.py`: a stdlib stand-in for the
  subset of the Supabase Auth HTTP API supabase-js uses (OTP, verify by code and by link, PKCE exchange, refresh
  rotation, logout, admin delete), signing real HS256 tokens the API verifies like Supabase's. Test tooling only; it is
  never used by the app. Verified against hosted Supabase: not yet.
- 2026-12-01 — Outcome 11 owner testing: two one-command paths. **Codespaces** (primary, 2 clicks): a dev container
  that runs the dev layout (SQLite, in-process worker, production `next build`) started in the background by
  `scripts/start.sh` on every Codespace start; only port 3000 is forwarded (private HTTPS URL → camera works; Next
  proxies /api). **`docker compose up`**: the production layout (Postgres 16, API, separate worker, web) from the same
  `backend/Dockerfile` Railway would build, local sign-in only. The pose model is downloaded and SHA-256-verified inside
  the image build, never committed. Both are verified in CI (`compose`, `devcontainer` jobs) because this build
  environment can't pull any container base image (all registries blocked).
- 2026-12-01 — Production web → API is **cross-origin** (`NEXT_PUBLIC_API_URL` = Railway API URL) rather than through
  the Next `/api` rewrite, because Vercel caps function request bodies far below our 200 MB upload limit. CORS was
  already an explicit allowlist; the cross-origin build is browser-tested in CI (`smoke` → cross-origin check).
- 2026-12-01 — Compose worker health = the API reports READY (which requires a live worker heartbeat + model), so
  `docker compose up --wait` returns only when analysis actually works.
- 2026-12-01 — Deployment configs are kept honest by `tests/test_deployment_config.py`: every key in
  `deployment/production.env.example` must be a real setting, the filled-in file must pass the production safety
  checks and the unfilled one must be refused; Railway configs must use the tested Dockerfile and commands.
- 2026-12-01 — Local anonymous sessions are created single-flight in the browser: the studio's parallel first requests
  share one `POST /api/session` (before: each created one and the last write won, splitting a new visitor's first
  calls across identities). Found by the §34 acceptance walk.
- 2026-12-02 — Alignment `align-2`: reference and attempt are downsampled with ONE shared stride (the larger of the two
  needed to fit `max_frames`), recorded in the report and reused by scoring/feedback. `align-1` thinned only the side
  over the cap, turning a 0.4 s-late 30 s attempt into a 2:1 warp. Version bumped so stored alignments recompute.
- 2026-12-02 — Third reference is full-body Pexels 7571381 (Pexels License, credited by the source repo). Committed as
  a trimmed 720×720 test fixture like the Mixkit clips; it is also offered as a sample, so the sample chip now says
  "openly licensed stock footage" (licence per clip on its card) instead of naming Mixkit.
- 2026-12-02 — LIMITED / OFFLINE are verified in a real browser against the compose stack by stopping the worker / API
  containers (`honest-states.cjs`), not only by `/api/health` checks.
- 2026-12-02 — Feedback `feedback-2`: a 2-D joint angle is only *judged* (named in a correction, coloured in the
  overlay's angle term) where it can be trusted — both segments ≥ 50 % of their full picture length on both sides,
  not within 0.25 s of the angle being lost, compared against the reference's range over ±0.25 s. Chosen over
  MediaPipe world (3-D) angles, which disagreed by ~30° on the same moments. Trade-off accepted (robustness first):
  fewer arm-shape sentences (arms judged on ~62–74 % of measured frames) in exchange for no false ones on the
  re-encoded performances. Scoring (`score-1`) is unchanged.
- 2026-12-03 — Media streams open the stored object before the HTTP response starts (`open_stream`). A video deleted
  while a browser is still fetching it gets a clean 404 instead of a 500 from inside the body; a storage failure after
  bytes were sent ends the body early with a warning log (the status can't change any more). Chosen over catching the
  error in each storage adapter, so local and S3 behave the same.
- 2026-12-03 — Pages kept by Next's cacheComponents are audited by a browser script that uses only in-app links and
  Back/Forward (`navigation.cjs`), because `page.goto` remounts everything and hides this class of bug. Transient
  notices are cleared when their page hides rather than on a timer.
- 2026-12-11 — Owner redesign ("Stage", EDGE-inspired, design canvas approved by the owner): night-stage ground
  #0b0a10, coral accent #ff7a59, lavender teacher #c9beff, Bricolage Grotesque + Inter. Token names (`lime`, `track`)
  are kept as semantic accent/secondary so 200+ class usages need no churn. Technical facts (video metadata, tracking
  stats, score breakdown, pose debugger link) move into collapsed sections; honesty notes (untracked parts, low
  coverage, mirror comparison, tracking warnings) stay visible. The 3D teacher keeps the measured-only rig; it is
  restyled (smooth body-coloured joints, coral shirt and shoes) — a realistic skinned character is still future work.
- 2026-12-11 — Public test deployment on Render's free plan (owner: "I need something free", "Use Render"):
  web + API as two free Docker services, the API in development mode with local sessions, local storage, SQLite and
  the in-process worker. Data is ephemeral (no free disk) — accepted for testing because it is consistent (DB and
  media vanish together) and the samples ship in the image. `APP_ENV=production` stays reserved for the Supabase setup.
