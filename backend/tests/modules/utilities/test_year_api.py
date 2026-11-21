"""GET /utilities?year=. Names and figures are invented."""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from finpanel.modules.categories import service as categories
from finpanel.modules.expenses.models import ExpenseImport, ImportedMonthTotal
from finpanel.modules.household.models import Household
from finpanel.modules.utilities import router as utilities_router
from finpanel.modules.utilities.models import UtilityMonth
from tests.modules.expenses.conftest import add_tx, bank_account, committed

D = Decimal
TODAY = date(2026, 11, 9)


@pytest.fixture(autouse=True)
def _clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(utilities_router, "today", lambda: TODAY)


async def _utility(
    s: Any, household: Household, name: str, unit: str | None, kind: str = "expense"
) -> uuid.UUID:
    cat = await categories.create_category(
        s, household.id, household.id, name=name, emoji="💡", kind=kind, is_utility=False
    )
    if kind == "expense":
        await categories.update_category(s, household.id, cat.id, is_utility=True, unit=unit)
    return cat.id


async def _typed(
    s: Any,
    household: Household,
    cat: uuid.UUID,
    month: date,
    consumption: str | None,
    sheet: str | None = None,
    currency: str = "EUR",
) -> None:
    s.add(
        UtilityMonth(
            household_id=household.id,
            category_id=cat,
            month=month,
            consumption=D(consumption) if consumption else None,
            consumption_source="typed" if consumption else None,
            sheet_paid=D(sheet) if sheet else None,
            sheet_paid_currency=currency if sheet else None,
        )
    )


async def _import(s: Any, household: Household, cat: uuid.UUID, month: date, amount: str) -> None:
    imp = ExpenseImport(household_id=household.id, file_name="a.xlsx", year=month.year)
    s.add(imp)
    await s.flush()
    s.add(
        ImportedMonthTotal(
            import_id=imp.id,
            household_id=household.id,
            month=month,
            category_id=cat,
            amount=D(amount),
            currency="EUR",
        )
    )


async def _get(c: httpx.AsyncClient, year: int = 2026) -> dict[str, Any]:
    r = await c.get(f"/api/v1/utilities?year={year}")
    assert r.status_code == 200, r.text
    body: dict[str, Any] = r.json()
    return body


def _month(body: dict[str, Any], n: int, idx: int = 0) -> dict[str, Any]:
    out: dict[str, Any] = body["utilities"][idx]["months"][n - 1]
    return out


async def test_lists_expense_utilities_in_order_with_unit(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        await _utility(s, household, "Power", "kWh")
        await _utility(s, household, "Tap water", "m³")
    body = await _get(logged_in)
    assert body["currency"] == "EUR" and body["year"] == 2026
    assert body["current_month"] == "2026-11"
    assert [(u["name"], u["unit"]) for u in body["utilities"]] == [
        ("Power", "kWh"),
        ("Tap water", "m³"),
    ]
    assert [m["month"] for m in body["utilities"][0]["months"]] == [
        f"2026-{n:02d}" for n in range(1, 13)
    ]


async def test_non_utility_rows_ignored(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        await _utility(s, household, "Power", "kWh")
        await categories.create_category(
            s, household.id, household.id, name="Food", emoji="x", kind="expense", is_utility=False
        )
        await _utility(s, household, "Salary", None, kind="income")
    body = await _get(logged_in)
    assert [u["name"] for u in body["utilities"]] == ["Power"]


async def test_paid_from_live_expenses_by_counts_in_month(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        acc = await bank_account(household, s)
        await add_tx(
            s,
            acc,
            "-68.40",
            date(2026, 11, 12),
            category_id=cat,
            classification="categorised",
            counts_in_month=date(2026, 10, 1),
            counts_in_source="manual",
            triage_source="manual",
        )
    body = await _get(logged_in)
    oct_ = _month(body, 10)
    assert D(oct_["paid"]) == D("68.40") and oct_["paid_source"] == "expenses_live"
    nov = _month(body, 11)
    assert nov["paid"] is None and nov["paid_source"] is None


async def test_paid_from_expenses_import(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        await _import(s, household, cat, date(2026, 3, 1), "-45.5")
    m = _month(await _get(logged_in), 3)
    assert D(m["paid"]) == D("45.5") and m["paid_source"] == "expenses_imported"


async def test_sheet_paid_fills_empty_month(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        await _typed(s, household, cat, date(2026, 2, 1), "100", sheet="30")
    m = _month(await _get(logged_in), 2)
    assert D(m["paid"]) == 30 and m["paid_source"] == "sheet"
    assert D(m["per_unit"]) == D("0.3000")
    assert m["consumption_source"] == "typed"


async def test_sheet_paid_ignored_when_expenses_covers_month(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        other = await _utility(s, household, "Gas", "m³")
        await _typed(s, household, cat, date(2026, 2, 1), "100", sheet="30")
        # Covered by an import for another category: Power has no total there.
        await _import(s, household, other, date(2026, 2, 1), "-9")
    m = _month(await _get(logged_in), 2)
    assert m["paid"] is None and m["paid_source"] is None
    assert D(m["consumption"]) == 100


async def test_sheet_paid_in_other_currency_not_shown(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        await _typed(s, household, cat, date(2026, 2, 1), "100", sheet="30", currency="USD")
    m = _month(await _get(logged_in), 2)
    assert m["paid"] is None and m["paid_source"] is None


async def test_negative_paid_has_no_per_unit(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        await _typed(s, household, cat, date(2026, 4, 1), "100")
        await _import(s, household, cat, date(2026, 4, 1), "20")
    m = _month(await _get(logged_in), 4)
    assert D(m["paid"]) == -20 and m["per_unit"] is None


async def test_per_unit_and_changes(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        await _typed(s, household, cat, date(2025, 5, 1), "200", sheet="40")
        await _typed(s, household, cat, date(2026, 4, 1), "250", sheet="50")
        await _typed(s, household, cat, date(2026, 5, 1), "300", sheet="75")
    body = await _get(logged_in)
    m = _month(body, 5)
    assert D(m["per_unit"]) == D("0.2500")
    cc = m["consumption_changes"]
    assert cc["last_month"] == {"base": "250.0000", "pct": 20}
    assert cc["last_year"]["pct"] == 50
    assert D(cc["average"]["base"]) == D("225.0000") and cc["average"]["pct"] == 33
    assert cc["average_months"] == 2
    pc = m["per_unit_changes"]
    assert pc["last_month"]["pct"] == 25  # 0.25 vs 0.20
    assert pc["last_year"]["pct"] == 25
    u = body["utilities"][0]
    assert D(u["total_consumption"]) == 550 and D(u["average_consumption"]) == 275
    assert D(u["total_paid"]) == 125 and D(u["average_paid"]) == D("62.5")
    assert D(u["average_per_unit"]) == D("0.2273")  # 125 / 550
    assert _month(body, 1)["consumption_changes"] is None


async def test_january_compares_with_previous_december(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        await _typed(s, household, cat, date(2025, 12, 1), "100")
        await _typed(s, household, cat, date(2026, 1, 1), "110")
    jan = _month(await _get(logged_in), 1)
    assert jan["consumption_changes"]["last_month"] == {"base": "100.0000", "pct": 10}


async def test_future_months_empty(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        await _typed(s, household, cat, date(2026, 12, 1), "100", sheet="30")
        await _typed(s, household, cat, date(2026, 11, 1), "100")
    body = await _get(logged_in)
    dec = _month(body, 12)
    assert all(v is None for k, v in dec.items() if k != "month")
    assert _month(body, 11)["consumption"] is not None


async def test_years_range(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        await _utility(s, household, "Power", "kWh")
    assert (await _get(logged_in))["years"] == [2026]
    async with committed(app) as s:
        cat = (await categories.list_categories(s))[0].id
        await _typed(s, household, cat, date(2024, 6, 1), "10")
        acc = await bank_account(household, s)
        await add_tx(
            s,
            acc,
            "-5",
            date(2023, 3, 3),
            category_id=cat,
            classification="categorised",
            triage_source="manual",
        )
    assert (await _get(logged_in))["years"] == [2023, 2024, 2025, 2026]


async def test_archived_utility_hidden_and_back_on_restore(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        await _typed(s, household, cat, date(2026, 2, 1), "100")
    async with committed(app) as s:
        await categories.archive_category(s, household.id, cat)
    assert (await _get(logged_in))["utilities"] == []
    async with committed(app) as s:
        await categories.restore_category(s, household.id, cat)
    body = await _get(logged_in)
    assert [u["name"] for u in body["utilities"]] == ["Power"]
    assert D(_month(body, 2)["consumption"]) == 100


async def test_year_in_future_refused(household: Household, logged_in: httpx.AsyncClient) -> None:
    assert (await logged_in.get("/api/v1/utilities?year=2027")).status_code == 422
    assert (await logged_in.get("/api/v1/utilities?year=1999")).status_code == 422
    assert (await logged_in.get("/api/v1/utilities")).status_code == 200
