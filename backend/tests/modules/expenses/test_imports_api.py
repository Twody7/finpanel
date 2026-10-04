from __future__ import annotations

import io
from datetime import date
from decimal import Decimal

import httpx
import openpyxl
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core.audit import AuditLog
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, category, committed, csrf


def _workbook() -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Resumo"
    ws.append(["Categoria", "Jan", "Fev"])
    ws.append(["food", 100, 110])
    ws.append(["Total", 100, 110])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def test_preview_suggests_categories_and_skips_totals(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        food = await category(s, household, "Food")
    h = await csrf(logged_in)
    r = await logged_in.post(
        "/api/v1/expenses/import/preview",
        headers=h,
        files={
            "file": (
                "2026.xlsx",
                _workbook(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
    )
    assert r.status_code == 200
    sheet = r.json()["sheets"][0]
    assert sheet["lines"][0]["suggested_category_id"] == str(food)
    assert sheet["lines"][1]["suggested_skip"] is True
    assert Decimal(sheet["lines"][0]["values"]["1"]) == Decimal("100")


async def test_preview_errors_are_422_with_a_plain_message(
    logged_in: httpx.AsyncClient,
) -> None:
    h = await csrf(logged_in)
    r = await logged_in.post(
        "/api/v1/expenses/import/preview",
        headers=h,
        files={"file": ("a.xlsx", b"nope", "application/octet-stream")},
    )
    assert r.status_code == 422
    assert "Couldn't read" in r.json()["detail"]


async def test_preview_rejects_oversized_uploads_with_a_plain_message(
    logged_in: httpx.AsyncClient,
) -> None:
    h = await csrf(logged_in)
    r = await logged_in.post(
        "/api/v1/expenses/import/preview",
        headers=h,
        files={"file": ("big.csv", b"a;b\n" + b"x" * (1024 * 1024 + 10), "text/csv")},
    )
    assert r.status_code == 422
    assert r.json()["detail"] == "The file is larger than 1 MB"


async def test_preview_rejects_bad_orientation_choices(logged_in: httpx.AsyncClient) -> None:
    h = await csrf(logged_in)
    for bad in ("not json", '["columns"]', '{"Resumo": "diagonal"}'):
        r = await logged_in.post(
            "/api/v1/expenses/import/preview",
            headers=h,
            data={"orientations": bad},
            files={"file": ("a.xlsx", _workbook(), "application/octet-stream")},
        )
        assert r.status_code == 422, bad


async def test_import_writes_and_replaces_month_totals(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        food = await category(s, household, "Food")
        salary = await category(s, household, "Salary", kind="income")
    h = await csrf(logged_in)
    body = {
        "file_name": "2026.xlsx",
        "year": 2025,
        "months": [1, 2],
        "lines": [
            {
                "sheet": "Resumo",
                "label": "Food",
                "category_id": str(food),
                "values": {"1": "100.00", "2": "110"},
            },
            {
                "sheet": "Resumo",
                "label": "Groceries",
                "category_id": str(food),
                "values": {"1": "5"},
            },
            {
                "sheet": "Resumo",
                "label": "Salary",
                "category_id": str(salary),
                "values": {"1": "2950"},
            },
        ],
    }
    first = await logged_in.post("/api/v1/expenses/import", headers=h, json=body)
    assert first.status_code == 201
    assert first.json()["months"] == [1, 2]
    year = (await logged_in.get("/api/v1/expenses/year", params={"year": 2025})).json()
    assert Decimal(year["months"][0]["spent"]) == Decimal("105")
    assert Decimal(year["months"][0]["income"]) == Decimal("2950")
    # Re-importing January's Food replaces that one figure; Salary and February stay with
    # the first import.
    again = dict(body, months=[1], lines=[dict(body["lines"][0], values={"1": "90"})])
    await logged_in.post("/api/v1/expenses/import", headers=h, json=again)
    year = (await logged_in.get("/api/v1/expenses/year", params={"year": 2025})).json()
    assert Decimal(year["months"][0]["spent"]) == Decimal("90")
    # An import is a one-off step, not a thing that stays: there is no list, and no undo.
    assert (await logged_in.get("/api/v1/expenses/imports")).status_code == 404
    async with app.state.session_factory() as s:
        audit = (
            (await s.execute(select(AuditLog).where(AuditLog.action == "expenses.imported")))
            .scalars()
            .all()
        )
    assert len(audit) == 2 and "90" not in str(audit[-1].metadata_)
    assert audit[-1].metadata_["file_name"] == "2026.xlsx"


async def test_import_refusals(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        food = await category(s, household, "Food")
    h = await csrf(logged_in)
    line = {"sheet": "A", "label": "Food", "category_id": str(food), "values": {"1": "1"}}
    two_sheets = {
        "file_name": "x.xlsx",
        "year": 2025,
        "months": [1],
        "lines": [line, dict(line, sheet="B")],
    }
    r = await logged_in.post("/api/v1/expenses/import", headers=h, json=two_sheets)
    assert r.status_code == 409 and "Food" in r.json()["detail"]
    future = {
        "file_name": "x.xlsx",
        "year": date.today().year + 1,
        "months": [1],
        "lines": [line],
    }
    assert (
        await logged_in.post("/api/v1/expenses/import", headers=h, json=future)
    ).status_code == 422
    fractional = {
        "file_name": "x.xlsx",
        "year": 2025,
        "months": [1],
        "lines": [dict(line, values={"1": "1.234"})],
    }
    assert (
        await logged_in.post("/api/v1/expenses/import", headers=h, json=fractional)
    ).status_code == 422
    # Lines that only carry months the user did not tick leave nothing to import.
    empty = {"file_name": "x.xlsx", "year": 2025, "months": [2], "lines": [line]}
    assert (
        await logged_in.post("/api/v1/expenses/import", headers=h, json=empty)
    ).status_code == 422


async def test_import_rejects_out_of_range_amounts(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        food = await category(s, household, "Food")
    h = await csrf(logged_in)
    line = {"sheet": "A", "label": "Food", "category_id": str(food)}
    for huge in ("1e27", "1e40", "1000000000000"):
        body = {
            "file_name": "x.xlsx",
            "year": 2025,
            "months": [1],
            "lines": [dict(line, values={"1": huge})],
        }
        r = await logged_in.post("/api/v1/expenses/import", headers=h, json=body)
        assert r.status_code == 422, huge


async def test_import_rejects_summed_totals_too_large_to_store(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        food = await category(s, household, "Food")
    h = await csrf(logged_in)
    lines = [
        {
            "sheet": "A",
            "label": f"L{i}",
            "category_id": str(food),
            "values": {"1": "999999999999.99"},
        }
        for i in range(101)
    ]
    body = {"file_name": "x.xlsx", "year": 2025, "months": [1], "lines": lines}
    r = await logged_in.post("/api/v1/expenses/import", headers=h, json=body)
    assert r.status_code == 422
    assert r.json()["detail"] == "An imported total is too large"


async def test_import_sums_two_rows_with_the_same_sheet_and_label(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        food = await category(s, household, "Food")
    h = await csrf(logged_in)
    first = {"sheet": "A", "label": "Outros", "category_id": str(food), "values": {"1": "10"}}
    second = {"sheet": "A", "label": "Outros", "category_id": str(food), "values": {"1": "5"}}
    body = {"file_name": "x.xlsx", "year": 2025, "months": [1], "lines": [first, second]}
    r = await logged_in.post("/api/v1/expenses/import", headers=h, json=body)
    assert r.status_code == 201
    year = (await logged_in.get("/api/v1/expenses/year", params={"year": 2025})).json()
    assert Decimal(year["months"][0]["spent"]) == Decimal("15")


async def test_importing_a_month_deletes_its_bank_transactions(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    from finpanel.modules.banking import transaction_service as tx
    from finpanel.modules.banking.models import BankTransaction

    async with committed(app) as s:
        food = await category(s, household, "Food")
        cgd = await bank_account(household, s, uid="u1")
        rev = await bank_account(household, s, uid="u2")
        await add_tx(s, cgd, "-10.00", date(2025, 1, 10))
        jan_out = await add_tx(s, cgd, "-500.00", date(2025, 1, 31), counterparty=None)
        mar_in = await add_tx(s, rev, "500.00", date(2025, 3, 1), counterparty=None)
        await add_tx(s, cgd, "-7.00", date(2025, 3, 5))
        await tx.pair_transfer(s, household.id, jan_out.id, mar_in.id, source="manual")
        mar_in_id = mar_in.id
    h = await csrf(logged_in)
    year = (await logged_in.get("/api/v1/expenses/year", params={"year": 2025})).json()
    # The months step warns with this count: every stored transaction of the month.
    assert [m["transaction_count"] for m in year["months"][:3]] == [2, 0, 2]
    r = await logged_in.post(
        "/api/v1/expenses/import",
        headers=h,
        json={
            "file_name": "2025.xlsx",
            "year": 2025,
            "months": [1, 2],
            "lines": [
                {
                    "sheet": "Resumo",
                    "label": "Food",
                    "category_id": str(food),
                    "values": {"1": "100", "2": "110"},
                }
            ],
        },
    )
    assert r.status_code == 201
    assert r.json()["deleted"] == 2
    async with app.state.session_factory() as s:
        left = (await s.execute(select(BankTransaction))).scalars().all()
    assert sorted(t.effective_date for t in left) == [date(2025, 3, 1), date(2025, 3, 5)]
    # The transfer's other half stays, released from a pair whose side is gone.
    survivor = next(t for t in left if t.id == mar_in_id)
    assert (survivor.classification, survivor.transfer_peer_id) == (None, None)
    async with app.state.session_factory() as s:
        audit = (
            (await s.execute(select(AuditLog).where(AuditLog.action == "expenses.imported")))
            .scalars()
            .one()
        )
    assert audit.metadata_["deleted_transactions"] == 2


async def test_totals_are_recognised_in_any_supported_language_for_rows_and_columns(
    logged_in: httpx.AsyncClient,
) -> None:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Ausgaben"
    ws.append(["Kategorie", "Januar", "Februar", "Gesamt"])
    ws.append(["Miete", 900, 900, 1800])
    ws.append(["Summe", 900, 900, 1800])
    buf = io.BytesIO()
    wb.save(buf)
    h = await csrf(logged_in)
    r = await logged_in.post(
        "/api/v1/expenses/import/preview",
        headers=h,
        files={
            "file": (
                "2026.xlsx",
                buf.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
    )
    sheet = r.json()["sheets"][0]
    assert [(x["month"], x["suggested_skip"]) for x in sheet["headers"]] == [
        (1, False),
        (2, False),
        (None, True),
    ]
    assert [x["suggested_skip"] for x in sheet["lines"]] == [False, True]
