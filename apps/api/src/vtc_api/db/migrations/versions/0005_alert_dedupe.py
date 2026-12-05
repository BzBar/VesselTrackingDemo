"""alert track id, dedupe key, resolved_by

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-05

T-208. The worker writes alerts: `track_id` is the live track key (`domain:identifier`; the
assets row may not exist yet), `dedupe_key` (geofence:track:in|out) is unique among OPEN alerts,
so a restart or a repeat never opens a second open alert for the same rule and track, while a
breach after an acknowledgement still opens a new one. Loiter / speed keys
(geofence:track:stay:{enteredAtMs}) are unique whatever the status: one alert per stay.
`resolved_by` records who resolved (FR-5). New columns only: the 0002 table GRANT covers them.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("alerts", sa.Column("track_id", sa.Text(), nullable=True))
    op.add_column("alerts", sa.Column("dedupe_key", sa.Text(), nullable=True))
    op.add_column("alerts", sa.Column("resolved_by", sa.UUID(), nullable=True))
    op.create_foreign_key(
        op.f("fk_alerts_resolved_by"), "alerts", "users", ["resolved_by"], ["id"],
        ondelete="SET NULL",
    )  # fmt: skip
    op.create_index(
        "uq_alerts_dedupe_key_open",
        "alerts",
        ["dedupe_key"],
        unique=True,
        postgresql_where="status = 'open'",
    )
    op.create_index(
        "uq_alerts_dedupe_key_stay",
        "alerts",
        ["dedupe_key"],
        unique=True,
        postgresql_where="dedupe_key LIKE '%:stay:%'",
    )


def downgrade() -> None:
    op.drop_index("uq_alerts_dedupe_key_stay", table_name="alerts")
    op.drop_index("uq_alerts_dedupe_key_open", table_name="alerts")
    op.drop_constraint(op.f("fk_alerts_resolved_by"), "alerts", type_="foreignkey")
    for column in ("resolved_by", "dedupe_key", "track_id"):
        op.drop_column("alerts", column)
