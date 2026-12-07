from __future__ import annotations

import hashlib
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, NoReturn, cast

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from sqlalchemy import CursorResult, delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from finpanel.core import crypto
from finpanel.core.audit import AuditLog
from finpanel.core.audit import record as audit
from finpanel.core.config import Settings
from finpanel.core.errors import BadRequest, Forbidden
from finpanel.modules.auth import totp as totp_mod
from finpanel.modules.auth.models import PreAuth, Session, User
from finpanel.modules.settings.service import DataKeyProvider, SettingsService

_ph = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=1)
# A real hash of a random string, verified against when the username is unknown
# (constant-time login).
_DUMMY_HASH = _ph.hash(secrets.token_urlsafe(16))
MAX_FAILURES = 5
LOCK_BASE = timedelta(minutes=15)
# The longest lock: a stranger who knows a username can keep it locked, so it stays short
# (15, 30, then 60 minutes), and `python -m finpanel.cli unlock <username>` lifts it.
LOCK_CAP = timedelta(hours=1)
# The count only sets the lock's length, which stops growing well before this: it is never
# stored higher, so no count can overflow the length's arithmetic.
MAX_COUNTED = 100
PRE_AUTH_TTL = timedelta(minutes=5)
# A first sign-in (new password and 2FA both) must be finished within this many days of the
# person being added or reset; `sign_in_deadline` holds the moment.
FIRST_SIGN_IN_DAYS = 7


def hash_password(pw: str) -> str:
    return _ph.hash(pw)


def verify_password(hash_: str, pw: str) -> bool:
    try:
        return _ph.verify(hash_, pw)
    except VerifyMismatchError:
        return False
    except Exception:  # noqa: BLE001 - malformed hash behaves like a mismatch
        return False


# argon2id at 64 MiB / t=3 takes tens of milliseconds of pure CPU and would stall every other
# request (and the health check) if run on the event loop; argon2-cffi releases the GIL, so a
# worker thread is a real fix, not a cosmetic one.
async def averify_password(hash_: str, pw: str) -> bool:
    return await run_in_threadpool(verify_password, hash_, pw)


async def ahash_password(pw: str) -> str:
    return await run_in_threadpool(hash_password, pw)


def needs_rehash(hash_: str) -> bool:
    return _ph.check_needs_rehash(hash_)


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _now() -> datetime:
    return datetime.now(UTC)


@dataclass(frozen=True)
class SessionCreated:
    token: str
    csrf_token: str
    expires_at: datetime


@dataclass(frozen=True)
class TotpRequired:
    pre_auth_token: str


@dataclass(frozen=True)
class LoginFailed:
    pass


@dataclass(frozen=True)
class SignInExpired:
    """The right password, but a first sign-in left unfinished past its deadline."""


LoginOutcome = SessionCreated | TotpRequired | LoginFailed | SignInExpired


@dataclass(frozen=True)
class PreAuthExpired:
    """The pre-auth token is unknown, already used or past its window."""


@dataclass(frozen=True)
class CodeRefused:
    """A wrong, replayed or unknown code; counted towards the lock."""


@dataclass(frozen=True)
class AccountLocked:
    until: datetime


TotpOutcome = SessionCreated | PreAuthExpired | CodeRefused | AccountLocked | SignInExpired


async def verify_password_of(session: AsyncSession, user_id: uuid.UUID, password: str) -> bool:
    """Whether `password` is that user's: Admin's restore asks for it again."""
    user = await session.get(User, user_id)
    return user is not None and await averify_password(user.password_hash, password)


async def get_user_by_username(session: AsyncSession, username: str) -> User | None:
    return (
        await session.execute(
            select(User).where(func.lower(User.username) == username.strip().lower())
        )
    ).scalar_one_or_none()


async def username_of(session: AsyncSession, user_id: uuid.UUID) -> str | None:
    """A person's username (a restore names who asked for it in the restored audit log)."""
    return (
        await session.execute(select(User.username).where(User.id == user_id))
    ).scalar_one_or_none()


async def create_user(
    session: AsyncSession, household_id: uuid.UUID, username: str, password: str
) -> User:
    user = User(
        household_id=household_id,
        username=username.strip(),
        password_hash=await ahash_password(password),
    )
    session.add(user)
    await session.flush()
    await audit(
        session,
        "user.created",
        actor_user_id=user.id,
        target_type="user",
        target_id=str(user.id),
        metadata={},
    )
    return user


async def _session_lifetimes(
    session: AsyncSession, settings: Settings, keys: DataKeyProvider
) -> tuple[int, int]:
    """(idle_minutes, max_hours) - the admin-configurable setting when set, else the
    env-configured default. `security.session_idle_minutes`/`security.session_max_hours`
    are registered, editable in the Security tab and audited, but were previously never
    actually consulted here."""
    svc = SettingsService(session, keys)
    idle = (
        await svc.get("security.session_idle_minutes")
        if await svc.is_set("security.session_idle_minutes")
        else settings.session_idle_minutes
    )
    max_hours = (
        await svc.get("security.session_max_hours")
        if await svc.is_set("security.session_max_hours")
        else settings.session_max_hours
    )
    return idle, max_hours


async def create_session(
    session: AsyncSession,
    user: User,
    ip: str | None,
    user_agent: str | None,
    settings: Settings,
    keys: DataKeyProvider,
) -> SessionCreated:
    idle_minutes, max_hours = await _session_lifetimes(session, settings, keys)
    token = secrets.token_urlsafe(32)
    now = _now()
    row = Session(
        user_id=user.id,
        token_hash=_hash_token(token),
        csrf_token=secrets.token_urlsafe(32),
        expires_at=now + timedelta(hours=max_hours),
        idle_expires_at=now + timedelta(minutes=idle_minutes),
        last_seen_at=now,
        user_agent=(user_agent or "")[:512],
        ip=ip,
    )
    session.add(row)
    user.last_login_at = now
    user.failed_login_count = 0
    user.locked_until = None
    await audit(
        session,
        "login.success",
        actor_user_id=user.id,
        target_type="user",
        target_id=str(user.id),
        metadata={"session_id": str(row.id)},
        ip=ip,
    )
    await session.flush()
    return SessionCreated(token=token, csrf_token=row.csrf_token, expires_at=row.expires_at)


async def create_pre_auth(session: AsyncSession, user: User) -> TotpRequired:
    token = secrets.token_urlsafe(32)
    session.add(
        PreAuth(user_id=user.id, token_hash=_hash_token(token), expires_at=_now() + PRE_AUTH_TTL)
    )
    await session.flush()
    return TotpRequired(pre_auth_token=token)


async def _pre_auth_user(session: AsyncSession, token: str) -> uuid.UUID | None:
    """Whose window the token is, without spending it."""
    found: uuid.UUID | None = (
        await session.execute(
            select(PreAuth.user_id).where(PreAuth.token_hash == _hash_token(token))
        )
    ).scalar_one_or_none()
    return found


async def _spend_pre_auth(session: AsyncSession, token: str) -> uuid.UUID | None:
    """Spends the window on a connection of its own, committed at once: two requests with one
    token can't both take it, and nothing that fails after (a wrong code, an error, the
    request's rollback) brings it back. The caller holds the person's row lock meanwhile, so a
    password or 2FA change (which ends every open window under that lock) either went first,
    leaving nothing to spend, or waits until this sign-in is done and then signs it out.
    Returns the person's id, or None when the token is unknown, used or out of time."""
    async with AsyncSession(session.bind, expire_on_commit=False) as own:
        row = (
            await own.execute(
                delete(PreAuth)
                .where(PreAuth.token_hash == _hash_token(token))
                .returning(PreAuth.user_id, PreAuth.expires_at)
            )
        ).one_or_none()
        await own.commit()
    if row is None or row.expires_at < _now():
        return None
    return cast(uuid.UUID, row.user_id)


# How long a request waits for a person's or a session's row lock before failing: a
# lock-order mistake then answers an error in seconds instead of hanging that person's
# sign-ins. Far above any real wait (one Argon2 check).
LOCK_TIMEOUT = "10s"


async def set_lock_timeout(session: AsyncSession) -> None:
    """For the rest of the transaction (SET LOCAL ends with it)."""
    await session.execute(text(f"set local lock_timeout = '{LOCK_TIMEOUT}'"))


async def lock_user(session: AsyncSession, user_id: uuid.UUID) -> User | None:
    """The person's row, read again and locked for the rest of the transaction: parallel
    attempts then take turns, so each one counts and a recovery code is spent once."""
    await set_lock_timeout(session)
    return (
        await session.execute(
            select(User)
            .where(User.id == user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


def lock_length(count: int) -> timedelta:
    """15 minutes at MAX_FAILURES, doubling with each failure after, never past LOCK_CAP. The
    exponent is bounded before multiplying, so no count overflows it."""
    exp = min(max(count - MAX_FAILURES, 0), 8)
    lock: timedelta = LOCK_BASE * (2**exp)
    return min(lock, LOCK_CAP)


async def _register_failure(session: AsyncSession, user: User, ip: str | None) -> None:
    """A wrong password or code. `user` must be locked (`lock_user`)."""
    user.failed_login_count = min(user.failed_login_count + 1, MAX_COUNTED)
    await audit(
        session,
        "login.failure",
        actor_user_id=user.id,
        target_type="user",
        target_id=str(user.id),
        metadata={"count": user.failed_login_count},
        ip=ip,
    )
    if user.failed_login_count >= MAX_FAILURES:
        user.locked_until = _now() + lock_length(user.failed_login_count)
        await audit(
            session,
            "login.locked",
            actor_user_id=user.id,
            target_type="user",
            target_id=str(user.id),
            metadata={"until": user.locked_until.isoformat()},
            ip=ip,
        )


async def _register_blocked(session: AsyncSession, user: User, ip: str | None) -> None:
    """An attempt while the lock holds: audited, but neither counted nor extending the lock.
    Counting it let a stranger escalate the next lock (and once overflow it) by sending
    attempts nobody checks; extending it would keep the real person out for good."""
    assert user.locked_until is not None
    await audit(
        session,
        "login.blocked",
        actor_user_id=user.id,
        target_type="user",
        target_id=str(user.id),
        metadata={"locked_until": user.locked_until.isoformat()},
        ip=ip,
    )


def _locked(user: User) -> bool:
    return user.locked_until is not None and user.locked_until > _now()


def sign_in_expired(user: User) -> bool:
    """A first sign-in still unfinished once its deadline has passed: neither the password step
    nor a session already open goes any further (`core.deps.signed_in_user`)."""
    return (
        user.sign_in_deadline is not None
        and user.sign_in_deadline <= _now()
        and not user.sign_in_finished
    )


async def authenticate(
    session: AsyncSession,
    *,
    username: str,
    password: str,
    ip: str | None,
    user_agent: str | None,
    settings: Settings,
    keys: DataKeyProvider,
) -> LoginOutcome:
    user = await get_user_by_username(session, username)
    if user is None:
        await averify_password(_DUMMY_HASH, password)  # burn the same time as a real check
        return LoginFailed()
    # Verify unconditionally (even while locked) so a locked account fails in the same
    # time as a wrong password: the lock state itself must not leak through timing.
    verified_hash = user.password_hash
    ok = await averify_password(verified_hash, password)
    # Decided on the row locked only now (not across the slow hash): parallel attempts each
    # count from the one before, so a burst of guesses reaches the lock like a sequence does.
    locked_row = await lock_user(session, user.id)
    if locked_row is None:
        return LoginFailed()
    user = locked_row
    if user.password_hash != verified_hash:  # changed meanwhile: check the new one
        ok = await averify_password(user.password_hash, password)
    if _locked(user):
        # Same answer as a wrong password: saying "locked" here would tell anyone who
        # guessed five times that the username exists.
        await _register_blocked(session, user, ip)
        return LoginFailed()
    if not ok:
        await _register_failure(session, user, ip)
        return LoginFailed()
    # Only now, with the password proved and no lock, may the deadline be named.
    if sign_in_expired(user):
        return SignInExpired()
    if needs_rehash(user.password_hash):
        user.password_hash = await ahash_password(password)
    if user.totp_enabled:
        return await create_pre_auth(session, user)
    return await create_session(session, user, ip, user_agent, settings, keys)


async def resolve_session(
    session: AsyncSession, token: str, settings: Settings, keys: DataKeyProvider
) -> Session | None:
    row = (
        await session.execute(select(Session).where(Session.token_hash == _hash_token(token)))
    ).scalar_one_or_none()
    now = _now()
    if (
        row is None
        or row.revoked_at is not None
        or row.expires_at < now
        or row.idle_expires_at < now
    ):
        return None
    idle_minutes, _ = await _session_lifetimes(session, settings, keys)
    row.last_seen_at = now
    row.idle_expires_at = now + timedelta(minutes=idle_minutes)
    return row


async def list_sessions(session: AsyncSession, user_id: uuid.UUID) -> list[Session]:
    q = select(Session).where(
        Session.user_id == user_id,
        Session.revoked_at.is_(None),
        Session.expires_at > _now(),
        Session.idle_expires_at > _now(),
    )
    return list((await session.execute(q.order_by(Session.created_at))).scalars())


async def revoke_session(session: AsyncSession, session_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    row = await session.get(Session, session_id)
    if row is None or row.user_id != user_id:
        return False
    row.revoked_at = _now()
    await audit(
        session,
        "session.revoked",
        actor_user_id=user_id,
        target_type="session",
        target_id=str(session_id),
        metadata={},
    )
    return True


async def revoke_all_other_sessions(
    session: AsyncSession, user_id: uuid.UUID, keep: uuid.UUID
) -> None:
    for s in await list_sessions(session, user_id):
        if s.id != keep:
            s.revoked_at = _now()


async def _end_code_steps(session: AsyncSession, user_id: uuid.UUID) -> None:
    """Every 2FA step still open for the person: each was opened with a password, or for a
    2FA, that no longer stands."""
    await session.execute(delete(PreAuth).where(PreAuth.user_id == user_id))


# Wrong passwords a session may give when asked for it again before it is signed out.
MAX_RECHECK_FAILURES = 5
RECHECK_FAILED = "auth.recheck_failed"


async def _session_for_update(session: AsyncSession, session_id: uuid.UUID) -> Session | None:
    await set_lock_timeout(session)
    return (
        await session.execute(
            select(Session)
            .where(Session.id == session_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


async def _recheck_failures(session: AsyncSession, session_id: uuid.UUID) -> int:
    return int(
        (
            await session.execute(
                select(func.count())
                .select_from(AuditLog)
                .where(AuditLog.action == RECHECK_FAILED, AuditLog.target_id == str(session_id))
            )
        ).scalar_one()
    )


async def _end_session(
    session: AsyncSession, sess: Session | None, user: User, ip: str | None
) -> NoReturn:
    """Refuses a session already signed out (named plainly), or signs it out for too many
    wrong passwords (named as such); commits, then 401 `session-ended`, which sends the page
    to sign-in at once."""
    # Imported here: auth.errors imports core.deps, which imports this module.
    from finpanel.modules.auth.errors import SessionEndedError

    wrong_passwords = sess is not None and sess.revoked_at is None
    if sess is not None and wrong_passwords:
        sess.revoked_at = _now()
        await audit(
            session,
            "session.revoked",
            actor_user_id=user.id,
            target_type="session",
            target_id=str(sess.id),
            metadata={"reason": "wrong_passwords"},
            ip=ip,
        )
    await session.commit()
    raise SessionEndedError(wrong_passwords=wrong_passwords)


async def recheck_password(
    session: AsyncSession,
    user: User,
    password: str,
    session_id: uuid.UUID,
    ip: str | None = None,
) -> bool:
    """A signed-in person's password, asked again before a change that needs it (their
    password, 2FA set up again, the household's people). The sign-in lock plays no part: a
    stranger who knows the username can keep it up, and the owner must still be able to act
    from an open session. Instead each wrong one is counted against the session (an
    `auth.recheck_failed` audit row, committed at once since the refusal rolls the request
    back), and the fifth signs that session out (401): the person signs in again, which the
    sign-in lock governs.

    Everything happens under the session's row lock, taken first: requests of one session
    that passed `current_session` together take turns here, and one that finds the session
    signed out, or its five spent, gets no guess at all. `user` must be the row as read under
    its own lock (callers take it before this one: person, then session)."""
    sess = await _session_for_update(session, session_id)
    if (
        sess is None
        or sess.revoked_at is not None
        or await _recheck_failures(session, session_id) >= MAX_RECHECK_FAILURES
    ):
        await _end_session(session, sess, user, ip)
    if await averify_password(user.password_hash, password):
        return True
    await audit(
        session,
        RECHECK_FAILED,
        actor_user_id=user.id,
        target_type="session",
        target_id=str(session_id),
        metadata={},
        ip=ip,
    )
    await session.flush()
    if await _recheck_failures(session, session_id) >= MAX_RECHECK_FAILURES:
        await _end_session(session, sess, user, ip)
    await session.commit()
    return False


_TOTP_AAD = b"finpanel:totp"
# A 2FA set up again but not yet confirmed lives in its own column, under its own AAD, so its
# ciphertext can never stand in for the confirmed one.
_TOTP_PENDING_AAD = b"finpanel:totp-pending"


def _aad(prefix: bytes, user: User) -> bytes:
    return prefix + str(user.id).encode()


async def start_totp_enrolment(
    session: AsyncSession,
    user: User,
    keys: DataKeyProvider,
    password: str | None,
    session_id: uuid.UUID,
    ip: str | None = None,
) -> str:
    """A fresh secret, kept pending until a code from it is confirmed: a 2FA already on keeps
    working meanwhile. Setting it up again asks for the password; a wrong one is refused and
    counted against the session (`recheck_password`)."""
    if user.totp_enabled:
        if not password:
            raise Forbidden("Enter your password to set up 2FA again.")
        # The hash read under the person's row lock, as every re-check does.
        locked = await lock_user(session, user.id)
        if locked is None:
            raise Forbidden("That password wasn't accepted.")
        user = locked
        if not await recheck_password(session, user, password, session_id, ip):
            raise Forbidden("That password wasn't accepted.")
    secret = totp_mod.generate_secret()
    dk = await keys.get(session)
    user.totp_pending_secret_encrypted = crypto.encrypt(
        dk, secret.encode(), _aad(_TOTP_PENDING_AAD, user)
    )
    await session.flush()
    return totp_mod.provisioning_uri(secret, user.username)


async def _totp_secret(session: AsyncSession, user: User, keys: DataKeyProvider) -> str | None:
    """The confirmed secret: the only one a sign-in's code step reads."""
    if user.totp_secret_encrypted is None:
        return None
    dk = await keys.get(session)
    return crypto.decrypt(dk, user.totp_secret_encrypted, _aad(_TOTP_AAD, user)).decode()


async def confirm_totp(
    session: AsyncSession,
    user: User,
    code: str,
    keys: DataKeyProvider,
    keep_session_id: uuid.UUID,
) -> list[str] | None:
    """Checks `code` against the pending secret; on success it becomes the 2FA, with new
    recovery codes. None when nothing is pending or the code is wrong. Replacing a 2FA (a
    phone lost, say) signs out every other session and ends every open code step."""
    # The row locked first, as a code step does: one waiting on it is signed out after.
    locked = await lock_user(session, user.id)
    if locked is None:
        return None
    user = locked
    if user.totp_pending_secret_encrypted is None:
        return None
    dk = await keys.get(session)
    secret = crypto.decrypt(
        dk, user.totp_pending_secret_encrypted, _aad(_TOTP_PENDING_AAD, user)
    ).decode()
    # The last counter belongs to the old secret: a new one starts afresh.
    counter = totp_mod.verify(secret, code, None)
    if counter is None:
        return None
    replaced = user.totp_enabled
    codes = totp_mod.generate_recovery_codes()
    user.totp_secret_encrypted = crypto.encrypt(dk, secret.encode(), _aad(_TOTP_AAD, user))
    user.totp_pending_secret_encrypted = None
    user.totp_enabled = True
    # Persist the accepted counter: the confirmation code is a valid TOTP that an observer
    # could otherwise replay as the first login code. Strict replay protection applies from
    # the moment a code is accepted, including at confirmation time.
    user.totp_last_counter = counter
    user.recovery_codes_hash = await run_in_threadpool(
        lambda: [totp_mod.hash_code(c) for c in codes]
    )
    if replaced:
        await revoke_all_other_sessions(session, user.id, keep=keep_session_id)
        await _end_code_steps(session, user.id)
    await audit(
        session,
        "totp.replaced" if replaced else "totp.enabled",
        actor_user_id=user.id,
        target_type="user",
        target_id=str(user.id),
        metadata={},
    )
    await finish_sign_in_if_done(session, user)
    await session.flush()
    return codes


async def finish_sign_in_if_done(session: AsyncSession, user: User) -> None:
    """Once a first sign-in has both a new password and 2FA, its deadline goes."""
    if not user.sign_in_finished or user.sign_in_deadline is None:
        return
    user.sign_in_deadline = None
    await audit(
        session,
        "user.sign_in_completed",
        actor_user_id=user.id,
        target_type="user",
        target_id=str(user.id),
        metadata={},
    )


async def complete_totp_login(
    session: AsyncSession,
    *,
    pre_auth_token: str,
    code: str,
    ip: str | None,
    user_agent: str | None,
    settings: Settings,
    keys: DataKeyProvider,
) -> TotpOutcome:
    owner = await _pre_auth_user(session, pre_auth_token)
    # Locked until this request commits: a second code step of the same person waits, then
    # sees the counter and recovery codes this one left; a password or 2FA change waits too.
    user = await lock_user(session, owner) if owner is not None else None
    if user is None or await _spend_pre_auth(session, pre_auth_token) != user.id:
        return PreAuthExpired()
    if not user.totp_enabled:
        return PreAuthExpired()
    if _locked(user):
        # A window opened before the lock must not get round it. Whoever holds it has
        # proved the password, so the lock can be named.
        await _register_blocked(session, user, ip)
        assert user.locked_until is not None
        return AccountLocked(until=user.locked_until)
    # A window opened before the deadline can't finish after it. Checked before the code, so
    # a recovery code sent now is never spent.
    if sign_in_expired(user):
        return SignInExpired()
    secret = await _totp_secret(session, user, keys)
    accepted = False
    if secret is not None:
        counter = totp_mod.verify(secret, code, user.totp_last_counter)
        if counter is not None:
            user.totp_last_counter = counter
            accepted = True
    if (
        not accepted
        and "-" in code
        and await run_in_threadpool(totp_mod.consume_recovery_code, user, code)
    ):
        await audit(
            session,
            "totp.recovery_used",
            actor_user_id=user.id,
            target_type="user",
            target_id=str(user.id),
            metadata={"remaining": len(user.recovery_codes_hash)},
            ip=ip,
        )
        accepted = True
    if not accepted:
        await _register_failure(session, user, ip)
        if _locked(user):
            assert user.locked_until is not None
            return AccountLocked(until=user.locked_until)
        return CodeRefused()
    return await create_session(session, user, ip, user_agent, settings, keys)


async def change_password(
    session: AsyncSession,
    user: User,
    current: str,
    new: str,
    keep_session_id: uuid.UUID,
    ip: str | None = None,
) -> bool:
    """False for a wrong current password (counted against the session, `recheck_password`).
    A change signs out every other session and ends every open code step, under the person's
    row lock (a code step waiting on it is signed out after)."""
    locked = await lock_user(session, user.id)
    if locked is None:
        return False
    user = locked
    if not await recheck_password(session, user, current, keep_session_id, ip):
        return False
    if new == current:
        raise BadRequest(
            "Pick a password other than the temporary one."
            if user.must_change_password
            else "Pick a password other than your current one."
        )
    user.password_hash = await ahash_password(new)
    user.must_change_password = False
    await revoke_all_other_sessions(session, user.id, keep=keep_session_id)
    await _end_code_steps(session, user.id)
    await audit(
        session,
        "password.changed",
        actor_user_id=user.id,
        target_type="user",
        target_id=str(user.id),
        metadata={},
    )
    await finish_sign_in_if_done(session, user)
    await session.flush()
    return True


async def reset_account(session: AsyncSession) -> list[str]:
    """Delete every user (sessions and pre-auth rows cascade) so the wizard can create a new one.

    Host-side only (see `finpanel.cli`): nothing reachable over HTTP may call this, because an
    instance with no user accepts `/setup/bootstrap` from anyone. Household data, settings and
    categories are untouched. Returns the removed usernames.
    """
    usernames = list(
        (await session.execute(select(User.username).order_by(User.username))).scalars()
    )
    if not usernames:
        return []
    await session.execute(delete(User))
    await audit(
        session,
        "auth.account_reset",
        actor_user_id=None,
        target_type="user",
        target_id=None,
        metadata={"usernames": usernames},
    )
    await session.flush()
    return usernames


async def unlock(session: AsyncSession, username: str) -> str | None:
    """Lifts a person's sign-in lock and clears their failure count, nothing else. Host-side
    only (`finpanel.cli unlock`), for a lock a stranger keeps up by knowing the username.
    Returns the username as stored, or None when nobody has it."""
    user = await get_user_by_username(session, username)
    if user is None:
        return None
    user = await lock_user(session, user.id)
    if user is None:
        return None
    user.failed_login_count = 0
    user.locked_until = None
    await audit(
        session,
        "auth.unlocked",
        actor_user_id=None,
        target_type="user",
        target_id=str(user.id),
        metadata={"username": user.username},
    )
    await session.flush()
    return user.username


async def drop_all_sessions(session: AsyncSession) -> int:
    """Deletes every session and pre-auth row. A restored database's belong to the machine it
    was backed up on, so the restore drops them: everyone signs in again. Returns how many
    sessions went."""
    result = await session.execute(delete(Session))
    await session.execute(delete(PreAuth))
    await session.flush()
    return int(cast(CursorResult[Any], result).rowcount)
