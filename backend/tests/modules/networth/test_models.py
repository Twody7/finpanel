from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.household.models import Household
from finpanel.modules.networth.models import NetWorthItem, NetWorthValue


def _item(household: Household, kind: str = "property", liquid: bool = False) -> NetWorthItem:
    return NetWorthItem(
        household_id=household.id,
        name="Hillside flat",
        kind=kind,
        currency="EUR",
        liquid=liquid,
    )


async def test_liquid_only_on_owned_kinds(household: Household, db: AsyncSession) -> None:
    db.add(_item(household, "other_asset", liquid=True))
    await db.flush()
    db.add(_item(household, "loan", liquid=True))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_kind_must_be_one_of_the_six(household: Household, db: AsyncSession) -> None:
    db.add(_item(household, "boat"))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_one_value_per_day(household: Household, db: AsyncSession) -> None:
    item = _item(household)
    db.add(item)
    await db.flush()
    db.add(NetWorthValue(item_id=item.id, day=date(2026, 1, 1), amount=Decimal("100")))
    await db.flush()
    db.add(NetWorthValue(item_id=item.id, day=date(2026, 1, 1), amount=Decimal("200")))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_negative_amount_refused(household: Household, db: AsyncSession) -> None:
    item = _item(household)
    db.add(item)
    await db.flush()
    db.add(NetWorthValue(item_id=item.id, day=date(2026, 1, 1), amount=Decimal("-1")))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_deleting_item_deletes_values(household: Household, db: AsyncSession) -> None:
    item = _item(household)
    db.add(item)
    await db.flush()
    db.add(NetWorthValue(item_id=item.id, day=date(2026, 1, 1), amount=Decimal("100")))
    await db.flush()
    await db.delete(item)
    await db.flush()
    assert (await db.execute(select(func.count()).select_from(NetWorthValue))).scalar_one() == 0
