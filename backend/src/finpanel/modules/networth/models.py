from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    ForeignKey,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from finpanel.core.db import Base, Money, TimestampMixin, UUIDPrimaryKeyMixin

OWNED_KINDS = ("property", "vehicle", "other_asset")
OWED_KINDS = ("mortgage", "loan", "other_debt")


def _in(column: str, kinds: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(k) for k in kinds)})"


class NetWorthItem(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Something the household owns or owes that no account holds: a flat, a car, a loan."""

    __tablename__ = "net_worth_item"
    __table_args__ = (
        CheckConstraint(_in("kind", OWNED_KINDS + OWED_KINDS), name="net_worth_item_kind_ck"),
        # A debt is never cash on hand, so only something owned can be marked liquid.
        CheckConstraint(
            f"NOT liquid OR {_in('kind', OWNED_KINDS)}", name="net_worth_item_liquid_ck"
        ),
    )

    household_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("household.id"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    kind: Mapped[str] = mapped_column(String(12), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    liquid: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")


class NetWorthValue(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """What an item was worth (or owed) on a day: never negative, the kind gives the sign."""

    __tablename__ = "net_worth_value"
    __table_args__ = (
        UniqueConstraint("item_id", "day", name="net_worth_value_day_uq"),
        CheckConstraint("amount >= 0", name="net_worth_value_amount_ck"),
    )

    item_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("net_worth_item.id", ondelete="CASCADE"), nullable=False
    )
    day: Mapped[date] = mapped_column(Date, nullable=False)
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
