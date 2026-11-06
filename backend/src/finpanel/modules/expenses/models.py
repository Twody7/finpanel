from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column

from finpanel.core.db import Base, Money, TimestampMixin, UUIDPrimaryKeyMixin


class CategorisationRule(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """A normalised phrase and what to do with the entries whose description contains it."""

    __tablename__ = "categorisation_rule"
    __table_args__ = (
        # One rule per pattern AND amount: "streamly" for any amount beside "streamly" at -9.99.
        # NULLS NOT DISTINCT keeps two text-only rules with one pattern a duplicate; a bill
        # added by hand has no pattern and collides with nothing.
        Index(
            "categorisation_rule_pattern_uq",
            "household_id",
            "pattern",
            "amount",
            "amount_currency",
            unique=True,
            postgresql_nulls_not_distinct=True,
            postgresql_where=text("pattern IS NOT NULL"),
        ),
        CheckConstraint(
            "frequency IN ('monthly', 'quarterly', 'yearly', 'custom')",
            name="categorisation_rule_frequency_ck",
        ),
        CheckConstraint(
            "(frequency IN ('quarterly', 'yearly')) = (due_month IS NOT NULL) "
            "AND (due_month IS NULL OR due_month BETWEEN 1 AND 12)",
            name="categorisation_rule_due_month_ck",
        ),
        CheckConstraint(
            "(frequency = 'custom') = (months IS NOT NULL) "
            "AND (months IS NULL OR (cardinality(months) BETWEEN 1 AND 12 "
            "AND months <@ ARRAY[1,2,3,4,5,6,7,8,9,10,11,12]::smallint[]))",
            name="categorisation_rule_months_ck",
        ),
        CheckConstraint(
            "(planned_amount IS NULL) = (planned_currency IS NULL) "
            "AND (planned_amount IS NULL OR planned_amount > 0)",
            name="categorisation_rule_planned_ck",
        ),
        CheckConstraint(
            "pattern IS NOT NULL OR (label IS NOT NULL AND planned_amount IS NOT NULL "
            "AND is_recurring AND action = 'categorise' AND amount IS NULL)",
            name="categorisation_rule_hand_added_ck",
        ),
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
        CheckConstraint(
            "(amount IS NULL) = (amount_currency IS NULL)", name="categorisation_rule_amount_ck"
        ),
        CheckConstraint(
            "amount IS NULL OR amount <> 0", name="categorisation_rule_amount_nonzero_ck"
        ),
        CheckConstraint(
            "label IS NULL OR length(btrim(label)) > 0", name="categorisation_rule_label_ck"
        ),
    )
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    # NULL for a bill added by hand: it matches nothing until it is linked to an entry.
    pattern: Mapped[str | None] = mapped_column(String(200))
    action: Mapped[str] = mapped_column(String(12), nullable=False)
    # Read by sub-project 4 to predict next month's bills. Stored here, not acted on here.
    is_recurring: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # A bill always N months late counts N months earlier; a salary that may land early
    # counts in the next month when booked on or after day D. Never both (a check says so).
    months_earlier: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0)
    next_month_from_day: Mapped[int | None] = mapped_column(SmallInteger)
    # Optional: the exact signed amount (in its currency) an entry must have for this rule to
    # match. A matching rule with an amount beats any rule without one (matching.best_match).
    amount: Mapped[Decimal | None] = mapped_column(Money)
    amount_currency: Mapped[str | None] = mapped_column(String(3))
    # What people call the rule. Shown instead of the pattern (the Monthly plan, the Rules
    # table); the pattern is still what matches.
    label: Mapped[str | None] = mapped_column(String(80))
    # How often a recurring bill falls due. A quarterly bill is due every third month from
    # `due_month`, a yearly one in `due_month` alone, a custom one in each of `months`.
    frequency: Mapped[str] = mapped_column(String(9), nullable=False, server_default="monthly")
    due_month: Mapped[int | None] = mapped_column(SmallInteger)
    months: Mapped[list[int] | None] = mapped_column(ARRAY(SmallInteger))
    # What a bill added by hand is expected to cost before any entry shows it (positive).
    planned_amount: Mapped[Decimal | None] = mapped_column(Money)
    planned_currency: Mapped[str | None] = mapped_column(String(3))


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
