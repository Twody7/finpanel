"""The monthly routine: account roles, each month's plan and checklist, and month closes."""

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
    Numeric,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from finpanel.core.db import Base, Money, TimestampMixin, UUIDPrimaryKeyMixin

Share = Numeric(5, 2)


class PlanAccount(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """An account's part in the monthly routine. No row means "not in the routine"."""

    __tablename__ = "plan_account"
    __table_args__ = (
        UniqueConstraint("account_id", name="plan_account_account_uq"),
        CheckConstraint(
            "role IN ('everyday', 'savings', 'investing')", name="plan_account_role_ck"
        ),
        CheckConstraint(
            "(role = 'everyday') = (buffer IS NOT NULL)", name="plan_account_buffer_ck"
        ),
        CheckConstraint("(role <> 'everyday') = (share IS NOT NULL)", name="plan_account_share_ck"),
        CheckConstraint(
            "match_text IS NULL OR role <> 'everyday'", name="plan_account_match_text_ck"
        ),
        CheckConstraint("buffer IS NULL OR buffer >= 0", name="plan_account_buffer_min_ck"),
        CheckConstraint(
            "share IS NULL OR share BETWEEN 0 AND 100", name="plan_account_share_range_ck"
        ),
    )
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    account_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("account.id", ondelete="CASCADE"), nullable=False
    )
    role: Mapped[str] = mapped_column(String(10), nullable=False)
    # Everyday accounts only: what stays put whatever the plan says.
    buffer: Mapped[Decimal | None] = mapped_column(Money)
    # Destinations only: the percentage of what is available that goes here.
    share: Mapped[Decimal | None] = mapped_column(Share)
    # Destinations tracked by hand only: what a transfer to it looks like on the everyday side
    # (a name, a reference or an IBAN), matched case-insensitively.
    match_text: Mapped[str | None] = mapped_column(String(140))


class MonthlyPlan(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """One month's plan, created the first time anything is saved for it.

    The status is derived, never stored: waiting / ready from `started_anyway_at` and the
    incomes, planned / done from `confirmed_at` and the transfer states, closed from the
    month's `month_close` row.
    """

    __tablename__ = "monthly_plan"
    __table_args__ = (
        UniqueConstraint("household_id", "month", name="monthly_plan_month_uq"),
        CheckConstraint("extract(day from month) = 1", name="monthly_plan_month_ck"),
        CheckConstraint("(confirmed_at IS NULL) = (frozen IS NULL)", name="monthly_plan_frozen_ck"),
    )
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    month: Mapped[date] = mapped_column(Date, nullable=False)
    started_anyway_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Frozen on Confirm.
    available: Mapped[Decimal | None] = mapped_column(Money)
    everyday_total: Mapped[Decimal | None] = mapped_column(Money)
    buffers_total: Mapped[Decimal | None] = mapped_column(Money)
    rounding_step: Mapped[str | None] = mapped_column(String(4))
    currency: Mapped[str | None] = mapped_column(String(3))
    # The whole breakdown as it stood on Confirm (schemas.FrozenPlan). plan_line keeps only
    # what the person typed, so Reopen gives that back untouched.
    frozen: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))


class PlanLine(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """What the person changed for one month: an override of a recurring rule, or a one-off."""

    __tablename__ = "plan_line"
    __table_args__ = (
        UniqueConstraint("plan_id", "rule_id", name="plan_line_rule_uq"),
        CheckConstraint("kind IN ('income', 'bill', 'one_off')", name="plan_line_kind_ck"),
        CheckConstraint("(kind = 'one_off') = (rule_id IS NULL)", name="plan_line_rule_ck"),
        CheckConstraint(
            "kind <> 'one_off' OR (label IS NOT NULL AND amount IS NOT NULL)",
            name="plan_line_one_off_ck",
        ),
        CheckConstraint("amount IS NULL OR amount >= 0", name="plan_line_amount_ck"),
    )
    plan_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("monthly_plan.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    rule_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("categorisation_rule.id", ondelete="CASCADE")
    )
    label: Mapped[str | None] = mapped_column(String(120))
    # An override: null keeps the estimate. A one-off: always set. Positive magnitudes.
    amount: Mapped[Decimal | None] = mapped_column(Money)
    category_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("category.id", ondelete="RESTRICT")
    )
    included: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)


class PlanTransfer(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """One line of a confirmed plan's checklist: money to move to one destination."""

    __tablename__ = "plan_transfer"
    __table_args__ = (
        UniqueConstraint("plan_id", "account_id", name="plan_transfer_account_uq"),
        UniqueConstraint("transaction_id", name="plan_transfer_transaction_uq"),
        CheckConstraint(
            "state IN ('todo', 'matched', 'manual', 'skipped')", name="plan_transfer_state_ck"
        ),
        # Not the reverse: a matched entry deleted by an import nulls the link, and the
        # matcher puts that line back to "todo".
        CheckConstraint(
            "transaction_id IS NULL OR state = 'matched'", name="plan_transfer_transaction_ck"
        ),
    )
    plan_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("monthly_plan.id", ondelete="CASCADE"), nullable=False
    )
    account_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("account.id", ondelete="CASCADE"), nullable=False
    )
    share: Mapped[Decimal] = mapped_column(Share, nullable=False)
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    state: Mapped[str] = mapped_column(String(8), nullable=False, default="todo")
    transaction_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("bank_transaction.id", ondelete="SET NULL")
    )
    matched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Entries the person unticked from this line: the matcher never offers them to it again.
    ignored: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    balance_recorded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class MonthClose(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """A month's figures as they stood when it was closed. Updating the figures retakes them."""

    __tablename__ = "month_close"
    __table_args__ = (
        UniqueConstraint("household_id", "month", name="month_close_month_uq"),
        CheckConstraint("extract(day from month) = 1", name="month_close_month_ck"),
    )
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    month: Mapped[date] = mapped_column(Date, nullable=False)
    closed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    spent: Mapped[Decimal] = mapped_column(Money, nullable=False)
    income: Mapped[Decimal] = mapped_column(Money, nullable=False)
    net: Mapped[Decimal] = mapped_column(Money, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    plan_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("monthly_plan.id", ondelete="SET NULL")
    )


class MonthCloseBalance(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Each counted account's latest balance on or before the month's last day."""

    __tablename__ = "month_close_balance"
    close_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("month_close.id", ondelete="CASCADE"), nullable=False
    )
    account_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("account.id", ondelete="CASCADE"), nullable=False
    )
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    as_of: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class MonthCloseCategory(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """One category's total for the closed month, signed like transactions."""

    __tablename__ = "month_close_category"
    __table_args__ = (UniqueConstraint("close_id", "category_id", name="month_close_category_uq"),)
    close_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("month_close.id", ondelete="CASCADE"), nullable=False
    )
    category_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("category.id", ondelete="RESTRICT"), nullable=False
    )
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
