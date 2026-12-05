from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Protocol

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from finpanel.core.db import Base, Money, TimestampMixin, UUIDPrimaryKeyMixin

# `account.display_name`'s width. Narrower than `provider_name` (140), so a connect cuts the
# bank's name to fit (`service._bank_given_name`).
DISPLAY_NAME_LENGTH = 120


class BankConnection(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """One authorised consent with one bank."""

    __tablename__ = "bank_connection"
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    aspsp_name: Mapped[str] = mapped_column(String(120), nullable=False)
    aspsp_country: Mapped[str] = mapped_column(String(2), nullable=False)
    # The provider session id, envelope-encrypted with the data key. It is a bearer
    # credential for this household's bank data, so it never sits in the clear.
    session_id_encrypted: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    # active | expired | revoked | failed
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="active", index=True)
    valid_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    authorized_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    psu_type: Mapped[str] = mapped_column(String(10), nullable=False, default="personal")
    # The last provider failure, message only. Never a response body.
    last_error: Mapped[str | None] = mapped_column(Text)


class BankAuthorization(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """One in-flight attempt, created before the redirect and consumed by the callback."""

    __tablename__ = "bank_authorization"
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    # Only the SHA-256 of the state token is stored. The raw token exists in the redirect URL
    # and nowhere else, so a copy of this table cannot be replayed into a connection.
    state_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    aspsp_name: Mapped[str] = mapped_column(String(120), nullable=False)
    aspsp_country: Mapped[str] = mapped_column(String(2), nullable=False)
    psu_type: Mapped[str] = mapped_column(String(10), nullable=False, default="personal")
    requested_valid_until: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Set when this attempt is a reconnect, so the callback knows which connection it
    # supersedes and can repoint that connection's accounts instead of creating duplicates.
    reconnects_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("bank_connection.id"))


class Account(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "account"
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)  # bank | manual | exchange
    connection_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("bank_connection.id"))
    provider_uid: Mapped[str | None] = mapped_column(Text)
    # Stable across reconnects, which is how a fresh consent finds the accounts it already has.
    identification_hash: Mapped[str | None] = mapped_column(Text, index=True)
    iban: Mapped[str | None] = mapped_column(String(34))
    provider_name: Mapped[str | None] = mapped_column(String(140))
    product: Mapped[str | None] = mapped_column(String(140))
    display_name: Mapped[str] = mapped_column(String(DISPLAY_NAME_LENGTH), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    # broker_cash | exchange_cash | crypto_wallet | cash | other, for manual accounts only. A
    # crypto_wallet holds coins only and never has a balance (`service.is_wallet`).
    manual_kind: Mapped[str | None] = mapped_column(String(20))
    # Whether its entries show in Expenses (lists, counts, totals). Balances and net worth
    # count every account whatever this says. The monthly plan sets it when the account's
    # role changes (savings and investing off, everyday on); a person can override it on the
    # Accounts tab.
    in_expenses: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    # The column keeps the full documented range; the UI offers 6, 12 and 24 only, because
    # PSD2 lets banks demand re-authentication after about four unattended fetches a day.
    sync_interval_hours: Mapped[int] = mapped_column(Integer, nullable=False, default=6)
    history_days: Mapped[int] = mapped_column(Integer, nullable=False, default=90)
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # ok | rate_limited | consent_expired | credentials | error
    last_sync_status: Mapped[str | None] = mapped_column(String(20))
    last_sync_error: Mapped[str | None] = mapped_column(Text)
    # Whose savings these are, when a child's; None means the household's own.
    owner_child_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("household_child.id", ondelete="SET NULL")
    )
    # Archived accounts stop syncing and keep their history.
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The tracker this account belongs to; None is an ordinary household account.
    tracker_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("tracker.id", ondelete="RESTRICT"), index=True
    )


# Unique per connection, and partial only to keep the index small: manual accounts have
# both columns null and are excluded entirely. The partial predicate is NOT what allows
# many manual accounts to coexist — Postgres already permits unlimited duplicate rows in a
# composite unique index whenever either column is NULL.
Index(
    "account_connection_provider_uid_uq",
    Account.connection_id,
    Account.provider_uid,
    unique=True,
    postgresql_where=Account.connection_id.is_not(None) & Account.provider_uid.is_not(None),
)


# A manual account that holds coins a person keeps themselves (a hardware or app wallet). It
# never has a balance: created without one, every balance write refuses it, so it drops out of
# every cash figure by construction; its coins count through investments. No plan role, never
# in Expenses. Banking's service re-exports both names, which every other module uses.
CRYPTO_WALLET = "crypto_wallet"


class _Kinded(Protocol):
    @property
    def kind(self) -> str: ...
    @property
    def manual_kind(self) -> str | None: ...


def is_wallet(account: _Kinded) -> bool:
    """A crypto wallet: an account, or anything that says what kind of account it is (the
    ledger's own view of one)."""
    return account.kind == "manual" and account.manual_kind == CRYPTO_WALLET


class AccountBalance(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """A balance snapshot. The current balance is the most recent row for an account.

    Keeping snapshots rather than mutating one row is what makes month close and net worth
    history possible in later sub-projects, and it makes manual and synced accounts behave
    identically.
    """

    __tablename__ = "account_balance"
    account_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("account.id", ondelete="CASCADE"), nullable=False
    )
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    # The provider's own type (CLBD, XPCD, ...) or "manual".
    balance_type: Mapped[str] = mapped_column(String(20), nullable=False)
    reference_date: Mapped[date | None] = mapped_column(Date)
    source: Mapped[str] = mapped_column(String(10), nullable=False)  # provider | manual
    captured_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


Index(
    "account_balance_latest_idx",
    AccountBalance.account_id,
    AccountBalance.captured_at.desc(),
)


class BankTransaction(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """One entry on an account.

    Named `bank_transaction` rather than `transaction`: the bare word is non-reserved in
    PostgreSQL and would work, but it collides with SQL transactions and SQLAlchemy's
    `Session.transaction` in every query, log line and stack trace.
    """

    __tablename__ = "bank_transaction"
    __table_args__ = (
        UniqueConstraint("account_id", "dedupe_key", name="bank_transaction_dedupe_uq"),
        CheckConstraint(
            "classification IS NULL OR classification IN ('categorised', 'transfer', 'excluded')",
            name="bank_transaction_classification_ck",
        ),
        CheckConstraint(
            "triage_source IS NULL OR "
            "triage_source IN ('manual', 'rule', 'transfer_match', 'plan')",
            name="bank_transaction_triage_source_ck",
        ),
        # coalesce, because `NULL = 'categorised'` is NULL and a NULL check passes.
        CheckConstraint(
            "(coalesce(classification, '') = 'categorised') = (category_id IS NOT NULL)",
            name="bank_transaction_category_ck",
        ),
        CheckConstraint(
            "(classification IS NULL) = (triage_source IS NULL)",
            name="bank_transaction_triage_source_set_ck",
        ),
        CheckConstraint(
            "transfer_peer_id IS NULL OR coalesce(classification, '') = 'transfer'",
            name="bank_transaction_peer_ck",
        ),
        CheckConstraint(
            "counts_in_month IS NULL OR extract(day from counts_in_month) = 1",
            name="bank_transaction_counts_in_month_first_ck",
        ),
        CheckConstraint(
            "counts_in_source IS NULL OR counts_in_source IN ('manual', 'rule')",
            name="bank_transaction_counts_in_source_ck",
        ),
        CheckConstraint(
            "(counts_in_month IS NULL) = (counts_in_source IS NULL)",
            name="bank_transaction_counts_in_set_ck",
        ),
        CheckConstraint("source IN ('bank', 'manual')", name="bank_transaction_source_ck"),
        CheckConstraint(
            "date_known OR source = 'manual'", name="bank_transaction_date_known_manual_ck"
        ),
    )
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    account_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("account.id", ondelete="CASCADE"), nullable=False
    )
    dedupe_key: Mapped[str] = mapped_column(Text, nullable=False)
    provider_transaction_id: Mapped[str | None] = mapped_column(Text)
    entry_reference: Mapped[str | None] = mapped_column(Text)
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)  # signed, negative is out
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False)  # booked | pending
    booking_date: Mapped[date | None] = mapped_column(Date)
    value_date: Mapped[date | None] = mapped_column(Date)
    transaction_date: Mapped[date | None] = mapped_column(Date)
    # Never null: the first of booking, value and transaction date that the bank supplied,
    # falling back to the sync's run date. Pending entries routinely have no booking date, so
    # this is the only date that can safely be sorted, filtered and deduplicated on.
    effective_date: Mapped[date] = mapped_column(Date, nullable=False)
    counterparty_name: Mapped[str | None] = mapped_column(Text)
    # The other side's IBAN, when the bank sends one (money in: the debtor's, money out: the
    # creditor's). The monthly plan matches transfers to accounts tracked by hand on it.
    counterparty_iban: Mapped[str | None] = mapped_column(String(34))
    remittance_information: Mapped[str | None] = mapped_column(Text)
    merchant_category_code: Mapped[str | None] = mapped_column(String(10))
    bank_transaction_code: Mapped[str | None] = mapped_column(String(40))
    # The provider payload as received. Field coverage differs per bank, and this is what
    # makes a mapping mistake fixable without asking every household to re-import.
    raw: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    # Stamped by every sync run that returns this row; the pending sweep deletes rows a run
    # did not return, which is what stops pending entries with no booking date piling up.
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    # Where the entry came from: the bank's feed, or a person who added it by hand. A sync
    # never refreshes, matches or sweeps a manual row, nor lets one widen its window
    # (sync._find_by_key, sync._sweep_pending, sync._oldest_pending), and only manual rows can
    # be edited or deleted (transaction_service.update_manual).
    source: Mapped[str] = mapped_column(
        String(6), nullable=False, default="bank", server_default="bank"
    )
    # False: an entry added by hand with no date (effective_date then holds the day it was
    # added, only to satisfy NOT NULL). Only manual rows can be dateless.
    date_known: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )

    # Triage (sub-project 3). These columns live here so the transaction list, its filters and
    # the keyset indexes stay single-table; what an outcome *means* lives in modules/expenses.
    # A null classification is an entry nobody has sorted yet.
    classification: Mapped[str | None] = mapped_column(String(12))
    category_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("category.id", ondelete="RESTRICT")
    )
    triage_source: Mapped[str | None] = mapped_column(String(16))
    rule_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("categorisation_rule.id", ondelete="SET NULL")
    )
    # A shortlist rule matched: the entry waits in the queue with those options offered first.
    suggested_rule_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("categorisation_rule.id", ondelete="SET NULL")
    )
    transfer_peer_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("bank_transaction.id", ondelete="SET NULL")
    )
    triaged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Which month the entry counts in on the Expenses page, when it is not the month it was
    # booked in (sub-project 4): a late bill, an early salary, a refund for an earlier cost.
    # Null means the month of effective_date. Set by a person ("manual") or by the rule that
    # sorted it ("rule"); what a shift means lives in modules/expenses.
    counts_in_month: Mapped[date | None] = mapped_column(Date)
    counts_in_source: Mapped[str | None] = mapped_column(String(6))


Index(
    "bank_transaction_account_date_idx",
    BankTransaction.account_id,
    BankTransaction.effective_date.desc(),
    BankTransaction.id.desc(),
)
Index(
    "bank_transaction_household_date_idx",
    BankTransaction.household_id,
    BankTransaction.effective_date.desc(),
    BankTransaction.id.desc(),
)
# The "To sort" queue: unsorted, booked, newest first.
Index(
    "bank_transaction_unsorted_idx",
    BankTransaction.household_id,
    BankTransaction.effective_date.desc(),
    BankTransaction.id.desc(),
    postgresql_where=text("classification IS NULL AND status = 'booked'"),
)
Index(
    "bank_transaction_rule_idx",
    BankTransaction.rule_id,
    postgresql_where=BankTransaction.rule_id.is_not(None),
)
# The month an entry reports in: its own override, else the month of its effective date. The
# text is Postgres's own normalised spelling (with the timestamp cast that makes date_trunc
# immutable), so alembic's drift comparison, which diffs expression text, stays quiet.
Index(
    "bank_transaction_reporting_month_ix",
    BankTransaction.household_id,
    text(
        "coalesce(counts_in_month, "
        "date_trunc('month'::text, effective_date::timestamp without time zone)::date)"
    ),
)
