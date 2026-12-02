"""Timestamped, actionable feedback from measured differences (spec 19–20, Outcome 8).

Pure and deterministic. Inputs are exactly what the versioned scorer used: the two stored
comparison sequences, the `align-2` alignment and the `score-1` report. Every item is a
cluster of *measured* per-pair differences (joint angles, torso lean, timestamps, motion
energy) with its evidence, never a template picked at random. No language model is involved.

Rules (spec 19 "Feedback selection rules"):

* a correction needs a sustained run (≥ `min_run_s`) of the same-signed difference above a
  threshold; nearby runs merge, so one mistake is one item, not one per frame;
* untracked moments are never corrections (they are listed as "couldn't see you" notes);
  a missed/frozen passage subsumes the angle and timing differences inside it;
* density is capped and ranked by severity × size × duration; positives only when the
  score is confident (status `scored`) and the stretch was clean;
* language is approximate ("about 30°") because monocular depth and angles are estimates;
* left/right are named in the LEARNER's own body terms. When the alignment compared the
  attempt as a mirror image, the learner's right arm is the one that copied the dancer's left,
  so the reference-side label is swapped (and both are stored).

The overlay timeline colours each learner body part per matched moment:
good / moderate / off, or null (unmeasured — grey, never an error). Red ("off") is withheld
when the score itself is only qualified (low confidence).
"""

from __future__ import annotations

import math
import warnings
from collections.abc import Sequence
from dataclasses import asdict, dataclass
from typing import Any

import numpy as np
from numpy.typing import NDArray

from app.pose import landmarks as LM
from app.pose.alignment import COMPARE_ANGLES, COMPARE_JOINTS, AlignConfig, AlignSeq, downsample
from app.pose.scoring import (
    BODY_PARTS,
    PairDetails,
    alignment_stride,
    pair_details,
    rebuild_learner,
)

FloatArray = NDArray[np.float64]
BoolArray = NDArray[np.bool_]

# feedback-2: joint angles are judged only where a 2-D angle can be trusted
# (judged_angle_differences: foreshortening, tracking edges, ±0.25 s time tolerance).
FEEDBACK_VERSION = "feedback-2"

SEVERITY_RANK = {"high": 3, "medium": 2, "low": 1, "positive": 0, "info": -1}

# Angle name → (body part, joint word) in reference-side terms.
_ANGLE_PART = {
    "left_elbow": ("left_arm", "elbow"),
    "right_elbow": ("right_arm", "elbow"),
    "left_shoulder": ("left_arm", "shoulder"),
    "right_shoulder": ("right_arm", "shoulder"),
    "left_hip": ("left_leg", "hip"),
    "right_hip": ("right_leg", "hip"),
    "left_knee": ("left_leg", "knee"),
    "right_knee": ("right_leg", "knee"),
}
# Angles that belong to each body part (for the overlay colour).
_PART_ANGLES: dict[str, tuple[int, ...]] = {
    part: tuple(i for i, a in enumerate(COMPARE_ANGLES) if _ANGLE_PART[a][0] == part)
    for part in BODY_PARTS
}


@dataclass(frozen=True)
class FeedbackConfig:
    # Joint angles (spec 19 suggests 18° / 35°; a clean re-encode of the reference shows
    # isolated 15–18° readings near untracked moments, so a correction starts at 20°).
    angle_min_deg: float = 20.0
    angle_high_deg: float = 35.0
    # Which angles can be judged (feedback-2, see judged_angle_differences).
    min_segment_share: float = 0.5
    full_length_percentile: float = 90.0
    angle_gap_pad_s: float = 0.25
    angle_time_tolerance_s: float = 0.25
    # Torso lean (image-plane sideways lean; forward/back depth is not judged).
    lean_min_deg: float = 12.0
    lean_high_deg: float = 25.0
    # Clustering.
    min_run_s: float = 0.33
    min_run_frames: int = 3
    merge_gap_s: float = 0.5
    smooth_frames: int = 3  # running median over ~0.25 s at 12 fps
    # Timing.
    timing_global_min_s: float = 0.2
    timing_global_high_s: float = 0.5
    timing_local_min_s: float = 0.3
    timing_local_high_s: float = 0.6
    timing_local_run_s: float = 0.75
    tempo_min: float = 0.06  # |pace - 1|
    tempo_high: float = 0.15
    # Missing movement.
    missing_high_s: float = 1.5
    still_share: float = 0.6
    # Density.
    max_corrections: int = 6
    max_positive: int = 2
    max_notes: int = 3
    replay_pad_s: float = 1.0
    # Positives.
    positive_min_s: float = 2.0
    positive_min_compared: float = 0.7
    positive_pose_value: float = 92.0
    positive_on_time_share: float = 0.9
    # Overlay levels (per body part per moment): max joint distance (torso lengths) and
    # max angle error of the part.
    overlay_moderate_dist: float = 0.2
    overlay_off_dist: float = 0.4
    overlay_moderate_deg: float = 20.0
    overlay_off_deg: float = 35.0


def _r(v: float | None, nd: int = 2) -> float | None:
    if v is None or not math.isfinite(v):
        return None
    return round(float(v), nd)


def _about_deg(v: float) -> int:
    """Approximate angle wording: nearest 5°, at least 5°."""
    return int(max(5, 5 * round(abs(v) / 5)))


def _about_s(v: float) -> str:
    return f"{max(0.1, round(abs(v), 1)):.1f}"


def _running_median(x: FloatArray, k: int) -> FloatArray:
    if k <= 1 or x.size == 0:
        return x.copy()
    out = np.full_like(x, np.nan)
    h = k // 2
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        for i in range(x.size):
            w = x[max(0, i - h) : i + h + 1]
            w = w[np.isfinite(w)]
            if w.size and np.isfinite(x[i]):
                out[i] = float(np.median(w))
    return out


def runs(
    times: FloatArray, flags: BoolArray, *, merge_gap_s: float, min_s: float, min_frames: int
) -> list[tuple[int, int]]:
    """Index ranges [a, b] (inclusive) of flagged frames; gaps up to merge_gap_s are bridged.
    Runs shorter than min_s (end − start + one frame step) or min_frames are dropped."""
    idx = np.flatnonzero(flags)
    if idx.size == 0:
        return []
    step = float(np.median(np.diff(times))) if times.size > 1 else 1 / 12
    groups: list[list[int]] = [[int(idx[0])]]
    for i in idx[1:]:
        if times[int(i)] - times[groups[-1][-1]] <= merge_gap_s + 1e-6:
            groups[-1].append(int(i))
        else:
            groups.append([int(i)])
    kept: list[tuple[int, int]] = []
    for g in groups:
        a, b = g[0], g[-1]
        if times[b] - times[a] + step >= min_s - 1e-6 and len(g) >= min_frames:
            kept.append((a, b))
    return kept


def learner_side(part: str, mirrored: bool) -> str:
    """Reference-side body part → the learner's own body part."""
    if not mirrored:
        return part
    if part.startswith("left_"):
        return "right_" + part[5:]
    if part.startswith("right_"):
        return "left_" + part[6:]
    return part


def _side_word(part: str) -> str:
    return part.split("_", 1)[0] if part.startswith(("left_", "right_")) else ""


def _angle_message(name: str, delta: float, side: str) -> str:
    """delta = learner − reference (degrees), in the learner's own body terms."""
    joint = _ANGLE_PART[name][1]
    if abs(delta) >= 90:  # a very large estimate: say "much", not a precise-looking number
        if joint in ("elbow", "knee"):
            verb = "Straighten" if delta < 0 else "Bend"
            return f"{verb} your {side} {joint} much more — over 90° away from the dancer's."
        if joint == "shoulder":
            where = "higher" if delta < 0 else "lower"
            return f"Hold your {side} arm much {where} — over 90° away from the dancer's."
        where = "less" if delta < 0 else "more"
        return f"Fold much {where} at your {side} hip — over 90° away from the dancer's."
    x = _about_deg(delta)
    if joint in ("elbow", "knee"):
        if delta < 0:
            return f"Straighten your {side} {joint} more — about {x}° straighter."
        return f"Bend your {side} {joint} more — about {x}° more bend."
    if joint == "shoulder":
        if delta < 0:
            return f"Lift your {side} arm higher — about {x}° more."
        return f"Lower your {side} arm — about {x}° lower."
    # hip
    if delta < 0:
        return f"Stand taller through your {side} hip — you fold about {x}° more."
    return f"Fold a little more at your {side} hip — about {x}° more."


class _Builder:
    def __init__(
        self,
        d: PairDetails,
        alignment: dict[str, Any],
        report: dict[str, Any],
        sections: Sequence[dict[str, Any]],
        cfg: FeedbackConfig,
        signed_angles: FloatArray,
        lean_r: FloatArray,
        lean_l: FloatArray,
    ) -> None:
        self.d = d
        self.signed_angles = signed_angles
        self.alignment = alignment
        self.report = report
        self.sections = list(sections)
        self.cfg = cfg
        self.mirrored = (alignment.get("mirror") or {}).get("chosen") == "mirrored"
        self.confident = report.get("status") == "scored"
        self.comp = d.measured & ~d.reused
        self.lean_r = np.where(self.comp, lean_r, np.nan)
        self.lean_l = np.where(self.comp, lean_l, np.nan)
        self.step = float(np.median(np.diff(d.ref_t))) if len(d) > 1 else 1 / 12
        self.t_end = float(d.ref_t[-1]) + self.step if len(d) else 0.0
        self.missing_spans: list[list[float]] = [
            [float(a), float(b)] for a, b in alignment.get("missing_spans") or []
        ]
        self.masked_spans: list[list[float]] = [
            [float(a), float(b)] for a, b in alignment.get("masked_spans") or []
        ]
        # Frames within merge_gap_s of an untracked span: tracking degrades right before it is
        # lost, so angle/tilt differences there are not trusted (a clean re-encode of the
        # reference produced 4–6-frame 50–70° elbow runs there on the CI runner).
        pad = cfg.merge_gap_s
        self.edge = np.zeros(len(d), dtype=bool)
        for a, b in self.masked_spans:
            self.edge |= (d.ref_t >= a - pad) & (d.ref_t < b + pad)

    # --- helpers -------------------------------------------------------------------------
    def learner_time(self, ref_t: float) -> float:
        i = int(np.argmin(np.abs(self.d.ref_t - ref_t)))
        return float(self.d.learner_t[i])

    def reference_time(self, learner_t: float) -> float:
        """Reference time the player shows for an attempt time (nearest matched pair; linear
        beyond either end), so a replay's two windows agree with the alignment path."""
        d = self.d
        lt = d.learner_t
        if learner_t <= float(lt[0]):
            return max(0.0, float(d.ref_t[0]) - (float(lt[0]) - learner_t))
        if learner_t >= float(lt[-1]):
            return min(self.t_end, float(d.ref_t[-1]) + (learner_t - float(lt[-1])))
        i = int(np.argmin(np.abs(lt - learner_t)))
        return float(d.ref_t[i])

    def section_of(self, ref_t: float) -> dict[str, Any] | None:
        for s in self.sections:
            if float(s["start"]) - 1e-6 <= ref_t < float(s["end"]) - 1e-6:
                return s
        return (
            self.sections[-1]
            if self.sections and ref_t >= float(self.sections[-1]["start"])
            else None
        )

    def in_missing(self, lo: float, hi: float) -> bool:
        """The run lies mostly inside (or right beside) a missed passage, which already
        explains it: one mistake, one item."""
        pad = self.cfg.merge_gap_s
        span = max(hi - lo, self.step)
        inside = sum(max(0.0, min(hi, b + pad) - max(lo, a - pad)) for a, b in self.missing_spans)
        return inside >= 0.5 * span

    def near_masked(self, lo: float, hi: float) -> bool:
        """Within merge_gap_s of an untracked span: the alignment path is unconstrained
        through untracked frames, so timestamps right beside them are not trusted."""
        pad = self.cfg.merge_gap_s
        return any(min(hi, b + pad) - max(lo, a - pad) > 0 for a, b in self.masked_spans)

    def item(
        self,
        *,
        category: str,
        ref_lo: float,
        ref_hi: float,
        severity: str,
        message: str,
        body_part: str | None = None,
        reference_body_part: str | None = None,
        delta: float | None = None,
        unit: str | None = None,
        evidence: dict[str, Any] | None = None,
        rank: float = 0.0,
    ) -> dict[str, Any]:
        cfg = self.cfg
        ref_mid = 0.5 * (ref_lo + ref_hi)
        # The compared moment: the measured pair nearest the middle of the span (a span can
        # end where tracking is lost; pausing there would show nothing).
        inside = np.flatnonzero(
            self.d.measured & (self.d.ref_t >= ref_lo - 1e-6) & (self.d.ref_t < ref_hi - 1e-6)
        )
        if inside.size and category != "tracking":
            ref_mid = float(self.d.ref_t[inside[np.argmin(np.abs(self.d.ref_t[inside] - ref_mid))]])
        # Reference time of the moment = the run's most representative frame (its middle).
        l_lo, l_hi = self.learner_time(ref_lo), self.learner_time(ref_hi)
        if l_hi < l_lo:  # pragma: no cover - the alignment path is monotonic
            l_lo, l_hi = l_hi, l_lo
        r_lo = max(0.0, l_lo - cfg.replay_pad_s)
        r_hi = l_hi + cfg.replay_pad_s
        sec = self.section_of(ref_mid)
        return {
            "category": category,
            "body_part": body_part,
            "reference_body_part": reference_body_part,
            "mirrored": self.mirrored if body_part and _side_word(body_part) else False,
            "severity": severity,
            "message": message,
            "measured_delta": _r(delta, 2),
            "unit": unit,
            "reference_time": _r(ref_mid, 3),
            "learner_time": _r(self.learner_time(ref_mid), 3),
            "reference_span": [_r(ref_lo, 3), _r(ref_hi, 3)],
            "learner_span": [_r(l_lo, 3), _r(l_hi, 3)],
            "replay": {
                "learner_start": _r(r_lo, 3),
                "learner_end": _r(r_hi, 3),
                "reference_start": _r(self.reference_time(r_lo), 3),
                "reference_end": _r(self.reference_time(r_hi), 3),
            },
            "section_id": sec.get("id") if sec else None,
            "section_title": sec.get("title") if sec else None,
            "evidence": evidence or {},
            "_rank": rank,
        }

    # --- corrections ---------------------------------------------------------------------
    def angle_items(self) -> list[dict[str, Any]]:
        cfg, d = self.cfg, self.d
        out: list[dict[str, Any]] = []
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            for a, name in enumerate(COMPARE_ANGLES):
                # Signed learner − reference, in the compared (reference-side) frame.
                signed = self.signed_angles[:, a].copy()
                signed[~self.comp] = np.nan
                sm = _running_median(signed, cfg.smooth_frames)
                for sign in (1.0, -1.0):
                    flags = np.isfinite(sm) & (sign * sm >= cfg.angle_min_deg) & ~self.edge
                    for i0, i1 in runs(
                        d.ref_t,
                        flags,
                        merge_gap_s=cfg.merge_gap_s,
                        min_s=cfg.min_run_s,
                        min_frames=cfg.min_run_frames,
                    ):
                        lo, hi = float(d.ref_t[i0]), float(d.ref_t[i1]) + self.step
                        if self.in_missing(lo, hi):
                            continue
                        vals = sm[i0 : i1 + 1]
                        vals = vals[np.isfinite(vals) & (sign * vals > 0)]
                        if vals.size < cfg.min_run_frames:
                            continue
                        measured = int(np.isfinite(signed[i0 : i1 + 1]).sum())
                        delta = float(np.median(vals))
                        ref_part, _ = _ANGLE_PART[name]
                        own_part = learner_side(ref_part, self.mirrored)
                        side = _side_word(own_part)
                        sev = "high" if abs(delta) >= cfg.angle_high_deg else "medium"
                        if not self.confident and sev == "high":
                            sev = "medium"
                        out.append(
                            self.item(
                                category="joint_angle",
                                ref_lo=lo,
                                ref_hi=hi,
                                severity=sev,
                                message=_angle_message(name, delta, side),
                                body_part=own_part,
                                reference_body_part=ref_part,
                                delta=delta,
                                unit="deg",
                                evidence={
                                    "angle": name,
                                    "learner_angle": learner_side(name, self.mirrored),
                                    "median_difference_deg": _r(delta, 1),
                                    "peak_difference_deg": _r(float(np.max(np.abs(vals))), 1),
                                    "frames": int(i1 - i0 + 1),
                                    "measured_frames": measured,
                                    "threshold_deg": cfg.angle_min_deg,
                                },
                                rank=SEVERITY_RANK[sev]
                                * (abs(delta) / cfg.angle_min_deg)
                                * math.sqrt(hi - lo),
                            )
                        )
        return out

    def lean_items(self) -> list[dict[str, Any]]:
        cfg, d = self.cfg, self.d
        out: list[dict[str, Any]] = []
        diff = self.lean_l - self.lean_r
        diff[~self.comp] = np.nan
        sm = _running_median(diff, cfg.smooth_frames)
        flags = np.isfinite(sm) & (np.abs(sm) >= cfg.lean_min_deg) & ~self.edge
        for i0, i1 in runs(
            d.ref_t,
            flags,
            merge_gap_s=cfg.merge_gap_s,
            min_s=cfg.min_run_s,
            min_frames=cfg.min_run_frames,
        ):
            lo, hi = float(d.ref_t[i0]), float(d.ref_t[i1]) + self.step
            if self.in_missing(lo, hi):
                continue
            sel = slice(i0, i1 + 1)
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", RuntimeWarning)
                lr = float(np.nanmedian(self.lean_r[sel]))
                ll = float(np.nanmedian(self.lean_l[sel]))
            if not (math.isfinite(lr) and math.isfinite(ll)):
                continue
            delta = abs(ll - lr)
            x = _about_deg(delta)
            if lr * ll < 0 and abs(lr) >= 5 and abs(ll) >= 5:
                msg = f"Tilt the other way — the dancer leans to the opposite side ({x}° apart)."
            elif abs(ll) > abs(lr):
                msg = f"Keep your upper body more upright — you tilt about {x}° more."
            else:
                msg = f"Tilt your upper body into the move — about {x}° further, like the dancer."
            sev = "high" if delta >= cfg.lean_high_deg and self.confident else "medium"
            out.append(
                self.item(
                    category="posture",
                    ref_lo=lo,
                    ref_hi=hi,
                    severity=sev,
                    message=msg,
                    body_part="torso",
                    reference_body_part="torso",
                    delta=ll - lr,
                    unit="deg",
                    evidence={
                        "reference_lean_deg": _r(lr, 1),
                        "learner_lean_deg": _r(ll, 1),
                        "frames": int(i1 - i0 + 1),
                        "basis": "sideways tilt in the picture plane (depth is not judged)",
                    },
                    rank=SEVERITY_RANK[sev] * (delta / cfg.lean_min_deg) * math.sqrt(hi - lo),
                )
            )
        return out

    def timing_items(self) -> list[dict[str, Any]]:
        cfg, d = self.cfg, self.d
        out: list[dict[str, Any]] = []
        timing = self.alignment.get("timing") or {}
        pace = float(timing.get("speed_ratio") or 1.0)
        intercept = float(timing.get("fit_intercept_s") or 0.0)
        ok = self.comp
        if ok.sum() < cfg.min_run_frames:
            return out
        start_lo = float(d.ref_t[ok][0])
        tempo_dev = pace - 1.0
        if abs(tempo_dev) >= cfg.tempo_min:
            pct = int(round(abs(tempo_dev) / pace * 100)) if pace > 0 else 0
            faster = pace < 1.0  # fewer learner seconds per reference second
            msg = (
                f"You danced about {pct}% faster than the dancer — give each move its full time."
                if faster
                else f"You danced about {pct}% slower than the dancer — keep up with the pace."
            )
            sev = "high" if abs(tempo_dev) >= cfg.tempo_high and self.confident else "medium"
            hi = float(d.ref_t[ok][-1]) + self.step
            lo = max(start_lo, hi - 3.0)  # replay the end, where the drift has built up
            out.append(
                self.item(
                    category="tempo",
                    ref_lo=lo,
                    ref_hi=hi,
                    severity=sev,
                    message=msg,
                    delta=tempo_dev,
                    unit="ratio",
                    evidence={
                        "pace_ratio": _r(pace, 3),
                        "meaning": "attempt seconds per reference second",
                        "threshold": cfg.tempo_min,
                    },
                    rank=SEVERITY_RANK[sev] * abs(tempo_dev) / cfg.tempo_min * 1.5,
                )
            )
            # Local timing measured against the fitted pace.
            expected = pace * d.ref_t + intercept - d.ref_t
        else:
            med = float(np.median(d.offset[ok]))
            if abs(med) >= cfg.timing_global_min_s:
                late = med > 0
                on_share = float((np.abs(d.offset[ok] - med) < cfg.timing_local_min_s).mean())
                ahead = "behind" if late else "ahead of"
                tip = "start on the count" if late else "wait for the count"
                msg = f"You were about {_about_s(med)} s {ahead} the dancer throughout — {tip}."
                sev = (
                    "high" if abs(med) >= cfg.timing_global_high_s and self.confident else "medium"
                )
                out.append(
                    self.item(
                        category="timing",
                        ref_lo=start_lo,
                        ref_hi=min(start_lo + 2.0, self.t_end),
                        severity=sev,
                        message=msg,
                        delta=med,
                        unit="s",
                        evidence={
                            "median_offset_s": _r(med, 3),
                            "consistent_share": _r(on_share, 3),
                            "threshold_s": cfg.timing_global_min_s,
                        },
                        rank=SEVERITY_RANK[sev] * abs(med) / cfg.timing_global_min_s * 1.5,
                    )
                )
            expected = np.full(len(d), med)
        resid = d.offset - expected
        resid[~ok] = np.nan
        sm = _running_median(resid, cfg.smooth_frames)
        for sign in (1.0, -1.0):
            flags = np.isfinite(sm) & (sign * sm >= cfg.timing_local_min_s)
            for i0, i1 in runs(
                d.ref_t,
                flags,
                merge_gap_s=cfg.merge_gap_s,
                min_s=cfg.timing_local_run_s,
                min_frames=cfg.min_run_frames,
            ):
                lo, hi = float(d.ref_t[i0]), float(d.ref_t[i1]) + self.step
                if self.in_missing(lo, hi) or self.near_masked(lo, hi):
                    continue
                vals = sm[i0 : i1 + 1]
                delta = float(np.nanmedian(vals))
                sev = (
                    "high" if abs(delta) >= cfg.timing_local_high_s and self.confident else "medium"
                )
                word = "late" if delta > 0 else "early"
                out.append(
                    self.item(
                        category="timing",
                        ref_lo=lo,
                        ref_hi=hi,
                        severity=sev,
                        message=f"You were about {_about_s(delta)} s {word} on this move.",
                        delta=delta,
                        unit="s",
                        evidence={
                            "median_local_offset_s": _r(delta, 3),
                            "relative_to": "your own overall timing"
                            if abs(tempo_dev) < cfg.tempo_min
                            else "your own pace",
                            "threshold_s": cfg.timing_local_min_s,
                        },
                        rank=SEVERITY_RANK[sev]
                        * abs(delta)
                        / cfg.timing_local_min_s
                        * math.sqrt(hi - lo),
                    )
                )
        return out

    def missing_items(self) -> list[dict[str, Any]]:
        cfg, d = self.cfg, self.d
        out: list[dict[str, Any]] = []
        for lo, hi in self.missing_spans:
            sel = (d.ref_t >= lo - 1e-6) & (d.ref_t < hi - 1e-6) & d.measured
            if not sel.any():
                continue
            still = float(
                (d.learner_energy[sel] < 0.3 * np.maximum(d.ref_energy[sel], 1e-9)).mean()
            )
            dur = hi - lo
            if still >= cfg.still_share:
                msg = "You held still here while the dancer keeps moving — keep the move going."
                kind = "held_still"
            else:
                part = self.worst_part(sel)
                own = learner_side(part, self.mirrored) if part else None
                who = f" — watch your {own.replace('_', ' ')}" if own else ""
                msg = f"This move didn't match the dancer{who}. Try it slowly."
                kind = "different_move"
            sev = "high" if dur >= cfg.missing_high_s and self.confident else "medium"
            part = self.worst_part(sel) if kind == "different_move" else None
            out.append(
                self.item(
                    category="missing_move",
                    ref_lo=lo,
                    ref_hi=hi,
                    severity=sev,
                    message=msg,
                    body_part=learner_side(part, self.mirrored) if part else None,
                    reference_body_part=part,
                    delta=dur,
                    unit="s",
                    evidence={"kind": kind, "still_share": _r(still, 3), "span_s": _r(dur, 2)},
                    rank=SEVERITY_RANK[sev] * (1.5 + dur),
                )
            )
        return out

    def worst_part(self, sel: BoolArray) -> str | None:
        best: tuple[float, str] | None = None
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            for part, idx in BODY_PARTS.items():
                if part == "torso":
                    continue
                v = self.d.joint_dist[np.ix_(sel, list(idx))]
                if np.isfinite(v).sum() < 3:
                    continue
                m = float(np.nanmean(v))
                if best is None or m > best[0]:
                    best = (m, part)
        return best[1] if best is not None else None

    def notes(self) -> list[dict[str, Any]]:
        out = []
        for lo, hi in self.masked_spans[: self.cfg.max_notes]:
            out.append(
                self.item(
                    category="tracking",
                    ref_lo=lo,
                    ref_hi=hi,
                    severity="info",
                    message="We couldn't see you clearly here, so this moment isn't judged.",
                    delta=hi - lo,
                    unit="s",
                    evidence={"span_s": _r(hi - lo, 2)},
                )
            )
        return out

    # --- positives -----------------------------------------------------------------------
    def positives(self, corrections: list[dict[str, Any]]) -> list[dict[str, Any]]:
        cfg, d = self.cfg, self.d
        if not self.confident:
            return []
        windows: list[tuple[float, float, dict[str, Any] | None]] = []
        if len(self.sections) >= 2:
            windows = [(float(s["start"]), float(s["end"]), s) for s in self.sections]
        else:  # one window: split into ~3 s stretches
            n = max(1, int(self.t_end // 3.0))
            w = self.t_end / n
            windows = [(k * w, (k + 1) * w, None) for k in range(n)]
        cands: list[tuple[float, dict[str, Any]]] = []
        busy = [
            (float(c["reference_span"][0]), float(c["reference_span"][1])) for c in corrections
        ] + [(a, b) for a, b in self.missing_spans]
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            for lo, hi, sec in windows:
                if hi - lo < cfg.positive_min_s:
                    continue
                sel = (d.ref_t >= lo - 1e-6) & (d.ref_t < hi - 1e-6)
                if not sel.any():
                    continue
                comp = sel & self.comp
                if comp.sum() / sel.sum() < cfg.positive_min_compared:
                    continue
                if any(min(hi, b) - max(lo, a) > 0 for a, b in busy):
                    continue
                jd = np.nanmean(d.joint_dist[comp], axis=1)
                pose_val = float(np.mean(100.0 / (1.0 + (jd / 0.30) ** 2)))
                timing = self.report.get("evidence", {}).get("timing", {})
                tol = float(timing.get("tolerance_s") or 0.12)
                abs_on = float((np.abs(d.offset[comp]) <= max(tol, 0.15)).mean())
                if pose_val < cfg.positive_pose_value:
                    continue
                where = (
                    f"in {sec['title']}"
                    if sec and sec.get("title")
                    else (f"from {lo:.1f} s to {hi:.1f} s")
                )
                if abs_on >= cfg.positive_on_time_share:
                    msg = f"Great timing and shapes {where} — you matched the dancer closely."
                else:
                    msg = f"Your shapes matched the dancer closely {where}."
                it = self.item(
                    category="positive",
                    ref_lo=lo,
                    ref_hi=hi,
                    severity="positive",
                    message=msg,
                    evidence={
                        "pose_value": _r(pose_val, 1),
                        "on_time_share": _r(abs_on, 3),
                        "compared_share": _r(float(comp.sum() / sel.sum()), 3),
                    },
                )
                cands.append((pose_val + 5 * abs_on, it))
        cands.sort(key=lambda c: -c[0])
        return [it for _, it in cands[: cfg.max_positive]]

    # --- overlay -------------------------------------------------------------------------
    def overlay(self) -> list[dict[str, Any]]:
        cfg, d = self.cfg, self.d
        frames: list[dict[str, Any]] = []
        levels: dict[str, list[int | None]] = {p: [] for p in BODY_PARTS}
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            for part, idx in BODY_PARTS.items():
                dist = np.nanmax(d.joint_dist[:, list(idx)], axis=1)
                ang_idx = list(_PART_ANGLES[part])
                ang = (
                    np.nanmax(np.abs(self.signed_angles[:, ang_idx]), axis=1)
                    if ang_idx
                    else np.full(len(d), np.nan)
                )
                for i in range(len(d)):
                    if not self.d.measured[i] or not math.isfinite(float(dist[i])):
                        levels[part].append(None)
                        continue
                    a = float(ang[i]) if math.isfinite(float(ang[i])) else 0.0
                    lvl = 0
                    if dist[i] >= cfg.overlay_moderate_dist or a >= cfg.overlay_moderate_deg:
                        lvl = 1
                    if dist[i] >= cfg.overlay_off_dist or a >= cfg.overlay_off_deg:
                        lvl = 2
                    levels[part].append(lvl)
        # Remove single-frame flicker: a level must be held by a neighbour.
        for part, lv in levels.items():
            sm: list[int | None] = list(lv)
            for i in range(1, len(lv) - 1):
                cur = lv[i]
                if cur is None:
                    continue
                nb = [x for x in (lv[i - 1], lv[i + 1]) if x is not None]
                if nb and all(x < cur for x in nb):
                    sm[i] = max(nb)
            if not self.confident:
                sm = [min(x, 1) if x is not None else None for x in sm]
            levels[part] = sm
        names = ("good", "moderate", "off")
        for i in range(len(d)):
            parts: dict[str, str | None] = {}
            for part in BODY_PARTS:
                v = levels[part][i]
                parts[learner_side(part, self.mirrored)] = names[v] if v is not None else None
            frames.append(
                {
                    "ref_t": _r(float(d.ref_t[i]), 3),
                    "learner_t": _r(float(d.learner_t[i]), 3),
                    "parts": parts,
                }
            )
        return frames


_JOINT_INDEX = {j: k for k, j in enumerate(COMPARE_JOINTS)}


def segment_ratios(seq: AlignSeq, pct: float) -> FloatArray:
    """(T, A) shorter of each compared angle's two segments, as a share of that segment's
    full length in the picture (its `pct` percentile over the sequence; positions are
    torso-normalized, so the share is body-size free). Small = the segment points towards
    or away from the camera. NaN where a segment isn't measured."""
    out = np.full((len(seq), len(COMPARE_ANGLES)), np.nan)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        for a, name in enumerate(COMPARE_ANGLES):
            i, j, k = (_JOINT_INDEX[x] for x in LM.ANGLES[name])
            shares = []
            for p, q in ((i, j), (j, k)):
                ln = np.linalg.norm(seq.pos[:, p, :2] - seq.pos[:, q, :2], axis=-1)
                fin = ln[np.isfinite(ln)]
                full = float(np.percentile(fin, pct)) if fin.size else math.nan
                shares.append(ln / full if full > 0 else np.full(len(seq), np.nan))
            out[:, a] = np.fmin(shares[0], shares[1])
            out[np.isnan(shares[0]) | np.isnan(shares[1]), a] = np.nan
    return out


def _near_gap(angles: FloatArray, times: FloatArray, pad_s: float) -> BoolArray:
    """(T, A) True where the angle is unmeasured within ±pad_s (on this sequence's clock)."""
    gap = np.isnan(angles)
    out = np.zeros_like(gap)
    if not gap.any() or pad_s <= 0:
        return gap
    for t in range(len(times)):
        sel = np.abs(times - times[t]) <= pad_s + 1e-6
        out[t] = gap[sel].any(axis=0)
    return out


def judged_angle_differences(
    rseq: AlignSeq, lseq: AlignSeq, rep: NDArray[np.int64], cfg: FeedbackConfig
) -> FloatArray:
    """Signed learner − reference joint-angle differences (T_ref, A) that feedback may judge;
    NaN where a 2-D angle can't be trusted (feedback-2, found on the full-body clip, where
    the same performance re-encoded at a lower resolution got six false arm corrections):

    - foreshortened: a segment of the angle points towards the camera on either side (its
      picture length below `min_segment_share` of its full length) — a 2-D angle there swings
      by 40–90° with a few pixels of landmark noise;
    - tracking edge: the angle is unmeasured within `angle_gap_pad_s` on either side —
      tracking degrades right before a limb is lost;
    - time tolerance: the learner is compared with the reference's range over ±
      `angle_time_tolerance_s` (at least one frame), so a fast sweep a moment late (lateness
      is timing feedback's job) isn't also called a shape error.
    """
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        ra = rseq.angles.astype(np.float64)
        la = lseq.angles[rep].astype(np.float64)
        step = float(np.median(np.diff(rseq.times))) if len(rseq) > 1 else 1 / 12
        k = max(1, int(round(cfg.angle_time_tolerance_s / step))) if step > 0 else 1
        lo = np.full_like(ra, np.nan)
        hi = np.full_like(ra, np.nan)
        n = len(ra)
        for t in range(n):
            w = ra[max(0, t - k) : t + k + 1]
            lo[t] = np.nanmin(w, axis=0)
            hi[t] = np.nanmax(w, axis=0)
        signed = np.where(la > hi, la - hi, np.where(la < lo, la - lo, 0.0))
        signed[np.isnan(ra) | np.isnan(la)] = np.nan
        r_share = segment_ratios(rseq, cfg.full_length_percentile)
        l_share = segment_ratios(lseq, cfg.full_length_percentile)[rep]
        short = ~(r_share >= cfg.min_segment_share) | ~(l_share >= cfg.min_segment_share)
        edge = (
            _near_gap(rseq.angles, rseq.times, cfg.angle_gap_pad_s)
            | _near_gap(lseq.angles, lseq.times, cfg.angle_gap_pad_s)[rep]
        )
    signed[short | edge] = np.nan
    out: FloatArray = signed.astype(np.float64)
    return out


def _rep_indices(alignment: dict[str, Any], lseq: AlignSeq) -> NDArray[np.int64]:
    """The alignment's representative learner frame per reference frame (as scoring uses)."""
    frames = alignment["frames"]
    per_ref: list[list[int]] = [[] for _ in frames]
    for i, j in alignment["path"]:
        per_ref[int(i)].append(int(j))
    rep = np.zeros(len(frames), dtype=np.int64)
    for i, fr in enumerate(frames):
        target = float(fr["learner_t"])
        rep[i] = min(per_ref[i], key=lambda j: abs(float(lseq.times[j]) - target))
    return rep


def feedback(
    ref: AlignSeq,
    learner: AlignSeq,
    alignment: dict[str, Any],
    report: dict[str, Any],
    *,
    sections: Sequence[dict[str, Any]] = (),
    cfg: FeedbackConfig | None = None,
) -> dict[str, Any]:
    """Feedback for a scored attempt. Times are window seconds (reference) and attempt
    seconds (learner); `sections` as for scoring.score (full-dance attempts only)."""
    cfg = cfg or FeedbackConfig()
    base: dict[str, Any] = {
        "version": FEEDBACK_VERSION,
        "config": asdict(cfg),
        "items": [],
        "notes": [],
        "sections": [],
        "overlay": [],
        "summary": {"corrections": 0, "most_common": None, "positives": 0},
    }
    status = report.get("status")
    if status not in ("scored", "qualified"):
        return {
            **base,
            "status": "unavailable",
            "reason": report.get("reason") or status,
            "message": "There's no reliable comparison to give feedback on yet.",
        }
    d = pair_details(ref, learner, alignment)
    acfg = AlignConfig(**alignment["config"]) if "config" in alignment else AlignConfig()
    rseq, _ = downsample(ref, acfg.max_frames, alignment_stride(alignment, "reference"))
    lseq = rebuild_learner(learner, alignment)
    rep = _rep_indices(alignment, lseq)
    signed = judged_angle_differences(rseq, lseq, rep, cfg)
    signed[~d.measured] = np.nan
    b = _Builder(
        d,
        alignment,
        report,
        sections,
        cfg,
        signed_angles=signed,
        lean_r=rseq.lean.astype(np.float64),
        lean_l=lseq.lean[rep].astype(np.float64),
    )

    corrections = b.missing_items() + b.timing_items() + b.angle_items() + b.lean_items()
    corrections = _dedupe(corrections)
    corrections.sort(key=lambda it: (-it["_rank"], it["reference_time"]))
    kept = corrections[: cfg.max_corrections]
    positives = b.positives(kept)
    items = sorted(
        kept + positives, key=lambda it: (it["reference_time"], -SEVERITY_RANK[it["severity"]])
    )
    for k, it in enumerate(items):
        it["id"] = f"f{k + 1}"
        it.pop("_rank", None)
    notes = b.notes()
    for k, it in enumerate(notes):
        it["id"] = f"n{k + 1}"
        it.pop("_rank", None)

    counts: dict[tuple[str, str | None], int] = {}
    for it in kept:
        key = (it["category"], it["body_part"])
        counts[key] = counts.get(key, 0) + 1
    most_common = None
    if kept:
        (cat, part), n = max(counts.items(), key=lambda kv: (kv[1], -_first_time(kept, kv[0])))
        first = next(it for it in items if (it["category"], it["body_part"]) == (cat, part))
        most_common = {"category": cat, "body_part": part, "count": n, "item_id": first["id"]}

    sec_summary = []
    rep_secs = {s.get("id"): s for s in report.get("sections") or []}
    for s in sections:
        mine = [it for it in items if it["section_id"] == s.get("id")]
        corr = [it for it in mine if it["severity"] not in ("positive", "info")]
        top = max(corr, key=lambda it: SEVERITY_RANK[it["severity"]], default=None)
        sec_summary.append(
            {
                "id": s.get("id"),
                "title": s.get("title"),
                "start": _r(float(s["start"]), 3),
                "end": _r(float(s["end"]), 3),
                "corrections": len(corr),
                "positives": len(mine) - len(corr),
                "top_item_id": top["id"] if top else None,
                "score": (rep_secs.get(s.get("id")) or {}).get("overall"),
            }
        )
    return {
        **base,
        "status": "ready",
        "confident": b.confident,
        "mirrored": b.mirrored,
        "items": items,
        "notes": notes,
        "sections": sec_summary,
        "overlay": b.overlay(),
        "summary": {
            "corrections": len(kept),
            "positives": len(positives),
            "most_common": most_common,
            "dropped_for_density": max(0, len(corrections) - len(kept)),
        },
    }


def _first_time(items: list[dict[str, Any]], key: tuple[str, str | None]) -> float:
    return min(
        float(it["reference_time"]) for it in items if (it["category"], it["body_part"]) == key
    )


def _dedupe(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Same category + body part + direction overlapping in time → keep the stronger one.
    The elbow and shoulder of one arm in the same moment stay separate (different advice)."""
    out: list[dict[str, Any]] = []
    for it in sorted(items, key=lambda x: -x["_rank"]):
        lo, hi = it["reference_span"]
        clash = False
        for o in out:
            if o["category"] != it["category"] or o["body_part"] != it["body_part"]:
                continue
            if (o["evidence"].get("angle") or "") != (it["evidence"].get("angle") or ""):
                continue
            olo, ohi = o["reference_span"]
            if min(hi, ohi) - max(lo, olo) > 0:
                clash = True
                break
        if not clash:
            out.append(it)
    return out
