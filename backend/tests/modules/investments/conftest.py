from __future__ import annotations

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking.models import Account
from finpanel.modules.household.models import Household
from finpanel.modules.investments.models import Holding, Instrument


@pytest.fixture
async def account(household: Household, db: AsyncSession) -> Account:
    a = Account(
        household_id=household.id,
        kind="manual",
        manual_kind="broker_cash",
        display_name="Test broker",
        currency="EUR",
    )
    db.add(a)
    await db.flush()
    return a


@pytest.fixture
async def instrument(household: Household, db: AsyncSession) -> Instrument:
    i = Instrument(
        household_id=household.id,
        kind="etf",
        name="Example World ETF",
        symbol="EXW",
        exchange="AMS",
        currency="EUR",
    )
    db.add(i)
    await db.flush()
    return i


@pytest.fixture
async def holding(account: Account, instrument: Instrument, db: AsyncSession) -> Holding:
    h = Holding(account_id=account.id, instrument_id=instrument.id, source="manual")
    db.add(h)
    await db.flush()
    return h
