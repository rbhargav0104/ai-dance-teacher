"""FastAPI dependency that resolves the authenticated user for every protected endpoint."""

from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Header
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth.local import InvalidToken, verify_token
from app.auth.supabase import InvalidSupabaseToken, verify_supabase_token
from app.config import AuthMode, Settings, get_settings
from app.db.session import get_db
from app.errors import ApiError
from app.models import User


def get_current_user(
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    authorization: Annotated[str | None, Header()] = None,
) -> User:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise ApiError(401, "unauthenticated", "Sign in to continue.")
    token = authorization.split(" ", 1)[1].strip()
    if settings.auth_mode is AuthMode.supabase:
        return _supabase_user(db, settings, token)
    try:
        user_id = verify_token(settings, token)
    except InvalidToken as exc:
        if exc.expired:
            raise ApiError(401, "session_expired", "Your session expired.") from exc
        raise ApiError(401, "invalid_session", "Your session is not valid.") from exc
    user = db.get(User, user_id)
    if user is None or user.auth_provider != "local":
        raise ApiError(401, "invalid_session", "Your session is not valid.")
    return user


def _supabase_user(db: Session, settings: Settings, token: str) -> User:
    try:
        claims = verify_supabase_token(settings, token)
    except InvalidSupabaseToken as exc:
        if exc.expired:
            raise ApiError(401, "session_expired", "Your session expired.") from exc
        raise ApiError(401, "invalid_session", "Your session is not valid.") from exc

    def find() -> User | None:
        return db.scalars(
            select(User).where(
                User.auth_provider == "supabase", User.auth_provider_id == claims.sub
            )
        ).first()

    user = find()
    if user is not None:
        return user
    # First request from this Supabase account: create its private studio.
    from app.api.session import DEFAULT_PREFERENCES

    user = User(
        auth_provider="supabase",
        auth_provider_id=claims.sub,
        preferences=dict(DEFAULT_PREFERENCES),
    )
    db.add(user)
    try:
        db.commit()
    except IntegrityError:  # a concurrent first request created it
        db.rollback()
        user = find()
        if user is None:
            raise
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]
