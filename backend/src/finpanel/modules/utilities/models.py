from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import CheckConstraint, Date, ForeignKey, Index, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from finpanel.core.db import Base, Money, TimestampMixin, UUIDPrimaryKeyMixin


class UtilityMonth(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """What a household used of one utility in one month, and what a spreadsheet said it paid.

    A row exists only while it carries a value: the consumption (typed or imported) or the
    spreadsheet's paid figure. What was actually paid comes from the month's transactions.
    """

    __tablename__ = "utility_month"
    __table_args__ = (
        UniqueConstraint("household_id", "category_id", "month", name="utility_month_uq"),
        CheckConstraint("extract(day from month) = 1", name="utility_month_month_ck"),
        CheckConstraint("consumption >= 0", name="utility_month_consumption_ck"),
        CheckConstraint(
            "(consumption IS NULL AND consumption_source IS NULL) OR "
            "(consumption IS NOT NULL AND consumption_source IS NOT NULL AND "
            "consumption_source IN ('typed', 'import'))",
            name="utility_month_source_ck",
        ),
        CheckConstraint(
            "(sheet_paid IS NULL) = (sheet_paid_currency IS NULL)",
            name="utility_month_paid_currency_ck",
        ),
        CheckConstraint(
            "consumption IS NOT NULL OR sheet_paid IS NOT NULL",
            name="utility_month_has_value_ck",
        ),
        Index("ix_utility_month_household_month", "household_id", "month"),
    )
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    category_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("category.id", ondelete="RESTRICT"), nullable=False
    )
    month: Mapped[date] = mapped_column(Date, nullable=False)
    consumption: Mapped[Decimal | None] = mapped_column(Money)
    consumption_source: Mapped[str | None] = mapped_column(String(8))
    sheet_paid: Mapped[Decimal | None] = mapped_column(Money)
    sheet_paid_currency: Mapped[str | None] = mapped_column(String(3))
