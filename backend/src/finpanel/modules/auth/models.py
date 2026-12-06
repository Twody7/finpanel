from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, INET, JSONB
from sqlalchemy.orm import Mapped, mapped_column

from finpanel.core.db import Base, TimestampMixin, UUIDPrimaryKeyMixin


class User(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "user"
    household_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("household.id"), nullable=False)
    username: Mapped[str] = mapped_column(String(64), nullable=False)
    password_hash: Mapped[str] = mapped_column(Text, nullable=False)
    totp_secret_encrypted: Mapped[bytes | None] = mapped_column(LargeBinary)
    totp_enabled: Mapped[bool] = mapped_column(nullable=False, default=False)
    totp_last_counter: Mapped[int | None] = mapped_column(Integer)
    recovery_codes_hash: Mapped[list[str]] = mapped_column(
        ARRAY(Text), nullable=False, default=list
    )
    failed_login_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # A temporary password someone else set: it must be replaced before the app opens.
    must_change_password: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    # When an unfinished first sign-in stops being accepted.
    sign_in_deadline: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # A 2FA set up again but not yet confirmed: the old one keeps working until it is.
    totp_pending_secret_encrypted: Mapped[bytes | None] = mapped_column(LargeBinary)
    # Guided tours: {"seen": [tour ids, first seen first], "off": bool} (`auth.tours`).
    tours: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )

    @property
    def sign_in_finished(self) -> bool:
        """Only then does a session reach more than the sign-in routes (`core.deps`)."""
        return self.totp_enabled and not self.must_change_password


# Usernames keep the case they were typed with, but "Dave" and "dave" are the same account.
Index("user_username_lower_uq", func.lower(User.username), unique=True)


class Session(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "session"
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), nullable=False
    )
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    csrf_token: Mapped[str] = mapped_column(String(64), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    idle_expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    user_agent: Mapped[str | None] = mapped_column(Text)
    ip: Mapped[str | None] = mapped_column(INET)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PreAuth(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "pre_auth"
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), nullable=False
    )
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
