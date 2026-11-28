"use client";

import { useState } from "react";

import {
  CATEGORY_LABEL,
  LEVEL_COLOR,
  PART_LABEL,
  SEVERITY_LABEL,
  isCorrection,
  mirrorNote,
  summaryLine,
  timeline,
} from "@/lib/feedback";
import { formatClock } from "@/lib/practice";
import type { Feedback, FeedbackItem } from "@/lib/types";

import { clockTenths } from "./score-card";

const SEV_STYLE: Record<string, { dot: string; text: string; ring: string }> = {
  high: { dot: "bg-danger", text: "text-danger", ring: "border-danger/50" },
  medium: { dot: "bg-amber", text: "text-amber", ring: "border-amber/45" },
  low: { dot: "bg-track", text: "text-track", ring: "border-line" },
  positive: { dot: "bg-lime", text: "text-lime", ring: "border-lime/40" },
  info: { dot: "bg-muted", text: "text-muted", ring: "border-line" },
};

/**
 * Coach notes (Outcome 8): measured, timestamped corrections and positives. Every row replays
 * the moment in the side-by-side player — the attempt from a second before to a second after,
 * with the reference following along the measured alignment — or freezes on the compared frame.
 */
export function FeedbackPanel({
  feedback,
  activeId,
  onReplay,
}: {
  feedback: Feedback;
  activeId: string | null;
  onReplay: (item: FeedbackItem, freeze: boolean) => void;
}) {
  const [showNotes, setShowNotes] = useState(false);
  if (feedback.status !== "ready") {
    return (
      <section className="mt-6 rounded-3xl border border-amber/40 bg-amber/5 p-5" data-testid="feedback-unavailable" role="status">
        <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-amber">Coach notes</p>
        <p className="mt-2 text-ink">{feedback.message ?? "There's no reliable comparison to give feedback on yet."}</p>
        <p className="mt-1 text-sm text-muted">We only give notes we can measure — nothing is guessed.</p>
      </section>
    );
  }
  const items = timeline(feedback);
  const mirror = mirrorNote(feedback);
  const sections = feedback.sections.filter((s) => s.id);
  const byId = new Map(items.map((it) => [it.id, it]));

  return (
    <section className="mt-6 overflow-hidden rounded-3xl border border-line bg-raised/60" data-testid="feedback-panel" aria-labelledby="feedback-heading">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-6 py-5">
        <div>
          <h2 id="feedback-heading" className="font-display text-2xl font-bold tracking-tight">
            Coach notes
          </h2>
          <p className="mt-1 text-sm text-muted" data-testid="feedback-summary">
            {summaryLine(feedback)}
            {feedback.confident === false && " Low confidence: nothing is flagged as a big difference."}
          </p>
        </div>
        <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">measured · {feedback.version}</span>
      </div>

      {mirror && (
        <p className="border-b border-line bg-lime/5 px-6 py-3 text-sm text-ink" data-testid="feedback-mirror-note">
          <span aria-hidden className="mr-2 text-lime">⇋</span>
          {mirror}
        </p>
      )}

      {sections.length >= 2 && (
        <div className="flex gap-2 overflow-x-auto border-b border-line px-6 py-3" data-testid="feedback-sections">
          {sections.map((s) => {
            const top = s.top_item_id ? byId.get(s.top_item_id) : undefined;
            const clean = s.corrections === 0;
            return (
              <button
                key={s.id}
                type="button"
                disabled={!top}
                onClick={() => top && onReplay(top, false)}
                className={`shrink-0 rounded-2xl border px-3 py-2 text-left text-xs transition ${clean ? "border-lime/30" : "border-amber/40 hover:border-amber"} disabled:cursor-default`}
              >
                <span className="block font-display text-sm font-semibold text-ink">{s.title ?? "Section"}</span>
                <span className="font-mono text-[10px] text-muted">
                  {formatClock(s.start)}–{formatClock(s.end)} ·{" "}
                </span>
                <span className={clean ? "text-lime" : "text-amber"}>
                  {clean ? (s.positives ? "matched well" : "no corrections") : `${s.corrections} to fix`}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {items.length === 0 ? (
        <p className="px-6 py-6 text-muted" data-testid="feedback-empty">
          Nothing to correct in the parts we could compare. Try the full dance or a faster speed next.
        </p>
      ) : (
        <ol className="divide-y divide-line" data-testid="feedback-items">
          {items.map((it) => (
            <Row key={it.id} it={it} active={activeId === it.id} onReplay={onReplay} />
          ))}
        </ol>
      )}

      {feedback.notes.length > 0 && (
        <div className="border-t border-line px-6 py-3 text-sm">
          <button
            type="button"
            aria-expanded={showNotes}
            onClick={() => setShowNotes((v) => !v)}
            className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted hover:text-ink"
            data-testid="feedback-notes-toggle"
          >
            {showNotes ? "▾" : "▸"} {feedback.notes.length} moment{feedback.notes.length === 1 ? "" : "s"} not judged — we couldn&apos;t see you clearly
          </button>
          {showNotes && (
            <ul className="mt-2 space-y-1.5 text-muted" data-testid="feedback-notes">
              {feedback.notes.map((n) => (
                <li key={n.id} className="flex items-center gap-3">
                  <button type="button" onClick={() => onReplay(n, false)} className="font-mono text-xs text-ink underline-offset-4 hover:underline">
                    {clockTenths(n.learner_span[0])}–{clockTenths(n.learner_span[1])}
                  </button>
                  <span>{n.message}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="border-t border-line px-6 py-4 text-xs text-muted">
        Notes come from measured differences between your tracked joints and the dancer&apos;s at matched moments (angles, upper-body tilt,
        timestamps, movement). Angles from a single camera are estimates, so sizes are approximate. Untracked moments are never counted as
        mistakes.
      </div>
    </section>
  );
}

function Row({ it, active, onReplay }: { it: FeedbackItem; active: boolean; onReplay: (it: FeedbackItem, freeze: boolean) => void }) {
  const sev = SEV_STYLE[it.severity] ?? SEV_STYLE.info;
  const part = it.body_part ? PART_LABEL[it.body_part] : null;
  return (
    <li
      className={`relative grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 px-6 py-4 transition sm:grid-cols-[auto_minmax(0,1fr)_auto] ${active ? "bg-lime/[0.06]" : ""}`}
      data-testid="feedback-item"
      data-id={it.id}
      data-category={it.category}
      data-part={it.body_part ?? ""}
      data-severity={it.severity}
      data-start={it.replay.learner_start}
      data-end={it.replay.learner_end}
      data-moment={it.learner_time}
    >
      {active && <span className="absolute inset-y-0 left-0 w-1 bg-lime" aria-hidden />}
      <div className="flex flex-col items-start gap-1 pt-0.5">
        <span className="font-mono text-sm text-ink">{clockTenths(it.learner_span[0])}</span>
        <span className={`inline-flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.14em] ${sev.text}`}>
          <span className={`size-1.5 rounded-full ${sev.dot}`} aria-hidden />
          {SEVERITY_LABEL[it.severity] ?? it.severity}
        </span>
      </div>
      <div className="min-w-0">
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
          {CATEGORY_LABEL[it.category] ?? it.category}
          {part && <span className="text-ink"> · {part}</span>}
          {it.section_title && <span> · {it.section_title}</span>}
        </p>
        <p className="mt-1 font-display text-base font-semibold leading-snug text-ink sm:text-lg" data-testid="feedback-message">
          {it.message}
        </p>
        {it.mirrored && it.reference_body_part && (
          <p className="mt-1 text-xs text-muted">Mirrors the dancer&apos;s {it.reference_body_part.replace("_", " ")}.</p>
        )}
      </div>
      <div className="col-span-2 flex gap-2 sm:col-span-1 sm:flex-col sm:items-end">
        <button
          type="button"
          onClick={() => onReplay(it, false)}
          data-testid="feedback-replay"
          aria-label={`Replay ${clockTenths(it.replay.learner_start)} to ${clockTenths(it.replay.learner_end)}: ${it.message}`}
          className={`inline-flex h-10 items-center gap-2 rounded-full border px-4 font-display text-[11px] font-semibold uppercase tracking-[0.12em] transition hover:-translate-y-0.5 ${isCorrection(it) || it.category === "positive" ? "border-lime/60 text-lime" : "border-line text-ink"}`}
        >
          <svg viewBox="0 0 24 24" className="size-3.5" aria-hidden>
            <path d="M7 4.5v15l13-7.5z" fill="currentColor" />
          </svg>
          Replay
        </button>
        <button
          type="button"
          onClick={() => onReplay(it, true)}
          data-testid="feedback-freeze"
          className="inline-flex h-10 items-center rounded-full border border-line px-4 text-xs text-muted transition hover:border-lime/60 hover:text-ink"
        >
          Pause on it
        </button>
      </div>
    </li>
  );
}

/** Colour key for the feedback skeleton (spec 20). */
export function OverlayLegend() {
  const rows: [string, string][] = [
    [LEVEL_COLOR.good, "close match"],
    [LEVEL_COLOR.moderate, "some difference"],
    [LEVEL_COLOR.off, "big, confident difference"],
    [LEVEL_COLOR.none, "not measured — not an error"],
  ];
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted" data-testid="overlay-legend" aria-label="Skeleton colours">
      {rows.map(([c, label]) => (
        <li key={label} className="flex items-center gap-1.5">
          <span className="h-1 w-4 rounded-full" style={{ background: c }} aria-hidden />
          {label}
        </li>
      ))}
    </ul>
  );
}
