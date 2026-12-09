"""adapter kind sims_json, OAuth refresh token

Revision ID: 0008
Revises: 0007
Create Date: 2026-12-09

DL-05. `data_sources.adapter_kind` accepts `sims_json`; `oauth_refresh_enc` holds the Fernet-encrypted
OAuth refresh token of a source connected through the browser flow.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

NAME = "ck_data_sources_adapter_kind_valid"
KINDS = "'commercial_ais', 'commercial_adsb', 'ais_nmea', 'adsb_sbs', 'opensky', 'adsb_v2', 'simulator', 'custom_json', 'aisstream'"


def upgrade() -> None:
    op.add_column("data_sources", sa.Column("oauth_refresh_enc", sa.LargeBinary(), nullable=True))
    op.drop_constraint(op.f(NAME), "data_sources", type_="check")
    op.create_check_constraint(
        op.f(NAME), "data_sources", f"adapter_kind IN ({KINDS}, 'sims_json')"
    )


def downgrade() -> None:
    op.execute("DELETE FROM data_sources WHERE adapter_kind = 'sims_json'")
    op.drop_constraint(op.f(NAME), "data_sources", type_="check")
    op.create_check_constraint(op.f(NAME), "data_sources", f"adapter_kind IN ({KINDS})")
    op.drop_column("data_sources", "oauth_refresh_enc")
