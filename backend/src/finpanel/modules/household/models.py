from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, CheckConstraint, DateTime, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from finpanel.core.db import Base, TimestampMixin, UUIDPrimaryKeyMixin


class Household(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "household"
    __table_args__ = (CheckConstraint("singleton", name="household_singleton"),)
    name: Mapped[str] = mapped_column(String(120), nullable=False, default="My household")
    base_currency: Mapped[str] = mapped_column(String(3), nullable=False, default="EUR")
    locale: Mapped[str] = mapped_column(String(10), nullable=False, default="en-GB")
    number_format: Mapped[str] = mapped_column(String(10), nullable=False, default="auto")
    setup_completed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # When the owner confirmed they saved a copy of the master key (wizard's Encryption step).
    master_key_acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Wizard step -> "done" | "skipped"; lets the wizard reopen where the user left off.
    setup_progress: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default="{}"
    )
    # Exactly one row: constant TRUE with a unique index.
    singleton: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, unique=True)
