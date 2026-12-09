"""adapter kind aisstream

Revision ID: 0007
Revises: 0006
Create Date: 2026-12-09

DL-04. `data_sources.adapter_kind` accepts `aisstream` (aisstream.io WebSocket vessels).
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

NAME = "ck_data_sources_adapter_kind_valid"
KINDS = "'commercial_ais', 'commercial_adsb', 'ais_nmea', 'adsb_sbs', 'opensky', 'adsb_v2', 'simulator', 'custom_json'"


def upgrade() -> None:
    op.drop_constraint(op.f(NAME), "data_sources", type_="check")
    op.create_check_constraint(
        op.f(NAME), "data_sources", f"adapter_kind IN ({KINDS}, 'aisstream')"
    )


def downgrade() -> None:
    op.execute("DELETE FROM data_sources WHERE adapter_kind = 'aisstream'")
    op.drop_constraint(op.f(NAME), "data_sources", type_="check")
    op.create_check_constraint(op.f(NAME), "data_sources", f"adapter_kind IN ({KINDS})")
