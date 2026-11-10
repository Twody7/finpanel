"""GET /networth and /networth/history. Every name and figure is invented."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import httpx
import pytest
from fastapi import FastAPI

from finpanel.modules.household.models import Household
from finpanel.modules.investments import valuation
from tests.modules.expenses.conftest import committed
from tests.modules.networth.test_figures import account, at, balance, item

D = Decimal
TODAY = date(2026, 11, 9)


@pytest.fixture(autouse=True)
def _clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(valuation, "today", lambda: TODAY)


async def _seed(app: FastAPI, household: Household) -> None:
    """€800 on 10 Dec 2025, €1,000 on 20 Oct, €1,500 on 5 Nov; a €100,000 flat since 2020; and
    dollars with no rate to convert them."""
    async with committed(app) as s:
        joint = await account(s, household, "Joint current")
        await balance(s, joint, "800", at(date(2025, 12, 10)))
        await balance(s, joint, "1000", at(date(2026, 10, 20)))
        await balance(s, joint, "1500", at(date(2026, 11, 5)))
        dollars = await account(s, household, "Travel dollars", currency="USD")
        await balance(s, dollars, "250", at(date(2026, 11, 5)))
        await item(s, household, "Hillside flat", "property", [(date(2020, 3, 1), "100000")])


async def test_networth_today_with_both_changes(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    await _seed(app, household)
    r = await logged_in.get("/api/v1/networth")
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["currency"], body["as_of"], body["has_data"]) == ("EUR", "2026-11-09", True)
    money = {
        k: D(body[k])
        for k in ("total", "liquid", "cash", "investments", "owned", "owned_liquid", "owed")
    }
    assert money == {
        "total": D("101500"),
        "liquid": D("1500"),
        "cash": D("1500"),
        "investments": D("0"),
        "owned": D("100000"),
        "owned_liquid": D("0"),
        "owed": D("0"),
    }
    # Plain differences against the month ends' points.
    month, year = body["since_month_end"], body["since_year_end"]
    assert (month["base_day"], D(month["total"]), D(month["liquid"])) == (
        "2026-10-31",
        D("500"),
        D("500"),
    )
    assert (year["base_day"], D(year["total"]), D(year["liquid"])) == (
        "2025-12-31",
        D("700"),
        D("700"),
    )
    assert body["left_out"] == [{"name": "Travel dollars", "currency": "USD"}]
    # Each figure's own change over its own base, in percent to two places.
    assert (D(month["total_pct"]), D(month["liquid_pct"])) == (D("0.50"), D("50.00"))
    assert (D(year["total_pct"]), D(year["liquid_pct"])) == (D("0.69"), D("87.50"))


async def test_history_is_ascending_and_ends_today(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    await _seed(app, household)
    r = await logged_in.get("/api/v1/networth/history")
    assert r.status_code == 200, r.text
    points = r.json()
    days = [p["day"] for p in points]
    assert days == sorted(days)
    assert days[0] == "2025-12-31"
    assert days[-2:] == ["2026-10-31", "2026-11-09"]
    assert len(points) == 12
    assert points[-1]["closed"] is False
    assert (D(points[0]["total"]), D(points[0]["liquid"])) == (D("100800"), D("800"))
    assert (D(points[-1]["total"]), D(points[-1]["liquid"])) == (D("101500"), D("1500"))


async def test_empty_household_answers_zeros(logged_in: httpx.AsyncClient) -> None:
    body = (await logged_in.get("/api/v1/networth")).json()
    assert body["has_data"] is False
    assert (body["since_month_end"], body["since_year_end"], body["left_out"]) == (None, None, [])
    assert D(body["total"]) == D(body["liquid"]) == D("0")
    assert (await logged_in.get("/api/v1/networth/history")).json() == []


async def test_both_need_a_session(client: httpx.AsyncClient) -> None:
    for path in ("/api/v1/networth", "/api/v1/networth/history"):
        assert (await client.get(path)).status_code == 401


async def test_an_item_alone_is_data(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        await item(s, household, "Hillside flat", "property", [(date(2020, 3, 1), "100000")])
    assert (await logged_in.get("/api/v1/networth")).json()["has_data"] is True


async def test_each_figure_has_its_own_percent_base(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    """Liquid was nothing on 31 Oct, so it has no percent; the Total's base was 100,000."""
    async with committed(app) as s:
        joint = await account(s, household, "Joint current")
        await balance(s, joint, "0", at(date(2026, 10, 20)))
        await balance(s, joint, "1500", at(date(2026, 11, 5)))
        await item(s, household, "Hillside flat", "property", [(date(2020, 3, 1), "100000")])
    month = (await logged_in.get("/api/v1/networth")).json()["since_month_end"]
    assert (D(month["total"]), D(month["liquid"])) == (D("1500"), D("1500"))
    assert (D(month["total_pct"]), month["liquid_pct"]) == (D("1.50"), None)


async def test_no_percent_of_a_negative_base(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    """A debt bigger than everything owned makes the Total's base negative: no percent."""
    async with committed(app) as s:
        joint = await account(s, household, "Joint current")
        await balance(s, joint, "0", at(date(2026, 10, 20)))
        await balance(s, joint, "1500", at(date(2026, 11, 5)))
        await item(s, household, "Home loan", "loan", [(date(2020, 3, 1), "5000")])
    month = (await logged_in.get("/api/v1/networth")).json()["since_month_end"]
    assert month["total_pct"] is None
    assert month["liquid_pct"] is None
