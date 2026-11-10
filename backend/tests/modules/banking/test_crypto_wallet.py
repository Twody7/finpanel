"""A crypto wallet: a manual account that holds coins, never money. It is created with no
balance, and every path that would write one refuses it, so it drops out of every cash figure
by construction. Every name and figure is invented.

Every test lists `household` before `db`: the household fixture's TRUNCATE waits on the db
fixture's open transaction, so the other order deadlocks the teardown.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Conflict
from finpanel.modules.banking import service
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.banking.models import Account, AccountBalance
from finpanel.modules.household.models import Household

ACTOR = uuid.uuid4()
WALLET_CASH = "A crypto wallet holds coins, not money: record them on Investments"
WALLET_SENT_MONEY = (
    "A crypto wallet holds coins, not money: leave out the currency and opening balance"
)
OTHER_NEEDS_MONEY = "Choose a currency and enter the opening balance"


async def _post(client: httpx.AsyncClient, csrf: str, body: dict[str, object]) -> httpx.Response:
    return await client.post("/api/v1/accounts", headers={"X-CSRF-Token": csrf}, json=body)


async def _wallet(db: AsyncSession, household: Household, name: str = "Hardware wallet") -> Account:
    return await service.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name=name,
        manual_kind="crypto_wallet",
    )


async def _balance_rows(db: AsyncSession, account: Account) -> int:
    return int(
        (
            await db.execute(
                select(func.count())
                .select_from(AccountBalance)
                .where(AccountBalance.account_id == account.id)
            )
        ).scalar_one()
    )


def _detail(r: httpx.Response) -> str:
    body = r.json()
    detail = body.get("detail")
    if isinstance(detail, list):
        return " ".join(str(d.get("msg")) for d in detail)
    return str(detail)


async def test_creating_a_wallet_stores_the_base_currency_and_no_balance(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    r = await _post(
        banking_client,
        csrf_token,
        {"display_name": "Hardware wallet", "manual_kind": "crypto_wallet"},
    )
    assert r.status_code == 201, r.text
    wallet = r.json()
    assert wallet["kind"] == "manual" and wallet["manual_kind"] == "crypto_wallet"
    # The household's base currency at creation (EUR by default): never empty, never shown.
    assert wallet["currency"] == "EUR"
    assert wallet["balance"] is None
    assert wallet["in_expenses"] is False
    async with app.state.session_factory() as s:
        count = (await s.execute(select(func.count()).select_from(AccountBalance))).scalar_one()
    assert count == 0


@pytest.mark.parametrize(
    "extra",
    [{"currency": "EUR"}, {"amount": "0"}, {"currency": "EUR", "amount": "10.00"}],
)
async def test_a_wallet_sent_with_a_currency_or_an_amount_is_refused(
    banking_client: httpx.AsyncClient, csrf_token: str, extra: dict[str, object]
) -> None:
    body: dict[str, object] = {"display_name": "Hardware wallet", "manual_kind": "crypto_wallet"}
    body.update(extra)
    r = await _post(banking_client, csrf_token, body)
    assert r.status_code == 422
    assert WALLET_SENT_MONEY in _detail(r)


@pytest.mark.parametrize("kind", ["broker_cash", "exchange_cash", "cash", "other"])
@pytest.mark.parametrize("missing", ["currency", "amount"])
async def test_any_other_type_still_needs_its_currency_and_opening_balance(
    banking_client: httpx.AsyncClient, csrf_token: str, kind: str, missing: str
) -> None:
    body: dict[str, object] = {
        "display_name": "Somewhere",
        "manual_kind": kind,
        "currency": "EUR",
        "amount": "12.50",
    }
    del body[missing]
    r = await _post(banking_client, csrf_token, body)
    assert r.status_code == 422
    assert OTHER_NEEDS_MONEY in _detail(r)


@pytest.mark.parametrize("kind", ["broker_cash", "exchange_cash", "cash", "other"])
async def test_existing_manual_kinds_are_unchanged(
    banking_client: httpx.AsyncClient, csrf_token: str, kind: str
) -> None:
    r = await _post(
        banking_client,
        csrf_token,
        {"display_name": "Somewhere", "manual_kind": kind, "currency": "usd", "amount": "12.50"},
    )
    assert r.status_code == 201, r.text
    account = r.json()
    assert account["manual_kind"] == kind and account["currency"] == "USD"
    assert account["balance"]["amount"] == "12.5000"
    assert account["in_expenses"] is True


async def test_a_wallet_balance_put_is_refused(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    wallet = (
        await _post(
            banking_client,
            csrf_token,
            {"display_name": "Hardware wallet", "manual_kind": "crypto_wallet"},
        )
    ).json()
    r = await banking_client.put(
        f"/api/v1/accounts/{wallet['id']}/balance",
        headers={"X-CSRF-Token": csrf_token},
        json={"amount": "100.00"},
    )
    assert r.status_code == 409
    assert r.json()["detail"] == WALLET_CASH
    async with app.state.session_factory() as s:
        count = (await s.execute(select(func.count()).select_from(AccountBalance))).scalar_one()
    assert count == 0


async def test_every_balance_write_on_a_wallet_is_refused(
    household: Household, db: AsyncSession
) -> None:
    wallet = await _wallet(db, household)
    with pytest.raises(Conflict) as refused:
        await service.set_manual_balance(db, ACTOR, wallet.id, household.id, Decimal("5"))
    assert refused.value.detail == WALLET_CASH
    with pytest.raises(Conflict) as refused:
        await service.adjust_manual_balance(
            db, ACTOR, wallet.id, household.id, Decimal("5"), reason="investments.sell"
        )
    assert refused.value.detail == WALLET_CASH
    with pytest.raises(Conflict):
        await service.record_provider_balance(db, wallet.id, household.id, Decimal("5"))
    assert await _balance_rows(db, wallet) == 0


async def test_a_wallet_never_shows_in_expenses(
    banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    wallet = (
        await _post(
            banking_client,
            csrf_token,
            {"display_name": "Hardware wallet", "manual_kind": "crypto_wallet"},
        )
    ).json()
    r = await banking_client.patch(
        f"/api/v1/accounts/{wallet['id']}",
        headers={"X-CSRF-Token": csrf_token},
        json={"in_expenses": True},
    )
    assert r.status_code == 409
    assert r.json()["detail"] == "A crypto wallet has no entries for Expenses"
    # Switching it off, or renaming it, is fine.
    r = await banking_client.patch(
        f"/api/v1/accounts/{wallet['id']}",
        headers={"X-CSRF-Token": csrf_token},
        json={"in_expenses": False, "display_name": "Cold storage"},
    )
    assert r.status_code == 200 and r.json()["display_name"] == "Cold storage"
    assert r.json()["in_expenses"] is False


async def test_the_plan_turning_expenses_on_leaves_a_wallet_out(
    household: Household, db: AsyncSession
) -> None:
    wallet = await _wallet(db, household)
    await service.set_in_expenses(db, wallet, True)
    stored = (
        await db.execute(select(Account.in_expenses).where(Account.id == wallet.id))
    ).scalar_one()
    assert stored is False


async def test_no_entry_is_added_to_a_wallet_by_hand(
    household: Household, db: AsyncSession
) -> None:
    wallet = await _wallet(db, household)
    with pytest.raises(Conflict) as refused:
        await tx.create_manual(
            db,
            household.id,
            wallet.id,
            tx.ManualFields(date(2026, 11, 1), Decimal("-10"), "Corner cafe"),
        )
    assert refused.value.detail == "A crypto wallet has no entries: record its coins on Investments"


async def test_a_wallet_counts_in_no_balance_sum(household: Household, db: AsyncSession) -> None:
    cash = await service.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name="Kitchen jar",
        manual_kind="cash",
        currency="EUR",
        amount=Decimal("40"),
    )
    wallet = await _wallet(db, household)
    now = await service.household_balances_now(db, household.id)
    assert [b.account_id for b in now] == [cash.id]
    as_of = await service.balances_as_of(db, household.id, date(2099, 1, 1))
    assert [b.account_id for b in as_of] == [cash.id]
    rows = {r.account.id: r for r in await service.list_accounts(db, household.id)}
    assert rows[wallet.id].balance is None


async def test_a_wallet_is_created_in_todays_base_currency(
    household: Household, db: AsyncSession
) -> None:
    household.base_currency = "GBP"
    await db.merge(household)
    await db.flush()
    wallet = await _wallet(db, household)
    assert wallet.currency == "GBP" and wallet.in_expenses is False
