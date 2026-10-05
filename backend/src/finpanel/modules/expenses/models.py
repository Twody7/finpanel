from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    ForeignKey,
    Integer,
    SmallInteger,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from finpanel.core.db import Base, Money, TimestampMixin, UUIDPrimaryKeyMixin


class CategorisationRule(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """A normalised phrase and what to do with the entries whose description contains it."""

    __tablename__ = "categorisation_rule"
    __table_args__ = (
        UniqueConstraint("household_id", "pattern", name="categorisation_rule_pattern_uq"),
        CheckConstraint(
            "action IN ('categorise', 'transfer', 'exclude')",
            name="categorisation_rule_action_ck",
        ),
        CheckConstraint(
            "months_earlier BETWEEN 0 AND 12", name="categorisation_rule_months_earlier_ck"
        ),
        CheckConstraint(
            "next_month_from_day IS NULL OR next_month_from_day BETWEEN 2 AND 31",
            name="categorisation_rule_next_month_from_day_ck",
        ),
        CheckConstraint(
            "months_earlier = 0 OR next_month_from_day IS NULL",
            name="categorisation_rule_one_shift_ck",
        ),
    )
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    pattern: Mapped[str] = mapped_column(String(200), nullable=False)
    action: Mapped[str] = mapped_column(String(12), nullable=False)
    # Read by sub-project 4 to predict next month's bills. Stored here, not acted on here.
    is_recurring: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # A bill always N months late counts N months earlier; a salary that may land early
    # counts in the next month when booked on or after day D. Never both (a check says so).
    months_earlier: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0)
    next_month_from_day: Mapped[int | None] = mapped_column(SmallInteger)


class CategorisationRuleOption(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """One category a `categorise` rule offers. One option sorts; two or more is a shortlist."""

    __tablename__ = "categorisation_rule_option"
    __table_args__ = (
        UniqueConstraint("rule_id", "category_id", name="categorisation_rule_option_cat_uq"),
        UniqueConstraint("rule_id", "position", name="categorisation_rule_option_pos_uq"),
    )
    rule_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("categorisation_rule.id", ondelete="CASCADE"), nullable=False
    )
    category_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("category.id", ondelete="RESTRICT"), nullable=False
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False)


class ExpenseImport(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """One spreadsheet import, kept so it can be undone as a whole."""

    __tablename__ = "expense_import"
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    file_name: Mapped[str] = mapped_column(String(255), nullable=False)
    year: Mapped[int] = mapped_column(Integer, nullable=False)
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("user.id", ondelete="SET NULL"))


class ImportedMonthTotal(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """A category's total for one month, from a spreadsheet. Signed like transactions."""

    __tablename__ = "imported_month_total"
    __table_args__ = (
        UniqueConstraint("household_id", "month", "category_id", name="imported_month_total_uq"),
        CheckConstraint("extract(day from month) = 1", name="imported_month_total_month_ck"),
    )
    import_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("expense_import.id", ondelete="CASCADE"), nullable=False
    )
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    month: Mapped[date] = mapped_column(Date, nullable=False)
    category_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("category.id", ondelete="RESTRICT"), nullable=False
    )
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
