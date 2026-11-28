// Pure helpers for the measured feedback (Outcome 8). The backend decides every item and every
// overlay colour from measured differences; this file only orders, labels and looks them up.

import type { Feedback, FeedbackItem, OverlayFrame, OverlayLevel } from "./types";

export const CATEGORY_LABEL: Record<string, string> = {
  joint_angle: "Joint angle",
  posture: "Posture",
  timing: "Timing",
  tempo: "Pace",
  missing_move: "Missed move",
  positive: "Nice work",
  tracking: "Not judged",
};

export const SEVERITY_LABEL: Record<string, string> = {
  high: "Big difference",
  medium: "Worth fixing",
  low: "Small",
  positive: "Measured match",
  info: "Tracking",
};

export const PART_LABEL: Record<string, string> = {
  left_arm: "Your left arm",
  right_arm: "Your right arm",
  torso: "Your upper body",
  left_leg: "Your left leg",
  right_leg: "Your right leg",
};

/** Overlay colours (spec 20): green close, yellow moderate, red substantial, grey unmeasured. */
export const LEVEL_COLOR: Record<"good" | "moderate" | "off" | "none", string> = {
  good: "#7ee081",
  moderate: "#f5d04b",
  off: "#ff5d5d",
  none: "rgba(160, 166, 156, 0.55)",
};

export function isCorrection(it: FeedbackItem): boolean {
  return it.severity === "high" || it.severity === "medium" || it.severity === "low";
}

/** Corrections and positives in the order they happen in the attempt. */
export function timeline(fb: Feedback): FeedbackItem[] {
  return [...fb.items].sort((a, b) => a.learner_time - b.learner_time || a.id.localeCompare(b.id));
}

export function hasFeedback(fb: Feedback | null | undefined): fb is Feedback {
  return Boolean(fb && fb.status === "ready");
}

/** Overlay frame whose learner time is nearest to t (frames are sorted by reference time and
 * the alignment is monotonic, so learner time is non-decreasing). Null beyond half a step. */
export function overlayAt(frames: OverlayFrame[], t: number): OverlayFrame | null {
  if (!frames.length) return null;
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].learner_t < t) lo = mid + 1;
    else hi = mid;
  }
  let best = lo;
  if (lo > 0 && Math.abs(frames[lo - 1].learner_t - t) <= Math.abs(frames[lo].learner_t - t)) best = lo - 1;
  const step = frames.length > 1 ? Math.max(1 / 12, (frames[frames.length - 1].learner_t - frames[0].learner_t) / (frames.length - 1)) : 1 / 12;
  return Math.abs(frames[best].learner_t - t) <= Math.max(step, 0.25) ? frames[best] : null;
}

// MediaPipe landmark indices → body part (the LEARNER's own anatomical sides).
const ARM_L = new Set([11, 13, 15, 17, 19, 21]);
const ARM_R = new Set([12, 14, 16, 18, 20, 22]);
const LEG_L = new Set([23, 25, 27, 29, 31]);
const LEG_R = new Set([24, 26, 28, 30, 32]);

/** Body part of a skeleton bone, or null for bones the feedback doesn't judge (face). */
export function bonePart(a: number, b: number): string | null {
  const both = (s: Set<number>) => s.has(a) && s.has(b);
  if ((a === 11 && b === 12) || (a === 12 && b === 11) || (a === 23 && b === 24) || (a === 24 && b === 23)) return "torso";
  if ((a === 11 && b === 23) || (a === 23 && b === 11) || (a === 12 && b === 24) || (a === 24 && b === 12)) return "torso";
  if (both(ARM_L)) return "left_arm";
  if (both(ARM_R)) return "right_arm";
  if (both(LEG_L)) return "left_leg";
  if (both(LEG_R)) return "right_leg";
  return null;
}

/** Colour of a bone at attempt time t, or null to keep the default skeleton colour. */
export function boneColor(frames: OverlayFrame[], t: number, a: number, b: number): string | null {
  const part = bonePart(a, b);
  if (!part) return null;
  const f = overlayAt(frames, t);
  if (!f) return null;
  const lvl: OverlayLevel | undefined = f.parts[part];
  if (lvl === undefined) return null;
  return LEVEL_COLOR[lvl ?? "none"];
}

/** Where a replay should stop. Pauses on the compared moment when `freeze` is set. */
export function replayStop(it: FeedbackItem, freeze: boolean): number {
  return freeze ? it.learner_time : it.replay.learner_end;
}

export function mirrorNote(fb: Feedback): string | null {
  if (!fb.mirrored) return null;
  return "You danced this as a mirror image of the dancer, so “left” and “right” here mean your own left and right.";
}

export function summaryLine(fb: Feedback): string {
  const n = fb.summary.corrections;
  const pos = fb.summary.positives;
  if (n === 0 && pos > 0) return "No measured corrections — here’s what you matched well.";
  if (n === 0) return "No measured corrections in the parts we could compare.";
  return `${n} measured correction${n === 1 ? "" : "s"}, in the order they happen.`;
}
