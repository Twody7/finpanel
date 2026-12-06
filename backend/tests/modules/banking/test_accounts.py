# The cross-household tests below declare `household` BEFORE `db` in every signature. Fixtures
# tear down in reverse setup order, and the household fixture's TRUNCATE needs a lock that the
# db fixture's open transaction holds — listing db first deadlocks the teardown.
from __future__ import annotations

import uuid
from datetime import UTC, datetime
from decimal import Decimal

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog
from finpanel.core.errors import BadRequest, Conflict, NotFound
from finpanel.modules.banking import service
from finpanel.modules.banking.models import Account, AccountBalance
from finpanel.modules.household.models import Household


async def _create_manual(client: httpx.AsyncClient, csrf: str, **over: object) -> dict:
    body: dict[str, object] = {
        "display_name": "Broker cash",
        "manual_kind": "broker_cash",
        "currency": "USD",
        "amount": "5120.00",
    }
    body.update(over)
    r = await client.post("/api/v1/accounts", headers={"X-CSRF-Token": csrf}, json=body)
    assert r.status_code == 201, r.text
    return dict(r.json())


async def test_creating_a_manual_account_writes_an_opening_balance(
    banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    account = await _create_manual(banking_client, csrf_token)
    assert account["kind"] == "manual" and account["manual_kind"] == "broker_cash"
    assert account["currency"] == "USD"
    assert account["balance"]["amount"] == "5120.0000"
    assert account["balance"]["source"] == "manual"
    assert account["transaction_count"] == 0
    # Manual accounts have no sync story at all.
    assert account["last_sync_status"] is None and account["connection_id"] is None


async def test_updating_a_manual_balance_appends_a_snapshot(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    account = await _create_manual(banking_client, csrf_token)
    r = await banking_client.put(
        f"/api/v1/accounts/{account['id']}/balance",
        headers={"X-CSRF-Token": csrf_token},
        json={"amount": "5200.50"},
    )
    assert r.status_code == 200 and r.json()["amount"] == "5200.5000"
    async with app.state.session_factory() as s:
        count = (await s.execute(select(func.count()).select_from(AccountBalance))).scalar_one()
    # A new snapshot, not a mutated row: the history has to survive for month close.
    assert count == 2
    (listed,) = (await banking_client.get("/api/v1/accounts")).json()
    assert listed["balance"]["amount"] == "5200.5000"


async def test_patching_an_account_changes_only_what_was_sent(
    banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    account = await _create_manual(banking_client, csrf_token)
    r = await banking_client.patch(
        f"/api/v1/accounts/{account['id']}",
        headers={"X-CSRF-Token": csrf_token},
        json={"display_name": "IBKR cash"},
    )
    assert r.status_code == 200
    patched = r.json()
    assert patched["display_name"] == "IBKR cash"
    assert patched["sync_interval_hours"] == 6 and patched["history_days"] == 90


async def test_an_account_name_holds_at_most_120_characters(
    banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    account = await _create_manual(banking_client, csrf_token)
    url, h = f"/api/v1/accounts/{account['id']}", {"X-CSRF-Token": csrf_token}
    r = await banking_client.patch(url, headers=h, json={"display_name": "N" * 121})
    assert r.status_code == 422
    # Counted after trimming: the spaces around a full-length name are not part of it.
    r = await banking_client.patch(url, headers=h, json={"display_name": f"  {'N' * 120}  "})
    assert r.status_code == 200 and r.json()["display_name"] == "N" * 120
    # null means "not sent", never "clear the name".
    r = await banking_client.patch(url, headers=h, json={"display_name": None})
    assert r.status_code == 200 and r.json()["display_name"] == "N" * 120


async def test_sync_settings_are_validated_at_their_documented_bounds(
    banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    account = await _create_manual(banking_client, csrf_token)
    for body in ({"sync_interval_hours": 0}, {"sync_interval_hours": 169}, {"history_days": 0}):
        r = await banking_client.patch(
            f"/api/v1/accounts/{account['id']}",
            headers={"X-CSRF-Token": csrf_token},
            json=body,
        )
        assert r.status_code == 422, body


async def test_archiving_hides_an_account_and_restoring_brings_it_back(
    banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    account = await _create_manual(banking_client, csrf_token)
    r = await banking_client.post(
        f"/api/v1/accounts/{account['id']}/archive", headers={"X-CSRF-Token": csrf_token}
    )
    assert r.status_code == 204
    assert (await banking_client.get("/api/v1/accounts")).json() == []
    archived = (
        await banking_client.get("/api/v1/accounts", params={"include_archived": True})
    ).json()
    assert len(archived) == 1 and archived[0]["archived_at"] is not None
    r = await banking_client.post(
        f"/api/v1/accounts/{account['id']}/restore", headers={"X-CSRF-Token": csrf_token}
    )
    assert r.status_code == 200 and r.json()["archived_at"] is None
    assert len((await banking_client.get("/api/v1/accounts")).json()) == 1


async def test_a_manual_account_rejects_a_missing_kind(
    banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    r = await banking_client.post(
        "/api/v1/accounts",
        headers={"X-CSRF-Token": csrf_token},
        json={"display_name": "Nope", "currency": "EUR", "amount": "1.00"},
    )
    assert r.status_code == 422


async def test_an_unchanged_balance_does_not_grow_the_history(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    account = await _create_manual(banking_client, csrf_token)
    async with app.state.session_factory() as s:
        row = await s.get(Account, uuid.UUID(account["id"]))
        assert row is not None
        # Same amount and reference date as the opening snapshot: nothing to record.
        again = await service.record_balance(
            s,
            row,
            amount=Decimal("5120.00"),
            currency="USD",
            balance_type="manual",
            reference_date=None,
            source="manual",
        )
        await s.commit()
        count = (await s.execute(select(func.count()).select_from(AccountBalance))).scalar_one()
    assert again is None and count == 1


async def test_latest_balances_breaks_a_captured_at_tie_by_id(
    household: Household, db: AsyncSession
) -> None:
    """Two rows written in the same millisecond must still resolve deterministically. Ids are
    UUID v7 and time-ordered, so the higher id is a stable stand-in for "written last".
    """
    account = Account(
        household_id=household.id,
        kind="manual",
        display_name="Cash",
        manual_kind="cash",
        currency="USD",
    )
    db.add(account)
    await db.flush()
    captured_at = datetime.now(UTC)
    db.add_all(
        [
            AccountBalance(
                id=uuid.UUID(int=1),
                account_id=account.id,
                amount=Decimal("10.00"),
                currency="USD",
                balance_type="manual",
                reference_date=None,
                source="manual",
                captured_at=captured_at,
            ),
            AccountBalance(
                id=uuid.UUID(int=2),
                account_id=account.id,
                amount=Decimal("20.00"),
                currency="USD",
                balance_type="manual",
                reference_date=None,
                source="manual",
                captured_at=captured_at,
            ),
        ]
    )
    await db.flush()
    latest = await service._latest_balances(db, [account.id])
    assert latest[account.id].amount == Decimal("20.00")


async def _seed_account(db: AsyncSession, household: Household) -> Account:
    account = await service.create_manual_account(
        db,
        household_id=household.id,
        actor_id=uuid.uuid4(),
        display_name="Cash",
        manual_kind="cash",
        currency="USD",
        amount=Decimal("10.00"),
    )
    await db.flush()
    return account


async def test_update_account_refuses_an_account_from_another_household(
    household: Household, db: AsyncSession
) -> None:
    account = await _seed_account(db, household)
    with pytest.raises(NotFound):
        await service.update_account(
            db, uuid.uuid4(), account.id, uuid.uuid4(), display_name="Nope"
        )


async def test_set_manual_balance_refuses_an_account_from_another_household(
    household: Household, db: AsyncSession
) -> None:
    account = await _seed_account(db, household)
    with pytest.raises(NotFound):
        await service.set_manual_balance(
            db, uuid.uuid4(), account.id, uuid.uuid4(), Decimal("99.00")
        )


async def test_adjust_manual_balance_moves_the_latest_balance_by_the_delta(
    household: Household, db: AsyncSession
) -> None:
    account = await _seed_account(db, household)
    actor = uuid.uuid4()
    row = await service.adjust_manual_balance(
        db, actor, account.id, household.id, Decimal("-2.5"), reason="investments.buy"
    )
    assert row.amount == Decimal("7.5000") and row.currency == "USD"
    row = await service.adjust_manual_balance(
        db, actor, account.id, household.id, Decimal("0.25"), reason="investments.sell"
    )
    assert row.amount == Decimal("7.7500")
    reasons = (
        await db.execute(
            select(AuditLog.metadata_)
            .where(AuditLog.action == "account.balance_set", AuditLog.target_id == str(account.id))
            .order_by(AuditLog.created_at, AuditLog.id)
        )
    ).scalars()
    assert list(reasons) == [{"reason": "investments.buy"}, {"reason": "investments.sell"}]


async def test_adjust_manual_balance_refuses_a_balance_too_large_to_store(
    household: Household, db: AsyncSession
) -> None:
    account = await _seed_account(db, household)
    # 10.00 + this is 1e14: one digit more than Numeric(18, 4) holds.
    with pytest.raises(BadRequest):
        await service.adjust_manual_balance(
            db, uuid.uuid4(), account.id, household.id, Decimal("99999999999990"), reason="test"
        )
    with pytest.raises(BadRequest):
        await service.adjust_manual_balance(
            db, uuid.uuid4(), account.id, household.id, Decimal("-1e14"), reason="test"
        )
    row = await service.adjust_manual_balance(
        db, uuid.uuid4(), account.id, household.id, Decimal("99999999999989.9999"), reason="test"
    )
    assert row.amount == Decimal("99999999999999.9999")


async def test_adjust_manual_balance_refuses_a_bank_account_and_another_household(
    household: Household, db: AsyncSession
) -> None:
    bank = Account(household_id=household.id, kind="bank", display_name="Bank", currency="EUR")
    db.add(bank)
    await db.flush()
    with pytest.raises(Conflict):
        await service.adjust_manual_balance(
            db, uuid.uuid4(), bank.id, household.id, Decimal("1"), reason="test"
        )
    account = await _seed_account(db, household)
    with pytest.raises(NotFound):
        await service.adjust_manual_balance(
            db, uuid.uuid4(), account.id, uuid.uuid4(), Decimal("1"), reason="test"
        )


async def test_archive_account_refuses_an_account_from_another_household(
    household: Household, db: AsyncSession
) -> None:
    account = await _seed_account(db, household)
    with pytest.raises(NotFound):
        await service.archive_account(db, uuid.uuid4(), account.id, uuid.uuid4())


async def test_restore_account_refuses_an_account_from_another_household(
    household: Household, db: AsyncSession
) -> None:
    account = await _seed_account(db, household)
    with pytest.raises(NotFound):
        await service.restore_account(db, uuid.uuid4(), account.id, uuid.uuid4())


async def test_a_rejected_cross_household_archive_does_not_persist(
    household: Household, db: AsyncSession
) -> None:
    """The property that actually failed: a rejected write must not land in the database.

    Reload straight from Postgres rather than trusting the Python object — the bug this
    guards against committed the mutation before the ownership check ever ran.
    """
    account = await _seed_account(db, household)
    with pytest.raises(NotFound):
        await service.archive_account(db, uuid.uuid4(), account.id, uuid.uuid4())
    await db.refresh(account)
    assert account.archived_at is None


async def test_update_account_rejects_an_unexpected_field(
    household: Household, db: AsyncSession
) -> None:
    account = await _seed_account(db, household)
    with pytest.raises(BadRequest):
        await service.update_account(db, uuid.uuid4(), account.id, household.id, kind="bank")


async def test_an_account_shows_in_expenses_until_switched_off(
    banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    account = await _create_manual(banking_client, csrf_token)
    assert account["in_expenses"] is True
    r = await banking_client.patch(
        f"/api/v1/accounts/{account['id']}",
        headers={"X-CSRF-Token": csrf_token},
        json={"in_expenses": False},
    )
    assert r.status_code == 200
    assert r.json()["in_expenses"] is False
    (listed,) = (await banking_client.get("/api/v1/accounts")).json()
    assert listed["in_expenses"] is False


async def test_set_in_expenses_writes_the_flag(household: Household, db: AsyncSession) -> None:
    account = await _seed_account(db, household)
    await service.set_in_expenses(db, account, False)
    # Re-select the column so the identity map cannot answer for the database.
    stored = (
        await db.execute(select(Account.in_expenses).where(Account.id == account.id))
    ).scalar_one()
    assert stored is False


async def test_every_account_counts_in_totals_so_none_says_otherwise(
    banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    """The In totals switch is gone: every account counts, so the API has no such flag."""
    account = await _create_manual(banking_client, csrf_token)
    assert "include_in_totals" not in account
    (listed,) = (await banking_client.get("/api/v1/accounts")).json()
    assert "include_in_totals" not in listed


async def test_adjust_manual_balance_refuses_an_archived_account(
    household: Household, db: AsyncSession
) -> None:
    account = await _seed_account(db, household)
    await service.archive_account(db, uuid.uuid4(), account.id, household.id)
    with pytest.raises(Conflict) as refused:
        await service.adjust_manual_balance(
            db, uuid.uuid4(), account.id, household.id, Decimal("1"), reason="test"
        )
    assert refused.value.detail == "The account is archived: restore it to update its balance"


@pytest.fixture
async def kraken_account(app: FastAPI, household: Household) -> Account:
    """A Kraken account with a stored key (investments' connection row; the key is a stand-in:
    queueing a sync never reads it)."""
    from finpanel.modules.investments.models import ExchangeConnection

    async with app.state.session_factory() as s:
        account = await service.create_exchange_account(
            s, household_id=household.id, actor_id=None, display_name="Kraken", currency="EUR"
        )
        s.add(
            ExchangeConnection(
                account_id=account.id,
                provider="kraken",
                key_encrypted=b"k" * 40,
                secret_encrypted=b"s" * 40,
                status="active",
            )
        )
        await s.commit()
        await s.refresh(account)
        return account


async def test_sync_all_queues_kraken_accounts_too(
    app: FastAPI,
    banking_client: httpx.AsyncClient,
    csrf_token: str,
    kraken_account: Account,
) -> None:
    """Sync all queues each connected Kraken account's own sync (`external_sync`) beside the
    banks', and hands back one already on its way rather than queueing a second."""
    from finpanel.modules.jobs.models import JobRun

    r = await banking_client.post("/api/v1/accounts/sync", headers={"X-CSRF-Token": csrf_token})
    assert r.status_code == 202, r.text
    (run,) = r.json()["runs"]
    assert run["account_id"] == str(kraken_account.id)
    assert run["run"]["job_name"] == "investments.kraken_sync"
    assert run["run"]["payload"] == {"account_id": str(kraken_account.id)}
    assert r.json()["skipped"] == []

    again = await banking_client.post("/api/v1/accounts/sync", headers={"X-CSRF-Token": csrf_token})
    assert again.json()["runs"] == r.json()["runs"]
    async with app.state.session_factory() as s:
        assert (await s.execute(select(func.count()).select_from(JobRun))).scalar_one() == 1

    # Archived: synced by nobody, and not mentioned.
    async with app.state.session_factory() as s:
        row = await s.get(Account, kraken_account.id)
        assert row is not None
        row.archived_at = datetime.now(UTC)
        run_row = (await s.execute(select(JobRun))).scalar_one()
        run_row.status = "succeeded"
        await s.commit()
    later = await banking_client.post("/api/v1/accounts/sync", headers={"X-CSRF-Token": csrf_token})
    assert later.json() == {"runs": [], "skipped": []}


async def test_a_kraken_account_is_listed_with_its_cash_like_any_other(
    app: FastAPI,
    banking_client: httpx.AsyncClient,
    kraken_account: Account,
) -> None:
    """The Accounts tab and Home's Cash available read this list: a Kraken account is in it,
    with the cash its sync records as its balance."""
    async with app.state.session_factory() as s:
        await service.record_provider_balance(
            s, kraken_account.id, kraken_account.household_id, Decimal("12.5")
        )
        await s.commit()
    (listed,) = (await banking_client.get("/api/v1/accounts")).json()
    assert (listed["kind"], listed["provider_name"], listed["manual_kind"]) == (
        "exchange",
        "Kraken",
        None,
    )
    assert listed["balance"]["amount"] == "12.5000"
    assert listed["balance"]["source"] == "provider"


@pytest.mark.parametrize("amount", ["1e20", "-1e20", "1e-999999999", "NaN"])
async def test_a_balance_no_account_can_hold_is_a_422_not_a_500(
    banking_client: httpx.AsyncClient, csrf_token: str, amount: str
) -> None:
    """Numeric(18, 4): 1e20 overflowed in Postgres; a typed figure is bounded to it."""
    r = await banking_client.post(
        "/api/v1/accounts",
        headers={"X-CSRF-Token": csrf_token},
        json={"display_name": "Cash", "manual_kind": "cash", "currency": "EUR", "amount": amount},
    )
    assert r.status_code == 422
    account = await _create_manual(banking_client, csrf_token)
    r = await banking_client.put(
        f"/api/v1/accounts/{account['id']}/balance",
        headers={"X-CSRF-Token": csrf_token},
        json={"amount": amount},
    )
    assert r.status_code == 422
