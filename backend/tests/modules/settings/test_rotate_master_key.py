"""Master-key rotation (S3-1): a new data key, every secret sealed again under it, and no row
left that the old master key opens."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core import crypto
from finpanel.core.models_registry import import_all_models
from finpanel.core.registry import SettingDescriptor, SettingsRegistry
from finpanel.modules.auth import service as auth_service
from finpanel.modules.auth.models import User
from finpanel.modules.auth.rekey import SECRET_COLUMNS as AUTH_COLUMNS
from finpanel.modules.banking import service as banking_service
from finpanel.modules.banking.models import Account, BankConnection
from finpanel.modules.household.models import Household
from finpanel.modules.investments.exchange import service as exchange_service
from finpanel.modules.investments.models import ExchangeConnection
from finpanel.modules.settings.models import DataKey
from finpanel.modules.settings.service import (
    DataKeyProvider,
    SettingsService,
    data_key_unwraps,
    encrypted_columns,
    rotate_master_key,
)
from finpanel.rotate_key import SECRET_COLUMNS

OLD = b"\x01" * 32
NEW = b"\x02" * 32


@pytest.fixture
def registry() -> SettingsRegistry:
    r = SettingsRegistry()
    r.register(SettingDescriptor("demo.api_key", "string", is_secret=True, group="demo"))
    return r


async def _seed(db: AsyncSession, registry: SettingsRegistry) -> dict[str, uuid.UUID]:
    await SettingsService(db, DataKeyProvider(OLD), registry).set(
        "demo.api_key", "sk-1", actor_user_id=None
    )
    dk = await DataKeyProvider(OLD).get(db)
    h = Household(name="Rotation")
    db.add(h)
    await db.flush()
    u = User(household_id=h.id, username="rot", password_hash="x")
    db.add(u)
    await db.flush()
    u.totp_secret_encrypted = crypto.encrypt(
        dk, b"TOTP", auth_service._aad(auth_service._TOTP_AAD, u)
    )
    u.totp_pending_secret_encrypted = crypto.encrypt(
        dk, b"PENDING", auth_service._aad(auth_service._TOTP_PENDING_AAD, u)
    )
    conn = BankConnection(
        household_id=h.id,
        aspsp_name="Bank",
        aspsp_country="FI",
        session_id_encrypted=crypto.encrypt(dk, b"SESSION", banking_service._SESSION_AAD),
        status="active",
        authorized_at=datetime.now(UTC),
    )
    acct = Account(household_id=h.id, kind="exchange", display_name="Kraken", currency="EUR")
    db.add_all([conn, acct])
    await db.flush()
    db.add(
        ExchangeConnection(
            account_id=acct.id,
            provider="kraken",
            key_encrypted=crypto.encrypt(dk, b"KEY", exchange_service.aad(acct.id, "key")),
            secret_encrypted=crypto.encrypt(dk, b"SECRET", exchange_service.aad(acct.id, "secret")),
            status="active",
        )
    )
    await db.flush()
    return {"user": u.id, "conn": conn.id, "acct": acct.id}


async def test_rotation_seals_every_secret_under_a_new_data_key(
    db: AsyncSession, registry: SettingsRegistry
) -> None:
    ids = await _seed(db, registry)
    old_dk = await DataKeyProvider(OLD).get(db)

    await rotate_master_key(db, OLD, NEW, SECRET_COLUMNS)

    # One data key row, wrapped by the new master key: nothing the old one still opens.
    rows = (await db.execute(select(DataKey))).scalars().all()
    assert len(rows) == 1 and rows[0].master_key_id == crypto.key_id(NEW)
    assert not await data_key_unwraps(db, OLD)
    new_dk = await DataKeyProvider(NEW).get(db)
    assert new_dk != old_dk

    assert await SettingsService(db, DataKeyProvider(NEW), registry).get("demo.api_key") == "sk-1"
    db.expire_all()
    u = await db.get(User, ids["user"])
    assert u is not None and u.totp_secret_encrypted and u.totp_pending_secret_encrypted
    aad = auth_service._aad
    assert (
        crypto.decrypt(new_dk, u.totp_secret_encrypted, aad(auth_service._TOTP_AAD, u)) == b"TOTP"
    )
    assert (
        crypto.decrypt(
            new_dk, u.totp_pending_secret_encrypted, aad(auth_service._TOTP_PENDING_AAD, u)
        )
        == b"PENDING"
    )
    conn = await db.get(BankConnection, ids["conn"])
    assert conn is not None
    assert (
        crypto.decrypt(new_dk, conn.session_id_encrypted, banking_service._SESSION_AAD)
        == b"SESSION"
    )
    ex = (
        await db.execute(
            select(ExchangeConnection).where(ExchangeConnection.account_id == ids["acct"])
        )
    ).scalar_one()
    assert crypto.decrypt(new_dk, ex.key_encrypted, exchange_service.aad(ids["acct"], "key")) == (
        b"KEY"
    )
    assert crypto.decrypt(
        new_dk, ex.secret_encrypted, exchange_service.aad(ids["acct"], "secret")
    ) == (b"SECRET")
    # The old data key opens none of them any more.
    with pytest.raises(crypto.DecryptionError):
        crypto.decrypt(old_dk, conn.session_id_encrypted, banking_service._SESSION_AAD)


async def test_every_encrypted_column_is_claimed_by_the_rotation() -> None:
    import_all_models()
    claimed = {"setting.value_encrypted"} | {c for s in SECRET_COLUMNS for c in s.columns}
    assert encrypted_columns() == claimed


async def test_an_unclaimed_column_refuses_before_anything_changes(
    db: AsyncSession, registry: SettingsRegistry
) -> None:
    await _seed(db, registry)
    with pytest.raises(RuntimeError, match="totp_secret_encrypted"):
        await rotate_master_key(db, OLD, NEW, [s for s in SECRET_COLUMNS if s is not AUTH_COLUMNS])
    assert await data_key_unwraps(db, OLD)
    assert await SettingsService(db, DataKeyProvider(OLD), registry).get("demo.api_key") == "sk-1"


async def test_retired_rows_from_an_earlier_rotation_are_deleted(
    db: AsyncSession, registry: SettingsRegistry
) -> None:
    await _seed(db, registry)
    # An earlier version's rotation left the old wrapping behind as a retired row.
    db.add(DataKey(wrapped_key=b"\x00" * 60, master_key_id="0" * 16, retired_at=datetime.now(UTC)))
    await db.flush()
    await rotate_master_key(db, OLD, NEW, SECRET_COLUMNS)
    assert len((await db.execute(select(DataKey))).scalars().all()) == 1


@pytest.mark.parametrize(
    ("old", "new", "message"),
    [
        (OLD, b"\x02" * 16, "32 bytes"),
        (OLD, OLD, "differ"),
        (b"\x03" * 32, NEW, "does not match"),
    ],
)
async def test_bad_keys_are_refused(
    db: AsyncSession, registry: SettingsRegistry, old: bytes, new: bytes, message: str
) -> None:
    await _seed(db, registry)
    with pytest.raises(RuntimeError, match=message):
        await rotate_master_key(db, old, new, SECRET_COLUMNS)
    assert await data_key_unwraps(db, OLD)
