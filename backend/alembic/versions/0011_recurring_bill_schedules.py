"""recurring bill schedules: frequency, due month and planned amount on rules; hand-added bills

Revision ID: 0011
Revises: 0010
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "categorisation_rule",
        sa.Column("frequency", sa.String(length=9), server_default="monthly", nullable=False),
    )
    op.add_column("categorisation_rule", sa.Column("due_month", sa.SmallInteger(), nullable=True))
    op.add_column(
        "categorisation_rule", sa.Column("planned_amount", sa.Numeric(18, 4), nullable=True)
    )
    op.add_column(
        "categorisation_rule", sa.Column("planned_currency", sa.String(length=3), nullable=True)
    )
    op.alter_column(
        "categorisation_rule", "pattern", existing_type=sa.String(length=200), nullable=True
    )
    op.drop_constraint("categorisation_rule_pattern_uq", "categorisation_rule", type_="unique")
    op.create_index(
        "categorisation_rule_pattern_uq",
        "categorisation_rule",
        ["household_id", "pattern", "amount", "amount_currency"],
        unique=True,
        postgresql_nulls_not_distinct=True,
        postgresql_where=sa.text("pattern IS NOT NULL"),
    )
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
    op.create_check_constraint(
        "categorisation_rule_planned_ck",
        "categorisation_rule",
        "(planned_amount IS NULL) = (planned_currency IS NULL) "
        "AND (planned_amount IS NULL OR planned_amount > 0)",
    )
    op.create_check_constraint(
        "categorisation_rule_hand_added_ck",
        "categorisation_rule",
        "pattern IS NOT NULL OR (label IS NOT NULL AND planned_amount IS NOT NULL "
        "AND is_recurring AND action = 'categorise' AND amount IS NULL)",
    )


def downgrade() -> None:
    # Bills added by hand have no pattern: they cannot live in the old shape.
    op.execute("DELETE FROM categorisation_rule WHERE pattern IS NULL")
    for name in (
        "categorisation_rule_hand_added_ck",
        "categorisation_rule_planned_ck",
        "categorisation_rule_due_month_ck",
        "categorisation_rule_frequency_ck",
    ):
        op.drop_constraint(name, "categorisation_rule", type_="check")
    op.drop_index("categorisation_rule_pattern_uq", table_name="categorisation_rule")
    op.alter_column(
        "categorisation_rule", "pattern", existing_type=sa.String(length=200), nullable=False
    )
    op.create_unique_constraint(
        "categorisation_rule_pattern_uq",
        "categorisation_rule",
        ["household_id", "pattern", "amount", "amount_currency"],
        postgresql_nulls_not_distinct=True,
    )
    op.drop_column("categorisation_rule", "planned_currency")
    op.drop_column("categorisation_rule", "planned_amount")
    op.drop_column("categorisation_rule", "due_month")
    op.drop_column("categorisation_rule", "frequency")
