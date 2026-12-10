"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  ApiError,
  choosePracticeSubject,
  deletePractice,
  getMedia,
  getPoses,
  getPractice,
  getPracticeAlignment,
  getPracticeMedia,
  getPracticePoses,
  mediaHref,
  startPracticeAnalysis,
} from "@/lib/api";
import { referenceTimeAt, timingFacts } from "@/lib/alignment";
import { formatDuration } from "@/lib/media";
import { FAILURE_HELP, percent, stageLabel } from "@/lib/pose";
import {
  PRACTICE_WARNINGS,
  formatClock,
  isPracticeBusy,
  needsResync,
  referenceTimeFor,
  reviewLength,
} from "@/lib/practice";
import { boneColor, hasFeedback, replayStop } from "@/lib/feedback";
import { followingSummary } from "@/lib/subject";
import type { Alignment, FeedbackItem, PosesResponse, PracticeSession } from "@/lib/types";

import { ProgressRing } from "./analysis-status";
import { FeedbackPanel, OverlayLegend } from "./feedback-panel";
import { CoachPanel } from "./coach-panel";
import { ScoreCard, usePracticeReport } from "./score-card";
import { AttemptChip } from "./practice-studio";
import { SkeletonOverlay } from "./skeleton-overlay";
import { SubjectPicker } from "./subject-picker";
import { Panel } from "./studio-shell";
import { useStudioStatus } from "./studio-status";

type Load = { kind: "pending" } | { kind: "ok"; attempt: PracticeSession } | { kind: "missing" } | { kind: "error"; message: string };

const SPEEDS = [0.5, 0.75, 1] as const;

export function AttemptReview() {
  const { sid } = useParams<{ sid: string }>();
  const router = useRouter();
  const { view } = useStudioStatus();
  const reachable = view.state === "READY" || view.state === "LIMITED";
  const [load, setLoad] = useState<Load>({ kind: "pending" });
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const loadPeopleFrame = useCallback(async () => mediaHref((await getPracticeMedia(sid, "people")).url), [sid]);

  const fetchAttempt = useCallback(
    () =>
      getPractice(sid)
        .then((attempt) => setLoad({ kind: "ok", attempt }))
        .catch((err: unknown) => {
          if (err instanceof ApiError && err.status === 404) setLoad({ kind: "missing" });
          else setLoad((l) => (l.kind === "ok" ? l : { kind: "error", message: err instanceof Error ? err.message : "Could not load this attempt." }));
        }),
    [sid],
  );

  useEffect(() => {
    if (reachable) void fetchAttempt();
  }, [reachable, fetchAttempt]);

  const attempt = load.kind === "ok" ? load.attempt : null;
  const busy = attempt ? isPracticeBusy(attempt) : false;
  useEffect(() => {
    if (!busy) return;
    const t = window.setInterval(() => void fetchAttempt(), 1500);
    return () => window.clearInterval(t);
  }, [busy, fetchAttempt]);

  if (view.state === "OFFLINE") {
    return (
      <Wrap projectId={null}>
        <Panel tone="danger" title="The studio is offline">
          <p>{view.detail}</p>
        </Panel>
      </Wrap>
    );
  }
  if (load.kind === "pending") {
    return (
      <Wrap projectId={null}>
        <div className="mt-8 aspect-video w-full animate-pulse rounded-3xl border border-line bg-raised/50" aria-busy aria-label="Loading attempt" />
      </Wrap>
    );
  }
  if (load.kind === "missing") {
    return (
      <Wrap projectId={null}>
        <Panel tone="amber" title="This attempt isn't here">
          <p>It may have been deleted, or it belongs to a different private session.</p>
        </Panel>
      </Wrap>
    );
  }
  if (load.kind === "error") {
    return (
      <Wrap projectId={null}>
        <Panel tone="danger" title="Couldn't load this attempt">
          <p>{load.message}</p>
        </Panel>
      </Wrap>
    );
  }

  const a = load.attempt;
  const practiceHref = `/studio/projects/${a.project_id}/practice${a.target.segment_id ? `?section=${encodeURIComponent(a.target.segment_id)}` : ""}`;
  const subject = a.subject ?? null;
  const needsSubject =
    Boolean(subject) && (a.status === "needs_subject" || (a.status === "failed" && a.error_code === "chosen_dancer_not_found"));
  const following = followingSummary(subject);
  const choose = async (person: number) => {
    try {
      await choosePracticeSubject(a.id, person);
      setShowPicker(false);
    } finally {
      void fetchAttempt();
    }
  };
  const picker = (variant: "stage" | "compact", onCancel?: () => void) =>
    subject ? (
      <SubjectPicker
        subject={subject}
        loadFrame={loadPeopleFrame}
        onChoose={choose}
        variant={variant}
        onCancel={onCancel}
        disabledReason={view.state === "READY" ? null : "Analysis is off in Limited mode; your choice will be saved for later."}
      />
    ) : null;

  return (
    <Wrap projectId={a.project_id}>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <AttemptChip attempt={a} />
        <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
          {a.capture_source === "webcam" ? "Camera recording" : "Uploaded video"} · {new Date(a.created_at).toLocaleString()}
        </span>
      </div>
      <h1 className="mt-3 font-display text-3xl font-bold tracking-tight sm:text-5xl">
        Your attempt <span className="text-muted">·</span> <span className="text-lime">{a.target.title}</span>
      </h1>

      {needsSubject ? (
        <div className="mt-8">{picker("stage")}</div>
      ) : a.status === "analyzed" && a.media_removed ? (
        <RemovedMediaReport attempt={a} />
      ) : a.status === "analyzed" ? (
        <SideBySide attempt={a} />
      ) : busy ? (
        <div className="mt-8 flex items-center gap-4 rounded-3xl border border-lime/30 bg-lime/5 p-6" role="status" aria-live="polite" data-testid="attempt-progress">
          <div className="relative">
            <ProgressRing value={a.latest_job?.progress ?? 0} size={72} />
            <span className="absolute inset-0 flex items-center justify-center font-mono text-xs">{Math.round((a.latest_job?.progress ?? 0) * 100)}%</span>
          </div>
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-lime">{a.status === "queued" ? "Queued" : "Measuring your movement"}</p>
            <p className="mt-1 text-ink">{a.latest_job?.message ?? stageLabel(a.latest_job?.stage)}</p>
            <p className="mt-1 text-xs text-muted">Same tracker, smoothing and quality checks as the reference. You can leave this page.</p>
          </div>
        </div>
      ) : a.status === "failed" ? (
        <div className="mt-8 rounded-3xl border border-danger/40 bg-danger/5 p-6" role="alert" data-testid="attempt-failed">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-danger">We couldn&apos;t measure this attempt</p>
          <p className="mt-2 text-ink">{a.error_message ?? "Analysis failed."}</p>
          {FAILURE_HELP[a.error_code ?? ""] && <p className="mt-2 text-sm text-muted">{FAILURE_HELP[a.error_code ?? ""]}</p>}
          <div className="mt-4 flex flex-wrap gap-3">
            <Link href={practiceHref} className="inline-flex h-11 items-center rounded-full bg-lime px-5 font-display text-sm font-semibold text-studio">
              Record again
            </Link>
            {a.latest_job?.retryable && (
              <RetryButton id={a.id} onDone={fetchAttempt} setNotice={setNotice} label="Try the analysis again" />
            )}
          </div>
        </div>
      ) : (
        <div className="mt-8 rounded-3xl border border-amber/40 bg-amber/5 p-6" data-testid="attempt-stored">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-amber">Stored privately · not analysed</p>
          <p className="mt-2 text-ink">
            {view.state === "LIMITED"
              ? "Movement analysis is off on this server right now, so there is nothing to show yet — we won't invent results."
              : "This attempt hasn't been analysed yet."}
          </p>
          {view.state === "READY" && <RetryButton id={a.id} onDone={fetchAttempt} setNotice={setNotice} label="Analyse now" />}
        </div>
      )}
      {subject && !needsSubject && !busy && (
        <div className="mt-6 rounded-2xl border border-line p-4" data-testid="subject-following">
          <div className="flex flex-wrap items-center gap-3">
            <p className="mr-auto text-sm text-ink">
              <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                {subject.candidates.length} people in this video ·{" "}
              </span>
              {following ?? "Following the most prominent person. You can choose someone else."}
            </p>
            {!showPicker && (
              <button
                type="button"
                data-testid="follow-someone-else"
                onClick={() => setShowPicker(true)}
                className="inline-flex h-10 items-center rounded-full border border-line px-4 font-display text-[11px] font-semibold text-ink transition hover:-translate-y-0.5 hover:border-lime/60"
              >
                Follow someone else
              </button>
            )}
          </div>
          {showPicker && <div className="mt-3">{picker("compact", () => setShowPicker(false))}</div>}
        </div>
      )}
      {notice && (
        <p className="mt-3 text-sm text-amber" role="status">
          {notice}
        </p>
      )}

      <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-line/70 pt-6">
        <Link href={practiceHref} className="inline-flex h-11 items-center rounded-full border border-lime/60 px-5 font-display text-sm font-semibold text-lime transition hover:-translate-y-0.5" data-testid="record-again">
          Record another attempt
        </Link>
        <Link href={`/studio/projects/${a.project_id}`} className="inline-flex h-11 items-center rounded-full border border-line px-5 font-display text-sm font-semibold text-ink hover:border-lime/60">
          Back to learning
        </Link>
        <span className="ml-auto">
          {confirmDelete ? (
            <span className="flex items-center gap-3 text-sm">
              <span className="text-muted">Delete this attempt and its video?</span>
              <button type="button" onClick={() => setConfirmDelete(false)} className="text-muted hover:text-ink">
                Keep
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await deletePractice(a.id);
                    router.push(practiceHref);
                  } catch {
                    setNotice("Delete failed. Try again.");
                  }
                }}
                className="rounded-full bg-danger px-4 py-2 font-semibold text-studio"
              >
                Delete
              </button>
            </span>
          ) : (
            <button type="button" onClick={() => setConfirmDelete(true)} className="text-sm text-muted hover:text-danger">
              Delete this attempt
            </button>
          )}
        </span>
      </div>
    </Wrap>
  );
}

function RetryButton({ id, onDone, setNotice, label }: { id: string; onDone: () => void; setNotice: (s: string | null) => void; label: string }) {
  const [starting, setStarting] = useState(false);
  return (
    <button
      type="button"
      disabled={starting}
      onClick={async () => {
        setStarting(true);
        setNotice(null);
        try {
          await startPracticeAnalysis(id, true);
          onDone();
        } catch (err) {
          setNotice(err instanceof Error ? err.message : "Could not start the analysis.");
        } finally {
          setStarting(false);
        }
      }}
      className="mt-4 inline-flex h-11 items-center rounded-full border border-line px-5 font-display text-sm font-semibold text-ink hover:border-lime/60 disabled:opacity-60"
    >
      {starting ? "Starting…" : label}
    </button>
  );
}

/**
 * Reference section and learner attempt side by side, one transport. The learner video leads
 * and the reference follows (re-seeked when it drifts): by default along the measured
 * alignment path (Outcome 6), so a late start or a slower pace still shows matching moves;
 * "Same time" switches back to plain equal-time playback.
 */
/** Videos removed by the retention setting: the stored score, coach summary and notes stay
 * readable; replay is off because there is no video to play. */
function RemovedMediaReport({ attempt }: { attempt: PracticeSession }) {
  const report = usePracticeReport(attempt.id);
  const noop = () => {};
  return (
    <div className="mt-8" data-testid="media-removed">
      <p className="rounded-2xl border border-line bg-raised/60 px-5 py-4 text-sm text-ink" role="status">
        This attempt&apos;s video was removed by your retention setting. Its score and coach notes are kept; replay isn&apos;t available.
      </p>
      <ScoreCard load={report} onSeek={noop} />
      {report.kind === "ok" && report.coach && <CoachPanel coach={report.coach} projectId={attempt.project_id} onSeek={noop} />}
      {report.kind === "ok" && report.report.feedback && <FeedbackPanel feedback={report.report.feedback} activeId={null} onReplay={noop} />}
    </div>
  );
}

function SideBySide({ attempt }: { attempt: PracticeSession }) {
  const refVideo = useRef<HTMLVideoElement | null>(null);
  const stage = useRef<HTMLDivElement | null>(null);
  const learnerVideo = useRef<HTMLVideoElement | null>(null);
  const [refSrc, setRefSrc] = useState<string | null>(null);
  const [learnerSrc, setLearnerSrc] = useState<string | null>(null);
  const [refPoses, setRefPoses] = useState<PosesResponse | null>(null);
  const [learnerPoses, setLearnerPoses] = useState<PosesResponse | null>(null);
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(0);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const [skeleton, setSkeleton] = useState(true);
  const [mirror, setMirror] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [alignment, setAlignment] = useState<Alignment | null>(null);
  const [alignNote, setAlignNote] = useState<string | null>(null);
  const [followPath, setFollowPath] = useState(true);
  const [colours, setColours] = useState(true);
  const [activeItem, setActiveItem] = useState<string | null>(null);
  const stopAt = useRef<number | null>(null);
  const report = usePracticeReport(attempt.id);
  const feedback = report.kind === "ok" && hasFeedback(report.report.feedback) ? report.report.feedback : null;
  const overlayFrames = feedback?.overlay ?? null;
  const target = attempt.target;
  const length = reviewLength(target, attempt.canonical_duration);
  const paired = alignment?.status === "aligned" ? alignment : null;
  const refTime = useCallback(
    (lt: number) => (followPath && paired ? (referenceTimeAt(paired, lt) ?? referenceTimeFor(target, lt)) : referenceTimeFor(target, lt)),
    [followPath, paired, target],
  );

  useEffect(() => {
    let cancelled = false;
    Promise.all([getMedia(attempt.project_id, "canonical"), getPracticeMedia(attempt.id, "canonical")])
      .then(([r, l]) => {
        if (cancelled) return;
        setRefSrc(mediaHref(r.url));
        setLearnerSrc(mediaHref(l.url));
      })
      .catch(() => !cancelled && setMediaError("Couldn't load the videos. Refresh to try again."));
    getPoses(attempt.project_id)
      .then((p) => !cancelled && setRefPoses(p))
      .catch(() => {});
    getPracticePoses(attempt.id)
      .then((p) => !cancelled && setLearnerPoses(p))
      .catch(() => {});
    getPracticeAlignment(attempt.id)
      .then((r) => {
        if (cancelled) return;
        setAlignment(r.alignment);
        if (r.alignment.status !== "aligned") setAlignNote(r.alignment.message ?? "These moves couldn't be paired.");
      })
      .catch((err: unknown) => !cancelled && setAlignNote(err instanceof Error ? err.message : "Alignment isn't available."));
    return () => {
      cancelled = true;
    };
  }, [attempt.id, attempt.project_id]);

  const seek = useCallback(
    (s: number) => {
      const clamped = Math.max(0, Math.min(length, s));
      if (learnerVideo.current) learnerVideo.current.currentTime = clamped;
      if (refVideo.current) refVideo.current.currentTime = refTime(clamped);
      setT(clamped);
    },
    [length, refTime],
  );

  // Lock-step loop: the learner leads, the reference is corrected when it drifts.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const l = learnerVideo.current;
      const r = refVideo.current;
      if (l && r) {
        const lt = l.currentTime;
        const want = refTime(lt);
        if (needsResync(want, r.currentTime)) r.currentTime = want;
        setT(lt);
        if (stopAt.current != null && lt >= stopAt.current) {
          // End of a feedback replay: hold both videos on the stop frame.
          l.pause();
          r.pause();
          l.currentTime = stopAt.current;
          r.currentTime = refTime(stopAt.current);
          setT(stopAt.current);
          stopAt.current = null;
          setPlaying(false);
          return;
        }
        if (lt >= length - 0.02 || l.ended) {
          l.pause();
          r.pause();
          setPlaying(false);
          return;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, length, refTime]);

  useEffect(() => {
    for (const v of [learnerVideo.current, refVideo.current]) if (v) v.playbackRate = speed;
  }, [speed]);

  const play = async () => {
    const l = learnerVideo.current;
    const r = refVideo.current;
    if (!l || !r) return;
    if (t >= length - 0.05) seek(0);
    r.currentTime = refTime(l.currentTime);
    l.playbackRate = speed;
    r.playbackRate = speed;
    try {
      await Promise.all([l.play(), r.play()]);
      setPlaying(true);
    } catch {
      l.pause();
      r.pause();
      setPlaying(false);
    }
  };
  const pause = () => {
    learnerVideo.current?.pause();
    refVideo.current?.pause();
    setPlaying(false);
  };
  const toStage = () => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    stage.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  };
  const replay = async (item: FeedbackItem, freeze: boolean) => {
    pause();
    setActiveItem(item.id);
    toStage();
    // A note can be tapped before the videos have loaded: seeking then would be lost.
    await Promise.all([whenSeekable(learnerVideo), whenSeekable(refVideo)]);
    const stop = replayStop(item, freeze);
    if (freeze && item.learner_time - item.replay.learner_start < 0.05) {
      seek(stop);
      return;
    }
    seek(item.replay.learner_start);
    stopAt.current = Math.min(stop, length);
    void play();
  };
  const seekMoment = async (lt: number) => {
    pause();
    stopAt.current = null;
    setActiveItem(null);
    await Promise.all([whenSeekable(learnerVideo), whenSeekable(refVideo)]);
    seek(Math.max(0, lt - 1));
    toStage();
    void play();
  };
  const colourBone = useCallback(
    (a: number, b: number, at: number) => (overlayFrames ? boneColor(overlayFrames, at, a, b) : null),
    [overlayFrames],
  );

  const q = attempt.quality;
  const warnings = attempt.warnings.filter((w) => PRACTICE_WARNINGS[w]);

  return (
    <div className="mt-8" data-testid="side-by-side">
      {mediaError && (
        <p className="mb-4 text-sm text-danger" role="alert">
          {mediaError}
        </p>
      )}
      <div ref={stage} className="grid scroll-mt-24 gap-3 md:grid-cols-2">
        <Pane label="Reference" sub={`${formatClock(target.start)}–${formatClock(target.end)}`} mirror={mirror}>
          {refSrc && (
            <>
              <video
                ref={refVideo}
                src={refSrc}
                muted
                playsInline
                preload="auto"
                data-testid="review-reference"
                onLoadedMetadata={(e) => {
                  e.currentTarget.currentTime = refTime(t);
                }}
                className="absolute inset-0 h-full w-full object-contain"
              />
              {skeleton && refPoses && <SkeletonOverlay videoRef={refVideo} poses={refPoses} options={{ trails: false }} />}
            </>
          )}
        </Pane>
        <Pane label="You" sub={attempt.canonical_duration ? formatDuration(attempt.canonical_duration) : ""} mirror={mirror} accent>
          {learnerSrc && (
            <>
              <video
                ref={learnerVideo}
                src={learnerSrc}
                muted
                playsInline
                preload="auto"
                data-testid="review-learner"
                className="absolute inset-0 h-full w-full object-contain"
              />
              {skeleton && learnerPoses && (
                <SkeletonOverlay
                  videoRef={learnerVideo}
                  poses={learnerPoses}
                  options={{ trails: false, boneColor: colours && overlayFrames ? colourBone : undefined }}
                />
              )}
            </>
          )}
        </Pane>
      </div>

      <div className="mt-4 flex flex-col gap-3 rounded-3xl border border-line bg-raised/50 p-4 sm:flex-row sm:items-center">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={playing ? pause : play}
            data-testid="review-play"
            aria-label={playing ? "Pause both videos" : "Play both videos"}
            className="inline-flex size-12 items-center justify-center rounded-full bg-lime text-studio transition hover:scale-105"
          >
            {playing ? (
              <svg viewBox="0 0 24 24" className="size-5" aria-hidden>
                <path d="M6 5h4v14H6zM14 5h4v14h-4z" fill="currentColor" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" className="size-5" aria-hidden>
                <path d="M7 4.5v15l13-7.5z" fill="currentColor" />
              </svg>
            )}
          </button>
          <button type="button" onClick={() => seek(0)} className="rounded-full border border-line px-3 py-2 text-sm hover:border-lime/60" aria-label="Back to the start">
            ⟲
          </button>
        </div>
        <label className="flex min-w-0 flex-1 items-center gap-3">
          <span className="sr-only">Position</span>
          <input
            type="range"
            min={0}
            max={Math.max(0.01, length)}
            step={1 / 24}
            value={Math.min(t, length)}
            onChange={(e) => {
              pause();
              seek(Number(e.target.value));
            }}
            className="w-full accent-[var(--color-lime)]"
            data-testid="review-scrub"
          />
          <span className="shrink-0 font-mono text-xs text-muted" data-testid="review-clock">
            {formatClock(t)} / {formatClock(length)}
          </span>
        </label>
        <div className="flex flex-wrap items-center gap-2">
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={speed === s}
              onClick={() => setSpeed(s)}
              className={`rounded-full px-3 py-1.5 font-mono text-xs ${speed === s ? "bg-lime text-studio" : "border border-line text-muted hover:text-ink"}`}
            >
              {s}×
            </button>
          ))}
          <Toggle on={skeleton} set={setSkeleton} label="Skeleton" />
          {overlayFrames && <Toggle on={colours} set={setColours} label="Feedback colours" />}
          <Toggle on={mirror} set={setMirror} label="Mirror" />
          {paired && (
            <button
              type="button"
              aria-pressed={followPath}
              onClick={() => {
                setFollowPath((v) => !v);
                pause();
              }}
              data-testid="review-follow-path"
              className={`rounded-full px-3 py-1.5 text-xs ${followPath ? "border border-lime/60 text-lime" : "border border-line text-muted hover:text-ink"}`}
            >
              {followPath ? "Matched moves" : "Same time"}
            </button>
          )}
        </div>
      </div>
      <p className="mt-2 text-xs text-muted" data-testid="review-sync-note">
        {paired && followPath
          ? "The reference follows your moves along the measured alignment, so a late start or a different pace still lines up. Switch to “Same time” to compare by the clock."
          : `Both videos start at the beginning of ${target.segment_id ? "the section" : "the dance"} and play in step by the clock.`}
      </p>

      {skeleton && colours && overlayFrames && (
        <div className="mt-2" data-testid="overlay-legend-wrap">
          <OverlayLegend />
        </div>
      )}

      <ScoreCard load={report} onSeek={(lt) => void seekMoment(lt)} />

      {report.kind === "ok" && report.coach && (
        <CoachPanel coach={report.coach} projectId={attempt.project_id} onSeek={(lt) => void seekMoment(lt)} />
      )}

      {report.kind === "ok" && report.report.feedback && (
        <FeedbackPanel feedback={report.report.feedback} activeId={activeItem} onReplay={(it, freeze) => void replay(it, freeze)} />
      )}

      <AlignmentSummary attemptId={attempt.id} alignment={alignment} note={alignNote} />

      {warnings.length > 0 && (
        <div className="mt-6 rounded-2xl border border-amber/40 bg-amber/5 p-4 text-sm" data-testid="attempt-tracking-notes">
          <p className="font-medium text-amber">To get better feedback next time</p>
          <ul className="mt-2 space-y-1.5 text-amber">
            {warnings.map((w) => (
              <li key={w}>· {PRACTICE_WARNINGS[w]}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Owner redesign 2026-12-11: tracking statistics stay one tap away instead of on the main screen. */}
      <details className="group mt-4 rounded-2xl border border-line">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 text-sm font-medium text-ink [&::-webkit-details-marker]:hidden">
          Tracking details
          <span aria-hidden className="text-muted transition group-open:rotate-180">⌄</span>
        </summary>
        <div className="border-t border-line p-4">
          <dl className="grid grid-cols-3 gap-px self-start overflow-hidden rounded-2xl border border-line bg-line" data-testid="attempt-tracking">
            <Stat label="Body tracked" value={percent(attempt.tracking_coverage)} hint="Share of frames where your shoulders and hips were clearly visible. Not a dance score." />
            <Stat label="Frames" value={q ? `${q.valid_frames}/${q.analyzed_frames}` : "—"} hint="Valid / analysed frames (12 per second)." />
            <Stat label="Joint confidence" value={percent(q?.measured_joint_confidence ?? q?.mean_confidence)} hint="How sure the tracker is about the joints it could see. Not a dance score." />
          </dl>
        </div>
      </details>
    </div>
  );
}

/** Resolves once the video element exists and knows its duration (seeks before that are
 * dropped by the browser), or after 10 s so a broken video never blocks the page. */
function whenSeekable(ref: { current: HTMLVideoElement | null }): Promise<void> {
  return new Promise((resolve) => {
    const started = Date.now();
    const poll = () => {
      const v = ref.current;
      if ((v && v.readyState >= 1) || Date.now() - started > 10000) resolve();
      else window.setTimeout(poll, 50);
    };
    poll();
  });
}

function AlignmentSummary({ attemptId, alignment, note }: { attemptId: string; alignment: Alignment | null; note: string | null }) {
  if (!alignment && !note) return null;
  const facts = alignment ? timingFacts(alignment) : [];
  return (
    <div className="mt-6 rounded-2xl border border-line p-4 text-sm" data-testid="alignment-summary">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">Timing &amp; sides · measured</p>
        {alignment && (
          <Link href={`/studio/practice/${attemptId}/alignment`} className="text-xs text-lime underline-offset-4 hover:underline" data-testid="alignment-link">
            See how moves were paired →
          </Link>
        )}
      </div>
      {note ? (
        <p className="mt-2 text-amber">{note}</p>
      ) : facts.length ? (
        <ul className="mt-2 space-y-1.5 text-ink">
          {facts.map((f) => (
            <li key={f}>· {f}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-muted">Your timing and sides line up with the reference.</p>
      )}
    </div>
  );
}

function Pane({ label, sub, mirror, accent, children }: { label: string; sub: string; mirror: boolean; accent?: boolean; children: React.ReactNode }) {
  return (
    <figure className={`relative overflow-hidden rounded-3xl border bg-black ${accent ? "border-lime/50" : "border-line"}`}>
      <div className={`relative aspect-video w-full ${mirror ? "-scale-x-100" : ""}`}>{children}</div>
      <figcaption className="pointer-events-none absolute left-3 top-3 flex items-center gap-2 rounded-full bg-black/70 px-3 py-1 font-mono text-[10px] uppercase tracking-[0.14em]">
        <span className={accent ? "text-lime" : "text-ink"}>{label}</span>
        {sub && <span className="text-muted">{sub}</span>}
      </figcaption>
    </figure>
  );
}

function Toggle({ on, set, label }: { on: boolean; set: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => set(!on)}
      className={`rounded-full px-3 py-1.5 text-xs ${on ? "border border-lime/60 text-lime" : "border border-line text-muted hover:text-ink"}`}
    >
      {label}
    </button>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="bg-studio px-3 py-3" title={hint}>
      <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">{label}</dt>
      <dd className="mt-1 font-display text-lg font-semibold text-ink">{value}</dd>
    </div>
  );
}

function Wrap({ projectId, children }: { projectId: string | null; children: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-8 sm:py-12">
      <Link
        href={projectId ? `/studio/projects/${projectId}/practice` : "/studio"}
        className="inline-flex items-center gap-2 text-sm text-muted transition hover:text-ink"
      >
        <span aria-hidden>←</span> {projectId ? "All attempts" : "All dances"}
      </Link>
      {children}
    </div>
  );
}
