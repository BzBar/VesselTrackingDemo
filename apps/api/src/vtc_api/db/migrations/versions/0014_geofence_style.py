"""geofence style

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-10

DL-17. geofences.style: fill, fillOpacity (0-0.6), weight (1-6), dash (solid|dashed|dotted).
Existing rows get the default. Same text as vtc_api.db.models.GEOFENCE_STYLE_DEFAULT.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DEFAULT = '{"fill": true, "fillOpacity": 0.15, "weight": 2, "dash": "solid"}'


def upgrade() -> None:
    op.add_column(
        "geofences",
        sa.Column("style", JSONB(), server_default=sa.text(f"'{DEFAULT}'"), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("geofences", "style")
