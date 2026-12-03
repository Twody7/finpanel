from __future__ import annotations

from datetime import date

import httpx
from fastapi import FastAPI

from finpanel.modules.banking.models import Account, BankTransaction
from finpanel.modules.household.models import Household
from finpanel.modules.trackers.models import Tracker
from tests.modules.expenses.conftest import add_tx, bank_account, committed
from tests.modules.trackers.conftest import make_page

API = "/api/v1"


async def _csrf(c: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": (await c.get(f"{API}/auth/session")).json()["csrf_token"]}


async def _tracker(
    c: httpx.AsyncClient, h: dict[str, str], name: str = "Pottery stall", kind: str = "both"
) -> dict[str, object]:
    r = await c.post(f"{API}/trackers", headers=h, json={"name": name, "kind": kind})
    assert r.status_code == 201, r.text
    return dict(r.json())


async def _category(
    c: httpx.AsyncClient, h: dict[str, str], name: str, kind: str = "expense"
) -> str:
    r = await c.post(
        f"{API}/categories",
        headers=h,
        json={"name": name, "emoji": "🧺", "kind": kind, "is_utility": False},
    )
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


async def test_create_list_rename(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    a = await _tracker(logged_in, h, "Pottery stall", "both")
    b = await _tracker(logged_in, h, "Cabin build", "out")
    assert a["sort_order"] == 0 and b["sort_order"] == 1
    assert a["category_count"] == 0 and a["account_ids"] == [] and a["in_use"] is False
    assert a["income_counted_in"] is None and a["archived_at"] is None
    assert [t["name"] for t in (await logged_in.get(f"{API}/trackers")).json()] == [
        "Pottery stall",
        "Cabin build",
    ]
    r = await logged_in.patch(f"{API}/trackers/{b['id']}", headers=h, json={"name": "Cabin"})
    assert r.status_code == 200 and r.json()["name"] == "Cabin"
    r = await logged_in.post(
        f"{API}/trackers/{a['id']}/categories",
        headers=h,
        json={"name": "Clay", "emoji": "🧺", "kind": "expense"},
    )
    assert r.status_code == 201 and r.json()["tracker_id"] == a["id"]
    listed = (await logged_in.get(f"{API}/trackers")).json()
    assert listed[0]["category_count"] == 1


async def test_name_unique_case_insensitive(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    await _tracker(logged_in, h, "Pottery stall")
    r = await logged_in.post(
        f"{API}/trackers", headers=h, json={"name": "pottery STALL", "kind": "in"}
    )
    assert r.status_code == 409
    other = await _tracker(logged_in, h, "Cabin build", "out")
    r = await logged_in.patch(
        f"{API}/trackers/{other['id']}", headers=h, json={"name": "POTTERY stall"}
    )
    assert r.status_code == 409


async def test_name_max_40(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    r = await logged_in.post(f"{API}/trackers", headers=h, json={"name": "x" * 41, "kind": "in"})
    assert r.status_code == 422
    r = await logged_in.post(f"{API}/trackers", headers=h, json={"name": "x" * 40, "kind": "in"})
    assert r.status_code == 201


async def test_counted_in_must_be_household_matching_kind(
    logged_in: httpx.AsyncClient,
) -> None:
    h = await _csrf(logged_in)
    both = await _tracker(logged_in, h, "Pottery stall", "both")
    out = await _tracker(logged_in, h, "Cabin build", "out")
    inc = await _category(logged_in, h, "Pottery sales", "income")
    exp = await _category(logged_in, h, "Clay costs", "expense")

    async def patch(tid: object, **body: object) -> httpx.Response:
        return await logged_in.patch(f"{API}/trackers/{tid}", headers=h, json=body)

    ok = await patch(both["id"], income_counted_in=inc, spending_counted_in=exp)
    assert ok.status_code == 200
    assert ok.json()["income_counted_in"] == inc and ok.json()["spending_counted_in"] == exp
    # An untouched side stays; null clears.
    cleared = await patch(both["id"], income_counted_in=None)
    assert cleared.json()["income_counted_in"] is None
    assert cleared.json()["spending_counted_in"] == exp

    # wrong kind
    assert (await patch(both["id"], income_counted_in=exp)).status_code == 409
    assert (await patch(both["id"], spending_counted_in=inc)).status_code == 409
    # a side the kind lacks
    assert (await patch(out["id"], income_counted_in=inc)).status_code == 409
    # unknown category
    assert (
        await patch(both["id"], spending_counted_in="00000000-0000-0000-0000-000000000000")
    ).status_code == 409
    # a tracker's own category
    own = (
        await logged_in.post(
            f"{API}/trackers/{out['id']}/categories",
            headers=h,
            json={"name": "Timber", "emoji": "🧺", "kind": "expense"},
        )
    ).json()["id"]
    assert (await patch(both["id"], spending_counted_in=own)).status_code == 409
    # a utility
    util = (
        await logged_in.post(
            f"{API}/categories",
            headers=h,
            json={"name": "Power", "emoji": "⚡", "kind": "expense", "is_utility": True},
        )
    ).json()["id"]
    assert (await patch(both["id"], spending_counted_in=util)).status_code == 409
    # an archived one
    gone = await _category(logged_in, h, "Old costs")
    await logged_in.delete(f"{API}/categories/{gone}", headers=h)
    assert (await patch(both["id"], spending_counted_in=gone)).status_code == 409


async def test_kind_change_refused_with_categories(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    t = await _tracker(logged_in, h, "Pottery stall", "both")
    await logged_in.post(
        f"{API}/trackers/{t['id']}/categories",
        headers=h,
        json={"name": "Sales", "emoji": "🧺", "kind": "income"},
    )
    url = f"{API}/trackers/{t['id']}"
    assert (await logged_in.patch(url, headers=h, json={"kind": "out"})).status_code == 409
    assert (await logged_in.patch(url, headers=h, json={"kind": "in"})).status_code == 200
    # a counted-in set for a side it would drop
    t2 = await _tracker(logged_in, h, "Cabin build", "both")
    exp = await _category(logged_in, h, "Build costs")
    url2 = f"{API}/trackers/{t2['id']}"
    await logged_in.patch(url2, headers=h, json={"spending_counted_in": exp})
    assert (await logged_in.patch(url2, headers=h, json={"kind": "in"})).status_code == 409
    # changing kind and clearing the dropped side together is fine
    r = await logged_in.patch(url2, headers=h, json={"kind": "in", "spending_counted_in": None})
    assert r.status_code == 200 and r.json()["spending_counted_in"] is None


async def test_delete_refused_when_used_then_archive_restore(
    logged_in: httpx.AsyncClient, app: object, household: Household
) -> None:
    import uuid
    from datetime import date

    from tests.modules.expenses.conftest import add_tx, bank_account, committed

    h = await _csrf(logged_in)
    a = await _tracker(logged_in, h, "Pottery stall")
    b = await _tracker(logged_in, h, "Cabin build", "out")
    c = await _tracker(logged_in, h, "Kiln", "out")
    cat = (
        await logged_in.post(
            f"{API}/trackers/{b['id']}/categories",
            headers=h,
            json={"name": "Timber", "emoji": "🧺", "kind": "expense"},
        )
    ).json()["id"]
    assert (await logged_in.get(f"{API}/trackers")).json()[1]["in_use"] is False
    async with committed(app) as s:  # type: ignore[arg-type]
        account = await bank_account(household, s)
        row = await add_tx(s, account, "-5.00", date(2026, 9, 1))
        row.classification, row.category_id, row.triage_source = (
            "categorised",
            uuid.UUID(cat),
            "manual",
        )
    assert (await logged_in.get(f"{API}/trackers")).json()[1]["in_use"] is True
    r = await logged_in.delete(f"{API}/trackers/{b['id']}", headers=h)
    assert r.status_code == 409 and "archive it instead" in r.json()["detail"]

    r = await logged_in.post(f"{API}/trackers/{b['id']}/archive", headers=h)
    assert r.status_code == 200 and r.json()["archived_at"] is not None
    ids = [t["id"] for t in (await logged_in.get(f"{API}/trackers")).json()]
    assert ids == [a["id"], c["id"]]
    ids_all = [
        t["id"] for t in (await logged_in.get(f"{API}/trackers?include_archived=true")).json()
    ]
    assert ids_all == [a["id"], b["id"], c["id"]]
    # Order: must contain every active tracker exactly once.
    assert (
        await logged_in.put(f"{API}/trackers/order", headers=h, json={"ids": [a["id"]]})
    ).status_code == 409
    r = await logged_in.put(f"{API}/trackers/order", headers=h, json={"ids": [c["id"], a["id"]]})
    assert r.status_code == 204
    # Restore puts it back at its old position (second of three).
    r = await logged_in.post(f"{API}/trackers/{b['id']}/restore", headers=h)
    assert r.status_code == 200 and r.json()["archived_at"] is None
    names = [t["name"] for t in (await logged_in.get(f"{API}/trackers")).json()]
    assert names == ["Kiln", "Cabin build", "Pottery stall"]


async def test_delete_unused_removes_its_categories(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    t = await _tracker(logged_in, h, "Cabin build", "out")
    await logged_in.post(
        f"{API}/trackers/{t['id']}/categories",
        headers=h,
        json={"name": "Timber", "emoji": "🧺", "kind": "expense"},
    )
    assert (await logged_in.delete(f"{API}/trackers/{t['id']}", headers=h)).status_code == 204
    assert (await logged_in.get(f"{API}/trackers?include_archived=true")).json() == []
    assert (
        await logged_in.get(f"{API}/categories?include_trackers=true&include_archived=true")
    ).json() == []


async def test_routes_need_csrf_and_session(
    logged_in: httpx.AsyncClient, client: httpx.AsyncClient
) -> None:
    h = await _csrf(logged_in)
    t = await _tracker(logged_in, h)
    tid = t["id"]
    calls = [
        ("POST", f"{API}/trackers", {"name": "Kiln", "kind": "in"}),
        ("PATCH", f"{API}/trackers/{tid}", {"name": "Kiln"}),
        ("POST", f"{API}/trackers/{tid}/archive", None),
        ("POST", f"{API}/trackers/{tid}/restore", None),
        ("DELETE", f"{API}/trackers/{tid}", None),
        ("PUT", f"{API}/trackers/order", {"ids": [tid]}),
        (
            "POST",
            f"{API}/trackers/{tid}/categories",
            {"name": "Clay", "emoji": "🧺", "kind": "expense"},
        ),
    ]
    for method, url, body in calls:
        r = await logged_in.request(method, url, json=body)  # no CSRF header
        assert r.status_code == 403, (method, url, r.status_code)
    client.cookies.clear()
    assert (await client.get(f"{API}/trackers")).status_code == 401
    for method, url, body in calls:
        r = await client.request(method, url, json=body)
        assert r.status_code in (401, 403), (method, url, r.status_code)


async def test_delete_frees_own_accounts(
    logged_in: httpx.AsyncClient, app: FastAPI, household: Household
) -> None:
    h = await _csrf(logged_in)
    t = await _tracker(logged_in, h)
    async with app.state.session_factory() as s:
        s.add(
            Account(
                household_id=household.id,
                kind="manual",
                display_name="Pottery account",
                currency="EUR",
                tracker_id=t["id"],
            )
        )
        await s.commit()
    listed = (await logged_in.get(f"{API}/trackers")).json()
    assert len(listed[0]["account_ids"]) == 1
    r = await logged_in.delete(f"{API}/trackers/{t['id']}", headers=h)
    assert r.status_code == 204
    assert (await logged_in.get(f"{API}/trackers")).json() == []


async def _counted(c: httpx.AsyncClient, h: dict[str, str]) -> tuple[str, str]:
    """A "both" tracker counting its income under 'Side income' and its spending under
    'Hobbies'; returns the two household categories' ids."""
    t = await _tracker(c, h, "Pottery stall", "both")
    inc = await _category(c, h, "Side income", "income")
    exp = await _category(c, h, "Hobbies", "expense")
    r = await c.patch(
        f"{API}/trackers/{t['id']}",
        headers=h,
        json={"income_counted_in": inc, "spending_counted_in": exp},
    )
    assert r.status_code == 200, r.text
    return inc, exp


async def test_counted_in_category_cannot_become_a_utility(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    _, exp = await _counted(logged_in, h)
    r = await logged_in.patch(f"{API}/categories/{exp}", headers=h, json={"is_utility": True})
    assert r.status_code == 409
    assert r.json()["detail"] == (
        "Pottery stall's spending counts under 'Hobbies': change that in Admin → Trackers first"
    )
    # Anything else still edits.
    r = await logged_in.patch(f"{API}/categories/{exp}", headers=h, json={"name": "Crafts"})
    assert r.status_code == 200


async def test_counted_in_category_cannot_change_kind(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    inc, _ = await _counted(logged_in, h)
    r = await logged_in.patch(f"{API}/categories/{inc}", headers=h, json={"kind": "expense"})
    assert r.status_code == 409
    assert r.json()["detail"] == (
        "Pottery stall's income counts under 'Side income': change that in Admin → Trackers first"
    )
    # The same kind sent again is no change.
    r = await logged_in.patch(f"{API}/categories/{inc}", headers=h, json={"kind": "income"})
    assert r.status_code == 200


async def test_counted_in_category_cannot_be_archived(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    inc, _ = await _counted(logged_in, h)
    r = await logged_in.delete(f"{API}/categories/{inc}", headers=h)
    assert r.status_code == 409
    assert "Pottery stall's income counts under 'Side income'" in r.json()["detail"]
    listed = (await logged_in.get(f"{API}/categories")).json()
    assert inc in {c["id"] for c in listed}


async def test_counted_in_category_delete_names_trackers(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    inc, _ = await _counted(logged_in, h)
    r = await logged_in.delete(f"{API}/categories/{inc}/permanent", headers=h)
    assert r.status_code == 409
    assert "utility readings or a tracker's counting" in r.json()["detail"]


async def test_follow_by_defaults_to_time_and_switches(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    h = await _csrf(logged_in)
    a = await _tracker(logged_in, h, "Pottery stall", "both")
    assert a["follow_by"] == "time"
    r = await logged_in.post(
        f"{API}/trackers",
        headers=h,
        json={"name": "Cabin build", "kind": "out", "follow_by": "total"},
    )
    assert r.status_code == 201 and r.json()["follow_by"] == "total"
    tid = a["id"]

    async with committed(app) as s:
        acct = await bank_account(household, s, name="Everyday", uid="u-fb")
        row = await add_tx(s, acct, "-12.00", date(2026, 3, 5))
        row_id = row.id

    async def _entry() -> tuple[object, ...]:
        async with committed(app) as s:
            t = await s.get(BankTransaction, row_id)
            assert t is not None
            return (t.effective_date, t.date_known, t.category_id)

    before = await _entry()
    for want in ("total", "time", "total"):
        r = await logged_in.patch(f"{API}/trackers/{tid}", headers=h, json={"follow_by": want})
        assert r.status_code == 200 and r.json()["follow_by"] == want
        assert await _entry() == before
    r = await logged_in.patch(f"{API}/trackers/{tid}", headers=h, json={"follow_by": "weekly"})
    assert r.status_code == 422

    audit = (await logged_in.get("/api/v1/audit", params={"action": "tracker.updated"})).json()[
        "items"
    ]
    assert any(e["target_id"] == tid and e["metadata"]["fields"] == ["follow_by"] for e in audit)


async def test_tracker_out_counts_undated(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    """`undated`: the entries without a date the tracker's page lists (its categories on any
    account, everything on its own accounts)."""
    p = await make_page(app, household)
    async with committed(app) as s:
        t = await s.get(Tracker, p.tracker)
        assert t is not None
        t.follow_by = "total"
        own = await s.get(Account, p.own)
        assert own is not None
        await add_tx(s, own, "-4.00", date(2026, 3, 5))  # dated: not counted
    h = await _csrf(logged_in)
    r = await logged_in.post(
        f"{API}/trackers",
        headers=h,
        json={"name": "Cabin build", "kind": "out", "follow_by": "total"},
    )
    cabin = r.json()["id"]
    r = await logged_in.post(
        f"{API}/trackers/{cabin}/categories",
        headers=h,
        json={"name": "Timber", "emoji": "🧺", "kind": "expense"},
    )
    timber = r.json()["id"]
    bees = (await _tracker(logged_in, h, "Bees", "in"))["id"]

    async def dateless(account: object, category_id: object = None) -> str:
        body: dict[str, str | None] = {
            "account_id": str(account),
            "effective_date": None,
            "amount": "-9.00",
            "description": "Kiln repair",
        }
        if category_id is not None:
            body["category_id"] = str(category_id)
        r = await logged_in.post(f"{API}/transactions", headers=h, json=body)
        assert r.status_code == 201, r.text
        return str(r.json()["id"])

    await dateless(p.everyday, p.supplies)
    await dateless(p.own)
    await dateless(p.own, p.supplies)
    excluded = await dateless(p.own)
    r = await logged_in.put(
        f"{API}/transactions/{excluded}/triage",
        headers=h,
        json={"outcome": {"kind": "excluded"}},
    )
    assert r.status_code == 200
    await dateless(p.everyday, timber)

    listed = {t["id"]: t["undated"] for t in (await logged_in.get(f"{API}/trackers")).json()}
    assert listed == {str(p.tracker): 4, cabin: 1, bees: 0}
    r = await logged_in.patch(f"{API}/trackers/{cabin}", headers=h, json={"name": "Cabin"})
    assert r.json()["undated"] == 1
