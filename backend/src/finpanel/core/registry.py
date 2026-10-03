from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Literal

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from finpanel.modules.settings.service import SettingsService
    from finpanel.worker.runner import JobContext

SettingType = Literal["string", "integer", "boolean", "json", "pem"]


@dataclass(frozen=True)
class SettingDescriptor:
    key: str
    type: SettingType
    is_secret: bool = False
    default: Any = None
    label_key: str = ""
    group: str = "general"
    validator: Callable[[Any], None] | None = None


@dataclass(frozen=True)
class ProbeResult:
    status: Literal["ok", "failed", "not_implemented"]
    detail: str = ""


ProbeFunc = Callable[["SettingsService"], Awaitable[ProbeResult]]


class SettingsRegistry:
    def __init__(self) -> None:
        self._items: dict[str, SettingDescriptor] = {}
        self._probes: dict[str, ProbeFunc] = {}

    def register(self, desc: SettingDescriptor) -> None:
        if desc.key in self._items:
            raise ValueError(f"setting {desc.key} already registered")
        self._items[desc.key] = desc

    def get(self, key: str) -> SettingDescriptor:
        return self._items[key]

    def all(self) -> list[SettingDescriptor]:
        return sorted(self._items.values(), key=lambda d: (d.group, d.key))

    def register_probe(self, group: str, func: ProbeFunc) -> None:
        self._probes[group] = func

    def probe_groups(self) -> list[str]:
        return sorted(self._probes)

    def get_probe(self, group: str) -> ProbeFunc | None:
        return self._probes.get(group)


settings_registry = SettingsRegistry()

JobFunc = Callable[["JobContext", dict[str, Any]], Awaitable[dict[str, Any]]]


@dataclass(frozen=True)
class JobDescriptor:
    name: str
    func: JobFunc
    trigger: dict[str, Any] = field(default_factory=dict)  # APScheduler add_job kwargs
    description: str = ""


class JobRegistry:
    def __init__(self) -> None:
        self._items: dict[str, JobDescriptor] = {}

    def register(self, desc: JobDescriptor) -> None:
        if desc.name in self._items:
            raise ValueError(f"job {desc.name} already registered")
        self._items[desc.name] = desc

    def get(self, name: str) -> JobDescriptor:
        return self._items[name]

    def all(self) -> list[JobDescriptor]:
        return sorted(self._items.values(), key=lambda d: d.name)


job_registry = JobRegistry()


@dataclass(frozen=True)
class SyncHookContext:
    """What one account's sync just wrote: rows it created, or whose booking content changed.

    A row re-read unchanged from the sync's overlap window is not included.
    """

    household_id: uuid.UUID
    account_id: uuid.UUID
    transaction_ids: tuple[uuid.UUID, ...]


SyncHook = Callable[["AsyncSession", SyncHookContext], Awaitable[None]]


class SyncHookRegistry:
    """Callbacks bank sync runs after storing an account's transactions.

    Lets a module act on fresh rows (expenses sorts them) without banking importing it.
    Re-registering a name replaces the hook, so the API and the worker can both register.
    """

    def __init__(self) -> None:
        self._items: dict[str, SyncHook] = {}

    def register(self, name: str, hook: SyncHook) -> None:
        self._items[name] = hook

    def all(self) -> list[tuple[str, SyncHook]]:
        return list(self._items.items())


sync_hooks = SyncHookRegistry()
