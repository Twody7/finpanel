"""every account counts in totals: drop account.include_in_totals

Revision ID: 0008
Revises: 0007
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Every account counts in balances, net worth and a month close's snapshot from now on.
    # Said as data first, so the drop below loses no choice a person could still be relying on.
    op.execute("UPDATE account SET include_in_totals = true WHERE include_in_totals IS NOT true")
    op.drop_column("account", "include_in_totals")


def downgrade() -> None:
    # Back to counted for every row, as the upgrade left them.
    op.add_column(
        "account",
        sa.Column("include_in_totals", sa.Boolean(), server_default=sa.true(), nullable=False),
    )
