import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CoachPanel } from "@/components/coach-panel";
import { DanceCardProgress, ScoreSpark } from "@/components/dance-progress";
import { compareText, deltaText, practiceHref, practiceNextLabel, relativeDay, ringValue, sparkPoints } from "@/lib/progress";
import type { CoachSummary, DanceProgress, HistoryEntry } from "@/lib/types";

const entry = (id: string, overall: number | null, segment_id: string | null = null): HistoryEntry => ({
  id,
  created_at: "2026-11-29T08:00:00+00:00",
  status: "analyzed",
  segment_id,
  target_title: segment_id ? "Section 2" : "Full dance",
  score_status: overall == null ? null : "scored",
  overall,
  components: null,
  version: overall == null ? null : "score-1",
  media_removed: false,
});

const coach = (over: Partial<CoachSummary> = {}): CoachSummary => ({
  version: "coach-1",
  status: "ready",
  headline: "Good attempt — a few things to tighten.",
  sentences: ["Your pose accuracy matched the reference well.", "Section 2 was your weakest section (70 vs 91 for Section 1)."],
  strongest_section: { id: "s1", title: "Section 1", start: 0, end: 7, score: 91 },
  weakest_section: { id: "s2", title: "Section 2", start: 7, end: 14, score: 70 },
  most_common: { category: "joint_angle", body_part: "right_arm", count: 2, item_id: "f1", message: "Raise your right arm.", learner_time: 8.4, label: "right arm positioning" },
  areas: [{ component: "timing", label: "timing", score: 60, lost: 11.1 }],
  best_pose: { learner_t: 3.2, ref_t: 3.0 },
  compare: { previous_id: "p0", previous_created_at: null, previous_overall: 70, delta: 12, direction: "up", components: { timing: 20 }, loose: false },
  practice_next: { segment_id: "s2", title: "Section 2", start: 7, end: 14, reason: "weakest_section", score: 70 },
  ...over,
});

describe("progress helpers", () => {
  it("links the next step to the practice page with the section preselected", () => {
    expect(practiceHref("p1", { segment_id: "s2" })).toBe("/studio/projects/p1/practice?section=s2");
    expect(practiceHref("p1", { segment_id: null })).toBe("/studio/projects/p1/practice");
    expect(practiceHref("p1", null)).toBe("/studio/projects/p1/practice");
  });

  it("words each next-step reason", () => {
    expect(practiceNextLabel({ segment_id: "s2", title: "Section 2", reason: "weakest_section" })).toBe("Practise weakest section · Section 2");
    expect(practiceNextLabel({ segment_id: "s2", title: "Section 2", reason: "same_target" })).toBe("Practise Section 2 again");
    expect(practiceNextLabel({ segment_id: null, title: "Full dance", reason: "retry" })).toBe("Record the full dance again");
    expect(practiceNextLabel(null)).toBe("Practise the full dance");
  });

  it("formats changes without inventing a zero", () => {
    expect(deltaText(12.4)).toBe("+12");
    expect(deltaText(-4.6)).toBe("−5");
    expect(deltaText(0.2)).toBe("±0");
    expect(deltaText(null)).toBeNull();
    expect(compareText(null)).toBeNull();
    expect(compareText(coach().compare)).toBe("+12 vs your last attempt (70)");
    expect(compareText({ ...coach().compare!, direction: "same", delta: 1 })).toBe("About the same as last time (70)");
  });

  it("ring and spark points only use stored numbers on a fixed 0–100 axis", () => {
    expect(ringValue({ sections_completed: 1, sections_total: 4 })).toBe(0.25);
    expect(ringValue({ sections_completed: 0, sections_total: 0 })).toBe(0);
    const pts = sparkPoints([entry("a", 50), entry("b", null), entry("c", 100)], 108, 58, 4);
    expect(pts.map((p) => p.entry.id)).toEqual(["a", "c"]); // unscored skipped, not drawn as 0
    expect(pts[0]).toMatchObject({ x: 4, y: 29 });
    expect(pts[1]).toMatchObject({ x: 104, y: 4 });
    expect(sparkPoints([entry("x", null)], 100, 40)).toEqual([]);
  });

  it("relative days", () => {
    const now = new Date("2026-11-29T12:00:00");
    expect(relativeDay("2026-11-29T01:00:00", now)).toBe("today");
    expect(relativeDay("2026-11-28T23:00:00", now)).toBe("yesterday");
    expect(relativeDay("2026-11-25T10:00:00", now)).toBe("4 days ago");
    expect(relativeDay(null, now)).toBeNull();
    expect(relativeDay("nope", now)).toBeNull();
  });
});

describe("CoachPanel", () => {
  it("shows the measured summary, comparison and the practise-weakest action", () => {
    const onSeek = vi.fn();
    render(<CoachPanel coach={coach()} projectId="p1" onSeek={onSeek} />);
    expect(screen.getByTestId("coach-headline")).toHaveTextContent("Good attempt");
    expect(screen.getByTestId("coach-compare")).toHaveTextContent("+12 vs your last attempt");
    expect(screen.getByTestId("coach-weakest")).toHaveTextContent("Section 2 · 70");
    const next = screen.getByTestId("practice-next");
    expect(next).toHaveAttribute("href", "/studio/projects/p1/practice?section=s2");
    expect(next).toHaveTextContent("Practise weakest section · Section 2");
    fireEvent.click(screen.getByTestId("coach-replay-common"));
    expect(onSeek).toHaveBeenCalledWith(8.4);
  });

  it("without a score: no numbers, a retry tip and the same target", () => {
    const c = coach({
      status: "no_score",
      headline: "Too few of your joints were visible to give a fair score.",
      sentences: ["Step back so your whole body, arms included, is in frame."],
      strongest_section: null,
      weakest_section: null,
      most_common: null,
      areas: [],
      best_pose: null,
      compare: null,
      practice_next: { segment_id: null, title: "Full dance", reason: "retry" },
    });
    render(<CoachPanel coach={c} projectId="p1" onSeek={() => {}} />);
    expect(screen.queryByTestId("coach-compare")).toBeNull();
    expect(screen.queryByTestId("coach-weakest")).toBeNull();
    expect(screen.getByTestId("practice-next")).toHaveTextContent("Record the full dance again");
    expect(screen.getByTestId("coach-panel").textContent ?? "").not.toMatch(/\d+\s*\/\s*100/);
  });
});

describe("dashboard pieces", () => {
  const dance = (over: Partial<DanceProgress> = {}): DanceProgress => ({
    project_id: "p1",
    title: "Girl",
    status: "analyzed",
    is_demo: true,
    has_poster: true,
    duration: 14,
    created_at: null,
    sections_total: 2,
    sections_completed: 1,
    attempts_total: 3,
    scored_total: 2,
    last_practiced_at: null,
    latest: entry("c", 88),
    best: entry("c", 88),
    full_dance: { attempts: 2, scored: 2, latest: entry("c", 88), best: entry("c", 88), change_since_first: 8, change_since_previous: 8 },
    sections: [],
    history: [entry("a", 80), entry("b", null, "s2"), entry("c", 88)],
    practice_next: null,
    ...over,
  });

  it("card shows ring, latest, best and attempts from stored data", () => {
    render(<DanceCardProgress p={dance()} />);
    expect(screen.getByTestId("sections-ring")).toHaveAccessibleName("1 of 2 sections learned");
    expect(screen.getByTestId("dance-latest")).toHaveTextContent("88");
    expect(screen.getByTestId("dance-best")).toHaveTextContent("88");
    expect(screen.getByTestId("dance-attempts")).toHaveTextContent("3");
    expect(screen.getByTestId("score-spark")).toHaveAttribute("data-points", "2");
  });

  it("an unpractised dance shows dashes, never zeros", () => {
    render(<DanceCardProgress p={dance({ attempts_total: 0, scored_total: 0, latest: null, best: null, history: [] })} />);
    expect(screen.getByTestId("dance-latest")).toHaveTextContent("—");
    expect(screen.queryByTestId("score-spark")).toBeNull();
    expect(screen.getByText("Not practised yet")).toBeInTheDocument();
  });

  it("spark renders nothing without scored attempts", () => {
    const { container } = render(<ScoreSpark entries={[entry("a", null)]} label="x" />);
    expect(container.firstChild).toBeNull();
  });
});
