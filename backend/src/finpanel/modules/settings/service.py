from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core import crypto
from finpanel.core.audit import record as audit
from finpanel.core.registry import SettingDescriptor, SettingsRegistry, settings_registry
from finpanel.modules.settings.models import DataKey, Setting

_DATA_KEY_AAD = b"finpanel:data_key"


@dataclass(frozen=True)
class SettingView:
    key: str
    type: str
    is_secret: bool
    group: str
    label_key: str
    is_set: bool
    hint: str | None
    value: Any | None
    choices: list[str] | None = None


class DataKeyProvider:
    """Loads (or creates) the active data key, unwrapping it with the master key.

    The unwrapped key is cached per instance, by the id of the row it came from, and each
    call checks that row is still the active one. The provider outlives requests: a request
    that created the first data key and then rolled back leaves no row, and a key cached
    without that check would seal the next request's secrets with a key nothing can unwrap.
    """

    def __init__(self, master_key: bytes) -> None:
        self._master = master_key
        self._cached: tuple[uuid.UUID, bytes] | None = None

    @property
    def key_id(self) -> str:
        return crypto.key_id(self._master)

    async def get(self, session: AsyncSession) -> bytes:
        active = (
            await session.execute(select(DataKey.id).where(DataKey.active.is_(True)))
        ).scalar_one_or_none()
        if self._cached is not None and self._cached[0] == active:
            return self._cached[1]
        row = await session.get(DataKey, active) if active is not None else None
        if row is None:
            row = await self._create(session)
        if row.master_key_id != self.key_id:
            raise RuntimeError(
                "FINPANEL_MASTER_KEY does not match the key that wrapped the data key; "
                "run `make rotate-master-key` with the previous key"
            )
        dk = crypto.decrypt(self._master, row.wrapped_key, _DATA_KEY_AAD)
        self._cached = (row.id, dk)
        return dk

    async def _create(self, session: AsyncSession) -> DataKey:
        """Insert the first active data key, tolerating a concurrent first-time caller.

        The unique index on `active` means at most one row can win; the loser's INSERT
        raises IntegrityError inside the savepoint, and it then re-selects the winner's row.
        """
        dk = crypto.generate_key()
        row = DataKey(
            wrapped_key=crypto.encrypt(self._master, dk, _DATA_KEY_AAD),
            master_key_id=self.key_id,
            active=True,
        )
        try:
            async with session.begin_nested():
                session.add(row)
                await session.flush()
        except IntegrityError:
            row = (
                await session.execute(select(DataKey).where(DataKey.active.is_(True)))
            ).scalar_one()
        return row


def _coerce(desc: SettingDescriptor, value: Any) -> Any:
    match desc.type:
        case "string" | "pem":
            if not isinstance(value, str):
                raise ValueError(f"{desc.key} must be a string")
            if desc.type == "pem" and "-----BEGIN" not in value:
                raise ValueError(f"{desc.key} must be a PEM block")
        case "integer":
            if isinstance(value, bool) or not isinstance(value, int):
                raise ValueError(f"{desc.key} must be an integer")
        case "boolean":
            if not isinstance(value, bool):
                raise ValueError(f"{desc.key} must be a boolean")
        case "json":
            json.dumps(value)  # must be serialisable
    if desc.choices is not None and value not in desc.choices:
        raise ValueError(f"must be one of {', '.join(desc.choices)}")
    if desc.validator is not None:
        desc.validator(value)
    return value


class SettingsService:
    def __init__(
        self,
        session: AsyncSession,
        keys: DataKeyProvider,
        registry: SettingsRegistry = settings_registry,
    ) -> None:
        self._s = session
        self._keys = keys
        self._reg = registry

    async def _row(self, key: str) -> Setting | None:
        return (
            await self._s.execute(select(Setting).where(Setting.key == key))
        ).scalar_one_or_none()

    async def _decode(self, desc: SettingDescriptor, row: Setting) -> Any:
        if row.value_encrypted is not None:
            dk = await self._keys.get(self._s)
            raw = crypto.decrypt(dk, row.value_encrypted, desc.key.encode())
            return json.loads(raw)
        return row.value_plain

    async def get(self, key: str) -> Any:
        desc = self._reg.get(key)
        row = await self._row(key)
        return desc.default if row is None else await self._decode(desc, row)

    async def is_set(self, key: str) -> bool:
        self._reg.get(key)
        return await self._row(key) is not None

    async def stored_at(self, key: str) -> datetime | None:
        """When the key's stored value was last written; None while it reads as its default."""
        self._reg.get(key)
        row = await self._row(key)
        return None if row is None else row.updated_at

    async def set(self, key: str, value: Any, actor_user_id: uuid.UUID | None) -> None:
        desc = self._reg.get(key)
        value = _coerce(desc, value)
        row = await self._row(key) or Setting(key=key)
        if desc.is_secret:
            dk = await self._keys.get(self._s)
            row.value_encrypted = crypto.encrypt(dk, json.dumps(value).encode(), key.encode())
            row.value_plain = None
        else:
            row.value_plain = value
            row.value_encrypted = None
        row.is_secret = desc.is_secret
        row.updated_by = actor_user_id
        self._s.add(row)
        await audit(
            self._s,
            "setting.changed",
            actor_user_id=actor_user_id,
            target_type="setting",
            target_id=key,
            metadata={},
        )
        await self._s.flush()

    async def store_default(self, key: str, *, source: str) -> bool:
        """Stores the key's default when nothing is stored yet, as a system write (no actor,
        audited with `source`); True when this call stored it.

        Insert-if-absent: a second process doing the same at the same moment hits the primary
        key inside the savepoint and leaves the first one's row - and its time - alone.
        """
        desc = self._reg.get(key)
        if desc.is_secret:
            raise ValueError(f"{key} is secret: it has no default to store")
        if await self._row(key) is not None:
            return False
        value = _coerce(desc, desc.default)
        try:
            async with self._s.begin_nested():
                self._s.add(Setting(key=key, value_plain=value, is_secret=False))
                await audit(
                    self._s,
                    "setting.changed",
                    actor_user_id=None,
                    target_type="setting",
                    target_id=key,
                    metadata={"source": source},
                )
                await self._s.flush()
        except IntegrityError:
            return False
        return True

    async def unset(self, key: str, actor_user_id: uuid.UUID | None) -> None:
        self._reg.get(key)
        row = await self._row(key)
        if row is not None:
            await self._s.delete(row)
            await audit(
                self._s,
                "setting.cleared",
                actor_user_id=actor_user_id,
                target_type="setting",
                target_id=key,
                metadata={},
            )
            await self._s.flush()

    async def describe(self) -> list[SettingView]:
        rows = {r.key: r for r in (await self._s.execute(select(Setting))).scalars()}
        out: list[SettingView] = []
        for desc in self._reg.all():
            if desc.internal:
                continue
            choices = list(desc.choices) if desc.choices else None
            row = rows.get(desc.key)
            if row is None:
                out.append(
                    SettingView(
                        desc.key,
                        desc.type,
                        desc.is_secret,
                        desc.group,
                        desc.label_key,
                        False,
                        None,
                        None if desc.is_secret else desc.default,
                        choices=choices,
                    )
                )
                continue
            value = await self._decode(desc, row)
            if desc.is_secret:
                hint = str(value)[-4:] if isinstance(value, str) and len(value) >= 8 else None
                out.append(
                    SettingView(
                        desc.key,
                        desc.type,
                        True,
                        desc.group,
                        desc.label_key,
                        True,
                        hint,
                        None,
                        choices=choices,
                    )
                )
            else:
                out.append(
                    SettingView(
                        desc.key,
                        desc.type,
                        False,
                        desc.group,
                        desc.label_key,
                        True,
                        None,
                        value,
                        choices=choices,
                    )
                )
        return out


async def rotate_master_key(session: AsyncSession, old: bytes, new: bytes) -> None:
    row = (await session.execute(select(DataKey).where(DataKey.active.is_(True)))).scalar_one()
    if row.master_key_id != crypto.key_id(old):
        raise RuntimeError("old master key does not match the active data key")
    dk = crypto.decrypt(old, row.wrapped_key, _DATA_KEY_AAD)
    row.retired_at = datetime.now(UTC)
    row.active = None
    # Flush the retirement before adding the new row: the unit of work otherwise emits
    # INSERTs before UPDATEs, which would collide with the new row on data_key_one_active.
    await session.flush()
    session.add(
        DataKey(
            wrapped_key=crypto.encrypt(new, dk, _DATA_KEY_AAD),
            master_key_id=crypto.key_id(new),
            active=True,
        )
    )
    await session.flush()


async def data_key_unwraps(session: AsyncSession, master: bytes) -> bool:
    """Whether `master` opens the active data key of the database `session` is bound to: what
    a restore checks before it swaps a backup's database in. A database with no data key yet
    (no secret ever stored) opens with any key."""
    row = (
        await session.execute(select(DataKey).where(DataKey.active.is_(True)))
    ).scalar_one_or_none()
    if row is None:
        return True
    if row.master_key_id != crypto.key_id(master):
        return False
    try:
        crypto.decrypt(master, row.wrapped_key, _DATA_KEY_AAD)
    except crypto.DecryptionError:
        return False
    return True
