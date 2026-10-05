from __future__ import annotations

from datetime import date
from decimal import Decimal

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.expenses import summary
from finpanel.modules.expenses.models import ExpenseImport, ImportedMonthTotal
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, category, committed


def _d(v: str) -> Decimal:
    return Decimal(v)


async def test_month_summary(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        a = await bank_account(household, s)
        food = await category(s, household, "Food")
        salary = await category(s, household, "Salary", kind="income")
        cat = lambda c: dict(classification="categorised", category_id=c, triage_source="manual")  # noqa: E731
        await add_tx(s, a, "-40.10", date(2026, 9, 2), **cat(food))
        await add_tx(s, a, "-2.00", date(2026, 9, 3), **cat(food))
        await add_tx(s, a, "2950.00", date(2026, 9, 25), **cat(salary))
        await add_tx(
            s, a, "-500.00", date(2026, 9, 26), classification="transfer", triage_source="manual"
        )
        await add_tx(s, a, "-12.40", date(2026, 9, 27))
        await add_tx(s, a, "-84.20", date(2026, 9, 29), status="pending")
    body = (await logged_in.get("/api/v1/expenses/summary", params={"month": "2026-09"})).json()
    assert body["source"] == "live" and body["currency"] == "EUR"
    assert (_d(body["spent"]), _d(body["income"]), _d(body["net"])) == (
        _d("42.10"),
        _d("2950"),
        _d("2907.90"),
    )
    assert (body["booked"], body["sorted"], body["unsorted"]) == (5, 4, 1)
    assert (_d(body["unsorted_out_total"]), _d(body["pending_total"])) == (
        _d("12.40"),
        _d("-84.20"),
    )
    assert {c["category_id"]: _d(c["total"]) for c in body["categories"]} == {
        str(food): _d("-42.10"),
        str(salary): _d("2950"),
    }


async def test_imported_months_replace_live_data_in_the_year(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        a = await bank_account(household, s)
        food = await category(s, household, "Food")
        await add_tx(
            s,
            a,
            "-9.00",
            date(2026, 1, 10),
            classification="categorised",
            category_id=food,
            triage_source="manual",
        )
        await add_tx(
            s,
            a,
            "-5.00",
            date(2026, 2, 10),
            classification="categorised",
            category_id=food,
            triage_source="manual",
        )
        await add_tx(s, a, "-7.50", date(2026, 2, 12))  # unsorted outflow in a live month
        imp = ExpenseImport(household_id=household.id, file_name="2026.xlsx", year=2026)
        s.add(imp)
        await s.flush()
        s.add(
            ImportedMonthTotal(
                import_id=imp.id,
                household_id=household.id,
                month=date(2026, 1, 1),
                category_id=food,
                amount=Decimal("-300"),
                currency="EUR",
            )
        )
    year = (await logged_in.get("/api/v1/expenses/year", params={"year": 2026})).json()
    assert len(year["months"]) == 12
    jan, feb, mar = year["months"][:3]
    assert (jan["source"], _d(jan["spent"])) == ("imported", _d("300"))
    assert (feb["source"], _d(feb["spent"]), feb["sorted_count"]) == ("live", _d("5"), 1)
    assert mar["source"] == "empty"
    assert _d(feb["unsorted_out_total"]) == _d("7.50")
    assert _d(jan["unsorted_out_total"]) == _d("0") and _d(mar["unsorted_out_total"]) == _d("0")
    summary = (await logged_in.get("/api/v1/expenses/summary", params={"month": "2026-01"})).json()
    assert summary["source"] == "imported" and _d(summary["spent"]) == _d("300")


async def test_a_month_with_only_unsorted_entries_is_live_in_the_year(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        a = await bank_account(household, s)
        await add_tx(s, a, "-7.50", date(2026, 3, 12))
        await add_tx(
            s, a, "-500.00", date(2026, 3, 13), classification="transfer", triage_source="manual"
        )
        await add_tx(s, a, "-4.00", date(2026, 4, 2), status="pending")
    year = (await logged_in.get("/api/v1/expenses/year", params={"year": 2026})).json()
    mar, apr = year["months"][2:4]
    assert (mar["source"], _d(mar["spent"]), mar["categories"]) == ("live", _d("0"), [])
    assert _d(mar["unsorted_out_total"]) == _d("7.50")
    assert (apr["source"], _d(apr["unsorted_out_total"])) == ("empty", _d("0"))


async def test_month_is_required_and_validated(logged_in: httpx.AsyncClient) -> None:
    assert (await logged_in.get("/api/v1/expenses/summary")).status_code == 422
    assert (
        await logged_in.get("/api/v1/expenses/summary", params={"month": "2026-13"})
    ).status_code == 422


async def test_an_entry_moved_into_an_imported_month_does_not_change_it(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    power = await category(db, household, "Electricity")
    imp = ExpenseImport(household_id=household.id, file_name="2026.xlsx", year=2026)
    db.add(imp)
    await db.flush()
    db.add(
        ImportedMonthTotal(
            import_id=imp.id,
            household_id=household.id,
            month=date(2026, 5, 1),
            category_id=power,
            amount=Decimal("-70.0000"),
            currency="EUR",
        )
    )
    await add_tx(
        db,
        a,
        "-62.00",
        date(2026, 7, 12),
        classification="categorised",
        category_id=power,
        triage_source="manual",
        counts_in_month=date(2026, 5, 1),
        counts_in_source="manual",
    )
    may = await summary.month_summary(db, household.id, "2026-05")
    assert (may.source, may.spent) == ("imported", Decimal("70.0000"))
