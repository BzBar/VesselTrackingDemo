"""user UI language

Revision ID: 0006
Revises: 0005
Create Date: 2026-12-05

T-307 (FR-11). `users.locale` is the user's chosen UI language (`th` | `en`); NULL means not
chosen yet, so the web app falls back to localStorage, the browser language, then Thai.
New column only: the 0002 table GRANT covers it.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("locale", sa.Text(), nullable=True))
    op.create_check_constraint(op.f("ck_users_locale_valid"), "users", "locale IN ('th', 'en')")


def downgrade() -> None:
    op.drop_constraint(op.f("ck_users_locale_valid"), "users", type_="check")
    op.drop_column("users", "locale")
