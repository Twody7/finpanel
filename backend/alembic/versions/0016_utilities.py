"""utilities: a category's unit, and the months of consumption a household keeps

Revision ID: 0016
Revises: 0015
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0016"
down_revision: str | None = "0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("category", sa.Column("unit", sa.String(length=16), nullable=True))
    op.create_table(
        "utility_month",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("category_id", sa.Uuid(), nullable=False),
        sa.Column("month", sa.Date(), nullable=False),
        sa.Column("consumption", sa.Numeric(18, 4), nullable=True),
        sa.Column("consumption_source", sa.String(length=8), nullable=True),
        sa.Column("sheet_paid", sa.Numeric(18, 4), nullable=True),
        sa.Column("sheet_paid_currency", sa.String(length=3), nullable=True),
        sa.CheckConstraint("extract(day from month) = 1", name="utility_month_month_ck"),
        sa.CheckConstraint("consumption >= 0", name="utility_month_consumption_ck"),
        sa.CheckConstraint(
            "(consumption IS NULL AND consumption_source IS NULL) OR "
            "(consumption IS NOT NULL AND consumption_source IS NOT NULL AND "
            "consumption_source IN ('typed', 'import'))",
            name="utility_month_source_ck",
        ),
        sa.CheckConstraint(
            "(sheet_paid IS NULL) = (sheet_paid_currency IS NULL)",
            name="utility_month_paid_currency_ck",
        ),
        sa.CheckConstraint(
            "consumption IS NOT NULL OR sheet_paid IS NOT NULL",
            name="utility_month_has_value_ck",
        ),
        sa.ForeignKeyConstraint(["household_id"], ["household.id"]),
        sa.ForeignKeyConstraint(["category_id"], ["category.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("household_id", "category_id", "month", name="utility_month_uq"),
    )
    op.create_index("ix_utility_month_household_month", "utility_month", ["household_id", "month"])
    # Utilities are spending: an income category never carries the flag.
    op.execute("UPDATE category SET is_utility = false WHERE kind = 'income' AND is_utility")
    # The page is on for a household that already chose its pages; with no stored list the
    # default (every page) applies. Plain SQL, so it does not depend on the settings validator.
    op.execute(
        "UPDATE setting SET value_plain = value_plain || '[\"utilities\"]'::jsonb "
        "WHERE key = 'navigation.enabled_pages' AND value_plain IS NOT NULL "
        "AND jsonb_typeof(value_plain) = 'array' AND NOT value_plain ? 'utilities'"
    )


def downgrade() -> None:
    op.execute(
        "UPDATE setting SET value_plain = value_plain - 'utilities' "
        "WHERE key = 'navigation.enabled_pages' AND value_plain IS NOT NULL "
        "AND jsonb_typeof(value_plain) = 'array'"
    )
    op.drop_index("ix_utility_month_household_month", table_name="utility_month")
    op.drop_table("utility_month")
    op.drop_column("category", "unit")
