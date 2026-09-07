from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import CheckConstraint, DateTime, LargeBinary, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from finpanel.core.db import Base, TimestampMixin, UUIDPrimaryKeyMixin


class DataKey(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "data_key"
    wrapped_key: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    master_key_id: Mapped[str] = mapped_column(String(16), nullable=False)
    retired_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Setting(TimestampMixin, Base):
    __tablename__ = "setting"
    __table_args__ = (
        CheckConstraint(
            "(value_plain IS NULL) <> (value_encrypted IS NULL)", name="setting_exactly_one_value"
        ),
    )
    key: Mapped[str] = mapped_column(Text, primary_key=True)
    # none_as_null: without it, assigning Python None encodes SQL 'null'::jsonb rather than
    # SQL NULL, which would violate setting_exactly_one_value whenever a secret is stored.
    value_plain: Mapped[Any | None] = mapped_column(JSONB(none_as_null=True))
    value_encrypted: Mapped[bytes | None] = mapped_column(LargeBinary)
    is_secret: Mapped[bool] = mapped_column(nullable=False, default=False)
    updated_by: Mapped[uuid.UUID | None] = mapped_column()
