"""A tracker's entries list: GET /transactions?tracker_id=&period=."""

from __future__ import annotations

from datetime import date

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
