"""Report coaching, practice history and progress (Outcome 9), plus retention and
delete-everything controls.

Everything here reads *stored, still-valid* scores (`services.scoring.valid_stored`): a
dashboard never computes, estimates or back-fills a number. Attempts without a valid stored
score are counted as attempts and shown as "not scored".
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import DanceProject, DanceSegment, PerformanceScore, PracticeSession, User
from app.pose.coach import coach, section_extremes
from app.services.intake import delete_project
from app.services.practice import practice_prefix, target_duration
from app.services.scoring import (
    project_sections,
    score_key,
    stored_score,
    summary_of,
)
from app.storage.base import ObjectStorage

log = logging.getLogger("app.progress")

RETENTION_DAYS: dict[str, int | None] = {
    "keep_until_deleted": None,
    "30_days": 30,
    "7_days": 7,
}


def _aware(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)


def _iso(dt: datetime | None) -> str | None:
    a = _aware(dt)
    return a.isoformat() if a else None


def target_of(
    db: Session, practice: PracticeSession, project: DanceProject | None = None
) -> dict[str, Any]:
    seg = db.get(DanceSegment, practice.segment_id) if practice.segment_id else None
    if seg is not None:
        return {
            "segment_id": seg.id,
            "title": seg.title,
            "start": float(seg.start_time),
            "end": float(seg.end_time),
        }
    project = project or db.get(DanceProject, practice.project_id)
    end = target_duration(project, None) if project else None
    return {"segment_id": None, "title": "Full dance", "start": 0.0, "end": round(end or 0.0, 3)}


class _Scores:
    """Valid stored score rows for one project's attempts, computed once per request."""

    def __init__(self, db: Session, project_id: str) -> None:
        self.db = db
        self.sections = project_sections(db, project_id)

    def row(self, practice: PracticeSession) -> PerformanceScore | None:
        row = stored_score(self.db, practice)
        if row is None or practice.alignment_key is None:
            return None
        secs = self.sections if practice.segment_id is None else []
        if (row.report or {}).get("key") != score_key(practice, secs):
            return None
        return row


def _attempts(db: Session, owner_id: str, project_id: str) -> list[PracticeSession]:
    return list(
        db.scalars(
            select(PracticeSession)
            .where(PracticeSession.project_id == project_id, PracticeSession.owner_id == owner_id)
            .order_by(PracticeSession.created_at, PracticeSession.id)
        ).all()
    )


def previous_attempt(
    db: Session, practice: PracticeSession
) -> tuple[PracticeSession, PerformanceScore] | None:
    """The learner's most recent earlier attempt at the same target with a valid score."""
    scores = _Scores(db, practice.project_id)
    me = _aware(practice.created_at)
    best: tuple[PracticeSession, PerformanceScore] | None = None
    for p in _attempts(db, practice.owner_id, practice.project_id):
        if p.id == practice.id or p.segment_id != practice.segment_id:
            continue
        created = _aware(p.created_at)
        if me is not None and created is not None and created > me:
            continue
        if me is not None and created == me and p.id > practice.id:
            continue
        row = scores.row(p)
        if row is None or row.overall is None:
            continue
        best = (p, row)  # ascending order → the last match is the most recent
    return best


def coach_for(db: Session, practice: PracticeSession, report: dict[str, Any]) -> dict[str, Any]:
    prev = previous_attempt(db, practice)
    previous = None
    if prev is not None:
        p, row = prev
        previous = {"id": p.id, "created_at": _iso(p.created_at), **summary_of(row)}
    return coach(
        report,
        target=target_of(db, practice),
        previous=previous,
        sections=project_sections(db, practice.project_id),
    )


def _entry(
    p: PracticeSession, row: PerformanceScore | None, target: dict[str, Any]
) -> dict[str, Any]:
    summ = summary_of(row) if row is not None else None
    return {
        "id": p.id,
        "created_at": _iso(p.created_at),
        "status": p.status,
        "segment_id": p.segment_id,
        "target_title": target["title"],
        "score_status": summ["status"] if summ else None,
        "overall": summ["overall"] if summ else None,
        "components": summ["components"] if summ else None,
        "version": summ["version"] if summ else None,
        "media_removed": p.media_removed_at is not None,
    }


def _best(entries: list[dict[str, Any]]) -> dict[str, Any] | None:
    scored = [e for e in entries if e["overall"] is not None]
    if not scored:
        return None
    # Highest overall; ties → the earlier attempt (it got there first).
    return max(scored, key=lambda e: (e["overall"], -scored.index(e)))


def project_progress(db: Session, project: DanceProject) -> dict[str, Any]:
    scores = _Scores(db, project.id)
    sections = scores.sections
    seg_rows = {
        s.id: s
        for s in db.scalars(select(DanceSegment).where(DanceSegment.project_id == project.id))
    }
    titles = {s["id"]: s["title"] for s in sections}
    attempts = _attempts(db, project.owner_id, project.id)
    entries: list[dict[str, Any]] = []
    rows: dict[str, PerformanceScore | None] = {}
    for p in attempts:
        row = scores.row(p)
        rows[p.id] = row
        title = titles.get(p.segment_id or "", "Full dance") if p.segment_id else "Full dance"
        entries.append(_entry(p, row, {"title": title}))

    by_target: dict[str | None, list[dict[str, Any]]] = {}
    for e in entries:
        by_target.setdefault(e["segment_id"], []).append(e)

    def target_block(seg_id: str | None) -> dict[str, Any]:
        es = by_target.get(seg_id, [])
        scored = [e for e in es if e["overall"] is not None]
        latest = scored[-1] if scored else None
        prev = scored[-2] if len(scored) >= 2 else None
        first = scored[0] if scored else None
        same_version = bool(
            latest and first and latest["version"] == first["version"] and latest is not first
        )
        return {
            "attempts": len(es),
            "scored": len(scored),
            "latest": latest,
            "best": _best(es),
            "change_since_first": round(latest["overall"] - first["overall"], 1)
            if same_version and latest and first
            else None,
            "change_since_previous": round(latest["overall"] - prev["overall"], 1)
            if latest and prev and latest["version"] == prev["version"]
            else None,
        }

    section_blocks = []
    for s in sections:
        seg = seg_rows.get(s["id"])
        section_blocks.append(
            {
                **s,
                "completed": bool(seg.completed) if seg else False,
                **target_block(s["id"]),
            }
        )
    full = target_block(None)
    scored_all = [e for e in entries if e["overall"] is not None]

    # What to practise next, from measured results only.
    practice_next: dict[str, Any] | None = None
    latest_full = full["latest"]
    if latest_full is not None:
        row = rows.get(latest_full["id"])
        _, weakest = section_extremes((row.report or {}).get("sections") if row else None)
        if weakest is not None and weakest.get("id") in titles:
            practice_next = {
                "segment_id": weakest["id"],
                "title": titles[weakest["id"]],
                "reason": "weakest_section",
                "score": weakest.get("overall"),
                "from_attempt": latest_full["id"],
            }
    if practice_next is None:
        tried = [b for b in section_blocks if b["latest"] is not None]
        if len(tried) >= 1:
            low = min(tried, key=lambda b: (b["latest"]["overall"], b["start"]))
            if low["latest"]["overall"] < 85:
                practice_next = {
                    "segment_id": low["id"],
                    "title": low["title"],
                    "reason": "lowest_section_score",
                    "score": low["latest"]["overall"],
                    "from_attempt": low["latest"]["id"],
                }
    if practice_next is None:
        # Nothing measurably weak: the first section not tried yet, else the first not marked
        # learned; a dance with every section learned and practised → the full dance (None).
        untried = next((b for b in section_blocks if b["attempts"] == 0), None)
        todo = untried or next((b for b in section_blocks if not b["completed"]), None)
        if todo is not None:
            practice_next = {
                "segment_id": todo["id"],
                "title": todo["title"],
                "reason": "untried_section" if untried else "next_unfinished_section",
                "score": None,
                "from_attempt": None,
            }

    ref = project.reference_video
    completed = sum(1 for b in section_blocks if b["completed"])
    return {
        "project_id": project.id,
        "title": project.title,
        "status": project.status,
        "is_demo": project.is_demo,
        "has_poster": bool(ref and ref.thumbnail_key),
        "duration": (ref.canonical_duration or ref.duration) if ref else None,
        "created_at": _iso(project.created_at),
        "sections_total": len(section_blocks),
        "sections_completed": completed,
        "attempts_total": len(entries),
        "scored_total": len(scored_all),
        "last_practiced_at": entries[-1]["created_at"] if entries else None,
        "latest": scored_all[-1] if scored_all else None,
        "best": _best(entries),
        "full_dance": full,
        "sections": section_blocks,
        "history": entries,
        "practice_next": practice_next,
    }


def user_progress(db: Session, user: User) -> dict[str, Any]:
    projects = db.scalars(
        select(DanceProject)
        .where(DanceProject.owner_id == user.id)
        .order_by(DanceProject.created_at.desc(), DanceProject.id.desc())
    ).all()
    out = [project_progress(db, p) for p in projects]
    # Recently practised first, then newest dances.
    out.sort(key=lambda p: (p["last_practiced_at"] or "", p["created_at"] or ""), reverse=True)
    return {
        "dances": out,
        "totals": {
            "dances": len(out),
            "attempts": sum(p["attempts_total"] for p in out),
            "scored": sum(p["scored_total"] for p in out),
            "sections_completed": sum(p["sections_completed"] for p in out),
            "sections_total": sum(p["sections_total"] for p in out),
        },
        "retention": (user.preferences or {}).get("retention", "keep_until_deleted"),
    }


# --- retention ------------------------------------------------------------------------------

FINISHED = ("analyzed", "failed", "needs_subject", "uploaded")


def apply_retention(
    db: Session, storage: ObjectStorage, user: User, now: datetime | None = None
) -> int:
    """Remove attempt videos older than the user's retention window. Scores, feedback and
    measured landmarks stay so history keeps working; replay says the video was removed.
    Attempts still being analysed are left alone. Returns how many attempts were affected."""
    days = RETENTION_DAYS.get((user.preferences or {}).get("retention", ""), None)
    if not days:
        return 0
    cutoff = (now or datetime.now(UTC)) - timedelta(days=days)
    n = 0
    for p in db.scalars(
        select(PracticeSession).where(
            PracticeSession.owner_id == user.id, PracticeSession.media_removed_at.is_(None)
        )
    ).all():
        created = _aware(p.created_at)
        if created is None or created > cutoff or p.status not in FINISHED:
            continue
        prefix = practice_prefix(p.owner_id, p.project_id, p.id)
        p.source_object_key = None
        p.canonical_object_key = None
        p.thumbnail_key = None
        if p.subject and p.subject.get("frame_key"):
            p.subject = {**p.subject, "frame_key": None}
        p.media_removed_at = now or datetime.now(UTC)
        db.commit()  # rows first: a crash after this leaves only unreachable objects
        try:
            storage.delete_prefix(prefix)
        except Exception:  # pragma: no cover - logged; the next pass retries nothing, keys gone
            log.exception("retention_delete_failed", extra={"practice_id": p.id})
        n += 1
    if n:
        log.info("retention_applied", extra={"user_id": user.id, "attempts": n})
    return n


def apply_retention_all(db: Session, storage: ObjectStorage) -> int:
    total = 0
    for user in db.scalars(select(User)).all():
        if RETENTION_DAYS.get((user.preferences or {}).get("retention", "")):
            total += apply_retention(db, storage, user)
    return total


def delete_user_data(db: Session, storage: ObjectStorage, user: User) -> int:
    """Delete every dance, attempt, score and object of the user, then the user."""
    projects = db.scalars(select(DanceProject).where(DanceProject.owner_id == user.id)).all()
    for p in projects:
        delete_project(db, storage, p)
    uid = user.id
    db.delete(user)
    db.commit()
    storage.delete_prefix(f"users/{uid}")
    return len(projects)


__all__ = [
    "RETENTION_DAYS",
    "apply_retention",
    "apply_retention_all",
    "coach_for",
    "delete_user_data",
    "previous_attempt",
    "project_progress",
    "target_of",
    "user_progress",
]
