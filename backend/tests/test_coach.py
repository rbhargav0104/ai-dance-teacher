"""Pure AI-coach summary rules (app.pose.coach): every sentence traces to a measured field,
no numbers without a score, honest comparison with the previous attempt."""

from __future__ import annotations

import copy
from typing import Any

from app.pose.coach import COACH_VERSION, coach, compare, lost_points, section_extremes

FULL = {"segment_id": None, "title": "Full dance", "start": 0.0, "end": 14.0}
SECS = [
    {"id": "s1", "title": "Section 1", "start": 0.0, "end": 7.0},
    {"id": "s2", "title": "Section 2", "start": 7.0, "end": 14.0},
]


def report(**over: Any) -> dict[str, Any]:
    r: dict[str, Any] = {
        "version": "score-1",
        "status": "scored",
        "overall": 82.0,
        "components": {
            "pose": 95.0,
            "timing": 60.0,
            "sequence": 92.0,
            "joint_angles": 75.0,
            "rhythm": None,
        },
        "weights_used": {"pose": 0.333, "timing": 0.278, "sequence": 0.222, "joint_angles": 0.167},
        "sections": [
            {
                "id": "s1",
                "title": "Section 1",
                "start": 0.0,
                "end": 7.0,
                "status": "scored",
                "overall": 91.0,
            },
            {
                "id": "s2",
                "title": "Section 2",
                "start": 7.0,
                "end": 14.0,
                "status": "scored",
                "overall": 70.0,
            },
        ],  # fmt: skip
        "moments": {"worst": [], "best": {"learner_t": 3.2, "ref_t": 3.0}},
        "feedback": {
            "items": [
                {
                    "id": "f1",
                    "category": "joint_angle",
                    "body_part": "right_arm",
                    "message": "Raise your right arm higher.",
                    "learner_time": 8.4,
                },
                {
                    "id": "f2",
                    "category": "joint_angle",
                    "body_part": "right_arm",
                    "message": "Raise your right arm higher.",
                    "learner_time": 11.0,
                },
            ],  # fmt: skip
            "summary": {
                "most_common": {
                    "category": "joint_angle",
                    "body_part": "right_arm",
                    "count": 2,
                    "item_id": "f1",
                }
            },
        },
    }
    r.update(over)
    return r


def test_scored_summary_names_measured_strengths_losses_and_weakest_section() -> None:
    c = coach(report(), target=FULL, sections=SECS)
    assert c["version"] == COACH_VERSION and c["status"] == "ready"
    text = " ".join(c["sentences"])
    assert "pose accuracy and sequence matched the reference well" in text
    # timing costs 0.278×40 = 11.1, joint angles 0.167×25 = 4.2 → timing first.
    assert "lost points came from timing, joint angles and right arm positioning" in text
    assert "Section 2 was your weakest section (70 vs 91 for Section 1)" in text
    assert "Most common correction (2 times): Raise your right arm higher." in text
    assert c["weakest_section"]["id"] == "s2" and c["strongest_section"]["id"] == "s1"
    assert c["practice_next"] == {
        "segment_id": "s2", "title": "Section 2", "start": 7.0, "end": 14.0,
        "reason": "weakest_section", "score": 70.0,
    }  # fmt: skip
    assert [a["component"] for a in c["areas"]] == ["timing", "joint_angles"]
    assert c["best_pose"] == {"learner_t": 3.2, "ref_t": 3.0}
    assert c["most_common"]["learner_time"] == 8.4
    assert c["compare"] is None  # no previous attempt → no comparison claim


def test_lost_points_use_the_weights_actually_used() -> None:
    lp = dict(lost_points(report()))
    assert lp["timing"] == round(0.278 * 40, 2) and "rhythm" not in lp


def test_no_numbers_without_a_score() -> None:
    for status, reason in [
        ("suppressed", "too_few_visible_joints"),
        ("not_scored", "reference_immobile"),
    ]:
        r = report(status=status, reason=reason, overall=None, message="Too few joints.")
        c = coach(r, target=FULL, sections=SECS)
        assert c["status"] == "no_score"
        assert c["compare"] is None and c["areas"] == [] and c["weakest_section"] is None
        assert not any(ch.isdigit() for ch in " ".join(c["sentences"]) + c["headline"])
        assert c["practice_next"]["reason"] == "retry"
    c = coach(report(status="suppressed", reason="too_few_visible_joints", overall=None),
              target=FULL)  # fmt: skip
    assert "whole body" in c["tip"]


def test_qualified_is_marked_loose() -> None:
    c = coach(report(status="qualified"), target=FULL, sections=SECS)
    assert "loosely" in c["headline"]


def test_weakest_section_needs_two_scored_sections_and_a_real_gap() -> None:
    r = report()
    assert section_extremes(r["sections"])[1]["id"] == "s2"
    close = copy.deepcopy(r)
    close["sections"][1]["overall"] = 89.5  # within SECTION_GAP of 91
    assert section_extremes(close["sections"]) == (None, None)
    c = coach(close, target=FULL, sections=SECS)
    assert c["weakest_section"] is None and c["practice_next"]["reason"] == "full_dance"
    one = copy.deepcopy(r)
    one["sections"][1]["status"] = "insufficient"
    assert section_extremes(one["sections"]) == (None, None)


def test_weakest_section_that_no_longer_exists_falls_back_to_full_dance() -> None:
    c = coach(report(), target=FULL, sections=[SECS[0]])
    assert c["practice_next"]["reason"] == "full_dance"


def test_section_attempt_practises_the_same_section_again() -> None:
    t = {"segment_id": "s2", "title": "Section 2", "start": 7.0, "end": 14.0}
    c = coach(report(sections=[]), target=t, sections=SECS)
    assert c["practice_next"]["segment_id"] == "s2"
    assert c["practice_next"]["reason"] == "same_target"


def prev(overall: float, **over: Any) -> dict[str, Any]:
    p = {
        "id": "p0", "created_at": "2026-11-28T10:00:00+00:00", "overall": overall,
        "status": "scored", "version": "score-1",
        "components": {"pose": 94.0, "timing": 40.0, "sequence": 91.0, "joint_angles": 74.0},
    }  # fmt: skip
    p.update(over)
    return p


def test_compare_with_previous_attempt() -> None:
    cm = compare(report(), prev(70.0))
    assert cm is not None and cm["delta"] == 12.0 and cm["direction"] == "up"
    assert cm["components"]["timing"] == 20.0 and "rhythm" not in cm["components"]
    text = " ".join(coach(report(), target=FULL, previous=prev(70.0), sections=SECS)["sentences"])
    assert "12 points up on your last attempt, mostly from timing." in text
    down = compare(report(), prev(90.0, components={"timing": 80.0}))
    assert down is not None and down["direction"] == "down"
    # Within measurement noise → "about the same", never a fake improvement.
    same = coach(report(), target=FULL, previous=prev(80.5), sections=SECS)
    assert same["compare"]["direction"] == "same"
    assert "about the same" in " ".join(same["sentences"])


def test_compare_refuses_incomparable_attempts() -> None:
    assert compare(report(), prev(70.0, version="score-0")) is None
    assert compare(report(), prev(70.0, status="suppressed")) is None
    assert compare(report(), {**prev(70.0), "overall": None}) is None
    assert compare(report(status="suppressed", overall=None), prev(70.0)) is None
    q = compare(report(status="qualified"), prev(70.0))
    assert q is not None and q["loose"] is True


def test_deterministic() -> None:
    a = coach(report(), target=FULL, previous=prev(70.0), sections=SECS)
    b = coach(copy.deepcopy(report()), target=FULL, previous=prev(70.0), sections=SECS)
    assert a == b


def test_headline_bands_follow_the_overall() -> None:
    assert coach(report(overall=95.0), target=FULL)["headline"].startswith("Close match")
    assert coach(report(overall=80.0), target=FULL)["headline"].startswith("Good attempt")
    assert coach(report(overall=60.0), target=FULL)["headline"].startswith("On the way")
    assert coach(report(overall=20.0), target=FULL)["headline"].startswith("This differs")


def test_all_components_strong_says_so_without_inventing_a_weak_spot() -> None:
    r = report(
        components={"pose": 97.0, "timing": 96.0, "sequence": 99.0, "joint_angles": 95.0},
        feedback={"items": [], "summary": {"most_common": None}},
        sections=[],
    )
    c = coach(r, target=FULL)
    assert c["areas"] == [] and c["most_common"] is None
    assert not any("lost points" in s for s in c["sentences"])
