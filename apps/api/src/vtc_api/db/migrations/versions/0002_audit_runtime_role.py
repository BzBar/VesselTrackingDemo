"""audit user agent, runtime role vtc_app

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-04

T-105. The app connects as `vtc_app` (DATABASE_URL); migrations run as the table owner
(MIGRATION_DATABASE_URL). vtc_app owns nothing, so it cannot run DDL, drop or disable the
audit_log triggers, and gets only INSERT + SELECT on audit_log.

The role is created here because the migration already runs with the owner's credentials (no
extra init service). Its password comes from VTC_APP_DB_PASSWORD; without it the role stays
NOLOGIN (local dev keeps using the owner URL). Roles are cluster-wide, so downgrade revokes the
grants in this database but keeps the role (other databases on the server may use it).
New tables in later migrations need their own GRANT to vtc_app (tests run the app as vtc_app).
"""

import os
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ROLE = "vtc_app"
DML_TABLES = (
    "users", "roles", "user_roles", "assets", "data_sources", "geofences", "alerts",
    "gis_layers", "gis_features", "basemaps", "bookmarks", "facilities",
)  # fmt: skip


def upgrade() -> None:
    op.add_column("audit_log", sa.Column("user_agent", sa.Text(), nullable=True))
    op.execute(
        f"DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '{ROLE}')"
        f" THEN CREATE ROLE {ROLE} NOLOGIN; END IF; END $$"
    )
    if password := os.environ.get("VTC_APP_DB_PASSWORD"):
        # The password travels as a bind parameter, never inside logged DDL text.
        op.get_bind().execute(
            sa.text("SELECT set_config('vtc.app_password', :pw, true)"), {"pw": password}
        )
        op.execute(
            "DO $$ BEGIN EXECUTE format('ALTER ROLE "
            f"{ROLE} LOGIN PASSWORD %L', current_setting('vtc.app_password')); END $$"
        )
        op.execute("SELECT set_config('vtc.app_password', '', true)")
    op.execute(f"GRANT USAGE ON SCHEMA public TO {ROLE}")
    op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON {', '.join(DML_TABLES)} TO {ROLE}")
    op.execute(f"GRANT SELECT, INSERT ON audit_log TO {ROLE}")  # append-only: no UPDATE/DELETE


def downgrade() -> None:
    op.execute(f"REVOKE ALL ON {', '.join(DML_TABLES)}, audit_log FROM {ROLE}")
    op.execute(f"REVOKE USAGE ON SCHEMA public FROM {ROLE}")
    op.drop_column("audit_log", "user_agent")
