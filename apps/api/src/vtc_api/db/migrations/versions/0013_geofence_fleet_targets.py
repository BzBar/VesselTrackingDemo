"""geofence fleet targets

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-09

DL-14. by_group / by_type target values are fleet / vessel type rule ids now, by_asset_list MMSIs.
Rules with the old free-text values become `all` and paused, with a note, so none silently matches
nothing. Same text as vtc_api.local.LEGACY_TARGET_NOTE. No schema change.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

NOTE = (
    " [Paused: it targeted free-text groups or types, which no longer exist. It now targets All"
    " assets. Pick a Fleet, Vessel type or Specific vessels and re-enable it.]"
)


def upgrade() -> None:
    op.execute(
        f"""
        UPDATE geofences
        SET target_mode = 'all', target_values = '{{}}', enabled = false,
            description = description || '{NOTE}'
        WHERE target_mode IN ('by_group', 'by_type')
           OR (target_mode = 'by_asset_list'
               AND EXISTS (SELECT 1 FROM unnest(target_values) v WHERE v !~ '^[0-9]{{9}}$'))
        """
    )


def downgrade() -> None:
    pass  # the old values are gone; the paused rules stay as they are
