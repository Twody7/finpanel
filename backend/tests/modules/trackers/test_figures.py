"""A tracker page's figures. Invented data: "Pottery stall" and its own "Pottery account"."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import httpx
from fastapi import FastAPI

from finpanel.modules.household.models import Household
from tests.modules.trackers.conftest import add_tx, cat, committed, make_page

API = "/api/v1/trackers"
D = Decimal


async def _get(c: httpx.AsyncClient, tracker: object, period: str = "all") -> dict[str, object]:
    r = await c.get(f"{API}/{tracker}/figures", params={"period": period})
    assert r.status_code == 200, r.text
    return dict(r.json())


def _d(v: object) -> Decimal:
    return D(str(v))


async def test_figures_out_tracker_spent_with_refund(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "out")
    async with committed(app) as s:
        await add_tx(s, await _acct(s, p.everyday), "-100.00", date(2026, 3, 5), **cat(p.supplies))
        await add_tx(s, await _acct(s, p.everyday), "30.00", date(2026, 3, 9), **cat(p.supplies))
        await add_tx(s, await _acct(s, p.own), "-20.00", date(2026, 4, 2))  # uncategorised
        await add_tx(s, await _acct(s, p.own), "5.00", date(2026, 4, 3))  # a refund
    f = await _get(logged_in, p.tracker)
    assert f["kind"] == "out" and f["earned"] is None and f["money_in"] is None
    assert _d(f["spent"]) == D("85")  # 100 - 30 + 20 - 5
    assert f["granularity"] == "month" and f["first_month"] == "2026-03"
    by = {x["slot"]: x for x in f["series"]}
    assert list(by) == ["2026-03", "2026-04"]
    assert _d(by["2026-03"]["money_out"]) == D("70")
    assert _d(by["2026-04"]["money_out"]) == D("15")
    assert _d(by["2026-04"]["money_in"]) == D("0")


async def test_figures_in_tracker_uncategorised_payment_lowers_earned(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "in")
    async with committed(app) as s:
        await add_tx(s, await _acct(s, p.own), "200.00", date(2026, 5, 2))
        await add_tx(s, await _acct(s, p.own), "-50.00", date(2026, 5, 3))
        await add_tx(s, await _acct(s, p.everyday), "10.00", date(2026, 5, 4), **cat(p.sales))
    f = await _get(logged_in, p.tracker)
    assert _d(f["earned"]) == D("160") and f["spent"] is None and f["result"] is None


async def test_figures_both_by_sign(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    async with committed(app) as s:
        await add_tx(s, await _acct(s, p.own), "120.00", date(2026, 6, 2))
        await add_tx(s, await _acct(s, p.own), "-45.00", date(2026, 6, 3))
        await add_tx(s, await _acct(s, p.everyday), "80.00", date(2026, 6, 4), **cat(p.sales))
        await add_tx(s, await _acct(s, p.everyday), "-10.00", date(2026, 6, 5), **cat(p.supplies))
        # An income category going the wrong way counts against it; a refund lowers out.
        await add_tx(s, await _acct(s, p.everyday), "-15.00", date(2026, 6, 6), **cat(p.sales))
        await add_tx(s, await _acct(s, p.everyday), "4.00", date(2026, 6, 7), **cat(p.supplies))
    f = await _get(logged_in, p.tracker, "2026")
    assert _d(f["money_in"]) == D("185")  # 120 + 80 - 15
    assert _d(f["money_out"]) == D("51")  # 45 + 10 - 4
    assert _d(f["result"]) == D("134")


async def test_year_has_12_slots(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "out")
    async with committed(app) as s:
        await add_tx(s, await _acct(s, p.everyday), "-9.00", date(2026, 2, 5), **cat(p.supplies))
        await add_tx(s, await _acct(s, p.everyday), "-7.00", date(2025, 11, 5), **cat(p.supplies))
    f = await _get(logged_in, p.tracker, "2026")
    slots = f["series"]
    assert [x["slot"] for x in slots] == [f"2026-{m:02d}" for m in range(1, 13)]
    assert _d(slots[1]["money_out"]) == D("9") and _d(slots[0]["money_out"]) == 0
    assert _d(f["spent"]) == D("9") and f["years"] == [2025, 2026]
    assert f["first_month"] == "2025-11"
    empty = await _get(logged_in, p.tracker, "2030")
    assert len(empty["series"]) == 12 and _d(empty["spent"]) == 0


async def test_all_time_monthly_until_24_then_yearly(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "out")
    async with committed(app) as s:
        a = await _acct(s, p.everyday)
        await add_tx(s, a, "-1.00", date(2024, 1, 10), **cat(p.supplies))
        await add_tx(s, a, "-2.00", date(2025, 12, 10), **cat(p.supplies))
    f = await _get(logged_in, p.tracker)  # Jan 2024 .. Dec 2025 = 24 months
    assert f["granularity"] == "month" and len(f["series"]) == 24
    async with committed(app) as s:
        await add_tx(s, await _acct(s, p.everyday), "-4.00", date(2026, 1, 10), **cat(p.supplies))
    f = await _get(logged_in, p.tracker)  # 25 months
    assert f["granularity"] == "year"
    assert [(x["slot"], _d(x["money_out"])) for x in f["series"]] == [
        ("2024", D("1")),
        ("2025", D("2")),
        ("2026", D("4")),
    ]


async def test_transfers_excluded_pending_other_currency(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    async with committed(app) as s:
        own = await _acct(s, p.own)
        await add_tx(s, own, "50.00", date(2026, 7, 2))
        await add_tx(
            s, own, "-500.00", date(2026, 7, 3), classification="transfer", triage_source="manual"
        )
        await add_tx(
            s, own, "-60.00", date(2026, 7, 4), classification="excluded", triage_source="manual"
        )
        await add_tx(s, own, "-5.00", date(2026, 7, 5), status="pending")
        await add_tx(s, own, "-9.00", date(2026, 7, 6), currency="USD")
        await add_tx(
            s,
            await _acct(s, p.everyday),
            "-3.00",
            date(2026, 7, 7),
            currency="USD",
            **cat(p.supplies),
        )
        # A household entry is not the tracker's.
        await add_tx(s, await _acct(s, p.everyday), "-77.00", date(2026, 7, 8))
    f = await _get(logged_in, p.tracker, "2026")
    assert _d(f["money_in"]) == D("50") and _d(f["money_out"]) == 0
    assert _d(f["pending_total"]) == D("-5") and f["other_currency"] == 2


async def test_no_entries_and_unknown_and_archived(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    f = await _get(logged_in, p.tracker)
    assert f["years"] == [] and f["first_month"] is None and f["series"] == []
    assert f["granularity"] == "month" and _d(f["result"]) == 0 and _d(f["pending_total"]) == 0
    h = {"X-CSRF-Token": (await logged_in.get("/api/v1/auth/session")).json()["csrf_token"]}
    assert (await logged_in.post(f"{API}/{p.tracker}/archive", headers=h)).status_code == 200
    assert (await _get(logged_in, p.tracker))["kind"] == "both"
    missing = "00000000-0000-0000-0000-000000000001"
    assert (await logged_in.get(f"{API}/{missing}/figures")).status_code == 404
    assert (await logged_in.get(f"{API}/{p.tracker}/figures?period=1999")).status_code == 422
    assert (await logged_in.get(f"{API}/{p.tracker}/figures?period=abc")).status_code == 422


async def _acct(s: object, account_id: object) -> object:
    from finpanel.modules.banking.models import Account

    a = await s.get(Account, account_id)
    assert a is not None
    return a
