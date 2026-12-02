"""Feedback rules (spec 19–20, Outcome 8) — pure maths on synthetic landmark sequences that go
through the production path (landmarks → features → stored payload → sequence → align →
score → feedback). They test the selection/wording/mirroring rules; the claims on real
footage live in fixtures/fixture_manifest.json `feedback_relations` (test_scoring_golden.py).
"""

from __future__ import annotations

import dataclasses
import json
import math
from typing import Any

import numpy as np
import pytest

from app.pose.alignment import COMPARE_ANGLES, align
from app.pose.feedback import (
    FEEDBACK_VERSION,
    FeedbackConfig,
    _angle_message,
    feedback,
    judged_angle_differences,
    learner_side,
    runs,
    segment_ratios,
)
from app.pose.scoring import score
from tests.test_alignment_math import REF, arm_angles, clip, lower_left_arm

Fb = dict[str, Any]
CORRECTION = ("high", "medium", "low")
SECTIONS = [
    {"id": "s1", "title": "Section 01", "start": 0.0, "end": 4.0},
    {"id": "s2", "title": "Section 02", "start": 4.0, "end": 8.0},
]


def fb_for(
    learner: Any,
    ref: Any = REF,
    *,
    report_patch: dict[str, Any] | None = None,
    cfg: FeedbackConfig | None = None,
    sections: Any = SECTIONS,
) -> Fb:
    a = align(ref, learner)
    rep = score(ref, learner, a, sections=sections)
    if report_patch:
        rep = {**rep, **report_patch}
    out: Fb = feedback(ref, learner, a, rep, sections=sections, cfg=cfg)
    assert out["version"] == FEEDBACK_VERSION == "feedback-2"
    return out


def corrections(fb: Fb) -> list[dict[str, Any]]:
    return [it for it in fb["items"] if it["severity"] in CORRECTION]


@pytest.fixture(scope="module")
def perfect() -> Fb:
    return fb_for(clip())


def test_identical_attempt_gets_praise_and_no_corrections(perfect: Fb) -> None:
    assert perfect["status"] == "ready" and perfect["confident"] is True
    assert corrections(perfect) == []
    pos = [it for it in perfect["items"] if it["category"] == "positive"]
    assert 1 <= len(pos) <= 2
    assert all(it["section_title"] in {"Section 01", "Section 02"} for it in pos)
    levels = {v for f in perfect["overlay"] for v in f["parts"].values()}
    assert "off" not in levels and "good" in levels
    assert perfect["summary"]["most_common"] is None


def test_lower_left_arm_is_one_clustered_left_arm_correction() -> None:
    fb = fb_for(clip(pose=lower_left_arm))
    arm = [it for it in corrections(fb) if it["body_part"] == "left_arm"]
    assert arm, fb["items"]
    shoulder = [it for it in arm if it["evidence"]["angle"] == "left_shoulder"]
    assert shoulder and "Lift your left arm higher" in shoulder[0]["message"]
    assert shoulder[0]["measured_delta"] < -20
    assert shoulder[0]["mirrored"] is False and shoulder[0]["reference_body_part"] == "left_arm"
    # Clustered: never one item per frame; capped density.
    assert len(corrections(fb)) <= FeedbackConfig().max_corrections
    assert all(it["body_part"] != "right_arm" for it in corrections(fb))
    # The overlay paints the learner's left arm, not the right, as different.
    left = [f["parts"]["left_arm"] for f in fb["overlay"]]
    right = [f["parts"]["right_arm"] for f in fb["overlay"]]
    assert left.count("off") + left.count("moderate") > right.count("off") + right.count("moderate")
    assert fb["summary"]["most_common"]["body_part"] == "left_arm"


def test_mirror_image_learner_is_told_about_their_own_right_arm() -> None:
    """A learner who copies the dance as a mirror image raises their RIGHT arm when the dancer
    raises her left. Their own right arm is the one to correct."""
    fb = fb_for(clip(pose=lower_left_arm, mirror=True))
    assert fb["mirrored"] is True
    arm = [it for it in corrections(fb) if it["category"] == "joint_angle"]
    assert arm
    assert {it["body_part"] for it in arm} == {"right_arm"}
    assert {it["reference_body_part"] for it in arm} == {"left_arm"}
    assert all(it["mirrored"] is True and "right" in it["message"] for it in arm)
    assert all(it["evidence"]["learner_angle"].startswith("right_") for it in arm)
    right = [f["parts"]["right_arm"] for f in fb["overlay"]]
    assert "off" in right or "moderate" in right


def test_bent_elbow_wording_and_direction() -> None:
    def bent(t: float) -> tuple[float, float, float, float]:
        la, ra, _, re = arm_angles(t)
        return la, ra, 100.0, re  # elbow bent to ~80° (reference 100–160°)

    fb = fb_for(clip(pose=bent))
    elbow = [it for it in corrections(fb) if it["evidence"].get("angle") == "left_elbow"]
    assert elbow and elbow[0]["measured_delta"] < 0
    assert elbow[0]["message"].startswith("Straighten your left elbow")


def test_torso_tilt_is_a_posture_item() -> None:
    fb = fb_for(clip(lean_deg=28.0))
    posture = [it for it in corrections(fb) if it["category"] == "posture"]
    assert posture and posture[0]["body_part"] == "torso"
    assert "upright" in posture[0]["message"]
    assert abs(posture[0]["measured_delta"]) >= 12


def test_freeze_is_one_held_still_item_not_angle_noise() -> None:
    def frozen_middle(t: float) -> tuple[float, float, float, float]:
        return arm_angles(min(t, 3.0) if t < 6.0 else t)

    fb = fb_for(clip(pose=frozen_middle))
    miss = [it for it in corrections(fb) if it["category"] == "missing_move"]
    assert miss and miss[0]["evidence"]["kind"] == "held_still"
    lo, hi = miss[0]["reference_span"]
    assert lo >= 2.5 and hi <= 6.7
    inside = [
        it
        for it in corrections(fb)
        if it["category"] != "missing_move"
        and it["reference_span"][0] >= lo
        and it["reference_span"][1] <= hi
    ]
    assert inside == []


def test_one_late_move_is_located_and_called_late() -> None:
    def late(t: float) -> float:
        if t < 3.0:
            return t
        if t < 4.0:
            return 3.0
        if t < 6.0:
            return t - 1.0
        return 5.0 + (t - 6.0) * 1.5

    fb = fb_for(clip(time_map=late))
    timing = [it for it in corrections(fb) if it["category"] == "timing"]
    assert timing, fb["items"]
    hit = [it for it in timing if it["reference_span"][0] <= 5.0 and it["reference_span"][1] >= 3.5]
    assert hit and hit[0]["measured_delta"] > 0.3 and "late" in hit[0]["message"]


def test_consistently_late_start_is_one_global_timing_item() -> None:
    fb = fb_for(clip(time_map=lambda t: max(0.0, t - 0.5)))
    timing = [it for it in corrections(fb) if it["category"] == "timing"]
    assert len(timing) == 1
    assert 0.35 <= timing[0]["measured_delta"] <= 0.65
    assert "behind" in timing[0]["message"]


@pytest.mark.parametrize(("speed", "word"), [(1.2, "faster"), (0.8, "slower")])
def test_tempo_direction(speed: float, word: str) -> None:
    fb = fb_for(clip(seconds=8.0 / speed, time_map=lambda t: t * speed))
    tempo = [it for it in corrections(fb) if it["category"] == "tempo"]
    assert tempo and word in tempo[0]["message"], fb["items"]


def test_untracked_moment_is_a_note_never_a_correction() -> None:
    fb = fb_for(clip(missing=(3.0, 5.0)))
    assert corrections(fb) == []
    notes = [n for n in fb["notes"] if n["category"] == "tracking"]
    assert notes and notes[0]["severity"] == "info"
    lo, hi = notes[0]["reference_span"]
    assert lo <= 3.2 and hi >= 4.8
    gray = [f for f in fb["overlay"] if 3.2 <= f["ref_t"] <= 4.8]
    assert gray and all(v is None for f in gray for v in f["parts"].values())


def test_low_confidence_report_has_no_red_no_high_and_no_praise() -> None:
    fb = fb_for(clip(pose=lower_left_arm), report_patch={"status": "qualified"})
    assert fb["confident"] is False
    assert all(it["severity"] != "high" for it in fb["items"])
    assert all(it["category"] != "positive" for it in fb["items"])
    assert "off" not in {v for f in fb["overlay"] for v in f["parts"].values()}
    assert corrections(fb)  # still told, just not as a confident red flag


@pytest.mark.parametrize("status", ["suppressed", "not_scored"])
def test_no_feedback_without_a_reliable_score(status: str) -> None:
    fb = fb_for(clip(pose=lower_left_arm), report_patch={"status": status, "reason": "x"})
    assert fb["status"] == "unavailable"
    assert fb["items"] == [] and fb["overlay"] == [] and fb["notes"] == []


def test_density_cap_keeps_the_most_important() -> None:
    def everything_wrong(t: float) -> tuple[float, float, float, float]:
        la, ra, le, re = arm_angles(t)
        return la * 0.4, 150 - ra, 120.0, 90.0

    full = fb_for(clip(pose=everything_wrong, lean_deg=20.0))
    capped = fb_for(
        clip(pose=everything_wrong, lean_deg=20.0), cfg=FeedbackConfig(max_corrections=2)
    )
    assert len(corrections(full)) > 2
    assert len(corrections(capped)) == 2
    assert capped["summary"]["dropped_for_density"] >= 1
    sev = {"high": 3, "medium": 2}
    worst_full = max(sev[it["severity"]] for it in corrections(full))
    assert max(sev[it["severity"]] for it in corrections(capped)) == worst_full


def test_items_carry_every_spec_field_and_replay_window() -> None:
    fb = fb_for(clip(pose=lower_left_arm))
    for it in fb["items"]:
        for k in (
            "category",
            "body_part",
            "reference_time",
            "learner_time",
            "measured_delta",
            "severity",
            "evidence",
            "section_id",
            "replay",
            "message",
        ):
            assert k in it, k
        rp = it["replay"]
        assert rp["learner_start"] <= it["learner_time"] <= rp["learner_end"]
        assert rp["reference_start"] <= it["reference_time"] <= rp["reference_end"]
        assert it["section_id"] in {"s1", "s2"}
    secs = fb["sections"]
    assert [s["id"] for s in secs] == ["s1", "s2"]
    assert sum(s["corrections"] for s in secs) == len(corrections(fb))


def test_feedback_is_deterministic_and_json_ready() -> None:
    a = fb_for(clip(pose=lower_left_arm))
    b = fb_for(clip(pose=lower_left_arm))
    assert json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)
    assert "NaN" not in json.dumps(a)


def test_runs_cluster_merge_and_drop_blips() -> None:
    import numpy as np

    t = np.arange(24) / 12.0
    f = np.zeros(24, dtype=bool)
    f[2:6] = True  # 4 frames
    f[8:10] = True  # 2 frames, 0.17 s after → merged into the first run
    f[20] = True  # isolated blip → dropped
    out = runs(t, f, merge_gap_s=0.25, min_s=0.33, min_frames=3)
    assert out == [(2, 9)]


def test_side_mapping_and_wording_helpers() -> None:
    assert learner_side("left_arm", True) == "right_arm"
    assert learner_side("right_leg", True) == "left_leg"
    assert learner_side("torso", True) == "torso"
    assert learner_side("left_arm", False) == "left_arm"
    assert _angle_message("left_shoulder", -31, "left").startswith("Lift your left arm")
    assert "about 30°" in _angle_message("left_shoulder", -31, "left")
    assert _angle_message("right_shoulder", 40, "right").startswith("Lower your right arm")
    assert _angle_message("left_knee", 25, "left").startswith("Bend your left knee")
    big = _angle_message("left_elbow", -140, "left")
    assert "over 90°" in big and "140" not in big  # no precise-looking huge numbers
    assert not math.isnan(FeedbackConfig().angle_min_deg)


def test_no_angle_correction_right_beside_an_untracked_span() -> None:
    """Tracking degrades just before it is lost, so runs touching an untracked span are not
    trusted (a clean re-encode produced 50–70° elbow runs there on the CI runner)."""
    fb = fb_for(clip(pose=lower_left_arm, missing=(3.0, 5.0)))
    notes = [n["reference_span"] for n in fb["notes"]]
    assert notes
    for it in corrections(fb):
        if it["category"] in ("joint_angle", "posture"):
            lo, hi = it["reference_span"]
            for a, b in notes:
                assert hi <= a - 0.5 + 1e-6 or lo >= b + 0.5 - 1e-6, (it["reference_span"], notes)
    assert any(it["body_part"] == "left_arm" for it in corrections(fb))  # still told elsewhere


# --- feedback-2: which joint angles can be judged (judged_angle_differences) --------------


def _bent_left_elbow(t: float) -> tuple[float, float, float, float]:
    la, ra, le, re = arm_angles(t)
    return la, ra, (le + 70.0 if 2.0 <= t < 5.0 else le), re


def _elbow_items(fb: Fb, lo: float, hi: float) -> list[dict[str, Any]]:
    return [
        it
        for it in corrections(fb)
        if it["category"] == "joint_angle"
        and it["evidence"].get("angle") == "left_elbow"
        and it["reference_span"][1] > lo
        and it["reference_span"][0] < hi
    ]


def test_a_bend_seen_in_full_is_corrected_but_not_when_the_forearm_points_at_the_camera() -> None:
    """Full-body clip, real footage: where a forearm points at the camera its picture length
    shrinks and the 2-D elbow angle swings 40–90° with a few pixels of noise (six false arm
    corrections on a re-encode of the reference). Such moments are not judged by angle."""
    seen = fb_for(clip(pose=_bent_left_elbow))
    assert _elbow_items(seen, 2.0, 5.0)  # the control: same bend, forearm in full view
    hidden = fb_for(clip(pose=_bent_left_elbow, l_forearm=lambda t: 0.3 if 2.0 <= t < 5.0 else 1.0))
    assert not _elbow_items(hidden, 2.0, 5.0)
    # Not judged ≠ judged good: the overlay still shows the arm off by position.
    lv = [f["parts"]["left_arm"] for f in hidden["overlay"] if 2.5 <= f["ref_t"] < 4.5]
    assert "off" in lv or "moderate" in lv


def _fast_sweep(t: float) -> tuple[float, float, float, float]:
    la = 20 + 140 * (0.5 - 0.5 * math.cos(2 * math.pi * t / 1.0))  # up to ~440°/s
    return la, 30.0, 20.0, 10.0


@pytest.mark.parametrize(("delay", "judged_small"), [(0.15, True), (0.5, False)])
def test_a_fast_sweep_a_moment_late_is_timing_not_shape(delay: float, judged_small: bool) -> None:
    ref = clip(pose=_fast_sweep)
    late = clip(pose=_fast_sweep, time_map=lambda t: t - delay)
    rep = np.arange(len(ref))  # compare equal times: lateness stays in the pair
    raw = np.abs(late.angles - ref.angles)[:, COMPARE_ANGLES.index("left_shoulder")]
    judged = judged_angle_differences(ref, late, rep, FeedbackConfig())
    j = np.abs(judged[:, COMPARE_ANGLES.index("left_shoulder")])
    assert np.nanmax(raw[24:]) > 40  # the raw 2-D difference looks like a big shape error
    if judged_small:  # within ±0.25 s the shapes match: nothing for shape feedback
        assert np.nanmax(j[24:]) < 5
    else:  # half a second late is beyond the tolerance and still measured
        assert np.nanmax(j[24:]) > 40


def test_an_angle_beside_a_lost_limb_is_not_judged() -> None:
    ref = clip()
    angles = ref.angles.copy()
    a = COMPARE_ANGLES.index("right_elbow")
    angles[48, a] = np.nan  # right elbow lost for one frame at 4.0 s
    learner = dataclasses.replace(ref, angles=angles)
    judged = judged_angle_differences(ref, learner, np.arange(len(ref)), FeedbackConfig())
    t = ref.times
    near = np.abs(t - 4.0) <= 0.25 + 1e-6
    assert np.isnan(judged[near, a]).all()
    assert np.isfinite(judged[~near, a]).all()  # everything else is judged
    assert np.isfinite(judged[near, COMPARE_ANGLES.index("left_elbow")]).all()  # other joints too


def test_segment_ratios_are_body_size_free() -> None:
    small, big = clip(s=0.03), clip(s=0.09)
    rs, rb = segment_ratios(small, 90.0), segment_ratios(big, 90.0)
    assert np.nanmax(np.abs(rs - rb)) < 0.05
    short = segment_ratios(clip(l_forearm=lambda t: 0.3 if t < 2.0 else 1.0), 90.0)
    e = COMPARE_ANGLES.index("left_elbow")
    assert np.nanmax(short[:20, e]) < 0.4 and np.nanmin(short[30:, e]) > 0.9
