# `household` must be declared BEFORE `db` in every test signature in this package.
from __future__ import annotations

import uuid
from datetime import date

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import NotFound
from finpanel.modules.expenses import service
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account


async def test_one_entry_reads_as_it_does_in_the_list(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    row = await add_tx(
        db, a, "-3.50", date(2026, 9, 2), counterparty="Corner Bakery", remittance=None
    )
    one = await service.transaction_out(db, household.id, row.id)
    page = await service.transaction_page(
        db,
        household.id,
        month=None,
        view="all",
        category_id=None,
        account_id=None,
        rule_id=None,
        q=None,
        cursor=None,
        limit=10,
    )
    assert one == page.items[0]
    assert (one.source, one.search_text) == ("bank", "Corner Bakery")
    with pytest.raises(NotFound):
        await service.transaction_out(db, household.id, uuid.uuid4())
