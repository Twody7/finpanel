"""What investments exposes for net worth. Every figure is invented."""

from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments import service, valuation
from finpanel.modules.investments.models import (
    Holding,
    Instrument,
    InvestmentMonthClose,
    LedgerEntry,
    Price,
    ValuationSnapshot,
)
from tests.modules.investments.conftest import FakePricing

D = Decimal
TODAY = date(2026, 10, 23)


@pytest.fixture(autouse=True)
def _today(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(valuation, "today", lambda: TODAY)


def _snapshot(
    household: Household, day: date, owner: object = None, value: str = "10"
) -> ValuationSnapshot:
    return ValuationSnapshot(
        household_id=household.id,
        owner_child_id=owner,
        day=day,
        value=D(value),
        currency="EUR",
        added=D("0"),
        by_kind={},
        missing=0,
    )


async def test_month_close_values(household: Household, db: AsyncSession) -> None:
    assert await service.month_close_values(db, household.id) == {}
    for month, value in ((date(2026, 8, 1), "100.5"), (date(2026, 9, 1), "120")):
        db.add(
            InvestmentMonthClose(
                household_id=household.id, month=month, value=D(value), currency="EUR"
            )
        )
    await db.flush()
    assert await service.month_close_values(db, household.id) == {
        date(2026, 8, 1): (D("100.5"), "EUR"),
        date(2026, 9, 1): (D("120"), "EUR"),
    }


async def test_first_snapshot_day_ignores_children(household: Household, db: AsyncSession) -> None:
    assert await service.first_snapshot_day(db, household.id) is None
    child = HouseholdChild(household_id=household.id, name="Kiddo")
    db.add(child)
    await db.flush()
    db.add(_snapshot(household, date(2026, 3, 1), child.id))
    db.add(_snapshot(household, date(2026, 6, 15)))
    db.add(_snapshot(household, date(2026, 7, 1)))
    await db.flush()
    assert await service.first_snapshot_day(db, household.id) == date(2026, 6, 15)


async def test_first_snapshot_day_skips_the_backfills_zero_days(
    household: Household, db: AsyncSession
) -> None:
    # The backfill values every day back to 31 December, before anything was held: zero.
    for day in (date(2025, 12, 31), date(2026, 3, 1), date(2026, 6, 14)):
        db.add(_snapshot(household, day, value="0"))
    db.add(_snapshot(household, date(2026, 6, 15)))
    await db.flush()
    assert await service.first_snapshot_day(db, household.id) == date(2026, 6, 15)


async def test_first_snapshot_day_is_none_with_only_zero_days(
    household: Household, db: AsyncSession
) -> None:
    db.add(_snapshot(household, date(2025, 12, 31), value="0"))
    await db.flush()
    assert await service.first_snapshot_day(db, household.id) is None


async def test_household_value_matches_overview_worth(
    household: Household,
    db: AsyncSession,
    holding: Holding,
    instrument: Instrument,
    fake_pricing: FakePricing,
) -> None:
    db.add(
        LedgerEntry(
            holding_id=holding.id,
            owner_child_id=None,
            day=date(2026, 9, 1),
            type="buy",
            units=D("3"),
            source="manual",
        )
    )
    for day, price, as_of_hour in ((TODAY, "10", 12), (date(2026, 10, 24), "12", 1)):
        db.add(
            Price(
                instrument_id=instrument.id,
                as_of=datetime(day.year, day.month, day.day, as_of_hour, tzinfo=UTC),
                day=day,
                price=D(price),
                currency="EUR",
                provider="yahoo",
                is_close=True,
            )
        )
    await db.flush()
    assert await service.household_value(db, household.id, TODAY, live=False) == D("30")
    assert await service.household_value(db, household.id, TODAY, live=True) == D("36")
    worth = await valuation.value_on(db, household.id, None, TODAY)
    assert await service.household_value(db, household.id, TODAY, live=False) == worth.value


async def test_rate_is_the_ecbs(household: Household, db: AsyncSession) -> None:
    assert await service.rate(db, TODAY, "EUR", "EUR") == D(1)
    assert await service.rate(db, TODAY, "EUR", "USD") is None
