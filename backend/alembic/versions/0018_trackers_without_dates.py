"""trackers without dates: a tracker follows its total, and a manual entry may have no date

Revision ID: 0018
Revises: 0017
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0018"
down_revision: str | None = "0017"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "tracker",
        sa.Column("follow_by", sa.String(length=5), server_default="time", nullable=False),
    )
    op.create_check_constraint("tracker_follow_by_ck", "tracker", "follow_by IN ('time', 'total')")
    op.add_column(
        "bank_transaction",
        sa.Column("date_known", sa.Boolean(), server_default=sa.text("true"), nullable=False),
    )
    op.create_check_constraint(
        "bank_transaction_date_known_manual_ck",
        "bank_transaction",
        "date_known OR source = 'manual'",
    )


def downgrade() -> None:
    op.drop_constraint("bank_transaction_date_known_manual_ck", "bank_transaction", type_="check")
    op.drop_column("bank_transaction", "date_known")
    op.drop_constraint("tracker_follow_by_ck", "tracker", type_="check")
    op.drop_column("tracker", "follow_by")
