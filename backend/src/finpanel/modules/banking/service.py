from __future__ import annotations

import contextlib
import hashlib
import secrets
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from typing import Any, cast

from sqlalchemy import CursorResult, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core import crypto
from finpanel.core.audit import record as audit
from finpanel.core.errors import BadRequest, Conflict, NotFound
from finpanel.core.registry import (
    account_archiving,
    account_deleting,
    account_dependents,
    account_owner_changing,
    external_sync,
)
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.banking.errors import check_confirm_name, provider_error_to_app_error
from finpanel.modules.banking.models import (
    CRYPTO_WALLET as CRYPTO_WALLET,
)
from finpanel.modules.banking.models import (
    DISPLAY_NAME_LENGTH,
    AccountBalance,
    BankAuthorization,
    BankConnection,
    BankTransaction,
)
from finpanel.modules.banking.models import (
    Account as Account,
)
from finpanel.modules.banking.models import (
    is_wallet as is_wallet,
)
from finpanel.modules.banking.provider import (
    AuthorizationRequest,
    BankProvider,
    ProviderBank,
    ProviderConsentError,
    ProviderError,
    ProviderSession,
)
from finpanel.modules.banking.schemas import (
    NEEDS_MONEY,
    WALLET_HOLDS_NO_MONEY,
    AccountOut,
    BalanceOut,
)
from finpanel.modules.household import service as household_service
from finpanel.modules.settings.service import DataKeyProvider, Reseal, SecretColumns

# Long enough for a bank's login and SCA, short enough that an abandoned attempt cannot be
# picked up later.
AUTHORIZATION_TTL_MINUTES = 10
# Enable Banking refuses a consent ending past the bank's maximum, by its own clock. Asking for
# the exact maximum left only the request's latency as slack: a host clock a second fast (a
# Docker VM after a laptop slept) failed every connection with WRONG_REQUEST_PARAMETERS.
CONSENT_MARGIN = timedelta(hours=1)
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
    # Always the bank's maximum, less the margin for clock drift. Every shorter consent costs
    # the household another trip through the bank's authentication and buys nothing they
    # could weigh, so it is not offered as a choice.
    valid_until = now + timedelta(days=bank.max_consent_days) - CONSENT_MARGIN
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
    redirect_url = callback_url(public_url)
    try:
        start = await provider.start_authorization(
            AuthorizationRequest(
                aspsp_name=bank.name,
                aspsp_country=bank.country,
                psu_type=psu_type,
                valid_until=valid_until,
                state=state,
                redirect_url=redirect_url,
            )
        )
    except ProviderError as exc:
        raise provider_error_to_app_error(exc, callback_url=redirect_url) from exc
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
    ip: str | None = None,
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
        ip=ip,
    )
    await session.flush()
    return connection


def _bank_given_name(name: str | None, product: str | None) -> str:
    """The name a connect gives an account: the bank's name for it, else its product."""
    return (name or product or "Account")[:DISPLAY_NAME_LENGTH]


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
                    display_name=_bank_given_name(account.name, account.product),
                    currency=account.currency,
                )
            )
            continue
        # A reconnect: keep all of its history and point it at the new consent. Its name
        # follows the bank's only while it is still the one the bank gave it; a name the
        # household chose (an alias) is kept. Choosing the bank's own name again counts as
        # following the bank, which is what "Use the bank's name" means.
        if existing.display_name == _bank_given_name(existing.provider_name, existing.product):
            existing.display_name = _bank_given_name(account.name, account.product)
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


async def _connection_accounts(
    session: AsyncSession, household_id: uuid.UUID, connection_id: uuid.UUID
) -> list[Account]:
    """Every account of a connection, archived ones included, oldest first."""
    return list(
        (
            await session.execute(
                select(Account)
                .where(Account.household_id == household_id, Account.connection_id == connection_id)
                .order_by(Account.created_at, Account.id)
            )
        ).scalars()
    )


@dataclass(frozen=True)
class ConnectionDeletion:
    connection: BankConnection
    accounts: list[Account]
    items: list[tuple[str, int]]


async def connection_deletion(
    session: AsyncSession, connection_id: uuid.UUID, household_id: uuid.UUID
) -> ConnectionDeletion:
    """What removing a connection with `delete_accounts` would delete, its accounts counted as
    one set: a transfer between two of them goes whole, so it is not "left to sort"."""
    connection = await _get_connection(session, connection_id, household_id)
    accounts = await _connection_accounts(session, household_id, connection.id)
    return ConnectionDeletion(
        connection, accounts, await _deletion_items(session, household_id, accounts)
    )


# Recorded on the connection when the session at the bank could not even be asked to close.
NOT_CLOSED_UNCONFIGURED = (
    "Disconnected here; the session at the bank was not closed because Enable Banking "
    "isn't set up. It ends when its consent expires."
)
NOT_CLOSED_KEY_UNUSABLE = (
    "Disconnected here; the session at the bank was not closed because Enable Banking's "
    "private key could not be used. It ends when its consent expires."
)
NOT_CLOSED_UNREADABLE = (
    "Disconnected here; the session at the bank was not closed because its stored id "
    "could not be read. It ends when its consent expires."
)


async def _close_remote_session(
    connection: BankConnection,
    provider: BankProvider | None,
    keys: DataKeyProvider,
    session: AsyncSession,
) -> None:
    """Best effort: why the session at the bank wasn't closed goes on `last_error`."""
    if provider is None:
        connection.last_error = NOT_CLOSED_UNCONFIGURED
        return
    try:
        session_id = await decrypt_session_id(session, connection, keys)
    except crypto.DecryptionError:
        connection.last_error = NOT_CLOSED_UNREADABLE
        return
    try:
        await provider.delete_session(session_id)
    except ProviderError as exc:
        connection.last_error = str(exc)
    except ValueError:
        # A stored key that cannot sign (bad PEM, wrong type) fails here, before any
        # request. Fixed text on purpose: the exception's text could echo key material.
        connection.last_error = NOT_CLOSED_KEY_UNUSABLE


async def remove_connection(
    session: AsyncSession,
    provider: BankProvider | None,
    *,
    connection_id: uuid.UUID,
    actor_id: uuid.UUID,
    keys: DataKeyProvider,
    household_id: uuid.UUID,
    delete_accounts: bool = False,
    confirm_name: str | None = None,
) -> None:
    """Close the provider session and mark the connection revoked.

    By default the accounts and their history stay (they stop syncing and can be deleted
    later). With `delete_accounts`, every account of this connection is deleted as
    `delete_account` would; `confirm_name` must then be the bank's name as shown.

    Closing the session at the bank is best effort, never a precondition. `provider` is None
    when Enable Banking isn't set up (say, the operator moved to another application); the
    bank being down, refusing, or the stored id being unreadable are swallowed the same way.
    The user asked to disconnect, and it is the local `revoked` status that stops the
    syncing either way. Why the session wasn't closed is recorded on the row (a message
    only, never a response body).
    """
    connection = await _get_connection(session, connection_id, household_id)
    deleted = 0
    if delete_accounts:
        check_confirm_name(confirm_name, connection.aspsp_name)
        for account in await _connection_accounts(session, household_id, connection.id):
            await _delete_account(session, actor_id, account)
            deleted += 1
    # Local work first: if a deletion fails, the request rolls back with the bank session
    # still open, rather than with the session gone and the connection still active here.
    await session.flush()
    # Already revoked (disconnected earlier with its accounts kept, deleted now): the session
    # at the bank was dealt with then. No network call, and that attempt's `last_error` stays.
    if connection.status != "revoked":
        await _close_remote_session(connection, provider, keys, session)
    connection.status = "revoked"
    await audit(
        session,
        "banking.disconnected",
        actor_user_id=actor_id,
        target_type="bank_connection",
        target_id=str(connection.id),
        metadata={"aspsp": connection.aspsp_name, "accounts_deleted": deleted},
    )
    await session.flush()


async def expire_due_connections(session: AsyncSession) -> int:
    """Flip active connections whose consent has run out. Returns how many changed.

    A consent can also be revoked at the bank without telling us; that surfaces as the first
    failing sync instead, which is why the account carries its own status too.

    Stamping `last_sync_status = "consent_expired"` on each connection's non-archived
    accounts here (not just the connection) is what keeps the UI honest: an expired
    connection is excluded from `due_accounts`, so nothing would otherwise ever touch that
    field again, and the accounts would read as healthy ("ok") for ever.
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
        await session.execute(
            update(Account)
            .where(
                Account.connection_id == connection.id,
                Account.archived_at.is_(None),
            )
            .values(last_sync_status="consent_expired")
        )
    await session.flush()
    return len(due)


# What `update_account`'s `**fields` is allowed to touch. Explicit rather than inferred from
# `AccountPatch`: the function is safe today only because that schema happens not to expose
# `kind`, `currency`, `connection_id` or `provider_uid` — this makes that a property of the
# function itself, not an accident of its one call site.
_PATCHABLE = frozenset({"display_name", "in_expenses", "sync_interval_hours", "history_days"})


@dataclass(frozen=True)
class AccountRow:
    account: Account
    balance: AccountBalance | None
    transaction_count: int
    connection: BankConnection | None
    # For an account another module syncs (Kraken's): its link's status (`external_sync`).
    external_status: str | None = None
    # ... and when a sync of it that failed is tried again on its own, if one is.
    retry_at: datetime | None = None


async def _latest_balances(
    session: AsyncSession, account_ids: list[uuid.UUID]
) -> dict[uuid.UUID, AccountBalance]:
    """The newest snapshot per account.

    DISTINCT ON is the one place PostgreSQL beats a portable query badly enough to be worth
    it: the alternative is a correlated subquery per account or a window function over the
    whole table, and this reads as what it is.

    `id.desc()` is a secondary sort, not an accident: rows written in the same millisecond
    (a sync recording several distinct balance types back to back) would otherwise order
    arbitrarily under `captured_at` alone. Ids are UUID v7 and therefore time-ordered, so this
    gives a stable "last written wins" instead of whichever row Postgres happens to return
    first.
    """
    if not account_ids:
        return {}
    rows = (
        await session.execute(
            select(AccountBalance)
            .where(AccountBalance.account_id.in_(account_ids))
            .distinct(AccountBalance.account_id)
            .order_by(
                AccountBalance.account_id,
                AccountBalance.captured_at.desc(),
                AccountBalance.id.desc(),
            )
        )
    ).scalars()
    return {row.account_id: row for row in rows}


async def list_accounts(
    session: AsyncSession, household_id: uuid.UUID, *, include_archived: bool = False
) -> list[AccountRow]:
    query = select(Account).where(Account.household_id == household_id)
    if not include_archived:
        query = query.where(Account.archived_at.is_(None))
    accounts = list((await session.execute(query.order_by(Account.created_at))).scalars())
    ids = [a.id for a in accounts]
    balances = await _latest_balances(session, ids)
    counts: dict[uuid.UUID, int] = {}
    if ids:
        count_rows = await session.execute(
            select(BankTransaction.account_id, func.count())
            .where(BankTransaction.account_id.in_(ids))
            .group_by(BankTransaction.account_id)
        )
        counts = {account_id: count for account_id, count in count_rows.all()}
    connection_ids = {a.connection_id for a in accounts if a.connection_id is not None}
    connections = (
        {
            c.id: c
            for c in (
                await session.execute(
                    select(BankConnection).where(BankConnection.id.in_(connection_ids))
                )
            ).scalars()
        }
        if connection_ids
        else {}
    )
    exchanges = [a.id for a in accounts if a.kind == "exchange"]
    external = await external_sync.connection_statuses(session, exchanges)
    retries = await external_sync.retry_times(session, exchanges)
    return [
        AccountRow(
            account=a,
            balance=balances.get(a.id),
            transaction_count=int(counts.get(a.id, 0)),
            connection=connections.get(a.connection_id) if a.connection_id else None,
            external_status=external.get(a.id),
            retry_at=retries.get(a.id),
        )
        for a in accounts
    ]


def balance_out(row: AccountBalance | None) -> BalanceOut | None:
    if row is None:
        return None
    return BalanceOut(
        amount=row.amount,
        currency=row.currency,
        balance_type=row.balance_type,
        reference_date=row.reference_date,
        source=row.source,
        captured_at=row.captured_at,
    )


def account_view(row: AccountRow) -> AccountOut:
    """An account as the API shows it."""
    a = row.account
    return AccountOut(
        id=a.id,
        kind=a.kind,
        connection_id=a.connection_id,
        aspsp_name=row.connection.aspsp_name if row.connection else None,
        # A bank's consent; for an account another module syncs (Kraken), its key's status.
        connection_status=row.connection.status if row.connection else row.external_status,
        display_name=a.display_name,
        provider_name=a.provider_name,
        product=a.product,
        # Only the tail: enough to tell two "Current account" rows apart, and nothing more.
        iban_tail=a.iban[-4:] if a.iban else None,
        currency=a.currency,
        manual_kind=a.manual_kind,
        in_expenses=a.in_expenses,
        tracker_id=a.tracker_id,
        owner_child_id=a.owner_child_id,
        sync_interval_hours=a.sync_interval_hours,
        history_days=a.history_days,
        last_synced_at=a.last_synced_at,
        last_sync_status=a.last_sync_status,
        last_sync_error=a.last_sync_error,
        sync_retry_at=row.retry_at,
        archived_at=a.archived_at,
        transaction_count=row.transaction_count,
        balance=balance_out(row.balance),
    )


async def account_out(
    session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
) -> AccountOut:
    """One account through the list projection, so a mutation answers with the same shape a
    GET does: for another module's route too (Kraken's connect)."""
    for row in await list_accounts(session, household_id, include_archived=True):
        if row.account.id == account_id:
            return account_view(row)
    raise NotFound("Account not found")


@dataclass(frozen=True)
class BalanceAsOf:
    account_id: uuid.UUID
    amount: Decimal
    currency: str
    captured_at: datetime


async def account_names(session: AsyncSession, household_id: uuid.UUID) -> dict[uuid.UUID, str]:
    """Every account's current name, archived ones included, by id."""
    rows = await session.execute(
        select(Account.id, Account.display_name).where(Account.household_id == household_id)
    )
    return {account_id: name for account_id, name in rows.tuples()}


async def account_owners(
    session: AsyncSession, household_id: uuid.UUID
) -> dict[uuid.UUID, uuid.UUID | None]:
    """Every account's owner by id, archived ones included: the child it belongs to, or None
    for the household's own."""
    rows = await session.execute(
        select(Account.id, Account.owner_child_id).where(Account.household_id == household_id)
    )
    return {account_id: owner for account_id, owner in rows.tuples()}


async def balances_as_of(
    session: AsyncSession, household_id: uuid.UUID, day: date, *, household_only: bool = False
) -> list[BalanceAsOf]:
    """Each account's newest snapshot captured on or before `day` (UTC), for a month close.
    Every account counts; one archived after that day too: it held money then.
    `household_only` drops a child's accounts (net worth is the household's own)."""
    end = datetime.combine(day + timedelta(days=1), time.min, tzinfo=UTC)
    counted = select(Account.id).where(
        Account.household_id == household_id,
        or_(Account.archived_at.is_(None), Account.archived_at >= end),
    )
    if household_only:
        counted = counted.where(Account.owner_child_id.is_(None))
    rows = (
        await session.execute(
            select(AccountBalance)
            .where(AccountBalance.account_id.in_(counted), AccountBalance.captured_at < end)
            .distinct(AccountBalance.account_id)
            .order_by(
                AccountBalance.account_id,
                AccountBalance.captured_at.desc(),
                AccountBalance.id.desc(),
            )
        )
    ).scalars()
    return [BalanceAsOf(r.account_id, r.amount, r.currency, r.captured_at) for r in rows]


@dataclass(frozen=True)
class CurrentBalance:
    account_id: uuid.UUID
    name: str
    amount: Decimal
    currency: str


async def household_balances_now(
    session: AsyncSession, household_id: uuid.UUID
) -> list[CurrentBalance]:
    """The newest balance of each live account of the household's own (no child's, none
    archived) that has one: the set Home's Cash available counts."""
    accounts = list(
        (
            await session.execute(
                select(Account)
                .where(
                    Account.household_id == household_id,
                    Account.owner_child_id.is_(None),
                    Account.archived_at.is_(None),
                )
                .order_by(Account.created_at)
            )
        ).scalars()
    )
    balances = await _latest_balances(session, [a.id for a in accounts])
    return [
        CurrentBalance(a.id, a.display_name, balances[a.id].amount, balances[a.id].currency)
        for a in accounts
        if a.id in balances
    ]


async def household_account_ids(session: AsyncSession, household_id: uuid.UUID) -> set[uuid.UUID]:
    """Every account of the household's own, archived ones included: an archived account's
    old balances still belong to the months it held money."""
    rows = await session.execute(
        select(Account.id).where(
            Account.household_id == household_id, Account.owner_child_id.is_(None)
        )
    )
    return set(rows.scalars())


async def first_balance_day(session: AsyncSession, household_id: uuid.UUID) -> date | None:
    """The UTC day of the household's earliest balance snapshot, or None when it has none."""
    first = await session.scalar(
        select(func.min(AccountBalance.captured_at))
        .join(Account, Account.id == AccountBalance.account_id)
        .where(Account.household_id == household_id, Account.owner_child_id.is_(None))
    )
    return None if first is None else first.astimezone(UTC).date()


async def get_account(
    session: AsyncSession, account_id: uuid.UUID, household_id: uuid.UUID
) -> Account:
    """Fetch an account, refusing one that belongs to another household.

    Scoped rather than fetched by id alone: an account id is caller-supplied, and these
    routes mutate financial records. The same NotFound is raised for "no such account" and
    "not yours", so the endpoint cannot be used to probe which ids exist.
    """
    account = await session.get(Account, account_id)
    if account is None or account.household_id != household_id:
        raise NotFound("Account not found")
    return account


async def record_balance(
    session: AsyncSession,
    account: Account,
    *,
    amount: Decimal,
    currency: str,
    balance_type: str,
    reference_date: date | None,
    source: str,
) -> AccountBalance | None:
    """Append a snapshot, unless the newest one of this type already says the same thing.

    An account polled four times a day that has not moved must not add four rows a day; the
    history is only interesting where it changes.
    """
    latest = (
        (
            await session.execute(
                select(AccountBalance)
                .where(
                    AccountBalance.account_id == account.id,
                    AccountBalance.balance_type == balance_type,
                )
                .order_by(AccountBalance.captured_at.desc())
                .limit(1)
            )
        )
        .scalars()
        .first()
    )
    if latest is not None and latest.amount == amount and latest.reference_date == reference_date:
        return None
    row = AccountBalance(
        account_id=account.id,
        amount=amount,
        currency=currency,
        balance_type=balance_type,
        reference_date=reference_date,
        source=source,
        captured_at=datetime.now(UTC),
    )
    session.add(row)
    await session.flush()
    # Reload so `amount` reflects the column's fixed scale (Numeric(18,4)), not whatever
    # precision the caller happened to pass in — callers compare this value verbatim.
    await session.refresh(row)
    return row


async def create_manual_account(
    session: AsyncSession,
    *,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    display_name: str,
    manual_kind: str,
    currency: str | None = None,
    amount: Decimal | None = None,
) -> Account:
    """A manual account with its opening balance. A crypto wallet takes neither currency nor
    amount: it holds coins, never money, so it is stored in the household's base currency (so
    the column is never empty), out of Expenses, and with no balance row at all."""
    wallet = manual_kind == CRYPTO_WALLET
    if wallet:
        if currency is not None or amount is not None:
            raise BadRequest(WALLET_HOLDS_NO_MONEY)
        currency = (await household_service.require_household(session)).base_currency
    elif currency is None or amount is None:
        raise BadRequest(NEEDS_MONEY)
    account = Account(
        household_id=household_id,
        kind="manual",
        display_name=display_name.strip(),
        manual_kind=manual_kind,
        currency=currency.upper(),
    )
    if wallet:
        account.in_expenses = False
    session.add(account)
    await session.flush()
    if amount is not None:
        await record_balance(
            session,
            account,
            amount=amount,
            currency=currency.upper(),
            balance_type="manual",
            reference_date=None,
            source="manual",
        )
    await audit(
        session,
        "account.created",
        actor_user_id=actor_id,
        target_type="account",
        target_id=str(account.id),
        metadata={"kind": "manual", "manual_kind": manual_kind},
    )
    await session.flush()
    return account


async def create_exchange_account(
    session: AsyncSession,
    *,
    household_id: uuid.UUID,
    actor_id: uuid.UUID | None,
    display_name: str,
    currency: str,
) -> Account:
    """An account at Kraken: its cash is the provider balance its sync records
    (`record_provider_balance`), never set by hand, and its holdings are investments'. It has
    no bank connection, no manual kind and no transactions, so it never shows in Expenses
    (Ruling 112)."""
    account = Account(
        household_id=household_id,
        kind="exchange",
        display_name=display_name.strip(),
        provider_name="Kraken",
        currency=currency.upper(),
        in_expenses=False,
    )
    session.add(account)
    await session.flush()
    await audit(
        session,
        "account.created",
        actor_user_id=actor_id,
        target_type="account",
        target_id=str(account.id),
        metadata={"kind": "exchange", "provider": "Kraken"},
    )
    await session.flush()
    return account


async def find_account(session: AsyncSession, account_id: uuid.UUID) -> Account | None:
    """An account by id alone, for a job that was queued with nothing else (Kraken's sync);
    None when it is gone. A route uses `get_account`, which checks the household."""
    return await session.get(Account, account_id, populate_existing=True)


async def record_sync_result(
    session: AsyncSession,
    account_id: uuid.UUID,
    *,
    status: str | None,
    error: str | None,
    synced_at: datetime | None,
) -> None:
    """Record how an account synced from somewhere other than a bank went, as bank sync records
    its own (`last_sync_status`: ok | rate_limited | credentials | error): `synced_at` None
    leaves `last_synced_at` where it was, so a failure never claims the figures are current.
    An account deleted meanwhile records nothing."""
    values: dict[str, Any] = {"last_sync_status": status, "last_sync_error": error}
    if synced_at is not None:
        values["last_synced_at"] = synced_at
    await session.execute(
        update(Account)
        .where(Account.id == account_id)
        .values(**values)
        .execution_options(synchronize_session="fetch")
    )


async def record_provider_balance(
    session: AsyncSession,
    account_id: uuid.UUID,
    household_id: uuid.UUID,
    amount: Decimal,
    *,
    partial: bool = False,
) -> AccountBalance | None:
    """The balance an exchange account's provider reports, in the account's currency: a
    snapshot when it changed (`record_balance`). Only an exchange account's: a bank's comes
    from its own sync, and a manual one's is set by hand. A `partial` figure (some of the cash
    couldn't be counted) never replaces one already there: it would read as money gone, on Home
    and in a month close's snapshot (Ruling 116 M1). None when nothing was written."""
    account = await get_account(session, account_id, household_id)
    if account.kind != "exchange":
        raise Conflict("Only an exchange account's balance comes from its exchange")
    if partial and await _latest_balances(session, [account.id]):
        return None
    return await record_balance(
        session,
        account,
        amount=amount,
        currency=account.currency,
        balance_type="provider",
        reference_date=None,
        source="provider",
    )


async def update_account(
    session: AsyncSession,
    actor_id: uuid.UUID,
    account_id: uuid.UUID,
    household_id: uuid.UUID,
    **fields: object,
) -> Account:
    account = await get_account(session, account_id, household_id)
    for key, value in fields.items():
        if value is None:
            continue
        if key not in _PATCHABLE:
            raise BadRequest(f"Cannot patch field: {key}")
        if key == "in_expenses" and value and account.kind == "exchange":
            raise Conflict(exchange_expenses_refusal(account))
        if key == "in_expenses" and value and is_wallet(account):
            raise Conflict(WALLET_EXPENSES)
        if key == "in_expenses" and value and account.tracker_id is not None:
            raise Conflict(TRACKER_EXPENSES)
        setattr(account, key, value.strip() if isinstance(value, str) else value)
    await audit(
        session,
        "account.updated",
        actor_user_id=actor_id,
        target_type="account",
        target_id=str(account.id),
        metadata={"fields": sorted(k for k, v in fields.items() if v is not None)},
    )
    await session.flush()
    return account


CHILDREN_OFF = "Turn children's savings on first, in Admin"


async def set_owner(
    session: AsyncSession,
    actor_id: uuid.UUID,
    account_id: uuid.UUID,
    household_id: uuid.UUID,
    owner_child_id: uuid.UUID | None,
    *,
    children_on: bool,
) -> Account:
    """Put the account in a child's name, or back in the household's (None). A child must be
    the household's, and only while children's savings is on (`children_on`); giving it back
    is always allowed. The modules that read ownership check and follow the change first
    (`account_owner_changing`)."""
    account = await get_account(session, account_id, household_id)
    if owner_child_id == account.owner_child_id:
        return account
    if owner_child_id is not None:
        if not children_on:
            raise Conflict(CHILDREN_OFF)
        await household_service.get_child(session, household_id, owner_child_id)
    await account_owner_changing.run(session, household_id, account.id, owner_child_id)
    account.owner_child_id = owner_child_id
    await audit(
        session,
        "account.owner_changed",
        actor_user_id=actor_id,
        target_type="account",
        target_id=str(account.id),
        metadata={"owner_child_id": None if owner_child_id is None else str(owner_child_id)},
    )
    await session.flush()
    return account


async def child_counts(
    session: AsyncSession, household_id: uuid.UUID, child_id: uuid.UUID
) -> list[tuple[str, int]]:
    """The accounts in a child's name, archived ones included (`child_dependents`)."""
    count = (
        await session.execute(
            select(func.count()).where(
                Account.household_id == household_id, Account.owner_child_id == child_id
            )
        )
    ).scalar_one()
    return [("accounts", int(count))]


async def set_in_expenses(session: AsyncSession, account: Account, shown: bool) -> None:
    """Show the account's entries in Expenses, or leave them out.

    The monthly plan calls this when an account's role changes. Balances, sync, dedupe,
    transfer pairing, rules and the plan's matching never look at the flag. An exchange
    account stays out: it has no entries (Ruling 112); so does a crypto wallet, and so does
    a tracker's own account (it leaves only when its tracker lets it go: `set_tracker`).
    """
    account.in_expenses = (
        shown
        and account.kind != "exchange"
        and not is_wallet(account)
        and account.tracker_id is None
    )
    await session.flush()


TRACKER_EXPENSES = "This account belongs to a tracker: change it in Admin → Trackers"


async def set_tracker(
    session: AsyncSession, account: Account, tracker_id: uuid.UUID | None
) -> None:
    """Make the account a tracker's own (or free it with None). The trackers module decides
    when; the caller clears what must be cleared and sets `in_expenses` itself."""
    account.tracker_id = tracker_id
    await session.flush()


async def eligible_for_tracker(
    session: AsyncSession, household_id: uuid.UUID, tracker_id: uuid.UUID
) -> list[Account]:
    """The accounts a tracker may own: bank or manual, not broker/exchange cash or a wallet,
    the household's own, not archived, and not another tracker's."""
    q = (
        select(Account)
        .where(
            Account.household_id == household_id,
            Account.kind.in_(("bank", "manual")),
            or_(
                Account.manual_kind.is_(None),
                Account.manual_kind.not_in(("broker_cash", "exchange_cash", CRYPTO_WALLET)),
            ),
            Account.owner_child_id.is_(None),
            Account.archived_at.is_(None),
            or_(Account.tracker_id.is_(None), Account.tracker_id == tracker_id),
        )
        .order_by(Account.created_at)
    )
    return list((await session.execute(q)).scalars())


async def set_manual_balance(
    session: AsyncSession,
    actor_id: uuid.UUID | None,
    account_id: uuid.UUID,
    household_id: uuid.UUID,
    amount: Decimal,
    *,
    reason: str | None = None,
) -> AccountBalance:
    account = await get_account(session, account_id, household_id)
    if account.kind == "exchange":
        raise Conflict(exchange_cash_refusal(account))
    if is_wallet(account):
        raise Conflict(WALLET_CASH)
    if account.kind != "manual":
        raise Conflict("Only a manual account's balance can be set by hand")
    row = await record_balance(
        session,
        account,
        amount=amount,
        currency=account.currency,
        balance_type="manual",
        reference_date=None,
        source="manual",
    )
    if row is None:
        # Unchanged: report the snapshot that already stands rather than inventing one.
        # Scoped to balance_type == "manual" for the same reason record_balance's own dedup
        # check is: a manual account only ever carries manual snapshots today, but the
        # fallback should not silently depend on that.
        row = (
            (
                await session.execute(
                    select(AccountBalance)
                    .where(
                        AccountBalance.account_id == account.id,
                        AccountBalance.balance_type == "manual",
                    )
                    .order_by(AccountBalance.captured_at.desc())
                    .limit(1)
                )
            )
            .scalars()
            .one()
        )
    await audit(
        session,
        "account.balance_set",
        actor_user_id=actor_id,
        target_type="account",
        target_id=str(account.id),
        metadata={"reason": reason} if reason is not None else {},
    )
    await session.flush()
    return row


# A crypto wallet holds coins, never money (`is_wallet`): what each path that would give it
# money or entries answers.
WALLET_CASH = "A crypto wallet holds coins, not money: record them on Investments"
WALLET_EXPENSES = "A crypto wallet has no entries for Expenses"


def exchange_cash_refusal(account: Account) -> str:
    """Why an exchange account's cash is never set by hand: its exchange reports it."""
    name = account.provider_name or "The exchange"
    return f"{name}'s cash comes from {name}"


def exchange_entries_refusal(account: Account) -> str:
    """Why no entry is added by hand to an exchange account (Ruling 112)."""
    name = account.provider_name or "The exchange"
    return f"{name}'s entries come from {name}"


def exchange_expenses_refusal(account: Account) -> str:
    """Why an exchange account never shows in Expenses (Ruling 112): it has no entries."""
    name = account.provider_name or "The exchange"
    return f"{name}'s account has no entries for Expenses"


# A balance is stored as Numeric(18, 4): under 1e14 either way.
MAX_BALANCE = Decimal("1e14")


async def manual_balance(session: AsyncSession, account_id: uuid.UUID) -> Decimal:
    """A manual account's latest balance; none recorded counts as 0."""
    latest = (
        await session.execute(
            select(AccountBalance.amount)
            .where(AccountBalance.account_id == account_id, AccountBalance.balance_type == "manual")
            .order_by(AccountBalance.captured_at.desc(), AccountBalance.id.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    return latest if latest is not None else Decimal(0)


def manual_balance_after(before: Decimal, delta: Decimal) -> Decimal:
    """The balance once `delta` moves it, refused when either is too large to store."""
    balance = before + delta
    if abs(delta) >= MAX_BALANCE or abs(balance) >= MAX_BALANCE:
        raise BadRequest("That is more money than an account can hold")
    return balance


async def adjust_manual_balance(
    session: AsyncSession,
    actor_id: uuid.UUID | None,
    account_id: uuid.UUID,
    household_id: uuid.UUID,
    delta: Decimal,
    *,
    reason: str,
) -> AccountBalance:
    """Move a manual account's balance by `delta` from its latest snapshot (none counts as 0).

    For what another module moves on its own (a buy paid from broker cash, a transfer the
    plan's checklist matched): `reason` names it in the audit log; no actor is the system.
    The account row is locked first, so two moves at once add up instead of one overwriting
    the other. An archived account's balance stays as it was archived.
    """
    account = await get_account(session, account_id, household_id)
    if is_wallet(account):
        raise Conflict(WALLET_CASH)
    if account.archived_at is not None:
        raise Conflict("The account is archived: restore it to update its balance")
    await session.execute(select(Account.id).where(Account.id == account.id).with_for_update())
    balance = manual_balance_after(await manual_balance(session, account.id), delta)
    return await set_manual_balance(
        session, actor_id, account_id, household_id, balance, reason=reason
    )


async def archive_account(
    session: AsyncSession, actor_id: uuid.UUID, account_id: uuid.UUID, household_id: uuid.UUID
) -> None:
    """Archive the account: kept with its history, synced no more, restored on request.

    The modules' own work first (`account_archiving`: investments forgets a Kraken key),
    before the row is locked, so each takes its locks in its writers' order; a hook that
    raises fails the archive."""
    account = await get_account(session, account_id, household_id)
    await account_archiving.run(session, household_id, account.id, actor_id)
    await lock_account_row(session, account.id)
    account.archived_at = datetime.now(UTC)
    await audit(
        session,
        "account.archived",
        actor_user_id=actor_id,
        target_type="account",
        target_id=str(account.id),
        metadata={},
    )
    await session.flush()


async def restore_account(
    session: AsyncSession, actor_id: uuid.UUID, account_id: uuid.UUID, household_id: uuid.UUID
) -> Account:
    account = await get_account(session, account_id, household_id)
    account.archived_at = None
    await audit(
        session,
        "account.restored",
        actor_user_id=actor_id,
        target_type="account",
        target_id=str(account.id),
        metadata={},
    )
    await session.flush()
    return account


@dataclass(frozen=True)
class AccountDeletion:
    account: Account
    # (key, count) for everything that goes with the account, zero counts included.
    items: list[tuple[str, int]]


async def _deletion_items(
    session: AsyncSession, household_id: uuid.UUID, accounts: list[Account]
) -> list[tuple[str, int]]:
    """What deleting `accounts` together removes. Banking's counts treat them as one set;
    the modules' counts (per account, never shared) are summed key by key."""
    ids = [a.id for a in accounts]
    transactions, paired = await tx.account_counts(session, household_id, ids)
    balances = (
        (
            await session.execute(select(func.count()).where(AccountBalance.account_id.in_(ids)))
        ).scalar_one()
        if ids
        else 0
    )
    modules: dict[str, int] = {}
    for account in accounts:
        for key, n in await account_dependents.counts(session, household_id, account.id):
            modules[key] = modules.get(key, 0) + n
    if not accounts:
        # Still every key, so the page never has to guess which ones exist: counted for an
        # id no account has, every module answers its keys with zero.
        modules = dict(await account_dependents.counts(session, household_id, uuid.UUID(int=0)))
    return [
        ("transactions", transactions),
        ("balances", int(balances)),
        # Entries in OTHER accounts paired with one of these: they become unsorted.
        ("paired_transfers", paired),
        *modules.items(),
    ]


async def account_deletion(
    session: AsyncSession, account_id: uuid.UUID, household_id: uuid.UUID
) -> AccountDeletion:
    """What deleting this account would remove, for the confirmation dialog."""
    account = await get_account(session, account_id, household_id)
    return AccountDeletion(account, await _deletion_items(session, household_id, [account]))


async def lock_account_row(session: AsyncSession, account_id: uuid.UUID) -> None:
    """The account's row, locked until the transaction ends: for a module writing rows that
    hang off the account, taken before them in the order a deletion takes them."""
    await session.execute(select(Account.id).where(Account.id == account_id).with_for_update())


async def _delete_account(session: AsyncSession, actor_id: uuid.UUID, account: Account) -> None:
    # Locked first: a sync storing rows for this account now would otherwise slip entries
    # (and pairs) in between the release below and the cascade.
    await session.execute(select(Account.id).where(Account.id == account.id).with_for_update())
    items = await _deletion_items(session, account.household_id, [account])
    # The modules' own work while their rows are still there (investments queues the
    # recompute of its snapshots from the account's first entry).
    await account_deleting.run(session, account.household_id, account.id)
    # Peers first, so the far side of a transfer is released rather than left pointing at
    # nothing; the rest (balances, plan role, checklist lines, closed-month rows, holdings and
    # their entries) cascades.
    await tx.delete_for_account(session, account.household_id, account.id)
    await session.delete(account)
    await audit(
        session,
        "account.deleted",
        actor_user_id=actor_id,
        target_type="account",
        target_id=str(account.id),
        # Ids and counts only: the account's name stays out of the log.
        metadata={
            "kind": account.kind,
            "connection_id": str(account.connection_id) if account.connection_id else None,
            # Under one key, so a module's count can never overwrite a fixed member.
            "impact": dict(items),
        },
    )
    await session.flush()


async def delete_account(
    session: AsyncSession,
    actor_id: uuid.UUID,
    account_id: uuid.UUID,
    household_id: uuid.UUID,
    *,
    confirm_name: str | None,
) -> None:
    """Delete an account (manual or bank, active or archived) and everything tied to it.

    `confirm_name` must be the account's display name (trimmed, any case): the server checks
    it, so a request that never showed the person what it deletes cannot delete anything.
    """
    account = await get_account(session, account_id, household_id)
    check_confirm_name(confirm_name, account.display_name)
    await _delete_account(session, actor_id, account)


async def _connection_status(session: AsyncSession, account: Account) -> str | None:
    if account.connection_id is None:
        return None
    connection = await session.get(BankConnection, account.connection_id)
    return connection.status if connection is not None else "revoked"


async def is_connected(session: AsyncSession, account: Account) -> bool:
    """Whether a bank account sits behind an active connection (the sweep's own test)."""
    return await _connection_status(session, account) == "active"


@dataclass(frozen=True)
class SyncAllTargets:
    """What Sync all would do: the accounts to sync now, and the ones that wait, with why."""

    accounts: list[Account]
    # (account, "rate_limited" | "reconnect")
    skipped: list[tuple[Account, str]]


async def lock_sync_all(session: AsyncSession, household_id: uuid.UUID) -> None:
    """Holds the household's Sync all lock until the transaction ends, so looking for runs
    already queued and queueing new ones happen as one step for each request."""
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtext(f"banking.sync_all:{household_id}")))
    )


# The bank sync job (`banking.jobs`, which imports this module).
SYNC_JOB = "banking.sync_accounts"
NOT_SYNCABLE = "This account doesn't sync."
# An account another module syncs whose key its provider refused (Kraken's): the fix is there.
REPLACE_KEY = "{provider} refused this account's key: replace it on Integrations first."


async def sync_one_target(
    session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
) -> tuple[str, Account]:
    """The one account a row's Sync asks about, under Sync all's rules, and the job that syncs
    it: a bank account through bank sync, an account another module syncs (Kraken's) through
    that module's job (`external_sync`).

    Anything Sync all would leave out is refused with a 409 naming why, so the row can say
    so: `reconnect` (its bank's consent ended; the bank's card holds Reconnect),
    `rate_limited` (the bank limited it; the next automatic sync retries), `replace_key` (the
    exchange refused its key; Integrations replaces it) and `not_syncable` (manual, archived
    or disconnected: nothing syncs it). An exchange's limit passes in minutes, so it is never
    `rate_limited`. Another household's account is a 404, like everywhere else.
    """
    account = await get_account(session, account_id, household_id)
    if account.kind == "exchange":
        job_name, reason = await external_sync.target(session, household_id, account.id)
        if job_name is not None:
            return job_name, account
        if reason == "replace_key":
            raise Conflict(
                REPLACE_KEY.format(provider=account.provider_name or "The exchange"),
                extra={"reason": "replace_key"},
            )
        raise Conflict(NOT_SYNCABLE, extra={"reason": "not_syncable"})
    connection_status = (
        await session.scalar(
            select(BankConnection.status).where(BankConnection.id == account.connection_id)
        )
        if account.connection_id is not None
        else None
    )
    if (
        account.kind != "bank"
        or account.archived_at is not None
        or connection_status in (None, "revoked")
    ):
        raise Conflict(NOT_SYNCABLE, extra={"reason": "not_syncable"})
    if connection_status != "active":
        raise Conflict(
            "Its bank's consent has ended: reconnect the bank first.",
            extra={"reason": "reconnect"},
        )
    if account.last_sync_status == "rate_limited":
        raise Conflict(
            "The bank is limiting requests for this account: the next automatic sync tries again.",
            extra={"reason": "rate_limited"},
        )
    return SYNC_JOB, account


async def sync_all_targets(session: AsyncSession, household_id: uuid.UUID) -> SyncAllTargets:
    """The household's bank accounts that Sync all asks the bank about, oldest first.

    Manual and archived accounts have nothing to sync, and a disconnected bank's accounts are
    synced by nobody: none of them is mentioned. An account behind an expired or failed
    consent waits for a reconnect, and one the bank last rate-limited waits for the next
    automatic sync (asking again now only prolongs the limit); both are named, with why.
    """
    rows = (
        await session.execute(
            select(Account, BankConnection.status)
            .join(BankConnection, Account.connection_id == BankConnection.id)
            .where(
                Account.household_id == household_id,
                Account.kind == "bank",
                Account.archived_at.is_(None),
                BankConnection.status != "revoked",
            )
            .order_by(Account.created_at, Account.id)
        )
    ).tuples()
    accounts: list[Account] = []
    skipped: list[tuple[Account, str]] = []
    for account, status in rows:
        if status != "active":
            skipped.append((account, "reconnect"))
        elif account.last_sync_status == "rate_limited":
            skipped.append((account, "rate_limited"))
        else:
            accounts.append(account)
    return SyncAllTargets(accounts, skipped)


async def tracker_accounts(
    session: AsyncSession, household_id: uuid.UUID
) -> dict[uuid.UUID, uuid.UUID]:
    """Every account that belongs to a tracker (archived too), keyed to its tracker."""
    rows = await session.execute(
        select(Account.id, Account.tracker_id).where(
            Account.household_id == household_id, Account.tracker_id.is_not(None)
        )
    )
    return {aid: tid for aid, tid in rows.all() if tid is not None}


async def _reseal_sessions(session: AsyncSession, reseal: Reseal) -> None:
    """A master-key rotation's step (`settings.service.rotate_master_key`): every bank
    session id sealed again under the new data key."""
    for connection in (await session.execute(select(BankConnection).with_for_update())).scalars():
        connection.session_id_encrypted = reseal(connection.session_id_encrypted, _SESSION_AAD)


SECRET_COLUMNS = SecretColumns(
    columns=("bank_connection.session_id_encrypted",), reseal=_reseal_sessions
)
