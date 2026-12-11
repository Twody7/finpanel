from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from datetime import date, datetime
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
    # A fixed set of values (shown as a select). Validated on save, before `validator`.
    choices: tuple[str, ...] | None = None
    # State a module keeps for itself (a refresh token, an id it was given): left out of
    # GET /settings/schema and refused by PUT/DELETE /settings/{key}. Only its module's own
    # service reads and writes it.
    internal: bool = False


ProbeReason = Literal[
    "missing_app_id",
    "missing_key",
    "missing_both",
    "auth_rejected",
    "unreachable",
    "rate_limited",
    "refused",
    "not_configured",
    "not_connected",
    "revoked",
    "folder_missing",
    "api_disabled",
]


@dataclass(frozen=True)
class ProbeResult:
    """Outcome of a connection test.

    `reason` is a machine-readable code the UI maps to a message and a guide step, so it never
    parses `detail`. `retry_after` (seconds) goes with `rate_limited`; `code` is the provider's
    own error code and goes with `refused`. None of them carries key material.
    """

    status: Literal["ok", "failed", "not_implemented"]
    detail: str = ""
    reason: ProbeReason | None = None
    retry_after: int | None = None
    code: str | None = None


ProbeFunc = Callable[["SettingsService"], Awaitable[ProbeResult]]


class SettingsRegistry:
    def __init__(self) -> None:
        self._items: dict[str, SettingDescriptor] = {}
        self._probes: dict[str, ProbeFunc] = {}

    def register(self, desc: SettingDescriptor) -> None:
        if desc.key in self._items:
            raise ValueError(f"setting {desc.key} already registered")
        self._items[desc.key] = desc

    def has(self, key: str) -> bool:
        return key in self._items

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
# A job's trigger as its settings make it now, in `core/schedule.py`'s shape, or None while the
# household has switched it off.
ScheduleFunc = Callable[["SettingsService"], Awaitable[dict[str, Any] | None]]


@dataclass(frozen=True)
class JobDescriptor:
    name: str
    func: JobFunc
    trigger: dict[str, Any] = field(default_factory=dict)  # APScheduler add_job kwargs
    description: str = ""
    # For a job whose timing is a setting rather than code (automatic backups): the worker
    # leaves it out of APScheduler, and `worker.runner.enqueue_due` queues a run at each slot
    # this returns, so a change applies without a restart. The Jobs tab shows it as the
    # job's trigger. `trigger` stays empty for such a job.
    schedule: ScheduleFunc | None = None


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


SyncFloor = Callable[["AsyncSession", uuid.UUID], Awaitable[date | None]]


class SyncFloorRegistry:
    """The earliest date a household's bank sync may fetch, as modules see it.

    Expenses registers the month after the last one whose totals were imported: those months
    come from the spreadsheet, and their transactions would only be categorised twice. The
    latest floor wins; with none registered (or none set) sync fetches its usual window.
    """

    def __init__(self) -> None:
        self._items: dict[str, SyncFloor] = {}

    def register(self, name: str, floor: SyncFloor) -> None:
        self._items[name] = floor

    def names(self) -> list[str]:
        return list(self._items)

    async def floor(self, session: AsyncSession, household_id: uuid.UUID) -> date | None:
        found = [d for f in self._items.values() if (d := await f(session, household_id))]
        return max(found, default=None)


sync_floors = SyncFloorRegistry()


AccountDependents = Callable[
    ["AsyncSession", uuid.UUID, uuid.UUID], Awaitable[list[tuple[str, int]]]
]


class AccountDependentsRegistry:
    """What else goes when an account is deleted, as each module counts it.

    Each function gets (session, household_id, account_id) and returns (key, count) pairs, the
    key being stable enough for the page to translate ("plan_role"). Banking asks this
    registry for the deletion preview instead of importing the modules that hang rows off an
    account. Re-registering a name replaces it, so the API and the worker can both register.

    It only COUNTS. The rows themselves go through `ON DELETE CASCADE` on their `account.id`
    foreign key when banking deletes the account, so a module that adds a table pointing at
    `account.id` must cascade it (or the delete fails with an integrity error) and register a
    counter here. A counter that raises fails the preview and the deletion: closed, never a
    delete with an incomplete list. The counts also go to the audit entry, under `impact`.
    """

    def __init__(self) -> None:
        self._items: dict[str, AccountDependents] = {}

    def register(self, name: str, counter: AccountDependents) -> None:
        self._items[name] = counter

    def names(self) -> list[str]:
        return list(self._items)

    async def counts(
        self, session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
    ) -> list[tuple[str, int]]:
        out: list[tuple[str, int]] = []
        for counter in self._items.values():
            out.extend(await counter(session, household_id, account_id))
        return out


account_dependents = AccountDependentsRegistry()


AccountDeleting = Callable[["AsyncSession", uuid.UUID, uuid.UUID], Awaitable[None]]


class AccountDeletingRegistry:
    """What a module does just before banking deletes an account, while the rows hanging off
    it are still there to read (investments queues its snapshots' recompute from the account's
    first entry).

    Each hook gets (session, household_id, account_id), runs in the deletion's transaction
    after the account row is locked, and must not delete anything itself: the rows go through
    `ON DELETE CASCADE`. A hook that raises fails the deletion, closed, like a counter in
    `account_dependents`. Re-registering a name replaces it, so the API and the worker can
    both register.
    """

    def __init__(self) -> None:
        self._items: dict[str, AccountDeleting] = {}

    def register(self, name: str, hook: AccountDeleting) -> None:
        self._items[name] = hook

    def names(self) -> list[str]:
        return list(self._items)

    async def run(
        self, session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
    ) -> None:
        for hook in self._items.values():
            await hook(session, household_id, account_id)


account_deleting = AccountDeletingRegistry()


AccountArchiving = Callable[["AsyncSession", uuid.UUID, uuid.UUID, uuid.UUID], Awaitable[None]]


class AccountArchivingRegistry:
    """What a module does as banking archives an account (investments forgets a Kraken
    account's key: an archived account never syncs, and is restored disconnected).

    Each hook gets (session, household_id, account_id, actor_id) and runs in the archive's
    transaction, before banking locks the account's row and stamps `archived_at`, so a module
    can take its own locks first, in the order its writers take them (investments: the Kraken
    sync lock, then the row through `banking.lock_account_row`). A hook that raises fails the
    archive, closed. Re-registering a name replaces it, so the API and the worker can both
    register.
    """

    def __init__(self) -> None:
        self._items: dict[str, AccountArchiving] = {}

    def register(self, name: str, hook: AccountArchiving) -> None:
        self._items[name] = hook

    def names(self) -> list[str]:
        return list(self._items)

    async def run(
        self,
        session: AsyncSession,
        household_id: uuid.UUID,
        account_id: uuid.UUID,
        actor_id: uuid.UUID,
    ) -> None:
        for hook in self._items.values():
            await hook(session, household_id, account_id, actor_id)


account_archiving = AccountArchivingRegistry()


ChildDependents = Callable[["AsyncSession", uuid.UUID, uuid.UUID], Awaitable[list[tuple[str, int]]]]


class ChildDependentsRegistry:
    """What a child owns, as each module counts it.

    Each function gets (session, household_id, child_id) and returns (key, count) pairs:
    banking counts the accounts in the child's name ("accounts", archived ones included), and
    investments the holdings in the household's own accounts where the child's entries leave
    them units ("holdings"; what sits in an account in their name counts with the account). The
    household asks this registry for its list of children, for the refusal to switch children
    off while one owns something, and for what moves back when a child is removed, instead of
    importing the modules that point rows at a child.

    It only COUNTS. Removing a child deletes nothing it owns: `account.owner_child_id` and
    `ledger_entry.owner_child_id` are ON DELETE SET NULL, so their accounts become the
    household's, and so do their entries in the household's accounts and in their own. Their
    entries left in another child's account (from before it changed hands, netting to
    nothing) become that account's, so its owner's History lists them from then on.
    `valuation_snapshot.owner_child_id` is ON DELETE CASCADE, so the child's snapshots are
    deleted with the child. A counter that raises fails the list, the switch and the removal:
    closed. Re-registering a name replaces it, so the API and the worker can both register.
    """

    def __init__(self) -> None:
        self._items: dict[str, ChildDependents] = {}

    def register(self, name: str, counter: ChildDependents) -> None:
        self._items[name] = counter

    def names(self) -> list[str]:
        return list(self._items)

    async def counts(
        self, session: AsyncSession, household_id: uuid.UUID, child_id: uuid.UUID
    ) -> dict[str, int]:
        out: dict[str, int] = {}
        for counter in self._items.values():
            for key, count in await counter(session, household_id, child_id):
                out[key] = out.get(key, 0) + count
        return out


child_dependents = ChildDependentsRegistry()


ChildDeleting = Callable[["AsyncSession", uuid.UUID, uuid.UUID], Awaitable[None]]


class ChildDeletingRegistry:
    """What a module does just before the household removes a child, while the rows pointing
    at the child still say so (investments queues its snapshots' recompute from the child's
    first entry: those units become the household's).

    Each hook gets (session, household_id, child_id) and runs in the removal's transaction. It
    must not delete or move anything itself: the foreign keys do (`child_dependents` says
    how). A hook that raises fails the removal, closed. Re-registering a name replaces it.
    """

    def __init__(self) -> None:
        self._items: dict[str, ChildDeleting] = {}

    def register(self, name: str, hook: ChildDeleting) -> None:
        self._items[name] = hook

    def names(self) -> list[str]:
        return list(self._items)

    async def run(
        self, session: AsyncSession, household_id: uuid.UUID, child_id: uuid.UUID
    ) -> None:
        for hook in self._items.values():
            await hook(session, household_id, child_id)


child_deleting = ChildDeletingRegistry()


AccountOwnerChanging = Callable[
    ["AsyncSession", uuid.UUID, uuid.UUID, "uuid.UUID | None"], Awaitable[None]
]


class AccountOwnerChangingRegistry:
    """What a module checks or does just before banking gives an account to a child, or back to
    the household (`owner_child_id` None).

    Each hook gets (session, household_id, account_id, new_owner) and runs in the change's
    transaction, before the account's owner is written. Raising refuses the change (investments
    refuses an account where another child holds units: everything in a child's account is
    theirs); otherwise it may queue work that follows from it (investments queues its
    snapshots' recompute). Re-registering a name replaces it.
    """

    def __init__(self) -> None:
        self._items: dict[str, AccountOwnerChanging] = {}

    def register(self, name: str, hook: AccountOwnerChanging) -> None:
        self._items[name] = hook

    def names(self) -> list[str]:
        return list(self._items)

    async def run(
        self,
        session: AsyncSession,
        household_id: uuid.UUID,
        account_id: uuid.UUID,
        new_owner: uuid.UUID | None,
    ) -> None:
        for hook in self._items.values():
            await hook(session, household_id, account_id, new_owner)


account_owner_changing = AccountOwnerChangingRegistry()


# (job name, account id): one targeted run of that job, queued with {"account_id": ...}.
ExternalSyncTarget = tuple[str, uuid.UUID]
ExternalSyncTargets = Callable[["AsyncSession", uuid.UUID], Awaitable[list[ExternalSyncTarget]]]
# (session, household id) -> (account id, reason) for each account Sync all leaves waiting.
ExternalSyncSkipped = Callable[["AsyncSession", uuid.UUID], Awaitable[list[tuple[uuid.UUID, str]]]]
# (session, account ids) -> each such account's connection status ("active", "failed", or
# "revoked" once disconnected), for the accounts the module syncs.
ExternalConnectionStatus = Callable[
    ["AsyncSession", list[uuid.UUID]], Awaitable[dict[uuid.UUID, str]]
]
# (session, account ids) -> when the module tries again a sync that failed, for the accounts
# with a try pending (Kraken's, when Kraken didn't answer).
ExternalRetryTimes = Callable[
    ["AsyncSession", list[uuid.UUID]], Awaitable[dict[uuid.UUID, datetime]]
]


class ExternalSyncRegistry:
    """Accounts that sync from somewhere other than a bank, as each module finds them, so that
    Sync all (`POST /accounts/sync`) queues them beside the bank accounts without banking
    importing the module (investments registers its Kraken accounts).

    Each function gets (session, household_id) and returns `(job_name, account_id)` pairs:
    the accounts that can sync now, each with the job that syncs one when queued with
    `{"account_id": "<id>"}`. Banking hands back a run of that job already queued or running
    for the account rather than queueing a second one. A function that raises fails Sync all,
    closed. Re-registering a name replaces it, so the API and the worker can both register.
    """

    def __init__(self) -> None:
        self._items: dict[str, ExternalSyncTargets] = {}
        self._statuses: dict[str, ExternalConnectionStatus] = {}
        self._skipped: dict[str, ExternalSyncSkipped] = {}
        self._retries: dict[str, ExternalRetryTimes] = {}

    def register(
        self,
        name: str,
        targets: ExternalSyncTargets,
        connection_status: ExternalConnectionStatus | None = None,
        skipped: ExternalSyncSkipped | None = None,
        retry_times: ExternalRetryTimes | None = None,
    ) -> None:
        """`connection_status` says, for the accounts the module syncs, how their link stands:
        banking shows it as the account's `connection_status`, as it does a bank's. `skipped`
        names the accounts Sync all leaves waiting, with why, as it names banks'. `retry_times`
        says when a failed sync is tried again on its own: the account's `sync_retry_at`."""
        self._items[name] = targets
        if connection_status is not None:
            self._statuses[name] = connection_status
        if skipped is not None:
            self._skipped[name] = skipped
        if retry_times is not None:
            self._retries[name] = retry_times

    async def skipped(
        self, session: AsyncSession, household_id: uuid.UUID
    ) -> list[tuple[uuid.UUID, str]]:
        out: list[tuple[uuid.UUID, str]] = []
        for skipped in self._skipped.values():
            out.extend(await skipped(session, household_id))
        return out

    def names(self) -> list[str]:
        return list(self._items)

    async def targets(
        self, session: AsyncSession, household_id: uuid.UUID
    ) -> list[ExternalSyncTarget]:
        out: list[ExternalSyncTarget] = []
        for targets in self._items.values():
            out.extend(await targets(session, household_id))
        return out

    async def connection_statuses(
        self, session: AsyncSession, account_ids: list[uuid.UUID]
    ) -> dict[uuid.UUID, str]:
        out: dict[uuid.UUID, str] = {}
        if not account_ids:
            return out
        for status in self._statuses.values():
            out.update(await status(session, account_ids))
        return out

    async def retry_times(
        self, session: AsyncSession, account_ids: list[uuid.UUID]
    ) -> dict[uuid.UUID, datetime]:
        out: dict[uuid.UUID, datetime] = {}
        if not account_ids:
            return out
        for times in self._retries.values():
            out.update(await times(session, account_ids))
        return out

    async def target(
        self, session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
    ) -> tuple[str | None, str | None]:
        """One account as Sync all sees it, for its row's Sync: `(job_name, None)` when it can
        sync now, `(None, reason)` when Sync all leaves it waiting (`skipped`), and
        `(None, None)` when no module syncs it (disconnected, archived, or not theirs)."""
        for job_name, found in await self.targets(session, household_id):
            if found == account_id:
                return job_name, None
        for found, reason in await self.skipped(session, household_id):
            if found == account_id:
                return None, reason
        return None, None


external_sync = ExternalSyncRegistry()


@dataclass(frozen=True)
class OwnCounted:
    """Where an own account's uncategorised money counts in household Expenses."""

    positive_to: uuid.UUID | None  # household category money in counts under; None = not counted
    negative_to: uuid.UUID | None  # household category money out counts under


@dataclass(frozen=True)
class CountedIn:
    """A tracker side counting under a household category."""

    tracker_name: str
    side: Literal["income", "spending"]


@dataclass(frozen=True)
class TrackerFacts:
    """What banking, categories and expenses need to know about trackers, as one value.

    The trackers module builds it (`trackers.facts.build`); nobody else reads its models.
    """

    category_tracker: Mapping[uuid.UUID, uuid.UUID]  # every tracker category (archived too)
    account_tracker: Mapping[uuid.UUID, uuid.UUID]  # every own account -> tracker
    uncounted: frozenset[uuid.UUID]  # tracker categories whose side isn't counted
    rollup: Mapping[uuid.UUID, uuid.UUID]  # counted tracker category -> household category
    own_counted: Mapping[uuid.UUID, OwnCounted]  # own account -> where its uncategorised counts
    kinds: Mapping[uuid.UUID, str]  # tracker -> "in" | "out" | "both"
    # household category -> the tracker sides counting under it (archived trackers too)
    counted_in: Mapping[uuid.UUID, tuple[CountedIn, ...]] = field(default_factory=dict)
    # trackers followed by their total rather than over time (archived too)
    totals: frozenset[uuid.UUID] = field(default_factory=frozenset)

    def allows(self, category_id: uuid.UUID, account_id: uuid.UUID) -> bool:
        """A category may sit on an account when their trackers match (None is the household's);
        a shared account accepts any category."""
        account = self.account_tracker.get(account_id)
        if account is None:
            return True
        return self.category_tracker.get(category_id) == account

    def tracker_of(self, account_id: uuid.UUID, category_id: uuid.UUID | None) -> uuid.UUID | None:
        """The tracker an entry belongs to: its own account's, else its category's, else None
        (the household's)."""
        own = self.account_tracker.get(account_id)
        if own is not None:
            return own
        return None if category_id is None else self.category_tracker.get(category_id)

    @property
    def empty(self) -> bool:
        """No tracker category and no own account: every Expenses query is today's. A side
        counted in a category with nothing to count yet changes no figure."""
        return not self.category_tracker and not self.account_tracker


EMPTY_FACTS = TrackerFacts({}, {}, frozenset(), {}, {}, {})

TrackerFactsProvider = Callable[["AsyncSession", uuid.UUID], Awaitable[TrackerFacts]]


class TrackerFactsRegistry:
    def __init__(self) -> None:
        self._provider: TrackerFactsProvider | None = None

    def register(self, provider: TrackerFactsProvider) -> None:
        self._provider = provider

    def provider_name(self) -> str | None:
        """The module of the registered provider, None while none is."""
        return None if self._provider is None else self._provider.__module__

    async def get(self, session: AsyncSession, household_id: uuid.UUID) -> TrackerFacts:
        if self._provider is None:
            return EMPTY_FACTS
        return await self._provider(session, household_id)


tracker_facts = TrackerFactsRegistry()
