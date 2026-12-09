"""one default basemap per theme

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-05

T-109. The 0001 index allowed one default basemap overall; the web app picks a default per
light/dark theme. No new tables, so no new GRANT to vtc_app.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_index("uq_basemaps_default", table_name="basemaps", postgresql_where="is_default")
    op.create_index(
        "uq_basemaps_default_theme",
        "basemaps",
        [sa.text("coalesce(theme, '')")],
        unique=True,
        postgresql_where="is_default",
    )


def downgrade() -> None:
    # Fails if two themes both have a default: clear one first (data choice left to the operator).
    op.drop_index("uq_basemaps_default_theme", table_name="basemaps", postgresql_where="is_default")
    op.create_index(
        "uq_basemaps_default",
        "basemaps",
        ["is_default"],
        unique=True,
        postgresql_where="is_default",
    )
