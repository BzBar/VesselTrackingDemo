"""fleets

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-09

DL-12. Named lists of MMSIs the map filters by. Seeds nothing. vtc_app needs its own GRANT (see 0002).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "fleets",
        sa.Column("id", UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("mmsis", JSONB(), server_default=sa.text("'[]'"), nullable=False),
        sa.Column("position", sa.SmallInteger(), server_default=sa.text("0"), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_fleets")),
        sa.UniqueConstraint("name", name=op.f("uq_fleets_name")),
    )
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON fleets TO vtc_app")


def downgrade() -> None:
    op.drop_table("fleets")
