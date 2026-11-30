from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Index, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from finpanel.core.db import Base, TimestampMixin, UUIDPrimaryKeyMixin


class Category(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "category"
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    emoji: Mapped[str] = mapped_column(String(16), nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False, default="expense")
    is_utility: Mapped[bool] = mapped_column(nullable=False, default=False)
    unit: Mapped[str | None] = mapped_column(String(16))
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The tracker a category belongs to; None is the household's own (Expenses') category.
    tracker_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("tracker.id", ondelete="RESTRICT")
    )


# Declared after the class body so `Category.name` resolves to the mapped column (a
# reference to `func.lower("name")` inside __table_args__ would instead bind the Python
# string "name" as a literal, producing `lower('name')` in the generated SQL).
Index(
    "category_household_name_uq",
    Category.household_id,
    Category.tracker_id,
    func.lower(Category.name),
    unique=True,
    postgresql_nulls_not_distinct=True,
)
