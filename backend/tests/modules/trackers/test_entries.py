"""A tracker's entries list: GET /transactions?tracker_id=&period=."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import httpx
from fastapi import FastAPI

from finpanel.modules.banking.models import Account
from finpanel.modules.household.models import Household
from tests.modules.trackers.conftest import add_tx, cat, committed, make_page

BASE = "/api/v1/transactions"


async def test_entries_list_tracker_scope_and_period(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    async with committed(app) as s:
        own = await s.get(Account, p.own)
        everyday = await s.get(Account, p.everyday)
        assert own is not None and everyday is not None
        mine = {
            "sale": await add_tx(s, everyday, "40.00", date(2026, 3, 2), **cat(p.sales)),
            "own_plain": await add_tx(s, own, "-8.00", date(2026, 3, 3)),
            "transfer": await add_tx(
                s,
                own,
                "-90.00",
                date(2026, 3, 4),
                classification="transfer",
                triage_source="manual",
            ),
            "pending": await add_tx(s, own, "-1.00", date(2026, 3, 5), status="pending"),
            "last_year": await add_tx(s, own, "5.00", date(2025, 12, 30)),
        }
        # Counts in 2025 although booked in 2026: the period follows the counts-in month.
        mine["moved"] = await add_tx(
            s,
            everyday,
            "-6.00",
            date(2026, 1, 3),
            counts_in_month=date(2025, 12, 1),
            counts_in_source="manual",
            **cat(p.supplies),
        )
        await add_tx(s, everyday, "-12.00", date(2026, 3, 6))  # not the tracker's
    r = await logged_in.get(BASE, params={"tracker_id": str(p.tracker)})
    body = r.json()
    ids = {i["id"] for i in body["items"]}
    assert ids == {str(t.id) for t in mine.values()}
    assert body["total"] == len(body["items"]) == 6
    assert [i["effective_date"] for i in body["items"]] == sorted(
        (i["effective_date"] for i in body["items"]), reverse=True
    )
    r = await logged_in.get(BASE, params={"tracker_id": str(p.tracker), "period": "2026"})
    ids = {i["id"] for i in r.json()["items"]}
    assert ids == {str(mine[k].id) for k in ("sale", "own_plain", "transfer", "pending")}
    assert r.json()["total"] == 4
    r = await logged_in.get(
        BASE, params={"tracker_id": str(p.tracker), "period": "all", "q": "grocer", "limit": 2}
    )
    assert r.status_code == 200 and r.json()["total"] == 6 and len(r.json()["items"]) == 2
    assert r.json()["next_cursor"]
    r = await logged_in.get(
        BASE, params={"tracker_id": str(p.tracker), "category_id": str(p.sales)}
    )
    assert [i["id"] for i in r.json()["items"]] == [str(mine["sale"].id)]


async def test_period_conflicts_with_month_422(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    t = str(p.tracker)
    for extra in (
        {"month": "2026-03"},
        {"year": "2026"},
        {"view": "triage"},
        {"rule_id": t},
    ):
        r = await logged_in.get(BASE, params={"tracker_id": t, "period": "all", **extra})
        assert r.status_code == 422, extra
    assert (await logged_in.get(BASE, params={"period": "all"})).status_code == 422
    assert (
        await logged_in.get(BASE, params={"tracker_id": t, "period": "1999"})
    ).status_code == 422
    missing = "00000000-0000-0000-0000-000000000001"
    assert (await logged_in.get(BASE, params={"tracker_id": missing})).status_code == 404


async def _walk(
    c: httpx.AsyncClient, params: dict[str, str], key: str, start: str | None = None
) -> list[str]:
    """Every id met by following `key` ("next_cursor" or "prev_cursor") one row at a time."""
    seen: list[str] = []
    cursor = start
    while True:
        r = await c.get(
            BASE, params={**params, "limit": "1", **({"cursor": cursor} if cursor else {})}
        )
        assert r.status_code == 200, r.text
        body = r.json()
        seen += [i["id"] for i in body["items"]]
        cursor = body[key]
        if cursor is None:
            return seen


async def test_dateless_listed_last_both_orders(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "out")
    async with committed(app) as s:
        own = await s.get(Account, p.own)
        assert own is not None
        d1 = await add_tx(s, own, "-1.00", date(2025, 3, 1))
        d2 = await add_tx(s, own, "-2.00", date(2025, 6, 1))
        d3 = await add_tx(s, own, "-3.00", date(2026, 1, 5))
        # Stored days only (the day each was added), one before every dated entry.
        u1 = await add_tx(s, own, "-4.00", date(2024, 1, 1), source="manual", date_known=False)
        u2 = await add_tx(s, own, "-5.00", date(2026, 2, 1), source="manual", date_known=False)
    t = {"tracker_id": str(p.tracker)}
    newest = (await logged_in.get(BASE, params=t)).json()
    ids = [i["id"] for i in newest["items"]]
    assert ids == [str(x.id) for x in (d3, d2, d1, u2, u1)]
    assert [i["date_known"] for i in newest["items"]] == [True, True, True, False, False]
    oldest = (await logged_in.get(BASE, params={**t, "order": "asc"})).json()
    assert [i["id"] for i in oldest["items"]] == [str(x.id) for x in (d1, d2, d3, u1, u2)]

    for order, expected in (("desc", ids), ("asc", [i["id"] for i in oldest["items"]])):
        params = {**t, "order": order}
        forward = await _walk(logged_in, params, "next_cursor")
        assert forward == expected, order
        # Back from the last row: the prev cursors visit every row once, in reverse.
        last = await logged_in.get(BASE, params={**params, "limit": "1"})
        cursor = last.json()["next_cursor"]
        for _ in range(len(expected) - 2):
            cursor = (
                await logged_in.get(BASE, params={**params, "limit": "1", "cursor": cursor})
            ).json()["next_cursor"]
        tail = await logged_in.get(BASE, params={**params, "limit": "1", "cursor": cursor})
        assert [i["id"] for i in tail.json()["items"]] == expected[-1:]
        assert tail.json()["start_index"] == len(expected) - 1
        backward = await _walk(logged_in, params, "prev_cursor", tail.json()["prev_cursor"])
        assert backward == expected[-2::-1], order
        # A page starting inside the dateless block counts what comes before it, and its
        # previous page crosses back into the dated rows.
        four = (await logged_in.get(BASE, params={**params, "limit": "4"})).json()
        mid = (
            await logged_in.get(
                BASE, params={**params, "limit": "2", "cursor": four["next_cursor"]}
            )
        ).json()
        assert [i["id"] for i in mid["items"]] == expected[4:]
        assert mid["start_index"] == 4 and mid["next_cursor"] is None
        before = (
            await logged_in.get(BASE, params={**params, "limit": "2", "cursor": mid["prev_cursor"]})
        ).json()
        assert [i["id"] for i in before["items"]] == expected[2:4]
        assert before["start_index"] == 2

    y = (await logged_in.get(BASE, params={**t, "period": "2025"})).json()
    assert [i["id"] for i in y["items"]] == [str(d2.id), str(d1.id)] and y["total"] == 2
    y = (await logged_in.get(BASE, params={**t, "period": "2026"})).json()
    assert [i["id"] for i in y["items"]] == [str(d3.id)]


async def test_no_category_filter(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "out")
    async with committed(app) as s:
        own = await s.get(Account, p.own)
        everyday = await s.get(Account, p.everyday)
        assert own is not None and everyday is not None
        plain = await add_tx(s, own, "-20.00", date(2026, 3, 2))
        refund = await add_tx(s, own, "4.00", date(2026, 3, 3))
        pending = await add_tx(s, own, "-5.00", date(2026, 3, 4), status="pending")
        dateless = await add_tx(
            s, own, "-6.00", date(2026, 3, 5), source="manual", date_known=False
        )
        await add_tx(s, own, "-7.00", date(2026, 3, 6), **cat(p.supplies))
        await add_tx(
            s, own, "-90.00", date(2026, 3, 7), classification="transfer", triage_source="manual"
        )
        await add_tx(s, everyday, "-3.00", date(2026, 3, 8), **cat(p.supplies))
        await add_tx(s, everyday, "-9.00", date(2026, 3, 9))  # the household's
    t = {"tracker_id": str(p.tracker), "no_category": "true"}
    body = (await logged_in.get(BASE, params=t)).json()
    assert {i["id"] for i in body["items"]} == {
        str(x.id) for x in (plain, refund, pending, dateless)
    }
    assert body["total"] == 4
    figures = (await logged_in.get(f"/api/v1/trackers/{p.tracker}/figures")).json()
    [none_line] = [x for x in figures["by_category"] if x["category_id"] is None]
    booked = sum(
        (Decimal(i["amount"]) for i in body["items"] if i["status"] == "booked"), Decimal(0)
    )
    assert -booked == Decimal(str(none_line["amount"])) == Decimal("22")
    y = (await logged_in.get(BASE, params={**t, "period": "2026"})).json()
    assert y["total"] == 3  # a year lists dated entries only
    assert (await logged_in.get(BASE, params={"no_category": "true"})).status_code == 422
    r = await logged_in.get(BASE, params={**t, "category_id": str(p.supplies)})
    assert r.status_code == 422
