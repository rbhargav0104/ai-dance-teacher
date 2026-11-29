// Pure helpers for the coach summary and progress dashboard (Outcome 9). They only word,
// format or lay out numbers the backend stored — nothing is computed into a score here.

import type { CoachCompare, DanceProgress, HistoryEntry, PracticeNext, Retention } from "./types";

export const RETENTION_OPTIONS: { value: Retention; label: string; detail: string }[] = [
  { value: "keep_until_deleted", label: "Keep until I delete", detail: "Attempt videos stay until you delete them." },
  { value: "30_days", label: "30 days", detail: "Attempt videos older than 30 days are removed. Scores and notes stay." },
  { value: "7_days", label: "7 days", detail: "Attempt videos older than 7 days are removed. Scores and notes stay." },
];

/** Where "Practise …" goes: the practice page with the section preselected (or the full dance). */
export function practiceHref(projectId: string, next: Pick<PracticeNext, "segment_id"> | null): string {
  const base = `/studio/projects/${encodeURIComponent(projectId)}/practice`;
  return next?.segment_id ? `${base}?section=${encodeURIComponent(next.segment_id)}` : base;
}

export function practiceNextLabel(next: PracticeNext | null): string {
  if (!next) return "Practise the full dance";
  const title = next.title ?? "this section";
  switch (next.reason) {
    case "weakest_section":
      return `Practise weakest section · ${title}`;
    case "lowest_section_score":
      return `Practise ${title} · lowest score`;
    case "untried_section":
      return `Practise ${title} · not tried yet`;
    case "next_unfinished_section":
      return `Practise ${title} · not marked learned`;
    case "same_target":
      return `Practise ${title} again`;
    case "retry":
      return `Record ${title === "Full dance" ? "the full dance" : title} again`;
    default:
      return "Practise the full dance";
  }
}

/** "+12", "−4", "±0" for a stored change; null → null (never "0" for a missing value). */
export function deltaText(d: number | null | undefined): string | null {
  if (d == null || !Number.isFinite(d)) return null;
  const r = Math.round(d);
  if (r === 0) return "±0";
  return r > 0 ? `+${r}` : `−${Math.abs(r)}`;
}

export function compareText(c: CoachCompare | null): string | null {
  if (!c) return null;
  if (c.direction === "same") return `About the same as last time (${Math.round(c.previous_overall)})`;
  return `${deltaText(c.delta)} vs your last attempt (${Math.round(c.previous_overall)})`;
}

/** Sections completed as a 0–1 ring value; no sections → 0. */
export function ringValue(p: Pick<DanceProgress, "sections_completed" | "sections_total">): number {
  return p.sections_total > 0 ? Math.min(1, p.sections_completed / p.sections_total) : 0;
}

export interface SparkPoint {
  x: number;
  y: number;
  entry: HistoryEntry;
}

/**
 * Chart points for scored attempts, in order, on a fixed 0–100 y-axis (so a 2-point wobble
 * never looks like a leap). Unscored attempts are skipped, not drawn as 0.
 */
export function sparkPoints(entries: HistoryEntry[], width: number, height: number, pad = 4): SparkPoint[] {
  const scored = entries.filter((e) => e.overall != null && Number.isFinite(e.overall));
  if (scored.length === 0) return [];
  const w = Math.max(1, width - 2 * pad);
  const h = Math.max(1, height - 2 * pad);
  return scored.map((entry, i) => ({
    x: pad + (scored.length === 1 ? w / 2 : (i / (scored.length - 1)) * w),
    y: pad + (1 - Math.max(0, Math.min(100, entry.overall as number)) / 100) * h,
    entry,
  }));
}

export function sparkPath(points: SparkPoint[]): string {
  return points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
}

/** "today", "yesterday", "3 days ago", else a short date. */
export function relativeDay(iso: string | null, now: Date = new Date()): string | null {
  if (!iso) return null;
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return null;
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const diff = Math.round((day(now) - day(t)) / 86_400_000);
  if (diff <= 0) return "today";
  if (diff === 1) return "yesterday";
  if (diff < 7) return `${diff} days ago`;
  return t.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
