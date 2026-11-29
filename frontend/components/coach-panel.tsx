"use client";

import Link from "next/link";

import { compareText, practiceHref, practiceNextLabel } from "@/lib/progress";
import { scoreText } from "@/lib/score";
import type { CoachSummary } from "@/lib/types";

import { clockTenths } from "./score-card";

/**
 * The AI-coach summary of one attempt (Outcome 9, spec 21). Every sentence comes from the
 * backend's coach-1 rules over the measured report; this only lays it out and links the
 * next step: practise the weakest section (or the same part again).
 */
export function CoachPanel({
  coach,
  projectId,
  onSeek,
}: {
  coach: CoachSummary;
  projectId: string;
  onSeek: (learnerT: number) => void;
}) {
  const next = coach.practice_next;
  const cmp = coach.compare;
  const cmpText = compareText(cmp);
  const mc = coach.most_common;
  const best = coach.best_pose;
  return (
    <section
      className="relative mt-6 overflow-hidden rounded-3xl border border-lime/30 bg-gradient-to-br from-lime/[0.07] via-raised/60 to-raised/60 p-6 sm:p-8"
      aria-labelledby="coach-heading"
      data-testid="coach-panel"
      data-status={coach.status}
    >
      <span className="absolute inset-y-0 left-0 w-1 bg-lime" aria-hidden />
      <div className="flex flex-wrap items-center gap-3">
        <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-lime">AI coach · from your measurements</p>
        {cmpText && (
          <span
            data-testid="coach-compare"
            data-direction={cmp?.direction}
            className={`rounded-full border px-3 py-1 font-mono text-[11px] ${
              cmp?.direction === "up" ? "border-lime/60 text-lime" : cmp?.direction === "down" ? "border-amber/60 text-amber" : "border-line text-muted"
            }`}
          >
            {cmpText}
            {cmp?.loose ? " · rough" : ""}
          </span>
        )}
      </div>
      <h2 id="coach-heading" className="mt-3 max-w-3xl font-display text-2xl font-semibold leading-tight tracking-tight text-ink sm:text-3xl" data-testid="coach-headline">
        {coach.headline}
      </h2>
      {coach.sentences.length > 0 && (
        <ul className="mt-4 max-w-3xl space-y-2 text-[15px] leading-relaxed text-ink/90" data-testid="coach-sentences">
          {coach.sentences.map((s) => (
            <li key={s} className="flex gap-3">
              <span className="mt-2.5 size-1.5 shrink-0 rounded-full bg-lime" aria-hidden />
              <span>{s}</span>
            </li>
          ))}
        </ul>
      )}

      {(coach.strongest_section || coach.weakest_section || coach.areas.length > 0) && (
        <dl className="mt-6 grid gap-3 sm:grid-cols-3">
          {coach.strongest_section && (
            <Fact label="Strongest section" tone="lime" testid="coach-strongest">
              {coach.strongest_section.title} · {scoreText(coach.strongest_section.score)}
            </Fact>
          )}
          {coach.weakest_section && (
            <Fact label="Weakest section" tone="amber" testid="coach-weakest">
              {coach.weakest_section.title} · {scoreText(coach.weakest_section.score)}
            </Fact>
          )}
          {coach.areas.length > 0 && (
            <Fact label="Areas to improve" tone="muted" testid="coach-areas">
              {coach.areas.map((a) => `${a.label} ${scoreText(a.score)}`).join(" · ")}
            </Fact>
          )}
        </dl>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Link
          href={practiceHref(projectId, next)}
          data-testid="practice-next"
          data-section={next?.segment_id ?? ""}
          data-reason={next?.reason ?? ""}
          className="inline-flex min-h-12 items-center gap-2 rounded-full bg-lime px-6 py-3 font-display text-xs font-semibold uppercase tracking-[0.12em] text-studio shadow-[0_0_40px_-12px_var(--color-lime)] transition hover:-translate-y-0.5"
        >
          {practiceNextLabel(next)} <span aria-hidden>→</span>
        </Link>
        {mc?.learner_time != null && (
          <button
            type="button"
            data-testid="coach-replay-common"
            onClick={() => onSeek(mc.learner_time as number)}
            className="inline-flex min-h-12 items-center gap-2 rounded-full border border-line px-5 py-3 text-sm text-ink transition hover:border-lime/60"
          >
            <span className="font-mono text-xs text-amber">{clockTenths(mc.learner_time)}</span> Replay most common correction
          </button>
        )}
        {best && (
          <button
            type="button"
            data-testid="coach-replay-best"
            onClick={() => onSeek(best.learner_t)}
            className="inline-flex min-h-12 items-center gap-2 rounded-full border border-line px-5 py-3 text-sm text-ink transition hover:border-lime/60"
          >
            <span className="font-mono text-xs text-lime">{clockTenths(best.learner_t)}</span> Best matched pose
          </button>
        )}
        <Link href={`/studio/projects/${encodeURIComponent(projectId)}/practice#progress`} className="text-sm text-muted underline-offset-4 hover:text-lime hover:underline" data-testid="coach-progress-link">
          Your progress on this dance
        </Link>
      </div>
      <p className="mt-4 text-xs text-muted">
        Written by rules ({coach.version}) from the measured score, sections and coach notes — no language model, nothing guessed.
      </p>
    </section>
  );
}

function Fact({ label, tone, testid, children }: { label: string; tone: "lime" | "amber" | "muted"; testid: string; children: React.ReactNode }) {
  const color = tone === "lime" ? "text-lime" : tone === "amber" ? "text-amber" : "text-ink";
  return (
    <div className="rounded-2xl border border-line/70 bg-studio/40 px-4 py-3" data-testid={testid}>
      <dt className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted">{label}</dt>
      <dd className={`mt-1 font-display text-sm font-semibold ${color}`}>{children}</dd>
    </div>
  );
}
