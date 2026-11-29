"""AI-coach summary of a stored score report (Outcome 9, spec 21).

Pure and deterministic, no numpy: every sentence is built from measured fields of the
versioned report (components, weights actually used, per-section scores, clustered feedback)
and, when available, the learner's previous attempt at the *same* target under the *same*
scoring version. Nothing is estimated here — when the report has no numbers, neither does
the summary; it only says why and what to try.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

COACH_VERSION = "coach-1"

COMPONENT_LABEL = {
    "pose": "pose accuracy",
    "timing": "timing",
    "sequence": "sequence",
    "joint_angles": "joint angles",
    "rhythm": "rhythm",
}
BODY_PART_LABEL = {
    "left_arm": "left arm",
    "right_arm": "right arm",
    "torso": "torso",
    "left_leg": "left leg",
    "right_leg": "right leg",
}
CATEGORY_LABEL = {
    "joint_angle": "positioning",
    "posture": "posture",
    "timing": "timing",
    "tempo": "pace",
    "missing_move": "missed moves",
}
# A component this high is "matched well"; below AREA_BELOW it is an area to improve.
GOOD_COMPONENT = 85.0
AREA_BELOW = 85.0
# Two scores closer than this are "about the same": the golden fixtures move ~1 point when
# only tracking noise changes (girl_good 97.9 vs the occluded copy 98.9).
SAME_DELTA = 3.0
# The weakest section is named only when it trails the strongest by at least this much.
SECTION_GAP = 3.0

RETRY_TIPS = {
    "too_few_compared_moments": "Record the whole passage — from the first count to the last.",
    "low_confidence": "Face the camera in good light with your whole body in frame.",
    "too_few_visible_joints": "Step back so your whole body, arms included, is in frame.",
    "core_component_unavailable": "Record the passage again with your whole body in frame.",
    "reference_immobile": "Pick a part of the dance with more movement.",
}
DEFAULT_TIP = "Record the passage again facing the camera with your whole body in frame."


def _num(v: Any) -> float | None:
    return float(v) if isinstance(v, int | float) and not isinstance(v, bool) else None


def has_numbers(report: dict[str, Any]) -> bool:
    return (
        report.get("status") in ("scored", "qualified") and _num(report.get("overall")) is not None
    )


def _join(words: Sequence[str]) -> str:
    if len(words) <= 1:
        return "".join(words)
    return ", ".join(words[:-1]) + " and " + words[-1]


def section_extremes(
    sections: Sequence[dict[str, Any]] | None,
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    """(strongest, weakest) scored sections; ties → the earlier section. Weakest is None
    unless at least two sections were scored and it trails the strongest by SECTION_GAP."""
    scored = [s for s in sections or [] if s.get("status") == "scored" and _num(s.get("overall"))]
    if len(scored) < 2:
        return None, None
    strongest = scored[0]
    weakest = scored[0]
    for s in scored:
        if float(s["overall"]) > float(strongest["overall"]):
            strongest = s
        if float(s["overall"]) < float(weakest["overall"]):
            weakest = s
    if float(strongest["overall"]) - float(weakest["overall"]) < SECTION_GAP:
        return None, None
    return strongest, weakest


def _section_ref(s: dict[str, Any] | None) -> dict[str, Any] | None:
    if s is None:
        return None
    return {
        "id": s.get("id"),
        "title": s.get("title"),
        "start": s.get("start"),
        "end": s.get("end"),
        "score": _num(s.get("overall")),
    }


def lost_points(report: dict[str, Any]) -> list[tuple[str, float]]:
    """Points each component cost the overall (weight used × (100 − value)), largest first."""
    comps = report.get("components") or {}
    used = report.get("weights_used") or {}
    out = []
    for k, w in used.items():
        v = _num(comps.get(k))
        if v is None or _num(w) is None:
            continue
        out.append((k, round(float(w) * (100.0 - v), 2)))
    out.sort(key=lambda kv: (-kv[1], kv[0]))
    return out


def _most_common(fb: dict[str, Any]) -> dict[str, Any] | None:
    mc = (fb.get("summary") or {}).get("most_common")
    if not mc:
        return None
    item = next((it for it in fb.get("items") or [] if it.get("id") == mc.get("item_id")), None)
    part = mc.get("body_part")
    return {
        "category": mc.get("category"),
        "body_part": part,
        "count": mc.get("count"),
        "item_id": mc.get("item_id"),
        "message": item.get("message") if item else None,
        "learner_time": item.get("learner_time") if item else None,
        "label": _correction_label(mc.get("category"), part),
    }


def _correction_label(category: str | None, part: str | None) -> str:
    what = CATEGORY_LABEL.get(category or "", (category or "").replace("_", " "))
    if part and category in ("joint_angle", "posture"):
        return f"{BODY_PART_LABEL.get(part, part.replace('_', ' '))} {what}"
    return what


def compare(report: dict[str, Any], previous: dict[str, Any] | None) -> dict[str, Any] | None:
    """Change since the learner's previous attempt at the same target. `previous` =
    {id, created_at, overall, status, version, components}. None when either side has no
    numbers or they were scored by different versions (not comparable)."""
    if previous is None or not has_numbers(report):
        return None
    prev_overall = _num(previous.get("overall"))
    if prev_overall is None or previous.get("status") not in ("scored", "qualified"):
        return None
    if previous.get("version") != report.get("version"):
        return None
    now = float(report["overall"])
    delta = round(now - prev_overall, 1)
    direction = "same" if abs(delta) < SAME_DELTA else ("up" if delta > 0 else "down")
    comps: dict[str, float] = {}
    for k, v in (report.get("components") or {}).items():
        a, b = _num(v), _num((previous.get("components") or {}).get(k))
        if a is not None and b is not None:
            comps[k] = round(a - b, 1)
    return {
        "previous_id": previous.get("id"),
        "previous_created_at": previous.get("created_at"),
        "previous_overall": prev_overall,
        "delta": delta,
        "direction": direction,
        "components": comps,
        "loose": report.get("status") == "qualified" or previous.get("status") == "qualified",
    }


def _compare_sentence(c: dict[str, Any]) -> str:
    if c["direction"] == "same":
        return "That's about the same as your last attempt at this part."
    gains = sorted(
        ((k, d) for k, d in c["components"].items() if abs(d) >= SAME_DELTA),
        key=lambda kv: -abs(kv[1]),
    )
    word = "up" if c["direction"] == "up" else "down"
    lead = f"That's {abs(c['delta']):.0f} points {word} on your last attempt"
    moved = [k for k, d in gains if (d > 0) == (c["direction"] == "up")][:2]
    if moved:
        what = _join([COMPONENT_LABEL.get(k, k) for k in moved])
        return f"{lead}, mostly from {what}."
    return f"{lead}."


def coach(
    report: dict[str, Any],
    *,
    target: dict[str, Any],
    previous: dict[str, Any] | None = None,
    sections: Sequence[dict[str, Any]] = (),
) -> dict[str, Any]:
    """Summary + next step for one attempt.

    `target` = {segment_id, title, start, end} — what the attempt practised (reference time).
    `sections` = the dance's current sections [{id, title, start, end}] (reference time),
    used only to name the next thing to practise.
    """
    fb = report.get("feedback") or {}
    base: dict[str, Any] = {
        "version": COACH_VERSION,
        "headline": "",
        "sentences": [],
        "strongest_section": None,
        "weakest_section": None,
        "most_common": None,
        "areas": [],
        "best_pose": None,
        "compare": None,
        "practice_next": None,
    }
    whole = {
        "segment_id": None,
        "title": "Full dance",
        "start": None,
        "end": None,
        "reason": "full_dance",
    }
    same_target = {**target, "reason": "same_target"}

    if not has_numbers(report):
        reason = report.get("reason") or report.get("status") or ""
        tip = RETRY_TIPS.get(str(reason), DEFAULT_TIP)
        return {
            **base,
            "status": "no_score",
            "headline": report.get("message") or "There's no fair score for this attempt.",
            "sentences": [tip],
            "tip": tip,
            "practice_next": {**same_target, "reason": "retry"},
        }

    sentences: list[str] = []
    comps = report.get("components") or {}
    used = report.get("weights_used") or {}
    scored_keys = [k for k in used if _num(comps.get(k)) is not None]
    strong = sorted(
        (k for k in scored_keys if float(comps[k]) >= GOOD_COMPONENT),
        key=lambda k: (-float(comps[k]), k),
    )
    lost = [kv for kv in lost_points(report) if kv[1] > 0.0]
    mc = _most_common(fb)
    strongest, weakest = section_extremes(report.get("sections"))

    overall = float(report["overall"])
    if overall >= 90:
        headline = "Close match — this looks like the reference."
    elif overall >= 75:
        headline = "Good attempt — a few things to tighten."
    elif overall >= 50:
        headline = "On the way — there's clear room to improve."
    else:
        headline = "This differs a lot from the reference."
    if report.get("status") == "qualified":
        headline += " Treat the numbers loosely: the measurement was uncertain."

    if strong:
        sentences.append(
            f"Your {_join([COMPONENT_LABEL[k] for k in strong[:2]])} matched the reference well."
        )
    top = [k for k, pts in lost[:2] if float(comps[k]) < AREA_BELOW]
    if top:
        what = [COMPONENT_LABEL[k] for k in top]
        if mc and mc.get("body_part") and mc.get("category") in ("joint_angle", "posture"):
            what.append(f"{BODY_PART_LABEL.get(mc['body_part'], mc['body_part'])} positioning")
        sentences.append(f"Most of the lost points came from {_join(what)}.")
    elif not strong:
        sentences.append("No single part of the comparison stood out as the weak spot.")
    if weakest is not None and strongest is not None:
        sentences.append(
            f"{weakest.get('title') or 'One section'} was your weakest section "
            f"({float(weakest['overall']):.0f} vs {float(strongest['overall']):.0f} for "
            f"{strongest.get('title') or 'your best'})."
        )
    if mc and mc.get("message"):
        n = int(mc.get("count") or 1)
        times = f" ({n} times)" if n > 1 else ""
        sentences.append(f"Most common correction{times}: {mc['message']}")

    cmp = compare(report, previous)
    if cmp is not None:
        sentences.append(_compare_sentence(cmp))

    areas = [
        {"component": k, "label": COMPONENT_LABEL[k], "score": float(comps[k]), "lost": pts}
        for k, pts in lost
        if float(comps[k]) < AREA_BELOW
    ][:3]

    best = (report.get("moments") or {}).get("best")
    best_pose = (
        {"learner_t": best.get("learner_t"), "ref_t": best.get("ref_t")}
        if isinstance(best, dict) and best.get("learner_t") is not None
        else None
    )

    if target.get("segment_id") is None and weakest is not None:
        # Full-dance attempt with a clear weak section → practise that section next.
        live = {s.get("id"): s for s in sections}
        sec = live.get(weakest.get("id"))
        practice_next = (
            {
                "segment_id": sec["id"],
                "title": sec.get("title"),
                "start": sec.get("start"),
                "end": sec.get("end"),
                "reason": "weakest_section",
                "score": _num(weakest.get("overall")),
            }
            if sec is not None
            else whole
        )
    elif target.get("segment_id") is None:
        practice_next = whole
    else:
        practice_next = same_target

    return {
        **base,
        "status": "ready",
        "headline": headline,
        "sentences": sentences,
        "strongest_section": _section_ref(strongest),
        "weakest_section": _section_ref(weakest),
        "most_common": mc,
        "areas": areas,
        "best_pose": best_pose,
        "compare": cmp,
        "practice_next": practice_next,
    }
