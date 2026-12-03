"""A tracker page's figures. Invented data: "Pottery stall" and its own "Pottery account"."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking.models import Account, BankTransaction
from finpanel.modules.categories.models import Category
from finpanel.modules.household.models import Household
from finpanel.modules.trackers.models import Tracker
from tests.modules.trackers.conftest import Page, add_tx, cat, committed, make_page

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


async def _category(
    s: AsyncSession, household: Household, p: Page, name: str, kind: str
) -> uuid.UUID:
    c = Category(household_id=household.id, name=name, emoji="x", kind=kind, tracker_id=p.tracker)
    s.add(c)
    await s.flush()
    return c.id


async def _follow_total(s: AsyncSession, p: Page) -> None:
    t = await s.get(Tracker, p.tracker)
    assert t is not None
    t.follow_by = "total"


def _lines(f: dict[str, object]) -> list[tuple[object, str, Decimal, int]]:
    return [
        (
            x["category_id"],
            x["side"],
            _d(x["amount"]),
            x["other_currency"],
        )
        for x in f["by_category"]  # type: ignore[attr-defined]
    ]


async def _dateless(
    s: AsyncSession, account: Account, amount: str, day: date, **fields: Any
) -> BankTransaction:
    return await add_tx(s, account, amount, day, source="manual", date_known=False, **fields)


async def test_total_tracker_by_category(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "out")
    async with committed(app) as s:
        await _follow_total(s, p)
        tools = await _category(s, household, p, "Tools", "expense")
        glaze = await _category(s, household, p, "Glaze", "expense")
        fees = await _category(s, household, p, "Fees", "expense")
        paint = await _category(s, household, p, "Paint", "expense")
        await _category(s, household, p, "Unused", "expense")  # no entries: no line
        archived = await s.get(Category, tools)
        assert archived is not None
        archived.archived_at = datetime.now(UTC)  # archived, still listed while it has entries
        every, own = await _acct(s, p.everyday), await _acct(s, p.own)
        await add_tx(s, every, "-100.00", date(2026, 3, 5), **cat(p.supplies))
        await add_tx(s, every, "30.00", date(2026, 3, 9), **cat(p.supplies))  # a refund
        await add_tx(s, every, "-40.00", date(2026, 3, 10), **cat(tools))
        await add_tx(s, every, "-10.00", date(2026, 3, 11), **cat(glaze))
        await add_tx(s, every, "10.00", date(2026, 3, 12), **cat(glaze))  # back to zero
        await add_tx(s, every, "15.00", date(2026, 3, 13), **cat(fees))  # refunds only
        await add_tx(s, every, "-8.00", date(2026, 3, 14), currency="USD", **cat(paint))
        await add_tx(s, own, "-20.00", date(2026, 4, 2))  # uncategorised
        await add_tx(s, own, "-9.00", date(2026, 4, 3), currency="USD")
        await add_tx(s, own, "-5.00", date(2026, 4, 4), status="pending")
        await add_tx(s, every, "-6.00", date(2026, 4, 5), status="pending", **cat(tools))
    f = await _get(logged_in, p.tracker)
    assert f["follow_by"] == "total" and f["undated"] == 0
    assert _d(f["spent"]) == D("115")  # 70 + 40 + 0 - 15 + 20
    assert _lines(f) == [
        (str(p.supplies), "out", D("70"), 0),
        (str(tools), "out", D("40"), 0),
        (str(glaze), "out", D("0"), 0),
        (str(fees), "out", D("-15"), 0),
        (str(paint), "out", D("0"), 1),
        (None, "out", D("20"), 1),
    ]
    assert sum(x[2] for x in _lines(f)) == _d(f["spent"])
    assert f["other_currency"] == 2 and _d(f["pending_total"]) == D("-11")


async def test_both_tracker_by_category_sides(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    async with committed(app) as s:
        every, own = await _acct(s, p.everyday), await _acct(s, p.own)
        await add_tx(s, every, "80.00", date(2026, 6, 4), **cat(p.sales))
        await add_tx(s, every, "-10.00", date(2026, 6, 5), **cat(p.supplies))
        await add_tx(s, own, "120.00", date(2026, 6, 2))
        await add_tx(s, own, "-45.00", date(2026, 6, 3))
    f = await _get(logged_in, p.tracker)
    assert f["follow_by"] == "time"
    assert _lines(f) == [
        (str(p.sales), "in", D("80"), 0),
        (None, "in", D("120"), 0),  # "No category" last in its side, whatever its size
        (str(p.supplies), "out", D("10"), 0),
        (None, "out", D("45"), 0),
    ]
    assert _d(f["money_in"]) == D("200") and _d(f["money_out"]) == D("55")


async def test_dateless_in_all_time_only(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    this_year = date.today().year
    p = await make_page(app, household, "out")
    async with committed(app) as s:
        await _follow_total(s, p)
        every, own = await _acct(s, p.everyday), await _acct(s, p.own)
        await add_tx(s, own, "-30.00", date(2025, 5, 10))
        # Stored days only: one this year, one inside the dated month.
        await _dateless(s, every, "-12.00", date.today(), **cat(p.supplies))
        await _dateless(s, own, "-7.00", date(2025, 5, 20))
    f = await _get(logged_in, p.tracker)
    assert _d(f["spent"]) == D("49") and f["undated"] == 2
    assert f["years"] == [2025] and f["first_month"] == "2025-05"
    assert [(x["slot"], _d(x["money_out"])) for x in f["series"]] == [("2025-05", D("30"))]
    assert _lines(f) == [(str(p.supplies), "out", D("12"), 0), (None, "out", D("37"), 0)]
    now = await _get(logged_in, p.tracker, str(this_year))
    assert _d(now["spent"]) == 0 and now["undated"] == 0 and now["by_category"] == []
    assert all(_d(x["money_out"]) == 0 for x in now["series"])
    y2025 = await _get(logged_in, p.tracker, "2025")
    assert _d(y2025["spent"]) == D("30") and y2025["undated"] == 0
    assert _lines(y2025) == [(None, "out", D("30"), 0)]
    assert [_d(x["money_out"]) for x in y2025["series"]][4] == D("30")


async def test_dateless_left_out_of_a_years_side_figures(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "out")
    async with committed(app) as s:
        own = await _acct(s, p.own)
        await add_tx(s, own, "-3.00", date(2026, 2, 1), status="pending")
        # An entry without a date on an account in another currency: stored day in 2026.
        await _dateless(s, own, "-4.00", date(2026, 2, 2), currency="USD")
    y = await _get(logged_in, p.tracker, "2026")
    assert _d(y["pending_total"]) == D("-3") and y["other_currency"] == 0
    assert y["by_category"] == []
    a = await _get(logged_in, p.tracker)
    assert _d(a["pending_total"]) == D("-3") and a["other_currency"] == 1
    assert _lines(a) == [(None, "out", D("0"), 1)]
    assert a["undated"] == 1 and a["years"] == [2026]  # the pending dated entry is listed


async def test_both_total_dateless_uncategorised_by_sign(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    async with committed(app) as s:
        await _follow_total(s, p)
        own = await _acct(s, p.own)
        await add_tx(s, own, "-10.00", date(2026, 3, 1))
        await _dateless(s, own, "60.00", date(2026, 3, 2))
        await _dateless(s, own, "-25.00", date(2026, 3, 3))
    f = await _get(logged_in, p.tracker)
    assert _lines(f) == [(None, "in", D("60"), 0), (None, "out", D("35"), 0)]
    assert _d(f["money_in"]) == D("60") and _d(f["money_out"]) == D("35")
    assert _d(f["result"]) == D("25") and f["undated"] == 2
    y = await _get(logged_in, p.tracker, "2026")
    assert _lines(y) == [(None, "out", D("10"), 0)]
    assert _d(y["money_in"]) == 0 and _d(y["money_out"]) == D("10") and y["undated"] == 0


async def test_only_dateless_entries(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "out")
    async with committed(app) as s:
        await _follow_total(s, p)
        await _dateless(s, await _acct(s, p.own), "-25.00", date.today())
    f = await _get(logged_in, p.tracker)
    assert f["years"] == [] and f["first_month"] is None and f["series"] == []
    assert f["undated"] == 1 and _d(f["spent"]) == D("25")
    assert _lines(f) == [(None, "out", D("25"), 0)]


async def _acct(s: object, account_id: object) -> object:
    from finpanel.modules.banking.models import Account

    a = await s.get(Account, account_id)
    assert a is not None
    return a
