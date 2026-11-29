"""Progress dashboard, privacy preferences and delete-everything (Outcome 9, Journey F).
All owner-scoped; numbers come only from stored, still-valid scores."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

from app.api.projects import owned_project
from app.auth.deps import CurrentUser
from app.db.session import get_db
from app.services.progress import apply_retention, delete_user_data, project_progress, user_progress
from app.storage import get_storage

router = APIRouter(tags=["progress"])


@router.get("/api/progress")
def get_progress(
    user: CurrentUser, db: Annotated[Session, Depends(get_db)], response: Response
) -> dict[str, Any]:
    response.headers["Cache-Control"] = "private, no-store"
    return user_progress(db, user)


@router.get("/api/projects/{project_id}/progress")
def get_project_progress(
    project_id: str,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
    response: Response,
) -> dict[str, Any]:
    response.headers["Cache-Control"] = "private, no-store"
    return project_progress(db, owned_project(db, user.id, project_id))


class PreferencesIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    retention: Literal["keep_until_deleted", "30_days", "7_days"] | None = None
    mirror_default: bool | None = None


class PreferencesOut(BaseModel):
    preferences: dict[str, Any]
    videos_removed: int


@router.patch("/api/me/preferences", response_model=PreferencesOut)
def update_preferences(
    body: PreferencesIn, user: CurrentUser, db: Annotated[Session, Depends(get_db)]
) -> PreferencesOut:
    """Validated partial update. A shorter retention applies straight away."""
    prefs = dict(user.preferences or {})
    for k, v in body.model_dump(exclude_none=True).items():
        prefs[k] = v
    user.preferences = prefs
    db.commit()
    removed = apply_retention(db, get_storage(), user)
    return PreferencesOut(preferences=prefs, videos_removed=removed)


@router.delete("/api/me", status_code=204)
def delete_me(user: CurrentUser, db: Annotated[Session, Depends(get_db)]) -> Response:
    """Delete every dance, attempt, score, landmark and video of this user, then the user."""
    delete_user_data(db, get_storage(), user)
    return Response(status_code=204)
