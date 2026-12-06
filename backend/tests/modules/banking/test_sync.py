from __future__ import annotations

import logging
import uuid
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.registry import SyncHookContext, sync_hooks
from finpanel.modules.banking import sync
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.banking.models import (
    Account,
    AccountBalance,
    BankConnection,
    BankTransaction,
)
from finpanel.modules.banking.provider import (
    ProviderAuthError,
    ProviderBalance,
    ProviderConsentError,
    ProviderRateLimited,
    ProviderSession,
    ProviderTransactionPage,
    ProviderUnavailable,
)
from finpanel.modules.household.models import Household
from tests.modules.banking.conftest import ACCOUNT_ONE, FakeBankProvider, make_transaction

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


def test_content_digest_normalises_trailing_zeros_in_the_amount() -> None:
    """A change in the provider's amount formatting must not mint a second digest for the
    same entry: for a transaction with neither `transaction_id` nor `entry_reference`, that
    would create a permanent duplicate booked row the sweep can never reclaim.
    """
    account_id = uuid.uuid4()
    day = date(2026, 9, 1)
    a = make_transaction(amount="10.50")
    b = make_transaction(amount="10.5")
    assert sync.content_digest(account_id, a, day) == sync.content_digest(account_id, b, day)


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


async def test_a_sync_never_renames_an_account(
    household: Household, db: AsyncSession, provider: FakeBankProvider
) -> None:
    """Only a (re)connect reads the bank's account names; a sync leaves all three alone, so
    an alias survives every sync whatever the bank now calls the account."""
    account = await _bank_account(
        household, db, display_name="Joint", provider_name="Conta a ordem", product="Current"
    )
    provider.session = ProviderSession(
        session_id="sess-1",
        accounts=(replace(ACCOUNT_ONE, name="Conta Mais", product="Plus"),),
        valid_until=None,
    )
    result = await sync.sync_account(db, provider, account, now=NOW)
    assert result.status == "ok"
    await db.refresh(account)
    assert (account.display_name, account.provider_name, account.product) == (
        "Joint",
        "Conta a ordem",
        "Current",
    )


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


async def test_duplicate_same_type_balances_record_only_the_first(
    household: Household,
    db: AsyncSession,
    provider: FakeBankProvider,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Enable Banking's Mock ASPSP sandbox has been observed returning several balances that
    all share one balance_type (CLBD) with no reference_date at all - nothing in the payload
    disambiguates them. Recording every one defeats `record_balance`'s own dedup (each amount
    differs, so each looks "new") and makes the balance the household sees depend on array
    order rather than on anything that actually changed. Only the first of each type is kept.
    """
    account = await _bank_account(household, db)
    provider.balances = [
        ProviderBalance(Decimal("83.30"), "EUR", "CLBD", None),
        ProviderBalance(Decimal("50.80"), "EUR", "CLBD", None),
        ProviderBalance(Decimal("71.64"), "EUR", "CLBD", None),
    ]
    with caplog.at_level(logging.WARNING, logger="finpanel.banking"):
        result = await sync.sync_account(db, provider, account, now=NOW)
    assert result.status == "ok" and result.balances == 1
    row = (await db.execute(select(AccountBalance))).scalar_one()
    assert row.amount == Decimal("83.30") and row.balance_type == "CLBD"
    assert any(
        record.name == "finpanel.banking"
        and str(account.id) == record.__dict__.get("account_id")
        and "CLBD" == record.__dict__.get("balance_type")
        for record in caplog.records
    )


async def test_running_that_sync_twice_records_no_further_duplicate_rows(
    household: Household, db: AsyncSession, provider: FakeBankProvider
) -> None:
    """The dedup that the duplicate-balance defect broke: once the first entry of each type
    is recorded, a second identical fetch must add nothing further.
    """
    account = await _bank_account(household, db)
    provider.balances = [
        ProviderBalance(Decimal("83.30"), "EUR", "CLBD", None),
        ProviderBalance(Decimal("50.80"), "EUR", "CLBD", None),
        ProviderBalance(Decimal("71.64"), "EUR", "CLBD", None),
    ]
    await sync.sync_account(db, provider, account, now=NOW)
    second = await sync.sync_account(db, provider, account, now=NOW + timedelta(hours=7))
    assert second.balances == 0
    count = (await db.execute(select(func.count()).select_from(AccountBalance))).scalar_one()
    assert count == 1


async def test_genuinely_different_balance_types_still_each_record_a_row(
    household: Household, db: AsyncSession, provider: FakeBankProvider
) -> None:
    """The collapsing logic must not swallow entries that are actually distinct."""
    account = await _bank_account(household, db)
    provider.balances = [
        ProviderBalance(Decimal("83.30"), "EUR", "CLBD", None),
        ProviderBalance(Decimal("90.00"), "EUR", "XPCD", None),
    ]
    result = await sync.sync_account(db, provider, account, now=NOW)
    assert result.balances == 2
    types = {row.balance_type for row in (await db.execute(select(AccountBalance))).scalars().all()}
    assert types == {"CLBD", "XPCD"}


async def test_a_promoted_provider_id_reuses_the_row_instead_of_duplicating_it(
    household: Household, db: AsyncSession, provider: FakeBankProvider
) -> None:
    """A booked entry with neither identifier is stored under its content digest. The same
    entry returning with a real `provider_transaction_id` must reuse that row, not double it."""
    account = await _bank_account(household, db)
    provider.pages = [ProviderTransactionPage((make_transaction("-25.00"),), None)]
    first = await sync.sync_account(db, provider, account, now=NOW)
    assert first.created == 1
    row = (await db.execute(select(BankTransaction))).scalar_one()
    original_id = row.id
    assert row.dedupe_key.startswith("sha256:")

    # Unchanged in every way that matters to the digest; only the identifier is new.
    provider.pages = [
        ProviderTransactionPage(
            (make_transaction("-25.00", provider_transaction_id="tx-500"),), None
        )
    ]
    second = await sync.sync_account(db, provider, account, now=NOW + timedelta(hours=7))
    assert second.created == 0 and second.updated == 1
    rows = (await db.execute(select(BankTransaction))).scalars().all()
    assert len(rows) == 1
    assert rows[0].id == original_id
    assert rows[0].dedupe_key == "tx-500"


async def test_a_promoted_entry_reference_reuses_the_row_instead_of_duplicating_it(
    household: Household, db: AsyncSession, provider: FakeBankProvider
) -> None:
    account = await _bank_account(household, db)
    provider.pages = [ProviderTransactionPage((make_transaction("-8.50"),), None)]
    first = await sync.sync_account(db, provider, account, now=NOW)
    assert first.created == 1
    row = (await db.execute(select(BankTransaction))).scalar_one()
    original_id = row.id
    assert row.dedupe_key.startswith("sha256:")

    provider.pages = [
        ProviderTransactionPage((make_transaction("-8.50", entry_reference="ref-500"),), None)
    ]
    second = await sync.sync_account(db, provider, account, now=NOW + timedelta(hours=7))
    assert second.created == 0 and second.updated == 1
    rows = (await db.execute(select(BankTransaction))).scalars().all()
    assert len(rows) == 1
    assert rows[0].id == original_id
    assert rows[0].dedupe_key == "ref-500"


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
    pending_id = pending.id

    # Next run: it has booked, with a real identifier and a booking date, and the pending
    # entry is simply no longer returned. Its content (amount, currency, remittance and now-
    # matching effective date) is identical to the pending row's, so the digest-promotion path
    # (Important 1) finds and reuses that row directly instead of creating a second one for the
    # sweep to clean up afterwards: `created`/`removed` are both 0 here, not 1, and the row's
    # identity carries through rather than being replaced.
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
    assert second.created == 0 and second.updated == 1 and second.removed == 0
    rows = (await db.execute(select(BankTransaction))).scalars().all()
    assert len(rows) == 1 and rows[0].status == "booked"
    assert rows[0].id == pending_id
    assert rows[0].dedupe_key == "tx-99"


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


async def test_a_non_provider_error_still_stays_scoped_to_the_account(
    household: Household,
    db: AsyncSession,
    provider: FakeBankProvider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`sync_account` promises total per-account isolation, not just for `ProviderError`.

    A dedupe-constraint race or any other unexpected error must land the same `error` status
    and leave `last_synced_at` untouched, exactly like a provider failure - the scheduler's
    sweep has no try/except of its own to catch what escapes here.

    This particular error is a plain Python one, raised before any statement reaches the
    database, so the session's transaction stays healthy throughout - it does not exercise the
    rollback-before-recording path a real database error needs (see
    `test_a_database_error_rolls_back_before_recording_the_failure` for that).
    """
    account = await _bank_account(household, db, last_synced_at=NOW - timedelta(days=1))
    was_synced_at = account.last_synced_at
    # Committed so the account is unaffected by anything sync_account's error handling does to
    # the session's transaction, matching how a real sweep always hands in an already-persisted
    # account rather than one created in the same breath.
    await db.commit()

    async def _boom(*args: object, **kwargs: object) -> None:
        raise RuntimeError("boom")

    monkeypatch.setattr(sync.service, "record_balance", _boom)
    result = await sync.sync_account(db, provider, account, now=NOW)
    assert result.status == "error"
    assert account.last_sync_status == "error"
    assert account.last_synced_at == was_synced_at


async def test_a_database_error_rolls_back_before_recording_the_failure(
    household: Household,
    db: AsyncSession,
    provider: FakeBankProvider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A genuine database-level error - unlike a plain Python one - leaves the session's
    transaction aborted. The broad `except Exception` arm must roll back before it can even
    write the failure status, or recording the failure fails too and the session is left
    unusable for every account still waiting behind this one in a real sweep.
    """
    account = await _bank_account(household, db, last_synced_at=NOW - timedelta(days=1))
    was_synced_at = account.last_synced_at
    account_id = account.id
    # Committed so the account row survives the rollback this test provokes inside
    # sync_account: only the work that specific call attempts should be undone.
    await db.commit()

    tx = make_transaction("-9.99", provider_transaction_id="dup-key")
    colliding_key = sync.dedupe_key(account.id, tx, NOW.date())
    # A row already occupies that key, as if another run - or a genuine race - got there
    # first, and is itself committed so it also survives the rollback.
    db.add(
        BankTransaction(
            household_id=account.household_id,
            account_id=account.id,
            dedupe_key=colliding_key,
            amount=Decimal("-9.99"),
            currency="EUR",
            status="booked",
            effective_date=NOW.date(),
            raw={},
            last_seen_at=NOW,
        )
    )
    await db.commit()

    async def _miss(*args: object, **kwargs: object) -> BankTransaction | None:
        # Simulate the lookup racing and missing the row above, so this run's own insert
        # collides for real at the database - a genuine IntegrityError, not a mocked one.
        return None

    monkeypatch.setattr(sync, "_find_by_key", _miss)
    provider.pages = [ProviderTransactionPage((tx,), None)]

    result = await sync.sync_account(db, provider, account, now=NOW)
    assert result.status == "error"

    # Re-read from the database, not the in-memory object: this must have actually been
    # persisted, not just set on a Python object whose transaction then got discarded.
    reloaded = (await db.execute(select(Account).where(Account.id == account_id))).scalar_one()
    assert reloaded.last_sync_status == "error"
    assert reloaded.last_synced_at == was_synced_at
    # Fixed copy, never the exception's text: an IntegrityError's carries the statement, its
    # parameters (the entry's description, amount) and the database's host.
    assert reloaded.last_sync_error == sync.CRASHED
    assert result.error == sync.CRASHED
    assert "SQL" not in (reloaded.last_sync_error or "")

    # The session must still be usable for the next account in a real sweep - this is the
    # assertion that would have caught the missing rollback.
    assert (await db.execute(select(func.count()).select_from(Account))).scalar_one() >= 1


async def test_paging_stops_at_the_page_cap_and_logs_a_warning(
    household: Household,
    db: AsyncSession,
    provider: FakeBankProvider,
    caplog: pytest.LogCaptureFixture,
) -> None:
    account = await _bank_account(household, db)
    # Every page keeps handing back a continuation key, including the last one fetched, so
    # only the cap - not an empty continuation - can be what stops this loop.
    provider.pages = [
        ProviderTransactionPage(
            (make_transaction("-1.00", provider_transaction_id=f"tx-{i}"),), str(i + 1)
        )
        for i in range(sync.MAX_PAGES)
    ]
    with caplog.at_level(logging.WARNING, logger="finpanel.banking"):
        result = await sync.sync_account(db, provider, account, now=NOW)
    assert result.created == sync.MAX_PAGES
    assert len(provider.transaction_calls) == sync.MAX_PAGES
    assert any("page cap" in record.message for record in caplog.records)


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
    # Deliberately not today's real date: `NOW` alone cannot distinguish the run-date fallback
    # from a bug that reaches for `date.today()` instead of the injected `now`, because `NOW`
    # happens to fall on today. A run date far from today pins it for real.
    run_at = datetime(2020, 5, 5, 9, 0, tzinfo=UTC)
    await sync.sync_account(db, provider, account, now=run_at)
    row = (await db.execute(select(BankTransaction))).scalar_one()
    # effective_date is NOT NULL; the run date is the only honest fallback.
    assert row.effective_date == run_at.date()


async def test_hooks_receive_the_rows_this_run_wrote(
    household: Household, db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    account = await _bank_account(household, db)
    provider = FakeBankProvider()
    provider.pages = [
        ProviderTransactionPage((make_transaction("-5.00", entry_reference="a"),), None)
    ]
    seen: list[SyncHookContext] = []

    async def spy(session: AsyncSession, ctx: SyncHookContext) -> None:
        seen.append(ctx)

    monkeypatch.setattr(sync_hooks, "_items", {"spy": spy})
    await sync.sync_account(db, provider, account, now=NOW)
    stored = (await db.execute(select(BankTransaction.id))).scalars().all()
    assert len(seen) == 1
    assert seen[0].account_id == account.id
    assert set(seen[0].transaction_ids) == set(stored)


async def test_a_failing_hook_keeps_the_synced_rows_and_the_ok_status(
    household: Household, db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    account = await _bank_account(household, db)
    provider = FakeBankProvider()
    provider.pages = [
        ProviderTransactionPage((make_transaction("-5.00", entry_reference="a"),), None)
    ]

    async def boom(session: AsyncSession, ctx: SyncHookContext) -> None:
        session.add(BankTransaction())  # violates NOT NULLs on flush
        await session.flush()

    monkeypatch.setattr(sync_hooks, "_items", {"boom": boom})
    result = await sync.sync_account(db, provider, account, now=NOW)
    assert result.status == "ok"
    assert account.last_sync_status == "ok"
    count = (await db.execute(select(func.count()).select_from(BankTransaction))).scalar_one()
    assert count == 1


async def test_hooks_are_not_called_when_nothing_was_written(
    household: Household, db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    account = await _bank_account(household, db)
    called: list[int] = []

    async def spy(session: AsyncSession, ctx: SyncHookContext) -> None:
        called.append(1)

    monkeypatch.setattr(sync_hooks, "_items", {"spy": spy})
    await sync.sync_account(db, FakeBankProvider(), account, now=NOW)
    assert called == []


async def test_a_pending_entry_older_than_the_overlap_is_still_swept_once_it_books(
    household: Household, db: AsyncSession, provider: FakeBankProvider
) -> None:
    # A hold (a hotel, a car hire) can stay pending for weeks: older than the week a routine
    # sync re-reads. The window must reach back to it, or it is never removed and its booked
    # entry, arriving under another reference and amount, shows the expense twice.
    account = await _bank_account(household, db)
    held = NOW.date() - timedelta(days=14)
    provider.pages = [
        ProviderTransactionPage(
            (make_transaction("-200.00", booked=False, booking_date=None, value_date=held),),
            None,
        )
    ]
    await sync.sync_account(db, provider, account, now=NOW)
    later = NOW + timedelta(days=1)
    provider.pages = [
        ProviderTransactionPage(
            (
                make_transaction(
                    "-180.00",
                    booked=True,
                    booking_date=later.date(),
                    provider_transaction_id="tx-hold",
                ),
            ),
            None,
        )
    ]
    provider.transaction_calls.clear()
    result = await sync.sync_account(db, provider, account, now=later)
    assert provider.transaction_calls[0][1] <= held
    assert result.removed == 1
    rows = (await db.execute(select(BankTransaction))).scalars().all()
    assert [(r.status, r.amount) for r in rows] == [("booked", Decimal("-180.0000"))]


async def test_sync_stores_and_refreshes_the_counterparty_iban(
    household: Household, db: AsyncSession
) -> None:
    account = await _bank_account(household, db)
    provider = FakeBankProvider()
    provider.pages = [
        ProviderTransactionPage(
            (make_transaction("-20.00", entry_reference="i1", counterparty_iban="PT500001"),),
            None,
        )
    ]
    await sync.sync_account(db, provider, account, now=NOW)
    provider.pages = [
        ProviderTransactionPage(
            (make_transaction("-20.00", entry_reference="i1", counterparty_iban="PT500002"),),
            None,
        )
    ]
    await sync.sync_account(db, provider, account, now=NOW.replace(hour=12))
    row = (await db.execute(select(BankTransaction))).scalar_one()
    assert row.counterparty_iban == "PT500002"


async def test_a_sync_never_touches_an_entry_added_by_hand(
    household: Household, db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    account = await _bank_account(household, db)
    earlier = NOW - timedelta(days=1)
    manual_id = await tx.create_manual(
        db,
        household.id,
        account.id,
        tx.ManualFields(date(2026, 9, 10), Decimal("-12.34"), "Supermercado"),
        now=earlier,
    )
    # A second hand-added row that a bug left pending, in the window: still never swept.
    stuck_id = await tx.create_manual(
        db,
        household.id,
        account.id,
        tx.ManualFields(date(2026, 9, 11), Decimal("-1.00"), "Kiosk"),
        now=earlier,
    )
    stuck = await db.get(BankTransaction, stuck_id)
    assert stuck is not None
    stuck.status = "pending"
    await db.flush()
    # The bank sends the same purchase (same day, amount and text) under its own id.
    provider = FakeBankProvider()
    provider.pages = [
        ProviderTransactionPage(
            (
                make_transaction(
                    "-12.34",
                    booking_date=date(2026, 9, 10),
                    provider_transaction_id="tx-1",
                    counterparty_name="Supermercado",
                ),
            ),
            None,
        )
    ]
    seen: list[uuid.UUID] = []

    async def spy(session: AsyncSession, ctx: SyncHookContext) -> None:
        seen.extend(ctx.transaction_ids)

    monkeypatch.setattr(sync_hooks, "_items", {"spy": spy})
    await sync.sync_account(db, provider, account, now=NOW)
    provider.pages = [ProviderTransactionPage((), None)]
    result = await sync.sync_account(db, provider, account, now=NOW + timedelta(hours=7))
    assert result.removed == 0
    manual = await db.get(BankTransaction, manual_id)
    assert manual is not None and manual.source == "manual" and manual.last_seen_at == earlier
    assert await db.get(BankTransaction, stuck_id) is not None
    assert manual_id not in seen and stuck_id not in seen
    # Two rows for the purchase: the bank's own, and the one a person added.
    assert (await db.execute(select(func.count()).select_from(BankTransaction))).scalar_one() == 3


async def test_a_sync_never_finds_an_entry_added_by_hand_by_its_key(
    household: Household, db: AsyncSession
) -> None:
    account = await _bank_account(household, db)
    manual_id = await tx.create_manual(
        db,
        household.id,
        account.id,
        tx.ManualFields(date(2026, 9, 10), Decimal("-3.50"), "Corner Bakery"),
    )
    manual = await db.get(BankTransaction, manual_id)
    assert manual is not None
    assert await sync._find_by_key(db, account.id, manual.dedupe_key) is None


async def test_an_entry_added_by_hand_left_pending_never_widens_the_sync_window(
    household: Household, db: AsyncSession
) -> None:
    account = await _bank_account(household, db)
    manual_id = await tx.create_manual(
        db,
        household.id,
        account.id,
        tx.ManualFields(date(2026, 3, 2), Decimal("-3.50"), "Corner Bakery"),
    )
    manual = await db.get(BankTransaction, manual_id)
    assert manual is not None
    manual.status = "pending"
    await db.flush()
    assert await sync._oldest_pending(db, account) is None
