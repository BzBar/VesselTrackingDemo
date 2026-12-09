"""adapter kind base_station_health

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-09

DL-11. `data_sources.adapter_kind` accepts `base_station_health` (the SIMS-style poller that lists
base station status). No new column, so no server default is needed.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

NAME = "ck_data_sources_adapter_kind_valid"
KINDS = "'commercial_ais', 'commercial_adsb', 'ais_nmea', 'adsb_sbs', 'opensky', 'adsb_v2', 'simulator', 'custom_json', 'aisstream', 'sims_json'"


def upgrade() -> None:
    op.drop_constraint(op.f(NAME), "data_sources", type_="check")
    op.create_check_constraint(
        op.f(NAME), "data_sources", f"adapter_kind IN ({KINDS}, 'base_station_health')"
    )


def downgrade() -> None:
    op.execute("DELETE FROM data_sources WHERE adapter_kind = 'base_station_health'")
    op.drop_constraint(op.f(NAME), "data_sources", type_="check")
    op.create_check_constraint(op.f(NAME), "data_sources", f"adapter_kind IN ({KINDS})")
