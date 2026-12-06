"""The household's people. Anyone signed in may add someone, reset someone else's sign-in or
remove someone else, each with their own password again (a wrong one is refused and counted
against the session, `service.recheck_password`). A new or reset person gets a
temporary password, generated here, hashed like any other and handed back once; their first
sign-in must be finished within `FIRST_SIGN_IN_DAYS`."""

from __future__ import annotations

import secrets
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import Conflict, Forbidden, NotFound, Unauthorized
from finpanel.modules.auth.models import PreAuth, Session, User
from finpanel.modules.auth.schemas import PersonOut
from finpanel.modules.auth.service import (
    FIRST_SIGN_IN_DAYS,
    ahash_password,
    get_user_by_username,
    recheck_password,
    set_lock_timeout,
    sign_in_expired,
)

# No 0/o, 1/l/i: read aloud or copied off a screen, nothing is ambiguous. 31^20 is ~99 bits.
TEMPORARY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"
WRONG_PASSWORD = "Wrong password"  # noqa: S105 - the refusal's copy, not a password
USERNAME_TAKEN = "That username is taken."
NOT_FOUND = "Person not found"


def _now() -> datetime:
    return datetime.now(UTC)


def generate_temporary_password() -> str:
    return "-".join("".join(secrets.choice(TEMPORARY_ALPHABET) for _ in range(5)) for _ in range(4))


def person_out(user: User, actor_id: uuid.UUID) -> PersonOut:
    unfinished = not user.sign_in_finished
    return PersonOut(
        id=user.id,
        username=user.username,
        last_login_at=user.last_login_at,
        you=user.id == actor_id,
        setup_until=user.sign_in_deadline if unfinished else None,
        expired=sign_in_expired(user),
    )


async def _lock_people(session: AsyncSession, actor: User) -> dict[uuid.UUID, User]:
    """Every person of the household, locked in one order before anything is checked, so two
    writes at once (two people removing or resetting each other, say) take turns and the
    second sees what the first did. The actor's row is read again under the lock: someone
    removed, or reset (so no longer signed in), while their request waited can't act."""
    await set_lock_timeout(session)
    rows = (
        await session.execute(
            select(User)
            .where(User.household_id == actor.household_id)
            .order_by(User.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalars()
    by_id = {u.id: u for u in rows}
    me = by_id.get(actor.id)
    if me is None or not me.sign_in_finished:
        raise Unauthorized("Authentication required")
    return by_id


async def _lock_and_check(
    session: AsyncSession,
    actor: User,
    password: str,
    session_id: uuid.UUID,
    ip: str | None = None,
) -> tuple[User, dict[uuid.UUID, User]]:
    """The lock, then the actor's own password against the hash read under it (never one
    loaded before a reset landed); a wrong one counts against the session. Returns the
    actor's fresh row and everyone locked."""
    by_id = await _lock_people(session, actor)
    me = by_id[actor.id]
    if not await recheck_password(session, me, password, session_id, ip):
        raise Forbidden(WRONG_PASSWORD)
    return me, by_id


async def list_people(session: AsyncSession, household_id: uuid.UUID) -> list[User]:
    q = (
        select(User)
        .where(User.household_id == household_id)
        .order_by(func.lower(User.username), User.username)
    )
    return list((await session.execute(q)).scalars())


async def add_person(
    session: AsyncSession,
    actor: User,
    password: str,
    username: str,
    ip: str | None = None,
    *,
    session_id: uuid.UUID,
) -> tuple[User, str]:
    """The new person and their temporary password."""
    actor, _ = await _lock_and_check(session, actor, password, session_id, ip)
    if await get_user_by_username(session, username) is not None:
        raise Conflict(USERNAME_TAKEN)
    temporary = generate_temporary_password()
    person = User(
        household_id=actor.household_id,
        username=username.strip(),
        password_hash=await ahash_password(temporary),
        must_change_password=True,
        sign_in_deadline=_now() + timedelta(days=FIRST_SIGN_IN_DAYS),
    )
    try:
        # Two adds of one name at once: the unique index decides, and the loser hears it.
        async with session.begin_nested():
            session.add(person)
            await session.flush()
    except IntegrityError:
        raise Conflict(USERNAME_TAKEN) from None
    await audit(
        session,
        "user.added",
        actor_user_id=actor.id,
        target_type="user",
        target_id=str(person.id),
        metadata={"username": person.username},
        ip=ip,
    )
    await session.flush()
    return person, temporary


async def reset_sign_in(
    session: AsyncSession,
    actor: User,
    password: str,
    person_id: uuid.UUID,
    ip: str | None = None,
    *,
    session_id: uuid.UUID,
) -> tuple[User, str]:
    """A new temporary password, 2FA and recovery codes off, signed out everywhere: their next
    sign-in is a first sign-in again. Returns the person and the temporary password."""
    actor, by_id = await _lock_and_check(session, actor, password, session_id, ip)
    if person_id == actor.id:
        raise Conflict(
            "You can't reset your own sign-in. Change your password or 2FA on the Security tab."
        )
    person = by_id.get(person_id)
    if person is None:
        raise NotFound(NOT_FOUND)
    temporary = generate_temporary_password()
    now = _now()
    person.password_hash = await ahash_password(temporary)
    person.must_change_password = True
    person.sign_in_deadline = now + timedelta(days=FIRST_SIGN_IN_DAYS)
    person.totp_enabled = False
    person.totp_secret_encrypted = None
    person.totp_pending_secret_encrypted = None
    person.totp_last_counter = None
    person.recovery_codes_hash = []
    person.failed_login_count = 0
    person.locked_until = None
    await session.execute(
        update(Session)
        .where(Session.user_id == person.id, Session.revoked_at.is_(None))
        .values(revoked_at=now)
    )
    await session.execute(delete(PreAuth).where(PreAuth.user_id == person.id))
    await audit(
        session,
        "user.sign_in_reset",
        actor_user_id=actor.id,
        target_type="user",
        target_id=str(person.id),
        metadata={"username": person.username},
        ip=ip,
    )
    await session.flush()
    return person, temporary


async def remove_person(
    session: AsyncSession,
    actor: User,
    password: str,
    person_id: uuid.UUID,
    ip: str | None = None,
    *,
    session_id: uuid.UUID,
) -> None:
    """Deletes their sign-in; their sessions and pre-auth rows go with it (ON DELETE CASCADE).
    Everything they did stays the household's, and the audit log keeps their username."""
    actor, by_id = await _lock_and_check(session, actor, password, session_id, ip)
    if person_id == actor.id:
        raise Conflict("You can't remove yourself.")
    person = by_id.get(person_id)
    if person is None:
        raise NotFound(NOT_FOUND)
    if len(by_id) < 2:
        raise Conflict("The last person can't be removed.")
    await audit(
        session,
        "user.removed",
        actor_user_id=actor.id,
        target_type="user",
        target_id=str(person.id),
        metadata={"username": person.username},
        ip=ip,
    )
    await session.delete(person)
    await session.flush()
