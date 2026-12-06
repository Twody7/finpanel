"""PUT /utilities/{category_id}/months/{YYYY-MM}. Names and figures are invented."""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.modules.categories.models import Category
from finpanel.modules.household.models import Household
from finpanel.modules.utilities import router as utilities_router
from finpanel.modules.utilities.models import UtilityMonth
from tests.modules.expenses.conftest import committed, csrf
from tests.modules.utilities.test_year_api import TODAY, _get, _month, _typed, _utility

D = Decimal


@pytest.fixture(autouse=True)
def _clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(utilities_router, "today", lambda: TODAY)


async def _put(c: httpx.AsyncClient, cat: uuid.UUID, month: str, value: Any) -> httpx.Response:
    return await c.put(
        f"/api/v1/utilities/{cat}/months/{month}",
        json={"consumption": value},
        headers=await csrf(c),
    )


async def _rows(app: FastAPI) -> list[UtilityMonth]:
    async with committed(app) as s:
        return list((await s.execute(select(UtilityMonth))).scalars())


async def test_set_then_read_back(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    r = await _put(logged_in, cat, "2026-03", "123.5")
    assert r.status_code == 204, r.text
    m = _month(await _get(logged_in), 3)
    assert D(m["consumption"]) == D("123.5") and m["consumption_source"] == "typed"


async def test_typing_over_import_becomes_typed(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        s.add(
            UtilityMonth(
                household_id=household.id,
                category_id=cat,
                month=date(2026, 3, 1),
                consumption=D("50"),
                consumption_source="import",
            )
        )
    assert (await _put(logged_in, cat, "2026-03", 60)).status_code == 204
    m = _month(await _get(logged_in), 3)
    assert D(m["consumption"]) == 60 and m["consumption_source"] == "typed"


async def test_clear_keeps_row_with_sheet_paid(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        await _typed(s, household, cat, date(2026, 2, 1), "100", sheet="30")
    assert (await _put(logged_in, cat, "2026-02", None)).status_code == 204
    (row,) = await _rows(app)
    assert row.consumption is None and row.consumption_source is None
    assert row.sheet_paid == D("30")


async def test_clear_deletes_empty_row(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        await _typed(s, household, cat, date(2026, 2, 1), "100")
    assert (await _put(logged_in, cat, "2026-02", None)).status_code == 204
    assert await _rows(app) == []


async def test_clear_without_row_is_fine(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    assert (await _put(logged_in, cat, "2026-02", None)).status_code == 204


async def test_zero_allowed(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    assert (await _put(logged_in, cat, "2026-04", "0")).status_code == 204
    m = _month(await _get(logged_in), 4)
    assert D(m["consumption"]) == 0 and m["consumption_source"] == "typed"


async def test_negative_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    assert (await _put(logged_in, cat, "2026-04", "-1")).status_code == 422


async def test_too_large_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    assert (await _put(logged_in, cat, "2026-04", "100000000000000")).status_code == 422


async def test_five_decimals_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    r = await _put(logged_in, cat, "2026-04", "1.00001")
    assert r.status_code == 422 and "at most 4 decimals" in r.text
    assert (await _put(logged_in, cat, "2026-04", "1.0001")).status_code == 204


async def test_future_month_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    assert (await _put(logged_in, cat, "2026-12", "5")).status_code == 422
    assert await _rows(app) == []


async def test_current_month_allowed(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    assert (await _put(logged_in, cat, "2026-11", "5")).status_code == 204


async def test_no_unit_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", None)
    assert (await _put(logged_in, cat, "2026-03", "5")).status_code == 409


async def test_not_utility_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        c = await s.get(Category, cat)
        assert c is not None
        c.is_utility = False
    assert (await _put(logged_in, cat, "2026-03", "5")).status_code == 409


async def test_income_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Salary", None, kind="income")
    assert (await _put(logged_in, cat, "2026-03", "5")).status_code == 409


async def test_archived_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        c = await s.get(Category, cat)
        assert c is not None
        c.archived_at = date(2026, 1, 1)  # type: ignore[assignment]
    assert (await _put(logged_in, cat, "2026-03", "5")).status_code == 409


async def test_unknown_category_404(logged_in: httpx.AsyncClient) -> None:
    assert (await _put(logged_in, uuid.uuid4(), "2026-03", "5")).status_code == 404


@pytest.mark.parametrize("month", ["0000-01", "9999-12"])
async def test_a_month_no_calendar_reaches_is_a_422(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient, month: str
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    r = await _put(logged_in, cat, month, "1")
    assert r.status_code == 422
