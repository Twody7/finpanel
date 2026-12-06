"""The two-factor secrets' part of a master-key rotation (`settings.service.rotate_master_key`):
each sealed again under the new data key, bound to the same person and column."""

from __future__ import annotations

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.auth.models import User
from finpanel.modules.auth.service import _TOTP_AAD, _TOTP_PENDING_AAD, _aad
from finpanel.modules.settings.service import Reseal, SecretColumns


async def _reseal(session: AsyncSession, reseal: Reseal) -> None:
    users = (
        await session.execute(
            select(User)
            .where(
                or_(
                    User.totp_secret_encrypted.is_not(None),
                    User.totp_pending_secret_encrypted.is_not(None),
                )
            )
            .with_for_update()
        )
    ).scalars()
    for user in users:
        if user.totp_secret_encrypted is not None:
            user.totp_secret_encrypted = reseal(user.totp_secret_encrypted, _aad(_TOTP_AAD, user))
        if user.totp_pending_secret_encrypted is not None:
            user.totp_pending_secret_encrypted = reseal(
                user.totp_pending_secret_encrypted, _aad(_TOTP_PENDING_AAD, user)
            )


SECRET_COLUMNS = SecretColumns(
    columns=("user.totp_secret_encrypted", "user.totp_pending_secret_encrypted"),
    reseal=_reseal,
)
