"""counts in another month

Revision ID: 0004
Revises: 0003
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

REPORTING = (
    "coalesce(counts_in_month, "
    "date_trunc('month'::text, effective_date::timestamp without time zone)::date)"
)


def upgrade() -> None:
    op.add_column("bank_transaction", sa.Column("counts_in_month", sa.Date(), nullable=True))
    op.add_column(
        "bank_transaction", sa.Column("counts_in_source", sa.String(length=6), nullable=True)
    )
    op.create_check_constraint(
        "bank_transaction_counts_in_month_first_ck",
        "bank_transaction",
        "counts_in_month IS NULL OR extract(day from counts_in_month) = 1",
    )
    op.create_check_constraint(
        "bank_transaction_counts_in_source_ck",
        "bank_transaction",
        "counts_in_source IS NULL OR counts_in_source IN ('manual', 'rule')",
    )
    op.create_check_constraint(
        "bank_transaction_counts_in_set_ck",
        "bank_transaction",
        "(counts_in_month IS NULL) = (counts_in_source IS NULL)",
    )
    op.create_index(
        "bank_transaction_reporting_month_ix",
        "bank_transaction",
        ["household_id", sa.text(REPORTING)],
    )
    op.add_column(
        "categorisation_rule",
        sa.Column("months_earlier", sa.SmallInteger(), server_default="0", nullable=False),
    )
    op.add_column(
        "categorisation_rule", sa.Column("next_month_from_day", sa.SmallInteger(), nullable=True)
    )
    op.create_check_constraint(
        "categorisation_rule_months_earlier_ck",
        "categorisation_rule",
        "months_earlier BETWEEN 0 AND 12",
    )
    op.create_check_constraint(
        "categorisation_rule_next_month_from_day_ck",
        "categorisation_rule",
        "next_month_from_day IS NULL OR next_month_from_day BETWEEN 2 AND 31",
    )
    op.create_check_constraint(
        "categorisation_rule_one_shift_ck",
        "categorisation_rule",
        "months_earlier = 0 OR next_month_from_day IS NULL",
    )


def downgrade() -> None:
    for name in (
        "categorisation_rule_one_shift_ck",
        "categorisation_rule_next_month_from_day_ck",
        "categorisation_rule_months_earlier_ck",
    ):
        op.drop_constraint(name, "categorisation_rule", type_="check")
    op.drop_column("categorisation_rule", "next_month_from_day")
    op.drop_column("categorisation_rule", "months_earlier")
    op.drop_index("bank_transaction_reporting_month_ix", table_name="bank_transaction")
    for name in (
        "bank_transaction_counts_in_set_ck",
        "bank_transaction_counts_in_source_ck",
        "bank_transaction_counts_in_month_first_ck",
    ):
        op.drop_constraint(name, "bank_transaction", type_="check")
    op.drop_column("bank_transaction", "counts_in_source")
    op.drop_column("bank_transaction", "counts_in_month")
