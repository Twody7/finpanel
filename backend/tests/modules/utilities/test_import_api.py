"""POST /utilities/import/preview and /commit. Names and figures are invented."""

from __future__ import annotations

import io
import uuid
from datetime import date
from decimal import Decimal
from typing import Any

import httpx
import openpyxl
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core.audit import AuditLog
from finpanel.modules.categories import service as categories
from finpanel.modules.household.models import Household
from finpanel.modules.utilities import router as utilities_router
from finpanel.modules.utilities.models import UtilityMonth
from tests.modules.expenses.conftest import committed, csrf
from tests.modules.utilities.test_year_api import TODAY, _typed, _utility

D = Decimal
PREVIEW = "/api/v1/utilities/import/preview"
COMMIT = "/api/v1/utilities/import/commit"


@pytest.fixture(autouse=True)
def _clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(utilities_router, "today", lambda: TODAY)


def _workbook() -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Power"
    ws.append(["", "Jan", "Feb"])
    ws.append(["Used", "12,3456", 20])
    ws.append(["Paid", "5,5", 7])
    wb.create_sheet("Notes").append(["hello"])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def _preview(c: httpx.AsyncClient) -> httpx.Response:
    return await c.post(
        PREVIEW,
        headers=await csrf(c),
        data={"decimal_separator": ","},
        files={"file": ("2026.xlsx", _workbook(), "x/y")},
    )


async def _commit(
    c: httpx.AsyncClient,
    sheets: list[dict[str, Any]],
    *,
    year: int = 2026,
    dry_run: bool = False,
) -> httpx.Response:
    return await c.post(
        COMMIT,
        headers=await csrf(c),
        json={"file_name": "2026.xlsx", "year": year, "sheets": sheets, "dry_run": dry_run},
    )


def _sheet(cat: uuid.UUID, consumption: dict[int, str], paid: dict[int, str]) -> dict[str, Any]:
    return {
        "sheet": "Power",
        "category_id": str(cat),
        "consumption": {str(k): v for k, v in consumption.items()},
        "paid": {str(k): v for k, v in paid.items()},
    }


async def _rows(app: FastAPI) -> dict[date, UtilityMonth]:
    async with committed(app) as s:
        return {r.month: r for r in (await s.execute(select(UtilityMonth))).scalars()}


async def test_preview_suggests_utility_by_sheet_name(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    r = await _preview(logged_in)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["suggested"] == {"Power": str(cat), "Notes": None}
    assert [s["name"] for s in body["sheets"]] == ["Power", "Notes"]
    assert all(ln["suggested_category_id"] is None for s in body["sheets"] for ln in s["lines"])


async def test_preview_keeps_four_decimals(logged_in: httpx.AsyncClient) -> None:
    body = (await _preview(logged_in)).json()
    used = next(ln for ln in body["sheets"][0]["lines"] if ln["label"] == "Used")
    assert D(used["values"]["1"]) == D("12.3456")


async def test_dry_run_lists_changes_and_writes_nothing(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        await _typed(s, household, cat, date(2026, 1, 1), "10")
        await _typed(s, household, cat, date(2026, 2, 1), "20", sheet="7")
    before = await _rows(app)
    r = await _commit(
        logged_in, [_sheet(cat, {1: "12.5", 2: "20"}, {1: "5", 2: "7"})], dry_run=True
    )
    assert r.status_code == 200, r.text
    body = r.json()
    got = {(c["month"], c["field"]): c for c in body["changes"]}
    # Feb's values equal what is stored: not a change.
    assert set(got) == {("2026-01", "consumption"), ("2026-01", "paid")}
    c = got[("2026-01", "consumption")]
    assert (D(c["old"]), D(c["new"]), c["replaces_typed"]) == (D("10"), D("12.5"), True)
    assert got[("2026-01", "paid")]["old"] is None
    assert body["written"] == 2
    after = await _rows(app)
    assert {k: (v.consumption, v.sheet_paid) for k, v in after.items()} == {
        k: (v.consumption, v.sheet_paid) for k, v in before.items()
    }
    async with committed(app) as s:
        assert not (
            await s.execute(select(AuditLog).where(AuditLog.action == "utilities.imported"))
        ).all()


async def test_commit_writes_consumption_and_sheet_paid(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    r = await _commit(logged_in, [_sheet(cat, {1: "12.3456", 2: "0"}, {1: "5.5", 3: "-2"})])
    assert r.status_code == 201, r.text
    assert r.json()["year"] == 2026 and len(r.json()["changes"]) == 4
    rows = await _rows(app)
    jan = rows[date(2026, 1, 1)]
    assert (jan.consumption, jan.consumption_source) == (D("12.3456"), "import")
    assert (jan.sheet_paid, jan.sheet_paid_currency) == (D("5.5"), household.base_currency)
    assert rows[date(2026, 2, 1)].consumption == 0
    assert rows[date(2026, 3, 1)].sheet_paid == D("-2")
    assert rows[date(2026, 3, 1)].consumption is None


async def test_empty_cell_never_clears(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        await _typed(s, household, cat, date(2026, 1, 1), "10", sheet="4")
    r = await _commit(logged_in, [_sheet(cat, {}, {1: "9"})])
    assert r.status_code == 201, r.text
    jan = (await _rows(app))[date(2026, 1, 1)]
    assert (jan.consumption, jan.consumption_source, jan.sheet_paid) == (D("10"), "typed", D("9"))


async def test_replacing_typed_reading_flagged(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
        await _typed(s, household, cat, date(2026, 1, 1), "10")
    r = await _commit(logged_in, [_sheet(cat, {1: "11"}, {})])
    (change,) = r.json()["changes"]
    assert change["replaces_typed"] is True and D(change["old"]) == 10
    assert (await _rows(app))[date(2026, 1, 1)].consumption_source == "import"
    # An imported reading replaced again is not "typed".
    r = await _commit(logged_in, [_sheet(cat, {1: "12"}, {})])
    assert r.json()["changes"][0]["replaces_typed"] is False


@pytest.mark.parametrize(
    ("year", "consumption", "expected"),
    [
        (2024, {1: "1"}, 422),  # before last year
        (2026, {12: "1"}, 422),  # after this month (today is in November)
        (2026, {13: "1"}, 422),
        (2026, {1: "-1"}, 422),
        (2026, {1: "1e14"}, 422),
        # Under 1e14 as sent, 1e14 once rounded to four places: refused, never a 500.
        (2026, {1: "99999999999999.99995"}, 422),
        # The largest value Numeric(18,4) holds is written.
        (2026, {1: "99999999999999.9999"}, 201),
    ],
)
async def test_refusals(
    app: FastAPI,
    household: Household,
    logged_in: httpx.AsyncClient,
    year: int,
    consumption: dict[int, str],
    expected: int,
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    r = await _commit(logged_in, [_sheet(cat, consumption, {})], year=year)
    assert r.status_code == expected, r.text
    if expected == 422:
        assert await _rows(app) == {}


async def test_paid_rounding_past_the_column_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    r = await _commit(logged_in, [_sheet(cat, {}, {1: "-99999999999999.99995"})])
    assert r.status_code == 422, r.text
    assert await _rows(app) == {}


async def test_year_before_last_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    assert (await _commit(logged_in, [_sheet(cat, {1: "1"}, {})], year=2024)).status_code == 422
    assert (await _commit(logged_in, [_sheet(cat, {1: "1"}, {})], year=2025)).status_code == 201


async def test_future_month_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    assert (await _commit(logged_in, [_sheet(cat, {}, {12: "1"})])).status_code == 422
    assert (await _commit(logged_in, [_sheet(cat, {}, {11: "1"})])).status_code == 201


async def test_negative_consumption_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    assert (await _commit(logged_in, [_sheet(cat, {1: "-0.1"}, {})])).status_code == 422


async def test_nothing_to_write_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    assert (await _commit(logged_in, [_sheet(cat, {}, {})])).status_code == 422


async def test_same_utility_twice_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    one, two = _sheet(cat, {1: "1"}, {}), _sheet(cat, {2: "1"}, {})
    two["sheet"] = "Other"
    r = await _commit(logged_in, [one, two])
    assert r.status_code == 409 and "Power" in r.json()["detail"]


async def test_income_non_utility_archived_and_unknown_categories_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        income = await _utility(s, household, "Feed-in", None, kind="income")
        plain = await categories.create_category(
            s, household.id, household.id, name="Food", emoji="x", kind="expense", is_utility=False
        )
        archived = await _utility(s, household, "Old power", "kWh")
        await categories.archive_category(s, household.id, archived)
    for cat in (income, plain.id, archived):
        r = await _commit(logged_in, [_sheet(cat, {}, {1: "1"})])
        assert r.status_code == 409, r.text
    assert await _rows(app) == {}
    assert (await _commit(logged_in, [_sheet(uuid.uuid4(), {}, {1: "1"})])).status_code == 404


async def test_no_unit_refused_for_consumption_but_paid_only_ok(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Gas", None)
    r = await _commit(logged_in, [_sheet(cat, {1: "1"}, {})])
    assert r.status_code == 409 and "Add a unit to Gas first" in r.json()["detail"]
    assert (await _commit(logged_in, [_sheet(cat, {}, {1: "3"})])).status_code == 201
    assert (await _rows(app))[date(2026, 1, 1)].sheet_paid == D("3")


async def test_audited(app: FastAPI, household: Household, logged_in: httpx.AsyncClient) -> None:
    async with committed(app) as s:
        cat = await _utility(s, household, "Power", "kWh")
    await _commit(logged_in, [_sheet(cat, {1: "123.5", 2: "1"}, {1: "9.99"})])
    async with committed(app) as s:
        (entry,) = (
            (await s.execute(select(AuditLog).where(AuditLog.action == "utilities.imported")))
            .scalars()
            .all()
        )
    assert entry.metadata_ == {
        "file_name": "2026.xlsx",
        "year": 2026,
        "utilities": 1,
        "months": 2,
    }
