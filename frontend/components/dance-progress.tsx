"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { getProjectProgress } from "@/lib/api";
import { formatClock } from "@/lib/practice";
import { deltaText, practiceHref, practiceNextLabel, relativeDay, ringValue, sparkPath, sparkPoints } from "@/lib/progress";
import { scoreText, scoreTone } from "@/lib/score";
import type { DanceProgress, HistoryEntry, ProgressResponse, SectionProgress, TargetProgress } from "@/lib/types";

const TONE_TEXT = { lime: "text-lime", track: "text-track", amber: "text-amber", danger: "text-danger" } as const;

/** Progress ring with the sections-learned count inside. */
export function SectionsRing({ done, total, size = 64 }: { done: number; total: number; size?: number }) {
  const r = (size - 8) / 2;
  const c = 2 * Math.PI * r;
  const v = ringValue({ sections_completed: done, sections_total: total });
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={`${done} of ${total} sections learned`} data-testid="sections-ring">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-line)" strokeWidth={5} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--color-lime)"
          strokeWidth={5}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - v)}
          className="motion-safe:transition-[stroke-dashoffset] motion-safe:duration-700"
        />
      </svg>
      <span className="absolute inset-0 flex flex-col items-center justify-center leading-none" aria-hidden>
        <span className="font-display text-sm font-semibold text-ink">
          {done}/{total}
        </span>
        <span className="mt-0.5 font-mono text-[8px] uppercase tracking-[0.12em] text-muted">learned</span>
      </span>
    </div>
  );
}

/** Score history on a fixed 0–100 axis; unscored attempts are skipped, never drawn as 0.
 * The line stretches with the container; the dots are HTML so they stay round. */
export function ScoreSpark({ entries, width = 160, height = 44, label }: { entries: HistoryEntry[]; width?: number; height?: number; label: string }) {
  const pts = sparkPoints(entries, width, height);
  if (pts.length === 0) return null;
  const last = pts[pts.length - 1];
  return (
    <div
      className="relative w-full"
      style={{ height }}
      role="img"
      aria-label={`${label}: ${pts.map((p) => scoreText(p.entry.overall)).join(", ")}`}
      data-testid="score-spark"
      data-points={pts.length}
    >
      <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden className="absolute inset-0 overflow-visible">
        <line x1={0} x2={width} y1={height / 2} y2={height / 2} stroke="var(--color-line)" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
        {pts.length > 1 && <path d={sparkPath(pts)} fill="none" stroke="var(--color-lime)" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />}
      </svg>
      {pts.map((p) => (
        <span
          key={p.entry.id}
          aria-hidden
          title={`${scoreText(p.entry.overall)} · ${p.entry.target_title}`}
          className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-lime ${p === last ? "size-2.5 bg-lime" : "size-2 bg-studio"}`}
          style={{ left: `${(p.x / width) * 100}%`, top: `${(p.y / height) * 100}%` }}
        />
      ))}
    </div>
  );
}

function ScoreValue({ v, testid }: { v: number | null | undefined; testid?: string }) {
  return (
    <span className={`font-display font-semibold ${v == null ? "text-muted" : TONE_TEXT[scoreTone(v)]}`} data-testid={testid}>
      {scoreText(v)}
    </span>
  );
}

/** Compact progress block for a dance card on the dashboard. */
export function DanceCardProgress({ p }: { p: DanceProgress }) {
  const full = p.history.filter((e) => e.segment_id === null);
  const when = relativeDay(p.last_practiced_at);
  return (
    <div className="mt-4 flex items-center gap-4" data-testid="dance-progress" data-attempts={p.attempts_total}>
      <SectionsRing done={p.sections_completed} total={p.sections_total} />
      <dl className="grid min-w-0 flex-1 grid-cols-3 gap-2 text-xs">
        <div>
          <dt className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted">Latest</dt>
          <dd className="text-lg">
            <ScoreValue v={p.latest?.overall} testid="dance-latest" />
          </dd>
        </div>
        <div>
          <dt className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted">Best</dt>
          <dd className="text-lg">
            <ScoreValue v={p.best?.overall} testid="dance-best" />
          </dd>
        </div>
        <div>
          <dt className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted">Attempts</dt>
          <dd className="font-display text-lg font-semibold text-ink" data-testid="dance-attempts">
            {p.attempts_total}
          </dd>
        </div>
        {full.length > 1 && (
          <div className="col-span-3">
            <ScoreSpark entries={full} height={28} label="Full-dance scores" />
          </div>
        )}
        <p className="col-span-3 truncate text-muted">{when ? `Practised ${when}` : p.status === "analyzed" ? "Not practised yet" : "Analyse to start practising"}</p>
      </dl>
    </div>
  );
}

export function ProgressTotals({ data }: { data: ProgressResponse }) {
  const t = data.totals;
  if (t.dances === 0) return null;
  const items = [
    { label: "Dances", value: t.dances },
    { label: "Practice attempts", value: t.attempts },
    { label: "Sections learned", value: `${t.sections_completed}/${t.sections_total}` },
  ];
  return (
    <dl className="mt-6 grid grid-cols-3 gap-px overflow-hidden rounded-2xl border border-line bg-line" data-testid="progress-totals">
      {items.map((i) => (
        <div key={i.label} className="bg-studio px-4 py-3 sm:px-5 sm:py-4">
          <dt className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted sm:text-[10px]">{i.label}</dt>
          <dd className="mt-1 font-display text-2xl font-semibold text-ink sm:text-3xl">{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Practice-page history panel: full-dance chart, per-section latest/best, what to do next. */
export function ProjectProgressPanel({ projectId, refreshKey }: { projectId: string; refreshKey: string }) {
  const [p, setP] = useState<DanceProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    getProjectProgress(projectId)
      .then((r) => {
        if (cancelled) return;
        setP(r);
        setError(null);
      })
      .catch((err: unknown) => !cancelled && setError(err instanceof Error ? err.message : "Progress isn't available."));
    return () => {
      cancelled = true;
    };
  }, [projectId, refreshKey]);

  const loaded = p !== null;
  useEffect(() => {
    if (loaded && window.location.hash === "#progress") document.getElementById("progress")?.scrollIntoView({ block: "start" });
  }, [loaded]);

  if (error) return <p className="text-sm text-muted">{error}</p>;
  if (!p) return <div className="h-40 animate-pulse rounded-3xl border border-line bg-raised/40" aria-busy aria-label="Loading your progress" />;
  const full = p.history.filter((e) => e.segment_id === null);
  return (
    <section id="progress" aria-labelledby="progress-title" className="scroll-mt-6 rounded-3xl border border-line bg-raised/40 p-5 sm:p-6" data-testid="project-progress">
      <div className="flex flex-wrap items-center gap-4">
        <SectionsRing done={p.sections_completed} total={p.sections_total} size={72} />
        <div className="min-w-0 flex-1">
          <h2 id="progress-title" className="font-display text-xl font-semibold tracking-tight">
            Your progress
          </h2>
          <p className="mt-1 text-sm text-muted">
            {p.attempts_total === 0
              ? "No attempts yet — your scores will build up here."
              : `${p.attempts_total} attempt${p.attempts_total === 1 ? "" : "s"} · ${p.scored_total} scored${p.last_practiced_at ? ` · last ${relativeDay(p.last_practiced_at)}` : ""}`}
          </p>
        </div>
        {p.status === "analyzed" && (
          <Link
            href={practiceHref(p.project_id, p.practice_next)}
            data-testid="progress-practice-next"
            className="inline-flex min-h-11 items-center rounded-full border border-lime/60 px-5 py-2.5 font-display text-[11px] font-semibold uppercase tracking-[0.12em] text-lime transition hover:-translate-y-0.5"
          >
            {practiceNextLabel(p.practice_next)}
          </Link>
        )}
      </div>

      <TargetRow title="Full dance" detail={null} t={p.full_dance} entries={full} testid="progress-full" />
      {p.sections.length > 0 && (
        <ul className="mt-2 divide-y divide-line/70 border-t border-line/70">
          {p.sections.map((s) => (
            <li key={s.id}>
              <SectionRow s={s} entries={p.history.filter((e) => e.segment_id === s.id)} />
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 text-xs text-muted">
        Stored scores only — attempts that weren&apos;t scored are counted but never drawn as zero. A change under 3 points is within measurement noise.
      </p>
    </section>
  );
}

function SectionRow({ s, entries }: { s: SectionProgress; entries: HistoryEntry[] }) {
  return (
    <TargetRow
      title={s.title}
      detail={`${formatClock(s.start)}–${formatClock(s.end)}${s.completed ? " · learned" : ""}`}
      t={s}
      entries={entries}
      testid={`progress-section-${s.id}`}
    />
  );
}

function TargetRow({ title, detail, t, entries, testid }: { title: string; detail: string | null; t: TargetProgress; entries: HistoryEntry[]; testid: string }) {
  const change = deltaText(t.change_since_first);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 py-4 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto]" data-testid={testid} data-attempts={t.attempts}>
      <div className="min-w-0">
        <p className="truncate font-display text-sm font-semibold text-ink">{title}</p>
        <p className="font-mono text-[11px] text-muted">
          {detail ? `${detail} · ` : ""}
          {t.attempts} attempt{t.attempts === 1 ? "" : "s"}
        </p>
      </div>
      <div className="order-3 col-span-2 min-w-0 sm:order-none sm:col-span-1">
        {t.scored > 1 ? <ScoreSpark entries={entries} height={34} label={`${title} scores`} /> : <p className="text-xs text-muted">{t.scored === 1 ? "One scored attempt so far." : "No scored attempts yet."}</p>}
      </div>
      <dl className="flex items-baseline gap-4 text-right">
        <div>
          <dt className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted">Latest</dt>
          <dd className="text-lg">
            {t.latest ? (
              <Link href={`/studio/practice/${t.latest.id}`} className="hover:underline" data-testid={`${testid}-latest`}>
                <ScoreValue v={t.latest.overall} />
              </Link>
            ) : (
              <ScoreValue v={null} />
            )}
          </dd>
        </div>
        <div>
          <dt className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted">Best</dt>
          <dd className="text-lg">
            <ScoreValue v={t.best?.overall} testid={`${testid}-best`} />
          </dd>
        </div>
        {change && (
          <div>
            <dt className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted">Since first</dt>
            <dd className={`font-display text-lg font-semibold ${(t.change_since_first ?? 0) >= 3 ? "text-lime" : (t.change_since_first ?? 0) <= -3 ? "text-amber" : "text-muted"}`} data-testid={`${testid}-change`}>
              {change}
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}
