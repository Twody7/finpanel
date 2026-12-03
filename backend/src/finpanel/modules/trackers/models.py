from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from finpanel.core.db import Base, TimestampMixin, UUIDPrimaryKeyMixin


class Tracker(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """A household-defined tracker: its own categories and accounts, kept apart from Expenses.

    `kind` says which sides it has (money in, money out, or both). `income_counted_in` and
    `spending_counted_in` name the household category the tracker's net income or spending
    counts in; a side the kind lacks stays null. The tracker-to-category keys are `use_alter`
    because `category.tracker_id` points back at this table.
    """

    __tablename__ = "tracker"
    __table_args__ = (
        CheckConstraint("kind IN ('in', 'out', 'both')", name="tracker_kind_ck"),
        CheckConstraint(
            "income_counted_in IS NULL OR kind <> 'out'", name="tracker_income_side_ck"
        ),
        CheckConstraint(
            "spending_counted_in IS NULL OR kind <> 'in'", name="tracker_spending_side_ck"
        ),
        CheckConstraint("follow_by IN ('time', 'total')", name="tracker_follow_by_ck"),
    )
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    name: Mapped[str] = mapped_column(String(40), nullable=False)
    kind: Mapped[str] = mapped_column(String(4), nullable=False)
    income_counted_in: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey(
            "category.id", ondelete="RESTRICT", use_alter=True, name="tracker_income_counted_in_fk"
        )
    )
    spending_counted_in: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey(
            "category.id",
            ondelete="RESTRICT",
            use_alter=True,
            name="tracker_spending_counted_in_fk",
        )
    )
    # "time": figures by month; "total": one running total ("Total so far").
    follow_by: Mapped[str] = mapped_column(
        String(5), nullable=False, default="time", server_default="time"
    )
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


Index("tracker_household_name_uq", Tracker.household_id, func.lower(Tracker.name), unique=True)
