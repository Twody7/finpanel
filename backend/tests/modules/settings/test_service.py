import pytest
from sqlalchemy import delete as sa_delete
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.registry import SettingDescriptor, SettingsRegistry
from finpanel.modules.settings.models import DataKey, Setting
from finpanel.modules.settings.service import (
    DataKeyProvider,
    SettingsService,
    data_key_unwraps,
    rotate_master_key,
)
from finpanel.rotate_key import SECRET_COLUMNS

MASTER = b"\x01" * 32


@pytest.fixture
def registry() -> SettingsRegistry:
    r = SettingsRegistry()
    r.register(SettingDescriptor("demo.name", "string", default="anon", group="demo"))
    r.register(SettingDescriptor("demo.retries", "integer", default=3, group="demo"))
    r.register(SettingDescriptor("demo.api_key", "string", is_secret=True, group="demo"))
    return r


@pytest.fixture
def svc(db: AsyncSession, registry: SettingsRegistry) -> SettingsService:
    return SettingsService(db, DataKeyProvider(MASTER), registry)


async def test_default_when_unset(svc: SettingsService) -> None:
    assert await svc.get("demo.name") == "anon"
    assert await svc.get("demo.retries") == 3


async def test_plain_round_trip_and_type_coercion(svc: SettingsService) -> None:
    await svc.set("demo.retries", 7, actor_user_id=None)
    assert await svc.get("demo.retries") == 7
    with pytest.raises(ValueError):
        await svc.set("demo.retries", "seven", actor_user_id=None)


async def test_secret_is_ciphertext_at_rest(svc: SettingsService, db: AsyncSession) -> None:
    await svc.set("demo.api_key", "sk-live-ABCD", actor_user_id=None)
    row = (await db.execute(select(Setting).where(Setting.key == "demo.api_key"))).scalar_one()
    assert row.value_plain is None
    assert row.value_encrypted is not None
    assert b"sk-live" not in row.value_encrypted
    assert await svc.get("demo.api_key") == "sk-live-ABCD"


async def test_describe_hides_secret_values(svc: SettingsService) -> None:
    await svc.set("demo.api_key", "sk-live-ABCD", actor_user_id=None)
    view = {v.key: v for v in await svc.describe()}
    assert view["demo.api_key"].is_set is True
    assert view["demo.api_key"].value is None
    assert view["demo.api_key"].hint == "ABCD"
    assert view["demo.name"].value == "anon" and view["demo.name"].is_set is False


async def test_unknown_key_rejected(svc: SettingsService) -> None:
    with pytest.raises(KeyError):
        await svc.get("nope")


async def test_rotate_master_key_keeps_secrets_readable(
    db: AsyncSession, registry: SettingsRegistry
) -> None:
    old = SettingsService(db, DataKeyProvider(MASTER), registry)
    await old.set("demo.api_key", "sk-1", actor_user_id=None)
    new_master = b"\x02" * 32
    await rotate_master_key(db, MASTER, new_master, SECRET_COLUMNS)
    new = SettingsService(db, DataKeyProvider(new_master), registry)
    assert await new.get("demo.api_key") == "sk-1"


async def test_second_active_data_key_is_rejected(db: AsyncSession) -> None:
    await DataKeyProvider(MASTER).get(db)  # bootstraps the first active row
    db.add(DataKey(wrapped_key=b"\x00" * 44, master_key_id="0" * 16, active=True))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_two_providers_bootstrap_to_the_same_data_key(db: AsyncSession) -> None:
    first = DataKeyProvider(MASTER)
    second = DataKeyProvider(MASTER)
    assert await first.get(db) == await second.get(db)


async def test_a_data_key_whose_creation_rolled_back_is_never_used_again(
    db: AsyncSession,
) -> None:
    # A request creates the first data key, then fails (a 409) and rolls back: the row is
    # gone. The provider outlives the request, so it must not hand that key out again, or
    # the next request's secrets are sealed with a key no database row unwraps.
    await db.execute(sa_delete(DataKey))  # a database that never held a secret
    keys = DataKeyProvider(MASTER)
    nested = await db.begin_nested()
    lost = await keys.get(db)
    await nested.rollback()
    assert (await db.execute(select(DataKey))).scalars().all() == []

    kept = await keys.get(db)
    assert kept != lost
    # What another process (the worker) unwraps from the database is the same key.
    assert await DataKeyProvider(MASTER).get(db) == kept


async def test_a_setting_with_choices_takes_only_one_of_them(db: AsyncSession) -> None:
    reg = SettingsRegistry()
    reg.register(
        SettingDescriptor("demo.engine", "string", default="a", group="demo", choices=("a", "b"))
    )
    svc = SettingsService(db, DataKeyProvider(MASTER), reg)
    await svc.set("demo.engine", "b", actor_user_id=None)
    with pytest.raises(ValueError, match="one of a, b"):
        await svc.set("demo.engine", "c", actor_user_id=None)
    (view,) = await svc.describe()
    assert (view.value, view.choices) == ("b", ["a", "b"])


async def test_the_data_key_unwraps_with_its_own_master_key_only(db: AsyncSession) -> None:
    await DataKeyProvider(MASTER).get(db)
    assert await data_key_unwraps(db, MASTER) is True
    assert await data_key_unwraps(db, b"\x02" * 32) is False


async def test_a_database_with_no_data_key_opens_with_any_key(db: AsyncSession) -> None:
    await db.execute(sa_delete(DataKey))
    assert await data_key_unwraps(db, b"\x02" * 32) is True
