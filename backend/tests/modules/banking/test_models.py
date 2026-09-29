# `household` must be declared BEFORE `db` in every signature here. Fixtures tear down in
# reverse setup order, and the household fixture's TRUNCATE needs a lock that the db
# fixture's open transaction holds — listing db first deadlocks the teardown.
from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking.models import (
    Account,
    AccountBalance,
    BankConnection,
    BankTransaction,
)
from finpanel.modules.household.models import Household


async def _connection(household: Household, db: AsyncSession) -> BankConnection:
    conn = BankConnection(
        household_id=household.id,
        aspsp_name="Mock ASPSP",
        aspsp_country="PT",
        session_id_encrypted=b"ciphertext",
        status="active",
        authorized_at=datetime.now(UTC),
        psu_type="personal",
    )
    db.add(conn)
    await db.flush()
    return conn


async def _account(household: Household, db: AsyncSession, **over: object) -> Account:
    fields: dict[str, object] = dict(
        household_id=household.id,
        kind="bank",
        display_name="Current account",
        currency="EUR",
    )
    fields.update(over)
    account = Account(**fields)  # type: ignore[arg-type]
    db.add(account)
    await db.flush()
    return account


async def test_account_defaults_match_the_spec(household: Household, db: AsyncSession) -> None:
    account = await _account(household, db)
    assert account.include_in_totals is True
    assert account.sync_interval_hours == 6
    assert account.history_days == 90
    assert account.archived_at is None and account.last_synced_at is None


async def test_one_account_per_provider_uid_within_a_connection(
    household: Household, db: AsyncSession
) -> None:
    conn = await _connection(household, db)
    await _account(household, db, connection_id=conn.id, provider_uid="uid-1")
    with pytest.raises(IntegrityError):
        await _account(household, db, connection_id=conn.id, provider_uid="uid-1")


async def test_many_manual_accounts_can_coexist(household: Household, db: AsyncSession) -> None:
    # Manual accounts have no connection and no provider uid. Postgres's composite-unique
    # null semantics are what let any number of them exist; the index's partial predicate
    # only keeps the index small. This test guards the behaviour, not the predicate.
    await _account(household, db, kind="manual", manual_kind="cash", display_name="Wallet")
    await _account(household, db, kind="manual", manual_kind="cash", display_name="Petty cash")
    await db.flush()


async def test_a_transaction_dedupe_key_is_unique_per_account(
    household: Household, db: AsyncSession
) -> None:
    account = await _account(household, db)
    for _ in range(2):
        db.add(
            BankTransaction(
                household_id=household.id,
                account_id=account.id,
                dedupe_key="key-1",
                amount=Decimal("-1.0000"),
                currency="EUR",
                status="booked",
                effective_date=date(2026, 9, 1),
                last_seen_at=datetime.now(UTC),
                raw={},
            )
        )
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_the_same_dedupe_key_may_repeat_across_accounts(
    household: Household, db: AsyncSession
) -> None:
    first = await _account(household, db, display_name="One")
    second = await _account(household, db, display_name="Two")
    for account_id in (first.id, second.id):
        db.add(
            BankTransaction(
                household_id=household.id,
                account_id=account_id,
                dedupe_key="shared",
                amount=Decimal("-1.0000"),
                currency="EUR",
                status="booked",
                effective_date=date(2026, 9, 1),
                last_seen_at=datetime.now(UTC),
                raw={},
            )
        )
    await db.flush()


async def test_balances_keep_four_decimal_places(household: Household, db: AsyncSession) -> None:
    account = await _account(household, db)
    db.add(
        AccountBalance(
            account_id=account.id,
            amount=Decimal("1234.5678"),
            currency="EUR",
            balance_type="CLBD",
            reference_date=date(2026, 9, 1),
            source="provider",
            captured_at=datetime.now(UTC),
        )
    )
    await db.flush()
    stored = (
        await db.execute(select(AccountBalance).where(AccountBalance.account_id == account.id))
    ).scalar_one()
    # Money is Numeric(18,4): the fourth decimal place must survive the round trip.
    assert stored.amount == Decimal("1234.5678")
