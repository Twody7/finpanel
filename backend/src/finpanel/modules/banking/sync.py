"""Syncing one account: balances, then a window of transactions, then reconciliation.

Every failure here is scoped to one account, not just the provider's own error types. A run
walks many accounts across several banks, and one bank being down, rate limiting us, having had
its consent revoked, or hitting an unexpected error of any other kind (a dedupe-constraint race,
a dropped connection) must not stop the others from updating.
"""

from __future__ import annotations

import hashlib
import logging
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any, cast

from sqlalchemy import CursorResult, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.exc import ObjectDeletedError, StaleDataError

from finpanel.core.registry import SyncHookContext, sync_floors, sync_hooks
from finpanel.modules.banking import service
from finpanel.modules.banking.models import Account, BankConnection, BankTransaction
from finpanel.modules.banking.provider import (
    BankProvider,
    ProviderAuthError,
    ProviderConsentError,
    ProviderError,
    ProviderRateLimited,
    ProviderTransaction,
)

log = logging.getLogger("finpanel.banking")

# Late bookings and value-date corrections land days after the fact, so every run re-reads a
# week behind the last successful one rather than trusting it to be final.
OVERLAP_DAYS = 7
# A stop so a provider that keeps handing back a continuation key cannot spin for ever.
MAX_PAGES = 50


@dataclass
class SyncResult:
    account_id: str
    status: str
    created: int = 0
    updated: int = 0
    removed: int = 0
    balances: int = 0
    error: str | None = None


async def due_accounts(session: AsyncSession, *, now: datetime | None = None) -> list[Account]:
    """Bank accounts whose own interval has elapsed, behind a live consent."""
    moment = now or datetime.now(UTC)
    rows = (
        await session.execute(
            select(Account)
            .join(BankConnection, Account.connection_id == BankConnection.id)
            .where(
                Account.kind == "bank",
                Account.archived_at.is_(None),
                BankConnection.status == "active",
            )
            .order_by(Account.created_at)
        )
    ).scalars()
    return [
        account
        for account in rows
        if account.last_synced_at is None
        or account.last_synced_at <= moment - timedelta(hours=account.sync_interval_hours)
    ]


def sync_window(account: Account, *, today: date) -> tuple[date, date]:
    """The date range to ask the bank for.

    The later of the configured history depth and a week behind the last successful sync: deep
    enough to backfill on the first run, shallow enough afterwards that a routine poll is not
    a full re-download, and overlapping enough to catch entries that book late.
    """
    earliest = today - timedelta(days=account.history_days)
    if account.last_synced_at is None:
        return earliest, today
    since = account.last_synced_at.date() - timedelta(days=OVERLAP_DAYS)
    return max(earliest, since), today


def content_digest(account_id: uuid.UUID, tx: ProviderTransaction, effective: date) -> str:
    """A digest over the fields that actually distinguish one entry on one account.

    Computed independently of `dedupe_key`'s preference order so a row that was first stored
    under this digest (because the bank supplied neither identifier yet) can still be found
    once the bank starts sending one - that lookup is what lets the row be promoted instead of
    duplicated. Prefixed so it can never collide with a provider-supplied identifier.
    """
    # Quantized to the column's fixed scale (Numeric(18,4)) before formatting, so two amounts
    # that differ only in trailing zeros - "10.50" vs "10.5" - digest identically. Without
    # this, a change in the provider's amount formatting would mint a second digest for the
    # same entry, and for a transaction with neither a provider id nor an entry reference that
    # creates a permanent duplicate booked row the sweep can never reclaim.
    amount = tx.amount.quantize(Decimal("0.0001"))
    digest = hashlib.sha256(
        "|".join(
            [
                str(account_id),
                effective.isoformat(),
                f"{amount:f}",
                tx.currency,
                tx.remittance_information or "",
            ]
        ).encode()
    ).hexdigest()
    return f"sha256:{digest}"


def dedupe_key(account_id: uuid.UUID, tx: ProviderTransaction, effective: date) -> str:
    """A stable identity for one entry on one account.

    The bank's own identifier when there is one, then its entry reference, and only then a
    digest of the fields that actually distinguish entries. The digest is prefixed so a
    computed key can never collide with a provider-supplied one.
    """
    if tx.provider_transaction_id:
        return tx.provider_transaction_id
    if tx.entry_reference:
        return tx.entry_reference
    return content_digest(account_id, tx, effective)


async def sync_account(
    session: AsyncSession,
    provider: BankProvider,
    account: Account,
    *,
    now: datetime | None = None,
) -> SyncResult:
    moment = now or datetime.now(UTC)
    result = SyncResult(account_id=str(account.id), status="ok")
    try:
        result.balances = await _sync_balances(session, provider, account)
        date_from, date_to = sync_window(account, today=moment.date())
        # A pending entry older than the overlap (a hold can last weeks) is still re-asked
        # for, so it is either returned or swept: never left beside its own booked entry.
        oldest = await _oldest_pending(session, account)
        if oldest is not None:
            earliest = moment.date() - timedelta(days=account.history_days)
            date_from = min(date_from, max(oldest, earliest))
        # Months whose totals came from a spreadsheet are never fetched (see sync_floors).
        floor = await sync_floors.floor(session, account.household_id)
        if floor is not None and floor > date_from:
            date_from = floor
        if date_from <= date_to:
            result.created, result.updated, touched = await _sync_transactions(
                session, provider, account, date_from, date_to, run_at=moment, floor=floor
            )
            result.removed = await _sweep_pending(
                session, account, date_from, date_to, run_at=moment
            )
            await run_hooks(session, account.household_id, account.id, touched)
    except ProviderRateLimited as exc:
        # No state change at all: the next cycle simply tries again.
        return await _record_failure(session, account, result, "rate_limited", exc)
    except ProviderConsentError as exc:
        await _expire_connection(session, account)
        return await _record_failure(session, account, result, "consent_expired", exc)
    except ProviderAuthError as exc:
        # This installation's own credentials, not this bank's consent. The UI points the
        # operator at the Integrations card rather than offering a pointless Reconnect.
        return await _record_failure(session, account, result, "credentials", exc)
    except ProviderError as exc:
        return await _record_failure(session, account, result, "error", exc)
    except Exception as exc:
        # Anything else - a dedupe-constraint race, a dropped connection, a bug - must stay
        # scoped to this account too. The scheduler's sweep has no try/except of its own, so an
        # error escaping here would abort every account still waiting behind this one.
        #
        # Unlike a Provider* error, a database-level failure (an IntegrityError from the
        # dedupe unique constraint, an OperationalError from a dropped connection) leaves the
        # session's transaction aborted: every later statement on it fails until it is rolled
        # back. Roll back *before* recording the failure, or the attempt to record it fails
        # too and this arm - the one meant to guarantee isolation - is exactly what takes the
        # whole sweep down. This also discards any balances or transactions this run wrote
        # before the error, which is correct: a sync that didn't finish shouldn't leave partial
        # writes committed, and the window is re-read on the next run regardless.
        await session.rollback()
        # The text is fixed: an exception's own (an IntegrityError's statement and parameters,
        # a dropped connection's host) would reach every member's Accounts page. The detail
        # goes to the log only, redacted.
        log.warning(
            "account sync crashed",
            exc_info=True,
            extra={"account_id": result.account_id, "error_type": type(exc).__name__},
        )
        return await _record_failure(session, account, result, "error", CRASHED)
    account.last_synced_at = moment
    account.last_sync_status = "ok"
    account.last_sync_error = None
    await session.flush()
    return result


CRASHED = "finpanel couldn't finish syncing this account: it will try again at the next sync."


async def _record_failure(
    session: AsyncSession,
    account: Account,
    result: SyncResult,
    status: str,
    exc: Exception | str,
) -> SyncResult:
    """Record the failure on the account and leave `last_synced_at` where it was.

    Staleness is what the UI reports and what the household reasons about; moving the
    timestamp on a failed run would claim the numbers are current when they are not.

    Setting attributes on `account` here works even when the caller just rolled the session
    back (which expires every object on it, `account` included): a plain assignment never
    triggers a reload, only a *read* of an expired attribute would. The log line below reads
    `result.account_id` rather than `account.id` for exactly that reason - `account.id` could
    be expired too, and reading it outside of an awaited call would raise, not reload.
    """
    error = str(exc)
    result.status, result.error = status, error
    # Identifiers only. No provider payload, no account number, no session id.
    log.warning(
        "account sync failed",
        extra={"account_id": result.account_id, "sync_status": status},
    )
    try:
        account.last_sync_status = status
        account.last_sync_error = error
        await session.flush()
    except (StaleDataError, ObjectDeletedError):
        # The account was deleted while it synced: there is no row left to record this on,
        # and that must not abort the accounts still waiting behind it.
        await session.rollback()
    return result


async def _expire_connection(session: AsyncSession, account: Account) -> None:
    if account.connection_id is None:
        return
    connection = await session.get(BankConnection, account.connection_id)
    if connection is not None and connection.status == "active":
        connection.status = "expired"
    await session.flush()


async def _sync_balances(session: AsyncSession, provider: BankProvider, account: Account) -> int:
    """Record one balance per `balance_type`, deterministically.

    Enable Banking's Mock ASPSP sandbox has been observed returning several balances that all
    share one balance_type (CLBD) with no reference_date at all - nothing in the payload
    disambiguates them. `record_balance`'s dedup compares against the newest row of the *same
    type*, so recording every one of these defeats it outright (each amount differs, so each
    looks "new") and leaves the balance the household sees dependent on the order the provider
    happened to list them in, not on anything that actually changed. There is no principled
    way to pick a "more correct" entry among ones the bank itself does not distinguish, so the
    first of each type is kept and the rest are skipped - what matters is that the choice is
    deterministic and that growth stays bounded to one row per type per fetch.
    """
    written = 0
    balances = await provider.fetch_balances(account.provider_uid or "")
    seen_types: set[str] = set()
    type_counts: dict[str, int] = {}
    for balance in balances:
        balance_type = balance.balance_type or "unknown"
        type_counts[balance_type] = type_counts.get(balance_type, 0) + 1
        if balance_type in seen_types:
            continue
        seen_types.add(balance_type)
        row = await service.record_balance(
            session,
            account,
            amount=balance.amount,
            currency=balance.currency or account.currency,
            balance_type=balance_type,
            reference_date=balance.reference_date,
            source="provider",
        )
        if row is not None:
            written += 1
    for balance_type, count in type_counts.items():
        if count > 1:
            # Identifiers only - no amounts, no provider payload. An operator debugging a
            # wrong balance needs to know the bank sent ambiguous data, not what it was.
            log.warning(
                "provider returned more than one balance of the same type",
                extra={
                    "account_id": str(account.id),
                    "balance_type": balance_type,
                    "count": count,
                },
            )
    return written


async def run_hooks(
    session: AsyncSession,
    household_id: uuid.UUID,
    account_id: uuid.UUID,
    ids: Sequence[uuid.UUID],
) -> None:
    """Hand rows to the registered hooks, each in a savepoint.

    A sync passes the rows it created or whose booking content changed (`_booking_content`),
    never a row merely re-read from the overlap: that keeps whatever the household decided
    about it, including a deliberate Unpair or Clear. Expenses passes an entry a person just
    added or edited by hand, so it is decided exactly as a synced one would be.

    A hook is downstream bookkeeping (expenses sorts the new entries). Its failure must not
    cost the household the rows just stored, nor mark the account as failing to sync, so the
    savepoint is rolled back alone and the entries simply stay unsorted. Only identifiers and
    the exception type are logged: an IntegrityError's message carries the statement
    parameters, which can include amounts and descriptions.
    """
    if not ids:
        return
    ctx = SyncHookContext(household_id, account_id, tuple(dict.fromkeys(ids)))
    for name, hook in sync_hooks.all():
        try:
            async with session.begin_nested():
                await hook(session, ctx)
        except Exception as exc:
            log.warning(
                "sync hook failed",
                extra={
                    "account_id": str(ctx.account_id),
                    "hook": name,
                    "error_type": type(exc).__name__,
                },
            )


async def _sync_transactions(
    session: AsyncSession,
    provider: BankProvider,
    account: Account,
    date_from: date,
    date_to: date,
    *,
    run_at: datetime,
    floor: date | None = None,
) -> tuple[int, int, list[uuid.UUID]]:
    created = updated = 0
    touched: list[uuid.UUID] = []
    continuation: str | None = None
    for _ in range(MAX_PAGES):
        page = await provider.fetch_transactions(
            account.provider_uid or "", date_from, date_to, continuation
        )
        for tx in page.transactions:
            # A bank that sends none of the three dates still has to land somewhere sortable,
            # and effective_date is NOT NULL. The run date is the only honest fallback.
            effective = tx.effective_date or run_at.date()
            if floor is not None and effective < floor:
                continue  # a bank that ignores date_from: imported months stay unfetched
            key = dedupe_key(account.id, tx, effective)
            existing = await _find_by_key(session, account.id, key)
            if existing is None and (tx.provider_transaction_id or tx.entry_reference):
                # The bank supplied an id or reference this time; the same entry may already be
                # stored under its content digest from a run where it supplied neither. Falling
                # back to that lookup is what stops a promoted key from creating a permanent
                # duplicate of a row that was already there.
                digest_key = content_digest(account.id, tx, effective)
                existing = await _find_by_key(session, account.id, digest_key)
                if existing is not None:
                    # A bank that starts supplying an identifier for an entry it previously
                    # sent without one must not create a second row: promote the stored row to
                    # the stronger key so later runs match on it directly.
                    existing.dedupe_key = key
            if existing is None:
                row = _new_row(account, tx, key, effective, run_at)
                session.add(row)
                touched.append(row.id)
                created += 1
            else:
                before = _booking_content(existing)
                _refresh_row(existing, tx, effective, run_at)
                if _booking_content(existing) != before:
                    touched.append(existing.id)
                updated += 1
        await session.flush()
        continuation = page.continuation_key
        if not continuation:
            break
    else:
        log.warning(
            "transaction paging hit the page cap",
            extra={"account_id": str(account.id), "max_pages": MAX_PAGES},
        )
    return created, updated, touched


async def _find_by_key(
    session: AsyncSession, account_id: uuid.UUID, key: str
) -> BankTransaction | None:
    return (
        (
            await session.execute(
                select(BankTransaction).where(
                    BankTransaction.account_id == account_id,
                    BankTransaction.source == "bank",
                    BankTransaction.dedupe_key == key,
                )
            )
        )
        .scalars()
        .first()
    )


def _new_row(
    account: Account,
    tx: ProviderTransaction,
    key: str,
    effective: date,
    run_at: datetime,
) -> BankTransaction:
    return BankTransaction(
        household_id=account.household_id,
        account_id=account.id,
        dedupe_key=key,
        provider_transaction_id=tx.provider_transaction_id,
        entry_reference=tx.entry_reference,
        amount=tx.amount,
        currency=tx.currency or account.currency,
        status="booked" if tx.booked else "pending",
        booking_date=tx.booking_date,
        value_date=tx.value_date,
        transaction_date=tx.transaction_date,
        effective_date=effective,
        counterparty_name=tx.counterparty_name,
        counterparty_iban=tx.counterparty_iban,
        remittance_information=tx.remittance_information,
        merchant_category_code=tx.merchant_category_code,
        bank_transaction_code=tx.bank_transaction_code,
        raw=tx.raw,
        last_seen_at=run_at,
    )


def _booking_content(row: BankTransaction) -> tuple[str, Decimal, str, date]:
    """What a sorting decision rests on. A change here is why a row goes back to the hooks.

    Every run re-reads a week of overlap and bumps `last_seen_at` on each row it sees; handing
    all of those to the hooks would re-decide rows a person deliberately unpaired or cleared.
    """
    return (row.status, row.amount, row.currency, row.effective_date)


def _refresh_row(
    row: BankTransaction, tx: ProviderTransaction, effective: date, run_at: datetime
) -> None:
    """Update the mutable fields of an entry we have already seen, keeping its identity.

    A pending entry can book under the same key, and amounts and dates can be corrected;
    the row's id never changes, so anything a later sub-project attaches to it survives.
    """
    row.provider_transaction_id = tx.provider_transaction_id
    row.entry_reference = tx.entry_reference
    row.amount = tx.amount
    row.currency = tx.currency or row.currency
    row.status = "booked" if tx.booked else "pending"
    row.booking_date = tx.booking_date
    row.value_date = tx.value_date
    row.transaction_date = tx.transaction_date
    row.effective_date = effective
    row.counterparty_name = tx.counterparty_name
    row.counterparty_iban = tx.counterparty_iban
    row.remittance_information = tx.remittance_information
    row.merchant_category_code = tx.merchant_category_code
    row.bank_transaction_code = tx.bank_transaction_code
    row.raw = tx.raw
    row.last_seen_at = run_at


async def _oldest_pending(session: AsyncSession, account: Account) -> date | None:
    oldest: date | None = (
        await session.execute(
            select(func.min(BankTransaction.effective_date)).where(
                BankTransaction.account_id == account.id,
                BankTransaction.source == "bank",
                BankTransaction.status == "pending",
            )
        )
    ).scalar_one()
    return oldest


async def _sweep_pending(
    session: AsyncSession,
    account: Account,
    date_from: date,
    date_to: date,
    *,
    run_at: datetime,
) -> int:
    """Delete pending rows in the synced window that this run did not return.

    Banks reissue pending entries with different references until they book, so the only
    reliable signal that one is gone is that the run stopped returning it. Keying on
    `last_seen_at` rather than on a date predicate alone is what stops pending rows that have
    no booking date from accumulating for ever. Booked rows are never deleted by a sync.
    Entries a person added by hand are never swept, whatever their status.
    """
    result = await session.execute(
        delete(BankTransaction).where(
            BankTransaction.account_id == account.id,
            BankTransaction.source == "bank",
            BankTransaction.status == "pending",
            BankTransaction.effective_date >= date_from,
            BankTransaction.effective_date <= date_to,
            BankTransaction.last_seen_at < run_at,
        )
    )
    await session.flush()
    return int(cast(CursorResult[Any], result).rowcount)
