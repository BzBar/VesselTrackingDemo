"""vessel_type_rules replaces vessel_types

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-09

DL-09. The per-code `vessel_types` table (DL-06) becomes named rules over code ranges. The seed rows
are frozen here (not imported from app code), so later edits to the defaults never change this
migration. vtc_app needs its own GRANT (see 0002).
"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SYMBOLS = ("ship", "barge", "rig", "tanker", "fso")
SEED = (
    ("Fishing", [[30, 30]], "#0D9488"),
    ("Tug/Towing", [[31, 32], [52, 52]], "#C026D3"),
    ("Special craft", [[33, 35], [50, 51], [53, 59]], "#DB2777"),
    ("Pleasure/Sailing", [[36, 37]], "#CA8A04"),
    ("High-speed", [[40, 49]], "#9333EA"),
    ("Passenger", [[60, 69]], "#2563EB"),
    ("Cargo", [[70, 79]], "#16A34A"),
    ("Tanker", [[80, 89]], "#EA580C"),
    ("Other", [[20, 29], [38, 39], [90, 99]], "#64748B"),
    ("Unknown", [[0, 19]], "#94A3B8"),
)


def upgrade() -> None:
    table = op.create_table(
        "vessel_type_rules",
        sa.Column("id", UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("name", sa.Text(), server_default="", nullable=False),
        sa.Column("ranges", JSONB(), server_default=sa.text("'[]'"), nullable=False),
        sa.Column("colour", sa.Text(), server_default="#64748B", nullable=False),
        sa.Column("symbol", sa.Text(), server_default="ship", nullable=False),
        sa.Column("position", sa.SmallInteger(), server_default=sa.text("0"), nullable=False),
        sa.CheckConstraint("colour LIKE '#______'", name=op.f("ck_vessel_type_rules_colour_hex")),
        sa.CheckConstraint(
            f"symbol IN ({', '.join(repr(s) for s in SYMBOLS)})",
            name=op.f("ck_vessel_type_rules_symbol_valid"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_vessel_type_rules")),
    )
    op.bulk_insert(
        table,
        [
            {
                "id": uuid.uuid4(),
                "name": n,
                "ranges": r,
                "colour": c,
                "symbol": "ship",
                "position": i,
            }
            for i, (n, r, c) in enumerate(SEED)
        ],
    )
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON vessel_type_rules TO vtc_app")
    op.drop_table("vessel_types")


def downgrade() -> None:
    # The per-code table comes back empty: the DL-06 list is not re-seeded (use "reset" there).
    op.drop_table("vessel_type_rules")
    op.create_table(
        "vessel_types",
        sa.Column("code", sa.SmallInteger(), autoincrement=False, nullable=False),
        sa.Column("description_en", sa.Text(), nullable=False),
        sa.Column("description_th", sa.Text(), nullable=True),
        sa.Column("colour", sa.Text(), server_default="#64748B", nullable=False),
        sa.Column("symbol", sa.Text(), server_default="arrow", nullable=False),
        sa.CheckConstraint("code BETWEEN 0 AND 99", name=op.f("ck_vessel_types_code_range")),
        sa.CheckConstraint("colour LIKE '#______'", name=op.f("ck_vessel_types_colour_hex")),
        sa.CheckConstraint(
            "symbol IN ('arrow', 'ship', 'boat', 'tug', 'passenger', 'cargo', 'tanker', "
            "'fishing', 'sar', 'law', 'pilot', 'other')",
            name=op.f("ck_vessel_types_symbol_valid"),
        ),
        sa.PrimaryKeyConstraint("code", name=op.f("pk_vessel_types")),
    )
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON vessel_types TO vtc_app")
