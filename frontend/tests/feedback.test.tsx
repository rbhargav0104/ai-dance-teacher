import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { FeedbackPanel } from "@/components/feedback-panel";
import { LEVEL_COLOR, boneColor, bonePart, hasFeedback, overlayAt, replayStop, summaryLine, timeline } from "@/lib/feedback";
import type { Feedback, FeedbackItem, OverlayFrame } from "@/lib/types";

function item(over: Partial<FeedbackItem> = {}): FeedbackItem {
  return {
    id: "f1",
    category: "joint_angle",
    body_part: "right_arm",
    reference_body_part: "left_arm",
    mirrored: true,
    severity: "medium",
    message: "Straighten your right elbow more — about 75° straighter.",
    measured_delta: -77,
    unit: "deg",
    reference_time: 4.3,
    learner_time: 4.4,
    reference_span: [4.1, 4.6],
    learner_span: [4.0, 4.7],
    replay: { learner_start: 3.0, learner_end: 5.7, reference_start: 3.1, reference_end: 5.6 },
    section_id: "s1",
    section_title: "Section 01",
    evidence: { angle: "left_elbow" },
    ...over,
  };
}

function overlay(): OverlayFrame[] {
  return [0, 1, 2, 3, 4].map((k) => ({
    ref_t: k / 12,
    learner_t: k / 12 + 0.5,
    parts: { left_arm: k === 2 ? "off" : "good", right_arm: null, torso: "moderate", left_leg: null, right_leg: null },
  }));
}

function fb(over: Partial<Feedback> = {}): Feedback {
  return {
    version: "feedback-1",
    status: "ready",
    confident: true,
    mirrored: true,
    items: [
      item({ id: "f2", category: "positive", severity: "positive", body_part: null, reference_body_part: null, mirrored: false, learner_time: 9, learner_span: [7, 13], message: "Great timing and shapes in Section 02 — you matched the dancer closely." }),
      item(),
    ],
    notes: [item({ id: "n1", category: "tracking", severity: "info", body_part: null, message: "We couldn't see you clearly here, so this moment isn't judged." })],
    sections: [
      { id: "s1", title: "Section 01", start: 0, end: 6.9, corrections: 1, positives: 0, top_item_id: "f1", score: 90 },
      { id: "s2", title: "Section 02", start: 6.9, end: 14, corrections: 0, positives: 1, top_item_id: null, score: 97 },
    ],
    overlay: overlay(),
    summary: { corrections: 1, positives: 1, most_common: { category: "joint_angle", body_part: "right_arm", count: 1, item_id: "f1" } },
    ...over,
  };
}

describe("feedback helpers", () => {
  it("orders items by when they happen in the attempt", () => {
    expect(timeline(fb()).map((i) => i.id)).toEqual(["f1", "f2"]);
  });

  it("finds the overlay frame nearest to the attempt time, none far outside", () => {
    const f = overlay();
    expect(overlayAt(f, 0.5 + 2 / 12)?.parts.left_arm).toBe("off");
    expect(overlayAt(f, 0.5 + 2.4 / 12)?.parts.left_arm).toBe("off");
    expect(overlayAt(f, 0.5)?.parts.left_arm).toBe("good");
    expect(overlayAt(f, 3)).toBeNull();
    expect(overlayAt([], 1)).toBeNull();
  });

  it("maps bones to the learner's own body parts", () => {
    expect(bonePart(11, 13)).toBe("left_arm");
    expect(bonePart(14, 16)).toBe("right_arm");
    expect(bonePart(11, 12)).toBe("torso");
    expect(bonePart(24, 12)).toBe("torso");
    expect(bonePart(23, 25)).toBe("left_leg");
    expect(bonePart(0, 2)).toBeNull(); // face is not judged
  });

  it("colours judged bones and greys unmeasured ones, never inventing a level", () => {
    const f = overlay();
    const t = 0.5 + 2 / 12;
    expect(boneColor(f, t, 11, 13)).toBe(LEVEL_COLOR.off);
    expect(boneColor(f, t, 12, 14)).toBe(LEVEL_COLOR.none);
    expect(boneColor(f, t, 11, 12)).toBe(LEVEL_COLOR.moderate);
    expect(boneColor(f, t, 0, 2)).toBeNull();
    expect(boneColor(f, 30, 11, 13)).toBeNull(); // outside the compared window → default colour
  });

  it("replays to the end of the window, or pauses on the compared moment", () => {
    expect(replayStop(item(), false)).toBe(5.7);
    expect(replayStop(item(), true)).toBe(4.4);
  });

  it("summarises honestly", () => {
    expect(summaryLine(fb())).toContain("1 measured correction");
    expect(summaryLine(fb({ summary: { corrections: 0, positives: 2, most_common: null } }))).toContain("No measured corrections");
    expect(hasFeedback(fb({ status: "unavailable" }))).toBe(false);
    expect(hasFeedback(undefined)).toBe(false);
  });
});

describe("FeedbackPanel", () => {
  it("lists measured notes with the learner's own side and replays them", () => {
    const onReplay = vi.fn();
    render(<FeedbackPanel feedback={fb()} activeId={null} onReplay={onReplay} />);
    expect(screen.getByTestId("feedback-mirror-note")).toHaveTextContent("your own left and right");
    const rows = screen.getAllByTestId("feedback-item");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute("data-part", "right_arm");
    expect(rows[0]).toHaveTextContent("Your right arm");
    expect(rows[0]).toHaveTextContent("Mirrors the dancer's left arm");
    fireEvent.click(screen.getAllByTestId("feedback-replay")[0]);
    expect(onReplay).toHaveBeenCalledWith(expect.objectContaining({ id: "f1" }), false);
    fireEvent.click(screen.getAllByTestId("feedback-freeze")[0]);
    expect(onReplay).toHaveBeenLastCalledWith(expect.objectContaining({ id: "f1" }), true);
    expect(screen.getByTestId("feedback-sections")).toHaveTextContent("1 to fix");
    expect(screen.getByTestId("feedback-sections")).toHaveTextContent("matched well");
    fireEvent.click(screen.getByTestId("feedback-notes-toggle"));
    expect(screen.getByTestId("feedback-notes")).toHaveTextContent("couldn't see you");
  });

  it("says why there are no notes instead of inventing any", () => {
    render(
      <FeedbackPanel
        feedback={fb({ status: "unavailable", items: [], notes: [], overlay: [], message: "There's no reliable comparison to give feedback on yet." })}
        activeId={null}
        onReplay={() => {}}
      />,
    );
    expect(screen.getByTestId("feedback-unavailable")).toHaveTextContent("no reliable comparison");
    expect(screen.queryByTestId("feedback-item")).toBeNull();
  });

  it("shows an empty state when nothing needs fixing", () => {
    render(<FeedbackPanel feedback={fb({ items: [], notes: [], mirrored: false, summary: { corrections: 0, positives: 0, most_common: null } })} activeId={null} onReplay={() => {}} />);
    expect(screen.getByTestId("feedback-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("feedback-mirror-note")).toBeNull();
  });
});
