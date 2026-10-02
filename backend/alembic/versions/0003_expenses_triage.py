"""expenses triage

Revision ID: 0003
Revises: 0002
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _timestamps() -> list[sa.Column[object]]:
    return [
        sa.Column(name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)
        for name in ("created_at", "updated_at")
    ]


def upgrade() -> None:
    op.create_table(
        "categorisation_rule",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("pattern", sa.String(length=200), nullable=False),
        sa.Column("action", sa.String(length=12), nullable=False),
        sa.Column("is_recurring", sa.Boolean(), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        *_timestamps(),
        sa.CheckConstraint(
            "action IN ('categorise', 'transfer', 'exclude')", name="categorisation_rule_action_ck"
        ),
        sa.ForeignKeyConstraint(["household_id"], ["household.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("household_id", "pattern", name="categorisation_rule_pattern_uq"),
    )
    op.create_table(
        "categorisation_rule_option",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("rule_id", sa.Uuid(), nullable=False),
        sa.Column("category_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        *_timestamps(),
        sa.ForeignKeyConstraint(["rule_id"], ["categorisation_rule.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["category_id"], ["category.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("rule_id", "category_id", name="categorisation_rule_option_cat_uq"),
        sa.UniqueConstraint("rule_id", "position", name="categorisation_rule_option_pos_uq"),
    )
    op.create_table(
        "expense_import",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("file_name", sa.String(length=255), nullable=False),
        sa.Column("year", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        *_timestamps(),
        sa.ForeignKeyConstraint(["household_id"], ["household.id"]),
        sa.ForeignKeyConstraint(["created_by"], ["user.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_table(
        "imported_month_total",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("import_id", sa.Uuid(), nullable=False),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("month", sa.Date(), nullable=False),
        sa.Column("category_id", sa.Uuid(), nullable=False),
        sa.Column("amount", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        *_timestamps(),
        sa.CheckConstraint("extract(day from month) = 1", name="imported_month_total_month_ck"),
        sa.ForeignKeyConstraint(["import_id"], ["expense_import.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["household_id"], ["household.id"]),
        sa.ForeignKeyConstraint(["category_id"], ["category.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("household_id", "month", "category_id", name="imported_month_total_uq"),
    )

    op.add_column(
        "bank_transaction", sa.Column("classification", sa.String(length=12), nullable=True)
    )
    op.add_column("bank_transaction", sa.Column("category_id", sa.Uuid(), nullable=True))
    op.add_column(
        "bank_transaction", sa.Column("triage_source", sa.String(length=16), nullable=True)
    )
    op.add_column("bank_transaction", sa.Column("rule_id", sa.Uuid(), nullable=True))
    op.add_column("bank_transaction", sa.Column("suggested_rule_id", sa.Uuid(), nullable=True))
    op.add_column("bank_transaction", sa.Column("transfer_peer_id", sa.Uuid(), nullable=True))
    op.add_column(
        "bank_transaction", sa.Column("triaged_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.create_foreign_key(
        "bank_transaction_category_id_fkey",
        "bank_transaction",
        "category",
        ["category_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_foreign_key(
        "bank_transaction_rule_id_fkey",
        "bank_transaction",
        "categorisation_rule",
        ["rule_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_foreign_key(
        "bank_transaction_suggested_rule_id_fkey",
        "bank_transaction",
        "categorisation_rule",
        ["suggested_rule_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_foreign_key(
        "bank_transaction_transfer_peer_id_fkey",
        "bank_transaction",
        "bank_transaction",
        ["transfer_peer_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_check_constraint(
        "bank_transaction_classification_ck",
        "bank_transaction",
        "classification IS NULL OR classification IN ('categorised', 'transfer', 'excluded')",
    )
    op.create_check_constraint(
        "bank_transaction_triage_source_ck",
        "bank_transaction",
        "triage_source IS NULL OR triage_source IN ('manual', 'rule', 'transfer_match')",
    )
    op.create_check_constraint(
        "bank_transaction_category_ck",
        "bank_transaction",
        "(coalesce(classification, '') = 'categorised') = (category_id IS NOT NULL)",
    )
    op.create_check_constraint(
        "bank_transaction_triage_source_set_ck",
        "bank_transaction",
        "(classification IS NULL) = (triage_source IS NULL)",
    )
    op.create_check_constraint(
        "bank_transaction_peer_ck",
        "bank_transaction",
        "transfer_peer_id IS NULL OR coalesce(classification, '') = 'transfer'",
    )
    op.create_index(
        "bank_transaction_unsorted_idx",
        "bank_transaction",
        ["household_id", sa.text("effective_date DESC"), sa.text("id DESC")],
        postgresql_where=sa.text("classification IS NULL AND status = 'booked'"),
    )
    op.create_index(
        "bank_transaction_rule_idx",
        "bank_transaction",
        ["rule_id"],
        postgresql_where=sa.text("rule_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("bank_transaction_rule_idx", table_name="bank_transaction")
    op.drop_index("bank_transaction_unsorted_idx", table_name="bank_transaction")
    for name in (
        "bank_transaction_peer_ck",
        "bank_transaction_triage_source_set_ck",
        "bank_transaction_category_ck",
        "bank_transaction_triage_source_ck",
        "bank_transaction_classification_ck",
    ):
        op.drop_constraint(name, "bank_transaction", type_="check")
    for name in (
        "bank_transaction_transfer_peer_id_fkey",
        "bank_transaction_suggested_rule_id_fkey",
        "bank_transaction_rule_id_fkey",
        "bank_transaction_category_id_fkey",
    ):
        op.drop_constraint(name, "bank_transaction", type_="foreignkey")
    for column in (
        "triaged_at",
        "transfer_peer_id",
        "suggested_rule_id",
        "rule_id",
        "triage_source",
        "category_id",
        "classification",
    ):
        op.drop_column("bank_transaction", column)
    op.drop_table("imported_month_total")
    op.drop_table("expense_import")
    op.drop_table("categorisation_rule_option")
    op.drop_table("categorisation_rule")
