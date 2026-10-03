# `household` must be declared BEFORE `db` in every test signature in this package: fixtures
# tear down in reverse order and the household fixture's TRUNCATE needs the lock the db
# fixture's open transaction holds.
from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime
from decimal import Decimal

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking.models import Account, BankConnection, BankTransaction
from finpanel.modules.categories import service as categories
from finpanel.modules.household.models import Household

NOW = datetime(2026, 9, 30, 9, 0, tzinfo=UTC)


async def bank_account(
    household: Household, db: AsyncSession, *, name: str = "Current", uid: str = "uid-1"
) -> Account:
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
    account = Account(
        household_id=household.id,
        kind="bank",
        connection_id=connection.id,
        provider_uid=uid,
        identification_hash=f"hash-{uid}",
        display_name=name,
        currency="EUR",
    )
    db.add(account)
    await db.flush()
    return account


async def add_tx(
    db: AsyncSession,
    account: Account,
    amount: str,
    day: date,
    *,
    counterparty: str | None = "Corner Grocer",
    remittance: str | None = "COMPRA 4421 CORNER GROCER",
    status: str = "booked",
    currency: str = "EUR",
    **fields: object,
) -> BankTransaction:
    row = BankTransaction(
        household_id=account.household_id,
        account_id=account.id,
        dedupe_key=f"test:{uuid.uuid4()}",
        amount=Decimal(amount),
        currency=currency,
        status=status,
        booking_date=day if status == "booked" else None,
        effective_date=day,
        counterparty_name=counterparty,
        remittance_information=remittance,
        raw={},
        last_seen_at=NOW,
        **fields,
    )
    db.add(row)
    await db.flush()
    return row


async def category(
    db: AsyncSession, household: Household, name: str, kind: str = "expense"
) -> uuid.UUID:
    cat = await categories.create_category(
        db, household.id, household.id, name=name, emoji="🍽️", kind=kind, is_utility=False
    )
    return cat.id


@asynccontextmanager
async def committed(app: FastAPI) -> AsyncIterator[AsyncSession]:
    """A session whose writes are committed, so the app's own sessions can see them."""
    async with app.state.session_factory() as s:
        yield s
        await s.commit()


async def csrf(client: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": (await client.get("/api/v1/auth/session")).json()["csrf_token"]}
