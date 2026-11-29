"""Outcome 9 on real footage: complete report with coach summary, practise-the-weakest loop,
history/latest/best/progress, retention and delete-everything — all owner-scoped and built
from stored, still-valid scores only."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from tests.test_practice_analysis import ATTEMPTS, analysed_girl, attempt
from tests.test_reference_analysis import auth, ffmpeg, real, run_jobs  # noqa: F401

pytestmark = pytest.mark.skipif(not ATTEMPTS.is_dir(), reason="attempt fixtures missing")


def get(c: TestClient, h: dict[str, str], url: str) -> dict[str, Any]:
    res = c.get(url, headers=h)
    assert res.status_code == 200, res.text
    body: dict[str, Any] = res.json()
    return body


def sql(q: str, **params: Any) -> Any:
    from app.config import get_settings

    eng = create_engine(get_settings().resolved_database_url)
    with eng.begin() as conn:
        res = conn.execute(text(q), params)
        out = res.all() if res.returns_rows else None
    eng.dispose()
    return out


def section_cut(tmp_path: Path, name: str, s: dict[str, Any]) -> Path:
    cut = tmp_path / f"{name}_{s['id']}.mp4"
    ffmpeg("-ss", f"{s['start']:.3f}", "-i", str(ATTEMPTS / f"{name}.mp4"), "-t",
           f"{s['end'] - s['start']:.3f}", "-an", "-c:v", "libx264", "-preset", "veryfast",
           "-pix_fmt", "yuv420p", str(cut))  # fmt: skip
    return cut


def test_report_loop_history_retention_and_delete(
    real: TestClient,  # noqa: F811
    auth: dict[str, str],  # noqa: F811
    tmp_path: Path,
) -> None:
    from app.storage import get_storage

    project = analysed_girl(real, auth)
    pid = project["id"]
    sections = get(real, auth, f"/api/projects/{pid}/segments")["sections"]
    assert len(sections) >= 2

    # Nothing practised yet: the dashboard shows the dance with no invented numbers.
    dash = get(real, auth, "/api/progress")
    assert dash["totals"]["dances"] == 1 and dash["totals"]["attempts"] == 0
    d0 = dash["dances"][0]
    assert d0["latest"] is None and d0["best"] is None and d0["history"] == []
    assert d0["practice_next"]["reason"] == "untried_section"
    assert d0["practice_next"]["segment_id"] == sections[0]["id"]

    # Attempt 1 (0.4 s late) and attempt 2 (good), full dance. The worker scores each attempt
    # right after analysis, so history is complete without opening every report.
    late = attempt(real, auth, pid, "girl_late_0_4s")["id"]
    assert run_jobs() == 1
    att = get(real, auth, f"/api/practice-sessions/{late}")
    assert att["scored"] is True and att["score"]["components"]["timing"] is not None
    good = attempt(real, auth, pid, "girl_good")["id"]
    assert run_jobs() == 1

    r_late = get(real, auth, f"/api/practice-sessions/{late}/report")
    r_good = get(real, auth, f"/api/practice-sessions/{good}/report")
    assert r_good["cached"] is True  # stored by the worker
    rep, coach = r_good["report"], r_good["coach"]
    assert coach["version"] == "coach-1" and coach["status"] == "ready"
    assert coach["headline"] and coach["sentences"]
    # The first attempt has nothing to compare with; the second compares with the first.
    assert r_late["coach"]["compare"] is None
    cmp = coach["compare"]
    assert cmp is not None and cmp["previous_id"] == late
    assert cmp["delta"] == pytest.approx(rep["overall"] - r_late["report"]["overall"], abs=0.11)
    # The good attempt is measurably better timed than the late one (golden: 100 vs 73).
    assert cmp["components"]["timing"] > 10 and cmp["direction"] == "up"
    assert "up on your last attempt" in " ".join(coach["sentences"])
    # Strongest/weakest and the next step come from the stored per-section scores.
    scored = [s for s in rep["sections"] if s["status"] == "scored"]
    nxt = coach["practice_next"]
    if coach["weakest_section"] is not None:
        low = min(scored, key=lambda s: s["overall"])
        assert coach["weakest_section"]["id"] == low["id"]
        assert nxt["reason"] == "weakest_section" and nxt["segment_id"] == low["id"]
    else:
        assert nxt["reason"] == "full_dance"

    # Practise the weakest (or first) section → a section attempt in the same history.
    target = next(s for s in sections if s["id"] == (nxt["segment_id"] or sections[0]["id"]))
    cut = section_cut(tmp_path, "girl_good", target)
    with cut.open("rb") as fh:
        res = real.post(
            f"/api/projects/{pid}/practice-sessions",
            headers=auth,
            files={"file": (cut.name, fh, "video/mp4")},
            data={"segment_id": target["id"]},
        )
    assert res.status_code == 201, res.text
    sec = res.json()["id"]
    assert run_jobs() == 1
    r_sec = get(real, auth, f"/api/practice-sessions/{sec}/report")
    assert r_sec["coach"]["compare"] is None  # first attempt at this section
    assert r_sec["coach"]["practice_next"]["segment_id"] == target["id"]

    prog = get(real, auth, f"/api/projects/{pid}/progress")
    assert prog["attempts_total"] == 3 and prog["scored_total"] == 3
    assert [e["id"] for e in prog["history"]] == [late, good, sec]
    assert prog["full_dance"]["attempts"] == 2
    assert prog["full_dance"]["latest"]["id"] == good
    best_full = max((late, r_late), (good, r_good), key=lambda kv: kv[1]["report"]["overall"])
    assert prog["full_dance"]["best"]["id"] == best_full[0]
    assert prog["full_dance"]["change_since_previous"] == pytest.approx(cmp["delta"], abs=0.11)
    blk = next(b for b in prog["sections"] if b["id"] == target["id"])
    assert blk["attempts"] == 1 and blk["latest"]["id"] == sec
    assert prog["latest"]["id"] == sec
    assert prog["best"]["overall"] == max(e["overall"] for e in prog["history"])
    # Marking the section complete counts toward the progress ring.
    res = real.patch(
        f"/api/projects/{pid}/segments/{target['id']}", headers=auth, json={"completed": True}
    )
    assert res.status_code == 200, res.text
    assert get(real, auth, f"/api/projects/{pid}/progress")["sections_completed"] == 1
    dash = get(real, auth, "/api/progress")
    assert dash["totals"] == {
        "dances": 1, "attempts": 3, "scored": 3, "sections_completed": 1,
        "sections_total": len(sections),
    }  # fmt: skip

    # Owner isolation: same 404 as a missing dance; another user's dashboard is empty.
    other = {"Authorization": f"Bearer {real.post('/api/session').json()['token']}"}
    assert real.get(f"/api/projects/{pid}/progress", headers=other).status_code == 404
    assert get(real, other, "/api/progress")["dances"] == []

    # Retention: invalid values are refused and change nothing.
    for bad in ({"retention": "forever"}, {"retention": "7_days", "role": "admin"}):
        res = real.patch("/api/me/preferences", headers=auth, json=bad)
        assert res.status_code == 422, res.text
    assert get(real, auth, "/api/me")["preferences"]["retention"] == "keep_until_deleted"
    # Age attempt 1 to 10 days; a 7-day window removes only its videos, keeps its score.
    old = (datetime.now(UTC) - timedelta(days=10)).replace(tzinfo=None)
    sql("UPDATE practice_sessions SET created_at = :t WHERE id = :i", t=old, i=late)
    storage = get_storage()
    prefix = storage.root / "users"  # type: ignore[attr-defined]
    late_dir = next(p for p in prefix.rglob(late) if p.is_dir())
    assert any(late_dir.iterdir())
    res = real.patch("/api/me/preferences", headers=auth, json={"retention": "7_days"})
    assert res.status_code == 200, res.text
    assert res.json()["videos_removed"] == 1
    assert res.json()["preferences"]["retention"] == "7_days"
    assert not late_dir.exists()
    gone = get(real, auth, f"/api/practice-sessions/{late}")
    assert gone["media_removed"] is True and gone["has_canonical"] is False
    assert gone["scored"] is True  # scores and feedback stay
    res = real.get(f"/api/practice-sessions/{late}/media/canonical", headers=auth)
    assert res.status_code == 410 and res.json()["error"]["code"] == "media_removed"
    res = real.post(f"/api/practice-sessions/{late}/analysis", headers=auth, json={"rerun": True})
    assert res.status_code == 409 and res.json()["error"]["code"] == "media_removed"
    assert get(real, auth, f"/api/practice-sessions/{late}/report")["report"]["overall"] is not None
    assert get(real, auth, f"/api/practice-sessions/{good}")["media_removed"] is False
    # Running the pass again changes nothing more.
    run_jobs()
    assert real.patch("/api/me/preferences", headers=auth, json={}).json()["videos_removed"] == 0

    # Delete everything: every row and object of this user goes; the other user is untouched.
    uid = get(real, auth, "/api/me")["user_id"]
    other_uid = get(real, other, "/api/me")["user_id"]
    assert real.delete("/api/me", headers=auth).status_code == 204
    assert real.get("/api/me", headers=auth).status_code == 401
    assert not (storage.root / "users" / uid).exists()  # type: ignore[attr-defined]
    for table in ("dance_projects", "practice_sessions", "analysis_jobs"):
        n = sql(f"SELECT COUNT(*) FROM {table} WHERE owner_id = :u", u=uid)[0][0]  # noqa: S608
        assert n == 0, table
    for table in ("performance_scores", "feedback_items", "user_pose_frames"):
        assert sql(f"SELECT COUNT(*) FROM {table}")[0][0] == 0, table  # noqa: S608
    assert sql("SELECT COUNT(*) FROM users WHERE id = :u", u=other_uid)[0][0] == 1
