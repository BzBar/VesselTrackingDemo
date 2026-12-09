"""vessel_types table

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-09

DL-06. AIS ship type code -> description (EN/TH), map colour and symbol, seeded with the standard
0-99 list (vtc_api.db.vessel_type_defaults). vtc_app needs its own GRANT (see 0002).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from vtc_api.db.vessel_type_defaults import SYMBOLS, default_rows

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    table = op.create_table(
        "vessel_types",
        sa.Column("code", sa.SmallInteger(), autoincrement=False, nullable=False),
        sa.Column("description_en", sa.Text(), nullable=False),
        sa.Column("description_th", sa.Text(), nullable=True),
        sa.Column("colour", sa.Text(), server_default="#64748B", nullable=False),
        sa.Column("symbol", sa.Text(), server_default="arrow", nullable=False),
        sa.CheckConstraint("code BETWEEN 0 AND 99", name=op.f("ck_vessel_types_code_range")),
        sa.CheckConstraint("colour LIKE '#______'", name=op.f("ck_vessel_types_colour_hex")),
        sa.CheckConstraint(
            f"symbol IN ({', '.join(repr(s) for s in SYMBOLS)})",
            name=op.f("ck_vessel_types_symbol_valid"),
        ),
        sa.PrimaryKeyConstraint("code", name=op.f("pk_vessel_types")),
    )
    op.bulk_insert(table, default_rows())
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON vessel_types TO vtc_app")


def downgrade() -> None:
    op.drop_table("vessel_types")
