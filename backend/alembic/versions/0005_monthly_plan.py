"""monthly plan

Revision ID: 0005
Revises: 0004
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

MONEY = sa.Numeric(precision=18, scale=4)
SHARE = sa.Numeric(precision=5, scale=2)
TRIAGE_SOURCES_OLD = "('manual', 'rule', 'transfer_match')"
TRIAGE_SOURCES_NEW = "('manual', 'rule', 'transfer_match', 'plan')"
# The Transfers page became the Monthly plan: rename its key in the stored menu setting.
RENAME_PAGE = """
UPDATE setting SET value_plain = (
    SELECT coalesce(
        jsonb_agg(CASE WHEN e = to_jsonb(CAST(:old AS text))
                       THEN to_jsonb(CAST(:new AS text)) ELSE e END
                  ORDER BY n),
        '[]'::jsonb)
    FROM jsonb_array_elements(value_plain) WITH ORDINALITY AS x(e, n))
WHERE key = 'navigation.enabled_pages' AND jsonb_typeof(value_plain) = 'array'
"""


def _timestamps() -> list[sa.Column[object]]:
    return [
        sa.Column(name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)
        for name in ("created_at", "updated_at")
    ]


def _triage_source_check(values: str) -> None:
    op.drop_constraint("bank_transaction_triage_source_ck", "bank_transaction", type_="check")
    op.create_check_constraint(
        "bank_transaction_triage_source_ck",
        "bank_transaction",
        f"triage_source IS NULL OR triage_source IN {values}",
    )


def upgrade() -> None:
    op.add_column(
        "bank_transaction", sa.Column("counterparty_iban", sa.String(length=34), nullable=True)
    )
    _triage_source_check(TRIAGE_SOURCES_NEW)
    op.create_table(
        "plan_account",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("account_id", sa.Uuid(), nullable=False),
        sa.Column("role", sa.String(length=10), nullable=False),
        sa.Column("buffer", MONEY, nullable=True),
        sa.Column("share", SHARE, nullable=True),
        sa.Column("match_text", sa.String(length=140), nullable=True),
        *_timestamps(),
        sa.CheckConstraint(
            "role IN ('everyday', 'savings', 'investing')", name="plan_account_role_ck"
        ),
        sa.CheckConstraint(
            "(role = 'everyday') = (buffer IS NOT NULL)", name="plan_account_buffer_ck"
        ),
        sa.CheckConstraint(
            "(role <> 'everyday') = (share IS NOT NULL)", name="plan_account_share_ck"
        ),
        sa.CheckConstraint(
            "match_text IS NULL OR role <> 'everyday'", name="plan_account_match_text_ck"
        ),
        sa.CheckConstraint("buffer IS NULL OR buffer >= 0", name="plan_account_buffer_min_ck"),
        sa.CheckConstraint(
            "share IS NULL OR share BETWEEN 0 AND 100", name="plan_account_share_range_ck"
        ),
        sa.ForeignKeyConstraint(["household_id"], ["household.id"]),
        sa.ForeignKeyConstraint(["account_id"], ["account.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("account_id", name="plan_account_account_uq"),
    )
    op.create_table(
        "monthly_plan",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("month", sa.Date(), nullable=False),
        sa.Column("started_anyway_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("available", MONEY, nullable=True),
        sa.Column("everyday_total", MONEY, nullable=True),
        sa.Column("buffers_total", MONEY, nullable=True),
        sa.Column("rounding_step", sa.String(length=4), nullable=True),
        sa.Column("currency", sa.String(length=3), nullable=True),
        sa.Column("frozen", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        *_timestamps(),
        sa.CheckConstraint("extract(day from month) = 1", name="monthly_plan_month_ck"),
        sa.CheckConstraint(
            "(confirmed_at IS NULL) = (frozen IS NULL)", name="monthly_plan_frozen_ck"
        ),
        sa.ForeignKeyConstraint(["household_id"], ["household.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("household_id", "month", name="monthly_plan_month_uq"),
    )
    op.create_table(
        "plan_line",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("plan_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("rule_id", sa.Uuid(), nullable=True),
        sa.Column("label", sa.String(length=120), nullable=True),
        sa.Column("amount", MONEY, nullable=True),
        sa.Column("category_id", sa.Uuid(), nullable=True),
        sa.Column("included", sa.Boolean(), nullable=False),
        *_timestamps(),
        sa.CheckConstraint("kind IN ('income', 'bill', 'one_off')", name="plan_line_kind_ck"),
        sa.CheckConstraint("(kind = 'one_off') = (rule_id IS NULL)", name="plan_line_rule_ck"),
        sa.CheckConstraint(
            "kind <> 'one_off' OR (label IS NOT NULL AND amount IS NOT NULL)",
            name="plan_line_one_off_ck",
        ),
        sa.CheckConstraint("amount IS NULL OR amount >= 0", name="plan_line_amount_ck"),
        sa.ForeignKeyConstraint(["plan_id"], ["monthly_plan.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["rule_id"], ["categorisation_rule.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["category_id"], ["category.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("plan_id", "rule_id", name="plan_line_rule_uq"),
    )
    op.create_table(
        "plan_transfer",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("plan_id", sa.Uuid(), nullable=False),
        sa.Column("account_id", sa.Uuid(), nullable=False),
        sa.Column("share", SHARE, nullable=False),
        sa.Column("amount", MONEY, nullable=False),
        sa.Column("state", sa.String(length=8), nullable=False),
        sa.Column("transaction_id", sa.Uuid(), nullable=True),
        sa.Column("matched_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "ignored",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("balance_recorded_at", sa.DateTime(timezone=True), nullable=True),
        *_timestamps(),
        sa.CheckConstraint(
            "state IN ('todo', 'matched', 'manual', 'skipped')", name="plan_transfer_state_ck"
        ),
        sa.CheckConstraint(
            "transaction_id IS NULL OR state = 'matched'", name="plan_transfer_transaction_ck"
        ),
        sa.ForeignKeyConstraint(["plan_id"], ["monthly_plan.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["account_id"], ["account.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["transaction_id"], ["bank_transaction.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("plan_id", "account_id", name="plan_transfer_account_uq"),
        sa.UniqueConstraint("transaction_id", name="plan_transfer_transaction_uq"),
    )
    op.create_table(
        "month_close",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("month", sa.Date(), nullable=False),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("spent", MONEY, nullable=False),
        sa.Column("income", MONEY, nullable=False),
        sa.Column("net", MONEY, nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("plan_id", sa.Uuid(), nullable=True),
        *_timestamps(),
        sa.CheckConstraint("extract(day from month) = 1", name="month_close_month_ck"),
        sa.ForeignKeyConstraint(["household_id"], ["household.id"]),
        sa.ForeignKeyConstraint(["plan_id"], ["monthly_plan.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("household_id", "month", name="month_close_month_uq"),
    )
    op.create_table(
        "month_close_balance",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("close_id", sa.Uuid(), nullable=False),
        sa.Column("account_id", sa.Uuid(), nullable=False),
        sa.Column("amount", MONEY, nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("as_of", sa.DateTime(timezone=True), nullable=False),
        *_timestamps(),
        sa.ForeignKeyConstraint(["close_id"], ["month_close.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["account_id"], ["account.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_table(
        "month_close_category",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("close_id", sa.Uuid(), nullable=False),
        sa.Column("category_id", sa.Uuid(), nullable=False),
        sa.Column("amount", MONEY, nullable=False),
        *_timestamps(),
        sa.ForeignKeyConstraint(["close_id"], ["month_close.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["category_id"], ["category.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("close_id", "category_id", name="month_close_category_uq"),
    )
    op.execute(sa.text(RENAME_PAGE).bindparams(old="transfers", new="plan"))


def downgrade() -> None:
    op.execute(sa.text(RENAME_PAGE).bindparams(old="plan", new="transfers"))
    for table in (
        "month_close_category",
        "month_close_balance",
        "month_close",
        "plan_transfer",
        "plan_line",
        "monthly_plan",
        "plan_account",
    ):
        op.drop_table(table)
    # An entry the plan sorted stays a transfer, now as if a person had chosen it.
    op.execute("UPDATE bank_transaction SET triage_source = 'manual' WHERE triage_source = 'plan'")
    _triage_source_check(TRIAGE_SOURCES_OLD)
    op.drop_column("bank_transaction", "counterparty_iban")
