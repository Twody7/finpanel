"""everyday vs savings: accounts shown in Expenses

Revision ID: 0006
Revises: 0005
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Accounts the monthly plan already treats as savings or investing leave Expenses, as they
# would have had the switch existed when their role was set.
HIDE_DESTINATIONS = """
UPDATE account SET in_expenses = false
WHERE id IN (SELECT account_id FROM plan_account WHERE role IN ('savings', 'investing'))
"""


def upgrade() -> None:
    op.add_column(
        "account",
        sa.Column("in_expenses", sa.Boolean(), server_default=sa.text("true"), nullable=False),
    )
    op.execute(HIDE_DESTINATIONS)


def downgrade() -> None:
    op.drop_column("account", "in_expenses")
