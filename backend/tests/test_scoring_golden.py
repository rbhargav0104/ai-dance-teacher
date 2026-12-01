"""Outcome 7 golden-set relationship tests on REAL footage.

Both committed Mixkit references are analysed by the real worker + MediaPipe; every attempt is
a committed FFmpeg variant of real footage (fixtures/attempts, provenance in
fixtures/fixture_manifest.json). Scores come from the versioned scorer through the public
`/report` API. The expected *relationships* (not absolute numbers) live in the manifest under
`scoring_relations`, so the claims and the fixtures stay together (spec 18 'Calibration',
spec 28 'Golden fixtures').
"""

from __future__ import annotations

import json
import os
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.test_practice_analysis import ATTEMPTS, attempt
from tests.test_reference_analysis import auth, real, run_jobs  # noqa: F401

MANIFEST = ATTEMPTS.parent / "fixture_manifest.json"
REFERENCES = {
    "girl": "mixkit_girl_earphones_28306",
    "boy": "mixkit_boy_funny_28289",
    "man": "pexels_man_dancing_7571381",
}

pytestmark = pytest.mark.skipif(not ATTEMPTS.is_dir(), reason="attempt fixtures missing")


def relations() -> list[dict[str, Any]]:
    rel: list[dict[str, Any]] = json.loads(MANIFEST.read_text())["scoring_relations"]
    return rel


def feedback_relations() -> list[dict[str, Any]]:
    rel: list[dict[str, Any]] = json.loads(MANIFEST.read_text())["feedback_relations"]
    return rel


CORRECTION = ("high", "medium", "low")


def _overlaps(span: list[float], lo: float, hi: float) -> bool:
    return min(span[1], hi) - max(span[0], lo) > 0


def check_feedback(rel: dict[str, Any], reports: dict[str, dict[str, Any]]) -> None:
    """Evaluate one manifest feedback relation (Outcome 8 exit gate)."""
    fb = reports[f"{rel['reference']}:{rel['a']}"]["feedback"]
    assert fb["status"] == "ready", (rel["id"], fb.get("reason"))
    items = fb["items"]
    corrections = [it for it in items if it["severity"] in CORRECTION]
    lo, hi = rel.get("within", [-1e9, 1e9])
    kind = rel["type"]
    seen = [
        (it["category"], it["body_part"], it["reference_span"], it["measured_delta"])
        for it in corrections
    ]
    if kind == "no_corrections":
        assert not corrections, (rel["id"], seen)
    elif kind == "no_corrections_except":
        bad = [
            it
            for it in corrections
            if _overlaps(it["reference_span"], lo, hi)
            and it["category"] not in rel.get("allowed_categories", [])
            and (it["body_part"] not in rel.get("allowed_parts", []) or it["body_part"] is None)
        ]
        assert not bad, (rel["id"], seen)
    elif kind == "item":
        found = [
            it
            for it in corrections
            if it["category"] == rel["category"]
            and ("body_part" not in rel or it["body_part"] == rel["body_part"])
            and (
                "reference_body_part" not in rel
                or it["reference_body_part"] == rel["reference_body_part"]
            )
            and ("mirrored" not in rel or it["mirrored"] is rel["mirrored"])
            and ("kind" not in rel or it["evidence"].get("kind") == rel["kind"])
            and _overlaps(it["reference_span"], lo, hi)
            and (
                "delta" not in rel
                or rel["delta"][0] <= float(it["measured_delta"]) <= rel["delta"][1]
            )
        ]
        cover = sum(
            max(0.0, min(n["reference_span"][1], hi) - max(n["reference_span"][0], lo))
            for n in fb["notes"]
            if n["category"] == "tracking"
        )
        if not found and cover >= rel.get("or_untracked_cover_s", float("inf")):
            return  # honestly not judged on this machine (see the relation's claim)
        if not found:  # say what WAS measured there, so a runner-specific miss is diagnosable
            part = rel.get("body_part")
            levels = [
                (f["ref_t"], f["parts"].get(part)) if part else f["ref_t"]
                for f in fb["overlay"]
                if lo <= f["ref_t"] <= hi
            ]
            notes = [n["reference_span"] for n in fb["notes"]]
            raise AssertionError((rel["id"], seen, "overlay", levels, "untracked", notes))
        it = found[0]
        # Replayable: the replay interval surrounds the moment on both videos.
        rp = it["replay"]
        assert rp["learner_start"] <= it["learner_span"][0] <= it["learner_span"][1]
        assert it["learner_span"][1] <= rp["learner_end"]
        assert rp["reference_start"] <= it["reference_span"][0] <= rp["reference_end"]
        assert it["message"] and it["id"]
    elif kind == "note":
        cover = sum(
            max(0.0, min(n["reference_span"][1], hi) - max(n["reference_span"][0], lo))
            for n in fb["notes"]
            if n["category"] == "tracking"
        )
        assert cover >= rel["min_cover_s"], (rel["id"], [n["reference_span"] for n in fb["notes"]])
    else:  # pragma: no cover - manifest typo
        raise AssertionError(f"unknown feedback relation type {kind}")


def metric(report: dict[str, Any], name: str) -> float:
    if name == "overall":
        v = report["overall"]
    elif name.startswith("coverage."):
        v = report["coverage"][name.split(".", 1)[1]]
    else:
        v = report["components"][name]
    assert isinstance(v, int | float), (name, report["status"], report.get("reason"))
    return float(v)


def check(rel: dict[str, Any], reports: dict[str, dict[str, Any]]) -> None:
    """Evaluate one manifest relation. Raises AssertionError with the measured numbers."""
    ref = rel["reference"]

    def rep(att: str) -> dict[str, Any]:
        return reports[f"{ref}:{att}"]

    kind, m = rel["type"], rel.get("metric", "overall")
    margin = float(rel.get("margin", 0))
    a = rep(rel["a"])
    if kind == "highest":
        others = [metric(rep(o), m) for o in rel["others"]]
        assert metric(a, m) >= max(others) + margin, (rel["id"], metric(a, m), others)
    elif kind == "within":
        va, vb = metric(a, m), metric(rep(rel["b"]), m)
        assert abs(va - vb) <= margin, (rel["id"], va, vb)
    elif kind == "lower":
        va, vb = metric(a, m), metric(rep(rel["b"]), m)
        assert va <= vb - margin, (rel["id"], va, vb)
    elif kind == "drops_more":  # a vs baseline b: `metric` drops more than `than`
        b = rep(rel["b"])
        d1 = metric(b, m) - metric(a, m)
        d2 = metric(b, rel["than"]) - metric(a, rel["than"])
        assert d1 >= d2 + margin, (rel["id"], d1, d2)
    elif kind == "below":
        assert metric(a, m) <= margin, (rel["id"], metric(a, m))
    elif kind == "warning":
        assert rel["has"] in a["warnings"], (rel["id"], a["warnings"])
    elif kind == "status":
        assert a["status"] in rel["in"], (rel["id"], a["status"], a.get("reason"))
    else:  # pragma: no cover - manifest typo
        raise AssertionError(f"unknown relation type {kind}")


def test_golden_scoring_relationships_on_real_footage(
    real: TestClient,  # noqa: F811
    auth: dict[str, str],  # noqa: F811
) -> None:
    rels = relations()
    fb_rels = feedback_relations()
    wanted: dict[str, set[str]] = {}
    for rel in [*rels, *fb_rels]:
        names = {rel["a"], *rel.get("others", []), *([rel["b"]] if "b" in rel else [])}
        wanted.setdefault(rel["reference"], set()).update(names)
    sessions: dict[str, str] = {}
    jobs = 0
    for ref, names in sorted(wanted.items()):
        res = real.post("/api/projects/sample", headers=auth, json={"sample_id": REFERENCES[ref]})
        assert res.status_code == 201, res.text
        pid = res.json()["id"]
        jobs += run_jobs()  # the reference itself (+ earlier attempts), analysed for real
        assert real.get(f"/api/projects/{pid}", headers=auth).json()["status"] == "analyzed"
        for name in sorted(names):
            sessions[f"{ref}:{name}"] = attempt(real, auth, pid, name)["id"]
    assert jobs + run_jobs() == len(wanted) + len(sessions)

    reports: dict[str, dict[str, Any]] = {}
    for key, sid in sessions.items():
        res = real.get(f"/api/practice-sessions/{sid}/report", headers=auth)
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["cached"] is True  # stored by the worker right after analysis
        reports[key] = body["report"]
    if os.environ.get("SCORE_DEBUG"):
        for key, r in sorted(reports.items()):
            print(
                f"{key:28s} {r['status']:10s} overall={r['overall']} {r['components']} "
                f"conf={r['coverage']['confidence']} frames={r['coverage']['compared_frames']} "
                f"{r['warnings']}"
            )

    # Every report: versioned, bounded, evidence-linked, coverage block present.
    for key, r in reports.items():
        assert r["version"] == "score-1" and r["alignment_version"] == "align-2", key
        assert r["weights"]["pose"] == 0.30
        for v in [r["overall"], *r["components"].values()]:
            assert v is None or 0 <= v <= 100, key
        cov = r["coverage"]
        for field in (
            "reference_tracking",
            "learner_tracking",
            "compared_frames",
            "visible_joint_coverage",
            "alignment_confidence",
            "confidence",
        ):
            assert field in cov, (key, field)
        if r["overall"] is not None:
            assert r["evidence"]["pose"]["pairs"] > 0
            assert r["moments"]["worst"] and r["moments"]["best"], key
            assert len(r["sections"]) >= 2, key  # full-dance attempt → per-section breakdown

    failures = []
    for rel in rels:
        try:
            check(rel, reports)
        except AssertionError as exc:
            failures.append(f"{rel['id']}: {rel['claim']} -> {exc}")
    for rel in fb_rels:
        try:
            check_feedback(rel, reports)
        except AssertionError as exc:
            failures.append(f"{rel['id']}: {rel['claim']} -> {exc}")
    assert not failures, "\n".join(failures)

    # Feedback on every scored report: versioned, ids unique, items inside the window, the
    # overlay present, and stored as feedback_items rows (spec 10).
    from app.db.session import get_sessionmaker
    from app.models import FeedbackItem

    db = get_sessionmaker()()
    try:
        for key, r in reports.items():
            fb = r["feedback"]
            assert fb["version"] == "feedback-1", key
            if r["status"] not in ("scored", "qualified"):
                assert fb["status"] == "unavailable" and not fb["items"], key
                continue
            ids = [it["id"] for it in fb["items"] + fb["notes"]]
            assert len(ids) == len(set(ids)), key
            assert fb["overlay"], key
            for it in fb["items"]:
                assert r["window"]["start"] - 1e-6 <= it["reference_time"], key
                assert it["reference_time"] <= r["window"]["end"] + 1e-6, key
                if r["status"] == "qualified":
                    assert it["severity"] != "high" and it["category"] != "positive", key
            if r["status"] == "qualified":
                levels = {v for f in fb["overlay"] for v in f["parts"].values()}
                assert "off" not in levels, key  # no red when confidence is low
            rows = db.query(FeedbackItem).filter_by(practice_session_id=sessions[key]).all()
            assert sorted(row.evidence["item_id"] for row in rows) == sorted(ids), key
    finally:
        db.close()

    # A second request is served from the stored row (determinism of the maths itself is
    # covered in test_scoring_math.py).
    sid = sessions["girl:girl_good"]
    again = real.get(f"/api/practice-sessions/{sid}/report", headers=auth).json()
    assert again["cached"] is True and again["report"] == reports["girl:girl_good"]
