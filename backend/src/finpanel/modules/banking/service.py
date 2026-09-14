from __future__ import annotations

import contextlib
import hashlib
import secrets
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, cast

from sqlalchemy import CursorResult, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core import crypto
from finpanel.core.audit import record as audit
from finpanel.core.errors import NotFound
from finpanel.modules.banking.errors import provider_error_to_app_error
from finpanel.modules.banking.models import Account, BankAuthorization, BankConnection
from finpanel.modules.banking.provider import (
    AuthorizationRequest,
    BankProvider,
    ProviderBank,
    ProviderConsentError,
    ProviderError,
    ProviderSession,
)
from finpanel.modules.settings.service import DataKeyProvider

# Long enough for a bank's login and SCA, short enough that an abandoned attempt cannot be
# picked up later.
AUTHORIZATION_TTL_MINUTES = 10
CALLBACK_PATH = "/api/v1/banking/callback"


def callback_url(public_url: str) -> str:
    """The redirect URL this instance sends, and therefore the one the operator registers.

    Built from FINPANEL_PUBLIC_URL rather than from the request, because the operator pastes
    this exact string into Enable Banking's control panel and the provider rejects anything
    that does not match it character for character.
    """
    return f"{public_url.rstrip('/')}{CALLBACK_PATH}"


def hash_state(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def find_bank(provider: BankProvider, aspsp_name: str, aspsp_country: str) -> ProviderBank:
    try:
        banks = await provider.list_banks(aspsp_country)
    except ProviderError as exc:
        raise provider_error_to_app_error(exc) from exc
    for bank in banks:
        if bank.name == aspsp_name:
            return bank
    raise NotFound("That bank is not available for this country")


async def start_authorization(
    session: AsyncSession,
    provider: BankProvider,
    *,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    aspsp_name: str,
    aspsp_country: str,
    psu_type: str,
    public_url: str,
    reconnects_id: uuid.UUID | None = None,
) -> str:
    """Record the pending attempt and return the provider URL to send the browser to."""
    bank = await find_bank(provider, aspsp_name, aspsp_country)
    now = datetime.now(UTC)
    # Always the bank's maximum. Every shorter consent costs the household another trip
    # through the bank's authentication and buys nothing they could weigh, so it is not
    # offered as a choice.
    valid_until = now + timedelta(days=bank.max_consent_days)
    # 32 random bytes. The raw token travels to the bank and comes back in the redirect;
    # only its digest is stored, so a copy of this table cannot be replayed into a connection.
    state = secrets.token_urlsafe(32)
    row = BankAuthorization(
        household_id=household_id,
        state_hash=hash_state(state),
        aspsp_name=bank.name,
        aspsp_country=bank.country,
        psu_type=psu_type,
        requested_valid_until=valid_until,
        expires_at=now + timedelta(minutes=AUTHORIZATION_TTL_MINUTES),
        reconnects_id=reconnects_id,
    )
    session.add(row)
    try:
        start = await provider.start_authorization(
            AuthorizationRequest(
                aspsp_name=bank.name,
                aspsp_country=bank.country,
                psu_type=psu_type,
                valid_until=valid_until,
                state=state,
                redirect_url=callback_url(public_url),
            )
        )
    except ProviderError as exc:
        raise provider_error_to_app_error(exc) from exc
    await audit(
        session,
        "banking.authorization_started",
        actor_user_id=actor_id,
        target_type="bank_authorization",
        target_id=str(row.id),
        metadata={"aspsp": bank.name, "country": bank.country},
    )
    await session.flush()
    return start.url


CALLBACK_RATE_PER_MINUTE = 10
# Bound to the column, so a ciphertext lifted from one column cannot be pasted into another.
_SESSION_AAD = b"bank_connection:session_id"


class CallbackRefused(Exception):  # noqa: N818
    """A callback that must end in a redirect carrying `code`, never in an error page."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


async def _consume_state(session: AsyncSession, state: str) -> BankAuthorization:
    """Find and consume the pending authorisation, or raise `CallbackRefused`.

    Lookup is by digest, so the raw token is never compared against stored material. The
    consuming step is a single `UPDATE ... WHERE consumed_at IS NULL`, not a read followed by
    a write: two callbacks racing on the same state both reach this statement, but Postgres
    row-locks the match, so only the first to commit affects a row - the second's `UPDATE`
    finds `consumed_at` already set and affects none. That makes concurrent replay impossible
    for any callback that goes on to commit, not merely unlikely.

    The state is *not* single-use in an absolute sense, though: `complete_authorization`
    deliberately rolls this consumption back when the provider exchange itself fails
    (`consent_failed`, `provider_unavailable`), so the same state stays usable until
    `expires_at` and the household can retry without restarting the whole flow - the
    provider's code is already spent by then anyway, so nothing is gained by burning the
    state too. A state is only ever spent for good by a callback that commits.
    """
    if not state:
        raise CallbackRefused("state_invalid")
    state_hash = hash_state(state)
    row = (
        await session.execute(
            select(BankAuthorization).where(BankAuthorization.state_hash == state_hash)
        )
    ).scalar_one_or_none()
    if row is None:
        raise CallbackRefused("state_invalid")
    if row.expires_at <= datetime.now(UTC):
        raise CallbackRefused("state_expired")
    now = datetime.now(UTC)
    result = await session.execute(
        update(BankAuthorization)
        .where(BankAuthorization.id == row.id, BankAuthorization.consumed_at.is_(None))
        .values(consumed_at=now)
        .execution_options(synchronize_session=False)
    )
    if cast(CursorResult[Any], result).rowcount != 1:
        # Lost the race, or a strict replay: either way the state is no longer usable.
        raise CallbackRefused("state_used")
    row.consumed_at = now
    return row


async def complete_authorization(
    session: AsyncSession,
    build_provider: Callable[[], Awaitable[BankProvider]],
    *,
    state: str,
    code: str,
    keys: DataKeyProvider,
) -> BankConnection:
    """Turn a returned code into a stored connection and its accounts.

    `build_provider` is a factory, not an already-built provider: it is called only after
    the state has been consumed, so a state that turns out to be unknown, expired or already
    used never causes a provider to be built (which would misreport the failure as a
    provider problem, and would waste the round trip for a request that was never going
    anywhere). Building it can itself fail with an `AppError` when the instance is not
    configured; that is deliberately left to propagate to the router's own handling rather
    than being wrapped here.
    """
    pending = await _consume_state(session, state)
    # `aclosing` covers construction through the end of its one use (create_session): the
    # provider owns an HTTP client that only `aclose()` releases, on every path out of this
    # block, success or failure alike - `get_provider` closes it the same way for the same
    # reason.
    async with contextlib.aclosing(await build_provider()) as provider:
        try:
            provider_session = await provider.create_session(code)
        except ProviderConsentError as exc:
            raise CallbackRefused("consent_failed") from exc
        except ProviderError as exc:
            raise CallbackRefused("provider_unavailable") from exc

    data_key = await keys.get(session)
    connection = BankConnection(
        household_id=pending.household_id,
        aspsp_name=pending.aspsp_name,
        aspsp_country=pending.aspsp_country,
        session_id_encrypted=crypto.encrypt(
            data_key, provider_session.session_id.encode(), _SESSION_AAD
        ),
        status="active",
        valid_until=provider_session.valid_until or pending.requested_valid_until,
        authorized_at=datetime.now(UTC),
        psu_type=pending.psu_type,
    )
    session.add(connection)
    await session.flush()
    await _bind_accounts(session, connection, provider_session, household_id=pending.household_id)
    if pending.reconnects_id is not None:
        await _supersede(session, pending.reconnects_id, household_id=pending.household_id)
    await audit(
        session,
        "banking.connected",
        actor_user_id=None,
        target_type="bank_connection",
        target_id=str(connection.id),
        metadata={"aspsp": connection.aspsp_name, "accounts": len(provider_session.accounts)},
    )
    await session.flush()
    return connection


async def _bind_accounts(
    session: AsyncSession,
    connection: BankConnection,
    provider_session: ProviderSession,
    *,
    household_id: uuid.UUID,
) -> None:
    """Create accounts, or repoint the ones this household already has.

    Matching is on `identification_hash`, which the provider keeps stable across consents.
    That is what makes reconnecting preserve history instead of importing everything twice.

    A falsy hash (the adapter reports a missing one as `""`) is never matched: an account with
    no hash cannot be identified, and matching on the empty string would silently merge every
    hash-less account in the household onto one row - both within a single consent (a second
    hash-less account would find the first, already-flushed one instead of getting its own
    row) and across unrelated connections (a hash-less account from a different bank would be
    repointed onto it, overwriting its IBAN and provider identity while keeping its history).
    """
    for account in provider_session.accounts:
        existing = None
        if account.identification_hash:
            existing = (
                (
                    await session.execute(
                        select(Account)
                        .where(
                            Account.household_id == household_id,
                            Account.kind == "bank",
                            Account.identification_hash == account.identification_hash,
                        )
                        # No unique constraint on (household_id, identification_hash), so a
                        # duplicate is possible; pick deterministically rather than whichever
                        # the planner happens to return first.
                        .order_by(Account.created_at)
                    )
                )
                .scalars()
                .first()
            )
        if existing is None:
            session.add(
                Account(
                    household_id=household_id,
                    kind="bank",
                    connection_id=connection.id,
                    provider_uid=account.uid,
                    # NULL, not "": the database should say "unknown", not "empty string",
                    # and NULL cannot collide with another NULL under any future index.
                    identification_hash=account.identification_hash or None,
                    iban=account.iban,
                    provider_name=account.name,
                    product=account.product,
                    display_name=account.name or account.product or "Account",
                    currency=account.currency,
                )
            )
            continue
        # A reconnect: keep the display name the household chose and all of its history,
        # and point it at the new consent.
        existing.connection_id = connection.id
        existing.provider_uid = account.uid
        existing.iban = account.iban
        existing.provider_name = account.name
        existing.product = account.product
        existing.last_sync_status = None
        existing.last_sync_error = None
    await session.flush()


async def _supersede(
    session: AsyncSession, connection_id: uuid.UUID, *, household_id: uuid.UUID
) -> None:
    """Retire the connection a reconnect replaced. Accounts have already moved off it.

    Guarded by household: `reconnects_id` names a connection the caller does not otherwise
    prove ownership of, so if it ever resolved to another household's row - a bug upstream, or
    a stale/tampered value - revoking someone else's bank connection would be the wrong
    failure mode. Do nothing instead of trusting the id alone.
    """
    old = await session.get(BankConnection, connection_id)
    if old is not None and old.household_id == household_id and old.status != "revoked":
        old.status = "revoked"
    await session.flush()


@dataclass(frozen=True)
class ConnectionRow:
    connection: BankConnection
    account_count: int


async def list_connections(session: AsyncSession, household_id: uuid.UUID) -> list[ConnectionRow]:
    connections = list(
        (
            await session.execute(
                select(BankConnection)
                .where(BankConnection.household_id == household_id)
                .order_by(BankConnection.created_at)
            )
        ).scalars()
    )
    count_rows = (
        await session.execute(
            select(Account.connection_id, func.count())
            .where(Account.connection_id.is_not(None), Account.archived_at.is_(None))
            .group_by(Account.connection_id)
        )
    ).all()
    counts: dict[uuid.UUID, int] = {cid: cnt for cid, cnt in count_rows if cid is not None}
    return [ConnectionRow(c, int(counts.get(c.id, 0))) for c in connections]


async def _get_connection(
    session: AsyncSession, connection_id: uuid.UUID, household_id: uuid.UUID
) -> BankConnection:
    """Fetch a connection, refusing one that belongs to another household.

    Scoped rather than fetched by id alone: these routes act on bank credentials, and a
    connection id is caller-supplied. The household is a singleton today, so this cannot
    currently reject anything — it is here so the guarantee does not depend on that.
    """
    connection = await session.get(BankConnection, connection_id)
    if connection is None or connection.household_id != household_id:
        raise NotFound("Connection not found")
    return connection


async def decrypt_session_id(
    session: AsyncSession, connection: BankConnection, keys: DataKeyProvider
) -> str:
    data_key = await keys.get(session)
    return crypto.decrypt(data_key, connection.session_id_encrypted, _SESSION_AAD).decode()


async def reconnect(
    session: AsyncSession,
    provider: BankProvider,
    *,
    connection_id: uuid.UUID,
    actor_id: uuid.UUID,
    public_url: str,
    household_id: uuid.UUID,
) -> str:
    """Start a fresh authorisation for the bank an existing connection points at.

    The new consent's callback rebinds this connection's accounts by identification hash and
    then retires this connection, so nothing is re-imported.
    """
    connection = await _get_connection(session, connection_id, household_id)
    return await start_authorization(
        session,
        provider,
        household_id=connection.household_id,
        actor_id=actor_id,
        aspsp_name=connection.aspsp_name,
        aspsp_country=connection.aspsp_country,
        psu_type=connection.psu_type,
        public_url=public_url,
        reconnects_id=connection.id,
    )


async def remove_connection(
    session: AsyncSession,
    provider: BankProvider,
    *,
    connection_id: uuid.UUID,
    actor_id: uuid.UUID,
    keys: DataKeyProvider,
    household_id: uuid.UUID,
) -> None:
    """Close the provider session and mark the connection revoked, keeping the accounts.

    A provider failure here is deliberately swallowed. The user asked to disconnect; leaving
    them unable to because the bank is down would be the worse outcome, and it is the local
    `revoked` status that stops the syncing either way. The failure is recorded on the row.
    """
    connection = await _get_connection(session, connection_id, household_id)
    try:
        session_id = await decrypt_session_id(session, connection, keys)
        await provider.delete_session(session_id)
    except ProviderError as exc:
        connection.last_error = str(exc)
    connection.status = "revoked"
    await audit(
        session,
        "banking.disconnected",
        actor_user_id=actor_id,
        target_type="bank_connection",
        target_id=str(connection.id),
        metadata={"aspsp": connection.aspsp_name},
    )
    await session.flush()


async def expire_due_connections(session: AsyncSession) -> int:
    """Flip active connections whose consent has run out. Returns how many changed.

    A consent can also be revoked at the bank without telling us; that surfaces as the first
    failing sync instead, which is why the account carries its own status too.
    """
    now = datetime.now(UTC)
    due = list(
        (
            await session.execute(
                select(BankConnection).where(
                    BankConnection.status == "active",
                    BankConnection.valid_until.is_not(None),
                    BankConnection.valid_until <= now,
                )
            )
        ).scalars()
    )
    for connection in due:
        connection.status = "expired"
    await session.flush()
    return len(due)
