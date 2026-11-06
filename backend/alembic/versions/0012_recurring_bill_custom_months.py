"""recurring bill custom months: a bill due in the months the person ticks

Revision ID: 0012
Revises: 0011
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "categorisation_rule",
        sa.Column("months", postgresql.ARRAY(sa.SmallInteger()), nullable=True),
    )
    for name in ("categorisation_rule_frequency_ck", "categorisation_rule_due_month_ck"):
        op.drop_constraint(name, "categorisation_rule", type_="check")
    op.create_check_constraint(
        "categorisation_rule_frequency_ck",
        "categorisation_rule",
        "frequency IN ('monthly', 'quarterly', 'yearly', 'custom')",
    )
    op.create_check_constraint(
        "categorisation_rule_due_month_ck",
        "categorisation_rule",
        "(frequency IN ('quarterly', 'yearly')) = (due_month IS NOT NULL) "
        "AND (due_month IS NULL OR due_month BETWEEN 1 AND 12)",
    )
    op.create_check_constraint(
        "categorisation_rule_months_ck",
        "categorisation_rule",
        "(frequency = 'custom') = (months IS NOT NULL) "
        "AND (months IS NULL OR (cardinality(months) BETWEEN 1 AND 12 "
        "AND months <@ ARRAY[1,2,3,4,5,6,7,8,9,10,11,12]::smallint[]))",
    )


def downgrade() -> None:
    # The old shape has no custom months: such a bill counts every month again.
    op.execute(
        "UPDATE categorisation_rule SET frequency = 'monthly', months = NULL "
        "WHERE frequency = 'custom'"
    )
    for name in (
        "categorisation_rule_months_ck",
        "categorisation_rule_due_month_ck",
        "categorisation_rule_frequency_ck",
    ):
        op.drop_constraint(name, "categorisation_rule", type_="check")
    op.drop_column("categorisation_rule", "months")
    op.create_check_constraint(
        "categorisation_rule_frequency_ck",
        "categorisation_rule",
        "frequency IN ('monthly', 'quarterly', 'yearly')",
    )
    op.create_check_constraint(
        "categorisation_rule_due_month_ck",
        "categorisation_rule",
        "(frequency = 'monthly') = (due_month IS NULL) "
        "AND (due_month IS NULL OR due_month BETWEEN 1 AND 12)",
    )
