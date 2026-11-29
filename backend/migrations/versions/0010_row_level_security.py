"""row level security (PostgreSQL / Supabase): owners read only their own rows

Defence in depth (spec 26). The API connects as the database owner and enforces ownership on
every endpoint itself; RLS makes sure that any *other* role — Supabase's `anon` and
`authenticated` roles behind PostgREST, or a leaked anon key — can read nothing but the signed-in
user's own rows, and nothing at all from internal tables. Policies are created only where
Supabase's `auth.uid()` exists; elsewhere RLS is still enabled (default deny for non-owners).
SQLite: no-op.

Revision ID: 0010
Revises: 0009
Create Date: 2026-11-30 03:10:00
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The signed-in Supabase account's users.id. A SECURITY DEFINER function, so policies on other
# tables can look it up without re-entering the users policy (which would recurse).
ME = "(SELECT public.adt_current_user_ids())"
ME_FUNCTION = """
CREATE OR REPLACE FUNCTION public.adt_current_user_ids() RETURNS SETOF varchar
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.id FROM public.users u
  WHERE u.auth_provider = 'supabase' AND u.auth_provider_id = (SELECT auth.uid())::text
$$
"""
# Fixed SQL built from constants only (no user input): S608 does not apply.
OWNED_PROJECT = f"project_id IN (SELECT p.id FROM dance_projects p WHERE p.owner_id IN {ME})"  # noqa: S608
OWNED_PRACTICE = (
    f"practice_session_id IN (SELECT s.id FROM practice_sessions s WHERE s.owner_id IN {ME})"  # noqa: S608
)

POLICIES: dict[str, str] = {
    "users": "auth_provider = 'supabase' AND auth_provider_id = (SELECT auth.uid())::text",
    "dance_projects": f"owner_id IN {ME}",
    "practice_sessions": f"owner_id IN {ME}",
    "analysis_jobs": f"owner_id IN {ME}",
    "reference_videos": OWNED_PROJECT,
    "dance_segments": OWNED_PROJECT,
    "reference_pose_frames": (
        "reference_video_id IN (SELECT r.id FROM reference_videos r WHERE r."  # noqa: S608
        + OWNED_PROJECT
        + ")"
    ),
    "user_pose_frames": OWNED_PRACTICE,
    "performance_scores": OWNED_PRACTICE,
    "feedback_items": OWNED_PRACTICE,
}
INTERNAL = ("worker_heartbeats", "rate_limit_counters", "alembic_version")


def _has_auth_uid() -> bool:
    bind = op.get_bind()
    fn = bind.exec_driver_sql("SELECT to_regprocedure('auth.uid()') IS NOT NULL").scalar()
    role = bind.exec_driver_sql("SELECT 1 FROM pg_roles WHERE rolname = 'authenticated'").scalar()
    return bool(fn) and bool(role)


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    with_policies = _has_auth_uid()
    if with_policies:
        op.execute(ME_FUNCTION)
        op.execute("REVOKE ALL ON FUNCTION public.adt_current_user_ids() FROM PUBLIC")
        op.execute("GRANT EXECUTE ON FUNCTION public.adt_current_user_ids() TO authenticated")
    for table, using in POLICIES.items():
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        if with_policies:
            op.execute(
                f"CREATE POLICY owner_read ON {table} FOR SELECT TO authenticated USING ({using})"
            )
    for table in INTERNAL:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    for table in POLICIES:
        op.execute(f"DROP POLICY IF EXISTS owner_read ON {table}")
        op.execute(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY")
    for table in INTERNAL:
        op.execute(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY")
    op.execute("DROP FUNCTION IF EXISTS public.adt_current_user_ids()")
