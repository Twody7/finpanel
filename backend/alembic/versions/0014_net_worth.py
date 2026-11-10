"""net worth: things owned and debts, and their dated values

Revision ID: 0014
Revises: 0013
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

KINDS = "'property', 'vehicle', 'other_asset', 'mortgage', 'loan', 'other_debt'"
OWNED = "'property', 'vehicle', 'other_asset'"


def _base() -> list[sa.Column]:
    return [
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    ]


def upgrade() -> None:
    op.create_table(
        "net_worth_item",
        *_base(),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("kind", sa.String(length=12), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("liquid", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.CheckConstraint(f"kind IN ({KINDS})", name="net_worth_item_kind_ck"),
        sa.CheckConstraint(f"NOT liquid OR kind IN ({OWNED})", name="net_worth_item_liquid_ck"),
        sa.ForeignKeyConstraint(["household_id"], ["household.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_net_worth_item_household_id", "net_worth_item", ["household_id"])
    op.create_table(
        "net_worth_value",
        *_base(),
        sa.Column("item_id", sa.Uuid(), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("amount", sa.Numeric(18, 4), nullable=False),
        sa.CheckConstraint("amount >= 0", name="net_worth_value_amount_ck"),
        sa.ForeignKeyConstraint(["item_id"], ["net_worth_item.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("item_id", "day", name="net_worth_value_day_uq"),
    )
    # The page is on for a household that already chose its pages; with no stored list the
    # default (every page) applies. Plain SQL, so it does not depend on the settings validator.
    op.execute(
        "UPDATE setting SET value_plain = value_plain || '[\"networth\"]'::jsonb "
        "WHERE key = 'navigation.enabled_pages' AND value_plain IS NOT NULL "
        "AND jsonb_typeof(value_plain) = 'array' AND NOT value_plain ? 'networth'"
    )


def downgrade() -> None:
    op.execute(
        "UPDATE setting SET value_plain = value_plain - 'networth' "
        "WHERE key = 'navigation.enabled_pages' AND value_plain IS NOT NULL "
        "AND jsonb_typeof(value_plain) = 'array'"
    )
    op.drop_table("net_worth_value")
    op.drop_index("ix_net_worth_item_household_id", table_name="net_worth_item")
    op.drop_table("net_worth_item")
