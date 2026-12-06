from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import exists, func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog
from finpanel.core.audit import record as audit
from finpanel.core.config import Settings
from finpanel.core.errors import Conflict, NotFound
from finpanel.core.registry import child_deleting, child_dependents
from finpanel.modules.auth.models import User
from finpanel.modules.auth.service import SessionCreated, create_session, create_user
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.settings.descriptors import CHILDREN_PAGE
from finpanel.modules.settings.service import DataKeyProvider, SettingsService

# Arbitrary constant identifying the transaction-scoped advisory lock bootstrap() takes to
# serialise concurrent callers (see bootstrap() for why).
_BOOTSTRAP_LOCK_ID = 727_002

ALREADY_SET_UP = "This finpanel has already been set up."


async def get_household(session: AsyncSession) -> Household | None:
    return (await session.execute(select(Household))).scalar_one_or_none()


async def require_household(session: AsyncSession) -> Household:
    household = await get_household(session)
    if household is None:
        raise NotFound("Household not found")
    return household


async def household_ids(session: AsyncSession) -> list[uuid.UUID]:
    """Every household's id (there is one), for jobs that walk them all."""
    return list((await session.execute(select(Household.id))).scalars())


async def child_ids(session: AsyncSession, household_id: uuid.UUID) -> list[uuid.UUID]:
    """The household's children, oldest first."""
    rows = await session.execute(
        select(HouseholdChild.id)
        .where(HouseholdChild.household_id == household_id)
        .order_by(HouseholdChild.created_at, HouseholdChild.id)
    )
    return list(rows.scalars())


# Children's savings


ENABLED_PAGES = "navigation.enabled_pages"
CHILD_NOT_FOUND = "Child not found"
# What the switch-off refusal names, by `child_dependents` key: (one, several).
_DEPENDENT_WORDS = {"holdings": ("holding", "holdings"), "accounts": ("account", "accounts")}


async def children_enabled(settings: SettingsService) -> bool:
    """Whether children's savings is on: the children page is among the enabled pages."""
    pages = await settings.get(ENABLED_PAGES)
    return isinstance(pages, list) and CHILDREN_PAGE in pages


async def lock_children(session: AsyncSession, household_id: uuid.UUID) -> None:
    """Hold the household's children lock until the transaction ends. Switching children off
    (`refuse_children_off`), putting an account in a child's name and recording a child's
    entry all take it before they read the switch or count, so none of them can slip past
    another: a child never ends up owning something while children are off. An advisory lock,
    as the setting's row may not exist while its default applies."""
    await session.execute(
        text("select pg_advisory_xact_lock(hashtext(:key))"),
        {"key": f"household.children:{household_id}"},
    )


async def children_on(
    session: AsyncSession,
    settings: SettingsService,
    household_id: uuid.UUID,
    *,
    locking: bool,
) -> bool:
    """Whether children's savings is on, read under the children lock when `locking` (the
    request is about to give a child something)."""
    if locking:
        await lock_children(session, household_id)
    return await children_enabled(settings)


async def record_children_switch(
    session: AsyncSession, actor_id: uuid.UUID, household_id: uuid.UUID, enabled: bool
) -> None:
    """Audit children's savings going on or off, from the switch or the settings route."""
    await audit(
        session,
        "household.children_enabled" if enabled else "household.children_disabled",
        actor_user_id=actor_id,
        target_type="household",
        target_id=str(household_id),
        metadata={},
    )


async def get_child(
    session: AsyncSession, household_id: uuid.UUID, child_id: uuid.UUID
) -> HouseholdChild:
    """The household's child. Another household's id is answered as no such child."""
    child = await session.get(HouseholdChild, child_id)
    if child is None or child.household_id != household_id:
        raise NotFound(CHILD_NOT_FOUND)
    return child


async def _children(session: AsyncSession, household_id: uuid.UUID) -> list[HouseholdChild]:
    rows = await session.execute(
        select(HouseholdChild)
        .where(HouseholdChild.household_id == household_id)
        .order_by(HouseholdChild.created_at, HouseholdChild.id)
    )
    return list(rows.scalars())


async def list_children(
    session: AsyncSession, household_id: uuid.UUID
) -> list[tuple[HouseholdChild, dict[str, int]]]:
    """The household's children, oldest first, each with what they own (`child_dependents`)."""
    return [
        (child, await child_dependents.counts(session, household_id, child.id))
        for child in await _children(session, household_id)
    ]


def _owned(counts: dict[str, int]) -> str:
    """What a child owns ("2 holdings, 1 account"): holdings first, the zeros left out."""
    order = list(_DEPENDENT_WORDS)
    parts = []
    for key in sorted(counts, key=lambda k: (order.index(k) if k in order else len(order), k)):
        if counts[key]:
            one, several = _DEPENDENT_WORDS.get(key, (key, key))
            parts.append(f"{counts[key]} {one if counts[key] == 1 else several}")
    return ", ".join(parts)


async def refuse_children_off(session: AsyncSession, household_id: uuid.UUID) -> None:
    """Children's savings can't go off while a child owns something: their holdings and
    accounts would vanish from every page while counting in none. The refusal names who and
    what. The switch and the settings route (`PUT`/`DELETE /settings/navigation.enabled_pages`)
    both ask this. Takes the children lock first (`lock_children`)."""
    await lock_children(session, household_id)
    owning = [(c, n) for c, n in await list_children(session, household_id) if any(n.values())]
    if not owning:
        return
    if len(owning) == 1:
        child, counts = owning[0]
        detail = f"Move or remove what {child.name} holds first: {_owned(counts)}."
    else:
        each = " · ".join(f"{c.name} {_owned(n)}" for c, n in owning)
        detail = f"Move or remove what they hold first: {each}."
    raise Conflict(
        detail,
        extra={"reason": "children_own", "children": [str(c.id) for c, _ in owning]},
    )


async def set_children_enabled(
    session: AsyncSession,
    settings: SettingsService,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    enabled: bool,
) -> None:
    """Switch children's savings on (the children page joins the enabled pages, the others as
    they are) or off. Off is refused while any child owns something: their holdings and
    accounts would vanish from every page while still counting nowhere."""
    if not enabled:
        # Before reading the switch: a child's buy waiting on the lock reads it after us.
        await lock_children(session, household_id)
    if enabled == await children_enabled(settings):
        return
    if not enabled:
        await refuse_children_off(session, household_id)
    pages = await settings.get(ENABLED_PAGES)
    pages = [p for p in pages if p != CHILDREN_PAGE] if isinstance(pages, list) else []
    await settings.set(ENABLED_PAGES, [*pages, CHILDREN_PAGE] if enabled else pages, actor_id)
    await record_children_switch(session, actor_id, household_id, enabled)
    await session.flush()


async def _named(session: AsyncSession, child: HouseholdChild, name: str) -> HouseholdChild:
    """Store the child under `name`; one name per household, whatever its case."""
    try:
        async with session.begin_nested():
            child.name = name
            session.add(child)
            await session.flush()
    except IntegrityError:
        raise Conflict(f"There's already a child called {name}") from None
    return child


async def add_child(
    session: AsyncSession, actor_id: uuid.UUID, household_id: uuid.UUID, name: str
) -> HouseholdChild:
    child = await _named(session, HouseholdChild(household_id=household_id), name.strip())
    await audit(
        session,
        "household.child_added",
        actor_user_id=actor_id,
        target_type="household_child",
        target_id=str(child.id),
        metadata={},
    )
    await session.flush()
    return child


async def rename_child(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    child_id: uuid.UUID,
    name: str,
) -> HouseholdChild:
    child = await _named(session, await get_child(session, household_id, child_id), name.strip())
    await audit(
        session,
        "household.child_renamed",
        actor_user_id=actor_id,
        target_type="household_child",
        target_id=str(child.id),
        metadata={},
    )
    await session.flush()
    return child


async def remove_child(
    session: AsyncSession, actor_id: uuid.UUID, household_id: uuid.UUID, child_id: uuid.UUID
) -> dict[str, int]:
    """Remove a child; returns what went back to the household (`child_dependents`' counts).
    Nothing they owned is deleted: their accounts and entries become the household's through
    their foreign keys, and only their snapshots go with them."""
    child = await get_child(session, household_id, child_id)
    counts = await child_dependents.counts(session, household_id, child.id)
    await child_deleting.run(session, household_id, child.id)
    await audit(
        session,
        "household.child_removed",
        actor_user_id=actor_id,
        target_type="household_child",
        target_id=str(child.id),
        metadata={"moved": counts},
    )
    await session.delete(child)
    await session.flush()
    return counts


async def has_users(session: AsyncSession) -> bool:
    return bool((await session.execute(select(exists().where(User.id.is_not(None))))).scalar())


BOOTSTRAPPED = "household.bootstrapped"


async def key_window_opened_at(session: AsyncSession, household: Household) -> datetime:
    """When the setup wizard's master-key window opened: the household's latest bootstrap,
    as its audit row records it (append-only, so removing or adding people never moves it;
    a reset-account and a new bootstrap open it afresh). A household with none on record
    counts from its own creation."""
    found: datetime | None = (
        await session.execute(
            select(func.max(AuditLog.created_at)).where(
                AuditLog.action == BOOTSTRAPPED, AuditLog.target_id == str(household.id)
            )
        )
    ).scalar_one()
    return found or household.created_at


async def bootstrap(
    session: AsyncSession,
    *,
    username: str,
    password: str,
    ip: str | None,
    user_agent: str | None,
    settings: Settings,
    keys: DataKeyProvider,
) -> SessionCreated:
    # Serialise concurrent bootstrap attempts on a transaction-scoped advisory lock. Without
    # it, a second caller's has_users() could read False in the gap between a first caller's
    # own has_users() check and its commit; by the time the second caller reached its own
    # household lookup, the first caller's household could already be committed, so the
    # second caller would find it, skip the singleton insert entirely (no unique-constraint
    # conflict to catch the race), and silently create a second user + session. The lock is
    # released automatically when this transaction commits or rolls back.
    await session.execute(text("select pg_advisory_xact_lock(:id)"), {"id": _BOOTSTRAP_LOCK_ID})
    if await has_users(session):
        raise Conflict(ALREADY_SET_UP)
    try:
        async with session.begin_nested():
            household = await get_household(session)
            if household is None:
                household = Household()
                session.add(household)
                await session.flush()
            user = await create_user(session, household.id, username, password)
            await audit(
                session,
                BOOTSTRAPPED,
                actor_user_id=user.id,
                target_type="household",
                target_id=str(household.id),
                metadata={},
                ip=ip,
            )
            created = await create_session(session, user, ip, user_agent, settings, keys)
    except IntegrityError:
        # Lost the race to a concurrent bootstrap request (duplicate household singleton
        # or duplicate username): treat it the same as the up-front has_users check.
        raise Conflict(ALREADY_SET_UP) from None
    return created


async def update_household(session: AsyncSession, actor_id: uuid.UUID, **fields: str) -> Household:
    household = await require_household(session)
    for k, v in fields.items():
        if v is not None:
            setattr(household, k, v)
    await audit(
        session,
        "household.updated",
        actor_user_id=actor_id,
        target_type="household",
        target_id=str(household.id),
        metadata={"fields": sorted(k for k, v in fields.items() if v is not None)},
    )
    await session.flush()
    return household


async def set_setup_progress(
    session: AsyncSession, actor_id: uuid.UUID, steps: dict[str, str]
) -> Household:
    household = await require_household(session)
    steps = dict(steps)
    # The Encryption step is settled server-side by the acknowledgement; the client cannot
    # undo it (nor mark it done without acknowledging).
    steps.pop("encryption", None)
    if household.master_key_acknowledged_at is not None:
        steps["encryption"] = "done"
    household.setup_progress = steps
    await audit(
        session,
        "setup.progress",
        actor_user_id=actor_id,
        target_type="household",
        target_id=str(household.id),
        metadata={"steps": dict(steps)},
    )
    await session.flush()
    return household


async def acknowledge_master_key(session: AsyncSession, actor_id: uuid.UUID) -> Household:
    """Record that the owner saved a copy of the master key; idempotent."""
    household = await require_household(session)
    if household.master_key_acknowledged_at is None:
        household.master_key_acknowledged_at = datetime.now(UTC)
        household.setup_progress = {**household.setup_progress, "encryption": "done"}
        await audit(
            session,
            "setup.master_key_acknowledged",
            actor_user_id=actor_id,
            target_type="household",
            target_id=str(household.id),
            metadata={},
        )
        await session.flush()
    return household


async def complete_setup(session: AsyncSession, actor_id: uuid.UUID) -> Household:
    household = await require_household(session)
    household.setup_completed = True
    await audit(
        session,
        "setup.completed",
        actor_user_id=actor_id,
        target_type="household",
        target_id=str(household.id),
        metadata={},
    )
    await session.flush()
    return household
