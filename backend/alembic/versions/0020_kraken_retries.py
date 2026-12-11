"""Kraken retries: a sync Kraken didn't answer is tried again

Revision ID: 0020
Revises: 0019
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0020"
down_revision: str | None = "0019"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "exchange_connection",
        sa.Column("retry_attempts", sa.SmallInteger(), server_default="0", nullable=False),
    )
    op.add_column(
        "exchange_connection", sa.Column("retry_at", sa.DateTime(timezone=True), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("exchange_connection", "retry_at")
    op.drop_column("exchange_connection", "retry_attempts")
