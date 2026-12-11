from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    LargeBinary,
    Numeric,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from finpanel.core.db import Base, Money, TimestampMixin, UUIDPrimaryKeyMixin

# Units, prices and rates need more precision than money does.
Quantity = Numeric(28, 10)


class Instrument(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Something that can be held and priced: an ETF, a stock, a coin."""

    __tablename__ = "instrument"
    __table_args__ = (
        # A coin is also its CoinGecko id: two coins can share a ticker, and every coin's
        # "exchange" is CoinGecko. A listing without one (NULL) is still one per market.
        UniqueConstraint(
            "household_id",
            "kind",
            "symbol",
            "exchange",
            "coingecko_id",
            name="instrument_symbol_uq",
            postgresql_nulls_not_distinct=True,
        ),
        CheckConstraint(
            "kind IN ('etf', 'stock', 'fund', 'crypto', 'other')", name="instrument_kind_ck"
        ),
    )
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    name: Mapped[str] = mapped_column(String(140), nullable=False)
    symbol: Mapped[str] = mapped_column(String(32), nullable=False)
    # A Yahoo exchange code ("GER", "NMS"), or "CoinGecko" for a coin (`coingecko.EXCHANGE`).
    exchange: Mapped[str] = mapped_column(String(32), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    isin: Mapped[str | None] = mapped_column(String(12))
    yahoo_symbol: Mapped[str | None] = mapped_column(String(40))
    av_symbol: Mapped[str | None] = mapped_column(String(40))
    coingecko_id: Mapped[str | None] = mapped_column(String(80))


class Holding(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """An instrument held in an account."""

    __tablename__ = "holding"
    __table_args__ = (
        UniqueConstraint(
            "account_id",
            "instrument_id",
            "exchange_asset",
            name="holding_account_instrument_uq",
            postgresql_nulls_not_distinct=True,
        ),
        CheckConstraint("source IN ('manual', 'exchange')", name="holding_source_ck"),
        # Only a holding at an exchange names the exchange's asset.
        CheckConstraint(
            "(source = 'exchange') = (exchange_asset IS NOT NULL)",
            name="holding_exchange_asset_ck",
        ),
    )
    account_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("account.id", ondelete="CASCADE"), nullable=False
    )
    instrument_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("instrument.id", ondelete="CASCADE"), nullable=False
    )
    source: Mapped[str] = mapped_column(String(10), nullable=False)
    exchange_asset: Mapped[str | None] = mapped_column(String(20))


class LedgerEntry(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """One change to a holding's units: a buy, a sell, an adjustment or an opening balance."""

    __tablename__ = "ledger_entry"
    __table_args__ = (
        UniqueConstraint("holding_id", "external_id", name="ledger_entry_external_uq"),
        CheckConstraint(
            "type IN ('buy', 'sell', 'adjust', 'opening')", name="ledger_entry_type_ck"
        ),
        CheckConstraint(
            "source IN ('manual', 'import_xtb', 'import_degiro', 'kraken')",
            name="ledger_entry_source_ck",
        ),
        # The ledger's rules (`ledger`, `schemas.EntryIn`), kept by the database too: a sale
        # takes units, a buy or an opening adds them, an adjust moves some either way and
        # carries no price or fees of its own; cash moves with its currency or not at all.
        CheckConstraint(
            "(type = 'sell' AND units < 0)"
            " OR (type IN ('buy', 'opening') AND units > 0)"
            " OR (type = 'adjust' AND units <> 0)",
            name="ledger_entry_units_ck",
        ),
        CheckConstraint(
            "price IS NULL OR price > 0",
            name="ledger_entry_price_ck",
        ),
        CheckConstraint(
            "fees IS NULL OR fees >= 0",
            name="ledger_entry_fees_ck",
        ),
        CheckConstraint(
            "(cash_amount IS NULL) = (cash_currency IS NULL)",
            name="ledger_entry_cash_ck",
        ),
        CheckConstraint(
            "type <> 'adjust' OR (price IS NULL AND fees IS NULL)",
            name="ledger_entry_adjust_ck",
        ),
    )
    holding_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("holding.id", ondelete="CASCADE"), nullable=False
    )
    owner_child_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("household_child.id", ondelete="SET NULL")
    )
    day: Mapped[date] = mapped_column(Date, nullable=False)
    type: Mapped[str] = mapped_column(String(10), nullable=False)
    # Signed: sells are negative.
    units: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    # In the instrument's currency.
    price: Mapped[Decimal | None] = mapped_column(Quantity)
    fees: Mapped[Decimal | None] = mapped_column(Money)
    # What moved in the account's cash, signed.
    cash_amount: Mapped[Decimal | None] = mapped_column(Money)
    cash_currency: Mapped[str | None] = mapped_column(String(3))
    source: Mapped[str] = mapped_column(String(15), nullable=False)
    external_id: Mapped[str | None] = mapped_column(String(80))
    note: Mapped[str | None] = mapped_column(String(200))


class Price(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "price"
    __table_args__ = (
        # The latest intraday quote of a day replaces the earlier one; one close per day.
        UniqueConstraint("instrument_id", "day", "is_close", name="price_instrument_day_uq"),
        CheckConstraint("price > 0", name="price_price_ck"),
    )
    instrument_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("instrument.id", ondelete="CASCADE"), nullable=False
    )
    as_of: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    day: Mapped[date] = mapped_column(Date, nullable=False)
    price: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    provider: Mapped[str] = mapped_column(String(20), nullable=False)
    is_close: Mapped[bool] = mapped_column(Boolean, nullable=False)


class FxRate(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "fx_rate"
    __table_args__ = (
        UniqueConstraint("day", "currency", name="fx_rate_day_currency_uq"),
        CheckConstraint("per_eur > 0", name="fx_rate_per_eur_ck"),
    )
    day: Mapped[date] = mapped_column(Date, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    per_eur: Mapped[Decimal] = mapped_column(Quantity, nullable=False)


class ValuationSnapshot(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "valuation_snapshot"
    __table_args__ = (
        UniqueConstraint(
            "household_id",
            "owner_child_id",
            "day",
            name="valuation_snapshot_owner_day_uq",
            postgresql_nulls_not_distinct=True,
        ),
    )
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    owner_child_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("household_child.id", ondelete="CASCADE")
    )
    day: Mapped[date] = mapped_column(Date, nullable=False)
    value: Mapped[Decimal] = mapped_column(Money, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    added: Mapped[Decimal] = mapped_column(Money, nullable=False)
    # {"etf": "123.4500", ...}
    by_kind: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    # Never-priced lines left out of the value.
    missing: Mapped[int] = mapped_column(Integer, nullable=False)


class InvestmentMonthClose(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "investment_month_close"
    __table_args__ = (
        UniqueConstraint("household_id", "month", name="investment_month_close_month_uq"),
    )
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    # The first of the month.
    month: Mapped[date] = mapped_column(Date, nullable=False)
    value: Mapped[Decimal] = mapped_column(Money, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)


class InstrumentLogo(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """A listing's logo as finpanel fetched it (`logos.service`), or that its source has none:
    then `retry_after` says when to ask again. Served from finpanel's own origin only."""

    __tablename__ = "instrument_logo"
    __table_args__ = (
        UniqueConstraint("instrument_id", name="instrument_logo_instrument_uq"),
        # An image with its type and tag, or none and a day to ask again.
        CheckConstraint(
            "(content IS NULL) = (content_type IS NULL) AND (content IS NULL) = (etag IS NULL)"
            " AND (content IS NOT NULL OR retry_after IS NOT NULL)",
            name="instrument_logo_found_ck",
        ),
        CheckConstraint(
            "content_type IN ('image/png', 'image/jpeg', 'image/webp')",
            name="instrument_logo_type_ck",
        ),
        CheckConstraint("octet_length(content) <= 204800", name="instrument_logo_size_ck"),
    )
    instrument_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("instrument.id", ondelete="CASCADE"), nullable=False
    )
    content: Mapped[bytes | None] = mapped_column(LargeBinary)
    content_type: Mapped[str | None] = mapped_column(String(20))
    # A hash of the content: the logo route's ETag.
    etag: Mapped[str | None] = mapped_column(String(64))
    fetched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    # When a source with no logo is asked again; None once one is kept.
    retry_after: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class InstrumentSector(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """How a listing spreads across the sectors, as Yahoo last said (`sectors`): `weights` maps
    each sector key (`pricing.provider.SECTORS`) to its fraction, a decimal string to six
    places, together exactly one. A listing Yahoo had nothing on is `{"unknown": "1.000000"}`.
    A coin has no row: its kind is its sector."""

    __tablename__ = "instrument_sector"
    __table_args__ = (
        UniqueConstraint("instrument_id", name="instrument_sector_instrument_uq"),
        CheckConstraint("jsonb_typeof(weights) = 'object'", name="instrument_sector_weights_ck"),
    )
    instrument_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("instrument.id", ondelete="CASCADE"), nullable=False
    )
    weights: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    source: Mapped[str] = mapped_column(String(20), nullable=False)
    fetched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class ExchangeConnection(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """A read-only key to an exchange account (Kraken's "Query Funds"), one per account. The
    key and its secret are encrypted with the data key (`exchange.service`) and never leave
    finpanel except signed, to the exchange. Disconnecting deletes this row only."""

    __tablename__ = "exchange_connection"
    __table_args__ = (
        UniqueConstraint("account_id", name="exchange_connection_account_uq"),
        CheckConstraint("provider IN ('kraken')", name="exchange_connection_provider_ck"),
        CheckConstraint("status IN ('active', 'failed')", name="exchange_connection_status_ck"),
    )
    account_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("account.id", ondelete="CASCADE"), nullable=False
    )
    provider: Mapped[str] = mapped_column(String(20), nullable=False)
    key_encrypted: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    secret_encrypted: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    # active, or failed: the exchange refused the key (`last_error` says why, never a body).
    status: Mapped[str] = mapped_column(String(10), nullable=False)
    last_error: Mapped[str | None] = mapped_column(Text)
    # A sync Kraken didn't answer is tried again (`exchange.service`, `investments.kraken_retry`):
    # when the next try is due, None while none is, and how many tries have run.
    retry_attempts: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=0, server_default="0"
    )
    retry_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
