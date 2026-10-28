"""The import routes: XTB's and DEGIRO's previews, the commit, and their guards.

Files are synthetic (built with openpyxl, or as CSV text) with invented instruments; listings
resolve to the household's own instruments, so nothing is searched, and pricing is faked.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import date, datetime
from decimal import Decimal
from typing import Any, cast

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account
from finpanel.modules.household.models import Household
from finpanel.modules.investments import instruments, valuation
from finpanel.modules.investments.importers import degiro, xtb
from finpanel.modules.investments.models import Holding, Instrument, LedgerEntry
from tests.modules.investments.conftest import FakePricing
from tests.modules.investments.conftest import listing as make_listing
from tests.modules.investments.test_import_degiro import PORTFOLIO_EN, T_HEAD_EN
from tests.modules.investments.test_import_xtb import OPEN, lot, summary, workbook, zipped

BASE = "/api/v1/investments/imports"
ACTOR = uuid.uuid4()
XTB_NAME = "EUR_1234567_2025-01-01_2025-09-30.zip"


@pytest.fixture(autouse=True)
def _clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(valuation, "today", lambda: date(2026, 10, 23))


@pytest.fixture(autouse=True)
def _pricing(fake_pricing: FakePricing) -> FakePricing:
    return fake_pricing


@asynccontextmanager
async def _committed(app: FastAPI) -> AsyncIterator[AsyncSession]:
    async with app.state.session_factory() as s:
        yield s
        await s.commit()


async def _csrf(client: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": (await client.get("/api/v1/auth/session")).json()["csrf_token"]}


@pytest.fixture
async def broker_id(app: FastAPI, household: Household) -> uuid.UUID:
    async with _committed(app) as s:
        account = await banking.create_manual_account(
            s,
            household_id=household.id,
            actor_id=ACTOR,
            display_name="Test broker",
            manual_kind="broker_cash",
            currency="EUR",
            amount=Decimal("100"),
        )
        return account.id


@pytest.fixture
async def alpha(app: FastAPI, household: Household) -> uuid.UUID:
    """The household already has the XTB report's ETF and DEGIRO's (by ISIN)."""
    async with _committed(app) as s:
        mine = await instruments.get_or_create_instrument(
            s, household.id, make_listing(symbol="ALPW", yahoo_symbol="ALPW.DE")
        )
        await instruments.get_or_create_instrument(
            s,
            household.id,
            make_listing(symbol="ALPWD", yahoo_symbol="ALPWD.DE", isin="IE00AAAA0001"),
        )
        await instruments.get_or_create_instrument(
            s,
            household.id,
            make_listing(
                kind="stock", symbol="BETA", exchange="NYQ", currency="USD", yahoo_symbol="BETA"
            ),
        )
        return mine.id


def _xtb_file() -> tuple[str, bytes, str]:
    return (XTB_NAME, zipped(workbook(open_rows=cast(list[list[object]], OPEN))), "application/zip")


def _commit_body(preview: dict[str, Any], **extra: Any) -> dict[str, Any]:
    positions = [
        {
            "key": p["key"],
            "listing": {
                k: v for k, v in p["candidates"][p["selected"]].items() if k != "exchange_name"
            },
            "units": p["units"],
        }
        for p in preview["positions"]
    ]
    lots = [
        {k: item[k] for k in ("position_key", "external_id", "day", "type", "units", "price",
                              "currency", "fees", "fees_currency")}
        for item in preview["lots"]
    ]  # fmt: skip
    body = {
        "broker": preview["broker"],
        "cash": None,
        "start_day": preview["start_day"],
        "end_day": preview["end_day"],
        "positions": positions,
        "lots": lots,
    }
    body.update(extra)
    return body


async def test_an_xtb_report_is_previewed_then_committed(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    household: Household,
    broker_id: uuid.UUID,
    alpha: uuid.UUID,
    fake_pricing: FakePricing,
) -> None:
    h = await _csrf(logged_in)
    r = await logged_in.post(
        f"{BASE}/xtb/preview",
        headers=h,
        files={"file": _xtb_file()},
        data={"account_id": str(broker_id)},
    )
    assert r.status_code == 200, r.text
    preview = r.json()
    assert preview["broker"] == "xtb" and preview["account_currency"] == "EUR"
    assert preview["cash_before"] == "100.0000"
    assert [(p["key"], p["selected"], p["certain"]) for p in preview["positions"]] == [
        ("ALPW.DE", 0, True),
        ("BETA.US", 0, True),
    ]
    assert preview["skipped"] == [{"name": "Gamma CFD", "reason": "CFD isn't an ETF or a stock"}]
    assert [(lot["key"], lot["already"]) for lot in preview["lots"]] == [
        ("ALPW.DE|9001", False),
        ("ALPW.DE|9002", False),
        ("BETA.US|9003", False),
    ]
    assert fake_pricing.yahoo.calls == []
    body = _commit_body(
        preview,
        account_id=str(broker_id),
        cash={"amount": "250.00", "currency": "EUR"},
    )
    r = await logged_in.post(f"{BASE}/commit", headers=h, json=body)
    assert r.status_code == 200, r.text
    out = r.json()
    assert {k: out[k] for k in ("holdings", "entries", "already", "starting", "edited")} == {
        "holdings": 2,
        "entries": 3,
        "already": 0,
        "starting": 0,
        "edited": 0,
    }
    assert out["cash"] == {"amount": "250.0000", "currency": "EUR"}
    assert out["prices_run"]["job_name"] == "investments.refresh_prices"
    async with app.state.session_factory() as s:
        rows = (
            await s.execute(
                select(LedgerEntry.external_id)
                .join(Holding, Holding.id == LedgerEntry.holding_id)
                .where(Holding.instrument_id == alpha)
                .order_by(LedgerEntry.external_id)
            )
        ).scalars()
        assert list(rows) == ["9001", "9002"]
    # The same file again: everything already there.
    again = await logged_in.post(f"{BASE}/commit", headers=h, json=body)
    assert again.json()["entries"] == 0 and again.json()["already"] == 3


async def test_a_statement_with_more_places_than_finpanel_stores_is_saved_as_previewed(
    logged_in: httpx.AsyncClient, household: Household, broker_id: uuid.UUID, alpha: uuid.UUID
) -> None:
    # Excel's floats: the cash total and the figures come back as finpanel stores them, so
    # the review sends them back as they are.
    open_rows = [
        summary("Alpha World ETF", "ALPW.DE", "ETF", 1.12345678901234, 10.123456789012345),
        lot("9001", "ALPW.DE", 1.12345678901234, 10.123456789012345, datetime(2025, 2, 3)),
    ]
    cash = [["Total", None, None, None, None, 990.123456]]
    file = (XTB_NAME, zipped(workbook(open_rows=open_rows, cash_rows=cash)), "application/zip")
    h = await _csrf(logged_in)
    r = await logged_in.post(
        f"{BASE}/xtb/preview", headers=h, files={"file": file}, data={"account_id": str(broker_id)}
    )
    assert r.status_code == 200, r.text
    preview = r.json()
    assert preview["cash"] == "990.1235"
    body = _commit_body(
        preview,
        account_id=str(broker_id),
        cash={"amount": preview["cash"], "currency": preview["account_currency"]},
    )
    r = await logged_in.post(f"{BASE}/commit", headers=h, json=body)
    assert r.status_code == 200, r.text
    assert r.json()["cash"] == {"amount": "990.1235", "currency": "EUR"}


async def test_a_degiro_export_is_previewed_from_both_files(
    logged_in: httpx.AsyncClient, household: Household, alpha: uuid.UUID
) -> None:
    transactions = (
        T_HEAD_EN
        + '03-02-2025,09:15,Alpha World ETF,IE00AAAA0001,XET,XET,"10","120.00",EUR,"0",EUR,'
        '"0",,,"-1.00","0",ord-1\n'
    )
    h = await _csrf(logged_in)
    r = await logged_in.post(
        f"{BASE}/degiro/preview",
        headers=h,
        files={
            "portfolio": ("Portfolio.csv", PORTFOLIO_EN.encode(), "text/csv"),
            "transactions": ("Transactions.csv", transactions.encode(), "text/csv"),
        },
    )
    assert r.status_code == 200, r.text
    preview = r.json()
    alpha_line = next(p for p in preview["positions"] if p["isin"] == "IE00AAAA0001")
    assert alpha_line["candidates"][alpha_line["selected"]]["yahoo_symbol"] == "ALPWD.DE"
    assert preview["cash"] == "845.1000"
    (rec,) = [r for r in preview["reconciliation"] if r["key"] == "IE00AAAA0001"]
    assert (rec["lots_units"], rec["statement_units"], rec["gap"]) == ("10", "12.5", "2.5")


async def test_a_refused_commit_leaves_nothing_behind(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> None:
    """All or nothing (Ruling 82): a line whose sale comes before any buy refuses the commit,
    and the account it was creating, the other line, its listing and its lots are all gone."""
    listing = {
        "kind": "etf", "name": "Fresh ETF", "symbol": "FRSH", "exchange": "GER",
        "currency": "EUR", "yahoo_symbol": "FRSH.DE",
    }  # fmt: skip
    other = {**listing, "name": "Other ETF", "symbol": "OTHR", "yahoo_symbol": "OTHR.DE"}
    body = {
        "broker": "degiro",
        "new_account": {"display_name": "Refused broker", "currency": "EUR"},
        "cash": {"amount": "10", "currency": "EUR"},
        "positions": [
            {"key": "A", "listing": other, "units": "1"},
            {"key": "B", "listing": listing, "units": "1"},
        ],
        "lots": [
            {"position_key": "A", "external_id": "a:1", "day": "2025-02-01", "type": "buy",
             "units": "1", "price": "5"},
            {"position_key": "B", "external_id": "b:1", "day": "2025-02-03", "type": "sell",
             "units": "-2", "price": "10"},
            {"position_key": "B", "external_id": "b:2", "day": "2025-02-05", "type": "buy",
             "units": "3", "price": "10"},
        ],
    }  # fmt: skip
    h = await _csrf(logged_in)
    r = await logged_in.post(f"{BASE}/commit", headers=h, json=body)
    assert r.status_code == 409, r.text
    assert r.json()["detail"].startswith("FRSH would go below zero units")
    async with app.state.session_factory() as s:
        for model in (Account, Instrument, Holding, LedgerEntry):
            assert (await s.execute(select(func.count()).select_from(model))).scalar_one() == 0


async def test_a_file_over_5_mb_is_refused_before_parsing(
    logged_in: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def never(*args: object, **kwargs: object) -> None:
        raise AssertionError("parsed")

    monkeypatch.setattr(xtb, "parse", never)
    monkeypatch.setattr(degiro, "parse", never)
    h = await _csrf(logged_in)
    big = b"x" * (5 * 1_048_576 + 1)
    r = await logged_in.post(
        f"{BASE}/xtb/preview", headers=h, files={"file": (XTB_NAME, big, "application/zip")}
    )
    assert r.status_code == 422
    assert r.json()["detail"] == "The file is larger than 5 MB"
    r = await logged_in.post(
        f"{BASE}/degiro/preview",
        headers=h,
        files={
            "portfolio": ("Portfolio.csv", b"a", "text/csv"),
            "transactions": ("Transactions.csv", big, "text/csv"),
        },
    )
    assert r.status_code == 422
    assert r.json()["detail"] == "Transactions.csv is larger than 5 MB"


async def test_a_file_that_isnt_the_brokers_answers_with_why(
    logged_in: httpx.AsyncClient,
) -> None:
    h = await _csrf(logged_in)
    r = await logged_in.post(
        f"{BASE}/xtb/preview", headers=h, files={"file": (XTB_NAME, b"nope", "application/zip")}
    )
    assert r.status_code == 422
    assert r.json()["detail"] == "XTB's report isn't a readable .xlsx or zip file."


async def test_the_routes_need_a_session_and_a_csrf_token(
    client: httpx.AsyncClient, logged_in: httpx.AsyncClient
) -> None:
    files = {"file": _xtb_file()}
    r = await logged_in.post(f"{BASE}/xtb/preview", files=files)
    assert r.status_code == 403
    r = await logged_in.post(f"{BASE}/commit", json={})
    assert r.status_code == 403
    logged_in.cookies.clear()
    r = await logged_in.post(f"{BASE}/xtb/preview", files=files)
    assert r.status_code in (401, 403)


async def test_the_commit_refuses_more_lots_than_one_import_takes(
    logged_in: httpx.AsyncClient, broker_id: uuid.UUID
) -> None:
    h = await _csrf(logged_in)
    lot = {"position_key": "A", "day": "2025-01-02", "type": "buy", "units": "1"}
    body = {
        "broker": "xtb",
        "account_id": str(broker_id),
        "positions": [
            {
                "key": "A",
                "listing": {
                    "kind": "etf",
                    "name": "A",
                    "symbol": "A",
                    "exchange": "GER",
                    "currency": "EUR",
                },
                "units": "1",
            }
        ],
        "lots": [{**lot, "external_id": str(i)} for i in range(2001)],
    }
    r = await logged_in.post(f"{BASE}/commit", headers=h, json=body)
    assert r.status_code == 422


async def test_the_import_routes_are_rate_limited_per_client(
    logged_in: httpx.AsyncClient,
) -> None:
    h = await _csrf(logged_in)
    statuses = [
        (
            await logged_in.post(
                f"{BASE}/xtb/preview", headers=h, files={"file": (XTB_NAME, b"no", "x/y")}
            )
        ).status_code
        for _ in range(21)
    ]
    assert statuses[:20] == [422] * 20
    assert statuses[20] == 429
    r = await logged_in.post(f"{BASE}/commit", headers=h, json={})
    assert r.status_code == 429
