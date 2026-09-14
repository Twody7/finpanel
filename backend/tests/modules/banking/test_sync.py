from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking import sync
from finpanel.modules.banking.models import (
    Account,
    AccountBalance,
    BankConnection,
    BankTransaction,
)
from finpanel.modules.banking.provider import (
    ProviderAuthError,
    ProviderConsentError,
    ProviderRateLimited,
    ProviderTransactionPage,
    ProviderUnavailable,
)
from finpanel.modules.household.models import Household
from tests.modules.banking.conftest import FakeBankProvider, make_transaction

NOW = datetime(2026, 9, 14, 9, 0, tzinfo=UTC)


async def _bank_account(household: Household, db: AsyncSession, **over: object) -> Account:
    connection = BankConnection(
        household_id=household.id,
        aspsp_name="Mock ASPSP",
        aspsp_country="PT",
        session_id_encrypted=b"x",
        status="active",
        authorized_at=NOW,
        psu_type="personal",
    )
    db.add(connection)
    await db.flush()
    fields: dict[str, object] = dict(
        household_id=household.id,
        kind="bank",
        connection_id=connection.id,
        provider_uid="uid-1",
        identification_hash="hash-1",
        display_name="Current",
        currency="EUR",
    )
    fields.update(over)
    account = Account(**fields)  # type: ignore[arg-type]
    db.add(account)
    await db.flush()
    return account


def test_the_first_window_is_the_configured_history_depth() -> None:
    account = Account(
        household_id=uuid.uuid4(),
        kind="bank",
        display_name="x",
        currency="EUR",
        history_days=90,
    )
    assert sync.sync_window(account, today=date(2026, 9, 14)) == (
        date(2026, 6, 16),
        date(2026, 9, 14),
    )


def test_later_windows_re_read_the_overlap_but_never_exceed_the_depth() -> None:
    account = Account(
        household_id=uuid.uuid4(),
        kind="bank",
        display_name="x",
        currency="EUR",
        history_days=90,
        last_synced_at=datetime(2026, 9, 12, tzinfo=UTC),
    )
    # Seven days behind the last sync, so a late booking is still caught.
    assert sync.sync_window(account, today=date(2026, 9, 14)) == (
        date(2026, 9, 5),
        date(2026, 9, 14),
    )
    # A long gap still cannot reach past the configured depth.
    account.last_synced_at = datetime(2025, 1, 1, tzinfo=UTC)
    assert sync.sync_window(account, today=date(2026, 9, 14))[0] == date(2026, 6, 16)


def test_dedupe_prefers_the_provider_id_then_the_entry_reference_then_a_hash() -> None:
    account_id = uuid.uuid4()
    day = date(2026, 9, 1)
    with_id = make_transaction(provider_transaction_id="tx-1", entry_reference="ref-1")
    assert sync.dedupe_key(account_id, with_id, day) == "tx-1"
    with_ref = make_transaction(entry_reference="ref-1")
    assert sync.dedupe_key(account_id, with_ref, day) == "ref-1"
    bare = make_transaction()
    hashed = sync.dedupe_key(account_id, bare, day)
    # Prefixed so a computed key can never collide with a provider-supplied identifier.
    assert hashed.startswith("sha256:")
    assert sync.dedupe_key(account_id, bare, day) == hashed
    assert sync.dedupe_key(uuid.uuid4(), bare, day) != hashed


async def test_a_sync_writes_balances_and_transactions(
    household: Household, db: AsyncSession, provider: FakeBankProvider
) -> None:
    account = await _bank_account(household, db)
    provider.pages = [
        ProviderTransactionPage((make_transaction("-12.34", provider_transaction_id="tx-1"),), None)
    ]
    result = await sync.sync_account(db, provider, account, now=NOW)
    assert result.status == "ok" and result.created == 1 and result.balances == 1
    row = (await db.execute(select(BankTransaction))).scalar_one()
    assert row.amount == Decimal("-12.34") and row.status == "booked"
    assert row.effective_date == date(2026, 9, 1) and row.last_seen_at == NOW
    assert account.last_synced_at == NOW and account.last_sync_status == "ok"


async def test_running_the_same_sync_twice_is_idempotent(
    household: Household, db: AsyncSession, provider: FakeBankProvider
) -> None:
    account = await _bank_account(household, db)
    provider.pages = [
        ProviderTransactionPage((make_transaction("-12.34", provider_transaction_id="tx-1"),), None)
    ]
    await sync.sync_account(db, provider, account, now=NOW)
    second = await sync.sync_account(db, provider, account, now=NOW + timedelta(hours=7))
    assert second.created == 0 and second.updated == 1
    count = (await db.execute(select(func.count()).select_from(BankTransaction))).scalar_one()
    assert count == 1
    # An unchanged balance must not grow the snapshot history on every poll.
    balances = (await db.execute(select(func.count()).select_from(AccountBalance))).scalar_one()
    assert balances == 1


async def test_a_pending_entry_that_books_leaves_exactly_one_transaction(
    household: Household, db: AsyncSession, provider: FakeBankProvider
) -> None:
    account = await _bank_account(household, db)
    # The bank first reports it pending, with no booking date and no stable reference.
    provider.pages = [
        ProviderTransactionPage(
            (
                make_transaction(
                    "-40.00",
                    booked=False,
                    booking_date=None,
                    value_date=date(2026, 9, 13),
                ),
            ),
            None,
        )
    ]
    first = await sync.sync_account(db, provider, account, now=NOW)
    assert first.created == 1
    pending = (await db.execute(select(BankTransaction))).scalar_one()
    assert pending.status == "pending" and pending.effective_date == date(2026, 9, 13)

    # Next run: it has booked, with a real identifier and a booking date, and the pending
    # entry is simply no longer returned.
    provider.pages = [
        ProviderTransactionPage(
            (
                make_transaction(
                    "-40.00",
                    booked=True,
                    booking_date=date(2026, 9, 13),
                    provider_transaction_id="tx-99",
                ),
            ),
            None,
        )
    ]
    later = NOW + timedelta(hours=7)
    second = await sync.sync_account(db, provider, account, now=later)
    assert second.created == 1 and second.removed == 1
    rows = (await db.execute(select(BankTransaction))).scalars().all()
    assert len(rows) == 1 and rows[0].status == "booked"


async def test_the_sweep_never_deletes_booked_rows(
    household: Household, db: AsyncSession, provider: FakeBankProvider
) -> None:
    account = await _bank_account(household, db)
    provider.pages = [
        ProviderTransactionPage((make_transaction("-12.34", provider_transaction_id="tx-1"),), None)
    ]
    await sync.sync_account(db, provider, account, now=NOW)
    # A later run returns nothing at all: a booked row must survive it.
    provider.pages = [ProviderTransactionPage((), None)]
    result = await sync.sync_account(db, provider, account, now=NOW + timedelta(hours=7))
    assert result.removed == 0
    assert (await db.execute(select(func.count()).select_from(BankTransaction))).scalar_one() == 1


async def test_paging_follows_the_continuation_key(
    household: Household, db: AsyncSession, provider: FakeBankProvider
) -> None:
    account = await _bank_account(household, db)
    provider.pages = [
        ProviderTransactionPage((make_transaction("-1.00", provider_transaction_id="a"),), "1"),
        ProviderTransactionPage((make_transaction("-2.00", provider_transaction_id="b"),), None),
    ]
    result = await sync.sync_account(db, provider, account, now=NOW)
    assert result.created == 2
    assert [c[3] for c in provider.transaction_calls] == [None, "1"]


@pytest.mark.parametrize(
    ("failure", "expected_status"),
    [
        (ProviderRateLimited(30), "rate_limited"),
        (ProviderConsentError("gone"), "consent_expired"),
        (ProviderAuthError("bad key"), "credentials"),
        (ProviderUnavailable("down"), "error"),
    ],
)
async def test_each_failure_class_lands_its_documented_status(
    household: Household,
    db: AsyncSession,
    provider: FakeBankProvider,
    failure: Exception,
    expected_status: str,
) -> None:
    account = await _bank_account(household, db, last_synced_at=NOW - timedelta(days=1))
    was_synced_at = account.last_synced_at
    provider.raise_on["fetch_balances"] = failure
    result = await sync.sync_account(db, provider, account, now=NOW)
    assert result.status == expected_status
    assert account.last_sync_status == expected_status
    # Staleness is what the UI reports, so a failed run must not claim the data is fresh.
    assert account.last_synced_at == was_synced_at


async def test_an_expired_consent_also_flips_the_connection(
    household: Household, db: AsyncSession, provider: FakeBankProvider
) -> None:
    account = await _bank_account(household, db)
    provider.raise_on["fetch_balances"] = ProviderConsentError("gone")
    await sync.sync_account(db, provider, account, now=NOW)
    connection = (await db.execute(select(BankConnection))).scalar_one()
    assert connection.status == "expired"


async def test_selection_respects_each_account_s_own_interval(
    household: Household, db: AsyncSession
) -> None:
    never = await _bank_account(household, db, display_name="Never synced")
    fresh = await _bank_account(
        household,
        db,
        display_name="Recent",
        provider_uid="uid-2",
        identification_hash="hash-2",
        last_synced_at=NOW - timedelta(hours=1),
        sync_interval_hours=6,
    )
    stale = await _bank_account(
        household,
        db,
        display_name="Stale",
        provider_uid="uid-3",
        identification_hash="hash-3",
        last_synced_at=NOW - timedelta(hours=25),
        sync_interval_hours=24,
    )
    archived = await _bank_account(
        household,
        db,
        display_name="Archived",
        provider_uid="uid-4",
        identification_hash="hash-4",
        archived_at=NOW,
    )
    due = {a.id for a in await sync.due_accounts(db, now=NOW)}
    assert never.id in due and stale.id in due
    assert fresh.id not in due and archived.id not in due


async def test_a_bank_that_sends_no_dates_still_gets_a_sortable_row(
    household: Household, db: AsyncSession, provider: FakeBankProvider
) -> None:
    account = await _bank_account(household, db)
    provider.pages = [
        ProviderTransactionPage(
            (make_transaction("-3.00", booking_date=None, provider_transaction_id="tx-x"),), None
        )
    ]
    await sync.sync_account(db, provider, account, now=NOW)
    row = (await db.execute(select(BankTransaction))).scalar_one()
    # effective_date is NOT NULL; the run date is the only honest fallback.
    assert row.effective_date == NOW.date()
