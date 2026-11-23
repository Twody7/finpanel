from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

import httpx
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.modules.banking.models import Account
from finpanel.modules.categories import service as categories
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, category, committed, csrf

BASE = "/api/v1/transactions"


async def _setup(app: FastAPI, household: Household) -> dict[str, uuid.UUID]:
    async with committed(app) as s:
        cgd = await bank_account(household, s, name="CGD", uid="u1")
        rev = await bank_account(household, s, name="Revolut", uid="u2")
        food = await category(s, household, "Food")
        old = await category(s, household, "Old")
        await categories.archive_category(s, household.id, old)
        a = await add_tx(s, cgd, "-42.10", date(2026, 9, 27), counterparty="Corner Grocer")
        b = await add_tx(s, cgd, "-12.40", date(2026, 9, 26), counterparty="Farmácia Silva")
        p = await add_tx(s, cgd, "-3.00", date(2026, 9, 29), status="pending")
        out = await add_tx(
            s, cgd, "-500.00", date(2026, 9, 25), counterparty=None, remittance="TRF 1"
        )
        into = await add_tx(
            s, rev, "500.00", date(2026, 9, 25), counterparty=None, remittance="TRF 2"
        )
        await add_tx(s, rev, "500.00", date(2026, 9, 24), counterparty=None, remittance="TRF 3")
        return {
            "a": a.id,
            "b": b.id,
            "p": p.id,
            "out": out.id,
            "into": into.id,
            "food": food,
            "old": old,
        }


async def test_lists_a_month_with_descriptions_and_suggestions(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    r = await logged_in.get(BASE, params={"month": "2026-09", "view": "triage"})
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == 5 and body["start_index"] == 0
    first = body["items"][0]
    assert (first["id"], first["description"], first["account_name"], first["amount"]) == (
        str(ids["a"]),
        "Corner Grocer",
        "CGD",
        "-42.1000",
    )
    out = next(i for i in body["items"] if i["id"] == str(ids["out"]))
    assert out["possible_transfer"]["id"] == str(ids["into"])
    counts = (await logged_in.get(f"{BASE}/counts", params={"month": "2026-09"})).json()
    assert counts == {"triage": 5, "rule": 0, "all": 6, "latest_unsorted_month": "2026-09"}


async def test_cursors_walk_both_ways(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    await _setup(app, household)
    p1 = (await logged_in.get(BASE, params={"limit": 2})).json()
    assert p1["prev_cursor"] is None and p1["next_cursor"]
    p2 = (await logged_in.get(BASE, params={"limit": 2, "cursor": p1["next_cursor"]})).json()
    assert p2["start_index"] == 2
    back = (await logged_in.get(BASE, params={"limit": 2, "cursor": p2["prev_cursor"]})).json()
    assert [i["id"] for i in back["items"]] == [i["id"] for i in p1["items"]]
    assert (await logged_in.get(BASE, params={"cursor": "garbage"})).status_code == 400


async def test_oldest_first_walks_both_ways_in_date_order(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    await _setup(app, household)
    newest = (await logged_in.get(BASE, params={"limit": 100})).json()["items"]
    asc = {"order": "asc", "limit": 2}
    p1 = (await logged_in.get(BASE, params=asc)).json()
    assert [i["id"] for i in p1["items"]] == [i["id"] for i in reversed(newest)][:2]
    assert p1["prev_cursor"] is None and p1["next_cursor"]
    p2 = (await logged_in.get(BASE, params={**asc, "cursor": p1["next_cursor"]})).json()
    assert p2["start_index"] == 2
    assert [i["id"] for i in p2["items"]] == [i["id"] for i in reversed(newest)][2:4]
    back = (await logged_in.get(BASE, params={**asc, "cursor": p2["prev_cursor"]})).json()
    assert [i["id"] for i in back["items"]] == [i["id"] for i in p1["items"]]
    assert back["start_index"] == 0
    assert (await logged_in.get(BASE, params={"order": "sideways"})).status_code == 422


async def test_sort_undo_and_clear(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    r = await logged_in.put(
        f"{BASE}/{ids['a']}/triage",
        headers=h,
        json={"outcome": {"kind": "category", "category_id": str(ids["food"])}},
    )
    assert r.status_code == 200
    previous = r.json()["previous"]
    assert previous[0]["classification"] is None
    row = (await logged_in.get(BASE, params={"view": "all"})).json()["items"]
    assert next(i for i in row if i["id"] == str(ids["a"]))["category_id"] == str(ids["food"])
    url = f"{BASE}/triage/restore"
    restored = await logged_in.post(url, headers=h, json={"previous": previous})
    assert restored.status_code == 204
    counts = (await logged_in.get(f"{BASE}/counts")).json()
    assert counts["triage"] == 5
    await logged_in.put(
        f"{BASE}/{ids['a']}/triage", headers=h, json={"outcome": {"kind": "excluded"}}
    )
    cleared = await logged_in.delete(f"{BASE}/{ids['a']}/triage", headers=h)
    assert cleared.json()["previous"][0]["classification"] == "excluded"


async def test_refusals(app: FastAPI, household: Household, logged_in: httpx.AsyncClient) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)

    def cat(c: uuid.UUID) -> dict[str, object]:
        return {"outcome": {"kind": "category", "category_id": str(c)}}

    async def put(tx_id: uuid.UUID, body: dict[str, object]) -> int:
        return (await logged_in.put(f"{BASE}/{tx_id}/triage", headers=h, json=body)).status_code

    assert await put(ids["p"], cat(ids["food"])) == 409
    assert await put(ids["a"], cat(ids["old"])) == 409
    assert await put(ids["a"], cat(uuid.uuid4())) == 404
    assert await put(uuid.uuid4(), cat(ids["food"])) == 404
    bad_peer = {"outcome": {"kind": "transfer", "peer_id": str(ids["b"])}}
    assert await put(ids["out"], bad_peer) == 409


async def test_remember_creates_a_rule_and_reports_what_else_it_sorted(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    async with committed(app) as s:
        cgd = (await s.execute(select(Account).where(Account.display_name == "CGD"))).scalar_one()
        await add_tx(s, cgd, "-7.00", date(2026, 9, 20), counterparty="CORNER GROCER BRAGA")
    h = await csrf(logged_in)
    r = await logged_in.put(
        f"{BASE}/{ids['a']}/triage",
        headers=h,
        json={
            "outcome": {"kind": "category", "category_id": str(ids["food"])},
            "remember": {
                "pattern": "corner grocer",
                "action": "categorise",
                "category_ids": [str(ids["food"])],
            },
        },
    )
    assert r.json()["applied"] == 1
    assert r.json()["rule"]["pattern"] == "corner grocer"
    by_rule = (await logged_in.get(BASE, params={"view": "rule"})).json()
    assert by_rule["items"][0]["rule"]["pattern"] == "corner grocer"


async def test_manual_pairing_and_unpairing(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    r = await logged_in.put(
        f"{BASE}/{ids['out']}/triage",
        headers=h,
        json={"outcome": {"kind": "transfer", "peer_id": str(ids["into"])}},
    )
    assert r.status_code == 200
    items = (await logged_in.get(BASE)).json()["items"]
    out = next(i for i in items if i["id"] == str(ids["out"]))
    assert out["transfer_peer"]["account_name"] == "Revolut"
    cleared = (await logged_in.delete(f"{BASE}/{ids['into']}/triage", headers=h)).json()
    assert {p["id"] for p in cleared["previous"]} == {str(ids["out"]), str(ids["into"])}


async def test_bulk_sorting(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    r = await logged_in.post(
        f"{BASE}/triage",
        headers=h,
        json={"ids": [str(ids["a"]), str(ids["b"])], "outcome": {"kind": "excluded"}},
    )
    assert len(r.json()["previous"]) == 2
    peer = {"ids": [str(ids["a"])], "outcome": {"kind": "transfer", "peer_id": str(ids["into"])}}
    assert (await logged_in.post(f"{BASE}/triage", headers=h, json=peer)).status_code == 422


async def test_restore_rejects_inconsistent_snapshots_and_survives_deleted_rules(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    forged = {
        "id": str(ids["a"]),
        "classification": "categorised",
        "category_id": None,
        "triage_source": "manual",
        "rule_id": None,
        "suggested_rule_id": None,
        "transfer_peer_id": None,
    }
    url = f"{BASE}/triage/restore"
    assert (await logged_in.post(url, headers=h, json={"previous": [forged]})).status_code == 422
    gone = dict(
        forged, category_id=str(ids["food"]), triage_source="rule", rule_id=str(uuid.uuid4())
    )
    assert (await logged_in.post(url, headers=h, json={"previous": [gone]})).status_code == 204
    item = next(i for i in (await logged_in.get(BASE)).json()["items"] if i["id"] == str(ids["a"]))
    assert (item["triage_source"], item["rule"]) == ("manual", None)
    unknown_cat = dict(forged, category_id=str(uuid.uuid4()))
    assert (
        await logged_in.post(url, headers=h, json={"previous": [unknown_cat]})
    ).status_code == 404
    pending = dict(forged, id=str(ids["p"]), classification="excluded")
    assert (await logged_in.post(url, headers=h, json={"previous": [pending]})).status_code == 409


async def _row(client: httpx.AsyncClient, tx_id: uuid.UUID) -> dict[str, object]:
    items = (await client.get(BASE, params={"month": "2026-09"})).json()["items"]
    row: dict[str, object] = next(i for i in items if i["id"] == str(tx_id))
    return row


async def test_clear_brings_a_rules_suggestions_back_without_sorting_the_row(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    async with committed(app) as s:
        child = await category(s, household, "Child")
    h = await csrf(logged_in)
    created = await logged_in.post(
        "/api/v1/rules",
        headers=h,
        json={
            "pattern": "Corner Grocer",
            "action": "categorise",
            "category_ids": [str(ids["food"]), str(child)],
        },
    )
    assert created.status_code == 201
    suggested = [str(ids["food"]), str(child)]
    assert (await _row(logged_in, ids["a"]))["shortlist"] == suggested
    # Picking a category outside the rule drops the suggestion; clearing must bring it back.
    async with committed(app) as s:
        rent = await category(s, household, "Rent")
    await logged_in.put(
        f"{BASE}/{ids['a']}/triage",
        headers=h,
        json={"outcome": {"kind": "category", "category_id": str(rent)}},
    )
    assert (await _row(logged_in, ids["a"]))["shortlist"] == []
    cleared = await logged_in.delete(f"{BASE}/{ids['a']}/triage", headers=h)
    assert cleared.status_code == 200
    # The response carries them too, and whose they are, for a list that does not refetch.
    assert cleared.json()["shortlist"] == suggested
    rule_id = created.json()["rule"]["id"]
    assert cleared.json()["suggested_rule"] == {
        "id": rule_id,
        "pattern": "corner grocer",
        "label": None,
    }
    row = await _row(logged_in, ids["a"])
    assert (row["classification"], row["shortlist"]) == (None, suggested)


async def test_clearing_a_rule_set_row_suggests_the_rule_instead_of_reapplying_it(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    created = await logged_in.post(
        "/api/v1/rules",
        headers=h,
        json={
            "pattern": "Corner Grocer",
            "action": "categorise",
            "category_ids": [str(ids["food"])],
        },
    )
    assert created.json()["applied"] == 1
    assert (await _row(logged_in, ids["a"]))["triage_source"] == "rule"
    await logged_in.delete(f"{BASE}/{ids['a']}/triage", headers=h)
    row = await _row(logged_in, ids["a"])
    # Clear means clear: the rule does not put its category straight back, it suggests it.
    assert (row["classification"], row["triage_source"]) == (None, None)
    assert row["shortlist"] == [str(ids["food"])]


async def test_picking_a_rules_suggestion_counts_as_set_by_that_rule(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    async with committed(app) as s:
        child = await category(s, household, "Child")
        rent = await category(s, household, "Rent")
    h = await csrf(logged_in)
    created = await logged_in.post(
        "/api/v1/rules",
        headers=h,
        json={
            "pattern": "Corner Grocer",
            "action": "categorise",
            "category_ids": [str(ids["food"]), str(child)],
        },
    )
    rule = created.json()["rule"]
    before = await _row(logged_in, ids["a"])
    assert before["suggested_rule"] == {"id": rule["id"], "pattern": "corner grocer", "label": None}
    await logged_in.put(
        f"{BASE}/{ids['a']}/triage",
        headers=h,
        json={"outcome": {"kind": "category", "category_id": str(child)}},
    )
    row = await _row(logged_in, ids["a"])
    assert (row["triage_source"], row["rule"]) == (
        "rule",
        {"id": rule["id"], "pattern": "corner grocer", "label": None},
    )
    # The rule's options stay on top for a change of mind, and a pick among them stays its.
    assert row["suggested_rule"] == {"id": rule["id"], "pattern": "corner grocer", "label": None}
    assert row["shortlist"] == [str(ids["food"]), str(child)]
    await logged_in.put(
        f"{BASE}/{ids['a']}/triage",
        headers=h,
        json={"outcome": {"kind": "category", "category_id": str(ids["food"])}},
    )
    row = await _row(logged_in, ids["a"])
    assert (row["category_id"], row["triage_source"]) == (str(ids["food"]), "rule")
    await logged_in.put(
        f"{BASE}/{ids['a']}/triage",
        headers=h,
        json={"outcome": {"kind": "category", "category_id": str(child)}},
    )
    # Saving the rule again re-decides what it owns, and leaves a pick among its categories.
    patched = await logged_in.patch(
        f"/api/v1/rules/{rule['id']}", headers=h, json={"is_recurring": True}
    )
    assert patched.status_code == 200
    row = await _row(logged_in, ids["a"])
    assert (row["classification"], row["category_id"], row["triage_source"]) == (
        "categorised",
        str(child),
        "rule",
    )
    # A category the rule does not suggest stays the person's own choice.
    await logged_in.put(
        f"{BASE}/{ids['a']}/triage",
        headers=h,
        json={"outcome": {"kind": "category", "category_id": str(rent)}},
    )
    row = await _row(logged_in, ids["a"])
    assert (row["triage_source"], row["rule"]) == ("manual", None)


async def test_set_reset_and_undo_an_entrys_month(
    household: Household, app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    r = await logged_in.put(f"{BASE}/{ids['a']}/month", headers=h, json={"month": "2026-08"})
    assert r.status_code == 200
    previous = r.json()["previous"]
    assert previous[0]["counts_in_month"] is None
    sept = (await logged_in.get(BASE, params={"month": "2026-09"})).json()["items"]
    row = next(i for i in sept if i["id"] == str(ids["a"]))
    assert (row["counts_in_month"], row["counts_in_source"], row["counted_elsewhere"]) == (
        "2026-08",
        "manual",
        True,
    )
    aug = (await logged_in.get(BASE, params={"month": "2026-08"})).json()["items"]
    assert [i["id"] for i in aug] == [str(ids["a"])] and aug[0]["counted_elsewhere"] is False
    counts = (await logged_in.get(f"{BASE}/counts", params={"month": "2026-09"})).json()
    assert counts["all"] == 5
    undo = await logged_in.post(f"{BASE}/triage/restore", headers=h, json={"previous": previous})
    assert undo.status_code == 204
    sept = (await logged_in.get(BASE, params={"month": "2026-09"})).json()["items"]
    assert next(i for i in sept if i["id"] == str(ids["a"]))["counts_in_month"] == "2026-09"


async def test_a_category_list_can_leave_out_entries_booked_here_that_count_elsewhere(
    household: Household, app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    for key in ("a", "b"):
        r = await logged_in.put(
            f"{BASE}/{ids[key]}/triage",
            headers=h,
            json={"outcome": {"kind": "category", "category_id": str(ids["food"])}},
        )
        assert r.status_code == 200
    await logged_in.put(f"{BASE}/{ids['a']}/month", headers=h, json={"month": "2026-08"})
    q = {"month": "2026-09", "category_id": str(ids["food"])}
    both = (await logged_in.get(BASE, params=q)).json()["items"]
    assert {i["id"] for i in both} == {str(ids["a"]), str(ids["b"])}
    only = (await logged_in.get(BASE, params={**q, "include_booked_elsewhere": "false"})).json()
    assert [i["id"] for i in only["items"]] == [str(ids["b"])]
    assert only["total"] == 1


async def test_a_reset_gives_a_rule_sorted_entry_its_rules_month_back(
    household: Household, app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    created = await logged_in.post(
        "/api/v1/rules",
        headers=h,
        json={
            "pattern": "Corner Grocer",
            "action": "categorise",
            "category_ids": [str(ids["food"])],
            "month_shift": {"months_earlier": 2},
        },
    )
    assert created.status_code == 201
    july = (await logged_in.get(BASE, params={"month": "2026-07"})).json()["items"]
    assert [(i["id"], i["counts_in_source"]) for i in july] == [(str(ids["a"]), "rule")]
    r = await logged_in.put(f"{BASE}/{ids['a']}/month", headers=h, json={"month": "2026-08"})
    assert r.status_code == 200
    aug = (await logged_in.get(BASE, params={"month": "2026-08"})).json()["items"]
    assert [(i["id"], i["counts_in_source"]) for i in aug] == [(str(ids["a"]), "manual")]
    reset = await logged_in.put(f"{BASE}/{ids['a']}/month", headers=h, json={"month": None})
    assert reset.status_code == 200
    # Back to the rule's month (July, two before September), not to the booked month.
    july = (await logged_in.get(BASE, params={"month": "2026-07"})).json()["items"]
    row = next(i for i in july if i["id"] == str(ids["a"]))
    assert (row["counts_in_month"], row["counts_in_source"], row["counted_elsewhere"]) == (
        "2026-07",
        "rule",
        False,
    )
    sept = (await logged_in.get(BASE, params={"month": "2026-09"})).json()["items"]
    row = next(i for i in sept if i["id"] == str(ids["a"]))
    assert (row["counts_in_month"], row["counted_elsewhere"]) == ("2026-07", True)


async def test_month_refusals(
    household: Household, app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    url = f"{BASE}/{ids['a']}/month"
    pending = await logged_in.put(f"{BASE}/{ids['p']}/month", headers=h, json={"month": "2026-08"})
    assert pending.status_code == 409
    for bad in ("2026-8", "2026-08-01", "2025-08", "2099-01"):
        assert (await logged_in.put(url, headers=h, json={"month": bad})).status_code == 422
    assert (await logged_in.put(url, json={"month": "2026-08"})).status_code == 403


async def test_sorting_then_undoing_keeps_a_hand_set_month(
    household: Household, app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    ids = await _setup(app, household)
    h = await csrf(logged_in)
    await logged_in.put(f"{BASE}/{ids['a']}/month", headers=h, json={"month": "2026-08"})
    r = await logged_in.put(
        f"{BASE}/{ids['a']}/triage",
        headers=h,
        json={"outcome": {"kind": "category", "category_id": str(ids["food"])}},
    )
    assert r.status_code == 200
    previous = r.json()["previous"]
    assert (previous[0]["counts_in_month"], previous[0]["counts_in_source"]) == (
        "2026-08-01",
        "manual",
    )
    undo = await logged_in.post(f"{BASE}/triage/restore", headers=h, json={"previous": previous})
    assert undo.status_code == 204
    aug = (await logged_in.get(BASE, params={"month": "2026-08"})).json()["items"]
    row = next(i for i in aug if i["id"] == str(ids["a"]))
    assert (row["counts_in_month"], row["counts_in_source"]) == ("2026-08", "manual")
    assert row["classification"] is None


async def test_an_account_left_out_of_expenses_leaves_lists_counts_and_totals(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        current = await bank_account(household, s, name="Current", uid="u1")
        saving = await bank_account(household, s, name="Saving", uid="u2")
        saving.in_expenses = False
        food = await category(s, household, "Food")
        cat = dict(classification="categorised", category_id=food, triage_source="manual")
        await add_tx(s, current, "-10.00", date(2026, 9, 3), **cat)
        out = await add_tx(
            s, current, "-500.00", date(2026, 9, 5), counterparty=None, remittance="TRF 1"
        )
        into = await add_tx(
            s, saving, "500.00", date(2026, 9, 5), counterparty=None, remittance="TRF 2"
        )
        await add_tx(s, saving, "-7.00", date(2026, 9, 6), **cat)
        await add_tx(s, saving, "-3.00", date(2026, 10, 2))
    month = {"month": "2026-09"}
    body = (await logged_in.get(BASE, params=month)).json()
    assert body["total"] == 2 and {i["account_name"] for i in body["items"]} == {"Current"}
    # The everyday side still finds its other half in the hidden account.
    row = next(i for i in body["items"] if i["id"] == str(out.id))
    assert row["possible_transfer"]["id"] == str(into.id)
    counts = (await logged_in.get(f"{BASE}/counts", params=month)).json()
    assert counts == {"triage": 1, "rule": 0, "all": 2, "latest_unsorted_month": "2026-09"}
    summary = (await logged_in.get("/api/v1/expenses/summary", params=month)).json()
    assert Decimal(summary["spent"]) == Decimal("10")
    assert (summary["booked"], summary["sorted"], summary["unsorted"]) == (2, 1, 1)
    year = (await logged_in.get("/api/v1/expenses/year", params={"year": 2026})).json()
    september = year["months"][8]
    assert Decimal(september["spent"]) == Decimal("10") and september["sorted_count"] == 1
    # What importing September would replace still counts every stored entry.
    assert september["transaction_count"] == 4
    # Pairing across the two still works, and shows on the everyday side.
    h = await csrf(logged_in)
    r = await logged_in.put(
        f"{BASE}/{out.id}/triage",
        headers=h,
        json={"outcome": {"kind": "transfer", "peer_id": str(into.id)}},
    )
    assert r.status_code == 200
    items = (await logged_in.get(BASE, params=month)).json()["items"]
    paired = next(i for i in items if i["id"] == str(out.id))
    assert paired["classification"] == "transfer"
    assert paired["transfer_peer"]["account_name"] == "Saving"


async def test_a_rule_is_named_by_its_label_in_the_list(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        a = await bank_account(household, s, name="Everyday", uid="u9")
        food = await category(s, household, "Food")
        await add_tx(s, a, "-3.50", date(2026, 9, 2), counterparty="Corner Bakery", remittance=None)
    h = await csrf(logged_in)
    await logged_in.post(
        "/api/v1/rules",
        headers=h,
        json={
            "pattern": "corner bakery",
            "action": "categorise",
            "category_ids": [str(food)],
            "label": "Bakery",
        },
    )
    (item,) = (await logged_in.get(BASE, params={"month": "2026-09"})).json()["items"]
    assert (item["rule"]["pattern"], item["rule"]["label"]) == ("corner bakery", "Bakery")


async def test_each_entry_says_where_it_came_from_and_what_to_search_for(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        a = await bank_account(household, s, name="Everyday", uid="u8")
        await add_tx(
            s,
            a,
            "-3.50",
            date(2026, 9, 2),
            counterparty=None,
            remittance="CARD XXXX1234 CORNER BAKERY Ref: 88213",
        )
        await add_tx(
            s,
            a,
            "-1.00",
            date(2026, 9, 3),
            counterparty="Village Butcher",
            remittance=None,
            source="manual",
        )
    items = (await logged_in.get(BASE, params={"month": "2026-09"})).json()["items"]
    assert [(i["source"], i["search_text"]) for i in items] == [
        ("manual", "Village Butcher"),
        ("bank", "CARD CORNER BAKERY"),
    ]
