"""trackers: a household's own trackers, with their own categories and accounts

Revision ID: 0017
Revises: 0016
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0017"
down_revision: str | None = "0016"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # tracker and category point at each other: tracker is created without its two category
    # keys, category.tracker_id is added, then the keys are added.
    op.create_table(
        "tracker",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=40), nullable=False),
        sa.Column("kind", sa.String(length=4), nullable=False),
        sa.Column("income_counted_in", sa.Uuid(), nullable=True),
        sa.Column("spending_counted_in", sa.Uuid(), nullable=True),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("kind IN ('in', 'out', 'both')", name="tracker_kind_ck"),
        sa.CheckConstraint(
            "income_counted_in IS NULL OR kind <> 'out'", name="tracker_income_side_ck"
        ),
        sa.CheckConstraint(
            "spending_counted_in IS NULL OR kind <> 'in'", name="tracker_spending_side_ck"
        ),
        sa.ForeignKeyConstraint(["household_id"], ["household.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "tracker_household_name_uq",
        "tracker",
        ["household_id", sa.text("lower(name)")],
        unique=True,
    )
    op.add_column("category", sa.Column("tracker_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        "category_tracker_id_fkey",
        "category",
        "tracker",
        ["tracker_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_foreign_key(
        "tracker_income_counted_in_fk",
        "tracker",
        "category",
        ["income_counted_in"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_foreign_key(
        "tracker_spending_counted_in_fk",
        "tracker",
        "category",
        ["spending_counted_in"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.drop_index("category_household_name_uq", table_name="category")
    op.create_index(
        "category_household_name_uq",
        "category",
        ["household_id", "tracker_id", sa.text("lower(name)")],
        unique=True,
        postgresql_nulls_not_distinct=True,
    )
    op.add_column("account", sa.Column("tracker_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        "account_tracker_id_fkey", "account", "tracker", ["tracker_id"], ["id"], ondelete="RESTRICT"
    )
    op.create_index("ix_account_tracker_id", "account", ["tracker_id"])
    # The page is on for a household that already chose its pages; with no stored list the
    # default (every page) applies. Plain SQL, as 0016 does.
    op.execute(
        "UPDATE setting SET value_plain = value_plain || '[\"trackers\"]'::jsonb "
        "WHERE key = 'navigation.enabled_pages' AND value_plain IS NOT NULL "
        "AND jsonb_typeof(value_plain) = 'array' AND NOT value_plain ? 'trackers'"
    )


def downgrade() -> None:
    op.execute(
        "UPDATE setting SET value_plain = value_plain - 'trackers' "
        "WHERE key = 'navigation.enabled_pages' AND value_plain IS NOT NULL "
        "AND jsonb_typeof(value_plain) = 'array'"
    )
    op.drop_index("ix_account_tracker_id", table_name="account")
    op.drop_constraint("account_tracker_id_fkey", "account", type_="foreignkey")
    op.drop_column("account", "tracker_id")
    op.drop_index("category_household_name_uq", table_name="category")
    op.create_index(
        "category_household_name_uq",
        "category",
        ["household_id", sa.text("lower(name)")],
        unique=True,
    )
    op.drop_constraint("tracker_spending_counted_in_fk", "tracker", type_="foreignkey")
    op.drop_constraint("tracker_income_counted_in_fk", "tracker", type_="foreignkey")
    op.drop_constraint("category_tracker_id_fkey", "category", type_="foreignkey")
    op.drop_column("category", "tracker_id")
    op.drop_index("tracker_household_name_uq", table_name="tracker")
    op.drop_table("tracker")
