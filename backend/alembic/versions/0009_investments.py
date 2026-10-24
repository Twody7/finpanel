"""investments: children, instruments, holdings, ledger, prices, snapshots, logos

Revision ID: 0009
Revises: 0008
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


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
        "household_child",
        *_base(),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=60), nullable=False),
        sa.ForeignKeyConstraint(["household_id"], ["household.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "household_child_name_uq",
        "household_child",
        ["household_id", sa.text("lower(name)")],
        unique=True,
    )
    op.add_column("account", sa.Column("owner_child_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        "account_owner_child_id_fkey",
        "account",
        "household_child",
        ["owner_child_id"],
        ["id"],
        ondelete="SET NULL",
    )

    op.create_table(
        "instrument",
        *_base(),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(length=10), nullable=False),
        sa.Column("name", sa.String(length=140), nullable=False),
        sa.Column("symbol", sa.String(length=32), nullable=False),
        sa.Column("exchange", sa.String(length=32), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("isin", sa.String(length=12), nullable=True),
        sa.Column("yahoo_symbol", sa.String(length=40), nullable=True),
        sa.Column("av_symbol", sa.String(length=40), nullable=True),
        sa.Column("coingecko_id", sa.String(length=80), nullable=True),
        sa.CheckConstraint(
            "kind IN ('etf', 'stock', 'fund', 'crypto', 'other')", name="instrument_kind_ck"
        ),
        sa.ForeignKeyConstraint(["household_id"], ["household.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "household_id",
            "kind",
            "symbol",
            "exchange",
            "coingecko_id",
            name="instrument_symbol_uq",
            postgresql_nulls_not_distinct=True,
        ),
    )

    op.create_table(
        "holding",
        *_base(),
        sa.Column("account_id", sa.Uuid(), nullable=False),
        sa.Column("instrument_id", sa.Uuid(), nullable=False),
        sa.Column("source", sa.String(length=10), nullable=False),
        sa.Column("exchange_asset", sa.String(length=20), nullable=True),
        sa.CheckConstraint("source IN ('manual', 'exchange')", name="holding_source_ck"),
        sa.CheckConstraint(
            "(source = 'exchange') = (exchange_asset IS NOT NULL)",
            name="holding_exchange_asset_ck",
        ),
        sa.ForeignKeyConstraint(["account_id"], ["account.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["instrument_id"], ["instrument.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "account_id",
            "instrument_id",
            "exchange_asset",
            name="holding_account_instrument_uq",
            postgresql_nulls_not_distinct=True,
        ),
    )

    op.create_table(
        "ledger_entry",
        *_base(),
        sa.Column("holding_id", sa.Uuid(), nullable=False),
        sa.Column("owner_child_id", sa.Uuid(), nullable=True),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("type", sa.String(length=10), nullable=False),
        sa.Column("units", sa.Numeric(precision=28, scale=10), nullable=False),
        sa.Column("price", sa.Numeric(precision=28, scale=10), nullable=True),
        sa.Column("fees", sa.Numeric(precision=18, scale=4), nullable=True),
        sa.Column("cash_amount", sa.Numeric(precision=18, scale=4), nullable=True),
        sa.Column("cash_currency", sa.String(length=3), nullable=True),
        sa.Column("source", sa.String(length=15), nullable=False),
        sa.Column("external_id", sa.String(length=80), nullable=True),
        sa.Column("note", sa.String(length=200), nullable=True),
        sa.CheckConstraint(
            "type IN ('buy', 'sell', 'adjust', 'opening')", name="ledger_entry_type_ck"
        ),
        sa.CheckConstraint(
            "source IN ('manual', 'import_xtb', 'import_degiro')", name="ledger_entry_source_ck"
        ),
        sa.CheckConstraint(
            "(type = 'sell' AND units < 0)"
            " OR (type IN ('buy', 'opening') AND units > 0)"
            " OR (type = 'adjust' AND units <> 0)",
            name="ledger_entry_units_ck",
        ),
        sa.CheckConstraint(
            "price IS NULL OR price > 0",
            name="ledger_entry_price_ck",
        ),
        sa.CheckConstraint(
            "fees IS NULL OR fees >= 0",
            name="ledger_entry_fees_ck",
        ),
        sa.CheckConstraint(
            "(cash_amount IS NULL) = (cash_currency IS NULL)",
            name="ledger_entry_cash_ck",
        ),
        sa.CheckConstraint(
            "type <> 'adjust' OR (price IS NULL AND fees IS NULL)",
            name="ledger_entry_adjust_ck",
        ),
        sa.ForeignKeyConstraint(["holding_id"], ["holding.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["owner_child_id"], ["household_child.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("holding_id", "external_id", name="ledger_entry_external_uq"),
    )

    op.create_table(
        "price",
        *_base(),
        sa.Column("instrument_id", sa.Uuid(), nullable=False),
        sa.Column("as_of", sa.DateTime(timezone=True), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("price", sa.Numeric(precision=28, scale=10), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("provider", sa.String(length=20), nullable=False),
        sa.Column("is_close", sa.Boolean(), nullable=False),
        sa.ForeignKeyConstraint(["instrument_id"], ["instrument.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("instrument_id", "day", "is_close", name="price_instrument_day_uq"),
        sa.CheckConstraint("price > 0", name="price_price_ck"),
    )

    op.create_table(
        "fx_rate",
        *_base(),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("per_eur", sa.Numeric(precision=28, scale=10), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("day", "currency", name="fx_rate_day_currency_uq"),
        sa.CheckConstraint("per_eur > 0", name="fx_rate_per_eur_ck"),
    )

    op.create_table(
        "valuation_snapshot",
        *_base(),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("owner_child_id", sa.Uuid(), nullable=True),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("value", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("added", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("by_kind", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("missing", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(["household_id"], ["household.id"]),
        sa.ForeignKeyConstraint(["owner_child_id"], ["household_child.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "household_id",
            "owner_child_id",
            "day",
            name="valuation_snapshot_owner_day_uq",
            postgresql_nulls_not_distinct=True,
        ),
    )

    op.create_table(
        "investment_month_close",
        *_base(),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("month", sa.Date(), nullable=False),
        sa.Column("value", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.ForeignKeyConstraint(["household_id"], ["household.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("household_id", "month", name="investment_month_close_month_uq"),
    )

    op.create_table(
        "instrument_logo",
        *_base(),
        sa.Column("instrument_id", sa.Uuid(), nullable=False),
        sa.Column("content", sa.LargeBinary(), nullable=True),
        sa.Column("content_type", sa.String(length=20), nullable=True),
        sa.Column("etag", sa.String(length=64), nullable=True),
        sa.Column("fetched_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("retry_after", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "(content IS NULL) = (content_type IS NULL) AND (content IS NULL) = (etag IS NULL)"
            " AND (content IS NOT NULL OR retry_after IS NOT NULL)",
            name="instrument_logo_found_ck",
        ),
        sa.CheckConstraint(
            "content_type IN ('image/png', 'image/jpeg', 'image/webp')",
            name="instrument_logo_type_ck",
        ),
        sa.CheckConstraint("octet_length(content) <= 204800", name="instrument_logo_size_ck"),
        sa.ForeignKeyConstraint(["instrument_id"], ["instrument.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("instrument_id", name="instrument_logo_instrument_uq"),
    )


def downgrade() -> None:
    # Exchange accounts exist only for the holdings below; they go with them.
    op.execute("DELETE FROM account WHERE kind = 'exchange'")
    op.drop_table("instrument_logo")
    op.drop_table("investment_month_close")
    op.drop_table("valuation_snapshot")
    op.drop_table("fx_rate")
    op.drop_table("price")
    op.drop_table("ledger_entry")
    op.drop_table("holding")
    op.drop_table("instrument")
    op.drop_constraint("account_owner_child_id_fkey", "account", type_="foreignkey")
    op.drop_column("account", "owner_child_id")
    op.drop_index("household_child_name_uq", table_name="household_child")
    op.drop_table("household_child")
